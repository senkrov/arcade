import type { MachineControlScheme } from '../machines/registry';

export interface InputCallbacks {
  onLeftFlipper: (pressed: boolean) => void;
  onRightFlipper: (pressed: boolean) => void;
  onPlunger: (held: boolean) => void;
  onEscape: () => void;
  canControlMachine: () => boolean;
  getControlScheme?: () => MachineControlScheme;
  onArcadeMoveAxis?: (axisX: number, axisY: number) => void;
  onArcadeFire?: (held: boolean) => void;
  onToggleAutoFire?: () => void;
  onArcadeAction?: (action: string) => void;
  isActive?: () => boolean;
  isTextInputActive?: () => boolean;
  onArcadeCycle?: (delta: -1 | 1) => void;
  onArcadeSelect?: () => void;
  onPlayAgain?: () => void;
  onToggleAudioProfile?: () => void;
}

const LEFT_KEYS = new Set(['KeyA', 'ArrowLeft']);
const RIGHT_KEYS = new Set(['KeyD', 'ArrowRight']);
const UP_KEYS = new Set(['KeyW', 'ArrowUp']);
const DOWN_KEYS = new Set(['KeyS', 'ArrowDown']);
const PLUNGER_KEYS = new Set(['KeyS', 'ArrowDown', 'Space']);
const ARCADE_SHOOTER_FIRE_KEYS = new Set(['Space', 'KeyZ', 'KeyJ', 'ArrowUp', 'KeyW']);
const ARCADE_4WAY_FIRE_KEYS = new Set(['Space', 'KeyZ', 'KeyJ']);
const VIDEO_POKER_KEY_ACTIONS: Readonly<Record<string, string>> = {
  Digit1: 'hold_0',
  Numpad1: 'hold_0',
  Digit2: 'hold_1',
  Numpad2: 'hold_1',
  Digit3: 'hold_2',
  Numpad3: 'hold_2',
  Digit4: 'hold_3',
  Numpad4: 'hold_3',
  Digit5: 'hold_4',
  Numpad5: 'hold_4',
  Space: 'deal_draw',
  Enter: 'deal_draw',
  KeyZ: 'deal_draw',
  KeyB: 'bet_one',
  KeyM: 'max_bet',
  KeyC: 'cash_out',
  KeyG: 'more_games',
  Backspace: 'more_games',
};

/**
 * Unified arcade keyboard controller supporting both:
 * - Pinball cabinets: Left (`A`/`ArrowLeft`), Right (`D`/`ArrowRight`), Analog Plunger (`S`/`ArrowDown`/`Space`)
 * - Upright CRT cabinets (`arcade-shooter` / `arcade-4way`): Move (`A`/`D`/`Left`/`Right` + `W`/`S`/`Up`/`Down`),
 *   Fire (`Space`/`Z`/`J`, plus `Up`/`W` in horizontal shooters), Auto-Fire Toggle (`F`)
 * - Lobby & Global: Cycle (`Left`/`Right`), Enter (`Enter`), Step Back / Auto-Pause (`Esc`), Audio Profile (`T`)
 */
export class InputController {
  private readonly callbacks: InputCallbacks;
  private readonly pressedLeft = new Set<string>();
  private readonly pressedRight = new Set<string>();
  private readonly pressedPlunger = new Set<string>();
  private readonly pressedArcadeLeft = new Set<string>();
  private readonly pressedArcadeRight = new Set<string>();
  private readonly pressedArcadeUp = new Set<string>();
  private readonly pressedArcadeDown = new Set<string>();
  private readonly pressedArcadeFire = new Set<string>();
  private lastArcadeAxisX = 0;
  private lastArcadeAxisY = 0;

  private attached = false;
  private disposed = false;

  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onBlurBound: () => void;

  constructor(callbacks: InputCallbacks) {
    this.callbacks = callbacks;
    this.onKeyDownBound = this.handleKeyDown.bind(this);
    this.onKeyUpBound = this.handleKeyUp.bind(this);
    this.onBlurBound = this.handleWindowBlur.bind(this);
  }

  public attach(): void {
    this.disposed = false;
    if (!this.attached && typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDownBound);
      window.addEventListener('keyup', this.onKeyUpBound);
      window.addEventListener('blur', this.onBlurBound);
      this.attached = true;
    }
  }

  public detach(): void {
    if (this.attached && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDownBound);
      window.removeEventListener('keyup', this.onKeyUpBound);
      window.removeEventListener('blur', this.onBlurBound);
      this.attached = false;
    }
    this.resetPressedState();
    this.disposed = true;
  }

  public resetPressedState(): void {
    if (this.pressedLeft.size > 0) {
      this.pressedLeft.clear();
      this.callbacks.onLeftFlipper(false);
    }
    if (this.pressedRight.size > 0) {
      this.pressedRight.clear();
      this.callbacks.onRightFlipper(false);
    }
    if (this.pressedPlunger.size > 0) {
      this.pressedPlunger.clear();
      this.callbacks.onPlunger(false);
    }
    const hadArcadeMove =
      this.pressedArcadeLeft.size > 0 ||
      this.pressedArcadeRight.size > 0 ||
      this.pressedArcadeUp.size > 0 ||
      this.pressedArcadeDown.size > 0 ||
      this.lastArcadeAxisX !== 0 ||
      this.lastArcadeAxisY !== 0;
    this.pressedArcadeLeft.clear();
    this.pressedArcadeRight.clear();
    this.pressedArcadeUp.clear();
    this.pressedArcadeDown.clear();
    if (hadArcadeMove) {
      this.lastArcadeAxisX = 0;
      this.lastArcadeAxisY = 0;
      this.callbacks.onArcadeMoveAxis?.(0, 0);
    }
    if (this.pressedArcadeFire.size > 0) {
      this.pressedArcadeFire.clear();
      this.callbacks.onArcadeFire?.(false);
    }
  }

  private emitArcadeAxisIfChanged(): void {
    const nextX =
      (this.pressedArcadeRight.size > 0 ? 1 : 0) - (this.pressedArcadeLeft.size > 0 ? 1 : 0);
    const nextY =
      (this.pressedArcadeDown.size > 0 ? 1 : 0) - (this.pressedArcadeUp.size > 0 ? 1 : 0);
    if (nextX !== this.lastArcadeAxisX || nextY !== this.lastArcadeAxisY) {
      this.lastArcadeAxisX = nextX;
      this.lastArcadeAxisY = nextY;
      this.callbacks.onArcadeMoveAxis?.(nextX, nextY);
    }
  }

  private isTypingInTextInput(): boolean {
    if (this.callbacks.isTextInputActive?.()) {
      return true;
    }
    if (typeof document !== 'undefined') {
      const active = document.activeElement;
      if (
        (typeof HTMLInputElement !== 'undefined' && active instanceof HTMLInputElement) ||
        (typeof HTMLTextAreaElement !== 'undefined' && active instanceof HTMLTextAreaElement) ||
        (typeof HTMLSelectElement !== 'undefined' && active instanceof HTMLSelectElement) ||
        (active as HTMLElement | null)?.isContentEditable === true
      ) {
        return true;
      }
    }
    return false;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (this.disposed || this.callbacks.isActive?.() === false) {
      this.resetPressedState();
      return;
    }

    if (this.isTypingInTextInput()) {
      this.resetPressedState();
      return;
    }

    if (e.code === 'Escape') {
      e.preventDefault();
      if (!e.repeat) {
        this.resetPressedState();
        this.callbacks.onEscape();
      }
      return;
    }

    if (e.code === 'KeyT' && !e.repeat) {
      this.callbacks.onToggleAudioProfile?.();
      return;
    }

    if (!this.callbacks.canControlMachine()) {
      // Arcade View keyboard selection (Left/Right arrows + Enter) or Play View INSERT COIN / PAUSED / GAME_OVER
      const scheme = this.callbacks.getControlScheme?.() ?? 'pinball';
      if (LEFT_KEYS.has(e.code)) {
        if (this.callbacks.onArcadeCycle) {
          e.preventDefault();
          if (!e.repeat) {
            this.callbacks.onArcadeCycle(-1);
          }
        }
      } else if (RIGHT_KEYS.has(e.code)) {
        if (this.callbacks.onArcadeCycle) {
          e.preventDefault();
          if (!e.repeat) {
            this.callbacks.onArcadeCycle(1);
          }
        }
      } else if (e.code === 'Enter') {
        if (this.callbacks.onPlayAgain || this.callbacks.onArcadeSelect) {
          e.preventDefault();
          if (!e.repeat) {
            this.callbacks.onPlayAgain?.();
            this.callbacks.onArcadeSelect?.();
          }
        }
      } else if (e.code === 'Space' && scheme !== 'pinball') {
        if (this.callbacks.onPlayAgain) {
          e.preventDefault();
          if (!e.repeat) {
            this.callbacks.onPlayAgain();
          }
        }
      }
      return;
    }

    const scheme = this.callbacks.getControlScheme?.() ?? 'pinball';

    if (scheme === 'video-poker') {
      const pokerAction = VIDEO_POKER_KEY_ACTIONS[e.code];
      if (pokerAction) {
        e.preventDefault();
        if (!e.repeat) {
          this.callbacks.onArcadeAction?.(pokerAction);
        }
        return;
      }
      if (LEFT_KEYS.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) this.callbacks.onArcadeAction?.('nav_left');
        return;
      }
      if (RIGHT_KEYS.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) this.callbacks.onArcadeAction?.('nav_right');
        return;
      }
      if (UP_KEYS.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) this.callbacks.onArcadeAction?.('nav_up');
        return;
      }
      if (DOWN_KEYS.has(e.code)) {
        e.preventDefault();
        if (!e.repeat) this.callbacks.onArcadeAction?.('nav_down');
        return;
      }
      return;
    }

    if (scheme !== 'pinball') {
      if (e.code === 'KeyF' && !e.repeat) {
        e.preventDefault();
        this.callbacks.onToggleAutoFire?.();
        return;
      }

      if (LEFT_KEYS.has(e.code)) {
        e.preventDefault();
        this.pressedArcadeLeft.add(e.code);
        this.emitArcadeAxisIfChanged();
        return;
      }
      if (RIGHT_KEYS.has(e.code)) {
        e.preventDefault();
        this.pressedArcadeRight.add(e.code);
        this.emitArcadeAxisIfChanged();
        return;
      }

      const fireKeys =
        scheme === 'arcade-4way' ? ARCADE_4WAY_FIRE_KEYS : ARCADE_SHOOTER_FIRE_KEYS;
      if (fireKeys.has(e.code)) {
        e.preventDefault();
        const wasDown = this.pressedArcadeFire.size > 0;
        this.pressedArcadeFire.add(e.code);
        if (!wasDown) this.callbacks.onArcadeFire?.(true);
        return;
      }

      if (scheme === 'arcade-4way') {
        if (UP_KEYS.has(e.code)) {
          e.preventDefault();
          this.pressedArcadeUp.add(e.code);
          this.emitArcadeAxisIfChanged();
          return;
        }
        if (DOWN_KEYS.has(e.code)) {
          e.preventDefault();
          this.pressedArcadeDown.add(e.code);
          this.emitArcadeAxisIfChanged();
          return;
        }
      }
      return;
    }

    if (LEFT_KEYS.has(e.code)) {
      e.preventDefault();
      const wasDown = this.pressedLeft.size > 0;
      this.pressedLeft.add(e.code);
      if (!wasDown) this.callbacks.onLeftFlipper(true);
      return;
    }

    if (RIGHT_KEYS.has(e.code)) {
      e.preventDefault();
      const wasDown = this.pressedRight.size > 0;
      this.pressedRight.add(e.code);
      if (!wasDown) this.callbacks.onRightFlipper(true);
      return;
    }

    if (PLUNGER_KEYS.has(e.code)) {
      e.preventDefault();
      const wasDown = this.pressedPlunger.size > 0;
      this.pressedPlunger.add(e.code);
      if (!wasDown) this.callbacks.onPlunger(true);
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (this.disposed || this.callbacks.isActive?.() === false) {
      this.resetPressedState();
      return;
    }

    if (this.isTypingInTextInput()) {
      this.resetPressedState();
      return;
    }

    const scheme = this.callbacks.getControlScheme?.() ?? 'pinball';

    // Always clean up any tracked arcade keys on keyup regardless of current scheme
    let handledArcade = false;
    if (this.pressedArcadeLeft.delete(e.code)) handledArcade = true;
    if (this.pressedArcadeRight.delete(e.code)) handledArcade = true;
    if (this.pressedArcadeUp.delete(e.code)) handledArcade = true;
    if (this.pressedArcadeDown.delete(e.code)) handledArcade = true;
    if (handledArcade) {
      e.preventDefault();
      this.emitArcadeAxisIfChanged();
    }
    if (this.pressedArcadeFire.delete(e.code)) {
      e.preventDefault();
      if (this.pressedArcadeFire.size === 0) {
        this.callbacks.onArcadeFire?.(false);
      }
      handledArcade = true;
    }

    // Always clean up any tracked pinball keys on keyup regardless of current scheme,
    // and only fire release callbacks when the key was actually tracked as pressed
    // (eliminates stuck flippers across scheme switches and phantom Lobby release clacks).
    let handledPinball = false;
    if (this.pressedLeft.delete(e.code)) {
      e.preventDefault();
      handledPinball = true;
      if (this.pressedLeft.size === 0) {
        this.callbacks.onLeftFlipper(false);
      }
    }
    if (this.pressedRight.delete(e.code)) {
      e.preventDefault();
      handledPinball = true;
      if (this.pressedRight.size === 0) {
        this.callbacks.onRightFlipper(false);
      }
    }
    if (this.pressedPlunger.delete(e.code)) {
      e.preventDefault();
      handledPinball = true;
      if (this.pressedPlunger.size === 0) {
        this.callbacks.onPlunger(false);
      }
    }

    if (
      !handledArcade &&
      !handledPinball &&
      scheme === 'pinball' &&
      this.callbacks.canControlMachine() &&
      (LEFT_KEYS.has(e.code) || RIGHT_KEYS.has(e.code) || PLUNGER_KEYS.has(e.code))
    ) {
      e.preventDefault();
    }
  }

  private handleWindowBlur(): void {
    if (this.disposed) return;
    this.resetPressedState();
  }
}
