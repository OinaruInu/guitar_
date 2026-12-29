#!/usr/bin/env node
// Run the browser analysis path on GuitarSet and write metrics.
// Usage:
//   node eval/run.mjs [--data DIR] [--out DIR] [--limit N] [--players 00,01]
//                     [--mode chords|tab|all] [--tab yin|basicpitch]
//                     [--comp-only] [--params path.json]

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, segments } from '../js/engine.js';
import { transcribeTab } from '../js/tab.js';
import { loadMono22050 } from './wav.mjs';
import { loadJams, parseStem } from './jams.mjs';
import {
  scoreChords, scoreSegmentation, scoreBeats, scoreNotes, notesFromSlots, mean, pct,
} from './metrics.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback = null) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  const v = process.argv[i + 1];
  if (!v || v.startsWith('--')) return true;
  return v;
}

function walk(dir, pred, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, pred, acc);
    else if (pred(name, p)) acc.push(p);
  }
  return acc;
}

function findDataRoot(hint) {
  const candidates = [
    hint,
    join(ROOT, 'eval', 'data', 'guitarset'),
    '/tmp/guitarset',
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  throw new Error('GuitarSet not found. Run node eval/download.mjs or pass --data');
}

function indexDataset(root) {
  const jams = walk(root, (n) => n.endsWith('.jams'));
  const wavs = walk(root, (n) => n.endsWith('.wav') && (n.includes('_mic') || n.includes('mic')));
  const wavByStem = new Map();
  for (const w of wavs) {
    const b = basename(w).replace(/_mic\.wav$/i, '').replace(/\.wav$/i, '');
    wavByStem.set(b, w);
  }
  // also accept wavs that share the jams stem exactly
  const allWav = walk(root, (n) => n.endsWith('.wav'));
  for (const w of allWav) {
    const b = basename(w, '.wav');
    if (!wavByStem.has(b)) wavByStem.set(b, w);
  }
  const items = [];
  for (const j of jams) {
    const stem = basename(j, '.jams');
    const wav = wavByStem.get(stem) || wavByStem.get(stem + '_mic');
    if (!wav) continue;
    items.push({ stem, jams: j, wav, ...parseStem(stem) });
  }
  items.sort((a, b) => a.stem.localeCompare(b.stem));
  return items;
}

function beatsFromBounds(bounds) {
  // analyze() bounds are [0?, beats..., duration]. Drop the trailing duration
  // and a leading 0 that is not a beat.
  if (!bounds || bounds.length < 2) return [];
  const inner = bounds.slice(0, -1);
  if (inner.length && inner[0] < 0.04) return inner.slice(1);
  return inner;
}

async function maybeBasicPitch() {
  const mod = await import('../js/basicPitchTab.js');
  return mod;
}

async function transcribe(x, sr, analysis, tabMode) {
  const opts = {
    bounds: analysis.bounds,
    bpm: analysis.bpm,
    transpose: 0,
    capo: 0,
    debug: true,
  };
  if (tabMode === 'basicpitch') {
    const bp = await maybeBasicPitch();
    try {
      return await bp.transcribeTabBasicPitch(x, sr, opts);
    } catch (e) {
      console.warn('basic pitch failed, falling back to YIN:', e.message || e);
      return transcribeTab(x, sr, opts);
    }
  }
  return transcribeTab(x, sr, opts);
}

function emptyChordAgg() {
  return {
    n: 0, root: 0, majmin: 0, full: 0, underSeg: 0, overSeg: 0,
    conf: { majminSwap: 0, wrongRoot: 0, slash: 0, extension: 0, nVsChord: 0, other: 0, ok: 0 },
    beatF: 0, tempoOk: 0, beatN: 0,
  };
}

function addChord(agg, sc, seg, beat) {
  agg.n++;
  agg.root += sc.root;
  agg.majmin += sc.majmin;
  agg.full += sc.full;
  agg.underSeg += seg.underSeg;
  agg.overSeg += seg.overSeg;
  for (const k of Object.keys(agg.conf)) agg.conf[k] += sc.conf[k];
  if (beat) {
    agg.beatN++;
    agg.beatF += beat.f;
    agg.tempoOk += beat.tempoOk ? 1 : 0;
  }
}

function finishChord(agg) {
  const n = agg.n || 1;
  const frames = Object.values(agg.conf).reduce((a, b) => a + b, 0) || 1;
  const confPct = {};
  for (const [k, v] of Object.entries(agg.conf)) confPct[k] = v / frames;
  return {
    excerpts: agg.n,
    root: agg.root / n,
    majmin: agg.majmin / n,
    full: agg.full / n,
    underSeg: agg.underSeg / n,
    overSeg: agg.overSeg / n,
    beatF: agg.beatN ? agg.beatF / agg.beatN : 0,
    tempoOctaveAcc: agg.beatN ? agg.tempoOk / agg.beatN : 0,
    conf: confPct,
  };
}

function emptyNoteAgg() {
  return {
    n: 0,
    onsetF: 0, onsetP: 0, onsetR: 0,
    pitchF: 0, pitchP: 0, pitchR: 0,
    tabF: 0, tabP: 0, tabR: 0, tabOnMatched: 0,
  };
}
function addNote(agg, sc) {
  agg.n++;
  agg.onsetF += sc.onset.f; agg.onsetP += sc.onset.precision; agg.onsetR += sc.onset.recall;
  agg.pitchF += sc.onsetPitch.f; agg.pitchP += sc.onsetPitch.precision; agg.pitchR += sc.onsetPitch.recall;
  agg.tabF += sc.tabExact.f; agg.tabP += sc.tabExact.precision; agg.tabR += sc.tabExact.recall;
  agg.tabOnMatched += sc.tabExactOnMatched;
}
function finishNote(agg) {
  const n = agg.n || 1;
  return {
    excerpts: agg.n,
    onsetF: agg.onsetF / n, onsetP: agg.onsetP / n, onsetR: agg.onsetR / n,
    pitchF: agg.pitchF / n, pitchP: agg.pitchP / n, pitchR: agg.pitchR / n,
    tabF: agg.tabF / n, tabP: agg.tabP / n, tabR: agg.tabR / n,
    tabOnMatched: agg.tabOnMatched / n,
  };
}

async function main() {
  const dataRoot = findDataRoot(arg('--data'));
  const outDir = arg('--out', join(ROOT, 'eval', 'out'));
  const limit = Number(arg('--limit', '0')) || 0;
  const players = arg('--players');
  const mode = arg('--mode', 'all');
  const tabMode = arg('--tab', 'yin');
  const compOnly = !!arg('--comp-only', false);
  const paramsPath = arg('--params');
  const params = paramsPath ? JSON.parse(readFileSync(paramsPath, 'utf8')) : undefined;
  mkdirSync(outDir, { recursive: true });

  let items = indexDataset(dataRoot);
  if (!items.length) throw new Error('no jams+wav pairs under ' + dataRoot);
  if (players && players !== true) {
    const set = new Set(String(players).split(','));
    items = items.filter(it => set.has(it.player));
  }
  if (compOnly) items = items.filter(it => it.mode === 'comp');
  if (limit) items = items.slice(0, limit);
  console.log(`evaluating ${items.length} excerpts from ${dataRoot}  mode=${mode} tab=${tabMode}`);

  const per = [];
  const chordComp = emptyChordAgg();
  const chordAll = emptyChordAgg();
  const notesComp = emptyNoteAgg();
  const notesSolo = emptyNoteAgg();
  const notesAll = emptyNoteAgg();
  const t0 = Date.now();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const tLoad = Date.now();
    const { x, sr, duration } = loadMono22050(it.wav);
    const jam = loadJams(it.jams);
    const tA = Date.now();
    const analysis = analyze(x, sr, params ? { params } : {});
    const analyzeMs = Date.now() - tA;
    const rec = {
      stem: it.stem, player: it.player, mode: it.mode, style: it.style,
      duration, analyzeMs, loadMs: tA - tLoad,
      bpm: analysis.bpm, key: analysis.key && analysis.key.name,
    };

    if (mode === 'all' || mode === 'chords') {
      // Instructed = lead-sheet chords the player was given (the chart a
      // 弾き語り user wants). Performed = inferred from the notes, with
      // extensions and inversions; reported separately.
      const ref = jam.instructed.length ? jam.instructed : jam.performed;
      const sc = scoreChords(ref, analysis.bounds, analysis.labels, duration);
      const perf = scoreChords(jam.performed, analysis.bounds, analysis.labels, duration);
      const seg = scoreSegmentation(ref, analysis.bounds, analysis.labels, duration);
      const beat = scoreBeats(jam.beats, beatsFromBounds(analysis.bounds));
      rec.chords = {
        instructed: { root: sc.root, majmin: sc.majmin, full: sc.full, conf: sc.conf },
        performed: { root: perf.root, majmin: perf.majmin, full: perf.full },
        seg, beat,
      };
      addChord(chordAll, sc, seg, beat);
      if (it.mode === 'comp') addChord(chordComp, sc, seg, beat);
    }

    if (mode === 'all' || mode === 'tab') {
      const tT = Date.now();
      const tab = await transcribe(x, sr, analysis, tabMode);
      rec.tabMs = Date.now() - tT;
      rec.tabEngine = tab.engine || tabMode;
      const estTab = notesFromSlots(tab.slots, analysis.bounds, tab.division);
      // Onset metrics use the detector's own times when available; TAB slots
      // are quantized to the beat grid and would otherwise miss the 50 ms window.
      const raw = (tab.notes || []).map(n => ({ t0: n.t0, t1: n.t1, midi: n.midi, string: n.string || null, fret: n.fret }));
      const scRaw = scoreNotes(jam.notes, raw.length ? raw : estTab, { onsetTol: 0.05 });
      const scTab = scoreNotes(jam.notes, estTab, { onsetTol: 0.05 });
      const sc = {
        onset: scRaw.onset,
        onsetPitch: scRaw.onsetPitch,
        tabExact: scTab.tabExact,
        tabExactOnMatched: scTab.tabExactOnMatched,
      };
      rec.notes = sc;
      rec.nRefNotes = jam.notes.length;
      rec.nEstNotes = estTab.length;
      rec.nRawNotes = raw.length;
      addNote(notesAll, sc);
      if (it.mode === 'comp') addNote(notesComp, sc);
      else addNote(notesSolo, sc);
    }

    per.push(rec);
    const tag = `${i + 1}/${items.length} ${it.stem}`;
    if (rec.chords) {
      process.stdout.write(`${tag}  root ${pct(rec.chords.instructed.root)} majmin ${pct(rec.chords.instructed.majmin)} full ${pct(rec.chords.instructed.full)}  ${analyzeMs}ms\n`);
    } else {
      process.stdout.write(`${tag}  ${analyzeMs}ms\n`);
    }
  }

  const summary = {
    dataset: 'GuitarSet v1.1.0 (Zenodo 3371780), audio_mono-mic, CC BY 4.0',
    excerpts: items.length,
    mode, tabMode,
    elapsedMs: Date.now() - t0,
    chordsComp: chordComp.n ? finishChord(chordComp) : null,
    chordsAll: chordAll.n ? finishChord(chordAll) : null,
    notesComp: notesComp.n ? finishNote(notesComp) : null,
    notesSolo: notesSolo.n ? finishNote(notesSolo) : null,
    notesAll: notesAll.n ? finishNote(notesAll) : null,
    meanAnalyzeMs: mean(per.map(p => p.analyzeMs)),
    meanTabMs: mean(per.map(p => p.tabMs || 0)),
  };

  writeFileSync(join(outDir, `metrics-${tabMode}.json`), JSON.stringify({ summary, per }, null, 2));
  writeFileSync(join(outDir, `summary-${tabMode}.json`), JSON.stringify(summary, null, 2));
  console.log('\n== summary ==');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
