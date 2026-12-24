// =============================================================================
// TrackAdapter - builds the physics terrain adapter from a TrackMath circuit.
//
// The VehiclePhysics simulation is terrain-agnostic; this module wires a real
// circuit into it:
//   ground(x, z) -> height + surface friction (asphalt/kerb/grass)
//   wall(state)  -> barrier collision. The whole kart body is a hitbox of
//                   sample points (nose tip, wing corners, wheels, sidepods,
//                   tail), so no part of the model can clip through the
//                   barrier - only its centre point ever could before.
//
// Contacts resolve as rigid-body impulses applied at the deepest point (with
// the yaw torque arm), so the response is driven by real contact geometry:
//   - a LIGHT SKIM bounces off, keeps its momentum and throws the kart off
//     balance instead of dead-stopping (a decaying wobble the driver has to
//     catch - see VehiclePhysics for the wobble state).
//   - grinding along the wall only cancels the velocity digging into it,
//     plus a light scrape friction - the kart slides, it never sticks.
//   - a HEAD-ON SLAM crashes the kart: it is thrown into the air (the flip
//     is a real ballistic arc), tumbles with a spin, scrubs most of its
//     speed and lands dazed for a moment before control returns. The
//     restitution impulse is computed from the POST-scrub contact velocity,
//     so the kart can never leave the wall faster than it arrived - a
//     crash dissipates energy, it does not create it.
//   - a kart left nose-jammed against the barrier at a standstill gets a
//     gentle marshal's nudge: after ~1.5 s the nose is eased onto the track
//     tangent and the kart walks off the wall (no teleport, no free speed).
//
// Used by the client racing game and by the headless physics tests, so the
// driving experience is identical everywhere. No THREE/DOM imports.
// =============================================================================
import { PHYSICS } from './physicsConfig.js';

const WALL = PHYSICS.wall;
const V = PHYSICS.vehicle;

// Hitbox sample points around the kart body [m forward, m left of CG]:
// nose tip, front-wing corners, wheels, sidepods and the tail. Together they
// span the whole visual model, so the CAR stops at the barrier, not just a
// centre point.
const HITBOX = [
  [2.7, 0],
  [2.45, 0.95], [2.45, -0.95],
  [1.65, 1.0], [1.65, -1.0],
  [0.5, 1.06], [0.5, -1.06],
  [-0.5, 1.06], [-0.5, -1.06],
  [-1.55, 1.03], [-1.55, -1.03],
  [-2.05, 0.85], [-2.05, -0.85],
];

export function makeTrackAdapter(track) {
  return {
    ground(x, z) {
      const p = track.worldToTrack(x, z);
      const surface = track.surfaceAt(p.s, p.lateral);
      const mu = PHYSICS.tires.muRoad * track.surfaceMu(surface);
      return { y: track.heightAt(p.s, p.lateral), mu, surface };
    },

    wall(state, dt) {
      const h = dt || 1 / 120;

      // --- 0. marshal assist: a kart parked nose-on at a standstill by the
      // barrier (touching or a whisker away - the classic "I crashed and
      // now I cannot move") is eased back into the race: the nose rotates
      // onto the track tangent and a small nudge walks it off the wall, so
      // full throttle always has somewhere to go. Runs BEFORE the contact
      // scan and independent of it, so the assist keeps going when the
      // nudge itself clears the contact. A moving kart (>= 2 m/s) or a
      // tumbling crasher is left alone - this is a rescue, not a chauffeur.
      const jamSpeed = Math.hypot(state.vx, state.vy);
      if (state.crashT <= 0 && state.onGround !== false && jamSpeed < 2) {
        const p0 = track.worldToTrack(state.x, state.z);
        const jSide = p0.lateral >= 0 ? 1 : -1;
        const jLimit = track.barrierLimitAt(track.toAbsS(p0.s), jSide) - WALL.margin;
        if (Math.abs(p0.lateral) > jLimit - WALL.unstickNear) {
          state._jamT = (state._jamT || 0) + h;
          if (state._jamT > WALL.unstickAfter) {
            const f0 = track.sampleAt(track.toAbsS(p0.s));
            const nX = -jSide * f0.nx; // wall -> centre normal at the kart
            const nZ = -jSide * f0.nz;
            const noseX = Math.cos(state.yaw);
            const noseZ = Math.sin(state.yaw);
            const dir = noseX * f0.tx + noseZ * f0.tz >= 0 ? 1 : -1; // least turn
            const targetYaw = Math.atan2(f0.tz * dir, f0.tx * dir);
            const step = WALL.unstickYawRate * h;
            state.yaw += clamp(wrapPi(targetYaw - state.yaw), -step, step);
            state.r = 0;
            state.x += nX * WALL.unstickNudge * h;
            state.z += nZ * WALL.unstickNudge * h;
          }
        } else {
          state._jamT = 0; // in free space, nothing to unstick
        }
      } else {
        state._jamT = 0; // moving or crashing: no assist
      }

      const cosY = Math.cos(state.yaw);
      const sinY = Math.sin(state.yaw);

      // --- 1. find the deepest penetrating hitbox point --------------------
      let deep = null;
      for (const [fwd, left] of HITBOX) {
        const px = state.x + fwd * cosY - left * sinY;
        const pz = state.z + fwd * sinY + left * cosY;
        const p = track.worldToTrack(px, pz);
        const side = p.lateral >= 0 ? 1 : -1;
        const limit = track.barrierLimitAt(track.toAbsS(p.s), side) - WALL.margin;
        const pen = Math.abs(p.lateral) - limit;
        if (pen > 0 && (!deep || pen > deep.pen)) {
          deep = { pen, side, s: p.s, fwd, left };
        }
      }
      if (!deep) {
        state._wallTouch = false; // contact cleared
        return false;
      }

      // --- 2. contact frame at the deepest point ---------------------------
      const f = track.sampleAt(track.toAbsS(deep.s));
      const nInX = -deep.side * f.nx; // unit normal from the wall to the centre
      const nInZ = -deep.side * f.nz;
      const offX = deep.fwd * cosY - deep.left * sinY; // contact offset from CG
      const offZ = deep.fwd * sinY + deep.left * cosY;
      // contact-point velocity: translation + the yaw rotation of the arm
      const wx = state.vx * cosY - state.vy * sinY;
      const wz = state.vx * sinY + state.vy * cosY;
      const vn = (wx - state.r * offZ) * nInX + (wz + state.r * offX) * nInZ;
      const closing = -vn; // > 0: digging into the wall at the contact point

      // --- 3. positional correction: push the whole kart back inside -------
      // (the FULL body stays inside the barrier - nothing can clip through)
      state.x += nInX * deep.pen;
      state.z += nInZ * deep.pen;

      const firstTouch = !state._wallTouch;
      state._wallTouch = true;

      if (firstTouch && closing > 0.1) {
        // --- 4a. a fresh impact: impulse, wobble or crash -------------------
        const rxn = offX * nInZ - offZ * nInX; // torque arm about the CG
        const kEff = 1 / V.mass + (rxn * rxn) / V.yawInertia;
        const onNose = deep.fwd > 1.2;
        const noseOn = -(cosY * nInX + sinY * nInZ); // 1 = straight at the wall
        const canCrash = state.crashT <= 0 && (state.crashCooldown || 0) <= 0;
        if (closing >= WALL.crashSpeed && onNose && noseOn > WALL.crashFrontal && canCrash) {
          crash(state, closing, offX, offZ, nInX, nInZ, kEff);
        } else {
          // light/medium hit: bounce + wobble, keep most of the speed
          const e = WALL.restitution * Math.min(1, closing / 4);
          const j = ((1 + e) * closing) / kEff;
          impulse(state, j, nInX, nInZ, offX, offZ);
          state.vx *= 1 - WALL.skimSpeedLoss * Math.min(1, closing / 12);
          wobble(state, closing);
          state.wallPulse = Math.max(state.wallPulse || 0, closing);
        }
      } else if (closing > 0.02) {
        // --- 4b. grinding: kill only the digging velocity at the contact
        //     point + a light scrape. No multiplicative speed resets - the
        //     kart slides along the barrier and keeps racing. ---------------
        const rxn = offX * nInZ - offZ * nInX;
        const kEff = 1 / V.mass + (rxn * rxn) / V.yawInertia;
        impulse(state, closing / kEff, nInX, nInZ, offX, offZ);
        state.vx *= 1 - WALL.scrapeLoss * (dt || 1 / 120);
        state.wallPulse = Math.max(state.wallPulse || 0, closing * 0.4);
      }
      return true;
    },
  };
}

/** Apply a contact impulse of magnitude j along n at a body offset. */
function impulse(state, j, nX, nZ, offX, offZ) {
  const cosY = Math.cos(state.yaw);
  const sinY = Math.sin(state.yaw);
  // world-frame impulse -> body frame (inverse rotation)
  const jx = j * nX * cosY + j * nZ * sinY;
  const jy = -j * nX * sinY + j * nZ * cosY;
  state.vx += jx / V.mass;
  state.vy += jy / V.mass;
  // r x F about the vertical axis: an off-centre hit yaws the kart
  state.r += (offX * (j * nZ) - offZ * (j * nX)) / V.yawInertia;
}

/** Wrap an angle into [-pi, pi). */
function wrapPi(a) {
  while (a >= Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Clamp v into [lo, hi]. */
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** A crashing head-on slam: forward flip + tumble + heavy speed scrub. */
function crash(state, closing, offX, offZ, nInX, nInZ, kEff) {
  state.crashT = state.crashDur = WALL.crashDuration * (0.85 + 0.35 * Math.min(1, closing / 20));
  // spin away from the wall, sign from the contact torque arm
  const rxn = offX * nInZ - offZ * nInX;
  state.r = Math.sign(rxn || 1) * WALL.crashSpin * (0.8 + 0.5 * Math.min(1, closing / 20));
  // throw the kart upward: the front flip is a real ballistic arc, the
  // renderer only adds the nose-over-tail rotation on top of it
  state.onGround = false;
  state.vyUp = WALL.crashPop * (0.7 + 0.5 * Math.min(1, closing / 18));
  // scrub speed hard - this is a crash, not a scrape
  state.vx *= WALL.crashSpeedKeep;
  state.vy *= 0.2;
  // bounce off the wall. The restitution impulse MUST be derived from the
  // POST-scrub contact velocity: impulsing the original closing speed
  // after the scrub fired the kart back across the circuit FASTER than it
  // arrived (energy out of nothing). Bounded by the scrubbed approach speed
  // times the crash restitution, the kart now bounces off a few m/s, stays
  // near the wall and slides to a stop.
  const cosY = Math.cos(state.yaw);
  const sinY = Math.sin(state.yaw);
  const wx = state.vx * cosY - state.vy * sinY;
  const wz = state.vx * sinY + state.vy * cosY;
  const vn = (wx - state.r * offZ) * nInX + (wz + state.r * offX) * nInZ;
  const closingNow = -vn;
  if (closingNow > 0) {
    impulse(state, ((1 + WALL.crashBounce) * closingNow) / kEff, nInX, nInZ, offX, offZ);
  }
  state.crashCooldown = WALL.crashCooldown;
  state.wallPulse = Math.max(state.wallPulse || 0, closing);
}

/** A wall skim throws the kart off balance: decaying yaw/roll wobble. */
function wobble(state, closing) {
  const t = Math.max(0, Math.min(1, (closing - WALL.wobbleMin) / (WALL.wobbleMax - WALL.wobbleMin)));
  if (t <= 0) return; // a whisper graze: momentum kept, no drama
  state.wobT = state.wobDur = WALL.wobbleDuration * (0.6 + 0.7 * t);
  state.wobAmp = t;
  state.wobPhase = 0;
}
