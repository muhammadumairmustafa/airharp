import {
  DEFAULT_INSTRUMENT_SETTINGS,
  MAX_STRING_COUNT,
  MIN_STRING_COUNT,
  type HandMode,
  type InstrumentSettings,
  type QualityMode,
  type RootNote,
  type ScaleType,
  type SoundPresetId,
  type VisualPresetId,
} from '@/instrument/InstrumentConfig';
import { clampUnit } from '@/instrument/PluckEvent';
import { type AirharpDatabase } from '@/storage/database';
import {
  IDENTITY_CALIBRATION,
  normalizeCalibrationTransform,
  type CalibrationTransform,
} from '@/vision/coordinateMapping';

export const INSTRUMENT_PREFERENCES_KEY = 'instrument-preferences';

export interface InstrumentPreferences {
  readonly settings: InstrumentSettings;
  readonly calibration: CalibrationTransform;
}

export const DEFAULT_INSTRUMENT_PREFERENCES: InstrumentPreferences = {
  settings: DEFAULT_INSTRUMENT_SETTINGS,
  calibration: IDENTITY_CALIBRATION,
};

export interface LoadInstrumentPreferencesOptions {
  readonly fallbackOnError?: boolean;
}

const VALID_ROOT_NOTES = new Set<RootNote>([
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
]);

const VALID_SCALES = new Set<ScaleType>(['major', 'minor', 'pentatonic', 'suspended']);

const VALID_SOUND_PRESETS = new Set<SoundPresetId>([
  'ethereal-harp',
  'glass-synth',
  'deep-resonance',
  'atmosphere',
]);

const VALID_VISUAL_PRESETS = new Set<VisualPresetId>([
  'aurora',
  'ion',
  'ember',
  'void',
  'prism',
]);

const VALID_QUALITY_MODES = new Set<QualityMode>(['performance', 'balanced', 'quality']);

const VALID_HAND_MODES = new Set<HandMode>(['one-hand', 'two-hand']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function pickFromSet<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  fallback: T,
): T {
  return typeof value === 'string' && allowed.has(value as T) ? (value as T) : fallback;
}

function sanitizeStringCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_INSTRUMENT_SETTINGS.stringCount;
  }
  return Math.min(MAX_STRING_COUNT, Math.max(MIN_STRING_COUNT, Math.round(value)));
}

function sanitizeUnitNumber(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return clampUnit(value);
}

export function sanitizeInstrumentSettings(raw: unknown): InstrumentSettings {
  if (!isRecord(raw)) {
    return DEFAULT_INSTRUMENT_SETTINGS;
  }

  return {
    stringCount: sanitizeStringCount(raw.stringCount),
    rootNote: pickFromSet(
      raw.rootNote,
      VALID_ROOT_NOTES,
      DEFAULT_INSTRUMENT_SETTINGS.rootNote,
    ),
    scale: pickFromSet(raw.scale, VALID_SCALES, DEFAULT_INSTRUMENT_SETTINGS.scale),
    soundPreset: pickFromSet(
      raw.soundPreset,
      VALID_SOUND_PRESETS,
      DEFAULT_INSTRUMENT_SETTINGS.soundPreset,
    ),
    visualPreset: pickFromSet(
      raw.visualPreset,
      VALID_VISUAL_PRESETS,
      DEFAULT_INSTRUMENT_SETTINGS.visualPreset,
    ),
    qualityMode: pickFromSet(
      raw.qualityMode,
      VALID_QUALITY_MODES,
      DEFAULT_INSTRUMENT_SETTINGS.qualityMode,
    ),
    handMode: pickFromSet(
      raw.handMode,
      VALID_HAND_MODES,
      DEFAULT_INSTRUMENT_SETTINGS.handMode,
    ),
    showLandmarkOverlay:
      typeof raw.showLandmarkOverlay === 'boolean'
        ? raw.showLandmarkOverlay
        : DEFAULT_INSTRUMENT_SETTINGS.showLandmarkOverlay,
    masterVolume: sanitizeUnitNumber(
      raw.masterVolume,
      DEFAULT_INSTRUMENT_SETTINGS.masterVolume,
    ),
    reverbAmount: sanitizeUnitNumber(
      raw.reverbAmount,
      DEFAULT_INSTRUMENT_SETTINGS.reverbAmount,
    ),
    delayAmount: sanitizeUnitNumber(
      raw.delayAmount,
      DEFAULT_INSTRUMENT_SETTINGS.delayAmount,
    ),
  };
}

function sanitizeCalibrationInput(raw: unknown): CalibrationTransform {
  if (!isRecord(raw)) {
    return IDENTITY_CALIBRATION;
  }

  return normalizeCalibrationTransform({
    offsetX: typeof raw.offsetX === 'number' ? raw.offsetX : undefined,
    offsetY: typeof raw.offsetY === 'number' ? raw.offsetY : undefined,
    scaleX: typeof raw.scaleX === 'number' ? raw.scaleX : undefined,
    scaleY: typeof raw.scaleY === 'number' ? raw.scaleY : undefined,
  });
}

export function sanitizeInstrumentPreferences(raw: unknown): InstrumentPreferences {
  if (!isRecord(raw)) {
    return DEFAULT_INSTRUMENT_PREFERENCES;
  }

  return {
    settings: sanitizeInstrumentSettings(raw.settings),
    calibration: sanitizeCalibrationInput(raw.calibration),
  };
}

export async function loadInstrumentPreferences(
  db: AirharpDatabase,
  options: LoadInstrumentPreferencesOptions = {},
): Promise<InstrumentPreferences> {
  try {
    const stored = await db.getPreference(INSTRUMENT_PREFERENCES_KEY);
    if (stored === null) {
      return DEFAULT_INSTRUMENT_PREFERENCES;
    }
    return sanitizeInstrumentPreferences(stored);
  } catch (error: unknown) {
    if (options.fallbackOnError) {
      return DEFAULT_INSTRUMENT_PREFERENCES;
    }
    throw error;
  }
}

export async function saveInstrumentPreferences(
  db: AirharpDatabase,
  prefs: {
    readonly settings?: Partial<InstrumentSettings>;
    readonly calibration?: Partial<CalibrationTransform>;
  },
): Promise<InstrumentPreferences> {
  const normalized: InstrumentPreferences = {
    settings: sanitizeInstrumentSettings({
      ...DEFAULT_INSTRUMENT_SETTINGS,
      ...prefs.settings,
    }),
    calibration: normalizeCalibrationTransform(prefs.calibration),
  };

  await db.setPreference(INSTRUMENT_PREFERENCES_KEY, normalized);
  return normalized;
}
