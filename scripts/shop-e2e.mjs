// End-to-end shop flow against a real server process: seed a wallet on
// disk (coins only, as a pre-shop save), boot server/index.js, join with
// that guest ID, then buy -> equip -> dress-rule swap -> unequip through
// the actual socket handlers, checking coins and the broadcast states.
// Run: node scripts/shop-e2e.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';

const PORT = 3123;
const STATE = path.join(os.tmpdir(), `mgm-shop-e2e-${process.pid}.json`);
const DEV = 'e2e-shop-guest-0001';

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

// Seed a pre-shop save (coins+score only): proves old stores carry over.
fs.writeFileSync(STATE, JSON.stringify({
  wallets: { ['d:' + DEV]: { coins: 100, score: 7 } },
  records: {},
}));

const server = spawn(process.execPath, ['server/index.js'], {
  cwd: path.resolve('.'),
  env: { ...process.env, PORT: String(PORT), MGM_DATA_FILE: STATE },
  stdio: 'inherit',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Global watchdog: the script must never hang the test chain silently.
setTimeout(() => { console.error('WATCHDOG: e2e hung, aborting'); process.exit(2); }, 30000);
console.log('[e2e] booting server on :' + PORT);
await sleep(900);
console.log('[e2e] connecting socket');

const url = `http://localhost:${PORT}`;
const sock = io(url, { transports: ['websocket'] });
const states = [];
sock.on('lobby:state', (s) => states.push(s));

const ack = (ev, payload) => new Promise((resolve) => sock.emit(ev, payload, resolve));

async function myRow() {
  const s = states[states.length - 1];
  return s ? s.players.find((p) => p.name === 'Shopper') : null;
}

try {
  const joined = await new Promise((resolve) => {
    sock.once('connect', () => sock.emit('lobby:create', { playerName: 'Shopper', isPublic: false, deviceId: DEV }, resolve));
    setTimeout(() => resolve(null), 4000);
  });
  assert(joined && joined.ok, 'lobby created');
  await sleep(150);
  // lobby:create acks the state but does not broadcast; later actions do.
  let me = joined.lobby.players.find((p) => p.name === 'Shopper');
  assert(me && me.coins === 100, `seeded coins restored (got ${me && me.coins})`);
  assert(me.equipped && me.equipped.hat === null, 'equipped defaults to empty map');

  // unknown item
  let r = await ack('shop:buy', { itemId: 'does-not-exist' });
  assert(r && r.ok === false, 'unknown item rejected');

  // buy top_hat (price 20) and wear it
  r = await ack('shop:buy', { itemId: 'top_hat' });
  assert(r.ok === true, 'buy accepted');
  assert(r.coins === 80, `coins after buy = 80 (got ${r.coins})`);
  assert(r.owned.includes('top_hat'), 'owned contains top_hat');
  await sleep(150);
  me = await myRow();
  assert(me.coins === 80, 'broadcast shows the new coin total');

  r = await ack('shop:equip', { itemId: 'top_hat' });
  assert(r.ok && r.equipped.hat === 'top_hat', 'equip accepted, hat slot set');
  await sleep(150);
  me = await myRow();
  assert(me.equipped.hat === 'top_hat', 'broadcast carries the equipped hat');

  // unowned equip rejected
  r = await ack('shop:equip', { itemId: 'gold_dress' });
  assert(r.ok === false, 'unowned equip rejected');

  // buy the gold dress (100 > 80 -> insufficient)
  r = await ack('shop:buy', { itemId: 'gold_dress' });
  assert(r.ok === false && /Not enough/i.test(r.error), 'insufficient funds rejected');

  // buy party_dress (50) then equip: hat must survive, dress worn
  r = await ack('shop:buy', { itemId: 'party_dress' });
  assert(r.ok === true, `party_dress bought (got ${JSON.stringify(r)})`);
  r = await ack('shop:equip', { itemId: 'party_dress' });
  assert(r.ok && r.equipped.dress === 'party_dress' && r.equipped.hat === 'top_hat', 'dress stacks with hat');
  await sleep(150);
  me = await myRow();
  assert(me.equipped.dress === 'party_dress' && me.equipped.hat === 'top_hat', 'state shows dress+hat');

  // unequip the hat
  r = await ack('shop:unequip', { slot: 'hat' });
  assert(r.ok && r.equipped.hat === null && r.equipped.dress === 'party_dress', 'unequip clears only the hat');

  console.log('ALL SHOP E2E CHECKS PASSED');
} finally {
  sock.disconnect();
  server.kill('SIGTERM');
  await sleep(500);
  try { fs.rmSync(STATE, { force: true }); } catch {}
  process.exit(0);
}
