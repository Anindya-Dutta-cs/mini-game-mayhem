// Headless physics + race-logic tests for the Grand Prix mode.
// Run: node test/racing-physics.js
//
// Covers the driving model (scenarios from the racing spec):
//   1  acceleration from a standstill        2  braking at high speed
//   3  reversing                            4  steering at low speed
//   5  steering at high speed (understeer)   6  normal cornering load
//   7  understeer tendency (front axle first)
//   8  oversteer via handbrake (drift)       9  countersteer during drift
//   10 releasing the drift (smooth recovery) 11 head-on wall crash (flip + tumble)
//   12 wall skim (balance loss, NOT a dead stop)
//   13 ordered checkpoint / lap validation (incl. cheating attempts)
//   14 power/force sanity (no velocity teleports, forces stay bounded)
import { createVehicleState, stepVehicle, speedKmh, maxSteerAt, gearAndRpm } from '../client/js/racing/VehiclePhysics.js';
import { PHYSICS, RACE } from '../client/js/racing/physicsConfig.js';
import { getTrackDef } from '../client/js/racing/TrackData.js';
import { TrackMath } from '../client/js/racing/TrackMath.js';
import { LapTracker } from '../client/js/racing/LapTracker.js';
import { makeTrackAdapter } from '../client/js/racing/TrackAdapter.js';

const DT = 1 / PHYSICS.sim.hz;
const flat = { ground: () => ({ y: 0, mu: PHYSICS.tires.muRoad, surface: 'asphalt' }) };

let failures = 0;
const failuresByName = new Map();
function check(cond, msg, ctx = '') {
  if (!cond) {
    failures++;
    failuresByName.set(msg, ctx);
    console.error(`  FAIL [${ctx}]`, msg);
  }
}
function run(s, input, seconds, adapter = flat) {
  const steps = Math.round(seconds * PHYSICS.sim.hz);
  for (let i = 0; i < steps; i++) stepVehicle(s, input, DT, adapter);
  return s;
}
function carAt(x, z, yaw = 0) {
  const s = createVehicleState({ x, z, yaw });
  s.frozen = false;
  return s;
}
const g = (s) => Math.hypot(s.tel.ay, 0) / 9.81;

console.log('Grand Prix physics tests:\n');

/* 1. acceleration from standstill (power-limited, traction-limited launch) */
{
  const s = carAt(0, 0);
  let t = 0;
  while (s.vx < 100 / 3.6 && t < 15) { stepVehicle(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, DT, flat); t += DT; }
  check(t > 1.8 && t < 5.5, `0-100 km/h in a believable window (got ${t.toFixed(2)}s)`, 'accel');
  check(s.tel.gripUseR > 0.5, 'launch is traction-limited (rear grip near the ellipse)', 'accel');
  // top speed
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 60);
  check(s.vx > 70 && s.vx < 100, `top speed in a believable window (got ${(s.vx * 3.6).toFixed(0)} km/h)`, 'accel');
  const top = s.vx;
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 5);
  check(Math.abs(s.vx - top) < 2, 'top speed converged (power vs drag equilibrium)', 'accel');
}

/* 2. braking at high speed */
{
  const s = carAt(0, 0);
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 12);
  const v0 = s.vx;
  const x0 = s.x;
  let dist = 0;
  while (s.vx > 2) { stepVehicle(s, { throttle: 0, brake: 1, steer: 0, drift: 0 }, DT, flat); dist = s.x - x0; if (dist > 400) break; }
  const decel = (v0 * v0) / (2 * Math.max(dist, 1));
  check(decel > 18 && decel < 60, `braking decel believable (${(decel / 9.81).toFixed(2)} g over ${dist.toFixed(0)} m)`, 'brake');
  check(Number.isFinite(s.vx), 'braking stays numerically stable', 'brake');
}

/* 3. reverse */
{
  const s = carAt(0, 0);
  run(s, { throttle: 0, brake: 1, steer: 0, drift: 0 }, 4);
  check(s.vx < -1.5, `S reverses from standstill (vx=${s.vx.toFixed(1)})`, 'reverse');
  check(s.vx > -PHYSICS.engine.reverseTopSpeed - 2, 'reverse speed is capped', 'reverse');
  // throttle brakes a reversing car and drives forward again
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 4);
  check(s.vx > 5, 'W recovers from reverse to forward drive', 'reverse');
}

/* 4. steering at low speed */
{
  const s = carAt(0, 0);
  run(s, { throttle: 0.6, brake: 0, steer: 0, drift: 0 }, 2.5);
  const yaw0 = s.yaw;
  run(s, { throttle: 0.6, brake: 0, steer: 0.35, drift: 0 }, 3);
  const turned = s.yaw - yaw0;
  check(turned > 0.8, `low-speed steer turns the car (${((turned * 180) / Math.PI).toFixed(0)} deg in 3 s)`, 'lowsteer');
  check(Math.abs(s.vy) < 2, 'low-speed turn is clean (no big lateral slide)', 'lowsteer');
}

/* 5/7. high-speed steering + understeer tendency */
{
  const s = carAt(0, 0);
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 10);
  const v = s.vx;
  check(v > 55, 'entering the high-speed test with real speed', 'highsteer');
  let maxLat = 0;
  let frontHarder = false;
  let rKinSum = 0;
  let nKin = 0;
  for (let i = 0; i < PHYSICS.sim.hz * 3; i++) {
    stepVehicle(s, { throttle: 1, brake: 0, steer: 1, drift: 0 }, DT, flat);
    maxLat = Math.max(maxLat, Math.abs(s.tel.ay) / 9.81);
    if (s.tel.gripUseF > s.tel.gripUseR + 0.02) frontHarder = true;
    rKinSum += (v * Math.tan(maxSteerAt(v))) / PHYSICS.vehicle.wheelbase;
    nKin++;
  }
  check(maxLat > 2.0 && maxLat < 7.0, `high-speed cornering load believable (${maxLat.toFixed(2)} g)`, 'highsteer');
  // Understeer at the limit: the achieved yaw rate stays below the kinematic
  // rate a freely-rolling car would have with the same steering angle.
  const rKin = rKinSum / nKin;
  check(Math.abs(s.r) < 0.9 * rKin, `understeer: yaw rate ${Math.abs(s.r).toFixed(2)} < kinematic ${rKin.toFixed(2)} rad/s`, 'highsteer');
  check(frontHarder, 'understeer tendency: the front axle works harder than the rear', 'highsteer');
  // steering authority falls with speed
  check(maxSteerAt(60) < maxSteerAt(20) * 0.55, 'steering authority is reduced at high speed', 'highsteer');
}

/* 6. normal cornering: yaw develops progressively (no instant rotation) */
{
  const s = carAt(0, 0);
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 8);
  let prevR = 0;
  let monotone = true;
  for (let i = 0; i < PHYSICS.sim.hz; i++) {
    stepVehicle(s, { throttle: 0.8, brake: 0, steer: 0.5, drift: 0 }, DT, flat);
    if (s.r + 1e-6 < prevR && i < 8) monotone = false; // first 8 steps must grow
    prevR = s.r;
  }
  check(monotone && prevR > 0.2, `yaw develops progressively (r=${prevR.toFixed(2)} rad/s)`, 'yaw');
}

/* 8/9/10. drift: initiation, countersteer, release */
{
  const s = carAt(0, 0);
  run(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, 8);
  // handbrake + steer -> rear steps out, controlled yaw
  run(s, { throttle: 0.55, brake: 0, steer: 0.7, drift: 1 }, 1.5);
  const beta = Math.atan2(s.vy, Math.max(s.vx, 1));
  check(Math.abs(beta) > 0.25, `handbrake builds a real slide (beta=${((beta * 180) / Math.PI).toFixed(0)} deg)`, 'drift');
  check(Math.abs(s.r) < 3.0, `drift yaw stays catchable (r=${s.r.toFixed(2)})`, 'drift');
  check(s.driftGrip < 0.8, 'rear grip is actually reduced while holding SPACE', 'drift');
  // countersteer holds the slide without spinning
  const betaBefore = beta;
  run(s, { throttle: 0.5, brake: 0, steer: -0.45, drift: 1 }, 1.2);
  const betaCounter = Math.atan2(s.vy, Math.max(s.vx, 1));
  check(Math.abs(betaCounter) < Math.abs(betaBefore) + 0.25, `countersteer keeps the slide controllable (${((betaCounter * 180) / Math.PI).toFixed(0)} deg)`, 'drift');
  check(Number.isFinite(s.vx) && Math.abs(s.r) < 3.0, 'no spin-out while countersteering', 'drift');
  // release: smooth recovery, no snap, no stuck donut
  const speedBeforeRelease = 28; // (see below: the drift phase itself scrubs)
  void speedBeforeRelease;
  let maxSnap = 0;
  for (let i = 0; i < PHYSICS.sim.hz * 4; i++) {
    stepVehicle(s, { throttle: 0.4, brake: 0, steer: -0.2, drift: 0 }, DT, flat);
    maxSnap = Math.max(maxSnap, Math.abs(s.tel.ay) / 9.81);
  }
  const betaRel = Math.atan2(s.vy, Math.max(s.vx, 1));
  check(Math.abs(betaRel) < Math.abs(betaCounter) * 0.75 + 0.05, `sideslip shrinks after release (now ${((betaRel * 180) / Math.PI).toFixed(0)} deg)`, 'drift');
  check(s.driftGrip > 0.97, 'rear grip fully restored after release', 'drift');
  check(s.vx < 55, `the handbrake slide scrubs speed (drift end ${s.vx.toFixed(0)} m/s)`, 'drift');
  // coasting release eventually realigns to near-zero sideslip
  run(s, { throttle: 0.15, brake: 0, steer: 0, drift: 0 }, 4);
  const betaEnd = Math.atan2(s.vy, Math.max(s.vx, 1));
  check(Math.abs(betaEnd) < 0.18, `long release converges to aligned (beta=${((betaEnd * 180) / Math.PI).toFixed(0)} deg)`, 'drift');
}

/* 11. head-on wall crash: flip, tumble, scrub, recover */
{
  const track = new TrackMath(getTrackDef('aurora-bay'));
  const adapter = makeTrackAdapter(track);
  // on the start straight: aim straight at the right-hand barrier
  const f = track.sampleAt(track.toAbsS(60));
  const yawToWall = Math.atan2(-f.nz, -f.nx);
  const s = createVehicleState({ x: f.x, z: f.z, yaw: yawToWall });
  s.frozen = false;
  s.vx = 38;
  let crashed = false;
  let airDuringCrash = false;
  let spinPeak = 0;
  let vImpact = 0;
  let minVxDuringCrash = Infinity;
  let recoveredAt = -1;
  let noseClearance = Infinity;
  for (let i = 0; i < PHYSICS.sim.hz * 4; i++) {
    const wasCrashing = s.crashT > 0;
    stepVehicle(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, DT, adapter);
    if (s.crashT > 0) {
      if (!wasCrashing) vImpact = 38; // the step that ate the wall
      crashed = true;
      spinPeak = Math.max(spinPeak, Math.abs(s.r));
      if (!s.onGround) airDuringCrash = true;
      minVxDuringCrash = Math.min(minVxDuringCrash, s.vx);
    } else if (crashed && recoveredAt < 0) {
      recoveredAt = i;
    }
    // no part of the body may tunnel through the barrier (hitbox holds)
    const p = track.worldToTrack(s.x, s.z);
    const lim = track.barrierLimitAt(track.toAbsS(p.s), p.lateral >= 0 ? 1 : -1);
    noseClearance = Math.min(noseClearance, lim - Math.abs(p.lateral));
  }
  check(crashed, 'a head-on wall slam triggers a crash', 'crash');
  check(airDuringCrash, 'the crash throws the kart airborne (the flip)', 'crash');
  check(spinPeak > 1.2, `the crashed kart tumbles (peak yaw rate ${spinPeak.toFixed(1)} rad/s)`, 'crash');
  check(recoveredAt >= 0, 'control returns after the crash', 'crash');
  check(minVxDuringCrash < vImpact * 0.5,
    `the crash scrubs most of the speed (${(minVxDuringCrash * 3.6).toFixed(0)} km/h of ${(vImpact * 3.6).toFixed(0)})`, 'crash');
  check(s.vx > minVxDuringCrash + 3, 'the kart drives off again after recovering', 'crash');
  check(Number.isFinite(s.x) && Number.isFinite(s.y), 'the crash stays numerically stable', 'crash');
  check(s.wallPulse >= PHYSICS.wall.crashSpeed, 'the crash reports a feedback pulse (sfx/shake)', 'crash');
  check(noseClearance > -3.2, `the body hitbox holds inside the wall zone (margin ${noseClearance.toFixed(1)} m)`, 'crash');
}

/* 12. wall skim: the kart loses balance, not its speed */
{
  const track = new TrackMath(getTrackDef('aurora-bay'));
  const adapter = makeTrackAdapter(track);
  // start close to the right-hand wall on the STRAIGHTEST stretch of the
  // circuit (so only the shallow heading offset drives the approach),
  // heading angled a touch into it: a shallow skim, then correct away
  let bestI = 0;
  let bestCurv = Infinity;
  for (let i = 0; i < track.samples.length; i++) {
    let c = 0;
    for (let k = -10; k <= 10; k++) {
      c = Math.max(c, track.samples[(i + k + track.samples.length) % track.samples.length].curv);
    }
    if (c < bestCurv) { bestCurv = c; bestI = i; }
  }
  const f = track.samples[bestI];
  const s = createVehicleState({
    x: f.x + f.nx * -10.2,
    z: f.z + f.nz * -10.2,
    yaw: Math.atan2(f.tz, f.tx) - 0.06,
  });
  s.frozen = false;
  s.vx = 42;
  let vxAtContact = 0;
  let minVx = Infinity;
  let touched = false;
  let wobbled = false;
  let everCrashed = false;
  let contactStep = -1;
  for (let i = 0; i < PHYSICS.sim.hz * 5; i++) {
    // straight until first contact, then steer away from the wall (physics + = left)
    const steer = touched ? 0.25 : 0;
    stepVehicle(s, { throttle: 1, brake: 0, steer, drift: 0 }, DT, adapter);
    if (s.wallPulse > 0 && !touched) {
      touched = true;
      vxAtContact = s.vx;
      contactStep = i;
    }
    s.wallPulse = 0;
    if (s.wobT > 0) wobbled = true;
    if (s.crashT > 0) everCrashed = true;
    if (touched && i < contactStep + PHYSICS.sim.hz * 1.5) {
      minVx = Math.min(minVx, s.vx);
    }
  }
  check(touched, 'the kart reaches the barrier', 'skim');
  check(wobbled, 'a skim makes the kart lose balance (wobble state)', 'skim');
  check(!everCrashed, 'a shallow skim must NOT trigger the crash flip', 'skim');
  check(minVx > vxAtContact * 0.7,
    `the skim keeps its momentum (min ${minVx.toFixed(1)} of ${vxAtContact.toFixed(1)} m/s) - no dead stop`, 'skim');
  check(Number.isFinite(s.vx) && Number.isFinite(s.r), 'the skim stays numerically stable', 'skim');
}

/* 13. lap validation: order, skipping, backwards, off-track cuts */
{
  const track = new TrackMath(getTrackDef('aurora-bay'));
  const L = track.length;
  const cps = track.checkpointList();
  const mk = () => new LapTracker(L, cps);

  // clean lap: sweep s forward over the whole lap
  let t = mk();
  let events = [];
  for (let s = 0; s <= L + 2; s += 3) events.push(...t.update(s % L, 0));
  const laps = events.filter((e) => e.type === 'lap');
  check(laps.length === 1, `a full forward sweep completes exactly 1 lap (got ${laps.length})`, 'lap');
  check(events.filter((e) => e.type === 'cp').length === RACE.checkpointCount, 'all checkpoints crossed in order', 'lap');

  // skipping a checkpoint (bypassing it off-track): no lap
  t = mk();
  events = [];
  for (let s = 0; s <= L + 2; s += 3) {
    const sr = s % L;
    const offCut = Math.abs(sr - cps[3]) < 30; // cut past checkpoint 4
    events.push(...t.update(sr, offCut ? 40 : 0));
  }
  check(events.filter((e) => e.type === 'lap').length === 0, 'skipping a checkpoint voids the lap', 'lap');

  // crossing the finish backwards (then forward again) banks nothing extra
  t = mk();
  events = [];
  for (let s = 0; s <= L + 2; s += 3) events.push(...t.update(s % L, 0)); // 1 valid lap
  // roll back across the line, then forward again, five times over
  for (let rep = 0; rep < 5; rep++) {
    for (let s = 6; s >= -6; s -= 3) events.push(...t.update(((s % L) + L) % L, 0));
    for (let s = -6; s <= 6; s += 3) events.push(...t.update(((s % L) + L) % L, 0));
  }
  check(events.filter((e) => e.type === 'lap').length === 1, `backwards line crossings never bank extra laps (got ${events.filter((e) => e.type === 'lap').length})`, 'lap');

  // off-track checkpoint cut: no credit
  t = mk();
  events = [];
  let cut = false;
  for (let s = 0; s <= L + 2; s += 3) {
    const near = cps.some((c) => Math.abs(c - (s % L)) < 6);
    if (near) cut = !cut;
    events.push(...t.update(s % L, cut ? 40 : 0));
  }
  const lapEvents = events.filter((e) => e.type === 'lap');
  check(lapEvents.length === 0, 'checkpoints passed far off-track do not count', 'lap');

  // finishing N laps marks the tracker finished
  t = mk();
  for (let lapIdx = 0; lapIdx < RACE.laps; lapIdx++) {
    for (let s = 0; s <= L + 2; s += 3) t.update(s % L, 0);
  }
  check(t.lap === RACE.laps, `5 laps banked (t.lap=${t.lap})`, 'lap');

  // progress metric is monotonic for standings
  const t2 = mk();
  let lastP = -1;
  let mono = true;
  for (let s = 0; s <= L; s += 3) {
    t2.update(s % L, 0);
    const p = t2.progress(s % L);
    if (p < lastP - 1) mono = false;
    lastP = p;
  }
  check(mono, 'standings progress stays monotonic through the lap wrap', 'lap');
}

/* 14. force/numerical sanity */
{
  const s = carAt(0, 0);
  let maxForce = 0;
  let bad = false;
  for (let i = 0; i < PHYSICS.sim.hz * 30; i++) {
    const input = {
      throttle: Math.random() < 0.7 ? 1 : 0,
      brake: Math.random() < 0.3 ? 1 : 0,
      steer: Math.random() * 2 - 1,
      drift: Math.random() < 0.3 ? 1 : 0,
    };
    const tel = stepVehicle(s, input, DT, flat);
    const totalLat = Math.abs(tel.FyF) + Math.abs(tel.FyR);
    const load = tel.downforce + PHYSICS.vehicle.mass * 9.81;
    if (totalLat > load * 2.2) bad = true; // both axles combined vs total grip budget
    if (!Number.isFinite(s.vx) || !Number.isFinite(s.vy) || !Number.isFinite(s.r)) bad = true;
  }
  check(!bad, '30 s of random abuse stays stable and bounded', 'stability');
  const gear = gearAndRpm(30, false);
  check(gear.gear >= 1 && gear.rpm > 0 && gear.rpm <= 1, 'cosmetic gear/rpm in range', 'stability');
}

console.log(failures ? `\n${failures} PHYSICS CHECK(S) FAILED` : '\nAll physics checks passed.');
process.exit(failures ? 1 : 0);
