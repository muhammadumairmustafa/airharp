import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  CAMERA_IDEAL_HEIGHT,
  CAMERA_IDEAL_WIDTH,
  CAMERA_MAX_HEIGHT,
  CAMERA_MAX_WIDTH,
  CameraService,
  buildVideoConstraints,
  classifyCameraError,
  type CameraStateSnapshot,
} from '@/camera/CameraService';
import { useCamera } from '@/camera/useCamera';

interface MockTrackHandle {
  track: MediaStreamTrack;
  stopSpy: ReturnType<typeof vi.fn>;
  triggerEnded: () => void;
  getListenerCount: (type: string) => number;
}

function createMockTrack(
  kind: 'video' | 'audio' = 'video',
  deviceId = 'cam-1',
): MockTrackHandle {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  let readyState: MediaStreamTrackState = 'live';

  const stopSpy = vi.fn(() => {
    readyState = 'ended';
  });

  const track = {
    kind,
    id: `${kind}-${deviceId}`,
    label: `Mock ${kind}`,
    enabled: true,
    muted: false,
    get readyState() {
      return readyState;
    },
    stop: stopSpy,
    getSettings: vi.fn(() => ({ deviceId, width: 640, height: 480 })),
    addEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        const existing = listeners.get(type) ?? new Set();
        existing.add(listener);
        listeners.set(type, existing);
      },
    ),
    removeEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(listener);
      },
    ),
  } as unknown as MediaStreamTrack;

  return {
    track,
    stopSpy,
    triggerEnded: () => {
      readyState = 'ended';
      const event = new Event('ended');
      for (const listener of listeners.get('ended') ?? []) {
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      }
    },
    getListenerCount: (type: string) => listeners.get(type)?.size ?? 0,
  };
}

function createMockStream(tracks: MockTrackHandle[]): MediaStream {
  const rawTracks = tracks.map((item) => item.track);
  const videoTracks = tracks
    .filter((item) => item.track.kind === 'video')
    .map((item) => item.track);

  return {
    id: `stream-${String(Math.random())}`,
    active: true,
    getTracks: vi.fn(() => rawTracks),
    getVideoTracks: vi.fn(() => videoTracks),
  } as unknown as MediaStream;
}

interface MockMediaDevicesHandle {
  mediaDevices: MediaDevices;
  getUserMediaSpy: ReturnType<typeof vi.fn>;
  enumerateDevicesSpy: ReturnType<typeof vi.fn>;
  triggerDeviceChange: () => void;
  getDeviceChangeListenerCount: () => number;
}

function createMockMediaDevices(options?: {
  devices?: MediaDeviceInfo[];
  getUserMediaImpl?: (constraints?: MediaStreamConstraints) => Promise<MediaStream>;
}): MockMediaDevicesHandle {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const defaultTrack = createMockTrack('video', 'cam-1');
  const defaultStream = createMockStream([defaultTrack]);

  const getUserMediaSpy = vi.fn(
    options?.getUserMediaImpl ?? (() => Promise.resolve(defaultStream)),
  );
  const enumerateDevicesSpy = vi.fn(() =>
    Promise.resolve(
      options?.devices ?? [
        {
          deviceId: 'cam-1',
          groupId: 'grp-1',
          kind: 'videoinput',
          label: 'Integrated Webcam',
          toJSON: () => ({}),
        },
        {
          deviceId: 'mic-1',
          groupId: 'grp-1',
          kind: 'audioinput',
          label: 'Microphone',
          toJSON: () => ({}),
        },
      ],
    ),
  );

  const mediaDevices = {
    getUserMedia: getUserMediaSpy,
    enumerateDevices: enumerateDevicesSpy,
    addEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        const existing = listeners.get(type) ?? new Set();
        existing.add(listener);
        listeners.set(type, existing);
      },
    ),
    removeEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        listeners.get(type)?.delete(listener);
      },
    ),
  } as unknown as MediaDevices;

  return {
    mediaDevices,
    getUserMediaSpy,
    enumerateDevicesSpy,
    triggerDeviceChange: () => {
      const event = new Event('devicechange');
      for (const listener of listeners.get('devicechange') ?? []) {
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      }
    },
    getDeviceChangeListenerCount: () => listeners.get('devicechange')?.size ?? 0,
  };
}

function createNamedError(name: string, message = ''): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe('CameraService', () => {
  it('remains strictly opt-in until start() is called and requests 640x480 constraints', async () => {
    const mock = createMockMediaDevices();
    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => true,
    });

    expect(service.getStatus()).toBe('idle');
    expect(service.getStream()).toBeNull();
    expect(mock.getUserMediaSpy).not.toHaveBeenCalled();
    expect(mock.enumerateDevicesSpy).not.toHaveBeenCalled();

    const transitions: CameraStateSnapshot['status'][] = [];
    service.subscribe((snap) => {
      transitions.push(snap.status);
    });

    const started = await service.start();
    expect(started).toBe(true);
    expect(transitions).toContain('requesting');
    expect(service.getStatus()).toBe('ready');
    expect(service.getStream()).not.toBeNull();
    expect(service.getSelectedDeviceId()).toBe('cam-1');

    expect(mock.getUserMediaSpy).toHaveBeenCalledTimes(1);
    expect(mock.getUserMediaSpy).toHaveBeenCalledWith({
      audio: false,
      video: {
        width: { ideal: CAMERA_IDEAL_WIDTH, max: CAMERA_MAX_WIDTH },
        height: { ideal: CAMERA_IDEAL_HEIGHT, max: CAMERA_MAX_HEIGHT },
      },
    });
    expect(buildVideoConstraints('cam-2')).toEqual({
      audio: false,
      video: {
        width: { ideal: 640, max: 1280 },
        height: { ideal: 480, max: 720 },
        deviceId: { exact: 'cam-2' },
      },
    });

    service.dispose();
  });

  it('classifies permission denied, missing camera, and device errors cleanly', async () => {
    for (const errorName of ['NotAllowedError', 'PermissionDeniedError']) {
      const mock = createMockMediaDevices({
        getUserMediaImpl: () => Promise.reject(createNamedError(errorName)),
      });
      const service = new CameraService({
        getMediaDevices: () => mock.mediaDevices,
        isSecureContext: () => true,
      });

      const ok = await service.start();
      expect(ok).toBe(false);
      expect(service.getStatus()).toBe('denied');
      expect(service.getDetail()).toMatch(/permission was denied/i);
      expect(service.getStream()).toBeNull();
    }

    for (const errorName of ['NotFoundError', 'DevicesNotFoundError']) {
      const mock = createMockMediaDevices({
        getUserMediaImpl: () => Promise.reject(createNamedError(errorName)),
      });
      const service = new CameraService({
        getMediaDevices: () => mock.mediaDevices,
        isSecureContext: () => true,
      });

      const ok = await service.start();
      expect(ok).toBe(false);
      expect(service.getStatus()).toBe('unavailable');
      expect(service.getDetail()).toMatch(/no camera device/i);
    }

    expect(classifyCameraError(createNamedError('OverconstrainedError')).status).toBe(
      'error',
    );
    expect(classifyCameraError(createNamedError('NotReadableError')).status).toBe(
      'error',
    );
    expect(classifyCameraError(createNamedError('SecurityError'), false).status).toBe(
      'unavailable',
    );
  });

  it('reports unavailable in an insecure context without calling getUserMedia', async () => {
    const mock = createMockMediaDevices();
    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => false,
    });

    expect(service.getStatus()).toBe('unavailable');
    expect(service.getDetail()).toMatch(/https or localhost/i);

    const ok = await service.start();
    expect(ok).toBe(false);
    expect(service.getStatus()).toBe('unavailable');
    expect(mock.getUserMediaSpy).not.toHaveBeenCalled();
  });

  it('handles track ended / permission revocation by cleaning up and emitting unavailable', async () => {
    const trackHandle = createMockTrack('video', 'cam-1');
    const stream = createMockStream([trackHandle]);
    const mock = createMockMediaDevices({
      getUserMediaImpl: () => Promise.resolve(stream),
    });

    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => true,
    });

    await service.start();
    expect(service.getStatus()).toBe('ready');
    expect(trackHandle.getListenerCount('ended')).toBe(1);
    expect(mock.getDeviceChangeListenerCount()).toBe(1);

    const snapshots: CameraStateSnapshot[] = [];
    service.subscribe((snap) => snapshots.push(snap));

    trackHandle.triggerEnded();

    expect(service.getStatus()).toBe('unavailable');
    expect(service.getStream()).toBeNull();
    expect(service.getDetail()).toMatch(/disconnected|revoked/i);
    expect(trackHandle.stopSpy).toHaveBeenCalledTimes(1);
    expect(trackHandle.getListenerCount('ended')).toBe(0);
    expect(mock.getDeviceChangeListenerCount()).toBe(0);
    expect(snapshots.some((s) => s.status === 'unavailable')).toBe(true);
  });

  it('enumerates videoinput devices and switches devices while stopping previous tracks', async () => {
    const track1 = createMockTrack('video', 'cam-1');
    const track2 = createMockTrack('video', 'cam-2');
    const stream1 = createMockStream([track1]);
    const stream2 = createMockStream([track2]);

    let callCount = 0;
    const mock = createMockMediaDevices({
      devices: [
        {
          deviceId: 'cam-1',
          groupId: 'g1',
          kind: 'videoinput',
          label: 'Front Camera',
          toJSON: () => ({}),
        },
        {
          deviceId: 'cam-2',
          groupId: 'g2',
          kind: 'videoinput',
          label: '',
          toJSON: () => ({}),
        },
        {
          deviceId: 'spk-1',
          groupId: 'g1',
          kind: 'audiooutput',
          label: 'Speakers',
          toJSON: () => ({}),
        },
      ],
      getUserMediaImpl: () => {
        callCount += 1;
        return Promise.resolve(callCount === 1 ? stream1 : stream2);
      },
    });

    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => true,
    });

    const devices = await service.listDevices();
    expect(mock.getUserMediaSpy).not.toHaveBeenCalled();
    expect(devices).toEqual([
      { deviceId: 'cam-1', groupId: 'g1', label: 'Front Camera' },
      { deviceId: 'cam-2', groupId: 'g2', label: 'Camera 2' },
    ]);

    await service.start('cam-1');
    expect(service.getSelectedDeviceId()).toBe('cam-1');
    expect(service.getStream()).toBe(stream1);

    const switched = await service.switchDevice('cam-2');
    expect(switched).toBe(true);
    expect(track1.stopSpy).toHaveBeenCalledTimes(1);
    expect(track1.getListenerCount('ended')).toBe(0);
    expect(service.getSelectedDeviceId()).toBe('cam-2');
    expect(service.getStream()).toBe(stream2);
    expect(mock.getUserMediaSpy).toHaveBeenLastCalledWith({
      audio: false,
      video: {
        width: { ideal: 640, max: 1280 },
        height: { ideal: 480, max: 720 },
        deviceId: { exact: 'cam-2' },
      },
    });

    mock.enumerateDevicesSpy.mockResolvedValueOnce([
      {
        deviceId: 'cam-1',
        groupId: 'g1',
        kind: 'videoinput',
        label: 'Front Camera',
        toJSON: () => ({}),
      } as MediaDeviceInfo,
    ]);
    mock.triggerDeviceChange();
    await vi.waitFor(() => {
      expect(service.getDevices()).toHaveLength(1);
    });

    service.stop();
    expect(track2.stopSpy).toHaveBeenCalledTimes(1);
    expect(track2.getListenerCount('ended')).toBe(0);
    expect(mock.getDeviceChangeListenerCount()).toBe(0);
    expect(service.getStream()).toBeNull();
    expect(service.getStatus()).toBe('idle');
  });

  it('stops a stream immediately if stop() is called while getUserMedia is pending', async () => {
    const trackHandle = createMockTrack('video', 'cam-1');
    const pendingStream = createMockStream([trackHandle]);

    let resolveStream!: (stream: MediaStream) => void;
    const mock = createMockMediaDevices({
      getUserMediaImpl: () =>
        new Promise<MediaStream>((resolve) => {
          resolveStream = resolve;
        }),
    });

    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => true,
    });

    const startPromise = service.start();
    expect(service.getStatus()).toBe('requesting');

    service.stop();
    expect(service.getStatus()).toBe('idle');

    resolveStream(pendingStream);
    const started = await startPromise;

    expect(started).toBe(false);
    expect(trackHandle.stopSpy).toHaveBeenCalledTimes(1);
    expect(service.getStream()).toBeNull();
    expect(service.getStatus()).toBe('idle');
  });
});

describe('useCamera hook', () => {
  it('connects CameraService to React state and cleans up stream on unmount', async () => {
    const track1 = createMockTrack('video', 'cam-1');
    const track2 = createMockTrack('video', 'cam-2');
    const stream1 = createMockStream([track1]);
    const stream2 = createMockStream([track2]);

    let callCount = 0;
    const mock = createMockMediaDevices({
      devices: [
        {
          deviceId: 'cam-1',
          groupId: 'g1',
          kind: 'videoinput',
          label: 'Desk Cam',
          toJSON: () => ({}),
        },
        {
          deviceId: 'cam-2',
          groupId: 'g2',
          kind: 'videoinput',
          label: 'Overhead Cam',
          toJSON: () => ({}),
        },
      ],
      getUserMediaImpl: () => {
        callCount += 1;
        return Promise.resolve(callCount === 1 ? stream1 : stream2);
      },
    });

    const service = new CameraService({
      getMediaDevices: () => mock.mediaDevices,
      isSecureContext: () => true,
    });

    const { result, unmount } = renderHook(() => useCamera({ service }));

    expect(result.current.status).toBe('idle');
    expect(result.current.stream).toBeNull();
    expect(mock.getUserMediaSpy).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.refreshDevices();
    });
    expect(result.current.devices).toHaveLength(2);

    await act(async () => {
      const ok = await result.current.start();
      expect(ok).toBe(true);
    });
    expect(result.current.status).toBe('ready');
    expect(result.current.stream).toBe(stream1);
    expect(result.current.selectedDeviceId).toBe('cam-1');

    await act(async () => {
      const switched = await result.current.switchDevice('cam-2');
      expect(switched).toBe(true);
    });
    expect(track1.stopSpy).toHaveBeenCalledTimes(1);
    expect(result.current.stream).toBe(stream2);
    expect(result.current.selectedDeviceId).toBe('cam-2');

    unmount();
    expect(track2.stopSpy).toHaveBeenCalledTimes(1);
    expect(mock.getDeviceChangeListenerCount()).toBe(0);
    expect(service.getStream()).toBeNull();
  });
});
