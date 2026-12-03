import { Activity, ArrowLeft, Volume2, VolumeX } from 'lucide-react';
import type { SystemStatus } from '@/app/state/statusModel';
import { useAppState } from '@/app/state/useAppState';

function getOverallStatusSummary(systemStatus: SystemStatus): {
  label: string;
  dotClass: string;
} {
  const { camera, tracking, environment } = systemStatus;

  if (camera.status === 'ready' && tracking.status === 'ready') {
    return { label: 'Tracking active', dotClass: 'status-dot--ok' };
  }
  if (tracking.status === 'demo') {
    return { label: 'Demo mode', dotClass: 'status-dot--demo' };
  }
  if (camera.status === 'requesting' || tracking.status === 'loading') {
    return { label: 'Initializing input', dotClass: 'status-dot--warn' };
  }
  if (camera.status === 'denied') {
    return { label: 'Camera denied', dotClass: 'status-dot--warn' };
  }
  if (camera.status === 'unavailable') {
    return { label: 'No camera', dotClass: 'status-dot--warn' };
  }
  if (camera.status === 'error' || tracking.status === 'error') {
    return { label: 'Input error', dotClass: 'status-dot--danger' };
  }
  if (!environment.hasWebGL2 || !environment.hasWebAudio) {
    return { label: 'Check capabilities', dotClass: 'status-dot--danger' };
  }
  if (!environment.isSecureContext) {
    return { label: 'Insecure context', dotClass: 'status-dot--warn' };
  }
  return { label: 'System ready', dotClass: 'status-dot--ok' };
}

export function TopBar() {
  const {
    route,
    navigate,
    systemStatus,
    statusPanelOpen,
    setStatusPanelOpen,
    audioStatus,
    audioDetail,
    unlockAudio,
    recoverAudio,
  } = useAppState();
  const summary = getOverallStatusSummary(systemStatus);

  return (
    <header className="top-bar">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
        <button
          type="button"
          className="brand-lockup"
          onClick={() => {
            navigate('landing');
          }}
          aria-label="AIRHARP home"
        >
          <span className="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <line
                x1="3"
                y1="2"
                x2="3"
                y2="14"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <line
                x1="6.3"
                y1="2"
                x2="6.3"
                y2="14"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <line
                x1="9.7"
                y1="2"
                x2="9.7"
                y2="14"
                stroke="currentColor"
                strokeWidth="1.4"
              />
              <line
                x1="13"
                y1="2"
                x2="13"
                y2="14"
                stroke="currentColor"
                strokeWidth="1.4"
              />
            </svg>
          </span>
          <span className="brand-wordmark">AIRHARP</span>
        </button>

        {route !== 'landing' ? (
          <button
            type="button"
            className="btn btn-ghost btn-compact"
            onClick={() => {
              navigate('landing');
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Exit instrument
          </button>
        ) : null}
      </div>

      <div className="top-bar-actions">
        {route !== 'landing' ? (
          audioStatus === 'locked' ? (
            <button
              type="button"
              className="btn btn-primary btn-compact"
              onClick={() => {
                void unlockAudio();
              }}
            >
              <Volume2 size={14} aria-hidden="true" />
              Enable sound
            </button>
          ) : audioStatus === 'suspended' ? (
            <button
              type="button"
              className="btn btn-amber btn-compact"
              onClick={() => {
                void recoverAudio();
              }}
            >
              <Volume2 size={14} aria-hidden="true" />
              Resume sound
            </button>
          ) : audioStatus === 'error' ? (
            <button
              type="button"
              className="btn btn-amber btn-compact"
              title={audioDetail}
              onClick={() => {
                void unlockAudio();
              }}
            >
              <Volume2 size={14} aria-hidden="true" />
              Retry sound
            </button>
          ) : audioStatus === 'ready' ? (
            <span className="mode-pill mode-pill--live" role="status">
              <Volume2 size={12} aria-hidden="true" style={{ marginRight: '0.35rem' }} />
              Sound on
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-compact"
              disabled
              title={audioDetail}
            >
              <VolumeX size={14} aria-hidden="true" />
              Audio unsupported
            </button>
          )
        ) : null}

        <button
          type="button"
          className="status-pill"
          aria-expanded={statusPanelOpen}
          aria-controls="system-status-drawer"
          onClick={() => {
            setStatusPanelOpen(!statusPanelOpen);
          }}
        >
          <span className={`status-dot ${summary.dotClass}`} aria-hidden="true" />
          <Activity size={13} aria-hidden="true" />
          <span>{summary.label}</span>
        </button>
      </div>
    </header>
  );
}
