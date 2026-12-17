#!/usr/bin/env node
import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIR = join(ROOT, 'ui');
const DIST_DIR = join(UI_DIR, 'dist');

rmSync(DIST_DIR, { recursive: true, force: true });
mkdirSync(join(DIST_DIR, 'avatars'), { recursive: true });
mkdirSync(join(DIST_DIR, 'roster'), { recursive: true });

await esbuild.build({
  entryPoints: [
    join(UI_DIR, 'src-ts', 'main.ts'),
    join(UI_DIR, 'src-ts', 'approve.ts'),
  ],
  outdir: DIST_DIR,
  bundle: true,
  format: 'esm',
  target: ['es2022'],
  platform: 'browser',
  sourcemap: false,
  logLevel: 'silent',
});

for (const asset of ['index.html', 'approve.html', 'styles.css']) {
  copyFileSync(join(UI_DIR, asset), join(DIST_DIR, asset));
}
copyFileSync(join(ROOT, 'roster', 'characters.json'), join(DIST_DIR, 'roster', 'characters.json'));

for (const file of readdirSync(join(UI_DIR, 'avatars'))) {
  if (file.endsWith('.png')) {
    copyFileSync(join(UI_DIR, 'avatars', file), join(DIST_DIR, 'avatars', file));
  }
}

process.stdout.write('build-ui: built ui/dist successfully\n');
