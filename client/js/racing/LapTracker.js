// =============================================================================
// LapTracker - ordered checkpoint / lap validation.
//
// Shared by the client (HUD + local prediction) and the server (authoritative
// validation), so both sides agree on what a valid lap is:
//
//   - Checkpoints must be crossed in order (1, 2, ... N), then the finish
//     line (s = 0) completes the lap.
//   - A checkpoint only counts when the car is actually near the track
//     (lateral bound), so cutting the infield cannot advance progress.
//   - Driving backwards across the finish line never counts or removes a
//     lap; skipping a checkpoint means the lap is only banked once that
//     checkpoint is passed in order (typically on the next tour).
//
// Pure logic, no platform imports.
// =============================================================================
import { RACE } from './physicsConfig.js';

export class LapTracker {
  /**
   * @param {number} length track length [m]
   * @param {number[]} checkpointS ordered checkpoint s values (race s)
   */
  constructor(length, checkpointS) {
    this.length = length;
    this.checkpoints = checkpointS;
    this.reset();
  }

  reset() {
    this.lap = 0;        // laps COMPLETED
    this.nextCp = 1;     // next checkpoint index (1-based); N+1 == finish next
    this.lastS = 0;
    this.started = false;
    this.finished = false;
  }

  /** Total validated progress for standings: laps*L + s. */
  progress(s) {
    return this.lap * this.length + s;
  }

  /**
   * Feed the car's current race distance. Returns an array of events:
   *   { type: 'cp', cp }       checkpoint k validated
   *   { type: 'lap', lap }     lap completed (lap = number now completed)
   * @param {number} s race distance (0 at the finish line, wraps at length)
   * @param {number} lateral lateral offset from the centreline [m]
   * @param {object} opts { laps: total laps of the race, onTrack?: (s,lat)=>bool }
   */
  update(s, lateral, opts = {}) {
    const L = this.length;
    const events = [];
    if (!Number.isFinite(s)) return events;
    s = ((s % L) + L) % L;
    if (!this.started) {
      this.started = true;
      this.lastS = s;
      return events;
    }

    const delta = ((s - this.lastS) % L + L) % L;
    const backwards = delta > L * 0.5;

    if (!backwards && !this.finished) {
      // Advance through as many ordered gates as this move crossed.
      for (let guard = 0; guard < this.checkpoints.length + 2; guard++) {
        const targetS = this.nextCp <= this.checkpoints.length
          ? this.checkpoints[this.nextCp - 1]
          : 0; // finish line
        if (!crossedForward(this.lastS, s, targetS, L)) break;

        if (this.nextCp <= this.checkpoints.length) {
          // Checkpoints must be passed on the track surface (no infield cuts).
          const nearTrack = Math.abs(lateral) <= 12;
          if (nearTrack) {
            events.push({ type: 'cp', cp: this.nextCp });
            this.nextCp++;
          } else {
            break; // crossed the s-plane off-track: no credit, retry in order
          }
        } else {
          // Finish line: only banks the lap when every checkpoint was passed.
          this.lap++;
          this.nextCp = 1;
          events.push({ type: 'lap', lap: this.lap });
          const total = opts.laps ?? RACE.laps;
          if (this.lap >= total) this.finished = true;
        }
      }
    }
    this.lastS = s;
    return events;
  }
}

/** Did a forward move from a to b pass the gate at target? */
function crossedForward(a, b, target, L) {
  const d1 = ((target - a) % L + L) % L; // distance from a to the gate
  const d2 = ((b - a) % L + L) % L;      // distance moved
  if (d2 <= 0 || d2 >= L * 0.5) return false;
  return d2 >= d1;
}
