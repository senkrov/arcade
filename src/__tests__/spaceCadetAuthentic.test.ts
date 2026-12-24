import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { GameStateMachine } from '../game/GameStateMachine';
import { HighScoreStore } from '../game/HighScoreStore';
import {
  SPACE_CADET_MISSIONS,
  SPACE_CADET_RANKS,
  SpaceCadetMissionController,
  getMissionForRankAndSlot,
} from '../game/SpaceCadetMissions';
import { MACHINE_REGISTRY } from '../machines/registry';
import {
  SPACE_CADET_LAMP_SCHEMA,
  SpaceCadetMachineAdapter,
} from '../machines/spaceCadetAdapter';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import type { PhysicsEvent } from '../physics/types';
import {
  PINBALL_PLAY_BOUNDS_CORNERS,
  solvePlayfieldSafeCameraFraming,
  type PlayfieldSafeRect,
} from '../scene/ArcadeScene';
import { HolographicHud } from '../ui/HolographicHud';

function stepSec(physics: PinballPhysics, seconds: number, dt = 1 / 60): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const steps = Math.ceil(seconds / dt);
  for (let i = 0; i < steps; i++) {
    events.push(...physics.step(dt));
  }
  return events;
}

function advanceGame(game: GameStateMachine, seconds: number, dt = 1 / 60): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const steps = Math.ceil(seconds / dt);
  for (let i = 0; i < steps; i++) {
    events.push(...game.update(dt));
  }
  return events;
}

function advanceAdapter(
  adapter: SpaceCadetMachineAdapter,
  seconds: number,
  dt = 1 / 60,
): PhysicsEvent[] {
  const events: PhysicsEvent[] = [];
  const steps = Math.ceil(seconds / dt);
  for (let i = 0; i < steps; i++) {
    events.push(...adapter.step(dt));
  }
  return events;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function parseGlbNodeNames(glbPath: string): Set<string> {
  const buf = readFileSync(glbPath);
  const jsonLen = buf.readUInt32LE(12);
  const jsonText = buf.subarray(20, 20 + jsonLen).toString('utf8');
  const gltf = JSON.parse(jsonText) as { nodes?: Array<{ name?: string }> };
  const names = new Set<string>();
  for (const node of gltf.nodes ?? []) {
    if (node.name) names.add(node.name);
  }
  return names;
}

const SC_MANIFEST = MACHINE_REGISTRY.find((m) => m.id === 'space_cadet')!;

describe('Authentic Windows 3D Pinball: Space Cadet (PINBALL.EXE) Upgrade Suite', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('1. Part 1 Playfield Actuators: 6 Deployment Lights, ZERO Free Plunger Save, Hidden Skill Shot bell-curve, and Bonus Lane non-resetting payout + full refuel', () => {
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 1101,
    });
    const { physics, game } = adapter;
    adapter.selectMachine();

    // Bell-curve table spec check
    expect(TABLE.skillShot.gateYs.length).toBe(6);
    expect(TABLE.skillShot.pointsByTier).toEqual([15000, 30000, 75000, 30000, 15000, 7500]);

    // Soft plunge passing Light 1..N without clearing top arch routes to left flipper & awards bell-curve Skill Shot
    physics.setLeftFlipper(true);
    physics.setPlungerHeld(true);
    advanceGame(game, 0.3);
    physics.setPlungerHeld(false);
    const evts = advanceGame(game, 2.7);
    physics.setLeftFlipper(false);
    const ssEvt = evts.find((e) => e.type === 'skill_shot_awarded');
    expect(ssEvt).toBeDefined();
    if (ssEvt?.type === 'skill_shot_awarded') {
      expect(TABLE.skillShot.pointsByTier).toContain(ssEvt.points);
    }
    // Zero free grace-period ball save on launch!
    expect(physics.getSnapshot().redeployTimerSec).toBe(0);
    expect(physics.getSnapshot().inShooterLane).toBe(false);
    expect(physics.getSnapshot().ballCaptured).toBe(false);

    // Right Replay Lamp stays dark (no free plunger save)
    const idxRightReplay = SPACE_CADET_LAMP_SCHEMA.indices['replay_right'];
    const bufNoSave = adapter.updateLamps(0.0);
    expect(bufNoSave[idxRightReplay * 4 + 3]).toBeLessThan(0.2);

    // Bonus Lane pays current Bonus pool WITHOUT resetting bonusPool AND fully refuels all 6 Fuel lamps + arms Launch Reflex!
    const bonusBefore = physics.getSnapshot().bonusPool;
    const scoreBefore = game.getSnapshot().score;
    const bonusLane = TABLE.rolloverLanes.find((l) => l.id === 'left_bonus_lane')!;
    physics.debugPlaceBall(bonusLane.x, bonusLane.y, 0, 0.1, 'playfield');
    const bonusEvts = advanceGame(game, 0.06);
    expect(bonusEvts.some((e) => e.type === 'bonus_collected' && e.bonus === bonusBefore)).toBe(
      true,
    );
    expect(game.getSnapshot().score - scoreBefore).toBe(bonusBefore); // flat 1x payout!
    expect(physics.getSnapshot().bonusPool).toBe(bonusBefore); // NOT reset!
    expect(physics.getSnapshot().fuelLevel).toBe(6);
    expect(physics.getSnapshot().reflexTimerSec).toBeGreaterThan(4.0);

    // Queue & start a mission, then immediately drain -> NO free ball save: ball drains to Ball 2 & mission aborts!
    const missionTargets = TABLE.standupTargets.filter((t) => t.bank === 'mission_spot');
    const mTop = missionTargets[0];
    physics.debugPlaceBall(mTop.x + 0.036, mTop.y, -1.2, 0, 'playfield');
    advanceGame(game, 0.14);
    physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceGame(game, 0.8);
    expect(physics.getSnapshot().mission.activeMissionId).toBe('launch_training');

    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    const drainEvts = advanceGame(game, 1.0);
    expect(drainEvts.some((e) => e.type === 'ball_redeployed')).toBe(false);
    expect(drainEvts.some((e) => e.type === 'ball_drained')).toBe(true);
    expect(physics.getSnapshot().mission.activeMissionId).toBeNull();
    expect(game.getSnapshot().currentBallNumber).toBe(2);

    adapter.dispose();
  });

  it('2. Part 1 Actuators: 60s Green Center Post + 10s blink, 4-Tier Blue->Green->Yellow->Red Bumpers, Satellite 1.5k..4.5k, 90s Fuel Decay -> Mission Abort, Full-Field Gravity Well, Right Secondary Out Kicker', () => {
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 1102,
    });
    const { physics, game } = adapter;
    adapter.selectMachine();

    // Verify 4-tier Bumper RGB shifts Blue -> Green -> Yellow -> Red across tiers 0..3
    const b1Idx = SPACE_CADET_LAMP_SCHEMA.indices['bumper_attack_1'];
    const satDef = TABLE.bumpers.find((b) => b.id === 'bumper_attack_4')!;
    const checkBumperColorAtTier = () => {
      const buf = adapter.updateLamps(0);
      return [buf[b1Idx * 4], buf[b1Idx * 4 + 1], buf[b1Idx * 4 + 2]];
    };

    // Tier 0: Blue (B dominates R and G)
    const c0 = checkBumperColorAtTier();
    expect(c0[2]).toBeGreaterThan(c0[0]);
    expect(c0[2]).toBeGreaterThan(c0[1]);

    // Satellite Bumper scores 1500 at Tier 0
    physics.debugPlaceBall(satDef.x, satDef.y + satDef.radius + 0.025, 0, -0.9, 'playfield');
    let satEvts = stepSec(physics, 0.15);
    expect(
      satEvts.some((e) => e.type === 'bumper_hit' && e.id === 'bumper_attack_4' && e.points === 1500),
    ).toBe(true);

    // Upgrade Attack+Satellite bumpers via 3 Re-Entry lanes -> Tier 1 (Green, Satellite = 2500)
    const topLanes = TABLE.rolloverLanes.filter((l) => l.group === 'top');
    const clearTopLanes = () => {
      for (const l of topLanes) {
        physics.debugPlaceBall(l.x, l.y, 0, 0.05, 'playfield');
        stepSec(physics, 0.04);
      }
      physics.debugPlaceBall(-0.025, 0.05, 0, 0, 'playfield');
      stepSec(physics, 0.72);
    };
    clearTopLanes();
    expect(physics.getSnapshot().attackBumperTier).toBe(1);
    const c1 = checkBumperColorAtTier();
    expect(c1[1]).toBeGreaterThan(c1[0]); // Green dominates Red
    expect(c1[1]).toBeGreaterThan(c1[2]); // Green dominates Blue

    physics.debugPlaceBall(satDef.x, satDef.y + satDef.radius + 0.025, 0, -0.9, 'playfield');
    satEvts = stepSec(physics, 0.15);
    expect(
      satEvts.some((e) => e.type === 'bumper_hit' && e.id === 'bumper_attack_4' && e.points === 2500),
    ).toBe(true);

    // Tier 2 (Yellow: R & G high, B low)
    clearTopLanes();
    const c2 = checkBumperColorAtTier();
    expect(c2[0]).toBeGreaterThan(0.5);
    expect(c2[1]).toBeGreaterThan(0.5);
    expect(c2[2]).toBeLessThan(0.1);

    // Tier 3 (Red: R dominates G and B)
    clearTopLanes();
    const c3 = checkBumperColorAtTier();
    expect(c3[0]).toBeGreaterThan(c3[1] * 3);
    expect(c3[0]).toBeGreaterThan(c3[2] * 3);

    // 90-second Fuel Decay (15s per lamp) aborts an active mission when reaching 0 fuel!
    const missionTargets = TABLE.standupTargets.filter((t) => t.bank === 'mission_spot');
    const mMid = missionTargets[1];
    physics.debugPlaceBall(mMid.x + 0.036, mMid.y, -1.2, 0, 'playfield');
    advanceGame(game, 0.14);
    physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceGame(game, 0.8);
    expect(physics.getSnapshot().mission.activeMissionId).toBe('reentry_training');

    // Mission Active red lamp is solid lit while mission running
    const missionActiveIdx = SPACE_CADET_LAMP_SCHEMA.indices['mission_active'];
    expect(adapter.updateLamps(0)[missionActiveIdx * 4 + 3]).toBeGreaterThan(0.95);

    // Hold ball on left flipper while waiting 91 seconds for all 6 fuel segments (6 * 15s = 90s) to decay
    physics.setLeftFlipper(true);
    advanceGame(game, 0.1);
    physics.debugPlaceBall(-0.166, 0.295, 0, 0.2, 'playfield');
    const decayEvts = advanceGame(game, 92.0, 1 / 60);
    physics.setLeftFlipper(false);
    expect(physics.getSnapshot().fuelLevel).toBe(0);
    expect(
      decayEvts.some((e) => e.type === 'mission_aborted' && e.reason === 'out_of_fuel'),
    ).toBe(true);
    expect(physics.getSnapshot().mission.activeMissionId).toBeNull();
    // Red Mission Active lamp extinguished!
    expect(adapter.updateLamps(0)[missionActiveIdx * 4 + 3]).toBeLessThan(0.15);

    // Right Out-Lane Kicker starts disarmed; once earned via Right Hazard bank, fires to Secondary Out Kicker -> Deployment Chute!
    physics.spawnBallInShooterLane(false);
    expect(physics.getSnapshot().kickbackRightArmed).toBe(false);
    const rightHazards = TABLE.standupTargets.filter((t) => t.bank === 'hazard_right');
    for (const t of rightHazards) {
      physics.debugPlaceBall(t.x - 0.035, t.y, 1.2, 0, 'playfield');
      stepSec(physics, 0.12);
    }
    expect(physics.getSnapshot().kickbackRightArmed).toBe(true);
    const kbR = TABLE.kickbacks.find((k) => k.side === 'right')!;
    physics.debugPlaceBall(kbR.x, kbR.y - 0.01, 0, 0.45, 'playfield');
    const rightSaveEvts = stepSec(physics, 1.0);
    expect(rightSaveEvts.some((e) => e.type === 'kickback_fired' && e.side === 'right')).toBe(true);
    expect(rightSaveEvts.some((e) => e.type === 'secondary_kickback_fired')).toBe(true);

    // Gravity Well exerts full-field radial pull (even from far lower playfield) toward center well!
    const hs = TABLE.kickouts.hyperspace;
    for (let level = 1; level <= 5; level++) {
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      stepSec(physics, 0.72);
    }
    expect(physics.getSnapshot().gravityWellActive).toBe(true);
    const gw = TABLE.kickouts.gravityWell;
    // Place ball ~30 cm below Gravity Well (well beyond old 0.21m radius!) -> gets pulled straight up into center well!
    physics.debugPlaceBall(gw.x, gw.y + 0.28, 0, 0, 'playfield');
    const gwEvts = stepSec(physics, 1.4);
    expect(gwEvts.some((e) => e.type === 'gravity_well_captured' && e.points === 50000)).toBe(true);
    expect(physics.getSnapshot().gravityWellActive).toBe(false);

    adapter.dispose();
  });

  it('3. Part 2 Authentic Ruleset: Verifies all 9 Ranks, 5 Rank Tiers, and all 17 Missions (including Secret Mission order, Cosmic Plague 75 half-spins, Time Warp +/-1 Rank, and Maelstrom 8 stages + 60s Center Post)', () => {
    expect(SPACE_CADET_RANKS).toEqual([
      'CADET',
      'ENSIGN',
      'LIEUTENANT',
      'CAPTAIN',
      'LT. COMMANDER',
      'COMMANDER',
      'COMMODORE',
      'ADMIRAL',
      'FLEET ADMIRAL',
    ]);
    expect(Object.keys(SPACE_CADET_MISSIONS).length).toBe(17);

    // Verify exact mission slot table across all 5 rank tiers
    expect(getMissionForRankAndSlot(1, 'top').id).toBe('launch_training');
    expect(getMissionForRankAndSlot(1, 'middle').id).toBe('reentry_training');
    expect(getMissionForRankAndSlot(1, 'bottom').id).toBe('target_practice');
    expect(getMissionForRankAndSlot(1, 'all').id).toBe('science_mission');

    expect(getMissionForRankAndSlot(2, 'top').id).toBe('bug_hunt');
    expect(getMissionForRankAndSlot(3, 'middle').id).toBe('rescue_mission');
    expect(getMissionForRankAndSlot(2, 'bottom').id).toBe('alien_menace');
    expect(getMissionForRankAndSlot(3, 'all').id).toBe('secret_mission');

    expect(getMissionForRankAndSlot(4, 'top').id).toBe('stray_comet');
    expect(getMissionForRankAndSlot(5, 'middle').id).toBe('space_radiation');
    expect(getMissionForRankAndSlot(4, 'bottom').id).toBe('black_hole_threat');
    expect(getMissionForRankAndSlot(5, 'all').id).toBe('cosmic_plague');

    expect(getMissionForRankAndSlot(6, 'top').id).toBe('satellite_retrieval');
    expect(getMissionForRankAndSlot(7, 'middle').id).toBe('recon_mission');
    expect(getMissionForRankAndSlot(6, 'bottom').id).toBe('doomsday_machine');
    expect(getMissionForRankAndSlot(7, 'all').id).toBe('time_warp');

    expect(getMissionForRankAndSlot(8, 'top').id).toBe('cosmic_plague');
    expect(getMissionForRankAndSlot(9, 'middle').id).toBe('secret_mission');
    expect(getMissionForRankAndSlot(8, 'bottom').id).toBe('time_warp');
    expect(getMissionForRankAndSlot(9, 'all').id).toBe('maelstrom');

    const ctrl = new SpaceCadetMissionController();

    // A. Secret Mission (Rank 2, All 3): Yellow (wormhole_3) -> Red (wormhole_1) -> Green (wormhole_2)
    ctrl.setRankForTest(2, 0);
    ctrl.onMissionTargetHit(0);
    ctrl.onMissionTargetHit(1);
    ctrl.onMissionTargetHit(2);
    expect(ctrl.getSnapshot().queuedMissionId).toBe('secret_mission');
    ctrl.tryStartQueuedMission(false);
    expect(ctrl.getSnapshot().activeMissionId).toBe('secret_mission');
    // Wrong order (Red first) must NOT advance step 1 (Yellow)
    ctrl.processEvent({
      type: 'wormhole_entered',
      fromId: 'wormhole_1',
      toId: 'wormhole_1',
      teleported: false,
      replayAwarded: false,
      points: 2500,
    });
    expect(ctrl.getSnapshot().stepIndex).toBe(0);
    // Exact Yellow -> Red -> Green completes Secret Mission (+1,500,000, +10 lights)
    ctrl.processEvent({
      type: 'wormhole_entered',
      fromId: 'wormhole_3',
      toId: 'wormhole_3',
      teleported: false,
      replayAwarded: false,
      points: 2500,
    });
    expect(ctrl.getSnapshot().stepIndex).toBe(1);
    ctrl.processEvent({
      type: 'wormhole_entered',
      fromId: 'wormhole_1',
      toId: 'wormhole_1',
      teleported: false,
      replayAwarded: false,
      points: 2500,
    });
    expect(ctrl.getSnapshot().stepIndex).toBe(2);
    const secDone = ctrl.processEvent({
      type: 'wormhole_entered',
      fromId: 'wormhole_2',
      toId: 'wormhole_2',
      teleported: false,
      replayAwarded: false,
      points: 2500,
    });
    expect(secDone.completed?.rewardPoints).toBe(1_500_000);
    expect(secDone.completed?.progressLightsAwarded).toBe(10);

    // B. Rescue Mission auto-skips Stage 1 if Flags are already upgraded!
    ctrl.onBallDrained();
    ctrl.setRankForTest(2, 0);
    ctrl.onMissionTargetHit(1);
    ctrl.tryStartQueuedMission(true); // flagsAlreadyUpgraded = true
    expect(ctrl.getSnapshot().activeMissionId).toBe('rescue_mission');
    expect(ctrl.getSnapshot().stepIndex).toBe(1); // Skipped directly to Stage 2: Hyperspace Kickout!

    // C. Cosmic Plague: 75 Flag half-spins -> Space Warp Rollover (+1,750,000, +11 lights)
    ctrl.onBallDrained();
    ctrl.setRankForTest(4, 0);
    ctrl.onMissionTargetHit(0);
    ctrl.onMissionTargetHit(1);
    ctrl.onMissionTargetHit(2);
    ctrl.tryStartQueuedMission(false);
    expect(ctrl.getSnapshot().activeMissionId).toBe('cosmic_plague');
    for (let i = 0; i < 75; i++) {
      ctrl.processEvent({
        type: 'spinner_tick',
        id: 'spinner_left_orbit',
        points: 125,
        angularVelocity: 30,
        isHalfRev: true,
        x: 0,
        y: 0,
      });
    }
    expect(ctrl.getSnapshot().stepIndex).toBe(1);
    const plagueDone = ctrl.processEvent({ type: 'space_warp_lit', points: 10000 });
    expect(plagueDone.completed?.rewardPoints).toBe(1_750_000);

    // D. Time Warp: 25 Slingshot/Rebound hits -> Launch Ramp (+1 Rank) OR Hyperspace (-1 Rank)
    ctrl.setRankForTest(6, 0); // Commander
    ctrl.onMissionTargetHit(0);
    ctrl.onMissionTargetHit(1);
    ctrl.onMissionTargetHit(2);
    ctrl.tryStartQueuedMission(false);
    for (let i = 0; i < 25; i++) {
      ctrl.processEvent({
        type: 'slingshot_hit',
        id: 'slingshot_left',
        points: 500,
        x: 0,
        y: 0,
      });
    }
    const twForward = ctrl.processEvent({
      type: 'ramp_completed',
      points: 5000,
      isReflexShot: false,
    });
    expect(twForward.completed?.rankChanged).toBe(1);
    expect(twForward.completed?.newRank).toBe(7); // Commodore

    // Backward Time Warp from Rank 9 (Fleet Admiral) -> demotes to Rank 8 (Admiral)
    ctrl.setRankForTest(9, 0);
    ctrl.onMissionTargetHit(2); // Bottom slot at Rank 8-9 is Time Warp!
    ctrl.tryStartQueuedMission(false);
    for (let i = 0; i < 25; i++) {
      ctrl.processEvent({
        type: 'slingshot_hit',
        id: 'slingshot_right',
        points: 500,
        x: 0,
        y: 0,
      });
    }
    const twBackward = ctrl.processEvent({
      type: 'hyperspace_hit',
      level: 4,
      points: 50000,
      isReflexShot: false,
      rewardLabel: 'EXTRA BALL LIT',
    });
    expect(twBackward.completed?.rankChanged).toBe(-1);
    expect(twBackward.completed?.newRank).toBe(8);

    // E. Maelstrom (Rank 9, All 3): 8-stage gauntlet -> 5,000,000 flat 1x + 18 progress lights + 60s Center Post!
    ctrl.setRankForTest(9, 0);
    ctrl.onMissionTargetHit(0);
    ctrl.onMissionTargetHit(1);
    ctrl.onMissionTargetHit(2);
    ctrl.tryStartQueuedMission(false);
    expect(ctrl.getSnapshot().activeMissionId).toBe('maelstrom');
    expect(ctrl.getSnapshot().stepCount).toBe(8);

    // 1. 3 Drop Targets
    for (let i = 0; i < 3; i++) {
      ctrl.processEvent({
        type: 'drop_target_hit',
        id: 'drop_medal_1',
        bankId: 'bank_medal',
        points: 500,
        x: 0,
        y: 0,
      });
    }
    // 2. 3 Spot Targets
    for (let i = 0; i < 3; i++) {
      ctrl.processEvent({
        type: 'standup_target_hit',
        id: 'standup_fuel_1',
        bank: 'fuel_spot',
        points: 750,
        x: 0,
        y: 0,
      });
    }
    // 3. 5 Any Lanes
    for (let i = 0; i < 5; i++) {
      ctrl.processEvent({
        type: 'rollover_hit',
        id: 'top_lane_1',
        group: 'top',
        points: 2000,
        isSkillShot: false,
        x: 0,
        y: 0,
      });
    }
    // 4. Fuel Chute
    ctrl.processEvent({
      type: 'rollover_hit',
      id: 'fuel_lane_1',
      group: 'fuel',
      points: 500,
      isSkillShot: false,
      x: 0,
      y: 0,
    });
    // 5. Launch Ramp
    ctrl.processEvent({ type: 'ramp_completed', points: 5000, isReflexShot: false });
    // 6. Spin either Flag
    ctrl.processEvent({
      type: 'spinner_tick',
      id: 'spinner_left_orbit',
      points: 125,
      angularVelocity: 30,
      isHalfRev: true,
      x: 0,
      y: 0,
    });
    // 7. Any Wormhole
    ctrl.processEvent({
      type: 'wormhole_entered',
      fromId: 'wormhole_1',
      toId: 'wormhole_1',
      teleported: false,
      replayAwarded: false,
      points: 2500,
    });
    // 8. Hyperspace Kickout -> MAELSTROM COMPLETE!
    const maelstromDone = ctrl.processEvent({
      type: 'hyperspace_hit',
      level: 1,
      points: 10000,
      isReflexShot: false,
      rewardLabel: 'HYPERSPACE L1',
    });
    expect(maelstromDone.completed?.rewardPoints).toBe(5_000_000);
    expect(maelstromDone.completed?.progressLightsAwarded).toBe(18);
    expect(maelstromDone.completed?.raisesCenterPost).toBe(true);

    // F. End-to-end physics check: Mission payout is flat 1x (never multiplied by 10x multiplier),
    // and normal ball drain preserves Rank & Progress Lights while aborting the active mission!
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 1103,
    });
    adapter.selectMachine();
    adapter.physics.setRankForTest(1, 14); // 14 progress lights -> +6 lights = 20 -> wraps to Rank 2 (ENSIGN) + 2 lights!

    // Advance multiplier to 2x first
    const multBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_multiplier')!;
    for (const target of multBank.targets) {
      adapter.physics.debugPlaceBall(target.x + 0.024, target.y + 0.036, -0.9, -1.3, 'playfield');
      advanceAdapter(adapter, 0.14);
    }
    expect(adapter.game.getSnapshot().scoreMultiplier).toBe(2);

    // Queue Target Practice (Bottom mission target -> 8 Attack Bumper hits -> 500,000 flat 1x + 6 progress lights)
    const missionTargets = TABLE.standupTargets.filter((t) => t.bank === 'mission_spot');
    const mBot = missionTargets[2];
    adapter.physics.debugPlaceBall(mBot.x + 0.036, mBot.y, -1.2, 0, 'playfield');
    advanceAdapter(adapter, 0.14);
    adapter.physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceAdapter(adapter, 0.8);
    expect(adapter.physics.getSnapshot().mission.activeMissionId).toBe('target_practice');

    // Hit Attack Bumper 8 times -> mission completes for exact 500,000 flat (NOT 1,000,000!) + Rank Up to ENSIGN!
    const b2 = TABLE.bumpers.find((b) => b.id === 'bumper_attack_2')!;
    let completedEvt: PhysicsEvent | undefined;
    let rankUpEvt: PhysicsEvent | undefined;
    let scoreBeforeCompletion = adapter.game.getSnapshot().score;
    for (let hit = 0; hit < 16 && !completedEvt; hit++) {
      scoreBeforeCompletion = adapter.game.getSnapshot().score;
      adapter.physics.debugPlaceBall(b2.x, b2.y + b2.radius + 0.032, 0, -0.95, 'playfield');
      const stepEvts = advanceAdapter(adapter, 0.22);
      completedEvt = stepEvts.find((e) => e.type === 'mission_completed');
      rankUpEvt = stepEvts.find((e) => e.type === 'rank_changed');
    }
    expect(completedEvt).toBeDefined();
    expect(rankUpEvt).toBeDefined();
    // Verify Mission payout is flat 1x (500,000, NOT 1,000,000 at 2x multiplier!)
    const finalStepGain = adapter.game.getSnapshot().score - scoreBeforeCompletion;
    expect(finalStepGain).toBeGreaterThanOrEqual(500_000);
    expect(finalStepGain).toBeLessThan(600_000);
    expect(adapter.physics.getSnapshot().mission.rank).toBe(2);
    expect(adapter.physics.getSnapshot().mission.rankName).toBe('ENSIGN');
    expect(adapter.physics.getSnapshot().mission.progressLights).toBe(2);

    // Let the 2.2s Rank-Up celebration ripple settle, then verify steady-state Center Rings:
    // Rank 2 (2 orange inner lamps lit, 3rd dim) & 2 blue outer progress lamps lit, 3rd dim!
    adapter.physics.setLeftFlipper(true);
    advanceAdapter(adapter, 0.1);
    adapter.physics.debugPlaceBall(-0.166, 0.295, 0, 0.2, 'playfield');
    advanceAdapter(adapter, 2.4);
    adapter.physics.setLeftFlipper(false);

    const lampBuf = adapter.updateLamps(0);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['inner_ring_0'] * 4 + 3]).toBeGreaterThan(0.6);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['inner_ring_1'] * 4 + 3]).toBeGreaterThan(0.6);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['inner_ring_2'] * 4 + 3]).toBeLessThan(0.2);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['center_ring_0'] * 4 + 3]).toBeGreaterThan(0.6);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['center_ring_1'] * 4 + 3]).toBeGreaterThan(0.6);
    expect(lampBuf[SPACE_CADET_LAMP_SCHEMA.indices['center_ring_2'] * 4 + 3]).toBeLessThan(0.2);

    // Normal drain preserves Rank 2 & Progress 2 across balls!
    adapter.physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advanceAdapter(adapter, 1.0);
    expect(adapter.physics.getSnapshot().mission.rank).toBe(2);
    expect(adapter.physics.getSnapshot().mission.progressLights).toBe(2);

    adapter.dispose();
  });

  it('4. Part 3 Top HUD Telemetry & High-Contrast Board Strobes: 100% mission-dedicated card, permanent RANK pill, queued vs active modes, 3px progress ratio, compact perk pills (never overwriting mission), and ~3.5Hz cyan/white objective strobe', () => {
    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 1104,
    });
    const ctx = { cameraMode: 'PLAY' as const, canCyclePrev: true, canCycleNext: true };

    adapter.selectMachine();

    // Ball at Plunger -> SKILL SHOT READY + permanent RANK: CADET pill
    let hud = adapter.getHudState(ctx);
    expect(hud.headline).toBe('SKILL SHOT READY');
    expect(hud.subtext).toBe('Soft-plunge 3rd yellow light (75K) or full launch');
    expect(hud.rankLabel).toBe('RANK: CADET');
    expect(hud.missionCardMode).toBe('default');
    expect(hud.missionProgressRatio).toBeNull();

    // Move onto playfield -> Queued default mission (amber .is-mission-queued) + gold upward ramp chase
    adapter.physics.debugPlaceBall(0, 0.05, 0, 0, 'playfield');
    advanceAdapter(adapter, 1 / 60);
    hud = adapter.getHudState(ctx);
    expect(hud.missionCardMode).toBe('queued');
    expect(hud.headline).toBe('NEXT: LAUNCH TRAINING');
    expect(hud.deckBadge?.label).toBe('SHOOT LEFT RAMP');
    expect(hud.subtext).toBe('Shoot flashing Left Purple Ramp to start mission');
    expect(hud.rankLabel).toBe('RANK: CADET');
    expect(hud.missionProgressRatio).toBeNull();

    // Queued mission runs high-contrast gold upward chase on Launch Ramp chevrons (Ramp_LED_0..2)
    const rampIdx0 = SPACE_CADET_LAMP_SCHEMA.indices['ramp_led_0'];
    const queuedRampA = adapter.updateLamps(0.0);
    const queuedRampB = adapter.updateLamps(0.16);
    const peakQueuedRamp = Math.max(queuedRampA[rampIdx0 * 4 + 3], queuedRampB[rampIdx0 * 4 + 3]);
    expect(peakQueuedRamp).toBeGreaterThan(0.75);
    // Gold color (R > B)
    expect(queuedRampB[rampIdx0 * 4]).toBeGreaterThan(queuedRampB[rampIdx0 * 4 + 2] * 3);

    // Hit middle Mission Target -> switches queued mission to RE-ENTRY TRAINING
    const missionTargets = TABLE.standupTargets.filter((t) => t.bank === 'mission_spot');
    const mMid = missionTargets[1];
    adapter.physics.debugPlaceBall(mMid.x + 0.036, mMid.y, -1.2, 0, 'playfield');
    advanceAdapter(adapter, 0.14);
    hud = adapter.getHudState(ctx);
    expect(hud.missionCardMode).toBe('queued');
    expect(hud.headline).toBe('NEXT: RE-ENTRY TRAINING');
    expect(hud.deckBadge?.label).toBe('SHOOT LEFT RAMP');
    expect(hud.subtext).toBe('Shoot flashing Left Purple Ramp to start mission');

    // Shoot Launch Ramp -> Mission Active (cyan/green .is-mission-active + plain-English board location + 3px progress ratio)
    adapter.physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceAdapter(adapter, 0.8);
    hud = adapter.getHudState(ctx);
    expect(hud.missionCardMode).toBe('active');
    expect(hud.headline).toBe('ACTIVE: RE-ENTRY TRAINING');
    expect(hud.deckBadge?.label).toBe('0 / 3');
    expect(hud.subtext).toBe('Roll through Top 3 Lanes');
    expect(hud.rankLabel).toBe('RANK: CADET');
    expect(hud.missionProgressRatio).toBe(0);

    // Verify ~3.5 Hz cyan/white strobe at max shader intensity (1.15 on vs 0.16 off) on required Top 3 Lanes!
    const topLaneIdx = SPACE_CADET_LAMP_SCHEMA.indices['rollover:top_lane_1'];
    expect(topLaneIdx).toBeTypeOf('number');
    // sin(22 * t) peaks at t = PI / 44 ≈ 0.0714s and troughs at t = 3 * PI / 44 ≈ 0.2142s (~3.5 Hz)
    const strobeOnBuf = adapter.updateLamps(Math.PI / 44);
    expect(strobeOnBuf[topLaneIdx * 4 + 3]).toBeCloseTo(1.15, 2);
    // Cyan/white strobe has high G and B channels
    expect(strobeOnBuf[topLaneIdx * 4 + 1]).toBeGreaterThan(0.8);
    expect(strobeOnBuf[topLaneIdx * 4 + 2]).toBeGreaterThan(0.8);
    const strobeOffBuf = adapter.updateLamps((3 * Math.PI) / 44);
    expect(strobeOffBuf[topLaneIdx * 4 + 3]).toBeLessThan(0.22);

    // Trigger Hyperspace L3 (Center Post UP 60s): NEVER overwrites active mission title/objective!
    // Secondary perk (`POST UP`) appears strictly as a compact status pill in `deckPerks`!
    const hs = TABLE.kickouts.hyperspace;
    for (let i = 0; i < 3; i++) {
      adapter.physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      advanceAdapter(adapter, 0.72);
    }
    hud = adapter.getHudState(ctx);
    expect(hud.missionCardMode).toBe('active');
    expect(hud.headline).toBe('ACTIVE: RE-ENTRY TRAINING');
    expect(hud.subtext).toBe('Roll through Top 3 Lanes');
    expect(hud.deckBadge?.label).toBe('0 / 3');
    expect(hud.isEventCallout).toBe(false);
    expect(hud.deckPerks?.some((p) => p.label === 'POST UP')).toBe(true);

    // Roll through 1 top lane -> progress ratio & counter advance cleanly (1 / 3)
    const topLane1 = TABLE.rolloverLanes.find((l) => l.id === 'top_lane_1')!;
    adapter.physics.debugPlaceBall(topLane1.x, topLane1.y, 0, 0.08, 'playfield');
    advanceAdapter(adapter, 0.06);
    hud = adapter.getHudState(ctx);
    expect(hud.deckBadge?.label).toBe('1 / 3');
    expect(hud.missionProgressRatio).toBeCloseTo(1 / 3, 2);

    // Verify Secret Mission plain-English color + position steps and Maelstrom stage title formatting
    expect(SPACE_CADET_MISSIONS.secret_mission.steps.map((s) => s.objective)).toEqual([
      '1st: Lower-Right Yellow Wormhole',
      '2nd: Top-Right Red Wormhole',
      '3rd: Top-Left Green Wormhole',
    ]);
    adapter.physics.setRankForTest(9, 0);
    // Abort current mission via drain & test Maelstrom formatting
    adapter.physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advanceAdapter(adapter, 0.9);
    for (const target of missionTargets) {
      adapter.physics.debugPlaceBall(target.x + 0.036, target.y, -1.2, 0, 'playfield');
      advanceAdapter(adapter, 0.14);
    }
    adapter.physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceAdapter(adapter, 0.8);
    hud = adapter.getHudState(ctx);
    expect(hud.headline).toBe('MAELSTROM — STAGE 1/8');
    expect(hud.rankLabel).toBe('RANK: FLEET ADMIRAL');
    expect(hud.subtext).toBe('Hit Yellow Drop Targets (Top-Left, Center, or Right)');

    // Activate Booster Bank Level 2 (Jackpot Active) -> BONUS appends compact '· JKT' readout without hiding mission!
    const boosterBank = TABLE.dropTargetBanks.find((b) => b.id === 'bank_booster')!;
    for (let clear = 0; clear < 2; clear++) {
      for (const target of boosterBank.targets) {
        adapter.physics.debugPlaceBall(target.x - 0.045, target.y, 1.3, 0, 'playfield');
        advanceAdapter(adapter, 0.14);
      }
      adapter.physics.debugPlaceBall(-0.025, 0.05, 0, 0, 'playfield');
      advanceAdapter(adapter, boosterBank.resetDelaySec + 0.12);
    }
    hud = adapter.getHudState(ctx);
    expect(hud.secondaryLabel).toBe('BONUS');
    expect(hud.secondaryValue).toContain('· JKT');
    expect(hud.headline).toContain('MAELSTROM');

    // Low fuel (1 bar remaining) sets blinking=true on segment 0!
    adapter.physics.setLeftFlipper(true);
    advanceAdapter(adapter, 0.1);
    adapter.physics.debugPlaceBall(-0.166, 0.295, 0, 0.2, 'playfield');
    for (let s = 0; s < 85 && adapter.physics.getSnapshot().fuelLevel > 1; s++) {
      advanceAdapter(adapter, 1.0, 0.05);
    }
    adapter.physics.setLeftFlipper(false);
    expect(adapter.physics.getSnapshot().fuelLevel).toBe(1);
    hud = adapter.getHudState(ctx);
    expect(hud.progressPips.filter((p) => p.lit).length).toBe(1);
    expect(hud.progressPips[0].blinking).toBe(true);

    adapter.dispose();
  });

  it('5. Part 4 iPad Safari Landscape & Multi-Viewport Camera Framing: 100% of playfield & top arch strictly inside HUD-clear safe rect across all viewports and ULTRA/HD/ECO presets', () => {
    const viewports: Array<{
      name: string;
      w: number;
      h: number;
      isCompact: boolean;
    }> = [
      { name: 'iPad Landscape 1024x768', w: 1024, h: 768, isCompact: true },
      { name: 'iPad Safari Landscape 1024x658 (-110px chrome)', w: 1024, h: 658, isCompact: true },
      { name: 'iPad Air 11 Landscape 1180x820', w: 1180, h: 820, isCompact: true },
      { name: 'iPad Air Safari Landscape 1180x710 (-110px chrome)', w: 1180, h: 710, isCompact: true },
      { name: 'iPad Pro 11 Landscape 1194x834', w: 1194, h: 834, isCompact: true },
      { name: 'iPad Pro 12.9 Landscape 1366x1024', w: 1366, h: 1024, isCompact: true },
      { name: 'iPad Pro 12.9 Safari Landscape 1366x914 (-110px chrome)', w: 1366, h: 914, isCompact: true },
      { name: 'iPad Portrait 768x1024', w: 768, h: 1024, isCompact: true },
      { name: 'iPhone Portrait 390x844', w: 390, h: 844, isCompact: true },
      { name: 'Desktop 1920x1080', w: 1920, h: 1080, isCompact: false },
    ];

    const worldX = -1.6;
    const basePoseLandscape = {
      position: new THREE.Vector3(worldX, 2.4, 0.605),
      lookAt: new THREE.Vector3(worldX, 0.92, 0.035),
      fov: 39.5,
    };
    const basePosePortrait = {
      position: new THREE.Vector3(worldX, 2.75, 0.58),
      lookAt: new THREE.Vector3(worldX, 0.92, -0.045),
      fov: 45,
    };

    const solvedPose = {
      position: new THREE.Vector3(),
      lookAt: new THREE.Vector3(),
      fov: 39.5,
    };
    const cam = new THREE.PerspectiveCamera(39.5, 1, 0.08, 36);
    const corner = new THREE.Vector3();

    for (const vp of viewports) {
      const isLandscape = vp.w / vp.h > 1.05;
      const safeRect: PlayfieldSafeRect = vp.isCompact
        ? isLandscape
          ? {
              viewportWidth: vp.w,
              viewportHeight: vp.h,
              left: Math.min(Math.round(vp.w * 0.25) + 18, Math.round(vp.w * 0.32)),
              right: Math.max(vp.w - (Math.round(vp.w * 0.27) + 18), Math.round(vp.w * 0.68)),
              top: 14,
              bottom: vp.h - 12,
            }
          : {
              viewportWidth: vp.w,
              viewportHeight: vp.h,
              left: 8,
              right: vp.w - 8,
              top: Math.min(Math.round(vp.h * 0.28), 192),
              bottom: vp.h - 14,
            }
        : {
            viewportWidth: vp.w,
            viewportHeight: vp.h,
            left: Math.round(Math.min(404, Math.max(316, vp.w * 0.25)) + Math.min(56, Math.max(20, vp.w * 0.034)) + 12),
            right:
              vp.w -
              Math.round(Math.min(404, Math.max(316, vp.w * 0.25)) + Math.min(56, Math.max(20, vp.w * 0.034)) + 12),
            top: 12,
            bottom: vp.h - 12,
          };

      const basePose = isLandscape ? basePoseLandscape : basePosePortrait;
      solvePlayfieldSafeCameraFraming(worldX, safeRect, basePose, solvedPose);

      cam.fov = solvedPose.fov;
      cam.aspect = vp.w / vp.h;
      cam.position.copy(solvedPose.position);
      cam.lookAt(solvedPose.lookAt);
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();

      let minScreenX = Infinity;
      let maxScreenX = -Infinity;
      let minScreenY = Infinity;
      let maxScreenY = -Infinity;

      for (const c of PINBALL_PLAY_BOUNDS_CORNERS) {
        corner.set(worldX + c[0], c[1], c[2]).project(cam);
        const sx = (corner.x * 0.5 + 0.5) * vp.w;
        const sy = (-corner.y * 0.5 + 0.5) * vp.h;
        if (sx < minScreenX) minScreenX = sx;
        if (sx > maxScreenX) maxScreenX = sx;
        if (sy < minScreenY) minScreenY = sy;
        if (sy > maxScreenY) maxScreenY = sy;
      }

      // Every single playfield/cabinet corner (top arch through bottom plunger) MUST fit strictly inside HUD-clear safe rect!
      expect(minScreenX, `${vp.name} left edge`).toBeGreaterThanOrEqual(safeRect.left - 2);
      expect(maxScreenX, `${vp.name} right edge`).toBeLessThanOrEqual(safeRect.right + 2);
      expect(minScreenY, `${vp.name} top arch`).toBeGreaterThanOrEqual(safeRect.top - 2);
      expect(maxScreenY, `${vp.name} bottom plunger`).toBeLessThanOrEqual(safeRect.bottom + 2);
      // And the cabinet should meaningfully fill the usable viewport (never shrunken tiny!)
      const fillRatio = Math.max(
        (maxScreenX - minScreenX) / (safeRect.right - safeRect.left),
        (maxScreenY - minScreenY) / (safeRect.bottom - safeRect.top),
      );
      expect(fillRatio, `${vp.name} cabinet fill ratio`).toBeGreaterThan(0.82);
    }
  });

  it('6. Blender playfield_parts.glb contains all authentic Space Cadet 3D lamp telltale nodes (18 outer ring, 9 inner ring, 6 deploy arch, replay left/right, wormhole exit arrows, bank ladders, extra ball & purple path chevrons)', () => {
    const glbPath = resolve(process.cwd(), 'public/assets/models/playfield_parts.glb');
    const nodes = parseGlbNodeNames(glbPath);

    expect(nodes.has('MissionActive_LED')).toBe(true);
    expect(nodes.has('Hyperspace_ReflexLED')).toBe(true);
    expect(nodes.has('ReplayLeft_LED')).toBe(true);
    expect(nodes.has('ReplayRight_LED')).toBe(true);
    expect(nodes.has('ExtraBall_left')).toBe(true);
    expect(nodes.has('ExtraBall_right')).toBe(true);
    for (let i = 0; i < 6; i++) expect(nodes.has(`DeployArch_LED_${i}`)).toBe(true);
    for (let i = 0; i < 3; i++) {
      expect(nodes.has(`Hyperspace_ChaseLED_${i}`)).toBe(true);
      expect(nodes.has(`KickbackPath_left_${i}`)).toBe(true);
      expect(nodes.has(`KickbackPath_right_${i}`)).toBe(true);
      expect(nodes.has(`MedalLadder_LED_${i}`)).toBe(true);
    }
    for (let i = 0; i < 4; i++) {
      expect(nodes.has(`MultLadder_LED_${i}`)).toBe(true);
      expect(nodes.has(`BoosterLadder_LED_${i}`)).toBe(true);
    }
    for (let i = 1; i <= 3; i++) expect(nodes.has(`WormholeArrow_wormhole_${i}`)).toBe(true);
    for (let i = 0; i < 18; i++) expect(nodes.has(`CenterRingLED_${i}`)).toBe(true);
    for (let i = 0; i < 9; i++) expect(nodes.has(`InnerRingLED_${i}`)).toBe(true);
  });

  it('7. Automated iPad Chrome Landscape DOM + Camera Overlap Test: zero overlap over center [30vw..70vw], full-height framing across 1024x628, 1180x680, 1194x694, 1366x884, and cascade-safe CSS gutters', () => {
    // (A) Static CSS cascade & gutter verification: landscape gutter rules MUST appear AFTER base .holo-m-deck / .holo-mobile-play-bar / .holo-m-telemetry
    const cssText = readFileSync(resolve(process.cwd(), 'src/ui/holographicHud.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    );
    const basePlayBarIdx = cssText.indexOf('.holo-root.is-compact .holo-mobile-play-bar');
    const baseTelemetryIdx = cssText.indexOf('.holo-m-telemetry {');
    const landscapeSectionIdx = cssText.indexOf(
      '.holo-root.is-compact.is-landscape-hud .holo-mobile-play-bar',
    );
    const mediaLandscapeIdx = cssText.lastIndexOf('@media (orientation: landscape) {');

    expect(basePlayBarIdx).toBeGreaterThan(-1);
    expect(baseTelemetryIdx).toBeGreaterThan(-1);
    expect(landscapeSectionIdx).toBeGreaterThan(basePlayBarIdx);
    expect(landscapeSectionIdx).toBeGreaterThan(baseTelemetryIdx);
    expect(mediaLandscapeIdx).toBeGreaterThan(landscapeSectionIdx);

    const landscapeTail = cssText.slice(landscapeSectionIdx);
    expect(landscapeTail).toMatch(/\.holo-m-controls[\s\S]*?display:\s*contents/);
    expect(landscapeTail).toMatch(
      /\.holo-m-deck[\s\S]*?left:\s*auto;[\s\S]*?width:\s*min\(300px,\s*27vw\);[\s\S]*?transform:\s*none;/,
    );
    expect(landscapeTail).toMatch(
      /\.holo-m-telemetry[\s\S]*?left:\s*calc\(max\(12px,[\s\S]*?width:\s*min\(300px,\s*27vw\);[\s\S]*?transform:\s*none;/,
    );
    // Strict no-backdrop-filter invariant preserved
    expect(cssText).not.toMatch(/backdrop-filter/i);

    // (B) Live DOM + Camera Overlap Test across all 4 iPad Chrome landscape viewports
    type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
    const makeRect = (left: number, top: number, width: number, height: number): Rect => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
    const rectsIntersect = (a: Rect, b: Rect): boolean =>
      a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

    class SimElement {
      public readonly tagName: string;
      public readonly classes = new Set<string>();
      public readonly classList = {
        add: (...c: string[]) => c.forEach((x) => x && this.classes.add(x)),
        remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
        contains: (c: string) => this.classes.has(c),
        toggle: (c: string, force?: boolean) => {
          const next = force !== undefined ? force : !this.classes.has(c);
          if (next) this.classes.add(c);
          else this.classes.delete(c);
          return next;
        },
      };
      public readonly style = {
        props: new Map<string, string>(),
        position: '',
        setProperty(k: string, v: string) {
          this.props.set(k, v);
        },
        removeProperty(k: string) {
          this.props.delete(k);
        },
        getPropertyValue(k: string) {
          return this.props.get(k) ?? '';
        },
      };
      public readonly dataset: Record<string, string> = {};
      public readonly children: SimElement[] = [];
      public parentNode: SimElement | null = null;
      public textContent = '';
      public clientWidth = 0;
      public clientHeight = 0;
      public type = '';
      public disabled = false;
      public maxLength = 524288;
      public autocomplete = '';
      public spellcheck = true;
      public placeholder = '';
      public value = '';
      private rectOverride: Rect | null = null;

      constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
      }
      public get className(): string {
        return Array.from(this.classes).join(' ');
      }
      public set className(raw: string) {
        this.classes.clear();
        for (const p of raw.split(/\s+/)) if (p) this.classes.add(p);
      }
      public setAttribute(): void {}
      public addEventListener(): void {}
      public removeEventListener(): void {}
      public blur(): void {}
      public focus(): void {}
      public select(): void {}
      public appendChild(child: SimElement): SimElement {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      public append(...nodes: SimElement[]): void {
        for (const n of nodes) this.appendChild(n);
      }
      public remove(): void {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      public setMockRect(r: Rect): void {
        this.rectOverride = r;
      }
      public getBoundingClientRect(): Rect {
        return this.rectOverride ?? makeRect(0, 0, this.clientWidth, this.clientHeight);
      }
      public findByClass(cls: string): SimElement | null {
        if (this.classes.has(cls)) return this;
        for (const c of this.children) {
          const f = c.findByClass(cls);
          if (f) return f;
        }
        return null;
      }
    }

    const iPadChromeViewports = [
      { name: 'iPad 10.2 Chrome Landscape 1024x628', w: 1024, h: 628 },
      { name: 'iPad Air 11 Chrome Landscape 1180x680', w: 1180, h: 680 },
      { name: 'iPad Pro 11 Chrome Landscape 1194x694', w: 1194, h: 694 },
      { name: 'iPad Pro 12.9 Chrome Landscape 1366x884', w: 1366, h: 884 },
    ];

    const g = globalThis as Record<string, unknown>;
    const savedWin = g.window;
    const savedDoc = g.document;
    const savedNav = g.navigator;

    const adapter = new SpaceCadetMachineAdapter(SC_MANIFEST, {
      storage: createMemoryStorage(),
      seed: 1107,
    });
    adapter.selectMachine();
    // Place ball in active play with an active mission + active perk pill so every HUD element is live!
    adapter.physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');
    advanceAdapter(adapter, 0.8);
    const liveState = adapter.getHudState({
      cameraMode: 'PLAY',
      canCyclePrev: true,
      canCycleNext: true,
    });
    expect(liveState.missionCardMode).toBe('active');

    const worldX = -1.6;
    const basePoseLandscape = {
      position: new THREE.Vector3(worldX, 2.4, 0.605),
      lookAt: new THREE.Vector3(worldX, 0.92, 0.035),
      fov: 39.5,
    };
    const solvedPose = {
      position: new THREE.Vector3(),
      lookAt: new THREE.Vector3(),
      fov: 39.5,
    };
    const cam = new THREE.PerspectiveCamera(39.5, 1, 0.08, 36);
    const corner = new THREE.Vector3();

    try {
      for (const vp of iPadChromeViewports) {
        const winListeners: Array<{ type: string; fn: () => void }> = [];
        const vvListeners: Array<{ type: string; fn: () => void }> = [];
        const visualViewport = {
          width: vp.w,
          height: vp.h,
          addEventListener: (type: string, fn: () => void) => vvListeners.push({ type, fn }),
          removeEventListener: (type: string, fn: () => void) => {
            const idx = vvListeners.findIndex((l) => l.type === type && l.fn === fn);
            if (idx !== -1) vvListeners.splice(idx, 1);
          },
        };
        const win = {
          innerWidth: vp.w,
          innerHeight: vp.h,
          visualViewport,
          matchMedia: (q: string) => ({
            matches: q.includes('pointer: coarse') || q.includes('hover: none'),
          }),
          localStorage: createMemoryStorage(),
          addEventListener: (type: string, fn: () => void) => winListeners.push({ type, fn }),
          removeEventListener: (type: string, fn: () => void) => {
            const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn);
            if (idx !== -1) winListeners.splice(idx, 1);
          },
        };
        const doc = {
          createElement: (tag: string) => new SimElement(tag),
          activeElement: null,
        };
        g.window = win;
        g.document = doc;
        Object.defineProperty(globalThis, 'navigator', {
          value: { maxTouchPoints: 5 },
          configurable: true,
          writable: true,
        });

        const host = new SimElement('div');
        host.clientWidth = vp.w;
        host.clientHeight = vp.h;
        host.setMockRect(makeRect(0, 0, vp.w, vp.h));

        const hud = new HolographicHud(
          host as unknown as HTMLElement,
          {
            onSubmitName: () => {},
            onSkipName: () => {},
            onStepBackToArcade: () => {},
            onArcadePrev: () => {},
            onArcadeNext: () => {},
            onArcadePlay: () => {},
          },
          { isTouch: true },
        );
        hud.update(liveState);

        const root = host.findByClass('holo-root')!;
        expect(root.classList.contains('is-landscape-hud'), `${vp.name} landscape class`).toBe(true);

        const leftCluster = host.findByClass('holo-m-cluster-left')!;
        const rightCluster = host.findByClass('holo-m-cluster-right')!;
        const scoreTelemetry = host.findByClass('holo-m-telemetry')!;
        const telemetryDeck = host.findByClass('holo-m-deck')!;
        const rankPill = host.findByClass('holo-m-rank-pill')!;

        expect(telemetryDeck.classList.contains('is-mission-active')).toBe(true);
        expect(rankPill.textContent).toBe('RANK: CADET');
        expect(rankPill.classList.contains('holo-is-hidden')).toBe(false);

        // Apply the exact CSS landscape gutter layout geometry (left: 12px / right: 12px, width: min(300px, 27vw))
        const gutterW = Math.min(300, Math.round(vp.w * 0.27));
        const leftClusterRect = makeRect(12, 10, Math.min(gutterW, 200), 28);
        const rightClusterRect = makeRect(vp.w - 12 - Math.min(gutterW, 172), 10, Math.min(gutterW, 172), 28);
        const scoreRect = makeRect(12, 46, gutterW, 128);
        const deckRect = makeRect(vp.w - 12 - gutterW, 46, gutterW, 134);

        leftCluster.setMockRect(leftClusterRect);
        rightCluster.setMockRect(rightClusterRect);
        scoreTelemetry.setMockRect(scoreRect);
        telemetryDeck.setMockRect(deckRect);

        // 1. Assert Telemetry Card & Score Cluster rects NEVER intersect center playfield column [0.30*w .. 0.70*w]
        const centerColLeft = vp.w * 0.3;
        const centerColRight = vp.w * 0.7;
        expect(deckRect.left, `${vp.name} deck left >= 70vw`).toBeGreaterThanOrEqual(centerColRight);
        expect(scoreRect.right, `${vp.name} score right <= 30vw`).toBeLessThanOrEqual(centerColLeft);
        expect(leftClusterRect.right, `${vp.name} left nav right <= 30vw`).toBeLessThanOrEqual(centerColLeft);
        expect(rightClusterRect.left, `${vp.name} right nav left >= 70vw`).toBeGreaterThanOrEqual(centerColRight);

        // 2. Assert measurePlaySafeRect resolves safeTop <= 12px (no top HUD encroachment!)
        const safeRect = hud.measurePlaySafeRect(vp.w, vp.h);
        expect(safeRect.top, `${vp.name} safeTop`).toBeLessThanOrEqual(12);
        expect(safeRect.left, `${vp.name} safeLeft clears score gutter`).toBeGreaterThanOrEqual(scoreRect.right);
        expect(safeRect.right, `${vp.name} safeRight clears deck gutter`).toBeLessThanOrEqual(deckRect.left);

        // 3. Solve Three.js camera framing & project all 8 3D playfield/arch corners into [0, visualViewport.height]
        solvePlayfieldSafeCameraFraming(worldX, safeRect, basePoseLandscape, solvedPose);
        cam.fov = solvedPose.fov;
        cam.aspect = vp.w / vp.h;
        cam.position.copy(solvedPose.position);
        cam.lookAt(solvedPose.lookAt);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();

        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const c of PINBALL_PLAY_BOUNDS_CORNERS) {
          corner.set(worldX + c[0], c[1], c[2]).project(cam);
          const sx = (corner.x * 0.5 + 0.5) * vp.w;
          const sy = (-corner.y * 0.5 + 0.5) * vp.h;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
        }

        // All projected playfield/arch bounds strictly inside [0, visualViewport.height]
        expect(minY, `${vp.name} top arch >= 0`).toBeGreaterThanOrEqual(0);
        expect(maxY, `${vp.name} bottom plunger <= visualViewport.height`).toBeLessThanOrEqual(vp.h);
        // Cabinet fills > 88% of viewport height (not pushed down or shrunken!)
        expect((maxY - minY) / vp.h, `${vp.name} vertical height fill`).toBeGreaterThan(0.88);

        // ZERO overlap between projected playfield bounding box and Score Cluster, Telemetry Card, or Top Clusters!
        const playfieldScreenRect = makeRect(minX, minY, maxX - minX, maxY - minY);
        expect(rectsIntersect(playfieldScreenRect, scoreRect), `${vp.name} vs scoreCluster`).toBe(false);
        expect(rectsIntersect(playfieldScreenRect, deckRect), `${vp.name} vs telemetryCard`).toBe(false);
        expect(rectsIntersect(playfieldScreenRect, leftClusterRect), `${vp.name} vs leftNav`).toBe(false);
        expect(rectsIntersect(playfieldScreenRect, rightClusterRect), `${vp.name} vs rightNav`).toBe(false);

        // Dynamic rotation check: resize to portrait via visualViewport -> removes .is-landscape-hud cleanly
        host.clientWidth = 768;
        host.clientHeight = 1024;
        win.innerWidth = 768;
        win.innerHeight = 1024;
        visualViewport.width = 768;
        visualViewport.height = 1024;
        for (const l of [...vvListeners]) if (l.type === 'resize') l.fn();
        expect(root.classList.contains('is-landscape-hud'), `${vp.name} rotated to portrait`).toBe(false);

        hud.dispose();
        expect(winListeners.length).toBe(0);
        expect(vvListeners.length).toBe(0);
      }
    } finally {
      adapter.dispose();
      g.window = savedWin;
      g.document = savedDoc;
      Object.defineProperty(globalThis, 'navigator', {
        value: savedNav,
        configurable: true,
        writable: true,
      });
    }
  });
});
