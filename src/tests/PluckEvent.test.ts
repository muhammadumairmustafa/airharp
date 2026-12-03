import { describe, expect, it, vi } from 'vitest';
import { PluckEventBus, clampUnit, createPluckEvent } from '@/instrument/PluckEvent';

describe('PluckEvent contract', () => {
  it('clamps unit values safely including non-finite numbers', () => {
    expect(clampUnit(-0.4)).toBe(0);
    expect(clampUnit(0.65)).toBe(0.65);
    expect(clampUnit(1.9)).toBe(1);
    expect(clampUnit(Number.NaN)).toBe(0);
    expect(clampUnit(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('creates a valid typed PluckEvent with clamped velocity and confidence', () => {
    const event = createPluckEvent({
      timestampMs: 1240.5,
      stringId: 'string-04',
      note: 'G4',
      frequencyHz: 392,
      velocity: 1.4,
      handedness: 'right',
      fingerId: 'index',
      confidence: -0.2,
      source: 'camera',
    });

    expect(event.id).toMatch(/^pluck-1241-/);
    expect(event.stringId).toBe('string-04');
    expect(event.note).toBe('G4');
    expect(event.frequencyHz).toBe(392);
    expect(event.velocity).toBe(1);
    expect(event.confidence).toBe(0);
    expect(event.source).toBe('camera');
  });

  it('rejects invalid frequency, timestamp, stringId, or note', () => {
    expect(() =>
      createPluckEvent({
        timestampMs: 0,
        stringId: '',
        note: 'C4',
        frequencyHz: 261.63,
        velocity: 0.5,
        handedness: 'right',
        fingerId: 'index',
        confidence: 0.9,
        source: 'demo',
      }),
    ).toThrow();

    expect(() =>
      createPluckEvent({
        timestampMs: 0,
        stringId: 's1',
        note: 'C4',
        frequencyHz: -10,
        velocity: 0.5,
        handedness: 'right',
        fingerId: 'index',
        confidence: 0.9,
        source: 'demo',
      }),
    ).toThrow();
  });

  it('delivers the exact same PluckEvent to multiple subscribers synchronously', () => {
    const bus = new PluckEventBus();
    const audioListener = vi.fn();
    const visualListener = vi.fn();

    const unsubAudio = bus.subscribe(audioListener);
    bus.subscribe(visualListener);

    expect(bus.listenerCount).toBe(2);

    const event = createPluckEvent({
      id: 'evt-fixed',
      timestampMs: 500,
      stringId: 'string-01',
      note: 'C4',
      frequencyHz: 261.63,
      velocity: 0.72,
      handedness: 'left',
      fingerId: 'middle',
      confidence: 0.94,
      source: 'demo',
    });

    bus.emit(event);
    expect(audioListener).toHaveBeenCalledTimes(1);
    expect(visualListener).toHaveBeenCalledTimes(1);
    expect(audioListener.mock.calls[0]?.[0]).toBe(event);
    expect(visualListener.mock.calls[0]?.[0]).toBe(event);

    unsubAudio();
    expect(bus.listenerCount).toBe(1);
    bus.clear();
    expect(bus.listenerCount).toBe(0);
  });
});
