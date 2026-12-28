// Persistence checks for the coin economy (server/persist.js):
//   - a rejoining nickname gets its coins AND session score back
//     (the nickname is the account: close tab -> grace expiry -> rejoin)
//   - round payouts are banked to disk immediately, so a player who never
//     logs out cleanly (crash, Ctrl-C, killed browser) loses nothing
//   - startLottery mirrors the session-score reset into the wallet, so a
//     rejoin restores the CURRENT session's score, never a stale one
//   - rejoining inside the disconnect grace window replaces the frozen
//     ghost seat (no duplicate self on the board, host crown reclaimed,
//     ghost never blocks the capacity check)
//   - coins + all-time records survive a full server restart (simulated
//     with a fresh child process loading the store from disk)
// Run: node test/persistence.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The store path is chosen at import time, so pin it to a throwaway file
// BEFORE any server module comes in.
const TEST_FILE = path.join(os.tmpdir(), `mgm-persistence-test-${process.pid}.json`);
process.env.MGM_DATA_FILE = TEST_FILE;
// Check 3 starts the wheel from a solo lobby; the production default
// needs 2 players (see MIN_PLAYERS_TO_START in server/rounds.js).
process.env.MGM_MIN_PLAYERS = '1';
fs.rmSync(TEST_FILE, { force: true });

const { RoundManager } = await import('../server/rounds.js');
const { Lobby, LobbyManager, MAX_PLAYERS } = await import('../server/lobby.js');
const { CoinRush } = await import('../server/mini-games/coin-rush.js');
const { GAMES } = await import('../server/mini-games/index.js');
const persist = await import('../server/persist.js');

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
const attached = []; // lobbies whose tick loop must be cancelled before exit

const readDisk = () => JSON.parse(fs.readFileSync(TEST_FILE, 'utf8'));

// ------------------------------------------ 1. rejoin restores coins + score
{
  const lobby = new Lobby({ hostSocket: fakeSocket('h'), playerName: 'Host', lobbyName: 'T', isPublic: false });
  const zoe = lobby.addPlayer(fakeSocket('z1'), 'Zoe');
  assert(zoe.coins === 0 && zoe.score === 0, 'first-timer starts with an empty wallet');
  zoe.coins = 27;
  zoe.score = 5;
  lobby.removePlayer(zoe.id); // grace expiry path: wallet banked to disk
  assert(fs.existsSync(TEST_FILE), 'wallet banked to disk on removal');
  assert(readDisk().wallets.zoe.coins === 27, 'disk snapshot carries the coins');

  const zoe2 = lobby.addPlayer(fakeSocket('z2'), 'Zoe'); // same name, new socket
  assert(zoe2.coins === 27 && zoe2.score === 5, `rejoining nickname restores coins AND score (got ${zoe2.coins}c/${zoe2.score}pts)`);
  const zoe3 = lobby.addPlayer(fakeSocket('z3'), 'ZOE '); // trim + case-insensitive
  assert(zoe3.coins === 27, 'wallet lookup normalizes case and whitespace');
}

// ------------------------------- 2. endRound banks wallets even without a logout
{
  const lobby = new Lobby({ hostSocket: fakeSocket('h2'), playerName: 'Host2', lobbyName: 'T2', isPublic: false });
  const nia = lobby.addPlayer(fakeSocket('n'), 'Nia');
  const milo = lobby.addPlayer(fakeSocket('m'), 'Milo');
  rm.attach(lobby);
  attached.push(lobby.id);
  const session = rm.sessions.get(lobby.id);

  session.phase = 'playing';
  session.playlist = [def('coin-rush')];
  session.roundIndex = 0;
  const game = new CoinRush({ lobby, players: [nia, milo], io });
  game.init();
  game.counts.set(nia.id, 12);
  game.counts.set(milo.id, 5);
  session.game = game;
  rm.endRound(session);

  const disk = readDisk();
  assert(disk.wallets.nia.coins === 15 + 12 && disk.wallets.nia.score === 5, `payout banked to disk immediately (got ${disk.wallets.nia && disk.wallets.nia.coins})`);
  assert(disk.wallets.milo.coins === 10 + 5 && disk.wallets.milo.score === 3, 'runner-up banked too');
  assert(disk.records['coin-rush'] && disk.records['coin-rush'].display === '12 coins', 'new all-time record persisted to disk');

  // The wallet must also be live in memory for an instant rejoin.
  assert(persist.peekWallet('Nia').coins === 27, 'wallet is queryable in memory right after the payout');
}

// ---------------------------- 3. startLottery zeroes the mirrored session score
{
  const lobby = new Lobby({ hostSocket: fakeSocket('k'), playerName: 'Kent', lobbyName: 'T3', isPublic: false });
  const kent = lobby.addPlayer(fakeSocket('k'), 'Kent'); // host
  kent.coins = 40;
  kent.score = 7; // leftover from an earlier session, mirrored below
  persist.saveWallets(lobby.players.values());
  assert(persist.peekWallet('Kent').score === 7, 'setup: stale session score mirrored');

  rm.attach(lobby);
  attached.push(lobby.id);
  rm.startLottery(lobby, { id: 'k' }); // host starts a fresh session

  assert(kent.score === 0, 'live score reset at session start');
  assert(persist.peekWallet('Kent').score === 0, 'wallet score mirror reset at session start');
  assert(persist.peekWallet('Kent').coins === 40, 'coins are NOT reset by a new session');
}

// ------------------- 4. rejoin inside the grace window replaces the ghost seat
{
  const mgr = new LobbyManager();
  const lobby = mgr.createLobby({ hostSocket: fakeSocket('host'), playerName: 'Host', lobbyName: 'G', isPublic: false });
  const ghost = lobby.addPlayer(fakeSocket('g1'), 'Kai');
  ghost.coins = 33;
  ghost.score = 6;
  ghost.connected = false; // the frozen seat held during the grace window

  const res = mgr.join(fakeSocket('g2'), { playerName: 'Kai', lobbyId: lobby.id });
  assert(res.ok, 'rejoin inside the grace window is accepted');
  assert(res.replaced && res.replaced.includes('g1'), 'the ghost seat is reported as replaced');
  assert(!lobby.players.has('g1'), 'no duplicate seat: the ghost is gone');
  const seat = lobby.players.get('g2');
  assert(seat && seat.coins === 33 && seat.score === 6, `replacement inherits the ghost's live wallet (got ${seat && seat.coins}c/${seat && seat.score}pts)`);
  assert(lobby.players.size === 2, 'lobby holds the host + exactly one seat for the nickname');

  // A ghost seat must not count toward the capacity check either: a full
  // lobby with one frozen ghost still welcomes the ghost's owner back.
  const full = new LobbyManager();
  const fl = full.createLobby({ hostSocket: fakeSocket('fh'), playerName: 'FH', lobbyName: 'F', isPublic: false });
  for (let i = 0; i < MAX_PLAYERS - 2; i++) fl.addPlayer(fakeSocket('f' + i), 'Fill' + i);
  fl.addPlayer(fakeSocket('gx'), 'Ghosty');
  assert(fl.players.size === MAX_PLAYERS, 'setup: lobby is full, one seat being a frozen ghost');
  const res2 = full.join(fakeSocket('gy'), { playerName: 'Ghosty', lobbyId: fl.id });
  assert(res2.ok && fl.players.has('gy') && !fl.players.has('gx'), 'a returning player is never blocked by their own ghost seat');

  // The returning host reclaims the crown from their evicted ghost.
  const hmgr = new LobbyManager();
  const hl = hmgr.createLobby({ hostSocket: fakeSocket('h1'), playerName: 'Solo', lobbyName: 'H', isPublic: false });
  hl.players.get('h1').connected = false;
  const res3 = hmgr.join(fakeSocket('h2'), { playerName: 'Solo', lobbyId: hl.id });
  assert(res3.ok && hl.hostId === 'h2', 'the returning host reclaims the host crown');
}

// ------------------------- 5. everything survives a full "server restart"
// A fresh child process = fresh module state: the store must come back
// purely from the JSON file, exactly like a real `npm start` reboot.
{
  const serverDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'server');
  const lobbyUrl = pathToFileURL(path.join(serverDir, 'lobby.js')).href;
  const persistUrl = pathToFileURL(path.join(serverDir, 'persist.js')).href;
  const childScript = `
    const lobbyMod = await import(${JSON.stringify(lobbyUrl)});
    const persist = await import(${JSON.stringify(persistUrl)});
    const fake = (id) => ({ id, join() {} });
    const lobby = new lobbyMod.Lobby({ hostSocket: fake('h'), playerName: 'Fresh', lobbyName: 'R', isPublic: false });
    const nia = lobby.addPlayer(fake('n'), 'Nia');
    console.log('@@' + JSON.stringify({
      dataFile: persist.DATA_FILE,
      coins: nia.coins,
      score: nia.score,
      record: lobby.records.get('coin-rush') || null,
    }));
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
    encoding: 'utf8',
    env: { ...process.env, MGM_DATA_FILE: TEST_FILE },
  });
  if (res.status !== 0) {
    console.error('Child process failed:', res.stderr);
    process.exit(1);
  }
  const out = JSON.parse((res.stdout.match(/@@(.*)/) || [])[1]);
  assert(out.dataFile === TEST_FILE, 'child loaded the same store file');
  assert(out.coins === 27 && out.score === 5, `after a restart the nickname still has its wallet (got ${out.coins}c/${out.score}pts)`);
  assert(out.record && out.record.name === 'Nia' && out.record.display === '12 coins', 'after a restart the all-time record is still on the board');
}

for (const id of attached) rm.cancel(id);
fs.rmSync(TEST_FILE, { force: true });
console.log('ALL PERSISTENCE CHECKS PASSED');
