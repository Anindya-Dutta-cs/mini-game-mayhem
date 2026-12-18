// 激光网格：三横三竖激光墙来回扫动，越到后面越快。
// axis 'x' = 激光墙沿 X 轴方向延伸，位置在 Z 上来回移动。
import { BaseGame } from './base-game.js';

export class LaserGrid extends BaseGame {
  static id = 'laser-grid';
  static duration = 55;
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.t = 0;
    this.mul = 1;
    this.beams = [];
  }

  init() {
    this.spawnRing(9);
    for (const p of this.players) p.speed = 5.2;
    this.t = 0;
    this.mul = 1;
    this.beams = [];
    for (let i = 0; i < 3; i++) {
      this.beams.push({ axis: 'x', mid: (i - 1) * 7, amp: 5.2, sp: 0.55 + i * 0.12, ph: Math.random() * 6.28 });
      this.beams.push({ axis: 'z', mid: (i - 1) * 7, amp: 5.2, sp: 0.5 + i * 0.14, ph: Math.random() * 6.28 });
    }
  }

  get bounds() {
    return { kind: 'square', half: 12 };
  }

  pos(b) {
    return b.mid + b.amp * Math.sin(this.t * b.sp * this.mul + b.ph);
  }

  update(dt) {
    this.timeLeft -= dt;
    this.t += dt;
    this.mul = 1 + Math.max(0, this.constructor.duration - this.timeLeft) / this.constructor.duration * 1.2;

    if (this.t <= 1.5) return; // short grace period so everyone can react

    for (const p of this.players) {
      if (!p.alive) continue;
      for (const b of this.beams) {
        const pos = this.pos(b);
        const coord = b.axis === 'x' ? p.z : p.x;
        if (Math.abs(coord - pos) < 0.7) {
          this.eliminate(p);
          break;
        }
      }
    }
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      beams: this.beams.map((b) => ({ axis: b.axis, pos: +this.pos(b).toFixed(2) })),
    };
  }

  serializeStatic() {
    return { half: 12.5 };
  }
}
