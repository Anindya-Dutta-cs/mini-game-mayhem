// =============================================================================
// TrackManager - instantiates and caches circuit math for a race.
// Shared-safe module (no THREE): used by the client racing game and tests.
// =============================================================================
import { getTrackDef, trackIds } from './TrackData.js';
import { TrackMath } from './TrackMath.js';
import { makeTrackAdapter } from './TrackAdapter.js';

const cache = new Map();

/** Returns { def, math, adapter } for a track id (falls back to the first). */
export function getTrack(id) {
  const def = getTrackDef(id);
  let t = cache.get(def.id);
  if (!t) {
    const math = new TrackMath(def);
    t = { def, math, adapter: makeTrackAdapter(math) };
    cache.set(def.id, t);
  }
  return t;
}

export { trackIds };
