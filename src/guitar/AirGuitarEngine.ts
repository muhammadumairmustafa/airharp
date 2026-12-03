import { testSegmentIntersection, type Point2D } from '@/gestures/segmentIntersection';
import { FingertipSmoother } from '@/gestures/smoothing';
import type { RootNote, ScaleType } from '@/instrument/InstrumentConfig';
import {
  createPluckEvent,
  type FingerId,
  type Handedness,
  type PluckEvent,
  type PluckEventBus,
} from '@/instrument/PluckEvent';
import {
  midiToFrequencyHz,
  midiToNoteName,
  rootNoteToSemitone,
  SCALE_INTERVALS,
} from '@/instrument/ScaleMapper';
import { landmarkToCanonical } from '@/vision/coordinateMapping';
import {
  FINGERTIP_INDICES,
  type TrackedHand,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

export interface DrawnGuitarString {
  readonly id: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly midi: number;
  readonly note: string;
  readonly frequencyHz: number;
  readonly createdAtMs: number;
}

export interface StretchPreview {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly length: number;
  readonly readyToCommit: boolean;
  readonly midi: number;
  readonly note: string;
  readonly frequencyHz: number;
}

export interface HandPinchState {
  readonly handedness: Handedness;
  readonly isPinching: boolean;
  readonly confirmedPinch: boolean;
  readonly pinchPoint: Point2D;
  readonly pinchRatio: number;
}

export interface AirGuitarFrameResult {
  readonly strings: readonly DrawnGuitarString[];
  readonly preview: StretchPreview | null;
  readonly pinchStates: readonly HandPinchState[];
  readonly createdString: DrawnGuitarString | null;
  readonly pluckedEvents: readonly PluckEvent[];
}

export interface AirGuitarEngineOptions {
  readonly rootNote?: RootNote;
  readonly scale?: ScaleType | 'chromatic';
  readonly minStretchLength?: number;
  readonly pinchEnterRatio?: number;
  readonly pinchExitRatio?: number;
  readonly maxPinchDistance?: number;
  readonly pinchConfirmFrames?: number;
  readonly minConfidence?: number;
  readonly maxFrameGapMs?: number;
  readonly cooldownMs?: number;
  readonly touchRadius?: number;
  readonly minDisplacement?: number;
  readonly createGraceMs?: number;
}

const DEFAULT_MIN_STRETCH_LENGTH = 0.1;
const DEFAULT_PINCH_ENTER_RATIO = 0.28;
const DEFAULT_PINCH_EXIT_RATIO = 0.37;
const DEFAULT_MAX_PINCH_DISTANCE = 0.055;
const DEFAULT_PINCH_CONFIRM_FRAMES = 2;
const DEFAULT_MIN_CONFIDENCE = 0.58;
const DEFAULT_MAX_FRAME_GAP_MS = 180;
const DEFAULT_COOLDOWN_MS = 135;
const DEFAULT_TOUCH_RADIUS = 0.018;
const DEFAULT_MIN_DISPLACEMENT = 0.004;
const DEFAULT_CREATE_GRACE_MS = 340;
const MAX_DRAWN_STRINGS = 16;

// Guitar playable range: E2 (MIDI 40) at the bottom up to E5 (MIDI 76) at the top.
const GUITAR_MIN_MIDI = 40;
const GUITAR_MAX_MIDI = 76;

const STRUM_FINGER_ORDER: ReadonlyArray<Exclude<FingerId, 'pointer'>> = [
  'index',
  'middle',
  'ring',
  'thumb',
];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.5;
  }
  return Math.min(1, Math.max(0, value));
}

function buildGuitarScalePool(
  rootNote: RootNote,
  scale: ScaleType | 'chromatic',
): readonly number[] {
  const rootSemitone = rootNoteToSemitone(rootNote);
  const intervals: readonly number[] =
    scale === 'chromatic'
      ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      : SCALE_INTERVALS[scale];

  const pool: number[] = [];
  for (let midi = GUITAR_MIN_MIDI; midi <= GUITAR_MAX_MIDI; midi += 1) {
    const semitone = (((midi - rootSemitone) % 12) + 12) % 12;
    if (intervals.includes(semitone)) {
      pool.push(midi);
    }
  }
  return pool.length > 0 ? pool : [40, 45, 50, 55, 59, 64];
}

/**
 * Maps vertical position in `[0, 1]` (0 = top of video, 1 = bottom of video)
 * onto a guitar pitch: lower on screen produces a lower note; higher on screen
 * produces a higher note.
 */
export function mapVerticalPositionToGuitarNote(
  yNormalized: number,
  rootNote: RootNote = 'E',
  scale: ScaleType | 'chromatic' = 'pentatonic',
): { readonly midi: number; readonly note: string; readonly frequencyHz: number } {
  const yMin = 0.12;
  const yMax = 0.88;
  const clampedY = Math.min(yMax, Math.max(yMin, clamp01(yNormalized)));
  const heightRatio = (yMax - clampedY) / (yMax - yMin);

  const pool = buildGuitarScalePool(rootNote, scale);
  const index = Math.min(
    pool.length - 1,
    Math.max(0, Math.round(heightRatio * (pool.length - 1))),
  );
  const midi = pool[index] ?? 52;

  return {
    midi,
    note: midiToNoteName(midi),
    frequencyHz: midiToFrequencyHz(midi),
  };
}

function distanceBetween(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDistance(point: Point2D, a: Point2D, b: Point2D): number {
  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const abLenSq = abX * abX + abY * abY;
  if (abLenSq <= 1e-12) {
    return distanceBetween(point, a);
  }
  const t = Math.min(
    1,
    Math.max(0, ((point.x - a.x) * abX + (point.y - a.y) * abY) / abLenSq),
  );
  const projX = a.x + t * abX;
  const projY = a.y + t * abY;
  return Math.hypot(point.x - projX, point.y - projY);
}

interface FingerTrackerState {
  prevPos: Point2D;
  prevTimestampMs: number;
  lastPluckByString: Map<string, number>;
  touchArmedByString: Map<string, boolean>;
}

interface PinchSlotState {
  isPinching: boolean;
  consecutiveFrames: number;
}

/**
 * Stateful engine for Air Guitar mode overlaid directly on the mirrored camera video:
 * 1. Two-hand pinch-and-stretch (requiring tight thumb-to-index contact on both hands
 *    for consecutive frames, and releasing cleanly while hands stay visible) creates
 *    persistent custom guitar strings right where stretched.
 * 2. Touching or strumming any placed string with a fingertip emits a `PluckEvent`.
 */
export class AirGuitarEngine {
  private readonly minStretchLength: number;
  private readonly pinchEnterRatio: number;
  private readonly pinchExitRatio: number;
  private readonly maxPinchDistance: number;
  private readonly pinchConfirmFrames: number;
  private readonly minConfidence: number;
  private readonly maxFrameGapMs: number;
  private readonly cooldownMs: number;
  private readonly touchRadius: number;
  private readonly minDisplacement: number;
  private readonly createGraceMs: number;

  private rootNote: RootNote;
  private scale: ScaleType | 'chromatic';
  private strings: DrawnGuitarString[] = [];
  private stringCounter = 0;

  private readonly smoother = new FingertipSmoother({ maxGapMs: 180 });
  private readonly pinchStateBySlot = new Map<string, PinchSlotState>();
  private readonly fingerStates = new Map<string, FingerTrackerState>();
  private readonly handStringCooldowns = new Map<string, number>();

  private activeStretch: {
    readonly p1: Point2D;
    readonly p2: Point2D;
    readonly length: number;
    readonly frames: number;
  } | null = null;
  private stretchDropoutGraceFrames = 0;

  constructor(options: AirGuitarEngineOptions = {}) {
    this.rootNote = options.rootNote ?? 'E';
    this.scale = options.scale ?? 'pentatonic';
    this.minStretchLength = options.minStretchLength ?? DEFAULT_MIN_STRETCH_LENGTH;
    this.pinchEnterRatio = options.pinchEnterRatio ?? DEFAULT_PINCH_ENTER_RATIO;
    this.pinchExitRatio = options.pinchExitRatio ?? DEFAULT_PINCH_EXIT_RATIO;
    this.maxPinchDistance = options.maxPinchDistance ?? DEFAULT_MAX_PINCH_DISTANCE;
    this.pinchConfirmFrames = options.pinchConfirmFrames ?? DEFAULT_PINCH_CONFIRM_FRAMES;
    this.minConfidence = options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;
    this.maxFrameGapMs = options.maxFrameGapMs ?? DEFAULT_MAX_FRAME_GAP_MS;
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.touchRadius = options.touchRadius ?? DEFAULT_TOUCH_RADIUS;
    this.minDisplacement = options.minDisplacement ?? DEFAULT_MIN_DISPLACEMENT;
    this.createGraceMs = options.createGraceMs ?? DEFAULT_CREATE_GRACE_MS;
  }

  getStrings(): readonly DrawnGuitarString[] {
    return this.strings;
  }

  setMusicalContext(rootNote: RootNote, scale: ScaleType | 'chromatic'): void {
    this.rootNote = rootNote;
    this.scale = scale;
  }

  addStringFromEndpoints(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    timestampMs = performance.now(),
  ): DrawnGuitarString | null {
    const p1 = { x: clamp01(x1), y: clamp01(y1) };
    const p2 = { x: clamp01(x2), y: clamp01(y2) };
    if (distanceBetween(p1, p2) < this.minStretchLength) {
      return null;
    }

    const ordered = p1.x <= p2.x ? { start: p1, end: p2 } : { start: p2, end: p1 };
    const midY = (ordered.start.y + ordered.end.y) * 0.5;
    const mapped = mapVerticalPositionToGuitarNote(midY, this.rootNote, this.scale);

    this.stringCounter += 1;
    const created: DrawnGuitarString = {
      id: `guitar-str-${String(this.stringCounter)}`,
      x1: ordered.start.x,
      y1: ordered.start.y,
      x2: ordered.end.x,
      y2: ordered.end.y,
      midi: mapped.midi,
      note: mapped.note,
      frequencyHz: mapped.frequencyHz,
      createdAtMs: timestampMs,
    };

    this.strings = [...this.strings.slice(-(MAX_DRAWN_STRINGS - 1)), created];
    return created;
  }

  undoLastString(): DrawnGuitarString | null {
    if (this.strings.length === 0) {
      return null;
    }
    const removed = this.strings[this.strings.length - 1] ?? null;
    this.strings = this.strings.slice(0, -1);
    return removed;
  }

  clearStrings(): void {
    this.strings = [];
    this.activeStretch = null;
    this.stretchDropoutGraceFrames = 0;
  }

  resetTracking(): void {
    this.smoother.resetAll();
    this.pinchStateBySlot.clear();
    this.fingerStates.clear();
    this.handStringCooldowns.clear();
    this.activeStretch = null;
    this.stretchDropoutGraceFrames = 0;
  }

  processFrame(frame: TrackingFrame, bus?: PluckEventBus): AirGuitarFrameResult {
    const needsMirrorX = frame.source === 'camera' && !frame.mirroredX;
    const timestampMs = frame.timestampMs;

    const pinchStates: HandPinchState[] = [];
    let preview: StretchPreview | null = null;
    let createdString: DrawnGuitarString | null = null;
    const pluckedEvents: PluckEvent[] = [];

    if (frame.source === 'camera') {
      const eligibleHands = frame.hands.filter(
        (hand) => hand.confidence >= this.minConfidence && hand.landmarks.length >= 21,
      );

      const seenSlots = new Set<string>();
      for (let idx = 0; idx < eligibleHands.length; idx += 1) {
        const hand = eligibleHands[idx];
        if (!hand) {
          continue;
        }
        const slotKey = `${hand.handedness}:${String(idx)}`;
        seenSlots.add(slotKey);
        pinchStates.push(this.evaluateHandPinch(hand, slotKey, needsMirrorX));
      }

      for (const existingSlot of Array.from(this.pinchStateBySlot.keys())) {
        if (!seenSlots.has(existingSlot)) {
          this.pinchStateBySlot.delete(existingSlot);
        }
      }

      const confirmedPinchHands = pinchStates.filter((state) => state.confirmedPinch);
      const anyReleasedExplicitly = pinchStates.some((state) => !state.isPinching);

      if (
        confirmedPinchHands.length >= 2 &&
        confirmedPinchHands[0] &&
        confirmedPinchHands[1]
      ) {
        const p1 = confirmedPinchHands[0].pinchPoint;
        const p2 = confirmedPinchHands[1].pinchPoint;
        const length = distanceBetween(p1, p2);
        const readyToCommit = length >= this.minStretchLength;
        const midY = (p1.y + p2.y) * 0.5;
        const pitch = mapVerticalPositionToGuitarNote(midY, this.rootNote, this.scale);
        const nextFrames = (this.activeStretch?.frames ?? 0) + 1;

        this.activeStretch = { p1, p2, length, frames: nextFrames };
        this.stretchDropoutGraceFrames = 0;

        preview = {
          x1: p1.x,
          y1: p1.y,
          x2: p2.x,
          y2: p2.y,
          length,
          readyToCommit,
          midi: pitch.midi,
          note: pitch.note,
          frequencyHz: pitch.frequencyHz,
        };
      } else if (this.activeStretch) {
        // Only commit if the user genuinely opened at least one pinched hand while tracked;
        // do not commit falsely when MediaPipe momentarily drops a hand for 1-2 frames.
        if (
          eligibleHands.length >= 1 &&
          anyReleasedExplicitly &&
          this.activeStretch.frames >= 1 &&
          this.activeStretch.length >= this.minStretchLength
        ) {
          createdString = this.addStringFromEndpoints(
            this.activeStretch.p1.x,
            this.activeStretch.p1.y,
            this.activeStretch.p2.x,
            this.activeStretch.p2.y,
            timestampMs,
          );
          this.activeStretch = null;
          this.stretchDropoutGraceFrames = 0;
        } else if (eligibleHands.length < 2 && this.stretchDropoutGraceFrames < 3) {
          // Hold preview briefly across a transient 1-hand frame drop
          this.stretchDropoutGraceFrames += 1;
          const midY = (this.activeStretch.p1.y + this.activeStretch.p2.y) * 0.5;
          const pitch = mapVerticalPositionToGuitarNote(midY, this.rootNote, this.scale);
          preview = {
            x1: this.activeStretch.p1.x,
            y1: this.activeStretch.p1.y,
            x2: this.activeStretch.p2.x,
            y2: this.activeStretch.p2.y,
            length: this.activeStretch.length,
            readyToCommit: this.activeStretch.length >= this.minStretchLength,
            midi: pitch.midi,
            note: pitch.note,
            frequencyHz: pitch.frequencyHz,
          };
        } else {
          this.activeStretch = null;
          this.stretchDropoutGraceFrames = 0;
        }
      }

      // Prune stale finger states for hands no longer present
      const activeKeys = new Set<string>();
      const isStretchingNow = this.activeStretch !== null;
      for (let hIdx = 0; hIdx < eligibleHands.length; hIdx += 1) {
        const hand = eligibleHands[hIdx];
        const pinch = pinchStates[hIdx];
        if (!hand) {
          continue;
        }
        if (isStretchingNow) {
          continue;
        }
        for (const fingerId of STRUM_FINGER_ORDER) {
          if (pinch?.isPinching && (fingerId === 'thumb' || fingerId === 'index')) {
            continue;
          }
          const landmarkIdx = FINGERTIP_INDICES[fingerId];
          const lm = hand.landmarks[landmarkIdx];
          if (!lm) {
            continue;
          }
          const canonical = landmarkToCanonical(lm, { mirrorX: needsMirrorX });
          const fingerKey = `${hand.handedness}:${String(hIdx)}:${fingerId}`;
          activeKeys.add(fingerKey);
          const events = this.processFingerForPlucks(
            fingerKey,
            { x: canonical.x, y: canonical.y },
            timestampMs,
            hand.handedness,
            fingerId,
            hand.confidence,
            'camera',
          );
          for (const ev of events) {
            pluckedEvents.push(ev);
            bus?.emit(ev);
          }
        }
      }

      for (const existingKey of Array.from(this.fingerStates.keys())) {
        if (!activeKeys.has(existingKey)) {
          this.fingerStates.delete(existingKey);
          this.smoother.reset(existingKey);
        }
      }
    } else {
      const activeKeys = new Set<string>();
      const hand = frame.hands[0];
      const pointerTip = hand?.fingertips[0];
      if (hand && pointerTip) {
        const canonical = landmarkToCanonical(pointerTip.landmark, { mirrorX: false });
        const fingerKey = 'demo:pointer';
        activeKeys.add(fingerKey);
        const events = this.processFingerForPlucks(
          fingerKey,
          { x: canonical.x, y: canonical.y },
          timestampMs,
          hand.handedness,
          pointerTip.fingerId,
          hand.confidence,
          'demo',
        );
        for (const ev of events) {
          pluckedEvents.push(ev);
          bus?.emit(ev);
        }
      }
      for (const existingKey of Array.from(this.fingerStates.keys())) {
        if (!activeKeys.has(existingKey)) {
          this.fingerStates.delete(existingKey);
          this.smoother.reset(existingKey);
        }
      }
    }

    return {
      strings: this.strings,
      preview,
      pinchStates,
      createdString,
      pluckedEvents,
    };
  }

  private evaluateHandPinch(
    hand: TrackedHand,
    slotKey: string,
    needsMirrorX: boolean,
  ): HandPinchState {
    const wrist = hand.landmarks[0];
    const indexMcp = hand.landmarks[5];
    const middleMcp = hand.landmarks[9];
    const pinkyMcp = hand.landmarks[17];
    const thumbTip = hand.landmarks[4];
    const indexTip = hand.landmarks[8];

    if (!wrist || !middleMcp || !thumbTip || !indexTip) {
      this.pinchStateBySlot.delete(slotKey);
      return {
        handedness: hand.handedness,
        isPinching: false,
        confirmedPinch: false,
        pinchPoint: { x: 0.5, y: 0.5 },
        pinchRatio: 1,
      };
    }

    const wristP = landmarkToCanonical(wrist, { mirrorX: needsMirrorX });
    const mcpP = landmarkToCanonical(middleMcp, { mirrorX: needsMirrorX });
    const palmWidth =
      indexMcp && pinkyMcp
        ? distanceBetween(
            landmarkToCanonical(indexMcp, { mirrorX: needsMirrorX }),
            landmarkToCanonical(pinkyMcp, { mirrorX: needsMirrorX }),
          )
        : 0;
    const thumbP = landmarkToCanonical(thumbTip, { mirrorX: needsMirrorX });
    const indexP = landmarkToCanonical(indexTip, { mirrorX: needsMirrorX });

    // Use the largest reliable palm axis so foreshortening when tilting the hand
    // does not inflate the ratio and cause false pinches.
    const handScale = Math.max(0.08, distanceBetween(wristP, mcpP), palmWidth);
    const pinchDistance = distanceBetween(thumbP, indexP);
    const pinchRatio = pinchDistance / handScale;

    const prevState = this.pinchStateBySlot.get(slotKey) ?? {
      isPinching: false,
      consecutiveFrames: 0,
    };

    const withinMaxAbs = pinchDistance <= this.maxPinchDistance;
    const isPinching = prevState.isPinching
      ? pinchRatio <= this.pinchExitRatio && pinchDistance <= this.maxPinchDistance * 1.35
      : pinchRatio <= this.pinchEnterRatio && withinMaxAbs;

    const consecutiveFrames = isPinching ? prevState.consecutiveFrames + 1 : 0;
    this.pinchStateBySlot.set(slotKey, { isPinching, consecutiveFrames });

    return {
      handedness: hand.handedness,
      isPinching,
      confirmedPinch: isPinching && consecutiveFrames >= this.pinchConfirmFrames,
      pinchPoint: {
        x: (thumbP.x + indexP.x) * 0.5,
        y: (thumbP.y + indexP.y) * 0.5,
      },
      pinchRatio,
    };
  }

  private processFingerForPlucks(
    fingerKey: string,
    rawPoint: Point2D,
    timestampMs: number,
    handedness: Handedness,
    fingerId: FingerId,
    confidence: number,
    source: 'camera' | 'demo',
  ): PluckEvent[] {
    const smoothed = this.smoother.smooth(fingerKey, rawPoint, timestampMs);
    const curr: Point2D = { x: smoothed.x, y: smoothed.y };

    const existing = this.fingerStates.get(fingerKey);
    if (!existing) {
      this.fingerStates.set(fingerKey, {
        prevPos: curr,
        prevTimestampMs: timestampMs,
        lastPluckByString: new Map(),
        touchArmedByString: new Map(),
      });
      return [];
    }

    const dtMs = timestampMs - existing.prevTimestampMs;
    if (dtMs <= 0 || dtMs > this.maxFrameGapMs) {
      existing.prevPos = curr;
      existing.prevTimestampMs = timestampMs;
      return [];
    }

    const prev = existing.prevPos;
    const displacement = distanceBetween(prev, curr);
    const speed = displacement / (dtMs / 1000);
    const velocity = Math.min(1, Math.max(0.18, 0.18 + (speed / 2.6) * 0.82));

    const emitted: PluckEvent[] = [];

    for (const guitarString of this.strings) {
      if (timestampMs - guitarString.createdAtMs < this.createGraceMs) {
        continue;
      }

      const strA = { x: guitarString.x1, y: guitarString.y1 };
      const strB = { x: guitarString.x2, y: guitarString.y2 };
      const dist = pointToSegmentDistance(curr, strA, strB);
      const armed = existing.touchArmedByString.get(guitarString.id) ?? true;

      if (!armed && dist > this.touchRadius * 1.8) {
        existing.touchArmedByString.set(guitarString.id, true);
      }

      const lastPluckMs = existing.lastPluckByString.get(guitarString.id) ?? -Infinity;
      const handStringKey = `${handedness}:${guitarString.id}`;
      const lastHandPluckMs = this.handStringCooldowns.get(handStringKey) ?? -Infinity;
      if (
        timestampMs - lastPluckMs < this.cooldownMs ||
        timestampMs - lastHandPluckMs < this.cooldownMs
      ) {
        continue;
      }

      const hitSegment =
        displacement >= this.minDisplacement &&
        testSegmentIntersection(prev, curr, strA, strB).intersects;
      const hitTouch =
        armed && displacement >= this.minDisplacement * 0.5 && dist <= this.touchRadius;

      if (hitSegment || hitTouch) {
        existing.lastPluckByString.set(guitarString.id, timestampMs);
        this.handStringCooldowns.set(handStringKey, timestampMs);
        existing.touchArmedByString.set(guitarString.id, false);
        emitted.push(
          createPluckEvent({
            timestampMs,
            stringId: guitarString.id,
            note: guitarString.note,
            frequencyHz: guitarString.frequencyHz,
            velocity,
            handedness,
            fingerId,
            confidence,
            source,
          }),
        );
      }
    }

    existing.prevPos = curr;
    existing.prevTimestampMs = timestampMs;
    return emitted;
  }
}
