import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BaseArcadeCrtAdapter,
  CrtScreenSurface,
  bakePixelSprite,
  bakeRotatedSpriteSet,
  angleToSpriteFrameIndex,
  type ArcadeCrtAudioEvent,
  type ArcadeCrtGameEngine,
  type ArcadeCrtHudDetails,
  type ArcadeCrtInputState,
  type ArcadeCrtRenderPayload,
  type ArcadeCrtSnapshot,
} from '../arcade/core';
import { InputController } from '../game/InputController';
import type { ScoreSubmissionMeta, StorageLike } from '../game/HighScoreStore';
import {
  ArcadeHub,
  BAY_SPACING,
  MACHINE_REGISTRY,
  computeBayWorldX,
  type MachineManifest,
} from '../machines/ArcadeHub';
import {
  createTwoTierMachineRig,
  loadArcadeRoom,
  type UprightCrtVisualManifest,
} from '../scene/UnifiedMachineLoader';
import { TouchControls, type TouchControlsSyncState } from '../ui/TouchControls';
import {
  ensureScoreSchema,
  handleScoreApiRequest,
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

class SyntheticArcadeEngine implements ArcadeCrtGameEngine<ArcadeCrtAudioEvent> {
  public readonly logicalWidth = 224;
  public readonly logicalHeight = 288;

  private score = 0;
  private stage = 1;
  private lives = 3;
  private gameOver = false;
  private shipX = 0;
  private shotsFired = 0;
  private hits = 0;
  private activePlayerShots = 0;
  private fireCooldown = 0;
  public stepCount = 0;
  public attractStepCount = 0;
  public renderCount = 0;
  public lastMoveX = 0;
  public lastDragDelta = 0;
  public disposed = false;

  public startNewRun(): void {
    this.score = 0;
    this.stage = 1;
    this.lives = 3;
    this.gameOver = false;
    this.shipX = 0;
    this.shotsFired = 0;
    this.hits = 0;
    this.activePlayerShots = 0;
    this.fireCooldown = 0;
  }

  public forceGameOver(): void {
    this.lives = 0;
    this.gameOver = true;
  }

  public stepFixed(
    dt: number,
    input: Readonly<ArcadeCrtInputState>,
  ): readonly ArcadeCrtAudioEvent[] {
    const eventsOut: ArcadeCrtAudioEvent[] = [];
    this.stepCount += 1;
    this.lastMoveX = input.moveX;
    this.lastDragDelta = input.dragDeltaX;
    this.shipX = Math.max(-1, Math.min(1, this.shipX + input.moveX * dt * 1.4 + input.dragDeltaX));
    this.fireCooldown = Math.max(0, this.fireCooldown - dt);

    const wantsFire = input.fireHeld || input.fireJustPressed || input.autoFireEnabled;
    if (wantsFire && this.fireCooldown <= 0 && this.activePlayerShots < 2) {
      this.activePlayerShots += 1;
      this.shotsFired += 1;
      this.hits += 1;
      this.score += 150;
      this.fireCooldown = 0.2;
      eventsOut.push({ type: 'player_fire' });
      // Release shot quickly for deterministic test progression
      this.activePlayerShots = Math.max(0, this.activePlayerShots - 1);
    }

    if (this.score >= 600 && this.stage < 2) {
      this.stage = 2;
      eventsOut.push({ type: 'stage_clear', stage: 1 });
    }
    return eventsOut;
  }

  public stepAttract(dt: number): void {
    if (dt > 0) {
      this.attractStepCount += 1;
    }
  }

  public renderToCanvas(
    _ctx: CanvasRenderingContext2D,
    _width: number,
    _height: number,
    _snapshot: Readonly<ArcadeCrtSnapshot>,
    _tier: 'SHELL' | 'FULL',
  ): void {
    this.renderCount += 1;
  }

  public getScore(): number {
    return this.score;
  }

  public getStage(): number {
    return this.stage;
  }

  public getLivesRemaining(): number {
    return this.lives;
  }

  public getMaxLivesDisplay(): number {
    return 5;
  }

  public isRunFinished(): boolean {
    return this.gameOver;
  }

  public getVisualStickX(): number {
    return this.lastMoveX;
  }

  public getVisualFirePressed(): boolean {
    return this.fireCooldown > 0.1;
  }

  public getHudDetails(_state: Readonly<ArcadeCrtSnapshot>): ArcadeCrtHudDetails {
    return {
      multiplier: this.stage,
      multiplierLabel: 'STAGE',
      livesLabel: 'SHIPS',
      headline: `STAGE ${this.stage}`,
      subtext: 'SYNTHETIC GALAGA TEST',
      isEventCallout: false,
      secondaryLabel: 'ACCURACY',
      secondaryValue:
        this.shotsFired > 0 ? `${Math.round((this.hits / this.shotsFired) * 100)}%` : '0%',
      progressLabel: 'WAVE',
      progressPips: [
        { lit: true, color: '#38bdf8' },
        { lit: this.stage >= 2, color: '#ef4444' },
      ],
      featureChips: [],
    };
  }

  public getTelemetryMeta(): ScoreSubmissionMeta {
    return {
      stage: this.stage,
      shotsFired: this.shotsFired,
      hits: this.hits,
      challengingStagesCleared: 0,
      dualFighterRescues: 0,
    };
  }

  public dispose(): void {
    this.disposed = true;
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
          success?: boolean;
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

  public async batch(statements: readonly D1PreparedStatementLike[]) {
    const specs = statements.map((s) => (s as unknown as { __spec: SqliteStatementSpec }).__spec);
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

function buildSyntheticUprightCabinetGltf(): GLTF {
  const root = new THREE.Group();
  root.name = 'SyntheticUprightCabinet';

  const body = new THREE.Mesh(
    new THREE.BoxGeometry(0.68, 1.72, 0.72),
    new THREE.MeshStandardMaterial({ color: 0x0b1024, roughness: 0.45 }),
  );
  body.name = 'Cabinet_Body';
  body.position.set(0, 0.86, 0);

  const marquee = new THREE.Mesh(
    new THREE.PlaneGeometry(0.62, 0.19),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  marquee.name = 'Marquee_Translite';
  marquee.position.set(0, 1.62, 0.37);

  const crt = new THREE.Mesh(
    new THREE.PlaneGeometry(0.42, 0.56),
    new THREE.MeshBasicMaterial({ color: 0x050814 }),
  );
  crt.name = 'CRT_Screen';
  crt.position.set(0, 1.24, 0.14);

  const bezel = new THREE.Mesh(
    new THREE.PlaneGeometry(0.58, 0.64),
    new THREE.MeshStandardMaterial({ color: 0x111827 }),
  );
  bezel.name = 'CRT_BezelArt';
  bezel.position.set(0, 1.24, 0.13);

  const cpArt = new THREE.Mesh(
    new THREE.PlaneGeometry(0.64, 0.24),
    new THREE.MeshStandardMaterial({ color: 0x1e293b }),
  );
  cpArt.name = 'ControlPanel_Art';
  cpArt.position.set(0, 0.89, 0.34);

  const joyPivot = new THREE.Group();
  joyPivot.name = 'Joystick_Pivot';
  joyPivot.position.set(-0.14, 0.9, 0.36);
  const joyShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.01, 0.01, 0.07, 8),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.85, roughness: 0.2 }),
  );
  joyPivot.add(joyShaft);

  const fireCap = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.022, 0.014, 12),
    new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.3 }),
  );
  fireCap.name = 'FireButton_Cap';
  fireCap.position.set(0.14, 0.905, 0.36);

  root.add(body, marquee, crt, bezel, cpArt, joyPivot, fireCap);

  return {
    scene: root,
    scenes: [root],
    animations: [],
    cameras: [],
    asset: { version: '2.0' },
    parser: {} as GLTF['parser'],
    userData: {},
  };
}

class FakeElement {
  public readonly tagName: string;
  public readonly style = {
    props: new Map<string, string>(),
    position: '',
    setProperty(k: string, v: string) {
      this.props.set(k, v);
    },
    removeProperty(k: string) {
      this.props.delete(k);
    },
    getPropertyValue(k: string) {
      return this.props.get(k) ?? '';
    },
  };
  public readonly classes = new Set<string>();
  public readonly classList = {
    add: (...c: string[]) => c.forEach((x) => x && this.classes.add(x)),
    remove: (...c: string[]) => c.forEach((x) => this.classes.delete(x)),
    contains: (c: string) => this.classes.has(c),
    toggle: (c: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(c);
      if (next) this.classes.add(c);
      else this.classes.delete(c);
      return next;
    },
  };
  public readonly children: FakeElement[] = [];
  public parentNode: FakeElement | null = null;
  public textContent = '';
  public type = '';
  public clientWidth = 390;
  public clientHeight = 844;
  public readonly attrs = new Map<string, string>();
  public readonly capturedPointers = new Set<number>();
  private readonly listeners: Array<{ type: string; fn: (e: unknown) => void }> = [];

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return Array.from(this.classes).join(' ');
  }

  public set className(raw: string) {
    this.classes.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.classes.add(part);
    }
  }

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx !== -1) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public setPointerCapture(id: number): void {
    this.capturedPointers.add(id);
  }

  public hasPointerCapture(id: number): boolean {
    return this.capturedPointers.has(id);
  }

  public releasePointerCapture(id: number): void {
    this.capturedPointers.delete(id);
  }

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 20, top: 700, width: 200, height: 80 };
  }

  public addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.push({ type, fn });
  }

  public removeEventListener(type: string, fn: (e: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
    if (idx !== -1) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, payload: Record<string, unknown> = {}): { prevented: boolean } {
    let prevented = false;
    const evt = {
      type,
      pointerId: 1,
      pointerType: 'touch',
      clientX: 0,
      clientY: 0,
      ...payload,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {},
    };
    for (const l of [...this.listeners]) {
      if (l.type === type) l.fn(evt);
    }
    return { prevented };
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classes.has(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
}

describe('Machine SDK v2 (Phase 1): Arcade-CRT Infrastructure, Odd-Bay Room Parity & Pause-Aware D1', () => {
  const activeDbs: PersistentSqliteD1[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (activeDbs.length > 0) {
      await activeDbs.pop()!.close();
    }
    while (tempDirs.length > 0) {
      await fsp.rm(tempDirs.pop()!, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it('1. 10-bay arcade_room.glb odd-bay parity shift + 1-draw-call merged bay accent neons', async () => {
    const rawParser = new GLTFLoader();
    const gltfSpy = vi
      .spyOn(GLTFLoader.prototype, 'loadAsync')
      .mockImplementation(async (url: string) => {
        const absPath = path.resolve(process.cwd(), 'public', url.replace(/^\/+/, ''));
        const fileBytes = fs.readFileSync(absPath);
        const arrayBuf = fileBytes.buffer.slice(
          fileBytes.byteOffset,
          fileBytes.byteOffset + fileBytes.byteLength,
        );
        return await new Promise<GLTF>((resolve, reject) => {
          rawParser.parse(arrayBuf, '', resolve, reject);
        });
      });

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const origDispose = THREE.BufferGeometry.prototype.dispose;
    vi.spyOn(THREE.BufferGeometry.prototype, 'dispose').mockImplementation(function (
      this: THREE.BufferGeometry,
    ) {
      disposedGeos.add(this);
      return origDispose.call(this);
    });

    try {
      const scene = new THREE.Scene();
      const roomRig = await loadArcadeRoom(scene);

      // Even bay count (2 bays): zero parity shift, 1.0 native scale
      roomRig.fitRoomToBayCount(2, BAY_SPACING);
      expect(roomRig.roomRoot.scale.x).toBeCloseTo(1.0, 6);
      expect(roomRig.roomRoot.position.x).toBeCloseTo(0.0, 6);

      // Odd bay count (3 bays: [-1.65, 0, +1.65]): shifts by +baySpacing/2 = +0.825 so every bay lands cleanly on a half-integer mat/slat/spotlight!
      roomRig.fitRoomToBayCount(3, BAY_SPACING);
      expect(roomRig.roomRoot.scale.x).toBeCloseTo(1.0, 6);
      expect(roomRig.roomRoot.position.x).toBeCloseTo(BAY_SPACING * 0.5, 6);

      // 8 bays fit natively with 0 shift
      roomRig.fitRoomToBayCount(8, BAY_SPACING);
      expect(roomRig.roomRoot.scale.x).toBeCloseTo(1.0, 6);
      expect(roomRig.roomRoot.position.x).toBeCloseTo(0.0, 6);

      // Dynamic bay accent neons merge N strips into strictly 1 vertex-colored draw call
      roomRig.syncBayAccentNeons?.([
        { worldX: computeBayWorldX(0, 3), colorHex: 0x38bdf8 },
        { worldX: computeBayWorldX(1, 3), colorHex: 0xfbbf24 },
        { worldX: computeBayWorldX(2, 3), colorHex: 0xef4444 },
      ]);

      const neonMesh = scene.getObjectByName('ArcadeBayAccentNeons') as THREE.Mesh | undefined;
      expect(neonMesh).toBeDefined();
      expect(neonMesh!.geometry.getAttribute('color')).toBeDefined();
      const firstNeonGeo = neonMesh!.geometry;

      // Re-syncing disposes previous neon geometry cleanly (0 leak)
      roomRig.syncBayAccentNeons?.([
        { worldX: -0.825, colorHex: 0x38bdf8 },
        { worldX: 0.825, colorHex: 0xfbbf24 },
      ]);
      expect(disposedGeos.has(firstNeonGeo)).toBe(true);

      const secondNeonGeo = (scene.getObjectByName('ArcadeBayAccentNeons') as THREE.Mesh).geometry;
      roomRig.dispose();
      expect(disposedGeos.has(secondNeonGeo)).toBe(true);
      expect(gltfSpy).toHaveBeenCalledTimes(1);
    } finally {
      gltfSpy.mockRestore();
    }
  });

  it('2. Zero-Rapier ArcadeHub + BaseArcadeCrtAdapter: 60Hz loop, auto-pause on Esc (pinned FULL), seamless resume, pausedDurationMs & telemetry meta', async () => {
    const submittedPayloads: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/sessions')) {
        return new Response(
          JSON.stringify({
            token: 'test-galaga-token',
            machineId: 'galaga_1981',
            expiresAt: Date.now() + 4 * 60 * 60 * 1000,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/api/scores') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        submittedPayloads.push(body);
        return new Response(
          JSON.stringify({
            machineId: 'galaga_1981',
            rank: 1,
            qualified: true,
            verified: true,
            entries: [
              {
                name: body.name,
                score: body.score,
                runDurationMs: body.runDurationMs,
                dateSet: new Date().toISOString(),
              },
            ],
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ machineId: 'galaga_1981', entries: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const galagaManifest: MachineManifest = {
      id: 'galaga_1981',
      bayIndex: 2,
      slug: 'galaga',
      title: 'GALAGA',
      subtitle: 'STARFIGHTER • 1981',
      accentHex: '#ef4444',
      accentColorHex: 0xef4444,
      accentGlowRgba: 'rgba(239, 68, 68, 0.44)',
      worldX: computeBayWorldX(2, 3),
      machineKind: 'arcade-crt',
      controlScheme: 'arcade-shooter',
      playCameraProfile: 'upright-crt',
      autoPauseOnEscape: true,
    };

    const threeManifests: MachineManifest[] = [
      { ...MACHINE_REGISTRY[0], bayIndex: 0, worldX: computeBayWorldX(0, 3) },
      { ...MACHINE_REGISTRY[1], bayIndex: 1, worldX: computeBayWorldX(1, 3) },
      galagaManifest,
    ];

    let createdEngine: SyntheticArcadeEngine | null = null;
    const hub = new ArcadeHub({
      manifests: threeManifests,
      initialFocusedId: 'galaga_1981',
      lazyPhysics: true,
      maxHydratedMachines: 1,
      deferHighScoreSave: true,
      defaultArcadeAutoFire: false,
      storage: new MemoryStorage(),
      fetchFn: mockFetch,
      adapterFactories: {
        galaga_1981: (manifest, opts) => {
          createdEngine = new SyntheticArcadeEngine();
          return new BaseArcadeCrtAdapter(manifest, createdEngine, 'test_galaga_hs', opts);
        },
      },
    });

    try {
      // Booted directly onto galaga_1981 WITHOUT initializing Rapier or hydrating pinball bays!
      expect(hub.isMachineHydrated('space_cadet')).toBe(false);
      expect(hub.isMachineHydrated('batman_1991')).toBe(false);
      expect(hub.isMachineHydrated('galaga_1981')).toBe(true);
      expect(createdEngine).not.toBeNull();

      // Enter PLAY mode from Lobby -> lands calmly on INSERT COIN screen (NO accidental auto-start!)
      const enterRes = hub.selectMachine('galaga_1981');
      expect(enterRes.startedNewRun).toBe(false);
      expect(hub.getCameraMode()).toBe('PLAY');
      expect(hub.getActiveControlScheme()).toBe('arcade-shooter');
      expect(hub.getActiveMachineKind()).toBe('arcade-crt');
      expect(hub.isControllingMachine()).toBe(false);
      expect(hub.isArcadeAutoFireEnabled()).toBe(false);

      // Explicit INSERT COIN / Start confirmation inside Play View -> starts run & issues session token
      const startRes = hub.selectMachine('galaga_1981');
      expect(startRes.startedNewRun).toBe(true);
      expect(hub.isControllingMachine()).toBe(true);

      // Toggle auto-fire ON and step 1.2s at 60Hz -> fires shots, scores points, advances to Stage 2
      expect(hub.toggleArcadeAutoFire()).toBe(true);
      hub.addArcadeDragDelta(0.25);
      for (let i = 0; i < 72; i++) {
        hub.update(1 / 60);
      }
      expect(createdEngine!.stepCount).toBeGreaterThanOrEqual(70);
      expect(createdEngine!.getScore()).toBeGreaterThanOrEqual(600);
      expect(createdEngine!.getStage()).toBe(2);

      const scoreBeforePause = createdEngine!.getScore();
      const stepsBeforePause = createdEngine!.stepCount;
      const hudBeforePause = hub.getHudState();
      expect(hudBeforePause.multiplierLabel).toBe('STAGE');
      expect(hudBeforePause.multiplier).toBe(2);
      expect(hudBeforePause.controlScheme).toBe('arcade-shooter');
      expect(hudBeforePause.autoFireEnabled).toBe(true);

      // Step back to Lobby (Escape) -> auto-pauses cleanly & pins FULL tier (not evicted!)
      hub.stepBackToArcade();
      const pausedPayload = hub.getSnapshot().machines.galaga_1981 as ArcadeCrtRenderPayload;
      expect(pausedPayload.kind).toBe('arcade_crt');
      expect(pausedPayload.game.machineState).toBe('PAUSED');
      expect(pausedPayload.game.isPaused).toBe(true);
      expect(hub.isMachineHydrated('galaga_1981')).toBe(true);

      // Step 2.0 seconds while paused -> simulation freezes (0 stepFixed), pausedDurationMs advances!
      for (let i = 0; i < 120; i++) {
        hub.update(1 / 60);
      }
      hub.getSnapshot();
      expect(createdEngine!.stepCount).toBe(stepsBeforePause);
      expect(createdEngine!.getScore()).toBe(scoreBeforePause);
      expect(pausedPayload.game.pausedDurationMs).toBeGreaterThanOrEqual(1950);

      // Re-enter Galaga from Lobby -> lands safely on PAUSED overlay inside Play View (zero mid-bullet ambush!)
      const reEnterRes = hub.selectMachine('galaga_1981');
      hub.getSnapshot();
      expect(reEnterRes.startedNewRun).toBe(false);
      expect(pausedPayload.game.machineState).toBe('PAUSED');
      expect(pausedPayload.game.isPaused).toBe(true);

      // Explicit tap/Start inside Play View -> resumes seamlessly without restarting run!
      const resumeRes = hub.selectMachine('galaga_1981');
      hub.getSnapshot();
      expect(resumeRes.startedNewRun).toBe(false);
      expect(pausedPayload.game.machineState).toBe('PLAYING');
      expect(pausedPayload.game.isPaused).toBe(false);
      hub.update(1 / 60);
      expect(createdEngine!.stepCount).toBe(stepsBeforePause + 1);

      // Trigger Game Over -> enters deferred Top-10 name entry, submits score with pause-aware meta!
      createdEngine!.forceGameOver();
      hub.update(1 / 60);
      expect(hub.isAwaitingHighScoreName()).toBe(true);
      await hub.submitHighScoreName('DAD');
      expect(hub.isAwaitingHighScoreName()).toBe(false);
      expect(submittedPayloads.length).toBe(1);
      expect(submittedPayloads[0].name).toBe('DAD');
      expect(submittedPayloads[0].score).toBe(createdEngine!.getScore());
      const submittedMeta = submittedPayloads[0].meta as Record<string, number>;
      expect(submittedMeta.stage).toBe(2);
      expect(submittedMeta.shotsFired).toBeGreaterThanOrEqual(4);
      expect(submittedMeta.pausedDurationMs).toBeGreaterThanOrEqual(1950);
    } finally {
      hub.dispose();
    }
    expect(createdEngine!.disposed).toBe(true);
  });

  it('3. Upright CRT TwoTierRig + CrtScreenSurface: 5x SHELL <-> FULL cycles leak 0 GPU textures & animate joystick/button', async () => {
    const gltfSpy = vi
      .spyOn(GLTFLoader.prototype, 'loadAsync')
      .mockImplementation(async () => buildSyntheticUprightCabinetGltf());
    const texSpy = vi
      .spyOn(THREE.TextureLoader.prototype, 'loadAsync')
      .mockImplementation(async () => new THREE.DataTexture(new Uint8Array(16), 2, 2));

    const disposedTextures = new Set<THREE.Texture>();
    const origTexDispose = THREE.Texture.prototype.dispose;
    vi.spyOn(THREE.Texture.prototype, 'dispose').mockImplementation(function (this: THREE.Texture) {
      disposedTextures.add(this);
      return origTexDispose.call(this);
    });

    try {
      const manifest: UprightCrtVisualManifest = {
        kind: 'arcade-crt',
        id: 'galaga_1981',
        cabinetModelUrl: '/assets/models/galaga_cabinet.glb',
        textures: {
          marqueeUrl: '/assets/textures/galaga_marquee.webp',
          sidesUrl: '/assets/textures/galaga_sides.webp',
          frontUrl: '/assets/textures/galaga_front.webp',
          bezelUrl: '/assets/textures/galaga_bezel.webp',
          controlPanelUrl: '/assets/textures/galaga_cp.webp',
        },
        crtLogicalWidth: 224,
        crtLogicalHeight: 288,
        crtCenterY: 1.24,
        crtCenterZ: 0.14,
        crtTiltRad: 0.24,
        crtWidth: 0.42,
        crtHeight: 0.56,
        marqueeTintHex: 0xffffff,
        sideFallbackColorHex: 0x0b1024,
      };

      const scene = new THREE.Scene();
      const rig = await createTwoTierMachineRig(scene, manifest, 1.65, 2);
      expect(rig.getTier()).toBe('SHELL');
      const crtSurface = rig.getCrtSurface?.();
      expect(crtSurface).toBeInstanceOf(CrtScreenSurface);

      const snapshot: ArcadeCrtSnapshot = {
        machineState: 'PLAYING',
        cameraMode: 'PLAY',
        score: 4200,
        lastScore: 0,
        lastRunDurationMs: 0,
        lastRank: null,
        awaitingNameEntry: false,
        runElapsedMs: 12000,
        pausedDurationMs: 0,
        livesRemaining: 3,
        maxLivesDisplay: 5,
        stage: 2,
        attractElapsedSec: 0,
        highScores: [],
        isPaused: false,
        autoFireEnabled: false,
        shotsFired: 20,
        hits: 15,
        challengingStagesCleared: 0,
        dualFighterRescues: 0,
      };
      let rev = 1;
      const payload: ArcadeCrtRenderPayload = {
        kind: 'arcade_crt',
        machineId: 'galaga_1981',
        game: snapshot,
        logicalWidth: 224,
        logicalHeight: 288,
        stickX: 1.0,
        firePressed: true,
        getFrameRevision: () => rev,
        renderFrame: () => {},
      };
      const fakeHubSnap = {
        cameraMode: 'PLAY',
        activeMachineId: 'galaga_1981',
        focusedMachineId: 'galaga_1981',
        machines: { galaga_1981: payload },
      } as unknown as Parameters<typeof rig.syncFrame>[0];

      const seenFullTextures = new Set<THREE.Texture>();
      for (let cycle = 0; cycle < 5; cycle++) {
        await rig.hydratePlayRig();
        expect(rig.getTier()).toBe('FULL');
        const fullTex = crtSurface!.getActiveTexture();
        seenFullTextures.add(fullTex);

        rev += 1;
        // Run several frames so smoothed joystick tilt converges
        for (let f = 0; f < 8; f++) {
          rig.syncFrame(fakeHubSnap, 1 / 60, (cycle + 1) * 0.5 + f * (1 / 60), 0, 0);
        }
        rig.setQualityPreset?.(cycle % 2 === 0 ? 'eco' : 'crisp');

        // Verify kinematic joystick tilt & fire button depression
        const joy = rig.bayRoot.getObjectByName('Joystick_Pivot')!;
        const fireCap = rig.bayRoot.getObjectByName('FireButton_Cap')!;
        expect(joy.rotation.z).toBeLessThan(-0.15);
        expect(fireCap.position.y).toBeLessThan(0.905);

        rig.downgradeToShell();
        expect(rig.getTier()).toBe('SHELL');
        // Previous FULL texture must be immediately disposed on downgrade!
        expect(disposedTextures.has(fullTex)).toBe(true);
      }

      expect(seenFullTextures.size).toBe(5);
      const finalShellTex = crtSurface!.getActiveTexture();
      rig.dispose();
      expect(disposedTextures.has(finalShellTex)).toBe(true);
    } finally {
      gltfSpy.mockRestore();
      texSpy.mockRestore();
    }
  });

  it('4. SpriteSheetBakery + InputController & TouchControls arcade-shooter multi-touch ergonomics', () => {
    // (a) SpriteSheetBakery headless safety & angle-to-frame mapping
    const sprite = bakePixelSprite({ rows: ['.#.', '###', '#.#'], palette: { '#': '#38bdf8' } }, 2);
    expect(sprite.width).toBe(6);
    expect(sprite.height).toBe(6);
    const rotSet = bakeRotatedSpriteSet(sprite, 16);
    expect(rotSet.frameCount).toBe(16);
    expect(rotSet.frames.length).toBe(16);
    expect(angleToSpriteFrameIndex(0, 16)).toBe(0);
    expect(angleToSpriteFrameIndex(Math.PI, 16)).toBe(8);
    expect(angleToSpriteFrameIndex(-Math.PI / 2, 16)).toBe(12);

    // (b) InputController arcade-shooter bindings + TouchControls CRT deck
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    const prevDoc = g.document;
    const prevNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

    const winListeners: Array<{ type: string; fn: (e: unknown) => void }> = [];
    const container = new FakeElement('div');
    const fakeWin = {
      innerWidth: 390,
      innerHeight: 844,
      matchMedia: (q: string) => ({ matches: q.includes('coarse') }),
      localStorage: new MemoryStorage(),
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        winListeners.push({ type, fn });
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn);
        if (idx !== -1) winListeners.splice(idx, 1);
      },
      dispatch: (type: string, payload: Record<string, unknown> = {}) => {
        let prevented = false;
        const evt = {
          type,
          repeat: false,
          ...payload,
          preventDefault() {
            prevented = true;
          },
        };
        for (const l of [...winListeners]) {
          if (l.type === type) l.fn(evt);
        }
        return { prevented };
      },
    };
    const fakeDoc = {
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new FakeElement(tag),
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    g.window = fakeWin;
    g.document = fakeDoc;
    Object.defineProperty(globalThis, 'navigator', {
      value: { maxTouchPoints: 5 },
      configurable: true,
      writable: true,
    });

    try {
      // Keyboard InputController in arcade-shooter mode
      const axisEvents: Array<[number, number]> = [];
      const fireEvents: boolean[] = [];
      let autoToggles = 0;

      const input = new InputController({
        getControlScheme: () => 'arcade-shooter',
        canControlMachine: () => true,
        onLeftFlipper: () => {},
        onRightFlipper: () => {},
        onPlunger: () => {},
        onEscape: () => {},
        onArcadeMoveAxis: (x, y) => axisEvents.push([x, y]),
        onArcadeFire: (held) => fireEvents.push(held),
        onToggleAutoFire: () => {
          autoToggles += 1;
        },
      });
      input.attach();
      expect(fakeWin.dispatch('keydown', { code: 'ArrowLeft' }).prevented).toBe(true);
      expect(fakeWin.dispatch('keydown', { code: 'Space' }).prevented).toBe(true);
      expect(fakeWin.dispatch('keydown', { code: 'KeyF' }).prevented).toBe(true);
      expect(fakeWin.dispatch('keyup', { code: 'ArrowLeft' }).prevented).toBe(true);
      expect(fakeWin.dispatch('keyup', { code: 'Space' }).prevented).toBe(true);
      expect(axisEvents).toEqual([
        [-1, 0],
        [0, 0],
      ]);
      expect(fireEvents).toEqual([true, false]);
      expect(autoToggles).toBe(1);
      input.detach();

      // TouchControls in arcade-shooter mode: pure buttonless bottom-half swipe zone + multi-finger handoff
      const dragDeltas: number[] = [];

      const tc = new TouchControls(container as unknown as HTMLElement, {
        onLeftFlipper: () => {},
        onRightFlipper: () => {},
        onPlungerHeld: () => {},
        onPlungerPull: () => {},
        onNudge: () => {},
        onArcadeCycle: () => {},
        onArcadeDragDelta: (dx) => dragDeltas.push(dx),
        canControlMachine: () => true,
        isTextInputActive: () => false,
      });

      const syncState: TouchControlsSyncState = {
        cameraMode: 'PLAY',
        isControlling: true,
        ballInShooterLane: false,
        plungerCharge: 0,
        awaitingNameEntry: false,
        accentHex: '#ef4444',
        accentGlowRgba: 'rgba(239, 68, 68, 0.44)',
        controlScheme: 'arcade-shooter',
        autoFireEnabled: true,
      };
      tc.update(syncState);

      const crtZones = container.findByClass('touch-crt-zones')!;
      const pinballZones = container.findByClass('touch-play-zones')!;
      const swipeZone = container.findByClass('touch-crt-swipe-zone')!;

      expect(crtZones.classList.contains('is-active')).toBe(true);
      expect(pinballZones.classList.contains('is-active')).toBe(false);
      // Verify pure buttonless touch design: zero overlay buttons inside touch-crt-zones!
      expect(container.findByClass('touch-crt-fire-btn')).toBeNull();
      expect(container.findByClass('touch-crt-auto-btn')).toBeNull();
      expect(container.findByClass('touch-crt-step-left')).toBeNull();

      // Swipe right across bottom half
      swipeZone.dispatch('pointerdown', { pointerId: 10, clientX: 100 });
      swipeZone.dispatch('pointermove', { pointerId: 10, clientX: 150 });
      expect(tc.isCrtSteerActive()).toBe(true);
      expect(tc.getActiveCrtSwipePointerCount()).toBe(1);
      expect(dragDeltas.length).toBe(1);
      expect(dragDeltas[0]).toBeGreaterThan(0.18);
      expect(dragDeltas[0]).toBeLessThan(0.28);

      // Stationary resting palm / second finger MUST NOT hijack and freeze active thumb #1!
      swipeZone.dispatch('pointerdown', { pointerId: 11, clientX: 260 });
      swipeZone.dispatch('pointermove', { pointerId: 11, clientX: 260.3 }); // Tiny palm micro-jitter
      swipeZone.dispatch('pointermove', { pointerId: 10, clientX: 165 }); // Thumb 1 still moves cleanly!
      expect(tc.getActiveCrtSwipePointerCount()).toBe(2);
      expect(dragDeltas.length).toBe(2);
      expect(dragDeltas[1]).toBeGreaterThan(0.05);

      // Intentional multi-finger thumb handoff: thumb 2 meaningfully drags left, then lifts back to thumb 1!
      swipeZone.dispatch('pointermove', { pointerId: 11, clientX: 220 });
      expect(dragDeltas.length).toBe(3);
      expect(dragDeltas[2]).toBeLessThan(-0.12);

      // Spurious mobile `lostpointercapture` MUST NOT kill active steering!
      swipeZone.dispatch('lostpointercapture', { pointerId: 11 });
      expect(tc.getActiveCrtSwipePointerCount()).toBe(2);

      swipeZone.dispatch('pointerup', { pointerId: 11, clientX: 220 });
      expect(tc.isCrtSteerActive()).toBe(true);
      expect(tc.getActiveCrtSwipePointerCount()).toBe(1);
      swipeZone.dispatch('pointermove', { pointerId: 10, clientX: 195 });
      expect(dragDeltas.length).toBe(4);
      expect(dragDeltas[3]).toBeGreaterThan(0.1);

      // Window blur cleanly releases all swipe pointers with 0 stuck controls
      fakeWin.dispatch('blur');
      expect(tc.isCrtSteerActive()).toBe(false);
      expect(tc.getActiveCrtSwipePointerCount()).toBe(0);

      // Mid-drag touch adoption: even if pointerdown was missed (e.g. rapid INSERT COIN -> drag),
      // window-level pointermove immediately adopts the sliding finger and steers smoothly!
      fakeWin.dispatch('pointermove', { pointerId: 25, pointerType: 'touch', clientX: 120, clientY: 600 });
      fakeWin.dispatch('pointermove', { pointerId: 25, pointerType: 'touch', clientX: 170, clientY: 600 });
      expect(tc.isCrtSteerActive()).toBe(true);
      expect(dragDeltas.length).toBe(5);
      expect(dragDeltas[4]).toBeGreaterThan(0.18);
      fakeWin.dispatch('pointerup', { pointerId: 25, pointerType: 'touch', clientX: 170, clientY: 600 });
      expect(tc.isCrtSteerActive()).toBe(false);

      tc.dispose();
    } finally {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevNavDescriptor) Object.defineProperty(globalThis, 'navigator', prevNavDescriptor);
      else delete g.navigator;
    }
  });

  it('5. Worker D1 + SQLite pause-aware validation for galaga_1981 (4h TTL, pausedDurationMs, anti-cheat rejections, pinball untouched)', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'galaga-d1-test-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'scores.sqlite');
    const db = new PersistentSqliteD1(dbPath);
    activeDbs.push(db);

    const secret = 'test-arcade-v2-secret';
    let fakeNowMs = Date.parse('2026-12-01T10:00:00.000Z');
    const cfg = { signingSecret: secret, nowFn: () => fakeNowMs };

    await ensureScoreSchema(db);

    // 1) Issue a galaga_1981 session token (gets 4h pause-friendly TTL!)
    const sessRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({ machineId: 'galaga_1981' }),
      }),
      db,
      cfg,
    );
    expect(sessRes!.status).toBe(201);
    const { token: sessionToken } = (await sessRes!.json()) as { token: string };
    expect(sessionToken).toBeTruthy();

    // 2) Simulate 2.5 hours paused (9,000,000 ms) + 120s active gameplay -> still valid under 4h Galaga TTL!
    fakeNowMs += 9_120_000;
    const validRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
        body: JSON.stringify({
          machineId: 'galaga_1981',
          name: 'DAD',
          score: 38_400,
          runDurationMs: 120_000,
          token: sessionToken,
          meta: {
            stage: 5,
            shotsFired: 210,
            hits: 158,
            challengingStagesCleared: 1,
            dualFighterRescues: 1,
            pausedDurationMs: 9_000_000,
          },
        }),
      }),
      db,
      cfg,
    );
    expect(validRes!.status).toBe(200);
    const validBody = (await validRes!.json()) as {
      qualified: boolean;
      rank: number;
      entry: { name: string; score: number };
    };
    expect(validBody.qualified).toBe(true);
    expect(validBody.rank).toBe(1);
    expect(validBody.entry.name).toBe('DAD');
    expect(validBody.entry.score).toBe(38_400);

    // 3) Anti-cheat rejections (422) for forged Galaga telemetry & impossible pace
    let ipOctet = 80;
    const issueToken = async (): Promise<{ token: string; ip: string }> => {
      const ip = `198.51.100.${ipOctet++}`;
      const r = await handleScoreApiRequest(
        new Request('https://arcade.senkrov.com/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ machineId: 'galaga_1981' }),
        }),
        db,
        cfg,
      );
      return { token: ((await r!.json()) as { token: string }).token, ip };
    };

    // 3a) Impossible score-per-second (400k in 15s)
    const tokA = await issueToken();
    fakeNowMs += 15_000;
    const rejPace = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': tokA.ip },
        body: JSON.stringify({
          machineId: 'galaga_1981',
          name: 'BOT',
          score: 400_000,
          runDurationMs: 15_000,
          token: tokA.token,
          meta: { stage: 2, shotsFired: 40, hits: 30 },
        }),
      }),
      db,
      cfg,
    );
    expect(rejPace!.status).toBe(422);

    // 3b) Impossible stage progression (Stage 20 in 20s)
    const tokB = await issueToken();
    fakeNowMs += 20_000;
    const rejStage = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': tokB.ip },
        body: JSON.stringify({
          machineId: 'galaga_1981',
          name: 'BOT',
          score: 25_000,
          runDurationMs: 20_000,
          token: tokB.token,
          meta: { stage: 20, shotsFired: 60, hits: 50 },
        }),
      }),
      db,
      cfg,
    );
    expect(rejStage!.status).toBe(422);

    // 3c) Impossible accuracy (hits > shotsFired)
    const tokC = await issueToken();
    fakeNowMs += 60_000;
    const rejHits = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': tokC.ip },
        body: JSON.stringify({
          machineId: 'galaga_1981',
          name: 'BOT',
          score: 12_000,
          runDurationMs: 60_000,
          token: tokC.token,
          meta: { stage: 2, shotsFired: 10, hits: 25 },
        }),
      }),
      db,
      cfg,
    );
    expect(rejHits!.status).toBe(422);

    // 4) Existing Space Cadet & Batman sessions/leaderboards remain 100% intact (with 2h pinball TTL)
    const scSessRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.91' },
        body: JSON.stringify({ machineId: 'space_cadet' }),
      }),
      db,
      cfg,
    );
    expect(scSessRes!.status).toBe(201);
    const scTok = ((await scSessRes!.json()) as { token: string }).token;
    fakeNowMs += 30_000;
    const scPost = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.91' },
        body: JSON.stringify({
          machineId: 'space_cadet',
          name: 'CADET',
          score: 120_000,
          runDurationMs: 30_000,
          token: scTok,
        }),
      }),
      db,
      cfg,
    );
    expect(scPost!.status).toBe(200);

    const scRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores/space_cadet'),
      db,
      cfg,
    );
    expect(scRes!.status).toBe(200);
    const scData = (await scRes!.json()) as { entries: Array<{ name: string; score: number }> };
    expect(scData.entries.length).toBe(1);
    expect(scData.entries[0].name).toBe('CADET');

    const galagaRes = await handleScoreApiRequest(
      new Request('https://arcade.senkrov.com/api/scores/galaga_1981'),
      db,
      cfg,
    );
    expect(galagaRes!.status).toBe(200);
    const galagaData = (await galagaRes!.json()) as {
      entries: Array<{ name: string; score: number }>;
    };
    expect(galagaData.entries.length).toBe(1);
    expect(galagaData.entries[0].name).toBe('DAD');
    expect(galagaData.entries[0].score).toBe(38_400);
  });
});
