import { StrictMode } from 'react';
import { Midi } from '@tonejs/midi';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstrumentRoute } from '@/app/routes/InstrumentRoute';
import { AppProvider } from '@/app/state/AppStateContext';
import { AudioEngine } from '@/audio/AudioEngine';
import { CameraService } from '@/camera/CameraService';
import { TopBar } from '@/components/controls/TopBar';
import { StatusPanel } from '@/components/overlays/StatusPanel';
import { PluckEventBus, type PluckEvent } from '@/instrument/PluckEvent';
import {
  AudioCapture,
  type MediaRecorderConstructorLike,
} from '@/recording/AudioCapture';
import { AirharpDatabase, createMemoryIdbFactory } from '@/storage/database';
import { DemoTracker } from '@/vision/DemoTracker';
import { HandLandmarkerService } from '@/vision/HandLandmarkerService';
import type { WebGLRendererFactory } from '@/visuals/InstrumentScene';

class MockAudioParam {
  value = 0;
  setValueAtTime = vi.fn((value: number) => {
    this.value = value;
    return this as unknown as AudioParam;
  });
  linearRampToValueAtTime = vi.fn((value: number) => {
    this.value = value;
    return this as unknown as AudioParam;
  });
  setTargetAtTime = vi.fn((value: number) => {
    this.value = value;
    return this as unknown as AudioParam;
  });
  cancelScheduledValues = vi.fn(() => this as unknown as AudioParam);
}

class MockAudioNode {
  connect = vi.fn((dest: unknown) => dest);
  disconnect = vi.fn();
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
  start = vi.fn();
  stop = vi.fn();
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

class MockMediaStreamDestination extends MockAudioNode {
  readonly stream = { id: 'mock-rec-stream', active: true } as unknown as MediaStream;
}

class MockAudioContext {
  state: AudioContextState | 'interrupted' = 'suspended';
  currentTime = 0.5;
  sampleRate = 48000;
  readonly destination = new MockAudioNode();
  onstatechange: (() => void) | null = null;

  readonly gains: MockGainNode[] = [];
  readonly oscillators: MockOscillatorNode[] = [];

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

  createBiquadFilter = vi.fn(
    () => new MockBiquadFilterNode() as unknown as BiquadFilterNode,
  );

  createOscillator = vi.fn((): OscillatorNode => {
    const osc = new MockOscillatorNode();
    this.oscillators.push(osc);
    return osc as unknown as OscillatorNode;
  });

  createConvolver = vi.fn(() => new MockConvolverNode() as unknown as ConvolverNode);
  createDelay = vi.fn(() => new MockDelayNode() as unknown as DelayNode);
  createDynamicsCompressor = vi.fn(
    () => new MockDynamicsCompressorNode() as unknown as DynamicsCompressorNode,
  );
  createBuffer = vi.fn((channels: number, length: number, sampleRate: number) => {
    const buffers = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (idx: number) => buffers[idx] ?? new Float32Array(length),
    } as unknown as AudioBuffer;
  });

  createMediaStreamDestination = vi.fn(
    () => new MockMediaStreamDestination() as unknown as MediaStreamAudioDestinationNode,
  );

  simulateStateChange(nextState: AudioContextState | 'interrupted'): void {
    this.state = nextState;
    this.onstatechange?.();
  }
}

function createMock2DContext() {
  return {
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 42 })),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    font: '',
  };
}

function createMockWebGLRenderer() {
  const setPixelRatio = vi.fn();
  const setSize = vi.fn();
  const setClearColor = vi.fn();
  const renderFn = vi.fn();
  const dispose = vi.fn();
  const renderer = {
    capabilities: { isWebGL2: true },
    info: { render: { calls: 4 } },
    setPixelRatio,
    setSize,
    setClearColor,
    render: renderFn,
    dispose,
  } as unknown as THREE.WebGLRenderer;

  return {
    renderer,
    setPixelRatio,
    setSize,
    setClearColor,
    render: renderFn,
    dispose,
  };
}

function createMockMediaRecorderClass(): MediaRecorderConstructorLike {
  class MockMediaRecorder {
    static isTypeSupported = (mimeType: string) => mimeType === 'audio/webm;codecs=opus';
    state: RecordingState = 'inactive';
    mimeType = 'audio/webm;codecs=opus';
    ondataavailable: ((event: BlobEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onstop: (() => void) | null = null;

    start = vi.fn(() => {
      this.state = 'recording';
    });

    stop = vi.fn(() => {
      this.state = 'inactive';
      const chunk = new Blob([new Uint8Array([1, 2, 3, 4])], { type: this.mimeType });
      this.ondataavailable?.({ data: chunk } as BlobEvent);
      this.onstop?.();
    });
  }

  return MockMediaRecorder as unknown as MediaRecorderConstructorLike;
}

function createStubCameraService() {
  const mediaDevices = {
    getUserMedia: vi.fn(),
    enumerateDevices: vi.fn(() => Promise.resolve([])),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as MediaDevices;

  return new CameraService({
    getMediaDevices: () => mediaDevices,
    isSecureContext: () => true,
  });
}

function readBlobAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('Expected ArrayBuffer from FileReader'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read blob bytes'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

describe('AIRHARP Phases 3–6 Studio Integration', () => {
  const originalGetContextDesc = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'getContext',
  );
  const originalRafDesc = Object.getOwnPropertyDescriptor(
    window,
    'requestAnimationFrame',
  );
  const originalCancelRafDesc = Object.getOwnPropertyDescriptor(
    window,
    'cancelAnimationFrame',
  );
  const originalAnchorClickDesc = Object.getOwnPropertyDescriptor(
    HTMLAnchorElement.prototype,
    'click',
  );

  let mockCtx2d: ReturnType<typeof createMock2DContext>;

  beforeEach(() => {
    window.location.hash = '#/instrument';
    mockCtx2d = createMock2DContext();

    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn((contextId: string) => (contextId === '2d' ? mockCtx2d : null)),
    });
    window.requestAnimationFrame = vi.fn(() => 1);
    window.cancelAnimationFrame = vi.fn();
    Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    if (originalGetContextDesc) {
      Object.defineProperty(
        HTMLCanvasElement.prototype,
        'getContext',
        originalGetContextDesc,
      );
    }
    if (originalRafDesc) {
      Object.defineProperty(window, 'requestAnimationFrame', originalRafDesc);
    }
    if (originalCancelRafDesc) {
      Object.defineProperty(window, 'cancelAnimationFrame', originalCancelRafDesc);
    }
    if (originalAnchorClickDesc) {
      Object.defineProperty(
        HTMLAnchorElement.prototype,
        'click',
        originalAnchorClickDesc,
      );
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('unlocks audio on user gesture, updates presets/scale/effects, recovers from suspension, and handles keyboard plucks', async () => {
    const user = userEvent.setup();
    const mockCtx = new MockAudioContext();
    const createAudioCtx = vi.fn(() => mockCtx as unknown as AudioContext);
    const audioEngine = new AudioEngine({ createAudioContext: createAudioCtx });
    const pluckBus = new PluckEventBus();
    const emitted: PluckEvent[] = [];
    pluckBus.subscribe((event) => {
      emitted.push(event);
    });
    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });

    render(
      <AppProvider pluckBus={pluckBus} audioEngine={audioEngine} database={db}>
        <TopBar />
        <InstrumentRoute
          cameraService={createStubCameraService()}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={new DemoTracker()}
        />
        <StatusPanel />
      </AppProvider>,
    );

    // AudioContext must never be constructed before an explicit user gesture
    expect(createAudioCtx).not.toHaveBeenCalled();
    expect(audioEngine.status).toBe('locked');

    await user.click(screen.getByRole('button', { name: /enable sound/i }));
    expect(createAudioCtx).toHaveBeenCalledTimes(1);
    expect(audioEngine.status).toBe('ready');
    expect(screen.getByText(/sound on/i)).toBeInTheDocument();

    // Open Sound panel and adjust preset, root, scale, strings, and effects
    await user.click(screen.getByRole('button', { name: /^sound$/i }));
    expect(screen.getByRole('dialog', { name: /sound & scale/i })).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText(/sound preset/i), 'glass-synth');
    expect(audioEngine.presetId).toBe('glass-synth');

    await user.selectOptions(screen.getByLabelText(/^root note$/i), 'D');
    await user.selectOptions(screen.getByLabelText(/^scale$/i), 'minor');

    const stringsSlider = screen.getByLabelText(/^strings$/i);
    fireEvent.change(stringsSlider, { target: { value: '10' } });
    expect(screen.getByText(/field: 10 strings · d minor/i)).toBeInTheDocument();

    const volumeSlider = screen.getByLabelText(/^master volume$/i);
    fireEvent.change(volumeSlider, { target: { value: '0.5' } });
    const reverbSlider = screen.getByLabelText(/^reverb$/i);
    fireEvent.change(reverbSlider, { target: { value: '0.6' } });
    const delaySlider = screen.getByLabelText(/^delay$/i);
    fireEvent.change(delaySlider, { target: { value: '0.3' } });

    // Key '1' inside a select must NOT pluck strings
    const scaleSelect = screen.getByLabelText(/^scale$/i);
    scaleSelect.focus();
    fireEvent.keyDown(scaleSelect, { key: '1' });
    expect(emitted).toHaveLength(0);

    // Escape closes the Sound panel and restores focus, then key '1' plucks D4
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(
      screen.queryByRole('dialog', { name: /sound & scale/i }),
    ).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: '1' });
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      stringId: 'string-01',
      note: 'D4',
      source: 'demo',
    });
    expect(audioEngine.activeVoiceCount).toBe(1);

    // Suspended audio context shows recovery prompt and resumes on user click
    act(() => {
      mockCtx.simulateStateChange('suspended');
    });
    expect(audioEngine.status).toBe('suspended');
    const resumeBtn = screen.getByRole('button', { name: /resume audio/i });
    await user.click(resumeBtn);
    expect(audioEngine.status).toBe('ready');

    audioEngine.dispose();
    db.close();
  }, 15000);

  it('switches visual presets and quality modes in WebGL2 mode, falls back cleanly on context loss, and completes calibration tutorial on pluck', async () => {
    const user = userEvent.setup();
    const mockWebGL = createMockWebGLRenderer();
    const rendererFactory: WebGLRendererFactory = () => mockWebGL.renderer;
    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });
    const pluckBus = new PluckEventBus();

    render(
      <AppProvider pluckBus={pluckBus} database={db}>
        <TopBar />
        <InstrumentRoute
          cameraService={createStubCameraService()}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={new DemoTracker()}
          rendererFactory={rendererFactory}
        />
        <StatusPanel />
      </AppProvider>,
    );

    expect(screen.getByText(/renderer: webgl2 active/i)).toBeInTheDocument();
    const webglCanvas = screen.getByLabelText(/airharp 3d virtual string instrument/i);
    expect(webglCanvas).not.toHaveClass('instrument-webgl-canvas--hidden');

    // Open Settings panel and change visual preset, quality mode, and hand mode
    await user.click(screen.getByRole('button', { name: /^settings$/i }));
    await user.selectOptions(screen.getByLabelText(/visual preset/i), 'ember');
    expect(mockWebGL.setClearColor).toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText(/quality mode/i), 'performance');
    expect(mockWebGL.setPixelRatio).toHaveBeenCalledWith(1);

    await user.selectOptions(screen.getByLabelText(/hand mode/i), 'two-hand');
    await user.click(screen.getByRole('button', { name: /close settings panel/i }));

    // Enter Demo mode and walk through CalibrationTutorial -> auto-completes on pluck
    await user.click(screen.getByRole('button', { name: /try demo/i }));
    expect(screen.getByText(/center your simulated fingertip/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /set center/i }));
    expect(screen.getByText(/pluck any string to begin/i)).toBeInTheDocument();

    // First pluck via keyboard '1' auto-completes tutorial
    fireEvent.keyDown(window, { key: '1' });
    expect(screen.queryByText(/pluck any string to begin/i)).not.toBeInTheDocument();

    // Reopen tutorial via Settings -> Recalibrate, then Skip & Dismiss
    await user.click(screen.getByRole('button', { name: /^settings$/i }));
    await user.click(screen.getByRole('button', { name: /recalibrate/i }));
    expect(screen.getByText(/center your simulated fingertip/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^skip$/i }));
    await user.click(screen.getByRole('button', { name: /dismiss/i }));

    // Simulate WebGL context loss -> 2D debug string-plane fallback activates with notice
    mockCtx2d.fillText.mockClear();
    act(() => {
      webglCanvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    });
    expect(screen.getByText(/renderer: webgl2 context lost/i)).toBeInTheDocument();
    expect(
      screen.getByText(/webgl2 context lost — using 2d string plane fallback/i),
    ).toBeInTheDocument();
    expect(mockCtx2d.fillText).toHaveBeenCalledWith(
      'S01 C4',
      expect.any(Number),
      expect.any(Number),
    );

    db.close();
  });

  it('supports full Record -> Save -> Replay -> Rename -> Export (MIDI, JSON, Audio) -> Delete workflow', async () => {
    const user = userEvent.setup();
    const mockCtx = new MockAudioContext();
    const audioEngine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    const audioCapture = new AudioCapture({
      mediaRecorderClass: createMockMediaRecorderClass(),
    });
    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });
    const pluckBus = new PluckEventBus();
    const playbackEvents: PluckEvent[] = [];
    pluckBus.subscribe((event) => {
      if (event.source === 'playback') {
        playbackEvents.push(event);
      }
    });

    const originalCreateObjectUrlDesc = Object.getOwnPropertyDescriptor(
      URL,
      'createObjectURL',
    );
    const originalRevokeObjectUrlDesc = Object.getOwnPropertyDescriptor(
      URL,
      'revokeObjectURL',
    );

    const createdUrls: Array<{ url: string; blob: Blob }> = [];
    const createObjectUrlSpy = vi.fn((blob: Blob | MediaSource) => {
      const url = `blob:airharp-test-${String(createdUrls.length + 1)}`;
      createdUrls.push({ url, blob: blob as Blob });
      return url;
    });
    const revokeObjectUrlSpy = vi.fn();

    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: createObjectUrlSpy,
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: revokeObjectUrlSpy,
    });

    try {
      render(
        <AppProvider
          pluckBus={pluckBus}
          audioEngine={audioEngine}
          database={db}
          audioCapture={audioCapture}
        >
          <TopBar />
          <InstrumentRoute
            cameraService={createStubCameraService()}
            createHandLandmarkerService={() => new HandLandmarkerService()}
            demoTracker={new DemoTracker()}
          />
          <StatusPanel />
        </AppProvider>,
      );

      // Wait for initial DB hydration, unlock sound, and enter Demo mode
      await user.click(screen.getByRole('button', { name: /enable sound/i }));
      await user.click(screen.getByRole('button', { name: /try demo/i }));

      // Start recording and pluck 3 notes
      await user.click(screen.getByRole('button', { name: /^record$/i }));
      expect(screen.getByText(/rec 00:/i)).toBeInTheDocument();

      fireEvent.keyDown(window, { key: '1' });
      fireEvent.keyDown(window, { key: '3' });
      fireEvent.keyDown(window, { key: '5' });
      expect(screen.getByText(/3 notes/i)).toBeInTheDocument();

      // Stop recording -> saved to IndexedDB and listed in Library
      await user.click(screen.getByRole('button', { name: /stop recording/i }));
      expect(
        await screen.findByRole('button', { name: /library \(1\)/i }),
      ).toBeInTheDocument();

      const storedRecords = await db.listRecordings();
      expect(storedRecords).toHaveLength(1);
      expect(storedRecords[0]?.events).toHaveLength(3);
      expect(storedRecords[0]?.audioBlob).toBeInstanceOf(Blob);

      // Open Library drawer
      await user.click(screen.getByRole('button', { name: /library \(1\)/i }));
      expect(
        screen.getByRole('dialog', { name: /recording library/i }),
      ).toBeInTheDocument();
      expect(screen.getByText(/3 plucks/i)).toBeInTheDocument();

      // Rename recording inline
      await user.click(screen.getByRole('button', { name: /rename/i }));
      const nameInput = screen.getByLabelText(/performance name/i);
      await user.clear(nameInput);
      await user.type(nameInput, 'Midnight Harp');
      await user.click(screen.getByRole('button', { name: /^save$/i }));
      expect(await screen.findByText('Midnight Harp')).toBeInTheDocument();

      const renamed = await db.listRecordings();
      expect(renamed[0]?.name).toBe('Midnight Harp');

      // Replay recording -> PLAYBACK transport badge and playback PluckEvents
      await user.click(screen.getByRole('button', { name: /^play$/i }));
      expect(screen.getByText('PLAYBACK')).toBeInTheDocument();
      await waitFor(() => {
        expect(playbackEvents.length).toBeGreaterThanOrEqual(3);
      });
      expect(playbackEvents.every((event) => event.source === 'playback')).toBe(true);

      await user.click(screen.getByRole('button', { name: /stop playback/i }));

      // Export MIDI, JSON, and Audio
      await user.click(screen.getByRole('button', { name: /export midi/i }));
      await user.click(screen.getByRole('button', { name: /export json/i }));
      await user.click(screen.getByRole('button', { name: /export audio/i }));

      expect(createObjectUrlSpy).toHaveBeenCalledTimes(3);
      const midiBlob = createdUrls[0]?.blob;
      expect(midiBlob?.type).toBe('audio/midi');
      if (midiBlob) {
        const bytes = new Uint8Array(await readBlobAsArrayBuffer(midiBlob));
        const parsedMidi = new Midi(bytes);
        expect(parsedMidi.tracks[0]?.notes).toHaveLength(3);
      }

      await waitFor(
        () => {
          expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(3);
        },
        { timeout: 1000 },
      );

      // Delete with inline confirmation
      await user.click(screen.getByRole('button', { name: /delete midnight harp/i }));
      await user.click(screen.getByRole('button', { name: /confirm delete/i }));
      await waitFor(async () => {
        expect(await db.listRecordings()).toHaveLength(0);
      });
      expect(screen.getByText(/no performances recorded yet/i)).toBeInTheDocument();

      audioEngine.dispose();
      db.close();
    } finally {
      if (originalCreateObjectUrlDesc) {
        Object.defineProperty(URL, 'createObjectURL', originalCreateObjectUrlDesc);
      } else {
        Reflect.deleteProperty(URL, 'createObjectURL');
      }
      if (originalRevokeObjectUrlDesc) {
        Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectUrlDesc);
      } else {
        Reflect.deleteProperty(URL, 'revokeObjectURL');
      }
    }
  });

  it('keeps the live instrument working when IndexedDB is unavailable or quota is exceeded', async () => {
    const user = userEvent.setup();
    const quotaDb = new AirharpDatabase({
      idbFactory: createMemoryIdbFactory({ simulateQuotaExceededOnPut: true }),
    });
    const pluckBus = new PluckEventBus();
    const emitted: PluckEvent[] = [];
    pluckBus.subscribe((event) => {
      emitted.push(event);
    });

    render(
      <AppProvider pluckBus={pluckBus} database={quotaDb}>
        <TopBar />
        <InstrumentRoute
          cameraService={createStubCameraService()}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={new DemoTracker()}
        />
        <StatusPanel />
      </AppProvider>,
    );

    // Record a short performance even when IndexedDB put throws QuotaExceededError
    await user.click(screen.getByRole('button', { name: /try demo/i }));
    await user.click(screen.getByRole('button', { name: /^record$/i }));
    fireEvent.keyDown(window, { key: '1' });
    expect(emitted).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: /stop recording/i }));
    await user.click(screen.getByRole('button', { name: /library/i }));

    // Storage notice surfaces quota error while keeping take exportable in session memory
    expect(await screen.findByText(/quota exceeded/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export midi/i })).toBeInTheDocument();

    // StatusPanel also reflects quota-exceeded storage status
    await user.click(screen.getByRole('button', { name: /system status/i }));
    expect(screen.getByText('quota-exceeded')).toBeInTheDocument();

    quotaDb.close();
  });

  it('unlocks audio immediately on Try demo user gesture so plucks are audible right away', async () => {
    const user = userEvent.setup();
    const mockCtx = new MockAudioContext();
    const audioEngine = new AudioEngine({
      createAudioContext: () => mockCtx as unknown as AudioContext,
    });
    const pluckBus = new PluckEventBus();
    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });

    render(
      <AppProvider pluckBus={pluckBus} audioEngine={audioEngine} database={db}>
        <TopBar />
        <InstrumentRoute
          cameraService={createStubCameraService()}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={new DemoTracker()}
        />
      </AppProvider>,
    );

    expect(audioEngine.status).toBe('locked');
    await user.click(screen.getByRole('button', { name: /try demo/i }));

    await waitFor(() => {
      expect(audioEngine.status).toBe('ready');
    });

    fireEvent.keyDown(window, { key: '1' });
    expect(audioEngine.activeVoiceCount).toBe(1);

    audioEngine.dispose();
    db.close();
  }, 15000);

  it('keeps owned AudioEngine unlockable inside React StrictMode', async () => {
    const user = userEvent.setup();
    const originalAudioContextDesc = Object.getOwnPropertyDescriptor(
      window,
      'AudioContext',
    );
    const mockCtx = new MockAudioContext();
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      writable: true,
      value: vi.fn(() => mockCtx as unknown as AudioContext),
    });

    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });

    try {
      render(
        <StrictMode>
          <AppProvider database={db}>
            <TopBar />
            <InstrumentRoute
              cameraService={createStubCameraService()}
              createHandLandmarkerService={() => new HandLandmarkerService()}
              demoTracker={new DemoTracker()}
            />
          </AppProvider>
        </StrictMode>,
      );

      await user.click(screen.getByRole('button', { name: /try demo/i }));

      expect(await screen.findByText(/sound on/i)).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: /turn on sound/i }),
      ).not.toBeInTheDocument();
    } finally {
      if (originalAudioContextDesc) {
        Object.defineProperty(window, 'AudioContext', originalAudioContextDesc);
      } else {
        delete (window as { AudioContext?: unknown }).AudioContext;
      }
      db.close();
    }
  }, 15000);
});
