import { analyze, extractChordFeatures, segments, transposeChord, useFlats, parseChord, liveChord, NOTE_SHARP, NOTE_FLAT, QUALITIES, normalizeQual } from './engine.js';
import { diagramSVG, capoRanking, voicings } from './chords.js';
import {
  transcribeTab, fitToInstrument, positionsFor, concertMidi, soundingFret,
  exportTabAscii, measureSpans, trimTabBars, barsPerRow, TAB_LABELS,
  slotNotes, packSlot, soundingFretOnString,
} from './tab.js';
import {
  chordsFromNotes, notesFromTabSlots, fuseChordScores, topCandidatesForBar,
} from './notechords.js';
// Basic Pitch loads only when TAB transcription actually runs.

const $ = (id) => document.getElementById(id);
const TARGET_SR = 22050;
let song = null;          // current song object
let audioURL = null;
let audioBlob = null;
let audioMono = null;     // Float32Array at TARGET_SR, for on-demand TAB
let audioFeat = null;     // cached chroma features for fusion
let view = 'chords';
// Updated after GuitarSet leave-one-player-out. Fusion ships only if it beats audio.
let SHIP_FUSION = true;
let segEls = [];          // [{b0,b1,el,bar}]
let tabCells = [];        // [{index, el, line, bar}]
let rafId = 0;
let tabRunning = false;
const STR_JA = ['', '1弦 (e)', '2弦 (B)', '3弦 (G)', '4弦 (D)', '5弦 (A)', '6弦 (E)'];

// ---------- utils ----------
function toast(msg, ms = 2200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, ms); }
function fmtTime(s) { s = Math.max(0, s); const m = Math.floor(s / 60), r = Math.floor(s % 60); return `${m}:${String(r).padStart(2, '0')}`; }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function esc(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
const AC = window.AudioContext || window.webkitAudioContext;
const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;

// ---------- IndexedDB (audio blobs) ----------
const idb = {
  db: null,
  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((res, rej) => {
      const r = indexedDB.open('chordapp', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('audio');
      r.onsuccess = () => { this.db = r.result; res(this.db); };
      r.onerror = () => rej(r.error);
    });
  },
  async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('audio', 'readwrite'); tx.objectStore('audio').put(v, k); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const r = db.transaction('audio').objectStore('audio').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async del(k) { const db = await this.open(); return new Promise((res) => { const tx = db.transaction('audio', 'readwrite'); tx.objectStore('audio').delete(k); tx.oncomplete = res; tx.onerror = res; }); },
};

// ---------- storage ----------
const LS_INDEX = 'chordapp.index';
function loadIndex() { try { return JSON.parse(localStorage.getItem(LS_INDEX)) || []; } catch { return []; } }
function saveIndex(ix) { localStorage.setItem(LS_INDEX, JSON.stringify(ix)); }
async function saveSong(quiet = false) {
  if (!song) return;
  song.name = $('songName').value.trim() || song.name || '無題';
  song.lyrics = $('lyrics').value;
  song.updatedAt = Date.now();
  try {
    const dump = { ...song };
    delete dump.noteResult;
    delete dump.fusionPack;
    delete dump.saved;
    localStorage.setItem('chordapp.song.' + song.id, JSON.stringify(dump));
  } catch (e) { toast('保存容量が足りません'); return; }
  const ix = loadIndex().filter(s => s.id !== song.id);
  ix.unshift({ id: song.id, name: song.name, updatedAt: song.updatedAt, key: song.key.name, duration: song.duration });
  saveIndex(ix);
  if (audioBlob && !song.hasAudio) {
    try {
      await idb.put(song.id, audioBlob);
      song.hasAudio = true;
      const dump = { ...song };
      delete dump.noteResult;
      delete dump.fusionPack;
      delete dump.saved;
      localStorage.setItem('chordapp.song.' + song.id, JSON.stringify(dump));
    } catch (e) { console.warn(e); }
  }
  song.saved = true;
  if (!quiet) toast('保存しました');
}
async function openSong(id) {
  const raw = localStorage.getItem('chordapp.song.' + id);
  if (!raw) { toast('読み込めませんでした'); return; }
  const s = JSON.parse(raw);
  let blob = null;
  if (s.hasAudio) { try { blob = await idb.get(id); } catch {} }
  setSong(s, blob || null);
}
async function deleteSong(id) {
  localStorage.removeItem('chordapp.song.' + id);
  saveIndex(loadIndex().filter(s => s.id !== id));
  try { await idb.del(id); } catch {}
}

// ---------- decoding / resampling ----------
function decode(arrayBuf) {
  const ctx = new AC();
  return new Promise((res, rej) => {
    const done = (b) => { try { ctx.close && ctx.close(); } catch {} res(b); };
    const fail = (e) => { try { ctx.close && ctx.close(); } catch {} rej(e || new Error('decode failed')); };
    const p = ctx.decodeAudioData(arrayBuf, done, fail);
    if (p && p.catch) p.catch(fail);
  });
}
async function toMono(buffer) {
  const len = Math.ceil(buffer.duration * TARGET_SR);
  const oc = new OAC(1, len, TARGET_SR);
  const src = oc.createBufferSource();
  src.buffer = buffer; src.connect(oc.destination); src.start(0);
  const rendered = await new Promise((res, rej) => {
    oc.oncomplete = (e) => res(e.renderedBuffer);
    const p = oc.startRendering();
    if (p && p.then) p.then(res, rej);
  });
  return new Float32Array(rendered.getChannelData(0));
}
function runWorker(payload, fallback, onProg) {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); }
    catch (e) { w = null; }
    const mainThread = () => setTimeout(() => {
      Promise.resolve().then(fallback).then(resolve, reject);
    }, 30);
    if (!w) return mainThread();
    let started = false;
    w.onmessage = (e) => {
      started = true;
      const m = e.data;
      if (m.type === 'progress') { progress(m.text, m.p); if (onProg) onProg(m.text, m.p); }
      else if (m.type === 'done') { w.terminate(); resolve(m.result); }
      else if (m.type === 'error') { w.terminate(); reject(new Error(m.message)); }
    };
    w.onerror = () => { w.terminate(); if (!started) mainThread(); else reject(new Error('worker failed')); };
    w.postMessage(payload);
  });
}
function runAnalysis(x) {
  return runWorker({ x, sr: TARGET_SR }, () => analyze(x, TARGET_SR, { onProgress: progress }));
}
function progress(text, p) {
  $('progress').hidden = false;
  $('progText').textContent = text;
  $('progBar').style.width = Math.round(p * 100) + '%';
}

async function processAudio(buffer, blob, name, source) {
  try {
    progress('音声を変換中…', 0.02);
    const x = await toMono(buffer);
    const r = await runAnalysis(x);
    const s = {
      id: uid(), name, source, createdAt: Date.now(), updatedAt: Date.now(),
      duration: r.duration, bpm: r.bpm, key: r.key, tuningCents: r.tuningCents,
      bounds: r.bounds, labels: r.labels.slice(), audioLabels: r.labels.slice(),
      downbeatIndex: r.downbeatIndex, meter: 4,
      lyrics: '', transpose: 0, capo: 0, hasAudio: false, chordSource: 'audio',
    };
    const rank = capoRanking(segments(s.bounds, s.labels), 0);
    s.capo = rank[0].capo;
    setSong(s, blob);
    audioMono = x;
    audioFeat = extractChordFeatures(x, TARGET_SR);
    toast('解析が完了しました');
  } catch (e) {
    console.error(e);
    toast('解析に失敗しました: ' + (e.message || e), 4000);
  } finally {
    $('progress').hidden = true;
  }
}

// ---------- file input ----------
$('fileInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  progress('ファイルを読み込み中…', 0.01);
  try {
    const ab = await f.arrayBuffer();
    const buf = await decode(ab.slice(0));
    await processAudio(buf, f, f.name.replace(/\.[^.]+$/, ''), 'file');
  } catch (err) {
    console.error(err);
    $('progress').hidden = true;
    toast('このファイルは読み込めませんでした（DRM付きの曲は不可）', 4000);
  }
});

// ---------- microphone ----------
const rec = { ctx: null, stream: null, proc: null, chunks: [], len: 0, timer: 0, t0: 0, last: null };
$('btnRec').addEventListener('click', startRec);
$('btnRecStop').addEventListener('click', () => stopRec(true));
$('btnRecCancel').addEventListener('click', () => stopRec(false));

async function startRec() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast('この環境ではマイクが使えません（HTTPSで開いてください）', 4000); return;
  }
  try {
    // create & resume AudioContext synchronously inside the tap (iOS requirement)
    rec.ctx = new AC();
    const resumeP = rec.ctx.resume ? rec.ctx.resume() : Promise.resolve();
    rec.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    await resumeP;
    if (rec.ctx.state !== 'running') { try { await rec.ctx.resume(); } catch {} }
    const src = rec.ctx.createMediaStreamSource(rec.stream);
    rec.proc = rec.ctx.createScriptProcessor(4096, 1, 1);
    const mute = rec.ctx.createGain(); mute.gain.value = 0;
    rec.chunks = []; rec.len = 0;
    rec.proc.onaudioprocess = (ev) => {
      const d = new Float32Array(ev.inputBuffer.getChannelData(0));
      rec.chunks.push(d); rec.len += d.length;
    };
    src.connect(rec.proc); rec.proc.connect(mute); mute.connect(rec.ctx.destination);
    rec.src = src; rec.mute = mute;
    rec.t0 = performance.now(); rec.last = null; rec.lastCount = 0;
    $('recPanel').hidden = false; $('btnRec').hidden = true;
    rec.timer = setInterval(recTick, 250);
  } catch (e) {
    console.error(e);
    cleanupRec();
    toast('マイクを使えませんでした: ' + (e.name === 'NotAllowedError' ? 'マイクの許可が必要です（設定 > Safari > マイク）' : e.message), 5000);
  }
}
function recentSamples(n) {
  const out = new Float32Array(n);
  let need = n, ci = rec.chunks.length - 1;
  while (need > 0 && ci >= 0) {
    const c = rec.chunks[ci];
    const take = Math.min(need, c.length);
    out.set(c.subarray(c.length - take), need - take);
    need -= take; ci--;
  }
  return out;
}
function recTick() {
  const el = (performance.now() - rec.t0) / 1000;
  $('recTime').textContent = fmtTime(el);
  const sr = rec.ctx.sampleRate;
  const N = sr > 30000 ? 16384 : 8192;
  if (rec.len < N) return;
  const fr = recentSamples(N);
  const r = liveChord(fr, sr);
  $('recLevel').style.width = Math.min(100, r.rms * 400) + '%';
  if (r.label) {
    if (r.label === rec.last) rec.lastCount++; else { rec.last = r.label; rec.lastCount = 1; }
    if (rec.lastCount >= 2) $('liveChord').textContent = r.label;
  }
  if (el > 600) stopRec(true); // 10 min limit
}
function cleanupRec() {
  clearInterval(rec.timer);
  try { rec.proc && (rec.proc.onaudioprocess = null); rec.src && rec.src.disconnect(); rec.proc && rec.proc.disconnect(); } catch {}
  if (rec.stream) rec.stream.getTracks().forEach(t => t.stop());
  const ctx = rec.ctx;
  rec.stream = null; rec.proc = null;
  $('recPanel').hidden = true; $('btnRec').hidden = false;
  $('liveChord').textContent = '–'; $('recLevel').style.width = '0';
  return ctx;
}
async function stopRec(analyzeIt) {
  const ctx = cleanupRec();
  if (!ctx) return;
  const sr = ctx.sampleRate;
  const total = rec.len, chunks = rec.chunks;
  rec.chunks = []; rec.len = 0; rec.ctx = null;
  if (!analyzeIt || total < sr * 2) {
    try { await ctx.close(); } catch {}
    if (analyzeIt) toast('録音が短すぎます（2秒以上録音してください）');
    return;
  }
  const data = new Float32Array(total);
  let o = 0; for (const c of chunks) { data.set(c, o); o += c.length; }
  const buffer = ctx.createBuffer(1, total, sr);
  (buffer.copyToChannel ? buffer.copyToChannel(data, 0) : buffer.getChannelData(0).set(data));
  try { await ctx.close(); } catch {}
  const blob = wavBlob(data, sr);
  const d = new Date();
  await processAudio(buffer, blob, `録音 ${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`, 'mic');
}
function wavBlob(data, sr) {
  const n = data.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, data[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Blob([buf], { type: 'audio/wav' });
}

// ---------- song view ----------
function setSong(s, blob) {
  audioMono = null;
  audioFeat = null;
  tabRunning = false;
  song = s;
  if (!song.audioLabels) song.audioLabels = (song.labels || []).slice();
  if (!song.chordSource) song.chordSource = hasTabNotes(song) ? (SHIP_FUSION ? 'fusion' : 'notes') : 'audio';
  song.saved = !!loadIndex().find(x => x.id === s.id);
  audioBlob = blob;
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = blob ? URL.createObjectURL(blob) : null;
  const a = $('audio');
  if (audioURL) { a.src = audioURL; $('playerCard').hidden = false; $('noAudio').hidden = true; }
  else { a.removeAttribute('src'); a.load(); $('playerCard').hidden = true; $('noAudio').hidden = false; }
  $('songName').value = s.name || '';
  $('lyrics').value = s.lyrics || '';
  $('meter').value = String(s.meter || 4);
  $('result').hidden = false;
  view = 'chords';
  applyViewDom();
  if (hasTabNotes(song)) {
    refreshNoteChords({ apply: song.chordSource !== 'audio' });
    if (audioBlob || audioMono) {
      ensureAudioFeat().then(() => refreshNoteChords({ apply: song.chordSource !== 'audio' })).catch(() => {});
    }
  } else { syncChordSourceUi(); render(); }
  syncChromeMetrics();
  // Instant: a smooth scroll here keeps running into playback and shoves the
  // active chord past the spot placeActive() just chose.
  $('result').scrollIntoView({ behavior: 'auto', block: 'start' });
}

const shift = () => (song.transpose || 0) - (song.capo || 0);
function viewFlats() {
  const t = ((song.key.tonic + shift()) % 12 + 12) % 12;
  return useFlats({ tonic: t, mode: song.key.mode });
}
function show(label) { return label === 'N' ? 'N' : transposeChord(label, shift(), viewFlats()); }
function keyName(tonic, mode) { const f = useFlats({ tonic, mode }); return (f ? NOTE_FLAT : NOTE_SHARP)[(tonic % 12 + 12) % 12] + (mode === 'minor' ? 'm' : ''); }

function render() {
  const segs = segments(song.bounds, song.labels);
  // meta
  const soundKey = keyName(song.key.tonic + song.transpose, song.key.mode);
  $('meta').textContent = `長さ ${fmtTime(song.duration)} ・ BPM ${song.bpm ? Math.round(song.bpm) : '?'} ・ 原曲キー ${song.key.name}` + (song.tuningCents && Math.abs(song.tuningCents) >= 15 ? ` ・ チューニングずれ ${song.tuningCents > 0 ? '+' : ''}${song.tuningCents}セント` : '');
  $('trVal').textContent = (song.transpose > 0 ? '+' : '') + song.transpose;
  $('keyShow').textContent = `キー: ${soundKey}`;
  $('capoVal').textContent = song.capo;
  const rank = capoRanking(segs, song.transpose);
  const best = rank[0].capo;
  $('capoAuto').textContent = `おすすめ: カポ${best}`;
  $('capoAuto').classList.toggle('on', best === song.capo);
  $('capoHint').textContent = song.capo > 0
    ? `カポ${song.capo}で ${keyName(song.key.tonic + song.transpose - song.capo, song.key.mode)} の押さえ方で弾くと、実際は ${soundKey} で鳴ります。表示は押さえ方です。`
    : 'カポなし（表示は実音）';
  syncChordSourceUi();
  renderSheet();
  renderDiagrams(segs);
  if (view === 'tab') {
    renderTab();
    lastTab = -1;
    highlightTab($('audio').currentTime || 0);
  }
}

function renderSheet() {
  const showDiagrams = $('showDiag').checked;
  const prevB0 = lastNow >= 0 && segEls[lastNow] ? segEls[lastNow].b0 : -1;
  const m = song.meter || 4;
  const n = song.labels.length;
  const db = Math.min(Math.max(0, song.downbeatIndex || 0), n - 1);
  // bars: pickup [0, db % m ... ) — use bars aligned so that db is a bar start
  const first = db % m === 0 ? 0 : db % m - m; // may be negative → pickup bar padded
  const bars = [];
  for (let b0 = first; b0 < n; b0 += m) bars.push([b0, b0 + m]);
  // trim leading/trailing all-N bars
  const isN = ([a, b]) => { for (let i = Math.max(0, a); i < Math.min(n, b); i++) if (song.labels[i] !== 'N') return false; return true; };
  while (bars.length && isN(bars[0])) bars.shift();
  while (bars.length && isN(bars[bars.length - 1])) bars.pop();
  const sheet = $('sheet');
  sheet.innerHTML = '';
  sheet.classList.toggle('show-diagrams', showDiagrams);
  segEls = [];
  const perLine = 4;
  let prevLabel = null;
  for (let li = 0; li < bars.length; li += perLine) {
    const line = document.createElement('div'); line.className = 'line';
    const startBeat = Math.max(0, bars[li][0]);
    const ts = document.createElement('div'); ts.className = 'ts'; ts.textContent = fmtTime(song.bounds[startBeat]);
    ts.onclick = () => seek(song.bounds[startBeat]);
    line.appendChild(ts);
    const grid = document.createElement('div'); grid.className = 'bars';
    for (let bi = li; bi < Math.min(bars.length, li + perLine); bi++) {
      const [a, b] = bars[bi];
      const cell = document.createElement('div'); cell.className = 'barc';
      const num = document.createElement('span'); num.className = 'bnum'; num.textContent = bi + 1; cell.appendChild(num);
      if (barDisagrees(bi, a, b)) {
        const mark = document.createElement('button');
        mark.type = 'button';
        mark.className = 'diffmark';
        mark.textContent = '!';
        mark.setAttribute('aria-label', (bi + 1) + '小節は音源とタブ譜の推定が違います。候補を選ぶ');
        mark.onclick = (ev) => { ev.stopPropagation(); openCandidates(bi, a, b); };
        cell.appendChild(mark);
        cell.classList.add('diff');
      }
      let i = a;
      if (i < 0) { const pad = document.createElement('div'); pad.style.flex = String(-i); cell.appendChild(pad); i = 0; }
      while (i < Math.min(b, n)) {
        let j = i; while (j < Math.min(b, n) && song.labels[j] === song.labels[i]) j++;
        const el = document.createElement('div');
        const lab = song.labels[i];
        el.className = 'seg' + (lab === 'N' ? ' nc' : '') + (lab === prevLabel && i === Math.max(0, a) ? ' cont' : '');
        el.style.flex = String(j - i);
        const shown = lab === 'N' ? 'N.C.' : show(lab);
        const b0 = i, b1 = j;
        if (showDiagrams && lab !== 'N') {
          el.classList.add('has-diag');
          const name = document.createElement('button');
          name.type = 'button';
          name.className = 'seg-name';
          name.textContent = shown;
          const diag = document.createElement('button');
          diag.type = 'button';
          diag.className = 'seg-diag';
          diag.setAttribute('aria-label', shown + 'の押さえ方');
          // show() is the shape the player fingers (transpose and capo already applied)
          diag.innerHTML = diagramSVG(shown, { compact: true, voicing: selectedVoicing(shown) });
          name.onclick = (ev) => { ev.stopPropagation(); openEditor(b0, b1); };
          diag.onclick = (ev) => { ev.stopPropagation(); openVoicingPicker(shown); };
          el.append(name, diag);
        } else {
          el.textContent = shown;
        }
        el.onclick = () => openEditor(b0, b1);
        cell.appendChild(el);
        segEls.push({ b0, b1, el, cell });
        prevLabel = lab;
        i = j;
      }
      if (b > n) { const pad = document.createElement('div'); pad.style.flex = String(b - n); cell.appendChild(pad); }
      grid.appendChild(cell);
    }
    line.appendChild(grid);
    sheet.appendChild(line);
  }
  if (!bars.length) sheet.innerHTML = '<p class="hint">コードが検出されませんでした。</p>';
  lastNow = -1;
  if (prevB0 >= 0) {
    const idx = segEls.findIndex(s => prevB0 >= s.b0 && prevB0 < s.b1);
    if (idx >= 0) { segEls[idx].el.classList.add('now'); lastNow = idx; }
  }
}

function renderDiagrams(segs) {
  const box = $('diagrams');
  box.innerHTML = '';
  const seen = [];
  for (const s of segs) { if (s.label === 'N') continue; const l = show(s.label); if (!seen.includes(l)) seen.push(l); }
  if (!seen.length) { box.innerHTML = '<p class="hint">なし</p>'; return; }
  for (const l of seen) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'diagbtn';
    b.setAttribute('aria-label', l + 'の押さえ方を選ぶ');
    b.innerHTML = diagramSVG(l, { voicing: selectedVoicing(l) });
    b.onclick = () => openVoicingPicker(l);
    box.appendChild(b);
  }
}

function fretKey(v) { return v && v.frets ? v.frets.join(',') : ''; }

// Choice is stored on the song under the label the sheet is showing, so a
// transpose or capo change (a different label) falls back to the easiest grip.
function selectedVoicing(label) {
  const list = voicings(label);
  if (!list.length) return null;
  const saved = song && song.voicings && song.voicings[label];
  if (typeof saved === 'string') {
    const hit = list.find(v => fretKey(v) === saved);
    if (hit) return hit;
  }
  return list[0];
}

function openVoicingPicker(label) {
  const list = voicings(label);
  if (!list.length) { toast('このコードの押さえ方がありません'); return; }
  $('voiceTitle').textContent = label + ' の押さえ方';
  $('voiceHint').textContent = 'タップすると、この曲の「' + label + '」すべてに適用されます';
  const box = $('voiceList');
  box.innerHTML = '';
  const curKey = fretKey(selectedVoicing(label));
  for (const v of list) {
    const on = fretKey(v) === curKey;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'voiceopt' + (on ? ' on' : '');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    const pic = document.createElement('span');
    pic.className = 'vpic';
    pic.innerHTML = diagramSVG(label, { voicing: v, compact: true });
    const nm = document.createElement('span');
    nm.className = 'vname';
    nm.textContent = on ? v.name + '（選択中）' : v.name;
    b.append(pic, nm);
    b.onclick = () => chooseVoicing(label, v);
    box.appendChild(b);
  }
  $('voiceModal').hidden = false;
  box.scrollLeft = 0;
}

function chooseVoicing(label, v) {
  if (!song.voicings || typeof song.voicings !== 'object' || Array.isArray(song.voicings)) song.voicings = {};
  song.voicings[label] = fretKey(v);
  $('voiceModal').hidden = true;
  render();
  if (song.saved) saveQuiet();
}
$('voiceClose').onclick = () => { $('voiceModal').hidden = true; };
$('voiceModal').addEventListener('click', (e) => { if (e.target === $('voiceModal')) $('voiceModal').hidden = true; });

// ---------- playback highlight ----------
let lastNow = -1;
let lastTab = -1;
let placedFor = -1;
let placedTab = -1;
let userHoldUntil = 0;
function holdFollow() { userHoldUntil = performance.now() + 3500; }
window.addEventListener('wheel', holdFollow, { passive: true });
window.addEventListener('touchmove', holdFollow, { passive: true });
window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Home' || e.key === 'End' || e.key === ' ') holdFollow();
});

function viewRect() {
  const vv = window.visualViewport;
  const top = vv ? vv.offsetTop : 0;
  const height = vv ? vv.height : window.innerHeight;
  return { top, bottom: top + height, height };
}
// Bottom edge of whatever sticky/fixed bar is actually covering the viewport.
// An element that has scrolled away (negative rect) is ignored, so a bad
// measurement cannot aim the chord above the screen.
function obstruction() {
  const view = viewRect();
  let top = view.top, bottom = view.bottom;
  for (const el of [document.querySelector('header.top'), $('playerCard')]) {
    if (!el || el.hidden) continue;
    const st = getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') continue;
    if (st.position !== 'sticky' && st.position !== 'fixed') continue;
    const r = el.getBoundingClientRect();
    if (r.bottom > view.top + 1 && r.top < view.top + view.height * 0.55) {
      top = Math.max(top, Math.min(r.bottom, view.bottom - 80));
    }
    if (r.top > view.top + view.height * 0.45 && r.top < view.bottom && r.bottom > view.bottom - 12) {
      bottom = Math.min(bottom, Math.max(r.top, view.top + 80));
    }
  }
  if (bottom - top < 140) return { top: view.top, bottom: view.bottom, height: view.height };
  return { top, bottom, height: bottom - top };
}
function syncChromeMetrics() {
  const header = document.querySelector('header.top');
  if (header) document.documentElement.style.setProperty('--header-h', Math.ceil(header.getBoundingClientRect().height) + 'px');
  const box = obstruction();
  const pad = 10;
  document.documentElement.style.setProperty('--follow-top', Math.ceil(box.top + pad) + 'px');
  document.documentElement.style.setProperty('--follow-bottom', Math.ceil(Math.max(0, window.innerHeight - box.bottom) + pad) + 'px');
}
window.addEventListener('resize', syncChromeMetrics);
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncChromeMetrics);
  window.visualViewport.addEventListener('scroll', syncChromeMetrics);
}
syncChromeMetrics();

// Where the sticky header + player will sit once they pin to the top.
// Measuring them in normal flow (before that pin) makes the first scroll aim
// too low, and the chord ends up mid-screen after the bar jumps upward.
function predictedStuckBottom() {
  const view = viewRect();
  const header = document.querySelector('header.top');
  let top = view.top;
  if (header) top = Math.max(top, header.getBoundingClientRect().height);
  const player = $('playerCard');
  if (player && !player.hidden) {
    const st = getComputedStyle(player);
    if (st.display !== 'none' && (st.position === 'sticky' || st.position === 'fixed')) {
      top += player.getBoundingClientRect().height;
    }
  }
  return top;
}
// Put the active chord ~30% of the way down the unobstructed viewport, and
// keep its whole box (name + fingering diagram) below the sticky header/player.
function placeActive(el) {
  if (!el || performance.now() < userHoldUntil) return false;
  const pad = 8;
  const scroller = document.scrollingElement || document.documentElement;
  const deltaFor = () => {
    syncChromeMetrics();
    const live = obstruction();
    const predicted = predictedStuckBottom();
    const top = live.top > predicted + 2 ? predicted : live.top;
    const bottom = live.bottom;
    const r = el.getBoundingClientRect();
    const visH = Math.max(1, bottom - top);
    const clearOfLive = r.top >= live.top + pad - 0.5 && r.bottom <= bottom - pad + 0.5;
    const rel = (r.top - top) / visH;
    if (clearOfLive && rel >= 0.22 && rel <= 0.38) return 0;
    let target = top + visH * 0.30;
    if (r.height >= visH - pad * 2) target = Math.max(top, live.top) + pad;
    else {
      if (target + r.height > bottom - pad) target = bottom - pad - r.height;
      if (target < top + pad) target = top + pad;
      if (target < live.top + pad) target = live.top + pad;
    }
    return r.top - target;
  };
  for (let pass = 0; pass < 3; pass++) {
    const delta = deltaFor();
    if (Math.abs(delta) < 2) return true;
    scroller.scrollTop += delta;
  }
  return true;
}
function beatAt(t) {
  const b = song.bounds; let lo = 0, hi = b.length - 2;
  if (t < b[0]) return 0;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b[mid] <= t) lo = mid; else hi = mid - 1; }
  return lo;
}
function tick() {
  if (!song) return;
  const t = $('audio').currentTime;
  const bi = beatAt(t);
  if (view === 'tab' && song.tab) {
    highlightTab(t);
  } else {
    const idx = segEls.findIndex(s => bi >= s.b0 && bi < s.b1);
    if (idx !== lastNow) {
      if (lastNow >= 0 && segEls[lastNow]) segEls[lastNow].el.classList.remove('now');
      if (idx >= 0) segEls[idx].el.classList.add('now');
      lastNow = idx;
      placedFor = -1;
    }
    // Scroll once per chord, and only once audio is actually playing. A tick
    // that fires before play() must not consume the chord and skip the scroll.
    if (idx >= 0 && idx !== placedFor && $('follow').checked && !$('audio').paused) {
      if (placeActive(segEls[idx].el) !== false) placedFor = idx;
    }
  }
  // now / next
  const cur = song.labels[bi];
  let nx = null;
  for (let i = bi + 1; i < song.labels.length; i++) if (song.labels[i] !== cur) { nx = song.labels[i]; break; }
  $('nowChord').textContent = cur && cur !== 'N' ? show(cur) : '–';
  $('nextChord').textContent = nx && nx !== 'N' ? show(nx) : '–';
}
function loop() { tick(); rafId = requestAnimationFrame(loop); }
$('audio').addEventListener('play', () => { cancelAnimationFrame(rafId); loop(); });
$('audio').addEventListener('pause', () => { cancelAnimationFrame(rafId); tick(); });
$('audio').addEventListener('seeked', tick);
$('rate').addEventListener('change', () => { const a = $('audio'); a.playbackRate = +$('rate').value; a.preservesPitch = true; a.webkitPreservesPitch = true; });
function seek(t) { const a = $('audio'); if (!audioURL) return; a.currentTime = t; a.play().catch(() => {}); }

// ---------- controls ----------
function retuneTab() {
  if (!song || !song.tab) return;
  song.tab.slots = fitToInstrument(song.tab.slots, { capo: song.capo || 0, transpose: song.transpose || 0 });
}
$('trUp').onclick = () => { song.transpose = Math.min(11, song.transpose + 1); retuneTab(); render(); };
$('trDown').onclick = () => { song.transpose = Math.max(-11, song.transpose - 1); retuneTab(); render(); };
$('capoUp').onclick = () => { song.capo = Math.min(9, song.capo + 1); retuneTab(); render(); };
$('capoDown').onclick = () => { song.capo = Math.max(0, song.capo - 1); retuneTab(); render(); };
$('capoAuto').onclick = () => { song.capo = capoRanking(segments(song.bounds, song.labels), song.transpose)[0].capo; retuneTab(); render(); };
$('meter').onchange = () => { song.meter = +$('meter').value; if (hasTabNotes(song)) refreshNoteChords({ apply: song.chordSource !== 'audio' }); else render(); };
$('chordSource').onchange = () => {
  if (!song) return;
  song.chordSource = $('chordSource').value;
  applyChordSource(true);
  if (song.saved) saveQuiet();
};
const LS_DIAG = 'chordapp.showDiagrams';
function diagramsPreferred() {
  try {
    const v = localStorage.getItem(LS_DIAG);
    if (v === '0') return false;
    if (v === '1') return true;
  } catch {}
  return true;
}
$('showDiag').checked = diagramsPreferred();
$('sheet').classList.toggle('show-diagrams', $('showDiag').checked);
$('showDiag').addEventListener('change', () => {
  try { localStorage.setItem(LS_DIAG, $('showDiag').checked ? '1' : '0'); } catch {}
  if (song) renderSheet();
});
$('dbLeft').onclick = () => { song.downbeatIndex = Math.max(0, (song.downbeatIndex || 0) - 1); if (hasTabNotes(song)) refreshNoteChords({ apply: song.chordSource !== 'audio' }); else render(); };
$('dbRight').onclick = () => { song.downbeatIndex = Math.min(song.labels.length - 1, (song.downbeatIndex || 0) + 1); if (hasTabNotes(song)) refreshNoteChords({ apply: song.chordSource !== 'audio' }); else render(); };
$('btnSave').onclick = () => saveSong(false);
$('btnNew').onclick = () => { $('result').hidden = true; $('audio').pause(); window.scrollTo({ top: 0, behavior: 'smooth' }); };
let autoT = 0;
$('lyrics').addEventListener('input', () => { if (song) { song.lyrics = $('lyrics').value; if (song.saved) { clearTimeout(autoT); autoT = setTimeout(saveQuiet, 1200); } } });
$('songName').addEventListener('change', () => { if (song && song.saved) saveQuiet(); });
function saveQuiet() { saveSong(true); }

// ---------- notes-to-chords / fusion ----------
function hasTabNotes(s = song) {
  return !!(s && s.tab && s.tab.slots && s.tab.slots.some(slot => slotNotes(slot).length));
}
function defaultChordSource() {
  if (!hasTabNotes()) return 'audio';
  return SHIP_FUSION ? 'fusion' : 'audio';
}
function syncChordSourceUi() {
  const sel = $('chordSource');
  const hint = $('chordSourceHint');
  const notesOk = hasTabNotes();
  if (sel) {
    sel.querySelector('option[value="notes"]').disabled = !notesOk;
    sel.querySelector('option[value="fusion"]').disabled = !notesOk;
    const src = (song && song.chordSource) || defaultChordSource();
    sel.value = (!notesOk && src !== 'audio') ? 'audio' : src;
  }
  if (hint) hint.textContent = notesOk
    ? (SHIP_FUSION ? '組み合わせは音源とタブ譜の音を混ぜます' : '組み合わせは参考用です。既定は音源です')
    : 'タブ譜を起こすと、タブ譜の音からコードを出せます';
  const btn = $('btnNotesToChords');
  if (btn) btn.hidden = !notesOk;
}
async function ensureAudioFeat() {
  if (audioFeat) return audioFeat;
  const x = await ensureMono();
  if (!x) return null;
  audioFeat = extractChordFeatures(x, TARGET_SR);
  return audioFeat;
}
function noteChordOpts() {
  return {
    meter: song.meter || 4,
    downbeatIndex: song.downbeatIndex || 0,
    bpm: song.bpm,
    duration: song.duration,
  };
}
function refreshNoteChords({ apply = true } = {}) {
  if (!song) return;
  if (!hasTabNotes()) {
    song.noteResult = null;
    song.fusionPack = null;
    if (!song.chordSource || song.chordSource !== 'audio') song.chordSource = 'audio';
    syncChordSourceUi();
    if (apply) render();
    return;
  }
  const notes = notesFromTabSlots(song.tab, song.bounds);
  const opts = noteChordOpts();
  song.noteResult = chordsFromNotes(notes, song.bounds, opts);
  if (audioFeat) {
    const fused = fuseChordScores(audioFeat, song.noteResult.feat, opts);
    song.fusionPack = { labels: fused.labels, candidates: fused.candidates, key: fused.key };
  }
  if (!song.chordSource) song.chordSource = defaultChordSource();
  syncChordSourceUi();
  if (apply) applyChordSource(true);
  else render();
}
function applyChordSource(rerender = true) {
  if (!song) return;
  let src = song.chordSource || defaultChordSource();
  if ((src === 'notes' || src === 'fusion') && !hasTabNotes()) src = 'audio';
  if (src === 'fusion' && !song.fusionPack && song.noteResult) src = SHIP_FUSION ? 'notes' : 'audio';
  song.chordSource = src;
  let labels = song.audioLabels || song.labels;
  if (src === 'notes' && song.noteResult) labels = song.noteResult.labels;
  else if (src === 'fusion' && song.fusionPack) labels = song.fusionPack.labels;
  song.labels = labels.slice();
  if (song.labels.length !== song.bounds.length - 1) {
    const n = song.bounds.length - 1;
    const next = song.labels.slice(0, n);
    while (next.length < n) next.push(next[next.length - 1] || 'N');
    song.labels = next;
  }
  syncChordSourceUi();
  if (rerender) render();
}
function barDisagrees(barIndex, a, b) {
  if (!song || !song.noteResult || !song.audioLabels) return false;
  const n = Math.min(song.audioLabels.length, song.noteResult.labels.length);
  for (let i = Math.max(0, a); i < Math.min(n, b); i++) {
    const A = song.audioLabels[i], B = song.noteResult.labels[i];
    const pa = parseChord(A), pb = parseChord(B);
    const ra = !A || A === 'N' ? 'N' : (pa ? pa.root + ':' + (pa.qual || '') : A);
    const rb = !B || B === 'N' ? 'N' : (pb ? pb.root + ':' + (pb.qual || '') : B);
    if (ra !== rb) return true;
  }
  return false;
}
function barVote(labels, a, b) {
  const counts = new Map();
  for (let i = Math.max(0, a); i < Math.min(labels.length, b); i++) {
    const lab = labels[i] || 'N';
    counts.set(lab, (counts.get(lab) || 0) + 1);
  }
  let best = 'N', n = -1;
  for (const [k, v] of counts) if (v > n) { best = k; n = v; }
  return best;
}
let candRange = null;
function openCandidates(barIndex, a, b) {
  candRange = [Math.max(0, a), Math.min(song.labels.length, b)];
  const fusion = song.fusionPack;
  const notes = song.noteResult;
  const audioLab = barVote(song.audioLabels || song.labels, a, b);
  const noteLab = notes ? barVote(notes.labels, a, b) : null;
  const fuseLab = fusion ? barVote(fusion.labels, a, b) : null;
  const picks = [];
  const add = (source, label) => {
    if (!label) return;
    if (picks.some(p => p.label === label)) return;
    picks.push({ source, label });
  };
  add('組み合わせ', fuseLab);
  add('タブ譜の音', noteLab);
  add('音源', audioLab);
  const extra = topCandidatesForBar(fusion, notes, null, barIndex, {});
  for (const c of extra) add('候補', c.label);
  $('candInfo').textContent = `${barIndex + 1}小節目。音源とタブ譜の推定が違います。タップでこの小節に適用します。`;
  const box = $('candList');
  box.innerHTML = '';
  picks.slice(0, 3).forEach(p => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = (p.label === 'N' ? 'N.C.' : show(p.label)) + '（' + p.source + '）';
    btn.onclick = () => applyCandidate(p.label);
    box.appendChild(btn);
  });
  $('candModal').hidden = false;
}
function applyCandidate(label) {
  if (!candRange) return;
  const [b0, b1] = candRange;
  for (let i = b0; i < b1; i++) song.labels[i] = label;
  $('candModal').hidden = true;
  render();
  if (song.saved) saveQuiet();
}
$('candClose').onclick = () => { $('candModal').hidden = true; };
$('candEdit').onclick = () => {
  $('candModal').hidden = true;
  if (candRange) openEditor(candRange[0], candRange[1]);
};
$('candModal').addEventListener('click', (e) => { if (e.target === $('candModal')) $('candModal').hidden = true; });
async function estimateChordsFromTab() {
  if (!song) return;
  if (!hasTabNotes()) { toast('先にタブ譜を起こすか、音符を入れてください'); return; }
  progress('タブ譜の音からコードを推定中…', 0.2);
  try {
    await ensureAudioFeat();
    if (!song.chordSource || song.chordSource === 'audio') song.chordSource = defaultChordSource();
    refreshNoteChords({ apply: true });
    toast('タブ譜からコードを推定しました');
  } catch (e) {
    console.error(e);
    toast('コード推定に失敗しました');
  } finally {
    $('progress').hidden = true;
  }
}

// ---------- editor ----------
let editRange = null;
function editNames() { return viewFlats() ? NOTE_FLAT : NOTE_SHARP; }
function readEditChord() {
  const tok = $('editInput').value.trim().split(/\s+/)[0] || '';
  const p = parseChord(tok);
  if (!p) return { root: 0, qual: '', bass: null, ok: false };
  return { root: p.root, qual: normalizeQual(p.qual), bass: p.bass, ok: true };
}
function formatEditChord(p) {
  const names = editNames();
  let s = names[p.root] + (p.qual || '');
  if (p.bass !== null && p.bass !== undefined && p.bass !== p.root) s += '/' + names[p.bass];
  return s;
}
function highlightEdit() {
  const p = readEditChord();
  document.querySelectorAll('#editRoots button').forEach(b => b.classList.toggle('on', p.ok && +b.dataset.pc === p.root));
  document.querySelectorAll('#editQuals button').forEach(b => b.classList.toggle('on', p.ok && b.dataset.q === p.qual));
  const sel = $('editBass');
  if (sel) sel.value = p.ok && p.bass !== null ? String(p.bass) : '';
}
function rewriteEdit(mut) {
  const toks = $('editInput').value.trim().split(/\s+/).filter(Boolean);
  const next = mut(readEditChord());
  if (!toks.length) toks.push(formatEditChord(next));
  else toks[0] = formatEditChord(next);
  $('editInput').value = toks.join(' ');
  highlightEdit();
}
function paintEditSelectors() {
  const names = editNames();
  const roots = $('editRoots');
  roots.innerHTML = '';
  names.forEach((n, pc) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = n;
    b.dataset.pc = String(pc);
    b.onclick = () => rewriteEdit(p => ({ root: pc, qual: p.qual, bass: p.bass }));
    roots.appendChild(b);
  });
  const quals = $('editQuals');
  quals.innerHTML = '';
  for (const q of QUALITIES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = q.id === '' ? 'maj' : q.id;
    b.dataset.q = q.id;
    b.onclick = () => rewriteEdit(p => ({ root: p.root, qual: q.id, bass: p.bass }));
    quals.appendChild(b);
  }
  const sel = $('editBass');
  sel.innerHTML = '<option value="">なし</option>' + names.map((n, pc) => `<option value="${pc}">${n}</option>`).join('');
  sel.onchange = () => {
    const v = sel.value;
    rewriteEdit(p => ({ root: p.root, qual: p.qual, bass: v === '' ? null : +v }));
  };
  highlightEdit();
}
function openEditor(b0, b1) {
  editRange = [b0, b1];
  const lab = song.labels[b0];
  $('editInput').value = lab === 'N' ? 'N' : show(lab);
  $('editInfo').textContent = `${fmtTime(song.bounds[b0])}〜${fmtTime(song.bounds[b1])}（${b1 - b0}拍）`;
  paintEditSelectors();
  // chips: chords in song + diatonic of displayed key
  const used = [];
  for (const l of song.labels) { if (l === 'N') continue; const s = show(l); if (!used.includes(s)) used.push(s); }
  const k = ((song.key.tonic + shift()) % 12 + 12) % 12;
  const names = editNames();
  const dia = song.key.mode === 'major'
    ? [[0, ''], [2, 'm'], [4, 'm'], [5, ''], [7, ''], [9, 'm'], [7, '7']]
    : [[0, 'm'], [3, ''], [5, 'm'], [7, ''], [7, '7'], [8, ''], [10, '']];
  dia.forEach(([iv, q]) => { const s = names[(k + iv) % 12] + q; if (!used.includes(s)) used.push(s); });
  $('editChips').innerHTML = '';
  used.forEach(s => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s;
    b.onclick = () => { $('editInput').value = s; highlightEdit(); };
    $('editChips').appendChild(b);
  });
  $('editModal').hidden = false;
}
$('editInput').addEventListener('input', () => { if (!$('editModal').hidden) highlightEdit(); });
$('editCancel').onclick = () => $('editModal').hidden = true;
$('editPlay').onclick = () => { $('editModal').hidden = true; seek(song.bounds[editRange[0]]); };
$('editOk').onclick = () => {
  const toks = $('editInput').value.trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return;
  const orig = [];
  for (const t of toks) {
    if (/^(N|N\.C\.?|-)$/i.test(t)) { orig.push('N'); continue; }
    if (!parseChord(t)) { toast(`「${t}」はコード名として読めません`); return; }
    orig.push(transposeChord(t, -shift(), useFlats(song.key)));
  }
  const [b0, b1] = editRange, len = b1 - b0;
  for (let i = 0; i < len; i++) song.labels[b0 + i] = orig[Math.min(orig.length - 1, Math.floor(i * orig.length / len))];
  $('editModal').hidden = true;
  render();
  if (song.saved) saveQuiet();
};

// ---------- library ----------
$('btnLibrary').onclick = () => {
  const ix = loadIndex();
  const ul = $('libList'); ul.innerHTML = '';
  if (!ix.length) ul.innerHTML = '<li class="hint">まだ保存した曲はありません</li>';
  ix.forEach(s => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="nm">${esc(s.name)}<small>キー ${esc(s.key || '')} ・ ${fmtTime(s.duration || 0)} ・ ${new Date(s.updatedAt).toLocaleString('ja-JP')}</small></div><button class="ghost">削除</button>`;
    li.querySelector('.nm').onclick = () => { $('libModal').hidden = true; openSong(s.id); };
    li.querySelector('button').onclick = async () => { if (confirm(`「${s.name}」を削除しますか？`)) { await deleteSong(s.id); li.remove(); } };
    ul.appendChild(li);
  });
  $('libModal').hidden = false;
};
$('libClose').onclick = () => $('libModal').hidden = true;

// ---------- export ----------
function exportText() {
  const m = song.meter || 4, n = song.labels.length;
  const db = song.downbeatIndex || 0;
  const first = db % m === 0 ? 0 : db % m - m;
  const lines = [];
  const name = $('songName').value.trim() || song.name || '無題';
  lines.push(`曲名: ${name}`);
  const soundKey = keyName(song.key.tonic + song.transpose, song.key.mode);
  lines.push(`キー: ${soundKey}${song.transpose ? `（原曲 ${song.key.name} から ${song.transpose > 0 ? '+' : ''}${song.transpose}）` : ''} / BPM: ${song.bpm ? Math.round(song.bpm) : '?'} / 拍子: ${m}/4`);
  lines.push(song.capo ? `カポ: ${song.capo}（以下は押さえ方）` : 'カポ: なし');
  lines.push('');
  const bars = [];
  for (let b0 = first; b0 < n; b0 += m) {
    const toks = [];
    for (let i = b0; i < b0 + m; i++) toks.push(i < 0 || i >= n ? null : song.labels[i]);
    bars.push({ b0, toks });
  }
  const isN = b => b.toks.every(t => t === null || t === 'N');
  while (bars.length && isN(bars[0])) bars.shift();
  while (bars.length && isN(bars[bars.length - 1])) bars.pop();
  const cellStr = (b) => {
    const t = b.toks.map(x => x === null ? '' : x === 'N' ? 'N.C.' : show(x));
    const uniq = t.filter((x, i) => x && (i === 0 || x !== t[i - 1]));
    if (uniq.length === 1 && t.every(x => !x || x === uniq[0])) return uniq[0];
    return t.map((x, i) => !x ? '' : (i > 0 && x === t[i - 1]) ? '.' : x).filter(x => x !== '').join(' ');
  };
  const cells = bars.map(cellStr);
  const w = Math.max(6, ...cells.map(c => c.length));
  for (let i = 0; i < bars.length; i += 4) {
    const t = song.bounds[Math.max(0, bars[i].b0)];
    lines.push(`[${fmtTime(t).padStart(5)}] | ` + cells.slice(i, i + 4).map(c => c.padEnd(w)).join(' | ') + ' |');
  }
  const lyr = $('lyrics').value.trim();
  if (lyr) { lines.push(''); lines.push('--- 歌詞メモ ---'); lines.push(lyr); }
  if (song.tab && song.tab.slots && song.tab.slots.some(s => slotNotes(s).length)) {
    lines.push('');
    lines.push(exportTabText().replace(/\s+$/, ''));
  }
  return lines.join('\n');
}
function exportTabText() {
  return exportTabAscii(song, {
    title: $('songName').value.trim() || song.name || '無題',
    show,
  });
}
$('btnExport').onclick = () => { $('expText').value = exportText(); $('expModal').hidden = false; };
$('expClose').onclick = () => $('expModal').hidden = true;
$('expCopy').onclick = async () => {
  try { await navigator.clipboard.writeText($('expText').value); toast('コピーしました'); }
  catch { const t = $('expText'); t.removeAttribute('readonly'); t.select(); document.execCommand('copy'); t.setAttribute('readonly', ''); toast('コピーしました'); }
};
$('expShare').onclick = async () => {
  if (navigator.share) { try { await navigator.share({ title: $('songName').value || 'コード譜', text: $('expText').value }); } catch {} }
  else toast('共有に対応していません');
};
$('expDl').onclick = () => {
  const blob = new Blob([$('expText').value], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = ($('songName').value.trim() || 'chords') + '.txt';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
};

// ---------- TAB sheet ----------
function applyViewDom() {
  const chords = view !== 'tab';
  $('chordPane').hidden = !chords;
  $('tabPane').hidden = chords;
  const diagrams = $('diagramsCard');
  if (diagrams) diagrams.hidden = !chords;
  $('viewChords').classList.toggle('on', chords);
  $('viewTab').classList.toggle('on', !chords);
  $('viewChords').setAttribute('aria-selected', chords ? 'true' : 'false');
  $('viewTab').setAttribute('aria-selected', chords ? 'false' : 'true');
}
function setView(next) {
  if (!song) return;
  view = next === 'tab' ? 'tab' : 'chords';
  applyViewDom();
  if (view === 'tab') {
    renderTab();
    lastTab = -1;
    if (!song.tab && (audioMono || audioBlob) && !tabRunning) startTabTranscription();
    else highlightTab($('audio').currentTime || 0);
  } else tick();
}
function tabPitchName(midi) {
  const names = viewFlats() ? NOTE_FLAT : NOTE_SHARP;
  const n = ((Math.round(midi) % 12) + 12) % 12;
  return names[n] + (Math.floor(Math.round(midi) / 12) - 1);
}
function ensureTabGrid() {
  const div = song.tab.division || 2;
  const need = Math.max(0, song.bounds.length - 1) * div;
  if (!song.tab.slots) song.tab.slots = [];
  while (song.tab.slots.length < need) song.tab.slots.push(null);
}
async function ensureMono() {
  if (audioMono) return audioMono;
  if (!audioBlob) return null;
  progress('音声を準備中…', 0.04);
  const ab = await audioBlob.arrayBuffer();
  const buf = await decode(ab.slice(0));
  audioMono = await toMono(buf);
  return audioMono;
}
function noteTabProgress(text, p) {
  progress(text, p);
  const el = $('tabStatus');
  if (el) el.textContent = text;
}
async function startTabTranscription() {
  if (!song || tabRunning) return;
  const hasNotes = song.tab && song.tab.slots && song.tab.slots.some(s => slotNotes(s).length);
  if (hasNotes && !confirm('採譜し直すと、タブ譜の手直しは消えます。続けますか？')) return;
  let x;
  try { x = await ensureMono(); }
  catch (e) { console.error(e); toast('音声を読み直せませんでした'); $('progress').hidden = true; return; }
  if (!x) {
    $('tabStatus').textContent = 'この曲は音声が保存されていないため、自動採譜はできません。';
    toast('音声がないため採譜できません');
    return;
  }
  tabRunning = true;
  $('btnTranscribe').disabled = true;
  try {
    noteTabProgress('タブ譜を作成中…', 0.06);
    const opts = { bounds: song.bounds, bpm: song.bpm, transpose: song.transpose || 0, capo: song.capo || 0 };
    const result = await runWorker(
      { cmd: 'tab', x, sr: TARGET_SR, ...opts },
      async () => {
        const { transcribeTabAuto } = await import('./basicPitchTab.js');
        return transcribeTabAuto(x, TARGET_SR, { ...opts, onProgress: noteTabProgress });
      },
      noteTabProgress
    );
    song.tab = { division: result.division || 2, slots: result.slots || [], engine: result.engine || 'yin' };
    ensureTabGrid();
    try {
      await ensureAudioFeat();
      song.chordSource = defaultChordSource();
      refreshNoteChords({ apply: true });
    } catch (err) { console.warn(err); }
    const n = song.tab.slots.reduce((s, slot) => s + slotNotes(slot).length, 0);
    const grid = song.tab.division === 4 ? '16分' : '8分';
    const how = result.engine === 'basic-pitch' ? 'モデル採譜' : '従来の単音採譜';
    $('tabStatus').textContent = n
      ? `${n}音を採譜しました（${grid}グリッド・${how}）。マスをタップして直せます。`
      : '音符が検出されませんでした。空いているマスから音符を追加できます。';
    renderTab();
    if (song.saved) saveQuiet();
    toast(n ? 'タブ譜を作成しました' : 'メロディが検出されませんでした');
  } catch (e) {
    console.error(e);
    toast('タブ譜の作成に失敗しました');
    $('tabStatus').textContent = '採譜に失敗しました。もう一度試してください。';
  } finally {
    tabRunning = false;
    $('btnTranscribe').disabled = false;
    $('progress').hidden = true;
  }
}
function renderTab() {
  const box = $('tabSheet');
  if (!box || !song) return;
  const prev = lastTab;
  box.innerHTML = '';
  tabCells = [];
  const btn = $('btnTranscribe');
  const canAudio = !!(audioMono || audioBlob);
  btn.hidden = !canAudio;
  btn.textContent = song.tab ? '採譜し直す' : 'タブ譜を起こす';
  if (!song.tab) {
    $('tabStatus').textContent = canAudio
      ? 'タブ譜はまだありません。「タブ譜を起こす」を押すと、読み込んだ音源からメロディを採譜します。'
      : 'この曲は音声が保存されていないため、自動採譜はできません。';
    return;
  }
  ensureTabGrid();
  const div = song.tab.division || 2;
  const nBeats = Math.max(0, song.bounds.length - 1);
  const bars = trimTabBars(song, measureSpans(nBeats, song.downbeatIndex || 0, song.meter || 4));
  const nNotes = song.tab.slots.reduce((s, slot) => s + slotNotes(slot).length, 0);
  if (!tabRunning) {
    const grid = div === 4 ? '16分' : '8分';
    const base = `${grid}グリッド・${nNotes}音。数字をタップしてフレットや弦を変えられます。`;
    const cur = $('tabStatus').textContent || '';
    if (!/採譜しました|検出されません|失敗しました/.test(cur)) $('tabStatus').textContent = base;
  }
  if (!bars.length) {
    box.innerHTML = '<p class="hint">表示できる小節がありません。</p>';
    return;
  }
  const per = barsPerRow(div, window.innerWidth || 390);
  const opts = { capo: song.capo || 0, transpose: song.transpose || 0 };
  for (let li = 0; li < bars.length; li += per) {
    const line = document.createElement('div');
    line.className = 'tabline';
    const grid = document.createElement('div');
    grid.className = 'tabbars cols' + per;
    for (let bi = li; bi < Math.min(bars.length, li + per); bi++) {
      const [a, b] = bars[bi];
      const cols = [];
      for (let beat = Math.max(0, a); beat < Math.min(b, nBeats); beat++) {
        for (let s = 0; s < div; s++) cols.push(beat * div + s);
      }
      if (!cols.length) continue;
      const bar = document.createElement('div');
      bar.className = 'tabbar';
      const startBeat = Math.max(0, Math.min(a, song.bounds.length - 2));
      const tSeek = song.bounds[Math.max(0, startBeat)] || 0;
      const names = [];
      for (let i = Math.max(0, a); i < Math.min(song.labels.length, b); i++) {
        const lab = song.labels[i];
        if (!lab || lab === 'N') continue;
        const nm = show(lab);
        if (nm && names[names.length - 1] !== nm) names.push(nm);
      }
      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'tabhead';
      head.innerHTML = `<span class="bnum">${bi + 1}</span><span class="btime">${fmtTime(tSeek)}</span><span class="bch">${esc(names.join(' ') || '–')}</span>`;
      head.setAttribute('aria-label', `${bi + 1}小節 ${fmtTime(tSeek)} ${names.join(' ')} ここから再生`);
      head.onclick = () => seek(tSeek);
      bar.appendChild(head);
      const staff = document.createElement('div');
      staff.className = 'tabstaff';
      for (let string = 1; string <= 6; string++) {
        const row = document.createElement('div');
        row.className = 'tabrow';
        const lab = document.createElement('span');
        lab.className = 'tablab';
        lab.textContent = TAB_LABELS[string - 1];
        row.appendChild(lab);
        const slots = document.createElement('div');
        slots.className = 'tabslots';
        slots.style.gridTemplateColumns = `repeat(${cols.length}, minmax(0, 1fr))`;
        for (const index of cols) {
          const slot = song.tab.slots[index];
          const cell = document.createElement('button');
          cell.type = 'button';
          cell.className = 'tabcell';
          cell.dataset.i = String(index);
          if (index % div === 0) cell.classList.add('beat');
          const fret = slot ? soundingFretOnString(slot, string, opts) : null;
          const onString = fret != null && fret >= 0 && fret <= 24;
          let orphan = false;
          const notesHere = slotNotes(slot);
          if (notesHere.length && !onString) {
            const anyPlayable = notesHere.some(n => {
              const f = n.string ? soundingFret(n, opts) : null;
              return f != null && f >= 0 && f <= 24;
            });
            orphan = string === 3 && !anyPlayable;
          }
          const occupied = notesHere.length > 0;
          if (onString) {
            cell.classList.add('has');
            const sp = document.createElement('span');
            sp.textContent = String(fret);
            cell.appendChild(sp);
            cell.setAttribute('aria-label', `${STR_JA[string]} ${fret === 0 ? '開放' : fret + 'フレット'}`);
          } else if (orphan) {
            cell.classList.add('has', 'bad');
            const sp = document.createElement('span');
            sp.textContent = '?';
            cell.appendChild(sp);
            cell.setAttribute('aria-label', 'この音は今のカポでは届きません');
          } else if (occupied) {
            cell.classList.add('empty');
            cell.setAttribute('aria-label', 'この拍の音を編集');
          } else {
            cell.classList.add('empty', 'rest');
            cell.setAttribute('aria-label', '空のマスに音符を追加');
          }
          const idx = index;
          const tapped = string;
          cell.onclick = () => openTabEditor(idx, tapped);
          slots.appendChild(cell);
          tabCells.push({ index, el: cell, line, bar });
        }
        row.appendChild(slots);
        staff.appendChild(row);
      }
      bar.appendChild(staff);
      grid.appendChild(bar);
    }
    line.appendChild(grid);
    box.appendChild(line);
  }
  if (prev >= 0) {
    lastTab = -1;
    for (const c of tabCells) if (c.index === prev) { c.el.classList.add('on'); c.bar.classList.add('on'); lastTab = prev; }
  }
}
function highlightTab(t) {
  if (!song || !song.tab || view !== 'tab') return;
  const bi = beatAt(t);
  const b0 = song.bounds[bi];
  const b1 = song.bounds[bi + 1];
  const div = song.tab.division || 2;
  let sub = 0;
  if (b1 > b0) {
    sub = Math.floor(((t - b0) / (b1 - b0)) * div);
    if (sub < 0) sub = 0;
    if (sub >= div) sub = div - 1;
  }
  const idx = bi * div + sub;
  if (idx !== lastTab) {
    for (const c of tabCells) c.el.classList.toggle('on', c.index === idx);
    document.querySelectorAll('#tabSheet .tabbar.on').forEach(el => el.classList.remove('on'));
    const hit = tabCells.find(c => c.index === idx);
    if (hit) hit.bar.classList.add('on');
    lastTab = idx;
    placedTab = -1;
  }
  // Same follow rules as the chord sheet: one placement per column, and only
  // while audio is actually playing, so a paused tick cannot skip the scroll.
  if (idx >= 0 && idx !== placedTab && $('follow').checked && !$('audio').paused) {
    const hit = tabCells.find(c => c.index === idx);
    if (hit && placeActive(hit.line) !== false) placedTab = idx;
  }
}
let tabEdit = null;
function editorOpts() { return { capo: song.capo || 0, transpose: song.transpose || 0 }; }
function openTabEditor(index, tappedString) {
  if (!song || !song.tab) return;
  const opts = editorOpts();
  const slot = song.tab.slots[index];
  const notes = slotNotes(slot);
  let string = tappedString || 1;
  let fret = 0;
  const onTapped = notes.find(n => n.string === string);
  let isNew = !onTapped;
  if (onTapped) {
    const current = onTapped.string ? soundingFret(onTapped, opts) : null;
    if (onTapped.string && current != null && current >= 0 && current <= 24) {
      string = onTapped.string;
      fret = current;
    } else {
      const alts = positionsFor(onTapped.midi, { ...opts, maxFret: 24 });
      if (alts.length) { string = alts[0].string; fret = alts[0].fret; }
    }
    isNew = false;
  } else if (!notes.length) {
    for (let i = index - 1; i >= 0; i--) {
      const prevNotes = slotNotes(song.tab.slots[i]);
      if (!prevNotes.length) continue;
      const prev = prevNotes[0];
      const alts = positionsFor(prev.midi, { ...opts, maxFret: 24 });
      const same = alts.find(p => p.string === string);
      if (same) fret = same.fret;
      else if (alts[0]) { string = alts[0].string; fret = alts[0].fret; }
      break;
    }
  }
  tabEdit = { index, string, fret, isNew };
  paintTabEditor();
  $('tabModal').hidden = false;
}
function paintTabEditor() {
  if (!tabEdit) return;
  const { index, string, fret, isNew } = tabEdit;
  const opts = editorOpts();
  const div = song.tab.division || 2;
  const beat = Math.floor(index / div);
  $('tabEditTitle').textContent = isNew ? '音符を追加' : 'タブを編集';
  const midi = concertMidi(string, fret, opts);
  $('tabEditInfo').textContent = `${fmtTime(song.bounds[beat] || 0)} ・ ${STR_JA[string]} ・ ${fret === 0 ? '開放' : fret + 'フレット'} ・ ${tabPitchName(midi)}`;
  $('fretInput').value = String(fret);
  $('tabDelete').hidden = !!isNew;
  const quick = $('fretQuick');
  quick.innerHTML = '';
  for (let f = 0; f <= 12; f++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = String(f);
    if (f === fret) b.className = 'on';
    b.setAttribute('aria-label', f === 0 ? '開放' : f + 'フレット');
    b.onclick = () => setEditorFret(f);
    quick.appendChild(b);
  }
  const moves = $('tabMoves');
  moves.innerHTML = '';
  const alts = positionsFor(midi, { ...opts, maxFret: 24 }).filter(p => p.string !== string);
  if (!alts.length) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = '同じ音程で弾ける他の弦はありません。';
    moves.appendChild(p);
  } else {
    for (const p of alts) {
      const b = document.createElement('button');
      b.type = 'button';
      const label = p.fret === 0 ? '開放' : p.fret + 'フレット';
      b.textContent = `${STR_JA[p.string]} ・ ${label}`;
      b.onclick = () => {
        tabEdit.string = p.string;
        tabEdit.fret = p.fret;
        tabEdit.isNew = false;
        commitTabEdit();
        paintTabEditor();
      };
      moves.appendChild(b);
    }
  }
}
function setEditorFret(f) {
  if (!tabEdit) return;
  const n = Math.max(0, Math.min(24, f | 0));
  tabEdit.fret = n;
  tabEdit.isNew = false;
  commitTabEdit();
  paintTabEditor();
}
function readEditorFret() {
  const v = parseInt($('fretInput').value, 10);
  if (!Number.isFinite(v)) return null;
  return Math.max(0, Math.min(24, v));
}
function commitTabEdit() {
  if (!tabEdit || !song.tab) return;
  const fret = tabEdit.fret;
  const midi = concertMidi(tabEdit.string, fret, editorOpts());
  const prev = slotNotes(song.tab.slots[tabEdit.index]).filter(n => n.string !== tabEdit.string);
  prev.push({ midi, string: tabEdit.string, lock: true });
  song.tab.slots[tabEdit.index] = packSlot(prev);
  const keep = tabEdit.index;
  refreshNoteChords({ apply: song.chordSource !== 'audio' });
  renderTab();
  lastTab = -1;
  highlightTab($('audio').currentTime || 0);
  if (lastTab < 0) {
    for (const c of tabCells) if (c.index === keep) c.el.classList.add('on');
  }
  if (song.saved) saveQuiet();
}
$('viewChords').onclick = () => setView('chords');
$('viewTab').onclick = () => setView('tab');
$('btnTranscribe').onclick = () => startTabTranscription();
$('btnNotesToChords').onclick = () => estimateChordsFromTab();
$('btnTabExport').onclick = () => {
  if (!song || !song.tab) { toast('まだタブ譜がありません'); return; }
  $('expText').value = exportTabText();
  $('expModal').hidden = false;
};
$('fretDown').onclick = () => { if (tabEdit) setEditorFret(tabEdit.fret - 1); };
$('fretUp').onclick = () => { if (tabEdit) setEditorFret(tabEdit.fret + 1); };
$('fretInput').addEventListener('change', () => {
  if (!tabEdit || $('tabModal').hidden) return;
  const v = readEditorFret();
  if (v == null) { toast('フレットは0〜24の整数です'); paintTabEditor(); return; }
  setEditorFret(v);
});
$('tabApply').onclick = () => {
  if (!tabEdit) return;
  const v = readEditorFret();
  if (v == null) { toast('フレットは0〜24の整数です'); return; }
  tabEdit.fret = v;
  tabEdit.isNew = false;
  commitTabEdit();
  $('tabModal').hidden = true;
};
$('tabCancel').onclick = () => { $('tabModal').hidden = true; };
$('tabDelete').onclick = () => {
  if (!tabEdit || !song.tab) return;
  const remain = slotNotes(song.tab.slots[tabEdit.index]).filter(n => n.string !== tabEdit.string);
  song.tab.slots[tabEdit.index] = packSlot(remain);
  $('tabModal').hidden = true;
  refreshNoteChords({ apply: song.chordSource !== 'audio' });
  renderTab();
  if (song.saved) saveQuiet();
};
$('tabModal').addEventListener('click', (e) => { if (e.target === $('tabModal')) $('tabModal').hidden = true; });
let tabResize = 0;
window.addEventListener('resize', () => {
  if (view !== 'tab' || !song || !song.tab) return;
  clearTimeout(tabResize);
  tabResize = setTimeout(() => { renderTab(); lastTab = -1; highlightTab($('audio').currentTime || 0); }, 150);
});

// ---------- service worker ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
// expose for debugging/tests
window.__chordapp = { get song() { return song; }, exportText, exportTabText, processAudio, decode, setSong, refreshNoteChords, estimateChordsFromTab };
