import type { RolloverGroup, StandupBankId } from '../config/tableLayout';
import type {
  MissionId,
  MissionSlot,
  MissionSnapshot,
  SpaceCadetRankName,
} from '../game/SpaceCadetMissions';

export type BallLayer = 'playfield' | 'ramp' | 'launch_deck';

export type PhysicsEvent =
  | { type: 'bumper_hit'; id: string; group: 'attack' | 'launch'; tier: number; points: number; x: number; y: number; speed: number }
  | { type: 'bumper_upgraded'; group: 'attack' | 'launch'; tier: number }
  | { type: 'slingshot_hit'; id: string; points: number; x: number; y: number }
  | { type: 'drop_target_hit'; id: string; bankId: string; points: number; x: number; y: number }
  | { type: 'drop_bank_cleared'; bankId: string; bonus: number; rewardLabel?: string }
  | { type: 'drop_bank_reset'; bankId: string }
  | { type: 'standup_target_hit'; id: string; bank: StandupBankId; points: number; x: number; y: number }
  | { type: 'standup_set_cleared'; bank: StandupBankId; bonus: number; rewardLabel?: string }
  | { type: 'rollover_hit'; id: string; group: RolloverGroup; points: number; isSkillShot: boolean; x: number; y: number }
  | { type: 'top_lanes_cleared'; bonus: number }
  | { type: 'launch_lanes_cleared'; bonus: number }
  | { type: 'fuel_refilled'; bonus: number }
  | { type: 'space_warp_lit'; points: number }
  | { type: 'bonus_collected'; bonus: number }
  | { type: 'spinner_tick'; id: string; points: number; angularVelocity: number; x: number; y: number; isHalfRev?: boolean }
  | { type: 'ramp_entered' }
  | { type: 'ramp_completed'; points: number; isReflexShot: boolean }
  | { type: 'launch_deck_dropped' }
  | { type: 'hyperspace_hit'; level: number; points: number; flatPoints?: number; isReflexShot: boolean; rewardLabel: string }
  | { type: 'gravity_well_captured'; points: number }
  | { type: 'black_hole_captured'; points: number }
  | { type: 'kickout_ejected'; id: string; x: number; y: number }
  | { type: 'wormhole_entered'; fromId: string; toId: string; teleported: boolean; replayAwarded: boolean; points: number }
  | { type: 'wormhole_ejected'; id: string; x: number; y: number }
  | { type: 'wormhole_cycled'; destIndex: number }
  | { type: 'kickback_fired'; id: string; side: 'left' | 'right'; x: number; y: number }
  | { type: 'secondary_kickback_fired'; x: number; y: number }
  | { type: 'kickback_armed'; side: 'left' | 'right' }
  | { type: 'center_post_changed'; up: boolean; durationSec?: number; maxHits?: number }
  | { type: 'center_post_hit'; x: number; y: number }
  | { type: 'extra_ball_awarded' }
  | { type: 'multiplier_changed'; multiplier: number }
  | { type: 'difficulty_changed'; level: number; label: string; gravityScale: number }
  | { type: 'skill_shot_gate'; tier: number }
  | { type: 'skill_shot_awarded'; tier: number; points: number }
  | { type: 'one_way_gate_clicked'; x: number; y: number }
  | { type: 'ball_redeployed'; source: 'plunger_save' | 'wormhole_replay' }
  | { type: 'ball_launched'; charge: number; speed: number }
  | { type: 'ball_drained'; crashBonus: number }
  | { type: 'flipper_activated'; side: 'left' | 'right' }
  | { type: 'mission_selected'; slot: MissionSlot; missionId: MissionId; missionName: string }
  | { type: 'mission_started'; missionId: MissionId; missionName: string }
  | { type: 'mission_completed'; missionId: MissionId; missionName: string; rewardPoints: number; progressLights: number; raisesCenterPost: boolean }
  | { type: 'mission_aborted'; missionId: MissionId; missionName: string; reason: 'out_of_fuel' | 'ball_drained' }
  | { type: 'rank_changed'; rank: number; rankName: SpaceCadetRankName; delta: number }
  | { type: 'watchdog_freed'; x: number; y: number; layer: BallLayer };

export interface SpinnerState {
  id: string;
  angle: number;
  angularVelocity: number;
  lastBallSpeed: number;
  accumulatedHalfRev: number;
}

export interface DropTargetState {
  id: string;
  bankId: string;
  isDown: boolean;
  /** 0 = fully up, 1 = fully dropped (smoothed for 3D rendering) */
  dropAmount: number;
}

export interface PhysicsSnapshot {
  ballActive: boolean;
  ballX: number;
  ballY: number;
  ballHeight: number;
  ballVx: number;
  ballVy: number;
  ballLayer: BallLayer;
  inShooterLane: boolean;
  plungerSettled: boolean;
  ballCaptured: boolean;

  leftFlipperAngle: number;
  rightFlipperAngle: number;

  plungerCharge: number; // 0..1
  plungerOffset: number; // 0..maxPullDistance meters pulled back

  dropTargets: Record<string, DropTargetState>;
  standupLit: Record<string, boolean>;
  rolloverLit: Record<string, boolean>;
  spinners: Record<string, SpinnerState>;

  // Authentic Space Cadet Table State
  scoreMultiplier: number; // 1, 2, 3, 5, 10
  multiplierIndex: number; // 0..4
  multiplierDecayTimerSec: number;
  attackBumperTier: number; // 0..3
  launchBumperTier: number; // 0..3
  hyperspaceLevel: number; // 0..4 lit bars
  hyperspaceDecaySec: number;
  hyperspaceReflexTimerSec: number;
  gravityWellActive: boolean;
  centerPostUp: boolean;
  centerPostTimerSec: number;
  centerPostHitsRemaining: number;
  kickbackLeftArmed: boolean;
  kickbackRightArmed: boolean;
  kickbackLeftPathTimerSec: number;
  kickbackRightPathTimerSec: number;
  extraBallLit: boolean;
  redeployTimerSec: number; // Always 0 (free plunger ball save removed)
  replayLit: boolean; // Earned timed Left Replay Lamp (Wormhole color match, disabled at high score)
  replayTimerSec: number; // Remaining seconds on earned Wormhole Replay Save
  wormholeOpen: boolean;
  wormholeDestIndex: number; // 0=Red, 1=Green, 2=Yellow
  fuelLevel: number; // 0..6
  fuelDecayTimerSec: number; // Scales from 12s down to 6s per fuel bar with score
  flagsUpgraded: boolean;
  jackpotActive: boolean;
  bonusActive: boolean;
  bonusHold: boolean;
  boosterDecayTimerSec: number;
  medalLevel: number; // 0..2 (3rd clear awards Extra Ball and resets ladder)
  medalDecayTimerSec: number;
  bonusPool: number;
  jackpotPool: number;
  spaceWarpLit: boolean;
  reflexTimerSec: number; // Scales from 4.5s down to 2.5s with score
  skillShotTier: number; // 0..6
  deployArchFlashTimerSec: number;
  deployArchMaxTier: number;

  // Score-driven difficulty scaling telemetry
  difficultyLevel: number; // 0..5
  difficultyLabel: string;
  difficultyIntensity: number; // 0..1
  gravityScale: number; // 1.00..1.70

  // Authentic Windows 9-Rank & 17-Mission State
  mission: MissionSnapshot;

  /** Short-lived 0..1 flash intensities for bumpers, slingshots, targets, ramp, wormholes */
  flashIntensity: Record<string, number>;
}
