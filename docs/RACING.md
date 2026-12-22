# Grand Prix — the Formula-inspired racing mode

A 5-lap, up-to-8-player racing mini-game with original circuits, ramps, speed
boosts and a physics-based driving model inspired by Formula vehicle
dynamics. It plugs into the existing lobby: the host presses **Start Racing**
and the whole lobby races. Nothing about the party flow (wheel, playlists,
points) changes.

```
npm install
npm start
# open http://localhost:3000 in several tabs, create a lobby, invite, Start Racing
```

## Controls

| Key | Action |
| --- | --- |
| W | Accelerate (progressive) |
| S | Brake — and reverse when (nearly) stopped |
| A / D | Steer (speed-sensitive authority) |
| SPACE | Drift / handbrake (reduced rear grip → controlled oversteer) |
| F3 | Debug telemetry overlay |

## How it works

### Vehicle physics (the heart of it)

The car is a **dynamic bicycle model** integrated at a fixed 120 Hz timestep
with an accumulator (frame-rate independent, render frames interpolate
between physics steps):

- **Longitudinal** — power-limited engine `F = P/max(v, v_min)` capped at a
  launch-traction force, service brakes (58/42 front/rear), rolling
  resistance `Crr·Fz`, aerodynamic drag `½ρCdAv²`. Nothing ever "adds speed"
  directly; acceleration is always `ΣF/m`.
- **Downforce** — `½ρClAv²`, added to the axle loads with a configurable
  front/rear aero balance. It grows grip with speed (4 g+ fast corners) and
  is disabled (×0.02) while airborne.
- **Tires** — simplified **Pacejka magic formula**
  `F = D·sin(C·atan(Bx − E(Bx − atan(Bx))))` per axle, with separate slip
  angle (lateral) and slip-ratio (longitudinal) inputs, plus load
  sensitivity (peak μ falls as axle load rises).
- **Combined grip** — the **friction ellipse**
  `sqrt(Fx² + Fy²) ≤ μ·Fz`: braking eats cornering grip, cornering eats
  traction, and low-μ surfaces (kerbs 0.76×, grass 0.29×) make everything
  slide sooner.
- **Steering** — the wheel sets the front tire angle only; slip angles
  `αf = δ − atan((vy+a·r)/vx)`, `αr = −atan((vy−b·r)/vx)` develop the yaw
  rate through tire forces, so rotation builds progressively and the car
  understeers at the limit (front axle saturates first by setup).
- **Weight transfer** — `ΔFz = m·ax·h/L` shifts load braking→front,
  power→rear, feeding straight back into the tire loads.
- **Drift (SPACE)** — rear grip (0.62×) and rear stiffness (0.55×) decay
  smoothly, a handbrake force retards the rear, the front keeps grip so you
  can countersteer. The slide emerges from the model — no scripted yaw. On
  release grip returns progressively (1.9/s) with a rate-limited alignment
  assist (`drift.releaseYawRate`, set 0 for raw handling) so the car settles
  instead of snapping or donuting forever.
- **Airborne** — ramps are real rising-wedge terrain; at the crest the
  ground falls away faster than gravity, the car flies a ballistic arc (no
  tire forces, ~no downforce), and hard landings scrub speed.

Every tunable lives in **`client/js/racing/physicsConfig.js`** with units and
comments — see "Tuning" below.

### Tracks

Two original circuits (never copied from any real/licensed layout), defined
as centripetal Catmull-Rom control loops in `client/js/racing/TrackData.js`
and verified by tests to be non-self-intersecting:

- **Aurora Bay Circuit** (~857 m) — long start straight with a kicker ramp
  and a boost pad, fast T1, east-side climb into a summit hairpin, descent
  ramp, mid-south chicane, west-climb hairpin.
- **Vulcan Ridge Loop** (~820 m) — T1 hairpin-tight, long esses, ridge-line
  straight with the big leap, stadium hairpin, downhill esses.

Checkpoints are ordered s-gates (8 per lap); the finish line at s = 0 only
banks a lap when every checkpoint was crossed in order **on the track**.

### Multiplayer architecture

- Each client simulates its own car (client-side prediction = responsive
  controls) and reports `{x, y, z, yaw, vx, vz, drift, boost, air}` at 20 Hz.
- The **server never trusts lap claims**: it re-derives every car's progress
  from the reported positions with the same shared `LapTracker`
  (`client/js/racing/LapTracker.js`, imported by both sides), validates
  ordered checkpoints, and assigns positions.
- Anti-cheat: reports are sanitized, speed-capped, rate-limited (45 Hz) and
  anti-teleported (per-report step clamped to the plausible interval).
- Remote cars are interpolated from the 20 Hz authoritative snapshots; the
  local car softly reconciles toward the server (snap > 25 m, ease ≤ 10%/tick).
- One race per lobby (`server/racing/RaceLobbyManager.js`), max 8 cars, all
  events scoped to the lobby's socket room. Disconnects remove the car; the
  race ends when everyone finishes (or 25 s after the winner).
- The server runs the race logic on the existing fixed 20 Hz round tick.

### Module map

```
client/js/racing/           (shared with the server where noted)
  physicsConfig.js          all tunables, documented (shared)
  TireModel.js              Pacejka + friction ellipse (shared)
  VehiclePhysics.js         bicycle model, aero, transfer, drift, air (shared)
  TrackData.js              the two circuits (shared)
  TrackMath.js              spline/arc-length/height/surface/queries (shared)
  LapTracker.js             ordered checkpoint + lap validation (shared)
  TrackAdapter.js           physics terrain adapter: ground/boost/walls
  TrackManager.js           circuit cache
  VehicleController.js      input smoothing + fixed 120 Hz accumulator
  TrackGenerator.js         procedural Three.js circuit
  FormulaCar.js             placeholder F1 car, animated by the physics
  RacingCamera.js           chase cam (FOV/height/distance by speed)
  RacingHUD.js              lap/pos/timer/speed/gear/standings/leaderboard
  LapManager.js             client-side lap timing (same rules as the server)
  RacingGame.js             the mode controller
client/js/games/grand-prix.js   registry adapter (build/apply/reset)
server/racing/
  RaceValidation.js         sanitize + anti-cheat clamps
  RacingServer.js           authoritative race state, laps, standings
  RaceLobbyManager.js       one race per lobby, 8-car cap, isolation
server/mini-games/grand-prix.js  BaseGame adapter (movement: 'custom')
```

## Tuning the handling

All knobs are in `client/js/racing/physicsConfig.js`:

| Feel | Turn up | Turn down |
| --- | --- | --- |
| Straight-line speed | `engine.maxPower` | `aero.dragCd` |
| Cornering grip | `tires.muRoad` | `tires.loadSensitivity` |
| More understeer | `vehicle.cgToFrontAxle`↑ / `aero.aeroBalanceFront`↓ | — |
| Looser drift | `drift.rearGripMult`↓ | `drift.assistYawDamp`, `drift.assistYawLimit` |
| Snappier drift entry | `drift.engageRate`↑ | — |
| Faster recovery | `drift.releaseRate`, `drift.releaseYawRate` | `drift.slideDamp` |
| Easier launch | `engine.launchForceCap` | — |
| Bigger jumps | `TrackData.ramps[].height` | `airborne.landImpactHard` |
| Boost strength | `boost.force`, `boost.duration` | `boost.speedFactorCap` |

## Testing

```
npm run test:racing   # track integrity + physics suite + real-server multiplayer race
```

- `test/racing-track.js` — no self-intersections, sane lengths, ordered
  checkpoints, grid on straights, surface classification.
- `test/racing-physics.js` — acceleration, braking, reverse, steering at low
  and high speed, understeer, drift/countersteer/release, ramps/landing,
  boost re-entry rules, ordered-lap validation incl. cheating attempts,
  30 s random-input stability.
- `test/racing-race.js` — real server + 8 bot racers: grid, countdown,
  finishing order, checkpoint cutter and backwards crosser denied, mid-race
  disconnect cleanup, leaderboard, return to hub.

## Adding a circuit

Add an entry to `TRACKS` in `client/js/racing/TrackData.js`: a closed loop of
`[x, z, elevation]` control points (keep direction changes ≤ ~35° per point
so the centripetal spline stays smooth), `finishS` on a straight, and optional
`ramps`/`boosts` at s-fractions. The integrity test will refuse
self-intersecting layouts.

## Known limitations

- The car is a placeholder built from Three.js boxes until a custom vehicle
  GLB drops in (`client/js/racing/FormulaCar.js`).
- One car handles per client; no server-side full-vehicle simulation, so a
  modified client can drive "impossibly" within the anti-cheat clamps (laps
  and positions still cannot be faked).
- No slipstream, DRS, tire wear, fuel or damage systems — by design scope.
- Cosmetic gearbox only (physics are gear-independent as specced).
