import type { CameraMode, MachineState } from '../../game/GameStateMachine';
import {
  HighScoreStore,
  type HighScoreEntry,
  type ScoreSubmissionMeta,
  type StorageLike,
} from '../../game/HighScoreStore';
import {
  computeProjectedRank,
  type ArcadeMachineAdapter,
  type HudBuildContext,
  type MachineLampSchema,
  type MachineRenderPayload,
} from '../../machines/types';
import type { MachineId, MachineManifest } from '../../machines/registry';
import type {
  HolographicHudState,
  HudFeatureChip,
  HudLeaderboardEntry,
  HudProgressPip,
  HudScoreFeedItem,
} from '../../ui/holographicTypes';
import type {
  ArcadeCrtAudioEvent,
  ArcadeCrtGameEngine,
  ArcadeCrtInputState,
  ArcadeCrtRenderPayload,
  ArcadeCrtSnapshot,
} from './types';

export interface ArcadeCrtAdapterInitOptions {
  storage?: StorageLike | null;
  sharedStore?: HighScoreStore;
  seed?: number;
  nowFn?: () => Date;
  deferHighScoreSave?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  defaultAutoFire?: boolean;
}

const FIXED_DT = 1 / 60;
const MAX_FIXED_SUBSTEPS = 4;
const GAME_OVER_DISPLAY_SEC = 6.0;
const EMPTY_CRT_EVENTS: readonly ArcadeCrtAudioEvent[] = Object.freeze([]);
const EMPTY_LAMP_BUFFER = new Float32Array(0);
export const EMPTY_CRT_LAMP_SCHEMA: MachineLampSchema = Object.freeze({
  count: 0,
  keys: Object.freeze([]),
  indices: Object.freeze({}),
});

/**
 * Reusable zero-Rapier `ArcadeMachineAdapter` base class for all upright 2D CRT arcade cabinets
 * (`arcade-crt` Machine SDK v2).
 *
 * Out of the box, handles:
 * - Deterministic `60 Hz` fixed-timestep accumulation (`<= 4` substeps/frame)
 * - Auto-pause when pressing `Escape` to step back to the Lobby (staying pinned in `FULL` tier
 *   with accurate active vs. paused duration accounting for D1 `/api/scores` verification)
 * - Seamless resume when re-entering the paused cabinet
 * - Full `HighScoreStore` session token lifecycle, Top-10 deferred name entry, and telemetry metadata
 * - Zero-allocation HUD state updates & dirty-revision CRT frame tracking
 */
export class BaseArcadeCrtAdapter<
  TEvent extends ArcadeCrtAudioEvent = ArcadeCrtAudioEvent,
> implements ArcadeMachineAdapter
{
  public readonly id: MachineId;
  public readonly bayIndex: number;
  public readonly manifest: MachineManifest;
  public readonly lampSchema: MachineLampSchema = EMPTY_CRT_LAMP_SCHEMA;
  public readonly store: HighScoreStore;
  public readonly engine: ArcadeCrtGameEngine<TEvent>;

  private readonly nowFn: () => Date;
  private readonly autoPauseOnEscape: boolean;

  private machineState: MachineState = 'IDLE';
  private cameraMode: CameraMode = 'ARCADE';
  private lastScore = 0;
  private lastRunDurationMs = 0;
  private lastRank: number | null = null;
  private lastTelemetryMeta: ScoreSubmissionMeta | undefined = undefined;
  private awaitingNameEntry = false;
  private submittingHighScore = false;
  private runGeneration = 0;
  private runElapsedMs = 0;
  private pausedDurationMs = 0;
  private pauseIntervalStartWallMs: number | null = null;
  private pauseIntervalStepMs = 0;
  private stateTimerSec = 0;
  private attractElapsedSec = 0;
  private accumulatorSec = 0;
  private frameRevision = 1;
  private disposed = false;

  private readonly inputState: ArcadeCrtInputState;
  private readonly stepEventsOut: TEvent[] = [];
  private readonly snapshotContainer: ArcadeCrtSnapshot;
  private readonly renderPayload: ArcadeCrtRenderPayload;
  private readonly hudState: HolographicHudState;
  private readonly progressPipsPool: HudProgressPip[] = [];
  private readonly featureChipsPool: HudFeatureChip[] = [];
  private readonly scoreFeedPool: HudScoreFeedItem[] = [];
  private cachedLeaderboardVersion = -1;
  private cachedLeaderboard: HudLeaderboardEntry[] = [];

  constructor(
    manifest: MachineManifest,
    engine: ArcadeCrtGameEngine<TEvent>,
    storageKey: string,
    options?: ArcadeCrtAdapterInitOptions,
  ) {
    this.manifest = manifest;
    this.id = manifest.id;
    this.bayIndex = manifest.bayIndex;
    this.engine = engine;
    this.nowFn = options?.nowFn ?? (() => new Date());
    this.autoPauseOnEscape = manifest.autoPauseOnEscape ?? true;

    this.store =
      options?.sharedStore ??
      new HighScoreStore(options?.storage, storageKey, {
        machineId: manifest.id,
        deferSaveUntilNamed: Boolean(options?.deferHighScoreSave),
        apiBaseUrl: options?.apiBaseUrl,
        fetchFn: options?.fetchFn,
      });

    this.inputState = {
      moveX: 0,
      moveY: 0,
      dragDeltaX: 0,
      fireHeld: false,
      fireJustPressed: false,
      autoFireEnabled: Boolean(options?.defaultAutoFire),
    };

    this.snapshotContainer = {
      machineState: 'IDLE',
      cameraMode: 'ARCADE',
      score: 0,
      lastScore: 0,
      lastRunDurationMs: 0,
      lastRank: null,
      awaitingNameEntry: false,
      runElapsedMs: 0,
      pausedDurationMs: 0,
      livesRemaining: engine.getLivesRemaining(),
      maxLivesDisplay: engine.getMaxLivesDisplay(),
      stage: engine.getStage(),
      attractElapsedSec: 0,
      highScores: this.store.getEntries(),
      isPaused: false,
      autoFireEnabled: this.inputState.autoFireEnabled,
      shotsFired: 0,
      hits: 0,
      challengingStagesCleared: 0,
      dualFighterRescues: 0,
    };

    this.renderPayload = {
      kind: 'arcade_crt',
      machineId: manifest.id,
      game: this.snapshotContainer,
      logicalWidth: engine.logicalWidth,
      logicalHeight: engine.logicalHeight,
      stickX: 0,
      firePressed: false,
      getFrameRevision: () => this.frameRevision,
      renderFrame: (ctx, width, height, tier) => {
        this.syncSnapshotContainer();
        this.engine.renderToCanvas(ctx, width, height, this.snapshotContainer, tier);
      },
    };

    this.hudState = {
      cameraMode: 'ARCADE',
      machineId: manifest.id,
      machineTitle: manifest.title,
      machineSubtitle: manifest.subtitle,
      accentHex: manifest.accentHex,
      accentGlowRgba: manifest.accentGlowRgba,
      canCyclePrev: true,
      canCycleNext: true,
      gameState: 'IDLE',
      score: 0,
      multiplier: 1,
      multiplierLabel: 'STAGE',
      hideMultiplierWhenBase: false,
      ballNumber: 1,
      totalBalls: engine.getMaxLivesDisplay(),
      ballSaveActive: false,
      extraBalls: 0,
      livesLabel: 'SHIPS',
      extraLifeLabel: 'EXTRA SHIP',
      idleModifierText: 'SINGLE FIGHTER',
      featureChips: this.featureChipsPool,
      scoreFeed: this.scoreFeedPool,
      headline: 'INSERT COIN',
      subtext: 'Press Enter to start',
      isEventCallout: false,
      progressLabel: 'STAGE',
      progressPips: this.progressPipsPool,
      secondaryLabel: 'ACCURACY',
      secondaryValue: '0%',
      leaderboard: this.cachedLeaderboard,
      projectedRank: null,
      awaitingNameEntry: false,
      achievedRank: null,
      finalScore: 0,
      controlScheme: manifest.controlScheme ?? 'arcade-shooter',
      autoFireEnabled: this.inputState.autoFireEnabled,
      isPaused: false,
    };
  }

  private getCurrentPauseIntervalMs(): number {
    if (this.machineState !== 'PAUSED') return 0;
    const wallMs =
      this.pauseIntervalStartWallMs !== null
        ? Math.max(0, this.nowFn().getTime() - this.pauseIntervalStartWallMs)
        : 0;
    return Math.max(this.pauseIntervalStepMs, wallMs);
  }

  private getTotalPausedDurationMs(): number {
    return this.pausedDurationMs + this.getCurrentPauseIntervalMs();
  }

  private flushActivePauseInterval(): void {
    if (this.pauseIntervalStartWallMs !== null || this.pauseIntervalStepMs > 0) {
      const wallMs =
        this.pauseIntervalStartWallMs !== null
          ? Math.max(0, this.nowFn().getTime() - this.pauseIntervalStartWallMs)
          : 0;
      this.pausedDurationMs += Math.max(this.pauseIntervalStepMs, wallMs);
      this.pauseIntervalStartWallMs = null;
      this.pauseIntervalStepMs = 0;
    }
  }

  private syncSnapshotContainer(): void {
    const meta = this.engine.getTelemetryMeta();
    const s = this.snapshotContainer;
    s.machineState = this.machineState;
    s.cameraMode = this.cameraMode;
    s.score = this.machineState === 'IDLE' ? this.lastScore : this.engine.getScore();
    s.lastScore = this.lastScore;
    s.lastRunDurationMs = this.lastRunDurationMs;
    s.lastRank = this.lastRank;
    s.awaitingNameEntry = this.awaitingNameEntry;
    s.runElapsedMs = this.runElapsedMs;
    s.pausedDurationMs = this.getTotalPausedDurationMs();
    s.livesRemaining = this.engine.getLivesRemaining();
    s.maxLivesDisplay = this.engine.getMaxLivesDisplay();
    s.stage = this.engine.getStage();
    s.attractElapsedSec = this.attractElapsedSec;
    s.highScores = this.store.getEntries();
    s.isPaused = this.machineState === 'PAUSED';
    s.autoFireEnabled = this.inputState.autoFireEnabled;
    s.shotsFired = meta.shotsFired ?? 0;
    s.hits = meta.hits ?? 0;
    s.challengingStagesCleared = meta.challengingStagesCleared ?? 0;
    s.dualFighterRescues = meta.dualFighterRescues ?? 0;
  }

  private startNewRun(): void {
    this.runGeneration += 1;
    this.engine.startNewRun();
    this.machineState = 'PLAYING';
    this.runElapsedMs = 0;
    this.pausedDurationMs = 0;
    this.pauseIntervalStartWallMs = null;
    this.pauseIntervalStepMs = 0;
    this.awaitingNameEntry = false;
    this.submittingHighScore = false;
    this.lastTelemetryMeta = undefined;
    this.stateTimerSec = 0;
    this.accumulatorSec = 0;
    this.releaseAllInputs();
    this.frameRevision += 1;
    void this.store.beginSession();
  }

  public restoreIdleSummary(summary: {
    lastScore: number;
    lastRunDurationMs: number;
    lastRank: number | null;
    attractElapsedSec: number;
  }): void {
    if (this.machineState !== 'IDLE') return;
    this.lastScore = Math.max(0, Math.round(summary.lastScore));
    this.lastRunDurationMs = Math.max(0, Math.round(summary.lastRunDurationMs));
    this.lastRank = summary.lastRank;
    if (Number.isFinite(summary.attractElapsedSec) && summary.attractElapsedSec > 0) {
      this.attractElapsedSec = summary.attractElapsedSec;
    }
    this.frameRevision += 1;
  }

  private finalizeRun(): void {
    this.flushActivePauseInterval();
    this.lastScore = Math.max(0, Math.round(this.engine.getScore()));
    this.lastRunDurationMs = Math.round(this.runElapsedMs);
    this.attractElapsedSec = 0;
    this.lastTelemetryMeta = {
      ...this.engine.getTelemetryMeta(),
      pausedDurationMs: Math.round(this.pausedDurationMs),
    };

    if (this.store.isDeferredSave()) {
      const check = this.store.qualifiesForTop10(this.lastScore);
      if (check.qualifies) {
        this.lastRank = check.projectedRank;
        this.awaitingNameEntry = true;
      } else {
        this.lastRank = null;
        this.awaitingNameEntry = false;
        this.store.clearActiveSession();
      }
    } else {
      const record = this.store.recordScore(
        this.lastScore,
        this.lastRunDurationMs,
        this.nowFn().toISOString(),
      );
      this.lastRank = record.rank;
      this.awaitingNameEntry = false;
    }

    this.machineState = 'GAME_OVER';
    this.stateTimerSec = GAME_OVER_DISPLAY_SEC;
    this.releaseAllInputs();
    this.frameRevision += 1;
  }

  public step(dt: number): readonly TEvent[] {
    this.stepEventsOut.length = 0;
    if (this.disposed || !Number.isFinite(dt) || dt <= 0) return this.stepEventsOut;

    const clampedDt = Math.min(Math.max(dt, 0), 0.1);

    if (this.machineState === 'IDLE') {
      if (clampedDt > 0) {
        this.attractElapsedSec += clampedDt;
        this.engine.stepAttract(clampedDt);
        this.frameRevision += 1;
      }
      return this.stepEventsOut;
    }

    if (this.machineState === 'PAUSED') {
      // Track paused duration accurately so D1 session telemetry stays consistent
      if (clampedDt > 0) {
        this.pauseIntervalStepMs += clampedDt * 1000;
      }
      return this.stepEventsOut;
    }

    if (this.machineState === 'GAME_OVER') {
      if (clampedDt > 0) {
        this.attractElapsedSec += clampedDt;
        this.frameRevision += 1;
        if (!this.awaitingNameEntry && !this.submittingHighScore) {
          this.stateTimerSec -= clampedDt;
          if (this.stateTimerSec <= 0) {
            this.machineState = 'IDLE';
            this.stateTimerSec = 0;
          }
        }
      }
      return this.stepEventsOut;
    }

    // Active PLAYING fixed-timestep simulation (60 Hz)
    if (!Number.isFinite(this.accumulatorSec)) {
      this.accumulatorSec = 0;
    }
    this.accumulatorSec += clampedDt;
    let steps = 0;
    while (this.accumulatorSec >= FIXED_DT && steps < MAX_FIXED_SUBSTEPS) {
      this.accumulatorSec -= FIXED_DT;
      this.runElapsedMs += FIXED_DT * 1000;
      const evts = this.engine.stepFixed(FIXED_DT, this.inputState);
      // Consume one-shot per-step inputs right after the first fixed step
      this.inputState.dragDeltaX = 0;
      this.inputState.fireJustPressed = false;
      for (let i = 0; i < evts.length; i++) {
        this.stepEventsOut.push(evts[i]);
      }
      steps += 1;
      this.frameRevision += 1;

      if (this.engine.isRunFinished()) {
        this.finalizeRun();
        break;
      }
    }

    // Prevent runaway accumulator after heavy tab hitch
    if (this.accumulatorSec > FIXED_DT * 2) {
      this.accumulatorSec = FIXED_DT;
    }

    return this.stepEventsOut;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseAllInputs();
    this.engine.dispose?.();
  }

  public isGameActive(): boolean {
    return this.machineState === 'PLAYING';
  }

  public selectMachine(): { startedNewRun: boolean } {
    if (this.disposed) return { startedNewRun: false };
    const enteringFromArcade = this.cameraMode !== 'PLAY';
    this.cameraMode = 'PLAY';

    // Upright CRT cabinets have no physical spring plunger to hold gameplay calm on arrival:
    // entering from the Arcade Hall lands on the authentic `INSERT COIN` (or `PAUSED`) screen
    // so players never accidentally start live gameplay before they are ready.
    if (enteringFromArcade) {
      this.releaseAllInputs();
      this.frameRevision += 1;
      return { startedNewRun: false };
    }

    if (this.machineState === 'PAUSED') {
      // Seamless resume without losing ships or resetting session
      this.flushActivePauseInterval();
      this.machineState = 'PLAYING';
      this.accumulatorSec = 0;
      this.frameRevision += 1;
      return { startedNewRun: false };
    }
    if (this.machineState === 'PLAYING' && this.engine.isTerminalTally?.()) {
      // Fast-forward terminal RESULTS tally cleanly into GAME_OVER (name entry or ready to restart)
      this.engine.finishTerminalTally?.();
      this.finalizeRun();
      return { startedNewRun: false };
    }
    if (
      this.machineState === 'IDLE' ||
      (this.machineState === 'GAME_OVER' && !this.awaitingNameEntry && !this.submittingHighScore)
    ) {
      this.startNewRun();
      return { startedNewRun: true };
    }
    return { startedNewRun: false };
  }

  public stepBackToArcade(): void {
    if (this.cameraMode === 'PLAY') {
      this.cameraMode = 'ARCADE';
      this.releaseAllInputs();
      if (this.machineState === 'PLAYING' && this.engine.isTerminalTally?.()) {
        // Never pause a dead 0-life RESULTS_TALLY run — finalize cleanly into GAME_OVER instead!
        this.engine.finishTerminalTally?.();
        this.finalizeRun();
        return;
      }
      if (this.autoPauseOnEscape && this.machineState === 'PLAYING') {
        this.machineState = 'PAUSED';
        this.pauseIntervalStartWallMs = this.nowFn().getTime();
        this.pauseIntervalStepMs = 0;
        this.frameRevision += 1;
      }
    }
  }

  // Pinball compatibility methods mapped cleanly or safely no-op'd
  public setLeftFlipper(pressed: boolean): void {
    this.setArcadeMoveAxis(pressed ? -1 : this.inputState.moveX < 0 ? 0 : this.inputState.moveX);
  }

  public setRightFlipper(pressed: boolean): void {
    this.setArcadeMoveAxis(pressed ? 1 : this.inputState.moveX > 0 ? 0 : this.inputState.moveX);
  }

  public setPlungerHeld(held: boolean): void {
    this.setArcadeFireHeld(held);
  }

  // Dedicated Arcade CRT input methods
  public setArcadeMoveAxis(axisX: number, axisY = 0): void {
    const clampedX = axisX < -0.1 ? -1 : axisX > 0.1 ? 1 : 0;
    const clampedY = axisY < -0.1 ? -1 : axisY > 0.1 ? 1 : 0;
    this.inputState.moveX = clampedX;
    this.inputState.moveY = clampedY;
  }

  public addArcadeDragDelta(normalizedDeltaX: number): void {
    if (!Number.isFinite(normalizedDeltaX)) return;
    this.inputState.dragDeltaX = Math.max(
      -0.65,
      Math.min(0.65, this.inputState.dragDeltaX + normalizedDeltaX),
    );
  }

  public setArcadeFireHeld(held: boolean): void {
    const next = Boolean(held);
    if (next && !this.inputState.fireHeld) {
      this.inputState.fireJustPressed = true;
    }
    this.inputState.fireHeld = next;
  }

  public setArcadeAutoFire(enabled: boolean): void {
    const next = Boolean(enabled);
    if (next !== this.inputState.autoFireEnabled) {
      this.inputState.autoFireEnabled = next;
      this.frameRevision += 1;
    }
  }

  public toggleArcadeAutoFire(): boolean {
    this.setArcadeAutoFire(!this.inputState.autoFireEnabled);
    return this.inputState.autoFireEnabled;
  }

  public isArcadeAutoFireEnabled(): boolean {
    return this.inputState.autoFireEnabled;
  }

  public handleCrtPointerDown(u: number, v: number): boolean {
    if (this.disposed || this.machineState !== 'PLAYING') return false;
    if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
    const handled = Boolean(this.engine.onCrtPointerDown?.(u, v));
    if (handled) {
      this.frameRevision += 1;
    }
    return handled;
  }

  public triggerArcadeAction(action: string): boolean {
    if (this.disposed || this.machineState !== 'PLAYING') return false;
    const handled = Boolean(this.engine.onArcadeAction?.(action));
    if (handled) {
      this.frameRevision += 1;
    }
    return handled;
  }

  public releaseAllInputs(): void {
    this.inputState.moveX = 0;
    this.inputState.moveY = 0;
    this.inputState.dragDeltaX = 0;
    this.inputState.fireHeld = false;
    this.inputState.fireJustPressed = false;
    this.engine.resetTransientInputs?.();
  }

  public syncHighScoresFromServer(): Promise<HighScoreEntry[]> {
    return this.store.syncFromServer();
  }

  public isAwaitingNameEntry(): boolean {
    return this.awaitingNameEntry;
  }

  public async submitHighScoreName(name: string): Promise<void> {
    if (!this.awaitingNameEntry || this.lastScore <= 0 || this.submittingHighScore) return;
    this.awaitingNameEntry = false;
    this.submittingHighScore = true;
    const submitGen = this.runGeneration;
    const scoreSnapshot = this.lastScore;
    const durationSnapshot = this.lastRunDurationMs;
    const metaSnapshot = this.lastTelemetryMeta;
    this.stateTimerSec = 3.0;
    try {
      const res = await this.store.submitNamedScore(
        name,
        scoreSnapshot,
        durationSnapshot,
        metaSnapshot,
      );
      if (submitGen === this.runGeneration && !this.disposed) {
        this.lastRank = res.rank;
        this.frameRevision += 1;
      }
    } finally {
      if (submitGen === this.runGeneration) {
        this.submittingHighScore = false;
      }
    }
  }

  public skipHighScoreName(): void {
    if (!this.awaitingNameEntry || this.submittingHighScore) return;
    this.awaitingNameEntry = false;
    this.lastRank = null;
    this.stateTimerSec = 2.0;
    this.store.clearActiveSession();
    this.frameRevision += 1;
  }

  public getMachineState(): MachineState {
    return this.machineState;
  }

  public getCurrentBallNumber(): number {
    return this.engine.getLivesRemaining();
  }

  public getPlungerCharge(): number {
    return 0;
  }

  public updateLamps(_timeSec: number): Float32Array {
    return EMPTY_LAMP_BUFFER;
  }

  public getLampBuffer(): Float32Array {
    return EMPTY_LAMP_BUFFER;
  }

  public getRenderPayload(): MachineRenderPayload {
    this.syncSnapshotContainer();
    const mutable = this.renderPayload as {
      stickX: number;
      firePressed: boolean;
      buttonStates?: Readonly<Record<string, boolean>>;
    };
    mutable.stickX = this.machineState === 'PLAYING' ? this.engine.getVisualStickX() : 0;
    mutable.firePressed = this.machineState === 'PLAYING' ? this.engine.getVisualFirePressed() : false;
    mutable.buttonStates =
      this.machineState === 'PLAYING' ? this.engine.getVisualButtons?.() : undefined;
    return this.renderPayload;
  }

  public getHudState(ctx: HudBuildContext): HolographicHudState {
    this.syncSnapshotContainer();
    const scoreVersion = this.store.getVersion();
    if (scoreVersion !== this.cachedLeaderboardVersion) {
      this.cachedLeaderboardVersion = scoreVersion;
      this.cachedLeaderboard = this.store
        .getEntries()
        .slice(0, 10)
        .map((e) => ({
          name: e.name?.trim() || 'PLAYER',
          score: e.score,
          runDurationMs: e.runDurationMs,
          dateSet: e.dateSet,
        }));
    }

    const snap = this.snapshotContainer;
    const details = this.engine.getHudDetails(snap);
    const isLive = this.machineState === 'PLAYING' || this.machineState === 'PAUSED';
    const isGameOver = this.machineState === 'GAME_OVER';
    const liveScore = this.machineState === 'IDLE' ? this.lastScore : snap.score;

    // Mirror progress pips into pre-allocated pool (0 steady-frame allocations)
    this.progressPipsPool.length = details.progressPips.length;
    for (let i = 0; i < details.progressPips.length; i++) {
      const src = details.progressPips[i];
      let dst = this.progressPipsPool[i];
      if (!dst) {
        dst = { lit: src.lit, label: src.label, color: src.color };
        this.progressPipsPool[i] = dst;
      } else {
        dst.lit = src.lit;
        dst.label = src.label;
        dst.color = src.color;
      }
    }

    // Mirror feature chips
    this.featureChipsPool.length = details.featureChips.length;
    for (let i = 0; i < details.featureChips.length; i++) {
      const src = details.featureChips[i];
      let dst = this.featureChipsPool[i];
      if (!dst) {
        dst = { label: src.label, tone: src.tone };
        this.featureChipsPool[i] = dst;
      } else {
        dst.label = src.label;
        dst.tone = src.tone;
      }
    }

    // Mirror optional score feed
    const feed = details.scoreFeed;
    const feedLen = feed ? feed.length : 0;
    this.scoreFeedPool.length = feedLen;
    for (let i = 0; i < feedLen; i++) {
      this.scoreFeedPool[i] = feed![i];
    }

    // Convert livesRemaining -> HolographicHud ballOrb pool convention:
    // Spent orbs are indices < ballNumber; active orb is ballNumber; remaining orbs are > ballNumber.
    const totalSlots = Math.max(1, Math.min(snap.maxLivesDisplay, 6));
    const clampedLives = Math.max(0, Math.min(snap.livesRemaining, totalSlots));
    const activeOrbIndex =
      this.machineState === 'GAME_OVER'
        ? totalSlots + 1
        : Math.max(1, totalSlots - clampedLives + 1);

    const hud = this.hudState;
    hud.cameraMode = ctx.cameraMode;
    hud.canCyclePrev = ctx.canCyclePrev;
    hud.canCycleNext = ctx.canCycleNext;
    hud.gameState = this.machineState;
    hud.score = liveScore;
    hud.multiplier = details.multiplier ?? snap.stage;
    hud.multiplierLabel = details.multiplierLabel ?? 'STAGE';
    hud.hideMultiplierWhenBase = Boolean(details.hideMultiplierWhenBase);
    hud.ballNumber = activeOrbIndex;
    hud.totalBalls = totalSlots;
    hud.ballSaveActive = false;
    hud.extraBalls = Math.max(0, snap.livesRemaining - totalSlots);
    hud.livesLabel = details.livesLabel ?? 'SHIPS';
    hud.extraLifeLabel = details.extraLifeLabel ?? 'EXTRA SHIP';
    hud.idleModifierText = details.idleModifierText ?? 'SINGLE FIGHTER';
    hud.headline = this.machineState === 'PAUSED' ? 'PAUSED' : details.headline;
    hud.subtext =
      this.machineState === 'PAUSED'
        ? this.cameraMode === 'PLAY'
          ? 'Press Enter, Space, or Click Screen to Resume'
          : 'Select cabinet to resume your run'
        : details.subtext;
    hud.touchHeadline = this.machineState === 'PAUSED' ? 'PAUSED' : details.touchHeadline;
    hud.touchSubtext =
      this.machineState === 'PAUSED'
        ? this.cameraMode === 'PLAY'
          ? 'Tap screen to resume'
          : 'Tap Play to resume your run'
        : details.touchSubtext;
    hud.isEventCallout = this.machineState === 'PAUSED' ? true : details.isEventCallout;
    hud.progressLabel = details.progressLabel;
    hud.progressPips = this.progressPipsPool;
    hud.secondaryLabel = details.secondaryLabel;
    hud.secondaryValue = details.secondaryValue;
    hud.leaderboard = this.cachedLeaderboard;
    hud.projectedRank = computeProjectedRank(
      liveScore,
      this.store.getEntries(),
      isLive,
      isGameOver,
      this.lastRank,
    );
    hud.awaitingNameEntry = this.awaitingNameEntry;
    hud.achievedRank = this.lastRank;
    hud.finalScore = this.lastScore;
    hud.controlScheme = this.manifest.controlScheme ?? 'arcade-shooter';
    hud.autoFireEnabled = this.inputState.autoFireEnabled;
    hud.isPaused = this.machineState === 'PAUSED';
    return hud;
  }
}

export type ArcadeCrtAttractRenderer = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  highScore: number,
) => void;

/**
 * Ultra-lightweight zero-Rapier `SHELL` adapter for unhydrated upright CRT cabinets.
 * Keeps Lobby attract-mode CRT screens alive at 15 Hz and serves Top-10 HighScoreStore
 * records without instantiating the full gameplay engine until focus/play.
 */
export class ArcadeCrtIdleShellAdapter implements ArcadeMachineAdapter {
  public readonly id: MachineId;
  public readonly bayIndex: number;
  public readonly manifest: MachineManifest;
  public readonly lampSchema: MachineLampSchema = EMPTY_CRT_LAMP_SCHEMA;
  public readonly store: HighScoreStore;

  private readonly attractRenderer: ArcadeCrtAttractRenderer;
  private readonly onSelectHydrate: (id: MachineId) => ArcadeMachineAdapter;

  private attractElapsedSec = 0;
  private frameRevision = 1;
  private lastScore = 0;
  private lastRunDurationMs = 0;
  private lastRank: number | null = null;
  private cachedLeaderboardVersion = -1;
  private cachedLeaderboard: HudLeaderboardEntry[] = [];

  private readonly snapshotContainer: ArcadeCrtSnapshot;
  private readonly renderPayload: ArcadeCrtRenderPayload;
  private readonly hudState: HolographicHudState;

  constructor(
    manifest: MachineManifest,
    storageKey: string,
    logicalWidth: number,
    logicalHeight: number,
    attractRenderer: ArcadeCrtAttractRenderer,
    options: ArcadeCrtAdapterInitOptions | undefined,
    onSelectHydrate: (id: MachineId) => ArcadeMachineAdapter,
  ) {
    this.manifest = manifest;
    this.id = manifest.id;
    this.bayIndex = manifest.bayIndex;
    this.attractRenderer = attractRenderer;
    this.onSelectHydrate = onSelectHydrate;

    this.store =
      options?.sharedStore ??
      new HighScoreStore(options?.storage, storageKey, {
        machineId: manifest.id,
        deferSaveUntilNamed: Boolean(options?.deferHighScoreSave),
        apiBaseUrl: options?.apiBaseUrl,
        fetchFn: options?.fetchFn,
      });

    this.snapshotContainer = {
      machineState: 'IDLE',
      cameraMode: 'ARCADE',
      score: 0,
      lastScore: 0,
      lastRunDurationMs: 0,
      lastRank: null,
      awaitingNameEntry: false,
      runElapsedMs: 0,
      pausedDurationMs: 0,
      livesRemaining: 3,
      maxLivesDisplay: 3,
      stage: 1,
      attractElapsedSec: 0,
      highScores: this.store.getEntries(),
      isPaused: false,
      autoFireEnabled: Boolean(options?.defaultAutoFire),
      shotsFired: 0,
      hits: 0,
      challengingStagesCleared: 0,
      dualFighterRescues: 0,
    };

    this.renderPayload = {
      kind: 'arcade_crt',
      machineId: manifest.id,
      game: this.snapshotContainer,
      logicalWidth,
      logicalHeight,
      stickX: 0,
      firePressed: false,
      getFrameRevision: () => this.frameRevision,
      renderFrame: (ctx, width, height) => {
        const top = this.store.getEntries()[0]?.score ?? 0;
        this.attractRenderer(ctx, width, height, this.attractElapsedSec, top);
      },
    };

    this.hudState = {
      cameraMode: 'ARCADE',
      machineId: manifest.id,
      machineTitle: manifest.title,
      machineSubtitle: manifest.subtitle,
      accentHex: manifest.accentHex,
      accentGlowRgba: manifest.accentGlowRgba,
      canCyclePrev: true,
      canCycleNext: true,
      gameState: 'IDLE',
      score: 0,
      multiplier: 1,
      multiplierLabel: 'STAGE',
      ballNumber: 1,
      totalBalls: 3,
      ballSaveActive: false,
      extraBalls: 0,
      livesLabel: 'SHIPS',
      extraLifeLabel: 'EXTRA SHIP',
      idleModifierText: 'SINGLE FIGHTER',
      featureChips: [],
      headline: 'READY TO PLAY',
      subtext: 'Press Enter to start',
      touchSubtext: 'Tap Play to start',
      isEventCallout: false,
      progressLabel: 'STAGE',
      progressPips: [],
      secondaryLabel: 'HIGH SCORE',
      secondaryValue: '0',
      leaderboard: this.cachedLeaderboard,
      projectedRank: null,
      awaitingNameEntry: false,
      achievedRank: null,
      finalScore: 0,
      controlScheme: manifest.controlScheme ?? 'arcade-shooter',
      autoFireEnabled: Boolean(options?.defaultAutoFire),
      isPaused: false,
    };
  }

  public captureFromAdapter(adapter: ArcadeMachineAdapter): void {
    const payload = adapter.getRenderPayload();
    if (payload.kind === 'arcade_crt') {
      this.attractElapsedSec = payload.game.attractElapsedSec;
      this.lastScore = payload.game.lastScore;
      this.lastRunDurationMs = payload.game.lastRunDurationMs;
      this.lastRank = payload.game.lastRank;
    }
  }

  public getIdleSummary(): {
    lastScore: number;
    lastRunDurationMs: number;
    lastRank: number | null;
    attractElapsedSec: number;
  } {
    return {
      lastScore: this.lastScore,
      lastRunDurationMs: this.lastRunDurationMs,
      lastRank: this.lastRank,
      attractElapsedSec: this.attractElapsedSec,
    };
  }

  public step(dt: number): readonly ArcadeCrtAudioEvent[] {
    if (dt > 0) {
      this.attractElapsedSec += dt;
      this.frameRevision += 1;
    }
    return EMPTY_CRT_EVENTS;
  }

  public dispose(): void {}
  public isGameActive(): boolean {
    return false;
  }
  public selectMachine(): { startedNewRun: boolean } {
    return this.onSelectHydrate(this.id).selectMachine();
  }
  public stepBackToArcade(): void {}
  public setLeftFlipper(_pressed: boolean): void {}
  public setRightFlipper(_pressed: boolean): void {}
  public setPlungerHeld(_held: boolean): void {}
  public releaseAllInputs(): void {}
  public syncHighScoresFromServer(): Promise<HighScoreEntry[]> {
    return this.store.syncFromServer();
  }
  public isAwaitingNameEntry(): boolean {
    return false;
  }
  public async submitHighScoreName(_name: string): Promise<void> {}
  public skipHighScoreName(): void {}
  public getMachineState(): MachineState {
    return 'IDLE';
  }
  public getCurrentBallNumber(): number {
    return 0;
  }
  public getPlungerCharge(): number {
    return 0;
  }
  public updateLamps(_timeSec: number): Float32Array {
    return EMPTY_LAMP_BUFFER;
  }
  public getLampBuffer(): Float32Array {
    return EMPTY_LAMP_BUFFER;
  }

  public getRenderPayload(): MachineRenderPayload {
    const s = this.snapshotContainer;
    s.attractElapsedSec = this.attractElapsedSec;
    s.lastScore = this.lastScore;
    s.lastRunDurationMs = this.lastRunDurationMs;
    s.lastRank = this.lastRank;
    s.highScores = this.store.getEntries();
    return this.renderPayload;
  }

  public getHudState(ctx: HudBuildContext): HolographicHudState {
    const scoreVersion = this.store.getVersion();
    if (scoreVersion !== this.cachedLeaderboardVersion) {
      this.cachedLeaderboardVersion = scoreVersion;
      this.cachedLeaderboard = this.store
        .getEntries()
        .slice(0, 10)
        .map((e) => ({
          name: e.name?.trim() || 'PLAYER',
          score: e.score,
          runDurationMs: e.runDurationMs,
          dateSet: e.dateSet,
        }));
    }
    const hud = this.hudState;
    hud.cameraMode = ctx.cameraMode;
    hud.canCyclePrev = ctx.canCyclePrev;
    hud.canCycleNext = ctx.canCycleNext;
    hud.score = this.lastScore;
    hud.leaderboard = this.cachedLeaderboard;
    hud.achievedRank = this.lastRank;
    hud.finalScore = this.lastScore;
    const topScore = this.cachedLeaderboard[0]?.score ?? 0;
    hud.secondaryValue = topScore > 0 ? topScore.toLocaleString() : '0';
    return hud;
  }
}

export function drawDefaultCrtAttractPlaceholder(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
  highScore: number,
  title = 'ARCADE',
  accentHex = '#38bdf8',
): void {
  ctx.fillStyle = '#03050d';
  ctx.fillRect(0, 0, width, height);

  // Twinkling vertical starfield
  const starCount = 36;
  for (let i = 0; i < starCount; i++) {
    const sx = ((i * 73 + 19) % 224) * (width / 224);
    const speed = 18 + (i % 3) * 14;
    const sy = (((i * 47 + timeSec * speed) % 288) / 288) * height;
    const twinkle = Math.sin(timeSec * 5 + i * 1.7) > -0.35;
    if (!twinkle) continue;
    ctx.fillStyle = i % 3 === 0 ? '#ffffff' : i % 3 === 1 ? accentHex : '#fbbf24';
    const sz = Math.max(1, Math.round(width / 224));
    ctx.fillRect(Math.floor(sx), Math.floor(sy), sz, sz);
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = accentHex;
  ctx.font = `bold ${Math.round(width * 0.11)}px monospace`;
  ctx.fillText(title, width * 0.5, height * 0.42);

  if (highScore > 0) {
    ctx.fillStyle = '#fbbf24';
    ctx.font = `bold ${Math.round(width * 0.055)}px monospace`;
    ctx.fillText(`HI ${highScore.toLocaleString()}`, width * 0.5, height * 0.56);
  }

  if (Math.floor(timeSec * 2) % 2 === 0) {
    ctx.fillStyle = '#f8fafc';
    ctx.font = `bold ${Math.round(width * 0.052)}px monospace`;
    ctx.fillText('PRESS START', width * 0.5, height * 0.72);
  }
}
