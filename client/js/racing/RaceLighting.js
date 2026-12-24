// =============================================================================
// RaceLighting - the Grand Prix light rig.
//
// The hub scene carries one fixed sun with a +/-30 m shadow frustum around
// the origin - fine for a 12 m platform, useless for a 850 m circuit: past
// the frustum edge everything renders shadowless and flat. This rig gives
// the race its own light:
//
//   - a warm low sun that FOLLOWS the camera target every frame (the shadow
//     frustum rides along with the action, so the local car, the barriers
//     around it and the trackside trees always sit inside shadow range),
//     with a wide +/-85 m ortho frustum and a 2048^2 map
//   - a cool sky/ground hemisphere fill so the shadow side keeps detail
//   - ACES filmic tone mapping + a touch of exposure for the broadcast look
//     (the previous renderer state is saved and restored on dispose)
//
// The hub sun is hidden and the hub hemisphere fill quieted while the rig
// is active so the circuit is lit by exactly one shadow-casting directional
// with contrast. The rig is disposed with the race (RacingGame.reset).
//
// Client-only module (imports THREE).
// =============================================================================
import * as THREE from 'three';

export class RaceLighting {
  /** @param {object} scene the GameScene wrapper (scene.scene, scene.renderer) */
  constructor(scene) {
    this.scene = scene;
    this.renderer = scene.renderer;

    // hand the circuit its own light budget: hide the hub sun(s) (exactly
    // one shadow-casting directional during a race) and quiet the hub
    // hemisphere fill (the rig brings its own, dimmer fill so shadows keep
    // contrast instead of being washed out by 0.95 ambient). The rig finds
    // them at the scene root itself - no reaching into GameScene internals.
    this._hubSuns = [];
    this._hubFill = [];
    for (const child of scene.scene.children) {
      if (child.isDirectionalLight) {
        child.visible = false;
        this._hubSuns.push(child);
      } else if (child.isHemisphereLight) {
        child.userData._raceIntensity = child.intensity;
        child.intensity = 0.25;
        this._hubFill.push(child);
      }
    }

    // warm afternoon sun, low enough for long readable shadows (~24 deg
    // elevation: the 0.9 m barriers throw ~2 m bands onto the road)
    this.sun = new THREE.DirectionalLight(0xfff0d2, 1.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const c = this.sun.shadow.camera;
    c.left = -85;
    c.right = 85;
    c.top = 85;
    c.bottom = -85;
    c.near = 20;
    c.far = 380;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.35;
    // the offset from the follow target: fixed direction, moving origin
    this._offset = new THREE.Vector3(150, 80, 100);
    this.sun.position.copy(this._offset);
    scene.scene.add(this.sun);
    scene.scene.add(this.sun.target);
    this.sun.target.position.set(0, 0, 0);

    // cool sky / grass fill so the shadow side keeps detail but keeps contrast
    this.fill = new THREE.HemisphereLight(0xcfe4ff, 0x86a06a, 0.32);
    scene.scene.add(this.fill);

    // broadcast-grade tone mapping (saved + restored on dispose). ACES
    // compresses highlights and darkens mid-tones, so the exposure is
    // lifted to keep the circuit bright while the shadows stay deep.
    this._prevToneMapping = this.renderer.toneMapping;
    this._prevExposure = this.renderer.toneMappingExposure;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.35;
  }

  /**
   * Per-frame: move the sun so the shadow frustum brackets the camera target
   * (the local car while racing, the leader while spectating, the grid during
   * the countdown - RacingGame passes whichever point the camera looks at).
   */
  follow(x, z) {
    this.sun.target.position.set(x, 0, z);
    this.sun.position.set(x + this._offset.x, this._offset.y, z + this._offset.z);
    this.sun.target.updateMatrixWorld();
  }

  dispose() {
    this.scene.scene.remove(this.sun);
    this.scene.scene.remove(this.sun.target);
    this.scene.scene.remove(this.fill);
    this.sun.dispose();
    this.fill.dispose();
    for (const s of this._hubSuns) s.visible = true;
    for (const f of this._hubFill) f.intensity = f.userData._raceIntensity ?? f.intensity;
    this.renderer.toneMapping = this._prevToneMapping;
    this.renderer.toneMappingExposure = this._prevExposure;
  }
}
