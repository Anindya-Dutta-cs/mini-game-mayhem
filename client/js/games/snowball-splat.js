// Snowball Splat: an icy floor + cover blocks + snowballs in flight.
import * as THREE from 'three';

const pool = new Map();
let clockT = 0;

export function reset() {
  pool.clear();
}

export function build(scene, meta) {
  reset();
  const half = (meta && meta.half) || 12;
  const obs = (meta && meta.obs) || [];

  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(half * 2 + 1, 0.4, half * 2 + 1),
    new THREE.MeshStandardMaterial({ color: 0xd7e9f5, roughness: 0.9 })
  );
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.envGroup.add(floor);

  for (const o of obs) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(o.hx * 2, 2, o.hz * 2),
      new THREE.MeshStandardMaterial({ color: 0x9fc9e8, roughness: 0.7 })
    );
    m.position.set(o.x, 1, o.z);
    m.castShadow = true;
    m.receiveShadow = true;
    scene.envGroup.add(m);
  }
}

export function apply(scene, g, dt) {
  clockT += dt;
  if (!g || !g.balls) return;
  const seen = new Set();
  for (const b of g.balls) {
    seen.add(b.i);
    let m = pool.get(b.i);
    if (!m) {
      m = new THREE.Mesh(
        new THREE.SphereGeometry(0.26, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5, emissive: 0x334455 })
      );
      m.castShadow = true;
      scene.envGroup.add(m);
      pool.set(b.i, m);
    }
    m.position.set(b.x, 0.8, b.z);
  }
  for (const [id, m] of [...pool]) {
    if (!seen.has(id)) {
      scene.envGroup.remove(m);
      m.geometry.dispose();
      m.material.dispose();
      pool.delete(id);
    }
  }
}
