// mir_eval-style metrics in plain JS (no Python dependency).

import { parseChord } from '../js/engine.js';

export function labelAt(segs, t) {
  for (const s of segs) {
    if (t >= s.start && t < s.end) return s.label;
  }
  if (segs.length && t >= segs[segs.length - 1].end - 1e-6) return segs[segs.length - 1].label;
  return 'N';
}

function rootOf(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  return p ? String(p.root) : 'N';
}

function majminOf(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return 'N';
  const q = p.qual || '';
  if (q === 'm' || q === 'm7' || q === 'm6' || q === 'm7-5') return p.root + ':min';
  if (q === 'dim' || q === 'dim7') return p.root + ':dim';
  if (q === 'aug') return p.root + ':aug';
  if (q === 'sus4' || q === 'sus2' || q === '7sus4') return p.root + ':' + q;
  return p.root + ':maj';
}

function fullOf(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return label;
  const bass = p.bass != null && p.bass !== p.root ? '/' + p.bass : '';
  return p.root + ':' + (p.qual || '') + bass;
}

function bassOf(label) {
  if (!label || label === 'N') return null;
  const p = parseChord(label);
  if (!p) return null;
  return p.bass != null ? p.bass : p.root;
}

function overlap(a0, a1, b0, b1) {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

// Duration-weighted scores by sampling a dense grid (10 ms), which matches
// mir_eval's continuous comparison closely enough for 30 s excerpts.
export function scoreChords(refSegs, estBounds, estLabels, duration, { hop = 0.01 } = {}) {
  const estSegs = [];
  for (let i = 0; i < estLabels.length; i++) {
    estSegs.push({ start: estBounds[i], end: estBounds[i + 1], label: estLabels[i] || 'N' });
  }
  const dur = duration || Math.max(
    refSegs.length ? refSegs[refSegs.length - 1].end : 0,
    estSegs.length ? estSegs[estSegs.length - 1].end : 0,
  );
  let n = 0, root = 0, majmin = 0, full = 0;
  const conf = {
    majminSwap: 0, wrongRoot: 0, slash: 0, extension: 0, nVsChord: 0, other: 0, ok: 0,
  };
  for (let t = hop / 2; t < dur; t += hop) {
    const r = labelAt(refSegs, t);
    const e = labelAt(estSegs, t);
    n++;
    if (rootOf(r) === rootOf(e)) root++;
    if (majminOf(r) === majminOf(e)) majmin++;
    if (fullOf(r) === fullOf(e)) { full++; conf.ok++; continue; }
    const rp = parseChord(r), ep = parseChord(e);
    if ((r === 'N') !== (e === 'N')) { conf.nVsChord++; continue; }
    if (!rp || !ep) { conf.other++; continue; }
    if (rp.root !== ep.root) { conf.wrongRoot++; continue; }
    const rmm = majminOf(r), emm = majminOf(e);
    if (rmm !== emm) { conf.majminSwap++; continue; }
    const rb = bassOf(r), eb = bassOf(e);
    if (rb !== eb) { conf.slash++; continue; }
    conf.extension++;
  }
  return {
    frames: n,
    root: n ? root / n : 0,
    majmin: n ? majmin / n : 0,
    full: n ? full / n : 0,
    conf,
  };
}

// Segmentation: directional Hamming (mir_eval.segment.detection-style).
// underSeg: how much estimated segments span multiple reference chords
// overSeg: how much reference segments are split by estimates
export function scoreSegmentation(refSegs, estBounds, estLabels, duration) {
  const estSegs = [];
  for (let i = 0; i < estLabels.length; i++) {
    estSegs.push({ start: estBounds[i], end: estBounds[i + 1], label: estLabels[i] || 'N' });
  }
  // merge consecutive identical labels
  const merge = (segs) => {
    const out = [];
    for (const s of segs) {
      const last = out[out.length - 1];
      if (last && last.label === s.label && Math.abs(last.end - s.start) < 1e-4) last.end = s.end;
      else out.push({ ...s });
    }
    return out;
  };
  const R = merge(refSegs);
  const E = merge(estSegs);
  const dur = duration || (R.length ? R[R.length - 1].end : 0);
  const dirHam = (A, B) => {
    // For each segment in A, max overlap with any B segment; miss = duration - that
    let miss = 0, tot = 0;
    for (const a of A) {
      const len = Math.max(0, a.end - a.start);
      tot += len;
      let best = 0;
      for (const b of B) best = Math.max(best, overlap(a.start, a.end, b.start, b.end));
      miss += len - best;
    }
    return tot ? 1 - miss / tot : 1;
  };
  return {
    underSeg: dirHam(E, R), // estimated pieces covered by a single ref segment
    overSeg: dirHam(R, E),
    nRef: R.length,
    nEst: E.length,
    duration: dur,
  };
}

export function scoreBeats(refBeats, estBeats, { fTol = 0.07 } = {}) {
  const R = (refBeats || []).slice().sort((a, b) => a - b);
  const E = (estBeats || []).slice().sort((a, b) => a - b);
  const used = new Uint8Array(E.length);
  let hit = 0;
  for (const t of R) {
    let best = -1, bd = fTol;
    for (let i = 0; i < E.length; i++) {
      if (used[i]) continue;
      const d = Math.abs(E[i] - t);
      if (d <= bd) { bd = d; best = i; }
    }
    if (best >= 0) { used[best] = 1; hit++; }
  }
  const p = E.length ? hit / E.length : 0;
  const r = R.length ? hit / R.length : 0;
  const f = p + r ? 2 * p * r / (p + r) : 0;
  // tempo from median IOI
  const ioi = (xs) => {
    if (xs.length < 2) return null;
    const d = [];
    for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1]);
    d.sort((a, b) => a - b);
    return d[d.length >> 1];
  };
  const rI = ioi(R), eI = ioi(E);
  const refBpm = rI ? 60 / rI : null;
  const estBpm = eI ? 60 / eI : null;
  let tempoOk = false;
  if (refBpm && estBpm) {
    const ratios = [1, 2, 0.5, 3, 1 / 3];
    tempoOk = ratios.some(k => Math.abs(estBpm * k - refBpm) / refBpm <= 0.08);
  }
  return { precision: p, recall: r, f, hit, nRef: R.length, nEst: E.length, refBpm, estBpm, tempoOk };
}

function greedyMatch(ref, est, { onsetTol = 0.05, pitch = false } = {}) {
  const used = new Uint8Array(est.length);
  const pairs = [];
  for (let i = 0; i < ref.length; i++) {
    let best = -1, bd = onsetTol;
    for (let j = 0; j < est.length; j++) {
      if (used[j]) continue;
      if (pitch && est[j].midi !== ref[i].midi) continue;
      const d = Math.abs(est[j].t0 - ref[i].t0);
      if (d <= bd) { bd = d; best = j; }
    }
    if (best >= 0) {
      used[best] = 1;
      pairs.push({ ri: i, ej: best });
    }
  }
  return pairs;
}

function prf(hit, nEst, nRef) {
  const p = nEst ? hit / nEst : 0;
  const r = nRef ? hit / nRef : 0;
  const f = p + r ? 2 * p * r / (p + r) : 0;
  return { precision: p, recall: r, f, hit, nEst, nRef };
}

export function scoreNotes(refNotes, estNotes, { onsetTol = 0.05 } = {}) {
  const R = refNotes || [];
  const E = estNotes || [];
  const onsetPairs = greedyMatch(R, E, { onsetTol, pitch: false });
  const pitchPairs = greedyMatch(R, E, { onsetTol, pitch: true });
  let tabHit = 0;
  for (const { ri, ej } of pitchPairs) {
    const r = R[ri], e = E[ej];
    if (r.string != null && e.string != null && r.string === e.string) {
      const rf = r.fret != null ? r.fret : (r.string != null ? r.midi - openMidi(r.string) : null);
      const ef = e.fret != null ? e.fret : (e.string != null ? e.midi - openMidi(e.string) : null);
      if (rf != null && ef != null && rf === ef) tabHit++;
    }
  }
  return {
    onset: prf(onsetPairs.length, E.length, R.length),
    onsetPitch: prf(pitchPairs.length, E.length, R.length),
    tabExact: prf(tabHit, E.length, R.length),
    tabExactOnMatched: pitchPairs.length ? tabHit / pitchPairs.length : 0,
  };
}

const OPEN = [40, 45, 50, 55, 59, 64];
function openMidi(stringNo) { return OPEN[6 - stringNo]; }

export function notesFromSlots(slots, bounds, division) {
  const notes = [];
  const div = division || 2;
  if (!slots || !bounds) return notes;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot) continue;
    const beat = Math.floor(i / div);
    const sub = i % div;
    if (beat + 1 >= bounds.length) continue;
    const t0 = bounds[beat] + (sub / div) * (bounds[beat + 1] - bounds[beat]);
    const t1 = bounds[beat] + ((sub + 1) / div) * (bounds[beat + 1] - bounds[beat]);
    const list = slot.notes ? slot.notes : (slot.midi != null ? [slot] : []);
    for (const n of list) {
      if (!n || n.midi == null) continue;
      const string = n.string || null;
      const fret = string ? n.midi - openMidi(string) : null;
      notes.push({ t0, t1, midi: n.midi, string, fret });
    }
  }
  return notes;
}

export function mean(xs) {
  if (!xs.length) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

export function pct(x) { return (100 * x).toFixed(1) + '%'; }
