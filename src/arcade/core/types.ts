import type { CameraMode, MachineState } from '../../game/GameStateMachine';
import type { HighScoreEntry, ScoreSubmissionMeta } from '../../game/HighScoreStore';
import type { HudFeatureChip, HudProgressPip, HudScoreFeedItem } from '../../ui/holographicTypes';

export interface ArcadeCrtInputState {
  /** Digital horizontal movement axis (-1 left, 0 neutral, +1 right) */
  moveX: number;
  /** Digital vertical movement axis (-1 up, 0 neutral, +1 down — reserved for 4-way/8-way cabinets) */
  moveY: number;
  /** Normalized relative touch drag delta in [-1..+1] of playfield width consumed per fixed step */
  dragDeltaX: number;
  /** True while fire button / key is actively held */
  fireHeld: boolean;
  /** Rising edge fire pulse (cleared after each fixed step) */
  fireJustPressed: boolean;
  /** Auto-fire toggle (ON by default on touch, OFF by default on desktop) */
  autoFireEnabled: boolean;
}

export interface ArcadeCrtAudioEvent {
  readonly source: 'arcade_crt';
  readonly type: string;
  readonly points?: number;
  readonly label?: string;
  readonly tone?: 'accent' | 'gold' | 'emerald' | 'crimson';
  readonly panX?: number;
  readonly variant?: number;
}

export interface ArcadeCrtSnapshot {
  machineState: MachineState;
  cameraMode: CameraMode;
  score: number;
  lastScore: number;
  lastRunDurationMs: number;
  lastRank: number | null;
  awaitingNameEntry: boolean;
  runElapsedMs: number;
  pausedDurationMs: number;
  livesRemaining: number;
  maxLivesDisplay: number;
  stage: number;
  attractElapsedSec: number;
  highScores: HighScoreEntry[];
  isPaused: boolean;
  autoFireEnabled: boolean;
  shotsFired: number;
  hits: number;
  challengingStagesCleared: number;
  dualFighterRescues: number;
}

export interface ArcadeCrtHudDetails {
  multiplier: number;
  multiplierLabel: string;
  hideMultiplierWhenBase?: boolean;
  livesLabel: string;
  extraLifeLabel?: string;
  idleModifierText?: string;
  headline: string;
  subtext: string | null;
  touchHeadline?: string;
  touchSubtext?: string | null;
  isEventCallout: boolean;
  progressLabel: string;
  progressPips: readonly HudProgressPip[];
  secondaryLabel: string;
  secondaryValue: string;
  featureChips: readonly HudFeatureChip[];
  scoreFeed?: readonly HudScoreFeedItem[];
}

export interface ArcadeCrtGameEngine<TEvent extends ArcadeCrtAudioEvent = ArcadeCrtAudioEvent> {
  readonly logicalWidth: number;
  readonly logicalHeight: number;

  /** Reset all entities and begin a brand-new arcade run (Stage 1). */
  startNewRun(): void;

  /** Step one deterministic fixed-timestep frame (typically `1 / 60` s) during active play. */
  stepFixed(dt: number, input: Readonly<ArcadeCrtInputState>): readonly TEvent[];

  /** Advance lightweight attract-mode animation when `IDLE` or `GAME_OVER`. */
  stepAttract(dt: number): void;

  /** Render either active gameplay, paused frame, game over summary, or live Lobby attract mode. */
  renderToCanvas(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    state: Readonly<ArcadeCrtSnapshot>,
    tier: 'SHELL' | 'FULL',
  ): void;

  /** Current live score from simulation. */
  getScore(): number;
  /** Remaining fighters/lives (including currently active ship). */
  getLivesRemaining(): number;
  /** Maximum ship icons to display in HUD orb strip. */
  getMaxLivesDisplay(): number;
  /** Current stage / wave number (1-indexed). */
  getStage(): number;
  /** True once the simulation has reached terminal Game Over (all lives spent). */
  isRunFinished(): boolean;
  /** Optional: true while showing a pre-Game-Over results tally screen that should finalize rather than pause on Esc. */
  isTerminalTally?(): boolean;
  /** Optional: immediately complete any terminal results tally so Game Over finalization runs without delay. */
  finishTerminalTally?(): void;
  /** Optional: clear transient buffered input momentum (e.g., touch drag carryover) on pause / step-back. */
  resetTransientInputs?(): void;
  /** Optional telemetry metadata submitted alongside verified D1 score requests. */
  getTelemetryMeta(): ScoreSubmissionMeta;
  /** Populate machine-specific HUD descriptor cleanly without unnecessary allocations. */
  getHudDetails(state: Readonly<ArcadeCrtSnapshot>): ArcadeCrtHudDetails;
  /** Visual stick tilt in [-1..+1] for live 3D joystick animation on the upright cabinet. */
  getVisualStickX(): number;
  /** Visual fire cap depression flag for live 3D button animation on the upright cabinet. */
  getVisualFirePressed(): boolean;
  /** Optional named 3D cabinet button cap depression flags (e.g. `BtnCap_Hold1`..`BtnCap_DealDraw`). */
  getVisualButtons?(): Readonly<Record<string, boolean>>;
  /** Optional normalized `[0..1, 0..1]` CRT touchscreen / mouse hit handler (`u` left->right, `v` top->bottom). */
  onCrtPointerDown?(u: number, v: number): boolean;
  /** Optional discrete cabinet button / keyboard hotkey action handler (e.g. `'hold_0'`, `'deal_draw'`). */
  onArcadeAction?(action: string): boolean;

  dispose?(): void;
}

export interface ArcadeCrtRenderPayload {
  readonly kind: 'arcade_crt';
  readonly machineId: string;
  readonly game: ArcadeCrtSnapshot;
  readonly logicalWidth: number;
  readonly logicalHeight: number;
  readonly stickX: number;
  readonly firePressed: boolean;
  readonly buttonStates?: Readonly<Record<string, boolean>>;
  readonly getFrameRevision: () => number;
  readonly renderFrame: (
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    tier: 'SHELL' | 'FULL',
  ) => void;
}
