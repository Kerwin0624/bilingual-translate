// 把 dist-safari 的产物同步到 Xcode 工程的扩展资源目录
import { cp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'dist-safari');
const dest = path.join(root, 'safari/BilingualTranslate/BilingualTranslate Extension/Resources');

await rm(dest, { recursive: true, force: true });
await cp(src, dest, { recursive: true });
console.log('synced to', dest);
