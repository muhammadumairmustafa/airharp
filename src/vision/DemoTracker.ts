import {
  clampNormalizedCoordinate,
  type NormalizedLandmark3D,
  type TrackedHand,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

export type DemoDirection = 'left' | 'right' | 'up' | 'down';

export interface DemoStageBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface DemoTrackerOptions {
  /** Normalized step size used for keyboard directional navigation. Default: 0.04. */
  readonly keyboardStep?: number;
  /** Initial normalized pointer position inside the stage. Default: { x: 0.5, y: 0.5 }. */
  readonly initialPosition?: { readonly x: number; readonly y: number };
  /** Whether the simulated fingertip starts active. Default: false until pointer/keyboard input. */
  readonly startActive?: boolean;
}

export const DEMO_TRACKER_LABEL = 'Simulated Demo Pointer (No Camera Tracking)';

const DEFAULT_KEYBOARD_STEP = 0.04;
const DEFAULT_POSITION = { x: 0.5, y: 0.5 } as const;

/**
 * Simulated pointer and keyboard tracker (`source: 'demo'`).
 *
 * Maps normalized stage coordinates (x, y) into a single simulated fingertip
 * frame so users without webcam access can test overlays and string crossing
 * without ever fabricating 21-point camera landmarks.
 */
export class DemoTracker {
  private readonly keyboardStep: number;
  private position: { x: number; y: number };
  private active: boolean;
  private lastTimestampMs = -1;

  constructor(options: DemoTrackerOptions = {}) {
    this.keyboardStep =
      options.keyboardStep !== undefined &&
      Number.isFinite(options.keyboardStep) &&
      options.keyboardStep > 0
        ? options.keyboardStep
        : DEFAULT_KEYBOARD_STEP;

    const initial = options.initialPosition ?? DEFAULT_POSITION;
    this.position = {
      x: clampNormalizedCoordinate(initial.x),
      y: clampNormalizedCoordinate(initial.y),
    };
    this.active = options.startActive ?? false;
  }

  get isSimulated(): true {
    return true;
  }

  isActive(): boolean {
    return this.active;
  }

  getPosition(): { readonly x: number; readonly y: number } {
    return { x: this.position.x, y: this.position.y };
  }

  setPointerPosition(x: number, y: number, timestampMs?: number): TrackingFrame {
    this.position = {
      x: clampNormalizedCoordinate(x),
      y: clampNormalizedCoordinate(y),
    };
    this.active = true;
    return this.buildFrame(timestampMs);
  }

  setPointerFromClientCoords(
    clientX: number,
    clientY: number,
    bounds: DemoStageBounds,
    timestampMs?: number,
  ): TrackingFrame {
    if (
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      return this.leaveStage(timestampMs);
    }

    const normalizedX = (clientX - bounds.left) / bounds.width;
    const normalizedY = (clientY - bounds.top) / bounds.height;
    return this.setPointerPosition(normalizedX, normalizedY, timestampMs);
  }

  nudge(dx: number, dy: number, timestampMs?: number): TrackingFrame {
    const safeDx = Number.isFinite(dx) ? dx : 0;
    const safeDy = Number.isFinite(dy) ? dy : 0;
    return this.setPointerPosition(
      this.position.x + safeDx,
      this.position.y + safeDy,
      timestampMs,
    );
  }

  moveDirection(
    direction: DemoDirection,
    stepMultiplier = 1,
    timestampMs?: number,
  ): TrackingFrame {
    const multiplier =
      Number.isFinite(stepMultiplier) && stepMultiplier > 0 ? stepMultiplier : 1;
    const delta = this.keyboardStep * multiplier;

    switch (direction) {
      case 'left':
        return this.nudge(-delta, 0, timestampMs);
      case 'right':
        return this.nudge(delta, 0, timestampMs);
      case 'up':
        return this.nudge(0, -delta, timestampMs);
      case 'down':
        return this.nudge(0, delta, timestampMs);
    }
  }

  leaveStage(timestampMs?: number): TrackingFrame {
    this.active = false;
    return this.buildFrame(timestampMs);
  }

  reset(position: { readonly x: number; readonly y: number } = DEFAULT_POSITION): void {
    this.position = {
      x: clampNormalizedCoordinate(position.x),
      y: clampNormalizedCoordinate(position.y),
    };
    this.active = false;
    this.lastTimestampMs = -1;
  }

  getCurrentFrame(timestampMs?: number): TrackingFrame {
    return this.buildFrame(timestampMs);
  }

  private buildFrame(rawTimestampMs?: number): TrackingFrame {
    const timestampMs = this.resolveMonotonicTimestamp(rawTimestampMs);

    if (!this.active) {
      return {
        timestampMs,
        hands: [],
        inferenceMs: 0,
        source: 'demo',
        mirroredX: false,
      };
    }

    const simulatedLandmark: NormalizedLandmark3D = {
      x: this.position.x,
      y: this.position.y,
      z: 0,
      visibility: 1,
    };

    const simulatedHand: TrackedHand = {
      id: 'demo-pointer',
      handedness: 'unknown',
      confidence: 1,
      // Explicitly empty: demo mode simulates a single pointer fingertip without faking camera landmarks.
      landmarks: [],
      fingertips: [
        {
          fingerId: 'pointer',
          landmarkIndex: null,
          landmark: simulatedLandmark,
        },
      ],
    };

    return {
      timestampMs,
      hands: [simulatedHand],
      inferenceMs: 0,
      source: 'demo',
      mirroredX: false,
    };
  }

  private resolveMonotonicTimestamp(rawTimestampMs?: number): number {
    const candidate =
      rawTimestampMs !== undefined && Number.isFinite(rawTimestampMs)
        ? Math.max(0, rawTimestampMs)
        : performance.now();

    const monotonic =
      candidate > this.lastTimestampMs ? candidate : this.lastTimestampMs + 0.001;
    this.lastTimestampMs = monotonic;
    return monotonic;
  }
}
