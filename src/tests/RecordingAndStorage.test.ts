import { Midi } from '@tonejs/midi';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_INSTRUMENT_SETTINGS } from '@/instrument/InstrumentConfig';
import {
  PluckEventBus,
  createPluckEvent,
  type PluckEvent,
} from '@/instrument/PluckEvent';
import {
  AudioCapture,
  AudioCaptureError,
  detectSupportedAudioMimeType,
  type MediaRecorderConstructorLike,
} from '@/recording/AudioCapture';
import {
  JSON_EXPORT_SCHEMA_VERSION,
  exportPerformanceJson,
  triggerBlobDownload,
} from '@/recording/JsonExporter';
import {
  DEFAULT_MIDI_GATE_DURATION_SEC,
  MIDI_MIME_TYPE,
  exportPerformanceMidi,
  frequencyHzToMidi,
  noteNameToMidi,
} from '@/recording/MidiExporter';
import {
  PerformancePlayer,
  PerformanceRecorder,
  type PlaybackProgress,
} from '@/recording/PerformanceRecorder';
import {
  AIRHARP_DB_NAME,
  AIRHARP_DB_VERSION,
  AirharpDatabase,
  StorageError,
  createMemoryIdbFactory,
  type PerformanceRecord,
} from '@/storage/database';
import {
  DEFAULT_INSTRUMENT_PREFERENCES,
  INSTRUMENT_PREFERENCES_KEY,
  loadInstrumentPreferences,
  saveInstrumentPreferences,
} from '@/storage/preferences';

function readBlobText(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read Blob text'));
    };
    reader.readAsText(blob);
  });
}

function createSampleRecord(
  overrides: Partial<PerformanceRecord> = {},
): PerformanceRecord {
  return {
    id: 'perf-01',
    name: 'Moonlight Arpeggio',
    createdAtIso: '2026-12-03T10:15:00.000Z',
    durationMs: 1200,
    rootNote: 'C',
    scale: 'pentatonic',
    soundPreset: 'ethereal-harp',
    visualPreset: 'aurora',
    stringCount: 12,
    events: [
      {
        id: 'evt-1',
        offsetMs: 0,
        stringId: 'string-01',
        note: 'C4',
        frequencyHz: 261.6255653005986,
        velocity: 0.72,
        handedness: 'right',
        fingerId: 'index',
        confidence: 0.96,
        source: 'camera',
      },
      {
        id: 'evt-2',
        offsetMs: 350,
        stringId: 'string-03',
        note: 'E4',
        frequencyHz: 329.6275569128699,
        velocity: 0.54,
        handedness: 'right',
        fingerId: 'middle',
        confidence: 0.91,
        source: 'camera',
      },
      {
        id: 'evt-3',
        offsetMs: 800,
        stringId: 'string-04',
        note: 'G4',
        frequencyHz: 391.99543598174927,
        velocity: 0.88,
        handedness: 'left',
        fingerId: 'index',
        confidence: 0.94,
        source: 'demo',
      },
    ],
    ...overrides,
  };
}

describe('Phase 6 Recording, Storage & Export', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('PerformanceRecorder & PerformancePlayer', () => {
    it('records live PluckEvents with relative offsets, ignores playback events, and replays with source="playback"', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-03T12:00:00.000Z'));

      let clockMs = 1000;
      const now = () => clockMs;

      const bus = new PluckEventBus();
      const recorder = new PerformanceRecorder(bus, { now });

      expect(recorder.isRecording).toBe(false);
      expect(recorder.stop()).toBeNull();

      recorder.start(DEFAULT_INSTRUMENT_SETTINGS, {
        id: 'take-1',
        name: 'First Take',
        createdAtIso: '2026-12-03T12:00:00.000Z',
      });
      expect(recorder.isRecording).toBe(true);
      expect(() => {
        recorder.start(DEFAULT_INSTRUMENT_SETTINGS);
      }).toThrow(/already recording/i);

      clockMs = 1120;
      bus.emit(
        createPluckEvent({
          id: 'live-1',
          timestampMs: clockMs,
          stringId: 'string-01',
          note: 'C4',
          frequencyHz: 261.63,
          velocity: 0.65,
          handedness: 'right',
          fingerId: 'index',
          confidence: 0.95,
          source: 'camera',
        }),
      );

      // Playback events emitted while recording must NOT be captured into the new take.
      clockMs = 1250;
      bus.emit(
        createPluckEvent({
          id: 'ignored-pb',
          timestampMs: clockMs,
          stringId: 'string-02',
          note: 'D4',
          frequencyHz: 293.66,
          velocity: 0.5,
          handedness: 'right',
          fingerId: 'index',
          confidence: 1,
          source: 'playback',
        }),
      );

      clockMs = 1520;
      bus.emit(
        createPluckEvent({
          id: 'live-2',
          timestampMs: clockMs,
          stringId: 'string-04',
          note: 'G4',
          frequencyHz: 392,
          velocity: 0.85,
          handedness: 'unknown',
          fingerId: 'pointer',
          confidence: 1,
          source: 'demo',
        }),
      );

      expect(recorder.eventCount).toBe(2);
      expect(recorder.elapsedMs).toBe(520);

      clockMs = 1750;
      const recorded = recorder.stop();
      expect(recorder.isRecording).toBe(false);
      expect(recorded).not.toBeNull();
      if (!recorded) {
        return;
      }

      expect(recorded.id).toBe('take-1');
      expect(recorded.name).toBe('First Take');
      expect(recorded.durationMs).toBe(750);
      expect(recorded.rootNote).toBe(DEFAULT_INSTRUMENT_SETTINGS.rootNote);
      expect(recorded.scale).toBe(DEFAULT_INSTRUMENT_SETTINGS.scale);
      expect(recorded.soundPreset).toBe(DEFAULT_INSTRUMENT_SETTINGS.soundPreset);
      expect(recorded.visualPreset).toBe(DEFAULT_INSTRUMENT_SETTINGS.visualPreset);
      expect(recorded.stringCount).toBe(DEFAULT_INSTRUMENT_SETTINGS.stringCount);
      expect(recorded.events).toHaveLength(2);
      expect(recorded.events[0]?.offsetMs).toBe(120);
      expect(recorded.events[1]?.offsetMs).toBe(520);

      // Now replay with PerformancePlayer using fake timers + anchored clock
      const replayedEvents: PluckEvent[] = [];
      const progressUpdates: PlaybackProgress[] = [];
      bus.subscribe((event) => {
        if (event.source === 'playback') {
          replayedEvents.push(event);
        }
      });

      const player = new PerformancePlayer(bus, {
        now: () => performance.now(),
        progressIntervalMs: 0,
        onProgress: (state) => {
          progressUpdates.push(state);
        },
      });

      player.play(recorded);
      expect(player.status).toBe('playing');
      expect(replayedEvents).toHaveLength(0);

      vi.advanceTimersByTime(119);
      expect(replayedEvents).toHaveLength(0);

      vi.advanceTimersByTime(1);
      expect(replayedEvents).toHaveLength(1);
      expect(replayedEvents[0]?.note).toBe('C4');
      expect(replayedEvents[0]?.source).toBe('playback');

      // Pause at 300ms, advance time while paused -> nothing fires
      vi.advanceTimersByTime(180); // total 300ms
      player.pause();
      expect(player.status).toBe('paused');
      const pausedAtMs = player.elapsedMs;
      expect(pausedAtMs).toBeCloseTo(300, 1);

      vi.advanceTimersByTime(1000);
      expect(replayedEvents).toHaveLength(1);

      // Resume -> second event fires after remaining 220ms (at 520ms offset)
      player.play();
      expect(player.status).toBe('playing');
      vi.advanceTimersByTime(219);
      expect(replayedEvents).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(replayedEvents).toHaveLength(2);
      expect(replayedEvents[1]?.note).toBe('G4');
      expect(replayedEvents[1]?.source).toBe('playback');

      // Advance to completion (750ms)
      vi.advanceTimersByTime(230);
      expect(player.status).toBe('completed');
      expect(progressUpdates.at(-1)?.progress).toBe(1);

      // Restart replays cleanly from 0ms
      player.restart();
      expect(player.status).toBe('playing');
      vi.advanceTimersByTime(120);
      expect(replayedEvents).toHaveLength(3);
      vi.advanceTimersByTime(400);
      expect(replayedEvents).toHaveLength(4);

      player.stop();
      expect(player.status).toBe('idle');
      expect(player.elapsedMs).toBe(0);

      player.dispose();
      recorder.dispose();
    });
  });

  describe('MidiExporter', () => {
    it('exports a valid .mid file and parses back identical pitches, velocities, times, and 0.45s gate duration via @tonejs/midi', () => {
      const record = createSampleRecord({
        events: [
          {
            id: 'm1',
            offsetMs: 0,
            stringId: 'string-01',
            note: 'C4',
            frequencyHz: 261.6255653005986,
            velocity: 0.72,
            handedness: 'right',
            fingerId: 'index',
            confidence: 0.96,
            source: 'camera',
          },
          {
            id: 'm2',
            offsetMs: 500,
            stringId: 'string-03',
            note: 'E4',
            frequencyHz: 329.6275569128699,
            velocity: 0.5,
            handedness: 'right',
            fingerId: 'middle',
            confidence: 0.92,
            source: 'camera',
          },
          {
            id: 'm3',
            offsetMs: 1000,
            stringId: 'string-05',
            note: 'unparsed-note',
            frequencyHz: 440, // Should fall back to A4 (MIDI 69)
            velocity: 0.95,
            handedness: 'left',
            fingerId: 'thumb',
            confidence: 0.89,
            source: 'demo',
          },
        ],
      });

      const result = exportPerformanceMidi(record);
      expect(result.filename).toBe('airharp-moonlight-arpeggio.mid');
      expect(result.blob.type).toBe(MIDI_MIME_TYPE);
      expect(result.noteCount).toBe(3);
      expect(result.bytes.byteLength).toBeGreaterThan(0);

      const parsed = new Midi(result.bytes);
      expect(parsed.tracks).toHaveLength(1);

      const track = parsed.tracks[0];
      expect(track).toBeDefined();
      if (!track) {
        return;
      }

      expect(track.name).toBe('Moonlight Arpeggio');
      expect(track.notes).toHaveLength(3);

      const [note0, note1, note2] = track.notes;
      expect(note0?.midi).toBe(60);
      expect(note0?.name).toBe('C4');
      expect(note0?.time).toBeCloseTo(0, 3);
      expect(note0?.duration).toBeCloseTo(DEFAULT_MIDI_GATE_DURATION_SEC, 2);
      expect(note0?.velocity).toBeCloseTo(0.72, 1);

      expect(note1?.midi).toBe(64);
      expect(note1?.name).toBe('E4');
      expect(note1?.time).toBeCloseTo(0.5, 3);
      expect(note1?.duration).toBeCloseTo(DEFAULT_MIDI_GATE_DURATION_SEC, 2);
      expect(note1?.velocity).toBeCloseTo(0.5, 1);

      expect(note2?.midi).toBe(69);
      expect(note2?.name).toBe('A4');
      expect(note2?.time).toBeCloseTo(1.0, 3);
      expect(note2?.duration).toBeCloseTo(DEFAULT_MIDI_GATE_DURATION_SEC, 2);
      expect(note2?.velocity).toBeCloseTo(0.95, 1);

      expect(noteNameToMidi('F#5')).toBe(78);
      expect(frequencyHzToMidi(440)).toBe(69);
    });
  });

  describe('JsonExporter', () => {
    it('exports sanitized JSON payload and revokes temporary object URLs after blob download', async () => {
      const record = createSampleRecord({
        audioBlob: new Blob(['audio-bytes'], { type: 'audio/webm' }),
        audioMimeType: 'audio/webm',
      });

      const exported = exportPerformanceJson(record, {
        exportedAtIso: '2026-12-03T12:30:00.000Z',
      });

      expect(exported.filename).toBe('airharp-moonlight-arpeggio.json');
      expect(exported.blob.type).toContain('application/json');
      expect(exported.payload.schemaVersion).toBe(JSON_EXPORT_SCHEMA_VERSION);
      expect(exported.payload.hasAudioCapture).toBe(true);
      expect(exported.payload.audioMimeType).toBe('audio/webm');
      expect(exported.payload.events).toHaveLength(3);

      const parsedJson = JSON.parse(exported.json) as Record<string, unknown>;
      expect(parsedJson['audioBlob']).toBeUndefined();
      expect(parsedJson['landmarks']).toBeUndefined();
      expect(parsedJson['video']).toBeUndefined();

      const blobText = await readBlobText(exported.blob);
      expect(blobText).toBe(exported.json);

      vi.useFakeTimers();

      const createObjectURL = vi.fn(() => 'blob:airharp-mock-url');
      const revokeObjectURL = vi.fn();
      vi.stubGlobal('URL', {
        ...URL,
        createObjectURL,
        revokeObjectURL,
      });

      const clickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => undefined);

      triggerBlobDownload(exported.blob, exported.filename, { revokeDelayMs: 50 });

      expect(createObjectURL).toHaveBeenCalledWith(exported.blob);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(50);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:airharp-mock-url');
    });
  });

  describe('AudioCapture', () => {
    it('probes supported audio MIME types in priority order and returns null when unsupported', () => {
      expect(detectSupportedAudioMimeType(null)).toBeNull();

      const oggOnlyRecorder = {
        isTypeSupported: (mime: string) => mime === 'audio/ogg;codecs=opus',
      } as unknown as MediaRecorderConstructorLike;
      expect(detectSupportedAudioMimeType(oggOnlyRecorder)).toBe('audio/ogg;codecs=opus');

      const noneSupportedRecorder = {
        isTypeSupported: () => false,
      } as unknown as MediaRecorderConstructorLike;
      expect(detectSupportedAudioMimeType(noneSupportedRecorder)).toBeNull();
    });

    it('returns clear AudioCaptureError when MediaRecorder is unsupported or stream is missing', () => {
      const unsupportedCapture = new AudioCapture({ mediaRecorderClass: null });
      expect(unsupportedCapture.isSupported).toBe(false);

      expect(() => {
        unsupportedCapture.start({} as MediaStream);
      }).toThrow(AudioCaptureError);

      try {
        unsupportedCapture.start({} as MediaStream);
      } catch (err) {
        expect(err).toBeInstanceOf(AudioCaptureError);
        expect((err as AudioCaptureError).code).toBe('unsupported');
      }

      const supportedCtor = {
        isTypeSupported: (mime: string) => mime === 'audio/webm;codecs=opus',
      } as unknown as MediaRecorderConstructorLike;

      const captureWithNoStream = new AudioCapture({ mediaRecorderClass: supportedCtor });
      expect(captureWithNoStream.isSupported).toBe(true);
      try {
        captureWithNoStream.start(null);
        expect.fail('Expected no-stream AudioCaptureError');
      } catch (err) {
        expect(err).toBeInstanceOf(AudioCaptureError);
        expect((err as AudioCaptureError).code).toBe('no-stream');
      }
    });

    it('captures audio chunks via MediaRecorder and resolves Blob on stop()', async () => {
      class MockMediaRecorder {
        static isTypeSupported(mime: string): boolean {
          return mime === 'audio/webm';
        }

        state: RecordingState = 'inactive';
        mimeType: string;
        ondataavailable: ((ev: BlobEvent) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        onstop: (() => void) | null = null;

        constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
          this.mimeType = options?.mimeType ?? 'audio/webm';
        }

        start(): void {
          this.state = 'recording';
        }

        stop(): void {
          this.state = 'inactive';
          this.ondataavailable?.({
            data: new Blob(['chunk-1'], { type: this.mimeType }),
          } as BlobEvent);
          this.onstop?.();
        }
      }

      const capture = new AudioCapture({
        mediaRecorderClass: MockMediaRecorder as unknown as MediaRecorderConstructorLike,
      });

      const chosenMime = capture.start({} as MediaStream);
      expect(chosenMime).toBe('audio/webm');
      expect(capture.isRecording).toBe(true);

      const result = await capture.stop();
      expect(capture.isRecording).toBe(false);
      expect(result.mimeType).toBe('audio/webm');
      expect(result.blob.size).toBeGreaterThan(0);
    });
  });

  describe('AirharpDatabase & InstrumentPreferences', () => {
    it('supports recording CRUD, strips unexpected fields, and manages preferences', async () => {
      const db = new AirharpDatabase({
        idbFactory: createMemoryIdbFactory(),
      });

      expect(AIRHARP_DB_NAME).toBe('airharp-db');
      expect(AIRHARP_DB_VERSION).toBe(1);
      expect(db.isAvailable).toBe(true);

      const older = createSampleRecord({
        id: 'rec-old',
        name: 'Early Sketch',
        createdAtIso: '2026-12-03T08:00:00.000Z',
      });
      // Inject extraneous fields at runtime to confirm database sanitization strips them.
      const newerWithExtra = {
        ...createSampleRecord({
          id: 'rec-new',
          name: 'Evening Improv',
          createdAtIso: '2026-12-03T18:00:00.000Z',
        }),
        videoFrames: ['forbidden-frame'],
        landmarks: [{ x: 0.5, y: 0.5, z: 0 }],
      } as unknown as PerformanceRecord;

      await db.saveRecording(older);
      await db.saveRecording(newerWithExtra);

      const listed = await db.listRecordings();
      expect(listed.map((r) => r.id)).toEqual(['rec-new', 'rec-old']);
      expect(
        (listed[0] as unknown as Record<string, unknown>)['videoFrames'],
      ).toBeUndefined();
      expect(
        (listed[0] as unknown as Record<string, unknown>)['landmarks'],
      ).toBeUndefined();

      const renamed = await db.renameRecording('rec-old', 'Refined Sketch');
      expect(renamed.name).toBe('Refined Sketch');
      const fetched = await db.getRecording('rec-old');
      expect(fetched?.name).toBe('Refined Sketch');

      await expect(db.renameRecording('missing-id', 'Test')).rejects.toMatchObject({
        code: 'io-error',
      });

      await db.deleteRecording('rec-old');
      const afterDelete = await db.listRecordings();
      expect(afterDelete.map((r) => r.id)).toEqual(['rec-new']);

      // Preferences defaults -> save -> load -> corrupted payload sanitization
      const initialPrefs = await loadInstrumentPreferences(db);
      expect(initialPrefs).toEqual(DEFAULT_INSTRUMENT_PREFERENCES);

      await saveInstrumentPreferences(db, {
        settings: {
          ...DEFAULT_INSTRUMENT_SETTINGS,
          rootNote: 'F#',
          scale: 'minor',
          stringCount: 16,
          masterVolume: 0.64,
        },
        calibration: {
          offsetX: 0.04,
          offsetY: -0.02,
          scaleX: 1.1,
          scaleY: 0.95,
        },
      });

      const loadedPrefs = await loadInstrumentPreferences(db);
      expect(loadedPrefs.settings.rootNote).toBe('F#');
      expect(loadedPrefs.settings.scale).toBe('minor');
      expect(loadedPrefs.settings.stringCount).toBe(16);
      expect(loadedPrefs.settings.masterVolume).toBe(0.64);
      expect(loadedPrefs.calibration).toEqual({
        offsetX: 0.04,
        offsetY: -0.02,
        scaleX: 1.1,
        scaleY: 0.95,
      });

      // Out-of-range/corrupted stored preference falls back safely per field
      await db.setPreference(INSTRUMENT_PREFERENCES_KEY, {
        settings: {
          stringCount: 999,
          rootNote: 'Z9',
          masterVolume: Number.NaN,
        },
        calibration: {
          offsetX: 0.05,
          scaleX: -4,
        },
      });
      const sanitizedPrefs = await loadInstrumentPreferences(db);
      expect(sanitizedPrefs.settings.stringCount).toBe(16);
      expect(sanitizedPrefs.settings.rootNote).toBe(DEFAULT_INSTRUMENT_SETTINGS.rootNote);
      expect(sanitizedPrefs.settings.masterVolume).toBe(
        DEFAULT_INSTRUMENT_SETTINGS.masterVolume,
      );
      expect(sanitizedPrefs.calibration).toEqual({
        offsetX: 0.05,
        offsetY: 0,
        scaleX: 1,
        scaleY: 1,
      });

      db.close();
    });

    it('surfaces StorageError unavailable and quota-exceeded cleanly', async () => {
      const unavailableDb = new AirharpDatabase({ idbFactory: null });
      expect(unavailableDb.isAvailable).toBe(false);

      await expect(unavailableDb.listRecordings()).rejects.toThrow(StorageError);
      await expect(unavailableDb.listRecordings()).rejects.toMatchObject({
        code: 'unavailable',
      });

      const fallbackPrefs = await loadInstrumentPreferences(unavailableDb, {
        fallbackOnError: true,
      });
      expect(fallbackPrefs).toEqual(DEFAULT_INSTRUMENT_PREFERENCES);

      const quotaDb = new AirharpDatabase({
        idbFactory: createMemoryIdbFactory({ simulateQuotaExceededOnPut: true }),
      });

      await expect(quotaDb.saveRecording(createSampleRecord())).rejects.toMatchObject({
        code: 'quota-exceeded',
      });
      await expect(
        saveInstrumentPreferences(quotaDb, DEFAULT_INSTRUMENT_PREFERENCES),
      ).rejects.toMatchObject({
        code: 'quota-exceeded',
      });
    });
  });
});
