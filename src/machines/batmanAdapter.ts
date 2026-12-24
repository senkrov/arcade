import {
  BATMAN_HIGHSCORE_STORAGE_KEY,
  BatmanGameStateMachine,
  type BatmanGameSnapshot,
} from '../game/BatmanGameStateMachine';
import type { MachineState } from '../game/GameStateMachine';
import { HighScoreStore, type HighScoreEntry } from '../game/HighScoreStore';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import type {
  BatmanPhysicsEvent,
  BatmanPhysicsSnapshot,
} from '../physics/batmanTypes';
import {
  BATMAN_RAMP_VALUE_ORDER,
  BATMAN_TABLE,
  type BatmanRampValueId,
} from '../tables/batmanLayout';
import type {
  HolographicHudState,
  HudFeatureChip,
  HudFeatureChipTone,
  HudLeaderboardEntry,
  HudProgressPip,
  HudScoreFeedItem,
} from '../ui/holographicTypes';
import type { MachineManifest } from './registry';
import type { MachineAdapterInitOptions } from './spaceCadetAdapter';
import {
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

// Pre-computed Gotham linear RGB constants (zero per-frame allocations, zero Three.js dependency)
const BASE_COLOR_RGB: LinearRgb = [0, 0, 0];
const BM_TURBO_BUMPER_RGB = srgbHexToLinearRgb(0xff4d14);
const BM_SUPER_TURBO_RGB = srgbHexToLinearRgb(0xffae19);
const BM_INSERT_GOLD_RGB = srgbHexToLinearRgb(0xffcc23);
const BM_MUSEUM_VAULT_RGB = srgbHexToLinearRgb(0x38eaff);
const BM_BATCAVE_RGB = srgbHexToLinearRgb(0x38bdf8);
const BM_JOKER_EYE_RGB = srgbHexToLinearRgb(0xffdb1e);
const BM_JOKER_MOUTH_RGB = srgbHexToLinearRgb(0xff332d);
const BM_SHOOT_AGAIN_RGB = srgbHexToLinearRgb(0xff3d1e);
const BM_MYSTERY_SCOOP_RGB = srgbHexToLinearRgb(0x38f4a8);
const BM_SKILL_SHOT_RGB = srgbHexToLinearRgb(0xffd823);

const BM_RAMP_VALUE_INDEX: Readonly<Record<BatmanRampValueId, number>> = {
  '1_MILLION': BATMAN_RAMP_VALUE_ORDER.indexOf('1_MILLION'),
  SUPER_TURBOS: BATMAN_RAMP_VALUE_ORDER.indexOf('SUPER_TURBOS'),
  FAST_MONEY: BATMAN_RAMP_VALUE_ORDER.indexOf('FAST_MONEY'),
  MILLION_PLUS: BATMAN_RAMP_VALUE_ORDER.indexOf('MILLION_PLUS'),
  MAX_MULTIPLIER: BATMAN_RAMP_VALUE_ORDER.indexOf('MAX_MULTIPLIER'),
  INSTANT_2_BALL: BATMAN_RAMP_VALUE_ORDER.indexOf('INSTANT_2_BALL'),
};

interface BmSimpleLampMeta {
  readonly id: string;
  readonly slot: number;
}

interface BmRolloverLampMeta {
  readonly id: string;
  readonly topIndex: number;
  readonly slot: number;
}

interface BmStandupLampMeta {
  readonly id: string;
  readonly faceSlot: number;
  readonly ledSlot: number;
}

const BM_LAYOUT = (() => {
  const keys: string[] = [];
  const indices: Record<string, number> = {};
  const pushKey = (key: string): number => {
    const idx = keys.length;
    keys.push(key);
    indices[key] = idx;
    return idx;
  };

  // 1. Turbo bumpers (3)
  const bumpers: BmSimpleLampMeta[] = [];
  for (const b of BATMAN_TABLE.turboBumpers) {
    bumpers.push({ id: b.id, slot: pushKey(b.id) });
  }

  // 2. Slingshots (2)
  const slingshots: BmSimpleLampMeta[] = [];
  for (const s of BATMAN_TABLE.slingshots) {
    slingshots.push({ id: s.id, slot: pushKey(s.id) });
  }

  // 3. Rollover LEDs (7)
  const topIds = ['top_lane_1', 'top_lane_2', 'top_lane_3'];
  const rollovers: BmRolloverLampMeta[] = [];
  for (const r of BATMAN_TABLE.rolloverLanes) {
    rollovers.push({
      id: r.id,
      topIndex: topIds.indexOf(r.id),
      slot: pushKey(`rollover:${r.id}`),
    });
  }

  // 4. Standup target faces (6) & 5. Standup target LEDs (6)
  const rawStandupIds: string[] = [];
  const standupFaceSlots: number[] = [];
  for (const bank of BATMAN_TABLE.standupBanks) {
    for (const st of bank.targets) {
      rawStandupIds.push(st.id);
      standupFaceSlots.push(pushKey(`standup_target:${st.id}`));
    }
  }
  const standups: BmStandupLampMeta[] = [];
  for (let i = 0; i < rawStandupIds.length; i++) {
    const id = rawStandupIds[i];
    standups.push({
      id,
      faceSlot: standupFaceSlots[i],
      ledSlot: pushKey(`standup_led:${id}`),
    });
  }

  // 6. B-A-T-M-A-N inserts (6)
  const batmanInsertStart = keys.length;
  for (let i = 0; i < 6; i++) {
    pushKey(`batman_insert_${i}`);
  }

  // 7. Batcave ramp value LEDs (6)
  const rampValueStart = keys.length;
  for (let i = 0; i < 6; i++) {
    pushKey(`ramp_value_${i}`);
  }

  // 8. Bonus multiplier inserts (3)
  const bonusMults = [
    { mult: 2, slot: pushKey('bonus_mult_2') },
    { mult: 4, slot: pushKey('bonus_mult_4') },
    { mult: 6, slot: pushKey('bonus_mult_6') },
  ] as const;

  // 9. Gotham features (9)
  const museumDropWallSlot = pushKey('museum_drop_wall');
  const museumVaultSlot = pushKey('museum_vault');
  const batcaveInnerSlot = pushKey('batcave_inner');
  const jokerLeftEyeSlot = pushKey('joker_left_eye');
  const jokerRightEyeSlot = pushKey('joker_right_eye');
  const jokerMouthSlot = pushKey('joker_mouth');
  const shootAgainSlot = pushKey('shoot_again');
  const mysteryScoopSlot = pushKey('mystery_scoop');
  const skillShotSignSlot = pushKey('skill_shot_sign');

  const schema: MachineLampSchema = Object.freeze({
    count: keys.length,
    keys: Object.freeze(keys),
    indices: Object.freeze(indices),
  });

  return {
    schema,
    bumpers,
    slingshots,
    rollovers,
    standups,
    batmanInsertStart,
    rampValueStart,
    bonusMults,
    museumDropWallSlot,
    museumVaultSlot,
    batcaveInnerSlot,
    jokerLeftEyeSlot,
    jokerRightEyeSlot,
    jokerMouthSlot,
    shootAgainSlot,
    mysteryScoopSlot,
    skillShotSignSlot,
  };
})();

export const BATMAN_LAMP_SCHEMA: MachineLampSchema = BM_LAYOUT.schema;

const RAMP_LABELS: Record<BatmanRampValueId, string> = {
  '1_MILLION': '1,000,000 PTS',
  SUPER_TURBOS: '100K TURBOS',
  FAST_MONEY: 'FAST MONEY',
  MILLION_PLUS: 'MILLION PLUS',
  MAX_MULTIPLIER: '6× MULTIPLIER',
  INSTANT_2_BALL: 'INSTANT 2-BALL',
};

const BM_FEATURE_CALLOUT_SEC = 2.2;

interface BmCoord3 {
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

const BM_FEATURE_COORDS = (() => {
  const avg = (pts: ReadonlyArray<{ x: number; y: number }>, h = 0): BmCoord3 => {
    if (pts.length === 0) return { x: 0, y: 0, h };
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < pts.length; i++) {
      sx += pts[i].x;
      sy += pts[i].y;
    }
    return { x: sx / pts.length, y: sy / pts.length, h };
  };

  const rolloversById: Record<string, BmCoord3> = {};
  const topLanes: Array<{ x: number; y: number }> = [];
  for (const lane of BATMAN_TABLE.rolloverLanes) {
    rolloversById[lane.id] = { x: lane.x, y: lane.y, h: 0 };
    if (lane.group === 'top') topLanes.push(lane);
  }

  const standupBanks: Record<string, BmCoord3> = {};
  for (const bank of BATMAN_TABLE.standupBanks) {
    standupBanks[bank.id] = avg(bank.targets, 0);
  }

  return {
    rolloversById,
    topLanesCenter: avg(topLanes, 0),
    standupBanks,
    batcaveCrest: {
      x: BATMAN_TABLE.batcaveRamp.crestSensor.x,
      y: BATMAN_TABLE.batcaveRamp.crestSensor.y,
      h: 0.064,
    },
    jokerHoles: {
      leftEye: {
        x: BATMAN_TABLE.jokerRamp.holes.leftEye.x,
        y: BATMAN_TABLE.jokerRamp.holes.leftEye.y,
        h: 0.058,
      },
      rightEye: {
        x: BATMAN_TABLE.jokerRamp.holes.rightEye.x,
        y: BATMAN_TABLE.jokerRamp.holes.rightEye.y,
        h: 0.058,
      },
      mouth: {
        x: BATMAN_TABLE.jokerRamp.holes.mouth.x,
        y: BATMAN_TABLE.jokerRamp.holes.mouth.y,
        h: 0.052,
      },
    },
    mysteryScoop: {
      x: BATMAN_TABLE.mysteryScoop.x,
      y: BATMAN_TABLE.mysteryScoop.y,
      h: 0.01,
    },
    endBonus: { x: -0.02, y: 0.2, h: 0 },
  };
})();

const BATMAN_LETTERS = ['B', 'A', 'T', 'M', 'A', 'N'] as const;

const EMPTY_BM_EVENTS: BatmanPhysicsEvent[] = [];

export class BatmanMachineAdapter implements PinballMachineAdapter {
  public readonly id = 'batman_1991' as const;
  public readonly bayIndex: number;
  public readonly manifest: MachineManifest;
  public readonly lampSchema: MachineLampSchema = BATMAN_LAMP_SCHEMA;

  public readonly store: HighScoreStore;
  public readonly physics: BatmanPhysics;
  public readonly game: BatmanGameStateMachine;

  private disposed = false;

  private readonly lampBuffer = new Float32Array(BATMAN_LAMP_SCHEMA.count * 4);
  private readonly updateLampsBound: (timeSec: number) => Float32Array;
  private celebration = 0;
  private featureHeadline: string | null = null;
  private featureSubtext: string | null = null;
  private featureTimerSec = 0;

  private readonly renderPayload: {
    readonly kind: 'batman_1991';
    physics: BatmanPhysicsSnapshot;
    game: BatmanGameSnapshot;
    readonly lampSchema: MachineLampSchema;
    readonly updateLamps: (timeSec: number) => Float32Array;
  };

  private readonly progressPips: HudProgressPip[];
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
  private prevGameScore = 0;
  private readonly hudState: HolographicHudState;
  private cachedLeaderboardVersion = -1;
  private cachedLeaderboard: HudLeaderboardEntry[] = [];
  private cachedJackpotValue = -1;
  private cachedJackpotText = 'JACKPOT 2.0M';

  constructor(manifest: MachineManifest, options?: MachineAdapterInitOptions) {
    this.manifest = manifest;
    this.bayIndex = manifest.bayIndex;

    const nowFn = options?.nowFn ?? (() => new Date());
    const deferSaveUntilNamed = options?.deferHighScoreSave ?? false;

    this.store =
      options?.sharedStore ??
      new HighScoreStore(
        options?.storage,
        BATMAN_HIGHSCORE_STORAGE_KEY,
        {
          machineId: this.id,
          deferSaveUntilNamed,
          apiBaseUrl: options?.apiBaseUrl,
          fetchFn: options?.fetchFn,
        },
      );
    this.physics = new BatmanPhysics(options?.seed);
    this.game = new BatmanGameStateMachine(this.physics, this.store, nowFn);

    this.updateLampsBound = this.updateLamps.bind(this);

    this.renderPayload = {
      kind: 'batman_1991',
      physics: this.physics.getSnapshot(),
      game: this.game.getSnapshot(),
      lampSchema: BATMAN_LAMP_SCHEMA,
      updateLamps: this.updateLampsBound,
    };

    this.progressPips = BATMAN_LETTERS.map((letter) => ({
      lit: false,
      label: letter,
      color: '#fbbf24',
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
      multiplierLabel: 'BONUS MOD',
      ballNumber: 1,
      totalBalls: 3,
      ballSaveActive: false,
      extraBalls: 0,
      featureChips: this.activeFeatureChips,
      scoreFeed: this.scoreFeed,
      headline: 'READY TO PLAY',
      subtext: 'Press Enter to defend Gotham',
      isEventCallout: false,
      progressLabel: 'FLUGELHEIM LOCK',
      progressPips: this.progressPips,
      secondaryLabel: 'BATCAVE RAMP',
      secondaryValue: '1,000,000 PTS',
      leaderboard: this.cachedLeaderboard,
      projectedRank: null,
      awaitingNameEntry: false,
      achievedRank: null,
      finalScore: 0,
    };

    this.updateLamps(0);
  }

  public step(dt: number): BatmanPhysicsEvent[] {
    if (this.disposed) return EMPTY_BM_EVENTS;
    const events = this.game.update(dt);
    this.advanceVisualEffects(dt, events);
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

  private setFeatureCallout(
    headline: string,
    subtext: string,
    durationSec = BM_FEATURE_CALLOUT_SEC,
  ): void {
    this.featureHeadline = headline;
    this.featureSubtext = subtext;
    this.featureTimerSec = durationSec;
  }

  private clearFeatureCallout(): void {
    this.featureHeadline = null;
    this.featureSubtext = null;
    this.featureTimerSec = 0;
  }

  private clearScoreFeed(): void {
    this.scoreFeed.length = 0;
    this.prevGameScore = 0;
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

  private pushFeatureChip(label: string, tone: HudFeatureChipTone): void {
    const idx = this.activeFeatureChips.length;
    if (idx >= this.featureChipPool.length) return;
    const chip = this.featureChipPool[idx];
    chip.label = label;
    chip.tone = tone;
    this.activeFeatureChips.push(chip);
  }

  private advanceVisualEffects(dt: number, events: readonly BatmanPhysicsEvent[]): void {
    if (dt > 0) {
      if (this.celebration > 0) {
        this.celebration = Math.max(0, this.celebration - dt);
      }
      if (this.featureTimerSec > 0) {
        this.featureTimerSec = Math.max(0, this.featureTimerSec - dt);
        if (this.featureTimerSec <= 0) {
          this.featureHeadline = null;
          this.featureSubtext = null;
        }
      }
    }

    const nextScore = this.game.getSnapshot().score;
    const stepScoreDelta = Math.max(0, nextScore - this.prevGameScore);
    this.prevGameScore = nextScore;

    for (let i = 0; i < events.length; i++) {
      const evt = events[i];
      switch (evt.type) {
        case 'standup_hit':
          if (evt.bankId === 'young_jack' || evt.id.startsWith('young_jack_')) {
            this.pushScoreFeed('YOUNG JACK TARGET', evt.points, 1, 'accent', evt.x, evt.y, 0);
          } else if (evt.bankId === 'old_jack' || evt.id.startsWith('old_jack_')) {
            this.pushScoreFeed('OLD JACK TARGET', evt.points, 1, 'accent', evt.x, evt.y, 0);
          } else {
            this.pushScoreFeed('TARGET HIT', evt.points, 1, 'accent', evt.x, evt.y, 0);
          }
          break;
        case 'bumper_hit':
          if (evt.isSuper || this.physics.getSnapshot().superTurbosTimerSec > 0) {
            this.pushScoreFeed('100K SUPER TURBO', evt.points, 1, 'gold', evt.x, evt.y, 0);
          } else {
            this.pushScoreFeed('TURBO BUMPER', evt.points, 1, 'accent', evt.x, evt.y, 0);
          }
          break;
        case 'slingshot_hit':
          this.pushScoreFeed('SLINGSHOT', evt.points, 1, 'accent', evt.x, evt.y, 0);
          break;
        case 'rollover_hit': {
          if (evt.points > 0) {
            const lbl =
              evt.group === 'top'
                ? 'TOP LANE'
                : evt.group === 'inlane'
                  ? 'INLANE'
                  : 'OUTLANE';
            const rc = BM_FEATURE_COORDS.rolloversById[evt.id];
            this.pushScoreFeed(lbl, evt.points, 1, 'accent', rc?.x, rc?.y, 0);
          }
          break;
        }
        case 'museum_letter_hit':
          this.setFeatureCallout(
            `MUSEUM • ${'BATMAN'.slice(0, evt.letterIndex + 1)}`,
            'Spell B·A·T·M·A·N to drop vault wall',
            2.2,
          );
          this.pushScoreFeed(
            `MUSEUM (${'BATMAN'.slice(0, evt.letterIndex + 1)})`,
            evt.points,
            1,
            'gold',
            evt.x,
            evt.y,
            0,
          );
          break;
        case 'museum_wall_dropped':
          this.celebration = Math.max(this.celebration, 1.6);
          this.setFeatureCallout('MUSEUM VAULT OPEN!', 'Shoot upper-right Museum to lock balls!', 2.8);
          this.pushScoreFeed('MUSEUM VAULT OPEN!', 0, 1, 'gold');
          break;
        case 'multiball_started': {
          this.celebration = Math.max(this.celebration, 1.6);
          const lbl =
            evt.stage === 'three_ball'
              ? '3-BALL MULTIBALL!'
              : evt.source === 'instant_2_ball'
                ? 'INSTANT 2-BALL!'
                : '2-BALL MULTIBALL!';
          this.setFeatureCallout(lbl, 'Shoot center Batcave Ramp for Jackpot!', 2.8);
          this.pushScoreFeed(lbl, 0, 1, 'gold');
          break;
        }
        case 'batcave_ramp_completed': {
          this.celebration = Math.max(
            this.celebration,
            evt.award === 'MUSEUM_JACKPOT' ? 1.8 : 1.1,
          );
          const lbl =
            evt.award === 'MUSEUM_JACKPOT'
              ? 'MUSEUM JACKPOT!'
              : evt.award === 'VICTORY_LAP'
                ? 'VICTORY LAP!'
                : `BATCAVE • ${evt.callout}`;
          this.setFeatureCallout(
            lbl,
            evt.award === 'SUPER_TURBOS'
              ? 'Pop bumpers now score 100K each!'
              : evt.award === 'MILLION_PLUS'
                ? 'Chain Batcave Ramp for +1M each!'
                : 'Batcave ramp award collected!',
            2.6,
          );
          this.pushScoreFeed(
            lbl,
            evt.points,
            1,
            'gold',
            BM_FEATURE_COORDS.batcaveCrest.x,
            BM_FEATURE_COORDS.batcaveCrest.y,
            BM_FEATURE_COORDS.batcaveCrest.h,
          );
          break;
        }
        case 'joker_hole_hit': {
          this.celebration = Math.max(this.celebration, evt.litMouthPayout ? 1.4 : 0.9);
          const jc = BM_FEATURE_COORDS.jokerHoles[evt.hole];
          const lbl = evt.shootJokerStarted ? 'JOKER MOUTH 4M!' : `JOKER • ${evt.callout}`;
          const jokerSub = evt.litMouthPayout
            ? '4M Joker Mouth collected! Keep shooting!'
            : evt.callout.includes('MOUTH LIT')
              ? 'Both eyes lit — shoot Mouth for 4M!'
              : 'Light both Joker eyes to unlock 4M mouth!';
          this.setFeatureCallout(lbl, jokerSub, 2.6);
          this.pushScoreFeed(
            lbl,
            evt.points,
            1,
            'emerald',
            jc.x,
            jc.y,
            jc.h,
          );
          break;
        }
        case 'mystery_award': {
          this.celebration = Math.max(this.celebration, 1.0);
          const lbl = evt.doubleScore ? 'MYSTERY • DOUBLE SCORE!' : `MYSTERY • ${evt.callout}`;
          this.setFeatureCallout(lbl, 'Left Mystery Scoop awarded!', 2.6);
          this.pushScoreFeed(
            lbl,
            evt.doubleScore ? stepScoreDelta : evt.points,
            1,
            'emerald',
            BM_FEATURE_COORDS.mysteryScoop.x,
            BM_FEATURE_COORDS.mysteryScoop.y,
            BM_FEATURE_COORDS.mysteryScoop.h,
          );
          break;
        }
        case 'skill_shot_awarded': {
          this.celebration = Math.max(this.celebration, 1.0);
          const sc = BM_FEATURE_COORDS.rolloversById[evt.laneId] ?? BM_FEATURE_COORDS.topLanesCenter;
          this.setFeatureCallout(
            'SKILL SHOT!',
            `+${evt.points.toLocaleString('en-US')} lit top lane nailed!`,
            2.5,
          );
          this.pushScoreFeed('SKILL SHOT!', evt.points, 1, 'gold', sc.x, sc.y, 0);
          break;
        }
        case 'standup_bank_cleared': {
          this.celebration = Math.max(this.celebration, 1.0);
          const bc = BM_FEATURE_COORDS.standupBanks[evt.bankId];
          this.setFeatureCallout(evt.callout, 'Full target bank bonus collected!', 2.4);
          this.pushScoreFeed(evt.callout, evt.points, 1, 'gold', bc?.x, bc?.y, 0);
          break;
        }
        case 'top_lanes_cleared':
          this.celebration = Math.max(this.celebration, 1.0);
          this.setFeatureCallout(
            `${evt.bonusMultiplier}× BONUS MODIFIER!`,
            'End-of-ball bonus multiplied!',
            2.5,
          );
          this.pushScoreFeed(
            `${evt.bonusMultiplier}× BONUS MODIFIER`,
            evt.points,
            evt.bonusMultiplier,
            'gold',
            BM_FEATURE_COORDS.topLanesCenter.x,
            BM_FEATURE_COORDS.topLanesCenter.y,
            0,
          );
          break;
        case 'ball_saved':
          this.clearFeatureCallout();
          this.setFeatureCallout('BALL SAVED!', 'Shoot again — plunged early', 2.2);
          this.pushScoreFeed('BALL SAVED • SHOOT AGAIN', 0, 1, 'emerald');
          break;
        case 'ball_drained':
          if (evt.remainingActiveBalls === 0) {
            this.clearFeatureCallout();
            const pSnap = this.physics.getSnapshot();
            const endBonus = this.physics.isTilted()
              ? 0
              : pSnap.endOfBallBaseBonus * pSnap.bonusMultiplier;
            if (endBonus > 0) {
              this.pushScoreFeed(
                `END BONUS (${pSnap.bonusMultiplier}×)`,
                endBonus,
                pSnap.bonusMultiplier,
                'gold',
                BM_FEATURE_COORDS.endBonus.x,
                BM_FEATURE_COORDS.endBonus.y,
                0,
              );
            }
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
    const isMulti = !isAttract && p.multiballStage !== 'none';

    // 1. 3 Turbo Bumpers (fiery orange-red -> bright gold Super Turbos)
    const superActive = !isAttract && p.superTurbosTimerSec > 0;
    const superBoost = superActive ? 0.38 + 0.26 * Math.sin(t * 14.0) : 0;
    const bumperRgb = superActive ? BM_SUPER_TURBO_RGB : BM_TURBO_BUMPER_RGB;
    const bumpers = BM_LAYOUT.bumpers;
    for (let i = 0; i < bumpers.length; i++) {
      const b = bumpers[i];
      const flash = p.flashIntensity[b.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 5.0 + i * 1.9)) : 0;
      const celebWave =
        celeb > 0 ? celeb * 0.34 * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 9.5 - i * 1.4))) : 0;
      writeLamp(buf, b.slot, bumperRgb, 0.4 + flash * 0.85 + superBoost + attract * 0.58 + celebWave);
    }

    // 2. Left & Right Slingshots
    const slingshots = BM_LAYOUT.slingshots;
    for (let i = 0; i < slingshots.length; i++) {
      const s = slingshots[i];
      const flash = p.flashIntensity[s.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.4 + i * Math.PI)) : 0;
      const celebWave =
        celeb > 0 ? celeb * 0.28 * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 9.0 + i * Math.PI))) : 0;
      writeLamp(buf, s.slot, BASE_COLOR_RGB, 0.3 + flash * 0.85 + attract * 0.48 + celebWave);
    }

    // 3. 7 Rollover LEDs (Top Skill-Shot Lanes + Inlanes + Outlanes)
    const rollovers = BM_LAYOUT.rollovers;
    for (let i = 0; i < rollovers.length; i++) {
      const ro = rollovers[i];
      const isSkillLit =
        !isAttract && p.skillShotActive && ro.topIndex === p.skillShotLaneIndex;
      const lit = p.rolloverLit[ro.id] ? 1 : 0;
      const flash = p.flashIntensity[ro.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 5.8 - i * 0.9)) : 0;
      const skillBlink = isSkillLit ? 0.62 + 0.46 * Math.sin(t * 13.0) : 0;
      writeLamp(
        buf,
        ro.slot,
        BASE_COLOR_RGB,
        0.14 + lit * 0.92 + flash * 0.72 + skillBlink + attract * 0.66,
      );
    }

    // 4 & 5. 6 Standup Target Faces + 6 Standup Target LEDs (Young Jack & Old Jack)
    const standups = BM_LAYOUT.standups;
    for (let i = 0; i < standups.length; i++) {
      const st = standups[i];
      const lit = p.standupLit[st.id] ? 1 : 0;
      const flash = p.flashIntensity[st.id] ?? 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.5 + i * 0.8)) : 0;
      const celebWave =
        celeb > 0 ? celeb * 0.24 * (0.5 + 0.5 * Math.sin(t * 10.0 - i * 0.8)) : 0;
      writeLamp(
        buf,
        st.faceSlot,
        BASE_COLOR_RGB,
        0.2 + lit * 0.56 + flash * 0.76 + attract * 0.38 + celebWave * 0.5,
      );
      writeLamp(
        buf,
        st.ledSlot,
        BASE_COLOR_RGB,
        0.14 + lit * 0.92 + flash * 0.76 + attract * 0.62 + celebWave,
      );
    }

    // 6. 6 B-A-T-M-A-N Inserts (`batman_insert_0..5`)
    for (let i = 0; i < 6; i++) {
      const lit = !isAttract && i < p.batmanLettersLit ? 1 : 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 5.2 - i * 0.7)) : 0;
      const openPulse =
        !isAttract && p.museumWallDown ? 0.55 + 0.42 * Math.sin(t * 10.0 - i * 0.6) : 0;
      writeLamp(
        buf,
        BM_LAYOUT.batmanInsertStart + i,
        BM_INSERT_GOLD_RGB,
        0.12 + lit * 0.94 + openPulse + attract * 0.72,
      );
    }

    // 7. 6 Batcave Ramp Value LEDs (`ramp_value_0..5`)
    const activeRvIdx = BM_RAMP_VALUE_INDEX[p.currentRampValue] ?? 0;
    for (let i = 0; i < 6; i++) {
      const isCurrent = !isAttract && i === activeRvIdx;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.6 + i * 0.95)) : 0;
      const pulse = isCurrent ? 0.72 + 0.36 * Math.sin(t * 8.0) : 0;
      const multiWave = isMulti ? 0.28 + 0.18 * Math.sin(t * 11.0 - i * 0.8) : 0;
      writeLamp(
        buf,
        BM_LAYOUT.rampValueStart + i,
        BASE_COLOR_RGB,
        0.12 + pulse + multiWave + attract * 0.64,
      );
    }

    // 8. 3 Bonus Multiplier Inserts (`bonus_mult_2`, `bonus_mult_4`, `bonus_mult_6`)
    for (let i = 0; i < BM_LAYOUT.bonusMults.length; i++) {
      const bm = BM_LAYOUT.bonusMults[i];
      const lit = !isAttract && p.bonusMultiplier >= bm.mult ? 1 : 0;
      const attract = isAttract ? sq(0.5 + 0.5 * Math.sin(t * 4.2 + bm.mult)) : 0;
      writeLamp(buf, bm.slot, BASE_COLOR_RGB, 0.12 + lit * 0.94 + attract * 0.64);
    }

    // 9a. Flugelheim Museum Drop Wall & Vault LED
    const museumFlash = p.flashIntensity['museum'] ?? 0;
    writeLamp(
      buf,
      BM_LAYOUT.museumDropWallSlot,
      BASE_COLOR_RGB,
      0.22 + museumFlash * 0.82 + (isAttract ? 0.28 * (0.5 + 0.5 * Math.sin(t * 4.0)) : 0),
    );
    writeLamp(
      buf,
      BM_LAYOUT.museumVaultSlot,
      BM_MUSEUM_VAULT_RGB,
      !isAttract && p.museumWallDown
        ? 0.78 + 0.36 * Math.sin(t * 12.0)
        : 0.16 + (isAttract ? 0.42 * (0.5 + 0.5 * Math.sin(t * 3.5)) : 0),
    );

    // 9b. Batcave Inner LED
    const batcaveFlash = p.flashIntensity['batcave'] ?? 0;
    const jackpotPulse =
      !isAttract && (p.museumJackpotLit || p.victoryLapLit)
        ? 0.48 + 0.28 * Math.sin(t * 14.0)
        : 0;
    const batcaveAttract = isAttract ? 0.38 * (0.5 + 0.5 * Math.sin(t * 3.8)) : 0;
    const batcaveCeleb = celeb > 0 ? celeb * 0.28 * (0.5 + 0.5 * Math.sin(t * 12.0)) : 0;
    writeLamp(
      buf,
      BM_LAYOUT.batcaveInnerSlot,
      BM_BATCAVE_RGB,
      0.42 + batcaveFlash * 0.78 + jackpotPulse + batcaveAttract + batcaveCeleb,
    );

    // 9c. Joker Skee-Ball Ramp LEDs (Left Eye, Right Eye, Mouth)
    const jokerFlash = p.flashIntensity['joker'] ?? 0;
    const shootJokerPulse =
      !isAttract && p.shootJokerTimerSec > 0 ? 0.58 + 0.38 * Math.sin(t * 14.0) : 0;
    writeLamp(
      buf,
      BM_LAYOUT.jokerLeftEyeSlot,
      BM_JOKER_EYE_RGB,
      0.14 +
        (!isAttract && p.jokerLeftEyeLit ? 0.94 : 0) +
        jokerFlash * 0.72 +
        shootJokerPulse +
        (isAttract ? 0.58 * Math.max(0, Math.sin(t * 5.0)) : 0),
    );
    writeLamp(
      buf,
      BM_LAYOUT.jokerRightEyeSlot,
      BM_JOKER_EYE_RGB,
      0.14 +
        (!isAttract && p.jokerRightEyeLit ? 0.94 : 0) +
        jokerFlash * 0.72 +
        shootJokerPulse +
        (isAttract ? 0.58 * Math.max(0, Math.sin(t * 5.0 + 1.6)) : 0),
    );
    writeLamp(
      buf,
      BM_LAYOUT.jokerMouthSlot,
      BM_JOKER_MOUTH_RGB,
      0.14 +
        (!isAttract && p.jokerMouthLit ? 0.76 + 0.36 * Math.sin(t * 12.0) : 0) +
        jokerFlash * 0.76 +
        shootJokerPulse +
        (isAttract ? 0.62 * Math.max(0, Math.sin(t * 5.0 + 3.2)) : 0),
    );

    // 9d. Shoot Again Insert
    writeLamp(
      buf,
      BM_LAYOUT.shootAgainSlot,
      BM_SHOOT_AGAIN_RGB,
      !isAttract && p.shootAgainTimerSec > 0
        ? 0.68 + 0.46 * Math.abs(Math.sin(t * (p.shootAgainTimerSec < 2.5 ? 16.0 : 7.0)))
        : isAttract
          ? 0.18 + 0.44 * Math.max(0, Math.sin(t * 3.0))
          : 0.1,
    );

    // 9e. Left Mystery Scoop LED
    const mysteryFlash = p.flashIntensity['mystery'] ?? 0;
    writeLamp(
      buf,
      BM_LAYOUT.mysteryScoopSlot,
      BM_MYSTERY_SCOOP_RGB,
      0.24 + mysteryFlash * 0.85 + 0.28 * (0.5 + 0.5 * Math.sin(t * 5.2)),
    );

    // 9f. Skill Shot Sign
    writeLamp(
      buf,
      BM_LAYOUT.skillShotSignSlot,
      BM_SKILL_SHOT_RGB,
      p.skillShotActive || isAttract ? 0.58 + 0.48 * Math.abs(Math.sin(t * 6.5)) : 0.18,
    );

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
      this.clearFeatureCallout();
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
      this.game.pushCallout('TILT!', 'FLIPPERS LOCKED', 2.8, 6);
    } else if (res.warning) {
      this.game.pushCallout('DANGER!', 'WATCH THE TILT', 1.5, 5);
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

  public setAudioProfileBanner(label: string, flashCallout = true): void {
    this.game.setAudioProfileBanner(label, flashCallout);
  }

  public getLampBuffer(): Float32Array {
    return this.lampBuffer;
  }

  public getHudState(ctx: HudBuildContext): HolographicHudState {
    const g = this.game.getSnapshot();
    const p = this.physics.getSnapshot();
    const isLive = g.machineState === 'PLAYING' || g.machineState === 'BALL_SERVE_DELAY';
    const isGameOver = g.machineState === 'GAME_OVER';

    let ballInShooter = false;
    for (let i = 0; i < p.balls.length; i++) {
      const b = p.balls[i];
      if (b.visible && b.inShooterLane) {
        ballInShooter = true;
        break;
      }
    }

    let headline =
      p.batmanLettersLit > 0
        ? `SPELL B·A·T·M·A·N (${p.batmanLettersLit}/6)`
        : 'OPEN MUSEUM VAULT';
    let subtext: string | null = 'Hit Museum wall • Shoot Batcave Ramp';
    let isEventCallout = false;

    if (g.activeCallout) {
      headline = g.activeCallout.text;
      subtext =
        g.activeCallout.subtext && g.activeCallout.subtext.length > 0
          ? g.activeCallout.subtext
          : null;
      isEventCallout = !ballInShooter;
    } else if (isGameOver) {
      headline = 'GAME OVER';
      subtext = 'Press Enter to play again';
    } else if (!isLive) {
      headline = 'READY TO PLAY';
      subtext = 'Press Enter to defend Gotham';
    } else if (ballInShooter || g.machineState === 'BALL_SERVE_DELAY') {
      headline = p.skillShotActive ? 'SKILL SHOT READY' : 'HOLD SPACE TO LAUNCH';
      subtext = 'Hold Space • Flippers shift lit top lane';
    } else if (this.featureTimerSec > 0 && this.featureHeadline !== null) {
      headline = this.featureHeadline;
      subtext = this.featureSubtext;
      isEventCallout = true;
    } else if (p.victoryLapLit && p.multiballStage !== 'none') {
      headline = 'VICTORY LAP LIT';
      subtext = 'Shoot Batcave Ramp for 1.5M victory bonus';
      isEventCallout = true;
    } else if (p.multiballStage !== 'none') {
      headline = p.museumJackpotLit
        ? 'MUSEUM JACKPOT LIT!'
        : p.multiballStage === 'three_ball'
          ? '3-BALL MULTIBALL'
          : '2-BALL MULTIBALL';
      subtext = 'Shoot center Batcave Ramp for Jackpot';
      isEventCallout = true;
    } else if (p.shootJokerTimerSec > 0) {
      headline = 'SHOOT JOKER MOUTH!';
      subtext = 'Upper-left Joker mouth pays 4M';
      isEventCallout = true;
    } else if (p.museumWallDown) {
      headline = 'MUSEUM VAULT OPEN';
      subtext = `Shoot upper-right Museum to lock (${p.museumLockedCount}/2)`;
      isEventCallout = true;
    } else if (p.millionPlusTimerSec > 0) {
      headline = 'MILLION PLUS ACTIVE';
      subtext = 'Chain Batcave Ramp for +1M each';
      isEventCallout = true;
    } else if (p.superTurbosTimerSec > 0) {
      headline = '100K SUPER TURBOS';
      subtext = 'Pop bumpers score 100K each!';
      isEventCallout = true;
    } else if (p.fastMoneyTimerSec > 0) {
      headline = 'FAST MONEY ACTIVE';
      subtext = 'All switches pay bonus cash!';
      isEventCallout = true;
    }

    this.activeFeatureChips.length = 0;
    if (isLive) {
      if (ballInShooter && p.skillShotActive) {
        this.pushFeatureChip('SKILL SHOT', 'gold');
      }
      if (p.superTurbosTimerSec > 0) {
        this.pushFeatureChip('100K TURBOS', 'gold');
      }
      if (p.museumWallDown) {
        this.pushFeatureChip('FLUGELHEIM LOCK', 'accent');
      }
      if (p.shootJokerTimerSec > 0) {
        this.pushFeatureChip('JOKER 4M LIT', 'emerald');
      }
      if (p.fastMoneyTimerSec > 0) {
        this.pushFeatureChip('FAST MONEY', 'gold');
      }
      if (p.millionPlusTimerSec > 0) {
        this.pushFeatureChip('MILLION PLUS', 'gold');
      }
    }

    for (let i = 0; i < this.progressPips.length; i++) {
      this.progressPips[i].lit = isLive && (i < p.batmanLettersLit || p.museumWallDown);
    }

    let rampValue = RAMP_LABELS[p.currentRampValue] ?? '1,000,000 PTS';
    if (isLive && p.museumJackpotLit) {
      if (p.museumJackpotValue !== this.cachedJackpotValue) {
        this.cachedJackpotValue = p.museumJackpotValue;
        this.cachedJackpotText = `JACKPOT ${(p.museumJackpotValue / 1_000_000).toFixed(1)}M`;
      }
      rampValue = this.cachedJackpotText;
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
    hud.multiplier = isLive ? Math.max(1, p.bonusMultiplier) : 1;
    hud.multiplierLabel = 'BONUS MOD';
    hud.ballNumber = Math.max(1, g.currentBallNumber || 1);
    hud.totalBalls = 3;
    hud.ballSaveActive = isLive && p.shootAgainTimerSec > 0;
    hud.extraBalls = 0;
    hud.featureChips = this.activeFeatureChips;
    hud.scoreFeed = this.scoreFeed;
    hud.headline = headline;
    hud.subtext = subtext;
    hud.isEventCallout = isEventCallout;
    hud.progressLabel = isLive && p.museumWallDown ? 'FLUGELHEIM OPEN' : 'FLUGELHEIM LOCK';
    hud.progressPips = this.progressPips;
    hud.secondaryLabel = 'BATCAVE RAMP';
    hud.secondaryValue = rampValue;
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
    hud.ballInShooterLane = isLive && ballInShooter;
    hud.plungerCharge = p.plungerCharge;
    hud.tilted = isLive && this.physics.isTilted();

    return hud;
  }
}
