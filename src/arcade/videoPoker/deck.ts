import type { Card, CardRank, CardSuit } from './types';

const SUITS: readonly CardSuit[] = ['S', 'H', 'D', 'C'];
const RANKS: readonly CardRank[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const CANONICAL_STANDARD_DECK: readonly Card[] = (() => {
  const cards: Card[] = [];
  let code = 0;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      cards.push(Object.freeze({ rank, suit, code }));
      code += 1;
    }
  }
  return Object.freeze(cards);
})();

const JOKER_CARD: Card = Object.freeze({ rank: 15, suit: 'S', code: 52 });

/**
 * Deterministic 32-bit Mulberry32 PRNG (`0` calls to `Math.random()`).
 */
export class Mulberry32Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0 || 0x19940906;
  }

  public nextFloat(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  public nextInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    return Math.floor(this.nextFloat() * maxExclusive);
  }
}

/**
 * Zero-steady-allocation shuffled shoe supporting standard 52-card and future 53-card Joker Poker variants.
 */
export class VideoPokerShoe {
  private readonly cards: Card[] = [];
  private cursor = 0;

  constructor(mode: 'standard-52' | 'joker-53' = 'standard-52') {
    this.resetMode(mode);
  }

  public resetMode(mode: 'standard-52' | 'joker-53'): void {
    this.cards.length = 0;
    for (let i = 0; i < CANONICAL_STANDARD_DECK.length; i++) {
      this.cards.push(CANONICAL_STANDARD_DECK[i]);
    }
    if (mode === 'joker-53') {
      this.cards.push(JOKER_CARD);
    }
    this.cursor = 0;
  }

  /** Fisher-Yates full-deck shuffle before every hand, matching authentic IGT RNG draw rules. */
  public shuffle(rng: Mulberry32Rng): void {
    for (let i = this.cards.length - 1; i > 0; i--) {
      const j = rng.nextInt(i + 1);
      const tmp = this.cards[i];
      this.cards[i] = this.cards[j];
      this.cards[j] = tmp;
    }
    this.cursor = 0;
  }

  public draw(): Card {
    if (this.cursor >= this.cards.length) {
      throw new Error('VideoPokerShoe exhausted unexpectedly');
    }
    const card = this.cards[this.cursor];
    this.cursor += 1;
    return card;
  }
}

export function rankToLabel(rank: CardRank): string {
  switch (rank) {
    case 11:
      return 'J';
    case 12:
      return 'Q';
    case 13:
      return 'K';
    case 14:
      return 'A';
    case 15:
      return 'JK';
    default:
      return String(rank);
  }
}

export function suitToGlyph(suit: CardSuit): string {
  switch (suit) {
    case 'S':
      return '♠';
    case 'H':
      return '♥';
    case 'D':
      return '♦';
    case 'C':
      return '♣';
  }
}

export function isRedSuit(suit: CardSuit): boolean {
  return suit === 'H' || suit === 'D';
}
