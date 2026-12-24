import { beforeAll, describe, expect, it } from 'vitest';
import { ensureRapierInitialized } from '../physics/PinballPhysics';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { BatmanGameStateMachine } from '../game/BatmanGameStateMachine';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { ArcadeHub } from '../machines/ArcadeHub';
import { BATMAN_TABLE } from '../tables/batmanLayout';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe('Data East Batman (1991) Ruleset & Multi-Machine Arcade Hub', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('cycles top rollover lanes with Left/Right flippers and advances 2x -> 4x -> 6x Bonus Multiplier', () => {
    const physics = new BatmanPhysics(1991);
    physics.spawnBallInShooterLane();

    // Light lane 1 directly
    physics.placeBallForTest(BATMAN_TABLE.rolloverLanes[0].x, BATMAN_TABLE.rolloverLanes[0].y, 0, 0.2);
    physics.step(1 / 60);
    expect(physics.getSnapshot().rolloverLit['top_lane_1']).toBe(true);
    expect(physics.getSnapshot().rolloverLit['top_lane_2']).toBe(false);

    // Right flipper shifts right: lane 1 -> lane 2
    physics.setRightFlipper(true);
    physics.setRightFlipper(false);
    expect(physics.getSnapshot().rolloverLit['top_lane_1']).toBe(false);
    expect(physics.getSnapshot().rolloverLit['top_lane_2']).toBe(true);

    // Left flipper shifts left: lane 2 -> lane 1
    physics.setLeftFlipper(true);
    physics.setLeftFlipper(false);
    expect(physics.getSnapshot().rolloverLit['top_lane_1']).toBe(true);
    expect(physics.getSnapshot().rolloverLit['top_lane_2']).toBe(false);

    // Complete all 3 top lanes to advance 1x -> 2x
    physics.placeBallForTest(BATMAN_TABLE.rolloverLanes[1].x, BATMAN_TABLE.rolloverLanes[1].y, 0, 0.2);
    physics.step(1 / 60);
    physics.placeBallForTest(BATMAN_TABLE.rolloverLanes[2].x, BATMAN_TABLE.rolloverLanes[2].y, 0, 0.2);
    const evts = physics.step(1 / 60);

    expect(evts.some((e) => e.type === 'top_lanes_cleared' && e.bonusMultiplier === 2)).toBe(true);
    expect(physics.getSnapshot().bonusMultiplier).toBe(2);
  });

  it('spells B-A-T-M-A-N on Flugelheim Museum drop wall, drops wall, and runs 2-Ball -> 3-Ball Museum Multiball + Jackpot + Victory Lap', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(2024);
    const store = new HighScoreStore(storage, 'test_batman');
    const game = new BatmanGameStateMachine(physics, store);

    game.selectMachine();
    expect(game.getSnapshot().ballsInTray).toBe(2);

    const dw = BATMAN_TABLE.flugelheimMuseum.dropWall;
    let wallDropped = false;
    let started2Ball = false;

    // Hit the Museum drop wall 6 times to spell B-A-T-M-A-N
    for (let hit = 0; hit < 6; hit++) {
      physics.placeBallForTest(dw.x - 0.025, dw.y + 0.045, 0.75, -1.35);
      for (let f = 0; f < 22; f++) {
        const evts = game.update(1 / 60);
        if (evts.some((e) => e.type === 'museum_wall_dropped')) {
          wallDropped = true;
        }
        if (evts.some((e) => e.type === 'multiball_started' && e.stage === 'two_ball')) {
          started2Ball = true;
        }
      }
    }

    expect(wallDropped).toBe(true);
    expect(physics.getSnapshot().batmanLettersLit).toBe(6);
    expect(physics.getSnapshot().museumWallDown).toBe(true);

    // Stage 1: Shoot into open Flugelheim Museum -> 2-Ball Multiball!
    const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
    if (!started2Ball) {
      physics.placeBallForTest(lock.x, lock.y, 0, -0.3);
      for (let f = 0; f < 55; f++) {
        const evts = game.update(1 / 60);
        if (evts.some((e) => e.type === 'multiball_started' && e.stage === 'two_ball')) {
          started2Ball = true;
        }
      }
    }
    expect(started2Ball).toBe(true);
    expect(physics.getSnapshot().multiballStage).toBe('two_ball');
    expect(physics.getSnapshot().activeBallCount).toBe(2);
    // Apron ball tray MUST NOT decrement for temporary multiball balls!
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // Stage 2: Lock BOTH balls inside Museum during 2-Ball -> 3-Ball Museum Multiball + Jackpot Lit!
    physics.placeBallForTest(lock.x, lock.y, 0, -0.2, true);
    physics.placeBallForTest(lock.x - 0.008, lock.y + 0.015, 0.1, -0.4, false);
    let started3Ball = false;
    for (let f = 0; f < 65; f++) {
      const evts = game.update(1 / 60);
      if (evts.some((e) => e.type === 'multiball_started' && e.stage === 'three_ball')) {
        started3Ball = true;
      }
    }
    expect(started3Ball).toBe(true);
    expect(physics.getSnapshot().multiballStage).toBe('three_ball');
    expect(physics.getSnapshot().museumJackpotLit).toBe(true);
    expect(physics.getSnapshot().activeBallCount).toBe(3);
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // Shoot Batcave center ramp to collect Museum Jackpot -> lights Victory Lap!
    const bc = BATMAN_TABLE.batcaveRamp.entrySensor;
    physics.placeBallForTest(bc.x, bc.y + 0.012, 0, -1.65, false);
    let jackpotCollected = false;
    for (let f = 0; f < 45; f++) {
      const evts = game.update(1 / 60);
      if (evts.some((e) => e.type === 'batcave_ramp_completed' && e.award === 'MUSEUM_JACKPOT')) {
        jackpotCollected = true;
      }
    }
    expect(jackpotCollected).toBe(true);
    expect(physics.getSnapshot().victoryLapLit).toBe(true);

    // Consecutive Batcave shot collects Victory Lap!
    physics.placeBallForTest(bc.x, bc.y + 0.012, 0, -1.65, false);
    let victoryLapCollected = false;
    for (let f = 0; f < 45; f++) {
      const evts = game.update(1 / 60);
      if (evts.some((e) => e.type === 'batcave_ramp_completed' && e.award === 'VICTORY_LAP')) {
        victoryLapCollected = true;
      }
    }
    expect(victoryLapCollected).toBe(true);
  });

  it('cycles Batcave Ramp Values (1M, Super Turbos, Fast Money, 1M Plus, Max 6x, Instant 2-Ball) with working Left/Right diverter', () => {
    const physics = new BatmanPhysics(777);
    const bc = BATMAN_TABLE.batcaveRamp.entrySensor;
    const collectedAwards: string[] = [];
    const diverterSides: string[] = [];

    for (let shot = 0; shot < 6; shot++) {
      physics.placeBallForTest(bc.x, bc.y + 0.012, 0, -1.7, true);
      for (let f = 0; f < 95; f++) {
        const evts = physics.step(1 / 60);
        for (const e of evts) {
          if (e.type === 'batcave_ramp_completed') {
            collectedAwards.push(e.award);
            diverterSides.push(e.diverterSide);
          }
        }
      }
      // Clear timed Million Plus mode between verification shots so we visit all 6 base Ramp Values
      if (shot === 3) {
        for (let f = 0; f < 19 * 60; f++) {
          physics.step(1 / 60);
        }
      }
    }

    expect(collectedAwards).toEqual([
      '1_MILLION',
      'SUPER_TURBOS',
      'FAST_MONEY',
      'MILLION_PLUS',
      'MAX_MULTIPLIER',
      'INSTANT_2_BALL',
    ]);
    expect(diverterSides).toEqual(['left', 'right', 'left', 'right', 'left', 'right']);
    expect(physics.getSnapshot().bonusMultiplier).toBe(6);
  });

  it('launches Joker Jump Skee-Ball Ramp into Left Eye, Right Eye, and lit 4M Mouth via under-playfield subway', () => {
    const physics = new BatmanPhysics(404);
    const jk = BATMAN_TABLE.jokerRamp.entrySensor;

    let sawSubway = false;
    let sawEject = false;
    const holesHit: string[] = [];

    // Shot 1: Aim slightly left up Joker ramp -> Left Eye (2M)
    physics.placeBallForTest(jk.x - 0.016, jk.y + 0.012, -0.18, -1.55, true);
    for (let f = 0; f < 110; f++) {
      const evts = physics.step(1 / 60);
      const snap = physics.getSnapshot();
      if (snap.balls[0]?.layer === 'subway' && snap.balls[0].height < 0) sawSubway = true;
      for (const e of evts) {
        if (e.type === 'joker_hole_hit') holesHit.push(e.hole);
        if (e.type === 'subway_eject') sawEject = true;
      }
    }

    // Shot 2: Aim slightly right up Joker ramp -> Right Eye (2M) -> lights Mouth!
    physics.placeBallForTest(jk.x + 0.016, jk.y + 0.012, 0.18, -1.55, true);
    for (let f = 0; f < 110; f++) {
      const evts = physics.step(1 / 60);
      for (const e of evts) {
        if (e.type === 'joker_hole_hit') holesHit.push(e.hole);
      }
    }

    expect(physics.getSnapshot().jokerMouthLit).toBe(true);

    // Shot 3: Medium center shot -> Lit Mouth (4M + Shoot Joker bonus round!)
    physics.placeBallForTest(jk.x, jk.y + 0.012, 0, -1.05, true);
    let litMouth4M = false;
    for (let f = 0; f < 110; f++) {
      const evts = physics.step(1 / 60);
      for (const e of evts) {
        if (e.type === 'joker_hole_hit' && e.hole === 'mouth' && e.litMouthPayout) {
          litMouth4M = true;
        }
      }
    }

    expect(holesHit).toContain('leftEye');
    expect(holesHit).toContain('rightEye');
    expect(sawSubway).toBe(true);
    expect(sawEject).toBe(true);
    expect(litMouth4M).toBe(true);
    expect(physics.getSnapshot().shootJokerTimerSec).toBeGreaterThan(15);
  });

  it('handles Left Mystery Scoop safely and cradles smoothly on raised flippers', () => {
    const physics = new BatmanPhysics(555);
    const scoop = BATMAN_TABLE.mysteryScoop;

    physics.placeBallForTest(scoop.x, scoop.y, 0, 0.1, true);
    let sawMystery = false;
    let ejectVx = 0;
    for (let f = 0; f < 42; f++) {
      const evts = physics.step(1 / 60);
      if (evts.some((e) => e.type === 'mystery_award')) sawMystery = true;
      const b = physics.getSnapshot().balls[0];
      if (b && b.layer === 'playfield' && f > 33 && ejectVx === 0) {
        ejectVx = b.vx;
      }
    }
    expect(sawMystery).toBe(true);
    expect(ejectVx).toBeGreaterThan(0.35); // Safe kickout right toward flipper, never center drain

    // Smooth low-bounce cradling on held-up left flipper
    physics.setLeftFlipper(true);
    for (let f = 0; f < 10; f++) physics.step(1 / 60);
    physics.placeBallForTest(-0.207, 0.285, 0, 0.35, true);
    for (let f = 0; f < 95; f++) physics.step(1 / 60);
    const cradled = physics.getSnapshot().balls[0];
    expect(cradled).toBeDefined();
    expect(Math.hypot(cradled.vx, cradled.vy)).toBeLessThan(0.28);
    expect(cradled.y).toBeGreaterThan(0.32);
    expect(cradled.y).toBeLessThan(0.44);
  });

  it('runs Machine #1 and Machine #2 simultaneously without pausing when stepping back with Esc', () => {
    const storage = new MemoryStorage();
    const hub = new ArcadeHub({ storage, seed1: 11, seed2: 22 });

    // Start Machine #1 and launch its ball
    hub.selectMachine('space_cadet');
    hub.setPlungerHeld(true);
    for (let f = 0; f < 40; f++) hub.update(1 / 60);
    hub.setPlungerHeld(false);
    for (let f = 0; f < 30; f++) hub.update(1 / 60);

    const m1TimeBeforeEsc = hub.machine1Game.getSnapshot().runElapsedMs;
    const m1BallBeforeEsc = { ...hub.machine1Physics.getSnapshot() };

    // Press Esc -> Arcade View -> cycle to Machine #2 -> Enter Batman!
    hub.stepBackToArcade();
    expect(hub.getCameraMode()).toBe('ARCADE');
    expect(hub.cycleFocus(1)).toBe('batman_1991');
    hub.selectMachine('batman_1991');
    expect(hub.getActiveMachineId()).toBe('batman_1991');

    // Step 1 second while playing Machine #2: Machine #1 MUST keep simulating without pausing!
    for (let f = 0; f < 60; f++) hub.update(1 / 60);

    const m1TimeAfter = hub.machine1Game.getSnapshot().runElapsedMs;
    const m1BallAfter = hub.machine1Physics.getSnapshot();
    expect(m1TimeAfter).toBeGreaterThan(m1TimeBeforeEsc + 900);
    expect(
      Math.hypot(m1BallAfter.ballX - m1BallBeforeEsc.ballX, m1BallAfter.ballY - m1BallBeforeEsc.ballY),
    ).toBeGreaterThan(0.05);
  });
});
