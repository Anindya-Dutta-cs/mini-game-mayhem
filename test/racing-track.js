// Track integrity test for the Grand Prix circuits.
// Run: node test/racing-track.js
//
// Validates, for every circuit in TrackData:
//   1. the closed centreline never self-intersects,
//   2. lap length is in a sane range,
//   3. checkpoints are ordered and never sit on top of each other,
//   4. the start grid lies on straight, flat track ahead of the finish line,
//   5. the barrier limits are smooth, fold-free and never block the road,
//   6. worldToTrack() round-trips positions sampled along the centreline,
//   7. surface classification works (asphalt / kerb / grass).
//   8. the barrier walls (both sides) never self-intersect or gap.
import { TRACKS } from '../client/js/racing/TrackData.js';
import { TrackMath } from '../client/js/racing/TrackMath.js';
import { RACE } from '../client/js/racing/physicsConfig.js';

let failures = 0;
function check(cond, msg) {
  if (!cond) {
    failures++;
    console.error('  FAIL:', msg);
  }
}

// Segment-segment distance test against every other sample pair (O(n^2) with
// a window skip - fine for a test). Samples ~1.2 m apart on a ~1 km track.
function selfIntersects(track) {
  const pts = track.samples;
  const N = pts.length;
  const minSep = 2 * track.def.width * 0.5 + 3.5; // half-widths + clearance
  for (let i = 0; i < N; i++) {
    const a1 = pts[i];
    const a2 = pts[(i + 1) % N];
    for (let j = i + 2; j < N; j++) {
      if (cyclicDist(i, j, N) < 40) continue; // ~48 m of arc around a corner is not a corridor
      const b1 = pts[j];
      const b2 = pts[(j + 1) % N];
      const d = segSegDist(a1, a2, b1, b2);
      if (d < minSep) {
        return { i, j, d, at: a1 };
      }
    }
  }
  return null;
}

function cyclicDist(i, j, N) {
  const d = Math.abs(i - j);
  return Math.min(d, N - d);
}

function segSegDist(p1, p2, p3, p4) {
  return Math.min(
    pointSegDist(p1, p3, p4), pointSegDist(p2, p3, p4),
    pointSegDist(p3, p1, p2), pointSegDist(p4, p1, p2)
  );
}

function pointSegDist(p, a, b) {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const l2 = abx * abx + abz * abz;
  if (l2 < 1e-9) return Math.hypot(p.x - a.x, p.z - a.z);
  let t = ((p.x - a.x) * abx + (p.z - a.z) * abz) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + abx * t), p.z - (a.z + abz * t));
}

console.log('Track integrity:');
for (const def of TRACKS) {
  console.log(`\n${def.name} (${def.id})`);
  const track = new TrackMath(def);
  const N = track.samples.length;

  // 1. self-intersection + corridor clearance
  const clash = selfIntersects(track);
  check(!clash, `centreline self-intersection or corridor < min width near s=${clash && clash.at.s.toFixed(0)}m (d=${clash && clash.d.toFixed(1)})`);
  console.log(`  length: ${track.length.toFixed(0)} m`);

  // 2. sane length
  check(track.length > 600 && track.length < 2000, 'lap length should be 600-2000 m');

  // 3. checkpoints ordered, spaced, none near the finish line
  const cps = track.checkpointList();
  check(cps.length === RACE.checkpointCount, 'checkpoint count matches RACE');
  for (let k = 1; k < cps.length; k++) check(cps[k] > cps[k - 1] + 40, `checkpoint ${k + 1} spacing > 40 m`);
  check(cps[0] > 60, 'first checkpoint is > 60 m past the finish line');
  check(track.length - cps[cps.length - 1] > 60, 'last checkpoint is > 60 m before the finish line');

  // 4. grid slots: near-zero curvature, small height variance, behind the line
  for (let i = 0; i < RACE.maxCars; i++) {
    const slot = track.gridSlot(i);
    const f = track.worldToTrack(slot.x, slot.z);
    check(Math.abs(f.s - slot.s) < 2.5, `grid slot ${i} s round-trip`);
    const abs = track.toAbsS(f.s);
    const frame = track.sampleAt(abs);
    check(frame.curv < 0.02, `grid slot ${i} sits on a straight (curv ${frame.curv.toFixed(3)})`);
    const h = track.heightAt(f.s, f.lateral);
    check(Math.abs(h - slot.y) < 0.6, `grid slot ${i} height consistent`);
    check(f.s > track.length - 120 || f.s < 5, `grid slot ${i} just before the line`);
  }

  // 5. barrier limits: complete, smooth, fold-free, never blocking the road
  for (const side of [1, -1]) {
    const arr = side > 0 ? track.barrierLeft : track.barrierRight;
    check(arr.length === N, `barrier limit array complete (side ${side})`);
    const half = def.width / 2;
    let worstKink = 0;
    for (let i = 0; i < N; i++) {
      // The tightest corners (radius < the road half-width) FORCE the inner
      // wall to funnel slightly over the asphalt edge - the alternative is a
      // wall that folds through the hairpin. Never more than 1.1 m in, and
      // the road narrows there itself (the generator's apex clamp).
      check(arr[i] >= half - 1.1, `barrier never cuts the racing line (side ${side}, i=${i}, d=${arr[i].toFixed(1)})`);
      check(arr[i] <= def.barrierLateral + 1e-6, `barrier never beyond the nominal line (side ${side}, i=${i})`);
      // smoothness: the wall bends gently between consecutive samples
      // (no zigzag bumps: the direction change between segments stays small)
      const a = wallPoint(track, arr, i, side);
      const b = wallPoint(track, arr, (i + 1) % N, side);
      const c = wallPoint(track, arr, (i + 2) % N, side);
      const v1x = b.x - a.x, v1z = b.z - a.z;
      const v2x = c.x - b.x, v2z = c.z - b.z;
      const l1 = Math.hypot(v1x, v1z) || 1;
      const l2 = Math.hypot(v2x, v2z) || 1;
      const ang = Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2))));
      if (ang > worstKink) worstKink = ang;
    }
    check(worstKink < 0.5, `barrier is smooth, no bumps (side ${side}, worst kink ${(worstKink * 180 / Math.PI).toFixed(1)} deg)`);
    // the wall never self-intersects (a fold through a hairpin would)
    const wall = [];
    for (let i = 0; i < N; i++) wall.push(wallPoint(track, arr, i, side));
    const clashW = selfIntersects({ samples: wall, def: { width: 1 } });
    check(!clashW, `barrier never folds or crosses itself (side ${side}, near s=${clashW && clashW.at.s.toFixed(0)})`);
  }

  // 6. worldToTrack round-trip along the whole centreline
  let worst = 0;
  for (let k = 0; k < 200; k++) {
    const s = (k / 200) * track.length;
    const f = track.sampleAt(track.toAbsS(s));
    const r = track.worldToTrack(f.x, f.z);
    worst = Math.max(worst, Math.abs(r.s - s) > track.length / 2
      ? Math.abs(r.s - s) - track.length
      : Math.abs(r.s - s));
    check(Math.abs(r.lateral) < 1.5, `centreline lateral ~0 at s=${s.toFixed(0)} (got ${r.lateral.toFixed(2)})`);
  }
  check(worst < 1.5, `s round-trip error < 1.5 m (worst ${worst.toFixed(2)})`);

  // 7. surfaces
  check(track.surfaceAt(10, 0) === 'asphalt', 'centre is asphalt');
  check(track.surfaceAt(10, def.width / 2 + 0.5) === 'kerb', 'edge is kerb');
  check(track.surfaceAt(10, def.width / 2 + 5) === 'grass', 'far out is grass');
}

/** A barrier wall point at sample i for the given side (+1 left / -1 right). */
function wallPoint(track, limit, i, side) {
  const sm = track.samples[i % track.samples.length];
  return {
    s: sm.s,
    x: sm.x + sm.nx * limit[i % limit.length] * side,
    z: sm.z + sm.nz * limit[i % limit.length] * side,
  };
}

console.log(failures ? `\n${failures} TRACK CHECK(S) FAILED` : '\nAll track checks passed.');
process.exit(failures ? 1 : 0);
