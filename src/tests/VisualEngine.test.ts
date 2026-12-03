import type * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createPluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import { buildStringLayout } from '@/instrument/StringLayout';
import { canonicalToInstrumentPlane } from '@/vision/coordinateMapping';
import type { TrackingFrame } from '@/vision/landmarkTypes';
import { InstrumentScene, type WebGLRendererFactory } from '@/visuals/InstrumentScene';
import { ParticleSystem } from '@/visuals/ParticleSystem';
import {
  evaluateStandingWaveDisplacement,
  StringRenderer,
} from '@/visuals/StringRenderer';
import {
  getQualityProfile,
  getVisualPreset,
  QUALITY_MODES,
  VISUAL_PRESET_IDS,
} from '@/visuals/VisualPresets';

function createMockWebGLRenderer(isWebGL2 = true): THREE.WebGLRenderer {
  const mockRenderer = {
    capabilities: { isWebGL2 },
    info: { render: { calls: 7 } },
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    setClearColor: vi.fn(),
    render: vi.fn(),
    dispose: vi.fn(),
  };
  return mockRenderer as unknown as THREE.WebGLRenderer;
}

describe('VisualPresets and QualityModeProfiles', () => {
  it('defines all 5 visual presets with valid colors and backdrop config', () => {
    expect(VISUAL_PRESET_IDS).toEqual(['aurora', 'ion', 'ember', 'void', 'prism']);

    for (const id of VISUAL_PRESET_IDS) {
      const preset = getVisualPreset(id);
      expect(preset.id).toBe(id);
      expect(preset.backgroundColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.idleStringColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.activePluckColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.secondaryAccentColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.particleTintColor).toMatch(/^#[0-9a-f]{6}$/i);
      expect(preset.glowOpacity).toBeGreaterThan(0);
      expect(preset.glowOpacity).toBeLessThanOrEqual(1);
      expect(preset.backdrop.primaryOpacity).toBeGreaterThan(0);
    }

    expect(getVisualPreset('prism').spectralSpread).toBe(true);
    expect(getVisualPreset('void').spectralSpread).toBe(false);
  });

  it('defines all 3 quality mode profiles with exact DPR, particle, segment, and glow settings', () => {
    expect(QUALITY_MODES).toEqual(['performance', 'balanced', 'quality']);

    const performance = getQualityProfile('performance');
    expect(performance.dprCap).toBe(1);
    expect(performance.particlePoolCapacity).toBe(32);
    expect(performance.stringSegments).toBe(16);
    expect(performance.glowHalosEnabled).toBe(false);

    const balanced = getQualityProfile('balanced');
    expect(balanced.dprCap).toBe(1.5);
    expect(balanced.particlePoolCapacity).toBe(96);
    expect(balanced.stringSegments).toBe(28);
    expect(balanced.glowHalosEnabled).toBe(true);

    const quality = getQualityProfile('quality');
    expect(quality.dprCap).toBe(2);
    expect(quality.particlePoolCapacity).toBe(192);
    expect(quality.stringSegments).toBe(40);
    expect(quality.glowHalosEnabled).toBe(true);
  });
});

describe('StringRenderer', () => {
  it('places strings at exact canonicalToInstrumentPlane coordinates and vibrates along damped standing wave', () => {
    const strings = buildStringLayout({ stringCount: 8 });
    const renderer = new StringRenderer({
      preset: getVisualPreset('aurora'),
      segments: 16,
      glowHalosEnabled: true,
    });
    renderer.setStrings(strings);

    const target = strings[2];
    expect(target).toBeDefined();
    if (!target) {
      return;
    }

    const expectedTop = canonicalToInstrumentPlane({
      x: target.x,
      y: target.yTop,
      z: 0,
    });
    const expectedBottom = canonicalToInstrumentPlane({
      x: target.x,
      y: target.yBottom,
      z: 0,
    });

    const initialSnapshot = renderer.getStringSnapshot(target.stringId);
    expect(initialSnapshot).toBeDefined();
    expect(initialSnapshot?.worldX).toBeCloseTo(expectedTop.x, 5);
    expect(initialSnapshot?.worldYTop).toBeCloseTo(expectedTop.y, 5);
    expect(initialSnapshot?.worldYBottom).toBeCloseTo(expectedBottom.y, 5);
    expect(initialSnapshot?.active).toBe(false);

    expect(renderer.triggerPluck(target.stringId, 0.85)).toBe(true);
    const pluckedSnapshot = renderer.getStringSnapshot(target.stringId);
    expect(pluckedSnapshot?.active).toBe(true);
    expect(pluckedSnapshot?.glowVisible).toBe(true);
    expect(pluckedSnapshot?.maxDisplacement ?? 0).toBeGreaterThan(0.03);

    // Endpoints stay pinned at worldX while midpoint displaces by exact standing wave amplitude.
    const positions = renderer.getStringPositions(target.stringId);
    expect(positions).toBeDefined();
    if (positions) {
      const pointCount = 17;
      const midIndex = 8;
      expect(positions[0]).toBeCloseTo(expectedTop.x, 6);
      expect(positions[(pointCount - 1) * 3]).toBeCloseTo(expectedTop.x, 6);
      const midDisplacement = (positions[midIndex * 3] ?? 0) - expectedTop.x;
      expect(midDisplacement).toBeCloseTo(pluckedSnapshot?.amplitude ?? 0, 5);
    }

    // Check helper formula directly as well.
    expect(evaluateStandingWaveDisplacement(0, 0.05, 3.8, 50, 0)).toBeCloseTo(0, 6);
    expect(evaluateStandingWaveDisplacement(1, 0.05, 3.8, 50, 0)).toBeCloseTo(0, 6);
    expect(evaluateStandingWaveDisplacement(0.5, 0.05, 3.8, 50, 0)).toBeCloseTo(0.05, 6);

    // Advance time until string smoothly decays back to rest.
    for (let i = 0; i < 40; i += 1) {
      renderer.update(0.05);
    }

    const settled = renderer.getStringSnapshot(target.stringId);
    expect(settled?.active).toBe(false);
    expect(settled?.glowVisible).toBe(false);
    expect(settled?.maxDisplacement).toBe(0);

    renderer.dispose();
  });

  it('disables glow halos in performance mode and minimizes displacement in reducedMotion', () => {
    const strings = buildStringLayout({ stringCount: 8 });
    const first = strings[0];
    expect(first).toBeDefined();
    if (!first) {
      return;
    }

    const renderer = new StringRenderer({
      preset: getVisualPreset('ion'),
      segments: 16,
      glowHalosEnabled: false,
      reducedMotion: true,
    });
    renderer.setStrings(strings);
    renderer.triggerPluck(first.stringId, 1.0);

    const snapshot = renderer.getStringSnapshot(first.stringId);
    expect(snapshot?.glowVisible).toBe(false);
    expect(snapshot?.maxDisplacement ?? 1).toBeLessThanOrEqual(0.004);

    renderer.dispose();
  });
});

describe('ParticleSystem', () => {
  it('maintains fixed pre-allocated buffer capacity on wraparound and expires particles smoothly', () => {
    const capacity = 32;
    const particles = new ParticleSystem(capacity);
    const initialBuffer = particles.getPositionBuffer();

    expect(particles.getCapacity()).toBe(capacity);
    expect(initialBuffer.length).toBe(capacity * 3);
    expect(particles.getActiveCount()).toBe(0);

    // Spawn more particles than pool capacity to verify ring-buffer wraparound without reallocation.
    particles.spawnBurst(0, 0, 0, 0.8, '#36d9f5', 20);
    expect(particles.getActiveCount()).toBe(20);
    expect(particles.getWriteCursor()).toBe(20);

    particles.spawnBurst(0.2, 0.1, 0, 0.9, '#8c7dff', 20);
    expect(particles.getPositionBuffer()).toBe(initialBuffer);
    expect(particles.getPositionBuffer().length).toBe(capacity * 3);
    expect(particles.getActiveCount()).toBe(capacity);
    expect(particles.getWriteCursor()).toBe(8);

    // Advance enough simulation time for all particles to expire.
    for (let i = 0; i < 30; i += 1) {
      particles.update(0.05);
    }

    expect(particles.getActiveCount()).toBe(0);
    expect(particles.getPositionBuffer()).toBe(initialBuffer);

    particles.dispose();
  });
});

describe('InstrumentScene', () => {
  it('handles WebGL2 unavailability gracefully without throwing', () => {
    const statusChanges: Array<{ status: string; detail: string }> = [];
    const scene = new InstrumentScene({
      onContextStatusChange: (status, detail) => {
        statusChanges.push({ status, detail });
      },
    });

    const canvas = document.createElement('canvas');
    const attached = scene.attach(canvas);

    expect(attached).toBe(false);
    expect(scene.getContextStatus()).toBe('unavailable');
    expect(statusChanges).toHaveLength(1);
    expect(statusChanges[0]?.status).toBe('unavailable');

    scene.dispose();
  });

  it('connects PluckEventBus, updates tracking indicators, handles context loss/restore, and resizes cleanly', () => {
    const statusChanges: string[] = [];
    const mockRenderer = createMockWebGLRenderer(true);
    const rendererFactory: WebGLRendererFactory = () => mockRenderer;
    const strings = buildStringLayout({ stringCount: 10 });
    const bus = new PluckEventBus();

    const scene = new InstrumentScene({
      strings,
      visualPreset: 'aurora',
      qualityMode: 'balanced',
      bus,
      onContextStatusChange: (status) => {
        statusChanges.push(status);
      },
    });

    const canvas = document.createElement('canvas');
    const attached = scene.attach(canvas, {
      width: 1280,
      height: 720,
      devicePixelRatio: 2,
      rendererFactory,
    });

    expect(attached).toBe(true);
    expect(scene.getContextStatus()).toBe('webgl2');
    expect(statusChanges).toEqual(['webgl2']);

    // Feed a tracking frame with 1 fingertip and verify indicator updates.
    const frame: TrackingFrame = {
      timestampMs: 100,
      inferenceMs: 5,
      source: 'camera',
      mirroredX: true,
      hands: [
        {
          id: 'hand-1',
          handedness: 'right',
          confidence: 0.92,
          landmarks: [],
          fingertips: [
            {
              fingerId: 'index',
              landmarkIndex: 8,
              landmark: { x: strings[3]?.x ?? 0.4, y: 0.35, z: -0.02 },
            },
          ],
        },
      ],
    };
    scene.updateTrackingFrame(frame);

    const targetString = strings[3];
    expect(targetString).toBeDefined();
    if (!targetString) {
      return;
    }

    // Emit PluckEvent on shared bus and verify both StringRenderer and ParticleSystem respond.
    bus.emit(
      createPluckEvent({
        timestampMs: 120,
        stringId: targetString.stringId,
        note: targetString.note,
        frequencyHz: targetString.frequencyHz,
        velocity: 0.8,
        handedness: 'right',
        fingerId: 'index',
        confidence: 0.92,
        source: 'camera',
      }),
    );

    expect(
      scene.getStringRenderer().getStringSnapshot(targetString.stringId)?.active,
    ).toBe(true);
    expect(scene.getParticleSystem().getActiveCount()).toBeGreaterThan(0);

    // Step simulation and verify metrics.
    scene.step(0.016);
    const metrics = scene.getMetrics();
    expect(metrics.drawCalls).toBe(7);
    expect(metrics.stringCount).toBe(10);
    expect(metrics.contextStatus).toBe('webgl2');

    // Resize to narrow portrait viewport and ensure camera pulls back so the instrument plane stays framed.
    const landscapeZ = scene.getCamera().position.z;
    scene.resize(400, 800, 2);
    const camera = scene.getCamera();
    expect(camera.aspect).toBeCloseTo(0.5, 4);
    expect(camera.position.z).toBeGreaterThan(landscapeZ * 1.8);
    expect(camera.position.z).toBeGreaterThan(4.5);

    // Switch quality mode to performance (DPR cap 1, particle pool 32).
    scene.setQualityMode('performance');
    expect(scene.getParticleSystem().getCapacity()).toBe(32);

    // Simulate WebGL context lost and restored.
    const lostEvent = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lostEvent);
    expect(lostEvent.defaultPrevented).toBe(true);
    expect(scene.getContextStatus()).toBe('context-lost');

    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(scene.getContextStatus()).toBe('webgl2');

    scene.setPaused(true);
    scene.setVisualPreset('ember');
    scene.setReducedMotion(true);
    expect(scene.getParticleSystem().getActiveCount()).toBe(0);

    scene.dispose();
  });
});
