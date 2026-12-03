import { Circle, Pause, Play, RotateCcw, Square } from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';
import { formatDurationMs } from '@/components/controls/formatDuration';

export function RecordingBar() {
  const {
    isRecording,
    recordingElapsedMs,
    recordingEventCount,
    recordingAudioActive,
    startRecording,
    stopRecording,
    playbackProgress,
    activePlaybackRecord,
    playRecording,
    pausePlayback,
    stopPlayback,
    restartPlayback,
  } = useAppState();

  const isPlaying = playbackProgress.status === 'playing';
  const showPlaybackControls = activePlaybackRecord !== null && !isRecording;

  return (
    <div className="recording-bar" aria-label="Recording and playback controls">
      {isRecording ? (
        <div className="recording-active-group">
          <button
            type="button"
            className="btn btn-amber btn-compact"
            onClick={() => {
              void stopRecording();
            }}
          >
            <Square size={12} aria-hidden="true" />
            Stop recording
          </button>
          <span className="recording-indicator mono-readout" role="status">
            <span className="recording-dot" aria-hidden="true" />
            <span>{`REC ${formatDurationMs(recordingElapsedMs)}`}</span>
            <span>{`· ${String(recordingEventCount)} notes`}</span>
            {recordingAudioActive ? <span>· audio</span> : null}
          </span>
        </div>
      ) : (
        <button
          type="button"
          className="btn btn-compact"
          onClick={startRecording}
          disabled={isPlaying}
        >
          <Circle size={12} className="record-icon-amber" aria-hidden="true" />
          Record
        </button>
      )}

      {showPlaybackControls ? (
        <div className="playback-bar" role="region" aria-label="Playback transport">
          <span className="mode-pill mode-pill--playback" role="status">
            PLAYBACK
          </span>
          <span className="playback-title">{activePlaybackRecord.name}</span>
          <span className="playback-time mono-readout">
            {formatDurationMs(playbackProgress.elapsedMs)} /{' '}
            {formatDurationMs(playbackProgress.durationMs)}
          </span>
          <div className="playback-actions">
            {isPlaying ? (
              <button
                type="button"
                className="btn btn-compact"
                aria-label="Pause playback"
                onClick={pausePlayback}
              >
                <Pause size={13} aria-hidden="true" />
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-compact"
                aria-label="Play playback"
                onClick={() => {
                  playRecording();
                }}
              >
                <Play size={13} aria-hidden="true" />
                Play
              </button>
            )}
            <button
              type="button"
              className="btn btn-compact"
              aria-label="Stop playback"
              onClick={stopPlayback}
            >
              <Square size={12} aria-hidden="true" />
              Stop
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              aria-label="Restart playback"
              onClick={restartPlayback}
            >
              <RotateCcw size={13} aria-hidden="true" />
              Restart
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
