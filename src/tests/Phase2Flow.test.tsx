import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProvider } from '@/app/state/AppStateContext';
import { InstrumentRoute } from '@/app/routes/InstrumentRoute';
import { CameraService } from '@/camera/CameraService';
import { TopBar } from '@/components/controls/TopBar';
import { StatusPanel } from '@/components/overlays/StatusPanel';
import { PluckEventBus, type PluckEvent } from '@/instrument/PluckEvent';
import { buildStringLayout } from '@/instrument/StringLayout';
import { DemoTracker } from '@/vision/DemoTracker';
import { HandLandmarkerService } from '@/vision/HandLandmarkerService';
import {
  extractFingertips,
  HAND_LANDMARK_COUNT,
  type TrackingFrame,
} from '@/vision/landmarkTypes';

interface MockTrack {
  kind: string;
  readyState: MediaStreamTrackState;
  stop: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  getSettings: () => MediaTrackSettings;
}

function createFakeStream(deviceId = 'cam-1'): {
  stream: MediaStream;
  track: MockTrack;
} {
  const track: MockTrack = {
    kind: 'video',
    readyState: 'live',
    stop: vi.fn(() => {
      track.readyState = 'ended';
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getSettings: () => ({ deviceId }),
  };

  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  } as unknown as MediaStream;

  return { stream, track };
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

function createCameraFrameAtIndexX(indexX: number, timestampMs: number): TrackingFrame {
  const landmarks = Array.from({ length: HAND_LANDMARK_COUNT }, (_, idx) => {
    if (idx === 8) {
      return { x: indexX, y: 0.5, z: -0.02, visibility: 0.99 };
    }
    return { x: 0.04, y: 0.92, z: 0, visibility: 0.95 };
  });

  return {
    timestampMs,
    hands: [
      {
        id: 'hand-0',
        handedness: 'right',
        confidence: 0.96,
        landmarks,
        fingertips: extractFingertips(landmarks),
      },
    ],
    inferenceMs: 6.2,
    source: 'camera',
    mirroredX: true,
  };
}

describe('AIRHARP Phase 2 Debug String Plane & Gesture Integration', () => {
  const originalIsSecureContext = window.isSecureContext;
  const originalMediaDevicesDesc = Object.getOwnPropertyDescriptor(
    navigator,
    'mediaDevices',
  );
  const originalGetContextDesc = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    'getContext',
  );
  const originalPlayDesc = Object.getOwnPropertyDescriptor(
    HTMLMediaElement.prototype,
    'play',
  );
  const originalRafDesc = Object.getOwnPropertyDescriptor(
    window,
    'requestAnimationFrame',
  );
  const originalCancelRafDesc = Object.getOwnPropertyDescriptor(
    window,
    'cancelAnimationFrame',
  );

  let mockCtx2d: ReturnType<typeof createMock2DContext>;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  let nextRafId: number;

  beforeEach(() => {
    window.location.hash = '#/instrument';
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(),
        enumerateDevices: vi.fn(() => Promise.resolve([])),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    mockCtx2d = createMock2DContext();
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn((contextId: string) => (contextId === '2d' ? mockCtx2d : null)),
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', {
      configurable: true,
      value: vi.fn(() => Promise.resolve()),
    });

    rafQueue = [];
    nextRafId = 1;
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    window.cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue = rafQueue.filter((entry) => entry.id !== id);
    });
  });

  afterEach(() => {
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: originalIsSecureContext,
    });
    if (originalMediaDevicesDesc) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevicesDesc);
    } else {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
    if (originalGetContextDesc) {
      Object.defineProperty(
        HTMLCanvasElement.prototype,
        'getContext',
        originalGetContextDesc,
      );
    }
    if (originalPlayDesc) {
      Object.defineProperty(HTMLMediaElement.prototype, 'play', originalPlayDesc);
    }
    if (originalRafDesc) {
      Object.defineProperty(window, 'requestAnimationFrame', originalRafDesc);
    }
    if (originalCancelRafDesc) {
      Object.defineProperty(window, 'cancelAnimationFrame', originalCancelRafDesc);
    }
    vi.restoreAllMocks();
  });

  function createCameraDeps(mediaDevicesOverride?: Partial<MediaDevices>) {
    const mediaDevices = {
      getUserMedia: vi.fn(),
      enumerateDevices: vi.fn(() => Promise.resolve([])),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      ...mediaDevicesOverride,
    } as unknown as MediaDevices;

    return new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => true,
    });
  }

  it('emits one typed PluckEvent when Demo pointer crosses a string, updates readout, and ignores hover/jitter', async () => {
    const user = userEvent.setup();
    const pluckBus = new PluckEventBus();
    const emitted: PluckEvent[] = [];
    pluckBus.subscribe((event) => {
      emitted.push(event);
    });

    const demoTracker = new DemoTracker();
    const cameraService = createCameraDeps();

    render(
      <AppProvider pluckBus={pluckBus}>
        <TopBar />
        <InstrumentRoute
          cameraService={cameraService}
          createHandLandmarkerService={() => new HandLandmarkerService()}
          demoTracker={demoTracker}
        />
        <StatusPanel />
      </AppProvider>,
    );

    await user.click(screen.getByRole('button', { name: /try demo/i }));

    // Debug string plane renders crisp string labels like S01 C4 on Demo stage entry
    expect(mockCtx2d.fillText).toHaveBeenCalledWith(
      'S01 C4',
      expect.any(Number),
      expect.any(Number),
    );

    const stage = screen.getByRole('region', {
      name: /simulated demo fingertip stage/i,
    });
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 500,
      right: 1000,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    const strings = buildStringLayout();
    const firstString = strings[0];
    expect(firstString).toBeDefined();
    if (!firstString) {
      return;
    }

    let clockMs = 100;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clockMs);

    // Move left of string-01 without crossing
    fireEvent.mouseMove(stage, { clientX: 80, clientY: 250 });
    expect(emitted).toHaveLength(0);

    // Cross string-01 (x = 0.12) cleanly to x = 0.15
    clockMs = 132;
    fireEvent.mouseMove(stage, { clientX: 150, clientY: 250 });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      stringId: firstString.stringId,
      note: firstString.note,
      source: 'demo',
      fingerId: 'pointer',
      handedness: 'unknown',
    });
    expect(emitted[0]?.velocity).toBeGreaterThanOrEqual(0.12);
    expect(emitted[0]?.velocity).toBeLessThanOrEqual(1);

    // Last-pluck readout in instrument rail and telemetry update without faking audio
    const railReadout = screen.getByLabelText(/last pluck readout/i);
    expect(railReadout).toHaveTextContent(firstString.stringId);
    expect(railReadout).toHaveTextContent(firstString.note);
    expect(railReadout).toHaveTextContent('demo');
    expect(screen.getByText(/plucks: 1/i)).toBeInTheDocument();

    // Hovering / jitter near the string without crossing or clearing hysteresis does not burst
    const jitterPositions = [148, 152, 146, 125, 118, 124, 119, 123];
    for (const clientX of jitterPositions) {
      clockMs += 16;
      fireEvent.mouseMove(stage, { clientX, clientY: 250 });
    }
    expect(emitted).toHaveLength(1);

    // Exiting and re-entering demo resets GestureEngine so jumping across strings doesn't emit a stale pluck
    await user.click(screen.getByRole('button', { name: /exit demo/i }));
    await user.click(screen.getByRole('button', { name: /try demo/i }));
    const stageAfterReenter = screen.getByRole('region', {
      name: /simulated demo fingertip stage/i,
    });
    vi.spyOn(stageAfterReenter, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 1000,
      height: 500,
      right: 1000,
      bottom: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    clockMs += 20;
    fireEvent.mouseMove(stageAfterReenter, { clientX: 800, clientY: 250 });
    expect(emitted).toHaveLength(1);

    nowSpy.mockRestore();
  });

  it('processes Camera mode TrackingFrame sequences across a string and updates TopBar on unavailable camera', async () => {
    const user = userEvent.setup();
    const { stream } = createFakeStream('cam-1');
    const notFoundError = Object.assign(new Error('No camera'), {
      name: 'NotFoundError',
    });

    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(notFoundError)
      .mockResolvedValueOnce(stream);

    const cameraService = createCameraDeps({ getUserMedia });

    const landmarker = new HandLandmarkerService({ mirrorX: true });
    vi.spyOn(landmarker, 'initialize').mockResolvedValue();

    let frameIdx = 0;
    const xSequence = [0.06, 0.08, 0.17];
    vi.spyOn(landmarker, 'detectForVideo').mockImplementation((_video, ts) => {
      const nextX = xSequence[Math.min(frameIdx, xSequence.length - 1)] ?? 0.17;
      frameIdx += 1;
      return createCameraFrameAtIndexX(nextX, ts ?? 100);
    });

    const pluckBus = new PluckEventBus();
    const emitted: PluckEvent[] = [];
    pluckBus.subscribe((event) => {
      emitted.push(event);
    });

    render(
      <AppProvider pluckBus={pluckBus}>
        <TopBar />
        <InstrumentRoute
          cameraService={cameraService}
          createHandLandmarkerService={() => landmarker}
        />
        <StatusPanel />
      </AppProvider>,
    );

    // Unavailable camera updates TopBar summary clearly without colliding with overlay heading
    await user.click(screen.getByRole('button', { name: /enable camera/i }));
    expect(await screen.findByText('Camera unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /no camera/i })).toBeInTheDocument();

    // Retry camera succeeds and draws debug string plane + processes TrackingFrames
    await user.click(screen.getByRole('button', { name: /retry camera/i }));
    expect(await screen.findByText(/camera tracking live/i)).toBeInTheDocument();
    expect(mockCtx2d.fillText).toHaveBeenCalledWith(
      'S01 C4',
      expect.any(Number),
      expect.any(Number),
    );

    const videoEl = screen.getByLabelText(/mirrored local webcam preview/i);
    Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, get: () => 480 });

    let clockMs = 200;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => clockMs);

    for (const stepMs of [200, 240, 280]) {
      clockMs = stepMs;
      act(() => {
        const next = rafQueue.shift();
        next?.cb(stepMs);
      });
    }

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      stringId: 'string-01',
      note: 'C4',
      source: 'camera',
      fingerId: 'index',
      handedness: 'right',
    });

    const railReadout = screen.getByLabelText(/last pluck readout/i);
    expect(railReadout).toHaveTextContent('string-01');
    expect(railReadout).toHaveTextContent('C4');
    expect(railReadout).toHaveTextContent('camera');
    expect(screen.getByText(/plucks: 1/i)).toBeInTheDocument();

    nowSpy.mockRestore();
  });
});
