import type { ArcadeCrtAudioEvent, ArcadeCrtRenderPayload } from '../arcade/core/types';
import type { CameraMode, GameSnapshot, MachineState } from '../game/GameStateMachine';
import type { BatmanGameSnapshot } from '../game/BatmanGameStateMachine';
import type { HighScoreEntry } from '../game/HighScoreStore';
import type { PhysicsEvent, PhysicsSnapshot } from '../physics/types';
import type { BatmanPhysicsEvent, BatmanPhysicsSnapshot } from '../physics/batmanTypes';
import type { HolographicHudState } from '../ui/holographicTypes';
import type { MachineId, MachineManifest } from './registry';

export type AnyMachineEvent = PhysicsEvent | BatmanPhysicsEvent | ArcadeCrtAudioEvent;

export type MachineHydrationTier = 'SHELL' | 'HYDRATED';

export interface MachineLampSchema {
  readonly count: number;
  readonly keys: readonly string[];
  readonly indices: Readonly<Record<string, number>>;
}

export type MachineRenderPayload =
  | {
      readonly kind: 'space_cadet';
      readonly physics: PhysicsSnapshot;
      readonly game: GameSnapshot;
      readonly lampSchema: MachineLampSchema;
      readonly updateLamps: (timeSec: number) => Float32Array;
    }
  | {
      readonly kind: 'batman_1991';
      readonly physics: BatmanPhysicsSnapshot;
      readonly game: BatmanGameSnapshot;
      readonly lampSchema: MachineLampSchema;
      readonly updateLamps: (timeSec: number) => Float32Array;
    }
  | ArcadeCrtRenderPayload;

export interface HudBuildContext {
  cameraMode: CameraMode;
  canCyclePrev: boolean;
  canCycleNext: boolean;
}

export type NudgeDirection = 'left' | 'right' | 'up';

export interface NudgeResult {
  applied: boolean;
  warning: boolean;
  tilted: boolean;
}

export interface ArcadeMachineAdapter {
  readonly id: MachineId;
  readonly bayIndex: number;
  readonly manifest: MachineManifest;
  readonly lampSchema: MachineLampSchema;

  step(dt: number): readonly AnyMachineEvent[];
  dispose(): void;

  isGameActive(): boolean;
  selectMachine(): { startedNewRun: boolean };
  stepBackToArcade(): void;
  setLeftFlipper(pressed: boolean): void;
  setRightFlipper(pressed: boolean): void;
  setPlungerHeld(held: boolean): void;
  setPlungerPull?(charge: number | null): void;
  nudge?(direction: NudgeDirection): NudgeResult;

  // Upright CRT arcade input hooks (optional on pinball adapters)
  setArcadeMoveAxis?(axisX: number, axisY?: number): void;
  addArcadeDragDelta?(normalizedDeltaX: number): void;
  setArcadeFireHeld?(held: boolean): void;
  setArcadeAutoFire?(enabled: boolean): void;
  toggleArcadeAutoFire?(): boolean;
  isArcadeAutoFireEnabled?(): boolean;
  handleCrtPointerDown?(u: number, v: number): boolean;
  triggerArcadeAction?(action: string): boolean;

  releaseAllInputs(): void;

  syncHighScoresFromServer(): Promise<HighScoreEntry[]>;
  isAwaitingNameEntry(): boolean;
  submitHighScoreName(name: string): Promise<void>;
  skipHighScoreName(): void;

  getMachineState(): MachineState;
  getCurrentBallNumber(): number;
  getPlungerCharge(): number;
  getRenderPayload(): MachineRenderPayload;
  getHudState(ctx: HudBuildContext): HolographicHudState;

  setAudioProfileBanner?(label: string, flashCallout?: boolean): void;
  restoreIdleSummary?(summary: {
    lastScore?: number;
    lastRunDurationMs?: number;
    lastRank?: number | null;
    attractElapsedSec?: number;
  }): void;
  /** Zero-allocation update writing `[r, g, b, clampedIntensity]` (linear RGB, intensity in `[0.06..1.15]`) into a pre-allocated `Float32Array` of length `lampSchema.count * 4`. */
  updateLamps(timeSec: number): Float32Array;
  getLampBuffer(): Float32Array;
}

/** Preserved alias so all existing pinball adapters and tests remain 100% source-compatible. */
export type PinballMachineAdapter = ArcadeMachineAdapter;

export type LinearRgb = readonly [number, number, number];

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function srgbHexToLinearRgb(hex: number): LinearRgb {
  const r = ((hex >> 16) & 0xff) / 255;
  const g = ((hex >> 8) & 0xff) / 255;
  const b = (hex & 0xff) / 255;
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

const MIN_LAMP_INTENSITY = 0.08;
const MAX_LAMP_INTENSITY = 1.15;
const LAMP_KNEE = 0.9;
const LAMP_HEADROOM = MAX_LAMP_INTENSITY - LAMP_KNEE;

export function clampLamp(val: number): number {
  if (val <= MIN_LAMP_INTENSITY) return MIN_LAMP_INTENSITY;
  if (val <= LAMP_KNEE) return val;
  const compressed =
    LAMP_KNEE + LAMP_HEADROOM * (1 - Math.exp(-(val - LAMP_KNEE) / LAMP_HEADROOM));
  return compressed < MAX_LAMP_INTENSITY ? compressed : MAX_LAMP_INTENSITY;
}

export function sq(x: number): number {
  return x * x;
}

export function writeLamp(
  buf: Float32Array,
  slotIndex: number,
  rgb: LinearRgb,
  rawIntensity: number,
): void {
  const base = slotIndex * 4;
  buf[base] = rgb[0];
  buf[base + 1] = rgb[1];
  buf[base + 2] = rgb[2];
  buf[base + 3] = clampLamp(rawIntensity);
}

export function computeProjectedRank(
  liveScore: number,
  entries: readonly HighScoreEntry[],
  isLive: boolean,
  isGameOver: boolean,
  lastRank: number | null,
): number | null {
  if (isGameOver) return lastRank;
  if (!isLive || liveScore <= 0) return null;
  let rank = 1;
  const limit = Math.min(10, entries.length);
  for (let i = 0; i < limit; i++) {
    if (entries[i].score >= liveScore) rank += 1;
  }
  return rank <= 10 ? rank : null;
}
