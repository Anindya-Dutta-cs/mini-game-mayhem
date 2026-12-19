// Color Crash: colored tiles; the safe color blinks during the reveal phase.
import * as THREE from 'three';

const HEX = [0xff6b6b, 0x4dabf7, 0xffd43b, 0x51cf66, 0x9775fa, 0xff922b];
const NAMES = ['Red', 'Blue', 'Yellow', 'Green', 'Purple', 'Orange'];

let tiles = [];
let metaNames = NAMES;
let lastAnnounce = '';

export function reset() {
  tiles = [];
  metaNames = NAMES;
  lastAnnounce = '';
}

export function build(scene, meta) {
  reset();
  const n = (meta && meta.n) || 7;
  const s = (meta && meta.s) || 3.6;
  if (meta && Array.isArray(meta.names) && meta.names.length) metaNames = meta.names;

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(n * s + 1, 0.4, n * s + 1),
    new THREE.MeshStandardMaterial({ color: 0x151830, roughness: 1 })
  );
  base.position.y = -0.22;
  base.receiveShadow = true;
  scene.envGroup.add(base);

  const geo = new THREE.BoxGeometry(s - 0.2, 0.3, s - 0.2);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x868e96, roughness: 0.85 }));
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
  if (!g || !g.colors) return;

  for (let i = 0; i < tiles.length; i++) {
    const m = tiles[i];
    const col = g.colors[i];
    if (g.ph === 'crash') {
      if (col === g.safe) {
        m.material.color.set(HEX[col]);
        m.material.emissive.set(0x123312);
        m.position.y = 0.15;
      } else {
        m.material.color.set(0x140b0b);
        m.material.emissive.set(0x220000);
        m.position.y = 0.02;
      }
    } else if (g.ph === 'show' && col === g.safe) {
      const on = Math.sin(clockT * 12) > 0;
      m.material.color.set(HEX[col]);
      m.material.emissive.set(on ? 0x554400 : 0x111111);
      m.position.y = 0.15;
    } else {
      m.material.color.set(HEX[col]);
      m.material.emissive.set(0x000000);
      m.position.y = 0.15;
    }
  }

  let announce = '';
  if (g.ph === 'show' && g.safe != null) announce = `Quick, stand on the ${metaNames[g.safe]} tile!`;
  else if (g.ph === 'crash') announce = "Don't leave the safe tile!";
  if (announce && announce !== lastAnnounce && scene.onAnnounce) {
    lastAnnounce = announce;
    scene.onAnnounce(announce);
  }
}
