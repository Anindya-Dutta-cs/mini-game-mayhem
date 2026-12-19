// Express + Socket.IO bootstrap.
// Serves the static client and wires every real-time event.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';

import { LobbyManager, sanitizeName, sanitizeLobbyName } from './lobby.js';
import { RoundManager } from './rounds.js';
import { GAMES } from './mini-games/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = parseInt(process.env.PORT, 10) || 3000;

const app = express();
const httpServer = createServer(app);

// NOTE: wide-open CORS keeps Codespaces previews and local dev simple.
// Lock `origin` down before running anything public-facing.
const io = new Server(httpServer, {
  cors: { origin: '*', methods: ['GET', 'POST'] },
});

app.use(express.static(path.join(__dirname, '..', 'client')));

const lobbyManager = new LobbyManager();
const roundManager = new RoundManager(io);

// Shared leave path for voluntary leave, kick and disconnect.
function depart(socket, kicked = false) {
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
    });
    if (res.ok) {
      // Everyone in the room (including the joiner) gets the fresh state.
      io.to(res.lobby.id).emit('lobby:state', res.lobby.serialize());
      roundManager.onPlayerJoined(res.lobby, socket);
      cb({ ok: true, lobby: res.lobby.serialize() });
    } else {
      cb(res);
    }
  });

  socket.on('lobby:leave', () => depart(socket));
  socket.on('disconnect', () => depart(socket));

  socket.on('lobby:kick', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    const targetId = typeof data?.targetId === 'string' ? data.targetId : null;
    if (!lobby || lobby.hostId !== socket.id || !targetId || targetId === socket.id) return;
    if (!lobby.players.has(targetId)) return;
    const target = io.sockets.sockets.get(targetId);
    if (target) {
      depart(target, true);
    } else {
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

  // Game actions (sumo dash, snowball throw) - aimed with the mouse.
  socket.on('game:action', (data = {}) => {
    const lobby = lobbyManager.getBySocket(socket);
    if (!lobby) return;
    roundManager.onAction(lobby, socket, data);
  });
});

httpServer.listen(PORT, () => {
  console.log(`[mini-game-mayhem] listening on http://localhost:${PORT}`);
});

// Clean process shutdown: stop every tick loop and round timer, drop all
// socket connections, then exit. Without this, SIGTERM relies on the
// default signal disposition and anything tracking the process (like the
// smoke test) waits on open sockets and interval handles.
function shutdown(signal) {
  console.log(`\n[mini-game-mayhem] ${signal} received, shutting down...`);
  roundManager.shutdown(); // stops all 20 Hz ticks and round timers
  io.close(); // closes the Socket.IO server and every client socket
  httpServer.close(() => process.exit(0));
  // Safety net so teardown can never hang (unref'd: it never keeps the
  // process alive on its own).
  setTimeout(() => process.exit(0), 2000).unref();
}

process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));
