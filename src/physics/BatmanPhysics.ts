import RAPIER from '@dimforge/rapier2d-compat';
import type { RampPoint, Vec2 } from '../config/tableLayout';
import {
  BATMAN_RAMP_VALUE_ORDER,
  BATMAN_TABLE,
  buildBatmanTopArchPoints,
  sampleSplinePoints,
} from '../tables/batmanLayout';
import {
  BATMAN_AIM_FAN,
  MULTIBALL_STEEL_BALL_SCALE,
  addCapsuleSegmentChain,
  applyAimedFlipperShotTransfer,
  buildEllipticalArchPoints,
  computeRapidKickerMultiplier,
  createKinematicFlipper,
  createLaneDividerCollider,
  createPinballRigidBody,
  createPopBumperCollider,
  createRubberPostCollider,
  createSeededMulberry32,
  createSideCheekCollider,
  createSplitSlingshotColliders,
  createTargetCuboidCollider,
  createWatchdogState,
  interpolateRampSample,
  isBallCradledOnFlipper,
  makeCollisionGroups,
  sampleBoundedDeflectionRad,
  stepAntiStuckWatchdog,
  stepKinematicFlipper,
  type RapidKickerChainState,
  type WatchdogState,
} from './core';
import {
  SPACE_CADET_PHYSICS_PRESET,
  computePlungerLaunchSpeed,
  type PinballPhysicsPreset,
} from './physicsPreset';
import type { WatchdogTriggerRecord } from './PinballPhysics';
import type {
  BatmanBallLayer,
  BatmanBallSnapshot,
  BatmanMultiballStage,
  BatmanPhysicsEvent,
  BatmanPhysicsSnapshot,
} from './batmanTypes';

// Strict collision groups so playfield, Batcave ramp, Joker skee-ball ramp, elevated shooter lane, and shooter gate never cross-clip
const GROUP_PLAYFIELD = 0x0001;
const GROUP_BATCAVE_RAMP = 0x0002;
const GROUP_JOKER_RAMP = 0x0004;
const GROUP_BALL_PLAYFIELD = 0x0008;
const GROUP_BALL_BATCAVE = 0x0010;
const GROUP_BALL_JOKER = 0x0020;
const GROUP_GATE = 0x0040;
const GROUP_SHOOTER_WALL = 0x0080;
const GROUP_BALL_SHOOTER = 0x0100;

const GROUPS_PLAYFIELD_WALL = makeCollisionGroups(
  GROUP_PLAYFIELD,
  GROUP_BALL_PLAYFIELD | GROUP_BALL_SHOOTER,
);
const GROUPS_BATCAVE_WALL = makeCollisionGroups(GROUP_BATCAVE_RAMP, GROUP_BALL_BATCAVE);
const GROUPS_JOKER_WALL = makeCollisionGroups(GROUP_JOKER_RAMP, GROUP_BALL_JOKER);
const GROUPS_SHOOTER_GATE = makeCollisionGroups(GROUP_GATE, GROUP_BALL_PLAYFIELD);
const GROUPS_SHOOTER_RAMP_WALL = makeCollisionGroups(GROUP_SHOOTER_WALL, GROUP_BALL_SHOOTER);

// Elevated Axis Chemical shooter-lane balls are isolated from playfield balls so they never collide mid-air
const GROUPS_BALL_IN_SHOOTER = makeCollisionGroups(
  GROUP_BALL_SHOOTER,
  GROUP_PLAYFIELD | GROUP_SHOOTER_WALL | GROUP_BALL_SHOOTER,
);
const GROUPS_BALL_ON_PLAYFIELD = makeCollisionGroups(
  GROUP_BALL_PLAYFIELD,
  GROUP_PLAYFIELD | GROUP_GATE | GROUP_BALL_PLAYFIELD,
);
const GROUPS_BALL_ON_BATCAVE = makeCollisionGroups(GROUP_BALL_BATCAVE, GROUP_BATCAVE_RAMP);
const GROUPS_BALL_ON_JOKER = makeCollisionGroups(GROUP_BALL_JOKER, GROUP_JOKER_RAMP);

interface ColliderMeta {
  kind: 'bumper' | 'slingshot' | 'museum_wall' | 'standup_target' | 'flipper' | 'wall';
  id: string;
  bankId?: string;
}

interface BallRuntime {
  id: number;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  layer: BatmanBallLayer;
  height: number;
  vz: number;
  inShooterLane: boolean;
  settledOnPlunger: boolean;
  autoLaunched: boolean;
  prevX: number;
  prevY: number;
  rampCooldown: number;
  scoopCooldown: number;
  museumCooldown: number;
  rolloverInside: Set<string>;
  // Kinematic transit state for Batcave diverter return, Joker under-playfield subway, Mystery hold, Museum vault
  returnPath: 'left' | 'right';
  returnProgress: number;
  subwayStartX: number;
  subwayStartY: number;
  subwayProgress: number;
  holdTimerSec: number;
  holdX: number;
  holdY: number;
  // Per-ball anti-stuck watchdog
  watchdog: WatchdogState;
}

const BATMAN_LETTERS = ['B', 'A', 'T', 'M', 'A', 'N'] as const;
const TOP_LANE_IDS = ['top_lane_1', 'top_lane_2', 'top_lane_3'] as const;

/**
 * Faithful 1991 Data East Batman 2.5D Multi-Ball CCD Physics & Ruleset Engine.
 * Inherits SPACE_CADET_PHYSICS_PRESET (240 Hz substeps, CCD, per-surface materials,
 * velocity caps, low-bounce cradling + crisp ~49ms aimed flipper snap).
 */
export class BatmanPhysics {
  public readonly preset: PinballPhysicsPreset;
  private readonly world: RAPIER.World;
  private readonly eventQueue: RAPIER.EventQueue;
  private readonly colliderMeta = new Map<number, ColliderMeta>();
  private readonly rng: () => number;

  private readonly balls: BallRuntime[] = [];
  private nextBallId = 1;
  private readonly autoLaunchQueue: number[] = []; // delay timers (sec) for trough auto-launch balls

  private readonly leftFlipperBody: RAPIER.RigidBody;
  private readonly rightFlipperBody: RAPIER.RigidBody;
  private leftFlipperAngle: number = BATMAN_TABLE.flippers.left.restAngle;
  private rightFlipperAngle: number = BATMAN_TABLE.flippers.right.restAngle;
  private leftFlipperPressed = false;
  private rightFlipperPressed = false;
  private readonly leftFlipperTouching = new Set<number>();
  private readonly rightFlipperTouching = new Set<number>();

  private plungerHeld = false;
  private plungerManualPull = false;
  private plungerCharge = 0;
  private plungerOffset = 0;

  // Player table nudge & authentic tilt-bob protection
  private nudgeCooldownSec = 0;
  private tiltMeter = 0;
  private tilted = false;

  private museumWallCollider!: RAPIER.Collider;
  private batmanLettersLit = 0;
  private museumWallDown = false;
  private museumWallDropAmount = 0;
  private museumWallResetPending = false;
  private multiballStage: BatmanMultiballStage = 'none';
  private museumJackpotLit = false;
  private museumJackpotValue = 2_000_000;
  private victoryLapLit = false;

  private diverterSide: 'left' | 'right' = 'left';
  private currentRampValueIndex = 0;
  private superTurbosTimerSec = 0;
  private fastMoneyTimerSec = 0;
  private millionPlusTimerSec = 0;
  private millionPlusChain = 0;

  private jokerLeftEyeLit = false;
  private jokerRightEyeLit = false;
  private jokerMouthLit = false;
  private shootJokerTimerSec = 0;

  private readonly rolloverLit: Record<string, boolean> = {};
  private topLanesResetTimerSec: number | null = null;
  private skillShotActive = false;
  private skillShotUsedThisBall = false;
  private skillShotWindowSec = 0;
  private skillShotLaneIndex = 1;
  private skillShotCycleAccum = 0;

  private bonusMultiplier = 1;
  private endOfBallBaseBonus = 50_000;
  private shootAgainTimerSec = 0;
  private shootAgainUsedThisBall = false;
  private mysteryCycleIndex = 0;

  private readonly standupLit: Record<string, boolean> = {};
  private readonly flashIntensity: Record<string, number> = {};
  private readonly hitCooldowns = new Map<string, number>();

  private readonly batcaveClimbPts: RampPoint[];
  private readonly batcaveLeftReturnPts: RampPoint[];
  private readonly batcaveRightReturnPts: RampPoint[];

  private simTimeSec = 0;
  private readonly kickerChainState: RapidKickerChainState = {
    lastHitTimeSec: -10,
    chainCount: 0,
  };
  private readonly watchdogTriggers: WatchdogTriggerRecord[] = [];

  private accumulator = 0;
  private readonly substepDt: number;
  private readonly pendingEvents: BatmanPhysicsEvent[] = [];
  private disposed = false;

  private readonly ballSnapshotPool: BatmanBallSnapshot[] = [];
  private readonly activeBallSnapshots: BatmanBallSnapshot[] = [];
  private readonly snapshotContainer: BatmanPhysicsSnapshot;

  constructor(seed?: number, preset: PinballPhysicsPreset = SPACE_CADET_PHYSICS_PRESET) {
    this.preset = preset;
    this.substepDt = preset.substeps.fixedDt;
    this.rng = createSeededMulberry32(seed ?? ((Date.now() ^ 0x1989ba7) >>> 0));

    this.world = new RAPIER.World({ x: 0, y: preset.gravity.playfieldY });
    this.world.timestep = this.substepDt;
    this.eventQueue = new RAPIER.EventQueue(true);

    this.batcaveClimbPts = sampleSplinePoints(
      BATMAN_TABLE.batcaveRamp.climbControlPoints,
      BATMAN_TABLE.batcaveRamp.samplesPerSegment,
    );
    this.batcaveLeftReturnPts = sampleSplinePoints(
      BATMAN_TABLE.batcaveRamp.leftReturnControlPoints,
      BATMAN_TABLE.batcaveRamp.samplesPerSegment,
    );
    this.batcaveRightReturnPts = sampleSplinePoints(
      BATMAN_TABLE.batcaveRamp.rightReturnControlPoints,
      BATMAN_TABLE.batcaveRamp.samplesPerSegment,
    );

    this.initStateMaps();
    this.buildOuterWallsAndGuides();
    this.buildSideCheeks();
    this.buildTopLaneDividers();
    this.buildTurboBumpers();
    this.buildSlingshots();
    this.buildFlugelheimMuseum();
    this.buildBatcaveRampAndHood();
    this.buildJokerRamp();
    this.buildStandupBanks();

    const { left, right } = this.buildFlippers();
    this.leftFlipperBody = left;
    this.rightFlipperBody = right;

    for (let i = 0; i < 3; i++) {
      this.ballSnapshotPool.push({
        id: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        height: 0,
        layer: 'playfield',
        visible: true,
        inShooterLane: false,
        settledOnPlunger: false,
      });
    }

    this.snapshotContainer = {
      balls: this.activeBallSnapshots,
      activeBallCount: 0,
      leftFlipperAngle: this.leftFlipperAngle,
      rightFlipperAngle: this.rightFlipperAngle,
      plungerOffset: 0,
      plungerCharge: 0,
      batmanLettersLit: 0,
      museumWallDown: false,
      museumWallDropAmount: 0,
      museumLockedCount: 0,
      multiballStage: 'none',
      museumJackpotLit: false,
      museumJackpotValue: this.museumJackpotValue,
      victoryLapLit: false,
      diverterSide: 'left',
      currentRampValue: BATMAN_RAMP_VALUE_ORDER[0],
      superTurbosTimerSec: 0,
      fastMoneyTimerSec: 0,
      millionPlusTimerSec: 0,
      millionPlusChain: 0,
      jokerLeftEyeLit: false,
      jokerRightEyeLit: false,
      jokerMouthLit: false,
      shootJokerTimerSec: 0,
      rolloverLit: this.rolloverLit,
      skillShotActive: false,
      skillShotLaneIndex: this.skillShotLaneIndex,
      bonusMultiplier: this.bonusMultiplier,
      endOfBallBaseBonus: this.endOfBallBaseBonus,
      shootAgainTimerSec: 0,
      standupLit: this.standupLit,
      flashIntensity: this.flashIntensity,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.balls.length = 0;
    this.autoLaunchQueue.length = 0;
    this.leftFlipperTouching.clear();
    this.rightFlipperTouching.clear();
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

  private initStateMaps(): void {
    for (const lane of BATMAN_TABLE.rolloverLanes) {
      this.rolloverLit[lane.id] = false;
      this.flashIntensity[lane.id] = 0;
    }
    for (const b of BATMAN_TABLE.turboBumpers) {
      this.flashIntensity[b.id] = 0;
    }
    for (const s of BATMAN_TABLE.slingshots) {
      this.flashIntensity[s.id] = 0;
    }
    for (const bank of BATMAN_TABLE.standupBanks) {
      for (const t of bank.targets) {
        this.standupLit[t.id] = false;
        this.flashIntensity[t.id] = 0;
      }
    }
    this.flashIntensity['museum'] = 0;
    this.flashIntensity['batcave'] = 0;
    this.flashIntensity['joker'] = 0;
    this.flashIntensity['mystery'] = 0;
  }

  private buildOuterWallsAndGuides(): void {
    const wallRadius = 0.005;
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const rubberMat = this.preset.surfaceMaterials.rubberPost;

    // 72-segment smooth top arch
    addCapsuleSegmentChain(
      this.world,
      buildBatmanTopArchPoints(),
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Right outer wall (Axis Chemical shooter ramp wall) & Left outer wall
    addCapsuleSegmentChain(
      this.world,
      [
        { x: BATMAN_TABLE.halfWidth, y: BATMAN_TABLE.topArch.centerY },
        { x: BATMAN_TABLE.halfWidth, y: BATMAN_TABLE.halfLength },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      [
        { x: -BATMAN_TABLE.halfWidth, y: BATMAN_TABLE.topArch.centerY },
        { x: -BATMAN_TABLE.halfWidth, y: BATMAN_TABLE.halfLength },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Shooter lane inner divider
    addCapsuleSegmentChain(
      this.world,
      [
        { x: BATMAN_TABLE.shooterDividerX, y: BATMAN_TABLE.shooterDividerTopY },
        { x: BATMAN_TABLE.shooterDividerX, y: BATMAN_TABLE.halfLength },
      ],
      BATMAN_TABLE.shooterDividerHalfThick,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Physical one-way shooter gate
    addCapsuleSegmentChain(
      this.world,
      BATMAN_TABLE.shooterGate,
      0.004,
      GROUPS_SHOOTER_GATE,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    // Elevated Axis Chemical shooter ramp inner guide rail (keeps underpowered plunges in the shooter lane so they roll all the way back to the plunger!)
    addCapsuleSegmentChain(
      this.world,
      [
        { x: BATMAN_TABLE.shooterDividerX, y: BATMAN_TABLE.shooterDividerTopY },
        BATMAN_TABLE.shooterUpperGuideEnd,
      ],
      0.0045,
      GROUPS_SHOOTER_RAMP_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    // Upper shooter-mouth one-way gate from Axis Chemical ramp lip up to top arch
    addCapsuleSegmentChain(
      this.world,
      [BATMAN_TABLE.shooterMouthGate.start, BATMAN_TABLE.shooterMouthGate.end],
      0.004,
      GROUPS_SHOOTER_GATE,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Shooter lane bottom stop
    addCapsuleSegmentChain(
      this.world,
      [
        { x: BATMAN_TABLE.shooterDividerX, y: BATMAN_TABLE.halfLength - 0.005 },
        { x: BATMAN_TABLE.halfWidth, y: BATMAN_TABLE.halfLength - 0.005 },
      ],
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Flush inlane guides & lower drain aprons
    const { leftDivider, rightDivider, leftApron, rightApron, railRadius } =
      BATMAN_TABLE.inlaneGuides;
    addCapsuleSegmentChain(
      this.world,
      leftDivider,
      railRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      rightDivider,
      railRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      leftApron,
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      rightApron,
      wallRadius,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Rubberized posts
    for (const post of BATMAN_TABLE.posts) {
      createRubberPostCollider(
        this.world,
        post,
        GROUPS_PLAYFIELD_WALL,
        rubberMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
    }
  }

  private buildSideCheeks(): void {
    const rubberMat = this.preset.surfaceMaterials.rubberPost;
    for (const cheek of BATMAN_TABLE.sideCheeks) {
      createSideCheekCollider(
        this.world,
        cheek,
        GROUPS_PLAYFIELD_WALL,
        rubberMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
    }
  }

  private buildTopLaneDividers(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    for (const div of BATMAN_TABLE.topLaneDividers) {
      createLaneDividerCollider(
        this.world,
        div,
        GROUPS_PLAYFIELD_WALL,
        guideMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
    }
  }

  private buildTurboBumpers(): void {
    const bumperMat = this.preset.surfaceMaterials.popBumper;
    for (const b of BATMAN_TABLE.turboBumpers) {
      const col = createPopBumperCollider(
        this.world,
        b,
        GROUPS_PLAYFIELD_WALL,
        bumperMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
      this.colliderMeta.set(col.handle, { kind: 'bumper', id: b.id });
    }
  }

  private buildSlingshots(): void {
    const rubberMat = this.preset.surfaceMaterials.rubberPost;
    const slingActiveMat = this.preset.surfaceMaterials.slingshotActive;

    for (const s of BATMAN_TABLE.slingshots) {
      const { kickerCollider } = createSplitSlingshotColliders(
        this.world,
        s.vertices as unknown as readonly [Vec2, Vec2, Vec2],
        s.kickNormal,
        GROUPS_PLAYFIELD_WALL,
        rubberMat,
        slingActiveMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
      this.colliderMeta.set(kickerCollider.handle, { kind: 'slingshot', id: s.id });
    }
  }

  private buildFlugelheimMuseum(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const targetMat = this.preset.surfaceMaterials.target;
    const museum = BATMAN_TABLE.flugelheimMuseum;

    // Outer Museum vault walls (strictly angled downward-left top roof, zero flat shelves!)
    for (const wall of museum.outerWalls) {
      addCapsuleSegmentChain(
        this.world,
        wall,
        0.005,
        GROUPS_PLAYFIELD_WALL,
        guideMat,
        MULTIBALL_STEEL_BALL_SCALE,
      );
    }

    // Physical Museum front drop wall (blocks entrance while UP; sinks below playfield on B-A-T-M-A-N)
    const dw = museum.dropWall;
    this.museumWallCollider = createTargetCuboidCollider(
      this.world,
      dw,
      GROUPS_PLAYFIELD_WALL,
      targetMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    this.colliderMeta.set(this.museumWallCollider.handle, {
      kind: 'museum_wall',
      id: dw.id,
    });
  }

  private buildBatcaveRampAndHood(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const ramp = BATMAN_TABLE.batcaveRamp;
    const funnel = BATMAN_TABLE.batcaveFunnel;

    // Outer angled deflector flanks of the black Batcave hood on main playfield layer
    addCapsuleSegmentChain(
      this.world,
      ramp.hoodOuterDeflector,
      0.005,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Elevated Batcave Ramp side walls on GROUP_BATCAVE_RAMP:
    // Gentle V-funnel mouth starting ahead of entrySensor (y = -0.030, clearance > entrySensor.radius)
    // tapering smoothly into the straight trackHalfWidth climb chute so glancing flipper shots never clip rail end-caps
    const hw = ramp.trackHalfWidth;
    const leftWall: Vec2[] = [
      { x: funnel.cx - hw - funnel.mouthFlare, y: funnel.mouthY },
      ...this.batcaveClimbPts.map((p) => {
        const t = Math.max(
          0,
          Math.min(1, (p.y - funnel.taperEndY) / (funnel.mouthY - funnel.taperEndY)),
        );
        return { x: p.x - hw - t * funnel.mouthFlare, y: p.y };
      }),
    ];
    const rightWall: Vec2[] = [
      { x: funnel.cx + hw + funnel.mouthFlare, y: funnel.mouthY },
      ...this.batcaveClimbPts.map((p) => {
        const t = Math.max(
          0,
          Math.min(1, (p.y - funnel.taperEndY) / (funnel.mouthY - funnel.taperEndY)),
        );
        return { x: p.x + hw + t * funnel.mouthFlare, y: p.y };
      }),
    ];
    addCapsuleSegmentChain(
      this.world,
      leftWall,
      ramp.railThickness,
      GROUPS_BATCAVE_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      rightWall,
      ramp.railThickness,
      GROUPS_BATCAVE_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
  }

  private buildJokerRamp(): void {
    const guideMat = this.preset.surfaceMaterials.guideRail;
    const rubberMat = this.preset.surfaceMaterials.rubberPost;
    const joker = BATMAN_TABLE.jokerRamp;
    const corridor = BATMAN_TABLE.jokerRampCorridor;

    // Playfield-layer right side wall & upper arch deflector preventing balls from slipping under Joker ramp
    addCapsuleSegmentChain(
      this.world,
      joker.playfieldRightWall,
      0.005,
      GROUPS_PLAYFIELD_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Elevated Joker Skee-Ball Ramp corridor walls on GROUP_JOKER_RAMP (gentle 7-deg mouth flare preserves Left/Right Eye aim)
    const hw = joker.trackHalfWidth;
    addCapsuleSegmentChain(
      this.world,
      [
        { x: corridor.cx - hw - corridor.mouthFlare, y: corridor.entryY },
        { x: corridor.cx - hw, y: corridor.neckY },
        { x: corridor.cx - hw, y: corridor.topY },
      ],
      joker.railThickness,
      GROUPS_JOKER_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
    addCapsuleSegmentChain(
      this.world,
      [
        { x: corridor.cx + hw + corridor.mouthFlare, y: corridor.entryY },
        { x: corridor.cx + hw, y: corridor.neckY },
        { x: corridor.cx + hw, y: corridor.topY },
      ],
      joker.railThickness,
      GROUPS_JOKER_WALL,
      guideMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    // Curved top cowl funneling overshoot skee-ball shots cleanly down into Left Eye / Right Eye
    const cowlPts = buildEllipticalArchPoints(
      {
        centerX: corridor.cx,
        centerY: corridor.topY,
        rx: hw,
        ry: corridor.cowlRy,
        segments: 12,
      },
      'left_to_right',
    );
    addCapsuleSegmentChain(
      this.world,
      cowlPts,
      0.005,
      GROUPS_JOKER_WALL,
      rubberMat,
      MULTIBALL_STEEL_BALL_SCALE,
    );
  }

  private buildStandupBanks(): void {
    const targetMat = this.preset.surfaceMaterials.target;
    const proudOffset = BATMAN_TABLE.standupStrikeProudOffset;
    for (const bank of BATMAN_TABLE.standupBanks) {
      for (const target of bank.targets) {
        // Offset strike face 4.5mm proud of backing cheek so every Young/Old Jack target is cleanly hittable
        const inwardSign = target.x < 0 ? 1 : -1;
        const col = createTargetCuboidCollider(
          this.world,
          {
            x: target.x + inwardSign * proudOffset,
            y: target.y,
            width: target.width,
            thickness: target.thickness,
            angle: target.angle,
          },
          GROUPS_PLAYFIELD_WALL,
          targetMat,
          MULTIBALL_STEEL_BALL_SCALE,
        );
        this.colliderMeta.set(col.handle, {
          kind: 'standup_target',
          id: target.id,
          bankId: bank.id,
        });
      }
    }
  }

  private buildFlippers(): { left: RAPIER.RigidBody; right: RAPIER.RigidBody } {
    const { left: lDef, right: rDef } = BATMAN_TABLE.flippers;
    const flipperMat = this.preset.surfaceMaterials.flipper;

    const leftFlipper = createKinematicFlipper(
      this.world,
      'left',
      lDef,
      GROUPS_PLAYFIELD_WALL,
      flipperMat,
      MULTIBALL_STEEL_BALL_SCALE,
      true,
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
      MULTIBALL_STEEL_BALL_SCALE,
      true,
    );
    if (rightFlipper.collider) {
      this.colliderMeta.set(rightFlipper.collider.handle, { kind: 'flipper', id: 'flipper_right' });
    }

    return { left: leftFlipper.body, right: rightFlipper.body };
  }

  private createBallBody(x: number, y: number, inShooter: boolean): BallRuntime {
    const { body, collider } = createPinballRigidBody(
      this.world,
      x,
      y,
      BATMAN_TABLE.ballRadius,
      inShooter ? GROUPS_BALL_IN_SHOOTER : GROUPS_BALL_ON_PLAYFIELD,
      this.preset,
      MULTIBALL_STEEL_BALL_SCALE,
    );

    const ball: BallRuntime = {
      id: this.nextBallId++,
      body,
      collider,
      layer: 'playfield',
      height: 0,
      vz: 0,
      inShooterLane: inShooter,
      settledOnPlunger: inShooter,
      autoLaunched: false,
      prevX: x,
      prevY: y,
      rampCooldown: 0,
      scoopCooldown: 0,
      museumCooldown: 0,
      rolloverInside: new Set<string>(),
      returnPath: 'left',
      returnProgress: 0,
      subwayStartX: x,
      subwayStartY: y,
      subwayProgress: 0,
      holdTimerSec: 0,
      holdX: x,
      holdY: y,
      watchdog: createWatchdogState(x, y),
    };
    this.balls.push(ball);
    return ball;
  }

  private removeBallAtIndex(index: number): void {
    const ball = this.balls[index];
    if (!ball) return;
    this.leftFlipperTouching.delete(ball.id);
    this.rightFlipperTouching.delete(ball.id);
    this.world.removeRigidBody(ball.body);
    this.balls.splice(index, 1);
  }

  public removeAllBalls(): void {
    if (this.disposed) return;
    while (this.balls.length > 0) {
      this.removeBallAtIndex(this.balls.length - 1);
    }
    this.autoLaunchQueue.length = 0;
    this.leftFlipperTouching.clear();
    this.rightFlipperTouching.clear();
  }

  /** Serve a fresh ball into the manual Axis Chemical analog plunger lane */
  public spawnBallInShooterLane(): void {
    if (this.disposed) return;
    this.removeAllBalls();
    this.createBallBody(BATMAN_TABLE.plunger.x, BATMAN_TABLE.plunger.ballSpawnY, true);
    this.skillShotActive = true;
    this.skillShotUsedThisBall = false;
    this.skillShotWindowSec = 0;
    this.skillShotLaneIndex = 1;
    this.skillShotCycleAccum = 0;
    this.shootAgainTimerSec = 0;
    this.shootAgainUsedThisBall = false;
    this.bonusMultiplier = 1;
    this.endOfBallBaseBonus = 50_000;
    this.multiballStage = 'none';
    this.museumJackpotLit = false;
    this.victoryLapLit = false;
    this.superTurbosTimerSec = 0;
    this.fastMoneyTimerSec = 0;
    this.millionPlusTimerSec = 0;
    this.millionPlusChain = 0;
    this.shootJokerTimerSec = 0;
    this.plungerHeld = false;
    this.plungerManualPull = false;
    this.plungerCharge = 0;
    this.plungerOffset = 0;
    this.nudgeCooldownSec = 0;
    this.tiltMeter = 0;
    this.tilted = false;
  }

  /** Auto-launch a temporary extra ball from the trough up the Axis Chemical shooter ramp */
  public queueAutoLaunchBall(delaySec = 0.05): void {
    if (this.disposed) return;
    if (this.balls.length + this.autoLaunchQueue.length >= 3) return;
    this.autoLaunchQueue.push(Math.max(0, delaySec));
  }

  private spawnAutoLaunchedBall(): void {
    if (this.disposed) return;
    if (this.balls.length >= 3) return;
    // Defer auto-launch whenever any ball is still climbing the Axis Chemical shooter ramp
    const shooterOccupied = this.balls.some(
      (b) => b.inShooterLane && b.body.translation().y > -0.35,
    );
    if (shooterOccupied) {
      this.autoLaunchQueue.push(0.28);
      return;
    }

    const ball = this.createBallBody(BATMAN_TABLE.plunger.x, BATMAN_TABLE.plunger.ballSpawnY, true);
    ball.settledOnPlunger = false;
    ball.autoLaunched = true;
    // Crisp solenoid trough-launch clears Axis Chemical shooter ramp cleanly every single time
    const speed = 1.34 + (this.rng() * 2 - 1) * 0.03;
    ball.body.setLinvel({ x: 0, y: -speed }, true);
    this.pendingEvents.push({ type: 'ball_launched', charge: 0.85, speed, autoLaunch: true });
  }

  /** Helper for deterministic tests & forced multiball soak validation */
  public placeBallForTest(x: number, y: number, vx = 0, vy = 0, clearExisting = true): number {
    if (this.disposed) return 0;
    if (clearExisting) {
      this.removeAllBalls();
    }
    const ball = this.createBallBody(x, y, false);
    ball.body.setLinvel({ x: vx, y: vy }, true);
    return ball.id;
  }

  public forceMuseumOpenForTest(): void {
    if (this.disposed) return;
    this.batmanLettersLit = 6;
    this.museumWallDown = true;
    this.museumWallDropAmount = 1;
    this.museumWallCollider.setEnabled(false);
  }

  public resetTableFeatures(): void {
    if (this.disposed) return;
    this.removeAllBalls();
    this.pendingEvents.length = 0;
    this.watchdogTriggers.length = 0;
    this.batmanLettersLit = 0;
    this.museumWallDown = false;
    this.museumWallDropAmount = 0;
    this.museumWallResetPending = false;
    this.museumWallCollider.setEnabled(true);
    this.multiballStage = 'none';
    this.museumJackpotLit = false;
    this.museumJackpotValue = 2_000_000;
    this.victoryLapLit = false;

    this.diverterSide = 'left';
    this.currentRampValueIndex = 0;
    this.superTurbosTimerSec = 0;
    this.fastMoneyTimerSec = 0;
    this.millionPlusTimerSec = 0;
    this.millionPlusChain = 0;

    this.jokerLeftEyeLit = false;
    this.jokerRightEyeLit = false;
    this.jokerMouthLit = false;
    this.shootJokerTimerSec = 0;

    this.bonusMultiplier = 1;
    this.endOfBallBaseBonus = 50_000;
    this.shootAgainTimerSec = 0;
    this.shootAgainUsedThisBall = false;
    this.mysteryCycleIndex = 0;
    this.topLanesResetTimerSec = null;
    this.skillShotActive = false;
    this.skillShotUsedThisBall = false;
    this.skillShotWindowSec = 0;
    this.skillShotCycleAccum = 0;

    this.nudgeCooldownSec = 0;
    this.tiltMeter = 0;
    this.tilted = false;
    this.leftFlipperPressed = false;
    this.rightFlipperPressed = false;
    this.plungerHeld = false;
    this.plungerManualPull = false;
    this.plungerCharge = 0;
    this.plungerOffset = 0;

    for (const lane of BATMAN_TABLE.rolloverLanes) {
      this.rolloverLit[lane.id] = false;
    }
    for (const bank of BATMAN_TABLE.standupBanks) {
      for (const t of bank.targets) {
        this.standupLit[t.id] = false;
      }
    }
    for (const key of Object.keys(this.flashIntensity)) {
      this.flashIntensity[key] = 0;
    }
    this.hitCooldowns.clear();
    this.kickerChainState.chainCount = 0;
  }

  public isTilted(): boolean {
    return this.tilted;
  }

  public setLeftFlipper(pressed: boolean): void {
    if (this.disposed) return;
    const effective = pressed && !this.tilted;
    if (effective && !this.leftFlipperPressed) {
      this.pendingEvents.push({ type: 'flipper_activated', side: 'left' });
      this.cycleTopLanes('left');
    }
    this.leftFlipperPressed = effective;
  }

  public setRightFlipper(pressed: boolean): void {
    if (this.disposed) return;
    const effective = pressed && !this.tilted;
    if (effective && !this.rightFlipperPressed) {
      this.pendingEvents.push({ type: 'flipper_activated', side: 'right' });
      this.cycleTopLanes('right');
    }
    this.rightFlipperPressed = effective;
  }

  /** Classic Data East "Flippers Change Top Lanes" mechanic */
  private cycleTopLanes(direction: 'left' | 'right'): void {
    const l0 = this.rolloverLit[TOP_LANE_IDS[0]];
    const l1 = this.rolloverLit[TOP_LANE_IDS[1]];
    const l2 = this.rolloverLit[TOP_LANE_IDS[2]];

    if (direction === 'left') {
      this.rolloverLit[TOP_LANE_IDS[0]] = l1;
      this.rolloverLit[TOP_LANE_IDS[1]] = l2;
      this.rolloverLit[TOP_LANE_IDS[2]] = l0;
      if (this.skillShotActive) {
        this.skillShotLaneIndex = (this.skillShotLaneIndex + 2) % 3;
      }
    } else {
      this.rolloverLit[TOP_LANE_IDS[0]] = l2;
      this.rolloverLit[TOP_LANE_IDS[1]] = l0;
      this.rolloverLit[TOP_LANE_IDS[2]] = l1;
      if (this.skillShotActive) {
        this.skillShotLaneIndex = (this.skillShotLaneIndex + 1) % 3;
      }
    }

    this.pendingEvents.push({ type: 'top_lanes_cycled', direction });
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
    this.plungerOffset = this.plungerCharge * BATMAN_TABLE.plunger.maxPullDistance;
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
    const eligible = this.balls.filter(
      (b) => !b.inShooterLane && b.layer === 'playfield',
    );
    if (eligible.length === 0) {
      return { applied: false, warning: false, tilted: false };
    }

    this.nudgeCooldownSec = 0.22;
    this.tiltMeter += 1.0;

    if (this.tiltMeter >= 2.65) {
      this.tilted = true;
      this.leftFlipperPressed = false;
      this.rightFlipperPressed = false;
      this.shootAgainTimerSec = 0;
      this.shootAgainUsedThisBall = true;
      return { applied: false, warning: false, tilted: true };
    }

    const dvx = direction === 'left' ? 0.28 : direction === 'right' ? -0.28 : 0;
    const dvy = -0.14;
    const maxSpeed = 2.6;
    for (const b of eligible) {
      const cur = b.body.linvel();
      let nx = cur.x + dvx;
      let ny = cur.y + dvy;
      const speed = Math.hypot(nx, ny);
      if (speed > maxSpeed) {
        const scale = maxSpeed / speed;
        nx *= scale;
        ny *= scale;
      }
      b.body.setLinvel({ x: nx, y: ny }, true);
    }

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

    if (charge <= 0.03) return;
    const shooterBall = this.balls.find((b) => {
      if (!b.inShooterLane) return false;
      const pos = b.body.translation();
      return pos.x > BATMAN_TABLE.shooterDividerX && pos.y >= BATMAN_TABLE.plunger.ballSpawnY - 0.07;
    });
    if (!shooterBall) return;

    const { realismVariance } = this.preset.plungerCurve;
    const baseSpeed = computePlungerLaunchSpeed(charge, this.preset.plungerCurve);
    const jitterFactor = 1 + (this.rng() * 2 - 1) * realismVariance;
    const launchSpeed = baseSpeed * jitterFactor;

    shooterBall.settledOnPlunger = false;
    shooterBall.body.setLinvel({ x: 0, y: -launchSpeed }, true);
    if (!this.skillShotUsedThisBall && this.balls.length === 1 && this.multiballStage === 'none') {
      this.skillShotActive = true;
      this.skillShotWindowSec = 4.2;
    }
    this.pendingEvents.push({ type: 'ball_launched', charge, speed: launchSpeed, autoLaunch: false });
  }

  public step(frameDt: number): BatmanPhysicsEvent[] {
    if (this.disposed) return [];
    const clampedDt = Math.min(Math.max(frameDt, 0), 0.12);

    // Fast idle path: skip empty 240Hz Rapier WASM stepping when no ball is active or queued
    if (
      this.balls.length === 0 &&
      this.autoLaunchQueue.length === 0 &&
      !this.leftFlipperPressed &&
      !this.rightFlipperPressed &&
      !this.plungerHeld &&
      Math.abs(this.leftFlipperAngle - BATMAN_TABLE.flippers.left.restAngle) < 0.001 &&
      Math.abs(this.rightFlipperAngle - BATMAN_TABLE.flippers.right.restAngle) < 0.001
    ) {
      this.simTimeSec += clampedDt;
      this.updateTimersAndModes(clampedDt);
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
    this.updateTimersAndModes(dt);
    this.updateAutoLaunchQueue(dt);
    this.updatePlunger(dt);
    this.updateFlippers(dt);

    for (const b of this.balls) {
      if (b.layer === 'playfield' || b.layer === 'batcave_ramp' || b.layer === 'joker_ramp') {
        const pos = b.body.translation();
        b.prevX = pos.x;
        b.prevY = pos.y;
      }
    }

    this.world.step(this.eventQueue);
    this.processCollisionEvents();

    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      if (!b) continue;

      if (b.rampCooldown > 0) b.rampCooldown = Math.max(0, b.rampCooldown - dt);
      if (b.scoopCooldown > 0) b.scoopCooldown = Math.max(0, b.scoopCooldown - dt);
      if (b.museumCooldown > 0) b.museumCooldown = Math.max(0, b.museumCooldown - dt);

      this.updateBallStateAndLayers(b, dt);
      this.updateAntiStuckWatchdog(b, dt);
      this.checkBallDrain(i);
    }

    this.ensureMuseumVaultSafety();
  }

  private updateTimersAndModes(dt: number): void {
    for (const [id, remaining] of this.hitCooldowns.entries()) {
      const next = remaining - dt;
      if (next <= 0) this.hitCooldowns.delete(id);
      else this.hitCooldowns.set(id, next);
    }

    const flashDecay = 4.2 * dt;
    for (const key of Object.keys(this.flashIntensity)) {
      if (this.flashIntensity[key] > 0) {
        this.flashIntensity[key] = Math.max(0, this.flashIntensity[key] - flashDecay);
      }
    }

    // Mode timers
    if (this.superTurbosTimerSec > 0) {
      this.superTurbosTimerSec = Math.max(0, this.superTurbosTimerSec - dt);
    }
    if (this.fastMoneyTimerSec > 0) {
      this.fastMoneyTimerSec = Math.max(0, this.fastMoneyTimerSec - dt);
    }
    if (this.millionPlusTimerSec > 0) {
      this.millionPlusTimerSec = Math.max(0, this.millionPlusTimerSec - dt);
      if (this.millionPlusTimerSec === 0) this.millionPlusChain = 0;
    }
    if (this.shootJokerTimerSec > 0) {
      this.shootJokerTimerSec = Math.max(0, this.shootJokerTimerSec - dt);
    }
    if (this.shootAgainTimerSec > 0) {
      this.shootAgainTimerSec = Math.max(0, this.shootAgainTimerSec - dt);
    }
    if (this.nudgeCooldownSec > 0) {
      this.nudgeCooldownSec = Math.max(0, this.nudgeCooldownSec - dt);
    }
    if (this.tiltMeter > 0 && !this.tilted) {
      this.tiltMeter = Math.max(0, this.tiltMeter - 0.32 * dt);
    }

    // Skill Shot flashing lane rotation while waiting to plunge (locks chosen lane once launched!)
    const hasShooterWaiting = this.balls.some((b) => b.inShooterLane);
    if (this.skillShotActive) {
      if (hasShooterWaiting) {
        if (this.skillShotWindowSec === 0) {
          this.skillShotCycleAccum += dt;
          if (this.skillShotCycleAccum >= 1.15) {
            this.skillShotCycleAccum -= 1.15;
            this.skillShotLaneIndex = (this.skillShotLaneIndex + 1) % 3;
          }
        }
      } else if (this.skillShotWindowSec > 0) {
        this.skillShotWindowSec -= dt;
        if (this.skillShotWindowSec <= 0) {
          this.skillShotActive = false;
        }
      }
    }

    // Top lanes reset timer
    if (this.topLanesResetTimerSec !== null) {
      this.topLanesResetTimerSec -= dt;
      if (this.topLanesResetTimerSec <= 0) {
        this.topLanesResetTimerSec = null;
        for (const id of TOP_LANE_IDS) this.rolloverLit[id] = false;
      }
    }

    // Museum drop wall animation & safe reset when multiball ends
    if (this.museumWallResetPending && this.museumWallDown) {
      const dw = BATMAN_TABLE.flugelheimMuseum.dropWall;
      const blocked = this.balls.some((b) => {
        if (b.layer === 'museum_lock') return true;
        if (b.layer !== 'playfield') return false;
        const p = b.body.translation();
        return Math.hypot(p.x - dw.x, p.y - dw.y) < 0.085;
      });
      if (!blocked) {
        this.museumWallResetPending = false;
        this.museumWallDown = false;
        this.batmanLettersLit = 0;
        this.museumWallCollider.setEnabled(true);
      }
    }

    const targetDrop = this.museumWallDown ? 1 : 0;
    if (this.museumWallDropAmount < targetDrop) {
      this.museumWallDropAmount = Math.min(targetDrop, this.museumWallDropAmount + 12 * dt);
    } else if (this.museumWallDropAmount > targetDrop) {
      this.museumWallDropAmount = Math.max(targetDrop, this.museumWallDropAmount - 9 * dt);
    }
  }

  private updateAutoLaunchQueue(dt: number): void {
    for (let i = this.autoLaunchQueue.length - 1; i >= 0; i--) {
      this.autoLaunchQueue[i] -= dt;
      if (this.autoLaunchQueue[i] <= 0) {
        this.autoLaunchQueue.splice(i, 1);
        this.spawnAutoLaunchedBall();
      }
    }
  }

  private updatePlunger(dt: number): void {
    const { maxPullDistance, restY } = BATMAN_TABLE.plunger;
    const { maxChargeTimeSec } = this.preset.plungerCurve;

    if (this.plungerManualPull) {
      this.plungerOffset = this.plungerCharge * maxPullDistance;
    } else if (this.plungerHeld) {
      this.plungerCharge = Math.min(1, this.plungerCharge + dt / maxChargeTimeSec);
      this.plungerOffset = this.plungerCharge * maxPullDistance;
    } else if (this.plungerOffset > 0) {
      this.plungerOffset = Math.max(0, this.plungerOffset - 1.35 * dt);
    }

    const plungerSurfaceY = restY + this.plungerOffset - BATMAN_TABLE.ballRadius - 0.004;
    for (const ball of this.balls) {
      if (!ball.inShooterLane) continue;
      const pos = ball.body.translation();
      const vel = ball.body.linvel();
      if (pos.x > BATMAN_TABLE.shooterDividerX && pos.y >= plungerSurfaceY - 0.002) {
        if (!this.plungerHeld && !this.plungerManualPull && !ball.settledOnPlunger && vel.y > 0.09) {
          // Realistic diminishing elastic bounce off the rubber-tipped spring plunger
          ball.body.setTranslation(
            { x: BATMAN_TABLE.plunger.x, y: plungerSurfaceY - 0.0015 },
            true,
          );
          ball.body.setLinvel({ x: 0, y: -vel.y * 0.48 }, true);
        } else if (vel.y >= -0.05) {
          ball.body.setTranslation({ x: BATMAN_TABLE.plunger.x, y: plungerSurfaceY }, true);
          ball.body.setLinvel({ x: 0, y: 0 }, true);
          ball.body.setAngvel(0, true);
          if (!ball.settledOnPlunger) {
            if (ball.autoLaunched) {
              // Auto-launched multiball rolled back down the shooter lane: re-fire cleanly
              const speed = 1.38;
              ball.body.setLinvel({ x: 0, y: -speed }, true);
              continue;
            }
            ball.settledOnPlunger = true;
            // Short plunge rolled back & settled: resume skill-shot lane cycling cleanly
            if (this.skillShotActive && this.skillShotWindowSec > 0) {
              this.skillShotWindowSec = 0;
            }
          }
        }
      }
    }
  }

  private updateFlippers(dt: number): void {
    const { left: lDef, right: rDef } = BATMAN_TABLE.flippers;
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

  private findBallByColliderHandle(handle: number): BallRuntime | undefined {
    return this.balls.find((b) => b.collider.handle === handle);
  }

  private processCollisionEvents(): void {
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      const b1 = this.findBallByColliderHandle(h1);
      const b2 = this.findBallByColliderHandle(h2);
      if (b1 && b2) return; // Ball-to-ball collision handled naturally by Rapier

      const ball = b1 ?? b2;
      if (!ball) return;
      const otherHandle = b1 ? h2 : h1;
      const meta = this.colliderMeta.get(otherHandle);
      if (!meta) return;

      if (meta.kind === 'flipper') {
        const side: 'left' | 'right' = meta.id === 'flipper_left' ? 'left' : 'right';
        const touchSet = side === 'left' ? this.leftFlipperTouching : this.rightFlipperTouching;
        if (started) {
          touchSet.add(ball.id);
          this.handleFlipperShotTransfer(ball, side);
        } else {
          touchSet.delete(ball.id);
        }
        return;
      }

      if (!started) return;

      switch (meta.kind) {
        case 'bumper':
          this.handleBumperCollision(ball, meta.id);
          break;
        case 'slingshot':
          this.handleSlingshotCollision(ball, meta.id);
          break;
        case 'museum_wall':
          this.handleMuseumDropWallHit(ball);
          break;
        case 'standup_target':
          this.handleStandupTargetHit(meta.id, meta.bankId!);
          break;
      }
    });

    // Also impart aimed flipper velocity to balls ALREADY rolling in continuous contact on a resting flipper
    // the exact substep the player activates the solenoid upward sweep (preserves low-bounce cradling when held up)
    if (
      this.leftFlipperPressed &&
      this.leftFlipperTouching.size > 0 &&
      Math.abs(this.leftFlipperAngle - BATMAN_TABLE.flippers.left.activeAngle) >= 0.04
    ) {
      for (const ballId of this.leftFlipperTouching) {
        const ball = this.balls.find((b) => b.id === ballId && b.layer === 'playfield');
        if (ball) this.handleFlipperShotTransfer(ball, 'left');
      }
    }
    if (
      this.rightFlipperPressed &&
      this.rightFlipperTouching.size > 0 &&
      Math.abs(this.rightFlipperAngle - BATMAN_TABLE.flippers.right.activeAngle) >= 0.04
    ) {
      for (const ballId of this.rightFlipperTouching) {
        const ball = this.balls.find((b) => b.id === ballId && b.layer === 'playfield');
        if (ball) this.handleFlipperShotTransfer(ball, 'right');
      }
    }
  }

  private handleFlipperShotTransfer(ball: BallRuntime, side: 'left' | 'right'): void {
    const isPressed = side === 'left' ? this.leftFlipperPressed : this.rightFlipperPressed;
    if (!isPressed) return;

    const def = side === 'left' ? BATMAN_TABLE.flippers.left : BATMAN_TABLE.flippers.right;
    const curAngle = side === 'left' ? this.leftFlipperAngle : this.rightFlipperAngle;
    if (Math.abs(curAngle - def.activeAngle) < 0.04) return;

    const cooldownKey = `flipper_${side}_${ball.id}`;
    if (this.hitCooldowns.has(cooldownKey)) return;
    this.hitCooldowns.set(cooldownKey, 0.055);

    applyAimedFlipperShotTransfer(
      ball.body,
      side,
      curAngle,
      def,
      this.preset.flipperKinematics,
      BATMAN_AIM_FAN,
    );
  }

  private handleBumperCollision(ball: BallRuntime, bumperId: string): void {
    if (this.tilted) return;
    const key = `${bumperId}_${ball.id}`;
    if (this.hitCooldowns.has(key)) return;
    const def = BATMAN_TABLE.turboBumpers.find((b) => b.id === bumperId);
    if (!def) return;

    this.hitCooldowns.set(key, 0.065);
    this.skillShotActive = false;

    const cfg = this.preset.surfaceMaterials.popBumper;
    const pos = ball.body.translation();
    const dx = pos.x - def.x;
    const dy = pos.y - def.y;
    const dist = Math.hypot(dx, dy) || 1;
    const baseNx = dx / dist;
    const baseNy = dy / dist;

    const jitter = sampleBoundedDeflectionRad(this.rng, cfg.jitterDegMin, cfg.jitterDegMax);
    const cosJ = Math.cos(jitter);
    const sinJ = Math.sin(jitter);
    const nx = baseNx * cosJ - baseNy * sinJ;
    const ny = baseNx * sinJ + baseNy * cosJ;

    const mult = computeRapidKickerMultiplier(
      this.rng,
      this.simTimeSec,
      this.kickerChainState,
      cfg,
    );
    const exitSpeed = Math.min(this.preset.velocityCap.maxBumperExitSpeed, cfg.kickSpeed * mult);

    ball.body.setLinvel({ x: nx * exitSpeed, y: ny * exitSpeed }, true);
    this.flashIntensity[bumperId] = 1.0;

    const isSuper = this.superTurbosTimerSec > 0;
    const fastBonus = this.fastMoneyTimerSec > 0 ? 50_000 : 0;
    const points = (isSuper ? def.superPoints : def.points) + fastBonus;
    this.endOfBallBaseBonus += 5_000;

    if (this.multiballStage === 'three_ball') {
      this.museumJackpotValue = Math.min(10_000_000, this.museumJackpotValue + 100_000);
    }

    this.pendingEvents.push({
      type: 'bumper_hit',
      id: bumperId,
      x: def.x,
      y: def.y,
      points,
      isSuper,
    });
  }

  private handleSlingshotCollision(ball: BallRuntime, slingId: string): void {
    if (this.tilted) return;
    const key = `${slingId}_${ball.id}`;
    if (this.hitCooldowns.has(key)) return;
    const def = BATMAN_TABLE.slingshots.find((s) => s.id === slingId);
    if (!def) return;

    this.hitCooldowns.set(key, 0.085);

    const cfg = this.preset.surfaceMaterials.slingshotActive;
    const jitter = sampleBoundedDeflectionRad(this.rng, cfg.jitterDegMin, cfg.jitterDegMax);
    const cosJ = Math.cos(jitter);
    const sinJ = Math.sin(jitter);
    const nx = def.kickNormal.x * cosJ - def.kickNormal.y * sinJ;
    const ny = def.kickNormal.x * sinJ + def.kickNormal.y * cosJ;

    const mult = computeRapidKickerMultiplier(
      this.rng,
      this.simTimeSec,
      this.kickerChainState,
      cfg,
    );
    const kickSpeed = Math.min(this.preset.velocityCap.maxBumperExitSpeed, cfg.kickSpeed * mult);
    const vel = ball.body.linvel();
    const tx = -def.kickNormal.y;
    const ty = def.kickNormal.x;
    const tangentCarry = Math.max(-0.22, Math.min(0.22, (vel.x * tx + vel.y * ty) * 0.16));

    ball.body.setLinvel(
      {
        x: nx * kickSpeed + tx * tangentCarry,
        y: Math.min(-0.45, ny * kickSpeed + ty * tangentCarry),
      },
      true,
    );
    this.flashIntensity[slingId] = 1.0;

    const points = def.points + (this.fastMoneyTimerSec > 0 ? 50_000 : 0);
    this.endOfBallBaseBonus += 2_500;
    const vCenterX = (def.vertices[0].x + def.vertices[2].x) * 0.5;
    const vCenterY = (def.vertices[0].y + def.vertices[2].y) * 0.5;

    this.pendingEvents.push({
      type: 'slingshot_hit',
      id: slingId,
      x: vCenterX,
      y: vCenterY,
      points,
    });
  }

  private handleMuseumDropWallHit(ball: BallRuntime): void {
    if (this.tilted || this.museumWallDown) return;
    const key = `museum_wall_${ball.id}`;
    if (this.hitCooldowns.has(key)) return;
    this.hitCooldowns.set(key, 0.18);

    const dw = BATMAN_TABLE.flugelheimMuseum.dropWall;
    this.flashIntensity['museum'] = 1.0;

    // Gentle safe kick away from the angled wall so balls never stall on the drop wall
    const vel = ball.body.linvel();
    if (Math.hypot(vel.x, vel.y) < 0.55) {
      ball.body.setLinvel({ x: -0.45, y: 0.58 }, true);
    }

    this.spotBatmanLetter(dw.x, dw.y);
  }

  private spotBatmanLetter(x: number, y: number): void {
    if (this.museumWallDown) return;
    if (this.batmanLettersLit < 6) {
      const idx = this.batmanLettersLit;
      this.batmanLettersLit += 1;
      const letter = BATMAN_LETTERS[idx];
      const points = 100_000 + (this.fastMoneyTimerSec > 0 ? 75_000 : 0);
      this.endOfBallBaseBonus += 15_000;
      this.pendingEvents.push({
        type: 'museum_letter_hit',
        letterIndex: idx,
        letter,
        points,
        x,
        y,
      });

      if (this.batmanLettersLit >= 6) {
        this.museumWallDown = true;
        this.museumWallResetPending = false;
        this.museumWallCollider.setEnabled(false);
        this.pendingEvents.push({ type: 'museum_wall_dropped' });
      }
    }
  }

  private handleStandupTargetHit(targetId: string, bankId: string): void {
    if (this.tilted || this.hitCooldowns.has(targetId)) return;
    this.hitCooldowns.set(targetId, 0.16);

    const bank = BATMAN_TABLE.standupBanks.find((b) => b.id === bankId);
    const target = bank?.targets.find((t) => t.id === targetId);
    if (!bank || !target) return;

    this.standupLit[targetId] = true;
    this.flashIntensity[targetId] = 1.0;
    const points = target.points + (this.fastMoneyTimerSec > 0 ? 75_000 : 0);
    this.endOfBallBaseBonus += 10_000;
    if (this.multiballStage === 'three_ball') {
      this.museumJackpotValue = Math.min(10_000_000, this.museumJackpotValue + 150_000);
    }

    this.pendingEvents.push({
      type: 'standup_hit',
      bankId,
      id: targetId,
      points,
      x: target.x,
      y: target.y,
    });

    if (bank.targets.every((t) => this.standupLit[t.id])) {
      for (const t of bank.targets) {
        this.standupLit[t.id] = false;
        this.flashIntensity[t.id] = 1.0;
      }
      this.pendingEvents.push({
        type: 'standup_bank_cleared',
        bankId,
        points: bank.clearBonus,
        callout: `${bank.name} ${(bank.clearBonus / 1_000_000).toFixed(0)}M!`,
      });
    }
  }

  private clampBallVelocity(ball: BallRuntime): void {
    const vel = ball.body.linvel();
    const speed = Math.hypot(vel.x, vel.y);
    if (speed > this.preset.velocityCap.maxBallSpeed) {
      const scale = this.preset.velocityCap.maxBallSpeed / speed;
      ball.body.setLinvel({ x: vel.x * scale, y: vel.y * scale }, true);
    }
  }

  private isEjectPointClear(x: number, y: number, excludeBallId: number): boolean {
    const minClear = BATMAN_TABLE.ballRadius * 2.4;
    for (const other of this.balls) {
      if (other.id === excludeBallId) continue;
      if (other.layer !== 'playfield' || other.inShooterLane) continue;
      const p = other.body.translation();
      if (Math.hypot(p.x - x, p.y - y) < minClear) {
        return false;
      }
    }
    return true;
  }

  private updateBallStateAndLayers(ball: BallRuntime, dt: number): void {
    // 1. Kinematic Batcave Diverter Return Wireform
    if (ball.layer === 'batcave_return') {
      const pts =
        ball.returnPath === 'left' ? this.batcaveLeftReturnPts : this.batcaveRightReturnPts;
      ball.returnProgress += dt * 1.18; // ~0.85s smooth sweep into left or right inlane
      const t = Math.min(1, ball.returnProgress);
      const sample = interpolateRampSample(pts, t);
      ball.height = sample.height;
      ball.body.setTranslation({ x: sample.x, y: sample.y }, true);
      ball.body.setLinvel({ x: 0, y: 0 }, true);

      if (t >= 1) {
        const drop =
          ball.returnPath === 'left'
            ? BATMAN_TABLE.batcaveRamp.leftExitDrop
            : BATMAN_TABLE.batcaveRamp.rightExitDrop;
        ball.layer = 'playfield';
        ball.height = 0;
        ball.vz = 0;
        ball.rampCooldown = 0.45;
        ball.collider.setEnabled(true);
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
        ball.body.setEnabled(true);
        ball.body.setTranslation({ x: drop.x, y: drop.y }, true);
        ball.body.setLinvel({ x: drop.vx, y: drop.vy }, true);
      }
      return;
    }

    // 2. Under-Playfield Subway Track (from Joker Eye/Mouth -> Left Eject Scoop)
    if (ball.layer === 'subway') {
      const sub = BATMAN_TABLE.jokerRamp.subwayTrack;
      ball.subwayProgress += dt / sub.durationSec;
      const t = Math.min(1, ball.subwayProgress);
      const x = ball.subwayStartX + (sub.exitX - ball.subwayStartX) * t;
      const y = ball.subwayStartY + (sub.exitY - ball.subwayStartY) * t;
      ball.height = sub.depthY * Math.sin(Math.PI * t);
      ball.body.setTranslation({ x, y }, true);

      if (t >= 1) {
        // Stagger simultaneous multiball subway exits so two balls never materialize overlapping
        if (!this.isEjectPointClear(sub.exitX, sub.exitY, ball.id)) {
          ball.subwayProgress = 0.99;
          return;
        }
        ball.layer = 'playfield';
        ball.height = 0;
        ball.vz = 0;
        ball.rampCooldown = 0.55;
        ball.scoopCooldown = 0.7;
        ball.body.setEnabled(true);
        ball.collider.setEnabled(true);
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
        ball.body.setTranslation({ x: sub.exitX, y: sub.exitY }, true);
        const jitter = (this.rng() * 2 - 1) * 0.04;
        ball.body.setLinvel(
          { x: sub.ejectVelocity.x + jitter, y: sub.ejectVelocity.y },
          true,
        );
        this.pendingEvents.push({ type: 'subway_eject', x: sub.exitX, y: sub.exitY });
      }
      return;
    }

    // 3. Left Mystery Scoop Hold
    if (ball.layer === 'mystery_hold') {
      ball.holdTimerSec -= dt;
      ball.body.setTranslation({ x: ball.holdX, y: ball.holdY }, true);
      if (ball.holdTimerSec <= 0) {
        const scoop = BATMAN_TABLE.mysteryScoop;
        const ejectX = scoop.x + 0.014;
        const ejectY = scoop.y + 0.012;
        if (!this.isEjectPointClear(ejectX, ejectY, ball.id)) {
          ball.holdTimerSec = 0.16;
          return;
        }
        ball.layer = 'playfield';
        ball.height = 0;
        ball.scoopCooldown = 0.85;
        ball.body.setEnabled(true);
        ball.collider.setEnabled(true);
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
        ball.body.setTranslation({ x: ejectX, y: ejectY }, true);
        const jitter = (this.rng() * 2 - 1) * 0.04;
        ball.body.setLinvel(
          { x: scoop.ejectVelocity.x + jitter, y: scoop.ejectVelocity.y },
          true,
        );
      }
      return;
    }

    // 4. Flugelheim Museum Vault Hold (staged lock or staggered multiball release)
    if (ball.layer === 'museum_lock') {
      ball.body.setTranslation({ x: ball.holdX, y: ball.holdY }, true);
      if (ball.holdTimerSec > 0) {
        ball.holdTimerSec -= dt;
        if (ball.holdTimerSec <= 0) {
          this.ejectBallFromMuseum(ball);
        }
      }
      return;
    }

    // Active Rapier-simulated layers ('playfield', 'batcave_ramp', 'joker_ramp')
    this.clampBallVelocity(ball);
    const pos = ball.body.translation();
    const vel = ball.body.linvel();

    // Axis Chemical Shooter Ramp height & One-Way Exit Gate
    if (ball.inShooterLane) {
      const axis = BATMAN_TABLE.axisChemicalRamp;
      if (pos.x > BATMAN_TABLE.shooterDividerX && pos.y < axis.startY) {
        const progress = Math.max(0, Math.min(1, (axis.startY - pos.y) / (axis.startY - axis.peakY)));
        ball.height = progress * axis.maxHeight;
      } else {
        ball.height = 0;
      }

      if (pos.x < 0.152) {
        ball.inShooterLane = false;
        ball.settledOnPlunger = false;
        ball.autoLaunched = false;
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
        this.skillShotUsedThisBall = true;
        // Activate brief one-time SHOOT AGAIN ball-save on initial ball launch only (disabled if tilted)
        if (
          !this.tilted &&
          !this.shootAgainUsedThisBall &&
          this.balls.length === 1 &&
          this.shootAgainTimerSec === 0 &&
          this.multiballStage === 'none'
        ) {
          this.shootAgainTimerSec = 4.0;
          this.shootAgainUsedThisBall = true;
        }
      }
      return;
    }

    // Smoothly settle ball elevation back onto playfield when exiting raised Axis Chemical shooter ramp
    if (ball.layer === 'playfield' && ball.height > 0) {
      ball.vz -= this.preset.gravity.verticalDropZ * dt;
      ball.height += ball.vz * dt;
      if (ball.height <= 0) {
        ball.height = 0;
        ball.vz = 0;
      }
    }

    // Elevated Batcave Center Ramp
    if (ball.layer === 'batcave_ramp') {
      const ramp = BATMAN_TABLE.batcaveRamp;
      const climbT = Math.max(0, Math.min(1, (-0.048 - pos.y) / (-0.048 - -0.265)));
      ball.height = climbT * 0.068;

      // Reached crest -> Award Batcave Ramp Value & enter Working Diverter Return!
      if (pos.y <= ramp.crestSensor.y) {
        this.completeBatcaveRamp(ball);
        return;
      }

      // Weak shot rolled back down to playfield cleanly
      if (pos.y > ramp.fallbackExitY && vel.y > 0.04) {
        ball.layer = 'playfield';
        ball.height = 0;
        ball.rampCooldown = 0.28;
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
      }
      return;
    }

    // Elevated Joker Jump Skee-Ball Ramp
    if (ball.layer === 'joker_ramp') {
      const joker = BATMAN_TABLE.jokerRamp;
      const corridor = BATMAN_TABLE.jokerRampCorridor;
      const climbT = Math.max(0, Math.min(1, (-0.082 - pos.y) / (-0.082 - -0.415)));
      ball.height = climbT * 0.066;

      // Safety fallback if a glancing impact ever pushes outside corridor bounds
      if (Math.abs(pos.x - corridor.cx) > joker.trackHalfWidth + corridor.mouthFlare + 0.01) {
        ball.layer = 'playfield';
        ball.height = 0;
        ball.rampCooldown = 0.35;
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
        return;
      }

      // Skee-ball physical target holes: Left Eye, Right Eye, Mouth!
      const { leftEye, rightEye, mouth } = joker.holes;
      if (Math.hypot(pos.x - leftEye.x, pos.y - leftEye.y) <= leftEye.radius) {
        this.enterJokerHole(ball, 'leftEye', leftEye.x, leftEye.y);
        return;
      }
      if (Math.hypot(pos.x - rightEye.x, pos.y - rightEye.y) <= rightEye.radius) {
        this.enterJokerHole(ball, 'rightEye', rightEye.x, rightEye.y);
        return;
      }
      // Mouth captures medium-speed shots OR balls descending from upper face (hard shots soar to Eyes!)
      const nearMouth = Math.hypot(pos.x - mouth.x, pos.y - mouth.y) <= mouth.radius;
      if (nearMouth && vel.y > -1.16) {
        this.enterJokerHole(ball, 'mouth', mouth.x, mouth.y);
        return;
      }

      // If ball slows near the upper Joker cowl (y < -0.34), gently funnel into nearest Eye (zero stalling!)
      if (pos.y < -0.345 && Math.hypot(vel.x, vel.y) < 0.22) {
        const holeKey = pos.x < corridor.cx ? 'leftEye' : 'rightEye';
        const h = holeKey === 'leftEye' ? leftEye : rightEye;
        this.enterJokerHole(ball, holeKey, h.x, h.y);
        return;
      }

      // Weak shot rolled cleanly back down to playfield
      if (pos.y > joker.fallbackExitY && vel.y > 0.04) {
        ball.layer = 'playfield';
        ball.height = 0;
        ball.rampCooldown = 0.28;
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
      }
      return;
    }

    // Playfield Layer Sensors: Rollovers, Ramp Entries, Flugelheim Museum Lock, Left Mystery Scoop
    this.updateRollovers(ball, pos);

    // Check Batcave Center Ramp Entry
    if (ball.rampCooldown <= 0) {
      const bc = BATMAN_TABLE.batcaveRamp;
      const distBc = Math.hypot(pos.x - bc.entrySensor.x, pos.y - bc.entrySensor.y);
      if (distBc <= bc.entrySensor.radius && vel.y < -bc.entryMinUpwardSpeed) {
        ball.layer = 'batcave_ramp';
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_BATCAVE);
        // Preserve real upward kinetic momentum so crisp flipper shots crest cleanly
        // while truly weak shots (< ~0.55 m/s) roll smoothly back down to the playfield!
        const speed = Math.hypot(vel.x, vel.y);
        ball.body.setLinvel({ x: (bc.entrySensor.x - pos.x) * 2.4, y: -speed }, true);
        if (!this.tilted) {
          this.flashIntensity['batcave'] = 1.0;
          this.pendingEvents.push({ type: 'batcave_ramp_entered' });
        }
        return;
      }

      // Check Joker Jump Skee-Ball Ramp Entry
      const jk = BATMAN_TABLE.jokerRamp;
      const corridor = BATMAN_TABLE.jokerRampCorridor;
      const distJk = Math.hypot(pos.x - jk.entrySensor.x, pos.y - jk.entrySensor.y);
      if (distJk <= jk.entrySensor.radius && vel.y < -jk.entryMinUpwardSpeed) {
        // Clamp ball X strictly inside the flared mouth clearance before enabling GROUP_JOKER_RAMP
        // so glancing flipper shots never embed inside the left/right guide rails or escape off-table!
        const maxSafeHalfX = Math.max(
          0.008,
          jk.trackHalfWidth + corridor.mouthFlare - BATMAN_TABLE.ballRadius - jk.railThickness - 0.002,
        );
        const clampedX = Math.max(
          corridor.cx - maxSafeHalfX,
          Math.min(corridor.cx + maxSafeHalfX, pos.x),
        );
        if (clampedX !== pos.x) {
          ball.body.setTranslation({ x: clampedX, y: pos.y }, true);
        }
        ball.layer = 'joker_ramp';
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_JOKER);
        // Preserve real momentum for skee-ball depth control (weak rollback, medium Mouth, fast Left/Right Eye)
        const speed = Math.hypot(vel.x, vel.y);
        // Align skee-ball lateral trajectory from mouth entry offset + subtle approach English
        // so real right-flipper shots can cleanly aim Left Eye, Mouth, AND Right Eye!
        const entryOffset = clampedX - jk.entrySensor.x;
        const lateral = Math.max(-0.18, Math.min(0.18, entryOffset * 10.0 + vel.x * 0.05));
        ball.body.setLinvel({ x: lateral, y: -speed }, true);
        if (!this.tilted) {
          this.flashIntensity['joker'] = 1.0;
          this.pendingEvents.push({ type: 'joker_ramp_entered' });
        }
        return;
      }
    }

    // Check Open Flugelheim Museum Lock Pocket (blocked while vault drop wall is pending reset!)
    if (this.museumWallDown && !this.museumWallResetPending && ball.museumCooldown <= 0) {
      const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
      if (Math.hypot(pos.x - lock.x, pos.y - lock.y) <= lock.radius) {
        this.handleMuseumLockEntered(ball);
        return;
      }
    }

    // Check Left Mystery Scoop
    if (ball.scoopCooldown <= 0) {
      const scoop = BATMAN_TABLE.mysteryScoop;
      if (Math.hypot(pos.x - scoop.x, pos.y - scoop.y) <= scoop.radius) {
        this.handleMysteryScoopEntered(ball);
      }
    }
  }

  private completeBatcaveRamp(ball: BallRuntime): void {
    // Working Diverter toggles cleanly left <-> right on consecutive shots!
    const chosenSide = this.diverterSide;
    this.diverterSide = this.diverterSide === 'left' ? 'right' : 'left';

    ball.layer = 'batcave_return';
    ball.returnPath = chosenSide;
    ball.returnProgress = 0;
    ball.body.setEnabled(false);
    ball.collider.setEnabled(false);
    if (this.tilted) return;
    this.flashIntensity['batcave'] = 1.0;
    this.endOfBallBaseBonus += 30_000;

    // Determine faithful 1991 Batcave Ramp Award!
    if (this.museumJackpotLit && this.multiballStage === 'three_ball') {
      const pts = this.museumJackpotValue;
      this.museumJackpotLit = false;
      this.victoryLapLit = true;
      this.museumJackpotValue = 2_000_000;
      this.pendingEvents.push({
        type: 'batcave_ramp_completed',
        award: 'MUSEUM_JACKPOT',
        points: pts,
        diverterSide: chosenSide,
        callout: `JACKPOT ${(pts / 1_000_000).toFixed(1)}M!`,
      });
      return;
    }

    if (this.victoryLapLit && this.multiballStage !== 'none') {
      const pts = 1_500_000;
      this.pendingEvents.push({
        type: 'batcave_ramp_completed',
        award: 'VICTORY_LAP',
        points: pts,
        diverterSide: chosenSide,
        callout: 'VICTORY LAP 1.5M!',
      });
      return;
    }

    if (this.millionPlusTimerSec > 0) {
      this.millionPlusChain += 1;
      this.millionPlusTimerSec = 18.0;
      const pts = this.millionPlusChain * 1_000_000;
      this.pendingEvents.push({
        type: 'batcave_ramp_completed',
        award: 'MILLION_PLUS_CHAIN',
        points: pts,
        diverterSide: chosenSide,
        callout: `${this.millionPlusChain} MILLION PLUS!`,
      });
      return;
    }

    const rampVal = BATMAN_RAMP_VALUE_ORDER[this.currentRampValueIndex];
    this.currentRampValueIndex = (this.currentRampValueIndex + 1) % BATMAN_RAMP_VALUE_ORDER.length;

    let points = 250_000;
    let callout = 'BATCAVE!';

    switch (rampVal) {
      case '1_MILLION':
        points = 1_000_000;
        callout = '1 MILLION!';
        break;
      case 'SUPER_TURBOS':
        this.superTurbosTimerSec = 25.0;
        points = 250_000;
        callout = '100K SUPER TURBOS!';
        break;
      case 'FAST_MONEY':
        this.fastMoneyTimerSec = 20.0;
        points = 250_000;
        callout = 'FAST MONEY!';
        break;
      case 'MILLION_PLUS':
        this.millionPlusTimerSec = 18.0;
        this.millionPlusChain = 1;
        points = 1_000_000;
        callout = '1 MILLION PLUS!';
        break;
      case 'MAX_MULTIPLIER':
        this.bonusMultiplier = 6;
        points = 500_000;
        callout = 'MAX BONUS 6X!';
        break;
      case 'INSTANT_2_BALL':
        points = 500_000;
        callout = 'INSTANT 2-BALL!';
        if (this.balls.length + this.autoLaunchQueue.length < 2) {
          if (this.multiballStage === 'none') {
            this.multiballStage = 'two_ball';
            this.museumWallResetPending = false;
          }
          this.queueAutoLaunchBall(0.25);
          this.pendingEvents.push({
            type: 'multiball_started',
            stage: 'two_ball',
            source: 'instant_2_ball',
          });
        }
        break;
    }

    this.pendingEvents.push({
      type: 'batcave_ramp_completed',
      award: rampVal,
      points,
      diverterSide: chosenSide,
      callout,
    });
  }

  private enterJokerHole(
    ball: BallRuntime,
    hole: 'leftEye' | 'rightEye' | 'mouth',
    hx: number,
    hy: number,
  ): void {
    // Drop cleanly into dedicated under-playfield subway layer!
    ball.layer = 'subway';
    ball.subwayStartX = hx;
    ball.subwayStartY = hy;
    ball.subwayProgress = 0;
    ball.body.setEnabled(false);
    ball.collider.setEnabled(false);
    if (this.tilted) return;
    this.flashIntensity['joker'] = 1.0;
    this.endOfBallBaseBonus += 40_000;

    const holes = BATMAN_TABLE.jokerRamp.holes;
    let points = 0;
    let litMouthPayout = false;
    let shootJokerStarted = false;
    let callout = 'SHOOT JOKER!';

    if (hole === 'leftEye') {
      this.jokerLeftEyeLit = true;
      points = holes.leftEye.points;
      callout = 'LEFT EYE 2M!';
    } else if (hole === 'rightEye') {
      this.jokerRightEyeLit = true;
      points = holes.rightEye.points;
      callout = 'RIGHT EYE 2M!';
    } else {
      if (this.jokerMouthLit || this.shootJokerTimerSec > 0) {
        points = holes.mouth.litPoints;
        litMouthPayout = true;
        shootJokerStarted = this.shootJokerTimerSec <= 0;
        this.shootJokerTimerSec = 20.0;
        this.jokerLeftEyeLit = false;
        this.jokerRightEyeLit = false;
        this.jokerMouthLit = false;
        callout = 'SHOOT JOKER 4M!';
      } else {
        points = holes.mouth.unlitPoints;
        callout = 'JOKER MOUTH 500K!';
      }
    }

    if (this.jokerLeftEyeLit && this.jokerRightEyeLit) {
      this.jokerMouthLit = true;
      callout = 'MOUTH LIT 4M!';
    }

    this.pendingEvents.push({
      type: 'joker_hole_hit',
      hole,
      points,
      litMouthPayout,
      shootJokerStarted,
      callout,
    });
  }

  private handleMuseumLockEntered(ball: BallRuntime): void {
    const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
    ball.layer = 'museum_lock';
    ball.holdX = lock.x;
    ball.holdY = lock.y;
    ball.body.setEnabled(false);
    ball.collider.setEnabled(false);

    if (this.tilted) {
      // Eject cleanly on tilt so ball never stays stranded inside the vault
      ball.holdTimerSec = 0.25;
      return;
    }

    this.flashIntensity['museum'] = 1.0;

    // Stage 1: Single-ball -> Lock ball briefly, launch Ball #2, kick off 2-Ball Multiball!
    if (this.multiballStage === 'none') {
      this.multiballStage = 'two_ball';
      this.museumWallResetPending = false;
      ball.holdTimerSec = 0.65;
      this.queueAutoLaunchBall(0.2);
      this.pendingEvents.push({ type: 'museum_lock_staged', lockCount: 1 });
      this.pendingEvents.push({
        type: 'multiball_started',
        stage: 'two_ball',
        source: 'museum',
      });
      return;
    }

    // Stage 2: During 2-Ball -> Locking BOTH balls kicks off full 3-Ball Museum Multiball!
    if (this.multiballStage === 'two_ball') {
      const lockedBalls = this.balls.filter((b) => b.layer === 'museum_lock');
      if (lockedBalls.length < 2) {
        // First ball locked in Museum vault; waits safely until 2nd ball enters (or safety releases if 2nd drains)
        ball.holdTimerSec = -1; // held indefinitely until 2nd lock or safety release
        this.pendingEvents.push({ type: 'museum_lock_staged', lockCount: 1 });
      } else {
        // BOTH balls locked inside Flugelheim Museum -> 3-BALL MUSEUM MULTIBALL!
        this.multiballStage = 'three_ball';
        this.museumWallResetPending = false;
        this.museumJackpotLit = true;
        this.victoryLapLit = false;
        this.museumJackpotValue = Math.max(2_000_000, this.museumJackpotValue);
        lockedBalls.forEach((lb, idx) => {
          lb.holdTimerSec = 0.45 + idx * 0.42; // Staggered safe ejection!
        });
        this.queueAutoLaunchBall(0.35);
        this.pendingEvents.push({ type: 'museum_lock_staged', lockCount: 2 });
        this.pendingEvents.push({
          type: 'multiball_started',
          stage: 'three_ball',
          source: 'museum',
        });
      }
      return;
    }

    // Already in 3-Ball Museum Multiball: brief celebratory hold + jackpot boost + clean eject
    this.museumJackpotValue = Math.min(10_000_000, this.museumJackpotValue + 500_000);
    ball.holdTimerSec = 0.45;
  }

  private ejectBallFromMuseum(ball: BallRuntime): void {
    const museum = BATMAN_TABLE.flugelheimMuseum;
    const ejectOffset = BATMAN_TABLE.museumEjectOffset;
    const ejectX = museum.dropWall.x + ejectOffset.x;
    const ejectY = museum.dropWall.y + ejectOffset.y;
    if (!this.isEjectPointClear(ejectX, ejectY, ball.id)) {
      ball.holdTimerSec = 0.18;
      return;
    }
    ball.layer = 'playfield';
    ball.height = 0;
    ball.museumCooldown = 1.1;
    ball.body.setEnabled(true);
    ball.collider.setEnabled(true);
    ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
    ball.body.setTranslation({ x: ejectX, y: ejectY }, true);
    const jitter = (this.rng() * 2 - 1) * 0.06;
    ball.body.setLinvel(
      { x: museum.ejectVelocity.x + jitter, y: museum.ejectVelocity.y },
      true,
    );
  }

  private ensureMuseumVaultSafety(): void {
    // Never allow all live balls to be stuck waiting in Museum vault (or held indefinitely while tilted)
    const lockedBalls = this.balls.filter((b) => b.layer === 'museum_lock' && b.holdTimerSec < 0);
    if (lockedBalls.length === 0) return;

    const freeBalls = this.balls.filter((b) => b.layer !== 'museum_lock');
    if (this.tilted || (freeBalls.length === 0 && this.autoLaunchQueue.length === 0)) {
      lockedBalls.forEach((lb, idx) => {
        lb.holdTimerSec = 0.25 + idx * 0.35;
      });
    }
  }

  private handleMysteryScoopEntered(ball: BallRuntime): void {
    const scoop = BATMAN_TABLE.mysteryScoop;
    ball.layer = 'mystery_hold';
    ball.holdX = scoop.x;
    ball.holdY = scoop.y;
    ball.holdTimerSec = this.tilted ? 0.25 : scoop.holdSec;
    ball.body.setEnabled(false);
    ball.collider.setEnabled(false);
    if (this.tilted) return;
    this.flashIntensity['mystery'] = 1.0;

    const mode = this.mysteryCycleIndex % 4;
    this.mysteryCycleIndex += 1;

    if (mode === 0) {
      this.pendingEvents.push({
        type: 'mystery_award',
        award: 'MYSTERY_SCORE',
        points: 750_000,
        doubleScore: false,
        callout: 'MYSTERY 750K!',
      });
    } else if (mode === 1) {
      this.pendingEvents.push({
        type: 'mystery_award',
        award: 'DOUBLE_SCORE',
        points: 0,
        doubleScore: true,
        callout: 'DOUBLE SCORE!',
      });
    } else if (mode === 2) {
      // Advance/toggle Batcave Ramp Value to a high-value award
      this.currentRampValueIndex = (this.currentRampValueIndex + 1) % BATMAN_RAMP_VALUE_ORDER.length;
      const nextVal = BATMAN_RAMP_VALUE_ORDER[this.currentRampValueIndex];
      const label =
        BATMAN_TABLE.inserts.rampValues.find((r) => r.id === nextVal)?.label ?? 'RAMP LIT';
      this.pendingEvents.push({
        type: 'mystery_award',
        award: 'SPOT_RAMP_VALUE',
        points: 250_000,
        doubleScore: false,
        callout: `RAMP: ${label}!`,
      });
    } else {
      // Spot 2 letters toward B-A-T-M-A-N Museum lock!
      this.spotBatmanLetter(scoop.x, scoop.y);
      this.spotBatmanLetter(scoop.x, scoop.y);
      this.pendingEvents.push({
        type: 'mystery_award',
        award: 'SPOT_BATMAN',
        points: 300_000,
        doubleScore: false,
        callout: 'SPOT 2 LETTERS!',
      });
    }
  }

  private updateRollovers(ball: BallRuntime, pos: Vec2): void {
    if (this.tilted) return;
    for (const lane of BATMAN_TABLE.rolloverLanes) {
      const inside = Math.hypot(pos.x - lane.x, pos.y - lane.y) <= lane.radius;
      const wasInside = ball.rolloverInside.has(lane.id);

      if (inside && !wasInside) {
        ball.rolloverInside.add(lane.id);
        this.flashIntensity[lane.id] = 1.0;

        if (lane.group === 'top') {
          const laneIdx = TOP_LANE_IDS.indexOf(lane.id as (typeof TOP_LANE_IDS)[number]);

          // Check Axis Chemical Skill Shot!
          if (this.skillShotActive && laneIdx === this.skillShotLaneIndex) {
            this.skillShotActive = false;
            const skillCfg = BATMAN_TABLE.axisChemicalRamp.skillShotLanes.find(
              (s) => s.laneId === lane.id,
            );
            const skillPts = skillCfg?.points ?? 500_000;
            this.pendingEvents.push({
              type: 'skill_shot_awarded',
              laneId: lane.id,
              points: skillPts,
            });
          } else {
            this.skillShotActive = false;
          }

          this.rolloverLit[lane.id] = true;
          this.pendingEvents.push({
            type: 'rollover_hit',
            id: lane.id,
            group: 'top',
            points: lane.points + (this.fastMoneyTimerSec > 0 ? 50_000 : 0),
          });

          if (TOP_LANE_IDS.every((id) => this.rolloverLit[id]) && this.topLanesResetTimerSec === null) {
            this.topLanesResetTimerSec = 0.7;
            if (this.bonusMultiplier < 2) this.bonusMultiplier = 2;
            else if (this.bonusMultiplier < 4) this.bonusMultiplier = 4;
            else this.bonusMultiplier = 6;

            this.pendingEvents.push({
              type: 'top_lanes_cleared',
              bonusMultiplier: this.bonusMultiplier,
              points: 150_000 * this.bonusMultiplier,
            });
          }
        } else {
          this.pendingEvents.push({
            type: 'rollover_hit',
            id: lane.id,
            group: lane.group as 'inlane' | 'outlane',
            points: lane.points + (this.fastMoneyTimerSec > 0 ? 50_000 : 0),
          });
        }
      } else if (!inside && wasInside) {
        ball.rolloverInside.delete(lane.id);
      }
    }
  }

  private isBallBeingCradled(ball: BallRuntime, pos: Vec2): boolean {
    return isBallCradledOnFlipper(
      pos,
      ball.layer === 'playfield',
      this.leftFlipperPressed,
      this.rightFlipperPressed,
      BATMAN_TABLE.flippers,
      { pocketOffsetX: 0.032, pocketOffsetY: -0.015, radius: 0.068 },
    );
  }

  private updateAntiStuckWatchdog(ball: BallRuntime, dt: number): void {
    // Only monitor free-rolling physics layers (exclude shooter lane, cradling, and timed holds/subways)
    const isMonitored =
      !ball.inShooterLane &&
      (ball.layer === 'playfield' || ball.layer === 'batcave_ramp' || ball.layer === 'joker_ramp');
    if (!isMonitored) {
      ball.watchdog.stagnantSec = 0;
      return;
    }

    const pos = ball.body.translation();
    const triggered = stepAntiStuckWatchdog(
      ball.watchdog,
      pos,
      dt,
      BATMAN_TABLE.ballRadius,
      true,
      this.isBallBeingCradled(ball, pos),
      { timeoutSec: 2.0, inclusiveTimeout: false },
    );
    if (triggered) {
      this.watchdogTriggers.push({
        x: Number(pos.x.toFixed(4)),
        y: Number(pos.y.toFixed(4)),
        layer: ball.layer === 'playfield' ? 'playfield' : 'ramp',
      });
      if (ball.layer !== 'playfield') {
        ball.layer = 'playfield';
        ball.height = 0;
        ball.collider.setCollisionGroups(GROUPS_BALL_ON_PLAYFIELD);
      }
      const inwardSign = pos.x < BATMAN_TABLE.playfieldCenterX ? 1 : -1;
      ball.body.setLinvel({ x: inwardSign * 0.58, y: 0.42 }, true);
      ball.watchdog.stagnantSec = 0;
    }
  }

  private checkBallDrain(index: number): void {
    const ball = this.balls[index];
    if (!ball || ball.inShooterLane || ball.layer !== 'playfield') return;
    const pos = ball.body.translation();
    if (pos.y <= BATMAN_TABLE.drainY) return;

    // Remove drained ball
    this.removeBallAtIndex(index);

    const remainingActive = this.balls.length + this.autoLaunchQueue.length;

    // Brief SHOOT AGAIN initial ball-save (disabled when tilted)!
    if (!this.tilted && remainingActive === 0 && this.shootAgainTimerSec > 0) {
      this.shootAgainTimerSec = 0;
      this.queueAutoLaunchBall(0.2);
      this.pendingEvents.push({ type: 'ball_saved' });
      return;
    }

    // If multiball dropped down to <= 1 ball, end multiball & safely schedule Museum wall reset (only if currently down!)
    if (remainingActive <= 1 && this.multiballStage !== 'none') {
      this.multiballStage = 'none';
      this.museumJackpotLit = false;
      this.victoryLapLit = false;
      if (this.museumWallDown) {
        this.museumWallResetPending = true;
      }
    }

    this.pendingEvents.push({
      type: 'ball_drained',
      remainingActiveBalls: remainingActive,
    });
  }

  public getSnapshot(): BatmanPhysicsSnapshot {
    const snap = this.snapshotContainer;
    const ballCount = this.disposed ? 0 : this.balls.length;
    while (this.ballSnapshotPool.length < ballCount) {
      this.ballSnapshotPool.push({
        id: 0,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        height: 0,
        layer: 'playfield',
        visible: true,
        inShooterLane: false,
        settledOnPlunger: false,
      });
    }

    this.activeBallSnapshots.length = ballCount;
    let museumLockedCount = 0;

    for (let i = 0; i < ballCount; i++) {
      const b = this.balls[i];
      const pos = b.body.translation();
      const vel = b.body.linvel();
      const slot = this.ballSnapshotPool[i];
      slot.id = b.id;
      slot.x = pos.x;
      slot.y = pos.y;
      slot.vx = vel.x;
      slot.vy = vel.y;
      slot.height = b.height;
      slot.layer = b.layer;
      slot.visible = b.layer !== 'subway' && b.layer !== 'museum_lock';
      slot.inShooterLane = b.inShooterLane;
      slot.settledOnPlunger = b.settledOnPlunger;
      this.activeBallSnapshots[i] = slot;

      if (b.layer === 'museum_lock') {
        museumLockedCount += 1;
      }
    }

    snap.activeBallCount = ballCount + (this.disposed ? 0 : this.autoLaunchQueue.length);
    snap.leftFlipperAngle = this.leftFlipperAngle;
    snap.rightFlipperAngle = this.rightFlipperAngle;
    snap.plungerOffset = this.plungerOffset;
    snap.plungerCharge = this.plungerCharge;
    snap.batmanLettersLit = this.batmanLettersLit;
    snap.museumWallDown = this.museumWallDown;
    snap.museumWallDropAmount = this.museumWallDropAmount;
    snap.museumLockedCount = museumLockedCount;
    snap.multiballStage = this.multiballStage;
    snap.museumJackpotLit = this.museumJackpotLit;
    snap.museumJackpotValue = this.museumJackpotValue;
    snap.victoryLapLit = this.victoryLapLit;
    snap.diverterSide = this.diverterSide;
    snap.currentRampValue = BATMAN_RAMP_VALUE_ORDER[this.currentRampValueIndex];
    snap.superTurbosTimerSec = this.superTurbosTimerSec;
    snap.fastMoneyTimerSec = this.fastMoneyTimerSec;
    snap.millionPlusTimerSec = this.millionPlusTimerSec;
    snap.millionPlusChain = this.millionPlusChain;
    snap.jokerLeftEyeLit = this.jokerLeftEyeLit;
    snap.jokerRightEyeLit = this.jokerRightEyeLit;
    snap.jokerMouthLit = this.jokerMouthLit;
    snap.shootJokerTimerSec = this.shootJokerTimerSec;
    snap.skillShotActive = this.skillShotActive;
    snap.skillShotLaneIndex = this.skillShotLaneIndex;
    snap.bonusMultiplier = this.bonusMultiplier;
    snap.endOfBallBaseBonus = this.endOfBallBaseBonus;
    snap.shootAgainTimerSec = this.shootAgainTimerSec;

    return snap;
  }
}
