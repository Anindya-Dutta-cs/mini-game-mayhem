// Regression checks for the coin economy + highscores board:
//   - endRound pays placement points AND coin payouts into wallets, adds
//     the game's payout() pickups on top, and DNF rows earn nothing
//   - endRound banks the game's highscore() candidate on the lobby records
//     board (visible via serialize().records -> lobby:state)
//   - Lobby.recordResult keeps the better candidate ('max' vs 'min' metrics)
//   - CoinRush reports its biggest haul as the record candidate (null when
//     nobody grabbed a coin); the BaseGame default banks a wins metric
// Run: node test/coins-records.js
import { RoundManager } from '../server/rounds.js';
import { Lobby } from '../server/lobby.js';
import { CoinRush } from '../server/mini-games/coin-rush.js';
import { FloorIsLava } from '../server/mini-games/floor-is-lava.js';
import { GAMES } from '../server/mini-games/index.js';

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

function fakeSocket(id) {
  return { id, join() {} };
}

const io = { to() { return { emit() {} }; } };
const def = (id) => GAMES.find((g) => g.id === id);
const rm = new RoundManager(io);
const lobby = new Lobby({ hostSocket: fakeSocket('h'), playerName: 'Host', lobbyName: 'T', isPublic: false });
const a = lobby.addPlayer(fakeSocket('a'), 'Alice');
const b = lobby.addPlayer(fakeSocket('b'), 'Bob');
rm.attach(lobby);
const session = rm.sessions.get(lobby.id);

// ------------------------------------------- 1. endRound pays wallets + banks records
{
  session.phase = 'playing';
  session.playlist = [def('coin-rush')];
  session.roundIndex = 0;
  const game = new CoinRush({ lobby, players: [a, b], io });
  game.init();
  game.counts.set(a.id, 12);
  game.counts.set(b.id, 5);
  session.game = game;
  rm.endRound(session);

  const detail = [...lobby.players.values()];
  assert(a.score === 5, `winner scores 5 pts (got ${a.score})`);
  assert(b.score === 3, `runner-up scores 3 pts (got ${b.score})`);
  assert(a.coins === 15 + 12, `winner wallet = 15 placement + 12 picked up (got ${a.coins})`);
  assert(b.coins === 10 + 5, `runner-up wallet = 10 placement + 5 picked up (got ${b.coins})`);

  const rec = lobby.records.get('coin-rush');
  assert(rec, 'coin-rush record banked');
  assert(rec.name === 'Alice' && rec.display === '12 coins', `record is the biggest haul (got ${rec && rec.display} by ${rec && rec.name})`);

  const snap = lobby.serialize();
  assert(snap.records.length === 1 && snap.records[0].gameId === 'coin-rush', 'serialize() carries the records for lobby:state');
  assert(snap.players.every((p) => typeof p.coins === 'number'), 'serialize() carries every wallet');
}

// ------------------------------------------------- 2. DNF earns no points, no coins
{
  session.phase = 'playing';
  session.playlist = [def('grand-prix')];
  session.roundIndex = 0;
  const beforeA = { score: a.score, coins: a.coins };
  const beforeB = { score: b.score, coins: b.coins };
  session.game = {
    getResults: () => [
      { id: b.id, detail: 'DNF', dnf: true },
      { id: a.id, detail: 'finished' },
    ],
    payout: () => new Map(),
    highscore: () => null,
  };
  rm.endRound(session);
  assert(b.score === beforeB.score && b.coins === beforeB.coins, 'DNF row earns no points and no coins');
  assert(a.score === beforeA.score + 3 && a.coins === beforeA.coins + 10, `classified row earns pts[1] + coin payout[1] (got ${a.score - beforeA.score} pts, +${a.coins - beforeA.coins} coins)`);
}

// ------------------------------------- 3. recordResult keeps the better candidate
{
  const maze = def('maze-dash');
  lobby.recordResult(maze, { id: 'x', name: 'X', colorIndex: 0, value: 45.2, display: '0:45.2', better: 'min' });
  lobby.recordResult(maze, { id: 'y', name: 'Y', colorIndex: 1, value: 38.9, display: '0:38.9', better: 'min' });
  assert(lobby.records.get('maze-dash').name === 'Y', 'faster time replaces the min-metric record');
  lobby.recordResult(maze, { id: 'x', name: 'X', colorIndex: 0, value: 52, display: '0:52.0', better: 'min' });
  assert(lobby.records.get('maze-dash').name === 'Y', 'slower time does not replace the min-metric record');
  lobby.recordResult(null, { value: 1 });
  lobby.recordResult(maze, null);
  assert(lobby.records.get('maze-dash'), 'null candidates never clear a standing record');

  const splat = { id: 'snowball-splat', name: 'Snowball Splat' };
  lobby.recordResult(splat, { id: 'x', name: 'X', colorIndex: 0, value: 4, display: '4 splats', better: 'max' });
  lobby.recordResult(splat, { id: 'y', name: 'Y', colorIndex: 1, value: 7, display: '7 splats', better: 'max' });
  assert(lobby.records.get('snowball-splat').name === 'Y', 'bigger haul replaces the max-metric record');
  lobby.recordResult(splat, { id: 'x', name: 'X', colorIndex: 0, value: 3, display: '3 splats', better: 'max' });
  assert(lobby.records.get('snowball-splat').name === 'Y', 'smaller haul does not replace the max-metric record');
}

// -------------------------- 4. CoinRush candidate + the BaseGame wins fallback
{
  const fresh = new CoinRush({ lobby, players: [a, b], io });
  fresh.init();
  assert(fresh.highscore() === null, 'no coins grabbed means no Coin Rush record');
  assert(fresh.payout() instanceof Map && fresh.payout().get(a.id) === 0, 'payout() returns the per-player pickup map');

  const lava = new FloorIsLava({ lobby, players: [a, b], io });
  a.alive = true;
  b.alive = false;
  const win1 = lava.highscore();
  assert(win1 && win1.name === 'Alice' && win1.display === '1 win', `default metric banks a win (got ${win1 && win1.display})`);
  const win2 = lava.highscore();
  assert(win2 && win2.display === '2 wins', `repeat survival grows the win record (got ${win2 && win2.display})`);
  assert(lobby.winCounts.get('floor-is-lava').get(a.id) === 2, 'win counts are kept per-lobby, per-game');
}

rm.cancel(lobby.id);
console.log('ALL COINS/RECORDS CHECKS PASSED');
