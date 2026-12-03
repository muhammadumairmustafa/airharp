import {
  DEFAULT_INSTRUMENT_SETTINGS,
  MAX_STRING_COUNT,
  MIN_STRING_COUNT,
  type RootNote,
  type ScaleType,
} from '@/instrument/InstrumentConfig';
import { buildScaleNotes, DEFAULT_BASE_OCTAVE } from '@/instrument/ScaleMapper';
import { clampNormalizedCoordinate } from '@/vision/landmarkTypes';

export const DEFAULT_STRING_X_MIN = 0.12;
export const DEFAULT_STRING_X_MAX = 0.88;
export const DEFAULT_STRING_Y_TOP = 0.15;
export const DEFAULT_STRING_Y_BOTTOM = 0.85;

/**
 * Canonical virtual string descriptor shared between gesture crossing detection,
 * debug plane visualization, audio synthesis, and the 3D scene.
 */
export interface VirtualString {
  readonly stringId: string;
  readonly index: number;
  readonly note: string;
  readonly frequencyHz: number;
  readonly midi: number;
  /** Canonical normalized horizontal position in `[0, 1]` (left-to-right). */
  readonly x: number;
  /** Canonical normalized top endpoint in `[0, 1]` (top-to-bottom). */
  readonly yTop: number;
  /** Canonical normalized bottom endpoint in `[0, 1]` (top-to-bottom). */
  readonly yBottom: number;
}

export interface StringLayoutOptions {
  readonly stringCount?: number;
  readonly rootNote?: RootNote;
  readonly scale?: ScaleType;
  readonly baseOctave?: number;
  readonly xMin?: number;
  readonly xMax?: number;
  readonly yTop?: number;
  readonly yBottom?: number;
}

/**
 * Clamps and rounds a requested string count into `[MIN_STRING_COUNT, MAX_STRING_COUNT]` (`[8, 16]`).
 */
export function clampStringCount(stringCount: number): number {
  if (!Number.isFinite(stringCount)) {
    return DEFAULT_INSTRUMENT_SETTINGS.stringCount;
  }
  const rounded = Math.round(stringCount);
  return Math.min(MAX_STRING_COUNT, Math.max(MIN_STRING_COUNT, rounded));
}

function resolveHorizontalBounds(
  xMinInput: number | undefined,
  xMaxInput: number | undefined,
): { readonly min: number; readonly max: number } {
  const minCandidate =
    xMinInput !== undefined && Number.isFinite(xMinInput)
      ? clampNormalizedCoordinate(xMinInput)
      : DEFAULT_STRING_X_MIN;
  const maxCandidate =
    xMaxInput !== undefined && Number.isFinite(xMaxInput)
      ? clampNormalizedCoordinate(xMaxInput)
      : DEFAULT_STRING_X_MAX;

  if (minCandidate < maxCandidate) {
    return { min: minCandidate, max: maxCandidate };
  }
  return { min: DEFAULT_STRING_X_MIN, max: DEFAULT_STRING_X_MAX };
}

function resolveVerticalBounds(
  yTopInput: number | undefined,
  yBottomInput: number | undefined,
): { readonly top: number; readonly bottom: number } {
  const topCandidate =
    yTopInput !== undefined && Number.isFinite(yTopInput)
      ? clampNormalizedCoordinate(yTopInput)
      : DEFAULT_STRING_Y_TOP;
  const bottomCandidate =
    yBottomInput !== undefined && Number.isFinite(yBottomInput)
      ? clampNormalizedCoordinate(yBottomInput)
      : DEFAULT_STRING_Y_BOTTOM;

  if (topCandidate < bottomCandidate) {
    return { top: topCandidate, bottom: bottomCandidate };
  }
  return { top: DEFAULT_STRING_Y_TOP, bottom: DEFAULT_STRING_Y_BOTTOM };
}

/**
 * Builds the deterministic `VirtualString[]` array in canonical normalized coordinates
 * for the requested string count (`8`–`16`), root note, and musical scale.
 */
export function buildStringLayout(
  options: StringLayoutOptions = {},
): readonly VirtualString[] {
  const count = clampStringCount(
    options.stringCount ?? DEFAULT_INSTRUMENT_SETTINGS.stringCount,
  );
  const rootNote = options.rootNote ?? DEFAULT_INSTRUMENT_SETTINGS.rootNote;
  const scale = options.scale ?? DEFAULT_INSTRUMENT_SETTINGS.scale;
  const baseOctave = options.baseOctave ?? DEFAULT_BASE_OCTAVE;

  const { min: xMin, max: xMax } = resolveHorizontalBounds(options.xMin, options.xMax);
  const { top: yTop, bottom: yBottom } = resolveVerticalBounds(
    options.yTop,
    options.yBottom,
  );

  const scaleNotes = buildScaleNotes(rootNote, scale, count, baseOctave);
  const strings: VirtualString[] = [];

  for (let index = 0; index < count; index += 1) {
    const scaleNote = scaleNotes[index];
    if (!scaleNote) {
      continue;
    }

    const ratio = count > 1 ? index / (count - 1) : 0.5;
    const x = xMin + ratio * (xMax - xMin);

    strings.push({
      stringId: `string-${String(index + 1).padStart(2, '0')}`,
      index,
      note: scaleNote.note,
      frequencyHz: scaleNote.frequencyHz,
      midi: scaleNote.midi,
      x,
      yTop,
      yBottom,
    });
  }

  return strings;
}

/**
 * Finds a `VirtualString` by its `stringId`, returning `undefined` when absent.
 */
export function findStringById(
  strings: readonly VirtualString[],
  stringId: string,
): VirtualString | undefined {
  return strings.find((item) => item.stringId === stringId);
}
