// Chord detection engine — runs fully in the browser (and in Node for tests).
// No network, no external libraries.
// Front end: downsample → STFT → harmonic/percussive separation → chroma from
// the harmonic spectrogram and beats from the percussive onset.

export const NOTE_SHARP = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
export const NOTE_FLAT  = ['C','Db','D','Eb','E','F','Gb','G','Ab','A','Bb','B'];

// Rarer qualities carry a more negative prior so they win only when the
// extra tone is actually in the spectrum. Indices 0–6 stay stable: diatonic
// and key refinement refer to them by number.
export const QUALITIES = [
  { id: '',      iv: [0,4,7],       w: [1,1,1],           prior: 0 },
  { id: 'm',     iv: [0,3,7],       w: [1,1,1],           prior: 0 },
  { id: '7',     iv: [0,4,7,10],    w: [1,1,0.8,0.8],     prior: -0.03 },
  { id: 'M7',    iv: [0,4,7,11],    w: [1,1,0.8,0.8],     prior: -0.035 },
  { id: 'm7',    iv: [0,3,7,10],    w: [1,1,0.8,0.8],     prior: -0.03 },
  { id: 'sus4',  iv: [0,5,7],       w: [1,1,1],           prior: -0.04 },
  { id: 'sus2',  iv: [0,2,7],       w: [1,1,1],           prior: -0.05 },
  { id: '6',     iv: [0,4,7,9],     w: [1,1,0.85,0.8],    prior: -0.032 },
  { id: 'm6',    iv: [0,3,7,9],     w: [1,1,0.85,0.8],    prior: -0.035 },
  { id: 'add9',  iv: [0,4,7,2],     w: [1,1,0.9,0.8],     prior: -0.028 },
  { id: '7sus4', iv: [0,5,7,10],    w: [1,1,0.9,0.62],    prior: -0.07 },
  { id: 'dim',   iv: [0,3,6],       w: [1,1,1],           prior: -0.085 },
  { id: 'aug',   iv: [0,4,8],       w: [1,1,1],           prior: -0.095 },
  { id: 'm7-5',  iv: [0,3,6,10],    w: [1,1,0.9,0.7],     prior: -0.075 },
  { id: 'dim7',  iv: [0,3,6,9],     w: [1,1,1,1],         prior: -0.095 },
];

// Tunable decode / front-end knobs. Defaults match the hand-set engine so
// synthetic regression stays unchanged unless eval/tune.mjs writes new values.
export const DEFAULT_ENGINE_PARAMS = {
  beta: 30,
  switchCost: 4,
  diatonicBias: 0.03,
  bassBoost: 0.12,
  bassOffset: 0.04,
  nScore: 0.45,
  priorScale: 1,
  triadBonus: 0,
  seventhBonus: 0,
  colorPenalty: 0,
  extPenalty: 0.10,
  extMin: 0.42,
  beatShift: 0,
  noisyFlat: 0.32,
  chromaHi: 2300,
  chromaFade: 1200,
  slashToneRatio: 1.22,
  slashPassRatio: 1.45,
  slashToneShare: 0.30,
  slashPassShare: 0.38,
  slashRootKeep: 0.90,
  harmWeights: [1, 0.6, 0.45, 0.3, 0.2, 0.15],
};

export let ENGINE_PARAMS = { ...DEFAULT_ENGINE_PARAMS, harmWeights: DEFAULT_ENGINE_PARAMS.harmWeights.slice() };

export function setEngineParams(p = {}) {
  ENGINE_PARAMS = {
    ...DEFAULT_ENGINE_PARAMS,
    ...p,
    harmWeights: (p.harmWeights || DEFAULT_ENGINE_PARAMS.harmWeights).slice(),
  };
  TEMPLATES = buildTemplates(ENGINE_PARAMS);
  return ENGINE_PARAMS;
}

function P(opts) {
  return (opts && opts.params) ? { ...ENGINE_PARAMS, ...opts.params } : ENGINE_PARAMS;
}

// ---------- FFT ----------
class FFT {
  constructor(n) {
    this.n = n;
    const bits = Math.round(Math.log2(n));
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0, x = i;
      for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos(2 * Math.PI * i / n);
      this.sin[i] = -Math.sin(2 * Math.PI * i / n);
    }
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
  }
  // magnitude spectrum of real input (already windowed)
  mag(input, out) {
    const n = this.n, re = this.re, im = this.im, rev = this.rev;
    for (let i = 0; i < n; i++) { re[rev[i]] = input[i]; im[rev[i]] = 0; }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0, k = 0; j < half; j++, k += step) {
          const l = i + j + half, c = this.cos[k], s = this.sin[k];
          const tr = re[l] * c - im[l] * s, ti = re[l] * s + im[l] * c;
          re[l] = re[i + j] - tr; im[l] = im[i + j] - ti;
          re[i + j] += tr; im[i + j] += ti;
        }
      }
    }
    for (let i = 0; i <= n / 2; i++) out[i] = Math.hypot(re[i], im[i]);
    return out;
  }
}

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  return w;
}

// ---------- Onset envelope / tempo / beats ----------
// Half-wave envelope with the local mean removed, so tempo sees peaks not sustain.
function shapeEnvelope(env, fps) {
  const frames = env.length;
  const W = Math.max(1, Math.round(0.25 * fps));
  const out = new Float64Array(frames);
  const pre = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) pre[i + 1] = pre[i] + env[i];
  for (let i = 0; i < frames; i++) {
    const a = Math.max(0, i - W), b = Math.min(frames, i + W + 1);
    const m = (pre[b] - pre[a]) / (b - a);
    out[i] = Math.max(0, env[i] - m);
  }
  return out;
}

function estimatePeriod(env, fps) {
  const minLag = Math.max(2, Math.floor(fps * 60 / 200));
  const maxLag = Math.ceil(fps * 60 / 50);
  const n = env.length;
  if (n < maxLag * 3) return null;
  let mean = 0; for (let i = 0; i < n; i++) mean += env[i]; mean /= n;
  const e = new Float64Array(n); for (let i = 0; i < n; i++) e[i] = env[i] - mean;
  const ac = new Float64Array(2 * maxLag + 2);
  for (let l = minLag; l <= Math.min(2 * maxLag + 1, n - 1); l++) {
    let s = 0; for (let i = l; i < n; i++) s += e[i] * e[i - l];
    ac[l] = s / (n - l);
  }
  let best = -Infinity, bestL = minLag;
  let bestFast = -Infinity, bestFastL = -1;
  for (let l = minLag; l <= maxLag; l++) {
    const bpm = 60 * fps / l;
    // Prefer a quarter-note tempo in 70–160. 160–200 is considered only after
    // the main search, and only when that faster pulse clearly beats half tempo.
    let w;
    if (bpm >= 70 && bpm <= 160) w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 108) / 0.8, 2));
    else if (bpm < 70) w = 0.42 * Math.exp(-0.5 * Math.pow(Math.log2(Math.max(bpm, 1) / 70) / 0.38, 2));
    else w = 0.42 * Math.exp(-0.5 * Math.pow(Math.log2(bpm / 160) / 0.38, 2));
    const v = (ac[l] + 0.5 * (ac[2 * l] || 0)) * w;
    if (bpm > 160 && bpm <= 200) {
      if (v > bestFast) { bestFast = v; bestFastL = l; }
      continue;
    }
    if (v > best) { best = v; bestL = l; }
  }
  if (bestFastL > 0 && bestFast > best * 1.12) { best = bestFast; bestL = bestFastL; }
  // parabolic refine
  let p = bestL;
  if (bestL > minLag && bestL < maxLag) {
    const a = ac[bestL - 1], b = ac[bestL], c = ac[bestL + 1];
    const d = a - 2 * b + c;
    if (d < 0) {
      const delta = 0.5 * (a - c) / d;
      if (delta > -1 && delta < 1) p = bestL + delta;
    }
  }
  return foldTempoOctave(p, ac, fps, minLag, maxLag);
}

// If the best lag is slower than 70 BPM, take the double-time pulse when it
// still correlates. Do not fold 160–200 BPM down to half: those tempi are real.
function foldTempoOctave(lag, ac, fps, minLag, maxLag) {
  let l = lag;
  const bpm = 60 * fps / l;
  const base = ac[Math.max(0, Math.min(ac.length - 1, Math.round(l)))] || 0;
  if (bpm < 70 && bpm > 0) {
    const l2 = l / 2;
    const i2 = Math.round(l2);
    const bpm2 = 60 * fps / l2;
    if (i2 >= minLag && i2 <= maxLag && bpm2 <= 200 && (ac[i2] || 0) > 0.46 * (base || 1e-9)) l = l2;
  }
  return l;
}

// After tracking, slide the beat grid by a fraction of a hop so reported times
// sit on the onset rather than the STFT window center.
function alignBeatsToOnsets(beatTimes, env, fps, period, frame0) {
  if (!beatTimes.length || !env.length) return beatTimes;
  const periodSec = period / fps;
  let bestShift = 0, best = -Infinity;
  const maxShift = Math.min(0.18, periodSec * 0.35);
  for (let shift = -maxShift; shift <= maxShift + 1e-9; shift += 0.005) {
    let s = 0;
    for (const t of beatTimes) {
      // env[f] belongs to the STFT window center, which is also how beat times
      // are reported. frame0 is that center time of frame 0.
      const f = Math.round((t + shift - frame0) * fps);
      if (f >= 1 && f < env.length - 1) s += env[f] + 0.5 * env[f - 1] + 0.5 * env[f + 1];
    }
    // Prefer no shift unless another phase is clearly stronger.
    if (shift === 0) s *= 1.04;
    if (s > best) { best = s; bestShift = shift; }
  }
  return beatTimes.map(t => Math.max(0, t + bestShift));
}

// Nudge each beat onto the nearest onset so a window does not sit across a hit.
function snapBeats(frames, env, period) {
  const rad = Math.max(1, Math.round(period * 0.12));
  const out = new Array(frames.length);
  let prev = -1;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    let best = f, bv = -Infinity;
    const a = Math.max(prev + 1, f - rad), b = Math.min(env.length - 1, f + rad);
    for (let j = a; j <= b; j++) if (env[j] >= bv) { bv = env[j]; best = j; }
    if (best <= prev) best = Math.min(env.length - 1, Math.max(prev + 1, f));
    out[i] = best;
    prev = best;
  }
  return out;
}

function trackBeats(env, period) {
  const n = env.length;
  let sd = 0, m = 0;
  for (let i = 0; i < n; i++) m += env[i]; m /= n;
  for (let i = 0; i < n; i++) sd += (env[i] - m) ** 2; sd = Math.sqrt(sd / n) || 1;
  // light smoothing
  const loc = new Float64Array(n);
  const r = Math.max(1, Math.round(period / 16));
  for (let i = 0; i < n; i++) {
    let s = 0, c = 0;
    for (let j = -r; j <= r; j++) { const k = i + j; if (k >= 0 && k < n) { const g = Math.exp(-0.5 * (j / (r / 1.5 + 1e-9)) ** 2); s += g * env[k]; c += g; } }
    loc[i] = s / c / sd;
  }
  const score = new Float64Array(n), back = new Int32Array(n).fill(-1);
  const tight = 100;
  const lo = Math.round(2 * period), hi = Math.round(period / 2);
  for (let t = 0; t < n; t++) {
    let best = -Infinity, bi = -1;
    for (let p = Math.max(0, t - lo); p <= t - hi; p++) {
      const v = score[p] - tight * Math.log((t - p) / period) ** 2;
      if (v > best) { best = v; bi = p; }
    }
    if (bi >= 0 && best > 0) { score[t] = loc[t] + best; back[t] = bi; }
    else score[t] = loc[t];
  }
  let end = n - 1, bs = -Infinity;
  for (let t = Math.max(0, n - Math.round(period)); t < n; t++) if (score[t] > bs) { bs = score[t]; end = t; }
  const beats = [];
  for (let t = end; t >= 0; t = back[t]) { beats.push(t); if (back[t] < 0) break; }
  beats.reverse();
  return beats;
}

// ---------- Chroma ----------
// Chord energy lives in roughly 65 Hz–2 kHz. Above ~1.2 kHz, vocals, cymbals
// and distortion harmonics take over, so that region is faded out. Bass chroma
// stays in 55–250 Hz and ignores the sub-55 Hz kick thump.
function chordBand(f, hi = 2300, fade = 1200) {
  if (f < 55 || f > hi) return 0;
  if (f < 65) return (f - 55) / 10;
  if (f <= fade) return 1;
  const mid = Math.min(hi - 50, fade + 800);
  // Gentle: still ~0.45 at 2 kHz, gone by 2.3 kHz. Guitar harmonics stay;
  // cymbal hash and screaming distortion do not.
  if (f <= mid) {
    const t = (f - fade) / Math.max(1, mid - fade);
    return 1 - 0.55 * (0.5 - 0.5 * Math.cos(Math.PI * t));
  }
  return 0.45 * (hi - f) / Math.max(1, hi - mid);
}
function bassBand(f) {
  // About E2–D3 at full weight, then a short tail so the octave of a low bass
  // note still counts (C/G needs G3). Cut below 55 Hz (kick) and above ~210 Hz
  // so a chord-tone fifth in the midrange is not labeled as the bass.
  if (f < 55 || f > 210) return 0;
  if (f < 65) return (f - 55) / 10;
  if (f <= 147) return 1;
  return Math.max(0, (207 - f) / 60);
}

let _whiten = null;
function whitenScratch(n) {
  if (!_whiten || _whiten.n < n) {
    _whiten = { n, logm: new Float64Array(n), pre: new Float64Array(n + 1), white: new Float64Array(n) };
  }
  return _whiten;
}

function l2norm(v) {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n);
  if (n > 1e-12) { const inv = 1 / n; for (let i = 0; i < v.length; i++) v[i] *= inv; }
  return n;
}

// Log-magnitude excess over a local average, so a broadband floor (hats, hiss,
// distorted fuzz) cannot pile the same bias into every pitch class.
function spectralWhiten(mag, kLo, kHi, sr, N) {
  const sc = whitenScratch(kHi + 2);
  const logm = sc.logm, pre = sc.pre, white = sc.white;
  let rawMax = 0;
  for (let k = kLo; k <= kHi; k++) if (mag[k] > rawMax) rawMax = mag[k];
  const floor = rawMax * 1e-8 + 1e-18;
  for (let k = kLo; k <= kHi; k++) logm[k] = Math.log(mag[k] + floor);
  pre[kLo] = 0;
  for (let k = kLo; k <= kHi; k++) pre[k + 1] = pre[k] + logm[k];
  const radius = Math.max(4, Math.round(280 * N / sr));
  // Peaky guitar spectra need only a little tilt removal. A flat, noisy
  // magnitude (drums, distortion, hiss) gets a stronger whitening.
  let arith = 0, logSum = 0, cnt = 0;
  for (let k = kLo; k <= kHi; k += 2) {
    const v = mag[k] + floor;
    arith += v; logSum += Math.log(v); cnt++;
  }
  const flat = Math.exp(logSum / cnt) / (arith / cnt + 1e-18);
  // Tonal guitar is already a set of peaks; whitening it reshuffles qualities.
  // Flatten the floor only when the frame is actually noisy.
  const tilt = flat > 0.32 ? 0.55 : 0;
  for (let k = kLo; k <= kHi; k++) {
    const a = Math.max(kLo, k - radius), b = Math.min(kHi, k + radius);
    const geo = Math.exp((pre[b + 1] - pre[a]) / (b - a + 1));
    white[k] = mag[k] / Math.pow(geo + floor, tilt);
  }
  return white;
}

function peaksToChroma(mag, sr, N, tuning, chroma, bass, noisy) {
  const kmin = Math.max(2, Math.floor((noisy ? 55 : 50) * N / sr));
  const kmax = Math.min(mag.length - 2, N / 2 - 2, Math.ceil((noisy ? 2000 : 2100) * N / sr));
  if (kmax <= kmin + 2) return 0;
  let mx = 0;
  for (let k = kmin; k <= kmax; k++) if (mag[k] > mx) mx = mag[k];
  if (mx <= 0) return 0;
  // Noisy frames are whitened so a broadband floor cannot vote for every pitch.
  const white = noisy ? spectralWhiten(mag, kmin, kmax, sr, N) : null;
  let wMax = mx;
  if (white) {
    wMax = 0;
    for (let k = kmin; k <= kmax; k++) if (white[k] > wMax) wMax = white[k];
    if (wMax <= 0) return 0;
  }
  const thr = noisy ? wMax * 0.02 : mx * 0.015;
  let energy = 0;
  for (let k = kmin; k <= kmax; k++) {
    const b = mag[k];
    const ampSrc = white ? white[k] : b;
    if (ampSrc < thr || b < mag[k - 1] || b < mag[k + 1]) continue;
    const la = Math.log(mag[k - 1] + 1e-12), lb = Math.log(b + 1e-12), lc = Math.log(mag[k + 1] + 1e-12);
    const den = la - 2 * lb + lc;
    const delta = den < 0 ? 0.5 * (la - lc) / den : 0;
    const f = (k + delta) * sr / N;
    if (!(f > 0)) continue;
    const midi = 69 + 12 * Math.log2(f / 440) - tuning;
    const r = Math.round(midi), dev = Math.abs(midi - r);
    if (dev > 0.4) continue;
    const a = Math.log(1 + 30 * ampSrc / (white ? wMax : mx)) * (1 - dev / 0.5);
    if (a <= 0) continue;
    const pc = ((r % 12) + 12) % 12;
    let w = 1;
    if (r < 40) w = Math.max(0, (r - 30) / 10);
    if (r > 84) w = Math.max(0, 1 - (r - 84) / 12);
    if (noisy) w *= chordBand(f, peaksToChroma._hi || 2300, peaksToChroma._fade || 1200);
    if (w > 0) chroma[pc] += a * w;
    if (bass && r >= 36 && r <= 55 && f >= 55) bass[pc] += a * (r <= 50 ? 1 : (56 - r) / 6) * (noisy ? bassBand(f) : 1);
    energy += a;
  }
  return energy;
}

function estimateTuning(x, sr) {
  const N = 8192, hop = 8192;
  const fft = new FFT(N), win = hann(N), buf = new Float64Array(N), mag = new Float64Array(N / 2 + 1);
  let sx = 0, sy = 0;
  const frames = Math.floor((x.length - N) / hop) + 1;
  const kmin = Math.floor(80 * N / sr), kmax = Math.ceil(1500 * N / sr);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < N; i++) buf[i] = x[o + i] * win[i];
    fft.mag(buf, mag);
    let mx = 0; for (let k = kmin; k <= kmax; k++) if (mag[k] > mx) mx = mag[k];
    if (mx <= 1e-6) continue;
    for (let k = kmin; k <= kmax; k++) {
      const b = mag[k];
      if (b < mx * 0.1 || b < mag[k - 1] || b < mag[k + 1]) continue;
      const la = Math.log(mag[k - 1] + 1e-12), lb = Math.log(b), lc = Math.log(mag[k + 1] + 1e-12);
      const den = la - 2 * lb + lc;
      const delta = den < 0 ? 0.5 * (la - lc) / den : 0;
      const midi = 69 + 12 * Math.log2((k + delta) * sr / N / 440);
      const ang = 2 * Math.PI * (midi - Math.round(midi));
      sx += b * Math.cos(ang); sy += b * Math.sin(ang);
    }
  }
  if (sx === 0 && sy === 0) return 0;
  return Math.atan2(sy, sx) / (2 * Math.PI);
}

// 2:1 decimation with a short lowpass so the STFT can run near 11 kHz.
function decimate2(x) {
  const n = x.length >> 1;
  const y = new Float64Array(n);
  if (n === 0) return y;
  y[0] = x[0];
  for (let i = 1; i < n - 1; i++) {
    const o = i << 1;
    y[i] = (x[o - 1] + 2 * x[o] + x[o + 1]) * 0.25;
  }
  if (n > 1) y[n - 1] = x[Math.min(x.length - 1, (n - 1) << 1)];
  return y;
}
function toWorkingRate(x, sr) {
  let y = x, s = sr, guard = 0;
  // 22 kHz is already the app's analysis rate; decimating it blurs the #5 and
  // b5 enough that aug / 7sus4 / m7-5 collapse into the plain triad. Only
  // fold rates above that (44.1k / 48k mic audio).
  while (s > 24000 && guard++ < 4) { y = decimate2(y); s *= 0.5; }
  return { x: y, sr: s };
}

// Sliding median. `get(i)` is clamped by the caller; values are copied exactly
// so removing the outgoing sample by identity is safe.
function slidingMedian(n, radius, get, put) {
  const w = radius * 2 + 1;
  const win = new Float64Array(w);
  const at = (i) => get(i < 0 ? 0 : i >= n ? n - 1 : i);
  for (let j = 0; j < w; j++) win[j] = at(j - radius);
  win.sort((a, b) => a - b);
  put(0, win[radius]);
  for (let i = 1; i < n; i++) {
    const old = at(i - 1 - radius);
    const neu = at(i + radius);
    let r = 0;
    while (r < w && win[r] !== old) r++;
    if (r === w) {
      for (let j = 0; j < w; j++) win[j] = at(i - radius + j);
      win.sort((a, b) => a - b);
    } else {
      for (let j = r; j < w - 1; j++) win[j] = win[j + 1];
      let p = w - 2;
      while (p >= 0 && win[p] > neu) { win[p + 1] = win[p]; p--; }
      win[p + 1] = neu;
    }
    put(i, win[radius]);
  }
}

// One STFT. Harmonic mask = time-median² / (time-median² + freq-median²),
// percussive mask is the complement. Chroma is read from the harmonic
// magnitude only; the onset envelope is mostly the percussive flux.
function frontEnd(x, sr, onProgress, params = ENGINE_PARAMS) {
  let { x: y, sr: sr2 } = toWorkingRate(x, sr);
  const N = sr2 > 16000 ? 8192 : 4096, hop = N / 8;
  if (y.length < N) {
    const pad = new Float64Array(N);
    pad.set(y.subarray(0, Math.min(N, y.length)));
    y = pad;
  }
  const tuning = estimateTuning(y, sr2);
  const frames = Math.max(1, Math.floor((y.length - N) / hop) + 1);
  const kHi = Math.min(N / 2 - 2, Math.ceil(3600 * N / sr2));
  const nBins = kHi + 1;
  const mags = new Float32Array(frames * nBins);
  const harmMed = new Float32Array(frames * nBins);
  const fft = new FFT(N), win = hann(N);
  const buf = new Float64Array(N), full = new Float64Array(N / 2 + 1);
  const T = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < N; i++) {
      const v = y[o + i] || 0;
      buf[i] = v * win[i];
    }
    fft.mag(buf, full);
    const row = f * nBins;
    for (let k = 0; k < nBins; k++) mags[row + k] = full[k];
    T[f] = (o + N / 2) / sr2;
    if (onProgress && (f & 127) === 0) onProgress(0.15 * f / frames);
  }
  // Median along time → harmonic enhancement. ~230 ms at this hop.
  const tRadius = 2;
  for (let k = 0; k < nBins; k++) {
    slidingMedian(frames, tRadius, (i) => mags[i * nBins + k], (i, v) => { harmMed[i * nBins + k] = v; });
  }
  const fRadius = 5; // ~27 Hz; wider than a harmonic peak, narrower than a cymbal
  const percMed = new Float64Array(nBins);
  const harm = new Float64Array(nBins);
  const prevP = new Float64Array(nBins);
  const prevH = new Float64Array(nBins);
  const flux = new Float64Array(frames);
  const C = new Float64Array(frames * 12);
  const B = new Float64Array(frames * 12);
  const CE = new Float64Array(frames);
  const c = new Float64Array(12), b = new Float64Array(12);
  for (let f = 0; f < frames; f++) {
    const row = f * nBins;
    slidingMedian(nBins, fRadius, (i) => mags[row + i], (i, v) => { percMed[i] = v; });
    let fp = 0, fh = 0;
    for (let k = 0; k < nBins; k++) {
      const S = mags[row + k];
      const H = harmMed[row + k], P = percMed[k];
      const h2 = H * H, p2 = P * P;
      const den = h2 + p2 + 1e-18;
      let mh = h2 / den;
      // A narrow spectral peak is a note, even during the attack when the
      // time-median has not caught up. Keep it in the harmonic spectrum.
      // Broadband bins (drums, hiss) stay with the percussive mask.
      if (k > 0 && k + 1 < nBins && S >= mags[row + k - 1] && S >= mags[row + k + 1]) mh = Math.max(mh, 0.92);
      const hs = S * mh;
      const ps = S * (1 - mh);
      harm[k] = hs;
      if (k > 0 && f > 0) {
        const lp = Math.log1p(80 * ps), lh = Math.log1p(80 * hs);
        const dp = lp - prevP[k], dh = lh - prevH[k];
        if (dp > 0) fp += dp;
        if (dh > 0) fh += dh;
        prevP[k] = lp; prevH[k] = lh;
      } else if (k > 0) {
        prevP[k] = Math.log1p(80 * ps);
        prevH[k] = Math.log1p(80 * hs);
      }
    }
    // Drums dominate the percussive flux. Pure guitar (no broadband attack)
    // still moves the harmonic flux, so acoustic tracks keep a beat grid.
    flux[f] = fp + 0.42 * fh;
    c.fill(0); b.fill(0);
    // Tonal frames use the raw peaks (clean guitar stays put). Noisy frames
    // use the harmonic spectrum so drums and hiss never become a chord tone.
    let spec = 0, tones = 0;
    const row0 = f * nBins;
    for (let k = 2; k < nBins; k += 2) {
      const v = mags[row0 + k] + 1e-12;
      spec += v; tones += Math.log(v);
    }
    const nS = (nBins - 2) / 2;
    const frameFlat = Math.exp(tones / nS) / (spec / nS + 1e-18);
    const noisy = frameFlat > (params.noisyFlat ?? 0.32);
    const src = noisy ? harm : mags.subarray(row0, row0 + nBins);
    peaksToChroma._hi = params.chromaHi ?? 2300;
    peaksToChroma._fade = params.chromaFade ?? 1200;
    const e = peaksToChroma(src, sr2, N, tuning, c, b, noisy);
    if (e > 0) {
      // Log-compression above already normalizes each frame to its own peak.
      // Leave the loudness in the vector so a strum outweighs a quiet tail.
      // A bass vector that is only dust (kick leak) is dropped.
      let craw = 0, braw = 0;
      for (let i = 0; i < 12; i++) { craw += c[i]; braw += b[i]; }
      if (!(braw > 0.02 * Math.max(craw, 1e-9))) b.fill(0);
    }
    C.set(c, f * 12);
    B.set(b, f * 12);
    CE[f] = e;
    if (onProgress && (f & 127) === 0) onProgress(0.15 + 0.75 * f / frames);
  }
  const fps = sr2 / hop;
  return { C, B, CE, T, env: shapeEnvelope(flux, fps), fps, hop, N, sr: sr2, tuning, frames };
}

// Mean of the energetic frames. One loud outlier frame (a hit that survived
// the harmonic mask) is left out when there are enough frames. Per-bin
// medians were dropping color tones that are simply a bit uneven across the
// beat, which turned aug and m7-5 back into plain triads.
function meanRows(flat, dim, idx, ce) {
  const out = new Float64Array(dim);
  if (!idx.length) return out;
  let ids = idx;
  if (ce && idx.length >= 6) {
    let loud = idx[0];
    for (let i = 1; i < idx.length; i++) if (ce[idx[i]] > ce[loud]) loud = idx[i];
    ids = [];
    for (let i = 0; i < idx.length; i++) if (idx[i] !== loud) ids.push(idx[i]);
  }
  for (let j = 0; j < ids.length; j++) {
    const o = ids[j] * dim;
    for (let i = 0; i < dim; i++) out[i] += flat[o + i];
  }
  const inv = 1 / ids.length;
  for (let i = 0; i < dim; i++) out[i] *= inv;
  return out;
}

// ---------- Templates ----------
function buildTemplates(params = DEFAULT_ENGINE_PARAMS) {
  const list = [];
  const harm = [1, 2, 3, 4, 5, 6];
  const hw = (params && params.harmWeights) || [1, 0.6, 0.45, 0.3, 0.2, 0.15];
  for (let root = 0; root < 12; root++) {
    for (let qi = 0; qi < QUALITIES.length; qi++) {
      const q = QUALITIES[qi];
      const t = new Float64Array(12);
      q.iv.forEach((iv, j) => {
        harm.forEach((h, hi) => {
          const pc = (root + iv + Math.round(12 * Math.log2(h))) % 12;
          t[pc] += q.w[j] * hw[hi];
        });
      });
      let n = 0; for (let i = 0; i < 12; i++) n += t[i] * t[i]; n = Math.sqrt(n);
      for (let i = 0; i < 12; i++) t[i] /= n;
      const pcs = q.iv.map(iv => (root + iv) % 12);
      list.push({ root, q: qi, t, pcs, prior: q.prior });
    }
  }
  return list;
}
let TEMPLATES = buildTemplates();

export function getChordTemplates(params) {
  return params ? buildTemplates(params) : TEMPLATES;
}

// ---------- Key ----------
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function corr(a, b) {
  const n = a.length; let ma = 0, mb = 0;
  for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; } ma /= n; mb /= n;
  let s = 0, sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; s += da * db; sa += da * da; sb += db * db; }
  return s / Math.sqrt(sa * sb + 1e-12);
}
export function estimateKey(chromaSum) {
  let best = { r: -2 };
  for (let k = 0; k < 12; k++) {
    const rot = Array.from({ length: 12 }, (_, i) => chromaSum[(i + k) % 12]);
    const rM = corr(rot, KK_MAJ), rm = corr(rot, KK_MIN);
    if (rM > best.r) best = { r: rM, tonic: k, mode: 'major' };
    if (rm > best.r) best = { r: rm, tonic: k, mode: 'minor' };
  }
  return best;
}
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
export function diatonic(tpl, key) {
  const majTonic = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12;
  const scale = new Set(MAJOR_SCALE.map(s => (s + majTonic) % 12));
  if (tpl.pcs.every(p => scale.has(p))) return true;
  if (key.mode === 'minor' && tpl.root === (key.tonic + 7) % 12 && (tpl.q === 0 || tpl.q === 2)) return true;
  return false;
}
export function useFlats(key) {
  if (!key) return false;
  const majTonic = key.mode === 'major' ? key.tonic : (key.tonic + 3) % 12;
  return [5, 10, 3, 8, 1].includes(majTonic); // F Bb Eb Ab Db
}

// ---------- Chord naming ----------
// Canonical quality spelling. Unknown suffixes are returned unchanged so a
// hand-typed symbol we don't model still transposes.
export function normalizeQual(q) {
  const s = String(q || '').replace(/\s+/g, '');
  if (s === '') return '';
  const rules = [
    [/^m7\(b5\)$/i, 'm7-5'],
    [/^m7\(♭5\)$/, 'm7-5'],
    [/^m7[-b♭]5$/i, 'm7-5'],
    [/^min7b5$/i, 'm7-5'],
    [/^min7-5$/i, 'm7-5'],
    [/^ø7?$/, 'm7-5'],
    [/^dim7$/i, 'dim7'],
    [/^°7$/, 'dim7'],
    [/^o7$/i, 'dim7'],
    [/^dim$/i, 'dim'],
    [/^°$/, 'dim'],
    [/^o$/i, 'dim'],
    [/^aug$/i, 'aug'],
    [/^\+$/, 'aug'],
    [/^add9$/i, 'add9'],
    [/^add2$/i, 'add9'],
    [/^7sus4$/i, '7sus4'],
    [/^sus47$/i, '7sus4'],
    [/^sus4$/i, 'sus4'],
    [/^sus2$/i, 'sus2'],
    [/^maj7$/i, 'M7'],
    [/^△7?$/, 'M7'],
    [/^M7$/, 'M7'],
    [/^min7$/i, 'm7'],
    [/^-7$/, 'm7'],
    [/^m7$/, 'm7'],
    [/^maj6$/i, '6'],
    [/^M6$/, '6'],
    [/^6$/, '6'],
    [/^min6$/i, 'm6'],
    [/^-6$/, 'm6'],
    [/^m6$/, 'm6'],
    [/^min$/i, 'm'],
    [/^-$/, 'm'],
    [/^m$/, 'm'],
    [/^7$/, '7'],
  ];
  for (const [re, id] of rules) if (re.test(s)) return id;
  return s;
}
export function chordName(root, qi, flats, bass) {
  const names = flats ? NOTE_FLAT : NOTE_SHARP;
  let s = names[root] + QUALITIES[qi].id;
  if (bass !== null && bass !== undefined && ((bass % 12) + 12) % 12 !== root) {
    s += '/' + names[((bass % 12) + 12) % 12];
  }
  return s;
}
export function parseChord(label) {
  if (!label) return null;
  const m = /^([A-G])([#b♯♭]?)(.*?)(?:\/([A-G])([#b♯♭]?))?$/.exec(String(label).trim());
  if (!m) return null;
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const acc = s => (s === '#' || s === '♯') ? 1 : (s === 'b' || s === '♭') ? -1 : 0;
  const root = (base[m[1]] + acc(m[2]) + 12) % 12;
  const qual = normalizeQual(m[3] || '');
  let bass = m[4] ? (base[m[4]] + acc(m[5]) + 12) % 12 : null;
  if (bass === root) bass = null;
  return { root, qual, bass };
}
export function transposeChord(label, semis, flats) {
  if (!label || label === 'N') return label;
  const p = parseChord(label);
  if (!p) return label;
  const names = flats ? NOTE_FLAT : NOTE_SHARP;
  let s = names[(p.root + semis + 120) % 12] + p.qual;
  if (p.bass !== null) s += '/' + names[(p.bass + semis + 120) % 12];
  return s;
}

// Bass degrees that may be written as a slash. Chord tones are the 3rd, 5th
// and 7th (dim7's 7th is the diminished 7th). 10 and 11 are also accepted as
// passing basses (Am/G, C/B) when they are not already chord tones.
const SLASH_TONE = {
  '': [4, 7], 'm': [3, 7], '7': [4, 7, 10], 'M7': [4, 7, 11], 'm7': [3, 7, 10],
  'sus4': [5, 7], 'sus2': [2, 7], '6': [4, 7], 'm6': [3, 7], 'add9': [4, 7],
  '7sus4': [5, 7, 10], 'dim': [3, 6], 'aug': [4, 8], 'm7-5': [3, 6, 10], 'dim7': [3, 6, 9],
};
// A non-root bass is emitted only when it clearly beats the root. Passing
// tones (b7 / M7 that are not chord tones) need a wider margin than a 3rd or 5th.
function pickSlash(root, qi, bb, params = ENGINE_PARAMS) {
  let sum = 0, peak = 0, peakPc = 0;
  for (let i = 0; i < 12; i++) {
    sum += bb[i];
    if (bb[i] > peak) { peak = bb[i]; peakPc = i; }
  }
  if (!(peak > 0) || !(sum > 0)) return null;
  const rootE = bb[root];
  if (rootE >= peak * (params.slashRootKeep ?? 0.9)) return null;
  const iv = (peakPc - root + 12) % 12;
  const tones = SLASH_TONE[QUALITIES[qi].id] || [];
  const isTone = tones.indexOf(iv) >= 0;
  const passing = !isTone && (iv === 10 || iv === 11);
  if (!isTone && !passing) return null;
  let second = 0;
  for (let i = 0; i < 12; i++) if (i !== peakPc && bb[i] > second) second = bb[i];
  const ratio = peak / (rootE + 1e-12);
  const margin = peak / (second + 1e-12);
  const share = peak / sum;
  // A flat bass chroma (kick + vocal lows + passing bass) must clear a higher
  // bar. A single sustained bass note is peaky and keeps the original gates.
  const ent = chromaFlatness(bb);
  const strict = ent > 0.7 ? Math.min(1, (ent - 0.7) / 0.25) : 0;
  // A perfect 5th is usually the chord's own 5th. Real fifth-bass grips
  // (C/G, F/C) put almost all of the low energy on that note, so the margin
  // over the root and the share of the bass chroma are both wide. A mix that
  // merely has a strong 5th string does not.
  const fifth = iv === 7;
  if (fifth && (margin < 1.2 || share < 0.38)) return null;
  const minRatio = (isTone ? (params.slashToneRatio ?? 1.22) : (params.slashPassRatio ?? 1.45)) * (1 + 0.45 * strict);
  const minMargin = (isTone ? 1.12 : 1.22) * (1 + 0.35 * strict);
  const minShare = (isTone ? (params.slashToneShare ?? 0.30) : (params.slashPassShare ?? 0.38)) + 0.12 * strict;
  if (ratio < minRatio || margin < minMargin || share < minShare) return null;
  return peakPc;
}
function chromaFlatness(v) {
  let s = 0;
  for (let i = 0; i < 12; i++) if (v[i] > 0) s += v[i];
  if (s <= 1e-12) return 1;
  let h = 0;
  for (let i = 0; i < 12; i++) {
    if (v[i] <= 0) continue;
    const p = v[i] / s;
    h -= p * Math.log(p);
  }
  return h / Math.log(12);
}
// Qualities that a vocal passing tone or a leftover overtone can fake.
const RARE_ID = new Set(['6', 'm6', 'add9', '7sus4', 'dim', 'aug', 'm7-5', 'dim7']);
const EXTRA_IV = { '7': 10, M7: 11, m7: 10, '6': 9, m6: 9, add9: 2, '7sus4': 10, 'm7-5': 10, dim7: 9 };
const QINDEX = {};
QUALITIES.forEach((q, i) => { QINDEX[q.id] = i; });
// Am/G and G/F# are the triad with the 7th in the bass. When that is what the
// bass chroma selected, spell the triad slash instead of m7/M7 with a slash.
function spellChord(root, qi, bb, flats, params = ENGINE_PARAMS) {
  const bass = pickSlash(root, qi, bb, params);
  if (bass !== null) {
    const iv = (bass - root + 12) % 12;
    const id = QUALITIES[qi].id;
    if (id === 'm7' && iv === 10) qi = QINDEX.m;
    else if (id === 'M7' && iv === 11) qi = QINDEX[''];
  }
  return chordName(root, qi, flats, bass);
}

// Viterbi over per-beat score rows. Last column of each row is the N state.
export function viterbiDecode(S, { beta = 30, switchCost = 4 } = {}) {
  const nSeg = S.length;
  if (!nSeg) return [];
  const K = S[0].length - 1;
  let prev = new Float64Array(K + 1), cur = new Float64Array(K + 1);
  const bp = [];
  for (let k = 0; k <= K; k++) prev[k] = beta * S[0][k];
  for (let s = 1; s < nSeg; s++) {
    let bestK = 0; for (let k = 1; k <= K; k++) if (prev[k] > prev[bestK]) bestK = k;
    const back = new Int16Array(K + 1);
    for (let k = 0; k <= K; k++) {
      const stay = prev[k], move = prev[bestK] - switchCost;
      if (stay >= move) { cur[k] = stay; back[k] = k; } else { cur[k] = move; back[k] = bestK; }
      cur[k] += beta * S[s][k];
    }
    bp.push(back);
    const t = prev; prev = cur; cur = t;
  }
  let last = 0; for (let k = 1; k <= K; k++) if (prev[k] > prev[last]) last = k;
  const path = new Array(nSeg); path[nSeg - 1] = last;
  for (let s = nSeg - 1; s > 0; s--) path[s - 1] = bp[s - 1][path[s]];
  return path;
}

export function rankScoreRow(row, templates, flats, n = 3) {
  const K = templates.length;
  const idx = [];
  for (let k = 0; k < K; k++) idx.push(k);
  idx.sort((a, b) => row[b] - row[a]);
  const out = [];
  const seen = new Set();
  for (const k of idx) {
    const tp = templates[k];
    const name = chordName(tp.root, tp.q, flats, null);
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ label: name, score: row[k], root: tp.root, q: tp.q });
    if (out.length >= n) break;
  }
  if (row[K] > (out[0] ? out[0].score : -Infinity) && !out.some(c => c.label === 'N')) {
    out.push({ label: 'N', score: row[K], root: null, q: null });
  }
  return out.slice(0, n);
}

// ---------- Main analysis ----------
export function extractChordFeatures(x, sr, opts = {}) {
  const params = P(opts);
  const prog = opts.onProgress || (() => {});
  const duration = x.length / sr;
  prog('テンポを解析中…', 0.05);
  const cg = frontEnd(x, sr, (p) => prog(p < 0.2 ? 'テンポを解析中…' : '和音を解析中…', Math.min(0.8, 0.05 + p)), params);
  const tuning = cg.tuning;
  let period = estimatePeriod(cg.env, cg.fps);
  if (!(period > 2) || !Number.isFinite(period)) period = null;
  let beatTimes = [];
  let bpm = null;
  if (period) {
    bpm = 60 * cg.fps / period;
    const bf = snapBeats(trackBeats(cg.env, period), cg.env, period);
    beatTimes = bf.map(f => (f >= 0 && f < cg.T.length) ? cg.T[f] : f / cg.fps);
    const shift = params.beatShift || 0;
    if (shift) beatTimes = beatTimes.map(t => Math.max(0, t + shift));
  }
  let beatPeriod = period ? period / cg.fps : 0.5;
  if (!(beatPeriod > 0.05) || !Number.isFinite(beatPeriod)) beatPeriod = 0.5;
  if (beatTimes.length < 2) {
    beatTimes = [];
    for (let t = 0; t < duration; t += beatPeriod) beatTimes.push(t);
  } else {
    // extrapolate to cover whole file
    let guard = 0;
    while (beatTimes[0] - beatPeriod > 0.05 && guard++ < 64) beatTimes.unshift(beatTimes[0] - beatPeriod);
    guard = 0;
    while (beatTimes[beatTimes.length - 1] + beatPeriod < duration - 0.05 && guard++ < 512) beatTimes.push(beatTimes[beatTimes.length - 1] + beatPeriod);
  }
  // segment boundaries: [0, beats..., duration]
  const bounds = [];
  if (beatTimes[0] > 0.05) bounds.push(0);
  for (const b of beatTimes) if (b < duration) bounds.push(b);
  bounds.push(duration);

  prog('和音を解析中…', 0.82);

  // Beat chroma averages the loud harmonic frames, then L2-normalizes.
  // Quiet frames (a short vocal scoop, a decaying tail) are left out above.
  const nSeg = bounds.length - 1;
  const segC = [], segB = [], segE = [];
  const idx = [];
  let fi = 0;
  for (let s = 0; s < nSeg; s++) {
    const a = bounds[s], b = bounds[s + 1];
    while (fi < cg.frames && cg.T[fi] < a) fi++;
    let j = fi, peak = 0;
    for (; j < cg.frames && cg.T[j] < b; j++) if (cg.CE[j] > peak) peak = cg.CE[j];
    idx.length = 0;
    for (let k = fi; k < j; k++) if (cg.CE[k] > 0 && cg.CE[k] >= peak * 0.22) idx.push(k);
    if (!idx.length) {
      const mid = (a + b) / 2;
      let best = 0, bd = Infinity;
      const lo = Math.max(0, fi - 2), hi = Math.min(cg.frames - 1, Math.max(fi, j));
      for (let k = lo; k <= hi; k++) {
        const d = Math.abs(cg.T[k] - mid);
        if (d < bd) { bd = d; best = k; }
      }
      idx.push(best);
    }
    const c = meanRows(cg.C, 12, idx, cg.CE);
    const bIdx = [];
    for (let k = 0; k < idx.length; k++) {
      let s = 0;
      const o = idx[k] * 12;
      for (let i = 0; i < 12; i++) s += cg.B[o + i];
      if (s > 0) bIdx.push(idx[k]);
    }
    const bb = bIdx.length ? meanRows(cg.B, 12, bIdx, cg.CE) : new Float64Array(12);
    l2norm(c); l2norm(bb);
    let e = 0;
    for (let k = 0; k < idx.length; k++) e += cg.CE[idx[k]];
    segC.push(c); segB.push(bb); segE.push(e / idx.length);
    fi = j;
  }
  return {
    duration, sr, bpm: bpm ? Math.round(bpm * 10) / 10 : null,
    tuning, beatTimes, bounds, segC, segB, segE,
  };
}

export function scoreChordSegments(feat, opts = {}) {
  const params = P(opts);
  const templates = opts.templates || (opts.params ? buildTemplates(params) : TEMPLATES);
  const { bounds, segC, segB, segE } = feat;
  const nSeg = bounds.length - 1;
  const total = new Float64Array(12);
  segC.forEach(c => { for (let i = 0; i < 12; i++) total[i] += c[i]; });
  const key = opts.key ? { ...opts.key } : estimateKey(Array.from(total));
  const maxE = Math.max(...segE, 1e-9);
  const K = templates.length; // + N
  const S = [];
  for (let s = 0; s < nSeg; s++) {
    const c = segC[s], bb = segB[s];
    let n = 0; for (let i = 0; i < 12; i++) n += c[i] * c[i]; n = Math.sqrt(n);
    let bmax = 0; for (let i = 0; i < 12; i++) bmax = Math.max(bmax, bb[i]);
    const row = new Float64Array(K + 1);
    const silent = segE[s] < maxE * 0.03 || n < 1e-6;
    for (let k = 0; k < K; k++) {
      const tp = templates[k];
      let dot = 0; for (let i = 0; i < 12; i++) dot += c[i] * tp.t[i];
      let sc = n > 0 ? dot / n : 0;
      if (bmax > 0) sc += params.bassBoost * (bb[tp.root] / bmax) - params.bassOffset;
      // On a dense, noisy chroma, rare extensions have to be obvious. A clean
      // guitar frame is peaky (noise ≈ 0) and keeps the template's own prior.
      // A real triad-plus-color is peaky. Only a near-uniform chroma (vocal
      // plus cymbals plus distortion) counts as noise for the rare-chord gate.
      // Clean altered chords already sit near 0.85–0.90 because of ordinary
      // harmonics. Only a near-flat 12-bin chroma (a real mess of vocals,
      // cymbals and distortion) should pay the extra rare-chord penalty.
      const noise = Math.min(1, Math.max(0, (chromaFlatness(c) - 0.93) / 0.05));
      let prior = tp.prior;
      if (RARE_ID.has(QUALITIES[tp.q].id)) {
        prior *= 1 + 1.5 * noise;
        if (noise > 0.45) {
          const ivs = QUALITIES[tp.q].iv;
          const pc = (tp.root + ivs[ivs.length - 1]) % 12;
          let mx = 1e-9;
          for (let i = 0; i < 12; i++) if (c[i] > mx) mx = c[i];
          if (c[pc] / mx < 0.4) prior -= 0.07;
        }
      }
      sc += prior * params.priorScale;
      const qid = QUALITIES[tp.q].id;
      if (qid === '' || qid === 'm') sc += params.triadBonus;
      else if (qid === '7' || qid === 'M7' || qid === 'm7') sc += params.seventhBonus;
      else sc -= params.colorPenalty;
      // Real guitar triads leak a weak 7th/6th/9th from harmonics. If that
      // extra tone is not actually present, keep the plain chord.
      const extraIv = EXTRA_IV[qid];
      if (extraIv != null && params.extPenalty > 0) {
        const pc = (tp.root + extraIv) % 12;
        let mx = 1e-9;
        for (let i = 0; i < 12; i++) if (c[i] > mx) mx = c[i];
        const ratio = c[pc] / mx;
        if (ratio < params.extMin) sc -= params.extPenalty * (params.extMin - ratio) / params.extMin;
      }
      if (diatonic(tp, key)) sc += params.diatonicBias;
      row[k] = silent ? 0 : sc;
    }
    row[K] = silent ? 1 : params.nScore;
    S.push(row);
  }
  return { S, key, K, templates, maxE, params };
}

export function decodeFromScores(feat, scored, opts = {}) {
  const params = scored.params || P(opts);
  const templates = scored.templates;
  const prog = opts.onProgress || (() => {});
  const { duration, sr, bpm, tuning, beatTimes, bounds, segB, segE } = feat;
  const nSeg = bounds.length - 1;
  const key = { ...scored.key };
  const K = scored.K;
  const S = scored.S;
  const maxE = scored.maxE != null ? scored.maxE : Math.max(...segE, 1e-9);

  // Viterbi
  // A higher switch cost keeps a chord steady through a noisy beat. One clear
  // beat (score gap ~0.2) still pays the cost, so real changes including
  // secondary dominants are not stuck on the previous chord.
  const beta = opts.beta || params.beta, sw = opts.switchCost || params.switchCost;
  const path = viterbiDecode(S, { beta, switchCost: sw });

  // refine key using the detected chords (diatonic coverage + tonic chord weight)
  {
    const dur = new Map();
    for (let s = 0; s < nSeg; s++) if (path[s] !== K) dur.set(path[s], (dur.get(path[s]) || 0) + bounds[s + 1] - bounds[s]);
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
  }
  const flats = useFlats(key);
  // One slash decision per run of the same chord, from the summed bass chroma,
  // so a single noisy beat cannot bolt a slash onto a plain chord.
  const labels = new Array(nSeg);
  for (let s = 0; s < nSeg;) {
    let j = s + 1;
    while (j < nSeg && path[j] === path[s]) j++;
    const k = path[s];
    let name = 'N';
    if (k !== K) {
      const tp = templates[k];
      const bb = new Float64Array(12);
      for (let i = s; i < j; i++) for (let p = 0; p < 12; p++) bb[p] += segB[i][p];
      name = spellChord(tp.root, tp.q, bb, flats, params);
    }
    for (let i = s; i < j; i++) labels[i] = name;
    s = j;
  }

  // downbeat phase (assume 4/4): choose phase where chord changes land most often
  const startIdx = bounds[0] === 0 && beatTimes && beatTimes[0] > 0.05 ? 1 : 0; // seg index of first real beat
  const phaseScore = [0, 0, 0, 0];
  for (let s = startIdx + 1; s < nSeg; s++) {
    if (labels[s] !== labels[s - 1]) phaseScore[(s - startIdx) % 4] += 1;
    // bass weight as tie-breaker
    phaseScore[(s - startIdx) % 4] += 0.001 * (segE[s] || 0) / maxE;
  }
  let phase = 0; for (let p = 1; p < 4; p++) if (phaseScore[p] > phaseScore[phase]) phase = p;

  prog('完了', 1);
  return {
    duration, sr, bpm: bpm ? Math.round(bpm * 10) / 10 : null,
    tuningCents: Math.round((tuning || 0) * 100),
    key: { tonic: key.tonic, mode: key.mode, name: (flats ? NOTE_FLAT : NOTE_SHARP)[key.tonic] + (key.mode === 'minor' ? 'm' : '') },
    bounds, labels, downbeatIndex: startIdx + phase, path, S, K, templates, flats,
  };
}

export function decodeChords(feat, opts = {}) {
  const prog = opts.onProgress || (() => {});
  prog('コード進行を推定中…', 0.85);
  const scored = scoreChordSegments(feat, opts);
  return decodeFromScores(feat, scored, opts);
}

export function analyze(x, sr, opts = {}) {
  const feat = extractChordFeatures(x, sr, opts);
  return decodeChords(feat, opts);
}

// merge consecutive identical labels
export function segments(bounds, labels) {
  const out = [];
  for (let i = 0; i < labels.length; i++) {
    const last = out[out.length - 1];
    if (last && last.label === labels[i]) { last.end = bounds[i + 1]; last.beatEnd = i + 1; }
    else out.push({ label: labels[i], start: bounds[i], end: bounds[i + 1], beatStart: i, beatEnd: i + 1 });
  }
  return out;
}

// Live (mic) single-window detection
let liveFFT = null;
export function liveChord(frame, sr) {
  const N = frame.length;
  if (!liveFFT || liveFFT.n !== N) liveFFT = { n: N, fft: new FFT(N), win: hann(N), buf: new Float64Array(N), mag: new Float64Array(N / 2 + 1) };
  const L = liveFFT;
  let rms = 0;
  for (let i = 0; i < N; i++) { L.buf[i] = frame[i] * L.win[i]; rms += frame[i] * frame[i]; }
  rms = Math.sqrt(rms / N);
  if (rms < 0.003) return { label: null, rms };
  L.fft.mag(L.buf, L.mag);
  const c = new Float64Array(12), b = new Float64Array(12);
  peaksToChroma(L.mag, sr, N, 0, c, b);
  let n = 0; for (let i = 0; i < 12; i++) n += c[i] * c[i]; n = Math.sqrt(n);
  if (n === 0) return { label: null, rms };
  let bmax = 0; for (let i = 0; i < 12; i++) bmax = Math.max(bmax, b[i]);
  let best = -1, bk = 0;
  for (let k = 0; k < TEMPLATES.length; k++) {
    const tp = TEMPLATES[k];
    let dot = 0; for (let i = 0; i < 12; i++) dot += c[i] * tp.t[i];
    let sc = dot / n + tp.prior + (bmax > 0 ? 0.12 * b[tp.root] / bmax : 0);
    if (sc > best) { best = sc; bk = k; }
  }
  const tp = TEMPLATES[bk];
  return { label: spellChord(tp.root, tp.q, b, false), score: best, rms };
}
