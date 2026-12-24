import type { ScoreSubmissionMeta } from '../../game/HighScoreStore';
import type {
  ArcadeCrtGameEngine,
  ArcadeCrtHudDetails,
  ArcadeCrtInputState,
  ArcadeCrtSnapshot,
} from '../core';
import type {
  HudFeatureChip,
  HudFeatureChipTone,
  HudProgressPip,
  HudScoreFeedItem,
} from '../../ui/holographicTypes';
import {
  CLASSIC_FORMATION_SLOTS,
  GALAGA_DUAL_MAX_X,
  GALAGA_DUAL_MIN_X,
  GALAGA_DUAL_SPACING,
  GALAGA_EXTRA_LIFE_FIRST,
  GALAGA_EXTRA_LIFE_SECOND,
  GALAGA_EXTRA_LIFE_STEP,
  GALAGA_LOGICAL_H,
  GALAGA_LOGICAL_W,
  GALAGA_MAX_SHOTS_DUAL,
  GALAGA_MAX_SHOTS_SINGLE,
  GALAGA_PLAYER_BULLET_SPEED,
  GALAGA_PLAYER_MAX_X,
  GALAGA_PLAYER_MIN_X,
  GALAGA_PLAYER_SPEED,
  GALAGA_PLAYER_Y,
  buildChallengingWavePath,
  buildWaveEntryPath,
  getEnemyKillPoints,
  getStageDifficulty,
  sampleBezierPath,
  type CubicBezierSegment,
  type GalagaAudioEvent,
  type GalagaAudioEventType,
  type GalagaEnemyKind,
  type StageDifficultyProfile,
  type Vec2,
} from './galagaSpec';

export type GalagaPhase =
  | 'STAGE_INTRO'
  | 'WAVE_ENTRY'
  | 'FORMATION_PLAY'
  | 'PLAYER_RESPAWN'
  | 'CHALLENGING_TALLY'
  | 'RESULTS_TALLY';

export type GalagaEnemyState =
  | 'ENTERING'
  | 'FORMATION'
  | 'DIVING'
  | 'TRACTOR_APPROACH'
  | 'TRACTOR_BEAM'
  | 'RETURNING'
  | 'CHALLENGING_FLIGHT';

export interface GalagaEnemy {
  id: number;
  slotIndex: number;
  row: number;
  col: number;
  kind: GalagaEnemyKind;
  hp: number;
  maxHp: number;
  state: GalagaEnemyState;
  x: number;
  y: number;
  angleRad: number;
  alive: boolean;
  path: readonly CubicBezierSegment[];
  pathTimeSec: number;
  shotsRemaining: number;
  nextShotDelaySec: number;
  diveEscortCount: number;
  escortBossId: number | null;
  hasCapturedShip: boolean;
  tractorTimerSec: number;
  tractorDurationSec: number;
  tractorBeamProgress: number; // 0..1 visual cone opening
  tractorTickAccumSec: number;
  challengingWaveIndex: number;
}

export interface GalagaBullet {
  x: number;
  y: number;
  vx: number;
  vy: number;
  friendly: boolean;
}

export interface GalagaCapturedShip {
  bossId: number;
  state: 'PULLING' | 'ATTACHED' | 'RESCUING' | 'ROGUE_DIVING';
  x: number;
  y: number;
  startX: number;
  startY: number;
  vx: number;
  vy: number;
  angleRad: number;
  timerSec: number;
}

export interface GalagaExplosion {
  x: number;
  y: number;
  elapsedSec: number;
  durationSec: number;
  isPlayer: boolean;
}

export interface GalagaScorePopup {
  x: number;
  y: number;
  text: string;
  color: string;
  elapsedSec: number;
  durationSec: number;
}

export interface GalagaStar {
  x: number;
  y: number;
  speed: number;
  color: string;
  phase: number;
}

export interface GalagaRenderView {
  readonly phase: GalagaPhase;
  readonly stage: number;
  readonly isChallenging: boolean;
  readonly score: number;
  readonly lives: number;
  readonly maxLivesDisplay: number;
  readonly dualFighter: boolean;
  readonly playerAlive: boolean;
  readonly playerX: number;
  readonly playerY: number;
  readonly respawnInvulnSec: number;
  readonly wingAnimFrame: 0 | 1;
  readonly elapsedSec: number;
  readonly phaseTimerSec: number;
  readonly enemies: readonly GalagaEnemy[];
  readonly playerBullets: readonly GalagaBullet[];
  readonly enemyBullets: readonly GalagaBullet[];
  readonly capturedShip: GalagaCapturedShip | null;
  readonly explosions: readonly GalagaExplosion[];
  readonly popups: readonly GalagaScorePopup[];
  readonly stars: readonly GalagaStar[];
  readonly bannerTitle: string;
  readonly bannerSubtitle: string;
  readonly bannerTimerSec: number;
  readonly shotsFired: number;
  readonly hits: number;
  readonly challengingHits: number;
  readonly challengingTotal: number;
  readonly challengingDisplayedHits: number;
  readonly challengingBonusAwarded: number;
  readonly challengingPerfect: boolean;
  readonly isAttractMode: boolean;
}

const STAR_COLORS = ['#ffffff', '#38bdf8', '#fde047', '#f87171', '#a5b4fc'];

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createStarfield(seed: number, count = 64): GalagaStar[] {
  const rng = createMulberry32(seed);
  const stars: GalagaStar[] = [];
  for (let i = 0; i < count; i++) {
    const layer = i % 3;
    stars.push({
      x: Math.floor(rng() * GALAGA_LOGICAL_W),
      y: rng() * GALAGA_LOGICAL_H,
      speed: layer === 0 ? 18 : layer === 1 ? 35 : 58,
      color: STAR_COLORS[Math.floor(rng() * STAR_COLORS.length)],
      phase: rng() * Math.PI * 2,
    });
  }
  return stars;
}

export type GalagaFrameRenderCallback = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: Readonly<GalagaRenderView>,
  state: Readonly<ArcadeCrtSnapshot>,
  tier: 'SHELL' | 'FULL',
) => void;

export interface GalagaEngineOptions {
  seed?: number;
  isAttractChild?: boolean;
  renderCallback?: GalagaFrameRenderCallback;
}

/**
 * Authentic 1981 Galaga Fixed-Timestep Simulation Engine (60 Hz, 224x288 logical playfield).
 * Zero Rapier or DOM dependencies—100% deterministic & headless-testable.
 */
export class GalagaEngine implements ArcadeCrtGameEngine<GalagaAudioEvent> {
  public readonly logicalWidth = GALAGA_LOGICAL_W;
  public readonly logicalHeight = GALAGA_LOGICAL_H;

  private readonly baseSeed: number;
  private readonly isAttractChild: boolean;
  private readonly renderCallback?: GalagaFrameRenderCallback;
  private rng: () => number;

  private phase: GalagaPhase = 'STAGE_INTRO';
  private stage = 1;
  private difficulty: StageDifficultyProfile = getStageDifficulty(1);
  private score = 0;
  private lives = 3;
  private nextExtraLifeScore = GALAGA_EXTRA_LIFE_FIRST;
  private dualFighter = false;
  private playerAlive = true;
  private playerX = GALAGA_LOGICAL_W * 0.5;
  private respawnInvulnSec = 0;
  private runFinished = false;

  private elapsedSec = 0;
  private formationClockSec = 0;
  private phaseTimerSec = 0;
  private fireCooldownSec = 0;
  private diveCooldownSec = 1.6;
  private nextEnemyId = 1;

  // Wave & Challenging Stage spawning state
  private currentSquadIdx = 0;
  private squadSpawnedCount = 0;
  private nextSpawnTimerSec = 0;
  private squadClearDelaySec = 0;
  private challengingHits = 0;
  private challengingTotal = 40;
  private challengingDisplayedHits = 0;
  private challengingBonusAwarded = 0;
  private challengingBonusApplied = false;
  private challengingPerfect = false;
  private challengingTallyTickSec = 0;
  private readonly challengingWaveKills: [number, number, number, number, number] = [0, 0, 0, 0, 0];

  // Telemetry & scoring counters (verified by D1 /api/scores!)
  private shotsFired = 0;
  private hits = 0;
  private challengingStagesCleared = 0;
  private dualFighterRescues = 0;

  // Callout & cabinet feedback state
  private bannerTitle = '';
  private bannerSubtitle = '';
  private bannerTimerSec = 0;
  private hudCalloutTitle = '';
  private hudCalloutSub = '';
  private hudCalloutTimerSec = 0;
  private readonly scoreFeed: HudScoreFeedItem[] = [];
  private nextScoreFeedId = 1;
  private pendingDragPx = 0;
  private visualStickX = 0;
  private visualFirePressed = false;
  private visualFirePulseSec = 0;

  // Live entities
  private readonly enemies: GalagaEnemy[] = [];
  private readonly playerBullets: GalagaBullet[] = [];
  private readonly enemyBullets: GalagaBullet[] = [];
  private capturedShip: GalagaCapturedShip | null = null;
  private readonly explosions: GalagaExplosion[] = [];
  private readonly popups: GalagaScorePopup[] = [];
  private readonly stars: GalagaStar[];

  // Reusable scratch containers (0 steady-frame GC churn)
  private readonly stepEventsOut: GalagaAudioEvent[] = [];
  private readonly tmpPos: Vec2 = { x: 0, y: 0 };
  private readonly tmpTan: Vec2 = { x: 0, y: 0 };
  private readonly tmpLeadPos: Vec2 = { x: 0, y: 0 };
  private readonly hudPipsPool: HudProgressPip[] = [];
  private readonly hudChipsPool: HudFeatureChip[] = [];

  // Dedicated autonomous AI demo engine for live Lobby Attract Mode (`SHELL` & `IDLE`)
  private attractEngine: GalagaEngine | null = null;
  private attractAccumSec = 0;
  private attractAiInput: ArcadeCrtInputState = {
    moveX: 0,
    moveY: 0,
    dragDeltaX: 0,
    fireHeld: false,
    fireJustPressed: false,
    autoFireEnabled: true,
  };

  constructor(options?: GalagaEngineOptions) {
    this.baseSeed = options?.seed ?? 198109;
    this.isAttractChild = Boolean(options?.isAttractChild);
    this.renderCallback = options?.renderCallback;
    this.rng = createMulberry32(this.baseSeed);
    this.stars = createStarfield(this.baseSeed ^ 0x51a7f1);

    if (!this.isAttractChild) {
      this.attractEngine = new GalagaEngine({
        seed: this.baseSeed + 777,
        isAttractChild: true,
        renderCallback: this.renderCallback,
      });
      this.attractEngine.startNewRun();
      // Fast-forward attract demo slightly so Lobby immediately shows active sweeping enemies!
      for (let i = 0; i < 140; i++) {
        this.attractEngine.stepAttractAiFixed(1 / 60);
      }
    }
  }

  public startNewRun(): void {
    this.rng = createMulberry32(this.baseSeed);
    this.stage = 1;
    this.score = 0;
    this.lives = 3;
    this.nextExtraLifeScore = GALAGA_EXTRA_LIFE_FIRST;
    this.dualFighter = false;
    this.playerAlive = true;
    this.playerX = GALAGA_LOGICAL_W * 0.5;
    this.respawnInvulnSec = 0;
    this.runFinished = false;
    this.elapsedSec = 0;
    this.formationClockSec = 0;
    this.fireCooldownSec = 0;
    this.nextEnemyId = 1;

    this.shotsFired = 0;
    this.hits = 0;
    this.challengingStagesCleared = 0;
    this.dualFighterRescues = 0;
    this.capturedShip = null;
    this.pendingDragPx = 0;
    this.visualStickX = 0;
    this.visualFirePressed = false;
    this.visualFirePulseSec = 0;
    this.hudCalloutTitle = '';
    this.hudCalloutSub = '';
    this.hudCalloutTimerSec = 0;
    this.scoreFeed.length = 0;
    this.popups.length = 0;

    this.beginStage(1, true);
  }

  private pushScoreFeed(label: string, points: number, tone: HudFeatureChipTone = 'accent'): void {
    if (points <= 0) return;
    this.scoreFeed.unshift({
      id: this.nextScoreFeedId++,
      label,
      points: Math.round(points),
      tone,
    });
    if (this.scoreFeed.length > 4) {
      this.scoreFeed.length = 4;
    }
  }

  /** Jump directly to a given stage (used by internal progression and deterministic unit tests). */
  public beginStage(stageNumber: number, emitEvent = true): void {
    this.stage = Math.max(1, Math.floor(stageNumber));
    this.difficulty = getStageDifficulty(this.stage);
    this.phase = 'STAGE_INTRO';
    this.phaseTimerSec = this.difficulty.isChallenging ? 1.85 : 1.55;
    this.enemies.length = 0;
    this.playerBullets.length = 0;
    this.enemyBullets.length = 0;
    this.explosions.length = 0;
    this.popups.length = 0;
    this.currentSquadIdx = 0;
    this.squadSpawnedCount = 0;
    this.nextSpawnTimerSec = 0;
    this.squadClearDelaySec = 0;
    this.diveCooldownSec = this.difficulty.diveIntervalSec;
    this.challengingHits = 0;
    this.challengingTotal = 40;
    this.challengingDisplayedHits = 0;
    this.challengingBonusAwarded = 0;
    this.challengingBonusApplied = false;
    this.challengingPerfect = false;
    this.challengingTallyTickSec = 0;
    this.challengingWaveKills[0] = 0;
    this.challengingWaveKills[1] = 0;
    this.challengingWaveKills[2] = 0;
    this.challengingWaveKills[3] = 0;
    this.challengingWaveKills[4] = 0;

    // Clear any rogue captured ship between stages (keeps attached captured ship if carrying over?
    // In classic Galaga, a captured fighter whose Boss wasn't killed stays cleared/re-assigned on next stage)
    if (this.capturedShip && this.capturedShip.state !== 'RESCUING') {
      this.capturedShip = null;
    }

    if (this.difficulty.isChallenging) {
      this.setBanner('CHALLENGING STAGE', `STAGE ${this.stage}`, 1.85);
      this.setHudCallout('CHALLENGING STAGE', '40 TARGETS — ZERO ENEMY FIRE!', 2.6);
      if (emitEvent) {
        this.emit('challenging_intro', { stage: this.stage });
      }
    } else {
      this.setBanner(`STAGE ${this.stage}`, this.stage === 1 ? 'PLAYER 1 READY' : 'GET READY', 1.55);
      if (emitEvent) {
        this.emit('stage_start', { stage: this.stage });
      }
    }
  }

  private emit(
    type: GalagaAudioEventType,
    extra?: { points?: number; stage?: number; dual?: boolean },
  ): void {
    this.stepEventsOut.push({
      source: 'arcade_crt',
      type,
      points: extra?.points,
      stage: extra?.stage,
      dual: extra?.dual,
    });
  }

  private setBanner(title: string, subtitle: string, durationSec: number): void {
    this.bannerTitle = title;
    this.bannerSubtitle = subtitle;
    this.bannerTimerSec = durationSec;
  }

  private setHudCallout(title: string, sub: string, durationSec: number): void {
    this.hudCalloutTitle = title;
    this.hudCalloutSub = sub;
    this.hudCalloutTimerSec = durationSec;
  }

  private addScore(points: number, popupX?: number, popupY?: number, popupColor = '#fde047'): void {
    if (points <= 0) return;
    this.score += points;
    if (popupX !== undefined && popupY !== undefined && points >= 400) {
      this.popups.push({
        x: popupX,
        y: popupY,
        text: String(points),
        color: popupColor,
        elapsedSec: 0,
        durationSec: 0.95,
      });
    }

    // Authentic 1981 Extra Ship schedule: 20,000 -> 70,000 -> +70,000 thereafter
    while (this.score >= this.nextExtraLifeScore) {
      this.lives = Math.min(9, this.lives + 1);
      this.emit('extra_life');
      this.setHudCallout('1UP EXTRA SHIP!', `BONUS AT ${this.nextExtraLifeScore.toLocaleString()} PTS`, 2.2);
      this.popups.push({
        x: this.playerX,
        y: GALAGA_PLAYER_Y - 18,
        text: '1UP!',
        color: '#38bdf8',
        elapsedSec: 0,
        durationSec: 1.2,
      });
      if (this.nextExtraLifeScore === GALAGA_EXTRA_LIFE_FIRST) {
        this.nextExtraLifeScore = GALAGA_EXTRA_LIFE_SECOND;
      } else {
        this.nextExtraLifeScore += GALAGA_EXTRA_LIFE_STEP;
      }
    }
  }

  /** Compute live breathing/undulating world position of a formation slot. */
  public getSlotWorldPosition(slotIndex: number, out: Vec2): Vec2 {
    const slot = CLASSIC_FORMATION_SLOTS[slotIndex];
    if (!slot) {
      out.x = GALAGA_LOGICAL_W * 0.5;
      out.y = 70;
      return out;
    }
    const cx = GALAGA_LOGICAL_W * 0.5;
    const swayX = Math.sin(this.formationClockSec * 1.15) * 14;
    const breathingActive = this.phase === 'FORMATION_PLAY';
    const breathScale = breathingActive ? 1 + Math.sin(this.formationClockSec * 2.15) * 0.055 : 1;
    const dx = slot.baseX - cx;
    const dy = slot.baseY - 52;
    out.x = cx + swayX + dx * breathScale;
    out.y = 52 + dy * (breathingActive ? 1 + Math.sin(this.formationClockSec * 2.15) * 0.035 : 1);
    return out;
  }

  private getPlayerBounds(): { minX: number; maxX: number } {
    return this.dualFighter
      ? { minX: GALAGA_DUAL_MIN_X, maxX: GALAGA_DUAL_MAX_X }
      : { minX: GALAGA_PLAYER_MIN_X, maxX: GALAGA_PLAYER_MAX_X };
  }

  private isCaptureLockingPlayer(): boolean {
    return this.capturedShip !== null && this.capturedShip.state === 'PULLING';
  }

  public stepFixed(
    dt: number,
    input: Readonly<ArcadeCrtInputState>,
  ): readonly GalagaAudioEvent[] {
    this.stepEventsOut.length = 0;
    if (this.runFinished || !Number.isFinite(dt) || dt <= 0) {
      return this.stepEventsOut;
    }

    this.elapsedSec += dt;
    this.formationClockSec += dt;
    if (this.bannerTimerSec > 0) this.bannerTimerSec = Math.max(0, this.bannerTimerSec - dt);
    if (this.hudCalloutTimerSec > 0) this.hudCalloutTimerSec = Math.max(0, this.hudCalloutTimerSec - dt);
    if (this.respawnInvulnSec > 0) this.respawnInvulnSec = Math.max(0, this.respawnInvulnSec - dt);
    if (this.fireCooldownSec > 0) this.fireCooldownSec = Math.max(0, this.fireCooldownSec - dt);

    // Scroll starfield (slightly brisker during stage intros for classic warp feel!)
    const starSpeedMult = this.phase === 'STAGE_INTRO' ? 1.8 : 1.0;
    for (let i = 0; i < this.stars.length; i++) {
      const st = this.stars[i];
      st.y += st.speed * starSpeedMult * dt;
      if (st.y >= GALAGA_LOGICAL_H) {
        st.y -= GALAGA_LOGICAL_H;
      }
    }

    // Update explosions & floating score popups
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.elapsedSec += dt;
      if (ex.elapsedSec >= ex.durationSec) {
        this.explosions.splice(i, 1);
      }
    }
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.elapsedSec += dt;
      p.y -= 14 * dt;
      if (p.elapsedSec >= p.durationSec) {
        this.popups.splice(i, 1);
      }
    }

    // Update player steering & weapon firing when active and not locked in tractor beam
    const canControlShip =
      this.playerAlive &&
      !this.isCaptureLockingPlayer() &&
      this.phase !== 'RESULTS_TALLY' &&
      this.phase !== 'CHALLENGING_TALLY';

    if (canControlShip) {
      const rawDragPx = input.dragDeltaX * (GALAGA_LOGICAL_W - 28);
      if (Math.abs(rawDragPx) > 1e-4) {
        // Cancel stale momentum immediately on direction reversal for razor-sharp bullet dodging
        if (this.pendingDragPx !== 0 && Math.sign(rawDragPx) !== Math.sign(this.pendingDragPx)) {
          this.pendingDragPx = 0;
        }
        this.pendingDragPx = Math.max(-72, Math.min(72, this.pendingDragPx + rawDragPx));
      }

      // Smooth competitive velocity cap (336 px/s) prevents bullet-tunneling on extreme flicks while keeping normal swipes 1:1 glued
      const maxDragStep = 336 * dt;
      const appliedDragPx =
        Math.abs(this.pendingDragPx) <= maxDragStep
          ? this.pendingDragPx
          : Math.sign(this.pendingDragPx) * maxDragStep;
      this.pendingDragPx -= appliedDragPx;

      this.playerX += input.moveX * GALAGA_PLAYER_SPEED * dt + appliedDragPx;
      const bounds = this.getPlayerBounds();
      const clampedX = Math.max(bounds.minX, Math.min(bounds.maxX, this.playerX));
      if (clampedX !== this.playerX) {
        this.pendingDragPx = 0;
      }
      this.playerX = clampedX;

      if (Math.abs(input.moveX) > 0.01) {
        this.visualStickX = Math.max(-1, Math.min(1, input.moveX));
      } else if (Math.abs(appliedDragPx) > 0.15) {
        this.visualStickX = Math.max(-1, Math.min(1, appliedDragPx * 0.42));
      } else {
        this.visualStickX *= Math.pow(0.0005, dt);
        if (Math.abs(this.visualStickX) < 0.01) this.visualStickX = 0;
      }

      if (this.visualFirePulseSec > 0) {
        this.visualFirePulseSec = Math.max(0, this.visualFirePulseSec - dt);
      }
      this.visualFirePressed =
        input.fireHeld || input.fireJustPressed || this.visualFirePulseSec > 0;

      // Allow firing during WAVE_ENTRY, FORMATION_PLAY, and late STAGE_INTRO (so players feel instant responsiveness!)
      const weaponsHot =
        this.phase === 'WAVE_ENTRY' ||
        this.phase === 'FORMATION_PLAY' ||
        (this.phase === 'STAGE_INTRO' && this.phaseTimerSec < 0.35);
      if (weaponsHot) {
        this.tryFirePlayerWeapon(input);
      }
    } else {
      this.pendingDragPx = 0;
      this.visualStickX = 0;
      this.visualFirePressed = false;
      this.visualFirePulseSec = 0;
    }

    // Update player bullets
    for (let i = this.playerBullets.length - 1; i >= 0; i--) {
      const b = this.playerBullets[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y < -8 || b.y > GALAGA_LOGICAL_H + 8) {
        this.playerBullets.splice(i, 1);
      }
    }

    // Update enemy bullets
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const b = this.enemyBullets[i];
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y > GALAGA_LOGICAL_H + 10 || b.x < -12 || b.x > GALAGA_LOGICAL_W + 12) {
        this.enemyBullets.splice(i, 1);
      }
    }

    // Phase-specific simulation
    if (this.phase === 'STAGE_INTRO') {
      this.stepCapturedShip(dt);
      this.phaseTimerSec -= dt;
      if (this.phaseTimerSec <= 0) {
        this.phase = 'WAVE_ENTRY';
        this.currentSquadIdx = 0;
        this.squadSpawnedCount = 0;
        this.nextSpawnTimerSec = 0;
        this.squadClearDelaySec = 0;
      }
    } else if (this.phase === 'WAVE_ENTRY') {
      this.stepWaveSpawning(dt);
      this.stepEnemies(dt);
      this.stepCapturedShip(dt);
      if (this.phase === 'WAVE_ENTRY') {
        this.resolveCollisions();
      }
      if (this.phase === 'WAVE_ENTRY') {
        this.checkWaveEntryCompletion();
      }
    } else if (this.phase === 'FORMATION_PLAY') {
      this.stepDiveDirector(dt);
      this.stepEnemies(dt);
      this.stepCapturedShip(dt);
      if (this.phase === 'FORMATION_PLAY') {
        this.resolveCollisions();
      }
      if (this.phase === 'FORMATION_PLAY') {
        this.checkStageClear();
      }
    } else if (this.phase === 'PLAYER_RESPAWN') {
      // Keep formation gently moving & let active divers clear/return safely without firing
      this.stepEnemies(dt, true);
      this.stepCapturedShip(dt);
      this.phaseTimerSec -= dt;
      if (this.phaseTimerSec <= 0) {
        this.playerAlive = true;
        this.playerX = GALAGA_LOGICAL_W * 0.5;
        this.respawnInvulnSec = 1.9;
        this.enemyBullets.length = 0;
        // Return to WAVE_ENTRY if wave spawning wasn't complete yet, else FORMATION_PLAY
        const stillSpawning = this.currentSquadIdx < 5 || this.enemies.some((e) => e.alive && e.state === 'ENTERING');
        this.phase = stillSpawning ? 'WAVE_ENTRY' : 'FORMATION_PLAY';
        this.setBanner('READY', '', 0.75);
      }
    } else if (this.phase === 'CHALLENGING_TALLY') {
      this.stepChallengingTally(dt);
    } else if (this.phase === 'RESULTS_TALLY') {
      this.stepEnemies(dt, true);
      this.stepCapturedShip(dt);
      this.phaseTimerSec -= dt;
      if (this.phaseTimerSec <= 0) {
        this.runFinished = true;
      }
    }

    this.enforceRuntimeInvariants();
    return this.stepEventsOut;
  }

  /**
   * Ironclad runtime invariant watchdog executed at the end of every fixed step:
   * structurally guarantees no state-machine desync (such as an unspawned dead ship
   * outside PLAYER_RESPAWN/RESULTS_TALLY/PULLING, orphaned captured ship, or NaN pos)
   * can ever soft-lock a live run.
   */
  private enforceRuntimeInvariants(): void {
    if (this.runFinished) return;

    // 1. Finite player X within active bounds
    const bounds = this.getPlayerBounds();
    if (!Number.isFinite(this.playerX)) {
      this.playerX = GALAGA_LOGICAL_W * 0.5;
    } else {
      this.playerX = Math.max(bounds.minX, Math.min(bounds.maxX, this.playerX));
    }

    // 2. Exclusivity: never hold both Dual Fighter AND a live captured ship
    if (this.dualFighter && this.capturedShip) {
      const ownerBoss = this.enemies.find((e) => e.id === this.capturedShip!.bossId);
      if (ownerBoss) ownerBoss.hasCapturedShip = false;
      this.capturedShip = null;
    }

    // 3. Orphaned PULLING / ATTACHED captured ship whose Boss is gone
    if (
      this.capturedShip &&
      (this.capturedShip.state === 'PULLING' || this.capturedShip.state === 'ATTACHED')
    ) {
      const ownerBoss = this.enemies.find((e) => e.id === this.capturedShip!.bossId && e.alive);
      if (!ownerBoss) {
        if (this.capturedShip.state === 'PULLING') {
          this.recoverMidPullFighter();
        } else {
          this.capturedShip = null;
        }
      }
    }

    // 4. Zero lives must always be in RESULTS_TALLY
    if (this.lives <= 0 && this.phase !== 'RESULTS_TALLY') {
      this.triggerGameOverResults();
      return;
    }

    // 5. Player-alive liveness invariant: !playerAlive is ONLY legal during PLAYER_RESPAWN,
    // RESULTS_TALLY, or an active Boss tractor-beam PULLING capture.
    const legalDeadState =
      this.phase === 'PLAYER_RESPAWN' ||
      this.phase === 'RESULTS_TALLY' ||
      (this.capturedShip !== null && this.capturedShip.state === 'PULLING');
    if (!this.playerAlive && !legalDeadState) {
      if (this.lives <= 0) {
        this.triggerGameOverResults();
      } else {
        this.phase = 'PLAYER_RESPAWN';
        this.phaseTimerSec = 0.45;
      }
    }
  }

  private tryFirePlayerWeapon(input: Readonly<ArcadeCrtInputState>): void {
    const manualFire = input.fireJustPressed || input.fireHeld;
    // Continuous auto-fire throughout active play (including late STAGE_INTRO handoff)
    const continuousAutoFire =
      input.autoFireEnabled &&
      (this.phase === 'WAVE_ENTRY' ||
        this.phase === 'FORMATION_PLAY' ||
        (this.phase === 'STAGE_INTRO' && this.phaseTimerSec < 0.35));
    if (!manualFire && !continuousAutoFire) return;

    if (this.fireCooldownSec > 0) return;

    const maxShots = this.dualFighter ? GALAGA_MAX_SHOTS_DUAL : GALAGA_MAX_SHOTS_SINGLE;
    if (this.playerBullets.length >= maxShots) return;

    // Evenly pace continuous auto-fire across the full-screen bolt flight (~0.55s) so shots
    // stream rhythmically (`~0.25s` apart in open sky, instant `0.11s` follow-up on close hits)
    // instead of bursting 2 shots in 0.14s and stalling dead until bullets exit the top!
    if (continuousAutoFire && !manualFire && this.playerBullets.length > 0) {
      let lowestBulletY = -Infinity;
      let highestBulletY = Infinity;
      for (let i = 0; i < this.playerBullets.length; i++) {
        const by = this.playerBullets[i].y;
        if (by > lowestBulletY) lowestBulletY = by;
        if (by < highestBulletY) highestBulletY = by;
      }
      const autoFireSpacingPx = 112; // ~45% of screen travel (~0.245s at 456 px/s)
      if (lowestBulletY > GALAGA_PLAYER_Y - 9 - autoFireSpacingPx) {
        return;
      }
      // In Dual Fighter with 3 active shots and the leading stray bullet ~2-4 frames from exiting,
      // wait briefly so the next volley fires as a crisp synchronized twin pair!
      if (this.dualFighter && maxShots - this.playerBullets.length === 1 && highestBulletY < 42) {
        return;
      }
    }

    // Snappy manual tap fire (0.08s) vs crisp continuous auto-fire recovery cadence (0.11s)
    const minCadence = input.fireJustPressed ? 0.08 : 0.11;

    if (this.dualFighter) {
      const remaining = maxShots - this.playerBullets.length;
      const halfSpan = GALAGA_DUAL_SPACING * 0.5;
      if (remaining >= 2) {
        this.playerBullets.push({
          x: this.playerX - halfSpan,
          y: GALAGA_PLAYER_Y - 9,
          vx: 0,
          vy: -GALAGA_PLAYER_BULLET_SPEED,
          friendly: true,
        });
        this.playerBullets.push({
          x: this.playerX + halfSpan,
          y: GALAGA_PLAYER_Y - 9,
          vx: 0,
          vy: -GALAGA_PLAYER_BULLET_SPEED,
          friendly: true,
        });
        this.shotsFired += 2;
      } else {
        // Strictly enforce <= 4 total active player shots!
        this.playerBullets.push({
          x: this.playerX,
          y: GALAGA_PLAYER_Y - 9,
          vx: 0,
          vy: -GALAGA_PLAYER_BULLET_SPEED,
          friendly: true,
        });
        this.shotsFired += 1;
      }
      this.emit('player_fire', { dual: true });
    } else {
      this.playerBullets.push({
        x: this.playerX,
        y: GALAGA_PLAYER_Y - 9,
        vx: 0,
        vy: -GALAGA_PLAYER_BULLET_SPEED,
        friendly: true,
      });
      this.shotsFired += 1;
      this.emit('player_fire', { dual: false });
    }
    this.fireCooldownSec = minCadence;
    this.visualFirePulseSec = 0.095;
    this.visualFirePressed = true;
  }

  private stepWaveSpawning(dt: number): void {
    if (this.currentSquadIdx >= 5) return;

    if (this.difficulty.isChallenging) {
      // Challenging Stage: 5 waves of 8 enemies, next wave starts once current wave finishes or exits
      if (this.squadSpawnedCount < 8) {
        this.nextSpawnTimerSec -= dt;
        if (this.nextSpawnTimerSec <= 0) {
          this.spawnChallengingEnemy(this.currentSquadIdx, this.squadSpawnedCount);
          this.squadSpawnedCount += 1;
          this.nextSpawnTimerSec = 0.14;
        }
      } else {
        const waveStillAlive = this.enemies.some(
          (e) => e.alive && e.challengingWaveIndex === this.currentSquadIdx,
        );
        if (!waveStillAlive) {
          this.squadClearDelaySec += dt;
          if (this.squadClearDelaySec >= 0.35) {
            this.currentSquadIdx += 1;
            this.squadSpawnedCount = 0;
            this.nextSpawnTimerSec = 0;
            this.squadClearDelaySec = 0;
          }
        }
      }
      return;
    }

    // Normal Stage: 5 squadrons of 8 entering in sequence
    if (this.squadSpawnedCount < 8) {
      this.nextSpawnTimerSec -= dt;
      if (this.nextSpawnTimerSec <= 0) {
        const slotIndex = this.currentSquadIdx * 8 + this.squadSpawnedCount;
        this.spawnNormalSquadEnemy(slotIndex);
        this.squadSpawnedCount += 1;
        this.nextSpawnTimerSec = 0.12;
      }
    } else {
      const anyEntering = this.enemies.some((e) => e.alive && e.state === 'ENTERING');
      this.squadClearDelaySec += dt;
      if (!anyEntering || this.squadClearDelaySec >= 0.9) {
        this.currentSquadIdx += 1;
        this.squadSpawnedCount = 0;
        this.nextSpawnTimerSec = 0;
        this.squadClearDelaySec = 0;
      }
    }
  }

  private spawnNormalSquadEnemy(slotIndex: number): void {
    const slot = CLASSIC_FORMATION_SLOTS[slotIndex];
    if (!slot) return;
    this.getSlotWorldPosition(slotIndex, this.tmpPos);
    const path = buildWaveEntryPath(
      slot.squadIndex,
      slot.orderInSquad,
      this.tmpPos.x,
      this.tmpPos.y,
      this.difficulty.entrySpeedScale,
    );
    const start = path[0].p0;
    const isBoss = slot.kind === 'boss';
    this.enemies.push({
      id: this.nextEnemyId++,
      slotIndex: slot.slotIndex,
      row: slot.row,
      col: slot.col,
      kind: slot.kind,
      hp: isBoss ? 2 : 1,
      maxHp: isBoss ? 2 : 1,
      state: 'ENTERING',
      x: start.x,
      y: start.y,
      angleRad: Math.PI,
      alive: true,
      path,
      pathTimeSec: 0,
      shotsRemaining: this.stage >= 2 && slot.orderInSquad % 3 === 0 ? 1 : 0,
      nextShotDelaySec: 0.48 + this.rng() * 0.35,
      diveEscortCount: 0,
      escortBossId: null,
      hasCapturedShip: false,
      tractorTimerSec: 0,
      tractorDurationSec: 0,
      tractorBeamProgress: 0,
      tractorTickAccumSec: 0,
      challengingWaveIndex: -1,
    });
  }

  private spawnChallengingEnemy(waveIdx: number, orderInWave: number): void {
    const cycle = Math.floor((this.stage - 3) / 4);
    const path = buildChallengingWavePath(waveIdx, orderInWave, cycle, this.difficulty.entrySpeedScale);
    const start = path[0].p0;
    const kind: GalagaEnemyKind =
      waveIdx === 1 && orderInWave % 2 === 0
        ? 'boss'
        : waveIdx % 2 === 0
          ? 'challenging_dragonfly'
          : 'butterfly';
    this.enemies.push({
      id: this.nextEnemyId++,
      slotIndex: -1,
      row: 0,
      col: orderInWave,
      kind,
      hp: 1, // Authentic Challenging Stage: even Boss variants pop in 1 crisp hit!
      maxHp: 1,
      state: 'CHALLENGING_FLIGHT',
      x: start.x,
      y: start.y,
      angleRad: Math.PI,
      alive: true,
      path,
      pathTimeSec: 0,
      shotsRemaining: 0, // Strictly zero enemy fire in Challenging Stages!
      nextShotDelaySec: 99,
      diveEscortCount: 0,
      escortBossId: null,
      hasCapturedShip: false,
      tractorTimerSec: 0,
      tractorDurationSec: 0,
      tractorBeamProgress: 0,
      tractorTickAccumSec: 0,
      challengingWaveIndex: waveIdx,
    });
  }

  private checkWaveEntryCompletion(): void {
    if (this.phase !== 'WAVE_ENTRY' || this.lives <= 0) return;
    if (this.difficulty.isChallenging) {
      if (this.currentSquadIdx >= 5 && !this.enemies.some((e) => e.alive)) {
        this.challengingStagesCleared += 1;
        this.challengingPerfect = this.challengingHits >= this.challengingTotal;
        this.challengingBonusAwarded = this.challengingPerfect
          ? 10_000
          : this.challengingHits * 100;
        this.challengingDisplayedHits = 0;
        this.challengingBonusApplied = false;
        this.challengingTallyTickSec = 0;
        this.phase = 'CHALLENGING_TALLY';
        this.phaseTimerSec = 3.5;
        this.playerBullets.length = 0;
        this.enemyBullets.length = 0;
      }
      return;
    }

    const aliveCount = this.enemies.reduce((acc, e) => acc + (e.alive ? 1 : 0), 0);
    if (
      this.currentSquadIdx >= 5 &&
      aliveCount === 0 &&
      !(this.capturedShip && this.capturedShip.state === 'RESCUING')
    ) {
      // Cleared entire wave during entry!
      this.beginStage(this.stage + 1, true);
      return;
    }
    if (this.currentSquadIdx >= 5 && !this.enemies.some((e) => e.alive && e.state === 'ENTERING')) {
      this.phase = 'FORMATION_PLAY';
      this.diveCooldownSec = Math.min(0.85, this.difficulty.diveIntervalSec);
    }
  }

  private stepDiveDirector(dt: number): void {
    if (!this.playerAlive || this.isCaptureLockingPlayer()) return;

    const aliveEnemies = this.enemies.filter((e) => e.alive);
    if (aliveEnemies.length === 0) return;

    const activeDivers = aliveEnemies.filter(
      (e) =>
        e.state === 'DIVING' ||
        e.state === 'TRACTOR_APPROACH' ||
        e.state === 'TRACTOR_BEAM',
    ).length;

    const formationPool = aliveEnemies.filter((e) => e.state === 'FORMATION');
    if (formationPool.length === 0) return;

    const isEndgameRush = aliveEnemies.length <= this.difficulty.continuousDiveThreshold;
    const effectiveMaxDivers = isEndgameRush
      ? Math.max(this.difficulty.maxConcurrentDivers, aliveEnemies.length)
      : this.difficulty.maxConcurrentDivers;

    this.diveCooldownSec -= dt;
    if (this.diveCooldownSec > 0 || activeDivers >= effectiveMaxDivers) return;

    this.diveCooldownSec = isEndgameRush
      ? Math.max(0.38, this.difficulty.diveIntervalSec * 0.55)
      : this.difficulty.diveIntervalSec * (0.8 + this.rng() * 0.4);

    // Prioritize Boss carrying captured ship promptly so Smart Auto-Fire players always get clean rescue chances!
    const bossWithCapture = formationPool.find((e) => e.kind === 'boss' && e.hasCapturedShip);
    if (bossWithCapture && (aliveEnemies.length <= 2 || this.rng() < 0.72)) {
      this.launchBossEscortDive(bossWithCapture, formationPool);
      return;
    }

    // Check if an intact Boss should run a Tractor Beam Capture dive
    const activeTractor = this.enemies.some(
      (e) => e.alive && (e.state === 'TRACTOR_APPROACH' || e.state === 'TRACTOR_BEAM'),
    );
    const eligibleTractorBosses = formationPool.filter(
      (e) => e.kind === 'boss' && !e.hasCapturedShip,
    );
    if (
      !activeTractor &&
      !this.dualFighter &&
      !this.capturedShip &&
      eligibleTractorBosses.length > 0 &&
      this.rng() < this.difficulty.tractorBeamChance
    ) {
      const boss = eligibleTractorBosses[Math.floor(this.rng() * eligibleTractorBosses.length)];
      this.launchBossTractorDive(boss);
      return;
    }

    // Standard formation dive selection (Boss w/ escorts, Butterfly, or Bee)
    const candidate = formationPool[Math.floor(this.rng() * formationPool.length)];
    if (candidate.kind === 'boss') {
      this.launchBossEscortDive(candidate, formationPool);
    } else {
      this.launchStandardDiver(candidate);
    }
  }

  /** Programmatically trigger a Boss Tractor Beam dive (used by dive director & unit tests). */
  public launchBossTractorDive(boss: GalagaEnemy, targetXOverride?: number): void {
    const targetX = Math.max(
      38,
      Math.min(GALAGA_LOGICAL_W - 38, targetXOverride ?? this.playerX + (this.rng() - 0.5) * 18),
    );
    const hoverY = 160;
    const midX = boss.x + (targetX - boss.x) * 0.45 + (boss.x < GALAGA_LOGICAL_W * 0.5 ? -28 : 28);
    boss.state = 'TRACTOR_APPROACH';
    boss.pathTimeSec = 0;
    boss.tractorTimerSec = 0;
    boss.tractorDurationSec = 2.75;
    boss.tractorBeamProgress = 0;
    boss.tractorTickAccumSec = 0;
    boss.shotsRemaining = 0;
    boss.diveEscortCount = 0;
    boss.path = [
      {
        p0: { x: boss.x, y: boss.y },
        p1: { x: midX, y: boss.y + 42 },
        p2: { x: targetX, y: hoverY - 40 },
        p3: { x: targetX, y: hoverY },
        durationSec: 1.05,
      },
    ];
  }

  /** Launch a Boss Galaga with up to 2 adjacent Butterflies as escorts (400 / 800 / 1600 pts!). */
  public launchBossEscortDive(boss: GalagaEnemy, formationPool?: readonly GalagaEnemy[]): void {
    const pool = formationPool ?? this.enemies.filter((e) => e.alive && e.state === 'FORMATION');
    const escorts = pool
      .filter((e) => e.kind === 'butterfly' && e.row === 1 && Math.abs(e.col - boss.col) <= 1)
      .sort((a, b) => Math.abs(a.col - boss.col) - Math.abs(b.col - boss.col))
      .slice(0, 2);

    const aimX = Math.max(24, Math.min(GALAGA_LOGICAL_W - 24, this.playerX));
    const swaySign = boss.x <= GALAGA_LOGICAL_W * 0.5 ? 1 : -1;
    const speedFactor = 128 / Math.max(96, this.difficulty.diveSpeed);

    const makeDivePath = (sx: number, sy: number, dxOff: number): readonly CubicBezierSegment[] => [
      {
        p0: { x: sx, y: sy },
        p1: { x: sx - swaySign * 34, y: sy - 12 },
        p2: { x: sx - swaySign * 26, y: sy + 56 },
        p3: { x: Math.max(20, Math.min(GALAGA_LOGICAL_W - 20, aimX + dxOff - swaySign * 22)), y: 158 },
        durationSec: 0.95 * speedFactor,
      },
      {
        p0: { x: Math.max(20, Math.min(GALAGA_LOGICAL_W - 20, aimX + dxOff - swaySign * 22)), y: 158 },
        p1: { x: aimX + dxOff + swaySign * 42, y: 210 },
        p2: { x: aimX + dxOff - swaySign * 16, y: 256 },
        p3: { x: Math.max(16, Math.min(GALAGA_LOGICAL_W - 16, aimX + dxOff)), y: GALAGA_LOGICAL_H + 20 },
        durationSec: 0.92 * speedFactor,
      },
    ];

    boss.state = 'DIVING';
    boss.pathTimeSec = 0;
    boss.diveEscortCount = escorts.length;
    boss.escortBossId = null;
    boss.shotsRemaining = this.difficulty.shotsPerDive;
    boss.nextShotDelaySec = 0.42;
    boss.path = makeDivePath(boss.x, boss.y, 0);

    for (let i = 0; i < escorts.length; i++) {
      const bf = escorts[i];
      const dxOff = bf.x - boss.x;
      bf.state = 'DIVING';
      bf.pathTimeSec = 0;
      bf.escortBossId = boss.id;
      bf.diveEscortCount = 0;
      bf.shotsRemaining = Math.max(1, this.difficulty.shotsPerDive - 1);
      bf.nextShotDelaySec = 0.55 + i * 0.16;
      bf.path = makeDivePath(bf.x, bf.y, dxOff);
    }
  }

  private launchStandardDiver(enemy: GalagaEnemy): void {
    const aimX = Math.max(22, Math.min(GALAGA_LOGICAL_W - 22, this.playerX + (this.rng() - 0.5) * 24));
    const sideSign = enemy.x < GALAGA_LOGICAL_W * 0.5 ? -1 : 1;
    const speedFactor = 128 / Math.max(96, this.difficulty.diveSpeed);

    enemy.state = 'DIVING';
    enemy.pathTimeSec = 0;
    enemy.diveEscortCount = 0;
    enemy.escortBossId = null;
    enemy.shotsRemaining = this.difficulty.shotsPerDive;
    enemy.nextShotDelaySec = 0.36 + this.rng() * 0.25;

    if (enemy.kind === 'bee') {
      // Classic Bee swoop dipping near player then curving back up toward formation!
      const dipX = Math.max(22, Math.min(GALAGA_LOGICAL_W - 22, aimX));
      const loopX = Math.max(18, Math.min(GALAGA_LOGICAL_W - 18, dipX - sideSign * 56));
      enemy.path = [
        {
          p0: { x: enemy.x, y: enemy.y },
          p1: { x: enemy.x + sideSign * 36, y: enemy.y - 10 },
          p2: { x: enemy.x + sideSign * 32, y: 150 },
          p3: { x: dipX, y: 218 },
          durationSec: 0.92 * speedFactor,
        },
        {
          p0: { x: dipX, y: 218 },
          p1: { x: dipX - sideSign * 26, y: 266 },
          p2: { x: loopX, y: 262 },
          p3: { x: loopX, y: 298 },
          durationSec: 0.78 * speedFactor,
        },
      ];
    } else {
      // Butterfly weaving S-curve plunge exiting cleanly below screen and re-entering from top
      const midX = Math.max(24, Math.min(GALAGA_LOGICAL_W - 24, GALAGA_LOGICAL_W * 0.5 - sideSign * 44));
      enemy.path = [
        {
          p0: { x: enemy.x, y: enemy.y },
          p1: { x: enemy.x + sideSign * 44, y: enemy.y + 38 },
          p2: { x: midX - sideSign * 34, y: 138 },
          p3: { x: aimX, y: 196 },
          durationSec: 0.95 * speedFactor,
        },
        {
          p0: { x: aimX, y: 196 },
          p1: { x: aimX + sideSign * 44, y: 238 },
          p2: { x: aimX - sideSign * 22, y: 266 },
          p3: { x: aimX, y: GALAGA_LOGICAL_H + 20 },
          durationSec: 0.72 * speedFactor,
        },
      ];
    }
  }

  private stepEnemies(dt: number, suppressEnemyFiring = false): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive) continue;

      if (e.state === 'FORMATION') {
        this.getSlotWorldPosition(e.slotIndex, this.tmpPos);
        e.x = this.tmpPos.x;
        e.y = this.tmpPos.y;
        e.angleRad = 0;
        continue;
      }

      if (e.state === 'ENTERING') {
        e.pathTimeSec += dt;
        const sample = sampleBezierPath(e.path, e.pathTimeSec, this.tmpPos, this.tmpTan);
        // Smoothly glide into the LIVE undulating formation slot over the final 24% of entry (zero dock snap!)
        let totalDur = 0;
        for (let segIdx = 0; segIdx < e.path.length; segIdx++) {
          totalDur += e.path[segIdx].durationSec;
        }
        const progress = totalDur > 0 ? Math.min(1, e.pathTimeSec / totalDur) : 1;
        if (progress > 0.76) {
          const blend = (progress - 0.76) / 0.24;
          const ease = blend * blend * (3 - 2 * blend);
          this.getSlotWorldPosition(e.slotIndex, this.tmpLeadPos);
          e.x = this.tmpPos.x + (this.tmpLeadPos.x - this.tmpPos.x) * ease;
          e.y = this.tmpPos.y + (this.tmpLeadPos.y - this.tmpPos.y) * ease;
          e.angleRad = sample.angleRad * (1 - ease);
        } else {
          e.x = this.tmpPos.x;
          e.y = this.tmpPos.y;
          e.angleRad = sample.angleRad;
        }
        if (!suppressEnemyFiring) {
          this.tryEnemyFire(e, dt);
        }
        if (sample.finished) {
          this.getSlotWorldPosition(e.slotIndex, this.tmpPos);
          e.x = this.tmpPos.x;
          e.y = this.tmpPos.y;
          e.angleRad = 0;
          e.state = 'FORMATION';
        }
        continue;
      }

      if (e.state === 'CHALLENGING_FLIGHT') {
        e.pathTimeSec += dt;
        const sample = sampleBezierPath(e.path, e.pathTimeSec, this.tmpPos, this.tmpTan);
        e.x = this.tmpPos.x;
        e.y = this.tmpPos.y;
        e.angleRad = sample.angleRad;
        if (sample.finished) {
          e.alive = false;
        }
        continue;
      }

      if (e.state === 'DIVING') {
        e.pathTimeSec += dt;
        const sample = sampleBezierPath(e.path, e.pathTimeSec, this.tmpPos, this.tmpTan);
        e.x = this.tmpPos.x;
        e.y = this.tmpPos.y;
        e.angleRad = sample.angleRad;
        if (!suppressEnemyFiring) {
          this.tryEnemyFire(e, dt);
        }
        if (sample.finished || e.y > GALAGA_LOGICAL_H + 18) {
          // Re-enter gracefully from top of screen toward formation slot (authentic 1981 wrap!)
          e.x = Math.max(20, Math.min(GALAGA_LOGICAL_W - 20, e.x));
          e.y = -14;
          e.state = 'RETURNING';
          e.angleRad = Math.PI;
        }
        continue;
      }

      if (e.state === 'TRACTOR_APPROACH') {
        e.pathTimeSec += dt;
        const sample = sampleBezierPath(e.path, e.pathTimeSec, this.tmpPos, this.tmpTan);
        e.x = this.tmpPos.x;
        e.y = this.tmpPos.y;
        e.angleRad = sample.finished ? 0 : sample.angleRad;
        if (sample.finished) {
          e.state = 'TRACTOR_BEAM';
          e.angleRad = 0;
          e.tractorTimerSec = 0;
          e.tractorBeamProgress = 0;
          e.tractorTickAccumSec = 0;
          if (!suppressEnemyFiring) {
            this.emit('tractor_beam_start');
          }
        }
        continue;
      }

      if (e.state === 'TRACTOR_BEAM') {
        e.angleRad = 0;
        e.tractorTimerSec += dt;
        e.tractorTickAccumSec += dt;
        if (e.tractorTickAccumSec >= 0.24) {
          e.tractorTickAccumSec -= 0.24;
          if (!suppressEnemyFiring) {
            this.emit('tractor_beam_tick');
          }
        }

        // Stay hovering with full visible beam while actively pulling a captured fighter!
        const stillPulling =
          this.capturedShip !== null &&
          this.capturedShip.bossId === e.id &&
          this.capturedShip.state === 'PULLING';

        const openSec = 0.35;
        const closeSec = 0.28;
        if (stillPulling) {
          e.tractorBeamProgress = 1;
        } else if (e.tractorTimerSec < openSec) {
          e.tractorBeamProgress = e.tractorTimerSec / openSec;
        } else if (e.tractorTimerSec > e.tractorDurationSec - closeSec) {
          e.tractorBeamProgress = Math.max(
            0,
            (e.tractorDurationSec - e.tractorTimerSec) / closeSec,
          );
        } else {
          e.tractorBeamProgress = 1;
        }

        // Check capture against Single Fighter inside beam cone!
        if (
          !suppressEnemyFiring &&
          this.playerAlive &&
          this.respawnInvulnSec <= 0 &&
          !this.dualFighter &&
          !this.capturedShip &&
          e.tractorBeamProgress >= 0.65 &&
          Math.abs(this.playerX - e.x) <= 17
        ) {
          this.beginFighterCapture(e);
        }

        const pullingAfterCapture =
          this.capturedShip !== null &&
          this.capturedShip.bossId === e.id &&
          this.capturedShip.state === 'PULLING';
        if (!pullingAfterCapture && e.tractorTimerSec >= e.tractorDurationSec) {
          e.tractorBeamProgress = 0;
          e.state = 'RETURNING';
        }
        continue;
      }

      if (e.state === 'RETURNING') {
        this.getSlotWorldPosition(e.slotIndex, this.tmpPos);
        const dx = this.tmpPos.x - e.x;
        const dy = this.tmpPos.y - e.y;
        const dist = Math.hypot(dx, dy);
        const retSpeed = 128;
        if (dist <= retSpeed * dt + 1.5) {
          e.x = this.tmpPos.x;
          e.y = this.tmpPos.y;
          e.angleRad = 0;
          e.state = 'FORMATION';
          e.diveEscortCount = 0;
          e.escortBossId = null;
        } else {
          e.x += (dx / dist) * retSpeed * dt;
          e.y += (dy / dist) * retSpeed * dt;
          e.angleRad = Math.atan2(dx, -dy);
        }
      }
    }
  }

  private tryEnemyFire(enemy: GalagaEnemy, dt: number): void {
    if (this.difficulty.isChallenging || enemy.shotsRemaining <= 0) return;
    if (!this.playerAlive || this.respawnInvulnSec > 0) return;
    if (this.enemyBullets.length >= this.difficulty.maxEnemyBullets) return;
    if (enemy.y < 36 || enemy.y > 192) return;

    enemy.nextShotDelaySec -= dt;
    if (enemy.nextShotDelaySec > 0) return;

    enemy.shotsRemaining -= 1;
    enemy.nextShotDelaySec = 0.42;

    const dx = this.playerX - enemy.x + (this.rng() - 0.5) * 14;
    const dy = Math.max(48, GALAGA_PLAYER_Y - enemy.y);
    const len = Math.hypot(dx, dy);
    const speed = this.difficulty.enemyBulletSpeed;
    // Clamp horizontal component so bullets feel fair and dodgeable
    const vx = Math.max(-speed * 0.55, Math.min(speed * 0.55, (dx / len) * speed));
    const vy = Math.sqrt(Math.max(100, speed * speed - vx * vx));

    this.enemyBullets.push({
      x: enemy.x,
      y: enemy.y + 6,
      vx,
      vy,
      friendly: false,
    });
  }

  private beginFighterCapture(boss: GalagaEnemy): void {
    boss.hasCapturedShip = true;
    boss.tractorBeamProgress = 1;
    this.playerAlive = false;
    this.enemyBullets.length = 0;
    this.capturedShip = {
      bossId: boss.id,
      state: 'PULLING',
      x: this.playerX,
      y: GALAGA_PLAYER_Y,
      startX: this.playerX,
      startY: GALAGA_PLAYER_Y,
      vx: 0,
      vy: 0,
      angleRad: 0,
      timerSec: 0,
    };
    this.emit('ship_captured');
    this.setBanner('FIGHTER CAPTURED', '', 1.6);
    this.setHudCallout('FIGHTER CAPTURED!', 'SHOOT DIVING BOSS TO RESCUE DUAL FIGHTER', 3.0);
  }

  private stepCapturedShip(dt: number): void {
    const cap = this.capturedShip;
    if (!cap) return;

    const boss = this.enemies.find((e) => e.id === cap.bossId && e.alive) ?? null;

    if (cap.state === 'PULLING') {
      if (!boss) {
        // Boss died mid-pull (e.g., from an already-in-flight shot!) -> recover the player's
        // single fighter cleanly instead of conjuring a phantom Dual Fighter with playerAlive=false!
        this.recoverMidPullFighter();
        return;
      }

      cap.timerSec += dt;
      const pullDur = 1.15;
      const t = Math.min(1, cap.timerSec / pullDur);
      const targetX = boss.x;
      const targetY = boss.y - 14;
      cap.x = cap.startX + (targetX - cap.startX) * t;
      cap.y = cap.startY + (targetY - cap.startY) * t;
      cap.angleRad = t * Math.PI * 6; // Classic dramatic spin as fighter is pulled up!

      if (t >= 1) {
        cap.angleRad = 0;
        cap.state = 'ATTACHED';
        boss.tractorBeamProgress = 0;
        boss.state = 'RETURNING';
        // Clear stray pre-capture player bullets so they cannot friendly-fire our newly attached ship on frame 0
        this.playerBullets.length = 0;

        // Spend 1 ship (or Game Over if last life!)
        if (this.lives > 1) {
          this.lives -= 1;
          this.phase = 'PLAYER_RESPAWN';
          this.phaseTimerSec = 1.25;
        } else {
          this.lives = 0;
          this.triggerGameOverResults();
        }
      }
      return;
    }

    if (cap.state === 'ATTACHED') {
      if (!boss) {
        // Failsafe if boss disappeared unexpectedly
        this.capturedShip = null;
        return;
      }
      if (boss.state === 'DIVING') {
        // Trail 14px behind the diving Boss along its flight vector so banking shots risk friendly fire
        cap.x = boss.x - Math.sin(boss.angleRad) * 14;
        cap.y = boss.y + Math.cos(boss.angleRad) * 14;
        cap.angleRad = boss.angleRad;
      } else {
        cap.x = boss.x;
        cap.y = boss.y - 14;
        cap.angleRad = 0;
      }
      return;
    }

    if (cap.state === 'RESCUING') {
      // If the player died mid-rescue (PLAYER_RESPAWN), hold hovering safely until player respawns!
      if (!this.playerAlive) {
        if (this.phase === 'RESULTS_TALLY' || this.lives <= 0) {
          this.capturedShip = null;
          return;
        }
        const hoverX = GALAGA_LOGICAL_W * 0.5 + GALAGA_DUAL_SPACING * 0.5;
        const hoverY = GALAGA_PLAYER_Y - 36;
        const hdx = hoverX - cap.x;
        const hdy = hoverY - cap.y;
        const hdist = Math.hypot(hdx, hdy);
        if (hdist > 2) {
          const step = Math.min(hdist, 120 * dt);
          cap.x += (hdx / hdist) * step;
          cap.y += (hdy / hdist) * step;
        }
        cap.angleRad = 0;
        return;
      }

      cap.timerSec += dt;
      // Gently pull player slightly inward so both docked ships fit inside bounds
      const targetPlayerX = Math.max(GALAGA_DUAL_MIN_X, Math.min(GALAGA_DUAL_MAX_X, this.playerX));
      this.playerX += (targetPlayerX - this.playerX) * Math.min(1, dt * 8);
      const dockX = this.playerX + GALAGA_DUAL_SPACING * 0.5;
      const dockY = GALAGA_PLAYER_Y;
      const dx = dockX - cap.x;
      const dy = dockY - cap.y;
      const dist = Math.hypot(dx, dy);
      const speed = 135;
      if (dist <= speed * dt + 2.5 || cap.timerSec >= 2.2) {
        this.playerX = Math.max(GALAGA_DUAL_MIN_X, Math.min(GALAGA_DUAL_MAX_X, this.playerX));
        this.playerAlive = true;
        this.dualFighter = true;
        this.dualFighterRescues += 1;
        this.capturedShip = null;
        this.respawnInvulnSec = Math.max(this.respawnInvulnSec, 1.0);
        this.setBanner('DUAL FIGHTER!', '2X FIREPOWER', 1.5);
        this.setHudCallout('DUAL FIGHTER DOCKED!', 'DOUBLE SHOTS (MAX 4 ON SCREEN)', 2.8);
      } else {
        cap.x += (dx / dist) * speed * dt;
        cap.y += (dy / dist) * speed * dt;
        cap.angleRad = cap.timerSec < 0.85 ? cap.timerSec * Math.PI * 6 : 0;
      }
      return;
    }

    if (cap.state === 'ROGUE_DIVING') {
      cap.timerSec += dt;
      cap.x += cap.vx * dt;
      cap.y += cap.vy * dt;
      cap.angleRad = Math.atan2(cap.vx, -cap.vy);
      if (cap.y > GALAGA_LOGICAL_H + 18 || cap.x < -20 || cap.x > GALAGA_LOGICAL_W + 20) {
        this.capturedShip = null;
      }
    }
  }

  /**
   * Recover the player's active single fighter when an in-flight shot destroys the Boss
   * mid-tractor-pull (`PULLING`). Never conjures a free Dual Fighter or strands `playerAlive=false`!
   */
  private recoverMidPullFighter(): void {
    const cap = this.capturedShip;
    this.capturedShip = null;
    this.dualFighter = false;
    this.playerAlive = true;
    const savedX = cap && Number.isFinite(cap.x) ? cap.x : this.playerX;
    this.playerX = Math.max(GALAGA_PLAYER_MIN_X, Math.min(GALAGA_PLAYER_MAX_X, savedX));
    this.respawnInvulnSec = Math.max(this.respawnInvulnSec, 1.6);
    this.enemyBullets.length = 0;
    this.emit('fighter_rescued');
    this.setBanner('FIGHTER SAVED!', '', 1.25);
    this.setHudCallout('BOSS DESTROYED!', 'FIGHTER RECOVERED FROM TRACTOR BEAM', 2.2);
  }

  private beginFighterRescue(): void {
    const cap = this.capturedShip;
    if (!cap) return;
    if (cap.state === 'PULLING') {
      this.recoverMidPullFighter();
      return;
    }
    cap.state = 'RESCUING';
    cap.timerSec = 0;
    this.emit('fighter_rescued');
    this.setBanner('FIGHTER RESCUED!', '', 1.3);
  }

  private resolveCollisions(): void {
    // 1. Player bullets vs Enemies & Captured Ship (swept vertical segment + frontmost/largest-Y hit priority!)
    for (let bi = this.playerBullets.length - 1; bi >= 0; bi--) {
      const b = this.playerBullets[bi];
      const bTop = b.y;
      const bBot = b.y + 5.5; // Swept 1/60s vertical travel segment so fast divers never tunnel through!

      let bestEnemy: GalagaEnemy | null = null;
      let bestEnemyY = -Infinity;
      for (let ei = 0; ei < this.enemies.length; ei++) {
        const e = this.enemies[ei];
        if (!e.alive) continue;
        const hitHalfW = e.kind === 'boss' ? 8.5 : 7.2;
        const hitHalfH = e.kind === 'boss' ? 8.0 : 6.8;
        if (
          Math.abs(b.x - e.x) <= hitHalfW &&
          bTop <= e.y + hitHalfH &&
          bBot >= e.y - hitHalfH &&
          e.y > bestEnemyY
        ) {
          bestEnemy = e;
          bestEnemyY = e.y;
        }
      }

      // Re-evaluate captured ship state INSIDE the loop so a Boss killed by bullet 1 cannot
      // leave a freshly-RESCUING ship vulnerable to bullet 2 on the exact same tick!
      const cap =
        this.capturedShip &&
        (this.capturedShip.state === 'ATTACHED' || this.capturedShip.state === 'ROGUE_DIVING')
          ? this.capturedShip
          : null;

      const hitsCap =
        cap !== null &&
        Math.abs(b.x - cap.x) <= 7.8 &&
        bTop <= cap.y + 7.8 &&
        bBot >= cap.y - 7.8;

      // Bullet flying UP hits whichever target is physically closer to the player (larger Y) FIRST!
      // A bullet hitting the diving Boss below an ATTACHED captured ship NEVER tunnels through the Boss.
      if (bestEnemy && (!hitsCap || bestEnemyY >= cap!.y - 2)) {
        this.playerBullets.splice(bi, 1);
        this.hits += 1;
        this.damageEnemy(bestEnemy);
        continue;
      }

      if (hitsCap && cap) {
        this.playerBullets.splice(bi, 1);
        this.hits += 1;
        const wasRogue = cap.state === 'ROGUE_DIVING';
        this.explosions.push({
          x: cap.x,
          y: cap.y,
          elapsedSec: 0,
          durationSec: 0.42,
          isPlayer: true,
        });
        const ownerBoss = this.enemies.find((e) => e.id === cap.bossId);
        if (ownerBoss) ownerBoss.hasCapturedShip = false;
        this.capturedShip = null;
        this.emit('captured_ship_destroyed');
        if (wasRogue) {
          // Authentic 1981 Galaga: destroying a rogue red fighter awards 1,000 pts!
          this.addScore(1000, cap.x, cap.y, '#f87171');
          this.pushScoreFeed('ROGUE FIGHTER', 1000, 'crimson');
          this.setHudCallout('ROGUE FIGHTER DESTROYED', '+1,000 PTS', 2.0);
        } else {
          this.setHudCallout('CAPTURED FIGHTER LOST', 'AIM FOR THE DIVING BOSS BELOW!', 2.5);
        }
      }
    }

    // 2. Enemy threats vs Player (disabled in Challenging Stages & during invulnerability!)
    if (
      !this.playerAlive ||
      this.respawnInvulnSec > 0 ||
      this.difficulty.isChallenging ||
      this.isCaptureLockingPlayer()
    ) {
      return;
    }

    const shipHalfW = this.dualFighter ? 14 : 6.5;
    const shipHalfH = 6.5;

    // 2a. Enemy bullets vs Player
    for (let i = this.enemyBullets.length - 1; i >= 0; i--) {
      const eb = this.enemyBullets[i];
      if (Math.abs(eb.x - this.playerX) <= shipHalfW && Math.abs(eb.y - GALAGA_PLAYER_Y) <= shipHalfH) {
        this.enemyBullets.splice(i, 1);
        this.hitPlayerShip(eb.x);
        return;
      }
    }

    // 2b. Diving enemies vs Player
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || e.state === 'FORMATION') continue;
      if (Math.abs(e.x - this.playerX) <= shipHalfW + 5.5 && Math.abs(e.y - GALAGA_PLAYER_Y) <= shipHalfH + 5.5) {
        // If ramming a diving Boss carrying our captured ship, release it cleanly instead of silently deleting it
        if (e.kind === 'boss' && this.capturedShip && this.capturedShip.bossId === e.id) {
          e.hp = 1;
          this.damageEnemy(e);
        } else {
          e.alive = false;
          this.explosions.push({ x: e.x, y: e.y, elapsedSec: 0, durationSec: 0.34, isPlayer: false });
        }
        this.hitPlayerShip(e.x);
        return;
      }
    }

    // 2c. Rogue captured ship vs Player
    if (this.capturedShip && this.capturedShip.state === 'ROGUE_DIVING') {
      const cap = this.capturedShip;
      if (Math.abs(cap.x - this.playerX) <= shipHalfW + 5 && Math.abs(cap.y - GALAGA_PLAYER_Y) <= shipHalfH + 5) {
        this.capturedShip = null;
        this.explosions.push({ x: cap.x, y: cap.y, elapsedSec: 0, durationSec: 0.38, isPlayer: true });
        this.hitPlayerShip(cap.x);
      }
    }
  }

  private damageEnemy(e: GalagaEnemy): void {
    e.hp -= 1;
    if (e.hp > 0) {
      // Boss Galaga hit #1: shield cracks (green -> purple/blue) + metallic ping!
      this.emit('boss_shield_hit');
      return;
    }

    e.alive = false;
    e.tractorBeamProgress = 0;
    this.explosions.push({
      x: e.x,
      y: e.y,
      elapsedSec: 0,
      durationSec: e.kind === 'boss' ? 0.44 : 0.34,
      isPlayer: false,
    });

    const isDiving = e.state !== 'FORMATION';
    if (this.difficulty.isChallenging) {
      this.challengingHits += 1;
      let pts = 100;
      let waveSweep = false;
      if (e.challengingWaveIndex >= 0 && e.challengingWaveIndex < 5) {
        this.challengingWaveKills[e.challengingWaveIndex] += 1;
        if (this.challengingWaveKills[e.challengingWaveIndex] === 8) {
          // Authentic 1981 Galaga: sweeping all 8/8 in a Challenging wave pops an instant 1k/1.5k/2k/3k bonus!
          const cycle = Math.max(0, Math.floor((this.stage - 3) / 4));
          const sweepTable = [1000, 1500, 2000, 3000];
          pts += sweepTable[Math.min(cycle, sweepTable.length - 1)];
          waveSweep = true;
        }
      }
      this.addScore(pts, waveSweep ? e.x : undefined, waveSweep ? e.y : undefined, '#facc15');
      this.pushScoreFeed(
        waveSweep ? 'WAVE SWEEP 8/8!' : 'CHALLENGE TARGET',
        pts,
        waveSweep ? 'gold' : 'accent',
      );
      if (waveSweep) {
        this.setHudCallout('WAVE SWEEP 8 / 8!', `+${(pts - 100).toLocaleString()} BONUS`, 1.4);
      }
      this.emit('enemy_hit', { points: pts });
      return;
    }

    const pts = getEnemyKillPoints(e.kind, isDiving, e.diveEscortCount);
    const popupColor = pts >= 1600 ? '#22d3ee' : pts >= 800 ? '#facc15' : '#f87171';
    this.addScore(pts, e.x, e.y, popupColor);

    if (e.kind === 'boss') {
      const feedLabel =
        pts >= 1600
          ? 'BOSS +2 ESCORTS'
          : pts >= 800
            ? 'BOSS +1 ESCORT'
            : isDiving
              ? 'DIVING BOSS'
              : 'BOSS GALAGA';
      this.pushScoreFeed(feedLabel, pts, pts >= 800 ? 'gold' : 'emerald');
      this.emit('boss_kill', { points: pts });
      if (pts >= 800) {
        this.setHudCallout(
          pts >= 1600 ? 'DOUBLE ESCORT BONUS!' : 'ESCORT BOSS BONUS!',
          `+${pts.toLocaleString()} PTS`,
          1.9,
        );
      }
      // Handle captured ship attached to this Boss!
      if (this.capturedShip && this.capturedShip.bossId === e.id) {
        if (this.capturedShip.state === 'PULLING') {
          // Killed Boss mid-pull -> recover the single fighter cleanly!
          this.recoverMidPullFighter();
        } else if (
          e.state === 'DIVING' ||
          e.state === 'RETURNING' ||
          e.state === 'TRACTOR_APPROACH' ||
          e.state === 'TRACTOR_BEAM'
        ) {
          // Destroyed Boss while diving / returning -> RESCUE into Dual Fighter!
          this.beginFighterRescue();
        } else {
          // Destroyed Boss while docked in formation -> red captured ship turns rogue!
          const cap = this.capturedShip;
          cap.state = 'ROGUE_DIVING';
          cap.timerSec = 0;
          const dx = this.playerX - cap.x;
          const dy = Math.max(60, GALAGA_PLAYER_Y - cap.y);
          const len = Math.hypot(dx, dy);
          cap.vx = (dx / len) * 115;
          cap.vy = (dy / len) * 115;
          this.setHudCallout('ROGUE FIGHTER!', 'WAIT FOR BOSS TO DIVE BEFORE RESCUING', 2.4);
        }
      }
    } else {
      const feedLabel =
        e.kind === 'butterfly'
          ? isDiving
            ? 'DIVING BUTTERFLY'
            : 'BUTTERFLY'
          : isDiving
            ? 'DIVING BEE'
            : 'BEE';
      this.pushScoreFeed(feedLabel, pts, isDiving ? 'crimson' : 'accent');
      this.emit('enemy_hit', { points: pts });
    }
  }

  private hitPlayerShip(impactX: number): void {
    this.emit('player_explosion');

    // Authentic 1981 Dual Fighter mechanic: taking a hit destroys ONLY ONE ship and drops to Single Fighter!
    if (this.dualFighter) {
      const halfSpan = GALAGA_DUAL_SPACING * 0.5;
      const hitLeft = impactX < this.playerX;
      const explodedX = hitLeft ? this.playerX - halfSpan : this.playerX + halfSpan;
      this.explosions.push({
        x: explodedX,
        y: GALAGA_PLAYER_Y,
        elapsedSec: 0,
        durationSec: 0.55,
        isPlayer: true,
      });
      this.dualFighter = false;
      this.playerX = hitLeft ? this.playerX + halfSpan : this.playerX - halfSpan;
      this.playerX = Math.max(GALAGA_PLAYER_MIN_X, Math.min(GALAGA_PLAYER_MAX_X, this.playerX));
      this.respawnInvulnSec = 1.6;
      this.setHudCallout('WINGMAN LOST', 'SINGLE FIGHTER ACTIVE', 1.8);
      return;
    }

    this.playerAlive = false;
    this.explosions.push({
      x: this.playerX,
      y: GALAGA_PLAYER_Y,
      elapsedSec: 0,
      durationSec: 0.65,
      isPlayer: true,
    });
    this.lives = Math.max(0, this.lives - 1);
    if (this.lives <= 0) {
      this.triggerGameOverResults();
    } else {
      this.phase = 'PLAYER_RESPAWN';
      this.phaseTimerSec = 1.65;
    }
  }

  private triggerGameOverResults(): void {
    this.phase = 'RESULTS_TALLY';
    this.phaseTimerSec = 3.2;
    this.playerAlive = false;
    this.playerBullets.length = 0;
    this.enemyBullets.length = 0;
    if (this.capturedShip && this.capturedShip.state === 'RESCUING') {
      this.capturedShip = null;
    }
    this.emit('game_over');
    this.setBanner('GAME OVER', '', 3.2);
  }

  private checkStageClear(): void {
    if (this.phase !== 'FORMATION_PLAY' || this.lives <= 0) return;
    if (this.capturedShip && this.capturedShip.state === 'RESCUING') {
      // Wait for rescued fighter to finish docking into Dual Fighter before advancing stage!
      return;
    }
    const anyAlive = this.enemies.some((e) => e.alive);
    if (!anyAlive && (!this.capturedShip || this.capturedShip.state !== 'ROGUE_DIVING')) {
      this.beginStage(this.stage + 1, true);
    }
  }

  private stepChallengingTally(dt: number): void {
    this.phaseTimerSec -= dt;
    if (this.challengingDisplayedHits < this.challengingHits) {
      this.challengingTallyTickSec += dt;
      while (
        this.challengingTallyTickSec >= 0.045 &&
        this.challengingDisplayedHits < this.challengingHits
      ) {
        this.challengingTallyTickSec -= 0.045;
        this.challengingDisplayedHits += 1;
        this.emit('challenging_tally_blip');
      }
    }
    if (
      !this.challengingBonusApplied &&
      (this.challengingDisplayedHits >= this.challengingHits || this.phaseTimerSec <= 0)
    ) {
      this.challengingDisplayedHits = this.challengingHits;
      this.challengingBonusApplied = true;
      if (this.challengingBonusAwarded > 0) {
        this.addScore(this.challengingBonusAwarded);
        this.pushScoreFeed(
          this.challengingPerfect ? 'PERFECT! 40/40' : 'CHALLENGE BONUS',
          this.challengingBonusAwarded,
          this.challengingPerfect ? 'gold' : 'emerald',
        );
      }
      if (this.challengingPerfect) {
        this.emit('challenging_perfect', { points: 10_000 });
        this.setHudCallout('PERFECT! 40 / 40!', 'SPECIAL BONUS +10,000 PTS', 2.8);
      } else {
        this.setHudCallout(
          `CHALLENGING BONUS`,
          `${this.challengingHits} HITS • +${this.challengingBonusAwarded.toLocaleString()} PTS`,
          2.2,
        );
      }
    }

    if (this.phaseTimerSec <= 0) {
      this.beginStage(this.stage + 1, true);
    }
  }

  /** Step autonomous AI pilot for live Lobby Attract Mode (`SHELL` & `IDLE`). */
  public stepAttract(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const target = this.isAttractChild ? this : this.attractEngine;
    if (!target) return;
    if (!Number.isFinite(this.attractAccumSec)) this.attractAccumSec = 0;
    this.attractAccumSec += Math.min(dt, 0.1);
    const fixedDt = 1 / 60;
    let sub = 0;
    while (this.attractAccumSec >= fixedDt && sub < 4) {
      this.attractAccumSec -= fixedDt;
      target.stepAttractAiFixed(fixedDt);
      sub += 1;
    }
  }

  private stepAttractAiFixed(dt: number): void {
    if (this.runFinished || this.phase === 'RESULTS_TALLY') {
      this.startNewRun();
    }

    // Simple crisp arcade demo AI: dodge nearby enemy bullets/divers, otherwise track nearest enemy X
    let targetX = GALAGA_LOGICAL_W * 0.5 + Math.sin(this.elapsedSec * 1.1) * 58;
    let dangerX: number | null = null;
    let closestDangerDist = 999;

    for (let i = 0; i < this.enemyBullets.length; i++) {
      const eb = this.enemyBullets[i];
      if (eb.y > 145 && eb.y < GALAGA_PLAYER_Y + 8) {
        const d = Math.hypot(eb.x - this.playerX, GALAGA_PLAYER_Y - eb.y);
        if (d < 46 && d < closestDangerDist) {
          closestDangerDist = d;
          dangerX = eb.x;
        }
      }
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.alive || e.state === 'FORMATION') continue;
      if (e.y > 165) {
        const d = Math.hypot(e.x - this.playerX, GALAGA_PLAYER_Y - e.y);
        if (d < 52 && d < closestDangerDist) {
          closestDangerDist = d;
          dangerX = e.x;
        }
      }
    }

    if (dangerX !== null) {
      targetX = dangerX >= this.playerX ? Math.max(24, dangerX - 52) : Math.min(GALAGA_LOGICAL_W - 24, dangerX + 52);
    } else {
      // Line up on lowest alive enemy!
      let bestY = -1;
      for (let i = 0; i < this.enemies.length; i++) {
        const e = this.enemies[i];
        if (e.alive && e.y > bestY && e.y < 232) {
          bestY = e.y;
          targetX = e.x;
        }
      }
    }

    const dx = targetX - this.playerX;
    this.attractAiInput.moveX = Math.abs(dx) < 3 ? 0 : dx > 0 ? 1 : -1;
    this.attractAiInput.dragDeltaX = 0;
    this.attractAiInput.fireHeld = true;
    this.attractAiInput.autoFireEnabled = true;

    this.stepFixed(dt, this.attractAiInput);
  }

  public getRenderView(isAttractMode = false): GalagaRenderView {
    return {
      phase: this.phase,
      stage: this.stage,
      isChallenging: this.difficulty.isChallenging,
      score: this.score,
      lives: this.lives,
      maxLivesDisplay: 5,
      dualFighter: this.dualFighter,
      playerAlive: this.playerAlive,
      playerX: this.playerX,
      playerY: GALAGA_PLAYER_Y,
      respawnInvulnSec: this.respawnInvulnSec,
      wingAnimFrame: Math.floor(this.formationClockSec * 2.8) % 2 === 0 ? 0 : 1,
      elapsedSec: this.elapsedSec,
      phaseTimerSec: this.phaseTimerSec,
      enemies: this.enemies,
      playerBullets: this.playerBullets,
      enemyBullets: this.enemyBullets,
      capturedShip: this.capturedShip,
      explosions: this.explosions,
      popups: this.popups,
      stars: this.stars,
      bannerTitle: this.bannerTitle,
      bannerSubtitle: this.bannerSubtitle,
      bannerTimerSec: this.bannerTimerSec,
      shotsFired: this.shotsFired,
      hits: this.hits,
      challengingHits: this.challengingHits,
      challengingTotal: this.challengingTotal,
      challengingDisplayedHits: this.challengingDisplayedHits,
      challengingBonusAwarded: this.challengingBonusAwarded,
      challengingPerfect: this.challengingPerfect,
      isAttractMode,
    };
  }

  public renderToCanvas(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    state: Readonly<ArcadeCrtSnapshot>,
    tier: 'SHELL' | 'FULL',
  ): void {
    if (!this.renderCallback) return;
    const isLobbyAttract = state.machineState === 'IDLE' && state.cameraMode === 'ARCADE';
    const useAttractSource = state.machineState === 'IDLE' && this.attractEngine !== null;
    const view = useAttractSource
      ? this.attractEngine!.getRenderView(isLobbyAttract)
      : this.getRenderView(isLobbyAttract);
    this.renderCallback(ctx, width, height, view, state, tier);
  }

  public getScore(): number {
    return this.score;
  }

  public getLivesRemaining(): number {
    return this.lives;
  }

  public getMaxLivesDisplay(): number {
    return 5;
  }

  public getStage(): number {
    return this.stage;
  }

  public isDualFighter(): boolean {
    return this.dualFighter;
  }

  public getPhase(): GalagaPhase {
    return this.phase;
  }

  public getShotsFired(): number {
    return this.shotsFired;
  }

  public getHits(): number {
    return this.hits;
  }

  public getActivePlayerBulletCount(): number {
    return this.playerBullets.length;
  }

  public getActiveEnemyBulletCount(): number {
    return this.enemyBullets.length;
  }

  public getEnemies(): readonly GalagaEnemy[] {
    return this.enemies;
  }

  public getCapturedShip(): GalagaCapturedShip | null {
    return this.capturedShip;
  }

  public getPlayerX(): number {
    return this.playerX;
  }

  public setPlayerXForTest(x: number): void {
    this.playerX = x;
  }

  public isRunFinished(): boolean {
    return this.runFinished;
  }

  public isTerminalTally(): boolean {
    return this.phase === 'RESULTS_TALLY' && !this.runFinished;
  }

  public finishTerminalTally(): void {
    if (this.phase === 'RESULTS_TALLY') {
      this.phaseTimerSec = 0;
      this.runFinished = true;
    }
  }

  public resetTransientInputs(): void {
    this.pendingDragPx = 0;
    this.visualStickX = 0;
    this.visualFirePressed = false;
    this.visualFirePulseSec = 0;
  }

  public getTelemetryMeta(): ScoreSubmissionMeta {
    return {
      stage: this.stage,
      shotsFired: this.shotsFired,
      hits: this.hits,
      challengingStagesCleared: this.challengingStagesCleared,
      dualFighterRescues: this.dualFighterRescues,
    };
  }

  public getHudDetails(state: Readonly<ArcadeCrtSnapshot>): ArcadeCrtHudDetails {
    const accuracy =
      this.shotsFired > 0 ? Math.min(100, Math.round((this.hits / this.shotsFired) * 100)) : 0;

    // 4-pip cycle progress toward Challenging Stage (Challenging Stages 3, 7, 11... light gold 4th pip!)
    const posInCycle = this.difficulty.isChallenging ? 4 : ((this.stage - 1) % 4) + 1;
    this.hudPipsPool.length = 4;
    for (let i = 0; i < 4; i++) {
      const lit = i < posInCycle;
      const color = i === 3 ? '#facc15' : '#ef4444';
      if (!this.hudPipsPool[i]) {
        this.hudPipsPool[i] = { lit, color };
      } else {
        this.hudPipsPool[i].lit = lit;
        this.hudPipsPool[i].color = color;
      }
    }

    // Feature chips (Dual Fighter, Captured Ship alert — keep touch HUD crisp and uncluttered!)
    this.hudChipsPool.length = 0;
    if (this.dualFighter) {
      this.hudChipsPool.push({ label: 'DUAL FIGHTER', tone: 'emerald' });
    }
    if (this.capturedShip && this.capturedShip.state === 'ATTACHED') {
      this.hudChipsPool.push({ label: 'SHIP CAPTURED', tone: 'crimson' });
    }

    const isPlaying = state.machineState === 'PLAYING';
    const hasCallout = isPlaying && this.hudCalloutTimerSec > 0;
    const defaultHeadline = !isPlaying
      ? 'INSERT COIN'
      : this.difficulty.isChallenging
        ? `CHALLENGING STAGE ${this.stage}`
        : `STAGE ${this.stage}`;
    const defaultSub = !isPlaying
      ? state.cameraMode === 'PLAY'
        ? 'Press Enter, Space, or Click Screen to Play'
        : 'Press Enter or Click Cabinet to Enter'
      : this.dualFighter
        ? 'Dual Fighter Active • Max 4 Shots'
        : state.autoFireEnabled
          ? '← → Move • Auto-Fire ON (F) • Esc Pause'
          : '← → Move • Space Fire • F Auto-Fire • Esc Pause';
    const defaultTouchSub = !isPlaying
      ? state.cameraMode === 'PLAY'
        ? 'Tap screen to insert coin'
        : 'Tap cabinet to enter'
      : this.capturedShip?.state === 'ATTACHED'
        ? 'Shoot diving Boss to rescue Dual Fighter!'
        : this.dualFighter
          ? 'Dual Fighter Active • Swipe to steer'
          : 'Swipe bottom half to steer';

    return {
      multiplier: this.stage,
      multiplierLabel: 'STAGE',
      hideMultiplierWhenBase: false,
      livesLabel: 'SHIPS',
      extraLifeLabel: '1UP SHIP',
      idleModifierText: this.dualFighter ? 'DUAL FIGHTER' : 'SINGLE FIGHTER',
      headline: hasCallout ? this.hudCalloutTitle : defaultHeadline,
      subtext: hasCallout ? this.hudCalloutSub : defaultSub,
      touchHeadline: hasCallout ? this.hudCalloutTitle : defaultHeadline,
      touchSubtext: hasCallout ? this.hudCalloutSub : defaultTouchSub,
      isEventCallout: hasCallout,
      progressLabel: this.difficulty.isChallenging ? 'CHALLENGE' : 'CYCLE',
      progressPips: this.hudPipsPool,
      secondaryLabel: 'ACCURACY',
      secondaryValue: `${accuracy}%`,
      featureChips: this.hudChipsPool,
      scoreFeed: this.scoreFeed,
    };
  }

  public getVisualStickX(): number {
    return this.visualStickX;
  }

  public getVisualFirePressed(): boolean {
    return this.visualFirePressed;
  }
}
