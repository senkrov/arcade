import * as THREE from 'three';
import { TABLE } from '../config/tableLayout';
import { SPACE_CADET_LAMP_SCHEMA } from '../machines/spaceCadetAdapter';
import { bakeSubtreeMaterialsToVertexColors, mergeStaticMeshes } from './StaticBatcher';
import type {
  FullPlayBuildContext,
  FullPlayRigController,
  UnifiedMachineVisualManifest,
} from './UnifiedMachineLoader';
import {
  buildLampBatch,
  createArcadeToonMaterial,
  getSharedVertexNeonMaterial,
  getStudioChromeMaterial,
  type LampBatch,
  type LampMeshEntry,
  type LightPoolEntry,
} from './materials';

export interface DropTargetRig {
  id: string;
  bankId: string;
  mesh: THREE.Object3D;
  baseY: number;
}

export interface SpinnerRig {
  id: string;
  flagPivot: THREE.Object3D;
}

export function requireNode(
  root: THREE.Object3D,
  name: string,
  contextLabel = 'AssetLoader',
): THREE.Object3D {
  const obj = root.getObjectByName(name);
  if (!obj) {
    throw new Error(`[${contextLabel}] Missing required Blender node "${name}"`);
  }
  return obj;
}

export function requireLampIndex(
  indices: Readonly<Record<string, number>>,
  key: string,
  contextLabel = 'AssetLoader',
): number {
  const idx = indices[key];
  if (idx === undefined) {
    throw new Error(`[${contextLabel}] Missing lamp schema key "${key}"`);
  }
  return idx;
}

let sharedRoomToonMat: THREE.MeshToonMaterial | null = null;
let sharedRoomNeonMat: THREE.MeshBasicMaterial | null = null;
let sharedRoomBorderMat: THREE.MeshBasicMaterial | null = null;
let sharedSolidToonMat: THREE.MeshToonMaterial | null = null;
let sharedTranslucentToonMat: THREE.MeshToonMaterial | null = null;
let sharedBallShadowTexture: THREE.Texture | null = null;
let sharedFallbackWhiteTexture: THREE.DataTexture | null = null;

export function getSharedFallbackWhiteTexture(): THREE.DataTexture {
  if (sharedFallbackWhiteTexture) return sharedFallbackWhiteTexture;
  const data = new Uint8Array([255, 255, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  sharedFallbackWhiteTexture = tex;
  return tex;
}

export function getSharedRoomToonMaterial(): THREE.MeshToonMaterial {
  if (!sharedRoomToonMat) {
    sharedRoomToonMat = createArcadeToonMaterial({
      vertexColors: true,
      rimStrength: 0.12,
    });
  }
  return sharedRoomToonMat;
}

export function getSharedRoomNeonMaterial(): THREE.MeshBasicMaterial {
  if (!sharedRoomNeonMat) {
    sharedRoomNeonMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: true,
      fog: true,
    });
  }
  return sharedRoomNeonMat;
}

export function getSharedRoomBorderMaterial(): THREE.MeshBasicMaterial {
  if (!sharedRoomBorderMat) {
    sharedRoomBorderMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: true,
      fog: true,
    });
  }
  return sharedRoomBorderMat;
}

export function getSharedSolidToonMaterial(): THREE.MeshToonMaterial {
  if (!sharedSolidToonMat) {
    sharedSolidToonMat = createArcadeToonMaterial({
      vertexColors: true,
      rimStrength: 0.24,
    });
  }
  return sharedSolidToonMat;
}

export function getSharedTranslucentToonMaterial(): THREE.MeshToonMaterial {
  if (!sharedTranslucentToonMat) {
    sharedTranslucentToonMat = createArcadeToonMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      side: THREE.DoubleSide,
      rimStrength: 0.18,
    });
  }
  return sharedTranslucentToonMat;
}

export function getSharedBallShadowTexture(): THREE.Texture {
  if (sharedBallShadowTexture) return sharedBallShadowTexture;
  const size = 64;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas') as Partial<HTMLCanvasElement>;
    if (canvas && typeof canvas.getContext === 'function') {
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const grad = ctx.createRadialGradient(
          size / 2,
          size / 2,
          2,
          size / 2,
          size / 2,
          size / 2,
        );
        grad.addColorStop(0, 'rgba(0, 0, 0, 0.96)');
        grad.addColorStop(0.5, 'rgba(0, 0, 0, 0.58)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);
      }
      const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
      tex.colorSpace = THREE.SRGBColorSpace;
      sharedBallShadowTexture = tex;
      return tex;
    }
  }

  // Headless Node/Vitest fallback when HTMLCanvasElement is unavailable
  const data = new Uint8Array(size * size * 4);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
      const alpha = r >= 1 ? 0 : Math.round(245 * Math.pow(1 - r, 1.6));
      data[(y * size + x) * 4 + 3] = alpha;
    }
  }
  const fallbackTex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  fallbackTex.colorSpace = THREE.SRGBColorSpace;
  fallbackTex.needsUpdate = true;
  sharedBallShadowTexture = fallbackTex;
  return fallbackTex;
}

/**
 * Returns `true` if `mat` is a shared module-level singleton material (room/solid/translucent
 * vertex-colored toon materials, vertex neon, or cached `StudioChrome` `MeshMatcapMaterial`s)
 * that MUST NEVER be disposed during per-bay `downgradeToShell()`.
 */
export function isSharedSingletonMaterial(mat: THREE.Material): boolean {
  if (
    mat === sharedRoomToonMat ||
    mat === sharedRoomNeonMat ||
    mat === sharedRoomBorderMat ||
    mat === sharedSolidToonMat ||
    mat === sharedTranslucentToonMat ||
    mat === getSharedVertexNeonMaterial()
  ) {
    return true;
  }
  // All MeshMatcapMaterials in the kit live in getStudioChromeMaterial()'s singleton cache
  if (mat instanceof THREE.MeshMatcapMaterial) {
    return true;
  }
  return false;
}

/** Grounded dark radial contact shadow directly beneath the steel pinball */
export function createBallContactShadow(ballRadius: number): {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
} {
  const mat = new THREE.MeshBasicMaterial({
    map: getSharedBallShadowTexture(),
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(ballRadius * 2.65, ballRadius * 2.65), mat);
  mesh.rotation.x = -Math.PI * 0.5;
  mesh.position.y = 0.0022;
  mesh.scale.set(0.96, 0.96, 1);
  mesh.renderOrder = 2;
  mesh.visible = false;
  return { mesh, mat };
}

/**
 * Updates a ball contact shadow with height-aware overhead key-light offset, soft penumbra expansion,
 * and playfield bounds clamping (`0` heap allocations, `0` extra draw calls).
 */
export function updateBallContactShadow(
  shadowMesh: THREE.Mesh,
  shadowMat: THREE.MeshBasicMaterial,
  ballX: number,
  ballZ: number,
  ballHeight: number,
  surfaceY: number,
  halfWidth: number,
  halfLength: number,
  ballRadius: number,
  baseOpacity = 0.92,
  surfaceSlopeX = 0,
  surfaceMeshY = surfaceY,
): void {
  const heightAboveSurface = Math.max(0, ballHeight - surfaceY);
  const elevH = heightAboveSurface <= 0.002 ? 0 : heightAboveSurface - 0.002;

  const minX = -halfWidth + ballRadius;
  const maxX = halfWidth - ballRadius;
  const minZ = -halfLength + ballRadius;
  const maxZ = halfLength - ballRadius;

  const rawX = ballX - elevH * 0.095;
  const rawZ = ballZ - elevH * 0.28;
  const clampedX = rawX < minX ? minX : rawX > maxX ? maxX : rawX;
  const clampedZ = rawZ < minZ ? minZ : rawZ > maxZ ? maxZ : rawZ;

  shadowMesh.position.set(clampedX, surfaceMeshY + 0.0022, clampedZ);
  shadowMesh.rotation.x = -Math.PI * 0.5 + surfaceSlopeX;

  const scale = 0.96 + elevH * 7.6;
  shadowMesh.scale.set(scale, scale, 1);
  shadowMat.opacity = baseOpacity / (1 + elevH * 11.5);
}

/**
 * Disposes shared procedural CanvasTextures and shared vertex-colored Toon materials,
 * resetting module-level caches to `null` so subsequent remounts upload fresh GPU resources.
 */
export function disposeSharedProceduralTextures(): void {
  if (sharedBallShadowTexture) {
    sharedBallShadowTexture.dispose();
    sharedBallShadowTexture = null;
  }
  if (sharedFallbackWhiteTexture) {
    sharedFallbackWhiteTexture.dispose();
    sharedFallbackWhiteTexture = null;
  }
  if (sharedRoomToonMat) {
    sharedRoomToonMat.dispose();
    sharedRoomToonMat = null;
  }
  if (sharedRoomNeonMat) {
    sharedRoomNeonMat.dispose();
    sharedRoomNeonMat = null;
  }
  if (sharedRoomBorderMat) {
    sharedRoomBorderMat.dispose();
    sharedRoomBorderMat = null;
  }
  if (sharedSolidToonMat) {
    sharedSolidToonMat.dispose();
    sharedSolidToonMat = null;
  }
  if (sharedTranslucentToonMat) {
    sharedTranslucentToonMat.dispose();
    sharedTranslucentToonMat = null;
  }
}

/**
 * Locally bakes vertex colors and merges internal child sub-meshes inside a rigid kinematic pivot
 * (`Flipper_*`, `Plunger_Rod`, `SpinnerFlag_*`, `Batcave_Diverter`) so the pivot keeps its exact
 * origin & dynamic rotation/translation while collapsing child meshes into 1–2 draw calls.
 */
export function bakeAndMergeRigidPivot(pivot: THREE.Object3D): void {
  const solidMat = getSharedSolidToonMaterial();
  const chromeMat = getStudioChromeMaterial({ vertexColors: true });
  bakeSubtreeMaterialsToVertexColors(pivot, {
    sharedSolidToonMat: solidMat,
    sharedChromeVertexMat: chromeMat,
  });
  pivot.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    child.castShadow = false;
    child.receiveShadow = false;
    child.renderOrder = 0;
  });
  mergeStaticMeshes(pivot, () => false);
}

/**
 * Locally bakes vertex colors and merges static backbox shell/trim/grille meshes inside
 * `Backbox_Root` (preserving `Backbox_Translite`) WITHOUT flattening `Backbox_Root` into
 * `cabinetRoot`, keeping the `-85°` Play View backbox hinge 100% intact.
 */
export function bakeAndMergeBackbox(backboxRoot: THREE.Object3D | null): void {
  if (!backboxRoot) return;
  const solidMat = getSharedSolidToonMaterial();
  const chromeMat = getStudioChromeMaterial({ vertexColors: true });
  bakeSubtreeMaterialsToVertexColors(backboxRoot, {
    shouldSkip: (obj) => obj.name === 'Backbox_Translite',
    sharedSolidToonMat: solidMat,
    sharedChromeVertexMat: chromeMat,
  });
  backboxRoot.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || child.name === 'Backbox_Translite') return;
    child.castShadow = true;
    child.receiveShadow = false;
    child.renderOrder = 0;
  });
  mergeStaticMeshes(backboxRoot, (obj) => obj.name === 'Backbox_Translite');
}

/**
 * Clones a GLB node's `MeshStandardMaterial` before applying per-node color/metalness/roughness
 * overrides so sibling meshes sharing the same GLTF material index are never mutated, and disposes
 * the original GLTF material if no other mesh in `root` references it.
 */
export function overrideNodeStandardMaterial(
  root: THREE.Object3D,
  nodeName: string,
  overrides: {
    colorHex?: number;
    metalness?: number;
    roughness?: number;
  },
): void {
  const node = root.getObjectByName(nodeName);
  if (!node) return;

  const maybeOrphaned = new Set<THREE.Material>();
  node.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || Array.isArray(child.material)) return;
    const srcMat = child.material;
    if (!(srcMat instanceof THREE.MeshStandardMaterial)) return;

    const cloned = srcMat.clone();
    if (overrides.colorHex !== undefined) {
      cloned.color.setHex(overrides.colorHex);
    }
    if (overrides.metalness !== undefined) {
      cloned.metalness = overrides.metalness;
    }
    if (overrides.roughness !== undefined) {
      cloned.roughness = overrides.roughness;
    }
    child.material = cloned;
    maybeOrphaned.add(srcMat);
  });

  if (maybeOrphaned.size > 0) {
    root.traverse((other) => {
      if (!(other instanceof THREE.Mesh)) return;
      const mats = Array.isArray(other.material) ? other.material : [other.material];
      for (const m of mats) {
        if (m) maybeOrphaned.delete(m);
      }
    });
    for (const orphan of maybeOrphaned) {
      orphan.dispose();
    }
  }
}

function configureSpaceCadetGlassAndAcrylics(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const name = obj.name;

    // Eliminate top playfield glass glare & full-screen alpha overdraw completely!
    if (
      name === 'Cabinet_Glass' ||
      name === 'Cabinet_TopGlass' ||
      name === 'BallTray_Glass' ||
      name === 'Backbox_Screen' ||
      name.startsWith('SideConsole') ||
      name.startsWith('LeftConsole')
    ) {
      obj.visible = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
      return;
    }

    // Unify translucent ramp & elevated launch-deck acrylics onto sharedTranslucentToonMat
    if (
      name === 'Ramp_Left_Deck' ||
      name === 'LaunchDeck_Platform' ||
      name === 'LaunchDeck_Walls'
    ) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 3;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial) {
          m.transparent = true;
          m.opacity = 0.56;
          m.depthWrite = false;
          m.side = THREE.DoubleSide;
        }
      }
    }
  });
}

interface SpaceCadetPlayfieldBuildResult {
  artDeckMesh: THREE.Mesh;
  artDeckMat: THREE.MeshToonMaterial;
  pinballProto: THREE.Mesh;
  ballMesh: THREE.Mesh;
  ballShadowMesh: THREE.Mesh;
  ballShadowMat: THREE.MeshBasicMaterial;
  leftFlipperPivot: THREE.Object3D;
  rightFlipperPivot: THREE.Object3D;
  dropTargets: Record<string, DropTargetRig>;
  spinners: Record<string, SpinnerRig>;
  centerPostMesh: THREE.Object3D;
  centerPostBaseY: number;
  lampBatch: LampBatch;
}

function setupSpaceCadetPlayfield(
  pfPartsScene: THREE.Object3D,
  playfieldRoot: THREE.Group,
  playfieldTex: THREE.Texture | null,
): SpaceCadetPlayfieldBuildResult {
  const sharedSolidMat = getSharedSolidToonMaterial();
  const sharedTranslucentMat = getSharedTranslucentToonMaterial();
  const sharedChromeVertexMat = getStudioChromeMaterial({ vertexColors: true });
  const studioChromeBallMat = getStudioChromeMaterial();

  configureSpaceCadetGlassAndAcrylics(pfPartsScene);

  // Crisp glare-free ArcadeToon playfield art deck with static directional shadow reception
  const artDeckMesh = requireNode(pfPartsScene, 'Playfield_ArtDeck') as THREE.Mesh;
  const artDeckMat = createArcadeToonMaterial({
    map: playfieldTex,
    colorHex: playfieldTex ? 0xffffff : 0x0c142c,
    rimStrength: 0,
  });
  artDeckMesh.material = artDeckMat;
  artDeckMesh.castShadow = false;
  artDeckMesh.receiveShadow = true;
  artDeckMesh.renderOrder = 0;

  // High-contrast Studio Chrome matcap pinball + grounded dark contact shadow
  const pinballProto = requireNode(pfPartsScene, 'Pinball_Steel') as THREE.Mesh;
  pinballProto.material = studioChromeBallMat;
  pinballProto.visible = false;

  const ballMesh = pinballProto.clone();
  ballMesh.name = 'Active_Pinball';
  ballMesh.castShadow = false;
  ballMesh.receiveShadow = false;
  ballMesh.visible = false;
  playfieldRoot.add(ballMesh);

  const { mesh: ballShadowMesh, mat: ballShadowMat } = createBallContactShadow(TABLE.ballRadius);
  playfieldRoot.add(ballShadowMesh);

  // Locally batch Flippers & Kinetic Spinners BEFORE setting rest rotations or merging playfield
  const leftFlipperPivot = requireNode(pfPartsScene, 'Flipper_Left');
  const rightFlipperPivot = requireNode(pfPartsScene, 'Flipper_Right');
  bakeAndMergeRigidPivot(leftFlipperPivot);
  bakeAndMergeRigidPivot(rightFlipperPivot);
  leftFlipperPivot.rotation.y = -TABLE.flippers.left.restAngle;
  rightFlipperPivot.rotation.y = -TABLE.flippers.right.restAngle;

  const spinners: Record<string, SpinnerRig> = {};
  for (const sp of TABLE.spinners) {
    const flagPivot = requireNode(pfPartsScene, `SpinnerFlag_${sp.id}`);
    bakeAndMergeRigidPivot(flagPivot);
    spinners[sp.id] = {
      id: sp.id,
      flagPivot,
    };
  }

  // Register all Space Cadet lamps + 8 light pools into GPU LampBatch!
  const lampIndices = SPACE_CADET_LAMP_SCHEMA.indices;
  const lampEntries: LampMeshEntry[] = [];
  const lightPools: LightPoolEntry[] = [];

  // 1. 7 Pop Bumpers (4 Attack + 3 Elevated Launch Bumpers) + 7 Surface Light Pools
  // Share each bumper's lampIndex across BOTH BumperCap and BumperRing so tier color upgrades
  // (Blue -> Green -> Yellow -> Red) illuminate ring & cap dynamically with 0 extra draw calls!
  for (const b of TABLE.bumpers) {
    const capObj = requireNode(pfPartsScene, `BumperCap_${b.id}`);
    const ringObj = requireNode(pfPartsScene, `BumperRing_${b.id}`);
    const lampIndex = requireLampIndex(lampIndices, b.id);
    const baseElev = b.layer === 'launch_deck' ? TABLE.launchDeck.height : 0;

    lampEntries.push({
      lampIndex,
      object: capObj,
      fallbackColorHex: 0x1d78ff,
      isDynamicTransform: false,
    });
    lampEntries.push({
      lampIndex,
      object: ringObj,
      fallbackColorHex: 0x1d78ff,
      isDynamicTransform: false,
    });
    lightPools.push({
      lampIndex,
      x: b.x,
      yHeight: baseElev + 0.0018,
      z: b.y,
      radius: b.radius * 2.55,
      baseColorHex: 0x1d78ff,
      weight: 0.24,
    });
  }

  // 2. 4 Slingshots & Upper Rebounders
  for (const s of TABLE.slingshots) {
    const capObj = requireNode(pfPartsScene, `SlingshotCap_${s.id}`);
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, s.id),
      object: capObj,
      fallbackColorHex: s.emissive || s.color,
      isDynamicTransform: false,
    });
  }

  // 3. 9 Kinematic Drop Targets (`isDynamicTransform: true` so mesh.position.y animates!)
  const dropTargets: Record<string, DropTargetRig> = {};
  for (const bank of TABLE.dropTargetBanks) {
    for (const target of bank.targets) {
      const mesh = requireNode(pfPartsScene, `DropTarget_${target.id}`);
      mesh.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = false;
          child.receiveShadow = false;
        }
      });
      dropTargets[target.id] = {
        id: target.id,
        bankId: target.bankId,
        mesh,
        baseY: mesh.position.y,
      };
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, target.id),
        object: mesh,
        fallbackColorHex: target.emissive || target.color || 0xffd166,
        isDynamicTransform: true,
      });
    }
  }

  // 4. 13 Standup Targets + 13 Standup LEDs
  for (const target of TABLE.standupTargets) {
    const targetObj = requireNode(pfPartsScene, `StandupTarget_${target.id}`);
    const ledObj = requireNode(pfPartsScene, `StandupLED_${target.id}`);
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `standup_target:${target.id}`),
      object: targetObj,
      fallbackColorHex: target.emissive || target.color,
      isDynamicTransform: false,
    });
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `standup_led:${target.id}`),
      object: ledObj,
      fallbackColorHex: target.emissive || target.color,
      isDynamicTransform: false,
    });
  }

  // 5. 18 Rollover Lane LEDs
  for (const lane of TABLE.rolloverLanes) {
    const ledObj = requireNode(pfPartsScene, `RolloverLED_${lane.id}`);
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `rollover:${lane.id}`),
      object: ledObj,
      fallbackColorHex: lane.emissive || lane.color,
      isDynamicTransform: false,
    });
  }

  // 6. 3 Ramp Entrance Chevron LEDs
  for (let i = 0; i < 3; i++) {
    const ledObj = requireNode(pfPartsScene, `Ramp_LED_${i}`);
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `ramp_led_${i}`),
      object: ledObj,
      fallbackColorHex: 0xffc838,
      isDynamicTransform: false,
    });
  }

  // 7. Concentric Outer (18 Blue Progress) & Inner (9 Orange Rank) Center Ring LEDs
  const outerRingCount = TABLE.centerRings?.outerCount ?? 18;
  for (let i = 0; i < outerRingCount; i++) {
    const ledObj = pfPartsScene.getObjectByName(`CenterRingLED_${i}`);
    if (ledObj) {
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, `center_ring_${i}`),
        object: ledObj,
        fallbackColorHex: 0x26b6ff,
        isDynamicTransform: false,
      });
    }
  }

  const innerRingCount = TABLE.centerRings?.innerCount ?? 9;
  for (let i = 0; i < innerRingCount; i++) {
    const ledObj = pfPartsScene.getObjectByName(`InnerRingLED_${i}`);
    if (ledObj) {
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, `inner_ring_${i}`),
        object: ledObj,
        fallbackColorHex: 0xff6a1a,
        isDynamicTransform: false,
      });
    }
  }

  // 8. Pop-Up Green Center Drain Post (`CenterPost_Blocker`, `isDynamicTransform: true`)
  // Temporarily detach child `CenterPost_ChromeCap` so `buildLampBatch` only converts the post body!
  const centerPostObj = pfPartsScene.getObjectByName('CenterPost_Blocker');
  let centerPostMesh: THREE.Object3D;
  let centerPostBaseY: number;
  let centerPostCap: THREE.Object3D | null = null;
  if (centerPostObj) {
    centerPostMesh = centerPostObj;
    centerPostBaseY = centerPostObj.position.y;
    if (centerPostObj instanceof THREE.Mesh) {
      centerPostObj.castShadow = false;
      centerPostObj.receiveShadow = false;
    }
    centerPostCap = centerPostObj.getObjectByName('CenterPost_ChromeCap') ?? null;
    if (centerPostCap) {
      centerPostCap.removeFromParent();
    }
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, 'center_post'),
      object: centerPostObj,
      fallbackColorHex: 0x18e85c,
      isDynamicTransform: true,
    });
  } else {
    centerPostMesh = new THREE.Object3D();
    centerPostBaseY = 0;
  }

  // 9. Remaining Feature LEDs + Gravity Well Red Core Light Pool
  const pushOptionalStaticLamp = (nodeName: string, schemaKey: string, fallbackColorHex: number) => {
    const obj = pfPartsScene.getObjectByName(nodeName);
    if (obj) {
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, schemaKey),
        object: obj,
        fallbackColorHex,
        isDynamicTransform: false,
      });
    }
  };

  pushOptionalStaticLamp('ReDeploy_LED', 'redeploy', 0x12f078);
  pushOptionalStaticLamp('ReplayLeft_LED', 'replay_left', 0x12f078);
  pushOptionalStaticLamp('ReplayRight_LED', 'replay_right', 0x12f078);
  pushOptionalStaticLamp('KickbackLED_kickback_left', 'kickback_left', 0xffd824);
  pushOptionalStaticLamp('KickbackLED_kickback_right', 'kickback_right', 0xffd824);
  pushOptionalStaticLamp('ExtraBall_left', 'extra_ball_left', 0xffe026);
  pushOptionalStaticLamp('ExtraBall_right', 'extra_ball_right', 0xffe026);
  pushOptionalStaticLamp('MissionActive_LED', 'mission_active', 0xff2238);
  pushOptionalStaticLamp('Hyperspace_ReflexLED', 'hyperspace_reflex', 0xffe04a);

  for (let i = 0; i < 6; i++) {
    pushOptionalStaticLamp(`DeployArch_LED_${i}`, `deploy_arch_${i}`, 0xffd824);
  }
  for (let i = 0; i < 3; i++) {
    pushOptionalStaticLamp(`Hyperspace_ChaseLED_${i}`, `hyperspace_chase_${i}`, 0x38e8ff);
    pushOptionalStaticLamp(`KickbackPath_left_${i}`, `kickback_path_left_${i}`, 0xb43cff);
    pushOptionalStaticLamp(`KickbackPath_right_${i}`, `kickback_path_right_${i}`, 0xb43cff);
  }
  for (let i = 0; i < 4; i++) {
    pushOptionalStaticLamp(`MultLadder_LED_${i}`, `mult_ladder_${i}`, 0xffa21a);
    pushOptionalStaticLamp(`BoosterLadder_LED_${i}`, `booster_ladder_${i}`, 0x2ad8ff);
  }
  for (let i = 0; i < 3; i++) {
    pushOptionalStaticLamp(`MedalLadder_LED_${i}`, `medal_ladder_${i}`, 0xffe040);
  }

  for (let i = 0; i < TABLE.wormholes.length; i++) {
    const w = TABLE.wormholes[i];
    pushOptionalStaticLamp(`WormholeLED_${w.id}`, w.id, w.emissive || w.color || 0x26d8ff);
    pushOptionalStaticLamp(
      `WormholeArrow_${w.id}`,
      `wormhole_arrow_${i}`,
      w.emissive || w.color || 0x26d8ff,
    );
  }

  for (let i = 0; i < TABLE.kickouts.hyperspace.ledPositions.length; i++) {
    pushOptionalStaticLamp(`Hyperspace_LED_${i}`, `hyperspace_${i}`, 0x38e8ff);
  }

  pushOptionalStaticLamp('BlackHole_LED', 'black_hole', 0xb43cff);

  const gwLampIndex = requireLampIndex(lampIndices, 'gravity_well_core');
  pushOptionalStaticLamp('GravityWell_CoreLED', 'gravity_well_core', 0xff182e);
  lightPools.push({
    lampIndex: gwLampIndex,
    x: TABLE.kickouts.gravityWell.x,
    yHeight: 0.0017,
    z: TABLE.kickouts.gravityWell.y,
    radius: 0.095,
    baseColorHex: 0xff182e,
    weight: 0.22,
  });

  playfieldRoot.updateMatrixWorld(true);
  const lampBatch = buildLampBatch({
    root: playfieldRoot,
    lampCount: SPACE_CADET_LAMP_SCHEMA.count,
    lamps: lampEntries,
    lightPools,
    castShadowOnStatic: true,
  });

  // Re-attach Studio Chrome cap onto retractable CenterPost_Blocker
  if (centerPostCap && centerPostObj) {
    centerPostCap.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.material = studioChromeBallMat;
        child.castShadow = false;
        child.receiveShadow = false;
      }
    });
    centerPostObj.add(centerPostCap);
  }

  // Bake vertex colors & merge all remaining static playfield geometry into 3 draw calls!
  // Dynamic nodes (`Flipper_*`, `CenterPost_Blocker`, `SpinnerFlag_*`, `DropTarget_*`, `Pinball_Steel`, `Active_Pinball`)
  // are strictly excluded from static merging!
  const isPlayfieldProtected = (obj: THREE.Object3D): boolean => {
    const n = obj.name;
    if (
      n === 'Flipper_Left' ||
      n === 'Flipper_Right' ||
      n === 'CenterPost_Blocker' ||
      n === 'Playfield_ArtDeck' ||
      n === 'Pinball_Steel' ||
      n === 'Active_Pinball' ||
      n.startsWith('SpinnerFlag_') ||
      n.startsWith('DropTarget_') ||
      n.startsWith('Spinner_') ||
      n.startsWith('Ball_')
    ) {
      return true;
    }
    if (
      obj instanceof THREE.Mesh &&
      (obj.material === lampBatch.lampMaterial || obj.material === lampBatch.poolMaterial)
    ) {
      return true;
    }
    return false;
  };

  bakeSubtreeMaterialsToVertexColors(pfPartsScene, {
    shouldSkip: isPlayfieldProtected,
    sharedSolidToonMat: sharedSolidMat,
    sharedChromeVertexMat,
    sharedTranslucentToonMat: sharedTranslucentMat,
  });

  pfPartsScene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    if (obj.material === sharedTranslucentMat) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 3;
      return;
    }
    if (obj.material === sharedSolidMat || obj.material === sharedChromeVertexMat) {
      let cur: THREE.Object3D | null = obj.parent;
      while (cur && cur !== pfPartsScene) {
        if (
          cur === leftFlipperPivot ||
          cur === rightFlipperPivot ||
          cur.name.startsWith('SpinnerFlag_')
        ) {
          return;
        }
        cur = cur.parent;
      }
      obj.castShadow = true;
      obj.receiveShadow = false;
      obj.renderOrder = 0;
    }
  });

  mergeStaticMeshes(pfPartsScene, isPlayfieldProtected);

  return {
    artDeckMesh,
    artDeckMat,
    pinballProto,
    ballMesh,
    ballShadowMesh,
    ballShadowMat,
    leftFlipperPivot,
    rightFlipperPivot,
    dropTargets,
    spinners,
    centerPostMesh,
    centerPostBaseY,
    lampBatch,
  };
}

/**
 * Declarative Two-Tier Visual Manifest for Machine #1 (Space Cadet) consumed by `UnifiedMachineLoader`.
 */
export const SPACE_CADET_VISUAL_MANIFEST: UnifiedMachineVisualManifest = {
  id: 'space_cadet',
  cabinetModelUrl: '/assets/models/cabinet.glb',
  playfieldModelUrl: '/assets/models/playfield_parts.glb',
  textures: {
    backglassUrl: '/assets/textures/space_cadet/backglass_translite.webp',
    sidesUrl: '/assets/textures/space_cadet/cabinet_sides.webp',
    frontUrl: '/assets/textures/space_cadet/cabinet_front.webp',
    apronUrl: '/assets/textures/space_cadet/apron.webp',
    playfieldPreviewUrl: '/assets/textures/space_cadet/playfield_preview.webp',
    playfieldFullUrl: '/assets/textures/space_cadet/playfield.webp',
  },
  playfieldHeightY: TABLE.playfieldHeightY,
  tiltRad: TABLE.tiltRad,
  playfieldWidth: TABLE.width,
  playfieldLength: TABLE.length,
  ballRadius: TABLE.ballRadius,
  ballsPerGame: TABLE.ballsPerGame,
  plungerRestZ: TABLE.plunger.restY,
  plungerMaxPull: TABLE.plunger.maxPullDistance,
  backboxTransliteTintHex: 0xf6f8ff,
  sideFallbackColorHex: 0x0b132b,
  playfieldFallbackColorHex: 0x0c142c,
  attractAccentColorHex: 0x38bdf8,
  attractSecondaryColorHex: 0xfbbf24,
  cabinetTrimOverrides: [
    { nodeName: 'Cabinet_SideRails', colorHex: 0x162240, metalness: 0 },
    { nodeName: 'Cabinet_RearTrim', colorHex: 0x162240, metalness: 0 },
    { nodeName: 'Cabinet_LockdownTrim', colorHex: 0x1e2c4f, metalness: 0 },
    { nodeName: 'Backbox_ChromeTrim', colorHex: 0x1e2c4f, metalness: 0 },
  ],
  lampSchema: SPACE_CADET_LAMP_SCHEMA,
  buildFullPlayController(ctx: FullPlayBuildContext): FullPlayRigController {
    const manifestId = this.id;
    const built = setupSpaceCadetPlayfield(
      ctx.playfieldScene,
      ctx.playfieldRoot,
      ctx.playfieldFullTex,
    );
    ctx.registerOwnedMaterial(built.artDeckMat);
    ctx.registerOwnedMaterial(built.ballShadowMat);
    ctx.registerOwnedGeometry(built.ballShadowMesh.geometry);

    const dropTargetList = Object.values(built.dropTargets);
    const spinnerList = Object.values(built.spinners);
    const halfWidth = TABLE.width * 0.5;
    const halfLength = TABLE.length * 0.5;

    let centerPostLift = 0;
    let smoothedBallHeight = 0;
    let prevBallVisible = false;

    return {
      lampBatch: built.lampBatch,
      syncDynamicMeshes(hub, dt) {
        const payload = hub.machines?.[manifestId] ?? hub.machines?.space_cadet;
        const p = payload?.kind === 'space_cadet' ? payload.physics : hub.machine1Physics;
        if (!p) return;

        const ballVisible = p.ballActive && !p.ballCaptured;
        built.ballMesh.visible = ballVisible;
        built.ballShadowMesh.visible = ballVisible;
        if (ballVisible) {
          const targetHeight = Math.max(0, p.ballHeight);
          if (!prevBallVisible) {
            smoothedBallHeight = targetHeight;
          } else {
            smoothedBallHeight += (targetHeight - smoothedBallHeight) * Math.min(1, dt * 36);
          }
          built.ballMesh.position.set(p.ballX, smoothedBallHeight + TABLE.ballRadius, p.ballY);

          const onLaunchDeck =
            p.ballLayer === 'launch_deck' &&
            smoothedBallHeight >= TABLE.launchDeck.height - 0.008;
          const surfaceY = onLaunchDeck ? TABLE.launchDeck.height : 0;
          updateBallContactShadow(
            built.ballShadowMesh,
            built.ballShadowMat,
            p.ballX,
            p.ballY,
            smoothedBallHeight,
            surfaceY,
            halfWidth,
            halfLength,
            TABLE.ballRadius,
            onLaunchDeck ? 0.84 : 0.92,
          );
        }
        prevBallVisible = ballVisible;

        built.leftFlipperPivot.rotation.y = -p.leftFlipperAngle;
        built.rightFlipperPivot.rotation.y = -p.rightFlipperAngle;

        const targetPostLift = p.centerPostUp ? 1 : 0;
        centerPostLift += (targetPostLift - centerPostLift) * Math.min(1, dt * 18);
        built.centerPostMesh.position.y =
          built.centerPostBaseY - (1 - centerPostLift) * 0.022;

        for (let i = 0; i < dropTargetList.length; i++) {
          const dtRig = dropTargetList[i];
          const state = p.dropTargets[dtRig.id];
          if (state) {
            dtRig.mesh.position.y = dtRig.baseY - state.dropAmount * 0.032;
          }
        }
        for (let i = 0; i < spinnerList.length; i++) {
          const spRig = spinnerList[i];
          const sp = p.spinners[spRig.id];
          if (sp) {
            spRig.flagPivot.rotation.x = sp.angle;
          }
        }
      },
    };
  },
};
