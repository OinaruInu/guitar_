// GuitarSet JAMS reader. Namespaces: chord (instructed then performed),
// beat_position, tempo, note_midi (data_source 0–5 = low E … high e).
// JAMS 0.3 stores observations as parallel arrays {time, duration, value}.

import { readFileSync } from 'node:fs';
import { parseChord, NOTE_SHARP } from '../js/engine.js';

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const OPEN = [40, 45, 50, 55, 59, 64]; // string 6 → 1

export function parseStem(stem) {
  const m = /^(\d{2})_([A-Za-z]+)(\d*)-(\d+)-([^_]+)_(comp|solo)$/.exec(stem);
  if (!m) return { player: stem.slice(0, 2), style: '', mode: stem.includes('solo') ? 'solo' : 'comp', stem };
  return { player: m[1], style: m[2], prog: m[3], tempo: Number(m[4]), key: m[5], mode: m[6], stem };
}

function acc(s) {
  if (!s) return 0;
  let n = 0;
  for (const ch of s) {
    if (ch === '#' || ch === '♯') n++;
    else if (ch === 'b' || ch === '♭') n--;
  }
  return n;
}

function parsePitch(tok) {
  const m = /^([A-G])([#b♯♭]*)$/.exec(tok);
  if (!m) return null;
  return (PC[m[1]] + acc(m[2]) + 120) % 12;
}

const DEGREE = {
  '1': 0, b2: 1, '2': 2, '#2': 3, b3: 3, '3': 4, '4': 5, '#4': 6,
  b5: 6, '5': 7, '#5': 8, b6: 8, '6': 9, bb7: 9, b7: 10, '7': 11,
};

function observations(ann) {
  const data = ann && ann.data;
  if (!data) return [];
  if (Array.isArray(data)) return data;
  const n = (data.time || []).length;
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      time: data.time[i],
      duration: (data.duration && data.duration[i]) || 0,
      value: data.value ? data.value[i] : null,
      confidence: data.confidence ? data.confidence[i] : null,
    });
  }
  return out;
}

function qualityFromHarte(q) {
  let s = String(q || 'maj').trim();
  // Drop parenthetical alterations: maj(*5), 7(b9), sus2(7)
  s = s.replace(/\(.*\)$/, '');
  s = s.replace(/^\*/, '');
  const table = [
    ['hdim7', 'm7-5'], ['minmaj7', 'm'], ['maj7', 'M7'], ['min7', 'm7'],
    ['maj6', '6'], ['min6', 'm6'], ['dim7', 'dim7'], ['sus4', 'sus4'],
    ['sus2', 'sus2'], ['aug', 'aug'], ['dim', 'dim'], ['min', 'm'],
    ['maj', ''], ['7', '7'], ['9', '7'], ['11', '7'], ['13', '7'],
    ['5', ''], ['1', ''],
  ];
  for (const [k, v] of table) {
    if (s === k || s.startsWith(k)) return v;
  }
  if (s.includes('min') || (s.startsWith('m') && s !== 'maj')) return s.includes('7') ? 'm7' : 'm';
  if (s.includes('maj7')) return 'M7';
  if (s.includes('7')) return '7';
  return '';
}

// Map a Harte / GuitarSet chord label onto this app's vocabulary.
export function mapGuitarSetChord(label) {
  if (label == null) return 'N';
  const raw = String(label).trim();
  if (!raw || raw === 'N' || raw === 'X' || raw === 'NC') return 'N';
  if (!raw.includes(':')) {
    const app = parseChord(raw);
    if (app) return formatApp(app.root, app.qual, app.bass);
  }
  const m = /^([A-G][#b♯♭]*):([^/]*)(?:\/(.+))?$/.exec(raw);
  if (!m) {
    const app = parseChord(raw);
    return app ? formatApp(app.root, app.qual, app.bass) : 'N';
  }
  const root = parsePitch(m[1]);
  if (root == null) return 'N';
  const mapped = qualityFromHarte(m[2] || 'maj');
  let bass = null;
  if (m[3]) {
    const btok = m[3].trim();
    const bp = parsePitch(btok);
    if (bp != null) bass = bp;
    else if (DEGREE[btok] != null) bass = (root + DEGREE[btok]) % 12;
  }
  // Harte /1 is root position, not a slash chord.
  if (bass === root) bass = null;
  return formatApp(root, mapped, bass);
}

function formatApp(root, qual, bass) {
  let s = NOTE_SHARP[root] + (qual || '');
  if (bass != null && bass !== root) s += '/' + NOTE_SHARP[bass];
  return s;
}

export function loadJams(path) {
  const jam = JSON.parse(readFileSync(path, 'utf8'));
  const anns = jam.annotations || [];
  const chords = anns.filter(a => a.namespace === 'chord');
  const instructed = observations(chords[0]);
  const performed = observations(chords[1] || chords[0]);
  const beatsAnn = anns.find(a => a.namespace === 'beat_position') || anns.find(a => a.namespace === 'beat');
  const tempoAnn = anns.find(a => a.namespace === 'tempo');
  const notes = [];
  for (const a of anns) {
    if (a.namespace !== 'note_midi') continue;
    const src = a.annotation_metadata && a.annotation_metadata.data_source;
    const stringIdx = src == null || src === '' ? null : Number(src); // 0 = low E … 5 = high e
    const stringNo = stringIdx == null || Number.isNaN(stringIdx) ? null : 6 - stringIdx;
    for (const ev of observations(a)) {
      const midi = Math.round(Number(ev.value));
      if (!Number.isFinite(midi)) continue;
      const fret = stringNo != null ? midi - OPEN[6 - stringNo] : null;
      notes.push({
        t0: ev.time,
        t1: ev.time + (ev.duration || 0),
        midi,
        string: stringNo,
        fret,
      });
    }
  }
  notes.sort((a, b) => a.t0 - b.t0 || a.midi - b.midi);
  const beats = observations(beatsAnn).map(ev => ev.time).filter(t => Number.isFinite(t));
  let tempo = null;
  const tempoObs = observations(tempoAnn);
  if (tempoObs[0]) tempo = Number(tempoObs[0].value);
  const toSegs = (data) => data.map(ev => ({
    start: ev.time,
    end: ev.time + (ev.duration || 0),
    label: mapGuitarSetChord(ev.value),
    raw: ev.value,
  }));
  return {
    instructed: toSegs(instructed),
    performed: toSegs(performed),
    beats,
    tempo,
    notes,
    duration: jam.file_metadata && jam.file_metadata.duration,
  };
}
