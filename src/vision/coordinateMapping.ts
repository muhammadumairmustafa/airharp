import {
  clampNormalizedCoordinate,
  type NormalizedLandmark3D,
} from '@/vision/landmarkTypes';

/**
 * AIRHARP Canonical Coordinate System & Mirroring Contract
 * ========================================================
 *
 * 1. Canonical Normalized Stage Space (`CanonicalPoint3D`):
 *    - `x` in `[0, 1]`: horizontal stage coordinate from left (`0`) to right (`1`)
 *      in the **mirrored player perspective** (moving your physical right hand
 *      to your right increases `x` toward `1`, matching the strings left-to-right).
 *    - `y` in `[0, 1]`: vertical stage coordinate from top (`0`) to bottom (`1`).
 *    - `z`: depth relative to the wrist / interaction plane (MediaPipe convention:
 *      negative `z` values are closer to the camera).
 *
 * 2. Mirroring Alignment (Camera vs. Preview vs. Demo):
 *    - `HandLandmarkerService` mirrors `x` via `1 - rawX` when `mirrorX: true`
 *      (the default), which matches CSS `transform: scaleX(-1)` on the `<video>`
 *      preview element in `CameraPreview`.
 *    - `DemoTracker` emits normalized pointer coordinates in `[0, 1] x [0, 1]`
 *      left-to-right and top-to-bottom (`mirroredX: false` because screen pointer
 *      coordinates are already in player-facing left-to-right perspective).
 *    - Therefore, both `HandLandmarkerService` (`mirrorX: true`) and `DemoTracker`
 *      produce coordinates already aligned to the canonical `x` left-to-right,
 *      `y` top-to-bottom frame. If an upstream landmark comes from a non-mirrored
 *      camera source (`mirroredX: false`), pass `{ mirrorX: true }` to
 *      `landmarkToCanonical`.
 *
 * 3. Calibration Transform (`CalibrationTransform`):
 *    - Scales around the stage center `(0.5, 0.5)` and shifts by `(offsetX, offsetY)`:
 *        `calibratedX = (x - 0.5) * scaleX + 0.5 + offsetX`
 *        `calibratedY = (y - 0.5) * scaleY + 0.5 + offsetY`
 *    - Identity default `{ offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 }`
 *      preserves canonical coordinates exactly.
 *
 * 4. 3D Instrument Plane Space (`InstrumentPlanePoint`):
 *    - `x` in `[-1, 1]`: left (`-1`) to right (`+1`), `xPlane = x * 2 - 1`.
 *    - `y` in `[-1, 1]`: Y-up for Three.js / WebGL (`+1` at top, `-1` at bottom),
 *      `yPlane = 1 - y * 2`.
 *    - `z`: finite depth preserved from canonical space.
 */

export interface CanonicalPoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface InstrumentPlanePoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CalibrationTransform {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface LandmarkToCanonicalOptions {
  /**
   * Optional calibration transform applied around `(0.5, 0.5)`.
   * Defaults to `IDENTITY_CALIBRATION`.
   */
  readonly calibration?: Partial<CalibrationTransform>;
  /**
   * Set to `true` only if the input landmark `x` has NOT yet been mirrored
   * into player-facing left-to-right space (e.g. a camera frame with `mirroredX: false`).
   * Default: `false` (expects coordinates already from `HandLandmarkerService`
   * with `mirrorX: true` or from `DemoTracker`).
   */
  readonly mirrorX?: boolean;
  /**
   * Clamp resulting canonical `x` and `y` to `[0, 1]`. Default: `true`.
   */
  readonly clamp?: boolean;
}

export const IDENTITY_CALIBRATION: CalibrationTransform = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
};

function sanitizeOffset(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function sanitizeScale(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function sanitizeCoord(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Validates and fills missing fields in a partial `CalibrationTransform`.
 * Non-finite offsets fall back to `0`; non-finite or non-positive scales fall back to `1`.
 */
export function normalizeCalibrationTransform(
  calibration?: Partial<CalibrationTransform>,
): CalibrationTransform {
  if (!calibration) {
    return IDENTITY_CALIBRATION;
  }

  return {
    offsetX: sanitizeOffset(calibration.offsetX, IDENTITY_CALIBRATION.offsetX),
    offsetY: sanitizeOffset(calibration.offsetY, IDENTITY_CALIBRATION.offsetY),
    scaleX: sanitizeScale(calibration.scaleX, IDENTITY_CALIBRATION.scaleX),
    scaleY: sanitizeScale(calibration.scaleY, IDENTITY_CALIBRATION.scaleY),
  };
}

/**
 * Converts a normalized landmark (from `HandLandmarkerService` or `DemoTracker`)
 * into AIRHARP's canonical stage coordinate space (`[0, 1] x [0, 1]`, left-to-right,
 * top-to-bottom), optionally applying horizontal mirroring and calibration.
 */
export function landmarkToCanonical(
  landmark: Pick<NormalizedLandmark3D, 'x' | 'y' | 'z'>,
  options: LandmarkToCanonicalOptions = {},
): CanonicalPoint3D {
  const shouldMirrorX = options.mirrorX ?? false;
  const shouldClamp = options.clamp ?? true;
  const calibration = normalizeCalibrationTransform(options.calibration);

  const rawX = sanitizeCoord(landmark.x);
  const rawY = sanitizeCoord(landmark.y);
  const rawZ = sanitizeCoord(landmark.z);

  const orientedX = shouldMirrorX ? 1 - rawX : rawX;
  const calibratedX = (orientedX - 0.5) * calibration.scaleX + 0.5 + calibration.offsetX;
  const calibratedY = (rawY - 0.5) * calibration.scaleY + 0.5 + calibration.offsetY;

  return {
    x: shouldClamp ? clampNormalizedCoordinate(calibratedX) : calibratedX,
    y: shouldClamp ? clampNormalizedCoordinate(calibratedY) : calibratedY,
    z: rawZ,
  };
}

/**
 * Maps a canonical `[0, 1] x [0, 1]` point (top-left origin, Y-down) into
 * the normalized 3D instrument plane `[-1, 1] x [-1, 1]` (center origin, Y-up).
 */
export function canonicalToInstrumentPlane(
  point: Pick<CanonicalPoint3D, 'x' | 'y' | 'z'>,
): InstrumentPlanePoint {
  const clampedX = clampNormalizedCoordinate(point.x);
  const clampedY = clampNormalizedCoordinate(point.y);

  return {
    x: clampedX * 2 - 1,
    y: 1 - clampedY * 2,
    z: sanitizeCoord(point.z),
  };
}

/**
 * Inverse mapping from `[-1, 1] x [-1, 1]` (Y-up 3D instrument plane) back to
 * canonical `[0, 1] x [0, 1]` (Y-down stage coordinates).
 */
export function instrumentPlaneToCanonical(
  planePoint: Pick<InstrumentPlanePoint, 'x' | 'y' | 'z'>,
): CanonicalPoint3D {
  const safeX = sanitizeCoord(planePoint.x);
  const safeY = sanitizeCoord(planePoint.y);

  return {
    x: clampNormalizedCoordinate((safeX + 1) * 0.5),
    y: clampNormalizedCoordinate((1 - safeY) * 0.5),
    z: sanitizeCoord(planePoint.z),
  };
}
