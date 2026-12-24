import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HighScoreStore, type StorageLike } from '../game/HighScoreStore';
import {
  ARCADE_BAYS,
  ArcadeHub,
  BAY_SPACING,
  MACHINE_REGISTRY,
  buildBayConfigs,
  computeBayWorldX,
  type MachineId,
  type MachineManifest,
} from '../machines/ArcadeHub';
import { ensureRapierInitialized } from '../physics/PinballPhysics';
import {
  BATMAN_AIM_FAN,
  BaseTableStateMachine,
  MULTIBALL_STEEL_BALL_SCALE,
  SPACE_CADET_AIM_FAN,
  buildEllipticalArchPoints,
  buildFlipperHullPoints,
  buildOffsetRampRails,
  catmullRomScalar,
  computeRapidKickerMultiplier,
  createSeededMulberry32,
  createWatchdogState,
  interpolateRampSample,
  isBallCradledOnFlipper,
  makeCollisionGroups,
  projectPointOntoRampSpline,
  sampleBoundedDeflectionRad,
  sampleCatmullRomRamp,
  stepAntiStuckWatchdog,
  type BaseTablePhysicsPort,
  type BaseTableSnapshot,
  type RampPoint,
} from '../physics/core';
import {
  SPACE_CADET_VISUAL_MANIFEST,
  disposeSharedProceduralTextures,
  getSharedBallShadowTexture,
  getSharedSolidToonMaterial,
  getSharedTranslucentToonMaterial,
} from '../scene/AssetLoader';
import { BATMAN_VISUAL_MANIFEST } from '../scene/BatmanAssetLoader';
import {
  createTwoTierMachineRig,
  getVisualManifest,
  loadArcadeRoom,
} from '../scene/UnifiedMachineLoader';
import {
  LampBatch,
  disposeArcadeMaterialKit,
  getStudioChromeMaterial,
} from '../scene/materials';

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function readWebpSizeFromDisk(fullPath: string): { width: number; height: number } {
  const buf = fs.readFileSync(fullPath);
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    return {
      width: buf.readUInt16LE(26) & 0x3fff,
      height: buf.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  if (chunk === 'VP8X') {
    return {
      width: (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1,
      height: (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1,
    };
  }
  return { width: 64, height: 64 };
}

interface LoaderSpyController {
  loadedGlbUrls: string[];
  loadedTextureUrls: string[];
  createdTexturesByUrl: Map<string, THREE.Texture[]>;
  disposedGeometries: Set<THREE.BufferGeometry>;
  disposedMaterials: Set<THREE.Material>;
  disposedTextures: Set<THREE.Texture>;
  disposedLampBatches: Set<LampBatch>;
  setHydrationGate(gate: Promise<void> | null): void;
  resetLogs(): void;
  restore(): void;
}

function installFileBackedLoaderSpies(): LoaderSpyController {
  const loadedGlbUrls: string[] = [];
  const loadedTextureUrls: string[] = [];
  const createdTexturesByUrl = new Map<string, THREE.Texture[]>();
  const disposedGeometries = new Set<THREE.BufferGeometry>();
  const disposedMaterials = new Set<THREE.Material>();
  const disposedTextures = new Set<THREE.Texture>();
  const disposedLampBatches = new Set<LampBatch>();

  let hydrationGate: Promise<void> | null = null;
  const rawParser = new GLTFLoader();

  const origGeoDispose = THREE.BufferGeometry.prototype.dispose;
  const geoDisposeSpy = vi
    .spyOn(THREE.BufferGeometry.prototype, 'dispose')
    .mockImplementation(function (this: THREE.BufferGeometry) {
      disposedGeometries.add(this);
      return origGeoDispose.call(this);
    });

  const origMatDispose = THREE.Material.prototype.dispose;
  const matDisposeSpy = vi
    .spyOn(THREE.Material.prototype, 'dispose')
    .mockImplementation(function (this: THREE.Material) {
      disposedMaterials.add(this);
      return origMatDispose.call(this);
    });

  const origTexDispose = THREE.Texture.prototype.dispose;
  const texDisposeSpy = vi
    .spyOn(THREE.Texture.prototype, 'dispose')
    .mockImplementation(function (this: THREE.Texture) {
      disposedTextures.add(this);
      return origTexDispose.call(this);
    });

  const origLampBatchDispose = LampBatch.prototype.dispose;
  const lampBatchDisposeSpy = vi
    .spyOn(LampBatch.prototype, 'dispose')
    .mockImplementation(function (this: LampBatch) {
      disposedLampBatches.add(this);
      return origLampBatchDispose.call(this);
    });

  const gltfLoadSpy = vi
    .spyOn(GLTFLoader.prototype, 'loadAsync')
    .mockImplementation(async (url: string): Promise<GLTF> => {
      loadedGlbUrls.push(url);
      if (hydrationGate) {
        await hydrationGate;
      }
      const rel = url.replace(/^\/+/, '');
      const fullPath = path.resolve(process.cwd(), 'public', rel);
      expect(fs.existsSync(fullPath), `Missing GLB on disk: ${fullPath}`).toBe(true);
      const buf = fs.readFileSync(fullPath);
      const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return await rawParser.parseAsync(arrayBuf, '');
    });

  const texLoadSpy = vi
    .spyOn(THREE.TextureLoader.prototype, 'loadAsync')
    .mockImplementation(async (url: string): Promise<THREE.Texture> => {
      loadedTextureUrls.push(url);
      if (hydrationGate) {
        await hydrationGate;
      }
      const rel = url.replace(/^\/+/, '');
      const fullPath = path.resolve(process.cwd(), 'public', rel);
      expect(fs.existsSync(fullPath), `Missing WebP texture on disk: ${fullPath}`).toBe(true);
      const { width, height } = readWebpSizeFromDisk(fullPath);
      // Allocate lightweight header-sized pixel buffer while recording true dimensions on image metadata
      const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2, THREE.RGBAFormat);
      tex.name = url;
      tex.userData.diskDimensions = { width, height };
      const list = createdTexturesByUrl.get(url) ?? [];
      list.push(tex);
      createdTexturesByUrl.set(url, list);
      return tex;
    });

  return {
    loadedGlbUrls,
    loadedTextureUrls,
    createdTexturesByUrl,
    disposedGeometries,
    disposedMaterials,
    disposedTextures,
    disposedLampBatches,
    setHydrationGate(gate: Promise<void> | null) {
      hydrationGate = gate;
    },
    resetLogs() {
      loadedGlbUrls.length = 0;
      loadedTextureUrls.length = 0;
      createdTexturesByUrl.clear();
      disposedGeometries.clear();
      disposedMaterials.clear();
      disposedTextures.clear();
      disposedLampBatches.clear();
    },
    restore() {
      hydrationGate = null;
      gltfLoadSpy.mockRestore();
      texLoadSpy.mockRestore();
      lampBatchDisposeSpy.mockRestore();
      texDisposeSpy.mockRestore();
      matDisposeSpy.mockRestore();
      geoDisposeSpy.mockRestore();
    },
  };
}

describe('Phase 3 Contracts — Two-Tier Lazy Lobby, Pinning, O(N) Proxy Raycast, Zero-Side-Effect Entry & Clone SDK', () => {
  beforeAll(async () => {
    await ensureRapierInitialized();
  });

  afterAll(() => {
    disposeArcadeMaterialKit();
    disposeSharedProceduralTextures();
  });

  it('(a) Two-Tier Rig SHELL -> FULL -> downgradeToShell() zero-leak GPU lifecycle + mid-flight cancellation', async () => {
    const spies = installFileBackedLoaderSpies();
    const scene = new THREE.Scene();
    const hub = new ArcadeHub({ seed1: 101, seed2: 202, storage: new MemoryStorage() });

    try {
      // Pre-warm shared singletons and verify downgradeToShell() NEVER disposes them
      const sharedChrome = getStudioChromeMaterial();
      const sharedChromeVert = getStudioChromeMaterial({ vertexColors: true });
      const sharedSolidToon = getSharedSolidToonMaterial();
      const sharedTranslucentToon = getSharedTranslucentToonMaterial();
      const sharedShadowTex = getSharedBallShadowTexture();

      spies.resetLogs();

      // 1. Boot Batman 1991 in SHELL tier (exercises extraTextures: joker_ramp.webp & flugelheim_facade.webp)
      const batmanRig = await createTwoTierMachineRig(scene, BATMAN_VISUAL_MANIFEST, 0.825, 8);
      expect(batmanRig.getTier()).toBe('SHELL');
      expect(batmanRig.getLampBatch()).toBeNull();

      // Verify SHELL tier ONLY loaded batman_cabinet.glb + 512x1024 playfield_preview.webp + cabinet WebPs
      expect(spies.loadedGlbUrls).toEqual(['/assets/models/batman_cabinet.glb']);
      expect(spies.loadedGlbUrls).not.toContain('/assets/models/batman_playfield.glb');
      expect(spies.loadedTextureUrls).toContain('/assets/textures/batman/playfield_preview.webp');
      expect(spies.loadedTextureUrls).not.toContain('/assets/textures/batman/playfield.webp');
      expect(spies.loadedTextureUrls).not.toContain('/assets/textures/batman/joker_ramp.webp');
      expect(spies.loadedTextureUrls).not.toContain('/assets/textures/batman/flugelheim_facade.webp');

      const previewTex = spies.createdTexturesByUrl.get(
        '/assets/textures/batman/playfield_preview.webp',
      )?.[0];
      expect(previewTex).toBeDefined();
      expect(previewTex!.userData.diskDimensions).toEqual({ width: 512, height: 1024 });

      const shellPreviewMesh = batmanRig.playfieldRoot.getObjectByName(
        'ShellPreview_batman_1991',
      ) as THREE.Mesh | undefined;
      expect(shellPreviewMesh).toBeDefined();
      expect(shellPreviewMesh!.visible).toBe(true);

      // Shell syncFrame updates attract wave uniform uTime + plunger + apron BallTrayView
      batmanRig.syncFrame(hub.getSnapshot(), 1 / 60, 3.75, 0.025, 2);
      const shellMat = shellPreviewMesh!.material as THREE.ShaderMaterial;
      expect(shellMat.uniforms.uTime.value).toBeCloseTo(3.75, 5);
      expect(shellMat.uniforms.uMap.value).toBe(previewTex);

      // 2. Repeated hydratePlayRig() -> downgradeToShell() x3 cycles with strict 0-leak accounting
      for (let cycle = 0; cycle < 3; cycle++) {
        spies.resetLogs();

        await batmanRig.hydratePlayRig();
        expect(batmanRig.getTier()).toBe('FULL');
        expect(shellPreviewMesh!.visible).toBe(false);

        const lampBatch = batmanRig.getLampBatch();
        expect(lampBatch).not.toBeNull();
        const stateTex = lampBatch!.dataTexture;
        const lampMat = lampBatch!.lampMaterial;
        const poolMat = lampBatch!.poolMaterial;
        expect(poolMat).not.toBeNull();
        // Verify ShaderMaterial uniforms hold exact DataTexture identity (never cloned by UniformsUtils.merge)
        expect(lampMat.uniforms.uLampTex.value).toBe(stateTex);
        expect(poolMat!.uniforms.uLampTex.value).toBe(stateTex);

        expect(spies.loadedGlbUrls).toEqual(['/assets/models/batman_playfield.glb']);
        const pfFullTex = spies.createdTexturesByUrl.get(
          '/assets/textures/batman/playfield.webp',
        )?.[0];
        const jokerTex = spies.createdTexturesByUrl.get(
          '/assets/textures/batman/joker_ramp.webp',
        )?.[0];
        const museumTex = spies.createdTexturesByUrl.get(
          '/assets/textures/batman/flugelheim_facade.webp',
        )?.[0];
        expect(pfFullTex).toBeDefined();
        expect(jokerTex).toBeDefined();
        expect(museumTex).toBeDefined();
        expect(pfFullTex!.userData.diskDimensions).toEqual({ width: 2048, height: 4096 });

        const fullPlayGroup = batmanRig.playfieldRoot.getObjectByName('FullPlay_batman_1991');
        expect(fullPlayGroup).toBeDefined();

        // Collect every mounted full-playfield geometry and non-shared material to prove 100% disposal
        const mountedFullGeos = new Set<THREE.BufferGeometry>();
        const mountedOwnedMats = new Set<THREE.Material>();
        fullPlayGroup!.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          mountedFullGeos.add(obj.geometry);
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (
              m &&
              m !== sharedChrome &&
              m !== sharedChromeVert &&
              m !== sharedSolidToon &&
              m !== sharedTranslucentToon
            ) {
              mountedOwnedMats.add(m);
            }
          }
        });
        expect(mountedFullGeos.size).toBeGreaterThan(5);
        expect(mountedOwnedMats.size).toBeGreaterThan(4);

        // Run a FULL syncFrame step to exercise multiball pool, flippers, drop wall & diverter
        batmanRig.syncFrame(hub.getSnapshot(), 1 / 60, 4.0 + cycle, 0.01, 3);

        // Downgrade back to SHELL
        expect(batmanRig.downgradeToShell()).toBe(true);
        // Second downgradeToShell() when already SHELL returns false
        expect(batmanRig.downgradeToShell()).toBe(false);

        expect(batmanRig.getTier()).toBe('SHELL');
        expect(batmanRig.getLampBatch()).toBeNull();
        expect(shellPreviewMesh!.visible).toBe(true);
        expect(batmanRig.playfieldRoot.getObjectByName('FullPlay_batman_1991')).toBeUndefined();

        // Every full texture, LampBatch stateTex, lamp/pool ShaderMaterial, and playfield geometry/material MUST be disposed
        expect(spies.disposedLampBatches.has(lampBatch!)).toBe(true);
        expect(spies.disposedTextures.has(stateTex)).toBe(true);
        expect(spies.disposedTextures.has(pfFullTex!)).toBe(true);
        expect(spies.disposedTextures.has(jokerTex!)).toBe(true);
        expect(spies.disposedTextures.has(museumTex!)).toBe(true);
        expect(spies.disposedMaterials.has(lampMat)).toBe(true);
        expect(spies.disposedMaterials.has(poolMat!)).toBe(true);

        for (const geo of mountedFullGeos) {
          expect(spies.disposedGeometries.has(geo)).toBe(true);
        }
        for (const mat of mountedOwnedMats) {
          expect(spies.disposedMaterials.has(mat)).toBe(true);
        }

        // Shell preview texture and ALL shared singletons MUST stay alive (0 leaks / 0 premature disposals!)
        expect(spies.disposedTextures.has(previewTex!)).toBe(false);
        expect(spies.disposedTextures.has(sharedShadowTex)).toBe(false);
        expect(spies.disposedMaterials.has(sharedChrome)).toBe(false);
        expect(spies.disposedMaterials.has(sharedChromeVert)).toBe(false);
        expect(spies.disposedMaterials.has(sharedSolidToon)).toBe(false);
        expect(spies.disposedMaterials.has(sharedTranslucentToon)).toBe(false);
      }

      // 3. Mid-flight cancellation test (hydratePlayRig() -> downgradeToShell() before GLB/WebPs resolve)
      spies.resetLogs();
      let releaseGate!: () => void;
      const gatePromise = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      spies.setHydrationGate(gatePromise);

      const inflightHydrate = batmanRig.hydratePlayRig();
      expect(batmanRig.getTier()).toBe('HYDRATING');
      // Calling hydratePlayRig() again while HYDRATING deduplicates onto the same in-flight promise
      expect(batmanRig.hydratePlayRig()).toBe(inflightHydrate);

      // Cancel mid-flight!
      expect(batmanRig.downgradeToShell()).toBe(true);
      expect(batmanRig.getTier()).toBe('SHELL');

      // Now let the in-flight GLB + full textures finish loading
      spies.setHydrationGate(null);
      releaseGate();
      await inflightHydrate;

      expect(batmanRig.getTier()).toBe('SHELL');
      expect(batmanRig.getLampBatch()).toBeNull();
      expect(shellPreviewMesh!.visible).toBe(true);
      expect(batmanRig.playfieldRoot.getObjectByName('FullPlay_batman_1991')).toBeUndefined();

      // Every texture fetched during the canceled hydration must have been immediately disposed!
      for (const texUrl of [
        '/assets/textures/batman/playfield.webp',
        '/assets/textures/batman/joker_ramp.webp',
        '/assets/textures/batman/flugelheim_facade.webp',
      ]) {
        const loadedList = spies.createdTexturesByUrl.get(texUrl) ?? [];
        expect(loadedList.length).toBe(1);
        expect(spies.disposedTextures.has(loadedList[0])).toBe(true);
      }
      expect(spies.disposedGeometries.size).toBeGreaterThan(20);

      // 4. Also verify Space Cadet SHELL -> FULL -> downgradeToShell() -> dispose()
      spies.resetLogs();
      const scRig = await createTwoTierMachineRig(scene, SPACE_CADET_VISUAL_MANIFEST, -0.825, 8);
      expect(scRig.getTier()).toBe('SHELL');
      expect(spies.loadedGlbUrls).toEqual(['/assets/models/cabinet.glb']);
      expect(spies.loadedTextureUrls).not.toContain('/assets/textures/space_cadet/playfield.webp');

      await scRig.hydratePlayRig();
      expect(scRig.getTier()).toBe('FULL');
      const scLampBatch = scRig.getLampBatch();
      expect(scLampBatch).not.toBeNull();
      expect(scLampBatch!.lampCount).toBe(142);
      scRig.syncFrame(hub.getSnapshot(), 1 / 60, 1.0, 0, 3);

      expect(scRig.downgradeToShell()).toBe(true);
      expect(scRig.getTier()).toBe('SHELL');
      expect(spies.disposedTextures.has(scLampBatch!.dataTexture)).toBe(true);
      expect(spies.disposedMaterials.has(sharedChrome)).toBe(false);
      expect(spies.disposedMaterials.has(sharedSolidToon)).toBe(false);
      expect(spies.disposedTextures.has(sharedShadowTex)).toBe(false);

      // Full dispose() cleans up shell textures & cabinet meshes too
      scRig.dispose();
      batmanRig.dispose();
      expect(scRig.getTier()).toBe('DISPOSED');
      expect(batmanRig.getTier()).toBe('DISPOSED');
      expect(spies.disposedTextures.has(previewTex!)).toBe(true);
      // Shared kit singletons remain untouched until ArcadeScene.dispose()
      expect(spies.disposedMaterials.has(sharedChrome)).toBe(false);
      expect(spies.disposedTextures.has(sharedShadowTex)).toBe(false);
    } finally {
      hub.dispose();
      spies.restore();
    }
  });

  it('(b) Lazy Rapier hydration & unpaused live Escape pinning in ArcadeHub (maxHydratedMachines: 1)', () => {
    const hub = new ArcadeHub({
      seed1: 42,
      seed2: 42,
      lazyPhysics: true,
      maxHydratedMachines: 1,
      storage: new MemoryStorage(),
    });

    try {
      // 1. At boot with lazyPhysics: true & maxHydratedMachines: 1, ONLY initial focused machine is hydrated!
      expect(hub.getFocusedMachineId()).toBe('space_cadet');
      expect(hub.isMachineHydrated('space_cadet')).toBe(true);
      expect(hub.isMachineHydrated('batman_1991')).toBe(false);

      // Unhydrated batman_1991 shell still exposes valid idle snapshot & attract lamps with 0 Rapier Worlds
      const bootSnap = hub.getSnapshot();
      expect(bootSnap.machines.batman_1991.game.machineState).toBe('IDLE');
      expect(bootSnap.machines.batman_1991.updateLamps(0.5).length).toBe(48 * 4);
      expect(hub.isMachineHydrated('batman_1991')).toBe(false);

      // 2. Start a live game on space_cadet and launch Ball 1 onto the main playfield
      const startRes = hub.selectMachine('space_cadet');
      expect(startRes.startedNewRun).toBe(true);
      expect(hub.getCameraMode()).toBe('PLAY');
      expect(hub.getSnapshot().machine1Game.machineState).toBe('PLAYING');

      // Charge & release real plunger so Ball 1 settles, launches, and exits the shooter lane onto the playfield
      for (let i = 0; i < 30; i++) hub.update(1 / 60);
      hub.setPlungerHeld(true);
      for (let i = 0; i < 55; i++) hub.update(1 / 60);
      hub.setPlungerHeld(false);
      for (let i = 0; i < 180 && hub.getSnapshot().machine1Physics.inShooterLane; i++) {
        hub.update(1 / 60);
      }

      const liveSnapBeforeEscape = hub.getSnapshot().machine1Physics;
      expect(liveSnapBeforeEscape.ballActive).toBe(true);
      expect(liveSnapBeforeEscape.inShooterLane).toBe(false);

      // 3. Press Escape -> stepBackToArcade() WITHOUT pausing space_cadet, then focus/select batman_1991
      hub.stepBackToArcade();
      expect(hub.getCameraMode()).toBe('ARCADE');
      expect(hub.isMachineHydrated('space_cadet')).toBe(true);

      // Focus batman_1991 in ARCADE lobby -> hydrates batman_1991, and space_cadet MUST stay PINNED!
      expect(hub.cycleFocus(1)).toBe('batman_1991');
      expect(hub.isMachineHydrated('batman_1991')).toBe(true);
      expect(hub.isMachineHydrated('space_cadet')).toBe(true);

      // Even selecting & playing batman_1991 while maxHydratedMachines === 1 keeps space_cadet PINNED!
      hub.selectMachine('batman_1991');
      expect(hub.getCameraMode()).toBe('PLAY');
      expect(hub.getActiveMachineId()).toBe('batman_1991');
      expect(hub.isMachineHydrated('batman_1991')).toBe(true);
      expect(hub.isMachineHydrated('space_cadet')).toBe(true);

      // Verify space_cadet's live ball keeps moving across background hub.update(1/60) frames!
      const posA = {
        x: hub.getSnapshot().machine1Physics.ballX,
        y: hub.getSnapshot().machine1Physics.ballY,
      };
      for (let i = 0; i < 15; i++) {
        hub.update(1 / 60);
      }
      const posB = {
        x: hub.getSnapshot().machine1Physics.ballX,
        y: hub.getSnapshot().machine1Physics.ballY,
      };
      expect(Math.hypot(posB.x - posA.x, posB.y - posA.y)).toBeGreaterThan(0.005);

      // Step back to ARCADE focused on batman_1991 and drain space_cadet through all balls -> GAME_OVER -> IDLE!
      hub.stepBackToArcade();
      expect(hub.getFocusedMachineId()).toBe('batman_1991');

      const scAdapter = hub.getMachine('space_cadet');
      const scPhys = hub.machine1Physics;
      // Ensure batman_1991 is the focused/most-recently-used bay so space_cadet is only kept alive by its active-run pin
      hub.setFocusedMachineId('batman_1991');

      // Guide Ball 1 toward center drain, then drain Balls 2 & 3 through BALL_SERVE_DELAY and GAME_OVER -> IDLE
      scPhys.debugPlaceBall(-0.025, 0.42, 0, 0.8, 'playfield');

      let sawServeDelay = false;
      let sawGameOver = false;
      let safetySteps = 0;
      const maxSteps = 60 * 30;

      while (scAdapter.getMachineState() !== 'IDLE' && safetySteps < maxSteps) {
        const scState = scAdapter.getMachineState();
        if (scState === 'BALL_SERVE_DELAY') {
          sawServeDelay = true;
          expect(hub.isMachineHydrated('space_cadet')).toBe(true);
        } else if (scState === 'GAME_OVER') {
          sawGameOver = true;
          expect(hub.isMachineHydrated('space_cadet')).toBe(true);
          if (hub.isAwaitingHighScoreName('space_cadet')) {
            hub.skipHighScoreName('space_cadet');
          }
        } else if (scState === 'PLAYING') {
          const pSnap = hub.getSnapshot().machine1Physics;
          if (pSnap.ballActive && pSnap.inShooterLane) {
            scPhys.debugPlaceBall(-0.025, 0.42, 0, 0.8, 'playfield');
          }
        }
        hub.update(1 / 60);
        safetySteps += 1;
      }

      expect(sawServeDelay).toBe(true);
      expect(sawGameOver).toBe(true);
      expect(safetySteps).toBeLessThan(maxSteps);

      // Step one more frame if needed and verify space_cadet cleanly evicted back to unhydrated IDLE shell!
      hub.update(1 / 60);
      expect(hub.getSnapshot().machine1Game.machineState).toBe('IDLE');
      expect(hub.isMachineHydrated('space_cadet')).toBe(false);
      expect(hub.isMachineHydrated('batman_1991')).toBe(true);
    } finally {
      hub.dispose();
    }
  });

  it('(c) O(N bays) 1-box proxyHitbox raycasting (0 draw calls) & 8..10-bay ArcadeRoomRig scaling', async () => {
    const spies = installFileBackedLoaderSpies();
    const scene2 = new THREE.Scene();
    const scene8 = new THREE.Scene();

    try {
      // 1. Standard 4-bay row verification (Space Cadet · Batman · Galaga · Video Poker)
      expect(ARCADE_BAYS.length).toBe(4);
      const twoBayRigs = await Promise.all(
        MACHINE_REGISTRY.map((m) =>
          createTwoTierMachineRig(scene2, getVisualManifest(m.id), m.worldX, 4),
        ),
      );

      const twoHitboxes = twoBayRigs.map((r) => r.proxyHitbox);
      for (let i = 0; i < twoBayRigs.length; i++) {
        const hb = twoBayRigs[i].proxyHitbox;
        expect(hb.visible).toBe(true);
        expect((hb.material as THREE.Material).visible).toBe(false); // strictly 0 draw calls!
        expect(hb.geometry.index!.count / 3).toBe(12);
        expect(hb.userData.machineId).toBe(MACHINE_REGISTRY[i].id);
      }

      scene2.updateMatrixWorld(true);
      const cam = new THREE.PerspectiveCamera(46, 16 / 9, 0.08, 36);
      const raycaster = new THREE.Raycaster();
      const ndc = new THREE.Vector2();

      cam.position.set(0, 1.56, 2.74);
      cam.lookAt(0, 1.08, -0.08);
      cam.updateMatrixWorld(true);

      for (const m of MACHINE_REGISTRY) {
        const target = new THREE.Vector3(m.worldX, 1.0, 0.0).project(cam);
        ndc.set(target.x, target.y);
        raycaster.setFromCamera(ndc, cam);
        const hits = raycaster.intersectObjects(twoHitboxes, false);
        expect(hits.length).toBeGreaterThanOrEqual(1);
        expect(hits[0].object.userData.machineId).toBe(m.id);
      }

      // 2. Full 8-bay row scaling + O(8) non-recursive proxy raycasting + ArcadeRoomRig fitRoomToBayCount(8 & 10)
      const roomRig = await loadArcadeRoom(scene8);
      expect(roomRig.roomRoot.getObjectByName('Room_MachineMatBorder_0')).toBeUndefined();
      expect(roomRig.roomRoot.getObjectByName('Room_MachineMatBorder_1')).toBeUndefined();

      const eightManifests: MachineManifest[] = Array.from({ length: 8 }, (_, i) => {
        const id = (`clone_bay_${i}` as unknown) as MachineId;
        return {
          id,
          bayIndex: i,
          slug: `clone-bay-${i}`,
          title: `CLONE BAY ${i + 1}`,
          subtitle: 'SDK TEST • 2026',
          accentHex: i % 2 === 0 ? '#38bdf8' : '#fbbf24',
          accentColorHex: i % 2 === 0 ? 0x38bdf8 : 0xfbbf24,
          accentGlowRgba: 'rgba(56, 189, 248, 0.42)',
          worldX: computeBayWorldX(i, 8),
        };
      });

      const eightBayConfigs = buildBayConfigs(eightManifests);
      expect(eightBayConfigs.length).toBe(8);
      expect(eightBayConfigs[0].worldX).toBeCloseTo(-5.775, 5);
      expect(eightBayConfigs[7].worldX).toBeCloseTo(5.775, 5);

      const eightRigs = await Promise.all(
        eightManifests.map((m, i) => {
          const baseManifest =
            i % 2 === 0 ? SPACE_CADET_VISUAL_MANIFEST : BATMAN_VISUAL_MANIFEST;
          return createTwoTierMachineRig(
            scene8,
            { ...baseManifest, id: m.id },
            eightBayConfigs[i].worldX,
            4,
          );
        }),
      );

      const eightBorders = eightBayConfigs.map((cfg, i) =>
        roomRig.createBayFocusBorder(cfg.worldX, eightManifests[i].accentColorHex!),
      );

      // 8 bays at 1.65m spacing (8 * 1.65 + 1.5 = 14.70m <= 14.72m) fit natively at scale.x === 1!
      roomRig.fitRoomToBayCount(8, BAY_SPACING);
      expect(roomRig.roomRoot.scale.x).toBeCloseTo(1.0, 6);

      // 10 bays (10 * 1.65 + 1.5 = 18.0m > 14.72m) expand roomRoot.scale.x cleanly without stretching borders!
      roomRig.fitRoomToBayCount(10, BAY_SPACING);
      expect(roomRig.roomRoot.scale.x).toBeCloseTo((10 * BAY_SPACING + 1.5) / 14.72, 5);
      for (let i = 0; i < eightBorders.length; i++) {
        expect(eightBorders[i].scale.x).toBeCloseTo(1.0, 6);
        expect(eightBorders[i].position.x).toBeCloseTo(eightBayConfigs[i].worldX, 5);
      }

      // Restore 8-bay fit and raycast every single bay 0..7 with intersectObjects(eightHitboxes, false)
      roomRig.fitRoomToBayCount(8, BAY_SPACING);
      scene8.updateMatrixWorld(true);
      const eightHitboxes = eightRigs.map((r) => r.proxyHitbox);

      for (let i = 0; i < eightBayConfigs.length; i++) {
        const wx = eightBayConfigs[i].worldX;
        cam.position.set(wx, 1.56, 2.74);
        cam.lookAt(wx, 1.08, -0.08);
        cam.updateMatrixWorld(true);

        // Center ray hits bay i
        raycaster.setFromCamera(ndc.set(0, 0), cam);
        const centerHits = raycaster.intersectObjects(eightHitboxes, false);
        expect(centerHits.length).toBe(1);
        expect(centerHits[0].object.userData.machineId).toBe(eightBayConfigs[i].id);

        // Ray aimed into the 0.91m aisle gap halfway to the right neighbor misses all proxy boxes!
        if (i < eightBayConfigs.length - 1) {
          const gapMidX = (wx + eightBayConfigs[i + 1].worldX) * 0.5;
          const gapProj = new THREE.Vector3(gapMidX, 1.0, 0.0).project(cam);
          raycaster.setFromCamera(ndc.set(gapProj.x, gapProj.y), cam);
          const gapHits = raycaster.intersectObjects(eightHitboxes, false);
          expect(gapHits.length).toBe(0);
        }
      }

      for (const r of twoBayRigs) r.dispose();
      for (const r of eightRigs) r.dispose();
      roomRig.dispose();
    } finally {
      spies.restore();
    }
  });

  it('(d) Zero-side-effect src/index.ts package entry with <div id="app"> present and __ARCADE_DISABLE_AUTO_MOUNT__ unset', async () => {
    const g = globalThis as Record<string, unknown>;
    const savedKeys = [
      'window',
      'document',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      '__ARCADE_DISABLE_AUTO_MOUNT__',
    ] as const;
    const backup = new Map<string, { had: boolean; value: unknown }>();
    for (const k of savedKeys) {
      backup.set(k, { had: k in g, value: g[k] });
    }

    const attachedWindowListeners: Array<{ type: string }> = [];
    let rafCount = 0;
    const appDiv = {
      id: 'app',
      tagName: 'DIV',
      children: [] as unknown[],
      childNodes: [] as unknown[],
      appendChild(node: unknown) {
        this.children.push(node);
        this.childNodes.push(node);
        return node;
      },
    };
    const bodyEl = {
      tagName: 'BODY',
      children: [appDiv],
      childNodes: [appDiv],
    };

    g.window = {
      location: { pathname: '/' },
      addEventListener(type: string) {
        attachedWindowListeners.push({ type });
      },
      removeEventListener() {},
    };
    g.document = {
      body: bodyEl,
      getElementById(id: string) {
        return id === 'app' ? appDiv : null;
      },
      createElement(tag: string) {
        return { tagName: tag.toUpperCase(), children: [], childNodes: [] };
      },
    };
    g.requestAnimationFrame = () => {
      rafCount += 1;
      return rafCount;
    };
    g.cancelAnimationFrame = () => {};
    delete g.__ARCADE_DISABLE_AUTO_MOUNT__;

    try {
      vi.resetModules();
      const pkg = await import('../index');

      // Zero DOM mutations, zero auto-mounted children on #app, zero window listeners, zero RAF loops!
      expect(appDiv.children.length).toBe(0);
      expect(appDiv.childNodes.length).toBe(0);
      expect(attachedWindowListeners).toEqual([]);
      expect(rafCount).toBe(0);
      expect((g.window as Record<string, unknown>).__ARCADE_APP__).toBeUndefined();

      // Clean public SDK & web-arcade exports
      expect(typeof pkg.mountArcade).toBe('function');
      expect(Array.isArray(pkg.MACHINE_REGISTRY)).toBe(true);
      expect(pkg.MACHINE_REGISTRY.map((m) => m.id)).toEqual([
        'space_cadet',
        'batman_1991',
        'galaga_1981',
        'video_poker',
      ]);
      expect(Array.isArray(pkg.ARCADE_BAYS)).toBe(true);
      expect(pkg.BAY_SPACING).toBe(1.65);
      expect(typeof pkg.buildBayConfigs).toBe('function');
      expect(typeof pkg.buildMachinePath).toBe('function');
      expect(typeof pkg.computeBayWorldX).toBe('function');
      expect(typeof pkg.getMachineManifest).toBe('function');
      expect(typeof pkg.getMachineSlug).toBe('function');
      expect(typeof pkg.resolveMachineFromPathname).toBe('function');
    } finally {
      for (const k of savedKeys) {
        const entry = backup.get(k)!;
        if (entry.had) {
          g[k] = entry.value;
        } else {
          delete g[k];
        }
      }
    }
  });

  it('(e) Reusable src/physics/core/* Clone SDK: BaseTableStateMachine, SplineTransport, ColliderPrimitives, FlipperMechanics & BallWatchdog', async () => {
    // 1. BaseTableStateMachine full lifecycle + extra balls + unpaused Escape + pinning + priority callout queue
    type MockEvt =
      | { type: 'bumper_hit'; points: number }
      | { type: 'extra_ball' }
      | { type: 'ball_drained'; bonus: number };

    let mockBallActive = false;
    let releaseInputsCount = 0;
    let spawnedBallsCount = 0;
    const queuedEvents: MockEvt[] = [];

    const mockPort: BaseTablePhysicsPort<MockEvt, { ballActive: boolean }> = {
      step() {
        const out = queuedEvents.splice(0, queuedEvents.length);
        return out;
      },
      resetTableFeatures() {
        mockBallActive = false;
      },
      spawnBallInShooterLane() {
        mockBallActive = true;
        spawnedBallsCount += 1;
      },
      releaseAllInputs() {
        releaseInputsCount += 1;
      },
      getSnapshot() {
        return { ballActive: mockBallActive };
      },
    };

    class CloneTableRules extends BaseTableStateMachine<
      BaseTableSnapshot,
      MockEvt,
      { ballActive: boolean }
    > {
      private readonly snap: BaseTableSnapshot = {
        machineState: 'IDLE',
        cameraMode: 'ARCADE',
        score: 0,
        lastScore: 0,
        lastRunDurationMs: 0,
        lastRank: null,
        awaitingNameEntry: false,
        runElapsedMs: 0,
        currentBallNumber: 0,
        ballsRemaining: 0,
        ballsInTray: 3,
        extraBalls: 0,
        attractElapsedSec: 0,
        highScores: [],
        activeCallout: null,
      };

      protected handlePhysicsEvent(evt: MockEvt): void {
        if (evt.type === 'bumper_hit') {
          this.awardPoints(evt.points);
        } else if (evt.type === 'extra_ball') {
          if (this.awardExtraBall()) {
            this.enqueueCallout('EXTRA BALL', 'SHOOT AGAIN LIT', 1.5, 4, { queued: true });
          }
        } else if (evt.type === 'ball_drained') {
          mockBallActive = false;
          this.handleFinalBallDrained(evt.bonus);
        }
      }

      public getSnapshot(): BaseTableSnapshot {
        this.populateBaseSnapshot(this.snap);
        return this.snap;
      }
    }

    const store = new HighScoreStore(new MemoryStorage(), 'clone_sdk_hs', {
      deferSaveUntilNamed: true,
    });
    const sm = new CloneTableRules(mockPort, store, {
      ballsPerGame: 3,
      maxExtraBalls: 2,
      ballServeDelaySec: 0.5,
      gameOverDisplaySec: 1.5,
    });

    // Starts IDLE & unpinned
    expect(sm.getMachineState()).toBe('IDLE');
    expect(sm.isPinnedFromEviction()).toBe(false);
    expect(sm.getBallsInTray()).toBe(3);

    // Select machine -> PLAYING (Ball 1, 2 balls left in tray, pinned!)
    expect(sm.selectMachine()).toEqual({ startedNewRun: true });
    expect(sm.getMachineState()).toBe('PLAYING');
    expect(sm.getCameraMode()).toBe('PLAY');
    expect(sm.isPinnedFromEviction()).toBe(true);
    expect(sm.getCurrentBallNumber()).toBe(1);
    expect(sm.getBallsInTray()).toBe(2);
    expect(spawnedBallsCount).toBe(1);

    // Callout priority queue: priority 5 preempts priority 2 and queues priority 2 behind it!
    sm.enqueueCallout('LANE LIT', '50K', 1.0, 2, { queued: true });
    expect(sm.getSnapshot().activeCallout?.text).toBe('LANE LIT');
    sm.enqueueCallout('JACKPOT', '2,000,000', 0.6, 5, { queued: true });
    expect(sm.getSnapshot().activeCallout?.text).toBe('JACKPOT');
    sm.stepCallouts(0.7); // expires JACKPOT -> pops queued LANE LIT
    expect(sm.getSnapshot().activeCallout?.text).toBe('LANE LIT');
    sm.clearCallouts();

    // Unpaused stepBackToArcade() on Escape: releases flippers/plunger, stays PLAYING & PINNED, keeps advancing time!
    sm.stepBackToArcade();
    expect(sm.getCameraMode()).toBe('ARCADE');
    expect(releaseInputsCount).toBe(1);
    expect(sm.getMachineState()).toBe('PLAYING');
    expect(sm.isPinnedFromEviction()).toBe(true);

    queuedEvents.push({ type: 'bumper_hit', points: 100_000 }, { type: 'extra_ball' });
    sm.update(0.1);
    expect(sm.getSnapshot().score).toBe(100_000);
    expect(sm.getExtraBalls()).toBe(1);
    expect(sm.getSnapshot().runElapsedMs).toBeGreaterThan(0);

    // Drain Ball 1 with 1 Extra Ball banked -> BALL_SERVE_DELAY -> serves Shoot Again WITHOUT consuming tray ball!
    queuedEvents.push({ type: 'ball_drained', bonus: 25_000 });
    sm.update(0.05);
    expect(sm.getMachineState()).toBe('BALL_SERVE_DELAY');
    expect(sm.isPinnedFromEviction()).toBe(true);
    expect(sm.getExtraBalls()).toBe(0);

    sm.update(0.1);
    sm.update(0.1);
    sm.update(0.1);
    sm.update(0.1);
    sm.update(0.12);
    expect(sm.getMachineState()).toBe('PLAYING');
    expect(sm.getCurrentBallNumber()).toBe(1); // Shoot Again stays on Ball 1!
    expect(sm.getBallsInTray()).toBe(2);

    // Drain Balls 1, 2, and 3 -> GAME_OVER with deferred Top-10 awaitingNameEntry pinning
    for (let b = 1; b <= 3; b++) {
      queuedEvents.push({ type: 'ball_drained', bonus: 10_000 });
      sm.update(0.05);
      if (b < 3) {
        expect(sm.getMachineState()).toBe('BALL_SERVE_DELAY');
        for (let step = 0; step < 6; step++) sm.update(0.1);
        expect(sm.getMachineState()).toBe('PLAYING');
        expect(sm.getCurrentBallNumber()).toBe(b + 1);
      }
    }

    expect(sm.getMachineState()).toBe('GAME_OVER');
    expect(sm.isAwaitingNameEntry()).toBe(true);
    expect(sm.isPinnedFromEviction()).toBe(true);

    // While awaitingNameEntry, GAME_OVER timer holds steady without evicting to IDLE
    for (let i = 0; i < 20; i++) sm.update(0.1);
    expect(sm.getMachineState()).toBe('GAME_OVER');
    expect(sm.isPinnedFromEviction()).toBe(true);

    await sm.completeHighScoreEntry('WIZ');
    expect(sm.isAwaitingNameEntry()).toBe(false);
    expect(store.getEntries()[0]?.name).toBe('WIZ');
    expect(store.getEntries()[0]?.score).toBe(155_000);

    // Advance past post-entry Game Over display window -> returns cleanly to IDLE & unpinned!
    for (let i = 0; i < 35; i++) sm.update(0.1);
    expect(sm.getMachineState()).toBe('IDLE');
    expect(sm.isPinnedFromEviction()).toBe(false);
    expect(sm.getBallsInTray()).toBe(3);

    // 2. SplineTransport math verification
    expect(catmullRomScalar(0, 1, 2, 3, 0.5)).toBeCloseTo(1.5, 6);
    const controlPts: RampPoint[] = [
      { x: -0.14, y: 0.05, height: 0.0 },
      { x: -0.14, y: -0.12, height: 0.032 },
      { x: -0.1, y: -0.28, height: 0.064 },
    ];
    const sampledExact = sampleCatmullRomRamp(controlPts, 8, 'exact_control_point');
    const sampledEval = sampleCatmullRomRamp(controlPts, 8, 'evaluate_t1');
    expect(sampledExact.length).toBe(17);
    expect(sampledEval.length).toBe(17);
    expect(sampledExact[0]).toEqual({ x: -0.14, y: 0.05, height: 0 });
    expect(sampledExact[sampledExact.length - 1]).toEqual(controlPts[2]);

    const midSample = interpolateRampSample(sampledExact, 0.5);
    const proj = projectPointOntoRampSpline(midSample.x + 0.005, midSample.y, sampledExact);
    expect(proj.dist).toBeCloseTo(0.005, 2);
    expect(proj.progress).toBeGreaterThan(0.35);
    expect(proj.progress).toBeLessThan(0.65);
    expect(proj.height).toBeGreaterThan(0.02);
    expect(proj.slope).toBeGreaterThan(0);
    expect(Math.hypot(proj.tx, proj.ty)).toBeCloseTo(1.0, 5);

    const rails = buildOffsetRampRails(sampledExact, 0.028, { samples: 4, maxFlare: 0.012 });
    expect(rails.leftRail.length).toBe(sampledExact.length);
    expect(rails.rightRail.length).toBe(sampledExact.length);
    const mouthWidth = Math.hypot(
      rails.leftRail[0].x - rails.rightRail[0].x,
      rails.leftRail[0].y - rails.rightRail[0].y,
    );
    const bodyWidth = Math.hypot(
      rails.leftRail[8].x - rails.rightRail[8].x,
      rails.leftRail[8].y - rails.rightRail[8].y,
    );
    expect(mouthWidth).toBeCloseTo(2 * (0.028 + 0.012), 4);
    expect(bodyWidth).toBeCloseTo(2 * 0.028, 4);

    const archRL = buildEllipticalArchPoints(
      { centerX: 0, centerY: -0.33, rx: 0.28, ry: 0.218, segments: 36 },
      'right_to_left',
    );
    const archLR = buildEllipticalArchPoints(
      { centerX: 0, centerY: -0.33, rx: 0.28, ry: 0.218, segments: 36 },
      'left_to_right',
    );
    expect(archRL.length).toBe(37);
    expect(archRL[0].x).toBeCloseTo(0.28, 5);
    expect(archLR[0].x).toBeCloseTo(-0.28, 5);

    // 3. ColliderPrimitives, FlipperMechanics & BallWatchdog core helpers
    expect(makeCollisionGroups(0x0001, 0x0003)).toBe(0x00010003);
    expect(MULTIBALL_STEEL_BALL_SCALE.restitution).toBeCloseTo(0.94, 5);
    expect(SPACE_CADET_AIM_FAN.baseBiasRad).toBeCloseTo(0.24, 5);
    expect(BATMAN_AIM_FAN.armSlopeRad).toBeCloseTo(0.68, 5);
    expect(buildFlipperHullPoints(1, 0.088, 0.0115, 0.0075, 8).length).toBe(2 * 9 * 2);

    const rngA = createSeededMulberry32(777);
    const rngB = createSeededMulberry32(777);
    expect(rngA()).toBe(rngB());
    const defl = sampleBoundedDeflectionRad(rngA, 2.5, 4.5);
    expect(Math.abs(defl)).toBeGreaterThanOrEqual((2.5 * Math.PI) / 180);
    expect(Math.abs(defl)).toBeLessThanOrEqual((4.5 * Math.PI) / 180);

    const chain = { lastHitTimeSec: -10, chainCount: 0 };
    const mult0 = computeRapidKickerMultiplier(rngA, 1.0, chain, {
      impulseVariance: 0.04,
      rapidDecayWindowSec: 0.35,
      rapidDecayFactor: 0.9,
      rapidDecayFloor: 0.74,
    });
    expect(mult0).toBeGreaterThan(0.95);
    expect(chain.chainCount).toBe(0);

    const wd = createWatchdogState(-0.1, 0.38);
    const cradled = isBallCradledOnFlipper(
      { x: -0.1, y: 0.38 },
      true,
      true,
      false,
      {
        left: { pivotX: -0.13, pivotY: 0.4 },
        right: { pivotX: 0.08, pivotY: 0.4 },
      },
    );
    expect(cradled).toBe(true);
    expect(stepAntiStuckWatchdog(wd, { x: -0.1, y: 0.38 }, 2.5, 0.014, true, cradled)).toBe(
      false,
    );
    expect(stepAntiStuckWatchdog(wd, { x: -0.1, y: 0.38 }, 2.1, 0.014, true, false)).toBe(true);
  });
});
