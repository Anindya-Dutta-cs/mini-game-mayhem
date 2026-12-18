// Mini-game registry: the wheel data source and the active-game lookup.
// Every entry here has a matching class in server/mini-games/<id>.js that
// implements the BaseGame interface, so the wheel always draws a real game.
import { SumoArena } from './sumo-arena.js';
import { FloorIsLava } from './floor-is-lava.js';
import { BombTag } from './bomb-tag.js';
import { CoinRush } from './coin-rush.js';
import { LaserGrid } from './laser-grid.js';
import { ColorCrash } from './color-crash.js';
import { MazeDash } from './maze-dash.js';
import { SnowballSplat } from './snowball-splat.js';
import { FreeRoam } from './base-game.js';

export const GAMES = [
  { id: 'sumo-arena',     name: '相扑擂台',   color: '#ff6b6b', weight: 2, tagline: '把对手撞下擂台，点击冲刺助你一臂之力' },
  { id: 'floor-is-lava',  name: '岩浆地板',   color: '#ff922b', weight: 2, tagline: '地面板块会随机变成岩浆，活到最后' },
  { id: 'bomb-tag',       name: '炸弹传递',   color: '#fa5252', weight: 2, tagline: '贴住队友把炸弹传出去，别留到最后' },
  { id: 'coin-rush',      name: '金币争夺',   color: '#ffd43b', weight: 3, tagline: '限时抢金币，金色金币一颗顶三颗' },
  { id: 'laser-grid',     name: '激光网格',   color: '#4dabf7', weight: 2, tagline: '躲开越扫越快的激光墙' },
  { id: 'color-crash',    name: '颜色对对碰', color: '#51cf66', weight: 2, tagline: '只有安全颜色的板块可以站' },
  { id: 'maze-dash',      name: '迷宫冲刺',   color: '#9775fa', weight: 2, tagline: '穿越迷宫，第一个冲向终点光柱' },
  { id: 'snowball-splat', name: '雪球大作战', color: '#38d9a9', weight: 2, tagline: '鼠标瞄准！被击中 3 次会被冻结' },
];

const ACTIVE_GAMES = {
  'sumo-arena': SumoArena,
  'floor-is-lava': FloorIsLava,
  'bomb-tag': BombTag,
  'coin-rush': CoinRush,
  'laser-grid': LaserGrid,
  'color-crash': ColorCrash,
  'maze-dash': MazeDash,
  'snowball-splat': SnowballSplat,
};

export function gameClass(id) {
  return ACTIVE_GAMES[id] || FreeRoam;
}

export function gameDef(id) {
  return GAMES.find((g) => g.id === id) || { id: 'free-roam', name: '自由漫游', color: '#9aa3c7', tagline: '随便逛逛' };
}

// Pick a game for the wheel, preferring games not already in the playlist.
export function pickFromRemaining(playlist) {
  const used = new Set(playlist.map((g) => g.id));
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
