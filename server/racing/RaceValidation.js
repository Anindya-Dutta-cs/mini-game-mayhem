// =============================================================================
// RaceValidation - server-side input sanitation and anti-cheat for the
// Grand Prix mode. Pure functions, no state.
//
// Clients simulate their own car (for responsive controls) and report its
// state; the server NEVER trusts those reports for lap counting (it derives
// progress from positions itself) and clamps physically impossible reports
// so a hacked client cannot teleport or exceed the safety speed cap.
// =============================================================================
import { PHYSICS, RACE } from '../../client/js/racing/physicsConfig.js';

const CAP = PHYSICS.sim.reportSpeedCap;
const BOUND = 500; // world half-extent of any circuit [m]

/**
 * Coerce a client car-state report into safe numbers.
 * @returns {{x,y,z,yaw,vx,vz,drift,boost,air}|null} null when unusable
 */
export function sanitizeCarState(data) {
  if (!data || typeof data !== 'object') return null;
  const num = (v, lo, hi) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(lo, Math.min(hi, n));
  };
  const x = num(data.x, -BOUND, BOUND);
  const z = num(data.z, -BOUND, BOUND);
  const y = num(data.y, -8, 60);
  const yawRaw = num(data.yaw, -Math.PI * 4, Math.PI * 4);
  if (x === null || z === null || y === null || yawRaw === null) return null;
  let vx = num(data.vx, -CAP * 1.15, CAP * 1.15);
  let vz = num(data.vz, -CAP * 1.15, CAP * 1.15);
  if (vx === null) vx = 0;
  if (vz === null) vz = 0;
  return {
    x, y, z,
    yaw: ((yawRaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2),
    vx, vz,
    drift: data.dr === 1 || data.dr === true ? 1 : 0,
    boost: data.bo === 1 || data.bo === true ? 1 : 0,
    air: data.ai === 1 || data.ai === true ? 1 : 0,
  };
}

/**
 * Anti-teleport: the report may move at most `maxStep` metres from the last
 * accepted position. Anything further is clamped onto that circle (the car
 * keeps its direction of travel but loses the impossible jump).
 * @returns {{x:number, z:number, y:number, clamped:boolean}}
 */
export function antiTeleport(prev, next, maxStep) {
  if (!prev) return { x: next.x, z: next.z, y: next.y, clamped: false };
  const dx = next.x - prev.x;
  const dz = next.z - prev.z;
  const d = Math.hypot(dx, dz);
  if (d <= maxStep) return { x: next.x, z: next.z, y: next.y, clamped: false };
  const k = maxStep / d;
  return {
    x: prev.x + dx * k,
    z: prev.z + dz * k,
    y: Math.max(prev.y - 1, Math.min(prev.y + 3, next.y)),
    clamped: true,
  };
}

/** Maximum plausible step since the last accepted report [m]. */
export function maxReportStep(elapsedSeconds = 0.075) {
  return CAP * 1.15 * elapsedSeconds + 1.2; // travel time + small tolerance
}

/** Hard participant cap for one race. */
export function carCap() {
  return RACE.maxCars;
}
