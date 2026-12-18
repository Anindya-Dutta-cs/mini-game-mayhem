// Server-authoritative movement: input vectors in, positions out.
// The client predicts locally and softly reconciles to these positions.

const JUMP_SPEED = 7.5;
const GRAVITY = 22;

function clamp01(v) {
  return Math.max(-1.5, Math.min(1.5, v));
}

// Advance one player by dt using their current input {mx, mz, j}.
export function step(p, dt, bounds) {
  if (!p.alive || p.spec) {
    p.moving = false;
    return;
  }
  let mx = clamp01(p.input.mx || 0);
  let mz = clamp01(p.input.mz || 0);
  const len = Math.hypot(mx, mz);
  if (len > 0.01) {
    if (len > 1) {
      mx /= len;
      mz /= len;
    }
    p.x += mx * p.speed * dt;
    p.z += mz * p.speed * dt;
    p.yaw = Math.atan2(mx, mz);
    p.moving = true;
  } else {
    p.moving = false;
  }

  // Jump: one-shot flag consumed here.
  if (p.input.j) {
    p.input.j = false;
    if (p.onGround) {
      p.vy = JUMP_SPEED;
      p.onGround = false;
    }
  }
  if (!p.onGround) {
    p.vy -= GRAVITY * dt;
    p.y += p.vy * dt;
    if (p.y <= 0) {
      p.y = 0;
      p.vy = 0;
      p.onGround = true;
    }
  }

  applyBounds(p, bounds);
}

export function applyBounds(p, bounds) {
  if (!bounds) return;
  if (bounds.kind === 'circle') {
    const d = Math.hypot(p.x, p.z);
    if (d > bounds.r) {
      p.x = (p.x / d) * bounds.r;
      p.z = (p.z / d) * bounds.r;
    }
  } else if (bounds.kind === 'square') {
    const h = bounds.half;
    p.x = Math.max(-h, Math.min(h, p.x));
    p.z = Math.max(-h, Math.min(h, p.z));
  }
}

// Soft push-out between living players (hub and most games).
export function separate(players, r = 0.9, k = 0.5) {
  const list = players.filter((p) => p.alive && !p.spec);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      let dx = b.x - a.x;
      let dz = b.z - a.z;
      let d = Math.hypot(dx, dz);
      if (d < 1e-4) {
        const ang = Math.random() * Math.PI * 2;
        dx = Math.cos(ang);
        dz = Math.sin(ang);
        d = 1;
      }
      const min = r * 2;
      if (d < min) {
        const push = (min - d) * k;
        const nx = dx / d;
        const nz = dz / d;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
      }
    }
  }
}

// Circle vs AABB push-out, used by maze walls and snowball obstacles.
export function collideWalls(p, walls, r = 0.5) {
  for (const w of walls) {
    const dx = p.x - w.x;
    const dz = p.z - w.z;
    const px = Math.abs(dx) - (w.hx + r);
    const pz = Math.abs(dz) - (w.hz + r);
    if (px < 0 && pz < 0) {
      if (px > pz) {
        p.x = w.x + Math.sign(dx || 1) * (w.hx + r);
      } else {
        p.z = w.z + Math.sign(dz || 1) * (w.hz + r);
      }
    }
  }
}
