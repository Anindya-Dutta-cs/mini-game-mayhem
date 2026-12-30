// HUD: toasts, round header, countdown, live board, round-end and game-over modals.
import { PALETTE, escapeHtml } from './shared.js';
import { Sfx } from './sfx.js';

let timerInt = null;
let skewMs = 0;
let endsAt = 0;
let announceT = null;

function $(sel) {
  return document.querySelector(sel);
}

function fmt(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function showToast(text, kind = 'info') {
  const box = $('#toast-container');
  const el = document.createElement('div');
  el.className = 'toast' + (kind === 'error' ? ' error' : '');
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 2600);
  setTimeout(() => el.remove(), 3100);
}

export function setRound(info) {
  $('#hud').classList.remove('hidden');
  $('#hud-round-label').textContent = `Game ${info.roundIndex} / ${info.totalRounds}`;
  $('#hud-game-name').textContent = info.game.name;
  if (info.game.tagline) showAnnounce(`${info.game.name} · ${info.game.tagline}`);
  Sfx.roundEnd();
}

export function onBegin({ endsAt, serverNow }) {
  skewMs = serverNow - Date.now();
  startTimer(endsAt);
}

export function setGameTime(seconds) {
  // Server-driven resync (used when there is no authoritative timer yet).
  if (!timerInt) startTimer(Date.now() + seconds * 1000);
}

function startTimer(at) {
  endsAt = at;
  clearInterval(timerInt);
  const el = $('#hud-timer');
  const upd = () => {
    const rem = endsAt - (Date.now() + skewMs);
    el.textContent = fmt(rem);
    el.classList.toggle('low', rem < 10000);
  };
  upd();
  timerInt = setInterval(upd, 250);
}

export function showCountdown(t) {
  const el = $('#countdown-overlay');
  const num = $('#countdown-num');
  num.textContent = t;
  el.classList.remove('hidden');
  num.classList.remove('pop');
  void num.offsetWidth;
  num.classList.add('pop');
  Sfx.countdown(t === 1);
}

export function hideCountdown() {
  $('#countdown-overlay').classList.add('hidden');
}

// Brief-disconnect overlay: shown while auto-reconnecting, hidden once the
// session is restored (or the room is abandoned).
export function showReconnect() {
  $('#reconnect-overlay').classList.remove('hidden');
}

export function hideReconnect() {
  $('#reconnect-overlay').classList.add('hidden');
}

// list: snapshot players; shows the running total score with alive dimming.
export function updateBoard(list, meId) {
  const rows = [...list]
    .sort((a, b) => (b.sc ?? 0) - (a.sc ?? 0))
    .slice(0, 8);
  $('#hud-board').innerHTML = rows.map((p) => {
    const color = PALETTE[p.c] || '#ffffff';
    const dead = p.al === false || p.sp;
    const dc = p.dc === true; // seat held during a brief disconnect
    return `<div class="board-row${p.id === meId ? ' me' : ''}${dead ? ' dead' : ''}${dc ? ' dc' : ''}">
      <span class="dot" style="background:${color}"></span>
      <span class="bname">${escapeHtml(p.n)}</span>
      <b>${p.sc ?? 0}</b>
    </div>`;
  }).join('');
}

export function showAnnounce(text) {
  const el = $('#hud-announce');
  el.textContent = text;
  el.classList.remove('hidden', 'anim');
  void el.offsetWidth; // restart the animation
  el.classList.add('anim');
  clearTimeout(announceT);
  announceT = setTimeout(() => el.classList.add('hidden'), 2500);
}

export function showRoundEnd(data) {
  clearInterval(timerInt);
  $('#round-end-title').textContent = `Game ${data.roundIndex} over · ${data.game.name}`;
  $('#round-end-rows').innerHTML = data.results.map((p, i) => {
    const color = PALETTE[p.colorIndex] || '#ffffff';
    return `<div class="result-row">
      <span class="rank">${i + 1}</span>
      <span class="dot" style="background:${color}"></span>
      <span class="rname">${escapeHtml(p.name)}</span>
      <span class="delta">${escapeHtml(p.detail || '')} +${p.pts}</span>
      <b class="coin-gain" title="Coins earned this round"><span class="lb-coin"></span>+${p.coinsEarned ?? 0}</b>
      <b class="score">${p.totalScore}</b>
    </div>`;
  }).join('');
  $('#round-end-next').textContent = data.hasNext
    ? `Next up: ${data.nextGame ? data.nextGame.name : '...'}`
    : 'Final standings coming up...';
  $('#hud-round-end').classList.remove('hidden');
  Sfx.roundEnd();
}

export function showGameOver(data, onContinue) {
  clearInterval(timerInt);
  $('#game-over-rows').innerHTML = data.standings.map((p, i) => {
    const color = PALETTE[p.colorIndex] || '#ffffff';
    const medal = ['1st', '2nd', '3rd'][i] || `${i + 1}th`;
    return `<div class="result-row${i === 0 ? ' champion' : ''}">
      <span class="rank">${medal}</span>
      <span class="dot" style="background:${color}"></span>
      <span class="rname">${escapeHtml(p.name)}</span>
      <span class="final-coins" title="Coin wallet"><span class="lb-coin"></span>${p.coins ?? 0}</span>
      <b class="score">${p.score}</b>
    </div>`;
  }).join('');
  const btn = $('#btn-continue');
  btn.onclick = () => onContinue();
  $('#hud-game-over').classList.remove('hidden');
  Sfx.win();
}

export function hideOverlays() {
  ['#hud-round-end', '#hud-game-over', '#hud-announce'].forEach((s) => $(s).classList.add('hidden'));
  hideCountdown();
  clearInterval(timerInt);
}

export function hideHud() {
  hideOverlays();
  $('#hud').classList.add('hidden');
}
