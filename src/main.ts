import './style.css';
import { Engine, type RecordSession } from './audio/engine';
import { MODES, PPQ, type InputMode } from './core/config';
import { songToMidi } from './core/midi';
import { encodeWav, noteRefs, slug, type TakeFile, type TakeNoteRef } from './core/takefile';
import { createSong, sectionTicks, type Grid, type Note, type Song, type Track } from './core/model';
import { migrateSong, parseSongFile, SongFileError, songFileName, songFileText } from './core/songfile';
import {
  changeMode,
  degreeOf,
  detectKey,
  keyName,
  MODE_NAMES,
  MODE_ORDER,
  snapToScale,
  spellPitch,
  spellScale,
  transposeNotes,
  unsnap,
  type Key,
  type KeyResult,
  type Mode,
} from './core/theory';
import * as db from './store/db';
import { GRID_LABELS, GRID_TICKS, quantizeTake, type ConcreteGrid } from './core/quantize';
import { rawToTake } from './core/take';
import { isVoiced, transcribe } from './core/transcribe';
import { clamp, hzToMidi, median, newId, noteName } from './core/util';
import { PianoRoll } from './ui/pianoroll';

// Reveal the app before the canvas measures itself (see the boot note in index.html).
document.documentElement.classList.add('ready');

const STORE_KEY = 'siffle:song'; // the open song, mirrored here so the app starts without waiting
const PREFS_KEY = 'siffle:prefs';
const BACKUPS_KEY = 'siffle:backups'; // song id → when it was last saved as a file

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const app = document.querySelector<HTMLElement>('.app')!;
const statusEl = $<HTMLParagraphElement>('status');

// --- state ---------------------------------------------------------------

let song: Song = load() ?? createSong();
// Key detection (plan section 6): rerun after every change; the user's choice is final.
let keyResult: KeyResult | null = null;
let mode: InputMode = (loadPrefs().mode as InputMode) in MODES ? (loadPrefs().mode as InputMode) : 'whistle';
let lastGrid: ConcreteGrid | null = null;
const undoStack: string[] = [];
const engine = new Engine();
const LATENCY_KEY = 'siffle:latency';

// Timing calibration: the delay heard in the last count-in whose clicks were
// clear. Used for takes where the clicks cannot be heard (headphones, noise).
function loadLatency(): number | null {
  try {
    const v = JSON.parse(localStorage.getItem(LATENCY_KEY) ?? 'null');
    return typeof v?.sec === 'number' && v.sec >= 0 && v.sec < 1 ? v.sec : null;
  } catch {
    return null;
  }
}
function saveLatency(sec: number): void {
  try {
    localStorage.setItem(LATENCY_KEY, JSON.stringify({ sec, at: new Date().toISOString() }));
  } catch {
    /* ignore */
  }
}
engine.calibratedOffsetSec = loadLatency();
let playback: ReturnType<Engine['play']> | null = null;
let session: RecordSession | null = null;
let playRaf = 0;
let starting = false; // a recording is being set up (mic permission, worklet)
let startedAt = 0; // performance.now() when the current recording began

// Debug capture (plan section 12): ?debug=1 keeps the mic audio of the last take
// in memory so it can be saved as a test fixture. Off by default, never persisted.
const debug = new URLSearchParams(location.search).get('debug') === '1';
engine.debug = debug;
type LastTake = Omit<TakeFile, 'name' | 'savedAt' | 'headphones' | 'expected' | 'firstSample'>;
let lastTake: LastTake | null = null;

const section = () => song.sections[0];
const melody = (): Track => section().tracks[0];
const lengthTicks = () => sectionTicks(song, section());
const barTicks = () => song.timeSig[0] * PPQ * (4 / song.timeSig[1]);
const MAX_FREE_BARS = 64;
// "Until I stop": record open-ended, then size the section to the take.
let freeLength = !!loadPrefs().freeLength;
// While an open-ended take runs, the roll grows with the playhead.
let recordingTicks: number | null = null;

function load(): Song | null {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? migrateSong(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function loadPrefs(): { mode?: string; metro?: boolean; freeLength?: boolean; fold?: boolean } {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function saveLocal(): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(song));
  } catch {
    /* storage full or blocked: keep working in memory */
  }
}

function savePrefs(): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ mode, metro: metro.checked, freeLength, fold: roll.fold }));
  } catch {
    /* ignore */
  }
}

// --- song library (IndexedDB, plan section 10) -----------------------------

let dirty = false;
let dbTimer = 0;
const storedIds = new Set<string>();

/** Autosave: the open song right away to localStorage, to the library 1 s after the last change. */
function save(): void {
  saveLocal();
  dirty = true;
  window.clearTimeout(dbTimer);
  dbTimer = window.setTimeout(() => void flushDb(), 1000);
}

const isBlank = (s: Song) => s.title === 'Untitled' && s.sections.every((x) => x.tracks.every((t) => !t.notes.length));

async function flushDb(): Promise<void> {
  window.clearTimeout(dbTimer);
  if (!dirty) return;
  dirty = false;
  // an empty new song does not clutter the list until it has something in it
  if (isBlank(song) && !storedIds.has(song.id)) return;
  const copy = structuredClone(song);
  if (await db.putSong(copy)) storedIds.add(copy.id);
}

function loadBackups(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(BACKUPS_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

function noteBackup(id: string): void {
  try {
    localStorage.setItem(BACKUPS_KEY, JSON.stringify({ ...loadBackups(), [id]: new Date().toISOString() }));
  } catch {
    /* ignore */
  }
}

async function initLibrary(): Promise<void> {
  if (!(await db.available())) return;
  for (const m of await db.listSongs()) storedIds.add(m.id);
  // the song that was open (also the one from before the library existed)
  if (!storedIds.has(song.id) && !isBlank(song)) {
    if (await db.putSong(structuredClone(song))) storedIds.add(song.id);
  }
  // Ask the browser not to clear the songs. Safari in particular may drop
  // data of sites that are not on the home screen.
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* ignore */
  }
}

/** Every user action goes through here: one action = one undo step. */
function commit(change: () => void): void {
  undoStack.push(JSON.stringify(song));
  if (undoStack.length > 50) undoStack.shift();
  change();
  afterChange();
}

function afterChange(): void {
  updateKey();
  save();
  syncControls();
  roll.draw();
}

/** Detect the key from what was sung (snapped notes count at their original pitch). */
function updateKey(): void {
  const notes = melody().notes.map((n) => (n.snappedFrom === undefined ? n : { ...n, pitch: n.snappedFrom }));
  keyResult = notes.length ? detectKey(notes, { beatsPerBar: song.timeSig[0] }) : null;
  const top = keyResult?.candidates[0];
  if (top && !song.key.chosenByUser && (top.tonicPc !== song.key.tonicPc || top.mode !== song.key.mode)) {
    song.key = { tonicPc: top.tonicPc, mode: top.mode, chosenByUser: false };
  }
}

/** The key shown in the roll: none until there are notes or the user picked one. */
function shownKey(): Key | null {
  return melody().notes.length || song.key.chosenByUser ? song.key : null;
}

function pitchName(p: number): string {
  const k = shownKey();
  return k ? spellPitch(p, k) : noteName(p);
}

function undo(): void {
  const prev = undoStack.pop();
  if (!prev) return;
  song = JSON.parse(prev);
  roll.select(null);
  if (playback) restartPlayback();
  afterChange();
  say('Undone.');
}

function say(text: string, live = false): void {
  statusEl.textContent = text;
  statusEl.classList.toggle('live', live);
}

// --- piano roll ----------------------------------------------------------

const roll = new PianoRoll($<HTMLCanvasElement>('roll'), {
  getNotes: () => melody().notes,
  getLengthTicks: () => recordingTicks ?? lengthTicks(),
  getBeatsPerBar: () => song.timeSig[0],
  getKey: () => shownKey(),
  onAdd: (tick, pitch) => {
    commit(() => {
      const notes = melody().notes;
      const next = notes.filter((n) => n.startTick > tick).sort((a, b) => a.startTick - b.startTick)[0];
      const dur = Math.min(roll.newNoteTicks, (next?.startTick ?? lengthTicks()) - tick, lengthTicks() - tick);
      // adding inside an existing note splits it
      for (const n of notes) if (n.startTick < tick && n.startTick + n.durTick > tick) n.durTick = tick - n.startTick;
      const note: Note = { id: newId(), pitch, startTick: tick, durTick: Math.max(roll.snap, dur), vel: 90 };
      notes.push(note);
      sortNotes();
    });
    preview(pitch);
  },
  onMove: (id, tick, pitch) =>
    commit(() => {
      const n = find(id);
      if (!n) return;
      n.startTick = tick;
      n.pitch = pitch;
      n.durTick = Math.min(n.durTick, lengthTicks() - tick);
      delete n.raw;
      delete n.snappedFrom;
      sortNotes();
    }),
  onResize: (id, dur) =>
    commit(() => {
      const n = find(id);
      if (!n) return;
      n.durTick = dur;
      delete n.raw;
    }),
  onSelect: (id) => {
    $<HTMLButtonElement>('delete').disabled = !id;
    const n = id ? find(id) : undefined;
    $<HTMLButtonElement>('revertSnap').hidden = n?.snappedFrom === undefined;
    if (n) {
      const k = shownKey();
      let extra = 'Drag to move, drag the right edge to resize.';
      if (n.snappedFrom !== undefined) extra = `Snapped to the scale from ${pitchName(n.snappedFrom)}.`;
      else if (k && degreeOf(n.pitch, k) < 0) extra = `Outside ${keyName(k)}.`;
      say(`${pitchName(n.pitch)}, ${describeLength(n.durTick)}. ${extra}`);
    }
  },
  onPreview: (p) => preview(p),
});

function find(id: string): Note | undefined {
  return melody().notes.find((n) => n.id === id);
}

function sortNotes(): void {
  melody().notes.sort((a, b) => a.startTick - b.startTick);
}

function preview(pitch: number): void {
  if (!session) void engine.preview(pitch);
}

function describeLength(ticks: number): string {
  const names: Record<number, string> = {
    [PPQ * 4]: 'whole note',
    [PPQ * 3]: 'dotted half',
    [PPQ * 2]: 'half note',
    [PPQ * 1.5]: 'dotted quarter',
    [PPQ]: 'quarter note',
    [PPQ * 0.75]: 'dotted eighth',
    [PPQ / 2]: 'eighth note',
    [PPQ / 3]: 'triplet eighth',
    [PPQ / 4]: 'sixteenth note',
  };
  return names[ticks] ?? `${+(ticks / PPQ).toFixed(2)} beats`;
}

// --- controls ------------------------------------------------------------

const titleEl = $<HTMLInputElement>('title');
const barsEl = $<HTMLSelectElement>('bars');
const gridEl = $<HTMLSelectElement>('grid');
const metro = $<HTMLInputElement>('metro');
metro.checked = !!loadPrefs().metro;

function syncControls(): void {
  titleEl.value = song.title;
  $('bpm').textContent = String(song.tempoBpm);
  const bars = String(section().bars);
  if (!freeLength && ![...barsEl.options].some((o) => o.value === bars)) {
    // a length set by an open-ended take: show it as a choice
    const opt = new Option(`${bars} bars`, bars);
    barsEl.insertBefore(opt, barsEl.querySelector('option[value="free"]'));
  }
  barsEl.value = freeLength ? 'free' : bars;
  gridEl.value = melody().grid;
  for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
    b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  }
  $<HTMLButtonElement>('undo').disabled = undoStack.length === 0;
  const sel = roll.selectedId ? find(roll.selectedId) : undefined;
  if (roll.selectedId && !sel) roll.select(null);
  $<HTMLButtonElement>('delete').disabled = !sel;
  $<HTMLButtonElement>('revertSnap').hidden = sel?.snappedFrom === undefined;
  // key chip
  const k = shownKey();
  $('keyName').textContent = k ? keyName(k) : '–';
  $('keyBtn').classList.toggle('unsure', !!k && !song.key.chosenByUser && !!keyResult?.ambiguous);
  const foldBtn = $<HTMLButtonElement>('fold');
  foldBtn.hidden = !k;
  foldBtn.setAttribute('aria-pressed', String(roll.fold));
  if (keyDialog.open) renderKeyDialog();
  // Editing snaps to sixteenths, or to triplets when the take is in triplets.
  const g = melody().grid;
  const concrete: ConcreteGrid = g === 'auto' ? (lastGrid ?? 's') : g;
  roll.snap = concrete === 'et' ? GRID_TICKS.et : GRID_TICKS.s;
  roll.newNoteTicks = concrete === 'et' ? GRID_TICKS.et : GRID_TICKS.e;
}

titleEl.addEventListener('change', () => commit(() => (song.title = titleEl.value.trim() || 'Untitled')));
titleEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') titleEl.blur();
});

for (const b of document.querySelectorAll<HTMLButtonElement>('[data-mode]')) {
  b.addEventListener('click', () => {
    mode = b.dataset.mode as InputMode;
    savePrefs();
    syncControls();
  });
}

function setTempo(bpm: number): void {
  commit(() => (song.tempoBpm = clamp(Math.round(bpm), 40, 220)));
  if (playback) restartPlayback();
}

// hold to repeat
function repeatButton(el: HTMLElement, action: () => void): void {
  let timer = 0;
  let delay = 0;
  const stop = () => window.clearTimeout(timer);
  el.addEventListener('pointerdown', () => {
    action();
    delay = 400;
    const loop = () => {
      action();
      delay = Math.max(60, delay * 0.8);
      timer = window.setTimeout(loop, delay);
    };
    timer = window.setTimeout(loop, delay);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) el.addEventListener(ev, stop);
}
repeatButton($('slower'), () => setTempo(song.tempoBpm - 1));
repeatButton($('faster'), () => setTempo(song.tempoBpm + 1));

barsEl.addEventListener('change', () => {
  if (barsEl.value === 'free') {
    freeLength = true;
    savePrefs();
    say('Recording runs until you tap stop. The song gets as many bars as you whistled.');
    return;
  }
  freeLength = false;
  commit(() => {
    section().bars = Number(barsEl.value);
    const len = lengthTicks();
    for (const t of section().tracks) {
      t.notes = t.notes.filter((n) => n.startTick < len);
      for (const n of t.notes) n.durTick = Math.min(n.durTick, len - n.startTick);
    }
  });
});

gridEl.addEventListener('change', () => {
  const grid = gridEl.value as Grid;
  commit(() => {
    melody().grid = grid;
    requantize();
  });
  const g = melody().grid === 'auto' ? lastGrid : (grid as ConcreteGrid);
  say(g ? `Rhythm snapped to ${GRID_LABELS[g]} notes.` : 'Grid set.');
});

/** Re-snap the recorded notes (those not edited by hand) from their raw timing. */
function requantize(): void {
  const track = melody();
  const recorded = track.notes.filter((n) => n.raw);
  if (!recorded.length) return;
  const manual = track.notes.filter((n) => !n.raw);
  const q = quantizeTake(
    recorded.map((n) => ({ raw: n.raw!, pitch: n.pitch, vel: n.vel, snappedFrom: n.snappedFrom })),
    track.grid,
    lengthTicks(),
  );
  lastGrid = q.grid;
  track.notes = [...manual, ...q.notes];
  sortNotes();
}

function transposeAll(semis: number): void {
  const notes = melody().notes;
  if (!notes.length) return;
  const targets = notes;
  if (targets.some((n) => n.pitch + semis < 24 || n.pitch + semis > 108)) {
    say('That would go off the keyboard.');
    return;
  }
  commit(() => transposeNotes(targets, semis));
  roll.centerOn(notes.map((n) => n.pitch));
  say(semis > 0 ? 'Up an octave.' : 'Down an octave.');
}
$('octUp').addEventListener('click', () => transposeAll(12));
$('octDown').addEventListener('click', () => transposeAll(-12));

$('undo').addEventListener('click', undo);

$('delete').addEventListener('click', deleteSelected);
function deleteSelected(): void {
  const id = roll.selectedId;
  if (!id) return;
  commit(() => (melody().notes = melody().notes.filter((n) => n.id !== id)));
  roll.select(null);
  say('Note deleted.');
}


$('zoomIn').addEventListener('click', () => roll.zoom(1.25));
$('zoomOut').addEventListener('click', () => roll.zoom(0.8));
metro.addEventListener('change', () => {
  savePrefs();
  if (playback) restartPlayback();
});

// --- playback ------------------------------------------------------------

$('play').addEventListener('click', async () => {
  if (session) return;
  if (playback) {
    stopPlayback();
    return;
  }
  await engine.ensure();
  startPlayback();
});

function startPlayback(): void {
  playback = engine.play(() => song, { metronome: metro.checked });
  app.classList.add('playing');
  $('play').querySelector('span')!.textContent = 'Stop';
  const frame = () => {
    if (!playback) return;
    roll.playhead = playback.positionTick();
    roll.follow(roll.playhead);
    roll.draw();
    playRaf = requestAnimationFrame(frame);
  };
  playRaf = requestAnimationFrame(frame);
}

function stopPlayback(): void {
  playback?.stop();
  playback = null;
  cancelAnimationFrame(playRaf);
  roll.playhead = null;
  app.classList.remove('playing');
  $('play').querySelector('span')!.textContent = 'Play';
  roll.draw();
}

function restartPlayback(): void {
  stopPlayback();
  startPlayback();
}

function stopAll(): void {
  if (playback) stopPlayback();
  session?.stop();
}

// --- recording -----------------------------------------------------------

$('record').addEventListener('click', async () => {
  if (starting) return; // ignore taps while the mic is opening
  if (session) {
    // a quick double tap should not stop the take it just started
    if (performance.now() - startedAt > 600) session.stop();
    return;
  }
  if (playback) stopPlayback();
  starting = true;
  try {
    await record();
  } finally {
    starting = false;
  }
});

async function record(): Promise<void> {
  forgetTake();
  roll.select(null);
  roll.trace = [];
  const beat = 60 / song.tempoBpm;
  const beatsPerBar = song.timeSig[0];
  let floorGuess = -70;
  const countInLevels: number[] = [];
  let lastLabel = '';

  try {
    await engine.ensure();
    session = await engine.record({
      song,
      mode,
      free: freeLength,
      maxBars: MAX_FREE_BARS,
      onFrame: (f) => {
        if (!session) return;
        const offset = session.inputOffset();
        const tick = ((f.t - offset - session.tBarOne) / beat) * PPQ;
        if (tick < 0) {
          // count-in: learn the room's noise level and count down
          countInLevels.push(f.rmsDb);
          if (countInLevels.length % 10 === 0) floorGuess = Math.min(-40, median(countInLevels));
          const left = Math.ceil(-tick / PPQ);
          const label = left > 0 && left <= beatsPerBar ? `Get ready… ${left}` : 'Get ready…';
          if (label !== lastLabel) say((lastLabel = label), true);
          return;
        }
        if (freeLength) recordingTicks = Math.max(lengthTicks(), (Math.floor(tick / barTicks()) + 1) * barTicks());
        roll.playhead = tick;
        roll.follow(tick);
        if (isVoiced(f, mode, floorGuess)) {
          const p = hzToMidi(f.f0) + MODES[mode].octaveShift;
          roll.trace.push({ tick, pitch: p });
          if (roll.trace.length % 8 === 1) roll.followPitch(p);
          const label = `Listening: ${noteName(p)}`;
          if (label !== lastLabel) say((lastLabel = label), true);
        } else if (lastLabel !== 'Listening…') {
          say((lastLabel = 'Listening…'), true);
        }
        roll.draw();
      },
    });
  } catch (err) {
    session = null;
    const name = (err as DOMException)?.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      say('Microphone blocked. Allow it for this site in the browser settings, then tap record again.');
    } else if (name === 'NotFoundError') {
      say('No microphone found.');
    } else {
      say('Could not start recording: ' + ((err as Error)?.message ?? String(err)));
    }
    return;
  }

  starting = false; // the session exists now: a later tap stops it
  startedAt = performance.now();
  app.classList.add('recording');
  roll.recording = true;
  roll.scrollX = 0;
  roll.draw();

  const result = await session.done;
  session = null;
  app.classList.remove('recording');
  roll.recording = false;
  roll.playhead = null;
  roll.trace = [];

  recordingTicks = null;
  // Remember a newly measured delay; mention it when it is new or has moved.
  let calibrationNote = '';
  if (result.measuredLatencySec !== null) {
    const prev = engine.calibratedOffsetSec;
    engine.calibratedOffsetSec = result.measuredLatencySec;
    saveLatency(result.measuredLatencySec);
    if (prev === null || Math.abs(prev - result.measuredLatencySec) > 0.02) {
      calibrationNote = ` Timing calibrated from the clicks (${Math.round(result.measuredLatencySec * 1000)} ms delay).`;
    }
  }
  const { notes, tuningOffset } = transcribe(result.frames, mode, result.noiseFloorDb);
  const take = rawToTake(notes, result);
  // Open-ended take: as many bars as the last note reaches (a note spilling a
  // little over a barline does not add a bar).
  let freeBars: number | null = null;
  if (freeLength && take.length) {
    const lastBeat = Math.max(...take.map((t) => t.raw.startBeat + t.raw.durBeat));
    freeBars = Math.min(MAX_FREE_BARS, Math.max(1, Math.ceil(lastBeat / beatsPerBar - 0.15)));
  }
  const recordedGrid = melody().grid;
  const rememberTake = (detected: TakeNoteRef[]) => {
    if (!debug || !engine.hasTakeAudio) return;
    lastTake = {
      schemaVersion: 1,
      userAgent: navigator.userAgent,
      mode,
      bpm: result.bpm,
      timeSig: [...song.timeSig] as [number, number],
      bars: section().bars,
      grid: recordedGrid,
      sampleRate: result.sampleRate,
      t0: result.t0,
      tBarOne: result.tBarOne,
      inputOffsetSec: result.inputOffsetSec,
      measuredLatencySec: result.measuredLatencySec,
      outputLatency: result.outputLatency,
      baseLatency: result.baseLatency,
      detected,
    };
    syncDebug();
  };
  // Stopped during the count-in: a cancel, the song stays as it was.
  if (result.stoppedAt < result.tBarOne + 0.2) {
    forgetTake();
    roll.draw();
    say('Recording cancelled.');
    return;
  }
  const noNotes = () => {
    rememberTake([]);
    roll.draw();
    say(mode === 'whistle' ? 'No notes heard. Whistle a little louder or closer to the phone. Your song is unchanged.' : 'No notes heard. Hum a little louder or closer to the phone. Your song is unchanged.');
  };
  if (!take.length) return noNotes();
  // Quantize first: a take whose notes all fall outside the section must not
  // replace the song with nothing.
  const bars = freeBars ?? section().bars;
  const q = quantizeTake(take, melody().grid, sectionTicks(song, { ...section(), bars }));
  if (!q.notes.length) return noNotes();
  let snapped = 0;
  commit(() => {
    section().bars = bars;
    lastGrid = q.grid;
    melody().notes = q.notes;
    if (melody().scaleSnap) {
      updateKey();
      snapped = snapToScale(melody().notes, song.key);
    }
  });
  rememberTake(noteRefs(melody().notes));
  const n = melody().notes.length;
  roll.centerOn(melody().notes.map((x) => x.pitch));
  const cents = Math.round(tuningOffset * 100);
  const tuning = Math.abs(cents) < 8 ? 'in tune' : `${Math.abs(cents)} cents ${cents > 0 ? 'sharp' : 'flat'}`;
  const timing = calibrationNote;
  const gridName = lastGrid ? GRID_LABELS[lastGrid] : '';
  const barsText = freeBars ? ` in ${freeBars} bar${freeBars === 1 ? '' : 's'}` : '';
  const keyText = ` Key: ${keyName(song.key)}${!song.key.chosenByUser && keyResult?.ambiguous ? ' (not sure, tap Key)' : ''}.`;
  const snapText = snapped ? ` ${snapped} note${snapped === 1 ? '' : 's'} snapped to the scale.` : '';
  say(`${n} note${n === 1 ? '' : 's'}${barsText} on a ${gridName} grid, ${tuning}.${timing}${keyText}${snapText} Tap Play to hear it.`);
}

// --- export --------------------------------------------------------------

$('export').addEventListener('click', async () => {
  if (!section().tracks.some((t) => t.notes.length)) {
    say('Nothing to export yet. Record or add some notes first.');
    return;
  }
  const bytes = songToMidi(song);
  const name = (song.title.trim() || 'siffle').replace(/[^\p{L}\p{N} _-]/gu, '').trim() + '.mid';
  const file = new File([bytes as Uint8Array<ArrayBuffer>], name, { type: 'audio/midi' });
  const how = await deliver([file]);
  if (how === 'shared') say('MIDI exported.');
  else if (how === 'downloaded') say(`Saved ${name}.`);
});

// --- debug capture -------------------------------------------------------

let sharing = false; // the share sheet can hide the page; keep the audio meanwhile
const debugBar = $<HTMLDivElement>('debugBar');
const saveTakeBtn = $<HTMLButtonElement>('saveTake');
const takeDialog = $<HTMLDialogElement>('takeDialog');
const takeName = $<HTMLInputElement>('takeName');
const takePhones = $<HTMLInputElement>('takePhones');
debugBar.hidden = !debug;
// Read-only probe for automated checks: how many mic samples are held in memory.
(window as Window & { siffleKeptSamples?: () => number }).siffleKeptSamples = () => engine.takeAudio()?.samples.length ?? 0;

function forgetTake(): void {
  engine.clearTakeAudio();
  lastTake = null;
  syncDebug();
}

function syncDebug(): void {
  saveTakeBtn.disabled = !(lastTake && engine.hasTakeAudio);
}

saveTakeBtn.addEventListener('click', () => {
  if (!lastTake) return;
  if (!takeName.value) takeName.value = `${slug(song.title === 'Untitled' ? 'take' : song.title)}-${lastTake.mode}-${lastTake.bpm}`;
  takeDialog.showModal();
  takeName.select();
});

// Handled on submit (still inside the tap) so iOS allows the share sheet.
takeDialog.querySelector('form')!.addEventListener('submit', async (e) => {
  const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
  if (submitter?.value !== 'save' || !lastTake) return;
  const audio = engine.takeAudio();
  if (!audio) {
    say('The take audio is gone (the page was hidden or a new recording started). Record again.');
    return;
  }
  const name = slug(takeName.value);
  const file: TakeFile = {
    ...lastTake,
    name,
    savedAt: new Date().toISOString(),
    headphones: takePhones.checked,
    firstSample: audio.firstSample,
    expected: noteRefs(melody().notes),
  };
  const wav = new File([encodeWav(audio.samples, audio.sampleRate)], `${name}.wav`, { type: 'audio/wav' });
  const json = new File([JSON.stringify(file, null, 2)], `${name}.json`, { type: 'application/json' });
  await deliver([wav, json]);
  say(`Saved ${name}.wav and ${name}.json. Put both in takes/${name}/ in the fixtures repo (as take.wav and take.json).`);
});

/** Share sheet on phones, downloads elsewhere. */
async function deliver(files: File[]): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files })) {
    sharing = true;
    try {
      await navigator.share({ files });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
    } finally {
      sharing = false;
    }
  }
  files.forEach((f, i) =>
    window.setTimeout(() => {
      const url = URL.createObjectURL(f);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    }, i * 300),
  );
  return 'downloaded';
}

// --- key ----------------------------------------------------------------

const keyDialog = $<HTMLDialogElement>('keyDialog');
const modeSel = $<HTMLSelectElement>('modeSel');
const snapChk = $<HTMLInputElement>('snapChk');
const foldChk = $<HTMLInputElement>('foldChk');

$('keyBtn').addEventListener('click', () => {
  renderKeyDialog();
  keyDialog.showModal();
});

const sameKey = (a: Key, b: Key) => a.tonicPc === b.tonicPc && a.mode === b.mode;

function renderKeyDialog(): void {
  const list = $('keyList');
  list.replaceChildren();
  const cands = keyResult?.candidates ?? [];
  const intro = $('keyIntro');
  if (!cands.length) intro.textContent = 'Record or add some notes and Siffle will suggest a key.';
  else if (keyResult?.ambiguous) intro.textContent = 'The tune fits more than one key. Pick the one where the tune sounds at home.';
  else intro.textContent = 'Best guess first. Tap another key to choose it.';

  for (const c of cands) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cand';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(sameKey(c, song.key)));
    const head = document.createElement('span');
    head.className = 'head';
    const name = document.createElement('span');
    name.textContent = keyName(c);
    const pct = document.createElement('span');
    pct.className = 'pct';
    pct.textContent = `${Math.round(c.confidence * 100)}%`;
    head.append(name, pct);
    const why = document.createElement('ul');
    why.className = 'why';
    for (const line of c.explanation) {
      const li = document.createElement('li');
      li.textContent = line;
      why.append(li);
    }
    b.append(head, why);
    b.addEventListener('click', () => chooseKey({ tonicPc: c.tonicPc, mode: c.mode }));
    list.append(b);
  }

  const chosen = $('keyChosen');
  chosen.replaceChildren();
  chosen.hidden = !song.key.chosenByUser;
  if (song.key.chosenByUser) {
    const top = cands[0];
    let text = `You chose ${keyName(song.key)}. Siffle keeps it while you edit.`;
    if (top && !sameKey(top, song.key)) text += ` The notes fit ${keyName(top)} better.`;
    chosen.append(text + ' ');
    const auto = document.createElement('button');
    auto.type = 'button';
    auto.className = 'linkish';
    auto.textContent = 'Let Siffle choose';
    auto.addEventListener('click', () => {
      commit(() => {
        song.key.chosenByUser = false;
        updateKey();
        resnap();
      });
      say(`Key: ${keyName(song.key)}.`);
    });
    chosen.append(auto);
  }

  $('trName').textContent = shownKey() ? `now ${keyName(song.key)}` : '';
  modeSel.replaceChildren();
  const modes: Mode[] = MODE_ORDER.includes(song.key.mode) ? MODE_ORDER : [...MODE_ORDER, song.key.mode];
  for (const m of modes) modeSel.append(new Option(keyName({ tonicPc: song.key.tonicPc, mode: m }), m, false, m === song.key.mode));
  snapChk.checked = !!melody().scaleSnap;
  foldChk.checked = roll.fold;
}

/** Re-apply scale snapping after the key changed. Call inside commit(). */
function resnap(): void {
  if (!melody().scaleSnap) return;
  unsnap(melody().notes);
  snapToScale(melody().notes, song.key);
}

function chooseKey(k: Key): void {
  if (sameKey(k, song.key) && song.key.chosenByUser) return;
  commit(() => {
    song.key = { ...k, chosenByUser: true };
    resnap();
  });
  say(`Key set to ${keyName(song.key)}.`);
}

function pitchedNotes(): Note[] {
  return song.sections.flatMap((s) => s.tracks.filter((t) => t.kind !== 'perc').flatMap((t) => t.notes));
}

function transposeSong(semis: number): void {
  const notes = pitchedNotes();
  if (notes.some((n) => n.pitch + semis < 24 || n.pitch + semis > 108)) {
    say('That would go off the keyboard.');
    return;
  }
  commit(() => {
    transposeNotes(notes, semis);
    song.key.tonicPc = (song.key.tonicPc + semis + 12) % 12;
  });
  if (playback) restartPlayback();
  say(`Transposed to ${keyName(song.key)}.`);
}
$('trDown').addEventListener('click', () => transposeSong(-1));
$('trUp').addEventListener('click', () => transposeSong(1));

modeSel.addEventListener('change', () => {
  const to = modeSel.value as Mode;
  if (to === song.key.mode) return;
  const from = keyName(song.key);
  commit(() => {
    changeMode(melody().notes, song.key, to);
    song.key = { tonicPc: song.key.tonicPc, mode: to, chosenByUser: true };
    resnap();
  });
  if (playback) restartPlayback();
  const tonic = spellScale(song.key)[0];
  say(`From ${from} to ${tonic} ${MODE_NAMES[to]}: each note moved to the same step of the new scale. Undo goes back.`);
});

snapChk.addEventListener('change', () => {
  let n = 0;
  const on = snapChk.checked;
  commit(() => {
    melody().scaleSnap = on;
    n = on ? snapToScale(melody().notes, song.key) : unsnap(melody().notes);
  });
  if (on) say(n ? `${n} note${n === 1 ? '' : 's'} snapped to ${keyName(song.key)}.` : `No notes needed snapping to ${keyName(song.key)}.`);
  else say(n ? `${n} note${n === 1 ? '' : 's'} back where you sang them.` : 'Snapping off.');
});

function setFold(on: boolean): void {
  roll.fold = on;
  savePrefs();
  syncControls();
  roll.draw();
  say(on ? 'Showing only the notes of the scale.' : 'Showing all notes.');
}
foldChk.addEventListener('change', () => setFold(foldChk.checked));
$('fold').addEventListener('click', () => setFold(!roll.fold));

$('revertSnap').addEventListener('click', () => {
  const n = roll.selectedId ? find(roll.selectedId) : undefined;
  if (n?.snappedFrom === undefined) return;
  const from = n.pitch;
  commit(() => {
    n.pitch = n.snappedFrom!;
    delete n.snappedFrom;
    if (n.raw) delete n.raw; // a hand choice now: re-snapping must not move it again
  });
  preview(n.pitch);
  say(`Back to ${pitchName(n.pitch)} (was snapped to ${pitchName(from)}).`);
});

// --- songs ----------------------------------------------------------------

const songsDialog = $<HTMLDialogElement>('songsDialog');
const importFile = $<HTMLInputElement>('importFile');

$('songs').addEventListener('click', async () => {
  await renderSongs();
  songsDialog.showModal();
});

const DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const DATE_TIME = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

async function renderSongs(message = ''): Promise<void> {
  await flushDb();
  const metas = await db.listSongs();
  const backups = loadBackups();
  const list = $('songList');
  list.replaceChildren();
  // the open song is always listed, even before it is stored
  if (!metas.some((m) => m.id === song.id)) metas.unshift({ ...db.metaOf(song) });
  for (const m of metas) {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'open';
    open.setAttribute('aria-current', String(m.id === song.id));
    const b = document.createElement('b');
    b.textContent = m.title;
    const small = document.createElement('small');
    const parts = [m.id === song.id ? 'open now' : DATE_TIME.format(m.updated), `${m.notes} note${m.notes === 1 ? '' : 's'}`];
    if (backups[m.id]) parts.push(`file saved ${DATE.format(new Date(backups[m.id]))}`);
    small.textContent = parts.join(' · ');
    open.append(b, small);
    open.addEventListener('click', async () => {
      if (m.id === song.id) return songsDialog.close();
      const s = await db.getSong(m.id);
      if (!s) return void renderSongs('That song could not be read.');
      songsDialog.close();
      await openSong(s, `Opened “${s.title}”.`);
    });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '✕';
    del.setAttribute('aria-label', `Delete ${m.title}`);
    del.addEventListener('click', async () => {
      if (!confirm(`Delete “${m.title}”? This cannot be undone.`)) return;
      await db.deleteSong(m.id);
      storedIds.delete(m.id);
      if (m.id === song.id) {
        const next = (await db.listSongs())[0];
        const s = next ? await db.getSong(next.id) : null;
        await openSong(s ?? freshSong(), s ? `Deleted. Opened “${s.title}”.` : 'Deleted. Here is a new song.', false);
      }
      await renderSongs(`Deleted “${m.title}”.`);
    });
    li.append(open, del);
    list.append(li);
  }

  const note = $('songsNote');
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  let text = (await db.available())
    ? 'Songs are kept in this browser. Save the ones you care about as files now and then.'
    : 'This browser does not allow a song list here, so only the open song is kept. Save it as a file to keep it.';
  if (!standalone) text += ' Adding Siffle to your home screen helps the browser keep them.';
  note.textContent = message ? `${message} ${text}` : text;
}

function freshSong(): Song {
  const s = createSong();
  s.tempoBpm = song.tempoBpm;
  return s;
}

/** Switch to another song. Each song has its own undo history. */
async function openSong(next: Song, message: string, flush = true): Promise<void> {
  stopAll();
  forgetTake();
  if (flush) await flushDb();
  window.clearTimeout(dbTimer);
  dirty = false;
  song = next;
  undoStack.length = 0;
  lastGrid = null;
  roll.select(null);
  updateKey();
  saveLocal();
  syncControls();
  roll.centerOn(melody().notes.length ? melody().notes.map((n) => n.pitch) : [72]);
  say(message);
}

$('newBtn').addEventListener('click', async () => {
  songsDialog.close();
  await openSong(freshSong(), 'New song. Your other songs are under Songs. Tap the red button, wait for four clicks, then whistle.');
});

$('backupBtn').addEventListener('click', async () => {
  const file = new File([songFileText(song)], songFileName(song), { type: 'application/json' });
  const how = await deliver([file]);
  if (how === 'cancelled') return;
  noteBackup(song.id);
  await renderSongs(how === 'shared' ? 'Song file shared.' : `Saved ${file.name}.`);
});

$('importBtn').addEventListener('click', () => importFile.click());
importFile.addEventListener('change', async () => {
  const f = importFile.files?.[0];
  importFile.value = '';
  if (!f) return;
  try {
    const s = parseSongFile(await f.text());
    // never overwrite a song in the list: an opened file becomes a new song
    if (storedIds.has(s.id) || s.id === song.id) s.id = newId();
    await flushDb();
    if (await db.putSong(structuredClone(s))) storedIds.add(s.id);
    songsDialog.close();
    await openSong(s, `Opened “${s.title}” from ${f.name}.`, false);
  } catch (e) {
    await renderSongs(e instanceof SongFileError ? e.message : 'That file could not be read.');
  }
});

// --- keyboard (desktop) --------------------------------------------------

window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).matches('input, select')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && roll.selectedId) {
    e.preventDefault();
    deleteSelected();
  } else if (e.key === ' ') {
    e.preventDefault();
    $('play').click();
  } else if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
    e.preventDefault();
    undo();
  } else if (roll.selectedId && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const n = find(roll.selectedId);
    if (!n) return;
    const p = clamp(n.pitch + (e.key === 'ArrowUp' ? 1 : -1), 24, 108);
    commit(() => {
      n.pitch = p;
      delete n.raw;
      delete n.snappedFrom;
    });
    preview(p);
  } else if (e.key === 'Escape') {
    roll.select(null);
  }
});

// iOS Safari ignores user-scalable=no: block its pinch gesture so the page
// never zooms. The piano roll has its own zoom buttons and ctrl+wheel.
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('touchmove', (e) => {
  if (e.touches.length > 1) e.preventDefault();
}, { passive: false });

document.addEventListener('visibilitychange', () => {
  if (document.hidden && !sharing) forgetTake();
  if (document.hidden) {
    stopAll();
    void flushDb();
  }
});
window.addEventListener('pagehide', () => void flushDb());

// --- start ---------------------------------------------------------------

roll.fold = !!loadPrefs().fold;
updateKey();
syncControls();
void initLibrary();
if (melody().notes.length) {
  roll.centerOn(melody().notes.map((n) => n.pitch));
  say('Welcome back. Your last song is loaded.');
}
