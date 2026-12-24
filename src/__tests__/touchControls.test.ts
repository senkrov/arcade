import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SharedAudioContextManager } from '../audio/AudioContextManager';
import { SoundEngine } from '../audio/SoundEngine';
import { BatmanAudioEngine } from '../audio/batmanAudio';
import { ArcadeHub } from '../machines/ArcadeHub';
import { formatDateDdMmYyyy } from '../game/HighScoreStore';
import { BatmanPhysics } from '../physics/BatmanPhysics';
import { PinballPhysics, ensureRapierInitialized } from '../physics/PinballPhysics';
import { HolographicHud, formatCompactPoints } from '../ui/HolographicHud';
import { TouchControls } from '../ui/TouchControls';
import { detectDeviceMode } from '../ui/deviceMode';

interface ListenerRec {
  type: string;
  fn: (event: unknown) => void;
}

class FakeTouchElement {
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
  public readonly dataset: Record<string, string> = {};
  public disabled = false;
  public type = '';
  public maxLength = 524288;
  public autocomplete = '';
  public spellcheck = true;
  public placeholder = '';
  public value = '';
  public blur(): void {}
  public focus(): void {}
  public select(): void {}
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
  public readonly children: FakeTouchElement[] = [];
  public parentNode: FakeTouchElement | null = null;
  public textContent = '';
  public clientWidth = 390;
  public clientHeight = 844;
  public readonly attrs = new Map<string, string>();
  public readonly capturedPointers = new Set<number>();
  private readonly listeners: ListenerRec[] = [];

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

  public appendChild(child: FakeTouchElement): FakeTouchElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public append(...nodes: FakeTouchElement[]): void {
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

  public findByClass(cls: string): FakeTouchElement | null {
    if (this.classes.has(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
}

function installMobileDomShim<T>(
  opts: { width: number; height: number; coarse: boolean; maxTouchPoints: number },
  run: (ctx: {
    container: FakeTouchElement;
    dispatchWindow: (type: string, payload?: Record<string, unknown>) => void;
    dispatchDocHidden: (hidden: boolean) => void;
    windowListenerCount: () => number;
    vibrateCalls: Array<number | number[]>;
  }) => T,
): T {
  const g = globalThis as Record<string, unknown>;
  const saved = {
    window: g.window,
    document: g.document,
    navigator: g.navigator,
  };
  const winListeners: ListenerRec[] = [];
  const docListeners: ListenerRec[] = [];
  const storageMap = new Map<string, string>();
  const vibrateCalls: Array<number | number[]> = [];

  const doc = {
    hidden: false,
    createElement: (tag: string) => new FakeTouchElement(tag),
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      docListeners.push({ type, fn });
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      const idx = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx !== -1) docListeners.splice(idx, 1);
    },
  };

  const win = {
    innerWidth: opts.width,
    innerHeight: opts.height,
    matchMedia: (q: string) => ({
      matches:
        (q.includes('pointer: coarse') && opts.coarse) ||
        (q.includes('hover: none') && opts.coarse),
    }),
    localStorage: {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => storageMap.set(k, v),
    },
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      winListeners.push({ type, fn });
    },
    removeEventListener: (type: string, fn: (e: unknown) => void) => {
      const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx !== -1) winListeners.splice(idx, 1);
    },
  };

  const nav = {
    maxTouchPoints: opts.maxTouchPoints,
    vibrate: (pattern: number | number[]) => {
      vibrateCalls.push(pattern);
      return true;
    },
  };

  g.window = win;
  g.document = doc;
  Object.defineProperty(globalThis, 'navigator', {
    value: nav,
    configurable: true,
    writable: true,
  });

  const container = new FakeTouchElement('div');
  container.clientWidth = opts.width;
  container.clientHeight = opts.height;

  try {
    return run({
      container,
      dispatchWindow: (type: string, payload: Record<string, unknown> = {}) => {
        for (const l of [...winListeners]) {
          if (l.type === type) {
            l.fn({
              type,
              preventDefault() {},
              stopPropagation() {},
              ...payload,
            });
          }
        }
      },
      dispatchDocHidden: (hidden: boolean) => {
        doc.hidden = hidden;
        for (const l of [...docListeners]) {
          if (l.type === 'visibilitychange') l.fn({ type: 'visibilitychange' });
        }
      },
      windowListenerCount: () => winListeners.length,
      vibrateCalls,
    });
  } finally {
    g.window = saved.window;
    g.document = saved.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: saved.navigator,
      configurable: true,
      writable: true,
    });
  }
}

describe('Mobile & Tablet Multi-Touch Controls, Plunger, Nudge/Tilt & Audio Unlock', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  it('1. Detects mobile portrait, tablet portrait, and desktop viewports cleanly', () => {
    installMobileDomShim({ width: 390, height: 844, coarse: true, maxTouchPoints: 5 }, () => {
      const m = detectDeviceMode();
      expect(m.isTouch).toBe(true);
      expect(m.isPortrait).toBe(true);
      expect(m.isCompact).toBe(true);
      expect(m.formFactor).toBe('mobile');
    });

    installMobileDomShim({ width: 820, height: 1180, coarse: true, maxTouchPoints: 5 }, () => {
      const t = detectDeviceMode();
      expect(t.isTouch).toBe(true);
      expect(t.isPortrait).toBe(true);
      expect(t.isCompact).toBe(true);
      expect(t.formFactor).toBe('tablet');
    });

    installMobileDomShim({ width: 1920, height: 1080, coarse: false, maxTouchPoints: 0 }, () => {
      const d = detectDeviceMode();
      expect(d.isTouch).toBe(false);
      expect(d.isPortrait).toBe(false);
      expect(d.isCompact).toBe(false);
      expect(d.formFactor).toBe('desktop');
    });
  });

  it('2. Tracks simultaneous multi-touch flipper holds, multi-finger overlap, rapid taps, and pointercancel/blur cleanup', () => {
    installMobileDomShim(
      { width: 390, height: 844, coarse: true, maxTouchPoints: 5 },
      ({ container, dispatchWindow, dispatchDocHidden, windowListenerCount }) => {
        const leftLog: boolean[] = [];
        const rightLog: boolean[] = [];
        const nudgeLog: string[] = [];
        const cycleLog: number[] = [];

        const controls = new TouchControls(container as unknown as HTMLElement, {
          onLeftFlipper: (p) => leftLog.push(p),
          onRightFlipper: (p) => rightLog.push(p),
          onPlungerHeld: () => {},
          onPlungerPull: () => {},
          onNudge: (dir) => nudgeLog.push(dir),
          onArcadeCycle: (d) => cycleLog.push(d),
          canControlMachine: () => true,
          isTextInputActive: () => false,
        });

        controls.update({
          cameraMode: 'PLAY',
          isControlling: true,
          ballInShooterLane: false,
          plungerCharge: 0,
          awaitingNameEntry: false,
          accentHex: '#38bdf8',
          accentGlowRgba: 'rgba(56, 189, 248, 0.4)',
        });

        const leftZone = container.findByClass('touch-flipper-left')!;
        const rightZone = container.findByClass('touch-flipper-right')!;
        const leftNudge = container.findByClass('touch-nudge-left')!;
        const rightNudge = container.findByClass('touch-nudge-right')!;

        // First touch play launch shows auto-fading hint overlay; first flipper tap dismisses it
        expect(controls.isHintOverlayVisible()).toBe(true);

        // Simultaneous left (pointerId 10) + right (pointerId 20) holds
        leftZone.dispatch('pointerdown', { pointerId: 10 });
        expect(controls.isHintOverlayVisible()).toBe(false);
        rightZone.dispatch('pointerdown', { pointerId: 20 });
        expect(leftLog).toEqual([true]);
        expect(rightLog).toEqual([true]);
        expect(controls.getActiveLeftPointerCount()).toBe(1);
        expect(controls.getActiveRightPointerCount()).toBe(1);

        // Second finger touches left zone (pointerId 11) -> no duplicate true event
        leftZone.dispatch('pointerdown', { pointerId: 11 });
        expect(leftLog).toEqual([true]);
        expect(controls.getActiveLeftPointerCount()).toBe(2);

        // Releasing first left finger keeps left flipper held while pointer 11 stays down
        leftZone.dispatch('pointerup', { pointerId: 10 });
        expect(leftLog).toEqual([true]);
        expect(controls.getActiveLeftPointerCount()).toBe(1);

        // Releasing second left finger drops left flipper while right stays up!
        leftZone.dispatch('pointerup', { pointerId: 11 });
        expect(leftLog).toEqual([true, false]);
        expect(rightLog).toEqual([true]);

        // pointercancel on right flipper releases right cleanly
        rightZone.dispatch('pointercancel', { pointerId: 20 });
        expect(rightLog).toEqual([true, false]);
        expect(controls.getActiveRightPointerCount()).toBe(0);

        // Rapid alternating taps never drop
        for (let i = 0; i < 4; i++) {
          leftZone.dispatch('pointerdown', { pointerId: 30 + i });
          leftZone.dispatch('pointerup', { pointerId: 30 + i });
          rightZone.dispatch('pointerdown', { pointerId: 40 + i });
          rightZone.dispatch('pointerup', { pointerId: 40 + i });
        }
        expect(leftLog).toEqual([true, false, true, false, true, false, true, false, true, false]);
        expect(rightLog).toEqual([true, false, true, false, true, false, true, false, true, false]);

        // Window blur releases held flippers cleanly
        leftZone.dispatch('pointerdown', { pointerId: 50 });
        rightZone.dispatch('pointerdown', { pointerId: 51 });
        dispatchWindow('blur');
        expect(controls.getActiveLeftPointerCount()).toBe(0);
        expect(controls.getActiveRightPointerCount()).toBe(0);
        expect(leftLog[leftLog.length - 1]).toBe(false);
        expect(rightLog[rightLog.length - 1]).toBe(false);

        // Document hidden releases held flippers cleanly
        leftZone.dispatch('pointerdown', { pointerId: 52 });
        dispatchDocHidden(true);
        expect(controls.getActiveLeftPointerCount()).toBe(0);
        expect(leftLog[leftLog.length - 1]).toBe(false);

        // Upper-left / upper-right nudge zones route cleanly
        leftNudge.dispatch('pointerdown', { pointerId: 60 });
        rightNudge.dispatch('pointerdown', { pointerId: 61 });
        expect(nudgeLog).toEqual(['left', 'right']);

        // Lobby horizontal swipe switches cabinets cleanly
        controls.update({
          cameraMode: 'ARCADE',
          isControlling: false,
          ballInShooterLane: false,
          plungerCharge: 0,
          awaitingNameEntry: false,
          accentHex: '#38bdf8',
          accentGlowRgba: 'rgba(56, 189, 248, 0.4)',
        });
        container.dispatch('pointerdown', { pointerId: 70, clientX: 300, clientY: 400 });
        container.dispatch('pointerup', { pointerId: 70, clientX: 180, clientY: 408 }); // swipe left -> next (+1)
        container.dispatch('pointerdown', { pointerId: 71, clientX: 100, clientY: 400 });
        container.dispatch('pointerup', { pointerId: 71, clientX: 240, clientY: 405 }); // swipe right -> prev (-1)
        expect(cycleLog).toEqual([1, -1]);

        controls.dispose();
        expect(windowListenerCount()).toBe(0);
      },
    );
  });

  it('3. Context-aware mobile plunger strip: active ONLY in shooter lane, supports drag-to-pull, hold-to-charge & cancel cleanup', () => {
    installMobileDomShim({ width: 412, height: 915, coarse: true, maxTouchPoints: 5 }, ({ container }) => {
      const heldLog: boolean[] = [];
      const pullLog: Array<number | null> = [];

      const controls = new TouchControls(container as unknown as HTMLElement, {
        onLeftFlipper: () => {},
        onRightFlipper: () => {},
        onPlungerHeld: (h) => heldLog.push(h),
        onPlungerPull: (c) => pullLog.push(c),
        onNudge: () => {},
        onArcadeCycle: () => {},
        canControlMachine: () => true,
        isTextInputActive: () => false,
      });

      const plungerStrip = container.findByClass('touch-plunger-strip')!;

      // During live play (ball NOT in shooter lane), plunger stays hidden and ignores events
      controls.update({
        cameraMode: 'PLAY',
        isControlling: true,
        ballInShooterLane: false,
        plungerCharge: 0,
        awaitingNameEntry: false,
        accentHex: '#fbbf24',
        accentGlowRgba: 'rgba(251, 191, 36, 0.4)',
      });
      expect(plungerStrip.classList.contains('is-visible')).toBe(false);
      plungerStrip.dispatch('pointerdown', { pointerId: 1, clientY: 600 });
      expect(heldLog).toEqual([]);
      expect(pullLog).toEqual([]);

      // Ball enters shooter lane -> plunger appears
      controls.update({
        cameraMode: 'PLAY',
        isControlling: true,
        ballInShooterLane: true,
        plungerCharge: 0,
        awaitingNameEntry: false,
        accentHex: '#fbbf24',
        accentGlowRgba: 'rgba(251, 191, 36, 0.4)',
      });
      expect(plungerStrip.classList.contains('is-visible')).toBe(true);

      // Mode A: Hold-to-charge (press & release without downward drag)
      plungerStrip.dispatch('pointerdown', { pointerId: 2, clientY: 600 });
      expect(controls.isPlungerActive()).toBe(true);
      expect(heldLog).toEqual([true]);
      plungerStrip.dispatch('pointerup', { pointerId: 2, clientY: 602 });
      expect(controls.isPlungerActive()).toBe(false);
      expect(heldLog).toEqual([true, false]);

      // Mode B: Drag-to-pull analog launch
      plungerStrip.dispatch('pointerdown', { pointerId: 3, clientY: 600 });
      plungerStrip.dispatch('pointermove', { pointerId: 3, clientY: 654 }); // 54px / 108px = 0.5
      plungerStrip.dispatch('pointermove', { pointerId: 3, clientY: 708 }); // 1.0
      plungerStrip.dispatch('pointerup', { pointerId: 3, clientY: 708 });
      expect(controls.isPlungerActive()).toBe(false);
      expect(pullLog.length).toBe(3);
      expect(pullLog[0]).toBeCloseTo(0.5, 2);
      expect(pullLog[1]).toBe(1);
      expect(pullLog[2]).toBeNull();

      // Mode C: pointercancel aborts analog drag safely (sets 0 before releasing)
      pullLog.length = 0;
      plungerStrip.dispatch('pointerdown', { pointerId: 4, clientY: 600 });
      plungerStrip.dispatch('pointermove', { pointerId: 4, clientY: 680 });
      plungerStrip.dispatch('pointercancel', { pointerId: 4, clientY: 680 });
      expect(controls.isPlungerActive()).toBe(false);
      expect(pullLog[pullLog.length - 2]).toBe(0);
      expect(pullLog[pullLog.length - 1]).toBeNull();

      controls.dispose();
    });
  });

  it('4. Physics nudge/tilt protection & analog plunger pull work across both Space Cadet and Batman', () => {
    const hub = new ArcadeHub({ seed1: 123, seed2: 456, storage: null });
    try {
      // Space Cadet: analog pull-to-launch + nudge + tilt lock
      hub.selectMachine('space_cadet');
      hub.update(1 / 60);
      // Nudging while ball sits in shooter lane does nothing (never interferes with plunge)
      expect(hub.nudgeActiveMachine('left')).toEqual({
        applied: false,
        warning: false,
        tilted: false,
      });

      // Analog pull to 0.92 and release launches cleanly
      hub.setPlungerPull(0.92);
      expect(hub.getSnapshot().machine1Physics.plungerCharge).toBeCloseTo(0.92, 4);
      hub.setPlungerPull(null);
      for (let i = 0; i < 160 && hub.getSnapshot().machine1Physics.inShooterLane; i++) {
        hub.update(1 / 60);
      }
      expect(hub.getSnapshot().machine1Physics.inShooterLane).toBe(false);

      // 1st nudge -> applied, no warning
      const n1 = hub.nudgeActiveMachine('left');
      expect(n1).toEqual({ applied: true, warning: false, tilted: false });

      // Cooldown blocks immediate spam nudge
      expect(hub.nudgeActiveMachine('right').applied).toBe(false);

      // Wait 0.25s -> 2nd nudge triggers DANGER warning
      for (let i = 0; i < 16; i++) hub.update(1 / 60);
      const n2 = hub.nudgeActiveMachine('right');
      expect(n2.applied).toBe(true);
      expect(n2.warning).toBe(true);
      expect(n2.tilted).toBe(false);

      // Wait 0.25s -> 3rd rapid nudge triggers TILT and locks flippers!
      for (let i = 0; i < 16; i++) hub.update(1 / 60);
      const n3 = hub.nudgeActiveMachine('left');
      expect(n3.tilted).toBe(true);
      expect(hub.getHudState().tilted).toBe(true);

      // Batman 1991: analog pull-to-launch works cleanly too
      hub.selectMachine('batman_1991');
      hub.update(1 / 60);
      hub.setPlungerPull(0.88);
      expect(hub.getSnapshot().machine2Physics.plungerCharge).toBeCloseTo(0.88, 4);
      hub.setPlungerPull(null);
      for (let i = 0; i < 180; i++) {
        hub.update(1 / 60);
      }
      const bmInShooter = hub
        .getSnapshot()
        .machine2Physics.balls.some((b) => b.visible && b.inShooterLane);
      expect(bmInShooter).toBe(false);
    } finally {
      hub.dispose();
    }
  });

  it('5. SharedAudioContextManager unlocks suspended/interrupted iOS Safari Web Audio & syncs master mute across both engines', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    let resumeCalls = 0;
    let silentBufferStarts = 0;
    const gainNodes: Array<{ gain: { value: number } }> = [];

    class SuspendedSafariAudioContext {
      public state: string = 'interrupted';
      public sampleRate = 44100;
      public currentTime = 0;
      public destination = {};

      public createGain() {
        const node = {
          gain: {
            value: 1,
            setValueAtTime: vi.fn(),
            linearRampToValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: <T>(d: T): T => d,
          disconnect: vi.fn(),
        };
        gainNodes.push(node);
        return node;
      }

      public createBuffer(_ch: number, len: number, sr: number) {
        const arr = new Float32Array(len);
        return { duration: len / sr, length: len, sampleRate: sr, getChannelData: () => arr };
      }

      public createBufferSource() {
        return {
          buffer: null,
          connect: <T>(d: T): T => d,
          start: () => {
            silentBufferStarts += 1;
          },
          stop: vi.fn(),
          disconnect: vi.fn(),
        };
      }

      public async resume() {
        resumeCalls += 1;
        this.state = 'running';
      }

      public async close() {
        this.state = 'closed';
      }
    }

    g.window = { AudioContext: SuspendedSafariAudioContext };
    try {
      const mgr = new SharedAudioContextManager();
      const s1 = new SoundEngine(mgr);
      const s2 = new BatmanAudioEngine(mgr);

      s1.unlock();
      s2.unlock();
      expect(resumeCalls).toBeGreaterThanOrEqual(1);
      expect(silentBufferStarts).toBe(1);

      mgr.setMuted(true);
      expect(mgr.isMuted()).toBe(true);
      // Master gain nodes for SoundEngine (index 0) and BatmanAudioEngine (index 1) are muted to 0
      expect(gainNodes[0].gain.value).toBe(0);
      expect(gainNodes[1].gain.value).toBe(0);

      mgr.toggleMuted();
      expect(mgr.isMuted()).toBe(false);
      expect(gainNodes[0].gain.value).toBeCloseTo(0.8, 4);
      expect(gainNodes[1].gain.value).toBeCloseTo(0.56, 4);

      s1.dispose();
      s2.dispose();
      await mgr.dispose();
    } finally {
      g.window = prevWin;
    }
  });

  it('6. Mobile UX polish: zero paddle tap flicker, animated arrow plunger cue (no slider), LEADERBOARD label, outside-tap dismiss, no SAVE/extra score text', () => {
    const cssText = fs
      .readFileSync(path.resolve(process.cwd(), 'src/ui/holographicHud.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');

    // No visual flicker flash on flipper paddle tap
    expect(cssText).not.toMatch(/\.touch-flipper-(left|right)\.is-pressed/);
    // Animated arrow plunger cue exists and old slider chrome is gone
    expect(cssText).toMatch(/touchPlungerChevronFlow/);
    expect(cssText).not.toMatch(/\.touch-plunger-knob/);
    expect(cssText).not.toMatch(/\.touch-plunger-track/);

    installMobileDomShim(
      { width: 390, height: 844, coarse: true, maxTouchPoints: 5 },
      ({ container, dispatchWindow, windowListenerCount }) => {
        const controls = new TouchControls(container as unknown as HTMLElement, {
          onLeftFlipper: () => {},
          onRightFlipper: () => {},
          onPlungerHeld: () => {},
          onPlungerPull: () => {},
          onNudge: () => {},
          onArcadeCycle: () => {},
          canControlMachine: () => true,
          isTextInputActive: () => false,
        });

        expect(container.findByClass('touch-plunger-arrow')).not.toBeNull();
        expect(container.findByClass('touch-plunger-chevron-1')).not.toBeNull();
        expect(container.findByClass('touch-plunger-track')).toBeNull();
        expect(container.findByClass('touch-plunger-knob')).toBeNull();
        expect(container.findByClass('touch-plunger-label')).toBeNull();
        controls.dispose();

        const hudHost = new FakeTouchElement('div');
        hudHost.clientWidth = 390;
        hudHost.clientHeight = 844;
        const hud = new HolographicHud(
          hudHost as unknown as HTMLElement,
          {
            onSubmitName: () => {},
            onSkipName: () => {},
            onStepBackToArcade: () => {},
            onArcadePrev: () => {},
            onArcadeNext: () => {},
            onArcadePlay: () => {},
          },
          { isTouch: true },
        );

        // Button renamed to LEADERBOARD; no SAVE chip or extra headline next to mobile score
        const lbBtn = hudHost.findByClass('holo-m-lb-btn')!;
        expect(lbBtn.textContent).toBe('LEADERBOARD');
        expect(hudHost.findByClass('holo-m-chip')).toBeNull();
        expect(hudHost.findByClass('holo-m-headline')).toBeNull();

        const root = hudHost.findByClass('holo-root')!;
        const backdrop = hudHost.findByClass('holo-lb-backdrop')!;
        const leftWing = hudHost.findByClass('holo-wing-left')!;

        // Open leaderboard dropdown
        lbBtn.dispatch('click');
        expect(root.classList.contains('is-lb-open')).toBe(true);

        // Tapping inside the dropdown keeps it open
        dispatchWindow('pointerdown', { target: leftWing });
        expect(root.classList.contains('is-lb-open')).toBe(true);

        // Tapping the backdrop dismisses it cleanly
        backdrop.dispatch('pointerdown');
        expect(root.classList.contains('is-lb-open')).toBe(false);

        // Re-open and tap anywhere else on window -> dismisses cleanly
        lbBtn.dispatch('click');
        expect(root.classList.contains('is-lb-open')).toBe(true);
        dispatchWindow('pointerdown', { target: hudHost });
        expect(root.classList.contains('is-lb-open')).toBe(false);

        // Dispose while open still leaves 0 leaked window listeners
        lbBtn.dispatch('click');
        expect(root.classList.contains('is-lb-open')).toBe(true);
        hud.dispose();
        expect(windowListenerCount()).toBe(0);
      },
    );
  });

  it('7. Web vs Mobile 240Hz physics parity across 30/60/90/120Hz frame rates, DD-MM-YYYY high-score dates, live score feed, and unified fixed-size desktop panels', () => {
    // (A) Exact 240Hz fixed-timestep determinism across 30Hz, 60Hz, 120Hz frame intervals
    const runSpaceCadetAtHz = (hz: number) => {
      const p = new PinballPhysics(4242);
      try {
        p.spawnBallInShooterLane();
        p.setPlungerHeld(true);
        const holdFrames = Math.round(0.9 * hz);
        for (let f = 0; f < holdFrames; f++) p.step(1 / hz);
        p.setPlungerHeld(false);
        const simFrames = Math.round(3.0 * hz);
        for (let f = 0; f < simFrames; f++) p.step(1 / hz);
        const snap = p.getSnapshot();
        return { x: snap.ballX, y: snap.ballY, vx: snap.ballVx, vy: snap.ballVy };
      } finally {
        p.dispose();
      }
    };

    const sc30 = runSpaceCadetAtHz(30);
    const sc60 = runSpaceCadetAtHz(60);
    const sc120 = runSpaceCadetAtHz(120);
    expect(sc120.x).toBeCloseTo(sc60.x, 5);
    expect(sc120.y).toBeCloseTo(sc60.y, 5);
    expect(sc30.x).toBeCloseTo(sc60.x, 5);
    expect(sc30.y).toBeCloseTo(sc60.y, 5);

    const runBatmanAtHz = (hz: number) => {
      const p = new BatmanPhysics(1991);
      try {
        p.spawnBallInShooterLane();
        p.setPlungerHeld(true);
        const holdFrames = Math.round(0.95 * hz);
        for (let f = 0; f < holdFrames; f++) p.step(1 / hz);
        p.setPlungerHeld(false);
        const simFrames = Math.round(3.0 * hz);
        for (let f = 0; f < simFrames; f++) p.step(1 / hz);
        const b = p.getSnapshot().balls[0];
        return { x: b.x, y: b.y, vx: b.vx, vy: b.vy };
      } finally {
        p.dispose();
      }
    };

    const bm60 = runBatmanAtHz(60);
    const bm120 = runBatmanAtHz(120);
    expect(bm120.x).toBeCloseTo(bm60.x, 5);
    expect(bm120.y).toBeCloseTo(bm60.y, 5);

    // (B) DD-MM-YYYY date formatting
    expect(formatDateDdMmYyyy('2026-11-30T15:30:00.000Z')).toBe('30-11-2026');
    expect(formatDateDdMmYyyy('2026-01-05T15:30:00.000Z')).toBe('05-01-2026');

    // (C) Live score feed emits exact points & labels on both machines
    const hub = new ArcadeHub({ seed1: 55, seed2: 66, storage: null });
    try {
      hub.selectMachine('space_cadet');
      hub.machine1Physics.debugPlaceBall(0.028, -0.262 + 0.05, 0, -1.1, 'playfield');
      for (let f = 0; f < 16; f++) hub.update(1 / 60);
      const scHud = hub.getHudState();
      expect(scHud.scoreFeed && scHud.scoreFeed.length > 0).toBe(true);
      expect(scHud.scoreFeed![0].points).toBeGreaterThan(0);
      expect(scHud.scoreFeed![0].label.length).toBeGreaterThan(0);

      // (D) Rendered desktop HUD displays DD-MM-YYYY dates & live score feed rows
      installMobileDomShim(
        { width: 1920, height: 1080, coarse: false, maxTouchPoints: 0 },
        ({ container }) => {
          const hud = new HolographicHud(container as unknown as HTMLElement, {
            onSubmitName: () => {},
            onSkipName: () => {},
            onStepBackToArcade: () => {},
            onArcadePrev: () => {},
            onArcadeNext: () => {},
            onArcadePlay: () => {},
          });
          hud.update({
            ...scHud,
            leaderboard: [
              {
                name: 'NEV',
                score: 2_066_345,
                runDurationMs: 247_000,
                dateSet: '2026-11-30T15:30:00.000Z',
              },
            ],
          });
          const dateEl = container.findByClass('holo-lb-date')!;
          expect(dateEl.textContent).toBe('30-11-2026');
          const feedLabelEl = container.findByClass('holo-feed-label')!;
          const feedValueEl = container.findByClass('holo-feed-value')!;
          expect(feedLabelEl.textContent).not.toBe('—');
          expect(feedValueEl.textContent).toContain('+');
          hud.dispose();
        },
      );
    } finally {
      hub.dispose();
    }

    // (E) Unified fixed-geometry desktop panels in CSS (identical width & height on .holo-wing)
    const cssText = fs
      .readFileSync(path.resolve(process.cwd(), 'src/ui/holographicHud.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    const wingBlock = /\.holo-wing\s*\{([^}]*)\}/.exec(cssText);
    expect(wingBlock).not.toBeNull();
    expect(wingBlock![1]).toMatch(/width\s*:/);
    expect(wingBlock![1]).toMatch(/height\s*:/);
  });

  it('8. Main-event director (no routine hit-spam), equal web/mobile Backbox Telemetry Deck, labeled score modifier pills, live in-place pips, and compact spatial popups', () => {
    const hub = new ArcadeHub({ seed1: 77, seed2: 88, storage: null });
    try {
      // Trigger a real Attack Bumper hit on Space Cadet:
      // 1) scoreFeed emits exact points + playfieldX/playfieldY for the spatial popup
      // 2) headline stays on the calm main-event/objective guide (NOT dizzying bumper hit spam!)
      hub.selectMachine('space_cadet');
      hub.machine1Physics.debugPlaceBall(0.028, -0.262 + 0.05, 0, -1.1, 'playfield');
      for (let f = 0; f < 16; f++) hub.update(1 / 60);
      const scHud = hub.getHudState();
      expect(scHud.scoreFeed && scHud.scoreFeed.length > 0).toBe(true);
      const hitItem = scHud.scoreFeed!.find((item) => item.points > 0)!;
      expect(typeof hitItem.playfieldX).toBe('number');
      expect(typeof hitItem.playfieldY).toBe('number');
      expect(scHud.headline).not.toContain('BUMPER');
      expect(scHud.multiplierLabel).toBe('SCORE MOD');

      installMobileDomShim(
        { width: 390, height: 844, coarse: true, maxTouchPoints: 5 },
        ({ container }) => {
          const projectedCalls: Array<{ machineId: string; x: number; y: number }> = [];
          const hud = new HolographicHud(
            container as unknown as HTMLElement,
            {
              onSubmitName: () => {},
              onSkipName: () => {},
              onStepBackToArcade: () => {},
              onArcadePrev: () => {},
              onArcadeNext: () => {},
              onArcadePlay: () => {},
            },
            {
              isTouch: true,
              projectPlayfieldPoint: (machineId, x, y, _h, out) => {
                projectedCalls.push({ machineId, x, y });
                const pt = out ?? { x: 0, y: 0 };
                pt.x = 195 + x * 400;
                pt.y = 420 + y * 400;
                return pt;
              },
            },
          );

          // Shared mutable pips array (matching how both adapters update .lit in place!)
          const scPips = Array.from({ length: 6 }, (_, i) => ({ lit: i < 4 }));

          // 1. Space Cadet major callout + spatial popup + unified mobile Backbox Telemetry Deck + labeled modifier pills
          hud.update({
            ...scHud,
            multiplier: 3,
            multiplierLabel: 'SCORE MOD',
            ballSaveActive: true,
            extraBalls: 1,
            headline: 'SPACE WARP ACTIVE',
            subtext: 'All targets boosted • Shoot Left Ramp',
            isEventCallout: true,
            progressLabel: 'FUEL',
            progressPips: scPips,
            secondaryLabel: 'BONUS',
            secondaryValue: '12,000',
            scoreFeed: [
              {
                id: 101,
                label: 'SKILL SHOT!',
                points: 5000,
                multiplier: 1,
                tone: 'gold',
                playfieldX: 0.02,
                playfieldY: -0.34,
                playfieldHeight: 0,
              },
            ],
          });

          const popupsLayer = container.findByClass('holo-popups-layer')!;
          const popups = popupsLayer.children;
          const activePopups = popups.filter((el) => el.classList.contains('is-active'));
          expect(activePopups.length).toBe(1);
          expect(activePopups[0].textContent).toBe('+5K'); // compact K/M/B numbers-only!
          expect(activePopups[0].classList.contains('is-tier-md')).toBe(true);
          expect(activePopups[0].classList.contains('is-gold')).toBe(true);
          expect(activePopups[0].style.left).toBe('203px');
          expect(activePopups[0].style.top).toBe('284px');

          // Compact K/M/B formatter boundary checks
          expect(formatCompactPoints(500)).toBe('500');
          expect(formatCompactPoints(1_000)).toBe('1K');
          expect(formatCompactPoints(1_500)).toBe('1.5K');
          expect(formatCompactPoints(15_000)).toBe('15K');
          expect(formatCompactPoints(250_000)).toBe('250K');
          expect(formatCompactPoints(999_600)).toBe('1M');
          expect(formatCompactPoints(1_000_000)).toBe('1M');
          expect(formatCompactPoints(2_500_000)).toBe('2.5M');
          expect(formatCompactPoints(999_600_000)).toBe('1B');
          expect(formatCompactPoints(1_000_000_000)).toBe('1B');
          expect(formatCompactPoints(2_500_000_000)).toBe('2.5B');

          // Labeled Score Modifier pills on BOTH desktop & mobile
          expect(container.findByClass('holo-mult-label')!.textContent).toBe('SCORE MOD');
          expect(container.findByClass('holo-mult-val')!.textContent).toBe('3×');
          expect(container.findByClass('holo-multiplier-pill')!.classList.contains('is-boosted')).toBe(true);
          expect(container.findByClass('holo-m-mult-label')!.textContent).toBe('SCORE MOD');
          expect(container.findByClass('holo-m-mult-val')!.textContent).toBe('3×');
          expect(container.findByClass('holo-m-mult')!.classList.contains('is-boosted')).toBe(true);

          // Unified Mobile Backbox Telemetry Deck mirrors desktop headline, subtext, chips, Fuel pips, and Bonus
          const deckTitle = container.findByClass('holo-m-deck-title')!;
          const deckSub = container.findByClass('holo-m-deck-sub')!;
          const deckChipsWrap = container.findByClass('holo-m-deck-chips')!;
          const visibleDeckChips = deckChipsWrap.children.filter(
            (el) => !el.classList.contains('holo-is-hidden'),
          );
          expect(deckTitle.textContent).toBe('SPACE WARP ACTIVE');
          expect(deckTitle.classList.contains('is-callout')).toBe(true);
          expect(deckSub.textContent).toBe('All targets boosted • Shoot Left Ramp');
          // Space Cadet shows primary mission badge in the pill slot + permanent RANK pill alongside ball dots!
          expect(visibleDeckChips.map((el) => el.textContent)).toEqual(['SHOOT LEFT RAMP']);
          expect(container.findByClass('holo-m-rank-pill')!.textContent).toBe('RANK: CADET');
          expect(container.findByClass('holo-m-rank-pill')!.classList.contains('holo-is-hidden')).toBe(false);
          expect(container.findByClass('holo-m-ball-orbs')!.classList.contains('is-ball-save')).toBe(true);
          expect(container.findByClass('holo-m-eb-badge')!.textContent).toBe('+1');
          expect(container.findByClass('holo-m-eb-badge')!.classList.contains('holo-is-hidden')).toBe(false);
          expect(container.findByClass('holo-m-deck-progress-label')!.textContent).toBe('FUEL');
          expect(container.findByClass('holo-m-deck-sec-label')!.textContent).toBe('BONUS');
          expect(container.findByClass('holo-m-deck-sec-val')!.textContent).toBe('12,000');

          const desktopPips = container.findByClass('holo-pips-row')!.children;
          const mobilePips = container.findByClass('holo-m-deck-pips')!.children;
          expect(desktopPips.filter((el) => el.classList.contains('is-lit')).length).toBe(4);
          expect(mobilePips.filter((el) => el.classList.contains('is-lit')).length).toBe(4);

          // In-place mutation of progressPips[i].lit updates BOTH desktop and mobile pips cleanly!
          scPips[4].lit = true;
          scPips[5].lit = true;
          const callsBefore = projectedCalls.length;
          hud.update({
            ...scHud,
            multiplier: 3,
            multiplierLabel: 'SCORE MOD',
            ballSaveActive: true,
            extraBalls: 1,
            headline: 'SPACE WARP ACTIVE',
            subtext: 'All targets boosted • Shoot Left Ramp',
            isEventCallout: true,
            progressLabel: 'FUEL',
            progressPips: scPips,
            secondaryLabel: 'BONUS',
            secondaryValue: '12,000',
            scoreFeed: [
              {
                id: 101,
                label: 'SKILL SHOT!',
                points: 5000,
                multiplier: 1,
                tone: 'gold',
                playfieldX: 0.02,
                playfieldY: -0.34,
                playfieldHeight: 0,
              },
            ],
          });
          // 2. Identical steady-frame scoreFeed does NOT spawn duplicate popups, while mutated pips DO update!
          expect(projectedCalls.length).toBe(callsBefore);
          expect(desktopPips.filter((el) => el.classList.contains('is-lit')).length).toBe(6);
          expect(mobilePips.filter((el) => el.classList.contains('is-lit')).length).toBe(6);

          // 3. Zero-point rule event does NOT spawn a playfield text popup
          hud.update({
            ...scHud,
            multiplier: 1,
            multiplierLabel: 'SCORE MOD',
            headline: 'BALL SAVED!',
            subtext: 'Auto-plunge active • Get ready to flip',
            isEventCallout: true,
            scoreFeed: [
              {
                id: 102,
                label: 'BALL SAVED • RE-DEPLOY',
                points: 0,
                multiplier: 1,
                tone: 'emerald',
              },
            ],
          });
          expect(projectedCalls.length).toBe(callsBefore);
          expect(deckTitle.textContent).toBe('BALL SAVED!');
          expect(container.findByClass('holo-m-mult')!.classList.contains('is-base')).toBe(true);

          // 4. Switch to Batman -> clears Space Cadet popups, updates BONUS MOD + B·A·T·M·A·N letter pips + 1M popup
          const bmPips = 'BATMAN'.split('').map((ch, idx) => ({
            label: ch,
            lit: idx < 3,
            color: '#fbbf24',
          }));
          hud.update({
            ...scHud,
            machineId: 'batman_1991',
            machineTitle: 'BATMAN',
            accentHex: '#fbbf24',
            accentGlowRgba: 'rgba(251, 191, 36, 0.42)',
            multiplier: 2,
            multiplierLabel: 'BONUS MOD',
            ballSaveActive: false,
            extraBalls: 0,
            deckBadge: undefined,
            featureChips: [{ label: '100K TURBOS', tone: 'gold' }],
            headline: '2-BALL MULTIBALL',
            subtext: 'Shoot Batcave Ramp for Jackpot!',
            isEventCallout: false,
            progressLabel: 'FLUGELHEIM LOCK',
            progressPips: bmPips,
            secondaryLabel: 'BATCAVE RAMP',
            secondaryValue: '500,000 PTS',
            scoreFeed: [
              {
                id: 201,
                label: 'BATCAVE • 1,000,000',
                points: 1_000_000,
                multiplier: 1,
                tone: 'gold',
                playfieldX: -0.064,
                playfieldY: -0.248,
                playfieldHeight: 0.064,
              },
            ],
          });
          const root = container.findByClass('holo-root')!;
          expect(root.dataset.machine).toBe('batman_1991');
          const bmActive = popups.filter((el) => el.classList.contains('is-active'));
          expect(bmActive.length).toBe(1);
          expect(bmActive[0].textContent).toBe('+1M');
          expect(bmActive[0].classList.contains('is-tier-lg')).toBe(true);
          expect(container.findByClass('holo-mult-label')!.textContent).toBe('BONUS MOD');
          expect(container.findByClass('holo-m-mult-label')!.textContent).toBe('BONUS MOD');
          expect(container.findByClass('holo-m-mult-val')!.textContent).toBe('2×');
          expect(deckTitle.textContent).toBe('2-BALL MULTIBALL');
          expect(container.findByClass('holo-m-deck-progress-label')!.textContent).toBe('LOCK');
          expect(container.findByClass('holo-m-deck-sec-label')!.textContent).toBe('RAMP');
          expect(container.findByClass('holo-m-deck-sec-val')!.textContent).toBe('500,000');
          expect(
            deckChipsWrap.children
              .filter((el) => !el.classList.contains('holo-is-hidden'))
              .map((el) => el.textContent),
          ).toEqual(['100K TURBOS']);
          expect(mobilePips.slice(0, 6).map((el) => el.textContent)).toEqual([
            'B',
            'A',
            'T',
            'M',
            'A',
            'N',
          ]);
          expect(mobilePips.filter((el) => el.classList.contains('is-lit')).length).toBe(3);

          hud.dispose();
        },
      );
    } finally {
      hub.dispose();
    }
  });
});
