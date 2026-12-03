import { SlidersHorizontal, X } from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';
import { getSoundPreset, SOUND_PRESET_LIST } from '@/audio/PresetRegistry';
import {
  MAX_STRING_COUNT,
  MIN_STRING_COUNT,
  type RootNote,
  type ScaleType,
  type SoundPresetId,
} from '@/instrument/InstrumentConfig';
import { NOTE_NAMES } from '@/instrument/ScaleMapper';

const SCALE_OPTIONS: ReadonlyArray<{ readonly id: ScaleType; readonly label: string }> = [
  { id: 'pentatonic', label: 'Pentatonic' },
  { id: 'major', label: 'Major' },
  { id: 'minor', label: 'Minor' },
  { id: 'suspended', label: 'Suspended' },
];

export interface SoundPanelProps {
  readonly open: boolean;
  readonly onClose: () => void;
}

export function SoundPanel({ open, onClose }: SoundPanelProps) {
  const {
    settings,
    audioStatus,
    unlockAudio,
    recoverAudio,
    showNoteLabels,
    setShowNoteLabels,
    setSoundPreset,
    setRootNote,
    setScale,
    setStringCount,
    setMasterVolume,
    setReverbAmount,
    setDelayAmount,
  } = useAppState();

  if (!open) {
    return null;
  }

  const activePreset = getSoundPreset(settings.soundPreset);

  return (
    <aside
      id="sound-studio-panel"
      className="studio-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="sound-panel-heading"
    >
      <div className="studio-panel-header">
        <div className="studio-panel-title-wrap">
          <SlidersHorizontal size={16} aria-hidden="true" />
          <h2 id="sound-panel-heading" className="studio-panel-title">
            Sound &amp; Scale
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={onClose}
          aria-label="Close sound panel"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="studio-panel-body">
        {audioStatus === 'locked' ? (
          <div className="panel-alert panel-alert--warn">
            <span>Audio is locked until you unlock sound.</span>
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
          <div className="panel-alert panel-alert--warn">
            <span>Audio context suspended by the browser.</span>
            <button
              type="button"
              className="btn btn-amber btn-compact"
              onClick={() => {
                void recoverAudio();
              }}
            >
              Resume sound
            </button>
          </div>
        ) : null}

        <div className="control-field">
          <label htmlFor="sound-preset-select" className="control-label">
            Sound preset
          </label>
          <select
            id="sound-preset-select"
            className="control-select"
            value={settings.soundPreset}
            onChange={(event) => {
              setSoundPreset(event.target.value as SoundPresetId);
            }}
          >
            {SOUND_PRESET_LIST.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
          <p className="control-description">{activePreset.description}</p>
        </div>

        <div className="control-row">
          <div className="control-field">
            <label htmlFor="root-note-select" className="control-label">
              Root note
            </label>
            <select
              id="root-note-select"
              className="control-select"
              value={settings.rootNote}
              onChange={(event) => {
                setRootNote(event.target.value as RootNote);
              }}
            >
              {NOTE_NAMES.map((note) => (
                <option key={note} value={note}>
                  {note}
                </option>
              ))}
            </select>
          </div>

          <div className="control-field">
            <label htmlFor="scale-select" className="control-label">
              Scale
            </label>
            <select
              id="scale-select"
              className="control-select"
              value={settings.scale}
              onChange={(event) => {
                setScale(event.target.value as ScaleType);
              }}
            >
              {SCALE_OPTIONS.map((scale) => (
                <option key={scale.id} value={scale.id}>
                  {scale.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="control-field">
          <div className="control-label-row">
            <label htmlFor="string-count-range" className="control-label">
              Strings
            </label>
            <span className="control-value mono-readout">{settings.stringCount}</span>
          </div>
          <input
            id="string-count-range"
            type="range"
            className="control-range"
            min={MIN_STRING_COUNT}
            max={MAX_STRING_COUNT}
            step={1}
            value={settings.stringCount}
            onChange={(event) => {
              setStringCount(Number(event.target.value));
            }}
          />
        </div>

        <div className="control-field">
          <div className="control-label-row">
            <label htmlFor="master-volume-range" className="control-label">
              Master volume
            </label>
            <span className="control-value mono-readout">
              {Math.round(settings.masterVolume * 100)}%
            </span>
          </div>
          <input
            id="master-volume-range"
            type="range"
            className="control-range"
            min={0}
            max={1}
            step={0.01}
            value={settings.masterVolume}
            onChange={(event) => {
              setMasterVolume(Number(event.target.value));
            }}
          />
        </div>

        <div className="control-field">
          <div className="control-label-row">
            <label htmlFor="reverb-amount-range" className="control-label">
              Reverb
            </label>
            <span className="control-value mono-readout">
              {Math.round(settings.reverbAmount * 100)}%
            </span>
          </div>
          <input
            id="reverb-amount-range"
            type="range"
            className="control-range"
            min={0}
            max={1}
            step={0.01}
            value={settings.reverbAmount}
            onChange={(event) => {
              setReverbAmount(Number(event.target.value));
            }}
          />
        </div>

        <div className="control-field">
          <div className="control-label-row">
            <label htmlFor="delay-amount-range" className="control-label">
              Delay
            </label>
            <span className="control-value mono-readout">
              {Math.round(settings.delayAmount * 100)}%
            </span>
          </div>
          <input
            id="delay-amount-range"
            type="range"
            className="control-range"
            min={0}
            max={1}
            step={0.01}
            value={settings.delayAmount}
            onChange={(event) => {
              setDelayAmount(Number(event.target.value));
            }}
          />
        </div>

        <div className="control-toggle-row">
          <span className="control-label">Note labels</span>
          <button
            type="button"
            className="btn btn-compact"
            aria-pressed={showNoteLabels}
            onClick={() => {
              setShowNoteLabels(!showNoteLabels);
            }}
          >
            {showNoteLabels ? 'Shown' : 'Hidden'}
          </button>
        </div>
      </div>
    </aside>
  );
}
