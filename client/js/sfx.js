// Minimal WebAudio blips - no assets, just oscillators.
let ctx = null;

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) ctx = new AC();
  }
  if (ctx && ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone(freq, dur, vol, type = 'sine', delay = 0) {
  const ac = ensure();
  if (!ac) return;
  try {
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch {
    /* audio is best-effort */
  }
}

// Racing engine audio lives in client/js/racing/V12Engine.js (a procedural
// naturally-aspirated V12: firing-train loop, wail filter, throttle load,
// overrun crackle). The generic Sfx object here only carries event blips.

export const Sfx = {
  unlock() { ensure(); },
  click() { tone(660, 0.07, 0.12, 'square'); },
  coin() { tone(880, 0.07, 0.14, 'triangle'); tone(1320, 0.12, 0.12, 'triangle', 0.06); },
  beep(high) { tone(high ? 1150 : 850, 0.06, 0.12, 'square'); },
  countdown(last) { tone(last ? 990 : 660, 0.12, 0.16, 'triangle'); },
  hit() { tone(220, 0.15, 0.18, 'sawtooth'); },
  push() { tone(150, 0.16, 0.2, 'sawtooth'); tone(95, 0.24, 0.16, 'sine', 0.02); },
  boom() {
    // Layered blast: a noise burst through a falling lowpass + a sub drop.
    const ac = ensure();
    if (!ac) return;
    try {
      const t0 = ac.currentTime;
      const len = Math.floor(ac.sampleRate * 0.35);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2200, t0);
      lp.frequency.exponentialRampToValueAtTime(140, t0 + 0.35);
      const g1 = ac.createGain();
      g1.gain.setValueAtTime(0.5, t0);
      g1.gain.exponentialRampToValueAtTime(0.001, t0 + 0.4);
      src.connect(lp).connect(g1).connect(ac.destination);
      src.start(t0);
      const osc = ac.createOscillator();
      const g2 = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(140, t0);
      osc.frequency.exponentialRampToValueAtTime(38, t0 + 0.5);
      g2.gain.setValueAtTime(0.4, t0);
      g2.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.connect(g2).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    } catch {
      /* audio is best-effort */
    }
  },
  eliminated() { tone(320, 0.2, 0.16, 'sawtooth'); tone(160, 0.3, 0.14, 'sawtooth', 0.12); },
  // ---- racing mode ----
  /** Car-to-car contact: a body clack + tire chirp, weight by severity. */
  bump(severity = 1) {
    const ac = ensure();
    if (!ac) return;
    try {
      const t0 = ac.currentTime;
      const heavy = severity > 6;
      // carbon-fibre clack: short noise burst through a bandpass
      const len = Math.floor(ac.sampleRate * 0.09);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = heavy ? 520 : 900;
      bp.Q.value = 1.1;
      const g = ac.createGain();
      g.gain.setValueAtTime(Math.min(0.42, 0.08 + severity * 0.045), t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
      src.connect(bp).connect(g).connect(ac.destination);
      src.start(t0);
      // tire chirp + chassis thump on the heavier hits
      tone(heavy ? 170 : 240, 0.07, Math.min(0.2, severity * 0.02), 'triangle', 0.01);
      if (heavy) tone(95, 0.16, 0.22, 'sine', 0.01);
    } catch {
      /* audio is best-effort */
    }
  },
  /** Wall contact: a scrape or thud whose weight follows the severity. */
  wallHit(severity = 1) {
    const ac = ensure();
    if (!ac) return;
    try {
      const t0 = ac.currentTime;
      const heavy = severity > 3.5;
      const len = Math.floor(ac.sampleRate * (heavy ? 0.28 : 0.16));
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = heavy ? 'lowpass' : 'bandpass';
      bp.frequency.value = heavy ? 900 : 1400;
      bp.Q.value = 1.2;
      const g = ac.createGain();
      g.gain.setValueAtTime(Math.min(0.5, 0.1 + severity * 0.05), t0);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + len / ac.sampleRate + 0.05);
      src.connect(bp).connect(g).connect(ac.destination);
      src.start(t0);
      if (heavy) tone(120, 0.12, 0.2, 'sine', 0.01); // body thump
    } catch {
      /* audio is best-effort */
    }
  },
  /** Head-on crash: the big layered slam + tearing metal. */
  crash() {
    const ac = ensure();
    if (!ac) return;
    try {
      const t0 = ac.currentTime;
      // long debris noise sweep
      const len = Math.floor(ac.sampleRate * 0.7);
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      const src = ac.createBufferSource();
      src.buffer = buf;
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2600, t0);
      lp.frequency.exponentialRampToValueAtTime(120, t0 + 0.7);
      const g1 = ac.createGain();
      g1.gain.setValueAtTime(0.55, t0);
      g1.gain.exponentialRampToValueAtTime(0.001, t0 + 0.75);
      src.connect(lp).connect(g1).connect(ac.destination);
      src.start(t0);
      // sub drop
      const osc = ac.createOscillator();
      const g2 = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, t0);
      osc.frequency.exponentialRampToValueAtTime(30, t0 + 0.8);
      g2.gain.setValueAtTime(0.45, t0);
      g2.gain.exponentialRampToValueAtTime(0.001, t0 + 0.85);
      osc.connect(g2).connect(ac.destination);
      osc.start(t0);
      osc.stop(t0 + 0.9);
      // tearing metal: falling sawtooth clangs
      [840, 620, 470, 330].forEach((f, i) => tone(f, 0.1, 0.1, 'sawtooth', 0.08 + i * 0.07));
    } catch {
      /* audio is best-effort */
    }
  },
  checkpoint() { tone(880, 0.07, 0.13, 'triangle'); },
  lap() { tone(784, 0.1, 0.14, 'triangle'); tone(1046, 0.16, 0.14, 'triangle', 0.09); },
  roundEnd() { tone(523, 0.12, 0.14, 'triangle'); tone(659, 0.12, 0.14, 'triangle', 0.12); tone(784, 0.25, 0.15, 'triangle', 0.24); },
  win() {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.16, 0.15, 'triangle', i * 0.13));
  },
};
