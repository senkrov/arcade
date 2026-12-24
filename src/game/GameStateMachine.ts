import { TABLE } from '../config/tableLayout';
import type { PinballPhysics } from '../physics/PinballPhysics';
import {
  SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS,
  SPACE_CADET_MAX_EXTRA_BALLS_BANKED,
  SPACE_CADET_MAX_EXTRA_BALLS_PER_GAME,
} from '../physics/spaceCadetDifficulty';
import type { PhysicsEvent } from '../physics/types';
import { HighScoreStore, type HighScoreEntry } from './HighScoreStore';

export type MachineState = 'IDLE' | 'PLAYING' | 'BALL_SERVE_DELAY' | 'PAUSED' | 'GAME_OVER';
export type CameraMode = 'ARCADE' | 'PLAY';

export interface GameSnapshot {
  machineState: MachineState;
  cameraMode: CameraMode;
  score: number;
  lastScore: number;
  lastRunDurationMs: number;
  lastRank: number | null;
  awaitingNameEntry: boolean;
  runElapsedMs: number;
  currentBallNumber: number; // 0 when idle, 1..3 during play
  ballsInTray: number; // Visible physical pinballs waiting in lower apron tray (0..3)
  attractElapsedSec: number;
  highScores: HighScoreEntry[];
  scoreMultiplier: number;
  calloutText: string | null;
  calloutSubtext: string | null;
  extraBallsBanked: number;
}

const BALL_SERVE_DELAY_SEC = 0.75;
const GAME_OVER_DISPLAY_SEC = 5.0;
const DEFAULT_CALLOUT_SEC = 2.2;
const FLIPPER_PASS_Y = 0.445;

/**
 * Real-time arcade pinball state machine for Machine #1 (Space Cadet).
 * Enforces:
 * - Pure 3-ball arcade run lifecycle + authentic Space Cadet Extra Balls & Re-Deploy Ball Saver
 * - Multiplier scaling convention: PinballPhysics emits base/award points; GameStateMachine
 *   applies `scoreMultiplier` (1x/2x/3x/5x/10x) to all standard hit & feature events, while
 *   accumulated pools (`bonus_collected` and `ball_drained.crashBonus`) pay out flat (1x).
 * - Short 2.2s diegetic backbox callouts (`calloutText` / `calloutSubtext`) — zero 2D HUD overlays
 * - Zero pausing when stepping back to Arcade View via Esc
 * - Automatic transition into Idle/Attract mode once all balls drain
 * - Persistent local & server-synced high scores (name + score + dateSet + runDurationMs)
 */
export class GameStateMachine {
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
  private ballsInTray: number = TABLE.ballsPerGame; // 3 resting in tray during idle

  private scoreMultiplier = 1;
  private extraBallsBanked = 0;
  private extraBallsEarnedThisGame = 0;
  private servingExtraBall = false;

  private calloutText: string | null = null;
  private calloutSubtext: string | null = null;
  private calloutTimerSec = 0;
  private calloutPriority = 0;

  private stateTimerSec = 0;
  private attractElapsedSec = 0;

  private readonly physics: PinballPhysics;
  private readonly highScores: HighScoreStore;
  private readonly nowFn: () => Date;
  private readonly snapshotContainer: GameSnapshot;

  constructor(
    physics: PinballPhysics,
    highScores: HighScoreStore,
    nowFn: () => Date = () => new Date(),
  ) {
    this.physics = physics;
    this.highScores = highScores;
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
      scoreMultiplier: this.scoreMultiplier,
      calloutText: this.calloutText,
      calloutSubtext: this.calloutSubtext,
      extraBallsBanked: this.extraBallsBanked,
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

  private pushCallout(
    text: string,
    subtext?: string,
    durationSec = DEFAULT_CALLOUT_SEC,
    priority = 2,
  ): void {
    if (
      this.calloutText !== null &&
      this.calloutPriority > priority &&
      this.calloutTimerSec > 0.35
    ) {
      return;
    }
    this.calloutText = text.toUpperCase();
    this.calloutSubtext = subtext ? subtext.toUpperCase() : null;
    this.calloutTimerSec = durationSec;
    this.calloutPriority = priority;
  }

  private clearCallout(): void {
    this.calloutText = null;
    this.calloutSubtext = null;
    this.calloutTimerSec = 0;
    this.calloutPriority = 0;
  }

  /**
   * Called when the player clicks/selects the pinball machine.
   * Transitions smoothly to Play View and starts a new run if idle/game over (and not awaiting name entry),
   * or resumes control seamlessly if a run is already live.
   */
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

  /**
   * Called on Esc: smoothly steps camera back to Arcade View WITHOUT pausing physics or timers.
   * Releases physical player hand inputs (flippers/plunger) since the player stepped away.
   */
  public stepBackToArcade(): void {
    if (this.cameraMode === 'PLAY') {
      this.cameraMode = 'ARCADE';
      this.physics.releaseAllInputs();
    }
  }

  public startNewRun(): void {
    this.runGeneration += 1;
    this.physics.resetTableFeatures();
    this.score = 0;
    this.runElapsedMs = 0;
    this.awaitingNameEntry = false;
    this.submittingHighScore = false;
    this.currentBallNumber = 1;
    // Ball 1 leaves the tray into the shooter lane -> 2 spare balls visible in tray
    this.ballsInTray = TABLE.ballsPerGame - 1;
    this.scoreMultiplier = 1;
    this.extraBallsBanked = 0;
    this.extraBallsEarnedThisGame = 0;
    this.servingExtraBall = false;
    this.clearCallout();
    this.machineState = 'PLAYING';
    this.stateTimerSec = 0;
    this.physics.setDifficultyScore(0);
    this.physics.spawnBallInShooterLane();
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

  public update(dt: number): PhysicsEvent[] {
    const clampedDt = Math.min(Math.max(dt, 0), 0.12);

    // Always step physics in real time (NO PAUSING in Arcade View!)
    const events = this.physics.step(clampedDt);

    if (this.calloutTimerSec > 0) {
      this.calloutTimerSec -= clampedDt;
      if (this.calloutTimerSec <= 0) {
        this.clearCallout();
      }
    }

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
          this.ballsInTray = TABLE.ballsPerGame;
          this.currentBallNumber = 0;
          this.scoreMultiplier = 1;
          this.extraBallsBanked = 0;
          this.extraBallsEarnedThisGame = 0;
          this.clearCallout();
        }
      }
      return events;
    }

    // Only run the elapsed timer while a ball is genuinely in active play (pauses when past flippers or waiting on plunger; resumes on plunger release)
    const physSnap = this.physics.getSnapshot();
    const launchedThisStep = events.some((e) => e.type === 'ball_launched');
    const ballInPlay =
      this.machineState === 'PLAYING' &&
      physSnap.ballActive &&
      (launchedThisStep ||
        (physSnap.inShooterLane && !physSnap.plungerSettled) ||
        (!physSnap.inShooterLane && (physSnap.ballCaptured || physSnap.ballY <= FLIPPER_PASS_Y)));
    if (ballInPlay) {
      this.runElapsedMs += clampedDt * 1000;
    }

    for (const evt of events) {
      this.handlePhysicsEvent(evt);
    }

    // Keep physics difficulty scaling continuously synced with the live run score
    if (this.machineState === 'PLAYING' || this.machineState === 'BALL_SERVE_DELAY') {
      this.physics.setDifficultyScore(this.score);
    }

    if (this.machineState === 'BALL_SERVE_DELAY') {
      this.stateTimerSec -= clampedDt;
      if (this.stateTimerSec <= 0) {
        if (this.servingExtraBall) {
          this.servingExtraBall = false;
        } else {
          this.ballsInTray = Math.max(0, this.ballsInTray - 1);
          this.currentBallNumber += 1;
        }
        this.machineState = 'PLAYING';
        // Fresh ball served straight into shooter lane with zero free launch ball save
        this.physics.spawnBallInShooterLane(false);
      }
    }

    return events;
  }

  private addScaledPoints(basePoints: number): number {
    const awarded = basePoints * this.scoreMultiplier;
    this.score += awarded;
    return awarded;
  }

  private handlePhysicsEvent(evt: PhysicsEvent): void {
    if (this.machineState !== 'PLAYING') return;
    switch (evt.type) {
      case 'bumper_hit':
      case 'slingshot_hit':
      case 'drop_target_hit':
      case 'standup_target_hit':
      case 'spinner_tick':
        this.addScaledPoints(evt.points);
        break;
      case 'rollover_hit': {
        const awarded = this.addScaledPoints(evt.points);
        if (evt.isSkillShot && awarded > 0) {
          this.pushCallout('SKILL SHOT!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
        }
        break;
      }
      case 'drop_bank_cleared': {
        const awarded = this.addScaledPoints(evt.bonus);
        if (evt.rewardLabel) {
          this.pushCallout(
            evt.rewardLabel,
            awarded > 0 ? `+${awarded.toLocaleString()}` : undefined,
            DEFAULT_CALLOUT_SEC,
            3,
          );
        }
        break;
      }
      case 'standup_set_cleared': {
        const awarded = this.addScaledPoints(evt.bonus);
        if (evt.rewardLabel) {
          this.pushCallout(
            evt.rewardLabel,
            `+${awarded.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            3,
          );
        }
        break;
      }
      case 'top_lanes_cleared': {
        const awarded = this.addScaledPoints(evt.bonus);
        this.pushCallout(
          'ATTACK BUMPERS UP!',
          `+${awarded.toLocaleString()}`,
          DEFAULT_CALLOUT_SEC,
          3,
        );
        break;
      }
      case 'launch_lanes_cleared': {
        const awarded = this.addScaledPoints(evt.bonus);
        this.pushCallout(
          'LAUNCH BUMPERS UP!',
          `+${awarded.toLocaleString()}`,
          DEFAULT_CALLOUT_SEC,
          3,
        );
        break;
      }
      case 'fuel_refilled': {
        const awarded = this.addScaledPoints(evt.bonus);
        this.pushCallout(
          'FUEL FULL!',
          awarded > 0 ? `+${awarded.toLocaleString()}` : undefined,
          DEFAULT_CALLOUT_SEC,
          2,
        );
        break;
      }
      case 'space_warp_lit': {
        const awarded = this.addScaledPoints(evt.points);
        this.pushCallout(
          'SPACE WARP!',
          `INLANES 15K +${awarded.toLocaleString()}`,
          DEFAULT_CALLOUT_SEC,
          3,
        );
        break;
      }
      case 'bonus_collected': {
        this.score += evt.bonus;
        this.pushCallout(
          'BONUS COLLECTED!',
          `+${evt.bonus.toLocaleString()}`,
          DEFAULT_CALLOUT_SEC,
          4,
        );
        break;
      }
      case 'ramp_completed': {
        const awarded = this.addScaledPoints(evt.points);
        if (evt.isReflexShot) {
          this.pushCallout('REFLEX SHOT!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
        } else {
          this.pushCallout('LAUNCH RAMP!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 2);
        }
        break;
      }
      case 'hyperspace_hit': {
        const flat = evt.flatPoints ?? 0;
        const scalable = Math.max(0, evt.points - flat);
        if (flat > 0) {
          this.score += flat;
        }
        const awarded = flat + (scalable > 0 ? this.addScaledPoints(scalable) : 0);
        if (evt.isReflexShot) {
          this.pushCallout(
            'REFLEX SHOT!',
            `${evt.rewardLabel} +${awarded.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            4,
          );
        } else {
          this.pushCallout(
            'HYPERSPACE!',
            `${evt.rewardLabel} +${awarded.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            4,
          );
        }
        break;
      }
      case 'gravity_well_captured': {
        const awarded = this.addScaledPoints(evt.points);
        this.pushCallout('GRAVITY WELL!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
        break;
      }
      case 'black_hole_captured': {
        const awarded = this.addScaledPoints(evt.points);
        this.pushCallout('BLACK HOLE!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
        break;
      }
      case 'wormhole_entered': {
        const awarded = this.addScaledPoints(evt.points);
        if (evt.replayAwarded) {
          this.pushCallout(
            'WORMHOLE!',
            `REPLAY +${awarded.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            4,
          );
        } else if (evt.teleported) {
          this.pushCallout(
            'WORMHOLE!',
            `TELEPORT +${awarded.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            4,
          );
        } else {
          this.pushCallout('WORMHOLE!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 3);
        }
        break;
      }
      case 'kickback_fired':
        this.pushCallout('KICKBACK!', `${evt.side.toUpperCase()} SAVED`, DEFAULT_CALLOUT_SEC, 3);
        break;
      case 'kickback_armed':
        this.pushCallout('KICKBACK ARMED!', `${evt.side.toUpperCase()} LANE`, DEFAULT_CALLOUT_SEC, 2);
        break;
      case 'center_post_changed':
        if (evt.up) {
          const secLabel = evt.durationSec ? `${Math.round(evt.durationSec)}S` : 'BRIEF';
          const sub =
            evt.maxHits && evt.maxHits > 0
              ? `${secLabel} • ${evt.maxHits}-HIT SHIELD`
              : `${secLabel} SHIELD`;
          this.pushCallout('CENTER POST UP!', sub, DEFAULT_CALLOUT_SEC, 3);
        }
        break;
      case 'extra_ball_awarded':
        if (
          this.extraBallsBanked < SPACE_CADET_MAX_EXTRA_BALLS_BANKED &&
          this.extraBallsEarnedThisGame < SPACE_CADET_MAX_EXTRA_BALLS_PER_GAME
        ) {
          this.extraBallsBanked += 1;
          this.extraBallsEarnedThisGame += 1;
          this.pushCallout(
            'EXTRA BALL!',
            'SHOOT AGAIN NEXT DRAIN',
            DEFAULT_CALLOUT_SEC,
            5,
          );
        } else {
          this.score += SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS;
          this.pushCallout(
            'EXTRA BALL BONUS!',
            `+${SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS.toLocaleString()}`,
            DEFAULT_CALLOUT_SEC,
            4,
          );
        }
        break;
      case 'difficulty_changed':
        this.pushCallout(
          evt.label,
          evt.level >= 5 ? 'MAX SPEED • NO SHIELDS' : 'TABLE SPEED INCREASED',
          DEFAULT_CALLOUT_SEC,
          4,
        );
        break;
      case 'multiplier_changed':
        this.scoreMultiplier = evt.multiplier;
        if (evt.multiplier > 1) {
          this.pushCallout(
            `${evt.multiplier}X MULTIPLIER`,
            'SCORE BOOSTED',
            DEFAULT_CALLOUT_SEC,
            4,
          );
        }
        break;
      case 'skill_shot_awarded': {
        const awarded = this.addScaledPoints(evt.points);
        this.pushCallout('SKILL SHOT!', `+${awarded.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
        break;
      }
      case 'mission_started':
        this.pushCallout(evt.missionName, 'MISSION STARTED', DEFAULT_CALLOUT_SEC, 4);
        break;
      case 'mission_completed':
        // Authentic Windows rule: Mission payouts are flat 1x (never multiplied by Field Multiplier)
        this.score += evt.rewardPoints;
        this.pushCallout(
          'MISSION COMPLETE!',
          `${evt.missionName} +${evt.rewardPoints.toLocaleString()}`,
          DEFAULT_CALLOUT_SEC,
          5,
        );
        break;
      case 'mission_aborted':
        if (evt.reason === 'out_of_fuel') {
          this.pushCallout('OUT OF FUEL!', 'MISSION ABORTED', DEFAULT_CALLOUT_SEC, 5);
        }
        break;
      case 'rank_changed':
        if (evt.delta > 0) {
          this.pushCallout('RANK UP!', evt.rankName, DEFAULT_CALLOUT_SEC, 5);
        } else if (evt.delta < 0) {
          this.pushCallout('TIME WARP!', evt.rankName, DEFAULT_CALLOUT_SEC, 5);
        }
        break;
      case 'ball_redeployed':
        this.pushCallout(
          evt.source === 'wormhole_replay' ? 'REPLAY BALL!' : 'BALL SAVED!',
          'SHOOT AGAIN',
          DEFAULT_CALLOUT_SEC,
          5,
        );
        break;
      case 'ball_drained':
        this.handleBallDrained(evt.crashBonus);
        break;
      default:
        break;
    }
  }

  private handleBallDrained(crashBonus: number): void {
    if (this.machineState !== 'PLAYING') return;

    this.score += crashBonus;
    this.scoreMultiplier = 1;

    if (this.extraBallsBanked > 0) {
      this.extraBallsBanked -= 1;
      this.servingExtraBall = true;
      this.machineState = 'BALL_SERVE_DELAY';
      this.stateTimerSec = BALL_SERVE_DELAY_SEC;
      this.pushCallout(
        'EXTRA BALL!',
        crashBonus > 0 ? `CRASH BONUS +${crashBonus.toLocaleString()}` : 'SHOOT AGAIN',
        DEFAULT_CALLOUT_SEC,
        5,
      );
      return;
    }

    if (crashBonus > 0) {
      this.pushCallout('CRASH BONUS', `+${crashBonus.toLocaleString()}`, DEFAULT_CALLOUT_SEC, 4);
    }

    if (this.ballsInTray > 0) {
      // Serve the next ball after a brief mechanical trough-kick pause
      this.servingExtraBall = false;
      this.machineState = 'BALL_SERVE_DELAY';
      this.stateTimerSec = BALL_SERVE_DELAY_SEC;
    } else {
      // All balls drained -> finalize run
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

  public getSnapshot(): GameSnapshot {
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
    snap.scoreMultiplier = this.scoreMultiplier;
    snap.calloutText = this.calloutText;
    snap.calloutSubtext = this.calloutSubtext;
    snap.extraBallsBanked = this.extraBallsBanked;
    return snap;
  }
}
