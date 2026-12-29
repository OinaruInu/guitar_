#!/usr/bin/env node
// Build eval/REPORT.md from a metrics JSON written by eval/run.mjs.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  if (i < 0) return fallback;
  return process.argv[i + 1] || fallback;
}

function pct(x) { return (100 * (x || 0)).toFixed(1) + '%'; }

function topErrors(per, n = 8) {
  const rows = per.filter(p => p.mode === 'comp' && p.chords).slice();
  rows.sort((a, b) => a.chords.instructed.full - b.chords.instructed.full);
  return rows.slice(0, n);
}

function confLines(conf) {
  if (!conf) return '';
  const order = [
    ['ok', 'correct full label'],
    ['extension', 'same root and maj/min, wrong extension or quality'],
    ['wrongRoot', 'wrong root'],
    ['majminSwap', 'major/minor swap'],
    ['slash', 'wrong bass / slash'],
    ['nVsChord', 'N vs chord'],
    ['other', 'other'],
  ];
  return order.map(([k, label]) => `- ${label}: ${pct(conf[k])}`).join('\n');
}

function main() {
  const src = arg('--in', join(ROOT, 'eval', 'out', 'metrics-yin.json'));
  const dest = arg('--out', join(ROOT, 'eval', 'REPORT.md'));
  const extra = arg('--extra', '');
  const data = JSON.parse(readFileSync(src, 'utf8'));
  const s = data.summary;
  const c = s.chordsComp || {};
  const nComp = s.notesComp || {};
  const nSolo = s.notesSolo || {};
  const nAll = s.notesAll || {};
  const worst = topErrors(data.per || []);

  const md = `# GuitarSet evaluation

Dataset: GuitarSet v1.1.0, Zenodo [10.5281/zenodo.3371780](https://doi.org/10.5281/zenodo.3371780), license CC BY 4.0.
Audio: \`audio_mono-mic\` (Neumann U-87), resampled to 22050 Hz, same \`analyze()\` / TAB path as the browser.
Audio is **not** stored in this repository.

Chord scores below are duration-weighted against the **instructed** (lead-sheet) labels on **comp** excerpts.
Note scores use per-string \`note_midi\` annotations. TAB uses the YIN tracker unless noted.

## Phase 1 baseline

### Comp chords (${c.excerpts || 0} excerpts)

| metric | score |
| --- | --- |
| root | ${pct(c.root)} |
| majmin | ${pct(c.majmin)} |
| full label | ${pct(c.full)} |
| segmentation under | ${pct(c.underSeg)} |
| segmentation over | ${pct(c.overSeg)} |
| beat F (70 ms) | ${pct(c.beatF)} |
| tempo (incl. octave) | ${pct(c.tempoOctaveAcc)} |

All excerpts (comp+solo) root ${pct(s.chordsAll && s.chordsAll.root)}, majmin ${pct(s.chordsAll && s.chordsAll.majmin)}, full ${pct(s.chordsAll && s.chordsAll.full)}.
Solo is reported only as a diagnostic: the player is improvising, so lead-sheet chords are a weak target.

### Error mix on comp (duration share)

${confLines(c.conf)}

### Notes / TAB

| split | onset F | onset+pitch F | string+fret F | string+fret on pitch matches |
| --- | --- | --- | --- | --- |
| comp | ${pct(nComp.onsetF)} | ${pct(nComp.pitchF)} | ${pct(nComp.tabF)} | ${pct(nComp.tabOnMatched)} |
| solo | ${pct(nSolo.onsetF)} | ${pct(nSolo.pitchF)} | ${pct(nSolo.tabF)} | ${pct(nSolo.tabOnMatched)} |
| all | ${pct(nAll.onsetF)} | ${pct(nAll.pitchF)} | ${pct(nAll.tabF)} | ${pct(nAll.tabOnMatched)} |

YIN is monophonic, so comp (strummed chords) onset/pitch recall is expected to be low.

### Hardest comp excerpts (full-label)

${worst.map(p => `- \`${p.stem}\`: root ${pct(p.chords.instructed.root)}, majmin ${pct(p.chords.instructed.majmin)}, full ${pct(p.chords.instructed.full)}, bpm ${p.bpm}`).join('\n')}

### Runtime

Mean \`analyze()\` ${Math.round(s.meanAnalyzeMs || 0)} ms per excerpt (~22–30 s). Mean TAB ${Math.round(s.meanTabMs || 0)} ms.

${extra}

## How to rerun

\`\`\`bash
node eval/download.mjs
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode all --tab yin
node eval/report.mjs --in eval/out/metrics-yin.json
\`\`\`

## Credits

GuitarSet: Xi, Bittner, Pauwels, Ye, Bello. ISMIR 2018. CC BY 4.0.
Spotify Basic Pitch: Apache License 2.0. TensorFlow.js: Apache License 2.0.
`;
  writeFileSync(dest, md);
  console.log('wrote', dest);
}

main();
