// =============================================================================
// RacingServer - the authoritative race state for ONE lobby.
//
// Owns the per-car race record: accepted (anti-cheat-clamped) positions,
// ordered-checkpoint validation via the shared LapTracker, lap counting,
// live standings, finish times and the final leaderboard. All lap/position
// decisions are computed HERE from reported positions - a client never tells
// the server it completed a lap.
//
// Runs on the round manager's fixed 20 Hz server tick. Lobbies are isolated:
// every event is emitted only into this lobby's socket room, and car lookups
// only ever touch this race's participants.
// =============================================================================
import { getTrackDef, trackIds } from '../../client/js/racing/TrackData.js';
import { TrackMath } from '../../client/js/racing/TrackMath.js';
import { LapTracker } from '../../client/js/racing/LapTracker.js';
import { RACE, PHYSICS } from '../../client/js/racing/physicsConfig.js';
import { sanitizeCarState, antiTeleport, maxReportStep, carCap } from './RaceValidation.js';

const REPORT_MIN_MS = 1000 / 45; // rate limit: ignore faster client spam
const FINISH_GRACE_S = 25; // after the winner crosses, stragglers have this long
const BUMP = PHYSICS.bump;
const DNFS = RACE.dnfStationaryS;
const DNF_AFTER_WIN = RACE.dnfAfterWinnerS;

export class RacingServer {
  /**
   * @param {object} opts { lobbyId, io, players: [{id, name, colorIndex}], trackId?, duration }
   */
  constructor({ lobbyId, io, players, trackId, duration }) {
    this.lobbyId = lobbyId;
    this.io = io;
    this.duration = duration || 420;
    const list = players.slice(0, carCap());
    if (trackId && trackIds().includes(trackId)) this.trackId = trackId;
    else this.trackId = trackIds()[Math.floor(Math.random() * trackIds().length)];
    this.def = getTrackDef(this.trackId);
    this.track = new TrackMath(this.def);

    this.phase = 'grid'; // grid -> racing -> done
    this.raceClock = 0;
    this.finishOrder = 0;
    this.cars = new Map();
    this._pairCd = new Map(); // car-pair bump cooldowns [s] (id|id -> remaining)
    list.forEach((p, i) => {
      const slot = this.track.gridSlot(i);
      this.cars.set(p.id, {
        id: p.id,
        name: p.name,
        colorIndex: p.colorIndex,
        slot: i,
        x: slot.x, y: slot.y, z: slot.z, yaw: slot.yaw,
        vx: 0, vz: 0, drift: 0, air: 0,
        s: slot.s, lateral: slot.lateral,
        tracker: new LapTracker(this.track.length, this.track.checkpointList()),
        finished: false,
        dnf: false,                 // retired after the winner (never moved)
        finishTime: null,
        bestLap: Infinity,
        lastLap: null,
        place: i + 1,
        left: false,
        lastReportAt: 0,
        lastMovedAt: 0,             // race clock of the last real movement [s]
        _px: slot.x, _pz: slot.z,  // last accepted report position
      });
    });
    this.results = null;
  }

  /* ------------------------------------------------------------ input */

  /** Client car-state report (already sanitized + anti-cheat applied). */
  onCarState(id, data) {
    const car = this.cars.get(id);
    if (!car || this.phase !== 'racing') return;
    const now = Date.now();
    if (now - car.lastReportAt < REPORT_MIN_MS) return; // spam guard
    car.lastReportAt = now;
    const clean = sanitizeCarState(data);
    if (!clean) return;
    // Step allowance scales with the real interval since the last accepted
    // report, so reporting faster cannot buy extra speed.
    const elapsed = Math.max(0.02, Math.min(0.3, (now - (car.lastAcceptedAt || now)) / 1000));
    car.lastAcceptedAt = now;
    const step = maxReportStep(elapsed);
    const pos = antiTeleport(car, clean, step);
    car.x = pos.x;
    car.y = pos.y;
    car.z = pos.z;
    car.yaw = clean.yaw;
    car.vx = clean.vx;
    car.vz = clean.vz;
    car.drift = clean.drift;
    car.air = clean.air;
    // DNF watch: a car that actually moves (position delta or reported
    // speed) refreshes its "alive" stamp. Note clean.vx/vz are BODY-frame
    // components from the client, so the magnitude is the speed either way.
    const moved = Math.hypot(car.x - (car._px ?? car.x), car.z - (car._pz ?? car.z)) > 0.05
      || Math.hypot(clean.vx, clean.vz) > 0.8;
    if (moved) car.lastMovedAt = this.raceClock;
    car._px = car.x;
    car._pz = car.z;
  }

  /* ------------------------------------------------------------ flow */

  start() {
    if (this.phase === 'grid') this.phase = 'racing';
  }

  /** Fixed server tick (20 Hz). Validates progress, emits race events. */
  update(dt) {
    if (this.phase !== 'racing') return;
    this.raceClock += dt;
    for (const car of this.cars.values()) {
      if (car.left || car.finished || car.dnf) continue;
      const p = this.track.worldToTrack(car.x, car.z);
      car.s = p.s;
      car.lateral = p.lateral;
      const events = car.tracker.update(p.s, p.lateral, { laps: RACE.laps });
      for (const e of events) {
        if (e.type === 'cp') {
          this.io.to(this.lobbyId).emit('race:cp', { id: car.id, cp: e.cp });
        } else if (e.type === 'lap') {
          car.lastLap = this.raceClock;
          const lapTime = this._lapTime(car, e.lap);
          car.bestLap = Math.min(car.bestLap, lapTime);
          this.io.to(this.lobbyId).emit('race:lap', {
            id: car.id,
            lap: e.lap,
            lapTime,
            best: car.bestLap,
          });
          if (e.lap >= RACE.laps) {
            // race complete for this car
            car.finished = true;
            car.finishTime = this.raceClock;
            car.place = ++this.finishOrder;
            if (this._firstFinishTime == null) this._firstFinishTime = this.raceClock;
            this.io.to(this.lobbyId).emit('race:finish', {
              id: car.id,
              place: car.place,
              time: car.finishTime,
              name: car.name,
            });
          }
        }
      }
    }
    this._bumpCars(dt);
    this._watchDnf();
    this.updateStandings();
    if (this.isOver()) this.phase = 'done';
  }

  _lapTime(car, lap) {
    // Time since the previous lap line (lap 1 measured from the green light).
    const t = lap === 1 ? this.raceClock : this.raceClock - (car._lapStart ?? 0);
    car._lapStart = this.raceClock;
    return t;
  }

  updateStandings() {
    const order = [...this.cars.values()].sort(compareProgress);
    order.forEach((c, i) => {
      if (!c.finished && !c.dnf) c.place = i + 1;
    });
  }

  isOver() {
    const active = [...this.cars.values()].filter((c) => !c.left);
    if (active.length === 0) return true;
    if (this.raceClock > this.duration) return true;
    if (active.every((c) => c.finished)) return true;
    // Everyone is now either across the line or retired (DNF) - the cars
    // that never moved after the winner are done, nobody is still racing.
    if (active.every((c) => c.finished || c.dnf)) return true;
    // Everyone still able to cross has a grace window after the winner.
    return this._firstFinishTime != null && this.raceClock > this._firstFinishTime + FINISH_GRACE_S;
  }

  /* ------------------------------------------------ car-to-car contact */

  /**
   * Car-vs-car contact (server-authoritative, equal for both sides):
   * every pair of non-left cars is tested as oriented boxes; an overlap
   * resolves into one impulse per car along the contact normal - equal
   * masses, partial restitution, capped magnitude, with a minimum
   * separation push so parked piles never interpenetrate. The impulses are
   * broadcast once per pair cooldown; each client applies only its own.
   */
  _bumpCars(dt) {
    for (const [key, cd] of this._pairCd) {
      const next = cd - dt;
      if (next <= 0.001) this._pairCd.delete(key);
      else this._pairCd.set(key, next);
    }
    const cars = [...this.cars.values()].filter((c) => !c.left);
    for (let i = 0; i < cars.length; i++) {
      for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i];
        const b = cars[j];
        // cheap broad phase before the oriented-box test
        if (Math.hypot(b.x - a.x, b.z - a.z) > 2 * (BUMP.halfLength + BUMP.halfWidth)) continue;
        const hit = obbOverlap(a, b);
        if (!hit) continue;
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (this._pairCd.has(key)) continue;
        this._pairCd.set(key, BUMP.cooldown);

        // n points from a to b (unit, world frame)
        const { nx, nz } = hit;
        const wa = worldVel(a);
        const wb = worldVel(b);
        // closing speed along the normal (positive = driving into each other)
        const closing = (wa.x - wb.x) * nx + (wa.z - wb.z) * nz;
        let jm = closing > 1 ? (1 + BUMP.restitution) * closing / 2 : BUMP.sepPush;
        jm = Math.min(jm, BUMP.impulseCap);

        const jaX = -jm * nx;
        const jaZ = -jm * nz;
        const jbX = jm * nx;
        const jbZ = jm * nz;
        this.io.to(this.lobbyId).emit('race:bump', {
          a: a.id,
          b: b.id,
          jax: +jaX.toFixed(2),
          jaz: +jaZ.toFixed(2),
          jbx: +jbX.toFixed(2),
          jbz: +jbZ.toFixed(2),
          sev: +Math.max(closing, 0).toFixed(2),
        });
      }
    }
  }

  /**
   * DNF watch: after the winner is decided, a car that has not moved at all
   * (no position delta, no reported speed) for dnfStationaryS is retired -
   * it gets a DNF in the final classification instead of a place, and once
   * every remaining car is finished or DNF the race ends for everyone.
   */
  _watchDnf() {
    if (this._firstFinishTime == null) return;
    if (this.raceClock <= this._firstFinishTime + DNF_AFTER_WIN) return;
    for (const car of this.cars.values()) {
      if (car.left || car.finished || car.dnf) continue;
      if (this.raceClock - car.lastMovedAt > DNFS) {
        car.dnf = true;
        this.io.to(this.lobbyId).emit('race:dnf', { id: car.id, name: car.name });
      }
    }
  }

  onPlayerLeft(id) {
    const car = this.cars.get(id);
    if (!car) return;
    car.left = true;
    this.updateStandings();
  }

  /* ------------------------------------------------------------ outputs */

  /** Compact dynamic payload for world:snapshot.g (20 Hz). */
  snapshot() {
    const cars = [];
    for (const c of this.cars.values()) {
      if (c.left) continue;
      cars.push({
        id: c.id,
        x: +c.x.toFixed(2),
        y: +c.y.toFixed(2),
        z: +c.z.toFixed(2),
        yaw: +c.yaw.toFixed(3),
        vx: +c.vx.toFixed(2),
        vz: +c.vz.toFixed(2),
        lap: c.tracker.lap,
        cp: c.tracker.nextCp,
        s: +c.s.toFixed(1), // lap progress [m] for the HUD timing gaps
        pos: c.place,
        fin: c.finished ? 1 : 0,
        dnf: c.dnf ? 1 : 0,
        ft: c.finishTime,
        best: Number.isFinite(c.bestLap) ? +c.bestLap.toFixed(2) : null,
        last: c.lastLap != null ? +c.lastLap.toFixed(2) : null,
        dr: c.drift,
        ai: c.air,
      });
    }
    return { racing: 1, ph: this.phase, laps: RACE.laps, clock: +this.raceClock.toFixed(2), cars };
  }

  /** One-shot static payload for game:state (grid, track, roster). */
  staticData() {
    const players = [...this.cars.values()].map((c) => ({
      id: c.id,
      name: c.name,
      colorIndex: c.colorIndex,
    }));
    const grid = [...this.cars.values()].map((c) => this.track.gridSlot(c.slot));
    return {
      track: this.trackId,
      trackName: this.def.name,
      laps: RACE.laps,
      cpCount: this.track.checkpoints.length,
      players,
      grid,
      topSpeed: PHYSICS.sim.reportSpeedCap,
    };
  }

  /** The car record for movementStep (lobby player transform sync). */
  carFor(id) {
    return this.cars.get(id);
  }

  /** Final results ordered best-first: [{id, detail, dnf}]. */
  getResults() {
    const order = [...this.cars.values()]
      .filter((c) => !c.left)
      .sort(compareProgress);
    return order.map((c) => ({
      id: c.id,
      dnf: !!c.dnf,
      detail: c.dnf
        ? 'DNF'
        : c.finished
          ? `${fmt(c.finishTime)}${Number.isFinite(c.bestLap) ? ` · best lap ${fmt(c.bestLap)}` : ''}`
          : `Lap ${Math.min(c.tracker.lap + 1, RACE.laps)}/${RACE.laps}`,
    }));
  }
}

function compareProgress(a, b) {
  // Finished cars first (by finish time), then still-racing cars by
  // validated progress, retired (DNF) cars last.
  if (a.finished && b.finished) return a.finishTime - b.finishTime;
  if (a.finished) return -1;
  if (b.finished) return 1;
  if (a.dnf !== b.dnf) return a.dnf ? 1 : -1;
  const pa = a.tracker.lap * 10000 + a.s;
  const pb = b.tracker.lap * 10000 + b.s;
  return pb - pa;
}

/** Body-frame reported velocity -> world velocity [m/s]. */
function worldVel(car) {
  const c = Math.cos(car.yaw);
  const s = Math.sin(car.yaw);
  return {
    x: car.vx * c - car.vz * s,
    z: car.vx * s + car.vz * c,
  };
}

/**
 * Oriented-box overlap between two cars (half extents from the shared bump
 * config). Separating-axis test on the four box axes; returns the minimum
 * translation axis as a unit normal pointing a -> b, or null when separated.
 */
function obbOverlap(a, b) {
  const fa = { x: Math.cos(a.yaw), z: Math.sin(a.yaw) };
  const la = { x: -Math.sin(a.yaw), z: Math.cos(a.yaw) };
  const fb = { x: Math.cos(b.yaw), z: Math.sin(b.yaw) };
  const lb = { x: -Math.sin(b.yaw), z: Math.cos(b.yaw) };
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const axes = [fa, la, fb, lb];
  let best = Infinity;
  let nAxis = null;
  let nSign = 1;
  for (const ax of axes) {
    const ra = Math.abs(BUMP.halfLength * (fa.x * ax.x + fa.z * ax.z))
      + Math.abs(BUMP.halfWidth * (la.x * ax.x + la.z * ax.z));
    const rb = Math.abs(BUMP.halfLength * (fb.x * ax.x + fb.z * ax.z))
      + Math.abs(BUMP.halfWidth * (lb.x * ax.x + lb.z * ax.z));
    const d = dx * ax.x + dz * ax.z;
    const pen = ra + rb - Math.abs(d);
    if (pen <= 0) return null; // separated along this axis
    if (pen < best) {
      best = pen;
      nAxis = ax;
      nSign = d >= 0 ? 1 : -1;
    }
  }
  if (!nAxis) return null;
  const len = Math.hypot(nAxis.x, nAxis.z) || 1;
  return { nx: (nAxis.x / len) * nSign, nz: (nAxis.z / len) * nSign };
}

function fmt(sec) {
  if (!Number.isFinite(sec)) return '--:--';
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}
