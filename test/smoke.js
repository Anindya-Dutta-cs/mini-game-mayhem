// Integration smoke test: boots the real server, drives two bot clients
// through the full flow (join -> lobby hub -> wheel -> countdown -> rounds
// -> standings -> back to hub), then verifies the server shuts down
// cleanly and that this process exits right after reporting.
// Run: node test/smoke.js
import { spawn } from 'node:child_process';
import { once } from 'node:events';
// Pin the persistence store to a throwaway tmp file BEFORE the real server
// is spawned below - the spawned child inherits the path through the
// environment, so this test can never write bot wallets/records into the
// developer's real data/state.json.
import '../server/persist.js';
import { io } from 'socket.io-client';

const PORT = 3137;
const URL = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    throw new Error(msg);
  }
}

// Poll a condition until it holds or the deadline passes. Unlike
// Promise.race([cond, wait(ms)]) this never leaves an orphaned timer
// running after the condition is met - the failure mode that used to
// keep this test process alive long after it printed its result.
async function waitFor(cond, ms, step = 150) {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= deadline) return false;
    await wait(Math.min(step, deadline - Date.now()));
  }
  return true;
}

function bot(name) {
  const socket = io(URL, { transports: ['websocket'] });
  const b = {
    socket,
    name,
    events: [],
    seen: new Set(),
    got: (ev) => b.seen.has(ev),
    lastLobbyState: null,
    inFinal: false,
    hubReturned: false,
  };
  socket.onAny((ev, ...args) => {
    b.seen.add(ev);
    b.events.push({ ev, args });
  });
  socket.on('lobby:state', (state) => {
    b.lastLobbyState = state;
    if (b.inFinal && state.state === 'lobby') b.hubReturned = true;
  });
  socket.on('game:over', () => { b.inFinal = true; });
  return b;
}

const ack = (s, ev, payload) => new Promise((resolve) => {
  s.timeout(4000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: err.message } : res));
});

// Stop the spawned server: ask nicely with SIGTERM, escalate to SIGKILL
// if it ignores that, and report how the process ended so the caller can
// assert a clean exit (exit code 0, not death by signal).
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
    env: { ...process.env, PORT: String(PORT), MGM_TIME_SCALE: '0.12' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });
  await wait(1200);
  if (server.exitCode !== null) {
    console.error('Server failed to boot:\n' + serverErr);
    process.exit(1);
  }

  const a = bot('Alice');
  const b = bot('Bob');
  let stop = null;
  try {
    // 1. create + join by invite code
    const created = await ack(a.socket, 'lobby:create', { playerName: 'Alice', lobbyName: 'Smoke Test', isPublic: true });
    assert(created.ok, 'create lobby');
    const code = created.lobby.inviteCode;
    assert(typeof code === 'string' && code.length === 6, 'invite code exists');
    const joined = await ack(b.socket, 'lobby:join', { playerName: 'Bob', inviteCode: code });
    assert(joined.ok, 'join by invite code');
    assert(joined.lobby.players.length === 2, 'two players in lobby');

    // 2. hub movement is server-authoritative
    const moved = await (async () => {
      let ok = false;
      const handler = (snap) => {
        const me = snap.players.find((p) => p.id === a.socket.id);
        if (me && Math.hypot(me.x, me.z) > 2.5) ok = true;
      };
      a.socket.on('world:snapshot', handler);
      a.socket.emit('player:input', { mx: 1, mz: 0, j: false });
      await wait(1500);
      a.socket.emit('player:input', { mx: 0, mz: 0 });
      a.socket.off('world:snapshot', handler);
      return ok;
    })();
    assert(moved, 'hub movement (input -> server position changes)');

    // 3. lobby list is visible to a third client
    const c = bot('Carol');
    const list = await ack(c.socket, 'lobby:list', {});
    assert(list.ok && list.lobbies.some((l) => l.id === created.lobby.id), 'public lobby listed');
    c.socket.disconnect();

    // 4. start the lottery; bots auto-spin when it is their turn
    a.playlistDone = false;
    for (const botClient of [a, b]) {
      botClient.socket.on('lottery:turn', (t) => {
        if (t.spinnerId === botClient.socket.id) botClient.socket.emit('lottery:spin');
      });
    }
    a.socket.on('lottery:complete', () => { a.playlistDone = true; });
    const started = await ack(a.socket, 'lobby:start', {});
    assert(started.ok, 'host can start: ' + JSON.stringify(started));
    const badStart = await ack(b.socket, 'lobby:start', {});
    assert(!badStart.ok, 'non-host cannot start');
    assert(await waitFor(() => a.playlistDone, 30000, 200), 'lottery completes (2 players -> 4 spins)');

    // 5. round flow: countdown -> begin -> snapshots with game state
    assert(await waitFor(() => a.got('game:begin'), 20000, 100), 'game:begin received');
    assert(a.got('game:state'), 'game:state received');
    assert(a.got('game:countdown'), 'countdown received');

    const hasGameSnapshot = () => a.events.some((e) => e.ev === 'world:snapshot' && e.args[0] && e.args[0].g);
    assert(await waitFor(hasGameSnapshot, 8000, 100), 'world:snapshot with game state (g) received');
    const snapWithG = a.events.filter((e) => e.ev === 'world:snapshot' && e.args[0] && e.args[0].g).pop().args[0];
    assert(snapWithG.players.length === 2, 'both players in snapshot');
    assert(snapWithG.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z)), 'finite positions');

    // 5.5 a brief mid-game disconnect: bob drops and auto-reconnects with
    // the same socket id via connection state recovery - seat, score and
    // position survive (see test/reconnect.js for the dedicated coverage).
    const bobIdBefore = b.socket.id;
    const bobBackInGame = new Promise((resolve) => {
      const handler = (snap) => {
        if (b.socket.connected && snap.players.some((p) => p.id === b.socket.id)) {
          b.socket.off('world:snapshot', handler);
          resolve(true);
        }
      };
      b.socket.on('world:snapshot', handler);
    });
    b.socket.io.engine.close();
    assert(await waitFor(() => b.socket.connected, 12000), 'bob reconnects after the mid-game blip');
    assert(b.socket.recovered === true, 'session recovered');
    assert(b.socket.id === bobIdBefore, 'socket id preserved across the blip');
    assert(await Promise.race([bobBackInGame, wait(10000).then(() => false)]), 'bob still in the game after recovery');

    // 6. rounds roll through the playlist to the final standings
    assert(await waitFor(() => a.got('game:over'), 180000, 200), 'game:over (final standings) received');
    assert(a.got('round:end'), 'round:end received');

    // 7. back to the hub afterwards
    assert(await waitFor(() => a.hubReturned, 20000, 300), 'lobby returns to hub state');
  } finally {
    a.socket.disconnect();
    b.socket.disconnect();
    stop = await stopServer(server);
  }

  // 8. clean shutdown is part of the contract: the server must tear
  // itself down on SIGTERM. That is what guarantees this test can never
  // leak a spawned process after it reports.
  assert(stop.clean, `server shuts down cleanly on SIGTERM (code=${stop.code}, signal=${stop.signal})`);
  console.log('Server shut down cleanly (SIGTERM -> exit 0).');
  console.log('\nSMOKE TEST PASSED - full flow works end to end.');
}

// The explicit exit is deliberate: report, release the port, end. Even if
// a future change leaks a handle, this test process still terminates.
main().then(
  () => process.exit(0),
  (err) => {
    console.error('\nSMOKE TEST FAILED:', err.message);
    process.exit(1);
  },
);
