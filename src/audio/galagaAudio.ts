import type { SharedAudioContextManager } from './AudioContextManager';
import type { GalagaAudioEvent } from '../arcade/galaga/galagaSpec';
import type { AnyMachineEvent } from '../machines/types';
import type { MachineAudioPort } from '../mountApp';

interface NoteStep {
  readonly delayMs: number;
  readonly freq: number;
  readonly durSec: number;
  readonly type?: OscillatorType;
  readonly gain?: number;
  readonly slideToFreq?: number;
}

/**
 * Dedicated Procedural Retro 1981 Galaga Web Audio Synthesizer routed strictly through
 * `SharedAudioContextManager` (100% mute-aware, iOS/Android first-tap unlock, zero audio files,
 * and leak-free `dispose()` canceling all scheduled timers and active voices).
 */
export class GalagaAudioEngine implements MachineAudioPort {
  private readonly audioManager: SharedAudioContextManager;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly activeNodes = new Set<{ stop: () => void; disconnect: () => void }>();
  private masterGain: GainNode | null = null;
  private masterGainCtx: AudioContext | null = null;
  private unsubscribeMute: (() => void) | null = null;
  private activeForPlayer = false;
  private disposed = false;

  constructor(audioManager: SharedAudioContextManager) {
    this.audioManager = audioManager;
    this.unsubscribeMute = this.audioManager.onMuteChange((muted) => {
      if (muted) {
        this.clearPendingTimers();
      }
      if (this.masterGain && this.masterGainCtx) {
        this.masterGain.gain.setValueAtTime(muted ? 0 : 0.9, this.masterGainCtx.currentTime);
      }
    });
  }

  public unlock(): void {
    if (this.disposed) return;
    this.audioManager.unlock();
  }

  public setActiveForPlayer(active: boolean): void {
    this.activeForPlayer = Boolean(active);
    if (!this.activeForPlayer) {
      this.clearPendingTimers();
    }
  }

  public onRunStarted(): void {
    if (this.disposed || !this.activeForPlayer) return;
    this.playCoinInsertAndStart();
  }

  public handleEvent(event: AnyMachineEvent): void {
    if (this.disposed || !this.activeForPlayer) return;
    const evt = event as Partial<GalagaAudioEvent>;
    if (evt.source !== 'arcade_crt' || !evt.type) return;

    switch (evt.type) {
      case 'stage_start':
        this.playStageStartFanfare();
        break;
      case 'player_fire':
        this.playPlayerFire(Boolean(evt.dual));
        break;
      case 'enemy_hit':
        this.playEnemyPop();
        break;
      case 'boss_shield_hit':
        this.playBossShieldPing();
        break;
      case 'boss_kill':
        this.playBossKillCrunch();
        break;
      case 'tractor_beam_start':
        this.playTractorBeamPulse(true);
        break;
      case 'tractor_beam_tick':
        this.playTractorBeamPulse(false);
        break;
      case 'ship_captured':
        this.playShipCapturedFanfare();
        break;
      case 'fighter_rescued':
        this.playFighterRescuedFanfare();
        break;
      case 'captured_ship_destroyed':
        this.playCapturedShipDestroyed();
        break;
      case 'player_explosion':
        this.playPlayerExplosion();
        break;
      case 'challenging_intro':
        this.playChallengingIntro();
        break;
      case 'challenging_tally_blip':
        this.playTone(980, 0.032, 'square', 0.08, 1280);
        break;
      case 'challenging_perfect':
        this.playChallengingPerfectFanfare();
        break;
      case 'extra_life':
        this.playExtraLifeJingle();
        break;
      case 'game_over':
        this.playGameOverCadence();
        break;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeForPlayer = false;
    this.clearPendingTimers();
    if (this.unsubscribeMute) {
      this.unsubscribeMute();
      this.unsubscribeMute = null;
    }
    for (const node of this.activeNodes) {
      try {
        node.stop();
      } catch {
        // Ignore already-stopped AudioScheduledSourceNode
      }
      try {
        node.disconnect();
      } catch {
        // Ignore disconnect errors
      }
    }
    this.activeNodes.clear();
    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignore disconnect errors
      }
      this.masterGain = null;
      this.masterGainCtx = null;
    }
  }

  private clearPendingTimers(): void {
    for (const id of this.pendingTimers) {
      clearTimeout(id);
    }
    this.pendingTimers.clear();
  }

  private getReadyDestination(): { ctx: AudioContext; dest: AudioNode } | null {
    if (this.disposed || this.audioManager.isMuted()) return null;
    const ctx = this.audioManager.getReadyContext();
    if (!ctx) return null;
    if (!this.masterGain || this.masterGainCtx !== ctx) {
      if (this.masterGain) {
        try {
          this.masterGain.disconnect();
        } catch {
          // Ignore disconnect errors on previous context
        }
      }
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.9;
      this.masterGain.connect(ctx.destination);
      this.masterGainCtx = ctx;
    }
    return { ctx, dest: this.masterGain };
  }

  private playTone(
    freq: number,
    durSec: number,
    type: OscillatorType = 'square',
    gainLevel = 0.11,
    slideToFreq?: number,
  ): void {
    const audio = this.getReadyDestination();
    if (!audio) return;
    const { ctx, dest } = audio;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, freq), now);
    if (slideToFreq !== undefined && slideToFreq > 20) {
      osc.frequency.exponentialRampToValueAtTime(slideToFreq, now + durSec);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainLevel, now + Math.min(0.008, durSec * 0.2));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    osc.connect(gain);
    gain.connect(dest);

    const tracked = {
      stop: () => {
        osc.onended = null;
        osc.stop();
      },
      disconnect: () => {
        osc.disconnect();
        gain.disconnect();
      },
    };
    this.activeNodes.add(tracked);
    osc.onended = () => {
      this.activeNodes.delete(tracked);
      tracked.disconnect();
    };
    osc.start(now);
    osc.stop(now + durSec + 0.015);
  }

  private playNoiseBurst(durSec: number, filterFreq: number, gainLevel: number): void {
    const audio = this.getReadyDestination();
    if (!audio) return;
    const { ctx, dest } = audio;
    const buf = this.audioManager.getNoiseBuffer(Math.max(0.12, durSec));
    if (!buf) return;
    const now = ctx.currentTime;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(90, filterFreq * 0.22), now + durSec);
    filter.Q.value = 1.2;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainLevel, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durSec);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    const tracked = {
      stop: () => {
        src.onended = null;
        src.stop();
      },
      disconnect: () => {
        src.disconnect();
        filter.disconnect();
        gain.disconnect();
      },
    };
    this.activeNodes.add(tracked);
    src.onended = () => {
      this.activeNodes.delete(tracked);
      tracked.disconnect();
    };
    src.start(now);
    src.stop(now + durSec + 0.02);
  }

  private playSequence(steps: readonly NoteStep[]): void {
    if (this.disposed || !this.activeForPlayer) return;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step.delayMs <= 0) {
        this.playTone(step.freq, step.durSec, step.type ?? 'square', step.gain ?? 0.1, step.slideToFreq);
      } else {
        const tid = setTimeout(() => {
          this.pendingTimers.delete(tid);
          if (this.disposed || !this.activeForPlayer) return;
          this.playTone(step.freq, step.durSec, step.type ?? 'square', step.gain ?? 0.1, step.slideToFreq);
        }, step.delayMs);
        this.pendingTimers.add(tid);
      }
    }
  }

  private playPlayerFire(dual: boolean): void {
    this.playTone(dual ? 1520 : 1380, 0.068, 'square', 0.095, 310);
    if (dual) {
      this.playTone(1140, 0.068, 'triangle', 0.07, 260);
    }
  }

  private playEnemyPop(): void {
    this.playTone(540, 0.075, 'square', 0.10, 155);
    this.playNoiseBurst(0.075, 1650, 0.09);
  }

  private playBossShieldPing(): void {
    // Unmistakable high metallic resonant armor-crack ping (green -> purple!)
    this.playSequence([
      { delayMs: 0, freq: 880, durSec: 0.055, type: 'square', gain: 0.11, slideToFreq: 1320 },
      { delayMs: 42, freq: 1480, durSec: 0.085, type: 'triangle', gain: 0.11, slideToFreq: 1760 },
    ]);
  }

  private playBossKillCrunch(): void {
    this.playTone(340, 0.22, 'sawtooth', 0.12, 78);
    this.playNoiseBurst(0.24, 980, 0.14);
    this.playSequence([
      { delayMs: 65, freq: 660, durSec: 0.06, type: 'square', gain: 0.08, slideToFreq: 240 },
    ]);
  }

  private playTractorBeamPulse(initial: boolean): void {
    // Classic warbling dual-harmonic tractor beam sweep!
    this.playTone(initial ? 360 : 420, 0.21, 'sine', 0.11, initial ? 720 : 620);
    this.playTone(initial ? 540 : 630, 0.21, 'triangle', 0.075, initial ? 320 : 380);
  }

  private playShipCapturedFanfare(): void {
    this.playSequence([
      { delayMs: 0, freq: 784, durSec: 0.12, type: 'square', gain: 0.11 },
      { delayMs: 115, freq: 659, durSec: 0.12, type: 'square', gain: 0.11 },
      { delayMs: 230, freq: 523, durSec: 0.12, type: 'square', gain: 0.11 },
      { delayMs: 345, freq: 440, durSec: 0.18, type: 'sawtooth', gain: 0.11, slideToFreq: 311 },
    ]);
  }

  private playFighterRescuedFanfare(): void {
    // Triumphant ascending Dual Fighter rescue motif!
    this.playSequence([
      { delayMs: 0, freq: 523.25, durSec: 0.09, type: 'square', gain: 0.11 },
      { delayMs: 90, freq: 659.25, durSec: 0.09, type: 'square', gain: 0.11 },
      { delayMs: 180, freq: 783.99, durSec: 0.09, type: 'square', gain: 0.11 },
      { delayMs: 270, freq: 1046.5, durSec: 0.16, type: 'square', gain: 0.12 },
      { delayMs: 430, freq: 880, durSec: 0.09, type: 'square', gain: 0.11 },
      { delayMs: 520, freq: 1046.5, durSec: 0.26, type: 'triangle', gain: 0.13 },
    ]);
  }

  private playCapturedShipDestroyed(): void {
    this.playNoiseBurst(0.26, 760, 0.14);
    this.playSequence([
      { delayMs: 0, freq: 440, durSec: 0.12, type: 'sawtooth', gain: 0.10, slideToFreq: 260 },
      { delayMs: 130, freq: 260, durSec: 0.22, type: 'sawtooth', gain: 0.10, slideToFreq: 130 },
    ]);
  }

  private playPlayerExplosion(): void {
    this.playNoiseBurst(0.42, 620, 0.18);
    this.playTone(185, 0.36, 'sawtooth', 0.13, 46);
  }

  private playCoinInsertAndStart(): void {
    // Classic 1981 Namco metallic coin-drop double chime (B5 -> E6) followed by Stage 1 start fanfare
    this.playSequence([
      { delayMs: 0, freq: 987.77, durSec: 0.065, type: 'square', gain: 0.11 },
      { delayMs: 65, freq: 1318.51, durSec: 0.14, type: 'square', gain: 0.115 },
      { delayMs: 220, freq: 392, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 315, freq: 523.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 410, freq: 659.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 505, freq: 783.99, durSec: 0.14, type: 'square', gain: 0.105 },
      { delayMs: 660, freq: 659.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 760, freq: 1046.5, durSec: 0.24, type: 'triangle', gain: 0.115 },
    ]);
  }

  private playStageStartFanfare(): void {
    // Iconic upbeat retro arcade start fanfare
    this.playSequence([
      { delayMs: 0, freq: 392, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 95, freq: 523.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 190, freq: 659.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 285, freq: 783.99, durSec: 0.14, type: 'square', gain: 0.105 },
      { delayMs: 440, freq: 659.25, durSec: 0.09, type: 'square', gain: 0.095 },
      { delayMs: 540, freq: 1046.5, durSec: 0.24, type: 'triangle', gain: 0.115 },
    ]);
  }

  private playChallengingIntro(): void {
    this.playSequence([
      { delayMs: 0, freq: 587.33, durSec: 0.08, type: 'square', gain: 0.10 },
      { delayMs: 85, freq: 783.99, durSec: 0.08, type: 'square', gain: 0.10 },
      { delayMs: 170, freq: 880, durSec: 0.08, type: 'square', gain: 0.10 },
      { delayMs: 255, freq: 987.77, durSec: 0.08, type: 'square', gain: 0.10 },
      { delayMs: 340, freq: 1174.66, durSec: 0.24, type: 'square', gain: 0.11 },
    ]);
  }

  private playChallengingPerfectFanfare(): void {
    this.playSequence([
      { delayMs: 0, freq: 783.99, durSec: 0.08, type: 'square', gain: 0.11 },
      { delayMs: 80, freq: 987.77, durSec: 0.08, type: 'square', gain: 0.11 },
      { delayMs: 160, freq: 1174.66, durSec: 0.08, type: 'square', gain: 0.11 },
      { delayMs: 240, freq: 1567.98, durSec: 0.16, type: 'square', gain: 0.12 },
      { delayMs: 410, freq: 1318.51, durSec: 0.09, type: 'triangle', gain: 0.11 },
      { delayMs: 505, freq: 1567.98, durSec: 0.30, type: 'square', gain: 0.12 },
    ]);
  }

  private playExtraLifeJingle(): void {
    this.playSequence([
      { delayMs: 0, freq: 659.25, durSec: 0.07, type: 'square', gain: 0.10 },
      { delayMs: 75, freq: 783.99, durSec: 0.07, type: 'square', gain: 0.10 },
      { delayMs: 150, freq: 1318.51, durSec: 0.08, type: 'square', gain: 0.105 },
      { delayMs: 235, freq: 1046.5, durSec: 0.08, type: 'square', gain: 0.105 },
      { delayMs: 320, freq: 1174.66, durSec: 0.08, type: 'square', gain: 0.105 },
      { delayMs: 405, freq: 1567.98, durSec: 0.22, type: 'square', gain: 0.11 },
    ]);
  }

  private playGameOverCadence(): void {
    this.playSequence([
      { delayMs: 0, freq: 523.25, durSec: 0.15, type: 'triangle', gain: 0.11 },
      { delayMs: 160, freq: 493.88, durSec: 0.15, type: 'triangle', gain: 0.11 },
      { delayMs: 320, freq: 466.16, durSec: 0.15, type: 'triangle', gain: 0.11 },
      { delayMs: 480, freq: 392.0, durSec: 0.34, type: 'sawtooth', gain: 0.10, slideToFreq: 261.63 },
    ]);
  }
}
