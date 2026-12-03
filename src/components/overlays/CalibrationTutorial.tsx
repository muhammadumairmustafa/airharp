import { Crosshair, Sparkles, X } from 'lucide-react';
import type { CalibrationTutorialStep } from '@/app/state/useAppState';
import type { InputMode } from '@/instrument/InstrumentConfig';

export interface CalibrationTutorialProps {
  readonly open: boolean;
  readonly step: CalibrationTutorialStep;
  readonly inputMode: InputMode;
  readonly calibrationFeedback: string | null;
  readonly onSetCenter: () => void;
  readonly onSkipCalibration: () => void;
  readonly onDismiss: () => void;
}

export function CalibrationTutorial({
  open,
  step,
  inputMode,
  calibrationFeedback,
  onSetCenter,
  onSkipCalibration,
  onDismiss,
}: CalibrationTutorialProps) {
  if (!open || inputMode === 'unselected') {
    return null;
  }

  return (
    <section
      className="calibration-banner"
      aria-label="Calibration and first-pluck guide"
      role="region"
    >
      {step === 'calibrate' ? (
        <div className="calibration-banner-inner">
          <div className="calibration-banner-copy">
            <Crosshair size={16} className="calibration-banner-icon" aria-hidden="true" />
            <div>
              <p className="calibration-banner-title">
                {inputMode === 'camera'
                  ? 'Hold one hand comfortably in frame'
                  : 'Center your simulated fingertip'}
              </p>
              <p className="calibration-banner-detail">
                {calibrationFeedback ??
                  (inputMode === 'camera'
                    ? 'Align your natural resting hand position with the center of the string field.'
                    : 'Set your pointer center or skip to keep the default stage mapping.')}
              </p>
            </div>
          </div>

          <div className="calibration-banner-actions">
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={onSetCenter}
            >
              Set center
            </button>
            <button type="button" className="btn btn-compact" onClick={onSkipCalibration}>
              Skip
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              aria-label="Dismiss guide"
              onClick={onDismiss}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="calibration-banner-inner">
          <div className="calibration-banner-copy">
            <Sparkles size={16} className="calibration-banner-icon" aria-hidden="true" />
            <div>
              <p className="calibration-banner-title">Pluck any string to begin</p>
              <p className="calibration-banner-detail">
                {inputMode === 'camera'
                  ? 'Sweep a fingertip horizontally across any virtual string — or press keys 1–0.'
                  : 'Move the pointer across a string, press Arrow keys, or press keys 1–0.'}
              </p>
            </div>
          </div>

          <div className="calibration-banner-actions">
            <button type="button" className="btn btn-compact" onClick={onDismiss}>
              Dismiss
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
