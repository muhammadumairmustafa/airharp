export type QualityMode = 'performance' | 'balanced' | 'quality';

export type ScaleType = 'major' | 'minor' | 'pentatonic' | 'suspended';

export type RootNote =
  'C' | 'C#' | 'D' | 'D#' | 'E' | 'F' | 'F#' | 'G' | 'G#' | 'A' | 'A#' | 'B';

export type SoundPresetId =
  'ethereal-harp' | 'glass-synth' | 'deep-resonance' | 'atmosphere';

export type VisualPresetId = 'aurora' | 'ion' | 'ember' | 'void' | 'prism';

export type InputMode = 'unselected' | 'camera' | 'demo';

export type HandMode = 'one-hand' | 'two-hand';

export interface InstrumentSettings {
  readonly stringCount: number;
  readonly rootNote: RootNote;
  readonly scale: ScaleType;
  readonly soundPreset: SoundPresetId;
  readonly visualPreset: VisualPresetId;
  readonly qualityMode: QualityMode;
  readonly handMode: HandMode;
  readonly showLandmarkOverlay: boolean;
  readonly masterVolume: number;
  readonly reverbAmount: number;
  readonly delayAmount: number;
}

export const DEFAULT_INSTRUMENT_SETTINGS: InstrumentSettings = {
  stringCount: 12,
  rootNote: 'C',
  scale: 'pentatonic',
  soundPreset: 'ethereal-harp',
  visualPreset: 'aurora',
  qualityMode: 'balanced',
  handMode: 'one-hand',
  showLandmarkOverlay: true,
  masterVolume: 0.78,
  reverbAmount: 0.35,
  delayAmount: 0.18,
};

export const MIN_STRING_COUNT = 8;
export const MAX_STRING_COUNT = 16;
