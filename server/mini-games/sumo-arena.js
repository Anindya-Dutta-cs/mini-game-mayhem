// Sumo Arena: a circular ring; knock opponents off it. Click/press F to dash.
import { BaseGame } from './base-game.js';

export class SumoArena extends BaseGame {
  static id = 'sumo-arena';
  static duration = 75;
  static bump = false;
  static movement = 'custom'; // impulse physics handled below

  constructor(ctx) {
    super(ctx);
    this.R = 9; // platform radius
  }

  init() {
    this.spawnRing(5.5);
    for (const p of this.players) {
      p.vx = 0;
      p.vz = 0;
      p.dashCd = 0;
      p.stT = 0;
    }
  }

  movementStep(dt) {
    for (const p of this.players) {
      if (p.stT > 0) {
        p.stT -= dt;
        if (p.stT <= 0 && p.st === 'dash') p.st = '';
      }
      if (!p.alive) continue;
      if (p.dashCd > 0) p.dashCd -= dt;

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
    if (!p.alive || p.dashCd > 0) return;
    p.dashCd = 2.2;
    p.st = 'dash';
    p.stT = 0.35;
    // Dash toward the mouse aim when the client provides one (click/F with
    // a used mouse), otherwise toward the direction the player faces.
    let dx = Math.sin(p.yaw);
    let dz = Math.cos(p.yaw);
    const a = data && data.aim;
    if (a && Number.isFinite(a.x) && Number.isFinite(a.z)) {
      const l = Math.hypot(a.x, a.z);
      if (l > 0.001) {
        dx = a.x / l;
        dz = a.z / l;
        p.yaw = Math.atan2(dx, dz); // face where you lunge
      }
    }
    p.vx += dx * 13;
    p.vz += dz * 13;
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  state() {
    return { t: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  serializeStatic() {
    return { r: this.R };
  }
}
