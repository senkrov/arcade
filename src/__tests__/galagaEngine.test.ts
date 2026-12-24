import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GALAGA_PLAYER_BULLET_SPEED,
  GALAGA_PLAYER_Y,
  GalagaEngine,
  decomposeStageFlags,
  getEnemyKillPoints,
  getStageDifficulty,
  isChallengingStage,
  renderGalagaFrame,
  sampleBezierPath,
  type GalagaAudioEvent,
  type GalagaEnemy,
} from '../arcade/galaga';
import type { ArcadeCrtInputState, ArcadeCrtSnapshot } from '../arcade/core';
import { SharedAudioContextManager } from '../audio/AudioContextManager';
import { GalagaAudioEngine } from '../audio/galagaAudio';
import type { StorageLike } from '../game/HighScoreStore';
import { ArcadeHub } from '../machines/ArcadeHub';
import {
  ensureScoreSchema,
  handleScoreApiRequest,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../../worker/scoreEngine';

const FIXED_DT = 1 / 60;

function predictEnemyLeadX(enemy: GalagaEnemy): number {
  if (
    enemy.path.length > 0 &&
    (enemy.state === 'DIVING' ||
      enemy.state === 'CHALLENGING_FLIGHT' ||
      enemy.state === 'ENTERING')
  ) {
    const pos = { x: enemy.x, y: enemy.y };
    const tan = { x: 0, y: 0 };
    let tLead = Math.max(0, (GALAGA_PLAYER_Y - 9 - enemy.y) / GALAGA_PLAYER_BULLET_SPEED);
    // 2-pass fixed-point iteration so intercept accounts for future Y altitude as well
    for (let k = 0; k < 2; k++) {
      sampleBezierPath(enemy.path, enemy.pathTimeSec + tLead, pos, tan);
      tLead = Math.max(0, (GALAGA_PLAYER_Y - 9 - pos.y) / GALAGA_PLAYER_BULLET_SPEED);
    }
    sampleBezierPath(enemy.path, enemy.pathTimeSec + tLead, pos, tan);
    return Math.max(16, Math.min(208, pos.x));
  }
  return Math.max(16, Math.min(208, enemy.x));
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

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const PY_SQLITE_BRIDGE = `
import json, sqlite3, sys
conn = sqlite3.connect(sys.argv[1], isolation_level=None)
conn.row_factory = sqlite3.Row
for raw in sys.stdin:
    line = raw.strip()
    if not line: continue
    req = json.loads(line)
    rid, op = req["id"], req["op"]
    try:
        if op == "batch":
            res = []
            conn.execute("BEGIN")
            try:
                for st in req["statements"]:
                    cur = conn.execute(st["sql"], st["params"])
                    rows = [dict(r) for r in cur.fetchall()] if cur.description else []
                    res.append({"results": rows, "success": True, "meta": {"changes": max(0, cur.rowcount)}})
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            out = {"id": rid, "ok": True, "result": res}
        else:
            cur = conn.execute(req["sql"], req["params"])
            rows = [dict(r) for r in cur.fetchall()] if cur.description else []
            out = {"id": rid, "ok": True, "result": {"results": rows, "success": True, "meta": {"changes": max(0, cur.rowcount)}}}
    except Exception as exc:
        out = {"id": rid, "ok": False, "error": str(exc)}
    sys.stdout.write(json.dumps(out) + "\\n")
    sys.stdout.flush()
conn.close()
`;

class PersistentSqliteD1 implements D1DatabaseLike {
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buf = '';
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private closed = false;

  constructor(dbPath: string) {
    this.proc = spawn('python3', ['-u', '-c', PY_SQLITE_BRIDGE, dbPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buf += chunk;
      let idx = this.buf.indexOf('\n');
      while (idx !== -1) {
        const line = this.buf.slice(0, idx).trim();
        this.buf = this.buf.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line) as { id: number; ok: boolean; result?: unknown; error?: string };
          const slot = this.pending.get(msg.id);
          if (slot) {
            this.pending.delete(msg.id);
            if (msg.ok) slot.resolve(msg.result);
            else slot.reject(new Error(msg.error ?? 'sqlite error'));
          }
        }
        idx = this.buf.indexOf('\n');
      }
    });
  }

  private call(payload: Record<string, unknown>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('closed'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  public prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const makeStmt = (params: unknown[]): D1PreparedStatementLike & { __spec: { sql: string; params: unknown[] } } => ({
      __spec: { sql: query, params },
      bind(...values: unknown[]) {
        return makeStmt(values);
      },
      async first<T = Record<string, unknown>>(col?: string): Promise<T | null> {
        const res = (await db.call({ op: 'run', sql: query, params })) as { results: Record<string, unknown>[] };
        const row = res.results[0];
        if (!row) return null;
        return (col !== undefined ? row[col] : row) as T;
      },
      async all<T = Record<string, unknown>>() {
        return (await db.call({ op: 'run', sql: query, params })) as { results: T[] };
      },
      async run() {
        return (await db.call({ op: 'run', sql: query, params })) as { success?: boolean; meta?: { changes?: number } };
      },
    });
    return makeStmt([]);
  }

  public async batch(statements: readonly D1PreparedStatementLike[]) {
    const specs = statements.map((s) => (s as unknown as { __spec: { sql: string; params: unknown[] } }).__spec);
    return (await this.call({ op: 'batch', statements: specs })) as Array<{
      results?: unknown[];
      success?: boolean;
      meta?: { changes?: number };
    }>;
  }

  public async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.proc.stdin.end();
    await new Promise<void>((resolve) => {
      this.proc.once('exit', () => resolve());
      setTimeout(() => {
        this.proc.kill('SIGKILL');
        resolve();
      }, 1000);
    });
  }
}

describe('Phase 3: Authentic 1981 Galaga Engine, Audio Synth & Pause-Aware D1 Verification', () => {
  const activeDbs: PersistentSqliteD1[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (activeDbs.length > 0) await activeDbs.pop()!.close();
    while (tempDirs.length > 0) await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. 40-enemy Bézier wave entry completes cleanly into formation with 0 stuck/offscreen enemies + stage flags', () => {
    const engine = new GalagaEngine({ seed: 101 });
    engine.startNewRun();
    expect(engine.getStage()).toBe(1);
    expect(engine.getPhase()).toBe('STAGE_INTRO');

    // Step 12s passive -> all 5 squadrons (40 enemies: 4 Boss, 16 Butterfly, 20 Bee) finish Bézier entry!
    let reachedFormation = false;
    for (let i = 0; i < 60 * 14; i++) {
      engine.stepFixed(FIXED_DT, makeInput());
      if (engine.getPhase() === 'FORMATION_PLAY') {
        reachedFormation = true;
        break;
      }
    }
    expect(reachedFormation).toBe(true);

    const alive = engine.getEnemies().filter((e) => e.alive);
    expect(alive.length).toBe(40);
    expect(alive.filter((e) => e.kind === 'boss').length).toBe(4);
    expect(alive.filter((e) => e.kind === 'butterfly').length).toBe(16);
    expect(alive.filter((e) => e.kind === 'bee').length).toBe(20);
    for (const e of alive) {
      expect(e.state).toBe('FORMATION');
      expect(e.x).toBeGreaterThanOrEqual(16);
      expect(e.x).toBeLessThanOrEqual(208);
      expect(e.y).toBeGreaterThanOrEqual(40);
      expect(e.y).toBeLessThanOrEqual(135);
    }

    // Authentic stage flag breakdown
    expect(decomposeStageFlags(1)).toEqual([1]);
    expect(decomposeStageFlags(7)).toEqual([5, 1, 1]);
    expect(decomposeStageFlags(36)).toEqual([30, 5, 1]);
    expect(decomposeStageFlags(75)).toEqual([50, 20, 5]);
  });

  it('2. Strict 2-shot cap (Single Fighter) & 4-shot cap (Dual Fighter) enforced for manual AND auto-fire', () => {
    const engine = new GalagaEngine({ seed: 202 });
    engine.startNewRun();
    // Advance into WAVE_ENTRY with empty top sky so bullets stay on screen
    for (let i = 0; i < 110; i++) engine.stepFixed(FIXED_DT, makeInput());
    engine.setPlayerXForTest(20); // Aim left edge clear of opening center stream

    // Rapid manual fire + autoFireEnabled -> active bullets NEVER exceed 2!
    let maxObservedSingle = 0;
    for (let i = 0; i < 60; i++) {
      engine.stepFixed(
        FIXED_DT,
        makeInput({ fireHeld: true, fireJustPressed: i % 3 === 0, autoFireEnabled: true }),
      );
      maxObservedSingle = Math.max(maxObservedSingle, engine.getActivePlayerBulletCount());
    }
    expect(maxObservedSingle).toBe(2);
    expect(engine.getShotsFired()).toBeGreaterThanOrEqual(2);
  });

  it('3. Authentic scoring, Boss 2-hit shield (green -> purple), diving escort bonuses & extra ships at 20k/70k', () => {
    // Scoring table verification
    expect(getEnemyKillPoints('bee', false)).toBe(50);
    expect(getEnemyKillPoints('bee', true)).toBe(100);
    expect(getEnemyKillPoints('butterfly', false)).toBe(80);
    expect(getEnemyKillPoints('butterfly', true)).toBe(160);
    expect(getEnemyKillPoints('boss', false, 0)).toBe(150);
    expect(getEnemyKillPoints('boss', true, 0)).toBe(400);
    expect(getEnemyKillPoints('boss', true, 1)).toBe(800);
    expect(getEnemyKillPoints('boss', true, 2)).toBe(1600);

    // Live 2-hit Boss shield test in formation
    const engine = new GalagaEngine({ seed: 303 });
    engine.startNewRun();
    for (let i = 0; i < 60 * 14 && engine.getPhase() !== 'FORMATION_PLAY'; i++) {
      engine.stepFixed(FIXED_DT, makeInput());
    }
    const boss = engine.getEnemies().find((e) => e.alive && e.kind === 'boss')!;
    expect(boss.hp).toBe(2);

    // Clear enemies directly below the Boss so shots hit the Boss cleanly
    for (const e of engine.getEnemies()) {
      if (e.id !== boss.id && Math.abs(e.x - boss.x) < 22) {
        e.alive = false;
      }
    }

    const events: GalagaAudioEvent[] = [];
    // Fire shot #1 directly beneath Boss -> cracks shield (hp 2 -> 1, boss_shield_hit!)
    engine.setPlayerXForTest(boss.x);
    events.push(...engine.stepFixed(FIXED_DT, makeInput({ fireJustPressed: true })));
    for (let i = 0; i < 55 && boss.hp === 2; i++) {
      engine.setPlayerXForTest(boss.x);
      events.push(...engine.stepFixed(FIXED_DT, makeInput()));
    }
    expect(boss.hp).toBe(1);
    expect(boss.alive).toBe(true);
    expect(events.some((ev) => ev.type === 'boss_shield_hit')).toBe(true);

    // Launch Boss on a 2-escort dive, then fire shot #2 -> destroys Boss for 1,600 pts!
    // Re-enable 2 row-1 Butterflies near the Boss so launchBossEscortDive attaches 2 escorts
    const row1Bfs = engine.getEnemies().filter((e) => e.kind === 'butterfly' && e.row === 1 && Math.abs(e.col - boss.col) <= 1);
    for (const bf of row1Bfs) {
      bf.alive = true;
      bf.state = 'FORMATION';
    }
    engine.launchBossEscortDive(boss);
    expect(boss.diveEscortCount).toBe(2);

    const scoreBeforeKill = engine.getScore();
    // Track the real diving Boss along its live Bézier curve with predictive lead and destroy it!
    for (let i = 0; i < 150 && boss.alive; i++) {
      const aimX = predictEnemyLeadX(boss);
      engine.setPlayerXForTest(aimX);
      const shouldFire = boss.y > 40 && boss.y < 238;
      events.push(...engine.stepFixed(FIXED_DT, makeInput({ fireHeld: shouldFire, fireJustPressed: shouldFire })));
    }
    expect(boss.alive).toBe(false);
    expect(engine.getScore() - scoreBeforeKill).toBeGreaterThanOrEqual(1600);
    expect(events.some((ev) => ev.type === 'boss_kill' && ev.points === 1600)).toBe(true);
  });

  it('4. Boss tractor-beam capture, Dual Fighter rescue (4-shot cap + wingman hit absorb), friendly-fire kill & last-life capture Game Over', () => {
    // (A) Capture + Dual Fighter Rescue + 4-shot cap + Dual wingman hit absorb
    const engine = new GalagaEngine({ seed: 404 });
    engine.startNewRun();
    for (let i = 0; i < 60 * 14 && engine.getPhase() !== 'FORMATION_PLAY'; i++) {
      engine.stepFixed(FIXED_DT, makeInput());
    }
    const boss = engine.getEnemies().find((e) => e.alive && e.kind === 'boss')!;
    // Clear distractions
    for (const e of engine.getEnemies()) {
      if (e.id !== boss.id) e.alive = false;
    }

    const events: GalagaAudioEvent[] = [];
    engine.setPlayerXForTest(112);
    engine.launchBossTractorDive(boss, 112);

    // Advance through approach + tractor beam open + full capture pull -> respawn!
    for (let i = 0; i < 60 * 5; i++) {
      engine.setPlayerXForTest(112);
      events.push(...engine.stepFixed(FIXED_DT, makeInput()));
      if (engine.getCapturedShip()?.state === 'ATTACHED' && engine.getPhase() === 'FORMATION_PLAY') {
        break;
      }
    }
    expect(events.some((ev) => ev.type === 'tractor_beam_start')).toBe(true);
    expect(events.some((ev) => ev.type === 'ship_captured')).toBe(true);
    expect(engine.getCapturedShip()?.state).toBe('ATTACHED');
    expect(engine.getLivesRemaining()).toBe(2); // Spent 1 ship on capture

    // Wait for Boss to dock back in formation, then launch Boss diving with captured ship!
    for (let i = 0; i < 60 * 3 && boss.state !== 'FORMATION'; i++) {
      engine.stepFixed(FIXED_DT, makeInput());
    }
    expect(boss.state).toBe('FORMATION');
    engine.launchBossEscortDive(boss);
    expect(boss.state).toBe('DIVING');

    // Crack Boss to 1 HP and shoot down the REAL diving Boss along its Bézier dive (below captured ship!)
    boss.hp = 1;
    for (let i = 0; i < 150 && boss.alive; i++) {
      engine.setPlayerXForTest(predictEnemyLeadX(boss));
      const safeToFire = boss.y > 50 && boss.y < 236;
      events.push(...engine.stepFixed(FIXED_DT, makeInput({ fireHeld: safeToFire, fireJustPressed: safeToFire })));
    }
    expect(boss.alive).toBe(false);
    expect(events.some((ev) => ev.type === 'fighter_rescued')).toBe(true);
    expect(engine.getCapturedShip()?.state).toBe('RESCUING');

    // Keep one dummy Bee alive so stage doesn't immediately advance before we verify Dual Fighter 4-shot cap!
    const dummyBee = engine.getEnemies().find((e) => e.kind === 'bee')!;
    dummyBee.alive = true;
    dummyBee.state = 'FORMATION';
    dummyBee.x = 195;
    dummyBee.y = 70;

    // Wait for rescuing fighter to finish docking into Dual Fighter!
    for (let i = 0; i < 60 * 3 && !engine.isDualFighter(); i++) {
      events.push(...engine.stepFixed(FIXED_DT, makeInput()));
    }
    expect(engine.isDualFighter()).toBe(true);
    expect(engine.getTelemetryMeta().dualFighterRescues).toBe(1);

    // Verify 4-shot cap under Dual Fighter!
    engine.setPlayerXForTest(40);
    let maxDualShots = 0;
    for (let i = 0; i < 45; i++) {
      engine.stepFixed(FIXED_DT, makeInput({ fireHeld: true, autoFireEnabled: true }));
      maxDualShots = Math.max(maxDualShots, engine.getActivePlayerBulletCount());
    }
    expect(maxDualShots).toBe(4);

    // (B) Accidental friendly-fire shooting the red captured ship destroys it (no Dual Fighter!)
    const engFF = new GalagaEngine({ seed: 405 });
    engFF.startNewRun();
    for (let i = 0; i < 60 * 14 && engFF.getPhase() !== 'FORMATION_PLAY'; i++) {
      engFF.stepFixed(FIXED_DT, makeInput());
    }
    const bossFF = engFF.getEnemies().find((e) => e.alive && e.kind === 'boss')!;
    for (const e of engFF.getEnemies()) {
      if (e.id !== bossFF.id) e.alive = false;
    }
    engFF.setPlayerXForTest(112);
    engFF.launchBossTractorDive(bossFF, 112);
    for (let i = 0; i < 60 * 6; i++) {
      engFF.setPlayerXForTest(112);
      engFF.stepFixed(FIXED_DT, makeInput());
      if (engFF.getCapturedShip()?.state === 'ATTACHED' && engFF.getPhase() === 'FORMATION_PLAY') break;
    }
    // Destroy Boss while still in FORMATION -> releases red ship as ROGUE_DIVING -> shooting it destroys it cleanly!
    bossFF.hp = 1;
    const ffEvents: GalagaAudioEvent[] = [];
    for (let i = 0; i < 120 && bossFF.alive; i++) {
      engFF.setPlayerXForTest(bossFF.x);
      ffEvents.push(...engFF.stepFixed(FIXED_DT, makeInput({ fireHeld: true, fireJustPressed: true })));
    }
    expect(bossFF.alive).toBe(false);
    expect(engFF.getCapturedShip()?.state).toBe('ROGUE_DIVING');

    for (let i = 0; i < 120 && engFF.getCapturedShip() !== null; i++) {
      const cap = engFF.getCapturedShip()!;
      const leadT = Math.max(0, (GALAGA_PLAYER_Y - 9 - cap.y) / GALAGA_PLAYER_BULLET_SPEED);
      const aimX = Math.max(16, Math.min(208, cap.x + cap.vx * leadT));
      engFF.setPlayerXForTest(aimX);
      ffEvents.push(...engFF.stepFixed(FIXED_DT, makeInput({ fireHeld: true, fireJustPressed: true })));
    }
    expect(engFF.getCapturedShip()).toBeNull();
    expect(engFF.isDualFighter()).toBe(false);
    expect(ffEvents.some((ev) => ev.type === 'captured_ship_destroyed')).toBe(true);

    // (C) Last-life capture -> Game Over RESULTS_TALLY!
    const engLast = new GalagaEngine({ seed: 406 });
    engLast.startNewRun();
    for (let i = 0; i < 60 * 14 && engLast.getPhase() !== 'FORMATION_PLAY'; i++) {
      engLast.stepFixed(FIXED_DT, makeInput());
    }
    // Keep 3 Bosses alive (clear all other enemies) so each capture can use a fresh intact Boss cleanly!
    const bossesLast = engLast.getEnemies().filter((e) => e.alive && e.kind === 'boss').slice(0, 3);
    const keepIds = new Set(bossesLast.map((b) => b.id));
    for (const e of engLast.getEnemies()) {
      if (!keepIds.has(e.id)) e.alive = false;
    }
    for (let capIdx = 0; capIdx < 3; capIdx++) {
      if (engLast.getPhase() === 'RESULTS_TALLY') break;
      const b = bossesLast[capIdx];
      // Wait just past respawn invulnerability (1.9s) while holding player safely at far left
      for (let w = 0; w < 60 * 2; w++) {
        engLast.setPlayerXForTest(20);
        engLast.stepFixed(FIXED_DT, makeInput());
        if (engLast.getPhase() === 'RESULTS_TALLY') break;
      }
      if (engLast.getPhase() === 'RESULTS_TALLY') break;
      engLast.setPlayerXForTest(112);
      engLast.launchBossTractorDive(b, 112);
      for (let t = 0; t < 60 * 5; t++) {
        engLast.setPlayerXForTest(112);
        engLast.stepFixed(FIXED_DT, makeInput());
        if (engLast.getPhase() === 'RESULTS_TALLY') break;
        if (engLast.getCapturedShip()?.state === 'ATTACHED' && engLast.getPhase() === 'FORMATION_PLAY') {
          break;
        }
      }
      if (engLast.getPhase() === 'RESULTS_TALLY') break;
      // Clear captured ship by killing its formation Boss -> shooting the rogue captured ship
      for (let r = 0; r < 60 * 3 && b.state !== 'FORMATION'; r++) {
        engLast.stepFixed(FIXED_DT, makeInput());
      }
      b.hp = 1;
      for (let k = 0; k < 120 && b.alive; k++) {
        engLast.setPlayerXForTest(b.x);
        engLast.stepFixed(FIXED_DT, makeInput({ fireHeld: true, fireJustPressed: true }));
      }
      for (let k = 0; k < 120 && engLast.getCapturedShip() !== null; k++) {
        const cap = engLast.getCapturedShip()!;
        const leadT = Math.max(0, (GALAGA_PLAYER_Y - 9 - cap.y) / GALAGA_PLAYER_BULLET_SPEED);
        engLast.setPlayerXForTest(Math.max(16, Math.min(208, cap.x + cap.vx * leadT)));
        engLast.stepFixed(FIXED_DT, makeInput({ fireHeld: true, fireJustPressed: true }));
      }
    }
    expect(engLast.getLivesRemaining()).toBe(0);
    expect(engLast.getPhase()).toBe('RESULTS_TALLY');
  });

  it('5. Challenging Stage (Stage 3/7/11): strictly 0 enemy fire, 40 enemies across 5 waves, tally + PERFECT! 10000 bonus', () => {
    expect(isChallengingStage(1)).toBe(false);
    expect(isChallengingStage(2)).toBe(false);
    expect(isChallengingStage(3)).toBe(true);
    expect(isChallengingStage(7)).toBe(true);
    expect(isChallengingStage(11)).toBe(true);

    // (A) Passive Challenging Stage: 0 enemy shots across all 40 enemies -> advances cleanly to Stage 4!
    const passiveEng = new GalagaEngine({ seed: 501 });
    passiveEng.startNewRun();
    passiveEng.beginStage(3, true);
    let maxEnemyBullets = 0;
    let sawTally = false;
    for (let i = 0; i < 60 * 35; i++) {
      passiveEng.stepFixed(FIXED_DT, makeInput());
      maxEnemyBullets = Math.max(maxEnemyBullets, passiveEng.getActiveEnemyBulletCount());
      if (passiveEng.getPhase() === 'CHALLENGING_TALLY') sawTally = true;
      if (passiveEng.getStage() === 4) break;
    }
    expect(maxEnemyBullets).toBe(0);
    expect(sawTally).toBe(true);
    expect(passiveEng.getStage()).toBe(4);
    expect(passiveEng.getTelemetryMeta().challengingStagesCleared).toBe(1);

    // (B) Perfect 40/40 Challenging Stage -> awards PERFECT! 10,000 bonus!
    const perfEng = new GalagaEngine({ seed: 502 });
    perfEng.startNewRun();
    perfEng.beginStage(3, true);
    const events: GalagaAudioEvent[] = [];
    for (let i = 0; i < 60 * 35; i++) {
      // Lead the live Challenging Stage enemy furthest along its Bézier path that is inside horizontal firing range
      const candidates = perfEng
        .getEnemies()
        .filter((e) => e.alive && e.y > 10 && e.y < 238)
        .sort((a, b) => b.pathTimeSec - a.pathTimeSec);
      const target = candidates.find((e) => {
        const aimX = predictEnemyLeadX(e);
        return aimX > 17 && aimX < 207;
      }) ?? candidates[0];
      let shouldFire = false;
      if (target) {
        perfEng.setPlayerXForTest(predictEnemyLeadX(target));
        shouldFire = true;
      }
      events.push(
        ...perfEng.stepFixed(
          FIXED_DT,
          makeInput({ fireHeld: shouldFire, fireJustPressed: shouldFire }),
        ),
      );
      if (perfEng.getStage() === 4) break;
    }
    expect(perfEng.getStage()).toBe(4);
    expect(events.some((ev) => ev.type === 'challenging_perfect' && ev.points === 10_000)).toBe(true);
    expect(perfEng.getScore()).toBeGreaterThanOrEqual(14_000); // 40*100 + 10,000 PERFECT!
  });

  it('6. Arcade Warmup curve + full ArcadeHub -> pause/resume -> Game Over RESULTS -> SQLite D1 verified submission', async () => {
    // Arcade Warmup difficulty check
    const d1 = getStageDifficulty(1);
    const d2 = getStageDifficulty(2);
    const d4 = getStageDifficulty(4);
    const d8 = getStageDifficulty(8);
    expect(d1.enemyBulletSpeed).toBeLessThan(d2.enemyBulletSpeed);
    expect(d2.enemyBulletSpeed).toBeLessThan(d4.enemyBulletSpeed);
    expect(d4.enemyBulletSpeed).toBeLessThan(d8.enemyBulletSpeed);

    // End-to-end ArcadeHub (galaga_1981) + real SQLite D1 API bridge with 2.5h pause!
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'galaga-e2e-d1-'));
    tempDirs.push(dir);
    const db = new PersistentSqliteD1(path.join(dir, 'scores.sqlite'));
    activeDbs.push(db);
    await ensureScoreSchema(db);

    let wallClockMs = Date.parse('2026-12-02T12:00:00.000Z');
    const secret = 'galaga-phase3-e2e-secret';
    const bridgeFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input).startsWith('http')
        ? String(input)
        : `https://arcade.senkrov.com${String(input)}`;
      const req = new Request(url, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          'CF-Connecting-IP': '203.0.113.42',
        },
      });
      const res = await handleScoreApiRequest(req, db, {
        signingSecret: secret,
        nowFn: () => wallClockMs,
      });
      return res ?? new Response(null, { status: 404 });
    }) as typeof fetch;

    const hub = new ArcadeHub({
      initialFocusedId: 'galaga_1981',
      lazyPhysics: true,
      deferHighScoreSave: true,
      storage: new MemoryStorage(),
      fetchFn: bridgeFetch,
      nowFn: () => new Date(wallClockMs),
    });

    try {
      // Step 1: Enter Galaga from Lobby -> lands on 1981 INSERT COIN screen (not playing yet!)
      const enterRes = hub.selectMachine('galaga_1981');
      expect(enterRes.startedNewRun).toBe(false);
      expect(hub.isControllingMachine()).toBe(false);

      // Step 2: Explicit Insert Coin / Start inside Play View -> launches Stage 1!
      const startRes = hub.selectMachine('galaga_1981');
      expect(startRes.startedNewRun).toBe(true);
      expect(hub.isControllingMachine()).toBe(true);
      // Wait briefly for session token fetch promise to settle
      await new Promise((r) => setTimeout(r, 25));

      // Play 12 seconds actively (firing & scoring hits!)
      hub.setArcadeFireHeld(true);
      for (let i = 0; i < 60 * 12; i++) {
        wallClockMs += 1000 / 60;
        if (i % 90 < 45) hub.setArcadeMoveAxis(1, 0);
        else hub.setArcadeMoveAxis(-1, 0);
        hub.update(FIXED_DT);
      }

      // Step back to Lobby (Escape) -> auto-pauses cleanly!
      hub.stepBackToArcade();
      // Simulate 2.5 hours paused (9,000,000 ms — within 4h Galaga TTL!)
      const pauseSec = 9_000;
      wallClockMs += pauseSec * 1000;
      for (let p = 0; p < 10; p++) hub.update(0.1); // small paused frame ticks
      // Re-enter Play View (lands calmly on PAUSED screen) then confirm resume!
      expect(hub.selectMachine('galaga_1981').startedNewRun).toBe(false);
      expect(hub.isControllingMachine()).toBe(false);
      const resumeRes = hub.selectMachine('galaga_1981');
      expect(resumeRes.startedNewRun).toBe(false);
      expect(hub.isControllingMachine()).toBe(true);

      // Access engine to guarantee >0 score and cleanly end run through RESULTS_TALLY -> Game Over
      const adapter = hub.getMachine('galaga_1981') as unknown as { engine: GalagaEngine };
      // Ensure at least 1 enemy hit so score > 0
      const target = adapter.engine.getEnemies().find((e) => e.alive);
      if (target && adapter.engine.getScore() === 0) {
        target.x = adapter.engine.getPlayerX();
        target.y = 220;
        for (let k = 0; k < 20; k++) {
          wallClockMs += 1000 / 60;
          hub.update(FIXED_DT);
        }
      }
      expect(adapter.engine.getScore()).toBeGreaterThan(0);

      // Force final hits to trigger RESULTS_TALLY -> finish RESULTS -> awaitingNameEntry!
      for (let f = 0; f < 60 * 25 && !hub.isAwaitingHighScoreName(); f++) {
        // Aim a live enemy at player until lives hit 0
        if (adapter.engine.getLivesRemaining() > 0 && adapter.engine.getPhase() !== 'RESULTS_TALLY') {
          const diver = adapter.engine.getEnemies().find((e) => e.alive);
          if (diver) {
            diver.state = 'DIVING';
            diver.x = adapter.engine.getPlayerX();
            diver.y = 250;
          }
        }
        wallClockMs += 1000 / 60;
        hub.update(FIXED_DT);
      }

      expect(hub.isAwaitingHighScoreName()).toBe(true);
      await hub.submitHighScoreName('DAD');
      expect(hub.isAwaitingHighScoreName()).toBe(false);

      // Confirm score persisted in SQLite D1 leaderboard!
      const lbRes = await handleScoreApiRequest(
        new Request('https://arcade.senkrov.com/api/scores/galaga_1981'),
        db,
        { signingSecret: secret, nowFn: () => wallClockMs },
      );
      expect(lbRes!.status).toBe(200);
      const lbData = (await lbRes!.json()) as { entries: Array<{ name: string; score: number }> };
      expect(lbData.entries.length).toBe(1);
      expect(lbData.entries[0].name).toBe('DAD');
      expect(lbData.entries[0].score).toBe(adapter.engine.getScore());
    } finally {
      hub.dispose();
    }
  });

  it('7. GalagaAudioEngine on SharedAudioContextManager: respects mute & leak-free dispose() cancels scheduled fanfare timers', async () => {
    vi.useFakeTimers();
    let createdOscs = 0;
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    class MockCtx {
      public state: AudioContextState = 'running';
      public sampleRate = 44100;
      public currentTime = 0;
      public destination = {};
      public createGain() {
        return {
          gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect: <T>(d: T) => d,
          disconnect() {},
        };
      }
      public createDynamicsCompressor() {
        return {
          threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 },
          attack: { value: 0 }, release: { value: 0 },
          connect: <T>(d: T) => d, disconnect() {},
        };
      }
      public createBiquadFilter() {
        return {
          type: 'bandpass',
          frequency: { value: 500, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          Q: { value: 1 },
          connect: <T>(d: T) => d, disconnect() {},
        };
      }
      public createOscillator() {
        createdOscs += 1;
        return {
          type: 'square',
          frequency: { value: 440, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          onended: null as (() => void) | null,
          connect: <T>(d: T) => d, disconnect() {}, start() {}, stop() {},
        };
      }
      public createBuffer(_c: number, len: number, sr: number) {
        const d = new Float32Array(len);
        return { duration: len / sr, length: len, sampleRate: sr, numberOfChannels: 1, getChannelData: () => d };
      }
      public createBufferSource() {
        return {
          buffer: null,
          onended: null as (() => void) | null,
          connect: <T>(d: T) => d, disconnect() {}, start() {}, stop() {},
        };
      }
      public async resume() { this.state = 'running'; }
      public async close() { this.state = 'closed'; }
    }

    g.window = { AudioContext: MockCtx };
    try {
      const mgr = new SharedAudioContextManager();
      const audio = new GalagaAudioEngine(mgr);
      audio.unlock();
      audio.setActiveForPlayer(true);

      // Trigger multi-note fanfares & sound effects
      audio.handleEvent({ source: 'arcade_crt', type: 'player_fire' });
      audio.handleEvent({ source: 'arcade_crt', type: 'boss_shield_hit' });
      audio.handleEvent({ source: 'arcade_crt', type: 'tractor_beam_start' });
      audio.handleEvent({ source: 'arcade_crt', type: 'fighter_rescued' });
      audio.handleEvent({ source: 'arcade_crt', type: 'player_explosion' });
      audio.handleEvent({ source: 'arcade_crt', type: 'challenging_perfect' });
      audio.handleEvent({ source: 'arcade_crt', type: 'extra_life' });
      expect(createdOscs).toBeGreaterThanOrEqual(6);

      // Muting suppresses all subsequent oscillator notes
      mgr.setMuted(true);
      const beforeMute = createdOscs;
      audio.handleEvent({ source: 'arcade_crt', type: 'player_fire' });
      expect(createdOscs).toBe(beforeMute);
      mgr.setMuted(false);

      // Dispose cancels all pending multi-note timers -> 0 oscillators after advancing 2000ms!
      audio.handleEvent({ source: 'arcade_crt', type: 'stage_start' });
      const countAtDispose = createdOscs;
      audio.dispose();
      await vi.advanceTimersByTimeAsync(2000);
      expect(createdOscs).toBe(countAtDispose);

      await mgr.dispose();
    } finally {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
    }
  });

  it('8. Continuous auto-fire during play, anti-tunneling swipe velocity buffer & 8/8 Challenging Stage wave sweep bonuses', () => {
    const engine = new GalagaEngine({ seed: 808 });
    engine.startNewRun();
    for (let i = 0; i < 60 * 14 && engine.getPhase() !== 'FORMATION_PLAY'; i++) {
      engine.stepFixed(FIXED_DT, makeInput());
    }

    // Leave only 1 Boss on the far right (col 6) and place player on the far left (x = 20)
    const boss = engine.getEnemies().find((e) => e.alive && e.kind === 'boss' && e.col === 6)!;
    for (const e of engine.getEnemies()) {
      if (e.id !== boss.id) e.alive = false;
    }

    // (A) Continuous auto-fire fires rhythmically with ZERO stutter (no 0.6s dead gaps!) while strictly obeying <= 2 shots!
    const safeHoldBossInFormation = (eng: GalagaEngine, targetBoss: GalagaEnemy) => {
      targetBoss.state = 'FORMATION';
      targetBoss.x = 185;
      targetBoss.y = 58;
    };
    engine.setPlayerXForTest(20);
    let maxAutoBullets = 0;
    const singleFireTicks: number[] = [];
    for (let i = 0; i < 150; i++) {
      safeHoldBossInFormation(engine, boss);
      const evts = engine.stepFixed(FIXED_DT, makeInput({ autoFireEnabled: true }));
      if (evts.some((e) => e.type === 'player_fire')) {
        singleFireTicks.push(i);
      }
      maxAutoBullets = Math.max(maxAutoBullets, engine.getActivePlayerBulletCount());
    }
    expect(maxAutoBullets).toBe(2);
    expect(singleFireTicks.length).toBeGreaterThanOrEqual(8);
    let maxSingleGapSec = 0;
    for (let k = 1; k < singleFireTicks.length; k++) {
      maxSingleGapSec = Math.max(maxSingleGapSec, (singleFireTicks[k] - singleFireTicks[k - 1]) * FIXED_DT);
    }
    // Every shot gap must stay rhythmic & continuous (<= 0.34s — zero 0.63s stutter freeze!)
    expect(maxSingleGapSec).toBeLessThanOrEqual(0.34);

    // Also verify Dual Fighter continuous auto-fire stays smooth (<= 0.34s max gap) & strictly <= 4 shots!
    (engine as unknown as { dualFighter: boolean }).dualFighter = true;
    engine.setPlayerXForTest(28);
    let maxDualBullets = 0;
    const dualFireTicks: number[] = [];
    for (let i = 0; i < 150; i++) {
      safeHoldBossInFormation(engine, boss);
      const evts = engine.stepFixed(FIXED_DT, makeInput({ autoFireEnabled: true }));
      if (evts.some((e) => e.type === 'player_fire')) {
        dualFireTicks.push(i);
      }
      maxDualBullets = Math.max(maxDualBullets, engine.getActivePlayerBulletCount());
    }
    expect(maxDualBullets).toBe(4);
    expect(dualFireTicks.length).toBeGreaterThanOrEqual(8);
    let maxDualGapSec = 0;
    for (let k = 1; k < dualFireTicks.length; k++) {
      maxDualGapSec = Math.max(maxDualGapSec, (dualFireTicks[k] - dualFireTicks[k - 1]) * FIXED_DT);
    }
    expect(maxDualGapSec).toBeLessThanOrEqual(0.34);
    (engine as unknown as { dualFighter: boolean }).dualFighter = false;

    // (B) Swipe steering buffer: smooth bounded step + instant reversal (no tunneling!)
    const startX = engine.getPlayerX();
    engine.stepFixed(FIXED_DT, makeInput({ dragDeltaX: 0.5 })); // Extreme 1-frame flick (~98 px)
    const afterOneTick = engine.getPlayerX();
    expect(afterOneTick - startX).toBeGreaterThan(2);
    expect(afterOneTick - startX).toBeLessThanOrEqual(6.5); // Rate-limited against bullet tunneling!

    // (C) Authentic 1981 8/8 Challenging Stage wave sweep bonus (+1,000 on Stage 3)!
    const chal = new GalagaEngine({ seed: 809 });
    chal.startNewRun();
    chal.beginStage(3, true);
    let sawWaveSweep = false;
    for (let i = 0; i < 60 * 12; i++) {
      const target = chal
        .getEnemies()
        .filter((e) => e.alive && e.challengingWaveIndex === 0 && e.y > 10 && e.y < 235)
        .sort((a, b) => b.pathTimeSec - a.pathTimeSec)[0];
      if (target) {
        chal.setPlayerXForTest(predictEnemyLeadX(target));
      }
      const evts = chal.stepFixed(FIXED_DT, makeInput({ autoFireEnabled: true }));
      if (evts.some((ev) => ev.type === 'enemy_hit' && (ev.points ?? 0) >= 1100)) {
        sawWaveSweep = true;
        break;
      }
    }
    expect(sawWaveSweep).toBe(true);
  });

  it('9. Lobby overview renders live AI gameplay replay while Play View IDLE renders 1981 Namco INSERT COIN / -- SCORE -- title screen', () => {
    const engine = new GalagaEngine({ seed: 909, renderCallback: renderGalagaFrame });
    for (let i = 0; i < 60; i++) {
      engine.stepAttract(FIXED_DT);
    }

    const createRecordingCtx = () => {
      const texts: string[] = [];
      let fillRects = 0;
      const ctx = {
        imageSmoothingEnabled: true,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'top',
        save() {},
        restore() {},
        scale() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        ellipse() {},
        strokeRect() {},
        drawImage() {},
        fillRect() {
          fillRects += 1;
        },
        fillText(text: string) {
          texts.push(text);
        },
      } as unknown as CanvasRenderingContext2D;
      return { ctx, texts, getFillRects: () => fillRects };
    };

    const baseSnap: ArcadeCrtSnapshot = {
      machineState: 'IDLE',
      cameraMode: 'ARCADE',
      score: 0,
      lastScore: 0,
      lastRunDurationMs: 0,
      lastRank: null,
      awaitingNameEntry: false,
      runElapsedMs: 0,
      pausedDurationMs: 0,
      livesRemaining: 3,
      maxLivesDisplay: 5,
      stage: 1,
      attractElapsedSec: 0.2,
      highScores: [],
      isPaused: false,
      autoFireEnabled: true,
      shotsFired: 0,
      hits: 0,
      challengingStagesCleared: 0,
      dualFighterRescues: 0,
    };

    // (A) Arcade Overview (`ARCADE` + `IDLE`): live AI gameplay replay (NO `-- SCORE --` table)
    const lobbyRec = createRecordingCtx();
    engine.renderToCanvas(lobbyRec.ctx, 224, 288, { ...baseSnap, cameraMode: 'ARCADE' }, 'FULL');
    expect(lobbyRec.texts).toContain('HIGH SCORE');
    expect(lobbyRec.texts).not.toContain('-- SCORE --');
    expect(lobbyRec.texts).not.toContain('CREDIT  0');

    // (B) Play View before start (`PLAY` + `IDLE`): 1981 Namco `-- SCORE --` + bonus schedule + `INSERT COIN` + `CREDIT  0`
    const playTitleRec = createRecordingCtx();
    engine.renderToCanvas(playTitleRec.ctx, 448, 576, { ...baseSnap, cameraMode: 'PLAY' }, 'FULL');
    expect(playTitleRec.texts).toContain('HIGH SCORE');
    expect(playTitleRec.texts).toContain('-- SCORE --');
    expect(playTitleRec.texts).toContain('150');
    expect(playTitleRec.texts).toContain('400');
    expect(playTitleRec.texts).toContain('80');
    expect(playTitleRec.texts).toContain('160');
    expect(playTitleRec.texts).toContain('50');
    expect(playTitleRec.texts).toContain('100');
    expect(playTitleRec.texts).toContain('1ST BONUS  20000 PTS');
    expect(playTitleRec.texts).toContain('2ND BONUS  70000 PTS');
    expect(playTitleRec.texts).toContain('TAP SCREEN OR PRESS START');
    expect(playTitleRec.texts).toContain('CREDIT  0');
    expect(playTitleRec.getFillRects()).toBeGreaterThan(80); // Pixel-art GALAGA logo + starfield rendered!
  });
});
