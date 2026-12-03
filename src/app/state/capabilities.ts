import type { RuntimeEnvironment, SystemStatus } from '@/app/state/statusModel';

function checkWebGL2Support(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');
    return context !== null;
  } catch {
    return false;
  }
}

function checkPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Inspects browser APIs without requesting camera permissions or starting
 * an AudioContext. Safe to run on startup and from diagnostics refresh.
 */
export function detectRuntimeEnvironment(): RuntimeEnvironment {
  const isSecureContext = typeof window !== 'undefined' ? window.isSecureContext : false;

  const hasMediaDevices =
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices !== 'undefined' &&
    typeof navigator.mediaDevices.getUserMedia === 'function';

  const hasWebAudio =
    typeof window !== 'undefined' &&
    (typeof window.AudioContext === 'function' ||
      typeof (window as Window & { webkitAudioContext?: unknown }).webkitAudioContext ===
        'function');

  const hasIndexedDB = typeof window !== 'undefined' && 'indexedDB' in window;

  return {
    isSecureContext,
    hasMediaDevices,
    hasWebGL2: checkWebGL2Support(),
    hasWebAudio,
    hasIndexedDB,
    prefersReducedMotion: checkPrefersReducedMotion(),
  };
}

export function buildInitialSystemStatus(
  env: RuntimeEnvironment = detectRuntimeEnvironment(),
): SystemStatus {
  const cameraDetail = !env.isSecureContext
    ? 'Camera access requires HTTPS or localhost.'
    : env.hasMediaDevices
      ? 'Opt-in camera API available; permission not requested yet.'
      : 'Camera capture API unavailable in this browser.';

  return {
    camera: {
      status: env.isSecureContext && env.hasMediaDevices ? 'idle' : 'unavailable',
      detail: cameraDetail,
    },
    tracking: {
      status: 'inactive',
      detail: 'Hand Landmarker standby; select Camera or Demo mode in the instrument.',
    },
    audio: {
      status: env.hasWebAudio ? 'locked' : 'unsupported',
      detail: env.hasWebAudio
        ? 'Web Audio synthesizer locked until user gesture.'
        : 'Web Audio API is unavailable in this browser.',
    },
    renderer: {
      status: env.hasWebGL2 ? 'webgl2' : 'unavailable',
      detail: env.hasWebGL2
        ? 'WebGL2 baseline context supported for 3D instrument stage.'
        : 'WebGL2 is unavailable on this device or browser.',
    },
    storage: {
      status: env.hasIndexedDB ? 'ready' : 'unavailable',
      detail: env.hasIndexedDB
        ? 'IndexedDB available for local preferences and recordings.'
        : 'IndexedDB unavailable; recordings stay in session memory only.',
    },
    environment: env,
    checkedAtIso: new Date().toISOString(),
  };
}
