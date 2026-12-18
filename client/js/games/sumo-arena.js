// Sumo Arena: a raised platform + neon trim; players knocked off get a falling animation (handled in scene).
import * as THREE from 'three';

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

export function apply() {
  // Movement, falls and timer come from the shared snapshot; nothing extra.
}
