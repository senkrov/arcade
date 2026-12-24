import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';

describe('50-Launch Headless Physics Soak Test (Space Cadet 3-Layer Verification)', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('completes 50 varied launches with 0 stuck balls, 0 infinite loops, 0 shooter re-entries, and healthy flipper rallies', () => {
    const LAUNCH_COUNT = 50;
    const MAX_SIM_SEC_PER_RUN = 25;
    const DT = 1 / 60;

    let totalWatchdogTriggers = 0;
    let totalShooterReentries = 0;
    let infiniteLoopRuns = 0;
    let runsReachingFlippers = 0;
    let totalInlaneFeeds = 0;
    let totalBonusLaneFeeds = 0;
    let totalOutlaneDrains = 0;
    let totalOutlaneDrainsBeforeFlipper = 0;
    let totalKickbacksFired = 0;
    let totalFlipperSaves = 0;
    let totalBumperHits = 0;
    let totalDropHits = 0;
    let totalRampCompletions = 0;
    let totalLaunchDeckDrops = 0;
    let totalRedeploys = 0;
    let totalSkillShots = 0;
    let totalRallySec = 0;
    let maxRallySec = 0;

    const stuckLocations: Array<{ run: number; x: number; y: number; layer: string }> = [];

    for (let run = 0; run < LAUNCH_COUNT; run++) {
      const physics = new PinballPhysics(1000 + run * 37);
      physics.spawnBallInShooterLane();

      // Sweep realistic Space Cadet plunger holds across [0.55s .. 1.10s]
      const holdSec = 0.55 + (run / (LAUNCH_COUNT - 1)) * 0.55;
      physics.setPlungerHeld(true);
      const holdFrames = Math.ceil(holdSec / DT);
      for (let f = 0; f < holdFrames; f++) {
        physics.step(DT);
      }
      physics.setPlungerHeld(false);

      let leftTimer = 0;
      let rightTimer = 0;
      let leftCooldown = 0;
      let rightCooldown = 0;
      let redeployHoldFrames = 0;

      let leftShooterLane = false;
      let reachedFlipperZone = false;
      let hadOutlaneHit = false;
      let hadFlipperActuation = false;
      let elapsedSec = 0;

      // Track potential infinite oscillation (e.g., stuck banging in upper bumpers/slingshots > 12s straight)
      let continuousKickerRunSec = 0;
      let kickerHitsInWindow = 0;

      const maxFrames = Math.ceil(MAX_SIM_SEC_PER_RUN / DT);
      for (let f = 0; f < maxFrames; f++) {
        if (redeployHoldFrames > 0) {
          redeployHoldFrames -= 1;
          if (redeployHoldFrames === 0) {
            physics.setPlungerHeld(false);
          }
        }

        const events = physics.step(DT);
        elapsedSec += DT;
        const snap = physics.getSnapshot();

        if (!snap.ballActive) {
          break;
        }

        // Check events first so legitimate Re-Deploy respawns reset shooter-exit tracking
        let hitKicker = false;
        let redeployedThisFrame = false;
        for (const e of events) {
          if (e.type === 'ball_redeployed') {
            totalRedeploys += 1;
            leftShooterLane = false;
            redeployedThisFrame = true;
            // Re-launch the redeployed ball cleanly
            physics.setPlungerHeld(true);
            redeployHoldFrames = Math.ceil(0.85 / DT);
          } else if (e.type === 'secondary_kickback_fired') {
            // Authentic Windows Right Secondary Out Kicker legitimately fires ball across into Deployment Chute!
            leftShooterLane = false;
            redeployedThisFrame = true;
          } else if (e.type === 'bumper_hit') {
            totalBumperHits += 1;
            hitKicker = true;
          } else if (e.type === 'slingshot_hit') {
            hitKicker = true;
          } else if (e.type === 'drop_target_hit') {
            totalDropHits += 1;
          } else if (e.type === 'ramp_completed') {
            totalRampCompletions += 1;
          } else if (e.type === 'launch_deck_dropped') {
            totalLaunchDeckDrops += 1;
          } else if (e.type === 'kickback_fired') {
            totalKickbacksFired += 1;
          } else if (e.type === 'skill_shot_awarded') {
            totalSkillShots += 1;
          } else if (e.type === 'rollover_hit') {
            if (e.group === 'inlane') totalInlaneFeeds += 1;
            if (e.group === 'bonus') totalBonusLaneFeeds += 1;
            if (e.group === 'outlane') hadOutlaneHit = true;
          }
        }

        if (!redeployedThisFrame) {
          if (!snap.inShooterLane) {
            leftShooterLane = true;
          }
          // Verify ball never sneaks back into shooter lane after exiting
          if (leftShooterLane && snap.ballX > TABLE.shooterDividerX + 0.008 && snap.ballY > -0.32) {
            totalShooterReentries += 1;
          }
        }

        if (hitKicker) {
          kickerHitsInWindow += 1;
        }
        if (snap.ballY < 0.34 && snap.ballLayer === 'playfield' && !snap.ballCaptured) {
          continuousKickerRunSec += DT;
        } else {
          continuousKickerRunSec = 0;
          kickerHitsInWindow = 0;
        }

        // Check if ball enters playable flipper zone
        if (
          !snap.inShooterLane &&
          snap.ballLayer === 'playfield' &&
          snap.ballY >= 0.33 &&
          snap.ballY <= 0.455 &&
          snap.ballX >= -0.22 &&
          snap.ballX <= 0.17
        ) {
          reachedFlipperZone = true;
        }

        // Basic simulated player flipper actuation when ball approaches either flipper
        leftCooldown = Math.max(0, leftCooldown - DT);
        rightCooldown = Math.max(0, rightCooldown - DT);

        if (
          leftTimer <= 0 &&
          leftCooldown <= 0 &&
          !snap.inShooterLane &&
          !snap.ballCaptured &&
          snap.ballLayer === 'playfield' &&
          snap.ballY > 0.355 &&
          snap.ballY < 0.445 &&
          snap.ballX > -0.155 &&
          snap.ballX < -0.032 &&
          snap.ballVy > 0.08
        ) {
          leftTimer = 0.11;
          leftCooldown = 0.24;
          physics.setLeftFlipper(true);
          hadFlipperActuation = true;
          totalFlipperSaves += 1;
        }

        if (
          rightTimer <= 0 &&
          rightCooldown <= 0 &&
          !snap.inShooterLane &&
          !snap.ballCaptured &&
          snap.ballLayer === 'playfield' &&
          snap.ballY > 0.355 &&
          snap.ballY < 0.445 &&
          snap.ballX > -0.018 &&
          snap.ballX < 0.105 &&
          snap.ballVy > 0.08
        ) {
          rightTimer = 0.11;
          rightCooldown = 0.24;
          physics.setRightFlipper(true);
          hadFlipperActuation = true;
          totalFlipperSaves += 1;
        }

        if (leftTimer > 0) {
          leftTimer -= DT;
          if (leftTimer <= 0) physics.setLeftFlipper(false);
        }
        if (rightTimer > 0) {
          rightTimer -= DT;
          if (rightTimer <= 0) physics.setRightFlipper(false);
        }
      }

      physics.setLeftFlipper(false);
      physics.setRightFlipper(false);
      physics.setPlungerHeld(false);

      const triggers = physics.getWatchdogTriggers();
      totalWatchdogTriggers += triggers.length;
      for (const tr of triggers) {
        stuckLocations.push({ run, ...tr });
      }

      if (continuousKickerRunSec > 12.0 && kickerHitsInWindow > 35) {
        infiniteLoopRuns += 1;
      }

      if (reachedFlipperZone) {
        runsReachingFlippers += 1;
      }
      if (hadOutlaneHit && !physics.getSnapshot().ballActive) {
        totalOutlaneDrains += 1;
      }
      if (hadOutlaneHit && !hadFlipperActuation && !physics.getSnapshot().ballActive) {
        totalOutlaneDrainsBeforeFlipper += 1;
      }

      totalRallySec += elapsedSec;
      if (elapsedSec > maxRallySec) maxRallySec = elapsedSec;
    }

    const avgRallySec = totalRallySec / LAUNCH_COUNT;
    console.log(
      '[SOAK SUMMARY]',
      JSON.stringify({
        launches: LAUNCH_COUNT,
        watchdogTriggers: totalWatchdogTriggers,
        stuckLocations,
        shooterReentries: totalShooterReentries,
        infiniteLoopRuns,
        runsReachingFlippers,
        totalInlaneFeeds,
        totalBonusLaneFeeds,
        totalOutlaneDrains,
        totalOutlaneDrainsBeforeFlipper,
        totalKickbacksFired,
        totalFlipperSaves,
        totalBumperHits,
        totalDropHits,
        totalRampCompletions,
        totalLaunchDeckDrops,
        totalRedeploys,
        totalSkillShots,
        avgRallySec: Number(avgRallySec.toFixed(2)),
        maxRallySec: Number(maxRallySec.toFixed(2)),
      }),
    );

    expect(totalWatchdogTriggers).toBe(0);
    expect(totalShooterReentries).toBe(0);
    expect(infiniteLoopRuns).toBe(0);
    expect(runsReachingFlippers).toBeGreaterThanOrEqual(45);
    expect(totalOutlaneDrainsBeforeFlipper).toBe(0);
    expect(totalOutlaneDrains).toBeLessThanOrEqual(8);
    expect(totalFlipperSaves).toBeGreaterThan(100);
    expect(avgRallySec).toBeGreaterThan(10.0);
  });

  it('drains cleanly with 0 stuck balls and 0 infinite loops across 20 hands-off launches', () => {
    const LAUNCH_COUNT = 20;
    const DT = 1 / 60;
    let totalWatchdog = 0;
    let drainedCount = 0;

    for (let run = 0; run < LAUNCH_COUNT; run++) {
      const physics = new PinballPhysics(5000 + run * 53);
      physics.spawnBallInShooterLane();
      const holdSec = 0.58 + (run / (LAUNCH_COUNT - 1)) * 0.52;
      physics.setPlungerHeld(true);
      for (let f = 0; f < Math.ceil(holdSec / DT); f++) physics.step(DT);
      physics.setPlungerHeld(false);

      let redeployHoldFrames = 0;
      for (let f = 0; f < Math.ceil(40 / DT); f++) {
        if (redeployHoldFrames > 0) {
          redeployHoldFrames -= 1;
          if (redeployHoldFrames === 0) physics.setPlungerHeld(false);
        }
        const evts = physics.step(DT);
        if (evts.some((e) => e.type === 'ball_redeployed')) {
          physics.setPlungerHeld(true);
          redeployHoldFrames = Math.ceil(0.88 / DT);
        }
        if (!physics.getSnapshot().ballActive) {
          drainedCount += 1;
          break;
        }
      }
      totalWatchdog += physics.getWatchdogTriggers().length;
    }

    expect(totalWatchdog).toBe(0);
    expect(drainedCount).toBe(LAUNCH_COUNT);
  });
});
