import type { CameraStatus } from '@/app/state/statusModel';

export const CAMERA_IDEAL_WIDTH = 640;
export const CAMERA_IDEAL_HEIGHT = 480;
export const CAMERA_MAX_WIDTH = 1280;
export const CAMERA_MAX_HEIGHT = 720;

export interface CameraDeviceInfo {
  readonly deviceId: string;
  readonly label: string;
  readonly groupId: string;
}

export interface CameraStateSnapshot {
  readonly status: CameraStatus;
  readonly detail: string;
  readonly stream: MediaStream | null;
  readonly devices: readonly CameraDeviceInfo[];
  readonly selectedDeviceId: string | null;
}

export type CameraStateListener = (snapshot: CameraStateSnapshot) => void;

export interface CameraServiceDependencies {
  readonly getMediaDevices?: () => MediaDevices | undefined;
  readonly isSecureContext?: () => boolean;
}

export interface CameraErrorClassification {
  readonly status: Extract<CameraStatus, 'denied' | 'unavailable' | 'error'>;
  readonly detail: string;
  readonly errorName: string;
}

function defaultGetMediaDevices(): MediaDevices | undefined {
  if (typeof navigator === 'undefined') {
    return undefined;
  }
  return navigator.mediaDevices;
}

function defaultIsSecureContext(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return window.isSecureContext;
}

function extractErrorInfo(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: error.message };
  }
  if (typeof error === 'object' && error !== null) {
    const maybeName =
      'name' in error && typeof error.name === 'string' ? error.name : 'UnknownError';
    const maybeMessage =
      'message' in error && typeof error.message === 'string' ? error.message : '';
    return { name: maybeName, message: maybeMessage };
  }
  return { name: 'UnknownError', message: typeof error === 'string' ? error : '' };
}

/**
 * Maps browser MediaDevices / getUserMedia errors into typed AIRHARP camera
 * statuses and user-facing recovery guidance.
 */
export function classifyCameraError(
  error: unknown,
  isSecureContext = true,
): CameraErrorClassification {
  const { name, message } = extractErrorInfo(error);

  if (!isSecureContext && (name === 'SecurityError' || name === 'TypeError')) {
    return {
      status: 'unavailable',
      detail: 'Camera access requires HTTPS or localhost.',
      errorName: name,
    };
  }

  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return {
        status: 'denied',
        detail:
          'Camera permission was denied. Allow camera access in your browser site settings, or switch to Demo Mode.',
        errorName: name,
      };
    case 'SecurityError':
      return {
        status: 'denied',
        detail:
          'Camera access was blocked by browser security or permissions policy. Check site permissions or use Demo Mode.',
        errorName: name,
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return {
        status: 'unavailable',
        detail:
          'No camera device was found. Connect a webcam and retry, or use Demo Mode.',
        errorName: name,
      };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return {
        status: 'error',
        detail:
          'The selected camera could not satisfy 640x480–720p video constraints. Try another camera or Demo Mode.',
        errorName: name,
      };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        status: 'error',
        detail:
          'Camera is busy or unreadable. Close any other app using the webcam and retry.',
        errorName: name,
      };
    case 'AbortError':
      return {
        status: 'error',
        detail: 'Camera startup was interrupted before video became ready. Please retry.',
        errorName: name,
      };
    default:
      return {
        status: 'error',
        detail:
          message.length > 0
            ? `Unable to start camera: ${message}`
            : 'Unable to start camera due to an unexpected device error.',
        errorName: name,
      };
  }
}

/**
 * Builds low-latency webcam constraints preferring 640x480 and capping at 720p.
 * Never defaults to 1080p capture.
 */
export function buildVideoConstraints(deviceId?: string): MediaStreamConstraints {
  const video: MediaTrackConstraints = {
    width: { ideal: CAMERA_IDEAL_WIDTH, max: CAMERA_MAX_WIDTH },
    height: { ideal: CAMERA_IDEAL_HEIGHT, max: CAMERA_MAX_HEIGHT },
  };

  if (deviceId !== undefined && deviceId.trim().length > 0) {
    video.deviceId = { exact: deviceId.trim() };
  }

  return {
    audio: false,
    video,
  };
}

/**
 * Pure TypeScript wrapper around navigator.mediaDevices for opt-in webcam capture,
 * device enumeration/switching, and complete track/listener cleanup.
 */
export class CameraService {
  private readonly getMediaDevices: () => MediaDevices | undefined;
  private readonly checkSecureContext: () => boolean;
  private readonly listeners = new Set<CameraStateListener>();
  private readonly trackCleanups: Array<() => void> = [];
  private deviceChangeCleanup: (() => void) | null = null;

  private stream: MediaStream | null = null;
  private status: CameraStatus;
  private detail: string;
  private devices: readonly CameraDeviceInfo[] = [];
  private selectedDeviceId: string | null = null;
  private requestSequence = 0;
  private isStopping = false;

  constructor(deps: CameraServiceDependencies = {}) {
    this.getMediaDevices = deps.getMediaDevices ?? defaultGetMediaDevices;
    this.checkSecureContext = deps.isSecureContext ?? defaultIsSecureContext;

    const initial = this.resolveStandbyState();
    this.status = initial.status;
    this.detail = initial.detail;
  }

  getSnapshot(): CameraStateSnapshot {
    return {
      status: this.status,
      detail: this.detail,
      stream: this.stream,
      devices: this.devices,
      selectedDeviceId: this.selectedDeviceId,
    };
  }

  getStatus(): CameraStatus {
    return this.status;
  }

  getDetail(): string {
    return this.detail;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  getDevices(): readonly CameraDeviceInfo[] {
    return this.devices;
  }

  getSelectedDeviceId(): string | null {
    return this.selectedDeviceId;
  }

  subscribe(listener: CameraStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Lists available videoinput devices without requesting camera access.
   */
  async listDevices(): Promise<readonly CameraDeviceInfo[]> {
    const mediaDevices = this.getMediaDevices();
    if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') {
      this.devices = [];
      this.emit();
      return this.devices;
    }

    try {
      const rawDevices = await mediaDevices.enumerateDevices();
      const videoInputs = rawDevices
        .filter((device) => device.kind === 'videoinput')
        .map((device, index) => ({
          deviceId: device.deviceId,
          label:
            device.label.trim().length > 0 ? device.label : `Camera ${String(index + 1)}`,
          groupId: device.groupId,
        }));

      this.devices = videoInputs;
      this.emit();
      return this.devices;
    } catch {
      this.devices = [];
      this.emit();
      return this.devices;
    }
  }

  /**
   * Explicitly requests webcam access and begins streaming.
   */
  async start(deviceId?: string): Promise<boolean> {
    const requestId = ++this.requestSequence;
    const requestedDeviceId =
      deviceId !== undefined && deviceId.trim().length > 0 ? deviceId.trim() : undefined;

    this.cleanupStreamAndListeners();

    const isSecure = this.checkSecureContext();
    if (!isSecure) {
      this.setState('unavailable', 'Camera access requires HTTPS or localhost.', null);
      return false;
    }

    const mediaDevices = this.getMediaDevices();
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      this.setState(
        'unavailable',
        'Camera capture API is unavailable in this browser. Try a modern browser or use Demo Mode.',
        null,
      );
      return false;
    }

    if (requestedDeviceId !== undefined) {
      this.selectedDeviceId = requestedDeviceId;
    }

    this.setState('requesting', 'Requesting camera access (640x480 preferred)...', null);

    try {
      const mediaStream = await mediaDevices.getUserMedia(
        buildVideoConstraints(requestedDeviceId),
      );

      if (requestId !== this.requestSequence) {
        CameraService.stopStreamTracks(mediaStream);
        return false;
      }

      const videoTracks = mediaStream.getVideoTracks();
      if (videoTracks.length === 0) {
        CameraService.stopStreamTracks(mediaStream);
        this.setState(
          'unavailable',
          'Camera stream started without a video track. Check your camera or use Demo Mode.',
          null,
        );
        return false;
      }

      const activeTrack = videoTracks[0];
      const trackSettings =
        activeTrack && typeof activeTrack.getSettings === 'function'
          ? activeTrack.getSettings()
          : undefined;
      const settingsDeviceId =
        trackSettings && typeof trackSettings.deviceId === 'string'
          ? trackSettings.deviceId
          : undefined;

      if (requestedDeviceId !== undefined) {
        this.selectedDeviceId = requestedDeviceId;
      } else if (settingsDeviceId && settingsDeviceId.length > 0) {
        this.selectedDeviceId = settingsDeviceId;
      }

      this.attachTrackListeners(mediaStream);
      this.attachDeviceChangeListener(mediaDevices);
      this.setState(
        'ready',
        'Camera active (640x480 preferred, on-device only).',
        mediaStream,
      );

      await this.listDevices();
      if (requestId !== this.requestSequence) {
        return false;
      }

      return true;
    } catch (error: unknown) {
      if (requestId !== this.requestSequence) {
        return false;
      }

      const classified = classifyCameraError(error, isSecure);
      this.cleanupStreamAndListeners();
      this.setState(classified.status, classified.detail, null);
      return false;
    }
  }

  /**
   * Switches to another videoinput device cleanly, stopping the active stream first.
   */
  async switchDevice(deviceId: string): Promise<boolean> {
    const trimmed = deviceId.trim();
    if (trimmed.length === 0) {
      return this.start();
    }

    if (
      this.status === 'ready' &&
      this.stream !== null &&
      this.selectedDeviceId === trimmed &&
      this.stream.getVideoTracks().some((track) => track.readyState === 'live')
    ) {
      return true;
    }

    return this.start(trimmed);
  }

  /**
   * Stops every MediaStreamTrack and removes device/track listeners.
   */
  stop(): void {
    this.requestSequence += 1;
    this.cleanupStreamAndListeners();

    const standby = this.resolveStandbyState();
    this.setState(standby.status, standby.detail, null);
  }

  /**
   * Stops capture, cleans up all listeners, and clears state subscribers.
   */
  dispose(): void {
    this.stop();
    this.listeners.clear();
  }

  private resolveStandbyState(): { status: CameraStatus; detail: string } {
    if (!this.checkSecureContext()) {
      return {
        status: 'unavailable',
        detail: 'Camera access requires HTTPS or localhost.',
      };
    }

    const mediaDevices = this.getMediaDevices();
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      return {
        status: 'unavailable',
        detail: 'Camera capture API unavailable in this browser.',
      };
    }

    return {
      status: 'idle',
      detail: 'Opt-in camera ready; permission not requested yet.',
    };
  }

  private setState(
    status: CameraStatus,
    detail: string,
    stream: MediaStream | null,
  ): void {
    this.status = status;
    this.detail = detail;
    this.stream = stream;
    this.emit();
  }

  private emit(): void {
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private attachTrackListeners(mediaStream: MediaStream): void {
    const tracks = mediaStream.getTracks();
    for (const track of tracks) {
      const onEnded = () => {
        if (this.isStopping || this.stream !== mediaStream) {
          return;
        }
        this.requestSequence += 1;
        this.cleanupStreamAndListeners();
        this.setState(
          'unavailable',
          'Camera disconnected or access was revoked. Reconnect a camera or restart camera mode.',
          null,
        );
        void this.listDevices();
      };

      track.addEventListener('ended', onEnded);
      this.trackCleanups.push(() => {
        track.removeEventListener('ended', onEnded);
      });
    }
  }

  private attachDeviceChangeListener(mediaDevices: MediaDevices): void {
    if (typeof mediaDevices.addEventListener !== 'function') {
      return;
    }

    const onDeviceChange = () => {
      void this.listDevices();
    };

    mediaDevices.addEventListener('devicechange', onDeviceChange);
    this.deviceChangeCleanup = () => {
      if (typeof mediaDevices.removeEventListener === 'function') {
        mediaDevices.removeEventListener('devicechange', onDeviceChange);
      }
    };
  }

  private cleanupStreamAndListeners(): void {
    this.isStopping = true;
    try {
      for (const cleanup of this.trackCleanups) {
        cleanup();
      }
      this.trackCleanups.length = 0;

      if (this.deviceChangeCleanup) {
        this.deviceChangeCleanup();
        this.deviceChangeCleanup = null;
      }

      if (this.stream) {
        CameraService.stopStreamTracks(this.stream);
        this.stream = null;
      }
    } finally {
      this.isStopping = false;
    }
  }

  private static stopStreamTracks(mediaStream: MediaStream): void {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
  }
}
