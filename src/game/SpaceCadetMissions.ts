import type { PhysicsEvent } from '../physics/types';

export const SPACE_CADET_RANKS = [
  'CADET',
  'ENSIGN',
  'LIEUTENANT',
  'CAPTAIN',
  'LT. COMMANDER',
  'COMMANDER',
  'COMMODORE',
  'ADMIRAL',
  'FLEET ADMIRAL',
] as const;

export type SpaceCadetRankName = (typeof SPACE_CADET_RANKS)[number];

export type MissionSlot = 'top' | 'middle' | 'bottom' | 'all';

export type MissionId =
  | 'launch_training'
  | 'reentry_training'
  | 'target_practice'
  | 'science_mission'
  | 'bug_hunt'
  | 'rescue_mission'
  | 'alien_menace'
  | 'secret_mission'
  | 'stray_comet'
  | 'space_radiation'
  | 'black_hole_threat'
  | 'cosmic_plague'
  | 'satellite_retrieval'
  | 'recon_mission'
  | 'doomsday_machine'
  | 'time_warp'
  | 'maelstrom';

export type MissionLampTarget =
  | 'none'
  | 'launch_ramp'
  | 'top_lanes'
  | 'attack_bumpers'
  | 'drop_targets'
  | 'all_targets'
  | 'booster_bank'
  | 'hyperspace'
  | 'wormhole_3'
  | 'wormhole_1'
  | 'wormhole_2'
  | 'wormholes'
  | 'hazard_right'
  | 'hazard_left'
  | 'launch_lanes'
  | 'black_hole'
  | 'spinners'
  | 'space_warp'
  | 'satellite_bumper'
  | 'any_lanes'
  | 'outlanes'
  | 'slingshots'
  | 'launch_or_hyperspace'
  | 'spot_targets'
  | 'fuel_chute';

export type MissionStepKind =
  | 'launch_ramp'
  | 'top_lanes'
  | 'attack_bumpers'
  | 'drop_targets'
  | 'drop_or_spot_targets'
  | 'spot_targets'
  | 'upgrade_flags'
  | 'hyperspace_kickout'
  | 'upgrade_attack_bumpers'
  | 'wormhole_yellow'
  | 'wormhole_red'
  | 'wormhole_green'
  | 'any_wormhole'
  | 'clear_right_hazard'
  | 'clear_left_hazard'
  | 'upgrade_engine_bumpers'
  | 'black_hole'
  | 'spin_flags_half_revs'
  | 'spin_any_flag'
  | 'space_warp_rollover'
  | 'satellite_bumper'
  | 'any_lanes'
  | 'outlanes'
  | 'slingshot_rebounds'
  | 'time_warp_exit'
  | 'fuel_chute';

export interface MissionStepDef {
  readonly kind: MissionStepKind;
  readonly targetCount: number;
  readonly objective: string;
  readonly lampTarget: MissionLampTarget;
}

export interface MissionDef {
  readonly id: MissionId;
  readonly name: string;
  readonly rewardPoints: number;
  readonly progressLights: number;
  readonly raisesCenterPost?: boolean;
  readonly steps: readonly MissionStepDef[];
}

export const SPACE_CADET_MISSIONS: Readonly<Record<MissionId, MissionDef>> = {
  launch_training: {
    id: 'launch_training',
    name: 'LAUNCH TRAINING',
    rewardPoints: 500_000,
    progressLights: 6,
    steps: [
      {
        kind: 'launch_ramp',
        targetCount: 3,
        objective: 'Shoot Left Purple Ramp',
        lampTarget: 'launch_ramp',
      },
    ],
  },
  reentry_training: {
    id: 'reentry_training',
    name: 'RE-ENTRY TRAINING',
    rewardPoints: 500_000,
    progressLights: 6,
    steps: [
      {
        kind: 'top_lanes',
        targetCount: 3,
        objective: 'Roll through Top 3 Lanes',
        lampTarget: 'top_lanes',
      },
    ],
  },
  target_practice: {
    id: 'target_practice',
    name: 'TARGET PRACTICE',
    rewardPoints: 500_000,
    progressLights: 6,
    steps: [
      {
        kind: 'attack_bumpers',
        targetCount: 8,
        objective: 'Hit 3 Center Round Bumpers',
        lampTarget: 'attack_bumpers',
      },
    ],
  },
  science_mission: {
    id: 'science_mission',
    name: 'SCIENCE MISSION',
    rewardPoints: 750_000,
    progressLights: 9,
    steps: [
      {
        kind: 'drop_targets',
        targetCount: 9,
        objective: 'Hit Yellow Drop Targets (Top-Left, Center, or Right)',
        lampTarget: 'drop_targets',
      },
    ],
  },
  bug_hunt: {
    id: 'bug_hunt',
    name: 'BUG HUNT',
    rewardPoints: 750_000,
    progressLights: 7,
    steps: [
      {
        kind: 'drop_or_spot_targets',
        targetCount: 15,
        objective: 'Hit Yellow Drop Targets (Top-Left, Center, or Right) or Spot Targets',
        lampTarget: 'all_targets',
      },
    ],
  },
  rescue_mission: {
    id: 'rescue_mission',
    name: 'RESCUE MISSION',
    rewardPoints: 750_000,
    progressLights: 7,
    steps: [
      {
        kind: 'upgrade_flags',
        targetCount: 1,
        objective: 'Clear 3 Right-Side Yellow Drop Targets',
        lampTarget: 'booster_bank',
      },
      {
        kind: 'hyperspace_kickout',
        targetCount: 1,
        objective: 'Shoot Far-Right Curved Ramp',
        lampTarget: 'hyperspace',
      },
    ],
  },
  alien_menace: {
    id: 'alien_menace',
    name: 'ALIEN MENACE',
    rewardPoints: 750_000,
    progressLights: 7,
    steps: [
      {
        kind: 'upgrade_attack_bumpers',
        targetCount: 1,
        objective: 'Roll through Top 3 Lanes',
        lampTarget: 'top_lanes',
      },
      {
        kind: 'attack_bumpers',
        targetCount: 8,
        objective: 'Hit 3 Center Round Bumpers',
        lampTarget: 'attack_bumpers',
      },
    ],
  },
  secret_mission: {
    id: 'secret_mission',
    name: 'SECRET MISSION',
    rewardPoints: 1_500_000,
    progressLights: 10,
    steps: [
      {
        kind: 'wormhole_yellow',
        targetCount: 1,
        objective: '1st: Lower-Right Yellow Wormhole',
        lampTarget: 'wormhole_3',
      },
      {
        kind: 'wormhole_red',
        targetCount: 1,
        objective: '2nd: Top-Right Red Wormhole',
        lampTarget: 'wormhole_1',
      },
      {
        kind: 'wormhole_green',
        targetCount: 1,
        objective: '3rd: Top-Left Green Wormhole',
        lampTarget: 'wormhole_2',
      },
    ],
  },
  stray_comet: {
    id: 'stray_comet',
    name: 'STRAY COMET',
    rewardPoints: 1_000_000,
    progressLights: 8,
    steps: [
      {
        kind: 'clear_right_hazard',
        targetCount: 1,
        objective: 'Hit 3 Right Hazard Targets',
        lampTarget: 'hazard_right',
      },
      {
        kind: 'hyperspace_kickout',
        targetCount: 1,
        objective: 'Shoot Far-Right Curved Ramp',
        lampTarget: 'hyperspace',
      },
    ],
  },
  space_radiation: {
    id: 'space_radiation',
    name: 'SPACE RADIATION',
    rewardPoints: 1_000_000,
    progressLights: 8,
    steps: [
      {
        kind: 'clear_left_hazard',
        targetCount: 1,
        objective: 'Hit 3 Left Hazard Targets',
        lampTarget: 'hazard_left',
      },
      {
        kind: 'any_wormhole',
        targetCount: 1,
        objective: 'Shoot Glowing Wormhole Pocket',
        lampTarget: 'wormholes',
      },
    ],
  },
  black_hole_threat: {
    id: 'black_hole_threat',
    name: 'BLACK HOLE THREAT',
    rewardPoints: 1_000_000,
    progressLights: 8,
    steps: [
      {
        kind: 'upgrade_engine_bumpers',
        targetCount: 1,
        objective: 'Shoot Left Purple Ramp into Upper Bumpers',
        lampTarget: 'launch_lanes',
      },
      {
        kind: 'black_hole',
        targetCount: 1,
        objective: 'Shoot Pocket Under Left Purple Ramp',
        lampTarget: 'black_hole',
      },
    ],
  },
  cosmic_plague: {
    id: 'cosmic_plague',
    name: 'COSMIC PLAGUE',
    rewardPoints: 1_750_000,
    progressLights: 11,
    steps: [
      {
        kind: 'spin_flags_half_revs',
        targetCount: 75,
        objective: 'Spin Left Orbit or Right Ramp Spinner Flags',
        lampTarget: 'spinners',
      },
      {
        kind: 'space_warp_rollover',
        targetCount: 1,
        objective: 'Roll over Top-Left Green Circle',
        lampTarget: 'space_warp',
      },
    ],
  },
  satellite_retrieval: {
    id: 'satellite_retrieval',
    name: 'SATELLITE RETRIEVAL',
    rewardPoints: 1_250_000,
    progressLights: 9,
    steps: [
      {
        kind: 'satellite_bumper',
        targetCount: 5,
        objective: 'Hit Top-Left Round Bumper',
        lampTarget: 'satellite_bumper',
      },
    ],
  },
  recon_mission: {
    id: 'recon_mission',
    name: 'RECON MISSION',
    rewardPoints: 1_250_000,
    progressLights: 9,
    steps: [
      {
        kind: 'any_lanes',
        targetCount: 15,
        objective: 'Roll through Any Lit Playfield Lanes',
        lampTarget: 'any_lanes',
      },
    ],
  },
  doomsday_machine: {
    id: 'doomsday_machine',
    name: 'DOOMSDAY MACHINE',
    rewardPoints: 1_250_000,
    progressLights: 9,
    steps: [
      {
        kind: 'outlanes',
        targetCount: 3,
        objective: 'Pass Outer Drain Lanes',
        lampTarget: 'outlanes',
      },
    ],
  },
  time_warp: {
    id: 'time_warp',
    name: 'TIME WARP',
    rewardPoints: 2_000_000,
    progressLights: 12,
    steps: [
      {
        kind: 'slingshot_rebounds',
        targetCount: 25,
        objective: 'Bounce off Lower Triangle Slingshots',
        lampTarget: 'slingshots',
      },
      {
        kind: 'time_warp_exit',
        targetCount: 1,
        objective: 'Shoot Left Purple Ramp (+Rank) or Far-Right Curved Ramp (-Rank)',
        lampTarget: 'launch_or_hyperspace',
      },
    ],
  },
  maelstrom: {
    id: 'maelstrom',
    name: 'MAELSTROM',
    rewardPoints: 5_000_000,
    progressLights: 18,
    raisesCenterPost: true,
    steps: [
      {
        kind: 'drop_targets',
        targetCount: 3,
        objective: 'Hit Yellow Drop Targets (Top-Left, Center, or Right)',
        lampTarget: 'drop_targets',
      },
      {
        kind: 'spot_targets',
        targetCount: 3,
        objective: 'Hit Any Playfield Spot Targets',
        lampTarget: 'spot_targets',
      },
      {
        kind: 'any_lanes',
        targetCount: 5,
        objective: 'Roll through Any Lit Playfield Lanes',
        lampTarget: 'any_lanes',
      },
      {
        kind: 'fuel_chute',
        targetCount: 1,
        objective: 'Shoot Left Orbit Fuel Chute',
        lampTarget: 'fuel_chute',
      },
      {
        kind: 'launch_ramp',
        targetCount: 1,
        objective: 'Shoot Left Purple Ramp',
        lampTarget: 'launch_ramp',
      },
      {
        kind: 'spin_any_flag',
        targetCount: 1,
        objective: 'Spin Left Orbit or Right Ramp Spinner Flags',
        lampTarget: 'spinners',
      },
      {
        kind: 'any_wormhole',
        targetCount: 1,
        objective: 'Shoot Glowing Wormhole Pocket',
        lampTarget: 'wormholes',
      },
      {
        kind: 'hyperspace_kickout',
        targetCount: 1,
        objective: 'Shoot Far-Right Curved Ramp',
        lampTarget: 'hyperspace',
      },
    ],
  },
};

export function getMissionForRankAndSlot(rank: number, slot: MissionSlot): MissionDef {
  const r = Math.max(1, Math.min(9, Math.floor(rank)));
  if (r === 1) {
    if (slot === 'top') return SPACE_CADET_MISSIONS.launch_training;
    if (slot === 'middle') return SPACE_CADET_MISSIONS.reentry_training;
    if (slot === 'bottom') return SPACE_CADET_MISSIONS.target_practice;
    return SPACE_CADET_MISSIONS.science_mission;
  }
  if (r <= 3) {
    if (slot === 'top') return SPACE_CADET_MISSIONS.bug_hunt;
    if (slot === 'middle') return SPACE_CADET_MISSIONS.rescue_mission;
    if (slot === 'bottom') return SPACE_CADET_MISSIONS.alien_menace;
    return SPACE_CADET_MISSIONS.secret_mission;
  }
  if (r <= 5) {
    if (slot === 'top') return SPACE_CADET_MISSIONS.stray_comet;
    if (slot === 'middle') return SPACE_CADET_MISSIONS.space_radiation;
    if (slot === 'bottom') return SPACE_CADET_MISSIONS.black_hole_threat;
    return SPACE_CADET_MISSIONS.cosmic_plague;
  }
  if (r <= 7) {
    if (slot === 'top') return SPACE_CADET_MISSIONS.satellite_retrieval;
    if (slot === 'middle') return SPACE_CADET_MISSIONS.recon_mission;
    if (slot === 'bottom') return SPACE_CADET_MISSIONS.doomsday_machine;
    return SPACE_CADET_MISSIONS.time_warp;
  }
  // Ranks 8-9: Admiral & Fleet Admiral
  if (slot === 'top') return SPACE_CADET_MISSIONS.cosmic_plague;
  if (slot === 'middle') return SPACE_CADET_MISSIONS.secret_mission;
  if (slot === 'bottom') return SPACE_CADET_MISSIONS.time_warp;
  return SPACE_CADET_MISSIONS.maelstrom;
}

export function getRankName(rank: number): SpaceCadetRankName {
  const idx = Math.max(0, Math.min(SPACE_CADET_RANKS.length - 1, Math.floor(rank) - 1));
  return SPACE_CADET_RANKS[idx];
}

export interface MissionSnapshot {
  rank: number; // 1..9
  rankName: SpaceCadetRankName;
  progressLights: number; // 0..17 (wraps at 18 -> +1 rank)
  queuedSlot: MissionSlot | null;
  queuedMissionId: MissionId | null;
  queuedMissionName: string | null;
  activeMissionId: MissionId | null;
  activeMissionName: string | null;
  stepIndex: number;
  stepCount: number;
  stepProgress: number;
  stepTarget: number;
  stepObjective: string | null;
  lampTarget: MissionLampTarget;
}

export interface MissionTransitionEffects {
  started?: MissionDef;
  completed?: {
    mission: MissionDef;
    rewardPoints: number;
    progressLightsAwarded: number;
    raisesCenterPost: boolean;
    rankChanged: number; // +1, +2, -1, 0
    newRank: number;
    newRankName: SpaceCadetRankName;
  };
  aborted?: {
    mission: MissionDef;
    reason: 'out_of_fuel' | 'ball_drained';
  };
}

/**
 * Authentic single-ball Windows Space Cadet 9-Rank / 17-Mission state machine.
 * Pure deterministic logic with zero DOM/Three.js dependencies.
 */
export class SpaceCadetMissionController {
  private rank = 1;
  private progressLights = 0;

  private readonly targetLit: [boolean, boolean, boolean] = [false, false, false];
  private queuedSlot: MissionSlot | null = 'top';

  private activeMission: MissionDef | null = null;
  private stepIndex = 0;
  private stepProgress = 0;

  private readonly snapshot: MissionSnapshot = {
    rank: 1,
    rankName: 'CADET',
    progressLights: 0,
    queuedSlot: 'top',
    queuedMissionId: 'launch_training',
    queuedMissionName: 'LAUNCH TRAINING',
    activeMissionId: null,
    activeMissionName: null,
    stepIndex: 0,
    stepCount: 0,
    stepProgress: 0,
    stepTarget: 0,
    stepObjective: null,
    lampTarget: 'none',
  };

  public resetGame(): void {
    this.rank = 1;
    this.progressLights = 0;
    this.clearSelectionAndActive();
  }

  /** Normal end-of-ball drain: aborts any active mission & resets queued mission to default Top slot; Rank & Progress persist! */
  public onBallDrained(): MissionTransitionEffects {
    const out: MissionTransitionEffects = {};
    if (this.activeMission) {
      out.aborted = { mission: this.activeMission, reason: 'ball_drained' };
    }
    this.clearSelectionAndActive();
    return out;
  }

  /** Fuel tank depleted while mission running -> abort active mission and re-queue default Top mission! */
  public onFuelDepleted(): MissionTransitionEffects {
    if (!this.activeMission) return {};
    const abortedMission = this.activeMission;
    this.clearSelectionAndActive();
    return { aborted: { mission: abortedMission, reason: 'out_of_fuel' } };
  }

  /** Direct rank setter for deterministic testing of all 5 rank tiers */
  public setRankForTest(rank: number, progressLights = 0): void {
    this.rank = Math.max(1, Math.min(9, Math.floor(rank)));
    this.progressLights = Math.max(0, Math.min(17, Math.floor(progressLights)));
  }

  public getTargetLitFlags(): readonly [boolean, boolean, boolean] {
    return this.targetLit;
  }

  public isMissionActive(): boolean {
    return this.activeMission !== null;
  }

  public getQueuedSlot(): MissionSlot | null {
    return this.queuedSlot;
  }

  /**
   * Handles hitting one of the 3 lower-left Mission Spot Targets (`0=Top`, `1=Middle`, `2=Bottom`).
   * While no mission is active, sets/updates the queued mission slot (`top | middle | bottom | all`).
   */
  public onMissionTargetHit(targetIdx: 0 | 1 | 2): MissionSlot | null {
    if (this.activeMission !== null) {
      return this.queuedSlot;
    }
    const allWereLit = this.targetLit[0] && this.targetLit[1] && this.targetLit[2];
    if (allWereLit) {
      this.targetLit[0] = false;
      this.targetLit[1] = false;
      this.targetLit[2] = false;
      this.targetLit[targetIdx] = true;
      this.queuedSlot = targetIdx === 0 ? 'top' : targetIdx === 1 ? 'middle' : 'bottom';
      return this.queuedSlot;
    }

    this.targetLit[targetIdx] = true;
    if (this.targetLit[0] && this.targetLit[1] && this.targetLit[2]) {
      this.queuedSlot = 'all';
    } else {
      this.queuedSlot = targetIdx === 0 ? 'top' : targetIdx === 1 ? 'middle' : 'bottom';
    }
    return this.queuedSlot;
  }

  /**
   * Starts the currently queued mission when the ball climbs the Launch Ramp.
   * Returns `started` if a mission began (in which case that Launch Ramp shot does NOT
   * also count toward the newly started mission's first step!).
   */
  public tryStartQueuedMission(flagsAlreadyUpgraded: boolean): MissionTransitionEffects {
    if (this.activeMission !== null || this.queuedSlot === null) {
      return {};
    }
    const mission = getMissionForRankAndSlot(this.rank, this.queuedSlot);
    this.activeMission = mission;
    this.stepIndex = 0;
    this.stepProgress = 0;

    // Clear queued selection lamps once mission starts
    this.targetLit[0] = false;
    this.targetLit[1] = false;
    this.targetLit[2] = false;
    this.queuedSlot = null;

    // Authentic PINBALL.EXE control.cpp check: Rescue Mission Step 1 skips straight to Hyperspace if Flags already upgraded
    if (mission.id === 'rescue_mission' && flagsAlreadyUpgraded && mission.steps.length > 1) {
      this.stepIndex = 1;
      this.stepProgress = 0;
    }

    return { started: mission };
  }

  /**
   * Feeds a live physics event into the active mission step.
   * Returns completion effects (reward points, progress lights, rank changes, center post trigger) when finished.
   */
  public processEvent(evt: PhysicsEvent): MissionTransitionEffects {
    if (!this.activeMission) return {};
    const step = this.activeMission.steps[this.stepIndex];
    if (!step) return {};

    let delta = 0;
    let timeWarpDeltaRank: 1 | -1 | 0 = 0;

    switch (step.kind) {
      case 'launch_ramp':
        if (evt.type === 'ramp_completed') delta = 1;
        break;
      case 'top_lanes':
        if (evt.type === 'rollover_hit' && evt.group === 'top') delta = 1;
        break;
      case 'attack_bumpers':
        if (evt.type === 'bumper_hit' && evt.group === 'attack') delta = 1;
        break;
      case 'satellite_bumper':
        if (evt.type === 'bumper_hit' && evt.id === 'bumper_attack_4') delta = 1;
        break;
      case 'drop_targets':
        if (evt.type === 'drop_target_hit') delta = 1;
        break;
      case 'spot_targets':
        if (evt.type === 'standup_target_hit') delta = 1;
        break;
      case 'drop_or_spot_targets':
        if (evt.type === 'drop_target_hit' || evt.type === 'standup_target_hit') delta = 1;
        break;
      case 'upgrade_flags':
        if (evt.type === 'drop_bank_cleared' && evt.bankId === 'bank_booster') delta = 1;
        break;
      case 'hyperspace_kickout':
        if (evt.type === 'hyperspace_hit') delta = 1;
        break;
      case 'upgrade_attack_bumpers':
        if (evt.type === 'top_lanes_cleared') delta = 1;
        break;
      case 'upgrade_engine_bumpers':
        if (evt.type === 'launch_lanes_cleared') delta = 1;
        break;
      case 'wormhole_yellow':
        if (evt.type === 'wormhole_entered' && evt.fromId === 'wormhole_3') delta = 1;
        break;
      case 'wormhole_red':
        if (evt.type === 'wormhole_entered' && evt.fromId === 'wormhole_1') delta = 1;
        break;
      case 'wormhole_green':
        if (evt.type === 'wormhole_entered' && evt.fromId === 'wormhole_2') delta = 1;
        break;
      case 'any_wormhole':
        if (evt.type === 'wormhole_entered') delta = 1;
        break;
      case 'clear_right_hazard':
        if (evt.type === 'standup_set_cleared' && evt.bank === 'hazard_right') delta = 1;
        break;
      case 'clear_left_hazard':
        if (evt.type === 'standup_set_cleared' && evt.bank === 'hazard_left') delta = 1;
        break;
      case 'black_hole':
        if (evt.type === 'black_hole_captured') delta = 1;
        break;
      case 'spin_flags_half_revs':
        if (evt.type === 'spinner_tick' && evt.isHalfRev) delta = 1;
        break;
      case 'spin_any_flag':
        if (evt.type === 'spinner_tick') delta = 1;
        break;
      case 'space_warp_rollover':
        if (evt.type === 'space_warp_lit') delta = 1;
        break;
      case 'any_lanes':
        if (evt.type === 'rollover_hit') delta = 1;
        break;
      case 'outlanes':
        if (evt.type === 'rollover_hit' && evt.group === 'outlane') delta = 1;
        break;
      case 'slingshot_rebounds':
        if (evt.type === 'slingshot_hit') delta = 1;
        break;
      case 'fuel_chute':
        if (evt.type === 'rollover_hit' && evt.group === 'fuel') delta = 1;
        break;
      case 'time_warp_exit':
        if (evt.type === 'ramp_completed') {
          delta = 1;
          timeWarpDeltaRank = 1;
        } else if (evt.type === 'hyperspace_hit') {
          delta = 1;
          timeWarpDeltaRank = -1;
        }
        break;
    }

    if (delta <= 0) return {};

    this.stepProgress += delta;
    if (this.stepProgress < step.targetCount) {
      return {};
    }

    // Step completed! Advance to next stage or complete mission
    if (this.stepIndex + 1 < this.activeMission.steps.length) {
      this.stepIndex += 1;
      this.stepProgress = 0;
      return {};
    }

    return this.completeActiveMission(timeWarpDeltaRank);
  }

  private completeActiveMission(timeWarpDeltaRank: 1 | -1 | 0): MissionTransitionEffects {
    const mission = this.activeMission!;
    const prevRank = this.rank;

    const totalLights = this.progressLights + mission.progressLights;
    const ringPromotions = Math.floor(totalLights / 18);
    this.progressLights = totalLights % 18;

    if (timeWarpDeltaRank === -1) {
      // Backward Time Warp demotes 1 Rank (e.g. Fleet Admiral -> Admiral, Admiral -> Commodore, min Cadet)
      this.rank = Math.max(1, prevRank - 1);
    } else {
      this.rank = Math.min(9, prevRank + ringPromotions + (timeWarpDeltaRank === 1 ? 1 : 0));
    }

    this.activeMission = null;
    this.stepIndex = 0;
    this.stepProgress = 0;
    this.targetLit[0] = false;
    this.targetLit[1] = false;
    this.targetLit[2] = false;
    this.queuedSlot = 'top';

    return {
      completed: {
        mission,
        rewardPoints: mission.rewardPoints,
        progressLightsAwarded: mission.progressLights,
        raisesCenterPost: Boolean(mission.raisesCenterPost),
        rankChanged: this.rank - prevRank,
        newRank: this.rank,
        newRankName: getRankName(this.rank),
      },
    };
  }

  private clearSelectionAndActive(): void {
    this.targetLit[0] = false;
    this.targetLit[1] = false;
    this.targetLit[2] = false;
    this.queuedSlot = 'top';
    this.activeMission = null;
    this.stepIndex = 0;
    this.stepProgress = 0;
  }

  public getSnapshot(): MissionSnapshot {
    const s = this.snapshot;
    s.rank = this.rank;
    s.rankName = getRankName(this.rank);
    s.progressLights = this.progressLights;
    s.queuedSlot = this.queuedSlot;

    if (this.queuedSlot !== null && this.activeMission === null) {
      const qm = getMissionForRankAndSlot(this.rank, this.queuedSlot);
      s.queuedMissionId = qm.id;
      s.queuedMissionName = qm.name;
    } else {
      s.queuedMissionId = null;
      s.queuedMissionName = null;
    }

    if (this.activeMission !== null) {
      const step = this.activeMission.steps[this.stepIndex] ?? this.activeMission.steps[0];
      s.activeMissionId = this.activeMission.id;
      s.activeMissionName = this.activeMission.name;
      s.stepIndex = this.stepIndex;
      s.stepCount = this.activeMission.steps.length;
      s.stepProgress = this.stepProgress;
      s.stepTarget = step.targetCount;
      s.stepObjective = step.objective;
      s.lampTarget = step.lampTarget;
    } else {
      s.activeMissionId = null;
      s.activeMissionName = null;
      s.stepIndex = 0;
      s.stepCount = 0;
      s.stepProgress = 0;
      s.stepTarget = 0;
      s.stepObjective = null;
      s.lampTarget = 'none';
    }

    return s;
  }
}
