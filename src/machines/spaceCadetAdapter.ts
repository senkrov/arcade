import { TABLE, type RolloverGroup, type StandupBankId } from '../config/tableLayout';
import {
  GameStateMachine,
  type GameSnapshot,
  type MachineState,
} from '../game/GameStateMachine';
import {
  HighScoreStore,
  type HighScoreEntry,
  type StorageLike,
} from '../game/HighScoreStore';
import {
  getMissionForRankAndSlot,
  type MissionLampTarget,
} from '../game/SpaceCadetMissions';
import { PinballPhysics } from '../physics/PinballPhysics';
import { SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS } from '../physics/spaceCadetDifficulty';
import type { PhysicsEvent, PhysicsSnapshot } from '../physics/types';
import { formatCompactPoints } from '../ui/HolographicHud';
import type {
  HolographicHudState,
  HudFeatureChip,
  HudFeatureChipTone,
  HudLeaderboardEntry,
  HudProgressPip,
  HudScoreFeedItem,
} from '../ui/holographicTypes';
import type { MachineManifest } from './registry';
import {
  clampLamp,
  computeProjectedRank,
  sq,
  srgbHexToLinearRgb,
  writeLamp,
  type HudBuildContext,
  type LinearRgb,
  type MachineLampSchema,
  type MachineRenderPayload,
  type PinballMachineAdapter,
} from './types';

export type { MachineLampSchema };

export const SPACE_CADET_HIGHSCORE_STORAGE_KEY = 'arcade_machine1_highscores_v2';

// Pre-computed linear RGB constants (zero per-frame allocations, zero Three.js dependency)
const BASE_COLOR_RGB: LinearRgb = [0, 0, 0];
// Authentic Windows Space Cadet 4-tier Bumper Upgrade palette: Blue -> Green -> Yellow -> Red
const SC_BUMPER_TIER_RGB: readonly LinearRgb[] = [
  srgbHexToLinearRgb(0x1d78ff), // Tier 0: Blue
  srgbHexToLinearRgb(0x18e85c), // Tier 1: Green
  srgbHexToLinearRgb(0xffe01a), // Tier 2: Yellow
  srgbHexToLinearRgb(0xff2438), // Tier 3: Red
];
const SC_OUTER_RING_RGB = srgbHexToLinearRgb(0x26b6ff); // 18 Blue Progress Lamps
const SC_INNER_RING_RGB = srgbHexToLinearRgb(0xff6a1a); // 9 Orange Rank Lamps
const SC_AMBER_RGB = srgbHexToLinearRgb(0xff9f1a);
const SC_YELLOW_RGB = srgbHexToLinearRgb(0xffe026);
const SC_CENTER_POST_GREEN_RGB = srgbHexToLinearRgb(0x18f058);
const SC_REDEPLOY_EMERALD_RGB = srgbHexToLinearRgb(0x12f078);
// Authentic Windows Space Cadet Wormholes: wormhole_1 = Red, wormhole_2 = Green, wormhole_3 = Yellow
const SC_WORMHOLE_PALETTE_RGB: readonly LinearRgb[] = [
  srgbHexToLinearRgb(0xff2644), // Red (top-right)
  srgbHexToLinearRgb(0x14f06c), // Green (top-left)
  srgbHexToLinearRgb(0xffd824), // Yellow (lower-right)
];
const SC_HYPERSPACE_RGB = srgbHexToLinearRgb(0x26b6ff);
const SC_BLACK_HOLE_RGB = srgbHexToLinearRgb(0xb43cff);
const SC_PURPLE_PATH_RGB = srgbHexToLinearRgb(0xc048ff);
const SC_GW_RED_RGB = srgbHexToLinearRgb(0xff182e);
const SC_GW_CRIMSON_HOT_RGB = srgbHexToLinearRgb(0xff4a36);
const SC_MISSION_RED_RGB = srgbHexToLinearRgb(0xff1c34);
const SC_RAMP_AMBER_GOLD_RGB = srgbHexToLinearRgb(0xffb41a);
const SC_GOLD_QUEUED_RGB = srgbHexToLinearRgb(0xffcf1a);
const SC_RAMP_CYAN_GREEN_RGB = srgbHexToLinearRgb(0x18f5c8);
const SC_STROBE_CYAN_WHITE_RGB = srgbHexToLinearRgb(0xd0ffff);
const SC_REFLEX_WHITE_YELLOW_RGB = srgbHexToLinearRgb(0xfff4a8);
const SC_MULT_LADDER_RGB = srgbHexToLinearRgb(0xffa21a);
const SC_BOOSTER_LADDER_RGB = srgbHexToLinearRgb(0x2ad8ff);
const SC_MEDAL_LADDER_RGB = srgbHexToLinearRgb(0xffe040);

interface ScBumperLampMeta {
  readonly id: string;
  readonly isLaunch: boolean;
  readonly isSatellite: boolean;
  readonly slot: number;
}

interface ScSimpleLampMeta {
  readonly id: string;
  readonly slot: number;
}

interface ScDropTargetLampMeta {
  readonly id: string;
  readonly bankId: string;
  readonly slot: number;
}

interface ScStandupLampMeta {
  readonly id: string;
  readonly bank: StandupBankId;
  readonly isWormhole: boolean;
  readonly faceSlot: number;
  readonly ledSlot: number;
}

interface ScRolloverLampMeta {
  readonly id: string;
  readonly group: RolloverGroup;
  readonly fuelIndex: number;
  readonly slot: number;
}

interface ScWormholeLampMeta {
  readonly id: string;
  readonly rgb: LinearRgb;
  readonly slot: number;
  readonly arrowSlot: number;
}

const SC_LAYOUT = (() => {
  const keys: string[] = [];
  const indices: Record<string, number> = {};
  const pushKey = (key: string): number => {
    const idx = keys.length;
    keys.push(key);
    indices[key] = idx;
    return idx;
  };

  // 1. Bumpers (7)
  const bumpers: ScBumperLampMeta[] = [];
  for (const b of TABLE.bumpers) {
    bumpers.push({
      id: b.id,
      isLaunch: b.group === 'launch',
      isSatellite: b.id === 'bumper_attack_4',
      slot: pushKey(b.id),
    });
  }

  // 2. Slingshots (4)
  const slingshots: ScSimpleLampMeta[] = [];
  for (const s of TABLE.slingshots) {
    slingshots.push({
      id: s.id,
      slot: pushKey(s.id),
    });
  }

  // 3. Drop targets (9)
  const dropTargets: ScDropTargetLampMeta[] = [];
  for (const bank of TABLE.dropTargetBanks) {
    for (const t of bank.targets) {
      dropTargets.push({
        id: t.id,
        bankId: bank.id,
        slot: pushKey(t.id),
      });
    }
  }

  // 4. Standup target faces (13) & 5. Standup target LEDs (13)
  const standupFaceSlots: number[] = [];
  for (const t of TABLE.standupTargets) {
    standupFaceSlots.push(pushKey(`standup_target:${t.id}`));
  }
  const standups: ScStandupLampMeta[] = [];
  for (let i = 0; i < TABLE.standupTargets.length; i++) {
    const t = TABLE.standupTargets[i];
    standups.push({
      id: t.id,
      bank: t.bank,
      isWormhole: t.bank === 'wormhole',
      faceSlot: standupFaceSlots[i],
      ledSlot: pushKey(`standup_led:${t.id}`),
    });
  }

  // 6. Rollover LEDs (18)
  const rollovers: ScRolloverLampMeta[] = [];
  for (const lane of TABLE.rolloverLanes) {
    const fuelIndex =
      lane.group === 'fuel'
        ? Number.parseInt(lane.id.slice(lane.id.lastIndexOf('_') + 1), 10) || 0
        : 0;
    rollovers.push({
      id: lane.id,
      group: lane.group,
      fuelIndex,
      slot: pushKey(`rollover:${lane.id}`),
    });
  }

  // 7. Launch Ramp entrance chevron LEDs (3)
  const rampSlots = [
    pushKey('ramp_led_0'),
    pushKey('ramp_led_1'),
    pushKey('ramp_led_2'),
  ] as const;

  // 8. Outer center ring (18 Blue Progress Lamps)
  const outerCount = TABLE.centerRings?.outerCount ?? 18;
  const outerRingStart = keys.length;
  const outerRingAngles = new Float64Array(outerCount);
  for (let i = 0; i < outerCount; i++) {
    pushKey(`center_ring_${i}`);
    outerRingAngles[i] = (i / Math.max(1, outerCount)) * Math.PI * 2;
  }

  // 9. Inner center ring (9 Orange Rank Lamps)
  const innerCount = TABLE.centerRings?.innerCount ?? 9;
  const innerRingStart = keys.length;
  const innerRingAngles = new Float64Array(innerCount);
  for (let i = 0; i < innerCount; i++) {
    pushKey(`inner_ring_${i}`);
    innerRingAngles[i] = (i / Math.max(1, innerCount)) * Math.PI * 2;
  }

  // 10. Core Feature LEDs
  const centerPostSlot = pushKey('center_post');
  const redeploySlot = pushKey('redeploy');
  const replayLeftSlot = pushKey('replay_left');
  const replayRightSlot = pushKey('replay_right');
  const kickbackLeftSlot = pushKey('kickback_left');
  const kickbackRightSlot = pushKey('kickback_right');
  const extraBallLeftSlot = pushKey('extra_ball_left');
  const extraBallRightSlot = pushKey('extra_ball_right');
  const missionActiveSlot = pushKey('mission_active');
  const hyperspaceReflexSlot = pushKey('hyperspace_reflex');

  const deployArchSlots = [
    pushKey('deploy_arch_0'),
    pushKey('deploy_arch_1'),
    pushKey('deploy_arch_2'),
    pushKey('deploy_arch_3'),
    pushKey('deploy_arch_4'),
    pushKey('deploy_arch_5'),
  ] as const;

  const hyperspaceChaseSlots = [
    pushKey('hyperspace_chase_0'),
    pushKey('hyperspace_chase_1'),
    pushKey('hyperspace_chase_2'),
  ] as const;

  const kickbackPathLeftSlots = [
    pushKey('kickback_path_left_0'),
    pushKey('kickback_path_left_1'),
    pushKey('kickback_path_left_2'),
  ] as const;

  const kickbackPathRightSlots = [
    pushKey('kickback_path_right_0'),
    pushKey('kickback_path_right_1'),
    pushKey('kickback_path_right_2'),
  ] as const;

  const multLadderSlots = [
    pushKey('mult_ladder_0'),
    pushKey('mult_ladder_1'),
    pushKey('mult_ladder_2'),
    pushKey('mult_ladder_3'),
  ] as const;

  const boosterLadderSlots = [
    pushKey('booster_ladder_0'),
    pushKey('booster_ladder_1'),
    pushKey('booster_ladder_2'),
    pushKey('booster_ladder_3'),
  ] as const;

  const medalLadderSlots = [
    pushKey('medal_ladder_0'),
    pushKey('medal_ladder_1'),
    pushKey('medal_ladder_2'),
  ] as const;

  const wormholes: ScWormholeLampMeta[] = [];
  for (let i = 0; i < TABLE.wormholes.length; i++) {
    const w = TABLE.wormholes[i];
    wormholes.push({
      id: w.id,
      rgb: SC_WORMHOLE_PALETTE_RGB[i % SC_WORMHOLE_PALETTE_RGB.length],
      slot: pushKey(w.id),
      arrowSlot: pushKey(`wormhole_arrow_${i}`),
    });
  }

  const hyperspaceSlots = [
    pushKey('hyperspace_0'),
    pushKey('hyperspace_1'),
    pushKey('hyperspace_2'),
    pushKey('hyperspace_3'),
  ] as const;
  const blackHoleSlot = pushKey('black_hole');
  const gravityWellCoreSlot = pushKey('gravity_well_core');

  const schema: MachineLampSchema = Object.freeze({
    count: keys.length,
    keys: Object.freeze(keys),
    indices: Object.freeze(indices),
  });

  return {
    schema,
    bumpers,
    slingshots,
    dropTargets,
    standups,
    rollovers,
    rampSlots,
    outerCount,
    outerRingStart,
    outerRingAngles,
    innerCount,
    innerRingStart,
    innerRingAngles,
    centerPostSlot,
    redeploySlot,
    replayLeftSlot,
    replayRightSlot,
    kickbackLeftSlot,
    kickbackRightSlot,
    extraBallLeftSlot,
    extraBallRightSlot,
    missionActiveSlot,
    hyperspaceReflexSlot,
    deployArchSlots,
    hyperspaceChaseSlots,
    kickbackPathLeftSlots,
    kickbackPathRightSlots,
    multLadderSlots,
    boosterLadderSlots,
    medalLadderSlots,
    wormholes,
    hyperspaceSlots,
    blackHoleSlot,
    gravityWellCoreSlot,
  };
})();

export const SPACE_CADET_LAMP_SCHEMA: MachineLampSchema = SC_LAYOUT.schema;

const SC_FUEL_COLORS = [
  '#fde047',
  '#facc15',
  '#fb923c',
  '#f97316',
  '#f43f5e',
  '#e879f9',
] as const;

const EMPTY_SC_EVENTS: PhysicsEvent[] = [];

interface ScCoord3 {
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

const SC_FEATURE_COORDS = (() => {
  const avg = (pts: ReadonlyArray<{ x: number; y: number }>, h = 0): ScCoord3 => {
    if (pts.length === 0) return { x: 0, y: 0, h };
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < pts.length; i++) {
      sx += pts[i].x;
      sy += pts[i].y;
    }
    return { x: sx / pts.length, y: sy / pts.length, h };
  };

  const dropBanks: Record<string, ScCoord3> = {};
  for (const bank of TABLE.dropTargetBanks) {
    dropBanks[bank.id] = avg(bank.targets, 0);
  }

  const standupGroups: Record<string, Array<{ x: number; y: number }>> = {};
  for (const st of TABLE.standupTargets) {
    if (!standupGroups[st.bank]) standupGroups[st.bank] = [];
    standupGroups[st.bank].push(st);
  }
  const standupBanks: Record<string, ScCoord3> = {};
  for (const key of Object.keys(standupGroups)) {
    standupBanks[key] = avg(standupGroups[key], 0);
  }

  const wormholes: Record<string, ScCoord3> = {};
  for (const w of TABLE.wormholes) {
    wormholes[w.id] = { x: w.x, y: w.y, h: 0.01 };
  }

  const rolloversById: Record<string, ScCoord3> = {};
  const topLanes: Array<{ x: number; y: number }> = [];
  const launchLanes: Array<{ x: number; y: number }> = [];
  const fuelLanes: Array<{ x: number; y: number }> = [];
  for (const lane of TABLE.rolloverLanes) {
    const h = lane.layer === 'launch_deck' ? 0.044 : 0;
    rolloversById[lane.id] = { x: lane.x, y: lane.y, h };
    if (lane.group === 'top') topLanes.push(lane);
    else if (lane.group === 'launch') launchLanes.push(lane);
    else if (lane.group === 'fuel') fuelLanes.push(lane);
  }

  const rampPts = TABLE.leftRamp.controlPoints;
  const rampEnd = rampPts[rampPts.length - 1] ?? { x: -0.15, y: 0.02, height: 0.044 };

  return {
    dropBanks,
    standupBanks,
    wormholes,
    rolloversById,
    topLanesCenter: avg(topLanes, 0),
    launchLanesCenter: avg(launchLanes, 0.044),
    fuelLanesCenter: avg(fuelLanes, 0),
    rampCrest: { x: rampEnd.x, y: rampEnd.y, h: rampEnd.height },
    hyperspace: { x: TABLE.kickouts.hyperspace.x, y: TABLE.kickouts.hyperspace.y, h: 0.01 },
    gravityWell: { x: TABLE.kickouts.gravityWell.x, y: TABLE.kickouts.gravityWell.y, h: 0.01 },
    blackHole: { x: TABLE.kickouts.blackHole.x, y: TABLE.kickouts.blackHole.y, h: 0.01 },
    bonusLane: rolloversById['left_bonus_lane'] ?? { x: -0.21, y: 0.285, h: 0 },
    spaceWarp: rolloversById['space_warp'] ?? { x: -0.184, y: -0.282, h: 0 },
    skillShotFallback: { x: 0.02, y: -0.34, h: 0 },
    endBonus: { x: -0.02, y: 0.2, h: 0 },
  };
})();

export interface MachineAdapterInitOptions {
  storage?: StorageLike | null;
  sharedStore?: HighScoreStore;
  seed?: number;
  nowFn?: () => Date;
  deferHighScoreSave?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
}

export class SpaceCadetMachineAdapter implements PinballMachineAdapter {
  public readonly id = 'space_cadet' as const;
  public readonly bayIndex: number;
  public readonly manifest: MachineManifest;
  public readonly lampSchema: MachineLampSchema = SPACE_CADET_LAMP_SCHEMA;

  public readonly store: HighScoreStore;
  public readonly physics: PinballPhysics;
  public readonly game: GameStateMachine;

  private disposed = false;

  private readonly lampBuffer = new Float32Array(SPACE_CADET_LAMP_SCHEMA.count * 4);
  private readonly updateLampsBound: (timeSec: number) => Float32Array;

  private celebration = 0;
  private comboEnergy = 0;
  private hyperspaceFlash = 0;
  private gravityWellFlash = 0;
  private blackHoleFlash = 0;

  private readonly renderPayload: {
    readonly kind: 'space_cadet';
    physics: PhysicsSnapshot;
    game: GameSnapshot;
    readonly lampSchema: MachineLampSchema;
    readonly updateLamps: (timeSec: number) => Float32Array;
  };

  private readonly progressPips: HudProgressPip[];
  private readonly deckBadgeSlot: HudFeatureChip = { label: 'SHOOT LEFT RAMP', tone: 'gold' };
  private readonly deckPerkPool: HudFeatureChip[] = [
    { label: '', tone: 'emerald' },
    { label: '', tone: 'emerald' },
    { label: '', tone: 'accent' },
    { label: '', tone: 'gold' },
  ];
  private readonly activeDeckPerks: HudFeatureChip[] = [];
  private readonly featureChipPool: HudFeatureChip[] = [
    { label: '', tone: 'accent' },
    { label: '', tone: 'accent' },
    { label: '', tone: 'accent' },
    { label: '', tone: 'accent' },
  ];
  private readonly activeFeatureChips: HudFeatureChip[] = [];
  private readonly scoreFeedPool: HudScoreFeedItem[] = [
    { id: 0, label: '', points: 0, multiplier: 1, tone: 'accent' },
    { id: 0, label: '', points: 0, multiplier: 1, tone: 'accent' },
    { id: 0, label: '', points: 0, multiplier: 1, tone: 'accent' },
    { id: 0, label: '', points: 0, multiplier: 1, tone: 'accent' },
  ];
  private readonly scoreFeed: HudScoreFeedItem[] = [];
  private nextFeedId = 1;
  private lastSpinnerFeedTimerSec = 0;
  private readonly hudState: HolographicHudState;
  private cachedLeaderboardVersion = -1;
  private cachedLeaderboard: HudLeaderboardEntry[] = [];
  private cachedBonusPool = -1;
  private cachedJackpotActive = false;
  private cachedJackpotPool = -1;
  private cachedBonusText = '0';
  private cachedRankNum = -1;
  private cachedRankLabel = 'RANK: CADET';

  constructor(manifest: MachineManifest, options?: MachineAdapterInitOptions) {
    this.manifest = manifest;
    this.bayIndex = manifest.bayIndex;

    const nowFn = options?.nowFn ?? (() => new Date());
    const deferSaveUntilNamed = options?.deferHighScoreSave ?? false;

    this.store =
      options?.sharedStore ??
      new HighScoreStore(
        options?.storage,
        SPACE_CADET_HIGHSCORE_STORAGE_KEY,
        {
          machineId: this.id,
          deferSaveUntilNamed,
          apiBaseUrl: options?.apiBaseUrl,
          fetchFn: options?.fetchFn,
        },
      );
    this.physics = new PinballPhysics(options?.seed);
    this.game = new GameStateMachine(this.physics, this.store, nowFn);

    this.updateLampsBound = this.updateLamps.bind(this);

    this.renderPayload = {
      kind: 'space_cadet',
      physics: this.physics.getSnapshot(),
      game: this.game.getSnapshot(),
      lampSchema: SPACE_CADET_LAMP_SCHEMA,
      updateLamps: this.updateLampsBound,
    };

    this.progressPips = SC_FUEL_COLORS.map((color) => ({
      lit: false,
      color,
      blinking: false,
    }));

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
      multiplierLabel: 'SCORE MOD',
      ballNumber: 1,
      totalBalls: 3,
      ballSaveActive: false,
      extraBalls: 0,
      featureChips: this.activeFeatureChips,
      deckBadge: this.deckBadgeSlot,
      deckPerks: this.activeDeckPerks,
      rankLabel: this.cachedRankLabel,
      missionCardMode: 'default',
      missionProgressRatio: null,
      scoreFeed: this.scoreFeed,
      headline: 'READY TO LAUNCH',
      subtext: 'Press Enter to start 3-ball mission',
      isEventCallout: false,
      progressLabel: 'FUEL',
      progressPips: this.progressPips,
      secondaryLabel: 'BONUS',
      secondaryValue: '0',
      leaderboard: this.cachedLeaderboard,
      projectedRank: null,
      awaitingNameEntry: false,
      achievedRank: null,
      finalScore: 0,
    };

    this.updateLamps(0);
  }

  public step(dt: number): PhysicsEvent[] {
    if (this.disposed) return EMPTY_SC_EVENTS;
    const prevSnap = this.game.getSnapshot();
    const prevMult = Math.max(1, prevSnap.scoreMultiplier);
    const prevExtraBalls = prevSnap.extraBallsBanked;
    const events = this.game.update(dt);
    const nextExtraBalls = this.game.getSnapshot().extraBallsBanked;
    this.advanceVisualEffects(dt, events, prevMult, nextExtraBalls > prevExtraBalls);
    return events;
  }

  public restoreIdleSummary(summary: {
    lastScore?: number;
    lastRunDurationMs?: number;
    lastRank?: number | null;
    attractElapsedSec?: number;
  }): void {
    this.game.restoreIdleSummary(summary);
  }

  private clearScoreFeed(): void {
    this.scoreFeed.length = 0;
    this.lastSpinnerFeedTimerSec = 0;
  }

  private pushScoreFeed(
    label: string,
    points: number,
    multiplier = 1,
    tone: HudFeatureChipTone = 'accent',
    playfieldX?: number,
    playfieldY?: number,
    playfieldHeight = 0,
  ): void {
    const cap = this.scoreFeedPool.length;
    const len = Math.min(this.scoreFeed.length + 1, cap);
    // Shift existing entries down 1 slot without allocating new objects
    for (let i = len - 1; i > 0; i--) {
      const dst = this.scoreFeedPool[i];
      const src = this.scoreFeedPool[i - 1];
      dst.id = src.id;
      dst.label = src.label;
      dst.points = src.points;
      dst.multiplier = src.multiplier;
      dst.tone = src.tone;
      dst.playfieldX = src.playfieldX;
      dst.playfieldY = src.playfieldY;
      dst.playfieldHeight = src.playfieldHeight;
    }
    const head = this.scoreFeedPool[0];
    head.id = this.nextFeedId++;
    head.label = label;
    head.points = points;
    head.multiplier = multiplier;
    head.tone = tone;
    head.playfieldX = playfieldX;
    head.playfieldY = playfieldY;
    head.playfieldHeight = playfieldHeight;
    this.scoreFeed.length = len;
    for (let i = 0; i < len; i++) {
      this.scoreFeed[i] = this.scoreFeedPool[i];
    }
  }

  private pushSpinnerFeed(
    points: number,
    multiplier: number,
    playfieldX: number,
    playfieldY: number,
  ): void {
    if (
      this.scoreFeed.length > 0 &&
      this.lastSpinnerFeedTimerSec > 0 &&
      this.scoreFeed[0].label === 'SPINNER'
    ) {
      this.scoreFeed[0].id = this.nextFeedId++;
      this.scoreFeed[0].points += points;
      this.scoreFeed[0].multiplier = multiplier;
      this.scoreFeed[0].playfieldX = playfieldX;
      this.scoreFeed[0].playfieldY = playfieldY;
      this.scoreFeed[0].playfieldHeight = 0.015;
      this.lastSpinnerFeedTimerSec = 0.65;
      return;
    }
    this.lastSpinnerFeedTimerSec = 0.65;
    this.pushScoreFeed('SPINNER', points, multiplier, 'accent', playfieldX, playfieldY, 0.015);
  }

  private pushFeatureChip(label: string, tone: HudFeatureChipTone): void {
    const idx = this.activeFeatureChips.length;
    if (idx >= this.featureChipPool.length) return;
    const chip = this.featureChipPool[idx];
    chip.label = label;
    chip.tone = tone;
    this.activeFeatureChips.push(chip);
  }

  private pushDeckPerk(label: string, tone: HudFeatureChipTone): void {
    const idx = this.activeDeckPerks.length;
    if (idx >= this.deckPerkPool.length) return;
    const perk = this.deckPerkPool[idx];
    perk.label = label;
    perk.tone = tone;
    this.activeDeckPerks.push(perk);
  }

  private advanceVisualEffects(
    dt: number,
    events: readonly PhysicsEvent[],
    initialMult: number,
    extraBallWasBanked = true,
  ): void {
    if (dt > 0) {
      if (this.celebration > 0) this.celebration = Math.max(0, this.celebration - dt);
      if (this.comboEnergy > 0) this.comboEnergy = Math.max(0, this.comboEnergy - dt * 0.22);
      if (this.hyperspaceFlash > 0) this.hyperspaceFlash = Math.max(0, this.hyperspaceFlash - dt);
      if (this.gravityWellFlash > 0) {
        this.gravityWellFlash = Math.max(0, this.gravityWellFlash - dt);
      }
      if (this.blackHoleFlash > 0) this.blackHoleFlash = Math.max(0, this.blackHoleFlash - dt);
      if (this.lastSpinnerFeedTimerSec > 0) {
        this.lastSpinnerFeedTimerSec = Math.max(0, this.lastSpinnerFeedTimerSec - dt);
      }
    }

    let activeMult = Math.max(1, initialMult);
    for (let i = 0; i < events.length; i++) {
      const evt = events[i];
      switch (evt.type) {
        case 'bumper_hit': {
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.22);
          const lbl = evt.group === 'launch' ? 'ENGINE BUMPER' : 'ATTACK BUMPER';
          this.pushScoreFeed(
            lbl,
            evt.points * activeMult,
            activeMult,
            evt.tier > 0 ? 'gold' : 'accent',
            evt.x,
            evt.y,
            evt.group === 'launch' ? 0.044 : 0,
          );
          break;
        }
        case 'bumper_upgraded':
          this.celebration = Math.max(this.celebration, 1.2);
          this.comboEnergy = 1.0;
          if (evt.tier > 0) {
            const lbl =
              evt.group === 'launch'
                ? `ENGINE BUMPERS LV${evt.tier + 1}`
                : `ATTACK BUMPERS LV${evt.tier + 1}`;
            this.pushScoreFeed(lbl, 0, 1, 'gold');
          }
          break;
        case 'slingshot_hit':
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.18);
          this.pushScoreFeed(
            'SLINGSHOT',
            evt.points * activeMult,
            activeMult,
            'accent',
            evt.x,
            evt.y,
            0,
          );
          break;
        case 'drop_target_hit':
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.15);
          if (evt.bankId === 'bank_booster') {
            this.pushScoreFeed(
              'BOOSTER TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else if (evt.bankId === 'bank_medal') {
            this.pushScoreFeed(
              'MEDAL TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else if (evt.bankId === 'bank_multiplier') {
            this.pushScoreFeed(
              'MULT TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else {
            this.pushScoreFeed(
              'DROP TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          }
          break;
        case 'standup_target_hit':
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.15);
          if (evt.bank === 'fuel_spot') {
            this.pushScoreFeed(
              'FUEL TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else if (evt.bank === 'mission_spot') {
            this.pushScoreFeed(
              'MISSION TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else if (evt.bank === 'hazard_left' || evt.bank === 'hazard_right') {
            this.pushScoreFeed(
              'HAZARD TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else if (evt.bank === 'wormhole') {
            this.pushScoreFeed(
              'SPACE WARP TARGET',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          } else {
            this.pushScoreFeed(
              'TARGET HIT',
              evt.points * activeMult,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              0,
            );
          }
          break;
        case 'spinner_tick':
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.04);
          this.pushSpinnerFeed(evt.points * activeMult, activeMult, evt.x, evt.y);
          break;
        case 'rollover_hit': {
          const pts = evt.points * activeMult;
          if (pts > 0) {
            const label =
              evt.group === 'top'
                ? 'RE-ENTRY LANE'
                : evt.group === 'launch'
                  ? 'ENGINE LANE'
                  : evt.group === 'fuel'
                    ? 'FUEL LANE'
                    : evt.group === 'inlane'
                      ? 'INLANE'
                      : evt.group === 'outlane'
                        ? 'OUTLANE'
                        : evt.group === 'bonus'
                          ? 'BONUS LANE'
                          : 'LANE ROLLOVER';
            this.pushScoreFeed(
              label,
              pts,
              activeMult,
              'accent',
              evt.x,
              evt.y,
              evt.group === 'launch' ? 0.044 : 0,
            );
          }
          break;
        }
        case 'ramp_completed': {
          this.celebration = Math.max(this.celebration, evt.isReflexShot ? 1.55 : 1.15);
          this.comboEnergy = 1.0;
          const lbl = evt.isReflexShot ? 'REFLEX SHOT!' : 'LAUNCH RAMP';
          this.pushScoreFeed(
            lbl,
            evt.points * activeMult,
            activeMult,
            'gold',
            SC_FEATURE_COORDS.rampCrest.x,
            SC_FEATURE_COORDS.rampCrest.y,
            SC_FEATURE_COORDS.rampCrest.h,
          );
          break;
        }
        case 'drop_bank_cleared': {
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          const c = SC_FEATURE_COORDS.dropBanks[evt.bankId];
          const lbl = evt.rewardLabel ?? 'BANK CLEARED';
          this.pushScoreFeed(
            lbl,
            evt.bonus * activeMult,
            activeMult,
            'gold',
            c?.x,
            c?.y,
            c?.h ?? 0,
          );
          break;
        }
        case 'standup_set_cleared': {
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          const c = SC_FEATURE_COORDS.standupBanks[evt.bank];
          const lbl = evt.rewardLabel ?? 'TARGETS CLEARED';
          this.pushScoreFeed(
            lbl,
            evt.bonus * activeMult,
            activeMult,
            'gold',
            c?.x,
            c?.y,
            c?.h ?? 0,
          );
          break;
        }
        case 'top_lanes_cleared':
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'RE-ENTRY UPGRADE',
            evt.bonus * activeMult,
            activeMult,
            'gold',
            SC_FEATURE_COORDS.topLanesCenter.x,
            SC_FEATURE_COORDS.topLanesCenter.y,
            0,
          );
          break;
        case 'launch_lanes_cleared':
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'ENGINE UPGRADE',
            evt.bonus * activeMult,
            activeMult,
            'gold',
            SC_FEATURE_COORDS.launchLanesCenter.x,
            SC_FEATURE_COORDS.launchLanesCenter.y,
            SC_FEATURE_COORDS.launchLanesCenter.h,
          );
          break;
        case 'fuel_refilled':
          this.celebration = Math.max(this.celebration, 1.0);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'FUEL FULL',
            evt.bonus * activeMult,
            activeMult,
            'emerald',
            SC_FEATURE_COORDS.fuelLanesCenter.x,
            SC_FEATURE_COORDS.fuelLanesCenter.y,
            0,
          );
          break;
        case 'bonus_collected':
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'BONUS COLLECTED',
            evt.bonus,
            1,
            'gold',
            SC_FEATURE_COORDS.bonusLane.x,
            SC_FEATURE_COORDS.bonusLane.y,
            0,
          );
          break;
        case 'space_warp_lit':
          this.celebration = Math.max(this.celebration, 1.15);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'SPACE WARP (15K INLANES)',
            evt.points * activeMult,
            activeMult,
            'emerald',
            SC_FEATURE_COORDS.spaceWarp.x,
            SC_FEATURE_COORDS.spaceWarp.y,
            0,
          );
          break;
        case 'hyperspace_hit': {
          this.hyperspaceFlash = 1.45;
          this.celebration = Math.max(this.celebration, evt.level >= 4 ? 1.8 : 1.35);
          this.comboEnergy = 1.0;
          const lbl = evt.isReflexShot
            ? `REFLEX • ${evt.rewardLabel}`
            : `HYPERSPACE • ${evt.rewardLabel}`;
          const flat = evt.flatPoints ?? 0;
          const feedPts = flat + Math.max(0, evt.points - flat) * activeMult;
          this.pushScoreFeed(
            lbl,
            feedPts,
            flat > 0 && evt.points === flat ? 1 : activeMult,
            'gold',
            SC_FEATURE_COORDS.hyperspace.x,
            SC_FEATURE_COORDS.hyperspace.y,
            SC_FEATURE_COORDS.hyperspace.h,
          );
          break;
        }
        case 'gravity_well_captured':
          this.gravityWellFlash = 1.55;
          this.celebration = Math.max(this.celebration, 1.65);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(
            'GRAVITY WELL',
            evt.points * activeMult,
            activeMult,
            'crimson',
            SC_FEATURE_COORDS.gravityWell.x,
            SC_FEATURE_COORDS.gravityWell.y,
            SC_FEATURE_COORDS.gravityWell.h,
          );
          break;
        case 'black_hole_captured':
          this.blackHoleFlash = 1.3;
          this.celebration = Math.max(this.celebration, 1.05);
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.5);
          this.pushScoreFeed(
            'BLACK HOLE',
            evt.points * activeMult,
            activeMult,
            'gold',
            SC_FEATURE_COORDS.blackHole.x,
            SC_FEATURE_COORDS.blackHole.y,
            SC_FEATURE_COORDS.blackHole.h,
          );
          break;
        case 'wormhole_entered': {
          this.celebration = Math.max(
            this.celebration,
            evt.teleported || evt.replayAwarded ? 1.35 : 0.9,
          );
          this.comboEnergy = 1.0;
          const wc = SC_FEATURE_COORDS.wormholes[evt.fromId];
          const lbl = evt.replayAwarded
            ? 'WORMHOLE • REPLAY'
            : evt.teleported
              ? 'WORMHOLE TELEPORT'
              : 'WORMHOLE';
          this.pushScoreFeed(
            lbl,
            evt.points * activeMult,
            activeMult,
            evt.replayAwarded ? 'emerald' : 'gold',
            wc?.x,
            wc?.y,
            wc?.h ?? 0.01,
          );
          break;
        }
        case 'wormhole_ejected':
        case 'kickout_ejected':
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.35);
          break;
        case 'kickback_fired':
          this.celebration = Math.max(this.celebration, 0.95);
          this.comboEnergy = Math.min(1, this.comboEnergy + 0.45);
          this.pushScoreFeed(`${evt.side.toUpperCase()} KICKER SAVED`, 0, 1, 'emerald');
          break;
        case 'kickback_armed':
          this.pushScoreFeed(`${evt.side.toUpperCase()} KICKER ARMED`, 0, 1, 'emerald');
          break;
        case 'center_post_changed':
          if (evt.up) {
            const sec = evt.durationSec ? Math.round(evt.durationSec) : null;
            const hits = evt.maxHits && evt.maxHits > 0 ? evt.maxHits : null;
            const detail =
              sec !== null && hits !== null
                ? `CENTER POST (${sec}S · ${hits}H)`
                : sec !== null
                  ? `CENTER POST (${sec}S)`
                  : 'CENTER POST UP';
            this.pushScoreFeed(detail, 0, 1, 'emerald');
          }
          break;
        case 'multiplier_changed':
          activeMult = Math.max(1, evt.multiplier);
          if (evt.multiplier > 1) {
            this.pushScoreFeed(`${evt.multiplier}× SCORE MOD`, 0, evt.multiplier, 'gold');
          }
          break;
        case 'extra_ball_awarded':
          this.celebration = Math.max(this.celebration, extraBallWasBanked ? 1.9 : 1.35);
          this.comboEnergy = 1.0;
          if (extraBallWasBanked) {
            this.pushScoreFeed('EXTRA BALL EARNED', 0, 1, 'gold');
          } else {
            this.pushScoreFeed(
              'EXTRA BALL BONUS',
              SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS,
              1,
              'gold',
            );
          }
          break;
        case 'difficulty_changed':
          this.celebration = Math.max(this.celebration, evt.level >= 5 ? 1.8 : 1.15);
          this.pushScoreFeed(
            evt.level >= 5 ? 'OVERDRIVE ENGAGED' : `SPEED UP • ${evt.label}`,
            0,
            1,
            evt.level >= 4 ? 'crimson' : 'gold',
          );
          break;
        case 'mission_started':
          this.celebration = Math.max(this.celebration, 0.9);
          this.pushScoreFeed(`MISSION: ${evt.missionName}`, 0, 1, 'accent');
          break;
        case 'mission_completed': {
          this.celebration = Math.max(this.celebration, 2.0);
          this.comboEnergy = 1.0;
          this.pushScoreFeed(evt.missionName, evt.rewardPoints, 1, 'gold');
          break;
        }
        case 'mission_aborted':
          if (evt.reason === 'out_of_fuel') {
            this.pushScoreFeed('OUT OF FUEL', 0, 1, 'crimson');
          }
          break;
        case 'rank_changed': {
          this.celebration = Math.max(this.celebration, 2.2);
          this.pushScoreFeed(
            evt.delta > 0 ? `RANK UP: ${evt.rankName}` : `RANK: ${evt.rankName}`,
            0,
            1,
            'gold',
          );
          break;
        }
        case 'skill_shot_awarded': {
          this.celebration = Math.max(this.celebration, 1.5);
          this.comboEnergy = 1.0;
          const pSnap = this.physics.getSnapshot();
          const sx = pSnap.ballActive ? pSnap.ballX : SC_FEATURE_COORDS.skillShotFallback.x;
          const sy = pSnap.ballActive ? pSnap.ballY : SC_FEATURE_COORDS.skillShotFallback.y;
          this.pushScoreFeed('SKILL SHOT!', evt.points * activeMult, activeMult, 'gold', sx, sy, 0);
          break;
        }
        case 'ball_redeployed':
          this.celebration = Math.max(this.celebration, 1.2);
          this.pushScoreFeed(
            evt.source === 'wormhole_replay' ? 'REPLAY BALL SAVED' : 'BALL SAVED',
            0,
            1,
            'emerald',
          );
          break;
        case 'ball_drained':
          activeMult = 1;
          if (evt.crashBonus > 0) {
            this.pushScoreFeed(
              'END-OF-BALL BONUS',
              evt.crashBonus,
              1,
              'gold',
              SC_FEATURE_COORDS.endBonus.x,
              SC_FEATURE_COORDS.endBonus.y,
              0,
            );
          }
          break;
        default:
          break;
      }
    }
  }

  public updateLamps(timeSec: number): Float32Array {
    const buf = this.lampBuffer;
    const p = this.physics.getSnapshot();
    const g = this.game.getSnapshot();
    const isAttract = g.machineState === 'IDLE';
    const t = isAttract ? g.attractElapsedSec : timeSec;
    const celeb = Math.min(1, this.celebration);
    const missionActive = !isAttract && p.mission.activeMissionId !== null;
    const missionTarget: MissionLampTarget = missionActive ? p.mission.lampTarget : 'none';
    // Crisp ~3.5 Hz (22 rad/s = 3.501 Hz) max-shader-intensity cyan/white strobe for active mission objectives
    const activeStrobeWave = 0.5 + 0.5 * Math.sin(t * 22.0);
    const activeStrobeOn = activeStrobeWave > 0.35;
    const activeStrobeIntensity = activeStrobeOn ? 2.6 : 0.14;

    // 1. 4-Tier Bumper Color Upgrades: Blue -> Green -> Yellow -> Red
    // (Attack Bumpers + Upper-Left Satellite Bumper follow attackBumperTier; Engine Bumpers follow launchBumperTier)
    const attractTier = ((Math.floor(t * 0.55) % 4) + 4) % 4;
    const bumpers = SC_LAYOUT.bumpers;
    for (let i = 0; i < bumpers.length; i++) {
      const b = bumpers[i];
      const isTarget =
        (missionTarget === 'attack_bumpers' && !b.isLaunch && !b.isSatellite) ||
        (missionTarget === 'satellite_bumper' && b.isSatellite) ||
        (missionTarget === 'launch_lanes' && b.isLaunch);
      if (isTarget) {
        writeLamp(
          buf,
          b.slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          activeStrobeIntensity,
        );
        continue;
      }
      const rawTier = isAttract
        ? attractTier
        : b.isLaunch
          ? p.launchBumperTier
          : p.attackBumperTier;
      const tier = Math.max(0, Math.min(3, rawTier));
      const rgb = SC_BUMPER_TIER_RGB[tier];
      const flash = p.flashIntensity[b.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.6 + i * 1.55)) : 0;
      const tierBoost = isAttract ? 0 : tier * 0.1;
      const celebWave =
        celeb > 0 ? celeb * 0.32 * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 9.5 - i * 0.9))) : 0;
      const idleScale = missionActive ? 0.68 : 1.0;
      writeLamp(
        buf,
        b.slot,
        rgb,
        (0.46 + tierBoost) * idleScale + flash * 0.85 + attract * 0.58 + celebWave,
      );
    }

    // 2. 4 Slingshots & Upper Rebounders
    const slingshots = SC_LAYOUT.slingshots;
    for (let i = 0; i < slingshots.length; i++) {
      const s = slingshots[i];
      const isTarget = missionTarget === 'slingshots';
      if (isTarget) {
        writeLamp(
          buf,
          s.slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          activeStrobeIntensity,
        );
        continue;
      }
      const flash = p.flashIntensity[s.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.2 + i * 1.57)) : 0;
      const celebWave =
        celeb > 0 ? celeb * 0.28 * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 9.0 - i * 1.2))) : 0;
      writeLamp(
        buf,
        s.slot,
        BASE_COLOR_RGB,
        (missionActive ? 0.22 : 0.34) + flash * 0.85 + attract * 0.52 + celebWave,
      );
    }

    // 3. 9 Drop Targets (Booster, Medal, Field Multiplier)
    const dropTargets = SC_LAYOUT.dropTargets;
    for (let i = 0; i < dropTargets.length; i++) {
      const dtMeta = dropTargets[i];
      const isTarget =
        missionTarget === 'drop_targets' ||
        missionTarget === 'all_targets' ||
        (missionTarget === 'booster_bank' && dtMeta.bankId === 'bank_booster');
      if (isTarget) {
        writeLamp(
          buf,
          dtMeta.slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          activeStrobeIntensity,
        );
        continue;
      }
      const flash = p.flashIntensity[dtMeta.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 5.0 + i * 0.85)) : 0;
      const celebWave =
        celeb > 0 ? celeb * 0.28 * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 10.0 - i * 0.65))) : 0;
      writeLamp(
        buf,
        dtMeta.slot,
        BASE_COLOR_RGB,
        (missionActive ? 0.18 : 0.26) + flash * 0.88 + attract * 0.52 + celebWave,
      );
    }

    // 4 & 5. 13 Standup Target Faces + 13 Standup Target LEDs (3 Mission, 3 Fuel, 6 Hazard, 1 Space Warp)
    const standups = SC_LAYOUT.standups;
    for (let i = 0; i < standups.length; i++) {
      const st = standups[i];
      const isTarget =
        missionTarget === 'spot_targets' ||
        missionTarget === 'all_targets' ||
        (missionTarget === 'hazard_left' && st.bank === 'hazard_left') ||
        (missionTarget === 'hazard_right' && st.bank === 'hazard_right');
      if (isTarget) {
        const strobeRgb = activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB;
        writeLamp(buf, st.faceSlot, strobeRgb, activeStrobeIntensity);
        writeLamp(buf, st.ledSlot, strobeRgb, activeStrobeIntensity);
        continue;
      }
      const lit = p.standupLit[st.id] ? 1 : 0;
      const flash = p.flashIntensity[st.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.6 + i * 1.15)) : 0;
      const wormholePulse =
        !isAttract && st.isWormhole && p.wormholeOpen ? 0.55 + 0.45 * Math.sin(t * 8.5) : 0;
      writeLamp(
        buf,
        st.faceSlot,
        BASE_COLOR_RGB,
        (missionActive ? 0.14 : 0.2) + lit * 0.52 + wormholePulse * 0.46 + flash * 0.76 + attract * 0.38,
      );
      writeLamp(
        buf,
        st.ledSlot,
        BASE_COLOR_RGB,
        0.14 + lit * 0.92 + wormholePulse * 0.8 + flash * 0.76 + attract * 0.66,
      );
    }

    // 6. 18 Rollover Lane LEDs (6 Fuel Bargraph, 3 Re-Entry, 3 Engine, Space Warp, Inlanes, Outlanes, Bonus)
    const rollovers = SC_LAYOUT.rollovers;
    for (let i = 0; i < rollovers.length; i++) {
      const ro = rollovers[i];
      const flash = p.flashIntensity[ro.id] ?? 0;
      if (ro.group === 'fuel') {
        const isFuelTarget =
          missionTarget === 'fuel_chute' ||
          missionTarget === 'any_lanes' ||
          (missionTarget === 'spinners' && ro.fuelIndex <= 2);
        if (isFuelTarget) {
          writeLamp(
            buf,
            ro.slot,
            activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
            activeStrobeIntensity,
          );
          continue;
        }
        if (isAttract) {
          const wave = sq(0.5 + 0.5 * Math.sin(t * 5.4 - ro.fuelIndex * 0.75));
          writeLamp(buf, ro.slot, BASE_COLOR_RGB, 0.12 + wave * 0.96);
        } else {
          const fuelLit = ro.fuelIndex > 0 && ro.fuelIndex <= p.fuelLevel;
          // Top lit fuel lamp blinks during final 3s of its 15s decay window; segment 1 blinks urgently at 1 bar
          const isTopExpiring =
            fuelLit &&
            ro.fuelIndex === p.fuelLevel &&
            (p.fuelLevel === 1 || (p.fuelDecayTimerSec > 0 && p.fuelDecayTimerSec <= 3.0));
          const fuelBlink = isTopExpiring
            ? 0.22 + 0.82 * Math.abs(Math.sin(t * (p.fuelLevel === 1 ? 14.0 : 10.0)))
            : 1.0;
          writeLamp(
            buf,
            ro.slot,
            BASE_COLOR_RGB,
            (fuelLit ? 1.02 * fuelBlink : 0.1) + flash * 0.85,
          );
        }
        continue;
      }

      const isLaneTarget =
        missionTarget === 'any_lanes' ||
        (missionTarget === 'top_lanes' && ro.group === 'top') ||
        (missionTarget === 'launch_lanes' && ro.group === 'launch') ||
        (missionTarget === 'outlanes' && ro.group === 'outlane') ||
        (missionTarget === 'space_warp' && ro.group === 'warp');
      if (isLaneTarget) {
        writeLamp(
          buf,
          ro.slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          activeStrobeIntensity,
        );
        continue;
      }

      const lit = p.rolloverLit[ro.id] ? 1 : 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 6.0 - i * 0.75)) : 0;
      let featureBoost = 0;
      if (!isAttract) {
        if (ro.group === 'warp' && p.spaceWarpLit) {
          featureBoost = 0.78 + 0.3 * Math.sin(t * 7.5);
        } else if (ro.group === 'inlane' && p.spaceWarpLit) {
          featureBoost = 0.7 + 0.28 * Math.sin(t * 8.0);
        } else if (ro.group === 'outlane' && p.extraBallLit) {
          featureBoost = 0.65 + 0.48 * Math.abs(Math.sin(t * 11.0));
        } else if (ro.group === 'bonus' && p.bonusActive) {
          featureBoost = 0.68 + 0.24 * Math.sin(t * 6.0);
        }
      }
      writeLamp(
        buf,
        ro.slot,
        BASE_COLOR_RGB,
        0.12 + lit * 0.92 + featureBoost + flash * 0.8 + attract * 0.7,
      );
    }

    // 7. Launch Ramp Chevron Chase Lights (non-verbal high-contrast telltales!)
    // - Active mission requires Launch Ramp: ~3.5 Hz max-intensity cyan/white strobe + upward chase
    // - 5s Launch Reflex Shot: rapid white/yellow strobe
    // - Mission queued (awaiting start): bold high-contrast gold upward chase on Ramp_LED_0..2
    // - Active mission on another target: subdued/dim so required objective stands out
    const rampFlash = p.flashIntensity['left_ramp'] ?? 0;
    const launchReflexActive = !isAttract && p.reflexTimerSec > 0;
    const launchMissionStepNeedsRamp =
      !isAttract &&
      (missionTarget === 'launch_ramp' ||
        missionTarget === 'launch_lanes' ||
        missionTarget === 'launch_or_hyperspace');
    const missionQueuedWaitingStart =
      !isAttract && p.mission.activeMissionId === null;

    for (let i = 0; i < SC_LAYOUT.rampSlots.length; i++) {
      const slot = SC_LAYOUT.rampSlots[i];
      if (isAttract) {
        const chase = sq(0.5 + 0.5 * Math.sin(t * 6.4 - i * 1.15));
        writeLamp(buf, slot, SC_RAMP_AMBER_GOLD_RGB, 0.16 + chase * 0.78);
      } else if (launchMissionStepNeedsRamp) {
        const chaseStrobe = 0.5 + 0.5 * Math.sin(t * 22.0 - i * 1.15);
        const on = chaseStrobe > 0.35;
        writeLamp(
          buf,
          slot,
          on ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          on ? 2.6 : 0.14,
        );
      } else if (launchReflexActive) {
        const strobe = sq(0.5 + 0.5 * Math.sin(t * 24.0 - i * 1.4));
        writeLamp(buf, slot, SC_REFLEX_WHITE_YELLOW_RGB, 0.34 + strobe * 0.92 + rampFlash * 0.65);
      } else if (missionQueuedWaitingStart) {
        // High-contrast gold upward chase: sharp bright peak (max shader intensity) against dark trough (0.08)
        const wave = 0.5 + 0.5 * Math.sin(t * 10.0 - i * 1.45);
        const raw = 0.08 + wave * wave * wave * 2.2 + rampFlash * 0.65;
        writeLamp(buf, slot, SC_GOLD_QUEUED_RGB, raw);
      } else {
        writeLamp(buf, slot, SC_RAMP_AMBER_GOLD_RGB, 0.1 + rampFlash * 0.85);
      }
    }

    // 7b. Red Circular "Mission Active" Lamp on Launch Ramp (solid lit whenever a mission is running)
    if (isAttract) {
      writeLamp(
        buf,
        SC_LAYOUT.missionActiveSlot,
        SC_MISSION_RED_RGB,
        0.12 + 0.72 * sq(0.5 + 0.5 * Math.sin(t * 4.2)),
      );
    } else if (p.mission.activeMissionId !== null) {
      writeLamp(buf, SC_LAYOUT.missionActiveSlot, SC_MISSION_RED_RGB, 1.08);
    } else {
      writeLamp(buf, SC_LAYOUT.missionActiveSlot, SC_MISSION_RED_RGB, 0.08);
    }

    // 8. Concentric Outer 18-LED Blue Progress Ring (fills clockwise with Mission Progress Lights 0..17)
    const outerCount = SC_LAYOUT.outerCount;
    const outerAngles = SC_LAYOUT.outerRingAngles;
    const progressLit = p.mission.progressLights;
    for (let i = 0; i < outerCount; i++) {
      const angle = outerAngles[i];
      let raw: number;
      if (isAttract) {
        const w = 0.5 + 0.5 * Math.sin(t * 4.8 - angle * 2);
        raw = 0.12 + w * w * w * 1.02;
      } else if (p.gravityWellActive) {
        const vortex = sq(0.5 + 0.5 * Math.sin(t * 14.0 - angle * 3));
        raw = (i < progressLit ? 0.55 : 0.2) + vortex * 0.72;
      } else if (celeb > 0) {
        const spinBurst = sq(0.5 + 0.5 * Math.sin(t * 16.0 - angle * 3));
        raw = (i < progressLit ? 0.72 : 0.14) + spinBurst * 0.55 * celeb;
      } else {
        raw = i < progressLit ? 0.96 + 0.12 * Math.sin(t * 4.5 - i * 0.45) : 0.1;
      }
      writeLamp(buf, SC_LAYOUT.outerRingStart + i, SC_OUTER_RING_RGB, raw);
    }

    // 9. Concentric Inner 9-LED Orange Rank Ring (displays current Rank 1=Cadet .. 9=Fleet Admiral)
    const innerCount = SC_LAYOUT.innerCount;
    const innerAngles = SC_LAYOUT.innerRingAngles;
    const rankLitCount = Math.max(1, Math.min(innerCount, p.mission.rank));
    for (let i = 0; i < innerCount; i++) {
      const angle = innerAngles[i];
      let raw: number;
      if (isAttract) {
        const w = 0.5 + 0.5 * Math.sin(t * 4.4 + angle * 2);
        raw = 0.12 + w * w * w * 0.98;
      } else {
        const isRankLit = i < rankLitCount;
        const rankPulse = isRankLit
          ? 0.88 + 0.18 * Math.sin(t * 4.2 - i * 0.65)
          : 0.1;
        const celebWave =
          celeb > 0 ? celeb * 0.32 * (0.5 + 0.5 * Math.sin(t * 12.0 + angle * 2)) : 0;
        raw = rankPulse + celebWave;
      }
      writeLamp(buf, SC_LAYOUT.innerRingStart + i, SC_INNER_RING_RGB, raw);
    }

    // 10a. Retractable Green Center Post (short hit-limited shield; rapid green/amber warning pulse during final 3s or last hit)
    const centerPostFlash = p.flashIntensity['center_post'] ?? 0;
    if (p.centerPostUp) {
      const postWarning =
        (p.centerPostTimerSec > 0 && p.centerPostTimerSec <= 3.0) ||
        p.centerPostHitsRemaining <= 1;
      if (postWarning) {
        const blink = 0.5 + 0.5 * Math.sin(t * 22.0);
        const cpBase = SC_LAYOUT.centerPostSlot * 4;
        buf[cpBase] =
          SC_CENTER_POST_GREEN_RGB[0] + (SC_AMBER_RGB[0] - SC_CENTER_POST_GREEN_RGB[0]) * blink;
        buf[cpBase + 1] =
          SC_CENTER_POST_GREEN_RGB[1] + (SC_AMBER_RGB[1] - SC_CENTER_POST_GREEN_RGB[1]) * blink;
        buf[cpBase + 2] =
          SC_CENTER_POST_GREEN_RGB[2] + (SC_AMBER_RGB[2] - SC_CENTER_POST_GREEN_RGB[2]) * blink;
        buf[cpBase + 3] = clampLamp(0.32 + 0.84 * blink + centerPostFlash * 0.4);
      } else {
        writeLamp(
          buf,
          SC_LAYOUT.centerPostSlot,
          SC_CENTER_POST_GREEN_RGB,
          1.06 + centerPostFlash * 0.35,
        );
      }
    } else {
      writeLamp(buf, SC_LAYOUT.centerPostSlot, SC_CENTER_POST_GREEN_RGB, 0.08 + centerPostFlash * 0.5);
    }

    // 10b. Left Replay Lamp (timed earned Wormhole match, blinks final 3s); Right Replay Lamp dark (no free launch save)
    const redeployFlash = p.flashIntensity['redeploy'] ?? 0;
    let rightReplayRaw: number;
    let leftReplayRaw: number;
    if (isAttract) {
      rightReplayRaw = 0.14 + (0.5 + 0.5 * Math.sin(t * 3.8)) * 0.7;
      leftReplayRaw = 0.14 + (0.5 + 0.5 * Math.sin(t * 3.8 + Math.PI)) * 0.7;
    } else {
      rightReplayRaw = 0.08 + redeployFlash * 0.45;
      if (p.replayLit && p.replayTimerSec > 3.0) {
        leftReplayRaw = 1.08 + redeployFlash * 0.3;
      } else if (p.replayLit && p.replayTimerSec > 0) {
        leftReplayRaw = 0.14 + 0.98 * (0.5 + 0.5 * Math.sin(t * 22.0)) + redeployFlash * 0.35;
      } else {
        leftReplayRaw = 0.08 + redeployFlash * 0.65;
      }
    }
    writeLamp(buf, SC_LAYOUT.replayRightSlot, SC_REDEPLOY_EMERALD_RGB, rightReplayRaw);
    writeLamp(buf, SC_LAYOUT.replayLeftSlot, SC_REDEPLOY_EMERALD_RGB, leftReplayRaw);
    writeLamp(
      buf,
      SC_LAYOUT.redeploySlot,
      SC_REDEPLOY_EMERALD_RGB,
      Math.max(rightReplayRaw, leftReplayRaw),
    );

    // 10b2. 6 Yellow Deployment Arch Lights along the right plunger chute
    for (let i = 0; i < SC_LAYOUT.deployArchSlots.length; i++) {
      const slot = SC_LAYOUT.deployArchSlots[i];
      let raw: number;
      if (isAttract) {
        raw = 0.12 + sq(0.5 + 0.5 * Math.sin(t * 5.6 - i * 0.75)) * 0.92;
      } else if (p.deployArchFlashTimerSec > 0 && i < p.deployArchMaxTier) {
        raw = 0.35 + 0.85 * Math.abs(Math.sin(t * 22.0));
      } else if (p.inShooterLane && i < p.skillShotTier) {
        raw = 1.06;
      } else {
        raw = 0.08;
      }
      writeLamp(buf, slot, SC_YELLOW_RGB, raw);
    }

    // 10c. Left & Right Out-Lane Kickers (yellow triangles) + Purple Path Chase Triangles + Yellow Extra Ball Circular Lamps
    const leftKbFlash = p.flashIntensity['kickback_left'] ?? 0;
    const rightKbFlash = p.flashIntensity['kickback_right'] ?? 0;
    if (isAttract) {
      writeLamp(
        buf,
        SC_LAYOUT.kickbackLeftSlot,
        SC_YELLOW_RGB,
        0.14 + 0.72 * sq(0.5 + 0.5 * Math.sin(t * 4.4)),
      );
      writeLamp(
        buf,
        SC_LAYOUT.kickbackRightSlot,
        SC_YELLOW_RGB,
        0.14 + 0.72 * sq(0.5 + 0.5 * Math.sin(t * 4.4 + Math.PI)),
      );
    } else {
      writeLamp(
        buf,
        SC_LAYOUT.kickbackLeftSlot,
        SC_YELLOW_RGB,
        (p.kickbackLeftArmed ? 0.94 + 0.16 * Math.sin(t * 5.0) : 0.08) + leftKbFlash * 0.85,
      );
      writeLamp(
        buf,
        SC_LAYOUT.kickbackRightSlot,
        SC_YELLOW_RGB,
        (p.kickbackRightArmed ? 0.94 + 0.16 * Math.sin(t * 5.0) : 0.08) + rightKbFlash * 0.85,
      );
    }

    for (let i = 0; i < 3; i++) {
      const leftChase =
        isAttract
          ? 0.1 + 0.5 * sq(0.5 + 0.5 * Math.sin(t * 6.5 - i * 1.1))
          : p.kickbackLeftPathTimerSec > 0
            ? 0.25 + 0.92 * sq(0.5 + 0.5 * Math.sin(t * 22.0 - i * 1.35))
            : 0.08;
      const rightChase =
        isAttract
          ? 0.1 + 0.5 * sq(0.5 + 0.5 * Math.sin(t * 6.5 - i * 1.1 + Math.PI))
          : p.kickbackRightPathTimerSec > 0
            ? 0.25 + 0.92 * sq(0.5 + 0.5 * Math.sin(t * 22.0 - i * 1.35))
            : 0.08;
      writeLamp(buf, SC_LAYOUT.kickbackPathLeftSlots[i], SC_PURPLE_PATH_RGB, leftChase);
      writeLamp(buf, SC_LAYOUT.kickbackPathRightSlots[i], SC_PURPLE_PATH_RGB, rightChase);
    }

    const extraBallRaw = isAttract
      ? 0.12 + 0.65 * sq(0.5 + 0.5 * Math.sin(t * 5.0))
      : p.extraBallLit
        ? 0.72 + 0.44 * Math.abs(Math.sin(t * 10.5))
        : 0.08;
    writeLamp(buf, SC_LAYOUT.extraBallLeftSlot, SC_YELLOW_RGB, extraBallRaw);
    writeLamp(buf, SC_LAYOUT.extraBallRightSlot, SC_YELLOW_RGB, extraBallRaw);

    // 10d. 3 Color-Coded Wormholes (Red, Green, Yellow) + Dynamic Triangular Exit Arrow Lamps
    const wormholes = SC_LAYOUT.wormholes;
    const activeArrowRgb =
      SC_WORMHOLE_PALETTE_RGB[p.wormholeDestIndex % SC_WORMHOLE_PALETTE_RGB.length];
    for (let i = 0; i < wormholes.length; i++) {
      const w = wormholes[i];
      const flash = p.flashIntensity[w.id] ?? 0;
      const isMissionTargetWh =
        missionTarget === 'wormholes' ||
        (missionTarget === 'wormhole_1' && w.id === 'wormhole_1') ||
        (missionTarget === 'wormhole_2' && w.id === 'wormhole_2') ||
        (missionTarget === 'wormhole_3' && w.id === 'wormhole_3');

      if (isMissionTargetWh) {
        writeLamp(
          buf,
          w.slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : w.rgb,
          activeStrobeOn ? 2.6 : 0.22,
        );
        writeLamp(
          buf,
          w.arrowSlot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : w.rgb,
          activeStrobeOn ? 2.6 : 0.18,
        );
        continue;
      }

      let raw: number;
      if (isAttract) {
        raw = 0.16 + sq(0.5 + 0.5 * Math.sin(t * 4.6 - i * 2.1)) * 0.88;
      } else if (p.wormholeOpen) {
        if (i === p.wormholeDestIndex) {
          raw = 0.82 + 0.36 * Math.abs(Math.sin(t * 9.5)) + flash * 0.75;
        } else {
          raw = 0.42 + 0.16 * Math.sin(t * 4.2 + i) + flash * 0.8;
        }
      } else {
        raw = 0.16 + flash * 0.95;
      }
      writeLamp(buf, w.slot, w.rgb, raw);

      // Triangular Exit Arrow lamp in front of each wormhole dynamically matches active Exit Arrow color when Open!
      if (isAttract) {
        const attractCol = SC_WORMHOLE_PALETTE_RGB[(Math.floor(t * 1.2) + i) % 3];
        writeLamp(buf, w.arrowSlot, attractCol, 0.14 + 0.78 * sq(0.5 + 0.5 * Math.sin(t * 5.2 - i)));
      } else if (p.wormholeOpen) {
        writeLamp(
          buf,
          w.arrowSlot,
          activeArrowRgb,
          0.86 + 0.28 * Math.abs(Math.sin(t * 8.5)) + flash * 0.4,
        );
      } else {
        writeLamp(buf, w.arrowSlot, w.rgb, 0.06);
      }
    }

    // 10e. 4 Blue Hyperspace Ladder Lamps + 5s Reflex Shot Lamp + Hyperspace Chevron Chase
    const hsFlash = Math.max(
      p.flashIntensity['hyperspace'] ?? 0,
      p.flashIntensity['hyperspace_kickout'] ?? 0,
      Math.min(1, this.hyperspaceFlash),
    );
    const hsNeedsMission =
      !isAttract &&
      (missionTarget === 'hyperspace' ||
        missionTarget === 'launch_or_hyperspace' ||
        missionTarget === 'spinners');
    for (let i = 0; i < SC_LAYOUT.hyperspaceSlots.length; i++) {
      const slot = SC_LAYOUT.hyperspaceSlots[i];
      if (hsNeedsMission && (missionTarget === 'hyperspace' || missionTarget === 'launch_or_hyperspace')) {
        writeLamp(
          buf,
          slot,
          activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_HYPERSPACE_RGB,
          activeStrobeOn ? 2.6 : 0.18,
        );
        continue;
      }
      let raw: number;
      if (isAttract) {
        raw = 0.14 + sq(0.5 + 0.5 * Math.sin(t * 5.8 - i * 1.05)) * 0.92;
      } else {
        const isLit = i < p.hyperspaceLevel;
        const isExpiring =
          isLit && i === p.hyperspaceLevel - 1 && p.hyperspaceDecaySec > 0 && p.hyperspaceDecaySec <= 6.0;
        const solid = isLit
          ? isExpiring
            ? 0.22 + 0.82 * Math.abs(Math.sin(t * 14.0))
            : 0.98
          : 0.12;
        const burst =
          hsFlash > 0 ? hsFlash * (0.45 + 0.45 * Math.abs(Math.sin(t * 20.0 - i * 1.1))) : 0;
        raw = solid + burst;
      }
      writeLamp(buf, slot, SC_HYPERSPACE_RGB, raw);
    }

    // 5s Hyperspace Reflex Shot Lamp at chute entrance (rapid blink for 5s after eject)
    const hsReflexRaw = isAttract
      ? 0.12 + 0.6 * sq(0.5 + 0.5 * Math.sin(t * 6.0))
      : p.hyperspaceReflexTimerSec > 0
        ? 0.24 + 0.94 * Math.abs(Math.sin(t * 24.0))
        : 0.08;
    writeLamp(buf, SC_LAYOUT.hyperspaceReflexSlot, SC_REFLEX_WHITE_YELLOW_RGB, hsReflexRaw);

    // Hyperspace Chevron Chase Lights (~3.5 Hz cyan/white strobe whenever active mission requires Hyperspace or Spinners)
    for (let i = 0; i < SC_LAYOUT.hyperspaceChaseSlots.length; i++) {
      const slot = SC_LAYOUT.hyperspaceChaseSlots[i];
      if (isAttract) {
        writeLamp(
          buf,
          slot,
          SC_HYPERSPACE_RGB,
          0.12 + 0.72 * sq(0.5 + 0.5 * Math.sin(t * 6.2 - i * 1.2)),
        );
      } else if (hsNeedsMission) {
        const chaseStrobe = 0.5 + 0.5 * Math.sin(t * 22.0 - i * 1.15);
        const on = chaseStrobe > 0.35;
        writeLamp(
          buf,
          slot,
          on ? SC_STROBE_CYAN_WHITE_RGB : SC_RAMP_CYAN_GREEN_RGB,
          on ? 2.6 : 0.14,
        );
      } else {
        writeLamp(buf, slot, SC_HYPERSPACE_RGB, 0.1 + hsFlash * 0.75);
      }
    }

    // 10e2. Three Drop-Target Bank Ladder Lamps (Multiplier 2x/3x/5x/10x, Booster 4 modes, Medal L1/L2/L3)
    const writeLadder = (
      slots: readonly number[],
      rgb: LinearRgb,
      litMask: readonly boolean[],
      decaySec: number,
    ): void => {
      let highestLit = -1;
      for (let i = 0; i < litMask.length; i++) {
        if (litMask[i]) highestLit = i;
      }
      for (let i = 0; i < slots.length; i++) {
        let raw: number;
        if (isAttract) {
          raw = 0.12 + 0.76 * sq(0.5 + 0.5 * Math.sin(t * 5.2 - i * 0.95));
        } else if (litMask[i]) {
          const warn = i === highestLit && decaySec > 0 && decaySec <= 6.0;
          raw = warn ? 0.24 + 0.82 * Math.abs(Math.sin(t * 14.0)) : 1.02;
        } else {
          raw = 0.08;
        }
        writeLamp(buf, slots[i], rgb, raw);
      }
    };

    writeLadder(
      SC_LAYOUT.multLadderSlots,
      SC_MULT_LADDER_RGB,
      [
        p.multiplierIndex >= 1,
        p.multiplierIndex >= 2,
        p.multiplierIndex >= 3,
        p.multiplierIndex >= 4,
      ],
      p.multiplierDecayTimerSec,
    );
    writeLadder(
      SC_LAYOUT.boosterLadderSlots,
      SC_BOOSTER_LADDER_RGB,
      [p.flagsUpgraded, p.jackpotActive, p.bonusActive, p.bonusHold],
      p.boosterDecayTimerSec,
    );
    writeLadder(
      SC_LAYOUT.medalLadderSlots,
      SC_MEDAL_LADDER_RGB,
      [p.medalLevel >= 1, p.medalLevel >= 2, p.medalLevel >= 3],
      p.medalDecayTimerSec,
    );

    // 10f. Black Hole Kickout LED (`black_hole`)
    const bhFlash = Math.max(
      p.flashIntensity['black_hole'] ?? 0,
      p.flashIntensity['black_hole_kickout'] ?? 0,
      Math.min(1, this.blackHoleFlash),
    );
    if (missionTarget === 'black_hole') {
      writeLamp(
        buf,
        SC_LAYOUT.blackHoleSlot,
        activeStrobeOn ? SC_STROBE_CYAN_WHITE_RGB : SC_BLACK_HOLE_RGB,
        activeStrobeIntensity,
      );
    } else {
      writeLamp(
        buf,
        SC_LAYOUT.blackHoleSlot,
        SC_BLACK_HOLE_RGB,
        0.22 + 0.28 * sq(0.5 + 0.5 * Math.sin(t * 4.0)) + bhFlash * 0.95,
      );
    }

    // 10g. Center Red Gravity Well Core Lamp (bright pulsing red when Gravity Well active)
    const gwBase = SC_LAYOUT.gravityWellCoreSlot * 4;
    const gwFlash = Math.max(
      p.flashIntensity['gravity_well'] ?? 0,
      Math.min(1, this.gravityWellFlash),
    );
    if (p.gravityWellActive || gwFlash > 0) {
      const mix = 0.5 + 0.5 * Math.sin(t * 13.0);
      buf[gwBase] = SC_GW_RED_RGB[0] + (SC_GW_CRIMSON_HOT_RGB[0] - SC_GW_RED_RGB[0]) * mix;
      buf[gwBase + 1] = SC_GW_RED_RGB[1] + (SC_GW_CRIMSON_HOT_RGB[1] - SC_GW_RED_RGB[1]) * mix;
      buf[gwBase + 2] = SC_GW_RED_RGB[2] + (SC_GW_CRIMSON_HOT_RGB[2] - SC_GW_RED_RGB[2]) * mix;
      buf[gwBase + 3] = clampLamp(0.84 + 0.34 * Math.abs(Math.sin(t * 14.5)) + gwFlash * 0.4);
    } else if (isAttract) {
      const mix = 0.5 + 0.5 * Math.sin(t * 2.6);
      buf[gwBase] = SC_GW_RED_RGB[0];
      buf[gwBase + 1] = SC_GW_RED_RGB[1];
      buf[gwBase + 2] = SC_GW_RED_RGB[2];
      buf[gwBase + 3] = clampLamp(0.14 + mix * 0.58);
    } else {
      buf[gwBase] = SC_GW_RED_RGB[0];
      buf[gwBase + 1] = SC_GW_RED_RGB[1];
      buf[gwBase + 2] = SC_GW_RED_RGB[2];
      buf[gwBase + 3] = clampLamp(0.12 + celeb * 0.32);
    }

    return buf;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.physics.dispose();
  }

  public isGameActive(): boolean {
    return this.game.isGameActive();
  }

  public selectMachine(): { startedNewRun: boolean } {
    if (this.disposed) return { startedNewRun: false };
    const wasActive = this.game.isGameActive();
    this.game.selectMachine();
    const startedNewRun = !wasActive && this.game.isGameActive();
    if (startedNewRun) {
      this.celebration = 0;
      this.comboEnergy = 0;
      this.hyperspaceFlash = 0;
      this.gravityWellFlash = 0;
      this.blackHoleFlash = 0;
      this.clearScoreFeed();
    }
    return { startedNewRun };
  }

  public stepBackToArcade(): void {
    this.game.stepBackToArcade();
  }

  public setLeftFlipper(pressed: boolean): void {
    this.physics.setLeftFlipper(pressed);
  }

  public setRightFlipper(pressed: boolean): void {
    this.physics.setRightFlipper(pressed);
  }

  public setPlungerHeld(held: boolean): void {
    this.physics.setPlungerHeld(held);
  }

  public setPlungerPull(charge: number | null): void {
    this.physics.setPlungerPull(charge);
  }

  public nudge(direction: 'left' | 'right' | 'up'): {
    applied: boolean;
    warning: boolean;
    tilted: boolean;
  } {
    const res = this.physics.nudge(direction);
    if (res.tilted) {
      this.pushScoreFeed('TILT!', 0, 1, 'crimson');
    } else if (res.warning) {
      this.pushScoreFeed('DANGER!', 0, 1, 'gold');
    }
    return res;
  }

  public releaseAllInputs(): void {
    this.physics.releaseAllInputs();
  }

  public syncHighScoresFromServer(): Promise<HighScoreEntry[]> {
    return this.store.syncFromServer();
  }

  public isAwaitingNameEntry(): boolean {
    return this.game.isAwaitingNameEntry();
  }

  public submitHighScoreName(name: string): Promise<void> {
    return this.game.completeHighScoreEntry(name);
  }

  public skipHighScoreName(): void {
    this.game.skipHighScoreEntry();
  }

  public getMachineState(): MachineState {
    return this.game.getMachineState();
  }

  public getCurrentBallNumber(): number {
    return this.game.getCurrentBallNumber();
  }

  public getPlungerCharge(): number {
    return this.physics.getPlungerCharge();
  }

  public getRenderPayload(): MachineRenderPayload {
    this.renderPayload.physics = this.physics.getSnapshot();
    this.renderPayload.game = this.game.getSnapshot();
    return this.renderPayload;
  }

  public getLampBuffer(): Float32Array {
    return this.lampBuffer;
  }

  public getHudState(ctx: HudBuildContext): HolographicHudState {
    const g = this.game.getSnapshot();
    const p = this.physics.getSnapshot();
    const m = p.mission;
    const isLive = g.machineState === 'PLAYING' || g.machineState === 'BALL_SERVE_DELAY';
    const isGameOver = g.machineState === 'GAME_OVER';

    if (m.rank !== this.cachedRankNum) {
      this.cachedRankNum = m.rank;
      this.cachedRankLabel = `RANK: ${m.rankName}`;
    }

    // Telemetry Card is 100% dedicated to Mission Status during active play (never overwritten by transient table notices!)
    let headline = 'READY TO LAUNCH';
    let subtext: string | null = 'Press Enter to start 3-ball mission';
    let badgeLabel = 'SHOOT LEFT RAMP';
    let badgeTone: HudFeatureChipTone = 'gold';
    let missionCardMode: 'default' | 'queued' | 'active' = 'default';
    let missionProgressRatio: number | null = null;

    if (isGameOver) {
      headline = 'GAME OVER';
      subtext = 'Press Enter to play again';
      badgeLabel = m.rankName;
      badgeTone = 'gold';
    } else if (!isLive) {
      headline = 'READY TO LAUNCH';
      subtext = 'Press Enter to start 3-ball mission';
      badgeLabel = m.rankName;
      badgeTone = 'accent';
    } else if (p.inShooterLane || g.machineState === 'BALL_SERVE_DELAY') {
      // Ball at Plunger
      headline = 'SKILL SHOT READY';
      subtext = 'Soft-plunge 3rd yellow light (75K) or full launch';
      badgeLabel = '75K MAX';
      badgeTone = 'gold';
    } else if (m.activeMissionId !== null && m.activeMissionName !== null) {
      // Mission Currently Running — bright cyan/green border + live 3px progress fill
      missionCardMode = 'active';
      const stepCount = Math.max(1, m.stepCount);
      const stepTarget = Math.max(1, m.stepTarget);
      missionProgressRatio = Math.max(
        0,
        Math.min(1, (m.stepIndex + m.stepProgress / stepTarget) / stepCount),
      );
      headline =
        m.activeMissionId === 'maelstrom'
          ? `MAELSTROM — STAGE ${m.stepIndex + 1}/${stepCount}`
          : `ACTIVE: ${m.activeMissionName}`;
      subtext = m.stepObjective ?? 'Complete active mission objective';
      badgeLabel =
        m.stepTarget > 1
          ? `${m.stepProgress} / ${m.stepTarget}`
          : stepCount > 1
            ? `STEP ${m.stepIndex + 1}/${stepCount}`
            : `${m.stepProgress} / ${m.stepTarget}`;
      badgeTone = 'emerald';
    } else {
      // No Mission Started Yet (Queued / Idle) — amber accent border
      missionCardMode = 'queued';
      const queuedName = m.queuedMissionName ?? getMissionForRankAndSlot(m.rank, 'top').name;
      headline = `NEXT: ${queuedName}`;
      subtext = 'Shoot flashing Left Purple Ramp to start mission';
      badgeLabel = 'SHOOT LEFT RAMP';
      badgeTone = 'gold';
    }

    this.deckBadgeSlot.label = badgeLabel;
    this.deckBadgeSlot.tone = badgeTone;

    // Single highest-priority secondary perk pill for mobile deck header (never duplicates +N extra ball on ball orbs!)
    const difficultyTone: HudFeatureChipTone =
      p.difficultyLevel >= 4 ? 'crimson' : p.difficultyLevel >= 2 ? 'gold' : 'accent';
    this.activeDeckPerks.length = 0;
    if (isLive) {
      if (this.physics.isTilted()) {
        this.pushDeckPerk('TILT', 'crimson');
      } else if (p.gravityWellActive) {
        this.pushDeckPerk('GRAVITY WELL', 'crimson');
      } else if (p.centerPostUp) {
        this.pushDeckPerk('POST UP', 'emerald');
      } else if (p.replayLit && p.replayTimerSec > 0) {
        this.pushDeckPerk('REPLAY', 'emerald');
      } else if (p.difficultyLevel >= 1) {
        this.pushDeckPerk(p.difficultyLabel, difficultyTone);
      }
    }

    // Desktop right-wing feature status chips (concise table states)
    this.activeFeatureChips.length = 0;
    if (isLive) {
      if (p.difficultyLevel >= 1) {
        this.pushFeatureChip(p.difficultyLabel, difficultyTone);
      }
      if (p.gravityWellActive) {
        this.pushFeatureChip('GRAVITY WELL', 'crimson');
      }
      if (p.centerPostUp) {
        this.pushFeatureChip('POST UP', 'emerald');
      }
      if (p.wormholeOpen) {
        this.pushFeatureChip('WORMHOLE', 'accent');
      }
      if (p.replayLit && p.replayTimerSec > 0) {
        this.pushFeatureChip('REPLAY READY', 'emerald');
      }
    }

    // 6-segment FUEL bar synced 1:1 with playfield Fuel Chute lamps (last segment blinks at 1 bar)
    for (let i = 0; i < this.progressPips.length; i++) {
      this.progressPips[i].lit = isLive && i < p.fuelLevel;
      this.progressPips[i].blinking = isLive && p.fuelLevel === 1 && i === 0;
    }

    // BONUS readout + compact Jackpot readout when Booster Level 2 (Jackpot Active) is lit
    const displayBonus = isLive ? p.bonusPool : 0;
    const displayJackpotActive = isLive && p.jackpotActive;
    const displayJackpot = displayJackpotActive ? p.jackpotPool : 0;
    if (
      displayBonus !== this.cachedBonusPool ||
      displayJackpotActive !== this.cachedJackpotActive ||
      displayJackpot !== this.cachedJackpotPool
    ) {
      this.cachedBonusPool = displayBonus;
      this.cachedJackpotActive = displayJackpotActive;
      this.cachedJackpotPool = displayJackpot;
      const baseBonusText = displayBonus.toLocaleString('en-US');
      this.cachedBonusText = displayJackpotActive
        ? `${baseBonusText} · JKT ${formatCompactPoints(displayJackpot)}`
        : baseBonusText;
    }

    const scoreVersion = this.store.getVersion();
    if (scoreVersion !== this.cachedLeaderboardVersion) {
      this.cachedLeaderboardVersion = scoreVersion;
      const entries = this.store.getEntries();
      this.cachedLeaderboard = entries.slice(0, 10).map((e) => ({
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
    hud.gameState = g.machineState;
    hud.score = isGameOver ? g.lastScore : isLive ? g.score : g.lastScore;
    hud.multiplier = isLive ? Math.max(1, g.scoreMultiplier) : 1;
    hud.multiplierLabel = 'SCORE MOD';
    hud.ballNumber = Math.max(1, g.currentBallNumber || 1);
    hud.totalBalls = 3;
    hud.ballSaveActive = isLive && p.replayLit && p.replayTimerSec > 0;
    hud.extraBalls = isLive ? g.extraBallsBanked : 0;
    hud.featureChips = this.activeFeatureChips;
    hud.deckBadge = this.deckBadgeSlot;
    hud.deckPerks = this.activeDeckPerks;
    hud.rankLabel = this.cachedRankLabel;
    hud.missionCardMode = missionCardMode;
    hud.missionProgressRatio = missionProgressRatio;
    hud.scoreFeed = this.scoreFeed;
    hud.headline = headline;
    hud.subtext = subtext;
    hud.isEventCallout = false;
    hud.progressLabel = 'FUEL';
    hud.progressPips = this.progressPips;
    hud.secondaryLabel = 'BONUS';
    hud.secondaryValue = this.cachedBonusText;
    hud.leaderboard = this.cachedLeaderboard;
    hud.projectedRank = computeProjectedRank(
      g.score,
      g.highScores,
      isLive,
      isGameOver,
      g.lastRank,
    );
    hud.awaitingNameEntry = ctx.cameraMode === 'PLAY' && g.awaitingNameEntry;
    hud.achievedRank = g.lastRank;
    hud.finalScore = g.lastScore;
    hud.ballInShooterLane = isLive && p.ballActive && p.inShooterLane;
    hud.plungerCharge = p.plungerCharge;
    hud.tilted = isLive && this.physics.isTilted();

    return hud;
  }
}
