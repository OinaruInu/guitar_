#!/usr/bin/env node
// Tune Basic Pitch thresholds and TAB shape costs on GuitarSet train players.

import { existsSync, mkdirSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../js/engine.js';
import { transcribeTabFromNotes, TAB_COST } from '../js/tab.js';
import { detectNotesBasicPitch } from '../js/basicPitchTab.js';
import { loadMono22050 } from './wav.mjs';
import { loadJams, parseStem } from './jams.mjs';
import { scoreNotes, notesFromSlots, mean, pct } from './metrics.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, pred, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, pred, acc);
    else if (pred(name)) acc.push(p);
  }
  return acc;
}

function index(dataRoot, players) {
  const jams = walk(dataRoot, n => n.endsWith('.jams'));
  const wavs = walk(dataRoot, n => n.endsWith('.wav'));
  const wavBy = new Map(wavs.map(w => [basename(w).replace(/_mic\.wav$/i, '').replace(/\.wav$/i, ''), w]));
  const items = [];
  for (const j of jams) {
    const stem = basename(j, '.jams');
    const meta = parseStem(stem);
    if (players && !players.has(meta.player)) continue;
    const wav = wavBy.get(stem) || wavBy.get(stem + '_mic');
    if (!wav) continue;
    items.push({ stem, wav, jam: loadJams(j), ...meta });
  }
  return items;
}

async function main() {
  const dataRoot = process.argv.includes('--data') ? process.argv[process.argv.indexOf('--data') + 1] : '/tmp/guitarset';
  const outDir = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(ROOT, 'eval', 'out');
  mkdirSync(outDir, { recursive: true });
  // Tune on players 00-04, leave 05 as a held-out check.
  const trainPlayers = new Set(['00', '01', '02', '03', '04']);
  const items = index(dataRoot, trainPlayers);
  const limit = process.argv.includes('--limit') ? Number(process.argv[process.argv.indexOf('--limit') + 1]) : 0;
  const use = limit ? items.slice(0, limit) : items;
  console.log('tuning TAB on', use.length, 'excerpts');

  const cache = [];
  for (let i = 0; i < use.length; i++) {
    const it = use[i];
    const { x, sr } = loadMono22050(it.wav);
    const a = analyze(x, sr);
    const notes = await detectNotesBasicPitch(x, sr);
    cache.push({ it, a, notes });
    if ((i + 1) % 10 === 0) console.log('  bp', i + 1, '/', use.length);
  }

  const grids = [];
  for (const span of [0.12, 0.18, 0.28]) {
    for (const stretch of [0.4, 0.55, 0.8]) {
      for (const hand of [0.45, 0.62, 0.85]) {
        grids.push({ span, stretch, handMove: hand });
      }
    }
  }

  let best = null;
  for (const g of grids) {
    TAB_COST.span = g.span;
    TAB_COST.stretch = g.stretch;
    TAB_COST.handMove = g.handMove;
    const scores = [];
    for (const row of cache) {
      const tab = transcribeTabFromNotes(row.notes, { bounds: row.a.bounds, bpm: row.a.bpm });
      const est = notesFromSlots(tab.slots, row.a.bounds, tab.division);
      scores.push(scoreNotes(row.it.jam.notes, est));
    }
    const tabF = mean(scores.map(s => s.tabExact.f));
    const pitchF = mean(scores.map(s => s.onsetPitch.f));
    const matched = mean(scores.map(s => s.tabExactOnMatched));
    console.log(`span ${g.span} stretch ${g.stretch} hand ${g.handMove}  tabF ${pct(tabF)} pitchF ${pct(pitchF)} matched ${pct(matched)}`);
    const key = tabF * 0.6 + matched * 0.4;
    if (!best || key > best.key) best = { key, g, tabF, pitchF, matched };
  }
  writeFileSync(join(outDir, 'tune-tab.json'), JSON.stringify(best, null, 2));
  console.log('best', best);
}

main().catch(e => { console.error(e); process.exit(1); });
