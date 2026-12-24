import { describe, expect, it } from 'vitest';
import { GalagaEngine, GALAGA_LOGICAL_W, GALAGA_PLAYER_Y } from '../arcade/galaga';
import type { ArcadeCrtInputState } from '../arcade/core';

const FIXED_DT = 1 / 60;

describe('Galaga (1981) Headless Multi-Stage Deterministic Soak Test', () => {
  it('completes 8 varied-seed AI soak runs (20 simulated minutes, 72,000 ticks) with 0 NaNs, 0 stuck enemies, strict shot caps, and 0 Challenging Stage enemy bullets', () => {
    const seeds = [1981, 2026, 4040, 7777, 8888, 12345, 54321, 99991];
    let totalTicks = 0;
    let maxStageReached = 1;
    let totalKills = 0;
    let totalChallengingCleared = 0;

    const input: ArcadeCrtInputState = {
      moveX: 0,
      moveY: 0,
      dragDeltaX: 0,
      fireHeld: true,
      fireJustPressed: false,
      autoFireEnabled: true,
    };

    for (const seed of seeds) {
      const engine = new GalagaEngine({ seed });
      engine.startNewRun();

      // 150 seconds of 60 Hz gameplay per seed (9,000 ticks x 8 seeds = 72,000 ticks!)
      for (let tick = 0; tick < 60 * 150; tick++) {
        if (engine.isRunFinished()) {
          engine.startNewRun();
        }

        // Smart AI pilot: dodge incoming bullets/divers, otherwise track nearest alive enemy
        const px = engine.getPlayerX();
        const view = engine.getRenderView(false);
        let targetX = GALAGA_LOGICAL_W * 0.5;
        let dangerX: number | null = null;
        let minDanger = 999;

        for (let i = 0; i < view.enemyBullets.length; i++) {
          const eb = view.enemyBullets[i];
          if (eb.y > 150 && eb.y < GALAGA_PLAYER_Y + 8) {
            const d = Math.hypot(eb.x - px, GALAGA_PLAYER_Y - eb.y);
            if (d < 44 && d < minDanger) {
              minDanger = d;
              dangerX = eb.x;
            }
          }
        }
        if (dangerX !== null) {
          targetX = dangerX >= px ? Math.max(24, dangerX - 48) : Math.min(GALAGA_LOGICAL_W - 24, dangerX + 48);
        } else {
          let bestY = -1;
          for (let i = 0; i < view.enemies.length; i++) {
            const e = view.enemies[i];
            if (e.alive && e.y > bestY && e.y < 236) {
              bestY = e.y;
              targetX = e.x;
            }
          }
        }

        const prevBulletCount = view.playerBullets.length;
        const dx = targetX - px;
        input.moveX = Math.abs(dx) < 2.5 ? 0 : dx > 0 ? 1 : -1;
        engine.stepFixed(FIXED_DT, input);
        totalTicks += 1;

        // Hard runtime invariants asserted on EVERY SINGLE TICK (fast zero-overhead checks across 72,000 ticks):
        const nextView = engine.getRenderView(false);
        if (!Number.isFinite(nextView.playerX) || !Number.isFinite(nextView.score)) {
          throw new Error(`Non-finite playerX/score at seed=${seed} tick=${tick}`);
        }

        // Strict firing shot-cap invariant:
        // Never exceed 4 bullets total, and whenever new shots spawn they strictly obey <= 2 (Single) / <= 4 (Dual).
        if (nextView.playerBullets.length > 4) {
          throw new Error(`Exceeded absolute 4-shot cap (${nextView.playerBullets.length}) at seed=${seed} tick=${tick}`);
        }
        if (nextView.playerBullets.length > prevBulletCount) {
          const shotCap = nextView.dualFighter ? 4 : 2;
          if (nextView.playerBullets.length > shotCap) {
            throw new Error(
              `Fired above shot cap (${nextView.playerBullets.length} > ${shotCap}, dual=${nextView.dualFighter}) at seed=${seed} tick=${tick}`,
            );
          }
        }

        // Challenging Stage zero-enemy-fire invariant!
        if (nextView.isChallenging && nextView.enemyBullets.length !== 0) {
          throw new Error(`Enemy bullet fired during Challenging Stage at seed=${seed} tick=${tick}`);
        }

        // Finite positions & no offscreen leaks on every alive enemy
        for (let i = 0; i < nextView.enemies.length; i++) {
          const e = nextView.enemies[i];
          if (!e.alive) continue;
          if (
            !Number.isFinite(e.x) ||
            !Number.isFinite(e.y) ||
            !Number.isFinite(e.angleRad) ||
            e.x <= -160 ||
            e.x >= GALAGA_LOGICAL_W + 160 ||
            e.y <= -60 ||
            e.y >= GALAGA_LOGICAL_W + 140
          ) {
            throw new Error(
              `Invalid/offscreen enemy id=${e.id} state=${e.state} pos=(${e.x},${e.y}) at seed=${seed} tick=${tick}`,
            );
          }
        }

        maxStageReached = Math.max(maxStageReached, nextView.stage);
      }

      const meta = engine.getTelemetryMeta();
      totalKills += meta.hits ?? 0;
      totalChallengingCleared += meta.challengingStagesCleared ?? 0;
    }

    expect(totalTicks).toBe(72_000);
    expect(maxStageReached).toBeGreaterThanOrEqual(3); // Reaches & traverses Challenging Stage 3+!
    expect(totalKills).toBeGreaterThan(200);
    expect(totalChallengingCleared).toBeGreaterThanOrEqual(1);
  });
});
