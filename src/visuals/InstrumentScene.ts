import * as THREE from 'three';
import type { RendererStatus } from '@/app/state/statusModel';
import type { QualityMode, VisualPresetId } from '@/instrument/InstrumentConfig';
import type { PluckEvent, PluckEventBus } from '@/instrument/PluckEvent';
import {
  buildStringLayout,
  findStringById,
  type VirtualString,
} from '@/instrument/StringLayout';
import {
  canonicalToInstrumentPlane,
  IDENTITY_CALIBRATION,
  landmarkToCanonical,
  normalizeCalibrationTransform,
  type CalibrationTransform,
} from '@/vision/coordinateMapping';
import type { TrackingFrame } from '@/vision/landmarkTypes';
import { ParticleSystem } from '@/visuals/ParticleSystem';
import { StringRenderer } from '@/visuals/StringRenderer';
import {
  getQualityProfile,
  getVisualPreset,
  type QualityModeProfile,
  type VisualPresetDefinition,
} from '@/visuals/VisualPresets';

const CAMERA_FOV_DEG = 42;
const PLANE_MARGIN_HALF_EXTENT = 0.9;
const MAX_FINGERTIP_INDICATORS = 10;
const BRIDGE_DEFAULT_X_MIN = -0.78;
const BRIDGE_DEFAULT_X_MAX = 0.78;
const BRIDGE_DEFAULT_Y_TOP = 0.7;
const BRIDGE_DEFAULT_Y_BOTTOM = -0.7;

export type ContextStatusListener = (status: RendererStatus, detail: string) => void;

export type WebGLRendererFactory = (
  parameters: THREE.WebGLRendererParameters,
) => THREE.WebGLRenderer;

export interface InstrumentSceneOptions {
  readonly visualPreset?: VisualPresetId;
  readonly qualityMode?: QualityMode;
  readonly reducedMotion?: boolean;
  readonly strings?: readonly VirtualString[];
  readonly calibration?: Partial<CalibrationTransform>;
  readonly onContextStatusChange?: ContextStatusListener;
  readonly bus?: PluckEventBus;
}

export interface InstrumentSceneAttachOptions {
  readonly width?: number;
  readonly height?: number;
  readonly devicePixelRatio?: number;
  readonly visualPreset?: VisualPresetId;
  readonly qualityMode?: QualityMode;
  readonly reducedMotion?: boolean;
  readonly strings?: readonly VirtualString[];
  readonly calibration?: Partial<CalibrationTransform>;
  readonly onContextStatusChange?: ContextStatusListener;
  readonly rendererFactory?: WebGLRendererFactory;
}

export interface SceneMetrics {
  readonly fps: number;
  readonly drawCalls: number;
  readonly activeParticles: number;
  readonly stringCount: number;
  readonly contextStatus: RendererStatus;
}

interface FingertipIndicatorSlot {
  readonly dotMesh: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  readonly ringMesh: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  readonly dotMaterial: THREE.MeshBasicMaterial;
  readonly ringMaterial: THREE.MeshBasicMaterial;
}

function createBackdropGlowTexture(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const falloff = Math.max(0, 1 - dist);
      const alpha = Math.round(Math.pow(falloff, 2.2) * 255);
      const offset = (y * size + x) * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = alpha;
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.needsUpdate = true;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}

/**
 * Pure TypeScript Three.js WebGL2 visual engine controller for AIRHARP.
 *
 * Subscribes to `PluckEventBus` (shared with `AudioEngine` and `PerformanceRecorder`)
 * so string vibrations, glow halos, and particle bursts stay synchronized with sound.
 */
export class InstrumentScene {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(CAMERA_FOV_DEG, 16 / 9, 0.1, 20);
  private readonly backgroundColor = new THREE.Color();
  private readonly tempColor = new THREE.Color();
  private readonly tempSecondaryColor = new THREE.Color();

  private preset: VisualPresetDefinition;
  private qualityProfile: QualityModeProfile;
  private reducedMotion: boolean;
  private strings: readonly VirtualString[];
  private calibration: CalibrationTransform;

  private readonly stringRenderer: StringRenderer;
  private readonly particleSystem: ParticleSystem;

  // Atmospheric backdrop
  private readonly backdropGroup = new THREE.Group();
  private readonly backdropTexture: THREE.DataTexture;
  private readonly backdropGeometry: THREE.PlaneGeometry;
  private readonly backdropPrimaryMaterial: THREE.MeshBasicMaterial;
  private readonly backdropSecondaryMaterial: THREE.MeshBasicMaterial;
  private readonly backdropPrimaryMesh: THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshBasicMaterial
  >;
  private readonly backdropSecondaryMesh: THREE.Mesh<
    THREE.PlaneGeometry,
    THREE.MeshBasicMaterial
  >;

  // Instrument top/bottom bridge rails
  private readonly bridgeGeometry: THREE.BufferGeometry;
  private readonly bridgePositions = new Float32Array(4 * 3);
  private readonly bridgePositionAttr: THREE.BufferAttribute;
  private readonly bridgeMaterial: THREE.LineBasicMaterial;
  private readonly bridgeLines: THREE.LineSegments<
    THREE.BufferGeometry,
    THREE.LineBasicMaterial
  >;

  // Pre-allocated hand / fingertip indicators
  private readonly handGroup = new THREE.Group();
  private readonly fingertipDotGeometry: THREE.CircleGeometry;
  private readonly fingertipRingGeometry: THREE.RingGeometry;
  private readonly fingertipSlots: FingertipIndicatorSlot[] = [];
  private readonly lastFingertipPlaneY = new Map<string, number>();

  // Renderer & lifecycle state
  private canvas: HTMLCanvasElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private contextStatus: RendererStatus = 'pending';
  private contextStatusListener: ContextStatusListener | null;
  private busUnsubscribe: (() => void) | null = null;

  private viewportWidth = 1280;
  private viewportHeight = 720;
  private devicePixelRatio = 1;
  private paused = false;
  private disposed = false;

  private rafId: number | null = null;
  private lastFrameTimeMs = 0;
  private backdropClockSec = 0;
  private smoothedFps = 0;

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.stopLoop();
    this.setContextStatus('context-lost', 'WebGL2 context lost; awaiting restoration.');
  };

  private readonly handleContextRestored = (): void => {
    if (this.disposed || !this.renderer) {
      return;
    }
    this.syncRendererPresentation();
    this.setContextStatus('webgl2', 'WebGL2 context restored.');
    if (!this.paused) {
      this.startLoop();
    }
  };

  private readonly handleAnimationFrame = (nowMs: number): void => {
    if (this.disposed || this.paused || this.contextStatus !== 'webgl2') {
      this.rafId = null;
      return;
    }

    const dtSec =
      this.lastFrameTimeMs > 0
        ? Math.max(0, (nowMs - this.lastFrameTimeMs) / 1000)
        : 1 / 60;
    this.lastFrameTimeMs = nowMs;

    if (dtSec > 0.0005) {
      const instantFps = Math.min(240, 1 / dtSec);
      this.smoothedFps =
        this.smoothedFps > 0 ? this.smoothedFps * 0.85 + instantFps * 0.15 : instantFps;
    }

    this.step(dtSec);

    if (this.shouldContinueLoop()) {
      this.rafId = globalThis.requestAnimationFrame(this.handleAnimationFrame);
    }
  };

  private shouldContinueLoop(): boolean {
    return !this.paused && !this.disposed && this.contextStatus === 'webgl2';
  }

  constructor(options: InstrumentSceneOptions = {}) {
    this.preset = getVisualPreset(options.visualPreset ?? 'aurora');
    this.qualityProfile = getQualityProfile(options.qualityMode ?? 'balanced');
    this.reducedMotion = options.reducedMotion ?? false;
    this.strings = options.strings ?? buildStringLayout();
    this.calibration = options.calibration
      ? normalizeCalibrationTransform(options.calibration)
      : IDENTITY_CALIBRATION;
    this.contextStatusListener = options.onContextStatusChange ?? null;

    this.backgroundColor.set(this.preset.backgroundColor);
    this.scene.background = this.backgroundColor;

    // Atmospheric backdrop planes
    this.backdropGroup.name = 'airharp-backdrop';
    this.backdropTexture = createBackdropGlowTexture();
    this.backdropGeometry = new THREE.PlaneGeometry(3.2, 3.2);
    this.backdropPrimaryMaterial = new THREE.MeshBasicMaterial({
      map: this.backdropTexture,
      color: this.preset.backdrop.primaryGlowColor,
      transparent: true,
      opacity: this.preset.backdrop.primaryOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.backdropSecondaryMaterial = new THREE.MeshBasicMaterial({
      map: this.backdropTexture,
      color: this.preset.backdrop.secondaryGlowColor,
      transparent: true,
      opacity: this.preset.backdrop.secondaryOpacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.backdropPrimaryMesh = new THREE.Mesh(
      this.backdropGeometry,
      this.backdropPrimaryMaterial,
    );
    this.backdropPrimaryMesh.position.set(-0.38, 0.16, -1.8);
    this.backdropSecondaryMesh = new THREE.Mesh(
      this.backdropGeometry,
      this.backdropSecondaryMaterial,
    );
    this.backdropSecondaryMesh.position.set(0.42, -0.18, -2.2);
    this.backdropGroup.add(this.backdropPrimaryMesh, this.backdropSecondaryMesh);
    this.backdropGroup.visible = this.qualityProfile.backdropEnabled;
    this.scene.add(this.backdropGroup);

    // Subtle top/bottom instrument bridge guide lines
    this.bridgeGeometry = new THREE.BufferGeometry();
    this.bridgePositionAttr = new THREE.BufferAttribute(this.bridgePositions, 3);
    this.bridgeGeometry.setAttribute('position', this.bridgePositionAttr);
    this.bridgeMaterial = new THREE.LineBasicMaterial({
      color: this.preset.idleStringColor,
      transparent: true,
      opacity: 0.24,
    });
    this.bridgeLines = new THREE.LineSegments(this.bridgeGeometry, this.bridgeMaterial);
    this.bridgeLines.name = 'airharp-bridges';
    this.bridgeLines.frustumCulled = false;
    this.scene.add(this.bridgeLines);
    this.updateBridgeGeometry();

    // String renderer
    this.stringRenderer = new StringRenderer({
      preset: this.preset,
      segments: this.qualityProfile.stringSegments,
      glowHalosEnabled: this.qualityProfile.glowHalosEnabled,
      reducedMotion: this.reducedMotion,
    });
    this.stringRenderer.setStrings(this.strings);
    this.scene.add(this.stringRenderer.getGroup());

    // Particle pool
    this.particleSystem = new ParticleSystem(this.qualityProfile.particlePoolCapacity);
    this.scene.add(this.particleSystem.getPoints());

    // Pre-allocated hand/fingertip indicators
    this.handGroup.name = 'airharp-hand-indicators';
    this.fingertipDotGeometry = new THREE.CircleGeometry(0.014, 16);
    this.fingertipRingGeometry = new THREE.RingGeometry(0.025, 0.033, 24);
    for (let i = 0; i < MAX_FINGERTIP_INDICATORS; i += 1) {
      const dotMaterial = new THREE.MeshBasicMaterial({
        color: this.preset.handIndicatorColor,
        transparent: true,
        opacity: 0.72,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ringMaterial = new THREE.MeshBasicMaterial({
        color: this.preset.handIndicatorColor,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const dotMesh = new THREE.Mesh(this.fingertipDotGeometry, dotMaterial);
      const ringMesh = new THREE.Mesh(this.fingertipRingGeometry, ringMaterial);
      dotMesh.position.set(0, 0, 0.04);
      ringMesh.position.set(0, 0, 0.04);
      dotMesh.visible = false;
      ringMesh.visible = false;
      this.handGroup.add(ringMesh, dotMesh);
      this.fingertipSlots.push({
        dotMesh,
        ringMesh,
        dotMaterial,
        ringMaterial,
      });
    }
    this.scene.add(this.handGroup);

    this.updateCameraFraming(this.viewportWidth, this.viewportHeight);

    if (options.bus) {
      this.connectBus(options.bus);
    }
  }

  getScene(): THREE.Scene {
    return this.scene;
  }

  getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  getStringRenderer(): StringRenderer {
    return this.stringRenderer;
  }

  getParticleSystem(): ParticleSystem {
    return this.particleSystem;
  }

  getContextStatus(): RendererStatus {
    return this.contextStatus;
  }

  attach(canvas: HTMLCanvasElement, options: InstrumentSceneAttachOptions = {}): boolean {
    if (this.disposed) {
      return false;
    }

    this.detachRendererOnly();

    if (options.onContextStatusChange) {
      this.contextStatusListener = options.onContextStatusChange;
    }
    if (options.visualPreset) {
      this.setVisualPreset(options.visualPreset);
    }
    if (options.qualityMode) {
      this.setQualityMode(options.qualityMode);
    }
    if (options.reducedMotion !== undefined) {
      this.setReducedMotion(options.reducedMotion);
    }
    if (options.strings) {
      this.setStrings(options.strings);
    }
    if (options.calibration) {
      this.setCalibration(options.calibration);
    }

    const width = options.width ?? (canvas.clientWidth > 0 ? canvas.clientWidth : 1280);
    const height =
      options.height ?? (canvas.clientHeight > 0 ? canvas.clientHeight : 720);
    const dpr =
      options.devicePixelRatio ??
      (typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? window.devicePixelRatio
        : 1);

    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.devicePixelRatio = Math.max(1, dpr);

    let renderer: THREE.WebGLRenderer;
    try {
      const params: THREE.WebGLRendererParameters = {
        canvas,
        antialias: this.qualityProfile.antialias,
        powerPreference: 'high-performance',
        alpha: false,
      };
      renderer = options.rendererFactory
        ? options.rendererFactory(params)
        : new THREE.WebGLRenderer(params);
    } catch (error) {
      const detail =
        error instanceof Error && error.message
          ? error.message
          : 'WebGL2 context could not be created.';
      this.setContextStatus('unavailable', detail);
      return false;
    }

    if (!renderer.capabilities.isWebGL2) {
      renderer.dispose();
      this.setContextStatus(
        'unavailable',
        'WebGL2 is required but not supported by this browser or GPU.',
      );
      return false;
    }

    this.canvas = canvas;
    this.renderer = renderer;
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);

    this.syncRendererPresentation();
    this.setContextStatus('webgl2', 'WebGL2 instrument renderer active.');

    if (!this.paused) {
      this.startLoop();
    }

    return true;
  }

  connectBus(bus: PluckEventBus): () => void {
    if (this.busUnsubscribe) {
      this.busUnsubscribe();
      this.busUnsubscribe = null;
    }

    if (this.disposed) {
      return () => undefined;
    }

    const unsubscribe = bus.subscribe((event) => {
      this.triggerPluck(event);
    });
    this.busUnsubscribe = unsubscribe;

    return () => {
      unsubscribe();
      if (this.busUnsubscribe === unsubscribe) {
        this.busUnsubscribe = null;
      }
    };
  }

  triggerPluck(event: PluckEvent): void {
    if (this.disposed) {
      return;
    }

    const virtualString = findStringById(this.strings, event.stringId);
    if (!virtualString) {
      return;
    }

    const pluckColor = this.resolvePluckColor(virtualString);
    this.stringRenderer.triggerPluck(event.stringId, event.velocity, pluckColor);

    if (this.reducedMotion) {
      return;
    }

    const topPlane = canonicalToInstrumentPlane({
      x: virtualString.x,
      y: virtualString.yTop,
      z: 0,
    });
    const bottomPlane = canonicalToInstrumentPlane({
      x: virtualString.x,
      y: virtualString.yBottom,
      z: 0,
    });

    const recordedY =
      this.lastFingertipPlaneY.get(`${event.handedness}:${event.fingerId}`) ??
      this.lastFingertipPlaneY.get(event.fingerId);
    const midY = (topPlane.y + bottomPlane.y) * 0.5;
    const burstY =
      recordedY !== undefined
        ? Math.min(topPlane.y, Math.max(bottomPlane.y, recordedY))
        : midY;

    const particleCount = this.resolveBurstCount(event.velocity);
    if (particleCount > 0) {
      this.tempColor.set(this.preset.particleTintColor);
      if (this.preset.spectralSpread) {
        this.tempColor.lerp(this.tempSecondaryColor.set(pluckColor), 0.5);
      }
      this.particleSystem.spawnBurst(
        topPlane.x,
        burstY,
        0.02,
        event.velocity,
        this.tempColor.getHex(),
        particleCount,
      );
    }
  }

  updateTrackingFrame(frame: TrackingFrame): void {
    if (this.disposed) {
      return;
    }

    for (let i = 0; i < MAX_FINGERTIP_INDICATORS; i += 1) {
      const slot = this.fingertipSlots[i];
      if (slot) {
        slot.dotMesh.visible = false;
        slot.ringMesh.visible = false;
      }
    }

    if (frame.hands.length === 0) {
      return;
    }

    const needsMirrorX = frame.source === 'camera' && !frame.mirroredX;
    let slotCursor = 0;
    const maxHands = Math.min(2, frame.hands.length);

    for (let h = 0; h < maxHands; h += 1) {
      const hand = frame.hands[h];
      if (!hand) {
        continue;
      }

      const indicatorColor =
        hand.handedness === 'left' || h > 0
          ? this.preset.handSecondaryColor
          : this.preset.handIndicatorColor;
      const confidenceFactor = Number.isFinite(hand.confidence)
        ? Math.min(1, Math.max(0.25, hand.confidence))
        : 0.8;

      const tipCount = Math.min(5, hand.fingertips.length);
      for (let t = 0; t < tipCount; t += 1) {
        if (slotCursor >= MAX_FINGERTIP_INDICATORS) {
          break;
        }
        const tip = hand.fingertips[t];
        const slot = this.fingertipSlots[slotCursor];
        if (!tip || !slot) {
          continue;
        }

        const canonical = landmarkToCanonical(tip.landmark, {
          mirrorX: needsMirrorX,
          calibration: this.calibration,
        });
        const planePoint = canonicalToInstrumentPlane(canonical);

        slot.dotMesh.position.set(planePoint.x, planePoint.y, 0.04);
        slot.ringMesh.position.set(planePoint.x, planePoint.y, 0.04);
        slot.dotMaterial.color.set(indicatorColor);
        slot.ringMaterial.color.set(indicatorColor);
        slot.dotMaterial.opacity = 0.65 * confidenceFactor;
        slot.ringMaterial.opacity = 0.36 * confidenceFactor;
        slot.dotMesh.visible = true;
        slot.ringMesh.visible = true;

        this.lastFingertipPlaneY.set(`${hand.handedness}:${tip.fingerId}`, planePoint.y);
        this.lastFingertipPlaneY.set(tip.fingerId, planePoint.y);
        slotCursor += 1;
      }
    }
  }

  setStrings(strings: readonly VirtualString[]): void {
    if (this.disposed) {
      return;
    }
    this.strings = strings;
    this.stringRenderer.setStrings(strings);
    this.updateBridgeGeometry();
  }

  setVisualPreset(id: VisualPresetId): void {
    if (this.disposed) {
      return;
    }
    this.preset = getVisualPreset(id);
    this.backgroundColor.set(this.preset.backgroundColor);
    this.scene.background = this.backgroundColor;

    this.backdropPrimaryMaterial.color.set(this.preset.backdrop.primaryGlowColor);
    this.backdropPrimaryMaterial.opacity = this.preset.backdrop.primaryOpacity;
    this.backdropSecondaryMaterial.color.set(this.preset.backdrop.secondaryGlowColor);
    this.backdropSecondaryMaterial.opacity = this.preset.backdrop.secondaryOpacity;
    this.bridgeMaterial.color.set(this.preset.idleStringColor);

    this.stringRenderer.setPreset(this.preset);

    if (this.renderer && this.contextStatus === 'webgl2') {
      this.renderer.setClearColor(this.backgroundColor, 1);
    }
  }

  setQualityMode(mode: QualityMode): void {
    if (this.disposed) {
      return;
    }
    this.qualityProfile = getQualityProfile(mode);
    this.particleSystem.setCapacity(this.qualityProfile.particlePoolCapacity);
    this.stringRenderer.setSegments(this.qualityProfile.stringSegments);
    this.stringRenderer.setGlowHalosEnabled(this.qualityProfile.glowHalosEnabled);
    this.backdropGroup.visible = this.qualityProfile.backdropEnabled;

    if (this.renderer && this.contextStatus === 'webgl2') {
      const effectiveDpr = Math.min(this.devicePixelRatio, this.qualityProfile.dprCap);
      this.renderer.setPixelRatio(effectiveDpr);
    }
  }

  setReducedMotion(reducedMotion: boolean): void {
    if (this.disposed) {
      return;
    }
    this.reducedMotion = reducedMotion;
    this.stringRenderer.setReducedMotion(reducedMotion);
    if (reducedMotion) {
      this.particleSystem.clear();
    }
  }

  setPaused(paused: boolean): void {
    if (this.disposed) {
      return;
    }
    if (this.paused === paused) {
      return;
    }
    this.paused = paused;
    if (paused) {
      this.stopLoop();
      this.smoothedFps = 0;
    } else if (this.renderer && this.contextStatus === 'webgl2') {
      this.lastFrameTimeMs = 0;
      this.startLoop();
    }
  }

  setCalibration(calibration?: Partial<CalibrationTransform>): void {
    if (this.disposed) {
      return;
    }
    this.calibration = normalizeCalibrationTransform(calibration);
  }

  resize(width: number, height: number, devicePixelRatio?: number): void {
    if (this.disposed) {
      return;
    }
    if (
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      return;
    }

    this.viewportWidth = width;
    this.viewportHeight = height;
    if (
      devicePixelRatio !== undefined &&
      Number.isFinite(devicePixelRatio) &&
      devicePixelRatio > 0
    ) {
      this.devicePixelRatio = devicePixelRatio;
    }

    this.updateCameraFraming(width, height);

    if (this.renderer && this.contextStatus === 'webgl2') {
      const effectiveDpr = Math.min(this.devicePixelRatio, this.qualityProfile.dprCap);
      this.renderer.setPixelRatio(effectiveDpr);
      this.renderer.setSize(width, height, false);
    }
  }

  step(dtSec: number): void {
    if (this.disposed) {
      return;
    }

    const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, 0.1) : 0;
    if (safeDt > 0) {
      this.stringRenderer.update(safeDt);
      this.particleSystem.update(safeDt);

      if (this.qualityProfile.backdropEnabled && !this.reducedMotion) {
        this.backdropClockSec += safeDt * this.preset.backdrop.driftSpeed;
        this.backdropPrimaryMesh.position.x =
          -0.38 + Math.sin(this.backdropClockSec) * 0.08;
        this.backdropPrimaryMesh.position.y =
          0.16 + Math.cos(this.backdropClockSec * 0.7) * 0.05;
        this.backdropSecondaryMesh.position.x =
          0.42 + Math.cos(this.backdropClockSec * 0.8) * 0.08;
        this.backdropSecondaryMesh.position.y =
          -0.18 + Math.sin(this.backdropClockSec * 0.6) * 0.05;
      }
    }

    if (this.renderer && this.contextStatus === 'webgl2') {
      this.renderer.render(this.scene, this.camera);
    }
  }

  getMetrics(): SceneMetrics {
    const drawCalls =
      this.renderer && this.contextStatus === 'webgl2'
        ? this.renderer.info.render.calls
        : 0;

    return {
      fps: Math.round(this.smoothedFps),
      drawCalls,
      activeParticles: this.particleSystem.getActiveCount(),
      stringCount: this.strings.length,
      contextStatus: this.contextStatus,
    };
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopLoop();

    if (this.busUnsubscribe) {
      this.busUnsubscribe();
      this.busUnsubscribe = null;
    }

    this.detachRendererOnly();
    this.stringRenderer.dispose();
    this.particleSystem.dispose();

    this.backdropGeometry.dispose();
    this.backdropPrimaryMaterial.dispose();
    this.backdropSecondaryMaterial.dispose();
    this.backdropTexture.dispose();

    this.bridgeGeometry.dispose();
    this.bridgeMaterial.dispose();

    this.fingertipDotGeometry.dispose();
    this.fingertipRingGeometry.dispose();
    for (const slot of this.fingertipSlots) {
      slot.dotMaterial.dispose();
      slot.ringMaterial.dispose();
    }

    this.lastFingertipPlaneY.clear();
  }

  private resolvePluckColor(virtualString: VirtualString): string {
    if (!this.preset.spectralSpread) {
      return this.preset.activePluckColor;
    }
    const total = this.strings.length;
    const ratio = total > 1 ? virtualString.index / (total - 1) : 0.5;
    this.tempColor
      .set(this.preset.activePluckColor)
      .lerp(this.tempSecondaryColor.set(this.preset.secondaryAccentColor), ratio);
    return `#${this.tempColor.getHexString()}`;
  }

  private resolveBurstCount(velocity: number): number {
    const v = Number.isFinite(velocity) ? Math.min(1, Math.max(0, velocity)) : 0.5;
    switch (this.qualityProfile.mode) {
      case 'performance':
        return Math.round(3 + v * 2);
      case 'balanced':
        return Math.round(6 + v * 6);
      case 'quality':
        return Math.round(10 + v * 8);
    }
  }

  private updateCameraFraming(width: number, height: number): void {
    const safeWidth = Math.max(1, width);
    const safeHeight = Math.max(1, height);
    const aspect = safeWidth / safeHeight;
    const halfFovRad = THREE.MathUtils.degToRad(CAMERA_FOV_DEG * 0.5);
    const tanHalfY = Math.tan(halfFovRad);

    const zY = PLANE_MARGIN_HALF_EXTENT / tanHalfY;
    const zX = PLANE_MARGIN_HALF_EXTENT / (tanHalfY * aspect);

    this.camera.aspect = aspect;
    this.camera.position.set(0, 0, Math.max(zY, zX));
    this.camera.lookAt(0, 0, 0);
    this.camera.updateProjectionMatrix();
  }

  private updateBridgeGeometry(): void {
    const first = this.strings[0];
    const last = this.strings[this.strings.length - 1];

    let minX = BRIDGE_DEFAULT_X_MIN;
    let maxX = BRIDGE_DEFAULT_X_MAX;
    let yTop = BRIDGE_DEFAULT_Y_TOP;
    let yBottom = BRIDGE_DEFAULT_Y_BOTTOM;

    if (first && last) {
      const leftTop = canonicalToInstrumentPlane({ x: first.x, y: first.yTop, z: 0 });
      const rightBottom = canonicalToInstrumentPlane({
        x: last.x,
        y: last.yBottom,
        z: 0,
      });
      minX = Math.min(leftTop.x, rightBottom.x) - 0.04;
      maxX = Math.max(leftTop.x, rightBottom.x) + 0.04;
      yTop = leftTop.y;
      yBottom = rightBottom.y;
    }

    // Top bridge rail
    this.bridgePositions[0] = minX;
    this.bridgePositions[1] = yTop;
    this.bridgePositions[2] = -0.01;
    this.bridgePositions[3] = maxX;
    this.bridgePositions[4] = yTop;
    this.bridgePositions[5] = -0.01;

    // Bottom bridge rail
    this.bridgePositions[6] = minX;
    this.bridgePositions[7] = yBottom;
    this.bridgePositions[8] = -0.01;
    this.bridgePositions[9] = maxX;
    this.bridgePositions[10] = yBottom;
    this.bridgePositions[11] = -0.01;

    this.bridgePositionAttr.needsUpdate = true;
  }

  private syncRendererPresentation(): void {
    if (!this.renderer) {
      return;
    }
    const effectiveDpr = Math.min(this.devicePixelRatio, this.qualityProfile.dprCap);
    this.renderer.setPixelRatio(effectiveDpr);
    this.renderer.setSize(this.viewportWidth, this.viewportHeight, false);
    this.renderer.setClearColor(this.backgroundColor, 1);
    this.updateCameraFraming(this.viewportWidth, this.viewportHeight);
  }

  private startLoop(): void {
    if (this.rafId !== null || this.disposed || this.paused) {
      return;
    }
    if (typeof globalThis.requestAnimationFrame !== 'function') {
      return;
    }
    this.lastFrameTimeMs = 0;
    this.rafId = globalThis.requestAnimationFrame(this.handleAnimationFrame);
  }

  private stopLoop(): void {
    if (this.rafId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private detachRendererOnly(): void {
    this.stopLoop();
    if (this.canvas) {
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
      this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
      this.canvas = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
  }

  private setContextStatus(status: RendererStatus, detail: string): void {
    this.contextStatus = status;
    if (this.contextStatusListener) {
      this.contextStatusListener(status, detail);
    }
  }
}
