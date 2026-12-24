import type { VideoPokerVariantId, VideoPokerVariantSpec } from '../types';
import { JACKS_OR_BETTER_VARIANT } from './jacksOrBetter';

/**
 * Intentional multi-game Video Poker lineup for the Cobalt-Blue CRT Game Select menu.
 * Launches with Full-Pay 9/6 Jacks or Better active and 5 classic variants staged for one-by-one rollout.
 */
export const VIDEO_POKER_VARIANTS: readonly VideoPokerVariantSpec[] = Object.freeze([
  JACKS_OR_BETTER_VARIANT,
  Object.freeze({
    id: 'deuces_wild',
    menuSlotIndex: 1,
    title: 'DEUCES WILD',
    menuLine1: 'DEUCES',
    menuLine2: 'WILD',
    paytableBadge: 'COMING SOON',
    status: 'COMING_SOON',
    deckMode: 'standard-52',
    paytableRows: [],
  }),
  Object.freeze({
    id: 'bonus_poker',
    menuSlotIndex: 2,
    title: 'BONUS POKER',
    menuLine1: 'BONUS',
    menuLine2: 'POKER',
    paytableBadge: 'COMING SOON',
    status: 'COMING_SOON',
    deckMode: 'standard-52',
    paytableRows: [],
  }),
  Object.freeze({
    id: 'double_bonus',
    menuSlotIndex: 3,
    title: 'DOUBLE BONUS',
    menuLine1: 'DOUBLE',
    menuLine2: 'BONUS',
    paytableBadge: 'COMING SOON',
    status: 'COMING_SOON',
    deckMode: 'standard-52',
    paytableRows: [],
  }),
  Object.freeze({
    id: 'joker_poker',
    menuSlotIndex: 4,
    title: 'JOKER POKER',
    menuLine1: 'JOKER',
    menuLine2: 'POKER',
    paytableBadge: 'COMING SOON',
    status: 'COMING_SOON',
    deckMode: 'joker-53',
    paytableRows: [],
  }),
  Object.freeze({
    id: 'aces_and_faces',
    menuSlotIndex: 5,
    title: 'ACES & FACES',
    menuLine1: 'ACES &',
    menuLine2: 'FACES',
    paytableBadge: 'COMING SOON',
    status: 'COMING_SOON',
    deckMode: 'standard-52',
    paytableRows: [],
  }),
]);

export function getVideoPokerVariant(id: VideoPokerVariantId): VideoPokerVariantSpec {
  return VIDEO_POKER_VARIANTS.find((v) => v.id === id) ?? JACKS_OR_BETTER_VARIANT;
}
