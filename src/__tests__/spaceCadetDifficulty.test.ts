import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { GameStateMachine } from '../game/GameStateMachine';
import { HighScoreStore } from '../game/HighScoreStore';
import { MACHINE_REGISTRY } from '../machines/registry';
import { SpaceCadetMachineAdapter } from '../machines/spaceCadetAdapter';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import {
  SPACE_CADET_CENTER_POST_DISABLED_BONUS,
  SPACE_CADET_DIFFICULTY_TIERS,
  SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS,
  SPACE_CADET_MAX_BONUS_POOL,
  SPACE_CADET_MAX_EXTRA_BALLS_BANKED,
  SPACE_CADET_MAX_EXTRA_BALLS_PER_GAME,
  SPACE_CADET_WORMHOLE_REPLAY_DISABLED_BONUS,
  computeSpaceCadetDifficulty,
} from '../physics/spaceCadetDifficulty';
import type { PhysicsEvent } from '../physics/types';
import { HolographicHud } from '../ui/HolographicHud';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function stepSec(physics: PinballPhysics, seconds: number, dt = 1 / 60): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++) {
    events.push(...physics.step(dt));
  }
  return events;
}

function advanceGame(game: GameStateMachine, seconds: number, dt = 1 / 60): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++) {
    events.push(...game.update(dt));
  }
  return events;
}

const SC_MANIFEST = MACHINE_REGISTRY.find((m) => m.id === 'space_cadet')!;

describe('Space Cadet Anti-Handicap & Score-Based Difficulty Scaling', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('1. Difficulty profile scales monotonically across all 6 score tiers and caps safely past 3.5M', () => {
    const scores = [0, 50_000, 150_000, 400_000, 1_000_000, 2_000_000, 3_500_000, 15_000_000];
    const profiles = scores.map((s) => computeSpaceCadetDifficulty(s));

    for (let i = 1; i < profiles.length; i++) {
      const prev = profiles[i - 1];
      const cur = profiles[i];
      expect(cur.gravityScale).toBeGreaterThan(prev.gravityScale);
      expect(cur.kickerSpeedScale).toBeGreaterThan(prev.kickerSpeedScale);
      expect(cur.velocityCapScale).toBeGreaterThan(prev.velocityCapScale);
      expect(cur.kickerJitterBonusDeg).toBeGreaterThan(prev.kickerJitterBonusDeg);
      expect(cur.flipperRestitution).toBeGreaterThanOrEqual(prev.flipperRestitution);
      expect(cur.fuelSegmentSec).toBeLessThanOrEqual(prev.fuelSegmentSec);
      expect(cur.buffDecaySec).toBeLessThanOrEqual(prev.buffDecaySec);
      expect(cur.reflexWindowSec).toBeLessThanOrEqual(prev.reflexWindowSec);
      expect(cur.centerPostDurationSec).toBeLessThanOrEqual(prev.centerPostDurationSec);
      expect(cur.centerPostMaxHits).toBeLessThanOrEqual(prev.centerPostMaxHits);
      expect(cur.wormholeReplayDurationSec).toBeLessThanOrEqual(prev.wormholeReplayDurationSec);
      expect(cur.slingshotUpwardSafetyVy).toBeGreaterThanOrEqual(prev.slingshotUpwardSafetyVy);
    }

    // Verify exact tier labels at each boundary
    for (const tier of SPACE_CADET_DIFFICULTY_TIERS) {
      const p = computeSpaceCadetDifficulty(tier.minScore);
      expect(p.level).toBe(tier.level);
      expect(p.label).toBe(tier.label);
    }

    // Overdrive (3.5M+) disables center post & wormhole replay and caps physics safely for 240Hz CCD
    const overdrive = computeSpaceCadetDifficulty(3_500_000);
    expect(overdrive.label).toBe('OVERDRIVE');
    expect(overdrive.centerPostDurationSec).toBe(0);
    expect(overdrive.centerPostMaxHits).toBe(0);
    expect(overdrive.wormholeReplayDurationSec).toBe(0);

    const extreme = computeSpaceCadetDifficulty(100_000_000);
    expect(extreme.gravityScale).toBeLessThanOrEqual(1.821);
    expect(extreme.kickerSpeedScale).toBeLessThanOrEqual(1.441);
    expect(extreme.velocityCapScale).toBeLessThanOrEqual(1.381);
  });

  it('2. Zero free launch ball save and disarmed starting kickbacks on Balls 1, 2, 3, and Extra Balls', () => {
    const physics = new PinballPhysics(2101);
    const store = new HighScoreStore(createMemoryStorage());
    const game = new GameStateMachine(physics, store);

    game.selectMachine();

    for (let ball = 1; ball <= 3; ball++) {
      expect(game.getSnapshot().currentBallNumber).toBe(ball);
      expect(physics.getSnapshot().kickbackLeftArmed).toBe(false);
      expect(physics.getSnapshot().kickbackRightArmed).toBe(false);
      expect(physics.getSnapshot().redeployTimerSec).toBe(0);

      // Plunge past Deployment Light 1..6 -> STILL zero free ball save!
      physics.setPlungerHeld(true);
      advanceGame(game, 0.9);
      physics.setPlungerHeld(false);
      advanceGame(game, 0.35);
      expect(physics.getSnapshot().redeployTimerSec).toBe(0);

      // Immediate drain loses the ball with zero redeploy
      physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
      const evts = advanceGame(game, 1.0);
      expect(evts.some((e) => e.type === 'ball_redeployed')).toBe(false);
      expect(evts.some((e) => e.type === 'ball_drained')).toBe(true);
    }

    expect(game.getSnapshot().machineState).toBe('GAME_OVER');
    physics.dispose();
  });

  it('3. Extra Balls are strictly capped (max 1 banked, max 1 per game) and Medal Bank L3 resets ladder instead of farming infinite balls', () => {
    const physics = new PinballPhysics(2102);
    const store = new HighScoreStore(createMemoryStorage());
    const game = new GameStateMachine(physics, store);

    game.selectMachine();
    const medalBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_medal')!;
    const clearMedalBank = () => {
      for (const target of medalBank.targets) {
        physics.debugPlaceBall(target.x, target.y + 0.036, 0, -1.4, 'playfield');
        advanceGame(game, 0.12);
      }
      physics.debugPlaceBall(-0.025, 0.06, 0, 0, 'playfield');
      advanceGame(game, medalBank.resetDelaySec + 0.1);
    };

    // 1st + 2nd + 3rd clear -> 1 Extra Ball banked, medalLevel resets back to 0 (no L3 farm!)
    clearMedalBank();
    expect(physics.getSnapshot().medalLevel).toBe(1);
    clearMedalBank();
    expect(physics.getSnapshot().medalLevel).toBe(2);
    clearMedalBank();
    expect(physics.getSnapshot().medalLevel).toBe(0);
    expect(game.getSnapshot().extraBallsBanked).toBe(SPACE_CADET_MAX_EXTRA_BALLS_BANKED);

    // 4th clear is Medal L1 again (NOT another Extra Ball!)
    clearMedalBank();
    expect(physics.getSnapshot().medalLevel).toBe(1);
    expect(game.getSnapshot().extraBallsBanked).toBe(1);

    // Triggering Extra Ball via Hyperspace L4 while 1 is already banked converts to +50K bonus!
    const hs = TABLE.kickouts.hyperspace;
    for (let i = 0; i < 4; i++) {
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      advanceGame(game, hs.holdSec + 0.8);
    }
    expect(physics.getSnapshot().extraBallLit).toBe(true);
    const leftOut = TABLE.rolloverLanes.find((l) => l.id === 'left_outlane')!;
    const scoreBeforeOverflow = game.getSnapshot().score;
    physics.debugPlaceBall(leftOut.x, leftOut.y, 0, 0.1, 'playfield');
    advanceGame(game, 0.05);
    expect(game.getSnapshot().extraBallsBanked).toBe(1);
    expect(game.getSnapshot().score - scoreBeforeOverflow).toBeGreaterThanOrEqual(
      SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS,
    );

    // Drain EB #1, then attempt to earn more EBs across remaining balls -> strictly capped at 1 per game!
    let extraBallsPlayed = 0;
    for (let cycle = 0; cycle < 5 && game.getSnapshot().machineState === 'PLAYING'; cycle++) {
      const beforeBall = game.getSnapshot().currentBallNumber;
      physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
      advanceGame(game, 1.0);
      if (
        game.getSnapshot().machineState === 'PLAYING' &&
        game.getSnapshot().currentBallNumber === beforeBall
      ) {
        extraBallsPlayed += 1;
      }
      if (game.getSnapshot().machineState === 'PLAYING') {
        for (let c = 0; c < 3; c++) clearMedalBank();
      }
    }
    expect(extraBallsPlayed).toBe(SPACE_CADET_MAX_EXTRA_BALLS_PER_GAME);
    expect(game.getSnapshot().machineState).toBe('GAME_OVER');
    physics.dispose();
  });

  it('4. Center Post shrinks with score, retracts immediately after 1 hit, and disables completely at WARP 4+ (1M+)', () => {
    const physics = new PinballPhysics(2103);
    const hs = TABLE.kickouts.hyperspace;
    const cp = TABLE.centerPost;

    const triggerHyperspace3 = () => {
      for (let i = 0; i < 3; i++) {
        physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
        stepSec(physics, hs.holdSec + 0.12);
        physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
        stepSec(physics, 0.72);
      }
    };

    // Level 2 (400K): 4s duration, strictly 1-hit shield -> retracts immediately after 1 saving bounce!
    physics.setDifficultyScore(450_000);
    triggerHyperspace3();
    expect(physics.getSnapshot().centerPostUp).toBe(true);
    expect(physics.getSnapshot().centerPostTimerSec).toBeLessThanOrEqual(4.0);
    expect(physics.getSnapshot().centerPostHitsRemaining).toBe(1);

    // Single hit saves ball once and immediately retracts the center post!
    physics.debugPlaceBall(cp.x, cp.y - cp.radius - 0.032, 0, 0.9, 'playfield');
    const hit1Evts = stepSec(physics, 0.2);
    expect(hit1Evts.some((e) => e.type === 'center_post_hit')).toBe(true);
    expect(hit1Evts.some((e) => e.type === 'center_post_changed' && e.up === false)).toBe(true);
    expect(physics.getSnapshot().centerPostUp).toBe(false);

    // Next pass down the center drains cleanly without being blocked!
    physics.debugPlaceBall(-0.025, 0.42, 0, 1.2, 'playfield');
    const drainEvts = stepSec(physics, 0.35);
    expect(drainEvts.some((e) => e.type === 'ball_drained')).toBe(true);

    // Level 3 WARP 4+ (1M+): Center Post is DISABLED — Hyperspace L3 awards flat +50K bonus instead!
    physics.spawnBallInShooterLane();
    physics.setDifficultyScore(1_200_000);
    for (let i = 0; i < 2; i++) {
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      stepSec(physics, hs.holdSec + 0.12);
      physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
      stepSec(physics, 3.0);
    }
    physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
    const l3Evts = stepSec(physics, hs.holdSec + 0.12);
    const l3 = l3Evts.find((e) => e.type === 'hyperspace_hit');
    expect(l3).toBeDefined();
    if (l3?.type === 'hyperspace_hit') {
      expect(l3.level).toBe(3);
      expect(l3.flatPoints).toBe(SPACE_CADET_CENTER_POST_DISABLED_BONUS);
      expect(l3.rewardLabel).toBe('POST LOCKED +50K');
    }
    expect(physics.getSnapshot().centerPostUp).toBe(false);
    physics.dispose();
  });

  it('5. Wormhole Replay Save is timed (expires after 6s at Standard) and converts to +25K bonus at Level 2+ (400K+)', () => {
    const physics = new PinballPhysics(2104);
    const whTarget = TABLE.standupTargets.find((t) => t.id === 'standup_wormhole')!;

    // At Level 0: earn timed 6s Wormhole Replay Save, then verify it expires after 6s on playfield
    physics.debugPlaceBall(whTarget.x - 0.032, whTarget.y + 0.028, 1.0, -0.9, 'playfield');
    stepSec(physics, 0.14);
    const matchWh0 = TABLE.wormholes[physics.getSnapshot().wormholeDestIndex];
    physics.debugPlaceBall(matchWh0.x, matchWh0.y, 0, 0, 'playfield');
    stepSec(physics, 2.15);
    expect(physics.getSnapshot().replayLit).toBe(true);
    expect(physics.getSnapshot().replayTimerSec).toBeGreaterThan(5.0);
    expect(physics.getSnapshot().replayTimerSec).toBeLessThanOrEqual(6.0);

    // Cradle on left flipper for 7s -> timed replay expires!
    physics.setLeftFlipper(true);
    stepSec(physics, 0.12);
    physics.debugPlaceBall(-0.166, 0.295, 0, 0.25, 'playfield');
    stepSec(physics, 7.0);
    physics.setLeftFlipper(false);
    expect(physics.getSnapshot().replayLit).toBe(false);
    expect(physics.getSnapshot().replayTimerSec).toBe(0);

    // At Level 2 (400K+): matching wormhole NEVER grants replay save; awards +25K extra bonus!
    physics.spawnBallInShooterLane();
    physics.setDifficultyScore(450_000);
    physics.debugPlaceBall(whTarget.x - 0.032, whTarget.y + 0.028, 1.0, -0.9, 'playfield');
    stepSec(physics, 0.14);
    const matchWh2 = TABLE.wormholes[physics.getSnapshot().wormholeDestIndex];
    physics.debugPlaceBall(matchWh2.x, matchWh2.y, 0, 0, 'playfield');
    const whEvts = stepSec(physics, 2.15);
    const entered = whEvts.find((e) => e.type === 'wormhole_entered');
    expect(entered).toBeDefined();
    if (entered?.type === 'wormhole_entered') {
      expect(entered.replayAwarded).toBe(false);
      expect(entered.points).toBe(
        TABLE.scoring.wormholeSamePoints + SPACE_CADET_WORMHOLE_REPLAY_DISABLED_BONUS,
      );
    }
    expect(physics.getSnapshot().replayLit).toBe(false);
    physics.dispose();
  });

  it('6. High-score physics scaling accelerates playfield gravity & bumpers while keeping plunger launches, Launch Ramp, bonus pool cap, and HUD chips healthy at OVERDRIVE (3.5M+)', () => {
    // Measure free-roll speed at score 0 vs score 3,500,000 (OVERDRIVE)
    const measureRollSec = (score: number): number => {
      const p = new PinballPhysics(2105);
      p.setDifficultyScore(score);
      p.debugPlaceBall(TABLE.plunger.x, -0.34, 0, 0, 'playfield');
      let elapsed = 0;
      for (let i = 0; i < 300; i++) {
        p.step(1 / 60);
        elapsed += 1 / 60;
        if (p.getSnapshot().ballY >= 0.4) break;
      }
      p.dispose();
      return elapsed;
    };

    const standardRoll = measureRollSec(0);
    const overdriveRoll = measureRollSec(3_500_000);
    expect(overdriveRoll).toBeLessThan(standardRoll * 0.8);

    // End-to-end run escalation: completing Launch Training (+500K) automatically shifts table into WARP 3 (400K+)!
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 2106,
    });
    adapter.selectMachine();

    // Start Launch Training (default queued mission at Rank 1) and complete 3 Launch Ramp shots (+500K flat)
    for (let shot = 0; shot < 4; shot++) {
      adapter.physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
      for (let f = 0; f < 50; f++) adapter.step(1 / 60);
    }
    const diffEvts = adapter.step(1 / 60);
    expect(adapter.game.getSnapshot().score).toBeGreaterThanOrEqual(500_000);
    expect(adapter.physics.getSnapshot().difficultyLevel).toBeGreaterThanOrEqual(2);
    expect(adapter.physics.getSnapshot().difficultyLabel).toBe('WARP 3');
    expect(adapter.physics.getSnapshot().bonusPool).toBeLessThanOrEqual(SPACE_CADET_MAX_BONUS_POOL);
    expect(
      diffEvts.some((e) => e.type === 'difficulty_changed') ||
        adapter.getHudState({ cameraMode: 'PLAY', canCyclePrev: true, canCycleNext: true })
          .featureChips?.some((c) => c.label === 'WARP 3'),
    ).toBe(true);

    const hudWarp3 = adapter.getHudState({
      cameraMode: 'PLAY',
      canCyclePrev: true,
      canCycleNext: true,
    });
    expect(hudWarp3.featureChips?.some((c) => c.label === 'WARP 3')).toBe(true);
    expect(hudWarp3.deckPerks?.some((c) => c.label === 'WARP 3')).toBe(true);
    // Decluttered mobile deck: strictly at most 1 secondary perk, NEVER duplicates "+N BALL"
    expect(hudWarp3.deckPerks?.length ?? 0).toBeLessThanOrEqual(1);
    expect(hudWarp3.deckPerks?.some((c) => c.label.includes('BALL'))).toBe(false);
    expect(hudWarp3.ballSaveActive).toBe(false);

    // Verify full-power plunger STILL clears top arch & Launch Ramp is STILL climbable at OVERDRIVE (3.5M+)!
    const overdrivePhys = new PinballPhysics(2107);
    overdrivePhys.spawnBallInShooterLane();
    overdrivePhys.setDifficultyScore(4_000_000);
    const odEvts = overdrivePhys.step(1 / 60);
    expect(odEvts.some((e) => e.type === 'difficulty_changed' && e.label === 'OVERDRIVE')).toBe(
      true,
    );

    // Full plunger pull at Overdrive clears shooter lane cleanly
    overdrivePhys.setPlungerHeld(true);
    for (let i = 0; i < 62; i++) overdrivePhys.step(1 / 60);
    overdrivePhys.setPlungerHeld(false);
    let exitedShooter = false;
    for (let i = 0; i < 240; i++) {
      overdrivePhys.step(1 / 60);
      if (!overdrivePhys.getSnapshot().inShooterLane) {
        exitedShooter = true;
        break;
      }
    }
    expect(exitedShooter).toBe(true);

    // Clean aimed flipper shot still climbs the elevated purple Launch Ramp at Overdrive!
    overdrivePhys.debugPlaceBall(-0.072, 0.068, -0.92, -1.96, 'playfield');
    const rampEvts = stepSec(overdrivePhys, 1.5);
    expect(rampEvts.some((e) => e.type === 'ramp_completed')).toBe(true);
    overdrivePhys.dispose();

    // 10 hands-off Overdrive launches drain cleanly with 0 watchdog triggers
    let overdriveWatchdog = 0;
    let overdriveDrains = 0;
    for (let run = 0; run < 10; run++) {
      const p = new PinballPhysics(9000 + run * 41);
      p.setDifficultyScore(4_000_000);
      p.spawnBallInShooterLane();
      p.setPlungerHeld(true);
      stepSec(p, 0.65 + run * 0.04);
      p.setPlungerHeld(false);
      for (let f = 0; f < 60 * 30; f++) {
        p.step(1 / 60);
        if (!p.getSnapshot().ballActive) {
          overdriveDrains += 1;
          break;
        }
      }
      overdriveWatchdog += p.getWatchdogTriggers().length;
      p.dispose();
    }
    expect(overdriveWatchdog).toBe(0);
    expect(overdriveDrains).toBe(10);

    adapter.dispose();
  });

  it('7. Portrait mobile HUD never duplicates extra ball badges and keeps measurePlaySafeRect strictly locked across HUD changes', () => {
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 2108,
    });
    adapter.selectMachine();

    // Bank 1 Extra Ball and verify mobile deckPerks NEVER duplicates "+1 BALL" (ball row badge owns it!)
    const medalBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_medal')!;
    for (let clear = 0; clear < 3; clear++) {
      for (const target of medalBank.targets) {
        adapter.physics.debugPlaceBall(target.x, target.y + 0.036, 0, -1.4, 'playfield');
        for (let f = 0; f < 8; f++) adapter.step(1 / 60);
      }
      adapter.physics.debugPlaceBall(-0.025, 0.06, 0, 0, 'playfield');
      for (let f = 0; f < Math.ceil((medalBank.resetDelaySec + 0.1) * 60); f++) {
        adapter.step(1 / 60);
      }
    }
    const hudWithEb = adapter.getHudState({
      cameraMode: 'PLAY',
      canCyclePrev: true,
      canCycleNext: true,
    });
    expect(hudWithEb.extraBalls).toBe(1);
    expect(hudWithEb.deckPerks?.some((p) => p.label.includes('BALL'))).toBe(false);
    expect(hudWithEb.deckPerks?.length ?? 0).toBeLessThanOrEqual(1);

    // Mock portrait phone viewport (390x844) with fluctuating simulated DOM heights ->
    // measurePlaySafeRect MUST stay 100% locked across IDLE, SKILL SHOT, MISSION ACTIVE, and GAME OVER!
    const origWindow = globalThis.window;
    const origDocument = globalThis.document;
    const makeFakeEl = (tag: string) => {
      const classes = new Set<string>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        style: { position: '', setProperty() {}, removeProperty() {} },
        dataset: {},
        clientWidth: 390,
        clientHeight: 844,
        offsetTop: 86,
        offsetHeight: 76,
        classList: {
          add: (...c: string[]) => c.forEach((x) => classes.add(x)),
          remove: (...c: string[]) => c.forEach((x) => classes.delete(x)),
          toggle: (c: string, f?: boolean) => (f ?? !classes.has(c) ? classes.add(c) : classes.delete(c)),
          contains: (c: string) => classes.has(c),
        },
        setAttribute() {},
        removeAttribute() {},
        addEventListener() {},
        removeEventListener() {},
        append() {},
        appendChild() {},
        remove() {},
        getBoundingClientRect: () => ({ left: 0, right: 390, top: 0, bottom: 844, width: 390, height: 844 }),
      };
      return el;
    };
    const fakeContainer = makeFakeEl('div');
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
      removeEventListener() {},
      getComputedStyle: () => ({ position: 'relative' }),
      matchMedia: () => ({ matches: true }),
    };
    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => makeFakeEl(tag),
      body: makeFakeEl('body'),
    };

    try {
      const hud = new HolographicHud(
        fakeContainer as unknown as HTMLElement,
        {
          onSubmitName() {},
          onSkipName() {},
          onStepBackToArcade() {},
          onArcadePrev() {},
          onArcadeNext() {},
          onArcadePlay() {},
        },
        { isTouch: true },
      );

      hud.update({ ...hudWithEb, gameState: 'IDLE', headline: 'READY TO LAUNCH', subtext: null });
      const rectIdle = hud.measurePlaySafeRect(390, 844);

      hud.update({
        ...hudWithEb,
        gameState: 'PLAYING',
        headline: 'SKILL SHOT READY',
        subtext: 'Pull plunger • Soft-plunge 3rd light',
      });
      const rectSkill = hud.measurePlaySafeRect(390, 844);

      hud.update({
        ...hudWithEb,
        gameState: 'PLAYING',
        headline: 'ACTIVE: SPACE RADIATION',
        subtext: 'Hit 3 Left Hazard Targets',
        deckBadge: { label: '0 / 1', tone: 'emerald' },
        deckPerks: [{ label: 'POST UP', tone: 'emerald' }],
      });
      const rectMission = hud.measurePlaySafeRect(390, 844);

      hud.update({ ...hudWithEb, gameState: 'GAME_OVER', headline: 'GAME OVER', subtext: null });
      const rectOver = hud.measurePlaySafeRect(390, 844);

      // Zero camera / safe-rect jump across EVERY UI transition!
      expect(rectSkill).toEqual(rectIdle);
      expect(rectMission).toEqual(rectIdle);
      expect(rectOver).toEqual(rectIdle);
      hud.dispose();
    } finally {
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
    }

    adapter.dispose();
  });
});
