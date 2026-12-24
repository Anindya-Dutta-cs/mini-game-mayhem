// =============================================================================
// VehiclePhysics - a simplified but mathematically grounded Formula-style
// vehicle simulation built on a DYNAMIC BICYCLE MODEL.
//
// Degrees of freedom (body frame: x forward, y left, yaw CCW positive):
//   vx  longitudinal velocity [m/s]      vy  lateral velocity [m/s]
//   r   yaw rate [rad/s]                 yaw heading [rad]
//   y   height above track ground [m]    vyUp vertical velocity [m/s]
//
// Crash / balance states (set by the wall adapter, integrated here):
//   crashT  time left in a crashing tumble [s] - driver input is ignored and
//           the kart slides/spins until it recovers
//   wobT    wall-skim balance loss [s] - a decaying yaw/roll wobble plus a
//           temporary grip reduction, so a skim costs control, not speed
//
// Core equations (see the sections below):
//   Slip angles      alphaF = delta - atan((vy + a*r) / |vx|)
//                    alphaR =         - atan((vy - b*r) / |vx|)
//   Tire forces      simplified Pacejka magic formula (TireModel.js)
//   Combined grip    friction ellipse: sqrt(Fx^2 + Fy^2) <= mu * Fz
//   Downforce        F = 0.5 * rho * Cl * A * v^2   (added to axle loads)
//   Drag             F = 0.5 * rho * Cd * A * v^2
//   Weight transfer  dFz = m * ax * h / L  (braking -> front, power -> rear)
//   Newton           a = sum(F) / m,  r' = (a*FyF - b*FyR) / Izz
//
// Longitudinal propulsion is POWER-LIMITED (F = P / v capped at launch
// traction), never an arbitrary velocity increase. Steering sets the front
// wheel angle only; yaw develops from tire forces. Drifting (SPACE) reduces
// rear grip and lets the slide emerge from the model.
//
// Shared module (client + server): no platform specific imports. The caller
// supplies a terrain adapter:
//   adapter.ground(x, z) -> { y, mu, surface }
//   adapter.wall(state)  -> optional, mutates state on a barrier contact
// =============================================================================
import { PHYSICS, AERO } from './physicsConfig.js';
import { lateralForce, longitudinalForce, effectiveMu, frictionEllipse } from './TireModel.js';

const V = PHYSICS.vehicle;
const E = PHYSICS.engine;
const BR = PHYSICS.brakes;
const AE = PHYSICS.aero;
const ST = PHYSICS.steering;
const DR = PHYSICS.drift;
const AB = PHYSICS.airborne;

const G = AB.gravity;
const LOW_SPEED = 1.6;      // below this the model blends to kinematic steering [m/s]
const REV_KIN_SPEED = 0.35; // below this (and while reversing) pure kinematics [m/s]
const AIR_STEER = 0.9;      // yaw authority while airborne [rad/s^2]

/** Create a fresh vehicle state placed at (x, z) facing yaw [rad]. */
export function createVehicleState({ x, z, yaw }) {
  return {
    x, z, y: 0, yaw,
    vx: 0, vy: 0, r: 0,        // body-frame velocities + yaw rate
    vyUp: 0,                    // vertical velocity [m/s]
    steer: 0,                   // current front wheel angle [rad]
    driftGrip: 1,               // current rear lateral grip multiplier [0..1]
    onGround: true,
    lapDist: 0,                 // distance travelled (odometer) [m]
    finished: false,
    frozen: true,               // true until the race starts (grid hold)
    lastImpact: 0,              // vertical landing impact of the last step [m/s]
    // crash + wall-balance state (see the file header)
    crashT: 0,                  // remaining crash tumble time [s]
    crashDur: 1,                // duration of that crash (for the renderer) [s]
    crashCooldown: 0,            // guards against instant re-crash triggers [s]
    wobT: 0,                    // remaining balance-loss wobble time [s]
    wobDur: 1,                  // duration of that wobble [s]
    wobAmp: 0,                  // wobble strength 0..1
    wobPhase: 0,                // wobble flutter phase [rad]
    wallPulse: 0,              // wall impact severity for the client (sfx/shake)
    _wallTouch: false,          // a hitbox point is currently in wall contact
    _jamT: 0,                    // standstill-in-wall-contact timer (marshal nudge)
    // telemetry (filled each step, also used by the debug HUD)
    tel: {
      ax: 0, ay: 0, alphaF: 0, alphaR: 0, FyF: 0, FyR: 0, FxF: 0, FxR: 0,
      downforce: 0, drag: 0, gripUseF: 0, gripUseR: 0, mu: 1, drifting: false,
      airborne: false, crash: false, axSmooth: 0,
    },
    _axSmoothed: 0,
  };
}

export function speedKmh(state) {
  return Math.hypot(state.vx, state.vy) * 3.6;
}

/** Speed-sensitive maximum steering angle [rad]. */
export function maxSteerAt(v) {
  const vv = Math.abs(v);
  return ST.maxSteerRad / (1 + Math.pow(vv / ST.speedRef, ST.reductionExp));
}

/**
 * Advance the vehicle one fixed step.
 * @param {object} state   created by createVehicleState (mutated in place)
 * @param {object} input   { throttle 0..1, brake 0..1, steer -1..1, drift 0..1 }
 * @param {number} dt      fixed timestep [s]
 * @param {object} adapter terrain adapter { ground(x,z), wall(state)? }
 * @returns {object} telemetry object (state.tel)
 */
export function stepVehicle(state, input, dt, adapter) {
  const tel = state.tel;
  tel.lastImpact = 0;
  state.lastImpact = 0;

  // --- 0. crash tumble / wall-skim balance state -----------------------
  if (state.crashT > 0) {
    state.crashT = Math.max(0, state.crashT - dt);
    // dazed: the driver is a passenger until the kart settles
    input = { throttle: 0, brake: 0, steer: 0, drift: 0 };
  }
  if (state.crashCooldown > 0) state.crashCooldown = Math.max(0, state.crashCooldown - dt);
  let wobGrip = 1;
  if (state.wobT > 0) {
    state.wobT = Math.max(0, state.wobT - dt);
    state.wobPhase += 16 * dt;
    const decay = state.wobT / state.wobDur;
    const w = state.wobAmp * decay * decay; // ease-out
    if (state.onGround) {
      // the kart weaves: yaw flutter + a touch of lateral sway
      state.r += Math.sin(state.wobPhase) * w * 2.4 * dt;
      state.vy += Math.sin(state.wobPhase * 0.73 + 1.1) * w * 1.5 * dt;
    }
    wobGrip = 1 - PHYSICS.wall.wobbleGripLoss * decay * state.wobAmp;
  }
  tel.crash = state.crashT > 0;

  const throttle = clamp01(input.throttle);
  const brake = clamp01(input.brake);
  const steerTarget = clamp(input.steer, -1, 1);
  const drift = clamp01(input.drift);
  const driftHeld = drift > 0.5;

  // --- 1. steering actuator: rate-limited, speed-sensitive -------------
  const dMax = maxSteerAt(state.vx);
  const goal = steerTarget * dMax;
  const rate = Math.abs(goal) < Math.abs(state.steer) || Math.sign(goal) !== Math.sign(state.steer)
    ? ST.steerReturnRate : ST.steerRate;
  const d = goal - state.steer;
  state.steer += clamp(d, -rate * dt, rate * dt);

  // --- 2. handbrake grip: smooth engage / progressive release ----------
  const gripGoal = drift > 0.5 ? DR.rearGripMult : 1;
  const gripRate = gripGoal < state.driftGrip ? DR.engageRate : DR.releaseRate;
  state.driftGrip += clamp(gripGoal - state.driftGrip, -gripRate * dt, gripRate * dt);
  const drifting = drift > 0.5 && state.driftGrip < 0.92;
  const rearStiff = drift > 0.5 ? DR.rearStiffnessMult : 1;
  const frontGrip = drift > 0.5 ? DR.frontGripMult : 1;
  const held = driftHeld;

  // --- 3. terrain at the current position ------------------------------
  const g0 = adapter.ground(state.x, state.z);
  // wall wobble shakes the kart's confidence: a little grip goes missing
  const mu = g0.mu * wobGrip;
  tel.mu = mu;

  // --- 4. tire loads: static + longitudinal transfer + downforce -------
  const m = V.mass;
  const L = V.wheelbase;
  const a = V.cgToFrontAxle;
  const b = V.cgToRearAxle;
  const axSm = state._axSmoothed;
  const v = state.vx;
  const v2 = v * v;
  const downforce = state.onGround
    ? 0.5 * AE.rho * AERO.downforceArea * v2
    : 0.5 * AE.rho * AERO.downforceArea * v2 * AE.airborneDownforce;
  tel.downforce = downforce;
  // dFz = m * ax * h / L : accelerating (+ax) unloads the front axle.
  const transfer = clamp((m * axSm * V.cgHeight) / L, -0.45 * m * G, 0.45 * m * G);
  let FzF = (m * G * b) / L - transfer + downforce * AE.aeroBalanceFront;
  let FzR = (m * G * a) / L + transfer + downforce * (1 - AE.aeroBalanceFront);
  FzF = Math.max(FzF, 400);
  FzR = Math.max(FzR, 400);
  const FzNomF = (m * G * b) / L;
  const FzNomR = (m * G * a) / L;
  const muF = effectiveMu(mu, FzF, FzNomF);
  const muR = effectiveMu(mu, FzR, FzNomR);

  // --- 5. slip angles (dynamic bicycle model) ---------------------------
  const vxAbs = Math.max(Math.abs(v), 2);
  const alphaF = state.steer - Math.atan2(state.vy + a * state.r, vxAbs);
  const alphaR = -Math.atan2(state.vy - b * state.r, vxAbs);
  tel.alphaF = alphaF;
  tel.alphaR = alphaR;

  // --- 6. lateral tire forces (Pacejka, before combining) ---------------
  let FyFraw = 0;
  let FyRraw = 0;
  if (state.onGround) {
    FyFraw = lateralForce(alphaF, FzF, muF, frontGrip, 1);
    FyRraw = lateralForce(alphaR, FzR, muR, state.driftGrip, rearStiff);
  }

  // --- 7. longitudinal demands ------------------------------------------
  // Engine: power-limited force (gear independent). Brakes first slow the
  // car; when nearly stopped, brake turns into reverse.
  let driveF = 0;
  let reverseF = 0;
  if (!state.frozen && !state.finished) {
    if (throttle > 0) {
      driveF = Math.min((E.maxPower * throttle) / Math.max(v, E.minPowerSpeed), E.launchForceCap);
      if (v < -0.5) driveF = Math.min(E.launchForceCap, driveF * 1.2); // throttle brakes a reversing car
    }
    if (brake > 0) {
      if (v > E.reverseEngageSpeed) {
        // service braking, split across axles
      } else {
        reverseF = -Math.min((E.reversePower * brake) / Math.max(-v, 2.5), E.reverseForceCap);
        if (v < -E.reverseTopSpeed) reverseF = 0;
      }
    }
  }
  const braking = brake > 0 && v > E.reverseEngageSpeed && !state.frozen;
  const brakeF = braking ? BR.maxForce * brake : 0;
  const brakeFf = brakeF * BR.frontBalance;
  const brakeFr = brakeF * (1 - BR.frontBalance);
  const hbF = drift > 0.5 && state.onGround ? DR.handbrakeForce : 0;

  // Desired axle longitudinal tire forces (rear wheel drive).
  let FxFdes = state.onGround ? -brakeFf : 0;                          // front: braking only
  let FxRdes = state.onGround ? driveF + reverseF - brakeFr - hbF : 0;  // rear: drive/brake/handbrake

  // Approximate slip ratios from the demand through axle stiffness
  // (Ckappa = B*C*D of the longitudinal curve), clamped like real slip.
  const kappaMax = PHYSICS.tires.slipRatioMax;
  const CkF = PHYSICS.tires.longitudinal.B * PHYSICS.tires.longitudinal.C * muF * FzF;
  const CkR = PHYSICS.tires.longitudinal.B * PHYSICS.tires.longitudinal.C * muR * FzR;
  const kappaF = clamp(FxFdes / CkF, -kappaMax, kappaMax);
  const kappaR = clamp(FxRdes / CkR, -kappaMax, kappaMax);
  let FxF = state.onGround ? longitudinalForce(kappaF, FzF, muF) : 0;
  let FxR = state.onGround ? longitudinalForce(kappaR, FzR, muR) : 0;

  // --- 8. friction ellipse: combined grip limit per axle ---------------
  const ef = frictionEllipse(FxF, FyFraw, muF * FzF);
  const er = frictionEllipse(FxR, FyRraw, muR * FzR * state.driftGrip);
  FxF = ef.fx; FyFraw = ef.fy; tel.gripUseF = ef.use;
  FxR = er.fx; FyRraw = er.fy; tel.gripUseR = er.use;
  tel.FxF = FxF; tel.FxR = FxR;

  // --- 9. body-frame force integration -----------------------------------
  const cosD = Math.cos(state.steer);
  const sinD = Math.sin(state.steer);
  const FyF = FyFraw * cosD + FxF * sinD;  // front force projected on body y
  const FxFbody = FxF * cosD - FyFraw * sinD; // front force projected on body x
  tel.FyF = FyF;
  tel.FyR = FyRraw;

  // Non-tire longitudinal forces: drag + rolling resistance.
  const dragF = -Math.sign(v) * 0.5 * AE.rho * AERO.dragArea * v2;
  const rollF = state.onGround
    ? -Math.sign(v) * PHYSICS.rolling.crr * (FzF + FzR) * smoothZero(v, 0.6)
    : 0;
  tel.drag = dragF;

  const FxTotal = FxR + FxFbody + dragF + rollF;
  const FyTotal = FyF + FyRraw;
  const ax = FxTotal / m;
  const ay = FyTotal / m;

  if (state.onGround) {
    // Body-frame velocities with the centripetal coupling terms.
    state.vx += (ax + state.r * state.vy) * dt;
    state.vy += (ay - state.r * state.vx) * dt;
    // Yaw: front tire force turns the nose, rear stabilises it.
    let yawAcc = (a * (FyFraw * cosD + FxF * sinD) - b * FyRraw) / V.yawInertia;
    if (held) {
      // Drift assist: soft yaw-rate limiter + damping when the rear steps
      // out - keeps the slide catchable instead of swapping ends.
      if (Math.abs(state.r) > DR.assistYawLimit) {
        yawAcc -= Math.sign(state.r) * (Math.abs(state.r) - DR.assistYawLimit) * 120;
      }
      const beta = Math.abs(Math.atan2(state.vy, Math.max(Math.abs(state.vx), 1)));
      if (beta > DR.assistSideslipGate) {
        const f = Math.min(1, (beta - DR.assistSideslipGate) / 0.35);
        yawAcc -= state.r * DR.assistYawDamp * 10 * f;
      }
    }
    state.r += yawAcc * dt;

    // Sideways tire scrub: beyond ~14 deg of sideslip the sliding tires
    // bleed extra energy, so big slides decay instead of becoming a stable
    // donut. Weaker while the handbrake is held (the player wants the slide).
    const betaScrub = Math.abs(Math.atan2(state.vy, Math.max(Math.abs(state.vx), 1)));
    if (betaScrub > 0.25) {
      const f = Math.min(1, (betaScrub - 0.25) / 0.4) * (held ? 0.4 : 1);
      state.vy *= Math.exp(-DR.slideDamp * f * dt);
      state.vx *= Math.exp(-DR.slideScrub * f * dt);
    }

    // Low speed / reverse: blend toward kinematic steering for stability.
    const kin = kinematicBlend(state.vx);
    if (kin > 0) {
      const rKin = (state.vx * Math.tan(state.steer)) / L;
      state.r = lerp(state.r, rKin, kin);
      state.vy = lerp(state.vy, 0, kin);
    }
    // Release stabiliser: while grip regains after a drift, decay the
    // leftover sideslip gently so the car settles instead of snapping.
    if (!held && state.driftGrip < 1) {
      const beta = Math.abs(Math.atan2(state.vy, Math.max(Math.abs(state.vx), 1)));
      const k = DR.releaseStability * Math.min(1, beta / 0.25);
      state.vy *= Math.exp(-k * dt);
    }
    // Standstill rest: never creep from numeric noise.
    if (Math.hypot(state.vx, state.vy) < 1.2 && throttle === 0 && reverseF === 0) {
      if (braking) { state.vx = 0; state.r *= 0.6; }
      else { state.vx *= 0.7; state.vy *= 0.6; state.r *= 0.7; }
    } else if (Math.abs(state.vx) < 0.25 && throttle === 0 && reverseF === 0) {
      state.vx *= 0.7; state.vy *= 0.6; state.r *= 0.7;
    }
    // A crashed kart slides to a stop: the mangled body is its own brake.
    if (state.crashT > 0) {
      state.vx *= Math.exp(-2.0 * dt);
      state.vy *= Math.exp(-2.5 * dt);
    }
  } else {
    // Airborne: tires unloaded, yaw momentum decays slightly, gravity acts.
    state.vx += (ax + state.r * state.vy * 0) * dt;
    state.vy *= Math.exp(-0.4 * dt);
    if (state.crashT > 0) {
      state.r *= Math.exp(-0.3 * dt); // tumbling: the spin slowly bleeds
    } else {
      state.r += (AIR_STEER * steerTarget * 0.4 - state.r * AB.yawDamp) * dt;
    }
    state.vx += 0; // drag already inside ax
  }

  // Smooth longitudinal acceleration for the next weight-transfer step.
  state._axSmoothed += (ax - state._axSmoothed) * Math.min(1, dt * 12);
  tel.ax = ax;
  tel.ay = ay;
  tel.axSmooth = state._axSmoothed;
  tel.drifting = drifting;
  tel.airborne = !state.onGround;

  // --- 10. integrate world pose + vertical (ground follow / ballistic) --
  const cosY = Math.cos(state.yaw);
  const sinY = Math.sin(state.yaw);
  const wxPrev = state.vx * cosY - state.vy * sinY;
  const wzPrev = state.vx * sinY + state.vy * cosY;
  const prevX = state.x;
  const prevZ = state.z;
  state.x += wxPrev * dt;
  state.z += wzPrev * dt;
  state.yaw += state.r * dt;
  const moved = Math.hypot(state.x - prevX, state.z - prevZ);
  state.lapDist += moved;

  // Drift assist (release): rate-limited rotation of the nose back toward the
  // velocity direction plus yaw-momentum bleed. Gated beyond normal cornering
  // slip (>~11 deg) and above parking speeds so it never fights healthy
  // driving. Set releaseYawRate to 0 for raw handling.
  if (!held && state.onGround && Math.abs(state.vx) > 6) {
    const betaS = Math.atan2(state.vy, Math.max(Math.abs(state.vx), 1));
    const ab = Math.abs(betaS);
    if (ab > 0.20) {
      const f = Math.min(1, (ab - 0.20) / 0.35);
      state.yaw += betaS * DR.releaseYawRate * f * dt;
      state.r *= Math.exp(-DR.releaseYawDamp * f * dt);
    }
  }

  // Optional wall response after the horizontal move (adapter may clamp).
  if (adapter.wall) adapter.wall(state, dt);

  // Vertical: follow the ground or fly a ballistic arc.
  const g1 = adapter.ground(state.x, state.z);
  if (state.onGround) {
    // Clamp: a terrain discontinuity must never rocket the car.
    const vyGround = clamp(moved > 1e-4 ? (g1.y - g0.y) / dt : 0, -30, 30);
    const vyBall = state.vyUp - G * dt;
    const yBall = state.y + state.vyUp * dt - 0.5 * G * dt * dt;
    if (g1.y >= yBall - 0.02) {
      // Ground stays under the wheels (flat, climbing or gentle descent).
      state.y = g1.y;
      state.vyUp = vyGround;
    } else {
      // The ground falls away faster than gravity (a crest): LAUNCH.
      state.onGround = false;
      state.y = yBall;
      state.vyUp = vyBall > 0 ? vyBall : state.vyUp - G * dt;
    }
  } else {
    state.vyUp -= G * dt;
    state.y += state.vyUp * dt;
    if (state.y <= g1.y) {
      // Landing: heavy vertical impacts scrub speed (suspension "damage").
      const impact = Math.max(0, -state.vyUp);
      state.lastImpact = impact;
      state.y = g1.y;
      state.onGround = true;
      state.vyUp = 0;
      if (impact > AB.landImpactSafe) {
        const harsh = Math.min(1, (impact - AB.landImpactSafe) / (AB.landImpactHard - AB.landImpactSafe));
        state.vx *= 1 - AB.landSpeedLossMax * harsh;
        state.vy *= 1 - AB.landSpeedLossMax * harsh;
      }
    }
  }

  tel.airborne = !state.onGround;
  return tel;
}

// ---------------------------------------------------------------------------
// helpers

function kinematicBlend(vx) {
  if (vx < REV_KIN_SPEED) return 1; // reversing or crawling: pure kinematics
  if (vx > LOW_SPEED) return 0;
  return (LOW_SPEED - vx) / (LOW_SPEED - REV_KIN_SPEED);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
// Smooth -1..0..1 sign around zero with a deadband of w (avoids jitter).
function smoothZero(v, w) {
  return Math.abs(v) < w ? v / w : Math.sign(v);
}

/** Cosmetic gear + rpm bar from speed (display only; physics are gear-free). */
export function gearAndRpm(vx, backwards) {
  const g = PHYSICS.cosmetic.gears;
  const v = Math.abs(vx);
  if (backwards && v > 0.4) return { gear: 'R', rpm: 0.5 + Math.min(0.45, v / 18) };
  let gear = 1;
  for (let i = 1; i < g.length; i++) {
    if (v >= g[i - 1] && v < g[i]) { gear = i; break; }
    if (v >= g[g.length - 1]) gear = g.length - 1;
  }
  const lo = g[gear - 1];
  const hi = g[gear];
  const f = (v - lo) / Math.max(hi - lo, 1);
  const rpm = PHYSICS.cosmetic.rpmMin + f * (1 - PHYSICS.cosmetic.rpmMin);
  return { gear, rpm: Math.min(1, rpm) };
}
