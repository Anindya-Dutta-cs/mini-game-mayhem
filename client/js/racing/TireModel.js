// =============================================================================
// Tire model: simplified Pacejka magic formula + friction-ellipse combining.
//
//   F = D * sin(C * atan(B*x - E*(B*x - atan(B*x))))
//
// Lateral:   x = slip angle alpha [rad], force opposes the slip.
// Longitudinal: x = slip ratio kappa [-] (approximated from the desired axle
//            force through the axle stiffness, see VehiclePhysics).
//
// Combined grip uses the friction ellipse so braking, accelerating and
// cornering all draw from the same budget:
//
//   sqrt(Fx^2 + Fy^2) <= mu * Fz
//
// Shared module (client + server): no platform specific imports.
// =============================================================================
import { PHYSICS } from './physicsConfig.js';

const { lateral: LAT, longitudinal: LON } = PHYSICS.tires;

/** Magic formula core. x is the slip input, D the peak force magnitude. */
export function magicFormula(x, B, C, D, E) {
  const Bx = B * x;
  return D * Math.sin(C * Math.atan(Bx - E * (Bx - Math.atan(Bx))));
}

/**
 * Load-sensitive peak friction coefficient for one axle.
 * mu_eff = mu * (1 - loadSens * (Fz / FzNom - 1)), clamped to a sane range.
 */
export function effectiveMu(mu, Fz, FzNom) {
  const sens = PHYSICS.tires.loadSensitivity;
  const m = mu * (1 - sens * (Fz / Math.max(FzNom, 1) - 1));
  return Math.min(Math.max(m, mu * 0.6), mu * 1.25);
}

/**
 * Lateral tire force from a slip angle.
 * Convention: positive alpha (wheel pointed left of the velocity) produces a
 * force to the LEFT (positive), rotating the velocity toward the wheel
 * heading - a left steer turns the car left.
 * @param {number} alpha  slip angle [rad]
 * @param {number} Fz     vertical load on the axle [N]
 * @param {number} muEff  load-adjusted friction coefficient [-]
 * @param {number} gripMult grip multiplier (handbrake reduces rear grip)
 * @param {number} stiffMult stiffness multiplier (handbrake softens rear bite)
 * @returns {number} lateral force [N], positive to the left
 */
export function lateralForce(alpha, Fz, muEff, gripMult = 1, stiffMult = 1) {
  const D = muEff * Fz * gripMult;
  const raw = magicFormula(alpha * gripMult * stiffMult, LAT.B, LAT.C, D, LAT.E);
  return raw;
}

/**
 * Longitudinal tire force from a slip ratio.
 * @param {number} kappa slip ratio [-]
 * @param {number} Fz     vertical load on the axle [N]
 * @param {number} muEff  load-adjusted friction coefficient [-]
 * @returns {number} force [N] in the direction of the slip demand
 */
export function longitudinalForce(kappa, Fz, muEff) {
  const D = muEff * Fz;
  return magicFormula(kappa, LON.B, LON.C, D, LON.E);
}

/**
 * Combine longitudinal and lateral axle forces inside the friction ellipse.
 * If the demand exceeds mu*Fz both components are scaled onto the ellipse so
 * heavy braking eats cornering grip and hard cornering eats traction.
 * @returns {{fx:number, fy:number, use:number}} use = fraction of the ellipse consumed
 */
export function frictionEllipse(fxDesired, fyRaw, gripLimit) {
  const limit = Math.max(gripLimit, 1);
  const fx = Math.abs(fxDesired) > 1e-9 ? fxDesired : 0;
  const fy = Math.abs(fyRaw) > 1e-9 ? fyRaw : 0;
  const mag = Math.hypot(fx, fy);
  if (mag <= limit) return { fx, fy, use: mag / limit };
  const k = limit / mag;
  return { fx: fx * k, fy: fy * k, use: 1 };
}
