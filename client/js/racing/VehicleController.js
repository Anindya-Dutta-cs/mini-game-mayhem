// =============================================================================
// VehicleController - keyboard input + fixed-timestep physics driver.
//
// Responsibilities:
//  - read W A S D / arrows / SPACE from the shared scene key set and smooth
//    them (progressive throttle, rate-limited steering, drift ramp)
//  - advance the simulation on a FIXED timestep (120 Hz) with an accumulator,
//    so physics is frame-rate independent (max 8 substeps per frame)
//  - keep previous/current physics states so rendering can INTERPOLATE
//    between them (no jitter at any refresh rate)
//
// Client-only module.
// =============================================================================
import { PHYSICS } from './physicsConfig.js';
import { createVehicleState, stepVehicle, gearAndRpm, speedKmh } from './VehiclePhysics.js';

const H = 1 / PHYSICS.sim.hz;
const BUMP = PHYSICS.bump;

export class VehicleController {
  /** @param {object} adapter physics terrain adapter (TrackAdapter) */
  constructor(adapter, spawn) {
    this.adapter = adapter;
    this.state = createVehicleState(spawn);
    this.prev = { x: spawn.x, z: spawn.z, y: this.state.y, yaw: spawn.yaw };
    this.acc = 0;
    this.substeps = 0;
    this.input = { throttle: 0, brake: 0, steer: 0, drift: 0 };
    this.frozen = true;
    this.finished = false;
  }

  /** Read the shared key set (W/A/S/D + arrows + space/shift). */
  readKeys(keys) {
    const up = keys.has('KeyW') || keys.has('ArrowUp');
    const down = keys.has('KeyS') || keys.has('ArrowDown');
    const left = keys.has('KeyA') || keys.has('ArrowLeft');
    const right = keys.has('KeyD') || keys.has('ArrowRight');
    // Drift on SPACE or SHIFT (either hand): both feed the same ramped
    // handbrake input channel.
    const drift = keys.has('Space') || keys.has('ShiftLeft') || keys.has('ShiftRight');

    // Opposite keys cancel out (no unstable multi-press behaviour).
    // Steer sign: positive steer turns the sim CCW (physics body frame is
    // x fwd / y left), but the renderer places the car with rotation.y =
    // -yaw, so a positive-steer nose swing (toward +Z) reads as a turn to
    // the car's VISUAL RIGHT in three.js (Y up). Hence A/ArrowLeft must
    // command steer = -1 and D/ArrowRight +1 to match the keys on screen.
    const steerTarget = (left && !right) ? -1 : (right && !left) ? 1 : 0;

    // Progressive throttle: ramping up slightly slower than it falls.
    const thTarget = up ? 1 : 0;
    const brTarget = down ? 1 : 0;
    this.input.throttle = approach(this.input.throttle, thTarget, 2.8, 5.5, this._dt);
    this.input.brake = approach(this.input.brake, brTarget, 9, 9, this._dt);
    this.input.steer = approach(this.input.steer, steerTarget, 5.5, 8, this._dt);
    this.input.drift = approach(this.input.drift, drift ? 1 : 0, 12, 5, this._dt);
  }

  /**
   * Advance the accumulator by one rendered frame (dt seconds).
   * @returns {number} substeps consumed (for the debug overlay)
   */
  frame(dt, keys) {
    this._dt = Math.min(dt, PHYSICS.sim.maxFrameDt);
    this.readKeys(keys);
    // The physics state carries the freeze flag (single source of truth).
    this.state.frozen = this.frozen;
    this.state.finished = this.finished;
    const input = this.frozen || this.finished
      ? { throttle: 0, brake: this.frozen ? 1 : 0, steer: 0, drift: 0 }
      : this.input;
    this.acc += this._dt;
    let steps = 0;
    this.substeps = 0;
    while (this.acc >= H && steps < PHYSICS.sim.maxSubSteps) {
      this.prev.x = this.state.x;
      this.prev.z = this.state.z;
      this.prev.y = this.state.y;
      this.prev.yaw = this.state.yaw;
      stepVehicle(this.state, input, H, this.adapter);
      this.acc -= H;
      steps++;
      this.substeps++;
    }
    if (steps === PHYSICS.sim.maxSubSteps) this.acc = 0; // spiral-of-death guard
    return steps;
  }

  /** Interpolated render pose between the last two physics steps. */
  renderState() {
    const a = Math.max(0, Math.min(1, this.acc / H));
    const s = this.state;
    return {
      x: lerp(this.prev.x, s.x, a),
      y: lerp(this.prev.y, s.y, a),
      z: lerp(this.prev.z, s.z, a),
      yaw: lerpAngle(this.prev.yaw, s.yaw, a),
      state: s,
    };
  }

  /**
   * Reset onto the track centreline facing the racing direction (R key).
   * Uses the centreline point at the car's current s, so lap progress is
   * neither gained nor lost - only the pose and motion are normalised:
   * velocities, spin and crash/wobble state all go to zero. The interpolated
   * render pose is re-anchored so the car does not streak across a frame.
   */
  resetToTrack(trackMath) {
    const s = this.state;
    const p = trackMath.worldToTrack(s.x, s.z);
    const f = trackMath.sampleAt(trackMath.toAbsS(p.s));
    s.x = f.x;
    s.z = f.z;
    s.y = f.y;
    s.yaw = Math.atan2(f.tz, f.tx); // onto the racing direction
    s.vx = 0;
    s.vy = 0;
    s.r = 0;
    s.vyUp = 0;
    s.steer = 0;
    s.driftGrip = 1;
    s.onGround = true;
    s.crashT = 0;
    s.crashCooldown = 0;
    s.wobT = 0;
    s._wallTouch = false;
    s._jamT = 0;
    this.prev.x = s.x;
    this.prev.z = s.z;
    this.prev.y = s.y;
    this.prev.yaw = s.yaw;
  }

  /**
   * Car-to-car contact impulse from the server (world frame). Converts the
   * impulse into the body frame, caps it like every other anti-cheat clamp,
   * and leaves a little contact feedback (balance wobble + a sfx/shake
   * pulse) so being punted reads on screen and in the ears.
   * @param {number} jx  impulse x component [m/s]
   * @param {number} jz  impulse z component [m/s]
   * @param {number} sev closing speed that generated it [m/s] (for feedback)
   */
  applyBump(jx, jz, sev = 0) {
    const s = this.state;
    if (!Number.isFinite(jx) || !Number.isFinite(jz)) return;
    const c = Math.cos(s.yaw);
    const n = Math.sin(s.yaw);
    // world -> body (forward / left), the inverse of the step-10 rotation
    let dvx = jx * c + jz * n;
    let dvy = -jx * n + jz * c;
    const mag = Math.hypot(dvx, dvy);
    if (mag > BUMP.impulseCap) {
      const k = BUMP.impulseCap / mag;
      dvx *= k;
      dvy *= k;
    }
    if (mag < 0.01) return;
    s.vx += dvx;
    s.vy += dvy;
    // contact feedback: a touch of yaw slew + wobble (never a full crash)
    s.r += (dvx * 0.02) * (Math.random() - 0.5) * 2;
    if (sev > 2.5 && s.crashT <= 0) {
      const t = Math.min(1, sev / 12);
      s.wobT = s.wobDur = PHYSICS.wall.wobbleDuration * (0.4 + 0.5 * t);
      s.wobAmp = 0.5 * t;
      s.wobPhase = 0;
    }
  }

  /** Display helpers (HUD + audio inputs). */
  display() {
    const s = this.state;
    const { gear, rpm } = gearAndRpm(s.vx, s.vx < -0.4);
    return {
      kmh: speedKmh(s),
      gear,
      rpm,
      drifting: s.driftGrip < 0.9 && this.input.drift > 0.5,
      brakeGlow: this.input.brake > 0.2 && s.vx > 1,
      // tell-tale inputs for the speedometer lamp strip
      throttle: this.input.throttle,
      brake: this.input.brake > 0.15,
      reverse: s.vx < -0.4,
    };
  }

  /** Network payload for the server (20 Hz). */
  netState() {
    const s = this.state;
    return {
      x: +s.x.toFixed(2),
      y: +s.y.toFixed(2),
      z: +s.z.toFixed(2),
      yaw: +s.yaw.toFixed(3),
      vx: +s.vx.toFixed(2),
      vz: +s.vy.toFixed(2),
      dr: this.input.drift > 0.5 ? 1 : 0,
      ai: s.onGround ? 0 : 1,
    };
  }

  /** Server reconciliation: nudge/hard-snap the prediction toward the server. */
  reconcile(server) {
    if (!server || !Number.isFinite(server.x)) return;
    const s = this.state;
    const d = Math.hypot(server.x - s.x, server.z - s.z);
    if (d > 25) {
      // The server disagrees hard (wall clamp / correction): snap.
      s.x = server.x;
      s.z = server.z;
      s.y = server.y || s.y;
      s.yaw = server.yaw ?? s.yaw;
      this.prev.x = s.x;
      this.prev.z = s.z;
    } else if (d > 3.5) {
      // Soft correction: ease 10% of the error per update.
      s.x += (server.x - s.x) * 0.1;
      s.z += (server.z - s.z) * 0.1;
    }
  }
}

function approach(cur, target, upRate, downRate, dt) {
  const rate = Math.abs(target) > Math.abs(cur) || Math.sign(target) !== Math.sign(cur) ? upRate : downRate;
  const d = target - cur;
  const step = Math.sign(d) * rate * (dt || 1 / 60);
  return Math.abs(d) <= Math.abs(step) ? target : cur + step;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
