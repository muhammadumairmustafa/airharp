import { describe, expect, it, vi } from 'vitest';
import {
  GestureEngine,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_HYSTERESIS_MARGIN,
  DEFAULT_MAX_FRAME_GAP_MS,
  DEFAULT_MAX_VELOCITY,
  DEFAULT_MIN_CONFIDENCE,
  DEFAULT_MIN_VELOCITY,
} from '@/gestures/GestureEngine';
import {
  testSegmentIntersection,
  testVerticalStringCrossing,
} from '@/gestures/segmentIntersection';
import { FingertipSmoother } from '@/gestures/smoothing';
import { PluckEventBus, type FingerId, type Handedness } from '@/instrument/PluckEvent';
import { buildStringLayout, type VirtualString } from '@/instrument/StringLayout';
import { DemoTracker } from '@/vision/DemoTracker';
import type { TrackedHand, TrackingFrame } from '@/vision/landmarkTypes';

function createSingleString(x = 0.5, yTop = 0.15, yBottom = 0.85): VirtualString {
  return {
    stringId: 'string-01',
    index: 0,
    note: 'C4',
    frequencyHz: 261.625565,
    midi: 60,
    x,
    yTop,
    yBottom,
  };
}

function createCameraHand(options: {
  readonly id?: string;
  readonly handedness?: Handedness;
  readonly confidence?: number;
  readonly fingerId?: FingerId;
  readonly x: number;
  readonly y: number;
  readonly z?: number;
}): TrackedHand {
  const fingerId = options.fingerId ?? 'index';
  return {
    id: options.id ?? 'hand-0',
    handedness: options.handedness ?? 'right',
    confidence: options.confidence ?? 0.92,
    landmarks: [],
    fingertips: [
      {
        fingerId,
        landmarkIndex: 8,
        landmark: {
          x: options.x,
          y: options.y,
          z: options.z ?? 0,
          visibility: 1,
        },
      },
    ],
  };
}

function createCameraFrame(
  timestampMs: number,
  hands: readonly TrackedHand[],
  mirroredX = true,
): TrackingFrame {
  return {
    timestampMs,
    hands,
    inferenceMs: 2.5,
    source: 'camera',
    mirroredX,
  };
}

describe('FingertipSmoother', () => {
  it('returns the initial sample immediately and attenuates stationary micro-jitter', () => {
    const smoother = new FingertipSmoother();
    const first = smoother.smooth('right:index', { x: 0.5, y: 0.5 }, 0);
    expect(first).toEqual({ x: 0.5, y: 0.5 });

    const jittered = smoother.smooth('right:index', { x: 0.504, y: 0.496 }, 16);
    expect(jittered.x).toBeGreaterThan(0.5);
    expect(jittered.x).toBeLessThan(0.504);
    expect(jittered.y).toBeLessThan(0.5);
    expect(jittered.y).toBeGreaterThan(0.496);
  });

  it('adapts cutoff for fast sweeps and resets cleanly on gaps or explicit reset', () => {
    const smoother = new FingertipSmoother({ maxGapMs: 120 });
    smoother.smooth('right:index', { x: 0.1, y: 0.5 }, 0);

    const fast = smoother.smooth('right:index', { x: 0.8, y: 0.5 }, 16);
    // Velocity-adaptive EMA tracks fast sweeps closely instead of lagging heavily.
    expect(fast.x).toBeGreaterThan(0.75);

    const afterGap = smoother.smooth('right:index', { x: 0.2, y: 0.3 }, 200);
    expect(afterGap).toEqual({ x: 0.2, y: 0.3 });

    smoother.reset('right:index');
    expect(smoother.slotCount).toBe(0);

    smoother.smooth('a', { x: 0.1, y: 0.1 }, 210);
    smoother.smooth('b', { x: 0.9, y: 0.9 }, 210);
    expect(smoother.slotCount).toBe(2);
    smoother.resetAll();
    expect(smoother.slotCount).toBe(0);
  });
});

describe('segmentIntersection geometry', () => {
  it('detects left-to-right and right-to-left crossings with exact intersection and t', () => {
    const ltr = testVerticalStringCrossing(
      { x: 0.4, y: 0.3 },
      { x: 0.6, y: 0.7 },
      0.5,
      0.15,
      0.85,
    );
    expect(ltr.crossed).toBe(true);
    expect(ltr.direction).toBe('left-to-right');
    expect(ltr.t).toBeCloseTo(0.5, 6);
    expect(ltr.intersection?.x).toBe(0.5);
    expect(ltr.intersection?.y).toBeCloseTo(0.5, 6);

    const rtl = testVerticalStringCrossing(
      { x: 0.6, y: 0.4 },
      { x: 0.4, y: 0.4 },
      0.5,
      0.15,
      0.85,
    );
    expect(rtl.crossed).toBe(true);
    expect(rtl.direction).toBe('right-to-left');
    expect(rtl.t).toBeCloseTo(0.5, 6);
    expect(rtl.intersection).toEqual({ x: 0.5, y: 0.4 });
  });

  it('rejects parallel movement, pure proximity without crossing, and out-of-span crossings', () => {
    // Vertical motion right along the string line (parallel / collinear).
    const collinearParallel = testVerticalStringCrossing(
      { x: 0.5, y: 0.2 },
      { x: 0.5, y: 0.8 },
      0.5,
      0.15,
      0.85,
    );
    expect(collinearParallel).toEqual({
      crossed: false,
      direction: null,
      intersection: null,
      t: null,
    });

    // Vertical motion parallel beside the string.
    const adjacentParallel = testVerticalStringCrossing(
      { x: 0.499, y: 0.2 },
      { x: 0.499, y: 0.8 },
      0.5,
      0.15,
      0.85,
    );
    expect(adjacentParallel.crossed).toBe(false);

    // Pure proximity on the same side of the string.
    const sameSideProximity = testVerticalStringCrossing(
      { x: 0.49, y: 0.5 },
      { x: 0.4999, y: 0.5 },
      0.5,
      0.15,
      0.85,
    );
    expect(sameSideProximity.crossed).toBe(false);

    // Crosses xString above yTop and below yBottom.
    expect(
      testVerticalStringCrossing({ x: 0.4, y: 0.1 }, { x: 0.6, y: 0.1 }, 0.5, 0.15, 0.85)
        .crossed,
    ).toBe(false);
    expect(
      testVerticalStringCrossing({ x: 0.4, y: 0.9 }, { x: 0.6, y: 0.9 }, 0.5, 0.15, 0.85)
        .crossed,
    ).toBe(false);
  });

  it('handles exact endpoint hits on xString and [yTop, yBottom] as well as general segments', () => {
    const arriveAtString = testVerticalStringCrossing(
      { x: 0.4, y: 0.15 },
      { x: 0.5, y: 0.15 },
      0.5,
      0.15,
      0.85,
    );
    expect(arriveAtString.crossed).toBe(true);
    expect(arriveAtString.t).toBeCloseTo(1, 6);
    expect(arriveAtString.intersection).toEqual({ x: 0.5, y: 0.15 });

    const departFromString = testVerticalStringCrossing(
      { x: 0.5, y: 0.85 },
      { x: 0.6, y: 0.85 },
      0.5,
      0.15,
      0.85,
    );
    expect(departFromString.crossed).toBe(true);
    expect(departFromString.t).toBeCloseTo(0, 6);
    expect(departFromString.intersection).toEqual({ x: 0.5, y: 0.85 });

    const generalHit = testSegmentIntersection(
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
      { x: 1, y: 0 },
    );
    expect(generalHit.intersects).toBe(true);
    expect(generalHit.collinear).toBe(false);
    expect(generalHit.point).toEqual({ x: 0.5, y: 0.5 });

    const generalCollinear = testSegmentIntersection(
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 0.5, y: 0 },
      { x: 1.5, y: 0 },
    );
    expect(generalCollinear.intersects).toBe(false);
    expect(generalCollinear.collinear).toBe(true);
  });
});

describe('GestureEngine', () => {
  it('ignores parallel movement and proximity without crossing, and handles endpoint contact once', () => {
    const strings = [createSingleString(0.5)];
    const engine = new GestureEngine();

    // Parallel motion right on x = 0.5.
    expect(
      engine.processFrame(
        createCameraFrame(0, [createCameraHand({ x: 0.5, y: 0.2 })]),
        strings,
      ),
    ).toHaveLength(0);
    expect(
      engine.processFrame(
        createCameraFrame(30, [createCameraHand({ x: 0.5, y: 0.7 })]),
        strings,
      ),
    ).toHaveLength(0);

    // Pure proximity on left side.
    engine.reset();
    engine.processFrame(
      createCameraFrame(0, [createCameraHand({ x: 0.48, y: 0.5 })]),
      strings,
    );
    expect(
      engine.processFrame(
        createCameraFrame(30, [createCameraHand({ x: 0.495, y: 0.5 })]),
        strings,
      ),
    ).toHaveLength(0);

    // Exact endpoint arrival at x = 0.5 (using demo source for exact position without smoothing).
    engine.reset();
    const demo = new DemoTracker({
      initialPosition: { x: 0.45, y: 0.5 },
      startActive: true,
    });
    engine.processFrame(demo.getCurrentFrame(0), strings);
    const arrivePlucks = engine.processFrame(
      demo.setPointerPosition(0.5, 0.5, 40),
      strings,
    );
    expect(arrivePlucks).toHaveLength(1);
    expect(arrivePlucks[0]?.stringId).toBe('string-01');

    // Continuing past the endpoint on the next frame is suppressed by hysteresis + cooldown.
    const continuePlucks = engine.processFrame(
      demo.setPointerPosition(0.55, 0.5, 60),
      strings,
    );
    expect(continuePlucks).toHaveLength(0);
  });

  it('scales velocity smoothly between slow and fast crossings within [0.12, 1.0]', () => {
    const strings = [createSingleString(0.5)];
    const engine = new GestureEngine();

    // Slow crossing: 0.03 units over 150ms => speed = 0.2 units/sec.
    engine.processFrame(
      createCameraFrame(0, [createCameraHand({ x: 0.485, y: 0.5 })]),
      strings,
    );
    const slowEvents = engine.processFrame(
      createCameraFrame(150, [createCameraHand({ x: 0.515, y: 0.5 })]),
      strings,
    );
    expect(slowEvents).toHaveLength(1);
    const slowVelocity = slowEvents[0]?.velocity ?? 0;
    expect(slowVelocity).toBeGreaterThanOrEqual(DEFAULT_MIN_VELOCITY);
    expect(slowVelocity).toBeLessThan(0.35);

    // Fast crossing after clearing hysteresis and cooldown.
    engine.reset();
    engine.processFrame(
      createCameraFrame(0, [createCameraHand({ x: 0.3, y: 0.5 })]),
      strings,
    );
    const fastEvents = engine.processFrame(
      createCameraFrame(20, [createCameraHand({ x: 0.7, y: 0.5 })]),
      strings,
    );
    expect(fastEvents).toHaveLength(1);
    const fastVelocity = fastEvents[0]?.velocity ?? 0;
    expect(fastVelocity).toBeGreaterThan(slowVelocity);
    expect(fastVelocity).toBeLessThanOrEqual(DEFAULT_MAX_VELOCITY);
    expect(fastVelocity).toBe(1);
  });

  it('suppresses boundary jitter bursts via minDisplacement, hysteresisMargin, and cooldownMs', () => {
    const strings = [createSingleString(0.5)];
    const engine = new GestureEngine({
      cooldownMs: DEFAULT_COOLDOWN_MS,
      hysteresisMargin: DEFAULT_HYSTERESIS_MARGIN,
      minDisplacement: 0.004,
      smoothDemo: false,
    });
    const demo = new DemoTracker({
      initialPosition: { x: 0.46, y: 0.5 },
      startActive: true,
    });

    // Initial crossing stopping inside the hysteresis band (|0.505 - 0.5| = 0.005 < 0.015).
    engine.processFrame(demo.getCurrentFrame(0), strings);
    const initial = engine.processFrame(demo.setPointerPosition(0.505, 0.5, 40), strings);
    expect(initial).toHaveLength(1);

    // Micro-jitter (< minDisplacement) and boundary chatter inside hysteresis band even AFTER cooldown!
    let timestamp = 80;
    for (let i = 0; i < 10; i += 1) {
      timestamp += 40; // spans 80ms..480ms, well past 110ms cooldown
      const x = i % 2 === 0 ? 0.495 : 0.505;
      const chatter = engine.processFrame(
        demo.setPointerPosition(x, 0.5, timestamp),
        strings,
      );
      expect(chatter).toHaveLength(0);
    }

    // Move clear of hysteresis margin (|0.53 - 0.5| = 0.03 >= 0.015) to re-arm.
    expect(
      engine.processFrame(demo.setPointerPosition(0.53, 0.5, timestamp + 40), strings),
    ).toHaveLength(0);

    // Crossing back after cooldown and clearance produces exactly one new pluck.
    const rearmed = engine.processFrame(
      demo.setPointerPosition(0.47, 0.5, timestamp + 160),
      strings,
    );
    expect(rearmed).toHaveLength(1);
  });

  it('blocks rapid rebound within cooldownMs even when hysteresis margin is cleared', () => {
    const strings = [createSingleString(0.5)];
    const engine = new GestureEngine({ cooldownMs: 110, hysteresisMargin: 0.015 });
    const demo = new DemoTracker({
      initialPosition: { x: 0.4, y: 0.5 },
      startActive: true,
    });

    engine.processFrame(demo.getCurrentFrame(0), strings);
    expect(
      engine.processFrame(demo.setPointerPosition(0.6, 0.5, 30), strings),
    ).toHaveLength(1);

    // Immediate rebound at t=70 (40ms elapsed < 110ms cooldown) must be blocked.
    expect(
      engine.processFrame(demo.setPointerPosition(0.4, 0.5, 70), strings),
    ).toHaveLength(0);

    // Move right again after cooldown (t=180 -> 180 - 30 = 150ms >= 110ms).
    expect(
      engine.processFrame(demo.setPointerPosition(0.6, 0.5, 180), strings),
    ).toHaveLength(1);
  });

  it('prevents phantom teleport plucks across frame gaps and hand exit/re-entry', () => {
    const strings = buildStringLayout({ stringCount: 8 });
    const engine = new GestureEngine({ maxFrameGapMs: DEFAULT_MAX_FRAME_GAP_MS });

    // Frame gap > 160ms resets history.
    engine.processFrame(
      createCameraFrame(0, [createCameraHand({ x: 0.1, y: 0.5 })]),
      strings,
    );
    const afterGap = engine.processFrame(
      createCameraFrame(200, [createCameraHand({ x: 0.9, y: 0.5 })]),
      strings,
    );
    expect(afterGap).toHaveLength(0);

    // Hand disappears for a single 16ms frame, then re-enters on the far side (< 160ms total).
    engine.processFrame(
      createCameraFrame(220, [createCameraHand({ x: 0.1, y: 0.5 })]),
      strings,
    );
    expect(engine.processFrame(createCameraFrame(236, []), strings)).toHaveLength(0);
    expect(engine.activeFingerCount).toBe(0);

    const reentry = engine.processFrame(
      createCameraFrame(252, [createCameraHand({ x: 0.9, y: 0.5 })]),
      strings,
    );
    expect(reentry).toHaveLength(0);
  });

  it('filters low-confidence hands and enforces one-hand vs two-hand mode', () => {
    const strings = [createSingleString(0.5)];
    const engine = new GestureEngine({ minConfidence: DEFAULT_MIN_CONFIDENCE });

    // Low confidence hand is ignored completely.
    engine.processFrame(
      createCameraFrame(0, [
        createCameraHand({ handedness: 'right', confidence: 0.4, x: 0.3, y: 0.5 }),
      ]),
      strings,
      'one-hand',
    );
    const lowConfPluck = engine.processFrame(
      createCameraFrame(30, [
        createCameraHand({ handedness: 'right', confidence: 0.4, x: 0.7, y: 0.5 }),
      ]),
      strings,
      'one-hand',
    );
    expect(lowConfPluck).toHaveLength(0);

    // In one-hand mode, only the highest-confidence hand is processed.
    engine.reset();
    const rightLow = (x: number) =>
      createCameraHand({
        id: 'hand-0',
        handedness: 'right',
        confidence: 0.75,
        x,
        y: 0.5,
      });
    const leftHigh = (x: number) =>
      createCameraHand({ id: 'hand-1', handedness: 'left', confidence: 0.95, x, y: 0.5 });

    engine.processFrame(
      createCameraFrame(0, [rightLow(0.3), leftHigh(0.3)]),
      strings,
      'one-hand',
    );
    const oneHandEvents = engine.processFrame(
      createCameraFrame(30, [rightLow(0.7), leftHigh(0.7)]),
      strings,
      'one-hand',
    );
    expect(oneHandEvents).toHaveLength(1);
    expect(oneHandEvents[0]?.handedness).toBe('left');

    // In two-hand mode, both hands pluck independently.
    engine.reset();
    engine.processFrame(
      createCameraFrame(0, [rightLow(0.3), leftHigh(0.3)]),
      strings,
      'two-hand',
    );
    const twoHandEvents = engine.processFrame(
      createCameraFrame(30, [rightLow(0.7), leftHigh(0.7)]),
      strings,
      'two-hand',
    );
    expect(twoHandEvents).toHaveLength(2);
    expect(twoHandEvents.map((e) => e.handedness).sort()).toEqual(['left', 'right']);
  });

  it('emits demo mode pointer plucks onto PluckEventBus in sweep order and resets cleanly', () => {
    const strings = buildStringLayout({ stringCount: 8 });
    const bus = new PluckEventBus();
    const listener = vi.fn();
    bus.subscribe(listener);

    const engine = new GestureEngine({ bus });
    const demo = new DemoTracker({
      initialPosition: { x: 0.05, y: 0.5 },
      startActive: true,
    });

    engine.processFrame(demo.getCurrentFrame(0), strings, 'one-hand');
    const swept = engine.processFrame(
      demo.setPointerPosition(0.95, 0.5, 100),
      strings,
      'one-hand',
    );

    expect(swept).toHaveLength(8);
    expect(listener).toHaveBeenCalledTimes(8);
    expect(swept.map((e) => e.stringId)).toEqual(strings.map((s) => s.stringId));
    expect(swept.every((e) => e.source === 'demo' && e.fingerId === 'pointer')).toBe(
      true,
    );

    // Reset clears history so subsequent frame does not bridge from 0.95 -> 0.05.
    engine.reset();
    const afterReset = engine.processFrame(
      demo.setPointerPosition(0.05, 0.5, 130),
      strings,
      'one-hand',
    );
    expect(afterReset).toHaveLength(0);
  });

  it('mirrors raw non-mirrored camera frames (mirroredX: false) into canonical space', () => {
    const strings = [createSingleString(0.25)];
    const engine = new GestureEngine();

    // Raw x = 0.85 -> mirrored x = 0.15; raw x = 0.65 -> mirrored x = 0.35 (crosses 0.25).
    engine.processFrame(
      createCameraFrame(0, [createCameraHand({ x: 0.85, y: 0.5 })], false),
      strings,
    );
    const events = engine.processFrame(
      createCameraFrame(30, [createCameraHand({ x: 0.65, y: 0.5 })], false),
      strings,
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.stringId).toBe('string-01');
  });
});
