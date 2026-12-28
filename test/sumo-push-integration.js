// End-to-end multiplayer push test: boots the REAL server (with the wheel
// forced to Sumo Arena via MGM_FORCE_GAME), walks two bot clients toward
// each other and drives the push through the actual socket protocol:
//   bot A: game:action {aim} -> server validates + knocks bot B back ->
//   both clients receive game:push; B visibly flies; everyone's snapshots
//   carry the attacker's 'push' status; cooldown blocks immediate re-push.
// Run: node test/sumo-push-integration.js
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
    pushEvents: [],   // received game:push payloads
    playersById: {},  // latest snapshot roster
    sawAttackerPushStatus: false,
  };
  socket.on('game:push', (d) => b.pushEvents.push(d));
  socket.on('world:snapshot', (snap) => {
    b.playersById = {};
    for (const p of snap.players || []) {
      b.playersById[p.id] = p;
      if (p.st === 'push' && p.id !== b.socket.id) b.sawAttackerPushStatus = true;
    }
  });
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
      MGM_FORCE_GAME: 'sumo-arena',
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
    // 1. lobby + forced sumo playlist via auto-spinning bots.
    const created = await ack(a.socket, 'lobby:create', { playerName: 'Alice', lobbyName: 'Push Lab', isPublic: true });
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

    // 3. the forced sumo round must arrive (lottery spins take a while).
    let gameStarted = false;
    a.socket.on('game:state', (g) => {
      if (g && g.game && g.game.id === 'sumo-arena') gameStarted = true;
    });
    assert(await waitFor(() => gameStarted, 40000), 'sumo round drawn (MGM_FORCE_GAME)');

    // 4. wait for the live round, then walk A toward B and push.
    let phase = 'wait';
    let impactInfo = null;
    let bPosBeforeImpact = null;
    a.socket.on('world:snapshot', (snap) => {
      if (phase !== 'walking') return;
      const me = (snap.players || []).find((p) => p.id === a.socket.id);
      const other = (snap.players || []).find((p) => p.id === b.socket.id);
      if (!me || !other) return;
      const dx = other.x - me.x;
      const dz = other.z - me.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.2) {
        a.socket.emit('player:input', { mx: dx / dist, mz: dz / dist });
      } else {
        // Close enough: stop, aim straight at B and shove.
        a.socket.emit('player:input', { mx: 0, mz: 0 });
        phase = 'pushed';
        bPosBeforeImpact = { x: other.x, z: other.z };
        impactInfo = { ax: me.x, az: me.z, bx: other.x, bz: other.z };
        a.socket.emit('game:action', { aim: { x: dx / dist, z: dz / dist } });
      }
    });

    // Snapshots only flow once the countdown starts (not during the
    // lottery); wait until both players are visible in them.
    assert(await waitFor(() => a.playersById[b.socket.id] != null, 15000), 'both players visible');
    phase = 'walking';
    assert(await waitFor(() => phase === 'pushed', 15000), 'A reaches B and fires the push');

    // 5. the server-authoritative impact reaches every client.
    assert(await waitFor(() => a.pushEvents.length > 0, 5000), 'attacker receives game:push');
    assert(await waitFor(() => b.pushEvents.length > 0, 5000), 'victim receives game:push');
    const evA = a.pushEvents[0];
    const evB = b.pushEvents[0];
    assert(evA.a === a.socket.id, 'broadcast names the attacker');
    assert(evA.hits.length === 1 && evA.hits[0].id === b.socket.id, 'broadcast names the victim');
    assert(evA.hits[0].id === evB.hits[0].id, 'both clients see the same hit list');
    const dLen = Math.hypot(evA.d[0], evA.d[1]);
    assert(dLen > 0.98 && dLen < 1.02, 'push direction is a unit vector from the server');

    // 6. the victim physically flies on everyone's screen (server position).
    assert(await waitFor(() => {
      const bp = b.playersById[b.socket.id];
      return bp && bPosBeforeImpact && Math.hypot(bp.x - bPosBeforeImpact.x, bp.z - bPosBeforeImpact.z) > 1.2;
    }, 5000), 'victim is knocked backwards (visible on snapshots)');

    // Knockback direction: away from the attacker.
    {
      const bp = b.playersById[b.socket.id];
      const away = { x: bp.x - impactInfo.ax, z: bp.z - impactInfo.az };
      const dot = away.x * evA.d[0] + away.z * evA.d[1];
      assert(dot > 0, 'victim moves away from the attacker');
    }

    // 7. the attacker's push animation status reaches other clients.
    assert(await waitFor(() => b.sawAttackerPushStatus, 3000), 'attacker st="push" seen by the victim client');

    // 8. cooldown: immediate re-push attempts are rejected server-side.
    const pushesBefore = a.pushEvents.length;
    a.socket.emit('game:action', { aim: { x: 0, z: 1 } });
    a.socket.emit('game:action', { aim: { x: 0, z: 1 } });
    a.socket.emit('game:action', { aim: { x: 1, z: 0 } });
    await wait(1000);
    assert(a.pushEvents.length === pushesBefore, 'cooldown blocks push spam over the wire');

    console.log('End-to-end push flow verified over real sockets.');
  } finally {
    a.socket.disconnect();
    b.socket.disconnect();
    await stopServer(server);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('\nSUMO PUSH INTEGRATION TEST FAILED:', err.message);
  process.exit(1);
});
