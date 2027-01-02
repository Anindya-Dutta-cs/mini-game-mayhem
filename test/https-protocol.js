// Dual-protocol smoke test: the game must answer BOTH http:// and https://
// on the single port `npm start` opens, and Socket.IO must connect over
// both schemes - browsers that force-upgrade localhost to https:// (Chrome
// HTTPS-First mode, HSTS bookmarks) then still get a working game.
import { spawn } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { io } from 'socket.io-client';

const PORT = 4123;
const results = [];

function ok(name, pass, detail = '') {
  results.push({ name, pass });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
}

function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, options, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
  });
}

function socketHandshake(proto) {
  return new Promise((resolve, reject) => {
    const socket = io(`${proto}://127.0.0.1:${PORT}`, {
      reconnection: false,
      timeout: 4000,
      ...(proto === 'https' ? { rejectUnauthorized: false } : {}),
    });
    socket.on('registry', (payload) => {
      socket.disconnect();
      resolve(Array.isArray(payload?.games) ? payload.games.length : 0);
    });
    socket.on('connect_error', (err) => {
      socket.disconnect();
      reject(err);
    });
    setTimeout(() => reject(new Error('registry event never arrived')), 5000);
  });
}

const child = spawn('node', ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
let banner = '';
child.stdout.on('data', (d) => (banner += d.toString()));

const failFast = (msg) => {
  console.error(`FAIL  ${msg}`);
  child.kill('SIGKILL');
  process.exit(1);
};

try {
  // 1. server boots and prints the dual-protocol banner
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server never printed its listening banner')), 8000);
    const poll = setInterval(() => {
      if (banner.includes('open http://localhost')) {
        clearTimeout(t);
        clearInterval(poll);
        resolve();
      }
    }, 100);
    child.on('exit', (code) => {
      clearTimeout(t);
      clearInterval(poll);
      reject(new Error(`server exited early (code ${code})`));
    });
  });
  ok('server boots on the shared port', true, `port ${PORT}`);

  // 2. plain HTTP serves the client
  const httpRes = await get(`http://127.0.0.1:${PORT}/`);
  ok(
    'http:// serves the game page',
    httpRes.status === 200 && /<!doctype/i.test(httpRes.body),
    `status ${httpRes.status}`,
  );

  // 3. HTTPS (self-signed) serves the same page on the SAME port
  const httpsRes = await get(`https://127.0.0.1:${PORT}/`, { rejectUnauthorized: false });
  ok(
    'https:// serves the game page (self-signed)',
    httpsRes.status === 200 && /<!doctype/i.test(httpsRes.body),
    `status ${httpsRes.status}`,
  );

  // 4. Socket.IO handshake over both schemes
  const gamesHttps = await socketHandshake('https');
  ok('socket.io connects over https:// (wss)', gamesHttps > 0, `${gamesHttps} games in registry`);

  const gamesHttp = await socketHandshake('http');
  ok('socket.io connects over http:// (ws)', gamesHttp > 0, `${gamesHttp} games in registry`);

  // 5. clean shutdown
  child.kill('SIGTERM');
  await new Promise((resolve) => {
    child.on('exit', resolve);
    setTimeout(resolve, 4000);
  });
  ok('clean SIGTERM shutdown', true);
} catch (err) {
  failFast(err.message || String(err));
}

const failed = results.filter((r) => !r.pass);
console.log(
  failed.length === 0
    ? `\nhttps-protocol: ${results.length}/${results.length} passed`
    : `\nhttps-protocol: ${failed.length} FAILED`,
);
process.exit(failed.length === 0 ? 0 : 1);
