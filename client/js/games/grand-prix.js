// Grand Prix: visual module adapter (registry contract: build/apply/reset).
// The heavy lifting lives in ../racing/RacingGame.js.
import { RacingGame } from '../racing/RacingGame.js';

let game = null;

export function build(scene, meta) {
  if (game) game.reset();
  game = new RacingGame(scene);
  game.build(meta);
}

export function apply(scene, g, dt) {
  if (game) game.apply(g, dt);
}

export function reset() {
  if (game) game.reset();
  game = null;
}

/** Hooks used by main.js for racing-specific socket events. */
export function raceBegin() {
  if (game) game.begin();
}

export function raceEvent(type, data) {
  if (game) game.raceEvent(type, data);
}

export function raceResults(results) {
  if (game) game.showResults(results);
}

/** F3: toggle the physics telemetry overlay. */
export function raceDebugToggle() {
  if (game && game.hud) game.hud.toggleDebug();
}
