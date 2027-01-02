// App bootstrap: screen switching, hub lobby flow, round flow, socket wiring.
import { socket, emitAck } from './net.js';
import * as hud from './hud.js';
import * as wheel from './wheel.js';
import * as room from './room.js';
import { GameScene } from './scene.js';
import { Sfx } from './sfx.js';
import { escapeHtml } from './shared.js';
import { ShopUI } from './shop/ShopUI.js';
import { raceBegin, raceEvent, raceResults, raceDebugToggle } from './games/grand-prix.js';

const app = {
  lobby: null,
  scene: null,
  listTimer: null,
  env: 'hub',        // hub | <gameId>
  specAnnounced: false,
};

// Shop / customisation UI (button under the coins board + pop-up). Fed by
// lobby:state below; all purchases/equips go through the server handlers.
const shopUI = new ShopUI({ onToast: hud.showToast, getLobby: () => app.lobby });

const $ = (sel) => document.querySelector(sel);

const SCREENS = ['screen-menu', 'screen-browser', 'screen-game'];
function showScreen(id) {
  for (const s of SCREENS) $('#' + s).classList.toggle('active', s === id);
  if (id !== 'screen-browser') stopLobbyPolling();
}

/* ---------------- name gate ---------------- */

const inputName = $('#input-name');
const inputCode = $('#input-code');
const btnBrowse = $('#btn-browse');
const btnCodeJoin = $('#form-join button[type="submit"]');

const readName = () => inputName.value.trim();
const nameOk = () => readName().length > 0;

function refreshNameGate() {
  btnBrowse.disabled = !nameOk();
  btnCodeJoin.disabled = !nameOk() || inputCode.value.trim().length < 4;
}

inputName.addEventListener('input', () => {
  localStorage.setItem('mgm-name', readName());
  refreshNameGate();
});
inputCode.addEventListener('input', refreshNameGate);
inputName.value = localStorage.getItem('mgm-name') || '';
refreshNameGate();
inputName.addEventListener('keydown', (e) => { if (e.key === 'Enter' && nameOk()) btnBrowse.click(); });
btnBrowse.addEventListener('click', () => { Sfx.unlock(); Sfx.click(); });

/* ---------------- guest account ---------------- */

// The wallet lives on the SERVER under this ID (the Smash Karts pattern):
// one random token per browser, generated on first visit and kept in
// localStorage. Same browser -> same coins across tabs, relogs, renames
// and even server restarts; clearing this site's data starts a fresh
// account. The nickname above is just a display label - rename freely.
const DEVICE_KEY = 'mgm-device-id';
const deviceId = (() => {
  let id = null;
  try { id = localStorage.getItem(DEVICE_KEY); } catch { /* storage blocked */ }
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID()
      : `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    try { localStorage.setItem(DEVICE_KEY, id); } catch { /* private mode: no persistence */ }
  }
  return id;
})();

/* ---------------- menu ---------------- */

btnBrowse.addEventListener('click', () => {
  if (!nameOk()) return;
  showScreen('screen-browser');
  startLobbyPolling();
});

$('#form-join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = inputCode.value.trim().toUpperCase();
  if (!code) return;
  const res = await emitAck('lobby:join', { playerName: readName(), inviteCode: code, deviceId });
  if (!res.ok) return hud.showToast(res.error, 'error');
  enterRoom(res.lobby);
});

/* ---------------- lobby browser ---------------- */

async function refreshLobbies() {
  const res = await emitAck('lobby:list', {});
  const list = $('#lobby-list');
  if (!res.ok) {
    list.innerHTML = '<div class="empty">Could not load the lobby list.</div>';
    return;
  }
  if (!res.lobbies.length) {
    list.innerHTML = '<div class="empty">No public lobbies yet — be the first to create one!</div>';
    return;
  }
  list.innerHTML = '';
  for (const l of res.lobbies) {
    const row = document.createElement('div');
    row.className = 'lobby-row';
    const joinable = l.playerCount < l.maxPlayers;
    const info = document.createElement('div');
    info.className = 'lobby-info';
    const state = l.state === 'in-game' ? 'In game (spectatable)' : l.state === 'lottery' ? 'Picking games (spectatable)' : 'Gathering';
    info.innerHTML = `<strong>${escapeHtml(l.name)}</strong>
      <span>${l.playerCount}/${l.maxPlayers} players · ${state}</span>`;
    const btn = document.createElement('button');
    btn.className = 'btn small';
    btn.textContent = joinable ? (l.state === 'lobby' ? 'Join' : 'Spectate') : 'Full';
    btn.disabled = !joinable;
    btn.addEventListener('click', async () => {
      const r = await emitAck('lobby:join', { playerName: readName(), lobbyId: l.id, deviceId });
      if (!r.ok) return hud.showToast(r.error, 'error');
      enterRoom(r.lobby);
    });
    row.appendChild(info);
    row.appendChild(btn);
    list.appendChild(row);
  }
}

function startLobbyPolling() {
  refreshLobbies();
  app.listTimer = setInterval(refreshLobbies, 2500);
}
function stopLobbyPolling() {
  if (app.listTimer) {
    clearInterval(app.listTimer);
    app.listTimer = null;
  }
}

$('#btn-refresh').addEventListener('click', refreshLobbies);
$('#btn-back-menu').addEventListener('click', () => showScreen('screen-menu'));

$('#btn-create').addEventListener('click', async () => {
  if (!nameOk()) return hud.showToast('Please enter a nickname first.', 'error');
  const res = await emitAck('lobby:create', {
    playerName: readName(),
    lobbyName: $('#input-lobby-name').value.trim(),
    isPublic: $('#input-public').checked,
    deviceId,
  });
  if (!res.ok) return hud.showToast(res.error, 'error');
  enterRoom(res.lobby);
});

/* ---------------- the room (3D hub) ---------------- */

function enterRoom(lobby) {
  showScreen('screen-game');
  room.clearChat();
  room.bindRoom(lobby, socket.id);
  app.lobby = lobby;
  app.env = 'hub';
  app.specAnnounced = false;
  // The create/join ACKs carry the full lobby payload but the server only
  // broadcasts lobby:state to the room on joins (never on create), so feed
  // the shop here too: the Customise button must be visible from the very
  // first moment of hosting, not just after the next lobby:state broadcast.
  shopUI.onLobbyState(lobby);
  if (!app.scene) {
    app.scene = new GameScene({
      canvas: $('#game-canvas'),
      onInput: (d) => socket.emit('player:input', d),
      onAction: (d) => socket.emit('game:action', d),
    });
    app.scene.onGameState = (g) => { if (g && g.t != null) hud.setGameTime(g.t); };
    app.scene.onAnnounce = (text) => hud.showAnnounce(text);
  }
  const me = lobby.players.find((p) => p.id === socket.id);
  if (me) app.scene.setLocalPlayer(socket.id, me);
  app.scene.setEnvironment('hub');
  app.scene.inputFrozen = false;
  // Same reason as the shop feed above: without a lobby:state broadcast
  // (create path), previously-bought outfits would stay invisible on entry.
  // Apply the equipped rows from the ACK payload so the outfit is on from
  // the first frame; later broadcasts refresh it as usual.
  app.scene.appLobby = lobby;
  app.scene.applyEquipped(lobby.players || []);
  hud.hideHud();
  showRoomPanels(true);
}

function showRoomPanels(visible) {
  $('#room-overlay').classList.toggle('hidden', !visible);
}

$('#btn-leave').addEventListener('click', () => {
  socket.emit('lobby:leave');
  leaveToMenu('You have left the lobby.');
});

$('#btn-start').addEventListener('click', async () => {
  Sfx.click();
  const res = await emitAck('lobby:start', {});
  if (!res.ok) hud.showToast(res.error, 'error');
});

// Host shortcut: launch a 5-lap Grand Prix race with the whole lobby
// (bypasses the wheel; the party flow stays untouched).
$('#btn-race').addEventListener('click', async () => {
  Sfx.click();
  const res = await emitAck('race:start', {});
  if (!res.ok) hud.showToast(res.error, 'error');
  else if (res.track) hud.showToast(`Grid formed at ${res.track} — lights out soon!`);
});

$('#player-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.kick-btn');
  if (btn && btn.dataset.target) {
    socket.emit('lobby:kick', { targetId: btn.dataset.target });
  }
});

$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const el = $('#chat-input');
  const text = el.value.trim();
  if (text) {
    socket.emit('chat:send', { text });
    el.value = '';
  }
});

$('#btn-copy-code').addEventListener('click', async () => {
  const code = $('#btn-copy-code').textContent;
  try {
    await navigator.clipboard.writeText(code);
    hud.showToast(`Invite code ${code} copied — share it with friends!`);
  } catch {
    hud.showToast(`Invite code: ${code}`);
  }
});

$('#btn-continue').addEventListener('click', () => {
  hud.hideOverlays();
});

// Grand Prix debug overlay (F3): velocity, accelerations, slip angles,
// drift state, downforce, grip usage, lap progress and the sim timestep.
window.addEventListener('keydown', (e) => {
  if (e.code === 'F3' && app.env === 'grand-prix') {
    e.preventDefault();
    raceDebugToggle();
  }
});

function leaveToMenu(msg) {
  endReconnectWait();
  if (app.scene) {
    app.scene.dispose();
    app.scene = null;
  }
  hud.hideOverlays();
  hud.hideHud();
  wheel.hidePlaylist();
  wheel.hideLottery();
  shopUI.close();
  document.getElementById('btn-customise').classList.add('hidden');
  app.lobby = null;
  app.env = 'hub';
  showRoomPanels(false);
  showScreen('screen-menu');
  if (msg) hud.showToast(msg);
}

/* ---------------- brief-disconnect recovery ---------------- */

// A bit longer than the server's recovery window, so a client that can
// come back always gets the chance before we give up on the room.
const RECONNECT_GIVEUP_MS = 25000;

const reconnect = { pending: false, timer: null };

function beginReconnectWait() {
  if (reconnect.pending) return;
  reconnect.pending = true;
  hud.showReconnect();
  reconnect.timer = setTimeout(() => {
    if (reconnect.pending) giveUpReconnect('Connection to the server was lost.');
  }, RECONNECT_GIVEUP_MS);
}

function endReconnectWait() {
  if (!reconnect.pending) return;
  reconnect.pending = false;
  clearTimeout(reconnect.timer);
  reconnect.timer = null;
  hud.hideReconnect();
}

function giveUpReconnect(msg) {
  endReconnectWait();
  leaveToMenu(msg);
}

/* ---------------- socket wiring ---------------- */

socket.on('registry', ({ games }) => wheel.initWheel(games));

socket.on('lobby:state', (state) => {
  const stillIn = state.players.some((p) => p.id === socket.id);
  if (!stillIn) {
    leaveToMenu('The lobby has closed.');
    return;
  }
  app.lobby = state;
  room.updateRoom(state, socket.id);
  shopUI.onLobbyState(state);
  if (app.scene) {
    app.scene.appLobby = state;
    app.scene.applyEquipped(state.players);
    app.scene.raceEmit = app.scene.raceEmit || ((payload) => socket.emit('race:car', payload));
  }

  const me = state.players.find((p) => p.id === socket.id);
  const isHub = state.state === 'lobby';
  if (isHub && app.env !== 'hub') {
    // Series finished, back to the 3D hub.
    app.env = 'hub';
    app.scene.setEnvironment('hub');
    app.scene.inputFrozen = false;
    app.specAnnounced = false;
    hud.hideHud();
    wheel.hidePlaylist();
    wheel.hideLottery();
    showRoomPanels(true);
  } else if (isHub) {
    showRoomPanels(true);
  } else {
    // lottery or in-game: overlays take over
    showRoomPanels(false);
  }
  if (me && me.spec && !app.specAnnounced) {
    app.specAnnounced = true;
    hud.showAnnounce('Spectating · you will join automatically next round');
  }
});

socket.on('player:kicked', () => leaveToMenu('You were removed from the lobby by the host.'));

socket.on('lottery:turn', (t) => wheel.wheelTurn({ ...t, meId: socket.id }));
socket.on('lottery:result', (r) => wheel.wheelResult(r));
socket.on('lottery:complete', (p) => wheel.showPlaylist(p.playlist));

socket.on('game:state', (g) => {
  wheel.hideLottery();
  wheel.hidePlaylist();
  hud.hideOverlays();
  app.env = g.game.id;
  app.scene.setEnvironment(g.game.id, g.meta);
  app.scene.inputFrozen = !g.playing; // countdown until game:begin
  document.getElementById('hud').classList.toggle('racing', g.game.id === 'grand-prix');
  hud.setRound(g);
  hud.setGameTime(g.duration);
  if (g.playing) {
    // Late joiner spectating a running round: keep frozen, we are spec.
    app.scene.inputFrozen = true;
    hud.showAnnounce('Spectating · you will join automatically next round');
  }
});

socket.on('game:countdown', (d) => hud.showCountdown(d.t));

// Sumo push impact (server-broadcast): particles + thump for everyone,
// plus the knockback snap for a local victim.
socket.on('game:push', (d) => {
  if (app.scene) app.scene.pushImpact(d);
});

// Bomb Tag explosion (server-broadcast): blast visuals, boom sound, camera
// shake, plus the knockback snap for local players caught in the radius.
socket.on('game:boom', (d) => {
  if (app.scene) app.scene.bombBoom(d);
});

socket.on('game:begin', (d) => {
  hud.hideCountdown();
  hud.onBegin(d);
  if (app.scene) app.scene.inputFrozen = false;
  if (app.env === 'grand-prix') raceBegin();
});

socket.on('world:snapshot', (snap) => {
  if (!app.scene) return;
  app.scene.applySnapshot(snap);
  hud.updateBoard(snap.players, socket.id);
  const me = snap.players.find((p) => p.id === socket.id);
  if (me && me.sp) {
    app.scene.inputFrozen = true;
    if (!app.specAnnounced) {
      app.specAnnounced = true;
      hud.showAnnounce('Spectating · you will join automatically next round');
    }
  } else if (me && me.al === false) {
    app.scene.inputFrozen = true;
  }
});

socket.on('round:end', (d) => {
  if (app.env === 'grand-prix') {
    raceResults(d.results || []);
    return; // the racing board replaces the generic modal
  }
  hud.showRoundEnd(d);
});

socket.on('game:over', (d) => {
  hud.showGameOver(d, () => {
    hud.hideOverlays();
  });
});

socket.on('race:lap', (d) => raceEvent('lap', d));
socket.on('race:cp', (d) => raceEvent('cp', d));
socket.on('race:finish', (d) => raceEvent('finish', d));
socket.on('race:dnf', (d) => raceEvent('dnf', d));
socket.on('race:bump', (d) => raceEvent('bump', d));

socket.on('chat:message', (m) => room.appendChat(m));

// Brief disconnect while in a room: hold the seat and wait for the socket
// to restore its session (same id, missed packets replayed) instead of
// tearing the room down.
socket.on('disconnect', () => {
  if (app.lobby) beginReconnectWait();
  else hud.showToast('Connection to the server was lost.', 'error');
});

socket.on('connect', () => {
  if (!reconnect.pending) return;
  if (socket.recovered) {
    // Session restored: same socket id, same seat, nothing else to do.
    endReconnectWait();
    hud.showToast('Back online — your seat was saved!');
  } else {
    // The recovery window passed (or the server restarted): identity lost.
    giveUpReconnect('Your connection could not be restored.');
  }
});

// The server dropped the seat while we were offline (kicked, or the
// lobby emptied out): recovery restored the socket but not the seat.
socket.on('lobby:dropped', () => giveUpReconnect('You lost your seat while offline.'));

socket.on('connect_error', () => {
  if (reconnect.pending) return; // already surfaced by the reconnect overlay
  hud.showToast('Cannot reach the server. Please make sure it is running.', 'error');
});
