// The lottery wheel: canvas-drawn, idle rotation, spin animation on results.
// The server owns the logic (who spins, what they draw); this is pure visuals.
import { socket } from './net.js';
import { escapeHtml } from './shared.js';

const TAU = Math.PI * 2;
const SIZE = 440;
const R = 196;

let games = [];
let ctx = null;
let rotation = 0.4;
let lastResultIdx = -1;
let idleRAF = null;
let anim = null; // { start, end, t0, dur, done }
let enableWaiter = null;

function $(sel) {
  return document.querySelector(sel);
}

export function initWheel(list) {
  games = list;
  const canvas = $('#wheel-canvas');
  if (!canvas) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = SIZE * dpr;
  canvas.height = SIZE * dpr;
  ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function seg() {
  return TAU / games.length;
}

function draw() {
  if (!ctx) return;
  ctx.clearRect(0, 0, SIZE, SIZE);
  ctx.save();
  ctx.translate(SIZE / 2, SIZE / 2);

  const s = seg();
  for (let i = 0; i < games.length; i++) {
    const a0 = i * s + rotation - Math.PI / 2;
    const a1 = a0 + s;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, R, a0, a1);
    ctx.closePath();
    ctx.fillStyle = games[i].color;
    ctx.fill();
    if (i === lastResultIdx) {
      ctx.lineWidth = 6;
      ctx.strokeStyle = '#101530';
      ctx.stroke();
    } else {
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#0d1128';
      ctx.stroke();
    }
  }

  // labels along each segment
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < games.length; i++) {
    const a = i * s + rotation + s / 2 - Math.PI / 2;
    ctx.save();
    ctx.rotate(a);
    ctx.fillStyle = i === lastResultIdx ? '#101530' : 'rgba(20, 24, 46, 0.85)';
    ctx.font = i === lastResultIdx ? '800 16px system-ui, sans-serif' : '700 15px system-ui, sans-serif';
    ctx.fillText(games[i].name, R - 16, 0);
    ctx.restore();
  }

  // hub
  ctx.beginPath();
  ctx.arc(0, 0, 42, 0, TAU);
  ctx.fillStyle = '#12172f';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#ffd43b';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 7, 0, TAU);
  ctx.fillStyle = '#ffd43b';
  ctx.fill();

  ctx.restore();
}

function startIdle() {
  if (idleRAF || anim) return;
  const step = () => {
    if (anim || $('#lottery-overlay').classList.contains('hidden')) {
      idleRAF = null;
      return;
    }
    rotation += 0.0016;
    draw();
    idleRAF = requestAnimationFrame(step);
  };
  idleRAF = requestAnimationFrame(step);
}

function stopIdle() {
  if (idleRAF) {
    cancelAnimationFrame(idleRAF);
    idleRAF = null;
  }
}

// Called when the server says it is someone's turn.
export function wheelTurn({ spinnerId, spinnerName, spinNumber, totalSpins, meId }) {
  $('#lottery-overlay').classList.remove('hidden');
  $('#playlist-panel').classList.add('hidden');
  const mine = spinnerId === meId;
  $('#lottery-status').textContent = mine
    ? `Your spin! Click now (${spinNumber}/${totalSpins})`
    : `${spinnerName} is spinning the wheel... (${spinNumber}/${totalSpins})`;
  const btn = $('#btn-spin');
  btn.classList.toggle('hidden', !mine);
  btn.disabled = mine && !!anim;
  btn.onclick = () => {
    btn.disabled = true;
    socket.emit('lottery:spin');
  };
  if (mine && anim) scheduleEnableAfterAnim();
  startIdle();
}

// A turn can arrive while the previous spin animation is still running; in that
// case the button is disabled and must be re-enabled once the wheel settles.
function scheduleEnableAfterAnim() {
  if (enableWaiter) clearInterval(enableWaiter);
  enableWaiter = setInterval(() => {
    if (anim) return; // still spinning
    clearInterval(enableWaiter);
    enableWaiter = null;
    const btn = $('#btn-spin');
    if (!btn.classList.contains('hidden')) btn.disabled = false;
  }, 150);
}

// Called with the game the spinner drew.
export function wheelResult({ game, spinnerName }) {
  const idx = games.findIndex((g) => g.id === game.id);
  if (idx < 0 || !ctx) return;
  if (anim) finishAnimNow();
  stopIdle();
  $('#btn-spin').disabled = true;

  // Pointer sits at the top; land the chosen segment's center under it.
  const jitter = (Math.random() - 0.5) * 0.55;
  const targetAngle = -Math.PI / 2 - idx * seg() - seg() / 2 + jitter;
  let delta = (targetAngle - rotation) % TAU;
  if (delta < 0) delta += TAU;
  delta += TAU * 5;

  anim = {
    start: rotation,
    end: rotation + delta,
    t0: performance.now(),
    dur: 3200,
    done: () => {
      lastResultIdx = idx;
      $('#lottery-status').textContent = `${spinnerName} drew ${game.name}`;
      startIdle();
    },
  };
  const step = (now) => {
    if (!anim) return;
    const t = Math.min(1, (now - anim.t0) / anim.dur);
    rotation = anim.start + (anim.end - anim.start) * (1 - Math.pow(1 - t, 4));
    draw();
    if (t < 1) {
      requestAnimationFrame(step);
    } else {
      const { done } = anim;
      rotation = anim.end;
      anim = null;
      done();
    }
  };
  requestAnimationFrame(step);
}

function finishAnimNow() {
  if (!anim) return;
  const { done } = anim;
  rotation = anim.end;
  anim = null;
  done();
}

export function hideLottery() {
  stopIdle();
  finishAnimNow();
  if (enableWaiter) {
    clearInterval(enableWaiter);
    enableWaiter = null;
  }
  $('#lottery-overlay').classList.add('hidden');
}

export function showPlaylist(playlist) {
  hideLottery();
  const panel = $('#playlist-panel');
  panel.classList.remove('hidden');
  const ol = $('#playlist-list');
  ol.innerHTML = '';
  playlist.forEach((g, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="dot" style="background:${g.color}"></span>
      <span>Game ${i + 1}: <strong>${escapeHtml(g.name)}</strong></span>`;
    ol.appendChild(li);
  });
}

export function hidePlaylist() {
  $('#playlist-panel').classList.add('hidden');
}
