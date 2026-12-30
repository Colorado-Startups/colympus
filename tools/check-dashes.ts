#!/usr/bin/env node
// Fail on Unicode em dashes or spaced en dashes in tracked text files.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'generated', '__pycache__']);
const EXTS = new Set([
  '.md', '.mjs', '.js', '.ts', '.mts', '.rs', '.toml', '.json', '.jsonc',
  '.yml', '.yaml', '.html', '.css', '.py', '.sh', '.xml', '.plist',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (EXTS.has(ext) || entry.name === 'NOTICE' || entry.name === 'LICENSE') {
        out.push(full);
      }
    }
  }
  return out;
}

function main(): number {
  const hits: string[] = [];
  for (const file of walk(ROOT)) {
    const base = path.basename(file);
    if (base === 'check-dashes.ts' || base === 'worker-configuration.d.ts') continue;
    const rel = path.relative(ROOT, file);
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (line.includes('\u2014') || line.includes(' \u2013 ')) {
        hits.push(`${rel}:${i + 1}`);
      }
    }
  }
  if (hits.length > 0) {
    process.stderr.write(`Dash check failed: ${hits.join(', ')}\n`);
    return 1;
  }
  process.stdout.write('check-dashes: 0 finding(s)\n');
  return 0;
}

process.exitCode = main();
