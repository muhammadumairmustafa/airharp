import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { GuitarRoute } from '@/app/routes/GuitarRoute';
import { AppProvider } from '@/app/state/AppStateContext';
import { AudioEngine } from '@/audio/AudioEngine';
import { CameraService } from '@/camera/CameraService';
import { TopBar } from '@/components/controls/TopBar';
import { PluckEventBus, type PluckEvent } from '@/instrument/PluckEvent';
import { AirharpDatabase, createMemoryIdbFactory } from '@/storage/database';
import { DemoTracker } from '@/vision/DemoTracker';
import { HandLandmarkerService } from '@/vision/HandLandmarkerService';

function createStubAudioContext() {
  const param = () => ({
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });
  const node = () => ({
    connect: vi.fn((d: unknown) => d),
    disconnect: vi.fn(),
  });

  return {
    state: 'running' as AudioContextState,
    currentTime: 0.5,
    sampleRate: 48000,
    destination: node(),
    onstatechange: null as (() => void) | null,
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain: vi.fn(() => ({ ...node(), gain: param() })),
    createBiquadFilter: vi.fn(() => ({
      ...node(),
      type: 'lowpass',
      frequency: param(),
      Q: param(),
    })),
    createOscillator: vi.fn(() => ({
      ...node(),
      type: 'sine',
      frequency: param(),
      detune: param(),
      onended: null,
      start: vi.fn(),
      stop: vi.fn(),
    })),
    createConvolver: vi.fn(() => ({ ...node(), buffer: null })),
    createDelay: vi.fn(() => ({ ...node(), delayTime: param() })),
    createDynamicsCompressor: vi.fn(() => ({
      ...node(),
      threshold: param(),
      knee: param(),
      ratio: param(),
      attack: param(),
      release: param(),
    })),
    createBuffer: vi.fn((channels: number, length: number) => ({
      numberOfChannels: channels,
      length,
      getChannelData: () => new Float32Array(length),
    })),
    createMediaStreamDestination: vi.fn(() => ({
      ...node(),
      stream: { id: 'mock-stream' } as unknown as MediaStream,
    })),
  } as unknown as AudioContext;
}

describe('Air Guitar Route & AR Video Overlay', () => {
  const originalGetContextDesc = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'getContext',
  );

  beforeEach(() => {
    window.location.hash = '#/';
    const ctx2d = {
      clearRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      roundRect: vi.fn(),
      stroke: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 32 })),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn((id: string) => (id === '2d' ? ctx2d : null)),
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
    vi.restoreAllMocks();
  });

  it('navigates from Landing page to Air Guitar route cleanly', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /play air guitar/i }));

    expect(window.location.hash).toBe('#/guitar');
    expect(
      screen.getByRole('heading', { name: /choose your spatial input/i }),
    ).toBeInTheDocument();
  });

  it('allows dragging to create a guitar string, strumming it for guitar audio, and undoing/clearing', async () => {
    window.location.hash = '#/guitar';
    const user = userEvent.setup();
    const audioEngine = new AudioEngine({
      createAudioContext: () => createStubAudioContext(),
    });
    const pluckBus = new PluckEventBus();
    const emitted: PluckEvent[] = [];
    pluckBus.subscribe((ev) => {
      emitted.push(ev);
    });
    const db = new AirharpDatabase({ idbFactory: createMemoryIdbFactory() });
    const cameraService = new CameraService({
      getMediaDevices: () =>
        ({
          getUserMedia: vi.fn(),
          enumerateDevices: vi.fn(() => Promise.resolve([])),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaDevices,
      isSecureContext: () => true,
    });

    render(
      <AppProvider pluckBus={pluckBus} audioEngine={audioEngine} database={db}>
        <TopBar />
        <GuitarRoute
          cameraService={cameraService}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={new DemoTracker()}
        />
      </AppProvider>,
    );

    await user.click(screen.getByRole('button', { name: /try demo/i }));
    await waitFor(() => {
      expect(audioEngine.status).toBe('ready');
    });
    expect(audioEngine.presetId).toBe('acoustic-guitar');

    const viewport = screen.getByRole('region', {
      name: /air guitar live video and string canvas/i,
    });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1000,
      bottom: 500,
      width: 1000,
      height: 500,
      toJSON: () => ({}),
    });

    let clockMs = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => clockMs);

    // Drag across y=0.50 (y=250) from x=250 to x=750 to place a custom guitar string
    fireEvent.mouseDown(viewport, { clientX: 250, clientY: 250 });
    fireEvent.mouseMove(viewport, { clientX: 750, clientY: 250 });
    fireEvent.mouseUp(viewport, { clientX: 750, clientY: 250 });

    expect(screen.getByText(/1 custom string/i)).toBeInTheDocument();

    // Advance past creation grace period (320ms) and swipe pointer vertically across y=250
    clockMs = 1500;
    fireEvent.mouseMove(viewport, { clientX: 500, clientY: 180 });
    clockMs = 1540;
    fireEvent.mouseMove(viewport, { clientX: 500, clientY: 320 });

    expect(emitted).toHaveLength(1);
    expect(audioEngine.activeVoiceCount).toBe(1);

    // Undo removes the string
    await user.click(screen.getByRole('button', { name: /undo string/i }));
    expect(screen.getByText(/0 custom strings/i)).toBeInTheDocument();

    audioEngine.dispose();
    db.close();
  });
});
