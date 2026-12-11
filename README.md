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
- `js/app.js`: UI (file upload, mic recording, sheet, voicing picker, playback highlight, edit, transpose/capo, save/load, export)
- `test/voicings.mjs`: checks every generated grip. Run: `node test/voicings.mjs`
- `js/worker.js`: runs the analysis off the main thread
- `serve.py`: local static server on 127.0.0.1:8765
- `test/eval.mjs`: synthesizes guitar-like chord progressions in Node and scores the engine.
  Run: `node test/eval.mjs`

Hosting: any static HTTPS host works (GitHub Pages, Netlify, Cloudflare Pages), or a tunnel to serve.py.
iPhone mic access needs HTTPS.
