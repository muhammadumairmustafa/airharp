import type { QualityMode, VisualPresetId } from '@/instrument/InstrumentConfig';

export interface AtmosphericBackdropConfig {
  readonly primaryGlowColor: string;
  readonly secondaryGlowColor: string;
  readonly primaryOpacity: number;
  readonly secondaryOpacity: number;
  readonly driftSpeed: number;
}

export interface VisualPresetDefinition {
  readonly id: VisualPresetId;
  readonly label: string;
  readonly description: string;
  readonly backgroundColor: string;
  readonly idleStringColor: string;
  readonly activePluckColor: string;
  readonly secondaryAccentColor: string;
  readonly particleTintColor: string;
  readonly handIndicatorColor: string;
  readonly handSecondaryColor: string;
  readonly glowOpacity: number;
  readonly spectralSpread: boolean;
  readonly backdrop: AtmosphericBackdropConfig;
}

export interface QualityModeProfile {
  readonly mode: QualityMode;
  readonly label: string;
  readonly dprCap: number;
  readonly particlePoolCapacity: number;
  readonly stringSegments: number;
  readonly glowHalosEnabled: boolean;
  readonly antialias: boolean;
  readonly backdropEnabled: boolean;
}

export const VISUAL_PRESET_IDS: readonly VisualPresetId[] = [
  'aurora',
  'ion',
  'ember',
  'void',
  'prism',
] as const;

export const QUALITY_MODES: readonly QualityMode[] = [
  'performance',
  'balanced',
  'quality',
] as const;

export const VISUAL_PRESETS: Record<VisualPresetId, VisualPresetDefinition> = {
  aurora: {
    id: 'aurora',
    label: 'Aurora',
    description: 'Soft cyan and violet flowing atmosphere.',
    backgroundColor: '#0b0e14',
    idleStringColor: '#5c718a',
    activePluckColor: '#36d9f5',
    secondaryAccentColor: '#8c7dff',
    particleTintColor: '#7be7ff',
    handIndicatorColor: '#36d9f5',
    handSecondaryColor: '#8c7dff',
    glowOpacity: 0.42,
    spectralSpread: false,
    backdrop: {
      primaryGlowColor: '#13283d',
      secondaryGlowColor: '#1e1938',
      primaryOpacity: 0.34,
      secondaryOpacity: 0.24,
      driftSpeed: 0.14,
    },
  },
  ion: {
    id: 'ion',
    label: 'Ion',
    description: 'Sharper electric energy and precise highlights.',
    backgroundColor: '#090c11',
    idleStringColor: '#4f6d88',
    activePluckColor: '#42ecff',
    secondaryAccentColor: '#7a8bff',
    particleTintColor: '#8af3ff',
    handIndicatorColor: '#42ecff',
    handSecondaryColor: '#a6b3ff',
    glowOpacity: 0.52,
    spectralSpread: false,
    backdrop: {
      primaryGlowColor: '#0f2c44',
      secondaryGlowColor: '#172146',
      primaryOpacity: 0.3,
      secondaryOpacity: 0.2,
      driftSpeed: 0.2,
    },
  },
  ember: {
    id: 'ember',
    label: 'Ember',
    description: 'Restrained warm particles and amber accents.',
    backgroundColor: '#0f0c0c',
    idleStringColor: '#7b685c',
    activePluckColor: '#eab04d',
    secondaryAccentColor: '#d96b43',
    particleTintColor: '#f5c774',
    handIndicatorColor: '#f2ba5c',
    handSecondaryColor: '#d96b43',
    glowOpacity: 0.44,
    spectralSpread: false,
    backdrop: {
      primaryGlowColor: '#2d1c12',
      secondaryGlowColor: '#261419',
      primaryOpacity: 0.32,
      secondaryOpacity: 0.22,
      driftSpeed: 0.12,
    },
  },
  void: {
    id: 'void',
    label: 'Void',
    description: 'Minimal dark scene with crisp strings.',
    backgroundColor: '#08090c',
    idleStringColor: '#5f6978',
    activePluckColor: '#dce6f5',
    secondaryAccentColor: '#36d9f5',
    particleTintColor: '#b8c8df',
    handIndicatorColor: '#c9d7eb',
    handSecondaryColor: '#36d9f5',
    glowOpacity: 0.24,
    spectralSpread: false,
    backdrop: {
      primaryGlowColor: '#121620',
      secondaryGlowColor: '#10141c',
      primaryOpacity: 0.18,
      secondaryOpacity: 0.12,
      driftSpeed: 0.05,
    },
  },
  prism: {
    id: 'prism',
    label: 'Prism',
    description: 'Subtle spectral response and refractive-inspired colour.',
    backgroundColor: '#0b0d14',
    idleStringColor: '#667491',
    activePluckColor: '#5ee7ff',
    secondaryAccentColor: '#b584ff',
    particleTintColor: '#a7f0ff',
    handIndicatorColor: '#5ee7ff',
    handSecondaryColor: '#f093c8',
    glowOpacity: 0.46,
    spectralSpread: true,
    backdrop: {
      primaryGlowColor: '#15253a',
      secondaryGlowColor: '#28183b',
      primaryOpacity: 0.32,
      secondaryOpacity: 0.26,
      driftSpeed: 0.16,
    },
  },
};

export const QUALITY_MODE_PROFILES: Record<QualityMode, QualityModeProfile> = {
  performance: {
    mode: 'performance',
    label: 'Performance',
    dprCap: 1,
    particlePoolCapacity: 32,
    stringSegments: 16,
    glowHalosEnabled: false,
    antialias: false,
    backdropEnabled: false,
  },
  balanced: {
    mode: 'balanced',
    label: 'Balanced',
    dprCap: 1.5,
    particlePoolCapacity: 96,
    stringSegments: 28,
    glowHalosEnabled: true,
    antialias: true,
    backdropEnabled: true,
  },
  quality: {
    mode: 'quality',
    label: 'Quality',
    dprCap: 2,
    particlePoolCapacity: 192,
    stringSegments: 40,
    glowHalosEnabled: true,
    antialias: true,
    backdropEnabled: true,
  },
};

export function getVisualPreset(id: VisualPresetId): VisualPresetDefinition {
  return VISUAL_PRESETS[id];
}

export function getQualityProfile(mode: QualityMode): QualityModeProfile {
  return QUALITY_MODE_PROFILES[mode];
}
