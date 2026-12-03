import { Crosshair, RotateCcw, Settings2, X } from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';
import type { UseCameraResult } from '@/camera/useCamera';
import type {
  HandMode,
  QualityMode,
  VisualPresetId,
} from '@/instrument/InstrumentConfig';
import {
  getQualityProfile,
  getVisualPreset,
  QUALITY_MODES,
  VISUAL_PRESET_IDS,
} from '@/visuals/VisualPresets';

export interface SettingsPanelProps {
  readonly open: boolean;
  readonly camera: UseCameraResult;
  readonly onClose: () => void;
  readonly onRecalibrate: () => void;
}

export function SettingsPanel({
  open,
  camera,
  onClose,
  onRecalibrate,
}: SettingsPanelProps) {
  const {
    settings,
    calibration,
    setVisualPreset,
    setQualityMode,
    setHandMode,
    setShowLandmarkOverlay,
    resetCalibration,
  } = useAppState();

  if (!open) {
    return null;
  }

  const activeVisual = getVisualPreset(settings.visualPreset);
  const activeQuality = getQualityProfile(settings.qualityMode);

  return (
    <aside
      id="instrument-settings-panel"
      className="studio-panel"
      role="dialog"
      aria-modal="false"
      aria-labelledby="settings-panel-heading"
    >
      <div className="studio-panel-header">
        <div className="studio-panel-title-wrap">
          <Settings2 size={16} aria-hidden="true" />
          <h2 id="settings-panel-heading" className="studio-panel-title">
            Instrument Settings
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-compact"
          onClick={onClose}
          aria-label="Close settings panel"
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="studio-panel-body">
        <div className="control-field">
          <label htmlFor="visual-preset-select" className="control-label">
            Visual preset
          </label>
          <select
            id="visual-preset-select"
            className="control-select"
            value={settings.visualPreset}
            onChange={(event) => {
              setVisualPreset(event.target.value as VisualPresetId);
            }}
          >
            {VISUAL_PRESET_IDS.map((id) => (
              <option key={id} value={id}>
                {getVisualPreset(id).label}
              </option>
            ))}
          </select>
          <p className="control-description">{activeVisual.description}</p>
        </div>

        <div className="control-field">
          <label htmlFor="quality-mode-select" className="control-label">
            Quality mode
          </label>
          <select
            id="quality-mode-select"
            className="control-select"
            value={settings.qualityMode}
            onChange={(event) => {
              setQualityMode(event.target.value as QualityMode);
            }}
          >
            {QUALITY_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {getQualityProfile(mode).label}
              </option>
            ))}
          </select>
          <p className="control-description mono-readout">
            DPR cap {activeQuality.dprCap}x · {activeQuality.particlePoolCapacity}{' '}
            particles · {activeQuality.glowHalosEnabled ? 'glow on' : 'glow off'}
          </p>
        </div>

        <div className="control-field">
          <label htmlFor="hand-mode-select" className="control-label">
            Hand mode
          </label>
          <select
            id="hand-mode-select"
            className="control-select"
            value={settings.handMode}
            onChange={(event) => {
              setHandMode(event.target.value as HandMode);
            }}
          >
            <option value="one-hand">One-hand</option>
            <option value="two-hand">Two-hand</option>
          </select>
        </div>

        <div className="control-toggle-row">
          <span className="control-label">Show landmarks</span>
          <button
            type="button"
            className="btn btn-compact"
            aria-pressed={settings.showLandmarkOverlay}
            onClick={() => {
              setShowLandmarkOverlay(!settings.showLandmarkOverlay);
            }}
          >
            {settings.showLandmarkOverlay ? 'On' : 'Off'}
          </button>
        </div>

        <div className="control-field">
          <label htmlFor="settings-camera-device-select" className="control-label">
            Camera device
          </label>
          {camera.devices.length > 0 ? (
            <select
              id="settings-camera-device-select"
              className="control-select"
              value={camera.selectedDeviceId ?? ''}
              disabled={camera.status !== 'ready'}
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
          ) : (
            <p className="control-description">
              {camera.status === 'ready'
                ? 'Using active default camera.'
                : 'Enable camera to list and switch video devices.'}
            </p>
          )}
        </div>

        <div className="control-field">
          <span className="control-label">Tracking calibration</span>
          <p className="control-description mono-readout">
            Offset ({calibration.offsetX.toFixed(2)}, {calibration.offsetY.toFixed(2)}) ·
            Scale ({calibration.scaleX.toFixed(2)}, {calibration.scaleY.toFixed(2)})
          </p>
          <div className="control-button-row">
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => {
                onRecalibrate();
                onClose();
              }}
            >
              <Crosshair size={14} aria-hidden="true" />
              Recalibrate
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              onClick={resetCalibration}
            >
              <RotateCcw size={14} aria-hidden="true" />
              Reset center
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
