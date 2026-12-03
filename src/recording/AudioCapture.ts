export const AUDIO_MIME_TYPE_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
] as const;

export type AudioCaptureErrorCode =
  'unsupported' | 'no-stream' | 'invalid-state' | 'recorder-error';

export class AudioCaptureError extends Error {
  readonly code: AudioCaptureErrorCode;
  override readonly cause?: unknown;

  constructor(code: AudioCaptureErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'AudioCaptureError';
    this.code = code;
    this.cause = cause;
  }
}

export interface MediaRecorderConstructorLike {
  new (stream: MediaStream, options?: MediaRecorderOptions): MediaRecorder;
  isTypeSupported?: (mimeType: string) => boolean;
}

export interface AudioCaptureOptions {
  readonly mediaRecorderClass?: MediaRecorderConstructorLike | null;
}

export interface AudioCaptureStartOptions {
  readonly mimeType?: string;
  readonly timesliceMs?: number;
}

export interface AudioCaptureResult {
  readonly blob: Blob;
  readonly mimeType: string;
}

function resolveDefaultMediaRecorderClass(): MediaRecorderConstructorLike | null {
  if (typeof globalThis === 'undefined' || !('MediaRecorder' in globalThis)) {
    return null;
  }
  const ctor = globalThis.MediaRecorder as unknown as
    MediaRecorderConstructorLike | undefined;
  return ctor ?? null;
}

/**
 * Probes `MediaRecorder.isTypeSupported` in priority order and returns the first
 * supported audio MIME type, or `null` when MediaRecorder/codecs are unavailable.
 */
export function detectSupportedAudioMimeType(
  mediaRecorderClass?: MediaRecorderConstructorLike | null,
): string | null {
  const ctor =
    mediaRecorderClass === undefined
      ? resolveDefaultMediaRecorderClass()
      : mediaRecorderClass;

  if (!ctor || typeof ctor.isTypeSupported !== 'function') {
    return null;
  }

  for (const candidate of AUDIO_MIME_TYPE_CANDIDATES) {
    try {
      if (ctor.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore browser-specific throws from malformed MIME checks and continue probing.
    }
  }

  return null;
}

export class AudioCapture {
  private readonly mediaRecorderClass: MediaRecorderConstructorLike | null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private activeMimeType: string | null = null;
  private stopPromise: Promise<AudioCaptureResult> | null = null;
  private resolveStop: ((result: AudioCaptureResult) => void) | null = null;
  private rejectStop: ((reason: unknown) => void) | null = null;

  constructor(options: AudioCaptureOptions = {}) {
    this.mediaRecorderClass =
      options.mediaRecorderClass === undefined
        ? resolveDefaultMediaRecorderClass()
        : options.mediaRecorderClass;
  }

  get isSupported(): boolean {
    return detectSupportedAudioMimeType(this.mediaRecorderClass) !== null;
  }

  get supportedMimeType(): string | null {
    return detectSupportedAudioMimeType(this.mediaRecorderClass);
  }

  get isRecording(): boolean {
    return this.recorder !== null && this.recorder.state === 'recording';
  }

  get mimeType(): string | null {
    return this.activeMimeType;
  }

  start(
    stream: MediaStream | null | undefined,
    options: AudioCaptureStartOptions = {},
  ): string {
    if (!this.mediaRecorderClass) {
      throw new AudioCaptureError(
        'unsupported',
        'Audio recording is unavailable because MediaRecorder is not supported in this browser.',
      );
    }

    if (this.recorder && this.recorder.state !== 'inactive') {
      throw new AudioCaptureError('invalid-state', 'AudioCapture is already recording.');
    }

    if (!stream) {
      throw new AudioCaptureError(
        'no-stream',
        'Audio recording requires an unlocked Web Audio MediaStream.',
      );
    }

    const chosenMimeType = this.resolveMimeType(options.mimeType);
    this.chunks = [];
    this.activeMimeType = chosenMimeType;

    let recorder: MediaRecorder;
    try {
      recorder = new this.mediaRecorderClass(stream, { mimeType: chosenMimeType });
    } catch (error: unknown) {
      this.activeMimeType = null;
      throw new AudioCaptureError(
        'unsupported',
        `Unable to initialize audio capture for "${chosenMimeType}".`,
        error,
      );
    }

    this.recorder = recorder;
    const resolvedType = recorder.mimeType || chosenMimeType;
    this.activeMimeType = resolvedType;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };

    recorder.onerror = (event: Event) => {
      const err = new AudioCaptureError(
        'recorder-error',
        'Audio MediaRecorder encountered an error during capture.',
        event,
      );
      const reject = this.rejectStop;
      this.cleanupRecorderState();
      reject?.(err);
    };

    recorder.onstop = () => {
      const finalMimeType = recorder.mimeType || resolvedType;
      const blob = new Blob(this.chunks, { type: finalMimeType });
      const resolve = this.resolveStop;
      this.cleanupRecorderState();
      resolve?.({ blob, mimeType: finalMimeType });
    };

    try {
      if (
        options.timesliceMs !== undefined &&
        Number.isFinite(options.timesliceMs) &&
        options.timesliceMs > 0
      ) {
        recorder.start(options.timesliceMs);
      } else {
        recorder.start();
      }
    } catch (error: unknown) {
      this.cleanupRecorderState();
      throw new AudioCaptureError(
        'recorder-error',
        'Failed to start audio MediaRecorder.',
        error,
      );
    }

    return resolvedType;
  }

  stop(): Promise<AudioCaptureResult> {
    if (this.stopPromise) {
      return this.stopPromise;
    }

    if (!this.recorder) {
      return Promise.reject(
        new AudioCaptureError('invalid-state', 'AudioCapture is not currently active.'),
      );
    }

    const recorder = this.recorder;
    if (recorder.state === 'inactive') {
      const mimeType = this.activeMimeType ?? 'audio/webm';
      const blob = new Blob(this.chunks, { type: mimeType });
      this.cleanupRecorderState();
      return Promise.resolve({ blob, mimeType });
    }

    this.stopPromise = new Promise<AudioCaptureResult>((resolve, reject) => {
      this.resolveStop = resolve;
      this.rejectStop = reject;
      try {
        recorder.stop();
      } catch (error: unknown) {
        this.cleanupRecorderState();
        reject(
          new AudioCaptureError(
            'recorder-error',
            'Failed to stop audio MediaRecorder.',
            error,
          ),
        );
      }
    });

    return this.stopPromise;
  }

  cancel(): void {
    const recorder = this.recorder;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore cancellation errors during teardown.
        }
      }
    }
    this.cleanupRecorderState();
  }

  dispose(): void {
    this.cancel();
  }

  private resolveMimeType(requestedMimeType?: string): string {
    if (!this.mediaRecorderClass) {
      throw new AudioCaptureError('unsupported', 'MediaRecorder is unavailable.');
    }

    if (requestedMimeType !== undefined) {
      const isSupportedFn = this.mediaRecorderClass.isTypeSupported;
      if (typeof isSupportedFn === 'function' && !isSupportedFn(requestedMimeType)) {
        throw new AudioCaptureError(
          'unsupported',
          `Audio format "${requestedMimeType}" is not supported by this browser.`,
        );
      }
      return requestedMimeType;
    }

    const detected = detectSupportedAudioMimeType(this.mediaRecorderClass);
    if (!detected) {
      throw new AudioCaptureError(
        'unsupported',
        'No supported audio recording MIME type (WebM/Opus, Ogg/Opus, MP4) was detected in this browser.',
      );
    }
    return detected;
  }

  private cleanupRecorderState(): void {
    this.recorder = null;
    this.chunks = [];
    this.activeMimeType = null;
    this.stopPromise = null;
    this.resolveStop = null;
    this.rejectStop = null;
  }
}
