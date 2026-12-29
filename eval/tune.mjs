#!/usr/bin/env node
// Player-wise cross-validation of chord parameters on GuitarSet comp.
// Front-end features are cached so decode search is cheap.

import { existsSync, mkdirSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractChordFeatures, decodeChords, DEFAULT_ENGINE_PARAMS } from '../js/engine.js';
import { loadMono22050 } from './wav.mjs';
import { loadJams, parseStem } from './jams.mjs';
import { scoreChords, mean, pct } from './metrics.mjs';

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

function loadComp(dataRoot) {
  const jams = walk(dataRoot, n => n.endsWith('.jams') && n.includes('_comp'));
  const wavs = walk(dataRoot, n => n.endsWith('.wav'));
  const wavBy = new Map(wavs.map(w => [basename(w).replace(/_mic\.wav$/i, '').replace(/\.wav$/i, ''), w]));
  const items = [];
  for (const j of jams) {
    const stem = basename(j, '.jams');
    const wav = wavBy.get(stem) || wavBy.get(stem + '_mic');
    if (!wav) continue;
    const audio = loadMono22050(wav);
    items.push({ stem, wav, jam: loadJams(j), ...parseStem(stem), ...audio });
  }
  return items;
}

function frontKey(params) {
  return JSON.stringify({
    noisyFlat: params.noisyFlat,
    chromaHi: params.chromaHi,
    chromaFade: params.chromaFade,
  });
}

function ensureFeat(item, params, cache) {
  const k = item.stem + '|' + frontKey(params);
  if (!cache.has(k)) cache.set(k, extractChordFeatures(item.x, item.sr, { params }));
  return cache.get(k);
}

function scoreSet(items, params, cache) {
  const rows = [];
  for (const it of items) {
    const feat = ensureFeat(it, params, cache);
    const r = decodeChords(feat, { params });
    rows.push(scoreChords(it.jam.instructed, r.bounds, r.labels, it.duration));
  }
  return {
    n: rows.length,
    root: mean(rows.map(r => r.root)),
    majmin: mean(rows.map(r => r.majmin)),
    full: mean(rows.map(r => r.full)),
  };
}

function candidates() {
  const base = { ...DEFAULT_ENGINE_PARAMS, harmWeights: DEFAULT_ENGINE_PARAMS.harmWeights.slice() };
  const out = [base];
  const push = (p) => out.push({ ...base, ...p, harmWeights: (p.harmWeights || base.harmWeights).slice() });
  for (const v of [3, 4, 5.5, 7]) push({ switchCost: v });
  for (const v of [0.02, 0.03, 0.05, 0.07]) push({ diatonicBias: v });
  for (const v of [0, 0.02, 0.04, 0.06, 0.08]) push({ triadBonus: v });
  for (const v of [0, 0.03, 0.06, 0.09]) push({ colorPenalty: v });
  for (const v of [0, -0.02, 0.02]) push({ seventhBonus: v });
  for (const v of [0.7, 1, 1.3]) push({ priorScale: v });
  for (const v of [0.4, 0.45, 0.52]) push({ nScore: v });
  for (const v of [0.08, 0.12, 0.18]) push({ bassBoost: v });
  push({ triadBonus: 0.04, colorPenalty: 0.05, switchCost: 5.5 });
  push({ triadBonus: 0.05, colorPenalty: 0.07, seventhBonus: -0.015, diatonicBias: 0.05 });
  push({ triadBonus: 0.03, colorPenalty: 0.04, priorScale: 1.2, switchCost: 5 });
  push({ triadBonus: 0.06, colorPenalty: 0.08, seventhBonus: -0.02, switchCost: 6 });
  push({ harmWeights: [1, 0.45, 0.3, 0.18, 0.1, 0.06], triadBonus: 0.03 });
  push({ harmWeights: [1, 0.7, 0.5, 0.35, 0.22, 0.16] });
  push({ noisyFlat: 0.28, chromaHi: 2100, chromaFade: 1100 });
  push({ noisyFlat: 0.38, chromaHi: 2500, chromaFade: 1400 });
  push({ slashToneRatio: 1.35, slashToneShare: 0.36 });
  push({ extPenalty: 0.06, extMin: 0.36 });
  push({ extPenalty: 0.10, extMin: 0.42 });
  push({ extPenalty: 0.14, extMin: 0.48 });
  push({ extPenalty: 0.14, extMin: 0.42, triadBonus: 0.03, colorPenalty: 0.04 });
  push({ extPenalty: 0.12, seventhBonus: -0.02, triadBonus: 0.04 });
  const seen = new Set();
  return out.filter(p => {
    const k = JSON.stringify(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function keyOf(sc) { return sc.full * 0.5 + sc.majmin * 0.3 + sc.root * 0.2; }

async function main() {
  const dataRoot = process.argv.includes('--data') ? process.argv[process.argv.indexOf('--data') + 1] : '/tmp/guitarset';
  const outDir = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : join(ROOT, 'eval', 'out');
  mkdirSync(outDir, { recursive: true });
  console.log('loading comp excerpts…');
  const items = loadComp(dataRoot);
  console.log('comp excerpts', items.length);
  const players = [...new Set(items.map(i => i.player))].sort();
  const cands = candidates();
  console.log('candidates', cands.length, 'players', players.join(','));
  const cache = new Map();

  // Precompute default front-end for every excerpt.
  for (let i = 0; i < items.length; i++) {
    ensureFeat(items[i], DEFAULT_ENGINE_PARAMS, cache);
    if ((i + 1) % 20 === 0) console.log('  features', i + 1, '/', items.length);
  }

  const folds = [];
  for (const held of players) {
    const train = items.filter(i => i.player !== held);
    const test = items.filter(i => i.player === held);
    let best = null;
    for (let ci = 0; ci < cands.length; ci++) {
      const params = cands[ci];
      const tr = scoreSet(train, params, cache);
      const key = keyOf(tr);
      if (!best || key > best.key) best = { key, params, train: tr };
      if (ci % 8 === 0) console.log(`  fold ${held} cand ${ci + 1}/${cands.length} train full ${pct(tr.full)}`);
    }
    const te = scoreSet(test, best.params, cache);
    const baseline = scoreSet(test, DEFAULT_ENGINE_PARAMS, cache);
    console.log(`held-out ${held}: tuned full ${pct(te.full)} vs base ${pct(baseline.full)}`);
    folds.push({ held, bestParams: best.params, train: best.train, test: te, baseline });
  }

  // Ship the params with the best mean TRAIN score across folds (never chosen
  // by looking at the held-out player of that fold). Average the per-fold
  // winners is unstable, so re-score every candidate on the full set of
  // leave-one-player-out train means.
  let shipped = DEFAULT_ENGINE_PARAMS;
  let bestMean = -1;
  for (const params of cands) {
    const means = [];
    for (const held of players) {
      const train = items.filter(i => i.player !== held);
      means.push(keyOf(scoreSet(train, params, cache)));
    }
    const m = mean(means);
    if (m > bestMean) { bestMean = m; shipped = params; }
  }

  const heldRows = [];
  for (const held of players) {
    const test = items.filter(i => i.player === held);
    heldRows.push({
      held,
      tuned: scoreSet(test, shipped, cache),
      baseline: scoreSet(test, DEFAULT_ENGINE_PARAMS, cache),
    });
  }
  const summary = {
    players,
    folds: folds.map(f => ({ held: f.held, train: f.train, test: f.test, baseline: f.baseline, bestParams: f.bestParams })),
    shipped,
    heldOut: {
      baseline: {
        root: mean(heldRows.map(r => r.baseline.root)),
        majmin: mean(heldRows.map(r => r.baseline.majmin)),
        full: mean(heldRows.map(r => r.baseline.full)),
      },
      tuned: {
        root: mean(heldRows.map(r => r.tuned.root)),
        majmin: mean(heldRows.map(r => r.tuned.majmin)),
        full: mean(heldRows.map(r => r.tuned.full)),
      },
      perPlayer: heldRows,
    },
  };
  writeFileSync(join(outDir, 'tune.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(ROOT, 'eval', 'tuned-params.json'), JSON.stringify(shipped, null, 2));
  console.log(JSON.stringify(summary.heldOut, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
