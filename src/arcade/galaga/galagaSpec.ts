import type { ArcadeCrtAudioEvent } from '../core';

export const GALAGA_LOGICAL_W = 224;
export const GALAGA_LOGICAL_H = 288;

export const GALAGA_PLAYER_Y = 250;
export const GALAGA_PLAYER_MIN_X = 16;
export const GALAGA_PLAYER_MAX_X = GALAGA_LOGICAL_W - 16;
export const GALAGA_DUAL_SPACING = 15; // Center-to-center spacing between twin docked fighters
export const GALAGA_DUAL_MIN_X = 24;
export const GALAGA_DUAL_MAX_X = GALAGA_LOGICAL_W - 24;

export const GALAGA_PLAYER_SPEED = 148; // Snappy, competitive 1981 feel from Stage 1!
export const GALAGA_PLAYER_BULLET_SPEED = 456; // Authentic 1981 Galaga ~7.6 px/frame bolt speed (~0.55s flight)
export const GALAGA_MAX_SHOTS_SINGLE = 2;
export const GALAGA_MAX_SHOTS_DUAL = 4;

export const GALAGA_EXTRA_LIFE_FIRST = 20_000;
export const GALAGA_EXTRA_LIFE_SECOND = 70_000;
export const GALAGA_EXTRA_LIFE_STEP = 70_000;

export type GalagaEnemyKind = 'boss' | 'butterfly' | 'bee' | 'challenging_dragonfly';

export type GalagaAudioEventType =
  | 'stage_start'
  | 'player_fire'
  | 'enemy_hit'
  | 'boss_shield_hit'
  | 'boss_kill'
  | 'tractor_beam_start'
  | 'tractor_beam_tick'
  | 'ship_captured'
  | 'fighter_rescued'
  | 'captured_ship_destroyed'
  | 'player_explosion'
  | 'challenging_intro'
  | 'challenging_tally_blip'
  | 'challenging_perfect'
  | 'extra_life'
  | 'game_over';

export interface GalagaAudioEvent extends ArcadeCrtAudioEvent {
  readonly source: 'arcade_crt';
  readonly type: GalagaAudioEventType;
  readonly points?: number;
  readonly stage?: number;
  readonly dual?: boolean;
}

export interface FormationSlotSpec {
  readonly slotIndex: number;
  readonly row: number; // 0 = Boss, 1..2 = Butterfly, 3..4 = Bee
  readonly col: number; // 0..9
  readonly kind: GalagaEnemyKind;
  readonly baseX: number;
  readonly baseY: number;
  readonly squadIndex: number; // 0..4 (5 squadrons of 8 = 40 enemies)
  readonly orderInSquad: number; // 0..7
}

export interface StageDifficultyProfile {
  readonly stage: number;
  readonly isChallenging: boolean;
  readonly enemyBulletSpeed: number;
  readonly maxEnemyBullets: number;
  readonly maxConcurrentDivers: number;
  readonly diveIntervalSec: number;
  readonly diveSpeed: number;
  readonly entrySpeedScale: number;
  readonly tractorBeamChance: number;
  readonly shotsPerDive: number;
  readonly continuousDiveThreshold: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface CubicBezierSegment {
  readonly p0: Vec2;
  readonly p1: Vec2;
  readonly p2: Vec2;
  readonly p3: Vec2;
  readonly durationSec: number;
}

/** Authentic Challenging Stage cadence: Stages 3, 7, 11, 15, ... */
export function isChallengingStage(stage: number): boolean {
  return stage >= 3 && (stage - 3) % 4 === 0;
}

/**
 * Arcade Warmup difficulty curve:
 * - Snappy ship movement and wave entry tempo from Stage 1
 * - Slightly calmer enemy bullet speed & dive concurrency on Stages 1–2
 * - Full authentic 1981 Galaga intensity by Stage 4+ and escalating cleanly into Stage 10+
 */
export function getStageDifficulty(stage: number): StageDifficultyProfile {
  const s = Math.max(1, Math.floor(stage));
  const challenging = isChallengingStage(s);

  if (s === 1) {
    return {
      stage: s,
      isChallenging: false,
      enemyBulletSpeed: 104,
      maxEnemyBullets: 3,
      maxConcurrentDivers: 2,
      diveIntervalSec: 1.8,
      diveSpeed: 112,
      entrySpeedScale: 1.0,
      tractorBeamChance: 0.34,
      shotsPerDive: 1,
      continuousDiveThreshold: 4,
    };
  }
  if (s === 2) {
    return {
      stage: s,
      isChallenging: false,
      enemyBulletSpeed: 118,
      maxEnemyBullets: 4,
      maxConcurrentDivers: 3,
      diveIntervalSec: 1.5,
      diveSpeed: 124,
      entrySpeedScale: 1.05,
      tractorBeamChance: 0.36,
      shotsPerDive: 2,
      continuousDiveThreshold: 5,
    };
  }
  if (challenging) {
    return {
      stage: s,
      isChallenging: true,
      enemyBulletSpeed: 0, // Zero enemy firing during Challenging Stages!
      maxEnemyBullets: 0,
      maxConcurrentDivers: 0,
      diveIntervalSec: 99,
      diveSpeed: 132 + Math.min(24, (s - 3) * 3),
      entrySpeedScale: 1.05 + Math.min(0.22, (s - 3) * 0.025),
      tractorBeamChance: 0,
      shotsPerDive: 0,
      continuousDiveThreshold: 0,
    };
  }

  // Stage 4+ full authentic 1981 Galaga intensity!
  const tier = Math.min(12, s - 4);
  return {
    stage: s,
    isChallenging: false,
    enemyBulletSpeed: Math.min(182, 142 + tier * 4.5),
    maxEnemyBullets: Math.min(10, 6 + Math.floor(tier * 0.45)),
    maxConcurrentDivers: Math.min(6, 4 + Math.floor(tier * 0.35)),
    diveIntervalSec: Math.max(0.68, 1.18 - tier * 0.048),
    diveSpeed: Math.min(176, 136 + tier * 4),
    entrySpeedScale: Math.min(1.32, 1.12 + tier * 0.02),
    tractorBeamChance: 0.38,
    shotsPerDive: 2,
    continuousDiveThreshold: Math.min(7, 5 + Math.floor(tier / 3)),
  };
}

/** Authentic 1981 Galaga scoring rules. */
export function getEnemyKillPoints(
  kind: GalagaEnemyKind,
  isDiving: boolean,
  bossEscortCount = 0,
): number {
  if (kind === 'challenging_dragonfly') return 100;
  if (kind === 'bee') return isDiving ? 100 : 50;
  if (kind === 'butterfly') return isDiving ? 160 : 80;
  // Boss Galaga: 150 in formation; 400 solo dive; 800 w/ 1 escort; 1600 w/ 2 escorts!
  if (!isDiving) return 150;
  if (bossEscortCount >= 2) return 1600;
  if (bossEscortCount === 1) return 800;
  return 400;
}

/** Evaluate cubic Bézier position at normalized t in [0..1]. */
export function evalCubicBezier(seg: CubicBezierSegment, tRaw: number, out: Vec2): Vec2 {
  const t = Math.max(0, Math.min(1, tRaw));
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  out.x = a * seg.p0.x + b * seg.p1.x + c * seg.p2.x + d * seg.p3.x;
  out.y = a * seg.p0.y + b * seg.p1.y + c * seg.p2.y + d * seg.p3.y;
  return out;
}

/** Evaluate cubic Bézier derivative (tangent velocity vector) at t in [0..1]. */
export function evalCubicBezierTangent(seg: CubicBezierSegment, tRaw: number, out: Vec2): Vec2 {
  const t = Math.max(0, Math.min(1, tRaw));
  const mt = 1 - t;
  const a = 3 * mt * mt;
  const b = 6 * mt * t;
  const c = 3 * t * t;
  out.x =
    a * (seg.p1.x - seg.p0.x) +
    b * (seg.p2.x - seg.p1.x) +
    c * (seg.p3.x - seg.p2.x);
  out.y =
    a * (seg.p1.y - seg.p0.y) +
    b * (seg.p2.y - seg.p1.y) +
    c * (seg.p3.y - seg.p2.y);
  return out;
}

/** Evaluate a piecewise cubic Bézier path at elapsed `timeSec`, returning position, heading angle (0 = up / -Y), and done flag. */
export function sampleBezierPath(
  segments: readonly CubicBezierSegment[],
  timeSec: number,
  posOut: Vec2,
  tanScratch: Vec2,
): { angleRad: number; finished: boolean } {
  if (segments.length === 0) {
    return { angleRad: 0, finished: true };
  }
  let rem = Math.max(0, timeSec);
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (rem <= seg.durationSec || i === segments.length - 1) {
      const t = seg.durationSec > 0 ? Math.min(1, rem / seg.durationSec) : 1;
      evalCubicBezier(seg, t, posOut);
      evalCubicBezierTangent(seg, t, tanScratch);
      // 0 rad = facing UP (0, -1), +PI/2 = facing RIGHT (+1, 0), PI = facing DOWN (0, +1)
      const angleRad =
        Math.abs(tanScratch.x) + Math.abs(tanScratch.y) > 1e-4
          ? Math.atan2(tanScratch.x, -tanScratch.y)
          : 0;
      return {
        angleRad,
        finished: i === segments.length - 1 && rem >= seg.durationSec,
      };
    }
    rem -= seg.durationSec;
  }
  return { angleRad: 0, finished: true };
}

/**
 * Build the classic 40-enemy 1981 Galaga formation grid (5 rows x up to 10 cols):
 * - Row 0: 4 Boss Galagas (cols 3, 4, 5, 6)
 * - Row 1: 8 Butterflies (cols 1..8)
 * - Row 2: 8 Butterflies (cols 1..8)
 * - Row 3: 10 Bees (cols 0..9)
 * - Row 4: 10 Bees (cols 0..9)
 * Grouped into 5 iconic entry squadrons of 8 enemies each (`5 * 8 = 40`).
 */
export function buildClassicFormationSlots(): readonly FormationSlotSpec[] {
  const colSpacing = 16;
  const rowSpacing = 14;
  const originX = GALAGA_LOGICAL_W * 0.5 - 4.5 * colSpacing; // 40..184 (symmetric inside 224px)
  const originY = 52;

  const rawByRowCol: Array<{ row: number; col: number; kind: GalagaEnemyKind }> = [];
  // Row 0: 4 Bosses
  for (let c = 3; c <= 6; c++) rawByRowCol.push({ row: 0, col: c, kind: 'boss' });
  // Rows 1..2: 16 Butterflies
  for (let r = 1; r <= 2; r++) {
    for (let c = 1; c <= 8; c++) rawByRowCol.push({ row: r, col: c, kind: 'butterfly' });
  }
  // Rows 3..4: 20 Bees
  for (let r = 3; r <= 4; r++) {
    for (let c = 0; c <= 9; c++) rawByRowCol.push({ row: r, col: c, kind: 'bee' });
  }

  // Assign each (row, col) to one of the 5 classic 8-ship entry squadrons:
  // Squad 0 (top dual-stream): 4 inner Bees (row 3..4 cols 4..5) + 4 inner Butterflies (row 1..2 cols 4..5)
  // Squad 1 (lower-left loop): 4 Bosses (row 0 cols 3..6) + 4 left-mid Butterflies (row 1..2 cols 2..3)
  // Squad 2 (lower-right loop): 8 outer/right Butterflies (row 1..2 cols 1,6,7,8)
  // Squad 3 (upper-right sweep): 8 right-side Bees (row 3..4 cols 6..9)
  // Squad 4 (upper-left sweep): 8 left-side Bees (row 3..4 cols 0..3)
  const squadBuckets: Array<Array<{ row: number; col: number; kind: GalagaEnemyKind }>> = [
    [],
    [],
    [],
    [],
    [],
  ];

  for (const item of rawByRowCol) {
    if (item.kind === 'boss') {
      squadBuckets[1].push(item);
    } else if (item.kind === 'butterfly') {
      if (item.col === 4 || item.col === 5) squadBuckets[0].push(item);
      else if (item.col === 2 || item.col === 3) squadBuckets[1].push(item);
      else squadBuckets[2].push(item);
    } else {
      // Bee
      if (item.col === 4 || item.col === 5) squadBuckets[0].push(item);
      else if (item.col >= 6) squadBuckets[3].push(item);
      else squadBuckets[4].push(item);
    }
  }

  const slots: FormationSlotSpec[] = [];
  let slotIndex = 0;
  for (let sq = 0; sq < squadBuckets.length; sq++) {
    const bucket = squadBuckets[sq];
    for (let order = 0; order < bucket.length; order++) {
      const item = bucket[order];
      slots.push({
        slotIndex: slotIndex++,
        row: item.row,
        col: item.col,
        kind: item.kind,
        baseX: originX + item.col * colSpacing,
        baseY: originY + item.row * rowSpacing,
        squadIndex: sq,
        orderInSquad: order,
      });
    }
  }
  return Object.freeze(slots);
}

export const CLASSIC_FORMATION_SLOTS: readonly FormationSlotSpec[] = buildClassicFormationSlots();

/**
 * Build a smooth multi-segment cubic Bézier entry path for an enemy in one of the 5 normal
 * stage entry squadrons, terminating cleanly at its docked formation slot `(targetX, targetY)`.
 */
export function buildWaveEntryPath(
  squadIndex: number,
  orderInSquad: number,
  targetX: number,
  targetY: number,
  speedScale: number,
): readonly CubicBezierSegment[] {
  const s = 1 / Math.max(0.75, speedScale);
  const mirror = squadIndex === 0 ? (orderInSquad % 2 === 0 ? -1 : 1) : 1;

  if (squadIndex === 0) {
    // Classic opening twin stream dropping from top center, looping left/right across mid-screen into center slots
    const cx = GALAGA_LOGICAL_W * 0.5;
    const startX = cx + mirror * 18;
    const midX = cx - mirror * 62;
    const loopX = cx + mirror * 52;
    return [
      {
        p0: { x: startX, y: -16 },
        p1: { x: cx - mirror * 10, y: 74 },
        p2: { x: midX, y: 120 },
        p3: { x: midX, y: 162 },
        durationSec: 0.78 * s,
      },
      {
        p0: { x: midX, y: 162 },
        p1: { x: midX, y: 210 },
        p2: { x: loopX, y: 200 },
        p3: { x: targetX, y: targetY },
        durationSec: 0.86 * s,
      },
    ];
  }

  if (squadIndex === 1) {
    // Iconic lower-left entry sweeping across bottom-mid with a graceful loop up into Boss & inner Butterfly slots
    return [
      {
        p0: { x: -16, y: 210 },
        p1: { x: 64, y: 224 },
        p2: { x: 146, y: 190 },
        p3: { x: 122, y: 138 },
        durationSec: 0.82 * s,
      },
      {
        p0: { x: 122, y: 138 },
        p1: { x: 96, y: 92 },
        p2: { x: 46, y: 126 },
        p3: { x: targetX, y: targetY },
        durationSec: 0.84 * s,
      },
    ];
  }

  if (squadIndex === 2) {
    // Lower-right mirrored loop sweeping up into right & outer Butterfly slots
    return [
      {
        p0: { x: GALAGA_LOGICAL_W + 16, y: 210 },
        p1: { x: GALAGA_LOGICAL_W - 64, y: 224 },
        p2: { x: GALAGA_LOGICAL_W - 146, y: 190 },
        p3: { x: GALAGA_LOGICAL_W - 122, y: 138 },
        durationSec: 0.82 * s,
      },
      {
        p0: { x: GALAGA_LOGICAL_W - 122, y: 138 },
        p1: { x: GALAGA_LOGICAL_W - 96, y: 92 },
        p2: { x: GALAGA_LOGICAL_W - 46, y: 126 },
        p3: { x: targetX, y: targetY },
        durationSec: 0.84 * s,
      },
    ];
  }

  if (squadIndex === 3) {
    // Top-right swooping arc looping beneath the right wing into right Bees
    return [
      {
        p0: { x: GALAGA_LOGICAL_W - 46, y: -16 },
        p1: { x: GALAGA_LOGICAL_W - 18, y: 88 },
        p2: { x: 118, y: 132 },
        p3: { x: 176, y: 176 },
        durationSec: 0.78 * s,
      },
      {
        p0: { x: 176, y: 176 },
        p1: { x: 212, y: 204 },
        p2: { x: 208, y: 124 },
        p3: { x: targetX, y: targetY },
        durationSec: 0.82 * s,
      },
    ];
  }

  // Squad 4: Top-left mirrored swooping arc into left Bees
  return [
    {
      p0: { x: 46, y: -16 },
      p1: { x: 18, y: 88 },
      p2: { x: 106, y: 132 },
      p3: { x: 48, y: 176 },
      durationSec: 0.78 * s,
    },
    {
      p0: { x: 48, y: 176 },
      p1: { x: 12, y: 204 },
      p2: { x: 16, y: 124 },
      p3: { x: targetX, y: targetY },
      durationSec: 0.82 * s,
    },
  ];
}

/**
 * Build the 5 choreographed 8-enemy flight paths for Challenging Stages (Stages 3, 7, 11, ...).
 * Every wave gracefully traverses the screen and exits offscreen cleanly without stopping or shooting!
 */
export function buildChallengingWavePath(
  waveIndex: number,
  orderInWave: number,
  stageCycle: number,
  speedScale: number,
): readonly CubicBezierSegment[] {
  const s = 1 / Math.max(0.8, speedScale);
  const flip = (waveIndex + stageCycle) % 2 === 1 ? -1 : 1;
  const cx = GALAGA_LOGICAL_W * 0.5;
  const mapX = (dx: number): number => cx + dx * flip;
  const splitSign = orderInWave % 2 === 0 ? -1 : 1;

  if (waveIndex === 0) {
    // Wave 1: Classic sweeping S-arc from upper-left to bottom-center loop and out upper-right
    return [
      {
        p0: { x: mapX(-124), y: 58 },
        p1: { x: mapX(-30), y: 40 },
        p2: { x: mapX(58), y: 104 },
        p3: { x: mapX(38), y: 168 },
        durationSec: 1.05 * s,
      },
      {
        p0: { x: mapX(38), y: 168 },
        p1: { x: mapX(18), y: 220 },
        p2: { x: mapX(-64), y: 196 },
        p3: { x: mapX(-26), y: 120 },
        durationSec: 1.0 * s,
      },
      {
        p0: { x: mapX(-26), y: 120 },
        p1: { x: mapX(12), y: 52 },
        p2: { x: mapX(84), y: 46 },
        p3: { x: mapX(132), y: 18 },
        durationSec: 0.85 * s,
      },
    ];
  }

  if (waveIndex === 1) {
    // Wave 2: Twin diving ribbons from top-center splitting symmetrically into twin loops & exiting sides
    const sx = splitSign;
    return [
      {
        p0: { x: cx + sx * 16, y: -16 },
        p1: { x: cx + sx * 12, y: 78 },
        p2: { x: cx + sx * 86, y: 122 },
        p3: { x: cx + sx * 68, y: 184 },
        durationSec: 1.05 * s,
      },
      {
        p0: { x: cx + sx * 68, y: 184 },
        p1: { x: cx + sx * 50, y: 230 },
        p2: { x: cx - sx * 36, y: 190 },
        p3: { x: cx - sx * 128, y: 92 },
        durationSec: 1.25 * s,
      },
    ];
  }

  if (waveIndex === 2) {
    // Wave 3: Low cross-screen figure-8 corkscrew from bottom flank up and out top!
    return [
      {
        p0: { x: mapX(-124), y: 196 },
        p1: { x: mapX(-40), y: 214 },
        p2: { x: mapX(68), y: 180 },
        p3: { x: mapX(54), y: 122 },
        durationSec: 1.05 * s,
      },
      {
        p0: { x: mapX(54), y: 122 },
        p1: { x: mapX(40), y: 62 },
        p2: { x: mapX(-68), y: 90 },
        p3: { x: mapX(-54), y: 152 },
        durationSec: 1.05 * s,
      },
      {
        p0: { x: mapX(-54), y: 152 },
        p1: { x: mapX(-38), y: 204 },
        p2: { x: mapX(30), y: 96 },
        p3: { x: mapX(64), y: -22 },
        durationSec: 1.05 * s,
      },
    ];
  }

  if (waveIndex === 3) {
    // Wave 4: High-to-low diamond showcase sweep across center
    return [
      {
        p0: { x: mapX(126), y: 36 },
        p1: { x: mapX(44), y: 24 },
        p2: { x: mapX(-76), y: 112 },
        p3: { x: mapX(-64), y: 176 },
        durationSec: 1.1 * s,
      },
      {
        p0: { x: mapX(-64), y: 176 },
        p1: { x: mapX(-50), y: 224 },
        p2: { x: mapX(68), y: 218 },
        p3: { x: mapX(132), y: 118 },
        durationSec: 1.15 * s,
      },
    ];
  }

  // Wave 5: Grand finale twin-crossing starburst from top corners
  const sx = splitSign;
  return [
    {
      p0: { x: cx + sx * 96, y: -18 },
      p1: { x: cx + sx * 54, y: 96 },
      p2: { x: cx - sx * 68, y: 132 },
      p3: { x: cx - sx * 48, y: 186 },
      durationSec: 1.1 * s,
    },
    {
      p0: { x: cx - sx * 48, y: 186 },
      p1: { x: cx - sx * 24, y: 228 },
      p2: { x: cx + sx * 76, y: 174 },
      p3: { x: cx + sx * 130, y: 66 },
      durationSec: 1.15 * s,
    },
  ];
}

/** Compute authentic Galaga stage pennant breakdown (50, 30, 20, 10, 5, 1). */
export function decomposeStageFlags(stage: number): Array<50 | 30 | 20 | 10 | 5 | 1> {
  let rem = Math.max(1, Math.min(255, Math.floor(stage)));
  const flags: Array<50 | 30 | 20 | 10 | 5 | 1> = [];
  for (const denom of [50, 30, 20, 10, 5, 1] as const) {
    while (rem >= denom && flags.length < 10) {
      flags.push(denom);
      rem -= denom;
    }
  }
  return flags;
}
