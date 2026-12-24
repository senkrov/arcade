import {
  BaseArcadeCrtAdapter,
  type ArcadeCrtAdapterInitOptions,
  type ArcadeCrtAttractRenderer,
  type ArcadeCrtSnapshot,
} from '../core';
import type { MachineManifest } from '../../machines/registry';
import { VideoPokerEngine } from './VideoPokerEngine';
import { renderVideoPokerFrame } from './VideoPokerRenderer';
import type { VideoPokerAudioEvent } from './types';

export const VIDEO_POKER_HIGHSCORE_STORAGE_KEY = 'video_poker_highscores_v1';

/**
 * Create the full Machine SDK v2 `BaseArcadeCrtAdapter` wrapping `VideoPokerEngine` + `VideoPokerRenderer`
 * (zero Rapier physics, 60 Hz deterministic simulation, Esc auto-pause, D1 Cash-Out telemetry).
 */
export function createVideoPokerAdapter(
  manifest: MachineManifest,
  options?: ArcadeCrtAdapterInitOptions,
): BaseArcadeCrtAdapter<VideoPokerAudioEvent> {
  const engine = new VideoPokerEngine({
    seed: options?.seed ?? 19940906,
    renderCallback: renderVideoPokerFrame,
  });
  return new BaseArcadeCrtAdapter<VideoPokerAudioEvent>(
    manifest,
    engine,
    VIDEO_POKER_HIGHSCORE_STORAGE_KEY,
    options,
  );
}

let sharedShellAttractEngine: VideoPokerEngine | null = null;
let lastShellAttractTimeSec = -1;

const SHELL_ATTRACT_SNAPSHOT: ArcadeCrtSnapshot = {
  machineState: 'IDLE',
  cameraMode: 'ARCADE',
  score: 0,
  lastScore: 0,
  lastRunDurationMs: 0,
  lastRank: null,
  awaitingNameEntry: false,
  runElapsedMs: 0,
  pausedDurationMs: 0,
  livesRemaining: 1,
  maxLivesDisplay: 1,
  stage: 1,
  attractElapsedSec: 0,
  highScores: [],
  isPaused: false,
  autoFireEnabled: false,
  shotsFired: 0,
  hits: 0,
  challengingStagesCleared: 0,
  dualFighterRescues: 0,
};

/**
 * Live 15 Hz Lobby Attract Mode renderer for unhydrated `SHELL` bays:
 * alternates cleanly between the Cobalt-Blue Multi-Game Menu and demo winning poker hands!
 */
export const renderVideoPokerShellAttract: ArcadeCrtAttractRenderer = (
  ctx,
  width,
  height,
  timeSec,
  highScore,
) => {
  if (!sharedShellAttractEngine) {
    sharedShellAttractEngine = new VideoPokerEngine({
      seed: 19941225,
      renderCallback: renderVideoPokerFrame,
    });
    lastShellAttractTimeSec = timeSec;
  } else if (timeSec < lastShellAttractTimeSec) {
    lastShellAttractTimeSec = timeSec;
  } else if (timeSec > lastShellAttractTimeSec) {
    const dt = Math.min(0.1, timeSec - lastShellAttractTimeSec);
    lastShellAttractTimeSec = timeSec;
    sharedShellAttractEngine.stepAttract(dt);
  }

  SHELL_ATTRACT_SNAPSHOT.attractElapsedSec = timeSec;
  SHELL_ATTRACT_SNAPSHOT.highScores =
    highScore > 0
      ? [{ name: 'HI', score: highScore, runDurationMs: 0, dateSet: '' }]
      : [];
  sharedShellAttractEngine.renderToCanvas(ctx, width, height, SHELL_ATTRACT_SNAPSHOT, 'SHELL');
};
