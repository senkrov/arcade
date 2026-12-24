import type { VideoPokerAudioEvent, WinFanfareTier } from '../arcade/videoPoker/types';
import type { AnyMachineEvent } from '../machines/types';
import type { MachineAudioPort } from '../mountApp';
import type { SharedAudioContextManager } from './AudioContextManager';

interface NoteStep {
  readonly delayMs: number;
  readonly freq: number;
  readonly durSec: number;
  readonly type?: OscillatorType;
  readonly gain?: number;
  readonly slideToFreq?: number;
}

const BET_COIN_FREQS = [659.25, 739.99, 830.61, 987.77, 1318.51] as const;

/**
 * Procedural Retro Casino Video Poker Web Audio Synthesizer routed strictly through
 * `SharedAudioContextManager` (mute-aware, first-gesture unlock, zero external audio files,
 * and zero-leak `dispose()`).
 */
export class VideoPokerAudioEngine implements MachineAudioPort {
  private readonly audioManager: SharedAudioContextManager;
  private readonly pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly activeNodes = new Set<{ stop: () => void; disconnect: () => void }>();
  private masterGain: GainNode | null = null;
  private masterGainCtx: AudioContext | null = null;
  private unsubscribeMute: (() => void) | null = null;
  private activeForPlayer = false;
  private disposed = false;
  private lastCreditTickTimeSec = -1;
  private creditTickParity = 0;

  constructor(audioManager: SharedAudioContextManager) {
    this.audioManager = audioManager;
    this.unsubscribeMute = this.audioManager.onMuteChange((muted) => {
      if (muted) {
        this.clearPendingTimers();
      }
      if (this.masterGain && this.masterGainCtx) {
        this.masterGain.gain.setValueAtTime(muted ? 0 : 0.88, this.masterGainCtx.currentTime);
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
    this.playSequence([
      { delayMs: 0, freq: 987.77, durSec: 0.06, type: 'square', gain: 0.09 },
      { delayMs: 55, freq: 1318.51, durSec: 0.08, type: 'square', gain: 0.1 },
      { delayMs: 120, freq: 1567.98, durSec: 0.11, type: 'triangle', gain: 0.11 },
      { delayMs: 195, freq: 1975.53, durSec: 0.16, type: 'triangle', gain: 0.12 },
    ]);
  }

  public handleEvent(event: AnyMachineEvent): void {
    if (this.disposed || !this.activeForPlayer) return;
    const evt = event as Partial<VideoPokerAudioEvent>;
    if (evt.source !== 'arcade_crt' || !evt.type) return;

    switch (evt.type) {
      case 'menu_move':
        this.playTone(880, 0.028, 'square', 0.06, 990);
        break;
      case 'menu_select':
        this.playSequence([
          { delayMs: 0, freq: 1046.5, durSec: 0.055, type: 'square', gain: 0.085 },
          { delayMs: 55, freq: 1567.98, durSec: 0.11, type: 'triangle', gain: 0.1 },
        ]);
        break;
      case 'menu_locked':
        this.playSequence([
          { delayMs: 0, freq: 195, durSec: 0.075, type: 'sawtooth', gain: 0.075 },
          { delayMs: 85, freq: 146.83, durSec: 0.11, type: 'sawtooth', gain: 0.075 },
        ]);
        break;
      case 'bet_coin': {
        const idx = Math.max(0, Math.min(4, (evt.coinCount ?? 1) - 1));
        const baseFreq = BET_COIN_FREQS[idx];
        this.playTone(baseFreq, 0.065, 'square', 0.085, baseFreq * 1.12);
        break;
      }
      case 'max_bet':
        this.playSequence([
          { delayMs: 0, freq: 783.99, durSec: 0.045, type: 'square', gain: 0.085 },
          { delayMs: 42, freq: 987.77, durSec: 0.045, type: 'square', gain: 0.09 },
          { delayMs: 84, freq: 1318.51, durSec: 0.085, type: 'square', gain: 0.1 },
        ]);
        break;
      case 'deal_card': {
        const pitchBump = (evt.cardIndex ?? 0) * 34;
        this.playCardSnap(pitchBump);
        break;
      }
      case 'hold_on':
        this.playSequence([
          { delayMs: 0, freq: 1046.5, durSec: 0.036, type: 'square', gain: 0.075 },
          { delayMs: 34, freq: 1396.91, durSec: 0.055, type: 'square', gain: 0.085 },
        ]);
        break;
      case 'hold_off':
        this.playSequence([
          { delayMs: 0, freq: 1046.5, durSec: 0.034, type: 'square', gain: 0.065 },
          { delayMs: 32, freq: 783.99, durSec: 0.05, type: 'square', gain: 0.065 },
        ]);
        break;
      case 'dealt_winner':
        this.playSequence([
          { delayMs: 0, freq: 1046.5, durSec: 0.06, type: 'triangle', gain: 0.09 },
          { delayMs: 58, freq: 1318.51, durSec: 0.06, type: 'triangle', gain: 0.095 },
          { delayMs: 116, freq: 1567.98, durSec: 0.11, type: 'triangle', gain: 0.105 },
        ]);
        break;
      case 'win_fanfare':
        this.playWinFanfare(evt.fanfareTier ?? 'low');
        break;
      case 'credit_tick':
        this.playCreditTick();
        break;
      case 'lose_hand':
        this.playTone(174.61, 0.075, 'triangle', 0.065, 130.81);
        break;
      case 'cash_out':
        this.playCashOutFanfare();
        break;
      case 'bust_out':
        this.playSequence([
          { delayMs: 0, freq: 392.0, durSec: 0.12, type: 'sawtooth', gain: 0.08 },
          { delayMs: 125, freq: 311.13, durSec: 0.13, type: 'sawtooth', gain: 0.08 },
          { delayMs: 260, freq: 220.0, durSec: 0.24, type: 'sawtooth', gain: 0.085 },
        ]);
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
        // Ignore already-stopped source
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
          // Ignore old context disconnect
        }
      }
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = 0.88;
      this.masterGain.connect(ctx.destination);
      this.masterGainCtx = ctx;
    }
    return { ctx, dest: this.masterGain };
  }

  private playTone(
    freq: number,
    durSec: number,
    type: OscillatorType = 'square',
    gainLevel = 0.09,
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
    gain.gain.linearRampToValueAtTime(gainLevel, now + Math.min(0.007, durSec * 0.2));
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

  private playCardSnap(pitchBumpHz: number): void {
    const audio = this.getReadyDestination();
    if (!audio) return;
    const { ctx, dest } = audio;
    const durSec = 0.042;
    const buf = this.audioManager.getNoiseBuffer(0.12);
    const now = ctx.currentTime;

    if (buf) {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2100 + pitchBumpHz * 3, now);
      filter.Q.value = 1.6;

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.11, now);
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
      src.stop(now + durSec + 0.01);
    }
    this.playTone(540 + pitchBumpHz, 0.024, 'triangle', 0.048, 720 + pitchBumpHz);
  }

  private playCreditTick(): void {
    const audio = this.getReadyDestination();
    if (!audio) return;
    const now = audio.ctx.currentTime;
    if (this.lastCreditTickTimeSec >= 0 && now - this.lastCreditTickTimeSec < 0.044) {
      return;
    }
    this.lastCreditTickTimeSec = now;
    const f = this.creditTickParity % 2 === 0 ? 1567.98 : 1975.53;
    this.creditTickParity += 1;
    this.playTone(f, 0.032, 'square', 0.065);
  }

  private playWinFanfare(tier: WinFanfareTier): void {
    if (tier === 'jackpot') {
      this.playSequence([
        { delayMs: 0, freq: 523.25, durSec: 0.08, type: 'square', gain: 0.1 },
        { delayMs: 75, freq: 659.25, durSec: 0.08, type: 'square', gain: 0.1 },
        { delayMs: 150, freq: 783.99, durSec: 0.08, type: 'square', gain: 0.11 },
        { delayMs: 225, freq: 1046.5, durSec: 0.11, type: 'square', gain: 0.11 },
        { delayMs: 330, freq: 1318.51, durSec: 0.11, type: 'square', gain: 0.12 },
        { delayMs: 435, freq: 1567.98, durSec: 0.12, type: 'square', gain: 0.12 },
        { delayMs: 550, freq: 2093.0, durSec: 0.28, type: 'triangle', gain: 0.14 },
      ]);
    } else if (tier === 'high') {
      this.playSequence([
        { delayMs: 0, freq: 659.25, durSec: 0.075, type: 'square', gain: 0.095 },
        { delayMs: 72, freq: 783.99, durSec: 0.075, type: 'square', gain: 0.1 },
        { delayMs: 144, freq: 1046.5, durSec: 0.09, type: 'square', gain: 0.11 },
        { delayMs: 230, freq: 1318.51, durSec: 0.18, type: 'triangle', gain: 0.12 },
      ]);
    } else if (tier === 'mid') {
      this.playSequence([
        { delayMs: 0, freq: 659.25, durSec: 0.065, type: 'square', gain: 0.085 },
        { delayMs: 65, freq: 880.0, durSec: 0.075, type: 'square', gain: 0.095 },
        { delayMs: 135, freq: 1174.66, durSec: 0.13, type: 'triangle', gain: 0.105 },
      ]);
    } else {
      this.playSequence([
        { delayMs: 0, freq: 783.99, durSec: 0.06, type: 'square', gain: 0.08 },
        { delayMs: 60, freq: 1046.5, durSec: 0.1, type: 'triangle', gain: 0.095 },
      ]);
    }
  }

  private playCashOutFanfare(): void {
    this.playSequence([
      { delayMs: 0, freq: 783.99, durSec: 0.07, type: 'square', gain: 0.095 },
      { delayMs: 68, freq: 987.77, durSec: 0.07, type: 'square', gain: 0.1 },
      { delayMs: 136, freq: 1174.66, durSec: 0.07, type: 'square', gain: 0.105 },
      { delayMs: 204, freq: 1567.98, durSec: 0.16, type: 'triangle', gain: 0.12 },
      { delayMs: 350, freq: 2093.0, durSec: 0.06, type: 'square', gain: 0.08 },
      { delayMs: 420, freq: 2349.32, durSec: 0.14, type: 'triangle', gain: 0.11 },
    ]);
  }

  private playSequence(steps: readonly NoteStep[]): void {
    for (const step of steps) {
      if (step.delayMs <= 0) {
        this.playTone(step.freq, step.durSec, step.type ?? 'square', step.gain ?? 0.09, step.slideToFreq);
      } else {
        const timer = setTimeout(() => {
          this.pendingTimers.delete(timer);
          if (!this.disposed && this.activeForPlayer) {
            this.playTone(
              step.freq,
              step.durSec,
              step.type ?? 'square',
              step.gain ?? 0.09,
              step.slideToFreq,
            );
          }
        }, step.delayMs);
        this.pendingTimers.add(timer);
      }
    }
  }
}
