import {
  buildEllipticalArchPoints,
  sampleCatmullRomRamp,
} from '../physics/core/SplineTransport';
import { SPACE_CADET_PHYSICS_PRESET } from '../physics/physicsPreset';
import spec from './tableSpec.json';

export interface Vec2 {
  x: number;
  y: number;
}

export type BumperGroup = 'attack' | 'launch';
export type PlayfieldLayerName = 'playfield' | 'ramp' | 'launch_deck';

export interface BumperDef {
  id: string;
  group: BumperGroup;
  layer: PlayfieldLayerName;
  x: number;
  y: number;
  radius: number;
  points: number;
  impulseSpeed: number;
  color: number;
  emissive: number;
  isSatellite?: boolean;
}

export interface SlingshotDef {
  id: string;
  side: 'left' | 'right';
  vertices: [Vec2, Vec2, Vec2];
  kickNormal: Vec2;
  kickSpeed: number;
  points: number;
  color: number;
  emissive: number;
}

export interface KickbackDef {
  id: string;
  side: 'left' | 'right';
  x: number;
  y: number;
  radius: number;
  holdSec: number;
  kickSpeed: number;
  gateStart: Vec2;
  gateEnd: Vec2;
}

export interface WormholeDef {
  id: string;
  colorName: 'red' | 'green' | 'yellow';
  x: number;
  y: number;
  radius: number;
  ejectDir: Vec2;
  arrowPos: Vec2;
  ejectSpeed: number;
  holdSec: number;
  color: number;
  emissive: number;
}

export interface SideCheekDef {
  id: string;
  vertices: Vec2[];
  restitution: number;
  color: number;
}

export interface DropTargetDef {
  id: string;
  bankId: string;
  x: number;
  y: number;
  width: number;
  thickness: number;
  angle: number;
  points: number;
  color: number;
  emissive: number;
}

export interface DropTargetBankDef {
  id: string;
  clearBonus: number;
  resetDelaySec: number;
  targets: DropTargetDef[];
}

export type StandupBankId =
  | 'hazard_left'
  | 'hazard_right'
  | 'fuel_spot'
  | 'mission_spot'
  | 'wormhole';

export interface StandupTargetDef {
  id: string;
  bank: StandupBankId;
  x: number;
  y: number;
  width: number;
  thickness: number;
  angle: number;
  points: number;
  color: number;
  emissive: number;
}

export interface SpinnerDef {
  id: string;
  x: number;
  y: number;
  width: number;
  angle: number;
  basePointsPerHalfRev: number;
  upgradedPointsPerHalfRev: number;
  velocityBonusFactor: number;
  spinGain: number;
  damping: number;
  color: number;
}

export type RolloverGroup = 'top' | 'launch' | 'fuel' | 'warp' | 'inlane' | 'bonus' | 'outlane';

export interface RolloverLaneDef {
  id: string;
  group: RolloverGroup;
  layer: PlayfieldLayerName;
  x: number;
  y: number;
  radius: number;
  points: number;
  skillShotPoints?: number;
  color: number;
  emissive: number;
}

export interface RampPoint {
  x: number;
  y: number;
  height: number;
}

/**
 * Single source of truth for Machine #1 (Authentic 3D Pinball: Space Cadet) geometry,
 * loaded from src/config/tableSpec.json and shared 1:1 with Blender scripts.
 */
export const TABLE = {
  ...spec,
  tiltRad: (spec.tiltDeg * Math.PI) / 180,
  fixedDt: SPACE_CADET_PHYSICS_PRESET.substeps.fixedDt,
  plunger: {
    ...spec.plunger,
    ...SPACE_CADET_PHYSICS_PRESET.plungerCurve,
  },
  kickbacks: spec.kickbacks as KickbackDef[],
  wormholes: spec.wormholes as WormholeDef[],
  rolloverLanes: spec.rolloverLanes as RolloverLaneDef[],
  bumpers: spec.bumpers as BumperDef[],
  slingshots: spec.slingshots as SlingshotDef[],
  sideCheeks: spec.sideCheeks as SideCheekDef[],
  dropTargetBanks: spec.dropTargetBanks as DropTargetBankDef[],
  standupTargets: spec.standupTargets as StandupTargetDef[],
  spinners: spec.spinners as SpinnerDef[],
  leftRamp: {
    ...spec.leftRamp,
    controlPoints: spec.leftRamp.controlPoints as RampPoint[],
  },
};

/**
 * Sample a smooth Catmull-Rom spline along the elevated purple Launch Ramp control points.
 * Mirrored identically in blender_scripts/common.py for exact 1:1 visual/collider match.
 */
export function sampleRampCenterline(
  samplesPerSegment = TABLE.leftRamp.samplesPerSegment,
): RampPoint[] {
  return sampleCatmullRomRamp(TABLE.leftRamp.controlPoints, samplesPerSegment, 'evaluate_t1');
}

/**
 * Generate the smooth high-segment outer top arch polyline (right -> top -> left).
 */
export function buildTopArchPoints(): Vec2[] {
  return buildEllipticalArchPoints(TABLE.topArch, 'right_to_left');
}
