import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { BatmanGameStateMachine } from '../game/BatmanGameStateMachine';
import { GameStateMachine } from '../game/GameStateMachine';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function advance(game: GameStateMachine, seconds: number, dt = 1 / 60): void {
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++) {
    game.update(dt);
  }
}

describe('GameStateMachine & HighScoreStore (Space Cadet Classic Arcade Loop)', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('enforces 3-ball tray counter, Crash Bonus on drain, non-pausing Esc to Arcade View, resume on click, and Idle attract transition with high-score persistence', () => {
    const storage = new MemoryStorage();
    const fixedDate = new Date('2026-11-26T18:30:00.000Z');
    const store = new HighScoreStore(storage);
    const physics = new PinballPhysics(901);
    const game = new GameStateMachine(physics, store, () => fixedDate);

    // 1. Starts in IDLE + ARCADE view with 3 spare balls sitting in tray
    let snap = game.getSnapshot();
    expect(snap.machineState).toBe('IDLE');
    expect(snap.cameraMode).toBe('ARCADE');
    expect(snap.ballsInTray).toBe(3);
    expect(snap.scoreMultiplier).toBe(1);
    expect(snap.extraBallsBanked).toBe(0);
    expect(snap.calloutText).toBeNull();

    // 2. Clicking the machine starts a 3-ball game & moves camera to PLAY view (2 balls left in tray)
    game.selectMachine();
    snap = game.getSnapshot();
    expect(snap.machineState).toBe('PLAYING');
    expect(snap.cameraMode).toBe('PLAY');
    expect(snap.currentBallNumber).toBe(1);
    expect(snap.ballsInTray).toBe(2);

    // Score points on Ball 1 by hitting Attack Bumper #2
    const b2 = TABLE.bumpers.find((b) => b.id === 'bumper_attack_2')!;
    physics.debugPlaceBall(b2.x, b2.y + b2.radius + 0.03, 0, -1.0, 'playfield');
    advance(game, 0.25);
    expect(game.getSnapshot().score).toBeGreaterThan(0);
    const scoreBeforeEsc = game.getSnapshot().score;
    const elapsedBeforeEsc = game.getSnapshot().runElapsedMs;
    const ball1CrashBonus = physics.getSnapshot().bonusPool;
    expect(ball1CrashBonus).toBe(TABLE.scoring.initialBonusPool);

    // 3. Pressing Esc steps back to ARCADE view WITHOUT pausing physics or in-play elapsed timer
    physics.debugPlaceBall(-0.025, 0.08, 0, 0.12, 'playfield'); // open lower-center playfield -> rolls ~0.85s above flippers -> drains
    game.stepBackToArcade();
    expect(game.getCameraMode()).toBe('ARCADE');

    // Step forward while in ARCADE view -> Ball 1 rolls in active play (~0.85s), drains (awarding Crash Bonus) & Ball 2 serves!
    advance(game, 2.0);
    snap = game.getSnapshot();
    expect(snap.cameraMode).toBe('ARCADE');
    expect(snap.runElapsedMs).toBeGreaterThan(elapsedBeforeEsc + 700);
    expect(snap.machineState).toBe('PLAYING');
    expect(snap.currentBallNumber).toBe(2);
    expect(snap.ballsInTray).toBe(1);
    expect(snap.score).toBe(scoreBeforeEsc + ball1CrashBonus);
    expect(snap.calloutText).toBe('CRASH BONUS');

    // 4. Clicking the machine again while running resumes PLAY view WITHOUT resetting the run
    game.selectMachine();
    snap = game.getSnapshot();
    expect(snap.cameraMode).toBe('PLAY');
    expect(snap.currentBallNumber).toBe(2);
    expect(snap.ballsInTray).toBe(1);
    expect(snap.score).toBe(scoreBeforeEsc + ball1CrashBonus);

    // Drain Ball 2 -> awards Ball 2 Crash Bonus & Ball 3 loads (0 balls left in tray)
    const ball2CrashBonus = physics.getSnapshot().bonusPool;
    physics.debugPlaceBall(-0.025, 0.46, 0, 1.8, 'playfield');
    advance(game, 1.1);
    snap = game.getSnapshot();
    expect(snap.currentBallNumber).toBe(3);
    expect(snap.ballsInTray).toBe(0);
    expect(snap.score).toBe(scoreBeforeEsc + ball1CrashBonus + ball2CrashBonus);

    // Drain Ball 3 while stepped back in ARCADE view -> GAME_OVER -> auto IDLE attract mode
    const ball3CrashBonus = physics.getSnapshot().bonusPool;
    game.stepBackToArcade();
    physics.debugPlaceBall(-0.025, 0.46, 0, 1.8, 'playfield');
    advance(game, 0.3);
    snap = game.getSnapshot();
    const expectedFinalScore =
      scoreBeforeEsc + ball1CrashBonus + ball2CrashBonus + ball3CrashBonus;
    expect(snap.machineState).toBe('GAME_OVER');
    expect(snap.lastScore).toBe(expectedFinalScore);
    expect(snap.lastRunDurationMs).toBeGreaterThan(1000);

    // Verify high score persistence includes Score, Date Set, and Run Duration
    const reloadedStore = new HighScoreStore(storage);
    const saved = reloadedStore.getEntries();
    expect(saved.length).toBe(1);
    expect(saved[0].score).toBe(expectedFinalScore);
    expect(saved[0].dateSet).toBe(fixedDate.toISOString());
    expect(saved[0].runDurationMs).toBe(snap.lastRunDurationMs);

    // Wait past Game Over screen -> automatic transition to IDLE attract mode + 3 balls restocked
    advance(game, 5.2);
    snap = game.getSnapshot();
    expect(snap.machineState).toBe('IDLE');
    expect(snap.ballsInTray).toBe(3);
  });

  it('enforces zero free launch ball save, caps Extra Balls (1 banked / 2 per game) with overflow bonus, scales score by scoreMultiplier, and clears 2.2s diegetic callouts', () => {
    const storage = new MemoryStorage();
    const store = new HighScoreStore(storage);
    const physics = new PinballPhysics(902);
    const game = new GameStateMachine(physics, store);

    game.selectMachine();
    expect(game.getSnapshot().currentBallNumber).toBe(1);
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // 1. Launch ball past Deployment Light 1 -> ZERO free plunger ball save!
    physics.setPlungerHeld(true);
    advance(game, 0.9);
    physics.setPlungerHeld(false);
    advance(game, 0.25);
    expect(physics.getSnapshot().redeployTimerSec).toBe(0);

    // Move onto playfield; draining immediately would lose the ball (no free save!)
    physics.debugPlaceBall(0, 0, 0, 0, 'playfield');
    advance(game, 1 / 60);

    // 2. Clear Multiplier Drop Bank -> 2x multiplier & verify scaled scoring (no double-multiplication)
    const multBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_multiplier')!;
    for (const target of multBank.targets) {
      // bank_multiplier faces down-right (+x, +y)
      physics.debugPlaceBall(target.x + 0.024, target.y + 0.036, -0.9, -1.3, 'playfield');
      advance(game, 0.14);
    }
    let snap = game.getSnapshot();
    expect(snap.scoreMultiplier).toBe(2);
    expect(snap.calloutText).toBe('2X MULTIPLIER');

    // Callout clears cleanly after 2.2s
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    advance(game, 2.4);
    expect(game.getSnapshot().calloutText).toBeNull();

    // Score a Black Hole capture (base 20,000 -> 40,000 at 2x!)
    const scoreBeforeBH = game.getSnapshot().score;
    const bh = TABLE.kickouts.blackHole;
    physics.debugPlaceBall(bh.x, bh.y, 0, 0, 'playfield');
    advance(game, 0.05);
    snap = game.getSnapshot();
    expect(snap.score - scoreBeforeBH).toBe(TABLE.scoring.blackHolePoints * 2);
    expect(snap.calloutText).toBe('BLACK HOLE!');

    // 3. Clear Medal Drop Bank 3 times -> 1 Extra Ball banked & Medal ladder resets to 0!
    const medalBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_medal')!;
    const clearMedalBank = () => {
      for (const target of medalBank.targets) {
        physics.debugPlaceBall(target.x, target.y + 0.036, 0, -1.4, 'playfield');
        advance(game, 0.12);
      }
      physics.debugPlaceBall(-0.025, 0.06, 0, 0, 'playfield');
      advance(game, medalBank.resetDelaySec + 0.1);
    };

    for (let clear = 0; clear < 3; clear++) clearMedalBank();
    snap = game.getSnapshot();
    expect(snap.extraBallsBanked).toBe(1);
    expect(physics.getSnapshot().medalLevel).toBe(0);
    expect(snap.calloutText).toBe('EXTRA BALL!');

    // Clearing Medal Bank 3 MORE times while 1 EB is already banked hits the 1-banked cap -> converts to +50,000 bonus!
    for (let clear = 0; clear < 2; clear++) clearMedalBank();
    const scoreBeforeOverflowEb = game.getSnapshot().score;
    clearMedalBank();
    expect(game.getSnapshot().extraBallsBanked).toBe(1);
    expect(game.getSnapshot().score - scoreBeforeOverflowEb).toBeGreaterThanOrEqual(50_000);

    // Drain Ball 1 -> consumes the 1 allowed Extra Ball (0 banked), keeps currentBallNumber === 1 & ballsInTray === 2
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advance(game, 1.1);
    snap = game.getSnapshot();
    expect(snap.machineState).toBe('PLAYING');
    expect(snap.extraBallsBanked).toBe(0);
    expect(snap.currentBallNumber).toBe(1);
    expect(snap.ballsInTray).toBe(2);
    expect(snap.scoreMultiplier).toBe(1);

    // Attempting to earn a 2nd Extra Ball in the same game hits the 1-per-game hard cap -> converts to +50K bonus!
    for (let clear = 0; clear < 2; clear++) clearMedalBank();
    const scoreBeforePerGameCap = game.getSnapshot().score;
    clearMedalBank();
    expect(game.getSnapshot().extraBallsBanked).toBe(0);
    expect(game.getSnapshot().score - scoreBeforePerGameCap).toBeGreaterThanOrEqual(50_000);

    // Next drain advances cleanly to Ball 2!
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advance(game, 1.1);
    expect(game.getSnapshot().currentBallNumber).toBe(2);
    expect(game.getSnapshot().ballsInTray).toBe(1);
  });

  it('pauses run timer when waiting on plunger or once ball passes flippers, resumes on plunger release, and bounces weak plunges back onto plunger on both machines', () => {
    // --- Machine #1: Space Cadet ---
    const store1 = new HighScoreStore(new MemoryStorage());
    const phys1 = new PinballPhysics(905);
    const game1 = new GameStateMachine(phys1, store1);

    game1.selectMachine();
    // Waiting on plunger before launch + pulling plunger back: timer MUST stay 0!
    advance(game1, 1.0);
    expect(game1.getSnapshot().runElapsedMs).toBe(0);
    phys1.setPlungerHeld(true);
    advance(game1, 0.28); // Weak pull
    expect(game1.getSnapshot().runElapsedMs).toBe(0);

    // Releasing plunger immediately resumes timer!
    phys1.setPlungerHeld(false);
    game1.update(1 / 60);
    expect(game1.getSnapshot().runElapsedMs).toBeGreaterThan(0);

    // Weak plunge climbs partway up, rolls back, bounces off plunger, and settles -> timer pauses!
    advance(game1, 4.5);
    expect(phys1.getSnapshot().inShooterLane).toBe(true);
    expect(phys1.getSnapshot().plungerSettled).toBe(true);
    const pausedAfterWeakSettle = game1.getSnapshot().runElapsedMs;
    advance(game1, 1.0);
    expect(game1.getSnapshot().runElapsedMs).toBe(pausedAfterWeakSettle);

    // Strong plunge clears arch -> ball plays -> passes below flippers (y > 0.445) -> timer pauses immediately!
    phys1.setPlungerHeld(true);
    advance(game1, 0.9);
    phys1.setPlungerHeld(false);
    advance(game1, 1.85);
    expect(phys1.getSnapshot().inShooterLane).toBe(false);
    // Clear re-deploy so ball drains normally into Ball 2
    phys1.debugPlaceBall(-0.025, 0.452, 0, 0.25, 'playfield'); // Just past resting flipper tips (0.445), still above drainY (0.515)!
    const timerAtFlipperPass = game1.getSnapshot().runElapsedMs;
    // Step for 2.0s through drain + BALL_SERVE_DELAY + resting on Ball 2 plunger: timer MUST NOT advance!
    for (let f = 0; f < 180; f++) {
      // Expire re-deploy if active by stepping until Ball 2 or redeploy settles on plunger
      game1.update(1 / 60);
    }
    expect(game1.getSnapshot().runElapsedMs).toBe(timerAtFlipperPass);

    // --- Machine #2: Batman (1991) ---
    const phys2 = new BatmanPhysics(906);
    const game2 = new BatmanGameStateMachine(phys2, new HighScoreStore(new MemoryStorage()));
    game2.selectMachine();
    for (let f = 0; f < 45; f++) game2.update(1 / 60);
    expect(game2.getSnapshot().runElapsedMs).toBe(0);

    // Weak plunge on Batman climbs Axis Chemical ramp partway, rolls back, bounces off plunger & settles (never spills onto board!)
    phys2.setPlungerHeld(true);
    for (let f = 0; f < 18; f++) game2.update(1 / 60); // 0.30s weak hold
    expect(game2.getSnapshot().runElapsedMs).toBe(0);
    phys2.setPlungerHeld(false);

    let batmanRolledDown = false;
    let batmanBouncedUp = false;
    for (let f = 0; f < 300; f++) {
      game2.update(1 / 60);
      const b = phys2.getSnapshot().balls[0];
      expect(b).toBeDefined();
      expect(b.inShooterLane).toBe(true);
      if (b.vy > 0.25) batmanRolledDown = true;
      if (batmanRolledDown && b.y > 0.36 && b.vy < -0.12) {
        batmanBouncedUp = true;
      }
    }
    expect(batmanBouncedUp).toBe(true);
    expect(phys2.getSnapshot().balls[0].settledOnPlunger).toBe(true);

    const batmanPausedOnPlunger = game2.getSnapshot().runElapsedMs;
    for (let f = 0; f < 60; f++) game2.update(1 / 60);
    expect(game2.getSnapshot().runElapsedMs).toBe(batmanPausedOnPlunger);

    // Place ball right past Batman's flippers (y = 0.452 > 0.446) -> timer stays paused through drain & Ball 2 serve!
    phys2.placeBallForTest(-0.0245, 0.452, 0, 0.3, true);
    const batmanPausedPastFlippers = game2.getSnapshot().runElapsedMs;
    for (let f = 0; f < 120; f++) game2.update(1 / 60);
    expect(game2.getSnapshot().currentBallNumber).toBe(2);
    expect(game2.getSnapshot().runElapsedMs).toBe(batmanPausedPastFlippers);
  });
});
