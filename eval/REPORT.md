# GuitarSet evaluation

Dataset: GuitarSet v1.1.0, Zenodo [10.5281/zenodo.3371780](https://doi.org/10.5281/zenodo.3371780), license CC BY 4.0.
Audio: `audio_mono-mic` (Neumann U-87), resampled to 22050 Hz, same `analyze()` / TAB path as the browser.
Audio and JAMS files are **not** stored in this repository.

Chord scores are duration-weighted against the **instructed** lead-sheet labels on **comp** excerpts (180 files).
Note scores use per-string `note_midi` annotations. Onset metrics use detector times (50 ms). String/fret scores use the quantized TAB.

Other chord sets with audio were checked and skipped: Isophonics and Billboard have no redistributable audio; IDMT-SMT-Guitar / IDMT-SMT-Chords are CC BY-NC-ND 4.0.

## Phase 1 baseline (hand-tuned DSP + YIN TAB)

### Comp chords (180 excerpts)

| metric | score |
| --- | --- |
| root | 77.0% |
| majmin | 69.5% |
| full label | 44.8% |
| segmentation under | 89.0% |
| segmentation over | 86.0% |
| beat F (70 ms) | 28.3% |
| tempo (incl. octave) | 65.0% |

All excerpts (comp+solo) root 50.1%, majmin 43.1%, full 25.7%.
Solo is a diagnostic only: the player is improvising, so lead-sheet chords are a weak target.

By style (comp root / majmin / full): Rock 89.7 / 78.7 / 65.0, SS 91.2 / 85.0 / 74.2, BN 79.0 / 73.5 / 35.9, Jazz 65.6 / 59.7 / 26.8, Funk 59.5 / 50.4 / 21.9.

### Error mix on comp (duration share)

- correct full label: 47.4%
- same root and maj/min, wrong extension or quality: 22.4%
- wrong root: 21.6%
- major/minor swap: 8.0%
- wrong bass / slash: 0.5%
- N vs chord: 0.0%

### Top error causes

1. **Extension over-calls.** Real guitar harmonics make plain instructed triads look like M7 / 6 / add9 (`Eb` → `EbM7`, `Ab` → `Ab6`). This is the largest full-label loss.
2. **Half-tempo locks.** The beat tracker prefers 70–160 BPM and often folds 166–200 BPM excerpts to half tempo (Jazz/BN fast takes). Beat F median is 25%; 71/180 comp files score below 0.20.
3. **Wrong root / maj-min on Funk and Jazz.** Syncopation and extensions pull chroma off the lead-sheet root. Player 03 is the weakest fold.
4. **YIN TAB is monophonic.** Comp onset+pitch F is 8.1% because a strum is several notes. Solo pitch F is 45.7%.

### Notes / TAB (YIN)

| split | onset F | onset+pitch F | string+fret F | string+fret on pitch matches |
| --- | --- | --- | --- | --- |
| comp | 18.6% | 8.1% | 4.9% | 58.5% |
| solo | 50.4% | 45.7% | 17.1% | 37.7% |
| all | 34.5% | 26.9% | 11.0% | 48.1% |

### Runtime

Mean `analyze()` 1197 ms per excerpt (~22–30 s). Mean YIN TAB 4439 ms.

## How to rerun

```bash
npm install
node eval/download.mjs
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode all --tab yin
node eval/run.mjs --data eval/data/guitarset --out eval/out --mode tab --tab basicpitch
node eval/tune.mjs --data eval/data/guitarset --out eval/out
node eval/report.mjs --in eval/out/metrics-yin.json
```

`@tensorflow/tfjs-node` is optional and only speeds up Node eval. The browser uses the vendored TF.js bundle.

## Credits

GuitarSet: Xi, Bittner, Pauwels, Ye, Bello. ISMIR 2018. CC BY 4.0.
Spotify Basic Pitch: Apache License 2.0. TensorFlow.js: Apache License 2.0.
