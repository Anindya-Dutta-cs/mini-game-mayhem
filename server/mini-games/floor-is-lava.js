// Floor is Lava: an 8x8 grid where 80% of the tiles flood with lava each
// round (after a warning blink). Airborne players are safe — a well-timed
// jump can clear a lava tile. Survive all three floods to win.
import { BaseGame } from './base-game.js';

// Round tuning. Times are scaled by MGM_TIME_SCALE (see BaseGame).
export const LAVA = {
  rounds: 3,       // floods per game
  grid: 8,         // 8x8 = 64 tiles
  tile: 3,         // tile size (world units)
  share: 0.8,      // fraction of the grid that floods each round
  warn: [1.6, 1.3, 1.0], // warning time per round — shrinking!
  flood: [2.2, 2.6, 3.0], // lava exposure per round — growing!
  calm: 2.4,       // reposition pause between rounds
  start: 2.6,      // initial calm before round 1
};

export class FloorIsLava extends BaseGame {
  static id = 'floor-is-lava';
  static duration = 45; // overall safety cap; the 3 rounds take ~20s
  static bump = false; // pass-through, dodging is fair

  constructor(ctx) {
    super(ctx);
    this.N = LAVA.grid;
    this.S = LAVA.tile;
    this.tiles = [];
  }

  init() {
    this.tiles = new Array(this.N * this.N).fill(0); // 0 safe / 1 warning / 2 lava
    this.phase = 'calm'; // calm (reposition) | warn (blink) | lava (flood)
    this.pt = LAVA.start * this.timeScale;
    this.round = 1;
    this.picked = [];
    this.lavaCount = Math.round(this.N * this.N * LAVA.share); // 51 of 64
    this.finished = false;
    this.spawnGrid();
    for (const p of this.players) p.speed = 6.2;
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
    return { kind: 'square', half: this.N * this.S / 2 - 0.5 };
  }

  tileAt(p) {
    const half = this.N * this.S / 2;
    const c = Math.max(0, Math.min(this.N - 1, Math.floor((p.x + half) / this.S)));
    const r = Math.max(0, Math.min(this.N - 1, Math.floor((p.z + half) / this.S)));
    return r * this.N + c;
  }

  pickTiles() {
    const idx = [...Array(this.N * this.N).keys()].sort(() => Math.random() - 0.5);
    this.picked = idx.slice(0, this.lavaCount);
  }

  update(dt) {
    this.timeLeft -= dt;
    this.pt -= dt;
    if (this.pt <= 0) {
      if (this.phase === 'calm') {
        this.phase = 'warn';
        this.pt = LAVA.warn[this.round - 1] * this.timeScale;
        this.pickTiles();
        for (const i of this.picked) this.tiles[i] = 1;
      } else if (this.phase === 'warn') {
        this.phase = 'lava';
        this.pt = LAVA.flood[this.round - 1] * this.timeScale;
        for (const i of this.picked) this.tiles[i] = 2;
      } else {
        // The flood receded: this round is over.
        for (const i of this.picked) this.tiles[i] = 0;
        this.picked = [];
        if (this.round >= LAVA.rounds || this.alive.length < 2) {
          this.finished = true;
        } else {
          this.round++;
          this.phase = 'calm';
          this.pt = LAVA.calm * this.timeScale;
        }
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
    return this.timeLeft <= 0 || this.finished || this.alive.length <= 1;
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      ph: this.phase,
      tiles: this.tiles,
      rd: this.round,
      tr: LAVA.rounds,
    };
  }

  serializeStatic() {
    return { n: this.N, s: this.S };
  }
}
