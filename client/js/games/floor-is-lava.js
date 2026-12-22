// Floor is Lava: an 8x8 grid (size from server meta) where 80% of the
// tiles flood with lava each round; warnings blink orange and lava glows
// red. Round changes are announced via scene.onAnnounce.
import * as THREE from 'three';

const SAFE = 0x51cf66;
const WARN = 0xffa94d;
const LAVA = 0xff4500;

let tiles = [];
let lastRd = 0;

export function reset() {
  tiles = [];
  lastRd = 0;
}

export function build(scene, meta) {
  reset();
  const n = (meta && meta.n) || 8;
  const s = (meta && meta.s) || 3;

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(n * s + 1, 0.4, n * s + 1),
    new THREE.MeshStandardMaterial({ color: 0x151830, roughness: 1 })
  );
  base.position.y = -0.22;
  base.receiveShadow = true;
  scene.envGroup.add(base);

  const geo = new THREE.BoxGeometry(s - 0.18, 0.3, s - 0.18);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: SAFE, roughness: 0.85 }));
      m.position.set((c - (n - 1) / 2) * s, 0.15, (r - (n - 1) / 2) * s);
      m.receiveShadow = true;
      scene.envGroup.add(m);
      tiles.push(m);
    }
  }
}

let clockT = 0;
export function apply(scene, g, dt) {
  clockT += dt;
  if (g && g.rd && g.rd !== lastRd) {
    if (lastRd > 0 && scene.onAnnounce) scene.onAnnounce(`Round ${g.rd} of ${g.tr || 3}`);
    lastRd = g.rd;
  }
  if (!g || !g.tiles) return;
  for (let i = 0; i < tiles.length; i++) {
    const m = tiles[i];
    const st = g.tiles[i];
    if (st === 2) {
      m.material.color.set(LAVA);
      m.material.emissive.set(0xff2d00);
      m.position.y = 0.03;
    } else if (st === 1) {
      const on = Math.sin(clockT * 14) > 0;
      m.material.color.set(on ? WARN : 0x5d4037);
      m.material.emissive.set(on ? 0x663c00 : 0x000000);
      m.position.y = 0.15;
    } else {
      m.material.color.set(SAFE);
      m.material.emissive.set(0x001a08);
      m.position.y = 0.15;
    }
  }
}
