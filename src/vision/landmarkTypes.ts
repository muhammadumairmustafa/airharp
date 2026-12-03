import type { FingerId, Handedness } from '@/instrument/PluckEvent';

/**
 * Canonical coordinate system for AIRHARP vision tracking:
 * - x in [0, 1]: horizontal position across the stage from left (0) to right (1).
 *   When mirrorX is enabled (default for front-facing webcams), raw camera x is
 *   mapped to (1 - x) so moving a hand right in physical space moves right on stage.
 * - y in [0, 1]: vertical position from top (0) to bottom (1).
 * - z: depth relative to the wrist landmark; negative values indicate closer to camera.
 */
export const HAND_LANDMARK_COUNT = 21;

export type HandFingerId = Exclude<FingerId, 'pointer'>;

export const FINGERTIP_INDICES = {
  thumb: 4,
  index: 8,
  middle: 12,
  ring: 16,
  pinky: 20,
} as const satisfies Record<HandFingerId, number>;

export const FINGERTIP_ORDER: readonly HandFingerId[] = [
  'thumb',
  'index',
  'middle',
  'ring',
  'pinky',
] as const;

export type LandmarkConnection = readonly [number, number];

/**
 * Standard 21-landmark MediaPipe hand skeleton bone pairs for debug rendering.
 */
export const HAND_CONNECTIONS: readonly LandmarkConnection[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [0, 17],
  [17, 18],
  [18, 19],
  [19, 20],
] as const;

export interface NormalizedLandmark3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly visibility?: number;
}

export interface TrackedFingertip {
  readonly fingerId: FingerId;
  /** MediaPipe landmark index (0..20) for camera hands, or null for simulated demo pointer. */
  readonly landmarkIndex: number | null;
  readonly landmark: NormalizedLandmark3D;
}

export type TrackingSource = 'camera' | 'demo';

export interface TrackedHand {
  readonly id: string;
  readonly handedness: Handedness;
  readonly confidence: number;
  /**
   * 21 normalized landmarks when sourced from camera tracking.
   * Empty in demo mode so simulated pointer positions are never mistaken for real landmarks.
   */
  readonly landmarks: readonly NormalizedLandmark3D[];
  readonly fingertips: readonly TrackedFingertip[];
}

export interface TrackingFrame {
  readonly timestampMs: number;
  readonly hands: readonly TrackedHand[];
  readonly inferenceMs: number;
  readonly source: TrackingSource;
  readonly mirroredX: boolean;
}

export function clampNormalizedCoordinate(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

export function extractFingertips(
  landmarks: readonly NormalizedLandmark3D[],
): readonly TrackedFingertip[] {
  const fingertips: TrackedFingertip[] = [];

  for (const fingerId of FINGERTIP_ORDER) {
    const landmarkIndex = FINGERTIP_INDICES[fingerId];
    const landmark = landmarks[landmarkIndex];
    if (landmark) {
      fingertips.push({
        fingerId,
        landmarkIndex,
        landmark,
      });
    }
  }

  return fingertips;
}
