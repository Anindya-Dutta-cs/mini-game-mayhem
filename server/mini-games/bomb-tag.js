// Bomb Tag: hug others to pass the bomb away. Three rounds, each ending
// with the bomb exploding: the holder is blown up and everyone near the
// blast is thrown off their feet. Whoever is still standing after three
// blasts wins.
import { BaseGame } from './base-game.js';

// Round tuning (world units / seconds). Times are scaled by MGM_TIME_SCALE
// (see BaseGame) so CI demos shrink the whole flow, not just the cap.
export const BOOM = {
  rounds: 3,      // rounds (bomb explosions) per game
  fuse: 6.5,      // first fuse length; each round burns a little faster
  fuseMin: 4.2,
  fuseStep: 0.5,
  hug: 1.35,      // pass radius — hugging hands the bomb over
  passCd: 0.25,   // min time between hand-offs
  armCd: 0.4,     // no instant re-pass right after the bomb is armed
  startDelay: 2.5, // round 1 grace before the bomb appears
  roundDelay: 2.0, // pause after the blast before the next round is set up
  blastPause: 2.6, // explosion aftermath everyone gets to watch
  knockRadius: 4.2, // blast knockback reach
  knock: 8,       // knockback impulse at the epicenter (units/s)
  knockDamp: 3.0, // natural decay of the knockback velocity
};

export class BombTag extends BaseGame {
  static id = 'bomb-tag';
  static duration = 45; // overall safety cap; the 3 rounds take ~30s
  // Pass-through players: the generic bump separation keeps players at
  // least 1.8 units apart, which is wider than the 1.35-unit hug radius,
  // so the bomb could never be handed over. Hugging needs real contact.
  static bump = false;

  constructor(ctx) {
    super(ctx);
    this.holderId = null;
  }

  init() {
    this.spawnRing(8);
    this.holderId = null;
    this.round = 1;
    this.booms = 0;
    this.total = BOOM.fuse * this.timeScale;
    this.fuse = 0;
    this.holdCd = 0;
    this.phase = 'wait'; // wait (arming pause) | live (bomb in play) | boom (blast aftermath)
    this.waitT = BOOM.startDelay * this.timeScale;
    this.boomT = 0;
    this.knockT = 0;
    this.finished = false;
  }

  get bounds() {
    return { kind: 'circle', r: 10 };
  }

  get holder() {
    return this.players.find((p) => p.id === this.holderId && p.alive) || null;
  }

  beginRound() {
    if (this.alive.length < 2) {
      this.finished = true;
      return;
    }
    // Prefer someone who was not just holding it (the victim is gone anyway).
    let pool = this.alive.filter((p) => p.id !== this.holderId);
    if (!pool.length) pool = this.alive;
    const h = pool[(Math.random() * pool.length) | 0];
    this.holderId = h.id;
    h.st = 'bomb';
    this.fuse = this.total;
    this.holdCd = BOOM.armCd * this.timeScale;
    this.phase = 'live';
  }

  // The round ends with a bang: the holder is eliminated, everyone inside
  // the blast radius gets a server-side knockback (so all clients see the
  // same flight) and a single broadcast carries the epicentre for the
  // explosion visuals / sound on every client.
  explode() {
    const h = this.holder;
    if (!h) return;
    const x = h.x;
    const z = h.z;
    this.eliminate(h, 'ghost');
    this.booms++;
    this.holderId = null;

    const knocked = [];
    for (const q of this.alive) {
      const dx = q.x - x;
      const dz = q.z - z;
      const d = Math.hypot(dx, dz);
      if (d >= BOOM.knockRadius) continue;
      const f = (1 - d / BOOM.knockRadius) * BOOM.knock;
      const l = Math.max(d, 0.001);
      q.kx = (dx / l) * f;
      q.kz = (dz / l) * f;
      knocked.push(q.id);
    }
    this.knockT = 0.5 * this.timeScale;

    this.phase = 'boom';
    this.boomT = BOOM.blastPause * this.timeScale;
    this.total = Math.max(BOOM.fuseMin, this.total - BOOM.fuseStep * this.timeScale);

    if (this.io) {
      this.io.to(this.lobby.id).emit('game:boom', {
        x: +x.toFixed(2),
        z: +z.toFixed(2),
        victim: h.id,
        rd: this.round,
        kn: knocked,
      });
    }
  }

  // Blast knockback flight: decaying velocity applied on top of the normal
  // movement, clamped inside the ring so a blast never throws anyone out.
  applyKnock(dt) {
    if (this.knockT <= 0) return;
    this.knockT -= dt;
    const damp = Math.exp(-BOOM.knockDamp * dt);
    const r = 9.6;
    for (const q of this.alive) {
      if (!Number.isFinite(q.kx) || !Number.isFinite(q.kz)) continue;
      q.x += q.kx * dt;
      q.z += q.kz * dt;
      q.kx *= damp;
      q.kz *= damp;
      const d = Math.hypot(q.x, q.z);
      if (d > r) {
        q.x = (q.x / d) * r;
        q.z = (q.z / d) * r;
      }
    }
  }

  update(dt) {
    this.timeLeft -= dt;
    this.holdCd -= dt;
    this.applyKnock(dt);

    if (this.phase === 'wait') {
      this.waitT -= dt;
      if (this.waitT <= 0) this.beginRound();
    } else if (this.phase === 'live') {
      const h = this.holder;
      if (!h || this.alive.length < 2) {
        // Holder disconnected (or the game emptied): re-arm or wrap up.
        if (this.alive.length >= 2) this.beginRound();
        else this.finished = true;
        return;
      }
      this.fuse -= dt;
      if (this.fuse <= 0) {
        this.explode();
        return;
      }
      if (this.holdCd <= 0) {
        for (const q of this.alive) {
          if (q === h) continue;
          if (Math.hypot(q.x - h.x, q.z - h.z) < BOOM.hug) {
            h.st = '';
            this.holderId = q.id;
            q.st = 'bomb';
            this.holdCd = BOOM.passCd * this.timeScale;
            break;
          }
        }
      }
    } else if (this.phase === 'boom') {
      this.boomT -= dt;
      if (this.boomT <= 0) {
        if (this.booms >= BOOM.rounds || this.alive.length < 2) {
          this.finished = true;
          return;
        }
        this.round++;
        this.phase = 'wait';
        this.waitT = BOOM.roundDelay * this.timeScale;
      }
    }
  }

  isOver() {
    return this.timeLeft <= 0 || this.finished;
  }

  getResults() {
    const map = new Map(this.players.map((p) => [p.id, p]));
    const order = [...this.alive.map((p) => p.id), ...this.elim.slice().reverse()];
    return order.map((id) => ({ id, detail: map.get(id)?.alive ? 'survived' : 'boom' }));
  }

  state() {
    return {
      t: Math.max(0, Math.ceil(this.timeLeft)),
      holder: this.holderId,
      fuse: +Math.max(0, this.fuse).toFixed(2),
      rd: this.round,
      tr: BOOM.rounds,
    };
  }
}
