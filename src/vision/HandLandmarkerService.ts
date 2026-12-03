import {
  FilesetResolver,
  HandLandmarker,
  type HandLandmarkerResult,
} from '@mediapipe/tasks-vision';
import type { TrackingStatus } from '@/app/state/statusModel';
import type { Handedness } from '@/instrument/PluckEvent';
import {
  clampNormalizedCoordinate,
  extractFingertips,
  type NormalizedLandmark3D,
  type TrackedHand,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

export type HandLandmarkerStatus = Exclude<TrackingStatus, 'demo'>;

export type HandLandmarkerErrorCode =
  | 'wasm-load-failed'
  | 'model-load-failed'
  | 'not-initialized'
  | 'disposed'
  | 'inference-failed';

export class HandLandmarkerServiceError extends Error {
  readonly code: HandLandmarkerErrorCode;

  constructor(code: HandLandmarkerErrorCode, message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'HandLandmarkerServiceError';
    this.code = code;
  }
}

export interface HandLandmarkerServiceOptions {
  /** Base path for local MediaPipe WASM runtime files. Default: '/wasm'. */
  readonly wasmBasePath?: string;
  /** Path to local HandLandmarker task model asset. Default: '/models/hand_landmarker.task'. */
  readonly modelAssetPath?: string;
  /** Maximum number of hands to detect. Default: 2. */
  readonly numHands?: number;
  /** Minimum hand detection confidence in [0, 1]. Default: 0.5. */
  readonly minHandDetectionConfidence?: number;
  /** Minimum hand presence confidence in [0, 1]. Default: 0.5. */
  readonly minHandPresenceConfidence?: number;
  /** Minimum hand tracking confidence in [0, 1]. Default: 0.5. */
  readonly minTrackingConfidence?: number;
  /**
   * Mirrors normalized X coordinates (`1 - x`) so stage landmarks match a
   * horizontally mirrored webcam preview. Default: true.
   */
  readonly mirrorX?: boolean;
  /** Optional MediaPipe execution delegate ('CPU' | 'GPU'). */
  readonly delegate?: 'CPU' | 'GPU';
}

interface ResolvedHandLandmarkerOptions {
  readonly wasmBasePath: string;
  readonly modelAssetPath: string;
  readonly numHands: number;
  readonly minHandDetectionConfidence: number;
  readonly minHandPresenceConfidence: number;
  readonly minTrackingConfidence: number;
  mirrorX: boolean;
  readonly delegate?: 'CPU' | 'GPU';
}

function resolveBaseUrl(): string {
  const base = import.meta.env.BASE_URL;
  if (!base || base.length === 0) {
    return '/';
  }
  return base.endsWith('/') ? base : `${base}/`;
}

const APP_BASE_URL = resolveBaseUrl();

export const DEFAULT_WASM_BASE_PATH = `${APP_BASE_URL}wasm`;
export const DEFAULT_HAND_MODEL_PATH = `${APP_BASE_URL}models/hand_landmarker.task`;

function clampConfidence(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return clampNormalizedCoordinate(value);
}

function normalizeHandedness(categoryName: string | undefined): Handedness {
  const normalized = categoryName?.trim().toLowerCase();
  if (normalized === 'left') {
    return 'left';
  }
  if (normalized === 'right') {
    return 'right';
  }
  return 'unknown';
}

function formatErrorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return String(error);
}

/**
 * Local MediaPipe Tasks Vision Hand Landmarker service in VIDEO mode.
 *
 * Processes HTMLVideoElement frames strictly on-device using local `/wasm`
 * runtime assets and `/models/hand_landmarker.task`, outputting normalized
 * TrackingFrame snapshots in AIRHARP's canonical coordinate space.
 */
export class HandLandmarkerService {
  private readonly options: ResolvedHandLandmarkerOptions;
  private landmarker: HandLandmarker | null = null;
  private initPromise: Promise<void> | null = null;
  private status: HandLandmarkerStatus = 'inactive';
  private lastError: HandLandmarkerServiceError | null = null;
  private lastTimestampMs = -1;
  private generation = 0;

  constructor(options: HandLandmarkerServiceOptions = {}) {
    const numHands =
      options.numHands !== undefined &&
      Number.isInteger(options.numHands) &&
      options.numHands >= 1
        ? options.numHands
        : 2;

    this.options = {
      wasmBasePath: options.wasmBasePath ?? DEFAULT_WASM_BASE_PATH,
      modelAssetPath: options.modelAssetPath ?? DEFAULT_HAND_MODEL_PATH,
      numHands,
      minHandDetectionConfidence: clampConfidence(
        options.minHandDetectionConfidence,
        0.5,
      ),
      minHandPresenceConfidence: clampConfidence(options.minHandPresenceConfidence, 0.5),
      minTrackingConfidence: clampConfidence(options.minTrackingConfidence, 0.5),
      mirrorX: options.mirrorX ?? true,
      ...(options.delegate !== undefined ? { delegate: options.delegate } : {}),
    };
  }

  getStatus(): HandLandmarkerStatus {
    return this.status;
  }

  getLastError(): HandLandmarkerServiceError | null {
    return this.lastError;
  }

  isReady(): boolean {
    return this.status === 'ready' && this.landmarker !== null;
  }

  isMirroredX(): boolean {
    return this.options.mirrorX;
  }

  setMirrorX(mirrorX: boolean): void {
    this.options.mirrorX = mirrorX;
  }

  async initialize(): Promise<void> {
    if (this.landmarker !== null && this.status === 'ready') {
      return;
    }
    if (this.initPromise !== null) {
      return this.initPromise;
    }

    const activeGeneration = this.generation;
    this.status = 'loading';
    this.lastError = null;

    const pendingInit = this.createLandmarkerInstance(activeGeneration);
    this.initPromise = pendingInit;

    try {
      await pendingInit;
    } finally {
      if (this.initPromise === pendingInit) {
        this.initPromise = null;
      }
    }
  }

  private async createLandmarkerInstance(activeGeneration: number): Promise<void> {
    let wasmFileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
    try {
      wasmFileset = await FilesetResolver.forVisionTasks(this.options.wasmBasePath);
    } catch (cause) {
      const error = new HandLandmarkerServiceError(
        'wasm-load-failed',
        `Failed to load MediaPipe Vision WASM assets from "${this.options.wasmBasePath}": ${formatErrorDetail(cause)}`,
        cause,
      );
      if (this.generation === activeGeneration) {
        this.status = 'error';
        this.lastError = error;
      }
      throw error;
    }

    if (this.generation !== activeGeneration) {
      throw new HandLandmarkerServiceError(
        'disposed',
        'HandLandmarkerService was disposed before initialization completed.',
      );
    }

    let instance: HandLandmarker;
    try {
      const baseOptions =
        this.options.delegate !== undefined
          ? {
              modelAssetPath: this.options.modelAssetPath,
              delegate: this.options.delegate,
            }
          : {
              modelAssetPath: this.options.modelAssetPath,
            };

      instance = await HandLandmarker.createFromOptions(wasmFileset, {
        baseOptions,
        runningMode: 'VIDEO',
        numHands: this.options.numHands,
        minHandDetectionConfidence: this.options.minHandDetectionConfidence,
        minHandPresenceConfidence: this.options.minHandPresenceConfidence,
        minTrackingConfidence: this.options.minTrackingConfidence,
      });
    } catch (cause) {
      const error = new HandLandmarkerServiceError(
        'model-load-failed',
        `Failed to initialize MediaPipe HandLandmarker model at "${this.options.modelAssetPath}": ${formatErrorDetail(cause)}`,
        cause,
      );
      if (this.generation === activeGeneration) {
        this.status = 'error';
        this.lastError = error;
      }
      throw error;
    }

    if (this.generation !== activeGeneration) {
      try {
        instance.close();
      } catch {
        // Ignore close errors while tearing down a superseded instance.
      }
      throw new HandLandmarkerServiceError(
        'disposed',
        'HandLandmarkerService was disposed before initialization completed.',
      );
    }

    this.landmarker = instance;
    this.lastTimestampMs = -1;
    this.status = 'ready';
    this.lastError = null;
  }

  /**
   * Runs synchronous VIDEO-mode inference on a ready HTMLVideoElement.
   *
   * Returns `null` when the video element has not yet buffered frame data
   * (`readyState < 2`) or when `nowMs` is not strictly greater than the
   * previously processed frame timestamp (MediaPipe requires monotonic timestamps).
   */
  detectForVideo(
    videoElement: HTMLVideoElement,
    nowMs: number = performance.now(),
  ): TrackingFrame | null {
    if (this.landmarker === null || this.status !== 'ready') {
      throw new HandLandmarkerServiceError(
        'not-initialized',
        'HandLandmarkerService is not ready. Call initialize() before detectForVideo().',
      );
    }

    if (videoElement.readyState < 2) {
      return null;
    }

    if (!Number.isFinite(nowMs) || nowMs < 0 || nowMs <= this.lastTimestampMs) {
      return null;
    }

    this.lastTimestampMs = nowMs;

    const inferenceStartMs = performance.now();
    let result: HandLandmarkerResult;
    try {
      result = this.landmarker.detectForVideo(videoElement, nowMs);
    } catch (cause) {
      throw new HandLandmarkerServiceError(
        'inference-failed',
        `HandLandmarker inference failed: ${formatErrorDetail(cause)}`,
        cause,
      );
    }
    const inferenceMs = Math.max(0, performance.now() - inferenceStartMs);

    return {
      timestampMs: nowMs,
      hands: this.mapResultToHands(result),
      inferenceMs,
      source: 'camera',
      mirroredX: this.options.mirrorX,
    };
  }

  dispose(): void {
    this.generation += 1;
    const current = this.landmarker;
    this.landmarker = null;
    this.initPromise = null;
    this.lastTimestampMs = -1;
    this.status = 'inactive';
    this.lastError = null;

    if (current !== null) {
      try {
        current.close();
      } catch {
        // Ignore teardown failures during dispose.
      }
    }
  }

  private mapResultToHands(result: HandLandmarkerResult): readonly TrackedHand[] {
    const hands: TrackedHand[] = [];
    const mirrorX = this.options.mirrorX;

    for (let handIndex = 0; handIndex < result.landmarks.length; handIndex += 1) {
      const rawLandmarks = result.landmarks[handIndex];
      if (!rawLandmarks) {
        continue;
      }

      const landmarks: NormalizedLandmark3D[] = [];
      for (const raw of rawLandmarks) {
        const mappedX = mirrorX ? 1 - raw.x : raw.x;
        const x = clampNormalizedCoordinate(mappedX);
        const y = clampNormalizedCoordinate(raw.y);
        const z = Number.isFinite(raw.z) ? raw.z : 0;

        landmarks.push(
          Number.isFinite(raw.visibility)
            ? {
                x,
                y,
                z,
                visibility: clampNormalizedCoordinate(raw.visibility),
              }
            : { x, y, z },
        );
      }

      const category = result.handedness[handIndex]?.[0];
      const handedness = normalizeHandedness(category?.categoryName);
      const confidence = clampNormalizedCoordinate(category?.score ?? 0);

      hands.push({
        id: `hand-${String(handIndex)}`,
        handedness,
        confidence,
        landmarks,
        fingertips: extractFingertips(landmarks),
      });
    }

    return hands;
  }
}
