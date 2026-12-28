// Integration test for the Grand Prix racing mode: boots the real server and
// drives bot racers through the full multiplayer flow.
// Run: node test/racing-race.js
//
// Covered scenarios (racing spec):
//   - race:start from the lobby (host only, rejected mid-race)
//   - 8 players on the grid, same track, same countdown
//   - cars report state; the server validates laps/positions itself
//   - snapshots carry lap progress (s) for the HUD timing gaps
//   - checkpoint skipping (off-track bypass) does NOT bank laps
//   - driving backwards across the line does NOT bank laps
//   - disconnecting mid-race removes the car; the race continues
//   - five valid laps finish a car; race ends with the finish window
//   - final leaderboard: finishers by time, then progress; round:end fires
//   - car-to-car contact: overtakes trade race:bump impulses (bounded)
// Second race (DNF cutoff):
//   - parked cars (never move after the winner) are retired with DNF
//   - the race ends right after the last finisher instead of the 25 s grace
//   - DNF rows score zero points; the scoreboard returns everyone to the lobby
import { spawn } from 'node:child_process';
import { once } from 'node:events';
// Pin the persistence store to a throwaway tmp file BEFORE the real server
// is spawned below - the spawned child inherits the path through the
// environment, so this test can never write bot wallets/records into the
// developer's real data/state.json.
import '../server/persist.js';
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
 * modes: 'honest' | 'cutter' | 'reverse' | 'park'
 *   - 'cutter' bypasses one checkpoint off-track (never banks that lap)
 *   - 'park' drives until parkAt metres of s, then parks forever (reports
 *     standstill with zero speed - the "not moving at all" player)
 * opts.keepGoing: ignore the 5.5-lap safety stop (the cutter must keep
 * moving so the first race still ends via the finish-grace window).
 */
function startDriver(b, track, mode, speed, parkAt = 0, opts = {}) {
  const L = track.length;
  let s = 0;
  let done = false;
  const interval = setInterval(() => {
    if (done || !b.socket.connected) return;
    if (!opts.keepGoing && s > L * 5.5) return; // hard stop: over five laps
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
      return report((L * 1.05 - 2) % L, 0, speed);
    }
    if (mode === 'park' && s >= parkAt) {
      // parked: same position, zero speed, heartbeat keeps flowing
      return report(parkAt % L, 0, 0);
    }
    s += speed * 0.05;
    report(sr, lateral, speed);
  }, 50);
  function report(sr, lat, vx) {
    const f = track.sampleAt(track.toAbsS(sr));
    const x = f.x + f.nx * lat;
    const z = f.z + f.nz * lat;
    b.socket.emit('race:car', {
      x, y: f.y, z,
      yaw: Math.atan2(f.tz, f.tx),
      vx, vz: 0,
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
    console.error('Server failed to boot:', serverErr);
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

    // Snapshots carry the racing payload with 8 cars, each with its lap
    // progress s (the timing-gap tower input).
    const hasCars = () => {
      const ev = [...host.events].reverse().find((e) => e.ev === 'world:snapshot' && e.args[0]?.g?.cars);
      return ev && ev.args[0].g.cars.length === 8
        && ev.args[0].g.cars.every((c) => Number.isFinite(c.s));
    };
    assert(await waitFor(hasCars, 6000, 80), 'world:snapshot g.cars has 8 cars with lap progress s');

    // Wire finish collection, then start the drivers.
    for (const b of bots) {
      b.socket.on('race:finish', (d) => {
        if (d.id === b.socket.id) {
          b.finishedAt = d.time;
          b.place = d.place;
          b.finishWall = Date.now();
        }
      });
    }
    // speeds: distinct paces so the order is deterministic; the two
    // rule-breakers will not finish.
    const speeds = [78, 74, 70, 66, 62, 58];
    startDriver(bots[0], track, 'honest', speeds[0]); // Alfa - fastest
    startDriver(bots[1], track, 'honest', speeds[1]);
    startDriver(bots[2], track, 'honest', speeds[2]);
    startDriver(bots[3], track, 'cutter', 80, 0, { keepGoing: true }); // Delta skips a checkpoint, keeps moving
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

    // Car-to-car contact: the faster racers overtake the slower ones on the
    // same centreline - the server must trade bounded impulses for it.
    const bumpEvents = host.events.filter((e) => e.ev === 'race:bump');
    assert(bumpEvents.length > 0, `overtakes produce race:bump contacts (got ${bumpEvents.length})`);
    const bp = bumpEvents[0].args[0];
    assert(Math.hypot(bp.jax, bp.jaz) <= 12.01 && Math.hypot(bp.jbx, bp.jbz) <= 12.01,
      'race:bump impulses are capped');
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
    assert(new RegExp('Lap [1-5]/5').test(dnf.detail), `cutter ranked by lap progress (${dnf.detail})`);

    // Series ends and the lobby returns to the hub.
    assert(await waitFor(() => host.seen.has('game:over'), 30000, 200), 'game:over (final standings)');
    assert(await waitFor(() => {
      const ev = [...host.events].reverse().find((e) => e.ev === 'lobby:state');
      return ev && ev.args[0].state === 'lobby';
    }, 30000, 200), 'lobby returns to hub');

    // ------------------------------------------------------------------
    // Second race: the DNF cutoff. Two finishers, one car parked mid-lap
    // and one that never leaves the grid. After the winner is decided the
    // parked cars are retired (a DNF instead of 2nd/3rd places), and the
    // race ends for everyone right after the last finisher - long before
    // the 25 s finish-grace window - returning the lobby with the final
    // scoreboard.
    const mark = host.events.length;
    const seenAfter = (b, ev) => b.events.slice(mark).some((e) => e.ev === ev);
    for (const i of [0, 1, 2, 3]) {
      bots[i].finishedAt = null;
      bots[i].place = null;
      bots[i].finishWall = null;
    }
    // Stop every race-1 driver (the reverse-crosser keeps reporting "moving"
    // forever, which would keep the second race alive past the DNF cutoff).
    for (const b of bots) {
      if (b.driver) b.driver.stop();
    }
    const started2 = await ack(host.socket, 'race:start', {});
    assert(started2.ok, 'second race started after returning to the hub');
    assert(await waitFor(() => host.events.slice(mark).some((e) => e.ev === 'game:state'), 8000, 60), 'race 2: state received');
    assert(await waitFor(() => host.events.slice(mark).some((e) => e.ev === 'game:begin'), 8000, 60), 'race 2: green light');
    // A fresh race draws a fresh circuit (random) - the bots must walk the
    // actual track of THIS race, not the previous one.
    const meta2 = host.events.slice(mark).find((e) => e.ev === 'game:state').args[0].meta;
    const track2 = new TrackMath(getTrackDef(meta2.track));
    startDriver(bots[0], track2, 'honest', 78); // the winner
    startDriver(bots[1], track2, 'honest', 76); // the second finisher
    startDriver(bots[2], track2, 'park', 60, 250); // Charlie parks mid-lap
    startDriver(bots[3], track2, 'park', 60, 0); // Delta never leaves the grid

    assert(await waitFor(() => bots[0].finishedAt != null, 90000, 200), 'race 2: winner finishes');
    assert(await waitFor(() => bots[1].finishedAt != null, 30000, 200), 'race 2: second car finishes');
    assert(await waitFor(() => seenAfter(bots[2], 'race:dnf') && seenAfter(bots[3], 'race:dnf'), 15000, 100),
      'race 2: the parked cars are retired (race:dnf)');
    assert(await waitFor(() => host.events.slice(mark).some((e) => e.ev === 'round:end'), 25000, 200),
      'race 2: round:end fires from the DNF cutoff');
    const endWall = Date.now();
    assert(endWall - bots[0].finishWall < 20000,
      `race 2 ended soon after the winner (${((endWall - bots[0].finishWall) / 1000).toFixed(1)} s), not the 25 s grace`);
    const roundEnd2 = host.events.slice(mark).reverse().find((e) => e.ev === 'round:end').args[0];
    const row = (b) => roundEnd2.results.find((x) => x.id === b.socket.id);
    assert(row(bots[0]).pts === 5, 'race 2: winner scores the full 5 points');
    assert(row(bots[1]).pts === 3, 'race 2: second finisher scores 3');
    for (const b of [bots[2], bots[3]]) {
      assert(row(b).dnf === true && row(b).detail === 'DNF',
        `race 2: ${b.name} retired as DNF instead of a place (${row(b).detail})`);
      assert(row(b).pts === 0, `race 2: ${b.name} DNF scores zero points`);
    }
    assert(await waitFor(() => host.events.slice(mark).some((e) => e.ev === 'game:over'), 30000, 200), 'race 2: final standings');
    assert(await waitFor(() => {
      const ev = host.events.slice(mark).reverse().find((e) => e.ev === 'lobby:state');
      return ev && ev.args[0].state === 'lobby';
    }, 30000, 200), 'race 2: lobby returns to the hub with the final scoreboard');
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
