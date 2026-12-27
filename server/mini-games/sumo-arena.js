// Sumo Arena: a circular ring; knock opponents off it. Click/press F to push.
import { BaseGame } from './base-game.js';

// Push gameplay tuning (world units / seconds). The clip embedded in
// client/assets/models/stick_man_for_mixamo.glb is 1.3 s long; its arms
// connect at ~0.8 s in (verified frame-by-frame), so the shove lands on
// the animation, not at the keypress. Keep `windup`/`anim` in sync with
// the clip when the model is ever replaced.
export const PUSH = {
  range: 2.5,    // attacker->victim distance for a hit
  coneDeg: 100,  // full cone width in front of the attacker
  strength: 9,   // knockback impulse (units/s)
  cooldown: 1.5,  // minimum time between pushes
  windup: 0.8,   // F press -> impact (matches the clip's arm contact)
  anim: 1.3,     // push clip duration; p.st = 'push' while it plays
  stun: 0.35,   // victim input suspension while flying
  stunDamp: 2.2,  // natural velocity decay during the stun
};

export class SumoArena extends BaseGame {
  static id = 'sumo-arena';
  static duration = 75;
  static bump = false;
  static movement = 'custom'; // impulse physics handled below

  constructor(ctx) {
    super(ctx);
    this.R = 9; // platform radius
    this.pending = []; // pushes mid-windup: [{ id, t, dx, dz }]
    this.cosCone = Math.cos(((PUSH.coneDeg / 2) * Math.PI) / 180);
  }

  init() {
    this.spawnRing(5.5);
    this.pending = [];
    for (const p of this.players) {
      p.vx = 0;
      p.vz = 0;
      p.pushCd = 0;
      p.stun = 0;
      p.stT = 0;
    }
  }

  movementStep(dt) {
    for (const p of this.players) {
      if (p.stT > 0) {
        p.stT -= dt;
        if (p.stT <= 0 && p.st === 'push') p.st = '';
      }
      if (!p.alive) continue;
      if (p.pushCd > 0) p.pushCd -= dt;

      if (p.stun > 0) {
        // Knockback flight: input steering is suspended and the velocity
        // decays naturally, so the shove reads as one smooth slide instead
        // of being instantly cancelled by the victim's movement input.
        p.stun -= dt;
        const damp = Math.exp(-PUSH.stunDamp * dt);
        p.vx *= damp;
        p.vz *= damp;
      } else {
        const len = Math.hypot(p.input.mx, p.input.mz);
        let tx = 0;
        let tz = 0;
        if (len > 0.01) {
          tx = (p.input.mx / len) * 4.6;
          tz = (p.input.mz / len) * 4.6;
        }
        const k = Math.min(1, dt * 7);
        p.vx += (tx - p.vx) * k;
        p.vz += (tz - p.vz) * k;
      }
      p.x += p.vx * dt;
      p.z += p.vz * dt;
      p.moving = Math.hypot(p.vx, p.vz) > 0.6;
      if (p.moving) p.yaw = Math.atan2(p.vx, p.vz);

      if (Math.hypot(p.x, p.z) > this.R + 0.4) this.eliminate(p, 'ghost');
    }

    // Collisions: push apart and exchange impulse along the normal.
    const list = this.alive;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        if (d < 1e-4) {
          dx = 1;
          dz = 0;
          d = 1;
        }
        if (d < 1.7) {
          const nx = dx / d;
          const nz = dz / d;
          const push = (1.7 - d) / 2;
          a.x -= nx * push;
          a.z -= nz * push;
          b.x += nx * push;
          b.z += nz * push;
          const rv = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
          if (rv > 0) {
            const imp = rv * 0.75 + 2.5;
            a.vx -= nx * imp;
            a.vz -= nz * imp;
            b.vx += nx * imp;
            b.vz += nz * imp;
          }
        }
      }
    }
  }

  onAction(p, data) {
    if (!p.alive || p.pushCd > 0) return;
    p.pushCd = PUSH.cooldown;
    // Push toward the mouse aim when the client provides one (click/F with
    // a used mouse), otherwise toward the direction the player faces.
    let dx = Math.sin(p.yaw);
    let dz = Math.cos(p.yaw);
    const a = data && data.aim;
    if (a && Number.isFinite(a.x) && Number.isFinite(a.z)) {
      const l = Math.hypot(a.x, a.z);
      if (l > 0.001) {
        dx = a.x / l;
        dz = a.z / l;
      }
    }
    p.yaw = Math.atan2(dx, dz); // face where you push
    p.st = 'push'; // snapshots carry this to every client -> push animation
    p.stT = PUSH.anim;
    // The shove lands when the clip's lunge connects, so the knockback
    // visibly matches the animation.
    this.pending.push({ id: p.id, t: PUSH.windup, dx, dz });
  }

  update(dt) {
    this.timeLeft -= dt;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const w = this.pending[i];
      w.t -= dt;
      if (w.t > 0) continue;
      this.pending.splice(i, 1);
      this.resolvePush(w);
    }
  }

  // Server-side hit detection + knockback. The client's `aim` only picks
  // the direction; targets, range and cone are all computed here, so
  // client-supplied target ids or knockback values are never trusted.
  resolvePush({ id, dx, dz }) {
    const p = this.players.find((q) => q.id === id);
    if (!p || !p.alive) return; // attacker eliminated mid-windup
    const hits = [];
    for (const q of this.players) {
      if (q === p || !q.alive) continue;
      const ox = q.x - p.x;
      const oz = q.z - p.z;
      const dist = Math.hypot(ox, oz);
      if (dist > PUSH.range) continue; // too far away
      // Inside the cone in front of the attacker? (co-located always hits)
      if (dist > 1e-4 && (ox * dx + oz * dz) / dist < this.cosCone) continue;
      q.vx += dx * PUSH.strength;
      q.vz += dz * PUSH.strength;
      q.stun = PUSH.stun;
      hits.push({ id: q.id, x: +q.x.toFixed(2), z: +q.z.toFixed(2) });
    }
    // One broadcast so every client sees the same impact at the same
    // moment: attacker id, push direction and the victims it connected
    // with (for particles / sound / the victim's own snap onto the
    // server's flight path).
    if (this.io) {
      this.io.to(this.lobby.id).emit('game:push', {
        a: p.id,
        d: [+dx.toFixed(3), +dz.toFixed(3)],
        hits,
      });
    }
  }

  onPlayerLeft(id) {
    // A departing attacker's windup dies with them.
    this.pending = this.pending.filter((w) => w.id !== id);
    super.onPlayerLeft(id);
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  // Record candidate: a knockout clear (one wrestler left standing before
  // the clock runs out) sets the fastest-clear record. A timeout with
  // several survivors falls back to the wins metric instead.
  highscore() {
    if (this.players.length > 1 && this.alive.length === 1 && this.timeLeft > 0) {
      const w = this.alive[0];
      const t = this.constructor.duration * this.timeScale - this.timeLeft;
      return {
        id: w.id, name: w.name, colorIndex: w.colorIndex,
        value: t, display: `${t.toFixed(1)}s clear`, better: 'min',
      };
    }
    return super.highscore();
  }

  state() {
    return { t: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  serializeStatic() {
    return { r: this.R };
  }
}
