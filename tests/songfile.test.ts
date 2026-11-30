import { describe, expect, it } from 'vitest';
import { createSong } from '../src/core/model';
import { migrateSong, parseSongFile, SCHEMA_VERSION, SongFileError, songFileText } from '../src/core/songfile';

describe('project files', () => {
  it('round-trips a song', () => {
    const s = createSong();
    s.title = 'Ma chanson';
    s.key = { tonicPc: 2, mode: 'dorian', chosenByUser: true };
    s.sections[0].tracks[0].notes.push({
      id: 'a',
      pitch: 62,
      startTick: 0,
      durTick: 240,
      vel: 90,
      raw: { startBeat: 0.02, durBeat: 0.5, pitchFloat: 61.8 },
      snappedFrom: 63,
    });
    expect(parseSongFile(songFileText(s))).toEqual(s);
  });

  it('accepts the songs saved before key detection existed', () => {
    const old = {
      schemaVersion: 1,
      id: 'x',
      title: 'Old',
      tempoBpm: 96,
      timeSig: [4, 4],
      key: { tonicPc: 0, mode: 'major', chosenByUser: false },
      sections: [{ id: 's', name: 'A', bars: 4, tracks: [{ id: 't', kind: 'melody', name: 'Melody', instrument: 'triangle', muted: false, generated: false, grid: 'auto', notes: [] }] }],
      arrangement: ['s'],
    };
    const s = migrateSong(old);
    expect(s.tempoBpm).toBe(96);
    expect(s.sections[0].tracks[0].grid).toBe('auto');
  });

  it('repairs damaged fields instead of failing', () => {
    const s = migrateSong({
      schemaVersion: 1,
      title: '',
      tempoBpm: 9999,
      key: { tonicPc: 14, mode: 'bogus' },
      sections: [{ bars: 2, tracks: [{ notes: [{ pitch: 60, startTick: 0, durTick: 0 }, { pitch: 64, startTick: 480, durTick: 240 }] }] }],
      arrangement: ['nope'],
    });
    expect(s.title).toBe('Untitled');
    expect(s.tempoBpm).toBe(220);
    expect(s.key).toEqual({ tonicPc: 2, mode: 'major', chosenByUser: false });
    expect(s.sections[0].tracks[0].notes).toHaveLength(1);
    expect(s.arrangement).toEqual([s.sections[0].id]);
  });

  it('rejects files that are not songs, with a message', () => {
    expect(() => parseSongFile('hello')).toThrow(SongFileError);
    expect(() => parseSongFile('{"a":1}')).toThrow(/not a Siffle song/);
    expect(() => parseSongFile(JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, sections: [{}] }))).toThrow(/newer version/);
  });
});
