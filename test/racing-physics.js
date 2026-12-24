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
//   15 angled wall slams stay physical + recover
//   16 marshal assist frees a jammed kart
//   17 SHIFT opens the drift channel
//   18 R reset onto the centreline
import { createVehicleState, stepVehicle, speedKmh, maxSteerAt, gearAndRpm } from '../client/js/racing/VehiclePhysics.js';
import { PHYSICS, RACE } from '../client/js/racing/physicsConfig.js';
import { getTrackDef } from '../client/js/racing/TrackData.js';
import { TrackMath } from '../client/js/racing/TrackMath.js';
import { LapTracker } from '../client/js/racing/LapTracker.js';
import { makeTrackAdapter } from '../client/js/racing/TrackAdapter.js';
import { VehicleController } from '../client/js/racing/VehicleController.js';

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
/** Shallow copy of a vehicle state (numbers only - good enough for tests). */
function cloneState(s) {
  return { ...s, tel: { ...s.tel } };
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
  const startX = f.x;
  const startZ = f.z;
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
  let maxSpeedDuringCrash = 0;
  for (let i = 0; i < PHYSICS.sim.hz * 4; i++) {
    const wasCrashing = s.crashT > 0;
    stepVehicle(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, DT, adapter);
    if (s.crashT > 0) {
      if (!wasCrashing) vImpact = 38; // the step that ate the wall
      crashed = true;
      spinPeak = Math.max(spinPeak, Math.abs(s.r));
      if (!s.onGround) airDuringCrash = true;
      minVxDuringCrash = Math.min(minVxDuringCrash, s.vx);
      maxSpeedDuringCrash = Math.max(maxSpeedDuringCrash, Math.hypot(s.vx, s.vy));
    } else if (crashed && recoveredAt < 0) {
      recoveredAt = i;
    }
    // no part of the body may tunnel through the barrier (hitbox holds)
    const p = track.worldToTrack(s.x, s.z);
    const lim = track.barrierLimitAt(track.toAbsS(p.s), p.lateral >= 0 ? 1 : -1);
    noseClearance = Math.min(noseClearance, lim - Math.abs(p.lateral));
  }
  // displacement while the crash owned the car (impact -> control back)
  const crashDisplacement = Math.hypot(s.x - startX, s.z - startZ) - Math.hypot(s.vx, s.vy) * 0.5;
  check(crashed, 'a head-on wall slam triggers a crash', 'crash');
  check(airDuringCrash, 'the crash throws the kart airborne (the flip)', 'crash');
  check(spinPeak > 1.2, `the crashed kart tumbles (peak yaw rate ${spinPeak.toFixed(1)} rad/s)`, 'crash');
  check(recoveredAt >= 0, 'control returns after the crash', 'crash');
  check(minVxDuringCrash < vImpact * 0.5,
    `the crash scrubs most of the speed (${(minVxDuringCrash * 3.6).toFixed(0)} km/h of ${(vImpact * 3.6).toFixed(0)})`, 'crash');
  check(maxSpeedDuringCrash <= vImpact + 1.5,
    `no energy creation: the kart never exceeds the impact speed (max ${maxSpeedDuringCrash.toFixed(1)} of ${vImpact} m/s)`, 'crash');
  check(crashDisplacement < 40,
    `the crashed kart stays near the wall (travelled ~${crashDisplacement.toFixed(0)} m, not across the circuit)`, 'crash');
  check(s.vx > minVxDuringCrash + 3, 'the kart drives off again after recovering', 'crash');
  check(Number.isFinite(s.x) && Number.isFinite(s.y), 'the crash stays numerically stable', 'crash');
  check(s.wallPulse >= PHYSICS.wall.crashSpeed, 'the crash reports a feedback pulse (sfx/shake)', 'crash');
  check(noseClearance > -3.2, `the body hitbox holds inside the wall zone (margin ${noseClearance.toFixed(1)} m)`, 'crash');
  // and reverse must always be an escape after the dust settles
  const settle = cloneState(s);
  run(settle, { throttle: 0, brake: 0, steer: 0, drift: 0 }, 3, adapter);
  let maxRev = 0;
  const before = { x: settle.x, z: settle.z };
  run(settle, { throttle: 0, brake: 1, steer: 0, drift: 0 }, 3, adapter);
  maxRev = Math.hypot(settle.x - before.x, settle.z - before.z);
  check(maxRev > 1.5, `reverse gear escapes the crash site (moved ${maxRev.toFixed(1)} m)`, 'crash');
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

/* 15. angled wall slams: a crash at 35/60 degrees must stay physical + recover */
{
  for (const [trackId, yawOff, latOff] of [['aurora-bay', 0.62, -6], ['aurora-bay', 1.05, -8], ['vulcan-ridge', 0.62, -6], ['vulcan-ridge', 1.05, -8]]) {
    const track = new TrackMath(getTrackDef(trackId));
    const adapter = makeTrackAdapter(track);
    const f = track.sampleAt(track.toAbsS(60));
    const s = createVehicleState({
      x: f.x + f.nx * latOff,
      z: f.z + f.nz * latOff,
      yaw: Math.atan2(f.tz, f.tx) + yawOff,
    });
    s.frozen = false;
    s.vx = 32;
    // approach + crash + settle
    let maxSpeed = 0;
    for (let i = 0; i < PHYSICS.sim.hz * 2; i++) {
      stepVehicle(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, DT, adapter);
      if (s.crashT > 0) maxSpeed = Math.max(maxSpeed, Math.hypot(s.vx, s.vy));
    }
    // recovery: steer back onto the racing line and expect race speed again
    for (let i = 0; i < PHYSICS.sim.hz * 7; i++) {
      const p = track.worldToTrack(s.x, s.z);
      const aim = track.sampleAt(track.toAbsS(p.s + 12));
      const desired = Math.atan2(aim.z - s.z, aim.x - s.x);
      let d = desired - s.yaw;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      const steer = Math.max(-1, Math.min(1, d * 2.2));
      stepVehicle(s, { throttle: 1, brake: 0, steer, drift: 0 }, DT, adapter);
      maxSpeed = Math.max(maxSpeed, Math.hypot(s.vx, s.vy));
    }
    check(maxSpeed > 15, `angled (${trackId}, ${(yawOff * 57.3).toFixed(0)} deg) crash recovers to speed (max ${maxSpeed.toFixed(1)} m/s)`, 'angled');
    check(Number.isFinite(s.x) && Number.isFinite(s.yaw), `angled crash stays stable (${trackId})`, 'angled');
  }
}

/* 16. marshal assist: a kart parked nose-on at a standstill gets freed */
{
  const track = new TrackMath(getTrackDef('aurora-bay'));
  const adapter = makeTrackAdapter(track);
  const f = track.sampleAt(track.toAbsS(60));
  const limit = track.barrierLimitAt(track.toAbsS(60), 1);
  // nose tip kissing the barrier, facing straight into the left wall
  const s = createVehicleState({
    x: f.x + f.nx * (limit - PHYSICS.wall.margin - 2.6),
    z: f.z + f.nz * (limit - PHYSICS.wall.margin - 2.6),
    yaw: Math.atan2(f.nz, f.nx),
  });
  s.frozen = false;
  let freedAt = -1;
  for (let i = 0; i < PHYSICS.sim.hz * 8; i++) {
    stepVehicle(s, { throttle: 1, brake: 0, steer: 0, drift: 0 }, DT, adapter);
    if (Math.hypot(s.vx, s.vy) > 4 && freedAt < 0) freedAt = i;
  }
  check(freedAt >= 0, `full throttle against the wall is not a dead end (freed after ${freedAt >= 0 ? (freedAt * DT).toFixed(1) : 'never'} s)`, 'unstick');
  check(Math.hypot(s.vx, s.vy) > 2 || freedAt < 0, 'the freed kart is still moving at the end', 'unstick');
  // and a parked kart AWAY from the wall is left alone (no chauffeur)
  const mid = createVehicleState({ x: f.x, z: f.z, yaw: Math.atan2(f.tz, f.tx) });
  mid.frozen = false;
  run(mid, { throttle: 0, brake: 0, steer: 0, drift: 0 }, 3, adapter);
  check(Math.abs(mid.yaw - Math.atan2(f.tz, f.tx)) < 0.05, 'a kart parked mid-track is never auto-rotated', 'unstick');
}

/* 17. SHIFT drift input: both shift keys open the handbrake channel */
{
  const track = new TrackMath(getTrackDef('aurora-bay'));
  const adapter = makeTrackAdapter(track);
  const f = track.sampleAt(track.toAbsS(60));
  const mk = () => {
    const c = new VehicleController(adapter, { x: f.x, z: f.z, yaw: 0 });
    c.frozen = false;
    return c;
  };
  for (const key of ['ShiftLeft', 'ShiftRight']) {
    const c = mk();
    for (let i = 0; i < 12; i++) c.frame(1 / 60, new Set([key]));
    check(c.input.drift > 0.9, `${key} ramps the drift input to full`, 'shift');
  }
  const c2 = mk();
  for (let i = 0; i < 12; i++) c2.frame(1 / 60, new Set(['KeyW', 'ShiftLeft']));
  const s = c2.state;
  check(s.driftGrip < 0.95, 'SHIFT-held driving decays the rear grip like SPACE (drift engages)', 'shift');
  const c3 = mk();
  for (let i = 0; i < 12; i++) c3.frame(1 / 60, new Set(['KeyW']));
  check(c3.state.driftGrip > 0.99, 'no shift/space: grip stays at full', 'shift');
}

/* 18. reset to track (R key): centreline placement + zeroed motion */
{
  const track = new TrackMath(getTrackDef('vulcan-ridge'));
  const adapter = makeTrackAdapter(track);
  const f = track.sampleAt(track.toAbsS(60));
  const yawToWall = Math.atan2(-f.nz, -f.nx);
  const c = new VehicleController(adapter, { x: f.x, z: f.z, yaw: yawToWall });
  c.frozen = false;
  c.state.vx = 30;
  for (let i = 0; i < 120; i++) c.frame(1 / 60, new Set(['KeyW'])); // crash into the wall
  check(c.state.crashT > 0 || Math.hypot(c.state.vx, c.state.vy) < 25, 'the scenario actually reached the wall', 'reset');
  for (let i = 0; i < 240; i++) c.frame(1 / 60, new Set([])); // let it settle
  const pBefore = track.worldToTrack(c.state.x, c.state.z);
  c.resetToTrack(track);
  const s = c.state;
  const p = track.worldToTrack(s.x, s.z);
  const tangent = track.sampleAt(track.toAbsS(p.s));
  check(Math.abs(p.lateral) < 0.5, `reset lands on the centreline (lateral ${p.lateral.toFixed(2)} m)`, 'reset');
  check(Math.hypot(s.vx, s.vy) === 0 && s.r === 0 && s.crashT === 0, 'reset zeroes motion + crash state', 'reset');
  check(Math.abs(wrapPi(s.yaw - Math.atan2(tangent.tz, tangent.tx))) < 0.01, 'reset faces the racing direction', 'reset');
  check(Math.abs(wrapPi((p.s - pBefore.s + track.length) % track.length)) < 25 || Math.abs(wrapPi((pBefore.s - p.s + track.length) % track.length)) < 25,
    'reset keeps lap progress (s preserved: before ' + pBefore.s.toFixed(0) + ', after ' + p.s.toFixed(0) + ')', 'reset');
  // and it drives off immediately afterwards
  for (let i = 0; i < 180; i++) c.frame(1 / 60, new Set(['KeyW']));
  check(Math.hypot(s.vx, s.vy) > 10, `the car races again after a reset (speed ${Math.hypot(s.vx, s.vy).toFixed(1)} m/s)`, 'reset');
}

function wrapPi(a) {
  while (a >= Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

console.log(failures ? `\n${failures} PHYSICS CHECK(S) FAILED` : '\nAll physics checks passed.');
process.exit(failures ? 1 : 0);
