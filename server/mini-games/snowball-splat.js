// Snowball Splat: aim with the mouse, click/F to throw; three hits freezes you.
import { BaseGame } from './base-game.js';
import { collideWalls } from '../physics.js';

const HIT_RADIUS = 1.0;

export class SnowballSplat extends BaseGame {
  static id = 'snowball-splat';
  static duration = 75;
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.balls = [];
    this.nextId = 1;
    this.kills = new Map();
    this.obs = [];
  }

  init() {
    this.spawnRing(9);
    // A few ice-block covers, never near the middle spawn ring.
    this.obs = [];
    let guard = 0;
    while (this.obs.length < 5 && guard++ < 80) {
      const hx = 0.9 + Math.random() * 0.7;
      const hz = 0.9 + Math.random() * 0.7;
      const x = (Math.random() - 0.5) * 18;
      const z = (Math.random() - 0.5) * 18;
      if (Math.hypot(x, z) < 4) continue;
      if (this.obs.some((o) => Math.abs(o.x - x) < o.hx + hx + 2 && Math.abs(o.z - z) < o.hz + hz + 2)) continue;
      this.obs.push({ x: +x.toFixed(2), z: +z.toFixed(2), hx: +hx.toFixed(2), hz: +hz.toFixed(2) });
    }
    this.balls = [];
    this.nextId = 1;
    this.kills = new Map();
    for (const p of this.players) {
      p.hp = 3;
      p.inv = 0;
      p.cd = 0;
      p.stT = 0;
      p.speed = 5.4;
    }
  }

  get bounds() {
    return { kind: 'square', half: 11.6 };
  }

  onAction(p, data) {
    if (!p.alive || p.cd > 0) return;
    const a = data && data.aim && (data.aim.x || data.aim.z) ? data.aim : p.aim;
    const l = Math.hypot(a.x, a.z) || 1;
    const dx = a.x / l;
    const dz = a.z / l;
    p.cd = 0.55;
    p.st = 'throw';
    p.stT = 0.2;
    // Spawn the ball well inside the player's clearance from cover
    // (collideWalls keeps players 0.5 out of obstacles): a 0.9 offset
    // could start inside an obstacle when throwing right next to it,
    // making the ball vanish the same tick - as if nothing was thrown.
    this.balls.push({
      id: this.nextId++,
      x: +(p.x + dx * 0.4).toFixed(2),
      z: +(p.z + dz * 0.4).toFixed(2),
      vx: dx * 15,
      vz: dz * 15,
      life: 1.5,
      owner: p.id,
    });
  }

  update(dt) {
    this.timeLeft -= dt;
    for (const p of this.players) {
      if (p.cd > 0) p.cd -= dt;
      if (p.inv > 0) p.inv -= dt;
      if (p.stT > 0) {
        p.stT -= dt;
        if (p.stT <= 0 && p.st === 'throw') p.st = '';
      }
      if (p.alive) {
        p.yaw = Math.atan2(p.aim.x, p.aim.z); // always face the aim
        collideWalls(p, this.obs);
      }
    }

    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.x += b.vx * dt;
      b.z += b.vz * dt;
      b.life -= dt;
      let dead = b.life <= 0 || Math.abs(b.x) > 12.5 || Math.abs(b.z) > 12.5;
      if (!dead) {
        for (const o of this.obs) {
          if (Math.abs(b.x - o.x) < o.hx && Math.abs(b.z - o.z) < o.hz) {
            dead = true;
            break;
          }
        }
      }
      if (!dead) {
        for (const q of this.players) {
          if (!q.alive || q.id === b.owner || q.inv > 0) continue;
          if (Math.hypot(q.x - b.x, q.z - b.z) < HIT_RADIUS) {
            q.hp -= 1;
            q.inv = 0.7;
            dead = true;
            if (q.hp <= 0) {
              this.eliminate(q, 'frozen');
              this.kills.set(b.owner, (this.kills.get(b.owner) || 0) + 1);
            }
            break;
          }
        }
      }
      if (dead) this.balls.splice(i, 1);
    }
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  getResults() {
    const k = (id) => this.kills.get(id) || 0;
    return [...this.players]
      .sort((a, b) => (b.alive - a.alive) || (k(b.id) - k(a.id)) || (b.hp - a.hp))
      .map((p) => ({ id: p.id, detail: `${k(p.id)} splats · ${Math.max(0, p.hp)} HP left` }));
  }

  // Record candidate: most splats landed in a single round. Nobody splatted
  // anyone -> fall back to the wins metric.
  highscore() {
    let topP = null;
    let topN = 0;
    for (const p of this.players) {
      const n = this.kills.get(p.id) || 0;
      if (n > topN) {
        topP = p;
        topN = n;
      }
    }
    if (!topP || topN <= 0) return super.highscore();
    return {
      id: topP.id, name: topP.name, colorIndex: topP.colorIndex,
      value: topN, display: `${topN} splat${topN === 1 ? '' : 's'}`, better: 'max',
    };
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      balls: this.balls.map((b) => ({ i: b.id, x: +b.x.toFixed(2), z: +b.z.toFixed(2) })),
    };
  }

  serializeStatic() {
    return { half: 12, obs: this.obs };
  }
}
