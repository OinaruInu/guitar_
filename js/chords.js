// Guitar fingerings, chord diagrams (SVG), capo suggestion
import { parseChord, transposeChord, NOTE_SHARP, normalizeQual } from './engine.js';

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

// SVG strings are deterministic per label, and a sheet repeats the same chord many times.
const diagramCache = new Map();

// opts.compact: fretboard only (no title). The sheet already prints the chord name.
export function diagramSVG(label, opts) {
  const compact = !!(opts && opts.compact);
  const key = (compact ? '1:' : '0:') + label;
  const hit = diagramCache.get(key);
  if (hit !== undefined) return hit;
  const svg = buildDiagramSVG(label, compact);
  diagramCache.set(key, svg);
  return svg;
}

function buildDiagramSVG(label, compact) {
  const f = fingering(label);
  const W = compact ? 86 : 92, H = compact ? 104 : 122, x0 = 18, y0 = compact ? 18 : 36, dx = compact ? 11 : 12, dy = 15, nf = 5;
  let s = `<svg viewBox="0 0 ${W} ${H}"`;
  if (!compact) s += ` width="${W}" height="${H}"`;
  s += ` xmlns="http://www.w3.org/2000/svg" class="${compact ? 'diag diag-inline' : 'diag'}"`;
  s += compact ? ` aria-hidden="true">` : ` role="img" aria-label="${escapeXml(label)}">`;
  if (!compact) s += `<text x="${W / 2}" y="14" text-anchor="middle" class="dname">${escapeXml(label)}</text>`;
  if (!f) return s + `<text x="${W / 2}" y="${compact ? 54 : 60}" text-anchor="middle" font-size="10">?</text></svg>`;
  const played = f.frets.filter(v => v > 0);
  const maxF = played.length ? Math.max(...played) : 0;
  let base = 1;
  if (maxF > 4) base = f.barre || Math.min(...played);
  if (base > 1) s += `<text x="${x0 - 4}" y="${y0 + dy * 0.7}" text-anchor="end" font-size="9" class="fnum">${base}</text>`;
  else s += `<rect x="${x0}" y="${y0 - 3}" width="${dx * 5}" height="3" class="nut"/>`;
  for (let i = 0; i < 6; i++) s += `<line x1="${x0 + i * dx}" y1="${y0}" x2="${x0 + i * dx}" y2="${y0 + nf * dy}" class="str"/>`;
  for (let j = 0; j <= nf; j++) s += `<line x1="${x0}" y1="${y0 + j * dy}" x2="${x0 + 5 * dx}" y2="${y0 + j * dy}" class="fret"/>`;
  if (f.barre) {
    const j = f.barre - base;
    const strs = f.frets.map((v, i) => v === f.barre ? i : -1).filter(i => i >= 0);
    if (strs.length >= 2) {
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
      s += `<circle cx="${x}" cy="${y0 + j * dy + dy / 2}" r="4.5" class="dot"/>`;
    }
  });
  return s + '</svg>';
}
function escapeXml(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
