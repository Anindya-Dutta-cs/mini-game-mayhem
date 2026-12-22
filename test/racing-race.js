// Integration test for the Grand Prix racing mode: boots the real server and
// drives bot racers through the full multiplayer flow.
// Run: node test/racing-race.js
//
// Covered scenarios (racing spec):
//   - race:start from the lobby (host only, rejected mid-race)
//   - 8 players on the grid, same track, same countdown
//   - cars report state; the server validates laps/positions itself
//   - checkpoint skipping (off-track bypass) does NOT bank laps
//   - driving backwards across the line does NOT bank laps
//   - disconnecting mid-race removes the car; the race continues
//   - five valid laps finish a car; race ends with the finish window
//   - final leaderboard: finishers by time, then progress; round:end fires
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { io } from 'socket.io-client';
import { getTrackDef } from '../client/js/racing/TrackData.js';
import { TrackMath } from '../client/js/racing/TrackMath.js';

const PORT = 3147;
const URL = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    throw new Error(msg);
  }
}

async function waitFor(cond, ms, step = 120) {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() >= deadline) return false;
    await wait(Math.min(step, Math.max(1, deadline - Date.now())));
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
    finishedAt: null,
    place: null,
    car: null,
    driver: null,
  };
  socket.onAny((ev, ...args) => {
    b.seen.add(ev);
    b.events.push({ ev, args });
  });
  return b;
}

const ack = (s, ev, payload) => new Promise((resolve) => {
  s.timeout(5000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: err.message } : res));
});

/**
 * A protocol-level racer: it walks the centreline of the real circuit and
 * reports its position at 20 Hz, exactly like the browser client does.
 * modes: 'honest' | 'cutter' (bypasses one checkpoint off-track) | 'reverse'
 */
function startDriver(b, track, mode, speed) {
  const L = track.length;
  let s = 0;
  let done = false;
  const interval = setInterval(() => {
    if (done || !b.socket.connected) return;
    s += speed * 0.05;
    if (s > L * 5.5) return; // hard stop: over five laps
    const sr = s % L;
    let lateral = 0;
    if (mode === 'cutter') {
      // bypass checkpoint 3 (and the finish zone) far off the track
      const cp = track.checkpointList()[2];
      const fin = 0;
      const nearCp = Math.abs(((sr - cp) % L + L) % L) < 40;
      const nearFin = sr < 40 || sr > L - 40;
      if (nearCp || nearFin) lateral = 40;
    }
    if (mode === 'reverse' && s > L * 1.05) {
      // after one honest lap, roll backwards across the line forever
      s = L * 1.05 - ((s - L * 1.05) % (2 * 60)) * 0.02;
      return report((L * 1.05 - 2) % L, 0);
    }
    report(sr, lateral);
  }, 50);
  function report(sr, lat) {
    const f = track.sampleAt(track.toAbsS(sr));
    const x = f.x + f.nx * lat;
    const z = f.z + f.nz * lat;
    b.socket.emit('race:car', {
      x, y: f.y, z,
      yaw: Math.atan2(f.tz, f.tx),
      vx: speed, vz: 0,
      dr: 0, bo: 0, ai: 0,
    });
  }
  b.driver = {
    stop() { done = true; clearInterval(interval); },
  };
  return b.driver;
}

async function stopServer(server) {
  if (server.exitCode !== null || server.signalCode !== null) {
    return { clean: false };
  }
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  const inTime = await Promise.race([exited.then(() => true), wait(4000).then(() => false)]);
  if (!inTime) {
    server.kill('SIGKILL');
    await exited;
  }
  return { clean: server.exitCode === 0 };
}

async function main() {
  const server = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverErr = '';
  server.stderr.on('data', (d) => { serverErr += d.toString(); });
  await wait(1100);
  if (server.exitCode !== null) {
    console.error('Server failed to boot:\n' + serverErr);
    process.exit(1);
  }

  const bots = [];
  try {
    // 8 racers fill the grid.
    const names = ['Alfa', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
    const host = bot(names[0]);
    bots.push(host);
    const created = await ack(host.socket, 'lobby:create', { playerName: names[0], lobbyName: 'GP Test', isPublic: false });
    assert(created.ok, 'create lobby');
    const code = created.lobby.inviteCode;
    for (let i = 1; i < 8; i++) {
      const b = bot(names[i]);
      bots.push(b);
      const r = await ack(b.socket, 'lobby:join', { playerName: names[i], inviteCode: code });
      assert(r.ok, `join ${names[i]}`);
    }
    // A 9th player is rejected by the lobby cap (max 8) before any racing.
    const extra = bot('Ninth');
    const full = await ack(extra.socket, 'lobby:join', { playerName: 'Ninth', inviteCode: code });
    assert(!full.ok, '9th player rejected (lobby cap 8 = race cap)');
    extra.socket.disconnect();

    // Non-host cannot start the race.
    const bad = await ack(bots[3].socket, 'race:start', {});
    assert(!bad.ok, 'non-host cannot start race');

    // Host starts the race.
    const started = await ack(host.socket, 'race:start', {});
    assert(started.ok, 'host race:start ok: ' + JSON.stringify(started));
    assert(typeof started.track === 'string' && started.track.length > 3, 'race:start returns the circuit name');

    // Everyone receives the race state with the grid + track meta.
    assert(await waitFor(() => host.seen.has('game:state'), 8000, 60), 'game:state received');
    const stateEv = host.events.find((e) => e.ev === 'game:state').args[0];
    assert(stateEv.game.id === 'grand-prix', 'game is grand-prix');
    assert(stateEv.meta.players.length === 8, '8 racers in meta');
    assert(stateEv.meta.laps === 5, 'race is 5 laps');
    assert(Array.isArray(stateEv.meta.grid) && stateEv.meta.grid.length === 8, 'grid has 8 slots');
    const track = new TrackMath(getTrackDef(stateEv.meta.track));

    // Double start is rejected while the race is live.
    await wait(600);
    const again = await ack(host.socket, 'race:start', {});
    assert(!again.ok, 'race:start rejected while in progress');

    // Countdown -> begin for everyone.
    assert(await waitFor(() => host.seen.has('game:countdown'), 8000, 60), 'countdown received');
    assert(await waitFor(() => host.seen.has('game:begin'), 8000, 60), 'begin received');
    for (const b of bots) assert(b.seen.has('game:begin'), `${b.name} got the same green light`);

    // Snapshots carry the racing payload with 8 cars.
    const hasCars = () => {
      const ev = [...host.events].reverse().find((e) => e.ev === 'world:snapshot' && e.args[0]?.g?.cars);
      return ev && ev.args[0].g.cars.length === 8;
    };
    assert(await waitFor(hasCars, 6000, 80), 'world:snapshot g.cars has 8 cars');

    // Wire finish collection, then start the drivers.
    for (const b of bots) {
      b.socket.on('race:finish', (d) => {
        if (d.id === b.socket.id) {
          b.finishedAt = d.time;
          b.place = d.place;
        }
      });
    }
    // speeds: distinct paces so the order is deterministic; the two
    // rule-breakers will not finish.
    const speeds = [78, 74, 70, 66, 62, 58];
    startDriver(bots[0], track, 'honest', speeds[0]); // Alfa - fastest
    startDriver(bots[1], track, 'honest', speeds[1]);
    startDriver(bots[2], track, 'honest', speeds[2]);
    startDriver(bots[3], track, 'cutter', 80); // Delta skips a checkpoint
    startDriver(bots[4], track, 'honest', speeds[3]);
    startDriver(bots[5], track, 'honest', speeds[4]);
    startDriver(bots[6], track, 'reverse', speeds[5]); // Golf crosses backwards
    startDriver(bots[7], track, 'honest', speeds[5]); // Hotel - will disconnect

    // Mid-race disconnect: Hotel drops out after ~6s.
    await wait(6000);
    bots[7].driver.stop();
    bots[7].socket.disconnect();
    assert(await waitFor(() => {
      const ev = [...bots[0].events].reverse().find((e) => e.ev === 'world:snapshot' && e.args[0]?.g?.cars);
      return ev && ev.args[0].g.cars.every((c) => c.id !== bots[7].socket.id);
    }, 6000, 100), 'disconnected racer removed from the race');

    // Honest racers finish in speed order (fastest first).
    assert(await waitFor(() => bots[0].finishedAt != null, 90000, 200), 'Alfa finishes 5 laps');
    for (const i of [1, 2, 4, 5]) {
      assert(await waitFor(() => bots[i].finishedAt != null, 90000, 200), `racer ${i} finishes`);
    }
    assert(bots[0].place === 1, `fastest racer wins (place=${bots[0].place})`);
    assert(bots[1].place === 2 && bots[2].place === 3, 'podium follows lap pace');
    // Rule-breakers never banked 5 laps.
    assert(bots[3].finishedAt == null, 'checkpoint cutter does not finish');
    assert(bots[6].finishedAt == null, 'backwards crosser does not finish');

    // The race ends (finish window) -> round:end with a full leaderboard.
    assert(await waitFor(() => host.seen.has('round:end'), 60000, 200), 'round:end received');
    const roundEnd = [...host.events].reverse().find((e) => e.ev === 'round:end').args[0];
    const ids = roundEnd.results.map((r) => r.id);
    assert(ids[0] === bots[0].socket.id, 'leaderboard winner is the fastest racer');
    assert(ids.includes(bots[3].socket.id) && ids.includes(bots[6].socket.id), 'non-finishers ranked by progress');
    assert(!ids.includes(bots[7].socket.id), 'disconnected racer excluded from results');
    assert(roundEnd.results[0].detail.includes('best lap'), `winner detail has times (${roundEnd.results[0].detail})`);
    const dnf = roundEnd.results.find((r) => r.id === bots[3].socket.id);
    assert(/Lap [1-5]\/5/.test(dnf.detail), `cutter ranked by lap progress (${dnf.detail})`);

    // Series ends and the lobby returns to the hub.
    assert(await waitFor(() => host.seen.has('game:over'), 30000, 200), 'game:over (final standings)');
    assert(await waitFor(() => {
      const ev = [...host.events].reverse().find((e) => e.ev === 'lobby:state');
      return ev && ev.args[0].state === 'lobby';
    }, 30000, 200), 'lobby returns to hub');
  } finally {
    for (const b of bots) {
      if (b.driver) b.driver.stop();
      b.socket.disconnect();
    }
    const stop = await stopServer(server);
    assert(stop.clean, 'server shuts down cleanly on SIGTERM');
  }

  console.log('\nRACING INTEGRATION TEST PASSED - full multiplayer race works end to end.');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('\nRACING INTEGRATION TEST FAILED:', err.message);
    process.exit(1);
  },
);
