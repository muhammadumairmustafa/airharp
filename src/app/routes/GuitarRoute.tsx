import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import {
  ArrowLeft,
  Camera,
  Eye,
  EyeOff,
  Guitar,
  Loader2,
  Maximize2,
  Minimize2,
  MousePointer2,
  RefreshCw,
  Square,
  Trash2,
  TriangleAlert,
  Undo2,
  Volume2,
} from 'lucide-react';
import { buildInitialSystemStatus } from '@/app/state/capabilities';
import type { TrackingStatus } from '@/app/state/statusModel';
import { useAppState } from '@/app/state/useAppState';
import {
  GUITAR_PRESET_LIST,
  getGuitarPreset,
  type GuitarPresetId,
} from '@/audio/PresetRegistry';
import type { CameraService } from '@/camera/CameraService';
import { useCamera } from '@/camera/useCamera';
import { renderGuitarOverlay } from '@/components/guitar/guitarRenderer';
import { PrivacyGate } from '@/components/overlays/PrivacyGate';
import {
  AirGuitarEngine,
  mapVerticalPositionToGuitarNote,
  type DrawnGuitarString,
  type HandPinchState,
  type StretchPreview,
} from '@/guitar/AirGuitarEngine';
import type { InputMode, RootNote, ScaleType } from '@/instrument/InstrumentConfig';
import { NOTE_NAMES } from '@/instrument/ScaleMapper';
import { DemoTracker } from '@/vision/DemoTracker';
import { HandLandmarkerService } from '@/vision/HandLandmarkerService';
import type { TrackingFrame } from '@/vision/landmarkTypes';

export interface GuitarRouteProps {
  readonly cameraService?: CameraService;
  readonly createHandLandmarkerService?: () => HandLandmarkerService;
  readonly demoTracker?: DemoTracker;
}

const MIN_INFERENCE_INTERVAL_MS = 33;
const MAX_INFERENCE_INTERVAL_MS = 100;
const HIGHLIGHT_DURATION_MS = 460;

export function GuitarRoute({
  cameraService,
  createHandLandmarkerService,
  demoTracker: providedDemoTracker,
}: GuitarRouteProps = {}) {
  const {
    settings,
    systemStatus,
    audioStatus,
    unlockAudio,
    recoverAudio,
    setSoundPresetDefinition,
    setCameraSubsystem,
    setTrackingSubsystem,
    pluckBus,
    lastPluck,
    pluckCount,
    navigate,
    setShowLandmarkOverlay,
  } = useAppState();

  const camera = useCamera(cameraService ? { service: cameraService } : undefined);
  const [demoTracker] = useState<DemoTracker>(
    () => providedDemoTracker ?? new DemoTracker(),
  );
  const [guitarEngine] = useState<AirGuitarEngine>(
    () =>
      new AirGuitarEngine({
        rootNote: 'E',
        scale: 'pentatonic',
      }),
  );

  const [guitarPresetId, setGuitarPresetId] = useState<GuitarPresetId>('acoustic-guitar');
  const [guitarRootNote, setGuitarRootNote] = useState<RootNote>('E');
  const [guitarScale, setGuitarScale] = useState<ScaleType | 'chromatic'>('pentatonic');
  const [drawnStrings, setDrawnStrings] = useState<readonly DrawnGuitarString[]>([]);
  const [inputMode, setInputMode] = useState<InputMode>('unselected');
  const [trackingStatus, setTrackingStatus] = useState<TrackingStatus>('inactive');
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [handCount, setHandCount] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const stageSectionRef = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const landmarkerRef = useRef<HandLandmarkerService | null>(null);
  const [landmarkerInstance, setLandmarkerInstance] =
    useState<HandLandmarkerService | null>(null);

  const lastFrameRef = useRef<TrackingFrame | null>(null);
  const previewRef = useRef<StretchPreview | null>(null);
  const demoDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const demoDragPreviewRef = useRef<StretchPreview | null>(null);
  const pinchStatesRef = useRef<readonly HandPinchState[]>([]);
  const highlightsRef = useRef<Map<string, number>>(new Map());
  const showOverlayRef = useRef<boolean>(settings.showLandmarkOverlay);
  const sessionTokenRef = useRef(0);

  const [canvasSize, setCanvasSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({ width: 960, height: 540 });

  useEffect(() => {
    showOverlayRef.current = settings.showLandmarkOverlay;
  }, [settings.showLandmarkOverlay]);

  // Apply guitar preset while active on GuitarRoute
  useEffect(() => {
    setSoundPresetDefinition(getGuitarPreset(guitarPresetId));
  }, [guitarPresetId, setSoundPresetDefinition]);

  useEffect(() => {
    guitarEngine.setMusicalContext(guitarRootNote, guitarScale);
  }, [guitarEngine, guitarRootNote, guitarScale]);

  useEffect(() => {
    setCameraSubsystem({ status: camera.status, detail: camera.detail });
  }, [camera.detail, camera.status, setCameraSubsystem]);

  useEffect(() => {
    const detail =
      trackingStatus === 'demo'
        ? 'Air Guitar Demo (Drag to stretch strings, swipe to strum)'
        : trackingStatus === 'ready'
          ? 'Air Guitar local camera tracking active'
          : 'Air Guitar standby';
    setTrackingSubsystem({ status: trackingStatus, detail });
  }, [setTrackingSubsystem, trackingStatus]);

  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      landmarkerRef.current?.dispose();
      landmarkerRef.current = null;
      demoTracker.reset();
      guitarEngine.resetTracking();
      const standby = buildInitialSystemStatus();
      setCameraSubsystem(standby.camera);
      setTrackingSubsystem(standby.tracking);
    };
  }, [demoTracker, guitarEngine, setCameraSubsystem, setTrackingSubsystem]);

  // Keep canvas size synced to full video viewport
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }

    const syncSize = () => {
      const rect = viewport.getBoundingClientRect();
      const width = rect.width > 0 ? Math.round(rect.width) : 960;
      const height = rect.height > 0 ? Math.round(rect.height) : 540;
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
  }, [inputMode]);

  // Attach MediaStream to the full-stage mirrored <video>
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
        // Ignore unimplemented play() errors in test environments.
      }
    }
    return () => {
      videoEl.srcObject = null;
    };
  }, [camera.stream, inputMode]);

  const drawOverlay = useCallback(() => {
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
    for (const [id, triggeredAt] of highlightsRef.current.entries()) {
      const elapsed = nowMs - triggeredAt;
      if (elapsed >= HIGHLIGHT_DURATION_MS) {
        highlightsRef.current.delete(id);
        continue;
      }
      activeHighlights.set(id, 1 - Math.max(0, elapsed) / HIGHLIGHT_DURATION_MS);
    }

    renderGuitarOverlay(ctx, canvasSize.width, canvasSize.height, lastFrameRef.current, {
      videoWidth: videoRef.current?.videoWidth ?? 0,
      videoHeight: videoRef.current?.videoHeight ?? 0,
      showLandmarks: showOverlayRef.current,
      strings: guitarEngine.getStrings(),
      preview: previewRef.current,
      demoDragPreview: demoDragPreviewRef.current,
      pinchStates: pinchStatesRef.current,
      stringHighlights: activeHighlights,
      reducedMotion: systemStatus.environment.prefersReducedMotion,
    });
  }, [
    canvasSize.height,
    canvasSize.width,
    guitarEngine,
    systemStatus.environment.prefersReducedMotion,
  ]);

  // Animate string vibration over the video whenever a string is plucked
  useEffect(() => {
    let rafId = 0;
    let cancelled = false;

    const tickDecay = () => {
      if (cancelled) {
        return;
      }
      drawOverlay();
      if (highlightsRef.current.size > 0) {
        rafId = window.requestAnimationFrame(tickDecay);
      } else {
        rafId = 0;
      }
    };

    const unsubscribe = pluckBus.subscribe((event) => {
      highlightsRef.current.set(event.stringId, performance.now());
      drawOverlay();
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(tickDecay);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [drawOverlay, pluckBus]);

  const initializeLandmarker = useCallback(
    async (sessionToken: number) => {
      if (!landmarkerRef.current) {
        const service = createHandLandmarkerService
          ? createHandLandmarkerService()
          : new HandLandmarkerService({ mirrorX: true, numHands: 2 });
        landmarkerRef.current = service;
        setLandmarkerInstance(service);
      }
      const service = landmarkerRef.current;
      setTrackingError(null);
      setTrackingStatus('loading');

      try {
        await service.initialize();
        if (sessionTokenRef.current !== sessionToken) {
          service.dispose();
          return;
        }
        setTrackingStatus('ready');
      } catch (error: unknown) {
        if (sessionTokenRef.current !== sessionToken) {
          return;
        }
        setTrackingError(
          error instanceof Error ? error.message : 'Failed to load Hand Landmarker.',
        );
        setTrackingStatus('error');
      }
    },
    [createHandLandmarkerService],
  );

  const handleEnableCamera = useCallback(() => {
    setSoundPresetDefinition(getGuitarPreset(guitarPresetId));
    void unlockAudio();
    const sessionToken = ++sessionTokenRef.current;
    demoTracker.reset();
    guitarEngine.resetTracking();
    setInputMode('camera');
    setTrackingError(null);
    setTrackingStatus('inactive');

    void (async () => {
      const started = await camera.start();
      if (sessionTokenRef.current !== sessionToken) {
        return;
      }
      if (!started) {
        setTrackingStatus('inactive');
        return;
      }
      await initializeLandmarker(sessionToken);
    })();
  }, [
    camera,
    demoTracker,
    guitarEngine,
    guitarPresetId,
    initializeLandmarker,
    setSoundPresetDefinition,
    unlockAudio,
  ]);

  const handleSwitchToDemo = useCallback(() => {
    setSoundPresetDefinition(getGuitarPreset(guitarPresetId));
    void unlockAudio();
    sessionTokenRef.current += 1;
    camera.stop();
    if (landmarkerRef.current) {
      landmarkerRef.current.dispose();
      landmarkerRef.current = null;
      setLandmarkerInstance(null);
    }
    demoTracker.reset();
    guitarEngine.resetTracking();
    setTrackingError(null);
    setInputMode('demo');
    setTrackingStatus('demo');
  }, [
    camera,
    demoTracker,
    guitarEngine,
    guitarPresetId,
    setSoundPresetDefinition,
    unlockAudio,
  ]);

  const handleStopCamera = useCallback(() => {
    sessionTokenRef.current += 1;
    camera.stop();
    if (landmarkerRef.current) {
      landmarkerRef.current.dispose();
      landmarkerRef.current = null;
      setLandmarkerInstance(null);
    }
    guitarEngine.resetTracking();
    lastFrameRef.current = null;
    previewRef.current = null;
    pinchStatesRef.current = [];
    setTrackingStatus('inactive');
    setInputMode('unselected');
  }, [camera, guitarEngine]);

  // Real-time two-hand camera inference loop directly over full-stage video
  useEffect(() => {
    if (
      inputMode !== 'camera' ||
      camera.status !== 'ready' ||
      trackingStatus !== 'ready' ||
      !landmarkerInstance
    ) {
      return;
    }

    let rafId = 0;
    let cancelled = false;
    let lastInferenceRunMs = -Infinity;
    let lastInferenceDurationMs = 0;
    let smoothedFps = 0;
    let lastUiUpdateMs = -Infinity;

    const tick = () => {
      if (cancelled) {
        return;
      }
      const videoEl = videoRef.current;
      const nowMs = performance.now();
      const interval = Math.min(
        MAX_INFERENCE_INTERVAL_MS,
        Math.max(MIN_INFERENCE_INTERVAL_MS, lastInferenceDurationMs * 1.6),
      );

      if (
        videoEl &&
        !document.hidden &&
        videoEl.readyState >= 2 &&
        nowMs - lastInferenceRunMs >= interval
      ) {
        try {
          const frame = landmarkerInstance.detectForVideo(videoEl, nowMs);
          if (frame) {
            const deltaMs = Number.isFinite(lastInferenceRunMs)
              ? Math.max(1, nowMs - lastInferenceRunMs)
              : interval;
            const instantFps = Math.min(60, 1000 / deltaMs);
            smoothedFps =
              smoothedFps === 0 ? instantFps : smoothedFps * 0.75 + instantFps * 0.25;
            lastInferenceRunMs = nowMs;
            lastInferenceDurationMs = frame.inferenceMs;
            lastFrameRef.current = frame;

            const result = guitarEngine.processFrame(frame, pluckBus);
            previewRef.current = result.preview;
            pinchStatesRef.current = result.pinchStates;
            if (result.createdString) {
              setDrawnStrings(result.strings);
            }

            if (nowMs - lastUiUpdateMs >= 200) {
              lastUiUpdateMs = nowMs;
              setHandCount(frame.hands.length);
              setFps(Math.round(smoothedFps));
            }
            drawOverlay();
          }
        } catch (error: unknown) {
          setTrackingError(
            error instanceof Error ? error.message : 'Hand Landmarker inference failed.',
          );
          setTrackingStatus('error');
          return;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [
    camera.status,
    drawOverlay,
    guitarEngine,
    inputMode,
    landmarkerInstance,
    pluckBus,
    trackingStatus,
  ]);

  // Demo mode pointer: drag to stretch & create string; move freely to strum placed strings
  const toNormalizedCoords = (
    clientX: number,
    clientY: number,
    target: HTMLElement,
  ): { x: number; y: number } | null => {
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    return {
      x: Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (clientY - rect.top) / rect.height)),
    };
  };

  const beginDemoDrag = (clientX: number, clientY: number, target: HTMLElement) => {
    if (inputMode !== 'demo' || demoDragStartRef.current) {
      return;
    }
    if (audioStatus === 'locked') {
      void unlockAudio();
    }
    const point = toNormalizedCoords(clientX, clientY, target);
    if (!point) {
      return;
    }
    demoDragStartRef.current = point;
    const pitch = mapVerticalPositionToGuitarNote(point.y, guitarRootNote, guitarScale);
    demoDragPreviewRef.current = {
      x1: point.x,
      y1: point.y,
      x2: point.x,
      y2: point.y,
      length: 0,
      readyToCommit: false,
      midi: pitch.midi,
      note: pitch.note,
      frequencyHz: pitch.frequencyHz,
    };
    drawOverlay();
  };

  const moveDemoPointer = (clientX: number, clientY: number, target: HTMLElement) => {
    if (inputMode !== 'demo') {
      return;
    }
    const point = toNormalizedCoords(clientX, clientY, target);
    if (!point) {
      return;
    }

    if (demoDragStartRef.current) {
      const start = demoDragStartRef.current;
      const len = Math.hypot(point.x - start.x, point.y - start.y);
      const midY = (start.y + point.y) * 0.5;
      const pitch = mapVerticalPositionToGuitarNote(midY, guitarRootNote, guitarScale);
      demoDragPreviewRef.current = {
        x1: start.x,
        y1: start.y,
        x2: point.x,
        y2: point.y,
        length: len,
        readyToCommit: len >= 0.085,
        midi: pitch.midi,
        note: pitch.note,
        frequencyHz: pitch.frequencyHz,
      };
      drawOverlay();
      return;
    }

    const frame = demoTracker.setPointerPosition(point.x, point.y);
    lastFrameRef.current = frame;
    guitarEngine.processFrame(frame, pluckBus);
    drawOverlay();
  };

  const endDemoDrag = (clientX: number, clientY: number, target: HTMLElement) => {
    if (inputMode !== 'demo' || !demoDragStartRef.current) {
      return;
    }
    const start = demoDragStartRef.current;
    const end = toNormalizedCoords(clientX, clientY, target) ?? start;
    demoDragStartRef.current = null;
    demoDragPreviewRef.current = null;

    const created = guitarEngine.addStringFromEndpoints(
      start.x,
      start.y,
      end.x,
      end.y,
      performance.now(),
    );
    if (created) {
      setDrawnStrings(guitarEngine.getStrings());
    }
    drawOverlay();
  };

  const handleDemoPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    beginDemoDrag(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    moveDemoPointer(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    endDemoDrag(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    beginDemoDrag(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    moveDemoPointer(event.clientX, event.clientY, event.currentTarget);
  };

  const handleDemoMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    endDemoDrag(event.clientX, event.clientY, event.currentTarget);
  };

  const handleUndoString = () => {
    guitarEngine.undoLastString();
    setDrawnStrings(guitarEngine.getStrings());
    drawOverlay();
  };

  const handleClearStrings = () => {
    guitarEngine.clearStrings();
    setDrawnStrings([]);
    drawOverlay();
  };

  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
    };
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    const target = stageSectionRef.current;
    if (target && typeof target.requestFullscreen === 'function') {
      void target.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const cameraSupported =
    systemStatus.environment.isSecureContext && systemStatus.environment.hasMediaDevices;

  return (
    <div className="instrument-workspace guitar-workspace">
      <main className="instrument-stage guitar-stage-full">
        <section
          ref={stageSectionRef}
          className="instrument-stage-frame guitar-stage-frame"
          aria-label="AIRHARP Air Guitar video stage"
        >
          <div className="stage-header-meta mono-readout" style={{ zIndex: 3 }}>
            <span>
              AIR GUITAR · {drawnStrings.length} CUSTOM STRING
              {drawnStrings.length === 1 ? '' : 'S'} · {guitarRootNote}{' '}
              {guitarScale.toUpperCase()}
            </span>
            <span>
              {inputMode === 'camera'
                ? 'PINCH BOTH HANDS & STRETCH TO CREATE STRING · TOUCH TO PLAY'
                : inputMode === 'demo'
                  ? 'DRAG TO STRETCH A STRING · MOVE POINTER ACROSS STRINGS TO STRUM'
                  : 'CAMERA VIDEO OVERLAY MODE'}
            </span>
          </div>

          {audioStatus === 'locked' && inputMode !== 'unselected' ? (
            <div
              className="audio-suspended-banner"
              role="alert"
              style={{ zIndex: 3, position: 'relative' }}
            >
              <Volume2 size={15} aria-hidden="true" />
              <span>Sound is locked by the browser — click to hear guitar plucks.</span>
              <button
                type="button"
                className="btn btn-amber btn-compact"
                onClick={() => {
                  void unlockAudio();
                }}
              >
                Turn on sound
              </button>
            </div>
          ) : audioStatus === 'suspended' ? (
            <div
              className="audio-suspended-banner"
              role="alert"
              style={{ zIndex: 3, position: 'relative' }}
            >
              <Volume2 size={15} aria-hidden="true" />
              <span>Audio context suspended by the browser.</span>
              <button
                type="button"
                className="btn btn-amber btn-compact"
                onClick={() => {
                  void recoverAudio();
                }}
              >
                Resume audio
              </button>
            </div>
          ) : null}

          {inputMode === 'unselected' ? (
            <div className="stage-standby-layer">
              <PrivacyGate
                isSecureContext={systemStatus.environment.isSecureContext}
                hasMediaDevices={systemStatus.environment.hasMediaDevices}
                onEnableCamera={handleEnableCamera}
                onSelectDemo={handleSwitchToDemo}
              />
            </div>
          ) : (
            <div className="guitar-live-shell">
              <div className="preview-toolbar">
                <div className="preview-status-group">
                  <span
                    className={`mode-pill ${
                      inputMode === 'demo'
                        ? 'mode-pill--demo'
                        : trackingStatus === 'ready'
                          ? 'mode-pill--live'
                          : trackingStatus === 'error'
                            ? 'mode-pill--error'
                            : 'mode-pill--pending'
                    }`}
                  >
                    {inputMode === 'demo'
                      ? 'DEMO MODE — Drag to stretch, swipe to strum'
                      : trackingStatus === 'ready'
                        ? 'LIVE VIDEO AR GUITAR'
                        : trackingStatus === 'loading'
                          ? 'LOADING HAND TRACKER'
                          : 'CAMERA STANDBY'}
                  </span>

                  {inputMode === 'camera' && trackingStatus === 'ready' ? (
                    <div className="preview-telemetry mono-readout">
                      <span>HANDS: {handCount}/2</span>
                      <span>RATE: {fps} Hz</span>
                      <span>PLUCKS: {pluckCount}</span>
                    </div>
                  ) : null}
                </div>

                <div className="preview-actions">
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={drawnStrings.length === 0}
                    onClick={handleUndoString}
                  >
                    <Undo2 size={14} aria-hidden="true" />
                    Undo string
                  </button>
                  <button
                    type="button"
                    className="btn btn-compact"
                    disabled={drawnStrings.length === 0}
                    onClick={handleClearStrings}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    Clear strings
                  </button>

                  <button
                    type="button"
                    className="btn btn-compact"
                    aria-pressed={isFullscreen}
                    onClick={handleToggleFullscreen}
                  >
                    {isFullscreen ? (
                      <>
                        <Minimize2 size={14} aria-hidden="true" />
                        Exit fullscreen
                      </>
                    ) : (
                      <>
                        <Maximize2 size={14} aria-hidden="true" />
                        Fullscreen
                      </>
                    )}
                  </button>

                  {inputMode === 'camera' ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-compact"
                        aria-pressed={settings.showLandmarkOverlay}
                        onClick={() => {
                          setShowLandmarkOverlay(!settings.showLandmarkOverlay);
                        }}
                      >
                        {settings.showLandmarkOverlay ? (
                          <>
                            <EyeOff size={14} aria-hidden="true" />
                            Hide hands
                          </>
                        ) : (
                          <>
                            <Eye size={14} aria-hidden="true" />
                            Show hands
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-compact"
                        onClick={handleStopCamera}
                      >
                        <Square size={13} aria-hidden="true" />
                        Stop camera
                      </button>
                    </>
                  ) : cameraSupported ? (
                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={handleEnableCamera}
                    >
                      <Camera size={14} aria-hidden="true" />
                      Enable camera
                    </button>
                  ) : null}
                </div>
              </div>

              <div
                ref={viewportRef}
                className="guitar-video-viewport"
                role="region"
                aria-label="Air Guitar live video and string canvas"
                onPointerDown={handleDemoPointerDown}
                onPointerMove={handleDemoPointerMove}
                onPointerUp={handleDemoPointerUp}
                onMouseDown={handleDemoMouseDown}
                onMouseMove={handleDemoMouseMove}
                onMouseUp={handleDemoMouseUp}
              >
                {inputMode === 'camera' ? (
                  <video
                    ref={videoRef}
                    className="camera-video-feed guitar-video-cover"
                    autoPlay
                    muted
                    playsInline
                    aria-label="Full-stage mirrored webcam feed for Air Guitar"
                  />
                ) : (
                  <div className="demo-stage-grid" aria-hidden="true" />
                )}

                <canvas
                  ref={canvasRef}
                  className="camera-overlay-canvas"
                  aria-label="Air Guitar stretched strings overlay"
                />

                {inputMode === 'camera' && camera.status === 'requesting' ? (
                  <div className="stage-state-overlay" role="status">
                    <Loader2 size={22} className="spin-icon" aria-hidden="true" />
                    <p className="stage-state-title">Waiting for camera permission</p>
                    <p className="stage-state-detail">{camera.detail}</p>
                  </div>
                ) : null}

                {inputMode === 'camera' &&
                camera.status === 'ready' &&
                trackingStatus === 'loading' ? (
                  <div className="stage-state-overlay" role="status">
                    <Loader2 size={22} className="spin-icon" aria-hidden="true" />
                    <p className="stage-state-title">Initializing two-hand tracking</p>
                    <p className="stage-state-detail">
                      Loading on-device MediaPipe Hand Landmarker…
                    </p>
                  </div>
                ) : null}

                {inputMode === 'camera' &&
                (camera.status === 'denied' ||
                  camera.status === 'unavailable' ||
                  camera.status === 'error' ||
                  trackingStatus === 'error') ? (
                  <div
                    className="stage-state-overlay stage-state-overlay--error"
                    role="alert"
                  >
                    <TriangleAlert size={22} aria-hidden="true" />
                    <p className="stage-state-title">
                      {trackingStatus === 'error'
                        ? 'Hand tracking error'
                        : 'Camera unavailable'}
                    </p>
                    <p className="stage-state-detail">{trackingError ?? camera.detail}</p>
                    <div className="stage-state-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={handleEnableCamera}
                      >
                        <RefreshCw size={15} aria-hidden="true" />
                        Retry camera
                      </button>
                      <button type="button" className="btn" onClick={handleSwitchToDemo}>
                        <MousePointer2 size={15} aria-hidden="true" />
                        Try demo
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </main>

      <footer className="instrument-rail" aria-label="Air Guitar controls rail">
        <div className="rail-group mono-readout">
          <div className="rail-readout">
            <Guitar size={14} aria-hidden="true" />
            <span>
              {lastPluck
                ? `${lastPluck.note} · ${String(Math.round(lastPluck.frequencyHz))} Hz`
                : 'No pluck yet'}
            </span>
          </div>

          <label className="rail-readout">
            <span className="rail-readout-label">TONE</span>
            <select
              aria-label="Guitar tone"
              className="device-select"
              value={guitarPresetId}
              onChange={(event) => {
                setGuitarPresetId(event.target.value as GuitarPresetId);
              }}
            >
              {GUITAR_PRESET_LIST.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </label>

          <label className="rail-readout">
            <span className="rail-readout-label">KEY</span>
            <select
              aria-label="Guitar key"
              className="device-select"
              value={guitarRootNote}
              onChange={(event) => {
                setGuitarRootNote(event.target.value as RootNote);
              }}
            >
              {NOTE_NAMES.map((note) => (
                <option key={note} value={note}>
                  {note}
                </option>
              ))}
            </select>
          </label>

          <label className="rail-readout">
            <span className="rail-readout-label">SCALE</span>
            <select
              aria-label="Guitar scale"
              className="device-select"
              value={guitarScale}
              onChange={(event) => {
                setGuitarScale(event.target.value as ScaleType | 'chromatic');
              }}
            >
              <option value="pentatonic">Pentatonic</option>
              <option value="minor">Minor</option>
              <option value="major">Major</option>
              <option value="suspended">Suspended</option>
              <option value="chromatic">Chromatic</option>
            </select>
          </label>
        </div>

        <div className="rail-group">
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              navigate('instrument');
            }}
          >
            Switch to AIRHARP
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-compact"
            onClick={() => {
              navigate('landing');
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to landing
          </button>
        </div>
      </footer>
    </div>
  );
}
