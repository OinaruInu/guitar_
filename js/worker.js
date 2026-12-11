import { analyze } from './engine.js';
import { transcribeTab } from './tab.js';

self.onmessage = (e) => {
  const data = e.data || {};
  const prog = (text, p) => self.postMessage({ type: 'progress', text, p });
  try {
    if (data.cmd === 'tab') {
      const r = transcribeTab(data.x, data.sr, {
        bounds: data.bounds,
        bpm: data.bpm,
        transpose: data.transpose || 0,
        capo: data.capo || 0,
        onProgress: prog,
      });
      self.postMessage({ type: 'done', result: r });
      return;
    }
    const r = analyze(data.x, data.sr, { onProgress: prog });
    self.postMessage({ type: 'done', result: r });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
