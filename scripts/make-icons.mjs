import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'src/icons');
const svg = path.join(out, 'icon.svg');
const tmp = path.join(out, '.tmp');
mkdirSync(tmp, { recursive: true });

const rendered = path.join(tmp, 'icon.svg.png');
try {
  execFileSync('qlmanage', ['-t', '-s', '512', '-o', tmp, svg], { stdio: 'ignore' });
} catch {}
if (!existsSync(rendered)) {
  execFileSync('sips', ['-s', 'format', 'png', svg, '--out', rendered], { stdio: 'ignore' });
}
for (const size of [16, 32, 48, 128]) {
  execFileSync('sips', ['-z', String(size), String(size), rendered, '--out', path.join(out, `icon-${size}.png`)], { stdio: 'ignore' });
}
rmSync(tmp, { recursive: true, force: true });
console.log('icons written to src/icons');
