import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_LEADERBOARD_ENTRIES = 10;
const MAX_BODY_BYTES = 16 * 1024;
const MACHINE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const DEFAULT_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const DEFAULT_MAX_DURATION_DRIFT_MS = 5_000;
const LOCAL_DEV_SIGNING_SECRET = 'arcade-local-dev-ephemeral-signing-key-v1';

const MACHINE_SCORE_LIMITS = {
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
    sessionTtlMs: 4 * 60 * 60 * 1000,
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

const DEFAULT_SCORE_LIMITS = {
  maxSingleScore: 250_000_000,
  baseBurstAllowance: 2_000_000,
  maxPointsPerSecond: 500_000,
};

/**
 * Strip ASCII/C1 control chars, collapse whitespace, and trim to 1..16 chars.
 * Falls back to 'PLAYER' if empty after trimming.
 *
 * @param {unknown} rawName
 * @returns {string}
 */
export function sanitizePlayerName(rawName) {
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

/**
 * Sort high score entries descending by score, tie-breaking with newer dateSet first.
 *
 * @param {Array<{ name?: string, score: number, runDurationMs: number, dateSet: string }>} list
 */
function sortAndTrimTop10(list) {
  return [...list]
    .filter(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        typeof item.score === 'number' &&
        Number.isFinite(item.score) &&
        typeof item.runDurationMs === 'number' &&
        Number.isFinite(item.runDurationMs) &&
        typeof item.dateSet === 'string',
    )
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const tB = Date.parse(b.dateSet);
      const tA = Date.parse(a.dateSet);
      if (!Number.isNaN(tB) && !Number.isNaN(tA) && tB !== tA) {
        return tB - tA;
      }
      return 0;
    })
    .slice(0, MAX_LEADERBOARD_ENTRIES);
}

/**
 * Sign a session payload using HMAC-SHA256 (base64url(payload).base64url(sig)).
 *
 * @param {{ v: 1, sid: string, mid: string, iat: number, exp: number }} claims
 * @param {string} secret
 * @returns {string}
 */
function signSessionTokenNode(claims, secret) {
  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verify HMAC-SHA256 signed session token in constant time.
 *
 * @param {string} token
 * @param {string} secret
 * @returns {{ v: 1, sid: string, mid: string, iat: number, exp: number } | null}
 */
function verifySessionTokenNode(token, secret) {
  if (typeof token !== 'string' || token.length < 16 || token.length > 2048) {
    return null;
  }
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigB64 = token.slice(dotIdx + 1);
  let providedSig;
  try {
    providedSig = Buffer.from(sigB64, 'base64url');
  } catch {
    return null;
  }
  if (providedSig.length !== 32) {
    return null;
  }
  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  if (!crypto.timingSafeEqual(providedSig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (
      !parsed ||
      parsed.v !== 1 ||
      typeof parsed.sid !== 'string' ||
      typeof parsed.mid !== 'string' ||
      !MACHINE_ID_PATTERN.test(parsed.mid) ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Send a JSON HTTP response.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} statusCode
 * @param {unknown} payload
 */
function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * Read and parse JSON body from an IncomingMessage stream.
 *
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Record<string, unknown>>}
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        settled = true;
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(buf);
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw.trim()) {
          reject(new Error('Empty JSON body'));
          return;
        }
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('JSON body must be an object'));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(err);
      }
    });
  });
}

/**
 * Create a local Node HTTP / Connect middleware handling `/api/sessions` & `/api/scores` routes.
 * Mirrors the Cloudflare Worker + D1 protocol for Vite local dev while keeping backward
 * compatibility for legacy callers and unit tests when `requireSession` is false.
 *
 * @param {{
 *   dataDir?: string,
 *   requireSession?: boolean,
 *   minSessionElapsedMs?: number,
 *   sessionTtlMs?: number,
 *   signingSecret?: string,
 *   nowFn?: () => number,
 * }} [options]
 */
export function createScoreApiHandler(options = {}) {
  const resolvedDataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : path.resolve(process.cwd(), 'data');
  const leaderboardsPath = path.join(resolvedDataDir, 'leaderboards.json');
  const scoreLogPath = path.join(resolvedDataDir, 'score_log.jsonl');
  const requireSession = Boolean(options.requireSession);
  const minSessionElapsedMs =
    typeof options.minSessionElapsedMs === 'number' ? options.minSessionElapsedMs : 1_500;
  const sessionTtlMs =
    typeof options.sessionTtlMs === 'number' ? options.sessionTtlMs : DEFAULT_SESSION_TTL_MS;
  const signingSecret = options.signingSecret || LOCAL_DEV_SIGNING_SECRET;
  const nowFn = typeof options.nowFn === 'function' ? options.nowFn : Date.now;

  /** @type {Map<string, { machineId: string, issuedAt: number, expiresAt: number, consumedAt: number | null }>} */
  const sessions = new Map();

  /** @type {Promise<void>} */
  let writeQueue = Promise.resolve();

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  function enqueueWrite(task) {
    const next = writeQueue.then(task, task);
    writeQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function ensureDataDir() {
    await fs.mkdir(resolvedDataDir, { recursive: true });
  }

  /**
   * @returns {Promise<Record<string, Array<{ name?: string, score: number, runDurationMs: number, dateSet: string }>>>}
   */
  async function readLeaderboardsFromDisk() {
    await ensureDataDir();
    try {
      const raw = await fs.readFile(leaderboardsPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      /** @type {Record<string, Array<{ name?: string, score: number, runDurationMs: number, dateSet: string }>>} */
      const normalized = {};
      for (const [key, val] of Object.entries(parsed)) {
        if (Array.isArray(val)) {
          normalized[key] = sortAndTrimTop10(val);
        }
      }
      return normalized;
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        return {};
      }
      return {};
    }
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {() => void} [next]
   */
  return async function scoreApiMiddleware(req, res, next) {
    const rawUrl = req.url ?? '/';
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl, 'http://localhost');
    } catch {
      parsedUrl = new URL('http://localhost/');
    }
    const pathname = parsedUrl.pathname;

    const isSessionsRoute = pathname === '/api/sessions' || pathname === '/api/sessions/';
    const isRootScores = pathname === '/api/scores' || pathname === '/api/scores/';
    const isMachineScores = !isRootScores && pathname.startsWith('/api/scores/');

    if (!isSessionsRoute && !isRootScores && !isMachineScores) {
      if (typeof next === 'function') {
        next();
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    try {
      const nowMs = nowFn();

      if (isSessionsRoute) {
        if (method !== 'POST') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return;
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const code = err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 400;
          sendJson(res, code || 400, {
            error: err instanceof Error ? err.message : 'Invalid JSON request body',
          });
          return;
        }

        // Periodically prune expired in-memory dev sessions to prevent unbounded growth
        if (sessions.size > 512) {
          for (const [sid, rec] of sessions.entries()) {
            if (nowMs > rec.expiresAt) {
              sessions.delete(sid);
            }
          }
        }

        const rawMachine = body.machineId ?? body.machine;
        if (typeof rawMachine !== 'string' || !MACHINE_ID_PATTERN.test(rawMachine)) {
          sendJson(res, 400, { error: 'Invalid or missing machineId' });
          return;
        }

        const sessionId = crypto.randomUUID();
        const issuedAt = nowMs;
        const machineLimits = MACHINE_SCORE_LIMITS[rawMachine] ?? DEFAULT_SCORE_LIMITS;
        const effectiveSessionTtlMs =
          options.sessionTtlMs ?? machineLimits.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
        const expiresAt = issuedAt + effectiveSessionTtlMs;
        const token = signSessionTokenNode(
          { v: 1, sid: sessionId, mid: rawMachine, iat: issuedAt, exp: expiresAt },
          signingSecret,
        );
        sessions.set(sessionId, {
          machineId: rawMachine,
          issuedAt,
          expiresAt,
          consumedAt: null,
        });

        sendJson(res, 201, {
          sessionId,
          machineId: rawMachine,
          issuedAt,
          expiresAt,
          token,
        });
        return;
      }

      /** @type {string | null} */
      let pathMachineId = null;
      if (isMachineScores) {
        const encodedMachineId = pathname.slice('/api/scores/'.length).replace(/\/+$/, '');
        try {
          pathMachineId = decodeURIComponent(encodedMachineId);
        } catch {
          sendJson(res, 400, { error: 'Invalid machineId encoding' });
          return;
        }
        if (!MACHINE_ID_PATTERN.test(pathMachineId)) {
          sendJson(res, 400, { error: 'Invalid machineId' });
          return;
        }
      }

      if (method === 'GET') {
        const queryMachine =
          parsedUrl.searchParams.get('machine') ?? parsedUrl.searchParams.get('machineId');
        const targetMachine = pathMachineId ?? queryMachine;

        await writeQueue;
        const leaderboards = await readLeaderboardsFromDisk();

        if (targetMachine !== null) {
          if (!MACHINE_ID_PATTERN.test(targetMachine)) {
            sendJson(res, 400, { error: 'Invalid machineId' });
            return;
          }
          const entries = sortAndTrimTop10(leaderboards[targetMachine] ?? []);
          sendJson(res, 200, { machineId: targetMachine, entries });
          return;
        }

        sendJson(res, 200, { leaderboards });
        return;
      }

      if (method === 'POST') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          const code = err && typeof err === 'object' && 'statusCode' in err ? Number(err.statusCode) : 400;
          sendJson(res, code || 400, {
            error: err instanceof Error ? err.message : 'Invalid JSON request body',
          });
          return;
        }

        const rawNameField = body.name ?? body.initials;
        if (rawNameField !== undefined && rawNameField !== null && typeof rawNameField !== 'string') {
          sendJson(res, 400, { error: 'Invalid player name: expected a string.' });
          return;
        }

        const bodyMachineRaw = body.machineId ?? body.machine;
        if (bodyMachineRaw !== undefined && typeof bodyMachineRaw !== 'string') {
          sendJson(res, 400, { error: 'Invalid machineId' });
          return;
        }
        if (pathMachineId && bodyMachineRaw && pathMachineId !== bodyMachineRaw) {
          sendJson(res, 400, { error: 'Path machineId does not match body machineId' });
          return;
        }
        const machineId = pathMachineId ?? bodyMachineRaw ?? '';
        if (!MACHINE_ID_PATTERN.test(machineId)) {
          sendJson(res, 400, { error: 'Invalid or missing machineId' });
          return;
        }

        const rawToken =
          typeof body.token === 'string'
            ? body.token
            : typeof body.sessionToken === 'string'
              ? body.sessionToken
              : typeof req.headers['x-pinball-session'] === 'string'
                ? req.headers['x-pinball-session']
                : '';

        if (requireSession) {
          if (!rawToken) {
            sendJson(res, 401, { error: 'Missing signed game session token' });
            return;
          }
          const claims = verifySessionTokenNode(rawToken, signingSecret);
          if (!claims) {
            sendJson(res, 401, { error: 'Invalid or tampered game session token' });
            return;
          }
          if (claims.mid !== machineId) {
            sendJson(res, 403, { error: 'Session token does not match machineId' });
            return;
          }
          if (nowMs > claims.exp) {
            sendJson(res, 401, { error: 'Game session token has expired' });
            return;
          }
          const stored = sessions.get(claims.sid);
          if (!stored) {
            sendJson(res, 401, { error: 'Unknown game session' });
            return;
          }
          if (stored.consumedAt !== null) {
            sendJson(res, 409, { error: 'Game session already consumed' });
            return;
          }
          if (stored.machineId !== machineId) {
            sendJson(res, 403, { error: 'Session machine mismatch' });
            return;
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
            sendJson(res, 400, {
              error:
                'Invalid score payload: score must be a finite positive number and runDurationMs must be >= 0.',
            });
            return;
          }

          const rawMeta = body.meta ?? body.arcadeMeta;
          /** @type {Record<string, number> | undefined} */
          let parsedMeta;
          if (rawMeta !== undefined && rawMeta !== null) {
            if (typeof rawMeta !== 'object' || Array.isArray(rawMeta)) {
              sendJson(res, 400, { error: 'Invalid arcade telemetry metadata payload.' });
              return;
            }
            parsedMeta = {};
            const metaObj = /** @type {Record<string, unknown>} */ (rawMeta);
            const metaSpecs = [
              ['stage', 1],
              ['shotsFired', 0],
              ['hits', 0],
              ['challengingStagesCleared', 0],
              ['dualFighterRescues', 0],
              ['handsPlayed', 0],
              ['royalFlushes', 0],
              ['pausedDurationMs', 0],
            ];
            for (const [field, minVal] of metaSpecs) {
              const v = metaObj[/** @type {string} */ (field)];
              if (v === undefined || v === null) continue;
              if (typeof v !== 'number' || !Number.isFinite(v) || v < /** @type {number} */ (minVal)) {
                sendJson(res, 400, { error: `Invalid arcade metadata field: ${field}.` });
                return;
              }
              parsedMeta[/** @type {string} */ (field)] = Math.round(v);
            }
          }

          const roundedScore = Math.round(rawScore);
          const roundedDuration = Math.round(rawDuration);
          const serverElapsedMs = Math.max(0, nowMs - claims.iat);
          if (serverElapsedMs < minSessionElapsedMs) {
            sendJson(res, 422, { error: 'Game session too short to submit a verified score.' });
            return;
          }
          const maxAllowedDuration = Math.max(
            serverElapsedMs + DEFAULT_MAX_DURATION_DRIFT_MS,
            serverElapsedMs * 1.15 + DEFAULT_MAX_DURATION_DRIFT_MS,
          );
          if (roundedDuration > maxAllowedDuration) {
            sendJson(res, 422, {
              error: 'Reported run duration exceeds elapsed server session time.',
            });
            return;
          }
          if (
            parsedMeta?.pausedDurationMs !== undefined &&
            roundedDuration + parsedMeta.pausedDurationMs >
              maxAllowedDuration + DEFAULT_MAX_DURATION_DRIFT_MS
          ) {
            sendJson(res, 422, {
              error: 'Reported active and paused duration exceeds elapsed server session time.',
            });
            return;
          }
          const limits =
            MACHINE_SCORE_LIMITS[/** @type {keyof typeof MACHINE_SCORE_LIMITS} */ (machineId)] ??
            DEFAULT_SCORE_LIMITS;
          const effectiveMs = Math.min(serverElapsedMs, Math.max(roundedDuration, 1_000));
          const effectiveSec = Math.max(1, effectiveMs / 1000);
          if (
            roundedScore > limits.maxSingleScore ||
            roundedScore > limits.baseBurstAllowance + effectiveSec * limits.maxPointsPerSecond
          ) {
            sendJson(res, 422, {
              error: 'Score-per-second rate exceeds plausible gameplay bounds.',
            });
            return;
          }
          if ('arcadeMetaBounds' in limits && limits.arcadeMetaBounds && parsedMeta) {
            const bounds = limits.arcadeMetaBounds;
            if (
              parsedMeta.hits !== undefined &&
              parsedMeta.shotsFired !== undefined &&
              parsedMeta.hits > parsedMeta.shotsFired
            ) {
              sendJson(res, 422, { error: 'Reported hits cannot exceed shots fired.' });
              return;
            }
            if (parsedMeta.stage !== undefined) {
              if (parsedMeta.stage < 1 || parsedMeta.stage > bounds.maxStage) {
                sendJson(res, 422, {
                  error: `Reported stage is outside plausible bounds for ${machineId}.`,
                });
                return;
              }
              const clearedStages = Math.max(0, parsedMeta.stage - 1);
              if (
                clearedStages * bounds.minMsPerClearedStage >
                effectiveMs + bounds.stageDurationGraceMs
              ) {
                sendJson(res, 422, {
                  error: 'Reported stage progression exceeds plausible active play duration.',
                });
                return;
              }
              const challengingCleared =
                parsedMeta.challengingStagesCleared ?? Math.floor(parsedMeta.stage / 4);
              if (challengingCleared > Math.floor(parsedMeta.stage / 4) + 1) {
                sendJson(res, 422, {
                  error: 'Reported challenging stages cleared exceeds reached stage count.',
                });
                return;
              }
              const maxStageScore =
                bounds.baseStageScoreAllowance +
                parsedMeta.stage * bounds.maxPointsPerStage +
                challengingCleared * bounds.maxBonusPerChallengingStage;
              if (roundedScore > maxStageScore) {
                sendJson(res, 422, {
                  error: 'Score exceeds plausible ceiling for the reported stage.',
                });
                return;
              }
            }
          }
          if ('videoPokerMetaBounds' in limits && limits.videoPokerMetaBounds && parsedMeta) {
            const vpBounds = limits.videoPokerMetaBounds;
            if (
              parsedMeta.handsPlayed !== undefined &&
              parsedMeta.handsPlayed < vpBounds.minHandsPlayed
            ) {
              sendJson(res, 422, {
                error: 'At least one hand must be played before cashing out.',
              });
              return;
            }
            if (
              parsedMeta.hits !== undefined &&
              parsedMeta.handsPlayed !== undefined &&
              parsedMeta.hits > parsedMeta.handsPlayed
            ) {
              sendJson(res, 422, {
                error: 'Reported winning hands cannot exceed hands played.',
              });
              return;
            }
            if (
              parsedMeta.royalFlushes !== undefined &&
              parsedMeta.handsPlayed !== undefined &&
              parsedMeta.royalFlushes > parsedMeta.handsPlayed
            ) {
              sendJson(res, 422, {
                error: 'Reported royal flushes cannot exceed hands played.',
              });
              return;
            }
            if (parsedMeta.handsPlayed !== undefined) {
              const maxStack =
                vpBounds.startingCredits + parsedMeta.handsPlayed * vpBounds.maxCreditsPerHand;
              if (roundedScore > maxStack) {
                sendJson(res, 422, {
                  error: 'Score exceeds plausible Video Poker payout ceiling for hands played.',
                });
                return;
              }
            }
          }

          stored.consumedAt = nowMs;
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
          sendJson(res, 400, {
            error:
              'Invalid score payload: score must be a finite positive number and runDurationMs must be >= 0.',
          });
          return;
        }

        const sanitizedName = sanitizePlayerName(body.name ?? body.initials);
        const entry = {
          name: sanitizedName,
          score: Math.round(rawScore),
          runDurationMs: Math.round(rawDuration),
          dateSet: new Date(nowMs).toISOString(),
        };

        const result = await enqueueWrite(async () => {
          await ensureDataDir();

          const logRecord = {
            id: crypto.randomUUID(),
            machineId,
            ...entry,
          };
          await fs.appendFile(scoreLogPath, `${JSON.stringify(logRecord)}\n`, 'utf8');

          const leaderboards = await readLeaderboardsFromDisk();
          const currentEntries = Array.isArray(leaderboards[machineId])
            ? leaderboards[machineId]
            : [];
          const top10 = sortAndTrimTop10([entry, ...currentEntries]);
          leaderboards[machineId] = top10;

          const tmpPath = `${leaderboardsPath}.${crypto.randomUUID()}.tmp`;
          await fs.writeFile(tmpPath, `${JSON.stringify(leaderboards, null, 2)}\n`, 'utf8');
          await fs.rename(tmpPath, leaderboardsPath);

          const rankIdx = top10.indexOf(entry);
          const rank = rankIdx !== -1 ? rankIdx + 1 : null;
          return {
            machineId,
            qualified: rank !== null,
            rank,
            entry,
            entries: top10,
          };
        });

        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  };
}
