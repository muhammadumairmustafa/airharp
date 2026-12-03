import { useCallback, useEffect, useState } from 'react';
import {
  CameraService,
  type CameraDeviceInfo,
  type CameraStateSnapshot,
} from '@/camera/CameraService';

export interface UseCameraOptions {
  readonly service?: CameraService;
}

export interface UseCameraResult extends CameraStateSnapshot {
  readonly start: (deviceId?: string) => Promise<boolean>;
  readonly stop: () => void;
  readonly switchDevice: (deviceId: string) => Promise<boolean>;
  readonly refreshDevices: () => Promise<readonly CameraDeviceInfo[]>;
}

/**
 * React hook connecting CameraService lifecycle to component state.
 * Never requests camera access on mount; cleans up active streams on unmount.
 */
export function useCamera(options: UseCameraOptions = {}): UseCameraResult {
  const [internalService] = useState<CameraService>(
    () => options.service ?? new CameraService(),
  );
  const service = options.service ?? internalService;

  const [snapshot, setSnapshot] = useState<CameraStateSnapshot>(() =>
    service.getSnapshot(),
  );

  useEffect(() => {
    setSnapshot(service.getSnapshot());
    const unsubscribe = service.subscribe(setSnapshot);

    return () => {
      unsubscribe();
      service.stop();
    };
  }, [service]);

  const start = useCallback((deviceId?: string) => service.start(deviceId), [service]);

  const stop = useCallback(() => {
    service.stop();
  }, [service]);

  const switchDevice = useCallback(
    (deviceId: string) => service.switchDevice(deviceId),
    [service],
  );

  const refreshDevices = useCallback(() => service.listDevices(), [service]);

  return {
    status: snapshot.status,
    detail: snapshot.detail,
    stream: snapshot.stream,
    devices: snapshot.devices,
    selectedDeviceId: snapshot.selectedDeviceId,
    start,
    stop,
    switchDevice,
    refreshDevices,
  };
}
