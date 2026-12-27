// Base class for every server-side mini-game.
//
// Interface (all optional to override):
//   static id / duration(s) / bump / movement
//   constructor({ lobby, players })   players: array of participants (non-spectators)
//   init()          spawn players, build static state (called once, before countdown)
//   start()         countdown finished - the game is now live
//   movementStep(dt) custom movement (only when static movement === 'custom')
//   update(dt)      game logic per tick (kills, entities, timers)
//   onAction(p, {aim})   player clicked / pressed the action key
//   onPlayerLeft(id)     participant disconnected mid-round
//   isOver()        true when the round should end
//   getResults()   ordered best-first [{ id, detail }]
//   state()        per-tick dynamic payload sent as snapshot.g
//   serializeStatic()  one-time payload sent with game:state (arena layout)
//   highscore()    record candidate for the lobby's Highscores board:
//                  { id, name, colorIndex, value, display, better } or null.
//                  Called once per finished round by the round manager.
//
// Standard movement: the round manager calls physics.step for every player
// using this game's `bounds` before update(dt). Games that need full control
// (sumo impulses) set `static movement = 'custom'` and do it themselves.
export class BaseGame {
  static id = 'free-roam';
  static duration = 60; // seconds
  static bump = true;  // players softly push each other apart
  static movement = 'standard';

  constructor({ lobby, players, io }) {
    this.lobby = lobby;
    this.players = players;
    this.io = io; // Socket.IO server (optional): lets a game broadcast
    // lobby-wide one-shot events (e.g. sumo's game:push impact feedback).
    // MGM_TIME_SCALE shrinks every duration (0.12 => great for CI and demos).
    const scale = parseFloat(process.env.MGM_TIME_SCALE || '1') || 1;
    this.timeScale = scale; // games scale their own internal timers with this
    this.timeLeft = (this.constructor.duration || 60) * scale;
    this.elim = []; // elimination order, first out first
  }

  get alive() {
    return this.players.filter((p) => p.alive);
  }

  get bounds() {
    return { kind: 'circle', r: 19 };
  }

  init() {
    this.spawnRing(7);
  }

  start() {}

  update(dt) {
    this.timeLeft -= dt;
  }

  onAction() {}

  onPlayerLeft(id) {
    const i = this.players.findIndex((p) => p.id === id);
    if (i >= 0) this.players.splice(i, 1);
  }

  isOver() {
    return this.timeLeft <= 0 || this.alive.length <= 1;
  }

  // Survivors first, then the most recently eliminated - best first.
  getResults() {
    const map = new Map(this.players.map((p) => [p.id, p]));
    const order = [...this.alive.map((p) => p.id), ...this.elim.slice().reverse()];
    return order.map((id) => ({ id, detail: map.get(id)?.alive ? 'survived' : 'out' }));
  }

  // Record candidate for the lobby's Highscores board, for the round that
  // just ended. The default metric is wins: every survivor banks a win for
  // this game (kept per-lobby in lobby.winCounts) and the survivor with the
  // most wins becomes the record. Games with a natural per-round metric
  // override this - coin-rush records the biggest coin haul, maze-dash and
  // grand-prix the fastest time, sumo the quickest ring clear, snowball the
  // most splats. Return null (or call super for the wins fallback) to set
  // no record this round. 'better' picks the comparison: 'max' or 'min'.
  highscore() {
    const survivors = this.players.filter((p) => p.alive);
    if (!survivors.length) return null;
    if (!this.lobby || typeof this.lobby.winCounts?.get !== 'function') return null;
    const gameId = this.constructor.id;
    const wins = this.lobby.winCounts.get(gameId) || new Map();
    for (const p of survivors) wins.set(p.id, (wins.get(p.id) || 0) + 1);
    this.lobby.winCounts.set(gameId, wins);
    let top = null;
    for (const p of survivors) {
      if (!top || (wins.get(p.id) || 0) > (wins.get(top.id) || 0)) top = p;
    }
    const n = wins.get(top.id) || 0;
    if (n <= 0) return null;
    return {
      id: top.id, name: top.name, colorIndex: top.colorIndex,
      value: n, display: `${n} win${n === 1 ? '' : 's'}`, better: 'max',
    };
  }

  state() {
    return { t: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  serializeStatic() {
    return {};
  }

  eliminate(p, st = 'ghost') {
    if (p.alive) {
      p.alive = false;
      p.st = st;
      this.elim.push(p.id);
    }
  }

  spawnRing(radius) {
    const n = this.players.length || 1;
    this.players.forEach((p, i) => {
      const a = (i / n) * Math.PI * 2;
      p.x = +(Math.cos(a) * radius).toFixed(2);
      p.z = +(Math.sin(a) * radius).toFixed(2);
      p.y = 0;
      p.vy = 0;
      p.onGround = true;
      p.yaw = Math.atan2(-p.x, -p.z);
      p.alive = true;
      p.st = '';
      p.hp = 1;
      p.speed = 6.5;
      p.input = { mx: 0, mz: 0, j: false };
    });
  }
}

// Free-roam fallback: used if a registry id has no active class.
// Keeps the round loop playable no matter what.
export class FreeRoam extends BaseGame {
  static id = 'free-roam';
  static duration = 30;
  isOver() {
    return this.timeLeft <= 0;
  }
  getResults() {
    return this.players.map((p) => ({ id: p.id, detail: 'free roaming' }));
  }
}
