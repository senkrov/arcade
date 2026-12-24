import * as THREE from 'three';
import type { CameraMode, MachineState } from '../game/GameStateMachine';
import {
  BAY_SPACING,
  MACHINE_REGISTRY,
  getMachineManifest,
  getManifestAccentColorHex,
  getManifestPlayCameraProfile,
  normalizeMachineManifests,
  type AnyMachineEvent,
  type ArcadeHubSnapshot,
  type MachineId,
  type MachineManifest,
} from '../machines/ArcadeHub';
import type { BatmanPhysicsEvent } from '../physics/batmanTypes';
import type { PhysicsEvent } from '../physics/types';
import {
  disposeSharedProceduralTextures,
  getSharedRoomBorderMaterial,
  getSharedRoomNeonMaterial,
  getSharedRoomToonMaterial,
} from './AssetLoader';
import {
  createTwoTierMachineRig,
  getVisualManifest,
  loadArcadeRoom,
  type ArcadeRoomRig,
  type MachineRigTier,
  type PlayRigInteractionHit,
  type TwoTierMachineRig,
  type UnifiedMachineVisualManifest,
} from './UnifiedMachineLoader';
import { disposeArcadeMaterialKit } from './materials';

export type GraphicsQualityPreset = 'eco' | 'balanced' | 'crisp';

export interface PlayfieldSafeRect {
  viewportWidth: number;
  viewportHeight: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface ArcadeSceneOptions {
  quality?: GraphicsQualityPreset;
  maxHydratedMachines?: number;
  manifests?: readonly MachineManifest[];
  initialFocusedId?: MachineId;
  canInteractPlayRig?: () => boolean;
  onPlayRigInteraction?: (machineId: MachineId, hit: PlayRigInteractionHit) => void;
  measureHudSafeRect?: (viewportWidth: number, viewportHeight: number) => PlayfieldSafeRect | null;
}

export interface RendererInfoSnapshot {
  textures: number;
  geometries: number;
  calls: number;
  triangles: number;
  programs: number;
  pixelRatio?: number;
  gpuFrameMs?: number;
}

interface CameraPose {
  position: THREE.Vector3;
  lookAt: THREE.Vector3;
  fov: number;
}

const MATERIAL_TEXTURE_SLOTS = [
  'map',
  'matcap',
  'gradientMap',
  'aoMap',
  'emissiveMap',
  'bumpMap',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'alphaMap',
  'envMap',
  'lightMap',
] as const;

const BACKBOX_HINGE_Y = 1.0;
const BACKBOX_HINGE_Z = -0.57;
const BACKBOX_FOLD_RAD = -1.48; // -85 deg rearward into -Z behind cabinet (zero overhead occlusion!)
const CABINET_HINGE_DURATION_SEC = 0.65;

function writeArcadePose(focusX: number, out: CameraPose): CameraPose {
  const rawPosX = focusX * 0.55;
  const rawLookX = focusX * 0.72;
  const posLead = THREE.MathUtils.clamp(focusX - rawPosX, -0.95, 0.95);
  const lookLead = THREE.MathUtils.clamp(focusX - rawLookX, -0.65, 0.65);
  out.position.set(focusX - posLead, 1.56, 2.74);
  out.lookAt.set(focusX - lookLead, 1.08, -0.08);
  out.fov = 46;
  return out;
}

function writePlayPose(worldX: number, out: CameraPose): CameraPose {
  out.position.set(worldX, 2.4, 0.605);
  out.lookAt.set(worldX, 0.92, 0.035);
  out.fov = 39.5;
  return out;
}

/**
 * 8 local bounding corners `(dx, y, z)` of the active pinball cabinet playfield envelope
 * (rear top arch / backbox lip at `z = -0.605` to front apron & plunger tip at `z = +0.620`,
 * outer cabinet side rails `dx = ±0.355`).
 */
export const PINBALL_PLAY_BOUNDS_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [-0.355, 0.955, -0.605],
  [0.355, 0.955, -0.605],
  [-0.355, 1.02, -0.605],
  [0.355, 1.02, -0.605],
  [-0.355, 0.84, 0.62],
  [0.355, 0.84, 0.62],
  [-0.355, 0.9, 0.62],
  [0.355, 0.9, 0.62],
];

const _solveCam = new THREE.PerspectiveCamera(40, 1, 0.08, 36);
const _solveDir = new THREE.Vector3();
const _solveCorner = new THREE.Vector3();

/**
 * Pure, zero-allocation HUD-aware pinball playfield camera framing solver.
 * Solves exact camera distance & lookAt offset along the authentic overhead pinball viewing ray
 * so all 8 cabinet playfield corners project strictly inside `[safeRect.left, safeRect.right]`
 * × `[safeRect.top, safeRect.bottom]` with zero top/bottom/side cutoff across iPad Safari
 * landscape, iPad portrait, mobile portrait, split-screen, and desktop viewports.
 */
export function solvePlayfieldSafeCameraFraming(
  worldX: number,
  safeRect: PlayfieldSafeRect,
  basePose: { readonly position: THREE.Vector3; readonly lookAt: THREE.Vector3; readonly fov: number },
  out: CameraPose,
): CameraPose {
  const w = Math.max(1, safeRect.viewportWidth);
  const h = Math.max(1, safeRect.viewportHeight);
  const aspect = Math.max(0.36, w / h);

  const safeLeft = THREE.MathUtils.clamp(safeRect.left, 0, w * 0.45);
  const safeRight = THREE.MathUtils.clamp(safeRect.right, w * 0.55, w);
  const safeTop = THREE.MathUtils.clamp(safeRect.top, 0, h * 0.48);
  const safeBottom = THREE.MathUtils.clamp(safeRect.bottom, h * 0.52, h);

  const ndcLeft = (safeLeft / w) * 2 - 1;
  const ndcRight = (safeRight / w) * 2 - 1;
  const ndcTop = 1 - (safeTop / h) * 2;
  const ndcBottom = 1 - (safeBottom / h) * 2;
  const targetWidthNdc = Math.max(0.28, ndcRight - ndcLeft);
  const targetHeightNdc = Math.max(0.28, ndcTop - ndcBottom);
  const targetCenterX = 0.5 * (ndcLeft + ndcRight);
  const targetCenterY = 0.5 * (ndcBottom + ndcTop);

  _solveDir.copy(basePose.position).sub(basePose.lookAt);
  const baseDist = Math.max(0.5, _solveDir.length());
  _solveDir.divideScalar(baseDist);

  let dist = baseDist;
  let lookX = worldX;
  const lookY = basePose.lookAt.y;
  let lookZ = basePose.lookAt.z;

  _solveCam.fov = basePose.fov;
  _solveCam.aspect = aspect;
  _solveCam.updateProjectionMatrix();

  const measureProjectedBounds = (): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } => {
    _solveCam.position.set(
      lookX + _solveDir.x * dist,
      lookY + _solveDir.y * dist,
      lookZ + _solveDir.z * dist,
    );
    _solveCam.lookAt(lookX, lookY, lookZ);
    _solveCam.updateMatrixWorld();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < PINBALL_PLAY_BOUNDS_CORNERS.length; i++) {
      const c = PINBALL_PLAY_BOUNDS_CORNERS[i];
      _solveCorner.set(worldX + c[0], c[1], c[2]).project(_solveCam);
      if (_solveCorner.x < minX) minX = _solveCorner.x;
      if (_solveCorner.x > maxX) maxX = _solveCorner.x;
      if (_solveCorner.y < minY) minY = _solveCorner.y;
      if (_solveCorner.y > maxY) maxY = _solveCorner.y;
    }
    return { minX, maxX, minY, maxY };
  };

  for (let iter = 0; iter < 10; iter++) {
    const b = measureProjectedBounds();
    const spanX = Math.max(1e-4, b.maxX - b.minX);
    const spanY = Math.max(1e-4, b.maxY - b.minY);
    const reqScale = Math.max(spanX / targetWidthNdc, spanY / targetHeightNdc);
    dist = THREE.MathUtils.clamp(dist * (1 + (reqScale - 1) * 0.85), 1.05, 4.2);

    const midX = 0.5 * (b.minX + b.maxX);
    const midY = 0.5 * (b.minY + b.maxY);
    const errX = midX - targetCenterX;
    const errY = midY - targetCenterY;

    // Positive errY (projected too high on screen) -> move lookAt toward -Z (up-table) so cabinet moves DOWN on screen
    lookZ -= errY * (0.6125 / Math.max(0.22, spanY * 0.5)) * 0.65;
    // Positive errX (projected too far right) -> move lookAt toward +X so cabinet moves LEFT on screen
    lookX += errX * (0.355 / Math.max(0.22, spanX * 0.5)) * 0.65;
    lookZ = THREE.MathUtils.clamp(lookZ, -0.55, 0.45);
    lookX = THREE.MathUtils.clamp(lookX, worldX - 0.35, worldX + 0.35);
  }

  // Final guarantee pass: if any perspective keystone corner touches or slightly exceeds safe bounds, pull back cleanly
  for (let guard = 0; guard < 3; guard++) {
    const b = measureProjectedBounds();
    const overRight = b.maxX > ndcRight ? (b.maxX - targetCenterX) / (targetWidthNdc * 0.5) : 1;
    const overLeft = b.minX < ndcLeft ? (targetCenterX - b.minX) / (targetWidthNdc * 0.5) : 1;
    const overTop = b.maxY > ndcTop ? (b.maxY - targetCenterY) / (targetHeightNdc * 0.5) : 1;
    const overBottom = b.minY < ndcBottom ? (targetCenterY - b.minY) / (targetHeightNdc * 0.5) : 1;
    const overflow = Math.max(overRight, overLeft, overTop, overBottom);
    if (overflow <= 1.001) break;
    dist = THREE.MathUtils.clamp(dist * overflow * 1.015, 1.05, 4.2);
  }

  out.lookAt.set(lookX, lookY, lookZ);
  out.position.set(
    lookX + _solveDir.x * dist,
    lookY + _solveDir.y * dist,
    lookZ + _solveDir.z * dist,
  );
  out.fov = basePose.fov;
  return out;
}

function writePortraitArcadePose(focusX: number, aspect: number, out: CameraPose): CameraPose {
  const safeAspect = Math.max(0.36, aspect);
  const fov = 48;
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  // Frame the focused cabinet cleanly centered inside the arcade room (floor spans Z up to +5.8m)
  const dHoriz = 0.46 / (tanHalfV * safeAspect);
  const dVert = 1.12 / tanHalfV;
  const zDist = THREE.MathUtils.clamp(Math.max(dHoriz, dVert), 2.5, 3.28);
  out.position.set(focusX, 1.44, zDist);
  out.lookAt.set(focusX, 0.98, -0.06);
  out.fov = fov;
  return out;
}

function writePortraitPlayPose(worldX: number, aspect: number, out: CameraPose): CameraPose {
  const safeAspect = Math.max(0.36, aspect);
  const fov = 45;
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  // Fit full playfield width (0.68m outer rails + margin) & length (top arch to flippers/drain + top HUD clearance)
  const dHoriz = 0.375 / (tanHalfV * safeAspect);
  const dVert = 0.785 / tanHalfV;
  const dist = Math.max(dHoriz, dVert);
  // Look slightly above center (-Z) so the playfield rests cleanly below the compact top mobile HUD bar
  const lookY = 0.92;
  const lookZ = -0.045;
  // ~71 deg overhead angle (unit vector: (0, 0.946, 0.324))
  out.lookAt.set(worldX, lookY, lookZ);
  out.position.set(worldX, lookY + dist * 0.946, lookZ + dist * 0.324);
  out.fov = fov;
  return out;
}

interface UprightCrtFrameSpec {
  readonly centerY: number;
  readonly centerZ: number;
  readonly tiltRad: number;
  readonly width: number;
  readonly height: number;
}

const DEFAULT_UPRIGHT_CRT_FRAME: UprightCrtFrameSpec = {
  centerY: 1.18,
  centerZ: -0.24,
  tiltRad: 0.279, // ~16 deg tilted back from vertical
  width: 0.42,
  height: 0.56,
};

function writeUprightPlayPose(
  worldX: number,
  frame: UprightCrtFrameSpec,
  out: CameraPose,
): CameraPose {
  const fov = 38;
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  if (frame.width > frame.height) {
    // Landscape 4:3 CRT + sloped multi-button casino bolster: frame both full width & both button rows cleanly
    const visibleHeight = Math.max(frame.height * 1.54, frame.width * 1.48);
    const dist = (visibleHeight * 0.5) / tanHalfV;
    const ny = Math.sin(frame.tiltRad);
    const nz = Math.cos(frame.tiltRad);
    const downShift = -0.056;
    const lookY = frame.centerY + downShift * Math.cos(frame.tiltRad);
    const lookZ = frame.centerZ - downShift * Math.sin(frame.tiltRad);
    out.lookAt.set(worldX, lookY, lookZ);
    out.position.set(worldX, lookY + dist * ny, lookZ + dist * nz);
    out.fov = fov;
    return out;
  }
  // Frame the full 3:4 CRT screen (~76% of viewport height) with clean bezel wing & HUD card clearance
  const visibleHeight = frame.height * 1.32;
  const dist = (visibleHeight * 0.5) / tanHalfV;
  const ny = Math.sin(frame.tiltRad);
  const nz = Math.cos(frame.tiltRad);
  out.lookAt.set(worldX, frame.centerY, frame.centerZ);
  out.position.set(worldX, frame.centerY + dist * ny, frame.centerZ + dist * nz);
  out.fov = fov;
  return out;
}

function writePortraitUprightPlayPose(
  worldX: number,
  aspect: number,
  frame: UprightCrtFrameSpec,
  out: CameraPose,
): CameraPose {
  const safeAspect = Math.max(0.36, aspect);
  const fov = 44;
  const tanHalfV = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  const isLandscapeCrt = frame.width > frame.height;
  // Frame full CRT cleanly below the top mobile HUD while showcasing the entire 3D button deck below
  const dHoriz =
    (frame.width * (isLandscapeCrt ? 0.655 : 0.555)) / (tanHalfV * safeAspect);
  const dVert = (frame.height * (isLandscapeCrt ? 1.02 : 0.845)) / tanHalfV;
  const dist = Math.max(dHoriz, dVert);
  const ny = Math.sin(frame.tiltRad);
  const nz = Math.cos(frame.tiltRad);
  const upShift = isLandscapeCrt
    ? safeAspect < 0.65
      ? -0.012
      : -0.018
    : safeAspect < 0.65
      ? 0.036
      : 0.022;
  const lookY = frame.centerY + upShift * Math.cos(frame.tiltRad);
  const lookZ = frame.centerZ - upShift * Math.sin(frame.tiltRad);
  out.lookAt.set(worldX, lookY, lookZ);
  out.position.set(worldX, lookY + dist * ny, lookZ + dist * nz);
  out.fov = fov;
  return out;
}

function smoothstep01(x: number): number {
  const c = THREE.MathUtils.clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

interface WebGLTimerQueryExt {
  readonly TIME_ELAPSED_EXT: number;
  readonly GPU_DISJOINT_EXT: number;
  readonly QUERY_COUNTER_BITS_EXT: number;
}

/**
 * Non-blocking WebGL2 `EXT_disjoint_timer_query_webgl2` ring/pool helper (`<= 4` `WebGLQuery` objects,
 * `0` pipeline stalls, never calls `gl.finish()`, deletes all queries on `dispose()`).
 */
class GpuRenderTimer {
  private static readonly MAX_QUERIES = 4;

  public readonly isSupported: boolean;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly ext: WebGLTimerQueryExt | null;
  private readonly freeQueries: WebGLQuery[] = [];
  private readonly pendingQueries: WebGLQuery[] = [];
  private createdCount = 0;
  private activeQuery: WebGLQuery | null = null;
  private latestGpuMs: number | null = null;
  private disposed = false;

  constructor(renderer: THREE.WebGLRenderer) {
    const rawGl =
      typeof renderer.getContext === 'function'
        ? (renderer.getContext() as WebGL2RenderingContext | null)
        : null;
    const ext =
      rawGl &&
      typeof rawGl.createQuery === 'function' &&
      typeof rawGl.deleteQuery === 'function' &&
      typeof rawGl.beginQuery === 'function' &&
      typeof rawGl.endQuery === 'function' &&
      typeof rawGl.getQueryParameter === 'function' &&
      typeof rawGl.getParameter === 'function' &&
      typeof rawGl.getExtension === 'function'
        ? (rawGl.getExtension('EXT_disjoint_timer_query_webgl2') as WebGLTimerQueryExt | null)
        : null;

    let counterBitsOk = Boolean(ext);
    if (rawGl && ext && typeof rawGl.getQuery === 'function') {
      try {
        const bits = rawGl.getQuery(ext.TIME_ELAPSED_EXT, ext.QUERY_COUNTER_BITS_EXT);
        if (typeof bits === 'number' && bits <= 0) {
          counterBitsOk = false;
        }
      } catch {
        counterBitsOk = false;
      }
    }

    this.gl = counterBitsOk ? rawGl : null;
    this.ext = counterBitsOk ? ext : null;
    this.isSupported = Boolean(this.gl && this.ext);
  }

  public poll(): number | null {
    if (this.disposed || !this.gl || !this.ext) return null;
    const gl = this.gl;
    const ext = this.ext;

    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      this.pendingQueries.length = 0;
      this.freeQueries.length = 0;
      this.createdCount = 0;
      this.activeQuery = null;
      return null;
    }

    if (this.pendingQueries.length === 0) {
      return null;
    }

    const disjoint = Boolean(gl.getParameter(ext.GPU_DISJOINT_EXT));
    if (disjoint) {
      while (this.pendingQueries.length > 0) {
        this.freeQueries.push(this.pendingQueries.pop()!);
      }
      return null;
    }

    let sampleSumMs = 0;
    let sampleCount = 0;
    while (this.pendingQueries.length > 0) {
      const oldest = this.pendingQueries[0];
      const available = Boolean(gl.getQueryParameter(oldest, gl.QUERY_RESULT_AVAILABLE));
      if (!available) {
        break;
      }
      this.pendingQueries.shift();
      const elapsedNs = Number(gl.getQueryParameter(oldest, gl.QUERY_RESULT));
      this.freeQueries.push(oldest);
      if (Number.isFinite(elapsedNs) && elapsedNs >= 0) {
        sampleSumMs += elapsedNs / 1e6;
        sampleCount += 1;
      }
    }

    if (sampleCount > 0) {
      const measuredMs = sampleSumMs / sampleCount;
      this.latestGpuMs = measuredMs;
      return measuredMs;
    }
    return null;
  }

  public begin(): boolean {
    if (this.disposed || !this.gl || !this.ext || this.activeQuery !== null) {
      return false;
    }
    const gl = this.gl;
    const ext = this.ext;

    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
      return false;
    }
    if (this.pendingQueries.length >= GpuRenderTimer.MAX_QUERIES) {
      return false;
    }
    if (
      typeof gl.getQuery === 'function' &&
      gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY) !== null
    ) {
      return false;
    }

    let query = this.freeQueries.pop() ?? null;
    if (!query && this.createdCount < GpuRenderTimer.MAX_QUERIES) {
      query = gl.createQuery();
      if (query) {
        this.createdCount += 1;
      }
    }
    if (!query) {
      return false;
    }

    try {
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      this.activeQuery = query;
      return true;
    } catch {
      this.freeQueries.push(query);
      return false;
    }
  }

  public end(): void {
    if (!this.activeQuery || !this.gl || !this.ext) return;
    const query = this.activeQuery;
    this.activeQuery = null;
    try {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      if (this.disposed) {
        this.gl.deleteQuery(query);
      } else {
        this.pendingQueries.push(query);
      }
    } catch {
      if (!this.disposed) {
        this.freeQueries.push(query);
      }
    }
  }

  public getLatestMs(): number | null {
    return this.latestGpuMs;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    const ext = this.ext;
    if (gl && !(typeof gl.isContextLost === 'function' && gl.isContextLost())) {
      if (this.activeQuery && ext) {
        try {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
        } catch {
          // Ignore if no query active
        }
        gl.deleteQuery(this.activeQuery);
      }
      for (let i = 0; i < this.pendingQueries.length; i++) {
        gl.deleteQuery(this.pendingQueries[i]);
      }
      for (let i = 0; i < this.freeQueries.length; i++) {
        gl.deleteQuery(this.freeQueries[i]);
      }
    }
    this.activeQuery = null;
    this.pendingQueries.length = 0;
    this.freeQueries.length = 0;
    this.createdCount = 0;
  }
}

function resolveVisualManifestForBay(manifest: MachineManifest): UnifiedMachineVisualManifest {
  try {
    const found = getVisualManifest(manifest.id);
    if (found) {
      return found.id === manifest.id ? found : { ...found, id: manifest.id };
    }
  } catch {
    // Fallback for synthetic multi-bay clone manifests in 1..8+ bay scaling tests
  }
  const fallbackId: MachineId =
    String(manifest.id).toLowerCase().includes('batman') || manifest.bayIndex % 2 === 1
      ? 'batman_1991'
      : 'space_cadet';
  const base = getVisualManifest(fallbackId);
  return base.id === manifest.id ? base : { ...base, id: manifest.id };
}

/**
 * High-Performance Multi-Machine 3D Arcade Scene Manager ("Arcade Toy" Shader Kit + Two-Tier Lazy Lobby):
 * - Scales dynamically from 1 to 8+ bays driven by `MACHINE_REGISTRY` (or injected `manifests`)
 * - Two-Tier Lazy Rig Lifecycle (`SHELL` <-> `HYDRATING` <-> `FULL`) with LRU eviction & live Escape pinning
 * - O(N bays) 1-box proxy hitbox raycasting (`0` draw calls, `recursive = false`)
 * - Direct hardware MSAA forward rendering (`NeutralToneMapping`, static-baked PCF shadow map)
 */
export class ArcadeScene {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly manifests: readonly MachineManifest[];
  private readonly manifestsById = new Map<MachineId, MachineManifest>();

  private roomRig: ArcadeRoomRig | null = null;
  private rigs: TwoTierMachineRig[] = [];
  private readonly rigsById = new Map<MachineId, TwoTierMachineRig>();
  private readonly bayFocusBorders = new Map<MachineId, THREE.Mesh>();
  private bayHitboxes: THREE.Mesh[] = [];

  private readonly foldProgressById = new Map<MachineId, number>();
  private readonly bayBoundsById = new Map<MachineId, THREE.Box3>();
  private readonly playfieldBoundsById = new Map<MachineId, THREE.Box3>();

  private maxHydratedMachines: number;
  private lruSeqCounter = 0;
  private readonly rigLastUsedSeq = new Map<MachineId, number>();
  private readonly lastKnownMachineState = new Map<MachineId, MachineState>();
  private lastHydratedFocusId: MachineId | null = null;
  private lastHydratedActiveId: MachineId | null = null;
  private lastHubSnapshot: ArcadeHubSnapshot | null = null;

  private clockSec = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private lastPointerMoveMs = 0;

  private currentCameraMode: CameraMode = 'ARCADE';
  private activeMachineId: MachineId;
  private focusedMachineId: MachineId;
  private smoothedFocusX: number;
  private transitionProgress = 0;
  private readonly transitionDurationSec = 0.72;
  private readonly currentLookAt = new THREE.Vector3(0, 1.08, -0.08);
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpVecB = new THREE.Vector3();
  private readonly tmpProjectVec = new THREE.Vector3();
  private readonly scratchArcadePose: CameraPose = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fov: 46,
  };
  private readonly scratchPlayPose: CameraPose = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fov: 39.5,
  };
  private readonly scratchPortraitArcadePose: CameraPose = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fov: 48,
  };
  private readonly scratchPortraitPlayPose: CameraPose = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fov: 45,
  };
  private readonly frustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();

  // Touch tap-vs-swipe discrimination on the canvas (mouse/pen clicks stay instant on pointerdown)
  private pendingTouchTapId: number | null = null;
  private pendingTouchTapX = 0;
  private pendingTouchTapY = 0;
  private pendingTouchTapHitId: MachineId | null = null;

  // Damped cabinet micro-jolt feedback for table nudges & tilt
  private nudgeShakeX = 0;
  private nudgeShakeZ = 0;
  private nudgeShakeTimerSec = 0;

  private readonly onSelectMachine: (id: MachineId) => void;
  private readonly canClickMachine: () => boolean;
  private readonly canInteractPlayRig?: () => boolean;
  private readonly onPlayRigInteraction?: (
    machineId: MachineId,
    hit: PlayRigInteractionHit,
  ) => void;
  private readonly measureHudSafeRect?: (
    viewportWidth: number,
    viewportHeight: number,
  ) => PlayfieldSafeRect | null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly scratchSolvedPlayPose: CameraPose = {
    position: new THREE.Vector3(),
    lookAt: new THREE.Vector3(),
    fov: 39.5,
  };
  private cachedSafeSolveKey = '';
  private readonly onResizeBound: () => void;
  private readonly onVisibilityChangeBound: () => void;
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onPointerCancelBound: (e: PointerEvent) => void;

  private keyLight: THREE.DirectionalLight | null = null;
  private lastShadowMode: CameraMode | null = null;
  private lastShadowWorldX = NaN;
  private disposed = false;

  // True WebGL2 GPU timer telemetry & smart HiDPI floor guard
  private readonly gpuTimer: GpuRenderTimer;
  private lastCpuRenderMs: number | null = null;
  private qualityPreset: GraphicsQualityPreset = 'balanced';
  private perfCooldownSec = 2.5;
  private dprCleanFrames = 0;
  private dprCleanElapsed = 0;
  private dprCleanRenderMsAccum = 0;
  private highRenderWindows = 0;
  private lowRenderWindows = 0;
  private adaptivePixelRatioCap = 2.0;

  private static capForPreset(preset: GraphicsQualityPreset): number {
    if (preset === 'eco') return 1.25;
    if (preset === 'crisp') return 2.5;
    return 2.0;
  }

  private computeEffectivePixelRatio(): number {
    const rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    return Math.min(rawDpr, this.adaptivePixelRatioCap);
  }

  private constructor(
    container: HTMLElement,
    onSelectMachine: (id: MachineId) => void,
    canClickMachine: () => boolean,
    options?: ArcadeSceneOptions,
  ) {
    this.container = container;
    this.onSelectMachine = onSelectMachine;
    this.canClickMachine = canClickMachine;
    this.canInteractPlayRig = options?.canInteractPlayRig;
    this.onPlayRigInteraction = options?.onPlayRigInteraction;
    this.measureHudSafeRect = options?.measureHudSafeRect;
    this.qualityPreset = options?.quality ?? 'balanced';
    this.adaptivePixelRatioCap = ArcadeScene.capForPreset(this.qualityPreset);
    this.maxHydratedMachines = Math.max(1, Math.floor(options?.maxHydratedMachines ?? 2));

    const rawManifests =
      options?.manifests && options.manifests.length > 0 ? options.manifests : MACHINE_REGISTRY;
    this.manifests = normalizeMachineManifests(rawManifests);
    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      this.manifestsById.set(m.id, m);
      this.foldProgressById.set(m.id, 0);
      this.bayBoundsById.set(
        m.id,
        new THREE.Box3(
          new THREE.Vector3(m.worldX - 0.5, -0.05, -1.05),
          new THREE.Vector3(m.worldX + 0.5, 2.05, 0.75),
        ),
      );
      this.playfieldBoundsById.set(
        m.id,
        new THREE.Box3(
          new THREE.Vector3(m.worldX - 0.36, 0.78, -0.7),
          new THREE.Vector3(m.worldX + 0.36, 1.25, 0.68),
        ),
      );
    }

    const defaultFocusedId =
      options?.initialFocusedId && this.manifestsById.has(options.initialFocusedId)
        ? options.initialFocusedId
        : (this.manifests[0]?.id ?? 'space_cadet');
    this.activeMachineId = defaultFocusedId;
    this.focusedMachineId = defaultFocusedId;
    this.smoothedFocusX = this.getManifest(defaultFocusedId).worldX;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setPixelRatio(this.computeEffectivePixelRatio());
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = false;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.gpuTimer = new GpuRenderTimer(this.renderer);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x05070f);
    this.scene.fog = new THREE.FogExp2(0x05070f, 0.042);
    this.scene.environment = null;

    const aspect = Math.max(0.36, width / height);
    const initPose =
      aspect < 1.05
        ? writePortraitArcadePose(this.smoothedFocusX, aspect, this.scratchPortraitArcadePose)
        : writeArcadePose(this.smoothedFocusX, this.scratchArcadePose);
    this.camera = new THREE.PerspectiveCamera(initPose.fov, aspect, 0.08, 36);
    this.camera.position.copy(initPose.position);
    this.camera.lookAt(initPose.lookAt);
    this.camera.updateMatrixWorld();

    this.setupLighting();

    this.onResizeBound = this.handleResize.bind(this);
    this.onVisibilityChangeBound = this.handleVisibilityChange.bind(this);
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onPointerCancelBound = this.handlePointerCancel.bind(this);

    window.addEventListener('resize', this.onResizeBound);
    window.addEventListener('orientationchange', this.onResizeBound);
    if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
      window.visualViewport.addEventListener('resize', this.onResizeBound);
      window.visualViewport.addEventListener('scroll', this.onResizeBound);
    }
    if (typeof ResizeObserver !== 'undefined') {
      try {
        this.resizeObserver = new ResizeObserver(() => {
          this.handleResize();
        });
        this.resizeObserver.observe(container);
      } catch {
        this.resizeObserver = null;
      }
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this.onVisibilityChangeBound);
    }
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDownBound);
    this.renderer.domElement.addEventListener('pointermove', this.onPointerMoveBound);
    this.renderer.domElement.addEventListener('pointerup', this.onPointerUpBound);
    this.renderer.domElement.addEventListener('pointercancel', this.onPointerCancelBound);
  }

  public static async create(
    container: HTMLElement,
    onSelectMachine: (id: MachineId) => void,
    canClickMachine: () => boolean,
    options?: ArcadeSceneOptions,
  ): Promise<ArcadeScene> {
    const instance = new ArcadeScene(container, onSelectMachine, canClickMachine, options);
    try {
      await instance.loadSceneAssets();
      return instance;
    } catch (err) {
      instance.dispose();
      throw err;
    }
  }

  private computeMaxAnisotropy(): number {
    return Math.min(16, Math.max(1, this.renderer.capabilities.getMaxAnisotropy()));
  }

  private applySceneTextureAnisotropy(maxAniso: number): void {
    const visited = new Set<THREE.Texture>();
    const applyToTexture = (candidate: unknown): void => {
      if (!(candidate instanceof THREE.Texture) || visited.has(candidate)) return;
      visited.add(candidate);
      if (candidate instanceof THREE.DataTexture || !candidate.generateMipmaps) return;
      candidate.anisotropy = maxAniso;
      candidate.needsUpdate = true;
    };

    this.scene.traverse((obj) => {
      const meshLike = obj as THREE.Mesh;
      const rawMat = meshLike.material;
      if (!rawMat) return;
      const matList = Array.isArray(rawMat) ? rawMat : [rawMat];
      for (let i = 0; i < matList.length; i++) {
        const mat = matList[i];
        if (!(mat instanceof THREE.Material)) continue;
        const matRecord = mat as unknown as Record<string, unknown>;
        for (const slot of MATERIAL_TEXTURE_SLOTS) {
          applyToTexture(matRecord[slot]);
        }
        if (mat instanceof THREE.ShaderMaterial && mat.uniforms) {
          for (const uniformKey of Object.keys(mat.uniforms)) {
            applyToTexture(mat.uniforms[uniformKey]?.value);
          }
        }
      }
    });
  }

  private async loadSceneAssets(): Promise<void> {
    const aniso = this.computeMaxAnisotropy();

    const [roomRig, loadedRigs] = await Promise.all([
      loadArcadeRoom(this.scene),
      Promise.all(
        this.manifests.map((m) =>
          createTwoTierMachineRig(
            this.scene,
            resolveVisualManifestForBay(m),
            m.worldX,
            aniso,
          ),
        ),
      ),
    ]);

    if (this.disposed) {
      roomRig.dispose();
      for (const r of loadedRigs) r.dispose();
      return;
    }

    this.roomRig = roomRig;
    roomRig.fitRoomToBayCount(this.manifests.length, BAY_SPACING);

    this.rigs = loadedRigs;
    this.bayHitboxes = [];
    const bayAccentSpecs: Array<{ worldX: number; colorHex: number }> = [];
    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      const rig = loadedRigs[i];
      rig.setQualityPreset?.(this.qualityPreset);
      this.rigsById.set(m.id, rig);
      rig.proxyHitbox.userData.machineId = m.id;
      this.bayHitboxes.push(rig.proxyHitbox);

      const accentColorHex = getManifestAccentColorHex(m);
      bayAccentSpecs.push({ worldX: m.worldX, colorHex: accentColorHex });
      const border = roomRig.createBayFocusBorder(m.worldX, accentColorHex);
      border.userData.baseColorHex = accentColorHex;
      if (!border.parent) {
        this.scene.add(border);
      }
      const isFocused = m.id === this.focusedMachineId;
      border.visible = true;
      if (border.material instanceof THREE.MeshBasicMaterial) {
        border.material.color.setHex(accentColorHex).multiplyScalar(isFocused ? 1.0 : 0.28);
      }
      this.bayFocusBorders.set(m.id, border);
    }
    roomRig.syncBayAccentNeons?.(bayAccentSpecs, BAY_SPACING);

    // Pre-warm the initial focused machine first, plus up to (maxHydratedMachines - 1) nearest neighboring bays
    this.lastHydratedFocusId = this.focusedMachineId;
    void this.requestRigHydration(this.focusedMachineId, null);

    if (this.maxHydratedMachines > 1 && this.manifests.length > 1) {
      const focusedWorldX = this.getManifest(this.focusedMachineId).worldX;
      const nearestNeighbors = this.manifests
        .filter((m) => m.id !== this.focusedMachineId)
        .sort(
          (a, b) =>
            Math.abs(a.worldX - focusedWorldX) - Math.abs(b.worldX - focusedWorldX),
        )
        .slice(0, this.maxHydratedMachines - 1);
      for (let i = nearestNeighbors.length - 1; i >= 0; i--) {
        void this.requestRigHydration(nearestNeighbors[i].id, null);
      }
      // Keep the focused bay at the top of LRU priority ahead of background-warmed neighbors
      this.rigLastUsedSeq.set(this.focusedMachineId, ++this.lruSeqCounter);
    }

    this.resetAdaptiveDprWindows(2.5);

    // Bake the clean static shadow map ONCE now that room + shell cabinets are mounted
    this.scene.updateMatrixWorld(true);
    this.updateShadowFrustumForView(true);
  }

  private getManifest(id: MachineId): MachineManifest {
    return this.manifestsById.get(id) ?? getMachineManifest(id, this.manifests);
  }

  private resetAdaptiveDprWindows(cooldownSec?: number): void {
    if (cooldownSec !== undefined) {
      this.perfCooldownSec = Math.max(this.perfCooldownSec, cooldownSec);
    }
    this.dprCleanFrames = 0;
    this.dprCleanElapsed = 0;
    this.dprCleanRenderMsAccum = 0;
    this.highRenderWindows = 0;
    this.lowRenderWindows = 0;
  }

  private handleVisibilityChange(): void {
    if (this.disposed) return;
    this.resetAdaptiveDprWindows(2.5);
  }

  private setupLighting(): void {
    // Clean arcade sky/ground fill tuned for 3-band ArcadeToonMaterial + NeutralToneMapping
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x090d1a, 0.52);
    this.scene.add(hemi);

    // Warm studio overhead key light casting one crisp 2048x2048 static-baked PCF shadow map across the row
    const halfRowSpan = Math.max(2.4, this.manifests.length * BAY_SPACING * 0.5 + 0.8);
    const keyLight = new THREE.DirectionalLight(0xfff6eb, 1.75);
    keyLight.position.set(0.45, 3.8, 1.45);
    keyLight.target.position.set(0.0, 0.92, 0.0);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.camera.near = 0.8;
    keyLight.shadow.camera.far = 8.5;
    keyLight.shadow.camera.left = -halfRowSpan;
    keyLight.shadow.camera.right = halfRowSpan;
    keyLight.shadow.camera.top = 1.65;
    keyLight.shadow.camera.bottom = -1.45;
    keyLight.shadow.bias = -0.0004;
    keyLight.shadow.normalBias = 0.0035;
    this.scene.add(keyLight);
    this.scene.add(keyLight.target);
    this.keyLight = keyLight;

    // Cool rear-top arcade rim light (zero shadow map cost!) to sculpt toys, ramps & cabinet edges
    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.65);
    rimLight.position.set(-1.35, 2.65, -2.15);
    rimLight.castShadow = false;
    this.scene.add(rimLight);
  }

  private updateShadowFrustumForView(forceBake = false): void {
    const keyLight = this.keyLight;
    if (!keyLight || this.disposed) return;

    let targetMode: CameraMode;
    if (this.currentCameraMode === 'PLAY') {
      targetMode = 'PLAY';
    } else if (this.transitionProgress <= 0.15 || this.lastShadowMode === null) {
      targetMode = 'ARCADE';
    } else {
      targetMode = this.lastShadowMode;
    }

    const activeWorldX =
      targetMode === 'PLAY' ? this.getManifest(this.activeMachineId).worldX : 0;

    const changed =
      targetMode !== this.lastShadowMode ||
      Math.abs(activeWorldX - this.lastShadowWorldX) > 1e-4;

    if (!changed && !forceBake) {
      return;
    }

    this.lastShadowMode = targetMode;
    this.lastShadowWorldX = activeWorldX;

    const shadowCam = keyLight.shadow.camera;
    if (targetMode === 'PLAY') {
      const activeRig = this.rigsById.get(this.activeMachineId);
      if (activeRig?.kind === 'arcade-crt') {
        keyLight.target.position.set(activeWorldX, 1.05, -0.25);
        keyLight.position.set(activeWorldX + 0.42, 3.6, 1.45);
        shadowCam.left = -0.65;
        shadowCam.right = 0.65;
        shadowCam.top = 1.05;
        shadowCam.bottom = -1.05;
        shadowCam.near = 1.0;
        shadowCam.far = 6.2;
      } else {
        keyLight.target.position.set(activeWorldX, 0.92, 0.02);
        keyLight.position.set(activeWorldX + 0.34, 3.55, 1.32);
        shadowCam.left = -0.46;
        shadowCam.right = 0.46;
        shadowCam.top = 0.80;
        shadowCam.bottom = -0.80;
        shadowCam.near = 1.2;
        shadowCam.far = 5.6;
      }
      keyLight.shadow.bias = -0.00022;
      keyLight.shadow.normalBias = 0.0022;
    } else {
      const halfRowSpan = Math.max(2.4, this.manifests.length * BAY_SPACING * 0.5 + 0.8);
      keyLight.target.position.set(0.0, 0.92, 0.0);
      keyLight.position.set(0.45, 3.8, 1.45);
      shadowCam.left = -halfRowSpan;
      shadowCam.right = halfRowSpan;
      shadowCam.top = 1.65;
      shadowCam.bottom = -1.45;
      shadowCam.near = 0.8;
      shadowCam.far = 8.5;
      keyLight.shadow.bias = -0.0004;
      keyLight.shadow.normalBias = 0.0035;
    }

    shadowCam.updateProjectionMatrix();
    keyLight.updateMatrixWorld(true);
    keyLight.target.updateMatrixWorld(true);
    this.renderer.shadowMap.needsUpdate = true;
  }

  private isRigPinned(id: MachineId, hub: ArcadeHubSnapshot | null): boolean {
    const snap = hub ?? this.lastHubSnapshot;
    const viewMode = snap ? snap.cameraMode : this.currentCameraMode;
    const activeId = snap ? snap.activeMachineId : this.activeMachineId;
    const focusedId = snap ? snap.focusedMachineId : this.focusedMachineId;
    if (viewMode === 'PLAY' && id === activeId) return true;
    if (viewMode === 'ARCADE' && id === focusedId) return true;
    const payload = snap?.machines[id];
    if (payload) {
      if (payload.game.machineState !== 'IDLE') return true;
      if (payload.game.awaitingNameEntry === true) return true;
    } else {
      const lastState = this.lastKnownMachineState.get(id);
      if (lastState && lastState !== 'IDLE') return true;
    }
    return false;
  }

  private countHydratedOrHydratingRigs(): number {
    let count = 0;
    for (let i = 0; i < this.rigs.length; i++) {
      const tier = this.rigs[i].getTier();
      if (tier === 'FULL' || tier === 'HYDRATING') {
        count += 1;
      }
    }
    return count;
  }

  private evictColdRigsIfNeeded(hub: ArcadeHubSnapshot | null, pinnedId?: MachineId): void {
    if (this.disposed) return;
    let evictedAny = false;
    while (this.countHydratedOrHydratingRigs() > this.maxHydratedMachines) {
      let victimRig: TwoTierMachineRig | null = null;
      let victimSeq = Infinity;
      for (let i = 0; i < this.rigs.length; i++) {
        const rig = this.rigs[i];
        const tier = rig.getTier();
        if (tier !== 'FULL' && tier !== 'HYDRATING') continue;
        if (rig.id === pinnedId) continue;
        if (this.isRigPinned(rig.id, hub)) continue;
        const seq = this.rigLastUsedSeq.get(rig.id) ?? 0;
        if (seq < victimSeq) {
          victimSeq = seq;
          victimRig = rig;
        }
      }
      if (!victimRig) {
        break;
      }
      if (victimRig.downgradeToShell()) {
        evictedAny = true;
      } else {
        break;
      }
    }
    if (evictedAny) {
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  private requestRigHydration(id: MachineId, hub: ArcadeHubSnapshot | null): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const rig = this.rigsById.get(id);
    if (!rig) return Promise.resolve();

    const wasAlreadyFull = rig.getTier() === 'FULL';
    if (!wasAlreadyFull) {
      this.resetAdaptiveDprWindows(2.5);
    }

    this.rigLastUsedSeq.set(id, ++this.lruSeqCounter);
    const hydratePromise = rig.hydratePlayRig();
    this.evictColdRigsIfNeeded(hub, id);

    return hydratePromise.then(() => {
      if (this.disposed) return;
      if (!wasAlreadyFull) {
        this.resetAdaptiveDprWindows(2.5);
      }
      this.evictColdRigsIfNeeded(this.lastHubSnapshot, id);
      this.scene.updateMatrixWorld(true);
      this.updateShadowFrustumForView(true);
    });
  }

  // Contract B: Public Test & Telemetry API
  public getMachineRigTier(id: MachineId): MachineRigTier {
    if (this.disposed) return 'DISPOSED';
    return this.rigsById.get(id)?.getTier() ?? 'DISPOSED';
  }

  public hydrateMachineRig(
    id: MachineId,
    hubSnapshot?: ArcadeHubSnapshot | null,
  ): Promise<void> {
    if (hubSnapshot) {
      this.lastHubSnapshot = hubSnapshot;
    }
    return this.requestRigHydration(id, hubSnapshot ?? this.lastHubSnapshot);
  }

  public downgradeMachineRigToShell(id: MachineId): boolean {
    if (this.disposed) return false;
    const rig = this.rigsById.get(id);
    if (!rig) return false;
    const changed = rig.downgradeToShell();
    if (changed) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    return changed;
  }

  public setMaxHydratedMachines(max: number): void {
    this.maxHydratedMachines = Math.max(1, Math.floor(max));
    this.evictColdRigsIfNeeded(this.lastHubSnapshot);
  }

  public raycastMachineAtNdc(ndcX: number, ndcY: number): MachineId | null {
    if (this.disposed || this.bayHitboxes.length === 0) return null;
    this.pointerNdc.set(ndcX, ndcY);
    this.camera.updateMatrixWorld();

    const cullPlayOffscreen =
      this.currentCameraMode === 'PLAY' && this.transitionProgress >= 1;
    for (let i = 0; i < this.rigs.length; i++) {
      const rig = this.rigs[i];
      rig.proxyHitbox.visible = cullPlayOffscreen ? rig.bayRoot.visible : true;
      if (rig.proxyHitbox.visible) {
        rig.proxyHitbox.updateWorldMatrix(true, false);
      }
    }

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.bayHitboxes, false);
    for (let i = 0; i < hits.length; i++) {
      const machineId = hits[i].object.userData?.machineId as MachineId | undefined;
      if (machineId) {
        return machineId;
      }
    }
    return null;
  }

  public getRendererInfo(): RendererInfoSnapshot {
    const gpuMs = this.gpuTimer.getLatestMs() ?? this.lastCpuRenderMs;
    const pixelRatio =
      typeof this.renderer.getPixelRatio === 'function' ? this.renderer.getPixelRatio() : 1;
    const snapshot: RendererInfoSnapshot = {
      textures: this.renderer.info.memory.textures,
      geometries: this.renderer.info.memory.geometries,
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      programs: this.renderer.info.programs?.length ?? 0,
      pixelRatio,
    };
    if (gpuMs !== null) {
      snapshot.gpuFrameMs = +gpuMs.toFixed(3);
    }
    return snapshot;
  }

  public setQualityPreset(preset: GraphicsQualityPreset): void {
    if (this.disposed) return;
    this.qualityPreset = preset;
    this.resetAdaptiveDprWindows();
    this.adaptivePixelRatioCap = ArcadeScene.capForPreset(preset);
    for (let i = 0; i < this.rigs.length; i++) {
      this.rigs[i].setQualityPreset?.(preset);
    }
    this.applySceneTextureAnisotropy(this.computeMaxAnisotropy());
    this.handleResize();
  }

  public getQualityPreset(): GraphicsQualityPreset {
    return this.qualityPreset;
  }

  // Preserved as safe no-op hooks for mountApp.ts and lifecycle.test.ts compatibility
  // (event-driven lamp energies live inside each PinballMachineAdapter's updateLamps buffer).
  public triggerMachineEffects(_id: MachineId, _evt: AnyMachineEvent): void {}

  public triggerMachine1Effects(_evt: PhysicsEvent): void {}

  public triggerMachine2Effects(_evt: BatmanPhysicsEvent): void {}

  public triggerNudgeShake(direction: 'left' | 'right' | 'up', intensity = 1.0): void {
    const mag = THREE.MathUtils.clamp(intensity, 0.4, 2.0) * 0.018;
    this.nudgeShakeX = direction === 'left' ? -mag : direction === 'right' ? mag : 0;
    this.nudgeShakeZ = direction === 'up' ? -mag * 0.9 : -mag * 0.45;
    this.nudgeShakeTimerSec = 0.22;
  }

  /**
   * Projects a local playfield coordinate `(playfieldX, playfieldHeight, playfieldY)` on `machineId`
   * into container-relative CSS screen pixels `(x, y)` using the active camera without heap allocation.
   */
  public projectPlayfieldPoint(
    machineId: MachineId,
    playfieldX: number,
    playfieldY: number,
    playfieldHeight = 0,
    out: { x: number; y: number } = { x: 0, y: 0 },
  ): { x: number; y: number } | null {
    if (this.disposed) return null;
    const rig = this.rigsById.get(machineId);
    if (!rig || !rig.playfieldRoot.visible) return null;

    const width = this.container.clientWidth || this.renderer.domElement.clientWidth;
    const height = this.container.clientHeight || this.renderer.domElement.clientHeight;
    if (width <= 0 || height <= 0) return null;

    this.tmpProjectVec.set(playfieldX, playfieldHeight + 0.045, playfieldY);
    rig.playfieldRoot.localToWorld(this.tmpProjectVec);
    this.tmpProjectVec.project(this.camera);

    if (
      !Number.isFinite(this.tmpProjectVec.x) ||
      !Number.isFinite(this.tmpProjectVec.y) ||
      this.tmpProjectVec.z < -1 ||
      this.tmpProjectVec.z > 1
    ) {
      return null;
    }

    out.x = (this.tmpProjectVec.x * 0.5 + 0.5) * width;
    out.y = (-this.tmpProjectVec.y * 0.5 + 0.5) * height;
    return out;
  }

  public syncAndRender(hub: ArcadeHubSnapshot, dt: number): void {
    if (this.disposed || this.rigs.length === 0) return;
    this.clockSec += dt;

    const prevCameraMode = this.currentCameraMode;
    this.lastHubSnapshot = hub;
    this.currentCameraMode = hub.cameraMode;
    this.activeMachineId = hub.activeMachineId;
    this.focusedMachineId = hub.focusedMachineId;

    if (hub.cameraMode === 'ARCADE') {
      const focusRig = this.rigsById.get(hub.focusedMachineId);
      if (
        hub.focusedMachineId !== this.lastHydratedFocusId ||
        (focusRig && focusRig.getTier() === 'SHELL')
      ) {
        this.lastHydratedFocusId = hub.focusedMachineId;
        void this.requestRigHydration(hub.focusedMachineId, hub);
      }
    } else {
      const activeRig = this.rigsById.get(hub.activeMachineId);
      if (
        hub.activeMachineId !== this.lastHydratedActiveId ||
        (activeRig && activeRig.getTier() === 'SHELL')
      ) {
        this.lastHydratedActiveId = hub.activeMachineId;
        void this.requestRigHydration(hub.activeMachineId, hub);
      }
    }

    let shouldCheckEviction = prevCameraMode !== hub.cameraMode;
    for (let i = 0; i < this.manifests.length; i++) {
      const id = this.manifests[i].id;
      const payload = hub.machines[id];
      if (!payload) continue;
      const nextState = payload.game.machineState;
      const prevState = this.lastKnownMachineState.get(id);
      if (
        prevState !== undefined &&
        prevState !== 'IDLE' &&
        nextState === 'IDLE' &&
        !payload.game.awaitingNameEntry
      ) {
        shouldCheckEviction = true;
      }
      this.lastKnownMachineState.set(id, nextState);
    }
    if (shouldCheckEviction) {
      this.evictColdRigsIfNeeded(hub);
    }

    this.updateCamera(dt);
    this.syncCabinetTransforms(dt);

    // Smoothly dim background arcade room & ceiling neon cove strips during Play View transition
    // without dimming cabinet coin-slots or translites
    const playBlend = easeInOutCubic(this.transitionProgress);
    getSharedRoomToonMaterial().color.setScalar(1.0 - 0.74 * playBlend);
    getSharedRoomNeonMaterial().color.setScalar(1.0 - 0.7 * playBlend);

    // Smoothly fade glowing floor selection outlines to 0 before hiding at playBlend > 0.25
    const showFloorOutlines = playBlend <= 0.25;
    const borderFade = showFloorOutlines ? 1.0 - playBlend / 0.25 : 0;
    if (showFloorOutlines) {
      getSharedRoomBorderMaterial().color.setScalar(borderFade);
    }

    // Frustum-safe visibility + smooth peripheral bay parting across all 1..8+ bays
    this.projScreenMatrix.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
    this.frustum.setFromProjectionMatrix(this.projScreenMatrix);

    const inTransition =
      (this.currentCameraMode === 'PLAY' && this.transitionProgress < 1) ||
      (this.currentCameraMode === 'ARCADE' && this.transitionProgress > 0);
    const activeManifest = this.getManifest(this.activeMachineId);
    const activeWorldX = activeManifest.worldX;
    const isLockedUprightPlay =
      this.currentCameraMode === 'PLAY' &&
      !inTransition &&
      getManifestPlayCameraProfile(activeManifest) === 'upright-crt';
    const neighborSpread = 0.58 * playBlend;

    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      const rig = this.rigs[i];
      const isActive = m.id === this.activeMachineId;
      const dir = Math.sign(m.worldX - activeWorldX || -1);
      const x = playBlend > 0 && !isActive ? m.worldX + dir * neighborSpread : m.worldX;
      rig.bayRoot.position.x = x;

      const bayBounds = this.bayBoundsById.get(m.id)!;
      bayBounds.min.x = x - 0.5;
      bayBounds.max.x = x + 0.5;
      const pfBounds = this.playfieldBoundsById.get(m.id)!;
      pfBounds.min.x = x - 0.36;
      pfBounds.max.x = x + 0.36;

      const isFocusedInArcade =
        this.currentCameraMode === 'ARCADE' && m.id === this.focusedMachineId;
      const isActiveInPlay = this.currentCameraMode === 'PLAY' && isActive;

      const showBay = isLockedUprightPlay
        ? isActiveInPlay
        : isActiveInPlay ||
          isFocusedInArcade ||
          (inTransition && Math.abs(m.worldX - activeWorldX) <= BAY_SPACING * 1.5) ||
          this.frustum.intersectsBox(bayBounds);

      const border = this.bayFocusBorders.get(m.id);
      if (border) {
        border.position.x = x;
        const isVisibleBorder = showFloorOutlines && showBay;
        border.visible = isVisibleBorder;
        if (isVisibleBorder && border.material instanceof THREE.MeshBasicMaterial) {
          const baseHex = (border.userData.baseColorHex as number | undefined) ?? 0x38bdf8;
          const focusIntensity = (m.id === this.focusedMachineId ? 1.0 : 0.28) * borderFade;
          border.material.color.setHex(baseHex).multiplyScalar(focusIntensity);
        }
      }

      const showPlayfield =
        isActiveInPlay ||
        isFocusedInArcade ||
        (showBay &&
          (this.currentCameraMode === 'ARCADE' ||
            inTransition ||
            this.frustum.intersectsBox(pfBounds)));

      rig.bayRoot.visible = showBay;
      rig.proxyHitbox.visible =
        this.currentCameraMode === 'PLAY' && this.transitionProgress >= 1 ? showBay : true;
      rig.playfieldRoot.visible = showPlayfield;

      const payload = hub.machines[m.id];
      const plungerOffset =
        payload && payload.kind !== 'arcade_crt' ? payload.physics.plungerOffset : 0;
      const ballsInTray =
        payload && payload.kind !== 'arcade_crt' ? payload.game.ballsInTray : 3;

      rig.syncFrame(hub, dt, this.clockSec, plungerOffset, ballsInTray);
      if (payload && payload.kind !== 'arcade_crt' && rig.getTier() === 'FULL') {
        const lampBatch = rig.getLampBatch();
        if (lampBatch) {
          lampBatch.updateFromBuffer(payload.updateLamps(this.clockSec));
        }
      }
    }

    this.updateShadowFrustumForView();

    const polledGpuMs = this.gpuTimer.poll();
    const t1 = performance.now();

    // Direct hardware MSAA render wrapped in non-blocking WebGL2 GPU timer query
    const beganQuery = this.gpuTimer.begin();
    try {
      this.renderer.render(this.scene, this.camera);
    } finally {
      if (beganQuery) {
        this.gpuTimer.end();
      }
    }
    const cpuRenderMs = performance.now() - t1;
    this.lastCpuRenderMs = cpuRenderMs;

    const isDocumentHidden =
      typeof document !== 'undefined' && Boolean((document as { hidden?: boolean }).hidden);
    if (isDocumentHidden) {
      this.resetAdaptiveDprWindows(2.5);
      return;
    }

    // Advance boot/hydration/visibility cooldown without letting a single hitch frame swallow the 2.5s guard
    if (dt > 0 && this.perfCooldownSec > 0) {
      this.perfCooldownSec = Math.max(0, this.perfCooldownSec - Math.min(dt, 0.06));
    }

    const focusTargetX = this.getManifest(this.focusedMachineId).worldX;
    const isCameraTransitioning =
      inTransition || Math.abs(focusTargetX - this.smoothedFocusX) > 0.015;

    // Smart asynchronous GPU render-time adaptive DPR guard:
    // - Uses true WebGL2 EXT_disjoint_timer_query_webgl2 rasterization ms (falling back to CPU t2 - t1 if unsupported)
    // - Ignores windows within 2.5s of boot/hydration/visibilitychange, camera transitions, and OS/tab hitches (dt > 0.06s)
    // - Never auto-downscales in 'crisp'
    // - In 'balanced', steps down (2.0 -> 1.5 -> floor 1.35) only after 6 consecutive clean 0.5s windows > 12.5ms,
    //   and steps back up to 2.0 after 8 consecutive clean 0.5s windows < 5.0ms
    if (dt > 0 && dt <= 0.06) {
      if (this.perfCooldownSec > 0 || isCameraTransitioning) {
        this.resetAdaptiveDprWindows();
      } else {
        const sampleMs = this.gpuTimer.isSupported ? polledGpuMs : cpuRenderMs;
        this.dprCleanElapsed += dt;
        if (sampleMs !== null) {
          this.dprCleanFrames += 1;
          this.dprCleanRenderMsAccum += sampleMs;
        }

        if (this.dprCleanElapsed >= 0.5 && this.dprCleanFrames > 0) {
          const avgRenderMs = this.dprCleanRenderMsAccum / this.dprCleanFrames;
          this.dprCleanFrames = 0;
          this.dprCleanElapsed = 0;
          this.dprCleanRenderMsAccum = 0;

          if (this.qualityPreset === 'balanced') {
            const balancedCap = ArcadeScene.capForPreset('balanced');
            if (avgRenderMs > 12.5 && this.adaptivePixelRatioCap > 1.35) {
              this.highRenderWindows += 1;
              this.lowRenderWindows = 0;
              if (this.highRenderWindows >= 6) {
                this.adaptivePixelRatioCap =
                  this.adaptivePixelRatioCap > 1.5 ? 1.5 : 1.35;
                this.highRenderWindows = 0;
                this.handleResize();
              }
            } else if (
              avgRenderMs < 5.0 &&
              this.adaptivePixelRatioCap < balancedCap
            ) {
              this.lowRenderWindows += 1;
              this.highRenderWindows = 0;
              if (this.lowRenderWindows >= 8) {
                this.adaptivePixelRatioCap = balancedCap;
                this.lowRenderWindows = 0;
                this.handleResize();
              }
            } else {
              this.highRenderWindows = 0;
              this.lowRenderWindows = 0;
            }
          } else {
            this.highRenderWindows = 0;
            this.lowRenderWindows = 0;
          }
        }
      }
    }
  }

  private updateCamera(dt: number): void {
    const targetProgress = this.currentCameraMode === 'PLAY' ? 1 : 0;
    const step = dt / this.transitionDurationSec;
    if (this.transitionProgress < targetProgress) {
      this.transitionProgress = Math.min(targetProgress, this.transitionProgress + step);
    } else if (this.transitionProgress > targetProgress) {
      this.transitionProgress = Math.max(targetProgress, this.transitionProgress - step);
    }

    const targetFocusX = this.getManifest(this.focusedMachineId).worldX;
    this.smoothedFocusX += (targetFocusX - this.smoothedFocusX) * Math.min(1, dt * 6.5);

    const activeManifest = this.getManifest(this.activeMachineId);
    const activeWorldX = activeManifest.worldX;
    const activeRig = this.rigsById.get(this.activeMachineId);
    const isUprightPlay =
      activeRig?.kind === 'arcade-crt' ||
      getManifestPlayCameraProfile(activeManifest) === 'upright-crt';
    const crtFrame = activeRig?.crtCameraFrame ?? DEFAULT_UPRIGHT_CRT_FRAME;

    const arcadePose = writeArcadePose(this.smoothedFocusX, this.scratchArcadePose);
    const playPose = isUprightPlay
      ? writeUprightPlayPose(activeWorldX, crtFrame, this.scratchPlayPose)
      : writePlayPose(activeWorldX, this.scratchPlayPose);

    const aspect = Math.max(0.36, this.camera.aspect);
    const t = easeInOutCubic(this.transitionProgress);

    // HUD-aware safe-rect solver for pinball PLAY framing (guarantees zero top/bottom/side cutoff
    // across iPad Safari landscape, phones, split-screen, and desktop viewports in ULTRA/HD/ECO!)
    if (!isUprightPlay) {
      const vw = Math.max(1, this.container.clientWidth || this.renderer.domElement.clientWidth || 1);
      const vh = Math.max(1, this.container.clientHeight || this.renderer.domElement.clientHeight || 1);
      const measuredRect = this.measureHudSafeRect?.(vw, vh) ?? null;
      const safeRect: PlayfieldSafeRect = measuredRect ?? {
        viewportWidth: vw,
        viewportHeight: vh,
        left: 8,
        right: vw - 8,
        top: 12,
        bottom: vh - 12,
      };
      const basePlayPose =
        aspect <= 1.0
          ? writePortraitPlayPose(activeWorldX, aspect, this.scratchPortraitPlayPose)
          : writePlayPose(activeWorldX, this.scratchPlayPose);
      const solveKey = `${activeWorldX.toFixed(2)}|${Math.round(safeRect.viewportWidth)}x${Math.round(safeRect.viewportHeight)}|${Math.round(safeRect.left)},${Math.round(safeRect.right)},${Math.round(safeRect.top)},${Math.round(safeRect.bottom)}|${basePlayPose.fov}`;
      if (solveKey !== this.cachedSafeSolveKey) {
        this.cachedSafeSolveKey = solveKey;
        solvePlayfieldSafeCameraFraming(
          activeWorldX,
          safeRect,
          basePlayPose,
          this.scratchSolvedPlayPose,
        );
      }

      if (aspect >= 1.25) {
        const rayPullbackScale = aspect < 1.56 ? Math.max(1, 1.56 / aspect) : 1;
        this.tmpVecA
          .copy(arcadePose.position)
          .sub(arcadePose.lookAt)
          .multiplyScalar(rayPullbackScale)
          .add(arcadePose.lookAt);

        this.camera.position.lerpVectors(this.tmpVecA, this.scratchSolvedPlayPose.position, t);
        this.currentLookAt.lerpVectors(arcadePose.lookAt, this.scratchSolvedPlayPose.lookAt, t);
        const nextFov = THREE.MathUtils.lerp(arcadePose.fov, this.scratchSolvedPlayPose.fov, t);
        if (Math.abs(this.camera.fov - nextFov) > 1e-4) {
          this.camera.fov = nextFov;
          this.camera.updateProjectionMatrix();
        }
      } else {
        const portraitWeight = smoothstep01((1.25 - aspect) / 0.2);
        const pArcade = writePortraitArcadePose(
          this.smoothedFocusX,
          aspect,
          this.scratchPortraitArcadePose,
        );
        const desktopPullback = Math.max(1, 1.56 / Math.max(1.05, aspect));
        this.tmpVecA
          .copy(arcadePose.position)
          .sub(arcadePose.lookAt)
          .multiplyScalar(desktopPullback)
          .add(arcadePose.lookAt)
          .lerp(pArcade.position, portraitWeight);
        const arcadeLookX = THREE.MathUtils.lerp(arcadePose.lookAt.x, pArcade.lookAt.x, portraitWeight);
        const arcadeLookY = THREE.MathUtils.lerp(arcadePose.lookAt.y, pArcade.lookAt.y, portraitWeight);
        const arcadeLookZ = THREE.MathUtils.lerp(arcadePose.lookAt.z, pArcade.lookAt.z, portraitWeight);
        const blendedArcadeFov = THREE.MathUtils.lerp(arcadePose.fov, pArcade.fov, portraitWeight);

        this.camera.position.lerpVectors(this.tmpVecA, this.scratchSolvedPlayPose.position, t);
        this.currentLookAt.set(
          THREE.MathUtils.lerp(arcadeLookX, this.scratchSolvedPlayPose.lookAt.x, t),
          THREE.MathUtils.lerp(arcadeLookY, this.scratchSolvedPlayPose.lookAt.y, t),
          THREE.MathUtils.lerp(arcadeLookZ, this.scratchSolvedPlayPose.lookAt.z, t),
        );
        const nextFov = THREE.MathUtils.lerp(blendedArcadeFov, this.scratchSolvedPlayPose.fov, t);
        if (Math.abs(this.camera.fov - nextFov) > 1e-4) {
          this.camera.fov = nextFov;
          this.camera.updateProjectionMatrix();
        }
      }
    } else if (aspect >= 1.25) {
      // Desktop / wide landscape upright CRT camera path
      const rayPullbackScale = aspect < 1.56 ? Math.max(1, 1.56 / aspect) : 1;

      this.tmpVecA
        .copy(arcadePose.position)
        .sub(arcadePose.lookAt)
        .multiplyScalar(rayPullbackScale)
        .add(arcadePose.lookAt);

      this.tmpVecB
        .copy(playPose.position)
        .sub(playPose.lookAt)
        .multiplyScalar(rayPullbackScale)
        .add(playPose.lookAt);

      this.camera.position.lerpVectors(this.tmpVecA, this.tmpVecB, t);
      this.currentLookAt.lerpVectors(arcadePose.lookAt, playPose.lookAt, t);
      const nextFov = THREE.MathUtils.lerp(arcadePose.fov, playPose.fov, t);
      if (Math.abs(this.camera.fov - nextFov) > 1e-4) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    } else {
      // Responsive portrait phone & tablet framing for upright CRT cabinets
      const portraitWeight = smoothstep01((1.25 - aspect) / 0.2);
      const pArcade = writePortraitArcadePose(
        this.smoothedFocusX,
        aspect,
        this.scratchPortraitArcadePose,
      );
      const pPlay = writePortraitUprightPlayPose(
        activeWorldX,
        aspect,
        crtFrame,
        this.scratchPortraitPlayPose,
      );

      const desktopPullback = Math.max(1, 1.56 / Math.max(1.05, aspect));
      this.tmpVecA
        .copy(arcadePose.position)
        .sub(arcadePose.lookAt)
        .multiplyScalar(desktopPullback)
        .add(arcadePose.lookAt)
        .lerp(pArcade.position, portraitWeight);

      this.tmpVecB
        .copy(playPose.position)
        .sub(playPose.lookAt)
        .multiplyScalar(desktopPullback)
        .add(playPose.lookAt)
        .lerp(pPlay.position, portraitWeight);

      const arcadeLookX = THREE.MathUtils.lerp(arcadePose.lookAt.x, pArcade.lookAt.x, portraitWeight);
      const arcadeLookY = THREE.MathUtils.lerp(arcadePose.lookAt.y, pArcade.lookAt.y, portraitWeight);
      const arcadeLookZ = THREE.MathUtils.lerp(arcadePose.lookAt.z, pArcade.lookAt.z, portraitWeight);
      const playLookX = THREE.MathUtils.lerp(playPose.lookAt.x, pPlay.lookAt.x, portraitWeight);
      const playLookY = THREE.MathUtils.lerp(playPose.lookAt.y, pPlay.lookAt.y, portraitWeight);
      const playLookZ = THREE.MathUtils.lerp(playPose.lookAt.z, pPlay.lookAt.z, portraitWeight);

      this.camera.position.lerpVectors(this.tmpVecA, this.tmpVecB, t);
      this.currentLookAt.set(
        THREE.MathUtils.lerp(arcadeLookX, playLookX, t),
        THREE.MathUtils.lerp(arcadeLookY, playLookY, t),
        THREE.MathUtils.lerp(arcadeLookZ, playLookZ, t),
      );

      const blendedArcadeFov = THREE.MathUtils.lerp(arcadePose.fov, pArcade.fov, portraitWeight);
      const blendedPlayFov = THREE.MathUtils.lerp(playPose.fov, pPlay.fov, portraitWeight);
      const nextFov = THREE.MathUtils.lerp(blendedArcadeFov, blendedPlayFov, t);
      if (Math.abs(this.camera.fov - nextFov) > 1e-4) {
        this.camera.fov = nextFov;
        this.camera.updateProjectionMatrix();
      }
    }

    if (this.nudgeShakeTimerSec > 0) {
      this.nudgeShakeTimerSec = Math.max(0, this.nudgeShakeTimerSec - dt);
      const decay = this.nudgeShakeTimerSec / 0.22;
      const osc = Math.sin(decay * Math.PI * 3.0) * decay;
      this.camera.position.x += this.nudgeShakeX * osc;
      this.camera.position.z += this.nudgeShakeZ * osc;
      this.currentLookAt.x += this.nudgeShakeX * osc * 0.65;
      this.currentLookAt.z += this.nudgeShakeZ * osc * 0.65;
    }

    this.camera.lookAt(this.currentLookAt);
    this.camera.updateMatrixWorld();
  }

  private syncCabinetTransforms(dt: number): void {
    const step = dt / CABINET_HINGE_DURATION_SEC;
    const isPlay = this.currentCameraMode === 'PLAY';
    for (let i = 0; i < this.manifests.length; i++) {
      const m = this.manifests[i];
      const rig = this.rigs[i];
      const target = isPlay && m.id === this.activeMachineId ? 1 : 0;
      let fold = this.foldProgressById.get(m.id) ?? 0;
      if (fold < target) {
        fold = Math.min(target, fold + step);
      } else if (fold > target) {
        fold = Math.max(target, fold - step);
      }
      this.foldProgressById.set(m.id, fold);
      this.applyBackboxHinge(rig, easeInOutCubic(fold));
    }
  }

  private applyBackboxHinge(
    rig: {
      backboxRoot: THREE.Object3D | null;
      backboxRestY: number;
      backboxRestZ: number;
      backboxRestRotX: number;
    },
    fold: number,
  ): void {
    if (rig.backboxRoot) {
      const theta = BACKBOX_FOLD_RAD * fold;
      const dy = rig.backboxRestY - BACKBOX_HINGE_Y;
      const dz = rig.backboxRestZ - BACKBOX_HINGE_Z;
      rig.backboxRoot.position.y = BACKBOX_HINGE_Y + dy * Math.cos(theta) - dz * Math.sin(theta);
      rig.backboxRoot.position.z = BACKBOX_HINGE_Z + dy * Math.sin(theta) + dz * Math.cos(theta);
      rig.backboxRoot.rotation.x = rig.backboxRestRotX + theta;
    }
  }

  private raycastMachine(e: PointerEvent): MachineId | null {
    if (this.disposed || this.bayHitboxes.length === 0) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    return this.raycastMachineAtNdc(ndcX, ndcY);
  }

  private raycastActivePlayInteraction(e: PointerEvent): PlayRigInteractionHit | null {
    if (this.disposed) return null;
    const rig = this.rigsById.get(this.activeMachineId);
    if (!rig?.pickPlayInteraction) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    this.pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    return rig.pickPlayInteraction(this.raycaster);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.disposed) return;
    if (!this.canClickMachine()) {
      if (this.currentCameraMode === 'PLAY' && this.canInteractPlayRig?.()) {
        const now = performance.now();
        if (now - this.lastPointerMoveMs < 45) return;
        this.lastPointerMoveMs = now;
        const hit = this.raycastActivePlayInteraction(e);
        this.renderer.domElement.style.cursor = hit ? 'pointer' : 'default';
        return;
      }
      this.renderer.domElement.style.cursor = 'default';
      return;
    }
    if (this.currentCameraMode === 'PLAY') {
      this.renderer.domElement.style.cursor = 'pointer';
      return;
    }
    const now = performance.now();
    if (now - this.lastPointerMoveMs < 50) return;
    this.lastPointerMoveMs = now;
    const over = this.raycastMachine(e);
    this.renderer.domElement.style.cursor = over ? 'pointer' : 'default';
  }

  private handlePointerDown(e: PointerEvent): void {
    if (this.disposed || (e.pointerType !== 'touch' && e.button !== 0)) return;
    if (!this.canClickMachine()) {
      if (
        this.currentCameraMode === 'PLAY' &&
        this.canInteractPlayRig?.() &&
        this.onPlayRigInteraction
      ) {
        const hit = this.raycastActivePlayInteraction(e);
        if (hit) {
          this.onPlayRigInteraction(this.activeMachineId, hit);
        }
      }
      return;
    }
    // Inside Play View (e.g. Galaga / Video Poker INSERT COIN / PAUSED / GAME OVER or Pinball GAME OVER),
    // there is no horizontal Lobby swipe — touching anywhere below the top bar starts/resumes
    // immediately on pointerdown so even a tap-into-drag motion never drops!
    if (this.currentCameraMode === 'PLAY') {
      if (this.activeMachineId) {
        this.onSelectMachine(this.activeMachineId);
      }
      return;
    }
    const hitId = this.raycastMachine(e);
    if (e.pointerType === 'touch') {
      // Wait for pointerup in Arcade Lobby so horizontal browsing swipes never accidentally enter a cabinet
      this.pendingTouchTapId = e.pointerId;
      this.pendingTouchTapX = e.clientX;
      this.pendingTouchTapY = e.clientY;
      this.pendingTouchTapHitId = hitId;
      return;
    }
    if (hitId) {
      this.onSelectMachine(hitId);
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.disposed || this.pendingTouchTapId !== e.pointerId) return;
    const hitId = this.pendingTouchTapHitId;
    const dx = e.clientX - this.pendingTouchTapX;
    const dy = e.clientY - this.pendingTouchTapY;
    this.pendingTouchTapId = null;
    this.pendingTouchTapHitId = null;
    if (hitId && Math.hypot(dx, dy) < 18 && this.canClickMachine()) {
      this.onSelectMachine(hitId);
    }
  }

  private handlePointerCancel(e: PointerEvent): void {
    if (this.pendingTouchTapId === e.pointerId) {
      this.pendingTouchTapId = null;
      this.pendingTouchTapHitId = null;
    }
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.cachedSafeSolveKey = '';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.computeEffectivePixelRatio());
    this.renderer.setSize(w, h);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    window.removeEventListener('resize', this.onResizeBound);
    window.removeEventListener('orientationchange', this.onResizeBound);
    if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this.onResizeBound);
      window.visualViewport.removeEventListener('scroll', this.onResizeBound);
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this.onVisibilityChangeBound);
    }
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
    this.renderer.domElement.removeEventListener('pointermove', this.onPointerMoveBound);
    this.renderer.domElement.removeEventListener('pointerup', this.onPointerUpBound);
    this.renderer.domElement.removeEventListener('pointercancel', this.onPointerCancelBound);

    for (let i = 0; i < this.rigs.length; i++) {
      this.rigs[i].dispose();
    }
    this.roomRig?.dispose();

    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();

    this.scene.traverse((obj) => {
      const meshLike = obj as THREE.Mesh;
      if (meshLike.geometry instanceof THREE.BufferGeometry) {
        geometries.add(meshLike.geometry);
      }
      const rawMat = meshLike.material;
      if (rawMat) {
        const matList = Array.isArray(rawMat) ? rawMat : [rawMat];
        for (const mat of matList) {
          if (mat instanceof THREE.Material) {
            materials.add(mat);
            const matRecord = mat as unknown as Record<string, unknown>;
            for (const slot of MATERIAL_TEXTURE_SLOTS) {
              const tex = matRecord[slot];
              if (tex instanceof THREE.Texture) {
                textures.add(tex);
              }
            }
          }
        }
      }
    });

    if (this.scene.environment instanceof THREE.Texture) {
      textures.add(this.scene.environment);
    }

    for (const geo of geometries) {
      geo.dispose();
    }
    for (const mat of materials) {
      mat.dispose();
    }
    for (const tex of textures) {
      tex.dispose();
    }

    disposeArcadeMaterialKit();
    disposeSharedProceduralTextures();
    this.keyLight?.shadow.map?.dispose();
    this.keyLight = null;

    this.scene.environment = null;
    this.scene.background = null;
    this.scene.clear();
    this.roomRig = null;
    this.rigs = [];
    this.rigsById.clear();
    this.bayFocusBorders.clear();
    this.bayHitboxes = [];
    this.lastHubSnapshot = null;

    this.gpuTimer.dispose();
    this.renderer.dispose();
    try {
      this.renderer.forceContextLoss();
    } catch {
      // Ignore if context is already lost or unsupported in mock environments
    }
    this.renderer.domElement.remove();
  }
}
