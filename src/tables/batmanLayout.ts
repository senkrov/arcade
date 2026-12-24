import rawBatmanSpec from './batman_layout.json';
import type { RampPoint, Vec2 } from '../config/tableLayout';
import {
  buildEllipticalArchPoints,
  sampleCatmullRomRamp,
} from '../physics/core/SplineTransport';

export type BatmanRampValueId =
  | '1_MILLION'
  | 'SUPER_TURBOS'
  | 'FAST_MONEY'
  | 'MILLION_PLUS'
  | 'MAX_MULTIPLIER'
  | 'INSTANT_2_BALL';

export const BATMAN_RAMP_VALUE_ORDER: readonly BatmanRampValueId[] = [
  '1_MILLION',
  'SUPER_TURBOS',
  'FAST_MONEY',
  'MILLION_PLUS',
  'MAX_MULTIPLIER',
  'INSTANT_2_BALL',
];

export const BATMAN_TABLE = {
  ...rawBatmanSpec,
  tiltRad: (rawBatmanSpec.tiltDeg * Math.PI) / 180,
};

export type BatmanTableSpec = typeof BATMAN_TABLE;

export function buildBatmanTopArchPoints(): Vec2[] {
  return buildEllipticalArchPoints(BATMAN_TABLE.topArch, 'left_to_right');
}

export function sampleSplinePoints(
  controlPoints: readonly RampPoint[],
  samplesPerSegment = 10,
): RampPoint[] {
  return sampleCatmullRomRamp(controlPoints, samplesPerSegment, 'exact_control_point');
}
