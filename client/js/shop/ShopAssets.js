// ShopAssets: lazy, cached loader for the shop item GLBs.
//   - one GLTFLoader with MeshoptDecoder set (the compressed catalog files
//     use EXT_meshopt_compression + WebP textures)
//   - one shared template per item id; instances are plain .clone()s of the
//     template root (static meshes: no skeleton, so a shallow clone shares
//     geometry+textures while every instance keeps its own transform)
//   - the catalog itself is a static JSON served next to the models: the
//     client's copy of the truth for RENDERING - prices/rules still live
//     server-side and are re-checked on every buy/equip.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);

// id -> Promise<{ scene, item }> resolved template + its catalog entry.
const templates = new Map();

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
          if (o.isMesh) o.castShadow = true;
        });
        resolve({ scene, item });
      },
      undefined,
      (err) => reject(new Error(`item "${item.file}" failed to load`))
    );
  });
  templates.set(item.id, p);
  p.catch(() => templates.delete(item.id));
  return p;
}

// Instance for a worn item: transform-ready clone of the template.
export function makeItemInstance(item) {
  return loadItem(item).then(({ scene }) => scene.clone(true));
}
