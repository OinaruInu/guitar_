// Voicing checks. No audio. Run: node test/voicings.mjs
import { QUALITIES, NOTE_SHARP, NOTE_FLAT, parseChord } from '../js/engine.js';
import { voicings, validVoicing, diagramSVG, fingering } from '../js/chords.js';

const OPEN_PC = [4, 9, 2, 7, 11, 4]; // string 6 → 1
const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

function sounded(frets) {
  const notes = [];
  frets.forEach((f, i) => {
    if (f >= 0) notes.push({ i, f, pc: (OPEN_PC[i] + f) % 12 });
  });
  return notes;
}

// Independent of validVoicing(), so a bug in both places does not hide.
function problems(label, v) {
  const p = parseChord(label);
  if (!p) return ['unparsed ' + label];
  const q = QUALITIES.find(x => x.id === p.qual);
  if (!q) return ['unknown quality ' + label];
  const why = [];
  if (!v || !v.frets || v.frets.length !== 6) return ['bad frets'];
  if (!v.name) why.push('missing name');
  if (v.base !== 1 && !(v.base > 1)) why.push('bad base ' + v.base);
  const notes = sounded(v.frets);
  if (notes.length < 3) why.push('too few notes');
  const tones = new Set(q.iv.map(iv => (p.root + iv) % 12));
  const slash = p.bass !== null && p.bass !== p.root;
  if (slash) tones.add(p.bass);
  for (const n of notes) {
    if (n.f > 15) why.push('fret ' + n.f);
    if (!tones.has(n.pc)) why.push('non-chord tone ' + n.pc);
  }
  const pcs = new Set(notes.map(n => n.pc));
  if (!pcs.has(p.root)) why.push('missing root');
  const sus = p.qual === 'sus2' || p.qual === 'sus4' || p.qual === '7sus4';
  if (!sus) {
    const third = q.iv.find(iv => iv === 3 || iv === 4);
    if (third !== undefined && !pcs.has((p.root + third) % 12)) why.push('missing 3rd');
  } else {
    if ((p.qual === 'sus2') && !pcs.has((p.root + 2) % 12)) why.push('missing 2nd');
    if ((p.qual === 'sus4' || p.qual === '7sus4') && !pcs.has((p.root + 5) % 12)) why.push('missing 4th');
  }
  if (q.iv.includes(6) && !pcs.has((p.root + 6) % 12)) why.push('missing b5');
  if (q.iv.includes(8) && !pcs.has((p.root + 8) % 12)) why.push('missing #5');
  if (['7', 'm7', 'm7-5', '7sus4'].includes(p.qual) && !pcs.has((p.root + 10) % 12)) why.push('missing b7');
  if (p.qual === 'M7' && !pcs.has((p.root + 11) % 12)) why.push('missing M7');
  if (['6', 'm6', 'dim7'].includes(p.qual) && !pcs.has((p.root + 9) % 12)) why.push('missing 6th');
  if (p.qual === 'add9' && !pcs.has((p.root + 2) % 12)) why.push('missing 9th');
  if (slash) {
    if (notes[0].pc !== p.bass) why.push('bass not lowest');
    for (let s = 0; s < notes[0].i; s++) if (v.frets[s] !== -1) why.push('sounding below bass');
  }
  const fretted = notes.map(n => n.f).filter(f => f > 0);
  if (fretted.length && Math.max(...fretted) - Math.min(...fretted) > 3) why.push('span');
  const keys = new Set(notes.map(n => n.pc));
  // perfect 5th may be absent; nothing else outside the tone set (already checked)
  if (keys.size < 2) why.push('only one pitch class');
  return why;
}

let plainMin = 99, slashMin = 99;
for (const q of QUALITIES) {
  for (let r = 0; r < 12; r++) {
    const lab = NOTE_SHARP[r] + q.id;
    const vs = voicings(lab);
    if (vs.length < plainMin) plainMin = vs.length;
    check(vs.length >= 1, lab + ' has no voicing');
    check(vs.length <= 5, lab + ' has ' + vs.length + ' voicings');
    const seen = new Set();
    for (const v of vs) {
      const key = v.frets.join(',');
      check(!seen.has(key), lab + ' duplicate ' + key);
      seen.add(key);
      check(validVoicing(lab, v), lab + ' rejected by validVoicing ' + v.name + ' ' + key);
      const why = problems(lab, v);
      if (why.length) check(false, lab + ' ' + v.name + ' ' + key + ' ' + why.join(','));
      if (v.base > 1) {
        const svg = diagramSVG(lab, { voicing: v, compact: true });
        check(svg.includes('class="fnum">' + v.base + '<'), lab + ' diagram missing fret ' + v.base);
        check(!svg.includes('class="nut"'), lab + ' high diagram still draws the nut');
      }
    }
    const openSvg = diagramSVG(lab);
    check(openSvg.includes(lab), 'svg title ' + lab);
  }
}

const SLASH = [
  'G/B', 'C/G', 'D/F#', 'C/E', 'Am/G', 'F/C', 'G/F#',
  'Bb/D', 'Em/B', 'C/Bb', 'F#m/C#', 'D7/F#', 'Am7/G', 'Cadd9/E',
  'Caug/G#', 'Bm7-5/F', 'A/C#', 'Dm/A', 'E7/B', 'Gsus4/D',
];
for (const lab of SLASH) {
  const vs = voicings(lab);
  if (vs.length < slashMin) slashMin = vs.length;
  check(vs.length >= 1, lab + ' slash has no voicing');
  check(vs.length <= 5, lab + ' slash has ' + vs.length);
  for (const v of vs) {
    check(validVoicing(lab, v), lab + ' validVoicing ' + v.frets);
    const why = problems(lab, v);
    if (why.length) check(false, lab + ' ' + v.name + ' ' + v.frets.join(',') + ' ' + why.join(','));
  }
  // Flat spelling resolves to the same grips.
  const p = parseChord(lab);
  const flat = NOTE_FLAT[p.root] + p.qual + '/' + NOTE_FLAT[p.bass];
  const a = voicings(lab).map(v => v.frets.join(',')).join('|');
  const b = voicings(flat).map(v => v.frets.join(',')).join('|');
  check(a === b, 'enharmonic grips ' + lab + ' vs ' + flat);
}

// Recorded open chords stay the default (easiest) grip.
for (const lab of ['C', 'G', 'D', 'A', 'E', 'Am', 'Em', 'Dm', 'C7', 'G7', 'G/B', 'C/E', 'D/F#']) {
  const v = voicings(lab)[0];
  const f = fingering(lab);
  check(v && f && v.frets.join(',') === f.frets.join(','), lab + ' default changed from the open grip');
  check(v && v.name === 'ローコード', lab + ' default name ' + (v && v.name));
  const svg = diagramSVG(lab, { voicing: v });
  check(svg.includes('class="nut"'), lab + ' open diagram should show the nut');
}

const fVs = voicings('F');
check(fVs.some(v => v.frets.join(',') === '-1,-1,3,2,1,1'), 'F missing small grip xx3211');
check(fVs.some(v => v.frets.join(',') === '1,3,3,2,1,1' && v.name.indexOf('6弦') >= 0), 'F missing E-shape barre');
check(fVs[0].frets.join(',') === '-1,-1,3,2,1,1', 'F easiest should be the small grip');
check(fVs.some(v => v.base > 1), 'F should offer a shape away from the nut');

const high = voicings('F').find(v => v.base > 1);
check(diagramSVG('F', { voicing: high }).includes('>' + high.base + '<'), 'F high diagram fret number');

// Same chord, different display spelling, still at least one grip.
check(voicings('Bbm7-5').length >= 1, 'flat m7-5');
check(voicings('N') .length === 0, 'N is not a chord');

console.log('plain voicings per chord: min ' + plainMin + ', slash set min ' + slashMin);
if (errors.length) {
  console.log('VOICING FAILURES (' + errors.length + ')');
  errors.slice(0, 40).forEach(e => console.log('  - ' + e));
  process.exit(1);
}
console.log('voicing checks ok (' + (12 * QUALITIES.length) + ' chords, ' + SLASH.length + ' slash)');
