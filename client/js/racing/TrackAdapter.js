// =============================================================================
// TrackAdapter - builds the physics terrain adapter from a TrackMath circuit.
//
// The VehiclePhysics simulation is terrain-agnostic; this module wires a real
// circuit into it:
//   ground(x, z) -> height + surface friction (asphalt/kerb/grass)
//   boost(x, z)  -> inside a boost pad zone?
//   wall(state)   -> barrier collision: clamps the car to the wall line and
//                    scrubs speed (works on the ground and mid-air)
//
// Used by the client racing game and by the headless physics tests, so the
// driving experience is identical everywhere. No THREE/DOM imports.
// =============================================================================
import { PHYSICS } from './physicsConfig.js';

export function makeTrackAdapter(track) {
  return {
    ground(x, z) {
      const p = track.worldToTrack(x, z);
      const surface = track.surfaceAt(p.s, p.lateral);
      const mu = PHYSICS.tires.muRoad * track.surfaceMu(surface);
      return { y: track.heightAt(p.s, p.lateral), mu, surface };
    },

    boost(x, z) {
      const p = track.worldToTrack(x, z);
      return track.boostAt(p.s, p.lateral) !== null;
    },

    wall(state) {
      const p = track.worldToTrack(state.x, state.z);
      const limit = track.def.barrierLateral - PHYSICS.surface.carHalfWidth;
      if (Math.abs(p.lateral) <= limit) return false;
      // Project the car back onto the wall line.
      const f = track.sampleAt(track.toAbsS(p.s));
      const clamped = Math.sign(p.lateral) * limit;
      state.x = f.x + f.nx * clamped;
      state.z = f.z + f.nz * clamped;
      // Reflect the velocity component that points into the wall.
      const cosY = Math.cos(state.yaw);
      const sinY = Math.sin(state.yaw);
      const wx = state.vx * cosY - state.vy * sinY;
      const wz = state.vx * sinY + state.vy * cosY;
      const inX = -Math.sign(p.lateral) * f.nx; // unit normal back to centre
      const inZ = -Math.sign(p.lateral) * f.nz;
      const vn = wx * inX + wz * inZ;
      if (vn > 0) {
        const rest = 0.3; // small bounce off the barrier
        const wx2 = wx - (1 + rest) * vn * inX;
        const wz2 = wz - (1 + rest) * vn * inZ;
        state.vx = wx2 * cosY + wz2 * sinY;
        state.vy = -wx2 * sinY + wz2 * cosY;
        state.vx *= PHYSICS.surface.wallSpeedLoss;
        state.vy *= PHYSICS.surface.wallLatLoss;
        state.r *= 0.6;
      }
      return true;
    },
  };
}
