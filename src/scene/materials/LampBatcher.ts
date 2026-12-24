import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface LampMeshEntry {
  /** Deterministic index `0 .. lampCount - 1` into the machine's `DataTexture` */
  lampIndex: number;
  /** Target node from GLB (`Mesh` or `Object3D` containing lamp mesh) */
  object: THREE.Object3D;
  /** Optional fallback sRGB hex if mesh lacks material color */
  fallbackColorHex?: number;
  /**
   * Set `true` ONLY for moving kinematic lamp meshes (`DropTarget_*`, `CenterPost_Blocker`, `Museum_DropWall`).
   * When `true`, the mesh is NOT merged into the static lamp `BufferGeometry`—its `Mesh` node & transform
   * hierarchy remain 100% independent while its cloned geometry gets `aLampIndex` + `aBaseColor` stamped
   * and uses the shared `ArcadeLampMaterial` + `DataTexture`!
   */
  isDynamicTransform?: boolean;
}

export interface LightPoolEntry {
  lampIndex: number;
  x: number;
  yHeight: number;
  z: number;
  radius: number;
  baseColorHex: number;
  /** Base opacity multiplier in `[0.12 .. 0.35]` (default `0.24`) */
  weight?: number;
}

export interface BuildLampBatchOptions {
  /** Coordinate root to attach merged static lamp & light-pool meshes (`playfieldRoot`) */
  root: THREE.Object3D;
  /** Total number of lamp slots `N` in `MachineLampSchema.count` */
  lampCount: number;
  lamps: readonly LampMeshEntry[];
  lightPools?: readonly LightPoolEntry[];
  /** Whether the merged static lamp mesh casts into the one-time static shadow map (default `true`) */
  castShadowOnStatic?: boolean;
}

const ARCADE_LAMP_VERTEX_SHADER = /* glsl */ `
attribute float aLampIndex;
attribute vec3 aBaseColor;
attribute vec3 aLensCoord;

varying float vLampIndex;
varying vec3 vBaseColor;
varying vec3 vLensCoord;
varying vec3 vViewNormal;
varying vec3 vViewPosition;
varying float vWorldNormalY;

#include <fog_pars_vertex>

void main() {
  vLampIndex = aLampIndex;
  vBaseColor = aBaseColor;
  vLensCoord = aLensCoord;

  vViewNormal = normalize( normalMatrix * normal );
  vec3 worldNormal = normalize( ( modelMatrix * vec4( normal, 0.0 ) ).xyz );
  vWorldNormalY = worldNormal.y;

  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  vViewPosition = - mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;

  #include <fog_vertex>
}
`;

const ARCADE_LAMP_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uLampTex;
uniform float uLampCount;

varying float vLampIndex;
varying vec3 vBaseColor;
varying vec3 vLensCoord;
varying vec3 vViewNormal;
varying vec3 vViewPosition;
varying float vWorldNormalY;

#include <fog_pars_fragment>

void main() {
  vec4 lamp = texture2D( uLampTex, vec2( ( vLampIndex + 0.5 ) / uLampCount, 0.5 ) );
  float intensity = clamp( lamp.a, 0.06, 1.18 );
  vec3 lampRgb = ( lamp.r + lamp.g + lamp.b > 0.001 ) ? lamp.rgb : vBaseColor;

  vec3 n = normalize( vViewNormal );
  vec3 viewDir = normalize( vViewPosition );
  float hemiDiffuse = clamp( vWorldNormalY * 0.5 + 0.5, 0.0, 1.0 );

  // Normalized center-to-rim distance for circular domes vs rounded-box inserts
  float dRound = length( vLensCoord.xy );
  vec2 q = abs( vLensCoord.xy );
  float dBox = max( q.x, q.y ) * 0.82 + length( max( q - 0.64, 0.0 ) ) * 0.52;
  float d = clamp( mix( dBox, dRound, vLensCoord.z ), 0.0, 1.15 );

  // 1. Crisp Dark Outer Housing Rim / Bezel + subtle inner bevel catchlight
  vec3 bezelCol = mix( vBaseColor * 0.12, vec3( 0.015, 0.020, 0.038 ), 0.85 );
  float bezelMask = smoothstep( 0.83, 0.94, d );
  float innerBevel = smoothstep( 0.75, 0.81, d ) * ( 1.0 - smoothstep( 0.81, 0.87, d ) );
  vec3 bevelCatch = mix( vBaseColor, vec3( 0.90, 0.95, 1.0 ), 0.45 ) * ( 0.14 * innerBevel );

  // 2. Convex Acrylic Dome Normal + Subtle Prismatic Facets
  vec3 domeN = normalize( n + vec3( -vLensCoord.x, -vLensCoord.y * 0.52, -vLensCoord.y * 0.48 ) * 0.52 );
  float facet = 0.94 + 0.06 * cos( d * 20.0 );

  // 3. Rich Unlit Translucent Jewel State + off-center glassy specular highlight
  float centerDepth = max( 0.0, 1.0 - d * d );
  vec3 halfDir = normalize( vec3( 0.36, 0.88, 0.30 ) + viewDir );
  float specDot = smoothstep( 0.905, 0.982, max( 0.0, dot( domeN, halfDir ) ) ) * ( 1.0 - bezelMask );
  vec3 glassSpec = mix( vBaseColor, vec3( 0.94, 0.97, 1.0 ), 0.80 ) * ( 0.22 * specDot );
  vec3 unlitJewel = vBaseColor * facet * ( 0.17 + 0.25 * centerDepth + 0.16 * hemiDiffuse ) + glassSpec + bevelCatch;

  // 4. Lit Backlit Bulb Hotspot Core (Strictly Non-Blinding)
  vec3 radialGlow = lampRgb * intensity * facet * ( 1.04 - 0.42 * min( d * d, 1.15 ) );
  vec3 bulbHotspot = mix( lampRgb, vec3( 1.0, 0.97, 0.88 ), 0.56 )
    * exp( -5.2 * d * d )
    * 0.58
    * smoothstep( 0.28, 1.15, intensity );
  vec3 litJewel = unlitJewel * 0.28 + radialGlow + bulbHotspot;

  float litBlend = smoothstep( 0.14, 0.34, intensity );
  vec3 lensCol = mix( unlitJewel, litJewel, litBlend );
  vec3 col = mix( lensCol, bezelCol + lampRgb * 0.08 * intensity, bezelMask * 0.88 );

  gl_FragColor = vec4( col, 1.0 );

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

const ARCADE_LIGHT_POOL_VERTEX_SHADER = /* glsl */ `
attribute float aLampIndex;
attribute vec3 aBaseColor;
attribute float aPoolWeight;

varying vec2 vUv;
varying float vLampIndex;
varying vec3 vBaseColor;
varying float vPoolWeight;

#include <fog_pars_vertex>

void main() {
  vUv = uv;
  vLampIndex = aLampIndex;
  vBaseColor = aBaseColor;
  vPoolWeight = aPoolWeight;

  vec4 mvPosition = modelViewMatrix * vec4( position, 1.0 );
  gl_Position = projectionMatrix * mvPosition;

  #include <fog_vertex>
}
`;

const ARCADE_LIGHT_POOL_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uLampTex;
uniform float uLampCount;

varying vec2 vUv;
varying float vLampIndex;
varying vec3 vBaseColor;
varying float vPoolWeight;

#include <fog_pars_fragment>

void main() {
  vec4 lamp = texture2D( uLampTex, vec2( ( vLampIndex + 0.5 ) / uLampCount, 0.5 ) );
  float intensity = clamp( lamp.a, 0.06, 1.18 );
  vec3 lampRgb = ( lamp.r + lamp.g + lamp.b > 0.001 ) ? lamp.rgb : vBaseColor;

  float radialFalloff = pow( clamp( 1.0 - length( vUv * 2.0 - 1.0 ), 0.0, 1.0 ), 2.2 );
  float poolAlpha = radialFalloff * clamp( intensity * vPoolWeight, 0.02, 0.38 );

  gl_FragColor = vec4( lampRgb, poolAlpha );

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

export class LampBatch {
  public readonly lampCount: number;
  public readonly dataTexture: THREE.DataTexture;
  public readonly lampMaterial: THREE.ShaderMaterial;
  public readonly poolMaterial: THREE.ShaderMaterial | null;
  public readonly staticLampMesh: THREE.Mesh | null;
  public readonly mergedPoolMesh: THREE.Mesh | null;

  private readonly texBuffer: Float32Array;
  private readonly dynamicGeometries: THREE.BufferGeometry[];
  private disposed = false;

  public constructor(params: {
    lampCount: number;
    texBuffer: Float32Array;
    dataTexture: THREE.DataTexture;
    lampMaterial: THREE.ShaderMaterial;
    poolMaterial: THREE.ShaderMaterial | null;
    staticLampMesh: THREE.Mesh | null;
    mergedPoolMesh: THREE.Mesh | null;
    dynamicGeometries: THREE.BufferGeometry[];
  }) {
    this.lampCount = params.lampCount;
    this.texBuffer = params.texBuffer;
    this.dataTexture = params.dataTexture;
    this.lampMaterial = params.lampMaterial;
    this.poolMaterial = params.poolMaterial;
    this.staticLampMesh = params.staticLampMesh;
    this.mergedPoolMesh = params.mergedPoolMesh;
    this.dynamicGeometries = params.dynamicGeometries;
  }

  /**
   * Copies `rgbaFloatBuffer` (`length >= lampCount * 4`, packed `[r, g, b, clampedIntensity]` in linear RGB
   * + intensity `[0.06 .. 1.15]`) into `this.dataTexture.image.data` with epsilon dirty-checking (`1e-4`),
   * flagging `needsUpdate = true` ONLY when at least one RGBA float changed. Zero heap allocations!
   */
  public updateFromBuffer(rgbaFloatBuffer: Float32Array): void {
    if (this.disposed) return;
    const dst = this.texBuffer;
    const len = Math.min(dst.length, rgbaFloatBuffer.length);
    let dirty = false;
    for (let i = 0; i < len; i++) {
      const v = rgbaFloatBuffer[i];
      if (Math.abs(v - dst[i]) > 1e-4) {
        dst[i] = v;
        dirty = true;
      }
    }
    if (dirty) {
      this.dataTexture.needsUpdate = true;
    }
  }

  /** Disposes `dataTexture`, `lampMaterial`, `poolMaterial`, merged geometries, and cloned dynamic lamp geometries. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.dataTexture.dispose();
    this.lampMaterial.dispose();
    if (this.poolMaterial) {
      this.poolMaterial.dispose();
    }
    if (this.staticLampMesh) {
      this.staticLampMesh.removeFromParent();
      this.staticLampMesh.geometry.dispose();
    }
    if (this.mergedPoolMesh) {
      this.mergedPoolMesh.removeFromParent();
      this.mergedPoolMesh.geometry.dispose();
    }
    for (const geo of this.dynamicGeometries) {
      geo.dispose();
    }
    this.dynamicGeometries.length = 0;
  }
}

/**
 * Resolves only the primary lamp `Mesh` node(s) for a `LampMeshEntry`.
 * When `entryObj` itself is a `THREE.Mesh` (e.g. `CenterPost_Blocker` which has child `CenterPost_ChromeCap`),
 * ONLY `entryObj` is returned so non-lamp child hardware meshes stay intact!
 */
function resolvePrimaryLampMeshes(entryObj: THREE.Object3D): THREE.Mesh[] {
  if (entryObj instanceof THREE.Mesh) {
    return [entryObj];
  }
  let firstMesh: THREE.Mesh | null = null;
  const emissiveMeshes: THREE.Mesh[] = [];
  entryObj.traverse((child) => {
    if (!(child instanceof THREE.Mesh) || !child.visible) return;
    if (!firstMesh) firstMesh = child;
    const mat = Array.isArray(child.material) ? child.material[0] : child.material;
    const em = (mat as { emissive?: THREE.Color } | undefined)?.emissive;
    if (em && em.r + em.g + em.b > 0.001) {
      emissiveMeshes.push(child);
    }
  });
  if (emissiveMeshes.length > 0) return emissiveMeshes;
  return firstMesh ? [firstMesh] : [];
}

function extractLampBaseColor(
  mesh: THREE.Mesh,
  fallbackColorHex: number | undefined,
  out: THREE.Color,
): THREE.Color {
  const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
    | (THREE.Material & { color?: THREE.Color; emissive?: THREE.Color })
    | undefined;
  const col = mat?.color;
  const em = mat?.emissive;

  const colMax = col ? Math.max(col.r, col.g, col.b) : 0;
  const colMin = col ? Math.min(col.r, col.g, col.b) : 0;
  const emMax = em ? Math.max(em.r, em.g, em.b) : 0;

  if (col && colMax > 0.02) {
    if (colMax - colMin < 0.08 && em && emMax > 0.05) {
      const inv = 1.0 / Math.max(emMax, 0.25);
      out.setRGB(Math.min(1, em.r * inv), Math.min(1, em.g * inv), Math.min(1, em.b * inv));
    } else {
      out.copy(col);
    }
    return out;
  }
  if (em && emMax > 0.02) {
    const inv = 1.0 / Math.max(emMax, 0.25);
    out.setRGB(Math.min(1, em.r * inv), Math.min(1, em.g * inv), Math.min(1, em.b * inv));
    return out;
  }
  out.setHex(fallbackColorHex ?? 0x38bdf8);
  return out;
}

function stampLampVertexAttributes(
  geo: THREE.BufferGeometry,
  lampIndex: number,
  baseColor: THREE.Color,
): void {
  const posAttr = geo.getAttribute('position');
  const vertCount = posAttr.count;

  // Compute local bounding box BEFORE root-space merge so rotated inserts & vertical targets align 1:1
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    const px = posAttr.getX(i);
    const py = posAttr.getY(i);
    const pz = posAttr.getZ(i);
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }

  const extX = vertCount > 0 ? maxX - minX : 0;
  const extY = vertCount > 0 ? maxY - minY : 0;
  const extZ = vertCount > 0 ? maxZ - minZ : 0;

  // Pick the 2 widest local extents (flat inserts & bumper caps -> X,Z; vertical targets -> X,Y or Z,Y)
  let axisU = 0;
  let axisV = 2;
  if (extY <= extX && extY <= extZ) {
    axisU = 0;
    axisV = 2;
  } else if (extZ <= extX && extZ <= extY) {
    axisU = 0;
    axisV = 1;
  } else {
    axisU = 2;
    axisV = 1;
  }

  const mins = [minX, minY, minZ];
  const maxs = [maxX, maxY, maxZ];
  const midU = 0.5 * (mins[axisU] + maxs[axisU]);
  const midV = 0.5 * (mins[axisV] + maxs[axisV]);
  const halfU = Math.max(0.0002, 0.5 * (maxs[axisU] - mins[axisU]));
  const halfV = Math.max(0.0002, 0.5 * (maxs[axisV] - mins[axisV]));

  const lensCoordArr = new Float32Array(vertCount * 3);
  let maxCornerRadiusSq = 0;

  for (let i = 0; i < vertCount; i++) {
    const pU =
      axisU === 0 ? posAttr.getX(i) : axisU === 1 ? posAttr.getY(i) : posAttr.getZ(i);
    const pV =
      axisV === 0 ? posAttr.getX(i) : axisV === 1 ? posAttr.getY(i) : posAttr.getZ(i);
    const u = Math.max(-1.0, Math.min(1.0, (pU - midU) / halfU));
    const v = Math.max(-1.0, Math.min(1.0, (pV - midV) / halfV));
    const rSq = u * u + v * v;
    if (rSq > maxCornerRadiusSq) {
      maxCornerRadiusSq = rSq;
    }
    const o = i * 3;
    lensCoordArr[o] = u;
    lensCoordArr[o + 1] = v;
  }

  // Circular disks/cylinders/caps have max(hypot(u, v)) ~ 1.00 (< 1.22), vs ~1.414 for rectangular boxes
  const isRound = vertCount >= 12 && Math.sqrt(maxCornerRadiusSq) < 1.22 ? 1.0 : 0.0;
  for (let i = 0; i < vertCount; i++) {
    lensCoordArr[i * 3 + 2] = isRound;
  }

  const lampIdxArr = new Float32Array(vertCount);
  lampIdxArr.fill(lampIndex);

  const baseColorArr = new Float32Array(vertCount * 3);
  const r = baseColor.r;
  const g = baseColor.g;
  const b = baseColor.b;
  for (let i = 0; i < vertCount; i++) {
    const o = i * 3;
    baseColorArr[o] = r;
    baseColorArr[o + 1] = g;
    baseColorArr[o + 2] = b;
  }

  geo.setAttribute('aLampIndex', new THREE.BufferAttribute(lampIdxArr, 1));
  geo.setAttribute('aBaseColor', new THREE.BufferAttribute(baseColorArr, 3));
  geo.setAttribute('aLensCoord', new THREE.Float32BufferAttribute(lensCoordArr, 3));
}

function ensureIndexedGeometry(geo: THREE.BufferGeometry): void {
  if (geo.index !== null) return;
  const vertCount = geo.getAttribute('position').count;
  const indices =
    vertCount <= 65535 ? new Uint16Array(vertCount) : new Uint32Array(vertCount);
  for (let i = 0; i < vertCount; i++) {
    indices[i] = i;
  }
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
}

function buildMergedLightPoolGeometry(
  lightPools: readonly LightPoolEntry[],
  lampCount: number,
): THREE.BufferGeometry {
  const poolCount = lightPools.length;
  const vertCount = poolCount * 4;
  const indexCount = poolCount * 6;

  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const lampIndices = new Float32Array(vertCount);
  const baseColors = new Float32Array(vertCount * 3);
  const poolWeights = new Float32Array(vertCount);
  const indices =
    vertCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);

  const tmpColor = new THREE.Color();

  for (let i = 0; i < poolCount; i++) {
    const pool = lightPools[i];
    const r = Math.max(0.001, pool.radius);
    const cx = pool.x;
    const cy = pool.yHeight;
    const cz = pool.z;
    const clampedIdx = Math.max(0, Math.min(lampCount - 1, pool.lampIndex | 0));
    const weight = Math.max(0.05, Math.min(0.45, pool.weight ?? 0.24));
    tmpColor.setHex(pool.baseColorHex);

    const vBase = i * 4;
    const pOff = vBase * 3;
    const uvOff = vBase * 2;

    // v0: (-r, -r) -> uv (0, 1)
    positions[pOff] = cx - r;
    positions[pOff + 1] = cy;
    positions[pOff + 2] = cz - r;
    uvs[uvOff] = 0;
    uvs[uvOff + 1] = 1;

    // v1: (+r, -r) -> uv (1, 1)
    positions[pOff + 3] = cx + r;
    positions[pOff + 4] = cy;
    positions[pOff + 5] = cz - r;
    uvs[uvOff + 2] = 1;
    uvs[uvOff + 3] = 1;

    // v2: (-r, +r) -> uv (0, 0)
    positions[pOff + 6] = cx - r;
    positions[pOff + 7] = cy;
    positions[pOff + 8] = cz + r;
    uvs[uvOff + 4] = 0;
    uvs[uvOff + 5] = 0;

    // v3: (+r, +r) -> uv (1, 0)
    positions[pOff + 9] = cx + r;
    positions[pOff + 10] = cy;
    positions[pOff + 11] = cz + r;
    uvs[uvOff + 6] = 1;
    uvs[uvOff + 7] = 0;

    for (let k = 0; k < 4; k++) {
      const nOff = (vBase + k) * 3;
      normals[nOff] = 0;
      normals[nOff + 1] = 1;
      normals[nOff + 2] = 0;

      baseColors[nOff] = tmpColor.r;
      baseColors[nOff + 1] = tmpColor.g;
      baseColors[nOff + 2] = tmpColor.b;

      lampIndices[vBase + k] = clampedIdx;
      poolWeights[vBase + k] = weight;
    }

    // Two CCW triangles facing +Y: (v0, v2, v1) and (v2, v3, v1)
    const iOff = i * 6;
    indices[iOff] = vBase;
    indices[iOff + 1] = vBase + 2;
    indices[iOff + 2] = vBase + 1;
    indices[iOff + 3] = vBase + 2;
    indices[iOff + 4] = vBase + 3;
    indices[iOff + 5] = vBase + 1;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aLampIndex', new THREE.BufferAttribute(lampIndices, 1));
  geo.setAttribute('aBaseColor', new THREE.BufferAttribute(baseColors, 3));
  geo.setAttribute('aPoolWeight', new THREE.BufferAttribute(poolWeights, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

export function buildLampBatch(options: BuildLampBatchOptions): LampBatch {
  const safeCount = Math.max(1, options.lampCount | 0);
  const texData = new Float32Array(safeCount * 4);
  for (let i = 0; i < safeCount; i++) {
    texData[i * 4 + 3] = 0.16;
  }

  const dataTexture = new THREE.DataTexture(
    texData,
    safeCount,
    1,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  dataTexture.minFilter = THREE.NearestFilter;
  dataTexture.magFilter = THREE.NearestFilter;
  dataTexture.wrapS = THREE.ClampToEdgeWrapping;
  dataTexture.wrapT = THREE.ClampToEdgeWrapping;
  dataTexture.generateMipmaps = false;
  dataTexture.colorSpace = THREE.NoColorSpace;
  dataTexture.needsUpdate = true;

  const lampUniforms = THREE.UniformsUtils.merge([
    THREE.UniformsLib.fog,
    {
      uLampTex: { value: null as THREE.DataTexture | null },
      uLampCount: { value: safeCount },
    },
  ]);
  lampUniforms.uLampTex.value = dataTexture;

  const lampMaterial = new THREE.ShaderMaterial({
    name: 'ArcadeLampMaterial',
    uniforms: lampUniforms,
    vertexShader: ARCADE_LAMP_VERTEX_SHADER,
    fragmentShader: ARCADE_LAMP_FRAGMENT_SHADER,
    fog: true,
    toneMapped: true,
  });

  options.root.updateMatrixWorld(true);
  const invRootMatrix = options.root.matrixWorld.clone().invert();
  const mat4 = new THREE.Matrix4();
  const tmpColor = new THREE.Color();

  const convertedMeshes = new Set<THREE.Mesh>();
  const staticPrepared: THREE.BufferGeometry[] = [];
  const staticSourceMeshes: THREE.Mesh[] = [];
  const dynamicGeometries: THREE.BufferGeometry[] = [];
  const replacedGeometries = new Set<THREE.BufferGeometry>();
  const replacedMaterials = new Set<THREE.Material>();

  for (const entry of options.lamps) {
    const clampedIdx = Math.max(0, Math.min(safeCount - 1, entry.lampIndex | 0));
    const meshes = resolvePrimaryLampMeshes(entry.object);

    for (const mesh of meshes) {
      if (convertedMeshes.has(mesh)) continue;
      const posAttr = mesh.geometry?.getAttribute('position');
      if (!posAttr || posAttr.count === 0) continue;

      convertedMeshes.add(mesh);
      extractLampBaseColor(mesh, entry.fallbackColorHex, tmpColor);

      const oldGeo = mesh.geometry;
      const oldMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      replacedGeometries.add(oldGeo);
      for (const m of oldMats) {
        if (m) replacedMaterials.add(m);
      }

      if (entry.isDynamicTransform) {
        const dynGeo = oldGeo.clone();
        if (!dynGeo.getAttribute('normal')) {
          dynGeo.computeVertexNormals();
        }
        stampLampVertexAttributes(dynGeo, clampedIdx, tmpColor);
        mesh.geometry = dynGeo;
        mesh.material = lampMaterial;
        dynamicGeometries.push(dynGeo);
      } else {
        const geo = oldGeo.clone();
        if (!geo.getAttribute('normal')) {
          geo.computeVertexNormals();
        }
        ensureIndexedGeometry(geo);
        for (const attrName of Object.keys(geo.attributes)) {
          if (attrName !== 'position' && attrName !== 'normal') {
            geo.deleteAttribute(attrName);
          }
        }
        stampLampVertexAttributes(geo, clampedIdx, tmpColor);
        mat4.multiplyMatrices(invRootMatrix, mesh.matrixWorld);
        geo.applyMatrix4(mat4);

        staticPrepared.push(geo);
        staticSourceMeshes.push(mesh);
      }
    }
  }

  let staticLampMesh: THREE.Mesh | null = null;
  if (staticPrepared.length > 0) {
    let mergedGeo: THREE.BufferGeometry | null;
    if (staticPrepared.length === 1) {
      mergedGeo = staticPrepared[0];
    } else {
      mergedGeo = mergeGeometries(staticPrepared, false);
      for (const g of staticPrepared) {
        g.dispose();
      }
    }

    if (mergedGeo) {
      staticLampMesh = new THREE.Mesh(mergedGeo, lampMaterial);
      staticLampMesh.name = 'LampBatch_StaticMeshes';
      staticLampMesh.castShadow = options.castShadowOnStatic ?? true;
      staticLampMesh.receiveShadow = false;
      staticLampMesh.matrixAutoUpdate = false;
      staticLampMesh.updateMatrix();
      options.root.add(staticLampMesh);
    }

    for (const srcMesh of staticSourceMeshes) {
      if (srcMesh.parent && srcMesh.children.length > 0) {
        const childrenCopy = [...srcMesh.children];
        for (const child of childrenCopy) {
          srcMesh.parent.attach(child);
        }
      }
      srcMesh.removeFromParent();
    }
  }

  // Safely dispose replaced source geometries/materials no longer referenced by any remaining mesh under root
  const retainedGeometries = new Set<THREE.BufferGeometry>();
  const retainedMaterials = new Set<THREE.Material>([lampMaterial]);
  options.root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (obj.geometry) retainedGeometries.add(obj.geometry);
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m) retainedMaterials.add(m);
    }
  });
  for (const g of replacedGeometries) {
    if (!retainedGeometries.has(g)) g.dispose();
  }
  for (const m of replacedMaterials) {
    if (!retainedMaterials.has(m)) m.dispose();
  }

  let poolMaterial: THREE.ShaderMaterial | null = null;
  let mergedPoolMesh: THREE.Mesh | null = null;
  if (options.lightPools && options.lightPools.length > 0) {
    const poolUniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uLampTex: { value: null as THREE.DataTexture | null },
        uLampCount: { value: safeCount },
      },
    ]);
    poolUniforms.uLampTex.value = dataTexture;

    poolMaterial = new THREE.ShaderMaterial({
      name: 'ArcadeLightPoolMaterial',
      uniforms: poolUniforms,
      vertexShader: ARCADE_LIGHT_POOL_VERTEX_SHADER,
      fragmentShader: ARCADE_LIGHT_POOL_FRAGMENT_SHADER,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      fog: true,
      toneMapped: true,
    });

    const poolGeo = buildMergedLightPoolGeometry(options.lightPools, safeCount);
    mergedPoolMesh = new THREE.Mesh(poolGeo, poolMaterial);
    mergedPoolMesh.name = 'LampBatch_LightPools';
    mergedPoolMesh.renderOrder = 1;
    mergedPoolMesh.castShadow = false;
    mergedPoolMesh.receiveShadow = false;
    mergedPoolMesh.matrixAutoUpdate = false;
    mergedPoolMesh.updateMatrix();
    options.root.add(mergedPoolMesh);
  }

  return new LampBatch({
    lampCount: safeCount,
    texBuffer: texData,
    dataTexture,
    lampMaterial,
    poolMaterial,
    staticLampMesh,
    mergedPoolMesh,
    dynamicGeometries,
  });
}
