# Arcade — Machine Clone & Original Table SDK Blueprint

This blueprint documents the end-to-end engineering workflow for adding **Machine #3+** (whether a classic solid-state/DMD recreation such as *Medieval Madness* or *Attack from Mars*, an upright `arcade-crt` cabinet, or an original house-style table) to **Arcade** (`arcade.senkrov.com`) with **zero engine boilerplate**, **deterministic 240 Hz physics**, **`<= 45` Play View draw calls** (`<= 15` on `arcade-crt`), and **16× lobby VRAM reduction** per unplayed cabinet.

---

## 1. Architecture Overview: Two-Tier Lobby & Live Hydration

Arcade decouples **lobby presence** from **active gameplay** across both WebGL (`src/scene/UnifiedMachineLoader.ts`, `src/scene/ArcadeScene.ts`) and Rapier2D (`src/machines/ArcadeHub.ts`). Every registered cabinet in `MACHINE_REGISTRY` transitions dynamically between two resource tiers:

```mermaid
stateDiagram-v2
    [*] --> ATTRACT_SHELL: Boot bay via createTwoTierMachineRig()
    ATTRACT_SHELL --> HYDRATING: Focus / Select / Deep-Link (hydratePlayRig)
    HYDRATING --> ATTRACT_SHELL: Evicted mid-load (monotonic hydrationGen guard)
    HYDRATING --> FULL_PLAY_RIG: Playfield GLB + 2K/4K WebP + LampBatch ready
    FULL_PLAY_RIG --> ATTRACT_SHELL: LRU eviction when IDLE & unpinned (downgradeToShell)
    FULL_PLAY_RIG --> FULL_PLAY_RIG: Escape mid-ball (PINNED — live 240 Hz + LampBatch!)
    ATTRACT_SHELL --> DISPOSED: unmount() / dispose()
    FULL_PLAY_RIG --> DISPOSED: unmount() / dispose()
```

### Two-Tier Resource Profile

| Capability | `ATTRACT_SHELL` (`'SHELL'` Tier) | `FULL_PLAY_RIG` (`'FULL'` Tier) |
| :--- | :--- | :--- |
| **3D Models Loaded** | `<id>_cabinet.glb` only (`playfield.glb` skipped) | `<id>_cabinet.glb` + `<id>_playfield.glb` |
| **Playfield Texture** | `playfield_preview.webp` (`512×1024`, **`< 60 KB`** disk, `~2.67 MiB` mipmapped RGBA VRAM) | `playfield.webp` (`2048×4096`, `~42.67 MiB` RGBA VRAM) + optional `extraTextures` |
| **Playfield Shading** | 1 `PlaneGeometry` (`ArcadeShellPreviewMaterial`) w/ traveling attract wave (`1` draw call; `<= 5` shell art calls) | `Playfield_ArtDeck` (`ArcadeToonMaterial`) + `StaticBatcher` (`2–3` merged solid/chrome batches) |
| **Lamps & Light Pools** | Animated shader shimmer on preview plane (`0` lamp meshes) | 1-draw-call `LampBatch` (`RGBA32F` `DataTexture` + `ArcadeLampMaterial` + optional `LightPools`) |
| **Lobby Raycasting** | 1 invisible box `proxyHitbox` (`visible = true`, `material.visible = false`, `userData.machineId = id`, `0` draw calls) | Same O(N bays) 1-box `proxyHitbox` |
| **Apron Ball Tray** | Lightweight `SphereGeometry(ballRadius, 18, 14)` w/ shared `getStudioChromeMaterial()` | Same `BallTrayView` synced to live `ballsInTray` |
| **Physics & Ruleset** | Lightweight shell state (`HighScoreStore` + idle HUD + attract wave; **`0` `RAPIER.World` allocated** when `lazyPhysics: true`) | Hydrated `PinballMachineAdapter` stepping **240 Hz CCD Rapier2D** + `BaseTableStateMachine` |

### LRU Hydration Budget (`maxHydratedMachines`) & Unpaused `Escape` Pinning

1. **On-Demand Hydration & LRU Eviction (`maxHydratedMachines`, default `2`)**:
   - Focusing a bay in `ARCADE` view (`setFocusedMachineId`, `cycleFocus`), clicking its `proxyHitbox`, or deep-linking to `/play/<slug>` bumps that machine's monotonic `lastUsedSeq` and triggers `rig.hydratePlayRig()` + `hub.ensureMachineHydrated(id)`.
   - Whenever the number of hydrated (`'FULL'` + `'HYDRATING'`) bays exceeds `maxHydratedMachines`, the lowest-`lastUsedSeq` **unpinned `'IDLE'`** machine is evicted via `rig.downgradeToShell()`—disposing `playfield.webp`, `extraTextures`, `LampBatch`, and all table-owned playfield geometries/materials while preserving shared `ArcadeMaterialKit` singletons (**`0` VRAM leaks**).
   - A monotonic `hydrationGen` counter inside `TwoTierMachineRig` guarantees that if `downgradeToShell()` or `dispose()` is called while `hydratePlayRig()` is mid-flight, newly fetched GPU assets are immediately disposed and never mounted.
2. **Unpaused Live `Escape` Pinning**:
   - A machine is **PINNED** (exempt from LRU eviction in both `ArcadeScene` and `ArcadeHub`) whenever:
     - `id === activeMachineId` (in `PLAY` view),
     - `id === focusedMachineId` (in `ARCADE` view),
     - `machineState !== 'IDLE'` (`'PLAYING'`, `'BALL_SERVE_DELAY'`, or `'GAME_OVER'`), **or**
     - `awaitingNameEntry === true`.
   - Pressing `Escape` during a live ball (`stepBackToArcade()`) steps the camera back into the arcade hall **without pausing or downgrading the machine**: its 240 Hz Rapier world, chrome pinball, flippers, and `LampBatch` continue animating live in the background while the player browses or plays another bay until the run finishes and returns to `'IDLE'`.

---

## 2. Step 1 — Metric JSON Layout Schema (`0.56m × 1.10m`)

Every machine starts with a single declarative metric JSON layout (`src/tables/<id>_layout.json` + typed export `src/tables/<id>Layout.ts`). **Zero inline magic coordinates** belong in physics or scene code—TypeScript physics, headless Blender `.glb` generators, and Python Pillow `.webp` builders all read this exact file so colliders, 3D rails, and painted playfield inserts align 1:1.

### Coordinate Convention & Cross-Pipeline Mapping

- **Metric Envelope**: `width = 0.56` m (`halfWidth = 0.28`, `x ∈ [-0.28, +0.28]`), `length = 1.10` m (`halfLength = 0.55`, `y ∈ [-0.55, +0.55]`), `tiltDeg = 6.5`, `playfieldHeightY = 0.92`, `ballRadius = 0.0125..0.0145`, `drainY = 0.515`.
- **Axes**:
  - **`X` (`[-0.28 .. +0.28]`)**: `-X` is player's left; `+X` is player's right (shooter lane typically occupies `x ∈ [+0.230 .. +0.280]`, centering main playfield around `playfieldCenterX ≈ -0.0245`).
  - **`Y` (`[-0.55 .. +0.55]`)**: **`-Y` is the top arch**; **`+Y` is the bottom drain** (gravity pulls along `+Y` at `playfieldY = 0.74 m/s²`).
  - **`height` (`z` above playfield in meters)**: `0.0` on the main wood deck, `+0.032 .. +0.068` on elevated ramps/wireforms, and `< 0` (e.g., `-0.032`) inside underground subway tunnels.
- **Exact Cross-Tool Transforms**:
  - **Blender Z-up (`blender_scripts/common.py`)**: `pf_to_blender(px, py, h) -> (px, -py, h)`.
  - **Three.js `playfieldRoot` local (`export_yup=True`)**: `(px, h, py)` inside `playfieldRoot` tilted by `+tiltRad` around X at `(worldX, playfieldHeightY, 0)`.
  - **`2048×4096` Playfield Texture Pixels**:
    ```python
    u_px = ((x + spec["halfWidth"]) / spec["width"]) * 2048.0
    v_px = ((y + spec["halfLength"]) / spec["length"]) * 4096.0
    ```

### Canonical Layout JSON Structure

```json
{
  "id": "medieval_1997",
  "name": "MEDIEVAL MADNESS",
  "manufacturer": "WILLIAMS",
  "width": 0.56,
  "length": 1.1,
  "halfWidth": 0.28,
  "halfLength": 0.55,
  "tiltDeg": 6.5,
  "playfieldHeightY": 0.92,

  "shooterDividerX": 0.23,
  "shooterDividerHalfThick": 0.004,
  "shooterDividerTopY": -0.35,
  "shooterLaneCenterX": 0.257,
  "mainPlayfieldLeftX": -0.275,
  "mainPlayfieldRightX": 0.226,
  "playfieldCenterX": -0.0245,

  "ballRadius": 0.014,
  "ballsPerGame": 3,
  "drainY": 0.515,

  "plunger": {
    "x": 0.257,
    "restY": 0.445,
    "ballSpawnY": 0.418,
    "maxPullDistance": 0.075
  },
  "topArch": { "centerX": 0.0, "centerY": -0.33, "rx": 0.28, "ry": 0.218, "segments": 72 },
  "shooterGate": [
    { "x": 0.23, "y": -0.35 },
    { "x": 0.264, "y": -0.405 }
  ],

  "flippers": {
    "left":  { "pivotX": -0.134, "pivotY": 0.398, "length": 0.088, "baseRadius": 0.0115, "tipRadius": 0.0075, "restAngle": 0.46,  "activeAngle": -0.50 },
    "right": { "pivotX":  0.085, "pivotY": 0.398, "length": 0.088, "baseRadius": 0.0115, "tipRadius": 0.0075, "restAngle": -0.46, "activeAngle":  0.50 }
  },

  "popBumpers": [
    { "id": "jet_1", "x": 0.095, "y": -0.325, "radius": 0.022, "points": 15000, "color": 16742144, "emissive": 16733952 }
  ],
  "slingshots": [
    {
      "id": "slingshot_left",
      "side": "left",
      "vertices": [{ "x": -0.18, "y": 0.238 }, { "x": -0.18, "y": 0.305 }, { "x": -0.112, "y": 0.326 }],
      "kickNormal": { "x": 0.66, "y": -0.751 },
      "points": 10000,
      "color": 16765286,
      "emissive": 16755200
    }
  ],

  "peasantRamp": {
    "trackHalfWidth": 0.028,
    "railThickness": 0.005,
    "samplesPerSegment": 10,
    "entrySensor": { "x": -0.145, "y": -0.085, "radius": 0.028 },
    "entryMinUpwardSpeed": 0.22,
    "fallbackExitY": -0.06,
    "crestSensor": { "x": -0.145, "y": -0.295, "radius": 0.025 },
    "climbControlPoints": [
      { "x": -0.145, "y": -0.075, "height": 0.0 },
      { "x": -0.145, "y": -0.175, "height": 0.034 },
      { "x": -0.145, "y": -0.285, "height": 0.064 }
    ],
    "leftReturnControlPoints": [
      { "x": -0.145, "y": -0.285, "height": 0.064 },
      { "x": -0.205, "y": 0.045,  "height": 0.036 },
      { "x": -0.207, "y": 0.21,   "height": 0.012 }
    ],
    "leftExitDrop": { "x": -0.207, "y": 0.21, "vx": 0.0, "vy": 0.42 }
  },

  "standupBanks": [
    {
      "id": "catapult_bank",
      "name": "CATAPULT",
      "clearBonus": 500000,
      "strikeFaceProudOffset": 0.003,
      "targets": [
        { "id": "cat_1", "x": -0.255, "y": 0.06, "width": 0.032, "thickness": 0.01, "angle": 1.44, "points": 50000, "color": 16765286, "emissive": 16755200 }
      ]
    }
  ],
  "scoops": [
    { "id": "merlin_magic", "x": 0.168, "y": -0.195, "radius": 0.021, "holdSec": 0.55, "ejectVelocity": { "x": -0.58, "y": 0.68 } }
  ]
}
```

### Verifiable Shot Audit Angles & Geometry Rules

1. **One-Way Shooter Mouth Gate**: Define `shooterGate` (plus any raised shooter inner guide & mouth flare) in JSON so balls launched from `plunger.ballSpawnY` glide smoothly around the `72`-segment `topArch` into top rollover lanes and **never** re-enter `x > shooterDividerX` from the main playfield (`shooterReentries === 0`).
2. **Aimed Flipper Fan Coverage**: `applyAimedFlipperShotTransfer` maps ball contact normalized distance `t ∈ [0..1]` along the blade from `pivot` to `tip` across a deterministic shot fan (`baseBiasRad`, `armSlopeRad`). Place ramp mouths, castle/museum locks, scoops, and standup banks along distinct ray bearings from `flippers.left` and `flippers.right` so sweeping `flipFrame` after an inlane feed cleanly hits:
   - **Early flip (`t ≈ 0.20..0.40`)**: Cross-table bank / opposite ramp or scoop.
   - **Center flip (`t ≈ 0.45..0.68`)**: Center lock, castle gate, or center ramp mouth (`trackHalfWidth >= 2 × ballRadius`).
   - **Late tip flip (`t ≈ 0.72..0.95`)**: Same-side orbit, outer loop, or upper standup bank.
3. **Proud Target Faces & Acute Corner Guards**: Keep standup/drop target strike faces proud of flanking `sideCheeks` (`strikeFaceProudOffset ≈ 0.002..0.004` m) and cap every rail endpoint or cheek vertex with rubber `posts` (`radius: 0.008..0.0085`) so a `ballRadius` sphere can never wedge into an acute `< 90°` pocket.

---

## 3. Step 2 — Blender `.glb` Hierarchy & Node Naming Contract

Each machine exports **two separate `.glb` files** into `public/assets/models/` via headless Blender Python (`blender --background --python blender_scripts/<id>_cabinet.py` and `<id>_playfield.py`, sharing `blender_scripts/common.py`). Splitting cabinet and playfield enables `ATTRACT_SHELL` bays to mount `<id>_cabinet.glb` immediately while deferring `<id>_playfield.glb` until focus/play.

### A. `<id>_cabinet.glb` Hierarchy Contract

| Required / Standard Node Name | Role & Batching Contract |
| :--- | :--- |
| **`Backbox_Root`** | Hinged backbox parent positioned at rest pivot (`y ≈ 1.24..1.335`, `z ≈ -0.57`, `rotX ≈ 0.14..0.16`). **CRITICAL `-85°` Hinge Rule**: In Play View, `ArcadeScene` rotates `Backbox_Root` backward `-85°` around X so it folds cleanly out of the camera frustum. Batch internal trim/grille meshes **locally only** via `bakeAndMergeBackbox(backboxRoot)`—**NEVER flatten `Backbox_Root` into `cabinetRoot`!** |
| **`Backbox_Translite`** | Full-bleed UV quad (`[0..1]`, `flipY = false`) parented under `Backbox_Root`. Bound to `createArcadeTransliteMaterial(transliteTex, tintHex)` and skipped during `Backbox_Root` vertex-color merging. |
| **`Plunger_Shooter`** / **`Plunger_Rod`** | Rigid kinematic plunger rod + knob pivot. Batch child sub-meshes locally via `bakeAndMergeRigidPivot(plungerRod)` so `UnifiedMachineLoader` can translate it along `+Z` during analog pull. |
| **`Plunger_Spring`** | 3D 6-sided smooth helical chrome coil mesh (`getStudioChromeMaterial()`), dynamically compressed along `scale.z` as the plunger pulls back. |
| **`Cabinet_Apron`** / **`<Prefix>_ApronArt`** | UV-mapped lower apron centerpiece quad (`flipY = true`, `receiveShadow = true`, `rimStrength = 0`). |
| **`BallTray_Root`** | Recessed 3-ball apron trough empty/group beside the shooter lane; `BallTrayView` populates 3 chrome spheres inside it. |
| **`<Prefix>_SideArt_Left` / `_Right`** | Left/right exterior cabinet decal quads (`flipY = true`). Assigned **one shared `ArcadeToonMaterial`** so `mergeStaticMeshes(cabinetRoot)` collapses both decals into **1 draw call**. |
| **`<Prefix>_FrontArt`** | Coindoor-flanking front cabinet art quad (`flipY = false`). |
| **`Cabinet_Legs*`**, **`Cabinet_Lockbar`** (`Cabinet_LockdownBar`), **`Cabinet_SideRail_*`** (`Cabinet_SideRails`) | Exterior metallic/powder-coated trim. Use `cabinetTrimOverrides` in `UnifiedMachineVisualManifest` (`metalness: 0` $\rightarrow$ `ArcadeToonMaterial`, `metalness >= 0.78` $\rightarrow$ `StudioChromeMaterial`) before cabinet static batching. |
| **`Cabinet_TopGlass`** / **`Cabinet_Glass`** / **`BallTray_Glass`** | Explicitly set `visible = false` (`castShadow = false`, `receiveShadow = false`) at load time to eliminate full-screen alpha overdraw and specular glare over the playfield. |

### B. `<id>_playfield.glb` Hierarchy Contract

> [!CAUTION]
> **Kinematic Exclusion Rule (`StaticBatcher` Safety)**
> `mergeStaticMeshes(playfieldScene, shouldPreserve)` bakes non-preserved meshes into a frozen root-space `BufferGeometry` (`matrixAutoUpdate = false`) and deletes the original `THREE.Mesh` nodes. **NEVER allow any moving or state-driven node below to be baked into `StaticBatcher`!**

1. **Art Deck & Sculpted Toy Plates**:
   - `ArtDeck` / `Playfield_ArtDeck`: Planar `[0..1]` UV quad spanning `0.56m × 1.10m` (`flipY = true`, `receiveShadow = true`, `castShadow = false`, `rimStrength = 0`).
   - Optional UV-mapped vertical/ramp plates (e.g., `Joker_RampFace`, `Museum_Facade`) bound to `extraTextures` and protected in `shouldPreserve`.
2. **Mandatory Kinematic Exclusions (`shouldPreserve(obj) === true`)**:
   - **`Flipper_Left`**, **`Flipper_Right`**, **`Flipper_Upper*`**: Modeled at `0` rad neutral pose with origin at `(pivotX, 0, pivotY)`. Call `bakeAndMergeRigidPivot(pivot)` **before** applying `pivot.rotation.y = -restAngle`, then sync `pivot.rotation.y = -angle` each frame.
   - **`DropTarget_<id>`**: Translates vertically along `position.y` (`baseY` when up, `baseY - dropDepth` when knocked down). Register in `LampBatch` with **`isDynamicTransform: true`** so it receives `ArcadeLampMaterial` without being merged into `LampBatch_StaticMeshes`.
   - **`SpinnerFlag_<id>`**: Rotates around its crossbar pivot (`flagPivot.rotation.x = spinnerAngle`); batch child faces locally via `bakeAndMergeRigidPivot`.
   - **Retractable Posts, Drop Walls & Diverters** (e.g., `CenterPost_Blocker`, `Museum_DropWall`, `Batcave_Diverter`): Preserve pivot transforms; if illuminated, pass `isDynamicTransform: true` to `buildLampBatch`.
   - **`Pinball_Steel` / `Ball_0..N`**: Prototype steel sphere hidden (`visible = false`) and cloned into `1..N` active balls (`getStudioChromeMaterial()`, `castShadow = false`) paired with grounded radial contact shadows (`createBallContactShadow(ballRadius)`).
3. **Chrome Wireforms & Translucent Plastic Covers**:
   - Give steel guide rails, top arch rails, rollover wires, stanchions, and wireform return chutes `metalness >= 0.85` (neutral silver `#eef4ff` or brass `#f0cc62`); `bakeSubtreeMaterialsToVertexColors` automatically routes them to `getStudioChromeMaterial({ vertexColors: true })` and merges them into **1 single chrome draw call**.
   - Give clear/tinted ramp decks and plastic shields a shared low-opacity `ArcadeToonMaterial` (`transparent: true, opacity: 0.16..0.56, depthWrite: false, side: THREE.DoubleSide, renderOrder: 3, castShadow: false`) so the gleaming steel ball rolling underneath remains 100% legible.

---

## 4. Step 3 — House-Style Graphic Art & WebP Texture Pipeline

All cabinet and playfield artwork lives under `public/assets/textures/<id>/` and is generated deterministically from `src/tables/<id>_layout.json` via `scripts/build_<id>_textures.py` using **Sharp-YUV WebP** (`sharp_yuv=True`, preventing chroma subsampling bleed on thin comic ink borders and neon rims).

### Required Texture Manifest & Encoding Specs

| File (`public/assets/textures/<id>/`) | Resolution | `flipY` | Tier | Pillow Encoding & Budget |
| :--- | :---: | :---: | :---: | :--- |
| **`playfield.webp`** | `2048×4096` | `true` | `FULL` | `quality=92, method=6, sharp_yuv=True` |
| **`playfield_preview.webp`** | **`512×1024`** | `true` | **`SHELL`** | `LANCZOS` from `playfield.webp`, `quality=86, method=6, sharp_yuv=True` (**strictly `< 60 KB`**) |
| **`backglass_translite.webp`** (`backglass.webp`) | `1024×1024` | `false` | `SHELL` | `quality=92, method=6, sharp_yuv=True` |
| **`cabinet_sides.webp`** | `1024×512` | `true` | `SHELL` | `quality=92, method=6, sharp_yuv=True` |
| **`cabinet_front.webp`** | `1024×512` | `false` | `SHELL` | `quality=92, method=6, sharp_yuv=True` |
| **`apron.webp`** | `1024×512` | `true` | `SHELL` | Rendered at `2048×1024` $\rightarrow$ `LANCZOS` `1024×512`, `quality=92, method=6, sharp_yuv=True` |
| *Optional Toy Plates* (`extraTextures`) | `1024×1024` / `1024×2048` | `true` | `FULL` | `quality=92, method=6, sharp_yuv=True` (disposed on `downgradeToShell()`) |

```python
from PIL import Image

WEBP_KW = dict(quality=92, method=6, sharp_yuv=True)
PREVIEW_WEBP_KW = dict(quality=86, method=6, sharp_yuv=True)

# Save full 2048x4096 playfield + <60 KB 512x1024 ATTRACT_SHELL preview
playfield_rgb.save(OUT_DIR / "playfield.webp", "WEBP", **WEBP_KW)

preview_rgb = playfield_rgb.resize((512, 1024), Image.Resampling.LANCZOS)
preview_path = OUT_DIR / "playfield_preview.webp"
preview_rgb.save(preview_path, "WEBP", **PREVIEW_WEBP_KW)
assert preview_path.stat().st_size < 60 * 1024, f"Preview exceeded 60 KB: {preview_path.stat().st_size}"
```

### Screen-Space Typography & "Arcade Toy" Graphic Rules

Because the `0.56m × 1.10m` playfield is viewed under a foreshortened `6.5°` perspective in Play View, traditional pinball micro-labels shimmer and become unreadable. Enforce these four house-style rules on every table:

1. **Minimum Cap-Height Rule (`>= 56px` on `2048×4096`)**:
   - Every glyph painted onto `playfield.webp` MUST measure **`>= 56px` pixel cap-height** (projecting to **`>= 14–16px`** vertically in `1080p` Play View). Sculpted vertical toy plaques (`1024×1024`) should target `>= 110px` cap-height (e.g., `LOCK` at `122px`).
2. **Bold 1–3 Character Tokens & Supersampled Icons Only**:
   - **Never** paint multi-word strings (`"100K TURBOS"`, `"INSTANT 2-BALL"`, `"SHOOT AGAIN"`, `"30,000"`).
   - Distill every playfield insert and ramp badge into a **1–3 character token** (`1M`, `6X`, `2B`, `1M+`, `$$`, `?`, `LOCK`, `B-A-T-M-A-N`) or a **4×-supersampled vector icon** (`⚡` lightning bolt, twin save chevrons, directional lane chevrons) with heavy dark comic ink outlines (`stroke = 5..10`, RGB `(5, 7, 15)`) seated inside recessed dark-bezel sockets (`anchor_rec709_black_point` + `harmonize_comic_ink`).
3. **Iconic Emblem Aprons (Zero Micro-Text Paragraphs)**:
   - `apron.webp` must feature a bold centered faction/crest emblem flanked by geometric speed wings and inward chevrons—**never** tiny white instruction-card paragraphs.
4. **Surface Full Feature Names via HUD `featureChips` & Callouts**:
   - Communicate full mode names, active perks, and rule explanations cleanly in screen space via `HolographicHudState.featureChips` (`tone: 'accent' | 'gold' | 'emerald' | 'crimson'`, e.g. `100K TURBOS`, `CASTLE LOCK 2/3`, `SUPER JACKPOT`) and event callouts (`headline` + `subtext`).

---

## 5. Step 4 — Physics, Ruleset & Jewel Lamp Assembly (`src/physics/core/*`)

All reusable 2.5D Rapier primitives, flipper shot math, Catmull-Rom spline ramps, anti-stuck watchdogs, and state-machine lifecycle logic live in `src/physics/core/*` so a new machine's physics and ruleset require only table-specific feature wiring.

### A. 240 Hz Deterministic Physics (`src/physics/core/*`)

- **Fixed Timestep & Seeded RNG**: Step Rapier at `SPACE_CADET_PHYSICS_PRESET.substeps.fixedDt` (`1 / 240` s, `ccdEnabled: true`) and draw all bumper/slingshot/plunger micro-variance from `createSeededMulberry32(seed)` (**never `Math.random()`**).
- **`ColliderPrimitives`**:
  - `makeCollisionGroups(membership, filter)` — separate main-deck (`playfield`) vs. elevated ramp/deck (`ramp`) collision layers so balls crossing over playfield targets on an elevated wireform never collide with lower-deck posts.
  - `applySurfaceMaterial`, `addCapsuleSegmentChain`, plus builders for rubber posts, convex-hull `sideCheeks`, capsule lane dividers, round pop bumpers, triangular slingshots, cuboid standup/drop targets, and dynamic CCD pinballs.
  - `sampleBoundedDeflectionRad` & `computeRapidKickerMultiplier` — punchy outward bumper/slingshot kicks with bounded jitter (`2.5°..4.5°`) and rapid-hit decay (`rapidDecayFloor: 0.74`) to prevent infinite parallel bounce loops.
- **`FlipperMechanics`**:
  - `buildFlipperHullPoints(dir, length, baseRadius, tipRadius)` builds smooth convex capsule-tapered blades.
  - `stepKinematicFlipper(...)` drives crisp `19.5 rad/s` (`~49ms`) upward snaps and softer `10.8 rad/s` returns.
  - `applyAimedFlipperShotTransfer(...)` transfers controlled base-to-tip shot velocity (`baseShotSpeed` + `tipShotSpeedGain`) and tangential carry across the table's `aimFan` (`{ baseBiasRad, armSlopeRad }`).
- **`SplineTransport`**:
  - `buildEllipticalArchPoints(spec.topArch)` builds butter-smooth `72`-segment top arches.
  - `sampleCatmullRomRamp`, `buildOffsetRampRails`, and `projectPointOntoRampSpline` transport climbing balls smoothly in 2.5D (`height`, `slope`, tangent `(tx, ty)`), automatically stalling back onto the playfield if entry speed is insufficient or handing off to wireform return chutes past `crestSensor`.
- **`BallWatchdog`**:
  - Track one `WatchdogState` (`{ anchorX, anchorY, stagnantSec }`) per active ball.
  - `isBallCradledOnFlipper(...)` exempts balls intentionally trapped on a held flipper; `stepAntiStuckWatchdog(...)` rescues any genuinely wedged ball with a gentle downward/lateral impulse and logs diagnostic coordinates (`watchdogTriggers` must remain `0` across all soak tests!).

### B. Ruleset Progression (`BaseTableStateMachine` + `HighScoreStore`)

Extend or compose `BaseTableStateMachine` (`src/physics/core/BaseTableStateMachine.ts`) to inherit:
- Canonical state transitions: `'IDLE'` $\rightarrow$ `'PLAYING'` $\rightarrow$ `'BALL_SERVE_DELAY'` $\rightarrow$ `'GAME_OVER'` $\rightarrow$ `'IDLE'`.
- Ball save grace windows, `extraBalls`, `ballsInTray` accounting, and unpaused `stepBackToArcade()`.
- Priority event callout queue (`headline`, `subtext`, `isEventCallout`) and deferred top-10 `HighScoreStore` persistence (`deferHighScoreSave: true` for interactive 3-character / arcade name entry).

### C. 1-Draw-Call Jewel Inserts (`MachineLampSchema` & `LampBatcher`)

Every backlit playfield insert, bumper cap, rollover jewel, and target LED is driven by a single frozen `MachineLampSchema` and rendered in **1 GPU draw call** via `LampBatcher` (`src/scene/materials/LampBatcher.ts`):

1. **Jewel Insert Shapes (`SHAPE_DISC`, `SHAPE_ARROW`, `SHAPE_RING`, `SHAPE_RECT`)**:
   - Model playfield inserts and lamp caps in `<id>_playfield.glb` using clean beveled low-poly primitives matching these four canonical silhouettes:
     - **`SHAPE_DISC`** (circular rollover jewels, mushroom bumper caps, round multiplier badges) & **`SHAPE_RING`** (annular lock/vault collars): `max(hypot(u, v)) < 1.22` $\rightarrow$ `LampBatcher` automatically stamps `aLensCoord.z = 1.0` (`isRound`), rendering radial convex acrylic dome normals, prismatic ring facets, and centered bulb hotspots.
     - **`SHAPE_ARROW`** (directional ramp/orbit chevron inserts) & **`SHAPE_RECT`** (rotated letter tiles, rectangular ramp-value plaques, vertical standup/drop target faces): `LampBatcher` computes local 2D bounding-box `aLensCoord.xy` *before* root-space merging (`aLensCoord.z = 0.0`), aligning the dark outer bezel rim and inner bevel catchlight 1:1 with each rotated insert!
2. **Zero-Allocation `updateLamps(clockSec)`**:
   - Pre-allocate `private readonly lampBuffer = new Float32Array(SCHEMA.count * 4)` and pre-compute linear RGB tuples via `srgbHexToLinearRgb(0xffcc23)` at module load.
   - Write `[r, g, b, clampedIntensity]` per slot (`[0, 0, 0]` uses the mesh's baked `aBaseColor`; soft-knee clamp keeps intensity in **`[0.06 .. 1.15]`** so lit jewels look richly backlit without blinding bloom blowout):

```ts
export const MEDIEVAL_LAMP_SCHEMA: MachineLampSchema = Object.freeze({
  count: 42,
  keys: Object.freeze(['jet_1', 'slingshot_left', 'castle_lock_0', /* ... */]),
  indices: Object.freeze({ jet_1: 0, slingshot_left: 1, castle_lock_0: 2 /* ... */ }),
});

// Inside PinballMachineAdapter.updateLamps(timeSec: number): Float32Array
writeLamp(this.lampBuffer, 0, JET_BUMPER_RGB, snap.bumperFlash.jet_1 > 0 ? 1.12 : 0.24);
writeLamp(this.lampBuffer, 2, CASTLE_GOLD_RGB, game.castleLocks >= 1 ? 0.96 : 0.12 + 0.35 * pulse);
return this.lampBuffer; // Uploaded via lampBatch.updateFromBuffer(buf) with 0 heap allocations!
```

### D. Implementing `PinballMachineAdapter` (`src/machines/<id>Adapter.ts`)

Wrap `<Id>Physics`, `<Id>GameStateMachine`, `HighScoreStore`, and `MEDIEVAL_LAMP_SCHEMA` behind `PinballMachineAdapter` (`src/machines/types.ts`). Reuse a pre-allocated `HolographicHudState` object and a fixed `HudFeatureChip[]` pool inside `getHudState(ctx)` so `60 Hz` HUD updates allocate **zero** per-frame garbage.

---

## 6. Step 5 — Declarative Registration, Web Export & QA Checklist

### A. Declarative Registration (3 Touchpoints)

1. **Visual Rig Manifest (`src/scene/UnifiedMachineLoader.ts`)**:
   Define `<ID>_VISUAL_MANIFEST: UnifiedMachineVisualManifest` and add it to `VISUAL_MANIFESTS`. Inside `buildFullPlayController(ctx)`, bind kinematic pivots, call `buildLampBatch(...)`, batch remaining static playfield meshes, and register any table-created geometries/materials via `ctx.registerOwnedGeometry(geo)` / `ctx.registerOwnedMaterial(mat)` so `downgradeToShell()` disposes 100% of table GPU memory:
   ```ts
   export const MEDIEVAL_VISUAL_MANIFEST: UnifiedMachineVisualManifest = {
     id: 'medieval_1997',
     cabinetModelUrl: '/assets/models/medieval_cabinet.glb',
     playfieldModelUrl: '/assets/models/medieval_playfield.glb',
     textures: {
       backglassUrl: '/assets/textures/medieval/backglass_translite.webp',
       sidesUrl: '/assets/textures/medieval/cabinet_sides.webp',
       frontUrl: '/assets/textures/medieval/cabinet_front.webp',
       apronUrl: '/assets/textures/medieval/apron.webp',
       playfieldPreviewUrl: '/assets/textures/medieval/playfield_preview.webp',
       playfieldFullUrl: '/assets/textures/medieval/playfield.webp',
     },
     playfieldHeightY: MEDIEVAL_TABLE.playfieldHeightY,
     tiltRad: MEDIEVAL_TABLE.tiltRad,
     playfieldWidth: MEDIEVAL_TABLE.width,
     playfieldLength: MEDIEVAL_TABLE.length,
     ballRadius: MEDIEVAL_TABLE.ballRadius,
     ballsPerGame: MEDIEVAL_TABLE.ballsPerGame,
     plungerRestZ: MEDIEVAL_TABLE.plunger.restY,
     plungerMaxPull: MEDIEVAL_TABLE.plunger.maxPullDistance,
     backboxTransliteTintHex: 0xf6f4ee,
     sideFallbackColorHex: 0x101828,
     playfieldFallbackColorHex: 0x0f172a,
     attractAccentColorHex: 0x38bdf8,
     attractSecondaryColorHex: 0xfbbf24,
     cabinetTrimOverrides: [
       { nodeName: 'Cabinet_SideRails', colorHex: 0x161a26, metalness: 0 },
     ],
     lampSchema: MEDIEVAL_LAMP_SCHEMA,
     buildFullPlayController(ctx) {
       // Bind flippers, active ball pool, buildLampBatch, and mergeStaticMeshes
       // Register custom table materials/geometries via ctx.registerOwnedMaterial / registerOwnedGeometry
       return { lampBatch, syncDynamicMeshes(hub, dt) { /* ... */ } };
     },
   };
   ```
2. **Lobby & URL Registry (`src/machines/registry.ts`)**:
   Add `'medieval_1997'` to `MachineId` and append its manifest entry to `RAW_MACHINE_MANIFESTS`. `MACHINE_REGISTRY` and `buildBayConfigs` automatically recompute centered bay world positions (`computeBayWorldX(index, totalCount)` at `BAY_SPACING = 1.65` m), scale the arcade room (`fitRoomToBayCount`), create a tinted bay focus mat border, and enable deep-linking at `/play/medieval-1997`.
3. **Hub & Render Payload (`src/machines/types.ts` & `src/machines/ArcadeHub.ts`)**:
   Add the discriminated `MachineRenderPayload` variant and register the adapter factory in `ArcadeHub` (automatically inheriting `lazyPhysics`, LRU eviction, and high-score server sync).

### B. Multi-Game Web Arcade Embedding (`import { mountArcade } from 'arcade'`)

`package.json` exposes `src/index.ts` as a **pure zero-side-effect ESM entry** (importing only `./mountApp` and `./machines/registry`, never `./main`). Importing `arcade` inside a host multi-game web arcade—even one that already has its own `<div id="app">`—triggers **zero** auto-mounts, **zero** global window listeners, and **zero** WebGL or WebAudio allocations until `mountArcade` is explicitly invoked:

```ts
import {
  mountArcade,
  MACHINE_REGISTRY,
  type ArcadeInstance,
  type MountOptions,
} from 'arcade';

const container = document.getElementById('arcade-viewport')!;

const options: MountOptions = {
  basePath: '/arcade',         // Scopes deep-links to /arcade/play/<slug>
  syncUrl: true,               // Syncs browser History API on cabinet enter/exit
  quality: 'balanced',         // 'eco' | 'balanced' | 'crisp'
  maxHydratedMachines: 2,      // Evicts cold IDLE bays to 512x1024 ATTRACT_SHELL
  onExit: () => {
    // Invoked when the player exits from the top-level ARCADE lobby back to host shell
    hostRouter.navigate('/');
  },
};

const app: ArcadeInstance = mountArcade(container, options);
await app.ready;

// When leaving the arcade route in the host SPA:
// Cancels RAF, detaches listeners, closes AudioContext, and disposes all GPU rigs/textures.
app.unmount();
```

### C. Mandatory QA & Verification Checklist

Every new machine MUST pass all four verification gates before merge:

```bash
npm test
npm run build
```

- [ ] **1. Deterministic Shot-Audit Suite (`src/__tests__/<id>Audit.test.ts`)**:
  - Sweeps analog plunger holds (`holdMs`) to verify skill-shot ramp climb, one-way mouth gate clearance, and `0` illegal shooter-lane re-entries.
  - Feeds balls down left and right inlanes (`executeRealFlipperShot`) and sweeps real kinematic `flipFrame` timings to prove every ramp, lock, scoop, standup/drop bank, and multiball jackpot is deterministically reachable.
- [ ] **2. 5-Game / 50-Launch Seeded Soak Test (`src/__tests__/<id>Soak.test.ts`)**:
  - Runs `>= 5` complete multi-ball games and `>= 50` varied launches under seeded Mulberry32 RNG with simulated human flipper saves.
  - Asserts **`watchdogTriggers.length === 0` (`0` stuck balls)**, **`shooterReentries === 0`**, and **`infiniteLoopRuns === 0`**.
- [ ] **3. WebGL Draw-Call & Asset Budget (`< 45` Play View Draw Calls)**:
  - `playfield_preview.webp` is `512×1024` and **`< 60 KB`**; `playfield.webp` is `2048×4096` with `>= 56px` glyph cap-height and zero micro-text paragraphs.
  - `scene.getRendererInfo().calls < 45` in `1080p` Play View (static geometry merged via `StaticBatcher`, all lamps batched into 1 `LampBatch`, `Backbox_Root` hinged locally at `-85°`).
- [ ] **4. Zero-Leak `ATTRACT_SHELL <-> FULL_PLAY_RIG` VRAM Cycle Test**:
  - Repeatedly cycling `await scene.hydrateMachineRig(id)` $\rightarrow$ `scene.downgradeMachineRigToShell(id)` across `5+` iterations returns `getRendererInfo().textures` and `getRendererInfo().geometries` to exact `ATTRACT_SHELL` baseline (`0` leaked textures, geometries, or shader programs).
  - Pressing `Escape` mid-ball keeps the active machine pinned in `'FULL'` tier + live 240 Hz physics until `GAME_OVER` transitions back to `'IDLE'`.
