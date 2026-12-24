import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import {
  BASELINE_SEED_RECORDS,
  ensureScoreSchema,
  handleScoreApiRequest,
  signSessionToken,
  verifySessionToken,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../../worker/scoreEngine';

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

db_path = sys.argv[1]
conn = sqlite3.connect(db_path, isolation_level=None)
conn.row_factory = sqlite3.Row

for raw_line in sys.stdin:
    line = raw_line.strip()
    if not line:
        continue
    req = json.loads(line)
    req_id = req["id"]
    op = req["op"]
    try:
        if op == "exec_script":
            conn.executescript(req["sql"])
            out = {"id": req_id, "ok": True, "result": True}
        elif op == "batch":
            stmts = req["statements"]
            results = []
            conn.execute("BEGIN")
            try:
                for st in stmts:
                    cur = conn.execute(st["sql"], st["params"])
                    rows = [dict(r) for r in cur.fetchall()] if cur.description else []
                    changes = cur.rowcount if cur.rowcount >= 0 else 0
                    results.append({"results": rows, "success": True, "meta": {"changes": changes}})
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            out = {"id": req_id, "ok": True, "result": results}
        elif op == "run":
            cur = conn.execute(req["sql"], req["params"])
            rows = [dict(r) for r in cur.fetchall()] if cur.description else []
            changes = cur.rowcount if cur.rowcount >= 0 else 0
            out = {"id": req_id, "ok": True, "result": {"results": rows, "success": True, "meta": {"changes": changes}}}
        else:
            out = {"id": req_id, "ok": False, "error": f"Unknown op: {op}"}
    except Exception as exc:
        out = {"id": req_id, "ok": False, "error": str(exc)}
    sys.stdout.write(json.dumps(out) + "\\n")
    sys.stdout.flush()

conn.close()
`;

interface SqliteStatementSpec {
  sql: string;
  params: unknown[];
}

/**
 * Real SQLite 3.46.1 persistent D1 test driver backed by an actual `.sqlite` file on disk.
 * Mirrors Cloudflare D1's prepared statements, `RETURNING`, `ON CONFLICT`, window functions,
 * and atomic transactional `batch()` execution across full restarts.
 */
class PersistentSqliteD1 implements D1DatabaseLike {
  private readonly proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private buffer = '';
  private readonly pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();
  private closed = false;

  constructor(dbFilePath: string) {
    this.proc = spawn('python3', ['-u', '-c', PY_SQLITE_BRIDGE, dbFilePath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line) {
          const msg = JSON.parse(line) as {
            id: number;
            ok: boolean;
            result?: unknown;
            error?: string;
          };
          const slot = this.pending.get(msg.id);
          if (slot) {
            this.pending.delete(msg.id);
            if (msg.ok) slot.resolve(msg.result);
            else slot.reject(new Error(msg.error ?? 'SQLite bridge error'));
          }
        }
        idx = this.buffer.indexOf('\n');
      }
    });
  }

  private call(payload: Record<string, unknown>): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('SQLite bridge closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ id, ...payload })}\n`);
    });
  }

  public async execScript(sql: string): Promise<void> {
    await this.call({ op: 'exec_script', sql });
  }

  public prepare(query: string): D1PreparedStatementLike {
    const db = this;
    const makeStmt = (params: unknown[]): D1PreparedStatementLike & { __spec: SqliteStatementSpec } => ({
      __spec: { sql: query, params },
      bind(...values: unknown[]) {
        return makeStmt(values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const res = (await db.call({ op: 'run', sql: query, params })) as {
          results: Record<string, unknown>[];
        };
        const row = res.results[0];
        if (!row) return null;
        if (colName !== undefined) {
          return (row[colName] as T) ?? null;
        }
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        return (await db.call({ op: 'run', sql: query, params })) as {
          results: T[];
          meta?: { changes?: number };
        };
      },
      async run() {
        return (await db.call({ op: 'run', sql: query, params })) as {
          success?: boolean;
          meta?: { changes?: number };
        };
      },
    });
    return makeStmt([]);
  }

  public async batch<T = Record<string, unknown>>(
    statements: D1PreparedStatementLike[],
  ): Promise<Array<{ results?: T[]; success?: boolean; meta?: { changes?: number } }>> {
    const specs = statements.map(
      (s) => (s as unknown as { __spec: SqliteStatementSpec }).__spec,
    );
    return (await this.call({ op: 'batch', statements: specs })) as Array<{
      results?: T[];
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
        try {
          this.proc.kill();
        } catch {
          // Ignore
        }
        resolve();
      }, 1000);
    });
  }
}

describe('Cloudflare Worker + D1 Persistent High-Score Backend & Resilient Client', () => {
  const tempDirs: string[] = [];
  const openDbs: PersistentSqliteD1[] = [];

  afterEach(async () => {
    while (openDbs.length > 0) {
      await openDbs.pop()!.close();
    }
    while (tempDirs.length > 0) {
      await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  async function createTempSqliteD1(): Promise<{ db: PersistentSqliteD1; dbPath: string }> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinball-d1-test-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'scores.sqlite');
    const db = new PersistentSqliteD1(dbPath);
    openDbs.push(db);
    return { db, dbPath };
  }

  const TEST_SECRET = 'test-hmac-secret-9f2a8b4c7d1e0a3b5c6d7e8f9a0b1c2d';

  it('1. Issues HMAC-SHA256 tokens, verifies signatures, rejects tampered/expired/wrong-machine/replayed tokens (including concurrent race)', async () => {
    const { db } = await createTempSqliteD1();
    let nowMs = 1_796_200_000_000;

    const callApi = (req: Request) =>
      handleScoreApiRequest(req, db, {
        signingSecret: TEST_SECRET,
        nowFn: () => nowMs,
      });

    // 1. Fresh DB starts cleanly empty on GET /api/scores?machine=... (no auto-seeded records)
    const scInitRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores?machine=space_cadet'),
    );
    expect(scInitRes!.status).toBe(200);
    const scInit = (await scInitRes!.json()) as {
      machineId: string;
      entries: Array<{ name: string; score: number }>;
    };
    expect(scInit.machineId).toBe('space_cadet');
    expect(scInit.entries).toEqual([]);

    const bmInitRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores?machine=batman_1991'),
    );
    const bmInit = (await bmInitRes!.json()) as {
      entries: Array<{ name: string; score: number }>;
    };
    expect(bmInit.entries).toEqual([]);

    // 2. Issue a session for space_cadet
    const sessRes = await callApi(
      new Request('https://arcade.senkrov.com/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({ machineId: 'space_cadet' }),
      }),
    );
    expect(sessRes!.status).toBe(201);
    const session = (await sessRes!.json()) as {
      sessionId: string;
      machineId: string;
      issuedAt: number;
      expiresAt: number;
      token: string;
    };
    expect(session.machineId).toBe('space_cadet');
    expect(session.token.split('.')).toHaveLength(2);

    // Direct HMAC verification helper checks
    const verified = await verifySessionToken(session.token, TEST_SECRET);
    expect(verified?.sid).toBe(session.sessionId);
    expect(await verifySessionToken(session.token, 'wrong-secret')).toBeNull();

    // Tampered signature rejected (401)
    const tamperedSig = `${session.token.slice(0, -4)}AAAA`;
    nowMs += 15_000;
    const tamperedRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'HACK',
          score: 500_000,
          runDurationMs: 14_000,
          token: tamperedSig,
        }),
      }),
    );
    expect(tamperedRes!.status).toBe(401);

    // Machine mismatch rejected (403)
    const mismatchRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.10' },
        body: JSON.stringify({
          machineId: 'batman_1991',
          name: 'WRONG',
          score: 500_000,
          runDurationMs: 14_000,
          token: session.token,
        }),
      }),
    );
    expect(mismatchRes!.status).toBe(403);

    // Concurrent single-use replay race: 5 simultaneous POSTs with identical valid token -> strictly 1 succeeds, 4 get 409!
    const concurrentResults = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        callApi(
          new Request('https://arcade.senkrov.com/api/scores', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': `198.51.100.${20 + idx}`,
            },
            body: JSON.stringify({
              machineId: 'space_cadet',
              name: 'ACE',
              score: 1_250_000,
              runDurationMs: 14_000,
              token: session.token,
            }),
          }),
        ),
      ),
    );
    const statuses = concurrentResults.map((r) => r!.status).sort();
    expect(statuses).toEqual([200, 409, 409, 409, 409]);

    // Sequential replay of consumed session -> 409
    const replayRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.30' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'ACE',
          score: 1_250_000,
          runDurationMs: 14_000,
          token: session.token,
        }),
      }),
    );
    expect(replayRes!.status).toBe(409);

    // Expired session rejected (401)
    const expSessRes = await callApi(
      new Request('https://arcade.senkrov.com/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
        body: JSON.stringify({ machineId: 'space_cadet' }),
      }),
    );
    const expSess = (await expSessRes!.json()) as { token: string };
    nowMs += 3 * 60 * 60 * 1000; // +3 hours (> 2h TTL)
    const expiredSubmitRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.31' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'LATE',
          score: 100_000,
          runDurationMs: 60_000,
          token: expSess.token,
        }),
      }),
    );
    expect(expiredSubmitRes!.status).toBe(401);

    // Forged token signed with right secret but never issued in D1 -> 401
    const forgedToken = await signSessionToken(
      {
        v: 1,
        sid: '00000000-0000-4000-8000-000000000999',
        mid: 'space_cadet',
        iat: nowMs - 20_000,
        exp: nowMs + 60_000,
      },
      TEST_SECRET,
    );
    const unknownRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.32' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'GHOST',
          score: 100_000,
          runDurationMs: 18_000,
          token: forgedToken,
        }),
      }),
    );
    expect(unknownRes!.status).toBe(401);
  });

  it('2. Rejects impossible score-per-second spikes, inflated duration, too-short sessions, malformed payloads & enforces per-IP rate limiting', async () => {
    const { db } = await createTempSqliteD1();
    let nowMs = 1_796_300_000_000;

    const callApi = (req: Request, maxPosts = 15) =>
      handleScoreApiRequest(req, db, {
        signingSecret: TEST_SECRET,
        nowFn: () => nowMs,
        maxScorePostsPerWindow: maxPosts,
      });

    const makeSession = async (machineId: string, ip = '203.0.113.5') => {
      const res = await callApi(
        new Request('https://arcade.senkrov.com/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ machineId }),
        }),
      );
      return ((await res!.json()) as { token: string }).token;
    };

    // 1. Session too short (< 1.5s) -> 422
    const tokShort = await makeSession('space_cadet');
    nowMs += 400;
    const shortRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'FAST',
          score: 50_000,
          runDurationMs: 300,
          token: tokShort,
        }),
      }),
    );
    expect(shortRes!.status).toBe(422);

    // 2. Reported runDurationMs exceeds elapsed server session time -> 422
    const tokInflated = await makeSession('space_cadet');
    nowMs += 4_000;
    const inflatedRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'LIAR',
          score: 500_000,
          runDurationMs: 300_000, // claims 5 min on a 4s session!
          token: tokInflated,
        }),
      }),
    );
    expect(inflatedRes!.status).toBe(422);

    // 3. Impossible score-per-second spike on Space Cadet (50M in 5s) -> 422
    const tokSpikeSc = await makeSession('space_cadet');
    nowMs += 5_000;
    const spikeScRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'CHEAT',
          score: 50_000_000,
          runDurationMs: 4_800,
          token: tokSpikeSc,
        }),
      }),
    );
    expect(spikeScRes!.status).toBe(422);

    // 4. Impossible score-per-second spike on Batman (200M in 5s) -> 422
    const tokSpikeBm = await makeSession('batman_1991');
    nowMs += 5_000;
    const spikeBmRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' },
        body: JSON.stringify({
          machineId: 'batman_1991',
          name: 'CHEAT',
          score: 200_000_000,
          runDurationMs: 4_800,
          token: tokSpikeBm,
        }),
      }),
    );
    expect(spikeBmRes!.status).toBe(422);

    // 5. Realistic high Batman score (95M in 185s) -> 200 accepted!
    const tokRealBm = await makeSession('batman_1991', '203.0.113.6');
    nowMs += 190_000;
    const realBmRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.6' },
        body: JSON.stringify({
          machineId: 'batman_1991',
          initials: '  \u0007BRUCE\t  WAYNE  ',
          score: 95_000_000,
          runDurationMs: 185_000,
          token: tokRealBm,
        }),
      }),
    );
    expect(realBmRes!.status).toBe(200);
    const realBmJson = (await realBmRes!.json()) as {
      rank: number;
      entry: { name: string; score: number };
    };
    expect(realBmJson.entry.name).toBe('BRUCE WAYNE');
    expect(realBmJson.rank).toBe(1);

    // 6. Malformed initials type & invalid score -> 400
    const tokBad = await makeSession('space_cadet', '203.0.113.7');
    nowMs += 3_000;
    const badNameRes = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: { bad: true },
          score: 10_000,
          runDurationMs: 2_000,
          token: tokBad,
        }),
      }),
    );
    expect(badNameRes!.status).toBe(400);

    // 7. Per-IP rate limiting -> returns 429 with Retry-After once window exceeded
    const rlIp = '203.0.113.99';
    for (let i = 0; i < 3; i++) {
      const r = await callApi(
        new Request('https://arcade.senkrov.com/api/scores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': rlIp },
          body: JSON.stringify({ machineId: 'space_cadet' }),
        }),
        3,
      );
      expect(r!.status).toBe(401);
    }
    const limited = await callApi(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': rlIp },
        body: JSON.stringify({ machineId: 'space_cadet' }),
      }),
      3,
    );
    expect(limited!.status).toBe(429);
    expect(Number(limited!.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });

  it('3. Persists scores & consumed sessions across D1 restarts and survives non-destructive migration & schema re-runs with zero duplicates', async () => {
    const { db: db1, dbPath } = await createTempSqliteD1();
    const migrationSql = await fs.readFile(
      path.resolve(process.cwd(), 'migrations/0001_init_scores.sql'),
      'utf8',
    );
    await db1.execScript(migrationSql);

    let nowMs = 1_796_400_000_000;
    const sessRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ machineId: 'space_cadet' }),
      }),
      db1,
      { signingSecret: TEST_SECRET, nowFn: () => nowMs },
    );
    const { token } = (await sessRes!.json()) as { token: string };

    nowMs += 30_000;
    const postRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'PERSIST',
          score: 3_100_000,
          runDurationMs: 28_000,
          token,
        }),
      }),
      db1,
      { signingSecret: TEST_SECRET, nowFn: () => nowMs },
    );
    expect(postRes!.status).toBe(200);

    // Completely shut down DB #1 to simulate Worker restart / redeploy
    await db1.close();

    // Open fresh SQLite D1 connection to the same disk file, re-apply migration AND force startup guard!
    const db2 = new PersistentSqliteD1(dbPath);
    openDbs.push(db2);
    await db2.execScript(migrationSql);
    await ensureScoreSchema(db2, true);

    // Verify player score persisted AND schema re-runs neither wipe nor inject baseline records
    const scRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores?machine=space_cadet'),
      db2,
      { signingSecret: TEST_SECRET, nowFn: () => nowMs + 1000 },
    );
    expect(scRes!.status).toBe(200);
    const scData = (await scRes!.json()) as {
      entries: Array<{ name: string; score: number }>;
    };
    expect(scData.entries.map((e) => e.name)).toEqual(['PERSIST']);
    expect(scData.entries[0].score).toBe(3_100_000);

    const totalCountRow = await db2
      .prepare('SELECT COUNT(*) AS cnt FROM high_scores')
      .first<{ cnt: number }>();
    expect(totalCountRow?.cnt).toBe(BASELINE_SEED_RECORDS.length + 1);
    expect(totalCountRow?.cnt).toBe(1);

    // Verify consumed session remains consumed across restart (replay still blocked with 409!)
    const replayAfterRestart = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'PERSIST',
          score: 3_100_000,
          runDurationMs: 28_000,
          token,
        }),
      }),
      db2,
      { signingSecret: TEST_SECRET, nowFn: () => nowMs + 2000 },
    );
    expect(replayAfterRestart!.status).toBe(409);
  });

  it('4. HighScoreStore caches leaderboard in localStorage and queues/retries signed submissions across mobile connectivity drops', async () => {
    const { db } = await createTempSqliteD1();
    let nowMs = 1_796_500_000_000;
    let simulateOffline = false;

    const workerFetch: typeof fetch = async (input, init) => {
      if (simulateOffline) {
        throw new Error('Network request failed (simulated mobile tunnel drop)');
      }
      const url = typeof input === 'string' ? `https://arcade.senkrov.com${input}` : String(input);
      const req = new Request(url, init);
      const res = await handleScoreApiRequest(req, db, {
        signingSecret: TEST_SECRET,
        nowFn: () => nowMs,
      });
      return res ?? new Response('Not found', { status: 404 });
    };

    const storage = new MemoryStorage();
    const store = new HighScoreStore(storage, 'sc_resilience_v1', {
      machineId: 'space_cadet',
      deferSaveUntilNamed: true,
      apiBaseUrl: '/api',
      fetchFn: workerFetch,
    });

    // Submit one online baseline run so server holds ['PILOT']
    const firstSession = await store.beginSession();
    expect(firstSession).not.toBeNull();
    nowMs += 40_000;
    const firstSubmit = await store.submitNamedScore('PILOT', 2_000_000, 38_000);
    expect(firstSubmit.qualified).toBe(true);

    // Sync caches server leaderboard in localStorage
    const initial = await store.syncFromServer();
    expect(initial.map((e) => e.name)).toEqual(['PILOT']);

    // A brand-new store constructed from the same storage renders cached leaderboard instantaneously before fetch!
    const instantStore = new HighScoreStore(storage, 'sc_resilience_v1', {
      machineId: 'space_cadet',
      fetchFn: undefined,
    });
    expect(instantStore.getEntries().map((e) => e.name)).toEqual(['PILOT']);

    // Start a run online -> receives signed session token
    const session = await store.beginSession();
    expect(session).not.toBeNull();

    // Connectivity drops mid-game before player finishes and submits score!
    nowMs += 45_000;
    simulateOffline = true;

    const offlineSubmit = await store.submitNamedScore('SIGNAL', 1_500_000, 42_000);
    expect(offlineSubmit.qualified).toBe(true);
    expect(store.getPendingSubmissionCount()).toBe(1);

    // Server does NOT have SIGNAL yet while offline
    simulateOffline = false;
    const beforeFlushRes = await workerFetch('/api/scores?machine=space_cadet');
    const beforeFlush = (await beforeFlushRes.json()) as { entries: Array<{ name: string }> };
    expect(beforeFlush.entries.some((e) => e.name === 'SIGNAL')).toBe(false);

    // Reconnect: syncFromServer() flushes pending signed submission to D1 and refreshes leaderboard!
    const syncedAfterReconnect = await store.syncFromServer();
    expect(store.getPendingSubmissionCount()).toBe(0);
    expect(syncedAfterReconnect.map((e) => e.name)).toEqual(['PILOT', 'SIGNAL']);
  });
});
