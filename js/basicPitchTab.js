// Polyphonic TAB via Spotify Basic Pitch (Apache-2.0), fully offline.
// TF.js and the model are vendored under vendor/. Loaded only when TAB is used.
// Falls back to the YIN tracker in tab.js if the model cannot run.

import {
  transcribeTab, transcribeTabFromNotes, MIDI_LO, MIDI_HI,
} from './tab.js';

const MODEL_REL = '../vendor/basic-pitch/model/model.json';

let runtime = null;

function isNode() {
  return typeof process !== 'undefined' && process.versions && process.versions.node;
}

async function loadTf() {
  if (isNode()) {
    // Node eval: prefer the native backend when it is installed.
    try { return await import('@tensorflow/tfjs-node'); }
    catch { return import('@tensorflow/tfjs'); }
  }
  return import('../vendor/tfjs/tf.fesm.min.js');
}

async function loadModel(tf) {
  if (isNode()) {
    const { readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const jsonPath = fileURLToPath(new URL(MODEL_REL, import.meta.url));
    const modelJSON = JSON.parse(readFileSync(jsonPath, 'utf8'));
    const dir = dirname(jsonPath);
    const parts = [];
    for (const g of modelJSON.weightsManifest) {
      for (const p of g.paths) parts.push(readFileSync(join(dir, p)));
    }
    const weightBuf = Buffer.concat(parts);
    const weightData = weightBuf.buffer.slice(weightBuf.byteOffset, weightBuf.byteOffset + weightBuf.byteLength);
    return tf.loadGraphModel(tf.io.fromMemory({
      modelTopology: modelJSON.modelTopology,
      format: modelJSON.format,
      generatedBy: modelJSON.generatedBy,
      convertedBy: modelJSON.convertedBy,
      weightSpecs: modelJSON.weightsManifest.flatMap(g => g.weights),
      weightData,
    }));
  }
  const url = new URL(MODEL_REL, import.meta.url).href;
  return tf.loadGraphModel(url);
}

async function pickBackend(tf) {
  const tryBackend = async (name) => {
    try {
      const ok = await tf.setBackend(name);
      if (!ok) return false;
      await tf.ready();
      return tf.getBackend() === name;
    } catch {
      return false;
    }
  };
  // Browser main thread may use WebGL. A worker often cannot, and iPhone
  // Safari is more reliable on CPU. WASM needs a bundler, so it is not used.
  const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
  if (!isNode() && !inWorker) {
    if (await tryBackend('webgl')) return 'webgl';
  }
  if (await tryBackend('cpu')) return 'cpu';
  await tf.ready();
  return tf.getBackend();
}

export async function loadBasicPitch(onProgress) {
  if (runtime) return runtime;
  if (onProgress) onProgress('採譜モデルを読み込み中…', 0.04);
  const tf = await loadTf();
  const backend = await pickBackend(tf);
  const [{ BasicPitch }, midi] = await Promise.all([
    import('../vendor/basic-pitch/inference.js'),
    import('../vendor/basic-pitch/toMidi.js'),
  ]);
  // inference.js imports the browser tf bundle. In Node that import fails, so
  // Node eval uses detectNotesNode() below instead of BasicPitch.
  let model = null;
  let engine = null;
  if (!isNode()) {
    model = await loadModel(tf);
    engine = new BasicPitch(Promise.resolve(model));
  }
  runtime = { tf, backend, BasicPitch, midi, model, engine };
  return runtime;
}

async function detectNotesBrowser(x, onProgress) {
  const rt = await loadBasicPitch(onProgress);
  const frames = [], onsets = [], contours = [];
  await rt.engine.evaluateModel(
    x instanceof Float32Array ? x : Float32Array.from(x),
    (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
    (p) => { if (onProgress) onProgress('音符を検出中…', 0.08 + 0.7 * p); },
  );
  const raw = rt.midi.noteFramesToTime(
    rt.midi.addPitchBendsToNoteEvents(
      contours,
      rt.midi.outputToNotesPoly(frames, onsets, 0.6, 0.4, 5),
    ),
  );
  return raw;
}

// Node path: same model + toMidi, tfjs from npm, weights from disk.
async function detectNotesNode(x, onProgress) {
  const tf = await loadTf();
  try { await tf.setBackend('tensorflow'); } catch { await tf.setBackend('cpu'); }
  await tf.ready();
  if (onProgress) onProgress('採譜モデルを読み込み中…', 0.04);
  const model = await loadModel(tf);
  const { BasicPitch } = await import('./bpNodeInference.js');
  const midi = await import('../vendor/basic-pitch/toMidi.js');
  const engine = new BasicPitch(Promise.resolve(model), tf);
  const frames = [], onsets = [], contours = [];
  await engine.evaluateModel(
    x instanceof Float32Array ? x : Float32Array.from(x),
    (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
    (p) => { if (onProgress) onProgress('音符を検出中…', 0.08 + 0.7 * p); },
  );
  const raw = midi.noteFramesToTime(
    midi.addPitchBendsToNoteEvents(
      contours,
      midi.outputToNotesPoly(frames, onsets, 0.6, 0.4, 5),
    ),
  );
  model.dispose();
  return raw;
}

export async function detectNotesBasicPitch(x, sr, onProgress) {
  if (sr !== 22050) {
    // The app always resamples to 22050 before TAB. Refuse other rates rather
    // than silently running the model on the wrong hop.
    throw new Error('Basic Pitch expects 22050 Hz audio');
  }
  const raw = isNode() ? await detectNotesNode(x, onProgress) : await detectNotesBrowser(x, onProgress);
  const notes = [];
  for (const n of raw) {
    const midi = Math.round(n.pitchMidi);
    if (midi < MIDI_LO || midi > MIDI_HI) continue;
    if (!(n.durationSeconds >= 0.05)) continue;
    notes.push({
      t0: n.startTimeSeconds,
      t1: n.startTimeSeconds + n.durationSeconds,
      midi,
      energy: n.amplitude || 0.5,
    });
  }
  notes.sort((a, b) => a.t0 - b.t0 || a.midi - b.midi);
  return notes;
}

export async function transcribeTabBasicPitch(x, sr, opts = {}) {
  const onProgress = opts.onProgress || (() => {});
  const notes = await detectNotesBasicPitch(x, sr, onProgress);
  if (!notes.length) throw new Error('Basic Pitch found no notes');
  onProgress('指板に配置しています…', 0.9);
  const result = transcribeTabFromNotes(notes, opts);
  result.engine = 'basic-pitch';
  if (opts.debug) result.notes = notes;
  onProgress('完了', 1);
  return result;
}

export async function transcribeTabAuto(x, sr, opts = {}) {
  try {
    return await transcribeTabBasicPitch(x, sr, opts);
  } catch (err) {
    const onProgress = opts.onProgress || (() => {});
    onProgress('従来の採譜に切り替えます…', 0.1);
    const r = transcribeTab(x, sr, opts);
    r.engine = 'yin';
    r.fallback = String(err && err.message || err);
    return r;
  }
}
