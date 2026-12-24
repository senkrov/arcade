import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TABLE } from '../config/tableLayout';
import { BATMAN_TABLE } from '../tables/batmanLayout';

interface GltfNode {
  name?: string;
  mesh?: number;
  translation?: [number, number, number];
  rotation?: [number, number, number, number];
}

interface GltfJson {
  nodes?: GltfNode[];
  meshes?: Array<{
    name?: string;
    primitives: Array<{ attributes: Record<string, number> }>;
  }>;
}

function readGlbJson(relPath: string): GltfJson {
  const fullPath = path.resolve(process.cwd(), relPath);
  expect(fs.existsSync(fullPath)).toBe(true);
  const buf = fs.readFileSync(fullPath);
  expect(buf.toString('utf8', 0, 4)).toBe('glTF');
  const jsonChunkLen = buf.readUInt32LE(12);
  return JSON.parse(buf.subarray(20, 20 + jsonChunkLen).toString('utf8')) as GltfJson;
}

function findNode(gltf: GltfJson, name: string): GltfNode {
  const node = (gltf.nodes ?? []).find((n) => n.name === name);
  expect(node, `Missing GLB node "${name}"`).toBeDefined();
  return node!;
}

function readWebpDimensions(fullPath: string): { width: number; height: number } {
  const buf = fs.readFileSync(fullPath);
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
  expect(buf.toString('ascii', 8, 12)).toBe('WEBP');
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ') {
    expect(buf[23]).toBe(0x9d);
    expect(buf[24]).toBe(0x01);
    expect(buf[25]).toBe(0x2a);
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
  throw new Error(`Unsupported WebP chunk "${chunk}" in ${fullPath}`);
}

describe('Blender GLB Assets — 1:1 Alignment & Pure Full-Bleed Cabinet Contract', () => {
  it('exports cabinet.glb with pure full-bleed backbox translite, molded speaker grille, zero side monitor wings, zero lower backbox screen, skeuomorphic ball tray, and plunger assembly', () => {
    const gltf = readGlbJson('public/assets/models/cabinet.glb');

    const pfFrame = findNode(gltf, 'Cabinet_Playfield_Frame');
    expect(pfFrame.translation?.[1]).toBeCloseTo(TABLE.playfieldHeightY, 4);

    for (const uvNodeName of [
      'Backbox_Translite',
      'Cabinet_SideArt_Left',
      'Cabinet_SideArt_Right',
      'Cabinet_FrontArt',
      'Cabinet_ApronArt',
    ]) {
      const node = findNode(gltf, uvNodeName);
      expect(node.mesh).toBeDefined();
      expect(gltf.meshes?.[node.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    }

    // Verify all bolted-on side consoles & duplicate lower backbox screens are removed!
    for (const removedNode of [
      'SideConsole_Root',
      'LeftConsole_Root',
      'SideConsole_Screen',
      'LeftConsole_Screen',
      'Backbox_Screen',
    ]) {
      expect((gltf.nodes ?? []).find((n) => n.name === removedNode)).toBeUndefined();
    }

    findNode(gltf, 'Backbox_Root');
    findNode(gltf, 'Backbox_SpeakerGrille');
    findNode(gltf, 'BallTray_Root');
    findNode(gltf, 'BallTray_Glass');
    findNode(gltf, 'Cabinet_Glass');

    const plungerRod = findNode(gltf, 'Plunger_Rod');
    expect(plungerRod.translation?.[0]).toBeCloseTo(TABLE.plunger.x, 4);
    expect(plungerRod.translation?.[1]).toBeCloseTo(TABLE.ballRadius, 4);
    expect(plungerRod.translation?.[2]).toBeCloseTo(TABLE.plunger.restY, 4);

    const plungerSpring = findNode(gltf, 'Plunger_Spring');
    expect(plungerSpring.translation?.[0]).toBeCloseTo(TABLE.plunger.x, 4);
  });

  it('exports playfield_parts.glb aligned 1:1 with tableSpec.json physics coordinates', () => {
    const gltf = readGlbJson('public/assets/models/playfield_parts.glb');

    // Flippers exact pivot sync
    const leftFlipper = findNode(gltf, 'Flipper_Left');
    expect(leftFlipper.translation?.[0]).toBeCloseTo(TABLE.flippers.left.pivotX, 4);
    expect(leftFlipper.translation?.[2]).toBeCloseTo(TABLE.flippers.left.pivotY, 4);

    const rightFlipper = findNode(gltf, 'Flipper_Right');
    expect(rightFlipper.translation?.[0]).toBeCloseTo(TABLE.flippers.right.pivotX, 4);
    expect(rightFlipper.translation?.[2]).toBeCloseTo(TABLE.flippers.right.pivotY, 4);

    // Pop bumpers exact center & layer elevation sync (4 Attack + 3 Launch Deck)
    expect(TABLE.bumpers.length).toBe(7);
    for (const b of TABLE.bumpers) {
      const node = findNode(gltf, `Bumper_${b.id}`);
      const expectedY = b.layer === 'launch_deck' ? TABLE.launchDeck.height : 0;
      expect(node.translation?.[0]).toBeCloseTo(b.x, 4);
      expect(node.translation?.[1] ?? 0).toBeCloseTo(expectedY, 4);
      expect(node.translation?.[2]).toBeCloseTo(b.y, 4);
      findNode(gltf, `BumperCap_${b.id}`);
      findNode(gltf, `BumperRing_${b.id}`);
    }

    // 4 Slingshots & Upper Rebounders
    expect(TABLE.slingshots.length).toBe(4);
    for (const s of TABLE.slingshots) {
      findNode(gltf, `SlingshotCap_${s.id}`);
    }

    // 9 Yellow Drop targets exact center & height sync
    for (const bank of TABLE.dropTargetBanks) {
      for (const t of bank.targets) {
        const node = findNode(gltf, `DropTarget_${t.id}`);
        expect(node.translation?.[0]).toBeCloseTo(t.x, 4);
        expect(node.translation?.[1]).toBeCloseTo(0.011, 4);
        expect(node.translation?.[2]).toBeCloseTo(t.y, 4);
      }
    }

    // 13 Standup targets & LEDs
    expect(TABLE.standupTargets.length).toBe(13);
    for (const t of TABLE.standupTargets) {
      const node = findNode(gltf, `StandupTarget_${t.id}`);
      expect(node.translation?.[0]).toBeCloseTo(t.x, 4);
      expect(node.translation?.[1]).toBeCloseTo(0.01, 4);
      expect(node.translation?.[2]).toBeCloseTo(t.y, 4);
      findNode(gltf, `StandupLED_${t.id}`);
    }

    // 18 Rollover LEDs exact center & layer elevation sync
    expect(TABLE.rolloverLanes.length).toBe(18);
    for (const lane of TABLE.rolloverLanes) {
      const node = findNode(gltf, `RolloverLED_${lane.id}`);
      const expectedY = lane.layer === 'launch_deck' ? TABLE.launchDeck.height + 0.002 : 0.002;
      expect(node.translation?.[0]).toBeCloseTo(lane.x, 4);
      expect(node.translation?.[1]).toBeCloseTo(expectedY, 4);
      expect(node.translation?.[2]).toBeCloseTo(lane.y, 4);
    }

    // 2 White Flag Spinners exact frame & pivot sync
    expect(TABLE.spinners.length).toBe(2);
    for (const sp of TABLE.spinners) {
      const frame = findNode(gltf, `SpinnerFrame_${sp.id}`);
      expect(frame.translation?.[0]).toBeCloseTo(sp.x, 4);
      expect(frame.translation?.[2]).toBeCloseTo(sp.y, 4);
      findNode(gltf, `SpinnerFlag_${sp.id}`);
    }

    // Center Post Blocker & Re-Deploy LED
    const centerPost = findNode(gltf, 'CenterPost_Blocker');
    expect(centerPost.translation?.[0]).toBeCloseTo(TABLE.centerPost.x, 4);
    expect(centerPost.translation?.[1]).toBeCloseTo(0.011, 4);
    expect(centerPost.translation?.[2]).toBeCloseTo(TABLE.centerPost.y, 4);

    const redeployLed = findNode(gltf, 'ReDeploy_LED');
    expect(redeployLed.translation?.[0]).toBeCloseTo(TABLE.redeployLed.x, 4);
    expect(redeployLed.translation?.[1]).toBeCloseTo(0.0025, 4);
    expect(redeployLed.translation?.[2]).toBeCloseTo(TABLE.redeployLed.y, 4);

    // 3 Wormholes, Gravity Well Core, Hyperspace Chute & 4 Bars, Black Hole, 2 Kickbacks
    expect(TABLE.wormholes.length).toBe(3);
    for (const w of TABLE.wormholes) {
      const wNode = findNode(gltf, `WormholeLED_${w.id}`);
      expect(wNode.translation?.[0]).toBeCloseTo(w.x, 4);
      expect(wNode.translation?.[1]).toBeCloseTo(0.0025, 4);
      expect(wNode.translation?.[2]).toBeCloseTo(w.y, 4);
    }

    const gwCore = findNode(gltf, 'GravityWell_CoreLED');
    expect(gwCore.translation?.[0]).toBeCloseTo(TABLE.kickouts.gravityWell.x, 4);
    expect(gwCore.translation?.[1]).toBeCloseTo(0.0028, 4);
    expect(gwCore.translation?.[2]).toBeCloseTo(TABLE.kickouts.gravityWell.y, 4);

    findNode(gltf, 'Hyperspace_Hood');
    for (let i = 0; i < TABLE.kickouts.hyperspace.ledPositions.length; i++) {
      const pos = TABLE.kickouts.hyperspace.ledPositions[i];
      const hsLed = findNode(gltf, `Hyperspace_LED_${i}`);
      expect(hsLed.translation?.[0]).toBeCloseTo(pos.x, 4);
      expect(hsLed.translation?.[2]).toBeCloseTo(pos.y, 4);
    }

    const blackHole = findNode(gltf, 'BlackHole_LED');
    expect(blackHole.translation?.[0]).toBeCloseTo(TABLE.kickouts.blackHole.x, 4);
    expect(blackHole.translation?.[1]).toBeCloseTo(0.0025, 4);
    expect(blackHole.translation?.[2]).toBeCloseTo(TABLE.kickouts.blackHole.y, 4);

    for (const kb of TABLE.kickbacks) {
      const kbNode = findNode(gltf, `KickbackLED_${kb.id}`);
      expect(kbNode.translation?.[0]).toBeCloseTo(kb.x, 4);
      expect(kbNode.translation?.[1]).toBeCloseTo(0.0025, 4);
      expect(kbNode.translation?.[2]).toBeCloseTo(kb.y, 4);
    }

    // UV-mapped art deck, 16 outer + 9 inner center rings, elevated Launch Ramp & Launch Mini-Deck
    const artDeck = findNode(gltf, 'Playfield_ArtDeck');
    expect(artDeck.mesh).toBeDefined();
    expect(gltf.meshes?.[artDeck.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    for (let i = 0; i < TABLE.centerRings.outerCount; i++) {
      findNode(gltf, `CenterRingLED_${i}`);
    }
    for (let i = 0; i < TABLE.centerRings.innerCount; i++) {
      findNode(gltf, `InnerRingLED_${i}`);
    }
    expect(TABLE.sideCheeks.length).toBe(5);
    expect(TABLE.guideIslands.length).toBe(7);
    expect(TABLE.posts.length).toBe(13);
    findNode(gltf, 'Playfield_TopArch');
    findNode(gltf, 'Playfield_GuideIslands');
    findNode(gltf, 'Playfield_CrimsonRails');
    findNode(gltf, 'Playfield_SideCheeks');
    findNode(gltf, 'Playfield_SideCheekCaps');
    findNode(gltf, 'Post_Bodies');
    findNode(gltf, 'Post_Caps');
    findNode(gltf, 'Ramp_Left_Deck');
    findNode(gltf, 'Ramp_Left_Stripes');
    findNode(gltf, 'Ramp_Left_RailLeft');
    findNode(gltf, 'Ramp_Left_RailRight');
    findNode(gltf, 'Ramp_LED_0');
    findNode(gltf, 'Ramp_LED_1');
    findNode(gltf, 'Ramp_LED_2');

    const launchDeck = findNode(gltf, 'LaunchDeck_Platform');
    expect(launchDeck.translation?.[1]).toBeCloseTo(TABLE.launchDeck.height, 4);

    const dropHole = findNode(gltf, 'LaunchDeck_DropHole');
    expect(dropHole.translation?.[0]).toBeCloseTo(TABLE.launchDeck.dropHole.x, 4);
    expect(dropHole.translation?.[1]).toBeCloseTo(TABLE.launchDeck.height, 4);
    expect(dropHole.translation?.[2]).toBeCloseTo(TABLE.launchDeck.dropHole.y, 4);

    findNode(gltf, 'Pinball_Steel');

    // Verify authentic Space Cadet playfield & cabinet WebP textures + exact Phase 2.5 / Phase 3 resolutions
    const scExpectedDims: Array<[string, number, number]> = [
      ['playfield.webp', 2048, 4096],
      ['playfield_preview.webp', 512, 1024],
      ['backglass_translite.webp', 1024, 1024],
      ['cabinet_sides.webp', 1024, 512],
      ['cabinet_front.webp', 1024, 512],
      ['apron.webp', 1024, 512],
    ];
    for (const [texFile, expW, expH] of scExpectedDims) {
      const pfTexPath = path.resolve(process.cwd(), 'public/assets/textures/space_cadet', texFile);
      expect(fs.existsSync(pfTexPath), `Missing texture ${texFile}`).toBe(true);
      const dims = readWebpDimensions(pfTexPath);
      expect(dims, `Unexpected dimensions for space_cadet/${texFile}`).toEqual({ width: expW, height: expH });
    }
    const scPreviewBytes = fs.statSync(
      path.resolve(process.cwd(), 'public/assets/textures/space_cadet/playfield_preview.webp'),
    ).size;
    expect(scPreviewBytes).toBeGreaterThan(0);
    expect(scPreviewBytes).toBeLessThan(60 * 1024);
    const scPngs = fs
      .readdirSync(path.resolve(process.cwd(), 'public/assets/textures/space_cadet'))
      .filter((f) => f.endsWith('.png'));
    expect(scPngs).toEqual([]);
  });

  it('exports arcade_room.glb with dual side-by-side cabinet mats and clean room geometry', () => {
    const gltf = readGlbJson('public/assets/models/arcade_room.glb');
    findNode(gltf, 'Arcade_Room_Root');
    findNode(gltf, 'Room_FloorSlab');
    findNode(gltf, 'Room_MachineMat_0');
    findNode(gltf, 'Room_MachineMat_1');
    findNode(gltf, 'Room_MachineMatBorder_0');
    findNode(gltf, 'Room_MachineMatBorder_1');
    findNode(gltf, 'Room_NeonStripBay_0');
    findNode(gltf, 'Room_NeonStripBay_1');
    findNode(gltf, 'Room_BackWall');
  });

  it('exports batman_cabinet.glb and batman_playfield.glb aligned 1:1 with batman_layout.json with pure full-bleed translite and all UV textures', () => {
    const cabGltf = readGlbJson('public/assets/models/batman_cabinet.glb');
    const pfFrame = findNode(cabGltf, 'Cabinet_Playfield_Frame');
    expect(pfFrame.translation?.[1]).toBeCloseTo(BATMAN_TABLE.playfieldHeightY, 4);

    for (const uvNodeName of [
      'Backbox_Translite',
      'Batman_SideArt_Left',
      'Batman_SideArt_Right',
      'Batman_FrontArt',
      'Batman_ApronArt',
    ]) {
      const node = findNode(cabGltf, uvNodeName);
      expect(node.mesh).toBeDefined();
      expect(cabGltf.meshes?.[node.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    }

    for (const removedNode of [
      'SideConsole_Root',
      'LeftConsole_Root',
      'SideConsole_Screen',
      'LeftConsole_Screen',
      'Batman_DMD_Screen',
    ]) {
      expect((cabGltf.nodes ?? []).find((n) => n.name === removedNode)).toBeUndefined();
    }

    findNode(cabGltf, 'Backbox_Root');
    findNode(cabGltf, 'Backbox_SpeakerGrille');
    findNode(cabGltf, 'BallTray_Root');
    findNode(cabGltf, 'Plunger_Rod');
    findNode(cabGltf, 'Plunger_Spring');

    const pfGltf = readGlbJson('public/assets/models/batman_playfield.glb');
    const leftFlipper = findNode(pfGltf, 'Flipper_Left');
    expect(leftFlipper.translation?.[0]).toBeCloseTo(BATMAN_TABLE.flippers.left.pivotX, 4);
    expect(leftFlipper.translation?.[2]).toBeCloseTo(BATMAN_TABLE.flippers.left.pivotY, 4);

    const rightFlipper = findNode(pfGltf, 'Flipper_Right');
    expect(rightFlipper.translation?.[0]).toBeCloseTo(BATMAN_TABLE.flippers.right.pivotX, 4);
    expect(rightFlipper.translation?.[2]).toBeCloseTo(BATMAN_TABLE.flippers.right.pivotY, 4);

    const dropWall = findNode(pfGltf, 'Museum_DropWall');
    expect(dropWall.translation?.[0]).toBeCloseTo(BATMAN_TABLE.flugelheimMuseum.dropWall.x, 4);
    expect(dropWall.translation?.[2]).toBeCloseTo(BATMAN_TABLE.flugelheimMuseum.dropWall.y, 4);

    for (const uvPfNode of ['Playfield_ArtDeck', 'Joker_RampFace', 'Museum_Facade']) {
      const node = findNode(pfGltf, uvPfNode);
      expect(node.mesh).toBeDefined();
      expect(pfGltf.meshes?.[node.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    }

    findNode(pfGltf, 'Batcave_Diverter');
    findNode(pfGltf, 'Batcave_Emblem');
    findNode(pfGltf, 'JokerLED_leftEye');
    findNode(pfGltf, 'JokerLED_rightEye');
    findNode(pfGltf, 'JokerLED_mouth');
    findNode(pfGltf, 'Pinball_Steel');

    // Verify all UV-mapped 1991 Batman WebP texture slots + Phase 2.5 / Phase 3 resolutions
    const batmanExpectedDims: Array<[string, number, number]> = [
      ['playfield.webp', 2048, 4096],
      ['playfield_preview.webp', 512, 1024],
      ['backglass_translite.webp', 1024, 1024],
      ['cabinet_sides.webp', 1024, 512],
      ['cabinet_front.webp', 1024, 512],
      ['apron.webp', 1024, 512],
      ['joker_ramp.webp', 1024, 2048],
      ['flugelheim_facade.webp', 1024, 1024],
    ];
    for (const [texFile, expW, expH] of batmanExpectedDims) {
      const full = path.resolve(process.cwd(), 'public/assets/textures/batman', texFile);
      expect(fs.existsSync(full), `Missing texture ${texFile}`).toBe(true);
      const dims = readWebpDimensions(full);
      expect(dims, `Unexpected dimensions for batman/${texFile}`).toEqual({ width: expW, height: expH });
    }
    const batmanPreviewBytes = fs.statSync(
      path.resolve(process.cwd(), 'public/assets/textures/batman/playfield_preview.webp'),
    ).size;
    expect(batmanPreviewBytes).toBeGreaterThan(0);
    expect(batmanPreviewBytes).toBeLessThan(60 * 1024);
    const batmanPngs = fs
      .readdirSync(path.resolve(process.cwd(), 'public/assets/textures/batman'))
      .filter((f) => f.endsWith('.png'));
    expect(batmanPngs).toEqual([]);
  });

  it('exports galaga_cabinet.glb (< 350 KB) with upright CRT, bezel, marquee, dual-atlas side art, control panel, kinematic joystick/fire controls, and Sharp-YUV WebP textures', () => {
    const glbPath = path.resolve(process.cwd(), 'public/assets/models/galaga_cabinet.glb');
    expect(fs.existsSync(glbPath)).toBe(true);
    const glbBytes = fs.statSync(glbPath).size;
    expect(glbBytes).toBeGreaterThan(20 * 1024);
    expect(glbBytes).toBeLessThan(350 * 1024);

    const gltf = readGlbJson('public/assets/models/galaga_cabinet.glb');
    findNode(gltf, 'Galaga_Cabinet_Root');
    findNode(gltf, 'Galaga_CabinetShell');
    findNode(gltf, 'Galaga_TMolding');
    findNode(gltf, 'Galaga_CoinDoorFrame');
    findNode(gltf, 'Galaga_CoinSlots');
    findNode(gltf, 'Joystick_Pivot');
    findNode(gltf, 'Joystick_Shaft');
    findNode(gltf, 'Joystick_Balltop');
    findNode(gltf, 'FireButton_Cap');

    for (const uvNodeName of [
      'Marquee_Translite',
      'CRT_BezelArt',
      'CRT_Screen',
      'ControlPanel_Art',
      'Cabinet_FrontArt',
      'Cabinet_SideArt_Left',
      'Cabinet_SideArt_Right',
    ]) {
      const node = findNode(gltf, uvNodeName);
      expect(node.mesh).toBeDefined();
      expect(gltf.meshes?.[node.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    }

    const galagaExpectedDims: Array<[string, number, number]> = [
      ['marquee.webp', 1024, 512],
      ['cabinet_sides.webp', 1024, 1024],
      ['cabinet_front.webp', 1024, 1024],
      ['bezel.webp', 1024, 1024],
      ['control_panel.webp', 1024, 512],
    ];
    for (const [texFile, expW, expH] of galagaExpectedDims) {
      const full = path.resolve(process.cwd(), 'public/assets/textures/galaga', texFile);
      expect(fs.existsSync(full), `Missing Galaga texture ${texFile}`).toBe(true);
      const dims = readWebpDimensions(full);
      expect(dims, `Unexpected dimensions for galaga/${texFile}`).toEqual({ width: expW, height: expH });
    }
    const galagaPngs = fs
      .readdirSync(path.resolve(process.cwd(), 'public/assets/textures/galaga'))
      .filter((f) => f.endsWith('.png'));
    expect(galagaPngs).toEqual([]);
  });

  it('exports video_poker_cabinet.glb (< 350 KB) with landscape 4:3 CRT, bezel, marquee, dual-atlas side art, control panel, 9 kinematic casino deck buttons, and Sharp-YUV WebP textures', () => {
    const glbPath = path.resolve(process.cwd(), 'public/assets/models/video_poker_cabinet.glb');
    expect(fs.existsSync(glbPath)).toBe(true);
    const glbBytes = fs.statSync(glbPath).size;
    expect(glbBytes).toBeGreaterThan(20 * 1024);
    expect(glbBytes).toBeLessThan(350 * 1024);

    const gltf = readGlbJson('public/assets/models/video_poker_cabinet.glb');
    findNode(gltf, 'VideoPoker_Cabinet_Root');
    findNode(gltf, 'VP_CabinetShell');
    findNode(gltf, 'VP_TMolding');
    findNode(gltf, 'VP_CoinDoorFrame');
    findNode(gltf, 'VP_CoinSlots');

    for (const btnName of [
      'BtnCap_Hold1',
      'BtnCap_Hold2',
      'BtnCap_Hold3',
      'BtnCap_Hold4',
      'BtnCap_Hold5',
      'BtnCap_CashOut',
      'BtnCap_BetOne',
      'BtnCap_MaxBet',
      'BtnCap_DealDraw',
    ]) {
      findNode(gltf, btnName);
    }

    for (const uvNodeName of [
      'Marquee_Translite',
      'CRT_BezelArt',
      'CRT_Screen',
      'ControlPanel_Art',
      'Cabinet_FrontArt',
      'Cabinet_SideArt_Left',
      'Cabinet_SideArt_Right',
    ]) {
      const node = findNode(gltf, uvNodeName);
      expect(node.mesh).toBeDefined();
      expect(gltf.meshes?.[node.mesh!]?.primitives[0].attributes.TEXCOORD_0).toBeDefined();
    }

    const vpExpectedDims: Array<[string, number, number]> = [
      ['marquee.webp', 1024, 512],
      ['cabinet_sides.webp', 1024, 1024],
      ['cabinet_front.webp', 1024, 1024],
      ['bezel.webp', 1024, 1024],
      ['control_panel.webp', 1024, 512],
    ];
    for (const [texFile, expW, expH] of vpExpectedDims) {
      const full = path.resolve(process.cwd(), 'public/assets/textures/video_poker', texFile);
      expect(fs.existsSync(full), `Missing Video Poker texture ${texFile}`).toBe(true);
      const dims = readWebpDimensions(full);
      expect(dims, `Unexpected dimensions for video_poker/${texFile}`).toEqual({
        width: expW,
        height: expH,
      });
    }
    const vpPngs = fs
      .readdirSync(path.resolve(process.cwd(), 'public/assets/textures/video_poker'))
      .filter((f) => f.endsWith('.png'));
    expect(vpPngs).toEqual([]);
  });
});
