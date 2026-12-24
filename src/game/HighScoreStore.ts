export interface HighScoreEntry {
  name?: string;
  score: number;
  dateSet: string; // ISO-8601 timestamp string
  runDurationMs: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface HighScoreStoreOptions {
  machineId?: string;
  deferSaveUntilNamed?: boolean;
  apiBaseUrl?: string;
  fetchFn?: typeof fetch;
}

export interface GameSessionToken {
  sessionId: string;
  machineId: string;
  issuedAt: number;
  expiresAt: number;
  token: string;
}

export interface ScoreSubmissionMeta {
  stage?: number;
  shotsFired?: number;
  hits?: number;
  challengingStagesCleared?: number;
  dualFighterRescues?: number;
  handsPlayed?: number;
  royalFlushes?: number;
  pausedDurationMs?: number;
}

interface PendingScoreSubmission {
  id: string;
  machineId: string;
  name: string;
  score: number;
  runDurationMs: number;
  token: string | null;
  meta?: ScoreSubmissionMeta;
  queuedAt: number;
}

const DEFAULT_STORAGE_KEY = 'arcade_machine1_highscores_v2';
const MAX_ENTRIES = 10;
const MAX_PENDING_SUBMISSIONS = 10;
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function sanitizeScoreName(rawName: string): string {
  const cleaned = rawName
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
    .trim();
  return cleaned.length > 0 ? cleaned : 'PLAYER';
}

export function formatRunDuration(ms: number, includeTenths = false): string {
  const clamped = Math.max(0, ms);
  const totalSeconds = Math.floor(clamped / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (includeTenths) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `${mm}:${ss}.${tenths}`;
  }
  return `${mm}:${ss}`;
}

export function formatDateDdMmYyyy(isoDate: string): string {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '-- -- ----';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export function formatShortDate(isoDate: string): string {
  return formatDateDdMmYyyy(isoDate);
}

function isPermanentRejectionStatus(status: number): boolean {
  return status === 400 || status === 401 || status === 403 || status === 409 || status === 422;
}

function generateLocalQueueId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export class HighScoreStore {
  private readonly storageKey: string;
  private readonly pendingStorageKey: string;
  private readonly storage: StorageLike | null;
  private readonly machineId: string;
  private readonly deferSaveUntilNamed: boolean;
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch | undefined;
  private entries: HighScoreEntry[] = [];
  private cachedEntries: HighScoreEntry[] = [];
  private version = 0;

  private activeSession: GameSessionToken | null = null;
  private inFlightSessionPromise: Promise<GameSessionToken | null> | null = null;
  private sessionSeq = 0;
  private inFlightFlushPromise: Promise<number> | null = null;

  constructor(
    storage?: StorageLike | null,
    storageKey = DEFAULT_STORAGE_KEY,
    options?: HighScoreStoreOptions,
  ) {
    this.storageKey = storageKey;
    this.pendingStorageKey = `${storageKey}_pending_v1`;
    if (storage !== undefined) {
      this.storage = storage;
    } else if (typeof window !== 'undefined' && window.localStorage) {
      this.storage = window.localStorage;
    } else {
      this.storage = null;
    }

    this.machineId =
      options?.machineId ?? (storageKey.includes('batman') ? 'batman_1991' : 'space_cadet');
    this.deferSaveUntilNamed = Boolean(options?.deferSaveUntilNamed);
    this.apiBaseUrl = (options?.apiBaseUrl ?? '/api').replace(/\/+$/, '');
    this.fetchFn =
      options?.fetchFn ??
      (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);

    this.entries = this.load();
    this.cachedEntries = this.entries.map((e) => ({ ...e }));
  }

  public isDeferredSave(): boolean {
    return Boolean(this.deferSaveUntilNamed);
  }

  public getVersion(): number {
    return this.version;
  }

  public getEntries(): HighScoreEntry[] {
    return this.cachedEntries;
  }

  public getActiveSession(): GameSessionToken | null {
    return this.activeSession;
  }

  public getPendingSubmissionCount(): number {
    return this.loadPendingQueue().length;
  }

  private setEntries(next: HighScoreEntry[]): void {
    this.entries = next;
    this.cachedEntries = next.map((e) => ({ ...e }));
    this.version += 1;
  }

  /**
   * Request a fresh signed single-use game session token from `/api/sessions` when a run begins.
   * Safe to call offline or in unit tests: network failures leave `activeSession` null gracefully.
   */
  public beginSession(): Promise<GameSessionToken | null> {
    this.sessionSeq += 1;
    const seq = this.sessionSeq;
    this.activeSession = null;

    if (!this.fetchFn) {
      this.inFlightSessionPromise = null;
      return Promise.resolve(null);
    }

    const fetchFn = this.fetchFn;
    const reqPromise = (async (): Promise<GameSessionToken | null> => {
      try {
        const res = await fetchFn(`${this.apiBaseUrl}/sessions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ machineId: this.machineId }),
        });
        if (!res.ok) {
          return null;
        }
        const data = (await res.json()) as Partial<GameSessionToken>;
        if (
          typeof data.token === 'string' &&
          typeof data.sessionId === 'string' &&
          typeof data.machineId === 'string' &&
          typeof data.issuedAt === 'number' &&
          typeof data.expiresAt === 'number'
        ) {
          const session: GameSessionToken = {
            sessionId: data.sessionId,
            machineId: data.machineId,
            issuedAt: data.issuedAt,
            expiresAt: data.expiresAt,
            token: data.token,
          };
          if (seq === this.sessionSeq) {
            this.activeSession = session;
          }
          return session;
        }
      } catch {
        // Offline or unreachable — submitNamedScore will queue/fallback cleanly
      }
      return null;
    })();

    this.inFlightSessionPromise = reqPromise;
    void reqPromise.finally(() => {
      if (this.inFlightSessionPromise === reqPromise) {
        this.inFlightSessionPromise = null;
      }
    });
    return reqPromise;
  }

  public clearActiveSession(): void {
    this.sessionSeq += 1;
    this.activeSession = null;
    this.inFlightSessionPromise = null;
  }

  public qualifiesForTop10(score: number): { qualifies: boolean; projectedRank: number | null } {
    if (typeof score !== 'number' || !Number.isFinite(score) || score <= 0) {
      return { qualifies: false, projectedRank: null };
    }
    const rounded = Math.round(score);
    if (rounded <= 0) {
      return { qualifies: false, projectedRank: null };
    }

    const qualifies =
      this.entries.length < MAX_ENTRIES ||
      rounded > this.entries[this.entries.length - 1].score;
    if (!qualifies) {
      return { qualifies: false, projectedRank: null };
    }

    let insertIdx = this.entries.findIndex((e) => rounded >= e.score);
    if (insertIdx === -1) {
      insertIdx = this.entries.length;
    }
    return {
      qualifies: true,
      projectedRank: Math.min(MAX_ENTRIES, insertIdx + 1),
    };
  }

  public recordScore(
    score: number,
    runDurationMs: number,
    dateSet = new Date().toISOString(),
    name?: string,
  ): { saved: boolean; rank: number | null; entry: HighScoreEntry } {
    const entry: HighScoreEntry = {
      ...(name !== undefined ? { name: sanitizeScoreName(name) } : {}),
      score: Math.max(0, Math.round(score)),
      dateSet,
      runDurationMs: Math.max(0, Math.round(runDurationMs)),
    };

    const next = [entry, ...this.entries].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const tB = new Date(b.dateSet).getTime();
      const tA = new Date(a.dateSet).getTime();
      if (!Number.isNaN(tB) && !Number.isNaN(tA) && tB !== tA) {
        return tB - tA;
      }
      return 0;
    });

    const trimmed = next.slice(0, MAX_ENTRIES);
    const rankIdx = trimmed.indexOf(entry);

    this.setEntries(trimmed);
    this.save();

    return {
      saved: rankIdx !== -1,
      rank: rankIdx !== -1 ? rankIdx + 1 : null,
      entry,
    };
  }

  /**
   * Retry any queued offline score submissions stored in `localStorage`.
   * Returns number of submissions successfully persisted to the server.
   * Concurrency-safe: re-reads the pending queue on write and only removes processed IDs,
   * so submissions enqueued mid-flush are never lost.
   */
  public async flushPendingSubmissions(): Promise<number> {
    if (!this.fetchFn) {
      return 0;
    }
    if (this.inFlightFlushPromise) {
      return this.inFlightFlushPromise;
    }
    const queue = this.loadPendingQueue();
    if (queue.length === 0) {
      return 0;
    }

    const fetchFn = this.fetchFn;
    const flushTask = (async (): Promise<number> => {
      let succeeded = 0;
      const removeIds = new Set<string>();
      const nowMs = Date.now();

      for (let i = 0; i < queue.length; i++) {
        const item = queue[i];
        if (nowMs - item.queuedAt > PENDING_MAX_AGE_MS) {
          removeIds.add(item.id);
          continue;
        }
        try {
          const res = await fetchFn(`${this.apiBaseUrl}/scores`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: JSON.stringify({
              machineId: item.machineId,
              name: item.name,
              score: item.score,
              runDurationMs: item.runDurationMs,
              ...(item.token ? { token: item.token } : {}),
              ...(item.meta ? { meta: item.meta } : {}),
            }),
          });
          if (res.ok) {
            succeeded += 1;
            removeIds.add(item.id);
            const payload = (await res.json()) as { entries?: unknown };
            if (payload && Array.isArray(payload.entries)) {
              this.setEntries(this.normalizeEntries(payload.entries));
              this.save();
            }
          } else if (isPermanentRejectionStatus(res.status)) {
            // Permanent validation/replay/expiry rejection — drop from retry queue
            removeIds.add(item.id);
          }
          // Transient server/network error (5xx / 429 / 404 during deploy) — keep in queue
        } catch {
          // Still offline — keep this item and all subsequent items for next retry
          break;
        }
      }

      if (removeIds.size > 0) {
        const latestQueue = this.loadPendingQueue();
        const nextQueue = latestQueue.filter((item) => !removeIds.has(item.id));
        this.savePendingQueue(nextQueue);
      }

      return succeeded;
    })();

    this.inFlightFlushPromise = flushTask;
    try {
      return await flushTask;
    } finally {
      if (this.inFlightFlushPromise === flushTask) {
        this.inFlightFlushPromise = null;
      }
    }
  }

  public async syncFromServer(): Promise<HighScoreEntry[]> {
    if (!this.fetchFn) {
      return this.getEntries();
    }

    await this.flushPendingSubmissions();

    try {
      const res = await this.fetchFn(
        `${this.apiBaseUrl}/scores?machine=${encodeURIComponent(this.machineId)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
        },
      );
      if (res.ok) {
        const data = (await res.json()) as { entries?: unknown };
        if (data && Array.isArray(data.entries)) {
          const serverEntries = this.normalizeEntries(data.entries);
          // Preserve any still-pending offline local scores so they don't vanish until flushed
          const stillPending = this.loadPendingQueue();
          if (stillPending.length > 0) {
            const pendingAsEntries: HighScoreEntry[] = stillPending.map((p) => ({
              name: p.name,
              score: p.score,
              runDurationMs: p.runDurationMs,
              dateSet: new Date(p.queuedAt).toISOString(),
            }));
            this.setEntries(this.normalizeEntries([...serverEntries, ...pendingAsEntries]));
          } else {
            this.setEntries(serverEntries);
          }
          this.save();
        }
      }
    } catch {
      // Offline or unreachable — silently retain local cached entries
    }
    return this.getEntries();
  }

  public async submitNamedScore(
    name: string,
    score: number,
    runDurationMs: number,
    meta?: ScoreSubmissionMeta,
  ): Promise<{ qualified: boolean; rank: number | null; entries: HighScoreEntry[] }> {
    const cleanName = sanitizeScoreName(name);
    if (!Number.isFinite(score) || score <= 0 || Math.round(score) <= 0) {
      return { qualified: false, rank: null, entries: this.getEntries() };
    }

    const roundedScore = Math.round(score);
    const roundedDuration = Math.max(0, Math.round(runDurationMs));
    const localResult = this.recordScore(
      roundedScore,
      roundedDuration,
      new Date().toISOString(),
      cleanName,
    );

    if (!this.fetchFn) {
      return {
        qualified: localResult.saved,
        rank: localResult.rank,
        entries: this.getEntries(),
      };
    }

    let session = this.activeSession;
    const pendingSessionPromise = this.inFlightSessionPromise;
    if (!session && pendingSessionPromise) {
      session = await pendingSessionPromise;
    }
    if (session && this.activeSession === session) {
      this.activeSession = null;
    }
    const token = session?.token ?? null;

    const payloadBody = {
      machineId: this.machineId,
      name: cleanName,
      score: roundedScore,
      runDurationMs: roundedDuration,
      ...(token ? { token } : {}),
      ...(meta ? { meta } : {}),
    };

    try {
      const res = await this.fetchFn(`${this.apiBaseUrl}/scores`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payloadBody),
      });
      if (res.ok) {
        const payload = (await res.json()) as {
          qualified?: boolean;
          rank?: number | null;
          entries?: unknown;
        };
        if (payload && Array.isArray(payload.entries)) {
          this.setEntries(this.normalizeEntries(payload.entries));
          this.save();
        }
        const rank = typeof payload?.rank === 'number' ? payload.rank : null;
        const qualified =
          typeof payload?.qualified === 'boolean' ? payload.qualified : rank !== null;
        return {
          qualified,
          rank,
          entries: this.getEntries(),
        };
      }

      if (!isPermanentRejectionStatus(res.status)) {
        this.enqueuePendingSubmission({
          id: generateLocalQueueId(),
          machineId: this.machineId,
          name: cleanName,
          score: roundedScore,
          runDurationMs: roundedDuration,
          token,
          ...(meta ? { meta } : {}),
          queuedAt: Date.now(),
        });
      }
    } catch {
      // Offline / mobile drop mid-game: queue with original signed session token for automatic retry
      this.enqueuePendingSubmission({
        id: generateLocalQueueId(),
        machineId: this.machineId,
        name: cleanName,
        score: roundedScore,
        runDurationMs: roundedDuration,
        token,
        ...(meta ? { meta } : {}),
        queuedAt: Date.now(),
      });
    }

    return {
      qualified: localResult.saved,
      rank: localResult.rank,
      entries: this.getEntries(),
    };
  }

  private enqueuePendingSubmission(item: PendingScoreSubmission): void {
    const queue = this.loadPendingQueue();
    queue.push(item);
    const trimmed =
      queue.length > MAX_PENDING_SUBMISSIONS
        ? queue.slice(queue.length - MAX_PENDING_SUBMISSIONS)
        : queue;
    this.savePendingQueue(trimmed);
  }

  private loadPendingQueue(): PendingScoreSubmission[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(this.pendingStorageKey);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (item): item is PendingScoreSubmission =>
          item !== null &&
          typeof item === 'object' &&
          typeof (item as PendingScoreSubmission).id === 'string' &&
          typeof (item as PendingScoreSubmission).machineId === 'string' &&
          typeof (item as PendingScoreSubmission).name === 'string' &&
          typeof (item as PendingScoreSubmission).score === 'number' &&
          typeof (item as PendingScoreSubmission).runDurationMs === 'number' &&
          typeof (item as PendingScoreSubmission).queuedAt === 'number',
      );
    } catch {
      return [];
    }
  }

  private savePendingQueue(queue: PendingScoreSubmission[]): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.pendingStorageKey, JSON.stringify(queue));
    } catch {
      // Ignore storage quota or private-mode failures gracefully
    }
  }

  private normalizeEntries(rawList: unknown[]): HighScoreEntry[] {
    return rawList
      .filter(
        (item): item is Record<string, unknown> =>
          item !== null &&
          typeof item === 'object' &&
          typeof (item as Record<string, unknown>).score === 'number' &&
          Number.isFinite((item as Record<string, unknown>).score as number) &&
          typeof (item as Record<string, unknown>).dateSet === 'string' &&
          typeof (item as Record<string, unknown>).runDurationMs === 'number' &&
          Number.isFinite((item as Record<string, unknown>).runDurationMs as number),
      )
      .map((item) => {
        const entry: HighScoreEntry = {
          ...(typeof item.name === 'string' ? { name: sanitizeScoreName(item.name) } : {}),
          score: Math.max(0, Math.round(item.score as number)),
          dateSet: item.dateSet as string,
          runDurationMs: Math.max(0, Math.round(item.runDurationMs as number)),
        };
        return entry;
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const tB = new Date(b.dateSet).getTime();
        const tA = new Date(a.dateSet).getTime();
        if (!Number.isNaN(tB) && !Number.isNaN(tA) && tB !== tA) {
          return tB - tA;
        }
        return 0;
      })
      .slice(0, MAX_ENTRIES);
  }

  private load(): HighScoreEntry[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return this.normalizeEntries(parsed);
    } catch {
      return [];
    }
  }

  private save(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.entries));
    } catch {
      // Ignore storage quota or private-mode failures gracefully
    }
  }
}
