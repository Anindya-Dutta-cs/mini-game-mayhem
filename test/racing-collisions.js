// Unit tests for the Grand Prix server race logic that was added with the
// car-to-car contact and the DNF cutoff:
//   1. oriented-box overlap -> race:bump with bounded, separating impulses
//   2. per-pair cooldown (no event spam while still overlapped)
//   3. distant cars never bump
//   4. a stationary pile still trades the separation push
//   5. DNF watch: after the winner, a never-moved car is retired; the race
//      ends once everyone is finished or DNF; results carry DNF + ordering
//   6. a car that keeps moving is never retired
//   7. VehicleController.applyBump: world->body conversion + the cap
// Run: node test/racing-collisions.js
import { RacingServer } from '../server/racing/RacingServer.js';
import { VehicleController } from '../client/js/racing/VehicleController.js';
import { PHYSICS, RACE } from '../client/js/racing/physicsConfig.js';
import { trackIds } from '../client/js/racing/TrackData.js';

const BUMP = PHYSICS.bump;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
function check(cond, msg) {
  if (!cond) {
    failures++;
    console.error('  FAIL:', msg);
  } else {
    console.log('  ok  ', msg);
  }
}

function stubIo() {
  const events = [];
  return {
    events,
    to() { return { emit: (ev, d) => events.push({ ev, d }) }; },
  };
}

function makeRace(players) {
  const io = stubIo();
  const race = new RacingServer({
    lobbyId: 'test-lobby',
    io,
    players,
    trackId: trackIds()[0],
    duration: 420,
  });
  race.start();
  return { race, io };
}

/** Feed one accepted car-state report (respects the real rate limit). */
async function report(race, id, x, z, yaw, vx = 0, vz = 0) {
  race.onCarState(id, { x, y: 0, z, yaw, vx, vz, dr: 0, ai: 0 });
  await wait(26); // > REPORT_MIN_MS (1000/45 ~ 22 ms)
}

console.log('Grand Prix car-to-car contact tests:\n');

/* 1-4. the server collision resolver */
{
  const { race, io } = makeRace([
    { id: 'A', name: 'Alpha', colorIndex: 0 },
    { id: 'B', name: 'Bravo', colorIndex: 1 },
    { id: 'C', name: 'Charlie', colorIndex: 2 },
  ]);
  const A = race.cars.get('A');
  const B = race.cars.get('B');
  const C = race.cars.get('C');

  // --- 1. nose-to-tail overlap: A behind, B ahead on the same heading.
  // A's forward axis is the contact normal, so impulses must separate them.
  A.x = 0; A.z = 0; A.yaw = 0; A.vx = 0; A.vz = 0;
  B.x = 3.5; B.z = 0; B.yaw = 0; B.vx = 0; B.vz = 0;
  race.update(0.05);
  const bumps = io.events.filter((e) => e.ev === 'race:bump');
  check(bumps.length === 1, `one race:bump emitted for the overlap (got ${bumps.length})`);
  const payload = bumps[0].d;
  check(!!payload && (payload.a === 'A' || payload.b === 'A') && (payload.a === 'B' || payload.b === 'B'),
    'payload identifies the pair (a, b)');
  // A behind B along +X: A pushed -X, B pushed +X (separation)
  check(payload.jax < 0 && payload.jbx > 0 && Math.abs(payload.jax) < 0.01 + Math.abs(payload.jbx),
    `impulses separate the pair (ja=${payload.jax}, jb=${payload.jbx})`);
  const mag = Math.hypot(payload.jax, payload.jaz);
  check(mag >= BUMP.sepPush - 0.01 && mag <= BUMP.impulseCap,
    `stationary pile gets the separation push, capped (|j|=${mag.toFixed(2)})`);

  // --- 2. pair cooldown: still overlapped, no second event next ticks
  race.update(0.05);
  race.update(0.05);
  check(io.events.filter((e) => e.ev === 'race:bump').length === 1,
    'per-pair cooldown suppresses repeat events while overlapped');

  // --- 3. distant car C never bumps anyone
  C.x = 400; C.z = 400; C.yaw = 0;
  race.update(0.05);
  check(io.events.filter((e) => e.ev === 'race:bump').length === 1,
    'a distant car produces no contact');

  // --- 4. closing-speed impulse: A drives into B's tail, bounded by the cap
  io.events.length = 0;
  // separate the pair (away from C at 400,400) and run out the cooldown
  B.x = -400; B.z = -400;
  for (let i = 0; i < 12; i++) race.update(0.05);
  check(io.events.length === 0, 'no contact while separated');
  // nose-into-tail slam: A (behind) at 60 m/s into B's stationary tail
  A.x = 0; A.z = 0; A.yaw = 0; A.vx = 60; A.vz = 0;
  B.x = 3.5; B.z = 0; B.yaw = 0; B.vx = 0; B.vz = 0;
  race.update(0.05);
  const hit = io.events.find((e) => e.ev === 'race:bump');
  check(!!hit, 'closing-speed contact emits a bump');
  if (hit) {
    const q = hit.d;
    const magA = Math.hypot(q.jax, q.jaz);
    const magB = Math.hypot(q.jbx, q.jbz);
    check(magA <= BUMP.impulseCap + 0.01 && magB <= BUMP.impulseCap + 0.01,
      `impulse magnitude capped (A ${magA.toFixed(2)}, B ${magB.toFixed(2)} <= ${BUMP.impulseCap})`);
    check(q.sev > 10, `severity reports the closing speed (sev=${q.sev})`);
    // the striker A is pushed back off the contact normal, B punted forward
    check(q.jax < 0 && q.jbx > 0, 'impulses oppose the closing direction');
  }
}

console.log('\nGrand Prix DNF cutoff tests:\n');

/* 5-6. the DNF watch */
{
  const { race, io } = makeRace([
    { id: 'W', name: 'Winner', colorIndex: 0 },
    { id: 'P', name: 'Parked', colorIndex: 1 },
    { id: 'M', name: 'Mover', colorIndex: 2 },
  ]);
  const W = race.cars.get('W');
  const P = race.cars.get('P');
  const M = race.cars.get('M');

  // The winner crosses the line (white-box: full-lap path is covered by the
  // integration test; here we pin the race state directly).
  W.finished = true;
  W.finishTime = race.raceClock;
  race._firstFinishTime = race.raceClock;

  // Parked reports a standstill once (a heartbeat), then goes silent-ish:
  // keeps reporting the SAME position with zero speed - "not moving at all".
  await report(race, 'P', P.x, P.z, P.yaw, 0, 0);
  // Mover keeps moving a little every report.
  let mx = M.x;
  await report(race, 'M', mx, M.z, M.yaw, 8, 0);
  mx += 0.6;

  // Advance the race clock past winner + settle + stationary window.
  for (let i = 0; i < 40; i++) {
    race.update(0.25);
    if (i % 4 === 0) await report(race, 'M', mx, M.z, M.yaw, 8, 0); // still driving
    mx += 0.15;
  }

  check(P.dnf === true, 'the car that never moved is retired (DNF)');
  check(M.dnf !== true, 'a car that keeps moving is never retired');
  const dnfEv = io.events.find((e) => e.ev === 'race:dnf');
  check(!!dnfEv && dnfEv.d.id === 'P', 'race:dnf broadcast for the retired car');
  check(race.isOver() === false, 'while a car is still driving, the race is not over');
  const results = race.getResults();
  const order = results.map((r) => r.id);
  check(order[0] === 'W' && order[1] === 'M' && order[2] === 'P',
    `results order: finisher, then racer-by-progress, then DNF (${order.join(' > ')})`);
  check(results[0].id === 'W' && results[0].dnf === false, 'the winner leads the results');
  const parkedRow = results.find((r) => r.id === 'P');
  check(parkedRow.dnf === true && parkedRow.detail === 'DNF', `parked car row is DNF (${parkedRow.detail})`);
  check(results.indexOf(parkedRow) === results.length - 1, 'DNF rows rank below every active car');

  // A car that parks but BEFORE the winner is decided, then keeps not moving
  // only after the flag: movement stamps keep it alive until it truly stops.
  const { race: race2, io: io2 } = makeRace([
    { id: 'X', name: 'Xavier', colorIndex: 0 },
    { id: 'Y', name: 'Yanic', colorIndex: 1 },
  ]);
  const X = race2.cars.get('X');
  const Y = race2.cars.get('Y');
  // Y drives for a while, then parks at t = 3 s; X (the winner) at t = 4 s.
  let yy = Y.z;
  for (let i = 0; i < 12; i++) {
    race2.update(0.25);
    yy += 0.8;
    await report(race2, 'Y', Y.x, yy, Y.yaw, 3, 0); // moving reports
  }
  // Y stops (reports standstill from now on)
  const yStop = yy;
  X.finished = true;
  X.finishTime = race2.raceClock;
  race2._firstFinishTime = race2.raceClock;
  // t=4..9: still inside the winner settle (1.5 s) + 5 s stationary window
  for (let i = 0; i < 8; i++) {
    race2.update(0.25);
    await report(race2, 'Y', Y.x, yStop, Y.yaw, 0, 0); // heartbeat, no movement
  }
  check(Y.dnf !== true, `no DNF before winner+settle+stationary (${race2.raceClock.toFixed(1)} s)`);
  // t=5..9: past the window -> retired, and the race is OVER (everyone
  // finished or DNF) -> the lobby returns with the final scoreboard
  for (let i = 0; i < 16; i++) {
    race2.update(0.25);
    await report(race2, 'Y', Y.x, yStop, Y.yaw, 0, 0);
  }
  check(Y.dnf === true, 'DNF once the standstill window passes the winner');
  check(io2.events.some((e) => e.ev === 'race:dnf'), 'race:dnf fired for Y');
  check(race2.isOver() === true, 'the race ends once everyone is finished or DNF');
  const res2 = race2.getResults();
  check(res2[0].id === 'X' && res2[1].id === 'Y' && res2[1].dnf === true,
    'final scoreboard: finisher first, DNF last');
}

console.log('\nVehicleController.applyBump tests:\n');

/* 7. the client impulse application */
{
  const flat = { ground: () => ({ y: 0, mu: 1, surface: 'asphalt' }) };
  const mk = (yaw) => new VehicleController(flat, { x: 0, z: 0, yaw });

  const a = mk(0); // facing +X
  a.applyBump(5, 0, 0);
  check(Math.abs(a.state.vx - 5) < 1e-9 && Math.abs(a.state.vy) < 1e-9,
    `world +X at yaw 0 -> pure forward velocity (vx=${a.state.vx}, vy=${a.state.vy})`);

  const b = mk(Math.PI / 2); // facing +Z
  b.applyBump(0, 5, 0);
  check(Math.abs(b.state.vx - 5) < 1e-9 && Math.abs(b.state.vy) < 1e-9,
    `world +Z at yaw pi/2 -> pure forward velocity (vx=${b.state.vx})`);
  b.applyBump(5, 0, 0);
  check(Math.abs(b.state.vy + 5) < 1e-9,
    `world +X at yaw pi/2 -> pure lateral (left) velocity (vy=${b.state.vy})`);

  const c = mk(0);
  c.applyBump(40, 30, 0);
  const mag = Math.hypot(c.state.vx, c.state.vy);
  check(mag <= BUMP.impulseCap + 1e-9,
    `impulse capped at ${BUMP.impulseCap} m/s (got ${mag.toFixed(2)})`);

  const d = mk(0);
  d.state.crashT = 0;
  d.applyBump(0, -4, 9); // a real shove with severity
  check(d.state.wobT > 0, 'a hard shove sets the balance wobble (no full crash)');
  check(d.state.crashT <= 0, 'a shove never triggers the crash tumble');

  const e = mk(0);
  e.applyBump(0, 0, 0);
  check(Math.abs(e.state.vx) < 1e-9, 'a zero impulse is a no-op');
}

console.log(`\n${failures ? `${failures} CHECK(S) FAILED` : 'ALL COLLISION/DNF CHECKS PASSED'}`);
process.exit(failures ? 1 : 0);
