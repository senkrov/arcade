# Arcade — 3D Retro Pinball & CRT Hall

**Arcade** (`https://arcade.senkrov.com`) is a fast, stylized 3D multi-machine browser retro arcade hall built with **Three.js r170**, **Rapier2D**, and **TypeScript**. It ships with four playable cabinets side-by-side in a neon slatted arcade room—**Space Cadet** (*Orbital Pinball • 1995*), **Batman** (*Data East • 1991*), **Galaga** (*Starfighter • 1981* upright CRT cabinet), and **Video Poker** (*Royal Draw • 1994* multi-game upright 4:3 CRT cabinet launching with Full-Pay 9/6 Jacks or Better)—powered by **Machine SDK v2** (`pinball` + zero-Rapier `arcade-crt`) so both solid-state pinball tables and classic 2D upright arcade cabinets plug cleanly into the same hall, HUD, audio unlock, and Cloudflare D1 (`arcade-db`) leaderboard pipeline.

Engineered for locked **60 FPS** on desktop, mobile, and iPad (`<= 45` Play View draw calls, `14–15` draw calls on upright CRT Play View, zero full-screen compositor blur passes, adaptive HiDPI scaling) and zero-leak lifecycle isolation when mounted inside a larger multi-game 3D web arcade.

---

## Architecture Highlights

### 1. 240 Hz Deterministic 2.5D Rapier Simulation (`src/physics/`)
- **Decoupled Fixed Substepping**: Steps Rapier2D at a fixed `1 / 240 s` (`ccdEnabled: true`) independent of display frame rate, using seeded `Mulberry32` RNG (`0` calls to `Math.random()`) across bumpers, slingshots, and scoops.
- **Shared Core Primitives (`src/physics/core/*`)**:
  - `ColliderPrimitives`: Multi-layer collision groups separating the main wood deck (`playfield`) from elevated wireforms/decks (`ramp`), plus proud target strike faces and acute-corner rubber post guards.
  - `FlipperMechanics`: Smooth convex capsule-tapered blades (`19.5 rad/s` upward snap) with normalized contact-distance (`t ∈ [0..1]`) aimed shot-fan velocity transfer.
  - `SplineTransport`: `72`-segment elliptical top arches and 2.5D Catmull-Rom spline ramp climb/stall/handoff transport.
  - `BallWatchdog`: Cradle-aware stagnation recovery verified by automated seeded shot-audit and 50-ball soak suites (`0` stuck-ball triggers across `11` Vitest suites).

### 2. Stylized "Arcade Toy" WebGL2 Renderer (`src/scene/`)
- **Custom Shader Material Kit (`src/scene/materials/ArcadeMaterialKit.ts`)**:
  - `StudioChrome`: Procedural `512×512` studio softbox MatCap for gleaming steel pinballs and 12-sided chrome wireform arches without dynamic reflection probes.
  - `ArcadeToonMaterial`: Crisp `256×1` 3-band stylized toon ramp paired with `StaticBatcher` root-space vertex-color geometry merging (`matrixAutoUpdate = false`).
- **1-Draw-Call `LampBatcher` (`src/scene/materials/LampBatcher.ts`)**:
  - Renders all playfield jewel inserts (`SHAPE_DISC`, `SHAPE_ARROW`, `SHAPE_RING`, `SHAPE_RECT`), bumper caps, and target LEDs in **1 GPU draw call** using a pre-allocated `Float32Array` uploaded to an `RGBA32F` `DataTexture` with epsilon dirty-checking (`0` per-frame heap allocations).
- **Zero-Stall Decode & True GPU Frame Timing**:
  - Decodes `2048×4096` Sharp-YUV `.webp` textures off the main thread via `createImageBitmap` (releasing native bitmap memory immediately via `bitmap.close()` on disposal).
  - Polls non-blocking WebGL2 `EXT_disjoint_timer_query_webgl2` ring-buffered GPU queries (with CPU fallback and tab-visibility hysteresis) to drive automatic HiDPI (`DPR`) scaling.

### 3. Two-Tier Lazy "Attract Shell" Lobby (`UnifiedMachineLoader` & `ArcadeHub`)
- **`ATTRACT_SHELL` (`'SHELL'` Tier)**: Unfocused idle bays load only `<id>_cabinet.glb` and a `< 60 KB` `512×1024` `playfield_preview.webp` (`~16×` playfield VRAM reduction), an animated `ArcadeShellPreviewMaterial` shimmer plane, a single invisible `O(N)` proxy raycast box (`0` draw calls), and **zero** `RAPIER.World` instances when `lazyPhysics` is active.
- **`FULL_PLAY_RIG` (`'FULL'` Tier)**: Focusing, clicking, or deep-linking (`/play/<slug>`) hydrates `<id>_playfield.glb`, `2048×4096` `playfield.webp`, `LampBatch`, and 240 Hz physics on demand. Cold `'IDLE'` bays beyond `maxHydratedMachines` are evicted via LRU back to `ATTRACT_SHELL` with monotonic `hydrationGen` cancellation guards.
- **Unpaused Pinball / Auto-Paused CRT `Escape` Pinning**: Pressing `Escape` mid-run steps the camera back into the Arcade Lobby—pinball tables stay running live in the background, while upright CRT cabinets (`galaga_1981`) automatically pause (`PAUSED — SELECT TO RESUME`) with pause-aware D1 session duration tracking (`4h` TTL) so stepping away and resuming never triggers anti-cheat rejections.

### 4. Reusable Upright CRT Arcade Engine (`src/arcade/core/` & `src/arcade/galaga/`)
- **Zero-Rapier Fixed-Timestep CRT Core (`BaseArcadeCrtAdapter` & `CrtDisplayRig`)**: Runs upright 2D arcade cabinets at deterministic `60 Hz` onto a crisp `CanvasTexture` with subtle CRT scanlines, phosphor bloom, live animated Lobby Attract Mode (`15 Hz` in `SHELL` tier), and live kinematic 3D joystick/button animation (`Joystick_Pivot` + `FireButton_Cap`) without loading Rapier WASM.
- **Authentic 1981 Galaga (`src/arcade/galaga/` & `src/audio/galagaAudio.ts`)**: `224×288` 3:4 logical playfield, 16-angle baked pixel sprites (`SpriteSheetBakery`), 40-enemy Bézier wave entries, undulating formation, 2-hit Boss Galagas (`400/800/1600` escort dives), Boss Tractor Beam capture & **Dual Fighter** rescue (strict `2`-shot Single / `4`-shot Dual cap), zero-enemy-fire **Challenging Stages** (`PERFECT! 10,000`), Arcade Warmup bullet curve, procedural retro Web Audio synthesizer, and full Cloudflare Worker + D1 `/api/sessions` → `/api/scores` verification.

---

## Quickstart & CLI Commands

### Prerequisites
- **Node.js** `>= 20` and **npm**
- *(Optional, for offline asset regeneration only)*: **Python 3.11+** (`numpy`, `Pillow`) and **Blender 4.x** (`blender` on `PATH`)

### Development, Testing & Production

```bash
# Install dependencies
npm install

# Start Vite dev server + live /api/scores leaderboard API (http://100.105.199.120:5173)
npm run dev

# Run all 20 Vitest suites (pinball physics/rules/audits/soaks, Galaga & Video Poker engines, SDK v2, touch controls, GLB/WebP contracts, lifecycle, D1 API)
npm test

# Typecheck (tsc --noEmit) and build production bundle into dist/
npm run build

# Serve production build + zero-dependency HTTP leaderboard API (/api/scores on port 4173)
npm start
```

### Optional Asset & Audio Tooling

All compiled `.glb` meshes and `2×`-supersampled Sharp-YUV `.webp` textures are already checked into `public/assets/`. To regenerate them offline:

```bash
# Regenerate all 6 cabinet, playfield, and arcade room .glb models headlessly via Blender
npm run build:models

# Regenerate 2x-supersampled Sharp-YUV .webp playfield & cabinet textures
# (Optional: set PINBALL_ART_DIR=/path/to/plates to composite external raw reference illustrations)
python3 scripts/build_space_cadet_playfield.py
python3 scripts/build_space_cadet_textures.py
python3 scripts/build_batman_textures.py
python3 scripts/build_galaga_textures.py
python3 scripts/build_video_poker_textures.py

# Auto-map optional PinSound / Altsound 2.0 Batman audio packs placed under public/assets/audio/batman/
npm run map:batman-audio
```

---

## Controls

| Context | Action | Keyboard / Pointer |
| :--- | :--- | :--- |
| **Arcade Lobby** | Focus Previous / Next Cabinet | `Left Arrow` / `Right Arrow` (or `A` / `D`, HUD `‹` / `›` buttons) |
| **Arcade Lobby** | Enter Focused Cabinet | `Enter`, Click 3D cabinet, or Click HUD cabinet pill |
| **Arcade Lobby** | Exit to Host Arcade (`onExit`) | `Escape` |
| **Pinball Gameplay** | Left / Right Flippers | `A` or `Left Arrow` / `D` or `Right Arrow` (touch: left/right zones) |
| **Pinball Gameplay** | Analog Plunger (Pull & Release) | Hold & release `Space`, `Down Arrow`, or `S` (touch: drag plunger rail) |
| **Galaga Gameplay** | Move Starfighter | `Left` / `Right` or `A` / `D` (touch: swipe left/right anywhere on bottom half — zero overlay buttons) |
| **Galaga Gameplay** | Fire / Auto-Fire | `Space` or `Z` / `F` to toggle Auto-Fire (always on automatically when playing on touch; strict 2/4-shot cap) |
| **Video Poker Gameplay** | Hold Cards / Bet / Deal / Cash Out | Click/tap cards & buttons right on the 3D CRT glass or 3D deck, or press `1`–`5` (Hold), `B` (Bet One), `M` (Max Bet), `Space`/`Enter` (Deal/Draw), `C` (Cash Out), `G` (More Games) |
| **Gameplay** | Step-Back to Lobby | `Escape` or `‹ ARCADE` (pinball stays live; Galaga auto-pauses cleanly) |
| **Gameplay** | Start New Run (`GAME_OVER`) | `Enter` (or tap cabinet) |
| **Gameplay (Batman)** | Cycle Audio Profile (`ROM` / `OST` / `Synth`) | `T` |
| **HUD (Any View)** | Cycle Graphics Preset (`HD` / `ULTRA` / `ECO`) | Click `GFX: HD` / `GFX: ULTRA` / `GFX: ECO` pill |

---

## Embedding in a Host Multi-Game Web Arcade

`package.json` exports [`src/index.ts`](src/index.ts) as a **zero-side-effect ESM entry point**. Importing `arcade` inside a host multi-game web arcade attaches **zero** window listeners and allocates **zero** WebGL, Rapier WASM, or WebAudio resources until `mountArcade()` is called, and `unmount()` tears down every listener, `requestAnimationFrame` loop, audio context, Rapier world, and GPU buffer cleanly:

```ts
import {
  mountArcade,
  MACHINE_REGISTRY,
  type ArcadeInstance,
  type MountOptions,
} from 'arcade';

const viewport = document.getElementById('arcade-viewport')!;

const options: MountOptions = {
  basePath: '/arcade',         // Scopes deep-links to /arcade/play/<slug>
  syncUrl: true,               // Syncs browser History API on cabinet enter/exit
  quality: 'balanced',         // 'eco' | 'balanced' | 'crisp' (GFX: ECO / HD / ULTRA)
  maxHydratedMachines: 2,      // Evicts cold IDLE bays back to 512x1024 ATTRACT_SHELL
  onExit: () => {
    // Fired when pressing Escape at the top-level Arcade Lobby
    hostRouter.navigate('/');
  },
};

const instance: ArcadeInstance = mountArcade(viewport, options);
await instance.ready;

// Tear down 100% of DOM, WebAudio, Rapier WASM, and WebGL resources when leaving:
// instance.unmount();
```

---

## Building New Machines (Clone & Original Table SDK)

Adding Machine #3+ follows a declarative 5-step pipeline shared across TypeScript, Blender Python, and Pillow:

1. **Metric Layout JSON (`0.56m × 1.10m`)**: Author `src/tables/<id>_layout.json` as the single coordinate source of truth for physics colliders, 3D rails, and `2048×4096` insert sockets.
2. **Two-Part Blender `.glb` Export**: Generate `<id>_cabinet.glb` (preserving hinged `Backbox_Root`) and `<id>_playfield.glb` (preserving kinematic flippers, drop targets, diverters, and `Pinball_Steel`).
3. **House-Style Sharp-YUV `.webp` Art**: Build `playfield.webp` (`2048×4096`), `< 60 KB` `playfield_preview.webp` (`512×1024`), and cabinet decals with bold `>= 56px` cap-height tokens (`zero` micro-text).
4. **240 Hz Physics, Ruleset & `MachineLampSchema`**: Compose `src/physics/core/*` primitives, `BaseTableStateMachine`, and a zero-allocation `Float32Array` lamp updater.
5. **3-Point Registry Wiring**: Register the table in `UnifiedMachineLoader.ts`, `src/machines/registry.ts`, and `ArcadeHub.ts` to automatically scale the arcade hall, bay focus mats, LRU hydration, and `/play/<slug>` deep-links.

See the complete engineering guide in **[docs/MACHINE_CLONE_SDK.md](docs/MACHINE_CLONE_SDK.md)**.

---

## Repository Layout

```text
├── blender_scripts/   # Headless Blender Python generators for cabinets, playfields & arcade room
├── data/              # Seeded & persisted top-10 JSON leaderboards
├── docs/              # Machine Clone & Original Table SDK blueprint (MACHINE_CLONE_SDK.md)
├── public/assets/     # Compiled .glb models, Sharp-YUV .webp textures & arcade audio
├── scripts/           # Portable 2x-supersampled Python texture builders & audio pack mapper
├── server/            # Zero-dependency Node HTTP /api/scores handler (used by Vite & server.mjs)
├── src/
│   ├── __tests__/     # 11 Vitest suites (physics, rules, shot audits, 50-ball soaks, assets, lifecycle)
│   ├── audio/         # Shared WebAudio context, Space Cadet WAV engine & Batman multi-profile synth/OST
│   ├── config/        # Space Cadet metric tableSpec.json & typed layout constants
│   ├── game/          # State machines, InputController & HighScoreStore
│   ├── machines/      # MACHINE_REGISTRY, ArcadeHub & per-machine adapters
│   ├── physics/       # 240 Hz Rapier2D engines & reusable src/physics/core/* SDK primitives
│   ├── scene/         # ArcadeScene, UnifiedMachineLoader, StaticBatcher, LampBatcher & shaders
│   ├── tables/        # Batman metric batman_layout.json & typed layout exports
│   └── ui/            # Zero-steady-DOM-cost memoized spatial HolographicHud
└── server.mjs         # Zero-dependency production static + leaderboard HTTP server
```
