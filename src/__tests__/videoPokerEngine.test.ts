import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import {
  JACKS_OR_BETTER_PAYTABLE,
  Mulberry32Rng,
  VIDEO_POKER_CRT_LAYOUT,
  VIDEO_POKER_VARIANTS,
  VIDEO_POKER_VISUAL_MANIFEST,
  VP_LOGICAL_HEIGHT,
  VP_LOGICAL_WIDTH,
  VideoPokerEngine,
  VideoPokerShoe,
  evaluateJacksOrBetter,
  getMenuTileRect,
  renderVideoPokerFrame,
  type Card,
  type CardRank,
  type CardSuit,
} from '../arcade/videoPoker';
import type { ArcadeCrtInputState } from '../arcade/core';
import { createTwoTierMachineRig } from '../scene/UnifiedMachineLoader';
import { SharedAudioContextManager } from '../audio/AudioContextManager';
import { VideoPokerAudioEngine } from '../audio/videoPokerAudio';
import { InputController } from '../game/InputController';
import type { StorageLike } from '../game/HighScoreStore';
import { ArcadeHub } from '../machines/ArcadeHub';
import {
  handleScoreApiRequest,
  type D1DatabaseLike,
  type D1PreparedStatementLike,
} from '../../worker/scoreEngine';

function c(rank: CardRank, suit: CardSuit): Card {
  const suitIdx = suit === 'S' ? 0 : suit === 'H' ? 1 : suit === 'D' ? 2 : 3;
  return { rank, suit, code: suitIdx * 13 + (rank - 2) };
}

const NEUTRAL_INPUT: ArcadeCrtInputState = {
  moveX: 0,
  moveY: 0,
  dragDeltaX: 0,
  fireHeld: false,
  fireJustPressed: false,
  autoFireEnabled: false,
};

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

/** Lightweight in-memory D1 mock matching workerScoreApi.test.ts / galagaEngine.test.ts */
function createMockD1(): D1DatabaseLike {
  const sessions = new Map<
    string,
    {
      session_id: string;
      machine_id: string;
      issued_at: number;
      expires_at: number;
      consumed_at: number | null;
    }
  >();
  const scores: Array<{
    id: string;
    machine_id: string;
    player_name: string;
    score: number;
    run_duration_ms: number;
    date_set: string;
    session_id: string | null;
    is_seed: number;
    created_at: number;
  }> = [];
  const rateLimits = new Map<string, { window_start: number; request_count: number }>();

  const makeStmt = (sql: string, bound: unknown[] = []): D1PreparedStatementLike => ({
    bind: (...vals: unknown[]) => makeStmt(sql, vals),
    first: async <T = Record<string, unknown>>() => {
      const norm = sql.replace(/\s+/g, ' ').trim();
      if (norm.startsWith('SELECT session_id, machine_id, issued_at, expires_at, consumed_at FROM game_sessions')) {
        const rec = sessions.get(String(bound[0]));
        return (rec ? { ...rec } : null) as T | null;
      }
      if (norm.startsWith('SELECT window_start, request_count FROM rate_limits')) {
        const rec = rateLimits.get(String(bound[0]));
        return (rec ? { ...rec } : null) as T | null;
      }
      return null;
    },
    all: async <T = Record<string, unknown>>() => {
      const norm = sql.replace(/\s+/g, ' ').trim();
      if (norm.includes('FROM high_scores WHERE machine_id = ?')) {
        const mid = String(bound[0]);
        const limit = Number(bound[1] ?? 10);
        const rows = scores
          .filter((s) => s.machine_id === mid)
          .sort((a, b) => b.score - a.score || b.date_set.localeCompare(a.date_set))
          .slice(0, limit)
          .map((s) => ({
            player_name: s.player_name,
            score: s.score,
            run_duration_ms: s.run_duration_ms,
            date_set: s.date_set,
          }));
        return { results: rows as unknown as T[] };
      }
      return { results: [] };
    },
    run: async () => {
      const norm = sql.replace(/\s+/g, ' ').trim();
      if (norm.startsWith('INSERT INTO game_sessions')) {
        sessions.set(String(bound[0]), {
          session_id: String(bound[0]),
          machine_id: String(bound[1]),
          issued_at: Number(bound[2]),
          expires_at: Number(bound[3]),
          consumed_at: null,
        });
        return { success: true, meta: { changes: 1 } };
      }
      if (norm.startsWith('UPDATE game_sessions SET consumed_at = ?')) {
        const consumedAt = Number(bound[0]);
        const sid = String(bound[1]);
        const rec = sessions.get(sid);
        if (rec && rec.consumed_at === null) {
          rec.consumed_at = consumedAt;
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 0 } };
      }
      if (norm.startsWith('INSERT INTO high_scores')) {
        scores.push({
          id: String(bound[0]),
          machine_id: String(bound[1]),
          player_name: String(bound[2]),
          score: Number(bound[3]),
          run_duration_ms: Number(bound[4]),
          date_set: String(bound[5]),
          session_id: bound[6] ? String(bound[6]) : null,
          is_seed: Number(bound[7] ?? 0),
          created_at: Number(bound[8] ?? 0),
        });
        return { success: true, meta: { changes: 1 } };
      }
      if (norm.startsWith('INSERT INTO rate_limits')) {
        const key = String(bound[0]);
        const ws = Number(bound[1]);
        const prev = rateLimits.get(key);
        if (!prev || prev.window_start !== ws) {
          rateLimits.set(key, { window_start: ws, request_count: 1 });
        } else {
          prev.request_count += 1;
        }
        return { success: true, meta: { changes: 1 } };
      }
      return { success: true, meta: { changes: 0 } };
    },
  });

  return {
    prepare: (q: string) => makeStmt(q),
    batch: async (stmts) => {
      const out = [];
      for (const s of stmts) {
        out.push(await s.run());
      }
      return out;
    },
  };
}

describe('Machine #4 — Multi-Game Video Poker (Full-Pay 9/6 Jacks or Better + SDK v2)', () => {
  it('1. Evaluates all 9 Full-Pay 9/6 Jacks or Better hand tiers, wheel/broadway straights, and winning-card masks accurately', () => {
    // 1) Royal Flush (4000 on 5 coins!)
    const royal = evaluateJacksOrBetter([c(10, 'S'), c(11, 'S'), c(12, 'S'), c(13, 'S'), c(14, 'S')]);
    expect(royal?.handId).toBe('royal_flush');
    expect(JACKS_OR_BETTER_PAYTABLE[royal!.rowIndex].payouts).toEqual([250, 500, 750, 1000, 4000]);
    expect(royal?.winningCardMask).toEqual([true, true, true, true, true]);

    // 2) Straight Flush (including Ace-low Wheel Straight Flush A-2-3-4-5)
    const wheelSf = evaluateJacksOrBetter([c(14, 'H'), c(2, 'H'), c(3, 'H'), c(4, 'H'), c(5, 'H')]);
    expect(wheelSf?.handId).toBe('straight_flush');
    expect(JACKS_OR_BETTER_PAYTABLE[wheelSf!.rowIndex].payouts[4]).toBe(250);

    // 3) Four of a Kind (highlights ONLY the 4 quads, excluding the 5th kicker)
    const quads = evaluateJacksOrBetter([c(8, 'S'), c(8, 'H'), c(14, 'D'), c(8, 'D'), c(8, 'C')]);
    expect(quads?.handId).toBe('four_of_a_kind');
    expect(quads?.winningCardMask).toEqual([true, true, false, true, true]);
    expect(JACKS_OR_BETTER_PAYTABLE[quads!.rowIndex].payouts[4]).toBe(125);

    // 4) Full House (9x -> 45 on 5 coins)
    const boat = evaluateJacksOrBetter([c(12, 'S'), c(12, 'H'), c(12, 'C'), c(4, 'D'), c(4, 'S')]);
    expect(boat?.handId).toBe('full_house');
    expect(JACKS_OR_BETTER_PAYTABLE[boat!.rowIndex].payouts).toEqual([9, 18, 27, 36, 45]);

    // 5) Flush (6x -> 30 on 5 coins)
    const flush = evaluateJacksOrBetter([c(2, 'D'), c(5, 'D'), c(9, 'D'), c(11, 'D'), c(14, 'D')]);
    expect(flush?.handId).toBe('flush');
    expect(JACKS_OR_BETTER_PAYTABLE[flush!.rowIndex].payouts).toEqual([6, 12, 18, 24, 30]);

    // 6) Straight (Wheel A-2-3-4-5 offsuit & Broadway 10-J-Q-K-A offsuit)
    const wheel = evaluateJacksOrBetter([c(14, 'C'), c(2, 'S'), c(3, 'H'), c(4, 'D'), c(5, 'C')]);
    expect(wheel?.handId).toBe('straight');
    const broadway = evaluateJacksOrBetter([c(10, 'C'), c(11, 'S'), c(12, 'H'), c(13, 'D'), c(14, 'C')]);
    expect(broadway?.handId).toBe('straight');

    // 7) Three of a Kind
    const trips = evaluateJacksOrBetter([c(7, 'S'), c(2, 'H'), c(7, 'D'), c(13, 'C'), c(7, 'C')]);
    expect(trips?.handId).toBe('three_of_a_kind');
    expect(trips?.winningCardMask).toEqual([true, false, true, false, true]);

    // 8) Two Pair
    const twoPair = evaluateJacksOrBetter([c(3, 'S'), c(3, 'H'), c(10, 'D'), c(10, 'C'), c(14, 'S')]);
    expect(twoPair?.handId).toBe('two_pair');
    expect(twoPair?.winningCardMask).toEqual([true, true, true, true, false]);

    // 9) Jacks or Better (J-J..A-A pay 1x; 10-10 and below return null!)
    const jacks = evaluateJacksOrBetter([c(2, 'S'), c(11, 'H'), c(6, 'D'), c(11, 'C'), c(9, 'S')]);
    expect(jacks?.handId).toBe('jacks_or_better');
    expect(jacks?.winningCardMask).toEqual([false, true, false, true, false]);

    const tensLowPair = evaluateJacksOrBetter([c(10, 'S'), c(10, 'H'), c(2, 'D'), c(6, 'C'), c(14, 'S')]);
    expect(tensLowPair).toBeNull();

    const highCardOnly = evaluateJacksOrBetter([c(2, 'S'), c(5, 'H'), c(8, 'D'), c(11, 'C'), c(14, 'S')]);
    expect(highCardOnly).toBeNull();
  });

  it('2. Mulberry32 52-card shoe deals 10,000 zero-duplicate hands with 0 calls to Math.random()', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random');
    try {
      const rng = new Mulberry32Rng(19940906);
      const shoe = new VideoPokerShoe('standard-52');
      const seenInHand = new Set<number>();
      const rankFreq = new Int32Array(15);

      for (let h = 0; h < 10_000; h++) {
        shoe.shuffle(rng);
        seenInHand.clear();
        for (let i = 0; i < 10; i++) {
          const card = shoe.draw();
          expect(seenInHand.has(card.code)).toBe(false);
          seenInHand.add(card.code);
          rankFreq[card.rank] += 1;
        }
      }

      expect(mathRandomSpy).not.toHaveBeenCalled();
      // Every rank 2..14 should appear roughly 100,000 / 13 ≈ 7,692 times
      for (let r = 2; r <= 14; r++) {
        expect(rankFreq[r]).toBeGreaterThan(7_000);
        expect(rankFreq[r]).toBeLessThan(8_400);
      }
    } finally {
      mathRandomSpy.mockRestore();
    }
  });

  it('3. Cobalt-Blue multi-game menu, COMING SOON guardrails, CRT card tap holds, fast-rollup, and 0-credit bust work cleanly', () => {
    const engine = new VideoPokerEngine({ seed: 424242, renderCallback: renderVideoPokerFrame });
    engine.startNewRun();
    expect(engine.getPhase()).toBe('GAME_SELECT');
    expect(engine.getCredits()).toBe(100);
    expect(VIDEO_POKER_VARIANTS.length).toBe(6);

    // Tapping Slot 1 (DEUCES WILD - COMING SOON) keeps player on menu with toast & locked event
    const deucesRect = getMenuTileRect(1);
    engine.onCrtPointerDown(
      (deucesRect.x + deucesRect.w * 0.5) / VP_LOGICAL_WIDTH,
      (deucesRect.y + deucesRect.h * 0.5) / VP_LOGICAL_HEIGHT,
    );
    const lockedEvents = engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getPhase()).toBe('GAME_SELECT');
    expect(lockedEvents.some((e) => e.type === 'menu_locked')).toBe(true);
    expect(engine.getStatusToast()).toContain('DEUCES WILD');

    // Tapping Slot 0 (JACKS OR BETTER) opens the table in BETTING phase
    const jobRect = getMenuTileRect(0);
    engine.onCrtPointerDown(
      (jobRect.x + jobRect.w * 0.5) / VP_LOGICAL_WIDTH,
      (jobRect.y + jobRect.h * 0.5) / VP_LOGICAL_HEIGHT,
    );
    engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getPhase()).toBe('BETTING');
    expect(engine.getBet()).toBe(5);

    // Cycle BET ONE: 5 -> 1 -> 2
    engine.onArcadeAction('bet_one');
    engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getBet()).toBe(1);
    engine.onArcadeAction('bet_one');
    engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getBet()).toBe(2);

    // Deal deterministic Full House draw: dealt [Q♠, Q♥, 3♦, 7♣, 9♠], replacements [Q♣, 4♦, 4♠]
    engine.beginDealWithTestingCards([
      c(12, 'S'),
      c(12, 'H'),
      c(3, 'D'),
      c(7, 'C'),
      c(9, 'S'),
      c(12, 'C'),
      c(4, 'D'),
      c(4, 'S'),
      c(2, 'C'),
      c(5, 'H'),
    ]);
    for (let i = 0; i < 30; i++) engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getPhase()).toBe('HOLDING');
    expect(engine.getCredits()).toBe(98); // 100 - 2 bet

    // Tap Card 0 and Card 1 directly on the CRT glass to toggle HELD!
    for (const cardIdx of [0, 1]) {
      const cr = VIDEO_POKER_CRT_LAYOUT.cards[cardIdx];
      engine.onCrtPointerDown(
        (cr.x + cr.w * 0.5) / VP_LOGICAL_WIDTH,
        (cr.y + cr.h * 0.5) / VP_LOGICAL_HEIGHT,
      );
    }
    engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getHeldMask()).toEqual([true, true, false, false, false]);
    expect(engine.getVisualButtons().BtnCap_Hold1).toBe(true);
    expect(engine.getVisualButtons().BtnCap_Hold2).toBe(true);
    expect(engine.getVisualButtons().BtnCap_Hold3).toBe(false);

    // Tap DRAW on bottom CRT touch bar
    const drawBtn = VIDEO_POKER_CRT_LAYOUT.bottomButtons.dealDraw;
    engine.onCrtPointerDown(
      (drawBtn.x + drawBtn.w * 0.5) / VP_LOGICAL_WIDTH,
      (drawBtn.y + drawBtn.h * 0.5) / VP_LOGICAL_HEIGHT,
    );
    for (let i = 0; i < 20; i++) engine.stepFixed(1 / 60, NEUTRAL_INPUT);

    // Full House on 2 coins = 18 credits! Slap MORE GAMES mid-rollup to verify instant credit flush
    expect(engine.getLastWin()).toBe(18);
    engine.onArcadeAction('more_games');
    engine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(engine.getPhase()).toBe('GAME_SELECT');
    expect(engine.getCredits()).toBe(116); // 98 + 18 flushed cleanly!
    expect(engine.canCashOut()).toBe(true);

    // Bust-out verification on a small 5-credit stack
    const bustEngine = new VideoPokerEngine({ seed: 99, startingCredits: 5 });
    bustEngine.startNewRun();
    bustEngine.onArcadeAction('deal_draw'); // Enter Jacks or Better
    bustEngine.stepFixed(1 / 60, NEUTRAL_INPUT);
    bustEngine.beginDealWithTestingCards([
      c(2, 'S'),
      c(5, 'H'),
      c(8, 'D'),
      c(10, 'C'),
      c(13, 'S'),
      c(3, 'C'),
      c(6, 'D'),
      c(9, 'H'),
      c(4, 'S'),
      c(7, 'D'),
    ]);
    for (let i = 0; i < 25; i++) bustEngine.stepFixed(1 / 60, NEUTRAL_INPUT);
    bustEngine.onArcadeAction('deal_draw'); // Draw 5 non-paying replacements
    for (let i = 0; i < 120; i++) bustEngine.stepFixed(1 / 60, NEUTRAL_INPUT);
    expect(bustEngine.getScore()).toBe(0);
    expect(bustEngine.isRunFinished()).toBe(true);
  });

  it('4. End-to-end ArcadeHub (video_poker) Hand-1 4000-credit Royal Flush + Cash Out + 1h Esc Pause -> D1 API verified leaderboard!', async () => {
    const db = createMockD1();
    let fakeNowMs = Date.parse('2026-12-04T20:00:00.000Z');
    const signingSecret = 'vp-test-secret-key';

    const fetchBridge: typeof fetch = async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://arcade.senkrov.com${rawUrl}`;
      const req = new Request(fullUrl, init);
      const res = await handleScoreApiRequest(req, db, {
        signingSecret,
        nowFn: () => fakeNowMs,
      });
      return res ?? new Response('Not found', { status: 404 });
    };

    const hub = new ArcadeHub({
      storage: new MemoryStorage(),
      lazyPhysics: true,
      deferHighScoreSave: true,
      initialFocusedId: 'video_poker',
      nowFn: () => new Date(fakeNowMs),
      fetchFn: fetchBridge,
    });

    try {
      // 1) Enter cabinet from Lobby -> lands calmly on IDLE Cobalt-Blue Buy-In screen
      expect(hub.selectMachine('video_poker').startedNewRun).toBe(false);
      expect(hub.getMachine('video_poker').getMachineState()).toBe('IDLE');

      // 2) Buy In (100 credits) -> starts session token
      expect(hub.selectMachine('video_poker').startedNewRun).toBe(true);
      await new Promise((r) => setTimeout(r, 10));

      const adapter = hub.getMachine('video_poker') as unknown as { engine: VideoPokerEngine };
      // Select Jacks or Better & deal a pat 5-coin Royal Flush!
      hub.triggerArcadeAction('deal_draw');
      hub.update(1 / 60);
      adapter.engine.beginDealWithTestingCards([
        c(10, 'S'),
        c(11, 'S'),
        c(12, 'S'),
        c(13, 'S'),
        c(14, 'S'),
        c(2, 'H'),
        c(3, 'H'),
        c(4, 'H'),
        c(5, 'H'),
        c(6, 'H'),
      ]);
      for (let i = 0; i < 30; i++) {
        fakeNowMs += 1000 / 60;
        hub.update(1 / 60);
      }

      // Step away to Arcade Hall with Escape for 1 hour -> auto-pauses cleanly!
      hub.stepBackToArcade();
      expect(hub.getMachine('video_poker').getMachineState()).toBe('PAUSED');
      fakeNowMs += 60 * 60 * 1000;
      hub.update(1 / 60);

      // Re-enter & resume
      expect(hub.selectMachine('video_poker').startedNewRun).toBe(false);
      expect(hub.selectMachine('video_poker').startedNewRun).toBe(false);
      expect(hub.getMachine('video_poker').getMachineState()).toBe('PLAYING');

      // Hold all 5 Royal Flush cards & Draw!
      for (const action of ['hold_0', 'hold_1', 'hold_2', 'hold_3', 'hold_4', 'deal_draw']) {
        hub.triggerArcadeAction(action);
      }
      for (let i = 0; i < 120; i++) {
        fakeNowMs += 1000 / 60;
        hub.update(1 / 60);
      }
      expect(adapter.engine.getCredits()).toBe(4095); // 100 - 5 + 4000!

      // Cash Out!
      hub.triggerArcadeAction('cash_out');
      for (let i = 0; i < 80; i++) {
        fakeNowMs += 1000 / 60;
        hub.update(1 / 60);
      }

      expect(hub.getMachine('video_poker').getMachineState()).toBe('GAME_OVER');
      expect(hub.isAwaitingHighScoreName('video_poker')).toBe(true);

      await hub.submitHighScoreName('ROYAL96', 'video_poker');
      const lbRes = await handleScoreApiRequest(
        new Request('https://arcade.senkrov.com/api/scores/video_poker'),
        db,
        { signingSecret, nowFn: () => fakeNowMs },
      );
      const lbJson = (await lbRes!.json()) as {
        entries: Array<{ name: string; score: number }>;
      };
      expect(lbJson.entries.length).toBe(1);
      expect(lbJson.entries[0].name).toBe('ROYAL96');
      expect(lbJson.entries[0].score).toBe(4095);

      // Verify D1 rejects a spoofed 0-hand Cash Out submission
      const spoofSessionRes = await handleScoreApiRequest(
        new Request('https://arcade.senkrov.com/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ machineId: 'video_poker' }),
        }),
        db,
        { signingSecret, nowFn: () => fakeNowMs },
      );
      const spoofToken = ((await spoofSessionRes!.json()) as { token: string }).token;
      fakeNowMs += 3_000;
      const spoofScoreRes = await handleScoreApiRequest(
        new Request('https://arcade.senkrov.com/api/scores', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            machineId: 'video_poker',
            name: 'CHEATER',
            score: 100,
            runDurationMs: 2_500,
            token: spoofToken,
            meta: { handsPlayed: 0, hits: 0 },
          }),
        }),
        db,
        { signingSecret, nowFn: () => fakeNowMs },
      );
      expect(spoofScoreRes!.status).toBe(422);
    } finally {
      hub.dispose();
    }
  });

  it('5. InputController video-poker hotkeys & VideoPokerAudioEngine dispose cleanly with zero leaks', () => {
    const actions: string[] = [];
    const controller = new InputController({
      onLeftFlipper: () => {},
      onRightFlipper: () => {},
      onPlunger: () => {},
      onEscape: () => {},
      canControlMachine: () => true,
      getControlScheme: () => 'video-poker',
      onArcadeAction: (act) => actions.push(act),
    });

    const fireKey = (code: string) => {
      (controller as unknown as { handleKeyDown: (e: KeyboardEvent) => void }).handleKeyDown({
        code,
        repeat: false,
        preventDefault: () => {},
      } as unknown as KeyboardEvent);
    };

    fireKey('Digit1');
    fireKey('Digit5');
    fireKey('KeyB');
    fireKey('KeyM');
    fireKey('KeyC');
    fireKey('KeyG');
    fireKey('ArrowRight');
    fireKey('ArrowLeft');
    fireKey('Space');

    expect(actions).toEqual([
      'hold_0',
      'hold_4',
      'bet_one',
      'max_bet',
      'cash_out',
      'more_games',
      'nav_right',
      'nav_left',
      'deal_draw',
    ]);
    controller.detach();

    const audioMgr = new SharedAudioContextManager();
    const vpAudio = new VideoPokerAudioEngine(audioMgr);
    vpAudio.setActiveForPlayer(true);
    vpAudio.onRunStarted();
    vpAudio.handleEvent({ source: 'arcade_crt', type: 'win_fanfare', fanfareTier: 'jackpot' } as never);
    vpAudio.dispose();
    void audioMgr.dispose();
  });

  it('6. Real video_poker_cabinet.glb 3D CRT UV raycasting & kinematic deck button picking/depression work accurately', async () => {
    const rawLoader = new GLTFLoader();
    const gltfSpy = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
      const cleanRel = url.replace(/^\/+/, '');
      const fullPath = path.resolve(process.cwd(), 'public', cleanRel);
      const buf = fs.readFileSync(fullPath);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      return await new Promise<GLTF>((resolve, reject) => {
        rawLoader.parse(ab, '', resolve, reject);
      });
    });
    const texSpy = vi
      .spyOn(THREE.TextureLoader.prototype, 'loadAsync')
      .mockImplementation(async () => new THREE.DataTexture(new Uint8Array(16), 2, 2));

    const scene = new THREE.Scene();
    try {
      const rig = await createTwoTierMachineRig(scene, VIDEO_POKER_VISUAL_MANIFEST, 2.475, 2);
      await rig.hydratePlayRig();
      scene.updateMatrixWorld(true);

      // 1) Raycast straight through the center of the curved 4:3 CRT_Screen
      const crtMesh = rig.cabinetRoot.getObjectByName('CRT_Screen')!;
      expect(crtMesh).toBeDefined();
      const crtWorldCenter = new THREE.Vector3();
      crtMesh.getWorldPosition(crtWorldCenter);
      // CRT center is defined in bay-root space via manifest
      const screenOrigin = new THREE.Vector3(
        2.475,
        VIDEO_POKER_VISUAL_MANIFEST.crtCenterY + 0.3 * Math.sin(VIDEO_POKER_VISUAL_MANIFEST.crtTiltRad),
        VIDEO_POKER_VISUAL_MANIFEST.crtCenterZ + 0.3 * Math.cos(VIDEO_POKER_VISUAL_MANIFEST.crtTiltRad),
      );
      const screenTarget = new THREE.Vector3(
        2.475,
        VIDEO_POKER_VISUAL_MANIFEST.crtCenterY,
        VIDEO_POKER_VISUAL_MANIFEST.crtCenterZ,
      );
      const raycaster = new THREE.Raycaster(
        screenOrigin,
        screenTarget.clone().sub(screenOrigin).normalize(),
      );
      const crtHit = rig.pickPlayInteraction!(raycaster);
      expect(crtHit?.kind).toBe('crt');
      if (crtHit?.kind === 'crt') {
        expect(crtHit.u).toBeCloseTo(0.5, 2);
        expect(crtHit.v).toBeCloseTo(0.5, 2);
      }

      // 2) Raycast directly onto 3D physical BtnCap_Hold1 & BtnCap_DealDraw on the sloped deck
      for (const [nodeName, expectedAction] of [
        ['BtnCap_Hold1', 'hold_0'],
        ['BtnCap_DealDraw', 'deal_draw'],
      ] as const) {
        const btnObj = rig.cabinetRoot.getObjectByName(nodeName)!;
        expect(btnObj).toBeDefined();
        const box = new THREE.Box3().setFromObject(btnObj);
        const btnCenter = box.getCenter(new THREE.Vector3());
        const fromAbove = btnCenter.clone().add(new THREE.Vector3(0, 0.25, 0.1));
        raycaster.set(fromAbove, btnCenter.clone().sub(fromAbove).normalize());
        const btnHit = rig.pickPlayInteraction!(raycaster);
        expect(btnHit).toEqual({ kind: 'action', action: expectedAction });
      }

      // 3) Verify live button depression animation via syncFrame
      const hold1Obj = rig.cabinetRoot.getObjectByName('BtnCap_Hold1')!;
      const restY = hold1Obj.position.y;
      const hub = new ArcadeHub({
        storage: new MemoryStorage(),
        lazyPhysics: true,
        initialFocusedId: 'video_poker',
      });
      try {
        hub.selectMachine('video_poker');
        hub.selectMachine('video_poker'); // Start 100-credit run
        hub.triggerArcadeAction('hold_0'); // Pulses BtnCap_Hold1
        hub.update(1 / 60);
        rig.syncFrame(hub.getSnapshot(), 1 / 60, 0.5, 0, 0);
        expect(hold1Obj.position.y).toBeLessThan(restY - 0.002);
      } finally {
        hub.dispose();
      }

      expect(rig.downgradeToShell()).toBe(true);
      rig.dispose();
    } finally {
      gltfSpy.mockRestore();
      texSpy.mockRestore();
    }
  });
});
