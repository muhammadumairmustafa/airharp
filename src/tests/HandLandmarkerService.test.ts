import type { HandLandmarkerResult } from '@mediapipe/tasks-vision';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_TRACKER_LABEL, DemoTracker } from '@/vision/DemoTracker';
import {
  DEFAULT_HAND_MODEL_PATH,
  DEFAULT_WASM_BASE_PATH,
  HandLandmarkerService,
  HandLandmarkerServiceError,
} from '@/vision/HandLandmarkerService';
import {
  FINGERTIP_INDICES,
  HAND_CONNECTIONS,
  HAND_LANDMARK_COUNT,
} from '@/vision/landmarkTypes';

const { mockForVisionTasks, mockCreateFromOptions, mockDetectForVideo, mockClose } =
  vi.hoisted(() => ({
    mockForVisionTasks: vi.fn(),
    mockCreateFromOptions: vi.fn(),
    mockDetectForVideo: vi.fn(),
    mockClose: vi.fn(),
  }));

vi.mock('@mediapipe/tasks-vision', () => ({
  FilesetResolver: {
    forVisionTasks: mockForVisionTasks,
  },
  HandLandmarker: {
    createFromOptions: mockCreateFromOptions,
  },
}));

function createMockLandmarks(
  baseX = 0.25,
  baseY = 0.4,
): Array<{
  x: number;
  y: number;
  z: number;
  visibility: number;
}> {
  return Array.from({ length: HAND_LANDMARK_COUNT }, (_, index) => ({
    x: baseX + index * 0.01,
    y: baseY + index * 0.005,
    z: -0.02 * (index / HAND_LANDMARK_COUNT),
    visibility: 0.95,
  }));
}

function createVideoElement(readyState = 2): HTMLVideoElement {
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', {
    configurable: true,
    value: readyState,
  });
  return video;
}

describe('landmarkTypes constants', () => {
  it('defines canonical 21-landmark fingertip indices and skeleton connections', () => {
    expect(HAND_LANDMARK_COUNT).toBe(21);
    expect(FINGERTIP_INDICES).toEqual({
      thumb: 4,
      index: 8,
      middle: 12,
      ring: 16,
      pinky: 20,
    });
    expect(HAND_CONNECTIONS.length).toBeGreaterThanOrEqual(20);
    for (const [start, end] of HAND_CONNECTIONS) {
      expect(start).toBeGreaterThanOrEqual(0);
      expect(start).toBeLessThan(HAND_LANDMARK_COUNT);
      expect(end).toBeGreaterThanOrEqual(0);
      expect(end).toBeLessThan(HAND_LANDMARK_COUNT);
    }
  });
});

describe('HandLandmarkerService', () => {
  const fakeFileset = {
    wasmLoaderPath: '/wasm/loader.js',
    wasmBinaryPath: '/wasm/bin.wasm',
  };
  const fakeInstance = {
    detectForVideo: mockDetectForVideo,
    close: mockClose,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockForVisionTasks.mockResolvedValue(fakeFileset);
    mockCreateFromOptions.mockResolvedValue(fakeInstance);
  });

  it('initializes MediaPipe HandLandmarker in VIDEO mode with local assets', async () => {
    const service = new HandLandmarkerService({ numHands: 1 });
    expect(service.getStatus()).toBe('inactive');
    expect(service.isReady()).toBe(false);

    await service.initialize();

    expect(mockForVisionTasks).toHaveBeenCalledWith(DEFAULT_WASM_BASE_PATH);
    expect(mockCreateFromOptions).toHaveBeenCalledWith(fakeFileset, {
      baseOptions: {
        modelAssetPath: DEFAULT_HAND_MODEL_PATH,
      },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    expect(service.getStatus()).toBe('ready');
    expect(service.isReady()).toBe(true);
    expect(service.getLastError()).toBeNull();
  });

  it('surfaces typed errors on WASM or model load failure and supports retry', async () => {
    const service = new HandLandmarkerService();

    mockForVisionTasks.mockRejectedValueOnce(new Error('404 wasm missing'));
    await expect(service.initialize()).rejects.toMatchObject({
      name: 'HandLandmarkerServiceError',
      code: 'wasm-load-failed',
    });
    expect(service.getStatus()).toBe('error');
    expect(service.getLastError()).toBeInstanceOf(HandLandmarkerServiceError);
    expect(service.getLastError()?.code).toBe('wasm-load-failed');

    mockCreateFromOptions.mockRejectedValueOnce(new Error('corrupt task file'));
    await expect(service.initialize()).rejects.toMatchObject({
      name: 'HandLandmarkerServiceError',
      code: 'model-load-failed',
    });
    expect(service.getStatus()).toBe('error');
    expect(service.getLastError()?.code).toBe('model-load-failed');

    // Retry succeeds cleanly without recreating the service
    await service.initialize();
    expect(service.getStatus()).toBe('ready');
    expect(service.isReady()).toBe(true);
    expect(service.getLastError()).toBeNull();
  });

  it('deduplicates concurrent initialize calls', async () => {
    const service = new HandLandmarkerService();
    await Promise.all([service.initialize(), service.initialize()]);

    expect(mockForVisionTasks).toHaveBeenCalledTimes(1);
    expect(mockCreateFromOptions).toHaveBeenCalledTimes(1);
  });

  it('maps landmarks, handedness, confidence, and X mirroring into TrackingFrame', async () => {
    const service = new HandLandmarkerService();
    await service.initialize();

    const rawRightHand = createMockLandmarks(0.2, 0.3);
    const rawLeftHand = createMockLandmarks(0.6, 0.5);
    const mockResult = {
      landmarks: [rawRightHand, rawLeftHand],
      worldLandmarks: [],
      handedness: [
        [{ categoryName: 'Right', displayName: 'Right', score: 0.92, index: 0 }],
        [{ categoryName: 'Left', displayName: 'Left', score: 0.87, index: 1 }],
      ],
    } as unknown as HandLandmarkerResult;
    mockDetectForVideo.mockReturnValue(mockResult);

    const video = createVideoElement(4);
    const frame = service.detectForVideo(video, 120);

    expect(frame).not.toBeNull();
    expect(frame?.source).toBe('camera');
    expect(frame?.timestampMs).toBe(120);
    expect(frame?.mirroredX).toBe(true);
    expect(frame?.inferenceMs).toBeGreaterThanOrEqual(0);
    expect(frame?.hands).toHaveLength(2);

    const firstHand = frame?.hands[0];
    expect(firstHand?.handedness).toBe('right');
    expect(firstHand?.confidence).toBeCloseTo(0.92);
    expect(firstHand?.landmarks).toHaveLength(HAND_LANDMARK_COUNT);
    expect(firstHand?.landmarks[0]?.x).toBeCloseTo(1 - 0.2);
    expect(firstHand?.landmarks[0]?.y).toBeCloseTo(0.3);

    const indexTip = firstHand?.fingertips.find((tip) => tip.fingerId === 'index');
    expect(indexTip?.landmarkIndex).toBe(FINGERTIP_INDICES.index);
    expect(indexTip?.landmark.x).toBeCloseTo(1 - (0.2 + 8 * 0.01));

    // Disabling mirrorX preserves raw X coordinates
    service.setMirrorX(false);
    const unmirrored = service.detectForVideo(video, 140);
    expect(unmirrored?.mirroredX).toBe(false);
    expect(unmirrored?.hands[0]?.landmarks[0]?.x).toBeCloseTo(0.2);
  });

  it('skips frames when video is not ready or timestamps are not strictly monotonic', async () => {
    const service = new HandLandmarkerService();
    await service.initialize();

    mockDetectForVideo.mockReturnValue({
      landmarks: [],
      worldLandmarks: [],
      handedness: [],
    });

    const unreadyVideo = createVideoElement(1);
    expect(service.detectForVideo(unreadyVideo, 10)).toBeNull();
    expect(mockDetectForVideo).not.toHaveBeenCalled();

    const readyVideo = createVideoElement(2);
    // Timestamp 0 is accepted on first frame
    const first = service.detectForVideo(readyVideo, 0);
    expect(first?.timestampMs).toBe(0);
    expect(mockDetectForVideo).toHaveBeenCalledTimes(1);

    // Duplicate or backward timestamps are guarded without calling MediaPipe
    expect(service.detectForVideo(readyVideo, 0)).toBeNull();
    expect(service.detectForVideo(readyVideo, -5)).toBeNull();
    expect(service.detectForVideo(readyVideo, Number.NaN)).toBeNull();
    expect(mockDetectForVideo).toHaveBeenCalledTimes(1);

    const second = service.detectForVideo(readyVideo, 16.7);
    expect(second?.timestampMs).toBe(16.7);
    expect(service.detectForVideo(readyVideo, 16.7)).toBeNull();
    expect(service.detectForVideo(readyVideo, 15)).toBeNull();
    expect(mockDetectForVideo).toHaveBeenCalledTimes(2);
  });

  it('throws not-initialized before initialize and cleans up properly on dispose', async () => {
    const service = new HandLandmarkerService();
    const video = createVideoElement(2);

    expect(() => service.detectForVideo(video, 100)).toThrowError(
      HandLandmarkerServiceError,
    );

    await service.initialize();
    service.dispose();

    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(service.getStatus()).toBe('inactive');
    expect(service.isReady()).toBe(false);
    expect(() => service.detectForVideo(video, 200)).toThrowError(
      HandLandmarkerServiceError,
    );

    // Dispose is idempotent and service can be re-initialized afterward
    service.dispose();
    expect(mockClose).toHaveBeenCalledTimes(1);

    await service.initialize();
    expect(service.isReady()).toBe(true);
  });

  it('closes late-resolving instance if disposed during initialization', async () => {
    let resolveCreate: ((instance: typeof fakeInstance) => void) | undefined;
    mockCreateFromOptions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const service = new HandLandmarkerService();
    const initPromise = service.initialize();
    await Promise.resolve();

    service.dispose();
    resolveCreate?.(fakeInstance);

    await expect(initPromise).rejects.toMatchObject({
      code: 'disposed',
    });
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(service.getStatus()).toBe('inactive');
  });
});

describe('DemoTracker', () => {
  it('stays clearly labelled as simulated and never fabricates 21 camera landmarks', () => {
    const tracker = new DemoTracker();
    expect(DEMO_TRACKER_LABEL).toMatch(/simulated|demo/i);
    expect(tracker.isSimulated).toBe(true);
    expect(tracker.isActive()).toBe(false);

    const idleFrame = tracker.getCurrentFrame(10);
    expect(idleFrame.source).toBe('demo');
    expect(idleFrame.hands).toHaveLength(0);

    const activeFrame = tracker.setPointerPosition(1.4, -0.2, 25);
    expect(activeFrame.source).toBe('demo');
    expect(activeFrame.timestampMs).toBe(25);
    expect(activeFrame.hands).toHaveLength(1);

    const simulatedHand = activeFrame.hands[0];
    expect(simulatedHand?.landmarks).toHaveLength(0);
    expect(simulatedHand?.fingertips).toEqual([
      {
        fingerId: 'pointer',
        landmarkIndex: null,
        landmark: { x: 1, y: 0, z: 0, visibility: 1 },
      },
    ]);
  });

  it('maps client coordinates, supports keyboard nudging, and clears on leaveStage', () => {
    const tracker = new DemoTracker({ keyboardStep: 0.1 });
    const bounds = { left: 100, top: 50, width: 200, height: 100 };

    const moved = tracker.setPointerFromClientCoords(150, 100, bounds, 50);
    expect(moved.hands[0]?.fingertips[0]?.landmark.x).toBeCloseTo(0.25);
    expect(moved.hands[0]?.fingertips[0]?.landmark.y).toBeCloseTo(0.5);

    const nudged = tracker.moveDirection('right', 1, 60);
    expect(nudged.hands[0]?.fingertips[0]?.landmark.x).toBeCloseTo(0.35);

    const leftFrame = tracker.leaveStage(70);
    expect(tracker.isActive()).toBe(false);
    expect(leftFrame.hands).toHaveLength(0);
    expect(leftFrame.timestampMs).toBe(70);

    // Zero-dimension bounds fail safely without producing NaN
    const invalidBoundsFrame = tracker.setPointerFromClientCoords(
      150,
      100,
      { left: 0, top: 0, width: 0, height: 100 },
      80,
    );
    expect(invalidBoundsFrame.hands).toHaveLength(0);
    expect(invalidBoundsFrame.timestampMs).toBe(80);
  });
});
