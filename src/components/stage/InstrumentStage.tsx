import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { RendererStatus } from '@/app/state/statusModel';
import type { QualityMode, VisualPresetId } from '@/instrument/InstrumentConfig';
import type { PluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import type { VirtualString } from '@/instrument/StringLayout';
import {
  canonicalToInstrumentPlane,
  type CalibrationTransform,
} from '@/vision/coordinateMapping';
import type { TrackingFrame } from '@/vision/landmarkTypes';
import { InstrumentScene, type WebGLRendererFactory } from '@/visuals/InstrumentScene';

const PLANE_MARGIN_HALF_EXTENT = 0.9;

export interface InstrumentStageHandle {
  readonly updateTrackingFrame: (frame: TrackingFrame) => void;
  readonly getScene: () => InstrumentScene | null;
}

export interface InstrumentStageProps {
  readonly pluckBus: PluckEventBus;
  readonly strings: readonly VirtualString[];
  readonly visualPreset: VisualPresetId;
  readonly qualityMode: QualityMode;
  readonly reducedMotion: boolean;
  readonly calibration: CalibrationTransform;
  readonly showNoteLabels: boolean;
  readonly lastPluck: PluckEvent | null;
  readonly rendererStatus: RendererStatus;
  readonly rendererDetail: string;
  readonly rendererFactory?: WebGLRendererFactory;
  readonly onContextStatusChange: (status: RendererStatus, detail: string) => void;
}

export const InstrumentStage = forwardRef<InstrumentStageHandle, InstrumentStageProps>(
  function InstrumentStage(
    {
      pluckBus,
      strings,
      visualPreset,
      qualityMode,
      reducedMotion,
      calibration,
      showNoteLabels,
      lastPluck,
      rendererStatus,
      rendererDetail,
      rendererFactory,
      onContextStatusChange,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const sceneRef = useRef<InstrumentScene | null>(null);
    const statusCallbackRef = useRef(onContextStatusChange);
    const [viewportAspect, setViewportAspect] = useState(16 / 9);

    useEffect(() => {
      statusCallbackRef.current = onContextStatusChange;
    }, [onContextStatusChange]);

    useImperativeHandle(
      ref,
      () => ({
        updateTrackingFrame: (frame: TrackingFrame) => {
          sceneRef.current?.updateTrackingFrame(frame);
        },
        getScene: () => sceneRef.current,
      }),
      [],
    );

    // Mount and own InstrumentScene lifecycle for the stage canvas
    useEffect(() => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) {
        return;
      }

      const scene = new InstrumentScene({
        bus: pluckBus,
        visualPreset,
        qualityMode,
        reducedMotion,
        strings,
        calibration,
        onContextStatusChange: (status, detail) => {
          statusCallbackRef.current(status, detail);
        },
      });
      sceneRef.current = scene;

      const rect = container.getBoundingClientRect();
      const width = rect.width > 0 ? Math.round(rect.width) : 1280;
      const height = rect.height > 0 ? Math.round(rect.height) : 720;
      setViewportAspect(width / Math.max(1, height));

      scene.attach(canvas, {
        width,
        height,
        devicePixelRatio:
          typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
            ? window.devicePixelRatio
            : 1,
        ...(rendererFactory ? { rendererFactory } : {}),
      });

      scene.setPaused(typeof document !== 'undefined' && document.hidden);

      const handleVisibilityChange = () => {
        scene.setPaused(document.hidden);
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      let resizeObserver: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver((entries) => {
          const entry = entries[0];
          const nextWidth = entry
            ? Math.round(entry.contentRect.width)
            : Math.round(container.getBoundingClientRect().width);
          const nextHeight = entry
            ? Math.round(entry.contentRect.height)
            : Math.round(container.getBoundingClientRect().height);
          if (nextWidth > 0 && nextHeight > 0) {
            setViewportAspect(nextWidth / nextHeight);
            scene.resize(
              nextWidth,
              nextHeight,
              typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
                ? window.devicePixelRatio
                : 1,
            );
          }
        });
        resizeObserver.observe(container);
      }

      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        resizeObserver?.disconnect();
        scene.dispose();
        if (sceneRef.current === scene) {
          sceneRef.current = null;
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pluckBus, rendererFactory]);

    useEffect(() => {
      sceneRef.current?.setVisualPreset(visualPreset);
    }, [visualPreset]);

    useEffect(() => {
      sceneRef.current?.setQualityMode(qualityMode);
    }, [qualityMode]);

    useEffect(() => {
      sceneRef.current?.setReducedMotion(reducedMotion);
    }, [reducedMotion]);

    useEffect(() => {
      sceneRef.current?.setStrings(strings);
    }, [strings]);

    useEffect(() => {
      sceneRef.current?.setCalibration(calibration);
    }, [calibration]);

    const webglActive = rendererStatus === 'webgl2';
    const showFallbackNotice =
      rendererStatus === 'unavailable' || rendererStatus === 'context-lost';
    const halfWidthPlane = PLANE_MARGIN_HALF_EXTENT * Math.max(1, viewportAspect);

    return (
      <div ref={containerRef} className="instrument-stage-webgl-layer">
        <canvas
          ref={canvasRef}
          className={`instrument-webgl-canvas${
            webglActive ? '' : ' instrument-webgl-canvas--hidden'
          }`}
          aria-label="AIRHARP 3D virtual string instrument"
        />

        {webglActive && showNoteLabels ? (
          <div className="stage-note-labels" aria-hidden="true">
            {strings.map((virtualString) => {
              const planeX = canonicalToInstrumentPlane({
                x: virtualString.x,
                y: 0.5,
                z: 0,
              }).x;
              const leftPercent = 50 + (planeX / halfWidthPlane) * 50;
              const isActive = lastPluck?.stringId === virtualString.stringId;
              const keyHint =
                virtualString.index < 9
                  ? String(virtualString.index + 1)
                  : virtualString.index === 9
                    ? '0'
                    : null;

              return (
                <div
                  key={virtualString.stringId}
                  className={`stage-note-chip mono-readout${
                    isActive ? ' stage-note-chip--active' : ''
                  }`}
                  style={{ left: `${leftPercent.toFixed(2)}%` }}
                >
                  <span>{virtualString.note}</span>
                  {keyHint !== null ? (
                    <span className="stage-note-key">{keyHint}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {showFallbackNotice ? (
          <div className="webgl-fallback-notice" role="status">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              {rendererStatus === 'context-lost'
                ? 'WebGL2 context lost — using 2D string plane fallback until restored.'
                : `2D string plane fallback active (${rendererDetail})`}
            </span>
          </div>
        ) : null}
      </div>
    );
  },
);
