import { createContext, useContext } from 'react';
import type {
  AudioStatus,
  CameraStatus,
  RendererStatus,
  StorageStatus,
  SubsystemState,
  SystemStatus,
  TrackingStatus,
} from '@/app/state/statusModel';
import type { SoundPresetDefinition } from '@/audio/PresetRegistry';
import type {
  HandMode,
  InstrumentSettings,
  QualityMode,
  RootNote,
  ScaleType,
  SoundPresetId,
  VisualPresetId,
} from '@/instrument/InstrumentConfig';
import type { PluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import type { VirtualString } from '@/instrument/StringLayout';
import type { PlaybackProgress } from '@/recording/PerformanceRecorder';
import type { PerformanceRecord } from '@/storage/database';
import type { CalibrationTransform } from '@/vision/coordinateMapping';

export type AppRoute = 'landing' | 'instrument' | 'guitar';

export type CalibrationTutorialStep = 'calibrate' | 'pluck';

export interface AppContextValue {
  readonly route: AppRoute;
  readonly navigate: (nextRoute: AppRoute) => void;
  readonly settings: InstrumentSettings;
  readonly updateSettings: (patch: Partial<InstrumentSettings>) => void;
  readonly setSoundPreset: (preset: SoundPresetId) => void;
  readonly setSoundPresetDefinition: (preset: SoundPresetDefinition) => void;
  readonly setRootNote: (rootNote: RootNote) => void;
  readonly setScale: (scale: ScaleType) => void;
  readonly setStringCount: (count: number) => void;
  readonly setMasterVolume: (volume: number) => void;
  readonly setReverbAmount: (amount: number) => void;
  readonly setDelayAmount: (amount: number) => void;
  readonly setVisualPreset: (preset: VisualPresetId) => void;
  readonly setQualityMode: (mode: QualityMode) => void;
  readonly setHandMode: (mode: HandMode) => void;
  readonly setShowLandmarkOverlay: (show: boolean) => void;
  readonly showNoteLabels: boolean;
  readonly setShowNoteLabels: (show: boolean) => void;
  readonly calibration: CalibrationTransform;
  readonly setCalibration: (calibration: CalibrationTransform) => void;
  readonly resetCalibration: () => void;
  readonly tutorialOpen: boolean;
  readonly tutorialStep: CalibrationTutorialStep;
  readonly setTutorialStep: (step: CalibrationTutorialStep) => void;
  readonly dismissTutorial: () => void;
  readonly reopenTutorial: () => void;
  readonly systemStatus: SystemStatus;
  readonly refreshSystemStatus: () => void;
  readonly setCameraSubsystem: (next: SubsystemState<CameraStatus>) => void;
  readonly setTrackingSubsystem: (next: SubsystemState<TrackingStatus>) => void;
  readonly setRendererSubsystem: (next: SubsystemState<RendererStatus>) => void;
  readonly setStorageSubsystem: (next: SubsystemState<StorageStatus>) => void;
  readonly statusPanelOpen: boolean;
  readonly setStatusPanelOpen: (open: boolean) => void;
  readonly pluckBus: PluckEventBus;
  readonly strings: readonly VirtualString[];
  readonly lastPluck: PluckEvent | null;
  readonly pluckCount: number;
  readonly audioStatus: AudioStatus;
  readonly audioDetail: string;
  readonly unlockAudio: () => Promise<boolean>;
  readonly recoverAudio: () => Promise<boolean>;
  readonly recordings: readonly PerformanceRecord[];
  readonly isRecording: boolean;
  readonly recordingElapsedMs: number;
  readonly recordingEventCount: number;
  readonly recordingAudioActive: boolean;
  readonly audioCaptureSupported: boolean;
  readonly supportedAudioMimeType: string | null;
  readonly recordingNotice: string | null;
  readonly storageNotice: string | null;
  readonly clearRecordingNotice: () => void;
  readonly clearStorageNotice: () => void;
  readonly playbackProgress: PlaybackProgress;
  readonly activePlaybackRecord: PerformanceRecord | null;
  readonly startRecording: () => void;
  readonly stopRecording: () => Promise<PerformanceRecord | null>;
  readonly loadPlayback: (record: PerformanceRecord) => void;
  readonly playRecording: (record?: PerformanceRecord) => void;
  readonly pausePlayback: () => void;
  readonly stopPlayback: () => void;
  readonly restartPlayback: () => void;
  readonly seekPlayback: (offsetMs: number) => void;
  readonly renameRecording: (id: string, name: string) => Promise<void>;
  readonly deleteRecording: (id: string) => Promise<void>;
  readonly refreshRecordings: () => Promise<void>;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useAppState(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useAppState must be used within an AppProvider.');
  }
  return ctx;
}
