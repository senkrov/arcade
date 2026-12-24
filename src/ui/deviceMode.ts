export type ViewportFormFactor = 'desktop' | 'tablet' | 'mobile';

export interface DeviceModeState {
  isTouch: boolean;
  isPortrait: boolean;
  isCompact: boolean;
  formFactor: ViewportFormFactor;
  width: number;
  height: number;
}

const HAPTIC_COOLDOWN_MS = 18;
let lastHapticMs = 0;

/**
 * Safely detect touch-primary / mobile / tablet viewport characteristics while
 * keeping desktop mouse/keyboard sessions 100% untouched. Works safely in Node/Vitest
 * environments lacking `matchMedia` or `navigator`.
 */
export function detectDeviceMode(
  widthOverride?: number,
  heightOverride?: number,
): DeviceModeState {
  const hasWindow = typeof window !== 'undefined';
  const width =
    typeof widthOverride === 'number' && Number.isFinite(widthOverride) && widthOverride > 0
      ? widthOverride
      : hasWindow && typeof window.innerWidth === 'number' && window.innerWidth > 0
        ? window.innerWidth
        : 1280;
  const height =
    typeof heightOverride === 'number' && Number.isFinite(heightOverride) && heightOverride > 0
      ? heightOverride
      : hasWindow && typeof window.innerHeight === 'number' && window.innerHeight > 0
        ? window.innerHeight
        : 720;

  let coarsePointer = false;
  let noHover = false;
  if (hasWindow && typeof window.matchMedia === 'function') {
    try {
      coarsePointer = Boolean(window.matchMedia('(pointer: coarse)').matches);
      noHover = Boolean(window.matchMedia('(hover: none)').matches);
    } catch {
      coarsePointer = false;
      noHover = false;
    }
  }

  let maxTouchPoints = 0;
  if (typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number') {
    maxTouchPoints = navigator.maxTouchPoints;
  }

  const minDim = Math.min(width, height);
  const maxDim = Math.max(width, height);
  const isPortrait = height > width * 1.02;

  // Touch-primary when OS reports coarse pointer/no-hover OR touch hardware on phone/tablet dimensions
  const isTouch =
    (coarsePointer && noHover) ||
    coarsePointer ||
    (maxTouchPoints > 0 && maxDim <= 1366);

  let formFactor: ViewportFormFactor = 'desktop';
  if (isTouch) {
    formFactor = minDim < 600 ? 'mobile' : 'tablet';
  } else if (minDim < 600 && isPortrait) {
    formFactor = 'mobile';
  }

  const isCompact = isTouch || isPortrait || width <= 900;

  return {
    isTouch,
    isPortrait,
    isCompact,
    formFactor,
    width,
    height,
  };
}

/**
 * Safely gated subtle tactile haptics for mobile/tablet controls.
 * Never throws on iOS Safari, desktop browsers, or headless environments.
 */
export function triggerHaptic(pattern: number | number[], enabled = true): boolean {
  if (!enabled) return false;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (now - lastHapticMs < HAPTIC_COOLDOWN_MS) {
    return false;
  }
  lastHapticMs = now;
  try {
    return Boolean(navigator.vibrate(pattern));
  } catch {
    return false;
  }
}
