import { describe, expect, it } from 'vitest';
import {
  MAX_STRING_COUNT,
  MIN_STRING_COUNT,
  type ScaleType,
} from '@/instrument/InstrumentConfig';
import {
  buildScaleNotes,
  midiToFrequencyHz,
  midiToNoteName,
  NOTE_NAMES,
  SCALE_INTERVALS,
} from '@/instrument/ScaleMapper';
import {
  buildStringLayout,
  clampStringCount,
  DEFAULT_STRING_X_MAX,
  DEFAULT_STRING_X_MIN,
  DEFAULT_STRING_Y_BOTTOM,
  DEFAULT_STRING_Y_TOP,
  findStringById,
} from '@/instrument/StringLayout';
import {
  canonicalToInstrumentPlane,
  IDENTITY_CALIBRATION,
  instrumentPlaneToCanonical,
  landmarkToCanonical,
  normalizeCalibrationTransform,
} from '@/vision/coordinateMapping';
import { DemoTracker } from '@/vision/DemoTracker';

describe('coordinateMapping', () => {
  it('maps already-mirrored landmarks identically with default identity calibration', () => {
    const point = landmarkToCanonical({ x: 0.25, y: 0.7, z: -0.04 });

    expect(point).toEqual({ x: 0.25, y: 0.7, z: -0.04 });
  });

  it('mirrors X only when mirrorX is explicitly requested for unmirrored inputs', () => {
    const mirrored = landmarkToCanonical({ x: 0.2, y: 0.4, z: -0.02 }, { mirrorX: true });

    expect(mirrored.x).toBeCloseTo(0.8, 6);
    expect(mirrored.y).toBeCloseTo(0.4, 6);
    expect(mirrored.z).toBeCloseTo(-0.02, 6);
  });

  it('keeps DemoTracker pointer coordinates aligned with canonical space', () => {
    const tracker = new DemoTracker();
    const frame = tracker.setPointerPosition(0.75, 0.3, 100);
    const tip = frame.hands[0]?.fingertips[0];

    expect(frame.mirroredX).toBe(false);
    expect(tip).toBeDefined();
    if (!tip) {
      return;
    }

    const canonical = landmarkToCanonical(tip.landmark);
    expect(canonical).toEqual({ x: 0.75, y: 0.3, z: 0 });
  });

  it('applies calibration scale around center (0.5, 0.5) and offsets with clamping', () => {
    const calibrated = landmarkToCanonical(
      { x: 0.75, y: 0.25, z: -0.1 },
      {
        calibration: {
          offsetX: 0.05,
          offsetY: -0.1,
          scaleX: 2,
          scaleY: 1.5,
        },
      },
    );

    // x: (0.75 - 0.5) * 2 + 0.5 + 0.05 = 1.05 -> clamped to 1
    // y: (0.25 - 0.5) * 1.5 + 0.5 - 0.1 = 0.025
    expect(calibrated.x).toBe(1);
    expect(calibrated.y).toBeCloseTo(0.025, 6);
    expect(calibrated.z).toBeCloseTo(-0.1, 6);

    const unclamped = landmarkToCanonical(
      { x: 0.75, y: 0.25, z: -0.1 },
      {
        calibration: { offsetX: 0.05, scaleX: 2 },
        clamp: false,
      },
    );
    expect(unclamped.x).toBeCloseTo(1.05, 6);
  });

  it('sanitizes invalid calibration and non-finite landmark coordinates safely', () => {
    expect(
      normalizeCalibrationTransform({
        offsetX: Number.NaN,
        offsetY: Number.POSITIVE_INFINITY,
        scaleX: 0,
        scaleY: -2,
      }),
    ).toEqual(IDENTITY_CALIBRATION);

    const safe = landmarkToCanonical({
      x: Number.NaN,
      y: 1.8,
      z: Number.NEGATIVE_INFINITY,
    });
    expect(safe).toEqual({ x: 0, y: 1, z: 0 });
  });

  it('converts canonical [0, 1] stage coordinates to Y-up [-1, 1] instrument plane and back', () => {
    const topLeft = canonicalToInstrumentPlane({ x: 0, y: 0, z: -0.05 });
    expect(topLeft).toEqual({ x: -1, y: 1, z: -0.05 });

    const center = canonicalToInstrumentPlane({ x: 0.5, y: 0.5, z: 0 });
    expect(center).toEqual({ x: 0, y: 0, z: 0 });

    const bottomRight = canonicalToInstrumentPlane({ x: 1, y: 1, z: 0.1 });
    expect(bottomRight).toEqual({ x: 1, y: -1, z: 0.1 });

    const roundTrip = instrumentPlaneToCanonical(
      canonicalToInstrumentPlane({ x: 0.32, y: 0.68, z: -0.03 }),
    );
    expect(roundTrip.x).toBeCloseTo(0.32, 6);
    expect(roundTrip.y).toBeCloseTo(0.68, 6);
    expect(roundTrip.z).toBeCloseTo(-0.03, 6);
  });
});

describe('ScaleMapper', () => {
  it('computes exact equal-temperament frequencies and note names from MIDI numbers', () => {
    expect(midiToFrequencyHz(69)).toBeCloseTo(440, 6);
    expect(midiToFrequencyHz(57)).toBeCloseTo(220, 6);
    expect(midiToFrequencyHz(81)).toBeCloseTo(880, 6);
    expect(midiToFrequencyHz(60)).toBeCloseTo(261.625565, 5);

    expect(midiToNoteName(60)).toBe('C4');
    expect(midiToNoteName(61)).toBe('C#4');
    expect(midiToNoteName(67)).toBe('G4');
    expect(midiToNoteName(69)).toBe('A4');
    expect(midiToNoteName(71)).toBe('B4');
    expect(midiToNoteName(0)).toBe('C-1');

    expect(() => midiToFrequencyHz(Number.NaN)).toThrow();
    expect(() => midiToNoteName(Number.POSITIVE_INFINITY)).toThrow();
  });

  it('produces deterministic intervals across all four scale types', () => {
    const scaleExpectations: Record<ScaleType, readonly string[]> = {
      major: ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5'],
      minor: ['C4', 'D4', 'D#4', 'F4', 'G4', 'G#4', 'A#4', 'C5'],
      pentatonic: ['C4', 'D4', 'E4', 'G4', 'A4', 'C5', 'D5', 'E5'],
      suspended: ['C4', 'D4', 'F4', 'G4', 'A#4', 'C5', 'D5', 'F5'],
    };

    (Object.keys(scaleExpectations) as ScaleType[]).forEach((scale) => {
      const notes = buildScaleNotes('C', scale, 8, 4);
      expect(notes.map((n) => n.note)).toEqual(scaleExpectations[scale]);
      expect(SCALE_INTERVALS[scale].length).toBeGreaterThanOrEqual(5);
    });
  });

  it('supports all 12 root notes with strictly ascending pitches and frequencies', () => {
    for (const root of NOTE_NAMES) {
      const notes = buildScaleNotes(root, 'pentatonic', 12, 3);
      expect(notes).toHaveLength(12);
      expect(notes[0]?.pitchClass).toBe(root);
      expect(notes[0]?.octave).toBe(3);

      for (let i = 1; i < notes.length; i += 1) {
        const prev = notes[i - 1];
        const curr = notes[i];
        expect(prev).toBeDefined();
        expect(curr).toBeDefined();
        if (prev && curr) {
          expect(curr.midi).toBeGreaterThan(prev.midi);
          expect(curr.frequencyHz).toBeGreaterThan(prev.frequencyHz);
        }
      }
    }
  });

  it('handles non-positive counts and clamps extreme octaves cleanly', () => {
    expect(buildScaleNotes('C', 'major', 0)).toEqual([]);
    expect(buildScaleNotes('C', 'major', -4)).toEqual([]);

    const highNotes = buildScaleNotes('G', 'major', 10, 9);
    expect(highNotes.every((n) => n.midi >= 0 && n.midi <= 127)).toBe(true);
  });
});

describe('StringLayout', () => {
  it('clamps string count between MIN_STRING_COUNT (8) and MAX_STRING_COUNT (16)', () => {
    expect(clampStringCount(4)).toBe(MIN_STRING_COUNT);
    expect(clampStringCount(8)).toBe(8);
    expect(clampStringCount(12.4)).toBe(12);
    expect(clampStringCount(24)).toBe(MAX_STRING_COUNT);
    expect(clampStringCount(Number.NaN)).toBe(12);
  });

  it('builds the default 12-string C pentatonic layout with deterministic IDs and coordinates', () => {
    const strings = buildStringLayout();

    expect(strings).toHaveLength(12);
    expect(strings[0]).toMatchObject({
      stringId: 'string-01',
      index: 0,
      note: 'C4',
      midi: 60,
      x: DEFAULT_STRING_X_MIN,
      yTop: DEFAULT_STRING_Y_TOP,
      yBottom: DEFAULT_STRING_Y_BOTTOM,
    });
    expect(strings[3]?.stringId).toBe('string-04');
    expect(strings[3]?.note).toBe('G4');
    expect(strings[3]?.frequencyHz).toBeCloseTo(391.9954, 3);
    expect(strings[11]?.stringId).toBe('string-12');
    expect(strings[11]?.x).toBeCloseTo(DEFAULT_STRING_X_MAX, 6);
  });

  it('generates evenly spaced ascending strings for every supported count from 8 to 16', () => {
    for (let count = MIN_STRING_COUNT; count <= MAX_STRING_COUNT; count += 1) {
      const strings = buildStringLayout({
        stringCount: count,
        rootNote: 'D',
        scale: 'minor',
      });

      expect(strings).toHaveLength(count);
      expect(strings[0]?.x).toBeCloseTo(DEFAULT_STRING_X_MIN, 6);
      expect(strings[count - 1]?.x).toBeCloseTo(DEFAULT_STRING_X_MAX, 6);

      const expectedStep = (DEFAULT_STRING_X_MAX - DEFAULT_STRING_X_MIN) / (count - 1);
      for (let i = 0; i < count; i += 1) {
        const s = strings[i];
        expect(s).toBeDefined();
        if (!s) {
          continue;
        }
        expect(s.stringId).toBe(`string-${String(i + 1).padStart(2, '0')}`);
        expect(s.index).toBe(i);
        expect(s.x).toBeCloseTo(DEFAULT_STRING_X_MIN + i * expectedStep, 6);
        expect(s.yTop).toBe(DEFAULT_STRING_Y_TOP);
        expect(s.yBottom).toBe(DEFAULT_STRING_Y_BOTTOM);
      }
    }
  });

  it('falls back to default playable bounds on invalid custom bounds and supports findStringById', () => {
    const strings = buildStringLayout({
      stringCount: 8,
      xMin: 0.9,
      xMax: 0.2,
      yTop: 0.8,
      yBottom: 0.1,
    });

    expect(strings[0]?.x).toBe(DEFAULT_STRING_X_MIN);
    expect(strings[7]?.x).toBe(DEFAULT_STRING_X_MAX);
    expect(strings[0]?.yTop).toBe(DEFAULT_STRING_Y_TOP);
    expect(strings[0]?.yBottom).toBe(DEFAULT_STRING_Y_BOTTOM);

    expect(findStringById(strings, 'string-05')?.index).toBe(4);
    expect(findStringById(strings, 'string-99')).toBeUndefined();
  });
});
