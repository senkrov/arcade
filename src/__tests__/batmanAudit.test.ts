import { beforeAll, describe, expect, it } from 'vitest';
import { ensureRapierInitialized } from '../physics/PinballPhysics';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { BatmanGameStateMachine } from '../game/BatmanGameStateMachine';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { BATMAN_TABLE } from '../tables/batmanLayout';
import type { BatmanPhysicsEvent } from '../physics/batmanTypes';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const DT = 1 / 60;

/**
 * Helper: Feed a ball smoothly down the flush right or left inlane onto the resting flipper
 * and execute a REAL kinematic flipper shot at the exact target frame.
 */
function executeRealFlipperShot(
  physics: BatmanPhysics,
  side: 'left' | 'right',
  flipFrame: number,
  maxFrames = 170,
  clearExisting = true,
  game?: BatmanGameStateMachine,
  stopBeforeDrain = true,
): {
  events: BatmanPhysicsEvent[];
  maxHeight: number;
  sawSubway: boolean;
  minSubwayHeight: number;
  inlaneReturnId: string | null;
} {
  const startX = side === 'right' ? 0.158 : -0.207;
  physics.releaseAllInputs();
  // Ensure flippers are fully at rest before feeding
  for (let i = 0; i < 12; i++) {
    physics.step(DT);
  }

  physics.placeBallForTest(startX, 0.255, 0, 0.22, clearExisting);

  const events: BatmanPhysicsEvent[] = [];
  let maxHeight = 0;
  let sawSubway = false;
  let minSubwayHeight = 0;
  let completedBatcave = false;
  let inlaneReturnId: string | null = null;

  for (let f = 0; f < maxFrames; f++) {
    if (f === flipFrame) {
      if (side === 'right') physics.setRightFlipper(true);
      else physics.setLeftFlipper(true);
    }
    if (f === flipFrame + 10) {
      if (side === 'right') physics.setRightFlipper(false);
      else physics.setLeftFlipper(false);
    }

    const stepEvts = game ? game.update(DT) : physics.step(DT);
    events.push(...stepEvts);

    const snap = physics.getSnapshot();
    for (const b of snap.balls) {
      if (b.height > maxHeight) maxHeight = b.height;
      if (b.layer === 'subway') {
        sawSubway = true;
        if (b.height < minSubwayHeight) minSubwayHeight = b.height;
      }
    }
    for (const e of stepEvts) {
      if (e.type === 'batcave_ramp_completed') completedBatcave = true;
      if (completedBatcave && e.type === 'rollover_hit' && e.group === 'inlane' && !inlaneReturnId) {
        inlaneReturnId = e.id;
      }
    }

    // Stop single-shot probe cleanly once the shot returns to the lower flipper apron (avoiding unrelated hands-off drain)
    if (
      stopBeforeDrain &&
      f > flipFrame + 25 &&
      snap.balls.length === 1 &&
      snap.balls[0].layer === 'playfield' &&
      snap.balls[0].y > 0.455 &&
      snap.balls[0].vy > 0
    ) {
      break;
    }
  }

  physics.releaseAllInputs();
  return { events, maxHeight, sawSubway, minSubwayHeight, inlaneReturnId };
}

describe('Data East Batman (1991) Comprehensive Playability, Shot-Reachability & Ruleset Audit', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  // ---------------------------------------------------------------------------
  // 1. Axis Chemical Factory Skill Shot
  // ---------------------------------------------------------------------------
  it('1. Axis Chemical Factory Skill Shot: analog plunger climbs raised shooter ramp (height > 0.025), clears one-way gate, reaches ALL 3 top lanes, and awards 250K / 500K / 1M', () => {
    const cases = [
      { laneId: 'top_lane_3', laneIndex: 2, holdMs: 910, expectedPoints: 250_000 },
      { laneId: 'top_lane_2', laneIndex: 1, holdMs: 980, expectedPoints: 500_000 },
      { laneId: 'top_lane_1', laneIndex: 0, holdMs: 1080, expectedPoints: 1_000_000 },
    ];

    const auditResults: Array<Record<string, unknown>> = [];

    for (const c of cases) {
      const storage = new MemoryStorage();
      const physics = new BatmanPhysics(1991);
      const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_skill'));
      game.selectMachine();

      const holdFrames = Math.round(c.holdMs / 1000 / DT);
      physics.setPlungerHeld(true);
      for (let f = 0; f < holdFrames; f++) {
        game.update(DT);
      }

      // Align flashing Skill Shot lane using real flipper lane-cycling right before release
      while (physics.getSnapshot().skillShotLaneIndex !== c.laneIndex) {
        physics.setRightFlipper(true);
        physics.setRightFlipper(false);
      }
      const laneBeforeRelease = physics.getSnapshot().skillShotLaneIndex;
      physics.setPlungerHeld(false);

      let peakShooterHeight = 0;
      let exitedGate = false;
      let shooterReentry = false;
      let laneShiftedMidFlight = false;
      let skillAward: { laneId: string; points: number } | null = null;
      let bumperHitBeforeLane = false;

      for (let f = 0; f < 220; f++) {
        const evts = game.update(DT);
        const b = physics.getSnapshot().balls[0];
        if (!b) break;

        if (b.inShooterLane) {
          if (b.height > peakShooterHeight) peakShooterHeight = b.height;
          // Skill shot lane must remain locked while ball is climbing shooter ramp after release
          if (physics.getSnapshot().skillShotLaneIndex !== laneBeforeRelease) {
            laneShiftedMidFlight = true;
          }
        } else {
          exitedGate = true;
          if (b.layer === 'playfield' && b.x > BATMAN_TABLE.shooterDividerX + 0.006 && b.y > -0.34) {
            shooterReentry = true;
          }
        }

        for (const e of evts) {
          if (e.type === 'bumper_hit' && !skillAward) bumperHitBeforeLane = true;
          if (e.type === 'skill_shot_awarded') {
            skillAward = { laneId: e.laneId, points: e.points };
          }
        }
        if (skillAward) break;
      }

      expect(peakShooterHeight).toBeGreaterThan(0.025);
      expect(exitedGate).toBe(true);
      expect(shooterReentry).toBe(false);
      expect(laneShiftedMidFlight).toBe(false);
      expect(bumperHitBeforeLane).toBe(false);
      expect(skillAward).toEqual({ laneId: c.laneId, points: c.expectedPoints });
      expect(game.getSnapshot().score).toBeGreaterThanOrEqual(c.expectedPoints + 25_000);
      expect(physics.getWatchdogTriggers()).toHaveLength(0);

      auditResults.push({
        laneId: c.laneId,
        holdMs: c.holdMs,
        peakShooterHeight: Number(peakShooterHeight.toFixed(4)),
        awardedPoints: skillAward?.points,
      });
    }

    console.log('[AUDIT 1 - AXIS CHEMICAL SKILL SHOT]', JSON.stringify(auditResults));
  });

  // ---------------------------------------------------------------------------
  // 2. Batcave Center Ramp + Working Diverter & All Ramp Values + Weak Rollback
  // ---------------------------------------------------------------------------
  it('2. Batcave Center Ramp: REAL right-flipper shots climb ramp, toggle Left/Right diverter cleanly into inlanes, collect ALL 6 Ramp Values + Million Plus escalation + Super Turbos 100K + clean weak rollback', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(42);
    const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_batcave'));
    game.selectMachine();

    const collectedAwards: Array<{ award: string; points: number; diverterSide: string; inlane: string | null }> = [];

    // Shot 1: 1_MILLION -> left diverter -> left_inlane
    const s1 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e1 = s1.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e1 && e1.type === 'batcave_ramp_completed').toBe(true);
    if (e1?.type === 'batcave_ramp_completed') {
      expect(e1.award).toBe('1_MILLION');
      expect(e1.points).toBe(1_000_000);
      expect(e1.diverterSide).toBe('left');
      collectedAwards.push({ award: e1.award, points: e1.points, diverterSide: e1.diverterSide, inlane: s1.inlaneReturnId });
    }
    expect(s1.maxHeight).toBeGreaterThan(0.06);
    expect(s1.inlaneReturnId).toBe('left_inlane');

    // Shot 2: SUPER_TURBOS -> right diverter -> right_inlane + verify bumper pays 100,000 pts!
    const s2 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e2 = s2.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e2 && e2.type === 'batcave_ramp_completed').toBe(true);
    if (e2?.type === 'batcave_ramp_completed') {
      expect(e2.award).toBe('SUPER_TURBOS');
      expect(e2.diverterSide).toBe('right');
      collectedAwards.push({ award: e2.award, points: e2.points, diverterSide: e2.diverterSide, inlane: s2.inlaneReturnId });
    }
    expect(s2.inlaneReturnId).toBe('right_inlane');
    expect(physics.getSnapshot().superTurbosTimerSec).toBeGreaterThan(18);

    // Confirm Super Turbos awards exactly 100,000 pts per bumper hit
    const bmp = BATMAN_TABLE.turboBumpers[2];
    physics.placeBallForTest(bmp.x, bmp.y + bmp.radius + 0.028, 0, -0.85, true);
    let superBumperPoints = 0;
    let sawIsSuper = false;
    for (let f = 0; f < 25; f++) {
      const evts = game.update(DT);
      for (const e of evts) {
        if (e.type === 'bumper_hit') {
          superBumperPoints = e.points;
          sawIsSuper = e.isSuper;
        }
      }
    }
    expect(sawIsSuper).toBe(true);
    expect(superBumperPoints).toBe(100_000);

    // Shot 3: FAST_MONEY -> left diverter
    const s3 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e3 = s3.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e3 && e3.type === 'batcave_ramp_completed' && e3.award === 'FAST_MONEY').toBe(true);
    if (e3?.type === 'batcave_ramp_completed') {
      collectedAwards.push({ award: e3.award, points: e3.points, diverterSide: e3.diverterSide, inlane: s3.inlaneReturnId });
    }
    expect(physics.getSnapshot().fastMoneyTimerSec).toBeGreaterThan(15);

    // Shot 4: MILLION_PLUS (1M) -> right diverter
    const s4 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e4 = s4.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e4 && e4.type === 'batcave_ramp_completed' && e4.award === 'MILLION_PLUS' && e4.points === 1_000_000).toBe(true);
    if (e4?.type === 'batcave_ramp_completed') {
      collectedAwards.push({ award: e4.award, points: e4.points, diverterSide: e4.diverterSide, inlane: s4.inlaneReturnId });
    }

    // Shot 4b (immediate consecutive real right-flipper shot while Million Plus active): escalates 1M -> 2M!
    const s4b = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e4b = s4b.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e4b && e4b.type === 'batcave_ramp_completed' && e4b.award === 'MILLION_PLUS_CHAIN' && e4b.points === 2_000_000).toBe(true);
    if (e4b?.type === 'batcave_ramp_completed') {
      collectedAwards.push({ award: e4b.award, points: e4b.points, diverterSide: e4b.diverterSide, inlane: s4b.inlaneReturnId });
    }

    // Let Million Plus timer expire cleanly so next ramp shot advances to MAX_MULTIPLIER
    physics.removeAllBalls();
    for (let f = 0; f < 19 * 60; f++) physics.step(DT);
    expect(physics.getSnapshot().millionPlusTimerSec).toBe(0);

    // Shot 5: MAX_MULTIPLIER (sets bonusMultiplier -> 6x!)
    const s5 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e5 = s5.events.find((e) => e.type === 'batcave_ramp_completed');
    expect(e5 && e5.type === 'batcave_ramp_completed' && e5.award === 'MAX_MULTIPLIER').toBe(true);
    expect(physics.getSnapshot().bonusMultiplier).toBe(6);
    if (e5?.type === 'batcave_ramp_completed') {
      collectedAwards.push({ award: e5.award, points: e5.points, diverterSide: e5.diverterSide, inlane: s5.inlaneReturnId });
    }

    // Shot 6: INSTANT_2_BALL (launches 2nd ball while ballsInTray stays 2!)
    const s6 = executeRealFlipperShot(physics, 'right', 53, 180, true, game);
    const e6 = s6.events.find((e) => e.type === 'batcave_ramp_completed');
    const e6mb = s6.events.find((e) => e.type === 'multiball_started' && e.source === 'instant_2_ball');
    expect(e6 && e6.type === 'batcave_ramp_completed' && e6.award === 'INSTANT_2_BALL').toBe(true);
    expect(e6mb).toBeDefined();
    expect(physics.getSnapshot().activeBallCount).toBe(2);
    expect(game.getSnapshot().ballsInTray).toBe(2);
    if (e6?.type === 'batcave_ramp_completed') {
      collectedAwards.push({ award: e6.award, points: e6.points, diverterSide: e6.diverterSide, inlane: s6.inlaneReturnId });
    }

    // Weak Batcave Ramp Rollback: enters ramp partway, stalls under gravity, rolls back cleanly without snagging
    const weakPhysics = new BatmanPhysics(99);
    const bc = BATMAN_TABLE.batcaveRamp.entrySensor;
    weakPhysics.placeBallForTest(bc.x, bc.y + 0.015, 0, -0.38, true);
    let enteredWeak = false;
    let completedWeak = false;
    let peakWeakH = 0;
    for (let f = 0; f < 130; f++) {
      const evts = weakPhysics.step(DT);
      const b = weakPhysics.getSnapshot().balls[0];
      if (b && b.height > peakWeakH) peakWeakH = b.height;
      if (evts.some((e) => e.type === 'batcave_ramp_entered')) enteredWeak = true;
      if (evts.some((e) => e.type === 'batcave_ramp_completed')) completedWeak = true;
    }
    const afterWeak = weakPhysics.getSnapshot().balls[0];
    expect(enteredWeak).toBe(true);
    expect(completedWeak).toBe(false);
    expect(peakWeakH).toBeGreaterThan(0.01);
    expect(afterWeak).toBeDefined();
    expect(afterWeak.layer).toBe('playfield');
    expect(afterWeak.height).toBe(0);
    expect(afterWeak.y).toBeGreaterThan(BATMAN_TABLE.batcaveRamp.fallbackExitY);
    expect(weakPhysics.getWatchdogTriggers()).toHaveLength(0);

    console.log(
      '[AUDIT 2 - BATCAVE RAMP & DIVERTER]',
      JSON.stringify({ collectedAwards, superBumperPoints, weakRollbackPeakH: Number(peakWeakH.toFixed(4)) }),
    );
  });

  // ---------------------------------------------------------------------------
  // 3. Joker Jump Skee-Ball Ramp + Under-Playfield Subway
  // ---------------------------------------------------------------------------
  it('3. Joker Jump Skee-Ball Ramp: REAL right-flipper shots reach Unlit Mouth (500K), Left Eye (2M), Right Eye (2M), and Lit Mouth (4M + Shoot Joker), traverse under-playfield subway (height < 0), and eject safely with 0 SDTM drains', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(42);
    const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_joker'));
    game.selectMachine();

    // Shot A: REAL right-flipper frame 43 -> Unlit Mouth (500K)
    const mouthUnlit = executeRealFlipperShot(physics, 'right', 43, 170, true, game);
    const eUnlit = mouthUnlit.events.find((e) => e.type === 'joker_hole_hit');
    expect(eUnlit && eUnlit.type === 'joker_hole_hit' && eUnlit.hole === 'mouth' && eUnlit.points === 500_000).toBe(true);
    expect(mouthUnlit.sawSubway).toBe(true);
    expect(mouthUnlit.minSubwayHeight).toBeLessThan(-0.02);
    expect(mouthUnlit.events.some((e) => e.type === 'subway_eject')).toBe(true);

    // Shot B: REAL right-flipper frame 44 -> Left Eye (2M)
    const leftEye = executeRealFlipperShot(physics, 'right', 44, 170, true, game);
    const eLeft = leftEye.events.find((e) => e.type === 'joker_hole_hit');
    expect(eLeft && eLeft.type === 'joker_hole_hit' && eLeft.hole === 'leftEye' && eLeft.points === 2_000_000).toBe(true);
    expect(physics.getSnapshot().jokerLeftEyeLit).toBe(true);

    // Shot C: REAL right-flipper frame 45 -> Right Eye (2M) -> lights Mouth!
    const rightEye = executeRealFlipperShot(physics, 'right', 45, 170, true, game);
    const eRight = rightEye.events.find((e) => e.type === 'joker_hole_hit');
    expect(eRight && eRight.type === 'joker_hole_hit' && eRight.hole === 'rightEye' && eRight.points === 2_000_000).toBe(true);
    expect(physics.getSnapshot().jokerRightEyeLit).toBe(true);
    expect(physics.getSnapshot().jokerMouthLit).toBe(true);

    // Verify ZERO upper playfield collisions while ball is inside 'subway' layer
    let upperHitsDuringSubway = 0;
    const mouthLit = executeRealFlipperShot(physics, 'right', 43, 170, true, game);
    const eLit = mouthLit.events.find((e) => e.type === 'joker_hole_hit');
    expect(
      eLit &&
        eLit.type === 'joker_hole_hit' &&
        eLit.hole === 'mouth' &&
        eLit.litMouthPayout &&
        eLit.points === 4_000_000 &&
        eLit.shootJokerStarted,
    ).toBe(true);
    expect(physics.getSnapshot().shootJokerTimerSec).toBeGreaterThan(15);

    // Dedicated subway isolation + 10-seed non-SDTM eject safety verification
    let subwaySdtmDrains = 0;
    let subwaySafeTouches = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const p = new BatmanPhysics(seed * 313);
      p.placeBallForTest(0.158, 0.255, 0, 0.22, true);
      let ejected = false;
      let touchedSafe = false;
      let drained = false;
      for (let f = 0; f < 320; f++) {
        if (f === 43) p.setRightFlipper(true);
        if (f === 53) p.setRightFlipper(false);
        const evts = p.step(DT);
        const b = p.getSnapshot().balls[0];
        if (b?.layer === 'subway') {
          expect(b.height).toBeLessThanOrEqual(0);
          expect(b.visible).toBe(false);
          if (evts.some((e) => e.type === 'bumper_hit' || e.type === 'slingshot_hit' || e.type === 'standup_hit')) {
            upperHitsDuringSubway++;
          }
        }
        if (evts.some((e) => e.type === 'subway_eject')) ejected = true;
        if (ejected && b && b.layer === 'playfield') {
          if (evts.some((e) => e.type === 'slingshot_hit' || e.type === 'standup_hit')) touchedSafe = true;
          if (b.y > 0.34 && (b.x < -0.055 || b.x > 0.006)) touchedSafe = true;
        }
        if (evts.some((e) => e.type === 'ball_drained')) {
          drained = true;
          break;
        }
      }
      expect(ejected).toBe(true);
      if (touchedSafe) subwaySafeTouches++;
      if (drained && !touchedSafe) subwaySdtmDrains++;
      expect(p.getWatchdogTriggers()).toHaveLength(0);
    }

    expect(upperHitsDuringSubway).toBe(0);
    expect(subwaySafeTouches).toBe(10);
    expect(subwaySdtmDrains).toBe(0);

    // Weak Joker ramp rollback verification
    const weakJk = new BatmanPhysics(77);
    const jk = BATMAN_TABLE.jokerRamp.entrySensor;
    weakJk.placeBallForTest(jk.x, jk.y + 0.015, 0, -0.36, true);
    let enteredWeakJk = false;
    let holeHitWeakJk = false;
    for (let f = 0; f < 130; f++) {
      const evts = weakJk.step(DT);
      if (evts.some((e) => e.type === 'joker_ramp_entered')) enteredWeakJk = true;
      if (evts.some((e) => e.type === 'joker_hole_hit')) holeHitWeakJk = true;
    }
    expect(enteredWeakJk).toBe(true);
    expect(holeHitWeakJk).toBe(false);
    expect(weakJk.getSnapshot().balls[0]?.layer).toBe('playfield');
    expect(weakJk.getSnapshot().balls[0]?.height).toBe(0);

    console.log(
      '[AUDIT 3 - JOKER JUMP & SUBWAY]',
      JSON.stringify({
        mouthUnlitPts: 500_000,
        leftEyePts: 2_000_000,
        rightEyePts: 2_000_000,
        mouthLitPts: 4_000_000,
        minSubwayHeight: Number(mouthUnlit.minSubwayHeight.toFixed(4)),
        upperHitsDuringSubway,
        subwaySafeTouches,
        subwaySdtmDrains,
      }),
    );
  });

  // ---------------------------------------------------------------------------
  // 4. Flugelheim Museum Drop Wall & 2-to-3 Ball Multiball + Tray Integrity + Soft-Lock Safety
  // ---------------------------------------------------------------------------
  it('4. Flugelheim Museum: REAL left-flipper cross-table shots spell B-A-T-M-A-N, lower drop wall, lock balls for 2-Ball -> 3-Ball Museum Multiball + Batcave Jackpot -> Victory Lap, preserve 3-ball tray count, and prevent vault soft-locks', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(42);
    const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_museum'));
    game.selectMachine();
    expect(game.getSnapshot().currentBallNumber).toBe(1);
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // 4a. Spell B-A-T-M-A-N purely via REAL left-flipper cross-table shots!
    let realShotsUsed = 0;
    let wallDroppedEvent = false;
    let started2Ball = false;
    while (!physics.getSnapshot().museumWallDown && realShotsUsed < 10) {
      realShotsUsed++;
      const res = executeRealFlipperShot(physics, 'left', 49, 85, true, game);
      if (res.events.some((e) => e.type === 'museum_wall_dropped')) {
        wallDroppedEvent = true;
      }
      if (res.events.some((e) => e.type === 'multiball_started' && e.stage === 'two_ball')) {
        started2Ball = true;
      }
    }
    expect(wallDroppedEvent).toBe(true);
    expect(physics.getSnapshot().batmanLettersLit).toBe(6);
    expect(physics.getSnapshot().museumWallDown).toBe(true);
    // Let drop wall animate down cleanly
    for (let f = 0; f < 15; f++) physics.step(DT);
    expect(physics.getSnapshot().museumWallDropAmount).toBeGreaterThan(0.95);

    // 4b. Stage 1: REAL left-flipper shot directly into open Museum vault -> 2-Ball Multiball!
    if (!started2Ball) {
      const stage1 = executeRealFlipperShot(physics, 'left', 49, 120, true, game);
      expect(stage1.events.some((e) => e.type === 'museum_lock_staged' && e.lockCount === 1)).toBe(true);
      if (stage1.events.some((e) => e.type === 'multiball_started' && e.stage === 'two_ball')) {
        started2Ball = true;
      }
    }
    expect(started2Ball).toBe(true);
    expect(physics.getSnapshot().multiballStage).toBe('two_ball');
    expect(physics.getSnapshot().activeBallCount).toBe(2);
    // Apron tray MUST remain 2 spare balls during Ball 1 multiball!
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // 4c. Stage 2: Lock BOTH balls during 2-Ball Multiball via REAL left-flipper shots -> 3-Ball Museum Multiball!
    // Lock Ball #1 inside Museum via real left-flipper shot (while keeping 2nd ball safely cradled on right flipper)
    physics.removeAllBalls();
    physics.placeBallForTest(-0.207, 0.255, 0, 0.22, false);
    // Park Ball #2 high in the right inlane so it stays alive while Ball #1 shoots into Museum
    const lock1Evts: BatmanPhysicsEvent[] = [];
    for (let f = 0; f < 95; f++) {
      if (f === 49) physics.setLeftFlipper(true);
      if (f === 59) physics.setLeftFlipper(false);
      if (f === 60) {
        // Feed Ball #2 down left inlane for consecutive real left-flipper lock shot!
        physics.placeBallForTest(-0.207, 0.255, 0, 0.22, false);
      }
      lock1Evts.push(...game.update(DT));
    }
    expect(physics.getSnapshot().museumLockedCount).toBe(1);

    // Now snap Left Flipper for Ball #2 to lock into open Museum -> triggers 3-Ball Museum Multiball!
    let started3Ball = false;
    for (let f = 0; f < 130; f++) {
      // Ball #2 was spawned at f=60 (35 frames already elapsed -> flip at 49-35 = 14!)
      if (f === 14) physics.setLeftFlipper(true);
      if (f === 24) physics.setLeftFlipper(false);
      const evts = game.update(DT);
      if (evts.some((e) => e.type === 'multiball_started' && e.stage === 'three_ball')) {
        started3Ball = true;
      }
    }
    physics.releaseAllInputs();
    expect(started3Ball).toBe(true);
    expect(physics.getSnapshot().multiballStage).toBe('three_ball');
    expect(physics.getSnapshot().museumJackpotLit).toBe(true);
    expect(physics.getSnapshot().activeBallCount).toBe(3);
    expect(game.getSnapshot().ballsInTray).toBe(2);

    // 4d. REAL right-flipper Batcave shot during 3-Ball Multiball collects MUSEUM_JACKPOT -> lights VICTORY_LAP!
    // Keep 2 other active balls in upper top lanes so the 3rd ball gets an unobstructed flush right-inlane feed
    physics.placeBallForTest(-0.065, -0.44, 0, 0.1, true);
    physics.placeBallForTest(0.055, -0.44, 0, 0.1, false);
    const jkShot = executeRealFlipperShot(physics, 'right', 53, 110, false, game);
    const jackpotEvt = jkShot.events.find(
      (e) => e.type === 'batcave_ramp_completed' && e.award === 'MUSEUM_JACKPOT',
    );
    expect(jackpotEvt).toBeDefined();
    expect(physics.getSnapshot().victoryLapLit).toBe(true);

    // Consecutive REAL right-flipper Batcave shot collects VICTORY_LAP!
    physics.placeBallForTest(-0.065, -0.44, 0, 0.1, true);
    physics.placeBallForTest(0.055, -0.44, 0, 0.1, false);
    const vlShot = executeRealFlipperShot(physics, 'right', 53, 110, false, game);
    const victoryEvt = vlShot.events.find(
      (e) => e.type === 'batcave_ramp_completed' && e.award === 'VICTORY_LAP',
    );
    expect(victoryEvt).toBeDefined();

    // 4e. Verify ballsInTray ONLY decrements when ALL active balls drain and Ball 2 serves!
    // Drain all active balls cleanly
    physics.removeAllBalls();
    physics.placeBallForTest(-0.025, 0.49, 0, 0.9, true);
    for (let f = 0; f < 20; f++) game.update(DT);
    expect(game.getSnapshot().machineState).toBe('BALL_SERVE_DELAY');
    expect(game.getSnapshot().ballsInTray).toBe(2); // still 2 until serve delay finishes!
    for (let f = 0; f < 65; f++) game.update(DT);
    expect(game.getSnapshot().machineState).toBe('PLAYING');
    expect(game.getSnapshot().currentBallNumber).toBe(2);
    expect(game.getSnapshot().ballsInTray).toBe(1);

    // 4f. Soft-lock protection: ball locked in Museum vault during 2-Ball + free ball drains -> vault ejects locked ball safely!
    const safePhysics = new BatmanPhysics(888);
    const safeGame = new BatmanGameStateMachine(
      safePhysics,
      new HighScoreStore(new MemoryStorage(), 'audit_softlock'),
    );
    safeGame.selectMachine();
    safePhysics.forceMuseumOpenForTest();
    // Trigger 2-Ball Multiball
    executeRealFlipperShot(safePhysics, 'left', 49, 110, true, safeGame);
    expect(safePhysics.getSnapshot().multiballStage).toBe('two_ball');

    // Lock Ball #1 indefinitely in vault, then immediately drain Ball #2
    const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
    safePhysics.placeBallForTest(lock.x, lock.y, 0, -0.25, true);
    safePhysics.placeBallForTest(-0.025, 0.48, 0, 1.0, false);
    for (let f = 0; f < 6; f++) safeGame.update(DT);
    // Free ball drains -> vault safety MUST keep wall down until locked ball ejects, and NOT end Ball 1!
    let ejectedFromVault = false;
    let wallClosedBeforeEject = false;
    for (let f = 0; f < 60; f++) {
      safeGame.update(DT);
      const snap = safePhysics.getSnapshot();
      if (snap.museumLockedCount > 0 && !snap.museumWallDown) {
        wallClosedBeforeEject = true;
      }
      if (snap.museumLockedCount === 0 && snap.balls.length === 1 && snap.balls[0].layer === 'playfield') {
        ejectedFromVault = true;
      }
    }
    expect(wallClosedBeforeEject).toBe(false);
    expect(ejectedFromVault).toBe(true);
    expect(safeGame.getSnapshot().currentBallNumber).toBe(1);
    expect(safeGame.getSnapshot().ballsInTray).toBe(2);
    expect(safePhysics.getWatchdogTriggers()).toHaveLength(0);

    // 4g. Regression check: INSTANT_2_BALL ending while Museum wall is UP must NOT slam wall up later when B-A-T-M-A-N completes
    const regPhysics = new BatmanPhysics(123);
    const bc = BATMAN_TABLE.batcaveRamp.entrySensor;
    // Advance through all 6 ramp values to trigger INSTANT_2_BALL while museumWallDown === false
    for (let i = 0; i < 6; i++) {
      regPhysics.placeBallForTest(bc.x, bc.y + 0.012, 0, -1.7, true);
      for (let f = 0; f < 70; f++) regPhysics.step(DT);
      if (i === 3) {
        for (let f = 0; f < 19 * 60; f++) regPhysics.step(DT);
      }
    }
    expect(regPhysics.getSnapshot().multiballStage).toBe('two_ball');
    expect(regPhysics.getSnapshot().museumWallDown).toBe(false);
    // Drain 1 of the 2 balls -> ends multiball while museum wall is still UP
    regPhysics.placeBallForTest(-0.025, 0.49, 0, 1.0, false);
    for (let f = 0; f < 25; f++) regPhysics.step(DT);
    // Now spell B-A-T-M-A-N -> Museum wall MUST stay DOWN!
    const dw = BATMAN_TABLE.flugelheimMuseum.dropWall;
    for (let hit = 0; hit < 6; hit++) {
      regPhysics.placeBallForTest(dw.x - 0.025, dw.y + 0.045, 0.75, -1.35, true);
      for (let f = 0; f < 25; f++) regPhysics.step(DT);
    }
    // Step 1 full second away from wall -> wall must STAY down!
    regPhysics.placeBallForTest(-0.1, 0.1, 0, 0, true);
    for (let f = 0; f < 60; f++) regPhysics.step(DT);
    expect(regPhysics.getSnapshot().museumWallDown).toBe(true);
    expect(regPhysics.getSnapshot().batmanLettersLit).toBe(6);

    console.log(
      '[AUDIT 4 - FLUGELHEIM MUSEUM & MULTIBALL]',
      JSON.stringify({
        realShotsToSpellBatman: realShotsUsed,
        started3Ball,
        jackpotAwarded: Boolean(jackpotEvt),
        victoryLapAwarded: Boolean(victoryEvt),
        softLockVaultEjectedCleanly: ejectedFromVault,
      }),
    );
  });

  // ---------------------------------------------------------------------------
  // 5. Top 3 Rollover Lanes + Flipper Lane Cycling + End-of-Ball Bonus × Multiplier
  // ---------------------------------------------------------------------------
  it('5. Top 3 Rollover Lanes: Left/Right flippers cycle lit lanes, completing 3 lanes advances Bonus Multiplier 1x -> 2x -> 4x -> 6x, and End-of-Ball Bonus × Multiplier is awarded on drain', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(1991);
    const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_lanes'));
    game.selectMachine();

    // Light lane 1 -> shift Right -> lane 2 -> shift Right -> lane 3 -> shift Left -> lane 2
    physics.placeBallForTest(BATMAN_TABLE.rolloverLanes[0].x, BATMAN_TABLE.rolloverLanes[0].y, 0, 0.25, true);
    game.update(DT);
    expect(physics.getSnapshot().rolloverLit).toMatchObject({
      top_lane_1: true,
      top_lane_2: false,
      top_lane_3: false,
    });

    physics.setRightFlipper(true);
    physics.setRightFlipper(false);
    expect(physics.getSnapshot().rolloverLit).toMatchObject({
      top_lane_1: false,
      top_lane_2: true,
      top_lane_3: false,
    });

    physics.setRightFlipper(true);
    physics.setRightFlipper(false);
    expect(physics.getSnapshot().rolloverLit).toMatchObject({
      top_lane_1: false,
      top_lane_2: false,
      top_lane_3: true,
    });

    physics.setLeftFlipper(true);
    physics.setLeftFlipper(false);
    expect(physics.getSnapshot().rolloverLit).toMatchObject({
      top_lane_1: false,
      top_lane_2: true,
      top_lane_3: false,
    });

    // Complete all 3 top lanes 3 times to advance 1x -> 2x -> 4x -> 6x
    const observedMultipliers: number[] = [];
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 3; i++) {
        physics.placeBallForTest(BATMAN_TABLE.rolloverLanes[i].x, BATMAN_TABLE.rolloverLanes[i].y, 0, 0.25, true);
        const evts = game.update(DT);
        const cleared = evts.find((e) => e.type === 'top_lanes_cleared');
        if (cleared?.type === 'top_lanes_cleared') {
          observedMultipliers.push(cleared.bonusMultiplier);
        }
      }
      // Wait for 0.7s reset timer so lanes clear cleanly before next round
      physics.placeBallForTest(-0.1, 0.0, 0, 0, true);
      for (let f = 0; f < 50; f++) game.update(DT);
    }

    expect(observedMultipliers).toEqual([2, 4, 6]);
    expect(physics.getSnapshot().bonusMultiplier).toBe(6);

    // Trigger final ball drain and verify exact End-of-Ball Bonus * 6x added to score!
    const scoreBeforeDrain = game.getSnapshot().score;
    const expectedEndBonus = physics.getSnapshot().endOfBallBaseBonus * physics.getSnapshot().bonusMultiplier;
    expect(expectedEndBonus).toBeGreaterThan(0);

    physics.placeBallForTest(-0.025, 0.495, 0, 1.0, true);
    for (let f = 0; f < 15; f++) game.update(DT);
    expect(game.getSnapshot().machineState).toBe('BALL_SERVE_DELAY');
    expect(game.getSnapshot().score).toBe(scoreBeforeDrain + expectedEndBonus);

    console.log(
      '[AUDIT 5 - TOP LANES & BONUS MULTIPLIER]',
      JSON.stringify({ observedMultipliers, expectedEndBonus }),
    );
  });

  // ---------------------------------------------------------------------------
  // 6. Left Mystery Scoop & Young/Old Jack Standup Banks
  // ---------------------------------------------------------------------------
  it('6. Left Mystery Scoop & Young/Old Jack Standups: REAL flipper hits award all 4 Mystery awards with safe non-SDTM ejection and complete Young Jack (1M) & Old Jack (2M) standup banks', () => {
    const storage = new MemoryStorage();
    const physics = new BatmanPhysics(42);
    const game = new BatmanGameStateMachine(physics, new HighScoreStore(storage, 'audit_mystery'));
    game.selectMachine();

    // 6a. Enter Left Mystery Scoop via REAL right-flipper shot (frame 47) & cycle all 4 Mystery Awards!
    const mysteryAwards: string[] = [];

    // Award 0: MYSTERY_SCORE (+750K) via REAL right-flipper shot!
    const m0 = executeRealFlipperShot(physics, 'right', 47, 130, true, game);
    const a0 = m0.events.find((e) => e.type === 'mystery_award');
    expect(a0 && a0.type === 'mystery_award' && a0.award === 'MYSTERY_SCORE' && a0.points === 750_000).toBe(true);
    if (a0?.type === 'mystery_award') mysteryAwards.push(a0.award);

    // Award 1: DOUBLE_SCORE (doubles current score within cap!)
    const scoreBeforeDouble = game.getSnapshot().score;
    const m1 = executeRealFlipperShot(physics, 'right', 47, 130, true, game);
    const a1 = m1.events.find((e) => e.type === 'mystery_award');
    expect(a1 && a1.type === 'mystery_award' && a1.award === 'DOUBLE_SCORE' && a1.doubleScore).toBe(true);
    expect(game.getSnapshot().score).toBeGreaterThanOrEqual(scoreBeforeDouble * 2);
    if (a1?.type === 'mystery_award') mysteryAwards.push(a1.award);

    // Award 2: SPOT_RAMP_VALUE (advances currentRampValue!)
    const rampValBefore = physics.getSnapshot().currentRampValue;
    const m2 = executeRealFlipperShot(physics, 'right', 47, 130, true, game);
    const a2 = m2.events.find((e) => e.type === 'mystery_award');
    expect(a2 && a2.type === 'mystery_award' && a2.award === 'SPOT_RAMP_VALUE').toBe(true);
    expect(physics.getSnapshot().currentRampValue).not.toBe(rampValBefore);
    if (a2?.type === 'mystery_award') mysteryAwards.push(a2.award);

    // Award 3: SPOT_BATMAN (spots 2 letters toward B-A-T-M-A-N!)
    const lettersBefore = physics.getSnapshot().batmanLettersLit;
    const m3 = executeRealFlipperShot(physics, 'right', 47, 130, true, game);
    const a3 = m3.events.find((e) => e.type === 'mystery_award');
    expect(a3 && a3.type === 'mystery_award' && a3.award === 'SPOT_BATMAN').toBe(true);
    expect(physics.getSnapshot().batmanLettersLit).toBe(lettersBefore + 2);
    if (a3?.type === 'mystery_award') mysteryAwards.push(a3.award);

    // Verify holdSec (~0.55s) and safe non-SDTM ejection across 10 seeds
    let mysterySdtm = 0;
    let mysterySafe = 0;
    let observedHoldFrames = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const p = new BatmanPhysics(seed * 107);
      const scoop = BATMAN_TABLE.mysteryScoop;
      p.placeBallForTest(scoop.x, scoop.y, 0, 0.1, true);
      let holdFrames = 0;
      let ejected = false;
      let touchedSafe = false;
      let drained = false;
      for (let f = 0; f < 220; f++) {
        const evts = p.step(DT);
        const b = p.getSnapshot().balls[0];
        if (b?.layer === 'mystery_hold') holdFrames++;
        else if (holdFrames > 0) ejected = true;
        if (ejected && b) {
          if (evts.some((e) => e.type === 'slingshot_hit' || e.type === 'standup_hit')) touchedSafe = true;
          if (b.y > 0.34 && (b.x < -0.055 || b.x > 0.006)) touchedSafe = true;
        }
        if (evts.some((e) => e.type === 'ball_drained')) {
          drained = true;
          break;
        }
      }
      if (seed === 1) observedHoldFrames = holdFrames;
      if (touchedSafe) mysterySafe++;
      if (drained && !touchedSafe) mysterySdtm++;
      expect(p.getWatchdogTriggers()).toHaveLength(0);
    }
    expect(observedHoldFrames).toBeGreaterThanOrEqual(30); // ~0.55s = 33 frames
    expect(mysterySafe).toBe(10);
    expect(mysterySdtm).toBe(0);

    // 6b. Young Jack (1M) & Old Jack (2M) standup bank completion + reset + real flipper hits
    // Confirm real flipper shots hit both standup banks directly
    const realOldJack = executeRealFlipperShot(physics, 'left', 39, 140, true, game);
    expect(realOldJack.events.some((e) => e.type === 'standup_hit' && e.bankId === 'old_jack')).toBe(true);
    const realYoungJack = executeRealFlipperShot(physics, 'right', 39, 140, true, game);
    expect(realYoungJack.events.some((e) => e.type === 'standup_hit' && e.bankId === 'young_jack')).toBe(true);

    // Verify full completion bonus + reset for both banks
    const bankPhysics = new BatmanPhysics(505);
    const bankGame = new BatmanGameStateMachine(
      bankPhysics,
      new HighScoreStore(new MemoryStorage(), 'audit_banks'),
    );
    bankGame.selectMachine();

    const bankClears: Array<{ bankId: string; points: number }> = [];
    for (const bank of BATMAN_TABLE.standupBanks) {
      for (const target of bank.targets) {
        const approachX = target.x < 0 ? target.x + 0.036 : target.x - 0.036;
        const approachVx = target.x < 0 ? -1.1 : 1.1;
        bankPhysics.placeBallForTest(approachX, target.y, approachVx, 0, true);
        let hitThisTarget = false;
        for (let f = 0; f < 14; f++) {
          const evts = bankGame.update(DT);
          for (const e of evts) {
            if (e.type === 'standup_hit' && e.id === target.id) {
              hitThisTarget = true;
            }
            if (e.type === 'standup_bank_cleared' && e.bankId === bank.id) {
              bankClears.push({ bankId: e.bankId, points: e.points });
            }
          }
          if (hitThisTarget) break;
        }
        expect(hitThisTarget).toBe(true);
      }
      // All targets in bank must reset to unlit after completion bonus
      expect(bank.targets.every((t) => bankPhysics.getSnapshot().standupLit[t.id] === false)).toBe(true);
    }

    expect(bankClears).toEqual([
      { bankId: 'young_jack', points: 1_000_000 },
      { bankId: 'old_jack', points: 2_000_000 },
    ]);

    console.log(
      '[AUDIT 6 - MYSTERY SCOOP & STANDUP BANKS]',
      JSON.stringify({ mysteryAwards, observedHoldFrames, mysterySafe, mysterySdtm, bankClears }),
    );
  });

  // ---------------------------------------------------------------------------
  // 7. Smooth Cradling & Fair Left/Right Inlane-to-Flipper Feeds
  // ---------------------------------------------------------------------------
  it('7. Cradling & Inlane Feeds: traps smoothly with low bounce on BOTH raised flippers and feeds fairly from both flush inlanes', () => {
    // Cradle on Left Flipper AND Right Flipper
    for (const side of ['left', 'right'] as const) {
      const physics = new BatmanPhysics(303);
      if (side === 'left') physics.setLeftFlipper(true);
      else physics.setRightFlipper(true);
      for (let f = 0; f < 10; f++) physics.step(DT);

      const inlaneX = side === 'left' ? -0.207 : 0.158;
      physics.placeBallForTest(inlaneX, 0.27, 0, 0.32, true);
      for (let f = 0; f < 100; f++) physics.step(DT);

      const b = physics.getSnapshot().balls[0];
      expect(b).toBeDefined();
      expect(Math.hypot(b.vx, b.vy)).toBeLessThan(0.22);
      expect(b.y).toBeGreaterThan(0.32);
      expect(b.y).toBeLessThan(0.43);
      expect(physics.getWatchdogTriggers()).toHaveLength(0);
    }

    // Fair flush inlane-to-flipper roll (resting flipper guides ball smoothly across entire blade without hopping!)
    for (const side of ['left', 'right'] as const) {
      const physics = new BatmanPhysics(404);
      const inlaneX = side === 'left' ? -0.207 : 0.158;
      physics.placeBallForTest(inlaneX, 0.255, 0, 0.22, true);
      let crossedInlaneSensor = false;
      let reachedFlipperBlade = false;
      for (let f = 0; f < 65; f++) {
        const evts = physics.step(DT);
        if (evts.some((e) => e.type === 'rollover_hit' && e.group === 'inlane')) {
          crossedInlaneSensor = true;
        }
        const b = physics.getSnapshot().balls[0];
        if (b && b.y > 0.37 && b.y < 0.42) {
          if (side === 'left' && b.x > -0.14 && b.x < -0.05) reachedFlipperBlade = true;
          if (side === 'right' && b.x > 0.0 && b.x < 0.09) reachedFlipperBlade = true;
        }
      }
      expect(crossedInlaneSensor).toBe(true);
      expect(reachedFlipperBlade).toBe(true);
      expect(physics.getWatchdogTriggers()).toHaveLength(0);
    }
  });
});
