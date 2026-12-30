// End-to-end bomb explosion test: boots the REAL server (with the wheel
// forced to Bomb Tag via MGM_FORCE_GAME), lets two bot clients stand
// still until the fuse burns out, and verifies over the actual socket
// protocol that:
//   both clients receive game:boom with a well-formed payload, the
//   victim is dead in the following snapshots, the round state carries
//   the round counter (rd/tr), and the blast ends the round cleanly.
// Run: node test/bomb-boom-integration.js
import { spawn } from 'node:child_process';
import { once } from 'node:events';
// Pin the persistence store to a throwaway tmp file BEFORE the real server
// is spawned below - the spawned child inherits the path through the
// environment, so this test can never write bot wallets/records into the
// developer's real data/state.json.
import '../server/persist.js';
import { io } from 'socket.io-client';

const PORT = 3141;
const URL = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    throw new Error(msg);
  }
}

async function waitFor(cond, ms, step = 100) {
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
    boomEvents: [],  // received game:boom payloads
    playersById: {}, // latest snapshot roster
    lastG: null,    // latest snapshot game state
    sawRoundEnd: false,
  };
  socket.on('game:boom', (d) => b.boomEvents.push(d));
  socket.on('world:snapshot', (snap) => {
    b.playersById = {};
    for (const p of snap.players || []) b.playersById[p.id] = p;
    if (snap.g) b.lastG = snap.g;
  });
  socket.on('round:end', () => { b.sawRoundEnd = true; });
  return b;
}

const ack = (s, ev, payload) => new Promise((resolve) => {
  s.timeout(4000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: err.message } : res));
});

async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  const inTime = await Promise.race([exited.then(() => true), wait(4000).then(() => false)]);
  if (!inTime) {
    server.kill('SIGKILL');
    await exited;
  }
}

async function main() {
  const server = spawn(process.execPath, ['server/index.js'], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MGM_TIME_SCALE: '0.12',
      MGM_FORCE_GAME: 'bomb-tag',
    },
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
    // 1. lobby + forced bomb-tag playlist via auto-spinning bots.
    const created = await ack(a.socket, 'lobby:create', { playerName: 'Alice', lobbyName: 'Boom Lab', isPublic: true });
    assert(created.ok, 'create lobby');
    const joined = await ack(b.socket, 'lobby:join', { playerName: 'Bob', inviteCode: created.lobby.inviteCode });
    assert(joined.ok, 'join by invite code');
    for (const botClient of [a, b]) {
      botClient.socket.on('lottery:turn', (t) => {
        if (t.spinnerId === botClient.socket.id) botClient.socket.emit('lottery:spin');
      });
    }
    const started = await ack(a.socket, 'lobby:start', {});
    assert(started.ok, 'host starts the session');

    let gameStarted = false;
    a.socket.on('game:state', (g) => {
      if (g && g.game && g.game.id === 'bomb-tag') gameStarted = true;
    });
    assert(await waitFor(() => gameStarted, 40000), 'bomb-tag round drawn (MGM_FORCE_GAME)');

    // 2. both bots stand still: no hugs, the fuse just burns out.
    assert(await waitFor(() => a.playersById[b.socket.id] != null, 15000), 'both players visible');
    assert(await waitFor(() => a.lastG && a.lastG.holder, 10000), 'a holder is armed and synced');
    assert(a.lastG.tr === 3 && a.lastG.rd === 1, 'round state (rd/tr) reaches clients');

    // 3. the explosion reaches EVERY client with a well-formed payload.
    assert(await waitFor(() => a.boomEvents.length > 0, 10000), 'attacker-side client receives game:boom');
    assert(await waitFor(() => b.boomEvents.length > 0, 10000), 'other client receives game:boom');
    const evA = a.boomEvents[0];
    const evB = b.boomEvents[0];
    assert(evA === evB || (evA.x === evB.x && evA.z === evB.z && evA.victim === evB.victim),
      'both clients see the same blast');
    assert(Number.isFinite(evA.x) && Number.isFinite(evA.z), 'blast epicentre is finite');
    assert([a.socket.id, b.socket.id].includes(evA.victim), 'blast names a real victim');
    assert(evA.rd === 1, 'blast carries the round number');
    assert(Array.isArray(evA.kn), 'blast carries the knocked-back ids');

    // 4. the victim is eliminated in the server-authoritative snapshots.
    assert(await waitFor(() => a.playersById[evA.victim] && a.playersById[evA.victim].al === false, 5000),
      'victim is dead in the snapshots');

    // 5. with two players the blast ends the round cleanly.
    assert(await waitFor(() => a.sawRoundEnd && b.sawRoundEnd, 10000), 'round:end reaches both clients');

    console.log('End-to-end bomb explosion verified over real sockets.');
  } finally {
    a.socket.disconnect();
    b.socket.disconnect();
    await stopServer(server);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('\nBOMB BOOM INTEGRATION TEST FAILED:', err.message);
  process.exit(1);
});
