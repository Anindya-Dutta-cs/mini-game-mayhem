// Floor is Lava: 6x6 tiles cycle warning -> lava; touch it and you are out, and the tempo keeps accelerating.
import { BaseGame } from './base-game.js';

export class FloorIsLava extends BaseGame {
  static id = 'floor-is-lava';
  static duration = 60;
  static bump = false; // pass-through, dodging is fair

  constructor(ctx) {
    super(ctx);
    this.N = 6;
    this.S = 3;
    this.tiles = [];
  }

  init() {
    this.tiles = new Array(this.N * this.N).fill(0); // 0 safe / 1 warning / 2 lava
    this.phase = 'calm';
    this.pt = 1.0;
    this.round = 0;
    this.warnT = 1.15;
    this.lavaT = 1.3;
    this.picked = [];
    this.spawnGrid();
    for (const p of this.players) p.speed = 6.2;
  }

  spawnGrid() {
    const idx = [...Array(this.N * this.N).keys()].sort(() => Math.random() - 0.5);
    const n = this.players.length || 1;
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
    return { kind: 'square', half: this.N * this.S / 2 - 0.5 };
  }

  tileAt(p) {
    const half = this.N * this.S / 2;
    const c = Math.max(0, Math.min(this.N - 1, Math.floor((p.x + half) / this.S)));
    const r = Math.max(0, Math.min(this.N - 1, Math.floor((p.z + half) / this.S)));
    return r * this.N + c;
  }

  pickTiles() {
    const count = Math.min(8 + this.round, 16);
    const idx = [...Array(this.N * this.N).keys()].sort(() => Math.random() - 0.5);
    this.picked = idx.slice(0, count);
  }

  update(dt) {
    this.timeLeft -= dt;
    this.pt -= dt;
    if (this.pt <= 0) {
      if (this.phase === 'calm') {
        this.phase = 'warn';
        this.pt = this.warnT;
        this.pickTiles();
        for (const i of this.picked) this.tiles[i] = 1;
      } else if (this.phase === 'warn') {
        this.phase = 'lava';
        this.pt = this.lavaT;
        for (const i of this.picked) this.tiles[i] = 2;
      } else {
        this.phase = 'calm';
        this.pt = 0.45;
        for (const i of this.picked) this.tiles[i] = 0;
        this.round++;
        this.warnT = Math.max(0.6, 1.15 - this.round * 0.06);
        this.lavaT = Math.max(0.85, 1.3 - this.round * 0.03);
      }
    }
    if (this.phase === 'lava') {
      for (const p of this.players) {
        // Airborne players are safe: a well-timed jump can clear a lava
        // tile (apex ~1.3 units). Only touch the lava while low enough.
        if (p.alive && p.y < 0.4 && this.tiles[this.tileAt(p)] === 2) this.eliminate(p);
      }
    }
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  state() {
    return { t: Math.max(0, Math.ceil(this.timeLeft)), ph: this.phase, tiles: this.tiles };
  }

  serializeStatic() {
    return { n: this.N, s: this.S };
  }
}
