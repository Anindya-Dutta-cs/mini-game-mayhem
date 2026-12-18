// Headless simulation: run every mini-game end to end with fake random
// inputs (via the real physics.step) and assert that each one terminates
// cleanly and produces ordered, JSON-safe results.
// Run: node test/simulate.js
import { gameClass, GAMES } from '../server/mini-games/index.js';
import { FreeRoam } from '../server/mini-games/base-game.js';
import { step, separate } from '../server/physics.js';

const DT = 0.05; // same as the 20 Hz server tick
const MAX_TICKS = 2400; // 120 simulated seconds, way over any duration
const IDS = ['p0', 'p1', 'p2', 'p3'];

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

let failures = 0;
const allGames = [...GAMES.map((g) => gameClass(g.id)), FreeRoam];

for (const G of allGames) {
  // Plain lobby stub + player objects shaped exactly like server/lobby.js makes.
  const lobby = { id: 'L1', players: new Map(), state: 'in-game' };
  const roster = IDS.map((id, i) => {
    const p = {
      id,
      name: 'P' + i,
      colorIndex: i,
      x: i, y: 0, z: i, yaw: 0, score: 0,
      spec: false, alive: true, st: '', hp: 1,
      vy: 0, onGround: true, speed: 6.5, moving: false,
      input: { mx: 0, mz: 0, j: false },
      aim: { x: 0, z: 1 },
    };
    lobby.players.set(id, p);
    return p;
  });

  const game = new G({ lobby, players: roster });
  game.init();
  game.start();

  let ticks = 0;
  let lastState = null;
  try {
    while (!game.isOver() && ticks < MAX_TICKS) {
      // Random walk inputs, occasional jumps, actions and aim changes.
      for (const p of roster) {
        if (Math.random() < 0.12) {
          p.input.mx = Math.random() * 2 - 1;
          p.input.mz = Math.random() * 2 - 1;
        }
        if (Math.random() < 0.005) p.input.j = true;
        if (Math.random() < 0.02) p.aim = { x: Math.random() - 0.5, z: Math.random() - 0.5 };
        if (Math.random() < 0.02) game.onAction(p, { aim: p.aim });
      }

      // Mirror exactly what rounds.js does per tick.
      if (G.movement === 'custom') {
        game.movementStep(DT);
      } else {
        for (const p of game.players) step(p, DT, game.bounds);
        if (G.bump) separate(game.players);
      }
      game.update(DT);

      ticks++;
      lastState = game.state();
      JSON.stringify(lastState);
      JSON.stringify(game.serializeStatic());
    }
  } catch (err) {
    console.error('FAIL', G.id || 'free-roam', 'threw during simulation:', err.message);
    console.error(err.stack);
    failures++;
    continue;
  }

  assert(game.isOver(), `${G.id || 'free-roam'} must terminate`);
  const results = game.getResults();
  assert(Array.isArray(results) && results.length > 0 && results.length <= roster.length,
    `${G.id || 'free-roam'} results must be a non-empty ordered list`);
  for (const r of results) {
    assert(roster.some((p) => p.id === r.id), `${G.id || 'free-roam'} unknown id in results`);
    assert(typeof r.detail === 'string', `${G.id || 'free-roam'} detail must be a string`);
  }
  assert(lastState && lastState.t >= 0, `${G.id || 'free-roam'} state timer`);

  console.log('PASS', (G.id || 'free-roam').padEnd(16), `ticks=${String(ticks).padStart(4)}`, `results=${results.length}`);
}

console.log(failures ? `\n${failures} game(s) FAILED` : '\nAll mini-games simulated OK');
process.exit(failures ? 1 : 0);
