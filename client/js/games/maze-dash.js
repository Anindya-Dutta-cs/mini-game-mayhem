// Maze Dash: InstancedMesh walls + a finish beacon.
import * as THREE from 'three';

let beacon = null;
let clockT = 0;

export function reset() {
  beacon = null;
}

export function build(scene, meta) {
  reset();
  const n = (meta && meta.n) || 9;
  const s = (meta && meta.s) || 3;
  const walls = (meta && meta.walls) || [];
  const finish = (meta && meta.finish) || { x: 12, z: 12 };

  const size = n * s;
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(size + 1, 0.4, size + 1),
    new THREE.MeshStandardMaterial({ color: 0x101a26, roughness: 1 })
  );
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.envGroup.add(floor);

  // One instanced mesh for every wall box.
  if (walls.length) {
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x546e7a, roughness: 0.9 });
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2.4, 1), wallMat, walls.length);
    const mtx = new THREE.Matrix4();
    walls.forEach((w, i) => {
      mtx.makeScale(w.hx * 2, 1, w.hz * 2);
      mtx.setPosition(w.x, 1.2, w.z);
      inst.setMatrixAt(i, mtx);
    });
    inst.castShadow = true;
    inst.receiveShadow = true;
    scene.envGroup.add(inst);
  }

  const pad = new THREE.Mesh(
    new THREE.CylinderGeometry(1.3, 1.3, 0.15, 30),
    new THREE.MeshStandardMaterial({ color: 0x06d6a0, emissive: 0x02664a, roughness: 0.6 })
  );
  pad.position.set(finish.x, 0.08, finish.z);
  scene.envGroup.add(pad);

  beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(0.45, 0.8, 9, 14, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x06d6a0, transparent: true, opacity: 0.28, side: THREE.DoubleSide })
  );
  beacon.position.set(finish.x, 4.5, finish.z);
  scene.envGroup.add(beacon);
}

export function apply(scene, g, dt) {
  if (!beacon) return;
  clockT += dt;
  beacon.material.opacity = 0.2 + Math.sin(clockT * 3) * 0.1;
  beacon.scale.set(1 + Math.sin(clockT * 2) * 0.08, 1, 1 + Math.sin(clockT * 2) * 0.08);
}
