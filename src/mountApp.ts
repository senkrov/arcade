import { SharedAudioContextManager } from './audio/AudioContextManager';
import { SoundEngine } from './audio/SoundEngine';
import { BatmanAudioEngine } from './audio/batmanAudio';
import { GalagaAudioEngine } from './audio/galagaAudio';
import { VideoPokerAudioEngine } from './audio/videoPokerAudio';
import { InputController } from './game/InputController';
import {
  ArcadeHub,
  MACHINE_REGISTRY,
  getMachineManifest,
  getManifestMachineKind,
  type AnyMachineEvent,
  type MachineId,
} from './machines/ArcadeHub';
import { buildMachinePath, resolveMachineFromPathname } from './machines/registry';
import { ensureRapierInitialized } from './physics/PinballPhysics';
import type { BatmanPhysicsEvent } from './physics/batmanTypes';
import type { PhysicsEvent } from './physics/types';
import {
  ArcadeScene,
  type GraphicsQualityPreset,
  type RendererInfoSnapshot,
} from './scene/ArcadeScene';
import { HolographicHud } from './ui/HolographicHud';
import { TouchControls, type TouchControlsSyncState } from './ui/TouchControls';
import { detectDeviceMode, triggerHaptic } from './ui/deviceMode';

export type QualityPreset = GraphicsQualityPreset;
export type { GraphicsQualityPreset };

/**
 * Pluggable audio engine port for `arcade-crt` (and future) arcade cabinets sharing
 * `SharedAudioContextManager` without coupling to pinball-specific engines.
 */
export interface MachineAudioPort {
  unlock(): void;
  handleEvent?(event: AnyMachineEvent): void;
  setActiveForPlayer?(active: boolean): void;
  onRunStarted?(): void;
  update?(dt: number, active: boolean): void;
  dispose(): void;
}

export type MachineAudioPortFactory = (
  audioManager: SharedAudioContextManager,
) => MachineAudioPort;

const ARCADE_AUDIO_FACTORIES = new Map<MachineId, MachineAudioPortFactory>([
  ['galaga_1981', (audioManager) => new GalagaAudioEngine(audioManager)],
  ['video_poker', (audioManager) => new VideoPokerAudioEngine(audioManager)],
]);

/** Register a Web Audio engine factory for a Machine SDK v2 cabinet (e.g. `galaga_1981`). */
export function registerMachineAudioFactory(
  machineId: MachineId,
  factory: MachineAudioPortFactory,
): void {
  ARCADE_AUDIO_FACTORIES.set(machineId, factory);
}

export interface MountOptions {
  basePath?: string;
  syncUrl?: boolean;
  onExit?: () => void;
  quality?: GraphicsQualityPreset;
  /** Max simultaneously hydrated FULL_PLAY_RIG machines before evicting cold IDLE bays to ATTRACT_SHELL (default `2`) */
  maxHydratedMachines?: number;
}

export interface ArcadeInstance {
  unmount: () => void;
  ready: Promise<void>;
  getDiagnostics?: () => RendererInfoSnapshot | null;
}

const QUALITY_STORAGE_KEY = 'arcade_quality';
const MUTE_STORAGE_KEY = 'arcade_muted';

function isGraphicsQualityPreset(val: unknown): val is GraphicsQualityPreset {
  return val === 'balanced' || val === 'crisp' || val === 'eco';
}

function readSavedQualityPreset(defaultPreset: GraphicsQualityPreset): GraphicsQualityPreset {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const saved = window.localStorage.getItem(QUALITY_STORAGE_KEY);
      if (isGraphicsQualityPreset(saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore storage access errors in restricted sandbox/iframe contexts
  }
  return defaultPreset;
}

function saveQualityPreset(preset: GraphicsQualityPreset): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(QUALITY_STORAGE_KEY, preset);
    }
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function readSavedMutedState(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}

function saveMutedState(muted: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
    }
  } catch {
    // Ignore storage errors
  }
}

export function mountArcade(
  container: HTMLElement,
  options?: MountOptions,
): ArcadeInstance {
  const basePath = options?.basePath ?? '';
  const shouldSyncUrl = options?.syncUrl ?? true;
  const initialDevice = detectDeviceMode(container.clientWidth, container.clientHeight);
  const defaultQuality: GraphicsQualityPreset = initialDevice.isTouch ? 'eco' : 'balanced';
  let activeQuality: GraphicsQualityPreset =
    options?.quality ?? readSavedQualityPreset(defaultQuality);
  let activeMuted = readSavedMutedState();
  const maxHydratedMachines = options?.maxHydratedMachines ?? 2;

  let unmounted = false;
  let rafId: number | null = null;
  let audioUnlockAttached = false;
  let popStateAttached = false;
  let onlineListenerAttached = false;
  let viewportSyncAttached = false;
  let onViewportSync: (() => void) | null = null;

  let audioManager: SharedAudioContextManager | null = null;
  let sound1: SoundEngine | null = null;
  let sound2: BatmanAudioEngine | null = null;
  const arcadeAudioPorts = new Map<MachineId, MachineAudioPort>();
  let hub: ArcadeHub | null = null;
  let hud: HolographicHud | null = null;
  let touchControls: TouchControls | null = null;
  let scene: ArcadeScene | null = null;
  let input: InputController | null = null;
  let onPopState: (() => void) | null = null;
  let onOnline: (() => void) | null = null;
  let rapierReady = false;
  let rapierPromise: Promise<void> | null = null;
  let navRequestSeq = 0;
  let dynamicTouchSynced = initialDevice.isTouch;
  let userToggledAutoFire = false;

  const ensureRapierLoaded = (): Promise<void> => {
    if (rapierReady) return Promise.resolve();
    if (!rapierPromise) {
      rapierPromise = ensureRapierInitialized().then(() => {
        rapierReady = true;
      });
    }
    return rapierPromise;
  };

  const touchSyncContainer: TouchControlsSyncState = {
    cameraMode: 'ARCADE',
    isControlling: false,
    ballInShooterLane: false,
    plungerCharge: 0,
    awaitingNameEntry: false,
    accentHex: '#38bdf8',
    accentGlowRgba: 'rgba(56, 189, 248, 0.42)',
    controlScheme: 'pinball',
    autoFireEnabled: initialDevice.isTouch,
  };

  const detachAudioUnlockListeners = (): void => {
    if (!audioUnlockAttached || typeof window === 'undefined') return;
    window.removeEventListener('pointerdown', unlockAllAudio);
    window.removeEventListener('touchstart', unlockAllAudio);
    window.removeEventListener('touchend', unlockAllAudio);
    window.removeEventListener('click', unlockAllAudio);
    window.removeEventListener('keydown', unlockAllAudio);
    audioUnlockAttached = false;
  };

  const unlockAllAudio = (): void => {
    if (unmounted) return;
    audioManager?.unlock();
    sound1?.unlock();
    sound2?.unlock();
    for (const port of arcadeAudioPorts.values()) {
      port.unlock();
    }
    if (audioUnlockAttached && Boolean(audioManager?.getReadyContext())) {
      detachAudioUnlockListeners();
    }
  };

  const syncUrlToState = (mode: 'ARCADE' | 'PLAY', machineId: MachineId): void => {
    if (!shouldSyncUrl || typeof window === 'undefined') return;
    try {
      const targetPath = buildMachinePath(mode, machineId, basePath);
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ mode, machineId }, '', targetPath);
      }
    } catch {
      // Ignore history API errors in restricted iframe/sandbox contexts
    }
  };

  const cleanup = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    detachAudioUnlockListeners();
    if (popStateAttached && onPopState && typeof window !== 'undefined') {
      window.removeEventListener('popstate', onPopState);
      popStateAttached = false;
    }
    onPopState = null;

    if (onlineListenerAttached && onOnline && typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      onlineListenerAttached = false;
    }
    onOnline = null;

    if (viewportSyncAttached && onViewportSync && typeof window !== 'undefined') {
      window.removeEventListener('resize', onViewportSync);
      window.removeEventListener('orientationchange', onViewportSync);
      if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
        window.visualViewport.removeEventListener('resize', onViewportSync);
        window.visualViewport.removeEventListener('scroll', onViewportSync);
      }
      viewportSyncAttached = false;
    }
    onViewportSync = null;

    if (touchControls) {
      touchControls.dispose();
      touchControls = null;
    }
    if (input) {
      input.detach();
      input = null;
    }
    if (hud) {
      hud.dispose();
      hud = null;
    }
    if (scene) {
      scene.dispose();
      scene = null;
    }
    if (hub) {
      hub.releaseAllInputs();
      hub.dispose();
      hub = null;
    }
    if (sound1) {
      sound1.dispose();
      sound1 = null;
    }
    if (sound2) {
      sound2.dispose();
      sound2 = null;
    }
    for (const port of arcadeAudioPorts.values()) {
      port.dispose();
    }
    arcadeAudioPorts.clear();
    if (audioManager) {
      void audioManager.dispose();
      audioManager = null;
    }
  };

  const unmount = (): void => {
    if (unmounted) return;
    unmounted = true;
    cleanup();
  };

  const ready = (async (): Promise<void> => {
    try {
      if (unmounted) return;

      const initialDeepLinkMachine =
        (shouldSyncUrl || Boolean(options?.basePath)) && typeof window !== 'undefined'
          ? resolveMachineFromPathname(window.location.pathname, basePath)
          : null;

      // Only await Rapier WASM upfront when the initially focused bay is a pinball machine;
      // deep-linking directly into an `arcade-crt` cabinet boots with zero Rapier overhead.
      const initialFocusCandidate = initialDeepLinkMachine ?? MACHINE_REGISTRY[0]?.id;
      const initialFocusKind = initialFocusCandidate
        ? getManifestMachineKind(getMachineManifest(initialFocusCandidate))
        : 'pinball';
      if (initialFocusKind === 'pinball') {
        await ensureRapierLoaded();
        if (unmounted) return;
      }

      const activeHub = new ArcadeHub({
        deferHighScoreSave: true,
        lazyPhysics: true,
        maxHydratedMachines,
        initialFocusedId: initialDeepLinkMachine ?? undefined,
        defaultArcadeAutoFire: initialDevice.isTouch,
      });
      hub = activeHub;
      void activeHub.syncAllHighScoresFromServer();

      if (typeof window !== 'undefined') {
        onViewportSync = () => {
          if (unmounted || typeof document === 'undefined') return;
          const vh =
            window.visualViewport && window.visualViewport.height > 0
              ? window.visualViewport.height
              : window.innerHeight;
          if (vh > 0) {
            document.documentElement?.style?.setProperty('--app-vh', `${Math.round(vh)}px`);
          }
        };
        onViewportSync();
        window.addEventListener('resize', onViewportSync);
        window.addEventListener('orientationchange', onViewportSync);
        if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
          window.visualViewport.addEventListener('resize', onViewportSync);
          window.visualViewport.addEventListener('scroll', onViewportSync);
        }
        viewportSyncAttached = true;

        onOnline = () => {
          if (!unmounted && hub) {
            void hub.syncAllHighScoresFromServer();
          }
        };
        window.addEventListener('online', onOnline);
        onlineListenerAttached = true;
      }

      const activeAudioManager = new SharedAudioContextManager();
      activeAudioManager.setMuted(activeMuted);
      audioManager = activeAudioManager;

      const activeSound1 = new SoundEngine(activeAudioManager);
      sound1 = activeSound1;
      activeSound1.preload();

      const activeSound2 = new BatmanAudioEngine(activeAudioManager);
      sound2 = activeSound2;
      void activeSound2.loadManifests().then(() => {
        if (unmounted || hub !== activeHub) return;
        activeHub.setMachineAudioProfileBanner(
          'batman_1991',
          activeSound2.getActiveProfileLabel(),
          false,
        );
      });

      // Instantiate any registered SDK v2 upright CRT audio engines sharing the single AudioContext
      for (const manifest of activeHub.getManifests()) {
        const audioFactory = ARCADE_AUDIO_FACTORIES.get(manifest.id);
        if (audioFactory) {
          arcadeAudioPorts.set(manifest.id, audioFactory(activeAudioManager));
        }
      }

      if (typeof window !== 'undefined') {
        window.addEventListener('pointerdown', unlockAllAudio, { passive: true });
        window.addEventListener('touchstart', unlockAllAudio, { passive: true });
        window.addEventListener('touchend', unlockAllAudio, { passive: true });
        window.addEventListener('click', unlockAllAudio, { passive: true });
        window.addEventListener('keydown', unlockAllAudio, { passive: true });
        audioUnlockAttached = true;
      }

      const cycleHallFocus = (delta: -1 | 1): void => {
        if (unmounted || !hub || hub.getCameraMode() !== 'ARCADE') return;
        unlockAllAudio();
        const reqSeq = ++navRequestSeq;
        if (!rapierReady) {
          const manifests = hub.getManifests();
          const curIdx = manifests.findIndex((m) => m.id === hub!.getFocusedMachineId());
          const nextManifest =
            manifests[((curIdx >= 0 ? curIdx : 0) + delta + manifests.length) % manifests.length];
          if (nextManifest && getManifestMachineKind(nextManifest) === 'pinball') {
            void ensureRapierLoaded().then(() => {
              if (!unmounted && hub && reqSeq === navRequestSeq && hub.getCameraMode() === 'ARCADE') {
                const nextId = hub.cycleFocus(delta);
                void scene?.hydrateMachineRig?.(nextId, hub.getSnapshot());
              }
            });
            return;
          }
        }
        const nextId = hub.cycleFocus(delta);
        void scene?.hydrateMachineRig?.(nextId, hub.getSnapshot());
      };

      const selectCabinet = (id: MachineId, pushUrl = true): void => {
        if (unmounted || !hub || hub.isAwaitingHighScoreName()) return;
        unlockAllAudio();
        const reqSeq = ++navRequestSeq;
        if (!rapierReady && getManifestMachineKind(getMachineManifest(id)) === 'pinball') {
          void ensureRapierLoaded().then(() => {
            if (!unmounted && reqSeq === navRequestSeq) {
              selectCabinet(id, pushUrl);
            }
          });
          return;
        }
        input?.resetPressedState();
        touchControls?.releaseAllActivePointers();
        const { startedNewRun } = hub.selectMachine(id);
        void scene?.hydrateMachineRig?.(id, hub.getSnapshot());
        sound1?.setActiveForPlayer(id === 'space_cadet');
        sound2?.setActiveForPlayer(id === 'batman_1991');
        for (const [portId, port] of arcadeAudioPorts.entries()) {
          port.setActiveForPlayer?.(portId === id);
        }
        if (pushUrl) {
          syncUrlToState('PLAY', id);
        }
        void hub.syncAllHighScoresFromServer();
        if (startedNewRun) {
          if (id === 'space_cadet') sound1?.playNewGame();
          else if (id === 'batman_1991') sound2?.playBallServe();
          else arcadeAudioPorts.get(id)?.onRunStarted?.();
        }
      };

      const stepBackToHall = (pushUrl = true): void => {
        if (unmounted || !hub) return;
        if (hub.isAwaitingHighScoreName()) {
          hub.skipHighScoreName();
          return;
        }
        navRequestSeq += 1;
        input?.resetPressedState();
        touchControls?.releaseAllActivePointers();
        hub.stepBackToArcade();
        sound1?.setActiveForPlayer(false);
        sound2?.setActiveForPlayer(false);
        for (const port of arcadeAudioPorts.values()) {
          port.setActiveForPlayer?.(false);
        }
        if (pushUrl) {
          syncUrlToState('ARCADE', hub.getFocusedMachineId());
        }
      };

      const toggleMute = (): void => {
        if (unmounted || !audioManager) return;
        unlockAllAudio();
        activeMuted = audioManager.toggleMuted();
        saveMutedState(activeMuted);
        hud?.setMuted(activeMuted);
      };

      const activeHud = new HolographicHud(
        container,
        {
          onSubmitName: (name) => {
            if (unmounted || !hub) return;
            void hub.submitHighScoreName(name);
          },
          onSkipName: () => {
            if (unmounted || !hub) return;
            hub.skipHighScoreName();
          },
          onStepBackToArcade: () => {
            stepBackToHall(true);
          },
          onArcadePrev: () => {
            cycleHallFocus(-1);
          },
          onArcadeNext: () => {
            cycleHallFocus(1);
          },
          onArcadePlay: () => {
            if (!unmounted && hub) {
              if (hub.getCameraMode() === 'ARCADE') {
                selectCabinet(hub.getFocusedMachineId(), true);
              } else if (!hub.isControllingMachine() && !hub.isAwaitingHighScoreName()) {
                selectCabinet(hub.getActiveMachineId(), false);
              }
            }
          },
          onToggleMute: () => {
            toggleMute();
          },
          onToggleTouchHelp: () => {
            touchControls?.toggleHintOverlay();
          },
        },
        {
          initialQuality: activeQuality,
          initialMuted: activeMuted,
          isTouch: initialDevice.isTouch,
          projectPlayfieldPoint: (machineId, x, y, height, out) =>
            scene?.projectPlayfieldPoint(machineId as MachineId, x, y, height, out) ?? null,
          onQualityChange: (nextPreset) => {
            if (unmounted) return;
            activeQuality = nextPreset;
            saveQualityPreset(nextPreset);
            scene?.setQualityPreset(nextPreset);
          },
        },
      );
      hud = activeHud;

      const createdScene = await ArcadeScene.create(
        container,
        (clickedId) => selectCabinet(clickedId, true),
        () =>
          !unmounted &&
          Boolean(hud) &&
          Boolean(hub) &&
          !hud!.isNameInputFocused() &&
          !hud!.isMobileLeaderboardOpen() &&
          !hub!.isAwaitingHighScoreName() &&
          (hub!.getCameraMode() === 'ARCADE' || !hub!.isControllingMachine()),
        {
          quality: activeQuality,
          maxHydratedMachines,
          initialFocusedId: initialDeepLinkMachine ?? undefined,
          measureHudSafeRect: (vw, vh) => hud?.measurePlaySafeRect(vw, vh) ?? null,
          canInteractPlayRig: () =>
            !unmounted &&
            Boolean(hud) &&
            Boolean(hub) &&
            !hud!.isNameInputFocused() &&
            !hud!.isMobileLeaderboardOpen() &&
            !hub!.isAwaitingHighScoreName() &&
            hub!.getCameraMode() === 'PLAY' &&
            hub!.isControllingMachine() &&
            hub!.getActiveControlScheme() === 'video-poker',
          onPlayRigInteraction: (_machineId, hit) => {
            if (unmounted || !hub) return;
            unlockAllAudio();
            if (hit.kind === 'crt') {
              if (hub.handleCrtPointerDown(hit.u, hit.v)) {
                triggerHaptic(10, initialDevice.isTouch);
              }
            } else {
              if (hub.triggerArcadeAction(hit.action)) {
                triggerHaptic(12, initialDevice.isTouch);
              }
            }
          },
        },
      );

      if (unmounted) {
        createdScene.dispose();
        cleanup();
        return;
      }
      scene = createdScene;
      if (createdScene.getQualityPreset() !== activeQuality) {
        createdScene.setQualityPreset(activeQuality);
      }

      const activeTouchControls = new TouchControls(container, {
        onLeftFlipper: (pressed) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          if (!pressed && hub.isControllingMachine()) {
            if (hub.getActiveMachineId() === 'space_cadet') sound1?.playFlipperClack(false);
            else if (hub.getActiveMachineId() === 'batman_1991') sound2?.playFlipperClack(false);
          }
          hub.setLeftFlipper(pressed);
        },
        onRightFlipper: (pressed) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          if (!pressed && hub.isControllingMachine()) {
            if (hub.getActiveMachineId() === 'space_cadet') sound1?.playFlipperClack(false);
            else if (hub.getActiveMachineId() === 'batman_1991') sound2?.playFlipperClack(false);
          }
          hub.setRightFlipper(pressed);
        },
        onPlungerHeld: (held) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setPlungerHeld(held);
        },
        onPlungerPull: (charge) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setPlungerPull(charge);
        },
        onNudge: (direction) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          const res = hub.nudgeActiveMachine(direction);
          if (res.applied || res.tilted) {
            scene?.triggerNudgeShake?.(direction, res.tilted ? 1.8 : 1.0);
            if (hub.getActiveMachineId() === 'space_cadet') {
              sound1?.playNudge(res.tilted);
            } else if (hub.getActiveMachineId() === 'batman_1991') {
              sound2?.playNudge(res.tilted);
            }
            triggerHaptic(res.tilted ? [40, 30, 60] : res.warning ? [20, 20, 20] : 16, true);
          }
        },
        onArcadeCycle: (delta) => {
          cycleHallFocus(delta);
        },
        onArcadeDragDelta: (normalizedDeltaX) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          if (!userToggledAutoFire && !hub.isArcadeAutoFireEnabled()) {
            hub.setDefaultArcadeAutoFire(true);
          }
          hub.addArcadeDragDelta(normalizedDeltaX);
        },
        onArcadeMoveAxis: (axisX, axisY) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setArcadeMoveAxis(axisX, axisY);
        },
        onArcadeFireHeld: (held) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setArcadeFireHeld(held);
        },
        onArcadeToggleAutoFire: () => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          userToggledAutoFire = true;
          hub.toggleArcadeAutoFire();
        },
        onAudioUnlock: () => {
          unlockAllAudio();
        },
        canControlMachine: () => !unmounted && Boolean(hub?.isControllingMachine()),
        isTextInputActive: () =>
          unmounted || Boolean(hud?.isNameInputFocused()) || Boolean(hub?.isAwaitingHighScoreName()),
      });
      touchControls = activeTouchControls;

      // Honor initial URL deep-link when URL synchronization (or explicit basePath) is configured
      if (initialDeepLinkMachine) {
        selectCabinet(initialDeepLinkMachine, false);
      }

      if (shouldSyncUrl && typeof window !== 'undefined') {
        onPopState = () => {
          if (unmounted || !hub) return;
          // Always sync app view with browser Back/Forward even if a name-entry modal was open
          if (hub.isAwaitingHighScoreName()) {
            hub.skipHighScoreName();
          }
          const targetMachine = resolveMachineFromPathname(window.location.pathname, basePath);
          if (targetMachine) {
            selectCabinet(targetMachine, false);
          } else {
            stepBackToHall(false);
          }
        };
        window.addEventListener('popstate', onPopState);
        popStateAttached = true;
      }

      const activeInput = new InputController({
        isActive: () => !unmounted,
        isTextInputActive: () =>
          unmounted || Boolean(hud?.isNameInputFocused()) || Boolean(hub?.isAwaitingHighScoreName()),
        getControlScheme: () => hub?.getActiveControlScheme() ?? 'pinball',
        onLeftFlipper: (pressed) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          if (!pressed && hub.isControllingMachine()) {
            if (hub.getActiveMachineId() === 'space_cadet') sound1?.playFlipperClack(false);
            else if (hub.getActiveMachineId() === 'batman_1991') sound2?.playFlipperClack(false);
          }
          hub.setLeftFlipper(pressed);
        },
        onRightFlipper: (pressed) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          if (!pressed && hub.isControllingMachine()) {
            if (hub.getActiveMachineId() === 'space_cadet') sound1?.playFlipperClack(false);
            else if (hub.getActiveMachineId() === 'batman_1991') sound2?.playFlipperClack(false);
          }
          hub.setRightFlipper(pressed);
        },
        onPlunger: (held) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setPlungerHeld(held);
        },
        onArcadeMoveAxis: (axisX, axisY) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setArcadeMoveAxis(axisX, axisY);
        },
        onArcadeFire: (held) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.setArcadeFireHeld(held);
        },
        onToggleAutoFire: () => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          userToggledAutoFire = true;
          hub.toggleArcadeAutoFire();
        },
        onArcadeAction: (action) => {
          if (unmounted || !hub) return;
          unlockAllAudio();
          hub.triggerArcadeAction(action);
        },
        onEscape: () => {
          if (unmounted || !hub) return;
          if (hub.isAwaitingHighScoreName()) {
            hub.skipHighScoreName();
            return;
          }
          if (hub.getCameraMode() === 'ARCADE') {
            options?.onExit?.();
            return;
          }
          stepBackToHall(true);
        },
        canControlMachine: () => !unmounted && Boolean(hub?.isControllingMachine()),
        onArcadeCycle: (delta) => {
          cycleHallFocus(delta);
        },
        onArcadeSelect: () => {
          if (unmounted || !hub) return;
          if (hub.getCameraMode() === 'ARCADE') {
            selectCabinet(hub.getFocusedMachineId(), true);
          }
        },
        onPlayAgain: () => {
          if (
            !unmounted &&
            hub &&
            hub.getCameraMode() === 'PLAY' &&
            !hub.isControllingMachine() &&
            !hub.isAwaitingHighScoreName()
          ) {
            selectCabinet(hub.getActiveMachineId(), false);
          }
        },
        onToggleAudioProfile: () => {
          if (unmounted || !hub || !sound2) return;
          if (
            (hub.getCameraMode() === 'PLAY' && hub.getActiveMachineId() === 'batman_1991') ||
            (hub.getCameraMode() === 'ARCADE' && hub.getFocusedMachineId() === 'batman_1991')
          ) {
            unlockAllAudio();
            const label = sound2.toggleProfile();
            hub.setMachineAudioProfileBanner('batman_1991', label, true);
          }
        },
      });
      input = activeInput;
      activeInput.attach();

      const initialSnap = activeHub.getSnapshot();
      let prevState1 = initialSnap.machine1Game.machineState;
      let prevBall2 = initialSnap.machine2Game.currentBallNumber;
      let lastTimeMs: number | null = null;

      const syncUiFrame = (): void => {
        if (!hub || !hud) return;
        if (touchControls && touchControls.isTouchEnabled()) {
          hud.setTouchMode(true);
          if (!dynamicTouchSynced) {
            dynamicTouchSynced = true;
            if (!userToggledAutoFire) {
              hub.setDefaultArcadeAutoFire(true);
            }
          }
        }
        const hudState = hub.getHudState();
        hud.update(hudState);
        if (touchControls) {
          touchSyncContainer.cameraMode = hudState.cameraMode;
          touchSyncContainer.isControlling = hub.isControllingMachine();
          touchSyncContainer.ballInShooterLane = Boolean(hudState.ballInShooterLane);
          touchSyncContainer.plungerCharge = hudState.plungerCharge ?? 0;
          touchSyncContainer.awaitingNameEntry = hudState.awaitingNameEntry;
          touchSyncContainer.accentHex = hudState.accentHex;
          touchSyncContainer.accentGlowRgba = hudState.accentGlowRgba;
          touchSyncContainer.controlScheme = hudState.controlScheme ?? 'pinball';
          touchSyncContainer.autoFireEnabled = Boolean(hudState.autoFireEnabled);
          touchControls.update(touchSyncContainer);
        }
      };

      syncUiFrame();

      const tick = (nowMs: number): void => {
        if (unmounted || !hub || !scene || !hud) {
          rafId = null;
          return;
        }
        const dt = lastTimeMs === null ? 0 : (nowMs - lastTimeMs) / 1000;
        lastTimeMs = nowMs;
        const clampedDt = Math.min(Math.max(dt, 0), 0.1);

        // Step all hydrated cabinets simultaneously (pinball runs live; CRT auto-pauses cleanly on Esc)
        const { eventsByMachine } = hub.update(clampedDt);
        const snap = hub.getSnapshot();

        const isPlay = snap.cameraMode === 'PLAY';
        const activeId = snap.activeMachineId;
        const activeIsM1 = isPlay && activeId === 'space_cadet';
        const activeIsM2 = isPlay && activeId === 'batman_1991';
        sound1?.setActiveForPlayer(activeIsM1);
        sound2?.setActiveForPlayer(activeIsM2);

        const manifests = hub.getManifests();
        for (let i = 0; i < manifests.length; i++) {
          const machineId = manifests[i].id;
          const events = eventsByMachine[machineId];
          if (!events) continue;
          for (let j = 0; j < events.length; j++) {
            const evt = events[j];
            scene.triggerMachineEffects(machineId, evt);
            if (isPlay && activeId === machineId) {
              if (machineId === 'space_cadet') {
                const scEvt = evt as PhysicsEvent;
                sound1?.handlePhysicsEvent(scEvt);
                if (scEvt.type === 'ball_redeployed') {
                  sound1?.playBallServe();
                }
              } else if (machineId === 'batman_1991') {
                sound2?.handleEvent(evt as BatmanPhysicsEvent);
              } else {
                arcadeAudioPorts.get(machineId)?.handleEvent?.(evt);
              }
            }
          }
        }

        const nextState1 = snap.machine1Game.machineState;
        if (prevState1 === 'BALL_SERVE_DELAY' && nextState1 === 'PLAYING' && activeIsM1) {
          sound1?.playBallServe();
        }
        prevState1 = nextState1;

        const nextBall2 = snap.machine2Game.currentBallNumber;
        if (nextBall2 > prevBall2 && prevBall2 > 0 && activeIsM2) {
          sound2?.playBallServe();
        }
        prevBall2 = nextBall2;

        if (activeIsM1) sound1?.updatePlungerPull(snap.machine1Physics.plungerCharge);
        if (activeIsM2) sound2?.updatePlungerPull(snap.machine2Physics.plungerCharge);

        sound2?.update(
          clampedDt,
          snap.machine2Game.machineState === 'PLAYING',
          snap.machine2Physics.multiballStage !== 'none',
          snap.machine2Physics.shootJokerTimerSec > 0,
        );

        for (const [portId, port] of arcadeAudioPorts.entries()) {
          const portActive = isPlay && activeId === portId;
          port.setActiveForPlayer?.(portActive);
          port.update?.(clampedDt, portActive);
        }

        scene.syncAndRender(snap, clampedDt);
        syncUiFrame();

        if (!unmounted) {
          rafId = requestAnimationFrame(tick);
        }
      };

      rafId = requestAnimationFrame(tick);
    } catch (err) {
      cleanup();
      if (!unmounted) {
        throw err;
      }
    }
  })();

  return {
    unmount,
    ready,
    getDiagnostics: () => scene?.getRendererInfo() ?? null,
  };
}
