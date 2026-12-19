// Laser Grid: three horizontal and three vertical glowing laser walls sweep back and forth.
import * as THREE from 'three';

const beams = [];
let clockT = 0;

export function reset() {
  beams.length = 0;
}

export function build(scene, meta) {
  reset();
  const half = (meta && meta.half) || 12.5;

  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(half * 2, 0.4, half * 2),
    new THREE.MeshStandardMaterial({ color: 0x101426, roughness: 1 })
  );
  floor.position.y = -0.2;
  floor.receiveShadow = true;
  scene.envGroup.add(floor);

  const grid = new THREE.Mesh(
    new THREE.TorusGeometry(half - 0.2, 0.05, 8, 72),
    new THREE.MeshBasicMaterial({ color: 0x364fc7 })
  );
  grid.rotation.x = Math.PI / 2;
  grid.position.y = 0.03;
  scene.envGroup.add(grid);
}

function ensureBeam(scene, axis, half) {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({
      color: 0xff1744,
      emissive: 0xff1744,
      emissiveIntensity: 1.2,
      roughness: 0.4,
      // Translucent so players can read the arena through the beams.
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    })
  );
  m.userData.axis = axis;
  m.userData.half = half;
  scene.envGroup.add(m);
  beams.push(m);
  return m;
}

export function apply(scene, g, dt) {
  clockT += dt;
  if (!g || !g.beams) return;
  const half = (beams[0] && beams[0].userData.half) || 12.5;
  while (beams.length < g.beams.length) ensureBeam(scene, g.beams[beams.length].axis, half);
  const pulse = 1 + Math.sin(clockT * 9) * 0.08;
  for (let i = 0; i < g.beams.length; i++) {
    const b = g.beams[i];
    const m = beams[i];
    if (m.userData.axis === 'x') {
      m.scale.set(half * 2, 2.6 * pulse, 0.45);
      m.position.set(0, 1.3, b.pos);
    } else {
      m.scale.set(0.45, 2.6 * pulse, half * 2);
      m.position.set(b.pos, 1.3, 0);
    }
  }
}
