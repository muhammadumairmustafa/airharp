export interface SmoothPoint2D {
  readonly x: number;
  readonly y: number;
}

export interface FingertipSmootherOptions {
  /**
   * Minimum cutoff frequency (Hz) when stationary/moving slowly.
   * Higher values reduce lag at the cost of less jitter attenuation.
   * Default: 5.5
   */
  readonly minCutoffHz?: number;
  /**
   * Speed sensitivity coefficient (Hz per canonical unit/sec).
   * Higher values make fast sweeps track nearly raw positions with minimal lag.
   * Default: 6.0
   */
  readonly beta?: number;
  /**
   * Elapsed gap (ms) above which a slot's history resets instead of blending
   * across stale coordinates. Default: 160
   */
  readonly maxGapMs?: number;
  /** Whether smoothing is active. When false, returns sanitized input directly. Default: true */
  readonly enabled?: boolean;
}

interface SmootherSlotState {
  x: number;
  y: number;
  timestampMs: number;
}

const DEFAULT_MIN_CUTOFF_HZ = 5.5;
const DEFAULT_BETA = 6.0;
const DEFAULT_MAX_GAP_MS = 160;
const TWO_PI = Math.PI * 2;

function sanitizePositive(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return value;
}

function sanitizeNonNegative(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return fallback;
  }
  return value;
}

/**
 * Low-latency, time-aware velocity-adaptive EMA smoother (One-Euro-style cutoff)
 * keyed by fingertip slot. Attenuates micro-jitter at rest while keeping fast
 * pluck sweeps responsive without moving-average lag.
 */
export class FingertipSmoother {
  private readonly minCutoffHz: number;
  private readonly beta: number;
  private readonly maxGapMs: number;
  private readonly enabled: boolean;
  private readonly slots = new Map<string, SmootherSlotState>();

  constructor(options: FingertipSmootherOptions = {}) {
    this.minCutoffHz = sanitizePositive(options.minCutoffHz, DEFAULT_MIN_CUTOFF_HZ);
    this.beta = sanitizeNonNegative(options.beta, DEFAULT_BETA);
    this.maxGapMs = sanitizePositive(options.maxGapMs, DEFAULT_MAX_GAP_MS);
    this.enabled = options.enabled ?? true;
  }

  smooth(key: string, point: SmoothPoint2D, timestampMs: number): SmoothPoint2D {
    const safeX = Number.isFinite(point.x) ? point.x : 0;
    const safeY = Number.isFinite(point.y) ? point.y : 0;

    if (!this.enabled || !Number.isFinite(timestampMs)) {
      this.slots.set(key, { x: safeX, y: safeY, timestampMs });
      return { x: safeX, y: safeY };
    }

    const prev = this.slots.get(key);
    if (!prev) {
      this.slots.set(key, { x: safeX, y: safeY, timestampMs });
      return { x: safeX, y: safeY };
    }

    const dtMs = timestampMs - prev.timestampMs;
    if (dtMs <= 0 || dtMs > this.maxGapMs) {
      this.slots.set(key, { x: safeX, y: safeY, timestampMs });
      return { x: safeX, y: safeY };
    }

    const dtSec = dtMs / 1000;
    const dx = safeX - prev.x;
    const dy = safeY - prev.y;
    const speed = Math.hypot(dx, dy) / dtSec;

    const cutoffHz = this.minCutoffHz + this.beta * speed;
    const tau = 1 / (TWO_PI * cutoffHz);
    const alpha = dtSec / (dtSec + tau);

    const smoothedX = prev.x + alpha * dx;
    const smoothedY = prev.y + alpha * dy;

    this.slots.set(key, {
      x: smoothedX,
      y: smoothedY,
      timestampMs,
    });

    return { x: smoothedX, y: smoothedY };
  }

  reset(key: string): void {
    this.slots.delete(key);
  }

  resetAll(): void {
    this.slots.clear();
  }

  get slotCount(): number {
    return this.slots.size;
  }
}
