import type { InstrumentSettings } from '@/instrument/InstrumentConfig';
import {
  createPluckEvent,
  type PluckEvent,
  type PluckEventBus,
} from '@/instrument/PluckEvent';
import type { PerformanceRecord, RecordedPluckEvent } from '@/storage/database';

export type PerformanceSettingsSnapshot = Pick<
  InstrumentSettings,
  'rootNote' | 'scale' | 'soundPreset' | 'visualPreset' | 'stringCount'
>;

export interface StartRecordingOptions {
  readonly id?: string;
  readonly name?: string;
  readonly createdAtIso?: string;
}

export interface StopRecordingOptions {
  readonly name?: string;
  readonly audioBlob?: Blob;
  readonly audioMimeType?: string;
}

export interface PerformanceRecorderOptions {
  readonly now?: () => number;
}

function defaultNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function generateRecordingId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `rec-${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatDefaultRecordingName(createdAtIso: string): string {
  const date = new Date(createdAtIso);
  if (Number.isNaN(date.getTime())) {
    return 'AIRHARP Take';
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  return `AIRHARP ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export class PerformanceRecorder {
  private readonly bus: PluckEventBus;
  private readonly now: () => number;

  private active = false;
  private startedAtMs = 0;
  private lastDurationMs = 0;
  private unsubscribe: (() => void) | null = null;
  private events: RecordedPluckEvent[] = [];
  private activeId = '';
  private activeName = '';
  private activeCreatedAtIso = '';
  private snapshot: PerformanceSettingsSnapshot | null = null;

  constructor(bus: PluckEventBus, options: PerformanceRecorderOptions = {}) {
    this.bus = bus;
    this.now = options.now ?? defaultNow;
  }

  get isRecording(): boolean {
    return this.active;
  }

  get elapsedMs(): number {
    if (!this.active) {
      return this.lastDurationMs;
    }
    return Math.max(0, this.now() - this.startedAtMs);
  }

  get eventCount(): number {
    return this.events.length;
  }

  start(
    snapshot: PerformanceSettingsSnapshot,
    options: StartRecordingOptions = {},
  ): void {
    if (this.active) {
      throw new Error('PerformanceRecorder is already recording.');
    }

    const createdAtIso = options.createdAtIso ?? new Date().toISOString();
    const id = options.id?.trim() || generateRecordingId();
    const name = options.name?.trim() || formatDefaultRecordingName(createdAtIso);

    this.activeId = id;
    this.activeName = name;
    this.activeCreatedAtIso = createdAtIso;
    this.snapshot = {
      rootNote: snapshot.rootNote,
      scale: snapshot.scale,
      soundPreset: snapshot.soundPreset,
      visualPreset: snapshot.visualPreset,
      stringCount: snapshot.stringCount,
    };
    this.events = [];
    this.startedAtMs = this.now();
    this.lastDurationMs = 0;
    this.active = true;

    this.unsubscribe = this.bus.subscribe((event) => {
      this.handleLivePluck(event);
    });
  }

  private handleLivePluck(event: PluckEvent): void {
    if (!this.active || event.source === 'playback') {
      return;
    }

    const offsetMs = Math.max(0, this.now() - this.startedAtMs);
    this.events.push({
      id: event.id,
      offsetMs,
      stringId: event.stringId,
      note: event.note,
      frequencyHz: event.frequencyHz,
      velocity: event.velocity,
      handedness: event.handedness,
      fingerId: event.fingerId,
      confidence: event.confidence,
      source: event.source,
    });
  }

  stop(options: StopRecordingOptions = {}): PerformanceRecord | null {
    if (!this.active || !this.snapshot) {
      return null;
    }

    this.unsubscribe?.();
    this.unsubscribe = null;
    this.active = false;

    const lastEventOffset = this.events.reduce(
      (maxOffset, item) => Math.max(maxOffset, item.offsetMs),
      0,
    );
    const durationMs = Math.max(0, this.now() - this.startedAtMs, lastEventOffset);
    this.lastDurationMs = durationMs;

    const name = options.name?.trim() || this.activeName;
    const baseRecord: PerformanceRecord = {
      id: this.activeId,
      name,
      createdAtIso: this.activeCreatedAtIso,
      durationMs,
      rootNote: this.snapshot.rootNote,
      scale: this.snapshot.scale,
      soundPreset: this.snapshot.soundPreset,
      visualPreset: this.snapshot.visualPreset,
      stringCount: this.snapshot.stringCount,
      events: [...this.events],
    };

    if (options.audioBlob !== undefined) {
      return {
        ...baseRecord,
        audioBlob: options.audioBlob,
        ...(options.audioMimeType !== undefined
          ? { audioMimeType: options.audioMimeType }
          : {}),
      };
    }

    return baseRecord;
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.active = false;
    this.events = [];
    this.snapshot = null;
  }
}

export type PlaybackStatus = 'idle' | 'playing' | 'paused' | 'completed';

export interface PlaybackProgress {
  readonly status: PlaybackStatus;
  readonly recordId: string | null;
  readonly elapsedMs: number;
  readonly durationMs: number;
  /** Normalized progress in `[0, 1]`. */
  readonly progress: number;
  readonly emittedEvents: number;
  readonly totalEvents: number;
}

export type PlaybackProgressListener = (progress: PlaybackProgress) => void;

export interface PerformancePlayerOptions {
  readonly now?: () => number;
  readonly onProgress?: PlaybackProgressListener;
  /**
   * Optional periodic progress notification cadence in ms while playing.
   * Defaults to 50ms (0 disables periodic ticks between events).
   */
  readonly progressIntervalMs?: number;
}

export class PerformancePlayer {
  private readonly bus: PluckEventBus;
  private readonly now: () => number;
  private readonly progressIntervalMs: number;
  private readonly listeners = new Set<PlaybackProgressListener>();

  private record: PerformanceRecord | null = null;
  private sortedEvents: readonly RecordedPluckEvent[] = [];
  private effectiveDurationMs = 0;
  private statusState: PlaybackStatus = 'idle';
  private anchorNowMs = 0;
  private pausedOffsetMs = 0;
  private nextIndex = 0;
  private playbackCycle = 0;
  private timerId: ReturnType<typeof setTimeout> | null = null;

  constructor(bus: PluckEventBus, options: PerformancePlayerOptions = {}) {
    this.bus = bus;
    this.now = options.now ?? defaultNow;
    this.progressIntervalMs = Math.max(0, options.progressIntervalMs ?? 50);
    if (options.onProgress) {
      this.listeners.add(options.onProgress);
    }
  }

  get status(): PlaybackStatus {
    return this.statusState;
  }

  get currentRecord(): PerformanceRecord | null {
    return this.record;
  }

  get elapsedMs(): number {
    if (this.statusState === 'playing') {
      return Math.min(
        this.effectiveDurationMs,
        Math.max(0, this.now() - this.anchorNowMs),
      );
    }
    return this.pausedOffsetMs;
  }

  get durationMs(): number {
    return this.effectiveDurationMs;
  }

  subscribe(listener: PlaybackProgressListener): () => void {
    this.listeners.add(listener);
    listener(this.getProgressSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getProgressSnapshot(): PlaybackProgress {
    const elapsedMs = this.elapsedMs;
    const durationMs = this.effectiveDurationMs;
    const progress =
      durationMs > 0
        ? Math.min(1, Math.max(0, elapsedMs / durationMs))
        : this.statusState === 'completed'
          ? 1
          : 0;

    return {
      status: this.statusState,
      recordId: this.record?.id ?? null,
      elapsedMs,
      durationMs,
      progress,
      emittedEvents: this.nextIndex,
      totalEvents: this.sortedEvents.length,
    };
  }

  load(record: PerformanceRecord): void {
    this.clearTimer();
    this.record = record;
    this.sortedEvents = [...record.events].sort((a, b) => a.offsetMs - b.offsetMs);
    const maxEventOffset = this.sortedEvents.reduce(
      (maxOffset, item) => Math.max(maxOffset, item.offsetMs),
      0,
    );
    this.effectiveDurationMs = Math.max(0, record.durationMs, maxEventOffset);
    this.statusState = 'idle';
    this.pausedOffsetMs = 0;
    this.nextIndex = 0;
    this.notifyProgress();
  }

  play(record?: PerformanceRecord): void {
    if (record) {
      this.load(record);
    }
    if (!this.record) {
      throw new Error('No PerformanceRecord loaded for playback.');
    }
    if (this.statusState === 'playing') {
      return;
    }

    if (this.statusState === 'completed') {
      this.pausedOffsetMs = 0;
      this.nextIndex = 0;
    }

    this.playbackCycle += 1;
    this.anchorNowMs = this.now() - this.pausedOffsetMs;
    this.statusState = 'playing';
    this.tick();
  }

  pause(): void {
    if (this.statusState !== 'playing') {
      return;
    }
    this.pausedOffsetMs = Math.min(
      this.effectiveDurationMs,
      Math.max(0, this.now() - this.anchorNowMs),
    );
    this.clearTimer();
    this.statusState = 'paused';
    this.notifyProgress();
  }

  stop(): void {
    this.clearTimer();
    this.pausedOffsetMs = 0;
    this.nextIndex = 0;
    this.statusState = 'idle';
    this.notifyProgress();
  }

  restart(): void {
    if (!this.record) {
      throw new Error('No PerformanceRecord loaded for playback.');
    }
    this.stop();
    this.play();
  }

  seek(offsetMs: number): void {
    if (!this.record) {
      return;
    }
    const clamped = Math.min(
      this.effectiveDurationMs,
      Math.max(0, Number.isFinite(offsetMs) ? offsetMs : 0),
    );
    const wasPlaying = this.statusState === 'playing';
    this.clearTimer();
    this.pausedOffsetMs = clamped;
    this.nextIndex = this.sortedEvents.findIndex((event) => event.offsetMs >= clamped);
    if (this.nextIndex === -1) {
      this.nextIndex = this.sortedEvents.length;
    }
    if (wasPlaying) {
      this.anchorNowMs = this.now() - clamped;
      this.tick();
    } else {
      this.notifyProgress();
    }
  }

  dispose(): void {
    this.clearTimer();
    this.listeners.clear();
    this.record = null;
    this.sortedEvents = [];
    this.effectiveDurationMs = 0;
    this.pausedOffsetMs = 0;
    this.nextIndex = 0;
    this.statusState = 'idle';
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private notifyProgress(): void {
    const snapshot = this.getProgressSnapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private isPlayingCycle(cycle: number): boolean {
    return this.statusState === 'playing' && this.playbackCycle === cycle;
  }

  private tick(): void {
    if (this.statusState !== 'playing') {
      return;
    }

    const activeCycle = this.playbackCycle;
    const elapsed = Math.max(0, this.now() - this.anchorNowMs);

    while (this.nextIndex < this.sortedEvents.length) {
      const candidate = this.sortedEvents[this.nextIndex];
      if (!candidate || candidate.offsetMs > elapsed + 0.5) {
        break;
      }

      const eventIndex = this.nextIndex;
      this.nextIndex += 1;

      this.bus.emit(
        createPluckEvent({
          id: `${candidate.id}-pb-${String(this.playbackCycle)}-${String(eventIndex)}`,
          timestampMs: this.now(),
          stringId: candidate.stringId,
          note: candidate.note,
          frequencyHz: candidate.frequencyHz,
          velocity: candidate.velocity,
          handedness: candidate.handedness,
          fingerId: candidate.fingerId,
          confidence: candidate.confidence,
          source: 'playback',
        }),
      );

      if (!this.isPlayingCycle(activeCycle)) {
        return;
      }
    }

    const allEventsEmitted = this.nextIndex >= this.sortedEvents.length;
    if (allEventsEmitted && elapsed >= this.effectiveDurationMs) {
      this.clearTimer();
      this.pausedOffsetMs = this.effectiveDurationMs;
      this.statusState = 'completed';
      this.notifyProgress();
      return;
    }

    this.notifyProgress();

    const nextTargetOffset = !allEventsEmitted
      ? (this.sortedEvents[this.nextIndex]?.offsetMs ?? this.effectiveDurationMs)
      : this.effectiveDurationMs;

    const currentElapsed = Math.max(0, this.now() - this.anchorNowMs);
    const msUntilTarget = Math.max(0, nextTargetOffset - currentElapsed);
    const delayMs =
      this.progressIntervalMs > 0
        ? Math.min(msUntilTarget, this.progressIntervalMs)
        : msUntilTarget;

    this.clearTimer();
    this.timerId = setTimeout(() => {
      this.timerId = null;
      this.tick();
    }, delayMs);
  }
}
