import type { ArcadeCrtAudioEvent } from '../core/types';

export type CardSuit = 'S' | 'H' | 'D' | 'C';

/**
 * Standard poker ranks 2..14 (11=J, 12=Q, 13=K, 14=A), plus 15 reserved for future Joker Poker.
 */
export type CardRank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;

export interface Card {
  readonly rank: CardRank;
  readonly suit: CardSuit;
  /** Unique integer 0..52 within a deck */
  readonly code: number;
}

export type WinFanfareTier = 'low' | 'mid' | 'high' | 'jackpot';

export interface PaytableRow {
  readonly id: string;
  readonly label: string;
  /** Exact payouts for 1, 2, 3, 4, and 5 coins wagered */
  readonly payouts: readonly [number, number, number, number, number];
  readonly fanfareTier: WinFanfareTier;
}

export interface HandEvaluationResult {
  readonly rowIndex: number;
  readonly handId: string;
  readonly label: string;
  /** True for each of the 5 card slots directly participating in the paying hand */
  readonly winningCardMask: readonly [boolean, boolean, boolean, boolean, boolean];
  readonly fanfareTier: WinFanfareTier;
}

export type VideoPokerVariantId =
  | 'jacks_or_better'
  | 'deuces_wild'
  | 'bonus_poker'
  | 'double_bonus'
  | 'joker_poker'
  | 'aces_and_faces';

export interface VideoPokerVariantSpec {
  readonly id: VideoPokerVariantId;
  readonly menuSlotIndex: number;
  readonly title: string;
  readonly menuLine1: string;
  readonly menuLine2: string;
  readonly paytableBadge: string;
  readonly status: 'PLAYABLE' | 'COMING_SOON';
  readonly deckMode: 'standard-52' | 'joker-53';
  readonly paytableRows: readonly PaytableRow[];
  readonly evaluateHand?: (cards: readonly Card[]) => HandEvaluationResult | null;
}

export type VideoPokerPhase =
  | 'GAME_SELECT'
  | 'BETTING'
  | 'DEALING'
  | 'HOLDING'
  | 'DRAWING'
  | 'PAYOUT_COUNTUP'
  | 'CASHING_OUT'
  | 'BUST_OUT';

export type VideoPokerAudioType =
  | 'menu_move'
  | 'menu_select'
  | 'menu_locked'
  | 'bet_coin'
  | 'max_bet'
  | 'deal_card'
  | 'hold_on'
  | 'hold_off'
  | 'dealt_winner'
  | 'win_fanfare'
  | 'credit_tick'
  | 'lose_hand'
  | 'cash_out'
  | 'bust_out';

export interface VideoPokerAudioEvent extends ArcadeCrtAudioEvent {
  readonly source: 'arcade_crt';
  readonly type: VideoPokerAudioType;
  readonly coinCount?: number;
  readonly cardIndex?: number;
  readonly fanfareTier?: WinFanfareTier;
}

export type VideoPokerAction =
  | 'hold_0'
  | 'hold_1'
  | 'hold_2'
  | 'hold_3'
  | 'hold_4'
  | 'deal_draw'
  | 'bet_one'
  | 'max_bet'
  | 'cash_out'
  | 'more_games'
  | 'nav_left'
  | 'nav_right'
  | 'nav_up'
  | 'nav_down';

export interface LogicalRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const VP_LOGICAL_WIDTH = 320;
export const VP_LOGICAL_HEIGHT = 240;
export const VP_STARTING_CREDITS = 100;
export const VP_MAX_COINS = 5;

/**
 * Shared 1:1 logical CRT (`320x240`) hit-test & rendering geometry so direct 3D CRT taps/clicks
 * map pixel-accurately to menu plaques, poker cards, and bottom touch-bar buttons.
 */
export const VIDEO_POKER_CRT_LAYOUT = {
  menuGrid: {
    cols: 3,
    rows: 2,
    startX: 16,
    startY: 58,
    tileW: 90,
    tileH: 58,
    gapX: 9,
    gapY: 12,
  },
  menuCashOutButton: { x: 108, y: 204, w: 104, h: 24 } as LogicalRect,
  paytableBox: { x: 8, y: 5, w: 304, h: 91 } as LogicalRect,
  cards: [
    { x: 10, y: 124, w: 56, h: 72 },
    { x: 71, y: 124, w: 56, h: 72 },
    { x: 132, y: 124, w: 56, h: 72 },
    { x: 193, y: 124, w: 56, h: 72 },
    { x: 254, y: 124, w: 56, h: 72 },
  ] as readonly [LogicalRect, LogicalRect, LogicalRect, LogicalRect, LogicalRect],
  bottomButtons: {
    moreGames: { x: 8, y: 214, w: 58, h: 22 } as LogicalRect,
    cashOut: { x: 70, y: 214, w: 54, h: 22 } as LogicalRect,
    betOne: { x: 128, y: 214, w: 54, h: 22 } as LogicalRect,
    maxBet: { x: 186, y: 214, w: 56, h: 22 } as LogicalRect,
    dealDraw: { x: 246, y: 214, w: 66, h: 22 } as LogicalRect,
  },
} as const;

export function getMenuTileRect(slotIndex: number): LogicalRect {
  const g = VIDEO_POKER_CRT_LAYOUT.menuGrid;
  const col = slotIndex % g.cols;
  const row = Math.floor(slotIndex / g.cols);
  return {
    x: g.startX + col * (g.tileW + g.gapX),
    y: g.startY + row * (g.tileH + g.gapY),
    w: g.tileW,
    h: g.tileH,
  };
}

export function pointInRect(px: number, py: number, rect: LogicalRect, pad = 0): boolean {
  return (
    px >= rect.x - pad &&
    px <= rect.x + rect.w + pad &&
    py >= rect.y - pad &&
    py <= rect.y + rect.h + pad
  );
}
