// =============================================================================
// Grand Prix vehicle physics configuration.
//
// Every tunable parameter of the racing simulation lives here so the driving
// feel can be adjusted without touching simulation code. Values are a
// fictional, F1-INSPIRED setup chosen for an enjoyable racing experience -
// they are NOT real Formula 1 specifications. Units are given per entry.
//
// This module is shared by the client (simulation) and the server
// (sanity limits), so it must stay free of browser/node specific imports.
// =============================================================================

export const PHYSICS = {
  // ---- fixed-step simulation ------------------------------------------------
  // The simulation runs on a fixed timestep with an accumulator so physics
  // is frame-rate independent (rendered frames interpolate between steps).
  sim: {
    hz: 120,          // physics steps per second [1/s]
    maxSubSteps: 8,   // accumulator cap per rendered frame (spiral-of-death guard)
    maxFrameDt: 0.25, // largest frame delta accepted into the accumulator [s]
    // Server sanity bound for reported car speeds (anti-cheat) [m/s]
    reportSpeedCap: 118,
  },

  // ---- vehicle body ---------------------------------------------------------
  vehicle: {
    mass: 752,        // total mass [kg]
    yawInertia: 1150, // moment of inertia about the vertical (yaw) axis [kg m^2]
    cgToFrontAxle: 1.65, // distance CG -> front axle [m]  ("a")
    cgToRearAxle: 1.75,  // distance CG -> rear axle [m]    ("b")
    wheelbase: 3.4,   // a + b [m]
    trackWidth: 1.62, // distance between left/right wheel centres [m]
    cgHeight: 0.31,   // centre of gravity height above ground [m]
  },

  // ---- longitudinal ---------------------------------------------------------
  engine: {
    // Power-limited traction model: F = P / max(v, minPowerSpeed), capped by
    // launchForceCap (traction limited start). Gear-independent by design;
    // gears exist as a cosmetic display only (see cosmetic below).
    maxPower: 430000,    // peak engine power [W]
    minPowerSpeed: 7,    // speed below which force is capped instead [m/s]
    launchForceCap: 16500, // max drive force at low speed [N]
    reversePower: 70000, // reverse gear power [W]
    reverseForceCap: 12000, // max reverse drive force [N]
    reverseTopSpeed: 9, // reverse is cut off above this speed [m/s]
    reverseEngageSpeed: 0.6, // brake turns into reverse below this speed [m/s]
  },
  brakes: {
    maxForce: 33000,    // total brake force at full input [N]
    frontBalance: 0.58, // fraction of braking on the front axle [0..1]
  },
  rolling: {
    crr: 0.013,         // rolling resistance coefficient [-]  F = crr * Fz
  },

  // ---- aerodynamics ---------------------------------------------------------
  aero: {
    rho: 1.225,         // air density [kg/m^3]
    dragCd: 0.70,       // drag coefficient Cd [-]
    frontalArea: 1.5,   // frontal area A [m^2]
    // Downforce: F = 0.5 * rho * Cl * A * v^2, added to the axle loads.
    downforceCl: 3.1,   // lift (negative lift) coefficient Cl [-]
    aeroBalanceFront: 0.42, // fraction of downforce on the front axle [0..1]
    airborneDownforce: 0.02, // downforce multiplier while airborne [-]
  },

  // ---- tires -----------------------------------------------------------------
  tires: {
    // Base friction coefficients per surface (mu in sqrt(Fx^2+Fy^2) <= mu*Fz).
    muRoad: 1.90,       // dry asphalt [-]
    muKerb: 1.45,       // rumble strips [-]
    muGrass: 0.55,      // off track [-]
    // Load sensitivity: peak mu shrinks as the axle load rises above its
    // nominal value (mu_eff = mu * (1 - sens * (Fz/FzNom - 1))).
    loadSensitivity: 0.10,
    // Simplified Pacejka magic formula shape factors (F = D sin(C atan(Bx - E(Bx - atan(Bx))))).
    lateral:   { B: 9.0,  C: 1.53, E: 0.90 },  // x = slip angle [rad]
    longitudinal: { B: 13.0, C: 1.62, E: 0.974 }, // x = slip ratio [-]
    // Longitudinal slip ratio is approximated from the DESIRED axle force
    // (kappa = F_desired / Ckappa, Ckappa = B*C*D per axle), which makes
    // excessive demand saturate/past-peak like real wheelspin or lockup.
    slipRatioMax: 0.9,  // clamp on the slip input [-]
  },

  // ---- steering ---------------------------------------------------------------
  steering: {
    maxSteerRad: 0.42,      // front wheel angle at standstill [rad] (~24 deg)
    // Speed-sensitive steering: dMax(v) = maxSteerRad / (1 + (v/vRef)^exp).
    speedRef: 32,           // speed where steering authority halves [m/s]
    reductionExp: 1.35,     // how aggressively authority falls with speed [-]
    steerRate: 3.4,         // rate the wheel turns toward input [rad/s]
    steerReturnRate: 5.2,   // rate the wheel returns to centre [rad/s]
  },

  // ---- drift / handbrake (SPACE) ----------------------------------------------
  // Rear grip is reduced smoothly while SPACE is held; the slide itself
  // emerges from the tire model and yaw dynamics, never from a scripted yaw.
  drift: {
    rearGripMult: 0.62,     // rear lateral grip multiplier while held [-]
    rearStiffnessMult: 0.55,// rear lateral stiffness multiplier while held [-]
    frontGripMult: 0.85,    // front grip trim while held (tames snap spin, keeps countersteer) [-]
    handbrakeForce: 8000,   // extra rear retardation while held [N]
    engageRate: 7.0,        // rear grip reduction rate [1/s]
    releaseRate: 1.9,       // progressive grip regain rate [1/s]
    // Beginner assist: soft yaw-rate limiter + damping while sliding so the
    // car does not swap ends instantly. Set both 0 for raw handling.
    assistYawDamp: 0.35,    // yaw damping strength [0..1]
    assistSideslipGate: 0.16, // sideslip angle where damping fully engages [rad]
    assistYawLimit: 2.2,    // soft |yaw rate| cap while handbraking [rad/s]
    releaseStability: 0.55, // gentle sideslip decay while grip regains [1/s]
    // Drift assist (release): with the handbrake released and the car still
    // sideways, rotate the nose back toward the velocity direction at a
    // limited rate and bleed the yaw momentum - a smooth, rate-limited
    // recovery instead of a snap or a stuck donut. Set 0 for raw handling.
    releaseYawRate: 2.6,    // nose-to-velocity rotation rate [rad/s at full slip]
    releaseYawDamp: 3.6,    // yaw rate bleed while realigning [1/s]
    // Sideways tire scrub: above ~14 deg of sideslip the sliding tires
    // bleed extra energy, decaying the slide (and some speed) so huge
    // uncontrolled slides settle instead of becoming a permanent donut.
    slideDamp: 2.4,         // lateral velocity decay while sliding [1/s]
    slideScrub: 0.28,       // forward speed scrub while sliding [1/s]
  },

  // ---- airborne (crash flips / landings) ----------------------------------------
  airborne: {
    gravity: 9.81,          // [m/s^2]
    yawDamp: 1.6,           // yaw rate decay while airborne [1/s]
    landImpactSafe: 4.5,    // vertical landing speed with no penalty [m/s]
    landImpactHard: 11.0,   // vertical landing speed with maximum penalty [m/s]
    landSpeedLossMax: 0.30,  // fraction of speed lost on the hardest landing [-]
  },

  // ---- walls & barriers ----------------------------------------------------------
  // The whole kart is a hitbox of body sample points; contacts resolve as
  // rigid-body impulses at the deepest point. Light skims wobble the kart
  // (it loses balance, not its speed); head-on slams crash it into a flip.
  wall: {
    margin: 0.12,           // clearance kept between the kart body and the barrier [m]
    restitution: 0.38,       // normal bounce on a wall impact [-]
    scrapeLoss: 0.045,      // tangential speed fraction lost per second while grinding [-/s]
    skimSpeedLoss: 0.05,    // one-time forward speed loss on a skim (severity-scaled) [-]
    crashSpeed: 12.0,       // closing speed that counts as a crashing slam [m/s]
    crashFrontal: 0.65,     // how nose-on the hit must be for the flip (fwd . into-wall) [-]
    crashSpeedKeep: 0.22,   // forward speed kept through a crash [-]
    crashBounce: 0.35,      // restitution of the crash bounce, applied to the POST-scrub speed [-]
    crashSpin: 2.6,         // tumble yaw rate [rad/s]
    crashDuration: 1.15,    // time the kart stays crashed / tumbling [s]
    crashPop: 3.2,          // vertical pop that throws the kart into the flip [m/s]
    crashCooldown: 0.9,     // no second crash trigger within this window [s]
    wobbleMin: 0.45,        // closing speed where a skim starts to wobble [m/s]
    wobbleMax: 8.0,         // closing speed mapping to full wobble amplitude [m/s]
    wobbleDuration: 0.9,   // base balance-loss duration [s]
    wobbleGripLoss: 0.22,   // grip reduction at full wobble [-]
    unstickAfter: 1.5,      // standstill-by-the-wall time before the marshal nudge [s]
    unstickYawRate: 1.6,    // nose-to-tangent rotation rate of the nudge [rad/s]
    unstickNudge: 0.7,      // walk-it-off-the-wall nudge speed [m/s]
    unstickNear: 3.5,       // how close to the barrier counts as "by the wall" [m]
  },

  // ---- car-to-car contact (server-authoritative, shared with the client) ----
  // Two karts overlapping (oriented-box test) trade an impulse along the
  // contact normal: equal masses, partial restitution, capped magnitude. A
  // stationary pile still gets the minimum separation push so cars never
  // interpenetrate on the grid or in a parking shunt.
  bump: {
    halfLength: 2.2,      // oriented-box half length of a car body [m]
    halfWidth: 0.95,      // oriented-box half width of a car body [m]
    restitution: 0.32,    // car-to-car restitution [-]
    cooldown: 0.45,      // per-pair event cooldown [s]
    impulseCap: 12,       // max velocity change delivered to one car [m/s]
    sepPush: 1.6,         // minimum separation impulse while overlapped [m/s]
  },

  // ---- cosmetic gearbox (display only, physics stay gear-independent) -----------
  cosmetic: {
    gears: [0, 13, 22, 32, 43, 55, 68, 81, 96], // upshift speeds [m/s]
    rpmMin: 0.28, // idle rpm bar fraction
  },
};

// ---- race rules (shared by client UI and server validation) -----------------
export const RACE = {
  laps: 5,               // laps per race (fixed by design)
  checkpointCount: 8,    // ordered checkpoints per lap (finish line excluded)
  maxCars: 8,            // hard player cap per race (= lobby cap)
  gridRowGap: 8,         // longitudinal distance between grid rows [m]
  gridLateral: 3.0,      // left/right column offset of the grid [m]
  countdown: 3,          // seconds of the 3..1 countdown
  finishAheadTime: 0.35, // grace: crossing the line slightly before GO still counts... no - laps only count while racing (kept for future use)
  // DNF watch: once the winner is decided, a car that has not moved at all
  // for this long is retired (DNF) instead of being ranked by progress -
  // and once every remaining car is finished or DNF the race ends for
  // everyone (back to the lobby with the final scoreboard).
  dnfStationaryS: 5.0,   // standstill that counts as "not moving at all" [s]
  dnfAfterWinnerS: 1.5,  // settle time after the winner before DNFs fire [s]
};

// Convenience derived values used in several modules.
export const AERO = {
  get dragArea() { return PHYSICS.aero.dragCd * PHYSICS.aero.frontalArea; },        // Cd*A [m^2]
  get downforceArea() { return PHYSICS.aero.downforceCl * PHYSICS.aero.frontalArea; }, // Cl*A [m^2]
};
