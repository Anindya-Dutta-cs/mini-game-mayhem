// ShopAssets: lazy, cached loader for the shop item GLBs.
//   - one GLTFLoader with MeshoptDecoder set (the compressed catalog files
//     use EXT_meshopt_compression + WebP textures)
//   - one shared template per item id; instances are plain .clone()s of the
//     template root (static meshes: no skeleton, so a shallow clone shares
//     geometry+textures while every instance keeps its own transform)
//   - the catalog itself is a static JSON served next to the models: the
//     client's copy of the truth for RENDERING - prices/rules still live
//     server-side and are re-checked on every buy/equip.
//
// NORMALISATION: item GLBs come from Sketchfab rigs with arbitrary internal
// transforms (baked -90deg axis rotations, per-node centimetre scales), so
// the gltf.scene root says nothing about where the mesh actually sits — the
// raw "fit" offsets of early catalog drafts landed hats inside the head and
// jeans at the crotch. Every template is therefore re-anchored inside a
// wrapper Group whose origin sits at the BOTTOM-CENTRE of the item's real
// bounding box, and its size is returned alongside: wear code can then
// place that origin with simple "brim / hem" semantics no matter how the
// source file was authored.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

// id -> Promise<{ scene, size, item }> resolved template, its unscaled
// bounding-box size and its catalog entry.
const templates = new Map();

// Material rescue. A few Sketchfab sources ship geometry WITHOUT any
// texture (or with a broken alpha-0 baseColorFactor) — those items would
// otherwise load fine and then render completely invisible (opacity 0) or
// as a near-black blob on the dark scene. Rules, applied only where they
// cannot hurt genuinely sheer garments (map-less materials, or alpha-0):
//   - nothing wearable is ever fully invisible: alpha < 0.05 -> opacity 1
//   - a textureless material is a solid colour, never see-through
//   - a textureless near-black colour gets brightened so the item stays
//     visible against the dark preview background
function rescueMaterial(mesh, item) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (!m || !m.isMaterial) continue;
    if (m.opacity < 0.05) {
      m.opacity = 1;
      m.transparent = false;
      m.depthWrite = true;
    }
    if (!m.map) {
      // No texture: solid colour garment. Keep the authored hue but make
      // sure it is actually visible (never near-black on a dark scene).
      m.transparent = false;
      m.opacity = 1;
      const c = m.color;
      if (c) {
        const lum = (c.r + c.g + c.b) / 3;
        if (lum > 1e-4 && lum < 0.16) c.multiplyScalar(0.2 / lum);
        else if (lum <= 1e-4) c.setHex(0xb0895a); // straw-ish fallback
      }
    }
  }
  void item; // reserved: per-item overrides if ever needed
}

// The full catalog (items with client-side extras like `fit`).
let catalogPromise = null;

export function loadCatalog() {
  if (!catalogPromise) {
    catalogPromise = fetch('assets/shop/catalog.json')
      .then((r) => {
        if (!r.ok) throw new Error(`catalog HTTP ${r.status}`);
        return r.json();
      })
      .catch((err) => {
        catalogPromise = null; // a failed fetch must not poison later tries
        throw err;
      });
  }
  return catalogPromise;
}

export function catalogItemById(id) {
  return loadCatalog().then((c) => (c.items || []).find((it) => it.id === id) || null);
}

// Load (once) and return the cloneable template for a catalog item.
export function loadItem(item) {
  if (!item || !item.file) return Promise.reject(new Error('no item file'));
  let p = templates.get(item.id);
  if (p) return p;
  p = new Promise((resolve, reject) => {
    loader.load(
      item.file,
      (gltf) => {
        const scene = gltf.scene;
        scene.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true;
            rescueMaterial(o, item);
          }
        });
        scene.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(scene);
        if (box.isEmpty()) {
          reject(new Error(`item "${item.file}" has no geometry`));
          return;
        }
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        // Re-anchor to the wrapper: origin = bottom-centre of the item.
        // Deltas, not absolutes: the gltf root may carry its own transform.
        scene.position.x += -center.x;
        scene.position.y += -box.min.y;
        scene.position.z += -center.z;
        const wrapper = new THREE.Group();
        wrapper.name = 'ShopItemRoot';
        wrapper.add(scene);
        resolve({ scene: wrapper, size, item });
      },
      undefined,
      (err) => reject(new Error(`item "${item.file}" failed to load`))
    );
  });
  templates.set(item.id, p);
  p.catch(() => templates.delete(item.id));
  return p;
}

// Instance for a worn item: transform-ready clone of the template, plus
// the template's unscaled size (mount code multiplies it by the catalog
// scale to know the worn item's real height for anchoring).
export function makeItemInstance(item) {
  return loadItem(item).then(({ scene, size }) => ({
    instance: scene.clone(true),
    size,
  }));
}
