// Server-authoritative Sumo push mechanic: windup timing, hit detection
// (range / cone / facing), knockback + stun, cooldown, broadcasts and edge
// cases. Run: node test/push-verification.js
import { SumoArena, PUSH } from '../server/mini-games/sumo-arena.js';

const DT = 0.05; // same as the 20 Hz server tick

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
      x: 0, y: 0, z: 0, yaw: 0, score: 0,
      spec: false, alive: true, st: '', hp: 1,
      vy: 0, onGround: true, speed: 6.5, moving: false,
      input: { mx: 0, mz: 0, j: false },
      aim: { x: 0, z: 1 },
    });
  }
  return roster;
}

// Game instance with a capture-io stub: every lobby broadcast is recorded.
function makeGame(roster) {
  const capture = [];
  const lobby = { id: 'L1', players: new Map(roster.map((p) => [p.id, p])) };
  const io = {
    to: (room) => ({
      emit: (ev, data) => capture.push({ room, ev, data }),
    }),
  };
  const game = new SumoArena({ lobby, players: roster, io });
  game.init();
  return { game, capture };
}

// Advance the game exactly like the server tick loop does.
function run(game, seconds) {
  const ticks = Math.round(seconds / DT);
  for (let t = 0; t < ticks; t++) {
    game.movementStep(DT);
    game.update(DT);
  }
}

function resetTo(roster, positions) {
  roster.forEach((p, i) => {
    const pos = positions[i] || [20 + i * 3, 20]; // park extras far away
    p.x = pos[0];
    p.z = pos[1];
    p.yaw = 0;
    p.vx = 0;
    p.vz = 0;
    p.stun = 0;
    p.alive = true;
    p.st = '';
    p.pushCd = 0;
    p.input.mx = 0;
    p.input.mz = 0;
  });
}

// ------------------------------------------------- 1. push hits what is in front
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a, b] = roster;
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } }); // push toward +x
  assert(game.pending.length === 1, 'push queues a windup');
  // Before the windup elapses nothing has happened yet.
  run(game, PUSH.windup - 2 * DT);
  assert(b.vx === 0, 'no knockback before the windup connects');
  run(game, 3 * DT);
  // One or two stun-damp ticks may already have shaved the impulse.
  assert(b.vx >= PUSH.strength * 0.85, `victim knocked back along the push (vx=${b.vx})`);
  assert(b.vz === 0, 'knockback stays on the push axis');
  assert(a.vx === 0 && a.vz === 0, 'attacker is never their own victim');
  assert(b.stun > 0, 'victim is briefly stunned');
  // The broadcast describes the impact for every client.
  const evs = capture.filter((c) => c.ev === 'game:push');
  assert(evs.length === 1, 'exactly one game:push broadcast per push');
  assert(evs[0].room === 'L1', 'broadcast goes to the lobby room');
  assert(evs[0].data.a === 'p0', 'broadcast carries the attacker id');
  assert(Array.isArray(evs[0].data.d) && evs[0].data.d[0] > 0.99, 'broadcast carries the push direction');
  assert(evs[0].data.hits.length === 1 && evs[0].data.hits[0].id === 'p1', 'broadcast lists the victim');
  JSON.stringify(evs[0].data); // payload must be JSON-safe
  console.log('PASS push hits opponents in front (with broadcast)');
}

// ------------------------------------------------- 2. facing away: no hit
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a, b] = roster;
  resetTo(roster, [[0, 0], [-1.5, 0]]); // victim BEHIND the +x push direction
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  assert(b.vx === 0 && b.vz === 0, 'victim behind the attacker is never hit');
  const evs = capture.filter((c) => c.ev === 'game:push');
  assert(evs.length === 1 && evs[0].data.hits.length === 0, 'behind player not in hits');
  console.log('PASS facing away from the opponent: no hit');
}

// ------------------------------------------------- 3. out of range: no hit
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a, b] = roster;
  resetTo(roster, [[0, 0], [PUSH.range + 0.3, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  assert(b.vx === 0, 'player outside the range is not knocked back');
  assert(capture[0].data.hits.length === 0, 'out-of-range player not in hits');
  // Right inside the edge of the range it still connects.
  resetTo(roster, [[0, 0], [PUSH.range - 0.05, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  assert(b.x > PUSH.range - 0.05 + 1.2, `player just inside the range is hit (moved to ${b.x.toFixed(2)})`);
  console.log('PASS outside push range: no hit; inside range: hit');
}

// ------------------------------------------------- 4. cooldown prevents spam
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a] = roster;
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  assert(a.pushCd === PUSH.cooldown, 'cooldown starts at the press');
  game.onAction(a, { aim: { x: 1, z: 0 } }); // spam within cooldown
  assert(game.pending.length === 1, 'cooldown blocks a second queued push');
  run(game, PUSH.cooldown - 0.1);
  game.onAction(a, { aim: { x: 1, z: 0 } }); // still inside the cooldown
  assert(game.pending.length === 0, 'push still blocked while cooling down');
  run(game, 0.2);
  game.onAction(a, { aim: { x: 1, z: 0 } }); // cooldown elapsed
  assert(game.pending.length === 1, 'push works again after the cooldown');
  assert(capture.filter((c) => c.ev === 'game:push').length >= 1, 'later pushes still broadcast');
  console.log('PASS cooldown prevents push spam');
}

// ------------------------------------------------- 5. mutual pushes resolve
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a, b] = roster;
  resetTo(roster, [[0, 0], [1.6, 0]]);
  // a pushes +x (toward b), b pushes -x (toward a) - same tick.
  game.onAction(a, { aim: { x: 1, z: 0 } });
  game.onAction(b, { aim: { x: -1, z: 0 } });
  assert(game.pending.length === 2, 'both windups queued');
  run(game, 1);
  assert(a.x < -1.2, `a knocked back by b's push (x=${a.x.toFixed(2)})`);
  assert(b.x > 2.8, `b knocked back by a's push (x=${b.x.toFixed(2)})`);
  const evs = capture.filter((c) => c.ev === 'game:push');
  assert(evs.length === 2, 'both impacts broadcast');
  console.log('PASS two players pushing each other both resolve');
}

// ------------------------------------------------- 6. knockback is smooth, decays, control resumes
{
  const roster = players(2);
  const { game } = makeGame(roster);
  const [a, b] = roster;
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, PUSH.windup + DT); // impact has landed
  const startX = b.x;
  let maxTickMove = 0;
  let lastV = b.vx;
  let decayed = false;
  for (let t = 0; t < 30; t++) { // 1.5 s of flight
    const before = b.x;
    game.movementStep(DT);
    game.update(DT);
    maxTickMove = Math.max(maxTickMove, Math.abs(b.x - before));
    if (b.vx < lastV - 1e-6) decayed = true;
    lastV = b.vx;
  }
  assert(maxTickMove <= PUSH.strength * DT + 1e-6, `no teleporting (max ${maxTickMove.toFixed(3)} per tick)`);
  assert(maxTickMove > 0.2, 'victim visibly slides');
  assert(decayed, 'knockback velocity decays naturally');
  assert(b.x - startX > 1.2, `victim travelled clearly (${(b.x - startX).toFixed(2)} units)`);
  assert(b.stun <= 0, 'stun expires');
  // Input steering resumes: hold +x, victim accelerates back toward walk speed.
  b.input.mx = 1; b.input.mz = 0;
  let steered = false;
  for (let t = 0; t < 30; t++) {
    game.movementStep(DT);
    game.update(DT);
    if (b.vx > 3.5) { steered = true; break; }
  }
  assert(steered, 'normal controls resume after the knockback');
  // ...and while stunned the input is ignored again.
  b.vx = 0; b.stun = PUSH.stun; b.input.mx = -1; b.input.mz = 0;
  const xBefore = b.x;
  game.movementStep(DT);
  assert(b.vx === 0, 'stunned victim ignores movement input (velocity untouched)');
  assert(b.x === xBefore, 'a stunned, stationary victim does not move');
  console.log('PASS knockback: smooth, decaying, control loss then recovery');
}

// ------------------------------------------------- 7. cone + multiple targets
{
  const roster = players(4);
  const { game, capture } = makeGame(roster);
  const [a, b, c, d] = roster;
  // Two victims inside the 100-degree cone, one far off to the side.
  resetTo(roster, [[0, 0], [1.5, 0.5], [1.4, -0.6], [0.3, 2.45]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  assert(b.x > 1.5 + 0.8 && c.x > 1.4 + 0.8, 'both victims inside the cone are knocked back');
  const hitIds = capture[0].data.hits.map((h) => h.id);
  assert(hitIds.includes('p1') && hitIds.includes('p2'), 'both in-cone victims in the broadcast');
  assert(!hitIds.includes('p3'), 'side victim outside the cone not hit');
  assert(d.x === 0.3 && d.vx === 0, 'side victim not knocked back');
  console.log('PASS cone: multiple targets hit, outside the cone spared');
}

// ------------------------------------------------- 8. status / animation sync
{
  const roster = players(2);
  const { game } = makeGame(roster);
  const [a] = roster;
  resetTo(roster, [[0, 0], [9, 9]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  assert(a.st === 'push', "attacker st = 'push' (snapshot drives everyone's animation)");
  let cleared = false;
  for (let t = 0; t < Math.ceil((PUSH.anim + 0.1) / DT); t++) {
    game.movementStep(DT);
    game.update(DT);
    if (a.st === '') { cleared = true; break; }
  }
  assert(cleared, 'push status clears after the clip duration');
  console.log('PASS push status drives the animation for the full clip');
}

// ------------------------------------------------- 9. restrictions + anti-cheat
{
  const roster = players(3);
  const { game, capture } = makeGame(roster);
  const [a, b, c] = roster;
  // Dead players cannot push.
  resetTo(roster, [[0, 0], [1.5, 0]]);
  a.alive = false;
  game.onAction(a, { aim: { x: 1, z: 0 } });
  assert(game.pending.length === 0 && a.st === '', 'eliminated players cannot push');
  // Dead players cannot be pushed.
  resetTo(roster, [[0, 0], [1.5, 0]]);
  a.alive = true;
  b.alive = false;
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  assert(capture[0].data.hits.length === 0, 'eliminated players cannot be hit');
  // Self-push never lands.
  resetTo(roster, [[0, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1);
  const selfEv = capture[capture.length - 1].data;
  assert(!selfEv.hits.some((h) => h.id === 'p0'), 'players cannot push themselves');
  // Anti-cheat: client-sent target lists / knockback values are ignored -
  // the server decides from its own state and the aim direction alone.
  resetTo(roster, [[0, 0], [5, 0], [1.5, 0.2]]);
  c.alive = true;
  game.onAction(a, { aim: { x: -1, z: 0 }, hits: ['p1'], targets: ['p1'], knockback: 999 });
  run(game, 1);
  const ev = capture[capture.length - 1].data;
  assert(!ev.hits.some((h) => h.id === 'p1'), 'client-supplied target ids are ignored');
  assert(!ev.hits.some((h) => h.id === 'p2'), 'aim direction decides, not client payloads');
  // Aim is normalised on the server (a length-100 aim is not a bigger push).
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 100, z: 0 } });
  run(game, 1);
  assert(b.vx <= PUSH.strength * 1.001, 'client aim magnitude cannot inflate the knockback');
  console.log('PASS restrictions: dead, self, and client-supplied values');
}

// ------------------------------------------------- 10. mid-windup edge cases
{
  const roster = players(2);
  const { game, capture } = makeGame(roster);
  const [a, b] = roster;
  // Attacker eliminated during the windup: the push dies with them.
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  game.eliminate(a, 'ghost');
  run(game, 1);
  assert(b.vx === 0, 'attacker eliminated mid-windup: no knockback');
  assert(capture.filter((c) => c.ev === 'game:push').length === 0, 'no broadcast for a cancelled push');
  // Attacker disconnects during the windup.
  resetTo(roster, [[0, 0], [1.5, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  game.onPlayerLeft('p0');
  assert(game.pending.length === 0, 'a departing attacker leaves no pending windup');
  run(game, 1);
  assert(b.vx === 0, 'disconnected attacker cannot land a push');
  // Whiff: pushing empty space still shows the animation (st) and broadcasts.
  const roster3 = players(2);
  const fresh = makeGame(roster3);
  resetTo(roster3, [[0, 0], [8, 8]]);
  fresh.game.onAction(roster3[0], { aim: { x: 1, z: 0 } });
  run(fresh.game, 1);
  const ev = fresh.capture[fresh.capture.length - 1].data;
  assert(roster3[0].st === 'push', 'whiff still plays the push animation');
  assert(ev.hits.length === 0, 'whiff broadcasts an empty hits list');
  console.log('PASS mid-windup edge cases (eliminated / disconnected / whiff)');
}

// ------------------------------------------------- 11. arena boundary
{
  const roster = players(2);
  const { game } = makeGame(roster);
  const [a, b] = roster;
  // Victim close to the edge, in range: the shove sends them off the ring.
  resetTo(roster, [[game.R - 2.3, 0], [game.R - 0.1, 0]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  run(game, 1.5);
  assert(!b.alive, 'knockback off the platform eliminates');
  assert(b.st === 'ghost', 'eliminated victim is a ghost (tumble animation)');
  assert(game.alive.length === 1, 'round is decided by the ring-out');
  for (const p of roster) {
    assert(Number.isFinite(p.x) && Number.isFinite(p.z), 'positions stay finite');
  }
  console.log('PASS arena boundary: knockback ring-out eliminates correctly');
}

// ------------------------------------------------- 12. stacked pushes
{
  const roster = players(3);
  const { game, capture } = makeGame(roster);
  const [a, b, c] = roster;
  // Two attackers shove the same victim in the same tick.
  resetTo(roster, [[-1.5, 0], [0, 0], [-1.4, 0.3]]);
  game.onAction(a, { aim: { x: 1, z: 0 } });
  game.onAction(c, { aim: { x: 1, z: 0 } });
  run(game, PUSH.windup + DT); // right after both impacts
  assert(b.vx >= 2 * PUSH.strength * 0.85, `two pushes in the same tick stack their knockback (vx=${b.vx.toFixed(2)})`);
  assert(b.stun > 0 && b.stun <= PUSH.stun, 'stun is refreshed, not stacked');
  run(game, 1);
  assert(b.x > 4, `stacked knockback sends the victim flying (x=${b.x.toFixed(2)})`);
  assert(capture.filter((e) => e.ev === 'game:push').length === 2, 'both impacts broadcast');
  console.log('PASS stacked pushes from multiple attackers');
}

console.log('\nAll Sumo push mechanics verified.');
