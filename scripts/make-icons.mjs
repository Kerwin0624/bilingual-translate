// 从透明底母版生成扩展需要的各尺寸图标
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const master = path.join(root, 'src/icons/icon-master.png');
for (const size of [16, 32, 48, 128]) {
  execFileSync('sips', ['-z', String(size), String(size), master, '--out', path.join(root, `src/icons/icon-${size}.png`)], { stdio: 'ignore' });
}
console.log('icons written to src/icons');
