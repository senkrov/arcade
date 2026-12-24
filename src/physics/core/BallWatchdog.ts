import type RAPIER from '@dimforge/rapier2d-compat';
import type { Vec2 } from './SplineTransport';

export interface WatchdogState {
  anchorX: number;
  anchorY: number;
  stagnantSec: number;
  /** Coarse bounding anchor catching tight micro-oscillation loops (>= 0.5*r but < 2.5*r) */
  coarseAnchorX?: number;
  coarseAnchorY?: number;
  coarseStagnantSec?: number;
}

export interface FlipperCradleZoneOptions {
  /** Inward X offset from pivot toward blade cradle pocket (default `0`) */
  pocketOffsetX?: number;
  /** Y offset from pivot toward blade cradle pocket (default `0`) */
  pocketOffsetY?: number;
  /** Cradle pocket exclusion radius around pocket center (default `0.11`) */
  radius?: number;
  /** Optional minimum Y bound (`pos.y > minY`) required to count as cradled */
  minY?: number;
  /** Optional maximum Y bound (`pos.y < maxY`) required to count as cradled */
  maxY?: number;
}

export interface StepAntiStuckWatchdogOptions {
  /** Seconds without drifting > `0.5 * ballRadius` before triggering rescue (default `2.0`) */
  timeoutSec?: number;
  /** Use `>= timeoutSec` when true (default `true`) or `> timeoutSec` when false */
  inclusiveTimeout?: boolean;
  /** Seconds trapped in a tight `2.5 * ballRadius` jitter box before triggering rescue (default `6.0`) */
  coarseTimeoutSec?: number;
}

export function createWatchdogState(anchorX = 0, anchorY = 0): WatchdogState {
  return {
    anchorX,
    anchorY,
    stagnantSec: 0,
    coarseAnchorX: anchorX,
    coarseAnchorY: anchorY,
    coarseStagnantSec: 0,
  };
}

/**
 * Returns `true` when a playfield-layer ball is intentionally trapped/cradled on a held-up flipper,
 * preventing the anti-stuck watchdog from ever disrupting skilled flipper trap play.
 */
export function isBallCradledOnFlipper(
  pos: Vec2,
  onPlayfieldLayer: boolean,
  leftPressed: boolean,
  rightPressed: boolean,
  flippers: {
    left: { pivotX: number; pivotY: number };
    right: { pivotX: number; pivotY: number };
  },
  options: FlipperCradleZoneOptions = {},
): boolean {
  if (!onPlayfieldLayer) return false;

  if (options.minY !== undefined && !(pos.y > options.minY)) return false;
  if (options.maxY !== undefined && !(pos.y < options.maxY)) return false;

  const offsetX = options.pocketOffsetX ?? 0;
  const offsetY = options.pocketOffsetY ?? 0;
  const radius = options.radius ?? 0.11;

  if (leftPressed) {
    const cx = offsetX === 0 ? flippers.left.pivotX : flippers.left.pivotX + offsetX;
    const cy = offsetY === 0 ? flippers.left.pivotY : flippers.left.pivotY + offsetY;
    if (Math.hypot(pos.x - cx, pos.y - cy) < radius) return true;
  }

  if (rightPressed) {
    const cx = offsetX === 0 ? flippers.right.pivotX : flippers.right.pivotX - offsetX;
    const cy = offsetY === 0 ? flippers.right.pivotY : flippers.right.pivotY + offsetY;
    if (Math.hypot(pos.x - cx, pos.y - cy) < radius) return true;
  }

  return false;
}

/**
 * Advance per-ball anti-stuck watchdog state for single-ball or multiball tables.
 * Returns `true` on the frame stagnation reaches `timeoutSec` (and resets `stagnantSec` to `0`),
 * allowing the table engine to record telemetry and apply its layer-aware rescue impulse.
 */
export function stepAntiStuckWatchdog(
  state: WatchdogState,
  pos: Vec2,
  dt: number,
  ballRadius: number,
  isMonitored: boolean,
  isCradled: boolean,
  options: StepAntiStuckWatchdogOptions = {},
): boolean {
  if (!isMonitored) {
    state.stagnantSec = 0;
    state.coarseStagnantSec = 0;
    return false;
  }

  if (isCradled) {
    state.anchorX = pos.x;
    state.anchorY = pos.y;
    state.stagnantSec = 0;
    state.coarseAnchorX = pos.x;
    state.coarseAnchorY = pos.y;
    state.coarseStagnantSec = 0;
    return false;
  }

  const coarseX = state.coarseAnchorX ?? state.anchorX;
  const coarseY = state.coarseAnchorY ?? state.anchorY;
  const coarseMoved = Math.hypot(pos.x - coarseX, pos.y - coarseY);
  if (coarseMoved > ballRadius * 2.5) {
    state.coarseAnchorX = pos.x;
    state.coarseAnchorY = pos.y;
    state.coarseStagnantSec = 0;
  } else {
    state.coarseAnchorX = coarseX;
    state.coarseAnchorY = coarseY;
    state.coarseStagnantSec = (state.coarseStagnantSec ?? 0) + dt;
  }

  const moved = Math.hypot(pos.x - state.anchorX, pos.y - state.anchorY);
  if (moved > ballRadius * 0.5) {
    state.anchorX = pos.x;
    state.anchorY = pos.y;
    state.stagnantSec = 0;
  } else {
    state.stagnantSec += dt;
  }

  const timeoutSec = options.timeoutSec ?? 2.0;
  const coarseTimeoutSec = options.coarseTimeoutSec ?? 6.0;
  const inclusive = options.inclusiveTimeout ?? true;
  const fineTriggered = inclusive ? state.stagnantSec >= timeoutSec : state.stagnantSec > timeoutSec;
  const coarseTriggered = inclusive
    ? (state.coarseStagnantSec ?? 0) >= coarseTimeoutSec
    : (state.coarseStagnantSec ?? 0) > coarseTimeoutSec;

  if (fineTriggered || coarseTriggered) {
    state.anchorX = pos.x;
    state.anchorY = pos.y;
    state.stagnantSec = 0;
    state.coarseAnchorX = pos.x;
    state.coarseAnchorY = pos.y;
    state.coarseStagnantSec = 0;
    return true;
  }

  return false;
}

/**
 * Standard inward velocity rescue impulse toward `playfieldCenterX` when `stepAntiStuckWatchdog` triggers.
 */
export function applyWatchdogInwardNudge(
  body: RAPIER.RigidBody,
  pos: Vec2,
  playfieldCenterX: number,
  vxMagnitude = 0.65,
  vy = -0.65,
): void {
  const inwardSign = Math.sign(playfieldCenterX - pos.x) || 1;
  body.setLinvel({ x: inwardSign * vxMagnitude, y: vy }, true);
}
