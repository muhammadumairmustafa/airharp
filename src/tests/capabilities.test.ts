import { describe, expect, it } from 'vitest';
import { buildInitialSystemStatus } from '@/app/state/capabilities';
import type { RuntimeEnvironment } from '@/app/state/statusModel';

describe('System capability status builder', () => {
  it('marks subsystems appropriately in a capable secure desktop context', () => {
    const env: RuntimeEnvironment = {
      isSecureContext: true,
      hasMediaDevices: true,
      hasWebGL2: true,
      hasWebAudio: true,
      hasIndexedDB: true,
      prefersReducedMotion: false,
    };

    const status = buildInitialSystemStatus(env);

    expect(status.camera.status).toBe('idle');
    expect(status.tracking.status).toBe('inactive');
    expect(status.audio.status).toBe('locked');
    expect(status.renderer.status).toBe('webgl2');
    expect(status.storage.status).toBe('ready');
  });

  it('flags insecure context and missing WebGL2/WebAudio honestly', () => {
    const env: RuntimeEnvironment = {
      isSecureContext: false,
      hasMediaDevices: true,
      hasWebGL2: false,
      hasWebAudio: false,
      hasIndexedDB: false,
      prefersReducedMotion: true,
    };

    const status = buildInitialSystemStatus(env);

    expect(status.camera.status).toBe('unavailable');
    expect(status.camera.detail).toMatch(/https or localhost/i);
    expect(status.renderer.status).toBe('unavailable');
    expect(status.audio.status).toBe('unsupported');
    expect(status.storage.status).toBe('unavailable');
    expect(status.environment.prefersReducedMotion).toBe(true);
  });
});
