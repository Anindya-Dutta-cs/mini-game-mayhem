// Round flow for one lobby (all phases run here, 20 Hz tick):
//
//   hub -> lottery (wheel spins) -> countdown -> playing -> intermission
//        -> (next round) ... -> final standings -> hub
//
// Movement is server-authoritative: clients send input vectors, the tick
// advances every player, and world:snapshot carries the result (plus the
// active mini-game's dynamic state as snapshot.g).
import { LotterySession } from './lottery.js';
import { pickFromRemaining, gameClass, gameDef } from './mini-games/index.js';
import { step, separate } from './physics.js';
import { saveWallets } from './persist.js';

const TICK_MS = 50;
const POINTS = [5, 3, 2, 1, 1, 1, 1, 1];
// Coin placement payout per round (by finishing position). Every game pays
// these into the winner's wallet; games with collectibles (Coin Rush) add
// their own on top via the optional game.payout() hook. DNF gets nothing.
// Tune freely — this is the source side of the coin economy.
const COIN_PAYOUT = [15, 10, 6, 4, 3, 2, 1, 1];
const INTERMISSION_MS = 7000;
const COUNTDOWN_STEP_MS = 1000;
const LOTTERY_PACE_MS = 3200;
const START_DELAY_MS = 5000;
const FINAL_MS = 9000;
const SPIN_TIMEOUT_MS = 15000;
const HUB_RADIUS = 19.4;
// Min players needed to start a party session (the party rule: 2). For
// solo testing run `MGM_MIN_PLAYERS=1 npm start` so a lone host can spin
// the wheel - the automated test suite uses exactly that.
const MIN_PLAYERS_TO_START = parseInt(process.env.MGM_MIN_PLAYERS, 10) || 2;

export class RoundManager {
  constructor(io) {
    this.io = io;
    this.sessions = new Map(); // lobbyId -> session
  }

  /* ------------------------------------------------ setup */

  attach(lobby) {
    if (this.sessions.has(lobby.id)) return;
    const session = {
      lobby,
      phase: 'hub', // hub | lottery | countdown | playing | intermission | final
      lottery: null,
      playlist: [],
      roundIndex: -1,
      game: null,
      lastGameState: null,
      timers: new Set(),
      turnTimer: null,
      lastTick: Date.now(),
    };
    this.sessions.set(lobby.id, session);
    session.tick = setInterval(() => this.tickSession(session), TICK_MS);
  }

  cancel(lobbyId) {
    const session = this.sessions.get(lobbyId);
    if (!session) return;
    clearInterval(session.tick);
    this.clearTimers(session);
    this.sessions.delete(lobbyId);
  }

  // Stop every session at once (tick + timers). Used on process shutdown
  // so no stray 20 Hz interval keeps the server alive.
  shutdown() {
    for (const lobbyId of [...this.sessions.keys()]) this.cancel(lobbyId);
  }

  schedule(session, ms, fn) {
    const t = setTimeout(() => {
      session.timers.delete(t);
      fn();
    }, ms);
    session.timers.add(t);
    return t;
  }

  clearTimers(session) {
    for (const t of session.timers) clearTimeout(t);
    session.timers.clear();
    if (session.turnTimer) {
      clearTimeout(session.turnTimer);
      session.turnTimer = null;
    }
  }

  setPhase(session, phase) {
    session.phase = phase;
    const { lobby } = session;
    lobby.state = phase === 'hub' ? 'lobby' : phase === 'lottery' ? 'lottery' : 'in-game';
    this.io.to(lobby.id).emit('lobby:state', lobby.serialize());
  }

  sys(session, text) {
    this.io.to(session.lobby.id).emit('chat:message', { system: true, text });
  }

  /* ------------------------------------------------ the tick */

  tickSession(session) {
    const now = Date.now();
    let dt = (now - session.lastTick) / 1000;
    session.lastTick = now;
    dt = Math.min(dt, 0.15);

    const { lobby, phase } = session;
    if (phase === 'hub') {
      for (const p of lobby.players.values()) step(p, dt, { kind: 'circle', r: HUB_RADIUS });
      separate([...lobby.players.values()]);
    } else if (phase === 'playing' && session.game) {
      const g = session.game;
      if (g.constructor.movement === 'custom') {
        g.movementStep(dt);
      } else {
        for (const p of g.players) step(p, dt, g.bounds);
        if (g.constructor.bump) separate(g.players);
      }
      g.update(dt);
      if (g.isOver()) {
        this.endRound(session);
        return;
      }
    }

    if (phase !== 'lottery') {
      this.io.to(lobby.id).emit('world:snapshot', this.buildSnapshot(session));
    }
  }

  buildSnapshot(session) {
    const { lobby, phase, game } = session;
    const players = [...lobby.players.values()].map((p) => ({
      id: p.id,
      n: p.name,
      c: p.colorIndex,
      x: +p.x.toFixed(2),
      y: +p.y.toFixed(2),
      z: +p.z.toFixed(2),
      r: +p.yaw.toFixed(2),
      sc: p.score,
      al: p.alive,
      sp: p.spec,
      dc: p.connected === false, // brief disconnect: seat held, avatar frozen
      st: p.st,
      hp: p.hp,
      spd: p.speed,
    }));
    const g = game && (phase === 'playing' || phase === 'countdown' || phase === 'intermission') ? game.state() : null;
    return { t: Date.now(), players, g };
  }

  /* ------------------------------------------------ lottery (wheel) */

  startLottery(lobby, socket, cb) {
    const session = this.sessions.get(lobby.id);
    if (!session) return cb && cb({ ok: false, error: 'Lobby not found.' });
    if (lobby.hostId !== socket.id) return cb && cb({ ok: false, error: 'Only the host can start the game.' });
    if (session.phase !== 'hub') return cb && cb({ ok: false, error: 'A game is already in progress.' });
    if (lobby.players.size < MIN_PLAYERS_TO_START) return cb && cb({ ok: false, error: `At least ${MIN_PLAYERS_TO_START} player(s) are needed to start.` });

    for (const p of lobby.players.values()) {
      p.score = 0;
      p.spec = false;
    }
    // Mirror the session-score reset into the persistent wallets: a rejoin
    // mid-session must restore the CURRENT session's score, so the snapshot
    // must never carry points from an earlier session.
    saveWallets(lobby.players.values());

    // Small lobbies spin twice, interleaved round-robin.
    const spinsPerPlayer = lobby.players.size <= 4 ? 2 : 1;
    session.lottery = new LotterySession([...lobby.players.keys()], spinsPerPlayer);
    session.playlist = [];
    session.roundIndex = -1;
    session.game = null;
    this.setPhase(session, 'lottery');
    this.sys(session, 'The wheel is live! Drawing the game lineup for this session.');
    this.emitTurn(session);
    cb && cb({ ok: true });
  }

  onSpin(socket) {
    const session = this.sessionBySocket(socket);
    if (!session || session.phase !== 'lottery') return;
    const current = session.lottery.current();
    if (!current || current.id !== socket.id) return; // not your turn
    this.doSpin(session, socket.id);
  }

  doSpin(session, spinnerId) {
    if (session.turnTimer) {
      clearTimeout(session.turnTimer);
      session.turnTimer = null;
    }
    const spinner = session.lobby.players.get(spinnerId);
    const game = pickFromRemaining(session.playlist);
    session.lottery.markDone(spinnerId);
    session.playlist.push(game);
    this.io.to(session.lobby.id).emit('lottery:result', {
      game,
      playlist: session.playlist,
      spinnerId,
      spinnerName: spinner ? spinner.name : 'Someone',
    });
    session.paceTimer = this.schedule(session, LOTTERY_PACE_MS, () => this.emitTurn(session));
  }

  emitTurn(session) {
    if (session.phase !== 'lottery') return;
    const current = session.lottery.current();
    if (!current) return this.completeLottery(session);
    const spinner = session.lobby.players.get(current.id);
    if (!spinner) {
      // Stale entry (player left); belt and braces.
      session.lottery.removePlayer(current.id);
      return this.emitTurn(session);
    }
    this.io.to(session.lobby.id).emit('lottery:turn', {
      spinnerId: spinner.id,
      spinnerName: spinner.name,
      spinNumber: session.lottery.doneCount + 1,
      totalSpins: session.lottery.total,
      playlist: session.playlist,
    });
    // Auto-spin after a while so the lobby never stalls.
    session.turnTimer = setTimeout(() => {
      session.turnTimer = null;
      if (session.phase === 'lottery' && session.lottery.current()?.id === spinner.id) {
        this.doSpin(session, spinner.id);
      }
    }, SPIN_TIMEOUT_MS);
  }

  completeLottery(session) {
    this.io.to(session.lobby.id).emit('lottery:complete', { playlist: session.playlist });
    this.schedule(session, START_DELAY_MS, () => this.startRound(session, 0));
  }

  /* ------------------------------------------------ rounds */

  startRound(session, index) {
    const { lobby } = session;
    const participants = [...lobby.players.values()].filter((p) => !p.spec);
    if (participants.length < MIN_PLAYERS_TO_START) {
      this.sys(session, `Not enough players — session over (${participants.length} left).`);
      return this.toHub(session);
    }

    session.roundIndex = index;
    const def = session.playlist[index];
    const G = gameClass(def.id);
    const game = new G({ lobby, players: participants, io: this.io });
    game.init();
    session.game = game;
    this.launchRound(session, game, def);
  }

  // Countdown -> begin -> safety-net launch shared by every round (party
  // games and Grand Prix races both use it).
  launchRound(session, game, def) {
    const { lobby } = session;
    const payload = {
      roundIndex: session.roundIndex + 1,
      totalRounds: session.playlist.length,
      game: def,
      meta: game.serializeStatic(),
      duration: Math.ceil(game.timeLeft),
      playing: false,
    };
    session.lastGameState = payload;

    this.setPhase(session, 'countdown');
    this.io.to(lobby.id).emit('game:state', payload);
    this.sys(session, `Game ${session.roundIndex + 1}: ${def.name}`);

    for (let t = 3; t >= 1; t--) {
      this.schedule(session, (3 - t + 1) * COUNTDOWN_STEP_MS, () => {
        this.io.to(lobby.id).emit('game:countdown', { t });
      });
    }
    this.schedule(session, 4 * COUNTDOWN_STEP_MS, () => {
      if (session.phase !== 'countdown') return;
      game.start();
      this.setPhase(session, 'playing');
      this.io.to(lobby.id).emit('game:begin', {
        endsAt: Date.now() + game.timeLeft * 1000,
        serverNow: Date.now(),
      });
    });
    // Safety net: never let a round run more than timeLeft + 10s.
    this.schedule(session, (game.timeLeft + 10) * 1000, () => {
      if (session.phase === 'playing' && session.game === game) this.endRound(session);
    });
  }

  /* ------------------------------------------------ Grand Prix (host race) */

  // Launch a 5-lap race with the whole lobby, bypassing the wheel. Solo
  // practice is allowed; the party flow itself is untouched.
  startRace(lobby, socket, cb) {
    const session = this.sessions.get(lobby.id);
    if (!session) return cb && cb({ ok: false, error: 'Lobby not found.' });
    if (lobby.hostId !== socket.id) return cb && cb({ ok: false, error: 'Only the host can start the race.' });
    if (session.phase !== 'hub') return cb && cb({ ok: false, error: 'A game is already in progress.' });
    const participants = [...lobby.players.values()].filter((p) => !p.spec);
    if (participants.length < 1) return cb && cb({ ok: false, error: 'Nobody here to race.' });

    for (const p of lobby.players.values()) {
      p.score = 0;
      p.spec = false;
    }
    saveWallets(lobby.players.values()); // mirror the score reset (see startLottery)

    session.playlist = [gameDef('grand-prix')];
    session.roundIndex = 0;
    const G = gameClass('grand-prix');
    const game = new G({ lobby, players: participants, io: this.io });
    game.init();
    session.game = game;
    this.launchRound(session, game, session.playlist[0]);
    const meta = session.lastGameState?.meta || {};
    cb && cb({ ok: true, track: meta.trackName });
  }

  // Car-state reports from racing clients -> the active race (validated,
  // rate-limited and anti-cheated inside the racing server).
  onRaceCarState(lobby, socket, data) {
    const session = this.sessions.get(lobby.id);
    if (!session || session.phase !== 'playing' || !session.game) return;
    const p = lobby.players.get(socket.id);
    if (!p || p.spec) return;
    if (typeof session.game.onCarState === 'function') session.game.onCarState(p, data || {});
  }

  endRound(session) {
    if (session.phase !== 'playing' || !session.game) return;
    const game = session.game;
    const results = game.getResults();
    // In-game collectibles (e.g. Coin Rush pickups) pay into the wallet
    // through the optional payout() hook: Map playerId -> coins earned.
    const payouts = (typeof game.payout === 'function' ? game.payout() : null) || new Map();
    const detail = [];
    results.forEach((r, i) => {
      const p = session.lobby.players.get(r.id);
      // DNF (racing): not classified, no points - a retirement must never
      // out-score a car that was still racing at the flag.
      const pts = r.dnf ? 0 : (POINTS[i] || 1);
      const coinsEarned = (r.dnf ? 0 : (COIN_PAYOUT[i] || 1)) + (payouts.get(r.id) || 0);
      if (p) {
        p.score += pts;
        p.coins += coinsEarned;
      }
      detail.push({
        id: r.id,
        name: p ? p.name : '?',
        colorIndex: p ? p.colorIndex : 0,
        detail: r.detail,
        dnf: !!r.dnf,
        pts,
        coinsEarned,
        totalScore: p ? p.score : pts,
      });
    });

    // Highscore record for this game: the game reports the round's best
    // performance (biggest coin haul, most splats, fastest time, wins) and
    // the lobby keeps the all-time best on its records board. Must run
    // before setPhase below - the lobby:state it emits carries the board.
    if (typeof session.lobby.recordResult === 'function' && typeof game.highscore === 'function') {
      session.lobby.recordResult(session.playlist[session.roundIndex], game.highscore());
    }

    // Bank every wallet to disk right away: a crash, a Ctrl-C or a player
    // who never logs out cleanly must not lose the coins that were just
    // paid out (removePlayer re-saves on top of this snapshot).
    saveWallets(session.lobby.players.values());

    session.game = null;
    const hasNext = session.roundIndex + 1 < session.playlist.length;
    const nextDef = hasNext ? session.playlist[session.roundIndex + 1] : null;

    this.setPhase(session, 'intermission');
    this.io.to(session.lobby.id).emit('round:end', {
      roundIndex: session.roundIndex + 1,
      totalRounds: session.playlist.length,
      game: session.playlist[session.roundIndex],
      results: detail,
      hasNext,
      nextGame: nextDef,
    });

    this.schedule(session, INTERMISSION_MS, () => {
      if (hasNext) this.startRound(session, session.roundIndex + 1);
      else this.endSeries(session);
    });
  }

  endSeries(session) {
    const { lobby } = session;
    session.game = null;
    const standings = [...lobby.players.values()]
      .sort((a, b) => b.score - a.score)
      .map((p) => ({ id: p.id, name: p.name, colorIndex: p.colorIndex, score: p.score, coins: p.coins }));
    this.setPhase(session, 'final');
    this.io.to(lobby.id).emit('game:over', { standings });
    if (standings[0]) {
      this.sys(session, `Session over — the champion is ${standings[0].name}!`);
    }
    this.schedule(session, FINAL_MS, () => this.toHub(session));
  }

  toHub(session) {
    const { lobby } = session;
    session.playlist = [];
    session.roundIndex = -1;
    session.game = null;
    session.lastGameState = null;
    for (const p of lobby.players.values()) {
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.random() * 6;
      p.x = +(Math.cos(a) * r).toFixed(2);
      p.z = +(Math.sin(a) * r).toFixed(2);
      p.y = 0;
      p.vy = 0;
      p.onGround = true;
      p.alive = true;
      p.spec = false;
      p.st = '';
      p.hp = 1;
      p.speed = 6.5;
      p.input = { mx: 0, mz: 0, j: false };
    }
    this.setPhase(session, 'hub');
  }

  /* ------------------------------------------------ events from sockets */

  onAction(lobby, socket, data) {
    const session = this.sessions.get(lobby.id);
    if (!session || session.phase !== 'playing' || !session.game) return;
    const p = lobby.players.get(socket.id);
    if (!p || p.spec) return;
    session.game.onAction(p, data || {});
  }

  onPlayerJoined(lobby, socket) {
    const session = this.sessions.get(lobby.id);
    if (!session) return;
    const p = lobby.players.get(socket.id);
    if (p && p.spec && session.lastGameState) {
      // Late joiner: catch them up on the running round so they can spectate.
      socket.emit('game:state', { ...session.lastGameState, playing: session.phase === 'playing' });
    }
  }

  // Called after a player already left the lobby (kick or disconnect).
  onPlayerLeft(lobby, playerId) {
    const session = this.sessions.get(lobby.id);
    if (!session) return;

    if (session.phase === 'lottery') {
      const current = session.lottery.current();
      session.lottery.removePlayer(playerId);
      const next = session.lottery.current();
      if (!next) {
        this.clearTimers(session);
        if (session.playlist.length === 0) {
          this.toHub(session);
          return;
        }
        this.completeLottery(session);
      } else if (current && current.id === playerId) {
        this.clearTimers(session);
        session.paceTimer = this.schedule(session, 400, () => this.emitTurn(session));
      }
    }

    if (session.phase === 'playing' && session.game) {
      session.game.onPlayerLeft(playerId);
      if (session.game.isOver()) this.endRound(session);
    }

    if (lobby.players.size === 0) this.cancel(lobby.id);
  }

  sessionBySocket(socket) {
    for (const session of this.sessions.values()) {
      if (session.lobby.players.has(socket.id)) return session;
    }
    return null;
  }
}
