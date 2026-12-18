// Bomb Tag: the bomb hovers over the holder's head, blinking faster as the countdown runs out.
import * as THREE from 'three';
import { Sfx } from '../sfx.js';

let bomb = null;
let spark = null;
let lastBeep = 0;
let clockT = 0;

export function reset() {
  bomb = null;
  spark = null;
  lastBeep = 0;
}

export function build(scene) {
  reset();

  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(21, 0.4, 21),
    new THREE.MeshStandardMaterial({ color: 0x232848, roughness: 0.95 })
  );
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.envGroup.add(floor);

  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(3, 0.08, 8, 50),
    new THREE.MeshStandardMaterial({ color: 0xffb703, emissive: 0x553c00, roughness: 0.5 })
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.03;
  scene.envGroup.add(ring);

  bomb = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(0.34, 18, 14),
    new THREE.MeshStandardMaterial({ color: 0x101018, roughness: 0.4, metalness: 0.3 })
  );
  body.castShadow = true;
  const fuse = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.04, 0.3, 6),
    new THREE.MeshStandardMaterial({ color: 0xffb703 })
  );
  fuse.position.y = 0.42;
  spark = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 8, 6),
    new THREE.MeshBasicMaterial({ color: 0xffd166 })
  );
  spark.position.y = 0.62;
  bomb.add(body, fuse, spark);
  bomb.visible = false;
  scene.envGroup.add(bomb);
}

export function apply(scene, g, dt) {
  clockT += dt;
  if (!bomb || !g) return;
  if (!g.holder) {
    bomb.visible = false;
    return;
  }
  const holder = scene.players.get(g.holder);
  if (!holder) {
    bomb.visible = false;
    return;
  }
  bomb.visible = true;
  bomb.position.set(holder.group.position.x, 2.15 + Math.sin(clockT * 5) * 0.08, holder.group.position.z);
  const danger = g.fuse < 2.2;
  spark.material.color.set(danger && Math.sin(clockT * 22) > 0 ? 0xff2200 : 0xffd166);
  if (danger && clockT - lastBeep > (g.fuse < 1 ? 0.18 : 0.4)) {
    lastBeep = clockT;
    Sfx.beep(g.fuse < 1);
  }
}
