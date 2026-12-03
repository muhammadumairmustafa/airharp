export type CameraStatus =
  'idle' | 'requesting' | 'ready' | 'denied' | 'unavailable' | 'error';

export type TrackingStatus = 'inactive' | 'loading' | 'ready' | 'demo' | 'error';

export type AudioStatus = 'locked' | 'ready' | 'suspended' | 'unsupported' | 'error';

export type RendererStatus = 'pending' | 'webgl2' | 'unavailable' | 'context-lost';

export type StorageStatus = 'pending' | 'ready' | 'unavailable' | 'quota-exceeded';

export interface SubsystemState<TStatus extends string> {
  readonly status: TStatus;
  readonly detail: string;
}

export interface RuntimeEnvironment {
  readonly isSecureContext: boolean;
  readonly hasMediaDevices: boolean;
  readonly hasWebGL2: boolean;
  readonly hasWebAudio: boolean;
  readonly hasIndexedDB: boolean;
  readonly prefersReducedMotion: boolean;
}

export interface SystemStatus {
  readonly camera: SubsystemState<CameraStatus>;
  readonly tracking: SubsystemState<TrackingStatus>;
  readonly audio: SubsystemState<AudioStatus>;
  readonly renderer: SubsystemState<RendererStatus>;
  readonly storage: SubsystemState<StorageStatus>;
  readonly environment: RuntimeEnvironment;
  readonly checkedAtIso: string;
}
