// =============================================================================
// RacingHUD - the Formula-style race overlay (DOM).
//
// Top: lap counter, race timer, live position. Top-right: the mini-map
// (circuit outline + live car dots). Right: live standings. Bottom: speed
// (km/h), cosmetic gear + RPM bar and the drift indicator. Centre flashes
// for countdown, checkpoints, laps, crashes, the finish and DNF; a full-screen
// leaderboard at the end (DNF rows retire in red); an F3 debug panel with
// live vehicle dynamics telemetry.
//
// Client-only module (DOM).
// =============================================================================
import { PALETTE } from '../shared.js';

function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}

// Mini-map redraw rate (a tiny canvas, but no reason to burn fill rate)
const MAP_HZ = 15;

export class RacingHUD {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="rh-top">
        <div class="rh-lap">LAP <b id="rh-lap">1</b><span>/5</span></div>
        <div class="rh-timer" id="rh-timer">0:00.00</div>
        <div class="rh-pos"><b id="rh-pos">P1</b><span id="rh-posn" >/8</span></div>
      </div>
      <div class="rh-map"><canvas id="rh-map-cv" width="336" height="264"></canvas></div>
      <div class="rh-standings" id="rh-standings"></div>
      <div class="rh-center" id="rh-center"></div>
      <div class="rh-times">
        <div id="rh-best">BEST --:--.--</div>
        <div id="rh-last">LAST --:--.--</div>
      </div>
      <div class="rh-bottom">
        <div class="rh-left">
          <div class="rh-drift" id="rh-drift">DRIFT</div>
        </div>
        <div class="rh-speed">
          <div class="rh-gearbox"><span class="rh-gear" id="rh-gear">N</span>
            <div class="rh-rpm"><div class="rh-rpm-fill" id="rh-rpm"></div></div>
          </div>
          <div class="rh-kmh"><b id="rh-speed">0</b><span>km/h</span></div>
        </div>
      </div>
      <div class="rh-hint">W accelerate · S brake / reverse · A D steer · SPACE / SHIFT drift · R reset</div>
      <div class="rh-debug hidden" id="rh-debug"></div>`;
    this.$ = (sel) => root.querySelector(sel);
    this.$lap = this.$('#rh-lap');
    this.$timer = this.$('#rh-timer');
    this.$pos = this.$('#rh-pos');
    this.$posn = this.$('#rh-posn');
    this.$standings = this.$('#rh-standings');
    this.$center = this.$('#rh-center');
    this.$best = this.$('#rh-best');
    this.$last = this.$('#rh-last');
    this.$drift = this.$('#rh-drift');
    this.$speed = this.$('#rh-speed');
    this.$gear = this.$('#rh-gear');
    this.$rpm = this.$('#rh-rpm');
    this.$debug = this.$('#rh-debug');
    this._flashT = null;
    this._countdownT = null;
    this.debugOn = false;

    // mini-map state (primed by setTrack once the circuit is known)
    this.mapCv = this.$('#rh-map-cv');
    this.mapCtx = this.mapCv.getContext('2d');
    this.mapPath = null;
    this.mapW = 0;
    this.mapH = 0;
    this.mapTo = null; // world -> canvas mapping
    this.mapFinish = null;
    this.mapRoadW = 7;
    this.mapLastDraw = 0;
  }

  show() { this.root.classList.remove('hidden'); }
  hide() { this.root.classList.add('hidden'); }

  /** Per-frame local telemetry update. */
  update(d) {
    this.$speed.textContent = String(Math.round(d.kmh));
    this.$gear.textContent = String(d.gear);
    this.$rpm.style.width = `${Math.round(d.rpm * 100)}%`;
    this.$drift.classList.toggle('on', !!d.drifting);
    if (d.lap != null) this.$lap.textContent = String(d.lap);
  }

  /** Server race state (g payload) update. */
  updateRace(g, myId, names) {
    const cars = g?.cars || [];
    const me = cars.find((c) => c.id === myId);
    this.$posn.textContent = `/${cars.length || 1}`;
    if (me) {
      this.$pos.textContent = `P${me.pos}`;
      if (!this._lapOverride) this.$lap.textContent = String(Math.min(me.lap + 1, g.laps));
    }
    this.$standings.innerHTML = cars.slice(0, 8).map((c) => {
      const name = escape(names[c.id] || '??');
      const state = c.fin ? 'fin' : c.dnf ? 'dnf' : '';
      return `<div class="rh-srow${c.id === myId ? ' me' : ''} ${state}">
        <span class="rh-sp">${c.dnf ? '' : c.fin ? '' : c.pos}</span><span class="rh-sn">${name}</span>
        <span class="rh-sl">${c.fin ? 'FIN' : c.dnf ? 'DNF' : `L${Math.min(c.lap + 1, g.laps)}`}</span></div>`;
    }).join('');
  }

  timer(ms) {
    this.$timer.textContent = fmtTime(ms);
  }

  bestLast(best, last) {
    if (Number.isFinite(best)) this.$best.textContent = `BEST ${fmtTime(best)}`;
    if (Number.isFinite(last)) this.$last.textContent = `LAST ${fmtTime(last)}`;
  }

  /** Big centre flash (checkpoint, lap, GO!, finish, DNF...). */
  flash(text, ms = 1500) {
    this.$center.textContent = text;
    this.$center.classList.remove('anim');
    void this.$center.offsetWidth;
    this.$center.classList.add('anim');
    clearTimeout(this._flashT);
    this._flashT = setTimeout(() => this.$center.classList.remove('anim'), ms);
  }

  countdown(n) {
    this.$center.textContent = n > 0 ? String(n) : 'GO!';
    this.$center.classList.remove('anim');
    void this.$center.offsetWidth;
    this.$center.classList.add('anim');
  }

  /** Final leaderboard (race results from the server). */
  leaderboard(results, names) {
    const rows = results.map((r, i) => {
      const name = escape(names[r.id] || '??');
      const medal = r.dnf ? 'DNF' : (['1st', '2nd', '3rd'][i] || `${i + 1}th`);
      return `<div class="rh-lrow${i === 0 && !r.dnf ? ' champion' : ''}${r.dnf ? ' dnf' : ''}">
        <span class="rh-medal">${medal}</span>
        <span class="rh-lname">${name}</span>
        <span class="rh-ltime">${escape(r.detail || '')}</span></div>`;
    }).join('');
    const div = document.createElement('div');
    div.className = 'rh-board';
    div.innerHTML = `<h3>RACE RESULT</h3>${rows}<p class="rh-board-note">Returning to the lobby shortly…</p>`;
    this.root.appendChild(div);
    this._board = div;
  }

  removeLeaderboard() {
    if (this._board) {
      this._board.remove();
      this._board = null;
    }
  }

  /* ---------------- mini-map (top-right) ---------------- */

  /**
   * Prime the mini-map with the circuit (once per race, from build()).
   * The centreline is fit into the canvas with a fixed pad; the resulting
   * world->canvas transform is stored so per-frame updates stay two
   * multiply-adds per dot. The finish-line tick is precomputed too.
   */
  setTrack(track) {
    const cv = this.mapCv;
    const W = cv.width;
    const H = cv.height;
    this.mapW = W;
    this.mapH = H;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const sm of track.samples) {
      if (sm.x < minX) minX = sm.x;
      if (sm.x > maxX) maxX = sm.x;
      if (sm.z < minZ) minZ = sm.z;
      if (sm.z > maxZ) maxZ = sm.z;
    }
    const pad = 24;
    const s = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxZ - minZ || 1));
    this.mapTo = {
      s,
      ox: (W - (maxX - minX) * s) / 2 - minX * s,
      oz: (H - (maxZ - minZ) * s) / 2 - minZ * s,
    };
    const path = new Path2D();
    track.samples.forEach((sm, i) => {
      const x = sm.x * s + this.mapTo.ox;
      const y = sm.z * s + this.mapTo.oz;
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    path.closePath();
    this.mapPath = path;
    // start/finish tick across the road at s = 0
    const f = track.sampleAt(track.toAbsS(0.001));
    const half = track.def.width / 2;
    this.mapFinish = {
      x1: (f.x - f.nx * half) * s + this.mapTo.ox,
      y1: (f.z - f.nz * half) * s + this.mapTo.oz,
      x2: (f.x + f.nx * half) * s + this.mapTo.ox,
      y2: (f.z + f.nz * half) * s + this.mapTo.oz,
    };
    // road ribbon width on canvas (min 6 px so thin circuits stay readable)
    this.mapRoadW = Math.max(6, track.def.width * s);
  }

  /**
   * Redraw the mini-map: outline + finish line + rival dots + the local car
   * (bright, with a heading tick). Rate-limited to MAP_HZ.
   * @param {object|null} me     local car { x, z, yaw } (null while spectating)
   * @param {Array|null}  cars   server car list [{ id, x, z }]
   * @param {object}      colors id -> palette index
   * @param {string}      myId   local player id
   */
  updateMap(me, cars, colors, myId) {
    if (!this.mapPath) return;
    const now = performance.now();
    if (now - this.mapLastDraw < 1000 / MAP_HZ) return;
    this.mapLastDraw = now;
    const ctx = this.mapCtx;
    const to = this.mapTo;
    const W = this.mapW;
    const H = this.mapH;
    ctx.clearRect(0, 0, W, H);
    // asphalt ribbon with a light edge
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(148,163,184,0.5)';
    ctx.lineWidth = this.mapRoadW + 3;
    ctx.stroke(this.mapPath);
    ctx.strokeStyle = '#3b4252';
    ctx.lineWidth = this.mapRoadW;
    ctx.stroke(this.mapPath);
    // start/finish line
    if (this.mapFinish) {
      ctx.strokeStyle = '#e9ecef';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(this.mapFinish.x1, this.mapFinish.y1);
      ctx.lineTo(this.mapFinish.x2, this.mapFinish.y2);
      ctx.stroke();
    }
    // rival cars
    if (Array.isArray(cars)) {
      for (const c of cars) {
        if (c.id === myId) continue;
        const idx = colors ? colors[c.id] : undefined;
        const hex = idx == null ? '#868e96' : PALETTE[idx % PALETTE.length];
        ctx.fillStyle = hex;
        dot(ctx, c.x * to.s + to.ox, c.z * to.s + to.oz, 4);
      }
    }
    // local car: bright dot + heading tick
    if (me) {
      const x = me.x * to.s + to.ox;
      const y = me.z * to.s + to.oz;
      ctx.strokeStyle = '#74c0fc';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + Math.cos(me.yaw) * 9, y + Math.sin(me.yaw) * 9);
      ctx.stroke();
      ctx.fillStyle = '#e7f5ff';
      dot(ctx, x, y, 5);
      ctx.strokeStyle = '#1971c2';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /* ---------------- debug (F3) ---------------- */

  toggleDebug() {
    this.debugOn = !this.debugOn;
    this.$debug.classList.toggle('hidden', !this.debugOn);
  }

  debug(st, tel, track, extra) {
    if (!this.debugOn || !st) return;
    const p = track.worldToTrack(st.x, st.z);
    const lines = [
      `vx ${st.vx.toFixed(1)} m/s (${(st.vx * 3.6).toFixed(0)} km/h)  vy ${st.vy.toFixed(2)}  yawRate ${st.r.toFixed(3)} rad/s`,
      `ax ${tel.ax.toFixed(1)} (${(tel.ax / 9.81).toFixed(2)}g)  ay ${tel.ay.toFixed(1)} (${(tel.ay / 9.81).toFixed(2)}g)`,
      `slip aF ${tel.alphaF.toFixed(3)}  aR ${tel.alphaR.toFixed(3)} rad`,
      `grip use F ${tel.gripUseF.toFixed(2)}  R ${tel.gripUseR.toFixed(2)}  mu ${tel.mu.toFixed(2)} ${tel.surface || ''}`,
      `downforce ${tel.downforce.toFixed(0)} N  drag ${tel.drag.toFixed(0)} N`,
      `driftGrip ${st.driftGrip.toFixed(2)}  crash ${st.crashT.toFixed(1)}s  ${st.onGround ? 'ground' : 'AIRBORNE'}`,
      `s ${p.s.toFixed(0)} m  lateral ${p.lateral.toFixed(1)} m  curv ${p.curv.toFixed(3)}`,
      `lapDist ${st.lapDist.toFixed(0)} m  substeps ${extra?.substeps ?? 0}  sim ${PHYSICS_HZ} Hz`,
    ];
    this.$debug.innerHTML = lines.join('<br>');
  }
}

const PHYSICS_HZ = 120;

function dot(ctx, x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function escape(text) {
  return String(text).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
