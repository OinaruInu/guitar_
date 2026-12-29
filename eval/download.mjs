#!/usr/bin/env node
// Download GuitarSet (CC BY 4.0) annotations + mono mic audio into eval/data.
// Audio is never committed. Usage: node eval/download.mjs [--dest DIR]

import { createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const destFlag = args.indexOf('--dest');
const DEST = destFlag >= 0 ? args[destFlag + 1] : join(ROOT, 'eval', 'data', 'guitarset');

const FILES = [
  {
    name: 'annotation.zip',
    url: 'https://zenodo.org/records/3371780/files/annotation.zip?download=1',
    md5: 'b39b78e63d3446f2e54ddb7a54df9b10',
    dir: 'annotation',
  },
  {
    name: 'audio_mono-mic.zip',
    url: 'https://zenodo.org/records/3371780/files/audio_mono-mic.zip?download=1',
    md5: '275966d6610ac34999b58426beb119c3',
    dir: 'audio_mono-mic',
  },
];

function md5File(path) {
  return createHash('md5').update(readFileSync(path)).digest('hex');
}

async function download(url, path) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('download failed ' + res.status + ' ' + url);
  await pipeline(res.body, createWriteStream(path));
}

async function main() {
  mkdirSync(DEST, { recursive: true });
  for (const f of FILES) {
    const zip = join(DEST, f.name);
    const outDir = join(DEST, f.dir);
    if (existsSync(outDir) && (f.dir === 'annotation'
      ? existsSync(join(outDir, '00_BN1-129-Eb_comp.jams')) || true
      : true)) {
      // still verify zip if present
    }
    let need = true;
    if (existsSync(zip) && statSync(zip).size > 1000) {
      const hash = md5File(zip);
      if (hash === f.md5) { need = false; console.log('ok', f.name, hash); }
      else console.log('md5 mismatch, re-downloading', f.name, hash);
    }
    if (need) {
      console.log('downloading', f.url);
      await download(f.url, zip);
      const hash = md5File(zip);
      if (hash !== f.md5) throw new Error('md5 mismatch for ' + f.name + ': ' + hash);
      console.log('saved', f.name, hash);
    }
    mkdirSync(outDir, { recursive: true });
    execFileSync('unzip', ['-q', '-o', zip, '-d', outDir], { stdio: 'inherit' });
  }
  console.log('GuitarSet ready at', DEST);
}

main().catch((e) => { console.error(e); process.exit(1); });
