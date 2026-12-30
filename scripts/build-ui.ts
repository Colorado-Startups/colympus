#!/usr/bin/env node
import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const ROOT: string = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UI_DIR: string = join(ROOT, 'ui');
const DIST_DIR: string = join(UI_DIR, 'dist');
const PKG_DIST_DIR: string = join(ROOT, 'dist-pkg');

rmSync(DIST_DIR, { recursive: true, force: true });
rmSync(PKG_DIST_DIR, { recursive: true, force: true });
mkdirSync(join(DIST_DIR, 'avatars'), { recursive: true });
mkdirSync(join(DIST_DIR, 'models'), { recursive: true });
mkdirSync(join(DIST_DIR, 'roster'), { recursive: true });
mkdirSync(PKG_DIST_DIR, { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [
      join(UI_DIR, 'src-ts', 'main.ts'),
      join(UI_DIR, 'src-ts', 'approve.ts'),
    ],
    outdir: DIST_DIR,
    bundle: true,
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    format: 'esm',
    target: ['es2022'],
    platform: 'browser',
    sourcemap: false,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [join(ROOT, 'cli', 'bin.ts')],
    outfile: join(PKG_DIST_DIR, 'colympus-connect.mjs'),
    bundle: true,
    format: 'esm',
    target: ['node24'],
    platform: 'node',
    external: ['@colorado-startups/ai-application-connectors', '@colorado-startups/ai-application-connectors/*', '@colorado-startups/character-kit', '@colorado-startups/character-kit/*', 'node:*'],
    banner: { js: '#!/usr/bin/env node' },
    sourcemap: false,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [join(ROOT, 'cli', 'colympus-connect.ts')],
    outfile: join(PKG_DIST_DIR, 'index.mjs'),
    bundle: true,
    format: 'esm',
    target: ['node24'],
    platform: 'node',
    external: ['@colorado-startups/ai-application-connectors', '@colorado-startups/ai-application-connectors/*', '@colorado-startups/character-kit', '@colorado-startups/character-kit/*', 'node:*'],
    sourcemap: false,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [join(ROOT, 'roster', 'index.ts')],
    outfile: join(PKG_DIST_DIR, 'roster.mjs'),
    bundle: true,
    format: 'esm',
    target: ['node24'],
    platform: 'node',
    external: ['@colorado-startups/ai-application-connectors', '@colorado-startups/ai-application-connectors/*', '@colorado-startups/character-kit', '@colorado-startups/character-kit/*', 'node:*'],
    sourcemap: false,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [join(ROOT, 'runtime', 'local-mcp.ts')],
    outfile: join(PKG_DIST_DIR, 'local-mcp.mjs'),
    bundle: true,
    format: 'esm',
    target: ['node26'],
    platform: 'node',
    external: ['@colorado-startups/ai-application-connectors', '@colorado-startups/ai-application-connectors/*', '@colorado-startups/character-kit', '@colorado-startups/character-kit/*', 'node:*'],
    sourcemap: false,
    logLevel: 'silent',
  }),
  esbuild.build({
    entryPoints: [join(ROOT, 'worker', 'src', 'dispatcher.ts')],
    outfile: join(PKG_DIST_DIR, 'hub-dispatcher.mjs'),
    bundle: true,
    format: 'esm',
    target: ['es2022'],
    platform: 'neutral',
    mainFields: ['module', 'main'],
    external: ['@colorado-startups/ai-application-connectors', '@colorado-startups/ai-application-connectors/*', '@colorado-startups/character-kit', '@colorado-startups/character-kit/*'],
    sourcemap: false,
    logLevel: 'silent',
  }),
]);

chmodSync(join(PKG_DIST_DIR, 'colympus-connect.mjs'), 0o755);

for (const asset of ['index.html', 'approve.html', 'styles.css']) {
  copyFileSync(join(UI_DIR, asset), join(DIST_DIR, asset));
}
copyFileSync(join(ROOT, 'roster', 'characters.json'), join(DIST_DIR, 'roster', 'characters.json'));

for (const file of readdirSync(join(UI_DIR, 'avatars'))) {
  if (file.endsWith('.png')) {
    copyFileSync(join(UI_DIR, 'avatars', file), join(DIST_DIR, 'avatars', file));
  }
}

for (const file of readdirSync(join(UI_DIR, 'models'))) {
  if (file.endsWith('.glb')) {
    copyFileSync(join(UI_DIR, 'models', file), join(DIST_DIR, 'models', file));
  }
}

process.stdout.write('build-ui: built ui/dist and dist-pkg successfully\n');
