import type { VirtualString } from '@/instrument/StringLayout';
import {
  HAND_CONNECTIONS,
  type NormalizedLandmark3D,
  type TrackedHand,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

export interface ContainRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface RenderTrackingOptions {
  readonly showLandmarks: boolean;
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  readonly strings?: readonly VirtualString[];
  readonly stringHighlights?: ReadonlyMap<string, number>;
}

/**
 * Computes the rendered media rectangle inside a canvas when the underlying
 * video element uses `object-fit: contain`. Falls back to the full canvas
 * when intrinsic video dimensions are unavailable (e.g. before metadata or in tests).
 */
export function computeContainRect(
  containerWidth: number,
  containerHeight: number,
  mediaWidth: number,
  mediaHeight: number,
): ContainRect {
  if (
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    mediaWidth <= 0 ||
    mediaHeight <= 0
  ) {
    return {
      x: 0,
      y: 0,
      width: Math.max(0, containerWidth),
      height: Math.max(0, containerHeight),
    };
  }

  const containerRatio = containerWidth / containerHeight;
  const mediaRatio = mediaWidth / mediaHeight;

  if (mediaRatio > containerRatio) {
    const width = containerWidth;
    const height = width / mediaRatio;
    return {
      x: 0,
      y: (containerHeight - height) / 2,
      width,
      height,
    };
  }

  const height = containerHeight;
  const width = height * mediaRatio;
  return {
    x: (containerWidth - width) / 2,
    y: 0,
    width,
    height,
  };
}

function projectPoint(
  landmark: NormalizedLandmark3D,
  rect: ContainRect,
): { readonly px: number; readonly py: number } {
  return {
    px: rect.x + landmark.x * rect.width,
    py: rect.y + landmark.y * rect.height,
  };
}

function drawCameraHand(
  ctx: CanvasRenderingContext2D,
  hand: TrackedHand,
  handIndex: number,
  rect: ContainRect,
): void {
  const isSecondary = handIndex > 0;
  const strokeColor = isSecondary
    ? 'rgba(140, 125, 255, 0.78)'
    : 'rgba(54, 217, 245, 0.78)';
  const tipFill = isSecondary ? '#8c7dff' : '#36d9f5';
  const tipRing = isSecondary ? 'rgba(140, 125, 255, 0.35)' : 'rgba(54, 217, 245, 0.35)';

  // Draw 21-point hand skeleton connections
  ctx.lineWidth = 1.75;
  ctx.strokeStyle = strokeColor;
  ctx.beginPath();
  for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
    const start = hand.landmarks[startIdx];
    const end = hand.landmarks[endIdx];
    if (!start || !end) {
      continue;
    }
    const a = projectPoint(start, rect);
    const b = projectPoint(end, rect);
    ctx.moveTo(a.px, a.py);
    ctx.lineTo(b.px, b.py);
  }
  ctx.stroke();

  // Draw all 21 landmark joints
  ctx.fillStyle = 'rgba(238, 242, 247, 0.85)';
  for (const landmark of hand.landmarks) {
    const { px, py } = projectPoint(landmark, rect);
    ctx.beginPath();
    ctx.arc(px, py, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Highlight the 5 fingertips
  for (const tip of hand.fingertips) {
    const { px, py } = projectPoint(tip.landmark, rect);
    ctx.fillStyle = tipRing;
    ctx.beginPath();
    ctx.arc(px, py, 9, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = tipFill;
    ctx.beginPath();
    ctx.arc(px, py, 4.25, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle handedness & confidence label near wrist (landmark 0)
  const wrist = hand.landmarks[0];
  if (wrist) {
    const { px, py } = projectPoint(wrist, rect);
    const label = `${hand.handedness.toUpperCase()} ${String(Math.round(hand.confidence * 100))}%`;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(12, 14, 18, 0.78)';
    const textWidth = ctx.measureText(label).width;
    const boxX = Math.max(
      rect.x + 6,
      Math.min(rect.x + rect.width - textWidth - 14, px - textWidth / 2),
    );
    const boxY = Math.max(rect.y + 18, Math.min(rect.y + rect.height - 8, py + 22));
    ctx.fillRect(boxX - 4, boxY - 11, textWidth + 8, 15);
    ctx.fillStyle = tipFill;
    ctx.fillText(label, boxX, boxY);
  }
}

function drawDemoPointer(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: TrackingFrame,
): void {
  const demoHand = frame.hands[0];
  const pointerTip = demoHand?.fingertips[0];
  if (!pointerTip) {
    return;
  }

  const px = pointerTip.landmark.x * width;
  const py = pointerTip.landmark.y * height;

  // Crosshair reticle
  ctx.save();
  ctx.strokeStyle = 'rgba(234, 176, 77, 0.45)';
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(Math.max(0, px - 28), py);
  ctx.lineTo(Math.min(width, px + 28), py);
  ctx.moveTo(px, Math.max(0, py - 28));
  ctx.lineTo(px, Math.min(height, py + 28));
  ctx.stroke();
  ctx.restore();

  // Outer halo & fingertip core
  ctx.fillStyle = 'rgba(234, 176, 77, 0.22)';
  ctx.beginPath();
  ctx.arc(px, py, 16, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#eab04d';
  ctx.lineWidth = 1.75;
  ctx.beginPath();
  ctx.arc(px, py, 10, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#eab04d';
  ctx.beginPath();
  ctx.arc(px, py, 4, 0, Math.PI * 2);
  ctx.fill();

  const label = `SIMULATED (${pointerTip.landmark.x.toFixed(2)}, ${pointerTip.landmark.y.toFixed(2)})`;
  ctx.font = '600 11px "JetBrains Mono", monospace';
  const textWidth = ctx.measureText(label).width;
  const labelX =
    px + 18 + textWidth + 8 <= width ? px + 18 : Math.max(8, px - textWidth - 22);
  const labelY = py - 10 >= 16 ? py - 10 : Math.min(height - 8, py + 18);
  ctx.fillStyle = 'rgba(12, 14, 18, 0.85)';
  ctx.fillRect(labelX - 4, labelY - 11, textWidth + 8, 15);
  ctx.fillStyle = '#eab04d';
  ctx.fillText(label, labelX, labelY);
}

function drawStringPlane(
  ctx: CanvasRenderingContext2D,
  rect: ContainRect,
  strings: readonly VirtualString[] | undefined,
  stringHighlights: ReadonlyMap<string, number> | undefined,
): void {
  if (!strings || strings.length === 0 || rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const first = strings[0];
  const last = strings[strings.length - 1];
  if (!first || !last) {
    return;
  }

  ctx.save();

  // Subtle horizontal guide rails marking the active vertical crossing span
  const railLeft = rect.x + first.x * rect.width;
  const railRight = rect.x + last.x * rect.width;
  const railTop = rect.y + first.yTop * rect.height;
  const railBottom = rect.y + first.yBottom * rect.height;

  ctx.strokeStyle = 'rgba(232, 238, 247, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(railLeft, railTop);
  ctx.lineTo(railRight, railTop);
  ctx.moveTo(railLeft, railBottom);
  ctx.lineTo(railRight, railBottom);
  ctx.stroke();

  const spacingPx =
    strings.length > 1
      ? ((last.x - first.x) * rect.width) / (strings.length - 1)
      : rect.width;
  const staggerLabels = spacingPx < 56;

  ctx.font = '600 10px "JetBrains Mono", monospace';

  for (const virtualString of strings) {
    const px = rect.x + virtualString.x * rect.width;
    const pyTop = rect.y + virtualString.yTop * rect.height;
    const pyBottom = rect.y + virtualString.yBottom * rect.height;

    const rawIntensity = stringHighlights?.get(virtualString.stringId) ?? 0;
    const intensity = Number.isFinite(rawIntensity)
      ? Math.min(1, Math.max(0, rawIntensity))
      : 0;

    if (intensity > 0) {
      ctx.strokeStyle = `rgba(54, 217, 245, ${(0.34 * intensity).toFixed(3)})`;
      ctx.lineWidth = 2 + 6 * intensity;
      ctx.beginPath();
      ctx.moveTo(px, pyTop);
      ctx.lineTo(px, pyBottom);
      ctx.stroke();

      ctx.strokeStyle = `rgba(232, 248, 255, ${(0.6 + 0.4 * intensity).toFixed(3)})`;
      ctx.lineWidth = 1.5 + 1.75 * intensity;
      ctx.beginPath();
      ctx.moveTo(px, pyTop);
      ctx.lineTo(px, pyBottom);
      ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(54, 217, 245, 0.34)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(px, pyTop);
      ctx.lineTo(px, pyBottom);
      ctx.stroke();
    }

    const label = `S${String(virtualString.index + 1).padStart(2, '0')} ${virtualString.note}`;
    const textWidth = ctx.measureText(label).width;
    const rowOffset = staggerLabels && virtualString.index % 2 === 1 ? 26 : 14;
    const labelY = Math.min(rect.y + rect.height - 5, pyBottom + rowOffset);
    const labelX = Math.max(
      rect.x + 4,
      Math.min(rect.x + rect.width - textWidth - 4, px - textWidth / 2),
    );

    ctx.fillStyle = intensity > 0 ? 'rgba(12, 20, 28, 0.92)' : 'rgba(12, 14, 18, 0.78)';
    ctx.fillRect(labelX - 3, labelY - 9, textWidth + 6, 13);
    ctx.fillStyle = intensity > 0 ? '#7ae9ff' : 'rgba(157, 168, 184, 0.88)';
    ctx.fillText(label, labelX, labelY);
  }

  ctx.restore();
}

/**
 * Clears and renders the canonical debug string plane alongside either camera
 * 21-landmark hand overlays or the clearly labelled simulated demo pointer.
 */
export function renderTrackingFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frame: TrackingFrame | null,
  options: RenderTrackingOptions,
): void {
  ctx.clearRect(0, 0, width, height);

  if (width <= 0 || height <= 0) {
    return;
  }

  const isDemo = frame?.source === 'demo';
  const rect = isDemo
    ? { x: 0, y: 0, width, height }
    : computeContainRect(
        width,
        height,
        options.videoWidth ?? 0,
        options.videoHeight ?? 0,
      );

  drawStringPlane(ctx, rect, options.strings, options.stringHighlights);

  if (!frame) {
    return;
  }

  if (isDemo) {
    drawDemoPointer(ctx, width, height, frame);
    return;
  }

  if (!options.showLandmarks) {
    return;
  }

  for (let i = 0; i < frame.hands.length; i += 1) {
    const hand = frame.hands[i];
    if (hand) {
      drawCameraHand(ctx, hand, i, rect);
    }
  }
}
