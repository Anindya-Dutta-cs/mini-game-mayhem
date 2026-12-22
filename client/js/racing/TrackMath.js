// =============================================================================
// TrackMath - closed-circuit spatial math shared by client and server.
//
// Turns a TrackData definition into a uniformly resampled arc-length
// parameterised centreline with:
//   - sampleAt(s)        position/tangent frame at distance s
//   - worldToTrack(x, z) nearest centreline projection (continuous across
//                        samples - no per-sample stairsteps) via a spatial grid
//                        -> { s (relative to the finish line), lateral, y }
//   - heightAt(s, lat)   ground height (the circuit elevation profile)
//   - surfaceAt(s, lat)  'asphalt' | 'kerb' | 'grass'
//   - barrierLeft/Right + barrierLimitAt(s, side)
//                        smooth per-side barrier distance. The inside of every
//                        corner pulls in below the centreline radius so the
//                        offset wall can never fold through a hairpin - the
//                        barrier has no gaps, notches or bumps anywhere.
//   - checkpoint s values for ordered validation
//
// s values are "race distance": 0 at the start/finish line, growing in the
// racing direction, wrapping at this.length.
//
// Pure math, no THREE and no DOM: runs in the browser and in Node.
// =============================================================================
import { PHYSICS, RACE } from './physicsConfig.js';

const SEG_SAMPLES = 22; // dense samples per control-point segment

export class TrackMath {
  /** @param {object} def a TRACKS entry from TrackData.js */
  constructor(def) {
    this.def = def;
    this.buildCurve();
    this.buildGrid();
    this.buildBarriers();
    this.buildCheckpoints();
  }

  /* ------------------------------------------------ curve + resampling */

  buildCurve() {
    const pts = defPoints(this.def);
    const n = pts.length;
    // Closed centripetal-ish Catmull-Rom: uniform parameterisation with
    // reasonably spaced control points gives smooth, non-overshooting arcs.
    const dense = [];
    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      for (let j = 0; j < SEG_SAMPLES; j++) {
        dense.push(centripetalCR(p0, p1, p2, p3, j / SEG_SAMPLES));
      }
    }
    // cumulative arc length of the dense polyline
    const cum = [0];
    for (let i = 1; i <= dense.length; i++) {
      const a = dense[i - 1];
      const b = dense[i % dense.length];
      cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.z - a.z));
    }
    this.length = cum[dense.length];

    // uniform resample (~1.2 m spacing)
    const count = Math.max(240, Math.min(1600, Math.round(this.length / 1.2)));
    this.samples = [];
    this.sStep = this.length / count;
    let di = 0;
    for (let k = 0; k < count; k++) {
      const s = k * this.sStep;
      while (di < dense.length - 1 && cum[di + 1] < s) di++;
      const t = (s - cum[di]) / Math.max(cum[di + 1] - cum[di], 1e-9);
      const a = dense[di];
      const b = dense[(di + 1) % dense.length];
      this.samples.push({
        s,
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
    // tangents (unit, racing direction) and curvature magnitude
    const N = this.samples.length;
    for (let i = 0; i < N; i++) {
      const p = this.samples[(i - 2 + N) % N];
      const q = this.samples[(i + 2) % N];
      let tx = q.x - p.x;
      let tz = q.z - p.z;
      const len = Math.hypot(tx, tz) || 1;
      tx /= len;
      tz /= len;
      const sm = this.samples[i];
      sm.tx = tx;
      sm.tz = tz;
      sm.nx = -tz; // normal = left of travel
      sm.nz = tx;
    }
    for (let i = 0; i < N; i++) {
      // Circumscribed-circle curvature through three neighbouring samples:
      // kappa = 2*|cross(b-a, c-a)| / (|b-a| |c-a| |c-b|)  (robust on straights)
      const a = this.samples[(i - 1 + N) % N];
      const b = this.samples[i];
      const c = this.samples[(i + 1) % N];
      const cross = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
      const l1 = Math.hypot(b.x - a.x, b.z - a.z);
      const l2 = Math.hypot(c.x - b.x, c.z - b.z);
      const l0 = Math.hypot(c.x - a.x, c.z - a.z);
      const denom = l1 * l2 * l0;
      b.curv = denom > 1e-9 ? Math.abs(2 * cross) / denom : 0;
    }
    // finish line offset
    this.finishOffset = this.def.finishS * this.length;
  }

  /* ------------------------------------------------ spatial grid */

  buildGrid() {
    this.cell = Math.max(this.def.width * 2, 16);
    this.grid = new Map();
    this.samples.forEach((sm, i) => {
      const key = cellKey(Math.floor(sm.x / this.cell), Math.floor(sm.z / this.cell));
      let arr = this.grid.get(key);
      if (!arr) this.grid.set(key, (arr = []));
      arr.push(i);
    });
  }

  /** Nearest sample search (widening rings, always terminates). */
  nearestSample(x, z) {
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    let best = -1;
    let bestD2 = Infinity;
    for (let ring = 0; ring < 40; ring++) {
      for (let i = -ring; i <= ring; i++) {
        for (let j = -ring; j <= ring; j++) {
          if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
          for (const idx of this.grid.get(cellKey(cx + i, cz + j)) || []) {
            const sm = this.samples[idx];
            const d2 = (sm.x - x) ** 2 + (sm.z - z) ** 2;
            if (d2 < bestD2) { bestD2 = d2; best = idx; }
          }
        }
      }
      // anything in a further ring is at least ring * cell away
      if (best >= 0 && bestD2 <= (ring * this.cell) ** 2) break;
    }
    return Math.max(best, 0);
  }

  /* ------------------------------------------------ s helpers */

  wrap(s) {
    const L = this.length;
    return ((s % L) + L) % L;
  }
  /** Convert absolute spline s to race s (0 at the finish line). */
  toRaceS(absS) {
    return this.wrap(absS - this.finishOffset);
  }
  /** Race s -> absolute spline s. */
  toAbsS(raceS) {
    return this.wrap(raceS + this.finishOffset);
  }

  /** Interpolated frame at absolute spline distance. */
  sampleAt(absS) {
    const s = this.wrap(absS);
    const f = s / this.sStep;
    const i = Math.floor(f) % this.samples.length;
    const j = (i + 1) % this.samples.length;
    const t = f - Math.floor(f);
    const a = this.samples[i];
    const b = this.samples[j];
    return {
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      y: a.y + (b.y - a.y) * t,
      tx: a.tx + (b.tx - a.tx) * t,
      tz: a.tz + (b.tz - a.tz) * t,
      nx: a.nx + (b.nx - a.nx) * t,
      nz: a.nz + (b.nz - a.nz) * t,
      curv: a.curv + (b.curv - a.curv) * t,
    };
  }

  /**
   * Project a world position onto the circuit. Continuous across samples:
   * the point is projected onto the actual centreline SEGMENT, so s and
   * lateral are smooth (no 1.2 m stairsteps while grinding along a wall).
   * @returns {{s:number, lateral:number, y:number, curv:number, idx:number}}
   *          s is race distance (0 at the finish line).
   */
  worldToTrack(x, z) {
    const N = this.samples.length;
    const idx = this.nearestSample(x, z);
    // Project onto the two segments adjacent to the nearest sample.
    let best = null;
    for (const i0 of [(idx - 1 + N) % N, idx]) {
      const a = this.samples[i0];
      const b = this.samples[(i0 + 1) % N];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const l2 = abx * abx + abz * abz;
      if (l2 < 1e-9) continue;
      let t = ((x - a.x) * abx + (z - a.z) * abz) / l2;
      t = Math.max(0, Math.min(1, t));
      const qx = a.x + abx * t;
      const qz = a.z + abz * t;
      const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
      if (!best || d2 < best.d2) best = { a, b, t, d2 };
    }
    const { a, b, t } = best;
    // interpolated normal (renormalised - adjacent normals differ on corners)
    let nx = a.nx + (b.nx - a.nx) * t;
    let nz = a.nz + (b.nz - a.nz) * t;
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl;
    nz /= nl;
    const lateral = (x - (a.x + (b.x - a.x) * t)) * nx + (z - (a.z + (b.z - a.z) * t)) * nz;
    const s = this.toRaceS(a.s + t * this.sStep);
    return {
      s,
      lateral,
      y: a.y + (b.y - a.y) * t,
      curv: a.curv + (b.curv - a.curv) * t,
      idx,
    };
  }

  /* ------------------------------------------------ ground + surfaces */

  /** Ground height at race s (the circuit elevation profile, same across
   *  the road width). The lateral parameter is kept for API compatibility. */
  heightAt(s, lateral) {
    void lateral;
    return this.sampleAt(this.toAbsS(s)).y;
  }

  /** Barrier distance from the centreline at absolute spline distance s.
   *  side: +1 = left of travel, -1 = right of travel. Interpolated, so the
   *  limit the physics clamps against is exactly as smooth as the mesh. */
  barrierLimitAt(absS, side) {
    const N = this.samples.length;
    const f = this.wrap(absS) / this.sStep;
    const i = Math.floor(f) % N;
    const j = (i + 1) % N;
    const t = f - Math.floor(f);
    const arr = side >= 0 ? this.barrierLeft : this.barrierRight;
    return arr[i] + (arr[j] - arr[i]) * t;
  }

  /** Smooth fold-free barrier limits for both sides (taut string under a
   *  curvature ceiling). See the block comment inside for the reasoning. */
  buildBarriers() {
    const N = this.samples.length;
    const def = this.def;
    const B = def.barrierLateral;
    const half = def.width / 2;

    // 1. Eroded corner radius: the windowed MINIMUM of the local radius.
    //    Single-sample curvature spikes (the spline wobbles on the esses)
    //    cannot punch notches into the wall, and real dips widen into clean
    //    plateaus that a smooth wall can follow.
    const W = 3;
    const rEff = new Array(N);
    for (let i = 0; i < N; i++) {
      let m = Infinity;
      for (let k = -W; k <= W; k++) {
        const r = 1 / Math.max(this.samples[(i + k + N) % N].curv, 1e-6);
        if (r < m) m = r;
      }
      rEff[i] = m;
    }

    // 2. Inner-side ceiling: an offset band folds when its distance passes
    //    the centreline radius, so the inner wall must pull in below the
    //    (eroded) radius - but never inside the road's own apex narrowing.
    const ceiling = new Array(N);
    for (let i = 0; i < N; i++) {
      const roadHalf = Math.min(half, Math.max(2.2, rEff[i] - 0.5));
      ceiling[i] = Math.min(B, Math.max(roadHalf + 0.2, rEff[i] - 0.35));
    }

    // 3. Turn side: +1 when the corner bends toward +normal (left of travel);
    //    the pull-in only applies to the side that is the INSIDE of a corner.
    const turn = new Array(N);
    for (let i = 0; i < N; i++) {
      const p = this.samples[(i - 3 + N) % N];
      const q = this.samples[(i + 3) % N];
      const sm = this.samples[i];
      turn[i] = Math.sign((q.tx - p.tx) * sm.nx + (q.tz - p.tz) * sm.nz) || 1;
    }

    // 4. Taut string under the ceiling: relax each limit toward the straight
    //    line between its neighbours, clamped to the ceiling, until it
    //    converges. The result is the smoothest wall profile that still
    //    cannot fold through a corner: straight walls meeting at clean
    //    corners, with no dropped points, notches or zigzags anywhere.
    const d = [new Array(N).fill(B), new Array(N).fill(B)];
    const cap = [new Array(N), new Array(N)];
    for (let i = 0; i < N; i++) {
      cap[0][i] = turn[i] > 0 ? ceiling[i] : B; // left side
      cap[1][i] = turn[i] < 0 ? ceiling[i] : B; // right side
    }
    for (let it = 0; it < 400; it++) {
      for (let s = 0; s < 2; s++) {
        const arr = d[s];
        const c = cap[s];
        for (let i = 0; i < N; i++) {
          const lap = 0.5 * (arr[(i - 1 + N) % N] + arr[(i + 1) % N]);
          arr[i] = lap < c[i] ? lap : c[i];
        }
      }
    }
    this.barrierLeft = d[0];
    this.barrierRight = d[1];
  }

  surfaceAt(s, lateral) {
    const half = this.def.width / 2;
    const a = Math.abs(lateral);
    if (a <= half) return 'asphalt';
    if (a <= half + (this.def.kerbWidth || 1.7)) return 'kerb';
    return 'grass';
  }

  /** Friction coefficient multiplier at a surface (1 = asphalt grip). */
  surfaceMu(surface) {
    const T = PHYSICS.tires;
    if (surface === 'kerb') return T.muKerb / T.muRoad;
    if (surface === 'grass') return T.muGrass / T.muRoad;
    return 1;
  }

  /* ------------------------------------------------ checkpoints + grid */

  buildCheckpoints() {
    const n = RACE.checkpointCount;
    this.checkpoints = [];
    for (let k = 1; k <= n; k++) {
      this.checkpoints.push((k / (n + 1)) * this.length);
    }
  }

  /** Ordered checkpoint race-s values [s1 < s2 < ... < sN], finish at 0. */
  checkpointList() {
    return this.checkpoints;
  }

  /** Start grid slot i (0 = pole). Front row closest to the line. */
  gridSlot(i) {
    const row = Math.floor(i / 2);
    const side = i % 2 === 0 ? -1 : 1;
    const back = 14 + row * RACE.gridRowGap; // distance behind the line [m]
    const s = this.wrap(this.length - back);
    const f = this.sampleAt(this.toAbsS(s));
    return {
      s,
      lateral: side * RACE.gridLateral,
      x: f.x + f.nx * (side * RACE.gridLateral),
      z: f.z + f.nz * (side * RACE.gridLateral),
      yaw: Math.atan2(f.tz, f.tx),
      y: f.y,
    };
  }
}

/* ------------------------------------------------ helpers */

function defPoints(def) {
  return def.points.map((p) => ({ x: p[0], z: p[1], y: p[2] }));
}

function cellKey(cx, cz) {
  return cx + ',' + cz;
}
/**
 * Centripetal Catmull-Rom spline between p1 and p2 (t in [0,1]).
 * Centripetal parameterisation avoids cusps, loops and kinks with uneven
 * control point spacing - essential for tight hairpins next to long straights.
 */
function centripetalCR(p0, p1, p2, p3, t) {
  const dt0 = Math.pow(dist2(p0, p1), 0.25);
  const dt1 = Math.pow(dist2(p1, p2), 0.25);
  const dt2 = Math.pow(dist2(p2, p3), 0.25);
  const safe = (v) => Math.max(v, 1e-4);
  const t0 = 0;
  const t1 = t0 + safe(dt0);
  const t2 = t1 + safe(dt1);
  const t3 = t2 + safe(dt2);
  const tt = t1 + t * (t2 - t1);

  const out = { x: 0, z: 0, y: 0 };
  for (const key of ['x', 'z', 'y']) {
    const v0 = p0[key];
    const v1 = p1[key];
    const v2 = p2[key];
    const v3 = p3[key];
    const a1 = ((t1 - tt) / (t1 - t0)) * v0 + ((tt - t0) / (t1 - t0)) * v1;
    const a2 = ((t2 - tt) / (t2 - t1)) * v1 + ((tt - t1) / (t2 - t1)) * v2;
    const a3 = ((t3 - tt) / (t3 - t2)) * v2 + ((tt - t2) / (t3 - t2)) * v3;
    const b1 = ((t2 - tt) / (t2 - t0)) * a1 + ((tt - t0) / (t2 - t0)) * a2;
    const b2 = ((t3 - tt) / (t3 - t1)) * a2 + ((tt - t1) / (t3 - t1)) * a3;
    out[key] = ((t2 - tt) / (t2 - t1)) * b1 + ((tt - t1) / (t2 - t1)) * b2;
  }
  return out;
}

function dist2(a, b) {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}
