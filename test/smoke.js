// Integration smoke test: boots the real server, drives two bot clients
// through the full flow (join -> lobby hub -> wheel -> countdown -> rounds
// -> standings -> back to hub) and asserts the key events arrive.
// Run: node test/smoke.js
import { spawn } from 'node:child_process';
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
    const lotteryDone = new Promise((resolve) => {
      const check = () => {
        if (a.playlistDone) resolve();
      };
      a.playlistDone = false;
      for (const botClient of [a, b]) {
        botClient.socket.on('lottery:turn', (t) => {
          if (t.spinnerId === botClient.socket.id) botClient.socket.emit('lottery:spin');
        });
      }
      a.socket.on('lottery:complete', () => { a.playlistDone = true; check(); });
    });
    const started = await ack(a.socket, 'lobby:start', {});
    assert(started.ok, 'host can start: ' + JSON.stringify(started));
    const badStart = await ack(b.socket, 'lobby:start', {});
    assert(!badStart.ok, 'non-host cannot start');
    await Promise.race([lotteryDone, wait(30000)]);
    assert(a.playlistDone, 'lottery completes (2 players -> 4 spins)');

    // 5. round flow: countdown -> begin -> snapshots with game state
    await Promise.race([
      (async () => { while (!a.got('game:begin')) await wait(100); })(),
      wait(20000),
    ]);
    assert(a.got('game:state'), 'game:state received');
    assert(a.got('game:countdown'), 'countdown received');
    assert(a.got('game:begin'), 'game:begin received');

    let snapWithG = null;
    await Promise.race([
      (async () => {
        while (!snapWithG) {
          for (let i = a.events.length - 1; i >= 0; i--) {
            const e = a.events[i];
            if (e.ev === 'world:snapshot' && e.args[0] && e.args[0].g) {
              snapWithG = e.args[0];
              break;
            }
          }
          await wait(100);
        }
      })(),
      wait(8000),
    ]);
    assert(snapWithG, 'world:snapshot with game state (g) received');
    assert(snapWithG.players.length === 2, 'both players in snapshot');
    assert(snapWithG.players.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z)), 'finite positions');

    // 6. rounds roll through the playlist to the final standings
    await Promise.race([
      (async () => { while (!a.got('game:over')) await wait(200); })(),
      wait(180000),
    ]);
    assert(a.got('round:end'), 'round:end received');
    assert(a.got('game:over'), 'game:over (final standings) received');

    // 7. back to the hub afterwards
    await Promise.race([
      (async () => { while (!a.hubReturned) await wait(300); })(),
      wait(20000),
    ]);
    assert(a.hubReturned, 'lobby returns to hub state');

    console.log('\nSMOKE TEST PASSED - full flow works end to end.');
  } finally {
    a.socket.disconnect();
    b.socket.disconnect();
    server.kill('SIGTERM');
    await wait(300);
  }
}

main().catch((err) => {
  console.error('\nSMOKE TEST FAILED:', err.message);
  process.exit(1);
});
