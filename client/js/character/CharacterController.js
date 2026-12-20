// CharacterController: one skinned character instance per player.
//
// - THREE.SkeletonUtils.clone() the single loaded template, so geometry,
//   textures and AnimationClips stay shared across all 8 players while
//   every player owns an independent skeleton and AnimationMixer.
// - Materials are cloned per instance (a cheap shallow clone - textures
//   stay shared) so each player can be tinted in their palette colour and
//   re-tinted for status effects (frozen / finish) without affecting
//   anyone else.
// - dispose() frees only what this instance owns; the shared template,
//   geometry, textures and clips survive for the remaining players.
import * as THREE from 'three';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import { AnimationController } from './AnimationController.js';

const _tint = new THREE.Color();

export class CharacterController {
  constructor(assets, { tint } = {}) {
    this.assets = assets;

    // Independent skeleton + skin bindings for this player.
    this.root = skeletonClone(assets.source);

    // Per-player material clones (shared textures) + tint bookkeeping.
    this.materials = [];
    this.baseColors = [];
    const cloned = new Map(); // source material -> instance clone
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      // Animated skeletons leave the static bind-pose bounds, so culling
      // against them makes characters pop out near the screen edge.
      o.frustumCulled = false;
      const src = o.material;
      let mat = cloned.get(src);
      if (!mat) {
        mat = src.clone();
        cloned.set(src, mat);
        this.materials.push(mat);
        this.baseColors.push(mat.color.clone());
      }
      o.material = mat;
    });

    // Every player has their own mixer; animations stay independent.
    this.anim = new AnimationController(this.root, assets.clips);
    this.setTint(tint ?? null);
  }

  // tint: THREE.Color | hex | null. null restores the model's original look.
  // Tints multiply the original base colour so shading stays identical.
  setTint(tint) {
    if (tint == null) {
      for (let i = 0; i < this.materials.length; i++) {
        this.materials[i].color.copy(this.baseColors[i]);
      }
      return;
    }
    const c = tint instanceof THREE.Color ? tint : _tint.set(tint);
    for (let i = 0; i < this.materials.length; i++) {
      this.materials[i].color.copy(this.baseColors[i]).multiply(c);
    }
  }

  setAnimState(role) {
    return this.anim.setRole(role);
  }

  update(dt) {
    this.anim.update(dt);
  }

  setPaused(paused) {
    this.anim.setPaused(paused);
  }

  dispose() {
    this.anim.dispose();
    // Only the per-instance material clones; shared geometry / textures
    // belong to the template and outlive this player.
    for (const m of this.materials) m.dispose();
    this.materials = [];
    this.baseColors = [];
    this.root.removeFromParent();
  }
}
