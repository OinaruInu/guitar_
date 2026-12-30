#!/usr/bin/env node
// Notes-to-chords and fusion eval on GuitarSet.
// (a) comp + ground-truth notes  (b) comp + Basic Pitch notes
// (c) solo melody harmonization, top-1 and top-3
// (d) fusion vs audio-only, leave-one-player-out
//
// Usage:
//   node eval/notesChords.mjs [--data DIR] [--out DIR] [--limit N]
//                             [--skip-bp] [--bp-cache DIR]

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze, extractChordFeatures, decodeChords, parseChord } from '../js/engine.js';
import { chordsFromNotes, fuseChordScores, extractNoteFeatures, DEFAULT_NOTE_PARAMS } from '../js/notechords.js';
import { loadMono22050 } from './wav.mjs';
import { loadJams, parseStem } from './jams.mjs';
import { scoreChords, labelAt, mean, pct } from './metrics.mjs';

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
    if (statSync(p).isDirectory()) walk(p, pred, acc);
    else if (pred(name, p)) acc.push(p);
  }
  return acc;
}

function findDataRoot(hint) {
  const candidates = [hint, join(ROOT, 'eval', 'data', 'guitarset'), '/tmp/guitarset'].filter(Boolean);
  for (const c of candidates) if (existsSync(c)) return c;
  throw new Error('GuitarSet not found');
}

function indexDataset(root) {
  const jams = walk(root, n => n.endsWith('.jams'));
  const wavs = walk(root, n => n.endsWith('.wav'));
  const wavBy = new Map();
  for (const w of wavs) {
    const b = basename(w).replace(/_mic\.wav$/i, '').replace(/\.wav$/i, '');
    wavBy.set(b, w);
  }
  const items = [];
  for (const j of jams) {
    const stem = basename(j, '.jams');
    const wav = wavBy.get(stem) || wavBy.get(stem + '_mic');
    if (!wav) continue;
    items.push({ stem, jams: j, wav, ...parseStem(stem) });
  }
  items.sort((a, b) => a.stem.localeCompare(b.stem));
  return items;
}

function emptyAgg() {
  return { n: 0, root: 0, majmin: 0, full: 0, top3: 0, top3n: 0 };
}
function addAgg(agg, sc, top3) {
  agg.n++;
  agg.root += sc.root;
  agg.majmin += sc.majmin;
  agg.full += sc.full;
  if (top3 != null) { agg.top3 += top3; agg.top3n++; }
}
function finishAgg(agg) {
  const n = agg.n || 1;
  return {
    excerpts: agg.n,
    root: agg.root / n,
    majmin: agg.majmin / n,
    full: agg.full / n,
    top3: agg.top3n ? agg.top3 / agg.top3n : null,
  };
}

function majminKey(label) {
  if (!label || label === 'N') return 'N';
  const p = parseChord(label);
  if (!p) return 'N';
  const q = p.qual || '';
  if (q === 'm' || q === 'm7' || q === 'm6' || q === 'm7-5') return p.root + ':min';
  if (q === 'dim' || q === 'dim7') return p.root + ':dim';
  if (q === 'aug') return p.root + ':aug';
  if (q === 'sus4' || q === 'sus2' || q === '7sus4') return p.root + ':' + q;
  return p.root + ':maj';
}

function scoreTop3(refSegs, bounds, candidates, duration) {
  const bars = candidates || [];
  let n = 0, hit = 0;
  const hop = 0.01;
  for (let t = hop / 2; t < duration; t += hop) {
    const ref = majminKey(labelAt(refSegs, t));
    let bar = null;
    for (const b of bars) {
      const t0 = bounds[Math.max(0, b.beatStart)] ?? 0;
      const t1 = bounds[Math.min(bounds.length - 1, b.beatEnd)] ?? duration;
      if (t >= t0 && t < t1) { bar = b; break; }
    }
    n++;
    if (!bar) continue;
    const ok = (bar.candidates || []).slice(0, 3).some(c => majminKey(c.label) === ref);
    if (ok) hit++;
  }
  return n ? hit / n : 0;
}

function gtNotes(jam) {
  return (jam.notes || []).map(n => ({
    midi: n.midi, t0: n.t0, t1: n.t1, vel: 0.9, string: n.string,
  }));
}

async function loadBpNotes(stem, wav, cacheDir) {
  mkdirSync(cacheDir, { recursive: true });
  const path = join(cacheDir, stem + '.json');
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const { detectNotesBasicPitch } = await import('../js/basicPitchTab.js');
  const { x, sr } = loadMono22050(wav);
  const notes = await detectNotesBasicPitch(x, sr);
  const slim = notes.map(n => ({ midi: n.midi, t0: n.t0, t1: n.t1, vel: n.energy || 0.6 }));
  writeFileSync(path, JSON.stringify(slim));
  return slim;
}

function boundsFromAnalysis(analysis) {
  return analysis.bounds;
}

function scoreLabels(ref, bounds, labels, duration) {
  return scoreChords(ref, bounds, labels, duration);
}

async function main() {
  const dataRoot = findDataRoot(arg('--data'));
  const outDir = arg('--out', join(ROOT, 'eval', 'out'));
  const limit = Number(arg('--limit', '0')) || 0;
  const skipBp = !!arg('--skip-bp', false);
  const bpCache = arg('--bp-cache', '/tmp/eval-bp-notes');
  mkdirSync(outDir, { recursive: true });

  let items = indexDataset(dataRoot);
  if (limit) items = items.slice(0, limit);
  console.log('notes-chords eval', items.length, 'excerpts from', dataRoot);

  const t0 = Date.now();
  const rows = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const { x, sr, duration } = loadMono22050(it.wav);
    const jam = loadJams(it.jams);
    const feat = extractChordFeatures(x, sr);
    const audio = decodeChords(feat);
    const ref = jam.instructed.length ? jam.instructed : jam.performed;
    const rec = {
      stem: it.stem, player: it.player, mode: it.mode, style: it.style, duration,
      audio: scoreLabels(ref, audio.bounds, audio.labels, duration),
    };

    const opts = {
      meter: 4,
      downbeatIndex: audio.downbeatIndex || 0,
      bpm: audio.bpm,
      duration,
    };

    if (it.mode === 'comp') {
      const gt = chordsFromNotes(gtNotes(jam), audio.bounds, opts);
      rec.gt = scoreLabels(ref, gt.bounds, gt.labels, duration);
      rec.gtSparse = gt.sparse;
      if (!skipBp) {
        const bpNotes = await loadBpNotes(it.stem, it.wav, bpCache);
        const bp = chordsFromNotes(bpNotes, audio.bounds, opts);
        rec.bp = scoreLabels(ref, bp.bounds, bp.labels, duration);
        rec.bpNotes = bpNotes.length;
        rec.bpFeat = extractNoteFeatures(bpNotes, audio.bounds, opts);
        rec.bpLabels = bp.labels;
      }
      rec.gtFeat = gt.feat;
      rec.gtLabels = gt.labels;
    } else {
      const mel = chordsFromNotes(gtNotes(jam), audio.bounds, opts);
      rec.solo = scoreLabels(ref, mel.bounds, mel.labels, duration);
      rec.soloTop3 = scoreTop3(ref, mel.bounds, mel.candidates, duration);
      rec.soloSparse = mel.sparse;
    }

    if (it.mode === 'comp') rec.feat = feat;
    rec.audioLabels = audio.labels;
    rec.bounds = audio.bounds;
    rec.ref = ref;
    rec.downbeatIndex = audio.downbeatIndex;
    rows.push(rec);
    const tag = `${i + 1}/${items.length} ${it.stem}`;
    if (rec.gt) process.stdout.write(`${tag}  audio ${pct(rec.audio.root)}  gt-notes ${pct(rec.gt.root)}\n`);
    else process.stdout.write(`${tag}  solo top1 ${pct(rec.solo.majmin)} top3 ${pct(rec.soloTop3)}\n`);
  }

  const players = [...new Set(rows.map(r => r.player))].sort();
  const weights = [];
  for (let w = 0; w <= 10; w++) weights.push(w / 10);

  function fusionScore(row, notesWeight, useBp) {
    const wn = notesWeight;
    const wa = 1 - wn;
    const nfeat = useBp ? row.bpFeat : row.gtFeat;
    if (!nfeat) return row.audio;
    const fused = fuseChordScores(row.feat, nfeat, {
      meter: 4, downbeatIndex: row.downbeatIndex || 0,
      audioWeight: wa, notesWeight: wn,
    });
    return scoreLabels(row.ref, fused.bounds, fused.labels, row.duration);
  }

  function meanFull(list, fn) {
    return mean(list.map(fn).map(sc => sc.full * 0.5 + sc.majmin * 0.3 + sc.root * 0.2));
  }

  const comp = rows.filter(r => r.mode === 'comp');
  const solo = rows.filter(r => r.mode === 'solo');

  // Leave-one-player-out fusion weight, separately for GT notes and BP notes.
  function cvFusion(useBp) {
    const folds = [];
    for (const held of players) {
      const train = comp.filter(r => r.player !== held && (!useBp || r.bpFeat));
      const test = comp.filter(r => r.player === held && (!useBp || r.bpFeat));
      if (!train.length || !test.length) continue;
      let bestW = 0, best = -1;
      for (const w of weights) {
        const m = meanFull(train, r => fusionScore(r, w, useBp));
        if (m > best) { best = m; bestW = w; }
      }
      const heldAudio = {
        root: mean(test.map(r => r.audio.root)),
        majmin: mean(test.map(r => r.audio.majmin)),
        full: mean(test.map(r => r.audio.full)),
      };
      const heldFused = test.map(r => fusionScore(r, bestW, useBp));
      folds.push({
        held, weight: bestW, trainScore: best,
        audio: heldAudio,
        fused: {
          root: mean(heldFused.map(s => s.root)),
          majmin: mean(heldFused.map(s => s.majmin)),
          full: mean(heldFused.map(s => s.full)),
        },
      });
      console.log(`fusion ${useBp ? 'bp' : 'gt'} held ${held} w=${bestW} audio full ${pct(heldAudio.full)} fused ${pct(folds[folds.length - 1].fused.full)}`);
    }
    const shippedW = (() => {
      let bestW = 0, best = -1;
      for (const w of weights) {
        const means = [];
        for (const held of players) {
          const train = comp.filter(r => r.player !== held && (!useBp || r.bpFeat));
          if (train.length) means.push(meanFull(train, r => fusionScore(r, w, useBp)));
        }
        const m = mean(means);
        if (m > best) { best = m; bestW = w; }
      }
      return bestW;
    })();
    return {
      folds,
      shippedWeight: shippedW,
      heldOutAudio: {
        root: mean(folds.map(f => f.audio.root)),
        majmin: mean(folds.map(f => f.audio.majmin)),
        full: mean(folds.map(f => f.audio.full)),
      },
      heldOutFused: {
        root: mean(folds.map(f => f.fused.root)),
        majmin: mean(folds.map(f => f.fused.majmin)),
        full: mean(folds.map(f => f.fused.full)),
      },
    };
  }

  const aggAudio = emptyAgg();
  const aggGt = emptyAgg();
  const aggBp = emptyAgg();
  const aggSolo = emptyAgg();
  for (const r of comp) {
    addAgg(aggAudio, r.audio);
    addAgg(aggGt, r.gt);
    if (r.bp) addAgg(aggBp, r.bp);
  }
  for (const r of solo) addAgg(aggSolo, r.solo, r.soloTop3);

  const cvGt = cvFusion(false);
  const cvBp = skipBp ? null : cvFusion(true);

  const shipFusion = !!(cvBp
    && cvBp.heldOutFused.full > cvBp.heldOutAudio.full + 1e-4
    && cvBp.heldOutFused.majmin + 1e-4 >= cvBp.heldOutAudio.majmin);

  const summary = {
    excerpts: rows.length,
    elapsedMs: Date.now() - t0,
    audioComp: finishAgg(aggAudio),
    gtNotesComp: finishAgg(aggGt),
    bpNotesComp: aggBp.n ? finishAgg(aggBp) : null,
    soloMelody: finishAgg(aggSolo),
    fusionGt: cvGt,
    fusionBp: cvBp,
    shipFusion,
    shippedNotesWeight: cvBp ? cvBp.shippedWeight : cvGt.shippedWeight,
    defaultNoteParams: DEFAULT_NOTE_PARAMS,
  };

  // Drop bulky arrays before writing per-excerpt rows.
  const slim = rows.map(r => ({
    stem: r.stem, player: r.player, mode: r.mode, style: r.style,
    audio: { root: r.audio.root, majmin: r.audio.majmin, full: r.audio.full },
    gt: r.gt ? { root: r.gt.root, majmin: r.gt.majmin, full: r.gt.full } : null,
    bp: r.bp ? { root: r.bp.root, majmin: r.bp.majmin, full: r.bp.full } : null,
    solo: r.solo ? { root: r.solo.root, majmin: r.solo.majmin, full: r.solo.full, top3: r.soloTop3 } : null,
  }));

  writeFileSync(join(outDir, 'notes-chords.json'), JSON.stringify({ summary, per: slim }, null, 2));
  console.log('\n== notes-chords summary ==');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); });
