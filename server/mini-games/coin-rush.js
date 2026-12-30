// Coin Rush: timed collection; regular coins +1, gold coins +3.
import { BaseGame } from './base-game.js';

const COIN_COUNT = 14;
const PICKUP_RADIUS = 1.15;

export class CoinRush extends BaseGame {
  static id = 'coin-rush';
  static duration = 60;

  constructor(ctx) {
    super(ctx);
    this.coins = new Map();
    this.nextId = 1;
    this.counts = new Map();
  }

  init() {
    this.spawnRing(10);
    this.coins.clear();
    this.counts.clear();
    this.nextId = 1;
    for (const p of this.players) this.counts.set(p.id, 0);
    while (this.coins.size < COIN_COUNT) this.spawnCoin();
  }

  get bounds() {
    return { kind: 'circle', r: 17 };
  }

  spawnCoin() {
    for (let attempt = 0; attempt < 40; attempt++) {
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.random() * 13.5;
      const x = +(Math.cos(a) * r).toFixed(2);
      const z = +(Math.sin(a) * r).toFixed(2);
      const tooClose = [...this.coins.values()].some((c) => Math.hypot(c.x - x, c.z - z) < 2.5)
        || this.players.some((p) => Math.hypot(p.x - x, p.z - z) < 2);
      if (!tooClose) {
        this.coins.set('c' + this.nextId++, { x, z, g: Math.random() < 0.12 });
        return;
      }
    }
    this.coins.set('c' + this.nextId++, { x: 0, z: 0, g: false });
  }

  update(dt) {
    this.timeLeft -= dt;
    for (const [id, c] of this.coins) {
      for (const p of this.alive) {
        if (Math.hypot(p.x - c.x, p.z - c.z) < PICKUP_RADIUS) {
          this.coins.delete(id);
          this.counts.set(p.id, (this.counts.get(p.id) || 0) + (c.g ? 3 : 1));
          break;
        }
      }
    }
    while (this.coins.size < COIN_COUNT) this.spawnCoin();
  }

  isOver() {
    return this.timeLeft <= 0;
  }

  getResults() {
    return [...this.players]
      .sort((a, b) => (this.counts.get(b.id) || 0) - (this.counts.get(a.id) || 0))
      .map((p) => ({ id: p.id, detail: `${this.counts.get(p.id) || 0} coins` }));
  }

  // Wallet payout hook (rounds.js endRound): every coin picked up during
  // the rush lands in the player's persistent lobby wallet, on top of the
  // standard placement payout.
  payout() {
    return new Map(this.counts);
  }

  // Record candidate: the biggest single-rush coin haul. No coins grabbed,
  // no record.
  highscore() {
    let topP = null;
    let topN = 0;
    for (const p of this.players) {
      const n = this.counts.get(p.id) || 0;
      if (n > topN) {
        topP = p;
        topN = n;
      }
    }
    if (!topP || topN <= 0) return null;
    return {
      id: topP.id, name: topP.name, colorIndex: topP.colorIndex,
      value: topN, display: `${topN} coin${topN === 1 ? '' : 's'}`, better: 'max',
    };
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      coins: [...this.coins.entries()].map(([id, c]) => ({ i: id, x: c.x, z: c.z, g: c.g })),
    };
  }
}
