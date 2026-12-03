import type { SoundPresetId } from '@/instrument/InstrumentConfig';

export interface SoundPresetPartial {
  /** Multiplier relative to the plucked fundamental frequency. */
  readonly ratio: number;
  readonly waveform: OscillatorType;
  /** Relative partial amplitude before preset baseGain and velocity scaling. */
  readonly gain: number;
  readonly detuneCents?: number;
  /** Scales how quickly higher partials damp relative to the fundamental. */
  readonly decayMultiplier?: number;
}

export interface SoundPresetEnvelope {
  readonly attackSec: number;
  readonly holdSec: number;
  readonly decaySec: number;
  readonly sustainLevel: number;
  readonly releaseSec: number;
}

export interface SoundPresetFilter {
  readonly type: BiquadFilterType;
  readonly baseCutoffHz: number;
  readonly velocityCutoffBoostHz: number;
  readonly envelopePeakMultiplier: number;
  readonly q: number;
  readonly velocitySensitivity: number;
}

export interface SoundPresetDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly partials: readonly SoundPresetPartial[];
  readonly envelope: SoundPresetEnvelope;
  readonly filter: SoundPresetFilter;
  readonly defaultReverbSend: number;
  readonly defaultDelaySend: number;
  readonly baseGain: number;
}

export const SOUND_PRESETS: Readonly<Record<SoundPresetId, SoundPresetDefinition>> = {
  'ethereal-harp': {
    id: 'ethereal-harp',
    label: 'Ethereal Harp',
    description:
      'Plucked, airy harmonic partials with a damped lowpass envelope and controlled tail.',
    partials: [
      {
        ratio: 1,
        waveform: 'triangle',
        gain: 0.72,
        detuneCents: 0,
        decayMultiplier: 1,
      },
      {
        ratio: 2,
        waveform: 'sine',
        gain: 0.34,
        detuneCents: 3,
        decayMultiplier: 0.65,
      },
      {
        ratio: 3,
        waveform: 'sine',
        gain: 0.14,
        detuneCents: -4,
        decayMultiplier: 0.42,
      },
    ],
    envelope: {
      attackSec: 0.008,
      holdSec: 0.12,
      decaySec: 0.75,
      sustainLevel: 0.18,
      releaseSec: 1.65,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 950,
      velocityCutoffBoostHz: 2800,
      envelopePeakMultiplier: 2.2,
      q: 1.1,
      velocitySensitivity: 0.8,
    },
    defaultReverbSend: 0.42,
    defaultDelaySend: 0.22,
    baseGain: 0.28,
  },
  'glass-synth': {
    id: 'glass-synth',
    label: 'Glass Synth',
    description:
      'Crystalline bright transient with bell-like harmonic and metallic partial ratios.',
    partials: [
      {
        ratio: 1,
        waveform: 'sine',
        gain: 0.68,
        detuneCents: 0,
        decayMultiplier: 1,
      },
      {
        ratio: 2,
        waveform: 'triangle',
        gain: 0.32,
        detuneCents: 2,
        decayMultiplier: 0.72,
      },
      {
        ratio: 2.756,
        waveform: 'sine',
        gain: 0.22,
        detuneCents: -3,
        decayMultiplier: 0.48,
      },
      {
        ratio: 4.02,
        waveform: 'sine',
        gain: 0.12,
        detuneCents: 4,
        decayMultiplier: 0.32,
      },
    ],
    envelope: {
      attackSec: 0.004,
      holdSec: 0.08,
      decaySec: 0.48,
      sustainLevel: 0.12,
      releaseSec: 1.15,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 1800,
      velocityCutoffBoostHz: 4200,
      envelopePeakMultiplier: 2.0,
      q: 1.8,
      velocitySensitivity: 0.85,
    },
    defaultReverbSend: 0.36,
    defaultDelaySend: 0.28,
    baseGain: 0.25,
  },
  'deep-resonance': {
    id: 'deep-resonance',
    label: 'Deep Resonance',
    description:
      'Warm low body with sub-octave blend, resonant filter sweep, and slower decay.',
    partials: [
      {
        ratio: 0.5,
        waveform: 'sine',
        gain: 0.48,
        detuneCents: 0,
        decayMultiplier: 1.1,
      },
      {
        ratio: 1,
        waveform: 'sawtooth',
        gain: 0.52,
        detuneCents: -3,
        decayMultiplier: 1,
      },
      {
        ratio: 1.5,
        waveform: 'triangle',
        gain: 0.18,
        detuneCents: 4,
        decayMultiplier: 0.6,
      },
    ],
    envelope: {
      attackSec: 0.022,
      holdSec: 0.18,
      decaySec: 0.95,
      sustainLevel: 0.28,
      releaseSec: 1.85,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 420,
      velocityCutoffBoostHz: 1450,
      envelopePeakMultiplier: 1.9,
      q: 3.2,
      velocitySensitivity: 0.72,
    },
    defaultReverbSend: 0.3,
    defaultDelaySend: 0.14,
    baseGain: 0.26,
  },
  atmosphere: {
    id: 'atmosphere',
    label: 'Atmosphere',
    description:
      'Soft attack and evolving detuned pad-like tail that stays responsive to plucks.',
    partials: [
      {
        ratio: 1,
        waveform: 'triangle',
        gain: 0.52,
        detuneCents: -7,
        decayMultiplier: 1,
      },
      {
        ratio: 1,
        waveform: 'sine',
        gain: 0.52,
        detuneCents: 7,
        decayMultiplier: 1,
      },
      {
        ratio: 2,
        waveform: 'sine',
        gain: 0.26,
        detuneCents: 11,
        decayMultiplier: 0.85,
      },
      {
        ratio: 0.5,
        waveform: 'sine',
        gain: 0.2,
        detuneCents: -4,
        decayMultiplier: 1,
      },
    ],
    envelope: {
      attackSec: 0.065,
      holdSec: 0.26,
      decaySec: 1.15,
      sustainLevel: 0.36,
      releaseSec: 2.35,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 780,
      velocityCutoffBoostHz: 2100,
      envelopePeakMultiplier: 1.75,
      q: 1.4,
      velocitySensitivity: 0.65,
    },
    defaultReverbSend: 0.58,
    defaultDelaySend: 0.34,
    baseGain: 0.24,
  },
};

export const SOUND_PRESET_LIST: readonly SoundPresetDefinition[] = [
  SOUND_PRESETS['ethereal-harp'],
  SOUND_PRESETS['glass-synth'],
  SOUND_PRESETS['deep-resonance'],
  SOUND_PRESETS.atmosphere,
];

export function isSoundPresetId(value: string): value is SoundPresetId {
  return value in SOUND_PRESETS;
}

export function getSoundPreset(id: SoundPresetId): SoundPresetDefinition {
  return SOUND_PRESETS[id];
}

export type GuitarPresetId = 'acoustic-guitar' | 'clean-electric';

export const GUITAR_PRESETS: Readonly<Record<GuitarPresetId, SoundPresetDefinition>> = {
  'acoustic-guitar': {
    id: 'acoustic-guitar',
    label: 'Acoustic Guitar',
    description:
      'Plucked steel-string guitar voice with crisp pick transient, body harmonics, and natural string decay.',
    partials: [
      {
        ratio: 1,
        waveform: 'sawtooth',
        gain: 0.62,
        detuneCents: 0,
        decayMultiplier: 1,
      },
      {
        ratio: 2,
        waveform: 'triangle',
        gain: 0.42,
        detuneCents: 1.5,
        decayMultiplier: 0.68,
      },
      {
        ratio: 3,
        waveform: 'sine',
        gain: 0.24,
        detuneCents: -2,
        decayMultiplier: 0.44,
      },
      {
        ratio: 4,
        waveform: 'sine',
        gain: 0.14,
        detuneCents: 3,
        decayMultiplier: 0.28,
      },
      {
        ratio: 5,
        waveform: 'sine',
        gain: 0.08,
        detuneCents: 0,
        decayMultiplier: 0.18,
      },
    ],
    envelope: {
      attackSec: 0.003,
      holdSec: 0.04,
      decaySec: 0.95,
      sustainLevel: 0.14,
      releaseSec: 1.45,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 680,
      velocityCutoffBoostHz: 3400,
      envelopePeakMultiplier: 2.8,
      q: 1.35,
      velocitySensitivity: 0.9,
    },
    defaultReverbSend: 0.24,
    defaultDelaySend: 0.08,
    baseGain: 0.3,
  },
  'clean-electric': {
    id: 'clean-electric',
    label: 'Clean Electric',
    description:
      'Focused pickup-style guitar tone with glassy upper harmonics and tight sustain.',
    partials: [
      {
        ratio: 1,
        waveform: 'triangle',
        gain: 0.66,
        detuneCents: 0,
        decayMultiplier: 1,
      },
      {
        ratio: 2,
        waveform: 'sawtooth',
        gain: 0.28,
        detuneCents: -2,
        decayMultiplier: 0.78,
      },
      {
        ratio: 3,
        waveform: 'sine',
        gain: 0.22,
        detuneCents: 2,
        decayMultiplier: 0.56,
      },
      {
        ratio: 4,
        waveform: 'sine',
        gain: 0.11,
        detuneCents: -3,
        decayMultiplier: 0.38,
      },
    ],
    envelope: {
      attackSec: 0.004,
      holdSec: 0.06,
      decaySec: 1.15,
      sustainLevel: 0.2,
      releaseSec: 1.7,
    },
    filter: {
      type: 'lowpass',
      baseCutoffHz: 1150,
      velocityCutoffBoostHz: 3100,
      envelopePeakMultiplier: 2.2,
      q: 1.7,
      velocitySensitivity: 0.85,
    },
    defaultReverbSend: 0.32,
    defaultDelaySend: 0.18,
    baseGain: 0.28,
  },
};

export const GUITAR_PRESET_LIST: readonly SoundPresetDefinition[] = [
  GUITAR_PRESETS['acoustic-guitar'],
  GUITAR_PRESETS['clean-electric'],
];

export function getGuitarPreset(id: GuitarPresetId): SoundPresetDefinition {
  return GUITAR_PRESETS[id];
}
