// =============================================================================
// V12Engine - a procedurally synthesized naturally-aspirated V12 engine.
//
// No audio assets: the whole engine is Web Audio graph built at runtime, in
// the spirit of the platform's oscillator-only sfx.js. The sound is modelled
// on a 60-degree V12 (the classic screaming layout):
//
//   - FIRING TRAIN: 12 cylinders, four-stroke -> 6 fires per crank
//     revolution, i.e. a firing every 60 deg of crank. One full 720 deg
//     cycle is rendered into a looped buffer (12 shaped combustion pulses
//     with per-cylinder amplitude/timing/pitch jitter, and an alternate-bank
//     character), and varispeed'd by playbackRate - so every harmonic of
//     every pulse scales with RPM exactly like tape speed, from the lazy
//     idle growl to the top-of-tach scream.
//   - GROWL: a soft-clip waveshaper adds the mechanical snarl on top of
//     the pulse train.
//   - THE WAIL: a peaking filter rides at ~2x the firing frequency; its
//     gain opens with RPM, which is what makes a V12 "sing" at high revs.
//   - EXHAUST LOAD: a lowpass follows throttle (cruise is muffled, full
//     throttle is open) so the same RPM sounds shy off-throttle and loud
//     under load.
//   - ROTATION BODY: a sawtooth at the cycle frequency (one per 720 deg)
//     under a low-pass adds the low-order rumble beneath the firing tone.
//   - INTAKE: band-passed noise breathing with throttle and RPM.
//   - OVERRUN CRACKLE: snapping off the throttle at high RPM fires a short
//     sequence of exhaust pops (the burble-down), rate-limited.
//   - SHIFTS: the caller reports gear changes; each shift gets a click and a
//     momentary torque dip, and the RPM itself drops with the gear ratio
//     (the cosmetic gearbox already drives the RPM fraction).
//
// Client-only module. Best-effort: every stage is guarded, audio may be
// unavailable (blocked, headless) and the game must never depend on it.
// =============================================================================

// Synthesis constants (units in comments).
const RPM_IDLE = 1000;    // lowest engine speed the fraction maps to [rpm]
const RPM_MAX = 12000;   // top of the tach [rpm] (F1 V12 territory)
const BASE_CYCLE_HZ = 50;// the loop buffer holds one cycle at this rate [Hz]
// Firing frequency of a 4-stroke V12: 6 fires per rev -> rpm/10 [Hz].
const firingHz = (rpm) => rpm / 10;
// One 720 deg cycle spans 12 firings -> cycle rate = firing/12 [Hz].
const cycleHz = (rpm) => firingHz(rpm) / 12;

export class V12Engine {
  constructor() {
    this.ctx = null;
    this.nodes = null;
    this.running = false;
    // control state (for edge detection)
    this._throttleWas = 0;
    this._lastPopAt = 0;      // overrun rate limit [s]
    this._flaredAt = 0;
  }

  /** AudioContext handle injection (shares the sfx.js context). */
  _ensureCtx() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    }
    const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    try {
      this.ctx = new AC();
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    } catch { return null; }
  }

  /** Build the graph and fade in. Safe to call repeatedly. */
  start() {
    if (this.running) return;
    const ac = this._ensureCtx();
    if (!ac) return;
    try {
      const now = ac.currentTime;
      const t = now + 0.05;

      // --- master bus: glue compressor -> output --------------------------
      const master = ac.createGain();
      master.gain.setValueAtTime(0.0001, t);
      master.gain.exponentialRampToValueAtTime(0.62, t + 0.45); // fade-in
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.knee.value = 12;
      comp.ratio.value = 5;
      comp.attack.value = 0.004;
      comp.release.value = 0.16;
      master.connect(comp).connect(ac.destination);

      // --- the firing train (looped pulse buffer, varispeed) -------------
      const pulseBuf = this._buildCycleBuffer(ac);
      const pulseSrc = ac.createBufferSource();
      pulseSrc.buffer = pulseBuf;
      pulseSrc.loop = true;
      pulseSrc.playbackRate.value = 0.6;

      // growl: soft-clip waveshaper (tanh-ish curve)
      const shaper = ac.createWaveShaper();
      shaper.curve = makeSoftClipCurve(2.4);
      shaper.oversample = '2x';

      // the wail: peaking EQ that rides the 2nd firing harmonic
      const wail = ac.createBiquadFilter();
      wail.type = 'peaking';
      wail.frequency.value = 700;
      wail.Q.value = 2.6;
      wail.gain.value = 0;

      // exhaust load: throttle-following lowpass
      const exhaust = ac.createBiquadFilter();
      exhaust.type = 'lowpass';
      exhaust.frequency.value = 400;
      exhaust.Q.value = 0.7;

      const pulseGain = ac.createGain();
      pulseGain.gain.value = 0.5;

      pulseSrc.connect(shaper).connect(wail).connect(exhaust).connect(pulseGain).connect(master);
      pulseSrc.start(t);

      // --- rotation body: sawtooth at the 720 deg cycle rate -------------
      const subOsc = ac.createOscillator();
      subOsc.type = 'sawtooth';
      subOsc.frequency.value = 34;
      const subLp = ac.createBiquadFilter();
      subLp.type = 'lowpass';
      subLp.frequency.value = 240;
      const subGain = ac.createGain();
      subGain.gain.value = 0.05;
      subOsc.connect(subLp).connect(subGain).connect(master);
      subOsc.start(t);

      // --- intake breath: looped noise, band-passed ----------------------
      const noiseSrc = ac.createBufferSource();
      noiseSrc.buffer = makeNoiseBuffer(ac, 1.2);
      noiseSrc.loop = true;
      const intake = ac.createBiquadFilter();
      intake.type = 'bandpass';
      intake.frequency.value = 900;
      intake.Q.value = 0.8;
      const intakeGain = ac.createGain();
      intakeGain.gain.value = 0.0;
      noiseSrc.connect(intake).connect(intakeGain).connect(master);
      noiseSrc.start(t);

      this.nodes = { pulseSrc, shaper, wail, exhaust, pulseGain, subOsc, subGain, noiseSrc, intake, intakeGain, master, comp };
      this.running = true;
      this._flaredAt = now;
      this._throttleWas = 0;
    } catch {
      this.dispose();
    }
  }

  /**
   * Per-frame parameter drive.
   * @param {object} d { rpm: 0..1 HUD fraction, throttle: 0..1 input,
   *                     drifting: bool, finished: bool }
   */
  update(d) {
    if (!this.running || !this.nodes || !d) return;
    const ac = this.ctx;
    const rpmFrac = clamp01(d.rpm ?? 0);
    const throttle = clamp01(d.throttle ?? 0);
    const rpm = RPM_IDLE + rpmFrac * (RPM_MAX - RPM_IDLE);
    const fire = firingHz(rpm);
    const cyc = cycleHz(rpm);
    try {
      const t = ac.currentTime;
      const TC = 0.035; // smoothing time constant [s] - zipper-free
      // varispeed the firing train to the RPM
      this.nodes.pulseSrc.playbackRate.setTargetAtTime(cyc / BASE_CYCLE_HZ, t, TC);
      // the wail rides ~2x the firing frequency, opens with revs
      this.nodes.wail.frequency.setTargetAtTime(Math.min(fire * 2.05, 5200), t, TC);
      this.nodes.wail.gain.setTargetAtTime(1.5 + rpmFrac * 8.5, t, TC);
      // exhaust opens with throttle + a touch with revs
      this.nodes.exhaust.frequency.setTargetAtTime(320 + throttle * 2700 + rpmFrac * 900, t, TC);
      // load: louder + slightly brighter under throttle
      this.nodes.pulseGain.gain.setTargetAtTime(0.34 + throttle * 0.34, t, TC);
      // rotation body
      this.nodes.subOsc.frequency.setTargetAtTime(cyc, t, TC);
      this.nodes.subGain.gain.setTargetAtTime(0.04 + throttle * 0.1, t, TC);
      // intake breath
      this.nodes.intake.frequency.setTargetAtTime(650 + rpmFrac * 1900, t, TC);
      this.nodes.intakeGain.gain.setTargetAtTime(0.015 + throttle * 0.13, t, TC);

      // overrun burble: throttle snapped off at high revs -> exhaust pops
      if (this._throttleWas >= 0.4 && throttle <= 0.12 && rpmFrac > 0.5) {
        if (t - this._lastPopAt > 1.4) {
          this._lastPopAt = t;
          this._overrunPops(rpmFrac);
        }
      }
      this._throttleWas = throttle;
    } catch { /* best-effort */ }
  }

  /** Gear change: a mechanical click + a moment of cut torque. */
  shift() {
    if (!this.running || !this.nodes) return;
    try {
      const ac = this.ctx;
      const t = ac.currentTime;
      // torque dip for ~80 ms
      const g = this.nodes.pulseGain.gain;
      const cur = 0.34 + this._throttleWas * 0.34;
      g.setTargetAtTime(Math.max(0.1, cur * 0.35), t, 0.008);
      g.setTargetAtTime(cur, t + 0.09, 0.05);
      // shift clack
      this._pop(t, 2600, 0.05, 0.012, 'highpass');
    } catch { /* best-effort */ }
  }

  /** Fade out and tear the graph down. */
  stop() {
    if (!this.running) return;
    this.running = false;
    const ac = this.ctx;
    const n = this.nodes;
    this.nodes = null;
    if (!ac || !n) return;
    try {
      const t = ac.currentTime;
      n.master.gain.setTargetAtTime(0.0001, t, 0.1);
      const stopAt = t + 0.5;
      n.pulseSrc.stop(stopAt);
      n.subOsc.stop(stopAt);
      n.noiseSrc.stop(stopAt);
      setTimeout(() => {
        try {
          n.pulseSrc.disconnect(); n.subOsc.disconnect(); n.noiseSrc.disconnect();
          n.master.disconnect(); n.comp.disconnect();
        } catch { /* already gone */ }
      }, 700);
    } catch { /* best-effort */ }
  }

  /* ------------------------------------------------------------ internals */

  /**
   * Render one 720 deg engine cycle at BASE_CYCLE_HZ: 12 combustion pulses,
   * each an exponentially damped oscillation + a noise chuff, with
   * per-cylinder jitter and bank character. Sample-accurate loop length
   * (the buffer is an exact number of samples so looping never clicks).
   */
  _buildCycleBuffer(ac) {
    const sr = ac.sampleRate;
    const len = Math.round(sr / BASE_CYCLE_HZ);
    const buf = ac.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    // per-cylinder constants (fixed at build so the loop is stable)
    const cyl = [];
    for (let i = 0; i < 12; i++) {
      cyl.push({
        amp: 0.55 + Math.random() * 0.45,
        pitch: 0.92 + Math.random() * 0.16,
        tOff: (Math.random() - 0.5) * 0.35, // fraction of one pulse slot
        bank: i % 2 === 0 ? 1 : 0.8,         // alternating bank timbre
      });
    }
    const pulsesPerCycle = 12;
    const slot = len / pulsesPerCycle;
    const pulseLen = Math.floor(slot * 2.2); // pulses overlap slots (richer)
    for (let i = 0; i < pulsesPerCycle; i++) {
      const c = cyl[i];
      const start = Math.floor(i * slot + c.tOff * slot);
      const f0 = 165 * c.pitch * c.bank; // combustion knock fundamental
      for (let k = 0; k < pulseLen && start + k < len; k++) {
        const tt = k / sr;
        const env = Math.exp(-tt * 210);        // ~5 ms decay
        const attack = Math.min(1, k / (0.0015 * sr));
        // two partials of the knock + a thump
        const v =
          Math.sin(2 * Math.PI * f0 * tt) * 1.0 +
          Math.sin(2 * Math.PI * f0 * 2.17 * tt) * 0.45 +
          Math.sin(2 * Math.PI * f0 * 0.52 * tt) * 0.6;
        data[start + k] += v * env * attack * c.amp * 0.32;
      }
      // the chuff: a short burst of filtered noise
      const chuffLen = Math.floor(0.0022 * sr);
      for (let k = 0; k < chuffLen && start + k < len; k++) {
        const env = Math.exp(-k / (0.0006 * sr)) * 0.4;
        data[start + k] += (Math.random() * 2 - 1) * env * c.amp;
      }
    }
    return buf;
  }

  /** Overrun: a randomized sequence of exhaust pops over ~0.5 s. */
  _overrunPops(rpmFrac) {
    if (!this.ctx || !this.nodes) return;
    try {
      const ac = this.ctx;
      const t0 = ac.currentTime + 0.03;
      const n = 3 + Math.floor(Math.random() * 5);
      let t = t0;
      for (let i = 0; i < n; i++) {
        const f = 220 + Math.random() * 260;
        const dur = 0.02 + Math.random() * 0.03;
        const gain = (0.1 + Math.random() * 0.1) * (0.6 + rpmFrac * 0.6) * (1 - i / (n + 2));
        this._pop(t, f, gain, dur);
        t += 0.03 + Math.random() * 0.09;
      }
    } catch { /* best-effort */ }
  }

  /** One filtered noise burst (exhaust pop / shift click). */
  _pop(when, freq, gain, dur, type = 'bandpass') {
    const ac = this.ctx;
    const master = this.nodes && this.nodes.master;
    if (!ac || !master) return;
    try {
      const len = Math.max(2, Math.floor(ac.sampleRate * dur));
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = type;
      bp.frequency.value = freq;
      bp.Q.value = 1.4;
      const g = ac.createGain();
      g.gain.setValueAtTime(gain, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + dur);
      src.connect(bp).connect(g).connect(master);
      src.start(when);
      src.stop(when + dur + 0.02);
    } catch { /* best-effort */ }
  }

  dispose() {
    this.running = false;
    this.nodes = null;
  }
}

/** Loopable white-noise buffer. */
function makeNoiseBuffer(ac, seconds) {
  const len = Math.floor(ac.sampleRate * seconds);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  // taper the seam so the loop is seamless
  const fade = Math.floor(0.01 * ac.sampleRate);
  for (let i = 0; i < fade; i++) {
    data[i] *= i / fade;
    data[len - 1 - i] *= i / fade;
  }
  return buf;
}

/** tanh-style soft clip curve for the waveshaper. */
function makeSoftClipCurve(drive) {
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = Math.tanh(drive * x) / Math.tanh(drive);
  }
  return curve;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
