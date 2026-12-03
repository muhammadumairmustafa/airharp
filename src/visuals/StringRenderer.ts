import * as THREE from 'three';
import type { VirtualString } from '@/instrument/StringLayout';
import { canonicalToInstrumentPlane } from '@/vision/coordinateMapping';
import type { VisualPresetDefinition } from '@/visuals/VisualPresets';

const DEFAULT_DAMPING = 3.8;
const REST_DECAY_THRESHOLD = 0.002;
const MAX_ACTIVE_AMPLITUDE = 0.055;
const MIN_ACTIVE_AMPLITUDE = 0.012;
const REDUCED_MOTION_AMPLITUDE = 0.0035;
const GLOW_HALF_WIDTH = 0.013;

export interface StringRendererOptions {
  readonly preset: VisualPresetDefinition;
  readonly segments: number;
  readonly glowHalosEnabled: boolean;
  readonly reducedMotion?: boolean;
}

export interface StringVisualSnapshot {
  readonly stringId: string;
  readonly worldX: number;
  readonly worldYTop: number;
  readonly worldYBottom: number;
  readonly active: boolean;
  readonly elapsedSec: number;
  readonly amplitude: number;
  readonly glowVisible: boolean;
  readonly maxDisplacement: number;
}

interface StringEntry {
  readonly descriptor: VirtualString;
  readonly worldX: number;
  readonly worldYTop: number;
  readonly worldYBottom: number;
  readonly omega: number;
  readonly idleColor: THREE.Color;
  readonly defaultPluckColor: THREE.Color;
  readonly activePluckColor: THREE.Color;
  readonly linePositions: Float32Array;
  readonly lineGeometry: THREE.BufferGeometry;
  readonly linePositionAttr: THREE.BufferAttribute;
  readonly lineMaterial: THREE.LineBasicMaterial;
  readonly line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  readonly glowPositions: Float32Array;
  readonly glowGeometry: THREE.BufferGeometry;
  readonly glowPositionAttr: THREE.BufferAttribute;
  readonly glowMaterial: THREE.MeshBasicMaterial;
  readonly glowMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  active: boolean;
  elapsedSec: number;
  amplitude: number;
  energy: number;
  maxDisplacement: number;
}

function sanitizeSegments(segments: number): number {
  if (!Number.isFinite(segments) || segments < 4) {
    return 16;
  }
  return Math.min(64, Math.max(4, Math.round(segments)));
}

/**
 * Computes damped standing-wave displacement at normalized coordinate `t` in `[0, 1]`:
 * `sin(pi * t) * amplitude * exp(-damping * elapsedSec) * cos(omega * elapsedSec)`.
 */
export function evaluateStandingWaveDisplacement(
  t: number,
  amplitude: number,
  damping: number,
  omega: number,
  elapsedSec: number,
): number {
  if (amplitude <= 0) {
    return 0;
  }
  return (
    Math.sin(Math.PI * t) *
    amplitude *
    Math.exp(-damping * elapsedSec) *
    Math.cos(omega * elapsedSec)
  );
}

/**
 * Renders `VirtualString[]` onto the 3D instrument plane (`[-1, 1]^2`),
 * driving damped standing-wave curves and restrained glow pulses on pluck.
 */
export class StringRenderer {
  private readonly group = new THREE.Group();
  private readonly entries = new Map<string, StringEntry>();
  private orderedEntries: StringEntry[] = [];
  private strings: readonly VirtualString[] = [];

  private preset: VisualPresetDefinition;
  private segments: number;
  private glowHalosEnabled: boolean;
  private reducedMotion: boolean;
  private disposed = false;

  private readonly tempIdleColor = new THREE.Color();
  private readonly tempPluckColor = new THREE.Color();
  private readonly tempSecondaryColor = new THREE.Color();

  constructor(options: StringRendererOptions) {
    this.group.name = 'airharp-strings';
    this.preset = options.preset;
    this.segments = sanitizeSegments(options.segments);
    this.glowHalosEnabled = options.glowHalosEnabled;
    this.reducedMotion = options.reducedMotion ?? false;
  }

  getGroup(): THREE.Group {
    return this.group;
  }

  getStringIds(): readonly string[] {
    return this.orderedEntries.map((entry) => entry.descriptor.stringId);
  }

  getStringSnapshot(stringId: string): StringVisualSnapshot | undefined {
    const entry = this.entries.get(stringId);
    if (!entry) {
      return undefined;
    }
    return {
      stringId: entry.descriptor.stringId,
      worldX: entry.worldX,
      worldYTop: entry.worldYTop,
      worldYBottom: entry.worldYBottom,
      active: entry.active,
      elapsedSec: entry.elapsedSec,
      amplitude: entry.amplitude,
      glowVisible: entry.glowMesh.visible,
      maxDisplacement: entry.maxDisplacement,
    };
  }

  getStringPositions(stringId: string): Float32Array | undefined {
    return this.entries.get(stringId)?.linePositions;
  }

  setStrings(strings: readonly VirtualString[]): void {
    if (this.disposed) {
      return;
    }
    this.strings = strings;
    this.rebuildEntries();
  }

  setPreset(preset: VisualPresetDefinition): void {
    if (this.disposed) {
      return;
    }
    this.preset = preset;
    this.applyPresetColors();
  }

  setSegments(segments: number): void {
    if (this.disposed) {
      return;
    }
    const sanitized = sanitizeSegments(segments);
    if (sanitized === this.segments) {
      return;
    }
    this.segments = sanitized;
    this.rebuildEntries();
  }

  setGlowHalosEnabled(enabled: boolean): void {
    if (this.disposed) {
      return;
    }
    this.glowHalosEnabled = enabled;
    for (const entry of this.orderedEntries) {
      if (!enabled || this.reducedMotion || !entry.active) {
        entry.glowMesh.visible = false;
      }
    }
  }

  setReducedMotion(reducedMotion: boolean): void {
    if (this.disposed) {
      return;
    }
    this.reducedMotion = reducedMotion;
    for (const entry of this.orderedEntries) {
      if (reducedMotion) {
        entry.glowMesh.visible = false;
        if (entry.active && entry.amplitude > REDUCED_MOTION_AMPLITUDE) {
          entry.amplitude = REDUCED_MOTION_AMPLITUDE;
          this.applyEntryGeometryAtElapsed(entry, entry.elapsedSec);
        }
      }
    }
  }

  triggerPluck(stringId: string, velocity: number, colorHex?: string | number): boolean {
    if (this.disposed) {
      return false;
    }

    const entry = this.entries.get(stringId);
    if (!entry) {
      return false;
    }

    const clampedVelocity = Number.isFinite(velocity)
      ? Math.min(1, Math.max(0.05, velocity))
      : 0.5;

    entry.active = true;
    entry.elapsedSec = 0;
    entry.energy = 0.35 + 0.65 * clampedVelocity;
    entry.amplitude = this.reducedMotion
      ? REDUCED_MOTION_AMPLITUDE * clampedVelocity
      : MIN_ACTIVE_AMPLITUDE +
        (MAX_ACTIVE_AMPLITUDE - MIN_ACTIVE_AMPLITUDE) * clampedVelocity;

    if (colorHex !== undefined) {
      entry.activePluckColor.set(colorHex);
    } else {
      entry.activePluckColor.copy(entry.defaultPluckColor);
    }

    this.applyEntryVisualState(entry, 1);
    return true;
  }

  update(dtSec: number): void {
    if (this.disposed) {
      return;
    }
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }

    const dt = Math.min(dtSec, 0.1);

    for (let i = 0; i < this.orderedEntries.length; i += 1) {
      const entry = this.orderedEntries[i];
      if (!entry || !entry.active) {
        continue;
      }

      entry.elapsedSec += dt;
      const decay = Math.exp(-DEFAULT_DAMPING * entry.elapsedSec);

      if (decay < REST_DECAY_THRESHOLD) {
        this.resetEntryToRest(entry);
        continue;
      }

      this.applyEntryVisualState(entry, decay);
    }
  }

  private applyEntryVisualState(entry: StringEntry, decay: number): void {
    this.applyEntryGeometryAtElapsed(entry, entry.elapsedSec);

    // Interpolate core string color smoothly back to idle color.
    entry.lineMaterial.color
      .copy(entry.idleColor)
      .lerp(entry.activePluckColor, Math.min(1, decay * 1.1));

    const canShowGlow = this.glowHalosEnabled && !this.reducedMotion;
    if (canShowGlow) {
      const glowOpacity = this.preset.glowOpacity * entry.energy * decay;
      if (glowOpacity > 0.004) {
        entry.glowMesh.visible = true;
        entry.glowMaterial.color.copy(entry.activePluckColor);
        entry.glowMaterial.opacity = glowOpacity;
      } else {
        entry.glowMesh.visible = false;
      }
    } else {
      entry.glowMesh.visible = false;
    }
  }

  private applyEntryGeometryAtElapsed(entry: StringEntry, elapsedSec: number): void {
    const pointCount = this.segments + 1;
    const envelope =
      Math.exp(-DEFAULT_DAMPING * elapsedSec) * Math.cos(entry.omega * elapsedSec);
    let maxDisp = 0;

    for (let i = 0; i < pointCount; i += 1) {
      const t = i / this.segments;
      const disp = Math.sin(Math.PI * t) * entry.amplitude * envelope;
      const absDisp = Math.abs(disp);
      if (absDisp > maxDisp) {
        maxDisp = absDisp;
      }

      const x = entry.worldX + disp;
      const l3 = i * 3;
      entry.linePositions[l3] = x;

      const g6 = i * 6;
      entry.glowPositions[g6] = x - GLOW_HALF_WIDTH;
      entry.glowPositions[g6 + 3] = x + GLOW_HALF_WIDTH;
    }

    entry.maxDisplacement = maxDisp;
    entry.linePositionAttr.needsUpdate = true;
    entry.glowPositionAttr.needsUpdate = true;
  }

  private resetEntryToRest(entry: StringEntry): void {
    entry.active = false;
    entry.elapsedSec = 0;
    entry.amplitude = 0;
    entry.energy = 0;
    entry.maxDisplacement = 0;
    entry.lineMaterial.color.copy(entry.idleColor);
    entry.glowMesh.visible = false;
    entry.glowMaterial.opacity = 0;

    const pointCount = this.segments + 1;
    for (let i = 0; i < pointCount; i += 1) {
      const l3 = i * 3;
      entry.linePositions[l3] = entry.worldX;

      const g6 = i * 6;
      entry.glowPositions[g6] = entry.worldX - GLOW_HALF_WIDTH;
      entry.glowPositions[g6 + 3] = entry.worldX + GLOW_HALF_WIDTH;
    }

    entry.linePositionAttr.needsUpdate = true;
    entry.glowPositionAttr.needsUpdate = true;
  }

  private applyPresetColors(): void {
    this.tempIdleColor.set(this.preset.idleStringColor);
    this.tempPluckColor.set(this.preset.activePluckColor);
    this.tempSecondaryColor.set(this.preset.secondaryAccentColor);

    const total = this.orderedEntries.length;
    for (let i = 0; i < total; i += 1) {
      const entry = this.orderedEntries[i];
      if (!entry) {
        continue;
      }

      const ratio = total > 1 ? i / (total - 1) : 0.5;
      entry.idleColor.copy(this.tempIdleColor);
      entry.defaultPluckColor.copy(this.tempPluckColor);

      if (this.preset.spectralSpread) {
        entry.idleColor.lerp(this.tempSecondaryColor, ratio * 0.35);
        entry.defaultPluckColor.lerp(this.tempSecondaryColor, ratio);
      }

      if (!entry.active) {
        entry.lineMaterial.color.copy(entry.idleColor);
      }
    }
  }

  private clearEntries(): void {
    for (const entry of this.orderedEntries) {
      this.group.remove(entry.line);
      this.group.remove(entry.glowMesh);
      entry.lineGeometry.dispose();
      entry.lineMaterial.dispose();
      entry.glowGeometry.dispose();
      entry.glowMaterial.dispose();
    }
    this.entries.clear();
    this.orderedEntries = [];
  }

  private rebuildEntries(): void {
    this.clearEntries();

    const pointCount = this.segments + 1;
    const total = this.strings.length;
    this.tempIdleColor.set(this.preset.idleStringColor);
    this.tempPluckColor.set(this.preset.activePluckColor);
    this.tempSecondaryColor.set(this.preset.secondaryAccentColor);

    const glowIndices = new Uint16Array(this.segments * 6);
    for (let s = 0; s < this.segments; s += 1) {
      const v = s * 2;
      const offset = s * 6;
      glowIndices[offset] = v;
      glowIndices[offset + 1] = v + 1;
      glowIndices[offset + 2] = v + 2;
      glowIndices[offset + 3] = v + 1;
      glowIndices[offset + 4] = v + 3;
      glowIndices[offset + 5] = v + 2;
    }
    const sharedGlowIndexAttr = new THREE.BufferAttribute(glowIndices, 1);

    for (let index = 0; index < total; index += 1) {
      const descriptor = this.strings[index];
      if (!descriptor) {
        continue;
      }

      const topPlane = canonicalToInstrumentPlane({
        x: descriptor.x,
        y: descriptor.yTop,
        z: 0,
      });
      const bottomPlane = canonicalToInstrumentPlane({
        x: descriptor.x,
        y: descriptor.yBottom,
        z: 0,
      });

      const worldX = topPlane.x;
      const worldYTop = topPlane.y;
      const worldYBottom = bottomPlane.y;
      const spanY = worldYTop - worldYBottom;

      const linePositions = new Float32Array(pointCount * 3);
      const glowPositions = new Float32Array(pointCount * 2 * 3);
      const glowColors = new Float32Array(pointCount * 2 * 3);

      for (let i = 0; i < pointCount; i += 1) {
        const t = i / this.segments;
        const y = worldYBottom + t * spanY;
        const taper = Math.sin(Math.PI * t);

        const l3 = i * 3;
        linePositions[l3] = worldX;
        linePositions[l3 + 1] = y;
        linePositions[l3 + 2] = 0;

        const g6 = i * 6;
        glowPositions[g6] = worldX - GLOW_HALF_WIDTH;
        glowPositions[g6 + 1] = y;
        glowPositions[g6 + 2] = -0.004;
        glowPositions[g6 + 3] = worldX + GLOW_HALF_WIDTH;
        glowPositions[g6 + 4] = y;
        glowPositions[g6 + 5] = -0.004;

        glowColors[g6] = taper;
        glowColors[g6 + 1] = taper;
        glowColors[g6 + 2] = taper;
        glowColors[g6 + 3] = taper;
        glowColors[g6 + 4] = taper;
        glowColors[g6 + 5] = taper;
      }

      const lineGeometry = new THREE.BufferGeometry();
      const linePositionAttr = new THREE.BufferAttribute(linePositions, 3);
      linePositionAttr.setUsage(THREE.DynamicDrawUsage);
      lineGeometry.setAttribute('position', linePositionAttr);

      const ratio = total > 1 ? index / (total - 1) : 0.5;
      const idleColor = new THREE.Color().copy(this.tempIdleColor);
      const defaultPluckColor = new THREE.Color().copy(this.tempPluckColor);
      if (this.preset.spectralSpread) {
        idleColor.lerp(this.tempSecondaryColor, ratio * 0.35);
        defaultPluckColor.lerp(this.tempSecondaryColor, ratio);
      }

      const lineMaterial = new THREE.LineBasicMaterial({
        color: idleColor,
        transparent: true,
        opacity: 0.92,
      });
      const line = new THREE.Line(lineGeometry, lineMaterial);
      line.name = descriptor.stringId;
      line.frustumCulled = false;

      const glowGeometry = new THREE.BufferGeometry();
      const glowPositionAttr = new THREE.BufferAttribute(glowPositions, 3);
      glowPositionAttr.setUsage(THREE.DynamicDrawUsage);
      glowGeometry.setAttribute('position', glowPositionAttr);
      glowGeometry.setAttribute('color', new THREE.BufferAttribute(glowColors, 3));
      glowGeometry.setIndex(sharedGlowIndexAttr);

      const glowMaterial = new THREE.MeshBasicMaterial({
        color: defaultPluckColor,
        vertexColors: true,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const glowMesh = new THREE.Mesh(glowGeometry, glowMaterial);
      glowMesh.name = `${descriptor.stringId}-glow`;
      glowMesh.visible = false;
      glowMesh.frustumCulled = false;

      this.group.add(glowMesh);
      this.group.add(line);

      const omega = 2 * Math.PI * (7.5 + (index / Math.max(1, total - 1)) * 3.5);
      const entry: StringEntry = {
        descriptor,
        worldX,
        worldYTop,
        worldYBottom,
        omega,
        idleColor,
        defaultPluckColor,
        activePluckColor: new THREE.Color().copy(defaultPluckColor),
        linePositions,
        lineGeometry,
        linePositionAttr,
        lineMaterial,
        line,
        glowPositions,
        glowGeometry,
        glowPositionAttr,
        glowMaterial,
        glowMesh,
        active: false,
        elapsedSec: 0,
        amplitude: 0,
        energy: 0,
        maxDisplacement: 0,
      };

      this.entries.set(descriptor.stringId, entry);
      this.orderedEntries.push(entry);
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.clearEntries();
  }
}
