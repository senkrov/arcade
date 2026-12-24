import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SharedAudioContextManager } from '../audio/AudioContextManager';
import { SoundEngine } from '../audio/SoundEngine';
import { BatmanAudioEngine } from '../audio/batmanAudio';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import { InputController } from '../game/InputController';
import {
  ARCADE_BAYS,
  ArcadeHub,
  BAY_SPACING,
  MACHINE_REGISTRY,
  buildMachinePath,
  computeBayWorldX,
  getMachineManifest,
  getMachineSlug,
  resolveMachineFromPathname,
} from '../machines/ArcadeHub';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import { ArcadeScene } from '../scene/ArcadeScene';
import { bakeSubtreeMaterialsToVertexColors, mergeStaticMeshes } from '../scene/StaticBatcher';
import {
  buildLampBatch,
  createArcadeToonMaterial,
  disposeArcadeMaterialKit,
  getStudioChromeMaterial,
} from '../scene/materials';
import { HolographicHud, type HolographicHudState } from '../ui/HolographicHud';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

interface ListenerEntry {
  type: string;
  fn: (event: unknown) => void;
  capture: boolean;
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  public readonly onMutate: () => void;

  constructor(onMutate: () => void) {
    this.onMutate = onMutate;
  }

  public get position(): string {
    return this.props.get('position') ?? '';
  }

  public set position(value: string) {
    this.onMutate();
    if (value === '') {
      this.props.delete('position');
    } else {
      this.props.set('position', value);
    }
  }

  public setProperty(name: string, value: string): void {
    this.onMutate();
    this.props.set(name, value);
  }

  public removeProperty(name: string): string {
    this.onMutate();
    const prev = this.props.get(name) ?? '';
    this.props.delete(name);
    return prev;
  }

  public getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  private readonly onMutate: () => void;

  constructor(onMutate: () => void) {
    this.onMutate = onMutate;
  }

  public syncFromClassName(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part) this.tokens.add(part);
    }
  }

  public toClassName(): string {
    return Array.from(this.tokens).join(' ');
  }

  public contains(token: string): boolean {
    return this.tokens.has(token);
  }

  public add(...items: string[]): void {
    this.onMutate();
    for (const item of items) {
      if (item) this.tokens.add(item);
    }
  }

  public remove(...items: string[]): void {
    this.onMutate();
    for (const item of items) {
      this.tokens.delete(item);
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    this.onMutate();
    const shouldHave = force !== undefined ? force : !this.tokens.has(token);
    if (shouldHave) {
      this.tokens.add(token);
    } else {
      this.tokens.delete(token);
    }
    return shouldHave;
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly style: FakeStyle;
  public readonly classList: FakeClassList;
  public readonly dataset: Record<string, string>;
  public readonly children: FakeElement[] = [];
  public parentNode: FakeElement | null = null;

  public type = '';
  public maxLength = 524288;
  public autocomplete = '';
  public spellcheck = true;
  public placeholder = '';
  public value = '';
  public isContentEditable = false;
  public clientWidth = 1280;
  public clientHeight = 720;

  private _textContent = '';
  private _disabled = false;
  private readonly attrs = new Map<string, string>();
  private readonly listeners: ListenerEntry[] = [];
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    const recordMutation = () => {
      this.ownerDoc.mutations += 1;
    };
    this.style = new FakeStyle(recordMutation);
    this.classList = new FakeClassList(recordMutation);
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        set: (target, prop, val) => {
          recordMutation();
          if (typeof prop === 'string') {
            target[prop] = String(val);
          }
          return true;
        },
        deleteProperty: (target, prop) => {
          recordMutation();
          if (typeof prop === 'string') {
            delete target[prop];
          }
          return true;
        },
      },
    );
  }

  public get className(): string {
    return this.classList.toClassName();
  }

  public set className(raw: string) {
    this.ownerDoc.mutations += 1;
    this.classList.syncFromClassName(raw);
  }

  public get textContent(): string {
    return this._textContent;
  }

  public set textContent(val: string) {
    this.ownerDoc.mutations += 1;
    this._textContent = String(val);
    this.children.length = 0;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.ownerDoc.mutations += 1;
    this._disabled = Boolean(val);
  }

  public setAttribute(name: string, value: string): void {
    this.ownerDoc.mutations += 1;
    this.attrs.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.ownerDoc.mutations += 1;
    this.attrs.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    this.ownerDoc.mutations += 1;
    if (child.parentNode) {
      child.remove();
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (!this.parentNode) return;
    this.ownerDoc.mutations += 1;
    const idx = this.parentNode.children.indexOf(this);
    if (idx !== -1) {
      this.parentNode.children.splice(idx, 1);
    }
    this.parentNode = null;
  }

  public addEventListener(
    type: string,
    fn: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, fn, capture });
  }

  public removeEventListener(
    type: string,
    fn: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.fn === fn && l.capture === capture,
    );
    if (idx !== -1) {
      this.listeners.splice(idx, 1);
    }
  }

  public focus(): void {
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }

  public select(): void {}

  public querySelectorByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const child of this.children) {
      const found = child.querySelectorByClass(cls);
      if (found) return found;
    }
    return null;
  }
}

class FakeInputElement extends FakeElement {}
class FakeTextAreaElement extends FakeElement {}
class FakeSelectElement extends FakeElement {}

class FakeDocument {
  public activeElement: FakeElement | null = null;
  public mutations = 0;
  private readonly byId = new Map<string, FakeElement>();

  public createElement(tag: string): FakeElement {
    const lower = tag.toLowerCase();
    if (lower === 'input') return new FakeInputElement(tag, this);
    if (lower === 'textarea') return new FakeTextAreaElement(tag, this);
    if (lower === 'select') return new FakeSelectElement(tag, this);
    return new FakeElement(tag, this);
  }

  public registerId(id: string, el: FakeElement): void {
    this.byId.set(id, el);
  }

  public getElementById(id: string): FakeElement | null {
    return this.byId.get(id) ?? null;
  }
}

class FakeWindow {
  public readonly listeners: ListenerEntry[] = [];
  public readonly localStorage = new MemoryStorage();
  public readonly location = { pathname: '/' };
  public readonly pushStateCalls: Array<{ state: unknown; url: string }> = [];
  public readonly history = {
    pushState: (state: unknown, _unused: string, url?: string | URL | null) => {
      const nextUrl = url ? String(url) : this.location.pathname;
      this.pushStateCalls.push({ state, url: nextUrl });
      this.location.pathname = nextUrl.split('?')[0].split('#')[0] || '/';
    },
  };
  public computedPositionOverride: string | null = null;
  public AudioContext?: unknown;

  public addEventListener(
    type: string,
    fn: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const exists = this.listeners.some(
      (l) => l.type === type && l.fn === fn && l.capture === capture,
    );
    if (!exists) {
      this.listeners.push({ type, fn, capture });
    }
  }

  public removeEventListener(
    type: string,
    fn: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.fn === fn && l.capture === capture,
    );
    if (idx !== -1) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatchEvent(type: string, payload: Record<string, unknown> = {}): {
    defaultPrevented: boolean;
  } {
    let defaultPrevented = false;
    let propagationStopped = false;
    const evt = {
      type,
      repeat: false,
      ...payload,
      get defaultPrevented() {
        return defaultPrevented;
      },
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
    };

    const snapshot = [...this.listeners];
    for (const l of snapshot) {
      if (l.type === type && l.capture && !propagationStopped) {
        l.fn(evt);
      }
    }
    for (const l of snapshot) {
      if (l.type === type && !l.capture && !propagationStopped) {
        l.fn(evt);
      }
    }
    return { defaultPrevented };
  }

  public getComputedStyle(el: FakeElement): { position: string } {
    return {
      position: this.computedPositionOverride ?? (el.style.position || 'static'),
    };
  }
}

function installDomShim<T>(
  run: (ctx: {
    win: FakeWindow;
    doc: FakeDocument;
    rafCallbacks: Map<number, (now: number) => void>;
    stepRaf: (nowMs: number) => void;
  }) => Promise<T> | T,
): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const prevKeys = [
    'window',
    'document',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLSelectElement',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ] as const;
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const key of prevKeys) {
    saved.set(key, { had: key in g, value: g[key] });
  }

  const win = new FakeWindow();
  const doc = new FakeDocument();
  let nextRafId = 1;
  const rafCallbacks = new Map<number, (now: number) => void>();

  const requestAnimationFrameShim = (cb: (now: number) => void): number => {
    const id = nextRafId++;
    rafCallbacks.set(id, cb);
    return id;
  };
  const cancelAnimationFrameShim = (id: number): void => {
    rafCallbacks.delete(id);
  };
  const stepRaf = (nowMs: number): void => {
    const entries = Array.from(rafCallbacks.entries());
    for (const [id, cb] of entries) {
      if (rafCallbacks.has(id)) {
        rafCallbacks.delete(id);
        cb(nowMs);
      }
    }
  };

  g.window = win;
  g.document = doc;
  g.HTMLInputElement = FakeInputElement;
  g.HTMLTextAreaElement = FakeTextAreaElement;
  g.HTMLSelectElement = FakeSelectElement;
  g.requestAnimationFrame = requestAnimationFrameShim;
  g.cancelAnimationFrame = cancelAnimationFrameShim;

  const restore = () => {
    for (const key of prevKeys) {
      const entry = saved.get(key)!;
      if (entry.had) {
        g[key] = entry.value;
      } else {
        delete g[key];
      }
    }
  };

  return Promise.resolve()
    .then(() => run({ win, doc, rafCallbacks, stepRaf }))
    .finally(restore);
}

describe('Phase 1 Architecture, Lifecycle & Zero-Churn Optimization Verification', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('1. Polymorphic ArcadeHub & PinballMachineAdapter registry + URL path helpers + zero-churn containers', async () => {
    // Registry manifests & bay positions (Space Cadet · Batman · Galaga · Video Poker)
    expect(MACHINE_REGISTRY.map((m) => m.id)).toEqual([
      'space_cadet',
      'batman_1991',
      'galaga_1981',
      'video_poker',
    ]);
    expect(ARCADE_BAYS.length).toBe(4);
    expect(computeBayWorldX(0, 2)).toBeCloseTo(-BAY_SPACING / 2, 6);
    expect(computeBayWorldX(1, 2)).toBeCloseTo(BAY_SPACING / 2, 6);
    expect(computeBayWorldX(0, 3)).toBeCloseTo(-BAY_SPACING, 6);
    expect(computeBayWorldX(1, 3)).toBeCloseTo(0, 6);
    expect(computeBayWorldX(2, 3)).toBeCloseTo(BAY_SPACING, 6);
    expect(getMachineManifest('space_cadet').slug).toBe('space-cadet');
    expect(getMachineManifest('batman_1991').slug).toBe('batman-1991');
    expect(getMachineManifest('galaga_1981').slug).toBe('galaga');
    expect(getMachineManifest('video_poker').slug).toBe('video-poker');
    expect(getMachineSlug('space_cadet')).toBe('space-cadet');
    expect(getMachineSlug('batman_1991')).toBe('batman-1991');
    expect(getMachineSlug('galaga_1981')).toBe('galaga');
    expect(getMachineSlug('video_poker')).toBe('video-poker');

    // buildMachinePath & resolveMachineFromPathname with root & custom basePath
    expect(buildMachinePath('ARCADE', 'space_cadet')).toBe('/');
    expect(buildMachinePath('PLAY', 'space_cadet')).toBe('/play/space-cadet');
    expect(buildMachinePath('PLAY', 'batman_1991')).toBe('/play/batman-1991');
    expect(buildMachinePath('ARCADE', 'batman_1991', '/arcade/pinball/')).toBe('/arcade/pinball');
    expect(buildMachinePath('PLAY', 'batman_1991', '/arcade/pinball/')).toBe(
      '/arcade/pinball/play/batman-1991',
    );
    expect(buildMachinePath('PLAY', 'space_cadet', 'arcade/pinball')).toBe(
      '/arcade/pinball/play/space-cadet',
    );

    expect(resolveMachineFromPathname('/')).toBeNull();
    expect(resolveMachineFromPathname('/play/space-cadet')).toBe('space_cadet');
    expect(resolveMachineFromPathname('/play/space_cadet/')).toBe('space_cadet');
    expect(resolveMachineFromPathname('/play/batman-1991?ref=test#top')).toBe('batman_1991');
    expect(resolveMachineFromPathname('/arcade/pinball', '/arcade/pinball')).toBeNull();
    expect(
      resolveMachineFromPathname('/arcade/pinball/play/batman-1991/', '/arcade/pinball/'),
    ).toBe('batman_1991');
    expect(
      resolveMachineFromPathname('/other-prefix/play/batman-1991', '/arcade/pinball'),
    ).toBeNull();
    expect(resolveMachineFromPathname('/play/unknown-table')).toBeNull();
    expect(resolveMachineFromPathname('/play/%E0%A4%A')).toBeNull();

    // HighScoreStore zero-churn cached entries & version counter
    const storage = new MemoryStorage();
    const store = new HighScoreStore(storage, 'test_hs_v1', {
      machineId: 'space_cadet',
      fetchFn: undefined,
    });
    const v0 = store.getVersion();
    const entriesRef0 = store.getEntries();
    expect(store.getEntries()).toBe(entriesRef0);

    store.recordScore(250_000, 95_000, '2026-11-30T12:00:00.000Z', 'ACE');
    const v1 = store.getVersion();
    expect(v1).toBe(v0 + 1);
    const entriesRef1 = store.getEntries();
    expect(entriesRef1).not.toBe(entriesRef0);
    expect(store.getEntries()).toBe(entriesRef1);

    // Polymorphic ArcadeHub & zero-churn reused containers
    const hub = new ArcadeHub({
      storage: new MemoryStorage(),
      seed1: 111,
      seed2: 222,
      fetchFn: async () => new Response(null, { status: 404 }),
    });

    try {
      const machines = hub.getMachines();
      expect(machines.length).toBe(4);
      expect(machines.map((m) => m.id)).toEqual([
        'space_cadet',
        'batman_1991',
        'galaga_1981',
        'video_poker',
      ]);
      expect(hub.getMachine('space_cadet')).toBe(machines[0]);
      expect(hub.getMachine('batman_1991')).toBe(machines[1]);
      expect(hub.getMachine('galaga_1981')).toBe(machines[2]);
      expect(hub.getMachine('video_poker')).toBe(machines[3]);
      expect(machines[0].lampSchema.count).toBe(142);
      expect(machines[1].lampSchema.count).toBe(48);
      const scBufA = machines[0].updateLamps(0);
      const scBufB = machines[0].updateLamps(0.25);
      const bmBufA = machines[1].updateLamps(0);
      const bmBufB = machines[1].updateLamps(0.25);
      expect(scBufA).toBeInstanceOf(Float32Array);
      expect(scBufA.length).toBe(142 * 4);
      expect(scBufB).toBe(scBufA);
      expect(machines[0].getLampBuffer()).toBe(scBufA);
      expect(bmBufA).toBeInstanceOf(Float32Array);
      expect(bmBufA.length).toBe(48 * 4);
      expect(bmBufB).toBe(bmBufA);
      expect(machines[1].getLampBuffer()).toBe(bmBufA);

      // HUD state reflects focused cabinet in ARCADE and active cabinet in PLAY
      expect(hub.getHudState().machineId).toBe('space_cadet');
      expect(hub.cycleFocus(1)).toBe('batman_1991');
      expect(hub.getHudState().machineId).toBe('batman_1991');

      const { startedNewRun } = hub.selectMachine('space_cadet');
      expect(startedNewRun).toBe(true);
      expect(hub.getCameraMode()).toBe('PLAY');
      expect(hub.getHudState().machineId).toBe('space_cadet');
      expect(hub.getHudState().cameraMode).toBe('PLAY');

      // Reused stepResult, snapshot, physicsSnapshot, gameSnapshot & HUD leaderboard references
      const stepA = hub.update(1 / 60);
      const snapA = hub.getSnapshot();
      const hudA = hub.getHudState();
      const lbRefA = hudA.leaderboard;
      const pipsRefA = hudA.progressPips;

      const stepB = hub.update(1 / 60);
      const snapB = hub.getSnapshot();
      const hudB = hub.getHudState();

      expect(stepB).toBe(stepA);
      expect(stepB.eventsByMachine).toBe(stepA.eventsByMachine);
      expect(snapB).toBe(snapA);
      expect(snapB.machines).toBe(snapA.machines);
      expect(snapB.machine1Physics).toBe(snapA.machine1Physics);
      expect(snapB.machine1Game).toBe(snapA.machine1Game);
      expect(snapB.machine2Physics).toBe(snapA.machine2Physics);
      expect(snapB.machine2Game).toBe(snapA.machine2Game);
      expect(hudB).toBe(hudA);
      expect(hudB.leaderboard).toBe(lbRefA);
      expect(hudB.progressPips).toBe(pipsRefA);
    } finally {
      hub.dispose();
    }
  });

  it('2. Rapier WASM dispose() idempotence + safe post-dispose step() returning []', () => {
    const scPhysics = new PinballPhysics(404);
    scPhysics.spawnBallInShooterLane();
    scPhysics.step(1 / 60);
    expect(scPhysics.isDisposed()).toBe(false);

    scPhysics.dispose();
    expect(scPhysics.isDisposed()).toBe(true);
    // Second dispose() must be a safe idempotent no-op (zero WASM double-free)
    expect(() => scPhysics.dispose()).not.toThrow();
    expect(scPhysics.step(1 / 60)).toEqual([]);
    expect(scPhysics.getSnapshot().ballActive).toBe(false);

    const bmPhysics = new BatmanPhysics(505);
    bmPhysics.spawnBallInShooterLane();
    bmPhysics.step(1 / 60);
    expect(bmPhysics.isDisposed()).toBe(false);

    bmPhysics.dispose();
    expect(bmPhysics.isDisposed()).toBe(true);
    expect(() => bmPhysics.dispose()).not.toThrow();
    expect(bmPhysics.step(1 / 60)).toEqual([]);
    expect(bmPhysics.getSnapshot().activeBallCount).toBe(0);
    expect(bmPhysics.getSnapshot().balls.length).toBe(0);

    // ArcadeHub dispose() idempotence + safe post-dispose update()
    const hub = new ArcadeHub({ storage: new MemoryStorage(), seed1: 1, seed2: 2 });
    hub.selectMachine('batman_1991');
    hub.update(1 / 60);
    hub.dispose();
    expect(() => hub.dispose()).not.toThrow();
    expect(hub.machine1Physics.isDisposed()).toBe(true);
    expect(hub.machine2Physics.isDisposed()).toBe(true);

    const postDisposeStep = hub.update(1 / 60);
    expect(postDisposeStep.machine1Events).toEqual([]);
    expect(postDisposeStep.machine2Events).toEqual([]);
    expect(postDisposeStep.eventsByMachine.space_cadet).toEqual([]);
    expect(postDisposeStep.eventsByMachine.batman_1991).toEqual([]);
  });

  it('3. InputController lifecycle hardening: detach(), isActive: () => false, and form/contentEditable focus guards', async () => {
    await installDomShim(({ win, doc }) => {
      let active = true;
      const leftEvents: boolean[] = [];
      const rightEvents: boolean[] = [];
      const plungerEvents: boolean[] = [];
      let escapeCount = 0;

      const input = new InputController({
        isActive: () => active,
        canControlMachine: () => true,
        onLeftFlipper: (p) => leftEvents.push(p),
        onRightFlipper: (p) => rightEvents.push(p),
        onPlunger: (h) => plungerEvents.push(h),
        onEscape: () => {
          escapeCount += 1;
        },
      });

      input.attach();
      expect(win.listeners.length).toBe(3);

      // Normal active gameplay prevents default & routes flipper input
      const downRes = win.dispatchEvent('keydown', { code: 'KeyA' });
      expect(downRes.defaultPrevented).toBe(true);
      expect(leftEvents).toEqual([true]);

      // Focusing HTMLInputElement / HTMLTextAreaElement / HTMLSelectElement / isContentEditable bypasses preventDefault()
      const inputEl = doc.createElement('input');
      const textareaEl = doc.createElement('textarea');
      const selectEl = doc.createElement('select');
      const editableDiv = doc.createElement('div');
      editableDiv.isContentEditable = true;

      for (const formEl of [inputEl, textareaEl, selectEl, editableDiv]) {
        doc.activeElement = formEl;
        for (const code of ['KeyA', 'KeyD', 'Space', 'Escape', 'Enter']) {
          const kd = win.dispatchEvent('keydown', { code });
          const ku = win.dispatchEvent('keyup', { code });
          expect(kd.defaultPrevented).toBe(false);
          expect(ku.defaultPrevented).toBe(false);
        }
      }
      // Held left flipper was cleanly released when text focus began
      expect(leftEvents).toEqual([true, false]);
      expect(rightEvents).toEqual([]);
      expect(plungerEvents).toEqual([]);
      expect(escapeCount).toBe(0);

      doc.activeElement = null;

      // Hold plunger while active, then flip isActive -> false: bypasses preventDefault() & releases held input
      expect(win.dispatchEvent('keydown', { code: 'Space' }).defaultPrevented).toBe(true);
      expect(plungerEvents).toEqual([true]);

      active = false;
      expect(win.dispatchEvent('keydown', { code: 'KeyD' }).defaultPrevented).toBe(false);
      expect(win.dispatchEvent('keydown', { code: 'Escape' }).defaultPrevented).toBe(false);
      expect(win.dispatchEvent('keyup', { code: 'Space' }).defaultPrevented).toBe(false);
      expect(plungerEvents).toEqual([true, false]);
      expect(rightEvents).toEqual([]);
      expect(escapeCount).toBe(0);

      // Re-enable active, press right flipper, then detach(): removes listeners, releases held keys, blocks preventDefault()
      active = true;
      expect(win.dispatchEvent('keydown', { code: 'KeyD' }).defaultPrevented).toBe(true);
      expect(rightEvents).toEqual([true]);

      input.detach();
      expect(win.listeners.length).toBe(0);
      expect(rightEvents).toEqual([true, false]);

      // Even if a stale listener reference were invoked directly or window receives events after detach():
      expect(win.dispatchEvent('keydown', { code: 'KeyA' }).defaultPrevented).toBe(false);
      expect(win.dispatchEvent('keydown', { code: 'Escape' }).defaultPrevented).toBe(false);
      expect(leftEvents).toEqual([true, false]);
      expect(escapeCount).toBe(0);
    });
  });

  it('4. Unified SharedAudioContextManager + SoundEngine.dispose() + BatmanAudioEngine.dispose()', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevFetch = globalThis.fetch;
    const prevAudio = g.Audio;

    await installDomShim(async ({ win }) => {
      let createdContexts = 0;
      let closeCalls = 0;
      let createdOscillators = 0;
      const stoppedBufferSources: number[] = [];

      class MockAudioContext {
        public state: AudioContextState = 'running';
        public sampleRate = 44100;
        public currentTime = 0;
        public destination = {};

        constructor() {
          createdContexts += 1;
        }

        public createGain() {
          return {
            gain: {
              value: 1,
              setValueAtTime: () => {},
              linearRampToValueAtTime: () => {},
              exponentialRampToValueAtTime: () => {},
            },
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
          };
        }

        public createDynamicsCompressor() {
          return {
            threshold: { value: 0 },
            knee: { value: 0 },
            ratio: { value: 0 },
            attack: { value: 0 },
            release: { value: 0 },
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
          };
        }

        public createStereoPanner() {
          return {
            pan: { value: 0 },
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
          };
        }

        public createBiquadFilter() {
          return {
            type: 'lowpass',
            frequency: {
              value: 440,
              setValueAtTime: () => {},
              exponentialRampToValueAtTime: () => {},
            },
            Q: { value: 1 },
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
          };
        }

        public createOscillator() {
          createdOscillators += 1;
          return {
            type: 'sine',
            frequency: {
              value: 440,
              setValueAtTime: () => {},
              exponentialRampToValueAtTime: () => {},
            },
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
            start: () => {},
            stop: () => {},
          };
        }

        public createBuffer(_channels: number, length: number, sampleRate: number) {
          const data = new Float32Array(length);
          return {
            duration: length / sampleRate,
            length,
            sampleRate,
            numberOfChannels: 1,
            getChannelData: () => data,
          };
        }

        public async decodeAudioData() {
          return this.createBuffer(1, 2205, 11025);
        }

        public createBufferSource() {
          const id = stoppedBufferSources.length + 1;
          return {
            buffer: null,
            playbackRate: { value: 1 },
            onended: null as (() => void) | null,
            connect: <T>(dest: T): T => dest,
            disconnect: () => {},
            start: () => {},
            stop: () => {
              stoppedBufferSources.push(id);
            },
          };
        }

        public async resume() {
          this.state = 'running';
        }

        public async close() {
          closeCalls += 1;
          this.state = 'closed';
        }
      }

      class MockHtmlAudio {
        public static instances: MockHtmlAudio[] = [];
        public src: string;
        public loop = false;
        public volume = 1;
        public paused = false;
        public removedSrcAttr = false;
        public loadCalled = false;

        constructor(url = '') {
          this.src = url;
          MockHtmlAudio.instances.push(this);
        }

        public async play(): Promise<void> {
          this.paused = false;
        }

        public pause(): void {
          this.paused = true;
        }

        public removeAttribute(attr: string): void {
          if (attr === 'src') {
            this.removedSrcAttr = true;
            this.src = '';
          }
        }

        public load(): void {
          this.loadCalled = true;
        }
      }

      win.AudioContext = MockAudioContext;
      g.Audio = MockHtmlAudio;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/assets/audio/batman/original_rom/manifest.json')) {
          return {
            ok: true,
            json: async () => ({
              profile: 'original_rom',
              label: '1991 ROM',
              totalFiles: 1,
              events: {
                main_theme: ['/assets/audio/batman/original_rom/main_theme.ogg'],
              },
            }),
          } as Response;
        }
        if (url.includes('/assets/audio/space_cadet/')) {
          return {
            ok: true,
            arrayBuffer: async () => new ArrayBuffer(64),
          } as Response;
        }
        return { ok: false, status: 404 } as Response;
      }) as typeof fetch;

      vi.useFakeTimers();
      try {
        const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

        const manager = new SharedAudioContextManager();
        const sound1 = new SoundEngine(manager);
        const sound2 = new BatmanAudioEngine(manager);

        sound1.unlock();
        sound2.unlock();

        // Both engines share the exact same single AudioContext & shared white-noise AudioBuffer
        expect(createdContexts).toBe(1);
        const sharedCtx = manager.getContext();
        expect(sharedCtx).not.toBeNull();
        expect(manager.getNoiseBuffer(0.25)).toBe(manager.getNoiseBuffer(0.25));

        // Let WAV preloads & Batman manifests settle
        await vi.advanceTimersByTimeAsync(10);
        await sound2.loadManifests();

        // Trigger active Space Cadet WAV buffer source so SoundEngine.dispose() stops active voices
        sound1.handlePhysicsEvent({ type: 'black_hole_captured', points: 20_000 });

        // Start Batman HTMLAudioElement BGM & schedule multi-note chord timers via playChord()
        sound2.setActiveForPlayer(true);
        sound2.setMusicMode('main_theme');
        expect(MockHtmlAudio.instances.length).toBe(1);
        const bgmEl = MockHtmlAudio.instances[0];
        expect(bgmEl.paused).toBe(false);

        // 'joker_hole_hit' has no external SFX in our mock manifest -> schedules 5 setTimeout handles in playChord()
        sound2.handleEvent({
          type: 'joker_hole_hit',
          hole: 'mouth',
          points: 4_000_000,
          litMouthPayout: true,
          shootJokerStarted: false,
          callout: 'JOKER JACKPOT',
        });
        const oscCountBeforeDispose = createdOscillators;

        // Disposing engines cancels pending chord setTimeouts, stops active sources, pauses/clears BGM,
        // and leaves externally owned AudioContext open until manager.dispose()
        sound1.dispose();
        expect(stoppedBufferSources.length).toBeGreaterThanOrEqual(1);

        const clearCallsBefore = clearTimeoutSpy.mock.calls.length;
        sound2.dispose();
        expect(clearTimeoutSpy.mock.calls.length - clearCallsBefore).toBe(5);
        expect(bgmEl.paused).toBe(true);
        expect(bgmEl.removedSrcAttr).toBe(true);
        expect(bgmEl.src).toBe('');
        expect(bgmEl.loadCalled).toBe(true);
        expect(closeCalls).toBe(0);

        // Advancing timers past chord step intervals produces ZERO post-dispose oscillator notes
        await vi.advanceTimersByTimeAsync(2000);
        expect(createdOscillators).toBe(oscCountBeforeDispose);

        // Disposing SharedAudioContextManager closes hardware AudioContext exactly ONCE (idempotent)
        await manager.dispose();
        await manager.dispose();
        expect(closeCalls).toBe(1);
        expect(manager.isDisposed()).toBe(true);
        expect(manager.getContext()).toBeNull();
        expect(manager.unlock()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    }).finally(() => {
      globalThis.fetch = prevFetch;
      if (prevAudio === undefined) {
        delete g.Audio;
      } else {
        g.Audio = prevAudio;
      }
    });
  });

  it('5. HolographicHud + CSS + Asset hygiene: zero backdrop-filter/holoMicroPulse, position:absolute, 0-write dirty check, position restore, 36 WAVs, no PlayfieldArt.ts', async () => {
    const cssPath = path.resolve(process.cwd(), 'src/ui/holographicHud.css');
    const cssText = fs.readFileSync(cssPath, 'utf8');
    const cssNoComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(cssNoComments).not.toMatch(/backdrop-filter/i);
    expect(cssNoComments).not.toMatch(/holoMicroPulse/);

    const holoRootBlock = /\.holo-root\s*\{([^}]*)\}/.exec(cssNoComments);
    expect(holoRootBlock).not.toBeNull();
    expect(holoRootBlock![1]).toMatch(/position\s*:\s*absolute\s*;/);
    expect(holoRootBlock![1]).not.toMatch(/position\s*:\s*fixed\s*;/);

    // Asset hygiene checks: exact 36 Space Cadet WAVs & PlayfieldArt.ts deleted
    const scAudioDir = path.resolve(process.cwd(), 'public/assets/audio/space_cadet');
    const wavFiles = (fs.readdirSync(scAudioDir) as string[]).filter((f: string) =>
      f.toUpperCase().endsWith('.WAV'),
    );
    expect(wavFiles.length).toBe(36);

    const playfieldArtPath = path.resolve(process.cwd(), 'src/scene/PlayfieldArt.ts');
    expect(fs.existsSync(playfieldArtPath)).toBe(false);

    // HolographicHud shallow dirty-checking & host container position restoration
    await installDomShim(({ win, doc }) => {
      // Case A: container with no positioning context -> temporarily set to 'relative', restored to '' on dispose()
      const unpositionedHost = doc.createElement('div');
      expect(unpositionedHost.style.position).toBe('');

      const hud = new HolographicHud(unpositionedHost as unknown as HTMLElement, {
        onSubmitName: () => {},
        onSkipName: () => {},
        onStepBackToArcade: () => {},
        onArcadePrev: () => {},
        onArcadeNext: () => {},
        onArcadePlay: () => {},
      });
      expect(unpositionedHost.style.position).toBe('relative');
      expect(unpositionedHost.querySelectorByClass('holo-root')).not.toBeNull();

      const sampleState: HolographicHudState = {
        cameraMode: 'PLAY',
        machineId: 'space_cadet',
        machineTitle: 'SPACE CADET',
        machineSubtitle: 'ORBITAL PINBALL • 1995',
        accentHex: '#38bdf8',
        accentGlowRgba: 'rgba(56, 189, 248, 0.42)',
        canCyclePrev: true,
        canCycleNext: true,
        gameState: 'PLAYING',
        score: 125_500,
        multiplier: 2,
        ballNumber: 1,
        totalBalls: 3,
        ballSaveActive: true,
        extraBalls: 1,
        headline: 'SHOOT THE LEFT RAMP',
        subtext: 'Light missions & build field multiplier',
        isEventCallout: false,
        progressLabel: 'FUEL',
        progressPips: [
          { lit: true, color: '#fde047' },
          { lit: true, color: '#facc15' },
          { lit: false, color: '#fb923c' },
        ],
        secondaryLabel: 'BONUS',
        secondaryValue: '25,000',
        leaderboard: [
          {
            name: 'NOVA',
            score: 500_000,
            runDurationMs: 120_000,
            dateSet: '2026-11-30T00:00:00.000Z',
          },
        ],
        projectedRank: 2,
        awaitingNameEntry: false,
        achievedRank: null,
        finalScore: 0,
      };

      hud.update(sampleState);
      expect(doc.mutations).toBeGreaterThan(0);
      expect(unpositionedHost.querySelectorByClass('holo-timer')).toBeNull();
      expect(unpositionedHost.querySelectorByClass('holo-m-timer')).toBeNull();
      expect(unpositionedHost.querySelectorByClass('holo-lb-duration')).toBeNull();
      expect(unpositionedHost.querySelectorByClass('holo-mobile-gameover')).toBeNull();
      expect(unpositionedHost.querySelectorByClass('holo-gameover-whisper')).toBeNull();
      expect(unpositionedHost.querySelectorByClass('holo-root')?.classList.contains('is-live-play')).toBe(
        true,
      );
      expect(unpositionedHost.querySelectorByClass('holo-lb-date')?.textContent).toBe('30-11-2026');

      // Reset mutation counter and update with identical state -> strictly 0 DOM mutations!
      doc.mutations = 0;
      hud.update(sampleState);
      expect(doc.mutations).toBe(0);

      // Even with a shallow-cloned state + cloned array references holding identical values -> 0 DOM mutations!
      const clonedState: HolographicHudState = {
        ...sampleState,
        progressPips: sampleState.progressPips.map((p) => ({ ...p })),
        leaderboard: sampleState.leaderboard.map((e) => ({ ...e })),
      };
      hud.update(clonedState);
      expect(doc.mutations).toBe(0);

      // Non-playing state (`IDLE` / `GAME_OVER`) strips `is-live-play` so mobile hides top score/stage/deck clutter
      hud.update({ ...sampleState, gameState: 'IDLE' });
      expect(unpositionedHost.querySelectorByClass('holo-root')?.classList.contains('is-live-play')).toBe(
        false,
      );

      hud.dispose();
      expect(unpositionedHost.querySelectorByClass('holo-root')).toBeNull();
      expect(unpositionedHost.style.position).toBe('');
      expect(win.listeners.length).toBe(0);

      // Case B: container with explicit inline position ('absolute') -> preserved untouched throughout lifecycle
      const positionedHost = doc.createElement('div');
      positionedHost.style.position = 'absolute';
      const hud2 = new HolographicHud(positionedHost as unknown as HTMLElement, {
        onSubmitName: () => {},
        onSkipName: () => {},
        onStepBackToArcade: () => {},
        onArcadePrev: () => {},
        onArcadeNext: () => {},
        onArcadePlay: () => {},
      });
      expect(positionedHost.style.position).toBe('absolute');
      hud2.dispose();
      expect(positionedHost.style.position).toBe('absolute');
    });
  });

  it('6. StaticBatcher (mergeStaticMeshes): preserves indexed BufferGeometry .index without expanding to non-indexed vertices', () => {
    const root = new THREE.Group();
    const sharedMat = new THREE.MeshStandardMaterial({ color: 0x336699, roughness: 0.4 });

    // BoxGeometry is indexed (24 unique vertices, 36 indices)
    const boxA = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const boxB = new THREE.BoxGeometry(0.1, 0.2, 0.1);
    expect(boxA.index).not.toBeNull();
    expect(boxB.index).not.toBeNull();
    const expectedUniqueVerts =
      boxA.getAttribute('position').count + boxB.getAttribute('position').count;
    const expectedIndices = boxA.index!.count + boxB.index!.count;

    const meshA = new THREE.Mesh(boxA, sharedMat);
    meshA.name = 'Post_A';
    meshA.position.set(-0.2, 0, 0.1);

    const meshB = new THREE.Mesh(boxB, sharedMat);
    meshB.name = 'Post_B';
    meshB.position.set(0.2, 0, -0.1);

    const dynamicMesh = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), sharedMat);
    dynamicMesh.name = 'Flipper_Left';

    root.add(meshA, meshB, dynamicMesh);

    const stats = mergeStaticMeshes(root, (obj) => obj.name.startsWith('Flipper_'));
    expect(stats.mergedSourceMeshes).toBe(2);
    expect(stats.createdBatches).toBe(1);
    expect(stats.savedDrawCalls).toBe(1);

    const batchMesh = root.getObjectByName('StaticBatch_0') as THREE.Mesh | undefined;
    expect(batchMesh).toBeDefined();
    expect(batchMesh!.geometry.index).not.toBeNull();
    expect(batchMesh!.geometry.getAttribute('position').count).toBe(expectedUniqueVerts);
    expect(batchMesh!.geometry.index!.count).toBe(expectedIndices);
    expect(batchMesh!.matrixAutoUpdate).toBe(false);

    // Preserved animated node remains untouched & keeps matrixAutoUpdate === true
    expect(root.getObjectByName('Flipper_Left')).toBe(dynamicMesh);
    expect(dynamicMesh.matrixAutoUpdate).toBe(true);
  });

  it('7. mountArcade lifecycle: mid-boot unmount(), syncUrl:false + basePath + onExit, and zero listener/RAF leaks', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevDisableAuto = g.__ARCADE_DISABLE_AUTO_MOUNT__;
    const prevFetch = globalThis.fetch;
    g.__ARCADE_DISABLE_AUTO_MOUNT__ = true;

    const { mountArcade } = await import('../main');

    globalThis.fetch = (async () => ({ ok: false, status: 404 }) as Response) as typeof fetch;

    try {
      await installDomShim(async ({ win, doc, rafCallbacks, stepRaf }) => {
        let sceneDisposedCount = 0;
        let sceneRenderFrames = 0;
        const createSceneSpy = vi.spyOn(ArcadeScene, 'create').mockImplementation(async (host) => {
          const canvas = doc.createElement('canvas');
          (host as unknown as FakeElement).appendChild(canvas);
          return {
            syncAndRender: () => {
              sceneRenderFrames += 1;
            },
            triggerMachineEffects: () => {},
            triggerMachine1Effects: () => {},
            triggerMachine2Effects: () => {},
            setQualityPreset: () => {},
            getQualityPreset: () => 'balanced',
            dispose: () => {
              sceneDisposedCount += 1;
              canvas.remove();
            },
          } as unknown as ArcadeScene;
        });

        try {
          // (A) Mid-boot unmount() before ready resolves: clean no-throw abort & 0 leaked listeners/RAFs
          const abortContainer = doc.createElement('div');
          const abortedInstance = mountArcade(abortContainer as unknown as HTMLElement, {
            syncUrl: false,
          });
          abortedInstance.unmount();
          await expect(abortedInstance.ready).resolves.toBeUndefined();
          expect(rafCallbacks.size).toBe(0);
          expect(win.listeners.length).toBe(0);
          expect(abortContainer.children.length).toBe(0);

          // (B) Full mount with basePath + syncUrl: false + onExit deep-linked into Batman Play View
          win.location.pathname = '/arcade/pinball/play/batman-1991';
          let exitCalled = 0;
          const host = doc.createElement('div');
          const app = mountArcade(host as unknown as HTMLElement, {
            basePath: '/arcade/pinball',
            syncUrl: false,
            onExit: () => {
              exitCalled += 1;
            },
          });

          await app.ready;
          expect(rafCallbacks.size).toBe(1);
          // syncUrl: false must NOT attach popstate or push history entries
          expect(win.listeners.some((l) => l.type === 'popstate')).toBe(false);
          expect(win.pushStateCalls.length).toBe(0);

          // Step 2 animation frames -> renders Batman PLAY HUD & scene frames cleanly
          stepRaf(16.67);
          stepRaf(33.34);
          expect(sceneRenderFrames).toBe(2);
          const holoRoot = host.querySelectorByClass('holo-root');
          expect(holoRoot).not.toBeNull();
          expect(holoRoot!.dataset.machine).toBe('batman_1991');
          expect(holoRoot!.classList.contains('is-play')).toBe(true);

          // First Escape in PLAY steps back to ARCADE without pushing URL or firing onExit
          win.dispatchEvent('keydown', { code: 'Escape' });
          stepRaf(50.0);
          expect(holoRoot!.classList.contains('is-arcade')).toBe(true);
          expect(win.pushStateCalls.length).toBe(0);
          expect(exitCalled).toBe(0);

          // Second Escape in ARCADE invokes host onExit() callback
          win.dispatchEvent('keydown', { code: 'Escape' });
          expect(exitCalled).toBe(1);

          // Full unmount() cleans up canvas, HUD DOM, RAF loop, and all window listeners
          const disposedBefore = sceneDisposedCount;
          app.unmount();
          app.unmount(); // idempotent second unmount()
          expect(sceneDisposedCount).toBe(disposedBefore + 1);
          expect(rafCallbacks.size).toBe(0);
          expect(win.listeners.length).toBe(0);
          expect(host.children.length).toBe(0);
        } finally {
          createSceneSpy.mockRestore();
        }
      });
    } finally {
      globalThis.fetch = prevFetch;
      if (prevDisableAuto === undefined) {
        delete g.__ARCADE_DISABLE_AUTO_MOUNT__;
      } else {
        g.__ARCADE_DISABLE_AUTO_MOUNT__ = prevDisableAuto;
      }
    }
  });

  it('8. Phase 2 Shader Kit & LampBatcher: 1-draw-call static lamp + light-pool batching, dynamic transform preservation, vertex-color baking, and leak-free dispose()', () => {
    const root = new THREE.Group();

    const staticLampA = new THREE.Mesh(
      new THREE.BoxGeometry(0.02, 0.01, 0.02),
      new THREE.MeshStandardMaterial({ color: 0xff2244, emissive: 0xdd1133 }),
    );
    staticLampA.name = 'BumperCap_0';
    staticLampA.position.set(-0.1, 0.02, 0.1);

    const staticLampB = new THREE.Mesh(
      new THREE.BoxGeometry(0.02, 0.01, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x22aaff, emissive: 0x1188ee }),
    );
    staticLampB.name = 'RolloverLED_0';
    staticLampB.position.set(0.1, 0.002, -0.1);

    const dynamicDropTarget = new THREE.Mesh(
      new THREE.BoxGeometry(0.025, 0.03, 0.008),
      new THREE.MeshStandardMaterial({ color: 0xefdb07, emissive: 0x7a6b02 }),
    );
    dynamicDropTarget.name = 'DropTarget_0';
    dynamicDropTarget.position.set(0, 0.011, -0.2);

    const solidToyA = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.04, 0.04),
      new THREE.MeshStandardMaterial({ color: 0xcc2233, roughness: 0.6, metalness: 0.0 }),
    );
    const solidToyB = new THREE.Mesh(
      new THREE.BoxGeometry(0.04, 0.04, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x2255cc, roughness: 0.6, metalness: 0.0 }),
    );
    solidToyB.position.x = 0.08;

    root.add(staticLampA, staticLampB, dynamicDropTarget, solidToyA, solidToyB);

    const lampBatch = buildLampBatch({
      root,
      lampCount: 3,
      lamps: [
        { lampIndex: 0, object: staticLampA },
        { lampIndex: 1, object: staticLampB },
        { lampIndex: 2, object: dynamicDropTarget, isDynamicTransform: true },
      ],
      lightPools: [
        { lampIndex: 0, x: -0.1, yHeight: 0.0018, z: 0.1, radius: 0.06, baseColorHex: 0xff2244 },
        { lampIndex: 1, x: 0.1, yHeight: 0.0018, z: -0.1, radius: 0.05, baseColorHex: 0x22aaff },
      ],
    });

    // 2 static lamps merged into 1 indexed mesh; 2 light pools merged into 1 indexed mesh
    expect(lampBatch.staticLampMesh).not.toBeNull();
    expect(lampBatch.staticLampMesh!.geometry.index).not.toBeNull();
    expect(lampBatch.staticLampMesh!.geometry.getAttribute('aLampIndex')).toBeDefined();
    expect(lampBatch.staticLampMesh!.geometry.getAttribute('aBaseColor')).toBeDefined();
    expect(lampBatch.mergedPoolMesh).not.toBeNull();
    expect(lampBatch.mergedPoolMesh!.geometry.index).not.toBeNull();

    // Dynamic DropTarget remains an independent node with movable Y position
    expect(root.getObjectByName('DropTarget_0')).toBe(dynamicDropTarget);
    dynamicDropTarget.position.y = -0.021;
    expect(dynamicDropTarget.position.y).toBeCloseTo(-0.021, 5);
    expect(dynamicDropTarget.geometry.getAttribute('aLampIndex')).toBeDefined();

    // Vertex-color baking collapses distinct solid-color meshes onto 1 shared ArcadeToonMaterial batch
    const sharedToon = createArcadeToonMaterial({ vertexColors: true });
    const sharedChrome = getStudioChromeMaterial({ vertexColors: true });
    bakeSubtreeMaterialsToVertexColors(root, {
      shouldSkip: (o) =>
        o === lampBatch.staticLampMesh ||
        o === lampBatch.mergedPoolMesh ||
        o === dynamicDropTarget,
      sharedSolidToonMat: sharedToon,
      sharedChromeVertexMat: sharedChrome,
    });
    const batchStats = mergeStaticMeshes(
      root,
      (o) =>
        o === lampBatch.staticLampMesh ||
        o === lampBatch.mergedPoolMesh ||
        o === dynamicDropTarget,
    );
    expect(batchStats.mergedSourceMeshes).toBe(2);
    expect(batchStats.createdBatches).toBe(1);

    const buf = new Float32Array(3 * 4);
    buf[3] = 0.85;
    lampBatch.updateFromBuffer(buf);
    expect(lampBatch.dataTexture.image.data[3]).toBeCloseTo(0.85, 5);

    lampBatch.dispose();
    sharedToon.dispose();
    disposeArcadeMaterialKit();
  });
});
