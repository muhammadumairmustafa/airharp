import { ArrowRight, Activity, Guitar } from 'lucide-react';
import { useAppState } from '@/app/state/useAppState';

const SCHEMATIC_STRING_COUNT = 12;

export function LandingRoute() {
  const { navigate, settings, systemStatus, setStatusPanelOpen } = useAppState();

  return (
    <main className="landing-main">
      <section className="landing-copy" aria-labelledby="landing-heading">
        <h1 id="landing-heading" className="landing-title">
          Play the space between your hands.
        </h1>
        <p className="landing-lead">
          AIRHARP is a browser-based spatial musical instrument. Play the 3D virtual harp,
          or launch Air Guitar to pinch both hands together, stretch custom strings right
          on top of your webcam video, and strum them in mid-air.
        </p>

        <div className="landing-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              navigate('instrument');
            }}
          >
            Enter instrument
            <ArrowRight size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              navigate('guitar');
            }}
          >
            <Guitar size={16} aria-hidden="true" />
            Play Air Guitar
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              setStatusPanelOpen(true);
            }}
          >
            <Activity size={16} aria-hidden="true" />
            System status
          </button>
        </div>

        <dl className="landing-facts">
          <div className="landing-fact">
            <dt className="landing-fact-label">Privacy</dt>
            <dd className="landing-fact-value" style={{ margin: 0 }}>
              On-device processing only
            </dd>
          </div>
          <div className="landing-fact">
            <dt className="landing-fact-label">Graphics baseline</dt>
            <dd className="landing-fact-value mono-readout" style={{ margin: 0 }}>
              {systemStatus.environment.hasWebGL2 ? 'WebGL2 ready' : 'WebGL2 unavailable'}
            </dd>
          </div>
          <div className="landing-fact">
            <dt className="landing-fact-label">Default field</dt>
            <dd className="landing-fact-value mono-readout" style={{ margin: 0 }}>
              {settings.stringCount} strings · {settings.rootNote} {settings.scale}
            </dd>
          </div>
        </dl>
      </section>

      <figure
        className="landing-field-frame"
        aria-label="Schematic of the twelve virtual strings in the AIRHARP interaction plane"
      >
        <svg
          className="field-schematic-svg"
          viewBox="0 0 480 300"
          role="img"
          aria-hidden="true"
        >
          {/* Horizontal interaction plane boundary */}
          <line
            x1="36"
            y1="44"
            x2="444"
            y2="44"
            stroke="rgba(232,238,247,0.14)"
            strokeWidth="1"
          />
          <line
            x1="36"
            y1="256"
            x2="444"
            y2="256"
            stroke="rgba(232,238,247,0.14)"
            strokeWidth="1"
          />
          {/* Focal crossing plane */}
          <line
            x1="28"
            y1="150"
            x2="452"
            y2="150"
            stroke="rgba(140,125,255,0.28)"
            strokeDasharray="4 6"
            strokeWidth="1"
          />
          {Array.from({ length: SCHEMATIC_STRING_COUNT }, (_, idx) => {
            const x = 58 + idx * 33;
            const isFocal = idx === 4 || idx === 7;
            return (
              <g key={idx}>
                <line
                  x1={x}
                  y1="44"
                  x2={x}
                  y2="256"
                  stroke={isFocal ? 'rgba(54,217,245,0.75)' : 'rgba(232,238,247,0.28)'}
                  strokeWidth={isFocal ? '1.6' : '1'}
                />
                <circle
                  cx={x}
                  cy="150"
                  r={isFocal ? '3' : '1.8'}
                  fill={isFocal ? '#36d9f5' : 'rgba(232,238,247,0.45)'}
                />
              </g>
            );
          })}
        </svg>

        <figcaption className="field-frame-caption mono-readout">
          <span>PLANE Z=0 · {SCHEMATIC_STRING_COUNT} STRINGS</span>
          <span>ON-DEVICE TRACKING · OPT-IN</span>
        </figcaption>
      </figure>
    </main>
  );
}
