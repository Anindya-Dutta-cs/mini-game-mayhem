// Mini-game registry: the wheel data source and the active-game lookup.
// Every entry here has a matching class in server/mini-games/<id>.js that
// implements the BaseGame interface, so the wheel always draws a real game.
import { SumoArena } from './sumo-arena.js';
import { FloorIsLava } from './floor-is-lava.js';
import { BombTag } from './bomb-tag.js';
import { CoinRush } from './coin-rush.js';
import { MazeDash } from './maze-dash.js';
import { SnowballSplat } from './snowball-splat.js';
import { GrandPrix } from './grand-prix.js';
import { FreeRoam } from './base-game.js';

export const GAMES = [
  { id: 'sumo-arena',     name: 'Sumo Arena',     color: '#ff6b6b', weight: 2, tagline: 'Ram rivals off the platform — F / click to push' },
  { id: 'floor-is-lava',  name: 'Floor is Lava',  color: '#ff922b', weight: 2, tagline: 'Survive 3 floods of an 8x8 grid — 80% of the tiles turn to lava' },
  { id: 'bomb-tag',       name: 'Bomb Tag',       color: '#fa5252', weight: 2, tagline: '3 rounds — hug to pass the bomb; the holder is blown up when it explodes' },
  { id: 'coin-rush',      name: 'Coin Rush',      color: '#ffd43b', weight: 3, tagline: 'Grab coins against the clock — gold coins count triple' },
  { id: 'maze-dash',      name: 'Maze Dash',      color: '#9775fa', weight: 2, tagline: 'Race through the maze to the finish beacon' },
  { id: 'snowball-splat', name: 'Snowball Splat', color: '#38d9a9', weight: 2, tagline: 'Aim with the mouse! Three hits and you are frozen' },
];

const ACTIVE_GAMES = {
  'sumo-arena': SumoArena,
  'floor-is-lava': FloorIsLava,
  'bomb-tag': BombTag,
  'coin-rush': CoinRush,
  'maze-dash': MazeDash,
  'snowball-splat': SnowballSplat,
  'grand-prix': GrandPrix, // launched via the host's "Start Racing" button
};

// Grand Prix definition. Deliberately NOT in GAMES (the wheel keeps its
// original party lineup); the host starts races with race:start instead.
// Add this object to GAMES if you want the wheel to draw races too.
export const RACE_GAME_DEF = {
  id: 'grand-prix',
  name: 'Grand Prix',
  color: '#ff922b',
  tagline: '5 laps of Formula-style racing — drifting, walls and hairpin courage',
};

export function gameClass(id) {
  return ACTIVE_GAMES[id] || FreeRoam;
}

export function gameDef(id) {
  if (id === 'grand-prix') return RACE_GAME_DEF;
  return GAMES.find((g) => g.id === id) || { id: 'free-roam', name: 'Free Roam', color: '#9aa3c7', tagline: 'Just hang out' };
}

// Pick a game for the wheel, preferring games not already in the playlist.
export function pickFromRemaining(playlist) {
  const used = new Set(playlist.map((g) => g.id));
  // Test/demo hook (same spirit as MGM_TIME_SCALE): force the wheel to draw
  // this game id, so integration tests can reach a deterministic game.
  if (process.env.MGM_FORCE_GAME && !used.has(process.env.MGM_FORCE_GAME)) {
    const forced = GAMES.find((g) => g.id === process.env.MGM_FORCE_GAME);
    if (forced) return forced;
  }
  const pool = GAMES.filter((g) => !used.has(g.id));
  const list = pool.length ? pool : GAMES;
  const total = list.reduce((sum, g) => sum + (g.weight || 1), 0);
  let roll = Math.random() * total;
  for (const game of list) {
    roll -= game.weight || 1;
    if (roll <= 0) return game;
  }
  return list[list.length - 1];
}
