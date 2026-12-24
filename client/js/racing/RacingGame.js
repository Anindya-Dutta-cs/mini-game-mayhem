// =============================================================================
// RacingGame - the client-side Grand Prix controller.
//
// Owns one race instance: circuit meshes, the local vehicle (fixed-timestep
// physics + input), remote car presentation, the chase camera, the HUD, lap
// timing and the 20 Hz state feed to the server. The server stays the
// authority for laps/positions (race:* events correct the optimistic local
// view); this module never claims a lap itself.
//
// Wired into the platform by client/js/games/grand-prix.js (build/apply/reset)
// plus small hooks the racing mode adds to main.js (begin / race events).
// Client-only module.
// =============================================================================
import * as THREE from 'three';
import { getTrack } from './TrackManager.js';
import { buildTrack } from './TrackGenerator.js';
import { buildCar, updateVisual } from './FormulaCar.js';
import { RacingCamera } from './RacingCamera.js';
import { VehicleController } from './VehicleController.js';
import { RacingHUD } from './RacingHUD.js';
import { LapManager } from './LapManager.js';
import { RaceLighting } from './RaceLighting.js';
import { RACE, PHYSICS } from './physicsConfig.js';
import { V12Engine } from './V12Engine.js';
import { Sfx } from '../sfx.js';

export class RacingGame {
  constructor(scene) {
    this.scene = scene;
    this.active = false;
    this.running = false;
    this.results = null;
  }

  /* ------------------------------------------------------------ build */

  build(meta) {
    this.active = true;
    this.running = false;
    this.meta = meta;
    const track = getTrack(meta.track);
    this.track = track;
    this.math = track.math;
    this.laps = meta.laps || RACE.laps;
    this.parts = buildTrack(this.scene, track.math);

    // Wider fog + a racing sky for the circuit environment.
    this.scene.scene.fog = new THREE.Fog(0x9fd4ff, 150, 460);

    // The race light rig: a warm sun that follows the camera target (shadows
    // everywhere on the circuit, ACES tone mapping) - disposed in reset().
    this.lighting = new RaceLighting(this.scene);

    this.names = {};
    for (const p of meta.players || []) {
      this.names[p.id] = p.name;
    }

    // Cars for everyone on the grid (local + remote) immediately, so the
    // grid is full before the first snapshot arrives.
    this.gridByPlayer = new Map();
    (meta.grid || []).forEach((slot, i) => {
      const p = (meta.players || [])[i];
      if (!p) return;
      this.gridByPlayer.set(p.id, slot);
    });
    for (const p of meta.players || []) {
      this.scene.ensurePlayer(p.id, p.name, p.colorIndex, p.id === this.scene.localId);
      const entry = this.scene.players.get(p.id);
      const slot = this.gridByPlayer.get(p.id);
      if (entry && slot) {
        entry.group.position.set(slot.x, slot.y, slot.z);
        entry.group.rotation.y = -slot.yaw;
      }
    }

    const mySlot = this.gridByPlayer.get(this.scene.localId);
    const iAmRacing = !!mySlot && !this.isSpectating();

    this.hud = new RacingHUD(document.getElementById('race-hud'));
    this.hud.show();
    this.hud.setTrack(track.math); // prime the mini-map outline

    if (iAmRacing) {
      this.controller = new VehicleController(track.adapter, {
        x: mySlot.x,
        z: mySlot.z,
        yaw: mySlot.yaw,
      });
      this.controller.state.y = mySlot.y;
      this.lapManager = new LapManager(this.math);
      this.hud.flash(meta.trackName || this.track.def.name, 1600);
      // 20 Hz state feed to the server (throttled, position + velocity only)
      this.sendTimer = setInterval(() => {
        if (!this.controller || this.controller.frozen) return;
        const s = this.controller.netState();
        if (s) this.scene.raceEmit && this.scene.raceEmit(s);
      }, 50);
    } else {
      this.controller = null;
      this.lapManager = null;
      this.hud.flash('SPECTATING', 1600);
    }

    this.camera = new RacingCamera(this.scene.camera);
    const camAnchor = mySlot || { x: 0, y: 0, z: 0 };
    this.camera.reset(camAnchor);
    this.lastG = null;
    this._crashWas = 0;
    this._rHeld = false; // R key edge state (reset to track)
    this._resetCd = 0;  // R key cooldown [s]
    this.engine = new V12Engine(); // the V12 (started at the green light)
    this._gearWas = null;           // cosmetic gear edge for shift feedback
  }

  isSpectating() {
    const me = this.scene.appLobby?.players?.find((p) => p.id === this.scene.localId);
    return !me || me.spec === true;
  }

  /* ------------------------------------------------------------ per frame */

  apply(g, dt) {
    if (!this.active) return;

    // The freshest server race payload (positions, laps, finishers, DNFs)
    // feeds the timing tower, the mini-map dots and the remote car visuals
    // below. It was never stored, so standings and the other cars' dots on
    // the map stayed dead - fixed here.
    if (g) this.lastG = g;

    const me = this.controller;
    let mePose = null; // local car pose for the mini-map

    if (me) {
      me.frame(dt, this.scene.keys);

      // R: reset the car onto the track centreline (edge-triggered, cooled
      // down, ignored while the crash tumble owns the car or on the grid)
      this._resetCd = Math.max(0, this._resetCd - dt);
      const rNow = this.scene.keys.has('KeyR');
      if (this.running && !me.finished && rNow && !this._rHeld && this._resetCd <= 0 && me.state.crashT <= 0) {
        me.resetToTrack(this.math);
        this._resetCd = 3;
        this.hud.flash('BACK ON TRACK', 900);
        this.camera.shake(0.25);
        Sfx.checkpoint();
      }
      this._rHeld = rNow;

      const rs = me.renderState();
      const st = rs.state;
      const p = this.scene.players.get(this.scene.localId);
      if (p) {
        p.group.position.x = rs.x;
        p.group.position.z = rs.z;
        p.group.rotation.y = -rs.yaw;
        updateVisual(p.car, {
          ...rs,
          vx: st.vx,
          steer: st.steer,
          vyUp: st.vyUp,
          onGround: st.onGround,
          crashT: st.crashT,
          crashDur: st.crashDur,
          wobT: st.wobT,
          wobDur: st.wobDur,
          wobAmp: st.wobAmp,
          wobPhase: st.wobPhase,
          lastImpact: st.lastImpact,
          tel: st.tel,
          brakeGlow: me.display().brakeGlow,
        }, dt);
      }

      // local HUD + lap prediction
      const d = me.display();
      this.hud.update({ ...d, lap: Math.min(this.lapManager.lap + 1, this.laps) });
      if (this.running && !this.lapManager.finished) {
        this.hud.timer(this.lapManager.raceTime(performance.now()));
        if (p) {
          for (const e of this.lapManager.update(rs.x, rs.z, performance.now())) {
            if (e.type === 'lap') {
              this.hud.flash(`LAP ${e.lap} · ${fmtMs(e.lapTime)}`, 1800);
              this.hud.bestLast(this.lapManager.best, this.lapManager.last);
              Sfx.lap();
            } else if (e.type === 'cp') {
              this.hud.flash(`CHECKPOINT ${e.cp}/${this.math.checkpoints.length}`, 900);
              Sfx.checkpoint();
            }
          }
        }
        // engine + wall feedback
        // The V12 drive: RPM fraction, throttle load and the shift edges
        // feed the engine audio (the cosmetic gearbox drops the RPM at each
        // upshift, so the firing rate falls exactly like a real shift).
        if (this.engine) {
          this.engine.update({ rpm: d.rpm, throttle: me.input.throttle });
          if (this._gearWas != null && d.gear !== this._gearWas && typeof d.gear === 'number') {
            this.engine.shift();
          }
          this._gearWas = d.gear;
        }
        if (st.wallPulse > 0) {
          Sfx.wallHit(st.wallPulse);
          this.camera.shake(Math.min(0.55, 0.08 + st.wallPulse * 0.045));
          st.wallPulse = 0; // consumed (set by the wall adapter)
        }
        if (st.crashT > 0 && this._crashWas <= 0) {
          Sfx.crash();
          this.camera.shake(1.1);
          this.hud.flash('CRASHED', 900);
        }
        this._crashWas = st.crashT;
      }

      // camera
      if (this.running) {
        this.camera.chase(dt, {
          x: rs.x, y: rs.y, z: rs.z, yaw: rs.yaw,
          speed: st.vx, airborne: !st.onGround, vyUp: st.vyUp,
        });
        mePose = { x: rs.x, z: rs.z, yaw: rs.yaw };
      } else {
        this.camera.orbit(dt, { x: rs.x, y: rs.y, z: rs.z });
      }
    } else {
      // spectator: follow the leader
      const leader = this.leaderEntry();
      if (leader) this.camera.spectate(dt, leader);
    }

    // the race sun rides along with whatever the camera is looking at
    // (local car while racing, leader while spectating, grid pre-race)
    const look = this.camera.look;
    if (this.lighting && look) this.lighting.follow(look.x, look.z);

    // server race state on the HUD (positions, laps, finishers)
    if (this.lastG) this.hud.updateRace(this.lastG, this.scene.localId, this.names);

    // mini-map: the local car (when racing) + every remote car from the
    // authoritative snapshot (red position markers, see RacingHUD)
    this.hud.updateMap(
      mePose,
      this.lastG && this.lastG.cars,
      this.scene.localId
    );

    // remote car visuals (wheels, lean, flags) from the latest server state
    if (this.lastG && Array.isArray(this.lastG.cars)) {
      for (const c of this.lastG.cars) {
        if (c.id === this.scene.localId) continue;
        const entry = this.scene.players.get(c.id);
        if (!entry || !entry.car) continue;
        const speed = Math.hypot(c.vx || 0, c.vz || 0);
        entry.car.spinAcc = (entry.car.spinAcc || 0) + speed * dt;
        updateVisual(entry.car, {
          vx: speed * Math.sign(c.vx || 0),
          steer: 0,
          onGround: !c.ai,
          lastImpact: 0,
          tel: { ay: 0, ax: 0 },
          y: null,
        }, dt);
      }
    }

    if (me) this.hud.debug(me.state, me.state.tel, this.math, { substeps: me.substeps });
  }

  leaderEntry() {
    if (!this.lastG || !Array.isArray(this.lastG.cars)) return null;
    const cars = [...this.lastG.cars].sort((a, b) => a.pos - b.pos);
    const target = cars.find((c) => !c.fin) || cars[0];
    if (!target) return null;
    const entry = this.scene.players.get(target.id);
    if (!entry) return null;
    return { x: entry.group.position.x, y: entry.group.position.y, z: entry.group.position.z, yaw: -entry.group.rotation.y, speed: Math.hypot(target.vx || 0, target.vz || 0) };
  }

  /* ------------------------------------------------------------ events */

  /** Green light (game:begin). */
  begin() {
    if (!this.active) return;
    this.running = true;
    if (this.controller) {
      this.controller.frozen = false;
      this.lapManager.begin(performance.now());
      this.engine.start();
    }
    this.hud.countdown(0); // GO!
  }

  /** Server race events: race:lap / race:cp / race:finish / race:dnf / race:bump. */
  raceEvent(type, data) {
    if (!this.active) return;
    const mine = data && data.id === this.scene.localId;
    if (type === 'lap' && mine) {
      // The server's word wins for lap display; flash the official time.
      this.hud.flash(`LAP ${data.lap} · ${fmtMs(data.lapTime * 1000)}`, 1800);
      if (Number.isFinite(data.best)) this.hud.bestLast(data.best * 1000, data.lapTime * 1000);
    } else if (type === 'cp' && mine) {
      this.hud.flash(`CHECKPOINT ${data.cp}/${this.math.checkpoints.length}`, 900);
    } else if (type === 'finish') {
      if (mine) {
        if (this.controller) this.controller.finished = true;
        this.hud.flash(data.place === 1 ? 'WINNER!' : `FINISH · P${data.place}`, 2600);
        Sfx.win();
        this.engine.stop();
      } else if (this.names[data.id]) {
        this.hud.flash(`${this.names[data.id]} finished`, 1400);
      }
    } else if (type === 'dnf') {
      // The server retired a car that never moved after the winner.
      if (mine) {
        if (this.controller) this.controller.finished = true;
        this.hud.flash('DID NOT FINISH', 2400);
        Sfx.eliminated();
        this.engine.stop();
      } else if (this.names[data.id]) {
        this.hud.flash(`${this.names[data.id]} retired · DNF`, 1400);
      }
    } else if (type === 'bump') {
      // Car-to-car contact: apply only the local car's impulse (the server
      // computed one bounded impulse per side of the pair).
      const sev = (data && data.sev) || 1;
      if (this.controller && this.running && !this.controller.finished) {
        if (data && data.a === this.scene.localId) {
          this.controller.applyBump(data.jax, data.jaz, sev);
        } else if (data && data.b === this.scene.localId) {
          this.controller.applyBump(data.jbx, data.jbz, sev);
        } else {
          return; // not our contact: no feedback for our car
        }
        Sfx.bump(sev);
        this.camera.shake(Math.min(0.85, 0.12 + sev * 0.06));
      }
    }
  }

  /** round:end results (server-ordered). */
  showResults(results) {
    if (!this.active || !this.hud) return;
    this.hud.leaderboard(results, this.names);
    this.engine.stop();
  }

  /* ------------------------------------------------------------ teardown */

  reset() {
    this.active = false;
    this.running = false;
    if (this.sendTimer) {
      clearInterval(this.sendTimer);
      this.sendTimer = null;
    }
    if (this.lighting) {
      this.lighting.dispose();
      this.lighting = null;
    }
    this.engine.stop();
    if (this.hud) {
      this.hud.hide();
      this.hud.removeLeaderboard();
    }
    // restore the hub atmosphere
    if (this.scene && this.scene.scene) {
      this.scene.scene.fog = new THREE.Fog(0x9fd4ff, 60, 140);
    }
    this.controller = null;
    this.lapManager = null;
    this.parts = null;
    this.lastG = null;
  }
}

function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '--:--.--';
  const s = Math.max(0, ms) / 1000;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}
