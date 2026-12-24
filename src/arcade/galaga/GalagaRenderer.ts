import type { ArcadeCrtSnapshot } from '../core';
import type { GalagaRenderView } from './GalagaEngine';
import {
  drawBakedSprite,
  drawRotatedBakedSprite,
  getGalagaSpriteAtlas,
} from './GalagaSprites';
import {
  GALAGA_DUAL_SPACING,
  GALAGA_LOGICAL_H,
  GALAGA_LOGICAL_W,
  decomposeStageFlags,
} from './galagaSpec';

/** Draw authentic 1981 Galaga stage pennant flags in bottom-right corner (`50`, `30`, `20`, `10`, `5`, `1`). */
function drawStagePennants(ctx: CanvasRenderingContext2D, stage: number): void {
  const flags = decomposeStageFlags(stage);
  let cursorX = GALAGA_LOGICAL_W - 8;
  const baseY = GALAGA_LOGICAL_H - 6;

  for (let i = flags.length - 1; i >= 0; i--) {
    const denom = flags[i];
    if (denom >= 10) {
      // Wide grand pennant for 10 / 20 / 30 / 50
      const w = 13;
      const x = cursorX - w;
      const y = baseY - 12;
      // Flag pole
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(x, y, 1.5, 12);
      // Pennant banner color by denomination
      ctx.fillStyle = denom === 50 ? '#22d3ee' : denom === 30 ? '#a855f7' : denom === 20 ? '#22c55e' : '#ef4444';
      ctx.fillRect(x + 1.5, y, w - 2, 8);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(x + 1.5, y + 6, w - 2, 2);
      ctx.font = 'bold 6px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(denom), x + 1.5 + (w - 2) * 0.5, y + 0.5);
      cursorX -= w + 3;
    } else if (denom === 5) {
      // Classic medium 5-stage red/yellow flag
      const w = 9;
      const x = cursorX - w;
      const y = baseY - 11;
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(x, y, 1.5, 11);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(x + 1.5, y, w - 2, 6);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(x + 1.5, y + 2, w - 2, 2);
      cursorX -= w + 2.5;
    } else {
      // Classic single-stage narrow yellow/red flag
      const w = 6;
      const x = cursorX - w;
      const y = baseY - 10;
      ctx.fillStyle = '#e2e8f0';
      ctx.fillRect(x, y, 1, 10);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(x + 1, y, w - 1, 5);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(x + 1, y + 2, w - 1, 2);
      cursorX -= w + 2;
    }
  }
}

/** Draw the iconic pulsing cyan/cobalt concentric Boss Galaga tractor beam cone. */
function drawTractorBeam(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  progress: number,
  elapsedSec: number,
): void {
  if (progress <= 0.02) return;
  const topY = by + 9;
  const maxDepth = 96 * progress;
  const botY = topY + maxDepth;
  const topHalfW = 7;
  const botHalfW = 7 + 21 * progress;

  // Soft translucent plasma cone fill
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(bx - topHalfW, topY);
  ctx.lineTo(bx + topHalfW, topY);
  ctx.lineTo(bx + botHalfW, botY);
  ctx.lineTo(bx - botHalfW, botY);
  ctx.closePath();
  ctx.fillStyle = 'rgba(34, 211, 238, 0.16)';
  ctx.fill();

  // Pulsing descending horizontal cyan/blue tractor plasma rings
  const ringCount = 9;
  const phase = (elapsedSec * 5.2) % 1;
  for (let i = 0; i < ringCount; i++) {
    const frac = ((i + phase) / ringCount) * progress;
    if (frac <= 0.03 || frac > progress) continue;
    const ry = topY + frac * 96;
    const halfW = topHalfW + frac * 21;
    const isAlt = (i + Math.floor(elapsedSec * 12)) % 2 === 0;
    ctx.strokeStyle = isAlt ? '#22d3ee' : '#3b82f6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(bx, ry, halfW, 3.2, 0, 0, Math.PI);
    ctx.stroke();
  }

  // Crisp glowing outer beam edges
  ctx.strokeStyle = 'rgba(147, 197, 253, 0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(bx - topHalfW, topY);
  ctx.lineTo(bx - botHalfW, botY);
  ctx.moveTo(bx + topHalfW, topY);
  ctx.lineTo(bx + botHalfW, botY);
  ctx.stroke();
  ctx.restore();
}

/**
 * Authentic 1981 Namco-inspired angular pixel-block `GALAGA` arcade logo (`52 x 9` logical bitmap)
 * with classic crimson/gold/cyan horizontal scan-bands and cobalt drop-shadow.
 */
const GALAGA_LOGO_BITMAP: readonly string[] = [
  '.#####....###...##.......###....#####....###..',
  '##...##..#####..##......#####..##...##..#####.',
  '##......##...##.##.....##...##.##......##...##',
  '##......##...##.##.....##...##.##......##...##',
  '##..###.#######.##.....#######.##..###.#######',
  '##...##.##...##.##.....##...##.##...##.##...##',
  '##...##.##...##.##.....##...##.##...##.##...##',
  '##...##.##...##.##.....##...##.##...##.##...##',
  '.#####..##...##.######.##...##..#####..##...##',
];

const GALAGA_LOGO_BAND_COLORS: readonly string[] = [
  '#fef08a', // Bright arcade gold crown highlight
  '#facc15', // Classic Namco yellow
  '#facc15',
  '#fb923c', // Warm arcade amber
  '#ef4444', // Iconic Galaga crimson core
  '#ef4444',
  '#dc2626', // Deep ruby lower stroke
  '#22d3ee', // Electric cyan base accent
  '#38bdf8',
];

function drawGalagaPixelLogo(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  topY: number,
  pixelScale: number,
): void {
  const rows = GALAGA_LOGO_BITMAP.length;
  const cols = GALAGA_LOGO_BITMAP[0].length;
  const totalW = cols * pixelScale;
  const startX = Math.round(centerX - totalW * 0.5);

  // Deep cobalt arcade drop-shadow
  ctx.fillStyle = '#1e3a8a';
  const shadowDx = Math.max(1, Math.round(pixelScale * 0.65));
  const shadowDy = Math.max(1.5, Math.round(pixelScale * 0.8));
  for (let r = 0; r < rows; r++) {
    const line = GALAGA_LOGO_BITMAP[r];
    for (let c = 0; c < cols; c++) {
      if (line[c] === '#') {
        ctx.fillRect(startX + c * pixelScale + shadowDx, topY + r * pixelScale + shadowDy, pixelScale, pixelScale);
      }
    }
  }

  // Multi-band retro arcade logo fill
  for (let r = 0; r < rows; r++) {
    const line = GALAGA_LOGO_BITMAP[r];
    ctx.fillStyle = GALAGA_LOGO_BAND_COLORS[r] ?? '#ef4444';
    for (let c = 0; c < cols; c++) {
      if (line[c] === '#') {
        ctx.fillRect(startX + c * pixelScale, topY + r * pixelScale, pixelScale, pixelScale);
      }
    }
  }
}

/**
 * Historically faithful 1981 Namco Galaga Title / Coin-Op (`INSERT COIN` + `-- SCORE --`) CRT screen
 * shown inside Play View before the player explicitly inserts a coin / presses Start.
 */
function renderGalagaTitleScreen(
  ctx: CanvasRenderingContext2D,
  view: Readonly<GalagaRenderView>,
  state: Readonly<ArcadeCrtSnapshot>,
): void {
  const atlas = getGalagaSpriteAtlas();
  const wf = view.wingAnimFrame;
  const cx = GALAGA_LOGICAL_W * 0.5;

  // 1. Deep CRT black background
  ctx.fillStyle = '#02040a';
  ctx.fillRect(0, 0, GALAGA_LOGICAL_W, GALAGA_LOGICAL_H);

  // 2. Live twinkling multi-layer starfield
  for (let i = 0; i < view.stars.length; i++) {
    const st = view.stars[i];
    if (Math.sin(view.elapsedSec * 4.8 + st.phase) < -0.58) continue;
    ctx.fillStyle = st.color;
    ctx.fillRect(Math.floor(st.x), Math.floor(st.y), 1.4, 1.4);
  }

  // 3. Classic 1981 Top Score Bar (`1UP` & `HIGH SCORE` — 20000 factory default)
  const storedTop = state.highScores[0]?.score ?? 20_000;
  const topHi = Math.max(20_000, storedTop, state.lastScore);
  const display1Up = Math.max(0, Math.round(state.lastScore));

  ctx.font = 'bold 9px monospace';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ef4444';
  ctx.fillText('1UP', 10, 6);
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(String(display1Up).padStart(6, '0'), 10, 16);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ef4444';
  ctx.fillText('HIGH SCORE', cx, 6);
  ctx.fillStyle = '#facc15';
  ctx.fillText(String(topHi).padStart(6, '0'), cx, 16);

  // 4. Iconic Pixel-Art `GALAGA` Arcade Marquee Emblem
  drawGalagaPixelLogo(ctx, cx, 36, 3.2);

  // Crisp subtle wing accent rule beneath logo
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(34, 69, GALAGA_LOGICAL_W - 68, 1);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(62, 69, GALAGA_LOGICAL_W - 124, 1);

  // 5. Authentic 1981 Namco `-- SCORE --` Enemy Point Table
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 9px monospace';
  ctx.fillStyle = '#22d3ee';
  ctx.fillText('-- SCORE --', cx, 79);

  ctx.font = 'bold 6.5px monospace';
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  ctx.fillText('BASE', 124, 93);
  ctx.fillText('DIVE', 176, 93);

  const tableRows: ReadonlyArray<{
    rotSet: typeof atlas.bossFull[0];
    basePts: string;
    divePts: string;
    y: number;
  }> = [
    { rotSet: atlas.bossFull[wf], basePts: '150', divePts: '400', y: 111 },
    { rotSet: atlas.butterfly[wf], basePts: '80', divePts: '160', y: 130 },
    { rotSet: atlas.bee[wf], basePts: '50', divePts: '100', y: 149 },
  ];

  ctx.font = 'bold 9px monospace';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < tableRows.length; i++) {
    const row = tableRows[i];
    drawRotatedBakedSprite(ctx, row.rotSet, 56, row.y, 0, 1);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(row.basePts, 124, row.y + 1);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#64748b';
    ctx.fillText('/', 136, row.y + 1);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#facc15';
    ctx.fillText(row.divePts, 176, row.y + 1);
  }

  // 6. Authentic 1981 Extra Fighter Bonus Schedule (`20000 PTS` / `70000 PTS`)
  drawBakedSprite(ctx, atlas.playerShip, 34, 173, 0.62);
  drawBakedSprite(ctx, atlas.playerShip, 34, 186, 0.62);
  ctx.font = 'bold 7.5px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText('1ST BONUS  20000 PTS', 46, 173);
  ctx.fillText('2ND BONUS  70000 PTS', 46, 186);

  // 7. Unmistakable Coin-Op `INSERT COIN` Callout (always legible, pulsing gold <-> bright white)
  const coinPulseHigh = Math.floor(view.elapsedSec * 2.4) % 2 === 0;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = 'bold 12px monospace';
  ctx.fillStyle = coinPulseHigh ? '#facc15' : '#fef9c3';
  ctx.fillText('INSERT COIN', cx, 206);

  ctx.font = 'bold 7.5px monospace';
  ctx.fillStyle = coinPulseHigh ? '#22d3ee' : '#93c5fd';
  ctx.fillText('TAP SCREEN OR PRESS START', cx, 224);

  // 8. Classic 1981 Arcade Coin-Op Footer (`CREDIT 0` bottom-left, Stage 1 pennant bottom-right)
  ctx.font = 'bold 7px monospace';
  ctx.fillStyle = '#ef4444';
  ctx.textAlign = 'center';
  ctx.fillText('1981 ARCADE CLASSIC', cx, 249);

  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = '#f8fafc';
  ctx.fillText('CREDIT  0', 10, GALAGA_LOGICAL_H - 7);

  drawStagePennants(ctx, 1);
}

/**
 * Render a crisp 1981 Galaga frame onto the CRT backing canvas (`224x288` in `SHELL`,
 * `448x576` in `FULL`), with zero anti-aliasing blur and authentic Namco CRT layout.
 */
export function renderGalagaFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: Readonly<GalagaRenderView>,
  state: Readonly<ArcadeCrtSnapshot>,
  _tier: 'SHELL' | 'FULL',
): void {
  const atlas = getGalagaSpriteAtlas();
  const sx = width / GALAGA_LOGICAL_W;
  const sy = height / GALAGA_LOGICAL_H;

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.scale(sx, sy);

  // Dedicated historically faithful 1981 `INSERT COIN` / `-- SCORE --` screen when inside Play View
  // before the player inserts a coin (while Arcade Overview keeps the live AI gameplay replay!).
  if (state.cameraMode === 'PLAY' && state.machineState === 'IDLE') {
    renderGalagaTitleScreen(ctx, view, state);
    ctx.restore();
    return;
  }

  // 1. Deep CRT black background
  ctx.fillStyle = '#02040a';
  ctx.fillRect(0, 0, GALAGA_LOGICAL_W, GALAGA_LOGICAL_H);

  // 2. Multi-layer twinkling colored starfield
  for (let i = 0; i < view.stars.length; i++) {
    const st = view.stars[i];
    if (Math.sin(view.elapsedSec * 4.8 + st.phase) < -0.58) continue;
    ctx.fillStyle = st.color;
    ctx.fillRect(Math.floor(st.x), Math.floor(st.y), 1.4, 1.4);
  }

  // 3. Classic Top Arcade Score Bar (`1UP` & `HIGH SCORE`)
  const storedTop = state.highScores[0]?.score ?? 20_000;
  const topHi = view.isAttractMode ? Math.max(20_000, storedTop) : Math.max(storedTop, view.score);
  ctx.font = 'bold 9px monospace';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ef4444';
  if (!view.isAttractMode || Math.floor(view.elapsedSec * 2.5) % 2 === 0) {
    ctx.fillText('1UP', 10, 6);
  }
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(String(view.score).padStart(6, '0'), 10, 16);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#ef4444';
  ctx.fillText('HIGH SCORE', GALAGA_LOGICAL_W * 0.5, 6);
  ctx.fillStyle = '#facc15';
  ctx.fillText(String(topHi).padStart(6, '0'), GALAGA_LOGICAL_W * 0.5, 16);

  // 4. Active Tractor Beams (drawn beneath ships/enemies so beam radiates naturally!)
  for (let i = 0; i < view.enemies.length; i++) {
    const e = view.enemies[i];
    if (e.alive && e.tractorBeamProgress > 0.02) {
      drawTractorBeam(ctx, e.x, e.y, e.tractorBeamProgress, view.elapsedSec);
    }
  }

  // 5. Enemies (16-angle pre-baked rotated pixel sprites + 2-frame wing animation!)
  const wf = view.wingAnimFrame;
  for (let i = 0; i < view.enemies.length; i++) {
    const e = view.enemies[i];
    if (!e.alive) continue;
    let rotSet = atlas.bee[wf];
    if (e.kind === 'boss') {
      rotSet = e.hp <= 1 ? atlas.bossDmg[wf] : atlas.bossFull[wf];
    } else if (e.kind === 'butterfly') {
      rotSet = atlas.butterfly[wf];
    } else if (e.kind === 'challenging_dragonfly') {
      rotSet = atlas.challenge[wf];
    }
    drawRotatedBakedSprite(ctx, rotSet, e.x, e.y, e.angleRad, 1);
  }

  // 6. Captured / Rescuing Fighter
  if (view.capturedShip) {
    const cap = view.capturedShip;
    const shipRot = cap.state === 'RESCUING' ? atlas.playerShipRot : atlas.capturedShipRot;
    drawRotatedBakedSprite(ctx, shipRot, cap.x, cap.y, cap.angleRad, 1);
  }

  // 7. Player Starfighter (Single or Dual Fighter, with crisp invulnerability blink!)
  if (view.playerAlive) {
    const blinkVisible =
      view.respawnInvulnSec <= 0 || Math.floor(view.elapsedSec * 16) % 2 === 0;
    if (blinkVisible) {
      if (view.dualFighter) {
        const half = GALAGA_DUAL_SPACING * 0.5;
        drawBakedSprite(ctx, atlas.playerShip, view.playerX - half, view.playerY, 1);
        drawBakedSprite(ctx, atlas.playerShip, view.playerX + half, view.playerY, 1);
      } else {
        drawBakedSprite(ctx, atlas.playerShip, view.playerX, view.playerY, 1);
      }
    }
  }

  // 8. Player Bolts (crisp 1981 red-tipped white/blue lasers)
  for (let i = 0; i < view.playerBullets.length; i++) {
    const b = view.playerBullets[i];
    const bx = Math.round(b.x);
    const by = Math.round(b.y);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(bx - 1, by - 5, 2, 2);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(bx - 1, by - 3, 2, 5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(bx - 1, by + 2, 2, 2);
  }

  // 9. Enemy Projectiles (glowing gold/crimson arcade plasma shots)
  for (let i = 0; i < view.enemyBullets.length; i++) {
    const b = view.enemyBullets[i];
    const bx = Math.round(b.x);
    const by = Math.round(b.y);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(bx - 1.5, by - 3, 3, 6);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(bx - 1, by - 2, 2, 4);
  }

  // 10. Starburst Explosions
  for (let i = 0; i < view.explosions.length; i++) {
    const ex = view.explosions[i];
    const frames = ex.isPlayer ? atlas.playerExplosions : atlas.enemyExplosions;
    const progress = Math.max(0, ex.elapsedSec / Math.max(0.01, ex.durationSec));
    const idx = Math.min(frames.length - 1, Math.floor(progress * frames.length));
    drawBakedSprite(ctx, frames[idx], ex.x, ex.y, ex.isPlayer ? 1.5 : 1.15);
  }

  // 11. Floating Boss / Bonus Score Popups (`400`, `800`, `1600`, `1UP!`)
  ctx.font = 'bold 8px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < view.popups.length; i++) {
    const p = view.popups[i];
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, Math.round(p.x), Math.round(p.y));
  }

  // 12. Phase Banners (STAGE N / CHALLENGING STAGE / FIGHTER CAPTURED / DUAL FIGHTER!)
  if (
    view.bannerTimerSec > 0 &&
    view.bannerTitle &&
    !view.isAttractMode &&
    view.phase !== 'CHALLENGING_TALLY' &&
    view.phase !== 'RESULTS_TALLY'
  ) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 11px monospace';
    ctx.fillStyle = view.bannerTitle.includes('CAPTURED') ? '#f87171' : '#38bdf8';
    ctx.fillText(view.bannerTitle, GALAGA_LOGICAL_W * 0.5, 134);
    if (view.bannerSubtitle) {
      ctx.font = 'bold 8px monospace';
      ctx.fillStyle = '#facc15';
      ctx.fillText(view.bannerSubtitle, GALAGA_LOGICAL_W * 0.5, 148);
    }
  }

  // 13. Authentic Challenging Stage Tally Screen (`NUMBER OF HITS` + `BONUS` / `PERFECT! 10000`)
  if (view.phase === 'CHALLENGING_TALLY' && !view.isAttractMode) {
    ctx.fillStyle = 'rgba(2, 5, 16, 0.78)';
    ctx.fillRect(14, 92, GALAGA_LOGICAL_W - 28, 92);
    ctx.strokeStyle = view.challengingPerfect ? '#facc15' : '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, 92, GALAGA_LOGICAL_W - 28, 92);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    if (view.challengingPerfect && view.challengingDisplayedHits >= view.challengingHits) {
      ctx.font = 'bold 12px monospace';
      ctx.fillStyle = Math.floor(view.elapsedSec * 8) % 2 === 0 ? '#facc15' : '#ef4444';
      ctx.fillText('PERFECT !', GALAGA_LOGICAL_W * 0.5, 100);
    } else {
      ctx.font = 'bold 9px monospace';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText('CHALLENGING STAGE', GALAGA_LOGICAL_W * 0.5, 102);
    }

    ctx.font = 'bold 9px monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#22d3ee';
    ctx.fillText('NUMBER OF HITS', 24, 124);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(String(view.challengingDisplayedHits), GALAGA_LOGICAL_W - 24, 124);

    if (view.challengingDisplayedHits >= view.challengingHits) {
      ctx.textAlign = 'left';
      ctx.fillStyle = view.challengingPerfect ? '#facc15' : '#22d3ee';
      ctx.fillText(view.challengingPerfect ? 'SPECIAL BONUS' : 'BONUS', 24, 146);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#facc15';
      ctx.fillText(`${view.challengingBonusAwarded} PTS`, GALAGA_LOGICAL_W - 24, 146);
    }
  }

  // 14. Authentic Classic 1981 Game Over `RESULTS` Summary (before High-Score Initials Entry!)
  if ((view.phase === 'RESULTS_TALLY' || state.machineState === 'GAME_OVER') && !view.isAttractMode) {
    const ratio =
      view.shotsFired > 0 ? ((view.hits / view.shotsFired) * 100).toFixed(1) : '0.0';
    ctx.fillStyle = 'rgba(2, 5, 16, 0.86)';
    ctx.fillRect(14, 86, GALAGA_LOGICAL_W - 28, 106);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14, 86, GALAGA_LOGICAL_W - 28, 106);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = 'bold 12px monospace';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('GAME OVER', GALAGA_LOGICAL_W * 0.5, 95);

    ctx.font = 'bold 9px monospace';
    ctx.fillStyle = '#ef4444';
    ctx.fillText('- RESULTS -', GALAGA_LOGICAL_W * 0.5, 114);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#facc15';
    ctx.fillText('SHOTS FIRED', 24, 132);
    ctx.fillText('NUMBER OF HITS', 24, 149);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText('HIT-MISS RATIO', 24, 166);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#facc15';
    ctx.fillText(String(view.shotsFired), GALAGA_LOGICAL_W - 24, 132);
    ctx.fillText(String(view.hits), GALAGA_LOGICAL_W - 24, 149);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(`${ratio} %`, GALAGA_LOGICAL_W - 24, 166);

    // Diegetic CRT coin-op replay cue right below RESULTS (zero floating HTML bottom badge!)
    if (
      state.cameraMode === 'PLAY' &&
      state.machineState === 'GAME_OVER' &&
      !state.awaitingNameEntry
    ) {
      const pulseHigh = Math.floor(state.attractElapsedSec * 2.4) % 2 === 0;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = 'bold 10px monospace';
      ctx.fillStyle = pulseHigh ? '#facc15' : '#fef9c3';
      ctx.fillText('INSERT COIN', GALAGA_LOGICAL_W * 0.5, 206);
      ctx.font = 'bold 7.5px monospace';
      ctx.fillStyle = pulseHigh ? '#22d3ee' : '#93c5fd';
      ctx.fillText('TAP SCREEN OR PRESS START', GALAGA_LOGICAL_W * 0.5, 222);
    }
  }

  // 15. Bottom Reserve Ship Icons (left) & Stage Pennant Flags (right)
  const reserveShips = Math.max(0, view.lives - 1);
  for (let i = 0; i < Math.min(reserveShips, 5); i++) {
    drawBakedSprite(ctx, atlas.playerShip, 14 + i * 15, GALAGA_LOGICAL_H - 12, 0.8);
  }
  drawStagePennants(ctx, view.stage);

  // 16. Live Lobby Attract Mode Overlay (classic pixel logo & blinking INSERT COIN over live AI demo!)
  if (view.isAttractMode) {
    drawGalagaPixelLogo(ctx, GALAGA_LOGICAL_W * 0.5, 31, 2.3);

    if ((view.elapsedSec % 1.0) < 0.68) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.font = 'bold 9px monospace';
      ctx.fillStyle = '#facc15';
      ctx.fillText('INSERT COIN', GALAGA_LOGICAL_W * 0.5, 224);
    }
  }

  // 17. Auto-Pause Overlay when stepped back to Lobby (`Escape`) or re-entering a paused cabinet
  if (state.machineState === 'PAUSED') {
    ctx.fillStyle = 'rgba(2, 5, 16, 0.78)';
    ctx.fillRect(20, 112, GALAGA_LOGICAL_W - 40, 58);
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(20, 112, GALAGA_LOGICAL_W - 40, 58);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 13px monospace';
    ctx.fillStyle = '#facc15';
    ctx.fillText('PAUSED', GALAGA_LOGICAL_W * 0.5, 132);
    ctx.font = 'bold 7.5px monospace';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(
      state.cameraMode === 'PLAY' ? 'TAP OR PRESS START TO RESUME' : 'SELECT TO RESUME',
      GALAGA_LOGICAL_W * 0.5,
      153,
    );
  }

  ctx.restore();
}
