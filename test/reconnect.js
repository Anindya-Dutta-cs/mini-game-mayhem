// Brief-disconnect reconnection tests: a client that drops mid-game must
// restore its identity (same socket id, same seat, same score and in-game
// position) through Socket.IO connection state recovery, while a client
// that never comes back is removed once the drop grace period passes.
// Run: node test/reconnect.js
import { spawn } from 'node:child_process';
import { once } from 'node:events';
// Pin the persistence store to a throwaway tmp file BEFORE the real server
// is spawned below - the spawned child inherits the path through the
// environment, so this test can never write bot wallets/records into the
// developer's real data/state.json.
import '../server/persist.js';
import { io } from 'socket.io-client';

const PORT = 3139;
const URL = `http://127.0.0.1:${PORT}`;
const WINDOW_MS = 3000;            // recovery window (MGM_RECONNECT_MS)
const GRACE_MS = WINDOW_MS + 2000; // server removes the seat after this

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    throw new Error(msg);
  }
}

// Deadline polling; never leaves an orphaned timer behind (see smoke.js).
async function waitFor(cond, ms, step = 100) {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= deadline) return false;
    await wait(Math.min(step, deadline - Date.now()));
  }
  return true;
}

const ack = (s, ev, payload) => new Promise((resolve) => {
  s.timeout(4000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: err.message } : res));
});

function bot(name, opts = {}) {
  const socket = io(URL, { transports: ['websocket'], ...opts });
  const b = {
    socket,
    name,
    lastLobbyState: null,
    lastSnapshot: null,
    snapshotAt: 0,
    dropped: false,
    disconnects: 0,
  };
  socket.on('lobby:state', (s) => { b.lastLobbyState = s; });
  socket.on('world:snapshot', (s) => { b.lastSnapshot = s; b.snapshotAt = Date.now(); });
  socket.on('lobby:dropped', () => { b.dropped = true; });
  socket.on('disconnect', () => { b.disconnects++; });
  return b;
}

// Stop the spawned server: SIGTERM, escalate to SIGKILL if needed, and
// report how the process ended so the caller can assert a clean exit.
async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) {
    return { clean: false, code: server.exitCode, signal: server.signalCode };
  }
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  const inTime = await Promise.race([exited.then(() => true), wait(4000).then(() => false)]);
  if (!inTime) {
    server.kill('SIGKILL');
    await exited;
  }
  return { clean: server.exitCode === 0, code: server.exitCode, signal: server.signalCode };
}

async function main() {
  const server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT), MGM_RECONNECT_MS: String(WINDOW_MS) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });
  await wait(1200);
  if (server.exitCode !== null) {
    console.error('Server failed to boot:\n' + serverErr);
    process.exit(1);
  }

  const alice = bot('Alice');
  const bob = bot('Bob');
  let stop = null;
  try {
    // Setup: a two-player lobby in the hub, both players moving.
    const created = await ack(alice.socket, 'lobby:create', { playerName: 'Alice', lobbyName: 'Reconnect', isPublic: true });
    assert(created.ok, 'create lobby');
    const joined = await ack(bob.socket, 'lobby:join', { playerName: 'Bob', inviteCode: created.lobby.inviteCode });
    assert(joined.ok, 'join lobby');

    // Give both players distinct positions, then stop moving.
    alice.socket.emit('player:input', { mx: 1, mz: 0 });
    bob.socket.emit('player:input', { mx: 0, mz: 1 });
    await wait(1200);
    alice.socket.emit('player:input', { mx: 0, mz: 0 });
    bob.socket.emit('player:input', { mx: 0, mz: 0 });
    assert(await waitFor(() => bob.lastSnapshot, 3000), 'snapshots flowing before the blip');
    const bobIdBefore = bob.socket.id;
    const bobBefore = bob.lastSnapshot.players.find((p) => p.id === bobIdBefore);
    assert(bobBefore, 'bob visible in snapshots');
    const bobPosBefore = { x: bobBefore.x, z: bobBefore.z };

    // Case 1: a brief network blip. Closing the low-level engine makes the
    // Manager auto-reconnect, and the Socket.IO session is restored through
    // connection state recovery - same socket id, missed packets replayed.
    bob.socket.io.engine.close();
    assert(await waitFor(() => bob.disconnects === 1, 4000), 'bob sees the disconnect');
    assert(await waitFor(() => {
      const p = alice.lastLobbyState?.players.find((q) => q.id === bobIdBefore);
      return p && p.conn === false;
    }, 3000), 'lobby state shows bob as disconnected but still seated');
    assert(await waitFor(() => bob.socket.connected, 8000), 'bob reconnects');
    assert(bob.socket.recovered === true, 'session recovered');
    assert(bob.socket.id === bobIdBefore, 'socket id preserved across the blip');

    // The seat survived: bob is back online in the same lobby.
    assert(await waitFor(() => {
      const p = bob.lastLobbyState?.players.find((q) => q.id === bobIdBefore);
      return p && p.conn === true && bob.lastLobbyState.players.length === 2;
    }, 3000), 'bob back online in the same lobby');
    const bobSeat = bob.lastLobbyState.players.find((p) => p.id === bobIdBefore);
    assert(bobSeat.name === 'Bob', 'same name after recovery');
    assert(bobSeat.colorIndex === bobBefore.c, 'same color after recovery');

    // In-game position survived too: the avatar stood still while offline.
    const recoveredAt = Date.now();
    assert(await waitFor(() => bob.snapshotAt > recoveredAt, 3000), 'live snapshots resume after recovery');
    const bobPosAfter = bob.lastSnapshot.players.find((p) => p.id === bobIdBefore);
    assert(bobPosAfter, 'bob still in snapshots after recovery');
    assert(
      Math.abs(bobPosAfter.x - bobPosBefore.x) < 0.75 && Math.abs(bobPosAfter.z - bobPosBefore.z) < 0.75,
      `in-game position preserved (before ${JSON.stringify(bobPosBefore)}, after ${JSON.stringify({ x: bobPosAfter.x, z: bobPosAfter.z })})`,
    );

    // Case 2: the HOST blips briefly - the lobby survives and the crown
    // comes back with the same socket id.
    const aliceIdBefore = alice.socket.id;
    alice.socket.io.engine.close();
    assert(await waitFor(() => alice.socket.connected && alice.socket.recovered, 8000), 'host recovers');
    assert(alice.socket.id === aliceIdBefore, 'host socket id preserved');
    assert(await waitFor(() => alice.lastLobbyState && alice.lastLobbyState.hostId === aliceIdBefore, 3000),
      'host keeps the crown after recovery');
    assert(alice.lastLobbyState.players.length === 2, 'lobby intact after the host blip');

    // Case 3: kicked while offline - the recovered socket is told the seat
    // is gone (lobby:dropped) and does not keep the restored room membership.
    bob.socket.io.engine.close();
    assert(await waitFor(() => bob.disconnects === 2, 4000), 'bob disconnects again');
    alice.socket.emit('lobby:kick', { targetId: bobIdBefore });
    assert(await waitFor(() => alice.lastLobbyState && alice.lastLobbyState.players.length === 1, 3000),
      'offline kick removes the seat immediately');
    assert(await waitFor(() => bob.socket.connected && bob.dropped, 8000),
      'bob recovers and is told the seat is gone');
    assert(bob.socket.recovered === true, 'bob session still recovered');
    // The seat is really gone. Verified through the public list rather than
    // bob's replayed state: whether the kick beat the disconnect processing
    // or not, the room packets may or may not be replayed to bob.
    const bobList = await ack(bob.socket, 'lobby:list', {});
    const seatCheck = bobList.ok && bobList.lobbies.find((l) => l.id === created.lobby.id);
    assert(seatCheck && seatCheck.playerCount === 1, 'bob no longer holds a seat after the offline kick');

    // Case 4: a client that never comes back is removed after the grace.
    // Dave uses reconnection:false so the drop is final (like a killed tab);
    // the server still sees a transport-level close, not a deliberate
    // socket.disconnect(), so the seat is held until the grace expires.
    const dave = bot('Dave', { reconnection: false });
    const daveJoined = await ack(dave.socket, 'lobby:join', { playerName: 'Dave', inviteCode: created.lobby.inviteCode });
    assert(daveJoined.ok, 'dave joins');
    assert(await waitFor(() => alice.lastLobbyState && alice.lastLobbyState.players.length === 2, 3000), 'dave seated');
    dave.socket.io.engine.close();
    assert(await waitFor(() => dave.disconnects === 1, 4000), 'dave drops for good');
    assert(await waitFor(() => {
      const p = alice.lastLobbyState?.players.find((q) => q.name === 'Dave');
      return p && p.conn === false;
    }, 3000), 'seat still held during the grace');
    assert(await waitFor(() => alice.lastLobbyState && !alice.lastLobbyState.players.some((p) => p.name === 'Dave'),
      GRACE_MS + 4000), 'grace expiry removes the ghost seat');
    assert(alice.lastLobbyState.players.length === 1, 'lobby back to just alice');
  } finally {
    alice.socket.disconnect();
    bob.socket.disconnect();
    stop = await stopServer(server);
  }

  assert(stop.clean, `server shuts down cleanly on SIGTERM (code=${stop.code}, signal=${stop.signal})`);
  console.log('\nRECONNECT TEST PASSED - brief drops preserve identity, grace expiry cleans up.');
}

// Explicit exit so a leaked handle can never keep this process alive.
main().then(
  () => process.exit(0),
  (err) => {
    console.error('\nRECONNECT TEST FAILED:', err.message);
    process.exit(1);
  },
);
