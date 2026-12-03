import { Camera, MousePointer2, ShieldCheck, TriangleAlert } from 'lucide-react';

export interface PrivacyGateProps {
  readonly isSecureContext: boolean;
  readonly hasMediaDevices: boolean;
  readonly onEnableCamera: () => void;
  readonly onSelectDemo: () => void;
}

export function PrivacyGate({
  isSecureContext,
  hasMediaDevices,
  onEnableCamera,
  onSelectDemo,
}: PrivacyGateProps) {
  const cameraSupported = isSecureContext && hasMediaDevices;

  return (
    <section className="privacy-gate" aria-labelledby="privacy-gate-heading">
      <div className="privacy-gate-inner">
        <div className="privacy-gate-header">
          <h1 id="privacy-gate-heading" className="privacy-gate-title">
            Choose your spatial input
          </h1>
          <p className="privacy-gate-lead">
            AIRHARP tracks hand movement locally to map fingertips into the virtual string
            plane. Camera access is optional and never requested automatically.
          </p>
        </div>

        <div className="privacy-statement" role="note">
          <ShieldCheck size={18} className="privacy-statement-icon" aria-hidden="true" />
          <p className="privacy-statement-copy">
            Video frames and hand landmarks are processed <strong>100% locally</strong>{' '}
            inside your browser. Camera images and biometric landmark data are never
            uploaded, recorded remotely, or stored.
          </p>
        </div>

        {!isSecureContext ? (
          <div id="camera-context-warning" className="privacy-warning" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              Camera access requires a secure context (HTTPS or localhost). Switch to Demo
              mode here, or reopen AIRHARP over HTTPS or localhost.
            </span>
          </div>
        ) : !hasMediaDevices ? (
          <div id="camera-context-warning" className="privacy-warning" role="alert">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              This browser does not expose camera capture (`navigator.mediaDevices`). Use
              Demo mode to explore the instrument stage.
            </span>
          </div>
        ) : null}

        <div className="privacy-gate-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={!cameraSupported}
            aria-describedby={!cameraSupported ? 'camera-context-warning' : undefined}
            onClick={onEnableCamera}
          >
            <Camera size={16} aria-hidden="true" />
            Enable camera
          </button>

          <button type="button" className="btn" onClick={onSelectDemo}>
            <MousePointer2 size={16} aria-hidden="true" />
            Try demo
          </button>
        </div>

        <p className="privacy-gate-footnote mono-readout">
          DEMO MODE USES A SIMULATED POINTER / ARROW-KEY FINGERTIP — NO CAMERA ACCESS
          REQUIRED
        </p>
      </div>
    </section>
  );
}
