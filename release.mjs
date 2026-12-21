// Bumps the ?v= cache-busting stamp on every script and stylesheet in index.html. Run before committing a release:
//   node release.mjs
import { readFileSync, writeFileSync } from 'node:fs';
const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 12);
const f = 'index.html', s = readFileSync(f, 'utf8');
writeFileSync(f, s.replace(/\?v=[\w]+/g, `?v=${stamp}`));
console.log('index.html stamped', stamp);
