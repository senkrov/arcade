import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore -- zero-dependency ESM server modules
import { createScoreApiHandler } from '../../server/scoreApi.mjs';
// @ts-ignore -- zero-dependency ESM production server
import { createAppServer } from '../../server.mjs';
import { TABLE } from '../config/tableLayout';
import { GameStateMachine } from '../game/GameStateMachine';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { InputController } from '../game/InputController';
import {
  ARCADE_BAYS,
  ArcadeHub,
  BAY_SPACING,
  MACHINE_REGISTRY,
  computeBayWorldX,
  getMachineSlug,
  resolveMachineFromPathname,
} from '../machines/ArcadeHub';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

async function startTestServer(
  server: http.Server,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function advanceGame(game: GameStateMachine, seconds: number, dt = 1 / 60): void {
  const frames = Math.ceil(seconds / dt);
  for (let i = 0; i < frames; i++) {
    game.update(dt);
  }
}

describe('Server-Side Score API, Deferred Name Entry, & Scalable Machine Registry', () => {
  const tempDirs: string[] = [];
  const activeClosers: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  afterEach(async () => {
    while (activeClosers.length > 0) {
      const closeFn = activeClosers.pop()!;
      await closeFn();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix = 'pinball-score-test-'): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  it('1. Empty GET returns [], POST saves & sorts Top 10, trims #11+, and logs every run permanently to score_log.jsonl', async () => {
    const dataDir = await makeTempDir();
    const handler = createScoreApiHandler({ dataDir });
    const httpServer = http.createServer((req, res) => {
      void handler(req, res);
    });
    const { baseUrl, close } = await startTestServer(httpServer);
    activeClosers.push(close);

    // Initial empty GETs
    const allEmptyRes = await fetch(`${baseUrl}/api/scores`);
    expect(allEmptyRes.status).toBe(200);
    expect(await allEmptyRes.json()).toEqual({ leaderboards: {} });

    const m1EmptyRes = await fetch(`${baseUrl}/api/scores/space_cadet`);
    expect(m1EmptyRes.status).toBe(200);
    expect(await m1EmptyRes.json()).toEqual({ machineId: 'space_cadet', entries: [] });

    // Concurrent + sequential POSTs totaling 12 scores
    const scoresToSubmit = [
      { name: 'ECHO', score: 50_000, runDurationMs: 42_000 },
      { name: 'APEX', score: 120_000, runDurationMs: 95_000 },
      { name: 'BLITZ', score: 110_000, runDurationMs: 88_000 },
      { name: 'COMET', score: 100_000, runDurationMs: 80_000 },
      { name: 'DRIFT', score: 90_000, runDurationMs: 75_000 },
      { name: 'FLARE', score: 80_000, runDurationMs: 70_000 },
      { name: 'GHOST', score: 70_000, runDurationMs: 65_000 },
      { name: 'HALO', score: 60_000, runDurationMs: 60_000 },
      { name: 'ION', score: 40_000, runDurationMs: 55_000 },
      { name: 'JOLT', score: 30_000, runDurationMs: 50_000 },
      { name: 'KILO', score: 20_000, runDurationMs: 45_000 },
    ];

    await Promise.all(
      scoresToSubmit.map((payload) =>
        fetch(`${baseUrl}/api/scores/space_cadet`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      ),
    );

    // Submit a 12th low score (10,000) -> does NOT qualify for Top 10, rank === null, but still logged!
    const lowRes = await fetch(`${baseUrl}/api/scores/space_cadet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'ROOKIE', score: 10_000, runDurationMs: 25_000 }),
    });
    expect(lowRes.status).toBe(200);
    const lowData = (await lowRes.json()) as {
      qualified: boolean;
      rank: number | null;
      entries: Array<{ name: string; score: number }>;
    };
    expect(lowData.qualified).toBe(false);
    expect(lowData.rank).toBeNull();
    expect(lowData.entries).toHaveLength(10);
    expect(lowData.entries[0]).toMatchObject({ name: 'APEX', score: 120_000 });
    expect(lowData.entries[9]).toMatchObject({ name: 'JOLT', score: 30_000 });

    // Verify GET /api/scores returns Top 10 sorted descending
    const allRes = await fetch(`${baseUrl}/api/scores`);
    const allJson = (await allRes.json()) as {
      leaderboards: Record<string, Array<{ name: string; score: number }>>;
    };
    expect(allJson.leaderboards.space_cadet).toHaveLength(10);
    expect(allJson.leaderboards.space_cadet.map((e) => e.score)).toEqual([
      120_000, 110_000, 100_000, 90_000, 80_000, 70_000, 60_000, 50_000, 40_000, 30_000,
    ]);

    // Verify score_log.jsonl recorded all 12 runs permanently and no .tmp files remain
    const logRaw = await fs.readFile(path.join(dataDir, 'score_log.jsonl'), 'utf8');
    const logLines = logRaw
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: string; machineId: string; name: string; score: number });
    expect(logLines).toHaveLength(12);
    expect(logLines.every((r) => typeof r.id === 'string' && r.machineId === 'space_cadet')).toBe(
      true,
    );
    expect(logLines.some((r) => r.name === 'ROOKIE' && r.score === 10_000)).toBe(true);

    const filesInDataDir = await fs.readdir(dataDir);
    expect(filesInDataDir.filter((f) => f.endsWith('.tmp'))).toHaveLength(0);
  });

  it('2. Sanitizes player names strictly (control chars, whitespace, 16-char cap, PLAYER fallback) and rejects invalid scores with 400', async () => {
    const dataDir = await makeTempDir();
    const handler = createScoreApiHandler({ dataDir });
    const httpServer = http.createServer((req, res) => {
      void handler(req, res);
    });
    const { baseUrl, close } = await startTestServer(httpServer);
    activeClosers.push(close);

    // Control chars + tabs + multiple spaces
    const messyRes = await fetch(`${baseUrl}/api/scores/batman_1991`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '  \u0000DARK\t\n  KNIGHT\u0007  ',
        score: 2_500_000,
        runDurationMs: 120_000,
      }),
    });
    expect(messyRes.status).toBe(200);
    const messyJson = (await messyRes.json()) as { entry: { name: string }; rank: number };
    expect(messyJson.entry.name).toBe('DARK KNIGHT');
    expect(messyJson.rank).toBe(1);

    // Over 16 chars -> trimmed to 16 chars
    const longRes = await fetch(`${baseUrl}/api/scores/batman_1991`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'ABCDEFGHIJKLMNOPQRSTUVWX',
        score: 3_000_000,
        runDurationMs: 90_000,
      }),
    });
    const longJson = (await longRes.json()) as { entry: { name: string } };
    expect(longJson.entry.name).toBe('ABCDEFGHIJKLMNOP');
    expect(longJson.entry.name.length).toBe(16);

    // Empty / control-only name -> 'PLAYER' fallback
    const emptyNameRes = await fetch(`${baseUrl}/api/scores/batman_1991`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '   \u0001\u001F   ',
        score: 1_500_000,
        runDurationMs: 60_000,
      }),
    });
    const emptyNameJson = (await emptyNameRes.json()) as { entry: { name: string } };
    expect(emptyNameJson.entry.name).toBe('PLAYER');

    // Invalid payloads -> 400
    for (const badBody of [
      { name: 'BAD', score: 0, runDurationMs: 1000 },
      { name: 'BAD', score: -500, runDurationMs: 1000 },
      { name: 'BAD', score: '10000', runDurationMs: 1000 },
      { name: 'BAD', score: 10000, runDurationMs: -5 },
    ]) {
      const badRes = await fetch(`${baseUrl}/api/scores/batman_1991`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(badBody),
      });
      expect(badRes.status).toBe(400);
    }

    const malformedRes = await fetch(`${baseUrl}/api/scores/batman_1991`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-valid-json',
    });
    expect(malformedRes.status).toBe(400);
  });

  it('3. HighScoreStore + GameStateMachine + ArcadeHub end-to-end: qualifiesForTop10, awaitingNameEntry hold, completeHighScoreEntry("NOVA"), and server sync', async () => {
    const dataDir = await makeTempDir();
    const distDir = await makeTempDir('pinball-dist-test-');
    await fs.writeFile(path.join(distDir, 'index.html'), '<!doctype html><title>Pinball</title>');

    const prodServer = createAppServer({ distDir, dataDir });
    const { baseUrl, close } = await startTestServer(prodServer);
    activeClosers.push(close);

    // Verify SPA route fallback on server.mjs for /play/space-cadet & /play/batman-1991
    const spaRes = await fetch(`${baseUrl}/play/space-cadet`);
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain('<title>Pinball</title>');

    const missingAssetRes = await fetch(`${baseUrl}/models/missing.glb`);
    expect(missingAssetRes.status).toBe(404);

    // Seed 2 existing server scores on space_cadet
    const seedStore = new HighScoreStore(new MemoryStorage(), 'seed_key', {
      machineId: 'space_cadet',
      deferSaveUntilNamed: true,
      apiBaseUrl: `${baseUrl}/api`,
    });
    await seedStore.submitNamedScore('STARLORD', 500_000, 180_000);
    await seedStore.submitNamedScore('ROOKIE', 5_000, 20_000);

    // Create live deferred HighScoreStore + GameStateMachine synced from server
    const playerStorage = new MemoryStorage();
    const store = new HighScoreStore(playerStorage, 'live_sc_key', {
      machineId: 'space_cadet',
      deferSaveUntilNamed: true,
      apiBaseUrl: `${baseUrl}/api`,
    });
    const synced = await store.syncFromServer();
    expect(synced).toHaveLength(2);
    expect(synced[0].name).toBe('STARLORD');

    expect(store.qualifiesForTop10(0)).toEqual({ qualifies: false, projectedRank: null });
    expect(store.qualifiesForTop10(600_000)).toEqual({ qualifies: true, projectedRank: 1 });
    expect(store.qualifiesForTop10(50_000)).toEqual({ qualifies: true, projectedRank: 2 });
    expect(store.qualifiesForTop10(2_000)).toEqual({ qualifies: true, projectedRank: 3 });

    const physics = new PinballPhysics(909);
    const game = new GameStateMachine(physics, store);

    game.selectMachine();
    // Score bumper points on Ball 1, then drain all 3 balls
    const b2 = TABLE.bumpers.find((b) => b.id === 'bumper_attack_2')!;
    physics.debugPlaceBall(b2.x, b2.y + b2.radius + 0.03, 0, -1.0, 'playfield');
    advanceGame(game, 0.25);

    // Drain Ball 1 -> Ball 2
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advanceGame(game, 1.1);
    expect(game.getSnapshot().currentBallNumber).toBe(2);

    // Drain Ball 2 -> Ball 3
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advanceGame(game, 1.1);
    expect(game.getSnapshot().currentBallNumber).toBe(3);

    // Drain Ball 3 -> GAME_OVER + awaitingNameEntry === true (NOT saved yet!)
    physics.debugPlaceBall(-0.025, 0.47, 0, 2.0, 'playfield');
    advanceGame(game, 0.3);

    let snap = game.getSnapshot();
    expect(snap.machineState).toBe('GAME_OVER');
    expect(snap.awaitingNameEntry).toBe(true);
    expect(snap.lastScore).toBeGreaterThan(5_000);
    expect(snap.lastRank).toBe(2);
    expect(store.getEntries()).toHaveLength(2); // Deferred until name submitted!

    // Advance 12 seconds while awaitingNameEntry is true -> MUST stay in GAME_OVER patiently!
    advanceGame(game, 12.0);
    expect(game.getSnapshot().machineState).toBe('GAME_OVER');
    expect(game.getSnapshot().awaitingNameEntry).toBe(true);

    // Submit player name 'NOVA' -> saves to server, updates rank & entries, clears awaitingNameEntry
    await game.completeHighScoreEntry('NOVA');
    snap = game.getSnapshot();
    expect(snap.awaitingNameEntry).toBe(false);
    expect(snap.lastRank).toBe(2);
    expect(snap.highScores).toHaveLength(3);
    expect(snap.highScores[1].name).toBe('NOVA');
    expect(snap.highScores[1].score).toBe(snap.lastScore);

    // Verify a brand-new ArcadeHub syncing from the server receives 'NOVA'
    const hub = new ArcadeHub({
      storage: new MemoryStorage(),
      deferHighScoreSave: true,
      apiBaseUrl: `${baseUrl}/api`,
    });
    await hub.syncAllHighScoresFromServer();
    expect(hub.getSnapshot().machine1Game.highScores[1].name).toBe('NOVA');

    // After 3.2s post-submit display window, GameStateMachine transitions cleanly to IDLE
    advanceGame(game, 3.2);
    expect(game.getSnapshot().machineState).toBe('IDLE');
  });

  it('4. Single-row MachineRegistry math & InputController text-input bypass work cleanly', () => {
    expect(BAY_SPACING).toBe(1.65);
    expect(computeBayWorldX(0, 2)).toBe(-0.825);
    expect(computeBayWorldX(1, 2)).toBe(0.825);
    expect(ARCADE_BAYS[0].worldX).toBeCloseTo(-2.475, 6);
    expect(ARCADE_BAYS[1].worldX).toBeCloseTo(-0.825, 6);
    expect(ARCADE_BAYS[2].worldX).toBeCloseTo(0.825, 6);
    expect(ARCADE_BAYS[3].worldX).toBeCloseTo(2.475, 6);
    expect(MACHINE_REGISTRY.map((m) => m.slug)).toEqual([
      'space-cadet',
      'batman-1991',
      'galaga',
      'video-poker',
    ]);
    expect(getMachineSlug('space_cadet')).toBe('space-cadet');
    expect(getMachineSlug('batman_1991')).toBe('batman-1991');
    expect(getMachineSlug('galaga_1981')).toBe('galaga');
    expect(getMachineSlug('video_poker')).toBe('video-poker');
    expect(resolveMachineFromPathname('/play/space-cadet')).toBe('space_cadet');
    expect(resolveMachineFromPathname('/play/batman-1991/')).toBe('batman_1991');
    expect(resolveMachineFromPathname('/play/galaga')).toBe('galaga_1981');
    expect(resolveMachineFromPathname('/play/video-poker')).toBe('video_poker');
    expect(resolveMachineFromPathname('/unknown/route')).toBeNull();

    // Verify InputController yields keyboard events completely when isTextInputActive() is true
    let textActive = false;
    let leftState = false;
    let escapeCount = 0;
    let playAgainCount = 0;

    const controller = new InputController({
      onLeftFlipper: (pressed) => {
        leftState = pressed;
      },
      onRightFlipper: () => {},
      onPlunger: () => {},
      onEscape: () => {
        escapeCount += 1;
      },
      canControlMachine: () => !textActive && leftState,
      isTextInputActive: () => textActive,
      onPlayAgain: () => {
        playAgainCount += 1;
      },
    });

    const handleDown = (
      controller as unknown as { handleKeyDown: (e: KeyboardEvent) => void }
    ).handleKeyDown.bind(controller);

    // Hold Left Flipper while playing, then activate text input -> resets flipper & does NOT preventDefault
    leftState = true;
    handleDown({
      code: 'KeyA',
      repeat: false,
      preventDefault: () => {},
    } as unknown as KeyboardEvent);

    textActive = true;
    let prevented = false;
    handleDown({
      code: 'KeyA',
      repeat: false,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(false);
    expect(leftState).toBe(false);

    handleDown({
      code: 'Escape',
      repeat: false,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(false);
    expect(escapeCount).toBe(0);

    // When text input closes and machine is not controllable (e.g. GAME_OVER), Enter fires onPlayAgain
    textActive = false;
    handleDown({
      code: 'Enter',
      repeat: false,
      preventDefault: () => {
        prevented = true;
      },
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(playAgainCount).toBe(1);
  });
});
