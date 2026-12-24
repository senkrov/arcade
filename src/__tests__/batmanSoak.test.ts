import { beforeAll, describe, expect, it } from 'vitest';
import { ensureRapierInitialized } from '../physics/PinballPhysics';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { BATMAN_TABLE } from '../tables/batmanLayout';

describe('Batman (1991) Step 2 Mandatory Headless Physics Soak Test', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('completes 50 varied launches with 0 stuck balls, 0 infinite loops, 0 shooter re-entries, and rich feature engagement', () => {
    const physics = new BatmanPhysics(19910623);

    const LAUNCHES = 50;
    const MAX_RUN_SEC = 24;
    const DT = 1 / 60;

    let shooterReentries = 0;
    let infiniteLoopRuns = 0;
    let runsReachingFlippers = 0;
    let totalFlipperSaves = 0;
    let totalBumperHits = 0;
    let totalMuseumHits = 0;
    let totalBatcaveCompletions = 0;
    let totalJokerHoles = 0;
    let totalMysteryHits = 0;
    let totalOutlaneDrainsBeforeFlipper = 0;
    let totalRallySec = 0;

    for (let run = 0; run < LAUNCHES; run++) {
      physics.resetTableFeatures();
      physics.spawnBallInShooterLane();

      // Sweep realistic analog plunger holds across [0.55s .. 1.10s] (matching Machine #1 soak)
      const holdSec = 0.55 + (run / (LAUNCHES - 1)) * 0.55;
      const holdFrames = Math.ceil(holdSec / DT);

      physics.setPlungerHeld(true);
      for (let f = 0; f < holdFrames; f++) physics.step(DT);
      physics.setPlungerHeld(false);

      let reachedFlipperZone = false;
      let leftHold = 0;
      let rightHold = 0;
      let leftCooldown = 0;
      let rightCooldown = 0;
      let elapsed = 0;
      let bumperHitsThisRun = 0;
      let drained = false;

      const maxFrames = Math.round(MAX_RUN_SEC / DT);
      for (let f = 0; f < maxFrames; f++) {
        elapsed += DT;
        const snap = physics.getSnapshot();

        if (snap.balls.length === 0 && snap.activeBallCount === 0) {
          drained = true;
          break;
        }

        // Check every live non-shooter ball for illegal shooter lane re-entry
        for (const b of snap.balls) {
          if (!b.inShooterLane && b.layer === 'playfield') {
            if (b.x > BATMAN_TABLE.shooterDividerX + 0.006 && b.y > -0.34) {
              shooterReentries++;
            }
            if (b.y > 0.31 && b.x > -0.22 && b.x < 0.17) {
              reachedFlipperZone = true;
            }
          }
        }

        // Active human-like flipper control across all live balls (including multiball!)
        let wantLeft = false;
        let wantRight = false;
        for (const b of snap.balls) {
          if (b.layer !== 'playfield' || b.inShooterLane) continue;
          if (b.y > 0.34 && b.y < 0.445 && b.vy > -0.05) {
            if (b.x > -0.225 && b.x <= -0.024 && leftCooldown <= 0) wantLeft = true;
            if (b.x > -0.024 && b.x < 0.175 && rightCooldown <= 0) wantRight = true;
          }
        }

        if (wantLeft) {
          leftHold = 8;
          leftCooldown = 16;
          totalFlipperSaves++;
        }
        if (wantRight) {
          rightHold = 8;
          rightCooldown = 16;
          totalFlipperSaves++;
        }

        physics.setLeftFlipper(leftHold > 0);
        physics.setRightFlipper(rightHold > 0);
        if (leftHold > 0) leftHold--;
        if (rightHold > 0) rightHold--;
        if (leftCooldown > 0) leftCooldown--;
        if (rightCooldown > 0) rightCooldown--;

        const evts = physics.step(DT);
        for (const e of evts) {
          if (e.type === 'bumper_hit') {
            totalBumperHits++;
            bumperHitsThisRun++;
          }
          if (e.type === 'museum_letter_hit') totalMuseumHits++;
          if (e.type === 'batcave_ramp_completed') totalBatcaveCompletions++;
          if (e.type === 'joker_hole_hit') totalJokerHoles++;
          if (e.type === 'mystery_award') totalMysteryHits++;
          if (e.type === 'rollover_hit' && e.group === 'outlane' && !reachedFlipperZone) {
            totalOutlaneDrainsBeforeFlipper++;
          }
          if (e.type === 'ball_drained' && e.remainingActiveBalls === 0) {
            drained = true;
          }
        }
        if (drained) break;
      }

      physics.releaseAllInputs();
      if (reachedFlipperZone) runsReachingFlippers++;
      if (bumperHitsThisRun > 140) infiniteLoopRuns++;
      totalRallySec += elapsed;
    }

    const triggers = physics.getWatchdogTriggers();
    const summary = {
      launches: LAUNCHES,
      watchdogTriggers: triggers.length,
      stuckLocations: triggers,
      shooterReentries,
      infiniteLoopRuns,
      runsReachingFlippers,
      totalOutlaneDrainsBeforeFlipper,
      totalFlipperSaves,
      totalBumperHits,
      totalMuseumHits,
      totalBatcaveCompletions,
      totalJokerHoles,
      totalMysteryHits,
      avgRallySec: Number((totalRallySec / LAUNCHES).toFixed(2)),
    };
    console.log('[BATMAN 50-LAUNCH SOAK SUMMARY]', JSON.stringify(summary));

    expect(triggers).toHaveLength(0);
    expect(shooterReentries).toBe(0);
    expect(infiniteLoopRuns).toBe(0);
    expect(runsReachingFlippers).toBeGreaterThanOrEqual(46);
    expect(totalOutlaneDrainsBeforeFlipper).toBeLessThanOrEqual(3);
    expect(totalBumperHits).toBeGreaterThan(80);
  }, 60000);

  it('survives 15 forced 2-Ball & 3-Ball Museum Multiball + Batcave + Joker Subway sessions with 0 stuck balls and clean draining', () => {
    const physics = new BatmanPhysics(19890623);
    const DT = 1 / 60;
    const SESSIONS = 15;

    let total3BallTriggered = 0;
    let totalBatcaveReturns = 0;
    let totalSubwayEjects = 0;
    let cleanDrains = 0;

    for (let s = 0; s < SESSIONS; s++) {
      physics.resetTableFeatures();
      physics.forceMuseumOpenForTest();

      const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
      const bc = BATMAN_TABLE.batcaveRamp.entrySensor;
      const jk = BATMAN_TABLE.jokerRamp.entrySensor;

      // Kick off Stage 1 -> Stage 2 (3-Ball Museum Multiball) directly
      physics.placeBallForTest(lock.x, lock.y, 0, -0.3, true);
      for (let f = 0; f < 30; f++) physics.step(DT);

      // Lock both balls to launch 3-Ball Museum Multiball!
      physics.placeBallForTest(lock.x, lock.y, 0, -0.25, true);
      physics.placeBallForTest(lock.x - 0.008, lock.y + 0.015, 0.1, -0.35, false);

      // Also exercise Batcave ramp & Joker Skee-Ball subway on alternating sessions
      let leftHold = 0;
      let rightHold = 0;
      let triggered3Ball = false;

      for (let f = 0; f < 26 * 60; f++) {
        // At frame 90, route a ball up Batcave and at frame 140 one up Joker Ramp during multiball
        if (f === 90) {
          const snap = physics.getSnapshot();
          if (snap.balls.length < 3) {
            physics.placeBallForTest(bc.x, bc.y + 0.012, 0, -1.65, false);
          }
        }
        if (f === 140) {
          const snap = physics.getSnapshot();
          if (snap.balls.length < 3) {
            physics.placeBallForTest(jk.x + (s % 2 === 0 ? -0.015 : 0.015), jk.y + 0.012, 0, -1.5, false);
          }
        }

        // Flip actively for first 7s, then hands-off so all 3 balls must drain cleanly!
        if (f < 7 * 60) {
          const snap = physics.getSnapshot();
          for (const b of snap.balls) {
            if (b.layer === 'playfield' && !b.inShooterLane && b.y > 0.34 && b.y < 0.44 && b.vy > 0) {
              if (b.x <= -0.024 && leftHold === 0) leftHold = 7;
              if (b.x > -0.024 && rightHold === 0) rightHold = 7;
            }
          }
          physics.setLeftFlipper(leftHold > 0);
          physics.setRightFlipper(rightHold > 0);
          if (leftHold > 0) leftHold--;
          if (rightHold > 0) rightHold--;
        } else {
          physics.setLeftFlipper(false);
          physics.setRightFlipper(false);
        }

        const evts = physics.step(DT);
        for (const e of evts) {
          if (e.type === 'multiball_started' && e.stage === 'three_ball') triggered3Ball = true;
          if (e.type === 'batcave_ramp_completed') totalBatcaveReturns++;
          if (e.type === 'subway_eject') totalSubwayEjects++;
        }

        if (f > 7 * 60 && physics.getSnapshot().activeBallCount === 0) {
          cleanDrains++;
          break;
        }
      }

      if (triggered3Ball) total3BallTriggered++;
      physics.releaseAllInputs();
    }

    const triggers = physics.getWatchdogTriggers();
    const summary = {
      sessions: SESSIONS,
      total3BallTriggered,
      totalBatcaveReturns,
      totalSubwayEjects,
      cleanDrains,
      watchdogTriggers: triggers.length,
      stuckLocations: triggers,
    };
    console.log('[BATMAN MULTIBALL SOAK SUMMARY]', JSON.stringify(summary));

    expect(triggers).toHaveLength(0);
    expect(total3BallTriggered).toBe(SESSIONS);
    expect(cleanDrains).toBe(SESSIONS);
  }, 60000);

  it('drains cleanly across 20 hands-off launches with 0 stuck balls', () => {
    const physics = new BatmanPhysics(99001);
    const DT = 1 / 60;
    let drainedCount = 0;

    for (let run = 0; run < 20; run++) {
      physics.resetTableFeatures();
      physics.spawnBallInShooterLane();
      const holdSec = 0.58 + (run / 19) * 0.52;
      const holdFrames = Math.ceil(holdSec / DT);

      physics.setPlungerHeld(true);
      for (let f = 0; f < holdFrames; f++) physics.step(DT);
      physics.setPlungerHeld(false);

      // Wait past brief 7.5s ball-save so hands-off drains finish cleanly
      for (let f = 0; f < 28 * 60; f++) {
        physics.step(DT);
        if (physics.getSnapshot().activeBallCount === 0) {
          drainedCount++;
          break;
        }
      }
    }

    expect(physics.getWatchdogTriggers()).toHaveLength(0);
    expect(drainedCount).toBe(20);
  }, 45000);
});
