// =============================================================================
// RacingHUD - the Formula-style race overlay (DOM).
//
// Top: lap counter, race timer, live position.
// Right: live standings. Bottom: speed (km/h), cosmetic gear + RPM bar,
// drift and boost indicators. Centre flashes for countdown, checkpoints,
// laps and the finish; a full-screen leaderboard at the end; an F3 debug
// panel with live vehicle dynamics telemetry.
//
// Client-only module (DOM).
// =============================================================================

function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = ms / 1000;
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(2)}`;
}

export class RacingHUD {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="rh-top">
        <div class="rh-lap">LAP <b id="rh-lap">1</b><span>/5</span></div>
        <div class="rh-timer" id="rh-timer">0:00.00</div>
        <div class="rh-pos"><b id="rh-pos">P1</b><span id="rh-posn" >/8</span></div>
      </div>
      <div class="rh-standings" id="rh-standings"></div>
      <div class="rh-center" id="rh-center"></div>
      <div class="rh-times">
        <div id="rh-best">BEST --:--.--</div>
        <div id="rh-last">LAST --:--.--</div>
      </div>
      <div class="rh-bottom">
        <div class="rh-left">
          <div class="rh-drift" id="rh-drift">DRIFT</div>
          <div class="rh-boost" id="rh-boost">BOOST</div>
        </div>
        <div class="rh-speed">
          <div class="rh-gearbox"><span class="rh-gear" id="rh-gear">N</span>
            <div class="rh-rpm"><div class="rh-rpm-fill" id="rh-rpm"></div></div>
          </div>
          <div class="rh-kmh"><b id="rh-speed">0</b><span>km/h</span></div>
        </div>
      </div>
      <div class="rh-hint">W accelerate · S brake / reverse · A D steer · SPACE drift</div>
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
    this.$boost = this.$('#rh-boost');
    this.$speed = this.$('#rh-speed');
    this.$gear = this.$('#rh-gear');
    this.$rpm = this.$('#rh-rpm');
    this.$debug = this.$('#rh-debug');
    this._flashT = null;
    this._countdownT = null;
    this.debugOn = false;
  }

  show() { this.root.classList.remove('hidden'); }
  hide() { this.root.classList.add('hidden'); }

  /** Per-frame local telemetry update. */
  update(d) {
    this.$speed.textContent = String(Math.round(d.kmh));
    this.$gear.textContent = String(d.gear);
    this.$rpm.style.width = `${Math.round(d.rpm * 100)}%`;
    this.$drift.classList.toggle('on', !!d.drifting);
    this.$boost.classList.toggle('on', !!d.boosting);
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
      const state = c.fin ? 'fin' : '';
      return `<div class="rh-srow${c.id === myId ? ' me' : ''} ${state}">
        <span class="rh-sp">${c.pos}</span><span class="rh-sn">${name}</span>
        <span class="rh-sl">${c.fin ? 'FIN' : `L${Math.min(c.lap + 1, g.laps)}`}</span></div>`;
    }).join('');
  }

  timer(ms) {
    this.$timer.textContent = fmtTime(ms);
  }

  bestLast(best, last) {
    if (Number.isFinite(best)) this.$best.textContent = `BEST ${fmtTime(best)}`;
    if (Number.isFinite(last)) this.$last.textContent = `LAST ${fmtTime(last)}`;
  }

  /** Big centre flash (checkpoint, lap, GO!, finish...). */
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
      const medal = ['1st', '2nd', '3rd'][i] || `${i + 1}th`;
      return `<div class="rh-lrow${i === 0 ? ' champion' : ''}">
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
      `driftGrip ${st.driftGrip.toFixed(2)}  boost ${st.boostTime.toFixed(1)}s  ${st.onGround ? 'ground' : 'AIRBORNE'}`,
      `s ${p.s.toFixed(0)} m  lateral ${p.lateral.toFixed(1)} m  curv ${p.curv.toFixed(3)}`,
      `lapDist ${st.lapDist.toFixed(0)} m  substeps ${extra?.substeps ?? 0}  sim ${PHYSICS_HZ} Hz`,
    ];
    this.$debug.innerHTML = lines.join('<br>');
  }
}

const PHYSICS_HZ = 120;

function escape(text) {
  return String(text).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}
