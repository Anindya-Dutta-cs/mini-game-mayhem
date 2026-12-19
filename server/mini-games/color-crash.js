// Color Crash: a 7x7 grid of colored floor tiles across six colors; the
// safe color is revealed first, then the rest collapse.
import { BaseGame } from './base-game.js';

export const COLOR_NAMES = ['Red', 'Blue', 'Yellow', 'Green', 'Purple', 'Orange'];

export class ColorCrash extends BaseGame {
  static id = 'color-crash';
  static duration = 60;
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.N = 7;
    this.S = 3.6;
    this.colors = [];
  }

  init() {
    // Random tile colors, but every color must appear at least 3 times.
    const count = COLOR_NAMES.length;
    do {
      this.colors = Array.from({ length: this.N * this.N }, () => (Math.random() * count) | 0);
    } while ([...Array(count).keys()].some((c) => this.colors.filter((x) => x === c).length < 3));

    this.phase = 'calm';
    this.pt = 1.2;
    this.round = 0;
    this.safe = null;
    this.spawnGrid();
    for (const p of this.players) p.speed = 5.4;
  }

  spawnGrid() {
    const idx = [...Array(this.N * this.N).keys()].sort(() => Math.random() - 0.5);
    this.players.forEach((p, i) => {
      const t = idx[i % idx.length];
      const c = t % this.N;
      const r = Math.floor(t / this.N);
      p.x = (c - (this.N - 1) / 2) * this.S;
      p.z = (r - (this.N - 1) / 2) * this.S;
      p.y = 0;
      p.vy = 0;
      p.onGround = true;
      p.yaw = Math.atan2(-p.x, -p.z);
      p.alive = true;
      p.st = '';
      p.hp = 1;
      p.input = { mx: 0, mz: 0, j: false };
    });
  }

  get bounds() {
    return { kind: 'square', half: this.N * this.S / 2 - 0.45 };
  }

  tileAt(p) {
    const half = this.N * this.S / 2;
    const c = Math.max(0, Math.min(this.N - 1, Math.floor((p.x + half) / this.S)));
    const r = Math.max(0, Math.min(this.N - 1, Math.floor((p.z + half) / this.S)));
    return r * this.N + c;
  }

  update(dt) {
    this.timeLeft -= dt;
    this.pt -= dt;
    if (this.pt <= 0) {
      if (this.phase === 'calm') {
        this.phase = 'show';
        this.safe = (Math.random() * COLOR_NAMES.length) | 0;
        this.pt = Math.max(1.2, 2.3 - this.round * 0.15);
      } else if (this.phase === 'show') {
        this.phase = 'crash';
        this.pt = 1.35;
      } else {
        this.phase = 'calm';
        this.pt = 0.7;
        this.round++;
      }
    }
    if (this.phase === 'crash') {
      for (const p of this.players) {
        if (p.alive && this.colors[this.tileAt(p)] !== this.safe) this.eliminate(p);
      }
    }
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      ph: this.phase,
      safe: this.safe,
      colors: this.colors,
    };
  }

  serializeStatic() {
    return { n: this.N, s: this.S, names: COLOR_NAMES };
  }
}
