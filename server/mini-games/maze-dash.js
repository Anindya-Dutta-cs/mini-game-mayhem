// Maze Dash: a randomly generated maze (recursive backtracker); sprint from the bottom-left corner to the beacon at the top-right.
import { BaseGame } from './base-game.js';
import { collideWalls } from '../physics.js';

export class MazeDash extends BaseGame {
  static id = 'maze-dash';
  static duration = 90;
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.N = 9;
    this.S = 3;
    this.walls = [];
    this.finished = [];
    this.finishTimes = new Map(); // playerId -> seconds taken to reach the beacon
  }

  init() {
    this.buildMaze();
    this.finished = [];
    this.finishTimes.clear();
    const half = (this.N - 1) / 2;
    this.finish = { x: (this.N - 1 - half) * this.S, z: (this.N - 1 - half) * this.S };
    for (const p of this.players) {
      p.x = -half * this.S + (Math.random() - 0.5) * 1.6;
      p.z = -half * this.S + (Math.random() - 0.5) * 1.6;
      p.y = 0;
      p.vy = 0;
      p.onGround = true;
      p.yaw = Math.PI * 0.25; // face roughly toward the exit
      p.alive = true;
      p.st = '';
      p.hp = 1;
      p.speed = 5.8;
      p.input = { mx: 0, mz: 0, j: false };
    }
  }

  // Recursive backtracker over an N x N cell grid.
  buildMaze() {
    const N = this.N;
    const S = this.S;
    const v = Array.from({ length: N }, () => Array(N).fill(true)); // east wall of (r,c)
    const h = Array.from({ length: N }, () => Array(N).fill(true)); // south wall of (r,c)
    const seen = Array.from({ length: N }, () => Array(N).fill(false));
    const stack = [[0, 0]];
    seen[0][0] = true;
    while (stack.length) {
      const [r, c] = stack[stack.length - 1];
      const opts = [];
      if (r > 0 && !seen[r - 1][c]) opts.push([r - 1, c, 'h', r - 1, c]);
      if (r < N - 1 && !seen[r + 1][c]) opts.push([r + 1, c, 'h', r, c]);
      if (c > 0 && !seen[r][c - 1]) opts.push([r, c - 1, 'v', r, c - 1]);
      if (c < N - 1 && !seen[r][c + 1]) opts.push([r, c + 1, 'v', r, c]);
      if (!opts.length) {
        stack.pop();
        continue;
      }
      const [nr, nc, t, wr, wc] = opts[(Math.random() * opts.length) | 0];
      if (t === 'h') h[wr][wc] = false;
      else v[wr][wc] = false;
      seen[nr][nc] = true;
      stack.push([nr, nc]);
    }
    const half = (N - 1) / 2;
    const walls = [];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (v[r][c] && c < N - 1) walls.push({ x: (c - half) * S + S / 2, z: (r - half) * S, hx: 0.25, hz: S / 2 + 0.25 });
        if (h[r][c] && r < N - 1) walls.push({ x: (c - half) * S, z: (r - half) * S + S / 2, hx: S / 2 + 0.25, hz: 0.25 });
      }
    }
    const halfW = (N * S) / 2 + 0.25;
    walls.push({ x: 0, z: -halfW, hx: halfW, hz: 0.25 });
    walls.push({ x: 0, z: halfW, hx: halfW, hz: 0.25 });
    walls.push({ x: -halfW, z: 0, hx: 0.25, hz: halfW });
    walls.push({ x: halfW, z: 0, hx: 0.25, hz: halfW });
    this.walls = walls;
  }

  get bounds() {
    return { kind: 'square', half: this.N * this.S / 2 - 0.4 };
  }

  update(dt) {
    this.timeLeft -= dt;
    for (const p of this.players) {
      if (!p.alive) continue;
      collideWalls(p, this.walls);
      if (Math.hypot(p.x - this.finish.x, p.z - this.finish.z) < 1.35) {
        p.alive = false;
        p.st = 'finish';
        this.finished.push(p.id);
        this.finishTimes.set(p.id, +(this.constructor.duration * this.timeScale - this.timeLeft).toFixed(1));
      }
    }
  }

  isOver() {
    return this.finished.length >= this.players.length || this.timeLeft <= 0;
  }

  getResults() {
    const done = new Set(this.finished);
    const rest = this.players
      .filter((p) => p.alive)
      .map((p) => ({ p, d: Math.hypot(p.x - this.finish.x, p.z - this.finish.z) }))
      .sort((a, b) => a.d - b.d);
    const order = [...this.finished, ...rest.map((r) => r.p.id)];
    return order.map((id) => ({ id, detail: done.has(id) ? 'finished' : 'DNF' }));
  }

  // Record candidate: the fastest finish. Nobody reached the beacon -> no
  // record (a maze DNF is not worth one).
  highscore() {
    let topId = null;
    let topT = Infinity;
    for (const [id, t] of this.finishTimes) {
      if (t < topT) {
        topId = id;
        topT = t;
      }
    }
    const p = topId && this.players.find((q) => q.id === topId);
    if (!p) return null;
    const m = Math.floor(topT / 60);
    const s = (topT % 60).toFixed(1).padStart(4, '0');
    return {
      id: p.id, name: p.name, colorIndex: p.colorIndex,
      value: topT, display: `${m}:${s}`, better: 'min',
    };
  }

  state() {
    return { t: Math.max(0, Math.ceil(this.timeLeft)), done: this.finished.length };
  }

  serializeStatic() {
    return { n: this.N, s: this.S, walls: this.walls, finish: this.finish };
  }
}
