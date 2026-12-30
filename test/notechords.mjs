// Notes-to-chords checks. Run: node test/notechords.mjs
// Full chord tones, sparse melody top-3, TAB slot conversion, and fusion mix.

import { chordsFromNotes, notesFromTabSlots, fuseChordScores, extractNoteFeatures, disagreeBars } from '../js/notechords.js';
import { extractChordFeatures, decodeChords, parseChord } from '../js/engine.js';

const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

function boundsAt(bpm, nBeats) {
  const beat = 60 / bpm;
  const b = [];
  for (let i = 0; i <= nBeats; i++) b.push(i * beat);
  return b;
}

function hold(midis, t0, t1, vel = 0.9) {
  return midis.map(midi => ({ midi, t0, t1, vel }));
}

function rootOf(label) {
  const p = parseChord(label);
  return p ? p.root : null;
}

// C – G – Am – F, one chord per bar, full voicing.
{
  const bounds = boundsAt(120, 16);
  const beat = 0.5;
  const notes = [];
  const prog = [
    [48, 52, 55, 60],
    [43, 47, 50, 55],
    [45, 48, 52, 57],
    [41, 45, 48, 53],
  ];
  prog.forEach((pcs, bar) => {
    notes.push(...hold(pcs, bar * 4 * beat, (bar + 1) * 4 * beat));
  });
  const r = chordsFromNotes(notes, bounds, { meter: 4, downbeatIndex: 0, bpm: 120 });
  const want = [0, 0, 0, 0, 7, 7, 7, 7, 9, 9, 9, 9, 5, 5, 5, 5];
  let hit = 0;
  for (let i = 0; i < 16; i++) if (rootOf(r.labels[i]) === want[i]) hit++;
  check(hit >= 15, 'full voicing roots ' + hit + '/16 got ' + r.labels.join(' '));
  check(!r.sparse, 'full voicing should not be sparse');
  check(r.candidates.length >= 4, 'bar candidates exist');
  check(r.candidates[0].candidates.length >= 1 && r.candidates[0].candidates[0].label[0] === 'C', 'bar 0 top is C-family, got ' + JSON.stringify(r.candidates[0].candidates[0]));
}

// Sparse melody of C major: top-3 of each bar should include a plausible chord.
{
  const line = [64, 62, 60, 64, 67, 65, 64, 62, 60, 62, 64, 60, 65, 64, 62, 60];
  const bounds = boundsAt(120, line.length);
  const notes = line.map((midi, i) => ({ midi, t0: i * 0.5, t1: i * 0.5 + 0.42, vel: 0.85 }));
  const r = chordsFromNotes(notes, bounds, { meter: 4, downbeatIndex: 0, bpm: 120 });
  check(r.sparse, 'melody-only is sparse');
  check(r.candidates.length >= 4, 'melody bar candidates');
  const bar0 = r.candidates[0].candidates.map(c => c.label);
  const ok = bar0.some(l => /^(C|Am|Em|F|G)/.test(l));
  check(ok, 'melody bar 0 top-3 looks harmonic, got ' + bar0.join(','));
  check(r.candidates.every(b => b.candidates.length >= 1), 'each bar has a candidate');
}

// TAB slots → notes
{
  const bounds = [0, 0.5, 1.0];
  const tab = {
    division: 2,
    slots: [
      { midi: 48, string: 5 },
      { notes: [{ midi: 52, string: 4 }, { midi: 55, string: 3 }] },
      { midi: 60, string: 2 },
      null,
    ],
  };
  const notes = notesFromTabSlots(tab, bounds);
  check(notes.length === 4, 'tab notes count ' + notes.length);
  check(notes[0].t0 === 0 && notes[0].midi === 48, 'first tab note');
}

// Disagreement helper
{
  const d = disagreeBars(['C', 'C', 'C', 'C', 'G', 'G', 'G', 'G'], ['C', 'C', 'Am', 'C', 'G', 'G', 'G', 'G'], { meter: 4, downbeatIndex: 0 });
  check(d.length === 1 && d[0] === 0, 'disagree bar 0, got ' + d.join(','));
}

// Fusion runs and returns labels of the same length as audio decode.
{
  const sr = 22050;
  const dur = 4;
  const x = new Float32Array(Math.floor(dur * sr));
  // crude C chord partials
  for (const f of [130.81, 164.81, 196.00, 261.63]) {
    for (let i = 0; i < x.length; i++) x[i] += 0.12 * Math.sin(2 * Math.PI * f * i / sr);
  }
  const feat = extractChordFeatures(x, sr);
  const audio = decodeChords(feat);
  const notes = [];
  for (let t = 0; t < dur; t += 0.5) notes.push(...hold([48, 52, 55, 60], t, t + 0.5));
  const nfeat = extractNoteFeatures(notes, feat.bounds, { duration: feat.duration, bpm: feat.bpm });
  const fused = fuseChordScores(feat, nfeat, { meter: 4 });
  check(fused.labels.length === audio.labels.length, 'fusion label length');
  check(fused.labels.some(l => l !== 'N'), 'fusion produced a chord');
}

if (errors.length) {
  console.log('NOTECHORDS FAILURES (' + errors.length + '):');
  errors.forEach(e => console.log('  - ' + e));
  process.exit(1);
}
console.log('notechords checks ok');
