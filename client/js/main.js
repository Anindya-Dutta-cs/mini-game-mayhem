// App bootstrap: screen switching, hub lobby flow, round flow, socket wiring.
import { socket, emitAck } from './net.js';
import * as hud from './hud.js';
import * as wheel from './wheel.js';
import * as room from './room.js';
import { GameScene } from './scene.js';
import { Sfx } from './sfx.js';
import { escapeHtml } from './shared.js';

const app = {
  lobby: null,
  scene: null,
  listTimer: null,
  env: 'hub',        // hub | <gameId>
  specAnnounced: false,
};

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
  const res = await emitAck('lobby:join', { playerName: readName(), inviteCode: code });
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
      const r = await emitAck('lobby:join', { playerName: readName(), lobbyId: l.id });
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

function leaveToMenu(msg) {
  if (app.scene) {
    app.scene.dispose();
    app.scene = null;
  }
  hud.hideOverlays();
  hud.hideHud();
  wheel.hidePlaylist();
  wheel.hideLottery();
  app.lobby = null;
  app.env = 'hub';
  showRoomPanels(false);
  showScreen('screen-menu');
  if (msg) hud.showToast(msg);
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
  hud.setRound(g);
  hud.setGameTime(g.duration);
  if (g.playing) {
    // Late joiner spectating a running round: keep frozen, we are spec.
    app.scene.inputFrozen = true;
    hud.showAnnounce('Spectating · you will join automatically next round');
  }
});

socket.on('game:countdown', (d) => hud.showCountdown(d.t));

socket.on('game:begin', (d) => {
  hud.hideCountdown();
  hud.onBegin(d);
  if (app.scene) app.scene.inputFrozen = false;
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
  hud.showRoundEnd(d);
});

socket.on('game:over', (d) => {
  hud.showGameOver(d, () => {
    hud.hideOverlays();
  });
});

socket.on('chat:message', (m) => room.appendChat(m));
socket.on('disconnect', () => leaveToMenu('Connection to the server was lost.'));
socket.on('connect_error', () => hud.showToast('Cannot reach the server. Please make sure it is running.', 'error'));
