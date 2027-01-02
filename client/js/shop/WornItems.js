// WornItems: renders one player's equipped shop items (hat / wig / shirt /
// pants / dress) on their character, in the lobby AND in every mini-game.
//
// Items are unrigged static meshes, so instead of skinning they FOLLOW an
// anchor bone. Sketchfab item GLBs are authored in wildly different local
// spaces (baked axis rotations, centimetre scales, offsets), so trusting
// raw per-item transforms proved hopeless: the ShopAssets loader therefore
// NORMALISES every template (its origin becomes the bottom-centre of its
// real bounding box, its raw size is reported), and mounting is driven by
// one MOUNT table in catalog.json, per category:
//
//   hat / wig   sit bottom-up on the head bone (brim / hairline at the
//               skull, the rest grows upward)
//   shirt/pants/dress hang top-down from their support height (shoulders
//               for shirts and dresses, waist for pants)
//   w           is the worn world-space WIDTH: the loader scales items
//               UNIFORMLY by it, so every garment clears the character's
//               body sideways (clothes can never be swallowed by the
//               wider-than-average stick figure) while heights follow the
//               garment's natural proportions — long jeans and maxi
//               dresses simply reach the ground.
//   up          is the anchor height above the slot's bone, in world units
//
// A catalog item can override any mount field per item (fit.w / fit.up /
// fit.from / fit.bone) for hand-tuning special models. Items follow their
// bone every frame, so hats bob with the head and dresses swing with the
// hips through the standard Mixamo clips.
import * as THREE from 'three';
import { loadCatalog, makeItemInstance } from './ShopAssets.js';

const _v = new THREE.Vector3();

// THREE's GLTFLoader sanitizes node names when it builds the bone objects
// ("mixamorig:Head_06" in the GLB becomes "mixamorigHead_06" in the scene
// graph - the ':' is not a valid identifier character and gets stripped).
// The catalog stores the raw GLB names, so both the skeleton index and the
// lookups go through the same normalization to stay in sync.
const normBoneName = (n) => String(n || '').replace(/[^a-zA-Z0-9_]/g, '');

// Fallback mount table (character is 1.8 units tall, grounded at y=0):
// w is the worn world WIDTH (the loader scales items uniformly by it, so
// every garment clears the body sideways and its height follows its
// natural proportions), up the anchor height above the slot's bone,
// from = 'bottom' (item grows up from boneY+up) | 'top' (item hangs down
// from boneY+up). catalog.json "mount" overrides all of these per slot.
const DEFAULT_MOUNT = {
  hat: { bone: 'mixamorig:Head_06', from: 'bottom', up: 0.40, fwd: 0.06, w: 0.74 },
  wig: { bone: 'mixamorig:Head_06', from: 'bottom', up: 0.10, fwd: 0.10, w: 0.62 },
  shirt: { bone: 'mixamorig:Spine1_03', from: 'top', up: 0.45, w: 1.15 },
  pants: { bone: 'mixamorig:Hips_01', from: 'top', up: 0.05, w: 0.80 },
  dress: { bone: 'mixamorig:Hips_01', from: 'top', up: 0.77, w: 0.95 },
};

const num = (v, dflt) => (Number.isFinite(v) ? v : dflt);

export class WornItems {
  // playerGroup: the player's THREE.Group (items join the group, so they
  // inherit the player yaw and move with the player between snapshots).
  constructor(playerGroup) {
    this.group = playerGroup;
    this.charRoot = null;
    this.bones = new Map();     // boneName -> Bone
    this.worn = new Map();      // slot -> { id, instance, fit, bone, height, mount }
    this.pending = new Map();   // slot -> itemId being loading
    this.lastEquipped = null;
    this.mount = null;          // merged mount table (catalog + defaults)
    this._loadMount();
  }

  // Merge catalog.json "mount" over the built-in defaults; a broken catalog
  // entry falls back field-by-field instead of taking the table down.
  _loadMount() {
    loadCatalog()
      .then((c) => {
        const m = c && c.mount;
        if (!m || typeof m !== 'object') return;
        this.mount = {};
        for (const slot of Object.keys(DEFAULT_MOUNT)) {
          const d = DEFAULT_MOUNT[slot];
          const e = m[slot] || {};
          this.mount[slot] = {
            bone: typeof e.bone === 'string' && e.bone ? e.bone : d.bone,
            from: e.from === 'bottom' || e.from === 'top' ? e.from : d.from,
            up: num(Number(e.up), d.up),
            fwd: num(Number(e.fwd), d.fwd || 0),
            w: num(Number(e.w), d.w),
          };
        }
      })
      .catch(() => { /* catalog problems surface in _mount */ });
  }

  // CharacterController root arrives after the GLB loads; call once it
  // exists (immediately for most players, on upgrade for early joiners).
  attachCharacter(charRoot) {
    if (this.charRoot === charRoot) return;
    this.charRoot = charRoot || null;
    this.bones.clear();
    if (!charRoot) return;
    charRoot.traverse((o) => {
      if (o.isBone) this.bones.set(normBoneName(o.name), o);
    });
    // An item may have mounted while the character GLB was still
    // downloading: the bone lookup came back empty then. Now that the
    // skeleton exists, re-resolve every worn item onto its proper bone.
    for (const entry of this.worn.values()) {
      entry.bone = this._boneFor(entry.fit);
      this._place(entry);
    }
    if (this.lastEquipped) this.setEquipped(this.lastEquipped);
  }

  // Bone object for a catalog fit (normalized lookup, null while the
  // character model has not loaded yet).
  _boneFor(fit) {
    const name = normBoneName((fit && fit.bone) || 'mixamorig:Hips_01');
    return this.bones.get(name) || null;
  }

  // equipped: { hat, wig, shirt, pants, dress } -> itemId | null.
  // Idempotent: repeated calls with the same map are cheap; changes swap
  // only the affected slots.
  setEquipped(equipped) {
    this.lastEquipped = equipped ? { ...equipped } : null;
    const wanted = equipped || {};
    for (const slot of ['hat', 'wig', 'shirt', 'pants', 'dress']) {
      const id = wanted[slot] || null;
      const cur = this.worn.get(slot);
      if (cur && cur.id === id) continue; // unchanged
      this._clearSlot(slot);
      if (!id) continue;
      this._mount(slot, id);
    }
  }

  _clearSlot(slot) {
    const cur = this.worn.get(slot);
    if (cur) {
      this.group.remove(cur.instance);
      this.worn.delete(slot);
    }
    this.pending.delete(slot);
  }

  _mount(slot, id) {
    if (this.pending.get(slot) === id) return; // already loading
    this.pending.set(slot, id);
    loadCatalog()
      .then((c) => (c.items || []).find((it) => it.id === id))
      .then((item) => {
        if (!item) throw new Error(`unknown item ${id}`);
        return makeItemInstance(item).then(({ instance, size }) => ({ item, instance, size }));
      })
      .then(({ item, instance, size }) => {
        // Still the wanted item for this slot? (A fast equip->unequip while
        // the model was downloading must not resurrect a stale item.)
        if (this.pending.get(slot) !== id) return;
        this.pending.delete(slot);
        const base = (this.mount && this.mount[slot]) || DEFAULT_MOUNT[slot];
        // Per-item hand-tuning overrides (catalog `fit` fields).
        const f = item.fit || {};
        const mount = {
          bone: typeof f.bone === 'string' && f.bone ? f.bone : base.bone,
          from: f.from === 'bottom' || f.from === 'top' ? f.from : base.from,
          up: num(Number(f.up), base.up),
          fwd: num(Number(f.fwd), base.fwd || 0),
          w: num(Number(f.w), base.w),
        };
        // UNIFORM scale by width: the item always clears the body sideways,
        // and its height follows the garment's natural proportions (long
        // jeans / maxi dresses simply reach the ground).
        const s = size.x > 1e-6 ? mount.w / size.x : 1;
        instance.scale.setScalar(s);
        const entry = {
          id, slot, instance, fit: item.fit || {},
          bone: this._boneFor(mount),
          height: size.y * s, // natural worn height, for 'top' anchors
          mount,
        };
        this.worn.set(slot, entry);
        this.group.add(instance);
        this._place(entry); // place immediately, not only next frame
      })
      .catch((err) => {
        if (this.pending.get(slot) === id) this.pending.delete(slot);
        console.warn('[shop] ' + id + ': ' + (err.message || err));
      });
  }

  _place(entry) {
    if (!entry.bone) return; // character not loaded yet; attachCharacter re-places
    entry.bone.getWorldPosition(_v);
    // Anchor rule: 'bottom' items sit brim-down at boneY+up (hats, wigs);
    // 'top' items hang their box top at boneY+up (shirts, pants, dresses).
    const m = entry.mount;
    _v.y = m.from === 'bottom' ? _v.y + m.up : _v.y + m.up - entry.height;
    // Bone position is WORLD; the item is a child of the player group
    // (which yaws/moves with the player), so convert to group-local —
    // otherwise the parent transform would be applied twice.
    entry.instance.position.copy(this.group.worldToLocal(_v));
    // Optional forward nudge (group-local +Z = the character's facing).
    entry.instance.position.z += entry.mount.fwd || 0;
  }

  // Per-frame follow. Cheap: at most 5 items per player.
  update() {
    for (const entry of this.worn.values()) this._place(entry);
  }

  dispose() {
    for (const slot of [...this.worn.keys()]) this._clearSlot(slot);
    this.bones.clear();
    this.charRoot = null;
    this.lastEquipped = null;
    this.pending.clear();
  }
}
