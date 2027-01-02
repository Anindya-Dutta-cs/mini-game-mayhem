// Express + Socket.IO bootstrap.
// Serves the static client and wires every real-time event.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { Server } from 'socket.io';

import { LobbyManager, sanitizeName, sanitizeLobbyName, sanitizeDeviceId } from './lobby.js';
import { RoundManager } from './rounds.js';
import { GAMES } from './mini-games/index.js';
import { flush as flushStore } from './persist.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT, 10) || 3000;

// Dev HTTPS support: a self-signed localhost certificate is committed under
// server/dev-certs/ so the SAME port can speak both http:// and https://.
// Browsers that auto-upgrade "localhost" to https:// (Chrome HTTPS-First mode,
// HSTS bookmarks) then still reach the game. Development only - never ship
// this certificate anywhere public-facing.
function loadDevCert() {
  try {
    return {
      key: fs.readFileSync(path.join(__dirname, 'dev-certs', 'localhost.key')),
      cert: fs.readFileSync(path.join(__dirname, 'dev-certs', 'localhost.crt')),
    };
  } catch {
    return null; // files missing -> HTTP-only mode, the game still runs
  }
}
const devCert = loadDevCert();

// Brief-disconnect tolerance: a client that drops (Wi-Fi blip, tab sleep)
// gets a grace window to restore its session via Socket.IO connection
// state recovery - same socket id, same seat, replayed missed packets.
// Only once the window has passed is the player actually removed.
const RECONNECT_WINDOW_MS = parseInt(process.env.MGM_RECONNECT_MS, 10) || 20000;
const DROP_GRACE_MS = RECONNECT_WINDOW_MS + 2000; // slightly outlive the recovery window

const app = express();
const httpServer = createHttpServer(app);
const httpsServer = devCert
  ? createHttpsServer({ key: devCert.key, cert: devCert.cert }, app)
  : null;

// NOTE: wide-open CORS keeps Codespaces previews and local dev simple.
// Lock `origin` down before running anything public-facing.
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
  connectionStateRecovery: {
    // How long a dropped client's session (socket id + rooms + missed
    // packets) is kept so a quick reconnect can restore it.
    maxDisconnectionDuration: RECONNECT_WINDOW_MS,
    skipMiddlewares: true,
  },
});
if (httpsServer) io.attach(httpsServer); // https:// pages and wss:// sockets on the same port

app.use(express.static(path.join(__dirname, '..', 'client')));

const lobbyManager = new LobbyManager();
const roundManager = new RoundManager(io);

// Pending drop timers: playerId -> timeout that fires once the grace
// period for a brief disconnect runs out.
const dropTimers = new Map();

function cancelDrop(playerId) {
  const t = dropTimers.get(playerId);
  if (t) {
    clearTimeout(t);
    dropTimers.delete(playerId);
  }
}

// Real removal after the drop grace: the same semantics as depart(), minus
// the parts that need a live socket (the client is long gone by now).
function finalizeDrop(playerId) {
  const res = lobbyManager.leaveById(playerId);
  if (!res) return;
  if (res.deleted) {
    roundManager.cancel(res.lobby.id);
    return;
  }
  io.to(res.lobby.id).emit('lobby:state', res.lobby.serialize());
  roundManager.onPlayerLeft(res.lobby, playerId);
}

// Shared leave path for voluntary leave, kick and a deliberate disconnect.
function depart(socket, kicked = false) {
  cancelDrop(socket.id);
  const lobby = lobbyManager.getBySocket(socket);
  if (!lobby) return;
  lobbyManager.leave(socket); // removes player, transfers host, deletes empty lobby
  if (kicked) socket.emit('player:kicked');
  if (!lobbyManager.lobbies.has(lobby.id)) {
    roundManager.cancel(lobby.id);
    return;
  }
  io.to(lobby.id).emit('lobby:state', lobby.serialize());
  roundManager.onPlayerLeft(lobby, socket.id);
}

io.on('connection', (socket) => {
  socket.emit('registry', { games: GAMES });

  if (socket.recovered) {
    // Same socket id as before the drop: connection state recovery worked,
    // so the player's seat was never given up. Welcome them back.
    const lobby = lobbyManager.markReconnected(socket.id);
    if (lobby) {
      cancelDrop(socket.id);
      io.to(lobby.id).emit('lobby:state', lobby.serialize());
    } else {
      // The seat was lost while offline (kicked, or the lobby emptied
      // out). Do not keep the restored room membership around.
      for (const room of socket.rooms) {
        if (room !== socket.id) socket.leave(room);
      }
      socket.emit('lobby:dropped');
    }
  }

  socket.on('lobby:list', (payload = {}, cb) => {
    if (typeof cb === 'function') cb({ ok: true, lobbies: lobbyManager.listPublic() });
  });

  socket.on('lobby:create', (data = {}, cb) => {
    if (typeof cb !== 'function') return;
    const playerName = sanitizeName(data?.playerName, '');
    if (!playerName) return cb({ ok: false, error: 'Please enter a nickname first.' });
    const lobby = lobbyManager.createLobby({
      hostSocket: socket,
      playerName,
      lobbyName: sanitizeLobbyName(data?.lobbyName),
      isPublic: data?.isPublic !== false,
      deviceId: sanitizeDeviceId(data?.deviceId),
    });
    roundManager.attach(lobby);
    cb({ ok: true, lobby: lobby.serialize() });
  });

  socket.on('lobby:join', (data = {}, cb) => {
    if (typeof cb !== 'function') return;
    const playerName = sanitizeName(data?.playerName, '');
    if (!playerName) return cb({ ok: false, error: 'Please enter a nickname first.' });
    const res = lobbyManager.join(socket, {
      playerName,
      lobbyId: data?.lobbyId,
      inviteCode: data?.inviteCode,
      deviceId: sanitizeDeviceId(data?.deviceId),
    });
    if (res.ok) {
      // Account takeover / ghost-seat replacement: any seat this join
      // evicted (same browser guest ID, or the same legacy nickname) must
      // not linger in the room. Its drop timer is moot now, and a
      // still-connected previous client gets pushed back to the menu (the
      // ghost of a closed tab is usually long gone already).
      for (const ghostId of res.replaced || []) {
        cancelDrop(ghostId);
        const ghost = io.sockets.sockets.get(ghostId);
        if (ghost) {
          ghost.leave(res.lobby.id);
          ghost.emit('lobby:dropped');
        }
      }
      // Everyone in the room (including the joiner) gets the fresh state.
      io.to(res.lobby.id).emit('lobby:state', res.lobby.serialize());
      roundManager.onPlayerJoined(res.lobby, socket);
      cb({ ok: true, lobby: res.lobby.serialize() });
    } else {
      cb(res);
    }
  });

  socket.on('lobby:leave', () => depart(socket));
  socket.on('disconnect', (reason) => {
    // A client-side socket.disconnect() is deliberate - no recovery attempt
    // will follow, so the player can be removed right away.
    if (reason === 'client namespace disconnect') return depart(socket);
    // Brief disconnect: hold the seat for the recovery window instead of
    // removing the player. The drop timer completes the departure if the
    // client never comes back.
    const lobby = lobbyManager.markDisconnected(socket.id);
    if (!lobby) return;
    io.to(lobby.id).emit('lobby:state', lobby.serialize());
    cancelDrop(socket.id); // defensive: never two timers for one seat
    const t = setTimeout(() => {
      dropTimers.delete(socket.id);
      finalizeDrop(socket.id);
    }, DROP_GRACE_MS);
    dropTimers.set(socket.id, t);
  });

  socket.on('lobby:kick', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    const targetId = typeof data?.targetId === 'string' ? data.targetId : null;
    if (!lobby || lobby.hostId !== socket.id || !targetId || targetId === socket.id) return;
    if (!lobby.players.has(targetId)) return;
    const target = io.sockets.sockets.get(targetId);
    if (target) {
      depart(target, true);
    } else {
      cancelDrop(targetId); // offline kick: no point waiting out the grace
      lobby.removePlayer(targetId);
      if (lobby.players.size === 0) {
        lobbyManager.lobbies.delete(lobby.id);
        roundManager.cancel(lobby.id);
      } else {
        io.to(lobby.id).emit('lobby:state', lobby.serialize());
        roundManager.onPlayerLeft(lobby, targetId);
      }
    }
  });

  socket.on('lobby:start', (data = {}, cb) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return cb && cb({ ok: false, error: 'You are not in any lobby.' });
    roundManager.startLottery(lobby, socket, typeof cb === 'function' ? cb : undefined);
  });

  socket.on('lottery:spin', () => roundManager.onSpin(socket));

  // Grand Prix: the host starts a 5-lap race from the lobby panel.
  socket.on('race:start', (data = {}, cb) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return cb && cb({ ok: false, error: 'You are not in any lobby.' });
    roundManager.startRace(lobby, socket, typeof cb === 'function' ? cb : undefined);
  });

  // Grand Prix: client car-state heartbeat (position/velocity/flags only;
  // the server derives laps and positions itself).
  socket.on('race:car', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return;
    roundManager.onRaceCarState(lobby, socket, data);
  });

  socket.on('chat:send', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return;
    const text = typeof data?.text === 'string' ? data.text.trim().slice(0, 200) : '';
    if (!text) return;
    const p = lobby.players.get(socket.id);
    if (!p) return;
    io.to(lobby.id).emit('chat:message', { name: p.name, colorIndex: p.colorIndex, text, ts: Date.now() });
  });

  // Server-authoritative movement: the client sends input vectors,
  // the tick loop turns them into positions (physics.js).
  socket.on('player:input', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby || typeof data !== 'object' || data === null) return;
    const p = lobby.players.get(socket.id);
    if (!p) return;
    const num = (v) => (Number.isFinite(v) ? Math.max(-1.5, Math.min(1.5, v)) : 0);
    p.input.mx = num(data.mx);
    p.input.mz = num(data.mz);
    if (data.j === true) p.input.j = true;
    if (data.aim && Number.isFinite(data.aim.x) && Number.isFinite(data.aim.z)) {
      const l = Math.hypot(data.aim.x, data.aim.z);
      if (l > 0.001) {
        p.aim.x = data.aim.x / l;
        p.aim.z = data.aim.z / l;
      }
    }
  });

  // Game actions (sumo push, snowball throw) - aimed with the mouse.
  socket.on('game:action', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return;
    roundManager.onAction(lobby, socket, data);
  });
});

// One TCP listener, two protocols: peek at the first byte of every incoming
// connection - a TLS record starts with 0x16 (handshake), a plain HTTP request
// starts with an ASCII verb - and hand the socket to the matching server.
// This is what makes http://localhost:PORT and https://localhost:PORT both
// work on the single port `npm start` opens.
const dispatcher = createNetServer((rawSocket) => {
  rawSocket.once('data', (chunk) => {
    if (chunk[0] === 0x16 && httpsServer) {
      // TLS: hand the socket over FIRST, then restore the peeked bytes.
      // TLSSocket adopts the underlying handle during the emit; unshift-
      // then-emit deadlocks the handshake because the buffered ClientHello
      // gets orphaned inside the parent stream.
      httpsServer.emit('connection', rawSocket);
      rawSocket.unshift(chunk);
    } else {
      rawSocket.unshift(chunk); // put the peeked bytes back for the parser
      httpServer.emit('connection', rawSocket);
    }
  });
  // A raw socket with no error listener would crash the process on probes
  // and resets; the real servers install their own handlers after routing.
  rawSocket.on('error', () => rawSocket.destroy());
});
dispatcher.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[mini-game-mayhem] port ${PORT} is already in use (another copy of the server?).`);
    console.error('[mini-game-mayhem] stop the old one, or start with: PORT=3001 npm start');
    process.exit(1);
  }
  throw err;
});
dispatcher.listen(PORT, () => {
  const certNote = devCert
    ? ' - self-signed dev cert, click through the one-time browser warning'
    : ' - dev-certs missing, HTTP only';
  console.log(`[mini-game-mayhem] open http://localhost:${PORT}`);
  console.log(`[mini-game-mayhem] ...or https://localhost:${PORT}${certNote}`);
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((n) => n && n.family === 'IPv4' && !n.internal);
  if (lan) console.log(`[mini-game-mayhem] other devices on your network: http://${lan.address}:${PORT}`);
});

// Clean process shutdown: stop every tick loop and round timer, drop all
// socket connections, then exit. Without this, SIGTERM relies on the
// default signal disposition and anything tracking the process (like the
// smoke test) waits on open sockets and interval handles.
function shutdown(signal) {
  console.log(`\n[mini-game-mayhem] ${signal} received, shutting down...`);
  flushStore(); // belt and braces: wallets/records are saved on every change
  roundManager.shutdown(); // stops all 20 Hz ticks and round timers
  io.close(); // closes the Socket.IO server and every client socket
  dispatcher.close(); // stop accepting new connections
  httpServer.close(() => process.exit(0));
  if (httpsServer) httpsServer.close();
  // Safety net so teardown can never hang (unref'd: it never keeps the
  // process alive on its own).
  setTimeout(() => process.exit(0), 2000).unref();
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
