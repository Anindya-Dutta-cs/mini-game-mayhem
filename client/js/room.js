// Lobby room UI (floating panels over the 3D hub): player grid, invite code,
// host controls (start / kick) and chat.
import { PALETTE, escapeHtml, stateLabel } from './shared.js';

function $(sel) {
  return document.querySelector(sel);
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
        ? `<button class="kick-btn" data-target="${p.id}" title="移出大厅">✕</button>`
        : '';
      slot.innerHTML = `<span class="dot" style="background:${PALETTE[p.colorIndex] || '#fff'}"></span>
        <span class="pname">${escapeHtml(p.name)}</span>
        ${p.id === state.hostId ? '<span class="host-badge">房主</span>' : ''}
        ${p.spec ? '<span class="spec-badge">观战</span>' : ''}
        ${kickBit}
        ${scoreBit}`;
    } else {
      slot.className = 'player-slot';
      slot.innerHTML = '<span class="pname muted">等待玩家...</span>';
    }
    grid.appendChild(slot);
  }

  $('#btn-start').classList.toggle('hidden', !(iAmHost && state.state === 'lobby'));
  $('#room-hint').textContent = iAmHost && state.state === 'lobby'
    ? '想玩的游戏由转盘决定，点击「开始游戏」抽签吧！'
    : (state.state === 'lobby'
      ? '等待房主开始游戏...（在大厅里四处走走）'
      : '游戏进行中，稳住！');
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
