import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  Camera,
  Eye,
  EyeOff,
  Loader2,
  MousePointer2,
  PictureInPicture2,
  RefreshCw,
  Square,
  TriangleAlert,
} from 'lucide-react';
import type { RendererStatus, TrackingStatus } from '@/app/state/statusModel';
import type { UseCameraResult } from '@/camera/useCamera';
import { renderTrackingFrame } from '@/components/overlays/landmarkRenderer';
import { GestureEngine } from '@/gestures/GestureEngine';
import type { HandMode } from '@/instrument/InstrumentConfig';
import type { PluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import type { VirtualString } from '@/instrument/StringLayout';
import type { CalibrationTransform } from '@/vision/coordinateMapping';
import {
  DEMO_TRACKER_LABEL,
  type DemoDirection,
  type DemoTracker,
} from '@/vision/DemoTracker';
import type { HandLandmarkerService } from '@/vision/HandLandmarkerService';
import type { TrackingFrame } from '@/vision/landmarkTypes';

export interface TrackingTelemetry {
  readonly handCount: number;
  readonly inferenceMs: number;
  readonly fps: number;
  readonly handednessLabel: string;
  readonly demoActive: boolean;
  readonly demoX: number;
  readonly demoY: number;
}

export interface CameraPreviewProps {
  readonly inputMode: 'camera' | 'demo';
  readonly camera: UseCameraResult;
  readonly trackingStatus: TrackingStatus;
  readonly trackingError: string | null;
  readonly showLandmarkOverlay: boolean;
  readonly cameraSupported: boolean;
  readonly landmarkerService: HandLandmarkerService | null;
  readonly demoTracker: DemoTracker;
  readonly strings: readonly VirtualString[];
  readonly handMode: HandMode;
  readonly pluckBus: PluckEventBus;
  readonly lastPluck: PluckEvent | null;
  readonly pluckCount: number;
  readonly prefersReducedMotion?: boolean;
  readonly rendererStatus?: RendererStatus;
  readonly calibration?: CalibrationTransform;
  readonly showNoteLabels?: boolean;
  readonly onTrackingFrame?: (frame: TrackingFrame) => void;
  readonly onToggleLandmarkOverlay: () => void;
  readonly onRetryCamera: () => void;
  readonly onRetryModel: () => void;
  readonly onStopCamera: () => void;
  readonly onSwitchToDemo: () => void;
  readonly onSwitchToCamera: () => void;
  readonly onExitDemo: () => void;
  readonly onTrackingRuntimeError: (message: string) => void;
  readonly onTelemetryChange?: (telemetry: TrackingTelemetry) => void;
}

const MIN_INFERENCE_INTERVAL_MS = 33;
const MAX_INFERENCE_INTERVAL_MS = 100;
const TELEMETRY_THROTTLE_MS = 220;
const PLUCK_HIGHLIGHT_DURATION_MS = 420;
const REDUCED_MOTION_HIGHLIGHT_DURATION_MS = 160;
const STAGE_PLANE_MARGIN_HALF_EXTENT = 0.9;

const INITIAL_TELEMETRY: TrackingTelemetry = {
  handCount: 0,
  inferenceMs: 0,
  fps: 0,
  handednessLabel: 'None',
  demoActive: false,
  demoX: 0.5,
  demoY: 0.5,
};

function summarizeHandedness(frame: TrackingFrame): string {
  if (frame.hands.length === 0) {
    return 'None';
  }
  return frame.hands
    .map((hand) => `${hand.handedness} ${String(Math.round(hand.confidence * 100))}%`)
    .join(' · ');
}

function keyToDemoDirection(key: string): DemoDirection | null {
  switch (key) {
    case 'ArrowLeft':
      return 'left';
    case 'ArrowRight':
      return 'right';
    case 'ArrowUp':
      return 'up';
    case 'ArrowDown':
      return 'down';
    default:
      return null;
  }
}

export function CameraPreview({
  inputMode,
  camera,
  trackingStatus,
  trackingError,
  showLandmarkOverlay,
  cameraSupported,
  landmarkerService,
  demoTracker,
  strings,
  handMode,
  pluckBus,
  lastPluck,
  pluckCount,
  prefersReducedMotion = false,
  rendererStatus = 'unavailable',
  calibration,
  showNoteLabels: _showNoteLabels = true,
  onTrackingFrame,
  onToggleLandmarkOverlay,
  onRetryCamera,
  onRetryModel,
  onStopCamera,
  onSwitchToDemo,
  onSwitchToCamera,
  onExitDemo,
  onTrackingRuntimeError,
  onTelemetryChange,
}: CameraPreviewProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastFrameRef = useRef<TrackingFrame | null>(null);
  const showOverlayRef = useRef<boolean>(showLandmarkOverlay);
  const handModeRef = useRef<HandMode>(handMode);
  const onTrackingFrameRef = useRef(onTrackingFrame);
  const pluckHighlightsRef = useRef<Map<string, number>>(new Map());
  const calibrationMountedRef = useRef(false);
  const [gestureEngine] = useState<GestureEngine>(() => new GestureEngine());
  const [showCameraPreview, setShowCameraPreview] = useState(true);

  const webglLive = rendererStatus === 'webgl2';

  useEffect(() => {
    showOverlayRef.current = showLandmarkOverlay;
  }, [showLandmarkOverlay]);

  useEffect(() => {
    handModeRef.current = handMode;
  }, [handMode]);

  useEffect(() => {
    onTrackingFrameRef.current = onTrackingFrame;
  }, [onTrackingFrame]);

  useEffect(() => {
    if (!calibration) {
      return;
    }
    if (!calibrationMountedRef.current) {
      calibrationMountedRef.current = true;
      gestureEngine.setCalibration(calibration);
      return;
    }
    gestureEngine.setCalibration(calibration);
  }, [calibration, gestureEngine]);

  const highlightDurationMs = prefersReducedMotion
    ? REDUCED_MOTION_HIGHLIGHT_DURATION_MS
    : PLUCK_HIGHLIGHT_DURATION_MS;

  const [telemetry, setTelemetry] = useState<TrackingTelemetry>(INITIAL_TELEMETRY);
  const [canvasSize, setCanvasSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({ width: 640, height: 360 });

  const publishTelemetry = useCallback(
    (next: TrackingTelemetry) => {
      setTelemetry(next);
      onTelemetryChange?.(next);
    },
    [onTelemetryChange],
  );

  // Keep canvas intrinsic pixel dimensions synchronized with container size
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const syncSize = () => {
      const rect = viewport.getBoundingClientRect();
      const width = rect.width > 0 ? Math.round(rect.width) : 640;
      const height = rect.height > 0 ? Math.round(rect.height) : 360;
      setCanvasSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };

    syncSize();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(syncSize);
    observer.observe(viewport);
    return () => {
      observer.disconnect();
    };
  }, [inputMode, webglLive, showCameraPreview]);

  // Attach/detach active MediaStream to the mirrored <video> element
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) {
      return;
    }

    if (inputMode !== 'camera' || !camera.stream) {
      videoEl.srcObject = null;
      return;
    }

    videoEl.srcObject = camera.stream;
    if (typeof videoEl.play === 'function') {
      try {
        void Promise.resolve(videoEl.play()).catch(() => undefined);
      } catch {
        // Ignore autoplay or unimplemented play() errors in test environments.
      }
    }

    return () => {
      videoEl.srcObject = null;
    };
  }, [inputMode, camera.stream]);

  // Redraw 2D canvas overlay (full fallback string plane or PiP landmark/demo overlay)
  const drawFrame = useCallback(
    (frame: TrackingFrame | null, showLandmarks: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) {
        return;
      }
      if (canvas.width !== canvasSize.width) {
        canvas.width = canvasSize.width;
      }
      if (canvas.height !== canvasSize.height) {
        canvas.height = canvasSize.height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }

      const nowMs = performance.now();
      const activeHighlights = new Map<string, number>();
      for (const [stringId, triggeredAtMs] of pluckHighlightsRef.current.entries()) {
        const elapsedMs = nowMs - triggeredAtMs;
        if (elapsedMs >= highlightDurationMs) {
          pluckHighlightsRef.current.delete(stringId);
          continue;
        }
        const intensity = 1 - Math.max(0, elapsedMs) / highlightDurationMs;
        activeHighlights.set(stringId, intensity);
      }

      const videoEl = videoRef.current;
      // Render the 2D debug string plane whenever WebGL2 is not driving the stage.
      // When WebGL2 is active, the 3D scene owns the string field and fingertip indicators
      // while the 2D canvas renders only the PiP camera landmark overlay.
      if (inputMode === 'demo' && webglLive) {
        ctx.clearRect(0, 0, canvasSize.width, canvasSize.height);
        return;
      }

      const fallbackStrings = !webglLive ? strings : undefined;

      renderTrackingFrame(ctx, canvasSize.width, canvasSize.height, frame, {
        showLandmarks,
        videoWidth: videoEl?.videoWidth ?? 0,
        videoHeight: videoEl?.videoHeight ?? 0,
        ...(fallbackStrings ? { strings: fallbackStrings } : {}),
        stringHighlights: activeHighlights,
      });
    },
    [
      canvasSize.height,
      canvasSize.width,
      highlightDurationMs,
      inputMode,
      strings,
      webglLive,
    ],
  );

  // Align string plane once camera video intrinsic dimensions are available
  useEffect(() => {
    const videoEl = videoRef.current;
    if (inputMode !== 'camera' || !videoEl) {
      return;
    }

    const handleLoadedMetadata = () => {
      drawFrame(lastFrameRef.current, showOverlayRef.current);
    };
    videoEl.addEventListener('loadedmetadata', handleLoadedMetadata);
    return () => {
      videoEl.removeEventListener('loadedmetadata', handleLoadedMetadata);
    };
  }, [drawFrame, inputMode]);

  useEffect(() => {
    drawFrame(lastFrameRef.current, showLandmarkOverlay);
  }, [drawFrame, showLandmarkOverlay]);

  // Reset GestureEngine and visual highlights on mode switch or string-layout change
  useEffect(() => {
    gestureEngine.reset();
    pluckHighlightsRef.current.clear();
    drawFrame(lastFrameRef.current, showOverlayRef.current);
  }, [drawFrame, gestureEngine, inputMode, strings]);

  // Reset GestureEngine cleanly on unmount
  useEffect(() => {
    const highlights = pluckHighlightsRef.current;
    return () => {
      gestureEngine.reset();
      highlights.clear();
    };
  }, [gestureEngine]);

  // Subscribe to PluckEventBus to highlight plucked strings in 2D fallback mode
  useEffect(() => {
    let decayRafId = 0;
    let cancelled = false;

    const scheduleDecayTick = () => {
      if (cancelled || decayRafId !== 0 || inputMode !== 'demo' || webglLive) {
        return;
      }
      decayRafId = window.requestAnimationFrame(() => {
        decayRafId = 0;
        if (cancelled) {
          return;
        }
        drawFrame(lastFrameRef.current, showOverlayRef.current);
        if (pluckHighlightsRef.current.size > 0) {
          scheduleDecayTick();
        }
      });
    };

    const unsubscribe = pluckBus.subscribe((event) => {
      pluckHighlightsRef.current.set(event.stringId, performance.now());
      drawFrame(lastFrameRef.current, showOverlayRef.current);
      if (inputMode === 'demo' && !webglLive) {
        scheduleDecayTick();
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
      if (decayRafId !== 0) {
        window.cancelAnimationFrame(decayRafId);
      }
    };
  }, [drawFrame, inputMode, pluckBus, webglLive]);

  // Adaptive requestAnimationFrame loop in camera mode
  useEffect(() => {
    if (inputMode !== 'camera') {
      return;
    }

    if (camera.status !== 'ready' || trackingStatus !== 'ready' || !landmarkerService) {
      gestureEngine.reset();
      pluckHighlightsRef.current.clear();
      lastFrameRef.current = null;
      drawFrame(null, false);
      return;
    }

    let rafId = 0;
    let cancelled = false;
    let lastInferenceRunMs = -Infinity;
    let lastInferenceDurationMs = 0;
    let smoothedFps = 0;
    let lastTelemetryPushMs = -Infinity;
    let lastPublishedHandCount = -1;

    const tick = () => {
      if (cancelled) {
        return;
      }

      const videoEl = videoRef.current;
      const nowMs = performance.now();
      const targetIntervalMs = Math.min(
        MAX_INFERENCE_INTERVAL_MS,
        Math.max(MIN_INFERENCE_INTERVAL_MS, lastInferenceDurationMs * 1.6),
      );

      if (
        videoEl &&
        !document.hidden &&
        videoEl.readyState >= 2 &&
        nowMs - lastInferenceRunMs >= targetIntervalMs
      ) {
        try {
          const frame = landmarkerService.detectForVideo(videoEl, nowMs);
          if (frame) {
            const deltaMs = Number.isFinite(lastInferenceRunMs)
              ? Math.max(1, nowMs - lastInferenceRunMs)
              : targetIntervalMs;
            const instantFps = Math.min(60, 1000 / deltaMs);
            smoothedFps =
              smoothedFps === 0 ? instantFps : smoothedFps * 0.75 + instantFps * 0.25;

            lastInferenceRunMs = nowMs;
            lastInferenceDurationMs = frame.inferenceMs;
            lastFrameRef.current = frame;

            gestureEngine.processFrame(frame, strings, handModeRef.current, pluckBus);
            onTrackingFrameRef.current?.(frame);
            drawFrame(frame, showOverlayRef.current);

            const handCount = frame.hands.length;
            if (
              handCount !== lastPublishedHandCount ||
              nowMs - lastTelemetryPushMs >= TELEMETRY_THROTTLE_MS
            ) {
              lastPublishedHandCount = handCount;
              lastTelemetryPushMs = nowMs;
              publishTelemetry({
                handCount,
                inferenceMs: frame.inferenceMs,
                fps: Math.round(smoothedFps),
                handednessLabel: summarizeHandedness(frame),
                demoActive: false,
                demoX: 0.5,
                demoY: 0.5,
              });
            }
          }
        } catch (error: unknown) {
          const message =
            error instanceof Error && error.message.trim().length > 0
              ? error.message
              : 'Hand Landmarker inference failed.';
          onTrackingRuntimeError(message);
          return;
        }
      } else if (pluckHighlightsRef.current.size > 0 && !webglLive) {
        drawFrame(lastFrameRef.current, showOverlayRef.current);
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const highlights = pluckHighlightsRef.current;
    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      gestureEngine.reset();
      highlights.clear();
    };
  }, [
    camera.status,
    drawFrame,
    gestureEngine,
    inputMode,
    landmarkerService,
    onTrackingRuntimeError,
    pluckBus,
    publishTelemetry,
    strings,
    trackingStatus,
    webglLive,
  ]);

  // Initialize Demo mode canvas frame
  useEffect(() => {
    if (inputMode !== 'demo') {
      return;
    }
    const frame = demoTracker.getCurrentFrame();
    lastFrameRef.current = frame;
    gestureEngine.processFrame(frame, strings, handModeRef.current, pluckBus);
    onTrackingFrameRef.current?.(frame);
    drawFrame(frame, true);
    const pos = demoTracker.getPosition();
    publishTelemetry({
      handCount: frame.hands.length,
      inferenceMs: 0,
      fps: 0,
      handednessLabel: 'Simulated pointer',
      demoActive: demoTracker.isActive(),
      demoX: pos.x,
      demoY: pos.y,
    });
  }, [
    demoTracker,
    drawFrame,
    gestureEngine,
    inputMode,
    pluckBus,
    publishTelemetry,
    strings,
  ]);

  const applyDemoFrame = useCallback(
    (frame: TrackingFrame) => {
      lastFrameRef.current = frame;
      gestureEngine.processFrame(frame, strings, handModeRef.current, pluckBus);
      onTrackingFrameRef.current?.(frame);
      drawFrame(frame, true);
      const pos = demoTracker.getPosition();
      publishTelemetry({
        handCount: frame.hands.length,
        inferenceMs: 0,
        fps: 0,
        handednessLabel: demoTracker.isActive() ? 'Simulated pointer' : 'Idle',
        demoActive: demoTracker.isActive(),
        demoX: pos.x,
        demoY: pos.y,
      });
    },
    [demoTracker, drawFrame, gestureEngine, pluckBus, publishTelemetry, strings],
  );

  const updateDemoPointerAt = useCallback(
    (clientX: number, clientY: number, target: HTMLElement) => {
      if (
        inputMode !== 'demo' ||
        !Number.isFinite(clientX) ||
        !Number.isFinite(clientY)
      ) {
        return;
      }

      if (webglLive) {
        const stageFrame = target.closest('.instrument-stage-frame');
        const stageRect = stageFrame?.getBoundingClientRect();
        if (stageRect && stageRect.width > 0 && stageRect.height > 0) {
          const aspect = stageRect.width / Math.max(1, stageRect.height);
          const visibleHalfY = STAGE_PLANE_MARGIN_HALF_EXTENT / Math.min(1, aspect);
          const visibleHalfX = STAGE_PLANE_MARGIN_HALF_EXTENT * Math.max(1, aspect);
          const relX = (clientX - stageRect.left) / stageRect.width;
          const relY = (clientY - stageRect.top) / stageRect.height;
          const planeX = (relX * 2 - 1) * visibleHalfX;
          const planeY = (1 - relY * 2) * visibleHalfY;
          const canonicalX = Math.min(1, Math.max(0, 0.5 + planeX * 0.5));
          const canonicalY = Math.min(1, Math.max(0, 0.5 - planeY * 0.5));
          const frame = demoTracker.setPointerPosition(canonicalX, canonicalY);
          applyDemoFrame(frame);
          return;
        }
      }

      const rect = target.getBoundingClientRect();
      const frame = demoTracker.setPointerFromClientCoords(clientX, clientY, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
      applyDemoFrame(frame);
    },
    [applyDemoFrame, demoTracker, inputMode, webglLive],
  );

  const handleDemoPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    updateDemoPointerAt(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    updateDemoPointerAt(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoPointerLeave = () => {
    if (inputMode !== 'demo') {
      return;
    }
    applyDemoFrame(demoTracker.leaveStage());
  };

  const handleDemoKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (inputMode !== 'demo') {
      return;
    }
    const direction = keyToDemoDirection(event.key);
    if (!direction) {
      return;
    }
    event.preventDefault();
    const stepMultiplier = event.shiftKey ? 2 : 1;
    applyDemoFrame(demoTracker.moveDirection(direction, stepMultiplier));
  };

  const isCameraDenied = inputMode === 'camera' && camera.status === 'denied';
  const isCameraUnavailableOrError =
    inputMode === 'camera' &&
    (camera.status === 'unavailable' || camera.status === 'error');
  const isModelError =
    inputMode === 'camera' && camera.status === 'ready' && trackingStatus === 'error';
  const isModelLoading =
    inputMode === 'camera' && camera.status === 'ready' && trackingStatus === 'loading';
  const isCameraRequesting = inputMode === 'camera' && camera.status === 'requesting';

  const hasCameraBlockingOverlay =
    isCameraDenied ||
    isCameraUnavailableOrError ||
    isModelError ||
    isModelLoading ||
    isCameraRequesting;

  const useCameraPip =
    inputMode === 'camera' &&
    webglLive &&
    camera.status === 'ready' &&
    trackingStatus === 'ready' &&
    !hasCameraBlockingOverlay;

  return (
    <div
      className={`camera-preview-shell${
        useCameraPip ? ' camera-preview-shell--pip-mode' : ''
      }`}
    >
      <div className="preview-toolbar">
        <div className="preview-status-group">
          {inputMode === 'demo' ? (
            <span className="mode-pill mode-pill--demo" role="status">
              DEMO MODE — Simulated fingertip
            </span>
          ) : (
            <span
              className={`mode-pill ${
                trackingStatus === 'ready' && camera.status === 'ready'
                  ? 'mode-pill--live'
                  : isCameraDenied || isCameraUnavailableOrError || isModelError
                    ? 'mode-pill--error'
                    : 'mode-pill--pending'
              }`}
              role="status"
            >
              {camera.status === 'requesting'
                ? 'REQUESTING CAMERA'
                : isCameraDenied
                  ? 'CAMERA DENIED'
                  : isCameraUnavailableOrError
                    ? 'CAMERA UNAVAILABLE'
                    : isModelLoading
                      ? 'LOADING MODEL'
                      : isModelError
                        ? 'MODEL ERROR'
                        : 'CAMERA TRACKING LIVE'}
            </span>
          )}

          {inputMode === 'camera' &&
          camera.status === 'ready' &&
          trackingStatus === 'ready' ? (
            <div className="preview-telemetry mono-readout" aria-live="off">
              <span>HANDS: {telemetry.handCount}</span>
              <span>INF: {telemetry.inferenceMs.toFixed(1)} ms</span>
              <span>RATE: {telemetry.fps} Hz</span>
              <span>PLUCKS: {pluckCount}</span>
            </div>
          ) : null}

          {inputMode === 'demo' ? (
            <div className="preview-telemetry mono-readout">
              <span>
                POINTER:{' '}
                {telemetry.demoActive
                  ? `${telemetry.demoX.toFixed(2)}, ${telemetry.demoY.toFixed(2)}`
                  : 'MOVE OR PRESS ARROWS'}
              </span>
              <span>
                PLUCKS: {pluckCount}
                {lastPluck ? ` · ${lastPluck.note}` : ''}
              </span>
            </div>
          ) : null}
        </div>

        <div className="preview-actions">
          {inputMode === 'camera' ? (
            <>
              {camera.devices.length > 1 ? (
                <label className="device-select-wrap">
                  <span className="sr-only">Camera device</span>
                  <select
                    aria-label="Camera device"
                    className="device-select"
                    value={camera.selectedDeviceId ?? ''}
                    onChange={(event) => {
                      void camera.switchDevice(event.target.value);
                    }}
                  >
                    {camera.devices.map((device) => (
                      <option key={device.deviceId} value={device.deviceId}>
                        {device.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              {useCameraPip ? (
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-pressed={showCameraPreview}
                  onClick={() => {
                    setShowCameraPreview((prev) => !prev);
                  }}
                >
                  <PictureInPicture2 size={14} aria-hidden="true" />
                  {showCameraPreview ? 'Hide preview' : 'Show preview'}
                </button>
              ) : null}

              {camera.status === 'ready' ? (
                <button
                  type="button"
                  className="btn btn-compact"
                  aria-pressed={showLandmarkOverlay}
                  onClick={onToggleLandmarkOverlay}
                >
                  {showLandmarkOverlay ? (
                    <>
                      <EyeOff size={14} aria-hidden="true" />
                      Hide landmarks
                    </>
                  ) : (
                    <>
                      <Eye size={14} aria-hidden="true" />
                      Show landmarks
                    </>
                  )}
                </button>
              ) : null}

              <button type="button" className="btn btn-compact" onClick={onStopCamera}>
                <Square size={13} aria-hidden="true" />
                Stop camera
              </button>
            </>
          ) : (
            <>
              {cameraSupported ? (
                <button
                  type="button"
                  className="btn btn-compact"
                  onClick={onSwitchToCamera}
                >
                  <Camera size={14} aria-hidden="true" />
                  Enable camera
                </button>
              ) : null}
              <button type="button" className="btn btn-compact" onClick={onExitDemo}>
                Exit demo
              </button>
            </>
          )}
        </div>
      </div>

      {inputMode === 'camera' ? (
        <div
          ref={viewportRef}
          className={`camera-stage-viewport${
            useCameraPip
              ? showCameraPreview
                ? ' camera-stage-viewport--pip'
                : ' camera-stage-viewport--pip-hidden'
              : ''
          }`}
        >
          <video
            ref={videoRef}
            className="camera-video-feed"
            autoPlay
            muted
            playsInline
            aria-label="Mirrored local webcam preview"
          />
          <canvas
            ref={canvasRef}
            className="camera-overlay-canvas"
            aria-label="Hand landmark overlay"
          />

          {isCameraRequesting ? (
            <div className="stage-state-overlay" role="status">
              <Loader2 size={22} className="spin-icon" aria-hidden="true" />
              <p className="stage-state-title">Waiting for camera permission</p>
              <p className="stage-state-detail">{camera.detail}</p>
            </div>
          ) : null}

          {isModelLoading ? (
            <div className="stage-state-overlay" role="status">
              <Loader2 size={22} className="spin-icon" aria-hidden="true" />
              <p className="stage-state-title">Initializing local hand tracking</p>
              <p className="stage-state-detail">
                Loading on-device MediaPipe Vision WASM and hand landmarker model…
              </p>
            </div>
          ) : null}

          {isCameraDenied ? (
            <div className="stage-state-overlay stage-state-overlay--error" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <p className="stage-state-title">Camera permission denied</p>
              <p className="stage-state-detail">{camera.detail}</p>
              <div className="stage-state-actions">
                <button type="button" className="btn btn-primary" onClick={onRetryCamera}>
                  <RefreshCw size={15} aria-hidden="true" />
                  Retry camera
                </button>
                <button type="button" className="btn" onClick={onSwitchToDemo}>
                  <MousePointer2 size={15} aria-hidden="true" />
                  Switch to demo
                </button>
              </div>
            </div>
          ) : null}

          {isCameraUnavailableOrError ? (
            <div className="stage-state-overlay stage-state-overlay--error" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <p className="stage-state-title">Camera unavailable</p>
              <p className="stage-state-detail">{camera.detail}</p>
              <div className="stage-state-actions">
                <button type="button" className="btn btn-primary" onClick={onRetryCamera}>
                  <RefreshCw size={15} aria-hidden="true" />
                  Retry camera
                </button>
                <button type="button" className="btn" onClick={onSwitchToDemo}>
                  <MousePointer2 size={15} aria-hidden="true" />
                  Switch to demo
                </button>
              </div>
            </div>
          ) : null}

          {isModelError ? (
            <div className="stage-state-overlay stage-state-overlay--error" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <p className="stage-state-title">Hand tracking model failed to load</p>
              <p className="stage-state-detail">
                {trackingError ??
                  'Unable to initialize local MediaPipe Hand Landmarker assets.'}
              </p>
              <div className="stage-state-actions">
                <button type="button" className="btn btn-primary" onClick={onRetryModel}>
                  <RefreshCw size={15} aria-hidden="true" />
                  Retry model
                </button>
                <button type="button" className="btn" onClick={onSwitchToDemo}>
                  <MousePointer2 size={15} aria-hidden="true" />
                  Switch to demo
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          ref={viewportRef}
          className={`camera-stage-viewport demo-stage-surface${
            webglLive ? ' demo-stage-surface--overlay' : ''
          }`}
          tabIndex={0}
          role="region"
          aria-label="Simulated demo fingertip stage. Move your pointer or press Arrow keys to move the simulated fingertip."
          onPointerMove={handleDemoPointerMove}
          onPointerDown={handleDemoPointerMove}
          onMouseMove={handleDemoMouseMove}
          onPointerLeave={handleDemoPointerLeave}
          onKeyDown={handleDemoKeyDown}
        >
          {!webglLive ? <div className="demo-stage-grid" aria-hidden="true" /> : null}
          <canvas
            ref={canvasRef}
            className="camera-overlay-canvas"
            aria-label="Simulated demo fingertip canvas"
          />
          {!telemetry.demoActive ? (
            <div className="demo-stage-hint">
              <MousePointer2 size={18} aria-hidden="true" />
              <p className="demo-stage-hint-title">{DEMO_TRACKER_LABEL}</p>
              <p className="demo-stage-hint-copy">
                Move your pointer across this stage, or focus here and press Arrow keys
                (or keys 1–0) to play the strings.
              </p>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
