import type { MachineControlScheme } from '../machines/registry';
import type { NudgeDirection } from '../machines/types';
import { detectDeviceMode, triggerHaptic, type DeviceModeState } from './deviceMode';

export interface TouchControlsCallbacks {
  onLeftFlipper: (pressed: boolean) => void;
  onRightFlipper: (pressed: boolean) => void;
  onPlungerHeld: (held: boolean) => void;
  onPlungerPull: (charge: number | null) => void;
  onNudge: (direction: NudgeDirection) => void;
  onArcadeCycle: (delta: -1 | 1) => void;
  onArcadeDragDelta?: (normalizedDeltaX: number) => void;
  onArcadeMoveAxis?: (axisX: number, axisY: number) => void;
  onArcadeFireHeld?: (held: boolean) => void;
  onArcadeToggleAutoFire?: () => void;
  onAudioUnlock?: () => void;
  canControlMachine: () => boolean;
  isTextInputActive: () => boolean;
}

export interface TouchControlsSyncState {
  cameraMode: 'ARCADE' | 'PLAY';
  isControlling: boolean;
  ballInShooterLane: boolean;
  plungerCharge: number;
  awaitingNameEntry: boolean;
  accentHex: string;
  accentGlowRgba: string;
  controlScheme?: MachineControlScheme;
  autoFireEnabled?: boolean;
}

const TOUCH_HINT_SEEN_KEY = 'arcade_touch_hint_seen_v1';
const HINT_AUTO_FADE_MS = 3800;
const PLUNGER_DRAG_THRESHOLD_PX = 10;
const PLUNGER_MAX_DRAG_PX = 108;
const LOBBY_SWIPE_THRESHOLD_PX = 46;

/**
 * Zero-latency multi-touch controller & context-aware overlay for mobile & tablet web play.
 * - Tracks every active touch independently by `pointerId` so simultaneous left+right flipper
 *   holds, multi-finger taps, and rapid releases never drop or stick.
 * - Shows a context-aware right-edge Plunger strip (drag-to-pull OR hold-to-charge) ONLY when
 *   a ball is waiting in the shooter lane, staying out of the right flipper's way during live play.
 * - Provides unobtrusive upper-left / upper-right nudge touch zones & lobby horizontal swipe.
 * - Completely dormant on desktop mouse/keyboard viewports.
 */
export class TouchControls {
  private readonly container: HTMLElement;
  private readonly callbacks: TouchControlsCallbacks;

  private readonly root: HTMLDivElement;
  private readonly playZonesEl: HTMLDivElement;
  private readonly leftFlipperZoneEl: HTMLDivElement;
  private readonly rightFlipperZoneEl: HTMLDivElement;
  private readonly leftNudgeZoneEl: HTMLDivElement;
  private readonly rightNudgeZoneEl: HTMLDivElement;
  private readonly plungerStripEl: HTMLDivElement;
  private readonly plungerArrowEl: HTMLDivElement;

  // Upright CRT Arcade Shooter invisible bottom-half swipe zone (zero visual buttons, matching Pinball purity!)
  private readonly crtZonesEl: HTMLDivElement;
  private readonly crtSwipeZoneEl: HTMLDivElement;

  private readonly hintOverlayEl: HTMLDivElement;
  private readonly hintPinballWrapEl: HTMLDivElement;
  private readonly hintCrtWrapEl: HTMLDivElement;
  private readonly hintCrtTitleEl: HTMLSpanElement;
  private readonly hintCrtSubEl: HTMLSpanElement;
  private readonly hintCrtBannerEl: HTMLDivElement;

  private readonly leftFlipperPointers = new Set<number>();
  private readonly rightFlipperPointers = new Set<number>();
  private plungerPointerId: number | null = null;
  private plungerMode: 'idle' | 'hold' | 'drag' = 'idle';
  private plungerStartY = 0;

  // Arcade CRT multi-finger swipe state (seamless thumb handoff without jumps or dropped swipes)
  private readonly crtSwipePointers = new Map<number, number>();
  private crtActiveSwipePointerId: number | null = null;

  private lobbySwipePointerId: number | null = null;
  private lobbySwipeStartX = 0;
  private lobbySwipeStartY = 0;

  private deviceMode: DeviceModeState;
  private touchEnabled: boolean;
  private disposed = false;

  private cameraMode: 'ARCADE' | 'PLAY' = 'ARCADE';
  private controlScheme: MachineControlScheme = 'pinball';
  private ballInShooterLane = false;
  private awaitingNameEntry = false;

  // Dirty-checked visual state (0 DOM writes on steady frames)
  private prevTouchVisible: boolean | null = null;
  private prevPlayZonesActive: boolean | null = null;
  private prevCrtZonesActive: boolean | null = null;
  private prevControlScheme: MachineControlScheme | null = null;
  private prevPlungerVisible: boolean | null = null;
  private prevPlungerPct = -1;
  private prevAccentHex: string | null = null;
  private prevAccentGlowRgba: string | null = null;
  private prevLeftVisual = false;
  private prevRightVisual = false;
  private prevPlungerVisual = false;

  private hintVisible = false;
  private hintSeenThisSession = false;
  private hintTimerId: ReturnType<typeof setTimeout> | null = null;
  private readonly nudgeFlashTimers = new Set<ReturnType<typeof setTimeout>>();

  private readonly onResizeBound: () => void;
  private readonly onWindowBlurBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly onWindowPointerMoveBound: (e: PointerEvent) => void;
  private readonly onWindowPointerUpBound: (e: PointerEvent) => void;
  private readonly onWindowPointerCancelBound: (e: PointerEvent) => void;
  private readonly onContainerPointerDownBound: (e: PointerEvent) => void;
  private readonly onContainerPointerUpBound: (e: PointerEvent) => void;
  private readonly onContainerPointerCancelBound: (e: PointerEvent) => void;

  constructor(container: HTMLElement, callbacks: TouchControlsCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.deviceMode = detectDeviceMode(container.clientWidth, container.clientHeight);
    this.touchEnabled = this.deviceMode.isTouch;
    this.hintSeenThisSession = this.readHintSeen();

    this.root = document.createElement('div');
    this.root.className = 'touch-root';

    // Play-mode touch zones container
    this.playZonesEl = document.createElement('div');
    this.playZonesEl.className = 'touch-play-zones';

    this.leftNudgeZoneEl = document.createElement('div');
    this.leftNudgeZoneEl.className = 'touch-zone touch-nudge-zone touch-nudge-left';
    this.leftNudgeZoneEl.setAttribute('aria-label', 'Nudge left');

    this.rightNudgeZoneEl = document.createElement('div');
    this.rightNudgeZoneEl.className = 'touch-zone touch-nudge-zone touch-nudge-right';
    this.rightNudgeZoneEl.setAttribute('aria-label', 'Nudge right');

    this.leftFlipperZoneEl = document.createElement('div');
    this.leftFlipperZoneEl.className = 'touch-zone touch-flipper-zone touch-flipper-left';
    this.leftFlipperZoneEl.setAttribute('aria-label', 'Left flipper');

    this.rightFlipperZoneEl = document.createElement('div');
    this.rightFlipperZoneEl.className = 'touch-zone touch-flipper-zone touch-flipper-right';
    this.rightFlipperZoneEl.setAttribute('aria-label', 'Right flipper');

    // Context-aware plunger zone near the hammer (subtle animated drag-down arrow, visible ONLY when ball is in launch chamber)
    this.plungerStripEl = document.createElement('div');
    this.plungerStripEl.className = 'touch-plunger-strip';
    this.plungerStripEl.setAttribute('role', 'slider');
    this.plungerStripEl.setAttribute(
      'aria-label',
      'Plunger launcher — drag down near hammer or hold to launch',
    );

    this.plungerArrowEl = document.createElement('div');
    this.plungerArrowEl.className = 'touch-plunger-arrow';
    this.plungerArrowEl.setAttribute('aria-hidden', 'true');

    const stem = document.createElement('span');
    stem.className = 'touch-plunger-stem';

    const chev1 = document.createElement('span');
    chev1.className = 'touch-plunger-chevron touch-plunger-chevron-1';

    const chev2 = document.createElement('span');
    chev2.className = 'touch-plunger-chevron touch-plunger-chevron-2';

    const chev3 = document.createElement('span');
    chev3.className = 'touch-plunger-chevron touch-plunger-chevron-3';

    this.plungerArrowEl.append(stem, chev1, chev2, chev3);
    this.plungerStripEl.append(this.plungerArrowEl);

    this.playZonesEl.append(
      this.leftNudgeZoneEl,
      this.rightNudgeZoneEl,
      this.leftFlipperZoneEl,
      this.rightFlipperZoneEl,
      this.plungerStripEl,
    );

    // Upright CRT Arcade Shooter invisible bottom-half swipe zone (zero visual buttons!)
    this.crtZonesEl = document.createElement('div');
    this.crtZonesEl.className = 'touch-crt-zones';

    this.crtSwipeZoneEl = document.createElement('div');
    this.crtSwipeZoneEl.className = 'touch-crt-swipe-zone';
    this.crtSwipeZoneEl.setAttribute(
      'aria-label',
      'Swipe left or right anywhere below top bar to steer fighter',
    );
    this.crtZonesEl.append(this.crtSwipeZoneEl);

    // Translucent auto-fading control-zone onboarding hint overlay (Pinball & CRT modes)
    this.hintOverlayEl = document.createElement('div');
    this.hintOverlayEl.className = 'touch-hint-overlay';
    this.hintOverlayEl.setAttribute('aria-hidden', 'true');

    this.hintPinballWrapEl = document.createElement('div');
    this.hintPinballWrapEl.className = 'touch-hint-mode touch-hint-pinball';

    const hintTopRow = document.createElement('div');
    hintTopRow.className = 'touch-hint-row touch-hint-row-top';
    hintTopRow.append(
      this.buildHintCell('NUDGE LEFT', 'TAP UPPER LEFT'),
      this.buildHintCell('NUDGE RIGHT', 'TAP UPPER RIGHT'),
    );

    const hintBottomRow = document.createElement('div');
    hintBottomRow.className = 'touch-hint-row touch-hint-row-bottom';
    hintBottomRow.append(
      this.buildHintCell('LEFT FLIPPER', 'HOLD OR TAP'),
      this.buildHintCell('RIGHT FLIPPER', 'HOLD OR TAP'),
    );

    const hintBanner = document.createElement('div');
    hintBanner.className = 'touch-hint-banner';
    hintBanner.textContent = 'DRAG DOWN NEAR PLUNGER TO LAUNCH  •  TAP ANYWHERE TO DISMISS';

    this.hintPinballWrapEl.append(hintTopRow, hintBottomRow, hintBanner);

    this.hintCrtWrapEl = document.createElement('div');
    this.hintCrtWrapEl.className = 'touch-hint-mode touch-hint-crt';

    const crtHintSpacer = document.createElement('div');
    crtHintSpacer.className = 'touch-hint-crt-spacer';

    const crtHintBottom = document.createElement('div');
    crtHintBottom.className = 'touch-hint-row touch-hint-row-single';
    const crtCell = document.createElement('div');
    crtCell.className = 'touch-hint-cell';
    this.hintCrtTitleEl = document.createElement('span');
    this.hintCrtTitleEl.className = 'touch-hint-title';
    this.hintCrtTitleEl.textContent = 'SWIPE LEFT / RIGHT';
    this.hintCrtSubEl = document.createElement('span');
    this.hintCrtSubEl.className = 'touch-hint-sub';
    this.hintCrtSubEl.textContent = 'DRAG ANYWHERE BELOW TOP BAR  •  AUTO-FIRE ACTIVE';
    crtCell.append(this.hintCrtTitleEl, this.hintCrtSubEl);
    crtHintBottom.append(crtCell);

    this.hintCrtBannerEl = document.createElement('div');
    this.hintCrtBannerEl.className = 'touch-hint-banner';
    this.hintCrtBannerEl.textContent =
      'MAX 2 SHOTS ON SCREEN (4 DUAL)  •  TAP ANYWHERE TO DISMISS';

    this.hintCrtWrapEl.append(crtHintSpacer, crtHintBottom, this.hintCrtBannerEl);
    this.hintOverlayEl.append(this.hintPinballWrapEl, this.hintCrtWrapEl);

    this.root.append(this.playZonesEl, this.crtZonesEl, this.hintOverlayEl);
    container.appendChild(this.root);

    this.bindZoneEvents();

    this.onResizeBound = this.handleResize.bind(this);
    this.onWindowBlurBound = this.handleWindowBlur.bind(this);
    this.onVisibilityChangeBound = this.handleVisibilityChange.bind(this);
    this.onWindowPointerMoveBound = this.handleWindowPointerMove.bind(this);
    this.onWindowPointerUpBound = this.handleWindowPointerEnd.bind(this);
    this.onWindowPointerCancelBound = this.handleWindowPointerEnd.bind(this);
    this.onContainerPointerDownBound = this.handleContainerPointerDown.bind(this);
    this.onContainerPointerUpBound = this.handleContainerPointerUp.bind(this);
    this.onContainerPointerCancelBound = this.handleContainerPointerCancel.bind(this);

    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onResizeBound);
      window.addEventListener('orientationchange', this.onResizeBound);
      window.addEventListener('blur', this.onWindowBlurBound);
      window.addEventListener('pointermove', this.onWindowPointerMoveBound);
      window.addEventListener('pointerup', this.onWindowPointerUpBound);
      window.addEventListener('pointercancel', this.onWindowPointerCancelBound);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    }
    container.addEventListener('pointerdown', this.onContainerPointerDownBound);
    container.addEventListener('pointerup', this.onContainerPointerUpBound);
    container.addEventListener('pointercancel', this.onContainerPointerCancelBound);
  }

  private buildHintCell(title: string, subtitle: string): HTMLDivElement {
    const cell = document.createElement('div');
    cell.className = 'touch-hint-cell';
    const titleEl = document.createElement('span');
    titleEl.className = 'touch-hint-title';
    titleEl.textContent = title;
    const subEl = document.createElement('span');
    subEl.className = 'touch-hint-sub';
    subEl.textContent = subtitle;
    cell.append(titleEl, subEl);
    return cell;
  }

  private bindZoneEvents(): void {
    // Prevent long-press context menu on touch controls
    const preventContext = (e: Event) => {
      e.preventDefault();
    };
    this.root.addEventListener('contextmenu', preventContext);

    // Left Flipper Zone
    this.leftFlipperZoneEl.addEventListener('pointerdown', (e) =>
      this.handleFlipperPointerDown('left', e),
    );
    this.leftFlipperZoneEl.addEventListener('pointerup', (e) =>
      this.handleFlipperPointerEnd('left', e),
    );
    this.leftFlipperZoneEl.addEventListener('pointercancel', (e) =>
      this.handleFlipperPointerEnd('left', e),
    );
    this.leftFlipperZoneEl.addEventListener('lostpointercapture', (e) =>
      this.handleFlipperPointerEnd('left', e),
    );

    // Right Flipper Zone
    this.rightFlipperZoneEl.addEventListener('pointerdown', (e) =>
      this.handleFlipperPointerDown('right', e),
    );
    this.rightFlipperZoneEl.addEventListener('pointerup', (e) =>
      this.handleFlipperPointerEnd('right', e),
    );
    this.rightFlipperZoneEl.addEventListener('pointercancel', (e) =>
      this.handleFlipperPointerEnd('right', e),
    );
    this.rightFlipperZoneEl.addEventListener('lostpointercapture', (e) =>
      this.handleFlipperPointerEnd('right', e),
    );

    // Upper-Left & Upper-Right Nudge Zones
    this.leftNudgeZoneEl.addEventListener('pointerdown', (e) =>
      this.handleNudgePointerDown('left', this.leftNudgeZoneEl, e),
    );
    this.rightNudgeZoneEl.addEventListener('pointerdown', (e) =>
      this.handleNudgePointerDown('right', this.rightNudgeZoneEl, e),
    );

    // Context-Aware Plunger Strip (drag-to-pull OR hold-to-charge)
    this.plungerStripEl.addEventListener('pointerdown', (e) =>
      this.handlePlungerPointerDown(e),
    );
    this.plungerStripEl.addEventListener('pointermove', (e) =>
      this.handlePlungerPointerMove(e),
    );
    this.plungerStripEl.addEventListener('pointerup', (e) =>
      this.handlePlungerPointerUp(e),
    );
    this.plungerStripEl.addEventListener('pointercancel', (e) =>
      this.handlePlungerPointerCancel(e),
    );
    this.plungerStripEl.addEventListener('lostpointercapture', (e) =>
      this.handlePlungerPointerCancel(e),
    );

    // Upright CRT Full-Viewport Swipe Zone (below top utility bar, zero buttons, zero lost drags!)
    // Note: Intentionally do NOT end drags on `lostpointercapture` (mobile browsers fire spurious
    // lostpointercapture near gesture edges while the thumb is still dragging; window-level
    // pointermove/pointerup/pointercancel keep steering 100% continuous!).
    this.crtSwipeZoneEl.addEventListener('pointerdown', (e) =>
      this.handleCrtSwipePointerDown(e),
    );
    this.crtSwipeZoneEl.addEventListener('pointermove', (e) =>
      this.handleCrtSwipePointerMove(e),
    );
    this.crtSwipeZoneEl.addEventListener('pointerup', (e) =>
      this.handleCrtSwipePointerEnd(e),
    );
    this.crtSwipeZoneEl.addEventListener('pointercancel', (e) =>
      this.handleCrtSwipePointerEnd(e),
    );
    // Suppress native iOS Safari / Android Chrome scroll or edge-swipe hijacking on bottom drags
    const preventNativeTouchScroll = (e: Event) => {
      if (this.disposed || !this.isSwipeCrtScheme()) return;
      if (!this.callbacks.canControlMachine() || this.callbacks.isTextInputActive()) return;
      if (typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
    };
    this.crtSwipeZoneEl.addEventListener('touchstart', preventNativeTouchScroll, {
      passive: false,
    });
    this.crtSwipeZoneEl.addEventListener('touchmove', preventNativeTouchScroll, {
      passive: false,
    });
  }

  public isTouchEnabled(): boolean {
    return this.touchEnabled;
  }

  public setTouchEnabled(enabled: boolean): void {
    this.touchEnabled = Boolean(enabled);
    if (!this.touchEnabled) {
      this.releaseAllActivePointers();
      this.hideHintOverlay();
    }
  }

  public getActiveLeftPointerCount(): number {
    return this.leftFlipperPointers.size;
  }

  public getActiveRightPointerCount(): number {
    return this.rightFlipperPointers.size;
  }

  public isCrtSteerActive(): boolean {
    return this.crtActiveSwipePointerId !== null;
  }

  public getActiveCrtSwipePointerCount(): number {
    return this.crtSwipePointers.size;
  }

  public isPlungerActive(): boolean {
    return this.plungerPointerId !== null;
  }

  public isHintOverlayVisible(): boolean {
    return this.hintVisible;
  }

  public toggleHintOverlay(): void {
    if (this.hintVisible) {
      this.hideHintOverlay();
    } else {
      this.showHintOverlay(true);
    }
  }

  public showHintOverlay(manual = false): void {
    if (this.disposed || !this.touchEnabled) return;
    if (this.hintTimerId !== null) {
      clearTimeout(this.hintTimerId);
      this.hintTimerId = null;
    }
    this.hintVisible = true;
    this.hintOverlayEl.classList.add('is-visible');
    if (!manual) {
      this.hintSeenThisSession = true;
      this.writeHintSeen();
    }
    this.hintTimerId = setTimeout(() => {
      this.hintTimerId = null;
      this.hideHintOverlay();
    }, HINT_AUTO_FADE_MS);
  }

  public hideHintOverlay(): void {
    if (this.hintTimerId !== null) {
      clearTimeout(this.hintTimerId);
      this.hintTimerId = null;
    }
    if (!this.hintVisible) return;
    this.hintVisible = false;
    this.hintOverlayEl.classList.remove('is-visible');
  }

  public update(state: TouchControlsSyncState): void {
    if (this.disposed) return;

    const prevMode = this.cameraMode;
    this.cameraMode = state.cameraMode;
    this.ballInShooterLane = state.ballInShooterLane;
    this.awaitingNameEntry = state.awaitingNameEntry;
    const nextScheme: MachineControlScheme = state.controlScheme ?? 'pinball';
    this.controlScheme = nextScheme;

    if (nextScheme !== this.prevControlScheme) {
      this.prevControlScheme = nextScheme;
      const isCrtScheme = nextScheme !== 'pinball';
      this.hintOverlayEl.classList.toggle('is-crt-mode', isCrtScheme);
      if (nextScheme === 'video-poker') {
        this.hintCrtTitleEl.textContent = 'TAP CRT SCREEN DIRECTLY';
        this.hintCrtSubEl.textContent =
          'TAP CARDS TO HOLD  •  TAP BET / MAX BET / DEAL ON CRT';
        this.hintCrtBannerEl.textContent =
          '100 CREDIT BUY-IN  •  CASH OUT ANYTIME  •  TAP TO DISMISS';
      } else {
        this.hintCrtTitleEl.textContent = 'SWIPE LEFT / RIGHT';
        this.hintCrtSubEl.textContent = 'DRAG ANYWHERE BELOW TOP BAR  •  AUTO-FIRE ACTIVE';
        this.hintCrtBannerEl.textContent =
          'MAX 2 SHOTS ON SCREEN (4 DUAL)  •  TAP ANYWHERE TO DISMISS';
      }
      this.releaseAllActivePointers();
    }

    if (state.accentHex !== this.prevAccentHex) {
      this.prevAccentHex = state.accentHex;
      this.root.style.setProperty('--touch-accent', state.accentHex);
    }
    if (state.accentGlowRgba !== this.prevAccentGlowRgba) {
      this.prevAccentGlowRgba = state.accentGlowRgba;
      this.root.style.setProperty('--touch-glow', state.accentGlowRgba);
    }

    const showTouch = this.touchEnabled;
    if (showTouch !== this.prevTouchVisible) {
      this.prevTouchVisible = showTouch;
      this.root.classList.toggle('is-enabled', showTouch);
    }

    const canTouchControl =
      showTouch &&
      state.cameraMode === 'PLAY' &&
      state.isControlling &&
      !state.awaitingNameEntry;

    const playZonesActive = canTouchControl && nextScheme === 'pinball';
    const crtZonesActive =
      canTouchControl && (nextScheme === 'arcade-shooter' || nextScheme === 'arcade-4way');

    if (playZonesActive !== this.prevPlayZonesActive) {
      this.prevPlayZonesActive = playZonesActive;
      this.playZonesEl.classList.toggle('is-active', playZonesActive);
      if (!playZonesActive && !crtZonesActive) {
        this.releaseAllActivePointers();
        this.hideHintOverlay();
      } else if (playZonesActive && prevMode !== 'PLAY' && !this.hintSeenThisSession) {
        this.showHintOverlay(false);
      }
    }

    if (crtZonesActive !== this.prevCrtZonesActive) {
      this.prevCrtZonesActive = crtZonesActive;
      this.crtZonesEl.classList.toggle('is-active', crtZonesActive);
      if (!crtZonesActive && !playZonesActive) {
        this.releaseAllActivePointers();
        this.hideHintOverlay();
      } else if (crtZonesActive && prevMode !== 'PLAY' && !this.hintSeenThisSession) {
        this.showHintOverlay(false);
      }
    }

    const showPlunger = playZonesActive && state.ballInShooterLane;
    if (showPlunger !== this.prevPlungerVisible) {
      this.prevPlungerVisible = showPlunger;
      this.plungerStripEl.classList.toggle('is-visible', showPlunger);
      if (!showPlunger && this.plungerPointerId !== null) {
        this.cancelPlungerPointer(false);
      }
    }

    const pct = showPlunger ? Math.round(Math.max(0, Math.min(1, state.plungerCharge)) * 100) : 0;
    if (pct !== this.prevPlungerPct) {
      this.prevPlungerPct = pct;
      this.plungerArrowEl.style.setProperty('--plunger-pull', String(pct));
    }
  }

  public releaseAllActivePointers(): void {
    if (this.leftFlipperPointers.size > 0) {
      this.leftFlipperPointers.clear();
      this.syncFlipperVisual('left', false);
      this.callbacks.onLeftFlipper(false);
    }
    if (this.rightFlipperPointers.size > 0) {
      this.rightFlipperPointers.clear();
      this.syncFlipperVisual('right', false);
      this.callbacks.onRightFlipper(false);
    }
    if (this.plungerPointerId !== null) {
      this.cancelPlungerPointer(false);
    }
    if (this.crtSwipePointers.size > 0 || this.crtActiveSwipePointerId !== null) {
      this.crtSwipePointers.clear();
      this.crtActiveSwipePointerId = null;
    }
    this.lobbySwipePointerId = null;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.releaseAllActivePointers();
    this.hideHintOverlay();

    for (const tid of this.nudgeFlashTimers) {
      clearTimeout(tid);
    }
    this.nudgeFlashTimers.clear();

    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.onResizeBound);
      window.removeEventListener('orientationchange', this.onResizeBound);
      window.removeEventListener('blur', this.onWindowBlurBound);
      window.removeEventListener('pointermove', this.onWindowPointerMoveBound);
      window.removeEventListener('pointerup', this.onWindowPointerUpBound);
      window.removeEventListener('pointercancel', this.onWindowPointerCancelBound);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    }
    this.container.removeEventListener('pointerdown', this.onContainerPointerDownBound);
    this.container.removeEventListener('pointerup', this.onContainerPointerUpBound);
    this.container.removeEventListener('pointercancel', this.onContainerPointerCancelBound);

    this.root.remove();
  }

  private handleFlipperPointerDown(side: 'left' | 'right', e: PointerEvent): void {
    if (this.disposed) return;
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;
    if (!this.callbacks.canControlMachine() || this.callbacks.isTextInputActive()) return;

    e.preventDefault();
    e.stopPropagation();
    this.callbacks.onAudioUnlock?.();
    if (this.hintVisible) {
      this.hideHintOverlay();
    }

    const zoneEl = side === 'left' ? this.leftFlipperZoneEl : this.rightFlipperZoneEl;
    if (typeof zoneEl.setPointerCapture === 'function') {
      try {
        zoneEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture errors in synthetic test environments
      }
    }

    const set = side === 'left' ? this.leftFlipperPointers : this.rightFlipperPointers;
    const wasDown = set.size > 0;
    set.add(e.pointerId);
    if (!wasDown) {
      this.syncFlipperVisual(side, true);
      triggerHaptic(10, this.touchEnabled);
      if (side === 'left') {
        this.callbacks.onLeftFlipper(true);
      } else {
        this.callbacks.onRightFlipper(true);
      }
    }
  }

  private handleFlipperPointerEnd(side: 'left' | 'right', e: PointerEvent): void {
    if (this.disposed) return;
    const set = side === 'left' ? this.leftFlipperPointers : this.rightFlipperPointers;
    if (!set.has(e.pointerId)) return;

    e.stopPropagation();
    set.delete(e.pointerId);

    const zoneEl = side === 'left' ? this.leftFlipperZoneEl : this.rightFlipperZoneEl;
    if (
      typeof zoneEl.hasPointerCapture === 'function' &&
      typeof zoneEl.releasePointerCapture === 'function'
    ) {
      try {
        if (zoneEl.hasPointerCapture(e.pointerId)) {
          zoneEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
    }

    if (set.size === 0) {
      this.syncFlipperVisual(side, false);
      if (side === 'left') {
        this.callbacks.onLeftFlipper(false);
      } else {
        this.callbacks.onRightFlipper(false);
      }
    }
  }

  private handleNudgePointerDown(
    direction: 'left' | 'right',
    zoneEl: HTMLDivElement,
    e: PointerEvent,
  ): void {
    if (this.disposed) return;
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;
    if (!this.callbacks.canControlMachine() || this.callbacks.isTextInputActive()) return;

    e.preventDefault();
    e.stopPropagation();
    this.callbacks.onAudioUnlock?.();
    if (this.hintVisible) {
      this.hideHintOverlay();
    }

    zoneEl.classList.add('is-flashing');
    const tid = setTimeout(() => {
      this.nudgeFlashTimers.delete(tid);
      if (!this.disposed) {
        zoneEl.classList.remove('is-flashing');
      }
    }, 180);
    this.nudgeFlashTimers.add(tid);

    this.callbacks.onNudge(direction);
  }

  private handlePlungerPointerDown(e: PointerEvent): void {
    if (this.disposed || !this.ballInShooterLane) return;
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;
    if (!this.callbacks.canControlMachine() || this.callbacks.isTextInputActive()) return;

    e.preventDefault();
    e.stopPropagation();
    this.callbacks.onAudioUnlock?.();
    if (this.hintVisible) {
      this.hideHintOverlay();
    }

    if (this.plungerPointerId !== null) return;

    this.plungerPointerId = e.pointerId;
    this.plungerMode = 'hold';
    this.plungerStartY = e.clientY;
    this.syncPlungerVisual(true);

    if (typeof this.plungerStripEl.setPointerCapture === 'function') {
      try {
        this.plungerStripEl.setPointerCapture(e.pointerId);
      } catch {
        // Safe fallback in synthetic test environments
      }
    }

    triggerHaptic(8, this.touchEnabled);
    this.callbacks.onPlungerHeld(true);
  }

  private handlePlungerPointerMove(e: PointerEvent): void {
    if (this.disposed || this.plungerPointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();

    const dy = e.clientY - this.plungerStartY;
    if (this.plungerMode === 'drag' || dy >= PLUNGER_DRAG_THRESHOLD_PX) {
      this.plungerMode = 'drag';
      const charge = Math.max(0.08, Math.min(1, dy / PLUNGER_MAX_DRAG_PX));
      this.callbacks.onPlungerPull(charge);
    }
  }

  private handlePlungerPointerUp(e: PointerEvent): void {
    if (this.disposed || this.plungerPointerId !== e.pointerId) return;
    e.preventDefault();
    e.stopPropagation();
    this.cancelPlungerPointer(true);
  }

  private handlePlungerPointerCancel(e: PointerEvent): void {
    if (this.disposed || this.plungerPointerId !== e.pointerId) return;
    e.stopPropagation();
    this.cancelPlungerPointer(false);
  }

  private cancelPlungerPointer(launchOnRelease: boolean): void {
    const activeId = this.plungerPointerId;
    const mode = this.plungerMode;
    this.plungerPointerId = null;
    this.plungerMode = 'idle';
    this.syncPlungerVisual(false);

    if (
      activeId !== null &&
      typeof this.plungerStripEl.hasPointerCapture === 'function' &&
      typeof this.plungerStripEl.releasePointerCapture === 'function'
    ) {
      try {
        if (this.plungerStripEl.hasPointerCapture(activeId)) {
          this.plungerStripEl.releasePointerCapture(activeId);
        }
      } catch {
        // Ignore
      }
    }

    if (mode === 'drag') {
      if (!launchOnRelease) {
        this.callbacks.onPlungerPull(0);
      }
      this.callbacks.onPlungerPull(null);
      if (launchOnRelease) {
        triggerHaptic(18, this.touchEnabled);
      }
    } else if (mode === 'hold') {
      this.callbacks.onPlungerHeld(false);
      if (launchOnRelease) {
        triggerHaptic(16, this.touchEnabled);
      }
    }
  }

  private isInteractiveHudTarget(target: EventTarget | null): boolean {
    if (!target || typeof target !== 'object') return false;
    const maybeEl = target as { closest?: (sel: string) => unknown };
    if (typeof maybeEl.closest !== 'function') return false;
    try {
      return Boolean(
        maybeEl.closest(
          'button, input, textarea, select, a, .holo-mobile-play-bar, .holo-wing-left, .holo-name-modal, .holo-arcade-pill',
        ),
      );
    } catch {
      return false;
    }
  }

  private isSwipeCrtScheme(): boolean {
    return this.controlScheme === 'arcade-shooter' || this.controlScheme === 'arcade-4way';
  }

  private canTrackCrtTouch(): boolean {
    return (
      !this.disposed &&
      this.cameraMode === 'PLAY' &&
      this.isSwipeCrtScheme() &&
      this.callbacks.canControlMachine() &&
      !this.callbacks.isTextInputActive()
    );
  }

  private handleContainerPointerDown(e: PointerEvent): void {
    if (this.disposed) return;

    // Dynamically enable touch controls if a real touch gesture occurs on a hybrid device
    if (e.pointerType === 'touch' && !this.touchEnabled) {
      this.touchEnabled = true;
    }

    if (!this.touchEnabled) return;
    this.callbacks.onAudioUnlock?.();
    if (this.hintVisible && !this.isInteractiveHudTarget(e.target)) {
      this.hideHintOverlay();
    }

    if (
      this.cameraMode === 'ARCADE' &&
      !this.awaitingNameEntry &&
      !this.callbacks.isTextInputActive() &&
      e.pointerType === 'touch'
    ) {
      this.lobbySwipePointerId = e.pointerId;
      this.lobbySwipeStartX = e.clientX;
      this.lobbySwipeStartY = e.clientY;
      return;
    }

    // Fallback CRT capture: if a live touch starts anywhere on the container outside HUD buttons
    // (e.g. during a rapid INSERT COIN -> PLAYING transition frame), capture it immediately!
    if (
      this.canTrackCrtTouch() &&
      !this.crtSwipePointers.has(e.pointerId) &&
      (e.pointerType === 'touch' || this.touchEnabled) &&
      !this.isInteractiveHudTarget(e.target)
    ) {
      this.registerCrtSwipePointer(e.pointerId, e.clientX);
    }
  }

  private handleContainerPointerUp(e: PointerEvent): void {
    if (this.disposed || this.lobbySwipePointerId !== e.pointerId) return;
    const dx = e.clientX - this.lobbySwipeStartX;
    const dy = e.clientY - this.lobbySwipeStartY;
    this.lobbySwipePointerId = null;

    if (
      this.cameraMode === 'ARCADE' &&
      !this.awaitingNameEntry &&
      Math.abs(dx) >= LOBBY_SWIPE_THRESHOLD_PX &&
      Math.abs(dx) > Math.abs(dy) * 1.35
    ) {
      triggerHaptic(12, this.touchEnabled);
      this.callbacks.onArcadeCycle(dx < 0 ? 1 : -1);
    }
  }

  private handleContainerPointerCancel(e: PointerEvent): void {
    if (this.lobbySwipePointerId === e.pointerId) {
      this.lobbySwipePointerId = null;
    }
  }

  private handleWindowPointerMove(e: PointerEvent): void {
    if (!this.canTrackCrtTouch()) return;
    if (e.pointerType === 'touch' && !this.touchEnabled) {
      this.touchEnabled = true;
    }
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;

    // Mid-drag touch adoption: if a finger is already sliding across the screen (e.g. seamlessly
    // continuing from the INSERT COIN tap, right after respawn, or after a browser capture drop),
    // adopt it immediately so the user is NEVER left dragging a frozen ship!
    if (!this.crtSwipePointers.has(e.pointerId)) {
      const isActiveTouchOrDrag =
        e.pointerType === 'touch' || (typeof e.buttons === 'number' && e.buttons > 0);
      if (
        !isActiveTouchOrDrag ||
        this.isInteractiveHudTarget(e.target) ||
        (typeof e.clientY === 'number' && e.clientY > 0 && e.clientY < 44)
      ) {
        return;
      }
      this.registerCrtSwipePointer(e.pointerId, e.clientX);
      return;
    }

    this.applyCrtSwipeMove(e.pointerId, e.clientX);
  }

  private handleWindowPointerEnd(e: PointerEvent): void {
    if (this.disposed || !this.crtSwipePointers.has(e.pointerId)) return;
    this.finishCrtSwipePointer(e.pointerId);
  }

  private registerCrtSwipePointer(pointerId: number, clientX: number): void {
    this.crtSwipePointers.set(pointerId, clientX);
    // Only claim active control when no other finger is currently steering — prevents a resting
    // palm or stationary second thumb from hijacking and freezing the actively moving thumb!
    if (this.crtActiveSwipePointerId === null) {
      this.crtActiveSwipePointerId = pointerId;
    }
  }

  private applyCrtSwipeMove(pointerId: number, clientX: number): void {
    const prevX = this.crtSwipePointers.get(pointerId);
    if (prevX === undefined) return;
    this.crtSwipePointers.set(pointerId, clientX);

    const dx = clientX - prevX;
    // Smart multi-finger promotion: if another tracked thumb meaningfully moves (>= 0.75px),
    // smoothly promote it to active steering with zero jump; ignore tiny resting-palm jitter!
    if (this.crtActiveSwipePointerId !== pointerId) {
      if (Math.abs(dx) < 0.75) return;
      this.crtActiveSwipePointerId = pointerId;
    }
    if (Math.abs(dx) < 0.05) return;

    // Responsive 1:1 edge-to-edge swipe span tuned comfortably for both phones & iPads
    const viewportW = this.container.clientWidth || this.crtSwipeZoneEl.clientWidth || 390;
    const effectiveSpan = Math.max(180, Math.min(320, viewportW * 0.58));
    const normalizedDelta = dx / effectiveSpan;
    this.callbacks.onArcadeDragDelta?.(normalizedDelta);
  }

  private finishCrtSwipePointer(pointerId: number): void {
    this.crtSwipePointers.delete(pointerId);

    if (
      typeof this.crtSwipeZoneEl.hasPointerCapture === 'function' &&
      typeof this.crtSwipeZoneEl.releasePointerCapture === 'function'
    ) {
      try {
        if (this.crtSwipeZoneEl.hasPointerCapture(pointerId)) {
          this.crtSwipeZoneEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
    }

    // Seamless handoff if another thumb is still down
    if (this.crtActiveSwipePointerId === pointerId) {
      let nextActive: number | null = null;
      for (const pid of this.crtSwipePointers.keys()) {
        nextActive = pid;
      }
      this.crtActiveSwipePointerId = nextActive;
    }
  }

  private syncFlipperVisual(side: 'left' | 'right', active: boolean): void {
    if (side === 'left') {
      if (active === this.prevLeftVisual) return;
      this.prevLeftVisual = active;
      this.leftFlipperZoneEl.classList.toggle('is-pressed', active);
    } else {
      if (active === this.prevRightVisual) return;
      this.prevRightVisual = active;
      this.rightFlipperZoneEl.classList.toggle('is-pressed', active);
    }
  }

  private syncPlungerVisual(active: boolean): void {
    if (active === this.prevPlungerVisual) return;
    this.prevPlungerVisual = active;
    this.plungerStripEl.classList.toggle('is-pulling', active);
  }

  private handleCrtSwipePointerDown(e: PointerEvent): void {
    if (this.disposed || !this.isSwipeCrtScheme()) return;
    if (e.pointerType === 'touch' && !this.touchEnabled) {
      this.touchEnabled = true;
    }
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;
    if (!this.callbacks.canControlMachine() || this.callbacks.isTextInputActive()) return;

    e.preventDefault();
    e.stopPropagation();
    this.callbacks.onAudioUnlock?.();
    if (this.hintVisible) this.hideHintOverlay();

    this.registerCrtSwipePointer(e.pointerId, e.clientX);

    if (typeof this.crtSwipeZoneEl.setPointerCapture === 'function') {
      try {
        this.crtSwipeZoneEl.setPointerCapture(e.pointerId);
      } catch {
        // Safe fallback — window-level listeners guarantee uninterrupted steering
      }
    }
  }

  private handleCrtSwipePointerMove(e: PointerEvent): void {
    if (!this.canTrackCrtTouch()) return;
    if (e.pointerType === 'mouse' && !this.touchEnabled) return;

    if (!this.crtSwipePointers.has(e.pointerId)) {
      const isActiveTouchOrDrag =
        e.pointerType === 'touch' || (typeof e.buttons === 'number' && e.buttons > 0);
      if (!isActiveTouchOrDrag) return;
      this.registerCrtSwipePointer(e.pointerId, e.clientX);
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    this.applyCrtSwipeMove(e.pointerId, e.clientX);
  }

  private handleCrtSwipePointerEnd(e: PointerEvent): void {
    if (this.disposed || !this.crtSwipePointers.has(e.pointerId)) return;
    e.stopPropagation();
    this.finishCrtSwipePointer(e.pointerId);
  }

  private handleResize(): void {
    if (this.disposed) return;
    this.deviceMode = detectDeviceMode(this.container.clientWidth, this.container.clientHeight);
    if (this.deviceMode.isTouch && !this.touchEnabled) {
      this.touchEnabled = true;
    }
  }

  private handleWindowBlur(): void {
    if (this.disposed) return;
    this.releaseAllActivePointers();
  }

  private handleVisibilityChange(): void {
    if (this.disposed) return;
    if (typeof document !== 'undefined' && document.hidden) {
      this.releaseAllActivePointers();
    }
  }

  private readHintSeen(): boolean {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage.getItem(TOUCH_HINT_SEEN_KEY) === '1';
      }
    } catch {
      // Ignore storage errors
    }
    return false;
  }

  private writeHintSeen(): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(TOUCH_HINT_SEEN_KEY, '1');
      }
    } catch {
      // Ignore storage errors
    }
  }
}
