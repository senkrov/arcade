import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CrtScreenSurface, type CrtQualityMode } from '../arcade/core';
import { GALAGA_VISUAL_MANIFEST } from '../arcade/galaga';
import { VIDEO_POKER_VISUAL_MANIFEST } from '../arcade/videoPoker';
import type { ArcadeHubSnapshot } from '../machines/ArcadeHub';
import type { MachineId } from '../machines/registry';
import type { MachineLampSchema } from '../machines/types';
import {
  SPACE_CADET_VISUAL_MANIFEST,
  bakeAndMergeBackbox,
  bakeAndMergeRigidPivot,
  getSharedFallbackWhiteTexture,
  getSharedRoomBorderMaterial,
  getSharedRoomNeonMaterial,
  getSharedRoomToonMaterial,
  getSharedSolidToonMaterial,
  isSharedSingletonMaterial,
  overrideNodeStandardMaterial,
} from './AssetLoader';
import { BallTrayView } from './BallTrayView';
import { BATMAN_VISUAL_MANIFEST } from './BatmanAssetLoader';
import {
  bakeSubtreeMaterialsToVertexColors,
  mergeStaticMeshes,
  stampSolidVertexColor,
} from './StaticBatcher';
import {
  createArcadeToonMaterial,
  createArcadeTransliteMaterial,
  getSharedVertexNeonMaterial,
  getStudioChromeMaterial,
  type LampBatch,
} from './materials';

export type MachineRigTier = 'SHELL' | 'HYDRATING' | 'FULL' | 'DISPOSED';

export interface MachineTextureUrls {
  readonly backglassUrl: string;
  readonly sidesUrl: string;
  readonly frontUrl: string;
  readonly apronUrl: string;
  readonly playfieldPreviewUrl: string;
  readonly playfieldFullUrl: string;
  readonly extraTextures?: Readonly<Record<string, { url: string; flipY: boolean }>>;
}

export interface MachineTrimOverride {
  readonly nodeName: string;
  readonly colorHex: number;
  readonly metalness: number;
}

export interface FullPlayBuildContext {
  readonly playfieldScene: THREE.Object3D;
  readonly playfieldRoot: THREE.Group;
  readonly playfieldFullTex: THREE.Texture | null;
  readonly extraTextures: Readonly<Record<string, THREE.Texture | null>>;
  readonly anisotropy: number;
  /** Register per-table geometries/materials so `downgradeToShell()` disposes ONLY table-owned GPU resources and NEVER shared kit singletons! */
  readonly registerOwnedGeometry: (geo: THREE.BufferGeometry) => void;
  readonly registerOwnedMaterial: (mat: THREE.Material) => void;
}

export interface FullPlayRigController {
  readonly lampBatch: LampBatch;
  syncDynamicMeshes(hub: ArcadeHubSnapshot, dt: number): void;
  dispose?(): void;
}

export interface PinballMachineVisualManifest {
  readonly kind?: 'pinball';
  readonly id: MachineId;
  readonly cabinetModelUrl: string;
  readonly playfieldModelUrl: string;
  readonly textures: MachineTextureUrls;
  readonly playfieldHeightY: number;
  readonly tiltRad: number;
  readonly playfieldWidth: number;
  readonly playfieldLength: number;
  readonly ballRadius: number;
  readonly ballsPerGame: number;
  readonly plungerRestZ: number;
  readonly plungerMaxPull: number;
  readonly backboxTransliteTintHex: number;
  readonly sideFallbackColorHex: number;
  readonly playfieldFallbackColorHex: number;
  readonly attractAccentColorHex: number;
  readonly attractSecondaryColorHex: number;
  readonly cabinetTrimOverrides: readonly MachineTrimOverride[];
  readonly lampSchema: MachineLampSchema;
  buildFullPlayController(ctx: FullPlayBuildContext): FullPlayRigController;
}

export interface UprightCrtTextureUrls {
  readonly marqueeUrl: string;
  readonly sidesUrl: string;
  readonly frontUrl: string;
  readonly bezelUrl: string;
  readonly controlPanelUrl: string;
}

export interface UprightCrtVisualManifest {
  readonly kind: 'arcade-crt';
  readonly id: MachineId;
  readonly cabinetModelUrl: string;
  readonly textures: UprightCrtTextureUrls;
  readonly crtLogicalWidth: number;
  readonly crtLogicalHeight: number;
  readonly crtFullScale?: number;
  readonly crtCurvature?: number;
  readonly crtCenterY: number;
  readonly crtCenterZ: number;
  readonly crtTiltRad: number;
  readonly crtWidth: number;
  readonly crtHeight: number;
  readonly marqueeTintHex: number;
  readonly sideFallbackColorHex: number;
  readonly cabinetTrimOverrides?: readonly MachineTrimOverride[];
}

export type UnifiedMachineVisualManifest =
  | PinballMachineVisualManifest
  | UprightCrtVisualManifest;

export interface ArcadeRoomRig {
  readonly roomRoot: THREE.Object3D;
  /** Creates a focus mat border positioned at `worldX` tinted to `colorHex` using a lightweight per-bay material. */
  createBayFocusBorder(worldX: number, colorHex: number): THREE.Mesh;
  /** Builds 1 merged vertex-colored neon cove mesh matching every active bay's `worldX` + accent color (0 extra draw calls). */
  syncBayAccentNeons?(
    bays: ReadonlyArray<{ worldX: number; colorHex: number }>,
    baySpacing?: number,
  ): void;
  /** Ensures hall width & odd/even pilaster parity align cleanly across `1..10+` bays. */
  fitRoomToBayCount(bayCount: number, baySpacing: number): void;
  dispose(): void;
}

export type PlayRigInteractionHit =
  | { readonly kind: 'crt'; readonly u: number; readonly v: number }
  | { readonly kind: 'action'; readonly action: string };

export interface TwoTierMachineRig {
  readonly id: MachineId;
  readonly kind: 'pinball' | 'arcade-crt';
  readonly bayRoot: THREE.Group;
  readonly cabinetRoot: THREE.Object3D;
  readonly backboxRoot: THREE.Object3D | null;
  readonly backboxRestY: number;
  readonly backboxRestZ: number;
  readonly backboxRestRotX: number;
  readonly playfieldRoot: THREE.Group;
  /**
   * 1 lightweight invisible O(1) box hitbox (`THREE.Mesh` with `visible = true`, `material.visible = false`,
   * `userData.machineId = id`) enclosing the cabinet + backbox for O(N bays) raycasting at 0 draw calls!
   */
  readonly proxyHitbox: THREE.Mesh;
  /** Present on `arcade-crt` rigs to drive straight-on Play View camera framing. */
  readonly crtCameraFrame?: {
    readonly centerY: number;
    readonly centerZ: number;
    readonly tiltRad: number;
    readonly width: number;
    readonly height: number;
  };

  getTier(): MachineRigTier;
  getLampBatch(): LampBatch | null;
  getCrtSurface?(): CrtScreenSurface | null;
  pickPlayInteraction?(raycaster: THREE.Raycaster): PlayRigInteractionHit | null;
  setQualityPreset?(quality: CrtQualityMode): void;
  hydratePlayRig(): Promise<void>;
  /** Releases full-tier GPU assets (`2048x4096` playfield or `2x` CRT `CanvasTexture`) restoring `SHELL` with `0` VRAM leaks! */
  downgradeToShell(): boolean;
  /** Updates shell attract shimmer / 15 Hz CRT attract when `SHELL`, or full dynamic meshes / 60 Hz CRT when `FULL`. */
  syncFrame(
    hub: ArcadeHubSnapshot,
    dt: number,
    timeSec: number,
    plungerOffset: number,
    ballsInTray: number,
  ): void;
  dispose(): void;
}

export const VISUAL_MANIFESTS: Partial<Record<MachineId, UnifiedMachineVisualManifest>> = {
  space_cadet: SPACE_CADET_VISUAL_MANIFEST,
  batman_1991: BATMAN_VISUAL_MANIFEST,
  galaga_1981: GALAGA_VISUAL_MANIFEST,
  video_poker: VIDEO_POKER_VISUAL_MANIFEST,
};

export function registerVisualManifest(
  id: MachineId,
  manifest: UnifiedMachineVisualManifest,
): void {
  VISUAL_MANIFESTS[id] = manifest;
}

export function getVisualManifest(id: MachineId): UnifiedMachineVisualManifest {
  const direct = (VISUAL_MANIFESTS as Record<string, UnifiedMachineVisualManifest | undefined>)[id];
  if (direct) return direct;
  if (String(id).toLowerCase().includes('batman')) {
    return BATMAN_VISUAL_MANIFEST;
  }
  return SPACE_CADET_VISUAL_MANIFEST;
}

const SHELL_PREVIEW_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;

#include <fog_pars_vertex>

void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const SHELL_PREVIEW_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uMap;
uniform float uHasMap;
uniform vec3 uFallbackColor;
uniform float uTime;
uniform vec3 uAccentColor;
uniform vec3 uSecondaryColor;

varying vec2 vUv;

#include <fog_pars_fragment>

void main() {
  vec3 baseCol = ( uHasMap > 0.5 ) ? texture2D( uMap, vUv ).rgb : uFallbackColor;

  // Smooth non-blinding traveling attract-light wave across the unhydrated shell deck (<= +0.18 shimmer)
  float diagPhase = ( vUv.x * 0.55 + vUv.y * 1.15 ) * 6.2831853 - uTime * 1.65;
  float diagWave = pow( 0.5 + 0.5 * sin( diagPhase ), 3.2 );

  vec2 centerDelta = ( vUv - vec2( 0.47, 0.56 ) ) * vec2( 1.0, 1.85 );
  float radialDist = length( centerDelta );
  float radialWave = pow( 0.5 + 0.5 * sin( radialDist * 9.5 - uTime * 2.15 ), 4.0 ) * exp( -1.6 * radialDist );

  float edgeDist = min( min( vUv.x, 1.0 - vUv.x ), min( vUv.y, 1.0 - vUv.y ) );
  float edgeMask = smoothstep( 0.02, 0.14, edgeDist );

  vec3 waveTint = mix(
    uAccentColor,
    uSecondaryColor,
    0.5 + 0.5 * sin( vUv.y * 4.5 + uTime * 0.85 )
  );
  float shimmer = clamp( 0.10 * diagWave + 0.08 * radialWave, 0.0, 0.18 ) * edgeMask;

  vec3 col = baseCol * 0.94 + waveTint * shimmer;
  gl_FragColor = vec4( col, 1.0 );

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

function createArcadeShellPreviewMaterial(params: {
  previewTex: THREE.Texture | null;
  fallbackColorHex: number;
  accentColorHex: number;
  secondaryColorHex: number;
}): THREE.ShaderMaterial {
  const uniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uMap: { value: null as THREE.Texture | null },
      uHasMap: { value: params.previewTex ? 1.0 : 0.0 },
      uFallbackColor: { value: new THREE.Color(params.fallbackColorHex) },
      uTime: { value: 0.0 },
      uAccentColor: { value: new THREE.Color(params.accentColorHex) },
      uSecondaryColor: { value: new THREE.Color(params.secondaryColorHex) },
    },
  ]);
  uniforms.uMap.value = params.previewTex ?? getSharedFallbackWhiteTexture();

  return new THREE.ShaderMaterial({
    name: 'ArcadeShellPreviewMaterial',
    uniforms,
    vertexShader: SHELL_PREVIEW_VERTEX_SHADER,
    fragmentShader: SHELL_PREVIEW_FRAGMENT_SHADER,
    fog: true,
    toneMapped: true,
  });
}

async function loadTextureSafe(
  loader: THREE.TextureLoader,
  url: string,
  flipY: boolean,
  anisotropy: number,
  isLinearData = false,
): Promise<THREE.Texture | null> {
  try {
    if (
      typeof createImageBitmap === 'function' &&
      typeof window !== 'undefined' &&
      typeof fetch === 'function'
    ) {
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob, {
        imageOrientation: flipY ? 'flipY' : 'none',
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
      const tex = new THREE.Texture(bitmap);
      tex.name = url;
      tex.flipY = false; // CRITICAL: WebGL ignores UNPACK_FLIP_Y_WEBGL on ImageBitmap; imageOrientation baked exact UV orientation!
      tex.colorSpace = isLinearData ? THREE.NoColorSpace : THREE.SRGBColorSpace;
      tex.anisotropy = anisotropy;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;

      let bitmapClosed = false;
      const onDispose = (): void => {
        tex.removeEventListener('dispose', onDispose);
        if (!bitmapClosed) {
          bitmapClosed = true;
          if (typeof bitmap.close === 'function') {
            bitmap.close();
          }
        }
      };
      tex.addEventListener('dispose', onDispose);
      return tex;
    }

    const tex = await loader.loadAsync(url);
    tex.colorSpace = isLinearData ? THREE.NoColorSpace : THREE.SRGBColorSpace;
    tex.flipY = flipY;
    tex.anisotropy = anisotropy;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null;
  }
}

function collectSubtreeGeometriesAndMaterials(
  root: THREE.Object3D,
  outGeos: Set<THREE.BufferGeometry>,
  outMats: Set<THREE.Material>,
): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.geometry instanceof THREE.BufferGeometry) {
      outGeos.add(obj.geometry);
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.Material && !isSharedSingletonMaterial(m)) {
        outMats.add(m);
      }
    }
  });
}

function disposeUnreferencedMaterials(
  root: THREE.Object3D,
  candidateMaterials: Iterable<THREE.Material>,
): void {
  const active = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.Material) active.add(m);
    }
  });
  for (const m of candidateMaterials) {
    if (!active.has(m) && !isSharedSingletonMaterial(m)) {
      m.dispose();
    }
  }
}

function isCabinetSideArtNode(name: string): boolean {
  return (
    name === 'Cabinet_SideArt_Left' ||
    name === 'Cabinet_SideArt_Right' ||
    name.endsWith('_SideArt_Left') ||
    name.endsWith('_SideArt_Right')
  );
}

function isCabinetFrontArtNode(name: string): boolean {
  return name === 'Cabinet_FrontArt' || name.endsWith('_FrontArt');
}

function isCabinetApronArtNode(name: string): boolean {
  return name === 'Cabinet_ApronArt' || name.endsWith('_ApronArt');
}

function isHiddenCabinetGlassOrScreenNode(name: string): boolean {
  return (
    name === 'Cabinet_Glass' ||
    name === 'Cabinet_TopGlass' ||
    name === 'BallTray_Glass' ||
    name === 'Backbox_Screen' ||
    name === 'Batman_DMD_Screen' ||
    name.startsWith('SideConsole') ||
    name.startsWith('LeftConsole')
  );
}

function isSkippedUnifiedCabinetBakeNode(obj: THREE.Object3D): boolean {
  const n = obj.name;
  return (
    n === 'Backbox_Root' ||
    n === 'Plunger_Rod' ||
    n === 'Plunger_Spring' ||
    isHiddenCabinetGlassOrScreenNode(n) ||
    isCabinetSideArtNode(n) ||
    isCabinetFrontArtNode(n) ||
    isCabinetApronArtNode(n) ||
    n.startsWith('BallTray_SpareBall_')
  );
}

function isPreservedUnifiedCabinetBatchNode(obj: THREE.Object3D): boolean {
  const n = obj.name;
  return (
    n === 'Backbox_Root' ||
    n === 'Plunger_Rod' ||
    n === 'Plunger_Spring' ||
    isHiddenCabinetGlassOrScreenNode(n) ||
    isCabinetFrontArtNode(n) ||
    isCabinetApronArtNode(n) ||
    n.startsWith('BallTray_SpareBall_')
  );
}

/**
 * Loads `/assets/models/arcade_room.glb`, styles the architectural gallery onto the shared
 * `ArcadeToonMaterial` + neon cove materials (~3 draw calls), extracts a centered `[-0.58 .. +0.58]`
 * focus mat border template geometry, removes hardcoded 2-bay borders, and exposes dynamic
 * `1..8+` bay border creation + automatic room width scaling.
 */
export async function loadArcadeRoom(scene: THREE.Scene): Promise<ArcadeRoomRig> {
  const loader = new GLTFLoader();
  const roomGltf = await loader.loadAsync('/assets/models/arcade_room.glb');

  const roomRoot = roomGltf.scene;
  roomRoot.name = 'arcade_room_glb';
  scene.add(roomRoot);

  const initialMats = new Set<THREE.Material>();
  roomRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.Material) initialMats.add(m);
    }
  });

  // Extract & recenter Room_MachineMatBorder_0 (originally centered at x = -0.825 -> translate +0.825 to x = 0)
  let borderTemplateGeo: THREE.BufferGeometry | null = null;
  const border0 = roomRoot.getObjectByName('Room_MachineMatBorder_0');
  if (border0 instanceof THREE.Mesh && border0.geometry instanceof THREE.BufferGeometry) {
    borderTemplateGeo = border0.geometry.clone();
    borderTemplateGeo.translate(0.825, 0, 0);
  } else {
    borderTemplateGeo = new THREE.BoxGeometry(1.16, 0.005, 1.92);
    borderTemplateGeo.translate(0, 0.0025, 0.04);
  }

  // Extract & recenter Room_NeonStripBay_0 (originally centered at x = -0.825 -> translate +0.825 to x = 0)
  let neonBayTemplateGeo: THREE.BufferGeometry | null = null;
  const neonBay0 = roomRoot.getObjectByName('Room_NeonStripBay_0');
  if (neonBay0 instanceof THREE.Mesh && neonBay0.geometry instanceof THREE.BufferGeometry) {
    neonBayTemplateGeo = neonBay0.geometry.clone();
    neonBayTemplateGeo.translate(0.825, 0, 0);
  } else {
    neonBayTemplateGeo = new THREE.BoxGeometry(1.26, 0.022, 0.026);
    neonBayTemplateGeo.translate(0, 2.09, -1.355);
  }

  // Remove and dispose hardcoded 2-bay focus borders & bay neon cove strips so dynamic 1..10+ bay placement is exact
  for (const dynamicNodeName of [
    'Room_MachineMatBorder_0',
    'Room_MachineMatBorder_1',
    'Room_NeonStripBay_0',
    'Room_NeonStripBay_1',
    'Room_NeonStripGallery',
  ]) {
    const b = roomRoot.getObjectByName(dynamicNodeName);
    if (!b) continue;
    b.removeFromParent();
    b.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      child.geometry?.dispose();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (m instanceof THREE.Material && !isSharedSingletonMaterial(m)) {
          m.dispose();
        }
      }
    });
  }

  overrideNodeStandardMaterial(roomRoot, 'Room_FloorGrid', {
    colorHex: 0x181d2c,
    metalness: 0,
    roughness: 0.78,
  });
  overrideNodeStandardMaterial(roomRoot, 'Room_PilasterTrim', {
    colorHex: 0x202536,
    metalness: 0,
    roughness: 0.62,
  });
  overrideNodeStandardMaterial(roomRoot, 'Room_AisleRunnerTrim', {
    colorHex: 0x202536,
    metalness: 0,
    roughness: 0.68,
  });

  const sharedRoomMat = getSharedRoomToonMaterial();
  const sharedRoomNeon = getSharedRoomNeonMaterial();
  const sharedChromeVertexMat = getStudioChromeMaterial({ vertexColors: true });

  bakeSubtreeMaterialsToVertexColors(roomRoot, {
    isRoom: true,
    sharedSolidToonMat: sharedRoomMat,
    sharedChromeVertexMat,
    sharedNeonVertexMat: sharedRoomNeon,
  });

  roomRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = false;
    obj.receiveShadow = obj.material === sharedRoomMat;
    obj.renderOrder = 0;
  });

  mergeStaticMeshes(roomRoot, () => false);
  disposeUnreferencedMaterials(roomRoot, initialMats);

  // Mount dynamic focus borders inside an unscaled group on scene so scaling roomRoot.scale.x for 9+ bays
  // never shifts or stretches individual bay focus borders!
  const bordersGroup = new THREE.Group();
  bordersGroup.name = 'arcade_room_focus_borders';
  scene.add(bordersGroup);

  const ownedBorderMaterials: THREE.Material[] = [];
  let dynamicBayNeonsMesh: THREE.Mesh | null = null;
  let disposed = false;

  return {
    roomRoot,
    createBayFocusBorder(worldX: number, colorHex: number): THREE.Mesh {
      const mat = new THREE.MeshBasicMaterial({
        color: colorHex,
        toneMapped: false,
        fog: true,
      });
      const sharedFadeColor = getSharedRoomBorderMaterial().color;
      mat.customProgramCacheKey = () => 'arcade-bay-focus-border-v1';
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uBorderFade = { value: sharedFadeColor };
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uBorderFade;')
          .replace(
            '#include <opaque_fragment>',
            'outgoingLight *= uBorderFade;\n#include <opaque_fragment>',
          );
      };
      ownedBorderMaterials.push(mat);

      const mesh = new THREE.Mesh(borderTemplateGeo!, mat);
      mesh.name = `BayFocusBorder_${ownedBorderMaterials.length - 1}`;
      mesh.position.set(worldX, 0, 0);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 0;
      bordersGroup.add(mesh);
      return mesh;
    },
    syncBayAccentNeons(
      bays: ReadonlyArray<{ worldX: number; colorHex: number }>,
      baySpacing = 1.65,
    ): void {
      if (disposed || !neonBayTemplateGeo) return;
      if (dynamicBayNeonsMesh) {
        dynamicBayNeonsMesh.removeFromParent();
        dynamicBayNeonsMesh.geometry.dispose();
        dynamicBayNeonsMesh = null;
      }

      const geos: THREE.BufferGeometry[] = [];
      const tmpColor = new THREE.Color();
      const occupiedXs: number[] = [];

      const pushStrip = (x: number, colorHex: number, scalar = 1.0): void => {
        tmpColor.setHex(colorHex).multiplyScalar(scalar);
        const stamped = stampSolidVertexColor(neonBayTemplateGeo!, tmpColor);
        // Strip extraneous attributes so mergeGeometries succeeds cleanly
        for (const attr of Object.keys(stamped.attributes)) {
          if (attr !== 'position' && attr !== 'normal' && attr !== 'color') {
            stamped.deleteAttribute(attr);
          }
        }
        stamped.translate(x, 0, 0);
        geos.push(stamped);
      };

      for (let i = 0; i < bays.length; i++) {
        occupiedXs.push(bays[i].worldX);
        pushStrip(bays[i].worldX, bays[i].colorHex, 1.05);
      }

      // Add subtle ambient gallery cove strips in unoccupied flanking bays aligned with active bay parity
      const parityOffset = bays.length % 2 === 1 ? 0 : baySpacing * 0.5;
      for (let k = -4; k <= 4; k++) {
        const candidateX = k * baySpacing + parityOffset;
        if (Math.abs(candidateX) > 7.6) continue;
        let occupied = false;
        for (let i = 0; i < occupiedXs.length; i++) {
          if (Math.abs(occupiedXs[i] - candidateX) < baySpacing * 0.45) {
            occupied = true;
            break;
          }
        }
        if (!occupied) {
          pushStrip(candidateX, 0x2b6cb0, 0.52);
        }
      }

      if (geos.length === 0) return;
      const merged = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
      if (geos.length > 1) {
        for (const g of geos) g.dispose();
      }
      if (!merged) return;

      const neonMesh = new THREE.Mesh(merged, sharedRoomNeon);
      neonMesh.name = 'ArcadeBayAccentNeons';
      neonMesh.castShadow = false;
      neonMesh.receiveShadow = false;
      neonMesh.matrixAutoUpdate = false;
      neonMesh.updateMatrix();
      bordersGroup.add(neonMesh);
      dynamicBayNeonsMesh = neonMesh;
    },
    fitRoomToBayCount(bayCount: number, baySpacing: number): void {
      if (disposed) return;
      // arcade_room.glb spans 10 uniform bays natively; preserve 14.72m scaling baseline for 9+ bays
      // and shift by +baySpacing/2 on odd bay counts so pilasters stay strictly between cabinets!
      const nativeHallSpan = 14.72;
      const neededSpan = Math.max(1, bayCount) * baySpacing + 1.5;
      const scaleX = neededSpan > nativeHallSpan ? neededSpan / nativeHallSpan : 1;
      roomRoot.scale.x = scaleX;
      roomRoot.position.x = bayCount % 2 === 1 ? baySpacing * 0.5 * scaleX : 0;
      roomRoot.updateMatrixWorld(true);
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;

      const roomGeos = new Set<THREE.BufferGeometry>();
      const roomMats = new Set<THREE.Material>();
      collectSubtreeGeometriesAndMaterials(roomRoot, roomGeos, roomMats);

      roomRoot.removeFromParent();
      bordersGroup.removeFromParent();

      if (dynamicBayNeonsMesh) {
        dynamicBayNeonsMesh.geometry.dispose();
        dynamicBayNeonsMesh = null;
      }

      for (const g of roomGeos) {
        g.dispose();
      }
      for (const m of roomMats) {
        m.dispose();
      }
      borderTemplateGeo?.dispose();
      borderTemplateGeo = null;
      neonBayTemplateGeo?.dispose();
      neonBayTemplateGeo = null;

      for (const m of ownedBorderMaterials) {
        m.dispose();
      }
      ownedBorderMaterials.length = 0;
    },
  };
}

interface ActiveFullPlayPayload {
  playfieldLoadedGroup: THREE.Group;
  controller: FullPlayRigController;
  ownedTextures: Set<THREE.Texture>;
  ownedMaterials: Set<THREE.Material>;
  ownedGeometries: Set<THREE.BufferGeometry>;
}

const DECK_BUTTON_ACTION_BY_NODE: Readonly<Record<string, string>> = {
  BtnCap_Hold1: 'hold_0',
  BtnCap_Hold2: 'hold_1',
  BtnCap_Hold3: 'hold_2',
  BtnCap_Hold4: 'hold_3',
  BtnCap_Hold5: 'hold_4',
  BtnCap_CashOut: 'cash_out',
  BtnCap_BetOne: 'bet_one',
  BtnCap_MaxBet: 'max_bet',
  BtnCap_DealDraw: 'deal_draw',
};

function isUprightCabinetPreservedNode(obj: THREE.Object3D): boolean {
  const n = obj.name;
  return (
    n === 'Marquee_Translite' ||
    n === 'CRT_Screen' ||
    n === 'CRT_BezelArt' ||
    n === 'ControlPanel_Art' ||
    n === 'Joystick_Pivot' ||
    n === 'FireButton_Cap' ||
    n.startsWith('BtnCap_') ||
    isCabinetFrontArtNode(n)
  );
}

function isUprightCabinetSkippedBakeNode(obj: THREE.Object3D): boolean {
  const n = obj.name;
  return (
    isUprightCabinetPreservedNode(obj) ||
    isCabinetSideArtNode(n) ||
    isHiddenCabinetGlassOrScreenNode(n)
  );
}

async function createUprightCrtTwoTierRig(
  scene: THREE.Scene,
  manifest: UprightCrtVisualManifest,
  worldX: number,
  anisotropy: number,
): Promise<TwoTierMachineRig> {
  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  const [cabinetGltf, marqueeTex, sideArtTex, frontArtTex, bezelArtTex, controlPanelTex] =
    await Promise.all([
      gltfLoader.loadAsync(manifest.cabinetModelUrl),
      loadTextureSafe(texLoader, manifest.textures.marqueeUrl, false, anisotropy),
      loadTextureSafe(texLoader, manifest.textures.sidesUrl, true, anisotropy),
      loadTextureSafe(texLoader, manifest.textures.frontUrl, false, anisotropy),
      loadTextureSafe(texLoader, manifest.textures.bezelUrl, false, anisotropy),
      loadTextureSafe(texLoader, manifest.textures.controlPanelUrl, true, anisotropy),
    ]);

  const shellOwnedTextures: THREE.Texture[] = [];
  for (const t of [marqueeTex, sideArtTex, frontArtTex, bezelArtTex, controlPanelTex]) {
    if (t) shellOwnedTextures.push(t);
  }
  const shellOwnedMaterials = new Set<THREE.Material>();

  const bayRoot = new THREE.Group();
  bayRoot.name = `MachineBay_${manifest.id}`;
  bayRoot.position.set(worldX, 0, 0);
  scene.add(bayRoot);

  const cabinetRoot = cabinetGltf.scene;
  cabinetRoot.name = `Cabinet_${manifest.id}`;
  bayRoot.add(cabinetRoot);

  const initialCabinetMats = new Set<THREE.Material>();
  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.Material) initialCabinetMats.add(m);
    }
    if (isHiddenCabinetGlassOrScreenNode(obj.name)) {
      obj.visible = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });

  const crtSurface = new CrtScreenSurface({
    logicalWidth: manifest.crtLogicalWidth,
    logicalHeight: manifest.crtLogicalHeight,
    fullScale: manifest.crtFullScale ?? 2,
    curvature: manifest.crtCurvature ?? 0.022,
  });

  const marqueeMat = createArcadeTransliteMaterial(marqueeTex, manifest.marqueeTintHex);
  shellOwnedMaterials.add(marqueeMat);

  const sideMat = createArcadeToonMaterial({
    map: sideArtTex,
    colorHex: sideArtTex ? 0xffffff : manifest.sideFallbackColorHex,
    side: THREE.DoubleSide,
    rimStrength: 0.06,
  });
  shellOwnedMaterials.add(sideMat);

  const frontMat = createArcadeToonMaterial({
    map: frontArtTex,
    colorHex: frontArtTex ? 0xffffff : manifest.sideFallbackColorHex,
    rimStrength: 0,
  });
  shellOwnedMaterials.add(frontMat);

  const bezelMat = createArcadeToonMaterial({
    map: bezelArtTex,
    colorHex: bezelArtTex ? 0xffffff : 0x0b1020,
    rimStrength: 0,
  });
  shellOwnedMaterials.add(bezelMat);

  const controlPanelMat = createArcadeToonMaterial({
    map: controlPanelTex,
    colorHex: controlPanelTex ? 0xffffff : manifest.sideFallbackColorHex,
    rimStrength: 0,
  });
  shellOwnedMaterials.add(controlPanelMat);

  let foundCrtMesh: THREE.Mesh | null = null;
  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const n = obj.name;
    if (n === 'Marquee_Translite') {
      obj.material = marqueeMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (n === 'CRT_Screen') {
      obj.material = crtSurface.material;
      obj.castShadow = false;
      obj.receiveShadow = false;
      foundCrtMesh = obj;
    } else if (n === 'CRT_BezelArt') {
      obj.material = bezelMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (n === 'ControlPanel_Art') {
      obj.material = controlPanelMat;
      obj.castShadow = false;
      obj.receiveShadow = true;
    } else if (isCabinetSideArtNode(n)) {
      obj.material = sideMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (isCabinetFrontArtNode(n)) {
      obj.material = frontMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });

  // Fallback CRT screen quad if a synthetic test cabinet GLB omits CRT_Screen
  let fallbackCrtGeo: THREE.BufferGeometry | null = null;
  let activeCrtMesh: THREE.Mesh | null = foundCrtMesh;
  if (!activeCrtMesh) {
    fallbackCrtGeo = new THREE.PlaneGeometry(manifest.crtWidth, manifest.crtHeight);
    const fallbackMesh = new THREE.Mesh(fallbackCrtGeo, crtSurface.material);
    fallbackMesh.name = 'CRT_Screen';
    fallbackMesh.position.set(0, manifest.crtCenterY, manifest.crtCenterZ);
    fallbackMesh.rotation.x = -manifest.crtTiltRad;
    fallbackMesh.castShadow = false;
    fallbackMesh.receiveShadow = false;
    cabinetRoot.add(fallbackMesh);
    activeCrtMesh = fallbackMesh;
  }

  for (const override of manifest.cabinetTrimOverrides ?? []) {
    overrideNodeStandardMaterial(cabinetRoot, override.nodeName, {
      colorHex: override.colorHex,
      metalness: override.metalness,
      roughness: 0.38,
    });
  }

  // Preserve kinematic 3D Joystick, Fire Button & multi-button casino deck caps before cabinet batching
  const joystickPivot = cabinetRoot.getObjectByName('Joystick_Pivot') ?? null;
  const fireButtonCap = cabinetRoot.getObjectByName('FireButton_Cap') ?? null;
  const fireButtonRestY = fireButtonCap ? fireButtonCap.position.y : 0;
  if (joystickPivot) {
    bakeAndMergeRigidPivot(joystickPivot);
  }
  if (fireButtonCap) {
    bakeAndMergeRigidPivot(fireButtonCap);
  }

  interface DeckButtonCapEntry {
    readonly name: string;
    readonly action: string;
    readonly obj: THREE.Object3D;
    readonly restY: number;
    readonly restZ: number;
  }
  const deckButtons: DeckButtonCapEntry[] = [];
  const deckButtonSet = new Set<THREE.Object3D>();
  for (const [nodeName, action] of Object.entries(DECK_BUTTON_ACTION_BY_NODE)) {
    const btnObj = cabinetRoot.getObjectByName(nodeName);
    if (btnObj) {
      bakeAndMergeRigidPivot(btnObj);
      deckButtons.push({
        name: nodeName,
        action,
        obj: btnObj,
        restY: btnObj.position.y,
        restZ: btnObj.position.z,
      });
      deckButtonSet.add(btnObj);
    }
  }

  const sharedSolidMat = getSharedSolidToonMaterial();
  const sharedChromeVertexMat = getStudioChromeMaterial({ vertexColors: true });
  const sharedNeonVertexMat = getSharedVertexNeonMaterial();

  bakeSubtreeMaterialsToVertexColors(cabinetRoot, {
    shouldSkip: isUprightCabinetSkippedBakeNode,
    sharedSolidToonMat: sharedSolidMat,
    sharedChromeVertexMat,
    sharedNeonVertexMat,
  });

  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    if (obj.material === sharedSolidMat || obj.material === sharedChromeVertexMat) {
      let cur: THREE.Object3D | null = obj.parent;
      while (cur && cur !== cabinetRoot) {
        if (cur === joystickPivot || cur === fireButtonCap || deckButtonSet.has(cur)) return;
        cur = cur.parent;
      }
      if (deckButtonSet.has(obj)) return;
      obj.castShadow = true;
      obj.receiveShadow = false;
      obj.renderOrder = 0;
    }
  });

  mergeStaticMeshes(cabinetRoot, isUprightCabinetPreservedNode);
  disposeUnreferencedMaterials(cabinetRoot, initialCabinetMats);

  // Empty playfieldRoot anchor (preserves TwoTierMachineRig shape without allocating extra meshes)
  const playfieldRoot = new THREE.Group();
  playfieldRoot.name = `PlayfieldRoot_${manifest.id}`;
  playfieldRoot.position.set(0, manifest.crtCenterY, manifest.crtCenterZ);
  bayRoot.add(playfieldRoot);

  // O(1) 12-triangle invisible proxy hitbox sized tightly for an upright arcade cabinet (0 draw calls)
  const proxyBoxGeo = new THREE.BoxGeometry(0.72, 1.80, 0.96);
  proxyBoxGeo.translate(0, 0.90, -0.24);
  const proxyBoxMat = new THREE.MeshBasicMaterial({ visible: false });
  shellOwnedMaterials.add(proxyBoxMat);

  const proxyHitbox = new THREE.Mesh(proxyBoxGeo, proxyBoxMat);
  proxyHitbox.name = `ProxyHitbox_${manifest.id}`;
  proxyHitbox.visible = true;
  proxyHitbox.castShadow = false;
  proxyHitbox.receiveShadow = false;
  proxyHitbox.matrixAutoUpdate = false;
  proxyHitbox.updateMatrix();
  proxyHitbox.userData.machineId = manifest.id;
  bayRoot.add(proxyHitbox);

  let tier: MachineRigTier = 'SHELL';
  let smoothedStickX = 0;

  const hydratePlayRig = async (): Promise<void> => {
    if (tier === 'DISPOSED' || tier === 'FULL') return;
    crtSurface.upgradeToFull();
    tier = 'FULL';
  };

  const downgradeToShell = (): boolean => {
    if (tier === 'SHELL' || tier === 'DISPOSED') return false;
    crtSurface.downgradeToShell();
    tier = 'SHELL';
    return true;
  };

  const syncFrame = (
    hub: ArcadeHubSnapshot,
    dt: number,
    timeSec: number,
    _plungerOffset: number,
    _ballsInTray: number,
  ): void => {
    if (tier === 'DISPOSED') return;
    const payload = hub.machines[manifest.id];
    if (payload?.kind === 'arcade_crt') {
      // Smooth kinematic 3D joystick tilt & tactile fire button cap depression
      if (joystickPivot) {
        const lerpRate = Math.min(1, Math.max(0.05, dt * 18));
        smoothedStickX += (payload.stickX - smoothedStickX) * lerpRate;
        joystickPivot.rotation.z = -smoothedStickX * 0.34;
      }
      if (fireButtonCap) {
        fireButtonCap.position.y = fireButtonRestY - (payload.firePressed ? 0.0035 : 0);
      }
      if (deckButtons.length > 0) {
        const states = payload.buttonStates;
        for (let i = 0; i < deckButtons.length; i++) {
          const b = deckButtons[i];
          const pressed = Boolean(states?.[b.name]);
          b.obj.position.y = b.restY - (pressed ? 0.0034 : 0);
          b.obj.position.z = b.restZ - (pressed ? 0.0008 : 0);
        }
      }

      // Only draw & upload CRT CanvasTexture when bay is visible (0 Hz when frustum-culled!)
      if (bayRoot.visible) {
        crtSurface.syncFrame(timeSec, payload.getFrameRevision(), payload.renderFrame);
      }
    }
  };

  const raycastHitsScratch: THREE.Intersection[] = [];
  const pickPlayInteraction = (raycaster: THREE.Raycaster): PlayRigInteractionHit | null => {
    if (tier === 'DISPOSED') return null;

    // 1. Physical 3D deck buttons (closest first)
    let closestBtnDist = Infinity;
    let closestBtnAction: string | null = null;
    for (let i = 0; i < deckButtons.length; i++) {
      raycastHitsScratch.length = 0;
      raycaster.intersectObject(deckButtons[i].obj, true, raycastHitsScratch);
      if (raycastHitsScratch.length > 0 && raycastHitsScratch[0].distance < closestBtnDist) {
        closestBtnDist = raycastHitsScratch[0].distance;
        closestBtnAction = deckButtons[i].action;
      }
    }
    if (closestBtnAction) {
      return { kind: 'action', action: closestBtnAction };
    }

    // 2. Curved CRT screen surface (warped through exact shader barrel curvature)
    if (activeCrtMesh) {
      raycastHitsScratch.length = 0;
      raycaster.intersectObject(activeCrtMesh, false, raycastHitsScratch);
      if (raycastHitsScratch.length > 0 && raycastHitsScratch[0].uv) {
        const uv = raycastHitsScratch[0].uv;
        const cx = uv.x * 2.0 - 1.0;
        const cy = uv.y * 2.0 - 1.0;
        const curv = manifest.crtCurvature ?? 0.022;
        const wx = cx + cx * (cy * cy) * curv;
        const wy = cy + cy * (cx * cx) * curv;
        const u = wx * 0.5 + 0.5;
        const v = 1.0 - (wy * 0.5 + 0.5);
        if (u >= 0.0 && u <= 1.0 && v >= 0.0 && v <= 1.0) {
          return { kind: 'crt', u, v };
        }
      }
    }
    return null;
  };

  const dispose = (): void => {
    if (tier === 'DISPOSED') return;
    tier = 'DISPOSED';

    crtSurface.dispose();

    const cabGeos = new Set<THREE.BufferGeometry>();
    const cabMats = new Set<THREE.Material>(shellOwnedMaterials);
    collectSubtreeGeometriesAndMaterials(bayRoot, cabGeos, cabMats);
    if (fallbackCrtGeo) cabGeos.add(fallbackCrtGeo);
    cabGeos.add(proxyBoxGeo);

    bayRoot.removeFromParent();

    for (const tex of shellOwnedTextures) {
      tex.dispose();
    }
    shellOwnedTextures.length = 0;

    for (const mat of cabMats) {
      if (!isSharedSingletonMaterial(mat) && mat !== crtSurface.material) {
        if ('map' in mat) {
          (mat as { map: unknown }).map = null;
        }
        mat.dispose();
      }
    }
    shellOwnedMaterials.clear();

    for (const geo of cabGeos) {
      geo.dispose();
    }
  };

  return {
    id: manifest.id,
    kind: 'arcade-crt',
    bayRoot,
    cabinetRoot,
    backboxRoot: null,
    backboxRestY: 0,
    backboxRestZ: 0,
    backboxRestRotX: 0,
    playfieldRoot,
    proxyHitbox,
    crtCameraFrame: {
      centerY: manifest.crtCenterY,
      centerZ: manifest.crtCenterZ,
      tiltRad: manifest.crtTiltRad,
      width: manifest.crtWidth,
      height: manifest.crtHeight,
    },
    getTier: () => tier,
    getLampBatch: () => null,
    getCrtSurface: () => crtSurface,
    pickPlayInteraction,
    setQualityPreset: (quality) => crtSurface.setQualityPreset(quality),
    hydratePlayRig,
    downgradeToShell,
    syncFrame,
    dispose,
  };
}

/**
 * Creates a Two-Tier Lazy "Attract Shell" Machine Rig (`SHELL` <-> `FULL` with zero VRAM leaks):
 * - Dispatches polymorphically between `'pinball'` tables (two-GLB cabinet + playfield + `LampBatch`)
 *   and `'arcade-crt'` upright cabinets (single-GLB cabinet + `CrtScreenSurface` 15 Hz attract <-> 60 Hz play).
 */
export async function createTwoTierMachineRig(
  scene: THREE.Scene,
  manifest: UnifiedMachineVisualManifest,
  worldX: number,
  anisotropy: number,
): Promise<TwoTierMachineRig> {
  if (manifest.kind === 'arcade-crt') {
    return createUprightCrtTwoTierRig(scene, manifest, worldX, anisotropy);
  }
  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  const [
    cabinetGltf,
    transliteTex,
    sideArtTex,
    frontArtTex,
    apronArtTex,
    playfieldPreviewTex,
  ] = await Promise.all([
    gltfLoader.loadAsync(manifest.cabinetModelUrl),
    loadTextureSafe(texLoader, manifest.textures.backglassUrl, false, anisotropy),
    loadTextureSafe(texLoader, manifest.textures.sidesUrl, true, anisotropy),
    loadTextureSafe(texLoader, manifest.textures.frontUrl, false, anisotropy),
    loadTextureSafe(texLoader, manifest.textures.apronUrl, true, anisotropy),
    loadTextureSafe(texLoader, manifest.textures.playfieldPreviewUrl, true, anisotropy),
  ]);

  const shellOwnedTextures: THREE.Texture[] = [];
  for (const t of [transliteTex, sideArtTex, frontArtTex, apronArtTex, playfieldPreviewTex]) {
    if (t) shellOwnedTextures.push(t);
  }
  const shellOwnedMaterials = new Set<THREE.Material>();

  const bayRoot = new THREE.Group();
  bayRoot.name = `MachineBay_${manifest.id}`;
  bayRoot.position.set(worldX, 0, 0);
  scene.add(bayRoot);

  // 1. Style & locally batch Cabinet + Backbox in SHELL tier
  const cabinetRoot = cabinetGltf.scene;
  cabinetRoot.name = `Cabinet_${manifest.id}`;
  bayRoot.add(cabinetRoot);

  const initialCabinetMats = new Set<THREE.Material>();
  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.Material) initialCabinetMats.add(m);
    }
    if (isHiddenCabinetGlassOrScreenNode(obj.name)) {
      obj.visible = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
    }
  });

  const backboxRoot = cabinetRoot.getObjectByName('Backbox_Root') ?? null;
  const backboxRestY = backboxRoot ? backboxRoot.position.y : 1.325;
  const backboxRestZ = backboxRoot ? backboxRoot.position.z : -0.57;
  const backboxRestRotX = backboxRoot ? backboxRoot.rotation.x : 0.14;

  const sideMat = createArcadeToonMaterial({
    map: sideArtTex,
    colorHex: sideArtTex ? 0xffffff : manifest.sideFallbackColorHex,
    side: THREE.DoubleSide,
    rimStrength: 0.06,
  });
  shellOwnedMaterials.add(sideMat);

  const frontMat = createArcadeToonMaterial({
    map: frontArtTex,
    colorHex: frontArtTex ? 0xffffff : manifest.sideFallbackColorHex,
    rimStrength: 0,
  });
  shellOwnedMaterials.add(frontMat);

  const apronMat = createArcadeToonMaterial({
    map: apronArtTex,
    colorHex: apronArtTex ? 0xffffff : manifest.sideFallbackColorHex,
    rimStrength: 0,
  });
  shellOwnedMaterials.add(apronMat);

  const transliteMat = createArcadeTransliteMaterial(
    transliteTex,
    manifest.backboxTransliteTintHex,
  );
  shellOwnedMaterials.add(transliteMat);

  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const n = obj.name;
    if (n === 'Backbox_Translite') {
      obj.material = transliteMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
    } else if (isCabinetSideArtNode(n)) {
      obj.material = sideMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 0;
    } else if (isCabinetFrontArtNode(n)) {
      obj.material = frontMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 0;
    } else if (isCabinetApronArtNode(n)) {
      obj.material = apronMat;
      obj.castShadow = false;
      obj.receiveShadow = true;
      obj.renderOrder = 0;
    }
  });

  const studioChromeMat = getStudioChromeMaterial();
  const plungerRodGroup = cabinetRoot.getObjectByName('Plunger_Rod') ?? null;
  const plungerSpringMesh = cabinetRoot.getObjectByName('Plunger_Spring') ?? null;
  if (plungerSpringMesh) {
    plungerSpringMesh.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.material = studioChromeMat;
        child.castShadow = false;
        child.receiveShadow = false;
      }
    });
  }

  // Mount shell-ready BallTrayView right on cabinetRoot without loading playfield_parts.glb!
  const trayBallGeo = new THREE.SphereGeometry(manifest.ballRadius, 18, 14);
  const trayBallProto = new THREE.Mesh(trayBallGeo, studioChromeMat);
  const trayRoot = cabinetRoot.getObjectByName('BallTray_Root');
  const ballTray = trayRoot ? new BallTrayView(trayRoot, trayBallProto) : null;

  for (const override of manifest.cabinetTrimOverrides) {
    overrideNodeStandardMaterial(cabinetRoot, override.nodeName, {
      colorHex: override.colorHex,
      metalness: override.metalness,
      roughness: 0.38,
    });
  }

  // Locally batch Backbox_Root (preserving -85 deg hinge!) and Plunger_Rod BEFORE cabinet-level batching
  bakeAndMergeBackbox(backboxRoot);
  if (plungerRodGroup) {
    bakeAndMergeRigidPivot(plungerRodGroup);
  }

  const sharedSolidMat = getSharedSolidToonMaterial();
  const sharedChromeVertexMat = getStudioChromeMaterial({ vertexColors: true });

  bakeSubtreeMaterialsToVertexColors(cabinetRoot, {
    shouldSkip: isSkippedUnifiedCabinetBakeNode,
    sharedSolidToonMat: sharedSolidMat,
    sharedChromeVertexMat,
  });

  cabinetRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    if (obj.material === sharedSolidMat || obj.material === sharedChromeVertexMat) {
      let cur: THREE.Object3D | null = obj.parent;
      while (cur && cur !== cabinetRoot) {
        if (cur === backboxRoot || cur === plungerRodGroup) return;
        cur = cur.parent;
      }
      obj.castShadow = true;
      obj.receiveShadow = false;
      obj.renderOrder = 0;
    }
  });

  mergeStaticMeshes(cabinetRoot, isPreservedUnifiedCabinetBatchNode);
  disposeUnreferencedMaterials(cabinetRoot, initialCabinetMats);

  // 2. Tilted Playfield Root + 1-Draw-Call Animated Attract Shell Preview Plane
  const playfieldRoot = new THREE.Group();
  playfieldRoot.name = `PlayfieldRoot_${manifest.id}`;
  playfieldRoot.position.set(0, manifest.playfieldHeightY, 0);
  playfieldRoot.rotation.x = manifest.tiltRad;
  bayRoot.add(playfieldRoot);

  const shellPreviewGeo = new THREE.PlaneGeometry(
    manifest.playfieldWidth,
    manifest.playfieldLength,
  );
  shellPreviewGeo.rotateX(-Math.PI / 2);

  const shellPreviewMat = createArcadeShellPreviewMaterial({
    previewTex: playfieldPreviewTex,
    fallbackColorHex: manifest.playfieldFallbackColorHex,
    accentColorHex: manifest.attractAccentColorHex,
    secondaryColorHex: manifest.attractSecondaryColorHex,
  });
  shellOwnedMaterials.add(shellPreviewMat);

  const shellPreviewMesh = new THREE.Mesh(shellPreviewGeo, shellPreviewMat);
  shellPreviewMesh.name = `ShellPreview_${manifest.id}`;
  shellPreviewMesh.position.set(0, 0.0015, 0);
  shellPreviewMesh.castShadow = false;
  shellPreviewMesh.receiveShadow = false;
  shellPreviewMesh.matrixAutoUpdate = false;
  shellPreviewMesh.updateMatrix();
  playfieldRoot.add(shellPreviewMesh);

  // 3. O(1) 12-Triangle Invisible Proxy Hitbox (visible = true, material.visible = false -> 0 draw calls!)
  const proxyBoxGeo = new THREE.BoxGeometry(0.74, 1.92, 1.3);
  proxyBoxGeo.translate(0, 0.96, 0);
  const proxyBoxMat = new THREE.MeshBasicMaterial({ visible: false });
  shellOwnedMaterials.add(proxyBoxMat);

  const proxyHitbox = new THREE.Mesh(proxyBoxGeo, proxyBoxMat);
  proxyHitbox.name = `ProxyHitbox_${manifest.id}`;
  proxyHitbox.visible = true;
  proxyHitbox.castShadow = false;
  proxyHitbox.receiveShadow = false;
  proxyHitbox.matrixAutoUpdate = false;
  proxyHitbox.updateMatrix();
  proxyHitbox.userData.machineId = manifest.id;
  bayRoot.add(proxyHitbox);

  // 4. Two-Tier Lifecycle State Machine ('SHELL' <-> 'HYDRATING' <-> 'FULL' -> 'DISPOSED')
  let tier: MachineRigTier = 'SHELL';
  let hydrationGen = 0;
  let inFlightPromise: Promise<void> | null = null;
  let activeFullPayload: ActiveFullPlayPayload | null = null;
  let lastShellTime = NaN;

  const disposeFreshUnmountedAssets = (
    pfScene: THREE.Object3D,
    textures: readonly (THREE.Texture | null)[],
  ): void => {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    collectSubtreeGeometriesAndMaterials(pfScene, geos, mats);
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
    for (const t of textures) {
      t?.dispose();
    }
  };

  const hydratePlayRig = (): Promise<void> => {
    if (tier === 'DISPOSED' || tier === 'FULL') {
      return Promise.resolve();
    }
    if (tier === 'HYDRATING' && inFlightPromise !== null) {
      return inFlightPromise;
    }

    tier = 'HYDRATING';
    hydrationGen += 1;
    const myGen = hydrationGen;

    const extraSpecs = Object.entries(manifest.textures.extraTextures ?? {});
    const loadTask = (async () => {
      try {
        const [playfieldGltf, playfieldFullTex, ...loadedExtraList] = await Promise.all([
          gltfLoader.loadAsync(manifest.playfieldModelUrl),
          loadTextureSafe(texLoader, manifest.textures.playfieldFullUrl, true, anisotropy),
          ...extraSpecs.map(([, spec]) =>
            loadTextureSafe(texLoader, spec.url, spec.flipY, anisotropy),
          ),
        ]);

        const allLoadedFullTextures: (THREE.Texture | null)[] = [
          playfieldFullTex,
          ...loadedExtraList,
        ];

        // If canceled by downgradeToShell() or dispose() while loading, free immediately and abort!
        if (myGen !== hydrationGen || tier !== 'HYDRATING') {
          disposeFreshUnmountedAssets(playfieldGltf.scene, allLoadedFullTextures);
          return;
        }

        const extraTexturesRecord: Record<string, THREE.Texture | null> = {};
        for (let i = 0; i < extraSpecs.length; i++) {
          extraTexturesRecord[extraSpecs[i][0]] = loadedExtraList[i] ?? null;
        }

        const ownedTextures = new Set<THREE.Texture>();
        for (const t of allLoadedFullTextures) {
          if (t) ownedTextures.add(t);
        }
        const ownedGeometries = new Set<THREE.BufferGeometry>();
        const ownedMaterials = new Set<THREE.Material>();

        const playfieldScene = playfieldGltf.scene;
        const initialPfGeos = new Set<THREE.BufferGeometry>();
        const initialPfMats = new Set<THREE.Material>();
        collectSubtreeGeometriesAndMaterials(playfieldScene, initialPfGeos, initialPfMats);
        for (const g of initialPfGeos) {
          ownedGeometries.add(g);
        }

        const playfieldLoadedGroup = new THREE.Group();
        playfieldLoadedGroup.name = `FullPlay_${manifest.id}`;
        playfieldLoadedGroup.add(playfieldScene);
        playfieldRoot.add(playfieldLoadedGroup);
        bayRoot.updateMatrixWorld(true);

        const ctx: FullPlayBuildContext = {
          playfieldScene,
          playfieldRoot: playfieldLoadedGroup,
          playfieldFullTex,
          extraTextures: extraTexturesRecord,
          anisotropy,
          registerOwnedGeometry: (geo) => {
            ownedGeometries.add(geo);
          },
          registerOwnedMaterial: (mat) => {
            if (!isSharedSingletonMaterial(mat)) {
              ownedMaterials.add(mat);
            }
          },
        };

        let controller: FullPlayRigController;
        try {
          controller = manifest.buildFullPlayController(ctx);
        } catch (buildErr) {
          playfieldLoadedGroup.removeFromParent();
          disposeFreshUnmountedAssets(playfieldLoadedGroup, allLoadedFullTextures);
          for (const g of ownedGeometries) g.dispose();
          for (const m of ownedMaterials) {
            if (!isSharedSingletonMaterial(m)) m.dispose();
          }
          throw buildErr;
        }

        // Clean up any overwritten placeholder GLTF materials (e.g. Playfield_ArtDeck / Joker_RampFace)
        disposeUnreferencedMaterials(playfieldLoadedGroup, initialPfMats);

        // Collect all active post-batch geometries & non-shared materials inside playfieldLoadedGroup
        // (excluding LampBatch's own materials, which LampBatch.dispose() manages directly)
        collectSubtreeGeometriesAndMaterials(playfieldLoadedGroup, ownedGeometries, ownedMaterials);
        ownedMaterials.delete(controller.lampBatch.lampMaterial);
        if (controller.lampBatch.poolMaterial) {
          ownedMaterials.delete(controller.lampBatch.poolMaterial);
        }

        activeFullPayload = {
          playfieldLoadedGroup,
          controller,
          ownedTextures,
          ownedMaterials,
          ownedGeometries,
        };

        shellPreviewMesh.visible = false;
        tier = 'FULL';
      } catch (err) {
        if (myGen === hydrationGen && tier === 'HYDRATING') {
          tier = 'SHELL';
          shellPreviewMesh.visible = true;
        }
        throw err;
      } finally {
        if (myGen === hydrationGen) {
          inFlightPromise = null;
        }
      }
    })();

    inFlightPromise = loadTask;
    return loadTask;
  };

  const downgradeToShell = (): boolean => {
    if (tier === 'SHELL' || tier === 'DISPOSED') {
      return false;
    }

    hydrationGen += 1;
    inFlightPromise = null;

    if (activeFullPayload) {
      const payload = activeFullPayload;
      activeFullPayload = null;

      // 1. Dispose LampBatch (DataTexture, lamp/pool ShaderMaterials, static & dynamic lamp geometries)
      payload.controller.lampBatch.dispose();
      payload.controller.dispose?.();

      // 2. Catch any geometries/non-shared materials attached inside playfieldLoadedGroup during runtime
      collectSubtreeGeometriesAndMaterials(
        payload.playfieldLoadedGroup,
        payload.ownedGeometries,
        payload.ownedMaterials,
      );
      payload.ownedMaterials.delete(payload.controller.lampBatch.lampMaterial);
      if (payload.controller.lampBatch.poolMaterial) {
        payload.ownedMaterials.delete(payload.controller.lampBatch.poolMaterial);
      }

      // 3. Detach full playfield hierarchy cleanly from playfieldRoot
      payload.playfieldLoadedGroup.removeFromParent();

      // 4. Dispose table-owned full textures (2048x4096 playfield.webp + extra toy textures; NEVER shared shadow tex!)
      for (const tex of payload.ownedTextures) {
        tex.dispose();
      }
      payload.ownedTextures.clear();

      // 5. Dispose table-owned materials (NEVER shared singleton toon/matcap materials!)
      for (const mat of payload.ownedMaterials) {
        if (!isSharedSingletonMaterial(mat)) {
          if ('map' in mat) {
            (mat as { map: unknown }).map = null;
          }
          mat.dispose();
        }
      }
      payload.ownedMaterials.clear();

      // 6. Dispose all playfield_parts geometries (static batches, dynamic pivots, balls, contact shadows)
      for (const geo of payload.ownedGeometries) {
        geo.dispose();
      }
      payload.ownedGeometries.clear();
    }

    shellPreviewMesh.visible = true;
    tier = 'SHELL';
    return true;
  };

  const syncFrame = (
    hub: ArcadeHubSnapshot,
    dt: number,
    timeSec: number,
    plungerOffset: number,
    ballsInTray: number,
  ): void => {
    if (tier === 'DISPOSED') return;

    if (plungerRodGroup) {
      plungerRodGroup.position.z = manifest.plungerRestZ + plungerOffset;
    }
    if (plungerSpringMesh && manifest.plungerMaxPull > 0) {
      const comp = 1 - (plungerOffset / manifest.plungerMaxPull) * 0.72;
      plungerSpringMesh.scale.z = Math.max(0.24, comp);
    }
    ballTray?.update(ballsInTray, dt);

    if (tier === 'FULL' && activeFullPayload) {
      activeFullPayload.controller.syncDynamicMeshes(hub, dt);
    } else if (shellPreviewMesh.visible && !(Math.abs(timeSec - lastShellTime) <= 1e-4)) {
      lastShellTime = timeSec;
      shellPreviewMat.uniforms.uTime.value = timeSec;
    }
  };

  const dispose = (): void => {
    if (tier === 'DISPOSED') return;

    downgradeToShell();
    tier = 'DISPOSED';
    hydrationGen += 1;
    inFlightPromise = null;

    const cabGeos = new Set<THREE.BufferGeometry>();
    const cabMats = new Set<THREE.Material>(shellOwnedMaterials);
    collectSubtreeGeometriesAndMaterials(bayRoot, cabGeos, cabMats);
    cabGeos.add(shellPreviewGeo);
    cabGeos.add(trayBallGeo);
    cabGeos.add(proxyBoxGeo);

    bayRoot.removeFromParent();

    for (const tex of shellOwnedTextures) {
      tex.dispose();
    }
    shellOwnedTextures.length = 0;

    for (const mat of cabMats) {
      if (!isSharedSingletonMaterial(mat)) {
        if ('map' in mat) {
          (mat as { map: unknown }).map = null;
        }
        mat.dispose();
      }
    }
    shellOwnedMaterials.clear();

    for (const geo of cabGeos) {
      geo.dispose();
    }
  };

  return {
    id: manifest.id,
    kind: 'pinball',
    bayRoot,
    cabinetRoot,
    backboxRoot,
    backboxRestY,
    backboxRestZ,
    backboxRestRotX,
    playfieldRoot,
    proxyHitbox,
    getTier: () => tier,
    getLampBatch: () => (tier === 'FULL' && activeFullPayload ? activeFullPayload.controller.lampBatch : null),
    hydratePlayRig,
    downgradeToShell,
    syncFrame,
    dispose,
  };
}
