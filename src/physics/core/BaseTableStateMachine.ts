import type { HighScoreEntry, HighScoreStore } from '../../game/HighScoreStore';

export type TableMachineState = 'IDLE' | 'PLAYING' | 'BALL_SERVE_DELAY' | 'GAME_OVER';
export type TableCameraMode = 'ARCADE' | 'PLAY';

export interface TableCallout {
  text: string;
  subtext: string | null;
  remainingSec: number;
  totalSec: number;
  priority: number;
}

export interface EnqueueCalloutOptions {
  /** Queue behind equal/higher-priority active callouts instead of dropping or replacing (default `false`) */
  queued?: boolean;
}

export interface BaseTableSnapshot {
  machineState: TableMachineState;
  cameraMode: TableCameraMode;
  score: number;
  lastScore: number;
  lastRunDurationMs: number;
  lastRank: number | null;
  awaitingNameEntry: boolean;
  runElapsedMs: number;
  currentBallNumber: number;
  ballsRemaining: number;
  ballsInTray: number;
  extraBalls: number;
  attractElapsedSec: number;
  highScores: HighScoreEntry[];
  activeCallout: TableCallout | null;
}

export interface BaseTablePhysicsPort<TEvent = unknown, TPhysSnapshot = unknown> {
  step(dt: number): readonly TEvent[];
  resetTableFeatures(): void;
  spawnBallInShooterLane(): void;
  releaseAllInputs(): void;
  getSnapshot(): TPhysSnapshot;
}

export interface BaseTableConfig {
  ballsPerGame?: number;
  maxExtraBalls?: number;
  ballServeDelaySec?: number;
  gameOverDisplaySec?: number;
  defaultCalloutSec?: number;
  calloutInterruptFloorSec?: number;
  nowFn?: () => Date;
}

/**
 * Reusable arcade ruleset lifecycle controller (`IDLE -> PLAYING -> BALL_SERVE_DELAY -> GAME_OVER -> IDLE`)
 * for Arcade Machine #3+ clones.
 *
 * Out of the box, handles:
 * - Standard 3-ball (configurable `ballsPerGame`) trough accounting (`ballsRemaining`, `ballsInTray`)
 * - Banked `extraBalls` with configurable cap (`maxExtraBalls`, serving Shoot Again without consuming tray balls)
 * - Seamless unpaused `stepBackToArcade()` on `Escape` (releases player hand inputs while keeping live 240 Hz physics running)
 * - Priority backbox/DMD callout controller & bounded queue (`enqueueCallout` / `stepCallouts`)
 * - Full `HighScoreStore` immediate & deferred Top-10 name-entry lifecycle (`completeHighScoreEntry`, `skipHighScoreEntry`)
 */
export abstract class BaseTableStateMachine<
  TSnapshot extends BaseTableSnapshot = BaseTableSnapshot,
  TEvent = unknown,
  TPhysSnapshot = unknown,
> {
  public readonly ballsPerGame: number;
  public readonly maxExtraBalls: number;
  protected readonly ballServeDelaySec: number;
  protected readonly gameOverDisplaySec: number;
  protected readonly defaultCalloutSec: number;
  protected readonly calloutInterruptFloorSec: number;

  protected machineState: TableMachineState = 'IDLE';
  protected cameraMode: TableCameraMode = 'ARCADE';

  protected score = 0;
  protected scoreMultiplier = 1;
  protected lastScore = 0;
  protected lastRunDurationMs = 0;
  protected lastRank: number | null = null;
  protected awaitingNameEntry = false;
  protected runElapsedMs = 0;

  protected currentBallNumber = 0;
  protected ballsRemaining = 0;
  protected ballsInTray: number;
  protected extraBalls = 0;
  protected servingExtraBall = false;

  protected stateTimerSec = 0;
  protected attractElapsedSec = 0;

  protected activeCallout: TableCallout | null = null;
  private readonly calloutQueue: TableCallout[] = [];
  private readonly activeCalloutSnapshot: TableCallout = {
    text: '',
    subtext: null,
    remainingSec: 0,
    totalSec: 0,
    priority: 0,
  };

  protected readonly physics: BaseTablePhysicsPort<TEvent, TPhysSnapshot>;
  protected readonly highScores: HighScoreStore;
  protected readonly nowFn: () => Date;

  constructor(
    physics: BaseTablePhysicsPort<TEvent, TPhysSnapshot>,
    highScores: HighScoreStore,
    config: BaseTableConfig = {},
  ) {
    this.physics = physics;
    this.highScores = highScores;
    this.ballsPerGame = Math.max(1, config.ballsPerGame ?? 3);
    this.maxExtraBalls = Math.max(0, config.maxExtraBalls ?? 3);
    this.ballServeDelaySec = config.ballServeDelaySec ?? 0.8;
    this.gameOverDisplaySec = config.gameOverDisplaySec ?? 5.0;
    this.defaultCalloutSec = config.defaultCalloutSec ?? 2.0;
    this.calloutInterruptFloorSec = config.calloutInterruptFloorSec ?? 0.35;
    this.nowFn = config.nowFn ?? (() => new Date());
    this.ballsInTray = this.ballsPerGame;
  }

  public getCameraMode(): TableCameraMode {
    return this.cameraMode;
  }

  public getMachineState(): TableMachineState {
    return this.machineState;
  }

  public getCurrentBallNumber(): number {
    return this.currentBallNumber;
  }

  public getBallsRemaining(): number {
    return this.ballsRemaining;
  }

  public getBallsInTray(): number {
    return this.ballsInTray;
  }

  public getExtraBalls(): number {
    return this.extraBalls;
  }

  public getHighScoreStore(): HighScoreStore {
    return this.highScores;
  }

  public isGameActive(): boolean {
    return this.machineState === 'PLAYING' || this.machineState === 'BALL_SERVE_DELAY';
  }

  public isAwaitingNameEntry(): boolean {
    return this.awaitingNameEntry;
  }

  /**
   * True whenever this machine must remain pinned in hydrated `FULL` play rig
   * (active run, serving next ball, displaying Game Over, or awaiting Top-10 name entry).
   */
  public isPinnedFromEviction(): boolean {
    return this.machineState !== 'IDLE' || this.awaitingNameEntry;
  }

  /**
   * Enter Play View on cabinet selection; starts a fresh run from `IDLE` or completed `GAME_OVER`,
   * or resumes seamless control if a run is already live.
   */
  public selectMachine(): { startedNewRun: boolean } {
    this.cameraMode = 'PLAY';
    if (
      this.machineState === 'IDLE' ||
      (this.machineState === 'GAME_OVER' && !this.awaitingNameEntry)
    ) {
      this.startNewRun();
      return { startedNewRun: true };
    }
    return { startedNewRun: false };
  }

  /**
   * Step camera back to Arcade View on `Escape` WITHOUT pausing physics or timers.
   * Releases flippers and plunger so held inputs never stick while browsing the lobby.
   */
  public stepBackToArcade(): void {
    if (this.cameraMode === 'PLAY') {
      this.cameraMode = 'ARCADE';
      this.physics.releaseAllInputs();
    }
  }

  public startNewRun(): void {
    this.physics.resetTableFeatures();
    this.score = 0;
    this.scoreMultiplier = 1;
    this.runElapsedMs = 0;
    this.awaitingNameEntry = false;
    this.currentBallNumber = 1;
    this.ballsRemaining = this.ballsPerGame;
    this.ballsInTray = Math.max(0, this.ballsPerGame - 1);
    this.extraBalls = 0;
    this.servingExtraBall = false;
    this.clearCallouts();
    this.machineState = 'PLAYING';
    this.stateTimerSec = 0;
    this.onRunStarted();
    this.physics.spawnBallInShooterLane();
  }

  /**
   * Enqueue or preemptively display a diegetic backbox/DMD callout according to `priority`.
   */
  public enqueueCallout(
    text: string,
    subtext?: string | null,
    durationSec = this.defaultCalloutSec,
    priority = 2,
    options?: EnqueueCalloutOptions,
  ): void {
    const entry: TableCallout = {
      text: text.toUpperCase(),
      subtext: subtext ? subtext.toUpperCase() : null,
      remainingSec: durationSec,
      totalSec: durationSec,
      priority,
    };

    if (this.activeCallout === null) {
      this.activeCallout = entry;
      return;
    }

    if (options?.queued) {
      if (priority > this.activeCallout.priority) {
        if (this.calloutQueue.length < 4) {
          this.calloutQueue.unshift(this.activeCallout);
        }
        this.activeCallout = entry;
        return;
      }
      if (this.calloutQueue.length < 4) {
        let idx = this.calloutQueue.findIndex((q) => priority > q.priority);
        if (idx === -1) idx = this.calloutQueue.length;
        this.calloutQueue.splice(idx, 0, entry);
      }
      return;
    }

    if (
      this.activeCallout.priority > priority &&
      this.activeCallout.remainingSec > this.calloutInterruptFloorSec
    ) {
      return;
    }

    this.activeCallout = entry;
  }

  /** Alias matching table-specific state machine callout helpers. */
  public pushCallout(
    text: string,
    subtext?: string | null,
    durationSec = this.defaultCalloutSec,
    priority = 2,
  ): void {
    this.enqueueCallout(text, subtext, durationSec, priority);
  }

  public stepCallouts(dt: number): void {
    if (!this.activeCallout) {
      if (this.calloutQueue.length > 0) {
        this.activeCallout = this.calloutQueue.shift()!;
      }
      return;
    }

    this.activeCallout.remainingSec -= dt;
    if (this.activeCallout.remainingSec <= 0) {
      this.activeCallout = this.calloutQueue.length > 0 ? this.calloutQueue.shift()! : null;
    }
  }

  public clearCallouts(): void {
    this.activeCallout = null;
    this.calloutQueue.length = 0;
  }

  protected awardPoints(basePoints: number, applyMultiplier = true): number {
    if (basePoints <= 0) return 0;
    const awarded = applyMultiplier ? basePoints * this.scoreMultiplier : basePoints;
    this.score += awarded;
    return awarded;
  }

  /**
   * Bank an Extra Ball up to `maxExtraBalls`. Returns `true` if banked, `false` if already at cap.
   */
  protected awardExtraBall(): boolean {
    if (this.extraBalls >= this.maxExtraBalls) {
      return false;
    }
    this.extraBalls += 1;
    return true;
  }

  /**
   * Call when the active ball (or final remaining multiball) drains past the flippers.
   */
  protected handleFinalBallDrained(flatEndOfBallBonus = 0): void {
    if (this.machineState !== 'PLAYING') return;

    if (flatEndOfBallBonus > 0) {
      this.score += flatEndOfBallBonus;
    }
    this.scoreMultiplier = 1;
    this.onBallDrained();

    if (this.extraBalls > 0) {
      this.extraBalls -= 1;
      this.servingExtraBall = true;
      this.machineState = 'BALL_SERVE_DELAY';
      this.stateTimerSec = this.ballServeDelaySec;
      return;
    }

    this.ballsRemaining = Math.max(0, this.ballsRemaining - 1);

    if (this.ballsInTray > 0 && this.ballsRemaining > 0) {
      this.servingExtraBall = false;
      this.machineState = 'BALL_SERVE_DELAY';
      this.stateTimerSec = this.ballServeDelaySec;
      return;
    }

    this.commitRunToHighScores();
  }

  protected commitRunToHighScores(): void {
    this.lastScore = this.score;
    this.lastRunDurationMs = Math.round(this.runElapsedMs);
    this.attractElapsedSec = 0;

    if (this.highScores.isDeferredSave()) {
      const check = this.highScores.qualifiesForTop10(this.lastScore);
      if (check.qualifies) {
        this.lastRank = check.projectedRank;
        this.awaitingNameEntry = true;
      } else {
        this.lastRank = null;
        this.awaitingNameEntry = false;
      }
    } else {
      const record = this.highScores.recordScore(
        this.lastScore,
        this.lastRunDurationMs,
        this.nowFn().toISOString(),
      );
      this.lastRank = record.rank;
      this.awaitingNameEntry = false;
    }

    this.machineState = 'GAME_OVER';
    this.stateTimerSec = this.gameOverDisplaySec;
    this.onGameOver();
  }

  public async completeHighScoreEntry(name: string): Promise<void> {
    if (!this.awaitingNameEntry && this.lastScore <= 0) {
      return;
    }
    this.awaitingNameEntry = false;
    this.stateTimerSec = 3.0;
    const result = await this.highScores.submitNamedScore(
      name,
      this.lastScore,
      this.lastRunDurationMs,
    );
    this.lastRank = result.rank;
    if (this.machineState === 'GAME_OVER' && !this.awaitingNameEntry) {
      this.stateTimerSec = 3.0;
    }
  }

  public skipHighScoreEntry(): void {
    this.awaitingNameEntry = false;
    this.lastRank = null;
    this.stateTimerSec = 2.0;
  }

  public update(dt: number): readonly TEvent[] {
    const clampedDt = Math.min(Math.max(dt, 0), 0.12);

    this.stepCallouts(clampedDt);

    // Always step physics in real time (NEVER pause when stepped back to ARCADE view!)
    const events = this.physics.step(clampedDt);

    if (this.machineState === 'IDLE') {
      this.attractElapsedSec += clampedDt;
      return events;
    }

    if (this.machineState === 'GAME_OVER') {
      this.attractElapsedSec += clampedDt;
      if (!this.awaitingNameEntry) {
        this.stateTimerSec -= clampedDt;
        if (this.stateTimerSec <= 0) {
          this.machineState = 'IDLE';
          this.ballsInTray = this.ballsPerGame;
          this.ballsRemaining = 0;
          this.currentBallNumber = 0;
          this.scoreMultiplier = 1;
          this.extraBalls = 0;
          this.servingExtraBall = false;
          this.clearCallouts();
          this.onReturnToIdle();
        }
      }
      return events;
    }

    const physSnap = this.physics.getSnapshot();
    if (this.machineState === 'PLAYING' && this.isBallActivelyInPlay(physSnap, events)) {
      this.runElapsedMs += clampedDt * 1000;
    }

    for (const evt of events) {
      this.handlePhysicsEvent(evt);
    }

    if (this.machineState === 'BALL_SERVE_DELAY') {
      this.stateTimerSec -= clampedDt;
      if (this.stateTimerSec <= 0) {
        const wasExtraBall = this.servingExtraBall;
        if (this.servingExtraBall) {
          this.servingExtraBall = false;
        } else {
          this.ballsInTray = Math.max(0, this.ballsInTray - 1);
          this.currentBallNumber += 1;
        }
        this.machineState = 'PLAYING';
        this.physics.spawnBallInShooterLane();
        this.onBallServed(this.currentBallNumber, wasExtraBall);
      }
    }

    return events;
  }

  /**
   * Zero-allocation helper populating all base fields on a pre-allocated snapshot container.
   */
  protected populateBaseSnapshot(target: BaseTableSnapshot): void {
    target.machineState = this.machineState;
    target.cameraMode = this.cameraMode;
    target.score = this.score;
    target.lastScore = this.lastScore;
    target.lastRunDurationMs = this.lastRunDurationMs;
    target.lastRank = this.lastRank;
    target.awaitingNameEntry = this.awaitingNameEntry;
    target.runElapsedMs = this.runElapsedMs;
    target.currentBallNumber = this.currentBallNumber;
    target.ballsRemaining = this.ballsRemaining;
    target.ballsInTray = this.ballsInTray;
    target.extraBalls = this.extraBalls;
    target.attractElapsedSec = this.attractElapsedSec;
    target.highScores = this.highScores.getEntries();

    if (this.activeCallout !== null) {
      const c = this.activeCalloutSnapshot;
      c.text = this.activeCallout.text;
      c.subtext = this.activeCallout.subtext;
      c.remainingSec = this.activeCallout.remainingSec;
      c.totalSec = this.activeCallout.totalSec;
      c.priority = this.activeCallout.priority;
      target.activeCallout = c;
    } else {
      target.activeCallout = null;
    }
  }

  /** Override to pause `runElapsedMs` while resting on plunger or below flippers; defaults to `true` in `PLAYING`. */
  protected isBallActivelyInPlay(
    _physicsSnapshot: TPhysSnapshot,
    _events: readonly TEvent[],
  ): boolean {
    return true;
  }

  protected onRunStarted(): void {}
  protected onBallServed(_ballNumber: number, _isExtraBall: boolean): void {}
  protected onBallDrained(): void {}
  protected onGameOver(): void {}
  protected onReturnToIdle(): void {}

  protected abstract handlePhysicsEvent(event: TEvent): void;
  public abstract getSnapshot(): TSnapshot;
}
