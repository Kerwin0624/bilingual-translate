import { build, context } from 'esbuild';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const e2e = process.argv.includes('--e2e');
const safari = process.argv.includes('--safari');
const watch = process.argv.includes('--watch');
const outdir = path.join(root, safari ? 'dist-safari' : e2e ? 'dist-e2e' : 'dist');

async function copyStatic() {
  await mkdir(outdir, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(root, 'src/manifest.json'), 'utf8'));
  if (e2e) {
    manifest.host_permissions = [...(manifest.host_permissions ?? []), 'http://127.0.0.1/*', 'http://localhost/*'];
  }
  if (safari) {
    // Safari 不支持模块类型后台，也不支持键盘快捷键（iOS 没有键盘命令）
    if (manifest.background) delete manifest.background.type;
    delete manifest.commands;
  }
  await writeFile(path.join(outdir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  for (const [from, to] of [
    ['src/content/content.css', 'content.css'],
    ['src/options/options.html', 'options.html'],
    ['src/options/options.css', 'options.css'],
  ]) {
    await cp(path.join(root, from), path.join(outdir, to));
  }
  const icons = path.join(root, 'src/icons');
  if (existsSync(icons)) await cp(icons, path.join(outdir, 'icons'), { recursive: true });
}

const shared = {
  bundle: true,
  target: ['chrome120'],
  sourcemap: e2e ? 'inline' : false,
  minify: !e2e && !watch,
  logLevel: 'info',
};

await copyStatic();
if (watch) {
  const ctx = await context({ ...shared, format: 'esm', entryPoints: { background: path.join(root, 'src/background/index.ts'), options: path.join(root, 'src/options/options.ts') }, outdir });
  const ctx2 = await context({ ...shared, format: 'iife', entryPoints: { content: path.join(root, 'src/content/index.ts') }, outdir });
  await ctx.watch();
  await ctx2.watch();
  console.log('watching…');
} else {
  await build({ ...shared, format: 'esm', entryPoints: { background: path.join(root, 'src/background/index.ts'), options: path.join(root, 'src/options/options.ts') }, outdir });
  await build({ ...shared, format: 'iife', entryPoints: { content: path.join(root, 'src/content/index.ts') }, outdir });
}
