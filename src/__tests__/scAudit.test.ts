import { beforeAll, describe, expect, it } from 'vitest';
import { SoundEngine } from '../audio/SoundEngine';
import { TABLE } from '../config/tableLayout';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import type { PhysicsEvent } from '../physics/types';

function stepSec(physics: PinballPhysics, seconds: number, dt = 1 / 60): PhysicsEvent[] {
  const all: PhysicsEvent[] = [];
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++) {
    all.push(...physics.step(dt));
  }
  return all;
}

function clearDropBank(physics: PinballPhysics, bankId: string): PhysicsEvent[] {
  const bank = TABLE.dropTargetBanks.find((b) => b.id === bankId)!;
  const events: PhysicsEvent[] = [];

  for (const target of bank.targets) {
    if (bankId === 'bank_booster') {
      // Right vertical bank facing left (-x)
      physics.debugPlaceBall(target.x - 0.042, target.y, 1.35, 0, 'playfield');
    } else if (bankId === 'bank_medal') {
      // Center-upper bank under Attack Bumper #1 facing down (+y)
      physics.debugPlaceBall(target.x, target.y + 0.036, 0, -1.35, 'playfield');
    } else {
      // bank_multiplier angled bank facing down-right (+x, +y)
      physics.debugPlaceBall(target.x + 0.024, target.y + 0.036, -0.95, -1.35, 'playfield');
    }
    events.push(...stepSec(physics, 0.14));
  }

  // Park ball clear of bank so reset timer completes cleanly
  physics.debugPlaceBall(-0.025, 0.06, 0, 0, 'playfield');
  events.push(...stepSec(physics, bank.resetDelaySec + 0.12));
  return events;
}

describe('Authentic 3D Pinball: Space Cadet — Complete Feature Audit', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('1. Launch Ramp -> Launch Deck -> 3 Launch Lanes + Launch Bumper Tiers + Drop Hole -> Reflex Shot', () => {
    const physics = new PinballPhysics(101);
    physics.spawnBallInShooterLane();

    // Cross all 3 launch_lane_1..3 on launch_deck -> upgrades launchBumperTier 0 -> 1
    const launchLanes = TABLE.rolloverLanes.filter((l) => l.group === 'launch');
    expect(launchLanes.length).toBe(3);

    const laneEvents: PhysicsEvent[] = [];
    for (const lane of launchLanes) {
      physics.debugPlaceBall(lane.x, lane.y, 0, 0.05, 'launch_deck');
      laneEvents.push(...stepSec(physics, 0.03));
    }
    expect(laneEvents.some((e) => e.type === 'launch_lanes_cleared')).toBe(true);
    expect(
      laneEvents.some((e) => e.type === 'bumper_upgraded' && e.group === 'launch' && e.tier === 1),
    ).toBe(true);
    expect(physics.getSnapshot().launchBumperTier).toBe(1);

    // Hit Launch Bumper #7 on launch_deck -> scores Tier 1 points (2,500)
    const lb7 = TABLE.bumpers.find((b) => b.id === 'bumper_launch_7')!;
    physics.debugPlaceBall(lb7.x, lb7.y - lb7.radius - 0.024, 0, 0.9, 'launch_deck');
    const lbEvts = stepSec(physics, 0.18);
    const lbHit = lbEvts.find((e) => e.type === 'bumper_hit' && e.group === 'launch');
    expect(lbHit).toBeDefined();
    if (lbHit?.type === 'bumper_hit') {
      expect(lbHit.tier).toBe(1);
      expect(lbHit.points).toBe(TABLE.scoring.launchBumperByTier[1]);
    }

    // Enter Launch Deck Drop Hole -> drops to playfield onto left_bonus_lane & arms Reflex Shot (4.5s)
    const hole = TABLE.launchDeck.dropHole;
    physics.debugPlaceBall(hole.x, hole.y, 0, 0.1, 'launch_deck');
    const dropEvts = stepSec(physics, hole.holdSec + 0.35);
    expect(dropEvts.some((e) => e.type === 'launch_deck_dropped')).toBe(true);
    expect(
      dropEvts.some((e) => e.type === 'rollover_hit' && e.id === 'left_bonus_lane'),
    ).toBe(true);
    expect(physics.getSnapshot().ballLayer).toBe('playfield');
    expect(physics.getSnapshot().reflexTimerSec).toBeGreaterThan(3.8);

    // Immediately shoot Launch Ramp while reflexTimerSec > 0 -> 25,000 pt Reflex Shot!
    physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    const rampEvts = stepSec(physics, 1.5);
    const rampComplete = rampEvts.find((e) => e.type === 'ramp_completed');
    expect(rampComplete).toBeDefined();
    if (rampComplete?.type === 'ramp_completed') {
      expect(rampComplete.isReflexShot).toBe(true);
      expect(rampComplete.points).toBe(TABLE.scoring.reflexShotPoints);
    }
    expect(physics.getSnapshot().reflexTimerSec).toBe(0);
  });

  it('2. 4 Attack Bumpers + Flipper Lane Rotation (top & launch lanes) + Tier Upgrade & 60s Decay', () => {
    const physics = new PinballPhysics(102);
    physics.spawnBallInShooterLane();

    // Light top_lane_1 and launch_lane_1
    const top1 = TABLE.rolloverLanes.find((l) => l.id === 'top_lane_1')!;
    physics.debugPlaceBall(top1.x, top1.y, 0, 0.1, 'playfield');
    stepSec(physics, 0.03);
    const launch1 = TABLE.rolloverLanes.find((l) => l.id === 'launch_lane_1')!;
    physics.debugPlaceBall(launch1.x, launch1.y, 0, 0.1, 'launch_deck');
    stepSec(physics, 0.03);

    let snap = physics.getSnapshot();
    expect([snap.rolloverLit.top_lane_1, snap.rolloverLit.top_lane_2, snap.rolloverLit.top_lane_3]).toEqual([
      true,
      false,
      false,
    ]);
    expect([
      snap.rolloverLit.launch_lane_1,
      snap.rolloverLit.launch_lane_2,
      snap.rolloverLit.launch_lane_3,
    ]).toEqual([true, false, false]);

    // Right flipper rotates RIGHT: [T, F, F] -> [F, T, F]
    physics.setRightFlipper(true);
    physics.setRightFlipper(false);
    snap = physics.getSnapshot();
    expect([snap.rolloverLit.top_lane_1, snap.rolloverLit.top_lane_2, snap.rolloverLit.top_lane_3]).toEqual([
      false,
      true,
      false,
    ]);
    expect([
      snap.rolloverLit.launch_lane_1,
      snap.rolloverLit.launch_lane_2,
      snap.rolloverLit.launch_lane_3,
    ]).toEqual([false, true, false]);

    // Left flipper rotates LEFT: [F, T, F] -> [T, F, F] -> [F, F, T]
    physics.setLeftFlipper(true);
    physics.setLeftFlipper(false);
    physics.setLeftFlipper(true);
    physics.setLeftFlipper(false);
    snap = physics.getSnapshot();
    expect([snap.rolloverLit.top_lane_1, snap.rolloverLit.top_lane_2, snap.rolloverLit.top_lane_3]).toEqual([
      false,
      false,
      true,
    ]);
    expect([
      snap.rolloverLit.launch_lane_1,
      snap.rolloverLit.launch_lane_2,
      snap.rolloverLit.launch_lane_3,
    ]).toEqual([false, false, true]);

    // Complete remaining top lanes (top_lane_1 and top_lane_2) -> upgrades Attack Bumpers to Tier 1 (1,000 pts)
    const top2 = TABLE.rolloverLanes.find((l) => l.id === 'top_lane_2')!;
    physics.debugPlaceBall(top1.x, top1.y, 0, 0.1, 'playfield');
    stepSec(physics, 0.03);
    physics.debugPlaceBall(top2.x, top2.y, 0, 0.1, 'playfield');
    const clearEvts = stepSec(physics, 0.05);
    expect(clearEvts.some((e) => e.type === 'top_lanes_cleared')).toBe(true);
    expect(
      clearEvts.some((e) => e.type === 'bumper_upgraded' && e.group === 'attack' && e.tier === 1),
    ).toBe(true);
    expect(physics.getSnapshot().attackBumperTier).toBe(1);

    // Hit Attack Bumper #2 at Tier 1 -> scores 1,000 pts
    const b2 = TABLE.bumpers.find((b) => b.id === 'bumper_attack_2')!;
    physics.debugPlaceBall(b2.x, b2.y + b2.radius + 0.03, 0, -0.9, 'playfield');
    const hitEvts = stepSec(physics, 0.18);
    const bHit = hitEvts.find((e) => e.type === 'bumper_hit' && e.id === 'bumper_attack_2');
    expect(bHit).toBeDefined();
    if (bHit?.type === 'bumper_hit') {
      expect(bHit.tier).toBe(1);
      expect(bHit.points).toBe(TABLE.scoring.attackBumperByTier[1]);
    }

    // 60s tier decay drops Attack Bumpers back to Tier 0 (hold ball stationary in shooter lane)
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    const decayEvts = stepSec(physics, 61.0, 0.1);
    expect(
      decayEvts.some((e) => e.type === 'bumper_upgraded' && e.group === 'attack' && e.tier === 0),
    ).toBe(true);
    expect(physics.getSnapshot().attackBumperTier).toBe(0);
  });

  it('3. 5-Level Hyperspace Kickout + Center Drain Post + Extra Ball Lit + Center Gravity Well', () => {
    const physics = new PinballPhysics(103);
    const hs = TABLE.kickouts.hyperspace;

    const triggerHyperspace = (): PhysicsEvent[] => {
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.3, 'playfield');
      const fired = stepSec(physics, hs.holdSec + 0.15);
      // Park safely in shooter lane while 0.75s re-entry cooldown expires
      physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
      fired.push(...stepSec(physics, 0.7));
      return fired;
    };

    // Level 1: 10,000 pts
    let evts = triggerHyperspace();
    let hsHit = evts.find((e) => e.type === 'hyperspace_hit');
    expect(hsHit).toMatchObject({
      type: 'hyperspace_hit',
      level: 1,
      points: 10000,
      isReflexShot: false,
      rewardLabel: 'HYPERSPACE L1',
    });
    expect(evts.some((e) => e.type === 'kickout_ejected' && e.id === hs.id)).toBe(true);
    expect(physics.getSnapshot().hyperspaceLevel).toBe(1);
    // Ejecting from Hyperspace arms 5s Hyperspace Reflex Shot (20,000 pts)!
    expect(physics.getSnapshot().hyperspaceReflexTimerSec).toBeGreaterThan(0);

    // Level 2 (while Hyperspace Reflex Shot is STILL active -> 20,000 + Jackpot 20,000 + Reflex 20,000 = 60,000!)
    evts = triggerHyperspace();
    hsHit = evts.find((e) => e.type === 'hyperspace_hit');
    expect(hsHit).toMatchObject({
      type: 'hyperspace_hit',
      level: 2,
      points: 20000 + TABLE.scoring.initialJackpotPool + TABLE.scoring.hyperspaceReflexPoints,
      isReflexShot: true,
      rewardLabel: 'JACKPOT!',
    });
    expect(physics.getSnapshot().hyperspaceLevel).toBe(2);

    // Wait past reflex window, then Level 3 -> raises Green Center Drain Post for short 8s / 1-hit shield!
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    stepSec(physics, TABLE.scoring.reflexWindowSec + 0.2, 0.1);
    evts = triggerHyperspace();
    hsHit = evts.find((e) => e.type === 'hyperspace_hit');
    expect(hsHit).toMatchObject({
      type: 'hyperspace_hit',
      level: 3,
      points: 20000,
      rewardLabel: 'CENTER POST UP',
    });
    expect(evts.some((e) => e.type === 'center_post_changed' && e.up === true)).toBe(true);
    expect(physics.getSnapshot().centerPostUp).toBe(true);
    expect(physics.getSnapshot().centerPostTimerSec).toBeGreaterThan(4);
    expect(physics.getSnapshot().centerPostTimerSec).toBeLessThanOrEqual(8);
    expect(physics.getSnapshot().centerPostHitsRemaining).toBe(1);

    // Single hit saves ball once AND immediately retracts center post so it can never trap a draining ball!
    const cp = TABLE.centerPost;
    physics.debugPlaceBall(cp.x, cp.y - cp.radius - 0.032, 0, 0.9, 'playfield');
    const cpBreakEvts = stepSec(physics, 0.25);
    expect(cpBreakEvts.some((e) => e.type === 'center_post_hit')).toBe(true);
    expect(physics.getSnapshot().ballVy).toBeLessThan(0); // bounced back UP!
    expect(cpBreakEvts.some((e) => e.type === 'center_post_changed' && e.up === false)).toBe(true);
    expect(physics.getSnapshot().centerPostUp).toBe(false);

    // Level 4 -> lights Extra Ball on Outlanes!
    evts = triggerHyperspace();
    hsHit = evts.find((e) => e.type === 'hyperspace_hit');
    expect(hsHit).toMatchObject({
      type: 'hyperspace_hit',
      level: 4,
      rewardLabel: 'EXTRA BALL LIT',
    });
    expect(physics.getSnapshot().extraBallLit).toBe(true);

    // Crossing left_outlane collects Extra Ball!
    const leftOut = TABLE.rolloverLanes.find((l) => l.id === 'left_outlane')!;
    physics.debugPlaceBall(leftOut.x, leftOut.y, 0, 0.1, 'playfield');
    const outEvts = stepSec(physics, 0.04);
    expect(outEvts.some((e) => e.type === 'extra_ball_awarded')).toBe(true);
    expect(physics.getSnapshot().extraBallLit).toBe(false);

    // Level 5 -> 150,000 + resets hyperspaceLevel = 0 + activates Center Gravity Well!
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    stepSec(physics, TABLE.scoring.reflexWindowSec + 0.2, 0.1);
    evts = triggerHyperspace();
    hsHit = evts.find((e) => e.type === 'hyperspace_hit');
    expect(hsHit).toMatchObject({
      type: 'hyperspace_hit',
      level: 5,
      points: 150000,
      rewardLabel: 'GRAVITY WELL!',
    });
    expect(physics.getSnapshot().hyperspaceLevel).toBe(0);
    expect(physics.getSnapshot().gravityWellActive).toBe(true);

    // Test Center Gravity Well full-field radial pull -> capture (50,000) -> deactivates -> ejects!
    const gw = TABLE.kickouts.gravityWell;
    physics.debugPlaceBall(gw.x + 0.16, gw.y + 0.08, 0, 0, 'playfield');
    const gwEvts = stepSec(physics, gw.holdSec + 1.4);
    expect(
      gwEvts.some((e) => e.type === 'gravity_well_captured' && e.points === 50000),
    ).toBe(true);
    expect(gwEvts.some((e) => e.type === 'kickout_ejected' && e.id === gw.id)).toBe(true);
    expect(physics.getSnapshot().gravityWellActive).toBe(false);

    // Verify Center Drain Post also auto-lowers after its 12s timer without hits
    for (let i = 0; i < 3; i++) triggerHyperspace();
    expect(physics.getSnapshot().centerPostUp).toBe(true);
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    const lowerEvts = stepSec(physics, 13.0, 0.05);
    expect(lowerEvts.some((e) => e.type === 'center_post_changed' && e.up === false)).toBe(true);
    expect(physics.getSnapshot().centerPostUp).toBe(false);
  });

  it('4. Black Hole Kickout captures, awards 20,000, and ejects up-right', () => {
    const physics = new PinballPhysics(104);
    const bh = TABLE.kickouts.blackHole;
    physics.debugPlaceBall(bh.x, bh.y, 0, 0, 'playfield');

    const holdEvts = stepSec(physics, 0.3);
    expect(holdEvts.some((e) => e.type === 'black_hole_captured' && e.points === 20000)).toBe(
      true,
    );
    expect(physics.getSnapshot().ballCaptured).toBe(true);

    let ejected = false;
    let ejectVx = 0;
    let ejectVy = 0;
    for (let f = 0; f < 120; f++) {
      const evts = physics.step(1 / 60);
      if (evts.some((e) => e.type === 'kickout_ejected' && e.id === bh.id)) {
        const snap = physics.getSnapshot();
        ejected = true;
        ejectVx = snap.ballVx;
        ejectVy = snap.ballVy;
        break;
      }
    }
    expect(ejected).toBe(true);
    expect(physics.getSnapshot().ballCaptured).toBe(false);
    expect(ejectVx).toBeGreaterThan(0.5);
    expect(ejectVy).toBeLessThan(-0.5);
  });

  it('5. 3 Teleporting Wormholes: closed (2.5k), open cycling (standup + spinner), teleport (7.5k), and Replay match (5k + ball saver)', () => {
    const physics = new PinballPhysics(105);
    const [wh1, wh2, wh3] = TABLE.wormholes;

    // A. Closed wormhole -> 2,500 pts & ejects from same hole after 2.0s holdSec
    physics.debugPlaceBall(wh1.x, wh1.y, 0, 0, 'playfield');
    const closedEvts = stepSec(physics, 2.15);
    expect(
      closedEvts.some(
        (e) =>
          e.type === 'wormhole_entered' &&
          e.fromId === wh1.id &&
          e.toId === wh1.id &&
          !e.teleported &&
          !e.replayAwarded &&
          e.points === 2500,
      ),
    ).toBe(true);
    expect(closedEvts.some((e) => e.type === 'wormhole_ejected' && e.id === wh1.id)).toBe(true);

    // B. Hit standup_wormhole -> opens wormholes & cycles destIndex 0 -> 1
    const whTarget = TABLE.standupTargets.find((t) => t.id === 'standup_wormhole')!;
    physics.debugPlaceBall(whTarget.x - 0.032, whTarget.y + 0.028, 1.0, -0.9, 'playfield');
    const openEvts = stepSec(physics, 0.14);
    expect(openEvts.some((e) => e.type === 'wormhole_cycled' && e.destIndex === 1)).toBe(true);
    expect(physics.getSnapshot().wormholeOpen).toBe(true);
    expect(physics.getSnapshot().wormholeDestIndex).toBe(1);

    // C. Full revolution of spinner (8 steps of π/4) while open also cycles wormholeDestIndex!
    const sp = TABLE.spinners[0];
    physics.debugPlaceBall(sp.x, sp.y + 0.035, 0, -1.8, 'playfield');
    const spinEvts = stepSec(physics, 0.6);
    expect(spinEvts.some((e) => e.type === 'wormhole_cycled')).toBe(true);

    // Park safely in shooter lane so spinner coasts to rest & cooldowns clear before reading wormholeDestIndex
    physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
    stepSec(physics, 1.2);

    // D. Enter a DIFFERENT wormhole -> TELEPORTS to current wormholeDestIndex (7,500 pts)!
    const destIdx = physics.getSnapshot().wormholeDestIndex;
    const destWh = TABLE.wormholes[destIdx];
    const fromWh = TABLE.wormholes[(destIdx + 1) % 3];
    physics.debugPlaceBall(fromWh.x, fromWh.y, 0, 0, 'playfield');
    const tpEvts = stepSec(physics, 2.15);
    expect(
      tpEvts.some(
        (e) =>
          e.type === 'wormhole_entered' &&
          e.fromId === fromWh.id &&
          e.toId === destWh.id &&
          e.teleported === true &&
          e.points === 7500,
      ),
    ).toBe(true);
    expect(tpEvts.some((e) => e.type === 'wormhole_ejected' && e.id === destWh.id)).toBe(true);
    // Authentic Windows rule: teleporting closes wormholes until re-opened via Space Warp target!
    expect(physics.getSnapshot().wormholeOpen).toBe(false);

    // E. Re-open wormholes via Space Warp target, then enter MATCHING wormhole -> 5,000 pts + Left Replay Ball!
    physics.debugPlaceBall(whTarget.x - 0.032, whTarget.y + 0.028, 1.0, -0.9, 'playfield');
    stepSec(physics, 0.14);
    expect(physics.getSnapshot().wormholeOpen).toBe(true);
    physics.debugPlaceBall(-0.025, 0.05, 0, 0, 'playfield');
    stepSec(physics, 0.75);
    const matchWh = TABLE.wormholes[physics.getSnapshot().wormholeDestIndex];
    physics.debugPlaceBall(matchWh.x, matchWh.y, 0, 0, 'playfield');
    const matchEvts = stepSec(physics, 2.15);
    expect(
      matchEvts.some(
        (e) =>
          e.type === 'wormhole_entered' &&
          e.fromId === matchWh.id &&
          e.toId === matchWh.id &&
          e.teleported === false &&
          e.replayAwarded === true &&
          e.points === 5000,
      ),
    ).toBe(true);
    expect(physics.getSnapshot().replayLit).toBe(true);

    // Draining with replayLit === true emits ball_redeployed (NOT ball_drained) & respawns in shooter lane!
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    const saveEvts = stepSec(physics, 0.15);
    expect(saveEvts.some((e) => e.type === 'ball_redeployed')).toBe(true);
    expect(saveEvts.some((e) => e.type === 'ball_drained')).toBe(false);
    expect(physics.getSnapshot().replayLit).toBe(false);
    expect(physics.getSnapshot().inShooterLane).toBe(true);
    expect(wh2.id).toBe('wormhole_2');
    expect(wh3.id).toBe('wormhole_3');
  });

  it('6. Outlane Kickbacks: BOTH Left & Right start disarmed on each ball, arm via Hazard banks, and fire cleanly', () => {
    const physics = new PinballPhysics(106);
    physics.spawnBallInShooterLane();
    expect(physics.getSnapshot().kickbackLeftArmed).toBe(false);
    expect(physics.getSnapshot().kickbackRightArmed).toBe(false);

    // Clear 3 Left Hazard standup targets -> arms Left Kickback!
    const leftHazards = TABLE.standupTargets.filter((t) => t.bank === 'hazard_left');
    const armLeftEvts: PhysicsEvent[] = [];
    for (const t of leftHazards) {
      physics.debugPlaceBall(t.x + 0.035, t.y, -1.2, 0, 'playfield');
      armLeftEvts.push(...stepSec(physics, 0.12));
    }
    expect(armLeftEvts.some((e) => e.type === 'kickback_armed' && e.side === 'left')).toBe(true);
    expect(physics.getSnapshot().kickbackLeftArmed).toBe(true);

    // Trigger Left Kickback and verify immediate upward kick velocity + disarm
    const kbL = TABLE.kickbacks.find((k) => k.side === 'left')!;
    physics.debugPlaceBall(kbL.x, kbL.y - 0.01, 0, 0.5, 'playfield');
    let leftFired = false;
    let leftKickVy = 0;
    for (let f = 0; f < 90; f++) {
      const evts = physics.step(1 / 60);
      if (evts.some((e) => e.type === 'kickback_fired' && e.side === 'left' && e.id === kbL.id)) {
        leftFired = true;
        leftKickVy = physics.getSnapshot().ballVy;
        break;
      }
    }
    expect(leftFired).toBe(true);
    expect(physics.getSnapshot().kickbackLeftArmed).toBe(false);
    expect(leftKickVy).toBeLessThan(-1.8);

    // Clear 3 Right Hazard standup targets -> arms Right Kickback!
    const rightHazards = TABLE.standupTargets.filter((t) => t.bank === 'hazard_right');
    const armRightEvts: PhysicsEvent[] = [];
    for (const t of rightHazards) {
      physics.debugPlaceBall(t.x - 0.035, t.y, 1.2, 0, 'playfield');
      armRightEvts.push(...stepSec(physics, 0.12));
    }
    expect(armRightEvts.some((e) => e.type === 'kickback_armed' && e.side === 'right')).toBe(true);
    expect(physics.getSnapshot().kickbackRightArmed).toBe(true);

    // Trigger Right Kickback and verify upward kick + disarm
    const kbR = TABLE.kickbacks.find((k) => k.side === 'right')!;
    physics.debugPlaceBall(kbR.x, kbR.y - 0.01, 0, 0.5, 'playfield');
    let rightFired = false;
    let rightKickVy = 0;
    for (let f = 0; f < 90; f++) {
      const evts = physics.step(1 / 60);
      if (
        evts.some((e) => e.type === 'kickback_fired' && e.side === 'right' && e.id === kbR.id)
      ) {
        rightFired = true;
        rightKickVy = physics.getSnapshot().ballVy;
        break;
      }
    }
    expect(rightFired).toBe(true);
    expect(physics.getSnapshot().kickbackRightArmed).toBe(false);
    expect(rightKickVy).toBeLessThan(-1.8);
  });

  it('7. All 3 Drop Target Banks: Booster progression, Medal Extra Ball, Multiplier 1x->2x->3x->5x->10x', () => {
    const physics = new PinballPhysics(107);
    physics.spawnBallInShooterLane();

    // A. Booster Bank sequential clears: flagsUpgraded -> jackpotActive -> bonusActive -> bonusHold
    clearDropBank(physics, 'bank_booster');
    expect(physics.getSnapshot().flagsUpgraded).toBe(true);

    // Upgraded 8-step spinners pay >= 625 per 45° step (>= 2,500 per half-rev across 4 steps)!
    const sp = TABLE.spinners[1];
    physics.debugPlaceBall(sp.x, sp.y + 0.04, 0, -1.5, 'playfield');
    const spEvts = stepSec(physics, 0.35);
    const spTicks = spEvts.filter((e) => e.type === 'spinner_tick' && e.id === sp.id);
    expect(spTicks.length).toBeGreaterThanOrEqual(4);
    if (spTicks[0]?.type === 'spinner_tick') {
      expect(spTicks[0].points).toBeGreaterThanOrEqual(625);
    }
    const upgradedBurstPts = spTicks.reduce(
      (sum, e) => sum + (e.type === 'spinner_tick' ? e.points : 0),
      0,
    );
    expect(upgradedBurstPts).toBeGreaterThanOrEqual(2500);

    const jpBefore = physics.getSnapshot().jackpotPool;
    clearDropBank(physics, 'bank_booster');
    expect(physics.getSnapshot().jackpotActive).toBe(true);

    clearDropBank(physics, 'bank_booster');
    expect(physics.getSnapshot().bonusActive).toBe(true);
    // JackpotPool grew while jackpotActive!
    expect(physics.getSnapshot().jackpotPool).toBeGreaterThan(jpBefore);

    const bonusBefore = physics.getSnapshot().bonusPool;
    clearDropBank(physics, 'bank_booster');
    expect(physics.getSnapshot().bonusHold).toBe(true);
    expect(physics.getSnapshot().bonusPool).toBeGreaterThan(bonusBefore);

    // Collect Bonus Pool in left_bonus_lane while bonusActive === true!
    const poolToCollect = physics.getSnapshot().bonusPool;
    const bonusLane = TABLE.rolloverLanes.find((l) => l.id === 'left_bonus_lane')!;
    physics.debugPlaceBall(bonusLane.x, bonusLane.y, 0, 0.1, 'playfield');
    const collectEvts = stepSec(physics, 0.04);
    expect(
      collectEvts.some((e) => e.type === 'bonus_collected' && e.bonus === poolToCollect),
    ).toBe(true);

    // B. Medal Bank: 1st = 10,000, 2nd = 50,000, 3rd = extra_ball_awarded
    const m1 = clearDropBank(physics, 'bank_medal');
    expect(m1.some((e) => e.type === 'drop_bank_cleared' && e.bonus === 10000)).toBe(true);
    const m2 = clearDropBank(physics, 'bank_medal');
    expect(m2.some((e) => e.type === 'drop_bank_cleared' && e.bonus === 50000)).toBe(true);
    const m3 = clearDropBank(physics, 'bank_medal');
    expect(m3.some((e) => e.type === 'extra_ball_awarded')).toBe(true);

    // C. Multiplier Bank: 1 -> 2 -> 3 -> 5 -> 10
    const expectedMults = [2, 3, 5, 10];
    for (const expected of expectedMults) {
      const evts = clearDropBank(physics, 'bank_multiplier');
      expect(evts.some((e) => e.type === 'multiplier_changed' && e.multiplier === expected)).toBe(
        true,
      );
      expect(physics.getSnapshot().scoreMultiplier).toBe(expected);
    }
  });

  it('8. Fuel Rollovers, Fuel Spot Targets, Space Warp 25k Inlanes, and Upper Rebounders', () => {
    const physics = new PinballPhysics(108);
    physics.spawnBallInShooterLane();

    // Cradle ball on held left flipper for 14s so fuel decays 1 bar (12s/bar) without draining, then refill via fuel_lane_6
    physics.setLeftFlipper(true);
    stepSec(physics, 0.12);
    physics.debugPlaceBall(-0.166, 0.295, 0, 0.25, 'playfield');
    stepSec(physics, 14.0, 1 / 60);
    physics.setLeftFlipper(false);
    expect(physics.getSnapshot().ballActive).toBe(true);
    expect(physics.getSnapshot().fuelLevel).toBe(5);

    const f6 = TABLE.rolloverLanes.find((l) => l.id === 'fuel_lane_6')!;
    physics.debugPlaceBall(f6.x, f6.y, 0, 0.05, 'playfield');
    const fuelEvts = stepSec(physics, 0.04);
    expect(fuelEvts.some((e) => e.type === 'fuel_refilled')).toBe(true);
    expect(physics.getSnapshot().fuelLevel).toBe(6);

    // Also test clearing the 3 fuel_spot standup targets refills fuel & awards standup set clear
    const fuelSpots = TABLE.standupTargets.filter((t) => t.bank === 'fuel_spot');
    const spotEvts: PhysicsEvent[] = [];
    for (const t of fuelSpots) {
      physics.debugPlaceBall(t.x + 0.025, t.y + 0.025, -1.0, -1.0, 'playfield');
      spotEvts.push(...stepSec(physics, 0.14));
    }
    expect(
      spotEvts.some((e) => e.type === 'standup_set_cleared' && e.bank === 'fuel_spot'),
    ).toBe(true);
    expect(spotEvts.some((e) => e.type === 'fuel_refilled')).toBe(true);

    // Space Warp lights inlanes to pay 25,000 instead of 5,000!
    const leftIn = TABLE.rolloverLanes.find((l) => l.id === 'left_inlane')!;
    physics.debugPlaceBall(leftIn.x, leftIn.y, 0, 0.05, 'playfield');
    const normalInEvts = stepSec(physics, 0.04);
    expect(
      normalInEvts.some(
        (e) => e.type === 'rollover_hit' && e.id === 'left_inlane' && e.points === 5000,
      ),
    ).toBe(true);

    const warp = TABLE.rolloverLanes.find((l) => l.id === 'space_warp')!;
    physics.debugPlaceBall(warp.x, warp.y, 0, 0.05, 'playfield');
    const warpEvts = stepSec(physics, 0.04);
    expect(warpEvts.some((e) => e.type === 'space_warp_lit' && e.points === 10000)).toBe(true);
    expect(physics.getSnapshot().spaceWarpLit).toBe(true);

    const rightIn = TABLE.rolloverLanes.find((l) => l.id === 'right_inlane')!;
    physics.debugPlaceBall(rightIn.x, rightIn.y, 0, 0.05, 'playfield');
    const warpInEvts = stepSec(physics, 0.04);
    expect(
      warpInEvts.some(
        (e) =>
          e.type === 'rollover_hit' &&
          e.id === 'right_inlane' &&
          e.points === TABLE.scoring.spaceWarpInlanePoints,
      ),
    ).toBe(true);

    // Upper-right rebounder actively kicks DOWN-LEFT along its true kickNormal (-0.86, +0.51)
    const ur = TABLE.slingshots.find((s) => s.id === 'rebounder_upper_right')!;
    const midX = (ur.vertices[0].x + ur.vertices[2].x) * 0.5;
    const midY = (ur.vertices[0].y + ur.vertices[2].y) * 0.5;
    physics.debugPlaceBall(
      midX + ur.kickNormal.x * 0.032,
      midY + ur.kickNormal.y * 0.032,
      -ur.kickNormal.x * 0.85,
      -ur.kickNormal.y * 0.85,
      'playfield',
    );
    const urEvts = stepSec(physics, 0.16);
    expect(urEvts.some((e) => e.type === 'slingshot_hit' && e.id === ur.id)).toBe(true);
    expect(physics.getSnapshot().ballVx).toBeLessThan(-0.4);
    expect(physics.getSnapshot().ballVy).toBeGreaterThan(0.2);
  });

  it('9. Sub-Light-1 plunge settles back on plunger; soft plunge past Light 1 triggers Hidden Skill Shot Return Path; full pull clears arch + 15s Plunger Ball Save', () => {
    const physics = new PinballPhysics(109);
    physics.spawnBallInShooterLane();
    expect(physics.getSnapshot().plungerSettled).toBe(true);

    // A. Very weak pull (does NOT reach Light 1) rolls back, bounces off plunger & settles!
    physics.setPlungerPull(0.08);
    physics.setPlungerPull(null);

    let rolledDown = false;
    for (let f = 0; f < 180; f++) {
      physics.step(1 / 60);
      const snap = physics.getSnapshot();
      expect(snap.inShooterLane).toBe(true);
      expect(snap.ballCaptured).toBe(false);
      if (snap.ballVy > 0.08) rolledDown = true;
    }
    expect(rolledDown).toBe(true);
    expect(physics.getSnapshot().plungerSettled).toBe(true);
    expect(physics.getSnapshot().skillShotTier).toBe(0);
    expect(physics.getSnapshot().redeployTimerSec).toBe(0);

    // B. Soft plunge past Light 1 without clearing arch -> enters Hidden Skill Shot Return Path to left flipper!
    physics.setLeftFlipper(true);
    physics.setPlungerHeld(true);
    stepSec(physics, 0.3);
    physics.setPlungerHeld(false);
    const softEvts = stepSec(physics, 2.7);
    physics.setLeftFlipper(false);
    expect(softEvts.some((e) => e.type === 'skill_shot_gate')).toBe(true);
    expect(softEvts.some((e) => e.type === 'skill_shot_awarded')).toBe(true);
    expect(physics.getSnapshot().inShooterLane).toBe(false);
    expect(physics.getSnapshot().ballCaptured).toBe(false);

    // C. Fresh ball + full power pull -> clears top arch with ZERO free Plunger Ball Save!
    physics.spawnBallInShooterLane(false);
    physics.setPlungerHeld(true);
    stepSec(physics, 0.9);
    physics.setPlungerHeld(false);
    stepSec(physics, 1.85);
    expect(physics.getSnapshot().inShooterLane).toBe(false);
    expect(physics.getSnapshot().redeployTimerSec).toBe(0);

    // Draining immediately after launch emits normal ball_drained (NOT ball_redeployed) with crashBonus!
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    const drainEvts = stepSec(physics, 0.15);
    expect(drainEvts.some((e) => e.type === 'ball_redeployed')).toBe(false);
    const drained = drainEvts.find((e) => e.type === 'ball_drained');
    expect(drained).toBeDefined();
    if (drained?.type === 'ball_drained') {
      expect(drained.crashBonus).toBeGreaterThanOrEqual(TABLE.scoring.initialBonusPool);
    }
  });

  it('10. SoundEngine: locks WAV playbackRate=1.0 strictly, matches PINBALL.DAT Black Hole / Wormhole / Kickout slots 1:1, and plays 24-voice Spinner Flutter', async () => {
    const played: Array<{ wav: string; playbackRate: number; volume: number }> = [];
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    let fakeNowMs = 1000;
    const perfSpy = performance.now;
    performance.now = () => fakeNowMs;

    try {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        const wavName = url.split('/').pop() ?? '';
        const bytes = new TextEncoder().encode(`RIFF____WAVEfmt ________________________${wavName}`);
        return {
          ok: true,
          arrayBuffer: async () => bytes.buffer.slice(0),
        } as Response;
      }) as typeof fetch;

      class MockAudioContext {
        public state: AudioContextState = 'running';
        public currentTime = 0;
        public sampleRate = 11025;
        public destination = {};
        public createBuffer(_ch: number, len: number, sr: number) {
          return { length: len, sampleRate: sr, getChannelData: () => new Float32Array(len) };
        }
        public createGain() {
          const node = { gain: { value: 1 }, connect: () => node };
          return node;
        }
        public createDynamicsCompressor() {
          return {
            threshold: { value: 0 },
            knee: { value: 0 },
            ratio: { value: 0 },
            attack: { value: 0 },
            release: { value: 0 },
            connect: () => ({}),
          };
        }
        public createStereoPanner() {
          const node = { pan: { value: 0 }, connect: () => node };
          return node;
        }
        public async decodeAudioData(raw: ArrayBuffer) {
          const txt = new TextDecoder().decode(raw);
          const wav = txt.slice(40);
          return { wav } as unknown as AudioBuffer;
        }
        public createBufferSource() {
          let connectedGain = 1;
          const src = {
            buffer: null as unknown as { wav: string },
            playbackRate: { value: 1 },
            onended: null as (() => void) | null,
            connect: (target: { gain?: { value: number } }) => {
              if (target?.gain) connectedGain = target.gain.value;
              return target;
            },
            start: () => {
              played.push({
                wav: src.buffer?.wav ?? '',
                playbackRate: src.playbackRate.value,
                volume: connectedGain,
              });
              activeSources.push({ endMs: fakeNowMs + 120, src });
            },
            stop: () => {
              src.onended?.();
            },
          };
          return src;
        }
        public async resume() {}
      }

      const activeSources: Array<{ endMs: number; src: { onended: (() => void) | null } }> = [];
      const advanceMs = (ms: number) => {
        fakeNowMs += ms;
        for (let i = activeSources.length - 1; i >= 0; i--) {
          if (activeSources[i].endMs <= fakeNowMs) {
            const [done] = activeSources.splice(i, 1);
            done.src.onended?.();
          }
        }
      };

      (globalThis as unknown as { window: unknown }).window = { AudioContext: MockAudioContext };

      const engine = new SoundEngine();
      engine.unlock();
      // Let async WAV preloads & decodes resolve
      await new Promise((r) => setTimeout(r, 30));

      // 1. Wormhole enter & eject -> SOUND43.WAV at exact playbackRate = 1.0
      engine.handlePhysicsEvent({
        type: 'wormhole_entered',
        fromId: 'wormhole_1',
        toId: 'wormhole_2',
        teleported: true,
        replayAwarded: false,
        points: 7500,
      });
      advanceMs(2000);
      engine.handlePhysicsEvent({
        type: 'wormhole_ejected',
        id: 'wormhole_2',
        x: -0.15,
        y: -0.39,
      });
      expect(played.slice(-2)).toEqual([
        { wav: 'SOUND43.WAV', playbackRate: 1.0, volume: 0.88 },
        { wav: 'SOUND43.WAV', playbackRate: 1.0, volume: 0.88 },
      ]);

      // 2. Black Hole (a_kout3): capture plays SOUND57.WAV; eject plays NOTHING!
      advanceMs(500);
      played.length = 0;
      engine.handlePhysicsEvent({ type: 'black_hole_captured', points: 20000 });
      expect(played).toEqual([{ wav: 'SOUND57.WAV', playbackRate: 1.0, volume: 0.92 }]);

      played.length = 0;
      advanceMs(1100);
      engine.handlePhysicsEvent({
        type: 'kickout_ejected',
        id: 'black_hole_kickout',
        x: -0.148,
        y: -0.024,
      });
      expect(played).toEqual([]);

      // 3. Gravity Well (a_kout1) & Hyperspace (a_kout2) ejects DO play SOUND57.WAV at 1.0x!
      advanceMs(500);
      engine.handlePhysicsEvent({ type: 'kickout_ejected', id: 'gravity_well', x: -0.025, y: 0.165 });
      advanceMs(500);
      engine.handlePhysicsEvent({ type: 'kickout_ejected', id: 'hyperspace_kickout', x: 0.16, y: -0.34 });
      expect(played).toEqual([
        { wav: 'SOUND57.WAV', playbackRate: 1.0, volume: 0.92 },
        { wav: 'SOUND57.WAV', playbackRate: 1.0, volume: 0.92 },
      ]);

      // 4. Bumper tiers, center post, skill shot gate, plunger ratchet & spinner flutter all strictly playbackRate = 1.0!
      advanceMs(500);
      played.length = 0;
      engine.handlePhysicsEvent({
        type: 'bumper_hit',
        id: 'bumper_attack_1',
        group: 'attack',
        tier: 3,
        points: 2000,
        x: -0.024,
        y: -0.15,
        speed: 1.9,
      });
      engine.handlePhysicsEvent({ type: 'center_post_changed', up: true });
      engine.handlePhysicsEvent({ type: 'skill_shot_gate', tier: 4 });
      engine.updatePlungerPull(0.8);

      // Rapid 20ms spinner burst (18 overlapping clicks without starving other table sounds)
      for (let i = 0; i < 18; i++) {
        advanceMs(20);
        engine.handlePhysicsEvent({
          type: 'spinner_tick',
          id: 'spinner_hyperspace',
          points: 135,
          angularVelocity: 90 - i * 4,
          x: 0.168,
          y: -0.098,
        });
      }

      const spinnerPlays = played.filter((p) => p.wav === 'SOUND131.WAV');
      expect(spinnerPlays.length).toBe(18);
      expect(spinnerPlays[0].volume).toBeCloseTo(0.84, 5);
      expect(played.every((p) => p.playbackRate === 1.0)).toBe(true);
    } finally {
      performance.now = perfSpy;
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) {
        delete (globalThis as unknown as { window?: unknown }).window;
      } else {
        (globalThis as unknown as { window: unknown }).window = prevWindow;
      }
    }
  });
});
