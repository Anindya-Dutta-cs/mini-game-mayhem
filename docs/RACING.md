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
| SPACE / SHIFT | Drift / handbrake (reduced rear grip → controlled oversteer) |
| R | Reset the car onto the track centreline facing the racing direction |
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

### Walls, crashes & recovery

The barrier is a real collision partner: the whole kart body is a hitbox of
sample points, and contacts resolve as rigid-body impulses at the deepest
point (with the yaw torque arm):

- a light **skim** bounces off and throws the kart off balance (a decaying
  wobble it must catch) instead of dead-stopping;
- **grinding** along the wall only cancels the velocity digging into it plus
  a light scrape — the kart slides, it never sticks;
- a head-on **slam** crashes the kart: speed scrubs hard, the kart pops into
  a ballistic hop with a spin, tumbles dazed for ~1.2 s and then hands back
  control. The bounce is a restitution impulse computed from the
  **post-scrub** contact velocity, so the kart can never leave the wall
  faster than it arrived (a crash dissipates energy, it never creates it —
  `wall.crashBounce` in the config);
- a kart left **nose-jammed** at a standstill gets a marshal's nudge: after
  `wall.unstickAfter` seconds the nose eases onto the track tangent and a
  small nudge walks it off the wall — full throttle always has somewhere to
  go;
- **R** resets onto the centreline at the current s (lap progress kept, pose
  and motion zeroed) — the standard escape from any self-inflicted geometry.

### Car-to-car contact

Cars collide with each other, not just the barriers. On every server tick the
authoritative race tests each pair of cars as **oriented boxes** (half
extents from the shared `bump` config) with a separating-axis test. An
overlap resolves into one **bounded impulse per car along the contact
normal** — equal masses, partial restitution — plus a minimum separation
push for stationary piles so nothing interpenetrates. The impulses are
broadcast as `race:bump`; each client applies only its own (converted into
the body frame, capped, with a touch of balance wobble for feedback), so
being punted knocks you wide but never spins you into a scripted crash.
Every pair has a cooldown, so a grinding pair trades impulses at a sane rate
instead of one per tick.

### Race end & DNF

The race ends when every car has crossed the line (the normal case) — the
lobby then returns to the RACE RESULT scoreboard and the final standings.
After the winner is decided a watch runs: a car that has **not moved at all**
(`dnfStationaryS` of standstill — no position delta and no reported speed)
is retired with a **DNF** — shown in the live standings and the final
leaderboard instead of a place, and scoring **zero points** (a retirement
never out-scores a car still racing). Once every remaining car is finished
or DNF the race ends for everyone and the lobby returns with the final
scoreboard — no waiting out the finish-grace window for parked cars. Cars
still actively racing keep the usual 25 s grace to cross.

### Presentation

- **Race light rig** (`RaceLighting.js`): a warm low sun that follows the
  camera target each frame (shadow frustum rides along with the action), a
  wide ±85 m ortho shadow map at 2048², a cool sky/ground fill, and ACES
  filmic tone mapping — saved and restored with the race. The barrier bands
  cast shadows onto the road, so the walls read as solid objects.
- **Broadcast HUD** (`RacingHUD.js`), laid out like a race TV feed: the
  **timing tower** top-left (P, name, gap to the leader in seconds; the
  leader shows its race clock once lap 1 is banked, dashes before that;
  classified finishers show their time/gap to the winner; retired cars
  show DNF, unclassified), the **lap / race clock / position** stack
  top-centre, the **mini-map** top-right, and the **speedometer cluster**
  bottom-left: gear, a 270° needle **RPM dial** with a red zone (x1000 rpm
  scale, redrawn at 30 Hz), the digital km/h, and a tell-tale lamp strip —
  **R / BRK / DRIFT** — that light up while reversing, braking and
  sliding, like a real dash.
- **Mini-map**: the circuit outline, the start/finish tick, **every rival
  as a red position marker with a heading tick** and the local car as a
  bright dot with a heading tick — top-right, redrawn at 15 Hz from the
  authoritative 20 Hz snapshots, so positions are the server's truth.
- **V12 engine audio** (`V12Engine.js`): a fully synthesized naturally
  aspirated V12 (no audio assets). A looped 720-degree firing-train buffer
  (12 shaped combustion pulses with per-cylinder jitter) is varispeed'd by
  playbackRate, so every harmonic scales with the tach — the idle growl at
  ~1,000 rpm through the scream at 12,000. A soft-clip waveshaper adds the
  mechanical snarl, a peaking filter riding ~2x the firing frequency opens
  with revs (the wail), the exhaust lowpass follows throttle (cruise is
  muffled, full throttle opens up), a sawtooth at the cycle rate keeps the
  low-order body under the firing tone, and band-passed noise breathes with
  the intake. Snapping off the throttle at high revs fires overrun pops, and
  every gear shift gets a click plus a momentary torque dip (the cosmetic
  gearbox already drops the RPM at each upshift, so the firing rate falls
  exactly like a real shift).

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
  race ends when everyone finishes or is retired (DNF) — or 25 s after the
  winner for cars still racing.
- The server runs the race logic on the existing fixed 20 Hz round tick.

### Module map

```
client/js/racing/           (shared with the server where noted)
  physicsConfig.js          all tunables, documented (shared)
  TireModel.js              Pacejka + friction ellipse (shared)
  VehiclePhysics.js         bicycle model, aero, transfer, drift, air, crash (shared)
  TrackData.js              the two circuits (shared)
  TrackMath.js              spline/arc-length/height/surface/queries (shared)
  LapTracker.js             ordered checkpoint + lap validation (shared)
  TrackAdapter.js           physics terrain adapter: ground/boost/walls (shared)
  TrackManager.js           circuit cache
  VehicleController.js      input smoothing + fixed 120 Hz accumulator
  RaceLighting.js           the race light rig (follow-sun, shadows, ACES)
  TrackGenerator.js         procedural Three.js circuit
  FormulaCar.js             placeholder F1 car, animated by the physics
  V12Engine.js              procedural V12 engine audio (firing loop, wail,
                          throttle load, overrun crackle, shifts)
  RacingCamera.js           chase cam (FOV/height/distance by speed)
  RacingHUD.js              timing tower / lap stack / mini-map / speedo + tell-tales / leaderboard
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
| Softer crash bounce | `wall.crashBounce`↓ | — |
| Longer crash daze | `wall.crashDuration` | — |
| Quicker marshal nudge | `wall.unstickAfter`↓ | — |
| Harder car-to-car punts | `bump.restitution`↑ | `bump.impulseCap` |
| Faster DNF cutoff | `RACE.dnfStationaryS`↓ | `RACE.dnfAfterWinnerS`↓ |

## Testing

```
npm run test:racing   # track integrity + physics suite + collisions/DNF + real-server race
```

- `test/racing-track.js` — no self-intersections, sane lengths, ordered
  checkpoints, grid on straights, surface classification.
- `test/racing-physics.js` — acceleration, braking, reverse, steering at low
  and high speed, understeer, drift/countersteer/release, ramps/landing,
  boost re-entry rules, ordered-lap validation incl. cheating attempts,
  30 s random-input stability, crash energy bounds (the kart may never leave
  the wall faster than it arrived, and reverse always escapes the crash
  site), angled-crash recovery, the marshal nudge, SHIFT drift input and the
  R reset (centreline placement + zeroed motion).
- `test/racing-collisions.js` — oriented-box contact: one bounded,
  separating impulse pair per overlap, pair cooldown, distant cars never
  bump, closing-speed impulses capped, the DNF watch (retirement after the
  winner, movers never retired, race-over-once-all-DNF) and the client
  `applyBump` frame conversion + cap.
- `test/racing-race.js` — real server + 8 bot racers: grid, countdown,
  finishing order, checkpoint cutter and backwards crosser denied, mid-race
  disconnect cleanup, leaderboard, return to hub; plus a second race where
  parked cars are retired with DNF (zero points) and the race ends right
  after the last finisher instead of the finish-grace window.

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
