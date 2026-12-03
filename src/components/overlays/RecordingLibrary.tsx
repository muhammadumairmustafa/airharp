import { useState } from 'react';
import { Download, Library, Pencil, Play, Trash2, TriangleAlert, X } from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';
import {
  formatDurationMs,
  resolveAudioExtension,
} from '@/components/controls/formatDuration';
import {
  buildExportFilename,
  exportPerformanceJson,
  triggerBlobDownload,
} from '@/recording/JsonExporter';
import { exportPerformanceMidi } from '@/recording/MidiExporter';
import type { PerformanceRecord } from '@/storage/database';

export interface RecordingLibraryProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function RecordingLibrary({ open, onClose }: RecordingLibraryProps) {
  const {
    recordings,
    isRecording,
    audioCaptureSupported,
    storageNotice,
    recordingNotice,
    playRecording,
    renameRecording,
    deleteRecording,
  } = useAppState();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  if (!open) {
    return null;
  }

  const handleStartRename = (record: PerformanceRecord) => {
    setConfirmDeleteId(null);
    setEditingId(record.id);
    setDraftName(record.name);
  };

  const handleCommitRename = async (id: string) => {
    const trimmed = draftName.trim();
    if (trimmed.length > 0) {
      await renameRecording(id, trimmed);
    }
    setEditingId(null);
    setDraftName('');
  };

  const handleExportMidi = (record: PerformanceRecord) => {
    try {
      setExportError(null);
      const result = exportPerformanceMidi(record);
      triggerBlobDownload(result.blob, result.filename);
    } catch (error: unknown) {
      setExportError(
        error instanceof Error ? error.message : 'Failed to export MIDI file.',
      );
    }
  };

  const handleExportJson = (record: PerformanceRecord) => {
    try {
      setExportError(null);
      const result = exportPerformanceJson(record);
      triggerBlobDownload(result.blob, result.filename);
    } catch (error: unknown) {
      setExportError(
        error instanceof Error ? error.message : 'Failed to export JSON file.',
      );
    }
  };

  const handleExportAudio = (record: PerformanceRecord) => {
    if (!record.audioBlob) {
      return;
    }
    try {
      setExportError(null);
      const ext = resolveAudioExtension(record.audioMimeType);
      const filename = buildExportFilename(record.name, ext);
      triggerBlobDownload(record.audioBlob, filename);
    } catch (error: unknown) {
      setExportError(
        error instanceof Error ? error.message : 'Failed to export audio file.',
      );
    }
  };

  return (
    <aside
      id="recording-library-panel"
      className="studio-panel studio-panel--wide"
      role="dialog"
      aria-modal="false"
      aria-labelledby="library-panel-heading"
    >
      <div className="studio-panel-header">
        <div className="studio-panel-title-wrap">
          <Library size={16} aria-hidden="true" />
          <h2 id="library-panel-heading" className="studio-panel-title">
            Recording Library
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={onClose}
          aria-label="Close recording library"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="studio-panel-body">
        {storageNotice ? (
          <div className="panel-alert panel-alert--warn" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{storageNotice}</span>
          </div>
        ) : null}

        {recordingNotice ? (
          <p className="panel-hint mono-readout" role="status">
            {recordingNotice}
          </p>
        ) : null}

        {exportError ? (
          <div className="panel-alert panel-alert--danger" role="alert">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>{exportError}</span>
          </div>
        ) : null}

        {recordings.length === 0 ? (
          <p className="library-empty">
            No performances recorded yet. Press Record while playing to capture events and
            audio locally.
          </p>
        ) : (
          <ul className="library-list">
            {recordings.map((record) => {
              const isEditing = editingId === record.id;
              const isConfirmingDelete = confirmDeleteId === record.id;
              const createdLabel = record.createdAtIso.slice(0, 16).replace('T', ' ');

              return (
                <li key={record.id} className="library-item">
                  <div className="library-item-top">
                    {isEditing ? (
                      <form
                        className="library-rename-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void handleCommitRename(record.id);
                        }}
                      >
                        <input
                          type="text"
                          className="library-rename-input"
                          aria-label="Performance name"
                          value={draftName}
                          autoFocus
                          onChange={(event) => {
                            setDraftName(event.target.value);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              event.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                        />
                        <button type="submit" className="btn btn-primary btn-compact">
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-compact"
                          onClick={() => {
                            setEditingId(null);
                          }}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <div className="library-item-heading">
                        <span className="library-item-name">{record.name}</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-compact"
                          aria-label={`Rename ${record.name}`}
                          onClick={() => {
                            handleStartRename(record);
                          }}
                        >
                          <Pencil size={13} aria-hidden="true" />
                          Rename
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="library-item-meta mono-readout">
                    <span>{createdLabel}</span>
                    <span>{formatDurationMs(record.durationMs)}</span>
                    <span>{record.events.length} plucks</span>
                    <span>
                      {record.rootNote} {record.scale} · {record.soundPreset}
                    </span>
                  </div>

                  <div className="library-item-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-compact"
                      disabled={isRecording}
                      onClick={() => {
                        playRecording(record);
                      }}
                    >
                      <Play size={13} aria-hidden="true" />
                      Play
                    </button>

                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() => {
                        handleExportMidi(record);
                      }}
                    >
                      <Download size={13} aria-hidden="true" />
                      Export MIDI
                    </button>

                    <button
                      type="button"
                      className="btn btn-compact"
                      disabled={!record.audioBlob}
                      title={
                        record.audioBlob
                          ? `Export recorded audio (${record.audioMimeType ?? 'audio'})`
                          : audioCaptureSupported
                            ? 'No audio captured (sound was locked during this take)'
                            : 'Audio capture unsupported by this browser'
                      }
                      onClick={() => {
                        handleExportAudio(record);
                      }}
                    >
                      <Download size={13} aria-hidden="true" />
                      Export Audio
                    </button>

                    <button
                      type="button"
                      className="btn btn-compact"
                      onClick={() => {
                        handleExportJson(record);
                      }}
                    >
                      <Download size={13} aria-hidden="true" />
                      Export JSON
                    </button>

                    {isConfirmingDelete ? (
                      <div className="library-delete-confirm">
                        <button
                          type="button"
                          className="btn btn-danger btn-compact"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            void deleteRecording(record.id);
                          }}
                        >
                          Confirm delete
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-compact"
                          onClick={() => {
                            setConfirmDeleteId(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-compact"
                        aria-label={`Delete ${record.name}`}
                        onClick={() => {
                          setEditingId(null);
                          setConfirmDeleteId(record.id);
                        }}
                      >
                        <Trash2 size={13} aria-hidden="true" />
                        Delete
                      </button>
                    )}
                  </div>

                  {!record.audioBlob ? (
                    <p className="library-audio-note">
                      {audioCaptureSupported
                        ? 'Audio blob not captured for this take (enable sound before recording to include audio).'
                        : 'Audio export unavailable: MediaRecorder audio capture is unsupported in this browser.'}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
