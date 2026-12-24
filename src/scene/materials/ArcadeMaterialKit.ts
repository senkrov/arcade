import * as THREE from 'three';

export interface StudioChromeOptions {
  /** Optional tint hex (default `0xffffff` mirror silver; e.g. `0xffd166` gold, `0xdf8a55` copper) */
  colorHex?: number;
  /** Enable vertex-color multiplication for merged metallic static batches (default `false`) */
  vertexColors?: boolean;
  side?: THREE.Side;
}

export interface ArcadeToonOptions {
  colorHex?: number;
  vertexColors?: boolean;
  map?: THREE.Texture | null;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  side?: THREE.Side;
  /** Subtle Fresnel silhouette rim highlight strength (default `0.24` for solid untextured, `0.0` for flat art plates) */
  rimStrength?: number;
  /** Rim highlight tint in hex (default `0x93c5fd` cool arcade key/rim tint) */
  rimColorHex?: number;
}

let studioChromeMatcapTex: THREE.DataTexture | null = null;
let solidToonRampTex: THREE.DataTexture | null = null;
let texturedToonRampTex: THREE.DataTexture | null = null;
let sharedVertexNeonMat: THREE.MeshBasicMaterial | null = null;
let srgbByteLut: Uint8Array | null = null;

const chromeMaterialCache = new Map<string, THREE.MeshMatcapMaterial>();
const trackedKitMaterials = new Set<THREE.Material>();

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function getLinearToSrgbLut(): Uint8Array {
  if (srgbByteLut) return srgbByteLut;
  const lut = new Uint8Array(4096);
  for (let i = 0; i < 4096; i++) {
    const v = i / 4095;
    const srgb = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    lut[i] = Math.max(0, Math.min(255, Math.round(srgb * 255)));
  }
  srgbByteLut = lut;
  return lut;
}

function getStudioChromeMatcapTexture(): THREE.DataTexture {
  if (studioChromeMatcapTex) return studioChromeMatcapTex;

  const size = 512;
  const data = new Uint8Array(size * size * 4);
  const lut = getLinearToSrgbLut();

  for (let py = 0; py < size; py++) {
    // WebGL DataTexture (flipY = false): py = 0 is bottom (uv.y = 0), py = size - 1 is top (uv.y = 1)
    const rawNy = ((py + 0.5) / size) * 2.0 - 1.0;

    for (let px = 0; px < size; px++) {
      const rawNx = ((px + 0.5) / size) * 2.0 - 1.0;

      // Clamp outside unit disk onto silhouette rim so mipmap levels never bleed black edges
      let nx = rawNx;
      let ny = rawNy;
      const rSq = nx * nx + ny * ny;
      let rDisk: number;
      if (rSq > 1.0) {
        rDisk = 1.0;
        const invR = 1.0 / Math.sqrt(rSq);
        nx *= invR;
        ny *= invR;
      } else {
        rDisk = Math.sqrt(rSq);
      }

      const nz = Math.sqrt(Math.max(0.0, 1.0 - nx * nx - ny * ny));
      // View-space reflection of (0, 0, -1) off normal (nx, ny, nz)
      const ry = 2.0 * ny * nz;

      // 1. Lower obsidian studio reflection (0.026..0.15) + crisp curved floor bounce
      const floorBounce =
        smoothstep(-0.76, -0.36, ry) * (1.0 - smoothstep(-0.30, -0.05, ry));
      const lowerR = 0.026 + 0.092 * floorBounce;
      const lowerG = 0.034 + 0.110 * floorBounce;
      const lowerB = 0.062 + 0.152 * floorBounce;

      // 2. Razor-sharp studio horizon band + sleek metallic steel sky gradient
      const aboveHorizon = smoothstep(-0.016, 0.016, ry);
      const horizonBand = aboveHorizon * (1.0 - smoothstep(0.024, 0.115, ry));
      const upperGrad = smoothstep(0.14, 0.84, ry);
      const azimuthalShade = 0.91 + 0.09 * (1.0 - nx * nx);

      let steelR = (0.24 + 0.28 * upperGrad) * azimuthalShade + 0.38 * horizonBand;
      let steelG = (0.28 + 0.29 * upperGrad) * azimuthalShade + 0.41 * horizonBand;
      let steelB = (0.35 + 0.29 * upperGrad) * azimuthalShade + 0.46 * horizonBand;

      // Dark-steel separation trough between the two studio softbox bands for mirror-like tubular contrast
      const vTrough = (ny - 0.425 - 0.33 * nx) / 0.072;
      const separationTrough = Math.exp(-2.5 * vTrough * vTrough) * aboveHorizon;
      const troughMul = 1.0 - 0.42 * separationTrough;
      steelR *= troughMul;
      steelG *= troughMul;
      steelB *= troughMul;

      let r = lowerR * (1.0 - aboveHorizon) + steelR * aboveHorizon;
      let g = lowerG * (1.0 - aboveHorizon) + steelG * aboveHorizon;
      let b = lowerB * (1.0 - aboveHorizon) + steelB * aboveHorizon;

      // 3. Crisp rectangular-bevel overhead studio softboxes + secondary sky specular arc
      const u1 = (nx + 0.12) / 0.72;
      const v1 = (ny - 0.585 - 0.34 * nx) / 0.076;
      const u1Sq = u1 * u1;
      const v1Sq = v1 * v1;
      const softbox1 =
        Math.exp(-1.55 * v1Sq * (0.65 + 0.55 * v1Sq) - 1.2 * u1Sq * u1Sq) * aboveHorizon;

      const u2 = (nx - 0.14) / 0.68;
      const v2 = (ny - 0.27 - 0.32 * nx) / 0.062;
      const u2Sq = u2 * u2;
      const v2Sq = v2 * v2;
      const softbox2 =
        Math.exp(-1.7 * v2Sq * (0.65 + 0.55 * v2Sq) - 1.3 * u2Sq * u2Sq) * aboveHorizon;

      // Secondary curved sky specular arc hugging the upper dome
      const arcRadial = (rDisk - 0.795) / 0.032;
      const arcAngular = smoothstep(0.08, 0.46, ny - 0.18 * nx);
      const skyArc = Math.exp(-2.4 * arcRadial * arcRadial) * arcAngular * aboveHorizon;

      const sb = Math.min(1.0, 0.90 * softbox1 + 0.74 * softbox2 + 0.62 * skyArc);
      r = r * (1.0 - sb) + 0.965 * sb;
      g = g * (1.0 - sb) + 0.985 * sb;
      b = b * (1.0 - sb) + 1.000 * sb;

      const dxGlint = nx + 0.18;
      const dyGlint = ny - 0.64;
      const glint = Math.exp(-56.0 * (dxGlint * dxGlint + dyGlint * dyGlint));
      r = Math.min(0.995, r + 0.09 * glint);
      g = Math.min(0.995, g + 0.09 * glint);
      b = Math.min(1.000, b + 0.09 * glint);

      // 4. Subtle dark inner-rim contrast band + razor-sharp studio softbox silhouette Fresnel rim
      const innerRimBand = (rDisk - 0.905) / 0.038;
      const innerRimDip = 1.0 - 0.22 * Math.exp(-2.2 * innerRimBand * innerRimBand);
      r *= innerRimDip;
      g *= innerRimDip;
      b *= innerRimDip;

      const omnz = 1.0 - nz;
      const omnz2 = omnz * omnz;
      const fresnel = omnz2 * omnz2; // (1 - nz)^4 razor-sharp studio rim
      const rimLift = 0.74 * fresnel;
      r = r * (1.0 - rimLift) + 0.89 * fresnel;
      g = g * (1.0 - rimLift) + 0.94 * fresnel;
      b = b * (1.0 - rimLift) + 1.00 * fresnel;

      const idx = (py * size + px) * 4;
      data[idx] = lut[Math.max(0, Math.min(4095, (r * 4095 + 0.5) | 0))];
      data[idx + 1] = lut[Math.max(0, Math.min(4095, (g * 4095 + 0.5) | 0))];
      data[idx + 2] = lut[Math.max(0, Math.min(4095, (b * 4095 + 0.5) | 0))];
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;

  studioChromeMatcapTex = tex;
  return tex;
}

function createSmoothThreeBandRamp(
  shadowVal: number,
  midVal: number,
  litVal: number,
  band1Start: number,
  band1End: number,
  band2Start: number,
  band2End: number,
  width = 256,
): THREE.DataTexture {
  const data = new Uint16Array(width * 4);
  const oneHalf = THREE.DataUtils.toHalfFloat(1.0);

  for (let i = 0; i < width; i++) {
    const t = (i + 0.5) / width;
    const w1 = smoothstep(band1Start, band1End, t);
    const w2 = smoothstep(band2Start, band2End, t);
    const vMid = shadowVal + (midVal - shadowVal) * w1;
    const vFinal = vMid + (litVal - vMid) * w2;
    const half = THREE.DataUtils.toHalfFloat(vFinal);

    const o = i * 4;
    data[o] = half;
    data[o + 1] = half;
    data[o + 2] = half;
    data[o + 3] = oneHalf;
  }

  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function getSolidToonRampTexture(): THREE.DataTexture {
  if (!solidToonRampTex) {
    solidToonRampTex = createSmoothThreeBandRamp(0.22, 0.73, 1.08, 0.35, 0.49, 0.69, 0.83);
  }
  return solidToonRampTex;
}

function getTexturedToonRampTexture(): THREE.DataTexture {
  if (!texturedToonRampTex) {
    texturedToonRampTex = createSmoothThreeBandRamp(0.80, 0.95, 1.02, 0.41, 0.56, 0.73, 0.88);
  }
  return texturedToonRampTex;
}

/**
 * Returns a cached `THREE.MeshMatcapMaterial` driven by a procedural 512x512 high-contrast
 * Studio Chrome `DataTexture` (crisp studio softbox dome, secondary sky specular arc, horizon contrast line,
 * deep dark base, razor-sharp Fresnel edge ring). Zero `RoomEnvironment` / PMREM dependency and 100% Node/headless safe.
 */
export function getStudioChromeMaterial(
  options?: StudioChromeOptions,
): THREE.MeshMatcapMaterial {
  const colorHex = options?.colorHex ?? 0xffffff;
  const vertexColors = options?.vertexColors ?? false;
  const side = options?.side ?? THREE.FrontSide;

  const key = `${colorHex}|${vertexColors ? 1 : 0}|${side}`;
  const cached = chromeMaterialCache.get(key);
  if (cached) return cached;

  const mat = new THREE.MeshMatcapMaterial({
    color: colorHex,
    matcap: getStudioChromeMatcapTexture(),
    vertexColors,
    side,
    fog: true,
  });
  chromeMaterialCache.set(key, mat);
  return mat;
}

/**
 * Creates a stylized `ArcadeToonMaterial` (extending `THREE.MeshToonMaterial` with a shared
 * procedural 256x1 smooth 3-band cel/gradient `DataTexture` ramp + `onBeforeCompile` subtle
 * Fresnel silhouette rim highlight and deterministic `customProgramCacheKey`).
 * - Fully compatible with `vertexColors: true` AND Three.js `2048x2048` `PCFSoftShadowMap` (`receiveShadow = true`) + `FogExp2`.
 * - Textured variant (`options.map` provided): uses a high-clarity unwashed ramp (`~0.80..1.02`) so playfield,
 *   cabinet, apron, Joker ramp, and Museum art plates stay crisp, saturated, and glare-free while still receiving shadows.
 */
export function createArcadeToonMaterial(
  options?: ArcadeToonOptions,
): THREE.MeshToonMaterial {
  const hasMap = options?.map != null;
  const colorHex = options?.colorHex ?? 0xffffff;
  const vertexColors = options?.vertexColors ?? false;
  const transparent = options?.transparent ?? false;
  const opacity = options?.opacity ?? 1.0;
  const depthWrite = options?.depthWrite ?? true;
  const side = options?.side ?? THREE.FrontSide;
  const rimStrength = options?.rimStrength ?? (hasMap ? 0.0 : 0.24);
  const rimColorHex = options?.rimColorHex ?? 0x93c5fd;

  const params: THREE.MeshToonMaterialParameters = {
    color: colorHex,
    vertexColors,
    gradientMap: hasMap ? getTexturedToonRampTexture() : getSolidToonRampTexture(),
    transparent,
    opacity,
    depthWrite,
    side,
    fog: true,
  };
  if (options?.map) {
    params.map = options.map;
  }

  const mat = new THREE.MeshToonMaterial(params);

  const hasRim = rimStrength > 0;
  const cacheKey = `arcade-toon-v3-${hasRim ? 1 : 0}`;
  mat.customProgramCacheKey = () => cacheKey;

  if (hasRim) {
    const rimColor = new THREE.Color(rimColorHex);
    const toyShading = hasMap ? 0.0 : 1.0;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uRimStrength = { value: rimStrength };
      shader.uniforms.uRimColor = { value: rimColor };
      shader.uniforms.uToyShading = { value: toyShading };
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uRimStrength;\nuniform vec3 uRimColor;\nuniform float uToyShading;',
        )
        .replace(
          '#include <opaque_fragment>',
          'vec3 arcadeViewDir = normalize( vViewPosition );\n' +
            'vec3 arcadeKeyDir = normalize( vec3( 0.28, 0.91, 0.30 ) );\n' +
            'vec3 arcadeHalfDir = normalize( arcadeKeyDir + arcadeViewDir );\n' +
            'float normalCrease = clamp( length( fwidth( normal ) ) * 1.45, 0.0, 1.0 ) * uToyShading;\n' +
            'float litBevel = clamp( dot( normal, arcadeKeyDir ), 0.0, 1.0 );\n' +
            'float ndoth = max( 0.0, dot( normal, arcadeHalfDir ) );\n' +
            'outgoingLight *= ( 1.0 - 0.20 * normalCrease * ( 1.0 - litBevel ) );\n' +
            'outgoingLight += normalCrease * litBevel * 0.075 * mix( diffuseColor.rgb, vec3( 0.94, 0.97, 1.0 ), 0.70 ) * diffuse;\n' +
            'float toySheen = smoothstep( 0.82, 0.955, ndoth ) * litBevel * uToyShading;\n' +
            'float toyCoatSpec = smoothstep( 0.968, 0.994, ndoth ) * smoothstep( 0.15, 0.55, litBevel ) * uToyShading;\n' +
            'outgoingLight += ( toySheen * 0.075 + toyCoatSpec * 0.22 ) * mix( diffuseColor.rgb, vec3( 0.96, 0.98, 1.0 ), 0.86 ) * diffuse;\n' +
            'float arcadeRimFacing = 0.35 + 0.65 * clamp( normal.y * 0.5 + 0.5, 0.0, 1.0 );\n' +
            'float arcadeRim = pow( clamp( 1.0 - abs( dot( normal, arcadeViewDir ) ), 0.0, 1.0 ), 3.4 ) * arcadeRimFacing;\n' +
            'outgoingLight += arcadeRim * uRimStrength * uRimColor * diffuse;\n' +
            '#include <opaque_fragment>',
        );
    };
  }

  trackKitMaterial(mat);
  return mat;
}

function trackKitMaterial(mat: THREE.Material): void {
  trackedKitMaterials.add(mat);
  const onDispose = () => {
    mat.removeEventListener('dispose', onDispose);
    trackedKitMaterials.delete(mat);
  };
  mat.addEventListener('dispose', onDispose);
}

/**
 * Creates a crisp, warm-lit unshaded material for `Backbox_Translite` backglasses (`MeshBasicMaterial` with `toneMapped: true`).
 */
export function createArcadeTransliteMaterial(
  map: THREE.Texture | null,
  tintHex = 0xf6f4ee,
): THREE.MeshBasicMaterial {
  const params: THREE.MeshBasicMaterialParameters = {
    color: tintHex,
    toneMapped: true,
    fog: true,
  };
  if (map) {
    params.map = map;
  }
  const mat = new THREE.MeshBasicMaterial(params);
  trackKitMaterial(mat);
  return mat;
}

/**
 * Creates a shared vertex-colored unlit/neon material (`MeshBasicMaterial` with `vertexColors: true`)
 * for static room neon cove strips & coin-slot glow meshes so they batch into 1 draw call.
 */
export function getSharedVertexNeonMaterial(): THREE.MeshBasicMaterial {
  if (!sharedVertexNeonMat) {
    sharedVertexNeonMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
      toneMapped: true,
      fog: true,
    });
  }
  return sharedVertexNeonMat;
}

/**
 * Disposes all module-cached procedural `DataTexture`s (matcap + toon ramps) and material caches,
 * resetting singletons to `null` so `unmount()` -> remount is 100% leak-free across WebGL contexts.
 */
export function disposeArcadeMaterialKit(): void {
  if (studioChromeMatcapTex) {
    studioChromeMatcapTex.dispose();
    studioChromeMatcapTex = null;
  }
  if (solidToonRampTex) {
    solidToonRampTex.dispose();
    solidToonRampTex = null;
  }
  if (texturedToonRampTex) {
    texturedToonRampTex.dispose();
    texturedToonRampTex = null;
  }
  if (sharedVertexNeonMat) {
    sharedVertexNeonMat.dispose();
    sharedVertexNeonMat = null;
  }
  for (const mat of chromeMaterialCache.values()) {
    mat.dispose();
  }
  chromeMaterialCache.clear();

  for (const mat of trackedKitMaterials) {
    mat.dispose();
  }
  trackedKitMaterials.clear();
}
