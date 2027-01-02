// Lobbies: creation, joining (public list or private invite code), leaving,
// host transfer, kick support and the per-player state used by the game loop.
import crypto from 'node:crypto';
import { peekWallet, saveWallet, recordsMap, saveRecord } from './persist.js';
import { emptyEquipped } from './shop.js';

export const MAX_PLAYERS = 8;

// Keep in sync with client/js/shared.js (used for avatar and UI colors).
export const PLAYER_COLORS = ['#ff6b6b', '#ffa94d', '#ffd43b', '#51cf66', '#38d9a9', '#4dabf7', '#9775fa', '#f783ac'];

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid confusion

function genCode(len = 6) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export function sanitizeName(raw, fallback = 'Player') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  return cleaned || fallback;
}

export function sanitizeLobbyName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
}

// Browser guest IDs (see server/persist.js): UUID-ish tokens the client
// generates on first visit and keeps in localStorage - the wallet account.
// Tightened to a conservative charset + length; anything else is treated
// as "no guest ID" and falls back to the legacy nickname behavior.
export function sanitizeDeviceId(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  return cleaned.length >= 8 ? cleaned : '';
}

let nextLobbyNum = 1;

export class Lobby {
  constructor({ hostSocket, playerName, lobbyName, isPublic, deviceId }) {
    this.id = 'L' + nextLobbyNum++ + '-' + crypto.randomBytes(3).toString('hex');
    this.name = lobbyName || `${playerName}'s Lobby`;
    this.isPublic = !!isPublic;
    this.inviteCode = null;
    this.hostId = hostSocket.id;
    this.state = 'lobby'; // lobby | lottery | in-game
    this.players = new Map(); // socketId -> player
    // All-time game records for the Highscores section of the lobby board:
    // gameId -> { gameName, name, colorIndex, display, value, better }.
    // `value` + `better` are kept so the next candidate for the same game can
    // be compared against the standing record. The Map is the shared,
    // persistent all-time board (see server/persist.js): every lobby shows
    // the same standings, and they survive empty lobbies and restarts.
    // Alongside them the wins bank behind the default highscore metric:
    // gameId -> Map(playerId -> wins) - session-lifetime, not persisted.
    this.records = recordsMap();
    this.winCounts = new Map();
    this.addPlayer(hostSocket, playerName, false, deviceId);
  }

  addPlayer(socket, name, spectate = false, deviceId = null) {
    const colorIndex = this.freeColorIndex();
    const angle = this.players.size * (Math.PI / 4);
    // Returning player? Progress follows the browser (the Smash Karts
    // guest-account pattern): the client keeps a random guest ID in
    // localStorage and sends it with every join, so coins and the current
    // session score come back under ANY nickname - close the tab, rename
    // yourself, even restart the server, nothing is lost. Clearing the
    // browser's site data starts a fresh account. Clients without a guest
    // ID fall back to the legacy nickname lookup (see server/persist.js).
    const saved = peekWallet(name, deviceId);
    const player = {
      id: socket.id,
      name,
      deviceId: deviceId || null,
      colorIndex,
      x: +(Math.cos(angle) * 6).toFixed(2),
      y: 0,
      z: +(Math.sin(angle) * 6).toFixed(2),
      yaw: 0,
      score: saved ? saved.score : 0,
      // Coin wallet: everything this player has earned (placement payouts +
      // coins picked up in-game). Unlike `score` it survives across party
      // sessions AND across relogs/restarts via the persistent store — the
      // shop/customisation economy spends from it.
      coins: saved ? saved.coins : 0,
      // Shop state travels with the wallet: items this account has bought,
      // and the per-slot outfit currently worn. The live player object is
      // the single source of truth while seated; saveWallet mirrors it to
      // disk on every change.
      owned: saved ? [...(saved.owned || [])] : [],
      equipped: saved ? { ...(saved.equipped || emptyEquipped()) } : emptyEquipped(),
      // gameplay flags (server-authoritative)
      spec: spectate,     // spectator: joined mid-series, waits for the next round
      alive: !spectate,
      connected: true,    // false while a brief disconnect is being waited out
      st: '',             // transient visual state: ''|'ghost'|'frozen'|'bomb'|'push'|'throw'|'finish'
      hp: 1,
      vy: 0,
      onGround: true,
      speed: 6.5,
      moving: false,
      input: { mx: 0, mz: 0, j: false },
      aim: { x: 0, z: 1 },
    };
    this.players.set(socket.id, player);
    socket.join(this.id);
    return player;
  }

  freeColorIndex() {
    const used = new Set([...this.players.values()].map((p) => p.colorIndex));
    for (let i = 0; i < PLAYER_COLORS.length; i++) {
      if (!used.has(i)) return i;
    }
    return 0;
  }

  // One seat per ACCOUNT (the browser guest ID; clients without one fall
  // back to the nickname). A rejoiner on a brand-new socket replaces the
  // seat their old connection left behind - normally the disconnected
  // "ghost" held open while the brief-disconnect grace window runs out.
  // removePlayer banks the ghost's live coins/score into the persistent
  // wallet first, so the fresh seat built right after inherits the newest
  // values (the wallet map is only flushed at payouts and removals, so it
  // can lag the live seat).
  //
  // Different browsers may share a nickname: they are separate accounts
  // with separate wallets and separate seats - the name is just a label.
  evictSameAccount(deviceId, name) {
    const key = deviceId ? 'd:' + deviceId : String(name ?? '').trim().toLowerCase();
    const seatKey = (p) => (p.deviceId ? 'd:' + p.deviceId : String(p.name ?? '').trim().toLowerCase());
    const replaced = [];
    let hostEvicted = false;
    if (!key) return { replaced, hostEvicted };
    for (const [id, p] of [...this.players]) {
      if (seatKey(p) === key) {
        if (this.hostId === id) hostEvicted = true;
        this.removePlayer(id); // banks the wallet, deletes the seat
        replaced.push(id);
      }
    }
    return { replaced, hostEvicted };
  }

  removePlayer(id) {
    // Bank the wallet before the seat goes away, so every departure path
    // (voluntary leave, kick, brief-disconnect grace expiry, empty-lobby
    // cleanup) leaves the coins/score snapshot ready for a rejoin.
    const p = this.players.get(id);
    if (p) saveWallet(p);
    this.players.delete(id);
  }

  // Records one game's best round performance. Called by the round manager
  // after every finished round with the game's highscore() candidate.
  // `better` picks the comparison: 'max' (coins, splats, wins) or 'min'
  // (times). New records land on the board via the next lobby:state.
  recordResult(gameDef, cand) {
    if (!gameDef || !cand) return;
    const cur = this.records.get(gameDef.id);
    const better = cand.better === 'min'
      ? !cur || cand.value < cur.value
      : !cur || cand.value > cur.value;
    if (!better) return;
    this.records.set(gameDef.id, {
      gameId: gameDef.id,
      gameName: gameDef.name,
      name: cand.name,
      colorIndex: cand.colorIndex,
      display: cand.display,
      // The next candidate compares against these.
      value: cand.value,
      better: cand.better === 'min' ? 'min' : 'max',
    });
    // this.records aliases the shared all-time board - persist the new
    // record so it outlives the lobby and the server process.
    saveRecord(this.records.get(gameDef.id));
  }

  // If the host left, hand the crown to the earliest remaining player.
  reassignHost() {
    if (this.players.has(this.hostId)) return null;
    const next = this.players.keys().next();
    if (next.done) return null;
    this.hostId = next.value;
    return this.hostId;
  }

  serialize() {
    return {
      id: this.id,
      name: this.name,
      isPublic: this.isPublic,
      inviteCode: this.inviteCode,
      state: this.state,
      hostId: this.hostId,
      maxPlayers: MAX_PLAYERS,
      records: [...this.records.values()],
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        colorIndex: p.colorIndex,
        score: p.score,
        coins: p.coins,
        // Shop items this player owns. The Customise grid needs it to tell
        // "Buy" from "Wear" cards after a purchase; travels with the same
        // lobby:state that carries coins and equipped.
        owned: [...(p.owned || [])],
        // Worn shop items, slot -> itemId (null when bare). Clients render
        // these on the character in the lobby AND in every mini-game.
        equipped: { ...p.equipped },
        spec: p.spec,
        conn: p.connected !== false, // false: seat held during a brief disconnect
      })),
    };
  }
}

export class LobbyManager {
  constructor() {
    this.lobbies = new Map();
  }

  createLobby({ hostSocket, playerName, lobbyName, isPublic, deviceId }) {
    const lobby = new Lobby({ hostSocket, playerName, lobbyName, isPublic, deviceId });
    do {
      lobby.inviteCode = genCode();
    } while ([...this.lobbies.values()].some((l) => l.inviteCode === lobby.inviteCode));
    this.lobbies.set(lobby.id, lobby);
    return lobby;
  }

  join(socket, { playerName, lobbyId, inviteCode, deviceId }) {
    let lobby = null;
    if (typeof inviteCode === 'string' && inviteCode.trim()) {
      const code = inviteCode.trim().toUpperCase();
      lobby = [...this.lobbies.values()].find((l) => l.inviteCode === code) || null;
    } else if (typeof lobbyId === 'string' && lobbyId) {
      lobby = this.lobbies.get(lobbyId) || null;
    }
    if (!lobby) return { ok: false, error: 'Lobby not found. Please check the invite code.' };
    // Evict this account's leftover ghost seat BEFORE the capacity check,
    // so a returning player is never locked out of a lobby by their own
    // frozen seat counting toward the player limit.
    const { replaced, hostEvicted } = lobby.evictSameAccount(deviceId, playerName);
    if (lobby.players.size >= MAX_PLAYERS) return { ok: false, error: 'That lobby is full (max 8 players).' };
    // Joining mid-series is allowed: the player spectates until the next round.
    const player = lobby.addPlayer(socket, playerName, lobby.state !== 'lobby', deviceId);
    // The returning host reclaims the crown from their evicted ghost.
    if (hostEvicted) lobby.hostId = socket.id;
    return { ok: true, lobby, player, replaced };
  }

  leave(socket) {
    const res = this.leaveById(socket.id);
    if (res) socket.leave(res.lobby.id);
    return res;
  }

  // Removal core shared by leave(), kicks and the drop-grace expiry, so
  // host transfer and empty-lobby cleanup behave identically everywhere.
  // Safe to call for a player who is already gone (returns null).
  leaveById(id) {
    const lobby = this.getByPlayerId(id);
    if (!lobby) return null;
    lobby.removePlayer(id);
    if (lobby.players.size === 0) {
      this.lobbies.delete(lobby.id);
      return { lobby, deleted: true };
    }
    lobby.reassignHost();
    return { lobby, deleted: false };
  }

  getBySocket(socket) {
    return this.getByPlayerId(socket.id);
  }

  // Brief-disconnect support: a dropped player keeps their seat (score,
  // color, position, host crown) while the connection state recovery window
  // runs. Their avatar simply stands still.
  markDisconnected(id) {
    const lobby = this.getByPlayerId(id);
    if (!lobby) return null;
    const p = lobby.players.get(id);
    if (p) {
      p.connected = false;
      p.input = { mx: 0, mz: 0, j: false }; // stop the avatar where it stands
    }
    return lobby;
  }

  markReconnected(id) {
    const lobby = this.getByPlayerId(id);
    if (!lobby) return null;
    const p = lobby.players.get(id);
    if (p) p.connected = true;
    return lobby;
  }

  getByPlayerId(id) {
    for (const lobby of this.lobbies.values()) {
      if (lobby.players.has(id)) return lobby;
    }
    return null;
  }

  listPublic() {
    return [...this.lobbies.values()]
      .filter((l) => l.isPublic)
      .map((l) => ({ id: l.id, name: l.name, playerCount: l.players.size, maxPlayers: MAX_PLAYERS, state: l.state }));
  }
}
