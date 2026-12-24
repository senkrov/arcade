import {
  BaseArcadeCrtAdapter,
  type ArcadeCrtAdapterInitOptions,
  type ArcadeCrtAttractRenderer,
  type ArcadeCrtSnapshot,
} from '../core';
import type { MachineManifest } from '../../machines/registry';
import { GalagaEngine } from './GalagaEngine';
import { renderGalagaFrame } from './GalagaRenderer';
import type { GalagaAudioEvent } from './galagaSpec';

export const GALAGA_HIGHSCORE_STORAGE_KEY = 'galaga_1981_highscores_v1';

/**
 * Create the full Machine SDK v2 `BaseArcadeCrtAdapter` wrapping `GalagaEngine` + `GalagaRenderer`
 * (zero Rapier physics, 60 Hz deterministic simulation, Esc auto-pause, D1 telemetry).
 */
export function createGalagaAdapter(
  manifest: MachineManifest,
  options?: ArcadeCrtAdapterInitOptions,
): BaseArcadeCrtAdapter<GalagaAudioEvent> {
  const engine = new GalagaEngine({
    seed: options?.seed ?? 198109,
    renderCallback: renderGalagaFrame,
  });
  return new BaseArcadeCrtAdapter<GalagaAudioEvent>(
    manifest,
    engine,
    GALAGA_HIGHSCORE_STORAGE_KEY,
    options,
  );
}

// Lightweight shared autonomous AI demo engine for unhydrated `SHELL` Lobby bays (15 Hz!)
let sharedShellAttractEngine: GalagaEngine | null = null;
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
  livesRemaining: 3,
  maxLivesDisplay: 5,
  stage: 1,
  attractElapsedSec: 0,
  highScores: [],
  isPaused: false,
  autoFireEnabled: true,
  shotsFired: 0,
  hits: 0,
  challengingStagesCleared: 0,
  dualFighterRescues: 0,
};

/**
 * Live autonomous Lobby Attract Mode renderer for unhydrated `SHELL` bays:
 * renders real swooping Bézier formations and an AI Starfighter dodging & shooting!
 */
export const renderGalagaShellAttract: ArcadeCrtAttractRenderer = (
  ctx,
  width,
  height,
  timeSec,
  highScore,
) => {
  if (!sharedShellAttractEngine) {
    sharedShellAttractEngine = new GalagaEngine({
      seed: 19810920,
      isAttractChild: true,
      renderCallback: renderGalagaFrame,
    });
    sharedShellAttractEngine.startNewRun();
    for (let i = 0; i < 140; i++) {
      sharedShellAttractEngine.stepAttract(1 / 60);
    }
    lastShellAttractTimeSec = timeSec;
  } else if (timeSec < lastShellAttractTimeSec) {
    // Clock rewound after eviction/restart — resync cleanly instead of freezing attract mode!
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
