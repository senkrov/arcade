# STATUS — Arcade (`arcade.senkrov.com`)

_Last updated: 2026-12-24_

## Goal
Build a locked-60-FPS 3D browser retro arcade hall (`arcade.senkrov.com`) hosting playable solid-state pinball tables (**Space Cadet**, **Batman 1991**) and classic upright CRT cabinets (**Galaga 1981**, **Video Poker 1994**) on a unified **Machine SDK v2** + Cloudflare D1 (`arcade-db`) leaderboard backend.

## Current Status
Restored, debloated, and rebranded to `senkrov/arcade` (`v0.1.0`, SHA-256 `master` repository under `~/projects/arcade`), wired to custom domain `arcade.senkrov.com` and Cloudflare D1 `arcade-db`, with all 4 playable cabinets and full Vitest verification suites passing.

## Tech Stack
- **Frontend & Physics:** TypeScript 5.6 + Vite 6 + Three.js `r170` + `@dimforge/rapier2d-compat` (240Hz deterministic `Mulberry32`-seeded substepping)
- **3D Assets:** Headless Blender Python cabinet & playfield generators (`blender_scripts/*.py`) + Sharp-YUV WebP builders (`scripts/*.py`)
- **Backend, CI/CD & Testing:** Cloudflare Workers + D1 (`arcade-db`), GitHub Actions (`.github/workflows/deploy.yml`, `cloudflare/wrangler-action@v4`), Vitest automated physics/difficulty/soak suites

## Key Features Done
- Unified 3D neon arcade hall (`ArcadeScene`) with 4 playable cabinets (**Space Cadet**, **Batman 1991**, **Galaga 1981**, **Video Poker 9/6 Jacks or Better**) sharing **Machine SDK v2** (`docs/MACHINE_CLONE_SDK.md`).
- 240Hz deterministic Rapier2D pinball physics (`ccdEnabled`, capsule flippers, multi-layer ramp collision groups, Space Cadet authentic missions & difficulty tuning) and zero-Rapier `arcade-crt` upright pipeline (`<= 15` draw calls).
- Mobile touch drag capture, continuous Galaga autofire cadence, 1981 `INSERT COIN` title screen, direct 3D CRT raycast controls for Video Poker, audio unlock lifecycle, and Cloudflare D1 leaderboards.

## Open Bugs / Blockers
- None locally; awaiting user approval before initial commit and push to `senkrov/arcade` (`master`).

## Next Step
Upon user approval, create/push `senkrov/arcade` (`master`, SHA-256), configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets if needed, verify live CI deploy to `https://arcade.senkrov.com`, and update the portal link in `~/projects/site`.
