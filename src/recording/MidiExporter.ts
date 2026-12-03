import { Midi } from '@tonejs/midi';
import type { SoundPresetId } from '@/instrument/InstrumentConfig';
import { clampUnit } from '@/instrument/PluckEvent';
import { buildExportFilename } from '@/recording/JsonExporter';
import type { PerformanceRecord, RecordedPluckEvent } from '@/storage/database';

export const DEFAULT_MIDI_GATE_DURATION_SEC = 0.45;
export const DEFAULT_MIDI_TEMPO_BPM = 120;
export const MIDI_MIME_TYPE = 'audio/midi';

const NOTE_PITCH_CLASS_TO_SEMITONE: Record<string, number> = {
  C: 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  F: 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
};

/**
 * General MIDI program numbers (0-indexed) approximating each AIRHARP sound preset.
 */
const SOUND_PRESET_GM_PROGRAM: Record<SoundPresetId, number> = {
  'ethereal-harp': 46, // Orchestral Harp
  'glass-synth': 98, // FX 3 (crystal)
  'deep-resonance': 89, // Pad 2 (warm)
  atmosphere: 88, // Pad 1 (new age)
};

export interface MidiExportOptions {
  /** Plucked note gate duration in seconds. Defaults to `0.45`. */
  readonly gateDurationSec?: number;
  /** Header tempo in BPM. Defaults to `120`. */
  readonly tempoBpm?: number;
}

export interface MidiExportResult {
  readonly bytes: Uint8Array;
  readonly blob: Blob;
  readonly filename: string;
  readonly noteCount: number;
  readonly durationSeconds: number;
}

export function clampMidiNumber(midi: number): number {
  if (!Number.isFinite(midi)) {
    return 60;
  }
  return Math.min(127, Math.max(0, Math.round(midi)));
}

export function frequencyHzToMidi(frequencyHz: number): number | null {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) {
    return null;
  }
  return clampMidiNumber(69 + 12 * Math.log2(frequencyHz / 440));
}

export function noteNameToMidi(note: string): number | null {
  const match = /^([A-Ga-g])([#bB]?)(-?\d+)$/.exec(note.trim());
  if (!match) {
    return null;
  }
  const letter = (match[1] ?? '').toUpperCase();
  const accidental = (match[2] ?? '').toUpperCase();
  const octaveStr = match[3];
  if (!octaveStr) {
    return null;
  }

  const pitchKey = `${letter}${accidental}`;
  const semitone = NOTE_PITCH_CLASS_TO_SEMITONE[pitchKey];
  if (semitone === undefined) {
    return null;
  }

  const octave = Number.parseInt(octaveStr, 10);
  if (!Number.isFinite(octave)) {
    return null;
  }

  return clampMidiNumber((octave + 1) * 12 + semitone);
}

export function resolveEventMidiPitch(
  event: Pick<RecordedPluckEvent, 'note' | 'frequencyHz'>,
): number {
  const fromNote = noteNameToMidi(event.note);
  if (fromNote !== null) {
    return fromNote;
  }

  const fromFreq = frequencyHzToMidi(event.frequencyHz);
  if (fromFreq !== null) {
    return fromFreq;
  }

  throw new Error(
    `Cannot resolve MIDI pitch from note "${event.note}" or frequency ${String(event.frequencyHz)}.`,
  );
}

export function exportPerformanceMidi(
  record: PerformanceRecord,
  options: MidiExportOptions = {},
): MidiExportResult {
  const gateDurationSec =
    options.gateDurationSec !== undefined &&
    Number.isFinite(options.gateDurationSec) &&
    options.gateDurationSec > 0
      ? options.gateDurationSec
      : DEFAULT_MIDI_GATE_DURATION_SEC;

  const tempoBpm =
    options.tempoBpm !== undefined &&
    Number.isFinite(options.tempoBpm) &&
    options.tempoBpm > 0
      ? options.tempoBpm
      : DEFAULT_MIDI_TEMPO_BPM;

  const midi = new Midi();
  midi.name = record.name;
  midi.header.setTempo(tempoBpm);

  const track = midi.addTrack();
  track.name = record.name;
  track.channel = 0;
  track.instrument.number = SOUND_PRESET_GM_PROGRAM[record.soundPreset];

  const sortedEvents = [...record.events].sort((a, b) => a.offsetMs - b.offsetMs);

  for (const event of sortedEvents) {
    const midiPitch = resolveEventMidiPitch(event);
    const timeSeconds = Number.isFinite(event.offsetMs)
      ? Math.max(0, event.offsetMs / 1000)
      : 0;
    // Clamp MIDI velocity above 1/127 so quiet plucks never serialize as MIDI note-off (0).
    const velocity = Math.max(1 / 127, clampUnit(event.velocity));

    track.addNote({
      midi: midiPitch,
      time: timeSeconds,
      duration: gateDurationSec,
      velocity,
    });
  }

  const rawBytes = midi.toArray();
  const bytes = new Uint8Array(rawBytes);
  const blob = new Blob([bytes], { type: MIDI_MIME_TYPE });

  return {
    bytes,
    blob,
    filename: buildExportFilename(record.name, 'mid'),
    noteCount: sortedEvents.length,
    durationSeconds: midi.duration,
  };
}
