// Persistence checks for the browser guest accounts (server/persist.js):
//   - progress follows the BROWSER, not the nickname (Smash Karts style):
//     a rejoining guest ID gets its coins AND session score back, even
//     under a brand-new nickname - while a second browser reusing the
//     same nickname starts from zero (no more shared wallets)
//   - clients without a guest ID keep the legacy nickname-keyed
//     behavior, so old clients and the socket test bots keep working
//   - legacy nickname-keyed saves are adopted by the first browser that
//     joins with the matching name (one-time migration)
//   - round payouts are banked to disk immediately under the guest key
//   - startLottery mirrors the session-score reset into the wallet
//   - rejoining inside the disconnect grace window replaces the frozen
//     ghost seat (no duplicate self, capacity never blocked by your own
//     ghost, host crown reclaimed) - while another browser with the
//     same nickname keeps its own separate seat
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
// Check 5 starts the wheel from a solo lobby; the production default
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

// --------------------------------- 1. rejoin restores coins + score (per browser)
{
  const lobby = new Lobby({ hostSocket: fakeSocket('h'), playerName: 'Host', lobbyName: 'T', isPublic: false });
  const zoe = lobby.addPlayer(fakeSocket('z1'), 'Zoe', false, 'guest-zoe-1');
  assert(zoe.coins === 0 && zoe.score === 0, 'first-timer starts with an empty wallet');
  zoe.coins = 27;
  zoe.score = 5;
  lobby.removePlayer(zoe.id); // grace expiry path: wallet banked to disk
  assert(fs.existsSync(TEST_FILE), 'wallet banked to disk on removal');
  assert(readDisk().wallets['d:guest-zoe-1'].coins === 27, 'disk snapshot carries the coins under the guest key');

  // Same browser, new socket, DIFFERENT nickname: still her wallet.
  const zoe2 = lobby.addPlayer(fakeSocket('z2'), 'Zoe Renamed', false, 'guest-zoe-1');
  assert(zoe2.coins === 27 && zoe2.score === 5, `same browser restores coins AND score under any nickname (got ${zoe2.coins}c/${zoe2.score}pts)`);

  // A SECOND browser reusing her old nickname: separate account, zero wallet.
  const copycat = lobby.addPlayer(fakeSocket('z3'), 'Zoe', false, 'guest-copycat-1');
  assert(copycat.coins === 0, 'a different browser with the same nickname gets NO shared wallet');

  // Legacy client (no guest ID): old nickname-keyed behavior still works.
  const legacy = lobby.addPlayer(fakeSocket('z4'), 'Legacy');
  legacy.coins = 9;
  lobby.removePlayer(legacy.id);
  const legacy2 = lobby.addPlayer(fakeSocket('z5'), ' legacy '); // trim + case-insensitive
  assert(legacy2.coins === 9, 'clients without a guest ID keep the legacy nickname wallet');
}

// --------------------------------- 2. one-time migration of legacy nickname saves
{
  persist.saveWallet({ name: 'OldArcous', coins: 40, score: 3 }); // legacy key (no deviceId)
  assert(readDisk().wallets.oldarcous.coins === 40, 'setup: legacy nickname-keyed save on disk');

  const first = persist.peekWallet('OldArcous', 'guest-adopt-1');
  assert(first && first.coins === 40, 'the first browser joining with the matching name adopts the legacy wallet');
  assert(!readDisk().wallets.oldarcous, 'the legacy key is gone once adopted (the browser owns it now)');
  const second = persist.peekWallet('OldArcous', 'guest-adopt-2');
  assert(second === null, 'a second browser cannot steal the adopted wallet');
  const again = persist.peekWallet('Whatever Name', 'guest-adopt-1');
  assert(again && again.coins === 40, 'the adopting browser keeps the wallet under any nickname');
}

// --------------------------------- 3. endRound banks wallets even without a logout
{
  const lobby = new Lobby({ hostSocket: fakeSocket('h2'), playerName: 'Host2', lobbyName: 'T2', isPublic: false });
  const nia = lobby.addPlayer(fakeSocket('n'), 'Nia', false, 'guest-nia-1');
  const milo = lobby.addPlayer(fakeSocket('m'), 'Milo'); // legacy seat pins the mixed rollout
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
  assert(disk.wallets['d:guest-nia-1'].coins === 15 + 12 && disk.wallets['d:guest-nia-1'].score === 5, `payout banked to disk immediately under the guest key (got ${disk.wallets['d:guest-nia-1'] && disk.wallets['d:guest-nia-1'].coins})`);
  assert(disk.wallets.milo.coins === 10 + 5 && disk.wallets.milo.score === 3, 'legacy-keyed runner-up banked too');
  assert(disk.records['coin-rush'] && disk.records['coin-rush'].display === '12 coins', 'new all-time record persisted to disk');

  // The wallet must also be live in memory for an instant rejoin.
  assert(persist.peekWallet('Nia', 'guest-nia-1').coins === 27, 'wallet is queryable in memory right after the payout');
}

// ------------------------- 4. startLottery zeroes the mirrored session score
{
  const lobby = new Lobby({ hostSocket: fakeSocket('k'), playerName: 'Kent', lobbyName: 'T3', isPublic: false, deviceId: 'guest-kent-1' });
  const kent = lobby.players.get('k'); // host
  kent.coins = 40;
  kent.score = 7; // leftover from an earlier session, mirrored below
  persist.saveWallets(lobby.players.values());
  assert(persist.peekWallet('Kent', 'guest-kent-1').score === 7, 'setup: stale session score mirrored');

  rm.attach(lobby);
  attached.push(lobby.id);
  rm.startLottery(lobby, { id: 'k' }); // host starts a fresh session

  assert(kent.score === 0, 'live score reset at session start');
  assert(persist.peekWallet('Kent', 'guest-kent-1').score === 0, 'wallet score mirror reset at session start');
  assert(persist.peekWallet('Kent', 'guest-kent-1').coins === 40, 'coins are NOT reset by a new session');
}

// ------------------- 5. rejoin inside the grace window replaces the ghost seat
{
  const mgr = new LobbyManager();
  const lobby = mgr.createLobby({ hostSocket: fakeSocket('host'), playerName: 'Host', lobbyName: 'G', isPublic: false });
  const ghost = lobby.addPlayer(fakeSocket('g1'), 'Kai', false, 'guest-kai-1');
  ghost.coins = 33;
  ghost.score = 6;
  ghost.connected = false; // the frozen seat held during the grace window

  const res = mgr.join(fakeSocket('g2'), { playerName: 'Kai', lobbyId: lobby.id, deviceId: 'guest-kai-1' });
  assert(res.ok, 'rejoin inside the grace window is accepted');
  assert(res.replaced && res.replaced.includes('g1'), 'the ghost seat is reported as replaced');
  assert(!lobby.players.has('g1'), 'no duplicate seat: the ghost is gone');
  const seat = lobby.players.get('g2');
  assert(seat && seat.coins === 33 && seat.score === 6, `replacement inherits the ghost's live wallet (got ${seat && seat.coins}c/${seat && seat.score}pts)`);
  assert(lobby.players.size === 2, 'lobby holds the host + exactly one seat for the browser');

  // Another browser reusing the same nickname is a separate account: it
  // gets its own seat and wallet, and is never evicted by the first one.
  const twin = lobby.addPlayer(fakeSocket('t1'), 'Kai', false, 'guest-kai-2');
  twin.coins = 50;
  assert(lobby.players.has('t1'), 'a second browser with the same nickname gets its own seat');
  const resTwin = mgr.join(fakeSocket('t2'), { playerName: 'Kai', lobbyId: lobby.id, deviceId: 'guest-kai-2' });
  assert(resTwin.ok && resTwin.replaced.includes('t1'), 'the twin browser replaces its own seat, not the first one');
  assert(!resTwin.replaced.includes('g2'), 'the first browser seat survives the twin rejoin');
  assert(lobby.players.has('g2') && !lobby.players.has('t1'), 'no cross-browser eviction');
  const t2seat = lobby.players.get('t2');
  assert(t2seat && t2seat.coins === 50, 'the twin seat inherits its own browser wallet');

  // A ghost seat must not count toward the capacity check either: a full
  // lobby with one frozen ghost still welcomes the ghost's owner back.
  const full = new LobbyManager();
  const fl = full.createLobby({ hostSocket: fakeSocket('fh'), playerName: 'FH', lobbyName: 'F', isPublic: false });
  for (let i = 0; i < MAX_PLAYERS - 2; i++) fl.addPlayer(fakeSocket('f' + i), 'Fill' + i);
  fl.addPlayer(fakeSocket('gx'), 'Ghosty', false, 'guest-ghosty-1');
  assert(fl.players.size === MAX_PLAYERS, 'setup: lobby is full, one seat being a frozen ghost');
  const res2 = full.join(fakeSocket('gy'), { playerName: 'Ghosty', lobbyId: fl.id, deviceId: 'guest-ghosty-1' });
  assert(res2.ok && fl.players.has('gy') && !fl.players.has('gx'), 'a returning player is never blocked by their own ghost seat');

  // The returning host reclaims the crown from their evicted ghost.
  const hmgr = new LobbyManager();
  const hl = hmgr.createLobby({ hostSocket: fakeSocket('h1'), playerName: 'Solo', lobbyName: 'H', isPublic: false, deviceId: 'guest-solo-1' });
  hl.players.get('h1').connected = false;
  const res3 = hmgr.join(fakeSocket('h2'), { playerName: 'Solo', lobbyId: hl.id, deviceId: 'guest-solo-1' });
  assert(res3.ok && hl.hostId === 'h2', 'the returning host reclaims the host crown');
}

// ------------------------- 6. everything survives a full "server restart"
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
    const nia = lobby.addPlayer(fake('n'), 'Nia', false, 'guest-nia-1');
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
  assert(out.coins === 27 && out.score === 5, `after a restart the browser still has its wallet (got ${out.coins}c/${out.score}pts)`);
  assert(out.record && out.record.name === 'Nia' && out.record.display === '12 coins', 'after a restart the all-time record is still on the board');
}

for (const id of attached) rm.cancel(id);
fs.rmSync(TEST_FILE, { force: true });
console.log('ALL PERSISTENCE CHECKS PASSED');
