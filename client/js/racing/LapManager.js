// =============================================================================
// LapManager - client-side lap/checkpoint tracking for the HUD.
//
// Runs the SAME shared LapTracker logic the server validates with, fed from
// the local simulation, so the player sees their progress instantly; the
// server remains the authority (its events correct any divergence).
// Also keeps lap timing (race clock started at the green light).
// =============================================================================
import { LapTracker } from './LapTracker.js';
import { RACE } from './physicsConfig.js';

export class LapManager {
  constructor(math) {
    this.math = math;
    this.tracker = new LapTracker(math.length, math.checkpointList());
    this.clockStart = null; // performance.now() at GO
    this.lapStart = null;
    this.best = Infinity;
    this.last = Infinity;
    this.lapTimes = [];
  }

  begin(now) {
    this.clockStart = now;
    this.lapStart = now;
  }

  raceTime(now) {
    return this.clockStart == null ? 0 : now - this.clockStart;
  }

  /**
   * Feed the local car's world position.
   * @returns {{type:string, lap?:number, cp?:number, lapTime?:number}[]} events
   */
  update(x, z, now) {
    const p = this.math.worldToTrack(x, z);
    const events = this.tracker.update(p.s, p.lateral, { laps: RACE.laps });
    for (const e of events) {
      if (e.type === 'lap') {
        const lapTime = this.lapStart != null ? now - this.lapStart : Infinity;
        this.lapStart = now;
        this.last = lapTime;
        this.best = Math.min(this.best, lapTime);
        this.lapTimes.push(lapTime);
        e.lapTime = lapTime;
      }
    }
    return events;
  }

  get lap() { return this.tracker.lap; }
  get finished() { return this.tracker.finished; }
}
