import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  buildInitialSystemStatus,
  detectRuntimeEnvironment,
} from '@/app/state/capabilities';
import type {
  AudioStatus,
  CameraStatus,
  RendererStatus,
  StorageStatus,
  SubsystemState,
  SystemStatus,
  TrackingStatus,
} from '@/app/state/statusModel';
import {
  AppContext,
  type AppContextValue,
  type AppRoute,
  type CalibrationTutorialStep,
} from '@/app/state/useAppState';
import { AudioEngine } from '@/audio/AudioEngine';
import type { SoundPresetDefinition } from '@/audio/PresetRegistry';
import {
  DEFAULT_INSTRUMENT_SETTINGS,
  type HandMode,
  type InstrumentSettings,
  type QualityMode,
  type RootNote,
  type ScaleType,
  type SoundPresetId,
  type VisualPresetId,
} from '@/instrument/InstrumentConfig';
import { clampUnit, type PluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import { buildStringLayout, clampStringCount } from '@/instrument/StringLayout';
import { AudioCapture, AudioCaptureError } from '@/recording/AudioCapture';
import {
  PerformancePlayer,
  PerformanceRecorder,
  type PlaybackProgress,
} from '@/recording/PerformanceRecorder';
import {
  AirharpDatabase,
  classifyStorageError,
  type PerformanceRecord,
  StorageError,
} from '@/storage/database';
import {
  loadInstrumentPreferences,
  saveInstrumentPreferences,
} from '@/storage/preferences';
import {
  IDENTITY_CALIBRATION,
  normalizeCalibrationTransform,
  type CalibrationTransform,
} from '@/vision/coordinateMapping';

const UI_NOTE_LABELS_KEY = 'ui-note-labels';

const IDLE_PLAYBACK_PROGRESS: PlaybackProgress = {
  status: 'idle',
  recordId: null,
  elapsedMs: 0,
  durationMs: 0,
  progress: 0,
  emittedEvents: 0,
  totalEvents: 0,
};

function resolveRouteFromHash(hash: string): AppRoute {
  if (hash === '#/instrument') {
    return 'instrument';
  }
  if (hash === '#/guitar') {
    return 'guitar';
  }
  return 'landing';
}

function hashForRoute(route: AppRoute): string {
  if (route === 'instrument') {
    return '#/instrument';
  }
  if (route === 'guitar') {
    return '#/guitar';
  }
  return '#/';
}

export interface AppProviderProps {
  readonly children: ReactNode;
  readonly pluckBus?: PluckEventBus;
  readonly audioEngine?: AudioEngine;
  readonly database?: AirharpDatabase;
  readonly audioCapture?: AudioCapture;
  readonly initialCalibration?: CalibrationTransform;
}

export function AppProvider({
  children,
  pluckBus: providedPluckBus,
  audioEngine: providedAudioEngine,
  database: providedDatabase,
  audioCapture: providedAudioCapture,
  initialCalibration,
}: AppProviderProps) {
  const [route, setRoute] = useState<AppRoute>(() =>
    typeof window !== 'undefined'
      ? resolveRouteFromHash(window.location.hash)
      : 'landing',
  );
  const [settings, setSettings] = useState<InstrumentSettings>(
    DEFAULT_INSTRUMENT_SETTINGS,
  );
  const [calibration, setCalibrationState] = useState<CalibrationTransform>(() =>
    normalizeCalibrationTransform(initialCalibration ?? IDENTITY_CALIBRATION),
  );
  const [showNoteLabels, setShowNoteLabelsState] = useState(true);
  const [tutorialOpen, setTutorialOpen] = useState(true);
  const [tutorialStep, setTutorialStep] = useState<CalibrationTutorialStep>('calibrate');

  const [pluckBus] = useState<PluckEventBus>(
    () => providedPluckBus ?? new PluckEventBus(),
  );

  const ownsAudioEngineRef = useRef(providedAudioEngine === undefined);
  const [audioEngine, setAudioEngine] = useState<AudioEngine>(
    () =>
      providedAudioEngine ??
      new AudioEngine({
        initialPreset: DEFAULT_INSTRUMENT_SETTINGS.soundPreset,
        masterVolume: DEFAULT_INSTRUMENT_SETTINGS.masterVolume,
        reverbAmount: DEFAULT_INSTRUMENT_SETTINGS.reverbAmount,
        delayAmount: DEFAULT_INSTRUMENT_SETTINGS.delayAmount,
      }),
  );
  const latestAudioSettingsRef = useRef(settings);
  latestAudioSettingsRef.current = settings;

  const ownsDatabaseRef = useRef(providedDatabase === undefined);
  const [database] = useState<AirharpDatabase>(
    () => providedDatabase ?? new AirharpDatabase(),
  );

  const [audioCapture] = useState<AudioCapture>(
    () => providedAudioCapture ?? new AudioCapture(),
  );
  const [recorder] = useState<PerformanceRecorder>(
    () => new PerformanceRecorder(pluckBus),
  );
  const [player] = useState<PerformancePlayer>(() => new PerformancePlayer(pluckBus));

  const [systemStatus, setSystemStatus] = useState<SystemStatus>(() => {
    const initial = buildInitialSystemStatus();
    const audioSnap = audioEngine.getStatusSnapshot();
    const storageState: SubsystemState<StorageStatus> = database.isAvailable
      ? {
          status: 'ready',
          detail: 'IndexedDB available for local preferences and recordings.',
        }
      : {
          status: 'unavailable',
          detail:
            'IndexedDB unavailable; preferences and recordings stay in session memory.',
        };
    return {
      ...initial,
      audio: audioSnap,
      storage: storageState,
    };
  });

  const [statusPanelOpen, setStatusPanelOpen] = useState(false);
  const [lastPluck, setLastPluck] = useState<PluckEvent | null>(null);
  const [pluckCount, setPluckCount] = useState(0);

  const [recordings, setRecordings] = useState<readonly PerformanceRecord[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingElapsedMs, setRecordingElapsedMs] = useState(0);
  const [recordingEventCount, setRecordingEventCount] = useState(0);
  const [recordingAudioActive, setRecordingAudioActive] = useState(false);
  const [recordingNotice, setRecordingNotice] = useState<string | null>(null);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);

  const [playbackProgress, setPlaybackProgress] =
    useState<PlaybackProgress>(IDLE_PLAYBACK_PROGRESS);
  const [activePlaybackRecord, setActivePlaybackRecord] =
    useState<PerformanceRecord | null>(null);

  const prefsHydratedRef = useRef(false);
  const userEditedPrefsRef = useRef(false);
  const sessionOnlyIdsRef = useRef<Set<string>>(new Set());

  const strings = useMemo(
    () =>
      buildStringLayout({
        stringCount: settings.stringCount,
        rootNote: settings.rootNote,
        scale: settings.scale,
      }),
    [settings.rootNote, settings.scale, settings.stringCount],
  );

  const setStorageSubsystem = useCallback((next: SubsystemState<StorageStatus>) => {
    setSystemStatus((prev) => {
      if (prev.storage.status === next.status && prev.storage.detail === next.detail) {
        return prev;
      }
      return {
        ...prev,
        storage: next,
        checkedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const handleStorageFailure = useCallback(
    (error: unknown, fallbackMessage: string) => {
      const storageErr =
        error instanceof StorageError
          ? error
          : classifyStorageError(error, fallbackMessage);
      const nextStatus: StorageStatus =
        storageErr.code === 'quota-exceeded' ? 'quota-exceeded' : 'unavailable';
      setStorageSubsystem({
        status: nextStatus,
        detail: storageErr.message,
      });
      setStorageNotice(storageErr.message);
    },
    [setStorageSubsystem],
  );

  // Connect AudioEngine to PluckEventBus and subscribe to status updates
  useEffect(() => {
    if (ownsAudioEngineRef.current && audioEngine.isDisposed) {
      const current = latestAudioSettingsRef.current;
      setAudioEngine(
        new AudioEngine({
          initialPreset: current.soundPreset,
          masterVolume: current.masterVolume,
          reverbAmount: current.reverbAmount,
          delayAmount: current.delayAmount,
        }),
      );
      return;
    }

    const disconnectBus = audioEngine.connectBus(pluckBus);
    const syncAudioSnapshot = (status: AudioStatus, detail: string) => {
      setSystemStatus((prev) => {
        if (prev.audio.status === status && prev.audio.detail === detail) {
          return prev;
        }
        return {
          ...prev,
          audio: { status, detail },
          checkedAtIso: new Date().toISOString(),
        };
      });
    };

    const initialSnap = audioEngine.getStatusSnapshot();
    syncAudioSnapshot(initialSnap.status, initialSnap.detail);
    const unsubscribeStatus = audioEngine.subscribeStatus(syncAudioSnapshot);

    const ownsAudio = ownsAudioEngineRef.current;
    return () => {
      disconnectBus();
      unsubscribeStatus();
      if (ownsAudio) {
        audioEngine.dispose();
      }
    };
  }, [audioEngine, pluckBus]);

  // Sync instrument sound settings into AudioEngine (preserving Guitar custom tone on /guitar)
  useEffect(() => {
    if (route !== 'guitar') {
      audioEngine.setPreset(settings.soundPreset);
    }
    audioEngine.setMasterVolume(settings.masterVolume);
    audioEngine.setReverbAmount(settings.reverbAmount);
    audioEngine.setDelayAmount(settings.delayAmount);
  }, [
    audioEngine,
    route,
    settings.delayAmount,
    settings.masterVolume,
    settings.reverbAmount,
    settings.soundPreset,
  ]);

  // Subscribe to PluckEventBus for telemetry & first-pluck tutorial auto-completion
  useEffect(() => {
    return pluckBus.subscribe((event) => {
      setLastPluck(event);
      setPluckCount((prev) => prev + 1);
      if (event.source !== 'playback') {
        setTutorialOpen(false);
        if (recorder.isRecording) {
          setRecordingEventCount((prev) => Math.max(prev + 1, recorder.eventCount));
        }
      }
    });
  }, [pluckBus, recorder]);

  // Subscribe to PerformancePlayer progress
  useEffect(() => {
    const unsubscribe = player.subscribe((snapshot) => {
      setPlaybackProgress(snapshot);
    });
    return () => {
      unsubscribe();
      player.dispose();
    };
  }, [player]);

  // Clean up recorder, audio capture, and database on unmount
  useEffect(() => {
    const ownsDb = ownsDatabaseRef.current;
    return () => {
      recorder.dispose();
      audioCapture.dispose();
      if (ownsDb) {
        database.close();
      }
    };
  }, [audioCapture, database, recorder]);

  // Update recording elapsed timer while active
  useEffect(() => {
    if (!isRecording) {
      return;
    }
    const intervalId = window.setInterval(() => {
      setRecordingElapsedMs(recorder.elapsedMs);
      setRecordingEventCount(recorder.eventCount);
    }, 100);
    return () => {
      window.clearInterval(intervalId);
    };
  }, [isRecording, recorder]);

  // Load persisted preferences and recordings from IndexedDB on startup
  useEffect(() => {
    const cancellation = { cancelled: false };

    if (!database.isAvailable) {
      prefsHydratedRef.current = true;
      setStorageSubsystem({
        status: 'unavailable',
        detail: 'IndexedDB unavailable; settings and recordings stay in session memory.',
      });
      return;
    }

    void (async () => {
      try {
        const [prefs, savedRecordings, noteLabelsPref] = await Promise.all([
          loadInstrumentPreferences(database),
          database.listRecordings(),
          database.getPreference<boolean>(UI_NOTE_LABELS_KEY),
        ]);

        if (cancellation.cancelled) {
          return;
        }

        if (!userEditedPrefsRef.current) {
          setSettings(prefs.settings);
          setCalibrationState(
            initialCalibration
              ? normalizeCalibrationTransform(initialCalibration)
              : prefs.calibration,
          );
          if (typeof noteLabelsPref === 'boolean') {
            setShowNoteLabelsState(noteLabelsPref);
          }
        }
        setRecordings(savedRecordings);
        setStorageSubsystem({
          status: 'ready',
          detail: 'IndexedDB connected for local preferences and recordings.',
        });
      } catch (error: unknown) {
        if (!cancellation.cancelled) {
          handleStorageFailure(error, 'Failed to read local IndexedDB storage');
        }
      } finally {
        if (!cancellation.cancelled) {
          prefsHydratedRef.current = true;
        }
      }
    })();

    return () => {
      cancellation.cancelled = true;
    };
  }, [database, handleStorageFailure, initialCalibration, setStorageSubsystem]);

  // Persist user settings and calibration changes when IndexedDB is available
  useEffect(() => {
    if (
      !prefsHydratedRef.current ||
      !userEditedPrefsRef.current ||
      !database.isAvailable
    ) {
      return;
    }

    void saveInstrumentPreferences(database, {
      settings,
      calibration,
    })
      .then(() => {
        setStorageSubsystem({
          status: 'ready',
          detail: 'Preferences saved locally in IndexedDB.',
        });
      })
      .catch((error: unknown) => {
        handleStorageFailure(error, 'Failed to save preferences locally');
      });
  }, [calibration, database, handleStorageFailure, setStorageSubsystem, settings]);

  const navigate = useCallback((nextRoute: AppRoute) => {
    setRoute(nextRoute);
    if (typeof window !== 'undefined') {
      const targetHash = hashForRoute(nextRoute);
      if (window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetHash);
      }
    }
  }, []);

  const updateSettings = useCallback((patch: Partial<InstrumentSettings>) => {
    userEditedPrefsRef.current = true;
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const setSoundPreset = useCallback(
    (soundPreset: SoundPresetId) => {
      audioEngine.setPreset(soundPreset);
      updateSettings({ soundPreset });
    },
    [audioEngine, updateSettings],
  );

  const setSoundPresetDefinition = useCallback(
    (preset: SoundPresetDefinition) => {
      audioEngine.setPresetDefinition(preset);
    },
    [audioEngine],
  );

  const setRootNote = useCallback(
    (rootNote: RootNote) => {
      updateSettings({ rootNote });
    },
    [updateSettings],
  );

  const setScale = useCallback(
    (scale: ScaleType) => {
      updateSettings({ scale });
    },
    [updateSettings],
  );

  const setStringCount = useCallback(
    (count: number) => {
      updateSettings({ stringCount: clampStringCount(count) });
    },
    [updateSettings],
  );

  const setMasterVolume = useCallback(
    (volume: number) => {
      const clamped = clampUnit(volume);
      audioEngine.setMasterVolume(clamped);
      updateSettings({ masterVolume: clamped });
    },
    [audioEngine, updateSettings],
  );

  const setReverbAmount = useCallback(
    (amount: number) => {
      const clamped = clampUnit(amount);
      audioEngine.setReverbAmount(clamped);
      updateSettings({ reverbAmount: clamped });
    },
    [audioEngine, updateSettings],
  );

  const setDelayAmount = useCallback(
    (amount: number) => {
      const clamped = clampUnit(amount);
      audioEngine.setDelayAmount(clamped);
      updateSettings({ delayAmount: clamped });
    },
    [audioEngine, updateSettings],
  );

  const setVisualPreset = useCallback(
    (visualPreset: VisualPresetId) => {
      updateSettings({ visualPreset });
    },
    [updateSettings],
  );

  const setQualityMode = useCallback(
    (qualityMode: QualityMode) => {
      updateSettings({ qualityMode });
    },
    [updateSettings],
  );

  const setHandMode = useCallback(
    (handMode: HandMode) => {
      updateSettings({ handMode });
    },
    [updateSettings],
  );

  const setShowLandmarkOverlay = useCallback(
    (showLandmarkOverlay: boolean) => {
      updateSettings({ showLandmarkOverlay });
    },
    [updateSettings],
  );

  const setShowNoteLabels = useCallback(
    (show: boolean) => {
      setShowNoteLabelsState(show);
      if (database.isAvailable) {
        void database.setPreference(UI_NOTE_LABELS_KEY, show).catch((error: unknown) => {
          handleStorageFailure(error, 'Failed to save label preference');
        });
      }
    },
    [database, handleStorageFailure],
  );

  const setCalibration = useCallback((next: CalibrationTransform) => {
    userEditedPrefsRef.current = true;
    setCalibrationState(normalizeCalibrationTransform(next));
  }, []);

  const resetCalibration = useCallback(() => {
    userEditedPrefsRef.current = true;
    setCalibrationState(IDENTITY_CALIBRATION);
  }, []);

  const dismissTutorial = useCallback(() => {
    setTutorialOpen(false);
  }, []);

  const reopenTutorial = useCallback(() => {
    setTutorialStep('calibrate');
    setTutorialOpen(true);
  }, []);

  const setCameraSubsystem = useCallback((next: SubsystemState<CameraStatus>) => {
    setSystemStatus((prev) => {
      if (prev.camera.status === next.status && prev.camera.detail === next.detail) {
        return prev;
      }
      return {
        ...prev,
        camera: next,
        checkedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const setTrackingSubsystem = useCallback((next: SubsystemState<TrackingStatus>) => {
    setSystemStatus((prev) => {
      if (prev.tracking.status === next.status && prev.tracking.detail === next.detail) {
        return prev;
      }
      return {
        ...prev,
        tracking: next,
        checkedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const setRendererSubsystem = useCallback((next: SubsystemState<RendererStatus>) => {
    setSystemStatus((prev) => {
      if (prev.renderer.status === next.status && prev.renderer.detail === next.detail) {
        return prev;
      }
      return {
        ...prev,
        renderer: next,
        checkedAtIso: new Date().toISOString(),
      };
    });
  }, []);

  const refreshSystemStatus = useCallback(() => {
    const env = detectRuntimeEnvironment();
    const audioSnap = audioEngine.getStatusSnapshot();
    setSystemStatus((prev) => {
      const fresh = buildInitialSystemStatus(env);
      const preserveCamera = prev.camera.status !== 'idle';
      const preserveTracking = prev.tracking.status !== 'inactive';
      const preserveRenderer = prev.renderer.status !== 'pending';
      return {
        ...fresh,
        camera: preserveCamera ? prev.camera : fresh.camera,
        tracking: preserveTracking ? prev.tracking : fresh.tracking,
        audio: audioSnap,
        renderer: preserveRenderer ? prev.renderer : fresh.renderer,
        storage: database.isAvailable ? prev.storage : fresh.storage,
      };
    });
  }, [audioEngine, database]);

  const unlockAudio = useCallback(() => {
    return audioEngine.unlock();
  }, [audioEngine]);

  const recoverAudio = useCallback(() => {
    return audioEngine.suspendRecovery();
  }, [audioEngine]);

  const refreshRecordings = useCallback(async () => {
    if (!database.isAvailable) {
      return;
    }
    try {
      const list = await database.listRecordings();
      setRecordings(list);
      setStorageSubsystem({
        status: 'ready',
        detail: 'IndexedDB connected for local preferences and recordings.',
      });
    } catch (error: unknown) {
      handleStorageFailure(error, 'Failed to list recordings');
    }
  }, [database, handleStorageFailure, setStorageSubsystem]);

  const startRecording = useCallback(() => {
    if (recorder.isRecording) {
      return;
    }
    if (player.status === 'playing' || player.status === 'paused') {
      player.stop();
    }

    setRecordingNotice(null);
    recorder.start({
      rootNote: settings.rootNote,
      scale: settings.scale,
      soundPreset: settings.soundPreset,
      visualPreset: settings.visualPreset,
      stringCount: settings.stringCount,
    });
    setRecordingElapsedMs(0);
    setRecordingEventCount(0);
    setIsRecording(true);

    const stream = audioEngine.getRecordingStream();
    if (audioEngine.status !== 'ready' || !stream) {
      setRecordingAudioActive(false);
      setRecordingNotice(
        'Recording note events (MIDI/JSON). Enable sound before recording to also capture audio.',
      );
      return;
    }

    if (!audioCapture.isSupported) {
      setRecordingAudioActive(false);
      setRecordingNotice(
        'Recording note events (MIDI/JSON). Browser MediaRecorder does not support audio capture here.',
      );
      return;
    }

    try {
      audioCapture.start(stream, { timesliceMs: 250 });
      setRecordingAudioActive(true);
    } catch (error: unknown) {
      setRecordingAudioActive(false);
      const message =
        error instanceof AudioCaptureError
          ? error.message
          : 'Audio capture unavailable; recording note events only.';
      setRecordingNotice(message);
    }
  }, [
    audioCapture,
    audioEngine,
    player,
    recorder,
    settings.rootNote,
    settings.scale,
    settings.soundPreset,
    settings.stringCount,
    settings.visualPreset,
  ]);

  const stopRecording = useCallback(async (): Promise<PerformanceRecord | null> => {
    if (!recorder.isRecording) {
      return null;
    }

    let capturedAudio: { readonly blob: Blob; readonly mimeType: string } | null = null;
    if (audioCapture.isRecording) {
      try {
        capturedAudio = await audioCapture.stop();
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Audio capture finalization failed.';
        setRecordingNotice(message);
      }
    }

    const record = recorder.stop(
      capturedAudio
        ? {
            audioBlob: capturedAudio.blob,
            audioMimeType: capturedAudio.mimeType,
          }
        : {},
    );

    setIsRecording(false);
    setRecordingAudioActive(false);
    setRecordingElapsedMs(0);
    setRecordingEventCount(0);

    if (!record) {
      return null;
    }

    if (!database.isAvailable) {
      sessionOnlyIdsRef.current.add(record.id);
      setRecordings((prev) => [record, ...prev]);
      setStorageNotice(
        'IndexedDB unavailable — take kept in session memory. Export MIDI/JSON/Audio before closing.',
      );
      return record;
    }

    try {
      const saved = await database.saveRecording(record);
      sessionOnlyIdsRef.current.delete(saved.id);
      setRecordings((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
      setStorageSubsystem({
        status: 'ready',
        detail: 'Performance saved locally in IndexedDB.',
      });
      setStorageNotice(null);
      return saved;
    } catch (error: unknown) {
      sessionOnlyIdsRef.current.add(record.id);
      setRecordings((prev) => [record, ...prev.filter((item) => item.id !== record.id)]);
      handleStorageFailure(error, 'Failed to save recording to IndexedDB');
      return record;
    }
  }, [audioCapture, database, handleStorageFailure, recorder, setStorageSubsystem]);

  const loadPlayback = useCallback(
    (record: PerformanceRecord) => {
      if (recorder.isRecording) {
        return;
      }
      setActivePlaybackRecord(record);
      player.load(record);
    },
    [player, recorder],
  );

  const playRecording = useCallback(
    (record?: PerformanceRecord) => {
      if (recorder.isRecording) {
        return;
      }
      if (audioEngine.status === 'locked') {
        void audioEngine.unlock();
      } else if (audioEngine.status === 'suspended') {
        void audioEngine.suspendRecovery();
      }

      if (record) {
        setActivePlaybackRecord(record);
        player.play(record);
      } else {
        player.play();
      }
    },
    [audioEngine, player, recorder],
  );

  const pausePlayback = useCallback(() => {
    player.pause();
  }, [player]);

  const stopPlayback = useCallback(() => {
    player.stop();
  }, [player]);

  const restartPlayback = useCallback(() => {
    if (audioEngine.status === 'locked') {
      void audioEngine.unlock();
    } else if (audioEngine.status === 'suspended') {
      void audioEngine.suspendRecovery();
    }
    player.restart();
  }, [audioEngine, player]);

  const seekPlayback = useCallback(
    (offsetMs: number) => {
      player.seek(offsetMs);
    },
    [player],
  );

  const renameRecording = useCallback(
    async (id: string, name: string) => {
      const trimmed = name.trim();
      if (!trimmed) {
        return;
      }

      if (!database.isAvailable || sessionOnlyIdsRef.current.has(id)) {
        setRecordings((prev) =>
          prev.map((item) => (item.id === id ? { ...item, name: trimmed } : item)),
        );
        setActivePlaybackRecord((prev) =>
          prev && prev.id === id ? { ...prev, name: trimmed } : prev,
        );
        return;
      }

      try {
        const updated = await database.renameRecording(id, trimmed);
        setRecordings((prev) => prev.map((item) => (item.id === id ? updated : item)));
        setActivePlaybackRecord((prev) => (prev && prev.id === id ? updated : prev));
      } catch (error: unknown) {
        handleStorageFailure(error, 'Failed to rename recording');
      }
    },
    [database, handleStorageFailure],
  );

  const deleteRecording = useCallback(
    async (id: string) => {
      if (activePlaybackRecord?.id === id) {
        player.stop();
        setActivePlaybackRecord(null);
      }

      if (!database.isAvailable || sessionOnlyIdsRef.current.has(id)) {
        sessionOnlyIdsRef.current.delete(id);
        setRecordings((prev) => prev.filter((item) => item.id !== id));
        return;
      }

      try {
        await database.deleteRecording(id);
        setRecordings((prev) => prev.filter((item) => item.id !== id));
      } catch (error: unknown) {
        handleStorageFailure(error, 'Failed to delete recording');
      }
    },
    [activePlaybackRecord, database, handleStorageFailure, player],
  );

  const clearRecordingNotice = useCallback(() => {
    setRecordingNotice(null);
  }, []);

  const clearStorageNotice = useCallback(() => {
    setStorageNotice(null);
  }, []);

  useEffect(() => {
    const onHashOrPop = () => {
      setRoute(resolveRouteFromHash(window.location.hash));
    };
    window.addEventListener('hashchange', onHashOrPop);
    window.addEventListener('popstate', onHashOrPop);
    return () => {
      window.removeEventListener('hashchange', onHashOrPop);
      window.removeEventListener('popstate', onHashOrPop);
    };
  }, []);

  useEffect(() => {
    document.title =
      route === 'instrument'
        ? 'AIRHARP — Instrument'
        : route === 'guitar'
          ? 'AIRHARP — Air Guitar'
          : 'AIRHARP — Spatial Musical Instrument';
  }, [route]);

  const value = useMemo<AppContextValue>(
    () => ({
      route,
      navigate,
      settings,
      updateSettings,
      setSoundPreset,
      setSoundPresetDefinition,
      setRootNote,
      setScale,
      setStringCount,
      setMasterVolume,
      setReverbAmount,
      setDelayAmount,
      setVisualPreset,
      setQualityMode,
      setHandMode,
      setShowLandmarkOverlay,
      showNoteLabels,
      setShowNoteLabels,
      calibration,
      setCalibration,
      resetCalibration,
      tutorialOpen,
      tutorialStep,
      setTutorialStep,
      dismissTutorial,
      reopenTutorial,
      systemStatus,
      refreshSystemStatus,
      setCameraSubsystem,
      setTrackingSubsystem,
      setRendererSubsystem,
      setStorageSubsystem,
      statusPanelOpen,
      setStatusPanelOpen,
      pluckBus,
      strings,
      lastPluck,
      pluckCount,
      audioStatus: systemStatus.audio.status,
      audioDetail: systemStatus.audio.detail,
      unlockAudio,
      recoverAudio,
      recordings,
      isRecording,
      recordingElapsedMs,
      recordingEventCount,
      recordingAudioActive,
      audioCaptureSupported: audioCapture.isSupported,
      supportedAudioMimeType: audioCapture.supportedMimeType,
      recordingNotice,
      storageNotice,
      clearRecordingNotice,
      clearStorageNotice,
      playbackProgress,
      activePlaybackRecord,
      startRecording,
      stopRecording,
      loadPlayback,
      playRecording,
      pausePlayback,
      stopPlayback,
      restartPlayback,
      seekPlayback,
      renameRecording,
      deleteRecording,
      refreshRecordings,
    }),
    [
      route,
      navigate,
      settings,
      updateSettings,
      setSoundPreset,
      setSoundPresetDefinition,
      setRootNote,
      setScale,
      setStringCount,
      setMasterVolume,
      setReverbAmount,
      setDelayAmount,
      setVisualPreset,
      setQualityMode,
      setHandMode,
      setShowLandmarkOverlay,
      showNoteLabels,
      setShowNoteLabels,
      calibration,
      setCalibration,
      resetCalibration,
      tutorialOpen,
      tutorialStep,
      dismissTutorial,
      reopenTutorial,
      systemStatus,
      refreshSystemStatus,
      setCameraSubsystem,
      setTrackingSubsystem,
      setRendererSubsystem,
      setStorageSubsystem,
      statusPanelOpen,
      pluckBus,
      strings,
      lastPluck,
      pluckCount,
      unlockAudio,
      recoverAudio,
      recordings,
      isRecording,
      recordingElapsedMs,
      recordingEventCount,
      recordingAudioActive,
      audioCapture,
      recordingNotice,
      storageNotice,
      clearRecordingNotice,
      clearStorageNotice,
      playbackProgress,
      activePlaybackRecord,
      startRecording,
      stopRecording,
      loadPlayback,
      playRecording,
      pausePlayback,
      stopPlayback,
      restartPlayback,
      seekPlayback,
      renameRecording,
      deleteRecording,
      refreshRecordings,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
