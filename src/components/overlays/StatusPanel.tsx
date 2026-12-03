import { useEffect } from 'react';
import {
  Camera,
  Cpu,
  Database,
  Hand,
  RefreshCw,
  ShieldCheck,
  Volume2,
  X,
} from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';
import type { CameraStatus, TrackingStatus } from '@/app/state/statusModel';

type BadgeTone = 'ok' | 'warn' | 'danger' | 'demo' | 'neutral';

function badgeClass(tone: BadgeTone): string {
  switch (tone) {
    case 'ok':
      return 'status-badge status-badge--ok';
    case 'warn':
      return 'status-badge status-badge--warn';
    case 'danger':
      return 'status-badge status-badge--danger';
    case 'demo':
      return 'status-badge status-badge--demo';
    default:
      return 'status-badge';
  }
}

function cameraBadgeTone(status: CameraStatus): BadgeTone {
  switch (status) {
    case 'ready':
      return 'ok';
    case 'requesting':
    case 'denied':
    case 'unavailable':
      return 'warn';
    case 'error':
      return 'danger';
    case 'idle':
      return 'neutral';
  }
}

function trackingBadgeTone(status: TrackingStatus): BadgeTone {
  switch (status) {
    case 'ready':
      return 'ok';
    case 'demo':
      return 'demo';
    case 'loading':
      return 'warn';
    case 'error':
      return 'danger';
    case 'inactive':
      return 'neutral';
  }
}

export function StatusPanel() {
  const { systemStatus, refreshSystemStatus, statusPanelOpen, setStatusPanelOpen } =
    useAppState();

  useEffect(() => {
    if (!statusPanelOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setStatusPanelOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [statusPanelOpen, setStatusPanelOpen]);

  if (!statusPanelOpen) {
    return null;
  }

  const { camera, tracking, audio, renderer, storage, environment, checkedAtIso } =
    systemStatus;

  return (
    <div
      className="status-drawer-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          setStatusPanelOpen(false);
        }
      }}
    >
      <aside
        id="system-status-drawer"
        className="status-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="status-drawer-heading"
      >
        <div className="status-drawer-header">
          <h2 id="status-drawer-heading" className="status-drawer-title">
            System status
          </h2>
          <button
            type="button"
            className="btn btn-ghost btn-compact"
            onClick={() => {
              setStatusPanelOpen(false);
            }}
            aria-label="Close system status"
          >
            <X size={16} aria-hidden="true" />
            Close
          </button>
        </div>

        <div className="status-drawer-body">
          <p style={{ fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
            Live browser capability checks. Camera permissions and Web Audio contexts are
            never activated automatically on load.
          </p>

          <ul className="status-list">
            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <ShieldCheck size={15} aria-hidden="true" />
                  Secure context
                </span>
                <span className={badgeClass(environment.isSecureContext ? 'ok' : 'warn')}>
                  {environment.isSecureContext ? 'HTTPS / Local' : 'Insecure'}
                </span>
              </div>
              <p className="status-item-detail">
                {environment.isSecureContext
                  ? 'Camera access is permitted by browser security policy.'
                  : 'Webcam access requires HTTPS or localhost. Demo mode remains usable.'}
              </p>
            </li>

            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <Camera size={15} aria-hidden="true" />
                  Camera API
                </span>
                <span className={badgeClass(cameraBadgeTone(camera.status))}>
                  {camera.status}
                </span>
              </div>
              <p className="status-item-detail">{camera.detail}</p>
            </li>

            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <Hand size={15} aria-hidden="true" />
                  Hand tracking
                </span>
                <span className={badgeClass(trackingBadgeTone(tracking.status))}>
                  {tracking.status}
                </span>
              </div>
              <p className="status-item-detail">{tracking.detail}</p>
            </li>

            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <Cpu size={15} aria-hidden="true" />
                  WebGL2 renderer
                </span>
                <span
                  className={badgeClass(
                    renderer.status === 'webgl2'
                      ? 'ok'
                      : renderer.status === 'context-lost'
                        ? 'warn'
                        : 'danger',
                  )}
                >
                  {renderer.status}
                </span>
              </div>
              <p className="status-item-detail">{renderer.detail}</p>
            </li>

            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <Volume2 size={15} aria-hidden="true" />
                  Audio engine
                </span>
                <span
                  className={badgeClass(
                    audio.status === 'ready'
                      ? 'ok'
                      : audio.status === 'suspended'
                        ? 'warn'
                        : audio.status === 'unsupported' || audio.status === 'error'
                          ? 'danger'
                          : 'neutral',
                  )}
                >
                  {audio.status}
                </span>
              </div>
              <p className="status-item-detail">{audio.detail}</p>
            </li>

            <li className="status-item">
              <div className="status-item-head">
                <span className="status-item-name">
                  <Database size={15} aria-hidden="true" />
                  Local storage
                </span>
                <span
                  className={badgeClass(
                    storage.status === 'ready'
                      ? 'ok'
                      : storage.status === 'quota-exceeded'
                        ? 'danger'
                        : 'warn',
                  )}
                >
                  {storage.status}
                </span>
              </div>
              <p className="status-item-detail">{storage.detail}</p>
            </li>
          </ul>

          <div
            className="mono-readout"
            style={{
              fontSize: 'var(--text-xs)',
              color: 'var(--text-muted)',
              display: 'flex',
              justifyContent: 'space-between',
            }}
          >
            <span>Reduced motion</span>
            <span>{environment.prefersReducedMotion ? 'active' : 'standard'}</span>
          </div>
        </div>

        <div className="status-drawer-footer">
          <span
            className="mono-readout"
            style={{ fontSize: 'var(--text-xs)', color: 'var(--text-muted)' }}
          >
            Checked {checkedAtIso.slice(11, 19)} UTC
          </span>
          <button type="button" className="btn btn-compact" onClick={refreshSystemStatus}>
            <RefreshCw size={13} aria-hidden="true" />
            Re-check
          </button>
        </div>
      </aside>
    </div>
  );
}
