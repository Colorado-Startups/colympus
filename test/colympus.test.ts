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

class FakeElement {
  tagName: string;
  id = '';
  className = '';
  type = '';
  textContent = '';
  value = '';
  placeholder = '';
  title = '';
  disabled = false;
  hidden = false;
  checked = false;
  scrollTop = 0;
  scrollHeight = 0;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeElement[] = [];
  listeners = new Map<string, Array<(ev?: unknown) => unknown>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  appendChild(child: FakeElement): FakeElement {
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }

  setAttribute(name: string, val: string): void {
    this.attributes[name] = val;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  addEventListener(event: string, fn: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
  }

  dispatch(event: string, ev?: unknown): void {
    for (const fn of this.listeners.get(event) ?? []) {
      fn(ev);
    }
  }

  focus(): void {}

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }
}

function createFakeDom(ids: string[]) {
  const byId = new Map<string, FakeElement>();
  for (const id of ids) {
    const el = new FakeElement('div');
    el.id = id;
    byId.set(id, el);
  }
  const summaryEl = new FakeElement('summary');
  const doc = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: (sel: string) => (sel === '#otherHostsDrawer summary' ? summaryEl : null),
  };
  return { byId, doc, summaryEl };
}

test('wizard validates MCP endpoints, disables copy until valid, and copies exact Hermes CLI/YAML', async () => {
  const { buildValidatedRecipes, renderWizardForCharacter } = await import('../ui/src-ts/wizard.ts');
  const character = CHARACTERS[0];

  assert.throws(() => buildValidatedRecipes(character, '', 'hermes'));
  assert.throws(() => buildValidatedRecipes(character, 'http://legallas.workers.dev/mcp', 'hermes'));
  assert.throws(() => buildValidatedRecipes(character, 'https://user:pass@legallas.workers.dev/mcp', 'hermes'));
  assert.throws(() => buildValidatedRecipes(character, 'https://example.com/mcp', 'hermes'));
  assert.throws(() => buildValidatedRecipes(character, 'https://demo.example.org/mcp', 'hermes'));

  const ok = buildValidatedRecipes(character, 'https://assistwen.coloradostartups.workers.dev/mcp', 'hermes');
  assert.equal(ok.validUrl, 'https://assistwen.coloradostartups.workers.dev/mcp');
  assert.equal(ok.featuredRecipe.id, 'hermes');

  const dom = createFakeDom([
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'featuredHostCard',
    'otherHostsList',
  ]);
  const copied: string[] = [];
  const prevDoc = globalThis.document;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    },
    configurable: true,
  });

  try {
    renderWizardForCharacter(character, 'hermes');
    const urlInput = dom.byId.get('wizardMcpUrlInput')!;
    const statusEl = dom.byId.get('wizardUrlStatus')!;
    const featured = dom.byId.get('featuredHostCard')!;

    assert.equal(statusEl.dataset.state, 'empty');
    assert.equal(urlInput.getAttribute('aria-invalid'), 'false');
    const emptyButtons = featured.findAll((el) => el.tagName === 'BUTTON');
    assert.ok(emptyButtons.length >= 2);
    assert.ok(emptyButtons.every((b) => b.disabled));

    urlInput.value = 'http://insecure.local/mcp';
    urlInput.dispatch('input');
    assert.equal(statusEl.dataset.state, 'error');
    assert.equal(urlInput.getAttribute('aria-invalid'), 'true');
    const invalidButtons = featured.findAll((el) => el.tagName === 'BUTTON');
    assert.ok(invalidButtons.every((b) => b.disabled));

    urlInput.value = 'https://assistwen.coloradostartups.workers.dev/mcp';
    urlInput.dispatch('input');
    assert.equal(statusEl.dataset.state, 'valid');
    assert.equal(urlInput.getAttribute('aria-invalid'), 'false');

    const validButtons = featured.findAll((el) => el.tagName === 'BUTTON');
    assert.ok(validButtons.length >= 2);
    assert.ok(validButtons.every((b) => !b.disabled));

    const cliBtn = validButtons.find((b) => b.textContent === 'Copy CLI');
    const yamlBtn = validButtons.find((b) => b.textContent === 'Copy YAML');
    assert.ok(cliBtn && yamlBtn);

    cliBtn.dispatch('click');
    yamlBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));

    assert.equal(copied[0], ok.featuredRecipe.remoteCli);
    assert.equal(copied[1], ok.featuredRecipe.remoteConfig);
    assert.equal(cliBtn.textContent, 'Copied');
    assert.equal(yamlBtn.textContent, 'Copied');

    const otherList = dom.byId.get('otherHostsList')!;
    const portalRows = otherList.children.filter(
      (row) => row.children[0]?.children[0]?.textContent?.startsWith('OpenHands')
        || row.children[0]?.children[0]?.textContent?.startsWith('Microsoft 365 Copilot'),
    );
    assert.equal(portalRows.length, 2);
    for (const row of portalRows) {
      const btn = row.children[0].children[1];
      assert.equal(btn.textContent, 'Copy URL');
      btn.dispatch('click');
    }
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(copied[2], ok.validUrl);
    assert.equal(copied[3], ok.validUrl);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
    if (prevNav) {
      Object.defineProperty(globalThis, 'navigator', prevNav);
    }
  }
});

test('desk syncProviderUi resets defaults across all providers and preserves per-provider custom models', async () => {
  const { DEFAULT_MODEL_BY_PROVIDER, initDesk, resolveModelForProvider } = await import('../ui/src-ts/desk.ts');
  assert.equal(DEFAULT_MODEL_BY_PROVIDER.ollama_local, 'llama3.2');
  assert.equal(DEFAULT_MODEL_BY_PROVIDER.anthropic, 'claude-sonnet-4-5');
  assert.equal(DEFAULT_MODEL_BY_PROVIDER.openai, 'gpt-5-mini');
  assert.equal(DEFAULT_MODEL_BY_PROVIDER.gemini, 'gemini-2.5-flash');
  assert.ok(DEFAULT_MODEL_BY_PROVIDER.openrouter.includes('/'));

  const custom = new Map([['ollama_local' as const, 'qwen3:8b']]);
  assert.equal(resolveModelForProvider('ollama_local', custom), 'qwen3:8b');
  assert.equal(resolveModelForProvider('openai', custom), 'gpt-5-mini');

  const dom = createFakeDom([
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'cloudConsentCheck',
    'byokKeyInput',
    'saveKeyBtn',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ]);
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const modelInput = dom.byId.get('deskModelInput')!;
    providerSelect.value = 'ollama_local';

    initDesk({ ipc: null, initialCharacter: CHARACTERS[0], initialUnlocked: true });
    assert.equal(modelInput.value, 'llama3.2');

    providerSelect.value = 'openai';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, 'gpt-5-mini');

    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, 'llama3.2');

    providerSelect.value = 'openrouter';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, DEFAULT_MODEL_BY_PROVIDER.openrouter);

    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    modelInput.value = 'qwen3:8b';
    modelInput.dispatch('input');

    providerSelect.value = 'gemini';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, 'gemini-2.5-flash');

    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, 'qwen3:8b');
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
    if (prevWin) {
      Object.defineProperty(globalThis, 'window', prevWin);
    } else {
      delete (globalThis as { window?: Window }).window;
    }
  }
});
