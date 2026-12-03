import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';
import { InstrumentRoute } from '@/app/routes/InstrumentRoute';
import { AppProvider } from '@/app/state/AppStateContext';
import { TopBar } from '@/components/controls/TopBar';
import { StatusPanel } from '@/components/overlays/StatusPanel';
import { CameraService } from '@/camera/CameraService';
import { DemoTracker } from '@/vision/DemoTracker';
import {
  HandLandmarkerService,
  HandLandmarkerServiceError,
} from '@/vision/HandLandmarkerService';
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
    measureText: vi.fn(() => ({ width: 48 })),
    save: vi.fn(),
    restore: vi.fn(),
    setLineDash: vi.fn(),
    lineWidth: 1,
    strokeStyle: '',
    fillStyle: '',
    font: '',
  };
}

function createSampleCameraFrame(timestampMs = 100): TrackingFrame {
  const landmarks = Array.from({ length: HAND_LANDMARK_COUNT }, (_, idx) => ({
    x: 0.25 + idx * 0.015,
    y: 0.35 + (idx % 5) * 0.05,
    z: -0.02,
    visibility: 0.98,
  }));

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
    inferenceMs: 8.4,
    source: 'camera',
    mirroredX: true,
  };
}

describe('AIRHARP Phase 1 Camera & Tracking Flow', () => {
  const originalIsSecureContext = window.isSecureContext;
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

    mockCtx2d = createMock2DContext();
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn((contextId: string) => {
        if (contextId === '2d') {
          return mockCtx2d;
        }
        return null;
      }),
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

  function renderInstrumentWithDeps(deps: {
    cameraService: CameraService;
    createHandLandmarkerService: () => HandLandmarkerService;
    demoTracker?: DemoTracker;
  }) {
    return render(
      <AppProvider>
        <TopBar />
        <InstrumentRoute
          cameraService={deps.cameraService}
          createHandLandmarkerService={deps.createHandLandmarkerService}
          demoTracker={deps.demoTracker}
        />
        <StatusPanel />
      </AppProvider>,
    );
  }

  it('shows opt-in privacy gate before requesting camera and warns on insecure context', async () => {
    const getUserMedia = vi.fn();
    const mediaDevices = {
      getUserMedia,
      enumerateDevices: vi.fn(() => Promise.resolve([])),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaDevices;

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: mediaDevices,
    });

    window.location.hash = '#/';
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /enter instrument/i }));

    expect(
      screen.getByRole('heading', { name: /choose your spatial input/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/100% locally/i)).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();

    // Insecure context disables camera and explains HTTPS/localhost requirement
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: false,
    });

    const cameraService = new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => false,
    });
    const createLandmarker = vi.fn(() => new HandLandmarkerService());

    const { unmount } = render(
      <AppProvider>
        <InstrumentRoute
          cameraService={cameraService}
          createHandLandmarkerService={createLandmarker}
        />
      </AppProvider>,
    );

    const warnings = screen.getAllByRole('alert');
    expect(warnings.some((el) => /https or localhost/i.test(el.textContent))).toBe(true);
    const enableButtons = screen.getAllByRole('button', { name: /enable camera/i });
    expect(enableButtons[enableButtons.length - 1]).toBeDisabled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(createLandmarker).not.toHaveBeenCalled();
    unmount();
  });

  it('enables camera on click, runs inference loop, toggles landmarks, switches devices, and shuts down cleanly', async () => {
    const user = userEvent.setup();
    const { stream, track } = createFakeStream('cam-1');
    const { stream: stream2 } = createFakeStream('cam-2');

    const getUserMedia = vi
      .fn()
      .mockResolvedValueOnce(stream)
      .mockResolvedValueOnce(stream2);
    const enumerateDevices = vi.fn(() =>
      Promise.resolve([
        {
          kind: 'videoinput',
          deviceId: 'cam-1',
          label: 'Built-in Webcam',
          groupId: 'g1',
        },
        { kind: 'videoinput', deviceId: 'cam-2', label: 'USB Studio Cam', groupId: 'g2' },
      ]),
    );

    const mediaDevices = {
      getUserMedia,
      enumerateDevices,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaDevices;

    const cameraService = new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => true,
    });

    const landmarker = new HandLandmarkerService({ mirrorX: true });
    const initSpy = vi.spyOn(landmarker, 'initialize').mockResolvedValue();
    const detectSpy = vi
      .spyOn(landmarker, 'detectForVideo')
      .mockImplementation((_video, ts) => createSampleCameraFrame(ts));
    const disposeSpy = vi.spyOn(landmarker, 'dispose');

    renderInstrumentWithDeps({
      cameraService,
      createHandLandmarkerService: () => landmarker,
    });

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(initSpy).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /enable camera/i }));

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(initSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/camera tracking live/i)).toBeInTheDocument();

    const videoEl = screen.getByLabelText(/mirrored local webcam preview/i);
    expect(videoEl).toHaveClass('camera-video-feed');
    Object.defineProperty(videoEl, 'readyState', { configurable: true, get: () => 4 });
    Object.defineProperty(videoEl, 'videoWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(videoEl, 'videoHeight', { configurable: true, get: () => 480 });

    // Advance performance.now and trigger queued RAF tick
    const nowSpy = vi.spyOn(performance, 'now').mockReturnValue(250);
    act(() => {
      const next = rafQueue.shift();
      next?.cb(250);
    });

    expect(detectSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/hands: 1/i)).toBeInTheDocument();
    expect(mockCtx2d.stroke).toHaveBeenCalled();
    expect(mockCtx2d.arc).toHaveBeenCalled();

    // TopBar reflects live active tracking
    expect(screen.getByText(/tracking active/i)).toBeInTheDocument();

    // Multiple cameras expose device selector
    const deviceSelect = screen.getByLabelText(/camera device/i);
    await user.selectOptions(deviceSelect, 'cam-2');
    expect(getUserMedia).toHaveBeenCalledTimes(2);

    // Run a frame on the switched camera stream
    nowSpy.mockReturnValue(400);
    act(() => {
      const next = rafQueue.shift();
      next?.cb(400);
    });

    // Landmark toggle hides overlay and clears canvas
    mockCtx2d.arc.mockClear();
    mockCtx2d.clearRect.mockClear();
    const toggleBtn = screen.getByRole('button', { name: /hide landmarks/i });
    await user.click(toggleBtn);
    expect(screen.getByRole('button', { name: /show landmarks/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(mockCtx2d.clearRect).toHaveBeenCalled();
    expect(mockCtx2d.arc).not.toHaveBeenCalled();

    // Toggle back on restores landmark rendering
    await user.click(screen.getByRole('button', { name: /show landmarks/i }));
    expect(mockCtx2d.arc).toHaveBeenCalled();

    // Stop camera shuts down stream tracks, disposes landmarker, and returns to gate
    await user.click(screen.getByRole('button', { name: /stop camera/i }));
    expect(track.stop).toHaveBeenCalled();
    expect(disposeSpy).toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: /choose your spatial input/i }),
    ).toBeInTheDocument();

    nowSpy.mockRestore();
  });

  it('recovers from permission-denied error on retry and handles no-camera fallback', async () => {
    const user = userEvent.setup();
    const { stream } = createFakeStream('cam-1');

    const permissionError = Object.assign(new Error('Permission denied'), {
      name: 'NotAllowedError',
    });
    const notFoundError = Object.assign(new Error('No camera'), {
      name: 'NotFoundError',
    });

    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(permissionError)
      .mockResolvedValueOnce(stream)
      .mockRejectedValueOnce(notFoundError);

    const mediaDevices = {
      getUserMedia,
      enumerateDevices: vi.fn(() => Promise.resolve([])),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaDevices;

    const cameraService = new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => true,
    });

    const landmarker = new HandLandmarkerService();
    vi.spyOn(landmarker, 'initialize').mockResolvedValue();

    renderInstrumentWithDeps({
      cameraService,
      createHandLandmarkerService: () => landmarker,
    });

    await user.click(screen.getByRole('button', { name: /enable camera/i }));

    expect(await screen.findByText(/camera permission denied/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /camera denied/i })).toBeInTheDocument();
    expect(screen.getByText('CAMERA DENIED')).toBeInTheDocument();

    // Retry camera recovers cleanly
    await user.click(screen.getByRole('button', { name: /retry camera/i }));
    expect(await screen.findByText(/camera tracking live/i)).toBeInTheDocument();

    // Stop and trigger no-camera fallback
    await user.click(screen.getByRole('button', { name: /stop camera/i }));
    await user.click(screen.getByRole('button', { name: /enable camera/i }));

    expect(await screen.findByText('Camera unavailable')).toBeInTheDocument();
    expect(screen.getByText('CAMERA UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /switch to demo/i })).toBeInTheDocument();
  });

  it('recovers from model loading failure on retry without re-requesting camera', async () => {
    const user = userEvent.setup();
    const { stream } = createFakeStream('cam-1');

    const getUserMedia = vi.fn().mockResolvedValue(stream);
    const mediaDevices = {
      getUserMedia,
      enumerateDevices: vi.fn(() => Promise.resolve([])),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaDevices;

    const cameraService = new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => true,
    });

    const landmarker = new HandLandmarkerService();
    const initSpy = vi
      .spyOn(landmarker, 'initialize')
      .mockRejectedValueOnce(
        new HandLandmarkerServiceError(
          'model-load-failed',
          'Missing /models/hand_landmarker.task',
        ),
      )
      .mockResolvedValueOnce();

    renderInstrumentWithDeps({
      cameraService,
      createHandLandmarkerService: () => landmarker,
    });

    await user.click(screen.getByRole('button', { name: /enable camera/i }));

    expect(
      await screen.findByText(/hand tracking model failed to load/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/missing \/models\/hand_landmarker\.task/i),
    ).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /retry model/i }));
    expect(await screen.findByText(/camera tracking live/i)).toBeInTheDocument();
    expect(initSpy).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('supports clearly labelled Demo mode with pointer and keyboard movement', async () => {
    const user = userEvent.setup();
    const getUserMedia = vi.fn();
    const mediaDevices = {
      getUserMedia,
      enumerateDevices: vi.fn(() => Promise.resolve([])),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaDevices;

    const cameraService = new CameraService({
      getMediaDevices: () => mediaDevices,
      isSecureContext: () => true,
    });
    const demoTracker = new DemoTracker();

    renderInstrumentWithDeps({
      cameraService,
      createHandLandmarkerService: () => new HandLandmarkerService(),
      demoTracker,
    });

    await user.click(screen.getByRole('button', { name: /try demo/i }));

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.getByText(/demo mode — simulated fingertip/i)).toBeInTheDocument();

    // TopBar and StatusPanel reflect Demo mode
    expect(screen.getByRole('button', { name: /demo mode/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /demo mode/i }));
    expect(screen.getByRole('dialog', { name: /system status/i })).toBeInTheDocument();
    expect(screen.getByText('demo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /close system status/i }));

    const stage = screen.getByRole('region', {
      name: /simulated demo fingertip stage/i,
    });
    vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 400,
      right: 800,
      bottom: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    // Pointer / mouse move updates DemoTracker and renders simulated fingertip
    mockCtx2d.arc.mockClear();
    fireEvent.mouseMove(stage, { clientX: 400, clientY: 200 });
    expect(demoTracker.isActive()).toBe(true);
    expect(demoTracker.getPosition()).toEqual({ x: 0.5, y: 0.5 });
    expect(demoTracker.getCurrentFrame().hands[0]?.landmarks).toEqual([]);
    expect(screen.getByText(/pointer: 0\.50, 0\.50/i)).toBeInTheDocument();
    expect(mockCtx2d.arc).toHaveBeenCalled();

    // Arrow key navigation moves simulated fingertip
    fireEvent.keyDown(stage, { key: 'ArrowRight' });
    fireEvent.keyDown(stage, { key: 'ArrowUp' });
    const movedPos = demoTracker.getPosition();
    expect(movedPos.x).toBeCloseTo(0.54, 4);
    expect(movedPos.y).toBeCloseTo(0.46, 4);
    expect(screen.getByText(/pointer: 0\.54, 0\.46/i)).toBeInTheDocument();
  });
});
