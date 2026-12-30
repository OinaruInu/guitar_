// Notes-to-chords and audio/note fusion.
// Builds a per-beat pitch-class profile from a note list, matches the same
// chord vocabulary as engine.js, and (when asked) fuses those scores with
// audio-chroma scores before Viterbi.

import {
  QUALITIES, estimateKey, useFlats, chordName, parseChord, NOTE_SHARP, NOTE_FLAT,
  diatonic, getChordTemplates, scoreChordSegments, decodeFromScores, viterbiDecode,
  rankScoreRow, ENGINE_PARAMS,
} from './engine.js';

export const DEFAULT_NOTE_PARAMS = {
  durationPow: 0.85,
  velFloor: 0.25,
  downbeatBoost: 1.45,
  strongBeatBoost: 1.18,
  weakBeatScale: 0.82,
  bassMidiMax: 55,
  bassBoost: 0.16,
  bassOffset: 0.03,
  diatonicBias: 0.06,
  sparseDiatonic: 0.14,
  triadBonus: 0.04,
  seventhBonus: -0.01,
  colorPenalty: 0.05,
  extPenalty: 0.12,
  extMin: 0.28,
  nScore: 0.38,
  priorScale: 1,
  switchCost: 5.2,
  sparseSwitch: 7.4,
  beta: 28,
  passingScale: 0.35,
  sparsePcs: 2.15,
  fusionNotes: 0.42,
  fusionAudio: 0.58,
};

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const EXTRA_IV = { '7': 10, M7: 11, m7: 10, '6': 9, m6: 9, add9: 2, '7sus4': 10, 'm7-5': 10, dim7: 9 };
const RARE_ID = new Set(['6', 'm6', 'add9', '7sus4', 'dim', 'aug', 'm7-5', 'dim7']);

// Scale-degree functions used as a sparse-melody prior. Values are relative.
const MAJ_FUNC = {
  0: 1.00, 2: 0.62, 4: 0.58, 5: 0.88, 7: 0.92, 9: 0.74, 11: 0.28,
};
const MIN_FUNC = {
  0: 1.00, 2: 0.40, 3: 0.70, 5: 0.82, 7: 0.90, 8: 0.72, 10: 0.64, 11: 0.50,
};
// Common progressions: from-degree → to-degree bonuses (major, relative to tonic).
const MAJ_PROG = {
  '0,5': 0.10, '0,7': 0.10, '0,9': 0.08, '5,7': 0.10, '7,0': 0.12,
  '2,7': 0.10, '9,5': 0.07, '5,0': 0.08, '7,9': 0.06, '4,9': 0.05,
  '9,2': 0.06, '2,5': 0.05, '0,4': 0.04,
};
const MIN_PROG = {
  '0,5': 0.10, '0,7': 0.10, '0,8': 0.08, '5,7': 0.10, '7,0': 0.12,
  '8,10': 0.07, '10,0': 0.08, '3,7': 0.06, '0,3': 0.06, '8,7': 0.06,
};

function l2norm(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n);
  if (n > 1e-12) { const inv = 1 / n; for (let i = 0; i < v.length; i++) v[i] *= inv; }
  return n;
}

function pcOf(midi) {
  return ((Math.round(midi) % 12) + 12) % 12;
}

export function normalizeNote(n) {
  if (!n) return null;
  const midi = n.midi != null ? Number(n.midi) : (n.pitch != null ? Number(n.pitch) : NaN);
  if (!Number.isFinite(midi)) return null;
  const t0 = n.t0 != null ? Number(n.t0) : (n.onset != null ? Number(n.onset) : (n.start != null ? Number(n.start) : 0));
  let t1 = n.t1 != null ? Number(n.t1) : (n.offset != null ? Number(n.offset) : (n.end != null ? Number(n.end) : NaN));
  if (!Number.isFinite(t1) || t1 <= t0) t1 = t0 + (Number(n.duration) || 0.12);
  const vel = n.velocity != null ? Number(n.velocity)
    : (n.confidence != null ? Number(n.confidence)
      : (n.energy != null ? Number(n.energy) : 0.7));
  return { midi, t0, t1, vel: Math.max(0, Math.min(1.5, vel)), string: n.string || null };
}

export function notesFromTabSlots(tab, bounds) {
  const notes = [];
  if (!tab || !tab.slots || !bounds || bounds.length < 2) return notes;
  const div = tab.division || 2;
  for (let i = 0; i < tab.slots.length; i++) {
    const slot = tab.slots[i];
    if (!slot) continue;
    const beat = Math.floor(i / div);
    const sub = i % div;
    if (beat + 1 >= bounds.length) continue;
    const t0 = bounds[beat] + (sub / div) * (bounds[beat + 1] - bounds[beat]);
    const t1 = bounds[beat] + ((sub + 1) / div) * (bounds[beat + 1] - bounds[beat]);
    const list = Array.isArray(slot.notes) ? slot.notes : (slot.midi != null ? [slot] : []);
    for (const n of list) {
      if (!n || n.midi == null) continue;
      notes.push({ midi: n.midi, t0, t1, vel: n.lock ? 0.95 : 0.8, string: n.string || null });
    }
  }
  return notes;
}

function beatIndexAt(bounds, t) {
  const n = bounds.length - 1;
  if (t < bounds[0]) return 0;
  if (t >= bounds[n]) return n - 1;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bounds[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

function metricWeight(seg, downbeatIndex, meter, params) {
  const m = meter || 4;
  const db = downbeatIndex || 0;
  const pos = ((seg - db) % m + m) % m;
  if (pos === 0) return params.downbeatBoost;
  if (m === 4 && pos === 2) return params.strongBeatBoost;
  if (pos % 2 === 1) return params.weakBeatScale;
  return 1;
}

function isStrongBeat(seg, downbeatIndex, meter) {
  const m = meter || 4;
  const pos = ((seg - (downbeatIndex || 0)) % m + m) % m;
  return pos === 0 || (m === 4 && pos === 2);
}

function overlap(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function buildNoteTemplates() {
  const list = [];
  for (let root = 0; root < 12; root++) {
    for (let qi = 0; qi < QUALITIES.length; qi++) {
      const q = QUALITIES[qi];
      const t = new Float64Array(12);
      q.iv.forEach((iv, j) => { t[(root + iv) % 12] += q.w[j]; });
      let n = 0; for (let i = 0; i < 12; i++) n += t[i] * t[i]; n = Math.sqrt(n) || 1;
      for (let i = 0; i < 12; i++) t[i] /= n;
      const pcs = q.iv.map(iv => (root + iv) % 12);
      list.push({ root, q: qi, t, pcs, prior: q.prior });
    }
  }
  return list;
}
const NOTE_TEMPLATES = buildNoteTemplates();

export function extractNoteFeatures(notes, bounds, opts = {}) {
  const params = { ...DEFAULT_NOTE_PARAMS, ...(opts.params || {}) };
  const list = (notes || []).map(normalizeNote).filter(Boolean);
  const nSeg = Math.max(0, (bounds && bounds.length ? bounds.length - 1 : 0));
  const meter = opts.meter || 4;
  const downbeatIndex = opts.downbeatIndex || 0;
  const duration = opts.duration != null ? opts.duration : (bounds && bounds.length ? bounds[bounds.length - 1] : 0);
  const segC = [], segB = [], segE = [], segN = [], uniquePcs = [];
  let polySum = 0, polyN = 0;

  for (let s = 0; s < nSeg; s++) {
    const a = bounds[s], b = bounds[s + 1];
    const beatDur = Math.max(1e-4, b - a);
    const c = new Float64Array(12);
    const bass = new Float64Array(12);
    const mw = metricWeight(s, downbeatIndex, meter, params);
    const strong = isStrongBeat(s, downbeatIndex, meter);
    let energy = 0, nNotes = 0, lowest = 128;
    const sounding = [];
    for (const n of list) {
      const ov = overlap(n.t0, n.t1, a, b);
      if (ov <= 0) continue;
      sounding.push({ n, ov });
      if (n.midi < lowest) lowest = n.midi;
    }
    const pcs = new Set();
    for (const { n, ov } of sounding) {
      const durW = Math.pow(ov / beatDur, params.durationPow);
      const velW = params.velFloor + (1 - params.velFloor) * Math.max(0, Math.min(1, n.vel));
      let w = durW * velW * mw;
      const pc = pcOf(n.midi);
      pcs.add(pc);
      // Short off-beat notes are treated as passing tones when the input is thin.
      if (!strong && ov < beatDur * 0.45) w *= 0.72;
      c[pc] += w;
      energy += w;
      nNotes++;
      const isBass = n.midi <= params.bassMidiMax || n.midi === lowest;
      if (isBass) {
        const bw = w * (n.midi === lowest ? 1.15 : 0.7) * (n.midi <= 48 ? 1.2 : 1);
        bass[pc] += bw;
      }
    }
    uniquePcs.push(pcs.size);
    polySum += nNotes; polyN++;
    l2norm(c); l2norm(bass);
    segC.push(c); segB.push(bass); segE.push(energy); segN.push(nNotes);
  }

  const meanPcs = uniquePcs.length ? uniquePcs.reduce((a, b) => a + b, 0) / uniquePcs.length : 0;
  const meanPoly = polyN ? polySum / polyN : 0;
  const sparse = meanPcs < params.sparsePcs || meanPoly < 1.6;
  // Melody lines put one pitch class on a beat. Pool a short window so a bar
  // of chord tones can vote together, while the current beat stays loudest.
  if (sparse && nSeg) {
    const pooledC = segC.map((c, i) => {
      const out = new Float64Array(12);
      for (let k = Math.max(0, i - 2); k <= Math.min(nSeg - 1, i + 2); k++) {
        const w = k === i ? 1 : (Math.abs(k - i) === 1 ? 0.62 : 0.38);
        for (let p = 0; p < 12; p++) out[p] += w * segC[k][p];
      }
      l2norm(out);
      return out;
    });
    const pooledB = segB.map((c, i) => {
      const out = new Float64Array(12);
      for (let k = Math.max(0, i - 2); k <= Math.min(nSeg - 1, i + 2); k++) {
        const w = k === i ? 1 : 0.45;
        for (let p = 0; p < 12; p++) out[p] += w * segB[k][p];
      }
      l2norm(out);
      return out;
    });
    for (let i = 0; i < nSeg; i++) { segC[i] = pooledC[i]; segB[i] = pooledB[i]; }
  }
  const beatTimes = bounds && bounds.length > 2 ? bounds.slice(1, -1) : [];
  return {
    duration, sr: opts.sr || 22050, bpm: opts.bpm || null, tuning: 0,
    beatTimes, bounds, segC, segB, segE, segN, uniquePcs,
    sparse, meanPcs, meanPoly, meter, downbeatIndex,
  };
}

function chromaMax(c) {
  let mx = 1e-9;
  for (let i = 0; i < 12; i++) if (c[i] > mx) mx = c[i];
  return mx;
}

function functionBias(root, key) {
  const deg = (root - key.tonic + 12) % 12;
  const table = key.mode === 'minor' ? MIN_FUNC : MAJ_FUNC;
  return table[deg] != null ? table[deg] : 0.12;
}

function progBonus(prevRoot, nextRoot, key) {
  if (prevRoot == null || nextRoot == null) return 0;
  const a = (prevRoot - key.tonic + 12) % 12;
  const b = (nextRoot - key.tonic + 12) % 12;
  const table = key.mode === 'minor' ? MIN_PROG : MAJ_PROG;
  return table[a + ',' + b] || 0;
}

export function scoreNoteSegments(feat, opts = {}) {
  const params = { ...DEFAULT_NOTE_PARAMS, ...(opts.params || {}) };
  const templates = opts.templates || NOTE_TEMPLATES;
  const { bounds, segC, segB, segE } = feat;
  const nSeg = bounds.length - 1;
  const total = new Float64Array(12);
  for (const c of segC) for (let i = 0; i < 12; i++) total[i] += c[i];
  const key = opts.key ? { ...opts.key } : estimateKey(Array.from(total));
  const maxE = Math.max(...segE, 1e-9);
  const K = templates.length;
  const sparse = !!feat.sparse;
  const dia = sparse ? params.sparseDiatonic : params.diatonicBias;
  const S = [];
  for (let s = 0; s < nSeg; s++) {
    const c = segC[s], bb = segB[s];
    let n = 0; for (let i = 0; i < 12; i++) n += c[i] * c[i]; n = Math.sqrt(n);
    let bmax = 0; for (let i = 0; i < 12; i++) bmax = Math.max(bmax, bb[i]);
    const row = new Float64Array(K + 1);
    const silent = segE[s] < maxE * 0.04 || n < 1e-6;
    const mx = chromaMax(c);
    const strong = isStrongBeat(s, feat.downbeatIndex, feat.meter);
    for (let k = 0; k < K; k++) {
      const tp = templates[k];
      let dot = 0; for (let i = 0; i < 12; i++) dot += c[i] * tp.t[i];
      let sc = n > 0 ? dot / n : 0;
      if (bmax > 0) sc += params.bassBoost * (bb[tp.root] / bmax) - params.bassOffset;
      sc += tp.prior * params.priorScale;
      const qid = QUALITIES[tp.q].id;
      if (qid === '' || qid === 'm') sc += params.triadBonus;
      else if (qid === '7' || qid === 'M7' || qid === 'm7') sc += params.seventhBonus;
      else sc -= params.colorPenalty;
      const extraIv = EXTRA_IV[qid];
      if (extraIv != null && params.extPenalty > 0) {
        const pc = (tp.root + extraIv) % 12;
        const ratio = c[pc] / mx;
        if (ratio < params.extMin) sc -= params.extPenalty * (params.extMin - ratio) / params.extMin;
      }
      if (diatonic(tp, key)) sc += dia;
      if (sparse) {
        sc += 0.08 * functionBias(tp.root, key);
        // Chord tones on strong beats count; leftover pitch classes that are
        // not in the template are treated as possible passing tones.
        let off = 0, on = 0;
        const set = new Set(tp.pcs);
        for (let i = 0; i < 12; i++) {
          if (c[i] <= 0) continue;
          if (set.has(i)) on += c[i]; else off += c[i];
        }
        if (strong) sc += 0.05 * on - 0.08 * off;
        else sc += 0.02 * on - params.passingScale * 0.06 * off;
        // A single melody pitch that is a chord tone of this candidate.
        if ((feat.uniquePcs[s] || 0) <= 1) {
          let peak = 0, ppc = 0;
          for (let i = 0; i < 12; i++) if (c[i] > peak) { peak = c[i]; ppc = i; }
          if (peak > 0 && set.has(ppc)) sc += strong ? 0.10 : 0.04;
        }
      }
      row[k] = silent ? 0 : sc;
    }
    row[K] = silent ? 1 : params.nScore;
    S.push(row);
  }
  return { S, key, K, templates, maxE, params, sparse };
}

function applyProgressionPrior(S, templates, key, sparse) {
  if (!sparse || S.length < 2) return S;
  const K = templates.length;
  // Soften isolated beats toward neighbors' likely functions. The actual
  // sequence prior is applied as a cheap second pass after a first Viterbi.
  const path = viterbiDecode(S, { beta: 22, switchCost: 6 });
  const out = S.map(row => Float64Array.from(row));
  for (let s = 1; s < S.length; s++) {
    const prevK = path[s - 1];
    if (prevK === K) continue;
    const prevRoot = templates[prevK].root;
    for (let k = 0; k < K; k++) {
      out[s][k] += progBonus(prevRoot, templates[k].root, key);
    }
  }
  return out;
}

function barSpans(nSeg, downbeatIndex, meter) {
  const m = meter || 4;
  const db = Math.min(Math.max(0, downbeatIndex || 0), Math.max(0, nSeg - 1));
  const first = db % m === 0 ? 0 : (db % m) - m;
  const bars = [];
  for (let b0 = first; b0 < nSeg; b0 += m) bars.push([b0, Math.min(nSeg, b0 + m)]);
  return bars;
}

function sumRows(S, a, b) {
  const K1 = S[0].length;
  const row = new Float64Array(K1);
  let n = 0;
  for (let s = Math.max(0, a); s < Math.min(S.length, b); s++) {
    for (let k = 0; k < K1; k++) row[k] += S[s][k];
    n++;
  }
  if (n) for (let k = 0; k < K1; k++) row[k] /= n;
  return row;
}

export function barCandidates(S, templates, flats, opts = {}) {
  const nSeg = S.length;
  const bars = barSpans(nSeg, opts.downbeatIndex, opts.meter);
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const [a, b] = bars[i];
    if (b <= 0 || a >= nSeg) continue;
    const row = sumRows(S, a, b);
    out.push({
      bar: i,
      beatStart: Math.max(0, a),
      beatEnd: b,
      candidates: rankScoreRow(row, templates, flats, opts.n || 3),
    });
  }
  return out;
}

function labelsFromPath(feat, path, templates, K, flats, params) {
  const { bounds, segB } = feat;
  const nSeg = bounds.length - 1;
  const labels = new Array(nSeg);
  const engineParams = ENGINE_PARAMS;
  for (let s = 0; s < nSeg;) {
    let j = s + 1;
    while (j < nSeg && path[j] === path[s]) j++;
    const k = path[s];
    let name = 'N';
    if (k !== K) {
      const tp = templates[k];
      const bb = new Float64Array(12);
      for (let i = s; i < j; i++) for (let p = 0; p < 12; p++) bb[p] += (segB[i] && segB[i][p]) || 0;
      // Slash from the note bass profile, using the engine's spelling rules
      // only when the bass peak is a chord tone and clearly above the root.
      name = spellNoteChord(tp.root, tp.q, bb, flats);
    }
    for (let i = s; i < j; i++) labels[i] = name;
    s = j;
  }
  return labels;
}

const SLASH_TONE = {
  '': [4, 7], 'm': [3, 7], '7': [4, 7, 10], 'M7': [4, 7, 11], 'm7': [3, 7, 10],
  'sus4': [5, 7], 'sus2': [2, 7], '6': [4, 7], 'm6': [3, 7], 'add9': [4, 7],
  '7sus4': [5, 7, 10], 'dim': [3, 6], 'aug': [4, 8], 'm7-5': [3, 6, 10], 'dim7': [3, 6, 9],
};

function spellNoteChord(root, qi, bb, flats) {
  let sum = 0, peak = 0, peakPc = 0;
  for (let i = 0; i < 12; i++) {
    sum += bb[i];
    if (bb[i] > peak) { peak = bb[i]; peakPc = i; }
  }
  let bass = null;
  if (peak > 0 && sum > 0 && bb[root] < peak * 0.88) {
    const iv = (peakPc - root + 12) % 12;
    const tones = SLASH_TONE[QUALITIES[qi].id] || [];
    const isTone = tones.indexOf(iv) >= 0;
    const passing = !isTone && (iv === 10 || iv === 11);
    if ((isTone || passing) && peak / (bb[root] + 1e-12) >= 1.25 && peak / sum >= 0.34) bass = peakPc;
  }
  let q = qi;
  if (bass !== null) {
    const iv = (bass - root + 12) % 12;
    const id = QUALITIES[qi].id;
    if (id === 'm7' && iv === 10) q = QUALITIES.findIndex(x => x.id === 'm');
    else if (id === 'M7' && iv === 11) q = QUALITIES.findIndex(x => x.id === '');
  }
  return chordName(root, q, flats, bass);
}

function refineKeyFromPath(path, templates, K, bounds, key) {
  const dur = new Map();
  for (let s = 0; s < path.length; s++) {
    if (path[s] !== K) dur.set(path[s], (dur.get(path[s]) || 0) + bounds[s + 1] - bounds[s]);
  }
  let best = null;
  for (let t = 0; t < 12; t++) for (const mode of ['major', 'minor']) {
    const kk = { tonic: t, mode };
    let sc = 0;
    for (const [k, d] of dur) {
      const tp = templates[k];
      if (diatonic(tp, kk)) sc += d;
      if (tp.root === t && ((mode === 'major' && [0, 3, 2].includes(tp.q)) || (mode === 'minor' && [1, 4].includes(tp.q)))) sc += 0.6 * d;
      if (tp.root === (t + 7) % 12 && (tp.q === 0 || tp.q === 2)) sc += 0.15 * d;
    }
    if (!best || sc > best.sc) best = { sc, ...kk };
  }
  if (best && best.sc > 0) { key.tonic = best.tonic; key.mode = best.mode; }
  return key;
}

export function chordsFromNotes(notes, bounds, opts = {}) {
  const feat = extractNoteFeatures(notes, bounds, opts);
  if (!feat.bounds || feat.bounds.length < 2) {
    return {
      labels: [], bounds: bounds || [], key: { tonic: 0, mode: 'major', name: 'C' },
      downbeatIndex: 0, candidates: [], sparse: true, feat, S: [],
    };
  }
  const scored = scoreNoteSegments(feat, opts);
  let S = applyProgressionPrior(scored.S, scored.templates, scored.key, feat.sparse);
  const sw = feat.sparse ? (scored.params.sparseSwitch) : scored.params.switchCost;
  const path = viterbiDecode(S, { beta: scored.params.beta, switchCost: sw });
  const key = refineKeyFromPath(path, scored.templates, scored.K, feat.bounds, { ...scored.key });
  const flats = useFlats(key);
  let labels = labelsFromPath(feat, path, scored.templates, scored.K, flats, scored.params);
  const candidates = barCandidates(S, scored.templates, flats, {
    downbeatIndex: opts.downbeatIndex || 0, meter: opts.meter || 4, n: 3,
  });
  // Sparse melody rarely supports a mid-bar chord change. Hold the bar winner
  // unless a beat is silent.
  if (feat.sparse) {
    for (const bar of candidates) {
      const lab = bar.candidates[0] ? bar.candidates[0].label : null;
      if (!lab) continue;
      for (let i = bar.beatStart; i < bar.beatEnd && i < labels.length; i++) {
        if (labels[i] !== 'N') labels[i] = lab;
      }
    }
  }
  return {
    duration: feat.duration,
    bpm: feat.bpm,
    key: { tonic: key.tonic, mode: key.mode, name: (flats ? NOTE_FLAT : NOTE_SHARP)[key.tonic] + (key.mode === 'minor' ? 'm' : '') },
    bounds: feat.bounds,
    labels,
    downbeatIndex: opts.downbeatIndex || 0,
    candidates,
    sparse: feat.sparse,
    meanPcs: feat.meanPcs,
    feat,
    S,
    path,
    K: scored.K,
    templates: scored.templates,
    flats,
  };
}

export function chordsFromTab(tab, bounds, opts = {}) {
  return chordsFromNotes(notesFromTabSlots(tab, bounds), bounds, opts);
}

function mixRows(a, b, wa, wb) {
  const n = Math.min(a.length, b.length);
  const out = [];
  for (let s = 0; s < n; s++) {
    const row = new Float64Array(a[s].length);
    for (let k = 0; k < row.length; k++) row[k] = wa * a[s][k] + wb * b[s][k];
    out.push(row);
  }
  return out;
}

function alignTemplates(noteScored, audioScored) {
  // Both vocabularies are 12 roots × QUALITIES, same order as engine templates
  // only if we used harmonic templates. Note templates follow the same root/q
  // loop, so index k matches.
  if (noteScored.K === audioScored.K) return true;
  return false;
}

export function fuseChordScores(audioFeat, noteFeat, opts = {}) {
  const params = { ...DEFAULT_NOTE_PARAMS, ...(opts.params || {}) };
  const wa = opts.audioWeight != null ? opts.audioWeight : params.fusionAudio;
  const wn = opts.notesWeight != null ? opts.notesWeight : params.fusionNotes;
  const audioScored = scoreChordSegments(audioFeat, opts.engineOpts || {});
  const noteScored = scoreNoteSegments(noteFeat, opts);
  if (!alignTemplates(noteScored, audioScored)) {
    throw new Error('note/audio template size mismatch');
  }
  // Map note scores onto the engine template index (same root/quality order).
  const S = mixRows(audioScored.S, noteScored.S, wa, wn);
  const fusedFeat = {
    ...audioFeat,
    segB: audioFeat.segB.map((bb, i) => {
      const out = new Float64Array(12);
      const nb = noteFeat.segB[i] || bb;
      for (let p = 0; p < 12; p++) out[p] = 0.55 * bb[p] + 0.45 * (nb[p] || 0);
      return out;
    }),
  };
  const decoded = decodeFromScores(fusedFeat, {
    S, key: audioScored.key, K: audioScored.K, templates: audioScored.templates,
    maxE: audioScored.maxE, params: audioScored.params,
  }, opts.engineOpts || {});
  const flats = decoded.flats;
  decoded.candidates = barCandidates(S, audioScored.templates, flats, {
    downbeatIndex: opts.downbeatIndex || decoded.downbeatIndex || 0,
    meter: opts.meter || 4, n: 3,
  });
  decoded.audioScores = audioScored;
  decoded.noteScores = noteScored;
  decoded.weights = { audio: wa, notes: wn };
  return decoded;
}

export function fuseFromNotes(audioFeat, notes, opts = {}) {
  const noteFeat = extractNoteFeatures(notes, audioFeat.bounds, {
    ...opts, duration: audioFeat.duration, bpm: audioFeat.bpm, sr: audioFeat.sr,
  });
  return fuseChordScores(audioFeat, noteFeat, opts);
}

export function disagreeBars(audioLabels, noteLabels, opts = {}) {
  const n = Math.min(audioLabels.length, noteLabels.length);
  const bars = barSpans(n, opts.downbeatIndex, opts.meter);
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const [a, b] = bars[i];
    let differ = false;
    for (let s = Math.max(0, a); s < Math.min(n, b); s++) {
      if (rootQual(audioLabels[s]) !== rootQual(noteLabels[s])) { differ = true; break; }
    }
    if (differ) out.push(i);
  }
  return out;
}

function rootQual(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return label;
  return p.root + ':' + (p.qual || '');
}

export function topCandidatesForBar(fusion, notes, audio, barIndex, opts = {}) {
  const pick = [];
  const add = (src, label) => {
    if (!label) return;
    if (pick.some(p => p.label === label && p.source === src)) return;
    pick.push({ source: src, label });
  };
  const barOf = (res) => {
    if (!res) return null;
    if (res.candidates && res.candidates[barIndex]) return res.candidates[barIndex];
    return null;
  };
  const fBar = barOf(fusion), nBar = barOf(notes), aBar = barOf(audio);
  if (fBar && fBar.candidates[0]) add('fusion', fBar.candidates[0].label);
  if (nBar && nBar.candidates[0]) add('notes', nBar.candidates[0].label);
  if (aBar && aBar.candidates[0]) add('audio', aBar.candidates[0].label);
  // Fill to 3 from remaining ranked lists.
  const rest = [];
  for (const bar of [fBar, nBar, aBar]) {
    if (!bar) continue;
    for (const c of bar.candidates) rest.push(c.label);
  }
  for (const lab of rest) {
    if (pick.length >= 3) break;
    if (!pick.some(p => p.label === lab)) pick.push({ source: 'alt', label: lab });
  }
  return pick.slice(0, 3);
}

export function keyNameFrom(key) {
  if (!key) return '';
  const flats = useFlats(key);
  return (flats ? NOTE_FLAT : NOTE_SHARP)[key.tonic] + (key.mode === 'minor' ? 'm' : '');
}

// Harmonic templates stay available for callers that want the engine match.
export function engineTemplates() {
  return getChordTemplates();
}
