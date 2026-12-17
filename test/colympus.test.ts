// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AI_CLIENTS } from '@colorado-startups/character-kit/registry';
import { exportTeammatePack, wireClientConfig } from '../cli/colympus-connect.ts';
import { CHARACTERS, ENDOWED_XP, FEATURED_OSS_CLIENT_ID, getSampleReply } from '../roster/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('roster defines all 10 mythical teammates, Hermes #1, and 512px portraits', () => {
  assert.equal(CHARACTERS.length, 10);
  assert.equal(FEATURED_OSS_CLIENT_ID, 'hermes');
  assert.equal(ENDOWED_XP, 850);

  const expectedSlugs = [
    'assistwen',
    'calendriel',
    'gameia',
    'guildalf',
    'leaderbeard',
    'legallas',
    'linken',
    'perkules',
    'resourzeus',
    'webseidon',
  ];
  assert.deepEqual(
    CHARACTERS.map((c) => c.slug),
    expectedSlugs,
  );

  for (const character of CHARACTERS) {
    const avatarPath = join(ROOT, 'ui', character.avatar.replace('./', ''));
    assert.equal(existsSync(avatarPath), true, `Missing portrait for ${character.slug}`);
    assert.ok(character.sampleQuests.length >= 2);
    assert.ok(character.handoffTargets.length >= 2);
    assert.ok(getSampleReply(character.slug, '').includes('Sample Mode'));
  }
});

test('wizard registry keeps Hermes first and excludes OpenBot and Cherry Studio', () => {
  assert.equal(AI_CLIENTS.length, 19);
  assert.equal(AI_CLIENTS[0]?.id, 'hermes');
  const ids = new Set(AI_CLIENTS.map((c) => c.id));
  assert.equal(ids.has('openbot'), false);
  assert.equal(ids.has('cherry-studio'), false);
});

test('public OSS repository contains zero Store prices or Store IAP SKUs and enforces strict CSP', () => {
  const indexHtml = readFileSync(join(ROOT, 'ui', 'dist', 'index.html'), 'utf8');
  const approveHtml = readFileSync(join(ROOT, 'ui', 'dist', 'approve.html'), 'utf8');
  for (const html of [indexHtml, approveHtml]) {
    assert.match(html, /default-src 'self'/);
    assert.match(html, /base-uri 'none'/);
    assert.match(html, /form-action 'none'/);
    assert.equal(/'unsafe-inline'|'unsafe-eval'/.test(html), false);
    assert.equal(/<script(?![^>]*\ssrc=)/i.test(html), false);
  }

  for (const rel of [
    'package.json',
    'README.md',
    'docs/wiki/Home.md',
    'roster/characters.json',
    'ui/index.html',
    'ui/dist/main.js',
    'desktop-linux/src-tauri/src/lib.rs',
    'desktop-linux/src-tauri/tauri.conf.json',
  ]) {
    const content = readFileSync(join(ROOT, rel), 'utf8');
    assert.equal(
      /\$[1-9]\d+\.\d{2}/.test(content),
      false,
      `Unexpected commercial pricing string in ${rel}`,
    );
    assert.equal(
      /StoreKit2|WinRtStore|Colorado-Startups\/[a-z0-9-]+-app/i.test(content),
      false,
      `Unexpected private store reference in ${rel}`,
    );
  }

  const libRs = readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'src', 'lib.rs'), 'utf8');
  assert.ok(libRs.includes('EntitlementsMode::AlwaysUnlocked'));
  assert.ok(libRs.includes('.oss"'));

  for (const forbidden of [
    'desktop-linux/src-tauri/icons/icon.icns',
    'desktop-linux/src-tauri/icons/icon.ico',
    'desktop-linux/src-tauri/Entitlements.plist',
    'desktop-linux/src-tauri/windows',
  ]) {
    assert.equal(existsSync(join(ROOT, forbidden)), false, `Store artifact must stay private: ${forbidden}`);
  }
});

test('Tier 5 CLI auto-wirer writes and removes Hermes YAML config and exports Teammate Pack ZIP', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-cli-'));
  try {
    const cfgPath = join(dir, 'config.yaml');
    const writeRes = wireClientConfig({
      clientId: 'hermes',
      characterSlug: 'legallas',
      mcpUrl: 'https://legallas.example.workers.dev/mcp',
      filePath: cfgPath,
    });
    assert.equal(writeRes.changed, true);
    const yaml = readFileSync(cfgPath, 'utf8');
    assert.ok(yaml.includes('mcp_servers:'));
    assert.ok(yaml.includes('legallas:'));
    assert.ok(yaml.includes('https://legallas.example.workers.dev/mcp'));

    const rmRes = wireClientConfig({
      clientId: 'hermes',
      characterSlug: 'legallas',
      mcpUrl: 'https://legallas.example.workers.dev/mcp',
      filePath: cfgPath,
      remove: true,
    });
    assert.equal(rmRes.changed, true);
    assert.equal(readFileSync(cfgPath, 'utf8').includes('legallas:'), false);

    const exported = exportTeammatePack({
      characterSlug: 'webseidon',
      mcpUrl: 'https://webseidon.example.workers.dev/mcp',
      outDir: join(dir, 'packs'),
    });
    assert.equal(existsSync(exported.zipPath), true);
    assert.equal(exported.pack.agentJson.schemaVersion, 'a2a/1.0');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compiled dist-pkg binary works via symlink and dist-pkg/roster.mjs loads all 10 teammates', async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-bin-'));
  try {
    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
    assert.equal(existsSync(binPath), true);

    const symlinkPath = join(dir, 'colympus-connect');
    symlinkSync(binPath, symlinkPath);

    const cfgPath = join(dir, 'hermes.yaml');
    const out = execFileSync(
      symlinkPath,
      [
        '--character',
        'legallas',
        '--mcp-url',
        'https://legallas.coloradostartups.workers.dev/mcp',
        '--client',
        'hermes',
        '--config-path',
        cfgPath,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(out.split('Updated').length - 1, 1, 'CLI must execute exactly once per invocation');
    assert.ok(readFileSync(cfgPath, 'utf8').includes('https://legallas.coloradostartups.workers.dev/mcp'));

    const rosterMod = await import(pathToFileURL(join(ROOT, 'dist-pkg', 'roster.mjs')).href);
    assert.equal(rosterMod.CHARACTERS.length, 10);
    assert.equal(rosterMod.FEATURED_OSS_CLIENT_ID, 'hermes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('clipHistoryContent caps multibyte UTF-8 replies safely under the 32 KiB limit', async () => {
  const { clipHistoryContent, utf8ByteLength } = await import('../ui/src-ts/desk.ts');
  const emojiStorm = '🦀'.repeat(12000);
  assert.equal(utf8ByteLength(emojiStorm), 48000);
  const clipped = clipHistoryContent(emojiStorm);
  assert.ok(utf8ByteLength(clipped) <= 16000);
  assert.ok(utf8ByteLength(clipped) < 32768);
});
