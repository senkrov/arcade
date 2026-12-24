import type {
  ArcadeCrtGameEngine,
  ArcadeCrtHudDetails,
  ArcadeCrtInputState,
  ArcadeCrtSnapshot,
} from '../core/types';
import type { ScoreSubmissionMeta } from '../../game/HighScoreStore';
import type { HudFeatureChip, HudProgressPip, HudScoreFeedItem } from '../../ui/holographicTypes';
import { Mulberry32Rng, VideoPokerShoe } from './deck';
import {
  VIDEO_POKER_CRT_LAYOUT,
  VP_LOGICAL_HEIGHT,
  VP_LOGICAL_WIDTH,
  VP_MAX_COINS,
  VP_STARTING_CREDITS,
  getMenuTileRect,
  pointInRect,
  type Card,
  type HandEvaluationResult,
  type VideoPokerAction,
  type VideoPokerAudioEvent,
  type VideoPokerPhase,
  type VideoPokerVariantSpec,
} from './types';
import { VIDEO_POKER_VARIANTS, getVideoPokerVariant } from './variants/registry';

export type VideoPokerRenderFn = (
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  engine: VideoPokerEngine,
  snapshot: Readonly<ArcadeCrtSnapshot>,
  tier: 'SHELL' | 'FULL',
) => void;

export interface VideoPokerEngineOptions {
  seed?: number;
  startingCredits?: number;
  renderCallback?: VideoPokerRenderFn;
}

type QueuedInputCommand =
  | { readonly kind: 'action'; readonly action: VideoPokerAction }
  | { readonly kind: 'pointer'; readonly u: number; readonly v: number };

const CARD_REVEAL_INTERVAL_SEC = 0.055;
const CASH_OUT_CELEBRATION_SEC = 1.15;
const BUST_OUT_DISPLAY_SEC = 1.05;

const BUTTON_PULSE_DURATION_SEC = 0.11;

export class VideoPokerEngine implements ArcadeCrtGameEngine<VideoPokerAudioEvent> {
  public readonly logicalWidth = VP_LOGICAL_WIDTH;
  public readonly logicalHeight = VP_LOGICAL_HEIGHT;

  private readonly rng: Mulberry32Rng;
  private readonly shoe: VideoPokerShoe;
  private readonly startingCredits: number;
  private readonly renderCallback?: VideoPokerRenderFn;

  private phase: VideoPokerPhase = 'GAME_SELECT';
  private activeVariant: VideoPokerVariantSpec = VIDEO_POKER_VARIANTS[0];
  private menuCursorIndex = 0;
  private cardCursorIndex = 0;

  private credits = VP_STARTING_CREDITS;
  private bet = VP_MAX_COINS;
  private lastWager = VP_MAX_COINS;
  private lastWin = 0;
  private pendingWinRemaining = 0;
  private countupRatePerSec = 60;
  private countupAccumulator = 0;
  private creditTickAudioAccum = 0;

  private readonly hand: Card[] = [];
  private readonly held: [boolean, boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
    false,
  ];
  private readonly cardFaceUp: [boolean, boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
    false,
  ];
  private readonly drawQueueIndices: number[] = [];
  private revealCursor = 0;
  private revealTimerSec = 0;

  private currentEval: HandEvaluationResult | null = null;
  private statusToastText: string | null = null;
  private statusToastTimerSec = 0;
  private terminalTimerSec = 0;
  private runFinished = false;

  // Session telemetry & HUD stats
  private handsPlayed = 0;
  private handsWon = 0;
  private royalFlushes = 0;
  private bestSingleWin = 0;
  private peakCredits = VP_STARTING_CREDITS;
  private nextFeedId = 1;

  // Edge detection for keyboard directional navigation inside stepFixed
  private prevMoveX = 0;
  private prevMoveY = 0;

  // Transient 3D cabinet button depression timers
  private readonly buttonPulseTimers: Record<string, number> = {
    BtnCap_Hold1: 0,
    BtnCap_Hold2: 0,
    BtnCap_Hold3: 0,
    BtnCap_Hold4: 0,
    BtnCap_Hold5: 0,
    BtnCap_CashOut: 0,
    BtnCap_BetOne: 0,
    BtnCap_MaxBet: 0,
    BtnCap_DealDraw: 0,
  };
  private readonly visualButtonsState: Record<string, boolean> = {
    BtnCap_Hold1: false,
    BtnCap_Hold2: false,
    BtnCap_Hold3: false,
    BtnCap_Hold4: false,
    BtnCap_Hold5: false,
    BtnCap_CashOut: false,
    BtnCap_BetOne: false,
    BtnCap_MaxBet: false,
    BtnCap_DealDraw: false,
  };

  // Attract-mode demo state
  private attractClockSec = 0;
  private readonly attractRng: Mulberry32Rng;
  private readonly attractShoe: VideoPokerShoe;
  private attractHand: Card[] = [];
  private attractEval: HandEvaluationResult | null = null;
  private attractCycleIndex = -1;

  // Zero-steady-allocation output containers
  private readonly commandQueue: QueuedInputCommand[] = [];
  private readonly eventsOut: VideoPokerAudioEvent[] = [];
  private readonly pipsOut: HudProgressPip[] = [
    { lit: true, label: '1', color: '#fbbf24' },
    { lit: true, label: '2', color: '#fbbf24' },
    { lit: true, label: '3', color: '#fbbf24' },
    { lit: true, label: '4', color: '#fbbf24' },
    { lit: true, label: '5', color: '#fbbf24' },
  ];
  private readonly chipsOut: HudFeatureChip[] = [];
  private readonly scoreFeedOut: HudScoreFeedItem[] = [];

  constructor(options?: VideoPokerEngineOptions) {
    const seed = options?.seed ?? 19940906;
    this.rng = new Mulberry32Rng(seed);
    this.shoe = new VideoPokerShoe('standard-52');
    this.startingCredits = Math.max(5, Math.round(options?.startingCredits ?? VP_STARTING_CREDITS));
    this.renderCallback = options?.renderCallback;

    this.attractRng = new Mulberry32Rng((seed ^ 0x5f3759df) >>> 0);
    this.attractShoe = new VideoPokerShoe('standard-52');
    this.rollAttractDemoHand(0);
  }

  // ---------------------------------------------------------------------------
  // Public Read Accessors for Renderer & Tests
  // ---------------------------------------------------------------------------

  public getPhase(): VideoPokerPhase {
    return this.phase;
  }

  public getActiveVariant(): VideoPokerVariantSpec {
    return this.activeVariant;
  }

  public getMenuCursorIndex(): number {
    return this.menuCursorIndex;
  }

  public getCardCursorIndex(): number {
    return this.cardCursorIndex;
  }

  public getCredits(): number {
    return this.credits;
  }

  public getBet(): number {
    return this.bet;
  }

  public getLastWager(): number {
    return this.lastWager;
  }

  public getLastWin(): number {
    return this.lastWin;
  }

  public getPendingWinRemaining(): number {
    return this.pendingWinRemaining;
  }

  public getHand(): readonly Card[] {
    return this.hand;
  }

  public getHeldMask(): readonly [boolean, boolean, boolean, boolean, boolean] {
    return this.held;
  }

  public getCardFaceUpMask(): readonly [boolean, boolean, boolean, boolean, boolean] {
    return this.cardFaceUp;
  }

  public getCurrentEvaluation(): HandEvaluationResult | null {
    return this.currentEval;
  }

  public getStatusToast(): string | null {
    return this.statusToastTimerSec > 0 ? this.statusToastText : null;
  }

  public getHandsPlayed(): number {
    return this.handsPlayed;
  }

  public getHandsWon(): number {
    return this.handsWon;
  }

  public getRoyalFlushes(): number {
    return this.royalFlushes;
  }

  public canCashOut(): boolean {
    return (
      this.handsPlayed >= 1 &&
      this.credits > 0 &&
      (this.phase === 'BETTING' ||
        this.phase === 'GAME_SELECT' ||
        this.phase === 'PAYOUT_COUNTUP')
    );
  }

  public getAttractDemoState(): {
    readonly showMenu: boolean;
    readonly hand: readonly Card[];
    readonly evaluation: HandEvaluationResult | null;
    readonly subPhaseProgress: number;
  } {
    // 10s loop: 4.5s Cobalt-Blue Multi-Game Select Menu -> 5.5s Jacks or Better demo hand
    const period = 10.0;
    const localT = ((this.attractClockSec % period) + period) % period;
    const cycleIdx = Math.floor(Math.max(0, this.attractClockSec) / period);
    if (cycleIdx !== this.attractCycleIndex) {
      this.rollAttractDemoHand(cycleIdx);
    }
    if (localT < 4.5) {
      return {
        showMenu: true,
        hand: this.attractHand,
        evaluation: this.attractEval,
        subPhaseProgress: localT / 4.5,
      };
    }
    return {
      showMenu: false,
      hand: this.attractHand,
      evaluation: this.attractEval,
      subPhaseProgress: (localT - 4.5) / 5.5,
    };
  }

  /** Test helper for deterministic rule & payout verification with explicit cards. */
  public setCustomDeckOrderForTesting(cardsTopFirst: readonly Card[]): void {
    // Deal directly by overriding hand / shoe draw via custom injection when needed
    const internal = this.shoe as unknown as { cards: Card[]; cursor: number };
    for (let i = 0; i < cardsTopFirst.length && i < internal.cards.length; i++) {
      internal.cards[i] = cardsTopFirst[i];
    }
    internal.cursor = 0;
  }

  // ---------------------------------------------------------------------------
  // ArcadeCrtGameEngine Lifecycle & Fixed Step
  // ---------------------------------------------------------------------------

  public startNewRun(): void {
    this.phase = 'GAME_SELECT';
    this.activeVariant = getVideoPokerVariant('jacks_or_better');
    this.shoe.resetMode(this.activeVariant.deckMode);
    this.menuCursorIndex = 0;
    this.cardCursorIndex = 0;

    this.credits = this.startingCredits;
    this.bet = Math.min(VP_MAX_COINS, this.credits);
    this.lastWager = this.bet;
    this.lastWin = 0;
    this.pendingWinRemaining = 0;
    this.countupAccumulator = 0;
    this.creditTickAudioAccum = 0;

    this.hand.length = 0;
    for (let i = 0; i < 5; i++) {
      this.held[i] = false;
      this.cardFaceUp[i] = false;
    }
    this.drawQueueIndices.length = 0;
    this.revealCursor = 0;
    this.revealTimerSec = 0;
    this.currentEval = null;
    this.statusToastText = null;
    this.statusToastTimerSec = 0;
    this.terminalTimerSec = 0;
    this.runFinished = false;

    this.handsPlayed = 0;
    this.handsWon = 0;
    this.royalFlushes = 0;
    this.bestSingleWin = 0;
    this.peakCredits = this.credits;
    this.scoreFeedOut.length = 0;
    this.commandQueue.length = 0;
    this.prevMoveX = 0;
    this.prevMoveY = 0;

    for (const key of Object.keys(this.buttonPulseTimers)) {
      this.buttonPulseTimers[key] = 0;
      this.visualButtonsState[key] = false;
    }
  }

  public onCrtPointerDown(u: number, v: number): boolean {
    if (this.runFinished) return false;
    const clampedU = Math.max(0, Math.min(1, u));
    const clampedV = Math.max(0, Math.min(1, v));
    this.commandQueue.push({ kind: 'pointer', u: clampedU, v: clampedV });
    return true;
  }

  public onArcadeAction(action: string): boolean {
    if (this.runFinished) return false;
    switch (action) {
      case 'hold_0':
      case 'hold_1':
      case 'hold_2':
      case 'hold_3':
      case 'hold_4':
      case 'deal_draw':
      case 'bet_one':
      case 'max_bet':
      case 'cash_out':
      case 'more_games':
      case 'nav_left':
      case 'nav_right':
      case 'nav_up':
      case 'nav_down':
        this.commandQueue.push({ kind: 'action', action });
        return true;
      default:
        return false;
    }
  }

  public resetTransientInputs(): void {
    this.prevMoveX = 0;
    this.prevMoveY = 0;
  }

  public stepAttract(dt: number): void {
    if (dt > 0 && Number.isFinite(dt)) {
      this.attractClockSec += dt;
    }
  }

  public stepFixed(
    dt: number,
    input: Readonly<ArcadeCrtInputState>,
  ): readonly VideoPokerAudioEvent[] {
    this.eventsOut.length = 0;
    if (this.runFinished) return this.eventsOut;

    // Decay transient 3D button depression timers & CRT toast
    for (const key of Object.keys(this.buttonPulseTimers)) {
      if (this.buttonPulseTimers[key] > 0) {
        this.buttonPulseTimers[key] = Math.max(0, this.buttonPulseTimers[key] - dt);
      }
    }
    if (this.statusToastTimerSec > 0) {
      this.statusToastTimerSec = Math.max(0, this.statusToastTimerSec - dt);
      if (this.statusToastTimerSec <= 0) {
        this.statusToastText = null;
      }
    }

    // Handle directional keyboard edges (Left/Right/Up/Down + Fire pulse)
    const edgeX = input.moveX !== 0 && input.moveX !== this.prevMoveX ? input.moveX : 0;
    const edgeY = input.moveY !== 0 && input.moveY !== this.prevMoveY ? input.moveY : 0;
    this.prevMoveX = input.moveX;
    this.prevMoveY = input.moveY;

    if (edgeX !== 0 || edgeY !== 0) {
      this.handleDirectionalNavigation(edgeX, edgeY);
    }
    if (input.fireJustPressed) {
      this.executeAction('deal_draw');
    }

    // Drain queued discrete actions & CRT touchscreen taps deterministically
    while (this.commandQueue.length > 0 && !this.runFinished) {
      const cmd = this.commandQueue.shift()!;
      if (cmd.kind === 'action') {
        this.executeAction(cmd.action);
      } else {
        this.executePointerHit(cmd.u * VP_LOGICAL_WIDTH, cmd.v * VP_LOGICAL_HEIGHT);
      }
    }

    // Advance active timed phase
    if (this.phase === 'DEALING') {
      this.revealTimerSec -= dt;
      while (this.revealTimerSec <= 0 && this.revealCursor < 5) {
        const idx = this.revealCursor;
        this.cardFaceUp[idx] = true;
        this.revealCursor += 1;
        this.revealTimerSec += CARD_REVEAL_INTERVAL_SEC;
        this.emit('deal_card', { cardIndex: idx });
      }
      if (this.revealCursor >= 5) {
        this.enterHoldingPhase();
      }
    } else if (this.phase === 'DRAWING') {
      this.revealTimerSec -= dt;
      while (this.revealTimerSec <= 0 && this.revealCursor < this.drawQueueIndices.length) {
        const cardSlot = this.drawQueueIndices[this.revealCursor];
        this.cardFaceUp[cardSlot] = true;
        this.revealCursor += 1;
        this.revealTimerSec += CARD_REVEAL_INTERVAL_SEC;
        this.emit('deal_card', { cardIndex: cardSlot });
      }
      if (this.revealCursor >= this.drawQueueIndices.length) {
        this.resolveDrawnHand();
      }
    } else if (this.phase === 'PAYOUT_COUNTUP') {
      if (this.pendingWinRemaining <= 0) {
        this.finishPayoutCountup();
      } else {
        this.countupAccumulator += this.countupRatePerSec * dt;
        const deltaCredits = Math.min(
          this.pendingWinRemaining,
          Math.floor(this.countupAccumulator),
        );
        if (deltaCredits > 0) {
          this.countupAccumulator -= deltaCredits;
          this.pendingWinRemaining -= deltaCredits;
          this.credits += deltaCredits;
          if (this.credits > this.peakCredits) {
            this.peakCredits = this.credits;
          }
          this.creditTickAudioAccum += deltaCredits;
          if (this.creditTickAudioAccum >= 1) {
            this.creditTickAudioAccum = 0;
            this.emit('credit_tick', { points: this.credits });
          }
        }
        if (this.pendingWinRemaining <= 0) {
          this.finishPayoutCountup();
        }
      }
    } else if (this.phase === 'CASHING_OUT' || this.phase === 'BUST_OUT') {
      this.terminalTimerSec -= dt;
      if (this.terminalTimerSec <= 0) {
        this.runFinished = true;
      }
    }

    return this.eventsOut;
  }

  // ---------------------------------------------------------------------------
  // Input & Hit-Test Dispatch
  // ---------------------------------------------------------------------------

  private handleDirectionalNavigation(edgeX: number, edgeY: number): void {
    if (this.phase === 'GAME_SELECT') {
      const cols = VIDEO_POKER_CRT_LAYOUT.menuGrid.cols;
      const total = VIDEO_POKER_VARIANTS.length;
      let next = this.menuCursorIndex;
      if (edgeX !== 0) {
        next = (next + edgeX + total) % total;
      } else if (edgeY !== 0) {
        next = (next + edgeY * cols + total * 2) % total;
      }
      if (next !== this.menuCursorIndex) {
        this.menuCursorIndex = next;
        this.emit('menu_move');
      }
      return;
    }

    if (this.phase === 'HOLDING') {
      if (edgeX !== 0) {
        this.cardCursorIndex = (this.cardCursorIndex + edgeX + 5) % 5;
        this.emit('menu_move');
      } else if (edgeY !== 0) {
        this.toggleCardHold(this.cardCursorIndex);
      }
      return;
    }

    if (this.phase === 'BETTING' && edgeY < 0) {
      this.executeAction('bet_one');
    }
  }

  private executePointerHit(px: number, py: number): void {
    if (this.phase === 'CASHING_OUT' || this.phase === 'BUST_OUT') {
      this.finishTerminalTally();
      return;
    }

    if (this.phase === 'GAME_SELECT') {
      if (
        this.canCashOut() &&
        pointInRect(px, py, VIDEO_POKER_CRT_LAYOUT.menuCashOutButton, 3)
      ) {
        this.executeAction('cash_out');
        return;
      }
      for (let i = 0; i < VIDEO_POKER_VARIANTS.length; i++) {
        if (pointInRect(px, py, getMenuTileRect(i), 2)) {
          this.menuCursorIndex = i;
          this.selectMenuVariant(VIDEO_POKER_VARIANTS[i]);
          return;
        }
      }
      return;
    }

    // Fast-forward card deal reveal on any tap during DEALING
    if (this.phase === 'DEALING') {
      this.fastForwardDealReveal();
      return;
    }
    if (this.phase === 'DRAWING') {
      return;
    }

    // Check bottom CRT touch buttons first
    const btns = VIDEO_POKER_CRT_LAYOUT.bottomButtons;
    if (pointInRect(px, py, btns.moreGames, 2)) {
      this.executeAction('more_games');
      return;
    }
    if (pointInRect(px, py, btns.cashOut, 2)) {
      this.executeAction('cash_out');
      return;
    }
    if (pointInRect(px, py, btns.betOne, 2)) {
      this.executeAction('bet_one');
      return;
    }
    if (pointInRect(px, py, btns.maxBet, 2)) {
      this.executeAction('max_bet');
      return;
    }
    if (pointInRect(px, py, btns.dealDraw, 2)) {
      this.executeAction('deal_draw');
      return;
    }

    // Tapping anywhere on the cards/table during payout count-up flushes remaining credits immediately
    if (this.phase === 'PAYOUT_COUNTUP') {
      this.flushPendingWinImmediately();
      return;
    }

    // Tapping any of the 5 poker cards (including HELD header zone directly above card top)
    if (this.phase === 'HOLDING') {
      for (let i = 0; i < 5; i++) {
        const cr = VIDEO_POKER_CRT_LAYOUT.cards[i];
        if (px >= cr.x - 2 && px <= cr.x + cr.w + 2 && py >= cr.y - 14 && py <= cr.y + cr.h + 4) {
          this.cardCursorIndex = i;
          this.toggleCardHold(i);
          return;
        }
      }
    }
  }

  private executeAction(action: VideoPokerAction): void {
    if (action === 'nav_left') {
      this.handleDirectionalNavigation(-1, 0);
      return;
    }
    if (action === 'nav_right') {
      this.handleDirectionalNavigation(1, 0);
      return;
    }
    if (action === 'nav_up') {
      this.handleDirectionalNavigation(0, -1);
      return;
    }
    if (action === 'nav_down') {
      this.handleDirectionalNavigation(0, 1);
      return;
    }

    if (this.phase === 'CASHING_OUT' || this.phase === 'BUST_OUT') {
      if (action === 'deal_draw' || action === 'cash_out') {
        this.finishTerminalTally();
      }
      return;
    }

    // Authentic casino behavior: slapping BET / MAX BET / DEAL / CASH OUT / MORE GAMES during
    // a winning credit rollup immediately slams remaining unpaid credits into the meter first!
    if (this.phase === 'PAYOUT_COUNTUP') {
      if (
        action === 'deal_draw' ||
        action === 'bet_one' ||
        action === 'max_bet' ||
        action === 'cash_out' ||
        action === 'more_games'
      ) {
        this.flushPendingWinImmediately();
      } else {
        return;
      }
    }

    if (this.phase === 'GAME_SELECT') {
      if (action === 'deal_draw') {
        this.pulseButton('BtnCap_DealDraw');
        this.selectMenuVariant(VIDEO_POKER_VARIANTS[this.menuCursorIndex]);
      } else if (action === 'cash_out') {
        this.startCashOut();
      } else if (action.startsWith('hold_')) {
        const idx = Number(action.slice(5));
        if (idx >= 0 && idx < VIDEO_POKER_VARIANTS.length) {
          this.menuCursorIndex = idx;
          this.pulseButton(`BtnCap_Hold${idx + 1}`);
          this.selectMenuVariant(VIDEO_POKER_VARIANTS[idx]);
        }
      }
      return;
    }

    if (this.phase === 'DEALING') {
      this.fastForwardDealReveal();
      if (action.startsWith('hold_')) {
        const idx = Number(action.slice(5));
        this.toggleCardHold(idx);
      }
      return;
    }

    if (this.phase === 'DRAWING') {
      return;
    }

    switch (action) {
      case 'hold_0':
      case 'hold_1':
      case 'hold_2':
      case 'hold_3':
      case 'hold_4': {
        const idx = Number(action.slice(5));
        this.pulseButton(`BtnCap_Hold${idx + 1}`);
        if (this.phase === 'HOLDING') {
          this.cardCursorIndex = idx;
          this.toggleCardHold(idx);
        }
        break;
      }
      case 'bet_one': {
        this.pulseButton('BtnCap_BetOne');
        if (this.phase === 'BETTING' && this.credits > 0) {
          const maxAffordable = Math.min(VP_MAX_COINS, this.credits);
          this.bet = this.bet >= maxAffordable ? 1 : this.bet + 1;
          this.emit('bet_coin', { coinCount: this.bet });
        }
        break;
      }
      case 'max_bet': {
        this.pulseButton('BtnCap_MaxBet');
        if (this.phase === 'BETTING' && this.credits > 0) {
          this.bet = Math.min(VP_MAX_COINS, this.credits);
          this.emit('max_bet', { coinCount: this.bet });
          this.beginDeal(true);
        }
        break;
      }
      case 'deal_draw': {
        this.pulseButton('BtnCap_DealDraw');
        if (this.phase === 'BETTING') {
          this.beginDeal(false);
        } else if (this.phase === 'HOLDING') {
          this.beginDraw();
        }
        break;
      }
      case 'cash_out': {
        this.pulseButton('BtnCap_CashOut');
        if (this.phase === 'BETTING') {
          this.startCashOut();
        }
        break;
      }
      case 'more_games': {
        this.pulseButton('BtnCap_CashOut');
        if (this.phase === 'BETTING') {
          this.phase = 'GAME_SELECT';
          this.statusToastText = null;
          this.statusToastTimerSec = 0;
          this.emit('menu_select');
        }
        break;
      }
    }
  }

  private selectMenuVariant(variant: VideoPokerVariantSpec): void {
    if (variant.status !== 'PLAYABLE' || !variant.evaluateHand) {
      this.statusToastText = `${variant.title} — COMING SOON`;
      this.statusToastTimerSec = 1.85;
      this.emit('menu_locked', { label: variant.title });
      return;
    }
    this.activeVariant = variant;
    this.shoe.resetMode(variant.deckMode);
    this.bet = Math.max(1, Math.min(this.bet, Math.min(VP_MAX_COINS, this.credits)));
    this.phase = 'BETTING';
    this.statusToastText = null;
    this.statusToastTimerSec = 0;
    this.emit('menu_select', { label: variant.title });
  }

  public beginDealWithTestingCards(cards5AndDraw5: readonly Card[]): void {
    if (this.phase === 'GAME_SELECT') {
      this.selectMenuVariant(VIDEO_POKER_VARIANTS[0]);
    }
    if (this.phase !== 'BETTING' || this.credits <= 0) return;
    this.setCustomDeckOrderForTesting(cards5AndDraw5);
    this.beginDeal(false, true);
  }

  private beginDeal(fromMaxBet: boolean, skipShuffleForTest = false): void {
    if (this.credits <= 0) return;
    const wager = Math.max(1, Math.min(this.bet, Math.min(VP_MAX_COINS, this.credits)));
    this.bet = wager;
    this.lastWager = wager;
    this.credits -= wager;
    this.lastWin = 0;
    this.pendingWinRemaining = 0;
    this.currentEval = null;
    this.handsPlayed += 1;

    if (!skipShuffleForTest) {
      this.shoe.shuffle(this.rng);
    }

    this.hand.length = 0;
    for (let i = 0; i < 5; i++) {
      this.hand.push(this.shoe.draw());
      this.held[i] = false;
      this.cardFaceUp[i] = false;
    }
    this.cardCursorIndex = 0;
    this.revealCursor = 0;
    this.revealTimerSec = 0.02;
    this.phase = 'DEALING';

    if (!fromMaxBet) {
      this.emit('bet_coin', { coinCount: wager });
    }
  }

  private fastForwardDealReveal(): void {
    if (this.phase !== 'DEALING') return;
    while (this.revealCursor < 5) {
      this.cardFaceUp[this.revealCursor] = true;
      this.emit('deal_card', { cardIndex: this.revealCursor });
      this.revealCursor += 1;
    }
    this.enterHoldingPhase();
  }

  private enterHoldingPhase(): void {
    this.phase = 'HOLDING';
    const evalRes = this.activeVariant.evaluateHand?.(this.hand) ?? null;
    this.currentEval = evalRes;
    if (evalRes) {
      this.emit('dealt_winner', {
        label: evalRes.label,
        fanfareTier: evalRes.fanfareTier,
      });
    }
  }

  private toggleCardHold(index: number): void {
    if (this.phase !== 'HOLDING' || index < 0 || index >= 5) return;
    const next = !this.held[index];
    this.held[index] = next;
    this.emit(next ? 'hold_on' : 'hold_off', { cardIndex: index });
  }

  private beginDraw(): void {
    if (this.phase !== 'HOLDING') return;
    this.drawQueueIndices.length = 0;
    this.currentEval = null;

    for (let i = 0; i < 5; i++) {
      if (!this.held[i]) {
        this.hand[i] = this.shoe.draw();
        this.cardFaceUp[i] = false;
        this.drawQueueIndices.push(i);
      }
    }

    if (this.drawQueueIndices.length === 0) {
      // Standing pat on all 5 held cards — evaluate immediately!
      this.resolveDrawnHand();
      return;
    }

    this.revealCursor = 0;
    this.revealTimerSec = 0.035;
    this.phase = 'DRAWING';
  }

  private resolveDrawnHand(): void {
    for (let i = 0; i < 5; i++) {
      this.cardFaceUp[i] = true;
    }
    const evalRes = this.activeVariant.evaluateHand?.(this.hand) ?? null;
    this.currentEval = evalRes;

    if (evalRes) {
      const row = this.activeVariant.paytableRows[evalRes.rowIndex];
      const payout = row ? row.payouts[Math.max(0, Math.min(4, this.lastWager - 1))] : 0;
      this.lastWin = payout;
      this.pendingWinRemaining = payout;
      this.handsWon += 1;
      if (payout > this.bestSingleWin) {
        this.bestSingleWin = payout;
      }
      if (evalRes.handId === 'royal_flush') {
        this.royalFlushes += 1;
      }

      // Scale rollup speed so small wins count briskly (~0.3s) and jackpots feel thrilling (~1.3s)
      this.countupRatePerSec = Math.max(18, Math.ceil(payout / 0.85));
      this.countupAccumulator = 0;
      this.creditTickAudioAccum = 0;
      this.phase = 'PAYOUT_COUNTUP';

      this.pushScoreFeed(
        evalRes.label,
        payout,
        evalRes.fanfareTier === 'jackpot' || evalRes.fanfareTier === 'high' ? 'gold' : 'emerald',
      );
      this.emit('win_fanfare', {
        points: payout,
        label: evalRes.label,
        fanfareTier: evalRes.fanfareTier,
        tone: evalRes.fanfareTier === 'jackpot' ? 'gold' : 'emerald',
      });
      return;
    }

    // Non-paying hand
    this.lastWin = 0;
    this.pendingWinRemaining = 0;
    this.emit('lose_hand');

    if (this.credits <= 0) {
      this.phase = 'BUST_OUT';
      this.terminalTimerSec = BUST_OUT_DISPLAY_SEC;
      this.emit('bust_out', { tone: 'crimson' });
    } else {
      this.bet = Math.max(1, Math.min(this.bet, Math.min(VP_MAX_COINS, this.credits)));
      this.phase = 'BETTING';
    }
  }

  private flushPendingWinImmediately(): void {
    if (this.pendingWinRemaining > 0) {
      this.credits += this.pendingWinRemaining;
      this.pendingWinRemaining = 0;
      if (this.credits > this.peakCredits) {
        this.peakCredits = this.credits;
      }
    }
    this.finishPayoutCountup();
  }

  private finishPayoutCountup(): void {
    this.pendingWinRemaining = 0;
    this.bet = Math.max(1, Math.min(this.bet, Math.min(VP_MAX_COINS, this.credits)));
    this.phase = 'BETTING';
  }

  private startCashOut(): void {
    if (this.handsPlayed < 1 || this.credits <= 0) {
      if (this.handsPlayed < 1) {
        this.statusToastText = 'PLAY AT LEAST 1 HAND TO CASH OUT';
        this.statusToastTimerSec = 1.6;
        this.emit('menu_locked');
      }
      return;
    }
    this.flushPendingWinImmediately();
    this.phase = 'CASHING_OUT';
    this.terminalTimerSec = CASH_OUT_CELEBRATION_SEC;
    this.pushScoreFeed('CASH OUT', this.credits, 'gold');
    this.emit('cash_out', {
      points: this.credits,
      label: `CASHED OUT ${this.credits.toLocaleString()} CREDITS`,
      tone: 'gold',
    });
  }

  private pulseButton(nodeName: string): void {
    if (nodeName in this.buttonPulseTimers) {
      this.buttonPulseTimers[nodeName] = BUTTON_PULSE_DURATION_SEC;
    }
  }

  private pushScoreFeed(
    label: string,
    points: number,
    tone: 'accent' | 'gold' | 'emerald' | 'crimson',
  ): void {
    if (this.scoreFeedOut.length >= 4) {
      this.scoreFeedOut.shift();
    }
    this.scoreFeedOut.push({
      id: this.nextFeedId++,
      label,
      points,
      tone,
    });
  }

  private emit(
    type: VideoPokerAudioEvent['type'],
    extra?: Partial<Omit<VideoPokerAudioEvent, 'source' | 'type'>>,
  ): void {
    this.eventsOut.push({
      source: 'arcade_crt',
      type,
      ...extra,
    });
  }

  private rollAttractDemoHand(cycleIdx: number): void {
    this.attractCycleIndex = cycleIdx;
    this.attractShoe.shuffle(this.attractRng);
    const candidate: Card[] = [];
    for (let i = 0; i < 5; i++) {
      candidate.push(this.attractShoe.draw());
    }
    // Bias attract showcase slightly so passersby frequently see crisp winning hands too
    let evalRes = VIDEO_POKER_VARIANTS[0].evaluateHand?.(candidate) ?? null;
    for (let tries = 0; tries < 3 && !evalRes; tries++) {
      this.attractShoe.shuffle(this.attractRng);
      candidate.length = 0;
      for (let i = 0; i < 5; i++) {
        candidate.push(this.attractShoe.draw());
      }
      evalRes = VIDEO_POKER_VARIANTS[0].evaluateHand?.(candidate) ?? null;
    }
    this.attractHand = candidate;
    this.attractEval = evalRes;
  }

  // ---------------------------------------------------------------------------
  // Render, Telemetry & HUD Contracts
  // ---------------------------------------------------------------------------

  public renderToCanvas(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    state: Readonly<ArcadeCrtSnapshot>,
    tier: 'SHELL' | 'FULL',
  ): void {
    this.renderCallback?.(ctx, width, height, this, state, tier);
  }

  public getScore(): number {
    return Math.max(0, this.credits + this.pendingWinRemaining);
  }

  public getLivesRemaining(): number {
    return this.getScore() > 0 ? 1 : 0;
  }

  public getMaxLivesDisplay(): number {
    return 1;
  }

  public getStage(): number {
    return Math.max(1, this.handsPlayed);
  }

  public isRunFinished(): boolean {
    return this.runFinished;
  }

  public isTerminalTally(): boolean {
    return this.phase === 'CASHING_OUT' || this.phase === 'BUST_OUT';
  }

  public finishTerminalTally(): void {
    if (this.phase === 'CASHING_OUT' || this.phase === 'BUST_OUT') {
      this.terminalTimerSec = 0;
      this.runFinished = true;
    }
  }

  public getTelemetryMeta(): ScoreSubmissionMeta {
    return {
      stage: Math.max(1, this.handsPlayed),
      handsPlayed: this.handsPlayed,
      hits: this.handsWon,
      shotsFired: this.handsPlayed,
      royalFlushes: this.royalFlushes,
    };
  }

  public getVisualStickX(): number {
    return 0;
  }

  public getVisualFirePressed(): boolean {
    return this.buttonPulseTimers.BtnCap_DealDraw > 0;
  }

  public getVisualButtons(): Readonly<Record<string, boolean>> {
    const holdPhase = this.phase === 'HOLDING';
    this.visualButtonsState.BtnCap_Hold1 =
      (holdPhase && this.held[0]) || this.buttonPulseTimers.BtnCap_Hold1 > 0;
    this.visualButtonsState.BtnCap_Hold2 =
      (holdPhase && this.held[1]) || this.buttonPulseTimers.BtnCap_Hold2 > 0;
    this.visualButtonsState.BtnCap_Hold3 =
      (holdPhase && this.held[2]) || this.buttonPulseTimers.BtnCap_Hold3 > 0;
    this.visualButtonsState.BtnCap_Hold4 =
      (holdPhase && this.held[3]) || this.buttonPulseTimers.BtnCap_Hold4 > 0;
    this.visualButtonsState.BtnCap_Hold5 =
      (holdPhase && this.held[4]) || this.buttonPulseTimers.BtnCap_Hold5 > 0;
    this.visualButtonsState.BtnCap_CashOut = this.buttonPulseTimers.BtnCap_CashOut > 0;
    this.visualButtonsState.BtnCap_BetOne = this.buttonPulseTimers.BtnCap_BetOne > 0;
    this.visualButtonsState.BtnCap_MaxBet = this.buttonPulseTimers.BtnCap_MaxBet > 0;
    this.visualButtonsState.BtnCap_DealDraw = this.buttonPulseTimers.BtnCap_DealDraw > 0;
    return this.visualButtonsState;
  }

  public getHudDetails(state: Readonly<ArcadeCrtSnapshot>): ArcadeCrtHudDetails {
    const activeCoins = this.phase === 'HOLDING' || this.phase === 'DRAWING' ? this.lastWager : this.bet;
    for (let i = 0; i < 5; i++) {
      this.pipsOut[i].lit = i < activeCoins;
      this.pipsOut[i].color = activeCoins === 5 ? '#fbbf24' : '#10b981';
    }

    this.chipsOut.length = 0;
    this.chipsOut.push({
      label: this.activeVariant.paytableBadge,
      tone: 'gold',
    });
    if (this.canCashOut()) {
      this.chipsOut.push({
        label: 'CASH OUT READY [C]',
        tone: 'emerald',
      });
    }

    let headline = 'SELECT A GAME';
    let subtext: string | null = 'Click JACKS OR BETTER on CRT or Press Enter';
    let touchHeadline = 'SELECT A GAME';
    let touchSubtext: string | null = 'Tap JACKS OR BETTER on CRT screen';
    let isEventCallout = false;

    if (state.machineState === 'IDLE') {
      headline = '100 CREDIT BUY-IN';
      subtext =
        state.cameraMode === 'PLAY'
          ? 'Press Enter, Space, or Click Screen to Buy In'
          : 'Press Enter or Click Cabinet to Step Up';
      touchHeadline = '100 CREDIT BUY-IN';
      touchSubtext =
        state.cameraMode === 'PLAY' ? 'Tap CRT screen to buy in' : 'Tap Play to step up';
    } else if (state.machineState === 'GAME_OVER') {
      if (state.lastScore > 0) {
        headline = `CASHED OUT ${state.lastScore.toLocaleString()}`;
        subtext = state.awaitingNameEntry
          ? 'Top 10 Stack! Enter your name'
          : 'Press Enter or Click Screen for new 100-credit buy-in';
        touchHeadline = `CASHED OUT ${state.lastScore.toLocaleString()}`;
        touchSubtext = state.awaitingNameEntry
          ? 'Top 10 Stack! Enter your name'
          : 'Tap screen for new 100-credit buy-in';
        isEventCallout = true;
      } else {
        headline = 'BUSTED OUT';
        subtext = 'Press Enter or Click Screen for new 100-credit buy-in';
        touchHeadline = 'BUSTED OUT';
        touchSubtext = 'Tap screen for new 100-credit buy-in';
      }
    } else if (this.statusToastTimerSec > 0 && this.statusToastText) {
      headline = this.statusToastText;
      subtext = 'Select JACKS OR BETTER to play';
      touchHeadline = this.statusToastText;
      touchSubtext = 'Tap JACKS OR BETTER on screen';
      isEventCallout = true;
    } else if (this.phase === 'CASHING_OUT') {
      headline = `CASHING OUT ${this.getScore().toLocaleString()}`;
      subtext = 'Locking stack to Arcade Leaderboard...';
      touchHeadline = headline;
      touchSubtext = subtext;
      isEventCallout = true;
    } else if (this.phase === 'BUST_OUT') {
      headline = 'OUT OF CREDITS';
      subtext = '0 Credits remaining';
      touchHeadline = headline;
      touchSubtext = subtext;
      isEventCallout = true;
    } else if (this.phase === 'PAYOUT_COUNTUP' && this.currentEval) {
      headline = `${this.currentEval.label}  +${this.lastWin}`;
      subtext = 'Counting win — Space/Deal for next hand or C to Cash Out';
      touchHeadline = `${this.currentEval.label}  +${this.lastWin}`;
      touchSubtext = 'Tap DEAL for next hand or CASH OUT';
      isEventCallout = true;
    } else if (this.phase === 'HOLDING') {
      if (this.currentEval) {
        headline = `DEALT ${this.currentEval.label}!`;
      } else {
        const heldCount =
          (this.held[0] ? 1 : 0) +
          (this.held[1] ? 1 : 0) +
          (this.held[2] ? 1 : 0) +
          (this.held[3] ? 1 : 0) +
          (this.held[4] ? 1 : 0);
        headline = heldCount > 0 ? `${heldCount} CARD${heldCount > 1 ? 'S' : ''} HELD` : 'HOLD CARDS OR DRAW';
      }
      subtext = 'Click Cards or Press 1–5 to Hold • Space / Enter to Draw';
      touchHeadline = headline;
      touchSubtext = 'Tap cards on CRT to Hold • Tap DRAW';
      isEventCallout = Boolean(this.currentEval);
    } else if (this.phase === 'BETTING') {
      if (this.lastWin > 0 && this.currentEval) {
        headline = `${this.currentEval.label} — WON ${this.lastWin}`;
      } else {
        headline = this.handsPlayed === 0 ? 'PLACE YOUR BET' : 'NEXT HAND READY';
      }
      subtext = this.canCashOut()
        ? 'Space: Deal • B: Bet 1–5 • M: Max Bet • C: Cash Out'
        : 'Space: Deal • B: Bet 1–5 • M: Max Bet • G: Menu';
      touchHeadline = headline;
      touchSubtext = this.canCashOut()
        ? 'Tap BET / MAX BET / DEAL or CASH OUT on CRT'
        : 'Tap BET 1 / MAX BET / DEAL on CRT';
    }

    return {
      multiplier: activeCoins,
      multiplierLabel: 'COINS',
      hideMultiplierWhenBase: false,
      livesLabel: 'STACK',
      extraLifeLabel: 'BONUS',
      idleModifierText: '100 CREDITS • 9/6 FULL PAY',
      headline,
      subtext,
      touchHeadline,
      touchSubtext,
      isEventCallout,
      progressLabel: 'COIN BET',
      progressPips: this.pipsOut,
      secondaryLabel: 'HANDS',
      secondaryValue: String(this.handsPlayed),
      featureChips: this.chipsOut,
      scoreFeed: this.scoreFeedOut,
    };
  }
}
