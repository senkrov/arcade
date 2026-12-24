import type { ArcadeCrtSnapshot } from '../core/types';
import { isRedSuit, rankToLabel } from './deck';
import {
  VIDEO_POKER_CRT_LAYOUT,
  VP_LOGICAL_HEIGHT,
  VP_LOGICAL_WIDTH,
  getMenuTileRect,
  type Card,
  type CardSuit,
  type HandEvaluationResult,
  type LogicalRect,
} from './types';
import { JACKS_OR_BETTER_VARIANT } from './variants/jacksOrBetter';
import { VIDEO_POKER_VARIANTS } from './variants/registry';
import type { VideoPokerEngine } from './VideoPokerEngine';

const COL_COBALT_BG = '#00156b';
const COL_COBALT_INNER = '#041e8c';
const COL_NAVY_DEEP = '#020b38';
const COL_GOLD_BRIGHT = '#fde047';
const COL_GOLD = '#facc15';
const COL_GOLD_SHADOW = '#854d0e';
const COL_CRIMSON = '#b91c1c';
const COL_CRIMSON_BRIGHT = '#dc2626';
const COL_EMERALD_BRIGHT = '#10b981';

/**
 * Platform-independent crisp vector suit icon renderer (`♠ ♥ ♦ ♣`) so suit pips never vary by OS font.
 */
function drawSuitShape(
  ctx: CanvasRenderingContext2D,
  suit: CardSuit,
  cx: number,
  cy: number,
  radius: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = isRedSuit(suit) ? '#dc2626' : '#0f172a';
  ctx.beginPath();

  if (suit === 'D') {
    ctx.moveTo(0, -radius * 1.08);
    ctx.lineTo(radius * 0.82, 0);
    ctx.lineTo(0, radius * 1.08);
    ctx.lineTo(-radius * 0.82, 0);
    ctx.closePath();
    ctx.fill();
  } else if (suit === 'H') {
    const r = radius;
    ctx.moveTo(0, r * 0.98);
    ctx.bezierCurveTo(-r * 1.15, r * 0.22, -r * 1.08, -r * 0.88, -r * 0.48, -r * 0.88);
    ctx.bezierCurveTo(-r * 0.14, -r * 0.88, 0, -r * 0.52, 0, -r * 0.36);
    ctx.bezierCurveTo(0, -r * 0.52, r * 0.14, -r * 0.88, r * 0.48, -r * 0.88);
    ctx.bezierCurveTo(r * 1.08, -r * 0.88, r * 1.15, r * 0.22, 0, r * 0.98);
    ctx.closePath();
    ctx.fill();
  } else if (suit === 'S') {
    const r = radius;
    ctx.moveTo(0, -r * 1.04);
    ctx.bezierCurveTo(r * 1.08, -r * 0.16, r * 1.06, r * 0.68, r * 0.44, r * 0.68);
    ctx.bezierCurveTo(r * 0.22, r * 0.68, r * 0.08, r * 0.52, 0, r * 0.38);
    ctx.bezierCurveTo(-r * 0.08, r * 0.52, -r * 0.22, r * 0.68, -r * 0.44, r * 0.68);
    ctx.bezierCurveTo(-r * 1.06, r * 0.68, -r * 1.08, -r * 0.16, 0, -r * 1.04);
    ctx.closePath();
    ctx.fill();

    // Spade stem
    ctx.beginPath();
    ctx.moveTo(-r * 0.12, r * 0.34);
    ctx.lineTo(r * 0.12, r * 0.34);
    ctx.lineTo(r * 0.28, r * 1.02);
    ctx.lineTo(-r * 0.28, r * 1.02);
    ctx.closePath();
    ctx.fill();
  } else {
    // Club: 3 trefoil lobes + stem
    const r = radius;
    const lobeR = r * 0.44;
    ctx.arc(0, -r * 0.44, lobeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-r * 0.44, r * 0.12, lobeR, 0, Math.PI * 2);
    ctx.arc(r * 0.44, r * 0.12, lobeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-r * 0.12, r * 0.22);
    ctx.lineTo(r * 0.12, r * 0.22);
    ctx.lineTo(r * 0.30, r * 1.02);
    ctx.lineTo(-r * 0.30, r * 1.02);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function drawBeveledBox(
  ctx: CanvasRenderingContext2D,
  rect: LogicalRect,
  fill: string,
  topBevel: string,
  bottomBevel: string,
  borderPx = 1.5,
): void {
  const { x, y, w, h } = rect;
  ctx.fillStyle = fill;
  ctx.fillRect(x, y, w, h);

  ctx.fillStyle = topBevel;
  ctx.fillRect(x, y, w, borderPx);
  ctx.fillRect(x, y, borderPx, h);

  ctx.fillStyle = bottomBevel;
  ctx.fillRect(x, y + h - borderPx, w, borderPx);
  ctx.fillRect(x + w - borderPx, y, borderPx, h);
}

function drawDenomCoinBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, 10.5, 0, Math.PI * 2);
  ctx.fillStyle = COL_GOLD;
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = COL_GOLD_SHADOW;
  ctx.stroke();

  ctx.fillStyle = '#7c2d12';
  ctx.font = 'bold 8.5px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('25¢', cx, cy + 0.5);
  ctx.restore();
}

function drawCardBack(ctx: CanvasRenderingContext2D, rect: LogicalRect): void {
  const { x, y, w, h } = rect;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  const pad = 4;
  const ix = x + pad;
  const iy = y + pad;
  const iw = w - pad * 2;
  const ih = h - pad * 2;
  ctx.fillStyle = '#991b1b';
  ctx.fillRect(ix, iy, iw, ih);

  ctx.strokeStyle = '#fca5a5';
  ctx.lineWidth = 0.8;
  ctx.strokeRect(ix + 1.5, iy + 1.5, iw - 3, ih - 3);

  // Classic casino diamond lattice emblem in center
  ctx.fillStyle = COL_GOLD;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 13);
  ctx.lineTo(cx + 10, cy);
  ctx.lineTo(cx, cy + 13);
  ctx.lineTo(cx - 10, cy);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#991b1b';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 7);
  ctx.lineTo(cx + 5.5, cy);
  ctx.lineTo(cx, cy + 7);
  ctx.lineTo(cx - 5.5, cy);
  ctx.closePath();
  ctx.fill();
}

function drawCardFace(
  ctx: CanvasRenderingContext2D,
  rect: LogicalRect,
  card: Card,
  isWinningCard: boolean,
  isHeld: boolean,
  showCursorOutline: boolean,
  blinkOn: boolean,
): void {
  const { x, y, w, h } = rect;

  // HELD pill directly above card (dedicated y=111.5..122.5 band — zero overlap with winning banner!)
  if (isHeld) {
    const pillW = w - 6;
    const pillH = 11;
    const px = x + 3;
    const py = y - 12.5;
    ctx.fillStyle = COL_GOLD;
    ctx.fillRect(px, py, pillW, pillH);
    ctx.strokeStyle = '#713f12';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);
    ctx.fillStyle = '#090d16';
    ctx.font = 'bold 8.5px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('HELD', x + w * 0.5, py + pillH * 0.5 + 0.5);
  }

  // Card stock
  ctx.fillStyle = '#fffef7';
  ctx.fillRect(x, y, w, h);

  if (isWinningCard) {
    ctx.strokeStyle = blinkOn ? COL_GOLD_BRIGHT : '#f59e0b';
    ctx.lineWidth = 2.4;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  } else {
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  if (showCursorOutline && !isWinningCard) {
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
  }

  const label = rankToLabel(card.rank);
  const ink = isRedSuit(card.suit) ? '#dc2626' : '#0f172a';

  // Bold upper-left rank & mini suit pip (legible even at Lobby distance!)
  ctx.fillStyle = ink;
  ctx.font = label.length > 1 ? 'bold 14.5px monospace' : 'bold 16.5px monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(label, x + 4.5, y + 3);
  drawSuitShape(ctx, card.suit, x + 11.2, y + 24, 5.0);

  // Center artwork: Royal Court Frame for J/Q/K or bold center suit emblem
  const cx = x + w * 0.5 + 3;
  const cy = y + h * 0.57;
  if (card.rank >= 11 && card.rank <= 13) {
    ctx.fillStyle = isRedSuit(card.suit) ? '#fef2f2' : '#eff6ff';
    ctx.fillRect(x + 18, y + 20, w - 23, h - 25);
    ctx.strokeStyle = COL_GOLD_SHADOW;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 18.5, y + 20.5, w - 24, h - 26);

    // Stylized royal crown + court letter
    ctx.fillStyle = '#eab308';
    ctx.beginPath();
    ctx.moveTo(cx - 9.5, cy - 7);
    ctx.lineTo(cx - 7.5, cy - 15.5);
    ctx.lineTo(cx - 3, cy - 10);
    ctx.lineTo(cx, cy - 16.5);
    ctx.lineTo(cx + 3, cy - 10);
    ctx.lineTo(cx + 7.5, cy - 15.5);
    ctx.lineTo(cx + 9.5, cy - 7);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = ink;
    ctx.font = 'bold 19px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, cy + 7.5);
  } else {
    drawSuitShape(ctx, card.suit, cx, cy + 1.5, card.rank === 14 ? 14.0 : 11.8);
  }
}

function drawPaytable(
  ctx: CanvasRenderingContext2D,
  activeCoinCol: number,
  winningRowIdx: number | null,
  blinkOn: boolean,
): void {
  const box = VIDEO_POKER_CRT_LAYOUT.paytableBox;
  const rows = JACKS_OR_BETTER_VARIANT.paytableRows;

  ctx.fillStyle = COL_NAVY_DEEP;
  ctx.fillRect(box.x, box.y, box.w, box.h);

  const labelColW = 122;
  const coinColW = (box.w - labelColW) / 5;
  const rowH = (box.h - 4) / rows.length;

  // Highlight active bet column (1..5) in classic casino crimson
  const clampedCol = Math.max(1, Math.min(5, activeCoinCol)) - 1;
  ctx.fillStyle = clampedCol === 4 ? '#991b1b' : '#7f1d1d';
  ctx.fillRect(box.x + labelColW + clampedCol * coinColW, box.y + 1, coinColW, box.h - 2);

  // Winning row flash bar
  if (winningRowIdx !== null && winningRowIdx >= 0 && winningRowIdx < rows.length) {
    ctx.fillStyle = blinkOn ? COL_GOLD : '#dc2626';
    ctx.fillRect(
      box.x + 1,
      box.y + 2 + winningRowIdx * rowH,
      box.w - 2,
      rowH,
    );
  }

  // Vertical gold column dividers
  ctx.strokeStyle = COL_GOLD;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
  for (let c = 0; c < 5; c++) {
    const vx = box.x + labelColW + c * coinColW;
    ctx.beginPath();
    ctx.moveTo(vx, box.y);
    ctx.lineTo(vx, box.y + box.h);
    ctx.stroke();
  }

  ctx.font = 'bold 8.5px monospace';
  ctx.textBaseline = 'middle';

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const ry = box.y + 2 + (r + 0.5) * rowH;
    const isWinRow = winningRowIdx === r;
    const rowTextCol = isWinRow ? (blinkOn ? '#090d16' : '#ffffff') : COL_GOLD;

    ctx.fillStyle = rowTextCol;
    ctx.textAlign = 'left';
    ctx.fillText(row.label, box.x + 5, ry + 0.5);

    ctx.textAlign = 'right';
    for (let c = 0; c < 5; c++) {
      const colRight = box.x + labelColW + (c + 1) * coinColW - 4;
      ctx.fillStyle =
        isWinRow
          ? rowTextCol
          : c === clampedCol
            ? '#ffffff'
            : COL_GOLD;
      ctx.fillText(String(row.payouts[c]), colRight, ry + 0.5);
    }
  }
}

function drawCrtTouchButton(
  ctx: CanvasRenderingContext2D,
  rect: LogicalRect,
  line1: string,
  line2: string | null,
  theme: 'gold' | 'crimson' | 'emerald' | 'navy' | 'disabled',
): void {
  let fill = '#1e3a8a';
  let topB = '#60a5fa';
  let botB = '#172554';
  let textCol = '#f8fafc';

  if (theme === 'gold') {
    fill = COL_GOLD;
    topB = '#fef9c3';
    botB = '#854d0e';
    textCol = '#090d16';
  } else if (theme === 'crimson') {
    fill = COL_CRIMSON_BRIGHT;
    topB = '#fca5a5';
    botB = '#450a0a';
    textCol = '#ffffff';
  } else if (theme === 'emerald') {
    fill = COL_EMERALD_BRIGHT;
    topB = '#6ee7b7';
    botB = '#064e3b';
    textCol = '#042f2e';
  } else if (theme === 'disabled') {
    fill = '#0f172a';
    topB = '#334155';
    botB = '#020617';
    textCol = '#64748b';
  }

  drawBeveledBox(ctx, rect, fill, topB, botB, 1.5);
  ctx.fillStyle = textCol;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  if (line2) {
    ctx.font = 'bold 7.2px monospace';
    ctx.fillText(line1, rect.x + rect.w * 0.5, rect.y + rect.h * 0.33);
    ctx.fillText(line2, rect.x + rect.w * 0.5, rect.y + rect.h * 0.71);
  } else {
    ctx.font = 'bold 8.5px monospace';
    ctx.fillText(line1, rect.x + rect.w * 0.5, rect.y + rect.h * 0.52);
  }
}

function renderMultiGameMenuScreen(
  ctx: CanvasRenderingContext2D,
  credits: number,
  highScore: number,
  cursorIndex: number,
  canCashOut: boolean,
  statusToast: string | null,
  timeSec: number,
): void {
  // Classic Cobalt-Blue Multi-Game CRT Screen
  ctx.fillStyle = COL_COBALT_BG;
  ctx.fillRect(0, 0, VP_LOGICAL_WIDTH, VP_LOGICAL_HEIGHT);

  ctx.strokeStyle = COL_GOLD;
  ctx.lineWidth = 2;
  ctx.strokeRect(4, 4, VP_LOGICAL_WIDTH - 8, VP_LOGICAL_HEIGHT - 8);
  ctx.strokeStyle = '#1d4ed8';
  ctx.lineWidth = 1;
  ctx.strokeRect(7, 7, VP_LOGICAL_WIDTH - 14, VP_LOGICAL_HEIGHT - 14);

  // Header Marquee Ribbon
  drawBeveledBox(
    ctx,
    { x: 14, y: 12, w: 292, h: 36 },
    COL_NAVY_DEEP,
    COL_GOLD,
    COL_GOLD_SHADOW,
    1.8,
  );
  ctx.fillStyle = COL_GOLD_BRIGHT;
  ctx.font = 'bold 13px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillText('★ MULTI-GAME DRAW POKER ★', VP_LOGICAL_WIDTH * 0.5, 16);

  ctx.fillStyle = '#93c5fd';
  ctx.font = 'bold 8.5px monospace';
  const subHeader =
    highScore > 0
      ? `TOUCH GAME TO PLAY  •  TOP STACK ${highScore.toLocaleString()}`
      : 'SELECT A GAME BELOW  •  9/6 FULL PAY';
  ctx.fillText(subHeader, VP_LOGICAL_WIDTH * 0.5, 34);

  const pulse = Math.sin(timeSec * 6) > -0.2;

  // 2x3 Game Select Plaques
  for (let i = 0; i < VIDEO_POKER_VARIANTS.length; i++) {
    const v = VIDEO_POKER_VARIANTS[i];
    const r = getMenuTileRect(i);
    const isPlayable = v.status === 'PLAYABLE';
    const isSelected = i === cursorIndex;

    if (isPlayable) {
      drawBeveledBox(
        ctx,
        r,
        '#064e3b',
        COL_GOLD_BRIGHT,
        COL_GOLD_SHADOW,
        2.0,
      );
      // Inner crimson/gold title ribbon
      ctx.fillStyle = COL_CRIMSON;
      ctx.fillRect(r.x + 4, r.y + 5, r.w - 8, 30);

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10.5px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(v.menuLine1, r.x + r.w * 0.5, r.y + 14);
      ctx.fillStyle = COL_GOLD_BRIGHT;
      ctx.fillText(v.menuLine2, r.x + r.w * 0.5, r.y + 26.5);

      // 4 mini suit pips + 9/6 badge with crisp spacing
      drawSuitShape(ctx, 'S', r.x + 10, r.y + 45.5, 3.2);
      drawSuitShape(ctx, 'H', r.x + 19, r.y + 45.5, 3.2);
      drawSuitShape(ctx, 'C', r.x + r.w - 19, r.y + 45.5, 3.2);
      drawSuitShape(ctx, 'D', r.x + r.w - 10, r.y + 45.5, 3.2);

      ctx.fillStyle = '#a7f3d0';
      ctx.font = 'bold 7.2px monospace';
      ctx.fillText('9/6 PLAY', r.x + r.w * 0.5, r.y + 46);
    } else {
      drawBeveledBox(
        ctx,
        r,
        '#07134a',
        '#475569',
        '#020617',
        1.5,
      );
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'bold 9.5px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(v.menuLine1, r.x + r.w * 0.5, r.y + 16);
      ctx.fillText(v.menuLine2, r.x + r.w * 0.5, r.y + 28);

      // Nostalgic amber COMING SOON stamp
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(r.x + 9, r.y + 39, r.w - 18, 12);
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(r.x + 9.5, r.y + 39.5, r.w - 19, 11);
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 7.2px monospace';
      ctx.fillText('COMING SOON', r.x + r.w * 0.5, r.y + 45.5);
    }

    if (isSelected) {
      ctx.strokeStyle = pulse ? '#ffffff' : COL_GOLD_BRIGHT;
      ctx.lineWidth = 2.0;
      ctx.strokeRect(r.x - 2, r.y - 2, r.w + 4, r.h + 4);
    }
  }

  // Footer bar: Credits + Denomination + Optional Cash Out button or Toast
  drawDenomCoinBadge(ctx, 26, 216);

  ctx.fillStyle = COL_GOLD;
  ctx.font = 'bold 11px monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`CREDITS ${credits}`, 304, 216);

  if (statusToast) {
    drawBeveledBox(
      ctx,
      { x: 48, y: 192, w: 224, h: 18 },
      COL_CRIMSON,
      COL_GOLD_BRIGHT,
      '#450a0a',
      1.2,
    );
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 8.2px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(statusToast, VP_LOGICAL_WIDTH * 0.5, 201.5);
  } else if (canCashOut) {
    drawCrtTouchButton(
      ctx,
      VIDEO_POKER_CRT_LAYOUT.menuCashOutButton,
      'CASH OUT',
      `${credits} CREDITS`,
      'emerald',
    );
  } else {
    ctx.fillStyle = '#bfdbfe';
    ctx.font = 'bold 8.5px monospace';
    ctx.textAlign = 'left';
    ctx.fillText('TAP JACKS OR BETTER', 44, 216);
  }
}

function renderActiveTableScreen(
  ctx: CanvasRenderingContext2D,
  cards: readonly Card[],
  faceUpMask: readonly [boolean, boolean, boolean, boolean, boolean],
  heldMask: readonly [boolean, boolean, boolean, boolean, boolean],
  evalRes: HandEvaluationResult | null,
  activeCoinCol: number,
  credits: number,
  bet: number,
  winDisplay: number,
  phase: string,
  canCashOut: boolean,
  cardCursorIndex: number,
  statusToast: string | null,
  timeSec: number,
): void {
  ctx.fillStyle = COL_COBALT_INNER;
  ctx.fillRect(0, 0, VP_LOGICAL_WIDTH, VP_LOGICAL_HEIGHT);

  const blinkOn = Math.floor(timeSec * 5.5) % 2 === 0;
  drawPaytable(ctx, activeCoinCol, evalRes ? evalRes.rowIndex : null, blinkOn);

  // Dedicated mid-screen status / winning-hand callout ribbon (y=97.5..109.5 — clear above HELD badges!)
  if (statusToast) {
    ctx.fillStyle = COL_CRIMSON_BRIGHT;
    ctx.fillRect(40, 97.5, 240, 12);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 8px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(statusToast, VP_LOGICAL_WIDTH * 0.5, 103.8);
  } else if (evalRes && phase !== 'HoldHidden') {
    const bannerText =
      phase === 'HOLDING'
        ? `DEALT ${evalRes.label}`
        : `${evalRes.label}  —  WIN ${winDisplay}!`;
    ctx.fillStyle = COL_CRIMSON_BRIGHT;
    ctx.fillRect(54, 97.5, 212, 12);
    ctx.strokeStyle = COL_GOLD;
    ctx.lineWidth = 1;
    ctx.strokeRect(54.5, 98, 211, 11);
    ctx.fillStyle = COL_GOLD_BRIGHT;
    ctx.font = 'bold 8.2px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(bannerText, VP_LOGICAL_WIDTH * 0.5, 103.8);
  }

  // 5 Poker Card Slots
  for (let i = 0; i < 5; i++) {
    const rect = VIDEO_POKER_CRT_LAYOUT.cards[i];
    const card = cards[i];
    if (!card || !faceUpMask[i]) {
      drawCardBack(ctx, rect);
    } else {
      const isWinCard = Boolean(evalRes?.winningCardMask[i]);
      drawCardFace(
        ctx,
        rect,
        card,
        isWinCard,
        heldMask[i],
        phase === 'HOLDING' && i === cardCursorIndex,
        blinkOn,
      );
    }
  }

  // Classic red/gold WIN • BET • CREDITS meter bar
  ctx.fillStyle = COL_NAVY_DEEP;
  ctx.fillRect(8, 198, 304, 13);
  ctx.font = 'bold 9.5px monospace';
  ctx.textBaseline = 'middle';

  ctx.fillStyle = winDisplay > 0 ? COL_GOLD_BRIGHT : '#cbd5e1';
  ctx.textAlign = 'left';
  ctx.fillText(`WIN ${winDisplay}`, 12, 204.5);

  ctx.fillStyle = COL_GOLD;
  ctx.textAlign = 'center';
  ctx.fillText(`BET ${bet}`, 152, 204.5);

  ctx.fillStyle = '#fde047';
  ctx.textAlign = 'right';
  ctx.fillText(`CREDITS ${credits}`, 308, 204.5);

  // Bottom 5 Interactive CRT Touch Buttons
  const btns = VIDEO_POKER_CRT_LAYOUT.bottomButtons;
  const inBetting = phase === 'BETTING' || phase === 'PAYOUT_COUNTUP';
  const inHolding = phase === 'HOLDING';

  drawCrtTouchButton(
    ctx,
    btns.moreGames,
    'MORE',
    'GAMES',
    inBetting ? 'navy' : 'disabled',
  );
  drawCrtTouchButton(
    ctx,
    btns.cashOut,
    'CASH',
    'OUT',
    canCashOut ? 'emerald' : 'disabled',
  );
  drawCrtTouchButton(
    ctx,
    btns.betOne,
    'BET',
    'ONE',
    inBetting ? 'navy' : 'disabled',
  );
  drawCrtTouchButton(
    ctx,
    btns.maxBet,
    'MAX',
    'BET',
    inBetting ? 'crimson' : 'disabled',
  );
  drawCrtTouchButton(
    ctx,
    btns.dealDraw,
    inHolding ? 'DRAW' : 'DEAL',
    null,
    inBetting || inHolding ? 'gold' : 'disabled',
  );
}

function drawCenteredModalBanner(
  ctx: CanvasRenderingContext2D,
  title: string,
  subtitle: string,
  borderColor = COL_GOLD_BRIGHT,
): void {
  ctx.fillStyle = 'rgba(2, 6, 23, 0.84)';
  ctx.fillRect(24, 82, 272, 68);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 2.2;
  ctx.strokeRect(25, 83, 270, 66);

  ctx.fillStyle = borderColor;
  ctx.font = 'bold 14px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, VP_LOGICAL_WIDTH * 0.5, 106);

  ctx.fillStyle = '#f8fafc';
  ctx.font = 'bold 8.8px monospace';
  ctx.fillText(subtitle, VP_LOGICAL_WIDTH * 0.5, 130);
}

/**
 * Primary `320x240` (`SHELL`) / `640x480` (`FULL`) Canvas2D renderer for Video Poker.
 */
export function renderVideoPokerFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  engine: VideoPokerEngine,
  snapshot: Readonly<ArcadeCrtSnapshot>,
  _tier: 'SHELL' | 'FULL',
): void {
  ctx.save();
  ctx.scale(width / VP_LOGICAL_WIDTH, height / VP_LOGICAL_HEIGHT);

  const highScore = snapshot.highScores[0]?.score ?? 0;

  // 1. IDLE / Attract Mode (Lobby 15 Hz or Play View pre-buy-in)
  if (snapshot.machineState === 'IDLE') {
    const demo = engine.getAttractDemoState();
    const t = snapshot.attractElapsedSec;
    if (snapshot.cameraMode === 'PLAY' || demo.showMenu) {
      renderMultiGameMenuScreen(ctx, 100, highScore, 0, false, null, t);
      if (Math.floor(t * 2.2) % 2 === 0) {
        drawCenteredModalBanner(
          ctx,
          'INSERT COIN • 100 CREDITS',
          snapshot.cameraMode === 'PLAY'
            ? 'TAP SCREEN OR PRESS ENTER TO BUY IN'
            : 'SELECT CABINET TO PLAY',
        );
      }
    } else {
      const demoPayout = demo.evaluation
        ? JACKS_OR_BETTER_VARIANT.paytableRows[demo.evaluation.rowIndex].payouts[4]
        : 0;
      renderActiveTableScreen(
        ctx,
        demo.hand,
        [true, true, true, true, true],
        demo.evaluation ? demo.evaluation.winningCardMask : [false, false, false, false, false],
        demo.evaluation,
        5,
        100 + demoPayout,
        5,
        demoPayout,
        'BETTING',
        false,
        0,
        null,
        t,
      );
    }
    ctx.restore();
    return;
  }

  // 2. Active / Paused / Game Over Gameplay
  const phase = engine.getPhase();
  const timeSec =
    snapshot.machineState === 'PLAYING'
      ? snapshot.runElapsedMs * 0.001
      : snapshot.attractElapsedSec;

  if (phase === 'GAME_SELECT' && snapshot.machineState !== 'GAME_OVER') {
    renderMultiGameMenuScreen(
      ctx,
      engine.getScore(),
      highScore,
      engine.getMenuCursorIndex(),
      engine.canCashOut(),
      engine.getStatusToast(),
      timeSec,
    );
  } else {
    const activeCoins =
      phase === 'HOLDING' || phase === 'DRAWING' ? engine.getLastWager() : engine.getBet();
    renderActiveTableScreen(
      ctx,
      engine.getHand(),
      engine.getCardFaceUpMask(),
      engine.getHeldMask(),
      engine.getCurrentEvaluation(),
      activeCoins,
      engine.getCredits(),
      activeCoins,
      engine.getLastWin(),
      phase,
      engine.canCashOut(),
      engine.getCardCursorIndex(),
      engine.getStatusToast(),
      timeSec,
    );
  }

  if (phase === 'CASHING_OUT') {
    drawCenteredModalBanner(
      ctx,
      `CASH OUT: ${engine.getScore().toLocaleString()}`,
      'PRINTING PAYOUT VOUCHER...',
      COL_EMERALD_BRIGHT,
    );
  } else if (phase === 'BUST_OUT') {
    drawCenteredModalBanner(
      ctx,
      'OUT OF CREDITS',
      'BANKROLL DEPLETED — GAME OVER',
      '#ef4444',
    );
  } else if (snapshot.isPaused) {
    drawCenteredModalBanner(
      ctx,
      'GAME PAUSED',
      snapshot.cameraMode === 'PLAY'
        ? 'TAP SCREEN OR PRESS ENTER TO RESUME'
        : 'SELECT CABINET TO RESUME',
    );
  } else if (snapshot.machineState === 'GAME_OVER') {
    if (snapshot.lastScore > 0) {
      drawCenteredModalBanner(
        ctx,
        `CASHED OUT ${snapshot.lastScore.toLocaleString()}`,
        snapshot.awaitingNameEntry
          ? 'ENTER INITIALS ON LEADERBOARD'
          : 'TAP SCREEN OR ENTER FOR NEW BUY-IN',
        COL_GOLD_BRIGHT,
      );
    } else {
      drawCenteredModalBanner(
        ctx,
        'GAME OVER',
        'TAP SCREEN OR ENTER FOR 100-CREDIT BUY-IN',
        '#f87171',
      );
    }
  }

  ctx.restore();
}
