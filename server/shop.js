// Shop: the customisation catalog + the server-authoritative purchase and
// equip rules. The catalog is a single data file (client/assets/shop/
// catalog.json) shared by server (prices/rules) and client (UI + models):
// adding items later = drop the GLB + add an entry; editing later = edit the
// entry. Ownership is keyed by the item `id`, so renaming or re-pricing an
// item never breaks anyone's purchases. Prices are multiples of 10, so the
// payout economy (15/10/6/4/3/2/1/1 coins per round) stays readable.
//
// Slots: hat, wig, shirt, pants, dress — one item per slot, worn together.
// Dress rule (per the design): a dress is a full-body outfit, so equipping
// one clears shirt + pants (hair/wig and hat stay); equipping a shirt or
// pants clears the dress instead — the fresh item always wins. Every rule is
// enforced server-side: a modified client can never buy for less, wear an
// unowned item, or smuggle ids through a hand-edited state file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CATALOG_FILE = path.join(__dirname, '..', 'client', 'assets', 'shop', 'catalog.json');

// Cosmetic slots, in board order. One equipped item per slot.
export const SLOTS = ['hat', 'wig', 'shirt', 'pants', 'dress'];

// Load + shape the catalog. Malformed entries are skipped (not fatal: a
// hand-edited catalog with one bad line must not take the whole server
// down).
let _items = null;
let _byId = null;
export function loadCatalog() {
  const raw = JSON.parse(fs.readFileSync(CATALOG_FILE, 'utf8'));
  _items = [];
  for (const it of raw.items || []) {
    if (!it || typeof it.id !== 'string' || !it.id) continue;
    if (!SLOTS.includes(it.category)) continue;
    if (!Number.isFinite(it.price) || it.price < 0) continue;
    _items.push({
      id: it.id,
      name: typeof it.name === 'string' && it.name ? it.name : it.id,
      category: it.category,
      price: Math.trunc(it.price),
      file: it.file || '',
    });
  }
  _byId = new Map(_items.map((it) => [it.id, it]));
  return { items: _items };
}

export function catalogItems() {
  if (!_items) loadCatalog();
  return _items;
}

export function itemById(id) {
  if (!_byId) loadCatalog();
  return _byId.get(id) || null;
}

export function emptyEquipped() {
  return { hat: null, wig: null, shirt: null, pants: null, dress: null };
}

// Normalize an equipped map from disk/trust-nothing input: keep only
// itemIds that exist in the catalog AND sit in their declared category
// slot, then enforce the dress exclusivity invariant. (A hand-edited state
// file cannot smuggle in unknown ids or a contradictory outfit.)
export function sanitizeEquipped(raw) {
  const out = emptyEquipped();
  if (!raw || typeof raw !== 'object') return out;
  for (const slot of SLOTS) {
    const v = raw[slot];
    if (typeof v === 'string' && v) {
      const item = itemById(v);
      if (item && item.category === slot) out[slot] = v;
    }
  }
  if (out.dress) {
    out.shirt = null;
    out.pants = null;
  }
  return out;
}

// Normalize an owned list: unique, existing catalog ids only.
export function sanitizeOwned(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    if (typeof v === 'string' && itemById(v) && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

// Apply the dress/shirt/pants exclusivity, `winner` being the slot that was
// just assigned (the fresh item always survives).
export function applySlotRules(equipped, winner) {
  if (winner === 'dress') {
    equipped.shirt = null;
    equipped.pants = null;
  } else if (winner === 'shirt' || winner === 'pants') {
    equipped.dress = null;
  }
  return equipped;
}

// Purchase: mutates the wallet (coins -= price, owned += item) after
// validating everything. Returns { ok, error } - never throws.
export function buyItem(wallet, itemId) {
  if (!wallet || typeof wallet !== 'object') return { ok: false, error: 'No wallet.' };
  const item = itemById(itemId);
  if (!item) return { ok: false, error: 'That item does not exist.' };
  if ((wallet.owned || []).includes(itemId)) return { ok: false, error: 'You already own this item.' };
  const coins = Math.trunc(wallet.coins || 0);
  if (coins < item.price) return { ok: false, error: `Not enough coins — you need ${item.price - coins} more.` };
  wallet.coins = coins - item.price;
  wallet.owned = [...(wallet.owned || []), itemId];
  return { ok: true, item };
}

// Equip: item must exist, be owned and live in its slot; the slot rules
// (dress clears shirt+pants etc.) are applied to the resulting map.
export function equipItem(wallet, itemId) {
  if (!wallet || typeof wallet !== 'object') return { ok: false, error: 'No wallet.' };
  const item = itemById(itemId);
  if (!item) return { ok: false, error: 'That item does not exist.' };
  if (!(wallet.owned || []).includes(itemId)) return { ok: false, error: 'You do not own this item yet.' };
  const equipped = sanitizeEquipped(wallet.equipped);
  equipped[item.category] = itemId;
  wallet.equipped = applySlotRules(equipped, item.category);
  return { ok: true, item };
}

// Unequip one slot ('hat' | 'wig' | ...). Unknown slots are rejected.
export function unequipSlot(wallet, slot) {
  if (!wallet || typeof wallet !== 'object') return { ok: false, error: 'No wallet.' };
  if (!SLOTS.includes(slot)) return { ok: false, error: 'Unknown slot.' };
  wallet.equipped = sanitizeEquipped(wallet.equipped);
  wallet.equipped[slot] = null;
  return { ok: true };
}
