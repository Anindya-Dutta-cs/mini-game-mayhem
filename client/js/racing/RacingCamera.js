// =============================================================================
// RacingCamera - smooth third-person chase camera.
//
// Never copies the car pose: the camera target follows an exponentially
// smoothed point behind the car, distance and height grow slightly with
// speed, and the FOV widens with speed. Wall impacts and crashes kick a
// decaying shake. During jumps the camera keeps the car in frame by
// trailing its vertical motion softly. A slow orbit covers the countdown,
// and spectators follow the race leader.
//
// Client-only module (imports THREE).
// =============================================================================
import * as THREE from 'three';
import { PHYSICS } from './physicsConfig.js';

const TOP_SPEED = 95; // m/s reference for effects

export class RacingCamera {
  constructor(camera) {
    this.camera = camera;
    this.mode = 'orbit'; // orbit (countdown) | chase | spectate
    this.pos = new THREE.Vector3(0, 8, -14);
    this.look = new THREE.Vector3();
    this.t = 0;
    // NB: this must NOT be called `shake` - an instance field named like the
    // shake() method shadows the prototype method and every impact kick
    // would throw "shake is not a function" (it did, silently, until now).
    this.shakeAmt = 0;
    this._desired = new THREE.Vector3();
    this._lookTarget = new THREE.Vector3();
  }

  /** Countdown intro: slow orbit around the grid car. */
  orbit(dt, carPos) {
    this.t += dt;
    const a = this.t * 0.25 + 1.2;
    this._desired.set(carPos.x + Math.cos(a) * 11, carPos.y + 3.6, carPos.z + Math.sin(a) * 11);
    this._lookTarget.set(carPos.x, carPos.y + 0.8, carPos.z);
    this.apply(dt, 2.2, 1.6);
  }

  /**
   * Chase the player's car.
   * @param {object} car { x, y, z, yaw, speed, airborne, vyUp }
   */
  chase(dt, car) {
    this.t += dt;
    const fwdX = Math.cos(car.yaw);
    const fwdZ = Math.sin(car.yaw);
    const v = Math.min(Math.abs(car.speed || 0), TOP_SPEED);
    const dist = 7.6 + (v / TOP_SPEED) * 3.6;
    const height = 2.9 + (v / TOP_SPEED) * 1.15 + (car.airborne ? 0.5 : 0);
    this._desired.set(car.x - fwdX * dist, car.y + height, car.z - fwdZ * dist);
    // look ahead of the car, trailing its vertical motion during jumps
    this._lookTarget.set(car.x + fwdX * 7, car.y + 1.1 + (car.airborne ? (car.vyUp || 0) * 0.12 : 0), car.z + fwdZ * 7);
    this.apply(dt, 5.5, 3.4, v);
  }

  /** Spectator: follow a remote leader car (world positions given directly). */
  spectate(dt, target) {
    if (!target) return;
    this.chase(dt, { ...target, speed: target.speed || 0, airborne: false });
  }

  apply(dt, posK, lookK, speed = 0) {
    const kPos = 1 - Math.exp(-posK * dt);
    this.pos.lerp(this._desired, kPos);
    const kLook = 1 - Math.exp(-lookK * dt);
    this.look.lerp(this._lookTarget, kLook);
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.look);
    // speed effects: wider FOV + subtle shake near top speed
    const targetFov = 60 + (speed / TOP_SPEED) * 13;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 4);
      this.camera.updateProjectionMatrix();
    }
    const shakeAmt = Math.pow(speed / TOP_SPEED, 3) * 0.05;
    if (shakeAmt > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * shakeAmt;
      this.camera.position.y += (Math.random() - 0.5) * shakeAmt * 0.6;
      this.camera.position.z += (Math.random() - 0.5) * shakeAmt;
    }
    // impact shake (wall hits, crashes): kicked via shake(), decays fast
    if (this.shakeAmt > 0.001) {
      const a = this.shakeAmt * 0.32;
      this.camera.position.x += (Math.random() - 0.5) * a;
      this.camera.position.y += (Math.random() - 0.5) * a * 0.7;
      this.camera.position.z += (Math.random() - 0.5) * a;
      this.shakeAmt *= Math.exp(-5.5 * dt);
    }
  }

  /** Kick the camera: wall scrape ~0.2-0.5, head-on crash ~1.1. */
  shake(amount) {
    this.shakeAmt = Math.min(1.2, this.shakeAmt + amount);
  }

  /** Hard reset (new race / grid). */
  reset(carPos) {
    this.t = 0;
    this.shakeAmt = 0;
    if (carPos) {
      this.pos.set(carPos.x - 9, carPos.y + 4, carPos.z - 9);
      this.look.set(carPos.x, carPos.y, carPos.z);
    }
  }
}
