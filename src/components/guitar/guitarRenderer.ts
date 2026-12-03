import type { ContainRect } from '@/components/overlays/landmarkRenderer';
import type {
  DrawnGuitarString,
  HandPinchState,
  StretchPreview,
} from '@/guitar/AirGuitarEngine';
import {
  FINGERTIP_INDICES,
  HAND_CONNECTIONS,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

export interface GuitarRenderOptions {
  readonly videoWidth?: number;
  readonly videoHeight?: number;
  readonly showLandmarks: boolean;
  readonly strings: readonly DrawnGuitarString[];
  readonly preview: StretchPreview | null;
  readonly demoDragPreview?: StretchPreview | null;
  readonly pinchStates: readonly HandPinchState[];
  readonly stringHighlights?: ReadonlyMap<string, number>;
  readonly reducedMotion?: boolean;
}

const FINGERTIP_SET = new Set<number>(Object.values(FINGERTIP_INDICES));
const PINCH_TIP_SET = new Set<number>([FINGERTIP_INDICES.thumb, FINGERTIP_INDICES.index]);

/**
 * Computes the rendered media rectangle inside a canvas when `<video>` uses
 * `object-fit: cover` so fullscreen camera video has zero black bars while
 * overlays remain aligned 1:1 with the player's fingers.
 */
export function computeCoverRect(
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

  const scale = Math.max(containerWidth / mediaWidth, containerHeight / mediaHeight);
  const width = mediaWidth * scale;
  const height = mediaHeight * scale;

  return {
    x: (containerWidth - width) * 0.5,
    y: (containerHeight - height) * 0.5,
    width,
    height,
  };
}

function drawEndCapTick(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  nx: number,
  ny: number,
  halfLen: number,
  color: string,
  lineWidth: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(x - nx * halfLen, y - ny * halfLen);
  ctx.lineTo(x + nx * halfLen, y + ny * halfLen);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

export function renderGuitarOverlay(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  frame: TrackingFrame | null,
  options: GuitarRenderOptions,
): void {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  if (canvasWidth <= 0 || canvasHeight <= 0) {
    return;
  }

  const rect = computeCoverRect(
    canvasWidth,
    canvasHeight,
    options.videoWidth ?? 0,
    options.videoHeight ?? 0,
  );
  if (rect.width <= 0 || rect.height <= 0) {
    return;
  }

  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // 1. Draw committed luminous guitar strings directly on top of the camera video
  for (const guitarString of options.strings) {
    const x1 = rect.x + guitarString.x1 * rect.width;
    const y1 = rect.y + guitarString.y1 * rect.height;
    const x2 = rect.x + guitarString.x2 * rect.width;
    const y2 = rect.y + guitarString.y2 * rect.height;

    const highlight = options.stringHighlights?.get(guitarString.id) ?? 0;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;

    const maxAmp = options.reducedMotion ? 2 : 18;
    const wave = highlight > 0 ? Math.sin(nowMs * 0.062) * highlight * maxAmp : 0;
    const ctrlX = (x1 + x2) * 0.5 + nx * wave;
    const ctrlY = (y1 + y2) * 0.5 + ny * wave;

    // Outer luminous glow (pink-magenta/violet pulse when plucked, soft white-gold at rest)
    ctx.save();
    ctx.strokeStyle =
      highlight > 0.03
        ? `rgba(255, 86, 198, ${Math.min(0.42, 0.14 + highlight * 0.35).toFixed(2)})`
        : 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = highlight > 0.03 ? 12 + highlight * 8 : 7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x2, y2);
    ctx.stroke();

    // Inner glow ring
    ctx.strokeStyle =
      highlight > 0.03
        ? `rgba(240, 145, 255, ${Math.min(0.75, 0.32 + highlight * 0.5).toFixed(2)})`
        : 'rgba(220, 238, 255, 0.38)';
    ctx.lineWidth = highlight > 0.03 ? 5 + highlight * 3 : 3.4;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x2, y2);
    ctx.stroke();

    // Bright white-hot string core
    ctx.strokeStyle = highlight > 0.03 ? '#ffffff' : 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = highlight > 0.03 ? 2.2 : 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.quadraticCurveTo(ctrlX, ctrlY, x2, y2);
    ctx.stroke();
    ctx.restore();

    // Subtle tick notches along the string (frets / tension markers)
    const tickCount = Math.max(3, Math.min(9, Math.floor(len / 55)));
    ctx.strokeStyle =
      highlight > 0.03 ? 'rgba(255, 200, 245, 0.75)' : 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    for (let tIdx = 1; tIdx < tickCount; tIdx += 1) {
      const t = tIdx / tickCount;
      const omt = 1 - t;
      const sx = omt * omt * x1 + 2 * omt * t * ctrlX + t * t * x2;
      const sy = omt * omt * y1 + 2 * omt * t * ctrlY + t * t * y2;
      ctx.beginPath();
      ctx.moveTo(sx - nx * 4, sy - ny * 4);
      ctx.lineTo(sx + nx * 4, sy + ny * 4);
      ctx.stroke();
    }

    // Perpendicular T-shaped end caps
    const capColor =
      highlight > 0.03 ? 'rgba(255, 165, 235, 0.95)' : 'rgba(255, 255, 255, 0.78)';
    drawEndCapTick(ctx, x1, y1, nx, ny, 9, capColor, 1.8);
    drawEndCapTick(ctx, x2, y2, nx, ny, 9, capColor, 1.8);

    // Shimmering sparks drifting off vibrating string when plucked
    if (highlight > 0.08 && !options.reducedMotion) {
      const sparkCount = 10;
      for (let s = 0; s < sparkCount; s += 1) {
        const phase = (s * 0.618 + nowMs * 0.0021) % 1;
        const omt = 1 - phase;
        const bx = omt * omt * x1 + 2 * omt * phase * ctrlX + phase * phase * x2;
        const by = omt * omt * y1 + 2 * omt * phase * ctrlY + phase * phase * y2;
        const jitter = Math.sin(nowMs * 0.015 + s * 2.4) * (14 + (1 - highlight) * 24);
        const sx = bx + nx * jitter;
        const sy = by + ny * jitter - (1 - highlight) * 14;
        ctx.beginPath();
        ctx.arc(sx, sy, 1.6 + (s % 2) * 0.7, 0, Math.PI * 2);
        ctx.fillStyle =
          s % 2 === 0
            ? `rgba(255, 220, 245, ${(highlight * 0.85).toFixed(2)})`
            : `rgba(180, 235, 255, ${(highlight * 0.75).toFixed(2)})`;
        ctx.fill();
      }
    }

    // Compact note tag tucked near the right anchor peg so the string stays unobstructed
    const labelX = x2 + 12;
    const labelY = y2;
    const label = guitarString.note;
    ctx.font = '600 10px "JetBrains Mono", monospace';
    const textWidth = Math.max(22, ctx.measureText(label).width + 10);

    ctx.fillStyle =
      highlight > 0.05 ? 'rgba(48, 12, 38, 0.85)' : 'rgba(12, 14, 18, 0.68)';
    ctx.strokeStyle =
      highlight > 0.05 ? 'rgba(255, 118, 214, 0.85)' : 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(labelX, labelY - 9, textWidth, 18, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = highlight > 0.05 ? '#ffb5eb' : '#eef2f7';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, labelX + textWidth * 0.5, labelY);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // 2. Draw live stretch preview (two-hand pinch stretch or Demo drag stretch)
  const activePreview = options.preview ?? options.demoDragPreview ?? null;
  if (activePreview) {
    const x1 = rect.x + activePreview.x1 * rect.width;
    const y1 = rect.y + activePreview.y1 * rect.height;
    const x2 = rect.x + activePreview.x2 * rect.width;
    const y2 = rect.y + activePreview.y2 * rect.height;

    ctx.save();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = activePreview.readyToCommit
      ? 'rgba(255, 255, 255, 0.92)'
      : 'rgba(234, 176, 77, 0.72)';
    ctx.lineWidth = activePreview.readyToCommit ? 2.4 : 1.75;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.restore();

    for (const [px, py] of [
      [x1, y1],
      [x2, y2],
    ] as const) {
      ctx.beginPath();
      ctx.arc(px, py, 8, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    const midX = (x1 + x2) * 0.5;
    const midY = (y1 + y2) * 0.5 - 20;
    const label = activePreview.readyToCommit
      ? `RELEASE TO SET · ${activePreview.note} (${String(Math.round(activePreview.frequencyHz))} Hz)`
      : 'STRETCH HANDS APART TO SET STRING';
    ctx.font = '600 11px "JetBrains Mono", monospace';
    const w = ctx.measureText(label).width + 16;
    ctx.fillStyle = 'rgba(12, 14, 18, 0.84)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(midX - w * 0.5, midY - 10, w, 20, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, midY);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // 3. Draw hand landmarks directly over video (crisp green skeleton + red joint dots + white rings)
  if (!frame || frame.hands.length === 0) {
    return;
  }

  const needsMirrorX = frame.source === 'camera' && !frame.mirroredX;
  const projectX = (x: number) => rect.x + (needsMirrorX ? 1 - x : x) * rect.width;
  const projectY = (y: number) => rect.y + y * rect.height;

  if (frame.source === 'demo') {
    const tip = frame.hands[0]?.fingertips[0];
    if (tip) {
      const px = projectX(tip.landmark.x);
      const py = projectY(tip.landmark.y);
      ctx.beginPath();
      ctx.arc(px, py, 9, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.75;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(px, py, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = '#ff2e3b';
      ctx.fill();
    }
    return;
  }

  if (options.showLandmarks) {
    for (const hand of frame.hands) {
      if (hand.landmarks.length === 0) {
        continue;
      }

      // Green hand connections
      ctx.strokeStyle = 'rgba(34, 232, 88, 0.9)';
      ctx.lineWidth = 2.2;
      for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const a = hand.landmarks[startIdx];
        const b = hand.landmarks[endIdx];
        if (!a || !b) {
          continue;
        }
        ctx.beginPath();
        ctx.moveTo(projectX(a.x), projectY(a.y));
        ctx.lineTo(projectX(b.x), projectY(b.y));
        ctx.stroke();
      }

      // Red joint dots + crisp white halo on active index/pinch tips
      for (let i = 0; i < hand.landmarks.length; i += 1) {
        const lm = hand.landmarks[i];
        if (!lm) {
          continue;
        }
        const px = projectX(lm.x);
        const py = projectY(lm.y);
        const isTip = FINGERTIP_SET.has(i);
        const isPinchOrIndex = PINCH_TIP_SET.has(i);

        if (isPinchOrIndex) {
          ctx.beginPath();
          ctx.arc(px, py, 7, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(px, py, isTip ? 4.2 : 3.2, 0, Math.PI * 2);
        ctx.fillStyle = '#ff2e3b';
        ctx.fill();
      }
    }
  }

  for (const pinch of options.pinchStates) {
    if (pinch.confirmedPinch) {
      const px = rect.x + pinch.pinchPoint.x * rect.width;
      const py = rect.y + pinch.pinchPoint.y * rect.height;
      ctx.beginPath();
      ctx.arc(px, py, 10, 0, Math.PI * 2);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
}
