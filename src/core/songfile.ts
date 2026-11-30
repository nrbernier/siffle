// Project files and stored songs: parsing and schema migration (plan section 10). Pure.

import { createSong, type Note, type Section, type Song, type Track } from './model';
import { isMode } from './theory';
import { newId } from './util';

export const SCHEMA_VERSION = 1;

/**
 * One migration per schema version: migrations[v] turns a version v song into
 * version v + 1. Add an entry here whenever SCHEMA_VERSION goes up, and never
 * edit an old one: files written by older builds must keep opening.
 */
const migrations: Record<number, (s: Record<string, unknown>) => Record<string, unknown>> = {};

export class SongFileError extends Error {}

/** Bring any stored or imported song up to the current schema, filling safe defaults. */
export function migrateSong(input: unknown): Song {
  if (!input || typeof input !== 'object') throw new SongFileError('This file is not a Siffle song.');
  let s = structuredClone(input) as Record<string, unknown>;
  const sv = s.schemaVersion;
  if (typeof sv !== 'number' || !Number.isInteger(sv) || sv < 1) throw new SongFileError('This file is not a Siffle song.');
  let v: number = sv;
  if (v > SCHEMA_VERSION) throw new SongFileError('This song was saved by a newer version of Siffle. Reload the app to update it.');
  while (v < SCHEMA_VERSION) {
    s = migrations[v](s);
    v = s.schemaVersion as number;
  }
  return normalize(s);
}

function num(x: unknown, fallback: number): number {
  return typeof x === 'number' && Number.isFinite(x) ? x : fallback;
}

function normalize(s: Record<string, unknown>): Song {
  const base = createSong();
  const sections = Array.isArray(s.sections) ? (s.sections as Record<string, unknown>[]) : [];
  if (!sections.length) throw new SongFileError('This song has no sections.');
  const key = (s.key ?? {}) as Record<string, unknown>;
  const song: Song = {
    schemaVersion: 1,
    id: typeof s.id === 'string' && s.id ? s.id : newId(),
    title: typeof s.title === 'string' && s.title.trim() ? s.title : 'Untitled',
    tempoBpm: Math.min(220, Math.max(40, Math.round(num(s.tempoBpm, base.tempoBpm)))),
    timeSig:
      Array.isArray(s.timeSig) && s.timeSig.length === 2 && s.timeSig.every((x) => Number.isInteger(x) && x > 0)
        ? (s.timeSig as [number, number])
        : base.timeSig,
    key: {
      tonicPc: ((Math.round(num(key.tonicPc, 0)) % 12) + 12) % 12,
      mode: isMode(key.mode) ? key.mode : 'major',
      chosenByUser: key.chosenByUser === true,
    },
    sections: sections.map(section),
    arrangement: [],
  };
  const ids = new Set(song.sections.map((x) => x.id));
  const arr = Array.isArray(s.arrangement) ? (s.arrangement as unknown[]).filter((x): x is string => typeof x === 'string' && ids.has(x)) : [];
  song.arrangement = arr.length ? arr : song.sections.map((x) => x.id);
  return song;
}

function section(x: Record<string, unknown>): Section {
  const tracks = Array.isArray(x.tracks) ? (x.tracks as Record<string, unknown>[]) : [];
  return {
    id: typeof x.id === 'string' ? x.id : newId(),
    name: typeof x.name === 'string' ? x.name : 'A',
    bars: Math.max(1, Math.round(num(x.bars, 4))),
    tracks: tracks.length ? tracks.map(track) : createSong().sections[0].tracks,
  };
}

function track(x: Record<string, unknown>): Track {
  const kinds = ['melody', 'bass', 'chords', 'perc'] as const;
  const grids = ['auto', 'e', 's', 'et'] as const;
  const t: Track = {
    id: typeof x.id === 'string' ? x.id : newId(),
    kind: kinds.includes(x.kind as Track['kind']) ? (x.kind as Track['kind']) : 'melody',
    name: typeof x.name === 'string' ? x.name : 'Melody',
    instrument: typeof x.instrument === 'string' ? x.instrument : 'triangle',
    muted: x.muted === true,
    generated: x.generated === true,
    grid: grids.includes(x.grid as Track['grid']) ? (x.grid as Track['grid']) : 'auto',
    notes: (Array.isArray(x.notes) ? (x.notes as Record<string, unknown>[]) : []).flatMap(note),
  };
  if (x.scaleSnap === true) t.scaleSnap = true;
  return t;
}

function note(x: Record<string, unknown>): Note[] {
  const pitch = num(x.pitch, NaN);
  const startTick = num(x.startTick, NaN);
  const durTick = num(x.durTick, NaN);
  if (!Number.isFinite(pitch) || !Number.isFinite(startTick) || !(durTick > 0) || startTick < 0) return [];
  const n: Note = {
    id: typeof x.id === 'string' ? x.id : newId(),
    pitch: Math.min(127, Math.max(0, Math.round(pitch))),
    startTick: Math.round(startTick),
    durTick: Math.round(durTick),
    vel: Math.min(127, Math.max(1, Math.round(num(x.vel, 90)))),
  };
  const raw = x.raw as Record<string, unknown> | undefined;
  if (raw && [raw.startBeat, raw.durBeat, raw.pitchFloat].every((v) => typeof v === 'number' && Number.isFinite(v))) {
    n.raw = { startBeat: raw.startBeat as number, durBeat: raw.durBeat as number, pitchFloat: raw.pitchFloat as number };
  }
  if (typeof x.snappedFrom === 'number') n.snappedFrom = x.snappedFrom;
  return [n];
}

/** Read a project file. Throws SongFileError with a message for the user. */
export function parseSongFile(text: string): Song {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SongFileError('This file is not a Siffle song (it is not JSON).');
  }
  return migrateSong(data);
}

export function songFileText(song: Song): string {
  return JSON.stringify(song, null, 1);
}

export function songFileName(song: Song): string {
  return (song.title.trim() || 'siffle').replace(/[^\p{L}\p{N} _-]/gu, '').trim() + '.siffle.json';
}
