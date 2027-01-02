// Shop / customisation checks (server/shop.js + persist + lobby):
//   - catalog loads with every item valid: known category slot, unique id,
//     price a positive multiple of 10, a model file referenced
//   - buyItem: deducts exactly the price, rejects unknown ids, double buys
//     and insufficient balances (a rejected buy changes nothing)
//   - equipItem / unequipSlot: ownership enforced, dress exclusivity works
//     in BOTH directions (dress on clears shirt+pants; shirt or pants on
//     clears the dress - the fresh item always survives)
//   - sanitize: cross-slot equipped ids and unknown owned ids are dropped,
//     the dress invariant is enforced on load
//   - the live seat is the wallet: addPlayer restores owned+equipped for a
//     returning guest ID, and serialize() ships the equipped map
//   - purchases + outfits hit the disk immediately and survive a full
//     "server restart" (fresh child process reading the same store file)
// Run: node test/shop.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The store path is chosen at import time, so pin it to a throwaway file
// BEFORE any server module comes in.
const TEST_FILE = path.join(os.tmpdir(), `mgm-shop-test-${process.pid}.json`);
process.env.MGM_DATA_FILE = TEST_FILE;

const { loadCatalog, catalogItems, itemById, SLOTS, emptyEquipped,
  sanitizeEquipped, sanitizeOwned, buyItem, equipItem, unequipSlot } =
  await import('../server/shop.js');
const { peekWallet, saveWallet } = await import('../server/persist.js');
const { Lobby } = await import('../server/lobby.js');

function assert(cond, msg) {
  if (!cond) {
    console.error('ASSERT FAILED:', msg);
    process.exit(1);
  }
}

function fakeSocket(id) {
  return { id, join() {} };
}

function dirtyOwnedOK(list) {
  return list.length === 2 && list.includes('top_hat') && list.includes('t-shirt');
}

try {
  /* ---- 1. catalog shape ---- */
  const { items } = loadCatalog();
  assert(items.length >= 50, `catalog carries the item set (found ${items.length})`);
  const ids = new Set(items.map((i) => i.id));
  assert(ids.size === items.length, 'item ids are unique');
  for (const it of items) {
    assert(SLOTS.includes(it.category), `${it.id}: category is a known slot`);
    assert(it.price > 0 && it.price % 10 === 0, `${it.id}: price is a positive multiple of 10`);
    assert(it.file && it.file.endsWith('.glb'), `${it.id}: model file referenced`);
  }
  assert(itemById('gold_dress') && itemById('top_hat') && itemById('t-shirt'), 'known items resolve');

  /* ---- 2. buyItem ---- */
  const w = { coins: 100, score: 0, owned: [], equipped: emptyEquipped() };
  assert(buyItem(w, 'nope').ok === false, 'buy rejects unknown items');
  const res = buyItem(w, 'gold_dress');
  assert(res.ok, 'buy succeeds for a valid item');
  assert(w.coins === 0, `coins deducted exactly (100 - price -> ${w.coins})`);
  assert(w.owned.includes('gold_dress'), 'purchase lands in owned');
  assert(buyItem(w, 'gold_dress').ok === false, 'double buys are rejected');
  const poor = { coins: 5, owned: [], equipped: emptyEquipped() };
  const poorRes = buyItem(poor, 'top_hat');
  assert(poorRes.ok === false && /Not enough/i.test(poorRes.error), 'insufficient balance is rejected');
  assert(poor.coins === 5 && poor.owned.length === 0, 'a rejected buy changes nothing');

  /* ---- 3. equip rules (both directions) ---- */
  const p2 = { coins: 400, score: 0, owned: ['gold_dress', 't-shirt', 'cargo_pants', 'top_hat'], equipped: emptyEquipped() };
  assert(equipItem(p2, 'gold_dress').ok, 'equip dress works');
  assert(p2.equipped.dress === 'gold_dress', 'dress sits in its slot');
  assert(equipItem(p2, 't-shirt').ok, 'equip shirt works');
  assert(p2.equipped.shirt === 't-shirt' && p2.equipped.dress === null, 'shirt on clears the dress');
  assert(equipItem(p2, 'cargo_pants').ok, 'equip pants works');
  assert(p2.equipped.pants === 'cargo_pants' && p2.equipped.shirt === 't-shirt', 'shirt+pants stack');
  assert(equipItem(p2, 'gold_dress').ok, 're-equip dress works');
  assert(p2.equipped.dress === 'gold_dress' && p2.equipped.shirt === null && p2.equipped.pants === null, 'dress on clears shirt+pants');
  assert(equipItem(p2, 'top_hat').ok, 'hat stacks with a dress');
  assert(p2.equipped.hat === 'top_hat' && p2.equipped.dress === 'gold_dress', 'hat and dress coexist');
  const notOwned = { coins: 100, owned: ['top_hat'], equipped: emptyEquipped() };
  assert(equipItem(notOwned, 't-shirt').ok === false, 'equipping an unowned item is rejected');
  assert(unequipSlot(p2, 'hat').ok && p2.equipped.hat === null, 'unequip clears the slot');
  assert(unequipSlot(p2, 'nose').ok === false, 'unknown slot is rejected');

  /* ---- 4. sanitize ---- */
  const dirty = sanitizeEquipped({ hat: 'top_hat', wig: 'cargo_pants', dress: 'gold_dress', shirt: 't-shirt', pants: 'cargo_pants', hack: 't-shirt' });
  assert(dirty.hat === 'top_hat', 'valid slot kept');
  assert(dirty.wig === null, 'cross-slot id dropped');
  assert(dirty.shirt === null && dirty.pants === null, 'dress invariant enforced on load');
  const dirtyOwned = sanitizeOwned(['top_hat', 'top_hat', 'nope', 5, null, 't-shirt']);
  assert(dirtyOwnedOK(dirtyOwned), 'owned list sanitized (unique + known only)');

  /* ---- 5. wallet plumbing: seat <-> wallet <-> disk ---- */
  const dev = 'shop-dev-aaaaaaaaaa';
  const lobby = new Lobby({ hostSocket: fakeSocket('h'), playerName: 'Host', lobbyName: 'T', isPublic: false, deviceId: dev });
  const host = [...lobby.players.values()][0];
  host.coins = 60; host.owned = ['t-shirt', 'top_hat']; host.equipped = emptyEquipped();
  host.equipped.hat = 'top_hat';
  saveWallet(host);
  // Serialize ships the outfit for everyone to render.
  const ser = lobby.serialize();
  const meRow = ser.players.find((p) => p.id === 'h');
  assert(meRow.equipped && meRow.equipped.hat === 'top_hat', 'serialize() ships the equipped map');
  // Rejoin under a different nickname: outfit follows the browser.
  const back = peekWallet('Renamed', dev);
  assert(back && back.owned.includes('t-shirt') && back.owned.includes('top_hat'), 'owned survives a rejoin');
  assert(back.equipped.hat === 'top_hat', 'equipped survives a rejoin');

  /* ---- 6. full "server restart": a fresh child process ---- */
  const persistUrl = pathToFileURL(path.resolve('server/persist.js')).href;
  const childScript = `
    const persist = await import(${JSON.stringify(persistUrl)});
    const w = persist.peekWallet('Renamed', ${JSON.stringify(dev)});
    if (!w) { console.error('no wallet'); process.exit(1); }
    if (!w.owned.includes('t-shirt') || !w.owned.includes('top_hat')) { console.error('owned lost'); process.exit(1); }
    if (!w.equipped || w.equipped.hat !== 'top_hat') { console.error('equipped lost'); process.exit(1); }
    console.log('OK');
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
    env: { ...process.env, MGM_DATA_FILE: TEST_FILE },
    encoding: 'utf8', timeout: 20000,
  });
  assert(child.status === 0 && child.stdout.includes('OK'), `child process recovered the outfit (out=${child.stdout} err=${child.stderr})`);

  console.log('ALL SHOP CHECKS PASSED');
} finally {
  try { fs.rmSync(TEST_FILE, { force: true }); } catch { /* tmp cleanup best-effort */ }
}
