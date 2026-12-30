# コード起こし (personal prototype)

Static PWA, no build step and no backend. Everything runs in the browser.

- `index.html`, `style.css`, `manifest.webmanifest`, `sw.js`, `icons/`
- `js/engine.js`: chord engine. Downsample (44.1/48 kHz only) → STFT → harmonic/percussive separation →
  tempo from the percussive onset (70–160 BPM preference) → beat tracking → chromagram and bass chroma
  from the harmonic spectrum on noisy frames (raw peaks on a clean guitar frame) → beat-level average →
  template matching (maj/m/7/M7/m7/sus4/sus2/6/m6/add9/7sus4/dim/aug/m7-5/dim7; rarer qualities are
  penalized only when the chroma is nearly flat) → Viterbi smoothing → slash bass, with a tighter bar
  for a perfect 5th so a mix does not turn G7 into G7/D → key estimate → downbeat phase.
- `js/chords.js`: fingerings, alternate voicings, SVG diagrams, capo ranking
- `js/tab.js`: TAB transcription helpers, beat-grid quantization, and string/fret assignment
  (monophonic Viterbi, or polyphonic chord-shape DP)
- `js/basicPitchTab.js`: Spotify Basic Pitch (Apache 2.0) for polyphonic TAB. TensorFlow.js and the
  model live under `vendor/` and load only when the TAB view runs. If the model fails, the YIN
  tracker in `js/tab.js` is used.
- `js/notechords.js`: chords from a note list (TAB or transcription). Per-beat pitch-class profiles
  weighted by duration, velocity, and metric position, a bass profile from the lowest notes, the
  same chord vocabulary as the audio engine, key estimate, and Viterbi. Sparse melody uses a
  harmony prior and returns ranked candidates per bar. Fusion mixes audio and note scores before
  Viterbi when that mix beats audio-only on held-out GuitarSet players.
- `js/app.js`: UI (file upload, mic recording, sheet, voicing picker, playback highlight, edit, transpose/capo, save/load, export)
- `js/worker.js`: runs analysis and TAB off the main thread
- `test/voicings.mjs`: checks every generated grip. Run: `node test/voicings.mjs`
- `test/eval.mjs`: synthesizes guitar-like chord progressions in Node and scores the engine.
  Run: `node test/eval.mjs`
- `test/tab.mjs`: synthetic TAB checks. Run: `node test/tab.mjs`
- `test/notechords.mjs`: notes-to-chords and fusion checks. Run: `node test/notechords.mjs`
- `eval/`: GuitarSet evaluation harness. Dataset audio is downloaded locally and is not committed.

## Real-data evaluation

GuitarSet (Xi, Bittner, Pauwels, Ye, Bello, ISMIR 2018) is CC BY 4.0:
[Zenodo 3371780](https://doi.org/10.5281/zenodo.3371780).
The harness downloads `annotation.zip` and `audio_mono-mic.zip` only.

```bash
npm install
node eval/download.mjs
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode all --tab yin
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode tab --tab basicpitch
node eval/tune.mjs --data eval/data/guitarset --out eval/out
node eval/notesChords.mjs --data eval/data/guitarset --out eval/out --bp-cache /tmp/eval-bp-notes
```

Numbers and error causes are in `eval/REPORT.md`.
Leave-one-player-out chord search is in `eval/tune.mjs`. The CV winner is not the shipped default, because it fails the synthetic extension tests.
`@tensorflow/tfjs-node` is optional; it only speeds up Node eval. The browser uses `vendor/tfjs/tf.fesm.min.js`.

Isophonics and Billboard provide chord labels without redistributable audio, so they are not used here.
IDMT-SMT-Guitar and IDMT-SMT-Chords are CC BY-NC-ND 4.0 and were not used.

## Credits

- GuitarSet, CC BY 4.0
- Spotify Basic Pitch, Apache License 2.0 (`vendor/basic-pitch`)
- TensorFlow.js, Apache License 2.0 (`vendor/tfjs`)

Hosting: any static HTTPS host works (GitHub Pages, Netlify, Cloudflare Pages).
iPhone mic access needs HTTPS.
