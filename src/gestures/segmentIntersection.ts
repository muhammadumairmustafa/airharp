export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export type CrossingDirection = 'left-to-right' | 'right-to-left';

export interface VerticalStringCrossingResult {
  readonly crossed: boolean;
  readonly direction: CrossingDirection | null;
  readonly intersection: Point2D | null;
  /** Normalized parameter along [prev, curr] in [0, 1], or null if not crossed. */
  readonly t: number | null;
}

export interface SegmentIntersectionResult {
  readonly intersects: boolean;
  readonly collinear: boolean;
  readonly point: Point2D | null;
  /** Normalized parameter along [p1, p2] in [0, 1], or null if no crossing intersection. */
  readonly t: number | null;
  /** Normalized parameter along [q1, q2] in [0, 1], or null if no crossing intersection. */
  readonly u: number | null;
}

const GEOMETRY_EPSILON = 1e-9;

function isFinitePoint(point: Point2D): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y);
}

function clampUnitInterval(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

function cross2D(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/**
 * Tests whether two 2D closed line segments [p1, p2] and [q1, q2] intersect at a
 * unique crossing point (including exact endpoint hits). Parallel and collinear
 * segments are reported with `intersects: false` so sliding along a string line
 * is never treated as a crossing.
 */
export function testSegmentIntersection(
  p1: Point2D,
  p2: Point2D,
  q1: Point2D,
  q2: Point2D,
): SegmentIntersectionResult {
  if (
    !isFinitePoint(p1) ||
    !isFinitePoint(p2) ||
    !isFinitePoint(q1) ||
    !isFinitePoint(q2)
  ) {
    return { intersects: false, collinear: false, point: null, t: null, u: null };
  }

  const rx = p2.x - p1.x;
  const ry = p2.y - p1.y;
  const sx = q2.x - q1.x;
  const sy = q2.y - q1.y;

  const denom = cross2D(rx, ry, sx, sy);
  const qpx = q1.x - p1.x;
  const qpy = q1.y - p1.y;
  const qmpCrossR = cross2D(qpx, qpy, rx, ry);

  if (Math.abs(denom) <= GEOMETRY_EPSILON) {
    return {
      intersects: false,
      collinear: Math.abs(qmpCrossR) <= GEOMETRY_EPSILON,
      point: null,
      t: null,
      u: null,
    };
  }

  const qmpCrossS = cross2D(qpx, qpy, sx, sy);
  const t = qmpCrossS / denom;
  const u = qmpCrossR / denom;

  if (
    t < -GEOMETRY_EPSILON ||
    t > 1 + GEOMETRY_EPSILON ||
    u < -GEOMETRY_EPSILON ||
    u > 1 + GEOMETRY_EPSILON
  ) {
    return { intersects: false, collinear: false, point: null, t: null, u: null };
  }

  const clampedT = clampUnitInterval(t);
  const clampedU = clampUnitInterval(u);

  return {
    intersects: true,
    collinear: false,
    point: {
      x: p1.x + clampedT * rx,
      y: p1.y + clampedT * ry,
    },
    t: clampedT,
    u: clampedU,
  };
}

/**
 * Signed-distance crossing test between movement segment [prev, curr] and a
 * vertical string located at `xString` spanning `[yTop, yBottom]`.
 *
 * Rejects parallel movement (including vertical motion along `xString`) and
 * non-crossing proximity. Handles exact endpoint hits on `xString` and `[yTop, yBottom]`.
 */
export function testVerticalStringCrossing(
  prev: Point2D,
  curr: Point2D,
  xString: number,
  yTop: number,
  yBottom: number,
): VerticalStringCrossingResult {
  if (
    !isFinitePoint(prev) ||
    !isFinitePoint(curr) ||
    !Number.isFinite(xString) ||
    !Number.isFinite(yTop) ||
    !Number.isFinite(yBottom)
  ) {
    return { crossed: false, direction: null, intersection: null, t: null };
  }

  const dx = curr.x - prev.x;
  if (Math.abs(dx) <= GEOMETRY_EPSILON) {
    // Zero horizontal displacement or vertical movement parallel to the string.
    return { crossed: false, direction: null, intersection: null, t: null };
  }

  const d0 = prev.x - xString;
  const d1 = curr.x - xString;

  // Both endpoints lie strictly on the same side of the vertical line.
  if (
    (d0 < -GEOMETRY_EPSILON && d1 < -GEOMETRY_EPSILON) ||
    (d0 > GEOMETRY_EPSILON && d1 > GEOMETRY_EPSILON)
  ) {
    return { crossed: false, direction: null, intersection: null, t: null };
  }

  const t = clampUnitInterval(-d0 / dx);
  const yAtCross = prev.y + t * (curr.y - prev.y);

  const minY = Math.min(yTop, yBottom);
  const maxY = Math.max(yTop, yBottom);

  if (yAtCross < minY - GEOMETRY_EPSILON || yAtCross > maxY + GEOMETRY_EPSILON) {
    return { crossed: false, direction: null, intersection: null, t: null };
  }

  const clampedY = Math.min(maxY, Math.max(minY, yAtCross));
  const direction: CrossingDirection = dx > 0 ? 'left-to-right' : 'right-to-left';

  return {
    crossed: true,
    direction,
    intersection: {
      x: xString,
      y: clampedY,
    },
    t,
  };
}
