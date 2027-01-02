// Tiny no-dependency persistence layer: keeps coin wallets, session scores
// and the all-time highscore records alive across browser rejoins AND full
// server restarts.
//
// The whole store is a single JSON file (default: <repo>/data/state.json,
// gitignored). It is loaded once at boot into the Maps below and written
// back synchronously after every mutation - writes are tiny and rare
// (round payouts, joins/leaves, new records), and the write goes through a
// temp file + rename so a crash mid-write can never corrupt the store.
//
// Wallet key = 'd:<deviceId>' for browser-identified players - the
// guest-account pattern used by Smash Karts & co. The client generates
// one random ID per browser and sends it with every join, so progress
// follows the BROWSER, not the (repeatable) nickname; wiping the
// browser's site data starts a fresh account. Old nickname-keyed entries
// (pre-device-ID state files) are adopted by the first guest ID that
// joins with the matching name and owned by that browser from then on.
// Clients with no guest ID at all (old clients, test bots) fall back to
// the legacy normalized-nickname key, so nothing breaks mid-rollout.
//
// Test isolation: when the process looks like a test run (entry script
// sits directly in test/ or scripts/), the store silently moves to a
// throwaway tmp file so `npm test` can never clobber a developer's real
// board. Server processes spawned by a test inherit that path through
// the environment, exactly like an explicit MGM_DATA_FILE would.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeEquipped, sanitizeOwned } from './shop.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_FILE = path.join(__dirname, '..', 'data', 'state.json');

// `node test/foo.js` / `node scripts/foo.js` (the npm test chain), or any
// process launched by `npm test` (children inherit npm_lifecycle_event) -
// but never a server at <...>/test/repo/server/index.js etc.
const isTestEntry = /[\\/]test[\\/][^\\/]+\.m?js$|[\\/]scripts[\\/][^\\/]+\.m?js$/.test(process.argv[1] || '')
  || String(process.env.npm_lifecycle_event || '').startsWith('test');
if (!process.env.MGM_DATA_FILE && isTestEntry) {
  process.env.MGM_DATA_FILE = path.join(os.tmpdir(), `mgm-test-state-${process.pid}.json`);
}
export const DATA_FILE = process.env.MGM_DATA_FILE || DEFAULT_FILE;

// Wallets: account key -> { coins, score, owned, equipped } ('d:<deviceId>'
// for browsers, else the legacy normalized nickname). While a player is
// in a lobby this mirrors their live wallet; on removal it is the snapshot
// they come back to. `owned` is the list of purchased shop items,
// `equipped` the worn-per-slot map — both travel with the wallet so
// purchases and outfits survive relogs and restarts like coins do.
const wallets = new Map();
// All-time highscores: gameId -> record (the exact shape the lobby board
// ships through lobby:state, plus `value`/`better` for comparisons).
const records = new Map();

const norm = (name) => String(name ?? '').trim().toLowerCase();
const int = (v) => (Number.isFinite(v) ? Math.trunc(v) : 0);

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    for (const [k, v] of Object.entries(raw.wallets || {})) {
      if (k && v && typeof v === 'object') {
        wallets.set(k, {
          coins: int(v.coins),
          score: int(v.score),
          // Shop additions (older stores simply had coins+score).
          owned: sanitizeOwned(v.owned),
          equipped: sanitizeEquipped(v.equipped),
        });
      }
    }
    for (const [k, v] of Object.entries(raw.records || {})) {
      if (k && v && typeof v === 'object') records.set(k, v);
    }
  } catch {
    /* first boot, empty file or unreadable JSON: start with a clean board */
  }
}
load();

// Write the whole store to disk. Crash-safe (temp + rename) and failure
// tolerant: a read-only disk must never take the game server down.
export function flush() {
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({
      wallets: Object.fromEntries(wallets),
      records: Object.fromEntries(records),
    }));
    fs.renameSync(tmp, DATA_FILE);
  } catch {
    /* keep serving even if persistence is impossible */
  }
}

// The key a player's wallet lives under: the browser guest ID when the
// client sent one, else the legacy normalized nickname.
const devKey = (deviceId) => 'd:' + String(deviceId).trim().slice(0, 64);
const keyFor = (player) => (player && player.deviceId ? devKey(player.deviceId) : norm(player && player.name));

// The saved wallet for a player, or null for a first-timer.
export function peekWallet(name, deviceId) {
  if (deviceId) {
    const key = devKey(deviceId);
    if (wallets.has(key)) return wallets.get(key);
    // One-time migration: the first browser claiming a legacy
    // nickname-keyed wallet adopts it, so pre-device-ID saves carry
    // over - and a second browser reusing that name gets nothing.
    const legacy = wallets.get(norm(name));
    if (legacy) {
      wallets.set(key, legacy);
      wallets.delete(norm(name));
      flush();
    }
    return legacy || null;
  }
  return wallets.get(norm(name)) || null;
}

// Mirror a live player's coins + score + shop state into the store and
// flush. Missing fields keep their stored values (nothing is wiped when
// an old caller passes a coins-only player object).
export function saveWallet(player) {
  if (!player || typeof player.name !== 'string' || !player.name.trim()) return;
  const key = keyFor(player);
  const prev = wallets.get(key) || {};
  wallets.set(key, {
    coins: int(player.coins),
    score: int(player.score),
    owned: sanitizeOwned(player.owned !== undefined ? player.owned : prev.owned),
    equipped: sanitizeEquipped(player.equipped !== undefined ? player.equipped : prev.equipped),
  });
  flush();
}

// Batch variant: mirror many players with a single disk write (used at
// round payouts and session starts, where every wallet changes anyway).
export function saveWallets(players) {
  for (const p of players) {
    if (p && typeof p.name === 'string' && p.name.trim()) {
      const key = keyFor(p);
      const prev = wallets.get(key) || {};
      wallets.set(key, {
        coins: int(p.coins),
        score: int(p.score),
        owned: sanitizeOwned(p.owned !== undefined ? p.owned : prev.owned),
        equipped: sanitizeEquipped(p.equipped !== undefined ? p.equipped : prev.equipped),
      });
    }
  }
  flush();
}

// The shared all-time records board. Lobbies alias this very Map, so every
// lobby's Highscores panel shows the same live standings and no record is
// ever lost just because a lobby emptied out or the server restarted.
export function recordsMap() {
  return records;
}

// Bank (or refresh) an all-time record; called by Lobby.recordResult right
// after it sets the same entry on the aliased Map - this adds the flush.
export function saveRecord(rec) {
  if (!rec || !rec.gameId) return;
  records.set(rec.gameId, rec);
  flush();
}
