import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export interface BatchStats {
  mergedSourceMeshes: number;
  createdBatches: number;
  savedDrawCalls: number;
}

export interface StylizedSubtreeOptions {
  /** True for `arcade_room.glb` to darken architectural floors/walls into deep obsidian contrast */
  isRoom?: boolean;
  /** Predicate returning true for nodes (and their subtrees, unless `batchLocalSubtrees` is used separately) that must NOT be altered by static conversion */
  shouldSkip?: (obj: THREE.Object3D) => boolean;
  sharedSolidToonMat: THREE.Material;
  sharedChromeVertexMat: THREE.Material;
  sharedNeonVertexMat?: THREE.Material;
  sharedTranslucentToonMat?: THREE.Material;
}

/**
 * Stamps a 3-float `'color'` vertex attribute filled with `(color.r, color.g, color.b)` (linear RGB)
 * onto `geometry` (cloning geometry first if shared), preserving `.index`!
 */
export function stampSolidVertexColor(
  geometry: THREE.BufferGeometry,
  color: THREE.Color,
): THREE.BufferGeometry {
  const cloned = geometry.clone();
  const posAttr = cloned.getAttribute('position');
  const vertCount = posAttr ? posAttr.count : 0;
  const colorArr = new Float32Array(vertCount * 3);
  const r = color.r;
  const g = color.g;
  const b = color.b;
  for (let i = 0; i < vertCount; i++) {
    const o = i * 3;
    colorArr[o] = r;
    colorArr[o + 1] = g;
    colorArr[o + 2] = b;
  }
  cloned.setAttribute('color', new THREE.BufferAttribute(colorArr, 3));
  return cloned;
}

/**
 * Traverses `root`, converting untextured visible `Mesh` nodes (excluding `shouldSkip` subtrees):
 * - Emissive room neon/glow strips (`emissive` luminance > 0.25 when `sharedNeonVertexMat` provided) -> stamps emissive/color into `'color'` attribute & assigns `sharedNeonVertexMat`.
 * - Translucent acrylics (`transparent && opacity < 0.98` when `sharedTranslucentToonMat` provided) -> stamps color & assigns `sharedTranslucentToonMat`.
 * - Metallic hardware (`metalness >= 0.42`) -> stamps metal tint (`#ffffff` for mirror chrome, baseColor for gold/copper/gunmetal) into `'color'` attribute & assigns `sharedChromeVertexMat`.
 * - Opaque solid plastics/wood/rubber/toys -> stamps `baseColor` (darkened for room surfaces if `isRoom`) into `'color'` attribute & assigns `sharedSolidToonMat`.
 * Disposes replaced single-use source geometries/materials safely.
 * Afterwards, calling `mergeStaticMeshes(root, shouldPreserve)` collapses all solid meshes sharing `(material, castShadow, receiveShadow, renderOrder)` into 1–2 indexed draw calls!
 */
export function bakeSubtreeMaterialsToVertexColors(
  root: THREE.Object3D,
  options: StylizedSubtreeOptions,
): void {
  const skippedSet = new Set<THREE.Object3D>();
  const markSkippedTree = (node: THREE.Object3D): void => {
    skippedSet.add(node);
    for (const child of node.children) {
      markSkippedTree(child);
    }
  };

  if (options.shouldSkip) {
    root.traverse((obj) => {
      if (skippedSet.has(obj)) return;
      if (options.shouldSkip!(obj)) {
        markSkippedTree(obj);
      }
    });
  }

  const sharedTargets = new Set<THREE.Material>([
    options.sharedSolidToonMat,
    options.sharedChromeVertexMat,
  ]);
  if (options.sharedNeonVertexMat) sharedTargets.add(options.sharedNeonVertexMat);
  if (options.sharedTranslucentToonMat) sharedTargets.add(options.sharedTranslucentToonMat);

  const retainedGeometries = new Set<THREE.BufferGeometry>();
  const retainedMaterials = new Set<THREE.Material>(sharedTargets);
  const replacedGeometries = new Set<THREE.BufferGeometry>();
  const replacedMaterials = new Set<THREE.Material>();
  const tmpColor = new THREE.Color();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;

    const recordRetained = (): void => {
      if (obj.geometry) retainedGeometries.add(obj.geometry);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m) retainedMaterials.add(m);
      }
    };

    if (skippedSet.has(obj) || !obj.visible || Array.isArray(obj.material)) {
      recordRetained();
      return;
    }

    const mat = obj.material as THREE.Material & {
      color?: THREE.Color;
      map?: THREE.Texture | null;
      emissive?: THREE.Color;
      emissiveIntensity?: number;
      metalness?: number;
      roughness?: number;
      transparent?: boolean;
      opacity?: number;
    };

    if (!mat || sharedTargets.has(mat) || mat.map != null || !mat.color) {
      recordRetained();
      return;
    }

    const posAttr = obj.geometry?.getAttribute('position');
    if (!posAttr || posAttr.count === 0) {
      recordRetained();
      return;
    }

    const emIntensity = mat.emissiveIntensity ?? 1.0;
    const emR = (mat.emissive?.r ?? 0) * emIntensity;
    const emG = (mat.emissive?.g ?? 0) * emIntensity;
    const emB = (mat.emissive?.b ?? 0) * emIntensity;
    const emLum = 0.2126 * emR + 0.7152 * emG + 0.0722 * emB;

    const isTranslucent = Boolean(mat.transparent) && (mat.opacity ?? 1.0) < 0.98;
    const metalness = mat.metalness ?? 0;

    let targetMat: THREE.Material;
    if (options.sharedNeonVertexMat && emLum > 0.25) {
      tmpColor.setRGB(
        Math.min(1.12, Math.max(mat.color.r * 0.35 + emR * 0.78, emR)),
        Math.min(1.12, Math.max(mat.color.g * 0.35 + emG * 0.78, emG)),
        Math.min(1.12, Math.max(mat.color.b * 0.35 + emB * 0.78, emB)),
      );
      targetMat = options.sharedNeonVertexMat;
    } else if (isTranslucent) {
      if (!options.sharedTranslucentToonMat) {
        recordRetained();
        return;
      }
      tmpColor.copy(mat.color);
      targetMat = options.sharedTranslucentToonMat;
    } else if (metalness >= 0.42) {
      if (options.isRoom) {
        const isFloor =
          obj.name.includes('Floor') || obj.name.includes('Mat') || obj.name.includes('Runner');
        tmpColor.copy(mat.color).multiplyScalar(isFloor ? 0.34 : 0.40);
      } else {
        const cMax = Math.max(mat.color.r, mat.color.g, mat.color.b);
        const cMin = Math.min(mat.color.r, mat.color.g, mat.color.b);
        const isNeutralChrome = metalness >= 0.78 && cMax - cMin < 0.18 && cMax > 0.55;
        if (isNeutralChrome) {
          tmpColor.setRGB(1, 1, 1);
        } else {
          tmpColor.copy(mat.color);
        }
      }
      targetMat = options.sharedChromeVertexMat;
    } else {
      tmpColor.copy(mat.color);
      if (options.isRoom) {
        if (emLum <= 0.001) {
          const isFloor =
            obj.name.includes('Floor') || obj.name.includes('Mat') || obj.name.includes('Runner');
          tmpColor.multiplyScalar(isFloor ? 0.34 : 0.40);
        } else {
          tmpColor.r = Math.min(1, tmpColor.r + emR * 0.35);
          tmpColor.g = Math.min(1, tmpColor.g + emG * 0.35);
          tmpColor.b = Math.min(1, tmpColor.b + emB * 0.35);
        }
      } else if (emLum > 0.001) {
        tmpColor.r = Math.min(1, tmpColor.r + emR * 0.35);
        tmpColor.g = Math.min(1, tmpColor.g + emG * 0.35);
        tmpColor.b = Math.min(1, tmpColor.b + emB * 0.35);
      }
      targetMat = options.sharedSolidToonMat;
    }

    const oldGeo = obj.geometry;
    replacedGeometries.add(oldGeo);
    replacedMaterials.add(mat);

    obj.geometry = stampSolidVertexColor(oldGeo, tmpColor);
    obj.material = targetMat;
  });

  for (const g of replacedGeometries) {
    if (!retainedGeometries.has(g)) {
      g.dispose();
    }
  }
  for (const m of replacedMaterials) {
    if (!retainedMaterials.has(m)) {
      m.dispose();
    }
  }
}

/**
 * Merges static non-animated Three.js meshes that share identical materials into
 * unified BufferGeometries, slashing WebGL draw calls without altering appearance.
 * Any node whose name matches `shouldPreserve` (and all its descendants) is left untouched.
 */
export function mergeStaticMeshes(
  root: THREE.Object3D,
  shouldPreserve: (obj: THREE.Object3D) => boolean,
): BatchStats {
  root.updateMatrixWorld(true);
  const invRootMatrix = root.matrixWorld.clone().invert();

  const preservedSet = new Set<THREE.Object3D>();
  const markPreservedTree = (node: THREE.Object3D): void => {
    preservedSet.add(node);
    for (const child of node.children) {
      markPreservedTree(child);
    }
  };

  root.traverse((obj) => {
    if (preservedSet.has(obj)) return;
    if (shouldPreserve(obj)) {
      markPreservedTree(obj);
    }
  });

  // Group mergeable static meshes by material UUID + shadow flags
  const buckets = new Map<
    string,
    {
      material: THREE.Material;
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
      meshes: THREE.Mesh[];
    }
  >();

  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (preservedSet.has(obj) || !obj.visible) return;
    if (Array.isArray(obj.material)) return;
    if (!obj.geometry || !obj.geometry.attributes.position) return;

    const key = `${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${obj.renderOrder}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        material: obj.material,
        castShadow: obj.castShadow,
        receiveShadow: obj.receiveShadow,
        renderOrder: obj.renderOrder,
        meshes: [],
      };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(obj);
  });

  let mergedSourceMeshes = 0;
  let createdBatches = 0;

  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;

    // Keep only position + normal (+ uv when textured, + color when vertexColors) so attribute sets match 100% across merged meshes
    const matAny = bucket.material as THREE.MeshStandardMaterial &
      THREE.MeshLambertMaterial &
      THREE.MeshBasicMaterial;
    const hasMap = Boolean(matAny.map || matAny.emissiveMap);
    const hasVertexColors = Boolean((bucket.material as { vertexColors?: boolean }).vertexColors);

    const validMeshes = bucket.meshes.filter((mesh) => {
      const posAttr = mesh.geometry.getAttribute('position');
      if (!posAttr || posAttr.count === 0) return false;
      if (hasMap && !mesh.geometry.getAttribute('uv')) return false;
      return true;
    });
    if (validMeshes.length < 2) continue;

    const allIndexed = validMeshes.every((mesh) => mesh.geometry.index !== null);
    const keep = new Set(['position', 'normal']);
    if (hasMap) keep.add('uv');
    if (hasVertexColors) keep.add('color');

    const prepared: THREE.BufferGeometry[] = [];
    const toRemove: THREE.Mesh[] = [];
    const mat4 = new THREE.Matrix4();

    for (const mesh of validMeshes) {
      const srcGeo = mesh.geometry;
      const geo = !allIndexed && srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();

      if (!geo.getAttribute('normal')) {
        geo.computeVertexNormals();
      }

      if (hasVertexColors) {
        const vertCount = geo.getAttribute('position').count;
        const existingColor = geo.getAttribute('color');
        if (!existingColor) {
          const whiteArr = new Float32Array(vertCount * 3);
          whiteArr.fill(1);
          geo.setAttribute('color', new THREE.BufferAttribute(whiteArr, 3));
        } else if (
          existingColor.itemSize !== 3 ||
          !(existingColor.array instanceof Float32Array) ||
          existingColor.normalized
        ) {
          const normArr = new Float32Array(vertCount * 3);
          for (let i = 0; i < vertCount; i++) {
            const o = i * 3;
            normArr[o] = existingColor.getX(i);
            normArr[o + 1] = existingColor.getY(i);
            normArr[o + 2] = existingColor.getZ(i);
          }
          geo.setAttribute('color', new THREE.BufferAttribute(normArr, 3));
        }
      }

      for (const attrName of Object.keys(geo.attributes)) {
        if (!keep.has(attrName)) {
          geo.deleteAttribute(attrName);
        }
      }

      // Transform geometry into root's local coordinate space
      mat4.multiplyMatrices(invRootMatrix, mesh.matrixWorld);
      geo.applyMatrix4(mat4);

      prepared.push(geo);
      toRemove.push(mesh);
    }

    if (prepared.length < 2) {
      prepared.forEach((g) => g.dispose());
      continue;
    }

    const merged = mergeGeometries(prepared, false);
    prepared.forEach((g) => g.dispose());
    if (!merged) continue;

    const batchMesh = new THREE.Mesh(merged, bucket.material);
    batchMesh.name = `StaticBatch_${createdBatches}`;
    batchMesh.castShadow = bucket.castShadow;
    batchMesh.receiveShadow = bucket.receiveShadow;
    batchMesh.renderOrder = bucket.renderOrder;
    batchMesh.matrixAutoUpdate = false;
    batchMesh.updateMatrix();
    root.add(batchMesh);

    for (const srcMesh of toRemove) {
      srcMesh.removeFromParent();
      srcMesh.geometry.dispose();
    }

    mergedSourceMeshes += toRemove.length;
    createdBatches += 1;
  }

  // Freeze transform matrices on all remaining static non-preserved meshes to avoid per-frame Matrix4 recomputes
  root.traverse((obj) => {
    if (obj === root || preservedSet.has(obj)) return;
    if (obj instanceof THREE.Mesh) {
      obj.updateMatrix();
      obj.matrixAutoUpdate = false;
    }
  });

  return {
    mergedSourceMeshes,
    createdBatches,
    savedDrawCalls: Math.max(0, mergedSourceMeshes - createdBatches),
  };
}
