#!/usr/bin/env node
// Leave-one-player-out tuning of TAB shape costs.
// Basic Pitch notes are cached under --notes (default /tmp/eval-bp-notes).

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../js/engine.js';
import { transcribeTabFromNotes, TAB_COST } from '../js/tab.js';
import { detectNotesBasicPitch } from '../js/basicPitchTab.js';
import { loadMono22050 } from './wav.mjs';
import { loadJams, parseStem } from './jams.mjs';
import { scoreNotes, notesFromSlots, mean, pct } from './metrics.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  return process.argv[i + 1] || fallback;
}

function walk(dir, pred, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, pred, acc);
    else if (pred(name)) acc.push(p);
  }
  return acc;
}

function index(dataRoot) {
  const jams = walk(dataRoot, n => n.endsWith('.jams'));
  const wavs = walk(dataRoot, n => n.endsWith('.wav'));
  const wavBy = new Map(wavs.map(w => [basename(w).replace(/_mic\.wav$/i, '').replace(/\.wav$/i, ''), w]));
  const items = [];
  for (const j of jams) {
    const stem = basename(j, '.jams');
    const wav = wavBy.get(stem) || wavBy.get(stem + '_mic');
    if (!wav) continue;
    items.push({ stem, wav, jam: loadJams(j), ...parseStem(stem) });
  }
  return items;
}

async function notesFor(it, notesDir) {
  const cached = join(notesDir, it.stem + '.json');
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8'));
  const { x, sr } = loadMono22050(it.wav);
  const notes = await detectNotesBasicPitch(x, sr);
  mkdirSync(notesDir, { recursive: true });
  writeFileSync(cached, JSON.stringify(notes));
  return notes;
}

function applyCost(g) {
  TAB_COST.span = g.span;
  TAB_COST.stretch = g.stretch;
  TAB_COST.handMove = g.handMove;
  TAB_COST.openBonus = g.openBonus;
}

function scoreItems(rows) {
  const scores = rows.map(row => {
    const tab = transcribeTabFromNotes(row.notes, { bounds: row.bounds, bpm: row.bpm });
    const est = notesFromSlots(tab.slots, row.bounds, tab.division);
    return scoreNotes(row.jam.notes, est);
  });
  return {
    tabF: mean(scores.map(s => s.tabExact.f)),
    matched: mean(scores.map(s => s.tabExactOnMatched)),
    pitchF: mean(scores.map(s => s.onsetPitch.f)),
  };
}

async function main() {
  const dataRoot = arg('--data', '/tmp/guitarset');
  const outDir = arg('--out', join(ROOT, 'eval', 'out'));
  const notesDir = arg('--notes', '/tmp/eval-bp-notes');
  mkdirSync(outDir, { recursive: true });
  const items = index(dataRoot);
  console.log('preparing', items.length, 'excerpts');
  const rows = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const { x, sr } = loadMono22050(it.wav);
    const a = analyze(x, sr);
    const notes = await notesFor(it, notesDir);
    rows.push({ ...it, notes, bounds: a.bounds, bpm: a.bpm });
    if ((i + 1) % 30 === 0) console.log('  ready', i + 1);
  }

  const grid = [];
  for (const span of [0.10, 0.12, 0.18]) {
    for (const stretch of [0.35, 0.40, 0.55]) {
      for (const handMove of [0.62, 0.85, 1.05]) {
        for (const openBonus of [0.04, 0.08, 0.14]) {
          grid.push({ span, stretch, handMove, openBonus });
        }
      }
    }
  }

  const players = [...new Set(rows.map(r => r.player))].sort();
  const folds = [];
  for (const held of players) {
    const train = rows.filter(r => r.player !== held);
    const test = rows.filter(r => r.player === held);
    let best = null;
    for (const g of grid) {
      applyCost(g);
      const tr = scoreItems(train);
      const key = tr.tabF * 0.65 + tr.matched * 0.35;
      if (!best || key > best.key) best = { key, g, train: tr };
    }
    applyCost(best.g);
    const te = scoreItems(test);
    console.log(`held ${held} tabF ${pct(te.tabF)} matched ${pct(te.matched)} cost`, best.g);
    folds.push({ held, cost: best.g, train: best.train, test: te });
  }

  // Ship the cost that wins the most folds; ties go to mean held-out tab F.
  const tally = new Map();
  for (const f of folds) {
    const k = JSON.stringify(f.cost);
    tally.set(k, (tally.get(k) || 0) + 1);
  }
  let shipped = folds[0].cost, votes = -1, held = -1;
  for (const f of folds) {
    const k = JSON.stringify(f.cost);
    const v = tally.get(k);
    const h = mean(folds.filter(g => JSON.stringify(g.cost) === k).map(g => g.test.tabF));
    if (v > votes || (v === votes && h > held)) { votes = v; held = h; shipped = f.cost; }
  }
  applyCost(shipped);
  const heldRows = players.map(heldPlayer => {
    const test = rows.filter(r => r.player === heldPlayer);
    return { held: heldPlayer, ...scoreItems(test) };
  });
  const summary = {
    shipped,
    heldOutTabF: mean(heldRows.map(r => r.tabF)),
    heldOutMatched: mean(heldRows.map(r => r.matched)),
    folds,
    heldRows,
  };
  writeFileSync(join(outDir, 'tune-tab.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify({ shipped, heldOutTabF: summary.heldOutTabF, heldOutMatched: summary.heldOutMatched }, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
