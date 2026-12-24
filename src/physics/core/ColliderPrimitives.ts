import RAPIER from '@dimforge/rapier2d-compat';
import type { PinballPhysicsPreset, SurfaceMaterialConfig } from '../physicsPreset';
import type { Vec2 } from './SplineTransport';

export interface BallBaseMaterialScale {
  restitution: number;
  friction: number;
}

/**
 * Standard multiball steel-on-steel dynamic ball base coefficients.
 * Static surface colliders divide their target restitution/friction by these values
 * under `CoefficientCombineRule.Multiply` so ball-vs-wall feel matches single-ball 100%,
 * while ball-vs-ball impacts use realistic polished steel (`0.94^2 = 0.8836` restitution,
 * `0.15^2 = 0.0225` friction).
 */
export const MULTIBALL_STEEL_BALL_SCALE: Readonly<BallBaseMaterialScale> = {
  restitution: 0.94,
  friction: 0.15,
};

export interface RapidKickerChainState {
  lastHitTimeSec: number;
  chainCount: number;
}

export interface RapidKickerDecayConfig {
  impulseVariance: number;
  rapidDecayWindowSec: number;
  rapidDecayFactor: number;
  rapidDecayFloor: number;
}

export interface RubberPostSpec {
  x: number;
  y: number;
  radius: number;
}

export interface SideCheekSpec {
  vertices: readonly Vec2[];
  restitution?: number;
  friction?: number;
}

export interface LaneDividerSpec {
  x: number;
  yTop: number;
  yBottom: number;
  radius: number;
}

export interface PopBumperSpec {
  x: number;
  y: number;
  radius: number;
}

export interface TargetCuboidSpec {
  x: number;
  y: number;
  width: number;
  thickness: number;
  angle: number;
}

export interface SplitSlingshotColliders {
  bodyCollider: RAPIER.Collider | null;
  kickerCollider: RAPIER.Collider;
}

/**
 * Pack Rapier 32-bit collision group bitmask (upper 16 bits = membership, lower 16 bits = filter).
 */
export function makeCollisionGroups(membership: number, filter: number): number {
  return ((membership & 0xffff) << 16) | (filter & 0xffff);
}

/**
 * Apply explicit surface restitution & friction using `CoefficientCombineRule.Multiply`.
 * When `ballBaseScale` is omitted, `mat.restitution` and `mat.friction` are assigned directly
 * (exact match for balls with base restitution = 1.0, friction = 1.0).
 * When `ballBaseScale` is provided (e.g. multiball tables), static surface coefficients are divided
 * by `ballBaseScale` so `ball * surface` still yields exact `mat` properties.
 */
export function applySurfaceMaterial(
  desc: RAPIER.ColliderDesc,
  mat: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.ColliderDesc {
  const restitution = ballBaseScale ? mat.restitution / ballBaseScale.restitution : mat.restitution;
  const friction = ballBaseScale ? mat.friction / ballBaseScale.friction : mat.friction;
  return desc
    .setRestitution(restitution)
    .setFriction(friction)
    .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
    .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply);
}

/**
 * Build a smooth, gap-free polyline wall from overlapping capsule colliders.
 * Capsule end-caps prevent vertex-snagging and phantom edge impulses at segment joints.
 */
export function addCapsuleSegmentChain(
  world: RAPIER.World,
  points: readonly Vec2[],
  radius: number,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): void {
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;

    const midX = (a.x + b.x) * 0.5;
    const midY = (a.y + b.y) * 0.5;
    const angle = Math.atan2(dy, dx);

    const desc = applySurfaceMaterial(
      RAPIER.ColliderDesc.capsule(len * 0.5, radius)
        .setTranslation(midX, midY)
        .setRotation(angle - Math.PI * 0.5)
        .setCollisionGroups(groups),
      material,
      ballBaseScale,
    );
    world.createCollider(desc);
  }
}

/**
 * Mulberry32 deterministic 32-bit PRNG returning uniform floats in `[0, 1)`.
 */
export function createSeededMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Sample a symmetric bounded angular perturbation `+/-[minDeg..maxDeg]` in radians
 * to prevent infinite mirror loops between parallel bumpers or slingshots.
 */
export function sampleBoundedDeflectionRad(
  rng: () => number,
  minDeg: number,
  maxDeg: number,
): number {
  const minRad = (minDeg * Math.PI) / 180;
  const maxRad = (maxDeg * Math.PI) / 180;
  const mag = minRad + rng() * (maxRad - minRad);
  return rng() < 0.5 ? -mag : mag;
}

/**
 * Compute bounded impulse variance combined with rapid-consecutive-hit decay
 * so tight bumper/slingshot clusters stay punchy without runaway energy gain.
 */
export function computeRapidKickerMultiplier(
  rng: () => number,
  simTimeSec: number,
  chainState: RapidKickerChainState,
  cfg: RapidKickerDecayConfig,
): number {
  const dtSinceLast = simTimeSec - chainState.lastHitTimeSec;
  if (dtSinceLast < cfg.rapidDecayWindowSec) {
    chainState.chainCount = Math.min(8, chainState.chainCount + 1);
  } else {
    chainState.chainCount = 0;
  }
  chainState.lastHitTimeSec = simTimeSec;

  const variance = 1 + (rng() * 2 - 1) * cfg.impulseVariance;
  const rapidDecay = Math.max(
    cfg.rapidDecayFloor,
    Math.pow(cfg.rapidDecayFactor, chainState.chainCount),
  );
  return variance * rapidDecay;
}

/**
 * Create a fixed round rubber post (or retractable center drain post when `activeCollisionEvents` is true).
 */
export function createRubberPostCollider(
  world: RAPIER.World,
  post: RubberPostSpec,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
  activeCollisionEvents = false,
): RAPIER.Collider {
  const raw = RAPIER.ColliderDesc.ball(post.radius)
    .setTranslation(post.x, post.y)
    .setCollisionGroups(groups);
  if (activeCollisionEvents) {
    raw.setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  }
  return world.createCollider(applySurfaceMaterial(raw, material, ballBaseScale));
}

/**
 * Create a static convex-hull rubberized side cheek / backing island collider.
 */
export function createSideCheekCollider(
  world: RAPIER.World,
  cheek: SideCheekSpec,
  groups: number,
  baseMaterial: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.Collider | null {
  const flat = new Float32Array(cheek.vertices.length * 2);
  for (let i = 0; i < cheek.vertices.length; i++) {
    flat[i * 2] = cheek.vertices[i].x;
    flat[i * 2 + 1] = cheek.vertices[i].y;
  }
  const desc = RAPIER.ColliderDesc.convexHull(flat);
  if (!desc) return null;
  applySurfaceMaterial(
    desc.setCollisionGroups(groups),
    {
      restitution: cheek.restitution ?? baseMaterial.restitution,
      friction: cheek.friction ?? baseMaterial.friction,
    },
    ballBaseScale,
  );
  return world.createCollider(desc);
}

/**
 * Create a vertical capsule rollover lane divider.
 */
export function createLaneDividerCollider(
  world: RAPIER.World,
  div: LaneDividerSpec,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.Collider {
  const midY = (div.yTop + div.yBottom) * 0.5;
  const halfLen = Math.abs(div.yBottom - div.yTop) * 0.5;
  const desc = applySurfaceMaterial(
    RAPIER.ColliderDesc.capsule(halfLen, div.radius)
      .setTranslation(div.x, midY)
      .setCollisionGroups(groups),
    material,
    ballBaseScale,
  );
  return world.createCollider(desc);
}

/**
 * Create a round mushroom pop/turbo bumper collider with collision events enabled.
 */
export function createPopBumperCollider(
  world: RAPIER.World,
  bumper: PopBumperSpec,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.Collider {
  const desc = applySurfaceMaterial(
    RAPIER.ColliderDesc.ball(bumper.radius)
      .setTranslation(bumper.x, bumper.y)
      .setCollisionGroups(groups)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    material,
    ballBaseScale,
  );
  return world.createCollider(desc);
}

/**
 * Create a single rounded-triangle slingshot/rebounder collider (Space Cadet style,
 * where active face vs passive side is discriminated via normal dot-product on contact).
 */
export function createRoundSlingshotCollider(
  world: RAPIER.World,
  vertices: readonly [Vec2, Vec2, Vec2],
  borderRadius: number,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.Collider | null {
  const verts = new Float32Array([
    vertices[0].x,
    vertices[0].y,
    vertices[1].x,
    vertices[1].y,
    vertices[2].x,
    vertices[2].y,
  ]);
  const desc = RAPIER.ColliderDesc.roundConvexHull(verts, borderRadius);
  if (!desc) return null;
  applySurfaceMaterial(
    desc.setCollisionGroups(groups).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    material,
    ballBaseScale,
  );
  return world.createCollider(desc);
}

/**
 * Create a two-piece triangular slingshot assembly (Data East / Williams style):
 * 1) Passive rubber convex-hull body on outer/bottom edges, and
 * 2) Active kicking capsule proud of the `vertices[0] -> vertices[2]` diagonal face.
 */
export function createSplitSlingshotColliders(
  world: RAPIER.World,
  vertices: readonly [Vec2, Vec2, Vec2],
  kickNormal: Vec2,
  groups: number,
  bodyMaterial: SurfaceMaterialConfig,
  kickerMaterial: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): SplitSlingshotColliders {
  const [vTop, vOuterBot, vInnerBot] = vertices;
  const bodyPts = new Float32Array([
    vTop.x,
    vTop.y,
    vOuterBot.x,
    vOuterBot.y,
    vInnerBot.x,
    vInnerBot.y,
  ]);
  let bodyCollider: RAPIER.Collider | null = null;
  const hull = RAPIER.ColliderDesc.convexHull(bodyPts);
  if (hull) {
    applySurfaceMaterial(hull, bodyMaterial, ballBaseScale).setCollisionGroups(groups);
    bodyCollider = world.createCollider(hull);
  }

  const dx = vInnerBot.x - vTop.x;
  const dy = vInnerBot.y - vTop.y;
  const len = Math.hypot(dx, dy);
  const midX = (vTop.x + vInnerBot.x) * 0.5 + kickNormal.x * 0.0025;
  const midY = (vTop.y + vInnerBot.y) * 0.5 + kickNormal.y * 0.0025;
  const angle = Math.atan2(dy, dx);

  const kickerDesc = applySurfaceMaterial(
    RAPIER.ColliderDesc.capsule(len * 0.45, 0.004)
      .setTranslation(midX, midY)
      .setRotation(angle - Math.PI * 0.5)
      .setCollisionGroups(groups)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    kickerMaterial,
    ballBaseScale,
  );
  const kickerCollider = world.createCollider(kickerDesc);
  return { bodyCollider, kickerCollider };
}

/**
 * Create an oriented cuboid collider for a standup target, drop target, or motorized drop wall.
 */
export function createTargetCuboidCollider(
  world: RAPIER.World,
  target: TargetCuboidSpec,
  groups: number,
  material: SurfaceMaterialConfig,
  ballBaseScale?: BallBaseMaterialScale,
): RAPIER.Collider {
  const desc = applySurfaceMaterial(
    RAPIER.ColliderDesc.cuboid(target.width * 0.5, target.thickness * 0.5)
      .setTranslation(target.x, target.y)
      .setRotation(target.angle)
      .setCollisionGroups(groups)
      .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
    material,
    ballBaseScale,
  );
  return world.createCollider(desc);
}

/**
 * Spawn a dynamic 240 Hz CCD steel pinball rigid body + ball collider.
 */
export function createPinballRigidBody(
  world: RAPIER.World,
  x: number,
  y: number,
  radius: number,
  groups: number,
  preset: Pick<PinballPhysicsPreset, 'gravity' | 'substeps' | 'ball'>,
  ballBaseScale?: BallBaseMaterialScale,
): { body: RAPIER.RigidBody; collider: RAPIER.Collider } {
  const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
    .setTranslation(x, y)
    .setLinearDamping(preset.gravity.rollingLinearDamping)
    .setAngularDamping(preset.gravity.angularDamping)
    .setCcdEnabled(preset.substeps.ccdEnabled);
  const body = world.createRigidBody(bodyDesc);

  const restitution = ballBaseScale ? ballBaseScale.restitution : preset.ball.baseRestitution;
  const friction = ballBaseScale ? ballBaseScale.friction : preset.ball.baseFriction;
  const colDesc = RAPIER.ColliderDesc.ball(radius)
    .setDensity(preset.ball.density)
    .setRestitution(restitution)
    .setFriction(friction)
    .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
    .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
    .setCollisionGroups(groups)
    .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  const collider = world.createCollider(colDesc, body);
  return { body, collider };
}
