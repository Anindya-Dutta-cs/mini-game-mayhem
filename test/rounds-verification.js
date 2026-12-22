// Regression checks for the round rework:
//   - Laser Grid and Color Crash are fully removed from the registry
//   - Bomb Tag plays exactly 3 rounds, each ending in a server-broadcast
//     explosion (game:boom) that eliminates the holder and knocks back
//     everyone caught in the blast radius
//   - Floor is Lava floods 80% of an 8x8 grid (51 of 64 tiles) and plays
//     3 rounds, with the round counter carried in the snapshot state
// Run: node test/rounds-verification.js
import { GAMES, gameClass } from '../server/mini-games/index.js';
import { FloorIsLava, LAVA } from '../server/mini-games/floor-is-lava.js';
import { BombTag, BOOM } from '../server/mini-games/bomb-tag.js';

const DT = 0.05;
const MAX_TICKS = 4000; // 200 simulated seconds, way over any round flow

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

function players(n) {
  const roster = [];
  for (let i = 0; i < n; i++) {
    roster.push({
      id: 'p' + i,
      name: 'P' + i,
      colorIndex: i,
      x: i, y: 0, z: i, yaw: 0, score: 0,
      spec: false, alive: true, st: '', hp: 1,
      vy: 0, onGround: true, speed: 6.5, moving: false,
      input: { mx: 0, mz: 0, j: false },
      aim: { x: 0, z: 1 },
    });
  }
  return roster;
}

// ------------------------------------------------------------- 1. registry
{
  assert(!GAMES.some((g) => g.id === 'laser-grid'), 'laser-grid removed from registry');
  assert(!GAMES.some((g) => g.id === 'color-crash'), 'color-crash removed from registry');
  assert(GAMES.length === 6, `six games remain (got ${GAMES.length})`);
  for (const g of GAMES) {
    const C = gameClass(g.id);
    assert(C && C.id === g.id, `active class registered for ${g.id}`);
  }
  console.log('PASS removal (laser-grid + color-crash gone, 6 games left)');
}

// ------------------------------------------------- 2. bomb: blast mechanics
{
  const roster = players(3);
  const game = new BombTag({ lobby: { players: new Map() }, players: roster });
  game.init();
  let armed = false;
  for (let t = 0; t < 200 && !armed; t++) {
    game.update(DT);
    armed = game.phase === 'live';
  }
  assert(armed, 'bomb: round 1 goes live');
  const holder = game.holder;
  const near = roster.find((p) => p !== holder);
  const far = roster.find((p) => p !== holder && p !== near);
  holder.x = 0; holder.z = 0;
  near.x = 2.5; near.z = 0;   // inside the 4.2 blast radius
  far.x = 9; far.z = 9;       // well outside it
  game.fuse = 0.1;
  for (let t = 0; t < 10 && game.phase === 'live'; t++) game.update(DT); // the fuse burns out -> explosion
  assert(game.phase === 'boom', 'bomb: explosion enters the boom phase');
  assert(!holder.alive, 'bomb: the holder is eliminated by the blast');
  assert(near.kx > 3, 'bomb: bystander inside the radius is knocked back');
  assert(!Number.isFinite(far.kx), 'bomb: bystander outside the radius is untouched');
  const x0 = near.x;
  for (let t = 0; t < 10; t++) game.update(DT); // knockback flight
  assert(near.x > x0 + 0.3, 'bomb: knockback visibly moves the bystander away');
  console.log('PASS bomb blast (holder out, radius knockback)');
}

// ---------------------------------------------------- 3. bomb: three rounds
{
  const roster = players(4);
  const events = [];
  const lobby = { id: 'L1', players: new Map() };
  const game = new BombTag({
    lobby,
    players: roster,
    io: { to: () => ({ emit: (ev, d) => events.push({ ev, d }) }) },
  });
  game.init();
  // Everyone stands still and far apart: no hugs, every round runs its fuse.
  let ticks = 0;
  while (!game.isOver() && ticks < MAX_TICKS) {
    game.update(DT);
    JSON.stringify(game.state());
    ticks++;
  }
  assert(game.isOver(), 'bomb: game terminates');
  assert(game.booms === BOOM.rounds, `bomb: exactly ${BOOM.rounds} explosions (got ${game.booms})`);
  const booms = events.filter((e) => e.ev === 'game:boom');
  assert(booms.length === BOOM.rounds, 'bomb: one game:boom broadcast per round');
  for (const e of booms) {
    assert(Number.isFinite(e.d.x) && Number.isFinite(e.d.z), 'bomb: boom epicentre is finite');
    assert(roster.some((p) => p.id === e.d.victim), 'bomb: boom names a real victim');
    assert(Array.isArray(e.d.kn), 'bomb: boom carries the knocked-back ids');
  }
  assert(game.alive.length === 1, 'bomb: one survivor after three blasts');
  const results = game.getResults();
  assert(results.length === 4, 'bomb: every player placed');
  assert(results[0].detail === 'survived', 'bomb: the survivor ranks first');
  assert(results.slice(1).every((r) => r.detail === 'boom'), 'bomb: victims scored as boom');
  console.log('PASS bomb rounds (3 explosions, 3 broadcasts, clean results)');
}

// --------------------------------------------------------- 4. lava: layout
{
  const roster = players(4);
  const game = new FloorIsLava({ lobby: { players: new Map() }, players: roster });
  game.init();
  assert(game.N === 8 && game.tiles.length === 64, 'lava: 8x8 = 64 tiles');
  assert(game.lavaCount === 51, 'lava: 80% of 64 = 51 tiles flood each round');
  const meta = game.serializeStatic();
  assert(meta.n === 8 && meta.s === 3, 'lava: static meta carries the 8x8 grid');
  console.log('PASS lava layout (8x8 grid, 80% share)');
}

// -------------------------------------------------------- 5. lava: 3 rounds
// Run a full lava game; during every warn phase the `onWarn` callback may
// teleport players (perfect play -> safe tile, sitting ducks -> warning tile).
function runLava(n, onWarn) {
  const roster = players(n);
  const game = new FloorIsLava({ lobby: { players: new Map() }, players: roster });
  game.init();
  let warnedTiles = 0;
  let sawRound3 = false;
  let ticks = 0;
  while (!game.isOver() && ticks < MAX_TICKS) {
    game.update(DT);
    const s = game.state();
    JSON.stringify(s);
    sawRound3 = sawRound3 || s.rd === LAVA.rounds;
    if (!warnedTiles && s.ph === 'warn') warnedTiles = s.tiles.filter((t) => t === 1).length;
    if (s.ph === 'warn') onWarn(game);
    ticks++;
  }
  return { game, warnedTiles, sawRound3, ticks };
}

function tileCenter(game, idx) {
  const c = idx % game.N;
  const r = Math.floor(idx / game.N);
  return [(c - (game.N - 1) / 2) * game.S, (r - (game.N - 1) / 2) * game.S];
}

{
  // Perfect play: teleport everyone onto a safe tile during each warning,
  // so the roster survives every flood and all 3 rounds play out.
  const { game, warnedTiles, sawRound3 } = runLava(4, (g) => {
    const [x, z] = tileCenter(g, g.tiles.findIndex((t) => t === 0));
    for (const p of g.players) {
      p.x = x; p.z = z; p.y = 0; p.vy = 0; p.onGround = true;
    }
  });
  assert(game.isOver(), 'lava: game terminates');
  assert(warnedTiles === 51, `lava: a warn phase marks exactly 51 tiles (got ${warnedTiles})`);
  assert(sawRound3, 'lava: round 3 is reached');
  assert(game.finished && game.round === LAVA.rounds, 'lava: finished after 3 rounds');
  assert(game.alive.length === 4, 'lava: perfect play survives all three floods');

  // Sitting ducks: everyone parked on a tile that is about to flood.
  const dead = runLava(4, (g) => {
    const [x, z] = tileCenter(g, g.tiles.findIndex((t) => t === 1));
    for (const p of g.players) {
      p.x = x; p.z = z; p.y = 0; p.vy = 0; p.onGround = true;
    }
  });
  assert(dead.game.alive.length === 0, 'lava: standing in the flood eliminates everyone');
  console.log('PASS lava rounds (3 floods, 51 tiles, survival is possible)');
}

console.log('\nAll rounds rework checks verified.');
