import RAPIER from '@dimforge/rapier2d-compat';
import {
  TABLE,
  buildTopArchPoints,
  sampleRampCenterline,
  type RampPoint,
  type StandupBankId,
  type Vec2,
} from '../config/tableLayout';
import {
  SPACE_CADET_AIM_FAN,
  addCapsuleSegmentChain,
  applyAimedFlipperShotTransfer,
  buildOffsetRampRails,
  computeRapidKickerMultiplier,
  createKinematicFlipper,
  createLaneDividerCollider,
  createPinballRigidBody,
  createPopBumperCollider,
  createRoundSlingshotCollider,
  createRubberPostCollider,
  createSeededMulberry32,
  createSideCheekCollider,
  createTargetCuboidCollider,
  createWatchdogState,
  isBallCradledOnFlipper,
  makeCollisionGroups,
  projectPointOntoRampSpline,
  sampleBoundedDeflectionRad,
  stepAntiStuckWatchdog,
  stepKinematicFlipper,
  type RapidKickerChainState,
  type RampSplineProjection,
  type WatchdogState,
} from './core';
import {
  SPACE_CADET_PHYSICS_PRESET,
  computePlungerLaunchSpeed,
  type PinballPhysicsPreset,
} from './physicsPreset';
import {
  SPACE_CADET_CENTER_POST_DISABLED_BONUS,
  SPACE_CADET_MAX_BONUS_POOL,
  SPACE_CADET_MAX_JACKPOT_POOL,
  SPACE_CADET_WORMHOLE_REPLAY_DISABLED_BONUS,
  computeSpaceCadetDifficulty,
  type SpaceCadetDifficultyProfile,
} from './spaceCadetDifficulty';
import {
  SpaceCadetMissionController,
  getMissionForRankAndSlot,
  type MissionTransitionEffects,
} from '../game/SpaceCadetMissions';
import type {
  BallLayer,
  DropTargetState,
  PhysicsEvent,
  PhysicsSnapshot,
  SpinnerState,
} from './types';

// 3-layer + gate + retractable center post collision groups
// (upper 16 bits = membership, lower 16 bits = filter)
const GROUP_PLAYFIELD = 0x0001;
const GROUP_RAMP = 0x0002;
const GROUP_BALL = 0x0004;
const GROUP_GATE = 0x0008;
const GROUP_LAUNCH_DECK = 0x0010;
const GROUP_CENTER_POST = 0x0020;

const GROUPS_PLAYFIELD_WALL = makeCollisionGroups(GROUP_PLAYFIELD, GROUP_BALL);
const GROUPS_RAMP_WALL = makeCollisionGroups(GROUP_RAMP, GROUP_BALL);
const GROUPS_LAUNCH_DECK_WALL = makeCollisionGroups(GROUP_LAUNCH_DECK, GROUP_BALL);
const GROUPS_SHOOTER_GATE = makeCollisionGroups(GROUP_GATE, GROUP_BALL);
const GROUPS_CENTER_POST_COL = makeCollisionGroups(GROUP_CENTER_POST, GROUP_BALL);

const GROUPS_BALL_SHOOTER = makeCollisionGroups(GROUP_BALL, GROUP_PLAYFIELD);
const GROUPS_BALL_PLAYFIELD = makeCollisionGroups(
  GROUP_BALL,
  GROUP_PLAYFIELD | GROUP_GATE | GROUP_CENTER_POST,
);
const GROUPS_BALL_RAMP = makeCollisionGroups(GROUP_BALL, GROUP_RAMP);
const GROUPS_BALL_LAUNCH_DECK = makeCollisionGroups(GROUP_BALL, GROUP_LAUNCH_DECK);
const GROUPS_BALL_CAPTURED = makeCollisionGroups(0, 0);

const TOP_LANE_IDS = ['top_lane_1', 'top_lane_2', 'top_lane_3'] as const;
const LAUNCH_LANE_IDS = ['launch_lane_1', 'launch_lane_2', 'launch_lane_3'] as const;
const FUEL_LANE_IDS = [
  'fuel_lane_1',
  'fuel_lane_2',
  'fuel_lane_3',
  'fuel_lane_4',
  'fuel_lane_5',
  'fuel_lane_6',
] as const;

interface ColliderMeta {
  kind:
    | 'bumper'
    | 'slingshot'
    | 'drop_target'
    | 'standup_target'
    | 'flipper'
    | 'center_post'
    | 'wall';
  id: string;
  bankId?: string;
}

interface DropBankRuntime {
  resetTimerSec: number | null;
}

type CaptureKind =
  | 'hyperspace'
  | 'gravity_well'
  | 'black_hole'
  | 'wormhole'
  | 'kickback'
  | 'secondary_kickback'
  | 'skill_shot_return'
  | 'launch_drop_hole';

interface BallCaptureState {
  kind: CaptureKind;
  id: string;
  remainingSec: number;
  holdX: number;
  holdY: number;
  holdHeight: number;
  ejectX: number;
  ejectY: number;
  ejectVx: number;
  ejectVy: number;
  ejectLayer: BallLayer;
  ejectHeight: number;
  ejectInShooterLane: boolean;
  ejectCooldownKeys?: Array<{ key: string; sec: number }>;
  side?: 'left' | 'right';
  armReflexOnEject?: boolean;
  armHyperspaceReflexOnEject?: boolean;
}

export interface WatchdogTriggerRecord {
  x: number;
  y: number;
  layer: BallLayer;
}

let rapierInitPromise: Promise<void> | null = null;

export async function ensureRapierInitialized(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

/**
 * Deterministic 3-layer 2.5D CCD pinball physics engine & authentic Space Cadet arcade ruleset:
 * - Layer 1 ('playfield'): main deck (4 Attack Bumpers, 4 Slingshots/Rebounders, 3 Drop Banks,
 *   13 Standup Targets, 3 Teleporting Wormholes, Hyperspace Kickout, Black Hole, Gravity Well,
 *   Retractable Center Drain Post, 2 Outlane Kickbacks, 2 Flag Spinners, Fuel/Warp/Bonus/Out/Inlanes)
 * - Layer 2 ('ramp'): elevated Catmull-Rom purple Launch Ramp
 * - Layer 3 ('launch_deck'): elevated purple mini-deck at height 0.044m (3 Launch Lanes,
 *   3 Launch Bumpers, Drop-Out Hole onto Left Bonus Lane)
 * - Fixed 240 Hz CCD stepping (fast idle path preserved when no ball is on table)
 */
export class PinballPhysics {
  public readonly preset: PinballPhysicsPreset;
  private readonly world: RAPIER.World;
  private readonly eventQueue: RAPIER.EventQueue;
  private readonly colliderMeta = new Map<number, ColliderMeta>();
  private readonly rng: () => number;

  private ballBody: RAPIER.RigidBody | null = null;
  private ballCollider: RAPIER.Collider | null = null;
  private ballLayer: BallLayer = 'playfield';
  private ballHeight = 0;
  private ballVz = 0;
  private inShooterLane = true;
  private plungerSettled = true;
  private prevBallX: number = TABLE.plunger.x;
  private prevBallY: number = TABLE.plunger.ballSpawnY;

  private captureState: BallCaptureState | null = null;

  private readonly leftFlipperBody: RAPIER.RigidBody;
  private readonly rightFlipperBody: RAPIER.RigidBody;
  private readonly leftFlipperCollider: RAPIER.Collider | null;
  private readonly rightFlipperCollider: RAPIER.Collider | null;
  private readonly centerPostCollider: RAPIER.Collider;
  private leftFlipperAngle: number = TABLE.flippers.left.restAngle;
  private rightFlipperAngle: number = TABLE.flippers.right.restAngle;
  private leftFlipperPressed = false;
  private rightFlipperPressed = false;
  private leftFlipperTouching = false;
  private rightFlipperTouching = false;

  private plungerHeld = false;
  private plungerManualPull = false;
  private plungerCharge = 0;
  private plungerOffset = 0;

  // Player table nudge & authentic tilt-bob protection
  private nudgeCooldownSec = 0;
  private tiltMeter = 0;
  private tilted = false;

  private readonly dropTargetColliders = new Map<string, RAPIER.Collider>();
  private readonly dropTargets: Record<string, DropTargetState> = {};
  private readonly dropBankRuntime = new Map<string, DropBankRuntime>();

  private readonly standupLit: Record<string, boolean> = {};
  private readonly standupBankResetTimers = new Map<StandupBankId, number>();

  private readonly rolloverLit: Record<string, boolean> = {};
  private readonly rolloverInside = new Set<string>();
  private topLanesResetTimerSec: number | null = null;
  private launchLanesResetTimerSec: number | null = null;

  private readonly spinners: Record<string, SpinnerState> = {};
  private readonly spinnerHalfRevParity = new Map<string, number>();
  private readonly flashIntensity: Record<string, number> = {};
  private readonly hitCooldowns = new Map<string, number>();

  private readonly rampCenterline: RampPoint[];
  private readonly rampEntryTangent: Vec2;
  private rampReentryCooldown = 0;
  private launchDeckBounceCount = 0;

  // Authentic Space Cadet Table State
  private multiplierIndex = 0;
  private scoreMultiplier = 1;
  private multiplierDecayTimerSec = 0;

  private attackBumperTier = 0;
  private attackBumperDecaySec = 0;
  private launchBumperTier = 0;
  private launchBumperDecaySec = 0;

  private hyperspaceLevel = 0;
  private hyperspaceDecaySec = 0;
  private hyperspaceReflexTimerSec = 0;
  private gravityWellActive = false;

  private centerPostUp = false;
  private centerPostTimerSec = 0;
  private centerPostHitsRemaining = 0;

  private kickbackLeftArmed = false;
  private kickbackRightArmed = false;
  private kickbackLeftPathTimerSec = 0;
  private kickbackRightPathTimerSec = 0;
  private kickbackLeftFuelGuideSec = 0;
  private rightSecondaryArmedSec = 0;

  private extraBallLit = false;

  private redeployTimerSec = 0;
  private replayLit = false;
  private replayTimerSec = 0;
  private wormholeReplayUsedThisBall = false;

  private wormholeOpen = false;
  private wormholeDestIndex = 0;

  private fuelLevel = 6;
  private fuelDecayTimerSec = 12.0;

  // Score-driven difficulty scaling
  private difficultyScore = 0;
  private difficulty: SpaceCadetDifficultyProfile = computeSpaceCadetDifficulty(0);

  private flagsUpgraded = false;
  private jackpotActive = false;
  private bonusActive = false;
  private bonusHold = false;
  private boosterDecayTimerSec = 0;

  private bonusPool: number = TABLE.scoring.initialBonusPool;
  private jackpotPool: number = TABLE.scoring.initialJackpotPool;

  private medalLevel = 0;
  private medalDecayTimerSec = 0;

  private spaceWarpLit = false;
  private spaceWarpTimerSec = 0;

  private reflexTimerSec = 0;

  private skillShotTier = 0;
  private skillShotArmed = false;
  private skillShotAvailable = false;
  private launchElapsedSec = 0;
  private deployArchFlashTimerSec = 0;
  private deployArchMaxTier = 0;

  private readonly missions = new SpaceCadetMissionController();

  private simTimeSec = 0;
  private readonly kickerChainState: RapidKickerChainState = {
    lastHitTimeSec: -10,
    chainCount: 0,
  };

  // Safety-net anti-stuck watchdog (fallback only; excludes shooter lane, captures & flipper cradling)
  private readonly watchdogState: WatchdogState = createWatchdogState(0, 0);
  private readonly watchdogTriggers: WatchdogTriggerRecord[] = [];
  private watchdogConsecutiveRescues = 0;
  private watchdogLastRescueX = 0;
  private watchdogLastRescueY = 0;

  private accumulator = 0;
  private readonly substepDt: number;
  private readonly pendingEvents: PhysicsEvent[] = [];
  private disposed = false;

  private readonly dropTargetsSnapshot: Record<string, DropTargetState> = {};
  private readonly dropTargetKeys: string[] = [];
  private readonly spinnersSnapshot: Record<string, SpinnerState> = {};
  private readonly spinnerKeys: string[] = [];
  private readonly snapshotContainer: PhysicsSnapshot;

  constructor(seed?: number, preset: PinballPhysicsPreset = SPACE_CADET_PHYSICS_PRESET) {
    this.preset = preset;
    this.substepDt = preset.substeps.fixedDt;
    this.rng = createSeededMulberry32(seed ?? ((Date.now() ^ 0x5f3759df) >>> 0));

    this.world = new RAPIER.World({ x: 0, y: preset.gravity.playfieldY });
    this.world.timestep = this.substepDt;
    this.eventQueue = new RAPIER.EventQueue(true);
    this.rampCenterline = sampleRampCenterline(TABLE.leftRamp.samplesPerSegment);

    const p0 = this.rampCenterline[0];
    const p1 = this.rampCenterline[4];
    const etLen = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
    this.rampEntryTangent = { x: (p1.x - p0.x) / etLen, y: (p1.y - p0.y) / etLen };

    this.initStateMaps();
    this.buildOuterWallsAndGuides();
    this.buildSideCheeks();
    this.buildTopLaneDividers();
    this.buildBumpers();
    this.buildSlingshots();
    this.buildDropTargets();
    this.buildStandupTargets();
    this.buildElevatedLeftRamp();
    this.buildLaunchDeck();
    this.centerPostCollider = this.buildCenterPost();

    const { left, right, leftCollider, rightCollider } = this.buildFlippers();
    this.leftFlipperBody = left;
    this.rightFlipperBody = right;
    this.leftFlipperCollider = leftCollider;
    this.rightFlipperCollider = rightCollider;

    this.snapshotContainer = {
      ballActive: false,
      ballX: TABLE.plunger.x,
      ballY: TABLE.plunger.ballSpawnY,
      ballHeight: 0,
      ballVx: 0,
      ballVy: 0,
      ballLayer: 'playfield',
      inShooterLane: true,
      plungerSettled: true,
      ballCaptured: false,
      leftFlipperAngle: this.leftFlipperAngle,
      rightFlipperAngle: this.rightFlipperAngle,
      plungerCharge: 0,
      plungerOffset: 0,
      dropTargets: this.dropTargetsSnapshot,
      standupLit: this.standupLit,
      rolloverLit: this.rolloverLit,
      spinners: this.spinnersSnapshot,
      scoreMultiplier: this.scoreMultiplier,
      multiplierIndex: this.multiplierIndex,
      multiplierDecayTimerSec: this.multiplierDecayTimerSec,
      attackBumperTier: this.attackBumperTier,
      launchBumperTier: this.launchBumperTier,
      hyperspaceLevel: this.hyperspaceLevel,
      hyperspaceDecaySec: this.hyperspaceDecaySec,
      hyperspaceReflexTimerSec: this.hyperspaceReflexTimerSec,
      gravityWellActive: this.gravityWellActive,
      centerPostUp: this.centerPostUp,
      centerPostTimerSec: this.centerPostTimerSec,
      centerPostHitsRemaining: this.centerPostHitsRemaining,
      kickbackLeftArmed: this.kickbackLeftArmed,
      kickbackRightArmed: this.kickbackRightArmed,
      kickbackLeftPathTimerSec: this.kickbackLeftPathTimerSec,
      kickbackRightPathTimerSec: this.kickbackRightPathTimerSec,
      extraBallLit: this.extraBallLit,
      redeployTimerSec: this.redeployTimerSec,
      replayLit: this.replayLit,
      replayTimerSec: this.replayTimerSec,
      wormholeOpen: this.wormholeOpen,
      wormholeDestIndex: this.wormholeDestIndex,
      fuelLevel: this.fuelLevel,
      fuelDecayTimerSec: this.fuelDecayTimerSec,
      flagsUpgraded: this.flagsUpgraded,
      jackpotActive: this.jackpotActive,
      bonusActive: this.bonusActive,
      bonusHold: this.bonusHold,
      boosterDecayTimerSec: this.boosterDecayTimerSec,
      medalLevel: this.medalLevel,
      medalDecayTimerSec: this.medalDecayTimerSec,
      bonusPool: this.bonusPool,
      jackpotPool: this.jackpotPool,
      spaceWarpLit: this.spaceWarpLit,
      reflexTimerSec: this.reflexTimerSec,
      skillShotTier: this.skillShotTier,
      deployArchFlashTimerSec: this.deployArchFlashTimerSec,
      deployArchMaxTier: this.deployArchMaxTier,
      difficultyLevel: this.difficulty.level,
      difficultyLabel: this.difficulty.label,
      difficultyIntensity: this.difficulty.intensity,
      gravityScale: this.difficulty.gravityScale,
      mission: this.missions.getSnapshot(),
      flashIntensity: this.flashIntensity,
    };
  }

  public getDifficultyProfile(): Readonly<SpaceCadetDifficultyProfile> {
    return this.difficulty;
  }

  /**
   * Dynamically scales playfield gravity, flipper liveliness, kicker intensity, and feature timers
   * based on the current run score. Safe to call whenever score updates or resets.
   */
  public setDifficultyScore(score: number): void {
    if (this.disposed) return;
    const safeScore = Number.isFinite(score) ? Math.max(0, score) : 0;
    if (safeScore === this.difficultyScore) return;
    const prevLevel = this.difficulty.level;
    this.difficultyScore = safeScore;
    const next = computeSpaceCadetDifficulty(safeScore);
    this.difficulty = next;

    this.world.gravity.y = this.preset.gravity.playfieldY * next.gravityScale;
    this.leftFlipperCollider?.setRestitution(next.flipperRestitution);
    this.rightFlipperCollider?.setRestitution(next.flipperRestitution);

    if (this.fuelDecayTimerSec > next.fuelSegmentSec) {
      this.fuelDecayTimerSec = next.fuelSegmentSec;
    }
    if (this.centerPostUp) {
      if (next.centerPostDurationSec <= 0 || next.centerPostMaxHits <= 0) {
        this.setCenterPost(false);
      } else {
        this.centerPostTimerSec = Math.min(this.centerPostTimerSec, next.centerPostDurationSec);
        this.centerPostHitsRemaining = Math.min(
          this.centerPostHitsRemaining,
          next.centerPostMaxHits,
        );
      }
    }
    if (this.replayLit) {
      if (next.wormholeReplayDurationSec <= 0) {
        this.replayLit = false;
        this.replayTimerSec = 0;
      } else {
        this.replayTimerSec = Math.min(this.replayTimerSec, next.wormholeReplayDurationSec);
      }
    }

    if (next.level > prevLevel) {
      this.pendingEvents.push({
        type: 'difficulty_changed',
        level: next.level,
        label: next.label,
        gravityScale: next.gravityScale,
      });
    }
  }

  public setRankForTest(rank: number, progressLights = 0): void {
    this.missions.setRankForTest(rank, progressLights);
  }

  private syncMissionTargetLights(): void {
    const flags = this.missions.getTargetLitFlags();
    this.standupLit['mission_spot_1'] = flags[0];
    this.standupLit['mission_spot_2'] = flags[1];
    this.standupLit['mission_spot_3'] = flags[2];
  }

  private applyMissionEffects(effects: MissionTransitionEffects): void {
    if (effects.started) {
      this.syncMissionTargetLights();
      this.fuelLevel = 6;
      this.fuelDecayTimerSec = this.difficulty.fuelSegmentSec;
      this.syncFuelLights();
      this.pendingEvents.push({
        type: 'mission_started',
        missionId: effects.started.id,
        missionName: effects.started.name,
      });
    }
    if (effects.completed) {
      const c = effects.completed;
      this.syncMissionTargetLights();
      const postEnabled =
        c.raisesCenterPost &&
        this.difficulty.centerPostDurationSec > 0 &&
        this.difficulty.centerPostMaxHits > 0;
      if (postEnabled) {
        this.setCenterPost(
          true,
          this.difficulty.centerPostDurationSec,
          this.difficulty.centerPostMaxHits,
        );
      }
      this.pendingEvents.push({
        type: 'mission_completed',
        missionId: c.mission.id,
        missionName: c.mission.name,
        rewardPoints: c.rewardPoints,
        progressLights: c.progressLightsAwarded,
        raisesCenterPost: postEnabled,
      });
      if (c.rankChanged !== 0) {
        this.pendingEvents.push({
          type: 'rank_changed',
          rank: c.newRank,
          rankName: c.newRankName,
          delta: c.rankChanged,
        });
      }
    }
    if (effects.aborted) {
      this.syncMissionTargetLights();
      this.pendingEvents.push({
        type: 'mission_aborted',
        missionId: effects.aborted.mission.id,
        missionName: effects.aborted.mission.name,
        reason: effects.aborted.reason,
      });
    }
  }

  private emitEvent(evt: PhysicsEvent, feedMissions = true): void {
    this.pendingEvents.push(evt);
    if (feedMissions && !this.tilted) {
      this.applyMissionEffects(this.missions.processEvent(evt));
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ballBody = null;
    this.ballCollider = null;
    this.captureState = null;
    this.dropTargetColliders.clear();
    this.colliderMeta.clear();
    this.pendingEvents.length = 0;
    this.eventQueue.free();
    this.world.free();
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public getPlungerCharge(): number {
    return this.plungerCharge;
  }

  public getWatchdogTriggers(): WatchdogTriggerRecord[] {
    return this.watchdogTriggers.map((r) => ({ ...r }));
  }

  private accumulatePools(basePoints: number): void {
    if (basePoints <= 0) return;
    if (this.bonusActive) {
      this.bonusPool = Math.min(SPACE_CADET_MAX_BONUS_POOL, this.bonusPool + basePoints);
    }
    if (this.jackpotActive) {
      this.jackpotPool = Math.min(SPACE_CADET_MAX_JACKPOT_POOL, this.jackpotPool + basePoints);
    }
  }

  private syncFuelLights(): void {
    for (let i = 0; i < FUEL_LANE_IDS.length; i++) {
      this.rolloverLit[FUEL_LANE_IDS[i]] = i < this.fuelLevel;
    }
  }

  private initStateMaps(): void {
    for (const bank of TABLE.dropTargetBanks) {
      this.dropBankRuntime.set(bank.id, { resetTimerSec: null });
      for (const target of bank.targets) {
        this.dropTargets[target.id] = {
          id: target.id,
          bankId: bank.id,
          isDown: false,
          dropAmount: 0,
        };
        if (!(target.id in this.dropTargetsSnapshot)) {
          this.dropTargetKeys.push(target.id);
          this.dropTargetsSnapshot[target.id] = {
            id: target.id,
            bankId: bank.id,
            isDown: false,
            dropAmount: 0,
          };
        }
        this.flashIntensity[target.id] = 0;
      }
    }

    for (const target of TABLE.standupTargets) {
      this.standupLit[target.id] = false;
      this.flashIntensity[target.id] = 0;
    }

    for (const lane of TABLE.rolloverLanes) {
      this.rolloverLit[lane.id] = false;
      this.flashIntensity[lane.id] = 0;
    }

    for (const bumper of TABLE.bumpers) {
      this.flashIntensity[bumper.id] = 0;
    }

    for (const sling of TABLE.slingshots) {
      this.flashIntensity[sling.id] = 0;
    }

    for (const wh of TABLE.wormholes) {
      this.flashIntensity[wh.id] = 0;
    }

    for (const kb of TABLE.kickbacks) {
      this.flashIntensity[kb.id] = 0;
    }

    this.flashIntensity['left_ramp'] = 0;
    this.flashIntensity['launch_deck'] = 0;
    this.flashIntensity['hyperspace_kickout'] = 0;
    this.flashIntensity['gravity_well'] = 0;
    this.flashIntensity['black_hole_kickout'] = 0;
    this.flashIntensity['center_post'] = 0;

    for (const sp of TABLE.spinners) {
      this.spinners[sp.id] = {
        id: sp.id,
        angle: 0,
        angularVelocity: 0,
        lastBallSpeed: 0,
        accumulatedHalfRev: 0,
      };
      if (!(sp.id in this.spinnersSnapshot)) {
        this.spinnerKeys.push(sp.id);
        this.spinnersSnapshot[sp.id] = {
          id: sp.id,
          angle: 0,
          angularVelocity: 0,
          lastBallSpeed: 0,
          accumulatedHalfRev: 0,
        };
      }
      this.spinnerHalfRevParity.set(sp.id, 0);
    }

    this.syncFuelLights();
  }

  private buildOuterWallsAndGuides(): void {
    const wallRadius = 0.005;
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const rubberMat = this.preset.surfaceMaterials.rubberPost;

    // 72-segment smooth Top Arch (low restitution, near-zero friction for chatter-free glide)
    const archPts = buildTopArchPoints();
    addCapsuleSegmentChain(this.world, archPts, wallRadius, GROUPS_PLAYFIELD_WALL, guideMat);

    // Right outer wall (shooter lane)
    addCapsuleSegmentChain(
      this.world,
      [
        { x: TABLE.halfWidth, y: TABLE.topArch.centerY },
        { x: TABLE.halfWidth, y: TABLE.halfLength },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );

    // Left outer wall
    addCapsuleSegmentChain(
      this.world,
      [
        { x: -TABLE.halfWidth, y: TABLE.topArch.centerY },
        { x: -TABLE.halfWidth, y: TABLE.halfLength },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );

    // Shooter lane bottom floor
    addCapsuleSegmentChain(
      this.world,
      [
        { x: TABLE.shooterDividerX, y: TABLE.halfLength },
        { x: TABLE.halfWidth, y: TABLE.halfLength },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );

    // Shooter lane divider wall
    addCapsuleSegmentChain(
      this.world,
      [
        { x: TABLE.shooterDividerX, y: TABLE.halfLength },
        { x: TABLE.shooterDividerX, y: TABLE.shooterDividerTopY },
      ],
      TABLE.shooterDividerHalfThick,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );

    // Physical one-way shooter lane gates (block re-entry once ball enters playfield)
    addCapsuleSegmentChain(this.world, TABLE.shooterGate, 0.0045, GROUPS_SHOOTER_GATE, guideMat);
    // Upper shooter-mouth one-way gate from hyperspace_outer_guide apex up to top arch
    addCapsuleSegmentChain(
      this.world,
      [TABLE.shooterMouthGate.start, TABLE.shooterMouthGate.end],
      0.0045,
      GROUPS_SHOOTER_GATE,
      guideMat,
    );

    // Flush inlane/bonus/outlane divider rails & lower apron funnels (smooth guideRail class)
    const r = TABLE.inlaneGuides.railRadius;
    addCapsuleSegmentChain(this.world, TABLE.inlaneGuides.leftDivider, r, GROUPS_PLAYFIELD_WALL, guideMat);
    addCapsuleSegmentChain(
      this.world,
      TABLE.inlaneGuides.leftBonusDivider,
      r,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );
    addCapsuleSegmentChain(this.world, TABLE.inlaneGuides.rightDivider, r, GROUPS_PLAYFIELD_WALL, guideMat);
    addCapsuleSegmentChain(this.world, TABLE.inlaneGuides.leftApron, 0.006, GROUPS_PLAYFIELD_WALL, guideMat);
    addCapsuleSegmentChain(this.world, TABLE.inlaneGuides.rightApron, 0.006, GROUPS_PLAYFIELD_WALL, guideMat);

    // Sculpted guide islands (hyperspace_inner_wall, left_orbit_inner_wall, hyperspace_outer_guide)
    for (const island of TABLE.guideIslands) {
      addCapsuleSegmentChain(this.world, island.points, island.radius, GROUPS_PLAYFIELD_WALL, guideMat);
    }

    // Smooth downward-right roof bridging hyperspace_outer_guide apex to shooterDivider top:
    // prevents balls from entering the narrow wedge between them, while weak shooter launches
    // roll cleanly back down into the shooter lane for the Skill Shot Escape Chute.
    addCapsuleSegmentChain(
      this.world,
      [
        TABLE.shooterEscapeRoofStart,
        { x: TABLE.shooterDividerX, y: TABLE.shooterDividerTopY },
      ],
      0.005,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
    );

    // Rubberized guide posts
    for (const post of TABLE.posts) {
      createRubberPostCollider(this.world, post, GROUPS_PLAYFIELD_WALL, rubberMat);
    }
  }

  private buildSideCheeks(): void {
    const rubberMat = this.preset.surfaceMaterials.rubberPost;

    for (const cheek of TABLE.sideCheeks) {
      createSideCheekCollider(this.world, cheek, GROUPS_PLAYFIELD_WALL, rubberMat);
    }
  }

  private buildTopLaneDividers(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    for (const div of TABLE.topLaneDividers) {
      createLaneDividerCollider(this.world, div, GROUPS_PLAYFIELD_WALL, guideMat);
    }
  }

  private buildBumpers(): void {
    const bumperMat = this.preset.surfaceMaterials.popBumper;
    for (const b of TABLE.bumpers) {
      const groups =
        b.layer === 'launch_deck' ? GROUPS_LAUNCH_DECK_WALL : GROUPS_PLAYFIELD_WALL;
      const collider = createPopBumperCollider(this.world, b, groups, bumperMat);
      this.colliderMeta.set(collider.handle, { kind: 'bumper', id: b.id });
    }
  }

  private buildSlingshots(): void {
    const rubberMat = this.preset.surfaceMaterials.rubberPost;
    for (const s of TABLE.slingshots) {
      const borderR = s.id.startsWith('rebounder_') ? 0.004 : 0.0055;
      const collider = createRoundSlingshotCollider(
        this.world,
        s.vertices,
        borderR,
        GROUPS_PLAYFIELD_WALL,
        rubberMat,
      );
      if (!collider) continue;
      this.colliderMeta.set(collider.handle, { kind: 'slingshot', id: s.id });
    }
  }

  private buildDropTargets(): void {
    const targetMat = this.preset.surfaceMaterials.target;
    for (const bank of TABLE.dropTargetBanks) {
      for (const target of bank.targets) {
        const collider = createTargetCuboidCollider(
          this.world,
          target,
          GROUPS_PLAYFIELD_WALL,
          targetMat,
        );
        this.dropTargetColliders.set(target.id, collider);
        this.colliderMeta.set(collider.handle, {
          kind: 'drop_target',
          id: target.id,
          bankId: bank.id,
        });
      }
    }
  }

  private buildStandupTargets(): void {
    const targetMat = this.preset.surfaceMaterials.target;
    for (const target of TABLE.standupTargets) {
      const collider = createTargetCuboidCollider(
        this.world,
        target,
        GROUPS_PLAYFIELD_WALL,
        targetMat,
      );
      this.colliderMeta.set(collider.handle, {
        kind: 'standup_target',
        id: target.id,
      });
    }
  }

  private buildElevatedLeftRamp(): void {
    const { leftRail, rightRail } = buildOffsetRampRails(
      this.rampCenterline,
      TABLE.leftRamp.trackHalfWidth,
      { samples: 3, maxFlare: 0.008 },
    );

    const guideMat = this.preset.surfaceMaterials.guideRail;
    addCapsuleSegmentChain(this.world, leftRail, TABLE.leftRamp.railThickness, GROUPS_RAMP_WALL, guideMat);
    addCapsuleSegmentChain(this.world, rightRail, TABLE.leftRamp.railThickness, GROUPS_RAMP_WALL, guideMat);
  }

  private buildLaunchDeck(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const outline = TABLE.launchDeck.outline;
    if (outline.length >= 3) {
      const closed = [...outline, outline[0]];
      addCapsuleSegmentChain(this.world, closed, 0.004, GROUPS_LAUNCH_DECK_WALL, guideMat);
    }

    for (const div of TABLE.launchDeck.laneDividers) {
      createLaneDividerCollider(this.world, div, GROUPS_LAUNCH_DECK_WALL, guideMat);
    }
  }

  private buildCenterPost(): RAPIER.Collider {
    const rubberMat = this.preset.surfaceMaterials.rubberPost;
    const col = createRubberPostCollider(
      this.world,
      TABLE.centerPost,
      GROUPS_CENTER_POST_COL,
      rubberMat,
      undefined,
      true,
    );
    col.setEnabled(false);
    this.colliderMeta.set(col.handle, { kind: 'center_post', id: 'center_post' });
    return col;
  }

  private buildFlippers(): {
    left: RAPIER.RigidBody;
    right: RAPIER.RigidBody;
    leftCollider: RAPIER.Collider | null;
    rightCollider: RAPIER.Collider | null;
  } {
    const { left: lDef, right: rDef } = TABLE.flippers;
    const flipperMat = this.preset.surfaceMaterials.flipper;

    const leftFlipper = createKinematicFlipper(
      this.world,
      'left',
      lDef,
      GROUPS_PLAYFIELD_WALL,
      flipperMat,
      undefined,
      false,
    );
    if (leftFlipper.collider) {
      this.colliderMeta.set(leftFlipper.collider.handle, { kind: 'flipper', id: 'flipper_left' });
    }

    const rightFlipper = createKinematicFlipper(
      this.world,
      'right',
      rDef,
      GROUPS_PLAYFIELD_WALL,
      flipperMat,
      undefined,
      false,
    );
    if (rightFlipper.collider) {
      this.colliderMeta.set(rightFlipper.collider.handle, { kind: 'flipper', id: 'flipper_right' });
    }

    return {
      left: leftFlipper.body,
      right: rightFlipper.body,
      leftCollider: leftFlipper.collider,
      rightCollider: rightFlipper.collider,
    };
  }

  private setCenterPost(
    up: boolean,
    durationSec = this.difficulty.centerPostDurationSec,
    maxHits = this.difficulty.centerPostMaxHits,
  ): void {
    if (this.disposed) return;
    if (up && (durationSec <= 0 || maxHits <= 0)) {
      return;
    }
    const changed = this.centerPostUp !== up;
    this.centerPostUp = up;
    this.centerPostTimerSec = up ? durationSec : 0;
    this.centerPostHitsRemaining = up ? maxHits : 0;

    if (up && this.ballBody && this.ballLayer === 'playfield' && !this.captureState) {
      const bPos = this.ballBody.translation();
      const dx = bPos.x - TABLE.centerPost.x;
      const dy = bPos.y - TABLE.centerPost.y;
      const minDist = TABLE.ballRadius + TABLE.centerPost.radius + 0.002;
      const dist = Math.hypot(dx, dy);
      if (dist < minDist) {
        const nx = dist > 1e-5 ? dx / dist : 0;
        const ny = dist > 1e-5 ? dy / dist : -1;
        this.ballBody.setTranslation(
          { x: TABLE.centerPost.x + nx * minDist, y: TABLE.centerPost.y + ny * minDist },
          true,
        );
      }
    }

    this.centerPostCollider.setEnabled(up);
    if (changed) {
      this.flashIntensity['center_post'] = 1.0;
      this.pendingEvents.push({
        type: 'center_post_changed',
        up,
        ...(up ? { durationSec, maxHits } : {}),
      });
    }
  }

  public spawnBallInShooterLane(isRedeploy = false): void {
    if (this.disposed) return;
    this.removeBall();

    const spawnX = TABLE.plunger.x;
    const spawnY = TABLE.plunger.ballSpawnY;

    const { body, collider } = createPinballRigidBody(
      this.world,
      spawnX,
      spawnY,
      TABLE.ballRadius,
      GROUPS_BALL_SHOOTER,
      this.preset,
    );
    this.ballBody = body;
    this.ballCollider = collider;

    this.ballLayer = 'playfield';
    this.ballHeight = 0;
    this.ballVz = 0;
    this.inShooterLane = true;
    this.plungerSettled = true;
    this.captureState = null;
    this.prevBallX = spawnX;
    this.prevBallY = spawnY;
    this.watchdogState.anchorX = spawnX;
    this.watchdogState.anchorY = spawnY;
    this.watchdogState.stagnantSec = 0;
    this.watchdogState.coarseAnchorX = spawnX;
    this.watchdogState.coarseAnchorY = spawnY;
    this.watchdogState.coarseStagnantSec = 0;
    this.watchdogConsecutiveRescues = 0;
    this.leftFlipperTouching = false;
    this.rightFlipperTouching = false;
    this.rampReentryCooldown = 0;
    this.skillShotTier = 0;
    this.skillShotArmed = false;
    this.skillShotAvailable = false;
    this.launchElapsedSec = 0;
    this.plungerCharge = 0;
    this.plungerOffset = 0;
    this.plungerManualPull = false;
    this.nudgeCooldownSec = 0;
    this.tiltMeter = 0;
    this.tilted = false;
    this.kickerChainState.chainCount = 0;
    this.rolloverInside.clear();

    // Zero free grace-period ball save on launch (isRedeploy kept for API compatibility)
    void isRedeploy;
    this.redeployTimerSec = 0;
  }

  public debugPlaceBall(
    x: number,
    y: number,
    vx = 0,
    vy = 0,
    layer: BallLayer = 'playfield',
  ): void {
    if (this.disposed) return;
    if (!this.ballBody || !this.ballCollider) {
      this.spawnBallInShooterLane();
    }
    if (!this.ballBody || !this.ballCollider) return;

    this.captureState = null;
    this.rampReentryCooldown = 0;
    this.launchDeckBounceCount = 0;
    this.skillShotArmed = false;
    this.skillShotTier = 0;
    this.inShooterLane = layer === 'playfield' && x > TABLE.shooterDividerX;
    this.plungerSettled =
      this.inShooterLane && Math.abs(vy) < 0.02 && y >= TABLE.plunger.ballSpawnY - 0.02;
    this.ballLayer = layer;
    if (layer === 'ramp') {
      this.ballHeight = this.sampleRampHeightAt(x, y).height;
      this.ballCollider.setCollisionGroups(GROUPS_BALL_RAMP);
    } else if (layer === 'launch_deck') {
      this.ballHeight = TABLE.launchDeck.height;
      this.ballCollider.setCollisionGroups(GROUPS_BALL_LAUNCH_DECK);
    } else if (this.inShooterLane) {
      this.ballHeight = 0;
      this.ballCollider.setCollisionGroups(GROUPS_BALL_SHOOTER);
    } else {
      this.ballHeight = 0;
      this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
    }
    this.ballVz = 0;

    this.ballBody.setTranslation({ x, y }, true);
    this.ballBody.setLinvel({ x: vx, y: vy }, true);
    this.ballBody.setAngvel(0, true);
    this.prevBallX = x;
    this.prevBallY = y;
    this.watchdogState.anchorX = x;
    this.watchdogState.anchorY = y;
    this.watchdogState.stagnantSec = 0;
    this.watchdogState.coarseAnchorX = x;
    this.watchdogState.coarseAnchorY = y;
    this.watchdogState.coarseStagnantSec = 0;
    this.watchdogConsecutiveRescues = 0;
    this.leftFlipperTouching = false;
    this.rightFlipperTouching = false;
    this.rolloverInside.clear();
  }

  public removeBall(): void {
    if (this.disposed) return;
    if (this.ballBody) {
      this.world.removeRigidBody(this.ballBody);
      this.ballBody = null;
      this.ballCollider = null;
    }
    this.captureState = null;
    this.ballLayer = 'playfield';
    this.ballHeight = 0;
    this.ballVz = 0;
    this.inShooterLane = true;
    this.plungerSettled = true;
    this.watchdogState.stagnantSec = 0;
    this.watchdogState.coarseStagnantSec = 0;
    this.watchdogConsecutiveRescues = 0;
    this.leftFlipperTouching = false;
    this.rightFlipperTouching = false;
    this.rolloverInside.clear();
  }

  /** Full reset for starting a new game run */
  public resetTableFeatures(): void {
    if (this.disposed) return;
    this.pendingEvents.length = 0;
    this.captureState = null;
    this.watchdogTriggers.length = 0;
    this.watchdogConsecutiveRescues = 0;
    this.leftFlipperTouching = false;
    this.rightFlipperTouching = false;
    this.difficultyScore = 0;
    this.difficulty = computeSpaceCadetDifficulty(0);
    this.world.gravity.y = this.preset.gravity.playfieldY;
    this.leftFlipperCollider?.setRestitution(this.preset.surfaceMaterials.flipper.restitution);
    this.rightFlipperCollider?.setRestitution(this.preset.surfaceMaterials.flipper.restitution);
    this.bonusPool = TABLE.scoring.initialBonusPool;
    this.jackpotPool = TABLE.scoring.initialJackpotPool;
    this.bonusHold = false;
    this.missions.resetGame();
    this.resetBallScopedFeatures(true);
  }

  /** Reset ball-scoped Space Cadet table features on drain (or full game reset) */
  private resetBallScopedFeatures(isNewGame: boolean): void {
    for (const bank of TABLE.dropTargetBanks) {
      this.dropBankRuntime.set(bank.id, { resetTimerSec: null });
      for (const target of bank.targets) {
        const state = this.dropTargets[target.id];
        state.isDown = false;
        state.dropAmount = 0;
        const col = this.dropTargetColliders.get(target.id);
        if (col) col.setEnabled(true);
      }
    }

    for (const target of TABLE.standupTargets) {
      this.standupLit[target.id] = false;
    }
    this.standupBankResetTimers.clear();

    for (const lane of TABLE.rolloverLanes) {
      this.rolloverLit[lane.id] = false;
    }
    this.topLanesResetTimerSec = null;
    this.launchLanesResetTimerSec = null;

    for (const key of Object.keys(this.flashIntensity)) {
      this.flashIntensity[key] = 0;
    }
    this.hitCooldowns.clear();
    this.kickerChainState.chainCount = 0;

    // Reset spinner momentum & parity so residual ticks cannot leak across drains or new games
    for (const sp of Object.values(this.spinners)) {
      if (isNewGame) {
        sp.angle = 0;
      }
      sp.angularVelocity = 0;
      sp.lastBallSpeed = 0;
      sp.accumulatedHalfRev = 0;
      this.spinnerHalfRevParity.set(sp.id, 0);
    }

    this.nudgeCooldownSec = 0;
    this.tiltMeter = 0;
    this.tilted = false;

    if (!isNewGame && !this.bonusHold) {
      this.bonusPool = TABLE.scoring.baseDrainResetBonus;
    }

    this.multiplierIndex = 0;
    this.scoreMultiplier = TABLE.scoring.multipliers[0];
    this.multiplierDecayTimerSec = 0;

    this.attackBumperTier = 0;
    this.attackBumperDecaySec = 0;
    this.launchBumperTier = 0;
    this.launchBumperDecaySec = 0;

    this.hyperspaceLevel = 0;
    this.hyperspaceDecaySec = 0;
    this.hyperspaceReflexTimerSec = 0;
    this.gravityWellActive = false;

    this.centerPostUp = false;
    this.centerPostTimerSec = 0;
    this.centerPostHitsRemaining = 0;
    this.centerPostCollider.setEnabled(false);

    // Out-lane kickers start DISARMED on every ball and must be earned via Left/Right Hazard banks!
    this.kickbackLeftArmed = false;
    this.kickbackRightArmed = false;
    this.kickbackLeftPathTimerSec = 0;
    this.kickbackRightPathTimerSec = 0;
    this.kickbackLeftFuelGuideSec = 0;
    this.rightSecondaryArmedSec = 0;

    this.extraBallLit = false;

    this.redeployTimerSec = 0;
    this.replayLit = false;
    this.replayTimerSec = 0;
    this.wormholeReplayUsedThisBall = false;

    this.wormholeOpen = false;
    this.wormholeDestIndex = 0;

    this.fuelLevel = 6;
    this.fuelDecayTimerSec = this.difficulty.fuelSegmentSec;
    this.syncFuelLights();

    this.flagsUpgraded = false;
    this.jackpotActive = false;
    this.bonusActive = false;
    this.bonusHold = false;
    this.boosterDecayTimerSec = 0;

    this.medalLevel = 0;
    this.medalDecayTimerSec = 0;

    this.spaceWarpLit = false;
    this.spaceWarpTimerSec = 0;
    this.reflexTimerSec = 0;

    this.skillShotTier = 0;
    this.skillShotArmed = false;
    this.skillShotAvailable = false;
    this.launchElapsedSec = 0;
    this.deployArchFlashTimerSec = 0;
    this.deployArchMaxTier = 0;
  }

  private rotateLaneGroup(ids: readonly [string, string, string], dir: 'left' | 'right'): void {
    const a = Boolean(this.rolloverLit[ids[0]]);
    const b = Boolean(this.rolloverLit[ids[1]]);
    const c = Boolean(this.rolloverLit[ids[2]]);
    if (a === b && b === c) return;
    if (dir === 'left') {
      this.rolloverLit[ids[0]] = b;
      this.rolloverLit[ids[1]] = c;
      this.rolloverLit[ids[2]] = a;
    } else {
      this.rolloverLit[ids[0]] = c;
      this.rolloverLit[ids[1]] = a;
      this.rolloverLit[ids[2]] = b;
    }
  }

  public isTilted(): boolean {
    return this.tilted;
  }

  public setLeftFlipper(pressed: boolean): void {
    if (this.disposed) return;
    const effective = pressed && !this.tilted;
    if (effective && !this.leftFlipperPressed) {
      this.pendingEvents.push({ type: 'flipper_activated', side: 'left' });
      if (this.topLanesResetTimerSec === null) {
        this.rotateLaneGroup(TOP_LANE_IDS, 'left');
      }
      if (this.launchLanesResetTimerSec === null) {
        this.rotateLaneGroup(LAUNCH_LANE_IDS, 'left');
      }
    }
    this.leftFlipperPressed = effective;
  }

  public setRightFlipper(pressed: boolean): void {
    if (this.disposed) return;
    const effective = pressed && !this.tilted;
    if (effective && !this.rightFlipperPressed) {
      this.pendingEvents.push({ type: 'flipper_activated', side: 'right' });
      if (this.topLanesResetTimerSec === null) {
        this.rotateLaneGroup(TOP_LANE_IDS, 'right');
      }
      if (this.launchLanesResetTimerSec === null) {
        this.rotateLaneGroup(LAUNCH_LANE_IDS, 'right');
      }
    }
    this.rightFlipperPressed = effective;
  }

  public setPlungerHeld(held: boolean): void {
    if (this.disposed) return;
    if (!held && this.plungerHeld) {
      this.releasePlunger();
    }
    this.plungerHeld = held;
    if (held) {
      this.plungerManualPull = false;
    }
  }

  public setPlungerPull(charge: number | null): void {
    if (this.disposed) return;
    if (charge === null) {
      if (this.plungerManualPull) {
        this.plungerManualPull = false;
        this.releasePlunger();
      }
      return;
    }
    if (!Number.isFinite(charge)) return;
    this.plungerHeld = false;
    this.plungerManualPull = true;
    this.plungerCharge = Math.max(0, Math.min(1, charge));
    this.plungerOffset = this.plungerCharge * TABLE.plunger.maxPullDistance;
  }

  public nudge(direction: 'left' | 'right' | 'up'): {
    applied: boolean;
    warning: boolean;
    tilted: boolean;
  } {
    // Once already tilted, return tilted: false on repeat taps so HUD/SFX/shake only trigger once per ball
    if (this.disposed || this.tilted || this.nudgeCooldownSec > 0) {
      return { applied: false, warning: false, tilted: false };
    }
    if (!this.ballBody || this.inShooterLane || this.captureState || this.ballLayer !== 'playfield') {
      return { applied: false, warning: false, tilted: false };
    }

    this.nudgeCooldownSec = 0.22;
    this.tiltMeter += 1.0;

    if (this.tiltMeter >= 2.65) {
      this.tilted = true;
      this.leftFlipperPressed = false;
      this.rightFlipperPressed = false;
      this.redeployTimerSec = 0;
      this.replayLit = false;
      this.replayTimerSec = 0;
      this.bonusHold = false;
      return { applied: false, warning: false, tilted: true };
    }

    const dvx = direction === 'left' ? 0.28 : direction === 'right' ? -0.28 : 0;
    const dvy = -0.14;
    const cur = this.ballBody.linvel();
    let nx = cur.x + dvx;
    let ny = cur.y + dvy;
    const speed = Math.hypot(nx, ny);
    const maxSpeed = 2.6;
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      nx *= scale;
      ny *= scale;
    }
    this.ballBody.setLinvel({ x: nx, y: ny }, true);
    return { applied: true, warning: this.tiltMeter >= 1.75, tilted: false };
  }

  public releaseAllInputs(): void {
    this.leftFlipperPressed = false;
    this.rightFlipperPressed = false;
    // Cancel any held or manually pulled plunger cleanly without accidentally launching on blur/Esc
    this.plungerHeld = false;
    this.plungerManualPull = false;
    this.plungerCharge = 0;
  }

  private releasePlunger(): void {
    if (this.disposed) return;
    const charge = this.plungerCharge;
    this.plungerCharge = 0;

    if (charge <= 0.03 || !this.ballBody || !this.inShooterLane || this.captureState) {
      return;
    }

    const pos = this.ballBody.translation();
    if (pos.x > TABLE.shooterDividerX && pos.y >= TABLE.plunger.ballSpawnY - 0.07) {
      const { realismVariance } = this.preset.plungerCurve;
      // Scale launch speed by sqrt(gravityScale) so skill-shot calibration & arch crest work cleanly at every slope
      const baseSpeed =
        computePlungerLaunchSpeed(charge, this.preset.plungerCurve) *
        Math.sqrt(this.difficulty.gravityScale);
      const jitterFactor = 1 + (this.rng() * 2 - 1) * realismVariance;
      const launchSpeed = baseSpeed * jitterFactor;

      this.ballBody.setLinvel({ x: 0, y: -launchSpeed }, true);
      this.plungerSettled = false;
      this.skillShotAvailable = true;
      this.skillShotTier = 0;
      this.skillShotArmed = true;
      this.launchElapsedSec = 0;

      this.pendingEvents.push({ type: 'ball_launched', charge, speed: launchSpeed });
    }
  }

  public step(frameDt: number): PhysicsEvent[] {
    if (this.disposed) return [];
    const clampedDt = Math.min(Math.max(frameDt, 0), 0.12);

    // Fast idle path: skip empty 240Hz Rapier WASM stepping when no ball is on the table
    if (
      !this.ballBody &&
      !this.leftFlipperPressed &&
      !this.rightFlipperPressed &&
      !this.plungerHeld &&
      Math.abs(this.leftFlipperAngle - TABLE.flippers.left.restAngle) < 0.001 &&
      Math.abs(this.rightFlipperAngle - TABLE.flippers.right.restAngle) < 0.001
    ) {
      this.simTimeSec += clampedDt;
      this.updateTimersAndAnimations(clampedDt);
      this.updateSpinnerDecayOnly(clampedDt);
      if (this.plungerOffset > 0) this.updatePlunger(clampedDt);
      return this.pendingEvents.splice(0, this.pendingEvents.length);
    }

    this.accumulator += clampedDt;

    while (this.accumulator >= this.substepDt) {
      this.stepSingle(this.substepDt);
      this.accumulator -= this.substepDt;
    }

    return this.pendingEvents.splice(0, this.pendingEvents.length);
  }

  private stepSingle(dt: number): void {
    this.simTimeSec += dt;
    this.updateTimersAndAnimations(dt);
    this.updatePlunger(dt);
    this.updateFlippers(dt);

    if (this.captureState && this.ballBody && this.ballCollider) {
      this.stepCapturedBall(dt);
      this.world.step(this.eventQueue);
      this.eventQueue.drainCollisionEvents(() => {});
      this.updateSpinnerDecayOnly(dt);
      return;
    }

    if (this.ballBody) {
      const pos = this.ballBody.translation();
      this.prevBallX = pos.x;
      this.prevBallY = pos.y;
    }

    this.world.step(this.eventQueue);
    this.processCollisionEvents();

    if (this.ballBody && this.ballCollider) {
      // Continuous-contact flipper shot transfer for balls rolling onto the bat before button press
      if (this.leftFlipperTouching && this.leftFlipperPressed) {
        this.handleFlipperShotTransfer('left');
      }
      if (this.rightFlipperTouching && this.rightFlipperPressed) {
        this.handleFlipperShotTransfer('right');
      }
      this.clampBallVelocity();
      this.updateShooterLaneAndSkillShot();
      if (!this.captureState) {
        this.updateRampLayerAndHeight(dt);
      }
      if (!this.captureState) {
        this.updateFeaturesAndSensors(dt);
      }
      if (!this.captureState) {
        this.updateSpinners(dt);
        this.updateRollovers();
        this.updateAntiStuckWatchdog(dt);
        this.checkDrain();
      } else {
        this.updateSpinnerDecayOnly(dt);
      }
    } else {
      this.updateSpinnerDecayOnly(dt);
    }
  }

  private beginCapture(cap: BallCaptureState): void {
    this.captureState = cap;
    this.leftFlipperTouching = false;
    this.rightFlipperTouching = false;
    if (this.ballBody && this.ballCollider) {
      this.ballCollider.setCollisionGroups(GROUPS_BALL_CAPTURED);
      this.ballBody.setTranslation({ x: cap.holdX, y: cap.holdY }, true);
      this.ballBody.setLinvel({ x: 0, y: 0 }, true);
      this.ballBody.setAngvel(0, true);
    }
    this.ballHeight = cap.holdHeight;
    this.ballVz = 0;
    this.watchdogState.stagnantSec = 0;
    this.watchdogState.coarseStagnantSec = 0;
  }

  private stepCapturedBall(dt: number): void {
    const cap = this.captureState;
    if (!cap || !this.ballBody || !this.ballCollider) return;

    this.ballBody.setTranslation({ x: cap.holdX, y: cap.holdY }, true);
    this.ballBody.setLinvel({ x: 0, y: 0 }, true);
    this.ballBody.setAngvel(0, true);
    this.ballHeight = cap.holdHeight;
    this.watchdogState.stagnantSec = 0;

    cap.remainingSec -= dt;
    if (cap.remainingSec > 0) return;

    this.captureState = null;

    if (cap.ejectCooldownKeys) {
      for (const c of cap.ejectCooldownKeys) {
        this.hitCooldowns.set(c.key, c.sec);
      }
    }

    this.ballLayer = cap.ejectLayer;
    this.ballHeight = cap.ejectHeight;
    this.ballVz = 0;
    this.inShooterLane = cap.ejectInShooterLane;

    if (cap.ejectLayer === 'launch_deck') {
      this.ballCollider.setCollisionGroups(GROUPS_BALL_LAUNCH_DECK);
    } else if (cap.ejectLayer === 'ramp') {
      this.ballCollider.setCollisionGroups(GROUPS_BALL_RAMP);
    } else if (cap.ejectInShooterLane) {
      this.ballCollider.setCollisionGroups(GROUPS_BALL_SHOOTER);
    } else {
      this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
    }

    this.ballBody.setTranslation({ x: cap.ejectX, y: cap.ejectY }, true);
    this.ballBody.setLinvel({ x: cap.ejectVx, y: cap.ejectVy }, true);
    this.ballBody.setAngvel(0, true);
    this.prevBallX = cap.ejectX;
    this.prevBallY = cap.ejectY;
    this.watchdogState.anchorX = cap.ejectX;
    this.watchdogState.anchorY = cap.ejectY;
    this.watchdogState.stagnantSec = 0;
    this.rolloverInside.clear();

    if (cap.armReflexOnEject) {
      this.reflexTimerSec = this.difficulty.reflexWindowSec;
    }
    if (cap.armHyperspaceReflexOnEject) {
      this.hyperspaceReflexTimerSec = this.difficulty.reflexWindowSec;
    }

    switch (cap.kind) {
      case 'hyperspace':
      case 'gravity_well':
      case 'black_hole':
        this.flashIntensity[cap.id] = 1.0;
        this.pendingEvents.push({
          type: 'kickout_ejected',
          id: cap.id,
          x: cap.ejectX,
          y: cap.ejectY,
        });
        break;
      case 'wormhole':
        this.flashIntensity[cap.id] = 1.0;
        this.pendingEvents.push({
          type: 'wormhole_ejected',
          id: cap.id,
          x: cap.ejectX,
          y: cap.ejectY,
        });
        break;
      case 'kickback':
        this.flashIntensity[cap.id] = 1.0;
        if (cap.side === 'left') {
          this.kickbackLeftPathTimerSec = 0.9;
          this.kickbackLeftFuelGuideSec = 0.65;
        } else if (cap.side === 'right') {
          this.kickbackRightPathTimerSec = 0.9;
          this.rightSecondaryArmedSec = 0.9;
        }
        this.pendingEvents.push({
          type: 'kickback_fired',
          id: cap.id,
          side: cap.side ?? 'left',
          x: cap.ejectX,
          y: cap.ejectY,
        });
        break;
      case 'secondary_kickback':
        this.kickbackRightPathTimerSec = 0.9;
        this.skillShotArmed = false;
        this.skillShotAvailable = false;
        this.pendingEvents.push({
          type: 'secondary_kickback_fired',
          x: cap.ejectX,
          y: cap.ejectY,
        });
        break;
      case 'skill_shot_return':
        this.pendingEvents.push({
          type: 'one_way_gate_clicked',
          x: cap.ejectX,
          y: cap.ejectY,
        });
        break;
      case 'launch_drop_hole':
        this.rampReentryCooldown = 0.5;
        this.pendingEvents.push({ type: 'launch_deck_dropped' });
        break;
    }
  }

  private updateTimersAndAnimations(dt: number): void {
    for (const [id, remaining] of this.hitCooldowns.entries()) {
      const next = remaining - dt;
      if (next <= 0) {
        this.hitCooldowns.delete(id);
      } else {
        this.hitCooldowns.set(id, next);
      }
    }

    if (this.rampReentryCooldown > 0) {
      this.rampReentryCooldown = Math.max(0, this.rampReentryCooldown - dt);
    }

    if (this.skillShotAvailable) {
      this.launchElapsedSec += dt;
      if (this.launchElapsedSec > TABLE.scoring.skillShotWindowSec) {
        this.skillShotAvailable = false;
      }
    }

    // Active play timers (only tick while a ball is on the table)
    if (this.ballBody) {
      if (this.redeployTimerSec > 0 && !this.inShooterLane) {
        this.redeployTimerSec = Math.max(0, this.redeployTimerSec - dt);
      }

      if (this.replayTimerSec > 0 && !this.inShooterLane && !this.captureState) {
        this.replayTimerSec = Math.max(0, this.replayTimerSec - dt);
        if (this.replayTimerSec <= 0) {
          this.replayLit = false;
        }
      }

      if (this.reflexTimerSec > 0) {
        this.reflexTimerSec = Math.max(0, this.reflexTimerSec - dt);
      }

      if (this.hyperspaceReflexTimerSec > 0) {
        this.hyperspaceReflexTimerSec = Math.max(0, this.hyperspaceReflexTimerSec - dt);
      }

      if (this.kickbackLeftPathTimerSec > 0) {
        this.kickbackLeftPathTimerSec = Math.max(0, this.kickbackLeftPathTimerSec - dt);
      }
      if (this.kickbackRightPathTimerSec > 0) {
        this.kickbackRightPathTimerSec = Math.max(0, this.kickbackRightPathTimerSec - dt);
      }
      if (this.kickbackLeftFuelGuideSec > 0) {
        this.kickbackLeftFuelGuideSec = Math.max(0, this.kickbackLeftFuelGuideSec - dt);
      }
      if (this.rightSecondaryArmedSec > 0) {
        this.rightSecondaryArmedSec = Math.max(0, this.rightSecondaryArmedSec - dt);
      }
      if (this.deployArchFlashTimerSec > 0) {
        this.deployArchFlashTimerSec = Math.max(0, this.deployArchFlashTimerSec - dt);
        if (this.deployArchFlashTimerSec === 0) {
          this.deployArchMaxTier = 0;
        }
      }

      if (this.centerPostUp) {
        this.centerPostTimerSec -= dt;
        if (this.centerPostTimerSec <= 0) {
          this.setCenterPost(false);
        }
      }

      const buffDecaySec = this.difficulty.buffDecaySec;

      if (this.attackBumperTier > 0) {
        this.attackBumperDecaySec -= dt;
        if (this.attackBumperDecaySec <= 0) {
          this.attackBumperTier = Math.max(0, this.attackBumperTier - 1);
          this.attackBumperDecaySec = this.attackBumperTier > 0 ? buffDecaySec : 0;
          this.pendingEvents.push({
            type: 'bumper_upgraded',
            group: 'attack',
            tier: this.attackBumperTier,
          });
        }
      }

      if (this.launchBumperTier > 0) {
        this.launchBumperDecaySec -= dt;
        if (this.launchBumperDecaySec <= 0) {
          this.launchBumperTier = Math.max(0, this.launchBumperTier - 1);
          this.launchBumperDecaySec = this.launchBumperTier > 0 ? buffDecaySec : 0;
          this.pendingEvents.push({
            type: 'bumper_upgraded',
            group: 'launch',
            tier: this.launchBumperTier,
          });
        }
      }

      if (this.hyperspaceLevel > 0) {
        this.hyperspaceDecaySec -= dt;
        if (this.hyperspaceDecaySec <= 0) {
          this.hyperspaceLevel = Math.max(0, this.hyperspaceLevel - 1);
          this.hyperspaceDecaySec = this.hyperspaceLevel > 0 ? buffDecaySec : 0;
        }
      }

      if (this.multiplierIndex > 0) {
        this.multiplierDecayTimerSec -= dt;
        if (this.multiplierDecayTimerSec <= 0) {
          this.multiplierIndex = Math.max(0, this.multiplierIndex - 1);
          this.scoreMultiplier = TABLE.scoring.multipliers[this.multiplierIndex];
          this.multiplierDecayTimerSec = this.multiplierIndex > 0 ? buffDecaySec : 0;
          this.pendingEvents.push({
            type: 'multiplier_changed',
            multiplier: this.scoreMultiplier,
          });
        }
      }

      if (this.medalLevel > 0) {
        this.medalDecayTimerSec -= dt;
        if (this.medalDecayTimerSec <= 0) {
          this.medalLevel = Math.max(0, this.medalLevel - 1);
          this.medalDecayTimerSec = this.medalLevel > 0 ? buffDecaySec : 0;
        }
      }

      // Booster Bank 4-tier ladder steps down 1 tier per difficulty-scaled buff decay window
      if (this.flagsUpgraded || this.jackpotActive || this.bonusActive || this.bonusHold) {
        this.boosterDecayTimerSec -= dt;
        if (this.boosterDecayTimerSec <= 0) {
          if (this.bonusHold) {
            this.bonusHold = false;
          } else if (this.bonusActive) {
            this.bonusActive = false;
          } else if (this.jackpotActive) {
            this.jackpotActive = false;
          } else if (this.flagsUpgraded) {
            this.flagsUpgraded = false;
          }
          const anyStillLit =
            this.flagsUpgraded || this.jackpotActive || this.bonusActive || this.bonusHold;
          this.boosterDecayTimerSec = anyStillLit ? buffDecaySec : 0;
        }
      }

      if (this.spaceWarpLit) {
        this.spaceWarpTimerSec -= dt;
        if (this.spaceWarpTimerSec <= 0) {
          this.spaceWarpLit = false;
          this.spaceWarpTimerSec = 0;
          this.rolloverLit['space_warp'] = false;
          this.rolloverLit['left_inlane'] = false;
          this.rolloverLit['right_inlane'] = false;
        }
      }

      // Fuel tank scales faster with score (12s/bar at standard down to 6s/bar at Overdrive); empty aborts active mission
      if (!this.inShooterLane && this.fuelLevel > 0) {
        this.fuelDecayTimerSec -= dt;
        if (this.fuelDecayTimerSec <= 0) {
          this.fuelLevel = Math.max(0, this.fuelLevel - 1);
          this.fuelDecayTimerSec = this.fuelLevel > 0 ? this.difficulty.fuelSegmentSec : 0;
          this.syncFuelLights();
          if (this.fuelLevel === 0) {
            this.applyMissionEffects(this.missions.onFuelDepleted());
          }
        }
      }
    }

    const flashDecay = 4.2 * dt;
    for (const key of Object.keys(this.flashIntensity)) {
      if (this.flashIntensity[key] > 0) {
        this.flashIntensity[key] = Math.max(0, this.flashIntensity[key] - flashDecay);
      }
    }

    if (this.nudgeCooldownSec > 0) {
      this.nudgeCooldownSec = Math.max(0, this.nudgeCooldownSec - dt);
    }
    if (this.tiltMeter > 0 && !this.tilted) {
      this.tiltMeter = Math.max(0, this.tiltMeter - this.difficulty.tiltDecayPerSec * dt);
    }

    for (const state of Object.values(this.dropTargets)) {
      const targetVal = state.isDown ? 1 : 0;
      const speed = state.isDown ? 14 : 10;
      if (state.dropAmount < targetVal) {
        state.dropAmount = Math.min(targetVal, state.dropAmount + speed * dt);
      } else if (state.dropAmount > targetVal) {
        state.dropAmount = Math.max(targetVal, state.dropAmount - speed * dt);
      }
    }

    for (const bank of TABLE.dropTargetBanks) {
      const rt = this.dropBankRuntime.get(bank.id);
      if (rt && rt.resetTimerSec !== null) {
        rt.resetTimerSec -= dt;
        if (rt.resetTimerSec <= 0) {
          let blockedByBall = false;
          if (this.ballBody && this.ballLayer === 'playfield' && !this.captureState) {
            const bPos = this.ballBody.translation();
            for (const target of bank.targets) {
              const d = Math.hypot(bPos.x - target.x, bPos.y - target.y);
              if (d < TABLE.ballRadius + target.width * 0.6) {
                blockedByBall = true;
                break;
              }
            }
          }
          if (!blockedByBall) {
            rt.resetTimerSec = null;
            for (const target of bank.targets) {
              this.dropTargets[target.id].isDown = false;
              const col = this.dropTargetColliders.get(target.id);
              if (col) col.setEnabled(true);
            }
            this.pendingEvents.push({ type: 'drop_bank_reset', bankId: bank.id });
          }
        }
      }
    }

    for (const [bankId, remaining] of this.standupBankResetTimers.entries()) {
      const next = remaining - dt;
      if (next <= 0) {
        this.standupBankResetTimers.delete(bankId);
        for (const t of TABLE.standupTargets) {
          if (t.bank === bankId) {
            this.standupLit[t.id] = false;
          }
        }
      } else {
        this.standupBankResetTimers.set(bankId, next);
      }
    }

    if (this.topLanesResetTimerSec !== null) {
      this.topLanesResetTimerSec -= dt;
      if (this.topLanesResetTimerSec <= 0) {
        this.topLanesResetTimerSec = null;
        for (const id of TOP_LANE_IDS) {
          this.rolloverLit[id] = false;
        }
      }
    }

    if (this.launchLanesResetTimerSec !== null) {
      this.launchLanesResetTimerSec -= dt;
      if (this.launchLanesResetTimerSec <= 0) {
        this.launchLanesResetTimerSec = null;
        for (const id of LAUNCH_LANE_IDS) {
          this.rolloverLit[id] = false;
        }
      }
    }
  }

  private updatePlunger(dt: number): void {
    const { maxPullDistance, restY } = TABLE.plunger;
    const { maxChargeTimeSec } = this.preset.plungerCurve;

    if (this.plungerManualPull) {
      this.plungerOffset = this.plungerCharge * maxPullDistance;
    } else if (this.plungerHeld) {
      this.plungerCharge = Math.min(1, this.plungerCharge + dt / maxChargeTimeSec);
      this.plungerOffset = this.plungerCharge * maxPullDistance;
    } else if (this.plungerOffset > 0) {
      this.plungerOffset = Math.max(0, this.plungerOffset - 1.35 * dt);
    }

    if (this.ballBody && this.inShooterLane && !this.captureState) {
      const pos = this.ballBody.translation();
      const vel = this.ballBody.linvel();
      const plungerSurfaceY = restY + this.plungerOffset - TABLE.ballRadius - 0.004;

      if (pos.x > TABLE.shooterDividerX && pos.y >= plungerSurfaceY - 0.002) {
        if (!this.plungerHeld && !this.plungerManualPull && !this.plungerSettled && vel.y > 0.09) {
          // Realistic diminishing elastic bounce off the rubber-tipped spring plunger
          this.ballBody.setTranslation({ x: TABLE.plunger.x, y: plungerSurfaceY - 0.0015 }, true);
          this.ballBody.setLinvel({ x: 0, y: -vel.y * 0.48 }, true);
        } else if (vel.y >= -0.05) {
          this.ballBody.setTranslation({ x: TABLE.plunger.x, y: plungerSurfaceY }, true);
          this.ballBody.setLinvel({ x: 0, y: 0 }, true);
          this.ballBody.setAngvel(0, true);
          if (!this.plungerSettled) {
            this.plungerSettled = true;
            this.skillShotTier = 0;
            this.skillShotAvailable = false;
          }
        }
      }
    }
  }

  private updateFlippers(dt: number): void {
    const { left: lDef, right: rDef } = TABLE.flippers;
    this.leftFlipperAngle = stepKinematicFlipper(
      this.leftFlipperBody,
      this.leftFlipperAngle,
      this.leftFlipperPressed,
      lDef,
      this.preset.flipperKinematics,
      dt,
    );
    this.rightFlipperAngle = stepKinematicFlipper(
      this.rightFlipperBody,
      this.rightFlipperAngle,
      this.rightFlipperPressed,
      rDef,
      this.preset.flipperKinematics,
      dt,
    );
  }

  private processCollisionEvents(): void {
    if (!this.ballBody || !this.ballCollider) {
      this.eventQueue.drainCollisionEvents(() => {});
      return;
    }

    const ballHandle = this.ballCollider.handle;

    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!this.ballBody || this.captureState) return;
      let otherHandle: number | null = null;
      if (h1 === ballHandle) otherHandle = h2;
      else if (h2 === ballHandle) otherHandle = h1;
      if (otherHandle === null) return;

      const meta = this.colliderMeta.get(otherHandle);
      if (!meta) return;

      if (meta.kind === 'flipper') {
        const side = meta.id === 'flipper_left' ? 'left' : 'right';
        if (side === 'left') this.leftFlipperTouching = started;
        else this.rightFlipperTouching = started;
        if (started) {
          this.handleFlipperShotTransfer(side);
        }
        return;
      }

      if (!started) return;

      switch (meta.kind) {
        case 'bumper':
          this.handleBumperCollision(meta.id);
          break;
        case 'slingshot':
          this.handleSlingshotCollision(meta.id);
          break;
        case 'drop_target':
          this.handleDropTargetCollision(meta.id, meta.bankId!);
          break;
        case 'standup_target':
          this.handleStandupTargetCollision(meta.id);
          break;
        case 'center_post':
          this.handleCenterPostCollision();
          break;
      }
    });
  }

  private handleCenterPostCollision(): void {
    if (!this.centerPostUp || this.hitCooldowns.has('center_post')) return;
    this.hitCooldowns.set('center_post', 0.12);
    this.flashIntensity['center_post'] = 1.0;
    this.centerPostHitsRemaining = Math.max(0, this.centerPostHitsRemaining - 1);
    if (this.centerPostHitsRemaining <= 0) {
      // Retract immediately after the saving bounce resolves so the post never traps a draining ball
      this.centerPostTimerSec = Math.min(this.centerPostTimerSec, 0.08);
    }
    this.pendingEvents.push({
      type: 'center_post_hit',
      x: TABLE.centerPost.x,
      y: TABLE.centerPost.y,
    });
  }

  /**
   * Space Cadet aimed flipper shot transfer:
   * - Stationary / held-up flipper uses pure low-restitution (0.22) physics for smooth cradling.
   * - Active upward swing (~49ms) imparts clean normal + tangential shot velocity scaled by
   *   contact lever arm so early/mid/late hits along the blade give accurate left/center/right aim.
   */
  private handleFlipperShotTransfer(side: 'left' | 'right'): void {
    if (!this.ballBody) return;
    const isPressed = side === 'left' ? this.leftFlipperPressed : this.rightFlipperPressed;
    if (!isPressed) return;

    const def = side === 'left' ? TABLE.flippers.left : TABLE.flippers.right;
    const curAngle = side === 'left' ? this.leftFlipperAngle : this.rightFlipperAngle;

    // Only apply active solenoid shot while the flipper is actually sweeping upward
    if (Math.abs(curAngle - def.activeAngle) < 0.04) return;

    const cooldownKey = `flipper_boost_${side}`;
    if (this.hitCooldowns.has(cooldownKey)) return;
    this.hitCooldowns.set(cooldownKey, 0.055);

    applyAimedFlipperShotTransfer(
      this.ballBody,
      side,
      curAngle,
      def,
      this.preset.flipperKinematics,
      SPACE_CADET_AIM_FAN,
    );
  }

  private handleBumperCollision(bumperId: string): void {
    if (this.tilted || !this.ballBody || this.hitCooldowns.has(bumperId)) return;
    const def = TABLE.bumpers.find((b) => b.id === bumperId);
    if (!def) return;

    this.hitCooldowns.set(bumperId, 0.065);
    this.skillShotAvailable = false;

    const cfg = this.preset.surfaceMaterials.popBumper;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();
    const dx = pos.x - def.x;
    const dy = pos.y - def.y;
    const dist = Math.hypot(dx, dy) || 1;
    const baseNx = dx / dist;
    const baseNy = dy / dist;

    // Bounded micro-jitter widens slightly with score difficulty to keep bumper exits crisp and demanding
    const jitterAngle = sampleBoundedDeflectionRad(
      this.rng,
      cfg.jitterDegMin + this.difficulty.kickerJitterBonusDeg * 0.45,
      cfg.jitterDegMax + this.difficulty.kickerJitterBonusDeg,
    );
    const cosJ = Math.cos(jitterAngle);
    const sinJ = Math.sin(jitterAngle);
    const nx = baseNx * cosJ - baseNy * sinJ;
    const ny = baseNx * sinJ + baseNy * cosJ;

    const tx = -ny;
    const ty = nx;
    const tangential = (vel.x * tx + vel.y * ty) * 0.32;

    const kickMult = computeRapidKickerMultiplier(
      this.rng,
      this.simTimeSec,
      this.kickerChainState,
      cfg,
    );
    let baseKick: number;
    let outNx = nx;
    let outNy = ny;
    if (def.group === 'launch') {
      this.launchDeckBounceCount += 1;
      const visitDecay =
        this.launchDeckBounceCount <= 4
          ? 1.0
          : Math.max(0.28, Math.pow(0.76, this.launchDeckBounceCount - 4));
      const launchKickScale = 1 + (this.difficulty.kickerSpeedScale - 1) * 0.45;
      baseKick = cfg.kickSpeed * 0.68 * launchKickScale * visitDecay;
      // After 6 rapid Launch Deck bounces, soften purely upward kicks so ball funnels cleanly to dropHole
      if (this.launchDeckBounceCount >= 6 && outNy < -0.2) {
        outNy = -0.2;
        const nLen = Math.hypot(outNx, outNy) || 1;
        outNx /= nLen;
        outNy /= nLen;
      }
    } else {
      baseKick =
        (def.isSatellite ? cfg.kickSpeed * 0.94 : cfg.kickSpeed) *
        this.difficulty.kickerSpeedScale;
    }
    const maxBumperExit =
      this.preset.velocityCap.maxBumperExitSpeed * this.difficulty.velocityCapScale;
    const exitSpeed = Math.min(maxBumperExit, baseKick * kickMult);

    this.ballBody.setLinvel(
      {
        x: outNx * exitSpeed + tx * tangential,
        y: outNy * exitSpeed + ty * tangential,
      },
      true,
    );

    const tier = def.group === 'launch' ? this.launchBumperTier : this.attackBumperTier;
    // Satellite Bumper (upper-left) & Engine Bumpers score 1,500/2,500/3,500/4,500; Attack Bumpers score 500/1,000/1,500/2,000
    const points =
      def.group === 'launch' || def.isSatellite
        ? TABLE.scoring.launchBumperByTier[tier]
        : TABLE.scoring.attackBumperByTier[tier];

    this.accumulatePools(points);
    this.flashIntensity[bumperId] = 1.0;
    this.emitEvent({
      type: 'bumper_hit',
      id: bumperId,
      group: def.group,
      tier,
      points,
      x: def.x,
      y: def.y,
      speed: exitSpeed,
    });
  }

  private handleSlingshotCollision(slingshotId: string): void {
    if (this.tilted || !this.ballBody || this.hitCooldowns.has(slingshotId)) return;
    const def = TABLE.slingshots.find((s) => s.id === slingshotId);
    if (!def) return;

    const a = def.vertices[0];
    const b = def.vertices[2];
    const pos = this.ballBody.translation();

    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abLenSq = abx * abx + aby * aby || 1e-8;
    const t = ((pos.x - a.x) * abx + (pos.y - a.y) * aby) / abLenSq;
    const sideDot = (pos.x - a.x) * def.kickNormal.x + (pos.y - a.y) * def.kickNormal.y;

    if (sideDot <= 0.001 || t < -0.15 || t > 1.15) {
      return;
    }

    this.hitCooldowns.set(slingshotId, 0.1);
    this.skillShotAvailable = false;

    const cfg = this.preset.surfaceMaterials.slingshotActive;
    const vel = this.ballBody.linvel();
    const jitterAngle = sampleBoundedDeflectionRad(
      this.rng,
      cfg.jitterDegMin + this.difficulty.kickerJitterBonusDeg * 0.45,
      cfg.jitterDegMax + this.difficulty.kickerJitterBonusDeg,
    );
    const cosJ = Math.cos(jitterAngle);
    const sinJ = Math.sin(jitterAngle);
    const nx = def.kickNormal.x * cosJ - def.kickNormal.y * sinJ;
    const ny = def.kickNormal.x * sinJ + def.kickNormal.y * cosJ;

    const tx = -ny;
    const ty = nx;
    const rawTangential = (vel.x * tx + vel.y * ty) * 0.14;
    const tangential = Math.max(-0.18, Math.min(0.14, rawTangential));

    const isUpperRebounder = def.id.startsWith('rebounder_');
    const kickScale = (isUpperRebounder ? 0.92 : 1.0) * this.difficulty.kickerSpeedScale;
    const kickSpeed =
      cfg.kickSpeed *
      kickScale *
      computeRapidKickerMultiplier(this.rng, this.simTimeSec, this.kickerChainState, cfg);

    const outVx = nx * kickSpeed + tx * tangential;
    const rawOutVy = ny * kickSpeed + ty * tangential;
    // Lower slingshots relax their upward safety clamp as score rises, creating real outlane threat
    const outVy =
      !isUpperRebounder && def.kickNormal.y < 0
        ? Math.min(this.difficulty.slingshotUpwardSafetyVy, rawOutVy)
        : rawOutVy;

    this.ballBody.setLinvel({ x: outVx, y: outVy }, true);

    this.accumulatePools(def.points);
    this.flashIntensity[slingshotId] = 1.0;
    this.emitEvent({
      type: 'slingshot_hit',
      id: slingshotId,
      points: def.points,
      x: (a.x + b.x) * 0.5,
      y: (a.y + b.y) * 0.5,
    });
  }

  private handleDropTargetCollision(targetId: string, bankId: string): void {
    if (this.tilted) return;
    const state = this.dropTargets[targetId];
    if (!state || state.isDown) return;

    const bank = TABLE.dropTargetBanks.find((b) => b.id === bankId);
    const targetDef = bank?.targets.find((t) => t.id === targetId);
    if (!bank || !targetDef) return;

    this.skillShotAvailable = false;
    state.isDown = true;

    const col = this.dropTargetColliders.get(targetId);
    if (col) col.setEnabled(false);

    this.accumulatePools(targetDef.points);
    this.flashIntensity[targetId] = 1.0;
    this.emitEvent({
      type: 'drop_target_hit',
      id: targetId,
      bankId,
      points: targetDef.points,
      x: targetDef.x,
      y: targetDef.y,
    });

    const allDown = bank.targets.every((t) => this.dropTargets[t.id].isDown);
    if (allDown) {
      for (const t of bank.targets) {
        this.flashIntensity[t.id] = 1.0;
      }

      let bonus = bank.clearBonus;
      let rewardLabel: string | undefined;

      const buffDecaySec = this.difficulty.buffDecaySec;

      if (bankId === 'bank_booster') {
        if (!this.flagsUpgraded) {
          this.flagsUpgraded = true;
          rewardLabel = 'FLAGS UPGRADED';
        } else if (!this.jackpotActive) {
          this.jackpotActive = true;
          rewardLabel = 'JACKPOT ACTIVE';
        } else if (!this.bonusActive) {
          this.bonusActive = true;
          rewardLabel = 'BONUS ACTIVE';
        } else if (!this.bonusHold) {
          this.bonusHold = true;
          rewardLabel = 'BONUS HOLD';
        } else {
          rewardLabel = 'BOOSTERS MAX';
        }
        this.boosterDecayTimerSec = buffDecaySec;
        this.accumulatePools(bonus);
        this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus, rewardLabel });
      } else if (bankId === 'bank_medal') {
        if (this.medalLevel === 0) {
          this.medalLevel = 1;
          this.medalDecayTimerSec = buffDecaySec;
          bonus = TABLE.scoring.medalRewards[0];
          rewardLabel = 'MEDAL L1 10K';
          this.accumulatePools(bonus);
          this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus, rewardLabel });
        } else if (this.medalLevel === 1) {
          this.medalLevel = 2;
          this.medalDecayTimerSec = buffDecaySec;
          bonus = TABLE.scoring.medalRewards[1];
          rewardLabel = 'MEDAL L2 50K';
          this.accumulatePools(bonus);
          this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus, rewardLabel });
        } else {
          // Level 3 awards an Extra Ball attempt and resets the Medal ladder to 0 (prevents infinite L3 farming!)
          this.medalLevel = 0;
          this.medalDecayTimerSec = 0;
          bonus = TABLE.scoring.medalRewards[2];
          rewardLabel = 'EXTRA BALL!';
          this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus, rewardLabel });
          this.pendingEvents.push({ type: 'extra_ball_awarded' });
        }
      } else if (bankId === 'bank_multiplier') {
        this.multiplierIndex = Math.min(
          TABLE.scoring.multipliers.length - 1,
          this.multiplierIndex + 1,
        );
        this.scoreMultiplier = TABLE.scoring.multipliers[this.multiplierIndex];
        this.multiplierDecayTimerSec = buffDecaySec;
        rewardLabel = `${this.scoreMultiplier}X MULTIPLIER`;
        this.accumulatePools(bonus);
        this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus, rewardLabel });
        this.pendingEvents.push({
          type: 'multiplier_changed',
          multiplier: this.scoreMultiplier,
        });
      } else {
        this.accumulatePools(bonus);
        this.emitEvent({ type: 'drop_bank_cleared', bankId, bonus });
      }

      const rt = this.dropBankRuntime.get(bankId);
      if (rt) {
        rt.resetTimerSec = bank.resetDelaySec;
      }
    }
  }

  private handleStandupTargetCollision(targetId: string): void {
    if (this.tilted || this.hitCooldowns.has(targetId)) return;
    const def = TABLE.standupTargets.find((t) => t.id === targetId);
    if (!def) return;

    this.hitCooldowns.set(targetId, 0.11);
    this.skillShotAvailable = false;

    this.flashIntensity[targetId] = 1.0;
    this.accumulatePools(def.points);

    // Feed standup hit to active mission (e.g. Bug Hunt, Maelstrom Stage 2)
    this.emitEvent({
      type: 'standup_target_hit',
      id: targetId,
      bank: def.bank,
      points: def.points,
      x: def.x,
      y: def.y,
    });

    if (def.bank === 'wormhole') {
      this.standupLit[targetId] = true;
      if (!this.wormholeOpen) {
        this.wormholeOpen = true;
        // Start cycling at next color (Red -> Green -> Yellow)
        this.wormholeDestIndex = (this.wormholeDestIndex + 1) % TABLE.wormholes.length;
      } else {
        this.wormholeDestIndex = (this.wormholeDestIndex + 1) % TABLE.wormholes.length;
      }
      this.pendingEvents.push({
        type: 'wormhole_cycled',
        destIndex: this.wormholeDestIndex,
      });
      return;
    }

    if (def.bank === 'mission_spot') {
      const idx = (targetId === 'mission_spot_1' ? 0 : targetId === 'mission_spot_2' ? 1 : 2) as
        | 0
        | 1
        | 2;
      if (!this.missions.isMissionActive()) {
        const slot = this.missions.onMissionTargetHit(idx);
        this.syncMissionTargetLights();
        if (slot) {
          const m = getMissionForRankAndSlot(this.missions.getSnapshot().rank, slot);
          this.pendingEvents.push({
            type: 'mission_selected',
            slot,
            missionId: m.id,
            missionName: m.name,
          });
        }
      }
      return;
    }

    this.standupLit[targetId] = true;

    const bankTargets = TABLE.standupTargets.filter((t) => t.bank === def.bank);
    const allLit = bankTargets.every((t) => this.standupLit[t.id]);
    if (allLit && !this.standupBankResetTimers.has(def.bank)) {
      for (const t of bankTargets) {
        this.flashIntensity[t.id] = 1.0;
      }
      this.standupBankResetTimers.set(def.bank, 0.65);

      const bonus = TABLE.scoring.standupSetBonus;
      let rewardLabel: string | undefined;

      if (def.bank === 'hazard_left') {
        this.kickbackLeftArmed = true;
        rewardLabel = 'LEFT KICKBACK';
        this.pendingEvents.push({ type: 'kickback_armed', side: 'left' });
      } else if (def.bank === 'hazard_right') {
        this.kickbackRightArmed = true;
        rewardLabel = 'RIGHT KICKBACK';
        this.pendingEvents.push({ type: 'kickback_armed', side: 'right' });
      } else if (def.bank === 'fuel_spot') {
        this.fuelLevel = 6;
        this.fuelDecayTimerSec = this.difficulty.fuelSegmentSec;
        this.syncFuelLights();
        rewardLabel = 'FUEL FULL';
        this.pendingEvents.push({ type: 'fuel_refilled', bonus: 0 });
      }

      this.accumulatePools(bonus);
      this.emitEvent({
        type: 'standup_set_cleared',
        bank: def.bank,
        bonus,
        rewardLabel,
      });
    }
  }

  private clampBallVelocity(): void {
    if (!this.ballBody) return;
    const vel = this.ballBody.linvel();
    const speed = Math.hypot(vel.x, vel.y);
    const maxSpeed = this.preset.velocityCap.maxBallSpeed * this.difficulty.velocityCapScale;
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      this.ballBody.setLinvel({ x: vel.x * scale, y: vel.y * scale }, true);
    }
  }

  private updateShooterLaneAndSkillShot(): void {
    if (!this.ballBody || !this.ballCollider || !this.inShooterLane) return;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();

    // 6 Yellow Deployment Arch Lights along the right plunger chute (no free launch ball save!)
    if (this.skillShotArmed && pos.x > TABLE.shooterDividerX - 0.01) {
      const { gateYs } = TABLE.skillShot;
      for (let i = 0; i < gateYs.length; i++) {
        if (pos.y <= gateYs[i] && i + 1 > this.skillShotTier) {
          this.skillShotTier = i + 1;
          this.pendingEvents.push({ type: 'skill_shot_gate', tier: this.skillShotTier });
        }
      }

      // Hidden Skill Shot Return Path:
      // If soft-plunged past Light 1 without clearing the top one-way gate, route backward into
      // the side Skill Shot return channel directly to the left flipper with bell-curve points!
      if (
        this.skillShotTier >= 1 &&
        vel.y > 0.05 &&
        pos.y >= TABLE.skillShot.escapeCatchY
      ) {
        const tier = Math.min(this.skillShotTier, TABLE.skillShot.pointsByTier.length);
        const points = TABLE.skillShot.pointsByTier[tier - 1] ?? 15000;
        this.skillShotArmed = false;
        this.skillShotAvailable = false;
        this.deployArchMaxTier = tier;
        this.deployArchFlashTimerSec = 1.4;
        if (!this.tilted) {
          this.accumulatePools(points);
          this.pendingEvents.push({ type: 'skill_shot_awarded', tier, points });
        }
        this.inShooterLane = false;
        this.plungerSettled = false;
        this.beginCapture({
          kind: 'skill_shot_return',
          id: 'skill_shot_return',
          remainingSec: TABLE.skillShot.escapeHoldSec,
          holdX: TABLE.plunger.x,
          holdY: TABLE.skillShot.escapeCatchY,
          holdHeight: 0,
          ejectX: TABLE.skillShot.escapeEjectX,
          ejectY: TABLE.skillShot.escapeEjectY,
          ejectVx: 0,
          ejectVy: TABLE.skillShot.escapeEjectSpeed,
          ejectLayer: 'playfield',
          ejectHeight: 0,
          ejectInShooterLane: false,
        });
        return;
      }
    }

    const exitedLeftOfMouth = pos.x < 0.136;
    const exitedBelowRoof =
      pos.x < TABLE.shooterDividerX - TABLE.ballRadius - 0.002 && pos.y > -0.35;
    if (exitedLeftOfMouth || exitedBelowRoof) {
      this.inShooterLane = false;
      this.plungerSettled = false;
      if (this.skillShotTier > 0) {
        this.deployArchMaxTier = this.skillShotTier;
        this.deployArchFlashTimerSec = 0.65;
      }
      this.skillShotArmed = false;
      if (this.ballLayer === 'playfield') {
        this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
      }
      this.pendingEvents.push({
        type: 'one_way_gate_clicked',
        x: TABLE.shooterGate[0].x,
        y: TABLE.shooterGate[0].y,
      });
    }
  }

  private sampleRampHeightAt(x: number, y: number): RampSplineProjection {
    return projectPointOntoRampSpline(x, y, this.rampCenterline);
  }

  private updateRampLayerAndHeight(dt: number): void {
    if (!this.ballBody || !this.ballCollider) return;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();
    const ramp = TABLE.leftRamp;

    if (this.ballLayer === 'playfield') {
      if (this.ballHeight > 0 || this.ballVz !== 0) {
        this.ballVz -= this.preset.gravity.verticalDropZ * dt;
        this.ballHeight += this.ballVz * dt;
        if (this.ballHeight <= 0) {
          this.ballHeight = 0;
          this.ballVz = 0;
        }
      }

      if (this.rampReentryCooldown <= 0 && !this.inShooterLane) {
        const distEntry = Math.hypot(pos.x - ramp.entrySensor.x, pos.y - ramp.entrySensor.y);
        if (distEntry <= ramp.entrySensor.radius) {
          const alongSpeed = vel.x * this.rampEntryTangent.x + vel.y * this.rampEntryTangent.y;
          const sample = this.sampleRampHeightAt(pos.x, pos.y);
          const maxLateral = ramp.trackHalfWidth - TABLE.ballRadius * 0.5;

          if (alongSpeed >= ramp.entryMinUpwardSpeed && sample.dist <= maxLateral) {
            this.ballLayer = 'ramp';
            this.ballCollider.setCollisionGroups(GROUPS_BALL_RAMP);
            this.ballHeight = sample.height;
            this.ballVz = 0;
            this.skillShotAvailable = false;
            this.flashIntensity['left_ramp'] = 1.0;
            this.pendingEvents.push({ type: 'ramp_entered' });
          }
        }
      }
      return;
    }

    if (this.ballLayer === 'launch_deck') {
      this.ballHeight = TABLE.launchDeck.height;
      this.ballVz = 0;
      return;
    }

    // Layer === 'ramp'
    const sample = this.sampleRampHeightAt(pos.x, pos.y);
    this.ballHeight = sample.height;

    if (sample.dist > ramp.trackHalfWidth + TABLE.ballRadius * 0.9) {
      this.ballLayer = 'playfield';
      this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
      this.rampReentryCooldown = 0.35;
      this.ballVz = 0;
      return;
    }

    // Real physical uphill incline gravity along the purple Launch Ramp climb (dh/ds > 0)
    if (sample.slope > 0.01 && sample.progress < 0.56) {
      const inclineDecel = 3.2 * sample.slope * dt;
      this.ballBody.setLinvel(
        {
          x: vel.x - sample.tx * inclineDecel,
          y: vel.y - sample.ty * inclineDecel,
        },
        true,
      );
    }

    // Gentle crest assist once the ball clears the apex of the purple hairpin arch
    if (sample.progress >= 0.56 && sample.progress <= 0.86) {
      const along = vel.x * sample.tx + vel.y * sample.ty;
      if (along > -0.05) {
        this.ballBody.setLinvel(
          {
            x: vel.x + sample.tx * 0.65 * dt,
            y: vel.y + sample.ty * 0.65 * dt,
          },
          true,
        );
      }
    }

    const distExit = Math.hypot(pos.x - ramp.exitSensor.x, pos.y - ramp.exitSensor.y);
    if (sample.progress >= 0.88 || distExit <= ramp.exitSensor.radius) {
      // Transition seamlessly onto elevated Launch Deck!
      this.ballLayer = 'launch_deck';
      this.launchDeckBounceCount = 0;
      this.ballCollider.setCollisionGroups(GROUPS_BALL_LAUNCH_DECK);
      this.ballHeight = TABLE.launchDeck.height;
      this.ballVz = 0;
      this.rampReentryCooldown = 0.55;
      this.flashIntensity['left_ramp'] = 1.0;
      this.flashIntensity['launch_deck'] = 1.0;

      const entryBounds = TABLE.launchDeckEntryBounds;
      this.ballBody.setTranslation(
        {
          x: Math.max(entryBounds.minX, Math.min(entryBounds.maxX, pos.x)),
          y: Math.max(entryBounds.minY, pos.y),
        },
        true,
      );
      this.ballBody.setLinvel(
        {
          x: Math.max(-0.35, Math.min(0.35, vel.x * 0.72)),
          y: Math.max(0.48, vel.y),
        },
        true,
      );

      if (!this.tilted) {
        const isReflexShot = this.reflexTimerSec > 0;
        if (isReflexShot) {
          this.reflexTimerSec = 0;
        }
        const points = isReflexShot
          ? TABLE.scoring.reflexShotPoints
          : TABLE.scoring.rampCompletionPoints;
        this.accumulatePools(points);

        // If a mission is queued (not yet active), shooting the Launch Ramp starts it
        // without also counting the start shot toward the new mission's step count!
        const startedEffects = this.missions.tryStartQueuedMission(this.flagsUpgraded);
        if (startedEffects.started) {
          this.emitEvent(
            {
              type: 'ramp_completed',
              points,
              isReflexShot,
            },
            false,
          );
          this.applyMissionEffects(startedEffects);
        } else {
          this.emitEvent({
            type: 'ramp_completed',
            points,
            isReflexShot,
          });
        }
      }
      return;
    }

    // Weak shot rolls cleanly back down ramp entrance to main playfield
    if (pos.y > ramp.fallbackExitY && vel.y > 0.02) {
      this.ballLayer = 'playfield';
      this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
      this.ballHeight = 0;
      this.ballVz = 0;
      this.rampReentryCooldown = 0.3;
    }
  }

  private updateFeaturesAndSensors(dt: number): void {
    if (!this.ballBody || this.inShooterLane) return;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();

    // Elevated Launch Deck Drop Hole -> drops ball down to Left Bonus Lane on playfield
    if (this.ballLayer === 'launch_deck') {
      const hole = TABLE.launchDeck.dropHole;
      const d = Math.hypot(pos.x - hole.x, pos.y - hole.y);
      const inFunnelPocket = pos.y >= hole.y - 0.004 && Math.abs(pos.x - hole.x) <= 0.022;
      if (d <= hole.radius || inFunnelPocket) {
        this.flashIntensity['launch_deck'] = 1.0;
        this.beginCapture({
          kind: 'launch_drop_hole',
          id: 'launch_drop_hole',
          remainingSec: hole.holdSec,
          holdX: hole.x,
          holdY: hole.y,
          holdHeight: TABLE.launchDeck.height,
          ejectX: hole.dropTargetX,
          ejectY: hole.dropTargetY,
          ejectVx: 0,
          ejectVy: 0.42,
          ejectLayer: 'playfield',
          ejectHeight: TABLE.launchDeck.height * 0.55,
          ejectInShooterLane: false,
          armReflexOnEject: true,
        });
      }
      return;
    }

    if (this.ballLayer !== 'playfield') return;

    // 1. Center Gravity Well (active after Hyperspace L5 — replaces downward slope gravity with
    //    full-playfield radial attraction toward the center well until captured!)
    if (!this.tilted && this.gravityWellActive && !this.hitCooldowns.has('gravity_well')) {
      const gw = TABLE.kickouts.gravityWell;
      const dx = gw.x - pos.x;
      const dy = gw.y - pos.y;
      const dist = Math.hypot(dx, dy);

      if (dist <= Math.max(gw.captureRadius, 0.019)) {
        this.gravityWellActive = false;
        const points = TABLE.scoring.gravityWellPoints;
        this.accumulatePools(points);
        this.flashIntensity['gravity_well'] = 1.0;
        this.emitEvent({ type: 'gravity_well_captured', points });

        // Kick out in a full random direction and normalize gravity
        const angle = this.rng() * Math.PI * 2;
        this.beginCapture({
          kind: 'gravity_well',
          id: gw.id,
          remainingSec: gw.holdSec,
          holdX: gw.x,
          holdY: gw.y,
          holdHeight: 0,
          ejectX: gw.x,
          ejectY: gw.y,
          ejectVx: Math.cos(angle) * gw.ejectSpeed,
          ejectVy: Math.sin(angle) * gw.ejectSpeed,
          ejectLayer: 'playfield',
          ejectHeight: 0,
          ejectInShooterLane: false,
          ejectCooldownKeys: [{ key: 'gravity_well', sec: 0.65 }],
        });
        return;
      }

      if (dist > 1e-5) {
        // Cancel current effective downward slope gravity and apply radial pull toward center well
        const effectiveGravityY = this.preset.gravity.playfieldY * this.difficulty.gravityScale;
        const nearBoost = dist < 0.14 ? 1.0 - dist / 0.14 : 0;
        const pullScale = gw.pullAccel * (0.62 + 0.68 * nearBoost);
        const drag = dist < 0.13 ? 1.35 : 0.42;
        const ax = (dx / dist) * pullScale - vel.x * drag;
        const ay = (dy / dist) * pullScale - effectiveGravityY - vel.y * drag;
        this.ballBody.setLinvel({ x: vel.x + ax * dt, y: vel.y + ay * dt }, true);
      }
    }

    // 2. Hyperspace Kickout (5 escalating levels)
    if (!this.hitCooldowns.has('hyperspace_kickout')) {
      const hs = TABLE.kickouts.hyperspace;
      const chute = TABLE.hyperspaceChute;
      const dCenter = Math.hypot(pos.x - hs.x, pos.y - hs.y);
      // Also capture balls traveling cleanly up the upper Hyperspace chute pocket
      const dChutePocket = Math.hypot(pos.x - chute.pocketX, pos.y - chute.pocketY);
      const inChuteCapture = dChutePocket <= chute.pocketRadius && vel.y < 0.05;

      if (dCenter <= hs.captureRadius || inChuteCapture) {
        this.triggerHyperspaceKickout();
        return;
      }
    }

    // 3. Black Hole Kickout (still ejects cleanly if tilted so ball never traps, but awards 0 points)
    if (!this.hitCooldowns.has('black_hole_kickout')) {
      const bh = TABLE.kickouts.blackHole;
      const d = Math.hypot(pos.x - bh.x, pos.y - bh.y);
      if (d <= bh.captureRadius) {
        if (!this.tilted) {
          const points = TABLE.scoring.blackHolePoints;
          this.accumulatePools(points);
          this.flashIntensity['black_hole_kickout'] = 1.0;
          this.emitEvent({ type: 'black_hole_captured', points });
        }

        const jitter = sampleBoundedDeflectionRad(this.rng, 0.5, 2.0);
        const cosJ = Math.cos(jitter);
        const sinJ = Math.sin(jitter);
        const ex = bh.ejectDir.x * cosJ - bh.ejectDir.y * sinJ;
        const ey = bh.ejectDir.x * sinJ + bh.ejectDir.y * cosJ;

        this.beginCapture({
          kind: 'black_hole',
          id: bh.id,
          remainingSec: bh.holdSec,
          holdX: bh.x,
          holdY: bh.y,
          holdHeight: 0,
          ejectX: bh.x + bh.ejectDir.x * 0.008,
          ejectY: bh.y + bh.ejectDir.y * 0.008,
          ejectVx: ex * bh.ejectSpeed,
          ejectVy: ey * bh.ejectSpeed,
          ejectLayer: 'playfield',
          ejectHeight: 0,
          ejectInShooterLane: false,
          ejectCooldownKeys: [{ key: 'black_hole_kickout', sec: 0.65 }],
        });
        return;
      }
    }

    // 4. 3 Teleporting Wormholes
    const wh2Alcove = TABLE.wormhole2Alcove;
    for (let i = 0; i < TABLE.wormholes.length; i++) {
      const wh = TABLE.wormholes[i];
      if (this.hitCooldowns.has(wh.id)) continue;
      const d = Math.hypot(pos.x - wh.x, pos.y - wh.y);
      // Also capture balls settling into the blind wormhole_2 alcove pocket between left_alcove_divider & wormhole2_right_back
      const inWh2Pocket =
        wh.id === 'wormhole_2' &&
        Math.hypot(pos.x - wh2Alcove.pocketX, pos.y - wh2Alcove.pocketY) <= wh2Alcove.pocketRadius;
      if (d <= wh.radius || inWh2Pocket) {
        this.triggerWormholeCapture(i);
        return;
      }
    }

    // 4b. Left Kicker Fuel Chute guide: channels ball cleanly past left_outlane_deflector straight up the Fuel Chute
    if (
      this.kickbackLeftFuelGuideSec > 0 &&
      pos.x < -0.22 &&
      pos.y <= 0.22 &&
      pos.y >= 0.16 &&
      vel.y < -0.6
    ) {
      this.kickbackLeftFuelGuideSec = 0;
      this.ballBody.setTranslation({ x: -0.214, y: 0.172 }, true);
      this.ballBody.setLinvel({ x: -0.16, y: -2.55 }, true);
    }

    // 4c. Secondary Right Out Kicker at top of right out-lane -> kicks across into Deployment Chute & out the top!
    if (!this.tilted && this.rightSecondaryArmedSec > 0 && !this.hitCooldowns.has('right_secondary_kicker')) {
      const sec = TABLE.rightSecondaryKicker;
      const dSec = Math.hypot(pos.x - sec.x, pos.y - sec.y);
      const inRightTop =
        Math.abs(pos.x - sec.x) <= 0.025 &&
        pos.y <= sec.y + 0.026 &&
        pos.y >= sec.y - 0.026 &&
        vel.y < -0.25;
      if (dSec <= sec.radius || inRightTop) {
        this.rightSecondaryArmedSec = 0;
        this.beginCapture({
          kind: 'secondary_kickback',
          id: 'right_secondary_kicker',
          remainingSec: sec.holdSec,
          holdX: sec.x,
          holdY: sec.y,
          holdHeight: 0,
          ejectX: sec.ejectX,
          ejectY: sec.ejectY,
          ejectVx: 0,
          ejectVy: -sec.ejectSpeed * Math.sqrt(this.difficulty.gravityScale),
          ejectLayer: 'playfield',
          ejectHeight: 0,
          ejectInShooterLane: true,
          ejectCooldownKeys: [{ key: 'right_secondary_kicker', sec: 0.75 }],
        });
        return;
      }
    }

    // 5. 2 Outlane Kickbacks (left & right — disabled while tilted)
    if (!this.tilted) {
      for (const kb of TABLE.kickbacks) {
        const armed = kb.side === 'left' ? this.kickbackLeftArmed : this.kickbackRightArmed;
        if (!armed || this.hitCooldowns.has(kb.id)) continue;

        const d = Math.hypot(pos.x - kb.x, pos.y - kb.y);
        const inOutlaneCatch =
          Math.abs(pos.x - kb.x) <= 0.022 &&
          pos.y >= kb.y - 0.014 &&
          pos.y <= kb.y + 0.028 &&
          vel.y >= -0.05;

        if (d <= kb.radius || inOutlaneCatch) {
          if (kb.side === 'left') this.kickbackLeftArmed = false;
          else this.kickbackRightArmed = false;
          this.flashIntensity[kb.id] = 1.0;

          this.beginCapture({
            kind: 'kickback',
            id: kb.id,
            side: kb.side,
            remainingSec: kb.holdSec,
            holdX: kb.x,
            holdY: kb.y,
            holdHeight: 0,
            ejectX: kb.x,
            ejectY: kb.y - 0.01,
            ejectVx: (this.rng() - 0.5) * 0.04,
            ejectVy: -kb.kickSpeed,
            ejectLayer: 'playfield',
            ejectHeight: 0,
            ejectInShooterLane: false,
            ejectCooldownKeys: [{ key: kb.id, sec: 0.55 }],
          });
          return;
        }
      }
    }
  }

  private triggerHyperspaceKickout(): void {
    const hs = TABLE.kickouts.hyperspace;

    if (!this.tilted) {
      const isReflexShot = this.hyperspaceReflexTimerSec > 0;
      if (isReflexShot) {
        this.hyperspaceReflexTimerSec = 0;
      }

      const nextLevel = this.hyperspaceLevel + 1;
      const buffDecaySec = this.difficulty.buffDecaySec;
      let scalableRewardPoints = 0;
      let flatBonusPoints = 0;
      let rewardLabel = 'HYPERSPACE L1';

      if (nextLevel === 1) {
        scalableRewardPoints = TABLE.scoring.hyperspaceLevels[0]; // 10,000
        rewardLabel = 'HYPERSPACE L1';
        this.hyperspaceLevel = 1;
        this.hyperspaceDecaySec = buffDecaySec;
      } else if (nextLevel === 2) {
        // 2nd shot: 20,000 pts + accumulated Jackpot (flat 1x), resets Jackpot to 20,000 base
        scalableRewardPoints = TABLE.scoring.hyperspaceLevels[1]; // 20,000
        flatBonusPoints = this.jackpotPool;
        rewardLabel = 'JACKPOT!';
        this.jackpotPool = TABLE.scoring.initialJackpotPool;
        this.hyperspaceLevel = 2;
        this.hyperspaceDecaySec = buffDecaySec;
      } else if (nextLevel === 3) {
        // 3rd shot: 20,000 pts + short hit-limited Center Post (or +50K flat bonus in Overdrive!)
        scalableRewardPoints = TABLE.scoring.hyperspaceLevels[2]; // 20,000
        if (this.difficulty.centerPostDurationSec > 0 && this.difficulty.centerPostMaxHits > 0) {
          rewardLabel = 'CENTER POST UP';
          this.setCenterPost(
            true,
            this.difficulty.centerPostDurationSec,
            this.difficulty.centerPostMaxHits,
          );
        } else {
          flatBonusPoints = SPACE_CADET_CENTER_POST_DISABLED_BONUS;
          rewardLabel = 'POST LOCKED +50K';
        }
        this.hyperspaceLevel = 3;
        this.hyperspaceDecaySec = buffDecaySec;
      } else if (nextLevel === 4) {
        // 4th shot: 50,000 pts + lights both Out-Lane Extra Ball yellow circular lamps
        scalableRewardPoints = TABLE.scoring.hyperspaceLevels[3]; // 50,000
        rewardLabel = 'EXTRA BALL LIT';
        this.extraBallLit = true;
        this.hyperspaceLevel = 4;
        this.hyperspaceDecaySec = buffDecaySec;
      } else {
        // 5th shot: 150,000 pts + activates Gravity Well + resets all 4 Hyperspace lamps
        scalableRewardPoints = TABLE.scoring.hyperspaceLevels[4]; // 150,000
        rewardLabel = 'GRAVITY WELL!';
        this.hyperspaceLevel = 0;
        this.hyperspaceDecaySec = 0;
        this.gravityWellActive = true;
      }

      const reflexPoints = isReflexShot ? TABLE.scoring.hyperspaceReflexPoints : 0;
      const scalableTotal = scalableRewardPoints + reflexPoints;
      const points = flatBonusPoints + scalableTotal;
      // Only accumulate scalable base points into pools; on Level 2 Jackpot collect, keep jackpotPool at its clean 20k reset base
      if (nextLevel === 2) {
        if (this.bonusActive && scalableTotal > 0) {
          this.bonusPool = Math.min(SPACE_CADET_MAX_BONUS_POOL, this.bonusPool + scalableTotal);
        }
      } else {
        this.accumulatePools(scalableTotal);
      }
      this.flashIntensity['hyperspace_kickout'] = 1.0;

      this.emitEvent({
        type: 'hyperspace_hit',
        level: Math.min(5, nextLevel),
        points,
        ...(flatBonusPoints > 0 ? { flatPoints: flatBonusPoints } : {}),
        isReflexShot,
        rewardLabel,
      });
    }

    // Eject cleanly down the Hyperspace chute center so ball feeds flipper instead of SDTM
    const chute = TABLE.hyperspaceChute;
    const jitter = sampleBoundedDeflectionRad(this.rng, 0.5, 2.5);
    const cosJ = Math.cos(jitter);
    const sinJ = Math.sin(jitter);
    const ex = hs.ejectDir.x * cosJ - hs.ejectDir.y * sinJ;
    const ey = hs.ejectDir.x * sinJ + hs.ejectDir.y * cosJ;
    const chuteEjectSpeed = hs.ejectSpeed * 0.72;

    this.beginCapture({
      kind: 'hyperspace',
      id: hs.id,
      remainingSec: hs.holdSec,
      holdX: chute.holdX,
      holdY: chute.holdY,
      holdHeight: 0,
      ejectX: chute.ejectX,
      ejectY: chute.ejectY,
      ejectVx: ex * chuteEjectSpeed,
      ejectVy: ey * chuteEjectSpeed,
      ejectLayer: 'playfield',
      ejectHeight: 0,
      ejectInShooterLane: false,
      ejectCooldownKeys: [{ key: 'hyperspace_kickout', sec: 0.75 }],
      armHyperspaceReflexOnEject: !this.tilted,
    });
  }

  private triggerWormholeCapture(fromIdx: number): void {
    const fromWh = TABLE.wormholes[fromIdx];
    let destWh = fromWh;
    let teleported = false;
    let replayAwarded = false;
    let points = TABLE.scoring.wormholeUnlitPoints;

    if (!this.tilted) {
      if (this.wormholeOpen) {
        if (fromIdx === this.wormholeDestIndex) {
          // Matched color -> brief timed Left Replay Save (once per ball at Level 0..2),
          // or +25,000 pt skill bonus at Level 3+ where Replay Save is disabled!
          if (
            this.difficulty.wormholeReplayDurationSec > 0 &&
            !this.replayLit &&
            !this.wormholeReplayUsedThisBall
          ) {
            points = TABLE.scoring.wormholeSamePoints;
            replayAwarded = true;
            this.replayLit = true;
            this.replayTimerSec = this.difficulty.wormholeReplayDurationSec;
            this.wormholeReplayUsedThisBall = true;
          } else if (this.difficulty.wormholeReplayDurationSec <= 0) {
            points = TABLE.scoring.wormholeSamePoints + SPACE_CADET_WORMHOLE_REPLAY_DISABLED_BONUS;
          } else {
            points = TABLE.scoring.wormholeSamePoints;
          }
        } else {
          // Mismatched color -> teleports out of matching-color Wormhole (7,500 pts)
          points = TABLE.scoring.wormholeTeleportPoints;
          teleported = true;
          destWh = TABLE.wormholes[this.wormholeDestIndex];
        }
        // Authentic Windows rule: teleporting/entering an open Wormhole CLOSES the Wormholes
        this.wormholeOpen = false;
        this.standupLit['standup_wormhole'] = false;
      }

      this.accumulatePools(points);
      this.flashIntensity[fromWh.id] = 1.0;
      this.flashIntensity[destWh.id] = 1.0;

      this.emitEvent({
        type: 'wormhole_entered',
        fromId: fromWh.id,
        toId: destWh.id,
        teleported,
        replayAwarded,
        points,
      });
    }

    // Ensure wormhole_2 ejects cleanly through the open channel between bumper_attack_4 & left_alcove_divider into the left orbit
    const wh2Alcove = TABLE.wormhole2Alcove;
    const isWh2 = destWh.id === 'wormhole_2';
    const ejectX = isWh2 ? wh2Alcove.ejectX : destWh.x;
    const ejectY = isWh2 ? wh2Alcove.ejectY : destWh.y;
    const baseDirX = isWh2 ? wh2Alcove.ejectDir.x : destWh.ejectDir.x;
    const baseDirY = isWh2 ? wh2Alcove.ejectDir.y : destWh.ejectDir.y;

    const jitter = sampleBoundedDeflectionRad(this.rng, 0.5, 3.0);
    const cosJ = Math.cos(jitter);
    const sinJ = Math.sin(jitter);
    const ex = baseDirX * cosJ - baseDirY * sinJ;
    const ey = baseDirX * sinJ + baseDirY * cosJ;

    const cooldowns: Array<{ key: string; sec: number }> = [
      { key: destWh.id, sec: 0.65 },
    ];
    if (fromWh.id !== destWh.id) {
      cooldowns.push({ key: fromWh.id, sec: 0.65 });
    }

    this.beginCapture({
      kind: 'wormhole',
      id: destWh.id,
      remainingSec: destWh.holdSec,
      holdX: destWh.x,
      holdY: destWh.y,
      holdHeight: 0,
      ejectX,
      ejectY,
      ejectVx: ex * destWh.ejectSpeed,
      ejectVy: ey * destWh.ejectSpeed,
      ejectLayer: 'playfield',
      ejectHeight: 0,
      ejectInShooterLane: false,
      ejectCooldownKeys: cooldowns,
    });
  }

  private updateSpinners(dt: number): void {
    if (!this.ballBody) return;
    const pos = this.ballBody.translation();
    const vel = this.ballBody.linvel();
    const ballSpeed = Math.hypot(vel.x, vel.y);

    for (const def of TABLE.spinners) {
      const sp = this.spinners[def.id];

      if (!this.inShooterLane && this.ballLayer === 'playfield') {
        const cosA = Math.cos(def.angle);
        const sinA = Math.sin(def.angle);
        const nx = -sinA;
        const ny = cosA;

        const prevRelX = this.prevBallX - def.x;
        const prevRelY = this.prevBallY - def.y;
        const currRelX = pos.x - def.x;
        const currRelY = pos.y - def.y;

        const prevSide = prevRelX * nx + prevRelY * ny;
        const currSide = currRelX * nx + currRelY * ny;
        const alongAxle = currRelX * cosA + currRelY * sinA;

        const crossed = (prevSide <= 0 && currSide > 0) || (prevSide >= 0 && currSide < 0);

        if (crossed && Math.abs(alongAxle) <= def.width * 0.55 && !this.hitCooldowns.has(def.id)) {
          this.hitCooldowns.set(def.id, 0.08);
          this.skillShotAvailable = false;
          const dir = currSide > prevSide ? 1 : -1;
          const impulseSpin = Math.max(24.0, ballSpeed * def.spinGain * 2.5);
          sp.angularVelocity = Math.max(
            -165,
            Math.min(165, sp.angularVelocity + dir * impulseSpin),
          );
          sp.lastBallSpeed = ballSpeed;
          // Pre-load 1 step (π/4) so integrateSpinner fires Frame 0 immediately on impact
          sp.accumulatedHalfRev = Math.PI * 0.25;
        }
      }

      const basePts = this.flagsUpgraded ? def.upgradedPointsPerHalfRev : def.basePointsPerHalfRev;
      this.integrateSpinner(sp, def.x, def.y, 3.2, basePts, def.velocityBonusFactor, dt);
    }
  }

  private updateSpinnerDecayOnly(dt: number): void {
    for (const def of TABLE.spinners) {
      const sp = this.spinners[def.id];
      const basePts = this.flagsUpgraded ? def.upgradedPointsPerHalfRev : def.basePointsPerHalfRev;
      this.integrateSpinner(sp, def.x, def.y, 3.2, basePts, def.velocityBonusFactor, dt);
    }
  }

  private integrateSpinner(
    sp: SpinnerState,
    x: number,
    y: number,
    damping: number,
    basePoints: number,
    velBonusFactor: number,
    dt: number,
  ): void {
    const STEP_RAD = Math.PI * 0.25;

    if (Math.abs(sp.angularVelocity) < 0.01) {
      const nearestRest = Math.round(sp.angle / Math.PI) * Math.PI;
      sp.angle += (nearestRest - sp.angle) * Math.min(1, 8 * dt);
      sp.angularVelocity = 0;
      return;
    }

    const dAngle = Math.abs(sp.angularVelocity) * dt;
    sp.angle += sp.angularVelocity * dt;
    sp.angularVelocity *= Math.exp(-damping * dt);
    if (Math.abs(sp.angularVelocity) < 0.35) {
      sp.angularVelocity = 0;
    }

    sp.accumulatedHalfRev += dAngle;
    while (sp.accumulatedHalfRev >= STEP_RAD) {
      sp.accumulatedHalfRev -= STEP_RAD;
      if (this.tilted) continue;
      const rawPoints = basePoints * 0.25 + sp.lastBallSpeed * (velBonusFactor * 0.25);
      const points = Math.max(5, Math.round(rawPoints / 5) * 5);
      this.accumulatePools(points);

      // Every 4 quarter-steps (π rad = 1 half-spin) counts as a flag half-rev (starting on step 1)
      const prev = this.spinnerHalfRevParity.get(sp.id) ?? 0;
      const nextParity = (prev + 1) % 8;
      this.spinnerHalfRevParity.set(sp.id, nextParity);
      const isHalfRev = nextParity === 1 || nextParity === 5;

      this.emitEvent({
        type: 'spinner_tick',
        id: sp.id,
        points,
        angularVelocity: sp.angularVelocity,
        isHalfRev,
        x,
        y,
      });

      // Every full 2π revolution (8 steps of π/4) cycles wormhole destination while wormholes are open
      if (nextParity === 0 && this.wormholeOpen) {
        this.wormholeDestIndex = (this.wormholeDestIndex + 1) % TABLE.wormholes.length;
        this.pendingEvents.push({
          type: 'wormhole_cycled',
          destIndex: this.wormholeDestIndex,
        });
      }
    }
  }

  private updateRollovers(): void {
    if (this.tilted || !this.ballBody || this.inShooterLane) return;
    if (this.ballLayer !== 'playfield' && this.ballLayer !== 'launch_deck') return;
    const pos = this.ballBody.translation();

    for (const lane of TABLE.rolloverLanes) {
      if (lane.layer !== this.ballLayer) {
        this.rolloverInside.delete(lane.id);
        continue;
      }

      const dist = Math.hypot(pos.x - lane.x, pos.y - lane.y);
      const isInside = this.rolloverInside.has(lane.id);

      if (!isInside && dist <= lane.radius) {
        this.rolloverInside.add(lane.id);
        this.flashIntensity[lane.id] = 1.0;

        let points = lane.points;

        if (lane.group === 'top') {
          this.rolloverLit[lane.id] = true;
          this.skillShotAvailable = false;
          this.accumulatePools(points);
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });

          if (this.topLanesResetTimerSec === null) {
            const allTopLit = TOP_LANE_IDS.every((id) => this.rolloverLit[id]);
            if (allTopLit) {
              for (const id of TOP_LANE_IDS) this.flashIntensity[id] = 1.0;
              this.topLanesResetTimerSec = 0.65;
              this.attackBumperTier = Math.min(3, this.attackBumperTier + 1);
              this.attackBumperDecaySec = this.difficulty.buffDecaySec;
              this.accumulatePools(TABLE.scoring.topLaneSetBonus);
              this.emitEvent({
                type: 'top_lanes_cleared',
                bonus: TABLE.scoring.topLaneSetBonus,
              });
              this.pendingEvents.push({
                type: 'bumper_upgraded',
                group: 'attack',
                tier: this.attackBumperTier,
              });
            }
          }
        } else if (lane.group === 'launch') {
          this.rolloverLit[lane.id] = true;
          this.accumulatePools(points);
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });

          if (this.launchLanesResetTimerSec === null) {
            const allLaunchLit = LAUNCH_LANE_IDS.every((id) => this.rolloverLit[id]);
            if (allLaunchLit) {
              for (const id of LAUNCH_LANE_IDS) this.flashIntensity[id] = 1.0;
              this.launchLanesResetTimerSec = 0.65;
              this.launchBumperTier = Math.min(3, this.launchBumperTier + 1);
              this.launchBumperDecaySec = this.difficulty.buffDecaySec;
              this.accumulatePools(TABLE.scoring.launchLaneSetBonus);
              this.emitEvent({
                type: 'launch_lanes_cleared',
                bonus: TABLE.scoring.launchLaneSetBonus,
              });
              this.pendingEvents.push({
                type: 'bumper_upgraded',
                group: 'launch',
                tier: this.launchBumperTier,
              });
            }
          }
        } else if (lane.group === 'fuel') {
          this.skillShotAvailable = false;
          const prevFuel = this.fuelLevel;
          if (!this.rolloverLit[lane.id] || this.fuelLevel < 6) {
            this.fuelLevel = Math.min(6, this.fuelLevel + 1);
            this.fuelDecayTimerSec = this.difficulty.fuelSegmentSec;
            this.syncFuelLights();
          }
          this.accumulatePools(points);
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });

          if (prevFuel < 6 && this.fuelLevel >= 6) {
            const refillBonus = 2500;
            this.accumulatePools(refillBonus);
            this.pendingEvents.push({ type: 'fuel_refilled', bonus: refillBonus });
          }
        } else if (lane.group === 'warp') {
          this.skillShotAvailable = false;
          this.spaceWarpLit = true;
          this.spaceWarpTimerSec = this.difficulty.buffDecaySec;
          this.rolloverLit[lane.id] = true;
          this.rolloverLit['left_inlane'] = true;
          this.rolloverLit['right_inlane'] = true;
          this.accumulatePools(points);
          // Points scored once via space_warp_lit (rollover_hit carries 0 to prevent double-scoring)
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points: 0,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });
          this.emitEvent({ type: 'space_warp_lit', points });
        } else if (lane.group === 'inlane') {
          this.skillShotAvailable = false;
          points = this.spaceWarpLit ? TABLE.scoring.spaceWarpInlanePoints : lane.points;
          this.accumulatePools(points);
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });
        } else if (lane.group === 'bonus') {
          // Authentic Windows Space Cadet Bonus Lane:
          // Pays current Bonus pool WITHOUT resetting it + refuels all 6 Fuel lights
          // + arms difficulty-scaled Launch Reflex Shot!
          this.skillShotAvailable = false;
          const collected = this.bonusPool;
          this.fuelLevel = 6;
          this.fuelDecayTimerSec = this.difficulty.fuelSegmentSec;
          this.syncFuelLights();
          this.reflexTimerSec = this.difficulty.reflexWindowSec;
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points: 0,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });
          if (collected > 0) {
            this.pendingEvents.push({ type: 'bonus_collected', bonus: collected });
          }
          this.pendingEvents.push({ type: 'fuel_refilled', bonus: 0 });
        } else if (lane.group === 'outlane') {
          this.skillShotAvailable = false;
          this.accumulatePools(points);
          this.emitEvent({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group,
            points,
            isSkillShot: false,
            x: lane.x,
            y: lane.y,
          });
          if (this.extraBallLit) {
            this.extraBallLit = false;
            this.pendingEvents.push({ type: 'extra_ball_awarded' });
          }
        }
      } else if (isInside && dist > lane.radius * 1.4) {
        this.rolloverInside.delete(lane.id);
      }
    }
  }

  private updateAntiStuckWatchdog(dt: number): void {
    if (!this.ballBody || !this.ballCollider || this.inShooterLane || this.captureState) {
      this.watchdogState.stagnantSec = 0;
      this.watchdogState.coarseStagnantSec = 0;
      return;
    }

    const pos = this.ballBody.translation();

    // Reset consecutive rescue escalation once the ball has escaped > 12 cm from the last stall point
    if (
      this.watchdogConsecutiveRescues > 0 &&
      Math.hypot(pos.x - this.watchdogLastRescueX, pos.y - this.watchdogLastRescueY) > 0.12
    ) {
      this.watchdogConsecutiveRescues = 0;
    }

    // Exclude deliberate cradling on a held-up flipper (tightened to true flipper pocket)
    const cradled = isBallCradledOnFlipper(
      pos,
      this.ballLayer === 'playfield',
      this.leftFlipperPressed,
      this.rightFlipperPressed,
      TABLE.flippers,
      { pocketOffsetX: 0.032, radius: 0.062, minY: 0.3, maxY: 0.445 },
    );

    const triggered = stepAntiStuckWatchdog(
      this.watchdogState,
      pos,
      dt,
      TABLE.ballRadius,
      true,
      cradled,
      { timeoutSec: 2.0, inclusiveTimeout: true, coarseTimeoutSec: 6.0 },
    );
    if (!triggered) return;

    this.watchdogConsecutiveRescues += 1;
    this.watchdogLastRescueX = pos.x;
    this.watchdogLastRescueY = pos.y;

    const record: WatchdogTriggerRecord = {
      x: Number(pos.x.toFixed(4)),
      y: Number(pos.y.toFixed(4)),
      layer: this.ballLayer,
    };
    this.watchdogTriggers.push(record);
    this.pendingEvents.push({ type: 'watchdog_freed', ...record });

    if (typeof console !== 'undefined') {
      console.warn('[PinballPhysics] Anti-stuck watchdog triggered:', record);
    }

    if (this.ballLayer === 'ramp' || this.ballLayer === 'launch_deck') {
      const wasLaunchDeck = this.ballLayer === 'launch_deck';
      this.ballLayer = 'playfield';
      this.ballCollider.setCollisionGroups(GROUPS_BALL_PLAYFIELD);
      this.ballHeight = 0;
      this.ballVz = 0;
      this.rampReentryCooldown = 0.5;
      if (wasLaunchDeck) {
        this.ballBody.setTranslation(
          { x: TABLE.launchDeck.dropHole.dropTargetX, y: TABLE.launchDeck.dropHole.dropTargetY },
          true,
        );
        this.ballBody.setLinvel({ x: 0, y: 0.45 }, true);
      } else {
        // Relocate to clear open playfield beneath ramp so ball never drops inside a playfield bumper/wall
        this.ballBody.setTranslation({ x: -0.025, y: 0.02 }, true);
        this.ballBody.setLinvel({ x: 0, y: 0.45 }, true);
      }
    } else if (this.watchdogConsecutiveRescues >= 3) {
      // Escalated hard-escape relocation to guaranteed clear center playfield
      this.ballBody.setTranslation({ x: -0.025, y: 0.02 }, true);
      this.ballBody.setLinvel({ x: 0, y: 0.45 }, true);
      this.watchdogConsecutiveRescues = 0;
    } else if (this.watchdogConsecutiveRescues === 2) {
      // Second attempt reverses X/Y direction to break symmetric corner wedges
      const inwardX = Math.sign(TABLE.playfieldCenterX - pos.x) || 1;
      this.ballBody.setLinvel({ x: -inwardX * 0.65, y: 0.55 }, true);
    } else {
      const inwardX = Math.sign(TABLE.playfieldCenterX - pos.x) || 1;
      this.ballBody.setLinvel({ x: inwardX * 0.72, y: -0.85 }, true);
    }

    const newPos = this.ballBody.translation();
    this.watchdogState.anchorX = newPos.x;
    this.watchdogState.anchorY = newPos.y;
    this.watchdogState.stagnantSec = 0;
    this.watchdogState.coarseAnchorX = newPos.x;
    this.watchdogState.coarseAnchorY = newPos.y;
    this.watchdogState.coarseStagnantSec = 0;
  }

  private checkDrain(): void {
    if (!this.ballBody || this.inShooterLane || this.ballLayer !== 'playfield') return;
    const pos = this.ballBody.translation();
    if (pos.y >= TABLE.drainY && pos.x < TABLE.shooterDividerX) {
      // Earned Wormhole Replay Ball ONLY (no free launch ball save grace period!)
      if (!this.tilted && this.replayLit && this.replayTimerSec > 0) {
        this.replayLit = false;
        this.replayTimerSec = 0;
        this.spawnBallInShooterLane(true);
        this.flashIntensity['redeploy'] = 1.0;
        this.pendingEvents.push({ type: 'ball_redeployed', source: 'wormhole_replay' });
        return;
      }

      const crashBonus = this.tilted ? 0 : this.bonusPool;
      if (this.tilted) {
        this.bonusHold = false;
      }
      // Normal drain aborts any active mission & clears queued selection (Rank & Progress Ring persist!)
      this.applyMissionEffects(this.missions.onBallDrained());
      this.removeBall();
      this.resetBallScopedFeatures(false);
      this.pendingEvents.push({ type: 'ball_drained', crashBonus });
    }
  }

  public getSnapshot(): PhysicsSnapshot {
    const snap = this.snapshotContainer;
    const hasBall = !this.disposed && this.ballBody !== null;
    snap.ballActive = hasBall;
    if (hasBall && this.ballBody !== null) {
      const pos = this.ballBody.translation();
      const vel = this.ballBody.linvel();
      snap.ballX = pos.x;
      snap.ballY = pos.y;
      snap.ballVx = vel.x;
      snap.ballVy = vel.y;
    } else {
      snap.ballX = TABLE.plunger.x;
      snap.ballY = TABLE.plunger.ballSpawnY;
      snap.ballVx = 0;
      snap.ballVy = 0;
    }
    snap.ballHeight = this.ballHeight;
    snap.ballLayer = this.ballLayer;
    snap.inShooterLane = this.inShooterLane;
    snap.plungerSettled = this.plungerSettled;
    snap.ballCaptured = this.captureState !== null;

    snap.leftFlipperAngle = this.leftFlipperAngle;
    snap.rightFlipperAngle = this.rightFlipperAngle;

    snap.plungerCharge = this.plungerCharge;
    snap.plungerOffset = this.plungerOffset;

    for (let i = 0; i < this.dropTargetKeys.length; i++) {
      const key = this.dropTargetKeys[i];
      const src = this.dropTargets[key];
      const dst = this.dropTargetsSnapshot[key];
      dst.isDown = src.isDown;
      dst.dropAmount = src.dropAmount;
    }

    for (let i = 0; i < this.spinnerKeys.length; i++) {
      const key = this.spinnerKeys[i];
      const src = this.spinners[key];
      const dst = this.spinnersSnapshot[key];
      dst.angle = src.angle;
      dst.angularVelocity = src.angularVelocity;
      dst.lastBallSpeed = src.lastBallSpeed;
      dst.accumulatedHalfRev = src.accumulatedHalfRev;
    }

    snap.scoreMultiplier = this.scoreMultiplier;
    snap.multiplierIndex = this.multiplierIndex;
    snap.multiplierDecayTimerSec = this.multiplierDecayTimerSec;
    snap.attackBumperTier = this.attackBumperTier;
    snap.launchBumperTier = this.launchBumperTier;
    snap.hyperspaceLevel = this.hyperspaceLevel;
    snap.hyperspaceDecaySec = this.hyperspaceDecaySec;
    snap.hyperspaceReflexTimerSec = this.hyperspaceReflexTimerSec;
    snap.gravityWellActive = this.gravityWellActive;
    snap.centerPostUp = this.centerPostUp;
    snap.centerPostTimerSec = this.centerPostTimerSec;
    snap.centerPostHitsRemaining = this.centerPostHitsRemaining;
    snap.kickbackLeftArmed = this.kickbackLeftArmed;
    snap.kickbackRightArmed = this.kickbackRightArmed;
    snap.kickbackLeftPathTimerSec = this.kickbackLeftPathTimerSec;
    snap.kickbackRightPathTimerSec = this.kickbackRightPathTimerSec;
    snap.extraBallLit = this.extraBallLit;
    snap.redeployTimerSec = this.redeployTimerSec;
    snap.replayLit = this.replayLit;
    snap.replayTimerSec = this.replayTimerSec;
    snap.wormholeOpen = this.wormholeOpen;
    snap.wormholeDestIndex = this.wormholeDestIndex;
    snap.fuelLevel = this.fuelLevel;
    snap.fuelDecayTimerSec = this.fuelDecayTimerSec;
    snap.flagsUpgraded = this.flagsUpgraded;
    snap.jackpotActive = this.jackpotActive;
    snap.bonusActive = this.bonusActive;
    snap.bonusHold = this.bonusHold;
    snap.boosterDecayTimerSec = this.boosterDecayTimerSec;
    snap.medalLevel = this.medalLevel;
    snap.medalDecayTimerSec = this.medalDecayTimerSec;
    snap.bonusPool = this.bonusPool;
    snap.jackpotPool = this.jackpotPool;
    snap.spaceWarpLit = this.spaceWarpLit;
    snap.reflexTimerSec = this.reflexTimerSec;
    snap.skillShotTier = this.skillShotTier;
    snap.deployArchFlashTimerSec = this.deployArchFlashTimerSec;
    snap.deployArchMaxTier = this.deployArchMaxTier;
    snap.difficultyLevel = this.difficulty.level;
    snap.difficultyLabel = this.difficulty.label;
    snap.difficultyIntensity = this.difficulty.intensity;
    snap.gravityScale = this.difficulty.gravityScale;
    snap.mission = this.missions.getSnapshot();

    return snap;
  }
}
