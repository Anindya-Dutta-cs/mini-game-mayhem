// Coin Rush: coins spin and float; rare gold coins are bigger and brighter, and chime when collected near you.
import * as THREE from 'three';
import { Sfx } from '../sfx.js';

const pool = new Map();
const lastPos = new Map();
let clockT = 0;

export function reset() {
  pool.clear();
  lastPos.clear();
}

export function build(scene) {
  reset();
  const floor = new THREE.Mesh(
    new THREE.CylinderGeometry(17.4, 17.8, 0.4, 56),
    new THREE.MeshStandardMaterial({ color: 0x2a2440, roughness: 0.95 })
  );
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.envGroup.add(floor);

  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(17.2, 0.14, 10, 64),
    new THREE.MeshStandardMaterial({ color: 0xffd43b, emissive: 0x4a3900, roughness: 0.5 })
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.05;
  scene.envGroup.add(rim);
}

export function apply(scene, g, dt) {
  clockT += dt;
  if (!g || !g.coins) return;
  const seen = new Set();
  const me = scene.localId ? scene.players.get(scene.localId) : null;

  for (const c of g.coins) {
    seen.add(c.i);
    lastPos.set(c.i, { x: c.x, z: c.z });
    let m = pool.get(c.i);
    if (!m) {
      // Stand the coin on its edge (baked into the geometry) so the spin
      // around Y below is actually visible, like a classic pickup coin.
      const geo = new THREE.CylinderGeometry(c.g ? 0.52 : 0.36, c.g ? 0.52 : 0.36, 0.1, 22);
      geo.rotateX(Math.PI / 2);
      m = new THREE.Mesh(
        geo,
        new THREE.MeshStandardMaterial({
          color: c.g ? 0xfff3bf : 0xffd43b,
          emissive: c.g ? 0x6b5a00 : 0x3f3200,
          metalness: 0.5,
          roughness: 0.3,
        })
      );
      m.castShadow = true;
      // Deterministic float phase per coin (c.i is a string like "c12";
      // multiplying it directly yields NaN and hid every coin).
      let ph = 0;
      for (const ch of String(c.i)) ph = (ph * 31 + ch.charCodeAt(0)) % 997;
      m.userData.ph = ph;
      scene.envGroup.add(m);
      pool.set(c.i, m);
    }
    m.position.set(c.x, 0.9 + Math.sin(clockT * 2.6 + m.userData.ph) * 0.12, c.z);
    m.rotation.y += dt * 3;
  }

  for (const [id, m] of [...pool]) {
    if (!seen.has(id)) {
      // If it vanished right next to me, it was (probably) my pickup.
      const pos = lastPos.get(id);
      if (me && pos && Math.hypot(pos.x - me.group.position.x, pos.z - me.group.position.z) < 2.2) {
        Sfx.coin();
      }
      lastPos.delete(id);
      scene.envGroup.remove(m);
      m.geometry.dispose();
      m.material.dispose();
      pool.delete(id);
    }
  }
}
