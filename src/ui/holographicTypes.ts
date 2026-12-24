import type { MachineControlScheme } from '../machines/registry';

export interface HudLeaderboardEntry {
  name: string;
  score: number;
  runDurationMs: number;
  dateSet: string;
}

export interface HudProgressPip {
  lit: boolean;
  label?: string;
  color?: string;
  blinking?: boolean;
}

export type HudFeatureChipTone = 'accent' | 'gold' | 'emerald' | 'crimson';

export interface HudFeatureChip {
  label: string;
  tone?: HudFeatureChipTone;
}

export interface HudScoreFeedItem {
  id: number;
  label: string;
  points: number;
  multiplier?: number;
  tone?: HudFeatureChipTone;
  /** Playfield-space 2D coordinates (meters in playfieldRoot local X/Z) where the event occurred */
  playfieldX?: number;
  playfieldY?: number;
  /** Optional playfield elevation in meters (elevated ramp/deck) */
  playfieldHeight?: number;
}

export type PlayfieldProjector = (
  machineId: string,
  playfieldX: number,
  playfieldY: number,
  playfieldHeight?: number,
  out?: { x: number; y: number },
) => { x: number; y: number } | null;

export interface HolographicHudState {
  cameraMode: 'ARCADE' | 'PLAY';
  machineId: string;
  machineTitle: string;
  machineSubtitle: string;
  accentHex: string;       // e.g. '#38bdf8' or '#fbbf24'
  accentGlowRgba: string;  // e.g. 'rgba(56, 189, 248, 0.38)'
  canCyclePrev: boolean;
  canCycleNext: boolean;

  gameState: 'IDLE' | 'PLAYING' | 'BALL_SERVE_DELAY' | 'PAUSED' | 'GAME_OVER';
  score: number;
  multiplier: number;
  multiplierLabel?: string; // e.g. 'SCORE MOD', 'BONUS MOD', or 'STAGE'
  hideMultiplierWhenBase?: boolean;
  ballNumber: number;      // 1..N (pinball active ball index OR arcade-crt spent-to-active orb index)
  totalBalls: number;      // 3..6
  ballSaveActive: boolean;
  extraBalls: number;
  /** Optional custom status-strip labels for non-pinball upright arcade cabinets */
  livesLabel?: string;       // default 'BALL' (e.g. 'SHIPS')
  extraLifeLabel?: string;   // default 'EXTRA BALL' (e.g. 'EXTRA SHIP')
  idleModifierText?: string; // default 'STANDARD SCORING' (e.g. 'SINGLE FIGHTER')
  featureChips?: readonly HudFeatureChip[];
  /** Optional single compact right pill badge for the telemetry card header (e.g. SHOOT LEFT RAMP or 4 / 8). */
  deckBadge?: HudFeatureChip | null;
  /** Optional compact active perk pills rendered in the existing pill slot without overwriting mission title/objective. */
  deckPerks?: readonly HudFeatureChip[];
  /** Optional persistent rank badge rendered alongside SCORE MOD / ball dots (e.g. 'RANK: CADET'). */
  rankLabel?: string | null;
  /** Optional visual mode on the Telemetry Card ('queued' = amber border, 'active' = cyan/green border). */
  missionCardMode?: 'default' | 'queued' | 'active';
  /** Optional 0..1 mission progress fill rendered as a slim 3px bar along the card inner edge. */
  missionProgressRatio?: number | null;
  scoreFeed?: readonly HudScoreFeedItem[];

  headline: string;
  subtext: string | null;
  touchHeadline?: string;
  touchSubtext?: string | null;
  isEventCallout: boolean;
  progressLabel: string;   // e.g. 'FUEL', 'FLUGELHEIM LOCK', or 'WAVE'
  progressPips: HudProgressPip[];
  secondaryLabel: string;  // e.g. 'BONUS', 'BATCAVE RAMP', or 'ACCURACY'
  secondaryValue: string;  // e.g. '10,000', '1,000,000 PTS', or '78%'

  leaderboard: HudLeaderboardEntry[];
  projectedRank: number | null; // 1..10 live pace or final rank

  awaitingNameEntry: boolean;
  achievedRank: number | null;
  finalScore: number;

  /** Optional playfield / arcade control hints for touch/mobile overlays */
  controlScheme?: MachineControlScheme;
  autoFireEnabled?: boolean;
  isPaused?: boolean;
  ballInShooterLane?: boolean;
  plungerCharge?: number;
  tilted?: boolean;
}

export interface HolographicHudCallbacks {
  onSubmitName: (name: string) => void;
  onSkipName: () => void;
  onStepBackToArcade: () => void;
  onArcadePrev: () => void;
  onArcadeNext: () => void;
  onArcadePlay: () => void;
  onToggleMute?: () => void;
  onToggleTouchHelp?: () => void;
}
