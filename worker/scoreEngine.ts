export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; meta?: { changes?: number } }>;
  run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike<TStmt extends D1PreparedStatementLike = D1PreparedStatementLike> {
  prepare(query: string): TStmt;
  batch<T = Record<string, unknown>>(
    statements: TStmt[],
  ): Promise<Array<{ results?: T[]; success?: boolean; meta?: { changes?: number } }>>;
}

export interface ScoreApiEntry {
  name: string;
  score: number;
  runDurationMs: number;
  dateSet: string;
}

export interface SessionTokenClaims {
  v: 1;
  sid: string;
  mid: string;
  iat: number;
  exp: number;
}

export interface ArcadeMetaBounds {
  maxStage: number;
  minMsPerClearedStage: number;
  stageDurationGraceMs: number;
  maxPointsPerStage: number;
  maxBonusPerChallengingStage: number;
  baseStageScoreAllowance: number;
}

export interface VideoPokerMetaBounds {
  minHandsPlayed: number;
  startingCredits: number;
  maxCreditsPerHand: number;
}

export interface ArcadeScoreMeta {
  stage?: number;
  shotsFired?: number;
  hits?: number;
  challengingStagesCleared?: number;
  dualFighterRescues?: number;
  handsPlayed?: number;
  royalFlushes?: number;
  pausedDurationMs?: number;
}

export interface MachineScoreLimits {
  maxSingleScore: number;
  baseBurstAllowance: number;
  maxPointsPerSecond: number;
  /** Optional per-machine session TTL override (e.g. 4h for auto-pausing upright CRT cabinets). */
  sessionTtlMs?: number;
  arcadeMetaBounds?: ArcadeMetaBounds;
  videoPokerMetaBounds?: VideoPokerMetaBounds;
}

export interface ScoreEngineConfig {
  signingSecret?: string;
  nowFn?: () => number;
  sessionTtlMs?: number;
  minSessionElapsedMs?: number;
  maxDurationDriftMs?: number;
  rateLimitWindowMs?: number;
  maxSessionsPerWindow?: number;
  maxScorePostsPerWindow?: number;
  waitUntil?: (promise: Promise<unknown>) => void;
}

const MAX_LEADERBOARD_ENTRIES = 10;
const MAX_BODY_BYTES = 16 * 1024;
const MACHINE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours for continuous pinball sessions
const DEFAULT_MIN_SESSION_ELAPSED_MS = 1_500; // 1.5s minimum wall-clock play time
const DEFAULT_MAX_DURATION_DRIFT_MS = 5_000; // 5s tolerance for clock/frame jitter
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const DEFAULT_MAX_SESSIONS_PER_WINDOW = 30;
const DEFAULT_MAX_SCORE_POSTS_PER_WINDOW = 15;
const LOCAL_DEV_FALLBACK_KEY = 'arcade-local-dev-ephemeral-signing-key-v1';

const MACHINE_SCORE_LIMITS: Readonly<Record<string, MachineScoreLimits>> = {
  space_cadet: {
    maxSingleScore: 250_000_000,
    baseBurstAllowance: 750_000,
    maxPointsPerSecond: 250_000,
  },
  batman_1991: {
    maxSingleScore: 2_500_000_000,
    baseBurstAllowance: 15_000_000,
    maxPointsPerSecond: 3_500_000,
  },
  galaga_1981: {
    maxSingleScore: 2_500_000,
    baseBurstAllowance: 12_500,
    maxPointsPerSecond: 2_200,
    sessionTtlMs: 4 * 60 * 60 * 1000, // 4 hours so auto-paused upright CRT runs resume cleanly
    arcadeMetaBounds: {
      maxStage: 255,
      minMsPerClearedStage: 6_000,
      stageDurationGraceMs: 8_000,
      maxPointsPerStage: 45_000,
      maxBonusPerChallengingStage: 18_000,
      baseStageScoreAllowance: 20_000,
    },
  },
  video_poker: {
    maxSingleScore: 1_000_000,
    baseBurstAllowance: 5_000,
    maxPointsPerSecond: 1_500,
    sessionTtlMs: 4 * 60 * 60 * 1000,
    videoPokerMetaBounds: {
      minHandsPlayed: 1,
      startingCredits: 100,
      maxCreditsPerHand: 4_000,
    },
  },
};

const DEFAULT_SCORE_LIMITS: MachineScoreLimits = {
  maxSingleScore: 250_000_000,
  baseBurstAllowance: 2_000_000,
  maxPointsPerSecond: 500_000,
};

export interface BaselineSeedRecord {
  id: string;
  machineId: string;
  name: string;
  score: number;
  runDurationMs: number;
  dateSet: string;
  createdAt: number;
}

export const BASELINE_SEED_RECORDS: readonly BaselineSeedRecord[] = [];

const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS high_scores (
    id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    player_name TEXT NOT NULL,
    score INTEGER NOT NULL,
    run_duration_ms INTEGER NOT NULL,
    date_set TEXT NOT NULL,
    session_id TEXT UNIQUE,
    is_seed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_high_scores_machine_rank
    ON high_scores (machine_id, score DESC, date_set DESC)`,
  `CREATE TABLE IF NOT EXISTS game_sessions (
    session_id TEXT PRIMARY KEY,
    machine_id TEXT NOT NULL,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    client_ip_hash TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_game_sessions_expires
    ON game_sessions (expires_at)`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket_key TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    request_count INTEGER NOT NULL
  )`,
];

const initializedDbs = new WeakSet<D1DatabaseLike>();
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function sanitizePlayerName(rawName: unknown): string {
  const str = typeof rawName === 'string' ? rawName : '';
  const cleaned = str
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
    .trim();
  return cleaned.length > 0 ? cleaned : 'PLAYER';
}

export function getMachineScoreLimits(machineId: string): MachineScoreLimits {
  return MACHINE_SCORE_LIMITS[machineId] ?? DEFAULT_SCORE_LIMITS;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64url: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) {
    return null;
  }
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function signSessionToken(
  claims: SessionTokenClaims,
  secret: string,
): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const key = await importHmacKey(secret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = toBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifySessionToken(
  token: string,
  secret: string,
): Promise<SessionTokenClaims | null> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 2048) {
    return null;
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return null;
  }

  const key = await importHmacKey(secret);
  const sigView = new Uint8Array(sigBytes.byteLength);
  sigView.set(sigBytes);
  const payloadBytes = encoder.encode(payloadB64);
  const valid = await crypto.subtle.verify('HMAC', key, sigView, payloadBytes);
  if (!valid) {
    return null;
  }

  const decodedBytes = fromBase64Url(payloadB64);
  if (!decodedBytes) {
    return null;
  }

  try {
    const parsed = JSON.parse(decoder.decode(decodedBytes)) as Partial<SessionTokenClaims>;
    if (
      parsed.v !== 1 ||
      typeof parsed.sid !== 'string' ||
      parsed.sid.length < 8 ||
      parsed.sid.length > 128 ||
      typeof parsed.mid !== 'string' ||
      !MACHINE_ID_PATTERN.test(parsed.mid) ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    return {
      v: 1,
      sid: parsed.sid,
      mid: parsed.mid,
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

async function hashClientIp(ip: string, secret: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(`${secret}:${ip}`));
  return toBase64Url(new Uint8Array(digest)).slice(0, 24);
}

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  const forwarded = request.headers.get('X-Forwarded-For');
  if (forwarded && forwarded.trim().length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return 'unknown';
}

function jsonResponse(
  payload: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readBoundedJsonObject(
  request: Request,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLen = Number(contentLengthHeader);
    if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY_BYTES) {
      return { ok: false, status: 413, error: 'Request body too large' };
    }
  }

  if (!request.body) {
    return { ok: false, status: 400, error: 'Empty JSON body' };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, error: 'Request body too large' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    return { ok: false, status: 400, error: 'Empty JSON body' };
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const rawText = decoder.decode(merged);
  if (!rawText.trim()) {
    return { ok: false, status: 400, error: 'Empty JSON body' };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'JSON body must be an object' };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: 'Malformed JSON body' };
  }
}

/**
 * Idempotent startup guard ensuring schema tables and indexes exist
 * without ever dropping, wiping, or overwriting existing scores.
 */
export async function ensureScoreSchema<TStmt extends D1PreparedStatementLike>(
  db: D1DatabaseLike<TStmt>,
  force = false,
): Promise<void> {
  if (!force && initializedDbs.has(db as D1DatabaseLike)) {
    return;
  }

  const statements: TStmt[] = SCHEMA_STATEMENTS.map((sql) => db.prepare(sql));
  await db.batch(statements);
  initializedDbs.add(db as D1DatabaseLike);
}

async function checkAndIncrementRateLimit<TStmt extends D1PreparedStatementLike>(
  db: D1DatabaseLike<TStmt>,
  bucketKey: string,
  nowMs: number,
  windowMs: number,
  maxRequests: number,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_start, request_count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket_key) DO UPDATE SET
         request_count = CASE
           WHEN rate_limits.window_start = excluded.window_start
             THEN rate_limits.request_count + 1
           ELSE 1
         END,
         window_start = excluded.window_start
       RETURNING request_count, window_start`,
    )
    .bind(bucketKey, windowStart)
    .first<{ request_count: number; window_start: number }>();

  const count = row?.request_count ?? 1;
  if (count > maxRequests) {
    const retryMs = Math.max(1_000, windowStart + windowMs - nowMs);
    return { allowed: false, retryAfterSec: Math.ceil(retryMs / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function scheduleCleanup<TStmt extends D1PreparedStatementLike>(
  db: D1DatabaseLike<TStmt>,
  nowMs: number,
  windowMs: number,
  waitUntil?: (promise: Promise<unknown>) => void,
): void {
  if (!waitUntil) return;
  const expiredCutoff = nowMs - 60_000;
  const rateCutoff = nowMs - windowMs * 5;
  waitUntil(
    db
      .batch([
        db.prepare('DELETE FROM game_sessions WHERE expires_at < ?').bind(expiredCutoff) as TStmt,
        db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(rateCutoff) as TStmt,
      ])
      .catch(() => {
        // Non-critical housekeeping failure should never impact requests
      }),
  );
}

interface ScoreRow {
  id?: string;
  machine_id?: string;
  player_name: string;
  score: number;
  run_duration_ms: number;
  date_set: string;
}

function rowToEntry(row: ScoreRow): ScoreApiEntry {
  return {
    name: sanitizePlayerName(row.player_name),
    score: Math.max(0, Math.round(Number(row.score))),
    runDurationMs: Math.max(0, Math.round(Number(row.run_duration_ms))),
    dateSet: String(row.date_set),
  };
}

export function parseArcadeScoreMeta(
  raw: unknown,
): { ok: true; meta: ArcadeScoreMeta | undefined } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, meta: undefined };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Invalid arcade telemetry metadata payload.' };
  }
  const obj = raw as Record<string, unknown>;
  const meta: ArcadeScoreMeta = {};

  const parseNonNegInt = (
    field: keyof ArcadeScoreMeta,
    minVal = 0,
  ): { ok: true } | { ok: false; error: string } => {
    const v = obj[field];
    if (v === undefined || v === null) return { ok: true };
    if (typeof v !== 'number' || !Number.isFinite(v) || v < minVal) {
      return { ok: false, error: `Invalid arcade metadata field: ${field}.` };
    }
    meta[field] = Math.round(v);
    return { ok: true };
  };

  for (const [field, minVal] of [
    ['stage', 1],
    ['shotsFired', 0],
    ['hits', 0],
    ['challengingStagesCleared', 0],
    ['dualFighterRescues', 0],
    ['handsPlayed', 0],
    ['royalFlushes', 0],
    ['pausedDurationMs', 0],
  ] as const) {
    const res = parseNonNegInt(field, minVal);
    if (!res.ok) return res;
  }

  return { ok: true, meta };
}

export function validatePlausibleScore(
  machineId: string,
  score: number,
  runDurationMs: number,
  serverElapsedMs: number,
  minSessionElapsedMs: number,
  maxDurationDriftMs: number,
  meta?: ArcadeScoreMeta,
): { ok: true } | { ok: false; error: string } {
  if (serverElapsedMs < minSessionElapsedMs) {
    return {
      ok: false,
      error: 'Game session too short to submit a verified score.',
    };
  }

  const maxAllowedDuration = Math.max(
    serverElapsedMs + maxDurationDriftMs,
    serverElapsedMs * 1.15 + maxDurationDriftMs,
  );
  if (runDurationMs > maxAllowedDuration) {
    return {
      ok: false,
      error: 'Reported run duration exceeds elapsed server session time.',
    };
  }

  // Pause-aware total session sanity: active + paused duration cannot exceed server wall clock
  if (
    meta?.pausedDurationMs !== undefined &&
    runDurationMs + meta.pausedDurationMs > maxAllowedDuration + maxDurationDriftMs
  ) {
    return {
      ok: false,
      error: 'Reported active and paused duration exceeds elapsed server session time.',
    };
  }

  const limits = getMachineScoreLimits(machineId);
  if (score > limits.maxSingleScore) {
    return {
      ok: false,
      error: `Score exceeds maximum plausible ceiling for ${machineId}.`,
    };
  }

  // Always rate-limit against active gameplay time (never inflated by pause time)
  const effectiveMs = Math.min(serverElapsedMs, Math.max(runDurationMs, 1_000));
  const effectiveSec = Math.max(1, effectiveMs / 1000);
  const maxRateScore = limits.baseBurstAllowance + effectiveSec * limits.maxPointsPerSecond;
  if (score > maxRateScore) {
    return {
      ok: false,
      error: 'Score-per-second rate exceeds plausible gameplay bounds.',
    };
  }

  // Optional upright-arcade wave/accuracy sanity checks (pause-aware via effectiveMs)
  const bounds = limits.arcadeMetaBounds;
  if (bounds && meta) {
    if (meta.hits !== undefined && meta.shotsFired !== undefined && meta.hits > meta.shotsFired) {
      return {
        ok: false,
        error: 'Reported hits cannot exceed shots fired.',
      };
    }

    if (meta.stage !== undefined) {
      if (meta.stage < 1 || meta.stage > bounds.maxStage) {
        return {
          ok: false,
          error: `Reported stage is outside plausible bounds for ${machineId}.`,
        };
      }

      const clearedStages = Math.max(0, meta.stage - 1);
      const minRequiredActiveMs = clearedStages * bounds.minMsPerClearedStage;
      if (minRequiredActiveMs > effectiveMs + bounds.stageDurationGraceMs) {
        return {
          ok: false,
          error: 'Reported stage progression exceeds plausible active play duration.',
        };
      }

      const challengingCleared = meta.challengingStagesCleared ?? Math.floor(meta.stage / 4);
      const maxPossibleChallenging = Math.floor(meta.stage / 4) + 1;
      if (challengingCleared > maxPossibleChallenging) {
        return {
          ok: false,
          error: 'Reported challenging stages cleared exceeds reached stage count.',
        };
      }

      const maxStageScore =
        bounds.baseStageScoreAllowance +
        meta.stage * bounds.maxPointsPerStage +
        challengingCleared * bounds.maxBonusPerChallengingStage;
      if (score > maxStageScore) {
        return {
          ok: false,
          error: 'Score exceeds plausible ceiling for the reported stage.',
        };
      }
    }
  }

  const vpBounds = limits.videoPokerMetaBounds;
  if (vpBounds && meta) {
    if (meta.handsPlayed !== undefined && meta.handsPlayed < vpBounds.minHandsPlayed) {
      return {
        ok: false,
        error: 'At least one hand must be played before cashing out.',
      };
    }
    if (meta.hits !== undefined && meta.handsPlayed !== undefined && meta.hits > meta.handsPlayed) {
      return {
        ok: false,
        error: 'Reported winning hands cannot exceed hands played.',
      };
    }
    if (
      meta.royalFlushes !== undefined &&
      meta.handsPlayed !== undefined &&
      meta.royalFlushes > meta.handsPlayed
    ) {
      return {
        ok: false,
        error: 'Reported royal flushes cannot exceed hands played.',
      };
    }
    if (meta.handsPlayed !== undefined) {
      const maxStack =
        vpBounds.startingCredits + meta.handsPlayed * vpBounds.maxCreditsPerHand;
      if (score > maxStack) {
        return {
          ok: false,
          error: 'Score exceeds plausible Video Poker payout ceiling for hands played.',
        };
      }
    }
  }

  return { ok: true };
}

export async function handleScoreApiRequest<TStmt extends D1PreparedStatementLike>(
  request: Request,
  db: D1DatabaseLike<TStmt>,
  config: ScoreEngineConfig = {},
): Promise<Response | null> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  const isSessionsRoute = pathname === '/api/sessions' || pathname === '/api/sessions/';
  const isRootScores = pathname === '/api/scores' || pathname === '/api/scores/';
  const isMachineScores = !isRootScores && pathname.startsWith('/api/scores/');

  if (!isSessionsRoute && !isRootScores && !isMachineScores) {
    return null;
  }

  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  await ensureScoreSchema(db);

  const nowMs = (config.nowFn ?? Date.now)();
  const signingSecret =
    config.signingSecret && config.signingSecret.trim().length > 0
      ? config.signingSecret.trim()
      : LOCAL_DEV_FALLBACK_KEY;
  const minSessionElapsedMs = config.minSessionElapsedMs ?? DEFAULT_MIN_SESSION_ELAPSED_MS;
  const maxDurationDriftMs = config.maxDurationDriftMs ?? DEFAULT_MAX_DURATION_DRIFT_MS;
  const rateWindowMs = config.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;
  const maxSessionsPerWindow = config.maxSessionsPerWindow ?? DEFAULT_MAX_SESSIONS_PER_WINDOW;
  const maxScorePostsPerWindow = config.maxScorePostsPerWindow ?? DEFAULT_MAX_SCORE_POSTS_PER_WINDOW;

  // ---------------------------------------------------------------------------
  // POST /api/sessions — Issue signed short-lived single-use game session token
  // ---------------------------------------------------------------------------
  if (isSessionsRoute) {
    if (method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    const ipHash = await hashClientIp(extractClientIp(request), signingSecret);
    const rate = await checkAndIncrementRateLimit(
      db,
      `sessions:${ipHash}`,
      nowMs,
      rateWindowMs,
      maxSessionsPerWindow,
    );
    if (!rate.allowed) {
      return jsonResponse(
        { error: 'Too many session requests. Please wait a moment.' },
        429,
        { 'Retry-After': String(rate.retryAfterSec) },
      );
    }

    const bodyRes = await readBoundedJsonObject(request);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.error }, bodyRes.status);
    }

    const rawMachine = bodyRes.data.machineId ?? bodyRes.data.machine;
    if (typeof rawMachine !== 'string' || !MACHINE_ID_PATTERN.test(rawMachine)) {
      return jsonResponse({ error: 'Invalid or missing machineId' }, 400);
    }

    const sessionId = crypto.randomUUID();
    const issuedAt = nowMs;
    const machineLimits = getMachineScoreLimits(rawMachine);
    const effectiveSessionTtlMs =
      config.sessionTtlMs ?? machineLimits.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    const expiresAt = issuedAt + effectiveSessionTtlMs;
    const claims: SessionTokenClaims = {
      v: 1,
      sid: sessionId,
      mid: rawMachine,
      iat: issuedAt,
      exp: expiresAt,
    };
    const token = await signSessionToken(claims, signingSecret);

    await db
      .prepare(
        `INSERT INTO game_sessions (session_id, machine_id, issued_at, expires_at, consumed_at, client_ip_hash)
         VALUES (?, ?, ?, ?, NULL, ?)`,
      )
      .bind(sessionId, rawMachine, issuedAt, expiresAt, ipHash)
      .run();

    scheduleCleanup(db, nowMs, rateWindowMs, config.waitUntil);

    return jsonResponse(
      {
        sessionId,
        machineId: rawMachine,
        issuedAt,
        expiresAt,
        token,
      },
      201,
    );
  }

  // ---------------------------------------------------------------------------
  // GET /api/scores?machine=<id> | GET /api/scores/:machineId | GET /api/scores
  // ---------------------------------------------------------------------------
  let pathMachineId: string | null = null;
  if (isMachineScores) {
    const encoded = pathname.slice('/api/scores/'.length).replace(/\/+$/, '');
    try {
      pathMachineId = decodeURIComponent(encoded);
    } catch {
      return jsonResponse({ error: 'Invalid machineId encoding' }, 400);
    }
    if (!MACHINE_ID_PATTERN.test(pathMachineId)) {
      return jsonResponse({ error: 'Invalid machineId' }, 400);
    }
  }

  if (method === 'GET') {
    const queryMachine = url.searchParams.get('machine') ?? url.searchParams.get('machineId');
    const targetMachine = pathMachineId ?? queryMachine;

    if (targetMachine !== null) {
      if (!MACHINE_ID_PATTERN.test(targetMachine)) {
        return jsonResponse({ error: 'Invalid machineId' }, 400);
      }
      const res = await db
        .prepare(
          `SELECT player_name, score, run_duration_ms, date_set
           FROM high_scores
           WHERE machine_id = ?
           ORDER BY score DESC, date_set DESC
           LIMIT ?`,
        )
        .bind(targetMachine, MAX_LEADERBOARD_ENTRIES)
        .all<ScoreRow>();

      return jsonResponse({
        machineId: targetMachine,
        entries: (res.results ?? []).map(rowToEntry),
      });
    }

    // All machines Top 10 grouped map (backward compatibility with GET /api/scores)
    const allRes = await db
      .prepare(
        `SELECT machine_id, player_name, score, run_duration_ms, date_set
         FROM (
           SELECT
             machine_id,
             player_name,
             score,
             run_duration_ms,
             date_set,
             ROW_NUMBER() OVER (
               PARTITION BY machine_id
               ORDER BY score DESC, date_set DESC
             ) AS rn
           FROM high_scores
         )
         WHERE rn <= ?
         ORDER BY machine_id ASC, score DESC, date_set DESC`,
      )
      .bind(MAX_LEADERBOARD_ENTRIES)
      .all<ScoreRow>();

    const leaderboards: Record<string, ScoreApiEntry[]> = {};
    for (const row of allRes.results ?? []) {
      const mid = row.machine_id;
      if (!mid) continue;
      if (!leaderboards[mid]) {
        leaderboards[mid] = [];
      }
      leaderboards[mid].push(rowToEntry(row));
    }

    return jsonResponse({ leaderboards });
  }

  // ---------------------------------------------------------------------------
  // POST /api/scores (or POST /api/scores/:machineId) — Verified submission
  // ---------------------------------------------------------------------------
  if (method === 'POST') {
    const ipHash = await hashClientIp(extractClientIp(request), signingSecret);
    const rate = await checkAndIncrementRateLimit(
      db,
      `scores:${ipHash}`,
      nowMs,
      rateWindowMs,
      maxScorePostsPerWindow,
    );
    if (!rate.allowed) {
      return jsonResponse(
        { error: 'Rate limit exceeded. Please wait before submitting another score.' },
        429,
        { 'Retry-After': String(rate.retryAfterSec) },
      );
    }

    const bodyRes = await readBoundedJsonObject(request);
    if (!bodyRes.ok) {
      return jsonResponse({ error: bodyRes.error }, bodyRes.status);
    }
    const body = bodyRes.data;

    const bodyMachineRaw = body.machineId ?? body.machine;
    if (bodyMachineRaw !== undefined && typeof bodyMachineRaw !== 'string') {
      return jsonResponse({ error: 'Invalid machineId' }, 400);
    }
    if (pathMachineId && bodyMachineRaw && pathMachineId !== bodyMachineRaw) {
      return jsonResponse({ error: 'Path machineId does not match body machineId' }, 400);
    }
    const machineId = pathMachineId ?? bodyMachineRaw ?? '';
    if (!MACHINE_ID_PATTERN.test(machineId)) {
      return jsonResponse({ error: 'Invalid or missing machineId' }, 400);
    }

    const rawToken =
      typeof body.token === 'string'
        ? body.token
        : typeof body.sessionToken === 'string'
          ? body.sessionToken
          : request.headers.get('X-Pinball-Session') ?? '';

    if (!rawToken) {
      return jsonResponse({ error: 'Missing signed game session token' }, 401);
    }

    const claims = await verifySessionToken(rawToken, signingSecret);
    if (!claims) {
      return jsonResponse({ error: 'Invalid or tampered game session token' }, 401);
    }

    if (claims.mid !== machineId) {
      return jsonResponse({ error: 'Session token does not match machineId' }, 403);
    }

    if (nowMs > claims.exp) {
      return jsonResponse({ error: 'Game session token has expired' }, 401);
    }

    if (claims.iat > nowMs + 5_000) {
      return jsonResponse({ error: 'Invalid session issue timestamp' }, 401);
    }

    const rawName = body.name ?? body.initials;
    if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
      return jsonResponse({ error: 'Invalid player name/initials' }, 400);
    }

    const rawScore = body.score;
    const rawDuration = body.runDurationMs ?? body.durationMs;
    const validScore =
      typeof rawScore === 'number' &&
      Number.isFinite(rawScore) &&
      rawScore > 0 &&
      Math.round(rawScore) > 0;
    const validDuration =
      typeof rawDuration === 'number' &&
      Number.isFinite(rawDuration) &&
      rawDuration >= 0;

    if (!validScore || !validDuration) {
      return jsonResponse(
        {
          error:
            'Invalid score payload: score must be a finite positive number and runDurationMs must be >= 0.',
        },
        400,
      );
    }

    const metaRes = parseArcadeScoreMeta(body.meta ?? body.arcadeMeta);
    if (!metaRes.ok) {
      return jsonResponse({ error: metaRes.error }, 400);
    }

    const roundedScore = Math.round(rawScore);
    const roundedDuration = Math.round(rawDuration);
    const serverElapsedMs = Math.max(0, nowMs - claims.iat);

    const plausibility = validatePlausibleScore(
      machineId,
      roundedScore,
      roundedDuration,
      serverElapsedMs,
      minSessionElapsedMs,
      maxDurationDriftMs,
      metaRes.meta,
    );
    if (!plausibility.ok) {
      return jsonResponse({ error: plausibility.error }, 422);
    }

    const sanitizedName = sanitizePlayerName(rawName);
    const scoreId = crypto.randomUUID();
    const dateSet = new Date(nowMs).toISOString();

    // Atomically verify unconsumed session, write score, consume session, and read Top 10 in one D1 batch
    const batchResults = await db.batch<ScoreRow>([
      db
        .prepare(
          `INSERT INTO high_scores
            (id, machine_id, player_name, score, run_duration_ms, date_set, session_id, is_seed, created_at)
           SELECT ?, ?, ?, ?, ?, ?, session_id, 0, ?
           FROM game_sessions
           WHERE session_id = ?
             AND machine_id = ?
             AND consumed_at IS NULL
             AND expires_at >= ?`,
        )
        .bind(
          scoreId,
          machineId,
          sanitizedName,
          roundedScore,
          roundedDuration,
          dateSet,
          nowMs,
          claims.sid,
          machineId,
          nowMs,
        ) as TStmt,
      db
        .prepare(
          `UPDATE game_sessions
           SET consumed_at = ?
           WHERE session_id = ?
             AND machine_id = ?
             AND consumed_at IS NULL
             AND expires_at >= ?`,
        )
        .bind(nowMs, claims.sid, machineId, nowMs) as TStmt,
      db
        .prepare(
          `SELECT id, player_name, score, run_duration_ms, date_set
           FROM high_scores
           WHERE machine_id = ?
           ORDER BY score DESC, date_set DESC
           LIMIT ?`,
        )
        .bind(machineId, MAX_LEADERBOARD_ENTRIES) as TStmt,
    ]);

    const insertedChanges = batchResults[0]?.meta?.changes ?? 0;
    if (insertedChanges !== 1) {
      const existingSession = await db
        .prepare(
          `SELECT machine_id, consumed_at, expires_at
           FROM game_sessions
           WHERE session_id = ?`,
        )
        .bind(claims.sid)
        .first<{ machine_id: string; consumed_at: number | null; expires_at: number }>();

      if (!existingSession) {
        return jsonResponse({ error: 'Unknown game session' }, 401);
      }
      if (existingSession.machine_id !== machineId) {
        return jsonResponse({ error: 'Session machine mismatch' }, 403);
      }
      if (existingSession.consumed_at !== null) {
        return jsonResponse({ error: 'Game session already consumed' }, 409);
      }
      if (existingSession.expires_at < nowMs) {
        return jsonResponse({ error: 'Game session expired' }, 401);
      }
      return jsonResponse({ error: 'Unable to verify game session' }, 409);
    }

    const topRows = batchResults[2]?.results ?? [];
    const entries = topRows.map(rowToEntry);
    const rankIdx = topRows.findIndex((r) => r.id === scoreId);
    const rank = rankIdx !== -1 ? rankIdx + 1 : null;

    const entry: ScoreApiEntry = {
      name: sanitizedName,
      score: roundedScore,
      runDurationMs: roundedDuration,
      dateSet,
    };

    scheduleCleanup(db, nowMs, rateWindowMs, config.waitUntil);

    return jsonResponse({
      machineId,
      qualified: rank !== null,
      rank,
      entry,
      entries,
    });
  }

  return jsonResponse({ error: 'Method not allowed' }, 405);
}
