import {
  angleToSpriteFrameIndex,
  bakePixelSprite,
  bakeRotatedSpriteSet,
  type BakedRotatedSpriteSet,
  type BakedSprite,
} from '../core';

const PALETTE: Readonly<Record<string, string>> = {
  W: '#f8fafc', // Crisp starship white
  R: '#ff3048', // Galaga arcade crimson
  D: '#b91c1c', // Deep ruby shadow
  B: '#2563eb', // Classic Namco cobalt blue
  L: '#60a5fa', // Light sky blue
  C: '#22d3ee', // Electric cyan
  G: '#22c55e', // Boss Galaga emerald green
  E: '#86efac', // Bright green highlight
  Y: '#facc15', // Classic Galaga yellow/gold
  O: '#fb923c', // Explosion orange
  P: '#a855f7', // Damaged Boss purple
  V: '#c084fc', // Damaged Boss violet highlight
  M: '#f43f5e', // Captured fighter magenta-red
};

// 15x15 Iconic Player Starfighter
const PLAYER_SHIP_ROWS = [
  '.......W.......',
  '.......W.......',
  '......WWW......',
  '......WWW......',
  '.....WWRWW.....',
  '...B.WWRWW.B...',
  '...B.WWWWW.B...',
  '..RWWWWWWWWWR..',
  '..RWWBWWWBWWR..',
  '.WWWWWWWWWWWWW.',
  '.WWWRWWWWWRWWW.',
  '.WWWRWWWWWRWWW.',
  '.WW.W..W..W.WW.',
  '.W..W..W..W..W.',
  '....R.....R....',
];

// 15x15 Red Captured Fighter (unmistakable crimson-red version carried above Boss Galaga!)
const CAPTURED_SHIP_ROWS = [
  '.......R.......',
  '.......R.......',
  '......RRR......',
  '......RRR......',
  '.....RRWRR.....',
  '...Y.RRWRR.Y...',
  '...Y.RRRRR.Y...',
  '..WRRRRRRRRRW..',
  '..WRRYRRRYRRW..',
  '.RRRRRRRRRRRRR.',
  '.RRRYRRRRRYRRR.',
  '.RRRYRRRRRYRRR.',
  '.RR.R..R..R.RR.',
  '.R..R..R..R..R.',
  '....Y.....Y....',
];

// 15x14 Boss Galaga (2 HP Full Shield — Emerald Green / Gold / Cobalt) — 2 Wing Frames
const BOSS_FULL_F0 = [
  '.....GGGGG.....',
  '....GEEEEGG....',
  '...GGYGGGYGG...',
  '..GGGGGGGGGGG..',
  '.GGBBGGGGGBBGG.',
  '.GGGGYYYYYGGGG.',
  '.GGGRRGGGRRGGG.',
  '..GGGGGGGGGGG..',
  '.BGGGGGGGGGGGB.',
  'BBBGGGGGGGGGBBB',
  'BB.GG.GGG.GG.BB',
  '...GG.GGG.GG...',
  '...G...G...G...',
  '...............',
];

const BOSS_FULL_F1 = [
  '.....GGGGG.....',
  '....GEEEEGG....',
  '...GGYGGGYGG...',
  '..GGGGGGGGGGG..',
  '.GGBBGGGGGBBGG.',
  '.GGGGYYYYYGGGG.',
  '.GGGRRGGGRRGGG.',
  '..GGGGGGGGGGG..',
  '..BGGGGGGGGGB..',
  '..BGGGGGGGGGB..',
  '..BGG.GGG.GGB..',
  '..BGG.GGG.GGB..',
  '....G..G..G....',
  '...............',
];

// 15x14 Boss Galaga (1 HP Damaged Shield — Blue/Purple!) — 2 Wing Frames
const BOSS_DMG_F0 = [
  '.....PPPPP.....',
  '....PVVVVPP....',
  '...PPYPPPYPP...',
  '..PPPPPPPPPPP..',
  '.PPCCPPPPPCCPP.',
  '.PPPPYYYYYPPPP.',
  '.PPPRRPPPRRPPP.',
  '..PPPPPPPPPPP..',
  '.CPPPPPPPPPPPC.',
  'CCCPPPPPPPPPCCC',
  'CC.PP.PPP.PP.CC',
  '...PP.PPP.PP...',
  '...P...P...P...',
  '...............',
];

const BOSS_DMG_F1 = [
  '.....PPPPP.....',
  '....PVVVVPP....',
  '...PPYPPPYPP...',
  '..PPPPPPPPPPP..',
  '.PPCCPPPPPCCPP.',
  '.PPPPYYYYYPPPP.',
  '.PPPRRPPPRRPPP.',
  '..PPPPPPPPPPP..',
  '..CPPPPPPPPPC..',
  '..CPPPPPPPPPC..',
  '..CPP.PPP.PPC..',
  '..CPP.PPP.PPC..',
  '....P..P..P....',
  '...............',
];

// 13x10 Butterfly Escort (Crimson / White / Cobalt) — 2 Wing Frames
const BUTTERFLY_F0 = [
  '.RR.......RR.',
  'RRRR.....RRRR',
  'RYYRR...RRYYR',
  '.RRRRRRRRRRR.',
  '..RRBBBBBRR..',
  '.RRRRRRRRRRR.',
  'RR.RRWWWRR.RR',
  'R...RRRRR...R',
  '.....R.R.....',
  '.............',
];

const BUTTERFLY_F1 = [
  '.............',
  '..RR.....RR..',
  '.RRRR...RRRR.',
  '.RYYRRRRRYYR.',
  '..RRBBBBBRR..',
  '..RRRRRRRRR..',
  '..RRRWWWRRR..',
  '...RRRRRRR...',
  '....RR.RR....',
  '.....R.R.....',
];

// 13x10 Bee (Gold / Cobalt / Cyan Wings) — 2 Wing Frames
const BEE_F0 = [
  '....YYYYY....',
  '...YYYYYYY...',
  '..YYBBBBBYY..',
  '.YYYYYYYYYYY.',
  'CCYYRRRRRYYCC',
  'CCYYYYYYYYYCC',
  '.C.YYYYYYY.C.',
  '...YY...YY...',
  '..Y.......Y..',
  '.............',
];

const BEE_F1 = [
  '....YYYYY....',
  '...YYYYYYY...',
  '..YYBBBBBYY..',
  '..YYYYYYYYY..',
  '.CYYRRRRRYYC.',
  '..CYYYYYYYC..',
  '..CYYYYYYYC..',
  '...YY...YY...',
  '...Y.....Y...',
  '.............',
];

// 13x10 Challenging Stage Dragonfly / Flagship Variant (Cyan / Gold / Crimson)
const CHALLENGE_F0 = [
  '.....CCC.....',
  '...CCYYYCC...',
  '.CCCCRRRCCCC.',
  'CCYYCCCCCYYCC',
  '.CC.CCCCC.CC.',
  '....CYYYC....',
  '...CC.C.CC...',
  '..C...C...C..',
  '.............',
  '.............',
];

const CHALLENGE_F1 = [
  '.....CCC.....',
  '...CCYYYCC...',
  '..CCCRRRCCC..',
  '.CYYCCCCCYYC.',
  '..C.CCCCC.C..',
  '....CYYYC....',
  '...CC.C.CC...',
  '...C..C..C...',
  '.............',
  '.............',
];

// 4-frame Crisp Enemy Explosion Starburst
const ENEMY_EXPLOSION_ROWS: readonly (readonly string[])[] = [
  [
    '....Y....',
    '..Y.W.Y..',
    '...WWW...',
    '.YWWWWW..',
    '..WWWWW..',
    '...WWW...',
    '..Y.W.Y..',
    '....Y....',
  ],
  [
    '.....R.....',
    '..Y..O..Y..',
    '...OWWWO...',
    '.R.WYYYW.R.',
    '..OWWYWWO..',
    '.R.WYYYW.R.',
    '...OWWWO...',
    '..Y..O..Y..',
    '.....R.....',
  ],
  [
    '....R...R....',
    '.Y..O...O..Y.',
    '..R..Y.Y..R..',
    '....O...O....',
    'R.Y.......Y.R',
    '....O...O....',
    '..R..Y.Y..R..',
    '.Y..O...O..Y.',
    '....R...R....',
  ],
  [
    '..R.......R..',
    '.....Y.Y.....',
    'R...........R',
    '.............',
    '...O.....O...',
    '.............',
    'R...........R',
    '.....Y.Y.....',
    '..R.......R..',
  ],
];

// 4-frame Dramatic Player Explosion
const PLAYER_EXPLOSION_ROWS: readonly (readonly string[])[] = [
  [
    '......Y......',
    '....Y.W.Y....',
    '..R.WWWWW.R..',
    '...WWWWWWW...',
    '.YWWWWWWWWWY.',
    '...WWWWWWW...',
    '..R.WWWWW.R..',
    '....Y.W.Y....',
    '......Y......',
  ],
  [
    '.....R.R.....',
    '..Y..O.O..Y..',
    '.R.OYYYYYO.R.',
    '..OYWWWWWYO..',
    'R.OYYWWWYYO.R',
    '..OYWWWWWYO..',
    '.R.OYYYYYO.R.',
    '..Y..O.O..Y..',
    '.....R.R.....',
  ],
  [
    '...R.....R...',
    '.Y...O.O...Y.',
    '..R.Y...Y.R..',
    '....O...O....',
    'R.Y.......Y.R',
    '....O...O....',
    '..R.Y...Y.R..',
    '.Y...O.O...Y.',
    '...R.....R...',
  ],
  [
    '.R.........R.',
    '....Y...Y....',
    '.............',
    '..O.......O..',
    '.............',
    '..O.......O..',
    '.............',
    '....Y...Y....',
    '.R.........R.',
  ],
];

export const ROTATION_FRAME_COUNT = 16;

export interface GalagaSpriteAtlas {
  readonly playerShip: BakedSprite;
  readonly playerShipRot: BakedRotatedSpriteSet;
  readonly capturedShip: BakedSprite;
  readonly capturedShipRot: BakedRotatedSpriteSet;
  readonly bossFull: readonly [BakedRotatedSpriteSet, BakedRotatedSpriteSet];
  readonly bossDmg: readonly [BakedRotatedSpriteSet, BakedRotatedSpriteSet];
  readonly butterfly: readonly [BakedRotatedSpriteSet, BakedRotatedSpriteSet];
  readonly bee: readonly [BakedRotatedSpriteSet, BakedRotatedSpriteSet];
  readonly challenge: readonly [BakedRotatedSpriteSet, BakedRotatedSpriteSet];
  readonly enemyExplosions: readonly BakedSprite[];
  readonly playerExplosions: readonly BakedSprite[];
}

let cachedAtlas: GalagaSpriteAtlas | null = null;

function bakeRot(rows: readonly string[]): BakedRotatedSpriteSet {
  const base = bakePixelSprite({ rows, palette: PALETTE }, 1);
  return bakeRotatedSpriteSet(base, ROTATION_FRAME_COUNT);
}

/**
 * Lazily bake and cache all Galaga pixel sprites and 16-angle rotated sprite sets
 * via `SpriteSheetBakery` (100% headless-safe in Node/Vitest, crisp 1:1 pixels in browser!).
 */
export function getGalagaSpriteAtlas(): GalagaSpriteAtlas {
  if (cachedAtlas) return cachedAtlas;

  const playerShip = bakePixelSprite({ rows: PLAYER_SHIP_ROWS, palette: PALETTE }, 1);
  const capturedShip = bakePixelSprite({ rows: CAPTURED_SHIP_ROWS, palette: PALETTE }, 1);

  cachedAtlas = {
    playerShip,
    playerShipRot: bakeRotatedSpriteSet(playerShip, ROTATION_FRAME_COUNT),
    capturedShip,
    capturedShipRot: bakeRotatedSpriteSet(capturedShip, ROTATION_FRAME_COUNT),
    bossFull: [bakeRot(BOSS_FULL_F0), bakeRot(BOSS_FULL_F1)],
    bossDmg: [bakeRot(BOSS_DMG_F0), bakeRot(BOSS_DMG_F1)],
    butterfly: [bakeRot(BUTTERFLY_F0), bakeRot(BUTTERFLY_F1)],
    bee: [bakeRot(BEE_F0), bakeRot(BEE_F1)],
    challenge: [bakeRot(CHALLENGE_F0), bakeRot(CHALLENGE_F1)],
    enemyExplosions: ENEMY_EXPLOSION_ROWS.map((rows) =>
      bakePixelSprite({ rows, palette: PALETTE }, 1),
    ),
    playerExplosions: PLAYER_EXPLOSION_ROWS.map((rows) =>
      bakePixelSprite({ rows, palette: PALETTE }, 1),
    ),
  };

  return cachedAtlas;
}

/** Draw a pre-baked rotated sprite centered at logical `(cx, cy)` facing `angleRad` (0 = up / -Y). */
export function drawRotatedBakedSprite(
  ctx: CanvasRenderingContext2D,
  rotSet: BakedRotatedSpriteSet,
  cx: number,
  cy: number,
  angleRad: number,
  scale = 1,
): void {
  const idx = angleToSpriteFrameIndex(angleRad, rotSet.frameCount);
  const frame = rotSet.frames[idx];
  if (!frame) return;
  const drawSize = rotSet.frameSize * scale;
  ctx.drawImage(frame, Math.round(cx - drawSize * 0.5), Math.round(cy - drawSize * 0.5), drawSize, drawSize);
}

/** Draw a static (unrotated) baked sprite centered at logical `(cx, cy)`. */
export function drawBakedSprite(
  ctx: CanvasRenderingContext2D,
  sprite: BakedSprite,
  cx: number,
  cy: number,
  scale = 1,
): void {
  if (!sprite.canvas) return;
  const w = sprite.width * scale;
  const h = sprite.height * scale;
  ctx.drawImage(sprite.canvas, Math.round(cx - w * 0.5), Math.round(cy - h * 0.5), w, h);
}
