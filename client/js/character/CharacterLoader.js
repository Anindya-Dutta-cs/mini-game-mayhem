// CharacterLoader: loads the custom GLB character exactly once per page,
// normalises it for the game world (height fit, grounded, shadow flags)
// and maps the embedded animation clips onto the roles the game needs
// (idle / run / walk / jump / push / dance / death).
//
// Clip names are never assumed - they are detected from the GLB itself.
// Mixamo exports commonly prefix clips with "Armature|" (e.g.
// "Armature|Idle"), so both the full and the post-"|" names are indexed.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Served by Express from client/ (see server/index.js static middleware).
export const CHARACTER_URL = 'assets/models/stick_man_for_mixamo.glb';

// World-space height the character is scaled to. The old capsule body was
// ~1.7 units tall, so 1.8 keeps the same visual footprint in the scenes,
// under name tags (y=2.25) and local-player markers (y=2.75).
export const CHARACTER_HEIGHT = 1.8;

let assetsPromise = null;

// Idempotent: every caller shares one GLTFLoader request.
export function loadCharacter(url = CHARACTER_URL) {
  if (assetsPromise) return assetsPromise;
  assetsPromise = new Promise((resolve, reject) => {
    new GLTFLoader().load(
      url,
      (gltf) => {
        try {
          resolve(prepareAssets(gltf));
        } catch (err) {
          reject(err);
        }
      },
      undefined,
      (err) => reject(new Error(`Could not load "${url}": ${err?.message || err}`))
    );
  });
  // A failed load must not poison later GameScene instances forever.
  assetsPromise.catch(() => { assetsPromise = null; });
  return assetsPromise;
}

function prepareAssets(gltf) {
  const source = gltf.scene;

  source.traverse((o) => {
    if (o.isMesh) o.castShadow = true;
  });

  const animationNames = (gltf.animations || []).map((c) => c.name);
  const clips = indexClips(gltf.animations || []);

  // The Mixamo "Jump" and "Push" clips travel forward through the hips
  // bone (root motion). Movement in this game is server-authoritative, so
  // that drift would make the mesh slide away from its networked position.
  // Neutralise the horizontal hips translation, keep the vertical bounce
  // (jump) / weight shift (push) - rebased onto the idle clip's root height,
  // because this export authors the Push clip with its hips ~137 raw units
  // (~1.5 world units) above every other clip, which would make the
  // character float in mid-air while pushing.
  const idleRootY = rootHeightY(clips.idle, source);
  const rootMotionNeutralised = {
    jump: clips.jump ? neutraliseRootDrift(clips.jump, source, idleRootY) : false,
    push: clips.push ? neutraliseRootDrift(clips.push, source, idleRootY) : false,
  };

  // Fit the model to the environment height, then sink it so its lowest
  // point sits exactly on y=0 (the ground plane every game stands on).
  // IMPORTANT: size by the skeleton, not by geometry bounds. A skinned
  // mesh renders at the scale of its BONE hierarchy (skinning follows the
  // bone world matrices), which in some exports - including this
  // Sketchfab/FBX one - differs from the mesh node's own transform chain.
  // Measuring via Box3.setFromObject would scale the character wrong by
  // that ratio, so the bones are measured directly, posed at the idle
  // clip's first frame (the pose every instance starts in).
  const box = measureSkeletonBox(source, clips.idle);
  const rawHeight = box.max.y - box.min.y;
  if (!(rawHeight > 0)) throw new Error('character model has no measurable bounds');
  source.scale.setScalar(CHARACTER_HEIGHT / rawHeight);
  source.updateMatrixWorld(true);
  const fittedBox = measureSkeletonBox(source, clips.idle);
  source.position.y -= fittedBox.min.y;

  return {
    source,                 // pre-scaled + grounded template; cloned per player
    clips,                  // { idle, run, walk, jump, push, dance, death } (null when absent)
    animationNames,         // every clip name found in the GLB, for reporting
    rootMotionNeutralised,   // which roles had their drift pinned / rebased
    height: CHARACTER_HEIGHT,
  };
}

const _boneV = new THREE.Vector3();

// World-space bounds of the skeleton, optionally posed at the idle clip's
// first frame. Falls back to geometry bounds for non-skinned models.
function measureSkeletonBox(source, idleClip) {
  let mixer = null;
  if (idleClip) {
    mixer = new THREE.AnimationMixer(source);
    mixer.clipAction(idleClip).play();
    mixer.update(0); // pose t=0 before any bones are measured
  }
  source.updateMatrixWorld(true);
  const box = new THREE.Box3();
  source.traverse((o) => {
    if (o.isBone) box.expandByPoint(o.getWorldPosition(_boneV));
  });
  if (mixer) {
    mixer.stopAllAction();
    mixer.uncacheRoot(source);
  }
  if (!box.isEmpty()) return box;
  return new THREE.Box3().setFromObject(source); // static mesh fallback
}

// Map embedded clip names to game roles. Absent roles stay null - nothing
// is invented, and the animation controller simply keeps the current state.
function indexClips(list) {
  const byName = new Map();
  for (const clip of list) {
    if (!clip) continue;
    const full = (clip.name || '').trim().toLowerCase();
    const short = full.split('|').pop().trim(); // "Armature|Idle" -> "idle"
    if (!byName.has(short)) byName.set(short, clip);
    if (!byName.has(full)) byName.set(full, clip);
  }
  const pick = (...names) => {
    for (const n of names) {
      const c = byName.get(n);
      if (c) return c;
    }
    return null;
  };
  return {
    idle: pick('idle'),
    run: pick('run', 'running', 'jog', 'jogging'),
    walk: pick('walk', 'walking'),
    jump: pick('jump', 'jumping'),
    push: pick('push', 'pushing', 'shove'),
    dance: pick('dance', 'dancing'),
    death: pick('death', 'die', 'dying'),
  };
}

// First-frame Y of the hips bone in the idle clip - the ground-level root
// height every other clip should be rebased onto. null when unavailable.
function rootHeightY(clip, source) {
  if (!clip) return null;
  const hips = hipsBone(source);
  if (!hips) return null;
  const track = clip.tracks.find((t) => t.name === `${hips}.position`);
  if (!track) return null;
  return track.values[1];
}

function hipsBone(source) {
  let hipsName = null;
  source.traverse((o) => {
    if (!hipsName && o.isBone && o.name.toLowerCase().includes('hips')) hipsName = o.name;
  });
  return hipsName;
}

// Rewrites the root (hips) position track of `clip` so the X/Z channels
// stay at their first-frame value (horizontal drift pinned) while Y keeps
// animating relative to the clip's first frame, anchored at `baseY` (the
// idle root height) when provided. Returns true when a track was found
// and rewritten.
function neutraliseRootDrift(clip, source, baseY = null) {
  const hipsName = hipsBone(source);
  if (!hipsName) return false;
  const track = clip.tracks.find((t) => t.name === `${hipsName}.position`);
  if (!track) return false;
  const v = track.values;
  const fx = v[0];
  const fy = v[1];
  const fz = v[2];
  for (let i = 0; i < track.times.length; i++) {
    v[i * 3 + 0] = fx; // X pinned
    v[i * 3 + 2] = fz; // Z pinned
    if (baseY != null) v[i * 3 + 1] = baseY + (v[i * 3 + 1] - fy); // Y rebased
  }
  return true;
}
