// fetch-shop-assets: self-provisions the shop's wearable GLB models.
//
// The 56 item models are Sketchfab downloads that are too large and too
// binary for casual commits, so a fresh checkout starts WITHOUT them and
// this script pulls the missing ones (idempotent: existing files are left
// alone, so a warm checkout adds ~0 ms) from the public asset bundle.
// npm start runs it first; override the source with MGM_ASSETS_URL.
//
// The script never fails the start: a missing asset only means the shop's
// try-on shows nothing for that item until the file exists (the client
// logs a warning and carries on). Re-run `node scripts/fetch-shop-assets.mjs`
// any time to fill the gaps.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CATALOG = path.join(ROOT, 'client', 'assets', 'shop', 'catalog.json');
const DEST_DIR = path.join(ROOT, 'client', 'assets', 'shop');
const DEFAULT_BUNDLE = 'https://mgm-shop-assets-wlt5.zai-ai.site';

const bundle = process.env.MGM_ASSETS_URL || DEFAULT_BUNDLE;

const CONCURRENCY = 8;
const MIN_BYTES = 2048; // a real GLB is far bigger; catches HTML error pages

async function download(file) {
  const res = await fetch(`${bundle}/${file}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < MIN_BYTES) throw new Error(`only ${buf.length} bytes`);
  const target = path.join(DEST_DIR, file);
  await fs.promises.writeFile(target, buf);
  return buf.length;
}

async function main() {
  if (!fs.existsSync(CATALOG)) {
    console.log('[shop-assets] catalog.json not found; nothing to fetch.');
    return;
  }
  const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const names = [...new Set((catalog.items || [])
    .map((it) => (it.file || '').split('/').pop())
    .filter((n) => n && n.endsWith('.glb')))];
  const missing = names.filter((n) => !fs.existsSync(path.join(DEST_DIR, n)));
  if (!missing.length) {
    console.log(`[shop-assets] all ${names.length} shop models present; nothing to do.`);
    return;
  }
  console.log(`[shop-assets] ${missing.length} of ${names.length} shop models missing; downloading from ${bundle}`);
  let done = 0;
  let failed = [];
  const queue = [...missing];
  async function worker() {
    for (;;) {
      const name = queue.shift();
      if (!name) return;
      try {
        const bytes = await download(name);
        done++;
        console.log(`[shop-assets]   ${name} (${(bytes / 1024).toFixed(0)} KB)`);
      } catch (err) {
        failed.push(name);
        console.warn(`[shop-assets]   ${name} FAILED: ${err.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (failed.length) {
    console.warn(`[shop-assets] ${failed.length} models could not be downloaded (${failed.join(', ')}).`);
    console.warn('[shop-assets] the shop will run without them; run `node scripts/fetch-shop-assets.mjs` later to retry.');
  } else {
    console.log(`[shop-assets] fetched all ${done} models.`);
  }
}

main().catch((err) => console.warn('[shop-assets] unexpected problem:', err.message));
