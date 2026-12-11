// Synthetic regression for the chord engine.
// Run: node test/eval.mjs
// Synthesizes guitar-like strums (no WAV files required) and scores analyze().

import { analyze, parseChord, transposeChord, chordName, normalizeQual, NOTE_SHARP, QUALITIES } from '../js/engine.js';
import { fingering, diagramSVG, difficulty, capoRanking } from '../js/chords.js';

const SR = 22050;

// ---------- guitar-ish additive synth ----------
const OPEN_MIDI = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4

function midiFreq(m) { return 440 * 2 ** ((m - 69) / 12); }

// One plucked string into buf. Lower strings a little louder, short attack, exponential decay.
function pluck(buf, sr, t0, midi, dur, amp) {
  const f0 = midiFreq(midi);
  const nHarm = Math.max(1, Math.min(18, Math.floor((sr * 0.45) / f0)));
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(buf.length, i0 + Math.floor((dur + 0.05) * sr));
  // thicker strings ring longer
  const tau = 0.55 + Math.max(0, (64 - midi)) * 0.012;
  const attack = 0.004;
  for (let h = 1; h <= nHarm; h++) {
    // slight inharmonicity, guitar-like
    const fh = f0 * h * Math.sqrt(1 + 0.00015 * h * h);
    if (fh >= sr * 0.48) break;
    const hamp = amp * (0.9 ** (h - 1)) / h;
    const w = 2 * Math.PI * fh / sr;
    const ph = ((midi * 17 + h * 13) % 100) / 100 * Math.PI * 2;
    for (let i = i0; i < i1; i++) {
      const t = (i - i0) / sr;
      const env = Math.exp(-t / tau) * (1 - Math.exp(-t / attack));
      buf[i] += hamp * env * Math.sin(w * (i - i0) + ph);
    }
  }
}

function strum(buf, sr, t0, frets, beatDur, { bassBoost = 1 } = {}) {
  const amps = [1.05, 0.95, 0.82, 0.72, 0.66, 0.62];
  // Boost only when asked, and only the lowest sounding string, so plain
  // progressions stay byte-for-beat identical to the baseline synth.
  let low = -1;
  if (bassBoost !== 1) for (let s = 0; s < 6; s++) if (frets[s] >= 0) { low = s; break; }
  frets.forEach((fret, s) => {
    if (fret < 0) return;
    const midi = OPEN_MIDI[s] + fret;
    const delay = s * 0.012; // low-to-high strum
    let amp = amps[s];
    if (s === low) amp *= bassBoost;
    pluck(buf, sr, t0 + delay, midi, beatDur * 0.92, amp);
  });
}

function synthProgression(chords, { bpm = 96, beatsPer = 4, bassBoostFor = () => 1 } = {}) {
  const beat = 60 / bpm;
  const chordDur = beatsPer * beat;
  const duration = chords.length * chordDur + 0.3;
  const buf = new Float64Array(Math.ceil(duration * SR));
  const schedule = [];
  chords.forEach((label, i) => {
    const start = i * chordDur;
    const end = start + chordDur;
    schedule.push({ label, start, end });
    const f = fingering(label);
    if (!f) throw new Error('no fingering for ' + label);
    const boost = bassBoostFor(label);
    for (let b = 0; b < beatsPer; b++) strum(buf, SR, start + b * beat, f.frets, beat, { bassBoost: boost });
  });
  // normalize
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  if (peak > 0) { const g = 0.8 / peak; for (let i = 0; i < buf.length; i++) buf[i] *= g; }
  return { buf, schedule, duration };
}

function ident(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return 'label:' + label;
  const bass = p.bass !== null && p.bass !== p.root ? '/' + p.bass : '';
  return p.root + ':' + p.qual + bass;
}

// Score detected beats against the schedule. A beat counts when one chord
// occupies most of it (mixed boundary beats are ignored).
function score(result, schedule) {
  const { bounds, labels } = result;
  let n = 0, hit = 0, rootHit = 0, triadHit = 0;
  const wrong = [];
  const byType = new Map(); // expected qual or 'slash' -> {n, hit}
  for (let i = 0; i < labels.length; i++) {
    const a = bounds[i], b = bounds[i + 1];
    let best = null, bestOv = 0, total = 0;
    for (const seg of schedule) {
      const ov = Math.min(b, seg.end) - Math.max(a, seg.start);
      if (ov > bestOv) { bestOv = ov; best = seg; }
      if (ov > 0) total += ov;
    }
    if (!best || bestOv < 0.6 * (b - a)) continue; // boundary / silence
    n++;
    const exp = ident(best.label);
    const got = ident(labels[i]);
    const ok = exp === got;
    if (ok) hit++;
    else if (wrong.length < 12) wrong.push({ t: a.toFixed(2), exp: best.label, got: labels[i] });
    if (rootId(best.label) === rootId(labels[i])) rootHit++;
    if (triadId(best.label) === triadId(labels[i])) triadHit++;
    const kind = best.label.includes('/') ? 'slash:' + best.label.replace(/^[A-G][#b]?/, '') : (parseChord(best.label)?.qual ?? '?');
    const rec = byType.get(kind) || { n: 0, hit: 0 };
    rec.n++; rec.hit += ok ? 1 : 0;
    byType.set(kind, rec);
  }
  return { n, hit, acc: n ? hit / n : 0, rootHit, triadHit, wrong, byType };
}

function runSet(name, songs) {
  let n = 0, hit = 0, rootHit = 0, triadHit = 0;
  const byType = new Map();
  const details = [];
  for (const song of songs) {
    const syn = synthProgression(song.chords, song.opts || {});
    const result = analyze(syn.buf, SR);
    const sc = score(result, syn.schedule);
    n += sc.n; hit += sc.hit; rootHit += sc.rootHit; triadHit += sc.triadHit;
    for (const [k, v] of sc.byType) {
      const r = byType.get(k) || { n: 0, hit: 0 };
      r.n += v.n; r.hit += v.hit; byType.set(k, r);
    }
    details.push({
      name: song.name,
      acc: sc.acc, n: sc.n, hit: sc.hit,
      bpm: result.bpm, key: result.key.name,
      wrong: sc.wrong,
    });
  }
  return {
    name, n, hit, acc: n ? hit / n : 0,
    rootAcc: n ? rootHit / n : 0, triadAcc: n ? triadHit / n : 0,
    byType, details,
  };
}

function pct(x) { return (100 * x).toFixed(2) + '%'; }

// ---------- full-band mix: drums + bass + clipped guitar + vocal ----------
// Deterministic noise so the score does not flicker between runs.
function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) / 16777216;
  };
}

function addPartials(buf, sr, t0, dur, freq, amp, decay, harms, { vib = 0, vibHz = 5.2 } = {}) {
  if (!(freq > 0) || amp === 0 || dur <= 0) return;
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(buf.length, i0 + Math.floor(dur * sr));
  if (i1 <= i0) return;
  const hs = harms || [1];
  const ph = new Float64Array(hs.length);
  for (let h = 0; h < hs.length; h++) ph[h] = ((h * 17 + Math.round(freq)) % 100) / 100 * Math.PI * 2;
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / sr;
    const env = Math.exp(-t / decay) * (1 - Math.exp(-t / 0.006));
    const rate = vib ? freq * (1 + vib * Math.sin(2 * Math.PI * vibHz * t)) : freq;
    let s = 0;
    for (let h = 0; h < hs.length; h++) {
      ph[h] += 2 * Math.PI * rate * (h + 1) / sr;
      s += hs[h] * Math.sin(ph[h]);
    }
    buf[i] += amp * env * s;
  }
}

function addNoise(buf, sr, t0, dur, amp, mode, seed) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(buf.length, i0 + Math.floor(dur * sr));
  const rnd = lcg(seed + i0 * 13 + Math.round(dur * 1000));
  let lp = 0, prev = 0;
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / sr;
    const x = rnd() * 2 - 1;
    let y;
    const decay = mode === 'hat' ? 0.03 : mode === 'snare' ? 0.085 : 0.055;
    if (mode === 'kick') {
      lp += (x - lp) * 0.07;
      // short tonal thump that falls through the bass band into sub-55 Hz
      const f = 78 * Math.exp(-t * 55) + 36;
      y = lp * 0.65 + Math.sin(2 * Math.PI * f * t) * 0.9;
    } else if (mode === 'hat') {
      const hp = x - prev;
      prev = x;
      lp += (x - lp) * 0.55;
      // broadband with plenty of energy inside 1–2 kHz, where cymbals mask chords
      y = hp * 0.85 + (x - lp) * 0.45;
    } else {
      lp += (x - lp) * 0.4;
      y = x * 0.75 + lp * 0.4;
    }
    buf[i] += amp * Math.exp(-t / decay) * y;
  }
}

function bassMidiOf(label) {
  const p = parseChord(label);
  const pc = p && p.bass !== null ? p.bass : (p ? p.root : 0);
  return 40 + ((pc - 4 + 12) % 12); // E2..D#3, above the kick's settled thump
}

function melodyEvents(label, beat) {
  const p = parseChord(label);
  if (!p) return [];
  let r = 64 + p.root; // E4..D#5
  if (r > 76) r -= 12;
  const minor = p.qual.startsWith('m') && !p.qual.startsWith('maj');
  const third = r + (minor ? 3 : 4);
  const fifth = r + 7;
  // Chord tones hold most of the bar. Short non-chord notes (9th, 6th,
  // and a major 3rd over a minor chord) are there to tempt a mean-based chroma.
  const ev = [
    { t: beat * 0.02, dur: beat * 0.85, midi: third },
    { t: beat * 1.05, dur: beat * 0.32, midi: r + 14 },
    { t: beat * 1.45, dur: beat * 0.85, midi: fifth },
    { t: beat * 2.45, dur: beat * 0.28, midi: r + 9 },
    { t: beat * 2.85, dur: beat * 0.7, midi: third },
    { t: beat * 3.45, dur: beat * 0.3, midi: r + 2 },
  ];
  if (minor) ev.push({ t: beat * 3.1, dur: beat * 0.26, midi: r + 4 });
  return ev;
}

function scalePeak(buf, target) {
  let pk = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = buf[i] < 0 ? -buf[i] : buf[i];
    if (a > pk) pk = a;
  }
  if (pk > 0) {
    const g = target / pk;
    for (let i = 0; i < buf.length; i++) buf[i] *= g;
  }
  return buf;
}

function mixBuses(buses, gains) {
  const n = buses[0].length;
  const out = new Float64Array(n);
  for (let b = 0; b < buses.length; b++) {
    const src = buses[b], g = gains[b];
    for (let i = 0; i < n; i++) out[i] += src[i] * g;
  }
  return scalePeak(out, 0.9);
}

// Guitar strums (soft-clipped), root/slash bass, kick-snare-hat, and a vocal
// line with vibrato plus non-chord passing tones.
function synthFullBand(chords, { bpm = 96, beatsPer = 4 } = {}) {
  const beat = 60 / bpm;
  const chordDur = beatsPer * beat;
  const duration = chords.length * chordDur + 0.35;
  const n = Math.ceil(duration * SR);
  const guitar = new Float64Array(n);
  const bass = new Float64Array(n);
  const drums = new Float64Array(n);
  const vocal = new Float64Array(n);
  const schedule = [];
  const harms = [1, 0.55, 0.32, 0.18, 0.1];
  chords.forEach((label, i) => {
    const start = i * chordDur;
    const end = start + chordDur;
    schedule.push({ label, start, end });
    const f = fingering(label);
    if (!f) throw new Error('no fingering for ' + label);
    const bm = bassMidiOf(label);
    for (let b = 0; b < beatsPer; b++) {
      const t = start + b * beat;
      strum(guitar, SR, t, f.frets, beat);
      addPartials(bass, SR, t, beat * 0.92, midiFreq(bm), 1, 0.42, harms);
      if (b % 2 === 0) addNoise(drums, SR, t, 0.11, 1, 'kick', 1000 + i * 8 + b);
      else addNoise(drums, SR, t, 0.13, 0.95, 'snare', 2000 + i * 8 + b);
      addNoise(drums, SR, t, 0.045, 0.62, 'hat', 3000 + i * 8 + b);
      addNoise(drums, SR, t + beat * 0.5, 0.04, 0.42, 'hat', 4000 + i * 8 + b);
    }
    for (const ev of melodyEvents(label, beat)) {
      addPartials(vocal, SR, start + ev.t, ev.dur, midiFreq(ev.midi), 1, Math.max(0.25, ev.dur * 1.4), [1, 0.48, 0.22, 0.08], { vib: 0.012 });
    }
  });
  // Overdrive the guitar bus only, so harmonic distortion sits under the mix.
  scalePeak(guitar, 1);
  for (let i = 0; i < n; i++) guitar[i] = Math.tanh(2.7 * guitar[i]);
  const buf = mixBuses(
    [scalePeak(guitar, 1), scalePeak(bass, 1), scalePeak(drums, 1), scalePeak(vocal, 1)],
    [0.85, 0.8, 1, 0.72],
  );
  return { buf, schedule, duration };
}

// One rendered bar per distinct chord, tiled out to `seconds`. Used for the
// runtime bench so a 3 minute track does not re-pluck every bar.
function synthTiledMix(chords, seconds, bpm = 100) {
  const beat = 60 / bpm;
  const beatsPer = 4;
  const chordDur = beatsPer * beat;
  const cells = new Map();
  for (const label of chords) {
    if (cells.has(label)) continue;
    const syn = synthFullBand([label], { bpm, beatsPer });
    const nCell = Math.floor(chordDur * SR);
    cells.set(label, syn.buf.subarray(0, nCell));
  }
  const n = Math.ceil(seconds * SR);
  const buf = new Float64Array(n);
  let pos = 0;
  let i = 0;
  const schedule = [];
  while (pos < n) {
    const label = chords[i % chords.length];
    const cell = cells.get(label);
    const take = Math.min(cell.length, n - pos);
    buf.set(cell.subarray(0, take), pos);
    const start = pos / SR;
    schedule.push({ label, start, end: (pos + take) / SR });
    pos += take;
    i++;
  }
  return { buf, schedule, duration: n / SR };
}

function rootId(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  return p ? String(p.root) : label;
}
function triadId(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return label;
  const q = p.qual;
  let k;
  if (q === 'm' || q === 'm7' || q === 'm6') k = 'min';
  else if (q === '7') k = '7';
  else if (q === 'sus4' || q === 'sus2' || q === '7sus4') k = q;
  else if (q === 'dim' || q === 'dim7' || q === 'aug' || q === 'm7-5') k = q;
  else k = 'maj';
  return p.root + ':' + k;
}

const FULLBAND = [
  { name: 'pop band', chords: ['C', 'G', 'Am', 'F', 'C', 'G', 'Am', 'F'] },
  { name: 'rock band', chords: ['G', 'D', 'Em', 'C', 'G', 'D', 'Em', 'C'], opts: { bpm: 128 } },
  { name: 'minor groove', chords: ['Am', 'F', 'C', 'G', 'Am', 'Dm', 'Em', 'Am'] },
  { name: 'secondary dominants', chords: ['C', 'A7', 'Dm', 'G7', 'C', 'E7', 'Am', 'G'] },
  { name: 'sevenths band', chords: ['C', 'Am7', 'Dm7', 'G7', 'C', 'F', 'G7', 'C'] },
  { name: 'slash band', chords: ['C', 'G/B', 'Am', 'Am/G', 'F', 'C/E', 'Dm', 'G'] },
  { name: 'borrowed bVII', chords: ['C', 'Bb', 'F', 'C', 'Am', 'G', 'F', 'G'] },
  { name: 'andalusian', chords: ['Am', 'G', 'F', 'E7', 'Am', 'G', 'F', 'E7'], opts: { bpm: 76 } },
];

function runMixSet(name, songs) {
  let n = 0, hit = 0, rootHit = 0, triadHit = 0;
  const details = [];
  for (const song of songs) {
    const syn = synthFullBand(song.chords, song.opts || {});
    const result = analyze(syn.buf, SR);
    const sc = score(result, syn.schedule);
    n += sc.n; hit += sc.hit; rootHit += sc.rootHit; triadHit += sc.triadHit;
    details.push({
      name: song.name,
      acc: sc.acc, n: sc.n, hit: sc.hit,
      rootAcc: sc.n ? sc.rootHit / sc.n : 0,
      triadAcc: sc.n ? sc.triadHit / sc.n : 0,
      bpm: result.bpm, key: result.key.name,
      wrong: sc.wrong,
    });
  }
  return {
    name, n, hit, acc: n ? hit / n : 0,
    rootAcc: n ? rootHit / n : 0, triadAcc: n ? triadHit / n : 0,
    byType: new Map(), details,
  };
}

function benchThreeMinutes() {
  const loop = ['C', 'G', 'Am', 'F', 'Dm', 'Em', 'G7', 'C'];
  const tSynth = performance.now();
  const syn = synthTiledMix(loop, 180, 100);
  const synthMs = performance.now() - tSynth;
  const tA = performance.now();
  const result = analyze(syn.buf, SR);
  const analyzeMs = performance.now() - tA;
  return { synthMs, analyzeMs, duration: syn.duration, bpm: result.bpm, beats: result.labels.length };
}

const slashOpts = { bassBoostFor: (label) => (label.includes('/') ? 1.55 : 1) };
const NOVEL = [
  { name: 'add9', chords: ['Cadd9', 'Gadd9', 'Dadd9', 'Aadd9'] },
  { name: 'six', chords: ['C6', 'D6', 'G6', 'A6', 'Am6', 'Dm6', 'Em6'] },
  { name: '7sus4', chords: ['A7sus4', 'D7sus4', 'E7sus4', 'G7sus4'] },
  { name: 'dim-aug', chords: ['Bdim', 'Ddim', 'Edim', 'Caug', 'Gaug', 'Daug', 'Eaug'] },
  { name: 'm7-5', chords: ['Bm7-5', 'Em7-5', 'Am7-5', 'E7'] },
  { name: 'dim7', chords: ['Bdim7', 'Edim7', 'Ddim7', 'Adim7'] },
  { name: 'slash line', chords: ['C', 'G/B', 'Am', 'Am/G', 'F', 'C/E', 'D/F#', 'C/G'], opts: slashOpts },
  { name: 'slash color', chords: ['G/F#', 'F/C', 'D/F#', 'Am/G'], opts: slashOpts },
];

const PLAIN = [
  { name: 'C G Am F', chords: ['C', 'G', 'Am', 'F'] },
  { name: 'G D Em C', chords: ['G', 'D', 'Em', 'C'] },
  { name: 'D A Bm G', chords: ['D', 'A', 'Bm', 'G'] },
  { name: 'Am F C G', chords: ['Am', 'F', 'C', 'G'] },
  { name: 'C Am Dm G7', chords: ['C', 'Am', 'Dm', 'G7'] },
  { name: 'G Em C D', chords: ['G', 'Em', 'C', 'D'] },
  { name: 'sus', chords: ['D', 'Dsus4', 'Dsus2', 'A', 'Asus4', 'Asus2', 'E', 'Esus4'] },
  { name: 'sevenths', chords: ['C', 'CM7', 'Am7', 'Dm7', 'G7', 'F'] },
  { name: 'blues A', chords: ['A', 'A7', 'D7', 'E7'] },
  { name: 'Em Am D G', chords: ['Em', 'Am', 'D', 'G'] },
  { name: 'F C G Am', chords: ['F', 'C', 'G', 'Am'] },
  { name: 'E B C#m A', chords: ['E', 'B', 'C#m', 'A'] },
  { name: 'opens', chords: ['C', 'D', 'E', 'G', 'A', 'Am', 'Em', 'Dm'] },
];

function report(set) {
  const extra = set.rootAcc !== undefined ? `  root ${pct(set.rootAcc)}  triad ${pct(set.triadAcc)}` : '';
  console.log(`\n== ${set.name}: ${set.hit}/${set.n} = ${pct(set.acc)}${extra}`);
  for (const d of set.details) {
    const mark = d.acc < 0.99 ? '  **' : '';
    console.log(`  ${d.name}: ${d.hit}/${d.n} ${pct(d.acc)}  bpm ${d.bpm} key ${d.key}${mark}`);
    for (const w of d.wrong) console.log(`     t=${w.t} expected ${w.exp} got ${w.got}`);
  }
}

// unit checks that do not need audio (safe on the current engine too)
const NEED = {
  '': [0, 4], m: [0, 3], '7': [0, 4, 10], M7: [0, 4, 11], m7: [0, 3, 10],
  sus4: [0, 5], sus2: [0, 2], dim: [0, 3, 6], aug: [0, 4, 8], '6': [0, 4, 9],
  m6: [0, 3, 9], add9: [0, 4, 2], 'm7-5': [0, 3, 6, 10], dim7: [0, 3, 6, 9], '7sus4': [0, 5, 10],
};
function soundedPcs(frets) {
  const s = new Set();
  frets.forEach((f, i) => { if (f >= 0) s.add((OPEN_MIDI[i] + f) % 12); });
  return s;
}

function unitChecks() {
  const errors = [];
  const check = (cond, msg) => { if (!cond) errors.push(msg); };
  const eq = (got, exp, msg) => check(got === exp, msg + ' (got ' + got + ')');
  eq(transposeChord('C', 2, false), 'D', 'transpose C+2');
  eq(transposeChord('Am', 2, false), 'Bm', 'transpose Am+2');
  eq(transposeChord('F#m', -2, false), 'Em', 'transpose F#m-2');
  eq(transposeChord('Bb', 1, false), 'B', 'transpose Bb+1');
  eq(transposeChord('Bb', 0, true), 'Bb', 'Bb flats');
  eq(transposeChord('Am/G', 2, false), 'Bm/A', 'slash +2');
  eq(transposeChord('D/F#', 1, false), 'D#/G', 'D/F# +1 sharp');
  eq(transposeChord('D/F#', 1, true), 'Eb/G', 'D/F# +1 flat');
  eq(transposeChord('Cm7-5', 2, false), 'Dm7-5', 'm7-5 +2');
  eq(transposeChord('F#dim7', -2, true), 'Edim7', 'dim7 -2');
  eq(transposeChord('Abm6', 0, false), 'G#m6', 'Abm6 sharps');
  eq(transposeChord('C#7sus4', 1, true), 'D7sus4', '7sus4');
  eq(transposeChord('Caug', 4, false), 'Eaug', 'aug +4');
  eq(transposeChord('C/E', -4, true), 'Ab/C', 'C/E -4 flats');
  eq(transposeChord('Cadd9', -1, true), 'Badd9', 'add9 -1');
  eq(normalizeQual('m7b5'), 'm7-5', 'alias m7b5');
  eq(normalizeQual('m7(b5)'), 'm7-5', 'alias m7(b5)');
  eq(normalizeQual('maj7'), 'M7', 'alias maj7');
  eq(parseChord('Cm7b5').qual, 'm7-5', 'parse m7b5');
  const pSlash = parseChord('C#m7-5/A#');
  check(pSlash && pSlash.root === 1 && pSlash.qual === 'm7-5' && pSlash.bass === 10, 'parse C#m7-5/A# ' + JSON.stringify(pSlash));
  const pFlat = parseChord('Bbm7-5/Eb');
  check(pFlat && pFlat.root === 10 && pFlat.qual === 'm7-5' && pFlat.bass === 3, 'parse Bbm7-5/Eb ' + JSON.stringify(pFlat));
  check(parseChord('D/F#').bass === 6 && parseChord('D/F#').qual === '', 'parse D/F#');
  check(QUALITIES.map(q => q.id).join(',') === ',m,7,M7,m7,sus4,sus2,6,m6,add9,7sus4,dim,aug,m7-5,dim7', 'quality ids');
  for (const q of QUALITIES) {
    for (let r = 0; r < 12; r++) {
      const lab = NOTE_SHARP[r] + q.id;
      const f = fingering(lab);
      check(f && f.frets.length === 6, 'fingering ' + lab);
      const pcs = f ? soundedPcs(f.frets) : new Set();
      for (const iv of NEED[q.id]) check(pcs.has((r + iv) % 12), lab + ' missing +' + iv + ' frets ' + (f && f.frets));
      const svg = diagramSVG(lab);
      check(svg.includes('>' + lab + '<') || svg.includes(lab), 'svg ' + lab);
      const d = difficulty(lab);
      check(typeof d === 'number' && d > 0 && d <= 6, 'diff ' + lab + ' ' + d);
      eq(chordName(r, QUALITIES.indexOf(q), false), lab, 'chordName ' + lab);
    }
  }
  for (const lab of ['G/B', 'C/G', 'D/F#', 'C/E', 'Am/G', 'F/C', 'G/F#']) {
    const f = fingering(lab);
    const p = parseChord(lab);
    const pcs = soundedPcs(f.frets);
    check(pcs.has(p.bass), lab + ' bass not in grip ' + f.frets);
    check(diagramSVG(lab).includes(lab), 'svg slash ' + lab);
    // a slash we did not tabulate falls back to the base grip, label still shows the bass
    const odd = NOTE_SHARP[p.root] + p.qual + '/' + NOTE_SHARP[(p.bass + 1) % 12];
    const fb = fingering(odd);
    const base = fingering(NOTE_SHARP[p.root] + p.qual);
    check(fb && base && fb.frets.join() === base.frets.join(), 'fallback ' + odd);
    check(diagramSVG(odd).includes(odd), 'fallback label ' + odd);
  }
  const easy = capoRanking([{ label: 'G', start: 0, end: 1 }, { label: 'D', start: 1, end: 2 }, { label: 'Em', start: 2, end: 3 }, { label: 'C', start: 3, end: 4 }], 0);
  check(easy[0].capo === 0, 'capo G stays 0, got ' + easy[0].capo);
  const barre = capoRanking([{ label: 'F', start: 0, end: 1 }, { label: 'Bb', start: 1, end: 2 }, { label: 'C', start: 2, end: 3 }], 0);
  check(barre[0].capo === 3, 'capo F Bb C wants 3, got ' + barre[0].capo);
  const withNew = capoRanking([{ label: 'Cadd9', start: 0, end: 2 }, { label: 'G/B', start: 2, end: 3 }, { label: 'Am', start: 3, end: 4 }], 0);
  check(withNew.length === 8 && withNew[0].cost < withNew[withNew.length - 1].cost, 'capo ranking ordered');
  if (errors.length) {
    console.log('\nUNIT FAILURES (' + errors.length + '):');
    errors.slice(0, 40).forEach(e => console.log('  - ' + e));
    process.exitCode = 1;
  } else console.log('\nunit checks ok');
  return errors;
}

function reportTypes(set) {
  const rows = [...set.byType.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
  for (const [k, v] of rows) console.log(`  [${k}] ${v.hit}/${v.n} ${pct(v.n ? v.hit / v.n : 0)}`);
}

console.log('qualities:', QUALITIES.map(q => q.id || 'maj').join(' '));
unitChecks();
const plain = runSet('plain', PLAIN);
report(plain);
const novel = runSet('novel', NOVEL);
report(novel);
reportTypes(novel);
const full = runMixSet('full-band', FULLBAND);
report(full);
const bench = benchThreeMinutes();
console.log('\nPLAIN_ACC', pct(plain.acc));
console.log('NOVEL_ACC', pct(novel.acc));
console.log('FULL_ACC', pct(full.acc));
console.log('FULL_ROOT', pct(full.rootAcc));
console.log('FULL_TRIAD', pct(full.triadAcc));
console.log('BENCH_SYNTH_MS', bench.synthMs.toFixed(0));
console.log('BENCH_ANALYZE_MS', bench.analyzeMs.toFixed(0));
console.log('BENCH_BPM', bench.bpm, 'beats', bench.beats, 'dur', bench.duration.toFixed(1));
if (plain.acc < 0.99) {
  console.error('plain-chord accuracy dropped below 99%');
  process.exitCode = 1;
}
if (novel.acc < 0.99) {
  console.error('novel-chord accuracy dropped below 99%');
  process.exitCode = 1;
}
if (full.acc < 0.95) {
  console.error('full-band accuracy dropped below 95%');
  process.exitCode = 1;
}
