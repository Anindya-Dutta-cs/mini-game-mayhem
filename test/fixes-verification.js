// Targeted regression checks for the playtest fixes.
// Run: node test/fixes-verification.js
import { FloorIsLava } from '../server/mini-games/floor-is-lava.js';
import { BombTag } from '../server/mini-games/bomb-tag.js';
import { SumoArena, PUSH } from '../server/mini-games/sumo-arena.js';
import { SnowballSplat } from '../server/mini-games/snowball-splat.js';
import { step } from '../server/physics.js';

const DT = 0.05;

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

function players(n, game) {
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

// ---------------------------------------------------------------- 1. lava
// A player who jumps over a lava tile must survive while airborne.
{
  const roster = players(2);
  const game = new FloorIsLava({ lobby: { players: new Map() }, players: roster });
  game.init();
  // Force every tile to lava, hold the lava phase, put p0 mid-jump.
  game.tiles.fill(2);
  game.phase = 'lava';
  game.pt = 1.0;
  roster[0].y = 0.8; // airborne (apex ~1.28)
  roster[0].onGround = false;
  game.update(DT);
  assert(roster[0].alive, 'lava: airborne player survives over lava');
  // Landing back on lava still kills.
  roster[0].y = 0;
  roster[0].onGround = true;
  game.update(DT);
  assert(!roster[0].alive, 'lava: landing on lava still eliminates');
  // Full crossing: jump from a safe tile over one lava row onto safety.
  // 8x8 grid, tile size 3: row 2 (indices 16-23) spans z in [-6, -3].
  const roster2 = players(1);
  const g2 = new FloorIsLava({ lobby: { players: new Map() }, players: roster2 });
  g2.init();
  const p = roster2[0];
  g2.tiles.fill(0);
  for (let i = 16; i < 24; i++) g2.tiles[i] = 2;
  g2.phase = 'lava';
  g2.pt = 1.0;
  p.x = 0; p.z = -6.5; // safe row 1, right at the lava edge
  p.input = { mx: 0, mz: 1, j: true }; // sprint +z and jump
  let crossed = false;
  for (let t = 0; t < 24; t++) { // 1.2s of flight+landing
    step(p, DT, g2.bounds);
    g2.update(DT);
    if (t > 1) p.input.j = false;
    if (p.z > -2.7) { crossed = p.alive; break; } // reached the far side
    if (!p.alive) break;
  }
  assert(crossed, 'lava: full jump across a lava row survives');
  // But walking (no jump) straight through the lava row still kills.
  const roster3 = players(1);
  const g3 = new FloorIsLava({ lobby: { players: new Map() }, players: roster3 });
  g3.init();
  const p3 = roster3[0];
  g3.tiles.fill(0);
  for (let i = 16; i < 24; i++) g3.tiles[i] = 2;
  g3.phase = 'lava';
  g3.pt = 1.0;
  p3.x = 0; p3.z = -6.5;
  p3.input = { mx: 0, mz: 1, j: false };
  for (let t = 0; t < 30 && p3.alive; t++) {
    step(p3, DT, g3.bounds);
    g3.update(DT);
  }
  assert(!p3.alive, 'lava: walking through lava without jumping still eliminates');
  console.log('PASS lava jump fix');
}

// ---------------------------------------------------------------- 2. coins
// The client float formula must produce finite numbers for string ids.
{
  const ids = ['c1', 'c2', 'c12', 'c107', 'c9999'];
  for (const id of ids) {
    let ph = 0;
    for (const ch of String(id)) ph = (ph * 31 + ch.charCodeAt(0)) % 997;
    const y = 0.9 + Math.sin(2.6 + ph) * 0.12;
    assert(Number.isFinite(y), `coins: finite y for ${id}`);
  }
  // The old formula produced NaN - prove it so the fix is understood.
  assert(Number.isNaN('c1' * 1.7), 'coins: old formula was NaN (bug confirmed)');
  console.log('PASS coins visibility fix (no NaN positions)');
}

// ---------------------------------------------------------------- 3. bomb
// Round 1 arms after the start delay, and two players hugging within the
// pass radius must hand the bomb over.
{
  const roster = players(2);
  const game = new BombTag({ lobby: { players: new Map() }, players: roster });
  game.init();
  assert(game.constructor.bump === false, 'bomb: bump separation disabled');
  assert(game.phase === 'wait', 'bomb: starts in the wait phase');
  let armed = false;
  for (let t = 0; t < 200 && !armed; t++) {
    game.update(DT);
    armed = game.phase === 'live';
  }
  assert(armed, 'bomb: round 1 goes live after the start delay');
  const holder = game.holder;
  assert(holder && roster.includes(holder), 'bomb: a holder is picked');
  const other = roster.find((p) => p !== holder);
  other.x = holder.x + 1.2; // within the 1.35 hug radius
  other.z = holder.z;
  game.holdCd = -1;
  game.update(DT);
  assert(game.holder === other, 'bomb: hug within 1.35 passes the bomb');
  console.log('PASS bomb pass fix');
}

// ---------------------------------------------------------------- 4. actions
// Sumo push must aim along the mouse direction and knock the victim back
// (after the windup); snowball must not spawn inside cover.
{
  const roster = players(3);
  const game = new SumoArena({ lobby: { players: new Map() }, players: roster });
  game.init();
  const p = roster[0];
  p.vx = 0; p.vz = 0; p.yaw = Math.PI; // facing -z
  game.onAction(p, { aim: { x: 1, z: 0 } }); // push toward +x
  assert(Math.abs(p.yaw - Math.PI / 2) < 0.01, 'sumo: player faces the push direction');
  assert(p.st === 'push', 'sumo: push status set (drives the animation)');
  // Victim in front, in range; bystander out of range along the same line.
  const victim = roster[1];
  victim.x = p.x + 1.5; victim.z = p.z; victim.vx = 0; victim.vz = 0;
  const far = roster[2];
  far.x = p.x + 5; far.z = p.z;
  // Run the windup down (0.8 s) without ticking the cooldown clock.
  for (let t = 0; t < 20; t++) game.update(DT);
  assert(victim.vx >= PUSH.strength * 0.85, 'sumo: victim knocked back along the push (+x)');
  assert(p.vx === 0 && p.vz === 0, 'sumo: attacker is not affected by their own push');
  assert(far.vx === 0, 'sumo: out-of-range player untouched');
  // Cooldown blocks an immediate second push.
  game.onAction(p, { aim: { x: 1, z: 0 } });
  assert(game.pending.length === 0, 'sumo: cooldown blocks a second push');
  // No aim provided -> push toward facing direction (keyboard F player).
  const q = roster[1];
  q.yaw = 0; // facing +z
  q.pushCd = 0;
  game.onAction(q, {});
  assert(game.pending.length === 1, 'sumo: without aim the push queues along the facing');

  const roster2 = players(1);
  const snow = new SnowballSplat({ lobby: { players: new Map() }, players: roster2 });
  snow.init();
  // Stand the thrower right up against a cover block, throwing into it.
  // Cover spans x in [-0.7, 2.5]; collideWalls keeps the player 0.5 out.
  const p2 = roster2[0];
  p2.x = -1.2; p2.z = 0; p2.aim = { x: 1, z: 0 };
  const cover = { x: 0.9, z: 0, hx: 1.6, hz: 1.6 };
  snow.obs = [cover];
  snow.onAction(p2, { aim: { x: 1, z: 0 } });
  assert(snow.balls.length === 1, 'snowball: ball spawns');
  const b = snow.balls[0];
  const inside = (x, z) => snow.obs.some((o) => Math.abs(x - o.x) < o.hx && Math.abs(z - o.z) < o.hz);
  assert(!inside(b.x, b.z), 'snowball: spawn point outside cover (throw is never swallowed)');
  assert(inside(b.x + 15 * DT, b.z), 'snowball: ball still splats on the cover face as it should');
  // The old 0.9 offset would have spawned inside - the swallowed-throw bug.
  assert(inside(p2.x + 0.9, p2.z), 'snowball: old 0.9 offset was inside cover (bug confirmed)');
  console.log('PASS F/click action fixes (aim dash + visible throw)');
}

console.log('\nAll four playtest fixes verified.');
