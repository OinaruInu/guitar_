import { analyze } from './engine.js';
import { transcribeTab } from './tab.js';

// TensorFlow.js WebGL calls window.setTimeout. A module worker has no window.
if (typeof window === 'undefined') self.window = self;

self.onmessage = async (e) => {
  const data = e.data || {};
  const prog = (text, p) => self.postMessage({ type: 'progress', text, p });
  try {
    if (data.cmd === 'tab') {
      const opts = {
        bounds: data.bounds,
        bpm: data.bpm,
        transpose: data.transpose || 0,
        capo: data.capo || 0,
        onProgress: prog,
      };
      let r;
      try {
        const bp = await import('./basicPitchTab.js');
        r = await bp.transcribeTabAuto(data.x, data.sr, opts);
      } catch (err) {
        r = transcribeTab(data.x, data.sr, opts);
        r.engine = 'yin';
        r.fallback = String(err && err.message || err);
      }
      self.postMessage({ type: 'done', result: r });
      return;
    }
    const r = analyze(data.x, data.sr, { onProgress: prog });
    self.postMessage({ type: 'done', result: r });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
