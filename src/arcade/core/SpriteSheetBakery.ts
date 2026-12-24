export interface PixelSpriteSpec {
  readonly rows: readonly string[];
  readonly palette: Readonly<Record<string, string>>;
}

export interface BakedSprite {
  readonly width: number;
  readonly height: number;
  readonly canvas: HTMLCanvasElement | null;
}

export interface BakedRotatedSpriteSet {
  readonly frameCount: number;
  readonly frameSize: number;
  readonly frames: ReadonlyArray<HTMLCanvasElement | null>;
}

function createOffscreenCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  const canvas = document.createElement('canvas');
  if (!canvas || typeof canvas.getContext !== 'function') {
    return null;
  }
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/**
 * Bakes an ASCII pixel-art matrix + palette into a crisp offscreen canvas once at initialization
 * (`0` per-frame pixel loops during 60 FPS CRT rendering). Returns `{ canvas: null }` safely in
 * headless Node/Vitest environments lacking Canvas 2D.
 */
export function bakePixelSprite(spec: PixelSpriteSpec, pixelScale = 1): BakedSprite {
  const height = spec.rows.length;
  const width = height > 0 ? spec.rows[0].length : 0;
  const scale = Math.max(1, Math.round(pixelScale));
  const canvas = createOffscreenCanvas(width * scale, height * scale);
  if (!canvas) {
    return { width: width * scale, height: height * scale, canvas: null };
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { width: width * scale, height: height * scale, canvas: null };
  }

  ctx.imageSmoothingEnabled = false;
  for (let y = 0; y < height; y++) {
    const row = spec.rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const color = spec.palette[ch];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x * scale, y * scale, scale, scale);
    }
  }

  return {
    width: width * scale,
    height: height * scale,
    canvas,
  };
}

/**
 * Pre-bakes `frameCount` (default `16`) evenly spaced 360-degree rotated variants of a baked
 * sprite for authentic 1980s Namco hardware-style swooping Bézier enemy rotations with crisp pixels
 * and zero runtime `ctx.rotate()` matrix churn.
 */
export function bakeRotatedSpriteSet(
  sprite: BakedSprite,
  frameCount = 16,
): BakedRotatedSpriteSet {
  const count = Math.max(1, Math.round(frameCount));
  const diag = Math.ceil(Math.hypot(sprite.width, sprite.height)) + 2;
  const frameSize = diag % 2 === 0 ? diag : diag + 1;
  const frames: Array<HTMLCanvasElement | null> = new Array(count).fill(null);

  if (!sprite.canvas) {
    return { frameCount: count, frameSize, frames };
  }

  const half = frameSize * 0.5;
  for (let i = 0; i < count; i++) {
    const frameCanvas = createOffscreenCanvas(frameSize, frameSize);
    if (!frameCanvas) continue;
    const ctx = frameCanvas.getContext('2d');
    if (!ctx) continue;

    ctx.imageSmoothingEnabled = false;
    ctx.save();
    ctx.translate(half, half);
    ctx.rotate((i / count) * Math.PI * 2);
    ctx.drawImage(sprite.canvas, -sprite.width * 0.5, -sprite.height * 0.5);
    ctx.restore();
    frames[i] = frameCanvas;
  }

  return {
    frameCount: count,
    frameSize,
    frames,
  };
}

/** Maps an angle in radians (0 = facing up / -Y) to its nearest pre-baked rotation frame index. */
export function angleToSpriteFrameIndex(angleRad: number, frameCount: number): number {
  const safeCount = Math.max(1, Math.round(frameCount));
  if (!Number.isFinite(angleRad)) return 0;
  const twoPi = Math.PI * 2;
  let norm = angleRad % twoPi;
  if (norm < 0) norm += twoPi;
  return Math.round((norm / twoPi) * safeCount) % safeCount;
}
