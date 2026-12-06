// Guitar fingerings, chord diagrams (SVG), capo suggestion
import { parseChord, transposeChord, NOTE_SHARP, normalizeQual, QUALITIES } from './engine.js';

// strings 6→1, -1 = mute. Keys use sharp spelling, including slash bass (G/B, D/F#).
const OPEN = {
  'C': [-1,3,2,0,1,0], 'C7': [-1,3,2,3,1,0], 'CM7': [-1,3,2,0,0,0], 'Csus4': [-1,3,3,0,1,1], 'Csus2': [-1,3,0,0,1,3],
  'D': [-1,-1,0,2,3,2], 'Dm': [-1,-1,0,2,3,1], 'D7': [-1,-1,0,2,1,2], 'DM7': [-1,-1,0,2,2,2], 'Dm7': [-1,-1,0,2,1,1], 'Dsus4': [-1,-1,0,2,3,3], 'Dsus2': [-1,-1,0,2,3,0],
  'E': [0,2,2,1,0,0], 'Em': [0,2,2,0,0,0], 'E7': [0,2,0,1,0,0], 'EM7': [0,2,1,1,0,0], 'Em7': [0,2,0,0,0,0], 'Esus4': [0,2,2,2,0,0],
  'G': [3,2,0,0,0,3], 'G7': [3,2,0,0,0,1], 'GM7': [3,2,0,0,0,2], 'Gsus4': [3,3,0,0,1,3], 'Gsus2': [3,0,0,0,3,3],
  'A': [-1,0,2,2,2,0], 'Am': [-1,0,2,2,1,0], 'A7': [-1,0,2,0,2,0], 'AM7': [-1,0,2,1,2,0], 'Am7': [-1,0,2,0,1,0], 'Asus4': [-1,0,2,2,3,0], 'Asus2': [-1,0,2,2,0,0],
  'FM7': [-1,-1,3,2,1,0], 'B7': [-1,2,1,2,0,2], 'Bm7': [-1,2,0,2,0,2], 'Em9': [0,2,0,0,0,2],
  // new qualities — open shapes where a common grip exists
  'Cadd9': [-1,3,2,0,3,0], 'Gadd9': [3,2,0,2,0,3], 'Dadd9': [-1,-1,0,2,5,2], 'Aadd9': [-1,0,2,4,2,0],
  'C6': [-1,3,2,2,1,0], 'D6': [-1,-1,0,2,0,2], 'G6': [3,2,0,0,0,0], 'A6': [-1,0,2,2,2,2],
  'Am6': [-1,0,2,2,1,2], 'Dm6': [-1,-1,0,2,0,1], 'Em6': [0,2,2,0,2,0],
  'A7sus4': [-1,0,2,0,3,0], 'D7sus4': [-1,-1,0,2,1,3], 'E7sus4': [0,2,0,2,3,0], 'G7sus4': [3,3,0,0,1,1],
  'Caug': [-1,3,2,1,1,0], 'Gaug': [3,2,1,0,0,3], 'Daug': [-1,-1,0,3,3,2], 'Aaug': [-1,0,3,2,2,1], 'Eaug': [0,3,2,1,1,0],
  'Bdim': [-1,2,3,4,3,-1], 'Ddim': [-1,-1,0,1,3,1], 'Edim': [0,1,2,0,-1,0],
  'Bdim7': [-1,2,3,1,3,-1], 'Ddim7': [-1,-1,0,1,0,1], 'Edim7': [0,1,2,0,2,0],
  'Bm7-5': [-1,2,3,2,3,-1], 'Am7-5': [-1,0,1,2,1,3], 'Em7-5': [0,1,0,0,3,0],
  // common slash / on-bass grips
  'G/B': [-1,2,0,0,0,3], 'C/G': [3,3,2,0,1,0], 'D/F#': [2,-1,0,2,3,2], 'C/E': [0,3,2,0,1,0],
  'Am/G': [3,0,2,2,1,0], 'F/C': [-1,3,3,2,1,1], 'G/F#': [2,-1,0,0,0,3],
};
// difficulty: 1 = easy open chord. Legacy names keep their old scores.
const EASY = new Set(['C','C7','CM7','Csus4','D','Dm','D7','DM7','Dm7','Dsus4','Dsus2','E','Em','E7','EM7','Em7','Esus4','G','G7','GM7','Gsus4','A','Am','A7','AM7','Am7','Asus4','Asus2','FM7','B7','Gsus2','Csus2',
  'Cadd9','Gadd9','C6','D6','G6','A6','Dm6','Em6','A7sus4','D7sus4','E7sus4','G/B','C/E','G/F#']);
const MEDIUM = {
  'F': 2.5, 'Bm': 2.5, 'Bm7': 1.6, 'Fm': 3, 'B': 3.5, 'F7': 2.5, 'Bb': 3,
  'Am6': 1.6, 'Aadd9': 2.2, 'Dadd9': 2.3, 'Caug': 1.6, 'Gaug': 1.8, 'Daug': 1.8, 'Aaug': 2,
  'Bdim': 2.2, 'Ddim': 1.8, 'Bdim7': 2.4, 'Bm7-5': 2.2, 'Am7-5': 2, 'Em7-5': 1.8,
  'C/G': 2.2, 'D/F#': 1.8, 'Am/G': 2, 'F/C': 2.5, 'G7sus4': 1.6,
};
const LEGACY_Q = new Set(['', 'm', '7', 'M7', 'm7', 'sus4', 'sus2']);

const ESHAPE = {
  '': [0,2,2,1,0,0], 'm': [0,2,2,0,0,0], '7': [0,2,0,1,0,0], 'M7': [0,-1,1,1,0,-1], 'm7': [0,2,0,0,0,0], 'sus4': [0,2,2,2,0,0],
  'dim': [0,1,2,0,-1,0], 'aug': [0,3,2,1,1,0], '6': [0,2,2,1,2,0], 'm6': [0,2,2,0,2,0],
  'add9': [0,2,2,1,0,2], 'm7-5': [0,1,0,0,3,0], 'dim7': [0,1,2,0,2,0], '7sus4': [0,2,0,2,3,0],
};
const ASHAPE = {
  '': [-1,0,2,2,2,0], 'm': [-1,0,2,2,1,0], '7': [-1,0,2,0,2,0], 'M7': [-1,0,2,1,2,0], 'm7': [-1,0,2,0,1,0], 'sus4': [-1,0,2,2,3,0], 'sus2': [-1,0,2,2,0,0],
  'dim': [-1,0,1,2,1,-1], 'aug': [-1,0,3,2,2,1], '6': [-1,0,2,2,2,2], 'm6': [-1,0,2,2,1,2],
  'add9': [-1,0,2,4,2,0], 'm7-5': [-1,0,1,2,1,3], 'dim7': [-1,0,1,2,1,2], '7sus4': [-1,0,2,0,3,0],
};

function sharpName(c) {
  const slash = c.bass !== null && c.bass !== c.root ? '/' + NOTE_SHARP[c.bass] : '';
  return NOTE_SHARP[c.root] + c.qual + slash;
}

export function canonical(label) {
  const p = parseChord(label);
  if (!p) return null;
  return { root: p.root, qual: normalizeQual(p.qual), bass: p.bass };
}

function pack(frets, b) {
  const on = b > 0 ? frets.filter(v => v === b).length : 0;
  return { frets: frets.slice(), base: b > 0 ? b : 1, barre: on >= 2 ? b : null };
}

// Single legacy grip. Analysis synth, difficulty, and capo stay on this.
// The sheet uses voicings() so the player can pick another shape.
export function fingering(label) {
  const c = canonical(label);
  if (!c) return null;
  const name = sharpName(c);
  if (OPEN[name]) return pack(OPEN[name], 0);
  // No dedicated slash grip: same dots as the chord above the bass, label keeps the bass note.
  if (c.bass !== null && c.bass !== c.root) return fingering(NOTE_SHARP[c.root] + c.qual);
  const cands = [];
  if (ESHAPE[c.qual]) cands.push({ shape: ESHAPE[c.qual], b: (c.root - 4 + 12) % 12 });
  if (ASHAPE[c.qual]) cands.push({ shape: ASHAPE[c.qual], b: (c.root - 9 + 12) % 12 });
  if (!cands.length) {
    const q = /^m(?!aj)/.test(c.qual) ? 'm' : '';
    if (q === c.qual) return null;
    return fingering(NOTE_SHARP[c.root] + q);
  }
  cands.sort((x, y) => x.b - y.b);
  const { shape, b } = cands[0];
  return pack(shape.map(f => (f < 0 ? -1 : f + b)), b);
}

function shapeDifficulty(f) {
  const played = f.frets.filter(v => v > 0);
  if (!played.length) return 1.2;
  const maxF = Math.max(...played);
  const span = maxF - Math.min(...played);
  let s;
  if (f.barre) s = 3.2 + Math.min(5, f.barre) * 0.05;
  else if (maxF <= 3) s = 1.2 + span * 0.25;
  else if (maxF <= 5) s = 1.8 + (maxF - 3) * 0.35;
  else s = 3.4;
  if (!f.barre && span >= 4) s += 0.5;
  return Math.round(s * 10) / 10;
}

export function difficulty(label) {
  if (!label || label === 'N') return 0;
  const c = canonical(label);
  if (!c) return 3;
  const name = sharpName(c);
  if (EASY.has(name)) return 1;
  const flatName = name.replace('A#', 'Bb');
  if (MEDIUM[name]) return MEDIUM[name];
  if (MEDIUM[flatName]) return MEDIUM[flatName];
  const slashed = c.bass !== null && c.bass !== c.root;
  if (slashed && !OPEN[name]) return difficulty(NOTE_SHARP[c.root] + c.qual);
  // Qualities the original app already knew keep the old "unknown shape = 4" fallback.
  if (!slashed && LEGACY_Q.has(c.qual)) return 4;
  const f = fingering(label);
  if (!f) return 4;
  return shapeDifficulty(f);
}

// segs: [{label, start, end}] (sounding chords). Returns [{capo, cost}] sorted best first
export function capoRanking(segs, transpose = 0) {
  const res = [];
  for (let capo = 0; capo <= 7; capo++) {
    let cost = 0, tot = 0;
    const seen = new Set();
    for (const s of segs) {
      if (s.label === 'N') continue;
      const shape = transposeChord(transposeChord(s.label, transpose), -capo);
      const d = s.end - s.start;
      cost += difficulty(shape) * d; tot += d;
      seen.add(shape);
    }
    // distinct-chord penalty for hard shapes + small penalty for high capo
    let distinct = 0; seen.forEach(x => distinct += difficulty(x) - 1);
    res.push({ capo, cost: (tot ? cost / tot : 0) + 0.15 * distinct + 0.04 * capo });
  }
  return res.sort((a, b) => a.cost - b.cost);
}

// ---------- voicings ----------
// Standard tuning, string 6 → 1. Pitch class of an open string.
const OPEN_PC = [4, 9, 2, 7, 11, 4];

// Movable grips besides the E-shape / A-shape tables: C, D, G forms and a few
// shells. rel is semitones above the index-finger fret (0 = barre or open).
// anchor is the string and relative fret that sounds the root.
const EXTRA = {
  '': [
    { rel: [-1, 3, 2, 0, 1, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 3, 2], anchor: [2, 0], family: 'D' },
    { rel: [3, 2, 0, 0, 0, 3], anchor: [0, 3], family: 'G' },
  ],
  'm': [
    { rel: [-1, 3, 1, 0, 1, 3], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 3, 1], anchor: [2, 0], family: 'D' },
  ],
  '7': [
    { rel: [-1, 3, 2, 3, 1, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 1, 2], anchor: [2, 0], family: 'D' },
  ],
  'M7': [
    { rel: [0, 2, 1, 1, 0, 0], anchor: [0, 0], family: 'E' },
    { rel: [-1, 3, 2, 0, 0, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 2, 2], anchor: [2, 0], family: 'D' },
  ],
  'm7': [
    { rel: [-1, 3, 1, 3, 1, 3], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 1, 1], anchor: [2, 0], family: 'D' },
  ],
  'sus4': [
    { rel: [-1, 3, 3, 0, 1, 1], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 3, 3], anchor: [2, 0], family: 'D' },
  ],
  'sus2': [
    { rel: [-1, 3, 0, 0, 1, 3], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 3, 0], anchor: [2, 0], family: 'D' },
    { rel: [-1, -1, 2, 2, 0, 0], anchor: [2, 2], family: 'shell' },
  ],
  '6': [
    { rel: [-1, 3, 2, 2, 1, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 0, 2], anchor: [2, 0], family: 'D' },
    { rel: [3, 2, 0, 0, 0, 0], anchor: [0, 3], family: 'G' },
  ],
  'm6': [
    { rel: [-1, -1, 0, 2, 0, 1], anchor: [2, 0], family: 'D' },
  ],
  'add9': [
    { rel: [-1, 3, 2, 0, 3, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 2, 5, 2], anchor: [2, 0], family: 'D' },
    { rel: [3, 2, 0, 2, 0, 3], anchor: [0, 3], family: 'G' },
  ],
  '7sus4': [
    { rel: [-1, -1, 0, 2, 1, 3], anchor: [2, 0], family: 'D' },
    { rel: [3, 3, 0, 0, 1, 1], anchor: [0, 3], family: 'G' },
  ],
  'dim': [
    { rel: [-1, -1, 0, 1, 3, 1], anchor: [2, 0], family: 'D' },
  ],
  'aug': [
    { rel: [-1, 3, 2, 1, 1, 0], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 3, 3, 2], anchor: [2, 0], family: 'D' },
    { rel: [3, 2, 1, 0, 0, 3], anchor: [0, 3], family: 'G' },
  ],
  'm7-5': [
    { rel: [-1, 3, 4, 3, 4, -1], anchor: [1, 3], family: 'C' },
    { rel: [-1, -1, 0, 1, 1, 1], anchor: [2, 0], family: 'D' },
  ],
  'dim7': [
    { rel: [-1, -1, 0, 1, 0, 1], anchor: [2, 0], family: 'D' },
  ],
};

function templatesFor(qual) {
  const list = [];
  const sym = qual === 'dim7' ? [3, 6, 9] : qual === 'aug' ? [4, 8] : null;
  if (ESHAPE[qual]) list.push({ rel: ESHAPE[qual], anchor: [0, 0], family: 'E', shifts: sym });
  if (ASHAPE[qual]) list.push({ rel: ASHAPE[qual], anchor: [1, 0], family: 'A', shifts: sym });
  for (const s of EXTRA[qual] || []) list.push(s);
  return list;
}

// Chord-tone rules. Perfect 5th may be missing. Root is required.
// The 3rd is required except sus. Color tones and altered 5ths are required,
// otherwise a C7 grip could be a plain C. Slash bass is an allowed tone and
// must be the lowest note that sounds.
function specOf(c) {
  const q = QUALITIES.find(x => x.id === c.qual);
  if (!q) return null;
  const tones = new Set(q.iv.map(i => (c.root + i) % 12));
  const bass = c.bass !== null && c.bass !== c.root ? c.bass : null;
  if (bass !== null) tones.add(bass);
  const has = iv => q.iv.indexOf(iv) >= 0;
  const req = new Set([c.root]);
  const sus = c.qual === 'sus2' || c.qual === 'sus4' || c.qual === '7sus4';
  if (!sus) {
    if (has(3)) req.add((c.root + 3) % 12);
    else if (has(4)) req.add((c.root + 4) % 12);
  } else {
    if (has(2)) req.add((c.root + 2) % 12);
    if (has(5)) req.add((c.root + 5) % 12);
  }
  if (has(6)) req.add((c.root + 6) % 12);
  if (has(8)) req.add((c.root + 8) % 12);
  if (c.qual === '7' || c.qual === 'm7' || c.qual === 'm7-5' || c.qual === '7sus4') req.add((c.root + 10) % 12);
  if (c.qual === 'M7') req.add((c.root + 11) % 12);
  if (c.qual === '6' || c.qual === 'm6' || c.qual === 'dim7') req.add((c.root + 9) % 12);
  if (c.qual === 'add9') req.add((c.root + 2) % 12);
  return { tones, req, bass };
}

function fingerCount(frets) {
  const groups = new Map();
  for (let i = 0; i < 6; i++) {
    if (frets[i] > 0) {
      const f = frets[i];
      if (!groups.has(f)) groups.set(f, []);
      groups.get(f).push(i);
    }
  }
  let n = 0;
  for (const [fret, ss] of groups) {
    ss.sort((a, b) => a - b);
    let barreable = true;
    for (let s = ss[0]; s <= ss[ss.length - 1]; s++) {
      if (frets[s] === 0 || (frets[s] > 0 && frets[s] < fret)) barreable = false;
    }
    n += barreable ? 1 : ss.length;
  }
  return n;
}

// True when every sounding note is a chord tone, the grip has the notes the
// quality needs, the hand fits in four frets, and nothing sits above fret 15.
export function validVoicing(label, voicing) {
  const c = canonical(label);
  if (!c || !voicing || !voicing.frets) return false;
  return fretOk(voicing.frets, specOf(c));
}

function fretOk(frets, spec) {
  if (!spec || !frets || frets.length !== 6) return false;
  const sounded = [];
  for (let i = 0; i < 6; i++) {
    const f = frets[i];
    if (!Number.isInteger(f) || f < -1 || f > 15) return false;
    if (f >= 0) sounded.push(i);
  }
  if (sounded.length < 3 || sounded.length > 6) return false;
  const pcs = new Set();
  for (const i of sounded) pcs.add((OPEN_PC[i] + frets[i]) % 12);
  for (const pc of pcs) if (!spec.tones.has(pc)) return false;
  for (const pc of spec.req) if (!pcs.has(pc)) return false;
  if (spec.bass !== null) {
    const low = sounded[0];
    if ((OPEN_PC[low] + frets[low]) % 12 !== spec.bass) return false;
  }
  const fretted = [];
  for (const i of sounded) if (frets[i] > 0) fretted.push(frets[i]);
  if (fretted.length) {
    const mx = Math.max(...fretted), mn = Math.min(...fretted);
    if (mx - mn > 3) return false;
    if (frets.some(f => f === 0) && mx > 5) return false;
  }
  if (fingerCount(frets) > 4) return false;
  return true;
}

function barreInfo(frets, fromOpen) {
  if (fromOpen) return { barre: null, heavy: false };
  let minF = 99;
  for (const f of frets) if (f > 0 && f < minF) minF = f;
  if (minF === 99) return { barre: null, heavy: false };
  const at = [];
  frets.forEach((f, i) => { if (f === minF) at.push(i); });
  if (at.length < 2) return { barre: null, heavy: false };
  for (let s = at[0]; s <= at[at.length - 1]; s++) if (frets[s] === 0) return { barre: null, heavy: false };
  const heavy = at[0] === 0 || (at[at.length - 1] - at[0]) >= 3;
  return { barre: minF, heavy };
}

function baseOf(frets) {
  const played = frets.filter(f => f > 0);
  if (!played.length) return 1;
  if (frets.some(f => f === 0) || Math.max(...played) <= 4) return 1;
  return Math.min(...played);
}

function lowestPc(frets) {
  for (let i = 0; i < 6; i++) if (frets[i] >= 0) return (OPEN_PC[i] + frets[i]) % 12;
  return null;
}

function scoreOf(frets, meta) {
  let nOpen = 0, nSound = 0;
  const fretted = [];
  for (const f of frets) {
    if (f === 0) { nOpen++; nSound++; }
    else if (f > 0) { fretted.push(f); nSound++; }
  }
  const span = fretted.length ? Math.max(...fretted) - Math.min(...fretted) : 0;
  const minF = fretted.length ? Math.min(...fretted) : 0;
  let s = fingerCount(frets) * 4 + span * 3;
  if (meta.heavy) s += 16 + Math.min(minF, 12) * 0.35;
  else if (meta.barre) s += 4;
  else if (minF > 1) s += (minF - 1) * 0.8;
  if (minF >= 8) s += 7;
  else if (minF >= 5) s += 3;
  if (nSound <= 3) s += 6;
  s -= nOpen * 2;
  s -= Math.min(nSound, 6) * 0.35;
  if (meta.fromOpen) s -= 14;
  if (meta.reduced && !meta.heavy && minF <= 3 && nSound >= 4) s -= 2;
  if (meta.octave) s += 3;
  if (meta.searched) s += 12;
  // Non-slash grips are easier to recognize when the root is the lowest note.
  if (!meta.slash && meta.root !== undefined) {
    const low = lowestPc(frets);
    if (low !== null && low !== meta.root) s += 9;
  }
  return Math.round(s * 10) / 10;
}

function nameOf(frets, meta) {
  const n = frets.filter(f => f >= 0).length;
  if (meta.fromOpen) return 'ローコード';
  if (meta.octave) {
    if (meta.family === 'E') return 'ハイポジション(6弦)';
    if (meta.family === 'A') return 'ハイポジション(5弦)';
    if (meta.family === 'C') return 'ハイポジション(Cフォーム)';
    if (meta.family === 'D') return 'ハイポジション(Dフォーム)';
    if (meta.family === 'G') return 'ハイポジション(Gフォーム)';
    return 'ハイポジション';
  }
  if (meta.reduced || meta.family === 'shell') {
    if (meta.heavy) return '省略形';
    if ((meta.base === 1 || meta.b <= 3) && n >= 4) return '簡単版';
    if (n <= 4) return '省略形';
    return '簡単版';
  }
  if (meta.b === 0 && frets.some(f => f === 0)) return 'ローコード';
  if (meta.family === 'E' && meta.heavy) return 'バレー(6弦ルート)';
  if (meta.family === 'A' && meta.b > 0) return 'バレー(5弦ルート)';
  if (meta.family === 'C') return meta.b === 0 ? 'ローコード' : 'ハイポジション(Cフォーム)';
  if (meta.family === 'D') return meta.b === 0 ? 'ローコード' : 'ハイポジション(Dフォーム)';
  if (meta.family === 'G') return meta.b === 0 ? 'ローコード' : 'ハイポジション(Gフォーム)';
  if (frets.some(f => f === 0) || (meta.base === 1 && !meta.heavy)) return 'ローコード';
  if (meta.heavy && frets[0] > 0) return 'バレー(6弦ルート)';
  return 'ハイポジション';
}

function makeVoicing(frets, meta) {
  const info = barreInfo(frets, !!meta.fromOpen);
  const base = baseOf(frets);
  const full = { ...meta, ...info, base };
  return {
    frets: frets.slice(),
    barre: info.barre,
    base,
    name: nameOf(frets, full),
    score: scoreOf(frets, full),
    fromOpen: !!meta.fromOpen,
    family: meta.family,
    octave: !!meta.octave,
    reduced: !!meta.reduced,
  };
}

function placements(shape, root) {
  const [as, ar] = shape.anchor;
  let b0 = (root - OPEN_PC[as] - ar) % 12;
  if (b0 < 0) b0 += 12;
  const relMax = Math.max(0, ...shape.rel.filter(x => x >= 0));
  const offsets = [0, 12];
  if (shape.shifts) for (const sh of shape.shifts) offsets.push(sh);
  const out = [];
  for (const off of offsets) {
    const b = b0 + off;
    if (b + relMax > 15) continue;
    out.push({
      frets: shape.rel.map(f => (f < 0 ? -1 : f + b)),
      b,
      family: shape.family,
      octave: off >= 12,
    });
  }
  return out;
}

const REDUCE_MUTES = [[0], [5], [0, 5], [0, 1], [0, 1, 5]];
function reductions(frets) {
  const out = [];
  for (const ms of REDUCE_MUTES) {
    if (ms.every(s => frets[s] < 0)) continue;
    const g = frets.slice();
    for (const s of ms) g[s] = -1;
    out.push(g);
  }
  return out;
}

function addGrip(out, frets, spec, meta) {
  if (!fretOk(frets, spec)) return;
  // Three open strings and no finger is a fragment, not a grip we teach,
  // unless it is one of the recorded open chords.
  if (!meta.fromOpen && frets.every(f => f <= 0)) return;
  out.push(makeVoicing(frets, meta));
}

function gripMeta(c, slash, extra) {
  return {
    root: c.root, slash, fromOpen: false, family: 'shell', b: 0,
    reduced: false, octave: false, ...extra,
  };
}

function plainPool(c) {
  const spec = specOf(c);
  if (!spec) return [];
  const out = [];
  const recorded = sharpName(c);
  if (c.bass === null && OPEN[recorded]) {
    addGrip(out, OPEN[recorded], spec, gripMeta(c, false, { fromOpen: true, family: 'open' }));
  }
  for (const shape of templatesFor(c.qual)) {
    for (const p of placements(shape, c.root)) {
      addGrip(out, p.frets, spec, gripMeta(c, false, { family: p.family, b: p.b, octave: p.octave }));
      if (p.family === 'shell') continue;
      for (const g of reductions(p.frets)) {
        addGrip(out, g, spec, gripMeta(c, false, { family: 'shell', b: p.b, octave: p.octave, reduced: true }));
      }
    }
  }
  if (!out.length) {
    for (const g of searchGrips(spec)) {
      addGrip(out, g, spec, gripMeta(c, false, { reduced: true, searched: true }));
    }
  }
  return out;
}

// Put `bass` on string t and mute everything lower. The upper strings stay
// so the chord tones are still there.
function withBass(frets, c, spec, out) {
  for (let t = 0; t <= 3; t++) {
    const muted = frets.slice();
    for (let s = 0; s < t; s++) muted[s] = -1;
    for (let f = 0; f <= 15; f++) {
      if ((OPEN_PC[t] + f) % 12 !== c.bass) continue;
      const g = muted.slice();
      g[t] = f;
      addGrip(out, g, spec, gripMeta(c, true, { b: f, octave: f >= 12, reduced: true }));
    }
  }
}

function slashPool(c) {
  const spec = specOf(c);
  if (!spec) return [];
  const out = [];
  const recorded = sharpName(c);
  if (OPEN[recorded]) {
    addGrip(out, OPEN[recorded], spec, gripMeta(c, true, { fromOpen: true, family: 'open' }));
  }
  const upper = plainPool({ root: c.root, qual: c.qual, bass: null });
  for (const v of upper) {
    addGrip(out, v.frets, spec, gripMeta(c, true, {
      family: v.family || 'shell', b: v.base > 1 ? v.base : 0, octave: !!v.octave, reduced: !!v.reduced,
    }));
    withBass(v.frets, c, spec, out);
  }
  if (!out.length) {
    for (const g of searchGrips(spec)) {
      addGrip(out, g, spec, gripMeta(c, true, { reduced: true, searched: true }));
    }
  }
  return out;
}

function searchGrips(spec) {
  const found = [];
  const frets = [-1, -1, -1, -1, -1, -1];
  const windows = [0];
  for (let w = 1; w <= 12; w++) windows.push(w);
  function opts(s, w) {
    const o = [-1];
    const lo = w === 0 ? 0 : w;
    const hi = w === 0 ? 4 : Math.min(15, w + 3);
    for (let f = lo; f <= hi; f++) {
      if (spec.tones.has((OPEN_PC[s] + f) % 12)) o.push(f);
    }
    return o;
  }
  function rec(s, w) {
    if (found.length >= 20) return;
    if (s === 6) {
      if (w > 0 && frets.every(f => f !== w)) return;
      if (fretOk(frets, spec)) found.push(frets.slice());
      return;
    }
    for (const f of opts(s, w)) {
      if (spec.bass !== null && s === 0 && f >= 0 && (OPEN_PC[0] + f) % 12 !== spec.bass) continue;
      frets[s] = f;
      rec(s + 1, w);
    }
    frets[s] = -1;
  }
  for (const w of windows) {
    if (found.length >= 20) break;
    rec(0, w);
  }
  return found;
}

function catOf(name) {
  if (name.startsWith('ローコード')) return 'open';
  if (name.startsWith('簡単')) return 'easy';
  if (name.startsWith('省略')) return 'shell';
  if (name.indexOf('バレー') >= 0 && name.indexOf('6弦') >= 0) return 'E';
  if (name.indexOf('バレー') >= 0 && name.indexOf('5弦') >= 0) return 'A';
  if (name.indexOf('6弦') >= 0) return 'highE';
  if (name.indexOf('5弦') >= 0) return 'highA';
  if (name.indexOf('Cフォーム') >= 0) return 'C';
  if (name.indexOf('Dフォーム') >= 0) return 'D';
  if (name.indexOf('Gフォーム') >= 0) return 'G';
  return 'high';
}

const CAT_ORDER = ['open', 'easy', 'E', 'A', 'D', 'C', 'G', 'shell', 'high', 'highE', 'highA'];

// True when every note in `thin` matches `full` and at least one of full's notes is muted.
function isThinner(thin, full) {
  let extra = false;
  for (let i = 0; i < 6; i++) {
    if (thin[i] === full[i]) continue;
    if (thin[i] < 0 && full[i] >= 0) { extra = true; continue; }
    return false;
  }
  return extra;
}

// A grip that only mutes strings of another grip is worth keeping when it is
// clearly easier (small F versus the full barre). Near-duplicates are dropped.
function pruneSubsets(list) {
  const raw = v => v.score + (v.fromOpen ? 14 : 0);
  const drop = new Set();
  for (let i = 0; i < list.length; i++) {
    for (let j = 0; j < list.length; j++) {
      if (i === j || drop.has(i)) continue;
      if (!isThinner(list[i].frets, list[j].frets)) continue;
      if (raw(list[i]) > raw(list[j]) - 5) drop.add(i);
    }
  }
  const kept = list.filter((_, i) => !drop.has(i));
  return kept.length >= 2 ? kept : list;
}

function pickVoicings(list) {
  const best = new Map();
  for (const v of list) {
    const k = v.frets.join(',');
    const prev = best.get(k);
    if (!prev || v.score < prev.score) best.set(k, v);
  }
  const byCat = new Map();
  const rest = [];
  for (const v of best.values()) {
    const cat = catOf(v.name);
    const prev = byCat.get(cat);
    if (!prev || v.score < prev.score) byCat.set(cat, v);
    rest.push(v);
  }
  const out = [];
  const usedF = new Set();
  for (const cat of CAT_ORDER) {
    const v = byCat.get(cat);
    if (!v) continue;
    out.push(v);
    usedF.add(v.frets.join(','));
    if (out.length >= 5) break;
  }
  if (out.length < 2) {
    rest.sort((a, b) => a.score - b.score || a.base - b.base);
    for (const v of rest) {
      const k = v.frets.join(',');
      if (usedF.has(k)) continue;
      out.push(v);
      usedF.add(k);
      if (out.length >= 2) break;
    }
  }
  const pruned = pruneSubsets(out);
  pruned.sort((a, b) => a.score - b.score || a.base - b.base);
  const used = new Map();
  return pruned.map(v => {
    let name = v.name;
    const n = used.get(name) || 0;
    used.set(name, n + 1);
    if (n > 0) name = name + (n + 1);
    return { frets: v.frets, barre: v.barre, base: v.base, name };
  });
}

const voicingCache = new Map();

// Easiest first. Each item: { frets, barre, base, name }.
// frets are string 6→1, -1 muted. barre is the index-finger fret or null.
// base is 1 at the nut, otherwise the fret number printed beside the diagram.
export function voicings(label) {
  const c = canonical(label);
  if (!c) return [];
  const key = c.root + ':' + c.qual + ':' + (c.bass === null ? '-' : c.bass);
  const hit = voicingCache.get(key);
  if (hit) return hit;
  const pool = c.bass !== null && c.bass !== c.root ? slashPool(c) : plainPool(c);
  const list = pickVoicings(pool);
  voicingCache.set(key, list);
  return list;
}

// ---------- diagrams ----------
// SVG strings repeat across a sheet. The key includes the grip when the
// caller picked one; the no-choice diagram is the easiest voicing.
const diagramCache = new Map();

function resolveDiagram(label, opts) {
  const given = opts && opts.voicing;
  if (given && given.frets && given.frets.length === 6) return given;
  const list = voicings(label);
  if (list.length) return list[0];
  return fingering(label);
}

// opts.compact: fretboard only (no title). The sheet already prints the chord name.
// opts.voicing: a grip from voicings(). The fret number is shown when the
// shape does not sit at the nut.
export function diagramSVG(label, opts) {
  const compact = !!(opts && opts.compact);
  const v = resolveDiagram(label, opts);
  const vKey = v && v.frets ? v.frets.join(',') : '';
  const key = (compact ? '1:' : '0:') + label + ':' + vKey;
  const hit = diagramCache.get(key);
  if (hit !== undefined) return hit;
  const svg = buildDiagramSVG(label, compact, v);
  diagramCache.set(key, svg);
  return svg;
}

function buildDiagramSVG(label, compact, f) {
  const W = compact ? 86 : 92, H = compact ? 104 : 122, x0 = 18, y0 = compact ? 18 : 36, dx = compact ? 11 : 12, dy = 15, nf = 5;
  let s = `<svg viewBox="0 0 ${W} ${H}"`;
  if (!compact) s += ` width="${W}" height="${H}"`;
  s += ` xmlns="http://www.w3.org/2000/svg" class="${compact ? 'diag diag-inline' : 'diag'}"`;
  s += compact ? ` aria-hidden="true">` : ` role="img" aria-label="${escapeXml(label)}">`;
  if (!compact) s += `<text x="${W / 2}" y="14" text-anchor="middle" class="dname">${escapeXml(label)}</text>`;
  if (!f) return s + `<text x="${W / 2}" y="${compact ? 54 : 60}" text-anchor="middle" font-size="10">?</text></svg>`;
  const base = f.base > 1 ? f.base : 1;
  if (base > 1) s += `<text x="${x0 - 4}" y="${y0 + dy * 0.7}" text-anchor="end" font-size="9" class="fnum">${base}</text>`;
  else s += `<rect x="${x0}" y="${y0 - 3}" width="${dx * 5}" height="3" class="nut"/>`;
  for (let i = 0; i < 6; i++) s += `<line x1="${x0 + i * dx}" y1="${y0}" x2="${x0 + i * dx}" y2="${y0 + nf * dy}" class="str"/>`;
  for (let j = 0; j <= nf; j++) s += `<line x1="${x0}" y1="${y0 + j * dy}" x2="${x0 + 5 * dx}" y2="${y0 + j * dy}" class="fret"/>`;
  if (f.barre) {
    const j = f.barre - base;
    const strs = f.frets.map((v, i) => v === f.barre ? i : -1).filter(i => i >= 0);
    if (strs.length >= 2 && j >= 0 && j < nf) {
      const a = Math.min(...strs), b = Math.max(...strs);
      s += `<rect x="${x0 + a * dx - 4}" y="${y0 + j * dy + dy / 2 - 4}" width="${(b - a) * dx + 8}" height="8" rx="4" class="dot"/>`;
    }
  }
  f.frets.forEach((v, i) => {
    const x = x0 + i * dx;
    if (v < 0) s += `<text x="${x}" y="${y0 - 7}" text-anchor="middle" font-size="9" class="mark">×</text>`;
    else if (v === 0) s += `<circle cx="${x}" cy="${y0 - 10}" r="3" class="open"/>`;
    else if (!(f.barre && v === f.barre)) {
      const j = v - base;
      if (j >= 0 && j < nf) s += `<circle cx="${x}" cy="${y0 + j * dy + dy / 2}" r="4.5" class="dot"/>`;
    }
  });
  return s + '</svg>';
}
function escapeXml(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
