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
  let n = 0, hit = 0;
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
    const kind = best.label.includes('/') ? 'slash:' + best.label.replace(/^[A-G][#b]?/, '') : (parseChord(best.label)?.qual ?? '?');
    const rec = byType.get(kind) || { n: 0, hit: 0 };
    rec.n++; rec.hit += ok ? 1 : 0;
    byType.set(kind, rec);
  }
  return { n, hit, acc: n ? hit / n : 0, wrong, byType };
}

function runSet(name, songs) {
  let n = 0, hit = 0;
  const byType = new Map();
  const details = [];
  for (const song of songs) {
    const syn = synthProgression(song.chords, song.opts || {});
    const result = analyze(syn.buf, SR);
    const sc = score(result, syn.schedule);
    n += sc.n; hit += sc.hit;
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
  return { name, n, hit, acc: n ? hit / n : 0, byType, details };
}

function pct(x) { return (100 * x).toFixed(2) + '%'; }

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
  console.log(`\n== ${set.name}: ${set.hit}/${set.n} = ${pct(set.acc)}`);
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
console.log('\nPLAIN_ACC', pct(plain.acc));
console.log('NOVEL_ACC', pct(novel.acc));
if (plain.acc < 0.99) {
  console.error('plain-chord accuracy dropped below 99%');
  process.exitCode = 1;
}
