import * as THREE from 'three';

const INACTIVE_Z = -9999;

function createSoftParticleTexture(): THREE.DataTexture {
  const size = 32;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const falloff = Math.max(0, 1 - dist);
      const alpha = Math.round(Math.pow(falloff, 2) * 255);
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
 * Fixed-capacity pre-allocated GPU particle pool backed by `THREE.Points`.
 *
 * Uses ring-buffer slot reuse and pre-allocated `Float32Array` buffers so
 * spawning and per-frame updates perform zero heap allocations.
 */
export class ParticleSystem {
  private capacity: number;
  private positions: Float32Array;
  private velocities: Float32Array;
  private colors: Float32Array;
  private baseColors: Float32Array;
  private ages: Float32Array;
  private lifetimes: Float32Array;

  private geometry: THREE.BufferGeometry;
  private positionAttribute: THREE.BufferAttribute;
  private colorAttribute: THREE.BufferAttribute;
  private readonly material: THREE.PointsMaterial;
  private readonly texture: THREE.DataTexture;
  private readonly points: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly tempColor = new THREE.Color();

  private writeCursor = 0;
  private activeCount = 0;
  private prngState = 0x13579bdf;
  private disposed = false;

  constructor(capacity: number) {
    this.capacity = ParticleSystem.sanitizeCapacity(capacity);
    this.positions = new Float32Array(this.capacity * 3);
    this.velocities = new Float32Array(this.capacity * 3);
    this.colors = new Float32Array(this.capacity * 3);
    this.baseColors = new Float32Array(this.capacity * 3);
    this.ages = new Float32Array(this.capacity);
    this.lifetimes = new Float32Array(this.capacity);

    this.resetBuffers();

    this.geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.colorAttribute = new THREE.BufferAttribute(this.colors, 3);
    this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttribute);
    this.geometry.setAttribute('color', this.colorAttribute);

    this.texture = createSoftParticleTexture();
    this.material = new THREE.PointsMaterial({
      size: 0.042,
      map: this.texture,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = 'airharp-particles';
    this.points.frustumCulled = false;
  }

  private static sanitizeCapacity(capacity: number): number {
    if (!Number.isFinite(capacity) || capacity <= 0) {
      return 1;
    }
    return Math.max(1, Math.round(capacity));
  }

  private nextRandom(): number {
    // Fast allocation-free xorshift32 PRNG in [0, 1).
    let x = this.prngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.prngState = x >>> 0;
    return this.prngState / 4294967296;
  }

  private resetBuffers(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      const i3 = i * 3;
      this.positions[i3] = 0;
      this.positions[i3 + 1] = 0;
      this.positions[i3 + 2] = INACTIVE_Z;
      this.velocities[i3] = 0;
      this.velocities[i3 + 1] = 0;
      this.velocities[i3 + 2] = 0;
      this.colors[i3] = 0;
      this.colors[i3 + 1] = 0;
      this.colors[i3 + 2] = 0;
      this.baseColors[i3] = 0;
      this.baseColors[i3 + 1] = 0;
      this.baseColors[i3 + 2] = 0;
      this.ages[i] = 0;
      this.lifetimes[i] = 0;
    }
    this.writeCursor = 0;
    this.activeCount = 0;
  }

  getPoints(): THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> {
    return this.points;
  }

  getCapacity(): number {
    return this.capacity;
  }

  getActiveCount(): number {
    return this.activeCount;
  }

  getPositionBuffer(): Float32Array {
    return this.positions;
  }

  getColorBuffer(): Float32Array {
    return this.colors;
  }

  getWriteCursor(): number {
    return this.writeCursor;
  }

  setCapacity(nextCapacity: number): void {
    if (this.disposed) {
      return;
    }

    const sanitized = ParticleSystem.sanitizeCapacity(nextCapacity);
    if (sanitized === this.capacity) {
      return;
    }

    this.capacity = sanitized;
    this.positions = new Float32Array(this.capacity * 3);
    this.velocities = new Float32Array(this.capacity * 3);
    this.colors = new Float32Array(this.capacity * 3);
    this.baseColors = new Float32Array(this.capacity * 3);
    this.ages = new Float32Array(this.capacity);
    this.lifetimes = new Float32Array(this.capacity);
    this.resetBuffers();

    const oldGeometry = this.geometry;
    this.geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.colorAttribute = new THREE.BufferAttribute(this.colors, 3);
    this.colorAttribute.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.positionAttribute);
    this.geometry.setAttribute('color', this.colorAttribute);
    this.points.geometry = this.geometry;
    oldGeometry.dispose();
  }

  clear(): void {
    if (this.disposed) {
      return;
    }
    this.resetBuffers();
    this.positionAttribute.needsUpdate = true;
    this.colorAttribute.needsUpdate = true;
  }

  spawnBurst(
    x: number,
    y: number,
    z: number,
    velocity: number,
    colorHex: string | number,
    count: number,
  ): void {
    if (this.disposed || this.capacity <= 0) {
      return;
    }

    const requested = Number.isFinite(count) ? Math.floor(count) : 0;
    const spawnCount = Math.min(this.capacity, Math.max(0, requested));
    if (spawnCount === 0) {
      return;
    }

    const clampedVelocity = Number.isFinite(velocity)
      ? Math.min(1, Math.max(0.05, velocity))
      : 0.5;
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 0;
    const safeZ = Number.isFinite(z) ? z : 0;

    this.tempColor.set(colorHex);
    const baseR = this.tempColor.r;
    const baseG = this.tempColor.g;
    const baseB = this.tempColor.b;

    const speedScale = 0.18 + 0.55 * clampedVelocity;

    for (let i = 0; i < spawnCount; i += 1) {
      const idx = this.writeCursor;
      this.writeCursor = (this.writeCursor + 1) % this.capacity;

      const wasInactive = (this.lifetimes[idx] ?? 0) <= 0;
      if (wasInactive) {
        this.activeCount += 1;
      }

      const angle = this.nextRandom() * Math.PI * 2;
      const radialSpeed = (0.35 + 0.65 * this.nextRandom()) * speedScale;
      const zSpeed = (this.nextRandom() - 0.5) * 0.24 * speedScale;
      const life = 0.36 + 0.42 * clampedVelocity * (0.6 + 0.4 * this.nextRandom());

      const i3 = idx * 3;
      this.positions[i3] = safeX + (this.nextRandom() - 0.5) * 0.015;
      this.positions[i3 + 1] = safeY + (this.nextRandom() - 0.5) * 0.04;
      this.positions[i3 + 2] = safeZ;

      this.velocities[i3] = Math.cos(angle) * radialSpeed;
      this.velocities[i3 + 1] = Math.sin(angle) * radialSpeed * 0.72 + 0.05;
      this.velocities[i3 + 2] = zSpeed;

      this.baseColors[i3] = baseR;
      this.baseColors[i3 + 1] = baseG;
      this.baseColors[i3 + 2] = baseB;

      this.colors[i3] = baseR;
      this.colors[i3 + 1] = baseG;
      this.colors[i3 + 2] = baseB;

      this.ages[idx] = 0;
      this.lifetimes[idx] = life;
    }

    this.positionAttribute.needsUpdate = true;
    this.colorAttribute.needsUpdate = true;
  }

  update(dtSec: number): void {
    if (this.disposed || this.activeCount === 0) {
      return;
    }
    if (!Number.isFinite(dtSec) || dtSec <= 0) {
      return;
    }

    const dt = Math.min(dtSec, 0.1);
    const drag = Math.max(0, 1 - 2.3 * dt);
    let dirty = false;

    for (let i = 0; i < this.capacity; i += 1) {
      const life = this.lifetimes[i] ?? 0;
      if (life <= 0) {
        continue;
      }

      dirty = true;
      const nextAge = (this.ages[i] ?? 0) + dt;
      const i3 = i * 3;

      if (nextAge >= life) {
        this.lifetimes[i] = 0;
        this.ages[i] = 0;
        this.positions[i3 + 2] = INACTIVE_Z;
        this.colors[i3] = 0;
        this.colors[i3 + 1] = 0;
        this.colors[i3 + 2] = 0;
        this.activeCount = Math.max(0, this.activeCount - 1);
        continue;
      }

      this.ages[i] = nextAge;

      const vx = (this.velocities[i3] ?? 0) * drag;
      const vy = (this.velocities[i3 + 1] ?? 0) * drag + 0.06 * dt;
      const vz = (this.velocities[i3 + 2] ?? 0) * drag;

      this.velocities[i3] = vx;
      this.velocities[i3 + 1] = vy;
      this.velocities[i3 + 2] = vz;

      this.positions[i3] = (this.positions[i3] ?? 0) + vx * dt;
      this.positions[i3 + 1] = (this.positions[i3 + 1] ?? 0) + vy * dt;
      this.positions[i3 + 2] = (this.positions[i3 + 2] ?? 0) + vz * dt;

      const remaining = 1 - nextAge / life;
      const fade = remaining * remaining;
      this.colors[i3] = (this.baseColors[i3] ?? 0) * fade;
      this.colors[i3 + 1] = (this.baseColors[i3 + 1] ?? 0) * fade;
      this.colors[i3 + 2] = (this.baseColors[i3 + 2] ?? 0) * fade;
    }

    if (dirty) {
      this.positionAttribute.needsUpdate = true;
      this.colorAttribute.needsUpdate = true;
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
