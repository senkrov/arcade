import type { BatmanPhysicsEvent } from '../physics/batmanTypes';
import { SharedAudioContextManager } from './AudioContextManager';

export { SharedAudioContextManager };

export type BatmanAudioProfileId = 'original_rom' | 'movie_ost';

export type BatmanAudioEventKey =
  | 'main_theme'
  | 'multiball_theme'
  | 'joker_mode'
  | 'jackpot'
  | 'skill_shot'
  | 'batcave_ramp'
  | 'museum_open'
  | 'joker_callout'
  | 'batman_callout'
  | 'bumper'
  | 'slingshot'
  | 'flipper'
  | 'plunger'
  | 'drain'
  | 'attract';

interface AudioManifest {
  profile: BatmanAudioProfileId;
  label: string;
  totalFiles: number;
  events: Partial<Record<BatmanAudioEventKey, string[]>>;
}

interface ProfileRuntime {
  id: BatmanAudioProfileId;
  label: string;
  manifest: AudioManifest | null;
  hasFiles: boolean;
}

const PROFILES_META: Array<{ id: BatmanAudioProfileId; label: string }> = [
  { id: 'original_rom', label: '1991 ROM' },
  { id: 'movie_ost', label: '1989 OST' },
];

// Iconic dark gothic minor bass/lead motif for the built-in procedural fallback soundtrack
const GOTHIC_MAIN_NOTES = [
  110.0, 110.0, 130.81, 146.83, 138.59, 130.81, 98.0, 110.0,
  110.0, 110.0, 146.83, 164.81, 155.56, 146.83, 130.81, 123.47,
];
const GOTHIC_MULTIBALL_NOTES = [
  146.83, 174.61, 220.0, 207.65, 174.61, 220.0, 261.63, 246.94,
  146.83, 174.61, 220.0, 293.66, 261.63, 220.0, 196.0, 174.61,
];

/**
 * Dual-Profile Event-Driven Audio Engine for Machine #2 — Data East Batman (1991).
 * - Automatically detects drop-in PinSound / Altsound 2.0 packs in:
 *     /public/assets/audio/batman/original_rom/manifest.json
 *     /public/assets/audio/batman/movie_ost/manifest.json
 * - Supports seamless runtime toggling (`T` key at Batman machine) between profiles.
 * - Includes punchy built-in Web Audio procedural gothic dark-synth background loops +
 *   tactile mechanical solenoid / Turbo Bumper / Batcave / Museum / Joker SFX fallbacks
 *   so the machine sounds great out of the box with zero external files required.
 */
export class BatmanAudioEngine {
  private readonly contextManager: SharedAudioContextManager;
  private readonly ownsContextManager: boolean;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private disposed = false;

  private readonly profiles: Record<BatmanAudioProfileId, ProfileRuntime> = {
    original_rom: { id: 'original_rom', label: '1991 ROM', manifest: null, hasFiles: false },
    movie_ost: { id: 'movie_ost', label: '1989 OST', manifest: null, hasFiles: false },
  };
  private activeProfileId: BatmanAudioProfileId = 'original_rom';
  private userSelectedProfile = false;
  private activeMusicKey: 'none' | 'main_theme' | 'multiball_theme' | 'joker_mode' = 'none';
  private activeMusicAudio: HTMLAudioElement | null = null;
  private readonly bufferCache = new Map<string, AudioBuffer>();
  private readonly pendingLoads = new Map<string, Promise<AudioBuffer | null>>();
  private readonly chordTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly activeSources = new Set<AudioBufferSourceNode>();

  private synthStepTimer = 0;
  private synthStepIndex = 0;
  private lastPlungerStep = 0;
  private activeForPlayer = false;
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
      this.applyMuteState(muted);
    });
  }

  private applyMuteState(muted: boolean): void {
    if (this.masterGain) {
      this.masterGain.gain.value = muted ? 0 : 0.56;
    }
    if (this.activeMusicAudio) {
      this.activeMusicAudio.muted = muted;
      this.activeMusicAudio.volume = muted ? 0 : 0.34;
    }
  }

  public async loadManifests(): Promise<void> {
    if (this.disposed) return;

    await Promise.all(
      PROFILES_META.map(async ({ id }) => {
        try {
          const res = await fetch(`/assets/audio/batman/${id}/manifest.json`, { cache: 'no-cache' });
          if (!res.ok || this.disposed) return;
          const data = (await res.json()) as AudioManifest;
          if (this.disposed) return;
          this.profiles[id].manifest = data;
          this.profiles[id].hasFiles = (data.totalFiles ?? 0) > 0;
        } catch {
          // Missing manifest simply falls back cleanly to built-in gothic synth
        }
      }),
    );

    if (this.disposed) return;

    // Auto-select whichever pack is populated (preferring 1991 ROM if both are present),
    // unless the user already manually toggled their preferred audio profile.
    if (!this.userSelectedProfile) {
      if (this.profiles.original_rom.hasFiles) {
        this.activeProfileId = 'original_rom';
      } else if (this.profiles.movie_ost.hasFiles) {
        this.activeProfileId = 'movie_ost';
      }
    }

    // If the player is already playing and the active profile now has external music tracks, promote cleanly
    if (this.activeForPlayer && this.activeMusicKey !== 'none' && !this.activeMusicAudio) {
      const mode = this.activeMusicKey;
      this.activeMusicKey = 'none';
      this.setMusicMode(mode);
    }
  }

  public getActiveProfileLabel(): string {
    return this.profiles[this.activeProfileId].label;
  }

  /** Toggle cleanly between 1991 Original ROM & 1989 Movie OST (returns DMD banner label) */
  public toggleProfile(): string {
    if (this.disposed) return this.profiles[this.activeProfileId].label;
    this.userSelectedProfile = true;
    this.activeProfileId = this.activeProfileId === 'original_rom' ? 'movie_ost' : 'original_rom';
    const currentMode = this.activeMusicKey;
    this.stopMusic();
    if (this.activeForPlayer && currentMode !== 'none') {
      this.setMusicMode(currentMode);
    }
    return this.profiles[this.activeProfileId].label;
  }

  private stopScheduledAndActiveSfx(): void {
    for (const timerId of this.chordTimers) {
      clearTimeout(timerId);
    }
    this.chordTimers.clear();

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
  }

  public setActiveForPlayer(active: boolean): void {
    if (this.disposed) return;
    this.activeForPlayer = active;
    if (!active) {
      this.stopMusic();
      this.stopScheduledAndActiveSfx();
    }
  }

  public unlock(): void {
    if (this.disposed || this.contextManager.isDisposed()) return;
    const ctx = this.contextManager.unlock();
    if (!ctx) return;
    this.ensureAudioGraph(ctx);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeForPlayer = false;
    if (this.unsubscribeMute) {
      this.unsubscribeMute();
      this.unsubscribeMute = null;
    }

    for (const timerId of this.chordTimers) {
      clearTimeout(timerId);
    }
    this.chordTimers.clear();

    this.activeMusicKey = 'none';
    this.releaseActiveMusicAudio();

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

    if (this.musicGain && typeof this.musicGain.disconnect === 'function') {
      try {
        this.musicGain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    if (this.masterGain && typeof this.masterGain.disconnect === 'function') {
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.musicGain = null;
    this.masterGain = null;

    this.bufferCache.clear();
    this.pendingLoads.clear();

    if (this.ownsContextManager) {
      void this.contextManager.dispose();
    }
  }

  private ensureAudioGraph(ctx: AudioContext): void {
    if (this.masterGain && this.musicGain) return;

    this.masterGain = ctx.createGain();
    this.masterGain.gain.value = this.contextManager.isMuted() ? 0 : 0.56;
    this.masterGain.connect(ctx.destination);

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0.24;
    this.musicGain.connect(this.masterGain);

    this.contextManager.getNoiseBuffer(0.25);
  }

  private getContextWithGraph(): AudioContext | null {
    if (this.disposed || this.contextManager.isDisposed()) return null;
    const ctx = this.contextManager.getContext();
    if (!ctx) return null;
    this.ensureAudioGraph(ctx);
    return ctx;
  }

  private releaseActiveMusicAudio(): void {
    const audio = this.activeMusicAudio;
    if (!audio) return;
    this.activeMusicAudio = null;
    try {
      audio.pause();
      if (typeof audio.removeAttribute === 'function') {
        audio.removeAttribute('src');
      } else {
        audio.src = '';
      }
      if (typeof audio.load === 'function') {
        audio.load();
      }
    } catch {
      // Ignore media teardown errors in headless environments
    }
  }

  private getPool(event: BatmanAudioEventKey): string[] {
    const profile = this.profiles[this.activeProfileId];
    const list = profile.manifest?.events?.[event];
    return Array.isArray(list) ? list : [];
  }

  private startBufferSource(ctx: AudioContext, buffer: AudioBuffer, volume: number): void {
    if (!this.masterGain) return;
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.buffer = buffer;
    src.connect(gain);
    gain.connect(this.masterGain);
    this.activeSources.add(src);
    src.onended = () => {
      this.activeSources.delete(src);
    };
    src.start();
  }

  private tryPlayExternalSfx(event: BatmanAudioEventKey, volume = 0.72): boolean {
    if (this.disposed || this.contextManager.isDisposed()) return false;
    const pool = this.getPool(event);
    const ctx = this.getContextWithGraph();
    if (pool.length === 0 || !ctx || !this.masterGain) return false;

    const url = pool[Math.floor(Math.random() * pool.length)];
    const cached = this.bufferCache.get(url);
    if (cached) {
      this.startBufferSource(ctx, cached, volume);
      return true;
    }

    // Deduplicated async decode & play for first hit
    let loadPromise = this.pendingLoads.get(url);
    if (!loadPromise) {
      loadPromise = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((ab) => {
          const activeCtx = this.getContextWithGraph();
          if (!ab || !activeCtx) return null;
          return activeCtx.decodeAudioData(ab);
        })
        .then((buf) => {
          if (!buf || this.disposed) return null;
          this.bufferCache.set(url, buf);
          return buf;
        })
        .catch(() => null)
        .finally(() => {
          this.pendingLoads.delete(url);
        });
      this.pendingLoads.set(url, loadPromise);
    }

    void loadPromise.then((buf) => {
      const activeCtx = this.getContextWithGraph();
      if (!buf || !activeCtx || !this.masterGain || this.disposed || !this.activeForPlayer) return;
      this.startBufferSource(activeCtx, buf, volume);
    });
    return true;
  }

  public setMusicMode(mode: 'none' | 'main_theme' | 'multiball_theme' | 'joker_mode'): void {
    if (this.disposed) return;
    if (mode !== 'none' && !this.activeForPlayer) {
      this.stopMusic();
      return;
    }
    if (mode === this.activeMusicKey) return;
    this.activeMusicKey = mode;

    this.releaseActiveMusicAudio();
    if (mode === 'none') return;

    const pool = this.getPool(mode);
    if (pool.length > 0 && typeof Audio !== 'undefined') {
      const url = pool[Math.floor(Math.random() * pool.length)];
      const audio = new Audio(url);
      audio.loop = true;
      const muted = this.contextManager.isMuted();
      audio.muted = muted;
      audio.volume = muted ? 0 : 0.34;
      this.activeMusicAudio = audio;
      void audio.play().catch(() => {
        // Release failed audio element so procedural gothic synth fallback activates cleanly!
        if (this.activeMusicAudio === audio) {
          this.releaseActiveMusicAudio();
        }
      });
    }
  }

  public stopMusic(): void {
    this.activeMusicKey = 'none';
    this.releaseActiveMusicAudio();
  }

  /** Step procedural gothic dark-synth background music when playing without external MP3/OGG pack */
  public update(dt: number, isPlaying: boolean, isMultiball: boolean, isJokerMode: boolean): void {
    if (this.disposed || this.contextManager.isDisposed()) return;

    if (!this.activeForPlayer || !isPlaying) {
      if (this.activeMusicKey !== 'none') this.stopMusic();
      return;
    }

    const desiredMode: 'main_theme' | 'multiball_theme' | 'joker_mode' = isJokerMode
      ? 'joker_mode'
      : isMultiball
        ? 'multiball_theme'
        : 'main_theme';
    if (this.activeMusicKey !== desiredMode) {
      this.setMusicMode(desiredMode);
    }

    const ctx = this.getContextWithGraph();
    // If external audio pack is playing, skip procedural synth loop
    if (this.activeMusicAudio || !ctx || !this.musicGain || ctx.state !== 'running') {
      return;
    }

    const stepSec = desiredMode === 'multiball_theme' ? 0.165 : desiredMode === 'joker_mode' ? 0.18 : 0.22;
    this.synthStepTimer += dt;
    if (this.synthStepTimer < stepSec) return;
    this.synthStepTimer -= stepSec;

    const notes = desiredMode === 'multiball_theme' ? GOTHIC_MULTIBALL_NOTES : GOTHIC_MAIN_NOTES;
    const baseFreq = notes[this.synthStepIndex % notes.length];
    this.synthStepIndex += 1;

    // 1989 OST profile uses deeper brassy sawtooth; 1991 ROM profile uses punchier FM-style square!
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    const isOst = this.activeProfileId === 'movie_ost';
    osc.type = isOst ? 'sawtooth' : 'square';
    osc.frequency.setValueAtTime(
      desiredMode === 'joker_mode' ? baseFreq * 1.189 : baseFreq,
      now,
    );

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(isOst ? 560 : 780, now);
    filter.frequency.exponentialRampToValueAtTime(220, now + stepSec * 0.9);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(isOst ? 0.18 : 0.14, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + stepSec * 0.92);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);
    osc.start(now);
    osc.stop(now + stepSec);
  }

  public updatePlungerPull(charge: number): void {
    if (this.disposed || !this.activeForPlayer) return;
    const step = Math.floor(charge * 8);
    if (step > this.lastPlungerStep) {
      this.playTone(170 + step * 26, 0.028, 'triangle', 0.12);
    }
    this.lastPlungerStep = step;
  }

  public playFlipperClack(up: boolean): void {
    if (this.disposed || !this.activeForPlayer) return;
    if (up && this.tryPlayExternalSfx('flipper', 0.55)) return;
    this.playNoiseBurst(up ? 1450 : 880, up ? 0.036 : 0.022, up ? 0.34 : 0.14);
    this.playTone(up ? 132 : 84, up ? 0.044 : 0.028, 'triangle', up ? 0.28 : 0.14);
  }

  public playBallServe(): void {
    if (this.disposed || !this.activeForPlayer) return;
    this.playNoiseBurst(760, 0.055, 0.24);
    this.playTone(145, 0.07, 'sine', 0.22, 235);
  }

  public handleEvent(evt: BatmanPhysicsEvent): void {
    if (this.disposed || !this.activeForPlayer) return;
    this.unlock();

    switch (evt.type) {
      case 'flipper_activated':
        this.playFlipperClack(true);
        break;
      case 'ball_launched':
        if (!this.tryPlayExternalSfx('plunger', 0.65)) {
          this.playNoiseBurst(1600, 0.055, 0.28);
          this.playTone(115, 0.15, 'sawtooth', 0.24, 340);
        }
        break;
      case 'bumper_hit':
        if (!this.tryPlayExternalSfx('bumper', 0.65)) {
          const base = evt.isSuper ? 720 : 480;
          this.playTone(140, 0.06, 'sine', 0.32, 62);
          this.playTone(base, 0.08, 'square', evt.isSuper ? 0.24 : 0.16, base * 1.25);
        }
        break;
      case 'slingshot_hit':
        if (!this.tryPlayExternalSfx('slingshot', 0.6)) {
          this.playNoiseBurst(1800, 0.04, 0.26);
          this.playTone(230, 0.055, 'sawtooth', 0.22, 110);
        }
        break;
      case 'museum_letter_hit':
        this.playNoiseBurst(1200, 0.045, 0.24);
        this.playTone(330 + evt.letterIndex * 55, 0.1, 'square', 0.2);
        break;
      case 'museum_wall_dropped':
        if (!this.tryPlayExternalSfx('museum_open', 0.8)) {
          this.playChord([220, 261.63, 329.63, 440], 0.12);
        }
        this.tryPlayExternalSfx('batman_callout', 0.82);
        break;
      case 'multiball_started':
        if (!this.tryPlayExternalSfx('jackpot', 0.85)) {
          this.playChord([220, 277.18, 329.63, 440, 554.37], 0.11);
        }
        break;
      case 'batcave_ramp_entered':
        if (!this.tryPlayExternalSfx('batcave_ramp', 0.72)) {
          this.playTone(240, 0.24, 'sawtooth', 0.18, 760);
        }
        break;
      case 'batcave_ramp_completed':
        if (evt.award === 'MUSEUM_JACKPOT' || evt.award === 'VICTORY_LAP') {
          if (!this.tryPlayExternalSfx('jackpot', 0.88)) {
            this.playChord([329.63, 440, 523.25, 659.25, 880], 0.1);
          }
        } else if (!this.tryPlayExternalSfx('batcave_ramp', 0.76)) {
          this.playChord([293.66, 369.99, 440, 587.33], 0.09);
        }
        break;
      case 'joker_hole_hit':
        if (!this.tryPlayExternalSfx('joker_callout', 0.84)) {
          // Wicked synthetic Joker laugh arpeggio!
          this.playChord([587.33, 554.37, 523.25, 493.88, 659.25], 0.065);
        }
        break;
      case 'skill_shot_awarded':
        if (!this.tryPlayExternalSfx('skill_shot', 0.82)) {
          this.playChord([440, 554.37, 659.25, 880], 0.085);
        }
        break;
      case 'mystery_award':
      case 'standup_bank_cleared':
      case 'top_lanes_cleared':
        this.playChord([392, 493.88, 587.33, 783.99], 0.08);
        break;
      case 'rollover_hit':
      case 'standup_hit':
        this.playTone(620, 0.065, 'triangle', 0.16, 780);
        break;
      case 'ball_saved':
        this.playChord([330, 440, 659.25], 0.08);
        break;
      case 'ball_drained':
        if (evt.remainingActiveBalls === 0 && !this.tryPlayExternalSfx('drain', 0.75)) {
          this.playTone(210, 0.34, 'sawtooth', 0.24, 68);
        }
        break;
      default:
        break;
    }
  }

  private playTone(
    freq: number,
    durSec: number,
    type: OscillatorType,
    vol: number,
    endFreq?: number,
  ): void {
    const ctx = this.getContextWithGraph();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(25, endFreq), now + durSec);
    }
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(vol, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + durSec + 0.01);
  }

  private playNoiseBurst(filterHz: number, durSec: number, vol: number): void {
    const ctx = this.getContextWithGraph();
    const noiseBuffer = this.contextManager.getNoiseBuffer(0.25);
    if (!ctx || !this.masterGain || !noiseBuffer || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filt = ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(filterHz, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durSec);
    src.connect(filt);
    filt.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + durSec + 0.01);
  }

  public playNudge(isTilt = false): void {
    if (this.disposed || !this.activeForPlayer) return;
    this.playTone(
      isTilt ? 132 : 92,
      isTilt ? 0.28 : 0.09,
      isTilt ? 'sawtooth' : 'triangle',
      isTilt ? 0.24 : 0.18,
      isTilt ? 42 : 36,
    );
  }

  private playChord(freqs: readonly number[], stepSec: number): void {
    if (this.disposed || !this.activeForPlayer) return;
    const ctx = this.getContextWithGraph();
    if (!ctx || !this.masterGain || ctx.state !== 'running') return;
    for (let idx = 0; idx < freqs.length; idx++) {
      const f = freqs[idx];
      const timerId = setTimeout(() => {
        this.chordTimers.delete(timerId);
        if (this.disposed || !this.activeForPlayer || this.contextManager.isDisposed()) return;
        this.playTone(f, 0.14, 'square', 0.16);
      }, idx * stepSec * 1000);
      this.chordTimers.add(timerId);
    }
  }
}
