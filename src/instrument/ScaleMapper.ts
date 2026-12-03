import type { RootNote, ScaleType } from '@/instrument/InstrumentConfig';

/**
 * Chromatic pitch classes in ascending semitone order starting from C.
 */
export const NOTE_NAMES: readonly RootNote[] = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

/**
 * Semitone offsets from the root note for each supported AIRHARP scale.
 * - `major`: Ionian diatonic (1, 2, 3, 4, 5, 6, 7)
 * - `minor`: Natural minor / Aeolian (1, 2, b3, 4, 5, b6, b7)
 * - `pentatonic`: Major pentatonic (1, 2, 3, 5, 6)
 * - `suspended`: Suspended / Egyptian pentatonic (1, 2, 4, 5, b7)
 */
export const SCALE_INTERVALS: Record<ScaleType, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  suspended: [0, 2, 5, 7, 10],
} as const;

export const DEFAULT_BASE_OCTAVE = 4;
export const A4_MIDI_NOTE = 69;
export const A4_FREQUENCY_HZ = 440;
export const MIN_MIDI_NOTE = 0;
export const MAX_MIDI_NOTE = 127;

export interface ScaleNote {
  readonly midi: number;
  readonly note: string;
  readonly frequencyHz: number;
  readonly pitchClass: RootNote;
  readonly octave: number;
  readonly scaleDegree: number;
}

const ROOT_NOTE_TO_SEMITONE: Record<RootNote, number> = {
  C: 0,
  'C#': 1,
  D: 2,
  'D#': 3,
  E: 4,
  F: 5,
  'F#': 6,
  G: 7,
  'G#': 8,
  A: 9,
  'A#': 10,
  B: 11,
};

/**
 * Returns the semitone index `[0, 11]` for a `RootNote` (`C` = 0 .. `B` = 11).
 */
export function rootNoteToSemitone(rootNote: RootNote): number {
  return ROOT_NOTE_TO_SEMITONE[rootNote];
}

/**
 * Converts a MIDI note number to equal-temperament frequency in Hz (`A4 = 440 Hz`).
 */
export function midiToFrequencyHz(midi: number): number {
  if (!Number.isFinite(midi)) {
    throw new Error(`Invalid MIDI note number: ${String(midi)}`);
  }
  return A4_FREQUENCY_HZ * Math.pow(2, (midi - A4_MIDI_NOTE) / 12);
}

/**
 * Converts an integer MIDI note number to scientific pitch notation (e.g. `60` -> `'C4'`, `67` -> `'G4'`).
 */
export function midiToNoteName(midi: number): string {
  if (!Number.isFinite(midi)) {
    throw new Error(`Invalid MIDI note number: ${String(midi)}`);
  }
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const pitchIndex = ((rounded % 12) + 12) % 12;
  const pitchClass = NOTE_NAMES[pitchIndex] ?? 'C';
  return `${pitchClass}${String(octave)}`;
}

/**
 * Deterministically builds an ascending sequence of `count` `ScaleNote` entries
 * for the given `rootNote`, `scale`, and `baseOctave` (default: `4`, where `C4` = MIDI 60).
 */
export function buildScaleNotes(
  rootNote: RootNote,
  scale: ScaleType,
  count: number,
  baseOctave: number = DEFAULT_BASE_OCTAVE,
): readonly ScaleNote[] {
  if (!Number.isFinite(count) || count <= 0) {
    return [];
  }

  const safeCount = Math.floor(count);
  const safeBaseOctave = Number.isFinite(baseOctave)
    ? Math.trunc(baseOctave)
    : DEFAULT_BASE_OCTAVE;

  const intervals = SCALE_INTERVALS[scale];
  const scaleLength = intervals.length;
  const rootMidi = (safeBaseOctave + 1) * 12 + rootNoteToSemitone(rootNote);
  const notes: ScaleNote[] = [];

  for (let i = 0; i < safeCount; i += 1) {
    const octaveOffset = Math.floor(i / scaleLength);
    const degreeIndex = i % scaleLength;
    const semitoneOffset = intervals[degreeIndex] ?? 0;
    const rawMidi = rootMidi + octaveOffset * 12 + semitoneOffset;
    const midi = Math.min(MAX_MIDI_NOTE, Math.max(MIN_MIDI_NOTE, rawMidi));
    const octave = Math.floor(midi / 12) - 1;
    const pitchIndex = ((midi % 12) + 12) % 12;
    const pitchClass = NOTE_NAMES[pitchIndex] ?? 'C';

    notes.push({
      midi,
      note: `${pitchClass}${String(octave)}`,
      frequencyHz: midiToFrequencyHz(midi),
      pitchClass,
      octave,
      scaleDegree: degreeIndex,
    });
  }

  return notes;
}
