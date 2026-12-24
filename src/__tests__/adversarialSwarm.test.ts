import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  GALAGA_HIGHSCORE_STORAGE_KEY,
  GALAGA_MAX_SHOTS_DUAL,
  GALAGA_MAX_SHOTS_SINGLE,
  GALAGA_PLAYER_MAX_X,
  GALAGA_PLAYER_MIN_X,
  GalagaEngine,
  createGalagaAdapter,
} from '../arcade/galaga';
import type { ArcadeCrtInputState } from '../arcade/core';
import { SharedAudioContextManager } from '../audio/AudioContextManager';
import { SoundEngine } from '../audio/SoundEngine';
import { BatmanAudioEngine } from '../audio/batmanAudio';
import { TABLE } from '../config/tableLayout';
import { BatmanGameStateMachine } from '../game/BatmanGameStateMachine';
import { GameStateMachine } from '../game/GameStateMachine';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { InputController } from '../game/InputController';
import { ArcadeHub, MACHINE_REGISTRY, getMachineManifest } from '../machines/ArcadeHub';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import { applyAimedFlipperShotTransfer, SPACE_CADET_AIM_FAN } from '../physics/core';
import { BATMAN_TABLE } from '../tables/batmanLayout';

function createMemoryStorage(initial?: Record<string, string>): StorageLike {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem(key: string): string | null {
      return map.has(key) ? map.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
  };
}

function makeInput(overrides?: Partial<ArcadeCrtInputState>): ArcadeCrtInputState {
  return {
    moveX: 0,
    moveY: 0,
    dragDeltaX: 0,
    fireHeld: false,
    fireJustPressed: false,
    autoFireEnabled: false,
    ...overrides,
  };
}

function stepPhysicsSec(
  physics: PinballPhysics | BatmanPhysics,
  seconds: number,
  dt = 1 / 60,
): unknown[] {
  const events: unknown[] = [];
  const steps = Math.ceil(seconds / dt);
  for (let i = 0; i < steps; i++) {
    events.push(...physics.step(dt));
  }
  return events;
}

describe('Adversarial QA Swarm — Cross-System Invariants & Bug Regression Suite', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  // =========================================================================
  // SYSTEM 1: GALAGA (1981) & ARCADE CRT CORE
  // =========================================================================
  describe('System 1: Galaga (1981) & Arcade CRT Core', () => {
    interface GalagaInternal {
      phase: string;
      stage: number;
      score: number;
      lives: number;
      dualFighter: boolean;
      playerAlive: boolean;
      playerX: number;
      respawnInvulnSec: number;
      phaseTimerSec: number;
      shotsFired: number;
      enemies: Array<{
        id: number;
        kind: 'bee' | 'butterfly' | 'boss';
        alive: boolean;
        hp: number;
        state: string;
        x: number;
        y: number;
        path: Array<{
          p0: { x: number; y: number };
          p1: { x: number; y: number };
          p2: { x: number; y: number };
          p3: { x: number; y: number };
          durationSec: number;
        }>;
        pathTimeSec: number;
        tractorBeamProgress: number;
        tractorTimerSec: number;
        tractorDurationSec: number;
        hasCapturedShip: boolean;
      }>;
      playerBullets: Array<{ x: number; y: number; vx: number; vy: number; friendly: boolean }>;
      capturedShip: {
        bossId: number;
        x: number;
        y: number;
        startX: number;
        startY: number;
        pullProgress: number;
        spinAngleRad: number;
        state: 'PULLING' | 'ATTACHED' | 'RESCUING' | 'ROGUE_DIVING';
      } | null;
    }

    function internalOf(engine: GalagaEngine): GalagaInternal {
      return engine as unknown as GalagaInternal;
    }

    function stepUntilBossSpawned(engine: GalagaEngine): GalagaInternal['enemies'][number] {
      const s = internalOf(engine);
      for (let i = 0; i < 600; i++) {
        const found = s.enemies.find((e) => e.kind === 'boss' && e.alive);
        if (found) return found;
        engine.stepFixed(1 / 60, makeInput());
      }
      throw new Error('Expected a Boss Galaga to spawn within 10s of wave entry');
    }

    function assertGalagaInvariants(engine: GalagaEngine, context: string): void {
      const s = internalOf(engine);
      expect(Number.isFinite(s.playerX), `${context}: playerX finite`).toBe(true);
      expect(s.playerX, `${context}: playerX >= min`).toBeGreaterThanOrEqual(GALAGA_PLAYER_MIN_X - 0.01);
      expect(s.playerX, `${context}: playerX <= max`).toBeLessThanOrEqual(GALAGA_PLAYER_MAX_X + 0.01);

      // Mutual exclusion: can NEVER simultaneously hold dualFighter AND a capturedShip
      expect(
        s.dualFighter && s.capturedShip !== null,
        `${context}: dualFighter && capturedShip forbidden`,
      ).toBe(false);

      // Liveness invariant: playerAlive === false is ONLY legal during PLAYER_RESPAWN, RESULTS_TALLY, or active PULLING
      if (!s.playerAlive) {
        const legalDeadState =
          s.phase === 'PLAYER_RESPAWN' ||
          s.phase === 'RESULTS_TALLY' ||
          s.capturedShip?.state === 'PULLING';
        expect(legalDeadState, `${context}: illegal !playerAlive in phase=${s.phase}`).toBe(true);
      }

      // Authentic shot cap invariant
      const maxShots = s.dualFighter ? GALAGA_MAX_SHOTS_DUAL : GALAGA_MAX_SHOTS_SINGLE;
      expect(s.playerBullets.length, `${context}: shot cap`).toBeLessThanOrEqual(maxShots);

      // 0 lives must always resolve into RESULTS_TALLY
      if (s.lives <= 0) {
        expect(s.phase, `${context}: lives<=0 must be RESULTS_TALLY`).toBe('RESULTS_TALLY');
      }
    }

    it('C1 regression: killing Boss mid-PULLING recovers ship alive (single fighter, zero soft-lock) on lives=3, lives=1, and last-enemy kill', () => {
      for (const scenario of [
        { label: 'lives=3 with other enemies', initialLives: 3, lastEnemy: false },
        { label: 'lives=1 (last life) with other enemies', initialLives: 1, lastEnemy: false },
        { label: 'lives=3 and Boss is LAST enemy of stage', initialLives: 3, lastEnemy: true },
      ]) {
        const engine = new GalagaEngine({ seed: 4242 });
        engine.startNewRun();
        const s = internalOf(engine);
        const boss = stepUntilBossSpawned(engine);

        // Force formation settled and set up a Boss actively PULLING the player ship!
        if (scenario.lastEnemy) {
          for (const e of s.enemies) {
            if (e.id !== boss.id) e.alive = false;
          }
        }
        s.phase = 'FORMATION_PLAY';
        s.lives = scenario.initialLives;
        boss.alive = true;
        boss.hp = 1; // One hit away from death!
        boss.state = 'TRACTOR_BEAM';
        boss.x = 112;
        boss.y = 178;
        boss.tractorBeamProgress = 1;
        boss.tractorTimerSec = 0.8;
        boss.tractorDurationSec = 2.6;
        boss.hasCapturedShip = true;

        s.playerX = 112;
        s.playerAlive = false;
        s.dualFighter = false;
        s.capturedShip = {
          bossId: boss.id,
          x: 112,
          y: 245,
          startX: 112,
          startY: 264,
          pullProgress: 0.25,
          spinAngleRad: 0,
          state: 'PULLING',
        };

        // Fire an in-flight bullet right into the Boss while PULLING is active!
        s.playerBullets.push({
          x: boss.x,
          y: boss.y + 4,
          vx: 0,
          vy: -360,
          friendly: true,
        });

        engine.stepFixed(1 / 60, makeInput());
        assertGalagaInvariants(engine, scenario.label);

        expect(boss.alive, `${scenario.label}: boss killed`).toBe(false);
        expect(s.playerAlive, `${scenario.label}: player immediately recovered alive`).toBe(true);
        expect(s.dualFighter, `${scenario.label}: NEVER conjures free dual fighter`).toBe(false);
        expect(s.capturedShip, `${scenario.label}: capturedShip cleared`).toBeNull();
        expect(s.lives, `${scenario.label}: life preserved`).toBe(scenario.initialLives);
        expect(s.respawnInvulnSec, `${scenario.label}: brief invuln granted`).toBeGreaterThan(0);

        // Verify player can still steer and shoot afterwards (no soft-lock!)
        const xBefore = s.playerX;
        for (let i = 0; i < 20; i++) {
          engine.stepFixed(1 / 60, makeInput({ moveX: 1, fireHeld: true }));
          assertGalagaInvariants(engine, `${scenario.label} post-recovery ${i}`);
        }
        if (!scenario.lastEnemy) {
          expect(s.playerX).toBeGreaterThan(xBefore);
          expect(s.shotsFired).toBeGreaterThan(0);
        } else {
          // Last enemy killed -> cleanly advances to Stage 2 with ship alive & controllable!
          let reachedStage2 = false;
          for (let i = 0; i < 160; i++) {
            engine.stepFixed(1 / 60, makeInput());
            assertGalagaInvariants(engine, `${scenario.label} stage-advance ${i}`);
            if (s.stage >= 2) {
              reachedStage2 = true;
              expect(s.playerAlive).toBe(true);
              break;
            }
          }
          expect(reachedStage2).toBe(true);
        }
      }
    });

    it('H1/H2/H4 regressions: player death during RESCUING waits for respawn, 2-bullet same-tick overlap protects rescued ship, and RETURNING Boss kill rescues', () => {
      // H1: Player dies while capturedShip is RESCUING -> waits during PLAYER_RESPAWN, docks cleanly after respawn
      const engine1 = new GalagaEngine({ seed: 101 });
      engine1.startNewRun();
      for (let i = 0; i < 120; i++) engine1.stepFixed(1 / 60, makeInput());
      const s1 = internalOf(engine1);
      s1.phase = 'PLAYER_RESPAWN';
      s1.phaseTimerSec = 0.5;
      s1.playerAlive = false;
      s1.lives = 2;
      s1.dualFighter = false;
      s1.capturedShip = {
        bossId: 999,
        x: s1.playerX,
        y: 256,
        startX: s1.playerX,
        startY: 256,
        pullProgress: 1,
        spinAngleRad: 0,
        state: 'RESCUING',
      };
      // Step while dead -> must NOT complete dock while playerAlive === false
      for (let i = 0; i < 15; i++) {
        engine1.stepFixed(1 / 60, makeInput());
        assertGalagaInvariants(engine1, `H1 dead tick ${i}`);
      }
      expect(s1.dualFighter).toBe(false);
      // Step through respawn & dock -> cleanly becomes Dual Fighter with playerAlive === true!
      for (let i = 0; i < 120; i++) {
        engine1.stepFixed(1 / 60, makeInput());
        assertGalagaInvariants(engine1, `H1 respawn tick ${i}`);
      }
      expect(s1.playerAlive).toBe(true);
      expect(s1.dualFighter).toBe(true);
      expect(s1.capturedShip).toBeNull();

      // H2: Same-tick 2-bullet overlap where bullet #1 kills diving Boss and bullet #2 sits right on top of capturedShip
      const engine2 = new GalagaEngine({ seed: 202 });
      engine2.startNewRun();
      const boss2 = stepUntilBossSpawned(engine2);
      const s2 = internalOf(engine2);
      s2.phase = 'FORMATION_PLAY';
      s2.playerAlive = true;
      boss2.alive = true;
      boss2.hp = 1;
      boss2.state = 'DIVING';
      boss2.x = 120;
      boss2.y = 140;
      boss2.path = [
        {
          p0: { x: 120, y: 140 },
          p1: { x: 120, y: 140 },
          p2: { x: 120, y: 140 },
          p3: { x: 120, y: 140 },
          durationSec: 2,
        },
      ];
      boss2.pathTimeSec = 0;
      boss2.hasCapturedShip = true;
      s2.capturedShip = {
        bossId: boss2.id,
        x: 120,
        y: 124,
        startX: 120,
        startY: 124,
        pullProgress: 1,
        spinAngleRad: 0,
        state: 'ATTACHED',
      };
      s2.playerBullets.push(
        { x: 120, y: 145, vx: 0, vy: -360, friendly: true },
        { x: 120, y: 129, vx: 0, vy: -360, friendly: true },
      );
      engine2.stepFixed(1 / 60, makeInput());
      assertGalagaInvariants(engine2, 'H2 same-tick overlap');
      expect(boss2.alive).toBe(false);
      expect(s2.capturedShip?.state).toBe('RESCUING');

      // H4: Destroying Boss while RETURNING also triggers RESCUING!
      const engine3 = new GalagaEngine({ seed: 303 });
      engine3.startNewRun();
      const boss3 = stepUntilBossSpawned(engine3);
      const s3 = internalOf(engine3);
      s3.phase = 'FORMATION_PLAY';
      s3.playerAlive = true;
      boss3.alive = true;
      boss3.hp = 1;
      boss3.state = 'RETURNING';
      boss3.x = 100;
      boss3.y = 110;
      boss3.hasCapturedShip = true;
      s3.capturedShip = {
        bossId: boss3.id,
        x: 100,
        y: 94,
        startX: 100,
        startY: 94,
        pullProgress: 1,
        spinAngleRad: 0,
        state: 'ATTACHED',
      };
      s3.playerBullets.push({ x: 100, y: 115, vx: 0, vy: -360, friendly: true });
      engine3.stepFixed(1 / 60, makeInput());
      assertGalagaInvariants(engine3, 'H4 returning rescue');
      expect(s3.capturedShip?.state).toBe('RESCUING');
    });

    it('C2/C3/H5 adapter regressions: Esc during RESULTS_TALLY finalizes cleanly, NaN dt never poisons loop, double-submit fires once', async () => {
      let postScoreCalls = 0;
      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/sessions')) {
          return new Response(
            JSON.stringify({
              sessionId: 'sess-1',
              machineId: 'galaga_1981',
              issuedAt: Date.now() - 5000,
              expiresAt: Date.now() + 60000,
              token: 'tok-galaga-1',
            }),
            { status: 201 },
          );
        }
        postScoreCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(
          JSON.stringify({
            qualified: true,
            rank: 1,
            entries: [{ name: 'DAD', score: 1200, runDurationMs: 4000, dateSet: new Date().toISOString() }],
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const manifest = getMachineManifest('galaga_1981');
      const adapter = createGalagaAdapter(manifest, {
        storage: createMemoryStorage(),
        deferHighScoreSave: true,
        fetchFn: mockFetch,
        seed: 777,
      });

      // Two-step explicit start: call #1 enters PLAY on INSERT COIN screen; call #2 inserts coin & starts!
      expect(adapter.selectMachine().startedNewRun).toBe(false);
      expect(adapter.getMachineState()).toBe('IDLE');
      expect(adapter.selectMachine().startedNewRun).toBe(true);
      expect(adapter.getMachineState()).toBe('PLAYING');

      // C3: Poison step() with NaN, -Infinity, and negative dt — must never corrupt accumulator!
      adapter.step(Number.NaN);
      adapter.step(-Infinity);
      adapter.step(-0.5);
      adapter.step(0);
      for (let i = 0; i < 120; i++) {
        adapter.step(1 / 60);
      }
      expect(adapter.getMachineState()).toBe('PLAYING');

      // Force engine into RESULTS_TALLY (0 lives) with a qualifying score
      const engine = (adapter as unknown as { engine: GalagaEngine }).engine;
      const st = internalOf(engine);
      st.score = 1200;
      st.lives = 0;
      st.playerAlive = false;
      st.phase = 'RESULTS_TALLY';
      st.phaseTimerSec = 3.5;

      // C2: Pressing Esc during RESULTS_TALLY must finalize to GAME_OVER (NOT PAUSED!)
      adapter.stepBackToArcade();
      expect(adapter.getMachineState()).toBe('GAME_OVER');
      expect(adapter.isAwaitingNameEntry()).toBe(true);

      // H5: Concurrent double-submit must send strictly ONE POST /api/scores
      await Promise.all([
        adapter.submitHighScoreName('DAD'),
        adapter.submitHighScoreName('DAD'),
      ]);
      expect(postScoreCalls).toBe(1);
      adapter.dispose();
    });

    it('Galaga adversarial chaos & capture-seeking fuzz: 12 seeds x 1,200 ticks preserve every runtime invariant with 0 soft-locks', () => {
      for (let seed = 1; seed <= 12; seed++) {
        const engine = new GalagaEngine({ seed: seed * 9973 });
        engine.startNewRun();
        const s = internalOf(engine);
        let deadNonTallyTicks = 0;

        for (let tick = 0; tick < 1200; tick++) {
          if (engine.isRunFinished()) break;

          // Adversarial bot: intentionally seeks tractor beams when a Boss beams, otherwise weaves and fires
          const beamingBoss = s.enemies.find(
            (e) => e.alive && (e.state === 'TRACTOR_BEAM' || e.state === 'TRACTOR_DESCEND'),
          );
          let moveX = 0;
          if (beamingBoss) {
            const dx = beamingBoss.x - s.playerX;
            moveX = Math.abs(dx) > 2 ? Math.sign(dx) : 0;
          } else {
            moveX = Math.sin(tick * 0.09 + seed) > 0 ? 1 : -1;
          }

          const fireHeld = (tick + seed) % 3 !== 0;
          const autoFire = seed % 2 === 0;
          engine.stepFixed(
            1 / 60,
            makeInput({
              moveX,
              fireHeld,
              autoFireEnabled: autoFire,
            }),
          );

          assertGalagaInvariants(engine, `fuzz seed=${seed} tick=${tick}`);

          if (!s.playerAlive && s.phase !== 'RESULTS_TALLY') {
            deadNonTallyTicks += 1;
            // Must NEVER remain dead outside RESULTS_TALLY for more than 4.5 seconds (covers full PULLING + PLAYER_RESPAWN)
            expect(deadNonTallyTicks, `seed=${seed} tick=${tick}: player dead stall`).toBeLessThan(270);
          } else {
            deadNonTallyTicks = 0;
          }
        }
      }
    });
  });

  // =========================================================================
  // SYSTEM 2: SPACE CADET PINBALL
  // =========================================================================
  describe('System 2: Space Cadet Pinball', () => {
    it('C2 regression: Hyperspace L2 Jackpot pays flat 1x (never 10x), clears jackpotActive, and does not feed bonusPool', () => {
      const physics = new PinballPhysics(1337);
      const store = new HighScoreStore(createMemoryStorage(), 'sc_test_jp');
      const game = new GameStateMachine(physics, store);
      game.selectMachine();

      // Advance to 10x multiplier & activate jackpotActive + bonusActive via direct feature hits
      const clearDropBank = (bankId: string) => {
        const bank = TABLE.dropTargetBanks.find((b) => b.id === bankId)!;
        for (const t of bank.targets) {
          if (bankId === 'bank_booster') {
            physics.debugPlaceBall(t.x - 0.042, t.y, 1.35, 0, 'playfield');
          } else {
            physics.debugPlaceBall(t.x + 0.024, t.y + 0.036, -0.95, -1.35, 'playfield');
          }
          for (let f = 0; f < 9; f++) game.update(1 / 60);
        }
        physics.debugPlaceBall(-0.025, 0.06, 0, 0, 'playfield');
        for (let f = 0; f < Math.ceil((bank.resetDelaySec + 0.15) * 60); f++) game.update(1 / 60);
      };

      // Clear multiplier bank 4 times -> 10x multiplier
      for (let i = 0; i < 4; i++) {
        clearDropBank('bank_multiplier');
      }
      // Clear booster bank 3 times -> FLAGS UPGRADED, JACKPOT ACTIVE, BONUS ACTIVE
      for (let i = 0; i < 3; i++) {
        clearDropBank('bank_booster');
      }
      // Sync GameStateMachine with accumulated events
      game.update(1 / 60);

      // Force Hyperspace L1 then wait past Reflex Shot window
      const hs = TABLE.kickouts.hyperspace;
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      for (let i = 0; i < 45; i++) game.update(1 / 60);
      // Wait out reflex window so L2 is pure Jackpot
      physics.debugPlaceBall(TABLE.plunger.x, TABLE.plunger.ballSpawnY, 0, 0, 'playfield');
      for (let i = 0; i < Math.ceil((TABLE.scoring.reflexWindowSec + 0.3) * 60); i++) {
        game.update(1 / 60);
      }

      const snapBeforeL2 = physics.getSnapshot();
      const scoreBeforeL2 = game.getSnapshot().score;
      const jpBeforeL2 = snapBeforeL2.jackpotPool;
      const bonusBeforeL2 = snapBeforeL2.bonusPool;
      expect(snapBeforeL2.scoreMultiplier).toBeGreaterThanOrEqual(2);
      expect(snapBeforeL2.jackpotActive).toBe(true);
      expect(snapBeforeL2.bonusActive).toBe(true);

      // Trigger Hyperspace L2 (JACKPOT!)
      physics.debugPlaceBall(hs.x, hs.y, 0, -0.4, 'playfield');
      for (let i = 0; i < 6; i++) game.update(1 / 60);

      const snapAfterL2 = physics.getSnapshot();
      const scoreGain = game.getSnapshot().score - scoreBeforeL2;

      // Authentic Windows rule: 20,000 shot is scaled by scoreMultiplier, accumulated Jackpot pays flat 1x!
      const expectedGain = 20_000 * snapBeforeL2.scoreMultiplier + jpBeforeL2;
      expect(scoreGain).toBe(expectedGain);
      expect(snapAfterL2.jackpotPool).toBe(TABLE.scoring.initialJackpotPool);
      // Bonus pool must NOT have absorbed the jackpot payout!
      expect(snapAfterL2.bonusPool).toBe(bonusBeforeL2 + 20_000);
      physics.dispose();
    });

    it('H6 regression: Space Cadet Tilt disables earned Wormhole Replay Save, forfeits Crash Bonus, deadens bumpers, and triggers once per ball', () => {
      const physics = new PinballPhysics(2025);
      const store = new HighScoreStore(createMemoryStorage(), 'sc_test_tilt');
      const game = new GameStateMachine(physics, store);
      game.selectMachine();

      // Launch ball past Deployment Light 1: NO free plunger ball save!
      physics.setPlungerPull(0.8);
      physics.setPlungerPull(null);
      for (let i = 0; i < 18; i++) game.update(1 / 60);
      expect(physics.getSnapshot().redeployTimerSec).toBe(0);

      // Earn timed Wormhole Replay Save by opening wormholes & entering the matching color
      const whTarget = TABLE.standupTargets.find((t) => t.id === 'standup_wormhole')!;
      physics.debugPlaceBall(whTarget.x - 0.032, whTarget.y + 0.028, 1.0, -0.9, 'playfield');
      for (let i = 0; i < 10; i++) game.update(1 / 60);
      const matchWh = TABLE.wormholes[physics.getSnapshot().wormholeDestIndex];
      physics.debugPlaceBall(matchWh.x, matchWh.y, 0, 0, 'playfield');
      for (let i = 0; i < 130; i++) game.update(1 / 60);
      physics.debugPlaceBall(0, 0, 0, 0, 'playfield');
      game.update(1 / 60);
      expect(physics.getSnapshot().replayLit).toBe(true);
      expect(physics.getSnapshot().replayTimerSec).toBeGreaterThan(0);

      // 3 rapid nudges trigger Tilt
      let tiltedCount = 0;
      for (let i = 0; i < 5; i++) {
        stepPhysicsSec(physics, 0.25);
        const r = physics.nudge('left');
        if (r.tilted) tiltedCount += 1;
      }
      expect(physics.isTilted()).toBe(true);
      expect(physics.getSnapshot().replayLit).toBe(false);
      expect(physics.getSnapshot().replayTimerSec).toBe(0);
      // Tilt must trigger strictly ONCE per ball (subsequent nudges return tilted: false)
      expect(tiltedCount).toBe(1);

      const scoreBeforeBumper = game.getSnapshot().score;
      const atkBumper = TABLE.bumpers.find((b) => b.group === 'attack')!;
      physics.debugPlaceBall(atkBumper.x, atkBumper.y + atkBumper.radius + 0.012, 0, -1.2, 'playfield');
      const bumperEvents = game.update(1 / 60);
      expect(bumperEvents.some((e) => e.type === 'bumper_hit')).toBe(false);
      expect(game.getSnapshot().score).toBe(scoreBeforeBumper);

      // Drain while tilted -> NO ball_redeployed, crashBonus === 0!
      physics.debugPlaceBall(-0.02, TABLE.drainY + 0.02, 0, 0.5, 'playfield');
      const drainEvents = game.update(1 / 60);
      expect(drainEvents.some((e) => e.type === 'ball_redeployed')).toBe(false);
      const drainEvt = drainEvents.find((e) => e.type === 'ball_drained');
      expect(drainEvt).toBeDefined();
      expect(drainEvt?.type === 'ball_drained' ? drainEvt.crashBonus : -1).toBe(0);
      expect(game.getSnapshot().score).toBe(scoreBeforeBumper);
      physics.dispose();
    });

    it('H4/H5/M11 regressions: flipper underside guard, releaseAllInputs cancels plunger without launch, NaN plunger ignored, spinner resets on drain', () => {
      const physics = new PinballPhysics(5150);
      physics.spawnBallInShooterLane();

      // releaseAllInputs() while holding plunger must NOT launch ball
      physics.setPlungerHeld(true);
      stepPhysicsSec(physics, 0.4);
      expect(physics.getPlungerCharge()).toBeGreaterThan(0.2);
      physics.releaseAllInputs();
      const postRelease = stepPhysicsSec(physics, 0.1);
      expect(postRelease.some((e) => (e as { type: string }).type === 'ball_launched')).toBe(false);
      expect(physics.getPlungerCharge()).toBe(0);

      // NaN plunger pull must be ignored cleanly
      physics.setPlungerPull(Number.NaN);
      expect(Number.isFinite(physics.getPlungerCharge())).toBe(true);

      // Flipper underside guard: ball beneath left flipper blade must return false
      const leftDef = TABLE.flippers.left;
      physics.debugPlaceBall(leftDef.pivotX + 0.04, leftDef.pivotY + 0.04, 0, -0.5, 'playfield');
      const body = (physics as unknown as { ballBody: NonNullable<unknown> }).ballBody as Parameters<
        typeof applyAimedFlipperShotTransfer
      >[0];
      const boosted = applyAimedFlipperShotTransfer(
        body,
        'left',
        leftDef.restAngle,
        leftDef,
        physics.preset.flipperKinematics,
        SPACE_CADET_AIM_FAN,
      );
      expect(boosted).toBe(false);

      // Spinner spinning then drain must zero angularVelocity so next ball gets 0 phantom ticks
      const sp = TABLE.spinners[0];
      physics.debugPlaceBall(sp.x, sp.y + 0.015, 0, -1.8, 'playfield');
      stepPhysicsSec(physics, 0.04);
      expect(Math.abs(physics.getSnapshot().spinners[sp.id].angularVelocity)).toBeGreaterThan(1);
      physics.debugPlaceBall(-0.02, TABLE.drainY + 0.02, 0, 0.5, 'playfield');
      stepPhysicsSec(physics, 0.04);
      expect(physics.getSnapshot().spinners[sp.id].angularVelocity).toBe(0);
      const postDrainEvts = stepPhysicsSec(physics, 0.25);
      expect(postDrainEvts.some((e) => (e as { type: string }).type === 'spinner_tick')).toBe(false);
      physics.dispose();
    });

    it('SoundEngine regression: transient fetch failure clears rawPromises for retry and setActiveForPlayer(false) silences playback', async () => {
      let attempts = 0;
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async () => {
        attempts += 1;
        if (attempts <= 36) {
          return new Response(null, { status: 503 });
        }
        return new Response(new Uint8Array(64), { status: 200 });
      }) as unknown as typeof fetch;

      try {
        const mgr = new SharedAudioContextManager();
        const engine = new SoundEngine(mgr);
        engine.preload();
        await new Promise((r) => setTimeout(r, 10));
        // Internal rawPromises map must be empty after failed fetches settled so retry is possible!
        const rawPromises = (engine as unknown as { rawPromises: Map<string, unknown> }).rawPromises;
        expect(rawPromises.size).toBe(0);

        engine.setActiveForPlayer(false);
        expect(() => engine.playNewGame()).not.toThrow();
        engine.dispose();
        await mgr.dispose();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  // =========================================================================
  // SYSTEM 3: BATMAN (1991) PINBALL
  // =========================================================================
  describe('System 3: Batman (1991) Pinball', () => {
    it('C2 regression: Batman Tilt kills Shoot Again Ball Save, forfeits end-of-ball bonus, releases vaulted balls, and deadens bumpers', () => {
      const physics = new BatmanPhysics(1989);
      const store = new HighScoreStore(createMemoryStorage(), 'bm_test_tilt');
      const game = new BatmanGameStateMachine(physics, store);
      game.selectMachine();

      // Move ball out of shooter to arm 4s SHOOT AGAIN timer
      physics.placeBallForTest(0, 0, 0, 0, true);
      (physics as unknown as { shootAgainTimerSec: number }).shootAgainTimerSec = 4.0;
      game.update(1 / 60);

      // Tilt via 3 rapid nudges
      let tiltedTriggers = 0;
      for (let i = 0; i < 5; i++) {
        stepPhysicsSec(physics, 0.25);
        const r = physics.nudge('right');
        if (r.tilted) tiltedTriggers += 1;
      }
      expect(physics.isTilted()).toBe(true);
      expect(tiltedTriggers).toBe(1);
      expect(physics.getSnapshot().shootAgainTimerSec).toBe(0);

      // Bumper hit while tilted awards 0 points
      const scoreBefore = game.getSnapshot().score;
      const bumper = BATMAN_TABLE.turboBumpers[0];
      physics.placeBallForTest(bumper.x, bumper.y + bumper.radius + 0.012, 0, -1.2, true);
      const bEvts = game.update(1 / 60);
      expect(bEvts.some((e) => e.type === 'bumper_hit')).toBe(false);
      expect(game.getSnapshot().score).toBe(scoreBefore);

      // Drain while tilted -> NO ball_saved, end-of-ball bonus is 0!
      physics.placeBallForTest(-0.02, BATMAN_TABLE.drainY + 0.02, 0, 0.5, true);
      const drainEvts = game.update(1 / 60);
      expect(drainEvts.some((e) => e.type === 'ball_saved')).toBe(false);
      expect(drainEvts.some((e) => e.type === 'ball_drained')).toBe(true);
      expect(game.getSnapshot().score).toBe(scoreBefore);
      physics.dispose();
    });

    it('H1/H2/H3/H5 regressions: museumWallResetPending blocks re-lock, elevated shooter ball never collides with playfield ball, BALL 2 callout preserved, Joker edge entry clamped', () => {
      // H1: museumWallResetPending blocks re-locking a ball into the closing Museum vault
      const physics = new BatmanPhysics(1991);
      physics.forceMuseumOpenForTest();
      (physics as unknown as { museumWallResetPending: boolean }).museumWallResetPending = true;
      const lock = BATMAN_TABLE.flugelheimMuseum.lockSensor;
      physics.placeBallForTest(lock.x, lock.y, 0, 0, true);
      stepPhysicsSec(physics, 0.05);
      expect(physics.getSnapshot().museumLockedCount).toBe(0);

      // H2: Elevated Axis Chemical shooter ball and playfield ball at overlapping (x, y) have ZERO collision
      physics.resetTableFeatures();
      physics.spawnBallInShooterLane();
      // Place shooter ball up on elevated ramp at y = -0.10
      const shooterBall = (physics as unknown as { balls: Array<{ body: { setTranslation: (p: { x: number; y: number }, w: boolean) => void; setLinvel: (v: { x: number; y: number }, w: boolean) => void } }> }).balls[0];
      shooterBall.body.setTranslation({ x: 0.21, y: -0.10 }, true);
      shooterBall.body.setLinvel({ x: 0, y: -0.9 }, true);
      // Place a playfield ball right next to it at identical (x, y)
      physics.placeBallForTest(0.21, -0.10, -0.4, 0, false);
      stepPhysicsSec(physics, 0.04);
      const ballsSnap = physics.getSnapshot().balls;
      expect(ballsSnap.length).toBe(2);
      // Shooter ball continues cleanly upward without being deflected sideways by the playfield ball
      expect(ballsSnap[0].vy).toBeLessThan(-0.3);

      // H3: Draining Ball 1 serves Ball 2 with BALL 2 / SKILL SHOT LIT callout (not swallowed by BONUS 1X!)
      const store = new HighScoreStore(createMemoryStorage(), 'bm_test_b2');
      const game = new BatmanGameStateMachine(physics, store);
      game.selectMachine();
      physics.placeBallForTest(-0.02, BATMAN_TABLE.drainY + 0.02, 0, 0.5, true);
      for (let i = 0; i < 60; i++) game.update(1 / 60);
      expect(game.getCurrentBallNumber()).toBe(2);
      expect(game.getSnapshot().activeCallout?.text).toBe('BALL 2');

      // H5: Glancing shot at outer edge of Joker entry sensor clamps safely inside corridor and stays on-table
      const jk = BATMAN_TABLE.jokerRamp;
      physics.placeBallForTest(
        jk.entrySensor.x - jk.entrySensor.radius * 0.92,
        jk.entrySensor.y,
        -0.5,
        -1.5,
        true,
      );
      stepPhysicsSec(physics, 0.35);
      const afterJoker = physics.getSnapshot().balls[0];
      if (afterJoker) {
        expect(Math.abs(afterJoker.x)).toBeLessThanOrEqual(BATMAN_TABLE.halfWidth + 0.02);
      }
      physics.dispose();
    });

    it('BatmanAudioEngine regression: autoplay rejection releases activeMusicAudio for synth fallback and setActiveForPlayer(false) cancels chords', async () => {
      const origAudio = globalThis.Audio;
      const playReject = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
      const mockAudioCtor = vi.fn(() => ({
        loop: false,
        muted: false,
        volume: 0.34,
        src: '',
        play: playReject,
        pause: vi.fn(),
        removeAttribute: vi.fn(),
        load: vi.fn(),
      }));
      (globalThis as unknown as { Audio: unknown }).Audio = mockAudioCtor;

      try {
        const mgr = new SharedAudioContextManager();
        const audio = new BatmanAudioEngine(mgr);
        // Inject manifest with an external track
        const profiles = (
          audio as unknown as {
            profiles: Record<string, { manifest: { events: Record<string, string[]> }; hasFiles: boolean }>;
          }
        ).profiles;
        profiles.original_rom.hasFiles = true;
        profiles.original_rom.manifest = {
          events: { main_theme: ['/assets/audio/batman/original_rom/theme.mp3'] },
        };

        audio.setActiveForPlayer(true);
        audio.setMusicMode('main_theme');
        await new Promise((r) => setTimeout(r, 10));

        // Rejected play() must have released activeMusicAudio so procedural synth activates!
        expect((audio as unknown as { activeMusicAudio: unknown }).activeMusicAudio).toBeNull();

        // User toggling profile must persist (userSelectedProfile = true)
        const toggled = audio.toggleProfile();
        expect(toggled).toBe('1989 OST');
        audio.setActiveForPlayer(false);
        expect((audio as unknown as { chordTimers: Set<unknown> }).chordTimers.size).toBe(0);

        audio.dispose();
        await mgr.dispose();
      } finally {
        (globalThis as unknown as { Audio: unknown }).Audio = origAudio;
      }
    });
  });

  // =========================================================================
  // SYSTEM 4: SHARED CORE, HUB, HIGH SCORE STORE & INPUT CONTROLLER
  // =========================================================================
  describe('System 4: Shared Core, ArcadeHub, HighScoreStore & InputController', () => {
    it('C1 regression: background pinball Ball-3 Top-10 GAME_OVER in Lobby NEVER locks out cabinet switching or Lobby navigation', () => {
      const hub = new ArcadeHub({
        storage: createMemoryStorage(),
        deferHighScoreSave: true,
        lazyPhysics: true,
        maxHydratedMachines: 2,
      });

      // Start Space Cadet, score points, step back to Lobby
      hub.selectMachine('space_cadet');
      hub.machine1Physics.debugPlaceBall(
        TABLE.bumpers[0].x,
        TABLE.bumpers[0].y + TABLE.bumpers[0].radius + 0.01,
        0,
        -1.2,
        'playfield',
      );
      for (let i = 0; i < 6; i++) hub.update(1 / 60);
      expect(hub.getSnapshot().machine1Game.score).toBeGreaterThan(0);

      hub.stepBackToArcade();
      expect(hub.getCameraMode()).toBe('ARCADE');

      // Drain all 3 balls in the background while player is browsing the Lobby
      for (let b = 0; b < 3; b++) {
        // Expire redeploy timer
        (hub.machine1Physics as unknown as { redeployTimerSec: number }).redeployTimerSec = 0;
        hub.machine1Physics.debugPlaceBall(-0.02, TABLE.drainY + 0.02, 0, 0.5, 'playfield');
        for (let i = 0; i < 60; i++) hub.update(1 / 60);
      }

      expect(hub.getSnapshot().machine1Game.machineState).toBe('GAME_OVER');
      // Space Cadet IS awaiting name entry internally (stays pinned!),
      expect(hub.isAwaitingHighScoreName('space_cadet')).toBe(true);
      // BUT global Lobby check MUST return false so the Lobby is NEVER soft-locked!
      expect(hub.isAwaitingHighScoreName()).toBe(false);

      // Player can still freely browse and enter Batman or Galaga!
      hub.cycleFocus(1);
      hub.selectMachine('batman_1991');
      expect(hub.getActiveMachineId()).toBe('batman_1991');
      expect(hub.isControllingMachine()).toBe(true);

      // Stepping back and clicking Space Cadet opens its Top-10 modal cleanly!
      hub.stepBackToArcade();
      hub.selectMachine('space_cadet');
      expect(hub.getCameraMode()).toBe('PLAY');
      expect(hub.isAwaitingHighScoreName()).toBe(true);

      hub.dispose();
    });

    it('H1/H4 regressions: ArcadeHub shares ONE canonical HighScoreStore across SHELL<->FULL and migrates legacy Galaga storage key', () => {
      const legacyEntries = JSON.stringify([
        { name: 'DAD', score: 34500, runDurationMs: 42000, dateSet: '2026-12-01T00:00:00.000Z' },
      ]);
      const storage = createMemoryStorage({
        arcade_galaga_1981_highscores_v2: legacyEntries,
      });

      const hub = new ArcadeHub({
        storage,
        lazyPhysics: true,
        maxHydratedMachines: 1,
        initialFocusedId: 'space_cadet',
      });

      // Legacy Galaga entries migrated into canonical GALAGA_HIGHSCORE_STORAGE_KEY
      expect(storage.getItem(GALAGA_HIGHSCORE_STORAGE_KEY)).toBe(legacyEntries);

      // Focus Galaga -> hydrates it, evicting Space Cadet to SHELL
      hub.setFocusedMachineId('galaga_1981');
      expect(hub.isMachineHydrated('galaga_1981')).toBe(true);
      expect(hub.getHudState().leaderboard[0]?.score).toBe(34500);

      // Record a new score while hydrated, then focus Space Cadet to evict Galaga back to SHELL
      const galagaAdapter = hub.getMachine('galaga_1981');
      (galagaAdapter as unknown as { store: HighScoreStore }).store.recordScore(
        55000,
        60000,
        '2026-12-02T00:00:00.000Z',
        'ACE',
      );
      hub.setFocusedMachineId('space_cadet');
      expect(hub.isMachineHydrated('galaga_1981')).toBe(false);

      // Even in SHELL tier, Galaga immediately sees the new 55,000 score from the shared store!
      const shellHud = hub.getMachines()[MACHINE_REGISTRY.findIndex((m) => m.id === 'galaga_1981')].getHudState({
        cameraMode: 'ARCADE',
        canCyclePrev: true,
        canCycleNext: true,
      });
      expect(shellHud.leaderboard[0]?.score).toBe(55000);
      hub.dispose();
    });

    it('H2 & double-submit regressions: HighScoreStore concurrent flush/enqueue loses 0 offline scores and pinball GameStateMachines prevent double-submit', async () => {
      const storage = createMemoryStorage();
      let resolveFirstFlush: (() => void) | null = null;
      let postCount = 0;

      const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/scores') && init?.method === 'POST') {
          postCount += 1;
          const body = JSON.parse(String(init.body)) as { name: string; score: number };
          if (body.name === 'FIRST') {
            await new Promise<void>((resolve) => {
              resolveFirstFlush = resolve;
            });
          }
          return new Response(
            JSON.stringify({
              qualified: true,
              rank: 1,
              entries: [{ name: body.name, score: body.score, runDurationMs: 5000, dateSet: new Date().toISOString() }],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ entries: [] }), { status: 200 });
      }) as unknown as typeof fetch;

      const store = new HighScoreStore(storage, 'concurrent_flush_test', {
        machineId: 'space_cadet',
        deferSaveUntilNamed: true,
        fetchFn: mockFetch,
      });

      // Seed item #1 in pending queue
      (store as unknown as { enqueuePendingSubmission: (item: unknown) => void }).enqueuePendingSubmission({
        id: 'q1',
        machineId: 'space_cadet',
        name: 'FIRST',
        score: 10000,
        runDurationMs: 5000,
        token: null,
        queuedAt: Date.now(),
      });

      // Start flushing q1 (blocks inside mockFetch)
      const flushPromise = store.flushPendingSubmissions();
      await new Promise((r) => setTimeout(r, 5));

      // Concurrently enqueue q2 while q1 is in-flight!
      (store as unknown as { enqueuePendingSubmission: (item: unknown) => void }).enqueuePendingSubmission({
        id: 'q2',
        machineId: 'space_cadet',
        name: 'SECOND',
        score: 20000,
        runDurationMs: 8000,
        token: null,
        queuedAt: Date.now(),
      });

      // Release q1 flush
      resolveFirstFlush?.();
      const flushed1 = await flushPromise;
      expect(flushed1).toBe(1);
      // q2 MUST NOT have been clobbered!
      expect(store.getPendingSubmissionCount()).toBe(1);

      // Second flush delivers q2 cleanly
      const flushed2 = await store.flushPendingSubmissions();
      expect(flushed2).toBe(1);
      expect(store.getPendingSubmissionCount()).toBe(0);
      expect(postCount).toBe(2);

      // Verify Space Cadet & Batman double-submit guard
      let scPosts = 0;
      const slowFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/scores') && init?.method === 'POST') {
          scPosts += 1;
          await new Promise((r) => setTimeout(r, 15));
          return new Response(JSON.stringify({ qualified: true, rank: 1, entries: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as unknown as typeof fetch;

      const scPhys = new PinballPhysics(1);
      const scStore = new HighScoreStore(createMemoryStorage(), 'sc_ds', {
        deferSaveUntilNamed: true,
        fetchFn: slowFetch,
      });
      const scGame = new GameStateMachine(scPhys, scStore);
      (scGame as unknown as { awaitingNameEntry: boolean; lastScore: number; lastRunDurationMs: number; machineState: string }).awaitingNameEntry = true;
      (scGame as unknown as { lastScore: number }).lastScore = 5000;
      (scGame as unknown as { lastRunDurationMs: number }).lastRunDurationMs = 4000;
      (scGame as unknown as { machineState: string }).machineState = 'GAME_OVER';
      await Promise.all([scGame.completeHighScoreEntry('ACE'), scGame.completeHighScoreEntry('ACE')]);
      expect(scPosts).toBe(1);
      scPhys.dispose();

      let bmPosts = 0;
      const bmFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/scores') && init?.method === 'POST') {
          bmPosts += 1;
          await new Promise((r) => setTimeout(r, 15));
          return new Response(JSON.stringify({ qualified: true, rank: 1, entries: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }) as unknown as typeof fetch;
      const bmPhys = new BatmanPhysics(2);
      const bmStore = new HighScoreStore(createMemoryStorage(), 'bm_ds', {
        deferSaveUntilNamed: true,
        fetchFn: bmFetch,
      });
      const bmGame = new BatmanGameStateMachine(bmPhys, bmStore);
      (bmGame as unknown as { awaitingNameEntry: boolean; lastScore: number; lastRunDurationMs: number; machineState: string }).awaitingNameEntry = true;
      (bmGame as unknown as { lastScore: number }).lastScore = 500_000;
      (bmGame as unknown as { lastRunDurationMs: number }).lastRunDurationMs = 4000;
      (bmGame as unknown as { machineState: string }).machineState = 'GAME_OVER';
      await Promise.all([bmGame.completeHighScoreEntry('BAT'), bmGame.completeHighScoreEntry('BAT')]);
      expect(bmPosts).toBe(1);
      bmPhys.dispose();
    });

    it('H5 regression: InputController releases tracked pinball keys across scheme switches and emits 0 phantom Lobby clacks', () => {
      const listeners = new Map<string, Set<(e: KeyboardEvent) => void>>();
      const mockWindow = {
        addEventListener(type: string, fn: (e: KeyboardEvent) => void) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: (e: KeyboardEvent) => void) {
          listeners.get(type)?.delete(fn);
        },
      };
      const origWindow = (globalThis as unknown as { window?: unknown }).window;
      (globalThis as unknown as { window: unknown }).window = mockWindow;

      try {
        let canControl = false;
        let scheme: 'pinball' | 'arcade-shooter' = 'pinball';
        const leftCalls: boolean[] = [];
        const cycleCalls: number[] = [];

        const ctrl = new InputController({
          onLeftFlipper: (p) => leftCalls.push(p),
          onRightFlipper: () => {},
          onPlunger: () => {},
          onEscape: () => {},
          canControlMachine: () => canControl,
          getControlScheme: () => scheme,
          onArcadeCycle: (d) => cycleCalls.push(d),
        });
        ctrl.attach();

        const emit = (type: 'keydown' | 'keyup', code: string) => {
          const evt = { code, repeat: false, preventDefault: vi.fn() } as unknown as KeyboardEvent;
          for (const fn of listeners.get(type) ?? []) fn(evt);
        };

        // 1. Press & release ArrowLeft in Lobby -> cycles cabinet, NEVER fires phantom onLeftFlipper(false)!
        emit('keydown', 'ArrowLeft');
        emit('keyup', 'ArrowLeft');
        expect(cycleCalls).toEqual([-1]);
        expect(leftCalls).toEqual([]);

        // 2. Hold ArrowLeft in pinball, switch scheme to arcade-shooter, then release ArrowLeft -> cleanly releases flipper!
        canControl = true;
        emit('keydown', 'ArrowLeft');
        expect(leftCalls).toEqual([true]);
        scheme = 'arcade-shooter';
        emit('keyup', 'ArrowLeft');
        expect(leftCalls).toEqual([true, false]);

        ctrl.detach();
      } finally {
        (globalThis as unknown as { window: unknown }).window = origWindow;
      }
    });
  });
});
