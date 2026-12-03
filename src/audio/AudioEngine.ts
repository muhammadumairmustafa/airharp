import type { AudioStatus, SubsystemState } from '@/app/state/statusModel';
import { getSoundPreset, type SoundPresetDefinition } from '@/audio/PresetRegistry';
import {
  DEFAULT_INSTRUMENT_SETTINGS,
  type SoundPresetId,
} from '@/instrument/InstrumentConfig';
import { clampUnit, type PluckEvent, type PluckEventBus } from '@/instrument/PluckEvent';

export const DEFAULT_MAX_VOICES = 20;
export const MAX_DELAY_FEEDBACK = 0.45;
const DEFAULT_DELAY_TIME_SEC = 0.32;
const DEFAULT_DELAY_FEEDBACK = 0.36;
const DEFAULT_DELAY_TONE_HZ = 2600;
const REVERB_IR_DURATION_SEC = 1.9;
const PARAMETER_SMOOTHING_SEC = 0.025;
const VOICE_STEAL_FADE_SEC = 0.008;
const VOICE_STEAL_CLEANUP_MS = 45;

export type AudioStatusListener = (status: AudioStatus, detail: string) => void;

export interface AudioEngineOptions {
  readonly createAudioContext?: () => AudioContext;
  readonly initialPreset?: SoundPresetId;
  readonly masterVolume?: number;
  readonly reverbAmount?: number;
  readonly delayAmount?: number;
  readonly maxVoices?: number;
}

interface ActiveVoice {
  readonly id: number;
  readonly startedAt: number;
  readonly stopAt: number;
  readonly oscillators: readonly OscillatorNode[];
  readonly nodes: readonly AudioNode[];
  readonly voiceGain: GainNode;
  readonly filter: BiquadFilterNode;
  cleanedUp: boolean;
}

interface AudioGraph {
  readonly voiceBus: GainNode;
  readonly dryGain: GainNode;
  readonly reverbSendGain: GainNode;
  readonly convolver: ConvolverNode;
  readonly delaySendGain: GainNode;
  readonly delayNode: DelayNode;
  readonly delayToneFilter: BiquadFilterNode;
  readonly delayFeedbackGain: GainNode;
  readonly masterGain: GainNode;
  readonly limiter: DynamicsCompressorNode;
  readonly recordingDestination: MediaStreamAudioDestinationNode | null;
}

type AudioContextConstructor = new () => AudioContext;

function resolveAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  if (typeof win.AudioContext === 'function') {
    return win.AudioContext;
  }
  if (typeof win.webkitAudioContext === 'function') {
    return win.webkitAudioContext;
  }
  return null;
}

function buildProceduralImpulseResponse(
  ctx: AudioContext,
  durationSec = REVERB_IR_DURATION_SEC,
): AudioBuffer {
  const sampleRate = Math.max(8000, ctx.sampleRate || 44100);
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    let lpState = 0;
    // Deterministic seeded PRNG per channel so IR generation stays predictable and fast.
    let seed = channel === 0 ? 0x12345678 : 0x9abcdef0;
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const t = i / length;
      const envelope = Math.pow(1 - t, 2.6);
      lpState = lpState * 0.62 + white * 0.38;
      data[i] = lpState * envelope * 0.55;
    }
  }

  return buffer;
}

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === 'string' && error.trim().length > 0) {
    return error;
  }
  return 'Unknown Web Audio error.';
}

/**
 * Native Web Audio API polyphonic synthesis engine for AIRHARP.
 *
 * AudioContext is never constructed or resumed until `unlock()` is invoked
 * from an explicit user gesture.
 */
export class AudioEngine {
  private readonly createAudioContextOverride: (() => AudioContext) | undefined;
  private readonly maxVoices: number;
  private readonly statusListeners = new Set<AudioStatusListener>();
  private readonly busUnsubscribers = new Set<() => void>();
  private readonly activeVoices = new Set<ActiveVoice>();
  private readonly cleanupTimers = new Set<ReturnType<typeof setTimeout>>();

  private ctx: AudioContext | null = null;
  private graph: AudioGraph | null = null;
  private currentPreset: SoundPresetDefinition;
  private masterVolume: number;
  private reverbAmount: number;
  private delayAmount: number;
  private currentStatus: AudioStatus;
  private statusDetail: string;
  private voiceCounter = 0;
  private disposed = false;

  constructor(options: AudioEngineOptions = {}) {
    this.createAudioContextOverride = options.createAudioContext;
    this.maxVoices = Math.max(1, Math.floor(options.maxVoices ?? DEFAULT_MAX_VOICES));
    this.currentPreset = getSoundPreset(
      options.initialPreset ?? DEFAULT_INSTRUMENT_SETTINGS.soundPreset,
    );
    this.masterVolume = clampUnit(
      options.masterVolume ?? DEFAULT_INSTRUMENT_SETTINGS.masterVolume,
    );
    this.reverbAmount = clampUnit(
      options.reverbAmount ?? DEFAULT_INSTRUMENT_SETTINGS.reverbAmount,
    );
    this.delayAmount = clampUnit(
      options.delayAmount ?? DEFAULT_INSTRUMENT_SETTINGS.delayAmount,
    );

    const hasSupport =
      typeof this.createAudioContextOverride === 'function' ||
      resolveAudioContextConstructor() !== null;

    if (hasSupport) {
      this.currentStatus = 'locked';
      this.statusDetail = 'Audio locked until user gesture.';
    } else {
      this.currentStatus = 'unsupported';
      this.statusDetail = 'Web Audio API is unavailable in this browser.';
    }
  }

  get status(): AudioStatus {
    return this.currentStatus;
  }

  get activeVoiceCount(): number {
    return this.activeVoices.size;
  }

  get presetId(): string {
    return this.currentPreset.id;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  getStatusSnapshot(): SubsystemState<AudioStatus> {
    return {
      status: this.currentStatus,
      detail: this.statusDetail,
    };
  }

  subscribeStatus(listener: AudioStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  async unlock(): Promise<boolean> {
    if (this.disposed || this.currentStatus === 'unsupported') {
      return false;
    }

    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        const ctx = this.instantiateAudioContext();
        if (!ctx) {
          this.updateStatus(
            'unsupported',
            'Web Audio API is unavailable in this browser.',
          );
          return false;
        }
        this.ctx = ctx;
        this.ctx.onstatechange = () => {
          this.syncStatusFromContext();
        };
        this.graph = this.buildAudioGraph(ctx);
        this.applyAllParameters(true);
      }

      if (this.ctx.state !== 'running') {
        await this.ctx.resume();
      }

      this.syncStatusFromContext();
      return this.currentStatus === 'ready';
    } catch (error) {
      this.updateStatus('error', `Audio unlock failed: ${extractErrorMessage(error)}`);
      return false;
    }
  }

  async suspendRecovery(): Promise<boolean> {
    if (this.disposed || this.currentStatus === 'unsupported') {
      return false;
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      return false;
    }
    if (this.ctx.state === 'running') {
      this.syncStatusFromContext();
      return true;
    }

    try {
      await this.ctx.resume();
      this.syncStatusFromContext();
      return this.currentStatus === 'ready';
    } catch (error) {
      this.updateStatus('error', `Audio recovery failed: ${extractErrorMessage(error)}`);
      return false;
    }
  }

  connectBus(bus: PluckEventBus): () => void {
    const unsubscribe = bus.subscribe((event) => {
      this.triggerPluck(event);
    });
    this.busUnsubscribers.add(unsubscribe);
    return () => {
      unsubscribe();
      this.busUnsubscribers.delete(unsubscribe);
    };
  }

  setPreset(id: SoundPresetId): void {
    this.currentPreset = getSoundPreset(id);
    this.applyEffectParameters(false);
  }

  setPresetDefinition(preset: SoundPresetDefinition): void {
    this.currentPreset = preset;
    this.applyEffectParameters(false);
  }

  setMasterVolume(volume: number): void {
    this.masterVolume = clampUnit(volume);
    if (!this.ctx || !this.graph) {
      return;
    }
    this.rampParam(this.graph.masterGain.gain, this.masterVolume);
  }

  setReverbAmount(amount: number): void {
    this.reverbAmount = clampUnit(amount);
    this.applyEffectParameters(false);
  }

  setDelayAmount(amount: number): void {
    this.delayAmount = clampUnit(amount);
    this.applyEffectParameters(false);
  }

  getRecordingStream(): MediaStream | null {
    if (this.disposed || !this.graph?.recordingDestination) {
      return null;
    }
    return this.graph.recordingDestination.stream;
  }

  triggerPluck(event: PluckEvent): boolean {
    if (this.disposed || !this.ctx || !this.graph) {
      return false;
    }
    if (this.currentStatus !== 'ready' || this.ctx.state !== 'running') {
      return false;
    }
    if (!Number.isFinite(event.frequencyHz) || event.frequencyHz <= 0) {
      return false;
    }

    const now = this.ctx.currentTime;
    this.pruneExpiredVoices(now);

    if (this.activeVoices.size >= this.maxVoices) {
      const oldest = this.findOldestVoice();
      if (oldest) {
        this.stealVoice(oldest, now);
      }
    }

    const preset = this.currentPreset;
    const velocity = clampUnit(event.velocity);
    const velocityGainCurve = 0.12 + 0.88 * Math.pow(velocity, 1.35);
    const peakGain = Math.max(0.0005, preset.baseGain * velocityGainCurve);

    const filter = this.ctx.createBiquadFilter();
    filter.type = preset.filter.type;
    filter.Q.setValueAtTime(preset.filter.q, now);

    const baseCutoff =
      preset.filter.baseCutoffHz +
      velocity * preset.filter.velocityCutoffBoostHz * preset.filter.velocitySensitivity;
    const peakCutoff = Math.min(18000, baseCutoff * preset.filter.envelopePeakMultiplier);
    const clampedBaseCutoff = Math.min(18000, Math.max(40, baseCutoff));

    filter.frequency.setValueAtTime(Math.max(40, peakCutoff), now);
    filter.frequency.setTargetAtTime(
      clampedBaseCutoff,
      now + preset.envelope.attackSec,
      Math.max(0.04, preset.envelope.decaySec * 0.45),
    );

    const voiceGain = this.ctx.createGain();
    const sustainGain = Math.max(0.0001, peakGain * preset.envelope.sustainLevel);
    const releaseStart = now + preset.envelope.attackSec + preset.envelope.holdSec;
    const stopAt = releaseStart + preset.envelope.releaseSec * 1.45;

    voiceGain.gain.setValueAtTime(0.0001, now);
    voiceGain.gain.linearRampToValueAtTime(peakGain, now + preset.envelope.attackSec);
    voiceGain.gain.setTargetAtTime(
      sustainGain,
      now + preset.envelope.attackSec,
      Math.max(0.02, preset.envelope.decaySec * 0.35),
    );
    voiceGain.gain.setTargetAtTime(
      0.0001,
      releaseStart,
      Math.max(0.03, preset.envelope.releaseSec * 0.32),
    );

    filter.connect(voiceGain);
    voiceGain.connect(this.graph.voiceBus);

    const oscillators: OscillatorNode[] = [];
    const nodes: AudioNode[] = [filter, voiceGain];

    for (const partial of preset.partials) {
      const osc = this.ctx.createOscillator();
      osc.type = partial.waveform;
      osc.frequency.setValueAtTime(event.frequencyHz * partial.ratio, now);
      if (partial.detuneCents !== undefined && partial.detuneCents !== 0) {
        osc.detune.setValueAtTime(partial.detuneCents, now);
      }

      const partialGain = this.ctx.createGain();
      const partialAmplitude = Math.max(0.0001, partial.gain);
      partialGain.gain.setValueAtTime(partialAmplitude, now);
      if (partial.decayMultiplier !== undefined && partial.decayMultiplier < 1) {
        partialGain.gain.setTargetAtTime(
          0.0001,
          now + preset.envelope.attackSec,
          Math.max(0.02, preset.envelope.decaySec * partial.decayMultiplier * 0.4),
        );
      }

      osc.connect(partialGain);
      partialGain.connect(filter);
      osc.start(now);
      osc.stop(stopAt);

      oscillators.push(osc);
      nodes.push(osc, partialGain);
    }

    this.voiceCounter += 1;
    const voice: ActiveVoice = {
      id: this.voiceCounter,
      startedAt: now,
      stopAt,
      oscillators,
      nodes,
      voiceGain,
      filter,
      cleanedUp: false,
    };

    this.activeVoices.add(voice);

    const primaryOsc = oscillators[0];
    if (primaryOsc) {
      primaryOsc.onended = () => {
        this.cleanupVoice(voice);
      };
    }

    return true;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    for (const unsubscribe of this.busUnsubscribers) {
      unsubscribe();
    }
    this.busUnsubscribers.clear();

    for (const timer of this.cleanupTimers) {
      clearTimeout(timer);
    }
    this.cleanupTimers.clear();

    for (const voice of Array.from(this.activeVoices)) {
      try {
        voice.voiceGain.gain.cancelScheduledValues(0);
        voice.voiceGain.gain.value = 0;
      } catch {
        // Ignore gain errors during teardown.
      }
      this.cleanupVoice(voice);
    }
    this.activeVoices.clear();

    if (this.graph) {
      const nodesToDisconnect: Array<AudioNode | null> = [
        this.graph.voiceBus,
        this.graph.dryGain,
        this.graph.reverbSendGain,
        this.graph.convolver,
        this.graph.delaySendGain,
        this.graph.delayNode,
        this.graph.delayToneFilter,
        this.graph.delayFeedbackGain,
        this.graph.masterGain,
        this.graph.limiter,
        this.graph.recordingDestination,
      ];
      for (const node of nodesToDisconnect) {
        if (node) {
          try {
            node.disconnect();
          } catch {
            // Ignore disconnect errors during teardown.
          }
        }
      }
      this.graph = null;
    }

    if (this.ctx) {
      this.ctx.onstatechange = null;
      if (this.ctx.state !== 'closed') {
        void this.ctx.close().catch(() => {
          // Ignore close rejection during teardown.
        });
      }
      this.ctx = null;
    }

    this.statusListeners.clear();
  }

  private instantiateAudioContext(): AudioContext | null {
    if (typeof this.createAudioContextOverride === 'function') {
      return this.createAudioContextOverride();
    }
    const Ctor = resolveAudioContextConstructor();
    if (!Ctor) {
      return null;
    }
    return new Ctor();
  }

  private buildAudioGraph(ctx: AudioContext): AudioGraph {
    const voiceBus = ctx.createGain();
    voiceBus.gain.value = 1;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 1;

    const reverbSendGain = ctx.createGain();
    const convolver = ctx.createConvolver();
    convolver.buffer = buildProceduralImpulseResponse(ctx);

    const delaySendGain = ctx.createGain();
    const delayNode = ctx.createDelay(1.0);
    delayNode.delayTime.value = DEFAULT_DELAY_TIME_SEC;

    const delayToneFilter = ctx.createBiquadFilter();
    delayToneFilter.type = 'lowpass';
    delayToneFilter.frequency.value = DEFAULT_DELAY_TONE_HZ;
    delayToneFilter.Q.value = 0.7;

    const delayFeedbackGain = ctx.createGain();
    delayFeedbackGain.gain.value = Math.min(MAX_DELAY_FEEDBACK, DEFAULT_DELAY_FEEDBACK);

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.masterVolume;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 12;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;

    const maybeCreateStreamDest = (
      ctx as { createMediaStreamDestination?: () => MediaStreamAudioDestinationNode }
    ).createMediaStreamDestination;
    const recordingDestination =
      typeof maybeCreateStreamDest === 'function'
        ? maybeCreateStreamDest.call(ctx)
        : null;

    // Routing:
    // voiceBus -> dry -> master -> limiter -> destination (+ recording tap)
    // voiceBus -> reverbSend -> convolver -> master
    // voiceBus -> delaySend -> delayNode -> delayToneFilter -> master
    //                                  ^-- delayFeedbackGain <--|
    voiceBus.connect(dryGain);
    dryGain.connect(masterGain);

    voiceBus.connect(reverbSendGain);
    reverbSendGain.connect(convolver);
    convolver.connect(masterGain);

    voiceBus.connect(delaySendGain);
    delaySendGain.connect(delayNode);
    delayNode.connect(delayToneFilter);
    delayToneFilter.connect(masterGain);
    delayToneFilter.connect(delayFeedbackGain);
    delayFeedbackGain.connect(delayNode);

    masterGain.connect(limiter);
    limiter.connect(ctx.destination);
    if (recordingDestination) {
      limiter.connect(recordingDestination);
    }

    return {
      voiceBus,
      dryGain,
      reverbSendGain,
      convolver,
      delaySendGain,
      delayNode,
      delayToneFilter,
      delayFeedbackGain,
      masterGain,
      limiter,
      recordingDestination,
    };
  }

  private applyAllParameters(immediate: boolean): void {
    if (!this.ctx || !this.graph) {
      return;
    }
    this.setParamValue(this.graph.masterGain.gain, this.masterVolume, immediate);
    this.applyEffectParameters(immediate);
  }

  private applyEffectParameters(immediate: boolean): void {
    if (!this.ctx || !this.graph) {
      return;
    }
    const reverbSend = clampUnit(
      this.reverbAmount * (0.5 + this.currentPreset.defaultReverbSend),
    );
    const delaySend = clampUnit(
      this.delayAmount * (0.5 + this.currentPreset.defaultDelaySend),
    );

    this.setParamValue(this.graph.reverbSendGain.gain, reverbSend, immediate);
    this.setParamValue(this.graph.delaySendGain.gain, delaySend, immediate);
  }

  private setParamValue(param: AudioParam, value: number, immediate: boolean): void {
    if (immediate) {
      param.value = value;
      return;
    }
    this.rampParam(param, value);
  }

  private rampParam(param: AudioParam, value: number): void {
    if (!this.ctx) {
      return;
    }
    const now = this.ctx.currentTime;
    param.setTargetAtTime(value, now, PARAMETER_SMOOTHING_SEC);
  }

  private syncStatusFromContext(): void {
    if (this.disposed || !this.ctx) {
      return;
    }
    const state: AudioContextState | 'interrupted' = this.ctx.state;
    if (state === 'running') {
      this.updateStatus('ready', 'Audio engine active and ready.');
    } else if (state === 'suspended' || state === 'interrupted') {
      this.updateStatus(
        'suspended',
        'Audio context suspended by browser; tap to resume.',
      );
    } else {
      this.updateStatus('locked', 'Audio context closed; tap to re-enable audio.');
    }
  }

  private updateStatus(status: AudioStatus, detail: string): void {
    if (this.currentStatus === status && this.statusDetail === detail) {
      return;
    }
    this.currentStatus = status;
    this.statusDetail = detail;
    for (const listener of this.statusListeners) {
      listener(status, detail);
    }
  }

  private pruneExpiredVoices(now: number): void {
    for (const voice of Array.from(this.activeVoices)) {
      if (voice.stopAt <= now) {
        this.cleanupVoice(voice);
      }
    }
  }

  private findOldestVoice(): ActiveVoice | null {
    let oldest: ActiveVoice | null = null;
    for (const voice of this.activeVoices) {
      if (
        !oldest ||
        voice.startedAt < oldest.startedAt ||
        (voice.startedAt === oldest.startedAt && voice.id < oldest.id)
      ) {
        oldest = voice;
      }
    }
    return oldest;
  }

  private stealVoice(voice: ActiveVoice, now: number): void {
    this.activeVoices.delete(voice);
    try {
      voice.voiceGain.gain.cancelScheduledValues(now);
      voice.voiceGain.gain.setTargetAtTime(0.0001, now, VOICE_STEAL_FADE_SEC);
    } catch {
      // Ignore param scheduling errors on stolen voice.
    }

    const timer = setTimeout(() => {
      this.cleanupTimers.delete(timer);
      this.cleanupVoice(voice);
    }, VOICE_STEAL_CLEANUP_MS);
    this.cleanupTimers.add(timer);
  }

  private cleanupVoice(voice: ActiveVoice): void {
    if (voice.cleanedUp) {
      return;
    }
    voice.cleanedUp = true;
    this.activeVoices.delete(voice);
    for (const osc of voice.oscillators) {
      osc.onended = null;
    }
    for (const node of voice.nodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors if node was already disconnected.
      }
    }
  }
}
