import { describe, expect, it, vi } from 'vitest';
import type { AudioStatus } from '@/app/state/statusModel';
import { AudioEngine, MAX_DELAY_FEEDBACK } from '@/audio/AudioEngine';
import {
  SOUND_PRESETS,
  SOUND_PRESET_LIST,
  getSoundPreset,
  isSoundPresetId,
} from '@/audio/PresetRegistry';
import type { SoundPresetId } from '@/instrument/InstrumentConfig';
import { PluckEventBus, createPluckEvent } from '@/instrument/PluckEvent';

interface RecordedRamp {
  readonly method:
    | 'setValueAtTime'
    | 'linearRampToValueAtTime'
    | 'setTargetAtTime'
    | 'cancelScheduledValues';
  readonly value?: number;
  readonly time: number;
  readonly timeConstant?: number;
}

class MockAudioParam {
  value = 0;
  readonly history: RecordedRamp[] = [];

  setValueAtTime = vi.fn((value: number, startTime: number): AudioParam => {
    this.value = value;
    this.history.push({ method: 'setValueAtTime', value, time: startTime });
    return this as unknown as AudioParam;
  });

  linearRampToValueAtTime = vi.fn((value: number, endTime: number): AudioParam => {
    this.value = value;
    this.history.push({ method: 'linearRampToValueAtTime', value, time: endTime });
    return this as unknown as AudioParam;
  });

  setTargetAtTime = vi.fn(
    (target: number, startTime: number, timeConstant: number): AudioParam => {
      this.value = target;
      this.history.push({
        method: 'setTargetAtTime',
        value: target,
        time: startTime,
        timeConstant,
      });
      return this as unknown as AudioParam;
    },
  );

  cancelScheduledValues = vi.fn((cancelTime: number): AudioParam => {
    this.history.push({ method: 'cancelScheduledValues', time: cancelTime });
    return this as unknown as AudioParam;
  });
}

class MockAudioNode {
  readonly connections: unknown[] = [];
  disconnected = false;

  connect = vi.fn((destination: unknown): unknown => {
    this.connections.push(destination);
    return destination;
  });

  disconnect = vi.fn((): void => {
    this.disconnected = true;
  });
}

class MockGainNode extends MockAudioNode {
  readonly gain = new MockAudioParam();
}

class MockBiquadFilterNode extends MockAudioNode {
  type: BiquadFilterType = 'lowpass';
  readonly frequency = new MockAudioParam();
  readonly Q = new MockAudioParam();
}

class MockOscillatorNode extends MockAudioNode {
  type: OscillatorType = 'sine';
  readonly frequency = new MockAudioParam();
  readonly detune = new MockAudioParam();
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  start = vi.fn((when?: number): void => {
    this.startedAt = when ?? 0;
  });

  stop = vi.fn((when?: number): void => {
    this.stoppedAt = when ?? 0;
  });
}

class MockConvolverNode extends MockAudioNode {
  buffer: AudioBuffer | null = null;
}

class MockDelayNode extends MockAudioNode {
  readonly delayTime = new MockAudioParam();
}

class MockDynamicsCompressorNode extends MockAudioNode {
  readonly threshold = new MockAudioParam();
  readonly knee = new MockAudioParam();
  readonly ratio = new MockAudioParam();
  readonly attack = new MockAudioParam();
  readonly release = new MockAudioParam();
}

class MockMediaStreamAudioDestinationNode extends MockAudioNode {
  readonly stream = { id: 'mock-audio-stream', active: true } as unknown as MediaStream;
}

class MockAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.channels = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
  }

  getChannelData(channel: number): Float32Array {
    const data = this.channels[channel];
    if (!data) {
      throw new Error(`Invalid channel ${String(channel)}`);
    }
    return data;
  }
}

class MockAudioContext {
  state: AudioContextState | 'interrupted' = 'suspended';
  currentTime = 1.0;
  sampleRate = 48000;
  readonly destination = new MockAudioNode();
  onstatechange: (() => void) | null = null;

  readonly gains: MockGainNode[] = [];
  readonly filters: MockBiquadFilterNode[] = [];
  readonly oscillators: MockOscillatorNode[] = [];
  readonly convolvers: MockConvolverNode[] = [];
  readonly delays: MockDelayNode[] = [];
  readonly compressors: MockDynamicsCompressorNode[] = [];
  readonly streamDestinations: MockMediaStreamAudioDestinationNode[] = [];
  includeMediaStreamDestination = true;

  resume = vi.fn((): Promise<void> => {
    this.state = 'running';
    this.onstatechange?.();
    return Promise.resolve();
  });

  close = vi.fn((): Promise<void> => {
    this.state = 'closed';
    this.onstatechange?.();
    return Promise.resolve();
  });

  createGain = vi.fn((): GainNode => {
    const node = new MockGainNode();
    this.gains.push(node);
    return node as unknown as GainNode;
  });

  createBiquadFilter = vi.fn((): BiquadFilterNode => {
    const node = new MockBiquadFilterNode();
    this.filters.push(node);
    return node as unknown as BiquadFilterNode;
  });

  createOscillator = vi.fn((): OscillatorNode => {
    const node = new MockOscillatorNode();
    this.oscillators.push(node);
    return node as unknown as OscillatorNode;
  });

  createConvolver = vi.fn((): ConvolverNode => {
    const node = new MockConvolverNode();
    this.convolvers.push(node);
    return node as unknown as ConvolverNode;
  });

  createDelay = vi.fn((_maxDelayTime?: number): DelayNode => {
    const node = new MockDelayNode();
    this.delays.push(node);
    return node as unknown as DelayNode;
  });

  createDynamicsCompressor = vi.fn((): DynamicsCompressorNode => {
    const node = new MockDynamicsCompressorNode();
    this.compressors.push(node);
    return node as unknown as DynamicsCompressorNode;
  });

  createBuffer = vi.fn(
    (numberOfChannels: number, length: number, sampleRate: number): AudioBuffer => {
      return new MockAudioBuffer(
        numberOfChannels,
        length,
        sampleRate,
      ) as unknown as AudioBuffer;
    },
  );

  createMediaStreamDestination(): MediaStreamAudioDestinationNode {
    const node = new MockMediaStreamAudioDestinationNode();
    this.streamDestinations.push(node);
    return node as unknown as MediaStreamAudioDestinationNode;
  }

  simulateStateChange(nextState: AudioContextState | 'interrupted'): void {
    this.state = nextState;
    this.onstatechange?.();
  }
}

function makePluck(overrides: Partial<Parameters<typeof createPluckEvent>[0]> = {}) {
  return createPluckEvent({
    timestampMs: 100,
    stringId: 'string-01',
    note: 'A4',
    frequencyHz: 440,
    velocity: 0.75,
    handedness: 'right',
    fingerId: 'index',
    confidence: 0.95,
    source: 'demo',
    ...overrides,
  });
}

describe('PresetRegistry', () => {
  it('registers all 4 SoundPresetId entries with safe bounded parameters', () => {
    const expectedIds: readonly SoundPresetId[] = [
      'ethereal-harp',
      'glass-synth',
      'deep-resonance',
      'atmosphere',
    ];

    expect(SOUND_PRESET_LIST).toHaveLength(expectedIds.length);

    for (const id of expectedIds) {
      expect(isSoundPresetId(id)).toBe(true);
      const preset = getSoundPreset(id);
      expect(preset).toBe(SOUND_PRESETS[id]);
      expect(preset.partials.length).toBeGreaterThanOrEqual(3);
      expect(preset.baseGain).toBeGreaterThan(0);
      expect(preset.baseGain).toBeLessThanOrEqual(0.5);
      expect(preset.defaultReverbSend).toBeGreaterThanOrEqual(0);
      expect(preset.defaultReverbSend).toBeLessThanOrEqual(1);
      expect(preset.defaultDelaySend).toBeGreaterThanOrEqual(0);
      expect(preset.defaultDelaySend).toBeLessThanOrEqual(1);
      expect(preset.envelope.attackSec).toBeGreaterThan(0);
      expect(preset.envelope.releaseSec).toBeGreaterThan(0);
      expect(preset.filter.baseCutoffHz).toBeGreaterThan(0);
    }

    expect(isSoundPresetId('unknown-preset')).toBe(false);
  });
});

describe('AudioEngine', () => {
  it('does NOT construct AudioContext before unlock() and ignores pre-unlock plucks', () => {
    const createCtx = vi.fn(() => new MockAudioContext() as unknown as AudioContext);
    const bus = new PluckEventBus();
    const engine = new AudioEngine({ createAudioContext: createCtx });
    engine.connectBus(bus);

    expect(engine.status).toBe('locked');
    expect(createCtx).not.toHaveBeenCalled();

    engine.setPreset('glass-synth');
    engine.setMasterVolume(0.6);
    engine.setReverbAmount(0.4);
    engine.setDelayAmount(0.2);

    const triggered = engine.triggerPluck(makePluck());
    bus.emit(makePluck());

    expect(triggered).toBe(false);
    expect(engine.activeVoiceCount).toBe(0);
    expect(createCtx).not.toHaveBeenCalled();
    expect(engine.getRecordingStream()).toBeNull();

    engine.dispose();
  });

  it('reports unsupported cleanly when Web Audio API is unavailable', async () => {
    const originalAudioContext = window.AudioContext;
    const winWithWebkit = window as Window & { webkitAudioContext?: unknown };
    const originalWebkit = winWithWebkit.webkitAudioContext;

    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: undefined,
    });
    Object.defineProperty(window, 'webkitAudioContext', {
      configurable: true,
      value: undefined,
    });

    try {
      const engine = new AudioEngine();
      expect(engine.status).toBe('unsupported');
      await expect(engine.unlock()).resolves.toBe(false);
      expect(engine.status).toBe('unsupported');
      engine.dispose();
    } finally {
      Object.defineProperty(window, 'AudioContext', {
        configurable: true,
        value: originalAudioContext,
      });
      Object.defineProperty(window, 'webkitAudioContext', {
        configurable: true,
        value: originalWebkit,
      });
    }
  });

  it('unlocks on gesture, triggers expected frequencies and velocity-scaled gains', async () => {
    const mockCtx = new MockAudioContext();
    const statuses: AudioStatus[] = [];
    const bus = new PluckEventBus();

    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
      initialPreset: 'ethereal-harp',
    });
    engine.subscribeStatus((status) => {
      statuses.push(status);
    });
    engine.connectBus(bus);

    const unlocked = await engine.unlock();
    expect(unlocked).toBe(true);
    expect(engine.status).toBe('ready');
    expect(statuses).toEqual(['ready']);
    expect(mockCtx.resume).toHaveBeenCalledTimes(1);
    expect(mockCtx.convolvers).toHaveLength(1);
    expect(mockCtx.convolvers[0]?.buffer).not.toBeNull();
    expect(mockCtx.compressors).toHaveLength(1);
    expect(mockCtx.delays).toHaveLength(1);

    // Soft pluck via bus
    bus.emit(makePluck({ frequencyHz: 220, velocity: 0.15 }));
    const softOscCount = getSoundPreset('ethereal-harp').partials.length;
    expect(mockCtx.oscillators).toHaveLength(softOscCount);
    expect(mockCtx.oscillators[0]?.frequency.value).toBeCloseTo(220, 4);
    expect(mockCtx.oscillators[1]?.frequency.value).toBeCloseTo(440, 4);
    expect(mockCtx.oscillators[2]?.frequency.value).toBeCloseTo(660, 4);

    // Voice gain nodes are added after the 6 graph gains (voiceBus, dry, reverbSend, delaySend, delayFeedback, master)
    const softVoiceGain = mockCtx.gains[6];
    const softPeak = softVoiceGain?.gain.history.find(
      (entry) => entry.method === 'linearRampToValueAtTime',
    )?.value;

    // Loud pluck directly
    const triggeredLoud = engine.triggerPluck(
      makePluck({ frequencyHz: 440, velocity: 0.95 }),
    );
    expect(triggeredLoud).toBe(true);
    expect(engine.activeVoiceCount).toBe(2);

    // Each ethereal-harp voice creates 1 voiceGain + 3 partialGains = 4 GainNodes
    const loudVoiceGain = mockCtx.gains[10];
    const loudPeak = loudVoiceGain?.gain.history.find(
      (entry) => entry.method === 'linearRampToValueAtTime',
    )?.value;

    expect(softPeak).toBeDefined();
    expect(loudPeak).toBeDefined();
    expect(loudPeak ?? 0).toBeGreaterThan(softPeak ?? 1);

    // Simulate primary oscillator ended callback cleaning up a voice
    mockCtx.oscillators[0]?.onended?.();
    expect(engine.activeVoiceCount).toBe(1);

    engine.dispose();
  });

  it('caps polyphony on rapid plucks and gracefully fades oldest voices without throwing', async () => {
    const mockCtx = new MockAudioContext();
    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
      maxVoices: 4,
    });
    await engine.unlock();

    for (let i = 0; i < 10; i += 1) {
      mockCtx.currentTime += 0.01;
      const ok = engine.triggerPluck(
        makePluck({
          stringId: `string-${String(i + 1)}`,
          frequencyHz: 261.63 + i * 25,
          velocity: 0.8,
        }),
      );
      expect(ok).toBe(true);
      expect(engine.activeVoiceCount).toBeLessThanOrEqual(4);
    }

    expect(engine.activeVoiceCount).toBe(4);
    // First voice's gain should have been faded out via cancelScheduledValues + setTargetAtTime
    const firstVoiceGain = mockCtx.gains[6];
    expect(firstVoiceGain?.gain.cancelScheduledValues).toHaveBeenCalled();
    expect(
      firstVoiceGain?.gain.history.some(
        (entry) => entry.method === 'setTargetAtTime' && entry.value === 0.0001,
      ),
    ).toBe(true);

    engine.dispose();
  });

  it('switches across all 4 presets mid-play and clamps bounded effect/master controls smoothly', async () => {
    const mockCtx = new MockAudioContext();
    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    await engine.unlock();

    const presets: readonly SoundPresetId[] = [
      'ethereal-harp',
      'glass-synth',
      'deep-resonance',
      'atmosphere',
    ];

    for (const presetId of presets) {
      engine.setPreset(presetId);
      expect(engine.presetId).toBe(presetId);
      expect(engine.triggerPluck(makePluck({ frequencyHz: 329.63 }))).toBe(true);
    }

    // All 4 voices remain active without abrupt leaks or kills when switching presets
    expect(engine.activeVoiceCount).toBe(4);

    // Graph gain node order:
    // 0: voiceBus, 1: dryGain, 2: reverbSendGain, 3: delaySendGain, 4: delayFeedbackGain, 5: masterGain
    const reverbSendGain = mockCtx.gains[2];
    const delaySendGain = mockCtx.gains[3];
    const delayFeedbackGain = mockCtx.gains[4];
    const masterGain = mockCtx.gains[5];

    expect(delayFeedbackGain?.gain.value ?? 1).toBeLessThanOrEqual(MAX_DELAY_FEEDBACK);
    // Delay path includes a lowpass filter so feedback stays warm and bounded
    expect(mockCtx.filters[0]?.type).toBe('lowpass');

    engine.setMasterVolume(1.8);
    expect(masterGain?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      1,
      expect.any(Number),
      expect.any(Number),
    );

    engine.setMasterVolume(-0.4);
    expect(masterGain?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );

    engine.setReverbAmount(1.5);
    expect(reverbSendGain?.gain.value ?? -1).toBeLessThanOrEqual(1);
    engine.setReverbAmount(0);
    expect(reverbSendGain?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );

    engine.setDelayAmount(Number.NaN);
    expect(delaySendGain?.gain.setTargetAtTime).toHaveBeenLastCalledWith(
      0,
      expect.any(Number),
      expect.any(Number),
    );

    engine.dispose();
  });

  it('tracks suspended/interrupted context state and recovers cleanly', async () => {
    const mockCtx = new MockAudioContext();
    const statuses: AudioStatus[] = [];
    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    engine.subscribeStatus((status) => {
      statuses.push(status);
    });

    // suspendRecovery before unlock must NOT construct AudioContext
    await expect(engine.suspendRecovery()).resolves.toBe(false);
    expect(engine.status).toBe('locked');

    await engine.unlock();
    expect(engine.status).toBe('ready');

    mockCtx.simulateStateChange('suspended');
    expect(engine.status).toBe('suspended');
    expect(engine.triggerPluck(makePluck())).toBe(false);

    const recovered = await engine.suspendRecovery();
    expect(recovered).toBe(true);
    expect(engine.status).toBe('ready');
    expect(statuses).toEqual(['ready', 'suspended', 'ready']);

    // Also verify Safari 'interrupted' state transitions cleanly
    mockCtx.simulateStateChange('interrupted');
    expect(engine.status).toBe('suspended');
    await expect(engine.unlock()).resolves.toBe(true);
    expect(engine.status).toBe('ready');

    engine.dispose();
  });

  it('exposes MediaStreamAudioDestinationNode tap when supported and cleans up on dispose()', async () => {
    const mockCtx = new MockAudioContext();
    const bus = new PluckEventBus();
    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    engine.connectBus(bus);

    await engine.unlock();
    const stream = engine.getRecordingStream();
    expect(stream).not.toBeNull();
    expect(mockCtx.streamDestinations).toHaveLength(1);
    expect(mockCtx.compressors[0]?.connections).toContain(mockCtx.destination);
    expect(mockCtx.compressors[0]?.connections).toContain(mockCtx.streamDestinations[0]);

    engine.triggerPluck(makePluck());
    expect(engine.activeVoiceCount).toBe(1);
    expect(bus.listenerCount).toBe(1);

    engine.dispose();
    // Idempotent second dispose
    engine.dispose();

    expect(mockCtx.close).toHaveBeenCalledTimes(1);
    expect(bus.listenerCount).toBe(0);
    expect(engine.activeVoiceCount).toBe(0);
    expect(engine.getRecordingStream()).toBeNull();
    expect(engine.triggerPluck(makePluck())).toBe(false);
    await expect(engine.unlock()).resolves.toBe(false);
  });

  it('handles environments where createMediaStreamDestination is unavailable', async () => {
    const mockCtx = new MockAudioContext();
    const partialCtx = mockCtx as unknown as {
      createMediaStreamDestination?: () => MediaStreamAudioDestinationNode;
    };
    partialCtx.createMediaStreamDestination = undefined;

    const engine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    await engine.unlock();

    expect(engine.status).toBe('ready');
    expect(engine.getRecordingStream()).toBeNull();
    expect(engine.triggerPluck(makePluck())).toBe(true);

    engine.dispose();
  });
});
