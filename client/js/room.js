// Lobby room UI (floating panels over the 3D hub): player grid, invite code,
// host controls (start / kick), chat and the top-right coins/scores board.
import { PALETTE, escapeHtml, stateLabel } from './shared.js';

function $(sel) {
  return document.querySelector(sel);
}

// Top-right board: every player's coin wallet + session points (richest
// first) and the all-time per-game highscores set in this lobby. Fed by
// lobby:state, so it refreshes on joins/leaves/kicks and on every phase
// change (rounds pay into the wallets and bank records right before the
// lobby:state that follows them).
function renderBoard(state, meId) {
  const rows = [...state.players]
    .sort((a, b) => (b.coins || 0) - (a.coins || 0) || (b.score || 0) - (a.score || 0))
    .slice(0, 8);
  $('#lb-rows').innerHTML = rows.map((p) => {
    const color = PALETTE[p.colorIndex] || '#fff';
    return `<div class="lb-row${p.id === meId ? ' me' : ''}${p.conn === false ? ' dc' : ''}">
      <span class="dot" style="background:${color}"></span>
      <span class="lb-name">${escapeHtml(p.name)}</span>
      <span class="lb-coins"><span class="lb-coin"></span>${p.coins || 0}</span>
      <span class="lb-pts">${p.score || 0}</span>
    </div>`;
  }).join('');

  const records = state.records || [];
  $('#lb-records').innerHTML = records.length
    ? records.map((r) => `
      <div class="lb-rec">
        <span class="lb-rec-game">${escapeHtml(r.gameName)}</span>
        <span class="lb-rec-holder">
          <span class="dot" style="background:${PALETTE[r.colorIndex] || '#fff'}"></span>
          <span class="lb-rec-val">${escapeHtml(r.name)} · ${escapeHtml(r.display)}</span>
        </span>
      </div>`).join('')
    : '<div class="lb-rec-empty">No games played yet — spin the wheel!</div>';
}

function render(state, meId) {
  $('#room-name').textContent = state.name;
  $('#room-status').textContent = `${stateLabel(state.state)} · ${state.players.length}/${state.maxPlayers}`;
  $('#btn-copy-code').textContent = state.inviteCode;

  const grid = $('#player-grid');
  grid.innerHTML = '';
  const iAmHost = state.hostId === meId;
  for (let i = 0; i < state.maxPlayers; i++) {
    const p = state.players[i];
    const slot = document.createElement('div');
    if (p) {
      slot.className = 'player-slot filled' + (p.id === meId ? ' me' : '');
      const scoreBit = state.state !== 'lobby' ? `<span class="pscore">${p.score}</span>` : '';
      const kickBit = iAmHost && p.id !== meId && p.id !== state.hostId
        ? `<button class="kick-btn" data-target="${p.id}" title="Remove from lobby">✕</button>`
        : '';
      slot.innerHTML = `<span class="dot" style="background:${PALETTE[p.colorIndex] || '#fff'}"></span>
        <span class="pname">${escapeHtml(p.name)}</span>
        ${p.id === state.hostId ? '<span class="host-badge">Host</span>' : ''}
        ${p.spec ? '<span class="spec-badge">Spectating</span>' : ''}
        ${p.conn === false ? '<span class="reconnect-badge">Reconnecting</span>' : ''}
        ${kickBit}
        ${scoreBit}`;
    } else {
      slot.className = 'player-slot';
      slot.innerHTML = '<span class="pname muted">Waiting for players...</span>';
    }
    grid.appendChild(slot);
  }

  $('#btn-start').classList.toggle('hidden', !(iAmHost && state.state === 'lobby'));
  $('#btn-race').classList.toggle('hidden', !(iAmHost && state.state === 'lobby'));
  $('#room-hint').textContent = iAmHost && state.state === 'lobby'
    ? 'The wheel decides which games you play — hit "Start Game" to spin it!'
    : (state.state === 'lobby'
      ? 'Waiting for the host to start... (take a stroll around the hub)'
      : 'Game in progress — hold steady!');

  renderBoard(state, meId);
}

export function bindRoom(lobby, meId) {
  render(lobby, meId);
}

export function updateRoom(state, meId) {
  render(state, meId);
}

export function appendChat(m) {
  const box = $('#chat-messages');
  const el = document.createElement('div');
  el.className = 'msg' + (m.system ? ' system' : '');
  if (m.system) {
    el.textContent = m.text;
  } else {
    const name = document.createElement('span');
    name.className = 'mname';
    name.textContent = m.name;
    name.style.color = PALETTE[m.colorIndex] || '#fff';
    el.appendChild(name);
    el.appendChild(document.createTextNode('  ' + m.text));
  }
  box.appendChild(el);
  box.scrollTop = box.scrollHeight;
  while (box.children.length > 100) box.removeChild(box.firstChild);
}

export function clearChat() {
  $('#chat-messages').innerHTML = '';
}
