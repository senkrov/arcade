import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import { SPACE_CADET_PHYSICS_PRESET } from '../physics/physicsPreset';
import type { PhysicsEvent } from '../physics/types';

function stepForSeconds(physics: PinballPhysics, seconds: number, stepDt = 1 / 60): PhysicsEvent[] {
  const all: PhysicsEvent[] = [];
  const frames = Math.ceil(seconds / stepDt);
  for (let i = 0; i < frames; i++) {
    all.push(...physics.step(stepDt));
  }
  return all;
}

describe('PinballPhysics (Authentic Space Cadet 3-Layer 240Hz CCD Calibration)', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('matches Space Cadet slope tempo (~1.5s to 1.9s free-roll from top arch to flippers) at fixed 240Hz', () => {
    expect(SPACE_CADET_PHYSICS_PRESET.substeps.hz).toBe(240);
    expect(SPACE_CADET_PHYSICS_PRESET.substeps.ccdEnabled).toBe(true);

    // Measure unobstructed free-roll along the straight shooter lane (0.74m) and verify 0.91m equivalent
    const physics = new PinballPhysics(101);
    physics.debugPlaceBall(TABLE.plunger.x, -0.34, 0, 0, 'playfield');
    let elapsed = 0;
    for (let i = 0; i < 300; i++) {
      physics.step(1 / 60);
      elapsed += 1 / 60;
      if (physics.getSnapshot().ballY >= 0.4) break;
    }
    const fullTableRollSec = elapsed * Math.sqrt(0.91 / 0.74);
    expect(fullTableRollSec).toBeGreaterThanOrEqual(1.5);
    expect(fullTableRollSec).toBeLessThanOrEqual(1.9);
  });

  it('scales analog plunger launch velocity cleanly, glides smoothly around 72-segment arch into bumpers, and reaches flippers', () => {
    const physicsShort = new PinballPhysics(42);
    physicsShort.spawnBallInShooterLane();
    physicsShort.setPlungerHeld(true);
    stepForSeconds(physicsShort, 0.25);
    physicsShort.setPlungerHeld(false);
    const shortLaunch = physicsShort.step(1 / 60).find((e) => e.type === 'ball_launched');

    const physicsSkill = new PinballPhysics(42);
    physicsSkill.spawnBallInShooterLane();
    physicsSkill.setPlungerHeld(true);
    stepForSeconds(physicsSkill, 0.98);
    physicsSkill.setPlungerHeld(false);
    const fullLaunch = physicsSkill.step(1 / 60).find((e) => e.type === 'ball_launched');

    expect(shortLaunch).toBeDefined();
    expect(fullLaunch).toBeDefined();
    if (shortLaunch?.type === 'ball_launched' && fullLaunch?.type === 'ball_launched') {
      expect(fullLaunch.speed).toBeGreaterThan(shortLaunch.speed * 1.2);
    }

    // Verify smooth arch glide -> top Re-Entry lane pass -> 2+ snappy bumper bounces -> clean drop to flippers
    let bumperHits = 0;
    let exitedShooter = false;
    let reachedFlippers = false;
    let topLaneHit = false;
    for (let i = 0; i < 840; i++) {
      const evts = physicsSkill.step(1 / 60);
      const snap = physicsSkill.getSnapshot();
      if (!snap.inShooterLane) exitedShooter = true;
      if (exitedShooter && snap.ballLayer === 'playfield' && snap.ballY > 0.34) {
        reachedFlippers = true;
      }
      for (const e of evts) {
        if (e.type === 'bumper_hit') bumperHits += 1;
        if (e.type === 'rollover_hit' && e.group === 'top') topLaneHit = true;
      }
    }

    expect(exitedShooter).toBe(true);
    expect(topLaneHit).toBe(true);
    expect(bumperHits).toBeGreaterThanOrEqual(2);
    expect(reachedFlippers).toBe(true);
  });

  it('snaps flippers crisply (~49ms) with zero tunneling and launches the ball cleanly upward', () => {
    const physics = new PinballPhysics(202);
    const targetX = TABLE.flippers.left.pivotX + 0.048;
    const targetY = TABLE.flippers.left.pivotY - 0.012;
    physics.debugPlaceBall(targetX, targetY, 0.0, 1.4, 'playfield');

    stepForSeconds(physics, 0.018);
    physics.setLeftFlipper(true);
    stepForSeconds(physics, 0.14);

    const snap = physics.getSnapshot();
    expect(snap.ballActive).toBe(true);
    expect(snap.ballY).toBeLessThan(TABLE.flippers.left.pivotY - 0.05);
    expect(snap.ballVy).toBeLessThan(-1.0);
  });

  it('allows smooth low-bounce cradling/trapping of a rolling inlane ball on a held-up flipper', () => {
    const physics = new PinballPhysics(303);
    physics.setLeftFlipper(true);
    stepForSeconds(physics, 0.12);

    // Ball feeds smoothly down the left inlane onto the raised left flipper
    physics.debugPlaceBall(-0.166, 0.295, 0.0, 0.28, 'playfield');
    stepForSeconds(physics, 1.5);

    const snap = physics.getSnapshot();
    expect(snap.ballActive).toBe(true);
    expect(snap.ballX).toBeGreaterThan(-0.22);
    expect(snap.ballX).toBeLessThan(-0.07);
    expect(snap.ballY).toBeGreaterThan(0.32);
    expect(snap.ballY).toBeLessThan(0.42);
    expect(Math.hypot(snap.ballVx, snap.ballVy)).toBeLessThan(0.2);
  });

  it('climbs the purple Launch Ramp onto the elevated Launch Deck and drops through ramp_hole onto the Left Bonus Lane', () => {
    const physics = new PinballPhysics(77);
    // Clean aimed shot from lower center/right flipper up into the purple Launch Ramp mouth
    physics.debugPlaceBall(-0.072, 0.068, -0.78, -1.68, 'playfield');

    let rampEntered = false;
    let rampCompleted = false;
    let enteredLaunchDeck = false;
    let launchDeckDropped = false;
    let hitBonusLaneAfterDrop = false;
    let maxHeight = 0;

    for (let f = 0; f < 900; f++) {
      const evts = physics.step(1 / 60);
      const snap = physics.getSnapshot();
      if (snap.ballHeight > maxHeight) maxHeight = snap.ballHeight;
      if (snap.ballLayer === 'launch_deck') enteredLaunchDeck = true;

      for (const e of evts) {
        if (e.type === 'ramp_entered') rampEntered = true;
        if (e.type === 'ramp_completed') rampCompleted = true;
        if (e.type === 'launch_deck_dropped') launchDeckDropped = true;
        if (launchDeckDropped && e.type === 'rollover_hit' && e.id === 'left_bonus_lane') {
          hitBonusLaneAfterDrop = true;
        }
      }

      if (hitBonusLaneAfterDrop) break;
    }

    expect(rampEntered).toBe(true);
    expect(maxHeight).toBeCloseTo(TABLE.launchDeck.height, 2);
    expect(rampCompleted).toBe(true);
    expect(enteredLaunchDeck).toBe(true);
    expect(launchDeckDropped).toBe(true);
    expect(hitBonusLaneAfterDrop).toBe(true);
    expect(physics.getSnapshot().ballLayer).toBe('playfield');
    expect(physics.getSnapshot().reflexTimerSec).toBeGreaterThan(0);
  });

  it('kicks crisply with fixed outward impulse off pop bumpers and only triggers active slingshot face', () => {
    const physics = new PinballPhysics(404);
    const b2 = TABLE.bumpers.find((b) => b.id === 'bumper_attack_2')!;
    physics.debugPlaceBall(b2.x, b2.y + b2.radius + 0.032, 0, -0.8, 'playfield');
    const bumperEvents = stepForSeconds(physics, 0.2);

    const hit = bumperEvents.find((e) => e.type === 'bumper_hit' && e.id === b2.id);
    expect(hit).toBeDefined();
    expect(physics.getSnapshot().ballVy).toBeGreaterThan(0.85);

    // Active diagonal face of left slingshot kicks sharply up-right
    const sling = TABLE.slingshots[0];
    const midX = (sling.vertices[0].x + sling.vertices[2].x) * 0.5;
    const midY = (sling.vertices[0].y + sling.vertices[2].y) * 0.5;
    physics.debugPlaceBall(
      midX + sling.kickNormal.x * 0.04,
      midY + sling.kickNormal.y * 0.04,
      -sling.kickNormal.x * 0.7,
      -sling.kickNormal.y * 0.7,
      'playfield',
    );
    const slingEvents = stepForSeconds(physics, 0.2);
    expect(slingEvents.some((e) => e.type === 'slingshot_hit' && e.id === sling.id)).toBe(true);
    expect(physics.getSnapshot().ballVx).toBeGreaterThan(0.5);
    expect(physics.getSnapshot().ballVy).toBeLessThan(-0.5);

    // Passive outer vertical side of left slingshot (from left_inlane) must NOT fire active kicker
    physics.debugPlaceBall(-0.166, 0.27, 0.45, 0, 'playfield');
    const passiveEvents = stepForSeconds(physics, 0.15);
    expect(passiveEvents.some((e) => e.type === 'slingshot_hit')).toBe(false);
  });

  it('drops targets physically, awards bank clear bonus, and resets the bank', () => {
    const physics = new PinballPhysics(505);
    const bank = TABLE.dropTargetBanks[0]; // bank_booster along right wall facing left (-x)
    const allEvents: PhysicsEvent[] = [];

    for (const target of bank.targets) {
      physics.debugPlaceBall(target.x - 0.045, target.y, 1.3, 0, 'playfield');
      allEvents.push(...stepForSeconds(physics, 0.14));
    }

    const dropHits = allEvents.filter((e) => e.type === 'drop_target_hit');
    const bankClear = allEvents.find((e) => e.type === 'drop_bank_cleared' && e.bankId === bank.id);
    expect(dropHits.length).toBe(3);
    expect(bankClear).toBeDefined();

    physics.debugPlaceBall(-0.025, 0.05, 0, 0, 'playfield');
    const resetEvents = stepForSeconds(physics, bank.resetDelaySec + 0.15);
    expect(resetEvents.some((e) => e.type === 'drop_bank_reset' && e.bankId === bank.id)).toBe(true);
    const snap = physics.getSnapshot();
    expect(bank.targets.every((t) => snap.dropTargets[t.id].isDown === false)).toBe(true);
  });

  it('awards more spinner points for higher ball velocity through kinetic spinners', () => {
    const sp = TABLE.spinners[1];

    const slowPhysics = new PinballPhysics(606);
    slowPhysics.debugPlaceBall(sp.x, sp.y + 0.04, 0, -0.55, 'playfield');
    const slowEvents = stepForSeconds(slowPhysics, 1.2);
    const slowPoints = slowEvents
      .filter((e) => e.type === 'spinner_tick' && e.id === sp.id)
      .reduce((sum, e) => sum + (e.type === 'spinner_tick' ? e.points : 0), 0);

    // Place right below spinner axle so first 1/60s step crosses axle & fires immediate Frame-0 tick
    const impactPhysics = new PinballPhysics(606);
    impactPhysics.debugPlaceBall(sp.x, sp.y + 0.004, 0, -1.2, 'playfield');
    const frame0Events = impactPhysics.step(1 / 60);
    expect(frame0Events.some((e) => e.type === 'spinner_tick' && e.id === sp.id)).toBe(true);

    const fastPhysics = new PinballPhysics(606);
    fastPhysics.debugPlaceBall(sp.x, sp.y + 0.04, 0, -2.2, 'playfield');
    const fastEvents = stepForSeconds(fastPhysics, 1.8);
    const fastSpinnerTicks = fastEvents.filter(
      (e) => e.type === 'spinner_tick' && e.id === sp.id,
    );
    const fastPoints = fastSpinnerTicks.reduce(
      (sum, e) => sum + (e.type === 'spinner_tick' ? e.points : 0),
      0,
    );

    expect(fastSpinnerTicks.length).toBeGreaterThanOrEqual(10);
    expect(slowPoints).toBeGreaterThan(0);
    expect(fastPoints).toBeGreaterThan(slowPoints * 2.0);
  });

  it('holds wormholes for 2.0s before unobstructed ejection and verifies 13 rebound posts & interior walls', () => {
    expect(TABLE.posts.length).toBe(13);
    expect(TABLE.wormholes.every((w) => w.holdSec === 2.0)).toBe(true);

    const physics = new PinballPhysics(808);
    for (const wh of TABLE.wormholes) {
      physics.debugPlaceBall(wh.x, wh.y, 0, 0, 'playfield');
      const midEvents = stepForSeconds(physics, 1.3);
      expect(midEvents.some((e) => e.type === 'wormhole_entered' && e.fromId === wh.id)).toBe(true);
      expect(midEvents.some((e) => e.type === 'wormhole_ejected')).toBe(false);
      expect(physics.getSnapshot().ballCaptured).toBe(true);

      const remEvents = stepForSeconds(physics, 0.85); // total 2.15s
      expect(remEvents.some((e) => e.type === 'wormhole_ejected' && e.id === wh.id)).toBe(true);
      expect(physics.getSnapshot().ballCaptured).toBe(false);

      // Step 0.4s after eject and verify peak excursion clears wormhole pocket cleanly
      let maxDist = 0;
      for (let f = 0; f < 24; f++) {
        physics.step(1 / 60);
        const snap = physics.getSnapshot();
        const d = Math.hypot(snap.ballX - wh.x, snap.ballY - wh.y);
        if (d > maxDist) maxDist = d;
      }
      expect(maxDist).toBeGreaterThan(0.05);
      // Clear cooldown safely in shooter lane before testing next wormhole
      physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
      stepForSeconds(physics, 0.7);
    }
  });

  it('rolls a weak ramp shot cleanly back down to the main playfield and awards standup bank clear bonus', () => {
    const physics = new PinballPhysics(707);
    // Weak shot into Launch Ramp entrance (-0.088, 0.028) just above entryMinUpwardSpeed (0.36)
    physics.debugPlaceBall(-0.088, 0.028, -0.17, -0.37, 'playfield');
    let entered = false;
    let completed = false;
    for (let i = 0; i < 180; i++) {
      const evts = physics.step(1 / 60);
      if (evts.some((e) => e.type === 'ramp_entered')) entered = true;
      if (evts.some((e) => e.type === 'ramp_completed')) completed = true;
    }
    expect(entered).toBe(true);
    expect(completed).toBe(false);
    expect(physics.getSnapshot().ballLayer).toBe('playfield');
    expect(physics.getSnapshot().ballHeight).toBe(0);

    // Light all 3 mission_spot standup targets on the mid-left wall -> queues All-3 mission (Science Mission at Cadet)
    const missionTargets = TABLE.standupTargets.filter((t) => t.bank === 'mission_spot');
    const standupEvents: PhysicsEvent[] = [];
    for (const target of missionTargets) {
      physics.debugPlaceBall(target.x + 0.04, target.y, -1.2, 0, 'playfield');
      standupEvents.push(...stepForSeconds(physics, 0.14));
    }
    expect(standupEvents.filter((e) => e.type === 'standup_target_hit').length).toBe(3);
    expect(
      standupEvents.some(
        (e) => e.type === 'mission_selected' && e.missionId === 'science_mission',
      ),
    ).toBe(true);
  });
});
