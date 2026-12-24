import type { PhysicsEvent } from '../physics/types';
import { SharedAudioContextManager } from './AudioContextManager';

export { SharedAudioContextManager };

const SPACE_CADET_AUDIO_BASE = '/assets/audio/space_cadet/';

/**
 * Active authentic 3D Pinball: Space Cadet RIFF PCM WAVs (11,025 Hz mono 8-bit)
 * mapped 1:1 to original PINBALL.DAT & control.cpp sound events.
 */
const ACTIVE_SPACE_CADET_WAVS = [
  'SOUND1.WAV',
  'SOUND3.WAV',
  'SOUND4.WAV',
  'SOUND5.WAV',
  'SOUND7.WAV',
  'SOUND8.WAV',
  'SOUND12.WAV',
  'SOUND14.WAV',
  'SOUND16.WAV',
  'SOUND17.WAV',
  'SOUND18.WAV',
  'SOUND19.WAV',
  'SOUND21.WAV',
  'SOUND22.WAV',
  'SOUND25.WAV',
  'SOUND26.WAV',
  'SOUND27.WAV',
  'SOUND28.WAV',
  'SOUND30.WAV',
  'SOUND34.WAV',
  'SOUND35.WAV',
  'SOUND36.WAV',
  'SOUND38.WAV',
  'SOUND39.WAV',
  'SOUND43.WAV',
  'SOUND45.WAV',
  'SOUND49.WAV',
  'SOUND49D.WAV',
  'SOUND50.WAV',
  'SOUND55.WAV',
  'SOUND57.WAV',
  'SOUND104.WAV',
  'SOUND105.WAV',
  'SOUND111.WAV',
  'SOUND112.WAV',
  'SOUND131.WAV',
] as const;

const BUMPER_FALLBACK_PITCHES: Record<string, number> = {
  bumper_attack_1: 480,
  bumper_attack_2: 560,
  bumper_attack_3: 620,
  bumper_attack_4: 720,
  bumper_launch_5: 680,
  bumper_launch_6: 760,
  bumper_launch_7: 840,
};

const WORMHOLE_X: Record<string, number> = {
  wormhole_1: 0.072,
  wormhole_2: -0.132,
  wormhole_3: 0.158,
};

const DROP_BANK_X: Record<string, number> = {
  bank_booster: 0.168,
  bank_medal: -0.024,
  bank_multiplier: -0.108,
};

const STANDUP_BANK_X: Record<string, number> = {
  hazard_left: -0.2,
  hazard_right: 0.13,
  fuel_spot: -0.198,
  mission_spot: -0.148,
  wormhole: 0.114,
};

interface WavPlayOptions {
  x?: number;
  volume?: number;
  playbackRate?: number;
  minIntervalMs?: number;
  exclusiveKey?: string;
  deferIfLoading?: boolean;
  onFallback?: () => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function panFromX(x?: number): number {
  if (typeof x !== 'number' || !Number.isFinite(x)) return 0;
  return clamp(x / 0.28, -0.75, 0.75);
}

/**
 * Authentic Space Cadet Web Audio Engine:
 * - Asynchronously preloads & decodes all active original Space Cadet `SOUND*.WAV` buffers
 *   from `/assets/audio/space_cadet/` into an in-memory `Map<string, AudioBuffer>`.
 * - Applies crisp positional stereo panning (`StereoPannerNode`, matching original `Sound.cpp`),
 *   master dynamics compression, voice polyphony limiting, and debounce protection so audio
 *   never clips during rapid bumper/spinner cascades.
 * - Gracefully falls back to crisp procedural Web Audio synthesis only if a WAV has not yet
 *   finished decoding or fetch fails in offline/headless environments.
 */
export class SoundEngine {
  private readonly contextManager: SharedAudioContextManager;
  private readonly ownsContextManager: boolean;
  private masterGain: GainNode | null = null;
  private masterBus: AudioNode | null = null;
  private disposed = false;
  private activeForPlayer = true;

  private readonly rawCache = new Map<string, ArrayBuffer>();
  private readonly rawPromises = new Map<string, Promise<ArrayBuffer | null>>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly decodePromises = new Map<string, Promise<AudioBuffer | null>>();
  private preloadStarted = false;

  private readonly lastPlayedMs = new Map<string, number>();
  private readonly activeSources = new Set<AudioBufferSourceNode>();
  private readonly exclusiveVoices = new Map<string, AudioBufferSourceNode>();
  private activeVoices = 0;
  private readonly maxVoices = 24;

  private lastPlungerTickBucket = 0;
  private lastSpinnerFallbackMs = 0;
  private unsubscribeMute: (() => void) | null = null;

  constructor(contextManager?: SharedAudioContextManager) {
    if (contextManager) {
      this.contextManager = contextManager;
      this.ownsContextManager = false;
    } else {
      this.contextManager = new SharedAudioContextManager();
      this.ownsContextManager = true;
    }
    this.unsubscribeMute = this.contextManager.onMuteChange((muted) => {
      this.applyMasterGain(muted);
    });
  }

  private applyMasterGain(muted: boolean): void {
    if (this.masterGain) {
      this.masterGain.gain.value = muted ? 0 : 0.8;
    }
  }

  /**
   * Kick off asynchronous background fetch (and Web Audio decode once `AudioContext` exists)
   * for all active Space Cadet WAV files. Safe to call at app startup before user gesture.
   */
  public preload(): void {
    if (this.disposed || this.contextManager.isDisposed()) return;
    if (typeof fetch === 'undefined') return;
    if (!this.preloadStarted) {
      this.preloadStarted = true;
      for (const file of ACTIVE_SPACE_CADET_WAVS) {
        void this.fetchRaw(file).then(() => {
          if (this.disposed || this.contextManager.isDisposed()) return;
          if (this.contextManager.getContext()) {
            void this.ensureDecoded(file);
          }
        });
      }
      return;
    }

    // If preload was already started pre-unlock and AudioContext now exists, decode all pending
    if (this.contextManager.getContext()) {
      for (const file of ACTIVE_SPACE_CADET_WAVS) {
        if (!this.buffers.has(file) && !this.decodePromises.has(file)) {
          void this.ensureDecoded(file);
        }
      }
    }
  }

  public unlock(): void {
    if (this.disposed || this.contextManager.isDisposed()) return;
    const ctx = this.contextManager.unlock();
    if (!ctx) return;

    this.ensureMasterBus(ctx);
    this.contextManager.getNoiseBuffer(0.25);
    this.preload();
  }

  public setActiveForPlayer(active: boolean): void {
    if (this.disposed) return;
    if (this.activeForPlayer === active) return;
    this.activeForPlayer = active;
    if (!active) {
      this.stopActiveVoices();
    }
  }

  public stopActiveVoices(): void {
    for (const src of this.activeSources) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source
      }
      if (typeof src.disconnect === 'function') {
        try {
          src.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }
    this.activeSources.clear();

    for (const src of this.exclusiveVoices.values()) {
      src.onended = null;
      try {
        src.stop();
      } catch {
        // Ignore already-stopped source
      }
      if (typeof src.disconnect === 'function') {
        try {
          src.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      }
    }
    this.exclusiveVoices.clear();
    this.activeVoices = 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeForPlayer = false;
    if (this.unsubscribeMute) {
      this.unsubscribeMute();
      this.unsubscribeMute = null;
    }

    this.stopActiveVoices();

    if (this.masterBus && typeof this.masterBus.disconnect === 'function') {
      try {
        this.masterBus.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    if (
      this.masterGain &&
      this.masterGain !== this.masterBus &&
      typeof this.masterGain.disconnect === 'function'
    ) {
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.masterBus = null;
    this.masterGain = null;

    this.rawCache.clear();
    this.rawPromises.clear();
    this.buffers.clear();
    this.decodePromises.clear();
    this.lastPlayedMs.clear();

    if (this.ownsContextManager) {
      void this.contextManager.dispose();
    }
  }

  private ensureMasterBus(ctx: AudioContext): void {
    if (this.masterBus) return;

    // Clean anti-clip master bus: DynamicsCompressor -> MasterGain -> Destination
    const masterGain = ctx.createGain();
    masterGain.gain.value = this.contextManager.isMuted() ? 0 : 0.8;
    masterGain.connect(ctx.destination);
    this.masterGain = masterGain;

    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.12;
      comp.connect(masterGain);
      this.masterBus = comp;
    } else {
      this.masterBus = masterGain;
    }
  }

  private getCtx(): AudioContext | null {
    if (this.disposed || this.contextManager.isDisposed()) return null;
    const ctx = this.contextManager.getContext();
    if (ctx) {
      this.ensureMasterBus(ctx);
    }
    return ctx;
  }

  private fetchRaw(filename: string): Promise<ArrayBuffer | null> {
    if (this.disposed || this.contextManager.isDisposed()) {
      return Promise.resolve(null);
    }

    const cached = this.rawCache.get(filename);
    if (cached) return Promise.resolve(cached);

    const inflight = this.rawPromises.get(filename);
    if (inflight) return inflight;

    if (typeof fetch === 'undefined') return Promise.resolve(null);

    const promise = fetch(`${SPACE_CADET_AUDIO_BASE}${filename}`)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (this.disposed || this.contextManager.isDisposed()) return null;
        if (buf && buf.byteLength > 44) {
          this.rawCache.set(filename, buf);
          return buf;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        this.rawPromises.delete(filename);
      });

    this.rawPromises.set(filename, promise);
    return promise;
  }

  private ensureDecoded(filename: string): Promise<AudioBuffer | null> {
    if (this.disposed || this.contextManager.isDisposed()) {
      return Promise.resolve(null);
    }

    const existing = this.buffers.get(filename);
    if (existing) return Promise.resolve(existing);

    const inflight = this.decodePromises.get(filename);
    if (inflight) return inflight;

    const ctx = this.getCtx();
    if (!ctx) return Promise.resolve(null);

    const promise = this.fetchRaw(filename)
      .then(async (raw) => {
        const activeCtx = this.getCtx();
        if (!raw || !activeCtx) return null;
        try {
          // Pass a sliced copy so cached raw ArrayBuffer is never detached on retry
          const decoded = await activeCtx.decodeAudioData(raw.slice(0));
          if (this.disposed || this.contextManager.isDisposed()) return null;
          this.buffers.set(filename, decoded);
          this.rawCache.delete(filename);
          return decoded;
        } catch {
          return null;
        }
      })
      .catch(() => null)
      .finally(() => {
        this.decodePromises.delete(filename);
      });

    this.decodePromises.set(filename, promise);
    return promise;
  }

  private getReadyCtx(): AudioContext | null {
    if (this.disposed || this.contextManager.isDisposed()) return null;
    const ctx = this.contextManager.getReadyContext();
    if (ctx) {
      this.ensureMasterBus(ctx);
    }
    return ctx;
  }

  private getOutputBus(ctx: AudioContext): AudioNode {
    return this.masterBus ?? ctx.destination;
  }

  private playDecodedBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    opts: WavPlayOptions,
  ): void {
    if (this.activeVoices >= this.maxVoices && !opts.exclusiveKey) {
      return;
    }

    if (opts.exclusiveKey) {
      const prev = this.exclusiveVoices.get(opts.exclusiveKey);
      if (prev) {
        try {
          prev.stop();
        } catch {
          // Ignore already-stopped source
        }
        this.exclusiveVoices.delete(opts.exclusiveKey);
      }
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    // Original Sound.cpp / WaveMix never pitch-shifts authentic .WAV buffers
    src.playbackRate.value = 1.0;

    const gain = ctx.createGain();
    gain.gain.value = clamp(opts.volume ?? 0.85, 0, 1.5);

    const pan = panFromX(opts.x);
    const dest = this.getOutputBus(ctx);

    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      src.connect(gain).connect(panner).connect(dest);
    } else {
      src.connect(gain).connect(dest);
    }

    this.activeSources.add(src);
    this.activeVoices += 1;
    if (opts.exclusiveKey) {
      this.exclusiveVoices.set(opts.exclusiveKey, src);
    }

    src.onended = () => {
      this.activeSources.delete(src);
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      if (opts.exclusiveKey && this.exclusiveVoices.get(opts.exclusiveKey) === src) {
        this.exclusiveVoices.delete(opts.exclusiveKey);
      }
    };

    src.start(ctx.currentTime);
  }

  /**
   * Plays an authentic Space Cadet WAV buffer if decoded, enforcing debounce & polyphony.
   * Returns `true` if handled (played, deferred, or cleanly debounced), `false` if unavailable.
   */
  private playWav(filename: string, opts: WavPlayOptions = {}): boolean {
    if (this.disposed || !this.activeForPlayer || this.contextManager.isDisposed()) return false;
    const ctx = this.getCtx();
    if (!ctx) return false;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const minInterval = opts.minIntervalMs ?? 0;
    if (minInterval > 0) {
      const prev = this.lastPlayedMs.get(filename) ?? -Infinity;
      if (nowMs - prev < minInterval) {
        return true;
      }
      this.lastPlayedMs.set(filename, nowMs);
    }

    const buffer = this.buffers.get(filename);
    if (buffer) {
      const ctxState = ctx.state as string;
      if (ctxState === 'running') {
        this.playDecodedBuffer(ctx, buffer, opts);
      } else if (ctxState === 'suspended' || ctxState === 'interrupted') {
        void ctx
          .resume()
          .then(() => {
            if (this.disposed || !this.activeForPlayer) return;
            const readyCtx = this.getReadyCtx();
            if (readyCtx) {
              this.playDecodedBuffer(readyCtx, buffer, opts);
            }
          })
          .catch(() => {});
      }
      return true;
    }

    // Buffer not yet decoded: kick off decode immediately
    const requestedAt = nowMs;
    const decodeTask = this.ensureDecoded(filename);

    if (opts.deferIfLoading) {
      void decodeTask.then((decoded) => {
        if (this.disposed || !this.activeForPlayer || this.contextManager.isDisposed()) return;
        const elapsed =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - requestedAt;
        const activeCtx = this.getCtx();
        if (decoded && activeCtx && elapsed <= 650) {
          const activeState = activeCtx.state as string;
          if (activeState === 'running') {
            this.playDecodedBuffer(activeCtx, decoded, opts);
            return;
          }
          if (activeState === 'suspended' || activeState === 'interrupted') {
            void activeCtx
              .resume()
              .then(() => {
                if (this.disposed || !this.activeForPlayer) return;
                const readyCtx = this.getReadyCtx();
                if (readyCtx) {
                  this.playDecodedBuffer(readyCtx, decoded, opts);
                }
              })
              .catch(() => {});
            return;
          }
        }
        opts.onFallback?.();
      });
      return true;
    }

    opts.onFallback?.();
    return false;
  }

  /** Iconic 5-second Space Cadet sci-fi startup fanfare (`SOUND1.WAV`). */
  public playNewGame(): void {
    if (this.disposed) return;
    this.playWav('SOUND1.WAV', {
      x: 0,
      volume: 0.85,
      exclusiveKey: 'new_game',
      deferIfLoading: true,
      onFallback: () => this.playBonusArpeggio([220, 277.18, 329.63, 440, 554.37, 659.25]),
    });
  }

  /** Ball elevator & shooter chamber lock (`SOUND4.WAV`). */
  public playBallServe(): void {
    if (this.disposed) return;
    this.playWav('SOUND4.WAV', {
      x: 0.24,
      volume: 0.82,
      exclusiveKey: 'ball_serve',
      deferIfLoading: true,
      onFallback: () => this.playBallServeFallback(),
    });
  }

  public handlePhysicsEvent(evt: PhysicsEvent): void {
    if (this.disposed) return;
    switch (evt.type) {
      case 'flipper_activated':
        this.playFlipperClack(true, evt.side);
        break;
      case 'bumper_hit':
        this.playWav('SOUND12.WAV', {
          x: evt.x,
          volume: 0.9,
          playbackRate: 1.0,
          minIntervalMs: 36,
          onFallback: () => this.playBumperHitFallback(evt.id, evt.tier),
        });
        break;
      case 'bumper_upgraded':
        this.playWav('SOUND50.WAV', {
          x: evt.group === 'launch' ? -0.2 : 0,
          volume: 0.85,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5]),
        });
        break;
      case 'slingshot_hit':
        this.playWav('SOUND5.WAV', {
          x: evt.x,
          volume: 0.88,
          minIntervalMs: 45,
          onFallback: () => this.playSlingshotFallback(),
        });
        break;
      case 'kickback_fired':
      case 'secondary_kickback_fired':
        this.playWav('SOUND17.WAV', {
          x: evt.x,
          volume: 0.95,
          onFallback: () => this.playSlingshotFallback(),
        });
        break;
      case 'kickback_armed':
        this.playWav('SOUND14.WAV', {
          x: evt.side === 'left' ? -0.25 : 0.21,
          volume: 0.78,
          onFallback: () => this.playRolloverChimeFallback(1120),
        });
        break;
      case 'center_post_changed':
        this.playWav('SOUND16.WAV', {
          x: 0,
          volume: 0.82,
          playbackRate: 1.0,
          onFallback: () => this.playBankResetFallback(),
        });
        break;
      case 'center_post_hit':
        this.playWav('SOUND34.WAV', {
          x: evt.x,
          volume: 0.85,
          minIntervalMs: 40,
          onFallback: () => this.playBankResetFallback(),
        });
        break;
      case 'drop_target_hit':
        this.playWav('SOUND49.WAV', {
          x: evt.x,
          volume: 0.86,
          minIntervalMs: 30,
          onFallback: () => this.playDropTargetFallback(),
        });
        break;
      case 'drop_bank_cleared': {
        const bx = DROP_BANK_X[evt.bankId] ?? 0;
        const wav =
          evt.bankId === 'bank_booster'
            ? 'SOUND45.WAV'
            : evt.bankId === 'bank_multiplier'
              ? 'SOUND18.WAV'
              : 'SOUND50.WAV';
        this.playWav(wav, {
          x: bx,
          volume: 0.88,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5]),
        });
        break;
      }
      case 'drop_bank_reset':
        this.playWav('SOUND18.WAV', {
          x: DROP_BANK_X[evt.bankId] ?? 0,
          volume: 0.36,
          onFallback: () => this.playBankResetFallback(),
        });
        break;
      case 'standup_target_hit':
        this.playWav(evt.bank === 'wormhole' ? 'SOUND55.WAV' : 'SOUND49D.WAV', {
          x: evt.x,
          volume: 0.82,
          minIntervalMs: 30,
          onFallback: () => this.playStandupFallback(),
        });
        break;
      case 'standup_set_cleared':
        this.playWav(evt.bank === 'fuel_spot' ? 'SOUND25.WAV' : 'SOUND14.WAV', {
          x: STANDUP_BANK_X[evt.bank] ?? 0,
          volume: 0.85,
          onFallback: () => this.playBonusArpeggio([587.33, 739.99, 880.0, 1174.66]),
        });
        break;
      case 'spinner_tick': {
        const angVel = Math.abs(evt.angularVelocity);
        this.playWav('SOUND131.WAV', {
          x: evt.x,
          volume: 0.84,
          playbackRate: 1.0,
          minIntervalMs: 18,
          onFallback: () => this.playSpinnerTickFallback(angVel),
        });
        break;
      }
      case 'rollover_hit': {
        const wav =
          evt.group === 'fuel'
            ? 'SOUND8.WAV'
            : evt.group === 'warp'
              ? 'SOUND55.WAV'
              : 'SOUND26.WAV';
        this.playWav(wav, {
          x: evt.x,
          volume: evt.group === 'fuel' ? 0.72 : 0.78,
          minIntervalMs: 30,
          onFallback: () =>
            this.playRolloverChimeFallback(
              evt.group === 'fuel' ? 520 : evt.group === 'top' ? 980 : 740,
            ),
        });
        break;
      }
      case 'top_lanes_cleared':
      case 'launch_lanes_cleared':
        this.playWav('SOUND50.WAV', {
          x: evt.type === 'launch_lanes_cleared' ? -0.2 : 0,
          volume: 0.86,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5, 1318.5]),
        });
        break;
      case 'fuel_refilled':
        this.playWav('SOUND25.WAV', {
          x: -0.18,
          volume: 0.85,
          onFallback: () => this.playBonusArpeggio([330, 440, 554.37, 659.25, 880]),
        });
        break;
      case 'space_warp_lit':
        this.playWav('SOUND55.WAV', {
          x: -0.18,
          volume: 0.86,
          onFallback: () => this.playRampWhooshFallback(),
        });
        break;
      case 'bonus_collected':
        this.playWav('SOUND50.WAV', {
          x: -0.2,
          volume: 0.9,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5]),
        });
        break;
      case 'ramp_entered':
        this.playWav('SOUND19.WAV', {
          x: -0.13,
          volume: 0.56,
          onFallback: () => this.playRampWhooshFallback(),
        });
        break;
      case 'ramp_completed':
        this.playWav(evt.isReflexShot ? 'SOUND21.WAV' : 'SOUND30.WAV', {
          x: -0.18,
          volume: 0.9,
          onFallback: () => this.playBonusArpeggio([440, 554.37, 659.25, 880, 1108.73]),
        });
        break;
      case 'hyperspace_hit': {
        if (evt.isReflexShot) {
          this.playWav('SOUND21.WAV', {
            x: 0.112,
            volume: 0.82,
          });
        }
        const levelWav =
          evt.level === 2
            ? 'SOUND36.WAV'
            : evt.level === 4
              ? 'SOUND38.WAV'
              : evt.level >= 5
                ? 'SOUND39.WAV'
                : 'SOUND35.WAV';
        this.playWav(levelWav, {
          x: 0.112,
          volume: 0.92,
          onFallback: () => this.playBonusArpeggio([440, 554.37, 659.25, 880, 1108.73]),
        });
        break;
      }
      case 'gravity_well_captured':
        this.playWav('SOUND7.WAV', {
          x: 0,
          volume: 0.95,
          exclusiveKey: 'gravity_well',
          onFallback: () => this.playRampWhooshFallback(),
        });
        break;
      case 'black_hole_captured':
        this.playWav('SOUND57.WAV', {
          x: -0.148,
          volume: 0.92,
          playbackRate: 1.0,
          onFallback: () => this.playPlungerReleaseFallback(0.85),
        });
        break;
      case 'kickout_ejected':
        if (evt.id === 'gravity_well' || evt.id === 'hyperspace_kickout') {
          this.playWav('SOUND57.WAV', {
            x: evt.x,
            volume: 0.92,
            playbackRate: 1.0,
            onFallback: () => this.playPlungerReleaseFallback(0.85),
          });
        }
        break;
      case 'wormhole_entered':
        this.playWav('SOUND43.WAV', {
          x: WORMHOLE_X[evt.fromId] ?? 0,
          volume: 0.88,
          playbackRate: 1.0,
          onFallback: () => this.playRampWhooshFallback(),
        });
        break;
      case 'wormhole_ejected':
        this.playWav('SOUND43.WAV', {
          x: evt.x,
          volume: 0.88,
          playbackRate: 1.0,
          onFallback: () => this.playPlungerReleaseFallback(0.75),
        });
        break;
      case 'wormhole_cycled':
        this.playWav('SOUND55.WAV', {
          x: 0.11,
          volume: 0.72,
          minIntervalMs: 120,
          onFallback: () => this.playRolloverChimeFallback(920),
        });
        break;
      case 'extra_ball_awarded':
        this.playWav('SOUND28.WAV', {
          x: 0,
          volume: 0.95,
          onFallback: () => this.playBonusArpeggio([587.33, 739.99, 880, 1174.66, 1479.98]),
        });
        break;
      case 'skill_shot_gate':
        this.playWav('SOUND14.WAV', {
          x: 0.25,
          volume: 0.65,
          playbackRate: 1.0,
          minIntervalMs: 35,
          onFallback: () => this.playRolloverChimeFallback(820 + evt.tier * 90),
        });
        break;
      case 'skill_shot_awarded':
        this.playWav('SOUND3.WAV', {
          x: 0.22,
          volume: 0.94,
          onFallback: () => this.playBonusArpeggio([659.25, 830.61, 987.77, 1318.5]),
        });
        break;
      case 'one_way_gate_clicked':
        this.playWav('SOUND111.WAV', {
          x: evt.x,
          volume: 0.58,
          minIntervalMs: 35,
          onFallback: () => this.playSpringRatchetFallback(0.5),
        });
        break;
      case 'ball_redeployed':
        this.playWav('SOUND28.WAV', {
          x: 0,
          volume: 0.9,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5]),
        });
        break;
      case 'ball_launched':
        this.playWav('SOUND22.WAV', {
          x: 0.25,
          volume: 0.75 + clamp(evt.charge, 0, 1) * 0.2,
          onFallback: () => this.playPlungerReleaseFallback(evt.charge),
        });
        this.lastPlungerTickBucket = 0;
        break;
      case 'mission_selected':
        this.playWav('SOUND26.WAV', {
          x: -0.15,
          volume: 0.78,
          minIntervalMs: 45,
          onFallback: () => this.playRolloverChimeFallback(860),
        });
        break;
      case 'mission_started':
        this.playWav('SOUND104.WAV', {
          x: -0.15,
          volume: 0.9,
          onFallback: () => this.playBonusArpeggio([440, 554.37, 659.25, 880]),
        });
        break;
      case 'mission_completed':
        this.playWav('SOUND105.WAV', {
          x: 0,
          volume: 0.96,
          onFallback: () => this.playBonusArpeggio([523.25, 659.25, 783.99, 1046.5, 1318.5]),
        });
        break;
      case 'mission_aborted':
        this.playWav('SOUND34.WAV', {
          x: 0,
          volume: 0.85,
          onFallback: () => this.playDrainFallback(),
        });
        break;
      case 'rank_changed':
        this.playWav(evt.delta >= 0 ? 'SOUND111.WAV' : 'SOUND112.WAV', {
          x: 0,
          volume: 0.92,
          onFallback: () =>
            this.playBonusArpeggio(
              evt.delta >= 0 ? [587.33, 739.99, 880, 1174.66] : [880, 739.99, 587.33],
            ),
        });
        break;
      case 'ball_drained':
        this.playWav('SOUND27.WAV', {
          x: 0,
          volume: 0.92,
          exclusiveKey: 'ball_drain',
          onFallback: () => this.playDrainFallback(),
        });
        break;
      default:
        break;
    }
  }

  public updatePlungerPull(charge: number): void {
    if (this.disposed) return;
    if (charge <= 0.02) {
      this.lastPlungerTickBucket = 0;
      return;
    }
    const bucket = Math.floor(charge * 8);
    if (bucket > this.lastPlungerTickBucket) {
      this.lastPlungerTickBucket = bucket;
      this.playWav('SOUND112.WAV', {
        x: 0.25,
        volume: 0.3,
        playbackRate: 1.0,
        minIntervalMs: 35,
        onFallback: () => this.playSpringRatchetFallback(charge),
      });
    }
  }

  public playFlipperClack(isUp: boolean, side?: 'left' | 'right'): void {
    if (this.disposed) return;
    const x = side === 'left' ? -0.11 : side === 'right' ? 0.08 : 0;
    this.playWav(isUp ? 'SOUND104.WAV' : 'SOUND105.WAV', {
      x,
      volume: isUp ? 0.88 : 0.62,
      minIntervalMs: 24,
      onFallback: () => this.playFlipperClackFallback(isUp),
    });
  }

  // -------------------------------------------------------------------------
  // Graceful Web Audio procedural fallbacks (used only if WAV decode unavailable)
  // -------------------------------------------------------------------------

  private playFlipperClackFallback(isUp: boolean): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isUp ? 220 : 145, now);
    osc.frequency.exponentialRampToValueAtTime(isUp ? 72 : 52, now + 0.045);

    gain.gain.setValueAtTime(isUp ? 0.24 : 0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.055);

    const noiseBuffer = this.contextManager.getNoiseBuffer(0.25);
    if (noiseBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = isUp ? 2200 : 1200;
      filter.Q.value = 1.6;
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(isUp ? 0.16 : 0.07, now);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
      src.connect(filter).connect(nGain).connect(out);
      src.start(now);
      src.stop(now + 0.028);
    }
  }

  private playBumperHitFallback(id: string, tier: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const thump = ctx.createOscillator();
    const tGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(195, now);
    thump.frequency.exponentialRampToValueAtTime(54, now + 0.085);
    tGain.gain.setValueAtTime(0.32, now);
    tGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    thump.connect(tGain).connect(out);
    thump.start(now);
    thump.stop(now + 0.095);

    const ping = ctx.createOscillator();
    const pGain = ctx.createGain();
    ping.type = 'triangle';
    const basePitch = (BUMPER_FALLBACK_PITCHES[id] ?? 560) * (1 + clamp(tier, 0, 3) * 0.06);
    ping.frequency.setValueAtTime(basePitch, now);
    ping.frequency.exponentialRampToValueAtTime(basePitch * 1.18, now + 0.06);
    pGain.gain.setValueAtTime(0.14, now);
    pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    ping.connect(pGain).connect(out);
    ping.start(now);
    ping.stop(now + 0.125);
  }

  private playSlingshotFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(115, now + 0.065);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1400;

    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(filter).connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  private playSpringRatchetFallback(charge: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(480 + charge * 420, now);
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.018);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.02);
  }

  private playPlungerReleaseFallback(charge: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const startF = 110 + charge * 90;
    osc.frequency.setValueAtTime(startF, now);
    osc.frequency.exponentialRampToValueAtTime(startF * 2.4, now + 0.09);
    osc.frequency.exponentialRampToValueAtTime(startF * 0.85, now + 0.22);

    gain.gain.setValueAtTime(0.16 + charge * 0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  private playSpinnerTickFallback(angularVel: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastSpinnerFallbackMs < 18) return;
    this.lastSpinnerFallbackMs = nowMs;

    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const pitch = Math.min(2600, 1150 + angularVel * 14);
    osc.frequency.setValueAtTime(pitch, now);
    osc.frequency.exponentialRampToValueAtTime(pitch * 0.65, now + 0.018);

    gain.gain.setValueAtTime(0.075, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.024);
  }

  private playDropTargetFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.065);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  private playBankResetFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.07);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  private playStandupFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1180, now + 0.07);
    gain.gain.setValueAtTime(0.13, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  private playRolloverChimeFallback(freq: number): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.115);
  }

  private playRampWhooshFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(920, now + 0.24);
    gain.gain.setValueAtTime(0.1, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.28);
  }

  private playBonusArpeggio(notes: readonly number[]): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const base = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    for (let idx = 0; idx < notes.length; idx++) {
      const start = base + idx * 0.062;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(notes[idx], start);
      gain.gain.setValueAtTime(0.12, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.18);
      osc.connect(gain).connect(out);
      osc.start(start);
      osc.stop(start + 0.19);
    }
  }

  private playDrainFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.26);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.3);
  }

  public playNudge(isTilt = false): void {
    if (this.disposed || !this.activeForPlayer) return;
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isTilt ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime(isTilt ? 140 : 96, now);
    osc.frequency.exponentialRampToValueAtTime(isTilt ? 44 : 38, now + (isTilt ? 0.28 : 0.09));
    gain.gain.setValueAtTime(isTilt ? 0.24 : 0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isTilt ? 0.3 : 0.1));
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + (isTilt ? 0.32 : 0.11));
  }

  private playBallServeFallback(): void {
    const ctx = this.getReadyCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const out = this.getOutputBus(ctx);

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.08);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain).connect(out);
    osc.start(now);
    osc.stop(now + 0.11);
  }
}
