// Socket.IO wrapper: one connection, ack helpers.
import { io } from 'socket.io-client';

export const socket = io(); // same-origin: served by the same Express server

export function once(event, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out waiting for "${event}"`)), timeout);
    socket.once(event, (data) => {
      clearTimeout(t);
      resolve(data);
    });
  });
}

// Emit with acknowledgement; always resolves with { ok, ... } style payloads.
export function emitAck(event, payload = {}, timeout = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ ok: false, error: 'The server did not answer. Is it running?' });
      }
    }, timeout);
    socket.timeout(timeout).emit(event, payload, (err, res) => {
      if (settled) return;
      settled = true;
      clearTimeout(fallback);
      resolve(err ? { ok: false, error: 'Connection problem, try again.' } : (res || { ok: false, error: 'Unknown error.' }));
    });
  });
}
