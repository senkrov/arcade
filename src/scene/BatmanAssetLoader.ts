import * as THREE from 'three';
import { BATMAN_LAMP_SCHEMA } from '../machines/batmanAdapter';
import { BATMAN_TABLE } from '../tables/batmanLayout';
import {
  bakeAndMergeRigidPivot,
  createBallContactShadow,
  getSharedSolidToonMaterial,
  overrideNodeStandardMaterial,
  requireLampIndex as requireBaseLampIndex,
  requireNode as requireBaseNode,
  updateBallContactShadow,
} from './AssetLoader';
import { bakeSubtreeMaterialsToVertexColors, mergeStaticMeshes } from './StaticBatcher';
import type {
  FullPlayBuildContext,
  FullPlayRigController,
  UnifiedMachineVisualManifest,
} from './UnifiedMachineLoader';
import {
  buildLampBatch,
  createArcadeToonMaterial,
  getStudioChromeMaterial,
  type LampBatch,
  type LampMeshEntry,
  type LightPoolEntry,
} from './materials';

export interface BatmanBallRenderItem {
  mesh: THREE.Mesh;
  shadowMesh: THREE.Mesh;
  shadowMat: THREE.MeshBasicMaterial;
}

const JOKER_RAMP_SLOPE_RAD = Math.atan2(0.068, 0.35);

const requireNode = (root: THREE.Object3D, name: string): THREE.Object3D =>
  requireBaseNode(root, name, 'BatmanAssetLoader');

const requireLampIndex = (indices: Readonly<Record<string, number>>, key: string): number =>
  requireBaseLampIndex(indices, key, 'BatmanAssetLoader');

function configureBatmanGlassAndAcrylics(
  root: THREE.Object3D,
  shooterAcrylicMat?: THREE.Material,
): void {
  const replacedClearMats = new Set<THREE.Material>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const name = obj.name;

    // Eliminate top playfield glass glare & full-screen alpha overdraw completely!
    if (
      name === 'Cabinet_Glass' ||
      name === 'Cabinet_TopGlass' ||
      name === 'BallTray_Glass' ||
      name === 'Batman_DMD_Screen' ||
      name.startsWith('SideConsole') ||
      name.startsWith('LeftConsole')
    ) {
      obj.visible = false;
      obj.castShadow = false;
      obj.receiveShadow = false;
      return;
    }

    // Assign sleek low-opacity smoky translucent ArcadeToonMaterial to Axis shooter ramp & curbs
    // so the right shooter lane chevrons and gleaming steel ball underneath remain crystal clear!
    if (
      shooterAcrylicMat &&
      (name === 'Axis_ShooterRamp_Deck' || name === 'Axis_AcrylicCurbs')
    ) {
      const oldMats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of oldMats) {
        if (m && m !== shooterAcrylicMat) replacedClearMats.add(m);
      }
      obj.material = shooterAcrylicMat;
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 3;
    }
  });

  if (replacedClearMats.size > 0) {
    root.traverse((other) => {
      if (!(other instanceof THREE.Mesh)) return;
      const mats = Array.isArray(other.material) ? other.material : [other.material];
      for (const m of mats) {
        if (m) replacedClearMats.delete(m);
      }
    });
    for (const orphan of replacedClearMats) {
      orphan.dispose();
    }
  }
}

interface BatmanPlayfieldBuildResult {
  artDeckMesh: THREE.Mesh;
  artDeckMat: THREE.MeshToonMaterial;
  jokerFaceMat: THREE.MeshToonMaterial;
  museumFaceMat: THREE.MeshToonMaterial;
  shooterAcrylicMat: THREE.MeshToonMaterial;
  pinballProto: THREE.Mesh;
  ballPool: BatmanBallRenderItem[];
  leftFlipperPivot: THREE.Object3D;
  rightFlipperPivot: THREE.Object3D;
  museumDropWallMesh: THREE.Object3D;
  museumDropWallBaseY: number;
  batcaveDiverterPivot: THREE.Object3D;
  lampBatch: LampBatch;
}

function setupBatmanPlayfield(
  pfScene: THREE.Object3D,
  playfieldRoot: THREE.Group,
  playfieldTex: THREE.Texture | null,
  jokerTex: THREE.Texture | null,
  museumTex: THREE.Texture | null,
): BatmanPlayfieldBuildResult {
  const sharedSolidMat = getSharedSolidToonMaterial();
  const sharedChromeVertexMat = getStudioChromeMaterial({ vertexColors: true });
  const studioChromeBallMat = getStudioChromeMaterial();
  const shooterAcrylicMat = createArcadeToonMaterial({
    colorHex: 0x18263d,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
    rimStrength: 0.14,
  });

  configureBatmanGlassAndAcrylics(pfScene, shooterAcrylicMat);

  // Crisp glare-free ArcadeToon playfield & sculpted toy art plates
  const artDeckMesh = requireNode(pfScene, 'Playfield_ArtDeck') as THREE.Mesh;
  const artDeckMat = createArcadeToonMaterial({
    map: playfieldTex,
    colorHex: playfieldTex ? 0xffffff : 0x101420,
    rimStrength: 0,
  });
  artDeckMesh.material = artDeckMat;
  artDeckMesh.castShadow = false;
  artDeckMesh.receiveShadow = true;
  artDeckMesh.renderOrder = 0;

  const jokerFace = requireNode(pfScene, 'Joker_RampFace') as THREE.Mesh;
  const jokerFaceMat = createArcadeToonMaterial({
    map: jokerTex,
    colorHex: jokerTex ? 0xffffff : 0x3b1c63,
    rimStrength: 0,
  });
  jokerFace.material = jokerFaceMat;
  jokerFace.castShadow = true;
  jokerFace.receiveShadow = false;
  jokerFace.renderOrder = 0;

  const museumFace = requireNode(pfScene, 'Museum_Facade') as THREE.Mesh;
  const museumFaceMat = createArcadeToonMaterial({
    map: museumTex,
    colorHex: museumTex ? 0xffffff : 0x4b5c6b,
    rimStrength: 0,
  });
  museumFace.material = museumFaceMat;
  museumFace.castShadow = true;
  museumFace.receiveShadow = false;
  museumFace.renderOrder = 0;

  // Studio Chrome Pinball prototype -> 3-ball Multiball pool + contact shadows
  const pinballProto = requireNode(pfScene, 'Pinball_Steel') as THREE.Mesh;
  pinballProto.material = studioChromeBallMat;
  pinballProto.visible = false;

  const ballPool: BatmanBallRenderItem[] = [];
  for (let i = 0; i < 3; i++) {
    const mesh = pinballProto.clone();
    mesh.name = `Batman_ActiveBall_${i}`;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.visible = false;
    playfieldRoot.add(mesh);

    const { mesh: shadowMesh, mat: shadowMat } = createBallContactShadow(BATMAN_TABLE.ballRadius);
    playfieldRoot.add(shadowMesh);
    ballPool.push({ mesh, shadowMesh, shadowMat });
  }

  // Locally batch Flippers & Batcave Diverter BEFORE setting rest angles or merging playfield
  const leftFlipperPivot = requireNode(pfScene, 'Flipper_Left');
  const rightFlipperPivot = requireNode(pfScene, 'Flipper_Right');
  const batcaveDiverterPivot = requireNode(pfScene, 'Batcave_Diverter');
  bakeAndMergeRigidPivot(leftFlipperPivot);
  bakeAndMergeRigidPivot(rightFlipperPivot);
  bakeAndMergeRigidPivot(batcaveDiverterPivot);
  leftFlipperPivot.rotation.y = -BATMAN_TABLE.flippers.left.restAngle;
  rightFlipperPivot.rotation.y = -BATMAN_TABLE.flippers.right.restAngle;

  // Register all 48 Batman lamps + 4 light pools into GPU LampBatch!
  const lampIndices = BATMAN_LAMP_SCHEMA.indices;
  const lampEntries: LampMeshEntry[] = [];
  const lightPools: LightPoolEntry[] = [];

  // 1. 3 Turbo Bumpers + 3 Surface Light Pools
  for (const b of BATMAN_TABLE.turboBumpers) {
    const capObj = requireNode(pfScene, `BumperCap_${b.id}`);
    requireNode(pfScene, `BumperRing_${b.id}`);
    const lampIndex = requireLampIndex(lampIndices, b.id);

    lampEntries.push({
      lampIndex,
      object: capObj,
      fallbackColorHex: 0xff4d14,
      isDynamicTransform: false,
    });
    lightPools.push({
      lampIndex,
      x: b.x,
      yHeight: 0.0018,
      z: b.y,
      radius: b.radius * 2.6,
      baseColorHex: 0xff7b14,
      weight: 0.26,
    });
  }

  // 2. 2 Slingshots
  for (const s of BATMAN_TABLE.slingshots) {
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, s.id),
      object: requireNode(pfScene, `SlingshotCap_${s.id}`),
      fallbackColorHex: 0xffcc23,
      isDynamicTransform: false,
    });
  }

  // 3. 7 Rollover LEDs
  for (const r of BATMAN_TABLE.rolloverLanes) {
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `rollover:${r.id}`),
      object: requireNode(pfScene, `RolloverLED_${r.id}`),
      fallbackColorHex: 0xff9f1a,
      isDynamicTransform: false,
    });
  }

  // 4. 6 Standup Targets + 6 Standup LEDs
  for (const bank of BATMAN_TABLE.standupBanks) {
    for (const st of bank.targets) {
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, `standup_target:${st.id}`),
        object: requireNode(pfScene, `StandupTarget_${st.id}`),
        fallbackColorHex: 0xff9f1a,
        isDynamicTransform: false,
      });
      lampEntries.push({
        lampIndex: requireLampIndex(lampIndices, `standup_led:${st.id}`),
        object: requireNode(pfScene, `StandupLED_${st.id}`),
        fallbackColorHex: 0xff9f1a,
        isDynamicTransform: false,
      });
    }
  }

  // 5. 6 B-A-T-M-A-N Inserts
  for (let i = 0; i < 6; i++) {
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `batman_insert_${i}`),
      object: requireNode(pfScene, `BatmanInsert_${i}`),
      fallbackColorHex: 0xffcc23,
      isDynamicTransform: false,
    });
  }

  // 6. 6 Batcave Ramp Value LEDs
  for (let i = 0; i < 6; i++) {
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `ramp_value_${i}`),
      object: requireNode(pfScene, `RampValueLED_${i}`),
      fallbackColorHex: 0xff9f1a,
      isDynamicTransform: false,
    });
  }

  // 7. 3 Bonus Multiplier Inserts
  for (const mult of [2, 4, 6]) {
    lampEntries.push({
      lampIndex: requireLampIndex(lampIndices, `bonus_mult_${mult}`),
      object: requireNode(pfScene, `BonusMultLED_${mult}`),
      fallbackColorHex: 0xffd166,
      isDynamicTransform: false,
    });
  }

  // 8. Gotham Features (`Museum_DropWall` uses `isDynamicTransform: true`!)
  const museumDropWallMesh = requireNode(pfScene, 'Museum_DropWall');
  const museumDropWallBaseY = museumDropWallMesh.position.y;
  museumDropWallMesh.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.castShadow = false;
      child.receiveShadow = false;
    }
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'museum_drop_wall'),
    object: museumDropWallMesh,
    fallbackColorHex: 0xffcc23,
    isDynamicTransform: true,
  });

  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'museum_vault'),
    object: requireNode(pfScene, 'Museum_VaultLED'),
    fallbackColorHex: 0x38eaff,
    isDynamicTransform: false,
  });

  const batcaveInnerIndex = requireLampIndex(lampIndices, 'batcave_inner');
  lampEntries.push({
    lampIndex: batcaveInnerIndex,
    object: requireNode(pfScene, 'Batcave_InnerLED'),
    fallbackColorHex: 0x38bdf8,
    isDynamicTransform: false,
  });
  lightPools.push({
    lampIndex: batcaveInnerIndex,
    x: BATMAN_TABLE.batcaveRamp.entrySensor.x,
    yHeight: 0.0017,
    z: BATMAN_TABLE.batcaveRamp.entrySensor.y,
    radius: 0.088,
    baseColorHex: 0x38bdf8,
    weight: 0.2,
  });

  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'joker_left_eye'),
    object: requireNode(pfScene, 'JokerLED_leftEye'),
    fallbackColorHex: 0xffdb1e,
    isDynamicTransform: false,
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'joker_right_eye'),
    object: requireNode(pfScene, 'JokerLED_rightEye'),
    fallbackColorHex: 0xffdb1e,
    isDynamicTransform: false,
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'joker_mouth'),
    object: requireNode(pfScene, 'JokerLED_mouth'),
    fallbackColorHex: 0xff332d,
    isDynamicTransform: false,
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'shoot_again'),
    object: requireNode(pfScene, 'ShootAgain_LED'),
    fallbackColorHex: 0xff3d1e,
    isDynamicTransform: false,
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'mystery_scoop'),
    object: requireNode(pfScene, 'Mystery_ScoopLED'),
    fallbackColorHex: 0x38f4a8,
    isDynamicTransform: false,
  });
  lampEntries.push({
    lampIndex: requireLampIndex(lampIndices, 'skill_shot_sign'),
    object: requireNode(pfScene, 'SkillShot_Sign'),
    fallbackColorHex: 0xffd823,
    isDynamicTransform: false,
  });

  playfieldRoot.updateMatrixWorld(true);
  const lampBatch = buildLampBatch({
    root: playfieldRoot,
    lampCount: BATMAN_LAMP_SCHEMA.count,
    lamps: lampEntries,
    lightPools,
    castShadowOnStatic: true,
  });

  // Bake vertex colors & merge all remaining static playfield geometry into 3 draw calls!
  const isPlayfieldProtected = (obj: THREE.Object3D): boolean => {
    const n = obj.name;
    if (
      n === 'Flipper_Left' ||
      n === 'Flipper_Right' ||
      n === 'Batcave_Diverter' ||
      n === 'Museum_DropWall' ||
      n === 'Playfield_ArtDeck' ||
      n === 'Joker_RampFace' ||
      n === 'Museum_Facade' ||
      n === 'Pinball_Steel' ||
      n.startsWith('DropTarget_') ||
      n.startsWith('Batman_ActiveBall_') ||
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

  // Ensure Batman's wireform return ramps, steel rails & chrome hardware route to gleaming Studio Chrome MatCap
  for (const steelNode of [
    'Batcave_ReturnLeft',
    'Batcave_ReturnRight',
    'TopArch_Rail',
    'Playfield_ChromeRails',
    'Wireform_Stanchions',
    'Rollover_Wires',
    'Batcave_ChromeHardware',
    'Joker_ChromeHardware',
    'Post_ChromeCaps',
  ]) {
    overrideNodeStandardMaterial(pfScene, steelNode, {
      colorHex: 0xeef4ff,
      metalness: 0.95,
      roughness: 0.14,
    });
  }
  for (const brassNode of ['Axis_Rails', 'Shooter_Gate']) {
    overrideNodeStandardMaterial(pfScene, brassNode, {
      colorHex: 0xf0cc62,
      metalness: 0.95,
      roughness: 0.16,
    });
  }

  bakeSubtreeMaterialsToVertexColors(pfScene, {
    shouldSkip: (obj) =>
      isPlayfieldProtected(obj) ||
      (obj instanceof THREE.Mesh && obj.material === shooterAcrylicMat),
    sharedSolidToonMat: sharedSolidMat,
    sharedChromeVertexMat,
  });

  pfScene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh) || !obj.visible) return;
    if (obj.material === shooterAcrylicMat) {
      obj.castShadow = false;
      obj.receiveShadow = false;
      obj.renderOrder = 3;
      return;
    }
    if (obj.material === sharedSolidMat || obj.material === sharedChromeVertexMat) {
      let cur: THREE.Object3D | null = obj.parent;
      while (cur && cur !== pfScene) {
        if (
          cur === leftFlipperPivot ||
          cur === rightFlipperPivot ||
          cur === batcaveDiverterPivot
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

  mergeStaticMeshes(pfScene, isPlayfieldProtected);

  return {
    artDeckMesh,
    artDeckMat,
    jokerFaceMat,
    museumFaceMat,
    shooterAcrylicMat,
    pinballProto,
    ballPool,
    leftFlipperPivot,
    rightFlipperPivot,
    museumDropWallMesh,
    museumDropWallBaseY,
    batcaveDiverterPivot,
    lampBatch,
  };
}

/**
 * Declarative Two-Tier Visual Manifest for Machine #2 (Data East Batman 1991) consumed by `UnifiedMachineLoader`.
 */
export const BATMAN_VISUAL_MANIFEST: UnifiedMachineVisualManifest = {
  id: 'batman_1991',
  cabinetModelUrl: '/assets/models/batman_cabinet.glb',
  playfieldModelUrl: '/assets/models/batman_playfield.glb',
  textures: {
    backglassUrl: '/assets/textures/batman/backglass_translite.webp',
    sidesUrl: '/assets/textures/batman/cabinet_sides.webp',
    frontUrl: '/assets/textures/batman/cabinet_front.webp',
    apronUrl: '/assets/textures/batman/apron.webp',
    playfieldPreviewUrl: '/assets/textures/batman/playfield_preview.webp',
    playfieldFullUrl: '/assets/textures/batman/playfield.webp',
    extraTextures: {
      jokerRamp: { url: '/assets/textures/batman/joker_ramp.webp', flipY: true },
      flugelheimFacade: { url: '/assets/textures/batman/flugelheim_facade.webp', flipY: true },
    },
  },
  playfieldHeightY: BATMAN_TABLE.playfieldHeightY,
  tiltRad: BATMAN_TABLE.tiltRad,
  playfieldWidth: BATMAN_TABLE.width,
  playfieldLength: BATMAN_TABLE.length,
  ballRadius: BATMAN_TABLE.ballRadius,
  ballsPerGame: BATMAN_TABLE.ballsPerGame,
  plungerRestZ: BATMAN_TABLE.plunger.restY,
  plungerMaxPull: BATMAN_TABLE.plunger.maxPullDistance,
  backboxTransliteTintHex: 0xf6f4ee,
  sideFallbackColorHex: 0x0d101c,
  playfieldFallbackColorHex: 0x101420,
  attractAccentColorHex: 0xfbbf24,
  attractSecondaryColorHex: 0x8b5cf6,
  cabinetTrimOverrides: [
    { nodeName: 'Cabinet_SideRails', colorHex: 0x161a26, metalness: 0 },
    { nodeName: 'Cabinet_LockdownBar', colorHex: 0x161a26, metalness: 0 },
    { nodeName: 'Backbox_Bezels', colorHex: 0x161a26, metalness: 0 },
  ],
  lampSchema: BATMAN_LAMP_SCHEMA,
  buildFullPlayController(ctx: FullPlayBuildContext): FullPlayRigController {
    const manifestId = this.id;
    const built = setupBatmanPlayfield(
      ctx.playfieldScene,
      ctx.playfieldRoot,
      ctx.playfieldFullTex,
      ctx.extraTextures.jokerRamp ?? null,
      ctx.extraTextures.flugelheimFacade ?? null,
    );
    ctx.registerOwnedMaterial(built.artDeckMat);
    ctx.registerOwnedMaterial(built.jokerFaceMat);
    ctx.registerOwnedMaterial(built.museumFaceMat);
    ctx.registerOwnedMaterial(built.shooterAcrylicMat);
    for (const item of built.ballPool) {
      ctx.registerOwnedGeometry(item.shadowMesh.geometry);
      ctx.registerOwnedMaterial(item.shadowMat);
    }

    const halfWidth = BATMAN_TABLE.width * 0.5;
    const halfLength = BATMAN_TABLE.length * 0.5;
    let diverterAngle = -0.34;

    return {
      lampBatch: built.lampBatch,
      syncDynamicMeshes(hub, dt) {
        const payload = hub.machines?.[manifestId] ?? hub.machines?.batman_1991;
        const p = payload?.kind === 'batman_1991' ? payload.physics : hub.machine2Physics;
        if (!p) return;

        for (let i = 0; i < built.ballPool.length; i++) {
          const item = built.ballPool[i];
          const b = p.balls[i];
          if (b && b.visible) {
            const ballHeight = Math.max(0, b.height);
            item.mesh.visible = true;
            item.mesh.position.set(b.x, ballHeight + BATMAN_TABLE.ballRadius, b.y);
            item.shadowMesh.visible = true;

            // Solid inclined skee-ball Joker_RampFace deck vs open elevated Batcave wireforms & clear Axis ramp
            const onJokerDeck = b.layer === 'joker_ramp' && b.y <= -0.075;
            const surfaceY = onJokerDeck ? ballHeight : 0;
            const surfaceSlopeX = onJokerDeck ? JOKER_RAMP_SLOPE_RAD : 0;
            const surfaceMeshY = onJokerDeck
              ? Math.max(surfaceY, 0.0365 + (-0.261 - b.y) * (0.068 / 0.35))
              : 0;

            updateBallContactShadow(
              item.shadowMesh,
              item.shadowMat,
              b.x,
              b.y,
              ballHeight,
              surfaceY,
              halfWidth,
              halfLength,
              BATMAN_TABLE.ballRadius,
              0.92,
              surfaceSlopeX,
              surfaceMeshY,
            );
          } else {
            item.mesh.visible = false;
            item.shadowMesh.visible = false;
          }
        }

        built.leftFlipperPivot.rotation.y = -p.leftFlipperAngle;
        built.rightFlipperPivot.rotation.y = -p.rightFlipperAngle;

        built.museumDropWallMesh.position.y =
          built.museumDropWallBaseY - p.museumWallDropAmount * 0.036;

        const targetDivAngle = p.diverterSide === 'left' ? -0.36 : 0.36;
        diverterAngle += (targetDivAngle - diverterAngle) * Math.min(1, dt * 14);
        built.batcaveDiverterPivot.rotation.y = diverterAngle;
      },
    };
  },
};
