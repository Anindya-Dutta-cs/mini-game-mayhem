// Sumo Arena: a raised platform + neon trim; players knocked off get a falling animation (handled in scene).
// Also renders the push impact feedback (expanding ring + sparks) for every
// victim the server reports via scene.pushImpact().
import * as THREE from 'three';

const FX_LIFE = 0.45;   // seconds
const MAX_FX = 16;      // cap: at most this many impact bursts alive at once

// Module-level pool: active effects + lazily built shared geometry. reset()
// empties the pool and drops the geometry references (clearEnvironment
// disposes whatever was parented to envGroup) so they are rebuilt on demand.
let ringGeo = null;
let sparkGeo = null;
const fx = [];

function ensureGeometry() {
  if (!ringGeo) ringGeo = new THREE.RingGeometry(0.28, 0.42, 24);
  if (!sparkGeo) sparkGeo = new THREE.SphereGeometry(0.07, 6, 5);
}

// One impact burst at world (x, z), shoved toward (dx, dz).
export function spawnPushFx(scene, x, z, dx, dz) {
  if (fx.length >= MAX_FX) return; // never let effects pile up
  ensureGeometry();

  const ring = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: 0xffd43b, transparent: true, opacity: 0.9, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(x, 0.12, z);
  scene.envGroup.add(ring);

  const sparks = [];
  for (let i = 0; i < 6; i++) {
    const mesh = new THREE.Mesh(
      sparkGeo,
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0xff8787 : 0xffd43b, transparent: true, opacity: 0.95, depthWrite: false })
    );
    mesh.position.set(x, 0.5 + Math.random() * 0.3, z);
    scene.envGroup.add(mesh);
    const spread = (i / 6) * Math.PI * 2;
    sparks.push({
      mesh,
      vx: dx * 2.4 + Math.cos(spread) * 2.2,
      vy: 2.2 + Math.random() * 1.6,
      vz: dz * 2.4 + Math.sin(spread) * 2.2,
    });
  }

  fx.push({ ring, sparks, t: 0 });
}

export function build(scene, meta) {
  const r = (meta && meta.r) || 9;

  const plat = new THREE.Mesh(
    new THREE.CylinderGeometry(r, r + 0.35, 0.9, 56),
    new THREE.MeshStandardMaterial({ color: 0x2c3050, roughness: 0.9 })
  );
  plat.position.y = -0.45;
  plat.receiveShadow = true;
  scene.envGroup.add(plat);

  const top = new THREE.Mesh(
    new THREE.CylinderGeometry(r - 0.15, r - 0.15, 0.06, 56),
    new THREE.MeshStandardMaterial({ color: 0x3d4470, roughness: 0.8 })
  );
  top.position.y = 0.02;
  top.receiveShadow = true;
  scene.envGroup.add(top);

  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(r, 0.13, 10, 64),
    new THREE.MeshStandardMaterial({ color: 0xff6b6b, emissive: 0x661010, roughness: 0.5 })
  );
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.08;
  scene.envGroup.add(rim);

  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const mark = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.05, 8, 28),
      new THREE.MeshBasicMaterial({ color: 0x4dabf7 })
    );
    mark.rotation.x = Math.PI / 2;
    mark.position.set(Math.cos(a) * (r - 1.6), 0.06, Math.sin(a) * (r - 1.6));
    scene.envGroup.add(mark);
  }
}

export function apply(scene, g, dt) {
  // Movement, falls and timer come from the shared snapshot; the only
  // per-frame work here is animating the push impact bursts.
  void g;
  for (let i = fx.length - 1; i >= 0; i--) {
    const e = fx[i];
    e.t += dt;
    const k = e.t / FX_LIFE;
    if (k >= 1) {
      disposeFx(scene, e);
      fx.splice(i, 1);
      continue;
    }
    e.ring.scale.setScalar(1 + k * 2.8);
    e.ring.material.opacity = 0.9 * (1 - k);
    for (const s of e.sparks) {
      s.vy -= 14 * dt;
      s.mesh.position.x += s.vx * dt;
      s.mesh.position.y = Math.max(0.08, s.mesh.position.y + s.vy * dt);
      s.mesh.position.z += s.vz * dt;
      s.mesh.material.opacity = 0.95 * (1 - k);
    }
  }
}

function disposeFx(scene, e) {
  scene.envGroup.remove(e.ring);
  e.ring.material.dispose();
  for (const s of e.sparks) {
    scene.envGroup.remove(s.mesh);
    s.mesh.material.dispose();
  }
}

export function reset() {
  // Effects were parented to envGroup, which clearEnvironment has already
  // emptied and disposed; drop the references (and the shared geometries -
  // they were disposed with the group) so everything rebuilds lazily.
  fx.length = 0;
  ringGeo = null;
  sparkGeo = null;
}
