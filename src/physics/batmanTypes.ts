import type { BatmanRampValueId } from '../tables/batmanLayout';

export type BatmanBallLayer =
  | 'playfield'
  | 'batcave_ramp'
  | 'batcave_return'
  | 'joker_ramp'
  | 'subway'
  | 'museum_lock'
  | 'mystery_hold';

export type BatmanMultiballStage = 'none' | 'two_ball' | 'three_ball';

export interface BatmanBallSnapshot {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  height: number;
  layer: BatmanBallLayer;
  visible: boolean;
  inShooterLane: boolean;
  settledOnPlunger: boolean;
}

export interface BatmanPhysicsSnapshot {
  balls: BatmanBallSnapshot[];
  activeBallCount: number;
  leftFlipperAngle: number;
  rightFlipperAngle: number;
  plungerOffset: number;
  plungerCharge: number;
  // Flugelheim Museum
  batmanLettersLit: number; // 0..6 (B-A-T-M-A-N)
  museumWallDown: boolean;
  museumWallDropAmount: number; // 0 = up, 1 = down
  museumLockedCount: number; // 0..2 balls held in vault
  multiballStage: BatmanMultiballStage;
  museumJackpotLit: boolean;
  museumJackpotValue: number;
  victoryLapLit: boolean;
  // Batcave Ramp & Diverter
  diverterSide: 'left' | 'right';
  currentRampValue: BatmanRampValueId;
  superTurbosTimerSec: number;
  fastMoneyTimerSec: number;
  millionPlusTimerSec: number;
  millionPlusChain: number;
  // Joker Skee-Ball Ramp
  jokerLeftEyeLit: boolean;
  jokerRightEyeLit: boolean;
  jokerMouthLit: boolean;
  shootJokerTimerSec: number;
  // Top Lanes & Bonus Multiplier
  rolloverLit: Record<string, boolean>;
  skillShotActive: boolean;
  skillShotLaneIndex: number; // 0..2
  bonusMultiplier: number; // 1, 2, 4, 6
  endOfBallBaseBonus: number;
  shootAgainTimerSec: number;
  // Standup Banks
  standupLit: Record<string, boolean>;
  // Dynamic Flashes
  flashIntensity: Record<string, number>;
}

export type BatmanPhysicsEvent =
  | { type: 'ball_launched'; charge: number; speed: number; autoLaunch: boolean }
  | { type: 'flipper_activated'; side: 'left' | 'right' }
  | { type: 'skill_shot_awarded'; laneId: string; points: number }
  | { type: 'top_lanes_cycled'; direction: 'left' | 'right' }
  | { type: 'top_lanes_cleared'; bonusMultiplier: number; points: number }
  | { type: 'rollover_hit'; id: string; group: 'top' | 'inlane' | 'outlane'; points: number }
  | { type: 'bumper_hit'; id: string; x: number; y: number; points: number; isSuper: boolean }
  | { type: 'slingshot_hit'; id: string; x: number; y: number; points: number }
  | { type: 'museum_letter_hit'; letterIndex: number; letter: string; points: number; x: number; y: number }
  | { type: 'museum_wall_dropped' }
  | { type: 'museum_lock_staged'; lockCount: number }
  | { type: 'multiball_started'; stage: 'two_ball' | 'three_ball'; source: 'museum' | 'instant_2_ball' }
  | { type: 'batcave_ramp_entered' }
  | {
      type: 'batcave_ramp_completed';
      award:
        | BatmanRampValueId
        | 'MUSEUM_JACKPOT'
        | 'VICTORY_LAP'
        | 'MILLION_PLUS_CHAIN';
      points: number;
      diverterSide: 'left' | 'right';
      callout: string;
    }
  | { type: 'joker_ramp_entered' }
  | {
      type: 'joker_hole_hit';
      hole: 'leftEye' | 'rightEye' | 'mouth';
      points: number;
      litMouthPayout: boolean;
      shootJokerStarted: boolean;
      callout: string;
    }
  | { type: 'subway_eject'; x: number; y: number }
  | { type: 'mystery_award'; award: string; points: number; doubleScore: boolean; callout: string }
  | { type: 'standup_hit'; bankId: string; id: string; points: number; x: number; y: number }
  | { type: 'standup_bank_cleared'; bankId: string; points: number; callout: string }
  | { type: 'ball_saved' }
  | { type: 'ball_drained'; remainingActiveBalls: number };
