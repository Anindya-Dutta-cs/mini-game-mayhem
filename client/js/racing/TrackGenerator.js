// =============================================================================
// TrackGenerator - turns a TrackMath circuit into Three.js geometry.
//
// Everything is procedural: asphalt ribbon (with the centreline elevation),
// rumble strips on the corners, barriers, launch-ramp wedges, glowing boost
// pads, checkpoint gates, the start gantry + finish line and trackside
// decoration. Repeated pieces are InstancedMeshes; materials and geometries
// are created once and shared. The whole circuit is added to scene.envGroup
// so the generic environment teardown disposes it.
//
// Client-only module (imports THREE).
// =============================================================================
import * as THREE from 'three';

export function buildTrack(scene, track) {
  const g = new THREE.Group();
  const def = track.def;
  const N = track.samples.length;
  const half = def.width / 2;
  const kerbW = def.kerbWidth || 1.7;

  /* ---- grass world ---- */
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1500, 1500),
    new THREE.MeshStandardMaterial({ color: 0x5f9e4c, roughness: 1 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.06;
  ground.receiveShadow = true;
  g.add(ground);

  // +1 where the corner turns toward the normal (left of travel), -1 otherwise
  const turn = track.samples.map((sm, i) => {
    const p = track.samples[(i - 3 + N) % N];
    const q = track.samples[(i + 3) % N];
    return Math.sign((q.tx - p.tx) * sm.nx + (q.tz - p.tz) * sm.nz) || 1;
  });

  // point at a signed lateral offset; never crosses the centre of a tight corner
  const at = (i, lat, y) => {
    const sm = track.samples[i % N];
    let d = Math.abs(lat);
    if (Math.sign(lat) === turn[i % N]) d = Math.min(d, Math.max(2.2, 1 / Math.max(sm.curv, 1e-6) - 0.5));
    d *= Math.sign(lat);
    return [sm.x + sm.nx * d, y, sm.z + sm.nz * d];
  };

  /* ---- asphalt ribbon ---- */
  // Inner-edge width clamps on tight apexes so the ribbon never folds over
  // itself through a hairpin (the road narrows slightly, like a real one).
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let i = 0; i <= N; i++) {
    const y = track.samples[i % N].y;
    positions.push(...at(i, half, y), ...at(i, -half, y));
    const v = (i * track.sStep) / 8;
    uvs.push(0, v, 1, v);
  }
  for (let i = 0; i < N; i++) {
    const a = i * 2;
    indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); // faces up
  }
  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  roadGeo.setIndex(indices);
  roadGeo.computeVertexNormals();
  const road = new THREE.Mesh(roadGeo, asphaltMaterial());
  road.receiveShadow = true;
  g.add(road);

  const B = def.barrierLateral;
  for (const side of [-1, 1]) {
    // white edge line
    g.add(ribbon(N, (i) => [at(i, side * (half - 0.35), track.samples[i % N].y + 0.02), at(i, side * half, track.samples[i % N].y + 0.02)], () => 0xf1f3f5));
    // grass verge at road height, so the road no longer floats
    g.add(ribbon(N, (i) => [at(i, side * half, track.samples[i % N].y - 0.03), at(i, side * (B + 0.5), track.samples[i % N].y - 0.03)], () => 0x6aaa55));
    // embankment sloping down to the ground
    g.add(ribbon(N, (i) => {
      const y = Math.max(0, track.samples[i % N].y);
      return [at(i, side * (B + 0.5), y - 0.03), at(i, side * (B + 0.5 + Math.min(8, y * 1.5 + 0.1)), -0.06)];
    }, () => 0x4f8a40));
    // red and white kerbs, both sides of every corner
    g.add(ribbon(N, (i) => [at(i, side * half, track.samples[i % N].y + 0.03), at(i, side * (half + kerbW), track.samples[i % N].y + 0.03)],
      (i) => (Math.floor(i / 3) % 2 ? 0xe03131 : 0xf1f3f5),
      (i) => track.samples[i].curv > 0.014));
    g.add(barrier(track, side, B));
  }

  /* ---- ramps ---- */
  for (const r of def.ramps || []) g.add(buildRamp(track, r));

  /* ---- boost pads ---- */
  const boostPads = [];
  for (const b of def.boosts || []) {
    const pad = buildBoostPad(track, b);
    boostPads.push(pad);
    g.add(pad);
  }

  /* ---- checkpoints + finish ---- */
  const cps = track.checkpointList();
  const gateMat = new THREE.MeshStandardMaterial({ color: 0x22b8cf, roughness: 0.6, emissive: 0x0b4650, emissiveIntensity: 0.4 });
  const pillarGeo = new THREE.CylinderGeometry(0.22, 0.28, 3.1, 10);
  cps.forEach((s, k) => {
    const f = track.sampleAt(track.toAbsS(s));
    for (const side of [-1, 1]) {
      const p = new THREE.Mesh(pillarGeo, gateMat);
      p.position.set(f.x + f.nx * (half + 1.6) * side, f.y + 1.55, f.z + f.nz * (half + 1.6) * side);
      p.castShadow = true;
      g.add(p);
    }
  });
  // finish line: checkered strip across the road
  {
    const f = track.sampleAt(track.toAbsS(0.001));
    const strip = new THREE.Mesh(
      new THREE.PlaneGeometry(def.width, 3),
      new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.85 })
    );
    strip.rotation.x = -Math.PI / 2;
    strip.rotation.z = -Math.atan2(f.tz, f.tx);
    strip.position.set(f.x, f.y + 0.03, f.z);
    g.add(strip);
    // start gantry
    const gantry = new THREE.Group();
    const towerGeo = new THREE.BoxGeometry(0.8, 7.4, 0.8);
    const beamGeo = new THREE.BoxGeometry(def.width + 6, 1.5, 1.1);
    const structMat = new THREE.MeshStandardMaterial({ color: 0x364fc7, roughness: 0.5 });
    const t1 = new THREE.Mesh(towerGeo, structMat);
    t1.position.set(f.x + f.nx * (half + 3), f.y + 3.7, f.z + f.nz * (half + 3));
    const t2 = new THREE.Mesh(towerGeo, structMat);
    t2.position.set(f.x - f.nx * (half + 3), f.y + 3.7, f.z - f.nz * (half + 3));
    const beam = new THREE.Mesh(beamGeo, structMat);
    const yaw = -Math.atan2(f.tz, f.tx);
    beam.position.set(f.x, f.y + 7.1, f.z);
    beam.rotation.y = yaw;
    gantry.add(t1, t2, beam);
    // banner
    const banner = new THREE.Mesh(
      new THREE.PlaneGeometry(def.width + 4, 1.3),
      new THREE.MeshBasicMaterial({ map: textTexture('START'), transparent: true })
    );
    banner.position.set(f.x, f.y + 7.1, f.z);
    banner.rotation.y = yaw + Math.PI / 2;
    gantry.add(banner);
    gantry.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    g.add(gantry);
  }

  /* ---- decoration: trees, stands, tire stacks ---- */
  g.add(decor(track, def));

  scene.envGroup.add(g);
  return { group: g, boostPads };
}

/* ------------------------------------------------------------------ pieces */

let _asphalt = null;
function asphaltMaterial() {
  if (_asphalt) return _asphalt;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#3a3f47';
  ctx.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 260; i++) {
    const v = 45 + Math.random() * 28;
    ctx.fillStyle = `rgb(${v},${v},${v + 3})`;
    ctx.fillRect(Math.random() * 64, Math.random() * 64, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  _asphalt = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.94 });
  return _asphalt;
}

/** Flat strip between two edges. edges(i) -> [p0, p1]; colour is per segment. */
function ribbon(N, edges, color, keep = () => true) {
  const pos = [];
  const col = [];
  const c = new THREE.Color();
  for (let i = 0; i < N; i++) {
    if (!keep(i)) continue;
    const [a, b] = edges(i);
    const [d, e] = edges(i + 1);
    pos.push(...a, ...b, ...d, ...b, ...e, ...d);
    c.set(color(i));
    for (let k = 0; k < 6; k++) col.push(c.r, c.g, c.b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide }));
  mesh.receiveShadow = true;
  return mesh;
}

/** One continuous wall, with the self-crossing loops on tight corners removed. */
function barrier(track, side, B) {
  const clear = (B - 0.25) ** 2;
  const pts = [];
  for (const sm of track.samples) {
    const x = sm.x + sm.nx * B * side;
    const z = sm.z + sm.nz * B * side;
    if (track.samples.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < clear)) continue;
    pts.push({ x, y: sm.y, z });
  }
  const M = pts.length;
  const p = (i, h) => [pts[i % M].x, pts[i % M].y + h, pts[i % M].z];
  return ribbon(M, (i) => [p(i, 0), p(i, 0.9)], (i) => (Math.floor(i / 6) % 2 ? 0x364fc7 : 0xdae0e6));
}

function buildRamp(track, r) {
  const L = track.length;
  const s0 = r.s * L;
  const rise = r.len * 0.72;
  const half = r.halfWidth || 4;
  // Sample the rising face from the shared height profile.
  const steps = 10;
  const profile = [];
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * rise;
    profile.push(track.rampHeight(s0 + u, r.lat || 0));
  }
  const wedge = new THREE.Group();
  const geo = new THREE.BufferGeometry();
  const verts = [];
  const idx = [];
  for (let i = 0; i <= steps; i++) {
    const f = track.sampleAt(track.toAbsS(s0 + (i / steps) * rise));
    const x0 = f.x + f.nx * ((r.lat || 0) - half);
    const z0 = f.z + f.nz * ((r.lat || 0) - half);
    const x1 = f.x + f.nx * ((r.lat || 0) + half);
    const z1 = f.z + f.nz * ((r.lat || 0) + half);
    verts.push(x0, f.y + profile[i], z0, x1, f.y + profile[i], z1);
  }
  for (let i = 0; i < steps; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const face = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xffa94d, roughness: 0.75 }));
  face.receiveShadow = true;
  face.castShadow = true;
  wedge.add(face);
  // side walls
  for (const side of [-1, 1]) {
    const w = [];
    const wi = [];
    for (let i = 0; i <= steps; i++) {
      const f = track.sampleAt(track.toAbsS(s0 + (i / steps) * rise));
      const x = f.x + f.nx * ((r.lat || 0) + side * half);
      const z = f.z + f.nz * ((r.lat || 0) + side * half);
      w.push(x, f.y, z, x, f.y + profile[i], z);
    }
    for (let i = 0; i < steps; i++) {
      const a = i * 2;
      wi.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(w, 3));
    sg.setIndex(wi);
    sg.computeVertexNormals();
    const m = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: 0xe8590c, roughness: 0.8, side: THREE.DoubleSide }));
    wedge.add(m);
  }
  return wedge;
}

function buildBoostPad(track, b) {
  const L = track.length;
  const s0 = b.s * L;
  const tex = boostTexture();
  const geo = new THREE.PlaneGeometry(b.halfWidth * 2, b.len);
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.95 });
  const mesh = new THREE.Mesh(geo, mat);
  const f0 = track.sampleAt(track.toAbsS(s0 + b.len / 2));
  mesh.rotation.x = -Math.PI / 2;
  mesh.rotation.z = -Math.atan2(f0.tz, f0.tx);
  mesh.position.set(f0.x + (f0.nx || 0) * (b.lat || 0), f0.y + 0.035, f0.z + (f0.nz || 0) * (b.lat || 0));
  mesh.userData.pulse = Math.random() * Math.PI * 2;
  return mesh;
}

let _boostTex = null;
function boostTexture() {
  if (_boostTex) return _boostTex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0)';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#22d3ee';
  for (let k = 0; k < 3; k++) {
    const y = 18 + k * 40;
    ctx.beginPath();
    ctx.moveTo(20, y + 18);
    ctx.lineTo(64, y);
    ctx.lineTo(108, y + 18);
    ctx.lineTo(64, y + 32);
    ctx.closePath();
    ctx.fill();
  }
  _boostTex = new THREE.CanvasTexture(c);
  return _boostTex;
}

let _checker = null;
function checkerTexture() {
  if (_checker) return _checker;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 32;
  const ctx = c.getContext('2d');
  const cell = 8;
  for (let y = 0; y < 32 / cell; y++) {
    for (let x = 0; x < 64 / cell; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#111318' : '#f1f3f5';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  _checker = new THREE.CanvasTexture(c);
  return _checker;
}

let _textCache = new Map();
function textTexture(text) {
  if (_textCache.has(text)) return _textCache.get(text);
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#1824d9';
  ctx.fillRect(0, 0, 256, 64);
  ctx.font = '700 34px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  _textCache.set(text, tex);
  return tex;
}

function decor(track, def) {
  const g = new THREE.Group();
  const rnd = mulberry(42);
  const half = def.width / 2;
  // trees beyond the barriers
  const trees = def.decor?.trees ?? 60;
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.26, 1, 6);
  const leafGeo = new THREE.ConeGeometry(0.95, 2.1, 7);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a5a33, roughness: 1 });
  const leafMat = new THREE.MeshStandardMaterial({ color: 0x2f9e44, roughness: 1, flatShading: true });
  const count = Math.max(1, trees);
  const inst = new THREE.InstancedMesh(leafGeo, leafMat, count);
  const instTrunk = new THREE.InstancedMesh(trunkGeo, trunkMat, count);
  const m = new THREE.Matrix4();
  let placed = 0;
  let guard = 0;
  while (placed < count && guard++ < count * 20) {
    const i = Math.floor(rnd() * track.samples.length);
    const sm = track.samples[i];
    const side = rnd() < 0.5 ? -1 : 1;
    const lat = (def.barrierLateral + 4 + rnd() * 26) * side;
    const x = sm.x + sm.nx * lat;
    const z = sm.z + sm.nz * lat;
    // reject spots that land near ANY part of the circuit, not just this sample
    const clear = def.barrierLateral + 2;
    if (track.samples.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < clear * clear)) continue;
    const y = 0; // trees stand on the ground, not at road height
    const s = 0.8 + rnd() * 0.9;
    m.makeScale(s, s, s);
    m.setPosition(x, y + 1.0 * s, z);
    inst.setMatrixAt(placed, m);
    m.makeScale(s, s, s);
    m.setPosition(x, y + 0.45 * s, z);
    instTrunk.setMatrixAt(placed, m);
    placed++;
  }
  inst.count = placed;
  instTrunk.count = placed;
  inst.castShadow = true;
  g.add(inst, instTrunk);

  // grandstands near fast corners
  const stands = def.decor?.stands ?? 3;
  const standMat = new THREE.MeshStandardMaterial({ color: 0x49546a, roughness: 0.9 });
  let built = 0;
  for (let i = 0; i < track.samples.length && built < stands; i += Math.floor(track.samples.length / stands)) {
    const sm = track.samples[i];
    const side = outside(track, i);
    const lat = (def.barrierLateral + 7) * side;
    const stand = new THREE.Group();
    const base = new THREE.Mesh(new THREE.BoxGeometry(16, 2.2, 6), standMat);
    const seats = new THREE.Mesh(
      new THREE.BoxGeometry(15, 0.6, 1.4),
      new THREE.MeshStandardMaterial({ color: 0x22b8cf, roughness: 1 })
    );
    seats.position.set(0, 1.4, 1.8);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(17, 0.4, 7), standMat);
    roof.position.y = 4.6;
    stand.add(base, seats, roof);
    if (sm.y > 0.2) {
      const plinth = new THREE.Mesh(new THREE.BoxGeometry(16, sm.y, 6), standMat);
      plinth.position.y = -1.1 - sm.y / 2;
      stand.add(plinth);
    }
    stand.position.set(sm.x + sm.nx * lat, sm.y + 1.1, sm.z + sm.nz * lat);
    stand.rotation.y = -Math.atan2(sm.tz, sm.tx);
    stand.traverse((o) => { if (o.isMesh) o.castShadow = true; });
    g.add(stand);
    built++;
  }

  // tire stacks on the outside of the tightest corners
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x212529, roughness: 1 });
  const tireGeo = new THREE.TorusGeometry(0.55, 0.24, 8, 14);
  let tireCount = 0;
  const tireSpots = [];
  for (let i = 0; i < track.samples.length; i += 6) {
    const sm = track.samples[i];
    if (sm.curv > 0.045 && i % 12 === 0) {
      tireSpots.push({ x: sm.x + sm.nx * (def.barrierLateral - 1) * outside(track, i), y: sm.y, z: sm.z + sm.nz * (def.barrierLateral - 1) * outside(track, i) });
    }
  }
  if (tireSpots.length) {
    const tires = new THREE.InstancedMesh(tireGeo, tireMat, tireSpots.length);
    tireSpots.forEach((sp, i) => {
      m.identity();
      m.makeRotationX(Math.PI / 2);
      m.setPosition(sp.x, sp.y + 0.3, sp.z);
      tires.setMatrixAt(i, m);
    });
    tireCount = tireSpots.length;
    tires.castShadow = true;
    g.add(tires);
  }
  void tireCount;
  return g;
}

/** Which normal direction (+1 / -1) points to the outside of the corner. */
function outside(track, i) {
  const N = track.samples.length;
  const sm = track.samples[i];
  const p = track.samples[(i - 3 + N) % N];
  const q = track.samples[(i + 3) % N];
  return -(Math.sign((q.tx - p.tx) * sm.nx + (q.tz - p.tz) * sm.nz) || 1);
}

function mulberry(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Animate track bits (boost pad pulse). Called every frame by RacingGame. */
export function animateTrack(parts, t) {
  if (!parts) return;
  for (const pad of parts.boostPads) {
    pad.material.opacity = 0.7 + 0.3 * Math.sin(t * 5 + pad.userData.pulse);
  }
}
