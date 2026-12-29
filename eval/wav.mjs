// Minimal WAV reader + resampler. GuitarSet files are PCM WAV.
// Browser path resamples to 22050 Hz before analyze(); eval does the same.

import { readFileSync } from 'node:fs';

export function readWav(path) {
  const buf = readFileSync(path);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV: ' + path);
  }
  let off = 12;
  let fmt = null;
  let dataOff = -1;
  let dataSize = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const start = off + 8;
    if (id === 'fmt ') {
      fmt = {
        audioFormat: buf.readUInt16LE(start),
        channels: buf.readUInt16LE(start + 2),
        sampleRate: buf.readUInt32LE(start + 4),
        bitsPerSample: buf.readUInt16LE(start + 14),
      };
    } else if (id === 'data') {
      dataOff = start;
      dataSize = size;
      break;
    }
    off = start + size + (size & 1);
  }
  if (!fmt || dataOff < 0) throw new Error('WAV missing fmt/data: ' + path);
  const { audioFormat, channels, sampleRate, bitsPerSample } = fmt;
  const bytes = bitsPerSample >> 3;
  const nFrames = Math.floor(dataSize / (bytes * channels));
  const mono = new Float32Array(nFrames);
  if (audioFormat === 1 && bitsPerSample === 16) {
    for (let i = 0; i < nFrames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += buf.readInt16LE(dataOff + (i * channels + c) * 2);
      mono[i] = (s / channels) / 32768;
    }
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    for (let i = 0; i < nFrames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) {
        const o = dataOff + (i * channels + c) * 3;
        let v = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        s += v;
      }
      mono[i] = (s / channels) / 8388608;
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < nFrames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += buf.readFloatLE(dataOff + (i * channels + c) * 4);
      mono[i] = s / channels;
    }
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    for (let i = 0; i < nFrames; i++) {
      let s = 0;
      for (let c = 0; c < channels; c++) s += buf.readInt32LE(dataOff + (i * channels + c) * 4);
      mono[i] = (s / channels) / 2147483648;
    }
  } else {
    throw new Error(`unsupported WAV format ${audioFormat}/${bitsPerSample} in ${path}`);
  }
  return { samples: mono, sampleRate, channels };
}

// Windowed-sinc resample. Matches the browser OfflineAudioContext target of 22050 Hz
// closely enough for the same analyze() path.
export function resample(x, sr, targetSr) {
  if (sr === targetSr) return x instanceof Float32Array ? x : Float32Array.from(x);
  const ratio = sr / targetSr;
  const n = Math.max(1, Math.round(x.length / ratio));
  const y = new Float32Array(n);
  const lobes = 16;
  const cutoff = Math.min(1, targetSr / sr) * 0.5;
  for (let i = 0; i < n; i++) {
    const t = i * ratio;
    const i0 = Math.floor(t);
    let acc = 0, wsum = 0;
    for (let k = i0 - lobes; k <= i0 + lobes; k++) {
      if (k < 0 || k >= x.length) continue;
      const d = t - k;
      const sinc = d === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * d) / (Math.PI * d);
      const win = 0.5 + 0.5 * Math.cos(Math.PI * d / (lobes + 1e-9));
      const w = sinc * (Math.abs(d) <= lobes ? win : 0);
      acc += x[k] * w;
      wsum += w;
    }
    y[i] = wsum ? acc / wsum : 0;
  }
  return y;
}

export function loadMono22050(path, targetSr = 22050) {
  const { samples, sampleRate } = readWav(path);
  const x = resample(samples, sampleRate, targetSr);
  return { x, sr: targetSr, duration: x.length / targetSr, sourceSr: sampleRate };
}
