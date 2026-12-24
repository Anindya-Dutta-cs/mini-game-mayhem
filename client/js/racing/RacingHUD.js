// =============================================================================
// RacingHUD - the Formula-style race overlay (DOM).
//
// Layout mirrors the broadcast HUD: timing tower with live gaps top-left,
// lap counter / race clock / position stack top-centre, circuit mini-map with
// every car top-right. Bottom-left is the speedometer cluster: gear, an RPM
// dial (needle + red zone) and the digital speed, with the tell-tale lamp
// strip (REVERSE / BRAKE / DRIFT) like a real dash. Centre flashes for
// countdown, checkpoints, laps, crashes, the finish and DNF; a full-screen
// leaderboard at the end (DNF rows retire in red); an F3 debug panel with
// live vehicle dynamics telemetry.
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

const NO_TIME = '--:--.--';

// Redraw rates (tiny canvases, no reason to burn fill rate)
const MAP_HZ = 15;
const RPM_HZ = 30;

export class RacingHUD {
  constructor(root) {
    this.root = root;
    root.innerHTML = `
      <div class="rh-standings">
        <div class="rh-srows" id="rh-standings"></div>
        <div class="rh-times">
          <div id="rh-best">BEST ${NO_TIME}</div>
          <div id="rh-last">LAST ${NO_TIME}</div>
        </div>
      </div>
      <div class="rh-top">
        <div class="rh-lap">LAP <b id="rh-lap">1</b><span>/5</span></div>
        <div class="rh-timer" id="rh-timer">0:00.00</div>
        <div class="rh-pos"><b id="rh-pos">P1</b><span id="rh-posn">/8</span></div>
      </div>
      <div class="rh-map"><canvas id="rh-map-cv" width="336" height="264"></canvas></div>
      <div class="rh-center" id="rh-center"></div>
      <div class="rh-speedo">
        <div class="rh-lights">
          <span class="rh-led rh-led-rev" id="rh-led-rev">R</span>
          <span class="rh-led rh-led-brk" id="rh-led-brk">BRK</span>
          <span class="rh-led rh-led-drf" id="rh-led-drf">DRIFT</span>
        </div>
        <div class="rh-dials">
          <div class="rh-gearbox"><span class="rh-gear" id="rh-gear">N</span></div>
          <canvas id="rh-rpm-cv" width="150" height="86"></canvas>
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
    this.$speed = this.$('#rh-speed');
    this.$gear = this.$('#rh-gear');
    this.$ledRev = this.$('#rh-led-rev');
    this.$ledBrk = this.$('#rh-led-brk');
    this.$ledDrf = this.$('#rh-led-drf');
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
    this.trackLen = 0; // circuit length [m] for the gap tower

    // RPM dial state
    this.rpmCv = this.$('#rh-rpm-cv');
    this.rpmCtx = this.rpmCv.getContext('2d');
    this.rpmLastDraw = 0;
  }

  show() { this.root.classList.remove('hidden'); }
  hide() { this.root.classList.add('hidden'); }

  /** Per-frame local telemetry update. */
  update(d) {
    this.$speed.textContent = String(Math.round(d.kmh));
    this.$gear.textContent = String(d.gear);
    this.$ledRev.classList.toggle('on', !!d.reverse);
    this.$ledBrk.classList.toggle('on', !!d.brake);
    this.$ledDrf.classList.toggle('on', !!d.drifting);
    if (d.lap != null) this.$lap.textContent = String(d.lap);
    this.drawRpm(d.rpm);
  }

  /**
   * Server race state (g payload) update: the timing tower. The leader row
   * shows the race clock once it has banked a lap (dashes before that);
   * everyone else shows the gap to the leader, converted from track
   * progress to seconds at the leader's current speed. Classified
   * finishers show their finish time / gap to the winner; retired cars
   * show DNF (unclassified, no position number).
   */
  updateRace(g, myId, names) {
    const cars = (g?.cars || []).slice().sort((a, b) => (a.pos || 99) - (b.pos || 99));
    const me = cars.find((c) => c.id === myId);
    this.$posn.textContent = `/${cars.length || 1}`;
    if (me) {
      this.$pos.textContent = `P${me.pos}`;
      this.$lap.textContent = String(Math.min(me.lap + 1, g.laps));
    }
    const L = this.trackLen || 0;
    const prog = (c) => (c.lap || 0) * L + (c.s || 0);
    const leader = cars[0];
    const leaderSpd = leader ? Math.hypot(leader.vx || 0, leader.vz || 0) : 0;
    const finishers = cars.filter((c) => c.fin).sort((a, b) => (a.ft || 0) - (b.ft || 0));
    const winner = finishers[0];
    this.$standings.innerHTML = cars.slice(0, 8).map((c) => {
      const name = escape(names[c.id] || '??');
      let right = NO_TIME;
      if (c.dnf) {
        right = 'DNF';
      } else if (c.fin && winner) {
        right = c.id === winner.id ? fmtTime((c.ft || 0) * 1000) : `+${((c.ft || 0) - winner.ft).toFixed(3)}`;
      } else if (leader && c.id === leader.id) {
        if ((leader.lap || 0) >= 1) right = fmtTime((g.clock || 0) * 1000);
      } else if (leader && L > 0 && leaderSpd > 3) {
        const gapS = (prog(leader) - prog(c)) / leaderSpd;
        if (Number.isFinite(gapS) && gapS >= 0) right = `+${Math.min(gapS, 999).toFixed(3)}`;
      }
      const state = c.dnf ? 'dnf' : c.fin ? 'fin' : '';
      return `<div class="rh-srow${c.id === myId ? ' me' : ''} ${state}">
        <span class="rh-sp">${c.dnf ? '' : c.pos}</span><span class="rh-sn">${name}</span>
        <span class="rh-sg">${right}</span></div>`;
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
      const dnf = !!r.dnf;
      const medal = dnf ? 'DNF' : ['1st', '2nd', '3rd'][i] || `${i + 1}th`;
      return `<div class="rh-lrow${i === 0 && !dnf ? ' champion' : ''}${dnf ? ' dnf' : ''}">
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
    this.trackLen = track.length || 0;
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
   * Redraw the mini-map: outline + finish line + every car on the circuit.
   * Rivals are the red position markers; the local car is bright with a
   * heading tick. Rate-limited to MAP_HZ.
   * @param {object|null} me     local car { x, z, yaw } (null while spectating)
   * @param {Array|null}  cars   server car list [{ id, x, z, yaw }]
   * @param {string}      myId   local player id
   */
  updateMap(me, cars, myId) {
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
    // rival cars: red position markers with a heading tick
    if (Array.isArray(cars)) {
      for (const c of cars) {
        if (c.id === myId) continue;
        const x = c.x * to.s + to.ox;
        const y = c.z * to.s + to.oz;
        ctx.fillStyle = '#e03131';
        dot(ctx, x, y, 4.5);
        ctx.strokeStyle = 'rgba(255,255,255,0.8)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(x, y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        if (Number.isFinite(c.yaw)) {
          ctx.strokeStyle = '#ff8787';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + Math.cos(c.yaw) * 9, y + Math.sin(c.yaw) * 9);
          ctx.stroke();
        }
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

  /* ---------------- RPM dial (speedometer cluster) ---------------- */

  /**
   * The tachometer: a 270-degree needle dial. The scale is the cosmetic
   * 0-15k RPM range (the physics are gear-independent), the last 15% is
   * the red zone. Rate-limited to RPM_HZ.
   * @param {number} frac rpm fraction 0..1 (idle ~0.28)
   */
  drawRpm(frac) {
    if (typeof frac !== 'number' || !Number.isFinite(frac)) frac = 0;
    const now = performance.now();
    if (now - this.rpmLastDraw < 1000 / RPM_HZ) return;
    this.rpmLastDraw = now;
    const ctx = this.rpmCtx;
    const W = this.rpmCv.width;
    const H = this.rpmCv.height;
    const cx = W / 2;
    const cy = H - 10;
    const R = Math.min(W / 2 - 8, H - 16);
    const a0 = Math.PI * 0.75; // lower-left
    const sweep = Math.PI * 1.5; // 270 degrees clockwise over the top
    const a1 = a0 + sweep;
    ctx.clearRect(0, 0, W, H);

    // scale track + red zone
    const RED_FROM = 0.85;
    ctx.lineCap = 'butt';
    ctx.lineWidth = 7;
    ctx.strokeStyle = 'rgba(255,255,255,0.13)';
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0, a1);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,80,80,0.55)';
    ctx.beginPath();
    ctx.arc(cx, cy, R, a0 + sweep * RED_FROM, a1);
    ctx.stroke();

    // value arc (green -> amber -> red with revs)
    const f = Math.max(0, Math.min(1, frac));
    if (f > 0.01) {
      ctx.strokeStyle = f < 0.6 ? '#51cf66' : f < 0.85 ? '#ffd43b' : '#ff6b6b';
      ctx.beginPath();
      ctx.arc(cx, cy, R, a0, a0 + sweep * f);
      ctx.stroke();
    }

    // ticks: 16 marks (0..15 x1000)
    ctx.lineWidth = 1.5;
    for (let i = 0; i <= 15; i++) {
      const a = a0 + (sweep * i) / 15;
      const major = i % 3 === 0;
      const rIn = R - (major ? 12 : 8);
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.28)';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * rIn, cy + Math.sin(a) * rIn);
      ctx.lineTo(cx + Math.cos(a) * (R - 3), cy + Math.sin(a) * (R - 3));
      ctx.stroke();
    }

    // needle with a tail shadow, plus the hub
    const a = a0 + sweep * f;
    const nx = Math.cos(a);
    const ny = Math.sin(a);
    ctx.strokeStyle = 'rgba(0,0,0,0.4)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(cx - nx * 8, cy - ny * 8);
    ctx.lineTo(cx + nx * (R - 13), cy + ny * (R - 13));
    ctx.stroke();
    ctx.strokeStyle = '#f8f9fa';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - nx * 8, cy - ny * 8);
    ctx.lineTo(cx + nx * (R - 13), cy + ny * (R - 13));
    ctx.stroke();
    ctx.fillStyle = '#22d3ee';
    dot(ctx, cx, cy, 4);

    // scale label
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '8px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('x1000 rpm', cx, cy - 14);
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
