/**
 * Shared 2.5D Pinball Physics Preset ("3D Pinball: Space Cadet" calibration).
 * Designed to be imported by Machine #1 now and inherited out-of-the-box by Machine #2 (Batman).
 */

export interface SurfaceMaterialConfig {
  restitution: number;
  friction: number;
}

export interface KickerSurfaceConfig extends SurfaceMaterialConfig {
  /** Fixed outward kick speed (m/s) applied on impact rather than purely multiplicative bounce */
  kickSpeed: number;
  /** Minimum bounded angular deflection jitter (degrees) to break mirror loops */
  jitterDegMin: number;
  /** Maximum bounded angular deflection jitter (degrees) */
  jitterDegMax: number;
  /** Bounded fractional impulse variance (e.g. 0.04 = +/-4%) */
  impulseVariance: number;
  /** Consecutive rapid-hit window (seconds) within which decay applies */
  rapidDecayWindowSec: number;
  /** Multiplicative decay factor per rapid consecutive hit */
  rapidDecayFactor: number;
  /** Minimum multiplier floor under rapid consecutive hits */
  rapidDecayFloor: number;
}

export interface PinballPhysicsPreset {
  name: string;
  substeps: {
    hz: number;
    fixedDt: number;
    ccdEnabled: boolean;
  };
  gravity: {
    /** Effective sloped-deck acceleration along +y (m/s^2); ~1.5-1.9s top-to-flipper free roll */
    playfieldY: number;
    /** Subtle rolling linear drag (1/s) on waxed wooden deck */
    rollingLinearDamping: number;
    angularDamping: number;
    /** Vertical drop gravity (m/s^2) when ball falls off elevated ramp back to deck */
    verticalDropZ: number;
  };
  velocityCap: {
    maxBallSpeed: number;
    maxBumperExitSpeed: number;
  };
  ball: {
    density: number;
    /** Combined via Multiply rule with each surface class so every surface has exact properties */
    baseRestitution: number;
    baseFriction: number;
  };
  surfaceMaterials: {
    /** Outer arch, shooter lane, elevated ramp walls, inlane rails, guide islands, lane dividers */
    guideRail: SurfaceMaterialConfig;
    /** Rubberized posts, side deflectors, passive slingshot edges */
    rubberPost: SurfaceMaterialConfig;
    /** Drop targets & standup targets */
    target: SurfaceMaterialConfig;
    /** Stationary / held flipper rubber (low restitution for smooth trapping & cradling) */
    flipper: SurfaceMaterialConfig;
    /** Mushroom pop bumpers (fixed punchy outward impulse + bounded micro-jitter) */
    popBumper: KickerSurfaceConfig;
    /** Active slingshot kicker faces */
    slingshotActive: KickerSurfaceConfig;
  };
  flipperKinematics: {
    /** Upward angular speed (rad/s): ~49ms for 55 deg full sweep (inside 45-60ms target) */
    upAngularSpeed: number;
    /** Softer downward return speed (rad/s): ~89ms full return (inside 80-100ms target) */
    downAngularSpeed: number;
    /** Aimed shot speed at flipper base (m/s) */
    baseShotSpeed: number;
    /** Additional aimed shot speed scaling linearly to flipper tip (m/s) */
    tipShotSpeedGain: number;
    /** Fraction of ball tangential motion along blade preserved for aimed early/mid/late timing */
    tangentialCarry: number;
  };
  plungerCurve: {
    maxChargeTimeSec: number;
    minLaunchSpeed: number;
    maxLaunchSpeed: number;
    curveExponent: number;
    /** Subtle realism variance (+/-0.8%, never erratic) */
    realismVariance: number;
  };
}

/**
 * Calibrated for classic "3D Pinball: Space Cadet" weight, tempo, control, and survival feel:
 * - Fixed 240 Hz CCD stepping (4 substeps per 60fps frame)
 * - Free-roll from top arch to flippers (~0.91 m) takes ~1.62 seconds
 * - Low-restitution, near-zero-friction guide rails & 72-segment top arch for butter-smooth glides
 * - Crisp ~49ms flipper snap with effortless low-bounce cradling and aimed left/center/right shots
 */
export const SPACE_CADET_PHYSICS_PRESET: PinballPhysicsPreset = {
  name: 'space_cadet_classic_v1',
  substeps: {
    hz: 240,
    fixedDt: 1 / 240,
    ccdEnabled: true,
  },
  gravity: {
    playfieldY: 0.74,
    rollingLinearDamping: 0.1,
    angularDamping: 0.35,
    verticalDropZ: 9.81,
  },
  velocityCap: {
    maxBallSpeed: 3.35,
    maxBumperExitSpeed: 1.9,
  },
  ball: {
    density: 7.8,
    baseRestitution: 1.0,
    baseFriction: 1.0,
  },
  surfaceMaterials: {
    guideRail: {
      restitution: 0.18,
      friction: 0.015,
    },
    rubberPost: {
      restitution: 0.7,
      friction: 0.06,
    },
    target: {
      restitution: 0.56,
      friction: 0.06,
    },
    flipper: {
      restitution: 0.22,
      friction: 0.22,
    },
    popBumper: {
      restitution: 0.72,
      friction: 0.03,
      kickSpeed: 1.38,
      jitterDegMin: 2.5,
      jitterDegMax: 4.5,
      impulseVariance: 0.04,
      rapidDecayWindowSec: 0.15,
      rapidDecayFactor: 0.9,
      rapidDecayFloor: 0.74,
    },
    slingshotActive: {
      restitution: 0.7,
      friction: 0.05,
      kickSpeed: 1.44,
      jitterDegMin: 2.5,
      jitterDegMax: 4.5,
      impulseVariance: 0.04,
      rapidDecayWindowSec: 0.15,
      rapidDecayFactor: 0.9,
      rapidDecayFloor: 0.74,
    },
  },
  flipperKinematics: {
    upAngularSpeed: 19.5,
    downAngularSpeed: 10.8,
    baseShotSpeed: 0.98,
    tipShotSpeedGain: 1.72,
    tangentialCarry: 0.3,
  },
  plungerCurve: {
    maxChargeTimeSec: 1.1,
    minLaunchSpeed: 0.28,
    maxLaunchSpeed: 1.41,
    curveExponent: 0.85,
    realismVariance: 0.008,
  },
};

/**
 * Computes realistic analog spring-plunger launch speed (m/s) from normalized [0..1] charge:
 * - Below 50% pull (`charge < 0.50`, `< 0.55s`), scales from `minLaunchSpeed` (`0.28 m/s`) up to
 *   the arch-crest threshold (`1.185 m/s`), so underpowered pulls climb partway up the shooter
 *   ramp, stall under gravity, roll back down, and bounce off the plunger tip to be shot again.
 * - Above 50% pull (`charge >= 0.50`), follows the precision skill-shot slope (`1.185 .. 1.41 m/s`)
 *   so players can aim cleanly across all top rollover skill-shot lanes up to full power.
 */
export function computePlungerLaunchSpeed(
  charge: number,
  curve: PinballPhysicsPreset['plungerCurve'],
): number {
  const c = Math.max(0, Math.min(1, charge));
  const crestCharge = 0.5;
  const crestSpeed = 1.302; // Minimum speed from pulled plunger (y ~ 0.49) to crest top arch (y ~ -0.53)
  const skillCharge = 0.8;
  const skillStartSpeed = 0.96 + (curve.maxLaunchSpeed - 0.96) * skillCharge; // 1.320 m/s
  if (c < crestCharge) {
    const t = c / crestCharge;
    return (
      curve.minLaunchSpeed +
      (crestSpeed - curve.minLaunchSpeed) * Math.pow(t, curve.curveExponent)
    );
  }
  if (c < skillCharge) {
    const t = (c - crestCharge) / (skillCharge - crestCharge);
    return crestSpeed + (skillStartSpeed - crestSpeed) * t;
  }
  return (
    skillStartSpeed +
    (curve.maxLaunchSpeed - skillStartSpeed) * ((c - skillCharge) / (1 - skillCharge))
  );
}
