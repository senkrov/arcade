import {
  ArcadeCrtIdleShellAdapter,
  drawDefaultCrtAttractPlaceholder,
  type ArcadeCrtAdapterInitOptions,
  type ArcadeCrtAttractRenderer,
  type ArcadeCrtAudioEvent,
} from '../arcade/core';
import {
  GALAGA_HIGHSCORE_STORAGE_KEY,
  createGalagaAdapter,
  renderGalagaShellAttract,
} from '../arcade/galaga';
import {
  VIDEO_POKER_HIGHSCORE_STORAGE_KEY,
  VP_LOGICAL_HEIGHT,
  VP_LOGICAL_WIDTH,
  createVideoPokerAdapter,
  renderVideoPokerShellAttract,
} from '../arcade/videoPoker';
import { TABLE } from '../config/tableLayout';
import {
  BATMAN_HIGHSCORE_STORAGE_KEY,
  type BatmanGameSnapshot,
  type BatmanGameStateMachine,
} from '../game/BatmanGameStateMachine';
import type { CameraMode, GameSnapshot, GameStateMachine, MachineState } from '../game/GameStateMachine';
import {
  HighScoreStore,
  type HighScoreEntry,
  type StorageLike,
} from '../game/HighScoreStore';
import type { BatmanPhysics } from '../physics/BatmanPhysics';
import type { PinballPhysics } from '../physics/PinballPhysics';
import type { BatmanPhysicsEvent, BatmanPhysicsSnapshot } from '../physics/batmanTypes';
import type { DropTargetState, PhysicsEvent, PhysicsSnapshot, SpinnerState } from '../physics/types';
import { BATMAN_TABLE } from '../tables/batmanLayout';
import type {
  HolographicHudState,
  HudFeatureChip,
  HudLeaderboardEntry,
  HudProgressPip,
} from '../ui/holographicTypes';
import { BATMAN_LAMP_SCHEMA, BatmanMachineAdapter } from './batmanAdapter';
import {
  ARCADE_BAYS,
  BAY_SPACING,
  MACHINE_REGISTRY,
  buildBayConfigs,
  buildMachinePath,
  computeBayWorldX,
  getMachineManifest,
  getMachineSlug,
  getManifestAccentColorHex,
  getManifestControlScheme,
  getManifestMachineKind,
  getManifestPlayCameraProfile,
  normalizeMachineManifests,
  resolveMachineFromPathname,
  type MachineBayConfig,
  type MachineControlScheme,
  type MachineId,
  type MachineKind,
  type MachineManifest,
  type PlayCameraProfile,
} from './registry';
import {
  SPACE_CADET_HIGHSCORE_STORAGE_KEY,
  SPACE_CADET_LAMP_SCHEMA,
  SpaceCadetMachineAdapter,
  type MachineAdapterInitOptions,
} from './spaceCadetAdapter';
import type {
  AnyMachineEvent,
  ArcadeMachineAdapter,
  HudBuildContext,
  MachineHydrationTier,
  MachineLampSchema,
  MachineRenderPayload,
  NudgeDirection,
  NudgeResult,
  PinballMachineAdapter,
} from './types';

export {
  ARCADE_BAYS,
  BAY_SPACING,
  BatmanMachineAdapter,
  MACHINE_REGISTRY,
  SpaceCadetMachineAdapter,
  buildBayConfigs,
  buildMachinePath,
  computeBayWorldX,
  getMachineManifest,
  getMachineSlug,
  getManifestAccentColorHex,
  getManifestControlScheme,
  getManifestMachineKind,
  getManifestPlayCameraProfile,
  normalizeMachineManifests,
  resolveMachineFromPathname,
  type AnyMachineEvent,
  type ArcadeMachineAdapter,
  type HudBuildContext,
  type MachineAdapterInitOptions,
  type MachineBayConfig,
  type MachineControlScheme,
  type MachineHydrationTier,
  type MachineId,
  type MachineKind,
  type MachineManifest,
  type MachineRenderPayload,
  type NudgeDirection,
  type NudgeResult,
  type PinballMachineAdapter,
  type PlayCameraProfile,
};

export interface ArcadeHubStepResult {
  eventsByMachine: Readonly<Partial<Record<MachineId, readonly AnyMachineEvent[]>>>;
  machine1Events: PhysicsEvent[];
  machine2Events: BatmanPhysicsEvent[];
}

export interface ArcadeHubSnapshot {
  cameraMode: CameraMode;
  activeMachineId: MachineId;
  focusedMachineId: MachineId;
  machines: Readonly<Partial<Record<MachineId, MachineRenderPayload>>>;
  // Preserved for existing test suites (batmanRules.test.ts, scoreServer.test.ts):
  machine1Physics: PhysicsSnapshot;
  machine1Game: GameSnapshot;
  machine2Physics: BatmanPhysicsSnapshot;
  machine2Game: BatmanGameSnapshot;
}

export type MachineAdapterFactory = (
  manifest: MachineManifest,
  options?: MachineAdapterInitOptions & ArcadeCrtAdapterInitOptions,
) => ArcadeMachineAdapter;

export interface ArcadeHubOptions {
  manifests?: readonly MachineManifest[];
  initialFocusedId?: MachineId;
  lazyPhysics?: boolean;
  maxHydratedMachines?: number;
  storage?: StorageLike | null;
  seed1?: number;
  seed2?: number;
  seeds?: Partial<Record<MachineId, number>>;
  nowFn?: () => Date;
  deferHighScoreSave?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
  /** Default auto-fire setting for upright `arcade-crt` cabinets (true on touch devices, false on desktop) */
  defaultArcadeAutoFire?: boolean;
  /** Optional custom adapter factories (used by SDK v2 upright cabinets & unit tests) */
  adapterFactories?: Partial<Record<string, MachineAdapterFactory>>;
  /** Optional custom Lobby attract renderers for unhydrated `arcade-crt` SHELL bays */
  arcadeAttractRenderers?: Partial<Record<string, ArcadeCrtAttractRenderer>>;
}

const MACHINE_ADAPTER_FACTORIES: Record<string, MachineAdapterFactory> = {
  space_cadet: (manifest, opts) => new SpaceCadetMachineAdapter(manifest, opts),
  batman_1991: (manifest, opts) => new BatmanMachineAdapter(manifest, opts),
  galaga_1981: (manifest, opts) => createGalagaAdapter(manifest, opts),
  video_poker: (manifest, opts) => createVideoPokerAdapter(manifest, opts),
};

const ARCADE_ATTRACT_RENDERERS: Record<string, ArcadeCrtAttractRenderer> = {
  galaga_1981: renderGalagaShellAttract,
  video_poker: renderVideoPokerShellAttract,
};

/** Register a reusable adapter factory (e.g. an `arcade-crt` cabinet) into ArcadeHub. */
export function registerMachineAdapterFactory(
  id: MachineId | string,
  factory: MachineAdapterFactory,
  attractRenderer?: ArcadeCrtAttractRenderer,
): void {
  MACHINE_ADAPTER_FACTORIES[id] = factory;
  if (attractRenderer) {
    ARCADE_ATTRACT_RENDERERS[id] = attractRenderer;
  }
}

const EMPTY_M1_EVENTS: PhysicsEvent[] = [];
const EMPTY_M2_EVENTS: BatmanPhysicsEvent[] = [];
const EMPTY_CRT_EVENTS: readonly ArcadeCrtAudioEvent[] = Object.freeze([]);
const EMPTY_FEATURE_CHIPS: HudFeatureChip[] = [];

const SC_SHELL_FUEL_COLORS = [
  '#fde047',
  '#facc15',
  '#fb923c',
  '#f97316',
  '#f43f5e',
  '#e879f9',
] as const;

const BM_SHELL_LETTERS = ['B', 'A', 'T', 'M', 'A', 'N'] as const;

function createIdleSpaceCadetPhysicsSnapshot(): PhysicsSnapshot {
  const dropTargets: Record<string, DropTargetState> = {};
  for (const bank of TABLE.dropTargetBanks) {
    for (const target of bank.targets) {
      dropTargets[target.id] = {
        id: target.id,
        bankId: bank.id,
        isDown: false,
        dropAmount: 0,
      };
    }
  }
  const spinners: Record<string, SpinnerState> = {};
  for (const sp of TABLE.spinners) {
    spinners[sp.id] = {
      id: sp.id,
      angle: 0,
      angularVelocity: 0,
      lastBallSpeed: 0,
      accumulatedHalfRev: 0,
    };
  }
  return {
    ballActive: false,
    ballX: TABLE.plunger.x,
    ballY: TABLE.plunger.ballSpawnY,
    ballHeight: 0,
    ballVx: 0,
    ballVy: 0,
    ballLayer: 'playfield',
    inShooterLane: false,
    plungerSettled: false,
    ballCaptured: false,
    leftFlipperAngle: TABLE.flippers.left.restAngle,
    rightFlipperAngle: TABLE.flippers.right.restAngle,
    plungerCharge: 0,
    plungerOffset: 0,
    dropTargets,
    standupLit: {},
    rolloverLit: {},
    spinners,
    scoreMultiplier: 1,
    multiplierIndex: 0,
    multiplierDecayTimerSec: 0,
    attackBumperTier: 0,
    launchBumperTier: 0,
    hyperspaceLevel: 0,
    hyperspaceDecaySec: 0,
    hyperspaceReflexTimerSec: 0,
    gravityWellActive: false,
    centerPostUp: false,
    centerPostTimerSec: 0,
    centerPostHitsRemaining: 0,
    kickbackLeftArmed: false,
    kickbackRightArmed: false,
    kickbackLeftPathTimerSec: 0,
    kickbackRightPathTimerSec: 0,
    extraBallLit: false,
    redeployTimerSec: 0,
    replayLit: false,
    replayTimerSec: 0,
    wormholeOpen: false,
    wormholeDestIndex: 0,
    fuelLevel: 6,
    fuelDecayTimerSec: 12,
    flagsUpgraded: false,
    jackpotActive: false,
    bonusActive: false,
    bonusHold: false,
    boosterDecayTimerSec: 0,
    medalLevel: 0,
    medalDecayTimerSec: 0,
    bonusPool: 0,
    jackpotPool: 0,
    spaceWarpLit: false,
    reflexTimerSec: 0,
    skillShotTier: 0,
    deployArchFlashTimerSec: 0,
    deployArchMaxTier: 0,
    difficultyLevel: 0,
    difficultyLabel: 'STANDARD',
    difficultyIntensity: 0,
    gravityScale: 1,
    mission: {
      rank: 1,
      rankName: 'CADET',
      progressLights: 0,
      queuedSlot: null,
      queuedMissionId: null,
      queuedMissionName: null,
      activeMissionId: null,
      activeMissionName: null,
      stepIndex: 0,
      stepCount: 0,
      stepProgress: 0,
      stepTarget: 0,
      stepObjective: null,
      lampTarget: 'none',
    },
    flashIntensity: {},
  };
}

function createIdleBatmanPhysicsSnapshot(): BatmanPhysicsSnapshot {
  return {
    balls: [],
    activeBallCount: 0,
    leftFlipperAngle: BATMAN_TABLE.flippers.left.restAngle,
    rightFlipperAngle: BATMAN_TABLE.flippers.right.restAngle,
    plungerOffset: 0,
    plungerCharge: 0,
    batmanLettersLit: 0,
    museumWallDown: false,
    museumWallDropAmount: 0,
    museumLockedCount: 0,
    multiballStage: 'none',
    museumJackpotLit: false,
    museumJackpotValue: 2_000_000,
    victoryLapLit: false,
    diverterSide: 'left',
    currentRampValue: '1_MILLION',
    superTurbosTimerSec: 0,
    fastMoneyTimerSec: 0,
    millionPlusTimerSec: 0,
    millionPlusChain: 0,
    jokerLeftEyeLit: false,
    jokerRightEyeLit: false,
    jokerMouthLit: false,
    shootJokerTimerSec: 0,
    rolloverLit: {},
    skillShotActive: false,
    skillShotLaneIndex: 1,
    bonusMultiplier: 1,
    endOfBallBaseBonus: 0,
    shootAgainTimerSec: 0,
    standupLit: {},
    flashIntensity: {},
  };
}

function resolveKindForManifest(manifest: MachineManifest): 'space_cadet' | 'batman_1991' {
  if (manifest.id === 'batman_1991') return 'batman_1991';
  if (manifest.id === 'space_cadet') return 'space_cadet';
  if (String(manifest.id).toLowerCase().includes('batman')) return 'batman_1991';
  return manifest.bayIndex % 2 === 1 ? 'batman_1991' : 'space_cadet';
}

function resolveStorageKeyForManifest(manifest: MachineManifest): string {
  if (manifest.id === 'space_cadet') return SPACE_CADET_HIGHSCORE_STORAGE_KEY;
  if (manifest.id === 'batman_1991') return BATMAN_HIGHSCORE_STORAGE_KEY;
  if (manifest.id === 'galaga_1981') return GALAGA_HIGHSCORE_STORAGE_KEY;
  if (manifest.id === 'video_poker') return VIDEO_POKER_HIGHSCORE_STORAGE_KEY;
  return `arcade_${manifest.id}_highscores_v2`;
}

function createCanonicalStoreForManifest(
  manifest: MachineManifest,
  options: ArcadeHubOptions | undefined,
): HighScoreStore {
  const storageKey = resolveStorageKeyForManifest(manifest);
  // Migrate any legacy Galaga SHELL storage entries if primary key is empty
  if (manifest.id === 'galaga_1981') {
    const targetStorage =
      options?.storage !== undefined
        ? options.storage
        : typeof window !== 'undefined' && window.localStorage
          ? window.localStorage
          : null;
    if (targetStorage) {
      try {
        const legacyKey = 'arcade_galaga_1981_highscores_v2';
        if (!targetStorage.getItem(storageKey)) {
          const legacyRaw = targetStorage.getItem(legacyKey);
          if (legacyRaw) {
            targetStorage.setItem(storageKey, legacyRaw);
          }
        }
      } catch {
        // Ignore restricted storage errors
      }
    }
  }
  return new HighScoreStore(options?.storage, storageKey, {
    machineId: manifest.id,
    deferSaveUntilNamed: Boolean(options?.deferHighScoreSave),
    apiBaseUrl: options?.apiBaseUrl,
    fetchFn: options?.fetchFn,
  });
}

/**
 * Lightweight zero-Rapier IDLE attract shell entry for unhydrated bays.
 * Allocates zero RAPIER.World WASM state while supporting HighScoreStore server sync,
 * attract timer progression, HUD leaderboard display, and attract lamp buffer waves.
 */
class IdleShellMachineAdapter implements PinballMachineAdapter {
  public readonly id: MachineId;
  public readonly bayIndex: number;
  public readonly manifest: MachineManifest;
  public readonly kind: 'space_cadet' | 'batman_1991';
  public readonly lampSchema: MachineLampSchema;
  public readonly store: HighScoreStore;

  public pendingAudioProfileBanner: { label: string; flashCallout: boolean } | null = null;

  private attractElapsedSec = 0;
  private lastScore = 0;
  private lastRunDurationMs = 0;
  private lastRank: number | null = null;
  private audioProfileLabel = 'SYNTH';

  private readonly lampBuffer: Float32Array;
  private readonly updateLampsBound: (timeSec: number) => Float32Array;
  private readonly scPhysicsSnapshot: PhysicsSnapshot | null;
  private readonly scGameSnapshot: GameSnapshot | null;
  private readonly bmPhysicsSnapshot: BatmanPhysicsSnapshot | null;
  private readonly bmGameSnapshot: BatmanGameSnapshot | null;
  private readonly renderPayload: MachineRenderPayload;

  private readonly progressPips: HudProgressPip[];
  private readonly hudState: HolographicHudState;
  private cachedLeaderboardVersion = -1;
  private cachedLeaderboard: HudLeaderboardEntry[] = [];
  private readonly onSelectHydrate: (id: MachineId) => PinballMachineAdapter;

  constructor(
    manifest: MachineManifest,
    options: ArcadeHubOptions | undefined,
    onSelectHydrate: (id: MachineId) => PinballMachineAdapter,
    sharedStore?: HighScoreStore,
  ) {
    this.manifest = manifest;
    this.id = manifest.id;
    this.bayIndex = manifest.bayIndex;
    this.kind = resolveKindForManifest(manifest);
    this.onSelectHydrate = onSelectHydrate;

    this.lampSchema =
      this.kind === 'batman_1991' ? BATMAN_LAMP_SCHEMA : SPACE_CADET_LAMP_SCHEMA;
    this.lampBuffer = new Float32Array(this.lampSchema.count * 4);
    this.updateLampsBound = this.updateLamps.bind(this);

    this.store = sharedStore ?? createCanonicalStoreForManifest(manifest, options);

    if (this.kind === 'batman_1991') {
      this.scPhysicsSnapshot = null;
      this.scGameSnapshot = null;
      this.bmPhysicsSnapshot = createIdleBatmanPhysicsSnapshot();
      this.bmGameSnapshot = {
        machineState: 'IDLE',
        cameraMode: 'ARCADE',
        score: 0,
        lastScore: 0,
        lastRunDurationMs: 0,
        lastRank: null,
        awaitingNameEntry: false,
        runElapsedMs: 0,
        currentBallNumber: 0,
        ballsInTray: BATMAN_TABLE.ballsPerGame,
        attractElapsedSec: 0,
        highScores: this.store.getEntries(),
        activeCallout: null,
        audioProfileLabel: this.audioProfileLabel,
      };
      this.renderPayload = {
        kind: 'batman_1991',
        physics: this.bmPhysicsSnapshot,
        game: this.bmGameSnapshot,
        lampSchema: this.lampSchema,
        updateLamps: this.updateLampsBound,
      };
      this.progressPips = BM_SHELL_LETTERS.map((letter) => ({
        lit: false,
        label: letter,
        color: '#fbbf24',
      }));
    } else {
      this.bmPhysicsSnapshot = null;
      this.bmGameSnapshot = null;
      this.scPhysicsSnapshot = createIdleSpaceCadetPhysicsSnapshot();
      this.scGameSnapshot = {
        machineState: 'IDLE',
        cameraMode: 'ARCADE',
        score: 0,
        lastScore: 0,
        lastRunDurationMs: 0,
        lastRank: null,
        awaitingNameEntry: false,
        runElapsedMs: 0,
        currentBallNumber: 0,
        ballsInTray: TABLE.ballsPerGame,
        attractElapsedSec: 0,
        highScores: this.store.getEntries(),
        scoreMultiplier: 1,
        calloutText: null,
        calloutSubtext: null,
        extraBallsBanked: 0,
      };
      this.renderPayload = {
        kind: 'space_cadet',
        physics: this.scPhysicsSnapshot,
        game: this.scGameSnapshot,
        lampSchema: this.lampSchema,
        updateLamps: this.updateLampsBound,
      };
      this.progressPips = SC_SHELL_FUEL_COLORS.map((color) => ({
        lit: false,
        color,
      }));
    }

    const isBm = this.kind === 'batman_1991';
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
      multiplierLabel: isBm ? 'BONUS MOD' : 'SCORE MOD',
      ballNumber: 1,
      totalBalls: 3,
      ballSaveActive: false,
      extraBalls: 0,
      featureChips: EMPTY_FEATURE_CHIPS,
      headline: isBm ? 'READY TO PLAY' : 'READY TO LAUNCH',
      subtext: isBm ? 'Press Enter to defend Gotham' : 'Press Enter to start 3-ball mission',
      isEventCallout: false,
      progressLabel: isBm ? 'FLUGELHEIM LOCK' : 'FUEL',
      progressPips: this.progressPips,
      secondaryLabel: isBm ? 'BATCAVE RAMP' : 'BONUS',
      secondaryValue: isBm ? '1,000,000 PTS' : '0',
      leaderboard: this.cachedLeaderboard,
      projectedRank: null,
      awaitingNameEntry: false,
      achievedRank: null,
      finalScore: 0,
    };

    this.updateLamps(0);
  }

  public captureFromAdapter(adapter: PinballMachineAdapter): void {
    const payload = adapter.getRenderPayload();
    this.attractElapsedSec = payload.game.attractElapsedSec;
    this.lastScore = payload.game.lastScore;
    this.lastRunDurationMs = payload.game.lastRunDurationMs;
    this.lastRank = payload.game.lastRank;
    if (payload.kind === 'batman_1991') {
      this.audioProfileLabel = payload.game.audioProfileLabel;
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

  public step(dt: number): readonly AnyMachineEvent[] {
    if (dt > 0) {
      this.attractElapsedSec += dt;
    }
    return this.kind === 'batman_1991' ? EMPTY_M2_EVENTS : EMPTY_M1_EVENTS;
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

  public setAudioProfileBanner(label: string, flashCallout = false): void {
    this.audioProfileLabel = label;
    this.pendingAudioProfileBanner = { label, flashCallout };
  }

  public getRenderPayload(): MachineRenderPayload {
    const entries = this.store.getEntries();
    if (this.bmGameSnapshot) {
      this.bmGameSnapshot.attractElapsedSec = this.attractElapsedSec;
      this.bmGameSnapshot.lastScore = this.lastScore;
      this.bmGameSnapshot.lastRunDurationMs = this.lastRunDurationMs;
      this.bmGameSnapshot.lastRank = this.lastRank;
      this.bmGameSnapshot.highScores = entries;
      this.bmGameSnapshot.audioProfileLabel = this.audioProfileLabel;
    } else if (this.scGameSnapshot) {
      this.scGameSnapshot.attractElapsedSec = this.attractElapsedSec;
      this.scGameSnapshot.lastScore = this.lastScore;
      this.scGameSnapshot.lastRunDurationMs = this.lastRunDurationMs;
      this.scGameSnapshot.lastRank = this.lastRank;
      this.scGameSnapshot.highScores = entries;
    }
    return this.renderPayload;
  }

  public updateLamps(timeSec: number): Float32Array {
    const t = this.attractElapsedSec > 0 ? this.attractElapsedSec : timeSec;
    const count = this.lampSchema.count;
    const buf = this.lampBuffer;
    const isBm = this.kind === 'batman_1991';
    const r = isBm ? 1.0 : 0.14;
    const g = isBm ? 0.68 : 0.62;
    const b = isBm ? 0.08 : 1.0;
    for (let i = 0; i < count; i++) {
      const s = 0.5 + 0.5 * Math.sin(t * 4.6 - i * 0.45);
      const base = i * 4;
      buf[base] = r;
      buf[base + 1] = g;
      buf[base + 2] = b;
      buf[base + 3] = 0.12 + s * s * 0.72;
    }
    return buf;
  }

  public getLampBuffer(): Float32Array {
    return this.lampBuffer;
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
    return hud;
  }
}

/**
 * Polymorphic Multi-Machine 3D Arcade Hub managing all registered PinballMachineAdapter cabinets
 * side-by-side simultaneously in real time:
 * - Supports 1..8+ bay scaling with optional lazy Rapier hydration + LRU eviction of cold IDLE bays.
 * - Zero pausing when pressing Esc to return to Arcade View or switching to another cabinet.
 * - Live Escaped games stay strictly PINNED in memory & step 240 Hz physics until returning to IDLE.
 */
export class ArcadeHub {
  private readonly options: ArcadeHubOptions | undefined;
  private readonly manifests: readonly MachineManifest[];
  private readonly manifestsById = new Map<MachineId, MachineManifest>();
  private readonly manifestIndexById = new Map<MachineId, number>();

  private readonly storesById = new Map<MachineId, HighScoreStore>();
  private readonly shellsById = new Map<
    MachineId,
    IdleShellMachineAdapter | ArcadeCrtIdleShellAdapter
  >();
  private readonly fallbackScShell: IdleShellMachineAdapter;
  private readonly fallbackBmShell: IdleShellMachineAdapter;

  private readonly baySlots: ArcadeMachineAdapter[];
  private readonly hydratedAdapters = new Map<MachineId, ArcadeMachineAdapter>();
  private readonly disposedAdapters = new Map<MachineId, ArcadeMachineAdapter>();
  private readonly lastKnownMachineState = new Map<MachineId, MachineState>();
  private readonly lastUsedSeq = new Map<MachineId, number>();
  private lruSeqCounter = 0;

  private readonly lazyPhysics: boolean;
  private maxHydratedMachines: number;
  private defaultArcadeAutoFire: boolean;

  private cameraMode: CameraMode = 'ARCADE';
  private activeMachineId: MachineId;
  private focusedMachineId: MachineId;
  private disposed = false;

  private readonly hudContext: HudBuildContext = {
    cameraMode: 'ARCADE',
    canCyclePrev: true,
    canCycleNext: true,
  };

  private readonly eventsByMachineContainer: Partial<Record<MachineId, readonly AnyMachineEvent[]>>;
  private readonly stepResultContainer: ArcadeHubStepResult;
  private readonly payloadsByMachineContainer: Partial<Record<MachineId, MachineRenderPayload>>;
  private readonly snapshotContainer: ArcadeHubSnapshot;

  constructor(optionsOrSeed?: ArcadeHubOptions | number) {
    const options: ArcadeHubOptions | undefined =
      typeof optionsOrSeed === 'number'
        ? { seed1: optionsOrSeed, seed2: optionsOrSeed }
        : optionsOrSeed;
    this.options = options;

    const rawManifests =
      options?.manifests && options.manifests.length > 0 ? options.manifests : MACHINE_REGISTRY;
    this.manifests = normalizeMachineManifests(rawManifests);
    this.lazyPhysics = Boolean(options?.lazyPhysics);
    this.defaultArcadeAutoFire = Boolean(options?.defaultArcadeAutoFire);
    this.maxHydratedMachines = Math.max(
      1,
      Math.floor(
        options?.maxHydratedMachines ??
          (this.lazyPhysics ? 2 : Math.max(2, this.manifests.length)),
      ),
    );

    for (let i = 0; i < this.manifests.length; i++) {
      const manifest = this.manifests[i];
      this.manifestsById.set(manifest.id, manifest);
      this.manifestIndexById.set(manifest.id, i);
    }

    const defaultId =
      options?.initialFocusedId && this.manifestsById.has(options.initialFocusedId)
        ? options.initialFocusedId
        : (this.manifests[0]?.id ?? 'space_cadet');
    this.activeMachineId = defaultId;
    this.focusedMachineId = defaultId;

    this.baySlots = new Array<ArcadeMachineAdapter>(this.manifests.length);
    for (let i = 0; i < this.manifests.length; i++) {
      const manifest = this.manifests[i];
      const sharedStore = createCanonicalStoreForManifest(manifest, options);
      this.storesById.set(manifest.id, sharedStore);
      const shell =
        getManifestMachineKind(manifest) === 'arcade-crt'
          ? new ArcadeCrtIdleShellAdapter(
              manifest,
              resolveStorageKeyForManifest(manifest),
              manifest.id === 'video_poker' ? VP_LOGICAL_WIDTH : 224,
              manifest.id === 'video_poker' ? VP_LOGICAL_HEIGHT : 288,
              options?.arcadeAttractRenderers?.[manifest.id] ??
                ARCADE_ATTRACT_RENDERERS[manifest.id] ??
                ((ctx, w, h, t, hi) =>
                  drawDefaultCrtAttractPlaceholder(
                    ctx,
                    w,
                    h,
                    t,
                    hi,
                    manifest.title,
                    manifest.accentHex,
                  )),
              {
                storage: options?.storage,
                sharedStore,
                nowFn: options?.nowFn,
                deferHighScoreSave: options?.deferHighScoreSave,
                apiBaseUrl: options?.apiBaseUrl,
                fetchFn: options?.fetchFn,
                defaultAutoFire: this.defaultArcadeAutoFire,
              },
              (id) => this.ensureMachineHydrated(id),
            )
          : new IdleShellMachineAdapter(
              manifest,
              options,
              (id) => this.ensureMachineHydrated(id),
              sharedStore,
            );
      this.shellsById.set(manifest.id, shell);
      this.baySlots[i] = shell;
    }

    const scShell = this.shellsById.get('space_cadet');
    this.fallbackScShell =
      scShell instanceof IdleShellMachineAdapter
        ? scShell
        : new IdleShellMachineAdapter(MACHINE_REGISTRY[0], options, (id) =>
            this.ensureMachineHydrated(id),
          );
    const bmShell = this.shellsById.get('batman_1991');
    this.fallbackBmShell =
      bmShell instanceof IdleShellMachineAdapter
        ? bmShell
        : new IdleShellMachineAdapter(MACHINE_REGISTRY[1], options, (id) =>
            this.ensureMachineHydrated(id),
          );

    this.eventsByMachineContainer = {
      space_cadet: EMPTY_M1_EVENTS,
      batman_1991: EMPTY_M2_EVENTS,
    };
    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      this.eventsByMachineContainer[m.id] =
        getManifestMachineKind(m) === 'arcade-crt'
          ? EMPTY_CRT_EVENTS
          : resolveKindForManifest(m) === 'batman_1991'
            ? EMPTY_M2_EVENTS
            : EMPTY_M1_EVENTS;
    }

    this.stepResultContainer = {
      eventsByMachine: this.eventsByMachineContainer,
      machine1Events: EMPTY_M1_EVENTS,
      machine2Events: EMPTY_M2_EVENTS,
    };

    const scInitial = this.fallbackScShell.getRenderPayload();
    const bmInitial = this.fallbackBmShell.getRenderPayload();
    this.payloadsByMachineContainer = {
      space_cadet: scInitial,
      batman_1991: bmInitial,
    };
    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      this.payloadsByMachineContainer[m.id] = this.shellsById.get(m.id)!.getRenderPayload();
    }

    if (this.lazyPhysics) {
      this.ensureMachineHydrated(this.focusedMachineId);
    } else {
      for (let i = 0; i < this.manifests.length; i++) {
        this.ensureMachineHydrated(this.manifests[i].id);
      }
      this.lastUsedSeq.set(this.focusedMachineId, ++this.lruSeqCounter);
    }

    for (let i = 0; i < this.manifests.length; i++) {
      const id = this.manifests[i].id;
      this.payloadsByMachineContainer[id] = this.baySlots[i].getRenderPayload();
    }

    const scPayload = this.payloadsByMachineContainer.space_cadet!;
    const bmPayload = this.payloadsByMachineContainer.batman_1991!;
    this.snapshotContainer = {
      cameraMode: this.cameraMode,
      activeMachineId: this.activeMachineId,
      focusedMachineId: this.focusedMachineId,
      machines: this.payloadsByMachineContainer,
      machine1Physics: (scPayload as Extract<MachineRenderPayload, { kind: 'space_cadet' }>).physics,
      machine1Game: (scPayload as Extract<MachineRenderPayload, { kind: 'space_cadet' }>).game,
      machine2Physics: (bmPayload as Extract<MachineRenderPayload, { kind: 'batman_1991' }>).physics,
      machine2Game: (bmPayload as Extract<MachineRenderPayload, { kind: 'batman_1991' }>).game,
    };
  }

  private resolveSeedForManifest(manifest: MachineManifest): number | undefined {
    const explicit = this.options?.seeds?.[manifest.id];
    if (explicit !== undefined) return explicit;
    if (manifest.id === 'space_cadet') return this.options?.seed1;
    if (manifest.id === 'batman_1991') return this.options?.seed2;
    return undefined;
  }

  private instantiateAdapter(manifest: MachineManifest): ArcadeMachineAdapter {
    const customFactory = this.options?.adapterFactories?.[manifest.id];
    const directFactory = customFactory ?? MACHINE_ADAPTER_FACTORIES[manifest.id];

    let factory = directFactory;
    if (!factory) {
      if (getManifestMachineKind(manifest) === 'arcade-crt') {
        // Safe zero-Rapier fallback if an arcade-crt manifest is mounted before its game factory is registered
        const fallbackShell = this.shellsById.get(manifest.id);
        if (fallbackShell) {
          return fallbackShell;
        }
      }
      factory =
        resolveKindForManifest(manifest) === 'batman_1991'
          ? MACHINE_ADAPTER_FACTORIES.batman_1991
          : MACHINE_ADAPTER_FACTORIES.space_cadet;
    }

    const adapter = factory(manifest, {
      storage: this.options?.storage,
      sharedStore: this.storesById.get(manifest.id),
      seed: this.resolveSeedForManifest(manifest),
      nowFn: this.options?.nowFn,
      deferHighScoreSave: this.options?.deferHighScoreSave,
      apiBaseUrl: this.options?.apiBaseUrl,
      fetchFn: this.options?.fetchFn,
      defaultAutoFire: this.defaultArcadeAutoFire,
    });

    if (adapter.id !== manifest.id) {
      Object.defineProperty(adapter, 'id', {
        value: manifest.id,
        configurable: true,
        enumerable: true,
      });
    }

    const shell = this.shellsById.get(manifest.id);
    if (shell) {
      adapter.restoreIdleSummary?.(shell.getIdleSummary());
    }
    if (shell instanceof IdleShellMachineAdapter && shell.pendingAudioProfileBanner) {
      adapter.setAudioProfileBanner?.(shell.pendingAudioProfileBanner.label, false);
    }

    return adapter;
  }

  private isMachinePinned(id: MachineId, adapter: PinballMachineAdapter): boolean {
    if (this.cameraMode === 'PLAY' && id === this.activeMachineId) return true;
    if (this.cameraMode === 'ARCADE' && id === this.focusedMachineId) return true;
    if (adapter.getMachineState() !== 'IDLE') return true;
    if (adapter.isAwaitingNameEntry()) return true;
    return false;
  }

  private evictColdMachinesIfNeeded(): void {
    if (this.disposed) return;
    while (this.hydratedAdapters.size > this.maxHydratedMachines) {
      let victimId: MachineId | null = null;
      let victimAdapter: PinballMachineAdapter | null = null;
      let victimSeq = Infinity;

      for (const [id, adapter] of this.hydratedAdapters.entries()) {
        if (this.isMachinePinned(id, adapter)) continue;
        const seq = this.lastUsedSeq.get(id) ?? 0;
        if (seq < victimSeq) {
          victimSeq = seq;
          victimId = id;
          victimAdapter = adapter;
        }
      }

      if (!victimId || !victimAdapter) {
        break;
      }

      const shell = this.shellsById.get(victimId);
      if (shell) {
        shell.captureFromAdapter(victimAdapter);
        const idx = this.manifestIndexById.get(victimId);
        if (idx !== undefined) {
          this.baySlots[idx] = shell;
        }
        this.payloadsByMachineContainer[victimId] = shell.getRenderPayload();
      }
      this.eventsByMachineContainer[victimId] =
        shell instanceof ArcadeCrtIdleShellAdapter
          ? EMPTY_CRT_EVENTS
          : shell?.kind === 'batman_1991'
            ? EMPTY_M2_EVENTS
            : EMPTY_M1_EVENTS;
      this.hydratedAdapters.delete(victimId);
      this.lastKnownMachineState.delete(victimId);
      victimAdapter.dispose();
    }
  }

  public isMachineHydrated(id: MachineId): boolean {
    return !this.disposed && this.hydratedAdapters.has(id);
  }

  public ensureMachineHydrated(id: MachineId): PinballMachineAdapter {
    const targetManifest =
      this.manifestsById.get(id) ??
      (id === 'batman_1991'
        ? MACHINE_REGISTRY[1]
        : id === 'space_cadet'
          ? MACHINE_REGISTRY[0]
          : this.manifests[0]);
    const targetId = targetManifest.id;

    if (this.disposed) {
      const prevDisposed = this.disposedAdapters.get(targetId);
      if (prevDisposed) return prevDisposed;
      const temp = this.instantiateAdapter(targetManifest);
      temp.dispose();
      this.disposedAdapters.set(targetId, temp);
      return temp;
    }

    this.lastUsedSeq.set(targetId, ++this.lruSeqCounter);

    const existing = this.hydratedAdapters.get(targetId);
    if (existing) {
      this.evictColdMachinesIfNeeded();
      return existing;
    }

    const adapter = this.instantiateAdapter(targetManifest);
    this.hydratedAdapters.set(targetId, adapter);
    this.lastKnownMachineState.set(targetId, adapter.getMachineState());
    const idx = this.manifestIndexById.get(targetId);
    if (idx !== undefined) {
      this.baySlots[idx] = adapter;
    }
    this.payloadsByMachineContainer[targetId] = adapter.getRenderPayload();

    this.evictColdMachinesIfNeeded();
    return adapter;
  }

  public setMaxHydratedMachines(max: number): void {
    this.maxHydratedMachines = Math.max(1, Math.floor(max));
    this.evictColdMachinesIfNeeded();
  }

  public getMaxHydratedMachines(): number {
    return this.maxHydratedMachines;
  }

  public getManifests(): readonly MachineManifest[] {
    return this.manifests;
  }

  public setMachineAudioProfileBanner(
    id: MachineId,
    label: string,
    flashCallout = false,
  ): void {
    const shell = this.shellsById.get(id);
    if (shell instanceof IdleShellMachineAdapter) {
      shell.setAudioProfileBanner(label, flashCallout);
    }
    const hydrated = this.hydratedAdapters.get(id);
    if (hydrated) {
      hydrated.setAudioProfileBanner?.(label, flashCallout);
    }
  }

  // Read-only compatibility getters preserved for existing tests:
  public get machine1Physics(): PinballPhysics {
    return (this.ensureMachineHydrated('space_cadet') as SpaceCadetMachineAdapter).physics;
  }

  public get machine1Game(): GameStateMachine {
    return (this.ensureMachineHydrated('space_cadet') as SpaceCadetMachineAdapter).game;
  }

  public get machine2Physics(): BatmanPhysics {
    return (this.ensureMachineHydrated('batman_1991') as BatmanMachineAdapter).physics;
  }

  public get machine2Game(): BatmanGameStateMachine {
    return (this.ensureMachineHydrated('batman_1991') as BatmanMachineAdapter).game;
  }

  // Polymorphic API:
  public getMachines(): readonly PinballMachineAdapter[] {
    return this.baySlots;
  }

  public getMachine(id: MachineId): PinballMachineAdapter {
    return this.ensureMachineHydrated(id);
  }

  public getHudState(): HolographicHudState {
    const displayId =
      this.cameraMode === 'PLAY' ? this.activeMachineId : this.focusedMachineId;
    const canCycle = this.manifests.length > 1;
    this.hudContext.cameraMode = this.cameraMode;
    this.hudContext.canCyclePrev = canCycle;
    this.hudContext.canCycleNext = canCycle;
    const activeEntry =
      this.hydratedAdapters.get(displayId) ??
      this.shellsById.get(displayId) ??
      this.baySlots[0];
    return activeEntry.getHudState(this.hudContext);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, adapter] of this.hydratedAdapters.entries()) {
      adapter.dispose();
      this.disposedAdapters.set(id, adapter);
    }
    this.hydratedAdapters.clear();
    this.lastKnownMachineState.clear();
  }

  // Existing methods preserved:
  public getCameraMode(): CameraMode {
    return this.cameraMode;
  }

  public getActiveMachineId(): MachineId {
    return this.activeMachineId;
  }

  public getFocusedMachineId(): MachineId {
    return this.focusedMachineId;
  }

  public setFocusedMachineId(id: MachineId): void {
    if (this.manifestsById.has(id)) {
      this.focusedMachineId = id;
      this.ensureMachineHydrated(id);
    }
  }

  public isControllingMachine(): boolean {
    if (this.cameraMode !== 'PLAY') return false;
    const active = this.hydratedAdapters.get(this.activeMachineId);
    return active ? active.isGameActive() : false;
  }

  public async syncAllHighScoresFromServer(): Promise<void> {
    const tasks: Array<Promise<HighScoreEntry[]>> = [];
    for (let i = 0; i < this.manifests.length; i++) {
      const id = this.manifests[i].id;
      const hydrated = this.hydratedAdapters.get(id);
      if (hydrated) {
        tasks.push(hydrated.syncHighScoresFromServer());
      } else {
        const shell = this.shellsById.get(id);
        if (shell) {
          tasks.push(shell.syncHighScoresFromServer());
        }
      }
    }
    await Promise.all(tasks);
  }

  public isAwaitingHighScoreName(id?: MachineId): boolean {
    if (id === undefined) {
      // Only treat an active PLAY-view machine's prompt as globally blocking so a background
      // pinball ball draining into Top-10 GAME_OVER while browsing the Lobby never soft-locks the hall.
      if (this.cameraMode !== 'PLAY') return false;
      const active = this.hydratedAdapters.get(this.activeMachineId);
      return active ? active.isAwaitingNameEntry() : false;
    }
    const hydrated = this.hydratedAdapters.get(id);
    return hydrated ? hydrated.isAwaitingNameEntry() : false;
  }

  public async submitHighScoreName(
    name: string,
    id: MachineId = this.activeMachineId,
  ): Promise<void> {
    const hydrated = this.hydratedAdapters.get(id);
    if (!hydrated) return;
    await hydrated.submitHighScoreName(name);
    this.evictColdMachinesIfNeeded();
  }

  public skipHighScoreName(id: MachineId = this.activeMachineId): void {
    const hydrated = this.hydratedAdapters.get(id);
    if (!hydrated) return;
    hydrated.skipHighScoreName();
    this.evictColdMachinesIfNeeded();
  }

  /** Cycle focused cabinet in Arcade View using Left/Right arrows */
  public cycleFocus(delta: -1 | 1): MachineId {
    const count = this.manifests.length;
    if (count === 0) return this.focusedMachineId;
    const currentIdx = this.manifestIndexById.get(this.focusedMachineId) ?? 0;
    const nextIdx = (currentIdx + delta + count) % count;
    const nextId = this.manifests[nextIdx].id;
    this.focusedMachineId = nextId;
    this.ensureMachineHydrated(nextId);
    return this.focusedMachineId;
  }

  /**
   * Enter Play View for a specific machine (via click or Enter), starting if IDLE or GAME_OVER
   * (when NOT awaiting high-score name entry), or resuming live if already active.
   */
  public selectMachine(id: MachineId): { startedNewRun: boolean } {
    const targetManifest = this.manifestsById.get(id) ?? this.manifests[0];
    const targetId = targetManifest.id;
    this.focusedMachineId = targetId;
    this.activeMachineId = targetId;
    this.cameraMode = 'PLAY';

    // Ensure all OTHER hydrated machines have camera mode marked ARCADE and player hands released (NO PAUSING!)
    for (const [otherId, adapter] of this.hydratedAdapters.entries()) {
      if (otherId !== targetId) {
        adapter.stepBackToArcade();
      }
    }

    const target = this.ensureMachineHydrated(targetId);
    const result = target.selectMachine();
    this.lastKnownMachineState.set(targetId, target.getMachineState());
    return result;
  }

  /** Press Esc: smoothly glide back to Arcade View WITHOUT pausing any machine */
  public stepBackToArcade(): void {
    if (this.cameraMode === 'PLAY') {
      this.cameraMode = 'ARCADE';
      for (const adapter of this.hydratedAdapters.values()) {
        adapter.stepBackToArcade();
      }
      this.evictColdMachinesIfNeeded();
    }
  }

  public setLeftFlipper(pressed: boolean): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setLeftFlipper(pressed);
  }

  public setRightFlipper(pressed: boolean): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setRightFlipper(pressed);
  }

  public setPlungerHeld(held: boolean): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setPlungerHeld(held);
  }

  public setPlungerPull(charge: number | null): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setPlungerPull?.(charge);
  }

  public nudgeActiveMachine(direction: NudgeDirection): NudgeResult {
    if (!this.isControllingMachine()) {
      return { applied: false, warning: false, tilted: false };
    }
    return (
      this.hydratedAdapters.get(this.activeMachineId)?.nudge?.(direction) ?? {
        applied: false,
        warning: false,
        tilted: false,
      }
    );
  }

  public getActiveControlScheme(): MachineControlScheme {
    const manifest = this.manifestsById.get(this.activeMachineId);
    return manifest ? getManifestControlScheme(manifest) : 'pinball';
  }

  public getActiveMachineKind(): MachineKind {
    const manifest = this.manifestsById.get(this.activeMachineId);
    return manifest ? getManifestMachineKind(manifest) : 'pinball';
  }

  public setArcadeMoveAxis(axisX: number, axisY = 0): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setArcadeMoveAxis?.(axisX, axisY);
  }

  public addArcadeDragDelta(normalizedDeltaX: number): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.addArcadeDragDelta?.(normalizedDeltaX);
  }

  public setArcadeFireHeld(held: boolean): void {
    if (!this.isControllingMachine()) return;
    this.hydratedAdapters.get(this.activeMachineId)?.setArcadeFireHeld?.(held);
  }

  public setDefaultArcadeAutoFire(enabled: boolean): void {
    this.defaultArcadeAutoFire = Boolean(enabled);
    for (const adapter of this.hydratedAdapters.values()) {
      adapter.setArcadeAutoFire?.(this.defaultArcadeAutoFire);
    }
  }

  public toggleArcadeAutoFire(): boolean {
    const active = this.hydratedAdapters.get(this.activeMachineId);
    if (active?.toggleArcadeAutoFire) {
      return active.toggleArcadeAutoFire();
    }
    return this.defaultArcadeAutoFire;
  }

  public isArcadeAutoFireEnabled(): boolean {
    const active = this.hydratedAdapters.get(this.activeMachineId);
    if (active?.isArcadeAutoFireEnabled) {
      return active.isArcadeAutoFireEnabled();
    }
    return this.defaultArcadeAutoFire;
  }

  public handleCrtPointerDown(u: number, v: number): boolean {
    if (!this.isControllingMachine()) return false;
    return Boolean(this.hydratedAdapters.get(this.activeMachineId)?.handleCrtPointerDown?.(u, v));
  }

  public triggerArcadeAction(action: string): boolean {
    if (!this.isControllingMachine()) return false;
    return Boolean(this.hydratedAdapters.get(this.activeMachineId)?.triggerArcadeAction?.(action));
  }

  public releaseAllInputs(): void {
    for (const adapter of this.hydratedAdapters.values()) {
      adapter.releaseAllInputs();
    }
  }

  /** Step ALL hydrated arcade cabinets simultaneously in real time every frame */
  public update(dt: number): ArcadeHubStepResult {
    if (this.disposed) {
      this.eventsByMachineContainer.space_cadet = EMPTY_M1_EVENTS;
      this.eventsByMachineContainer.batman_1991 = EMPTY_M2_EVENTS;
      for (let i = 0; i < this.manifests.length; i++) {
        const m = this.manifests[i];
        this.eventsByMachineContainer[m.id] =
          getManifestMachineKind(m) === 'arcade-crt'
            ? EMPTY_CRT_EVENTS
            : resolveKindForManifest(m) === 'batman_1991'
              ? EMPTY_M2_EVENTS
              : EMPTY_M1_EVENTS;
      }
      this.stepResultContainer.machine1Events = EMPTY_M1_EVENTS;
      this.stepResultContainer.machine2Events = EMPTY_M2_EVENTS;
      return this.stepResultContainer;
    }

    let anyReturnedToIdle = false;
    for (let i = 0; i < this.manifests.length; i++) {
      const id = this.manifests[i].id;
      const hydrated = this.hydratedAdapters.get(id);
      if (hydrated) {
        const prevState = this.lastKnownMachineState.get(id) ?? hydrated.getMachineState();
        this.eventsByMachineContainer[id] = hydrated.step(dt);
        const nextState = hydrated.getMachineState();
        this.lastKnownMachineState.set(id, nextState);
        if (prevState !== 'IDLE' && nextState === 'IDLE' && !hydrated.isAwaitingNameEntry()) {
          anyReturnedToIdle = true;
        }
      } else {
        const shell = this.shellsById.get(id)!;
        this.eventsByMachineContainer[id] = shell.step(dt);
      }
    }

    if (anyReturnedToIdle) {
      this.evictColdMachinesIfNeeded();
    }

    this.stepResultContainer.machine1Events =
      (this.eventsByMachineContainer.space_cadet as PhysicsEvent[] | undefined) ?? EMPTY_M1_EVENTS;
    this.stepResultContainer.machine2Events =
      (this.eventsByMachineContainer.batman_1991 as BatmanPhysicsEvent[] | undefined) ??
      EMPTY_M2_EVENTS;
    return this.stepResultContainer;
  }

  public getSnapshot(): ArcadeHubSnapshot {
    for (let i = 0; i < this.manifests.length; i++) {
      const id = this.manifests[i].id;
      const entry = this.hydratedAdapters.get(id) ?? this.shellsById.get(id)!;
      this.payloadsByMachineContainer[id] = entry.getRenderPayload();
    }
    if (!this.manifestsById.has('space_cadet')) {
      this.payloadsByMachineContainer.space_cadet = this.fallbackScShell.getRenderPayload();
    }
    if (!this.manifestsById.has('batman_1991')) {
      this.payloadsByMachineContainer.batman_1991 = this.fallbackBmShell.getRenderPayload();
    }

    const scPayload = this.payloadsByMachineContainer.space_cadet;
    const bmPayload = this.payloadsByMachineContainer.batman_1991;

    const snap = this.snapshotContainer;
    snap.cameraMode = this.cameraMode;
    snap.activeMachineId = this.activeMachineId;
    snap.focusedMachineId = this.focusedMachineId;
    if (scPayload?.kind === 'space_cadet') {
      snap.machine1Physics = scPayload.physics;
      snap.machine1Game = scPayload.game;
    }
    if (bmPayload?.kind === 'batman_1991') {
      snap.machine2Physics = bmPayload.physics;
      snap.machine2Game = bmPayload.game;
    }
    return snap;
  }
}
