// Guitar TAB transcription — monophonic lead / riff.
// Runs in the analysis worker and in Node tests. No network, no libraries.
//
// Pitch: harmonic-peak isolation (broadband percussion is attenuated) followed
// by YIN (normalized autocorrelation) inside the guitar range E2–E6.
// Rhythm: notes shorter than 60 ms are dropped, then onsets snap to the
// song's beat grid at an 8th- or 16th-note subdivision.
// Fingering: Viterbi over (string, fret) in standard tuning, preferring open
// strings, frets 0–12, and small hand moves. Capo and transpose shift the
// sounding pitch; a position that would fall off the neck is reassigned.

export const OPEN_MIDI = [40, 45, 50, 55, 59, 64]; // string 6 → string 1
export const TAB_LABELS = ['e', 'B', 'G', 'D', 'A', 'E']; // staff order, string 1 → 6
export const MIDI_LO = 40;
export const MIDI_HI = 88;

const WIN = 2048;
const HOP = 256;
const YIN_N = 4096;
const F_LO = 78;
const F_HI = 1400;

export function openMidi(stringNo) {
  return OPEN_MIDI[6 - stringNo];
}

function hannAt(i, n) {
  return 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
}

function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const ang = sign * 2 * Math.PI / len;
    const wRe = Math.cos(ang), wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cRe = 1, cIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const tRe = re[i + j + half] * cRe - im[i + j + half] * cIm;
        const tIm = re[i + j + half] * cIm + im[i + j + half] * cRe;
        re[i + j + half] = re[i + j] - tRe;
        im[i + j + half] = im[i + j] - tIm;
        re[i + j] += tRe;
        im[i + j] += tIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

function makeBuffers() {
  return {
    win: new Float64Array(WIN),
    re: new Float64Array(WIN),
    im: new Float64Array(WIN),
    hre: new Float64Array(WIN),
    him: new Float64Array(WIN),
    mag: new Float64Array(WIN / 2 + 1),
    env: new Float64Array(WIN / 2 + 1),
    yinRe: new Float64Array(YIN_N),
    yinIm: new Float64Array(YIN_N),
    prefix: new Float64Array(WIN + 1),
    cmnd: new Float64Array(WIN),
  };
}

function movingAverage(mag, env, radius) {
  const n = mag.length;
  const tmp = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) tmp[i + 1] = tmp[i] + mag[i];
  for (let k = 0; k < n; k++) {
    const a = Math.max(0, k - radius);
    const b = Math.min(n, k + radius + 1);
    env[k] = (tmp[b] - tmp[a]) / (b - a);
  }
}

// Keep narrow spectral peaks. A snare/hat is nearly flat, so it falls away
// and the time signal YIN sees is mostly the harmonic (guitar) part.
function harmonicTime(buf) {
  const { win, re, im, hre, him, mag, env } = buf;
  re.fill(0); im.fill(0);
  for (let i = 0; i < WIN; i++) re[i] = win[i];
  fft(re, im, false);
  const bins = WIN / 2;
  for (let k = 0; k <= bins; k++) mag[k] = Math.hypot(re[k], im[k]);
  movingAverage(mag, env, 18);
  hre.fill(0); him.fill(0);
  const kLo = 2;
  const kHi = bins - 1;
  for (let k = kLo; k <= kHi; k++) {
    if (mag[k] < mag[k - 1] || mag[k] < mag[k + 1]) continue;
    if (mag[k] < env[k] * 2.15) continue;
    hre[k] = re[k]; him[k] = im[k];
    hre[WIN - k] = re[WIN - k]; him[WIN - k] = im[WIN - k];
  }
  fft(hre, him, true);
}

function spectralFlatness(mag, sr) {
  const k0 = Math.max(1, Math.floor(80 * WIN / sr));
  const k1 = Math.min(mag.length - 2, Math.ceil(5000 * WIN / sr));
  let logSum = 0, sum = 0, n = 0, peak = 0;
  for (let k = k0; k <= k1; k++) {
    const m = mag[k] + 1e-12;
    logSum += Math.log(m);
    sum += m;
    if (mag[k] > peak) peak = mag[k];
    n++;
  }
  if (!n || sum <= 0) return { flat: 1, peakiness: 0 };
  const geo = Math.exp(logSum / n);
  const arith = sum / n;
  return { flat: geo / arith, peakiness: peak / arith };
}

function harmonicHits(mag, env, sr, freq) {
  let hits = 0;
  for (let h = 1; h <= 6; h++) {
    const f = freq * h;
    if (f >= sr * 0.46) break;
    const k = Math.round(f * WIN / sr);
    if (k <= 1 || k >= mag.length - 1) break;
    const m = Math.max(mag[k - 1], mag[k], mag[k + 1]);
    if (m > env[k] * 2.0) hits++;
  }
  return hits;
}

function hpsLevel(mag, sr, freq) {
  let log = 0, terms = 0;
  for (let h = 1; h <= 4; h++) {
    const f = freq * h;
    if (f >= sr * 0.46) break;
    const k = Math.round(f * WIN / sr);
    if (k <= 0 || k >= mag.length - 1) break;
    const m = Math.max(mag[k - 1] || 0, mag[k], mag[k + 1] || 0);
    log += Math.log(m + 1e-12);
    terms++;
  }
  return terms >= 3 ? Math.exp(log / terms) : 0;
}

function yinPitch(samples, n, sr, buf) {
  const { yinRe, yinIm, prefix, cmnd } = buf;
  yinRe.fill(0); yinIm.fill(0);
  prefix[0] = 0;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    yinRe[i] = s;
    energy += s * s;
    prefix[i + 1] = energy;
  }
  if (energy < 1e-12) return null;
  fft(yinRe, yinIm, false);
  const N = yinRe.length;
  for (let i = 0; i < N; i++) {
    yinRe[i] = yinRe[i] * yinRe[i] + yinIm[i] * yinIm[i];
    yinIm[i] = 0;
  }
  fft(yinRe, yinIm, true);
  const tauMin = Math.max(2, Math.floor(sr / F_HI));
  const tauMax = Math.min(n - 2, Math.ceil(sr / F_LO));
  cmnd[0] = 1;
  let acc = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let d = prefix[n - tau] + (prefix[n] - prefix[tau]) - 2 * yinRe[tau];
    if (d < 0) d = 0;
    acc += d;
    cmnd[tau] = acc > 0 ? (d * tau) / acc : 1;
  }
  const TH = 0.16;
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (cmnd[t] < TH) {
      while (t + 1 <= tauMax && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    let best = 1, bi = tauMin;
    for (let t = tauMin; t <= tauMax; t++) if (cmnd[t] < best) { best = cmnd[t]; bi = t; }
    if (best > 0.30) return null;
    tau = bi;
  }
  let better = tau;
  if (tau > tauMin && tau < tauMax) {
    const s0 = cmnd[tau - 1], s1 = cmnd[tau], s2 = cmnd[tau + 1];
    const den = s0 - 2 * s1 + s2;
    if (den !== 0) {
      const delta = 0.5 * (s0 - s2) / den;
      if (delta > -0.9 && delta < 0.9) better = tau + delta;
    }
  }
  const freq = sr / better;
  if (!(freq > 0) || freq < F_LO || freq > F_HI + 40) return null;
  return { freq, conf: 1 - cmnd[tau], midi: 69 + 12 * Math.log2(freq / 440) };
}

function correctOctave(pitch, mag, env, sr) {
  let freq = pitch.freq;
  let midi = pitch.midi;
  for (let step = 0; step < 2; step++) {
    const half = freq / 2;
    if (half < F_LO) break;
    const halfHits = harmonicHits(mag, env, sr, half);
    if (halfHits < 3) break;
    if (hpsLevel(mag, sr, half) > hpsLevel(mag, sr, freq) * 1.75) {
      freq = half;
      midi = 69 + 12 * Math.log2(freq / 440);
    } else break;
  }
  return { freq, conf: pitch.conf, midi };
}

function consider(pitch, mag, env, sr, flat) {
  if (!pitch || pitch.conf < 0.74) return null;
  if (pitch.midi < MIDI_LO - 0.6 || pitch.midi > MIDI_HI + 0.6) return null;
  const hits = harmonicHits(mag, env, sr, pitch.freq);
  if (hits < 2) return null;
  if (flat > 0.55 && hits < 3) return null;
  if (flat > 0.72) return null;
  return correctOctave(pitch, mag, env, sr);
}

function shortEnergy(x, center) {
  const half = 256;
  const a = Math.max(0, center - half);
  const b = Math.min(x.length, center + half);
  let s = 0;
  for (let i = a; i < b; i++) s += x[i] * x[i];
  const n = b - a;
  return n ? Math.sqrt(s / n) : 0;
}

function trackPitch(x, sr, onProgress) {
  const buf = makeBuffers();
  const frames = [];
  const last = x.length - WIN;
  if (last < 0) return frames;
  const total = Math.floor(last / HOP) + 1;
  let peak = 0;
  for (let f = 0, o = 0; o <= last; f++, o += HOP) {
    const win = buf.win;
    let rms = 0;
    for (let i = 0; i < WIN; i++) {
      const s = x[o + i] || 0;
      win[i] = s * hannAt(i, WIN);
      rms += s * s;
    }
    rms = Math.sqrt(rms / WIN);
    const atk = shortEnergy(x, o + (WIN >> 1));
    if (rms > peak) peak = rms;
    harmonicTime(buf);
    const { flat } = spectralFlatness(buf.mag, sr);
    const raw = yinPitch(win, WIN, sr, buf);
    const harm = yinPitch(buf.hre, WIN, sr, buf);
    let chosen = null;
    const rawOk = consider(raw, buf.mag, buf.env, sr, flat);
    const harmOk = consider(harm, buf.mag, buf.env, sr, flat);
    if (rawOk && harmOk && Math.abs(rawOk.midi - harmOk.midi) < 0.8) {
      chosen = rawOk.conf >= harmOk.conf ? rawOk : harmOk;
    } else if (rawOk && flat < 0.42) chosen = rawOk;
    else if (harmOk) chosen = harmOk;
    else if (rawOk && flat < 0.55) chosen = rawOk;
    frames.push({
      t: (o + WIN / 2) / sr,
      rms,
      atk,
      flat,
      midi: chosen ? chosen.midi : 0,
      conf: chosen ? chosen.conf : 0,
      voiced: !!chosen,
    });
    if (onProgress && f % 48 === 0) onProgress('音程を解析中…', 0.08 + 0.72 * (f / total));
  }
  const thr = Math.max(1e-5, peak * 0.045);
  for (const fr of frames) if (fr.rms < thr) fr.voiced = false;
  // 3-frame median so a one-frame octave hop does not split a note
  const sm = frames.map(fr => fr.midi);
  for (let i = 1; i < frames.length - 1; i++) {
    if (!frames[i].voiced) continue;
    const w = [];
    for (let j = i - 1; j <= i + 1; j++) if (frames[j].voiced) w.push(frames[j].midi);
    if (w.length >= 2) sm[i] = median(w);
  }
  for (let i = 0; i < frames.length; i++) if (frames[i].voiced) frames[i].midi = sm[i];
  return frames;
}

function median(a) {
  const b = a.slice().sort((x, y) => x - y);
  const m = b.length >> 1;
  return b.length % 2 ? b[m] : 0.5 * (b[m - 1] + b[m]);
}

function segmentNotes(frames, sr) {
  const hopT = HOP / sr;
  const notes = [];
  let cur = null;
  const finish = () => {
    if (!cur) return;
    const dur = (cur.end - cur.start + 1) * hopT;
    const midi = Math.round(median(cur.midis));
    if (dur >= 0.06 && midi >= MIDI_LO && midi <= MIDI_HI) {
      notes.push({ t0: cur.t0, t1: frames[cur.end].t, midi, energy: cur.energy, onset: !!cur.onset });
    }
    cur = null;
  };
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f.voiced) {
      if (cur && (i - cur.end) * hopT > 0.05) finish();
      continue;
    }
    if (!cur) {
      cur = { start: i, end: i, t0: f.t, midis: [f.midi], energy: f.rms, onset: false };
      continue;
    }
    const med = median(cur.midis);
    const jump = Math.abs(f.midi - med) > 0.72;
    const look = Math.max(3, Math.round(0.07 / hopT));
    const prev = i >= look ? frames[i - look] : null;
    const dt = (i - cur.start) * hopT;
    // Short window (~23 ms) so a re-pluck of the same pitch rises clear of the decay.
    const onset = dt > 0.08 && prev && f.atk > prev.atk * 1.75 && f.atk > frames[i - 1].atk * 1.2;
    const gap = (i - cur.end) * hopT > 0.05;
    if (gap || jump || onset) {
      finish();
      cur = { start: i, end: i, t0: f.t, midis: [f.midi], energy: f.rms, onset: !!(onset && !jump && !gap) };
    } else {
      cur.end = i;
      cur.midis.push(f.midi);
      cur.energy += f.rms;
    }
  }
  finish();
  // merge same-pitch fragments split by a tiny gap (decay ripple, not a rest)
  const merged = [];
  for (const n of notes) {
    const prev = merged[merged.length - 1];
    if (prev && prev.midi === n.midi && !n.onset && n.t0 - prev.t1 < 0.055) {
      prev.t1 = n.t1;
      prev.energy += n.energy;
    } else merged.push({ ...n });
  }
  return merged.filter(n => n.t1 - n.t0 >= 0.06);
}

function beatIndex(t, bounds) {
  const last = bounds.length - 2;
  if (last < 0) return 0;
  if (t <= bounds[0]) return 0;
  if (t >= bounds[last]) return last;
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bounds[mid] <= t) lo = mid; else hi = mid - 1;
  }
  return lo;
}

export function chooseDivision(notes, bounds) {
  if (!notes || notes.length < 4) return 2;
  let off = 0, counted = 0;
  for (const note of notes) {
    if (note.t0 < bounds[0] - 0.02 || note.t0 > bounds[bounds.length - 1] + 0.02) continue;
    const bi = beatIndex(note.t0, bounds);
    const dur = bounds[bi + 1] - bounds[bi];
    if (!(dur > 0)) continue;
    let frac = (note.t0 - bounds[bi]) / dur;
    if (frac < 0) frac = 0;
    if (frac > 1) frac = 1;
    counted++;
    const dist8 = Math.min(Math.abs(frac), Math.abs(frac - 0.5), Math.abs(frac - 1));
    const q = Math.round(frac * 4);
    const dist16 = Math.abs(frac - q / 4);
    const odd = q % 2 === 1;
    if (odd && dist16 <= 0.1 && dist8 >= 0.12) off++;
  }
  return counted && off / counted >= 0.18 ? 4 : 2;
}

function quantize(notes, bounds, division) {
  const nBeats = Math.max(0, bounds.length - 1);
  const slots = new Array(nBeats * division).fill(null);
  for (const note of notes) {
    let bi = beatIndex(note.t0, bounds);
    const dur = Math.max(1e-6, bounds[bi + 1] - bounds[bi]);
    let frac = (note.t0 - bounds[bi]) / dur;
    if (note.t0 < bounds[0]) { bi = 0; frac = 0; }
    let sub = Math.round(frac * division);
    if (sub >= division) { sub = 0; bi += 1; }
    if (sub < 0) sub = 0;
    if (bi < 0 || bi >= nBeats) continue;
    const idx = bi * division + sub;
    const prev = slots[idx];
    if (!prev || note.energy > prev.energy) {
      slots[idx] = { midi: note.midi, energy: note.energy, string: null, lock: false };
    }
  }
  return slots;
}

// Position / shape costs. Tuned on GuitarSet train players (see eval/REPORT.md).
export const TAB_COST = {
  open: 0,
  fretLin: 0.055,
  fretBase: 0.42,
  highFret: 0.32,
  handMove: 0.62,
  stringMove: 0.26,
  span: 0.12,
  stretch: 0.40,
  openBonus: 0.08,
};
TAB_COST.handMove = 0.85;

function posCost(fret) {
  if (fret <= 0) return TAB_COST.open;
  if (fret <= 12) return TAB_COST.fretBase + TAB_COST.fretLin * fret;
  return TAB_COST.fretBase + TAB_COST.fretLin * 12 + TAB_COST.highFret * (fret - 12);
}

export function slotNotes(slot) {
  if (!slot) return [];
  if (Array.isArray(slot.notes)) return slot.notes.filter(n => n && n.midi != null);
  if (slot.midi != null) return [slot];
  return [];
}

export function packSlot(notes) {
  const list = (notes || []).filter(n => n && n.midi != null);
  if (!list.length) return null;
  if (list.length === 1) {
    const n = list[0];
    return { midi: n.midi, string: n.string || null, lock: !!n.lock };
  }
  return { notes: list.map(n => ({ midi: n.midi, string: n.string || null, lock: !!n.lock })) };
}

function noteOnString(slot, string) {
  for (const n of slotNotes(slot)) if (n.string === string) return n;
  return null;
}

export function positionsFor(midi, opts = {}) {
  const transpose = opts.transpose || 0;
  const capo = opts.capo || 0;
  const maxFret = opts.maxFret ?? 24;
  const target = midi + transpose;
  if (!Number.isFinite(target)) return [];
  const out = [];
  for (let string = 1; string <= 6; string++) {
    const fret = target - openMidi(string) - capo;
    if (fret >= -1e-6 && fret <= maxFret + 1e-6) {
      const fr = Math.round(fret);
      if (Math.abs(fret - fr) < 1e-3 && fr >= 0 && fr <= maxFret) out.push({ string, fret: fr });
    }
  }
  out.sort((a, b) => posCost(a.fret) - posCost(b.fret) || b.string - a.string);
  return out;
}

function choosePath(candsList) {
  const n = candsList.length;
  const dp = candsList.map(cs => new Float64Array(cs.length));
  const back = candsList.map(cs => new Int16Array(cs.length));
  const hand = candsList.map(cs => new Float64Array(cs.length));
  for (let i = 0; i < n; i++) {
    const cs = candsList[i];
    for (let k = 0; k < cs.length; k++) {
      const pc = posCost(cs[k].fret);
      if (i === 0) {
        dp[i][k] = pc;
        hand[i][k] = cs[k].fret > 0 ? cs[k].fret : 0;
        continue;
      }
      let best = Infinity, bi = 0, bh = 0;
      const ps = candsList[i - 1];
      for (let p = 0; p < ps.length; p++) {
        const h0 = hand[i - 1][p];
        const h1 = cs[k].fret > 0 ? cs[k].fret : h0;
        const cost = dp[i - 1][p] + Math.abs(h1 - h0) * 0.62 + Math.abs(cs[k].string - ps[p].string) * 0.26;
        if (cost < best) { best = cost; bi = p; bh = h1; }
      }
      dp[i][k] = best + pc;
      back[i][k] = bi;
      hand[i][k] = bh;
    }
  }
  const choice = new Array(n);
  let k = 0;
  for (let j = 1; j < candsList[n - 1].length; j++) if (dp[n - 1][j] < dp[n - 1][k]) k = j;
  for (let i = n - 1; i >= 0; i--) {
    choice[i] = k;
    k = i > 0 ? back[i][k] : 0;
  }
  return choice;
}

// slots: (null | { midi, string?, lock? })[]
// Fills string. Locked, still-playable strings stay put.
export function assignPositions(slots, opts = {}) {
  const maxFret = opts.maxFret ?? 18;
  const noteIdx = [];
  const cands = [];
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!s || s.midi == null) continue;
    let cs;
    if (s.lock && s.string) {
      const fret = s.midi + (opts.transpose || 0) - openMidi(s.string) - (opts.capo || 0);
      const fr = Math.round(fret);
      if (Math.abs(fret - fr) < 1e-3 && fr >= 0 && fr <= Math.max(maxFret, 24)) cs = [{ string: s.string, fret: fr }];
      else cs = positionsFor(s.midi, { ...opts, maxFret });
    } else cs = positionsFor(s.midi, { ...opts, maxFret });
    if (!cs.length && maxFret < 24) cs = positionsFor(s.midi, { ...opts, maxFret: 24 });
    noteIdx.push(i);
    cands.push(cs);
  }
  const out = slots.map(s => (s && s.midi != null ? { midi: s.midi, string: s.string || null, lock: !!s.lock } : null));
  let start = 0;
  const flush = (end) => {
    if (end <= start) return;
    const group = cands.slice(start, end);
    if (group.some(cs => !cs.length)) return;
    const choice = choosePath(group);
    for (let g = 0; g < group.length; g++) {
      const pick = group[g][choice[g]];
      if (!pick) continue;
      out[noteIdx[start + g]].string = pick.string;
    }
  };
  for (let i = 0; i < cands.length; i++) {
    if (!cands[i].length) {
      out[noteIdx[i]].string = null;
      flush(i);
      start = i + 1;
    }
  }
  flush(cands.length);
  for (const s of out) if (s && s.energy != null) delete s.energy;
  return out;
}

// Keep every fingering that still lands on the neck; re-voice only the rest.
export function fitToInstrument(slots, opts = {}) {
  if (!slots) return slots;
  const maxKeep = opts.maxFret ?? 24;
  const capo = opts.capo || 0, transpose = opts.transpose || 0;
  return slots.map(slot => {
    const notes = slotNotes(slot);
    if (!notes.length) return null;
    const fitted = notes.map(n => {
      const copy = { midi: n.midi, string: n.string || null, lock: false };
      if (n.string) {
        const fret = n.midi + transpose - openMidi(n.string) - capo;
        const fr = Math.round(fret);
        if (Math.abs(fret - fr) < 1e-3 && fr >= 0 && fr <= maxKeep) copy.lock = true;
      }
      return copy;
    });
    if (fitted.length === 1) {
      const assigned = assignPositions(fitted, { transpose, capo, maxFret: 18 });
      const s = assigned[0];
      if (!s) return null;
      return { midi: s.midi, string: s.string, lock: !!(notes[0].lock && s.string === notes[0].string) };
    }
    const locked = fitted.every(n => n.lock);
    if (locked) return packSlot(fitted);
    const raw = fitted.map(n => ({ midi: n.midi, energy: 1 }));
    const shaped = assignPolyphonicShapes([raw], { transpose, capo, maxFret: 18 })[0];
    return shaped;
  });
}

export function concertMidi(string, fret, opts = {}) {
  return openMidi(string) + (opts.capo || 0) + fret - (opts.transpose || 0);
}

export function soundingFret(slot, opts = {}) {
  if (!slot) return null;
  const note = slot.midi != null ? slot : (slotNotes(slot)[0] || null);
  if (!note || !note.string || note.midi == null) return null;
  const fret = note.midi + (opts.transpose || 0) - openMidi(note.string) - (opts.capo || 0);
  if (!Number.isFinite(fret)) return null;
  return Math.round(fret);
}

export function soundingFretOnString(slot, string, opts = {}) {
  const note = noteOnString(slot, string);
  if (!note) return null;
  return soundingFret(note, opts);
}

export function barsPerRow(division, width) {
  const narrow = (width || 0) < 560;
  if ((division || 2) >= 4) return narrow ? 1 : 2;
  return narrow ? 2 : 4;
}

function defaultBounds(x, sr, bpm) {
  const beat = 60 / (bpm || 120);
  const dur = x.length / sr;
  const bounds = [];
  for (let t = 0; t < dur - 0.02; t += beat) bounds.push(t);
  if (bounds.length < 2) bounds.push(dur);
  else if (bounds[bounds.length - 1] < dur) bounds.push(dur);
  return bounds;
}

export function transcribeTab(x, sr, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const transpose = opts.transpose || 0;
  const capo = opts.capo || 0;
  let bounds = opts.bounds;
  if (!bounds || bounds.length < 2) bounds = defaultBounds(x, sr, opts.bpm);
  onProgress('音程を解析中…', 0.05);
  const frames = trackPitch(x, sr, onProgress);
  onProgress('音符を区切っています…', 0.84);
  const notes = segmentNotes(frames, sr);
  const division = chooseDivision(notes, bounds);
  onProgress('リズムを揃えています…', 0.9);
  let slots = quantize(notes, bounds, division);
  onProgress('指板に配置しています…', 0.95);
  slots = assignPositions(slots, { transpose, capo, maxFret: 18 }).map(s => (s ? { midi: s.midi, string: s.string, lock: false } : null));
  onProgress('完了', 1);
  const result = { division, slots, engine: 'yin' };
  if (opts.debug) result.notes = notes;
  return result;
}

function quantizePoly(notes, bounds, division) {
  const nBeats = Math.max(0, bounds.length - 1);
  const slots = Array.from({ length: nBeats * division }, () => []);
  for (const note of notes) {
    let bi = beatIndex(note.t0, bounds);
    const dur = Math.max(1e-6, bounds[bi + 1] - bounds[bi]);
    let frac = (note.t0 - bounds[bi]) / dur;
    if (note.t0 < bounds[0]) { bi = 0; frac = 0; }
    let sub = Math.round(frac * division);
    if (sub >= division) { sub = 0; bi += 1; }
    if (sub < 0) sub = 0;
    if (bi < 0 || bi >= nBeats) continue;
    const idx = bi * division + sub;
    const bucket = slots[idx];
    const same = bucket.find(n => n.midi === note.midi);
    if (same) {
      if ((note.energy || 0) > (same.energy || 0)) {
        same.energy = note.energy;
        same.t1 = note.t1;
      }
    } else bucket.push({ midi: note.midi, energy: note.energy || 0.5, t1: note.t1 });
  }
  // Keep the loudest 6 notes (one per string) in each slot.
  return slots.map(bucket => {
    bucket.sort((a, b) => (b.energy || 0) - (a.energy || 0));
    return bucket.slice(0, 6).sort((a, b) => a.midi - b.midi);
  });
}

function shapeCost(assign) {
  let cost = 0, minF = 99, maxF = 0, nFretted = 0;
  const used = new Set();
  for (const p of assign) {
    if (used.has(p.string)) return Infinity;
    used.add(p.string);
    cost += posCost(p.fret);
    if (p.fret > 0) {
      nFretted++;
      if (p.fret < minF) minF = p.fret;
      if (p.fret > maxF) maxF = p.fret;
    } else cost -= TAB_COST.openBonus;
  }
  if (nFretted >= 2) {
    const span = maxF - minF;
    cost += TAB_COST.span * span;
    if (span > 4) cost += TAB_COST.stretch * (span - 4);
  }
  return cost;
}

function enumerateShapes(notes, opts) {
  const maxFret = opts.maxFret ?? 18;
  const cands = notes.map(n => positionsFor(n.midi, { ...opts, maxFret }));
  if (cands.some(c => !c.length)) {
    // Retry with the full neck before giving up on a note.
    for (let i = 0; i < cands.length; i++) {
      if (!cands[i].length) cands[i] = positionsFor(notes[i].midi, { ...opts, maxFret: 24 });
    }
  }
  const shapes = [];
  const cur = [];
  const used = new Uint8Array(7);
  const walk = (i) => {
    if (shapes.length > 80) return;
    if (i === notes.length) {
      shapes.push(cur.map((p, k) => ({ midi: notes[k].midi, string: p.string, fret: p.fret })));
      return;
    }
    const list = cands[i];
    if (!list.length) return;
    for (const p of list) {
      if (used[p.string]) continue;
      used[p.string] = 1;
      cur.push(p);
      walk(i + 1);
      cur.pop();
      used[p.string] = 0;
    }
  };
  walk(0);
  if (!shapes.length) {
    // Independent fallback: place each note on its cheapest free string.
    const taken = new Set();
    const fallback = [];
    for (let i = 0; i < notes.length; i++) {
      const pick = (cands[i] || []).find(p => !taken.has(p.string));
      if (!pick) continue;
      taken.add(pick.string);
      fallback.push({ midi: notes[i].midi, string: pick.string, fret: pick.fret });
    }
    if (fallback.length) shapes.push(fallback);
  }
  shapes.sort((a, b) => shapeCost(a) - shapeCost(b));
  return shapes.slice(0, 24);
}

function handOf(shape) {
  let s = 0, n = 0;
  for (const p of shape) if (p.fret > 0) { s += p.fret; n++; }
  return n ? s / n : 0;
}

export function assignPolyphonicShapes(polySlots, opts = {}) {
  const n = polySlots.length;
  const shapesAt = polySlots.map(notes => notes.length ? enumerateShapes(notes, opts) : []);
  const dp = shapesAt.map(sh => new Float64Array(Math.max(1, sh.length)));
  const back = shapesAt.map(sh => new Int16Array(Math.max(1, sh.length)));
  let prevIdx = -1;
  for (let i = 0; i < n; i++) {
    const sh = shapesAt[i];
    if (!sh.length) continue;
    for (let k = 0; k < sh.length; k++) {
      const local = shapeCost(sh[k]);
      if (prevIdx < 0) {
        dp[i][k] = local;
        continue;
      }
      const prev = shapesAt[prevIdx];
      let best = Infinity, bi = 0;
      const h1 = handOf(sh[k]);
      for (let p = 0; p < prev.length; p++) {
        const h0 = handOf(prev[p]);
        const move = Math.abs(h1 - h0) * TAB_COST.handMove;
        const v = dp[prevIdx][p] + move;
        if (v < best) { best = v; bi = p; }
      }
      dp[i][k] = best + local;
      back[i][k] = bi;
    }
    prevIdx = i;
  }
  const chosen = new Array(n).fill(null);
  let last = -1;
  for (let i = n - 1; i >= 0; i--) if (shapesAt[i].length) { last = i; break; }
  if (last < 0) return polySlots.map(() => null);
  let k = 0;
  for (let j = 1; j < shapesAt[last].length; j++) if (dp[last][j] < dp[last][k]) k = j;
  for (let i = last; i >= 0; i--) {
    if (!shapesAt[i].length) continue;
    chosen[i] = shapesAt[i][k];
    // walk back to previous occupied slot
    let p = i - 1;
    while (p >= 0 && !shapesAt[p].length) p--;
    if (p >= 0) k = back[i][k];
  }
  return chosen.map((shape, i) => {
    if (!shape) return null;
    return packSlot(shape.map(p => ({ midi: p.midi, string: p.string, lock: false })));
  });
}

export function transcribeTabFromNotes(notes, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const transpose = opts.transpose || 0;
  const capo = opts.capo || 0;
  let bounds = opts.bounds;
  if (!bounds || bounds.length < 2) {
    const dur = notes.length ? Math.max(...notes.map(n => n.t1 || n.t0)) + 0.3 : 1;
    bounds = [];
    const beat = 60 / (opts.bpm || 120);
    for (let t = 0; t < dur - 0.02; t += beat) bounds.push(t);
    if (bounds.length < 2) bounds.push(dur);
    else if (bounds[bounds.length - 1] < dur) bounds.push(dur);
  }
  onProgress('リズムを揃えています…', 0.88);
  const division = chooseDivision(notes, bounds);
  const raw = quantizePoly(notes, bounds, division);
  onProgress('指板に配置しています…', 0.94);
  const slots = assignPolyphonicShapes(raw, { transpose, capo, maxFret: 18 });
  const result = { division, slots, engine: opts.engine || 'notes' };
  if (opts.debug) result.notes = notes;
  return result;
}

export function measureSpans(nBeats, downbeatIndex, meter) {
  const m = meter || 4;
  const bars = [];
  if (nBeats <= 0) return bars;
  const db = Math.min(Math.max(0, downbeatIndex || 0), nBeats - 1);
  const first = db % m === 0 ? 0 : db % m - m;
  for (let b0 = first; b0 < nBeats; b0 += m) bars.push([b0, b0 + m]);
  return bars;
}

export function trimTabBars(song, bars) {
  const labels = song.labels || [];
  const n = labels.length;
  const div = song.tab && song.tab.division ? song.tab.division : 2;
  const slots = (song.tab && song.tab.slots) || [];
  const empty = ([a, b]) => {
    for (let i = Math.max(0, a); i < Math.min(n, b); i++) {
      if (labels[i] && labels[i] !== 'N') return false;
      for (let s = 0; s < div; s++) if (slotNotes(slots[i * div + s]).length) return false;
    }
    // beats that exist only as tab slots past the label array
    const nBeats = song.bounds ? song.bounds.length - 1 : n;
    for (let i = Math.max(0, a); i < Math.min(nBeats, b); i++) {
      for (let s = 0; s < div; s++) if (slotNotes(slots[i * div + s]).length) return false;
    }
    return true;
  };
  const out = bars.slice();
  while (out.length && empty(out[0])) out.shift();
  while (out.length && empty(out[out.length - 1])) out.pop();
  return out;
}

function cellText(fret) {
  if (fret == null || fret < 0) return '---';
  if (fret < 10) return '-' + fret + '-';
  return String(fret) + '-';
}

function barChordName(song, a, b, show) {
  const labels = song.labels || [];
  const names = [];
  const n = labels.length;
  for (let i = Math.max(0, a); i < Math.min(b, n); i++) {
    const lab = labels[i];
    if (!lab || lab === 'N') continue;
    const name = show(lab);
    if (name && names[names.length - 1] !== name) names.push(name);
  }
  return names.join(' ');
}

export function exportTabAscii(song, opt = {}) {
  const show = opt.show || (label => label);
  const m = song.meter || 4;
  const capo = song.capo || 0;
  const tr = song.transpose || 0;
  const lines = [];
  lines.push('曲名: ' + (opt.title || song.name || '無題'));
  lines.push(`BPM: ${song.bpm ? Math.round(song.bpm) : '?'} / 拍子: ${m}/4 / カポ: ${capo} / 移調: ${tr > 0 ? '+' : ''}${tr}`);
  lines.push(capo ? `（数字はカポ${capo}からのフレット）` : '（数字はフレット。0は開放）');
  if (!song.tab || !song.tab.slots) {
    lines.push('');
    lines.push('(タブ譜なし)');
    return lines.join('\n');
  }
  const div = song.tab.division || 2;
  const nBeats = song.bounds ? song.bounds.length - 1 : Math.floor(song.tab.slots.length / div);
  const bars = trimTabBars(song, measureSpans(nBeats, song.downbeatIndex || 0, m));
  lines.push('');
  const perLine = 2;
  const opts = { transpose: tr, capo };
  for (let i = 0; i < bars.length; i += perLine) {
    const group = bars.slice(i, i + perLine);
    let chordLine = '  ';
    const staff = TAB_LABELS.map(label => label + '|');
    group.forEach(([a, b], gi) => {
      const cols = [];
      for (let beat = Math.max(0, a); beat < Math.min(b, nBeats); beat++) {
        for (let s = 0; s < div; s++) cols.push(song.tab.slots[beat * div + s] || null);
      }
      if (!cols.length) cols.push(null);
      const w = cols.length * 3;
      const name = barChordName(song, a, b, show).slice(0, w);
      chordLine += name.padEnd(w, ' ');
      if (gi < group.length - 1) chordLine += ' ';
      for (let string = 1; string <= 6; string++) {
        let body = '';
        for (const slot of cols) {
          const fret = slot ? soundingFretOnString(slot, string, opts) : null;
          const shown = fret != null && fret >= 0 && fret <= 24 ? fret : null;
          body += cellText(shown);
        }
        staff[string - 1] += body + '|';
      }
    });
    if (!group.length) continue;
    lines.push(chordLine.replace(/\s+$/, ''));
    for (const row of staff) lines.push(row);
    lines.push('');
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}
