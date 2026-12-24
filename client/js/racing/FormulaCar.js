// =============================================================================
// FormulaCar - Three.js procedural F1 car inspired by the reference livery
// (white/carbon chassis, red accents, sculpted sidepods, undercut floor,
// multi-element front wing, halo, airbox, rear wing).
//
// The VISUAL model is separate from the physics body: the car group is placed
// by the racing controller; this module only animates parts (wheel spin,
// steering, roll/pitch from g-forces, landing bounce, brake glow, the wall-
// skim wobble and the crash-tumble flip) and never feeds back into the
// simulation.
//
// The model is built facing local +X (so mesh.rotation.y = -physicsYaw).
// Local axes: +X nose, +Y up, +Z the car's LEFT (physics y). Therefore ROLL
// (body lean in a corner) is rotation about X, and PITCH (nose up/down) is
// rotation about Z.
// Client-only module (imports THREE).
// =============================================================================
import * as THREE from 'three';

const WHEEL_R = 0.34;

function createLiveryTexture(accentHex) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Base crisp white with subtle carbon floor/edge strip
  ctx.fillStyle = '#f3f5f8';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Dark carbon lower band
  ctx.fillStyle = '#15181e';
  ctx.fillRect(0, canvas.height * 0.74, canvas.width, canvas.height * 0.26);

  // Reference red/crimson slash & trim
  const accent = new THREE.Color(accentHex);
  const accentCss = `#${accent.getHexString()}`;
  ctx.fillStyle = accentCss;
  ctx.beginPath();
  ctx.moveTo(0, canvas.height * 0.56);
  ctx.lineTo(canvas.width * 0.58, canvas.height * 0.44);
  ctx.lineTo(canvas.width * 0.72, canvas.height * 0.68);
  ctx.lineTo(0, canvas.height * 0.75);
  ctx.closePath();
  ctx.fill();

  // Stylized graphic blocks evoking the reference side/engine-cover markings
  ctx.fillStyle = '#111317';
  ctx.font = 'italic 900 96px sans-serif';
  ctx.fillText('GR', canvas.width * 0.53, canvas.height * 0.36);

  ctx.font = 'italic 900 72px sans-serif';
  ctx.fillText('HAAS', canvas.width * 0.48, canvas.height * 0.69);

  ctx.font = '700 28px sans-serif';
  ctx.fillText('FIX', canvas.width * 0.36, canvas.height * 0.63);
  ctx.fillText('ZOOMEX', canvas.width * 0.34, canvas.height * 0.86);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createPirelliTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#14171c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle sidewall branding ring
  ctx.strokeStyle = '#eef2f6';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 18, canvas.width - 16, canvas.height - 36);

  ctx.fillStyle = '#eef2f6';
  ctx.font = '700 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('PIRELLI   P ZERO   PIRELLI   P ZERO', canvas.width / 2, canvas.height / 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function loftedTubeGeometry(points, radiusFn, tubularSegments = 28, radialSegments = 16) {
  const curve = new THREE.CatmullRomCurve3(points);
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    const p = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const { rx, ry } = radiusFn(t);

    for (let j = 0; j <= radialSegments; j++) {
      const v = j / radialSegments;
      const theta = v * Math.PI * 2;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);

      const x = p.x + (N.x * cos * rx + B.x * sin * ry);
      const y = p.y + (N.y * cos * rx + B.y * sin * ry);
      const z = p.z + (N.z * cos * rx + B.z * sin * ry);
      positions.push(x, y, z);
      uvs.push(t, v);
    }
  }

  const stride = radialSegments + 1;
  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + (j + 1);
      const d = i * stride + (j + 1);
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function addStrut(parent, p1, p2, radius, mat) {
  const start = new THREE.Vector3(...p1);
  const end = new THREE.Vector3(...p2);
  const dir = new THREE.Vector3().subVectors(end, start);
  const len = dir.length();
  const geo = new THREE.CylinderGeometry(radius, radius, len, 8);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(start).addScaledVector(dir, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Build a car in the player's livery colour. Returns { group, parts }. */
export function buildCar(colorHex) {
  const accentColor = new THREE.Color(colorHex || 0xd91e18);
  const liveryTex = createLiveryTexture(colorHex || 0xd91e18);
  const sidewallTex = createPirelliTexture();

  const carbon = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.52, metalness: 0.25 });
  const whiteBody = new THREE.MeshStandardMaterial({ color: 0xf4f6f9, roughness: 0.26, metalness: 0.12 });
  const accentMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.28, metalness: 0.2 });
  const liveryMat = new THREE.MeshStandardMaterial({ map: liveryTex, roughness: 0.28, metalness: 0.15 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.92, metalness: 0.05 });
  const sidewallMat = new THREE.MeshStandardMaterial({ map: sidewallTex, roughness: 0.88, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.35, metalness: 0.72 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x291136, roughness: 0.12, metalness: 0.88 });

  const group = new THREE.Group();
  const roll = new THREE.Group(); // chassis roll/pitch pivot
  group.add(roll);

  const shadowCasters = [];
  const track = (m) => {
    m.castShadow = true;
    m.receiveShadow = true;
    shadowCasters.push(m);
    return m;
  };

  // --- 1. Tapered Nose Cone & Monocoque Spine ---
  const noseGeo = loftedTubeGeometry(
    [
      new THREE.Vector3(2.62, 0.21, 0),
      new THREE.Vector3(2.1, 0.28, 0),
      new THREE.Vector3(1.45, 0.42, 0),
      new THREE.Vector3(0.85, 0.52, 0),
      new THREE.Vector3(0.1, 0.56, 0),
    ],
    (t) => ({
      rx: THREE.MathUtils.lerp(0.08, 0.38, Math.pow(t, 0.72)),
      ry: THREE.MathUtils.lerp(0.11, 0.32, Math.pow(t, 0.75)),
    }),
    26,
    18
  );
  const nose = track(new THREE.Mesh(noseGeo, whiteBody));
  roll.add(nose);

  // Red nose tip accent stripe
  const noseStripe = track(new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.04, 0.22), accentMat));
  noseStripe.position.set(2.26, 0.29, 0);
  noseStripe.rotation.z = -0.14;
  roll.add(noseStripe);

  // --- 2. Multi-element Front Wing + Endplates ---
  const fWingGroup = new THREE.Group();
  const flapSpecs = [
    { x: 2.66, y: 0.13, w: 0.14, pitch: 0.06, mat: carbon },
    { x: 2.54, y: 0.17, w: 0.15, pitch: 0.16, mat: whiteBody },
    { x: 2.42, y: 0.22, w: 0.16, pitch: 0.26, mat: accentMat },
    { x: 2.30, y: 0.27, w: 0.16, pitch: 0.34, mat: whiteBody },
  ];
  for (const f of flapSpecs) {
    const plane = track(new THREE.Mesh(new THREE.BoxGeometry(f.w, 0.025, 1.92), f.mat));
    plane.position.set(f.x, f.y, 0);
    plane.rotation.z = f.pitch;
    fWingGroup.add(plane);
  }
  // Wing nose pylons
  for (const z of [-0.16, 0.16]) {
    const pylon = track(new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 0.03), carbon));
    pylon.position.set(2.42, 0.23, z);
    fWingGroup.add(pylon);
  }
  // Swept front wing endplates with reference red/white trim
  for (const side of [-1, 1]) {
    const ep = new THREE.Group();
    const plate = track(new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.34, 0.03), carbon));
    plate.position.set(2.42, 0.24, side * 0.96);
    plate.rotation.y = side * -0.14;
    ep.add(plate);

    const trim = track(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.036), side === 1 ? accentMat : whiteBody));
    trim.position.set(2.48, 0.26, side * 0.96);
    trim.rotation.y = side * -0.14;
    ep.add(trim);

    const divePlane = track(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.02, 0.12), carbon));
    divePlane.position.set(2.14, 0.34, side * 0.95);
    divePlane.rotation.z = 0.25;
    ep.add(divePlane);

    fWingGroup.add(ep);
  }
  roll.add(fWingGroup);

  // --- 3. Sculpted Sidepods + Undercut Floor ---
  for (const side of [-1, 1]) {
    // Sidepod lofted body curving down toward rear coke-bottle waist
    const podGeo = loftedTubeGeometry(
      [
        new THREE.Vector3(0.68, 0.43, side * 0.56),
        new THREE.Vector3(0.15, 0.44, side * 0.68),
        new THREE.Vector3(-0.55, 0.36, side * 0.62),
        new THREE.Vector3(-1.28, 0.29, side * 0.38),
        new THREE.Vector3(-1.82, 0.30, side * 0.23),
      ],
      (t) => ({
        rx: THREE.MathUtils.lerp(0.28, 0.16, t),
        ry: THREE.MathUtils.lerp(0.24, 0.11, Math.pow(t, 0.85)),
      }),
      24,
      14
    );
    const pod = track(new THREE.Mesh(podGeo, liveryMat));
    roll.add(pod);

    // Sidepod intake lip (dark carbon opening)
    const intake = track(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.24, 0.44), carbon));
    intake.position.set(0.68, 0.43, side * 0.55);
    intake.rotation.y = side * -0.18;
    roll.add(intake);

    // Red accent strake along intake edge
    const strake = track(new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.04, 0.08), accentMat));
    strake.position.set(0.56, 0.54, side * 0.58);
    strake.rotation.y = side * -0.16;
    roll.add(strake);

    // Ground-effect floor + edge wing
    const floor = track(new THREE.Mesh(new THREE.BoxGeometry(2.65, 0.05, 0.52), carbon));
    floor.position.set(-0.48, 0.11, side * 0.66);
    roll.add(floor);

    const floorFence = track(new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.16, 0.025), carbon));
    floorFence.position.set(0.42, 0.18, side * 0.84);
    floorFence.rotation.z = 0.12;
    roll.add(floorFence);
  }

  // --- 4. Engine Cover, Shark Fin & Overhead Airbox ---
  const coverGeo = loftedTubeGeometry(
    [
      new THREE.Vector3(0.25, 0.62, 0),
      new THREE.Vector3(-0.45, 0.69, 0),
      new THREE.Vector3(-1.18, 0.56, 0),
      new THREE.Vector3(-1.86, 0.42, 0),
    ],
    (t) => ({
      rx: THREE.MathUtils.lerp(0.32, 0.11, t),
      ry: THREE.MathUtils.lerp(0.27, 0.10, t),
    }),
    20,
    14
  );
  const cover = track(new THREE.Mesh(coverGeo, liveryMat));
  roll.add(cover);

  // Shark fin
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.45, 0.72);
  finShape.lineTo(-1.88, 0.44);
  finShape.lineTo(-1.88, 0.74);
  finShape.lineTo(-1.05, 0.90);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, { depth: 0.045, bevelEnabled: false });
  finGeo.translate(0, 0, -0.0225);
  const sharkFin = track(new THREE.Mesh(finGeo, whiteBody));
  roll.add(sharkFin);

  // Airbox roll hoop + red intake cowl + T-cam
  const airboxBody = track(new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.36, 14), carbon));
  airboxBody.rotation.z = Math.PI / 2;
  airboxBody.position.set(0.05, 0.84, 0);
  roll.add(airboxBody);

  const airboxMouth = track(new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.15, 0.08, 12), accentMat));
  airboxMouth.rotation.z = Math.PI / 2;
  airboxMouth.position.set(0.24, 0.84, 0);
  roll.add(airboxMouth);

  const tCamBar = track(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.035, 0.38), carbon));
  tCamBar.position.set(-0.08, 1.07, 0);
  roll.add(tCamBar);
  const tCamPod = track(new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.09), carbon));
  tCamPod.position.set(-0.06, 1.03, 0);
  roll.add(tCamPod);

  // --- 5. Cockpit, Halo & Driver Helmet ---
  const cockpitWell = track(new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.14, 0.44), carbon));
  cockpitWell.position.set(0.76, 0.54, 0);
  roll.add(cockpitWell);

  const haloGeo = new THREE.TorusGeometry(0.33, 0.042, 10, 24, Math.PI);
  const halo = track(new THREE.Mesh(haloGeo, whiteBody));
  halo.rotation.z = -Math.PI / 2;
  halo.rotation.x = Math.PI / 2;
  halo.position.set(0.74, 0.71, 0);
  roll.add(halo);

  const haloPillar = track(new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.04, 0.2, 8), whiteBody));
  haloPillar.position.set(1.07, 0.62, 0);
  haloPillar.rotation.z = 0.25;
  roll.add(haloPillar);

  const helmet = track(new THREE.Mesh(new THREE.SphereGeometry(0.155, 14, 12), whiteBody));
  helmet.scale.set(1.12, 0.96, 0.96);
  helmet.position.set(0.65, 0.66, 0);
  roll.add(helmet);

  const visor = track(new THREE.Mesh(new THREE.CylinderGeometry(0.158, 0.158, 0.09, 14, 1, true, -0.7, 1.4), visorMat));
  visor.rotation.z = Math.PI / 2;
  visor.position.set(0.68, 0.67, 0);
  roll.add(visor);

  // --- 6. Rear Wing, DRS Flap, Endplates & Beam Wing ---
  const rWingGroup = new THREE.Group();
  const mainPlane = track(new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.032, 1.18), accentMat));
  mainPlane.position.set(-1.82, 0.84, 0);
  mainPlane.rotation.z = 0.14;
  rWingGroup.add(mainPlane);

  const drsFlap = track(new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.028, 1.16), whiteBody));
  drsFlap.position.set(-1.98, 0.98, 0);
  drsFlap.rotation.z = 0.34;
  rWingGroup.add(drsFlap);

  const beamWing = track(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.03, 0.92), carbon));
  beamWing.position.set(-1.82, 0.56, 0);
  beamWing.rotation.z = 0.1;
  rWingGroup.add(beamWing);

  for (const side of [-1, 1]) {
    const endplate = track(new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.56, 0.03), carbon));
    endplate.position.set(-1.88, 0.78, side * 0.60);
    endplate.rotation.x = side * -0.06;
    rWingGroup.add(endplate);

    const epAccent = track(new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 0.036), accentMat));
    epAccent.position.set(-1.94, 0.88, side * 0.60);
    rWingGroup.add(epAccent);
  }

  // Swan-neck / dual rear pylons
  for (const z of [-0.14, 0.14]) {
    addStrut(rWingGroup, [-1.52, 0.48, z], [-1.84, 0.86, z], 0.028, carbon);
  }
  roll.add(rWingGroup);

  // --- 7. Rain Light & Diffuser ---
  const diffuser = track(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.84), carbon));
  diffuser.position.set(-1.86, 0.21, 0);
  diffuser.rotation.z = -0.22;
  roll.add(diffuser);

  const rainLightMat = new THREE.MeshStandardMaterial({
    color: 0xff1919,
    emissive: 0xff1919,
    emissiveIntensity: 0.15,
  });
  const rainLight = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.11, 0.12), rainLightMat);
  rainLight.position.set(-2.06, 0.34, 0);
  roll.add(rainLight);

  // --- 8. Wishbone Suspension Arms (Front & Rear) ---
  // The wheel hubs sit at the PHYSICS axle positions: front x = +1.65
  // (vehicle.cgToFrontAxle), rear x = -1.75 (vehicle.cgToRearAxle), half
  // track 0.82 (vehicle.trackWidth 1.62) - so what you see roll is where
  // the model actually grips.
  const suspSpecs = [
    // Front upper & lower (hub at [1.65, 0.34, 0.82])
    [[1.52, 0.35, 0.08], [1.65, 0.34, 0.82], 0.022],
    [[1.95, 0.30, 0.08], [1.65, 0.34, 0.82], 0.020],
    [[1.52, 0.18, 0.12], [1.65, 0.26, 0.82], 0.022],
    [[1.98, 0.17, 0.10], [1.65, 0.26, 0.82], 0.020],
    // Rear upper & lower (hub at [-1.75, 0.34, 0.82])
    [[-1.38, 0.40, 0.16], [-1.75, 0.36, 0.82], 0.024],
    [[-1.86, 0.36, 0.14], [-1.75, 0.36, 0.82], 0.022],
    [[-1.35, 0.20, 0.22], [-1.75, 0.26, 0.82], 0.024],
    [[-1.92, 0.18, 0.18], [-1.75, 0.26, 0.82], 0.022],
  ];
  for (const [p1, p2, r] of suspSpecs) {
    addStrut(roll, p1, p2, r, carbon);
    addStrut(roll, [p1[0], p1[1], -p1[2]], [p2[0], p2[1], -p2[2]], r, carbon);
  }

  // --- 9. Wheels (Pirelli Sidewalls, Rims, Brake Discs, Wheel Covers) ---
  // A wheel is a disc whose PLANE contains forward (+X) and up (+Y): its
  // axle runs along local Z (the car's left-right). CylinderGeometry's axis
  // is +Y, so each wheel part is rotated about X by 90 deg to bring the
  // axle onto Z (rotateZ would leave the axle pointing along the nose -
  // coins facing forward, the original mis-placement).
  // Wheel centres sit at the physics axle x (a = +1.65 front, b = -1.75
  // rear) and half track 0.82, at hub height WHEEL_R so the tire touches
  // the ground (the car group origin is the ground plane under the CG).
  const wheels = [];
  const layout = [
    { x: 1.65, z: 0.82, w: 0.34, front: true },
    { x: 1.65, z: -0.82, w: 0.34, front: true },
    { x: -1.75, z: 0.82, w: 0.42, front: false },
    { x: -1.75, z: -0.82, w: 0.42, front: false },
  ];

  for (const w of layout) {
    const yawG = new THREE.Group();
    yawG.position.set(w.x, WHEEL_R, w.z);
    const spinG = new THREE.Group();

    const treadGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, w.w * 0.78, 24, 1, true);
    treadGeo.rotateX(Math.PI / 2);
    const tread = track(new THREE.Mesh(treadGeo, tireMat));

    const sideGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, w.w, 24);
    sideGeo.rotateX(Math.PI / 2);
    const tireSide = track(new THREE.Mesh(sideGeo, sidewallMat));

    const coverGeo = new THREE.CylinderGeometry(0.23, 0.23, w.w + 0.02, 18);
    coverGeo.rotateX(Math.PI / 2);
    const wheelCover = new THREE.Mesh(coverGeo, rimMat);

    const discMat = new THREE.MeshStandardMaterial({
      color: 0x2b2f36,
      roughness: 0.4,
      emissive: 0xff5e00,
      emissiveIntensity: 0,
    });
    const discGeo = new THREE.CylinderGeometry(0.19, 0.19, w.w + 0.05, 14);
    discGeo.rotateX(Math.PI / 2);
    const disc = new THREE.Mesh(discGeo, discMat);

    spinG.add(tread, tireSide, wheelCover, disc);
    yawG.add(spinG);
    group.add(yawG);
    wheels.push({ yawG, spinG, disc, front: w.front });
  }

  return {
    group,
    roll,
    rainLight,
    wheels,
    textures: [liveryTex, sidewallTex],
    spin: 0,
    bounce: 0,
    bounceV: 0,
  };
}

/**
 * Animate one car from its (interpolated) driving state.
 * @param {object} parts   from buildCar()
 * @param {object} st      { vx, steer, tel, onGround, lastImpact,
 *                           crashT/crashDur, wobT/wobDur/wobAmp/wobPhase }
 * @param {number} dt      frame delta [s]
 */
export function updateVisual(parts, st, dt) {
  const tel = st.tel || {};
  // wheel spin from forward speed; reverse spins backwards. The wheel axle
  // is local Z, and a wheel rolling forward (+X) rotates clockwise seen
  // from its +Z (left) side, which is the NEGATIVE direction about +Z.
  parts.spin += (st.vx / WHEEL_R) * dt;
  // steering on the front wheels (physics yaw is CCW-positive -> three.js -)
  const steerA = -(st.steer || 0);
  for (const w of parts.wheels) {
    w.spinG.rotation.z = -parts.spin;
    if (w.front) w.yawG.rotation.y = steerA;
    if (w.disc) w.disc.material.emissiveIntensity = st.brakeGlow ? 1.4 : 0;
  }
  // Chassis lean. ROLL = rotation about the forward axis (X), driven by the
  // lateral g (the body leans away from the corner). PITCH = rotation about
  // the lateral axis (Z): braking dips the nose, power lifts it.
  const ay = Math.max(-3.5, Math.min(3.5, (tel.ay || 0) / 9.81));
  const ax = Math.max(-4, Math.min(4, (tel.axSmooth ?? tel.ax ?? 0) / 9.81));
  let roll = -ay * 0.022;
  let pitch = ax * 0.012;
  // Wall-skim balance loss: decaying roll/pitch flutter on top of the lean.
  if (st.wobT > 0) {
    const decay = st.wobT / (st.wobDur || 1);
    const w = (st.wobAmp || 0) * decay * decay;
    roll += w * Math.sin(st.wobPhase || 0) * 0.16;
    pitch += w * Math.sin((st.wobPhase || 0) * 0.61 + 0.7) * 0.05;
  }
  // Crash tumble: a full nose-over-tail forward flip through the crash.
  // The hop itself is physical (vyUp impulse); here only the rotation runs,
  // completing just after the kart lands so it settles on its wheels.
  if (st.crashT > 0) {
    const p = 1 - st.crashT / (st.crashDur || 1); // 0 -> 1 over the crash
    const flip = Math.min(1, p / 0.58);            // flip done by ~58%
    pitch -= Math.PI * 2 * flip;
    roll += Math.sin(p * Math.PI * 2) * 0.1;       // a little chaotic roll
  }
  // airborne: the nose rises with vertical velocity
  if (st.onGround === false) {
    pitch += Math.max(-0.2, Math.min(0.35, (st.vyUp || 0) * 0.03));
  }
  parts.roll.rotation.x = roll;
  parts.roll.rotation.z = pitch;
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
}

/** Dispose a car's per-instance GPU resources. */
export function disposeCar(parts) {
  parts.wheels.forEach((w) => {
    w.disc.material.dispose();
  });
  parts.roll.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose?.();
      if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose());
      else o.material?.dispose?.();
    }
  });
  parts.textures?.forEach((t) => t.dispose());
}
