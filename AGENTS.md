# AGENTS.md — `senkrov/arcade` (`arcade.senkrov.com`)

> **Global Standards:** Inherits account-wide rules from `https://raw.githubusercontent.com/senkrov/.github/master/AGENTS.md` and `/home/nev/.agents/AGENTS.md`.

## Project Overview & Guardrails
- **Architecture:** Locked-60-FPS 3D multi-machine retro arcade hall (`arcade.senkrov.com`, `senkrov/arcade`) built with TypeScript, Vite, Three.js `r170`, 240Hz deterministic `Mulberry32`-seeded Rapier2D physics (`src/physics/`), **Machine SDK v2** (`docs/MACHINE_CLONE_SDK.md` supporting both `pinball` and zero-Rapier `arcade-crt` upright cabinets), headless Blender `.glb` scripts (`blender_scripts/`), and Cloudflare Workers + D1 (`arcade-db`) leaderboards.
- **Determinism & Performance Budgets:**
  - Preserve `node ./node_modules/...` script invocations in `package.json`.
  - Keep all deterministic physics strictly seeded via `Mulberry32` with zero `Math.random()` calls inside `src/physics/`.
  - Keep Play View WebGL draw calls `<= 45` for `pinball` tables and `<= 15` for `arcade-crt` upright cabinets (`StaticBatcher` + 1-draw-call `LampBatcher`, zero full-screen blur passes).

## `oside-omarchy` + Tailscale Preview Workflow
- Active repository lives at `/home/nev/projects/arcade` on `oside-omarchy` (Tailscale IP `100.105.199.120`).
- Bind development and preview servers strictly to `100.105.199.120` (or `127.0.0.1` for local checks), never `0.0.0.0`:
  ```bash
  npm run dev
  npx wrangler dev --ip 100.105.199.120 --port 8788
  ```

## Verification, Git & CI/CD
- Always verify `npm test` and `npm run build` pass with zero errors before committing or deploying.
- **Repository & Hygiene:** GitHub `senkrov/arcade` (`nev@senkrov.com`), SHA-256 object format on default branch `master`.
- Stage files explicitly rather than running blind `git add .` or `git add -A`.
- Do not commit, push, or run `wrangler deploy` unless explicitly asked. Never force-push.
- Every commit message must end with an exact `Model: <exact model name>` trailer.
- Exclude secrets and build/media artifacts from commits: `.env*`, `.dev.vars*`, keystores (`*.jks`, `*.keystore`), `local.properties`, `dist/`, `build/`, `.wrangler/`, `logs/`, `*.log`, `*.apk`, `*.aab`, `*.mp4`, `*.tflite`, `*.tar.gz`, and API keys/credentials.
- Production deployments run via GitHub Actions (`.github/workflows/deploy.yml`, `cloudflare/wrangler-action@v4`) on push to `master` using `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
