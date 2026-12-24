import type { CameraMode, MachineState } from './GameStateMachine';
import { HighScoreStore, type HighScoreEntry } from './HighScoreStore';
import type { BatmanPhysics } from '../physics/BatmanPhysics';
import type { BatmanPhysicsEvent } from '../physics/batmanTypes';
import { BATMAN_TABLE } from '../tables/batmanLayout';

export const BATMAN_HIGHSCORE_STORAGE_KEY = 'arcade_machine2_batman_v2';

export interface DmdCallout {
  text: string;
  subtext?: string;
  remainingSec: number;
  totalSec: number;
  priority: number;
}

export interface BatmanGameSnapshot {
  machineState: MachineState;
  cameraMode: CameraMode;
  score: number;
  lastScore: number;
  lastRunDurationMs: number;
  lastRank: number | null;
  awaitingNameEntry: boolean;
  runElapsedMs: number;
  currentBallNumber: number; // 0 idle, 1..3 during run
  ballsInTray: number; // Visible physical spare balls in apron tray (0..3)
  attractElapsedSec: number;
  highScores: HighScoreEntry[];
  activeCallout: DmdCallout | null;
  audioProfileLabel: string;
}

const BALL_SERVE_DELAY_SEC = 0.85;
const GAME_OVER_DISPLAY_SEC = 5.0;
const FLIPPER_PASS_Y = 0.446;

/**
 * Real-time state machine for Machine #2 — Data East Batman (1991).
 * - Pure 3-ball arcade run with true 2-ball & 3-ball multiball trough support:
 *   `ballsInTray` tracks remaining balls of the 3-ball run (never decremented by
 *   temporary multiball trough feeds; only decremented when a new ball of the 3-ball run starts).
 * - Zero pausing when stepping back to Arcade View via Esc.
 * - Independent per-machine HighScoreStore (Name, Score, Date Set, Run Duration).
 */
export class BatmanGameStateMachine {
  private machineState: MachineState = 'IDLE';
  private cameraMode: CameraMode = 'ARCADE';

  private score = 0;
  private lastScore = 0;
  private lastRunDurationMs = 0;
  private lastRank: number | null = null;
  private awaitingNameEntry = false;
  private submittingHighScore = false;
  private runGeneration = 0;
  private runElapsedMs = 0;

  private currentBallNumber = 0;
  private ballsInTray: number = BATMAN_TABLE.ballsPerGame;

  private stateTimerSec = 0;
  private attractElapsedSec = 0;
  private activeCallout: DmdCallout | null = null;
  private audioProfileLabel = 'SYNTH';

  private readonly physics: BatmanPhysics;
  private readonly highScores: HighScoreStore;
  private readonly nowFn: () => Date;
  private readonly activeCalloutSnapshot: DmdCallout = {
    text: '',
    subtext: undefined,
    remainingSec: 0,
    totalSec: 0,
    priority: 0,
  };
  private readonly snapshotContainer: BatmanGameSnapshot;

  constructor(
    physics: BatmanPhysics,
    highScores?: HighScoreStore,
    nowFn: () => Date = () => new Date(),
  ) {
    this.physics = physics;
    this.highScores = highScores ?? new HighScoreStore(undefined, BATMAN_HIGHSCORE_STORAGE_KEY);
    this.nowFn = nowFn;
    this.snapshotContainer = {
      machineState: this.machineState,
      cameraMode: this.cameraMode,
      score: this.score,
      lastScore: this.lastScore,
      lastRunDurationMs: this.lastRunDurationMs,
      lastRank: this.lastRank,
      awaitingNameEntry: this.awaitingNameEntry,
      runElapsedMs: this.runElapsedMs,
      currentBallNumber: this.currentBallNumber,
      ballsInTray: this.ballsInTray,
      attractElapsedSec: this.attractElapsedSec,
      highScores: this.highScores.getEntries(),
      activeCallout: null,
      audioProfileLabel: this.audioProfileLabel,
    };
  }

  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public getMachineState(): MachineState {
    return this.machineState;
  }

  public getCurrentBallNumber(): number {
    return this.currentBallNumber;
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

  public restoreIdleSummary(summary: {
    lastScore?: number;
    lastRunDurationMs?: number;
    lastRank?: number | null;
    attractElapsedSec?: number;
  }): void {
    if (this.machineState !== 'IDLE') return;
    if (typeof summary.lastScore === 'number' && Number.isFinite(summary.lastScore)) {
      this.lastScore = Math.max(0, Math.round(summary.lastScore));
    }
    if (typeof summary.lastRunDurationMs === 'number' && Number.isFinite(summary.lastRunDurationMs)) {
      this.lastRunDurationMs = Math.max(0, Math.round(summary.lastRunDurationMs));
    }
    if (summary.lastRank !== undefined) {
      this.lastRank = summary.lastRank;
    }
    if (typeof summary.attractElapsedSec === 'number' && Number.isFinite(summary.attractElapsedSec)) {
      this.attractElapsedSec = Math.max(0, summary.attractElapsedSec);
    }
  }

  public selectMachine(): void {
    this.cameraMode = 'PLAY';
    if (this.submittingHighScore) return;
    if (
      this.machineState === 'IDLE' ||
      (this.machineState === 'GAME_OVER' && !this.awaitingNameEntry)
    ) {
      this.startNewRun();
    }
  }

  public stepBackToArcade(): void {
    if (this.cameraMode === 'PLAY') {
      this.cameraMode = 'ARCADE';
      this.physics.releaseAllInputs();
    }
  }

  public setAudioProfileBanner(label: string, flashDmd = true): void {
    this.audioProfileLabel = label;
    if (flashDmd) {
      this.pushCallout(`AUDIO: ${label}`, undefined, 2.2, 5);
    }
  }

  public pushCallout(text: string, subtext?: string, durationSec = 1.9, priority = 2): void {
    if (
      this.activeCallout &&
      this.activeCallout.priority > priority &&
      this.activeCallout.remainingSec > 0.4
    ) {
      return;
    }
    this.activeCallout = {
      text: text.toUpperCase(),
      subtext: subtext?.toUpperCase(),
      remainingSec: durationSec,
      totalSec: durationSec,
      priority,
    };
  }

  public startNewRun(): void {
    this.runGeneration += 1;
    this.physics.resetTableFeatures();
    this.score = 0;
    this.runElapsedMs = 0;
    this.awaitingNameEntry = false;
    this.submittingHighScore = false;
    this.currentBallNumber = 1;
    // Ball 1 moves from apron tray to shooter lane -> 2 spare balls remain in tray
    this.ballsInTray = BATMAN_TABLE.ballsPerGame - 1;
    this.machineState = 'PLAYING';
    this.stateTimerSec = 0;
    this.activeCallout = null;
    this.physics.spawnBallInShooterLane();
    this.pushCallout('BATMAN 1991', 'SKILL SHOT LIT', 2.2, 3);
    void this.highScores.beginSession();
  }

  public async completeHighScoreEntry(name: string): Promise<void> {
    if (!this.awaitingNameEntry || this.lastScore <= 0 || this.submittingHighScore) {
      return;
    }
    const gen = this.runGeneration;
    const scoreToSubmit = this.lastScore;
    const durationToSubmit = this.lastRunDurationMs;
    this.awaitingNameEntry = false;
    this.submittingHighScore = true;
    this.stateTimerSec = 3.0;
    try {
      const result = await this.highScores.submitNamedScore(
        name,
        scoreToSubmit,
        durationToSubmit,
      );
      if (this.runGeneration === gen) {
        this.lastRank = result.rank;
        if (this.machineState === 'GAME_OVER' && !this.awaitingNameEntry) {
          this.stateTimerSec = 3.0;
        }
      }
    } finally {
      if (this.runGeneration === gen) {
        this.submittingHighScore = false;
      }
    }
  }

  public skipHighScoreEntry(): void {
    if (!this.awaitingNameEntry || this.submittingHighScore) return;
    this.awaitingNameEntry = false;
    this.lastRank = null;
    this.stateTimerSec = 2.0;
    this.highScores.clearActiveSession();
  }

  public update(dt: number): BatmanPhysicsEvent[] {
    const clampedDt = Math.min(Math.max(dt, 0), 0.12);

    if (this.activeCallout) {
      this.activeCallout.remainingSec -= clampedDt;
      if (this.activeCallout.remainingSec <= 0) {
        this.activeCallout = null;
      }
    }

    // Always step physics in real time (NO PAUSING in Arcade View or when playing Machine #1!)
    const events = this.physics.step(clampedDt);

    if (this.machineState === 'IDLE') {
      this.attractElapsedSec += clampedDt;
      return events;
    }

    if (this.machineState === 'GAME_OVER') {
      this.attractElapsedSec += clampedDt;
      if (!this.awaitingNameEntry && !this.submittingHighScore) {
        this.stateTimerSec -= clampedDt;
        if (this.stateTimerSec <= 0) {
          this.machineState = 'IDLE';
          this.ballsInTray = BATMAN_TABLE.ballsPerGame;
          this.currentBallNumber = 0;
          this.activeCallout = null;
        }
      }
      return events;
    }

    // Only run the elapsed timer while at least one ball is genuinely in active play (pauses when past flippers or waiting on plunger; resumes on plunger release)
    const physSnap = this.physics.getSnapshot();
    const launchedThisStep = events.some((e) => e.type === 'ball_launched');
    const ballInPlay =
      this.machineState === 'PLAYING' &&
      (launchedThisStep ||
        physSnap.balls.some(
          (b) =>
            (b.inShooterLane && !b.settledOnPlunger) ||
            (!b.inShooterLane && b.y <= FLIPPER_PASS_Y),
        ));
    if (ballInPlay) {
      this.runElapsedMs += clampedDt * 1000;
    }

    for (const evt of events) {
      this.handlePhysicsEvent(evt);
    }

    if (this.machineState === 'BALL_SERVE_DELAY') {
      this.stateTimerSec -= clampedDt;
      if (this.stateTimerSec <= 0) {
        this.ballsInTray = Math.max(0, this.ballsInTray - 1);
        this.currentBallNumber += 1;
        this.machineState = 'PLAYING';
        this.activeCallout = null;
        this.physics.spawnBallInShooterLane();
        this.pushCallout(`BALL ${this.currentBallNumber}`, 'SKILL SHOT LIT', 1.8, 2);
      }
    }

    return events;
  }

  private handlePhysicsEvent(evt: BatmanPhysicsEvent): void {
    if (this.machineState !== 'PLAYING') return;
    switch (evt.type) {
      case 'skill_shot_awarded':
        this.score += evt.points;
        this.pushCallout('SKILL SHOT!', `+${evt.points.toLocaleString('en-US')}`, 2.1, 4);
        break;
      case 'rollover_hit':
      case 'bumper_hit':
      case 'slingshot_hit':
      case 'standup_hit':
        this.score += evt.points;
        break;
      case 'top_lanes_cleared':
        this.score += evt.points;
        this.pushCallout(`BONUS ${evt.bonusMultiplier}X!`, `+${evt.points.toLocaleString('en-US')}`, 1.8, 3);
        break;
      case 'museum_letter_hit':
        this.score += evt.points;
        this.pushCallout(`MUSEUM: ${'BATMAN'.slice(0, evt.letterIndex + 1)}`, undefined, 1.2, 1);
        break;
      case 'museum_wall_dropped':
        this.pushCallout('MUSEUM OPEN!', 'SHOOT LOCK', 2.4, 4);
        break;
      case 'museum_lock_staged':
        if (evt.lockCount === 1) {
          this.pushCallout('MUSEUM LOCK!', 'LOCK BALL 2', 2.0, 4);
        }
        break;
      case 'multiball_started':
        if (evt.stage === 'three_ball') {
          this.pushCallout('MUSEUM MULTIBALL!', 'JACKPOT LIT', 3.0, 5);
        } else if (evt.source === 'instant_2_ball') {
          this.pushCallout('INSTANT 2-BALL!', 'MULTIBALL', 2.4, 4);
        } else {
          this.pushCallout('2-BALL MULTIBALL!', 'LOCK BOTH BALLS', 2.6, 4);
        }
        break;
      case 'batcave_ramp_completed':
        this.score += evt.points;
        this.pushCallout(
          evt.award === 'MUSEUM_JACKPOT' ? 'JACKPOT!' : evt.callout,
          evt.award === 'MUSEUM_JACKPOT' ? evt.callout : 'BATCAVE!',
          evt.award === 'MUSEUM_JACKPOT' ? 3.0 : 2.1,
          evt.award === 'MUSEUM_JACKPOT' ? 5 : 4,
        );
        break;
      case 'joker_hole_hit':
        this.score += evt.points;
        this.pushCallout(
          evt.shootJokerStarted ? 'SHOOT JOKER!' : evt.callout,
          evt.shootJokerStarted ? '4 MILLION!' : 'JOKER JUMP',
          2.3,
          4,
        );
        break;
      case 'mystery_award':
        if (evt.doubleScore) {
          const bonus = Math.min(5_000_000, Math.max(500_000, this.score));
          this.score += bonus;
          this.pushCallout('DOUBLE SCORE!', `+${bonus.toLocaleString('en-US')}`, 2.3, 4);
        } else {
          this.score += evt.points;
          this.pushCallout(evt.callout, 'MYSTERY', 2.0, 3);
        }
        break;
      case 'standup_bank_cleared':
        this.score += evt.points;
        this.pushCallout(evt.callout, undefined, 2.0, 3);
        break;
      case 'ball_saved':
        this.pushCallout('BALL SAVED!', 'SHOOT AGAIN', 2.0, 4);
        break;
      case 'ball_drained':
        // Only end the current ball when ALL active balls (including multiball) have drained!
        if (evt.remainingActiveBalls === 0) {
          this.handleFinalBallDrained();
        }
        break;
      default:
        break;
    }
  }

  private handleFinalBallDrained(): void {
    if (this.machineState !== 'PLAYING') return;

    // Award End-of-Ball Bonus * Bonus Multiplier (1x / 2x / 4x / 6x) — forfeited on TILT
    const snap = this.physics.getSnapshot();
    const tilted = this.physics.isTilted();
    const endBonus = tilted ? 0 : snap.endOfBallBaseBonus * snap.bonusMultiplier;
    this.score += endBonus;
    if (tilted) {
      this.pushCallout('TILT', 'NO BONUS', 1.5, 4);
    } else {
      this.pushCallout(`BONUS ${snap.bonusMultiplier}X`, `+${endBonus.toLocaleString('en-US')}`, 1.6, 3);
    }

    if (this.ballsInTray > 0) {
      this.machineState = 'BALL_SERVE_DELAY';
      this.stateTimerSec = BALL_SERVE_DELAY_SEC;
    } else {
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
        this.machineState = 'GAME_OVER';
        this.stateTimerSec = GAME_OVER_DISPLAY_SEC;
      } else {
        const record = this.highScores.recordScore(
          this.lastScore,
          this.lastRunDurationMs,
          this.nowFn().toISOString(),
        );
        this.lastRank = record.rank;
        this.awaitingNameEntry = false;
        this.machineState = 'GAME_OVER';
        this.stateTimerSec = GAME_OVER_DISPLAY_SEC;
      }
    }
  }

  public getSnapshot(): BatmanGameSnapshot {
    const snap = this.snapshotContainer;
    snap.machineState = this.machineState;
    snap.cameraMode = this.cameraMode;
    snap.score = this.score;
    snap.lastScore = this.lastScore;
    snap.lastRunDurationMs = this.lastRunDurationMs;
    snap.lastRank = this.lastRank;
    snap.awaitingNameEntry = this.awaitingNameEntry;
    snap.runElapsedMs = this.runElapsedMs;
    snap.currentBallNumber = this.currentBallNumber;
    snap.ballsInTray = this.ballsInTray;
    snap.attractElapsedSec = this.attractElapsedSec;
    snap.highScores = this.highScores.getEntries();
    if (this.activeCallout !== null) {
      const c = this.activeCalloutSnapshot;
      c.text = this.activeCallout.text;
      c.subtext = this.activeCallout.subtext;
      c.remainingSec = this.activeCallout.remainingSec;
      c.totalSec = this.activeCallout.totalSec;
      c.priority = this.activeCallout.priority;
      snap.activeCallout = c;
    } else {
      snap.activeCallout = null;
    }
    snap.audioProfileLabel = this.audioProfileLabel;
    return snap;
  }
}
