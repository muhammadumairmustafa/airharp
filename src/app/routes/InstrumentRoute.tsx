import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Library,
  Settings2,
  SlidersHorizontal,
  Volume2,
} from 'lucide-react';
import { buildInitialSystemStatus } from '@/app/state/capabilities';
import type { RendererStatus, TrackingStatus } from '@/app/state/statusModel';
import { useAppState } from '@/app/state/useAppState';
import type { CameraService } from '@/camera/CameraService';
import { useCamera } from '@/camera/useCamera';
import { RecordingBar } from '@/components/controls/RecordingBar';
import { SettingsPanel } from '@/components/controls/SettingsPanel';
import { SoundPanel } from '@/components/controls/SoundPanel';
import { CalibrationTutorial } from '@/components/overlays/CalibrationTutorial';
import {
  CameraPreview,
  type TrackingTelemetry,
} from '@/components/overlays/CameraPreview';
import { PrivacyGate } from '@/components/overlays/PrivacyGate';
import { RecordingLibrary } from '@/components/overlays/RecordingLibrary';
import {
  InstrumentStage,
  type InstrumentStageHandle,
} from '@/components/stage/InstrumentStage';
import type { InputMode } from '@/instrument/InstrumentConfig';
import { createPluckEvent } from '@/instrument/PluckEvent';
import { DEMO_TRACKER_LABEL, DemoTracker } from '@/vision/DemoTracker';
import { HandLandmarkerService } from '@/vision/HandLandmarkerService';
import type { TrackingFrame } from '@/vision/landmarkTypes';
import type { WebGLRendererFactory } from '@/visuals/InstrumentScene';

export interface InstrumentRouteProps {
  readonly cameraService?: CameraService;
  readonly createHandLandmarkerService?: () => HandLandmarkerService;
  readonly demoTracker?: DemoTracker;
  readonly rendererFactory?: WebGLRendererFactory;
}

type StudioPanelId = 'none' | 'sound' | 'settings' | 'library';

const STANDBY_TRACKING_DETAIL =
  'Hand Landmarker standby; select Camera or Demo mode in the instrument.';

function formatInputRailLabel(
  inputMode: InputMode,
  cameraStatus: string,
  trackingStatus: TrackingStatus,
  telemetry: TrackingTelemetry | null,
): string {
  if (inputMode === 'unselected') {
    return 'Standby (Opt-in)';
  }
  if (inputMode === 'demo') {
    return telemetry?.demoActive
      ? `Demo (Simulated · ${telemetry.demoX.toFixed(2)}, ${telemetry.demoY.toFixed(2)})`
      : 'Demo (Simulated fingertip)';
  }
  if (cameraStatus === 'ready' && trackingStatus === 'ready') {
    return telemetry
      ? `Camera (${String(telemetry.handCount)} hand${telemetry.handCount === 1 ? '' : 's'} · ${String(telemetry.fps)} Hz)`
      : 'Camera (Tracking ready)';
  }
  return `Camera (${cameraStatus})`;
}

function clampCalibrationOffset(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(0.35, Math.max(-0.35, value));
}

function mapDigitKeyToStringIndex(key: string): number | null {
  if (key >= '1' && key <= '9') {
    return Number(key) - 1;
  }
  if (key === '0') {
    return 9;
  }
  return null;
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  return target.closest('input, textarea, select, [contenteditable="true"]') !== null;
}

export function InstrumentRoute({
  cameraService,
  createHandLandmarkerService,
  demoTracker: providedDemoTracker,
  rendererFactory,
}: InstrumentRouteProps = {}) {
  const {
    settings,
    calibration,
    setCalibration,
    setShowLandmarkOverlay,
    showNoteLabels,
    tutorialOpen,
    tutorialStep,
    setTutorialStep,
    dismissTutorial,
    reopenTutorial,
    systemStatus,
    audioStatus,
    unlockAudio,
    recoverAudio,
    setCameraSubsystem,
    setTrackingSubsystem,
    setRendererSubsystem,
    setStatusPanelOpen,
    pluckBus,
    strings,
    lastPluck,
    pluckCount,
    recordings,
    navigate,
  } = useAppState();

  const camera = useCamera(cameraService ? { service: cameraService } : undefined);
  const [demoTracker] = useState<DemoTracker>(
    () => providedDemoTracker ?? new DemoTracker(),
  );
  const landmarkerRef = useRef<HandLandmarkerService | null>(null);
  const [landmarkerInstance, setLandmarkerInstance] =
    useState<HandLandmarkerService | null>(null);

  const stageHandleRef = useRef<InstrumentStageHandle | null>(null);
  const latestFrameRef = useRef<TrackingFrame | null>(null);

  const [inputMode, setInputMode] = useState<InputMode>('unselected');
  const [trackingStatus, setTrackingStatus] = useState<TrackingStatus>('inactive');
  const [trackingDetail, setTrackingDetail] = useState<string>(STANDBY_TRACKING_DETAIL);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [telemetry, setTelemetry] = useState<TrackingTelemetry | null>(null);
  const [activePanel, setActivePanel] = useState<StudioPanelId>('none');
  const [calibrationFeedback, setCalibrationFeedback] = useState<string | null>(null);
  const sessionTokenRef = useRef(0);

  const soundTriggerRef = useRef<HTMLButtonElement | null>(null);
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const libraryTriggerRef = useRef<HTMLButtonElement | null>(null);

  const cameraSupported =
    systemStatus.environment.isSecureContext && systemStatus.environment.hasMediaDevices;

  // Sync live camera subsystem state into AppStateContext
  useEffect(() => {
    setCameraSubsystem({ status: camera.status, detail: camera.detail });
  }, [camera.detail, camera.status, setCameraSubsystem]);

  // Sync live tracking subsystem state into AppStateContext
  useEffect(() => {
    setTrackingSubsystem({ status: trackingStatus, detail: trackingDetail });
  }, [setTrackingSubsystem, trackingDetail, trackingStatus]);

  // Clean up tracking & reset AppStateContext on route unmount
  useEffect(() => {
    return () => {
      sessionTokenRef.current += 1;
      landmarkerRef.current?.dispose();
      landmarkerRef.current = null;
      demoTracker.reset();
      const standby = buildInitialSystemStatus();
      setCameraSubsystem(standby.camera);
      setTrackingSubsystem(standby.tracking);
    };
  }, [demoTracker, setCameraSubsystem, setTrackingSubsystem]);

  const closePanelWithFocusRestore = useCallback((closingPanel: StudioPanelId) => {
    setActivePanel('none');
    if (closingPanel === 'sound') {
      soundTriggerRef.current?.focus();
    } else if (closingPanel === 'settings') {
      settingsTriggerRef.current?.focus();
    } else if (closingPanel === 'library') {
      libraryTriggerRef.current?.focus();
    }
  }, []);

  // Global keyboard shortcuts (1-9, 0 to pluck strings 1-10; Escape closes panels)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activePanel !== 'none') {
        event.preventDefault();
        closePanelWithFocusRestore(activePanel);
        return;
      }

      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) {
        return;
      }
      if (isEditableEventTarget(event.target)) {
        return;
      }

      const stringIndex = mapDigitKeyToStringIndex(event.key);
      if (stringIndex === null) {
        return;
      }

      const targetString = strings[stringIndex];
      if (!targetString) {
        return;
      }

      event.preventDefault();
      if (audioStatus === 'locked') {
        void unlockAudio();
      } else if (audioStatus === 'suspended') {
        void recoverAudio();
      }
      pluckBus.emit(
        createPluckEvent({
          timestampMs: performance.now(),
          stringId: targetString.stringId,
          note: targetString.note,
          frequencyHz: targetString.frequencyHz,
          velocity: 0.78,
          handedness: 'unknown',
          fingerId: 'pointer',
          confidence: 1,
          source: 'demo',
        }),
      );
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    activePanel,
    audioStatus,
    closePanelWithFocusRestore,
    pluckBus,
    recoverAudio,
    strings,
    unlockAudio,
  ]);

  const ensureLandmarkerService = useCallback((): HandLandmarkerService => {
    if (!landmarkerRef.current) {
      const service = createHandLandmarkerService
        ? createHandLandmarkerService()
        : new HandLandmarkerService({ mirrorX: true });
      landmarkerRef.current = service;
      setLandmarkerInstance(service);
    }
    return landmarkerRef.current;
  }, [createHandLandmarkerService]);

  const initializeLandmarker = useCallback(
    async (sessionToken: number) => {
      const service = ensureLandmarkerService();
      setTrackingError(null);
      setTrackingStatus('loading');
      setTrackingDetail('Loading local MediaPipe Hand Landmarker model...');

      try {
        await service.initialize();
        if (sessionTokenRef.current !== sessionToken) {
          service.dispose();
          return;
        }
        setTrackingStatus('ready');
        setTrackingDetail('Hand Landmarker active (on-device VIDEO mode).');
      } catch (error: unknown) {
        if (sessionTokenRef.current !== sessionToken) {
          return;
        }
        const message =
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : 'Failed to initialize MediaPipe Hand Landmarker.';
        setTrackingError(message);
        setTrackingStatus('error');
        setTrackingDetail(message);
      }
    },
    [ensureLandmarkerService],
  );

  const handleEnableCamera = useCallback(() => {
    void unlockAudio();
    const sessionToken = ++sessionTokenRef.current;
    demoTracker.reset();
    latestFrameRef.current = null;
    setTelemetry(null);
    setCalibrationFeedback(null);
    setInputMode('camera');
    setTrackingError(null);
    setTrackingStatus('inactive');
    setTrackingDetail('Waiting for camera permission...');

    void (async () => {
      const started = await camera.start();
      if (sessionTokenRef.current !== sessionToken) {
        return;
      }
      if (!started) {
        setTrackingStatus('inactive');
        setTrackingDetail('Camera unavailable; hand tracking paused.');
        return;
      }

      await initializeLandmarker(sessionToken);
    })();
  }, [camera, demoTracker, initializeLandmarker, unlockAudio]);

  const handleRetryModel = useCallback(() => {
    const sessionToken = ++sessionTokenRef.current;
    void initializeLandmarker(sessionToken);
  }, [initializeLandmarker]);

  const handleStopCamera = useCallback(() => {
    sessionTokenRef.current += 1;
    camera.stop();
    if (landmarkerRef.current) {
      landmarkerRef.current.dispose();
      landmarkerRef.current = null;
      setLandmarkerInstance(null);
    }
    latestFrameRef.current = null;
    setTelemetry(null);
    setCalibrationFeedback(null);
    setTrackingError(null);
    setTrackingStatus('inactive');
    setTrackingDetail(STANDBY_TRACKING_DETAIL);
    setInputMode('unselected');
  }, [camera]);

  const handleSwitchToDemo = useCallback(() => {
    void unlockAudio();
    sessionTokenRef.current += 1;
    camera.stop();
    if (landmarkerRef.current) {
      landmarkerRef.current.dispose();
      landmarkerRef.current = null;
      setLandmarkerInstance(null);
    }
    demoTracker.reset();
    latestFrameRef.current = null;
    setTelemetry(null);
    setCalibrationFeedback(null);
    setTrackingError(null);
    setInputMode('demo');
    setTrackingStatus('demo');
    setTrackingDetail(DEMO_TRACKER_LABEL);
  }, [camera, demoTracker, unlockAudio]);

  const handleExitDemo = useCallback(() => {
    sessionTokenRef.current += 1;
    demoTracker.reset();
    latestFrameRef.current = null;
    setTelemetry(null);
    setCalibrationFeedback(null);
    setTrackingError(null);
    setTrackingStatus('inactive');
    setTrackingDetail(STANDBY_TRACKING_DETAIL);
    setInputMode('unselected');
  }, [demoTracker]);

  const handleTrackingRuntimeError = useCallback((message: string) => {
    setTrackingError(message);
    setTrackingStatus('error');
    setTrackingDetail(message);
  }, []);

  const toggleLandmarks = useCallback(() => {
    setCalibrationFeedback(null);
    setShowLandmarkOverlay(!settings.showLandmarkOverlay);
  }, [setShowLandmarkOverlay, settings.showLandmarkOverlay]);

  const handleTrackingFrame = useCallback((frame: TrackingFrame) => {
    latestFrameRef.current = frame;
    stageHandleRef.current?.updateTrackingFrame(frame);
  }, []);

  const handleContextStatusChange = useCallback(
    (status: RendererStatus, detail: string) => {
      setRendererSubsystem({ status, detail });
    },
    [setRendererSubsystem],
  );

  const handleSetCenter = useCallback(() => {
    const frame = latestFrameRef.current;
    const activeHand = frame?.hands[0];
    const indexTip =
      activeHand?.fingertips.find((tip) => tip.fingerId === 'index') ??
      activeHand?.fingertips[0];

    if (indexTip && frame) {
      const needsMirrorX = frame.source === 'camera' && !frame.mirroredX;
      const rawX = needsMirrorX ? 1 - indexTip.landmark.x : indexTip.landmark.x;
      const rawY = indexTip.landmark.y;
      setCalibration({
        ...calibration,
        offsetX: clampCalibrationOffset(0.5 - rawX),
        offsetY: clampCalibrationOffset(0.5 - rawY),
      });
      setCalibrationFeedback(null);
      setTutorialStep('pluck');
      return;
    }

    if (inputMode === 'demo') {
      const pos = demoTracker.getPosition();
      setCalibration({
        ...calibration,
        offsetX: clampCalibrationOffset(0.5 - pos.x),
        offsetY: clampCalibrationOffset(0.5 - pos.y),
      });
      setCalibrationFeedback(null);
      setTutorialStep('pluck');
      return;
    }

    setCalibrationFeedback(
      'No hand detected in frame yet — hold one hand comfortably in view, or press Skip.',
    );
  }, [calibration, demoTracker, inputMode, setCalibration, setTutorialStep]);

  const handleSkipCalibration = useCallback(() => {
    setCalibrationFeedback(null);
    setTutorialStep('pluck');
  }, [setTutorialStep]);

  const togglePanel = useCallback((panel: Exclude<StudioPanelId, 'none'>) => {
    setActivePanel((prev) => (prev === panel ? 'none' : panel));
  }, []);

  return (
    <div className="instrument-workspace">
      <div className="desktop-notice" role="status">
        Webcam-based spatial playing is designed for a desktop display. Controls remain
        accessible here for inspection.
      </div>

      <main className="instrument-stage">
        <section
          className="instrument-stage-frame"
          aria-label="AIRHARP spatial instrument stage"
        >
          <InstrumentStage
            ref={stageHandleRef}
            pluckBus={pluckBus}
            strings={strings}
            visualPreset={settings.visualPreset}
            qualityMode={settings.qualityMode}
            reducedMotion={systemStatus.environment.prefersReducedMotion}
            calibration={calibration}
            showNoteLabels={showNoteLabels}
            lastPluck={lastPluck}
            rendererStatus={systemStatus.renderer.status}
            rendererDetail={systemStatus.renderer.detail}
            rendererFactory={rendererFactory}
            onContextStatusChange={handleContextStatusChange}
          />

          <div className="stage-hud-overlay">
            <div className="stage-header-meta mono-readout">
              <span>
                FIELD: {settings.stringCount} STRINGS · {settings.rootNote}{' '}
                {settings.scale.toUpperCase()}
              </span>
              <span>
                RENDERER:{' '}
                {systemStatus.renderer.status === 'webgl2'
                  ? 'WEBGL2 ACTIVE'
                  : systemStatus.renderer.status === 'context-lost'
                    ? 'WEBGL2 CONTEXT LOST'
                    : '2D FALLBACK'}
              </span>
            </div>

            {audioStatus === 'locked' && inputMode !== 'unselected' ? (
              <div className="audio-suspended-banner" role="alert">
                <Volume2 size={15} aria-hidden="true" />
                <span>Sound is locked by the browser — click to hear plucks.</span>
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
              <div className="audio-suspended-banner" role="alert">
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
                {systemStatus.renderer.status !== 'webgl2' ? (
                  <div className="stage-strings-blueprint stage-strings-blueprint--backdrop">
                    <svg
                      viewBox="0 0 800 260"
                      style={{ width: '100%', maxHeight: '240px', display: 'block' }}
                      role="img"
                      aria-label={`Standby layout showing ${String(settings.stringCount)} virtual string slots`}
                    >
                      <line
                        x1="48"
                        y1="24"
                        x2="752"
                        y2="24"
                        stroke="rgba(232,238,247,0.12)"
                        strokeWidth="1"
                      />
                      <line
                        x1="48"
                        y1="236"
                        x2="752"
                        y2="236"
                        stroke="rgba(232,238,247,0.12)"
                        strokeWidth="1"
                      />
                      {strings.map((virtualString) => {
                        const x = 800 * virtualString.x;
                        return (
                          <g key={virtualString.stringId}>
                            <line
                              x1={x}
                              y1="24"
                              x2={x}
                              y2="236"
                              stroke="rgba(54,217,245,0.22)"
                              strokeWidth="1.25"
                            />
                            <text
                              x={x}
                              y="252"
                              textAnchor="middle"
                              fill="rgba(157,168,184,0.55)"
                              fontSize="9.5"
                              fontFamily="JetBrains Mono, monospace"
                            >
                              S{String(virtualString.index + 1).padStart(2, '0')}
                            </text>
                          </g>
                        );
                      })}
                    </svg>
                  </div>
                ) : null}

                <PrivacyGate
                  isSecureContext={systemStatus.environment.isSecureContext}
                  hasMediaDevices={systemStatus.environment.hasMediaDevices}
                  onEnableCamera={handleEnableCamera}
                  onSelectDemo={handleSwitchToDemo}
                />
              </div>
            ) : (
              <>
                <CalibrationTutorial
                  open={tutorialOpen}
                  step={tutorialStep}
                  inputMode={inputMode}
                  calibrationFeedback={calibrationFeedback}
                  onSetCenter={handleSetCenter}
                  onSkipCalibration={handleSkipCalibration}
                  onDismiss={dismissTutorial}
                />

                <CameraPreview
                  inputMode={inputMode}
                  camera={camera}
                  trackingStatus={trackingStatus}
                  trackingError={trackingError}
                  showLandmarkOverlay={settings.showLandmarkOverlay}
                  cameraSupported={cameraSupported}
                  landmarkerService={landmarkerInstance}
                  demoTracker={demoTracker}
                  strings={strings}
                  handMode={settings.handMode}
                  pluckBus={pluckBus}
                  lastPluck={lastPluck}
                  pluckCount={pluckCount}
                  prefersReducedMotion={systemStatus.environment.prefersReducedMotion}
                  rendererStatus={systemStatus.renderer.status}
                  calibration={calibration}
                  showNoteLabels={showNoteLabels}
                  onTrackingFrame={handleTrackingFrame}
                  onToggleLandmarkOverlay={toggleLandmarks}
                  onRetryCamera={handleEnableCamera}
                  onRetryModel={handleRetryModel}
                  onStopCamera={handleStopCamera}
                  onSwitchToDemo={handleSwitchToDemo}
                  onSwitchToCamera={handleEnableCamera}
                  onExitDemo={handleExitDemo}
                  onTrackingRuntimeError={handleTrackingRuntimeError}
                  onTelemetryChange={setTelemetry}
                />
              </>
            )}

            <SoundPanel
              open={activePanel === 'sound'}
              onClose={() => {
                closePanelWithFocusRestore('sound');
              }}
            />

            <SettingsPanel
              open={activePanel === 'settings'}
              camera={camera}
              onClose={() => {
                closePanelWithFocusRestore('settings');
              }}
              onRecalibrate={() => {
                setCalibrationFeedback(null);
                reopenTutorial();
              }}
            />

            <RecordingLibrary
              open={activePanel === 'library'}
              onClose={() => {
                closePanelWithFocusRestore('library');
              }}
            />
          </div>
        </section>
      </main>

      <footer className="instrument-rail" aria-label="Instrument readout rail">
        <div className="rail-group mono-readout">
          <div className="rail-readout">
            <span className="rail-readout-label">INPUT</span>
            <span>
              {formatInputRailLabel(inputMode, camera.status, trackingStatus, telemetry)}
            </span>
          </div>
          <div className="rail-readout" aria-label="Last pluck readout">
            <span className="rail-readout-label">LAST PLUCK</span>
            <span>
              {lastPluck
                ? `${lastPluck.stringId} · ${lastPluck.note} · v ${lastPluck.velocity.toFixed(2)} · ${lastPluck.source}`
                : 'None'}
            </span>
          </div>
          <div className="rail-readout">
            <span className="rail-readout-label">SOUND</span>
            {audioStatus === 'locked' ? (
              <button
                type="button"
                className="btn btn-amber btn-compact"
                onClick={() => {
                  void unlockAudio();
                }}
              >
                {settings.soundPreset} · Turn on sound
              </button>
            ) : audioStatus === 'suspended' ? (
              <button
                type="button"
                className="btn btn-amber btn-compact"
                onClick={() => {
                  void recoverAudio();
                }}
              >
                {settings.soundPreset} · Resume
              </button>
            ) : (
              <span>
                {settings.soundPreset} ({audioStatus})
              </span>
            )}
          </div>
          <div className="rail-readout">
            <span className="rail-readout-label">VISUAL</span>
            <span>{settings.visualPreset}</span>
          </div>
          <div className="rail-readout">
            <span className="rail-readout-label">QUALITY</span>
            <span>{settings.qualityMode}</span>
          </div>
        </div>

        <RecordingBar />

        <div className="rail-group">
          <button
            ref={soundTriggerRef}
            type="button"
            className={`btn btn-compact${activePanel === 'sound' ? ' btn-active-panel' : ''}`}
            aria-expanded={activePanel === 'sound'}
            aria-controls="sound-studio-panel"
            onClick={() => {
              togglePanel('sound');
            }}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            Sound
          </button>

          <button
            ref={settingsTriggerRef}
            type="button"
            className={`btn btn-compact${
              activePanel === 'settings' ? ' btn-active-panel' : ''
            }`}
            aria-expanded={activePanel === 'settings'}
            aria-controls="instrument-settings-panel"
            onClick={() => {
              togglePanel('settings');
            }}
          >
            <Settings2 size={14} aria-hidden="true" />
            Settings
          </button>

          <button
            ref={libraryTriggerRef}
            type="button"
            className={`btn btn-compact${
              activePanel === 'library' ? ' btn-active-panel' : ''
            }`}
            aria-expanded={activePanel === 'library'}
            aria-controls="recording-library-panel"
            onClick={() => {
              togglePanel('library');
            }}
          >
            <Library size={14} aria-hidden="true" />
            Library{recordings.length > 0 ? ` (${String(recordings.length)})` : ''}
          </button>

          <button
            type="button"
            className="btn btn-compact"
            onClick={() => {
              setStatusPanelOpen(true);
            }}
          >
            <Activity size={14} aria-hidden="true" />
            System status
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
