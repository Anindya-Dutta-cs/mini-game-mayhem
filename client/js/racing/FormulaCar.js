// =============================================================================
// FormulaCar - placeholder Formula-style race car built from Three.js
// primitives (front wing, rear wing, nose, cockpit, halo, four wheels with
// brake discs). Swap in a custom GLB later by replacing buildCar().
//
// The VISUAL model is separate from the physics body: the car group is placed
// by the racing controller; this module only animates parts (wheel spin,
// steering, roll/pitch from g-forces, landing bounce, brake glow, boost
// flames) and never feeds back into the simulation.
//
// The model is built facing local +X (so mesh.rotation.y = -physicsYaw).
// Client-only module (imports THREE).
// =============================================================================
import * as THREE from 'three';

const WHEEL_R = 0.34;

/** Build a car in the player's livery colour. Returns { group, parts }. */
export function buildCar(colorHex) {
  const livery = new THREE.Color(colorHex);
  const carbon = new THREE.MeshStandardMaterial({ color: 0x17191d, roughness: 0.55, metalness: 0.2 });
  const bodyMat = new THREE.MeshStandardMaterial({ color: livery, roughness: 0.35, metalness: 0.25 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.95 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0xc6cdd6, roughness: 0.3, metalness: 0.7 });

  const group = new THREE.Group();
  const roll = new THREE.Group(); // chassis roll/pitch pivot
  group.add(roll);

  // main tub
  const tub = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.36, 0.78), bodyMat);
  tub.position.set(0.1, 0.36, 0);
  // nose cone
  const nose = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.26, 1.15, 10), bodyMat);
  nose.rotation.z = -Math.PI / 2;
  nose.position.set(1.95, 0.33, 0);
  // front wing
  const fwing = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.06, 1.5), carbon);
  fwing.position.set(2.45, 0.16, 0);
  const fplateL = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.18, 0.05), bodyMat);
  fplateL.position.set(2.45, 0.24, 0.75);
  const fplateR = fplateL.clone();
  fplateR.position.z = -0.75;
  // sidepods
  const podL = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.3, 0.42), bodyMat);
  podL.position.set(-0.35, 0.33, 0.55);
  const podR = podL.clone();
  podR.position.z = -0.55;
  // engine cover + airbox
  const cover = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.34, 0.5), bodyMat);
  cover.position.set(-0.95, 0.55, 0);
  const airbox = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.2, 0.42, 8), carbon);
  airbox.position.set(-0.35, 0.82, 0);
  // cockpit + halo + helmet
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.16, 0.55), carbon);
  cockpit.position.set(0.62, 0.52, 0);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.045, 8, 16, Math.PI), carbon);
  halo.rotation.z = -Math.PI / 2;
  halo.rotation.x = Math.PI / 2;
  halo.position.set(0.55, 0.68, 0);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.3 }));
  helmet.position.set(0.5, 0.63, 0);
  // rear wing
  const rwing = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.07, 1.05), bodyMat);
  rwing.position.set(-1.62, 0.88, 0);
  const rbeam = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.08, 1.0), carbon);
  rbeam.position.set(-1.55, 0.66, 0);
  const pylonL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.36, 0.05), carbon);
  pylonL.position.set(-1.6, 0.75, 0.3);
  const pylonR = pylonL.clone();
  pylonR.position.z = -0.3;
  // rain light
  const rainLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.08, 0.1, 0.1),
    new THREE.MeshStandardMaterial({ color: 0xff1919, emissive: 0xff1919, emissiveIntensity: 0 })
  );
  rainLight.position.set(-1.68, 0.45, 0);

  for (const mesh of [tub, nose, fwing, fplateL, fplateR, podL, podR, cover, airbox, cockpit, halo, helmet, rwing, rbeam, pylonL, pylonR]) {
    mesh.castShadow = true;
  }
  roll.add(tub, nose, fwing, fplateL, fplateR, podL, podR, cover, airbox, cockpit, halo, helmet, rwing, rbeam, pylonL, pylonR, rainLight);

  // suspension arms
  const armMat = carbon;
  const arms = [];
  for (const [ax, az] of [[1.65, 0.62], [1.65, -0.62], [-1.55, 0.62], [-1.55, -0.62]]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, 0.5), armMat);
    arm.position.set(ax, 0.33, az / 2);
    arm.lookAt(new THREE.Vector3(ax, 0.33, az));
    arms.push(arm);
    roll.add(arm);
  }

  // wheels: each in a yaw group (steer, front only) inside a spin group
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.36, 14);
  wheelGeo.rotateZ(Math.PI / 2);
  const rimGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.38, 10);
  rimGeo.rotateZ(Math.PI / 2);
  const wheels = [];
  const layout = [
    { x: 1.65, z: 0.82, front: true },
    { x: 1.65, z: -0.82, front: true },
    { x: -1.55, z: 0.86, front: false },
    { x: -1.55, z: -0.86, front: false },
  ];
  for (const w of layout) {
    const yawG = new THREE.Group();
    yawG.position.set(w.x, WHEEL_R, w.z);
    const spinG = new THREE.Group();
    const tire = new THREE.Mesh(wheelGeo, tireMat);
    tire.castShadow = true;
    const rim = new THREE.Mesh(rimGeo, rimMat);
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.19, 0.4, 10),
      new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.4, emissive: 0xff5e00, emissiveIntensity: 0 })
    );
    disc.rotation.z = Math.PI / 2;
    disc.rotation.y = Math.PI / 2;
    spinG.add(tire, rim, disc);
    yawG.add(spinG);
    group.add(yawG);
    wheels.push({ yawG, spinG, disc, front: w.front });
  }

  // boost flames (hidden unless boosting)
  const flameMat = new THREE.MeshBasicMaterial({ color: 0x66e0ff, transparent: true, opacity: 0.85 });
  const flames = [];
  for (const z of [0.18, -0.18]) {
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.55, 8), flameMat);
    flame.rotation.z = Math.PI / 2;
    flame.position.set(-1.95, 0.42, z);
    flame.visible = false;
    group.add(flame);
    flames.push(flame);
  }

  return {
    group,
    roll,
    rainLight,
    wheels,
    flames,
    spin: 0,
    bounce: 0,
    bounceV: 0,
  };
}

/**
 * Animate one car from its (interpolated) driving state.
 * @param {object} parts   from buildCar()
 * @param {object} st      { vx, steer, tel, onGround, boostTime, lastImpact }
 * @param {number} dt      frame delta [s]
 */
export function updateVisual(parts, st, dt) {
  const tel = st.tel || {};
  // wheel spin from forward speed; reverse spins backwards
  parts.spin += (st.vx / WHEEL_R) * dt;
  // steering on the front wheels (physics yaw is CCW-positive -> three.js -)
  const steerA = -(st.steer || 0);
  for (const w of parts.wheels) {
    w.spinG.rotation.x = parts.spin;
    if (w.front) w.yawG.rotation.y = steerA;
    if (w.disc) w.disc.material.emissiveIntensity = st.brakeGlow ? 1.4 : 0;
  }
  // chassis lean: roll from lateral force, pitch from accel/brake
  const ay = Math.max(-3.5, Math.min(3.5, (tel.ay || 0) / 9.81));
  const ax = Math.max(-4, Math.min(4, (tel.axSmooth ?? tel.ax ?? 0) / 9.81));
  parts.roll.rotation.z = ay * 0.022;
  parts.roll.rotation.z *= -1; // lean OUT of the corner like a real chassis
  parts.roll.rotation.z = ay * 0.022;
  parts.roll.rotation.x = -ax * 0.012;
  // airborne: nose rises with vertical velocity
  if (st.onGround === false) {
    parts.roll.rotation.x += Math.max(-0.2, Math.min(0.35, (st.vyUp || 0) * 0.03));
  }
  // landing bounce: damped spring
  if (st.lastImpact > 0.5) parts.bounceV = -Math.min(2.5, st.lastImpact * 0.22);
  parts.bounceV += (-parts.bounce * 90 - parts.bounceV * 9) * dt;
  parts.bounce = Math.max(-0.16, Math.min(0.16, parts.bounce + parts.bounceV * dt));
  // The driver (racing game) owns x/z + rotation; height only when given
  // (remote cars are positioned by the generic snapshot interpolation).
  if (st.y != null) parts.group.position.y = st.y + parts.bounce;
  // rain light when braking
  if (parts.rainLight) {
    parts.rainLight.material.emissiveIntensity = st.brakeGlow ? 2.2 : 0.15;
  }
  // boost flames
  const boosting = (st.boostTime || 0) > 0;
  for (const f of parts.flames) {
    f.visible = boosting;
    if (boosting) {
      f.scale.setScalar(0.8 + Math.random() * 0.5);
      f.material.opacity = 0.55 + Math.random() * 0.4;
    }
  }
}

/** Dispose a car's per-instance GPU resources (shared geos are kept). */
export function disposeCar(parts) {
  parts.wheels.forEach((w) => {
    w.disc.material.dispose();
  });
  parts.roll.traverse((o) => {
    if (o.isMesh) o.material.dispose();
  });
  parts.flames.forEach((f) => f.material.dispose());
}
