# GuitarSet evaluation

Dataset: GuitarSet v1.1.0, Zenodo [10.5281/zenodo.3371780](https://doi.org/10.5281/zenodo.3371780), license CC BY 4.0.
Audio: `audio_mono-mic`, resampled to 22050 Hz, same `analyze()` / TAB path as the browser.
Audio and JAMS files are **not** stored in this repository.

Chord scores are duration-weighted against the **instructed** lead-sheet labels on **comp** excerpts (180 files).
Note onset scores use detector times (50 ms). String/fret scores use the quantized TAB.

Isophonics and Billboard have no redistributable audio. IDMT-SMT-Guitar and IDMT-SMT-Chords are CC BY-NC-ND 4.0 and were not used.

## Phase 1 baseline

Hand-tuned DSP chords + monophonic YIN TAB.

### Comp chords

| metric | baseline | after tempo/extension changes |
| --- | --- | --- |
| root | 77.0% | 76.9% |
| majmin | 69.5% | 69.2% |
| full label | 44.8% | 46.2% |
| beat F (70 ms) | 28.3% | 28.7% |
| tempo (incl. octave) | 65.0% | 65.6% |

By style at baseline (comp root / majmin / full): Rock 89.7 / 78.7 / 65.0, SS 91.2 / 85.0 / 74.2, BN 79.0 / 73.5 / 35.9, Jazz 65.6 / 59.7 / 26.8, Funk 59.5 / 50.4 / 21.9.

### Baseline error mix on comp

- correct full label: 47.4%
- wrong extension or quality: 22.4%
- wrong root: 21.6%
- major/minor swap: 8.0%
- wrong bass / slash: 0.5%

After the extension penalty, extension errors are 21.0% and full-label accuracy is 46.2%.

### Top error causes

1. **Extension over-calls.** Guitar harmonics make lead-sheet triads look like M7 / 6 / add9.
2. **Beat phase.** Even when tempo is right, many beat grids sit more than 70 ms from the annotated beats. Beat F stays near 29%.
3. **Half-tempo locks** on 166–200 BPM takes. Allowing 160–200 BPM only when that pulse clearly wins barely moved tempo-octave accuracy (65.0% → 65.6%).
4. **Wrong root on Funk and Jazz.**
5. **YIN is monophonic**, so comping pitch recall is low.

## Phase 2 — Basic Pitch TAB

Basic Pitch notes, then polyphonic string/fret DP. Costs were chosen by leave-one-player-out CV: `span 0.12`, `stretch 0.35`, `handMove 1.05`, `openBonus 0.04`. Held-out TAB F with those costs: 27.7%.

Onset and pitch scores below use detector times. The Phase 1 YIN pitch F of 8.1% on comp was scored on quantized slot times; the YIN row here uses the same raw-onset scoring as Basic Pitch.

| system | split | onset F | onset+pitch F | string+fret F |
| --- | --- | --- | --- | --- |
| YIN | comp | 25.9% | 13.1% | 4.9% |
| Basic Pitch | comp | 79.9% | 75.2% | 30.5% |
| YIN | solo | 78.5% | 73.0% | 17.0% |
| Basic Pitch | solo | 87.5% | 85.6% | 24.8% |

Comp pitch F: 13.1% → 75.2%. Comp string/fret F: 4.9% → 30.5%.
String/fret exact match stays well below pitch F: several fingerings can sound the same note, and the beat grid moves onsets.

Bundle: vendored `tf.fesm.min.js` is 1.1 MB; Basic Pitch weights are 0.9 MB. Loaded only when TAB transcription runs.
iPhone Safari: the worker uses the CPU backend. WebGL is tried only on the main thread. WASM is not vendored because that backend expects a bundler. If the model fails, the YIN tracker runs.
Headless Chrome at 390×844: 0 JS errors, 0 horizontal overflow, chord view and TAB view both rendered. A 22 s excerpt took about 116 s to TAB on the CPU backend.

## Phase 3 — chord search

Leave-one-player-out CV on the 6 GuitarSet players. The search objective weighted full-label accuracy most.

Held-out means with the CV winner (`triadBonus 0.05`, `colorPenalty 0.07`, `seventhBonus -0.015`, `diatonicBias 0.05`):

| | root | majmin | full |
| --- | --- | --- | --- |
| current engine | 76.9% | 69.2% | 46.2% |
| CV winner | 76.0% | 72.4% | 63.5% |

Those CV weights are **not** shipped. They drop the synthetic novel-chord set from 100% to 50% by collapsing CM7 and 6ths into triads. The app keeps the defaults that still score PLAIN 100%, NOVEL 100%, FULL-BAND 96.88%.

No separate neural chord model was shipped: the DSP change that helps GuitarSet full-label accuracy is the same change that breaks the synthetic extension tests.

## Runtime (Node)

- 3-minute tiled track, `analyze()`: 6.7 s (tfjs not involved). Synthetic 3-minute mix in `test/eval.mjs`: 7.3 s.
- Same 3-minute track, Basic Pitch + TAB on `@tensorflow/tfjs-node`: 43 s.
- Mean GuitarSet excerpt `analyze()`: 1.14 s.

## Limitations

GuitarSet is solo acoustic guitar. Band mixes, vocals, and distorted electric guitar are not covered. A useful next set would be licensed multitrack or mixed-band recordings with chord, beat, and guitar-note labels, for example a CC-BY mix of singer-songwriter guitar plus vocal.

## How to rerun

```bash
npm install
node eval/download.mjs
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode all --tab yin
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode tab --tab basicpitch
node eval/tune.mjs --data eval/data/guitarset --out eval/out
node eval/tuneTab.mjs --data eval/data/guitarset --out eval/out --notes /tmp/eval-bp-notes
```

## Credits

GuitarSet: Xi, Bittner, Pauwels, Ye, Bello. ISMIR 2018. CC BY 4.0.
Spotify Basic Pitch: Apache License 2.0. TensorFlow.js: Apache License 2.0.
