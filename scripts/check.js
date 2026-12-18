/* Syntax-check every .js file in the repo (server + client). Run: npm run check */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      if (f !== 'node_modules' && f !== '.git') walk(p);
    } else if (p.endsWith('.js')) {
      targets.push(p);
    }
  }
})(root);

let fail = 0;
for (const p of targets) {
  const r = spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' });
  if (r.status !== 0) {
    fail++;
    console.error('FAIL', path.relative(root, p));
    console.error(r.stderr);
  } else {
    console.log('ok  ', path.relative(root, p));
  }
}
console.log(fail ? `\n${fail} file(s) FAILED` : `\nAll ${targets.length} files OK`);
process.exit(fail ? 1 : 0);
