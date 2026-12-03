import { describe, expect, it } from 'vitest';
import {
  AirGuitarEngine,
  mapVerticalPositionToGuitarNote,
} from '@/guitar/AirGuitarEngine';
import { PluckEventBus, type PluckEvent } from '@/instrument/PluckEvent';
import {
  HAND_LANDMARK_COUNT,
  extractFingertips,
  type NormalizedLandmark3D,
  type TrackedHand,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

function buildHandLandmarks(opts: {
  centerX: number;
  centerY: number;
  pinching: boolean;
  thumbOffset?: { x: number; y: number };
  indexOffset?: { x: number; y: number };
}): NormalizedLandmark3D[] {
  const landmarks: NormalizedLandmark3D[] = Array.from(
    { length: HAND_LANDMARK_COUNT },
    () => ({
      x: opts.centerX,
      y: opts.centerY,
      z: 0,
    }),
  );

  // Wrist (0) and Middle MCP (9) establish hand scale = 0.20
  landmarks[0] = { x: opts.centerX, y: opts.centerY + 0.14, z: 0 };
  landmarks[9] = { x: opts.centerX, y: opts.centerY - 0.06, z: 0 };

  if (opts.pinching) {
    // Tight thumb-index contact: distance = 0.01 <= 0.055 and ratio = 0.05 <= 0.28
    landmarks[4] = { x: opts.centerX - 0.005, y: opts.centerY, z: 0 };
    landmarks[8] = { x: opts.centerX + 0.005, y: opts.centerY, z: 0 };
  } else {
    const thumb = opts.thumbOffset ?? { x: -0.07, y: 0.06 };
    const idx = opts.indexOffset ?? { x: 0, y: 0 };
    landmarks[4] = {
      x: opts.centerX + thumb.x,
      y: opts.centerY + thumb.y,
      z: 0,
    };
    landmarks[8] = {
      x: opts.centerX + idx.x,
      y: opts.centerY + idx.y,
      z: 0,
    };
  }

  // Park middle/ring/pinky tips out of the way
  landmarks[12] = { x: opts.centerX + 0.04, y: opts.centerY - 0.12, z: 0 };
  landmarks[16] = { x: opts.centerX + 0.06, y: opts.centerY - 0.1, z: 0 };
  landmarks[20] = { x: opts.centerX + 0.08, y: opts.centerY - 0.08, z: 0 };

  return landmarks;
}

function makeCameraHand(
  handedness: 'left' | 'right',
  landmarks: NormalizedLandmark3D[],
): TrackedHand {
  return {
    id: `${handedness}-0`,
    handedness,
    confidence: 0.95,
    landmarks,
    fingertips: extractFingertips(landmarks),
  };
}

function makeFrame(timestampMs: number, hands: TrackedHand[]): TrackingFrame {
  return {
    timestampMs,
    hands,
    inferenceMs: 8,
    source: 'camera',
    mirroredX: true,
  };
}

describe('AirGuitarEngine', () => {
  it('maps lower vertical positions to lower guitar notes and higher positions to higher notes', () => {
    const lowPitch = mapVerticalPositionToGuitarNote(0.84, 'E', 'pentatonic');
    const midPitch = mapVerticalPositionToGuitarNote(0.5, 'E', 'pentatonic');
    const highPitch = mapVerticalPositionToGuitarNote(0.16, 'E', 'pentatonic');

    expect(lowPitch.midi).toBeLessThan(midPitch.midi);
    expect(midPitch.midi).toBeLessThan(highPitch.midi);
    expect(lowPitch.frequencyHz).toBeLessThan(highPitch.frequencyHz);
  });

  it('requires confirmed pinch on both hands and never creates lines when fingers are apart or hands drop', () => {
    const engine = new AirGuitarEngine({ rootNote: 'E', scale: 'pentatonic' });

    // Fingers apart (~0.072 apart, ratio ~0.36) should NOT trigger pinch or preview
    const leftApart = makeCameraHand(
      'left',
      buildHandLandmarks({
        centerX: 0.28,
        centerY: 0.65,
        pinching: false,
        thumbOffset: { x: -0.04, y: 0.06 },
        indexOffset: { x: 0.01, y: 0 },
      }),
    );
    const rightApart = makeCameraHand(
      'right',
      buildHandLandmarks({
        centerX: 0.72,
        centerY: 0.65,
        pinching: false,
        thumbOffset: { x: -0.04, y: 0.06 },
        indexOffset: { x: 0.01, y: 0 },
      }),
    );
    const f1 = engine.processFrame(makeFrame(100, [leftApart, rightApart]));
    const f2 = engine.processFrame(makeFrame(133, [leftApart, rightApart]));
    expect(f1.preview).toBeNull();
    expect(f2.preview).toBeNull();

    // Only 1 frame of pinch followed by hands disappearing -> must NOT create a stray string
    const leftPinch = makeCameraHand(
      'left',
      buildHandLandmarks({ centerX: 0.28, centerY: 0.65, pinching: true }),
    );
    const rightPinch = makeCameraHand(
      'right',
      buildHandLandmarks({ centerX: 0.72, centerY: 0.65, pinching: true }),
    );
    engine.processFrame(makeFrame(200, [leftPinch, rightPinch]));
    const dropped = engine.processFrame(makeFrame(233, []));
    expect(dropped.createdString).toBeNull();
    expect(engine.getStrings()).toHaveLength(0);
  });

  it('creates a persistent string via confirmed two-hand pinch-stretch and plays it when touched/crossed', () => {
    const engine = new AirGuitarEngine({ rootNote: 'E', scale: 'pentatonic' });
    const bus = new PluckEventBus();
    const events: PluckEvent[] = [];
    bus.subscribe((event) => {
      events.push(event);
    });

    const leftPinch = makeCameraHand(
      'left',
      buildHandLandmarks({ centerX: 0.28, centerY: 0.65, pinching: true }),
    );
    const rightPinch = makeCameraHand(
      'right',
      buildHandLandmarks({ centerX: 0.72, centerY: 0.65, pinching: true }),
    );

    // Hold pinch for 2+ frames to confirm stretch
    engine.processFrame(makeFrame(100, [leftPinch, rightPinch]), bus);
    const stretching = engine.processFrame(makeFrame(133, [leftPinch, rightPinch]), bus);
    expect(stretching.preview).not.toBeNull();
    expect(stretching.preview?.readyToCommit).toBe(true);
    expect(stretching.strings).toHaveLength(0);

    // Release pinch -> string locks in and stays there
    const leftOpen = makeCameraHand(
      'left',
      buildHandLandmarks({ centerX: 0.28, centerY: 0.65, pinching: false }),
    );
    const rightOpen = makeCameraHand(
      'right',
      buildHandLandmarks({
        centerX: 0.5,
        centerY: 0.45,
        pinching: false,
        indexOffset: { x: 0, y: 0 },
      }),
    );
    const committed = engine.processFrame(makeFrame(170, [leftOpen, rightOpen]), bus);
    expect(committed.createdString).not.toBeNull();
    expect(committed.strings).toHaveLength(1);
    const placed = committed.createdString;
    if (!placed) {
      throw new Error('Expected created string');
    }
    expect(placed.x1).toBeCloseTo(0.28, 2);
    expect(placed.x2).toBeCloseTo(0.72, 2);

    // Wait past creation grace period, then swipe right hand across y = 0.65
    const beforeSwipe = makeCameraHand(
      'right',
      buildHandLandmarks({
        centerX: 0.5,
        centerY: 0.55,
        pinching: false,
        indexOffset: { x: 0, y: 0 },
      }),
    );
    engine.processFrame(makeFrame(600, [beforeSwipe]), bus);

    const acrossSwipe = makeCameraHand(
      'right',
      buildHandLandmarks({
        centerX: 0.5,
        centerY: 0.74,
        pinching: false,
        indexOffset: { x: 0, y: 0 },
      }),
    );
    const strummed = engine.processFrame(makeFrame(640, [acrossSwipe]), bus);

    expect(strummed.pluckedEvents).toHaveLength(1);
    expect(events).toHaveLength(1);
    expect(events[0]?.stringId).toBe(placed.id);
    expect(events[0]?.note).toBe(placed.note);
    expect(events[0]?.frequencyHz).toBeCloseTo(placed.frequencyHz, 2);
  });

  it('supports undo and clear of placed strings', () => {
    const engine = new AirGuitarEngine();
    const s1 = engine.addStringFromEndpoints(0.2, 0.75, 0.8, 0.75, 100);
    const s2 = engine.addStringFromEndpoints(0.2, 0.25, 0.8, 0.25, 200);

    expect(s1).not.toBeNull();
    expect(s2).not.toBeNull();
    if (!s1 || !s2) {
      throw new Error('Expected both strings to be created');
    }
    expect(s1.frequencyHz).toBeLessThan(s2.frequencyHz);
    expect(engine.getStrings()).toHaveLength(2);

    engine.undoLastString();
    expect(engine.getStrings()).toHaveLength(1);
    expect(engine.getStrings()[0]?.id).toBe(s1.id);

    engine.clearStrings();
    expect(engine.getStrings()).toHaveLength(0);
  });
});
