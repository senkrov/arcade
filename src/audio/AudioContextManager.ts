/**
 * Unified Web Audio lifecycle manager shared across all arcade machines.
 * Lazily instantiates a single hardware `AudioContext` on user gesture (`unlock()`),
 * reliably unlocks Web Audio on iOS Safari & Android Chrome (handling `suspended` and
 * iOS `interrupted` states plus synchronous silent-buffer kick), manages master mute
 * state across all connected engines, shares a single cached white-noise `AudioBuffer`,
 * and cleanly closes the hardware audio thread on `dispose()`.
 */
export class SharedAudioContextManager {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private noiseBufferDurationSec = 0;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private silentKickAttempted = false;
  private muted = false;
  private readonly muteListeners = new Set<(muted: boolean) => void>();

  public getContext(): AudioContext | null {
    if (this.disposed) return null;
    return this.ctx;
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setMuted(muted: boolean): void {
    const next = Boolean(muted);
    if (next === this.muted) return;
    this.muted = next;
    for (const listener of this.muteListeners) {
      try {
        listener(next);
      } catch {
        // Ignore listener errors
      }
    }
  }

  public toggleMuted(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  public onMuteChange(listener: (muted: boolean) => void): () => void {
    this.muteListeners.add(listener);
    return () => {
      this.muteListeners.delete(listener);
    };
  }

  public unlock(): AudioContext | null {
    if (this.disposed) return null;
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }

    const state = this.ctx.state as string;
    const needsResume = state === 'suspended' || state === 'interrupted';
    if (needsResume && typeof this.ctx.resume === 'function') {
      try {
        const resumeResult = this.ctx.resume();
        if (resumeResult && typeof resumeResult.catch === 'function') {
          void resumeResult.catch(() => {});
        }
      } catch {
        // Ignore resume errors prior to user gesture
      }
    }

    // iOS Safari requires a synchronous 1-sample silent buffer playback inside the
    // first user tap gesture to unlock the hardware audio graph reliably.
    if (
      needsResume &&
      !this.silentKickAttempted &&
      typeof this.ctx.createBuffer === 'function' &&
      typeof this.ctx.createBufferSource === 'function'
    ) {
      this.silentKickAttempted = true;
      try {
        const silent = this.ctx.createBuffer(1, 1, Math.max(8000, this.ctx.sampleRate || 22050));
        const src = this.ctx.createBufferSource();
        src.buffer = silent;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // Safe fallback if browser rejects pre-gesture playback
      }
    }

    if (this.ctx.state === 'running') {
      this.silentKickAttempted = true;
    }

    return this.ctx;
  }

  public getReadyContext(): AudioContext | null {
    if (this.disposed || !this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  public getNoiseBuffer(durationSec = 0.25): AudioBuffer | null {
    if (this.disposed || !this.ctx) return null;
    const targetDuration = Math.max(0.25, durationSec);
    if (this.noiseBuffer && targetDuration <= this.noiseBufferDurationSec) {
      return this.noiseBuffer;
    }

    const sampleRate = this.ctx.sampleRate;
    const len = Math.max(1, Math.floor(sampleRate * targetDuration));
    const buf = this.ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    this.noiseBuffer = buf;
    this.noiseBufferDurationSec = targetDuration;
    return buf;
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): Promise<void> {
    if (this.disposePromise) {
      return this.disposePromise;
    }

    this.disposed = true;
    this.muteListeners.clear();
    const ctx = this.ctx;
    this.ctx = null;
    this.noiseBuffer = null;
    this.noiseBufferDurationSec = 0;

    this.disposePromise = (async () => {
      if (ctx && typeof ctx.close === 'function' && ctx.state !== 'closed') {
        try {
          await ctx.close();
        } catch {
          // Ignore close errors if context was already closing or closed
        }
      }
    })();

    return this.disposePromise;
  }
}
