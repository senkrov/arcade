/**
 * Score-driven difficulty scaling for Machine #1 (Space Cadet).
 *
 * Design goals:
 * - Zero free handouts at any score (no free launch ball save, disarmed starting kickbacks,
 *   capped extra balls, short hit-limited center post).
 * - Smooth, palpable escalation as score rises from 0 to 5M+ (with safe asymptotic creep
 *   beyond 5M so 240 Hz CCD physics remains 100% tunnel-free and playable):
 *   - Faster playfield slope (higher gravity)
 *   - Punchier, wilder pop bumpers & slingshots (higher kick speed, wider deflection jitter,
 *     less upward babysitting on lower slingshots so outlanes are genuinely dangerous)
 *   - Slightly livelier flipper rubber (tighter live-catch / cradling control)
 *   - Faster fuel burn, buff decay, and reflex windows
 *   - Shrinking (and eventually disabled) Center Post & Wormhole Replay shields
 */

export interface SpaceCadetDifficultyProfile {
  /** Discrete tier index 0..5 */
  level: number;
  /** Short HUD / callout tier label */
  label: string;
  /** Normalized [0..1] base progression across 0 -> 5M (clamped to 1.0 at 5M) */
  intensity: number;
  /** Playfield Y gravity multiplier (1.00 -> 1.60 at 5M, asymptotic cap 1.70) */
  gravityScale: number;
  /** Pop bumper & slingshot kick speed multiplier (1.00 -> 1.34 at 5M, cap 1.40) */
  kickerSpeedScale: number;
  /** Max ball & bumper exit velocity cap multiplier (1.00 -> 1.30 at 5M, cap 1.36) */
  velocityCapScale: number;
  /** Additional angular jitter (degrees) added to bumper/slingshot deflection (0 -> +3.5 deg) */
  kickerJitterBonusDeg: number;
  /** Lower slingshot minimum upward velocity clamp (-0.68 -> -0.26; closer to 0 = real outlane threat) */
  slingshotUpwardSafetyVy: number;
  /** Flipper rubber restitution (0.22 at score 0 -> 0.34 at Overdrive) */
  flipperRestitution: number;
  /** Retractable Center Post duration in seconds (12s -> 4s; 0 = disabled at Overdrive) */
  centerPostDurationSec: number;
  /** Max ball impacts the Center Post absorbs before retracting immediately (2 -> 1 -> 0) */
  centerPostMaxHits: number;
  /** Earned Wormhole Replay Save duration in seconds (10s -> 6s; 0 = disabled at Level 3+) */
  wormholeReplayDurationSec: number;
  /** Seconds per fuel bar (6 bars total): 12s -> 6s */
  fuelSegmentSec: number;
  /** Feature/multiplier/hyperspace/booster/medal tier decay duration: 45s -> 18s */
  buffDecaySec: number;
  /** Launch & Hyperspace Reflex Shot window: 4.5s -> 2.5s */
  reflexWindowSec: number;
  /** Tilt bob recovery rate per second (0.32 -> 0.20; slower recovery = stricter nudging) */
  tiltDecayPerSec: number;
}

export interface SpaceCadetDifficultyTierDef {
  readonly level: number;
  readonly minScore: number;
  readonly label: string;
  readonly centerPostDurationSec: number;
  readonly centerPostMaxHits: number;
  readonly wormholeReplayDurationSec: number;
}

export const SPACE_CADET_DIFFICULTY_TIERS: readonly SpaceCadetDifficultyTierDef[] = [
  {
    level: 0,
    minScore: 0,
    label: 'STANDARD',
    centerPostDurationSec: 8.0,
    centerPostMaxHits: 1,
    wormholeReplayDurationSec: 6.0,
  },
  {
    level: 1,
    minScore: 150_000,
    label: 'WARP 2',
    centerPostDurationSec: 6.0,
    centerPostMaxHits: 1,
    wormholeReplayDurationSec: 4.0,
  },
  {
    level: 2,
    minScore: 400_000,
    label: 'WARP 3',
    centerPostDurationSec: 4.0,
    centerPostMaxHits: 1,
    wormholeReplayDurationSec: 0,
  },
  {
    level: 3,
    minScore: 1_000_000,
    label: 'WARP 4',
    centerPostDurationSec: 0,
    centerPostMaxHits: 0,
    wormholeReplayDurationSec: 0,
  },
  {
    level: 4,
    minScore: 2_000_000,
    label: 'WARP 5',
    centerPostDurationSec: 0,
    centerPostMaxHits: 0,
    wormholeReplayDurationSec: 0,
  },
  {
    level: 5,
    minScore: 3_500_000,
    label: 'OVERDRIVE',
    centerPostDurationSec: 0,
    centerPostMaxHits: 0,
    wormholeReplayDurationSec: 0,
  },
] as const;

export const SPACE_CADET_MAX_EXTRA_BALLS_BANKED = 1;
export const SPACE_CADET_MAX_EXTRA_BALLS_PER_GAME = 1;
export const SPACE_CADET_EXTRA_BALL_OVERFLOW_BONUS = 50_000;
export const SPACE_CADET_CENTER_POST_DISABLED_BONUS = 50_000;
export const SPACE_CADET_WORMHOLE_REPLAY_DISABLED_BONUS = 25_000;
export const SPACE_CADET_MAX_BONUS_POOL = 250_000;
export const SPACE_CADET_MAX_JACKPOT_POOL = 500_000;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Piecewise-linear normalized progression across the 6 score tiers so intensity rises
 * noticeably early (50K / 150K / 400K) and ramps hard up to 3.5M, plus a bounded
 * asymptotic tail beyond 3.5M that stays safely inside 240 Hz CCD bounds.
 */
function computeScoreIntensity(safeScore: number): { intensity: number; overdriveTail: number } {
  const anchors: readonly [number, number][] = [
    [0, 0.0],
    [50_000, 0.14],
    [150_000, 0.28],
    [400_000, 0.48],
    [1_000_000, 0.68],
    [2_000_000, 0.85],
    [3_500_000, 1.0],
  ];

  for (let i = 1; i < anchors.length; i++) {
    const [s0, v0] = anchors[i - 1];
    const [s1, v1] = anchors[i];
    if (safeScore <= s1) {
      const frac = s1 > s0 ? (safeScore - s0) / (s1 - s0) : 0;
      return { intensity: lerp(v0, v1, frac), overdriveTail: 0 };
    }
  }

  // Asymptotic tail beyond 3,500,000 -> approaches 1.0 smoothly without ever destabilizing physics
  const excess = safeScore - 3_500_000;
  const overdriveTail = 1 - Math.exp(-excess / 4_000_000);
  return { intensity: 1.0, overdriveTail };
}

export function computeSpaceCadetDifficulty(score: number): SpaceCadetDifficultyProfile {
  const safeScore = Number.isFinite(score) ? Math.max(0, score) : 0;

  let tier = SPACE_CADET_DIFFICULTY_TIERS[0];
  for (let i = SPACE_CADET_DIFFICULTY_TIERS.length - 1; i >= 0; i--) {
    if (safeScore >= SPACE_CADET_DIFFICULTY_TIERS[i].minScore) {
      tier = SPACE_CADET_DIFFICULTY_TIERS[i];
      break;
    }
  }

  const { intensity, overdriveTail } = computeScoreIntensity(safeScore);

  const gravityScale = lerp(1.0, 1.72, intensity) + 0.1 * overdriveTail;
  const kickerSpeedScale = lerp(1.0, 1.38, intensity) + 0.06 * overdriveTail;
  const velocityCapScale = lerp(1.0, 1.32, intensity) + 0.06 * overdriveTail;
  const kickerJitterBonusDeg = lerp(0.0, 3.6, intensity) + 0.5 * overdriveTail;
  const slingshotUpwardSafetyVy = lerp(-0.68, -0.22, intensity);
  const flipperRestitution = lerp(0.22, 0.36, intensity);
  const fuelSegmentSec = lerp(12.0, 6.0, intensity);
  const buffDecaySec = lerp(45.0, 16.0, intensity);
  const reflexWindowSec = lerp(4.5, 2.4, intensity);
  const tiltDecayPerSec = lerp(0.32, 0.18, intensity);

  return {
    level: tier.level,
    label: tier.label,
    intensity,
    gravityScale,
    kickerSpeedScale,
    velocityCapScale,
    kickerJitterBonusDeg,
    slingshotUpwardSafetyVy,
    flipperRestitution,
    centerPostDurationSec: tier.centerPostDurationSec,
    centerPostMaxHits: tier.centerPostMaxHits,
    wormholeReplayDurationSec: tier.wormholeReplayDurationSec,
    fuelSegmentSec,
    buffDecaySec,
    reflexWindowSec,
    tiltDecayPerSec,
  };
}
