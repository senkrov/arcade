import type {
  Card,
  HandEvaluationResult,
  PaytableRow,
  VideoPokerVariantSpec,
} from '../types';

export const JACKS_OR_BETTER_PAYTABLE: readonly PaytableRow[] = Object.freeze([
  {
    id: 'royal_flush',
    label: 'ROYAL FLUSH',
    payouts: [250, 500, 750, 1000, 4000],
    fanfareTier: 'jackpot',
  },
  {
    id: 'straight_flush',
    label: 'STRAIGHT FLUSH',
    payouts: [50, 100, 150, 200, 250],
    fanfareTier: 'high',
  },
  {
    id: 'four_of_a_kind',
    label: '4 OF A KIND',
    payouts: [25, 50, 75, 100, 125],
    fanfareTier: 'high',
  },
  {
    id: 'full_house',
    label: 'FULL HOUSE',
    payouts: [9, 18, 27, 36, 45],
    fanfareTier: 'mid',
  },
  {
    id: 'flush',
    label: 'FLUSH',
    payouts: [6, 12, 18, 24, 30],
    fanfareTier: 'mid',
  },
  {
    id: 'straight',
    label: 'STRAIGHT',
    payouts: [4, 8, 12, 16, 20],
    fanfareTier: 'mid',
  },
  {
    id: 'three_of_a_kind',
    label: '3 OF A KIND',
    payouts: [3, 6, 9, 12, 15],
    fanfareTier: 'low',
  },
  {
    id: 'two_pair',
    label: 'TWO PAIR',
    payouts: [2, 4, 6, 8, 10],
    fanfareTier: 'low',
  },
  {
    id: 'jacks_or_better',
    label: 'JACKS OR BETTER',
    payouts: [1, 2, 3, 4, 5],
    fanfareTier: 'low',
  },
]);

const ALL_FIVE_MASK: readonly [boolean, boolean, boolean, boolean, boolean] = Object.freeze([
  true,
  true,
  true,
  true,
  true,
]);

function makeResult(
  rowIndex: number,
  mask: readonly [boolean, boolean, boolean, boolean, boolean],
): HandEvaluationResult {
  const row = JACKS_OR_BETTER_PAYTABLE[rowIndex];
  return {
    rowIndex,
    handId: row.id,
    label: row.label,
    winningCardMask: mask,
    fanfareTier: row.fanfareTier,
  };
}

/**
 * Evaluates a standard 5-card hand against Full-Pay 9/6 Jacks or Better rules,
 * returning both the winning paytable row and the exact mask of participating cards.
 */
export function evaluateJacksOrBetter(cards: readonly Card[]): HandEvaluationResult | null {
  if (cards.length !== 5) return null;

  const counts = new Int8Array(16);
  const firstSuit = cards[0].suit;
  let isFlush = true;

  for (let i = 0; i < 5; i++) {
    const c = cards[i];
    counts[c.rank] += 1;
    if (c.suit !== firstSuit) {
      isFlush = false;
    }
  }

  let distinctRanks = 0;
  let minRank = 16;
  let maxRank = 0;
  let quadRank = 0;
  let tripRank = 0;
  let pairRankA = 0;
  let pairRankB = 0;

  for (let r = 2; r <= 14; r++) {
    const cnt = counts[r];
    if (cnt === 0) continue;
    distinctRanks += 1;
    if (r < minRank) minRank = r;
    if (r > maxRank) maxRank = r;
    if (cnt === 4) {
      quadRank = r;
    } else if (cnt === 3) {
      tripRank = r;
    } else if (cnt === 2) {
      if (pairRankA === 0) pairRankA = r;
      else pairRankB = r;
    }
  }

  const isWheelStraight =
    distinctRanks === 5 &&
    counts[14] === 1 &&
    counts[2] === 1 &&
    counts[3] === 1 &&
    counts[4] === 1 &&
    counts[5] === 1;
  const isRegularStraight = distinctRanks === 5 && maxRank - minRank === 4;
  const isStraight = isRegularStraight || isWheelStraight;
  const isRoyal = isRegularStraight && minRank === 10 && maxRank === 14;

  if (isFlush && isRoyal) {
    return makeResult(0, ALL_FIVE_MASK);
  }
  if (isFlush && isStraight) {
    return makeResult(1, ALL_FIVE_MASK);
  }
  if (quadRank > 0) {
    return makeResult(2, [
      cards[0].rank === quadRank,
      cards[1].rank === quadRank,
      cards[2].rank === quadRank,
      cards[3].rank === quadRank,
      cards[4].rank === quadRank,
    ]);
  }
  if (tripRank > 0 && pairRankA > 0) {
    return makeResult(3, ALL_FIVE_MASK);
  }
  if (isFlush) {
    return makeResult(4, ALL_FIVE_MASK);
  }
  if (isStraight) {
    return makeResult(5, ALL_FIVE_MASK);
  }
  if (tripRank > 0) {
    return makeResult(6, [
      cards[0].rank === tripRank,
      cards[1].rank === tripRank,
      cards[2].rank === tripRank,
      cards[3].rank === tripRank,
      cards[4].rank === tripRank,
    ]);
  }
  if (pairRankA > 0 && pairRankB > 0) {
    return makeResult(7, [
      cards[0].rank === pairRankA || cards[0].rank === pairRankB,
      cards[1].rank === pairRankA || cards[1].rank === pairRankB,
      cards[2].rank === pairRankA || cards[2].rank === pairRankB,
      cards[3].rank === pairRankA || cards[3].rank === pairRankB,
      cards[4].rank === pairRankA || cards[4].rank === pairRankB,
    ]);
  }
  if (pairRankA >= 11) {
    return makeResult(8, [
      cards[0].rank === pairRankA,
      cards[1].rank === pairRankA,
      cards[2].rank === pairRankA,
      cards[3].rank === pairRankA,
      cards[4].rank === pairRankA,
    ]);
  }

  return null;
}

export const JACKS_OR_BETTER_VARIANT: VideoPokerVariantSpec = Object.freeze({
  id: 'jacks_or_better',
  menuSlotIndex: 0,
  title: 'JACKS OR BETTER',
  menuLine1: 'JACKS OR',
  menuLine2: 'BETTER',
  paytableBadge: '9 / 6 FULL PAY',
  status: 'PLAYABLE',
  deckMode: 'standard-52',
  paytableRows: JACKS_OR_BETTER_PAYTABLE,
  evaluateHand: evaluateJacksOrBetter,
});
