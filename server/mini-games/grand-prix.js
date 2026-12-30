// =============================================================================
// Grand Prix - server mini-game adapter for the racing mode.
//
// Implements the platform's BaseGame interface so the racing mode runs
// through the standard round flow (countdown -> begin -> playing -> end)
// while RacingServer (server/racing/) holds all the authoritative race
// logic. Movement is 'custom': each client simulates its own car for
// responsiveness and reports state; the server validates laps/positions.
//
// NOT part of the spin-wheel pool by design (a 5-lap race does not fit the
// party pacing). The host launches it from the lobby with the "Start
// Racing" button (race:start), which routes through the same round
// machinery. To also let the wheel draw it, add this def to GAMES in
// server/mini-games/index.js.
// =============================================================================
import { BaseGame } from './base-game.js';
import { raceLobbyManager } from '../racing/RaceLobbyManager.js';

export class GrandPrix extends BaseGame {
  static id = 'grand-prix';
  static duration = 420; // 7-minute hard cap (safety net, not the race length)
  static movement = 'custom';
  static bump = false;

  constructor(opts) {
    super(opts);
    this.race = null;
    this.trackId = (opts && opts.trackId) || null;
  }

  init() {
    this.race = raceLobbyManager.createRace({
      lobbyId: this.lobby.id,
      io: this.io,
      players: this.players.map((p) => ({ id: p.id, name: p.name, colorIndex: p.colorIndex })),
      trackId: this.trackId,
      duration: this.timeLeft,
    });
  }

  /** Countdown is over: green light, cars may move. */
  start() {
    super.start();
    if (this.race) this.race.start();
  }

  /**
   * Custom movement: the lobby players mirror their authoritative car states
   * (x/y/z/yaw) so the standard 20 Hz world:snapshot carries the transforms
   * for remote-car interpolation. Note the sign flip: physics yaw is CCW,
   * the client applies world snapshots directly as three.js rotations.
   */
  movementStep() {
    if (!this.race) return;
    for (const p of this.players) {
      const c = this.race.carFor(p.id);
      if (!c) continue;
      p.x = +c.x.toFixed(2);
      p.y = +c.y.toFixed(2);
      p.z = +c.z.toFixed(2);
      p.yaw = +(-c.yaw).toFixed(3);
      p.st = c.finished ? 'finish' : '';
    }
  }

  update(dt) {
    super.update(dt);
    if (this.race) this.race.update(dt);
  }

  /** Client car-state report -> authoritative race. */
  onCarState(p, data) {
    if (this.race && p && !p.spec) this.race.onCarState(p.id, data);
  }

  onPlayerLeft(id) {
    if (this.race) this.race.onPlayerLeft(id);
    super.onPlayerLeft(id);
  }

  isOver() {
    if (!this.race) return true;
    return this.race.isOver() || this.timeLeft <= 0;
  }

  getResults() {
    return this.race ? this.race.getResults() : [];
  }

  // Record candidate: the winner's total race time. Retirements and races
  // without a classified finisher set no record.
  highscore() {
    if (!this.race) return null;
    let top = null;
    for (const c of this.race.cars.values()) {
      if (c.left || c.dnf || !c.finished) continue;
      if (!top || c.finishTime < top.finishTime) top = c;
    }
    const p = top && this.players.find((q) => q.id === top.id);
    if (!p || !Number.isFinite(top.finishTime)) return null;
    const t = top.finishTime;
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60).toString().padStart(2, '0');
    return {
      id: p.id, name: p.name, colorIndex: p.colorIndex,
      value: t, display: `${m}:${s} race`, better: 'min',
    };
  }

  state() {
    return this.race ? this.race.snapshot() : {};
  }

  serializeStatic() {
    return this.race ? this.race.staticData() : {};
  }
}
