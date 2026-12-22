// Bomb Tag: the bomb hovers over the holder's head, blinking faster as the
// countdown runs out. When the fuse burns out the server broadcasts
// game:boom and spawnBoomFx() renders the blast (flash, fireball, shockwave
// ring and debris) for every player; the holder is blown up and anyone
// caught in the radius gets knocked off their feet (server-side physics).
import * as THREE from 'three';
import { Sfx } from '../sfx.js';

const FX_LIFE = 0.9;  // seconds an explosion burst stays alive
const MAX_FX = 4;     // cap: at most this many bursts alive at once

let bomb = null;
let spark = null;
let lastBeep = 0;
let clockT = 0;
let lastRd = 0;
const fx = [];

export function reset() {
  bomb = null;
  spark = null;
  lastBeep = 0;
  lastRd = 0;
  // Active bursts were parented to envGroup, which clearEnvironment has
  // already emptied and disposed — just drop the references.
  fx.length = 0;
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

// One explosion burst at world (x, z): white-hot flash, expanding fireball,
// a ground shockwave ring and flying debris. Called by scene.bombBoom()
// when the server broadcasts game:boom.
export function spawnBoomFx(scene, x, z) {
  if (fx.length >= MAX_FX) return; // never let effects pile up

  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xfff3bf, transparent: true, opacity: 1, depthWrite: false })
  );
  core.position.set(x, 1.0, z);
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(1, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xff6b1a, transparent: true, opacity: 0.95, depthWrite: false })
  );
  ball.position.set(x, 1.0, z);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(0.7, 0.09, 8, 40),
    new THREE.MeshBasicMaterial({ color: 0xffa94d, transparent: true, opacity: 0.9, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(x, 0.12, z);
  scene.envGroup.add(core, ball, ring);

  const sparks = [];
  for (let i = 0; i < 10; i++) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.14),
      new THREE.MeshBasicMaterial({
        color: i % 2 ? 0xff922b : 0x495057,
        transparent: true,
        opacity: 1,
        depthWrite: false,
      })
    );
    m.position.set(x, 0.6 + Math.random() * 0.5, z);
    scene.envGroup.add(m);
    const a = (i / 10) * Math.PI * 2 + Math.random() * 0.5;
    const sp = 3 + Math.random() * 3;
    sparks.push({
      mesh: m,
      vx: Math.cos(a) * sp,
      vy: 4 + Math.random() * 4,
      vz: Math.sin(a) * sp,
    });
  }

  fx.push({ core, ball, ring, sparks, t: 0 });
}

function disposeFx(scene, e) {
  scene.envGroup.remove(e.core, e.ball, e.ring);
  e.core.geometry.dispose();
  e.core.material.dispose();
  e.ball.geometry.dispose();
  e.ball.material.dispose();
  e.ring.geometry.dispose();
  e.ring.material.dispose();
  for (const s of e.sparks) {
    scene.envGroup.remove(s.mesh);
    s.mesh.geometry.dispose();
    s.mesh.material.dispose();
  }
}

function animateFx(scene, dt) {
  for (let i = fx.length - 1; i >= 0; i--) {
    const e = fx[i];
    e.t += dt;
    const k = e.t / FX_LIFE;
    if (k >= 1) {
      disposeFx(scene, e);
      fx.splice(i, 1);
      continue;
    }
    // Flash: fast expand, gone in the first quarter of the burst.
    const flash = Math.min(1, e.t / (FX_LIFE * 0.25));
    e.core.scale.setScalar(0.6 + flash * 2.6);
    e.core.material.opacity = 1 - flash;
    // Fireball: slower and bigger than the flash.
    e.ball.scale.setScalar(0.8 + k * 2.6);
    e.ball.material.opacity = 0.95 * (1 - k);
    // Ground shockwave.
    const rk = Math.min(1, e.t / (FX_LIFE * 0.7));
    e.ring.scale.setScalar(1 + rk * 7);
    e.ring.material.opacity = 0.9 * (1 - rk);
    // Debris: flung outward, pulled down by gravity.
    for (const s of e.sparks) {
      s.vy -= 14 * dt;
      s.mesh.position.x += s.vx * dt;
      s.mesh.position.y = Math.max(0.08, s.mesh.position.y + s.vy * dt);
      s.mesh.position.z += s.vz * dt;
      s.mesh.material.opacity = 1 - k;
      s.mesh.rotation.x += 6 * dt;
      s.mesh.rotation.y += 5 * dt;
    }
  }
}

export function apply(scene, g, dt) {
  clockT += dt;
  animateFx(scene, dt);
  if (!bomb || !g) return;

  if (g.rd && g.rd !== lastRd) {
    if (lastRd > 0 && scene.onAnnounce) scene.onAnnounce(`Round ${g.rd} of ${g.tr || 3}`);
    lastRd = g.rd;
  }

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
