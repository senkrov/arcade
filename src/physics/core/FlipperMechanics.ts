import RAPIER from '@dimforge/rapier2d-compat';
import type { SurfaceMaterialConfig } from '../physicsPreset';
import { applySurfaceMaterial, type BallBaseMaterialScale } from './ColliderPrimitives';

export interface FlipperGeometryDef {
  pivotX: number;
  pivotY: number;
  length: number;
  baseRadius: number;
  tipRadius: number;
  restAngle: number;
  activeAngle: number;
}

export interface FlipperShotDef {
  pivotX: number;
  pivotY: number;
  length: number;
  tipRadius: number;
  activeAngle: number;
}

export interface FlipperSweepKinematics {
  upAngularSpeed: number;
  downAngularSpeed: number;
}

export interface FlipperShotKinematics {
  baseShotSpeed: number;
  tipShotSpeedGain: number;
  tangentialCarry: number;
}

export interface FlipperAimFan {
  baseBiasRad: number;
  armSlopeRad: number;
}

/** Classic Space Cadet blade aiming fan (tighter center-to-orbit spread). */
export const SPACE_CADET_AIM_FAN: Readonly<FlipperAimFan> = {
  baseBiasRad: 0.24,
  armSlopeRad: 0.34,
};

/** Data East / Williams wide-body aiming fan (early cross-table -> late center ramp). */
export const BATMAN_AIM_FAN: Readonly<FlipperAimFan> = {
  baseBiasRad: 0.32,
  armSlopeRad: 0.68,
};

/**
 * Build a smooth rounded-trapezoid convex hull for a flipper bat in local space:
 * - Base semicircle centered at `(0, 0)` with `baseRadius`
 * - Tip semicircle centered at `(dir * length, 0)` with `tipRadius`
 */
export function buildFlipperHullPoints(
  dir: 1 | -1,
  length: number,
  baseRadius: number,
  tipRadius: number,
  arcSteps = 10,
): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= arcSteps; i++) {
    const t = i / arcSteps;
    const angle = dir === 1 ? Math.PI * 0.5 + t * Math.PI : -Math.PI * 0.5 + t * Math.PI;
    pts.push(Math.cos(angle) * baseRadius, Math.sin(angle) * baseRadius);
  }
  for (let i = 0; i <= arcSteps; i++) {
    const t = i / arcSteps;
    const angle = dir === 1 ? -Math.PI * 0.5 + t * Math.PI : Math.PI * 0.5 + t * Math.PI;
    pts.push(dir * length + Math.cos(angle) * tipRadius, Math.sin(angle) * tipRadius);
  }
  return new Float32Array(pts);
}

/**
 * Create a position-based kinematic flipper rigid body and rounded-trapezoid collider.
 */
export function createKinematicFlipper(
  world: RAPIER.World,
  side: 'left' | 'right',
  def: FlipperGeometryDef,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
  activeCollisionEvents = false,
  arcSteps = 10,
): { body: RAPIER.RigidBody; collider: RAPIER.Collider | null } {
  const dir: 1 | -1 = side === 'left' ? 1 : -1;
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(def.pivotX, def.pivotY)
      .setRotation(def.restAngle),
  );
  const hullDesc = RAPIER.ColliderDesc.convexHull(
    buildFlipperHullPoints(dir, def.length, def.baseRadius, def.tipRadius, arcSteps),
  );
  if (!hullDesc) {
    return { body, collider: null };
  }
  applySurfaceMaterial(hullDesc, material, ballBaseScale).setCollisionGroups(groups);
  if (activeCollisionEvents) {
    hullDesc.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  }
  const collider = world.createCollider(hullDesc, body);
  return { body, collider };
}

/**
 * Step a kinematic flipper toward `activeAngle` (when pressed) or `restAngle` (when released)
 * and schedule `setNextKinematicRotation` on its Rapier rigid body.
 * Returns the updated flipper angle in radians.
 */
export function stepKinematicFlipper(
  body: RAPIER.RigidBody,
  currentAngle: number,
  pressed: boolean,
  def: { restAngle: number; activeAngle: number },
  kinematics: FlipperSweepKinematics,
  dt: number,
): number {
  const target = pressed ? def.activeAngle : def.restAngle;
  const delta = target - currentAngle;
  const maxStep = (pressed ? kinematics.upAngularSpeed : kinematics.downAngularSpeed) * dt;
  const nextAngle =
    Math.abs(delta) <= maxStep ? target : currentAngle + Math.sign(delta) * maxStep;
  body.setNextKinematicRotation(nextAngle);
  return nextAngle;
}

/**
 * Apply aimed solenoid flipper shot velocity along instantaneous blade normal + tangential carry:
 * - Only imparts active shot velocity while sweeping upward (`|currentAngle - activeAngle| >= 0.04`),
 *   preserving pure low-restitution rubber trapping when the flipper is stationary or held up.
 * - Scales normal shot speed linearly along lever arm (`[0.22..1.05] * length`) and applies `aimFan`
 *   so early/base hits shoot cross-table and late/tip hits shoot up-center / orbits.
 * Returns `true` if ball linear velocity was boosted.
 */
export function applyAimedFlipperShotTransfer(
  body: RAPIER.RigidBody,
  side: 'left' | 'right',
  currentAngle: number,
  def: FlipperShotDef,
  kinematics: FlipperShotKinematics,
  aimFan: FlipperAimFan = SPACE_CADET_AIM_FAN,
): boolean {
  if (Math.abs(currentAngle - def.activeAngle) < 0.04) return false;

  const bPos = body.translation();
  const dx = bPos.x - def.pivotX;
  const dy = bPos.y - def.pivotY;
  const leverArm = Math.min(Math.hypot(dx, dy), def.length + def.tipRadius);
  const armRatio = Math.max(0.22, Math.min(1.05, leverArm / def.length));

  const dirSign = side === 'left' ? 1 : -1;
  const axisX = dirSign * Math.cos(currentAngle);
  const axisY = dirSign * Math.sin(currentAngle);
  const rawNx = side === 'left' ? axisY : -axisY;
  const rawNy = side === 'left' ? -axisX : axisX;
  const nx = rawNy < 0 ? rawNx : -rawNx;
  const ny = rawNy < 0 ? rawNy : -rawNy;

  // Guard against underside hits: only boost balls on the upper hitting face of the blade,
  // never balls bouncing upward against the bottom underside of a rising flipper.
  if (dx * nx + dy * ny < -0.004) return false;

  const aimBiasRad = dirSign * (aimFan.baseBiasRad - armRatio * aimFan.armSlopeRad);
  const ca = Math.cos(aimBiasRad);
  const sa = Math.sin(aimBiasRad);
  const shotNx = nx * ca - ny * sa;
  const shotNy = nx * sa + ny * ca;

  const vel = body.linvel();
  const { baseShotSpeed, tipShotSpeedGain, tangentialCarry } = kinematics;
  const targetNormalSpeed = baseShotSpeed + tipShotSpeedGain * armRatio;
  const alongBlade = vel.x * axisX + vel.y * axisY;
  const currentAlongN = vel.x * shotNx + vel.y * shotNy;

  if (currentAlongN < targetNormalSpeed) {
    const carriedTangential = alongBlade * tangentialCarry;
    body.setLinvel(
      {
        x: shotNx * targetNormalSpeed + axisX * carriedTangential,
        y: shotNy * targetNormalSpeed + axisY * carriedTangential,
      },
      true,
    );
    return true;
  }

  return false;
}
