export interface Vec2 {
  x: number;
  y: number;
}

export interface RampPoint {
  x: number;
  y: number;
  height: number;
}

export interface ArchSpec {
  centerX: number;
  centerY: number;
  rx: number;
  ry: number;
  segments: number;
}

export type ArchTraversalMode = 'right_to_left' | 'left_to_right';
export type CatmullEndpointMode = 'evaluate_t1' | 'exact_control_point';

export interface RampSplineProjection {
  height: number;
  dist: number;
  progress: number;
  slope: number;
  tx: number;
  ty: number;
}

export interface RampEntryFlare {
  samples: number;
  maxFlare: number;
}

/**
 * Evaluate standard uniform Catmull-Rom scalar spline at `t` in `[0..1]`.
 */
export function catmullRomScalar(
  v0: number,
  v1: number,
  v2: number,
  v3: number,
  t: number,
): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * v1 +
      (-v0 + v2) * t +
      (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
      (-v0 + 3 * v1 - 3 * v2 + v3) * t3)
  );
}

/**
 * Sample a 2.5D Catmull-Rom ramp centerline (`x`, `y`, clamped non-negative `height`).
 * - `'exact_control_point'` (default): samples `s = 0..samplesPerSegment-1` per segment and appends
 *   an exact copy of `controlPoints[n - 1]`.
 * - `'evaluate_t1'`: evaluates `catmullRomScalar` at `t = 1` on the final segment (exact parity with
 *   `blender_scripts/common.py` / `sampleRampCenterline`).
 */
export function sampleCatmullRomRamp(
  controlPoints: readonly RampPoint[],
  samplesPerSegment: number,
  endpointMode: CatmullEndpointMode = 'exact_control_point',
): RampPoint[] {
  const n = controlPoints.length;
  if (n === 0) return [];
  if (n === 1) return [{ ...controlPoints[0] }];

  const result: RampPoint[] = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = controlPoints[Math.max(0, i - 1)];
    const p1 = controlPoints[i];
    const p2 = controlPoints[i + 1];
    const p3 = controlPoints[Math.min(n - 1, i + 2)];

    const steps =
      endpointMode === 'evaluate_t1' && i === n - 2 ? samplesPerSegment + 1 : samplesPerSegment;
    for (let s = 0; s < steps; s++) {
      const t = s / samplesPerSegment;
      result.push({
        x: catmullRomScalar(p0.x, p1.x, p2.x, p3.x, t),
        y: catmullRomScalar(p0.y, p1.y, p2.y, p3.y, t),
        height: Math.max(0, catmullRomScalar(p0.height, p1.height, p2.height, p3.height, t)),
      });
    }
  }

  if (endpointMode === 'exact_control_point') {
    result.push({ ...controlPoints[n - 1] });
  }

  return result;
}

/**
 * Generate a high-segment elliptical top arch or ramp cowl polyline:
 * - `'right_to_left'` (default): sweeps `a = 0..PI` with `(centerX + rx*cos(a), centerY - ry*sin(a))`
 * - `'left_to_right'`: sweeps `theta = PI..2*PI` with `(centerX + cos(theta)*rx, centerY + sin(theta)*ry)`
 */
export function buildEllipticalArchPoints(
  arch: ArchSpec,
  mode: ArchTraversalMode = 'right_to_left',
): Vec2[] {
  const { centerX, centerY, rx, ry, segments } = arch;
  const pts: Vec2[] = [];
  if (mode === 'left_to_right') {
    for (let i = 0; i <= segments; i++) {
      const theta = Math.PI + (i / segments) * Math.PI;
      pts.push({
        x: centerX + Math.cos(theta) * rx,
        y: centerY + Math.sin(theta) * ry,
      });
    }
    return pts;
  }

  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI;
    pts.push({
      x: centerX + rx * Math.cos(a),
      y: centerY - ry * Math.sin(a),
    });
  }
  return pts;
}

/**
 * Project a 2D ball position `(x, y)` onto a sampled 2.5D ramp polyline, returning interpolated
 * deck height, lateral distance, normalized `[0..1]` progress, local incline `slope` (`dh/ds`),
 * and forward unit tangent `(tx, ty)`.
 */
export function projectPointOntoRampSpline(
  x: number,
  y: number,
  samples: readonly RampPoint[],
): RampSplineProjection {
  let bestDistSq = Infinity;
  let bestIdx = 0;
  let bestT = 0;

  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby || 1e-8;
    const t = Math.max(0, Math.min(1, ((x - a.x) * abx + (y - a.y) * aby) / lenSq));
    const px = a.x + abx * t;
    const py = a.y + aby * t;
    const dSq = (x - px) * (x - px) + (y - py) * (y - py);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestIdx = i;
      bestT = t;
    }
  }

  const a = samples[bestIdx];
  const b = samples[bestIdx + 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const segLen = Math.hypot(dx, dy) || 1;
  const height = a.height + (b.height - a.height) * bestT;
  const progress = (bestIdx + bestT) / (samples.length - 1);
  const slope = (b.height - a.height) / segLen;
  return {
    height,
    progress,
    dist: Math.sqrt(bestDistSq),
    tx: dx / segLen,
    ty: dy / segLen,
    slope,
  };
}

/**
 * Offset a sampled 2.5D ramp centerline outward by `halfWidth` (plus optional linear entry mouth flare)
 * to generate matching left and right physical side-rail polylines.
 */
export function buildOffsetRampRails(
  centerline: readonly RampPoint[],
  halfWidth: number,
  entryFlare?: RampEntryFlare,
): { leftRail: Vec2[]; rightRail: Vec2[] } {
  const leftRail: Vec2[] = [];
  const rightRail: Vec2[] = [];

  for (let i = 0; i < centerline.length; i++) {
    const prev = centerline[Math.max(0, i - 1)];
    const next = centerline[Math.min(centerline.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const ty = next.y - prev.y;
    const len = Math.hypot(tx, ty) || 1;
    const nx = -ty / len;
    const ny = tx / len;

    const flare =
      entryFlare && i < entryFlare.samples
        ? entryFlare.maxFlare * (1 - i / entryFlare.samples)
        : 0;
    const offset = halfWidth + flare;

    leftRail.push({ x: centerline[i].x + nx * offset, y: centerline[i].y + ny * offset });
    rightRail.push({ x: centerline[i].x - nx * offset, y: centerline[i].y - ny * offset });
  }

  return { leftRail, rightRail };
}

/**
 * Linearly interpolate `(x, y, height)` along a pre-sampled wireform or return spline for `progress01` in `[0..1]`.
 */
export function interpolateRampSample(
  samples: readonly RampPoint[],
  progress01: number,
): RampPoint {
  const t = Math.max(0, Math.min(1, progress01));
  const exactIdx = t * (samples.length - 1);
  const i0 = Math.floor(exactIdx);
  const i1 = Math.min(samples.length - 1, i0 + 1);
  const frac = exactIdx - i0;
  const p0 = samples[i0];
  const p1 = samples[i1];
  return {
    x: p0.x + (p1.x - p0.x) * frac,
    y: p0.y + (p1.y - p0.y) * frac,
    height: p0.height + (p1.height - p0.height) * frac,
  };
}
