import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(path.join(root, 'src/manifest.json'), 'utf8')).version;
const out = path.join(root, `bilingual-translate-${version}.zip`);
execFileSync('zip', ['-r', '-q', out, 'dist'], { cwd: root });
console.log(out);
