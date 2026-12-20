// AnimationController: one THREE.AnimationMixer per player instance, with a
// tiny state machine on top (idle / run / jump / dance / ...).
//
// - Roles map 1:1 to clips detected in the GLB (see CharacterLoader).
// - Transitions use crossFadeFrom so states blend smoothly.
// - Re-entering the current role is a no-op (animations never restart
//   every frame).
// - A missing clip never throws: the role is simply unavailable and the
//   controller keeps playing whatever it was playing.
import * as THREE from 'three';

// Roles that make sense to play once and hold the final frame (the game
// state machine decides when to transition away from them).
const ONCE_ROLES = new Set(['jump', 'death']);
const DEFAULT_FADE = 0.18; // seconds

export class AnimationController {
  constructor(root, clips, { fadeDuration = DEFAULT_FADE } = {}) {
    this.mixer = new THREE.AnimationMixer(root);
    this.fadeDuration = fadeDuration;
    this.currentRole = null;
    this._paused = false;

    // Bind only the clips that actually exist in the model.
    this.actions = {};
    for (const [role, clip] of Object.entries(clips || {})) {
      if (!clip) continue;
      const action = this.mixer.clipAction(clip);
      if (ONCE_ROLES.has(role)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions[role] = action;
    }

    if (this.actions.idle) {
      this.actions.idle.play();
      this.currentRole = 'idle';
    }
  }

  // Roles that could be played with the clips embedded in this GLB.
  availableRoles() {
    return Object.keys(this.actions);
  }

  // Request a role ('idle' | 'run' | 'jump' | 'dance' | ...).
  // Returns false when the role has no clip (state is kept, never throws).
  setRole(role) {
    if (!this.actions[role]) return false;
    if (role === this.currentRole) return true; // already playing - do not restart

    const next = this.actions[role];
    const prev = this.currentRole ? this.actions[this.currentRole] : null;

    next.reset();
    next.enabled = true;
    next.setEffectiveTimeScale(1);
    next.setEffectiveWeight(1);
    if (prev) next.crossFadeFrom(prev, this.fadeDuration, false);
    next.play();

    this.currentRole = role;
    return true;
  }

  // Advance with the frame delta. Paused controllers skip the mixer entirely
  // (frozen players, tumbling ghosts, briefly disconnected seats).
  update(dt) {
    if (this._paused || dt <= 0) return;
    this.mixer.update(dt);
  }

  setPaused(paused) {
    this._paused = !!paused;
  }

  isPaused() {
    return this._paused;
  }

  dispose() {
    this.mixer.stopAllAction();
    // Uncache every action bound to this instance's root; the shared
    // AnimationClips stay untouched for the other players.
    this.mixer.uncacheRoot(this.mixer.getRoot());
  }
}
