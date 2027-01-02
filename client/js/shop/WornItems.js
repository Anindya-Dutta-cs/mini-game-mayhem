// WornItems: renders one player's equipped shop items (hat / wig / shirt /
// pants / dress) on their character, in the lobby AND in every mini-game.
//
// Items are unrigged static meshes, so instead of skinning they FOLLOW a
// bone: each frame the item's position is set to the bone's world position
// plus a catalog `fit` offset (pos, in character-world units, pre-baked by
// the auto-fit generator to sit right on the 1.8-unit character) and the
// item keeps a world-aligned orientation (fit.rot). Bones animate through
// the standard Mixamo clips, so hats bob with the head and dresses swing
// with the hips — good enough for a party game, and every fit value is
// hand-editable in catalog.json.
import * as THREE from 'three';
import { loadCatalog, makeItemInstance } from './ShopAssets.js';

const _v = new THREE.Vector3();

// THREE's GLTFLoader sanitizes node names when it builds the bone objects
// ("mixamorig:Head_06" in the GLB becomes "mixamorigHead_06" in the scene
// graph - the ':' is not a valid identifier character and gets stripped).
// The catalog stores the raw GLB names, so both the skeleton index and the
// lookups go through the same normalization to stay in sync.
const normBoneName = (n) => String(n || '').replace(/[^a-zA-Z0-9_]/g, '');

export class WornItems {
  // playerGroup: the player's THREE.Group (items join the group, so they
  // inherit the player yaw and move with the player between snapshots).
  constructor(playerGroup) {
    this.group = playerGroup;
    this.charRoot = null;
    this.bones = new Map();     // boneName -> Bone
    this.worn = new Map();      // slot -> { id, instance, fit, bone, offset }
    this.pending = new Map();   // slot -> itemId being loaded
    this.lastEquipped = null;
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
    // downloading: the bone lookup came back empty then, so the item was
    // left sitting at the player-group origin (the feet). Now that the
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
        return makeItemInstance(item).then((instance) => ({ item, instance }));
      })
      .then(({ item, instance }) => {
        // Still the wanted item for this slot? (A fast equip->unequip while
        // the model was downloading must not resurrect a stale item.)
        if (this.pending.get(slot) !== id) return;
        this.pending.delete(slot);
        const fit = item.fit || {};
        instance.scale.setScalar(fit.scale || 1);
        if (fit.rot) instance.rotation.set(fit.rot[0] || 0, fit.rot[1] || 0, fit.rot[2] || 0);
        instance.position.set(0, 0, 0);
        const bone = this._boneFor(fit);
        const entry = { id, slot, instance, fit, bone, offset: new THREE.Vector3(...(fit.pos || [0, 0, 0])) };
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
    _v.add(entry.offset); // catalog fit offset, authored on a yaw-0 character
    // Bone position is WORLD; the item is a child of the player group
    // (which yaws/moves with the player), so convert to group-local —
    // otherwise the parent transform would be applied twice.
    entry.instance.position.copy(this.group.worldToLocal(_v));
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
