// Bomb Tag: hug others to pass the bomb away; whoever holds it at zero is out.
import { BaseGame } from './base-game.js';

export class BombTag extends BaseGame {
  static id = 'bomb-tag';
  static duration = 80;
  // Pass-through players: the generic bump separation keeps players at
  // least 1.8 units apart, which is wider than the 1.35-unit hug radius,
  // so the bomb could never be handed over. Hugging needs real contact.
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.holder = null;
  }

  init() {
    this.spawnRing(8);
    this.holder = null;
    this.fuse = 6.5;
    this.total = 6.5;
    this.holdCd = 0;
    this.grace = 2.5;
  }

  get bounds() {
    return { kind: 'circle', r: 10 };
  }

  pickHolder(exclude) {
    let list = this.alive.filter((p) => p !== exclude);
    if (!list.length) list = this.alive;
    if (!list.length) return;
    this.holder = list[(Math.random() * list.length) | 0];
    this.holder.st = 'bomb';
    this.fuse = this.total;
    this.holdCd = 0.4;
  }

  update(dt) {
    this.timeLeft -= dt;
    this.grace -= dt;
    this.holdCd -= dt;

    if (!this.holder) {
      if (this.grace <= 0 && this.alive.length >= 2) this.pickHolder(null);
    } else if (!this.holder.alive) {
      this.holder = null;
    } else {
      this.fuse -= dt;
      if (this.fuse <= 0) {
        const prev = this.holder;
        this.eliminate(prev);
        this.holder = null;
        this.total = Math.max(3.6, this.total - 0.5);
        if (this.alive.length >= 2) this.pickHolder(prev);
      } else if (this.holdCd <= 0) {
        for (const q of this.alive) {
          if (q === this.holder) continue;
          if (Math.hypot(q.x - this.holder.x, q.z - this.holder.z) < 1.35) {
            this.holder.st = '';
            this.holder = q;
            q.st = 'bomb';
            this.holdCd = 0.25;
            break;
          }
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
      holder: this.holder ? this.holder.id : null,
      fuse: +Math.max(0, this.fuse).toFixed(2),
    };
  }
}
