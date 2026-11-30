import { describe, expect, it } from 'vitest';
import { PPQ } from '../src/core/config';
import type { Note } from '../src/core/model';
import {
  changeMode,
  detectKey,
  keyName,
  keySignature,
  snapToScale,
  spellPitch,
  spellScale,
  transposeNotes,
  unsnap,
  type Key,
} from '../src/core/theory';

const N: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "D4 E4 F4/2" → notes; /2 = two beats, default one beat. "#" and "b" accidentals. */
function tune(text: string): Note[] {
  let t = 0;
  return text
    .trim()
    .split(/\s+/)
    .map((tok, i) => {
      const m = /^([A-G])([#b]?)(\d)(?:\/([\d.]+))?$/.exec(tok)!;
      const pitch = 12 * (Number(m[3]) + 1) + N[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
      const dur = Number(m[4] ?? 1) * PPQ;
      const n: Note = { id: String(i), pitch, startTick: t, durTick: dur, vel: 90 };
      t += dur;
      return n;
    });
}

const detect = (s: string) => detectKey(tune(s), { beatsPerBar: 4 });
const top2 = (s: string) => detect(s).candidates.slice(0, 2).map(keyName);

describe('detectKey', () => {
  it('a major tune', () => {
    // Twinkle twinkle
    const r = detect('C4 C4 G4 G4 A4 A4 G4/2 F4 F4 E4 E4 D4 D4 C4/2');
    expect(keyName(r.candidates[0])).toBe('C major');
    expect(r.candidates[0].explanation[0]).toBe('All notes fit C major and the tune ends on C.');
  });

  it('a minor tune', () => {
    const r = detect('A4 B4 C5 D5 E5/2 F5 E5 D5 C5 B4 C5 A4/2 G4 A4/2');
    expect(top2('A4 B4 C5 D5 E5/2 F5 E5 D5 C5 B4 C5 A4/2 G4 A4/2')).toContain('A minor');
    expect(keyName(r.candidates[0])).toBe('A minor');
  });

  it('a Dorian tune names its characteristic degree', () => {
    // Scarborough Fair-like line in D Dorian, with the B natural
    const s = 'D4/2 D4 A4/2 A4 E4 F4 E4 D4/3 A4 C5/2 D5 C5 A4 B4 G4 A4/3 D4/2';
    const r = detect(s);
    expect(top2(s)).toContain('D Dorian');
    const dorian = r.candidates.find((c) => keyName(c) === 'D Dorian')!;
    expect(dorian.explanation.join(' ')).toContain('The B natural (the raised 6th) is what makes it Dorian rather than D minor.');
  });

  it('a Mixolydian tune', () => {
    // G Mixolydian: F natural, ends on G
    const s = 'G4 A4 B4 G4 D5/2 F5 D5 C5 B4 A4 F4 G4 A4 B4 G4/3';
    expect(top2(s)).toContain('G Mixolydian');
  });

  it('a Dorian tune without its 6th is flagged ambiguous', () => {
    const s = 'D4/2 E4 F4 G4 A4/2 C5 A4 G4 F4 E4 D4/3';
    const r = detect(s);
    expect(r.ambiguous).toBe(true);
    const c = r.candidates[0];
    expect(keyName(c)).toBe('D minor');
    expect(c.alsoFits).toContain('dorian');
    expect(c.explanation.join(' ')).toContain('No 6th degree appears, so this could be D minor or D Dorian');
  });

  it('a pentatonic tune is flagged ambiguous', () => {
    const s = 'C4 D4 E4 G4 A4/2 G4 E4 D4 C4 D4 E4 G4 E4 D4 C4/2';
    const r = detect(s);
    expect(r.ambiguous).toBe(true);
    expect(keyName(r.candidates[0])).toBe('C major');
    expect(r.candidates[0].explanation.join(' ')).toContain('pentatonic');
  });

  it('fewer than five distinct notes is ambiguous', () => {
    const r = detect('E4 D4 C4 D4 E4 E4 E4/2 D4 D4 D4/2 E4 G4 G4/2');
    expect(r.ambiguous).toBe(true);
    expect(r.distinctPcs).toBe(4);
  });

  it('a harmonic minor tune', () => {
    const s = 'A4 B4 C5 D5 E5 F5 G#5 A5/2 G#5 E5 B4 C5 B4 A4/3';
    expect(top2(s)).toContain('A harmonic minor');
  });

  it('confidences are ranked and sum to 1', () => {
    const r = detect('C4 D4 E4 F4 G4 A4 B4 C5/2');
    const sum = r.candidates.reduce((a, c) => a + c.confidence, 0);
    expect(sum).toBeCloseTo(1, 6);
    for (let i = 1; i < r.candidates.length; i++) expect(r.candidates[i].confidence).toBeLessThanOrEqual(r.candidates[i - 1].confidence);
  });

  it('empty input', () => {
    expect(detectKey([], { beatsPerBar: 4 }).candidates).toEqual([]);
  });

  it('transposed tunes give transposed keys', () => {
    const base = tune('C4 C4 G4 G4 A4 A4 G4/2 F4 F4 E4 E4 D4 D4 C4/2');
    for (let s = 1; s < 12; s++) {
      const notes = structuredClone(base);
      transposeNotes(notes, s);
      const r = detectKey(notes, { beatsPerBar: 4 });
      expect(r.candidates[0].tonicPc).toBe(s);
      expect(r.candidates[0].mode).toBe('major');
    }
  });
});

describe('spelling', () => {
  const k = (tonicPc: number, mode: Key['mode']): Key => ({ tonicPc, mode });
  it('spells scales with one letter each', () => {
    expect(spellScale(k(2, 'dorian'))).toEqual(['D', 'E', 'F', 'G', 'A', 'B', 'C']);
    expect(spellScale(k(4, 'major'))).toEqual(['E', 'F♯', 'G♯', 'A', 'B', 'C♯', 'D♯']);
    expect(spellScale(k(5, 'major'))).toEqual(['F', 'G', 'A', 'B♭', 'C', 'D', 'E']);
    expect(spellScale(k(9, 'harmonicMinor'))).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G♯']);
    expect(spellScale(k(3, 'minor'))[0]).toBe('E♭');
    expect(spellScale(k(1, 'minor'))[0]).toBe('C♯');
  });
  it('modes use the parent major signature', () => {
    expect(keySignature(k(2, 'dorian'))).toBe(0);
    expect(keySignature(k(7, 'mixolydian'))).toBe(0);
    expect(keySignature(k(2, 'major'))).toBe(2);
    expect(keySignature(k(2, 'minor'))).toBe(-1);
  });
  it('spells pitches', () => {
    expect(spellPitch(70, k(5, 'major'))).toBe('B♭4');
    expect(spellPitch(66, k(7, 'major'))).toBe('F♯4');
    expect(spellPitch(61, k(0, 'major'))).toBe('C♯4');
  });
});

describe('scale snapping', () => {
  const C: Key = { tonicPc: 0, mode: 'major' };
  const rec = (pitch: number, pitchFloat: number): Note => ({
    id: 'x',
    pitch,
    startTick: 0,
    durTick: 240,
    vel: 90,
    raw: { startBeat: 0, durBeat: 0.5, pitchFloat },
  });

  it('moves a note that leaned toward a scale note, and keeps the original', () => {
    const n = rec(61, 60.7); // C♯ sung low
    expect(snapToScale([n], C)).toBe(1);
    expect(n.pitch).toBe(60);
    expect(n.snappedFrom).toBe(61);
    unsnap([n]);
    expect(n.pitch).toBe(61);
    expect(n.snappedFrom).toBeUndefined();
  });

  it('leaves a clearly chromatic note alone', () => {
    const n = rec(61, 61.0);
    expect(snapToScale([n], C)).toBe(0);
    expect(n.pitch).toBe(61);
  });

  it('snaps up when the pitch leaned up', () => {
    const n = rec(61, 61.3);
    snapToScale([n], C);
    expect(n.pitch).toBe(62);
  });

  it('never touches hand-edited notes', () => {
    const n = rec(61, 60.6);
    delete n.raw;
    expect(snapToScale([n], C)).toBe(0);
  });
});

describe('change mode', () => {
  it('maps scale degrees', () => {
    const notes = tune('C4 D4 E4 F4 G4 A4 B4 C5');
    changeMode(notes, { tonicPc: 0, mode: 'major' }, 'minor');
    expect(notes.map((n) => n.pitch % 12)).toEqual([0, 2, 3, 5, 7, 8, 10, 0]);
  });
  it('leaves chromatic notes', () => {
    const notes = tune('C#4');
    changeMode(notes, { tonicPc: 0, mode: 'major' }, 'dorian');
    expect(notes[0].pitch).toBe(61);
  });
});
