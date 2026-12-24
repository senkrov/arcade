import './holographicHud.css';
import { formatDateDdMmYyyy } from '../game/HighScoreStore';
import { detectDeviceMode } from './deviceMode';
import type {
  HolographicHudCallbacks,
  HolographicHudState,
  HudFeatureChip,
  HudFeatureChipTone,
  HudLeaderboardEntry,
  HudProgressPip,
  HudScoreFeedItem,
  PlayfieldProjector,
} from './holographicTypes';

export type {
  HolographicHudCallbacks,
  HolographicHudState,
  HudFeatureChip,
  HudFeatureChipTone,
  HudLeaderboardEntry,
  HudProgressPip,
  HudScoreFeedItem,
  PlayfieldProjector,
};

const LAST_PLAYER_NAME_STORAGE_KEY = 'arcade_last_player_name';
const QUALITY_STORAGE_KEY = 'arcade_quality';
const LEADERBOARD_SLOT_COUNT = 10;
const INITIAL_BALL_ORB_POOL = 5;
const INITIAL_PIP_POOL = 12;
const FEATURE_CHIP_POOL_SIZE = 4;
const MOBILE_DECK_CHIP_POOL_SIZE = 5;
const SCORE_FEED_SLOT_COUNT = 4;
const SCORE_POPUP_POOL_SIZE = 16;

export type HudQualityPreset = 'eco' | 'balanced' | 'crisp';

export interface HudSafePlayRect {
  viewportWidth: number;
  viewportHeight: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface HolographicHudOptions {
  initialQuality?: HudQualityPreset;
  onQualityChange?: (next: HudQualityPreset) => void;
  initialMuted?: boolean;
  isTouch?: boolean;
  projectPlayfieldPoint?: PlayfieldProjector;
}

function formatCompactQualityLabel(preset: HudQualityPreset): string {
  if (preset === 'crisp') return 'ULTRA';
  if (preset === 'eco') return 'ECO';
  return 'HD';
}

function adaptTextForTouch(text: string, isTouch: boolean): string {
  if (!isTouch) return text;
  if (text === 'HOLD SPACE TO LAUNCH') return 'PULL PLUNGER TO LAUNCH';
  if (text === 'Press Enter to play again') return 'Tap to play again';
  if (text === 'Press Enter to start 3-ball mission') return 'Tap Play to start 3-ball mission';
  if (text === 'Press Enter to defend Gotham') return 'Tap Play to defend Gotham';
  if (text === 'Hold Space • Flippers shift lit top lane') {
    return 'Pull plunger • Flippers shift lit top lane';
  }
  if (text === 'Hold Space • Release for lit top lane') {
    return 'Pull plunger • Release for lit top lane';
  }
  return text;
}

function isHudQualityPreset(val: unknown): val is HudQualityPreset {
  return val === 'balanced' || val === 'crisp' || val === 'eco';
}

function formatQualityPillLabel(preset: HudQualityPreset): string {
  if (preset === 'crisp') return 'GFX: ULTRA';
  if (preset === 'eco') return 'GFX: ECO';
  return 'GFX: HD';
}

function nextHudQualityPreset(preset: HudQualityPreset): HudQualityPreset {
  if (preset === 'balanced') return 'crisp';
  if (preset === 'crisp') return 'eco';
  return 'balanced';
}

interface LeaderboardRowSlot {
  rowEl: HTMLDivElement;
  rankEl: HTMLSpanElement;
  nameEl: HTMLSpanElement;
  dateEl: HTMLSpanElement;
  scoreEl: HTMLSpanElement;
  hasEntry: boolean | null;
  rawName: string | null;
  name: string;
  rawDateSet: string | null;
  formattedDate: string;
  score: number;
  formattedScore: string;
  isProjected: boolean;
}

interface ScoreFeedRowSlot {
  rowEl: HTMLDivElement;
  labelEl: HTMLSpanElement;
  valueEl: HTMLSpanElement;
  id: number;
  hasEntry: boolean;
  label: string;
  formattedValue: string;
  tone: HudFeatureChipTone;
}

interface ScorePopupSlot {
  el: HTMLSpanElement;
  active: boolean;
  animToggle: boolean;
  spawnMs: number;
  x: number;
  y: number;
  label: string;
}

interface BallOrbSlot {
  el: HTMLSpanElement;
  visible: boolean;
  mode: 'none' | 'active' | 'remaining' | 'spent';
}

interface ProgressPipSlot {
  el: HTMLSpanElement;
  visible: boolean;
  lit: boolean;
  blinking: boolean;
  label: string;
  color: string;
}

interface FeatureChipSlot {
  el: HTMLSpanElement;
  visible: boolean;
  label: string;
  tone: HudFeatureChipTone;
  variant: 'default' | 'primary' | 'perk';
}

function formatScore(raw: number): string {
  const n = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  const digits = String(n);
  const len = digits.length;
  if (len <= 3) return digits;
  let out = '';
  let firstGroup = len % 3;
  if (firstGroup === 0) firstGroup = 3;
  out += digits.slice(0, firstGroup);
  for (let i = firstGroup; i < len; i += 3) {
    out += ',' + digits.slice(i, i + 3);
  }
  return out;
}

export function formatCompactPoints(raw: number): string {
  const n = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (n < 1_000) return String(n);

  const formatScaled = (val: number, suffix: 'K' | 'M' | 'B'): string => {
    const rounded = val >= 100 ? Math.round(val) : Math.round(val * 10) / 10;
    return `${rounded}${suffix}`;
  };

  if (n < 1_000_000) {
    const k = n / 1_000;
    if (Math.round(k) >= 1_000) return '1M';
    return formatScaled(k, 'K');
  }
  if (n < 1_000_000_000) {
    const m = n / 1_000_000;
    if (Math.round(m) >= 1_000) return '1B';
    return formatScaled(m, 'M');
  }
  return formatScaled(n / 1_000_000_000, 'B');
}

function formatRankTwoDigit(rank: number): string {
  return rank < 10 ? `0${rank}` : String(rank);
}

function isDescendantOrSelf(ancestor: HTMLElement, node: unknown): boolean {
  if (!node) return false;
  if (node === ancestor) return true;
  if (
    typeof ancestor.contains === 'function' &&
    typeof Node !== 'undefined' &&
    node instanceof Node
  ) {
    return ancestor.contains(node);
  }
  let cur = (node as { parentNode?: unknown } | null)?.parentNode ?? null;
  while (cur) {
    if (cur === ancestor) return true;
    cur = (cur as { parentNode?: unknown } | null)?.parentNode ?? null;
  }
  return false;
}

/**
 * Ultra-clean, frameless floating spatial holographic HUD.
 * Strictly memoized per field so steady 60/120 Hz frames incur 0.00 ms DOM cost.
 */
export class HolographicHud {
  private readonly container: HTMLElement;
  private readonly prevContainerInlinePosition: string | null = null;
  private readonly callbacks: HolographicHudCallbacks;
  private readonly root: HTMLDivElement;

  // Arcade bottom pill & Lobby top-right quality toggle elements
  private readonly lobbyGfxBtn: HTMLButtonElement;
  private readonly lobbyMuteBtn: HTMLButtonElement;
  private readonly lobbySwipeHintEl: HTMLDivElement;
  private readonly pillPrevBtn: HTMLButtonElement;
  private readonly pillNextBtn: HTMLButtonElement;
  private readonly pillTitleEl: HTMLSpanElement;
  private readonly pillSubtitleEl: HTMLSpanElement;
  private readonly pillRecordSepEl: HTMLSpanElement;
  private readonly pillRecordWrapEl: HTMLSpanElement;
  private readonly pillRecordNameEl: HTMLSpanElement;
  private readonly pillRecordScoreEl: HTMLSpanElement;

  // Compact mobile/tablet Play View top HUD bar (hidden on desktop)
  private readonly mobilePlayBarEl: HTMLDivElement;
  private readonly mobileLeftClusterEl: HTMLDivElement;
  private readonly mobileRightClusterEl: HTMLDivElement;
  private readonly mobileTelemetryRowEl: HTMLDivElement;
  private readonly mobileLbBackdropEl: HTMLDivElement;
  private readonly mobileScoreEl: HTMLSpanElement;
  private readonly mobileMultEl: HTMLSpanElement;
  private readonly mobileMultLabelEl: HTMLSpanElement;
  private readonly mobileMultValEl: HTMLSpanElement;
  private readonly mobileRankPillEl: HTMLSpanElement;
  private readonly mobileBallOrbsContainer: HTMLSpanElement;
  private readonly mobileExtraBallBadgeEl: HTMLSpanElement;
  private readonly mobileBallOrbs: BallOrbSlot[] = [];
  private readonly mobileMuteBtn: HTMLButtonElement;
  private readonly mobileGfxBtn: HTMLButtonElement;
  private readonly mobileHelpBtn: HTMLButtonElement;
  private readonly mobileLbBtn: HTMLButtonElement;
  // Unified Mobile/Tablet Backbox Telemetry Deck (equal content to desktop, strictly above playfield)
  private readonly mobileDeckEl: HTMLDivElement;
  private readonly mobileDeckProgressTrackEl: HTMLDivElement;
  private readonly mobileDeckProgressFillEl: HTMLDivElement;
  private readonly mobileDeckTitleEl: HTMLSpanElement;
  private readonly mobileDeckSubEl: HTMLDivElement;
  private readonly mobileDeckChipsEl: HTMLSpanElement;
  private readonly mobileDeckChipSlots: FeatureChipSlot[] = [];
  private readonly mobileDeckProgressWrapEl: HTMLDivElement;
  private readonly mobileDeckProgressLabelEl: HTMLSpanElement;
  private readonly mobileDeckPipsRowEl: HTMLDivElement;
  private readonly mobilePipSlots: ProgressPipSlot[] = [];
  private readonly mobileDeckSecondaryEl: HTMLSpanElement;
  private readonly mobileDeckSecondaryLabelEl: HTMLSpanElement;
  private readonly mobileDeckSecondaryValueEl: HTMLSpanElement;
  private readonly modalSkipBtn: HTMLButtonElement;

  // Spatial playfield holographic score-number popup pool (numbers ONLY, zero text)
  private readonly popupsLayerEl: HTMLDivElement;
  private readonly scorePopupSlots: ScorePopupSlot[] = [];
  private readonly projectPlayfieldPoint?: PlayfieldProjector;
  private readonly scratchScreenPoint: { x: number; y: number } = { x: 0, y: 0 };
  private nextPopupCursor = 0;
  private lastPopupSlotIdx = -1;
  private lastSpawnedPopupId = 0;
  private popupStaggerIdx = 0;

  // Left floating hologram (Leaderboard)
  private readonly leftWingEl: HTMLElement;
  private readonly rightWingEl: HTMLElement;
  private readonly lbPaceEl: HTMLSpanElement;
  private readonly lbRows: LeaderboardRowSlot[] = [];

  // Right floating hologram (Fixed-geometry Live Telemetry + Live Scoring Feed)
  private readonly rightMachineWhisperEl: HTMLSpanElement;
  private readonly playGfxBtn: HTMLButtonElement;
  private readonly heroScoreEl: HTMLSpanElement;
  private readonly multiplierPillEl: HTMLSpanElement;
  private readonly multiplierLabelEl: HTMLSpanElement;
  private readonly multiplierValEl: HTMLSpanElement;
  private readonly ballLabelEl: HTMLSpanElement;
  private readonly ballOrbsContainer: HTMLSpanElement;
  private readonly ballOrbs: BallOrbSlot[] = [];
  private readonly desktopRankPillEl: HTMLSpanElement;
  private readonly modifiersRowEl: HTMLDivElement;
  private readonly modifiersIdleEl: HTMLSpanElement;
  private readonly ballSaveChipEl: HTMLSpanElement;
  private readonly extraBallChipEl: HTMLSpanElement;
  private readonly featureChipSlots: FeatureChipSlot[] = [];
  private readonly calloutWrapEl: HTMLDivElement;
  private readonly calloutProgressTrackEl: HTMLDivElement;
  private readonly calloutProgressFillEl: HTMLDivElement;
  private readonly headlineEl: HTMLDivElement;
  private readonly subtextEl: HTMLDivElement;
  private readonly scoreFeedSlots: ScoreFeedRowSlot[] = [];
  private readonly progressWrapEl: HTMLDivElement;
  private readonly progressLabelEl: HTMLDivElement;
  private readonly pipsRowEl: HTMLDivElement;
  private readonly pipSlots: ProgressPipSlot[] = [];
  private readonly secondaryRowEl: HTMLDivElement;
  private readonly secondaryLabelEl: HTMLSpanElement;
  private readonly secondaryValueEl: HTMLSpanElement;

  // End-of-game Top-10 name entry hologram modal
  private readonly nameModalEl: HTMLDivElement;
  private readonly modalKickerEl: HTMLDivElement;
  private readonly modalScoreEl: HTMLDivElement;
  private readonly nameInput: HTMLInputElement;

  // Memoized primitive state cache
  private prevCameraMode: 'ARCADE' | 'PLAY' | null = null;
  private prevMachineId: string | null = null;
  private prevControlScheme: string | null = null;
  private prevMachineTitle: string | null = null;
  private prevMachineSubtitle: string | null = null;
  private prevAccentHex: string | null = null;
  private prevAccentGlowRgba: string | null = null;
  private prevCanCyclePrev: boolean | null = null;
  private prevCanCycleNext: boolean | null = null;

  private prevPillHasRecord: boolean | null = null;
  private prevPillRawName: string | null = null;
  private prevPillRecordName = '';
  private prevPillRecordScore = -1;
  private prevPillFormattedScore = '';

  private prevLeaderboardRef: readonly HudLeaderboardEntry[] | null = null;
  private prevLeaderboardLen = -1;
  private prevProjectedRank: number | null | undefined = undefined;
  private prevPaceVisible: boolean | null = null;

  private prevGameState: HolographicHudState['gameState'] | null = null;
  private prevScore: number | null = null;
  private prevScoreDigitsTier: 0 | 1 | 2 = 0;
  private prevMultiplier: number | null = null;
  private prevMultiplierLabel: string | null = null;
  private prevShowMultiplier: boolean | null = null;
  private prevBallNumber: number | null = null;
  private prevTotalBalls: number | null = null;
  private prevLivesLabel: string | null = null;
  private prevExtraLifeLabel: string | null = null;
  private prevIdleModifierText: string | null = null;
  private prevBallSaveActive: boolean | null = null;
  private prevExtraBalls: number | null = null;
  private prevAnyModifierActive: boolean | null = null;
  private prevRankLabel: string | null = null;
  private prevMissionCardMode: 'default' | 'queued' | 'active' = 'default';
  private prevMissionProgressPct: number | null = null;

  private prevHeadline: string | null = null;
  private prevSubtext: string | null | undefined = undefined;
  private prevIsEventCallout: boolean | null = null;
  private prevProgressLabel: string | null = null;
  private prevProgressSectionVisible: boolean | null = null;
  private prevPipCount = -1;
  private prevPipMode: 'bars' | 'pills' | null = null;
  private prevSecondaryLabel: string | null = null;
  private prevSecondaryValue: string | null = null;
  private prevSecondaryVisible: boolean | null = null;
  private prevIsLivePlay: boolean | null = null;

  private isPromptVisible = false;
  private prevAwaitingNameEntry: boolean | null = null;
  private prevModalRank: number | null = null;
  private prevModalScore: number | null = null;

  private focusRafId: number | null = null;
  private disposed = false;
  private qualityPreset: HudQualityPreset;
  private muted: boolean;
  private isTouchMode: boolean;
  private isCompactLayout: boolean;
  private isLandscapeHud: boolean;
  private mobileLeaderboardOpen = false;
  private readonly onQualityChange?: (next: HudQualityPreset) => void;

  private readonly onWindowCaptureKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onWindowCapturePointerDownBound: (e: PointerEvent) => void;
  private readonly onViewportResizeBound: () => void;

  constructor(
    container: HTMLElement,
    callbacks: HolographicHudCallbacks,
    options?: HolographicHudOptions,
  ) {
    this.container = container;
    this.callbacks = callbacks;
    this.onQualityChange = options?.onQualityChange;
    this.projectPlayfieldPoint = options?.projectPlayfieldPoint;
    this.qualityPreset = options?.initialQuality ?? this.readStoredQuality();
    this.muted = Boolean(options?.initialMuted);
    const detected = detectDeviceMode(container.clientWidth, container.clientHeight);
    this.isTouchMode = options?.isTouch ?? detected.isTouch;
    this.isCompactLayout = this.isTouchMode || detected.isCompact;
    this.isLandscapeHud = this.computeIsLandscapeHud();
    this.onWindowCaptureKeyDownBound = this.handleWindowCaptureKeyDown.bind(this);
    this.onWindowCapturePointerDownBound = this.handleWindowCapturePointerDown.bind(this);
    this.onViewportResizeBound = this.handleViewportResize.bind(this);

    const inlinePos = container.style.position;
    let computedPos = '';
    if (
      typeof window !== 'undefined' &&
      typeof window.getComputedStyle === 'function'
    ) {
      try {
        computedPos = window.getComputedStyle(container).position;
      } catch {
        computedPos = '';
      }
    }
    const hasPositioningContext =
      computedPos === 'relative' ||
      computedPos === 'absolute' ||
      computedPos === 'fixed' ||
      computedPos === 'sticky' ||
      inlinePos === 'relative' ||
      inlinePos === 'absolute' ||
      inlinePos === 'fixed' ||
      inlinePos === 'sticky';

    if (!hasPositioningContext) {
      this.prevContainerInlinePosition = inlinePos;
      container.style.position = 'relative';
    }

    this.root = document.createElement('div');
    this.root.className = 'holo-root';
    this.root.setAttribute('aria-live', 'polite');

    // -----------------------------------------------------------------------
    // 1. ARCADE VIEW — Whisper-minimal bottom machine pill
    // -----------------------------------------------------------------------
    const arcadePill = document.createElement('div');
    arcadePill.className = 'holo-arcade-pill';
    arcadePill.addEventListener('pointerdown', (e) => e.stopPropagation());
    arcadePill.addEventListener('click', (e) => e.stopPropagation());

    this.pillPrevBtn = document.createElement('button');
    this.pillPrevBtn.type = 'button';
    this.pillPrevBtn.className = 'holo-pill-arrow';
    this.pillPrevBtn.setAttribute('aria-label', 'Previous machine');
    this.pillPrevBtn.textContent = '‹';
    this.pillPrevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pillPrevBtn.blur();
      this.callbacks.onArcadePrev();
    });

    const pillBodyBtn = document.createElement('button');
    pillBodyBtn.type = 'button';
    pillBodyBtn.className = 'holo-pill-body';
    pillBodyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      pillBodyBtn.blur();
      this.callbacks.onArcadePlay();
    });

    const pillIdentity = document.createElement('span');
    pillIdentity.className = 'holo-pill-identity';

    const pillDot = document.createElement('span');
    pillDot.className = 'holo-pill-dot';

    this.pillTitleEl = document.createElement('span');
    this.pillTitleEl.className = 'holo-pill-title';

    this.pillSubtitleEl = document.createElement('span');
    this.pillSubtitleEl.className = 'holo-pill-subtitle';

    pillIdentity.append(pillDot, this.pillTitleEl, this.pillSubtitleEl);

    this.pillRecordSepEl = document.createElement('span');
    this.pillRecordSepEl.className = 'holo-pill-sep holo-pill-record-sep holo-is-hidden';

    this.pillRecordWrapEl = document.createElement('span');
    this.pillRecordWrapEl.className = 'holo-pill-record holo-is-hidden';

    const pillRecordRank = document.createElement('span');
    pillRecordRank.className = 'holo-pill-record-rank';
    pillRecordRank.textContent = '#1';

    this.pillRecordNameEl = document.createElement('span');
    this.pillRecordNameEl.className = 'holo-pill-record-name';

    this.pillRecordScoreEl = document.createElement('span');
    this.pillRecordScoreEl.className = 'holo-pill-record-score';

    this.pillRecordWrapEl.append(
      pillRecordRank,
      this.pillRecordNameEl,
      this.pillRecordScoreEl,
    );

    const pillCtaSep = document.createElement('span');
    pillCtaSep.className = 'holo-pill-sep';

    const pillCta = document.createElement('span');
    pillCta.className = 'holo-pill-cta';

    const enterKeycap = document.createElement('span');
    enterKeycap.className = 'holo-keycap';
    enterKeycap.textContent = 'ENTER';

    const toPlayLabel = document.createElement('span');
    toPlayLabel.className = 'holo-pill-cta-label';
    toPlayLabel.textContent = 'TO PLAY';

    pillCta.append(enterKeycap, toPlayLabel);

    const pillTouchPlay = document.createElement('span');
    pillTouchPlay.className = 'holo-pill-touch-play';
    pillTouchPlay.textContent = 'PLAY';

    pillBodyBtn.append(
      pillIdentity,
      this.pillRecordSepEl,
      this.pillRecordWrapEl,
      pillCtaSep,
      pillCta,
      pillTouchPlay,
    );

    this.pillNextBtn = document.createElement('button');
    this.pillNextBtn.type = 'button';
    this.pillNextBtn.className = 'holo-pill-arrow';
    this.pillNextBtn.setAttribute('aria-label', 'Next machine');
    this.pillNextBtn.textContent = '›';
    this.pillNextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.pillNextBtn.blur();
      this.callbacks.onArcadeNext();
    });

    arcadePill.append(this.pillPrevBtn, pillBodyBtn, this.pillNextBtn);

    this.lobbySwipeHintEl = document.createElement('div');
    this.lobbySwipeHintEl.className = 'holo-lobby-swipe-hint';
    this.lobbySwipeHintEl.textContent = 'SWIPE TO SWITCH  •  TAP CABINET OR PLAY';

    this.lobbyMuteBtn = document.createElement('button');
    this.lobbyMuteBtn.type = 'button';
    this.lobbyMuteBtn.className = 'holo-gfx-btn holo-mute-btn holo-lobby-mute-btn';
    this.lobbyMuteBtn.setAttribute('aria-label', 'Toggle audio mute');
    this.lobbyMuteBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.lobbyMuteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.lobbyMuteBtn.blur();
      this.callbacks.onToggleMute?.();
    });

    this.lobbyGfxBtn = document.createElement('button');
    this.lobbyGfxBtn.type = 'button';
    this.lobbyGfxBtn.className = 'holo-gfx-btn holo-lobby-gfx-btn';
    this.lobbyGfxBtn.setAttribute('aria-label', 'Cycle graphics quality preset');
    this.lobbyGfxBtn.setAttribute('title', 'Cycle graphics quality (HD / ULTRA / ECO)');
    this.lobbyGfxBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.lobbyGfxBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.lobbyGfxBtn.blur();
      this.cycleQualityPreset();
    });

    // -----------------------------------------------------------------------
    // 2A. LEFT FLOATING HOLOGRAM — Unified Leaderboard Panel
    // -----------------------------------------------------------------------
    const leftWing = document.createElement('aside');
    leftWing.className = 'holo-wing holo-wing-left';
    leftWing.setAttribute('aria-label', 'Leaderboard');
    leftWing.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.leftWingEl = leftWing;

    const lbHeader = document.createElement('div');
    lbHeader.className = 'holo-lb-header';

    const lbTitle = document.createElement('span');
    lbTitle.className = 'holo-lb-title';
    lbTitle.textContent = 'LEADERBOARD';

    this.lbPaceEl = document.createElement('span');
    this.lbPaceEl.className = 'holo-lb-pace holo-is-hidden';

    lbHeader.append(lbTitle, this.lbPaceEl);

    const lbDivider = document.createElement('div');
    lbDivider.className = 'holo-lb-divider';

    const lbList = document.createElement('div');
    lbList.className = 'holo-lb-list';

    for (let i = 0; i < LEADERBOARD_SLOT_COUNT; i++) {
      const rank = i + 1;
      const rowEl = document.createElement('div');
      rowEl.className =
        rank === 1 ? 'holo-lb-row is-rank-1 is-empty' : 'holo-lb-row is-empty';

      const rankEl = document.createElement('span');
      rankEl.className = 'holo-lb-rank';
      rankEl.textContent = formatRankTwoDigit(rank);

      const identityEl = document.createElement('span');
      identityEl.className = 'holo-lb-identity';

      const nameEl = document.createElement('span');
      nameEl.className = 'holo-lb-name';
      nameEl.textContent = '—';

      const dateEl = document.createElement('span');
      dateEl.className = 'holo-lb-date holo-is-hidden';

      identityEl.append(nameEl, dateEl);

      const scoreEl = document.createElement('span');
      scoreEl.className = 'holo-lb-score';

      rowEl.append(rankEl, identityEl, scoreEl);
      lbList.appendChild(rowEl);

      this.lbRows.push({
        rowEl,
        rankEl,
        nameEl,
        dateEl,
        scoreEl,
        hasEntry: false,
        rawName: null,
        name: '',
        rawDateSet: null,
        formattedDate: '',
        score: -1,
        formattedScore: '',
        isProjected: false,
      });
    }

    leftWing.append(lbHeader, lbDivider, lbList);

    // -----------------------------------------------------------------------
    // 2B. RIGHT FLOATING HOLOGRAM — Fixed-Geometry Telemetry & Live Scoring
    // -----------------------------------------------------------------------
    const rightWing = document.createElement('aside');
    rightWing.className = 'holo-wing holo-wing-right';
    rightWing.setAttribute('aria-label', 'Live Machine Telemetry');
    this.rightWingEl = rightWing;

    // Top header + GFX + ESC return button
    const telemetryHeader = document.createElement('div');
    telemetryHeader.className = 'holo-telemetry-header';

    const telemetryTop = document.createElement('div');
    telemetryTop.className = 'holo-telemetry-top';

    this.rightMachineWhisperEl = document.createElement('span');
    this.rightMachineWhisperEl.className = 'holo-machine-whisper';

    const telemetryActions = document.createElement('span');
    telemetryActions.className = 'holo-telemetry-actions';

    this.playGfxBtn = document.createElement('button');
    this.playGfxBtn.type = 'button';
    this.playGfxBtn.className = 'holo-gfx-btn holo-play-gfx-btn';
    this.playGfxBtn.setAttribute('aria-label', 'Cycle graphics quality preset');
    this.playGfxBtn.setAttribute('title', 'Cycle graphics quality (HD / ULTRA / ECO)');
    this.playGfxBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.playGfxBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.playGfxBtn.blur();
      this.cycleQualityPreset();
    });

    const escBtn = document.createElement('button');
    escBtn.type = 'button';
    escBtn.className = 'holo-esc-btn';
    escBtn.textContent = 'ESC • ARCADE';
    escBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    escBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      escBtn.blur();
      this.callbacks.onStepBackToArcade();
    });

    telemetryActions.append(this.playGfxBtn, escBtn);
    telemetryTop.append(this.rightMachineWhisperEl, telemetryActions);

    const telemetryDivider = document.createElement('div');
    telemetryDivider.className = 'holo-telemetry-divider';

    telemetryHeader.append(telemetryTop, telemetryDivider);

    // Fixed-height Hero Score + Always-Mounted Labeled Score Modifier Pill (vertically centered)
    const scoreGroup = document.createElement('div');
    scoreGroup.className = 'holo-score-group';

    this.heroScoreEl = document.createElement('span');
    this.heroScoreEl.className = 'holo-hero-score';
    this.heroScoreEl.textContent = '0';

    this.multiplierPillEl = document.createElement('span');
    this.multiplierPillEl.className = 'holo-multiplier-pill is-base';

    this.multiplierLabelEl = document.createElement('span');
    this.multiplierLabelEl.className = 'holo-mult-label';
    this.multiplierLabelEl.textContent = 'SCORE MOD';

    this.multiplierValEl = document.createElement('span');
    this.multiplierValEl.className = 'holo-mult-val';
    this.multiplierValEl.textContent = '1×';

    this.multiplierPillEl.append(this.multiplierLabelEl, this.multiplierValEl);
    scoreGroup.append(this.heroScoreEl, this.multiplierPillEl);

    // Ball Strip + Fixed-Height Active Modifiers Bar
    const statusSection = document.createElement('div');
    statusSection.className = 'holo-status-section';

    const ballTimeStrip = document.createElement('div');
    ballTimeStrip.className = 'holo-ball-time-strip';

    const ballCluster = document.createElement('span');
    ballCluster.className = 'holo-ball-cluster';

    const ballLabel = document.createElement('span');
    ballLabel.className = 'holo-ball-label';
    ballLabel.textContent = 'BALL';
    this.ballLabelEl = ballLabel;

    this.ballOrbsContainer = document.createElement('span');
    this.ballOrbsContainer.className = 'holo-ball-orbs';
    this.ensureBallOrbCapacity(INITIAL_BALL_ORB_POOL);

    ballCluster.append(ballLabel, this.ballOrbsContainer);

    this.desktopRankPillEl = document.createElement('span');
    this.desktopRankPillEl.className = 'holo-rank-pill holo-is-hidden';

    ballTimeStrip.append(ballCluster, this.desktopRankPillEl);

    this.modifiersRowEl = document.createElement('div');
    this.modifiersRowEl.className = 'holo-modifiers-row';

    this.modifiersIdleEl = document.createElement('span');
    this.modifiersIdleEl.className = 'holo-modifiers-idle';
    this.modifiersIdleEl.textContent = 'STANDARD SCORING';

    this.ballSaveChipEl = document.createElement('span');
    this.ballSaveChipEl.className = 'holo-microchip is-emerald holo-is-hidden';
    this.ballSaveChipEl.textContent = 'BALL SAVE';

    this.extraBallChipEl = document.createElement('span');
    this.extraBallChipEl.className = 'holo-microchip is-gold holo-is-hidden';

    this.modifiersRowEl.append(
      this.modifiersIdleEl,
      this.ballSaveChipEl,
      this.extraBallChipEl,
    );

    for (let i = 0; i < FEATURE_CHIP_POOL_SIZE; i++) {
      const chipEl = document.createElement('span');
      chipEl.className = 'holo-feature-chip is-accent holo-is-hidden';
      this.modifiersRowEl.appendChild(chipEl);
      this.featureChipSlots.push({
        el: chipEl,
        visible: false,
        label: '',
        tone: 'accent',
        variant: 'default',
      });
    }

    statusSection.append(ballTimeStrip, this.modifiersRowEl);

    // Fixed-Height Callout Slot (single-line headline + single-line subtext + slim 3px mission progress bar)
    const calloutWrap = document.createElement('div');
    calloutWrap.className = 'holo-callout-wrap';
    this.calloutWrapEl = calloutWrap;

    this.calloutProgressTrackEl = document.createElement('div');
    this.calloutProgressTrackEl.className = 'holo-callout-bar holo-is-hidden';
    this.calloutProgressFillEl = document.createElement('div');
    this.calloutProgressFillEl.className = 'holo-callout-bar-fill';
    this.calloutProgressTrackEl.appendChild(this.calloutProgressFillEl);

    this.headlineEl = document.createElement('div');
    this.headlineEl.className = 'holo-headline';

    this.subtextEl = document.createElement('div');
    this.subtextEl.className = 'holo-subtext holo-is-hidden';

    calloutWrap.append(this.calloutProgressTrackEl, this.headlineEl, this.subtextEl);

    // Fixed 4-Row Live Scoring Feed (shows exact points & rule modifiers as they happen)
    const feedSection = document.createElement('div');
    feedSection.className = 'holo-feed-section';

    const feedHeader = document.createElement('div');
    feedHeader.className = 'holo-feed-header';
    const feedTitle = document.createElement('span');
    feedTitle.className = 'holo-feed-title';
    feedTitle.textContent = 'LIVE SCORING';
    feedHeader.appendChild(feedTitle);

    const feedList = document.createElement('div');
    feedList.className = 'holo-feed-list';

    for (let i = 0; i < SCORE_FEED_SLOT_COUNT; i++) {
      const rowEl = document.createElement('div');
      rowEl.className =
        i === 0 ? 'holo-feed-row is-latest is-empty' : 'holo-feed-row is-empty';

      const labelEl = document.createElement('span');
      labelEl.className = 'holo-feed-label';
      labelEl.textContent = '—';

      const valueEl = document.createElement('span');
      valueEl.className = 'holo-feed-value is-accent';

      rowEl.append(labelEl, valueEl);
      feedList.appendChild(rowEl);

      this.scoreFeedSlots.push({
        rowEl,
        labelEl,
        valueEl,
        id: 0,
        hasEntry: false,
        label: '',
        formattedValue: '',
        tone: 'accent',
      });
    }

    feedSection.append(feedHeader, feedList);

    // Fixed-Height Bottom Objective Footer (Pips + Secondary Metric + Game Over Overlay)
    const objectiveSection = document.createElement('div');
    objectiveSection.className = 'holo-objective-section';

    this.progressWrapEl = document.createElement('div');
    this.progressWrapEl.className = 'holo-progress-wrap';

    this.progressLabelEl = document.createElement('div');
    this.progressLabelEl.className = 'holo-progress-label';

    this.pipsRowEl = document.createElement('div');
    this.pipsRowEl.className = 'holo-pips-row is-bars';
    this.ensurePipCapacity(INITIAL_PIP_POOL);

    this.progressWrapEl.append(this.progressLabelEl, this.pipsRowEl);

    this.secondaryRowEl = document.createElement('div');
    this.secondaryRowEl.className = 'holo-secondary-row';

    this.secondaryLabelEl = document.createElement('span');
    this.secondaryLabelEl.className = 'holo-secondary-label';

    this.secondaryValueEl = document.createElement('span');
    this.secondaryValueEl.className = 'holo-secondary-value';

    this.secondaryRowEl.append(this.secondaryLabelEl, this.secondaryValueEl);

    objectiveSection.append(this.progressWrapEl, this.secondaryRowEl);

    rightWing.append(
      telemetryHeader,
      scoreGroup,
      statusSection,
      calloutWrap,
      feedSection,
      objectiveSection,
    );

    // -----------------------------------------------------------------------
    // 3. END-OF-GAME TOP-10 NAME ENTRY HOLOGRAM CARD
    // -----------------------------------------------------------------------
    this.nameModalEl = document.createElement('div');
    this.nameModalEl.className = 'holo-name-modal';
    this.nameModalEl.setAttribute('role', 'dialog');
    this.nameModalEl.setAttribute('aria-modal', 'true');
    this.nameModalEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.nameModalEl.addEventListener('click', (e) => e.stopPropagation());

    this.modalKickerEl = document.createElement('div');
    this.modalKickerEl.className = 'holo-modal-kicker';
    this.modalKickerEl.textContent = 'NEW HIGH SCORE  •  RANK #1';

    this.modalScoreEl = document.createElement('div');
    this.modalScoreEl.className = 'holo-modal-score';
    this.modalScoreEl.textContent = '0';

    this.nameInput = document.createElement('input');
    this.nameInput.type = 'text';
    this.nameInput.maxLength = 14;
    this.nameInput.autocomplete = 'off';
    this.nameInput.spellcheck = false;
    this.nameInput.placeholder = 'ENTER YOUR NAME';
    this.nameInput.className = 'holo-modal-input';
    this.nameInput.setAttribute('aria-label', 'Player Name');
    this.nameInput.setAttribute('enterkeyhint', 'done');
    this.nameInput.setAttribute('autocapitalize', 'characters');
    this.nameInput.setAttribute('inputmode', 'text');

    this.nameInput.addEventListener('keydown', (e) => {
      // Stop propagation so game InputController never eats A/S/D/Space/T/Arrows/Esc/Enter
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitName();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.skipName();
      }
    });

    this.nameInput.addEventListener('keyup', (e) => {
      e.stopPropagation();
    });

    const modalActions = document.createElement('div');
    modalActions.className = 'holo-modal-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'holo-modal-save';
    saveBtn.textContent = 'SAVE SCORE';
    saveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.submitName();
    });

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'holo-modal-skip';
    skipBtn.textContent = this.isTouchMode ? 'SKIP' : 'ESC TO SKIP';
    skipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.skipName();
    });
    this.modalSkipBtn = skipBtn;

    modalActions.append(saveBtn, skipBtn);
    this.nameModalEl.append(
      this.modalKickerEl,
      this.modalScoreEl,
      this.nameInput,
      modalActions,
    );

    // -----------------------------------------------------------------------
    // 4. COMPACT MOBILE & TABLET PLAY VIEW TOP HUD BAR (Hidden on Desktop)
    // -----------------------------------------------------------------------
    this.mobileLbBackdropEl = document.createElement('div');
    this.mobileLbBackdropEl.className = 'holo-lb-backdrop';
    this.mobileLbBackdropEl.setAttribute('aria-hidden', 'true');
    this.mobileLbBackdropEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.setMobileLeaderboardOpen(false);
    });

    this.mobilePlayBarEl = document.createElement('div');
    this.mobilePlayBarEl.className = 'holo-mobile-play-bar';
    this.mobilePlayBarEl.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.mobilePlayBarEl.addEventListener('click', (e) => e.stopPropagation());

    const mTopRow = document.createElement('div');
    mTopRow.className = 'holo-m-row holo-m-controls';

    const mLeftCluster = document.createElement('div');
    mLeftCluster.className = 'holo-m-cluster holo-m-cluster-left';
    this.mobileLeftClusterEl = mLeftCluster;

    const mBackBtn = document.createElement('button');
    mBackBtn.type = 'button';
    mBackBtn.className = 'holo-m-btn holo-m-back-btn';
    mBackBtn.textContent = '‹ BACK';
    mBackBtn.setAttribute('aria-label', 'Back to arcade lobby');
    mBackBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      mBackBtn.blur();
      this.setMobileLeaderboardOpen(false);
      this.callbacks.onStepBackToArcade();
    });

    this.mobileLbBtn = document.createElement('button');
    this.mobileLbBtn.type = 'button';
    this.mobileLbBtn.className = 'holo-m-btn holo-m-lb-btn';
    this.mobileLbBtn.textContent = 'LEADERBOARD';
    this.mobileLbBtn.setAttribute('aria-label', 'Toggle leaderboard');
    this.mobileLbBtn.setAttribute('aria-expanded', 'false');
    this.mobileLbBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobileLbBtn.blur();
      this.setMobileLeaderboardOpen(!this.mobileLeaderboardOpen);
    });

    mLeftCluster.append(mBackBtn, this.mobileLbBtn);

    const mRightCluster = document.createElement('div');
    mRightCluster.className = 'holo-m-cluster holo-m-cluster-right';
    this.mobileRightClusterEl = mRightCluster;

    this.mobileMuteBtn = document.createElement('button');
    this.mobileMuteBtn.type = 'button';
    this.mobileMuteBtn.className = 'holo-m-btn holo-m-mute-btn';
    this.mobileMuteBtn.setAttribute('aria-label', 'Toggle audio mute');
    this.mobileMuteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobileMuteBtn.blur();
      this.callbacks.onToggleMute?.();
    });

    this.mobileGfxBtn = document.createElement('button');
    this.mobileGfxBtn.type = 'button';
    this.mobileGfxBtn.className = 'holo-m-btn holo-m-gfx-btn';
    this.mobileGfxBtn.setAttribute('aria-label', 'Cycle graphics quality preset');
    this.mobileGfxBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobileGfxBtn.blur();
      this.cycleQualityPreset();
    });

    this.mobileHelpBtn = document.createElement('button');
    this.mobileHelpBtn.type = 'button';
    this.mobileHelpBtn.className = 'holo-m-btn holo-m-help-btn';
    this.mobileHelpBtn.textContent = '?';
    this.mobileHelpBtn.setAttribute('aria-label', 'Show touch control zones');
    this.mobileHelpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.mobileHelpBtn.blur();
      this.callbacks.onToggleTouchHelp?.();
    });

    mRightCluster.append(this.mobileMuteBtn, this.mobileGfxBtn, this.mobileHelpBtn);
    mTopRow.append(mLeftCluster, mRightCluster);

    const mScoreRow = document.createElement('div');
    mScoreRow.className = 'holo-m-row holo-m-telemetry';
    this.mobileTelemetryRowEl = mScoreRow;

    const mScoreWrap = document.createElement('div');
    mScoreWrap.className = 'holo-m-score-wrap';

    this.mobileScoreEl = document.createElement('span');
    this.mobileScoreEl.className = 'holo-m-score';
    this.mobileScoreEl.textContent = '0';

    this.mobileMultEl = document.createElement('span');
    this.mobileMultEl.className = 'holo-m-mult is-base';

    this.mobileMultLabelEl = document.createElement('span');
    this.mobileMultLabelEl.className = 'holo-m-mult-label';
    this.mobileMultLabelEl.textContent = 'SCORE MOD';

    this.mobileMultValEl = document.createElement('span');
    this.mobileMultValEl.className = 'holo-m-mult-val';
    this.mobileMultValEl.textContent = '1×';

    this.mobileMultEl.append(this.mobileMultLabelEl, this.mobileMultValEl);

    mScoreWrap.append(this.mobileScoreEl, this.mobileMultEl);

    const mBallTimeCluster = document.createElement('div');
    mBallTimeCluster.className = 'holo-m-cluster holo-m-ball-time';

    const mBallRow = document.createElement('span');
    mBallRow.className = 'holo-m-ball-row';

    this.mobileBallOrbsContainer = document.createElement('span');
    this.mobileBallOrbsContainer.className = 'holo-ball-orbs holo-m-ball-orbs';
    this.ensureMobileBallOrbCapacity(INITIAL_BALL_ORB_POOL);

    this.mobileExtraBallBadgeEl = document.createElement('span');
    this.mobileExtraBallBadgeEl.className = 'holo-m-eb-badge holo-is-hidden';

    mBallRow.append(this.mobileBallOrbsContainer, this.mobileExtraBallBadgeEl);

    this.mobileRankPillEl = document.createElement('span');
    this.mobileRankPillEl.className = 'holo-m-rank-pill holo-is-hidden';

    mBallTimeCluster.append(mBallRow, this.mobileRankPillEl);

    mScoreRow.append(mScoreWrap, mBallTimeCluster);
    this.mobilePlayBarEl.append(mTopRow, mScoreRow);

    // Unified Mobile/Tablet Backbox Telemetry Deck (equal content to desktop, strictly above playfield)
    this.mobileDeckEl = document.createElement('div');
    this.mobileDeckEl.className = 'holo-m-deck';
    this.mobileDeckEl.setAttribute('aria-hidden', 'true');

    this.mobileDeckProgressTrackEl = document.createElement('div');
    this.mobileDeckProgressTrackEl.className = 'holo-m-deck-bar holo-is-hidden';
    this.mobileDeckProgressFillEl = document.createElement('div');
    this.mobileDeckProgressFillEl.className = 'holo-m-deck-bar-fill';
    this.mobileDeckProgressTrackEl.appendChild(this.mobileDeckProgressFillEl);

    const mDeckTop = document.createElement('div');
    mDeckTop.className = 'holo-m-deck-top';

    this.mobileDeckTitleEl = document.createElement('span');
    this.mobileDeckTitleEl.className = 'holo-m-deck-title';

    this.mobileDeckChipsEl = document.createElement('span');
    this.mobileDeckChipsEl.className = 'holo-m-deck-chips';

    for (let i = 0; i < MOBILE_DECK_CHIP_POOL_SIZE; i++) {
      const chipEl = document.createElement('span');
      chipEl.className = 'holo-m-deck-chip is-accent holo-is-hidden';
      this.mobileDeckChipsEl.appendChild(chipEl);
      this.mobileDeckChipSlots.push({
        el: chipEl,
        visible: false,
        label: '',
        tone: 'accent',
        variant: 'default',
      });
    }

    mDeckTop.append(this.mobileDeckTitleEl, this.mobileDeckChipsEl);

    this.mobileDeckSubEl = document.createElement('div');
    this.mobileDeckSubEl.className = 'holo-m-deck-sub holo-is-hidden';

    const mDeckBottom = document.createElement('div');
    mDeckBottom.className = 'holo-m-deck-bottom';

    this.mobileDeckProgressWrapEl = document.createElement('div');
    this.mobileDeckProgressWrapEl.className = 'holo-m-deck-progress';

    this.mobileDeckProgressLabelEl = document.createElement('span');
    this.mobileDeckProgressLabelEl.className = 'holo-m-deck-progress-label';

    this.mobileDeckPipsRowEl = document.createElement('div');
    this.mobileDeckPipsRowEl.className = 'holo-pips-row holo-m-deck-pips is-bars';
    this.ensureMobilePipCapacity(INITIAL_PIP_POOL);

    this.mobileDeckProgressWrapEl.append(
      this.mobileDeckProgressLabelEl,
      this.mobileDeckPipsRowEl,
    );

    this.mobileDeckSecondaryEl = document.createElement('span');
    this.mobileDeckSecondaryEl.className = 'holo-m-deck-secondary';

    this.mobileDeckSecondaryLabelEl = document.createElement('span');
    this.mobileDeckSecondaryLabelEl.className = 'holo-m-deck-sec-label';

    this.mobileDeckSecondaryValueEl = document.createElement('span');
    this.mobileDeckSecondaryValueEl.className = 'holo-m-deck-sec-val';

    this.mobileDeckSecondaryEl.append(
      this.mobileDeckSecondaryLabelEl,
      this.mobileDeckSecondaryValueEl,
    );

    mDeckBottom.append(this.mobileDeckProgressWrapEl, this.mobileDeckSecondaryEl);
    this.mobileDeckEl.append(
      this.mobileDeckProgressTrackEl,
      mDeckTop,
      this.mobileDeckSubEl,
      mDeckBottom,
    );

    // Spatial playfield holographic score-number popups layer (pre-allocated 16-slot ring pool)
    this.popupsLayerEl = document.createElement('div');
    this.popupsLayerEl.className = 'holo-popups-layer';
    this.popupsLayerEl.setAttribute('aria-hidden', 'true');

    for (let i = 0; i < SCORE_POPUP_POOL_SIZE; i++) {
      const popupEl = document.createElement('span');
      popupEl.className = 'holo-score-popup';
      this.popupsLayerEl.appendChild(popupEl);
      this.scorePopupSlots.push({
        el: popupEl,
        active: false,
        animToggle: false,
        spawnMs: 0,
        x: 0,
        y: 0,
        label: '',
      });
    }

    this.applyQualityButtonState(this.qualityPreset);
    this.applyMuteButtonState(this.muted);
    this.applyLayoutModeClasses();

    this.root.append(
      arcadePill,
      this.lobbySwipeHintEl,
      this.lobbyMuteBtn,
      this.lobbyGfxBtn,
      this.popupsLayerEl,
      this.mobileLbBackdropEl,
      this.mobilePlayBarEl,
      this.mobileDeckEl,
      leftWing,
      rightWing,
      this.nameModalEl,
    );
    container.appendChild(this.root);

    window.addEventListener('keydown', this.onWindowCaptureKeyDownBound, {
      capture: true,
    });
    window.addEventListener('resize', this.onViewportResizeBound);
    window.addEventListener('orientationchange', this.onViewportResizeBound);
    if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
      window.visualViewport.addEventListener('resize', this.onViewportResizeBound);
    }
  }

  public update(state: HolographicHudState): void {
    if (this.disposed) return;

    // 1. Dynamic machine accent tokens
    if (state.accentHex !== this.prevAccentHex) {
      this.prevAccentHex = state.accentHex;
      this.root.style.setProperty('--holo-accent', state.accentHex);
    }

    if (state.accentGlowRgba !== this.prevAccentGlowRgba) {
      this.prevAccentGlowRgba = state.accentGlowRgba;
      this.root.style.setProperty('--holo-glow', state.accentGlowRgba);
    }

    if (state.machineId !== this.prevMachineId) {
      this.prevMachineId = state.machineId;
      this.root.dataset.machine = state.machineId;
      this.hideAllScorePopups();
      const headId =
        state.scoreFeed && state.scoreFeed.length > 0 ? state.scoreFeed[0].id : 0;
      this.lastSpawnedPopupId = state.cameraMode === 'PLAY' ? 0 : headId;
      this.lastPopupSlotIdx = -1;
    }

    const nextScheme = state.controlScheme ?? 'pinball';
    if (nextScheme !== this.prevControlScheme) {
      this.prevControlScheme = nextScheme;
      this.root.dataset.scheme = nextScheme;
    }

    // 2. Spatial mode switching ('ARCADE' vs 'PLAY')
    if (state.cameraMode !== this.prevCameraMode) {
      this.prevCameraMode = state.cameraMode;
      const isArcade = state.cameraMode === 'ARCADE';
      this.root.classList.toggle('is-arcade', isArcade);
      this.root.classList.toggle('is-play', !isArcade);
      if (isArcade) {
        this.hideAllScorePopups();
        if (this.mobileLeaderboardOpen) {
          this.setMobileLeaderboardOpen(false);
        }
      }
    }

    // 3. Machine identity & arcade pill controls
    if (state.machineTitle !== this.prevMachineTitle) {
      this.prevMachineTitle = state.machineTitle;
      this.pillTitleEl.textContent = state.machineTitle;
      this.rightMachineWhisperEl.textContent = state.machineTitle;
    }

    if (state.machineSubtitle !== this.prevMachineSubtitle) {
      this.prevMachineSubtitle = state.machineSubtitle;
      this.pillSubtitleEl.textContent = state.machineSubtitle;
      this.pillSubtitleEl.classList.toggle(
        'holo-is-hidden',
        state.machineSubtitle.length === 0,
      );
    }

    if (state.canCyclePrev !== this.prevCanCyclePrev) {
      this.prevCanCyclePrev = state.canCyclePrev;
      this.pillPrevBtn.disabled = !state.canCyclePrev;
      this.pillPrevBtn.classList.toggle('is-disabled', !state.canCyclePrev);
    }

    if (state.canCycleNext !== this.prevCanCycleNext) {
      this.prevCanCycleNext = state.canCycleNext;
      this.pillNextBtn.disabled = !state.canCycleNext;
      this.pillNextBtn.classList.toggle('is-disabled', !state.canCycleNext);
    }

    const leaderboardSameRef = state.leaderboard === this.prevLeaderboardRef;

    // Top #1 High Score whisper in Arcade Pill
    if (!leaderboardSameRef || this.prevPillHasRecord === null) {
      const topEntry =
        state.leaderboard.length > 0 ? state.leaderboard[0] : undefined;
      const hasTopRecord = topEntry !== undefined && topEntry.score > 0;

      if (hasTopRecord !== this.prevPillHasRecord) {
        this.prevPillHasRecord = hasTopRecord;
        this.pillRecordSepEl.classList.toggle('holo-is-hidden', !hasTopRecord);
        this.pillRecordWrapEl.classList.toggle('holo-is-hidden', !hasTopRecord);
        if (!hasTopRecord) {
          this.prevPillRawName = null;
          this.prevPillRecordName = '';
          this.prevPillRecordScore = -1;
          this.prevPillFormattedScore = '';
        }
      }

      if (hasTopRecord) {
        if (topEntry.name !== this.prevPillRawName) {
          this.prevPillRawName = topEntry.name;
          const topName = topEntry.name.trim() || 'PLAYER';
          if (topName !== this.prevPillRecordName) {
            this.prevPillRecordName = topName;
            this.pillRecordNameEl.textContent = topName;
          }
        }
        const topScore = Number.isFinite(topEntry.score)
          ? Math.max(0, Math.round(topEntry.score))
          : 0;
        if (topScore !== this.prevPillRecordScore) {
          this.prevPillRecordScore = topScore;
          this.prevPillFormattedScore = formatScore(topScore);
          this.pillRecordScoreEl.textContent = this.prevPillFormattedScore;
        }
      }
    }

    // 4. Left Hologram — Top 10 Leaderboard & Projected Live Rank
    const projectedRank = state.projectedRank;
    const projectedRankSame = projectedRank === this.prevProjectedRank;

    if (!projectedRankSame) {
      this.prevProjectedRank = projectedRank;
      const validPace =
        projectedRank !== null &&
        projectedRank >= 1 &&
        projectedRank <= LEADERBOARD_SLOT_COUNT;
      if (validPace !== this.prevPaceVisible) {
        this.prevPaceVisible = validPace;
        this.lbPaceEl.classList.toggle('holo-is-hidden', !validPace);
      }
      if (validPace) {
        this.lbPaceEl.textContent = `PACE #${formatRankTwoDigit(projectedRank)}`;
      }
    }

    if (!leaderboardSameRef || !projectedRankSame) {
      this.prevLeaderboardRef = state.leaderboard;
      this.prevLeaderboardLen = state.leaderboard.length;

      for (let i = 0; i < LEADERBOARD_SLOT_COUNT; i++) {
        const slot = this.lbRows[i];
        const isProjected = projectedRank === i + 1;

        if (isProjected !== slot.isProjected) {
          slot.isProjected = isProjected;
          slot.rowEl.classList.toggle('is-projected', isProjected);
        }

        if (leaderboardSameRef) {
          continue;
        }

        const entry =
          i < this.prevLeaderboardLen ? state.leaderboard[i] : undefined;
        const hasEntry = entry !== undefined && entry.score > 0;

        if (!hasEntry) {
          if (slot.hasEntry !== false) {
            slot.hasEntry = false;
            slot.rawName = null;
            slot.name = '';
            slot.rawDateSet = null;
            slot.formattedDate = '';
            slot.score = -1;
            slot.formattedScore = '';
            slot.rowEl.classList.add('is-empty');
            slot.dateEl.classList.add('holo-is-hidden');
            slot.nameEl.textContent = '—';
            slot.dateEl.textContent = '';
            slot.scoreEl.textContent = '';
          }
        } else {
          if (slot.hasEntry !== true) {
            slot.hasEntry = true;
            slot.rowEl.classList.remove('is-empty');
            slot.dateEl.classList.remove('holo-is-hidden');
          }

          if (entry.name !== slot.rawName) {
            slot.rawName = entry.name;
            const entryName = entry.name.trim() || 'PLAYER';
            if (entryName !== slot.name) {
              slot.name = entryName;
              slot.nameEl.textContent = entryName;
            }
          }

          if (entry.dateSet !== slot.rawDateSet) {
            slot.rawDateSet = entry.dateSet;
            const nextDate = formatDateDdMmYyyy(entry.dateSet);
            if (nextDate !== slot.formattedDate) {
              slot.formattedDate = nextDate;
              slot.dateEl.textContent = nextDate;
            }
          }

          const entryScore = Number.isFinite(entry.score)
            ? Math.max(0, Math.round(entry.score))
            : 0;
          if (entryScore !== slot.score) {
            slot.score = entryScore;
            slot.formattedScore =
              i === 0 &&
              entryScore === this.prevPillRecordScore &&
              this.prevPillFormattedScore.length > 0
                ? this.prevPillFormattedScore
                : formatScore(entryScore);
            slot.scoreEl.textContent = slot.formattedScore;
          }
        }
      }
    }

    // 5. Right Hologram — Hero Score & Multiplier
    const roundedScore = Number.isFinite(state.score)
      ? Math.max(0, Math.round(state.score))
      : 0;
    if (roundedScore !== this.prevScore) {
      this.prevScore = roundedScore;
      const formattedScore = formatScore(roundedScore);
      this.heroScoreEl.textContent = formattedScore;
      this.mobileScoreEl.textContent = formattedScore;
      const digitsTier: 0 | 1 | 2 =
        formattedScore.length >= 12 ? 2 : formattedScore.length >= 10 ? 1 : 0;
      if (digitsTier !== this.prevScoreDigitsTier) {
        this.prevScoreDigitsTier = digitsTier;
        this.heroScoreEl.classList.toggle('is-long-score', digitsTier === 1);
        this.heroScoreEl.classList.toggle('is-mega-score', digitsTier === 2);
        this.mobileScoreEl.classList.toggle('is-long-score', digitsTier === 1);
        this.mobileScoreEl.classList.toggle('is-mega-score', digitsTier === 2);
      }
    }

    const multLabel =
      state.multiplierLabel ?? (state.machineId === 'batman_1991' ? 'BONUS MOD' : 'SCORE MOD');
    const multLabelChanged = multLabel !== this.prevMultiplierLabel;
    if (multLabelChanged) {
      this.prevMultiplierLabel = multLabel;
      this.multiplierLabelEl.textContent = multLabel;
      this.mobileMultLabelEl.textContent = multLabel;
    }

    if (state.multiplier !== this.prevMultiplier || multLabelChanged) {
      this.prevMultiplier = state.multiplier;
      const clampedMult = Math.max(1, Math.round(state.multiplier || 1));
      const isStageBadge =
        multLabel === 'STAGE' || multLabel === 'WAVE' || multLabel === 'COINS' || multLabel === 'BET';
      const isBoosted = clampedMult > 1;
      const multText = isStageBadge ? String(clampedMult) : `${clampedMult}×`;
      this.multiplierValEl.textContent = multText;
      this.mobileMultValEl.textContent = multText;
      if (isBoosted !== this.prevShowMultiplier) {
        this.prevShowMultiplier = isBoosted;
        this.multiplierPillEl.classList.toggle('is-base', !isBoosted);
        this.multiplierPillEl.classList.toggle('is-boosted', isBoosted);
        this.mobileMultEl.classList.toggle('is-base', !isBoosted);
        this.mobileMultEl.classList.toggle('is-boosted', isBoosted);
      }
    }

    // 6. Ball / Lives Orbs & Custom Labels
    const livesLabel = state.livesLabel ?? 'BALL';
    if (livesLabel !== this.prevLivesLabel) {
      this.prevLivesLabel = livesLabel;
      this.ballLabelEl.textContent = livesLabel;
    }

    const idleModText = state.idleModifierText ?? 'STANDARD SCORING';
    if (idleModText !== this.prevIdleModifierText) {
      this.prevIdleModifierText = idleModText;
      this.modifiersIdleEl.textContent = idleModText;
    }

    if (
      state.ballNumber !== this.prevBallNumber ||
      state.totalBalls !== this.prevTotalBalls ||
      state.gameState !== this.prevGameState
    ) {
      this.prevBallNumber = state.ballNumber;
      this.prevTotalBalls = state.totalBalls;
      this.prevGameState = state.gameState;
      this.syncBallOrbs(state.ballNumber, state.totalBalls, state.gameState);
    }

    // Fixed-height Active Modifiers strip (BALL SAVE / +1 EXTRA BALL or EXTRA SHIP / active feature chips)
    const extraLifeLabel = state.extraLifeLabel ?? 'EXTRA BALL';
    if (
      state.ballSaveActive !== this.prevBallSaveActive ||
      state.extraBalls !== this.prevExtraBalls ||
      extraLifeLabel !== this.prevExtraLifeLabel
    ) {
      this.prevBallSaveActive = state.ballSaveActive;
      this.prevExtraBalls = state.extraBalls;
      this.prevExtraLifeLabel = extraLifeLabel;

      const hasExtra = state.extraBalls > 0;
      this.ballOrbsContainer.classList.toggle('is-ball-save', state.ballSaveActive);
      this.mobileBallOrbsContainer.classList.toggle('is-ball-save', state.ballSaveActive);
      this.ballSaveChipEl.classList.toggle(
        'holo-is-hidden',
        !state.ballSaveActive,
      );
      this.extraBallChipEl.classList.toggle('holo-is-hidden', !hasExtra);
      this.mobileExtraBallBadgeEl.classList.toggle('holo-is-hidden', !hasExtra);
      if (hasExtra) {
        this.extraBallChipEl.textContent = `+${state.extraBalls} ${extraLifeLabel}`;
        this.mobileExtraBallBadgeEl.textContent = `+${state.extraBalls}`;
      }
    }

    // Permanent persistent Rank Pill alongside SCORE MOD / ball-dot cluster
    const nextRankLabel = state.rankLabel && state.rankLabel.length > 0 ? state.rankLabel : null;
    if (nextRankLabel !== this.prevRankLabel) {
      this.prevRankLabel = nextRankLabel;
      const showRank = nextRankLabel !== null;
      this.desktopRankPillEl.classList.toggle('holo-is-hidden', !showRank);
      this.mobileRankPillEl.classList.toggle('holo-is-hidden', !showRank);
      if (showRank) {
        this.desktopRankPillEl.textContent = nextRankLabel;
        this.mobileRankPillEl.textContent = nextRankLabel;
      }
    }

    this.syncFeatureChips(
      state.featureChips,
      state.ballSaveActive,
      state.extraBalls,
      state.deckBadge,
      state.deckPerks,
    );
    this.syncScoreFeed(state.scoreFeed, state.cameraMode === 'PLAY', state.machineId);

    // 7. Objective Callout, Mission Queued/Active Distinction, 3px Progress Bar, Hairline Pips & Secondary Metric
    const nextMissionMode = state.missionCardMode ?? 'default';
    if (nextMissionMode !== this.prevMissionCardMode) {
      this.prevMissionCardMode = nextMissionMode;
      const isQueued = nextMissionMode === 'queued';
      const isActive = nextMissionMode === 'active';
      this.mobileDeckEl.classList.toggle('is-mission-queued', isQueued);
      this.mobileDeckEl.classList.toggle('is-mission-active', isActive);
      this.calloutWrapEl.classList.toggle('is-mission-queued', isQueued);
      this.calloutWrapEl.classList.toggle('is-mission-active', isActive);
    }

    const rawRatio = state.missionProgressRatio;
    const nextProgressPct =
      typeof rawRatio === 'number' && Number.isFinite(rawRatio)
        ? Math.round(Math.max(0, Math.min(1, rawRatio)) * 1000) / 10
        : null;
    if (nextProgressPct !== this.prevMissionProgressPct) {
      const wasVisible = this.prevMissionProgressPct !== null;
      const isVisible = nextProgressPct !== null;
      this.prevMissionProgressPct = nextProgressPct;
      if (isVisible !== wasVisible) {
        this.mobileDeckProgressTrackEl.classList.toggle('holo-is-hidden', !isVisible);
        this.calloutProgressTrackEl.classList.toggle('holo-is-hidden', !isVisible);
      }
      if (isVisible) {
        const pctStr = `${nextProgressPct}%`;
        this.mobileDeckProgressFillEl.style.setProperty('--mission-progress', pctStr);
        this.calloutProgressFillEl.style.setProperty('--mission-progress', pctStr);
      }
    }
    const rawHeadline =
      this.isTouchMode && state.touchHeadline !== undefined ? state.touchHeadline : state.headline;
    const displayHeadline = adaptTextForTouch(rawHeadline, this.isTouchMode);
    if (displayHeadline !== this.prevHeadline) {
      this.prevHeadline = displayHeadline;
      this.headlineEl.textContent = displayHeadline;
      this.mobileDeckTitleEl.textContent = displayHeadline;
    }

    if (state.isEventCallout !== this.prevIsEventCallout) {
      this.prevIsEventCallout = state.isEventCallout;
      this.headlineEl.classList.toggle('is-callout', state.isEventCallout);
      this.mobileDeckTitleEl.classList.toggle('is-callout', state.isEventCallout);
    }

    const rawSubtext =
      this.isTouchMode && state.touchSubtext !== undefined ? state.touchSubtext : state.subtext;
    const displaySubtext =
      rawSubtext !== null ? adaptTextForTouch(rawSubtext, this.isTouchMode) : null;
    if (displaySubtext !== this.prevSubtext) {
      this.prevSubtext = displaySubtext;
      const hasSubtext = displaySubtext !== null && displaySubtext.length > 0;
      this.subtextEl.classList.toggle('holo-is-hidden', !hasSubtext);
      this.subtextEl.textContent = hasSubtext ? displaySubtext : '';
      this.mobileDeckSubEl.classList.toggle('holo-is-hidden', !hasSubtext);
      this.mobileDeckSubEl.textContent = hasSubtext ? displaySubtext : '';
    }

    if (state.progressLabel !== this.prevProgressLabel) {
      this.prevProgressLabel = state.progressLabel;
      this.progressLabelEl.textContent = state.progressLabel;
      this.progressLabelEl.classList.toggle(
        'holo-is-hidden',
        state.progressLabel.length === 0,
      );
      const compactProgressLabel = state.progressLabel.includes('FLUGELHEIM')
        ? 'LOCK'
        : state.progressLabel;
      this.mobileDeckProgressLabelEl.textContent = compactProgressLabel;
      this.mobileDeckProgressLabelEl.classList.toggle(
        'holo-is-hidden',
        compactProgressLabel.length === 0,
      );
    }

    this.syncProgressPips(state.progressLabel, state.progressPips);

    if (state.secondaryLabel !== this.prevSecondaryLabel) {
      this.prevSecondaryLabel = state.secondaryLabel;
      this.secondaryLabelEl.textContent = state.secondaryLabel;
      this.mobileDeckSecondaryLabelEl.textContent =
        state.secondaryLabel === 'BATCAVE RAMP' ? 'RAMP' : state.secondaryLabel;
    }

    if (state.secondaryValue !== this.prevSecondaryValue) {
      this.prevSecondaryValue = state.secondaryValue;
      this.secondaryValueEl.textContent = state.secondaryValue;
      this.mobileDeckSecondaryValueEl.textContent = state.secondaryValue.replace(' PTS', '');
    }

    const secondaryVisible =
      state.secondaryLabel.length > 0 || state.secondaryValue.length > 0;
    if (secondaryVisible !== this.prevSecondaryVisible) {
      this.prevSecondaryVisible = secondaryVisible;
      this.secondaryRowEl.classList.toggle('holo-is-hidden', !secondaryVisible);
      this.mobileDeckSecondaryEl.classList.toggle('holo-is-hidden', !secondaryVisible);
    }

    // 8. Live Play Flag (hides non-active mobile score/stage/deck bloat when IDLE, PAUSED, or GAME_OVER)
    const isLivePlay =
      state.gameState === 'PLAYING' || state.gameState === 'BALL_SERVE_DELAY';
    if (isLivePlay !== this.prevIsLivePlay) {
      this.prevIsLivePlay = isLivePlay;
      this.root.classList.toggle('is-live-play', isLivePlay);
    }

    // 9. End-of-game Top-10 Name Entry Prompt
    const shouldShowPrompt =
      state.awaitingNameEntry && state.cameraMode === 'PLAY';
    if (shouldShowPrompt !== this.prevAwaitingNameEntry) {
      const wasVisible = this.prevAwaitingNameEntry === true;
      this.prevAwaitingNameEntry = shouldShowPrompt;
      this.isPromptVisible = shouldShowPrompt;
      this.nameModalEl.classList.toggle('is-visible', shouldShowPrompt);

      if (shouldShowPrompt && !wasVisible) {
        if (this.mobileLeaderboardOpen) {
          this.setMobileLeaderboardOpen(false);
        }
        this.openNamePrompt();
      } else if (!shouldShowPrompt && wasVisible) {
        this.closeNamePrompt();
      }
    }

    if (shouldShowPrompt) {
      const rank = state.achievedRank ?? state.projectedRank ?? 1;
      if (rank !== this.prevModalRank) {
        this.prevModalRank = rank;
        this.modalKickerEl.textContent = `NEW HIGH SCORE  •  RANK #${rank}`;
      }

      const displayFinalScore =
        state.finalScore > 0 ? state.finalScore : state.score;
      if (displayFinalScore !== this.prevModalScore) {
        this.prevModalScore = displayFinalScore;
        this.modalScoreEl.textContent = formatScore(displayFinalScore);
      }
    }
  }

  public isNameInputFocused(): boolean {
    if (this.disposed) return false;
    return this.isPromptVisible || document.activeElement === this.nameInput;
  }

  public isMobileLeaderboardOpen(): boolean {
    if (this.disposed) return false;
    return this.mobileLeaderboardOpen;
  }

  public getQualityPreset(): HudQualityPreset {
    return this.qualityPreset;
  }

  public setQualityPreset(preset: HudQualityPreset): void {
    if (this.disposed || preset === this.qualityPreset) return;
    this.qualityPreset = preset;
    this.applyQualityButtonState(preset);
  }

  public setMuted(muted: boolean): void {
    if (this.disposed) return;
    const next = Boolean(muted);
    if (next === this.muted) return;
    this.muted = next;
    this.applyMuteButtonState(next);
  }

  public setTouchMode(isTouch: boolean): void {
    if (this.disposed) return;
    const next = Boolean(isTouch);
    if (next === this.isTouchMode) return;
    this.isTouchMode = next;
    if (next) {
      this.isCompactLayout = true;
    }
    this.applyLayoutModeClasses();
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
    this.hideAllScorePopups();

    this.setMobileLeaderboardOpen(false);
    window.removeEventListener('keydown', this.onWindowCaptureKeyDownBound, {
      capture: true,
    });
    window.removeEventListener('pointerdown', this.onWindowCapturePointerDownBound, {
      capture: true,
    });
    window.removeEventListener('resize', this.onViewportResizeBound);
    window.removeEventListener('orientationchange', this.onViewportResizeBound);
    if (typeof window.visualViewport !== 'undefined' && window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this.onViewportResizeBound);
    }

    if (document.activeElement === this.nameInput) {
      this.nameInput.blur();
    }

    this.isPromptVisible = false;
    this.root.remove();

    if (this.prevContainerInlinePosition !== null) {
      if (this.prevContainerInlinePosition === '') {
        this.container.style.removeProperty('position');
      } else {
        this.container.style.position = this.prevContainerInlinePosition;
      }
    }
  }

  private ensureBallOrbCapacity(required: number): void {
    while (this.ballOrbs.length < required) {
      const el = document.createElement('span');
      el.className = 'holo-ball-orb holo-is-hidden';
      this.ballOrbsContainer.appendChild(el);
      this.ballOrbs.push({
        el,
        visible: false,
        mode: 'none',
      });
    }
  }

  private ensureMobileBallOrbCapacity(required: number): void {
    while (this.mobileBallOrbs.length < required) {
      const el = document.createElement('span');
      el.className = 'holo-ball-orb holo-is-hidden';
      this.mobileBallOrbsContainer.appendChild(el);
      this.mobileBallOrbs.push({
        el,
        visible: false,
        mode: 'none',
      });
    }
  }

  private syncBallOrbPool(
    pool: BallOrbSlot[],
    count: number,
    ballNumber: number,
    gameState: HolographicHudState['gameState'],
  ): void {
    for (let i = 0; i < pool.length; i++) {
      const orb = pool[i];
      const shouldShow = i < count;

      if (shouldShow !== orb.visible) {
        orb.visible = shouldShow;
        orb.el.classList.toggle('holo-is-hidden', !shouldShow);
      }

      if (!shouldShow) continue;

      const idx1 = i + 1;
      let nextMode: BallOrbSlot['mode'];

      if (gameState === 'GAME_OVER') {
        nextMode = 'spent';
      } else if (gameState === 'IDLE') {
        nextMode = idx1 === 1 ? 'active' : 'remaining';
      } else {
        const clampedCurrent = Math.max(1, Math.min(ballNumber, count));
        if (idx1 < clampedCurrent) {
          nextMode = 'spent';
        } else if (idx1 === clampedCurrent) {
          nextMode = 'active';
        } else {
          nextMode = 'remaining';
        }
      }

      if (nextMode !== orb.mode) {
        orb.mode = nextMode;
        orb.el.classList.toggle('is-active', nextMode === 'active');
        orb.el.classList.toggle('is-remaining', nextMode === 'remaining');
        orb.el.classList.toggle('is-spent', nextMode === 'spent');
      }
    }
  }

  private syncBallOrbs(
    ballNumber: number,
    totalBalls: number,
    gameState: HolographicHudState['gameState'],
  ): void {
    const count = Math.max(1, Math.min(totalBalls || 3, 8));
    this.ensureBallOrbCapacity(count);
    this.ensureMobileBallOrbCapacity(count);
    this.syncBallOrbPool(this.ballOrbs, count, ballNumber, gameState);
    this.syncBallOrbPool(this.mobileBallOrbs, count, ballNumber, gameState);
  }

  private ensurePipCapacity(required: number): void {
    while (this.pipSlots.length < required) {
      const el = document.createElement('span');
      el.className = 'holo-pip holo-is-hidden';
      this.pipsRowEl.appendChild(el);
      this.pipSlots.push({
        el,
        visible: false,
        lit: false,
        blinking: false,
        label: '',
        color: '',
      });
    }
  }

  private ensureMobilePipCapacity(required: number): void {
    while (this.mobilePipSlots.length < required) {
      const el = document.createElement('span');
      el.className = 'holo-pip holo-is-hidden';
      this.mobileDeckPipsRowEl.appendChild(el);
      this.mobilePipSlots.push({
        el,
        visible: false,
        lit: false,
        blinking: false,
        label: '',
        color: '',
      });
    }
  }

  private syncFeatureChips(
    chips: readonly HudFeatureChip[] | undefined,
    ballSaveActive: boolean,
    extraBalls: number,
    deckBadge?: HudFeatureChip | null,
    deckPerks?: readonly HudFeatureChip[],
  ): void {
    const rawCount = chips ? chips.length : 0;
    const hasExtraBall = extraBalls > 0;
    let visibleCount = 0;

    for (let i = 0; i < FEATURE_CHIP_POOL_SIZE; i++) {
      const slot = this.featureChipSlots[i];
      const src = chips !== undefined && i < rawCount ? chips[i] : undefined;
      const nextLabel = src !== undefined ? src.label : '';
      const shouldShow = nextLabel.length > 0;

      if (shouldShow) {
        visibleCount += 1;
      }

      if (shouldShow !== slot.visible) {
        slot.visible = shouldShow;
        slot.el.classList.toggle('holo-is-hidden', !shouldShow);
      }

      if (!shouldShow) continue;

      const nextTone: HudFeatureChipTone = src!.tone ?? 'accent';
      if (nextTone !== slot.tone) {
        slot.el.classList.remove(`is-${slot.tone}`);
        slot.el.classList.add(`is-${nextTone}`);
        slot.tone = nextTone;
      }

      if (nextLabel !== slot.label) {
        slot.label = nextLabel;
        slot.el.textContent = nextLabel;
      }
    }

    const anyActive = ballSaveActive || hasExtraBall || visibleCount > 0;
    if (anyActive !== this.prevAnyModifierActive) {
      this.prevAnyModifierActive = anyActive;
      this.modifiersIdleEl.classList.toggle('holo-is-hidden', anyActive);
    }

    // Mirror active pill badge + compact secondary perk pills into the existing Telemetry Card pill slot
    let mCursor = 0;
    const assignMobileChip = (
      label: string,
      tone: HudFeatureChipTone,
      variant: 'default' | 'primary' | 'perk',
    ): void => {
      if (mCursor >= MOBILE_DECK_CHIP_POOL_SIZE) return;
      const slot = this.mobileDeckChipSlots[mCursor++];
      if (!slot.visible) {
        slot.visible = true;
        slot.el.classList.remove('holo-is-hidden');
      }
      if (tone !== slot.tone) {
        slot.el.classList.remove(`is-${slot.tone}`);
        slot.el.classList.add(`is-${tone}`);
        slot.tone = tone;
      }
      if (variant !== slot.variant) {
        slot.el.classList.toggle('is-primary-badge', variant === 'primary');
        slot.el.classList.toggle('is-perk-pill', variant === 'perk');
        slot.variant = variant;
      }
      if (label !== slot.label) {
        slot.label = label;
        slot.el.textContent = label;
      }
    };

    if (deckBadge !== undefined) {
      if (deckBadge && deckBadge.label.length > 0) {
        assignMobileChip(deckBadge.label, deckBadge.tone ?? 'accent', 'primary');
      }
      // Show at most 1 secondary status perk in the mobile deck header so chips never wrap or clutter
      if (deckPerks && deckPerks.length > 0 && mCursor < 2) {
        for (let i = 0; i < deckPerks.length && mCursor < 2; i++) {
          const perk = deckPerks[i];
          if (perk && perk.label.length > 0) {
            assignMobileChip(perk.label, perk.tone ?? 'emerald', 'perk');
          }
        }
      }
    } else {
      // Never duplicate +N extra ball here because mobileExtraBallBadgeEl already displays it beside the ball orbs
      if (ballSaveActive) {
        assignMobileChip('BALL SAVE', 'emerald', 'default');
      }
      for (let i = 0; i < rawCount && mCursor < 2; i++) {
        const src = chips![i];
        if (src && src.label.length > 0) {
          assignMobileChip(src.label, src.tone ?? 'accent', 'default');
        }
      }
    }
    for (let i = mCursor; i < MOBILE_DECK_CHIP_POOL_SIZE; i++) {
      const slot = this.mobileDeckChipSlots[i];
      if (slot.visible) {
        slot.visible = false;
        slot.label = '';
        slot.el.classList.add('holo-is-hidden');
      }
    }
  }

  private syncScoreFeed(
    feed: readonly HudScoreFeedItem[] | undefined,
    isPlayMode: boolean,
    machineId: string,
  ): void {
    const count = feed ? feed.length : 0;
    for (let i = 0; i < SCORE_FEED_SLOT_COUNT; i++) {
      const slot = this.scoreFeedSlots[i];
      const src = feed !== undefined && i < count ? feed[i] : undefined;
      const hasEntry = src !== undefined && src.id > 0;

      if (!hasEntry) {
        if (slot.hasEntry) {
          slot.hasEntry = false;
          slot.id = 0;
          slot.label = '';
          slot.formattedValue = '';
          slot.rowEl.classList.add('is-empty');
          slot.labelEl.textContent = '—';
          slot.valueEl.textContent = '';
        }
        continue;
      }

      if (!slot.hasEntry) {
        slot.hasEntry = true;
        slot.rowEl.classList.remove('is-empty');
      }

      if (src.id !== slot.id) {
        slot.id = src.id;
        if (src.label !== slot.label) {
          slot.label = src.label;
          slot.labelEl.textContent = src.label;
        }
        const multPrefix =
          src.multiplier && src.multiplier > 1 && src.points > 0
            ? `${src.multiplier}× `
            : '';
        const nextValue =
          src.points > 0
            ? `${multPrefix}+${formatCompactPoints(src.points)}`
            : src.multiplier && src.multiplier > 1
              ? `${src.multiplier}×`
              : 'ACTIVE';
        if (nextValue !== slot.formattedValue) {
          slot.formattedValue = nextValue;
          slot.valueEl.textContent = nextValue;
        }
        const nextTone: HudFeatureChipTone = src.tone ?? 'accent';
        if (nextTone !== slot.tone) {
          slot.valueEl.classList.remove(`is-${slot.tone}`);
          slot.valueEl.classList.add(`is-${nextTone}`);
          slot.tone = nextTone;
        }
      }
    }

    if (!isPlayMode || count === 0) {
      return;
    }

    // Spawn interactive holographic number-only popups at exact playfield event coordinates
    if (this.projectPlayfieldPoint && feed) {
      let maxSeenId = this.lastSpawnedPopupId;
      for (let i = count - 1; i >= 0; i--) {
        const item = feed[i];
        if (!item || item.id <= this.lastSpawnedPopupId) continue;
        if (item.id > maxSeenId) {
          maxSeenId = item.id;
        }
        if (
          item.points > 0 &&
          typeof item.playfieldX === 'number' &&
          typeof item.playfieldY === 'number' &&
          Number.isFinite(item.playfieldX) &&
          Number.isFinite(item.playfieldY)
        ) {
          this.spawnScorePopup(
            machineId,
            item.points,
            item.tone ?? 'accent',
            item.label,
            item.playfieldX,
            item.playfieldY,
            item.playfieldHeight ?? 0,
          );
        }
      }
      this.lastSpawnedPopupId = maxSeenId;
    }
  }

  private spawnScorePopup(
    machineId: string,
    points: number,
    tone: HudFeatureChipTone,
    label: string,
    playfieldX: number,
    playfieldY: number,
    playfieldHeight: number,
  ): void {
    if (this.disposed || !this.projectPlayfieldPoint) return;

    const projected = this.projectPlayfieldPoint(
      machineId,
      playfieldX,
      playfieldY,
      playfieldHeight,
      this.scratchScreenPoint,
    );
    if (!projected) return;

    const nowMs =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();

    const width = this.container.clientWidth || 390;
    const height = this.container.clientHeight || 844;
    const isBatman = machineId === 'batman_1991';
    const tierClass = isBatman
      ? points >= 500_000
        ? 'is-tier-lg'
        : points >= 50_000
          ? 'is-tier-md'
          : 'is-tier-sm'
      : points >= 20_000
        ? 'is-tier-lg'
        : points >= 5_000
          ? 'is-tier-md'
          : 'is-tier-sm';

    const formattedNumber = `+${formatCompactPoints(points)}`;
    const marginX = formattedNumber.length >= 6 ? 40 : 30;
    const marginTop = this.isTouchMode || this.isCompactLayout ? 156 : 52;
    const marginBottom = 60;

    // Coalesce rapid spinner ticks into the active spinner popup so numbers tick up cleanly in place
    let slotIdx = -1;
    if (label === 'SPINNER' && this.lastPopupSlotIdx >= 0) {
      const prevSlot = this.scorePopupSlots[this.lastPopupSlotIdx];
      if (prevSlot.active && prevSlot.label === 'SPINNER' && nowMs - prevSlot.spawnMs < 400) {
        slotIdx = this.lastPopupSlotIdx;
      }
    }

    let screenX = projected.x;
    let screenY = projected.y;

    if (slotIdx < 0) {
      // Gently stagger popups that fire simultaneously at nearly identical coordinates
      let nearCount = 0;
      for (let i = 0; i < this.scorePopupSlots.length; i++) {
        const s = this.scorePopupSlots[i];
        if (!s.active || nowMs - s.spawnMs > 240) continue;
        const dx = s.x - screenX;
        const dy = s.y - screenY;
        if (dx * dx + dy * dy < 24 * 24) {
          nearCount += 1;
        }
      }
      if (nearCount > 0) {
        const dir = (this.popupStaggerIdx++ & 1) === 0 ? 1 : -1;
        screenX += dir * (13 + (nearCount % 3) * 6);
        screenY -= 10 + (nearCount % 3) * 5;
      }

      slotIdx = this.nextPopupCursor;
      this.nextPopupCursor = (this.nextPopupCursor + 1) % this.scorePopupSlots.length;
    }

    screenX = Math.max(marginX, Math.min(width - marginX, screenX));
    screenY = Math.max(marginTop, Math.min(height - marginBottom, screenY));

    const slot = this.scorePopupSlots[slotIdx];
    slot.active = true;
    slot.animToggle = !slot.animToggle;
    slot.spawnMs = nowMs;
    slot.x = screenX;
    slot.y = screenY;
    slot.label = label;
    this.lastPopupSlotIdx = slotIdx;

    const el = slot.el;
    el.textContent = formattedNumber;
    el.style.left = `${Math.round(screenX)}px`;
    el.style.top = `${Math.round(screenY)}px`;
    // Alternate keyframe names to restart GPU transform/opacity animation with ZERO forced reflow
    el.className = `holo-score-popup is-active is-${tone} ${tierClass} ${
      slot.animToggle ? 'is-anim-a' : 'is-anim-b'
    }`;
  }

  private hideAllScorePopups(): void {
    for (let i = 0; i < this.scorePopupSlots.length; i++) {
      const slot = this.scorePopupSlots[i];
      if (!slot.active) continue;
      slot.active = false;
      slot.label = '';
      slot.el.className = 'holo-score-popup';
    }
    this.lastPopupSlotIdx = -1;
  }

  private syncPipPool(
    pool: ProgressPipSlot[],
    pips: readonly HudProgressPip[],
    pipCount: number,
    maxIdx: number,
    nextMode: 'bars' | 'pills',
  ): void {
    for (let i = 0; i < maxIdx; i++) {
      const slot = pool[i];
      const shouldShow = i < pipCount;

      if (shouldShow !== slot.visible) {
        slot.visible = shouldShow;
        slot.el.classList.toggle('holo-is-hidden', !shouldShow);
      }

      if (!shouldShow) continue;

      const src = pips[i];
      const nextLit = src.lit;
      const nextBlinking = Boolean(src.blinking);
      const nextLabel = nextMode === 'pills' ? src.label ?? '' : '';
      const nextColor = src.color ?? '';

      if (nextLit !== slot.lit) {
        slot.lit = nextLit;
        slot.el.classList.toggle('is-lit', nextLit);
      }

      if (nextBlinking !== slot.blinking) {
        slot.blinking = nextBlinking;
        slot.el.classList.toggle('is-blinking', nextBlinking);
      }

      if (nextLabel !== slot.label) {
        slot.label = nextLabel;
        slot.el.textContent = nextLabel;
      }

      if (nextColor !== slot.color) {
        slot.color = nextColor;
        if (nextColor.length > 0) {
          slot.el.style.setProperty('--pip-color', nextColor);
        } else {
          slot.el.style.removeProperty('--pip-color');
        }
      }
    }
  }

  private syncProgressPips(label: string, pips: readonly HudProgressPip[]): void {
    const pipCount = pips.length;
    const sectionVisible = pipCount > 0 || label.length > 0;

    if (sectionVisible !== this.prevProgressSectionVisible) {
      this.prevProgressSectionVisible = sectionVisible;
      this.progressWrapEl.classList.toggle('holo-is-hidden', !sectionVisible);
      this.mobileDeckProgressWrapEl.classList.toggle('holo-is-hidden', !sectionVisible);
    }

    if (pipCount > this.pipSlots.length) {
      this.ensurePipCapacity(pipCount);
    }
    if (pipCount > this.mobilePipSlots.length) {
      this.ensureMobilePipCapacity(pipCount);
    }

    let anyLabel = false;
    for (let i = 0; i < pipCount; i++) {
      const lbl = pips[i].label;
      if (lbl !== undefined && lbl.length > 0) {
        anyLabel = true;
        break;
      }
    }

    const nextMode: 'bars' | 'pills' = anyLabel ? 'pills' : 'bars';
    if (nextMode !== this.prevPipMode) {
      this.prevPipMode = nextMode;
      this.pipsRowEl.classList.toggle('is-bars', nextMode === 'bars');
      this.pipsRowEl.classList.toggle('is-pills', nextMode === 'pills');
      this.mobileDeckPipsRowEl.classList.toggle('is-bars', nextMode === 'bars');
      this.mobileDeckPipsRowEl.classList.toggle('is-pills', nextMode === 'pills');
    }

    const maxIdx = Math.max(
      pipCount,
      this.prevPipCount < 0 ? this.pipSlots.length : this.prevPipCount,
    );
    this.prevPipCount = pipCount;

    this.syncPipPool(this.pipSlots, pips, pipCount, maxIdx, nextMode);
    this.syncPipPool(this.mobilePipSlots, pips, pipCount, maxIdx, nextMode);
  }

  private openNamePrompt(): void {
    const remembered = this.readLastPlayerName();
    this.nameInput.value = remembered;

    this.focusAndSelectInput();
    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
    }
    this.focusRafId = requestAnimationFrame(() => {
      this.focusRafId = null;
      if (!this.disposed && this.isPromptVisible) {
        this.focusAndSelectInput();
      }
    });
  }

  private closeNamePrompt(): void {
    if (this.focusRafId !== null) {
      cancelAnimationFrame(this.focusRafId);
      this.focusRafId = null;
    }
    if (document.activeElement === this.nameInput) {
      this.nameInput.blur();
    }
  }

  private focusAndSelectInput(): void {
    try {
      this.nameInput.focus({ preventScroll: true });
      this.nameInput.select();
    } catch {
      // Safe fallback in headless test environments
    }
  }

  private handleWindowCaptureKeyDown(e: KeyboardEvent): void {
    if (!this.isPromptVisible || this.disposed) return;
    if (e.target === this.nameInput) return;

    if (e.key === 'Enter') {
      // Let focused modal buttons (e.g. SKIP) execute their native click action on Enter
      if (typeof HTMLButtonElement !== 'undefined' && e.target instanceof HTMLButtonElement) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        this.submitName();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) {
        this.skipName();
      }
    }
  }

  private submitName(): void {
    if (!this.isPromptVisible || this.disposed) return;
    this.isPromptVisible = false;
    const clean = this.nameInput.value.trim() || 'PLAYER';
    this.writeLastPlayerName(clean);
    this.callbacks.onSubmitName(clean);
  }

  private skipName(): void {
    if (!this.isPromptVisible || this.disposed) return;
    this.isPromptVisible = false;
    this.callbacks.onSkipName();
  }

  private readLastPlayerName(): string {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const stored = window.localStorage.getItem(LAST_PLAYER_NAME_STORAGE_KEY);
        return stored ? stored.slice(0, 14) : '';
      }
    } catch {
      // Ignore storage access errors
    }
    return '';
  }

  private writeLastPlayerName(name: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(
          LAST_PLAYER_NAME_STORAGE_KEY,
          name.slice(0, 14),
        );
      }
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }

  private cycleQualityPreset(): void {
    if (this.disposed) return;
    const next = nextHudQualityPreset(this.qualityPreset);
    this.qualityPreset = next;
    this.applyQualityButtonState(next);
    this.writeStoredQuality(next);
    this.onQualityChange?.(next);
  }

  private applyQualityButtonState(preset: HudQualityPreset): void {
    const label = formatQualityPillLabel(preset);
    for (const btn of [this.lobbyGfxBtn, this.playGfxBtn]) {
      btn.textContent = label;
      btn.classList.toggle('is-balanced', preset === 'balanced');
      btn.classList.toggle('is-crisp', preset === 'crisp');
      btn.classList.toggle('is-eco', preset === 'eco');
    }
    this.mobileGfxBtn.textContent = formatCompactQualityLabel(preset);
    this.mobileGfxBtn.classList.toggle('is-balanced', preset === 'balanced');
    this.mobileGfxBtn.classList.toggle('is-crisp', preset === 'crisp');
    this.mobileGfxBtn.classList.toggle('is-eco', preset === 'eco');
  }

  private applyMuteButtonState(muted: boolean): void {
    const label = muted ? 'MUTE' : 'SFX';
    for (const btn of [this.lobbyMuteBtn, this.mobileMuteBtn]) {
      btn.textContent = label;
      btn.classList.toggle('is-muted', muted);
      btn.setAttribute('aria-pressed', String(muted));
    }
  }

  private handleWindowCapturePointerDown(e: PointerEvent): void {
    if (!this.mobileLeaderboardOpen || this.disposed) return;
    if (
      isDescendantOrSelf(this.leftWingEl, e.target) ||
      isDescendantOrSelf(this.mobileLbBtn, e.target)
    ) {
      return;
    }
    this.setMobileLeaderboardOpen(false);
  }

  private setMobileLeaderboardOpen(open: boolean): void {
    if (this.mobileLeaderboardOpen === open) return;
    this.mobileLeaderboardOpen = open;
    this.root.classList.toggle('is-lb-open', open);
    this.mobileLbBtn.classList.toggle('is-active', open);
    this.mobileLbBtn.setAttribute('aria-expanded', String(open));
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      if (open) {
        window.addEventListener('pointerdown', this.onWindowCapturePointerDownBound, {
          capture: true,
        });
      } else {
        window.removeEventListener('pointerdown', this.onWindowCapturePointerDownBound, {
          capture: true,
        });
      }
    }
  }

  private computeIsLandscapeHud(): boolean {
    const winW =
      typeof window !== 'undefined' ? window.visualViewport?.width || window.innerWidth || 0 : 0;
    const winH =
      typeof window !== 'undefined' ? window.visualViewport?.height || window.innerHeight || 0 : 0;
    const w = this.container.clientWidth || winW;
    const h = this.container.clientHeight || winH;
    if (w > 0 && h > 0) {
      return w > h;
    }
    return winW > 0 && winH > 0 && winW > winH;
  }

  /**
   * Measures the HUD-clear playfield safe rectangle inside `container` (in CSS pixels)
   * so `ArcadeScene` frames the entire cabinet strictly clear of all visible HUD overlays
   * on iPad Chrome/Safari landscape, phones, split-screen, and desktop viewports.
   */
  public measurePlaySafeRect(viewportWidth: number, viewportHeight: number): HudSafePlayRect {
    const w = Math.max(1, viewportWidth);
    const h = Math.max(1, viewportHeight);
    const isLandscape = w > h;
    const useCompact = this.isCompactLayout || this.isTouchMode;

    // Default safe breathing margins (landscape keeps top at 8px for full-height framing!)
    let left = 8;
    let right = w - 8;
    let top = isLandscape ? 8 : 12;
    const bottom = h - (isLandscape ? 8 : 12);

    if (
      !this.disposed &&
      typeof this.container.getBoundingClientRect === 'function'
    ) {
      const rootRect = this.container.getBoundingClientRect();
      if (rootRect.width > 10 && rootRect.height > 10) {
        const measureEl = (el: HTMLElement | null): { l: number; r: number; t: number; b: number } | null => {
          if (!el || typeof el.getBoundingClientRect !== 'function') return null;
          const r = el.getBoundingClientRect();
          if (r.width <= 1 || r.height <= 1) return null;
          return {
            l: r.left - rootRect.left,
            r: r.right - rootRect.left,
            t: r.top - rootRect.top,
            b: r.bottom - rootRect.top,
          };
        };

        const applyPanel = (box: { l: number; r: number; t: number; b: number } | null): void => {
          if (!box) return;
          // Center cabinet column spans [29vw .. 71vw]: only panels overlapping it push safeTop down!
          const overlapsCenterColumn = box.l < w * 0.71 && box.r > w * 0.29;
          if (overlapsCenterColumn && box.b < h * 0.5) {
            top = Math.max(top, box.b + 10);
          } else if (box.r <= w * 0.34 && box.t < h * 0.85) {
            left = Math.max(left, box.r + 8);
          } else if (box.l >= w * 0.66 && box.t < h * 0.85) {
            right = Math.min(right, box.l - 8);
          }
        };

        if (useCompact) {
          if (isLandscape) {
            // In landscape side-gutter mode, ALL HUD clusters dock cleanly outside [29vw .. 71vw]
            // so safeTop remains ~8px and the cabinet expands to fill nearly 100% of viewport height!
            applyPanel(measureEl(this.mobileLeftClusterEl));
            applyPanel(measureEl(this.mobileRightClusterEl));
            applyPanel(measureEl(this.mobileTelemetryRowEl));
            if (this.prevIsLivePlay) {
              applyPanel(measureEl(this.mobileDeckEl));
            }
          } else {
            // Portrait compact mode: lock safeTop to a strictly stable fixed budget derived from
            // static layout offsets (ignoring transforms, chip swaps, text changes, and live-play toggles)
            // so the 3D playfield camera NEVER jumps or resizes when HUD telemetry updates!
            const isUprightCrt =
              this.prevControlScheme === 'arcade-shooter' ||
              this.prevControlScheme === 'arcade-4way' ||
              this.prevControlScheme === 'video-poker';
            if (isUprightCrt) {
              const barBottom =
                this.mobilePlayBarEl.offsetHeight > 0
                  ? this.mobilePlayBarEl.offsetTop + this.mobilePlayBarEl.offsetHeight
                  : 52;
              top = Math.max(top, Math.min(Math.round(h * 0.16), barBottom + 8));
            } else {
              // Fixed portrait pinball chrome: top bar (~86px + safe-area) + fixed 76px mission deck + 10px breathing room
              const deckTop =
                typeof this.mobileDeckEl.offsetTop === 'number' && this.mobileDeckEl.offsetTop > 10
                  ? this.mobileDeckEl.offsetTop
                  : 86;
              const fixedPortraitBottom = deckTop + 76;
              top = Math.max(top, Math.min(Math.round(h * 0.3), fixedPortraitBottom + 10));
            }
          }
        } else {
          // Desktop wings flank left & right; top center stays open
          applyPanel(measureEl(this.leftWingEl));
          applyPanel(measureEl(this.rightWingEl));
        }

        // Guard against degenerate measurements
        if (right - left >= w * 0.32 && bottom - top >= h * 0.38) {
          return { viewportWidth: w, viewportHeight: h, left, right, top, bottom };
        }
      }
    }

    // Analytical fallback (headless tests or pre-layout initial frame)
    if (useCompact) {
      if (isLandscape) {
        const gutterW = Math.min(Math.round(w * 0.29), Math.min(300, Math.round(w * 0.27)) + 16);
        return {
          viewportWidth: w,
          viewportHeight: h,
          left: gutterW,
          right: w - gutterW,
          top: 8,
          bottom: h - 8,
        };
      }
      // Portrait compact (phone / portrait tablet): locked fixed chrome budget (86px bar + 76px deck + 10px margin)
      const isUprightCrt =
        this.prevControlScheme === 'arcade-shooter' ||
        this.prevControlScheme === 'arcade-4way' ||
        this.prevControlScheme === 'video-poker';
      const portraitTop = isUprightCrt ? 60 : Math.min(Math.round(h * 0.3), 172);
      return {
        viewportWidth: w,
        viewportHeight: h,
        left: 8,
        right: w - 8,
        top: portraitTop,
        bottom: h - 14,
      };
    }

    // Desktop side wings: clamp(316px, 25vw, 404px) + clamp(20px, 3.4vw, 56px) margin
    const wingW = Math.min(404, Math.max(316, w * 0.25));
    const wingMargin = Math.min(56, Math.max(20, w * 0.034));
    const sideInset = Math.min(Math.round(wingW + wingMargin + 12), Math.round(w * 0.34));
    return {
      viewportWidth: w,
      viewportHeight: h,
      left: sideInset,
      right: w - sideInset,
      top: 8,
      bottom: h - 8,
    };
  }

  private applyLayoutModeClasses(): void {
    this.root.classList.toggle('is-touch', this.isTouchMode);
    this.root.classList.toggle('is-compact', this.isCompactLayout);
    this.root.classList.toggle('is-landscape-hud', this.isLandscapeHud);
    this.mobileHelpBtn.classList.toggle('holo-is-hidden', !this.isTouchMode);
    this.modalSkipBtn.textContent = this.isTouchMode ? 'SKIP' : 'ESC TO SKIP';
  }

  private handleViewportResize(): void {
    if (this.disposed) return;
    const detected = detectDeviceMode(this.container.clientWidth, this.container.clientHeight);
    const nextTouch = this.isTouchMode || detected.isTouch;
    const nextCompact = nextTouch || detected.isCompact;
    const nextLandscape = this.computeIsLandscapeHud();
    if (
      nextTouch !== this.isTouchMode ||
      nextCompact !== this.isCompactLayout ||
      nextLandscape !== this.isLandscapeHud
    ) {
      this.isTouchMode = nextTouch;
      this.isCompactLayout = nextCompact;
      this.isLandscapeHud = nextLandscape;
      this.applyLayoutModeClasses();
    }
  }

  private readStoredQuality(): HudQualityPreset {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const stored = window.localStorage.getItem(QUALITY_STORAGE_KEY);
        if (isHudQualityPreset(stored)) {
          return stored;
        }
      }
    } catch {
      // Ignore storage access errors
    }
    return 'balanced';
  }

  private writeStoredQuality(preset: HudQualityPreset): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(QUALITY_STORAGE_KEY, preset);
      }
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }
}
