import type { HandMode } from '@/instrument/InstrumentConfig';
import {
  createPluckEvent,
  type PluckEvent,
  type PluckEventBus,
} from '@/instrument/PluckEvent';
import type { VirtualString } from '@/instrument/StringLayout';
import {
  IDENTITY_CALIBRATION,
  landmarkToCanonical,
  normalizeCalibrationTransform,
  type CalibrationTransform,
} from '@/vision/coordinateMapping';
import type { TrackedHand, TrackingFrame } from '@/vision/landmarkTypes';
import { testVerticalStringCrossing } from '@/gestures/segmentIntersection';
import { FingertipSmoother, type FingertipSmootherOptions } from '@/gestures/smoothing';

export const DEFAULT_MIN_CONFIDENCE = 0.55;
export const DEFAULT_MAX_FRAME_GAP_MS = 160;
export const DEFAULT_MIN_DISPLACEMENT = 0.004;
export const DEFAULT_COOLDOWN_MS = 110;
export const DEFAULT_HYSTERESIS_MARGIN = 0.015;
export const DEFAULT_MIN_VELOCITY = 0.12;
export const DEFAULT_MAX_VELOCITY = 1.0;
export const DEFAULT_MIN_SPEED = 0.15;
export const DEFAULT_MAX_SPEED = 3.0;

export interface GestureEngineOptions {
  readonly bus?: PluckEventBus;
  /** Minimum hand tracking confidence in [0, 1]. Default: 0.55 */
  readonly minConfidence?: number;
  /** Maximum elapsed time (ms) between consecutive frames for a finger before history resets. Default: 160 */
  readonly maxFrameGapMs?: number;
  /** Minimum canonical segment length required to trigger a pluck. Default: 0.004 */
  readonly minDisplacement?: number;
  /** Minimum cooldown (ms) per (finger, string) pair between plucks. Default: 110 */
  readonly cooldownMs?: number;
  /** Canonical X clearance required from string.x before a finger can re-pluck that string. Default: 0.015 */
  readonly hysteresisMargin?: number;
  /** Minimum mapped musical velocity in [0, 1]. Default: 0.12 */
  readonly minVelocity?: number;
  /** Maximum mapped musical velocity in [0, 1]. Default: 1.0 */
  readonly maxVelocity?: number;
  /** Canonical speed (units/sec) at or below which minVelocity is emitted. Default: 0.15 */
  readonly minSpeed?: number;
  /** Canonical speed (units/sec) at or above which maxVelocity is emitted. Default: 3.0 */
  readonly maxSpeed?: number;
  /** Optional canonical calibration transform applied to incoming landmarks. */
  readonly calibration?: Partial<CalibrationTransform>;
  /** Options forwarded to the camera FingertipSmoother. */
  readonly smootherOptions?: FingertipSmootherOptions;
  /** Whether to apply smoothing to `source: 'demo'` frames. Default: false */
  readonly smoothDemo?: boolean;
}

interface FingerTrackState {
  x: number;
  y: number;
  timestampMs: number;
}

interface StringPluckGuard {
  lastPluckTimestampMs: number;
  awaitingHysteresisClear: boolean;
}

interface PendingCrossing {
  readonly string: VirtualString;
  readonly t: number;
}

function resolveFinitePositive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function resolveFiniteNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function selectActiveHands(
  hands: readonly TrackedHand[],
  minConfidence: number,
  handMode: HandMode,
): readonly TrackedHand[] {
  const validHands = hands.filter(
    (hand) =>
      Number.isFinite(hand.confidence) &&
      hand.confidence >= minConfidence &&
      hand.fingertips.length > 0,
  );

  if (validHands.length <= 1) {
    return validHands;
  }

  const maxHands = handMode === 'one-hand' ? 1 : 2;
  const sorted = [...validHands].sort((a, b) => b.confidence - a.confidence);
  return sorted.slice(0, maxHands);
}

function buildHandSlotPrefix(
  frame: TrackingFrame,
  hand: TrackedHand,
  handIndex: number,
  handednessCounts: ReadonlyMap<string, number>,
): string {
  if (frame.source === 'demo') {
    return `demo:${hand.id}`;
  }

  const countForHandedness = handednessCounts.get(hand.handedness) ?? 0;
  if (hand.handedness !== 'unknown' && countForHandedness === 1) {
    return `camera:${hand.handedness}`;
  }

  return `camera:${hand.id || String(handIndex)}`;
}

/**
 * Spatial pluck detection engine consuming normalized `TrackingFrame` snapshots
 * and `VirtualString[]` layouts to emit debounced, velocity-mapped `PluckEvent`s.
 */
export class GestureEngine {
  private readonly bus: PluckEventBus | undefined;
  private readonly minConfidence: number;
  private readonly maxFrameGapMs: number;
  private readonly minDisplacement: number;
  private readonly cooldownMs: number;
  private readonly hysteresisMargin: number;
  private readonly minVelocity: number;
  private readonly maxVelocity: number;
  private readonly minSpeed: number;
  private readonly maxSpeed: number;
  private readonly smoothDemo: boolean;
  private readonly smoother: FingertipSmoother;

  private calibration: CalibrationTransform;
  private lastFrameTimestampMs: number | null = null;
  private readonly fingerHistory = new Map<string, FingerTrackState>();
  private readonly pluckGuards = new Map<string, Map<string, StringPluckGuard>>();

  constructor(options: GestureEngineOptions = {}) {
    this.bus = options.bus;
    this.minConfidence = clampRange(
      options.minConfidence ?? DEFAULT_MIN_CONFIDENCE,
      0,
      1,
    );
    this.maxFrameGapMs = resolveFinitePositive(
      options.maxFrameGapMs,
      DEFAULT_MAX_FRAME_GAP_MS,
    );
    this.minDisplacement = resolveFiniteNonNegative(
      options.minDisplacement,
      DEFAULT_MIN_DISPLACEMENT,
    );
    this.cooldownMs = resolveFiniteNonNegative(options.cooldownMs, DEFAULT_COOLDOWN_MS);
    this.hysteresisMargin = resolveFiniteNonNegative(
      options.hysteresisMargin,
      DEFAULT_HYSTERESIS_MARGIN,
    );

    const minVel = clampRange(options.minVelocity ?? DEFAULT_MIN_VELOCITY, 0, 1);
    const maxVel = clampRange(options.maxVelocity ?? DEFAULT_MAX_VELOCITY, 0, 1);
    this.minVelocity = Math.min(minVel, maxVel);
    this.maxVelocity = Math.max(minVel, maxVel);

    const minSpd = resolveFiniteNonNegative(options.minSpeed, DEFAULT_MIN_SPEED);
    const maxSpd = resolveFinitePositive(options.maxSpeed, DEFAULT_MAX_SPEED);
    this.minSpeed = Math.min(minSpd, maxSpd);
    this.maxSpeed = Math.max(minSpd + 1e-6, maxSpd);

    this.smoothDemo = options.smoothDemo ?? false;
    this.calibration = normalizeCalibrationTransform(
      options.calibration ?? IDENTITY_CALIBRATION,
    );
    this.smoother = new FingertipSmoother({
      maxGapMs: this.maxFrameGapMs,
      ...options.smootherOptions,
    });
  }

  get activeFingerCount(): number {
    return this.fingerHistory.size;
  }

  getCalibration(): CalibrationTransform {
    return this.calibration;
  }

  setCalibration(calibration?: Partial<CalibrationTransform>): void {
    this.calibration = normalizeCalibrationTransform(calibration);
    this.reset();
  }

  reset(): void {
    this.lastFrameTimestampMs = null;
    this.fingerHistory.clear();
    this.pluckGuards.clear();
    this.smoother.resetAll();
  }

  processFrame(
    frame: TrackingFrame,
    strings: readonly VirtualString[],
    handMode: HandMode = 'one-hand',
    busOverride?: PluckEventBus,
  ): readonly PluckEvent[] {
    if (!Number.isFinite(frame.timestampMs) || frame.timestampMs < 0) {
      return [];
    }

    if (this.lastFrameTimestampMs !== null) {
      if (frame.timestampMs < this.lastFrameTimestampMs) {
        // Clock jumped backwards (e.g. tracker restart); clear stale trajectories.
        this.reset();
        this.lastFrameTimestampMs = frame.timestampMs;
      } else if (frame.timestampMs === this.lastFrameTimestampMs) {
        return [];
      } else if (frame.timestampMs - this.lastFrameTimestampMs > this.maxFrameGapMs) {
        this.clearTrajectories();
        this.lastFrameTimestampMs = frame.timestampMs;
      } else {
        this.lastFrameTimestampMs = frame.timestampMs;
      }
    } else {
      this.lastFrameTimestampMs = frame.timestampMs;
    }

    const activeHands = selectActiveHands(frame.hands, this.minConfidence, handMode);
    if (activeHands.length === 0) {
      this.clearTrajectories();
      return [];
    }

    const handednessCounts = new Map<string, number>();
    for (const hand of activeHands) {
      handednessCounts.set(
        hand.handedness,
        (handednessCounts.get(hand.handedness) ?? 0) + 1,
      );
    }

    const seenFingerKeys = new Set<string>();
    const emittedEvents: PluckEvent[] = [];
    const targetBus = busOverride ?? this.bus;
    const needsMirrorX = frame.source === 'camera' && !frame.mirroredX;
    const shouldSmooth = frame.source === 'camera' || this.smoothDemo;

    for (let handIndex = 0; handIndex < activeHands.length; handIndex += 1) {
      const hand = activeHands[handIndex];
      if (!hand) {
        continue;
      }

      const handPrefix = buildHandSlotPrefix(frame, hand, handIndex, handednessCounts);

      for (const tip of hand.fingertips) {
        const fingerKey = `${handPrefix}:${tip.fingerId}`;
        seenFingerKeys.add(fingerKey);

        const canonical = landmarkToCanonical(tip.landmark, {
          calibration: this.calibration,
          mirrorX: needsMirrorX,
          clamp: true,
        });

        const currentPoint = shouldSmooth
          ? this.smoother.smooth(
              fingerKey,
              { x: canonical.x, y: canonical.y },
              frame.timestampMs,
            )
          : { x: canonical.x, y: canonical.y };

        const previous = this.fingerHistory.get(fingerKey);
        if (!previous) {
          this.fingerHistory.set(fingerKey, {
            x: currentPoint.x,
            y: currentPoint.y,
            timestampMs: frame.timestampMs,
          });
          this.updateHysteresisClearance(fingerKey, currentPoint.x, strings);
          continue;
        }

        const dtMs = frame.timestampMs - previous.timestampMs;
        if (dtMs <= 0 || dtMs > this.maxFrameGapMs) {
          this.fingerHistory.set(fingerKey, {
            x: currentPoint.x,
            y: currentPoint.y,
            timestampMs: frame.timestampMs,
          });
          this.updateHysteresisClearance(fingerKey, currentPoint.x, strings);
          continue;
        }

        const distance = Math.hypot(
          currentPoint.x - previous.x,
          currentPoint.y - previous.y,
        );

        const crossings: PendingCrossing[] = [];
        if (distance >= this.minDisplacement) {
          for (const virtualString of strings) {
            if (!this.canPluckString(fingerKey, virtualString, frame.timestampMs)) {
              continue;
            }

            const crossing = testVerticalStringCrossing(
              previous,
              currentPoint,
              virtualString.x,
              virtualString.yTop,
              virtualString.yBottom,
            );

            if (crossing.crossed && crossing.t !== null) {
              crossings.push({
                string: virtualString,
                t: crossing.t,
              });
            }
          }
        }

        if (crossings.length > 0) {
          crossings.sort((a, b) => a.t - b.t || a.string.index - b.string.index);
          const velocity = this.mapSpeedToVelocity(distance, dtMs);

          for (const crossing of crossings) {
            const event = createPluckEvent({
              timestampMs: frame.timestampMs,
              stringId: crossing.string.stringId,
              note: crossing.string.note,
              frequencyHz: crossing.string.frequencyHz,
              velocity,
              handedness: hand.handedness,
              fingerId: tip.fingerId,
              confidence: hand.confidence,
              source: frame.source,
            });

            this.recordPluckGuard(
              fingerKey,
              crossing.string,
              frame.timestampMs,
              currentPoint.x,
            );
            emittedEvents.push(event);
            targetBus?.emit(event);
          }
        }

        this.updateHysteresisClearance(fingerKey, currentPoint.x, strings);
        this.fingerHistory.set(fingerKey, {
          x: currentPoint.x,
          y: currentPoint.y,
          timestampMs: frame.timestampMs,
        });
      }
    }

    this.pruneMissingFingers(seenFingerKeys);

    return emittedEvents;
  }

  private clearTrajectories(): void {
    this.fingerHistory.clear();
    this.smoother.resetAll();
  }

  private pruneMissingFingers(seenFingerKeys: ReadonlySet<string>): void {
    for (const key of this.fingerHistory.keys()) {
      if (!seenFingerKeys.has(key)) {
        this.fingerHistory.delete(key);
        this.smoother.reset(key);
      }
    }
  }

  private canPluckString(
    fingerKey: string,
    virtualString: VirtualString,
    timestampMs: number,
  ): boolean {
    const guard = this.pluckGuards.get(fingerKey)?.get(virtualString.stringId);
    if (!guard) {
      return true;
    }

    if (guard.awaitingHysteresisClear) {
      return false;
    }

    return timestampMs - guard.lastPluckTimestampMs >= this.cooldownMs;
  }

  private recordPluckGuard(
    fingerKey: string,
    virtualString: VirtualString,
    timestampMs: number,
    currentX: number,
  ): void {
    let stringMap = this.pluckGuards.get(fingerKey);
    if (!stringMap) {
      stringMap = new Map<string, StringPluckGuard>();
      this.pluckGuards.set(fingerKey, stringMap);
    }

    stringMap.set(virtualString.stringId, {
      lastPluckTimestampMs: timestampMs,
      awaitingHysteresisClear:
        Math.abs(currentX - virtualString.x) < this.hysteresisMargin,
    });
  }

  private updateHysteresisClearance(
    fingerKey: string,
    currentX: number,
    strings: readonly VirtualString[],
  ): void {
    const stringMap = this.pluckGuards.get(fingerKey);
    if (!stringMap) {
      return;
    }

    for (const virtualString of strings) {
      const guard = stringMap.get(virtualString.stringId);
      if (guard?.awaitingHysteresisClear) {
        if (Math.abs(currentX - virtualString.x) >= this.hysteresisMargin) {
          guard.awaitingHysteresisClear = false;
        }
      }
    }
  }

  private mapSpeedToVelocity(distance: number, dtMs: number): number {
    const dtSec = dtMs / 1000;
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return this.minVelocity;
    }

    const speed = distance / dtSec;
    const normalized = clampRange(
      (speed - this.minSpeed) / (this.maxSpeed - this.minSpeed),
      0,
      1,
    );
    const curved = Math.pow(normalized, 0.85);
    const velocity = this.minVelocity + curved * (this.maxVelocity - this.minVelocity);
    return clampRange(velocity, this.minVelocity, this.maxVelocity);
  }
}
