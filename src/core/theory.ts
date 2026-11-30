// Key and mode detection, spelling, scale snapping, transpose (plan section 6). Pure.

import { KEY, PPQ } from './config';
import type { Note } from './model';

export type Mode = 'major' | 'minor' | 'dorian' | 'mixolydian' | 'lydian' | 'phrygian' | 'harmonicMinor' | 'locrian';

export interface Key {
  tonicPc: number;
  mode: Mode;
}

/** Semitones above the tonic for each degree (1st to 7th). */
export const SCALES: Record<Mode, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  minor: [0, 2, 3, 5, 7, 8, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
};

export const MODE_NAMES: Record<Mode, string> = {
  major: 'major',
  minor: 'minor',
  dorian: 'Dorian',
  mixolydian: 'Mixolydian',
  lydian: 'Lydian',
  phrygian: 'Phrygian',
  harmonicMinor: 'harmonic minor',
  locrian: 'Locrian',
};

/** Modes offered in the "change mode" menu, in teaching order. */
export const MODE_ORDER: Mode[] = ['major', 'minor', 'dorian', 'mixolydian', 'lydian', 'phrygian', 'harmonicMinor'];

export function isMode(x: unknown): x is Mode {
  return typeof x === 'string' && x in SCALES;
}

// The degree that sets a mode apart from its plain major or minor neighbour.
const CHARACTERISTIC: Partial<Record<Mode, { degree: number; vs: Mode; label: string }>> = {
  lydian: { degree: 3, vs: 'major', label: 'raised 4th' },
  mixolydian: { degree: 6, vs: 'major', label: 'lowered 7th' },
  dorian: { degree: 5, vs: 'minor', label: 'raised 6th' },
  phrygian: { degree: 1, vs: 'minor', label: 'lowered 2nd' },
  harmonicMinor: { degree: 6, vs: 'minor', label: 'raised 7th' },
};

// When the tune leaves out the degrees that tell two modes apart, the plainer one is named.
const PREFERENCE: Mode[] = ['major', 'minor', 'dorian', 'mixolydian', 'harmonicMinor', 'lydian', 'phrygian', 'locrian'];

const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th'];

const pcOf = (p: number) => ((Math.round(p) % 12) + 12) % 12;

export function scalePcs(key: Key): number[] {
  return SCALES[key.mode].map((i) => (key.tonicPc + i) % 12);
}

export function inScale(pitch: number, key: Key): boolean {
  return scalePcs(key).includes(pcOf(pitch));
}

/** Scale degree 0 to 6, or -1 for a chromatic note. */
export function degreeOf(pitch: number, key: Key): number {
  return scalePcs(key).indexOf(pcOf(pitch));
}

// --- spelling ------------------------------------------------------------

const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
// Major key names with the fewest accidentals (F♯ over G♭: 6 sharps against 6 flats, a toss-up).
const MAJOR_TONIC = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
// Where each mode's tonic sits in its parent major scale.
const PARENT_DEGREE: Record<Mode, number> = {
  major: 0,
  dorian: 1,
  phrygian: 2,
  lydian: 3,
  mixolydian: 4,
  minor: 5,
  harmonicMinor: 5,
  locrian: 6,
};

function accidental(n: number): string {
  if (n === 0) return '';
  if (n > 0) return n === 2 ? '𝄪' : '♯'.repeat(n);
  return n === -2 ? '𝄫' : '♭'.repeat(-n);
}

/** Parent major tonic of a key (D Dorian → C). Modes use its key signature. */
export function parentMajorPc(key: Key): number {
  return (key.tonicPc - SCALES.major[PARENT_DEGREE[key.mode]] + 12) % 12;
}

/** Note names of the scale, degree by degree, each letter used once. */
export function spellScale(key: Key): string[] {
  const parent = parentMajorPc(key);
  if (parent === 6) {
    // F♯ or G♭ parent: six sharps or six flats. Pick the plainer tonic name
    // (B Lydian, not C♭ Lydian), flats on a tie except in major (E♭ minor, F♯ major).
    const sharp = spellFrom('F', key);
    const flat = spellFrom('G', key);
    const acc = (x: string) => x.length;
    if (acc(sharp[0]) !== acc(flat[0])) return acc(sharp[0]) < acc(flat[0]) ? sharp : flat;
    return key.mode === 'major' ? sharp : flat;
  }
  return spellFrom(MAJOR_TONIC[parent][0], key);
}

function spellFrom(parentLetterName: string, key: Key): string[] {
  const parentLetter = LETTERS.indexOf(parentLetterName);
  const startDeg = PARENT_DEGREE[key.mode];
  const pcs = scalePcs(key);
  return pcs.map((pc, d) => {
    const letter = (parentLetter + startDeg + d) % 7;
    let diff = (pc - LETTER_PC[letter] + 12) % 12;
    if (diff > 6) diff -= 12;
    return LETTERS[letter] + accidental(diff);
  });
}

/** Sharps (positive) or flats (negative) in the key signature. */
export function keySignature(key: Key): number {
  const names = spellScale({ tonicPc: parentMajorPc(key), mode: 'major' });
  let n = 0;
  for (const s of names) n += [...s].filter((c) => c === '♯').length - [...s].filter((c) => c === '♭').length;
  return n;
}

/** Name of a pitch class in a key: scale notes by the key, others with the key's kind of accidental. */
export function spellPc(pc: number, key: Key): string {
  pc = ((pc % 12) + 12) % 12;
  const names = spellScale(key);
  const d = scalePcs(key).indexOf(pc);
  if (d >= 0) return names[d];
  const flats = keySignature(key) < 0;
  return (flats ? ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'] : ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'])[pc];
}

export function spellPitch(pitch: number, key: Key): string {
  const r = Math.round(pitch);
  const name = spellPc(r, key);
  // B♯ belongs to the octave below its pitch number, C♭ to the one above
  let octave = Math.floor(r / 12) - 1;
  if (name.startsWith('B') && pcOf(r) === 0) octave -= 1;
  if (name.startsWith('C') && pcOf(r) === 11) octave += 1;
  return name + octave;
}

export function keyName(key: Key): string {
  return `${spellScale(key)[0]} ${MODE_NAMES[key.mode]}`;
}

// --- detection -----------------------------------------------------------

export interface KeyCandidate extends Key {
  confidence: number; // 0..1, softmax over the candidates
  /** Other modes on the same tonic that fit just as well, because the tune skips the degree that tells them apart. */
  alsoFits: Mode[];
  explanation: string[];
}

export interface KeyResult {
  candidates: KeyCandidate[]; // best first, at most KEY.maxCandidates
  ambiguous: boolean;
  distinctPcs: number;
}

export interface DetectOptions {
  beatsPerBar: number;
}

/** Duration-weighted pitch-class profile (section 6, input weights). */
export function pcWeights(notes: Note[], opts: DetectOptions): number[] {
  const w = new Array(12).fill(0);
  if (!notes.length) return w;
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick);
  const barTicks = opts.beatsPerBar * PPQ;
  sorted.forEach((n, i) => {
    let x = n.durTick / PPQ;
    const inBar = ((n.startTick % barTicks) + barTicks) % barTicks;
    const strong = inBar === 0 || (opts.beatsPerBar === 4 && inBar === 2 * PPQ);
    if (strong) x *= KEY.strongBeat;
    if (i === sorted.length - 1) x *= KEY.finalNote;
    if (i === 0) x *= KEY.firstNote;
    w[pcOf(n.pitch)] += x;
  });
  return w;
}

function setScore(w: number[], pcs: number[]): number {
  let s = 0;
  for (let pc = 0; pc < 12; pc++) s += pcs.includes(pc) ? w[pc] : -KEY.outsidePenalty * w[pc];
  return s;
}

/**
 * Rank keys for a melody. A short tune is often truly ambiguous, so this
 * returns a ranked list with reasons, never a single answer.
 */
export function detectKey(notes: Note[], opts: DetectOptions): KeyResult {
  const raw = pcWeights(notes, opts);
  const total = raw.reduce((a, b) => a + b, 0);
  const present = raw.map((x) => x > 0);
  const distinctPcs = present.filter(Boolean).length;
  if (!total) return { candidates: [], ambiguous: true, distinctPcs: 0 };
  // Normalize so the fixed bonuses below weigh the same for short and long tunes.
  const w = raw.map((x) => (x / total) * KEY.normTotal);
  const sorted = [...notes].sort((a, b) => a.startTick - b.startTick);
  const firstPc = pcOf(sorted[0].pitch);
  const lastPc = pcOf(sorted[sorted.length - 1].pitch);

  // Step A: which set of notes. Diatonic sets cover all seven church modes;
  // harmonic minor is its own set. Pentatonic tunes fit several diatonic sets
  // equally, which step A keeps and the ambiguity check reports.
  type SetCand = { pcs: number[]; tonics: { pc: number; mode: Mode }[]; score: number };
  const sets: SetCand[] = [];
  const diatonic: Mode[] = ['major', 'dorian', 'phrygian', 'lydian', 'mixolydian', 'minor', 'locrian'];
  for (let t = 0; t < 12; t++) {
    const pcs = scalePcs({ tonicPc: t, mode: 'major' });
    sets.push({ pcs, score: setScore(w, pcs), tonics: diatonic.map((m) => ({ pc: (t + SCALES.major[PARENT_DEGREE[m]]) % 12, mode: m })) });
    const hm = scalePcs({ tonicPc: t, mode: 'harmonicMinor' });
    sets.push({ pcs: hm, score: setScore(w, hm), tonics: [{ pc: t, mode: 'harmonicMinor' }] });
  }
  const best = Math.max(...sets.map((s) => s.score));
  const kept = sets.filter((s) => s.score >= best - KEY.setMargin * KEY.normTotal);

  // Step B: which note is home.
  type Scored = { key: Key; score: number; fit: number };
  const scored: Scored[] = [];
  for (const s of kept) {
    for (const { pc, mode } of s.tonics) {
      const sc = SCALES[mode];
      const third = (pc + sc[2]) % 12;
      const fifth = (pc + sc[4]) % 12;
      let score = 3 * w[pc] + 2 * w[fifth] + 1 * w[third];
      if (lastPc === pc) score += KEY.endsOnTonic;
      if (firstPc === pc || firstPc === fifth) score += KEY.startsOnTonicOrFifth;
      if (mode === 'locrian') score -= KEY.locrianPenalty;
      // A harmonic minor reading needs its raised 7th; otherwise it is the natural minor.
      if (mode === 'harmonicMinor' && !present[(pc + 11) % 12]) score -= KEY.locrianPenalty;
      scored.push({ key: { tonicPc: pc, mode }, score: score + s.score, fit: s.score });
    }
  }

  // Merge readings on the same tonic whose scales agree on every note the tune uses.
  const used = [...Array(12).keys()].filter((pc) => present[pc]);
  const groups = new Map<string, { members: Scored[] }>();
  for (const c of scored) {
    const pcs = scalePcs(c.key);
    const sig = c.key.tonicPc + ':' + used.filter((pc) => pcs.includes(pc)).join(',');
    const g = groups.get(sig) ?? { members: [] };
    g.members.push(c);
    groups.set(sig, g);
  }
  const merged = [...groups.values()].map((g) => {
    // Members agree on every note used, so they differ only by penalties.
    // Name the plainest of the best-scoring ones.
    const best = Math.max(...g.members.map((m) => m.score));
    const named = g.members
      .filter((m) => m.score >= best - 1e-9)
      .sort((a, b) => PREFERENCE.indexOf(a.key.mode) - PREFERENCE.indexOf(b.key.mode))[0];
    const alsoFits = [...new Set(g.members.map((m) => m.key.mode))].filter(
      (m) => m !== named.key.mode && m !== 'locrian' && m !== 'harmonicMinor',
    );
    return { key: named.key, score: best, fit: named.fit, alsoFits };
  });
  merged.sort((a, b) => b.score - a.score);

  const top = merged.slice(0, KEY.maxCandidates);
  const exps = top.map((m) => Math.exp((m.score - top[0].score) / KEY.softmaxTemp));
  const sum = exps.reduce((a, b) => a + b, 0);
  const candidates: KeyCandidate[] = top.map((m, i) => ({
    ...m.key,
    confidence: exps[i] / sum,
    alsoFits: m.alsoFits,
    explanation: explain(m.key, m.alsoFits, raw, present, lastPc, distinctPcs),
  }));

  const first = candidates[0];
  const ambiguous =
    distinctPcs < KEY.minDistinctPcs ||
    first.alsoFits.length > 0 ||
    (candidates[1] !== undefined && candidates[1].confidence > first.confidence * KEY.closeRatio);
  return { candidates, ambiguous, distinctPcs };
}

function explain(key: Key, alsoFits: Mode[], w: number[], present: boolean[], lastPc: number, distinct: number): string[] {
  const name = keyName(key);
  const tonic = spellScale(key)[0];
  const pcs = scalePcs(key);
  const lines: string[] = [];
  const total = w.reduce((a, b) => a + b, 0);
  const outside = [...Array(12).keys()].filter((pc) => present[pc] && !pcs.includes(pc));
  const outsideShare = outside.reduce((a, pc) => a + w[pc], 0) / total;
  let fit: string;
  if (!outside.length) fit = `All notes fit ${name}`;
  else if (outsideShare < 0.1) fit = `Nearly all notes fit ${name} (${outside.map((pc) => spellPc(pc, key)).join(', ')} ${outside.length === 1 ? 'is' : 'are'} outside it)`;
  else fit = `Most notes fit ${name}, but ${outside.map((pc) => spellPc(pc, key)).join(', ')} ${outside.length === 1 ? 'does' : 'do'} not`;
  fit += lastPc === key.tonicPc ? ` and the tune ends on ${tonic}.` : `. The tune ends on ${spellPc(lastPc, key)}, not on ${tonic}.`;
  lines.push(fit);

  const ch = CHARACTERISTIC[key.mode];
  if (ch) {
    const pc = pcs[ch.degree];
    if (present[pc]) {
      const n = spellPc(pc, key);
      const shown = n.length === 1 ? `${n} natural` : n;
      lines.push(`The ${shown} (the ${ch.label}) is what makes it ${MODE_NAMES[key.mode]} rather than ${tonic} ${MODE_NAMES[ch.vs]}.`);
    }
  }
  if (alsoFits.length) {
    const missing = missingDegrees(key, alsoFits, present);
    const others = alsoFits.map((m) => `${tonic} ${MODE_NAMES[m]}`);
    const list = [name, ...others];
    const joined = list.length === 2 ? `${list[0]} or ${list[1]}` : `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;
    const degreeText = missing.length ? `No ${missing.map((d) => ORDINAL[d]).join(' or ')} degree appears, so` : 'So';
    lines.push(`${degreeText} this could be ${joined}.`);
  }
  if (distinct === 5 && alsoFits.length) lines.push('The tune uses five different notes, a pentatonic scale, which fits several modes.');
  else if (distinct < KEY.minDistinctPcs) lines.push(`The tune uses only ${distinct} different note${distinct === 1 ? '' : 's'}, too few to be sure of the key.`);
  return lines;
}

/** Degrees of the named mode that the tune never uses and that would tell it apart from the other readings. */
function missingDegrees(key: Key, others: Mode[], present: boolean[]): number[] {
  const mine = SCALES[key.mode];
  const out: number[] = [];
  for (let d = 0; d < 7; d++) {
    if (others.some((m) => SCALES[m][d] !== mine[d]) && !present[(key.tonicPc + mine[d]) % 12] && !others.some((m) => present[(key.tonicPc + SCALES[m][d]) % 12])) out.push(d);
  }
  return out;
}

// --- editing operations --------------------------------------------------

/**
 * Scale snapping. An out-of-scale recorded note moves to a neighbouring scale
 * note only if its sung pitch leaned that way: within KEY.snapCents of the
 * midpoint toward it. Otherwise it stays chromatic. Never silent: the
 * original pitch is kept in snappedFrom. Returns how many notes moved.
 */
export function snapToScale(notes: Note[], key: Key): number {
  let moved = 0;
  const pcs = scalePcs(key);
  const isIn = (p: number) => pcs.includes(pcOf(p));
  for (const n of notes) {
    if (n.snappedFrom !== undefined || !n.raw || isIn(n.pitch)) continue;
    const f = n.raw.pitchFloat;
    let target: number | null = null;
    for (const dir of [1, -1]) {
      let q = n.pitch + dir;
      while (!isIn(q)) q += dir;
      const mid = (n.pitch + q) / 2;
      // inside the window around the midpoint, or past it
      const reach = mid - dir * (KEY.snapCents / 100);
      if (dir > 0 ? f >= reach : f <= reach) {
        if (target === null || Math.abs(q - f) < Math.abs(target - f)) target = q;
      }
    }
    if (target !== null) {
      n.snappedFrom = n.pitch;
      n.pitch = target;
      moved++;
    }
  }
  return moved;
}

export function unsnap(notes: Note[]): number {
  let n = 0;
  for (const x of notes) {
    if (x.snappedFrom === undefined) continue;
    x.pitch = x.snappedFrom;
    delete x.snappedFrom;
    n++;
  }
  return n;
}

/** Transpose notes (and their raw pitch) by semitones. The caller moves the key. */
export function transposeNotes(notes: Note[], semis: number): void {
  for (const n of notes) {
    n.pitch += semis;
    if (n.raw) n.raw = { ...n.raw, pitchFloat: n.raw.pitchFloat + semis };
    if (n.snappedFrom !== undefined) n.snappedFrom += semis;
  }
}

/**
 * Change mode: move every scale note to the same degree of the new mode on
 * the same tonic (C major → C minor lowers E, A and B). Chromatic notes stay.
 */
export function changeMode(notes: Note[], key: Key, to: Mode): void {
  const from = SCALES[key.mode];
  const target = SCALES[to];
  for (const n of notes) {
    const d = degreeOf(n.pitch, key);
    if (d < 0) continue;
    const shift = target[d] - from[d];
    if (!shift) continue;
    n.pitch += shift;
    if (n.raw) n.raw = { ...n.raw, pitchFloat: n.raw.pitchFloat + shift };
    delete n.snappedFrom;
  }
}
