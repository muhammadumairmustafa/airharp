/**
 * Core PluckEvent contract shared across gesture detection, audio synthesis,
 * Three.js visual response, and performance recording.
 *
 * Intentionally independent of React, DOM, and Three.js.
 */

export type Handedness = 'left' | 'right' | 'unknown';

export type FingerId = 'thumb' | 'index' | 'middle' | 'ring' | 'pinky' | 'pointer';

export type PluckSource = 'camera' | 'demo' | 'playback';

export interface PluckEvent {
  readonly id: string;
  readonly timestampMs: number;
  readonly stringId: string;
  readonly note: string;
  readonly frequencyHz: number;
  /** Normalized musical velocity in [0, 1]. */
  readonly velocity: number;
  readonly handedness: Handedness;
  readonly fingerId: FingerId;
  /** Tracking confidence in [0, 1]. */
  readonly confidence: number;
  readonly source: PluckSource;
}

export interface CreatePluckEventInput {
  id?: string;
  timestampMs: number;
  stringId: string;
  note: string;
  frequencyHz: number;
  velocity: number;
  handedness: Handedness;
  fingerId: FingerId;
  confidence: number;
  source: PluckSource;
}

export type PluckEventListener = (event: PluckEvent) => void;

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

let sequenceCounter = 0;

export function createPluckEvent(input: CreatePluckEventInput): PluckEvent {
  if (!input.stringId.trim()) {
    throw new Error('PluckEvent requires a non-empty stringId.');
  }
  if (!input.note.trim()) {
    throw new Error('PluckEvent requires a non-empty note.');
  }
  if (!Number.isFinite(input.frequencyHz) || input.frequencyHz <= 0) {
    throw new Error('PluckEvent requires a positive finite frequencyHz.');
  }
  if (!Number.isFinite(input.timestampMs) || input.timestampMs < 0) {
    throw new Error('PluckEvent requires a non-negative finite timestampMs.');
  }

  sequenceCounter += 1;
  const id =
    input.id && input.id.trim().length > 0
      ? input.id
      : `pluck-${String(Math.round(input.timestampMs))}-${String(sequenceCounter)}`;

  return {
    id,
    timestampMs: input.timestampMs,
    stringId: input.stringId,
    note: input.note,
    frequencyHz: input.frequencyHz,
    velocity: clampUnit(input.velocity),
    handedness: input.handedness,
    fingerId: input.fingerId,
    confidence: clampUnit(input.confidence),
    source: input.source,
  };
}

/**
 * Synchronous pub/sub bus so audio, visuals, and recording receive the exact
 * same PluckEvent instance and timestamp without cross-framework coupling.
 */
export class PluckEventBus {
  private readonly listeners = new Set<PluckEventListener>();

  subscribe(listener: PluckEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: PluckEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  clear(): void {
    this.listeners.clear();
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}
