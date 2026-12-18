// Client-side game visuals registry: one module per server mini-game id.
// Contract: build(scene, meta) once per round, apply(scene, g, dt) per frame.
import * as sumo from './sumo-arena.js';
import * as lava from './floor-is-lava.js';
import * as bomb from './bomb-tag.js';
import * as coins from './coin-rush.js';
import * as laser from './laser-grid.js';
import * as color from './color-crash.js';
import * as maze from './maze-dash.js';
import * as snow from './snowball-splat.js';

const VISUALS = {
  'sumo-arena': sumo,
  'floor-is-lava': lava,
  'bomb-tag': bomb,
  'coin-rush': coins,
  'laser-grid': laser,
  'color-crash': color,
  'maze-dash': maze,
  'snowball-splat': snow,
};

export function buildEnvironment(scene, envId, meta) {
  const v = VISUALS[envId];
  if (v && typeof v.build === 'function') v.build(scene, meta || {});
}

export function applyGameVisuals(scene, envId, g, dt) {
  const v = VISUALS[envId];
  if (v && g && typeof v.apply === 'function') v.apply(scene, g, dt);
}

export function clearEnvironment(scene) {
  while (scene.envGroup.children.length) {
    const c = scene.envGroup.children.pop();
    c.traverse((o) => {
      if (o.isMesh || o.isSprite) {
        if (o.geometry) o.geometry.dispose();
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m) {
            if (m.map) m.map.dispose();
            m.dispose();
          }
        }
      }
    });
  }
  // Let every module drop its pooled meshes.
  for (const v of Object.values(VISUALS)) {
    if (typeof v.reset === 'function') v.reset();
  }
}
