#!/usr/bin/env node
/**
 * PinSound / Altsound 2.0 Audio Auto-Mapper for Machine #2 — Data East Batman (1991).
 *
 * Usage:
 *   1. Drop a PinSound or Altsound 2.0 pack into either:
 *        public/assets/audio/batman/original_rom/   (1991 Data East BSMT-2000 ROM pack)
 *        public/assets/audio/batman/movie_ost/      (1989 Movie OST / Elfman + Prince pack)
 *   2. Run: `npm run map:batman-audio` (or `node scripts/map_batman_audio.mjs`)
 *
 * Scans standard PinSound/Altsound subfolders (music/, sfx/, voice/, jingle/, single/)
 * and writes `manifest.json` mapping tracks and randomized callout pools to game events.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDIO_ROOT = path.join(REPO_ROOT, 'public', 'assets', 'audio', 'batman');

const PROFILES = [
  { id: 'original_rom', label: '1991 ROM' },
  { id: 'movie_ost', label: '1989 OST' },
];

const AUDIO_EXTS = new Set(['.ogg', '.mp3', '.wav', '.flac', '.m4a', '.webm']);

const EVENT_KEYS = [
  'main_theme',
  'multiball_theme',
  'joker_mode',
  'jackpot',
  'skill_shot',
  'batcave_ramp',
  'museum_open',
  'joker_callout',
  'batman_callout',
  'bumper',
  'slingshot',
  'flipper',
  'plunger',
  'drain',
  'attract',
];

const KEYWORD_RULES = [
  { event: 'multiball_theme', folderHints: ['music'], patterns: [/multi/i, /museum.*music/i, /frenzy/i, /prince/i, /batdance/i, /party/i] },
  { event: 'joker_mode', folderHints: ['music'], patterns: [/joker/i, /clown/i, /waltz/i, /trust/i] },
  { event: 'attract', folderHints: ['music', 'jingle'], patterns: [/attract/i, /intro/i, /start/i, /title/i] },
  { event: 'main_theme', folderHints: ['music'], patterns: [/main/i, /theme/i, /batman/i, /gotham/i, /elfman/i, /bg/i, /bgm/i, /play/i] },
  { event: 'jackpot', folderHints: ['jingle', 'single', 'voice', 'music'], patterns: [/jackpot/i, /victory/i, /million/i, /fanfare/i] },
  { event: 'skill_shot', folderHints: ['jingle', 'single', 'sfx', 'voice'], patterns: [/skill/i, /axis/i, /chemical/i, /bonus/i] },
  { event: 'batcave_ramp', folderHints: ['jingle', 'sfx', 'single', 'voice'], patterns: [/batcave/i, /cave/i, /ramp/i, /batmobile/i, /whoosh/i] },
  { event: 'museum_open', folderHints: ['jingle', 'sfx', 'voice', 'single'], patterns: [/museum/i, /flugelheim/i, /lock/i, /wall/i, /drop/i] },
  { event: 'joker_callout', folderHints: ['voice', 'single'], patterns: [/joker/i, /laugh/i, /haha/i, /cackle/i, /nicholson/i, /dance/i, /devil/i, /wait/i] },
  { event: 'batman_callout', folderHints: ['voice', 'single'], patterns: [/batman/i, /keaton/i, /vicki/i, /gotham/i, /bruce/i, /hero/i, /callout/i] },
  { event: 'bumper', folderHints: ['sfx', 'single'], patterns: [/bumper/i, /turbo/i, /pop/i, /thump/i] },
  { event: 'slingshot', folderHints: ['sfx', 'single'], patterns: [/sling/i, /kick/i, /snap/i] },
  { event: 'flipper', folderHints: ['sfx', 'single'], patterns: [/flip/i, /solenoid/i] },
  { event: 'plunger', folderHints: ['sfx', 'single'], patterns: [/plung/i, /launch/i, /shoot/i, /spring/i] },
  { event: 'drain', folderHints: ['jingle', 'sfx', 'single', 'voice'], patterns: [/drain/i, /over/i, /lost/i, /outlane/i] },
];

function walkAudioFiles(baseDir, currentDir = baseDir, acc = []) {
  if (!fs.existsSync(currentDir)) return acc;
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkAudioFiles(baseDir, full, acc);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (AUDIO_EXTS.has(ext)) {
        const rel = path.relative(baseDir, full).split(path.sep).join('/');
        const topFolder = rel.includes('/') ? rel.split('/')[0].toLowerCase() : 'root';
        acc.push({ rel, topFolder, lower: rel.toLowerCase() });
      }
    }
  }
  return acc;
}

function classifyPack(profileDir, profile) {
  const files = walkAudioFiles(profileDir);
  const events = Object.fromEntries(EVENT_KEYS.map((k) => [k, []]));

  for (const file of files) {
    const publicUrl = `/assets/audio/batman/${profile.id}/${file.rel}`;
    let matched = false;

    for (const rule of KEYWORD_RULES) {
      const folderOk = file.topFolder === 'root' || rule.folderHints.includes(file.topFolder);
      if (folderOk && rule.patterns.some((re) => re.test(file.lower))) {
        events[rule.event].push(publicUrl);
        matched = true;
        break;
      }
    }

    // PinSound / Altsound folder-based fallback classification
    if (!matched) {
      if (file.topFolder === 'music') {
        events.main_theme.push(publicUrl);
      } else if (file.topFolder === 'voice') {
        events.batman_callout.push(publicUrl);
      } else if (file.topFolder === 'jingle') {
        events.batcave_ramp.push(publicUrl);
      } else if (file.topFolder === 'sfx' || file.topFolder === 'single') {
        events.bumper.push(publicUrl);
      }
    }
  }

  return {
    profile: profile.id,
    label: profile.label,
    generatedAt: new Date().toISOString(),
    totalFiles: files.length,
    events,
  };
}

function main() {
  fs.mkdirSync(AUDIO_ROOT, { recursive: true });

  for (const profile of PROFILES) {
    const dir = path.join(AUDIO_ROOT, profile.id);
    fs.mkdirSync(dir, { recursive: true });

    const manifest = classifyPack(dir, profile);
    const outPath = path.join(dir, 'manifest.json');
    fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');

    const readmePath = path.join(dir, 'README.txt');
    if (!fs.existsSync(readmePath)) {
      fs.writeFileSync(
        readmePath,
        `Drop your PinSound or Altsound 2.0 "${profile.label}" pack folders here\n` +
          `(music/, sfx/, voice/, jingle/, single/) and run:\n\n` +
          `  npm run map:batman-audio\n\n` +
          `Press T while playing Machine #2 (Batman) to switch audio profiles.\n`,
        'utf-8',
      );
    }

    console.log(
      `[map_batman_audio] ${profile.id} (${profile.label}): mapped ${manifest.totalFiles} audio file(s) -> ${path.relative(REPO_ROOT, outPath)}`,
    );
  }
}

main();
