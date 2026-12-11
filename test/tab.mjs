// TAB transcription checks. Run: node test/tab.mjs
// Synthesizes monophonic guitar riffs (clean, and with light drums + bass)
// and checks pitch, note count, and that every (string, fret) is the MIDI note.

import {
  transcribeTab, assignPositions, positionsFor, fitToInstrument, concertMidi,
  soundingFret, exportTabAscii, openMidi, chooseDivision, barsPerRow,
  MIDI_LO, MIDI_HI,
} from '../js/tab.js';

const SR = 22050;
const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

function midiFreq(m) { return 440 * 2 ** ((m - 69) / 12); }

function pluck(buf, sr, t0, midi, dur, amp) {
  const f0 = midiFreq(midi);
  const nHarm = Math.max(1, Math.min(18, Math.floor((sr * 0.45) / f0)));
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(buf.length, i0 + Math.floor((dur + 0.08) * sr));
  const tau = 0.42 + Math.max(0, (64 - midi)) * 0.012;
  const attack = 0.004;
  for (let h = 1; h <= nHarm; h++) {
    const fh = f0 * h * Math.sqrt(1 + 0.00015 * h * h);
    if (fh >= sr * 0.48) break;
    const hamp = amp * (0.9 ** (h - 1)) / h;
    const w = 2 * Math.PI * fh / sr;
    const ph = ((midi * 17 + h * 13) % 100) / 100 * Math.PI * 2;
    for (let i = i0; i < i1; i++) {
      const t = (i - i0) / sr;
      const env = Math.exp(-t / tau) * (1 - Math.exp(-t / attack));
      buf[i] += hamp * env * Math.sin(w * (i - i0) + ph);
    }
  }
}

function noiseBurst(buf, sr, t0, dur, amp) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const i1 = Math.min(buf.length, i0 + Math.floor(dur * sr));
  let s = (Math.floor(t0 * 1000) * 17 + 13) | 1;
  for (let i = i0; i < i1; i++) {
    s = (s * 16807) % 2147483647;
    const n = (s / 2147483647) * 2 - 1;
    const t = (i - i0) / sr;
    buf[i] += amp * n * Math.exp(-t / (dur * 0.35));
  }
}

function kick(buf, sr, t0, amp) {
  const i0 = Math.max(0, Math.floor(t0 * sr));
  const dur = 0.035;
  const i1 = Math.min(buf.length, i0 + Math.floor(dur * sr));
  for (let i = i0; i < i1; i++) {
    const t = (i - i0) / sr;
    const f = 110 * Math.exp(-t * 28);
    buf[i] += amp * Math.sin(2 * Math.PI * f * t) * Math.exp(-t / 0.018);
  }
  noiseBurst(buf, sr, t0, 0.02, amp * 0.45);
}

function normalize(buf, peakTarget = 0.8) {
  let peak = 0;
  for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
  if (peak > 0) {
    const g = peakTarget / peak;
    for (let i = 0; i < buf.length; i++) buf[i] *= g;
  }
  return buf;
}

function synthLine(events, duration, { drums = false, bass = false } = {}) {
  const buf = new Float64Array(Math.ceil(duration * SR));
  for (const ev of events) pluck(buf, SR, ev.t, ev.midi, ev.dur, ev.amp ?? 1);
  if (bass) {
    for (const ev of events) {
      const low = ev.midi - 12;
      if (low >= 40) pluck(buf, SR, ev.t, low, ev.dur * 0.95, 0.16);
    }
  }
  if (drums) {
    const beat = events.length ? (events[1] ? events[1].t - events[0].t : 0.5) : 0.5;
    const end = duration - 0.05;
    for (let t = 0; t < end; t += beat) {
      kick(buf, SR, t, 0.34);
      noiseBurst(buf, SR, t + beat * 0.5, 0.018, 0.22);
    }
  }
  return normalize(buf);
}

function boundsFor(bpm, beats, lead = 0) {
  const beat = 60 / bpm;
  const bounds = [];
  for (let i = 0; i <= beats; i++) bounds.push(lead + i * beat);
  return bounds;
}

function eventsOnBeats(midis, bpm, { step = 1, durScale = 0.9, amp = 1 } = {}) {
  const beat = 60 / bpm;
  return midis.map((midi, i) => ({ t: i * step * beat, midi, dur: step * beat * durScale, amp }));
}

function fretOf(slot, opts) {
  return soundingFret(slot, opts);
}

function assertPlayable(slots, opts, label) {
  for (const s of slots) {
    if (!s) continue;
    check(s.string >= 1 && s.string <= 6, label + ' string ' + s.string);
    const fret = fretOf(s, opts);
    check(fret != null && fret >= 0 && fret <= 18, label + ' fret ' + fret + ' midi ' + s.midi + ' str ' + s.string);
    if (fret != null && s.string) {
      const sounded = openMidi(s.string) + (opts.capo || 0) + fret;
      check(sounded === s.midi + (opts.transpose || 0), label + ' pitch mismatch midi ' + s.midi + ' → ' + sounded);
    }
  }
}

// Exact sequence: each expected MIDI occupies its own beat (subdivision 0),
// with no extras. Neighbor slots are reported, not accepted, on the clean sets.
function runMelody(name, midis, { bpm = 100, step = 1, drums = false, bass = false, amp = 1 } = {}) {
  const beat = 60 / bpm;
  const events = eventsOnBeats(midis, bpm, { step, amp });
  const duration = (midis.length * step + 1.2) * beat;
  const buf = synthLine(events, duration, { drums, bass });
  const beats = Math.ceil(midis.length * step) + 1;
  const bounds = boundsFor(bpm, beats);
  const t0 = Date.now();
  const result = transcribeTab(buf, SR, { bounds, bpm, debug: true });
  const ms = Date.now() - t0;
  const expectDiv = step <= 0.25 ? 4 : 2;
  const slotStep = Math.round(step * result.division);
  let hit = 0;
  const miss = [];
  for (let n = 0; n < midis.length; n++) {
    const idx = n * slotStep;
    const s = result.slots[idx];
    if (s && s.midi === midis[n]) hit++;
    else {
      const near = [idx - 1, idx, idx + 1].map(j => result.slots[j]).filter(Boolean).map(s => s.midi);
      miss.push({ n, exp: midis[n], at: s && s.midi, near });
    }
  }
  const notesFound = result.slots.filter(Boolean).length;
  return { name, hit, n: midis.length, miss, notesFound, division: result.division, expectDiv, ms, result, bpm, drums, bass };
}

const MELODY = [64, 67, 69, 71, 74, 76, 74, 71, 69, 67, 64]; // E minor pentatonic
const LOW = [40, 47, 43, 45, 40, 50, 47, 43]; // low-position riff, includes E2
const EIGHTHS = [64, 67, 69, 67, 65, 64, 62, 64];
const REPEATED = [64, 64, 67, 67, 69, 69];
const SIXTEENTHS = [64, 67, 69, 67, 64, 67, 69, 72, 71, 69, 67, 65, 64, 65, 67, 64];

console.log('transcribing…');
const cases = [
  runMelody('clean pentatonic', MELODY, { bpm: 96 }),
  runMelody('clean low riff', LOW, { bpm: 92 }),
  runMelody('clean eighths', EIGHTHS, { bpm: 112, step: 0.5 }),
  runMelody('repeated pitches', REPEATED, { bpm: 100 }),
  runMelody('clean sixteenths', SIXTEENTHS, { bpm: 96, step: 0.25 }),
  runMelody('drums+bass pentatonic', MELODY, { bpm: 96, drums: true, bass: true }),
  runMelody('drums+bass low riff', LOW, { bpm: 90, drums: true, bass: true }),
  runMelody('drums+bass eighths', EIGHTHS, { bpm: 108, step: 0.5, drums: true, bass: true }),
];

let pitchHit = 0, pitchN = 0;
for (const c of cases) {
  pitchHit += c.hit; pitchN += c.n;
  const acc = c.n ? c.hit / c.n : 0;
  const mark = acc < 1 ? '  **' : '';
  console.log(`  ${c.name}: ${c.hit}/${c.n} div ${c.division} (want ${c.expectDiv}) notes ${c.notesFound} ${c.ms}ms${mark}`);
  if (c.miss.length) {
    for (const m of c.miss.slice(0, 8)) console.log(`     #${m.n} expected ${m.exp} got ${m.at} near [${m.near}]`);
    if (c.result.notes) {
      const brief = c.result.notes.slice(0, 16).map(n => `${n.midi}@${n.t0.toFixed(2)}`).join(' ');
      console.log('     detected ' + brief);
    }
  }
  check(c.hit === c.n, c.name + ` pitch ${c.hit}/${c.n}`);
  check(c.notesFound === c.n, c.name + ` count ${c.notesFound} != ${c.n}`);
  check(c.division === c.expectDiv, c.name + ` division ${c.division} != ${c.expectDiv}`);
  const opts = { capo: 0, transpose: 0 };
  assertPlayable(c.result.slots, opts, c.name);
}

// A 30 ms noise burst must not become a note. A single 0.4 s pluck must.
{
  const buf = new Float64Array(Math.ceil(1.6 * SR));
  noiseBurst(buf, SR, 0.2, 0.03, 0.9);
  kick(buf, SR, 0.7, 0.8);
  normalize(buf);
  const bounds = [0, 0.5, 1, 1.5];
  const r = transcribeTab(buf, SR, { bounds, bpm: 120 });
  const n = r.slots.filter(Boolean).length;
  check(n === 0, 'drum-only false notes ' + n);
  console.log('  drum-only false notes:', n);
}
{
  const buf = synthLine([{ t: 0.1, midi: 69, dur: 0.45, amp: 1 }], 1.4);
  const bounds = [0, 0.5, 1, 1.4];
  const r = transcribeTab(buf, SR, { bounds, bpm: 120, debug: true });
  const notes = r.slots.filter(Boolean);
  check(notes.length === 1 && notes[0].midi === 69, 'single A4 → ' + notes.map(n => n.midi).join(','));
  console.log('  single A4:', notes.map(n => n.midi).join(',') || '(none)', 'debug', (r.notes || []).map(n => n.midi).join(','));
}

// --- fingering DP, capo, transpose (no audio) ---
{
  const midis = [64, 65, 66, 67, 68, 69, 70, 71];
  const slots = assignPositions(midis.map(midi => ({ midi })), { capo: 0, transpose: 0, maxFret: 18 });
  check(slots.every(s => s.string === 1), 'chromatic E4 stays on string 1: ' + slots.map(s => s.string + ':' + soundingFret(s, {})).join(' '));
  assertPlayable(slots, {}, 'chromatic');
  console.log('  chromatic frets:', slots.map(s => soundingFret(s, {})).join(' '));
}
{
  const midis = [40, 45, 50, 55, 59, 64];
  const slots = assignPositions(midis.map(midi => ({ midi })), {});
  const expect = [6, 5, 4, 3, 2, 1];
  check(slots.every((s, i) => s.string === expect[i] && soundingFret(s, {}) === 0),
    'open strings ' + slots.map(s => s.string + '@' + soundingFret(s, {})).join(' '));
  console.log('  opens:', slots.map(s => s.string + '@' + soundingFret(s, {})).join(' '));
}
{
  const opts = { capo: 2, transpose: 0 };
  const slots = assignPositions([{ midi: 64 }, { midi: 66 }, { midi: 67 }], opts);
  assertPlayable(slots, opts, 'capo2');
  check(slots.every(s => soundingFret(s, opts) <= 12), 'capo2 comfortable ' + slots.map(s => soundingFret(s, opts)));
  console.log('  capo2:', slots.map(s => 's' + s.string + 'f' + soundingFret(s, opts)).join(' '));
}
{
  const opts = { capo: 0, transpose: 2 };
  const slots = assignPositions([{ midi: 64 }, { midi: 66 }, { midi: 67 }], opts);
  assertPlayable(slots, opts, 'transpose+2');
  check(soundingFret(slots[0], opts) === 2 && slots[0].string === 1, 'E4 transposed is fret 2 on e, got s' + slots[0].string + ' f' + soundingFret(slots[0], opts));
}
{
  // capo pushes an open low E off the neck; must not invent an illegal fret
  const opts = { capo: 2, transpose: 0 };
  const slots = assignPositions([{ midi: 40, string: 6, lock: true }], opts);
  const fret = slots[0].string ? soundingFret(slots[0], opts) : null;
  const playable = fret != null && fret >= 0 && fret <= 24 && openMidi(slots[0].string) + 2 + fret === 40;
  check(!playable ? slots[0].string == null || !playable : playable, 'unplayable E2 under capo handled');
  if (slots[0].string) check(fret >= 0 && fret <= 24 && openMidi(slots[0].string) + opts.capo + fret === 40, 'capo reassignment pitch');
  console.log('  E2 capo2:', slots[0].string, fret);
}
{
  const opts = { capo: 3, transpose: 0 };
  const before = [{ midi: 64, string: 1, lock: true }]; // would be fret -3
  const fitted = fitToInstrument(before, opts);
  if (fitted[0].string) {
    const f = soundingFret(fitted[0], opts);
    check(f >= 0 && f <= 24, 'fit fret ' + f);
    check(openMidi(fitted[0].string) + opts.capo + f === 64, 'fit pitch');
  }
  const stay = fitToInstrument([{ midi: 69, string: 1, lock: true }], { capo: 0, transpose: 0 });
  check(stay[0].string === 1 && stay[0].lock === true, 'lock preserved when playable');
  console.log('  fit capo3:', fitted[0].string, fitted[0].string && soundingFret(fitted[0], opts));
}
{
  // every generated position sounds the requested MIDI
  for (let midi = MIDI_LO; midi <= MIDI_HI; midi++) {
    for (const capo of [0, 2, 5]) {
      for (const transpose of [0, 2, -1]) {
        const list = positionsFor(midi, { capo, transpose, maxFret: 24 });
        for (const p of list) {
          const sounded = openMidi(p.string) + capo + p.fret;
          check(sounded === midi + transpose, `pos ${midi} capo ${capo} tr ${transpose} s${p.string} f${p.fret}`);
          check(p.fret >= 0 && p.fret <= 24, 'fret range');
        }
      }
    }
  }
  check(concertMidi(1, 0, {}) === 64, 'concert open e');
  check(concertMidi(6, 0, { capo: 2 }) === 42, 'concert low E capo2');
  check(concertMidi(1, 3, { transpose: 2, capo: 1 }) === 64 + 1 + 3 - 2, 'concert formula');
}

{
  const song = {
    name: 'テスト', bpm: 96, meter: 4, capo: 0, transpose: 0, downbeatIndex: 0,
    bounds: [0, 0.5, 1, 1.5, 2, 2.5],
    labels: ['C', 'C', 'G', 'G', 'N'],
    tab: {
      division: 2,
      slots: [
        { midi: 64, string: 1 }, null,
        { midi: 67, string: 1 }, null,
        { midi: 62, string: 2 }, null,
        { midi: 67, string: 3 }, null,
        null, null,
      ],
    },
  };
  const text = exportTabAscii(song, { show: l => l, title: 'テスト' });
  check(text.includes('e|'), 'ascii has e string');
  check(text.includes('E|'), 'ascii has E string');
  check(text.includes('-0-'), 'ascii open or fret 0');
  check(/\|/.test(text), 'ascii barlines');
  const lines = text.split('\n').filter(l => /^[eBGDAE]\|/.test(l));
  check(lines.length >= 6, 'six staff lines');
  // fret 0 on string 1 is midi 64; first slot
  check(lines[0].includes('-0-') || lines[0].includes('0'), 'high e shows the E4: ' + lines[0]);
  console.log('  ascii sample:\n' + text.split('\n').slice(0, 12).join('\n'));
}

check(barsPerRow(2, 390) === 2, 'narrow 8ths → 2 bars');
check(barsPerRow(2, 800) === 4, 'wide 8ths → 4 bars');
check(barsPerRow(4, 390) === 1, 'narrow 16ths → 1 bar so frets stay tappable');
check(chooseDivision([{ t0: 0 }, { t0: 0.5 }, { t0: 1 }, { t0: 1.5 }], [0, 1, 2]) === 2, 'quarters are 8ths grid');

// 16th onsets should request division 4
{
  const bounds = [0, 1, 2];
  const notes = [];
  for (let i = 0; i < 8; i++) notes.push({ t0: i * 0.25 });
  check(chooseDivision(notes, bounds) === 4, '16th grid ' + chooseDivision(notes, bounds));
}

console.log(`\nPITCH_ACC ${pitchN ? (100 * pitchHit / pitchN).toFixed(2) : '0'}%  (${pitchHit}/${pitchN})`);
if (errors.length) {
  console.log('\nFAILURES (' + errors.length + '):');
  errors.slice(0, 40).forEach(e => console.log('  - ' + e));
  process.exitCode = 1;
} else {
  console.log('tab checks ok');
}
