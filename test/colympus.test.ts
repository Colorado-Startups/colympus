// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { EntitlementSnapshot } from '@colorado-startups/character-kit/app';
import { AI_CLIENTS, getClient, renderClientRecipe } from '@colorado-startups/character-kit/registry';
import {
  buildTeamPack,
  exportTeammatePack,
  exportTeamPack,
  listSupportedAiClients,
  parseHeroManifest,
  removeBatchClients,
  resolveClientConfigPath,
  TEAM_PACK_FILE_NAME,
  TEAM_PACK_SCHEMA_VERSION,
  wireClientConfig,
  wireManifestClients,
} from '../cli/colympus-connect.ts';
import { CHARACTERS, ENDOWED_XP, FEATURED_OSS_CLIENT_ID, getSampleReply, ROSTER_MANIFEST, XP_PER_LEVEL } from '../roster/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('roster defines all 15 Hero Agents, Hermes #1, and 512px portraits', () => {
  assert.equal(CHARACTERS.length, 15);
  assert.equal(FEATURED_OSS_CLIENT_ID, 'hermes');
  assert.equal(ENDOWED_XP, 850);
  assert.equal(XP_PER_LEVEL, 500);

  const expectedSlugs = [
    'assistwen',
    'calendriel',
    'gameia',
    'guildalf',
    'leaderbeard',
    'legallas',
    'linken',
    'perkules',
    'knowstor',
    'webseidon',
    'magelin',
    'vidionys',
    'foloki',
    'songstrider',
    'vocalrie',
  ];
  assert.deepEqual(
    CHARACTERS.map((c) => c.slug),
    expectedSlugs,
  );

  for (const character of CHARACTERS) {
    const avatarPath = join(ROOT, 'ui', character.avatar.replace('./', ''));
    assert.equal(existsSync(avatarPath), true, `Missing portrait for ${character.slug}`);
    assert.ok(character.sampleQuests.length >= 2);
    assert.equal(character.sampleQuests[0]?.trigger, 'desk_turn');
    assert.equal(character.sampleQuests[1]?.trigger, 'handoff_complete');
    assert.ok(character.handoffTargets.length >= 2);
    assert.ok(getSampleReply(character.slug, '').includes('Sample Mode'));
  }
});

test('wizard registry keeps Hermes first and excludes OpenBot and Cherry Studio', () => {
  assert.equal(AI_CLIENTS.length, 33);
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
    const sanitizedForPrivateCheck = content.replaceAll(
      '@colorado-startups/ai-application-connectors',
      '',
    );
    assert.equal(
      /StoreKit2|WinRtStore|Colorado-Startups\/[a-z0-9-]+-app/i.test(sanitizedForPrivateCheck),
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
    assert.match(yaml, /^\s+url:\s+"https:\/\/legallas\.example\.workers\.dev\/mcp"$/m);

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

test('compiled dist-pkg binary works via symlink and dist-pkg/roster.mjs loads all 15 teammates', async () => {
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
    assert.match(readFileSync(cfgPath, 'utf8'), /^\s+url:\s+"https:\/\/legallas\.coloradostartups\.workers\.dev\/mcp"$/m);

    const rosterMod = await import(pathToFileURL(join(ROOT, 'dist-pkg', 'roster.mjs')).href);
    assert.equal(rosterMod.CHARACTERS.length, 15);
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

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    return child;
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

  clicked = false;

  focus(): void {}

  click(): void {
    this.clicked = true;
  }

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
  const created: FakeElement[] = [];
  const doc = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      created.push(el);
      return el;
    },
    querySelector: (sel: string) => (sel === '#otherHostsDrawer summary' ? summaryEl : null),
  };
  return { byId, created, doc, summaryEl };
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
      (row) => row.children[0]?.children[0]?.textContent?.startsWith('BoodleBox')
        || row.children[0]?.children[0]?.textContent?.startsWith('Microsoft Copilot'),
    );
    assert.equal(portalRows.length, 2);
    for (const row of portalRows) {
      const btn = row.children[0].children[2];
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

test('per-provider cloud BYOK consent remains isolated across provider switches', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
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
  const calls: Array<{ provider: string; cloudConsentGranted: boolean }> = [];
  const fakeIpc = {
    characterDeskChat: async (req: { provider: string; cloudConsentGranted: boolean }) => {
      calls.push({ provider: req.provider, cloudConsentGranted: req.cloudConsentGranted });
      return { reply: 'ok' };
    },
    secretSet: async () => {},
  };

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const consentCheck = dom.byId.get('cloudConsentCheck')!;
    const promptInput = dom.byId.get('deskPromptInput')!;
    const form = dom.byId.get('deskForm')!;

    providerSelect.value = 'anthropic';
    initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: CHARACTERS[0],
      initialUnlocked: true,
    });
    assert.equal(consentCheck.checked, false);

    consentCheck.checked = true;
    consentCheck.dispatch('change');
    promptInput.value = 'Review contract';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(calls[0], { provider: 'anthropic', cloudConsentGranted: true });

    providerSelect.value = 'openai';
    providerSelect.dispatch('change');
    assert.equal(consentCheck.checked, false);
    promptInput.value = 'Second prompt';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(calls[1], { provider: 'openai', cloudConsentGranted: false });

    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    assert.equal(consentCheck.checked, true);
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

test('byokConsentBox dynamically names selected cloud provider, API host, payload, revoke note, and privacy link', async () => {
  const { CLOUD_PRIVACY_POLICY_URL, CLOUD_PROVIDER_DISCLOSURES, initDesk } = await import('../ui/src-ts/desk.ts');
  const indexHtml = readFileSync(join(ROOT, 'ui', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="byokConsentCopy"'));
  assert.ok(indexHtml.includes('id="byokConsentCheckLabel"'));
  assert.ok(indexHtml.includes(CLOUD_PRIVACY_POLICY_URL));

  const dom = createFakeDom([
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'byokConsentCopy',
    'cloudConsentCheck',
    'byokConsentCheckLabel',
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
    const consentBox = dom.byId.get('byokConsentBox')!;
    const consentCopy = dom.byId.get('byokConsentCopy')!;
    const consentCheckLabel = dom.byId.get('byokConsentCheckLabel')!;

    providerSelect.value = 'sample';
    initDesk({ ipc: null, initialCharacter: CHARACTERS[0], initialUnlocked: true });
    assert.equal(consentBox.hidden, true);

    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    assert.equal(consentBox.hidden, true);

    const expected: Array<readonly [keyof typeof CLOUD_PROVIDER_DISCLOSURES, string, string]> = [
      ['anthropic', 'Anthropic', 'api.anthropic.com'],
      ['openai', 'OpenAI', 'api.openai.com'],
      ['gemini', 'Google Gemini', 'generativelanguage.googleapis.com'],
      ['openrouter', 'OpenRouter', 'openrouter.ai'],
    ];

    for (const [provider, vendorName, host] of expected) {
      providerSelect.value = provider;
      providerSelect.dispatch('change');
      assert.equal(consentBox.hidden, false, `${provider} should display consent box`);

      const copyText = consentCopy.children.map((child) => child.textContent).join('');
      assert.ok(copyText.includes(vendorName), `${provider} copy missing vendor name`);
      assert.ok(copyText.includes(host), `${provider} copy missing API host`);
      assert.ok(copyText.includes('prompts'), `${provider} copy missing prompts`);
      assert.ok(copyText.includes('active conversation history'), `${provider} copy missing history`);
      assert.ok(copyText.includes('teammate system instructions'), `${provider} copy missing system instructions`);
      assert.ok(copyText.includes('revoke consent at any time'), `${provider} copy missing revoke instruction`);

      const linkEl = consentCopy.findAll((el) => el.tagName === 'A')[0];
      assert.ok(linkEl, `${provider} copy missing Privacy Policy link`);
      assert.equal(linkEl.getAttribute('href'), CLOUD_PRIVACY_POLICY_URL);
      assert.equal(linkEl.getAttribute('target'), '_blank');
      assert.equal(linkEl.getAttribute('rel'), 'noopener noreferrer');

      assert.ok(consentCheckLabel.textContent.includes(vendorName));
      assert.ok(consentCheckLabel.textContent.includes(host));
      assert.ok(consentCheckLabel.textContent.includes('active conversation history'));
      assert.ok(consentCheckLabel.textContent.includes('teammate system instructions'));

      if (provider === 'openrouter') {
        assert.ok(copyText.includes('forwards this data to the upstream provider serving your selected model'));
        assert.ok(consentCheckLabel.textContent.includes('upstream provider serving my selected model'));
      } else {
        assert.equal(copyText.includes('upstream provider serving'), false);
        assert.equal(consentCheckLabel.textContent.includes('upstream provider serving'), false);
      }
    }

    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    assert.equal(consentBox.hidden, true);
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

test('recalled handoff restore swaps drafts without overwriting routing and preserves per-slug drafts', async () => {
  const {
    createHandoffDraftState,
    restoreRecalledHandoffDraft,
    saveCharacterHandoffDraft,
  } = await import('../ui/src-ts/handoff-state.ts');

  const state = createHandoffDraftState({
    recalledDrafts: [
      { id: 'draft-a', from: 'assistwen', to: 'linken', summary: 'Draft A for Linken' },
    ],
  });

  saveCharacterHandoffDraft(state, 'legallas', 'webseidon', 'Check headers');
  assert.deepEqual(state.handoffDraftsBySlug.get('legallas'), {
    to: 'webseidon',
    summary: 'Check headers',
  });

  const restored = restoreRecalledHandoffDraft(
    state,
    state.recalledDrafts[0],
    'legallas',
    'Draft B for Legallas',
  );
  assert.deepEqual(restored, {
    activeSlug: 'assistwen',
    to: 'linken',
    summary: 'Draft A for Linken',
  });
  assert.equal(state.recalledDrafts.length, 1);
  assert.equal(state.recalledDrafts[0].from, 'assistwen');
  assert.equal(state.recalledDrafts[0].to, 'legallas');
  assert.equal(state.recalledDrafts[0].summary, 'Draft B for Legallas');
  assert.deepEqual(state.handoffDraftsBySlug.get('legallas'), {
    to: 'webseidon',
    summary: 'Check headers',
  });
});

test('micBtn hides and disables when SpeechRecognition is absent and surfaces onerror/start failures', async () => {
  const { getSpeechRecognitionCtor, initDesk } = await import('../ui/src-ts/desk.ts');
  const ids = [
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
  ];

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');

  try {
    const domAbsent = createFakeDom(ids);
    Object.defineProperty(globalThis, 'document', { value: domAbsent.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    assert.equal(getSpeechRecognitionCtor(window), null);

    initDesk({ ipc: null, initialCharacter: CHARACTERS[0], initialUnlocked: true });
    const hiddenMic = domAbsent.byId.get('micBtn')!;
    assert.equal(hiddenMic.hidden, true);
    assert.equal(hiddenMic.disabled, true);
    assert.ok(hiddenMic.title.length > 0);

    let lastInstance: {
      onerror: ((ev: { error?: string; message?: string }) => void) | null;
      start(): void;
    } | null = null;
    let shouldThrow = false;
    class MockRecognition {
      lang = '';
      interimResults = false;
      maxAlternatives = 1;
      onresult = null;
      onerror: ((ev: { error?: string; message?: string }) => void) | null = null;
      constructor() {
        lastInstance = this;
      }
      start(): void {
        if (shouldThrow) throw new Error('mic blocked');
      }
    }

    const domPresent = createFakeDom(ids);
    Object.defineProperty(globalThis, 'document', { value: domPresent.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { webkitSpeechRecognition: MockRecognition },
      configurable: true,
    });
    assert.equal(getSpeechRecognitionCtor(window), MockRecognition);

    initDesk({ ipc: null, initialCharacter: CHARACTERS[0], initialUnlocked: true });
    const micBtn = domPresent.byId.get('micBtn')!;
    const transcript = domPresent.byId.get('deskTranscript')!;
    assert.equal(micBtn.hidden, false);
    assert.equal(micBtn.disabled, false);

    micBtn.dispatch('click');
    assert.ok(lastInstance);
    (lastInstance as { onerror: ((ev: { error?: string }) => void) | null }).onerror?.({
      error: 'not-allowed',
    });
    assert.ok(transcript.children.some((b) => b.textContent.includes('not-allowed')));

    shouldThrow = true;
    assert.doesNotThrow(() => micBtn.dispatch('click'));
    assert.ok(transcript.children.some((b) => b.textContent.includes('mic blocked')));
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

test('SpeechRecognition onresult persists dictated drafts per character and ignores whitespace', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const ids = [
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
  ];

  type FakeSpeechEvent = { results: Array<Array<{ transcript: string }>> };
  const instances: Array<{ onresult: ((ev: FakeSpeechEvent) => void) | null }> = [];
  class MockRecognition {
    lang = '';
    interimResults = false;
    maxAlternatives = 1;
    onresult: ((ev: FakeSpeechEvent) => void) | null = null;
    onerror = null;
    constructor() {
      instances.push(this);
    }
    start(): void {}
  }

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');

  try {
    const dom = createFakeDom(ids);
    Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { webkitSpeechRecognition: MockRecognition },
      configurable: true,
    });

    const states: Array<{ draftsBySlug: Record<string, string> }> = [];
    const controller = initDesk({
      ipc: null,
      initialCharacter: CHARACTERS[0],
      initialUnlocked: true,
      onStateChange: (next) => {
        states.push({ draftsBySlug: { ...next.draftsBySlug } });
      },
    });
    const micBtn = dom.byId.get('micBtn')!;
    const promptInput = dom.byId.get('deskPromptInput')!;

    // Dictate for CHARACTERS[0]: updates input, persists immediately, survives character switches.
    micBtn.dispatch('click');
    const firstRec = instances[0];
    assert.ok(firstRec?.onresult);
    firstRec.onresult({ results: [[{ transcript: 'Summarize Q4 grant timeline' }]] });
    assert.equal(promptInput.value, 'Summarize Q4 grant timeline');
    assert.equal(states.length, 1);
    assert.equal(states[0].draftsBySlug[CHARACTERS[0].slug], 'Summarize Q4 grant timeline');

    // Whitespace-only transcripts do not overwrite existing drafts or emit state changes.
    firstRec.onresult({ results: [[{ transcript: '   ' }]] });
    assert.equal(promptInput.value, 'Summarize Q4 grant timeline');
    assert.equal(states.length, 1);

    // Switching away and back restores the persisted dictated draft.
    controller.setCharacter(CHARACTERS[1]);
    assert.equal(promptInput.value, '');
    controller.setCharacter(CHARACTERS[0]);
    assert.equal(promptInput.value, 'Summarize Q4 grant timeline');

    // Late result after switching characters persists under the originating character without clobbering active input.
    micBtn.dispatch('click');
    const secondRec = instances[1];
    assert.ok(secondRec?.onresult);
    controller.setCharacter(CHARACTERS[1]);
    promptInput.value = 'Draft for second hero';
    secondRec.onresult({ results: [[{ transcript: 'Late dictation for first hero' }]] });
    assert.equal(promptInput.value, 'Draft for second hero');
    assert.equal(states.length, 2);
    assert.equal(states[1].draftsBySlug[CHARACTERS[0].slug], 'Late dictation for first hero');

    controller.setCharacter(CHARACTERS[0]);
    assert.equal(promptInput.value, 'Late dictation for first hero');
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

test('Brand v6.1.0 lock, Knowstor copy, Portrait B/A hashes, Hero Agents copy, and sunlit Mount Olympus light-only theme enforce Decisions 68, 69, 147, 151, 154 & 155', () => {
  const brandLock = JSON.parse(readFileSync(join(ROOT, 'brand.lock.json'), 'utf8'));
  assert.equal(brandLock.repo, 'Colorado-Startups/brand');
  assert.equal(brandLock.tag, 'v6.1.0');
  assert.equal(brandLock.commit, 'ec0ea29829a71c7e277a208892fbb94a8151aa49');
  for (const d of [147, 151, 154, 155]) {
    assert.ok(Array.isArray(brandLock.decisions) && brandLock.decisions.includes(d), `Missing decision ${d}`);
  }

  const assistwenSha = createHash('sha256').update(readFileSync(join(ROOT, 'ui/avatars/assistwen-512.png'))).digest('hex');
  assert.equal(assistwenSha, brandLock.files['dist/avatars/assistwen-512.png']);
  const calendrielSha = createHash('sha256').update(readFileSync(join(ROOT, 'ui/avatars/calendriel-512.png'))).digest('hex');
  assert.equal(calendrielSha, brandLock.portraitOverrides['dist/avatars/calendriel-512.png'].sha256);

  const knowstor = CHARACTERS.find((c) => c.slug === 'knowstor');
  assert.ok(knowstor);
  assert.equal(knowstor.name, 'Knowstor');
  assert.equal(knowstor.title, 'Keeper of Guides & Resources');

  for (const rel of ['ui/index.html', 'ui/dist/index.html']) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    assert.ok(html.includes('15 Hero Agents · Powered by AI'), `${rel} missing Hero Agents subtitle`);
  }
  const npcStage = readFileSync(join(ROOT, 'ui/src-ts/npc-stage.ts'), 'utf8');
  assert.ok(npcStage.includes('Hero Agent powered by AI'), 'ui/src-ts/npc-stage.ts missing Hero Agent AI disclosure');

  for (const rel of ['ui/index.html', 'ui/approve.html', 'ui/dist/index.html', 'ui/dist/approve.html']) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    assert.ok(html.includes('<meta name="color-scheme" content="only light">'), `${rel} missing only light meta`);
    assert.equal(/data-theme|id="themeToggle"/.test(html), false, `${rel} must not contain dark mode toggle or data-theme`);
  }

  for (const rel of ['ui/styles.css', 'ui/dist/styles.css']) {
    const css = readFileSync(join(ROOT, rel), 'utf8');
    assert.ok(css.includes('color-scheme: only light;'));
    assert.ok(css.includes('#FFFFFF'));
    assert.ok(css.includes('#001970'));
    assert.ok(css.includes('Aileron'));
    assert.ok(css.includes('Atkinson Hyperlegible'));
    assert.equal(/data-theme="dark"|prefers-color-scheme:\s*dark|#000000|#0f172a|#0b1220/i.test(css), false, `${rel} contains non-brand dark/slate color or dark-theme selector`);
  }
});

test('state persistence saves validated URLs, explicit consent, models, and drafts without secrets across restarts', async () => {
  const { createColympusStateStore } = await import('../ui/src-ts/state.ts');
  let storedJson: string | null = null;
  const mockIpc = {
    stateLoad: async () => storedJson,
    stateSave: async (raw: string) => {
      storedJson = raw;
    },
  };

  const firstSession = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  await firstSession.load();
  firstSession.scheduleSave({
    activeSlug: 'legallas',
    wizardUrlsBySlug: {
      legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
      bad_http: 'http://insecure.local/mcp',
      bad_example: 'https://example.com/mcp',
    },
    deskProvider: 'anthropic',
    customModelsByProvider: {
      ollama_local: 'qwen3:8b',
      sample: 'should-drop',
    },
    consentedProviders: ['anthropic', 'ollama_local' as 'anthropic', 'anthropic'],
    deskDraftsBySlug: {
      legallas: 'Check CSP headers',
      empty: '   ',
    },
    handoffDraftsBySlug: {
      legallas: { to: 'linken', summary: 'Draft post' },
    },
    recalledDrafts: [
      { id: 'rec-1', from: 'assistwen', to: 'webseidon', summary: 'Verify TLS' },
    ],
    ...({ api_token: 'secret-must-drop', anthropic_api_key: 'sk-ant-nope' } as Record<string, unknown>),
  });
  await firstSession.flush();

  assert.ok(storedJson);
  const parsedRaw = JSON.parse(storedJson!) as Record<string, unknown>;
  assert.equal('api_token' in parsedRaw, false);
  assert.equal('anthropic_api_key' in parsedRaw, false);

  const secondSession = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  const restored = await secondSession.load();
  assert.equal(restored.activeSlug, 'legallas');
  assert.deepEqual(restored.wizardUrlsBySlug, {
    legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
  });
  assert.equal(restored.deskProvider, 'anthropic');
  assert.deepEqual(restored.customModelsByProvider, { ollama_local: 'qwen3:8b' });
  assert.deepEqual(restored.consentedProviders, ['anthropic']);
  assert.equal(restored.consentedProviders.includes('openai'), false);
  assert.deepEqual(restored.deskDraftsBySlug, { legallas: 'Check CSP headers' });
  assert.deepEqual(restored.handoffDraftsBySlug, {
    legallas: { to: 'linken', summary: 'Draft post' },
  });
  assert.equal(restored.recalledDrafts.length, 1);
  assert.equal(restored.recalledDrafts[0].id, 'rec-1');

  const hugeDraft = 'x'.repeat(140_000);
  firstSession.scheduleSave({
    deskProvider: 'openai',
    deskDraftsBySlug: { assistwen: hugeDraft },
  });
  await firstSession.flush();
  assert.ok(Buffer.byteLength(storedJson!, 'utf8') <= 120_000);
  const afterHuge = await secondSession.load();
  assert.equal(afterHuge.deskProvider, 'openai');
  assert.equal(afterHuge.deskDraftsBySlug.assistwen, undefined);

  const cjkSmall = '中'.repeat(100);
  const oversizedRecalled = 'z'.repeat(130_000);
  firstSession.scheduleSave({
    deskDraftsBySlug: { legallas: cjkSmall },
    handoffDraftsBySlug: { linken: { to: 'webseidon', summary: 'Keep this handoff' } },
    recalledDrafts: [
      { id: 'huge-rec', from: 'assistwen', to: 'legallas', summary: oversizedRecalled },
    ],
  });
  await firstSession.flush();
  assert.ok(Buffer.byteLength(storedJson!, 'utf8') <= 120_000);
  const afterRecalledTrim = await secondSession.load();
  assert.equal(afterRecalledTrim.recalledDrafts.length, 0);
  assert.equal(afterRecalledTrim.deskDraftsBySlug.legallas, cjkSmall);
  assert.equal(afterRecalledTrim.handoffDraftsBySlug.linken?.summary, 'Keep this handoff');
});

test('validatePersistedMcpUrl and sanitizePersistedState reject trailing-dot placeholders, PRC hosts, and unsafe characters', async () => {
  const { sanitizePersistedState, validatePersistedMcpUrl } = await import('../ui/src-ts/state.ts');
  const validUrl = 'https://legallas.coloradostartups.workers.dev/mcp';
  assert.equal(validatePersistedMcpUrl(validUrl), validUrl);

  const rejectedUrls = [
    'https://example.com./mcp',
    'https://demo.example./mcp',
    'https://sub.example.org./mcp',
    'https://api.deepseek.com/mcp',
    'https://api.deepseek.com./mcp',
    'https://mcp.example.cn/mcp',
    'https://legallas.coloradostartups.workers.dev/mcp"evil',
    "https://legallas.coloradostartups.workers.dev/mcp'evil",
    'https://legallas.coloradostartups.workers.dev/mcp$evil',
    'https://legallas.coloradostartups.workers.dev/mcp`evil',
    'https://legallas.coloradostartups.workers.dev/mcp\\evil',
    'https://legallas.coloradostartups.workers.dev/mcp\nevil',
    'https://legallas.coloradostartups.workers.dev/mcp evil',
    'https://legallas.coloradostartups.workers.dev/mcp\x7fevil',
  ];
  for (const bad of rejectedUrls) {
    assert.equal(validatePersistedMcpUrl(bad), null, `Expected ${JSON.stringify(bad)} to be rejected`);
  }

  const sanitized = sanitizePersistedState({
    wizardUrlsBySlug: {
      legallas: validUrl,
      trailing_dot: 'https://example.com./mcp',
      prc_host: 'https://api.deepseek.com/mcp',
      unsafe_char: 'https://legallas.coloradostartups.workers.dev/mcp$evil',
    },
  });
  assert.deepEqual(sanitized.wizardUrlsBySlug, { legallas: validUrl });
});

test('bindHandoffDraftInputs persists recipient-only handoffSelect changes immediately via state_save', async () => {
  const { bindHandoffDraftInputs, createHandoffDraftState } = await import('../ui/src-ts/handoff-state.ts');
  const { createColympusStateStore } = await import('../ui/src-ts/state.ts');

  let saveCount = 0;
  let storedJson: string | null = null;
  const mockIpc = {
    stateLoad: async () => storedJson,
    stateSave: async (raw: string) => {
      saveCount += 1;
      storedJson = raw;
    },
  };
  const store = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  await store.load();

  const draftState = createHandoffDraftState();
  const handoffSelect = new FakeElement('select');
  const handoffSummary = new FakeElement('input');
  handoffSelect.value = 'linken';

  const persistHandoffs = (): void => {
    const draftsObj: Record<string, { to: string; summary: string }> = {};
    for (const [slug, entry] of draftState.handoffDraftsBySlug.entries()) {
      draftsObj[slug] = { to: entry.to, summary: entry.summary };
    }
    store.scheduleSave({
      activeSlug: 'legallas',
      handoffDraftsBySlug: draftsObj,
      recalledDrafts: draftState.recalledDrafts.map((d) => ({ ...d })),
    });
  };

  bindHandoffDraftInputs({
    handoffSelect,
    handoffSummary,
    draftState,
    getActiveSlug: () => 'legallas',
    onPersist: persistHandoffs,
  });

  // Changing recipient when summary is empty and no draft exists does not emit a spurious save.
  handoffSelect.value = 'webseidon';
  handoffSelect.dispatch('change');
  await store.flush();
  assert.equal(saveCount, 0);

  // Typing a draft saves recipient + summary.
  handoffSelect.value = 'linken';
  handoffSummary.value = 'Review launch announcement';
  handoffSummary.dispatch('input');
  await store.flush();
  assert.equal(saveCount, 1);
  let saved = JSON.parse(storedJson!) as { handoffDraftsBySlug: Record<string, { to: string; summary: string }> };
  assert.deepEqual(saved.handoffDraftsBySlug.legallas, {
    to: 'linken',
    summary: 'Review launch announcement',
  });

  // Recipient-only change persists immediately without needing another input event.
  handoffSelect.value = 'webseidon';
  handoffSelect.dispatch('change');
  await store.flush();
  assert.equal(saveCount, 2);
  saved = JSON.parse(storedJson!) as { handoffDraftsBySlug: Record<string, { to: string; summary: string }> };
  assert.deepEqual(saved.handoffDraftsBySlug.legallas, {
    to: 'webseidon',
    summary: 'Review launch announcement',
  });

  // Clearing summary persists draft removal immediately.
  handoffSummary.value = '   ';
  handoffSummary.dispatch('input');
  await store.flush();
  assert.equal(saveCount, 3);
  saved = JSON.parse(storedJson!) as { handoffDraftsBySlug: Record<string, { to: string; summary: string }> };
  assert.equal(saved.handoffDraftsBySlug.legallas, undefined);
});

test('trimDraftsToBudget ranks candidates by exact freed UTF-8 bytes without brace bias and accounts for commas', async () => {
  const { DEFAULT_PERSISTED_STATE, trimDraftsToBudget } = await import('../ui/src-ts/state.ts');
  const recalledSmall = { id: 'a', from: 'b', to: 'c', summary: '1' };
  // {"id":"r","from":"a","to":"b","summary":"1234567890"} -> 53 bytes + 1 comma = 54 exact freed bytes.
  const recalledLarger = { id: 'r', from: 'a', to: 'b', summary: '1234567890' };
  const recalledLargerBytes = Buffer.byteLength(JSON.stringify(recalledLarger), 'utf8');
  assert.equal(recalledLargerBytes, 53);

  // Sole desk entry "a":"<49 chars>" -> exact freed = 3 + 1 + 51 = 55? No, tune to exact 53 (old {k:v} counted 55 > 53!).
  const deskKey = 'a';
  const deskValue = 'x'.repeat(47);
  // "a":"<47 x's>" => 3 + 1 + 49 = 53 exact freed bytes (no comma because it is the sole desk entry).
  assert.equal(
    Buffer.byteLength(JSON.stringify(deskKey), 'utf8') + 1 + Buffer.byteLength(JSON.stringify(deskValue), 'utf8'),
    53,
  );
  // Old buggy `{ [k]: v }` scored 55 bytes (> 53), wrongly evicting desk draft before the 54-byte recalled entry.
  assert.equal(Buffer.byteLength(JSON.stringify({ [deskKey]: deskValue }), 'utf8'), 55);

  const initial = {
    ...DEFAULT_PERSISTED_STATE,
    deskDraftsBySlug: { [deskKey]: deskValue },
    recalledDrafts: [recalledSmall, recalledLarger],
  };
  const beforeBytes = Buffer.byteLength(JSON.stringify(initial), 'utf8');
  const trimmed = trimDraftsToBudget(initial, beforeBytes - 54);
  const afterBytes = Buffer.byteLength(JSON.stringify(trimmed), 'utf8');

  assert.equal(beforeBytes - afterBytes, 54);
  assert.equal(trimmed.deskDraftsBySlug[deskKey], deskValue);
  assert.deepEqual(trimmed.recalledDrafts, [recalledSmall]);
});

test('buildBrowserTeammatePack emits valid deterministic ZIP with A2A card, canonical 5-version MCP set, and blocks unsafe URLs', async () => {
  const {
    buildBrowserTeammatePack,
    LATEST_MCP_PROTOCOL_VERSION,
    SUPPORTED_MCP_PROTOCOL_VERSIONS,
  } = await import('../ui/src-ts/teammate-pack.ts');
  assert.equal(LATEST_MCP_PROTOCOL_VERSION, '2026-07-28');
  assert.deepEqual(
    SUPPORTED_MCP_PROTOCOL_VERSIONS,
    ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'],
  );

  const character = CHARACTERS.find((c) => c.slug === 'webseidon')!;

  assert.throws(() => buildBrowserTeammatePack(character, 'http://webseidon.workers.dev/mcp'));
  assert.throws(() => buildBrowserTeammatePack(character, 'https://example.com/mcp'));
  assert.throws(() => buildBrowserTeammatePack(character, 'https://example.com./mcp'));
  assert.throws(() => buildBrowserTeammatePack(character, 'https://api.deepseek.com/mcp'));

  const pack = buildBrowserTeammatePack(character, 'https://webseidon.coloradostartups.workers.dev/mcp');
  assert.equal(pack.fileName, 'webseidon-teammate-pack.zip');
  assert.equal(pack.agentJson.schemaVersion, 'a2a/1.0');
  assert.deepEqual(
    pack.entries.map((e) => e.path),
    ['README.md', 'SKILL.md', 'agent-card.json', 'mcp-recipes.json'],
  );
  const recipesEntry = pack.entries.find((e) => e.path === 'mcp-recipes.json');
  assert.ok(recipesEntry && typeof recipesEntry.content === 'string');
  const parsedRecipes = JSON.parse(recipesEntry.content) as { mcpProtocolVersions: string[] };
  assert.deepEqual(parsedRecipes.mcpProtocolVersions, [...SUPPORTED_MCP_PROTOCOL_VERSIONS]);

  // Verify local file header (PK\x03\x04) and EOCD signature (PK\x05\x06).
  const buf = Buffer.from(pack.zip);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);
  assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  assert.equal(buf.readUInt16LE(buf.length - 12), 4);
  const text = buf.toString('utf8');
  for (const name of ['README.md', 'SKILL.md', 'agent-card.json', 'mcp-recipes.json']) {
    assert.ok(text.includes(name), `ZIP missing entry ${name}`);
  }
});

test('wizard native controls gate Hermes auto-wire to Linux OSS and export Teammate Pack ZIP via saveDownload', async () => {
  const { renderWizardForCharacter, seedWizardUrls, setWizardNativeActions } = await import('../ui/src-ts/wizard.ts');
  const character = CHARACTERS[0];
  const validUrl = 'https://assistwen.coloradostartups.workers.dev/mcp';
  seedWizardUrls({});

  const dom = createFakeDom([
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'featuredHostCard',
    'otherHostsList',
  ]);
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });

  const wireCalls: Array<{ slug: string; mcpUrl: string }> = [];
  const savedFiles: Array<{ name: string; bytes: Uint8Array }> = [];

  try {
    // Linux OSS mode: both wireHermes and saveDownload present.
    setWizardNativeActions({
      wireHermes: async (slug, mcpUrl) => {
        wireCalls.push({ slug, mcpUrl });
        return { changed: true, filePath: '/home/user/.hermes/config.yaml', backupPath: '/home/user/.hermes/config.yaml.bak.1' };
      },
      saveDownload: async (name, bytes) => {
        savedFiles.push({ name, bytes });
        return `/home/user/Downloads/${name}`;
      },
    });

    const urlInput = dom.byId.get('wizardMcpUrlInput')!;
    const featured = dom.byId.get('featuredHostCard')!;
    urlInput.value = '';
    renderWizardForCharacter(character, 'hermes');

    let wireBtn = featured.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Connect Hermes')[0];
    let exportBtn = featured.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Export Teammate Pack (.zip)')[0];
    assert.ok(wireBtn && exportBtn);
    assert.equal(wireBtn.disabled, true);
    assert.equal(exportBtn.disabled, true);

    urlInput.value = validUrl;
    urlInput.dispatch('input');

    wireBtn = featured.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Connect Hermes')[0];
    exportBtn = featured.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Export Teammate Pack (.zip)')[0];
    assert.equal(wireBtn.disabled, false);
    assert.equal(exportBtn.disabled, false);

    wireBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(wireCalls, [{ slug: character.slug, mcpUrl: validUrl }]);
    let actionStatus = featured.findAll((el) => el.id === 'wizardActionStatus')[0];
    assert.ok(actionStatus?.textContent.includes('Updated Hermes config'));
    assert.ok(actionStatus?.textContent.includes('backup:'));

    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(savedFiles.length, 1);
    assert.equal(savedFiles[0].name, `${character.slug}-teammate-pack.zip`);
    assert.equal(Buffer.from(savedFiles[0].bytes).readUInt32LE(0), 0x04034b50);
    actionStatus = featured.findAll((el) => el.id === 'wizardActionStatus')[0];
    assert.ok(actionStatus?.textContent.includes('Saved Teammate Pack'));

    // Store mode: saveDownload only (Hermes direct config write omitted).
    setWizardNativeActions({
      wireHermes: null,
      saveDownload: async (name, bytes) => {
        savedFiles.push({ name, bytes });
        return `/sandbox/Downloads/${name}`;
      },
    });
    renderWizardForCharacter(character, 'hermes');
    assert.equal(featured.findAll((el) => el.textContent === 'Connect Hermes').length, 0);
    assert.equal(featured.findAll((el) => el.textContent === 'Export Teammate Pack (.zip)').length, 1);
  } finally {
    seedWizardUrls({});
    setWizardNativeActions({});
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('createColympusQuestController advances quests on live desk turns and completed live handoffs, updates #xpBadge, and rejects Sample Mode', async () => {
  const {
    createColympusQuestController,
    renderXpBadge,
  } = await import('../ui/src-ts/quests.ts');
  const badge = new FakeElement('span');
  const changes: Array<{ completedCount: number; xp: number }> = [];
  const controller = createColympusQuestController({
    manifest: ROSTER_MANIFEST,
    onProgressChange: (_persisted, snap) => {
      renderXpBadge(badge as unknown as HTMLElement, snap);
      changes.push({ completedCount: snap.completedCount, xp: snap.totalXp });
    },
  });

  const initial = controller.snapshot();
  assert.equal(initial.totalXp, 850);
  assert.equal(initial.earnedXp, 0);
  assert.equal(initial.level, 2);
  assert.equal(initial.totalQuests, 32);
  assert.equal(initial.completedCount, 0);
  renderXpBadge(badge as unknown as HTMLElement, initial);
  assert.equal(badge.textContent, '850 XP · Level 2 · 0/32 Quests');

  // Rejected live desk turn cases: sample mode, missing IPC, locked desk, blank reply.
  assert.equal(
    controller.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'sample',
      model: 'llama3.2',
      isUnlocked: true,
      hasLiveIpc: true,
      reply: 'Sample reply',
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'ollama_local',
      model: 'llama3.2',
      isUnlocked: true,
      hasLiveIpc: false,
      reply: 'No IPC',
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'ollama_local',
      model: 'llama3.2',
      isUnlocked: false,
      hasLiveIpc: true,
      reply: 'Locked',
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'ollama_local',
      model: 'llama3.2',
      isUnlocked: true,
      hasLiveIpc: true,
      reply: '   ',
    }).awarded,
    false,
  );

  // Rejected handoff cases: sample origin, sample currentMode, locked endpoint, pending status.
  assert.equal(
    controller.recordCompletedHandoff({
      id: 'h-sample',
      from: 'assistwen',
      to: 'calendriel',
      status: 'completed',
      originMode: 'sample',
      currentMode: 'ollama_local',
      fromUnlocked: true,
      toUnlocked: true,
      hasLiveIpc: true,
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordCompletedHandoff({
      id: 'h-live-in-sample',
      from: 'assistwen',
      to: 'calendriel',
      status: 'completed',
      originMode: 'live',
      currentMode: 'sample',
      fromUnlocked: true,
      toUnlocked: true,
      hasLiveIpc: true,
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordCompletedHandoff({
      id: 'h-locked',
      from: 'assistwen',
      to: 'calendriel',
      status: 'completed',
      originMode: 'live',
      currentMode: 'ollama_local',
      fromUnlocked: true,
      toUnlocked: false,
      hasLiveIpc: true,
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordCompletedHandoff({
      id: 'h-pending',
      from: 'assistwen',
      to: 'calendriel',
      status: 'pending',
      originMode: 'live',
      currentMode: 'ollama_local',
      fromUnlocked: true,
      toUnlocked: true,
      hasLiveIpc: true,
    }).awarded,
    false,
  );
  assert.equal(changes.length, 0);

  // Rejected when setDemoMode(true) is active (even with live inputs).
  controller.setDemoMode(true);
  assert.equal(
    controller.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'ollama_local',
      model: 'llama3.2',
      isUnlocked: true,
      hasLiveIpc: true,
      reply: 'Blocked by demo mode.',
    }).awarded,
    false,
  );
  assert.equal(
    controller.recordCompletedHandoff({
      id: 'h-demo-mode',
      from: 'assistwen',
      to: 'calendriel',
      status: 'completed',
      originMode: 'live',
      currentMode: 'ollama_local',
      fromUnlocked: true,
      toUnlocked: true,
      hasLiveIpc: true,
    }).awarded,
    false,
  );
  controller.setDemoMode(false);
  assert.equal(changes.length, 0);

  // First live desk turn on assistwen awards assistwen-q1 (+120 XP -> 970 XP, Level 2).
  const firstDesk = controller.recordLiveDeskTurn({
    characterSlug: 'assistwen',
    provider: 'ollama_local',
    model: 'llama3.2',
    isUnlocked: true,
    hasLiveIpc: true,
    reply: 'Triaged 3 threads cleanly.',
  });
  assert.equal(firstDesk.awarded, true);
  assert.equal(firstDesk.questId, 'assistwen-q1');
  assert.equal(firstDesk.xpDelta, 120);
  assert.equal(firstDesk.snapshot.totalXp, 970);
  assert.equal(firstDesk.snapshot.level, 2);
  assert.equal(badge.textContent, '970 XP · Level 2 · 1/32 Quests');

  // Repeat live desk turn on assistwen is idempotent.
  const repeatDesk = controller.recordLiveDeskTurn({
    characterSlug: 'assistwen',
    provider: 'ollama_local',
    model: 'llama3.2',
    isUnlocked: true,
    hasLiveIpc: true,
    reply: 'Another live reply.',
  });
  assert.equal(repeatDesk.awarded, false);
  assert.equal(repeatDesk.snapshot.totalXp, 970);
  assert.equal(changes.length, 1);

  // Completed live handoff to calendriel awards calendriel-q2 (+95 XP -> 1065 XP, Level 3).
  const handoffRes = controller.recordCompletedHandoff({
    id: 'handoff-1',
    from: 'assistwen',
    to: 'calendriel',
    status: 'completed',
    originMode: 'live',
    currentMode: 'ollama_local',
    fromUnlocked: true,
    toUnlocked: true,
    hasLiveIpc: true,
  });
  assert.equal(handoffRes.awarded, true);
  assert.equal(handoffRes.questId, 'calendriel-q2');
  assert.equal(handoffRes.xpDelta, 95);
  assert.equal(handoffRes.snapshot.totalXp, 1065);
  assert.equal(handoffRes.snapshot.level, 3);
  assert.equal(handoffRes.snapshot.completedCount, 2);
  assert.equal(badge.textContent, '1065 XP · Level 3 · 2/32 Quests');
  assert.equal(badge.dataset.xp, '1065');
  assert.equal(badge.dataset.level, '3');
  assert.equal(badge.dataset.completedQuests, '2');
  assert.equal(changes.length, 2);
});

test('initDesk and renderHandoffQueue drive live quest progression and never award XP in Sample Mode', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const { createColympusRoster, getHandoffOriginMode, renderHandoffQueue } = await import('../ui/src-ts/handoffs.ts');
  const { createColympusQuestController, renderXpBadge } = await import('../ui/src-ts/quests.ts');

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
    'handoffTargetSelect',
    'handoffQueue',
    'xpBadge',
  ]);
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    const xpBadge = dom.byId.get('xpBadge')!;
    const questController = createColympusQuestController({
      manifest: ROSTER_MANIFEST,
      onProgressChange: (_persisted, snap) => {
        renderXpBadge(xpBadge as unknown as HTMLElement, snap);
      },
    });
    renderXpBadge(xpBadge as unknown as HTMLElement, questController.snapshot());

    let shouldFail = false;
    const fakeIpc = {
      characterDeskChat: async () => {
        if (shouldFail) throw new Error('Ollama offline');
        return { provider: 'ollama_local', model: 'llama3.2', reply: 'Live response ready.' };
      },
      secretSet: async () => {},
    };

    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const promptInput = dom.byId.get('deskPromptInput')!;
    const form = dom.byId.get('deskForm')!;
    providerSelect.value = 'sample';

    let isUnlocked = true;
    const desk = initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: CHARACTERS[0],
      initialUnlocked: isUnlocked,
      onLiveTurnComplete: (turn) => {
        questController.recordLiveDeskTurn({
          characterSlug: turn.characterSlug,
          provider: turn.provider,
          model: turn.model,
          isUnlocked,
          hasLiveIpc: true,
          reply: turn.reply,
        });
      },
    });

    // Sample mode submit never awards XP.
    promptInput.value = 'Hello sample';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(questController.snapshot().earnedXp, 0);

    // Locked desk in live mode never awards XP.
    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    isUnlocked = false;
    desk.setUnlocked(false);
    promptInput.value = 'Hello locked';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(questController.snapshot().earnedXp, 0);

    // Failed IPC live turn never awards XP.
    isUnlocked = true;
    desk.setUnlocked(true);
    shouldFail = true;
    promptInput.value = 'Trigger failure';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(questController.snapshot().earnedXp, 0);

    // Verified unlocked live turn awards assistwen-q1 (+120 XP).
    shouldFail = false;
    promptInput.value = 'Triage inbox';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(questController.snapshot().totalXp, 970);
    assert.equal(xpBadge.textContent, '970 XP · Level 2 · 1/32 Quests');

    // Handoff queue: sample-origin handoff awards 0 XP; live-origin awards webseidon-q2 (+125 XP).
    const roster = createColympusRoster(CHARACTERS, true);
    roster.enqueueHandoff({
      from: 'assistwen',
      to: 'webseidon',
      summary: 'Sample handoff note',
      payload: { originMode: 'sample', provider: 'sample' },
    });
    roster.enqueueHandoff({
      from: 'assistwen',
      to: 'webseidon',
      summary: 'Live handoff note',
      payload: { originMode: 'live', provider: 'ollama_local' },
    });

    let completeCalls = 0;
    const onCompleteHandoff = (completed: { id: string; from: string; to: string; status: 'pending' | 'completed'; payload: unknown }) => {
      completeCalls += 1;
      questController.recordCompletedHandoff({
        id: completed.id,
        from: completed.from,
        to: completed.to,
        status: completed.status,
        originMode: getHandoffOriginMode(completed),
        currentMode: desk.getMode(),
        fromUnlocked: true,
        toUnlocked: true,
        hasLiveIpc: true,
      });
    };
    renderHandoffQueue(roster, CHARACTERS, 'assistwen', undefined, [], undefined, undefined, onCompleteHandoff);

    const queueEl = dom.byId.get('handoffQueue')!;
    const firstCompleteBtn = queueEl.children[0].findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Complete')[0];
    assert.ok(firstCompleteBtn);
    firstCompleteBtn.dispatch('click');
    assert.equal(completeCalls, 1);
    assert.equal(questController.snapshot().totalXp, 970);

    // Re-rendered queue still forwards onCompleteHandoff for the live handoff.
    const liveCompleteBtn = queueEl.children[1].findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Complete')[0];
    assert.ok(liveCompleteBtn);
    liveCompleteBtn.dispatch('click');
    assert.equal(completeCalls, 2);
    assert.equal(questController.snapshot().totalXp, 1095);
    assert.equal(questController.snapshot().level, 3);
    assert.equal(xpBadge.textContent, '1095 XP · Level 3 · 2/32 Quests');

    // Second click on completed button is a no-op.
    const doneBtn = queueEl.children[1].findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Done')[0];
    assert.ok(doneBtn && doneBtn.disabled);
    doneBtn.dispatch('click');
    assert.equal(completeCalls, 2);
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

test('questProgress persists via state_save, drops forged sample or prototype keys, and survives draft trimming', async () => {
  const { createColympusQuestController } = await import('../ui/src-ts/quests.ts');
  const { createColympusStateStore, DEFAULT_PERSISTED_STATE, trimDraftsToBudget } = await import('../ui/src-ts/state.ts');

  let storedJson: string | null = null;
  const mockIpc = {
    stateLoad: async () => storedJson,
    stateSave: async (raw: string) => {
      storedJson = raw;
    },
  };

  const firstStore = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  await firstStore.load();

  const forgedCompleted: Record<string, { completedAt: string; evidence: string }> = {
    'assistwen-q1': {
      completedAt: '2026-12-19T12:00:00Z',
      evidence: 'live-desk:assistwen:ollama_local:llama3.2',
    },
    'calendriel-q2': {
      completedAt: '2026-12-19T12:05:00Z',
      evidence: 'live-handoff:assistwen->calendriel:handoff-1',
    },
    'gameia-q1': {
      completedAt: '2026-12-19T12:06:00Z',
      evidence: 'sample:fake-click',
    },
    'guildalf-q1': {
      completedAt: '2026-12-19T12:06:10Z',
      evidence: 'live-desk:guildalf:sample:llama3.2',
    },
    'leaderbeard-q2': {
      completedAt: '2026-12-19T12:06:20Z',
      evidence: 'live-handoff:leaderbeard->leaderbeard:h-self',
    },
    'bad id with spaces': {
      completedAt: '2026-12-19T12:07:00Z',
      evidence: 'live-desk:linken:ollama_local:llama3.2',
    },
  };
  Object.defineProperty(forgedCompleted, '__proto__', {
    value: { completedAt: '2026-12-19T12:08:00Z', evidence: 'live-desk:proto:ollama_local:llama3.2' },
    enumerable: true,
    configurable: true,
  });

  firstStore.scheduleSave({
    questProgress: { completed: forgedCompleted },
  });
  await firstStore.flush();
  assert.ok(storedJson);

  const secondStore = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  const loaded = await secondStore.load();
  assert.deepEqual(Object.keys(loaded.questProgress.completed).sort(), ['assistwen-q1', 'calendriel-q2']);

  const hydrated = createColympusQuestController({
    manifest: ROSTER_MANIFEST,
    initialCompleted: loaded.questProgress.completed,
  });
  const snap = hydrated.snapshot();
  assert.equal(snap.totalXp, 1065);
  assert.equal(snap.level, 3);
  assert.equal(snap.completedCount, 2);

  // Oversized desk draft eviction preserves durable questProgress intact.
  const trimmed = trimDraftsToBudget({
    ...DEFAULT_PERSISTED_STATE,
    deskDraftsBySlug: { assistwen: 'a'.repeat(130_000) },
    questProgress: loaded.questProgress,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 120_000);
  assert.equal(trimmed.deskDraftsBySlug.assistwen, undefined);
  assert.deepEqual(Object.keys(trimmed.questProgress.completed).sort(), ['assistwen-q1', 'calendriel-q2']);
});

test('styles.css enforces [hidden] so flex containers like recall-banner and store-slot stay hidden', () => {
  const css = readFileSync(join(ROOT, 'ui', 'styles.css'), 'utf8');
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  const distCss = readFileSync(join(ROOT, 'ui', 'dist', 'styles.css'), 'utf8');
  assert.match(distCss, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
});

test('colympus-connect --character linken --client antigravity writes mode 0600, merges non-destructively, creates .bak, and cleans up on --remove', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-agy-'));
  try {
    const antigravity = getClient('antigravity');
    const agyAlias = getClient('agy');
    const windsurfAlias = getClient('windsurf');
    const geminiClient = getClient('gemini');
    assert.ok(antigravity && agyAlias && windsurfAlias && geminiClient);
    assert.equal(antigravity.id, 'antigravity');
    assert.equal(agyAlias.id, 'antigravity');
    assert.equal(windsurfAlias.id, 'antigravity');
    assert.equal(geminiClient.id, 'gemini');
    assert.equal(antigravity.configPath, '~/.gemini/antigravity/mcp_config.json');

    const cfgPath = resolveClientConfigPath(antigravity.configPath, dir);
    assert.equal(cfgPath, join(dir, '.gemini', 'antigravity', 'mcp_config.json'));

    mkdirSync(dirname(cfgPath), { recursive: true });
    const original = [
      '// Existing Antigravity MCP servers',
      '{',
      '  "theme": "light",',
      '  "mcpServers": {',
      '    "sqlite-helper": {',
      '      "command": "sqlite-mcp-server",',
      '      "args": ["/work/app.db"]',
      '    },',
      '    "legacy-remote": {',
      '      "serverUrl": "https://legacy.coloradostartups.workers.dev/mcp"',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
    writeFileSync(cfgPath, original, 'utf8');
    chmodSync(cfgPath, 0o644);

    const linkenUrl = 'https://linken.coloradostartups.workers.dev/mcp';
    const writeRes = wireClientConfig({
      clientId: 'antigravity',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: cfgPath,
    });
    assert.equal(writeRes.changed, true);
    assert.equal('format' in writeRes ? writeRes.format : undefined, 'json');
    assert.equal('remoteConfigKind' in writeRes ? writeRes.remoteConfigKind : undefined, 'windsurfServerUrl');
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    assert.ok(writeRes.backupPath && existsSync(writeRes.backupPath));
    assert.match(writeRes.backupPath, /mcp_config\.json\.bak\./);
    assert.equal(statSync(writeRes.backupPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(writeRes.backupPath, 'utf8'), original);

    const updatedRaw = readFileSync(cfgPath, 'utf8');
    assert.ok(updatedRaw.includes('// Existing Antigravity MCP servers'));
    const updated = JSON.parse(
      updatedRaw.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n'),
    ) as {
      theme: string;
      mcpServers: Record<string, { command?: string; args?: string[]; url?: string; serverUrl?: string }>;
    };
    assert.equal(updated.theme, 'light');
    assert.deepEqual(updated.mcpServers['sqlite-helper'], {
      command: 'sqlite-mcp-server',
      args: ['/work/app.db'],
    });
    assert.equal(updated.mcpServers['legacy-remote']?.serverUrl, 'https://legacy.coloradostartups.workers.dev/mcp');
    assert.equal(updated.mcpServers.linken?.serverUrl, linkenUrl);

    // Idempotent reconnect tightens permissions from 0644 back to 0600 without creating a backup.
    chmodSync(cfgPath, 0o644);
    const noopRes = wireClientConfig({
      clientId: 'agy',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: cfgPath,
    });
    assert.equal(noopRes.changed, false);
    assert.equal(noopRes.backupPath, null);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);

    // --remove works without mcpUrl and preserves existing servers, top-level keys, and comments.
    const rmRes = wireClientConfig({
      clientId: 'antigravity',
      characterSlug: 'linken',
      filePath: cfgPath,
      remove: true,
    });
    assert.equal(rmRes.changed, true);
    assert.ok(rmRes.backupPath && existsSync(rmRes.backupPath));
    assert.equal(statSync(rmRes.backupPath).mode & 0o777, 0o600);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);

    const afterRmRaw = readFileSync(cfgPath, 'utf8');
    assert.ok(afterRmRaw.includes('// Existing Antigravity MCP servers'));
    const afterRm = JSON.parse(
      afterRmRaw.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n'),
    ) as {
      theme: string;
      mcpServers: Record<string, { command?: string; args?: string[]; url?: string; serverUrl?: string }>;
    };
    assert.equal(afterRm.theme, 'light');
    assert.equal(Object.hasOwn(afterRm.mcpServers, 'linken'), false);
    assert.deepEqual(afterRm.mcpServers['sqlite-helper'], {
      command: 'sqlite-mcp-server',
      args: ['/work/app.db'],
    });
    assert.equal(afterRm.mcpServers['legacy-remote']?.serverUrl, 'https://legacy.coloradostartups.workers.dev/mcp');

    // Symlink target is rejected.
    const symPath = join(dir, 'sym-mcp_config.json');
    symlinkSync(cfgPath, symPath);
    assert.throws(
      () =>
        wireClientConfig({
          clientId: 'antigravity',
          characterSlug: 'linken',
          mcpUrl: linkenUrl,
          filePath: symPath,
        }),
      /symbolic link/,
    );

    // All 10 Colympus teammates merge cleanly at mode 0600, and removing linken leaves the other 9 intact.
    const allTenPath = join(dir, 'all-ten.json');
    for (const character of CHARACTERS) {
      wireClientConfig({
        clientId: 'antigravity',
        characterSlug: character.slug,
        mcpUrl: `https://${character.slug}.coloradostartups.workers.dev/mcp`,
        filePath: allTenPath,
      });
    }
    assert.equal(statSync(allTenPath).mode & 0o777, 0o600);
    const allTen = JSON.parse(readFileSync(allTenPath, 'utf8')) as {
      mcpServers: Record<string, { serverUrl: string }>;
    };
    assert.equal(Object.keys(allTen.mcpServers).length, 15);
    for (const character of CHARACTERS) {
      assert.equal(
        allTen.mcpServers[character.slug]?.serverUrl,
        `https://${character.slug}.coloradostartups.workers.dev/mcp`,
      );
    }
    wireClientConfig({
      clientId: 'antigravity',
      characterSlug: 'linken',
      filePath: allTenPath,
      remove: true,
    });
    const afterTenRm = JSON.parse(readFileSync(allTenPath, 'utf8')) as {
      mcpServers: Record<string, { serverUrl: string }>;
    };
    assert.equal(Object.hasOwn(afterTenRm.mcpServers, 'linken'), false);
    assert.equal(Object.keys(afterTenRm.mcpServers).length, 14);

    // Compiled CLI binary end-to-end with isolated temp HOME (never touching real user ~/.gemini).
    const cliHome = join(dir, 'home');
    mkdirSync(cliHome, { recursive: true });
    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
    const cliEnv = { ...process.env, HOME: cliHome, USERPROFILE: cliHome };
    const homeCfgPath = join(cliHome, '.gemini', 'antigravity', 'mcp_config.json');

    const addLinkenOut = execFileSync(
      binPath,
      ['--character', 'linken', '--client', 'antigravity', '--mcp-url', linkenUrl],
      { encoding: 'utf8', env: cliEnv },
    );
    assert.ok(addLinkenOut.includes('Updated'));
    assert.equal(statSync(homeCfgPath).mode & 0o777, 0o600);
    assert.equal(
      (JSON.parse(readFileSync(homeCfgPath, 'utf8')) as { mcpServers: Record<string, { serverUrl: string }> }).mcpServers.linken?.serverUrl,
      linkenUrl,
    );

    const legallasUrl = 'https://legallas.coloradostartups.workers.dev/mcp';
    execFileSync(
      binPath,
      ['--character', 'legallas', '--client', 'antigravity', '--mcp-url', legallasUrl],
      { encoding: 'utf8', env: cliEnv },
    );
    const mergedHome = JSON.parse(readFileSync(homeCfgPath, 'utf8')) as {
      mcpServers: Record<string, { serverUrl: string }>;
    };
    assert.equal(mergedHome.mcpServers.linken?.serverUrl, linkenUrl);
    assert.equal(mergedHome.mcpServers.legallas?.serverUrl, legallasUrl);
    const backups = readdirSync(dirname(homeCfgPath)).filter((name) => name.startsWith('mcp_config.json.bak.'));
    assert.ok(backups.length >= 1, 'CLI update must create a timestamped .bak backup');
    for (const bak of backups) {
      assert.equal(statSync(join(dirname(homeCfgPath), bak)).mode & 0o777, 0o600);
    }

    const rmLinkenOut = execFileSync(
      binPath,
      ['--character', 'linken', '--client', 'antigravity', '--remove'],
      { encoding: 'utf8', env: cliEnv },
    );
    assert.ok(rmLinkenOut.includes('Updated'));
    assert.equal(statSync(homeCfgPath).mode & 0o777, 0o600);
    const afterHomeRm = JSON.parse(readFileSync(homeCfgPath, 'utf8')) as {
      mcpServers: Record<string, { serverUrl: string }>;
    };
    assert.equal(Object.hasOwn(afterHomeRm.mcpServers, 'linken'), false);
    assert.equal(afterHomeRm.mcpServers.legallas?.serverUrl, legallasUrl);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wizard Antigravity recipe, 23-host auth badges, and CK-1 client IDs match @colorado-startups/character-kit v1.9.0', async () => {
  const { buildValidatedRecipes, formatAuthCapabilityBadge, renderWizardForCharacter, seedWizardUrls } = await import('../ui/src-ts/wizard.ts');
  const kitPkg = JSON.parse(
    readFileSync(join(ROOT, 'node_modules', '@colorado-startups', 'character-kit', 'package.json'), 'utf8'),
  ) as { version: string };
  assert.equal(kitPkg.version, '1.10.2');
  assert.equal(AI_CLIENTS.length, 33);

  for (const character of CHARACTERS) {
    const url = `https://${character.slug}.coloradostartups.workers.dev/mcp`;
    const stdioPackage = `@colorado-startups/${character.slug}-mcp`;
    const validated = buildValidatedRecipes(character, url, 'hermes');
    assert.equal(validated.otherRecipes.length, 32);
    const agy = validated.otherRecipes.find((r) => r.id === 'antigravity');
    assert.ok(agy, `Missing Antigravity recipe for ${character.slug}`);
    assert.equal(agy.name, 'Antigravity');
    assert.equal(agy.configPath, '~/.gemini/antigravity/mcp_config.json');
    assert.equal(agy.remoteCli, `agy mcp add --type http ${character.slug} ${url}`);
    assert.equal(agy.stdioCli, `agy mcp add ${character.slug} -- npx -y ${stdioPackage}`);
    assert.deepEqual(JSON.parse(agy.remoteConfig), {
      mcpServers: { [character.slug]: { serverUrl: url } },
    });
    const { renderClientRecipe: renderAacClientRecipe } = await import('@colorado-startups/ai-application-connectors/registry');
    assert.deepEqual(
      agy,
      renderAacClientRecipe('antigravity', {
        slug: character.slug,
        name: character.name,
        mcpUrl: url,
        stdioPackage,
      }),
    );
    const { configPaths: _ignoredPaths, ...agyWithoutPaths } = agy;
    assert.deepEqual(
      agyWithoutPaths,
      renderClientRecipe('antigravity', {
        slug: character.slug,
        name: character.name,
        mcpUrl: url,
        stdioPackage,
      }),
    );
  }

  const linken = CHARACTERS.find((c) => c.slug === 'linken')!;
  const linkenUrl = 'https://linken.coloradostartups.workers.dev/mcp';
  const expectedCli = `agy mcp add --type http linken ${linkenUrl}`;
  const dom = createFakeDom([
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'featuredHostCard',
    'otherHostsList',
  ]);
  const summaryEl = { textContent: '' };
  const origQuerySelector = dom.doc.querySelector.bind(dom.doc);
  dom.doc.querySelector = ((sel: string) =>
    sel === '#otherHostsDrawer summary' ? (summaryEl as unknown as Element) : origQuerySelector(sel)) as Document['querySelector'];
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
    seedWizardUrls({});
    renderWizardForCharacter(linken, 'hermes');
    assert.equal(summaryEl.textContent, 'Already use another AI app? (22 supported hosts)');
    const featuredCard = dom.byId.get('featuredHostCard')!;
    const featuredBadge = featuredCard.children[0]?.children[1];
    assert.equal(featuredBadge?.textContent, 'MCP-Guided / DCR');
    assert.equal(featuredBadge?.dataset.authKind, 'mcp-dcr');

    const urlInput = dom.byId.get('wizardMcpUrlInput')!;
    urlInput.value = linkenUrl;
    urlInput.dispatch('input');

    const otherList = dom.byId.get('otherHostsList')!;
    assert.equal(otherList.children.length, 22);
    const findRow = (label: string) =>
      otherList.children.find((row) => row.children[0]?.children[0]?.textContent === label);

    const agyRow = findRow('Antigravity');
    assert.ok(agyRow, 'Antigravity row missing in #otherHostsList');
    assert.equal(agyRow.children[0].children[1]?.textContent, 'OAuth');
    assert.equal(agyRow.children[0].children[1]?.dataset.authKind, 'oauth');
    const copyBtn = agyRow.children[0].children[2];
    assert.equal(copyBtn.textContent, 'Copy CLI');
    assert.equal(agyRow.children[1]?.textContent, expectedCli);

    assert.equal(findRow('Claude')?.children[0].children[1]?.textContent, 'OAuth');
    assert.equal(findRow('Zed [OSS]')?.children[0].children[1]?.textContent, 'OAuth');
    assert.equal(findRow('BoodleBox')?.children[0].children[1]?.textContent, 'MCP-Guided / DCR');
    assert.equal(findRow('Devin')?.children[0].children[1]?.textContent, 'MCP-Guided / DCR');
    assert.equal(findRow('Ollama [OSS]')?.children[0].children[1]?.textContent, 'MCP-Guided');
    assert.equal(findRow('Mistral Vibe [OSS]')?.children[0].children[1]?.textContent, 'MCP-Guided');

    assert.equal(
      formatAuthCapabilityBadge({ authModes: ['oauth21_dcr', 'pairing_code'], recommendedOAuthProvider: 'github' }).kind,
      'oauth',
    );
    assert.equal(
      formatAuthCapabilityBadge({ authModes: ['oauth21_dcr', 'pairing_code'], recommendedOAuthProvider: null }).kind,
      'mcp-dcr',
    );
    assert.equal(
      formatAuthCapabilityBadge({ authModes: ['pairing_code'], recommendedOAuthProvider: null }).kind,
      'mcp-guided',
    );

    copyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(copied, [expectedCli]);
  } finally {
    seedWizardUrls({});
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
    if (prevNav) {
      Object.defineProperty(globalThis, 'navigator', prevNav);
    }
  }

  // Temp-dir CLI tests for newly added/reconciled CK-1 client IDs.
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'colympus-ck1-clients-'));
  try {
    const vibeCfg = join(tmpDir, 'vibe-config.toml');
    const vibeRes = wireClientConfig({
      clientId: 'mistral-vibe',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: vibeCfg,
    });
    assert.equal(vibeRes.changed, true);
    assert.equal(statSync(vibeCfg).mode & 0o777, 0o600);
    assert.ok(readFileSync(vibeCfg, 'utf8').includes('[[mcp_servers]]'));

    const clineCfg = join(tmpDir, 'cline_mcp_settings.json');
    wireClientConfig({
      clientId: 'cline',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: clineCfg,
    });
    const clineJson = JSON.parse(readFileSync(clineCfg, 'utf8')) as { mcpServers: Record<string, { type?: string; url?: string }> };
    assert.equal(clineJson.mcpServers.linken?.type, 'streamableHttp');
    assert.equal(clineJson.mcpServers.linken?.url, linkenUrl);

    const kiloCfg = join(tmpDir, 'kilo.json');
    wireClientConfig({
      clientId: 'kilo',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: kiloCfg,
    });
    const kiloJson = JSON.parse(readFileSync(kiloCfg, 'utf8')) as { mcp: Record<string, { url?: string }> };
    assert.equal(kiloJson.mcp.linken?.url, linkenUrl);

    const kiroCfg = join(tmpDir, 'kiro-mcp.json');
    wireClientConfig({
      clientId: 'kiro',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: kiroCfg,
    });
    const kiroJson = JSON.parse(readFileSync(kiroCfg, 'utf8')) as { mcpServers: Record<string, { url?: string }> };
    assert.equal(kiroJson.mcpServers.linken?.url, linkenUrl);

    const windsurfCfg = join(tmpDir, 'windsurf-alias.json');
    wireClientConfig({
      clientId: 'windsurf',
      characterSlug: 'linken',
      mcpUrl: linkenUrl,
      filePath: windsurfCfg,
    });
    const windsurfJson = JSON.parse(readFileSync(windsurfCfg, 'utf8')) as { mcpServers: Record<string, { serverUrl?: string }> };
    assert.equal(windsurfJson.mcpServers.linken?.serverUrl, linkenUrl);

    const boodleClient = getClient('boodlebox');
    assert.ok(boodleClient);
    assert.equal(boodleClient.configFormat, 'portal');
    assert.throws(
      () =>
        wireClientConfig({
          clientId: 'boodlebox',
          characterSlug: 'linken',
          mcpUrl: linkenUrl,
          filePath: join(tmpDir, 'boodle.json'),
        }),
      /portal|manual|no local config/i,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('desktop-linux build.rs declares explicit wire_hermes_config ACL and capabilities/default.json trims unused permissions', () => {
  const buildRs = readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'build.rs'), 'utf8');
  assert.ok(buildRs.includes('tauri_build::try_build'));
  assert.ok(buildRs.includes('AppManifest::new()'));
  for (const cmd of [
    'wire_hermes_config',
    'legallas_bundle_status',
    'legallas_configure_pq_room',
    'legallas_pq_room_status',
    'legallas_clear_pq_room',
    'legallas_sync_pick_folder',
    'legallas_sync_configure',
    'legallas_sync_set_token',
    'legallas_sync_has_token',
    'legallas_sync_delete_token',
    'legallas_sync_migrate_token',
    'legallas_sync_status',
    'legallas_sync_run',
    'legallas_sync_list_logs',
    'detect_ai_clients',
    'wire_ai_client_config',
  ]) {
    assert.ok(buildRs.includes(`"${cmd}"`), `build.rs must declare ${cmd}`);
  }
  assert.equal(buildRs.includes('tauri_build::build()'), false);

  const defaultCap = JSON.parse(
    readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'capabilities', 'default.json'), 'utf8'),
  ) as {
    windows: string[];
    permissions: Array<string | { identifier: string }>;
  };
  assert.deepEqual(defaultCap.windows, ['main']);
  const permIds = defaultCap.permissions.map((p) => (typeof p === 'string' ? p : p.identifier));
  assert.equal(permIds.includes('allow-wire-hermes-config'), true);
  assert.equal(permIds.includes('allow-legallas-bundle-status'), true);
  assert.equal(permIds.includes('character-kit:allow-iap-entitlements'), true);

  const requiredWizardPerms = [
    'character-kit:allow-cf-connect',
    'character-kit:allow-cf-disconnect',
    'character-kit:allow-cf-accounts',
    'character-kit:allow-cf-deploy',
    'character-kit:allow-cf-deploy-room',
    'character-kit:allow-cf-remove',
    'character-kit:allow-hf-connect',
    'character-kit:allow-hf-disconnect',
    'character-kit:allow-hf-whoami',
    'character-kit:allow-hf-check-gated-models',
    'character-kit:allow-hf-create-space',
    'character-kit:allow-hf-upload-space',
    'character-kit:allow-pq-auth-start-login',
    'character-kit:allow-pq-auth-session-status',
    'character-kit:allow-pq-auth-logout',
    'character-kit:allow-pq-auth-fetch-authenticated',
    'character-kit:allow-pq-passkey-available',
    'character-kit:allow-pq-passkey-register',
    'character-kit:allow-pq-passkey-authenticate',
    'allow-legallas-configure-pq-room',
    'allow-legallas-pq-room-status',
    'allow-legallas-clear-pq-room',
    'allow-legallas-sync-pick-folder',
    'allow-legallas-sync-configure',
    'allow-legallas-sync-set-token',
    'allow-legallas-sync-has-token',
    'allow-legallas-sync-delete-token',
    'allow-legallas-sync-migrate-token',
    'allow-legallas-sync-status',
    'allow-legallas-sync-run',
    'allow-legallas-sync-list-logs',
    'allow-detect-ai-clients',
    'allow-wire-ai-client-config',
  ];
  for (const required of requiredWizardPerms) {
    assert.equal(permIds.includes(required), true, `capabilities/default.json must allow ${required}`);
  }

  const forbiddenPrefixes = [
    'character-kit:allow-gh-',
    'character-kit:allow-oauth-loopback-',
    'character-kit:allow-approve-',
  ];
  const forbiddenExact = new Set([
    'character-kit:allow-cf-set-secrets',
    'character-kit:allow-secret-get',
    'character-kit:allow-iap-catalog',
    'character-kit:allow-iap-purchase',
    'character-kit:allow-iap-restore',
  ]);
  for (const id of permIds) {
    for (const prefix of forbiddenPrefixes) {
      assert.equal(id.startsWith(prefix), false, `capabilities/default.json must omit unused ${id}`);
    }
    assert.equal(forbiddenExact.has(id), false, `capabilities/default.json must omit unused ${id}`);
  }

  const approveCap = JSON.parse(
    readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'capabilities', 'approve.json'), 'utf8'),
  ) as {
    windows: string[];
    permissions: Array<string | { identifier: string }>;
  };
  assert.deepEqual(approveCap.windows, ['approve-*']);
  const approveIds = approveCap.permissions.map((p) => (typeof p === 'string' ? p : p.identifier));
  assert.equal(approveIds.includes('allow-wire-hermes-config'), false);
  assert.equal(approveIds.includes('allow-legallas-bundle-status'), false);
  for (const required of requiredWizardPerms) {
    assert.equal(approveIds.includes(required), false, `capabilities/approve.json must exclude ${required}`);
  }
});

test('probeHeroEndpoint enforces HTTPS/private/PRC/loopback guards, zero unconfigured calls, and classifies Linken MCP + A2A responses', async () => {
  const { formatProbeSummary, probeHeroEndpoint, validateProbeEndpointUrl } = await import('../ui/src-ts/probe.ts');
  const calls: Array<{ url: string; maxBytes: number | null | undefined }> = [];
  const record = (handler: (url: string) => Promise<{ status?: number; bodyPrefix?: string }>) => {
    return async (url: string, maxBytes?: number | null) => {
      calls.push({ url, maxBytes });
      return handler(url);
    };
  };

  // Empty URL makes 0 network calls and stays in Sample Mode.
  const emptyRes = await probeHeroEndpoint({
    rawUrl: '   ',
    fetchPublicHttps: record(async () => ({ status: 200 })),
  });
  assert.equal(emptyRes.state, 'sample');
  assert.equal(emptyRes.label, 'Sample Mode');
  assert.equal(calls.length, 0);

  // Blocked URLs make 0 network calls.
  const blockedUrls = [
    'http://linken.coloradostartups.workers.dev/mcp',
    'https://user:pass@linken.coloradostartups.workers.dev/mcp',
    'https://example.com/mcp',
    'https://demo.example./mcp',
    'https://localhost/mcp',
    'https://app.localhost/mcp',
    'https://printer.local/mcp',
    'https://secret.internal/mcp',
    'https://127.0.0.1/mcp',
    'https://10.0.0.1/mcp',
    'https://172.16.0.5/mcp',
    'https://192.168.1.10/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/mcp',
    'https://[::1]/mcp',
    'https://[fc00::1]/mcp',
    'https://[fe80::1]/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://api.deepseek.com/mcp',
  ];
  for (const bad of blockedUrls) {
    const check = validateProbeEndpointUrl(bad);
    assert.equal(check.ok, false, `Expected blocked probe URL: ${bad}`);
    const res = await probeHeroEndpoint({
      rawUrl: bad,
      fetchPublicHttps: record(async () => ({ status: 200 })),
    });
    assert.equal(res.state, 'error', `Expected error state for ${bad}`);
    assert.equal(res.label, 'Probe Blocked', `Expected Probe Blocked for ${bad}`);
  }
  assert.equal(calls.length, 0, 'Blocked URLs must never call fetchPublicHttps');

  const linkenUrl = 'https://linken.coloradostartups.workers.dev/mcp';
  const linkenCardUrl = 'https://linken.coloradostartups.workers.dev/.well-known/agent-card.json';

  // Browser preview (no native IPC bridge) stays in Sample Mode with 0 network calls.
  const noIpcRes = await probeHeroEndpoint({ rawUrl: linkenUrl, fetchPublicHttps: null });
  assert.equal(noIpcRes.state, 'unavailable');
  assert.equal(noIpcRes.label, 'Sample Mode');
  assert.equal(calls.length, 0);

  // 200 JSON /mcp + 200 A2A agent-card.json.
  calls.length = 0;
  const ok200 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async (url) => {
      if (url === linkenUrl) {
        return {
          status: 200,
          bodyPrefix: JSON.stringify({ service: 'linken-mcp', mcp_protocol_version: '2025-11-25' }),
        };
      }
      if (url === linkenCardUrl) {
        return {
          status: 200,
          bodyPrefix: JSON.stringify({ name: 'Linken', protocolVersion: 'a2a/1.0', skills: [{ id: 'signal' }, { id: 'post' }] }),
        };
      }
      return { status: 404 };
    }),
  });
  assert.equal(ok200.state, 'connected');
  assert.equal(ok200.label, 'Connected');
  assert.equal(ok200.mcpStatus, 200);
  assert.ok(ok200.mcpDetail.includes('linken-mcp'));
  assert.equal(ok200.agentCard?.reachable, true);
  assert.equal(ok200.agentCard?.name, 'Linken');
  assert.equal(ok200.agentCard?.skillsCount, 2);
  assert.equal(calls.length, 2);
  assert.ok(formatProbeSummary(ok200).includes('A2A card: reachable (Linken, a2a/1.0, 2 skills)'));

  // 405 POST-only Streamable HTTP /mcp + 200 A2A card.
  const ok405 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async (url) => (url === linkenUrl
      ? { status: 405, bodyPrefix: '' }
      : { status: 200, bodyPrefix: JSON.stringify({ name: 'Linken', version: '1.2.0', skills: [{ id: 's1' }] }) })),
  });
  assert.equal(ok405.state, 'connected');
  assert.equal(ok405.label, 'Connected');
  assert.ok(ok405.mcpDetail.includes('POST-only'));
  assert.equal(ok405.agentCard?.reachable, true);

  // 200 /mcp + 404 optional agent-card.json stays Connected.
  const card404 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async (url) => (url === linkenUrl ? { status: 200, bodyPrefix: '{}' } : { status: 404 })),
  });
  assert.equal(card404.state, 'connected');
  assert.equal(card404.agentCard?.reachable, false);
  assert.equal(card404.agentCard?.status, 404);

  // 401 -> auth_required; 302 redirect -> error; 503 -> error.
  const auth401 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async () => ({ status: 401 })),
  });
  assert.equal(auth401.state, 'auth_required');
  assert.equal(auth401.label, 'Auth Required');

  const redir302 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async () => ({ status: 302 })),
  });
  assert.equal(redir302.state, 'error');
  assert.ok(redir302.mcpDetail.includes('redirects are disabled'));

  const err503 = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    fetchPublicHttps: record(async () => ({ status: 503 })),
  });
  assert.equal(err503.state, 'error');
  assert.ok(err503.mcpDetail.includes('503'));

  // Bounded timeout classifies as error without hanging.
  calls.length = 0;
  const timedOut = await probeHeroEndpoint({
    rawUrl: linkenUrl,
    timeoutMs: 25,
    fetchPublicHttps: record(() => new Promise(() => {})),
  });
  assert.equal(timedOut.state, 'error');
  assert.ok(timedOut.mcpDetail.includes('timed out'));
  assert.equal(calls.length, 1, 'Timeout on /mcp must skip agent-card follow-up');
});

test('wizard probe button syncs Direct Desk connection badge, keeps strict CSP, and never persists probe state', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const {
    clearWizardProbeCache,
    getWizardProbeResult,
    renderWizardForCharacter,
    seedWizardUrls,
    setWizardNativeActions,
  } = await import('../ui/src-ts/wizard.ts');
  const { sanitizePersistedState } = await import('../ui/src-ts/state.ts');

  const linken = CHARACTERS.find((c) => c.slug === 'linken')!;
  const other = CHARACTERS.find((c) => c.slug !== 'linken')!;
  const linkenUrl = 'https://linken.coloradostartups.workers.dev/mcp';
  const linkenCardUrl = 'https://linken.coloradostartups.workers.dev/.well-known/agent-card.json';

  const dom = createFakeDom([
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'wizardProbeBtn',
    'wizardConnectionBadge',
    'wizardProbeStatus',
    'featuredHostCard',
    'otherHostsList',
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'byokConsentCopy',
    'cloudConsentCheck',
    'byokConsentCheckLabel',
    'byokKeyInput',
    'saveKeyBtn',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
    'deskConnectionBadge',
  ]);
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });

  const ipcCalls: string[] = [];
  try {
    seedWizardUrls({});
    const desk = initDesk({
      ipc: null,
      initialCharacter: linken,
      initialUnlocked: true,
    });
    setWizardNativeActions({
      fetchPublicHttps: async (url) => {
        ipcCalls.push(url);
        if (url === linkenUrl) {
          return { status: 405, bodyPrefix: '' };
        }
        if (url === linkenCardUrl) {
          return {
            status: 200,
            bodyPrefix: JSON.stringify({ name: 'Linken', protocolVersion: 'a2a/1.0', skills: [{ id: 'signal' }] }),
          };
        }
        return { status: 404 };
      },
      onProbeResult: (slug, result) => {
        if (slug === 'linken') {
          desk.setConnectionStatus(result);
        }
      },
    });

    const urlInput = dom.byId.get('wizardMcpUrlInput')!;
    const probeBtn = dom.byId.get('wizardProbeBtn')!;
    const wizardBadge = dom.byId.get('wizardConnectionBadge')!;
    const probeStatus = dom.byId.get('wizardProbeStatus')!;
    const deskBadge = dom.byId.get('deskConnectionBadge')!;

    renderWizardForCharacter(linken, 'hermes');
    assert.equal(probeBtn.disabled, true);
    assert.equal(wizardBadge.dataset.state, 'sample');
    assert.equal(wizardBadge.textContent, 'Sample Mode');
    desk.setConnectionStatus(getWizardProbeResult(linken.slug));
    assert.equal(deskBadge.dataset.state, 'sample');
    assert.equal(deskBadge.textContent, 'Sample Mode');
    assert.equal(ipcCalls.length, 0, 'Unconfigured render must make 0 outbound calls');

    // Typing a valid URL enables Test Connection without triggering network calls.
    urlInput.value = linkenUrl;
    urlInput.dispatch('input');
    assert.equal(probeBtn.disabled, false);
    assert.equal(ipcCalls.length, 0, 'Typing must make 0 outbound calls');

    // Explicit click runs the probe and flips both badges to Connected.
    probeBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(ipcCalls, [linkenUrl, linkenCardUrl]);
    assert.equal(wizardBadge.dataset.state, 'connected');
    assert.equal(wizardBadge.textContent, 'Connected');
    assert.equal(deskBadge.dataset.state, 'connected');
    assert.equal(deskBadge.textContent, 'Connected');
    assert.ok(probeStatus.textContent.includes('A2A card: reachable'));

    // Switching to an unconfigured teammate resets badges to Sample Mode.
    desk.setCharacter(other);
    desk.setConnectionStatus(getWizardProbeResult(other.slug));
    renderWizardForCharacter(other, 'hermes');
    assert.equal(wizardBadge.dataset.state, 'sample');
    assert.equal(wizardBadge.textContent, 'Sample Mode');
    assert.equal(deskBadge.dataset.state, 'sample');
    assert.equal(deskBadge.textContent, 'Sample Mode');
    assert.equal(probeBtn.disabled, true);

    // State allowlist stays exactly 11 fields with zero probe/secret keys.
    const dirty = {
      schemaVersion: 1,
      activeSlug: 'linken',
      probeResultsBySlug: { linken: { state: 'connected' } },
      apiKey: 'not-allowed',
    } as unknown as Parameters<typeof sanitizePersistedState>[0];
    const clean = sanitizePersistedState(dirty);
    assert.equal(Object.keys(clean).length, 11);
    assert.equal('probeResultsBySlug' in clean, false);
    assert.equal('apiKey' in clean, false);

    // Strict CSP remains unchanged.
    const html = readFileSync(join(ROOT, 'ui', 'index.html'), 'utf8');
    assert.ok(html.includes("connect-src 'self' ipc: http://ipc.localhost;"));
  } finally {
    clearWizardProbeCache();
    seedWizardUrls({});
    setWizardNativeActions({});
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('migrates legacy resourzeus state, quest completions, and CLI removal cleanly (Decision 156)', async () => {
  const { sanitizePersistedState } = await import('../ui/src-ts/state.ts');
  const { createColympusQuestController } = await import('../ui/src-ts/quests.ts');
  const migrated = sanitizePersistedState({
    schemaVersion: 1,
    activeSlug: 'resourzeus',
    wizardUrlsBySlug: {
      resourzeus: 'https://resourzeus.coloradostartups.org/mcp',
      knowstor: 'https://knowstor.coloradostartups.org/mcp',
    },
    deskDraftsBySlug: {
      resourzeus: 'Old desk draft',
    },
    handoffDraftsBySlug: {
      resourzeus: { to: 'legallas', summary: 'Old outgoing handoff' },
      leaderbeard: { to: 'resourzeus', summary: 'Send digest' },
    },
    recalledDrafts: [
      { id: 'r1', from: 'resourzeus', to: 'perkules', summary: 'Recalled old draft' },
      { id: 'r2', from: 'perkules', to: 'resourzeus', summary: 'Recalled inbound draft' },
    ],
    questProgress: {
      completed: {
        'resourzeus-q1': { completedAt: '2026-12-20T00:00:00Z', evidence: 'live-desk:resourzeus:ollama_local:turn1' },
        'resourzeus-q2': { completedAt: '2026-12-20T01:00:00Z', evidence: 'live-handoff:resourzeus->legallas:h1' },
      },
    },
  });
  assert.equal(migrated.activeSlug, 'knowstor');
  assert.equal(migrated.wizardUrlsBySlug.knowstor, 'https://knowstor.coloradostartups.org/mcp');
  assert.equal(migrated.wizardUrlsBySlug.resourzeus, undefined);
  assert.equal(migrated.deskDraftsBySlug.knowstor, 'Old desk draft');
  assert.equal(migrated.handoffDraftsBySlug.knowstor?.summary, 'Old outgoing handoff');
  assert.equal(migrated.handoffDraftsBySlug.leaderbeard?.to, 'knowstor');
  assert.equal(migrated.recalledDrafts[0]?.from, 'knowstor');
  assert.equal(migrated.recalledDrafts[1]?.to, 'knowstor');
  assert.ok(migrated.questProgress.completed['knowstor-q1']);
  assert.ok(migrated.questProgress.completed['knowstor-q2']);
  assert.equal(migrated.questProgress.completed['resourzeus-q1'], undefined);

  // Prototype keys stay untouched and canonical knowstor wins even when listed before legacy resourzeus
  const protoCheck = sanitizePersistedState({
    schemaVersion: 1,
    activeSlug: '__proto__',
    wizardUrlsBySlug: {
      knowstor: 'https://knowstor.coloradostartups.org/mcp',
      resourzeus: 'https://resourzeus.coloradostartups.org/mcp',
    },
    questProgress: {
      completed: {
        'knowstor-q1': { completedAt: '2026-12-21T00:00:00Z', evidence: 'live-desk:knowstor:ollama_local:new1' },
        'resourzeus-q1': { completedAt: '2026-12-20T00:00:00Z', evidence: 'live-desk:resourzeus:ollama_local:old1' },
        __proto__: { completedAt: '2026-12-20T00:00:00Z', evidence: 'live-desk:x:ollama_local:bad' },
      } as unknown as Record<string, { completedAt: string; evidence: string }>,
    },
  });
  assert.equal(protoCheck.activeSlug, '__proto__');
  assert.equal(protoCheck.wizardUrlsBySlug.knowstor, 'https://knowstor.coloradostartups.org/mcp');
  assert.equal(protoCheck.questProgress.completed['knowstor-q1']?.evidence, 'live-desk:knowstor:ollama_local:new1');

  // Legacy-only official endpoint upgrades to canonical knowstor host; custom legacy endpoint stays untouched
  const legacyOnlyOfficial = sanitizePersistedState({
    schemaVersion: 1,
    wizardUrlsBySlug: {
      resourzeus: 'https://resourzeus.coloradostartups.org/mcp',
    },
  });
  assert.equal(legacyOnlyOfficial.wizardUrlsBySlug.knowstor, 'https://knowstor.coloradostartups.org/mcp');
  assert.equal(legacyOnlyOfficial.wizardUrlsBySlug.resourzeus, undefined);

  const legacyOnlyCustom = sanitizePersistedState({
    schemaVersion: 1,
    wizardUrlsBySlug: {
      resourzeus: 'https://custom-knowstor.coloradostartups.org/mcp',
    },
  });
  assert.equal(legacyOnlyCustom.wizardUrlsBySlug.knowstor, 'https://custom-knowstor.coloradostartups.org/mcp');

  // Query-bearing legacy URLs keep their options untouched
  const legacyWithQuery = sanitizePersistedState({
    schemaVersion: 1,
    wizardUrlsBySlug: {
      resourzeus: 'https://resourzeus.coloradostartups.org/mcp?mode=read',
    },
  });
  assert.equal(legacyWithQuery.wizardUrlsBySlug.knowstor, 'https://resourzeus.coloradostartups.org/mcp?mode=read');

  const rosterManifest = JSON.parse(readFileSync(join(ROOT, 'roster', 'characters.json'), 'utf8'));
  const questCtrl = createColympusQuestController({
    manifest: rosterManifest,
    initialCompleted: {
      'resourzeus-q1': { completedAt: '2026-12-20T00:00:00Z', evidence: 'live-desk:resourzeus:ollama_local:turn1' },
      'resourzeus-q2': { completedAt: '2026-12-20T01:00:00Z', evidence: 'live-handoff:resourzeus->legallas:h1' },
    },
  });
  const snap = questCtrl.snapshot();
  assert.equal(snap.earnedXp, 235);
  assert.equal(snap.completedCount, 2);

  // CLI allows removing legacy resourzeus entry while rejecting new resourzeus additions
  const tmpDir = mkdtempSync(join(os.tmpdir(), 'colympus-legacy-cli-'));
  try {
    const cfgPath = join(tmpDir, 'config.yaml');
    writeFileSync(
      cfgPath,
      'mcp_servers:\n  # character-kit:begin resourzeus\n  resourzeus:\n    url: "https://resourzeus.coloradostartups.org/mcp"\n  # character-kit:end resourzeus\n  keepme:\n    url: "https://keep.example.org/mcp"\n',
      'utf8',
    );
    assert.throws(
      () =>
        wireClientConfig({
          clientId: 'hermes',
          characterSlug: 'resourzeus',
          mcpUrl: 'https://resourzeus.coloradostartups.org/mcp',
          filePath: cfgPath,
        }),
      /Unknown Colympus character/,
    );
    const removed = wireClientConfig({
      clientId: 'hermes',
      characterSlug: 'resourzeus',
      filePath: cfgPath,
      remove: true,
    });
    assert.equal(removed.changed, true);
    const after = readFileSync(cfgPath, 'utf8');
    assert.equal(after.includes('resourzeus:'), false);
    assert.equal(after.includes('keepme:'), true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('entitlement helpers scope fullTeam to unlockedSlugs in Store modes and keep OSS always_unlocked', async () => {
  const { createColympusRoster, isAlwaysUnlockedEntitlement, isEntitlementSlugUnlocked } = await import(
    '../ui/src-ts/handoffs.ts'
  );
  const hallSlugs = [
    'assistwen',
    'calendriel',
    'gameia',
    'guildalf',
    'leaderbeard',
    'legallas',
    'linken',
    'perkules',
    'knowstor',
    'webseidon',
  ];
  const terraceSlugs = ['magelin', 'vidionys', 'foloki', 'songstrider', 'vocalrie'];
  const rosterManifest = JSON.parse(readFileSync(join(ROOT, 'roster', 'characters.json'), 'utf8'));

  // Non-OSS modes with fullTeam=true unlock only the 10 cataloged Hall slugs (synthetic SKU only).
  for (const mode of ['store_kit2', 'winrt_store', 'sample_only'] as const) {
    const storeSnap: EntitlementSnapshot = {
      mode,
      fullTeam: true,
      unlockedSlugs: hallSlugs,
      purchasedSkus: mode === 'sample_only' ? [] : ['example.full_team'],
    };
    assert.equal(isAlwaysUnlockedEntitlement(storeSnap, true), false, `${mode} must not be always unlocked`);
    for (const slug of hallSlugs) {
      assert.equal(isEntitlementSlugUnlocked(storeSnap, slug, true), true, `${mode}: ${slug} should be unlocked`);
    }
    assert.equal(isEntitlementSlugUnlocked(storeSnap, '  LEGALLAS  ', true), true, `${mode}: case-insensitive trim`);
    for (const slug of terraceSlugs) {
      assert.equal(
        isEntitlementSlugUnlocked(storeSnap, slug, true),
        false,
        `${mode}: ${slug} should remain in Sample Mode`,
      );
    }
    assert.equal(isEntitlementSlugUnlocked(storeSnap, '   ', true), false);

    const storeRoster = createColympusRoster(
      rosterManifest.characters,
      isAlwaysUnlockedEntitlement(storeSnap, true),
    );
    storeRoster.setUnlocked(storeSnap.unlockedSlugs, storeSnap.mode === 'always_unlocked');
    assert.equal(storeRoster.snapshot().unlockedCount, 10, `${mode} unlocked count`);
  }

  // OSS always_unlocked unlocks all 15 desks even when unlockedSlugs is empty.
  const ossSnap: EntitlementSnapshot = {
    mode: 'always_unlocked',
    fullTeam: true,
    unlockedSlugs: [],
    purchasedSkus: [],
  };
  assert.equal(isAlwaysUnlockedEntitlement(ossSnap, false), true);
  for (const slug of [...hallSlugs, ...terraceSlugs]) {
    assert.equal(isEntitlementSlugUnlocked(ossSnap, slug, false), true, `${slug} should be unlocked in OSS`);
  }
  const ossRoster = createColympusRoster(
    rosterManifest.characters,
    isAlwaysUnlockedEntitlement(ossSnap, false),
  );
  ossRoster.setUnlocked(ossSnap.unlockedSlugs, ossSnap.mode === 'always_unlocked');
  assert.equal(ossRoster.snapshot().unlockedCount, 15);

  // Null entitlement fallback honors Store vs OSS boundary.
  assert.equal(isAlwaysUnlockedEntitlement(null, false), true);
  assert.equal(isAlwaysUnlockedEntitlement(null, true), false);
  assert.equal(isEntitlementSlugUnlocked(null, 'magelin', false), true);
  assert.equal(isEntitlementSlugUnlocked(null, 'magelin', true), false);
});

test('Direct Desk controls enforce strict CSP, write-only Keychain custody, and md save allowlist', () => {
  const expectedIds = [
    'deskExportBtn',
    'deskResetBtn',
    'byokKeyStatusBadge',
    'removeKeyBtn',
    'clearAllKeysBtn',
    'byokClearConfirmRow',
    'byokClearConfirmText',
    'confirmClearAllKeysBtn',
    'cancelClearAllKeysBtn',
    'deskResetConfirmRow',
    'deskResetConfirmText',
    'confirmResetChatBtn',
    'cancelResetChatBtn',
    'deskActionStatus',
  ];
  for (const rel of ['ui/index.html', 'ui/dist/index.html']) {
    const html = readFileSync(join(ROOT, rel), 'utf8');
    for (const id of expectedIds) {
      assert.ok(html.includes(`id="${id}"`), `${rel} missing #${id}`);
    }
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, `${rel} must not contain inline event handlers`);
  }

  const deskSource = readFileSync(join(ROOT, 'ui/src-ts/desk.ts'), 'utf8');
  assert.equal(/secretGet|secret_get/.test(deskSource), false, 'desk.ts must never reference secretGet or secret_get');
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML/.test(deskSource), false, 'desk.ts must never use HTML injection sinks');
  assert.equal(/window\.confirm|\bconfirm\(/.test(deskSource), false, 'desk.ts must use inline confirmations instead of window.confirm');

  const libRs = readFileSync(join(ROOT, 'desktop-linux/src-tauri/src/lib.rs'), 'utf8');
  assert.ok(libRs.includes('config.readable_secrets = Vec::new();'));
  assert.ok(libRs.includes('String::from("md")'), 'Linux desktop config must allow .md in allowed_save_extensions');
});

test('Direct Desk Keychain status, delete, clear-all confirmation, race guard, and web preview disabled state', async () => {
  const { KEY_BY_PROVIDER, initDesk } = await import('../ui/src-ts/desk.ts');
  assert.equal(KEY_BY_PROVIDER.anthropic, 'anthropic_api_key');
  assert.equal(KEY_BY_PROVIDER.openai, 'openai_api_key');
  assert.equal(KEY_BY_PROVIDER.gemini, 'gemini_api_key');
  assert.equal(KEY_BY_PROVIDER.openrouter, 'openrouter_api_key');

  const deskDomIds = [
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'byokConsentCopy',
    'cloudConsentCheck',
    'byokConsentCheckLabel',
    'byokKeyStatusBadge',
    'byokKeyInput',
    'saveKeyBtn',
    'removeKeyBtn',
    'clearAllKeysBtn',
    'byokClearConfirmRow',
    'confirmClearAllKeysBtn',
    'cancelClearAllKeysBtn',
    'deskExportBtn',
    'deskResetBtn',
    'deskResetConfirmRow',
    'deskResetConfirmText',
    'confirmResetChatBtn',
    'cancelResetChatBtn',
    'deskActionStatus',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ];

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');

  try {
    // 1. Web preview (ipc: null) disables delete and clear-all controls.
    const webDom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: webDom.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const webProvider = webDom.byId.get('deskProviderSelect')!;
    const webBadge = webDom.byId.get('byokKeyStatusBadge')!;
    const webRemove = webDom.byId.get('removeKeyBtn')!;
    const webClearAll = webDom.byId.get('clearAllKeysBtn')!;
    webProvider.value = 'anthropic';
    initDesk({ ipc: null, initialCharacter: CHARACTERS[0], initialUnlocked: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(webBadge.dataset.state, 'unavailable');
    assert.equal(webBadge.textContent, 'Web preview (Keychain unavailable)');
    assert.equal(webRemove.disabled, true);
    assert.equal(webClearAll.disabled, true);

    // 2. Desktop IPC lifecycle: saved/missing states, save, remove, clear-all confirmation, zero secret leakage.
    const dom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const savedKeys = new Map<string, string>();
    const secretOps: string[] = [];
    const deferredResolvers = new Map<string, (val: boolean) => void>();
    let useDeferredHas = false;
    let clearAllShouldFail = false;
    let secretsClearedCallbackCount = 0;

    const fakeIpc = {
      secretHas: async (key: string) => {
        secretOps.push(`has:${key}`);
        if (useDeferredHas && key === 'anthropic_api_key') {
          return new Promise<boolean>((resolve) => {
            deferredResolvers.set(key, resolve);
          });
        }
        return savedKeys.has(key);
      },
      secretSet: async (key: string, val: string) => {
        secretOps.push(`set:${key}`);
        savedKeys.set(key, val);
      },
      secretDelete: async (key: string) => {
        secretOps.push(`delete:${key}`);
        savedKeys.delete(key);
      },
      secretClearAll: async () => {
        secretOps.push('clear_all');
        savedKeys.clear();
        if (clearAllShouldFail) {
          throw new Error('partial keychain failure');
        }
      },
      characterDeskChat: async () => ({ reply: 'ok' }),
    };

    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const badge = dom.byId.get('byokKeyStatusBadge')!;
    const keyInput = dom.byId.get('byokKeyInput')!;
    const saveKeyBtn = dom.byId.get('saveKeyBtn')!;
    const removeKeyBtn = dom.byId.get('removeKeyBtn')!;
    const clearAllKeysBtn = dom.byId.get('clearAllKeysBtn')!;
    const clearConfirmRow = dom.byId.get('byokClearConfirmRow')!;
    const confirmClearAllBtn = dom.byId.get('confirmClearAllKeysBtn')!;
    const cancelClearAllBtn = dom.byId.get('cancelClearAllKeysBtn')!;
    const actionStatus = dom.byId.get('deskActionStatus')!;
    const transcript = dom.byId.get('deskTranscript')!;

    savedKeys.set('openai_api_key', ['sk', 'openai', 'dummy0000000000000000'].join('-'));
    providerSelect.value = 'anthropic';
    initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: CHARACTERS[0],
      initialUnlocked: true,
      onSecretsCleared: () => {
        secretsClearedCallbackCount += 1;
      },
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(badge.dataset.state, 'missing');
    assert.equal(badge.textContent, 'No key saved');
    assert.equal(removeKeyBtn.disabled, true);
    assert.equal(clearAllKeysBtn.disabled, false);

    // Save a dummy Anthropic key: clears input, flips badge to saved, leaks zero characters.
    const dummySecret = ['sk', 'ant', 'dummy1234567890abcdef'].join('-');
    keyInput.value = dummySecret;
    saveKeyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(keyInput.value, '');
    assert.equal(badge.dataset.state, 'saved');
    assert.equal(badge.textContent, 'Key saved in OS Keychain');
    assert.equal(removeKeyBtn.disabled, false);
    assert.equal(actionStatus.textContent, 'Saved anthropic_api_key securely to OS Keychain.');
    assert.equal(actionStatus.textContent.includes(dummySecret), false);
    assert.equal(actionStatus.textContent.includes('dummy123'), false);
    assert.equal(
      transcript.children.some((b) => b.textContent.includes(dummySecret)),
      false,
    );

    // Race-condition guard: stale async secretHas result for anthropic must not overwrite openai status.
    useDeferredHas = true;
    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    useDeferredHas = false;
    providerSelect.value = 'openai';
    providerSelect.dispatch('change');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(badge.dataset.state, 'saved');
    assert.equal(badge.textContent, 'Key saved in OS Keychain');
    const resolveStale = deferredResolvers.get('anthropic_api_key');
    assert.ok(resolveStale);
    resolveStale(false);
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(badge.dataset.state, 'saved', 'Stale secretHas resolution must be ignored');

    // Remove key for active provider only.
    removeKeyBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedKeys.has('openai_api_key'), false);
    assert.equal(savedKeys.has('anthropic_api_key'), true);
    assert.equal(badge.dataset.state, 'missing');
    assert.equal(removeKeyBtn.disabled, true);
    assert.equal(actionStatus.textContent, 'Removed openai_api_key from OS Keychain.');

    // Clear all requires inline confirmation. Cancel preserves remaining keys.
    clearConfirmRow.hidden = true;
    clearAllKeysBtn.dispatch('click');
    assert.equal(clearConfirmRow.hidden, false);
    assert.equal(secretOps.includes('clear_all'), false);
    cancelClearAllBtn.dispatch('click');
    assert.equal(clearConfirmRow.hidden, true);
    assert.equal(savedKeys.has('anthropic_api_key'), true);

    // Confirm Clear All deletes all saved keys, updates badge, and notifies room wizard.
    clearAllKeysBtn.dispatch('click');
    confirmClearAllBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedKeys.size, 0);
    assert.equal(clearConfirmRow.hidden, true);
    assert.equal(badge.dataset.state, 'missing');
    assert.equal(
      actionStatus.textContent,
      'Cleared saved BYOK and room keys from OS Keychain (folder sync tokens unchanged).',
    );
    assert.equal(secretsClearedCallbackCount, 1);

    // Partial failure in secretClearAll still fires onSecretsCleared so cached inventories refresh.
    clearAllShouldFail = true;
    clearAllKeysBtn.dispatch('click');
    confirmClearAllBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(secretsClearedCallbackCount, 2);
    assert.ok(String(dom.byId.get('deskActionStatus')!.textContent).includes('Keychain clear failed'));
    clearAllShouldFail = false;

    // Switching provider hides an open Clear All confirmation.
    clearAllKeysBtn.dispatch('click');
    assert.equal(clearConfirmRow.hidden, false);
    providerSelect.value = 'gemini';
    providerSelect.dispatch('change');
    assert.equal(clearConfirmRow.hidden, true);
    assert.equal(secretOps.some((op) => op.includes('get')), false);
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

test('Direct Desk Reset Chat confirmation clears only the active Hero Agent transcript and liveHistoryByScope', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const dom = createFakeDom([
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'cloudConsentCheck',
    'byokKeyInput',
    'saveKeyBtn',
    'deskResetBtn',
    'deskResetConfirmRow',
    'deskResetConfirmText',
    'confirmResetChatBtn',
    'cancelResetChatBtn',
    'deskActionStatus',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ]);
  const received: Array<{ slug: string; provider: string; messages: Array<{ role: string; content: string }> }> = [];
  let deferNextReply: ((reply: { reply: string }) => void) | null = null;
  let shouldDefer = false;
  const fakeIpc = {
    characterDeskChat: async (req: {
      characterSlug: string;
      provider: string;
      messages: Array<{ role: string; content: string }>;
    }) => {
      received.push({
        slug: req.characterSlug,
        provider: req.provider,
        messages: req.messages.map((m) => ({ ...m })),
      });
      if (shouldDefer) {
        return new Promise<{ reply: string }>((resolve) => {
          deferNextReply = resolve;
        });
      }
      return { reply: `Reply for ${req.characterSlug} (${req.messages.length})` };
    },
    secretSet: async () => {},
  };

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const consentCheck = dom.byId.get('cloudConsentCheck')!;
    const promptInput = dom.byId.get('deskPromptInput')!;
    const form = dom.byId.get('deskForm')!;
    const transcript = dom.byId.get('deskTranscript')!;
    const resetBtn = dom.byId.get('deskResetBtn')!;
    const resetConfirmRow = dom.byId.get('deskResetConfirmRow')!;
    const resetConfirmText = dom.byId.get('deskResetConfirmText')!;
    const confirmResetBtn = dom.byId.get('confirmResetChatBtn')!;
    const cancelResetBtn = dom.byId.get('cancelResetChatBtn')!;
    const actionStatus = dom.byId.get('deskActionStatus')!;

    const heroA = CHARACTERS[0];
    const heroB = CHARACTERS[1];
    providerSelect.value = 'ollama_local';
    const desk = initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: heroA,
      initialUnlocked: true,
    });

    // Turn for heroA on ollama_local.
    promptInput.value = 'Hero A local message';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    // Turn for heroA on anthropic as well (multiple provider scopes).
    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    consentCheck.checked = true;
    consentCheck.dispatch('change');
    promptInput.value = 'Hero A cloud message';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    // Turn for heroB on ollama_local.
    desk.setCharacter(heroB);
    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    promptInput.value = 'Hero B local message';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    // Return to heroA; opening Reset Chat shows confirmation naming heroA.
    desk.setCharacter(heroA);
    resetBtn.dispatch('click');
    assert.equal(resetConfirmRow.hidden, false);
    assert.equal(resetConfirmText.textContent, `Reset conversation and live context for ${heroA.name}?`);

    // Cancel preserves transcript and hides confirmation.
    const countBeforeCancel = transcript.children.length;
    cancelResetBtn.dispatch('click');
    assert.equal(resetConfirmRow.hidden, true);
    assert.equal(transcript.children.length, countBeforeCancel);

    // Switching characters cancels an open reset confirmation.
    resetBtn.dispatch('click');
    assert.equal(resetConfirmRow.hidden, false);
    desk.setCharacter(heroB);
    assert.equal(resetConfirmRow.hidden, true);

    // Back to heroA and confirm reset.
    desk.setCharacter(heroA);
    resetBtn.dispatch('click');
    confirmResetBtn.dispatch('click');
    assert.equal(resetConfirmRow.hidden, true);
    assert.equal(transcript.children.length, 1, 'Reset restores only the initial greeting');
    assert.ok(transcript.children[0]!.textContent.startsWith(`${heroA.name}: `));
    assert.equal(actionStatus.textContent, `Reset conversation and live context for ${heroA.name}.`);

    // Both ollama_local and anthropic scopes for heroA must start with 1 message.
    promptInput.value = 'Hero A fresh local';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(received[received.length - 1]!.messages.length, 1);

    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    promptInput.value = 'Hero A fresh cloud';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(received[received.length - 1]!.messages.length, 1);

    // heroB history must remain completely intact (prior 2 messages + new 1 = 3).
    desk.setCharacter(heroB);
    providerSelect.value = 'ollama_local';
    providerSelect.dispatch('change');
    promptInput.value = 'Hero B follow-up';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(received[received.length - 1]!.messages.length, 3);

    // In-flight reply resolving AFTER Reset Chat must not repopulate transcript or liveHistoryByScope.
    shouldDefer = true;
    promptInput.value = 'Hero B stale in-flight';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(deferNextReply);
    resetBtn.dispatch('click');
    confirmResetBtn.dispatch('click');
    assert.equal(transcript.children.length, 1);
    const resolveStaleReply = deferNextReply as (reply: { reply: string }) => void;
    shouldDefer = false;
    deferNextReply = null;
    resolveStaleReply({ reply: 'Stale reply from before reset' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(transcript.children.length, 1, 'Stale reply after reset must not append to transcript');
    promptInput.value = 'Hero B after reset';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(received[received.length - 1]!.messages.length, 1, 'Stale reply must not restore liveHistoryByScope');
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

test('Direct Desk Markdown transcript export formats deterministically, redacts secrets, and supports saveDownload + Blob fallback', async () => {
  const {
    buildTranscriptFilename,
    formatTranscriptMarkdown,
    initDesk,
    redactSecretsForExport,
  } = await import('../ui/src-ts/desk.ts');

  // Filename contains zero colons and sanitizes slug.
  const filename = buildTranscriptFilename('Legallas_Pro!', '2026-12-30T14:22:33.456Z');
  assert.equal(filename, 'legallas-pro-transcript-2026-12-30T14-22-33Z.md');
  assert.equal(filename.includes(':'), false);

  // Synthetic secret patterns assembled at runtime to avoid static scanner false positives.
  const anthropicTok = ['sk', 'ant', 'api03', 'ABCDEFGHIJKLMNOP'].join('-');
  const openrouterTok = ['sk', 'or', 'v1', 'abcdef0123456789abcdef01'].join('-');
  const openaiTok = ['sk', 'proj', 'abcdefghijklmnop1234'].join('-');
  const geminiTok = ['AI', 'za', 'SyDummyKeyValue1234567890'].join('');
  const ghTok = ['gh', 'p_', '0123456789abcdefghij1234'].join('');
  const hfTok = ['h', 'f_', 'abcdefghijklmnopqrstuvwxyz'].join('');
  const bearerTok = ['Bearer ', 'abcDEF1234567890_token'].join('');
  const jwtTok = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.');
  const assignTok = ['api_key=', '"superSecretValue1234"'].join('');
  const jsonApiKey = JSON.stringify({ api_key: 'jsonApiKeySecret12345' });
  const jsonClientSecret = JSON.stringify({ clientSecret: 'jsonClientSecret12345' });
  const jsonResendKey = JSON.stringify({ RESEND_API_KEY: 'jsonResendSecret12345' });
  const jsonAccessTok = JSON.stringify({ accessToken: 'jsonAccessToken123456' });
  const singleQuoteRefresh = `'refresh_token': 'singleQuoteRefresh12345'`;
  const pemBlock = ['-----BEGIN ', 'PRIVATE KEY-----\nMIIEvQIBADAN\n-----END ', 'PRIVATE KEY-----'].join('');

  const leaked = [
    anthropicTok,
    openrouterTok,
    openaiTok,
    geminiTok,
    ghTok,
    hfTok,
    bearerTok,
    jwtTok,
    assignTok,
    jsonApiKey,
    jsonClientSecret,
    jsonResendKey,
    jsonAccessTok,
    singleQuoteRefresh,
    pemBlock,
  ].join('\n');
  const redacted = redactSecretsForExport(leaked);
  for (const secret of [
    anthropicTok,
    openrouterTok,
    openaiTok,
    geminiTok,
    ghTok,
    hfTok,
    'abcDEF1234567890_token',
    jwtTok,
    'superSecretValue1234',
    'jsonApiKeySecret12345',
    'jsonClientSecret12345',
    'jsonResendSecret12345',
    'jsonAccessToken123456',
    'singleQuoteRefresh12345',
    'MIIEvQIBADAN',
  ]) {
    assert.equal(redacted.includes(secret), false, `Expected secret to be redacted: ${secret}`);
  }
  assert.ok(redacted.includes('[REDACTED]'));
  assert.ok(redacted.includes('[REDACTED_TOKEN]'));
  assert.ok(redacted.includes('[REDACTED_PRIVATE_KEY]'));

  // Repeated unclosed PEM headers remain linear and do not drop subsequent text.
  const unclosedPem = '-----BEGIN PRIVATE KEY-----\n'.repeat(2000) + 'trailing safe text';
  assert.ok(redactSecretsForExport(unclosedPem).endsWith('trailing safe text'));
  const twoPems = `${pemBlock}\nmiddle\n${pemBlock}`;
  assert.equal(redactSecretsForExport(twoPems), '[REDACTED_PRIVATE_KEY]\nmiddle\n[REDACTED_PRIVATE_KEY]');

  // Deterministic Markdown snapshot.
  const hero = CHARACTERS[0];
  const md = formatTranscriptMarkdown({
    characterName: hero.name,
    characterTitle: hero.title,
    characterSlug: hero.slug,
    mode: 'sample',
    model: 'sample',
    exportedAtIso: '2026-12-30T14:22:33.000Z',
    entries: [
      { role: 'assistant', text: `${hero.name}: Ready in Sample Mode.` },
      { role: 'user', text: `Check key ${anthropicTok}\r\nplease.` },
    ],
  });
  const expectedMd = [
    `# Colympus Direct Desk Transcript: ${hero.name}`,
    '',
    `- **Hero Agent:** ${hero.name} (${hero.title})`,
    `- **Slug:** \`${hero.slug}\``,
    '- **Mode:** `sample`',
    '- **Model:** `sample`',
    '- **Exported:** `2026-12-30T14:22:33.000Z`',
    '- **Privacy:** Local Markdown export only (retains up to latest 40 transcript entries per session). OS Keychain secrets and raw tokens are excluded.',
    '',
    '---',
    '',
    '## Conversation',
    '',
    `### ${hero.name}`,
    '',
    'Ready in Sample Mode.',
    '',
    '### You',
    '',
    'Check key [REDACTED]\nplease.',
    '',
  ].join('\n');
  assert.equal(md, expectedMd);

  // Empty transcript renders fallback note.
  const emptyMd = formatTranscriptMarkdown({
    characterName: hero.name,
    characterTitle: hero.title,
    characterSlug: hero.slug,
    mode: 'sample',
    model: 'sample',
    exportedAtIso: '2026-12-30T14:22:33.000Z',
    entries: [],
  });
  assert.ok(emptyMd.includes('_No messages in this session._'));

  // Desktop IPC export via saveDownload (and never reads unsaved #byokKeyInput value).
  const deskDomIds = [
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'cloudConsentCheck',
    'byokKeyInput',
    'saveKeyBtn',
    'deskExportBtn',
    'deskActionStatus',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ];
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;

  try {
    const dom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const savedDownloads: Array<{ name: string; content: string }> = [];
    const fakeIpc = {
      saveDownload: async (name: string, bytes: Uint8Array) => {
        savedDownloads.push({ name, content: new TextDecoder().decode(bytes) });
        return `/tmp/${name}`;
      },
      secretSet: async () => {},
      characterDeskChat: async () => ({ reply: 'ok' }),
    };

    const unsavedKey = ['my', 'unsaved', 'keychain', 'input', '999999'].join('_');
    dom.byId.get('byokKeyInput')!.value = unsavedKey;
    initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: hero,
      initialUnlocked: true,
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });
    const exportBtn = dom.byId.get('deskExportBtn')!;
    const actionStatus = dom.byId.get('deskActionStatus')!;
    const transcript = dom.byId.get('deskTranscript')!;
    const bubblesBefore = transcript.children.length;
    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(savedDownloads.length, 1);
    assert.equal(savedDownloads[0]!.name, `${hero.slug}-transcript-2026-12-30T14-22-33Z.md`);
    assert.equal(savedDownloads[0]!.content.includes(unsavedKey), false);
    assert.equal(actionStatus.textContent, `Exported transcript: /tmp/${hero.slug}-transcript-2026-12-30T14-22-33Z.md`);
    assert.equal(transcript.children.length, bubblesBefore, 'Export status must not pollute transcript');

    // Web preview fallback uses Blob + object URL + anchor download.
    const webDom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: webDom.doc, configurable: true });
    let createdBlob: Blob | null = null;
    let revokedUrl = '';
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      createdBlob = blob as Blob;
      return 'blob:test-transcript';
    };
    URL.revokeObjectURL = (url: string) => {
      revokedUrl = url;
    };
    initDesk({
      ipc: null,
      initialCharacter: hero,
      initialUnlocked: true,
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });
    webDom.byId.get('deskExportBtn')!.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(createdBlob);
    const blobText = await (createdBlob as Blob).text();
    assert.ok(blobText.startsWith(`# Colympus Direct Desk Transcript: ${hero.name}`));
    assert.equal(revokedUrl, 'blob:test-transcript');
    const anchor = webDom.created.find((el) => el.tagName === 'A');
    assert.ok(anchor);
    assert.equal(anchor.getAttribute('download'), `${hero.slug}-transcript-2026-12-30T14-22-33Z.md`);
    assert.equal(anchor.clicked, true);
    assert.equal(
      webDom.byId.get('deskActionStatus')!.textContent,
      `Downloaded transcript: ${hero.slug}-transcript-2026-12-30T14-22-33Z.md`,
    );
  } finally {
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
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

test('Direct Desk keeps visible transcript DOM bubbles aligned with 40-entry export retention', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const dom = createFakeDom([
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'cloudConsentCheck',
    'byokKeyInput',
    'saveKeyBtn',
    'deskExportBtn',
    'deskActionStatus',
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
    const saved: string[] = [];
    const fakeIpc = {
      saveDownload: async (_name: string, bytes: Uint8Array) => {
        saved.push(new TextDecoder().decode(bytes));
        return '/tmp/out.md';
      },
      secretSet: async () => {},
      characterDeskChat: async () => ({ reply: 'ok' }),
    };
    const promptInput = dom.byId.get('deskPromptInput')!;
    const form = dom.byId.get('deskForm')!;
    const transcript = dom.byId.get('deskTranscript')!;
    const exportBtn = dom.byId.get('deskExportBtn')!;
    initDesk({
      ipc: fakeIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: CHARACTERS[0],
      initialUnlocked: true,
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });

    for (let i = 1; i <= 21; i += 1) {
      promptInput.value = `Turn ${i} marker`;
      form.dispatch('submit', { preventDefault: () => {} });
    }
    assert.equal(transcript.children.length, 40, 'Visible DOM bubbles must stay capped at 40 entries');
    assert.equal(
      transcript.children.some((b) => b.textContent.includes('Turn 1 marker')),
      false,
      'Oldest evicted turn must not remain visible in DOM',
    );
    assert.ok(transcript.children.some((b) => b.textContent.includes('Turn 21 marker')));

    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(saved.length, 1);
    assert.equal(saved[0]!.includes('Turn 1 marker'), false);
    assert.ok(saved[0]!.includes('Turn 21 marker'));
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

test('Legallas room wizard refreshKeychainStatus clears cached keys and re-queries secretHas', async () => {
  const { createLegallasRoomWizardController } = await import('../ui/src-ts/legallas-room-wizard.ts');
  const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
  const dom = createFakeDom(['legallasWizardRoot']);
  const container = dom.byId.get('legallasWizardRoot')!;
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    const keychain = new Set<string>(['RESEND_API_KEY']);
    let hasCalls = 0;
    const fakeIpc = {
      secretHas: async (key: string) => {
        hasCalls += 1;
        return keychain.has(key);
      },
    };
    const wizard = createLegallasRoomWizardController({
      container: container as unknown as HTMLElement,
      ipc: fakeIpc as unknown as Parameters<typeof createLegallasRoomWizardController>[0]['ipc'],
      nativeBridge: null,
      bundlesConfigured: false,
    });

    wizard.render(legallas);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(hasCalls > 0);
    assert.deepEqual(wizard.getState().savedSecretKeys, ['RESEND_API_KEY']);

    const callsBeforeRefresh = hasCalls;
    keychain.clear();
    wizard.refreshKeychainStatus();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(hasCalls > callsBeforeRefresh, 'refreshKeychainStatus must re-query secretHas');
    assert.deepEqual(wizard.getState().savedSecretKeys, []);

    // In-flight hydrate resolving AFTER refreshKeychainStatus must not restore stale keys.
    let resolveStaleResend: ((present: boolean) => void) | null = null;
    const raceIpc = {
      secretHas: async (key: string) => {
        if (key === 'RESEND_API_KEY' && !resolveStaleResend) {
          return new Promise<boolean>((resolve) => {
            resolveStaleResend = resolve;
          });
        }
        return false;
      },
    };
    const raceWizard = createLegallasRoomWizardController({
      container: container as unknown as HTMLElement,
      ipc: raceIpc as unknown as Parameters<typeof createLegallasRoomWizardController>[0]['ipc'],
      nativeBridge: null,
      bundlesConfigured: false,
    });
    raceWizard.render(legallas);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(resolveStaleResend, 'Expected in-flight RESEND_API_KEY lookup');
    raceWizard.refreshKeychainStatus();
    (resolveStaleResend as (present: boolean) => void)(true);
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(
      raceWizard.getState().savedSecretKeys,
      [],
      'Stale in-flight hydrateKeychainStatus result must not overwrite refreshed state',
    );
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

function findFakeElements(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const out: FakeElement[] = [];
  if (predicate(root)) out.push(root);
  for (const child of root.children) {
    out.push(...findFakeElements(child, predicate));
  }
  return out;
}

test('roster Webseidon CO-1 composition defaults align with CK-3 domain boundaries and existing slugs', async () => {
  const { NON_DUPLICATING_DOMAIN_API_BOUNDARIES } = await import(
    '@colorado-startups/character-kit/worker/federation'
  );
  const webseidon = CHARACTERS.find((c) => c.slug === 'webseidon')!;
  assert.ok(webseidon.composition);
  assert.equal(webseidon.composition.role, 'site_host');
  assert.deepEqual(
    webseidon.composition.defaultTargets.map((t) => t.slug),
    ['knowstor', 'leaderbeard', 'perkules', 'calendriel', 'guildalf'],
  );
  const slugs = new Set(CHARACTERS.map((c) => c.slug));
  const boundaries = new Set<string>(NON_DUPLICATING_DOMAIN_API_BOUNDARIES);
  for (const target of webseidon.composition.defaultTargets) {
    assert.equal(slugs.has(target.slug), true);
    assert.equal(boundaries.has(target.boundary), true);
    assert.match(target.defaultSlot, /^[a-z0-9][a-z0-9_-]{0,63}$/);
  }
  assert.deepEqual(webseidon.handoffTargets, ['gameia', 'legallas', 'linken']);
});

test('probeHeroEndpoint parses valid CK-3 federation/embed/questHooks metadata and flags mismatches or unsafe URLs', async () => {
  const { buildAgentCard } = await import('@colorado-startups/character-kit/worker');
  const { formatProbeSummary, probeHeroEndpoint } = await import('../ui/src-ts/probe.ts');

  const mcpUrl = 'https://knowstor.coloradostartups.workers.dev/mcp';
  const cardUrl = 'https://knowstor.coloradostartups.workers.dev/.well-known/agent-card.json';
  const issuer = 'https://auth.coloradostartups.org';
  const jwksUrl = 'https://auth.coloradostartups.org/.well-known/jwks.json';

  const validCard = buildAgentCard({
    slug: 'knowstor',
    name: 'Knowstor',
    role: 'Guides & Resources',
    description: 'Guides directory',
    mcpUrl,
    embed: {
      sections: [
        {
          id: 'guides',
          title: 'Guides Directory',
          slot: 'guides-directory',
          url: 'https://knowstor.coloradostartups.workers.dev/embed/guides',
          mode: 'iframe',
          auth: 'verified-session',
          sandbox: ['allow-scripts'],
        },
      ],
      allowedParents: ['https://site.coloradostartups.org'],
    },
    federation: {
      issuer,
      jwksUrl,
      audience: 'knowstor',
    },
    questHooks: {
      catalogUrl: 'https://knowstor.coloradostartups.workers.dev/quests.json',
      jwksUrl,
      evidenceIssuer: 'cs:knowstor',
      questIds: ['knowstor_guide'],
    },
  });

  const validRes = await probeHeroEndpoint({
    rawUrl: mcpUrl,
    fetchPublicHttps: async (url) => (
      url === mcpUrl
        ? { status: 405, bodyPrefix: '' }
        : { status: 200, bodyPrefix: JSON.stringify(validCard) }
    ),
  });
  assert.equal(validRes.state, 'connected');
  assert.equal(validRes.agentCard?.reachable, true);
  assert.equal(validRes.agentCard?.metadataErrors, undefined);
  assert.equal(validRes.agentCard?.federation?.issuer, issuer);
  assert.equal(validRes.agentCard?.embed?.sections.length, 1);
  assert.deepEqual(validRes.agentCard?.embed?.allowedParents, ['https://site.coloradostartups.org']);
  assert.equal(validRes.agentCard?.questHooks?.evidenceIssuer, 'cs:knowstor');
  const summary = formatProbeSummary(validRes);
  assert.ok(summary.includes('CK-3:'));
  assert.ok(summary.includes('PQ federation'));
  assert.ok(summary.includes('1 embed section'));
  assert.ok(summary.includes('quest hooks'));

  // Capability mismatch: claims pqFederation without federation object.
  const mismatchRes = await probeHeroEndpoint({
    rawUrl: mcpUrl,
    fetchPublicHttps: async (url) => (
      url === mcpUrl
        ? { status: 200, bodyPrefix: '{}' }
        : {
            status: 200,
            bodyPrefix: JSON.stringify({
              name: 'Knowstor',
              protocolVersion: 'a2a/1.0',
              capabilities: { pqFederation: true, embeddableSections: true },
            }),
          }
    ),
  });
  assert.equal(mismatchRes.agentCard?.reachable, true);
  assert.ok((mismatchRes.agentCard?.metadataErrors?.length ?? 0) >= 2);
  assert.ok(formatProbeSummary(mismatchRes).includes('metadata mismatch'));

  // Unsafe sandbox combination (allow-scripts + allow-same-origin).
  const badSandboxRes = await probeHeroEndpoint({
    rawUrl: mcpUrl,
    fetchPublicHttps: async (url) => (
      url === mcpUrl
        ? { status: 200, bodyPrefix: '{}' }
        : {
            status: 200,
            bodyPrefix: JSON.stringify({
              name: 'Knowstor',
              embed: {
                sections: [
                  {
                    id: 'unsafe',
                    title: 'Unsafe',
                    slot: 'guides-directory',
                    url: 'https://knowstor.coloradostartups.workers.dev/embed/unsafe',
                    sandbox: ['allow-scripts', 'allow-same-origin'],
                  },
                ],
              },
            }),
          }
    ),
  });
  assert.ok(
    badSandboxRes.agentCard?.metadataErrors?.some((e) => e.includes('allow-scripts')),
  );

  // PRC host in federation.jwksUrl and private IP in embed section URL.
  const badUrlRes = await probeHeroEndpoint({
    rawUrl: mcpUrl,
    fetchPublicHttps: async (url) => (
      url === mcpUrl
        ? { status: 200, bodyPrefix: '{}' }
        : {
            status: 200,
            bodyPrefix: JSON.stringify({
              name: 'Knowstor',
              federation: {
                issuer,
                jwksUrl: 'https://api.deepseek.com/.well-known/jwks.json',
                audience: 'knowstor',
              },
              embed: {
                sections: [
                  {
                    id: 'priv',
                    title: 'Private',
                    slot: 'guides-directory',
                    url: 'https://10.0.0.5/embed/priv',
                  },
                ],
              },
            }),
          }
    ),
  });
  assert.equal(badUrlRes.agentCard?.metadataErrors?.length, 2);
  assert.equal(badUrlRes.agentCard?.federation, undefined);
  assert.equal(badUrlRes.agentCard?.embed, undefined);
  assert.equal(badUrlRes.agentCard?.url, cardUrl);
});

test('composition evaluator, manifest builder, and parallel probe handle determinism, PRC/mismatch blocks, and partial failures', async () => {
  const { buildAgentCard } = await import('@colorado-startups/character-kit/worker');
  const {
    COMPOSITION_SCHEMA_VERSION,
    buildCompositionManifest,
    evaluateComposition,
    probeCompositionEndpoints,
    serializeCompositionManifest,
  } = await import('../ui/src-ts/composition.ts');
  const packMod = await import('../ui/src-ts/teammate-pack.ts');
  assert.equal(packMod.COMPOSITION_SCHEMA_VERSION, COMPOSITION_SCHEMA_VERSION);
  assert.equal(packMod.buildCompositionManifest, buildCompositionManifest);
  assert.equal(packMod.serializeCompositionManifest, serializeCompositionManifest);

  const webseidon = CHARACTERS.find((c) => c.slug === 'webseidon')!;
  const siteUrl = 'https://site.coloradostartups.org';
  const knowstorUrl = 'https://knowstor.coloradostartups.workers.dev/mcp';
  const perkulesUrl = 'https://perkules.coloradostartups.workers.dev/mcp';
  const guildalfUrl = 'https://guildalf.coloradostartups.workers.dev/mcp';
  const issuer = 'https://auth.coloradostartups.org';

  const makeCard = (slug: string, name: string, mcpUrl: string, cardIssuer = issuer, parents = [siteUrl]) =>
    buildAgentCard({
      slug,
      name,
      role: 'Hero Agent',
      description: `${name} worker`,
      mcpUrl,
      federation: {
        issuer: cardIssuer,
        jwksUrl: `${cardIssuer}/.well-known/jwks.json`,
        audience: slug,
      },
      embed: {
        sections: [{ id: slug, title: name, slot: `${slug}-slot`, url: `${new URL(mcpUrl).origin}/embed` }],
        allowedParents: parents,
      },
    });

  // Parallel probe skips blocked/PRC URLs and collects partial HTTP 503 failure without aborting.
  const calls: string[] = [];
  const probed = await probeCompositionEndpoints({
    webseidonSiteUrl: siteUrl,
    targets: [
      { slug: 'knowstor', enabled: true, mcpUrl: knowstorUrl },
      { slug: 'perkules', enabled: true, mcpUrl: perkulesUrl },
      { slug: 'guildalf', enabled: true, mcpUrl: guildalfUrl },
      { slug: 'calendriel', enabled: true, mcpUrl: 'https://api.deepseek.com/mcp' },
    ],
    fetchPublicHttps: async (url) => {
      calls.push(url);
      if (url === knowstorUrl) return { status: 405, bodyPrefix: '' };
      if (url === 'https://knowstor.coloradostartups.workers.dev/.well-known/agent-card.json') {
        return { status: 200, bodyPrefix: JSON.stringify(makeCard('knowstor', 'Knowstor', knowstorUrl)) };
      }
      if (url === perkulesUrl) return { status: 200, bodyPrefix: '{}' };
      if (url === 'https://perkules.coloradostartups.workers.dev/.well-known/agent-card.json') {
        return { status: 200, bodyPrefix: JSON.stringify(makeCard('perkules', 'Perkules', perkulesUrl)) };
      }
      if (url === guildalfUrl) return { status: 503, bodyPrefix: '' };
      if (url === siteUrl) return { status: 200, bodyPrefix: '<html></html>' };
      return { status: 404 };
    },
  });
  assert.equal(
    calls.some((u) => {
      const host = new URL(u).hostname.toLowerCase();
      return host === 'deepseek.com' || host.endsWith('.deepseek.com');
    }),
    false,
  );
  assert.equal(probed.get('knowstor')?.state, 'connected');
  assert.equal(probed.get('perkules')?.state, 'connected');
  assert.equal(probed.get('guildalf')?.state, 'error');

  // Partial failure: 2 ready + 1 HTTP 503 -> exports healthy subset + unresolvedTargets deterministically.
  const partialEval = evaluateComposition({
    webseidonCharacter: webseidon,
    characters: CHARACTERS,
    webseidonSiteUrl: siteUrl,
    webseidonProbe: probed.get('webseidon') ?? null,
    targets: [
      { slug: 'perkules', enabled: true, mcpUrl: perkulesUrl, probe: probed.get('perkules') ?? null },
      { slug: 'knowstor', enabled: true, mcpUrl: knowstorUrl, probe: probed.get('knowstor') ?? null },
      { slug: 'guildalf', enabled: true, mcpUrl: guildalfUrl, probe: probed.get('guildalf') ?? null },
    ],
  });
  assert.equal(partialEval.partial, true);
  assert.equal(partialEval.canExport, true);
  assert.equal(partialEval.exportableTargets.length, 2);
  assert.equal(partialEval.unresolvedTargets.length, 1);

  const manifestA = buildCompositionManifest(partialEval);
  const manifestB = buildCompositionManifest(partialEval);
  assert.equal(serializeCompositionManifest(manifestA).json, serializeCompositionManifest(manifestB).json);
  assert.equal(manifestA.schemaVersion, 'colorado-startups.composition/v1');
  assert.equal(manifestA.partial, true);
  assert.deepEqual(manifestA.workers.map((w) => w.slug), ['knowstor', 'perkules']);
  assert.deepEqual(manifestA.handoffs.map((h) => h.to), ['knowstor', 'perkules']);
  assert.deepEqual(manifestA.unresolvedTargets?.map((u) => u.slug), ['guildalf']);

  // PRC domain, HTTP, private IP, and placeholder block export.
  for (const badSite of [
    'https://api.deepseek.com',
    'https://chat.qwen.ai',
    'http://site.coloradostartups.org',
    'https://127.0.0.1:8787',
    'https://demo.example./site',
  ]) {
    const blockedEval = evaluateComposition({
      webseidonCharacter: webseidon,
      characters: CHARACTERS,
      webseidonSiteUrl: badSite,
      targets: [{ slug: 'knowstor', enabled: true, mcpUrl: knowstorUrl }],
    });
    assert.equal(blockedEval.canExport, false, `Expected blocked site URL: ${badSite}`);
    assert.throws(() => buildCompositionManifest(blockedEval));
  }

  // PRC target URL blocks export even when another target is valid.
  const prcTargetEval = evaluateComposition({
    webseidonCharacter: webseidon,
    characters: CHARACTERS,
    webseidonSiteUrl: siteUrl,
    targets: [
      { slug: 'knowstor', enabled: true, mcpUrl: knowstorUrl, probe: probed.get('knowstor') ?? null },
      { slug: 'leaderbeard', enabled: true, mcpUrl: 'https://qwen.ai/mcp' },
    ],
  });
  assert.equal(prcTargetEval.canExport, false);
  assert.equal(prcTargetEval.hasSecurityOrContractBlock, true);
  assert.equal(prcTargetEval.blockedTargets[0]?.failureKind, 'prc_blocked');
  assert.throws(() => buildCompositionManifest(prcTargetEval));

  // allowedParents mismatch blocks export.
  const parentMismatchEval = evaluateComposition({
    webseidonCharacter: webseidon,
    characters: CHARACTERS,
    webseidonSiteUrl: siteUrl,
    targets: [
      {
        slug: 'knowstor',
        enabled: true,
        mcpUrl: knowstorUrl,
        probe: {
          state: 'connected',
          url: knowstorUrl,
          mcpStatus: 200,
          mcpDetail: 'HTTP 200',
          label: 'Connected',
          checkedAt: '2026-12-30T00:00:00.000Z',
          agentCard: {
            url: 'https://knowstor.coloradostartups.workers.dev/.well-known/agent-card.json',
            reachable: true,
            status: 200,
            embed: makeCard('knowstor', 'Knowstor', knowstorUrl, issuer, ['https://other.coloradostartups.org']).embed,
          },
        },
      },
    ],
  });
  assert.equal(parentMismatchEval.canExport, false);
  assert.equal(parentMismatchEval.blockedTargets[0]?.failureKind, 'metadata_mismatch');

  // PQ-6 federation issuer mismatch blocks export.
  const issuerMismatchEval = evaluateComposition({
    webseidonCharacter: webseidon,
    characters: CHARACTERS,
    webseidonSiteUrl: siteUrl,
    webseidonProbe: {
      state: 'connected',
      url: siteUrl,
      mcpStatus: 200,
      mcpDetail: 'HTTP 200',
      label: 'Connected',
      checkedAt: '2026-12-30T00:00:00.000Z',
      agentCard: {
        url: `${siteUrl}/.well-known/agent-card.json`,
        reachable: true,
        status: 200,
        federation: makeCard('webseidon', 'Webseidon', `${siteUrl}/mcp`, 'https://other-issuer.coloradostartups.org').federation,
      },
    },
    targets: [
      { slug: 'knowstor', enabled: true, mcpUrl: knowstorUrl, probe: probed.get('knowstor') ?? null },
    ],
  });
  assert.equal(issuerMismatchEval.canExport, false);
  assert.equal(issuerMismatchEval.blockedTargets[0]?.failureKind, 'metadata_mismatch');
});

test('seedCompositionHandoffSuggestions and renderHandoffQueue stage and dismiss without awarding Sample XP', async () => {
  const {
    createColympusRoster,
    renderHandoffQueue,
    seedCompositionHandoffSuggestions,
  } = await import('../ui/src-ts/handoffs.ts');

  const first = seedCompositionHandoffSuggestions([], [
    {
      id: 'composition:webseidon->perkules:perks',
      from: 'webseidon',
      to: 'perkules',
      boundary: 'perks',
      summary: 'Old summary',
    },
    {
      id: 'composition:webseidon->knowstor:directories',
      from: 'webseidon',
      to: 'knowstor',
      boundary: 'directories',
      summary: 'Wire directories slot',
    },
  ]);
  assert.deepEqual(first.map((s) => s.to), ['knowstor', 'perkules']);

  const updated = seedCompositionHandoffSuggestions(first, [
    {
      id: 'composition:webseidon->perkules:perks',
      from: 'webseidon',
      to: 'perkules',
      boundary: 'perks',
      summary: 'Updated summary',
    },
  ]);
  assert.equal(updated.length, 2);
  assert.equal(updated[1]?.summary, 'Updated summary');

  const dom = createFakeDom(['handoffTargetSelect', 'handoffQueue']);
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  try {
    const roster = createColympusRoster(CHARACTERS, true);
    const staged: string[] = [];
    const dismissed: string[] = [];
    renderHandoffQueue(
      roster,
      CHARACTERS,
      'webseidon',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      updated,
      (s) => staged.push(s.id),
      (id) => dismissed.push(id),
    );
    const queue = dom.byId.get('handoffQueue')!;
    const rows = findFakeElements(queue, (el) => Boolean(el.dataset.compositionSuggestionId));
    assert.equal(rows.length, 2);
    assert.ok(rows[0]!.children[0]!.textContent.includes('[Composition · directories]'));

    const stageBtn = findFakeElements(rows[0]!, (el) => el.textContent === 'Stage Handoff')[0]!;
    const dismissBtn = findFakeElements(rows[1]!, (el) => el.textContent === 'Dismiss')[0]!;
    stageBtn.dispatch('click');
    dismissBtn.dispatch('click');
    assert.deepEqual(staged, ['composition:webseidon->knowstor:directories']);
    assert.deepEqual(dismissed, ['composition:webseidon->perkules:perks']);
    assert.equal(roster.snapshot().handoffs.length, 0, 'Suggestions must not auto-commit handoffs');
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('createCompositionLinkerController renders only for Webseidon, enforces PRC block, exports composition.json, and seeds handoffs', async () => {
  const { createCompositionLinkerController } = await import('../ui/src-ts/composition.ts');
  const { sanitizePersistedState } = await import('../ui/src-ts/state.ts');
  const webseidon = CHARACTERS.find((c) => c.slug === 'webseidon')!;
  const assistwen = CHARACTERS.find((c) => c.slug === 'assistwen')!;

  const dom = createFakeDom(['compositionLinkerPanel']);
  const panel = dom.byId.get('compositionLinkerPanel')!;
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });

  const savedDownloads: Array<{ name: string; bytes: Uint8Array }> = [];
  const seeded: Array<{ id: string; to: string }> = [];
  const probeCache = new Map<string, import('../ui/src-ts/probe.ts').EndpointProbeResult | null>();
  const urls: Record<string, string> = {};

  try {
    const controller = createCompositionLinkerController({
      container: panel as unknown as HTMLElement,
      characters: CHARACTERS,
      ipc: {
        saveDownload: async (name: string, bytes: Uint8Array) => {
          savedDownloads.push({ name, bytes });
          return `/tmp/${name}`;
        },
        fetchPublicHttps: async (url: string) => {
          if (url === 'https://knowstor.coloradostartups.workers.dev/mcp') {
            return { status: 405, bodyPrefix: '' };
          }
          if (url === 'https://knowstor.coloradostartups.workers.dev/.well-known/agent-card.json') {
            return { status: 200, bodyPrefix: JSON.stringify({ name: 'Knowstor', skills: [] }) };
          }
          if (url === 'https://leaderbeard.coloradostartups.workers.dev/mcp') {
            return { status: 503, bodyPrefix: '' };
          }
          return { status: 404 };
        },
      } as unknown as Parameters<typeof createCompositionLinkerController>[0]['ipc'],
      getConfiguredUrls: () => ({ ...urls }),
      getProbeResult: (slug) => probeCache.get(slug) ?? null,
      onUrlUpdate: (slug, validUrl, rawUrl) => {
        if (validUrl) urls[slug] = validUrl;
        else if (!rawUrl.trim()) delete urls[slug];
      },
      onProbeUpdate: (slug, result) => {
        probeCache.set(slug, result);
      },
      onSeedHandoffs: (suggestions) => {
        for (const s of suggestions) seeded.push({ id: s.id, to: s.to });
      },
    });

    // Hidden on non-Webseidon heroes.
    controller.render(assistwen);
    assert.equal(panel.hidden, true);

    // Visible on Webseidon.
    controller.render(webseidon);
    assert.equal(panel.hidden, false);

    const siteInput = findFakeElements(panel, (el) => el.id === 'compositionSiteUrlInput')[0]!;
    const knowstorInput = findFakeElements(panel, (el) => el.dataset.compositionUrl === 'knowstor')[0]!;
    const leaderbeardInput = findFakeElements(panel, (el) => el.dataset.compositionUrl === 'leaderbeard')[0]!;
    const probeBtn = findFakeElements(panel, (el) => el.id === 'compositionProbeBtn')[0]!;
    const exportBtn = findFakeElements(panel, (el) => el.id === 'compositionExportBtn')[0]!;
    const seedBtn = findFakeElements(panel, (el) => el.id === 'compositionSeedHandoffsBtn')[0]!;

    // PRC domain blocks export and seed.
    siteInput.value = 'https://api.deepseek.com';
    siteInput.dispatch('input');
    knowstorInput.value = 'https://knowstor.coloradostartups.workers.dev/mcp';
    knowstorInput.dispatch('input');
    assert.equal(exportBtn.disabled, true);
    assert.equal(seedBtn.disabled, true);

    // Valid Webseidon site + Knowstor + Leaderbeard (503 partial failure).
    siteInput.value = 'https://site.coloradostartups.org';
    siteInput.dispatch('input');
    leaderbeardInput.value = 'https://leaderbeard.coloradostartups.workers.dev/mcp';
    leaderbeardInput.dispatch('input');
    assert.equal(exportBtn.disabled, false);

    probeBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(exportBtn.disabled, false, 'Partial HTTP 503 failure still permits exporting healthy subset');

    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(savedDownloads.length, 1);
    assert.equal(savedDownloads[0]!.name, 'composition.json');
    const parsed = JSON.parse(new TextDecoder().decode(savedDownloads[0]!.bytes)) as {
      schemaVersion: string;
      partial: boolean;
      workers: Array<{ slug: string }>;
      unresolvedTargets?: Array<{ slug: string }>;
    };
    assert.equal(parsed.schemaVersion, 'colorado-startups.composition/v1');
    assert.equal(parsed.partial, true);
    assert.deepEqual(parsed.workers.map((w) => w.slug), ['knowstor']);
    assert.deepEqual(parsed.unresolvedTargets?.map((u) => u.slug), ['leaderbeard']);

    seedBtn.dispatch('click');
    assert.deepEqual(seeded, [
      { id: 'composition:webseidon->knowstor:directories', to: 'knowstor' },
    ]);

    // Strict CSP, zero innerHTML, and 11-field state allowlist stay intact.
    const compositionSrc = readFileSync(join(ROOT, 'ui', 'src-ts', 'composition.ts'), 'utf8');
    assert.equal(/\.innerHTML\s*=|outerHTML|insertAdjacentHTML/.test(compositionSrc), false);
    assert.equal(/['"]node:/.test(compositionSrc), false);
    const cleanState = sanitizePersistedState({
      schemaVersion: 1,
      activeSlug: 'webseidon',
      compositionManifest: { partial: true },
    } as unknown as Parameters<typeof sanitizePersistedState>[0]);
    assert.equal(Object.keys(cleanState).length, 11);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

function readZipEntries(zipBytes: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(zipBytes);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP EOCD signature not found');
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  let cdCursor = buf.readUInt32LE(eocdOffset + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < entryCount; i += 1) {
    assert.equal(buf.readUInt32LE(cdCursor), 0x02014b50, 'Central directory header signature mismatch');
    const method = buf.readUInt16LE(cdCursor + 10);
    const compSize = buf.readUInt32LE(cdCursor + 20);
    const rawSize = buf.readUInt32LE(cdCursor + 24);
    const nameLen = buf.readUInt16LE(cdCursor + 28);
    const extraLen = buf.readUInt16LE(cdCursor + 30);
    const commentLen = buf.readUInt16LE(cdCursor + 32);
    const localOffset = buf.readUInt32LE(cdCursor + 42);
    const entryPath = buf.subarray(cdCursor + 46, cdCursor + 46 + nameLen).toString('utf8');
    cdCursor += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `Local header signature mismatch for ${entryPath}`);
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compBytes = buf.subarray(dataStart, dataStart + compSize);
    const payload = method === 0 ? Buffer.from(compBytes) : method === 8 ? inflateRawSync(compBytes) : (() => {
      throw new Error(`Unsupported ZIP compression method ${method} for ${entryPath}`);
    })();
    assert.equal(payload.length, rawSize, `Uncompressed size mismatch for ${entryPath}`);
    out.set(entryPath, payload);
  }
  return out;
}

test('colympus-connect --manifest slug map wires 0600, preserves JSONC, creates one .bak, and enforces endpoint-change confirmation', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-batch-map-'));
  try {
    const cfgPath = join(dir, 'mcp_config.json');
    const original = [
      '// Existing MCP servers comment',
      '{',
      '  "theme": "light",',
      '  "mcpServers": {',
      '    "sqlite-helper": {',
      '      "command": "sqlite-mcp-server",',
      '      "args": ["/work/app.db"]',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
    writeFileSync(cfgPath, original, 'utf8');
    chmodSync(cfgPath, 0o644);

    const manifestPath = join(dir, 'urls.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        webseidon: 'https://webseidon.coloradostartups.workers.dev/mcp',
        legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
        knowstor: 'https://knowstor.coloradostartups.workers.dev/mcp',
      }, null, 2),
      'utf8',
    );

    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
    const out = execFileSync(
      binPath,
      ['--manifest', manifestPath, '--client', 'antigravity', '--config-path', cfgPath],
      { encoding: 'utf8' },
    );
    assert.match(out, /Updated .* \(antigravity, 3 heroes\)/);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);

    const baksAfterFirst = readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.'));
    assert.equal(baksAfterFirst.length, 1, 'Batch write must create at most one .bak per target file');
    const firstBakPath = join(dir, baksAfterFirst[0]!);
    assert.equal(statSync(firstBakPath).mode & 0o777, 0o600);
    assert.equal(readFileSync(firstBakPath, 'utf8'), original);

    const updatedRaw = readFileSync(cfgPath, 'utf8');
    assert.ok(updatedRaw.includes('// Existing MCP servers comment'));
    const updated = JSON.parse(
      updatedRaw.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n'),
    ) as { theme: string; mcpServers: Record<string, { serverUrl?: string; command?: string }> };
    assert.equal(updated.theme, 'light');
    assert.equal(updated.mcpServers['sqlite-helper']?.command, 'sqlite-mcp-server');
    assert.equal(updated.mcpServers.legallas?.serverUrl, 'https://legallas.coloradostartups.workers.dev/mcp');
    assert.equal(updated.mcpServers.knowstor?.serverUrl, 'https://knowstor.coloradostartups.workers.dev/mcp');
    assert.equal(updated.mcpServers.webseidon?.serverUrl, 'https://webseidon.coloradostartups.workers.dev/mcp');

    // Re-running identical manifest tightens permissions from 0644 to 0600 without another .bak.
    chmodSync(cfgPath, 0o644);
    const noopOutcomes = wireManifestClients({
      manifestPath,
      clientId: 'antigravity',
      filePath: cfgPath,
    });
    assert.equal(noopOutcomes.length, 1);
    assert.equal(noopOutcomes[0]?.changed, false);
    assert.equal(noopOutcomes[0]?.backupPath, null);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.')).length, 1);

    // Endpoint change on ONE hero in a 3-hero manifest fails closed without touching disk or creating .bak.
    const changedManifestPath = join(dir, 'urls-changed.json');
    writeFileSync(
      changedManifestPath,
      JSON.stringify({
        knowstor: 'https://knowstor-new.coloradostartups.workers.dev/mcp',
        legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
        webseidon: 'https://webseidon.coloradostartups.workers.dev/mcp',
      }, null, 2),
      'utf8',
    );
    const beforeChange = readFileSync(cfgPath, 'utf8');
    assert.throws(
      () =>
        wireManifestClients({
          manifestPath: changedManifestPath,
          clientId: 'antigravity',
          filePath: cfgPath,
          requireEndpointChangeConfirmation: true,
          confirmEndpointChange: false,
        }),
      /confirm-endpoint-change/,
    );
    assert.equal(readFileSync(cfgPath, 'utf8'), beforeChange);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.')).length, 1);

    // Confirmed update succeeds with at most 1 new .bak.
    const confirmedOutcomes = wireManifestClients({
      manifestPath: changedManifestPath,
      clientId: 'antigravity',
      filePath: cfgPath,
      requireEndpointChangeConfirmation: true,
      confirmEndpointChange: true,
    });
    assert.equal(confirmedOutcomes[0]?.changed, true);
    assert.ok(confirmedOutcomes[0]?.backupPath);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.')).length, 2);

    // Brand-new Hermes YAML file created by batch writes mode 0600 with zero .bak files.
    const freshYamlDir = join(dir, 'fresh-hermes');
    mkdirSync(freshYamlDir, { recursive: true });
    const freshYamlPath = join(freshYamlDir, 'config.yaml');
    const yamlOutcomes = wireManifestClients({
      manifestPath,
      clientId: 'hermes',
      filePath: freshYamlPath,
    });
    assert.equal(yamlOutcomes[0]?.changed, true);
    assert.equal(yamlOutcomes[0]?.backupPath, null);
    assert.equal(statSync(freshYamlPath).mode & 0o777, 0o600);
    assert.equal(readdirSync(freshYamlDir).filter((f) => f.includes('.bak.')).length, 0);
    const yamlText = readFileSync(freshYamlPath, 'utf8');
    for (const slug of ['knowstor', 'legallas', 'webseidon']) {
      assert.match(yamlText, new RegExp(`^\\s+url:\\s+"https://${slug}\\.coloradostartups\\.workers\\.dev/mcp"$`, 'm'));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('colympus-connect --manifest accepts CO-1 composition.json and --client auto wires detected clients', async () => {
  const {
    buildCompositionManifest,
    evaluateComposition,
    serializeCompositionManifest,
  } = await import('../ui/src-ts/composition.ts');
  const home = mkdtempSync(join(os.tmpdir(), 'colympus-batch-co1-'));
  try {
    mkdirSync(join(home, '.hermes'), { recursive: true });
    mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.hermes', 'config.yaml'), 'model: llama3.2\n', 'utf8');
    writeFileSync(join(home, '.gemini', 'antigravity', 'mcp_config.json'), '{}\n', 'utf8');
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-5"\n', 'utf8');

    const webseidon = CHARACTERS.find((c) => c.slug === 'webseidon')!;
    const evaluation = evaluateComposition({
      webseidonCharacter: webseidon,
      characters: CHARACTERS,
      webseidonSiteUrl: 'https://site.coloradostartups.org',
      targets: [
        { slug: 'knowstor', enabled: true, mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
        { slug: 'perkules', enabled: true, mcpUrl: 'https://perkules.coloradostartups.workers.dev/mcp' },
        { slug: 'calendriel', enabled: true, mcpUrl: 'https://calendriel.coloradostartups.workers.dev/mcp' },
      ],
    });
    const manifest = buildCompositionManifest(evaluation);
    const serialized = serializeCompositionManifest(manifest);
    const manifestPath = join(home, 'composition.json');
    writeFileSync(manifestPath, serialized.json, 'utf8');

    const outcomes = wireManifestClients({
      manifestPath,
      clientId: 'auto',
      homeDir: home,
    });
    const wired = outcomes.filter((o) => o.mode === 'auto_file');
    assert.ok(wired.length >= 3);
    for (const outcome of wired) {
      assert.ok(outcome.filePath);
      assert.equal(outcome.changed, true);
      assert.deepEqual(outcome.wiredSlugs, ['calendriel', 'knowstor', 'perkules']);
      assert.equal(statSync(outcome.filePath).mode & 0o777, 0o600);
      const baks = readdirSync(dirname(outcome.filePath)).filter((f) =>
        f.startsWith(`${outcome.filePath!.split('/').pop()}.bak.`),
      );
      assert.equal(baks.length, 1, `Expected 1 .bak for ${outcome.filePath}`);
    }

    // Invalid CO-1 manifests fail closed.
    assert.throws(() => parseHeroManifest({ schemaVersion: 'wrong/v0', workers: [] }));
    assert.throws(() => parseHeroManifest({ schemaVersion: 'colorado-startups.composition/v1', workers: [] }));
    assert.throws(() =>
      parseHeroManifest({
        schemaVersion: 'colorado-startups.composition/v1',
        workers: [
          { slug: 'knowstor', mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
          { slug: 'knowstor', mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
        ],
      }),
    );
    assert.throws(() =>
      parseHeroManifest({
        schemaVersion: 'colorado-startups.composition/v1',
        webseidon: { siteUrl: 'https://api.deepseek.com' },
        workers: [{ slug: 'knowstor', mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' }],
      }),
    );
    assert.throws(() =>
      parseHeroManifest({
        schemaVersion: 'colorado-startups.composition/v1',
        workers: [{
          slug: 'knowstor',
          mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp',
          agentCardUrl: 'https://api.deepseek.com/.well-known/agent-card.json',
        }],
      }),
    );
    assert.throws(() =>
      buildTeamPack({
        format: 'composition-v1',
        entries: [{
          slug: 'knowstor',
          name: 'Knowstor',
          mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp',
          character: CHARACTERS.find((c) => c.slug === 'knowstor')!,
        }],
        compositionManifest: {
          schemaVersion: 'colorado-startups.composition/v1',
          workers: [{
            slug: 'knowstor',
            mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp',
            agentCardUrl: 'https://api.deepseek.com/.well-known/agent-card.json',
          }],
        },
      }),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('colympus-connect --manifest fails closed with zero partial writes on invalid, PRC, HTTP, loopback, or symlink targets', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-batch-fail-'));
  try {
    const cfgPath = join(dir, 'mcp_config.json');
    const before = '{\n  "mcpServers": {\n    "keep": { "command": "keep-mcp" }\n  }\n}\n';
    writeFileSync(cfgPath, before, 'utf8');
    const neverCreatedPath = join(dir, 'never-created.json');
    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');

    const badManifests: Array<[string, Record<string, string>]> = [
      ['http', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'http://knowstor.coloradostartups.workers.dev/mcp' }],
      ['deepseek', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'https://api.deepseek.com/mcp' }],
      ['qwen', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'https://chat.qwen.ai/mcp' }],
      ['loopback', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'https://127.0.0.1:8787/mcp' }],
      ['creds', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'https://user:pass@knowstor.coloradostartups.workers.dev/mcp' }],
      ['placeholder', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', knowstor: 'https://example.com/mcp' }],
      ['unknown-slug', { legallas: 'https://legallas.coloradostartups.workers.dev/mcp', 'unknown-hero': 'https://unknown.coloradostartups.workers.dev/mcp' }],
    ];

    for (const [label, body] of badManifests) {
      const mPath = join(dir, `bad-${label}.json`);
      writeFileSync(mPath, JSON.stringify(body), 'utf8');
      assert.throws(
        () => wireManifestClients({ manifestPath: mPath, clientId: 'antigravity', filePath: cfgPath }),
        `Expected throw for invalid manifest: ${label}`,
      );
      assert.throws(
        () => wireManifestClients({ manifestPath: mPath, clientId: 'antigravity', filePath: neverCreatedPath }),
        `Expected throw for invalid manifest on new target: ${label}`,
      );
      const res = spawnSync(process.execPath, [binPath, '--manifest', mPath, '--client', 'antigravity', '--config-path', cfgPath], {
        encoding: 'utf8',
      });
      assert.notEqual(res.status, 0, `Expected non-zero exit for ${label}`);
      assert.equal(readFileSync(cfgPath, 'utf8'), before, `No partial writes allowed for ${label}`);
      assert.equal(existsSync(neverCreatedPath), false, `Target file must not be created for ${label}`);
      assert.equal(readdirSync(dir).filter((f) => f.includes('.bak.')).length, 0, `No .bak allowed for ${label}`);
    }

    // Symlink target fails closed before touching target or creating .bak.
    const validPath = join(dir, 'valid.json');
    writeFileSync(
      validPath,
      JSON.stringify({ legallas: 'https://legallas.coloradostartups.workers.dev/mcp' }),
      'utf8',
    );
    const symPath = join(dir, 'sym.json');
    symlinkSync(cfgPath, symPath);
    assert.throws(
      () => wireManifestClients({ manifestPath: validPath, clientId: 'antigravity', filePath: symPath }),
      /symbolic link/,
    );
    assert.equal(readFileSync(cfgPath, 'utf8'), before);
    assert.equal(readdirSync(dir).filter((f) => f.includes('.bak.')).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('colympus-connect --all --remove and --manifest --remove clean Colympus entries with one .bak and preserve other servers', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-batch-rm-'));
  try {
    const cfgPath = join(dir, 'mcp_config.json');
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          'sqlite-helper': { command: 'sqlite-mcp-server', args: ['/work/app.db'] },
          legallas: { serverUrl: 'https://legallas.coloradostartups.workers.dev/mcp' },
          knowstor: { serverUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
          webseidon: { serverUrl: 'https://webseidon.coloradostartups.workers.dev/mcp' },
          perkules: { serverUrl: 'https://perkules.coloradostartups.workers.dev/mcp' },
          resourzeus: { serverUrl: 'https://resourzeus.coloradostartups.workers.dev/mcp' },
        },
      }, null, 2),
      'utf8',
    );
    chmodSync(cfgPath, 0o644);
    const beforeRm = readFileSync(cfgPath, 'utf8');

    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
    const rmOut = execFileSync(
      binPath,
      ['--all', '--remove', '--client', 'antigravity', '--config-path', cfgPath],
      { encoding: 'utf8' },
    );
    assert.match(rmOut, /Removed 5 Colympus entries/);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
    const afterRm = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
      mcpServers: Record<string, { command?: string; serverUrl?: string }>;
    };
    assert.deepEqual(Object.keys(afterRm.mcpServers), ['sqlite-helper']);
    const rmBaks = readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.'));
    assert.equal(rmBaks.length, 1);
    assert.equal(statSync(join(dir, rmBaks[0]!)).mode & 0o777, 0o600);
    assert.equal(readFileSync(join(dir, rmBaks[0]!), 'utf8'), beforeRm);

    // Second --all --remove is a no-op with zero new .bak files.
    const noopRm = removeBatchClients({ all: true, clientId: 'antigravity', filePath: cfgPath });
    assert.equal(noopRm[0]?.changed, false);
    assert.equal(noopRm[0]?.backupPath, null);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('mcp_config.json.bak.')).length, 1);

    // --all without --remove exits with status 2.
    const badAll = spawnSync(process.execPath, [binPath, '--all', '--client', 'antigravity', '--config-path', cfgPath], {
      encoding: 'utf8',
    });
    assert.equal(badAll.status, 2);

    // --manifest --remove removes only listed heroes and creates one .bak.
    const subsetCfg = join(dir, 'subset.json');
    writeFileSync(
      subsetCfg,
      JSON.stringify({
        mcpServers: {
          legallas: { serverUrl: 'https://legallas.coloradostartups.workers.dev/mcp' },
          knowstor: { serverUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
          webseidon: { serverUrl: 'https://webseidon.coloradostartups.workers.dev/mcp' },
        },
      }, null, 2),
      'utf8',
    );
    const subsetManifest = join(dir, 'subset-manifest.json');
    writeFileSync(
      subsetManifest,
      JSON.stringify({
        legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
        webseidon: 'https://webseidon.coloradostartups.workers.dev/mcp',
      }),
      'utf8',
    );
    const subsetRes = removeBatchClients({
      manifestPath: subsetManifest,
      clientId: 'antigravity',
      filePath: subsetCfg,
    });
    assert.deepEqual(subsetRes[0]?.removedSlugs, ['legallas', 'webseidon']);
    assert.deepEqual(
      Object.keys((JSON.parse(readFileSync(subsetCfg, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers),
      ['knowstor'],
    );
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('subset.json.bak.')).length, 1);

    // --client auto --all --remove cleans legacy ~/.gemini/config/mcp_config.json even when ~/.gemini/antigravity is absent.
    const legacyHome = join(dir, 'legacy-home');
    const legacyCfg = join(legacyHome, '.gemini', 'config', 'mcp_config.json');
    mkdirSync(dirname(legacyCfg), { recursive: true });
    writeFileSync(
      legacyCfg,
      JSON.stringify({
        mcpServers: {
          keep: { command: 'keep-mcp' },
          linken: { url: 'https://linken.coloradostartups.workers.dev/mcp' },
        },
      }, null, 2),
      'utf8',
    );
    const legacyRm = removeBatchClients({ all: true, clientId: 'auto', homeDir: legacyHome });
    assert.equal(legacyRm.length, 1);
    assert.equal(legacyRm[0]?.filePath, legacyCfg);
    assert.deepEqual(legacyRm[0]?.removedSlugs, ['linken']);
    assert.deepEqual(
      Object.keys((JSON.parse(readFileSync(legacyCfg, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers),
      ['keep'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('colympus-connect --manifest --export-pack emits deterministic colympus-team-pack.zip and blocks PRC URLs', async () => {
  const {
    buildCompositionManifest,
    evaluateComposition,
    serializeCompositionManifest,
  } = await import('../ui/src-ts/composition.ts');
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-team-pack-'));
  try {
    const manifestA = join(dir, 'manifest-a.json');
    const manifestB = join(dir, 'manifest-b.json');
    writeFileSync(
      manifestA,
      JSON.stringify({
        webseidon: 'https://webseidon.coloradostartups.workers.dev/mcp',
        legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
        knowstor: 'https://knowstor.coloradostartups.workers.dev/mcp',
      }),
      'utf8',
    );
    writeFileSync(
      manifestB,
      JSON.stringify({
        knowstor: 'https://knowstor.coloradostartups.workers.dev/mcp',
        legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
        webseidon: 'https://webseidon.coloradostartups.workers.dev/mcp',
      }),
      'utf8',
    );

    const outA = join(dir, 'out-a');
    const outB = join(dir, 'out-b');
    const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
    execFileSync(binPath, ['--manifest', manifestA, '--export-pack', outA], { encoding: 'utf8' });
    const resB = exportTeamPack({ manifestPath: manifestB, outDir: outB });

    const zipPathA = join(outA, TEAM_PACK_FILE_NAME);
    assert.equal(existsSync(zipPathA), true);
    assert.equal(resB.zipPath, join(outB, TEAM_PACK_FILE_NAME));

    const bytesA = readFileSync(zipPathA);
    const bytesB = readFileSync(resB.zipPath);
    const hashA = createHash('sha256').update(bytesA).digest('hex');
    const hashB = createHash('sha256').update(bytesB).digest('hex');
    assert.equal(hashA, hashB, 'Team pack ZIP must be deterministic regardless of manifest key order');

    const entries = readZipEntries(bytesA);
    assert.equal(entries.has('composition.json'), false);
    const readme = entries.get('README.md')!.toString('utf8');
    assert.equal(readme.includes('\u2014'), false);
    for (const slug of ['knowstor', 'legallas', 'webseidon']) {
      assert.ok(readme.includes(slug));
      for (const file of ['README.md', 'SKILL.md', 'agent-card.json', 'mcp-recipes.json']) {
        assert.ok(entries.has(`heroes/${slug}/${file}`), `Missing heroes/${slug}/${file}`);
      }
      const card = JSON.parse(entries.get(`heroes/${slug}/agent-card.json`)!.toString('utf8')) as { schemaVersion: string };
      assert.equal(card.schemaVersion, 'a2a/1.0');
    }
    const teamManifest = JSON.parse(entries.get('team-manifest.json')!.toString('utf8')) as {
      schemaVersion: string;
      heroes: Array<{ slug: string }>;
    };
    assert.equal(teamManifest.schemaVersion, TEAM_PACK_SCHEMA_VERSION);
    assert.deepEqual(teamManifest.heroes.map((h) => h.slug), ['knowstor', 'legallas', 'webseidon']);

    const urlsJson = JSON.parse(entries.get('urls.json')!.toString('utf8')) as Record<string, string>;
    assert.equal(parseHeroManifest(urlsJson).entries.length, 3);

    // CO-1 composition.json export includes composition.json inside colympus-team-pack.zip.
    const webseidon = CHARACTERS.find((c) => c.slug === 'webseidon')!;
    const comp = buildCompositionManifest(
      evaluateComposition({
        webseidonCharacter: webseidon,
        characters: CHARACTERS,
        webseidonSiteUrl: 'https://site.coloradostartups.org',
        targets: [
          { slug: 'knowstor', enabled: true, mcpUrl: 'https://knowstor.coloradostartups.workers.dev/mcp' },
          { slug: 'perkules', enabled: true, mcpUrl: 'https://perkules.coloradostartups.workers.dev/mcp' },
        ],
      }),
    );
    const compPath = join(dir, 'composition.json');
    writeFileSync(compPath, serializeCompositionManifest(comp).json, 'utf8');
    const compOut = join(dir, 'out-comp');
    const compExport = exportTeamPack({ manifestPath: compPath, outDir: compOut });
    const compEntries = readZipEntries(readFileSync(compExport.zipPath));
    assert.equal(compEntries.has('composition.json'), true);
    assert.equal(
      JSON.parse(compEntries.get('composition.json')!.toString('utf8')).schemaVersion,
      'colorado-startups.composition/v1',
    );
    assert.equal(
      createHash('sha256').update(buildTeamPack(parseHeroManifest(comp)).zip).digest('hex'),
      createHash('sha256').update(compExport.pack.zip).digest('hex'),
    );

    // PRC URL blocks team pack export before creating outDir or ZIP file.
    const badManifest = join(dir, 'prc.json');
    writeFileSync(badManifest, JSON.stringify({ legallas: 'https://api.deepseek.com/mcp' }), 'utf8');
    const badOut = join(dir, 'out-bad');
    assert.throws(() => exportTeamPack({ manifestPath: badManifest, outDir: badOut }));
    // Oversized manifest and directory path fail closed before readFileSync/output write.
    const bigManifest = join(dir, 'big.json');
    writeFileSync(bigManifest, ' '.repeat(1_048_577), 'utf8');
    assert.throws(() => exportTeamPack({ manifestPath: bigManifest, outDir: badOut }), /exceeds/);
    assert.throws(() => exportTeamPack({ manifestPath: dir, outDir: badOut }), /regular file/);
    assert.equal(existsSync(badOut), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('colympus-connect batch regressions: full removal preflight, platform config paths, missing flag values, duplicate JSON keys, and quoted YAML keys', () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'colympus-batch-reg-'));
  const binPath = join(ROOT, 'dist-pkg', 'colympus-connect.mjs');
  try {
    // 1. Two-host --all --remove --client auto aborts before modifying Hermes if Codex has inline mcp_servers for a later hero.
    const twoHostHome = join(dir, 'two-host-home');
    const hermesCfg = join(twoHostHome, '.hermes', 'config.yaml');
    const codexCfg = join(twoHostHome, '.codex', 'config.toml');
    mkdirSync(dirname(hermesCfg), { recursive: true });
    mkdirSync(dirname(codexCfg), { recursive: true });
    const hermesBefore = 'mcp_servers:\n  legallas:\n    url: "https://legallas.coloradostartups.workers.dev/mcp"\n';
    const codexBefore = 'mcp_servers = { legallas = { url = "https://legallas.coloradostartups.workers.dev/mcp" } }\n';
    writeFileSync(hermesCfg, hermesBefore, 'utf8');
    writeFileSync(codexCfg, codexBefore, 'utf8');
    assert.throws(() => removeBatchClients({ all: true, clientId: 'auto', homeDir: twoHostHome }));
    assert.equal(readFileSync(hermesCfg, 'utf8'), hermesBefore);
    assert.equal(readFileSync(codexCfg, 'utf8'), codexBefore);
    assert.equal(readdirSync(dirname(hermesCfg)).filter((f) => f.includes('.bak.')).length, 0);
    assert.equal(readdirSync(dirname(codexCfg)).filter((f) => f.includes('.bak.')).length, 0);

    // 2. Named clients (jan, claude) resolve to the same platform-aware paths reported by detection.
    const pathHome = join(dir, 'path-home');
    const detected = listSupportedAiClients({ homeDir: pathHome });
    const urlManifest = join(dir, 'urls.json');
    writeFileSync(urlManifest, JSON.stringify({ legallas: 'https://legallas.coloradostartups.workers.dev/mcp' }), 'utf8');
    for (const cid of ['jan', 'claude']) {
      const expectedPath = detected.find((c) => c.id === cid)?.configPath;
      assert.ok(expectedPath, `Expected detected config path for ${cid}`);
      const res = wireManifestClients({ manifestPath: urlManifest, clientId: cid, homeDir: pathHome });
      assert.equal(res[0]?.filePath, expectedPath);
      assert.equal(existsSync(expectedPath), true);
      assert.equal(statSync(expectedPath).mode & 0o777, 0o600);
    }

    // 3. Missing value on --config-path rejects with exit code 2 without modifying default Hermes config.
    const flagHome = join(dir, 'flag-home');
    const flagHermes = join(flagHome, '.hermes', 'config.yaml');
    mkdirSync(dirname(flagHermes), { recursive: true });
    writeFileSync(flagHermes, hermesBefore, 'utf8');
    const cliEnv = { ...process.env, HOME: flagHome, USERPROFILE: flagHome };
    for (const args of [
      ['--all', '--remove', '--config-path'],
      ['--all', '--remove', '--config-path', '--client', 'antigravity'],
    ]) {
      const res = spawnSync(process.execPath, [binPath, ...args], { encoding: 'utf8', env: cliEnv });
      assert.equal(res.status, 2, `Expected exit 2 for ${args.join(' ')}`);
      assert.equal(readFileSync(flagHermes, 'utf8'), hermesBefore);
      assert.equal(readdirSync(dirname(flagHermes)).filter((f) => f.includes('.bak.')).length, 0);
    }

    // 4. Duplicate exact keys AND case-variant duplicate keys fail closed before JSON.parse drops earlier values.
    const dupExact = join(dir, 'dup-exact.json');
    const dupCase = join(dir, 'dup-case.json');
    writeFileSync(
      dupExact,
      '{"legallas":"https://legallas-a.coloradostartups.workers.dev/mcp","legallas":"https://legallas-b.coloradostartups.workers.dev/mcp"}',
      'utf8',
    );
    writeFileSync(
      dupCase,
      '{"Legallas":"https://legallas-a.coloradostartups.workers.dev/mcp","legallas":"https://legallas-b.coloradostartups.workers.dev/mcp"}',
      'utf8',
    );
    const dummyCfg = join(dir, 'dummy.json');
    writeFileSync(dummyCfg, '{}\n', 'utf8');
    assert.throws(() => wireManifestClients({ manifestPath: dupExact, clientId: 'antigravity', filePath: dummyCfg }), /Duplicate JSON key/);
    assert.throws(() => wireManifestClients({ manifestPath: dupCase, clientId: 'antigravity', filePath: dummyCfg }), /Duplicate Hero Agent slug/);
    assert.equal(readFileSync(dummyCfg, 'utf8'), '{}\n');

    // 5. Quoted YAML hero keys ("legallas": / 'legallas':) trigger endpoint-change confirmation.
    const newManifest = join(dir, 'new-legallas.json');
    writeFileSync(newManifest, JSON.stringify({ legallas: 'https://legallas-new.coloradostartups.workers.dev/mcp' }), 'utf8');
    for (const quoted of ['"legallas"', '\'legallas\'']) {
      const qYaml = join(dir, `hermes-${quoted.length}.yaml`);
      const qBefore = `mcp_servers:\n  ${quoted}:\n    url: "https://legallas-old.coloradostartups.workers.dev/mcp"\n`;
      writeFileSync(qYaml, qBefore, 'utf8');
      assert.throws(
        () => wireManifestClients({ manifestPath: newManifest, clientId: 'hermes', filePath: qYaml, requireEndpointChangeConfirmation: true, confirmEndpointChange: false }),
        /confirm-endpoint-change/,
      );
      assert.equal(readFileSync(qYaml, 'utf8'), qBefore);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stageCompositionHandoffDraft preserves occupied Webseidon draft in recovery queue before overwriting', async () => {
  const {
    createHandoffDraftState,
    restoreRecalledHandoffDraft,
    saveCharacterHandoffDraft,
    stageCompositionHandoffDraft,
  } = await import('../ui/src-ts/handoff-state.ts');

  const state = createHandoffDraftState();
  saveCharacterHandoffDraft(state, 'webseidon', 'legallas', 'Check privacy disclosures');

  // Staging a different suggestion moves the displaced draft into recalledDrafts[0].
  const staged = stageCompositionHandoffDraft(
    state,
    {
      from: 'webseidon',
      to: 'knowstor',
      summary: 'Wire directories feed from Knowstor',
    },
    'legallas',
    'Check privacy disclosures',
  );
  assert.equal(staged.activeSlug, 'webseidon');
  assert.equal(staged.to, 'knowstor');
  assert.equal(staged.summary, 'Wire directories feed from Knowstor');
  assert.ok(staged.preservedDraft);
  assert.equal(state.recalledDrafts.length, 1);
  assert.equal(state.recalledDrafts[0]!.from, 'webseidon');
  assert.equal(state.recalledDrafts[0]!.to, 'legallas');
  assert.equal(state.recalledDrafts[0]!.summary, 'Check privacy disclosures');
  assert.deepEqual(state.handoffDraftsBySlug.get('webseidon'), {
    to: 'knowstor',
    summary: 'Wire directories feed from Knowstor',
  });

  // Staging an identical suggestion does not create a duplicate recovery entry.
  const identical = stageCompositionHandoffDraft(
    state,
    {
      from: 'webseidon',
      to: 'knowstor',
      summary: 'Wire directories feed from Knowstor',
    },
    'knowstor',
    'Wire directories feed from Knowstor',
  );
  assert.equal(identical.preservedDraft, null);
  assert.equal(state.recalledDrafts.length, 1);

  // Restoring the displaced draft recovers original target/summary and preserves the staged draft.
  const restored = restoreRecalledHandoffDraft(
    state,
    state.recalledDrafts[0]!,
    'knowstor',
    'Wire directories feed from Knowstor',
  );
  assert.equal(restored.activeSlug, 'webseidon');
  assert.equal(restored.to, 'legallas');
  assert.equal(restored.summary, 'Check privacy disclosures');
  assert.equal(state.recalledDrafts.length, 1);
  assert.equal(state.recalledDrafts[0]!.to, 'knowstor');

  // Staging when no draft exists adds zero recovery entries.
  const emptyState = createHandoffDraftState();
  const emptyRes = stageCompositionHandoffDraft(
    emptyState,
    {
      from: 'webseidon',
      to: 'perkules',
      summary: 'Stage perks directory',
    },
    'perkules',
    '   ',
  );
  assert.equal(emptyRes.preservedDraft, null);
  assert.equal(emptyState.recalledDrafts.length, 0);
});

test('Direct Desk transcript export records per-turn provenance and never mislabels Sample Mode after provider switch', async () => {
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const deskDomIds = [
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'cloudConsentCheck',
    'byokKeyInput',
    'saveKeyBtn',
    'deskExportBtn',
    'deskActionStatus',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ];
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');

  try {
    // Part 1: Sample Mode turn (plus locked-character fallback with cloud provider selected),
    // then switch provider dropdown to anthropic before exporting.
    const sampleDom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: sampleDom.doc, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const sampleExports: string[] = [];
    const sampleIpc = {
      saveDownload: async (_name: string, bytes: Uint8Array) => {
        sampleExports.push(new TextDecoder().decode(bytes));
        return '/tmp/sample.md';
      },
      secretSet: async () => {},
      characterDeskChat: async () => ({ reply: 'should not be called for locked hero' }),
    };

    const providerSelect = sampleDom.byId.get('deskProviderSelect')!;
    const modelInput = sampleDom.byId.get('deskModelInput')!;
    const promptInput = sampleDom.byId.get('deskPromptInput')!;
    const form = sampleDom.byId.get('deskForm')!;
    const exportBtn = sampleDom.byId.get('deskExportBtn')!;
    providerSelect.value = 'sample';

    const hero = CHARACTERS[0];
    initDesk({
      ipc: sampleIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: hero,
      initialUnlocked: false,
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });

    promptInput.value = 'Hello in sample mode';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    // Switch dropdown to anthropic (still locked, so reply falls back to Sample Mode).
    providerSelect.value = 'anthropic';
    providerSelect.dispatch('change');
    assert.equal(modelInput.value, 'claude-sonnet-4-5');
    promptInput.value = 'Fallback while locked';
    form.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sampleExports.length, 1);
    assert.ok(sampleExports[0]!.includes('- **Mode:** `sample`'));
    assert.ok(sampleExports[0]!.includes('- **Model:** `sample`'));
    assert.ok(sampleExports[0]!.includes(`### ${hero.name} (\`sample\`)`));
    assert.equal(sampleExports[0]!.includes('anthropic'), false);
    assert.equal(sampleExports[0]!.includes('claude-sonnet-4-5'), false);

    // Part 2: Mixed session (Sample Mode greeting + live anthropic turn), then switch to openai before export.
    const mixedDom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: mixedDom.doc, configurable: true });
    const mixedExports: string[] = [];
    const mixedIpc = {
      saveDownload: async (_name: string, bytes: Uint8Array) => {
        mixedExports.push(new TextDecoder().decode(bytes));
        return '/tmp/mixed.md';
      },
      secretSet: async () => {},
      characterDeskChat: async () => ({ reply: 'Live anthropic response.' }),
    };
    const mixedProvider = mixedDom.byId.get('deskProviderSelect')!;
    const mixedModel = mixedDom.byId.get('deskModelInput')!;
    const mixedPrompt = mixedDom.byId.get('deskPromptInput')!;
    const mixedForm = mixedDom.byId.get('deskForm')!;
    const mixedExportBtn = mixedDom.byId.get('deskExportBtn')!;
    mixedProvider.value = 'sample';

    initDesk({
      ipc: mixedIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: hero,
      initialUnlocked: true,
      initialState: { consentedProviders: ['anthropic'] },
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });

    mixedProvider.value = 'anthropic';
    mixedProvider.dispatch('change');
    assert.equal(mixedModel.value, 'claude-sonnet-4-5');
    mixedPrompt.value = 'Run live check';
    mixedForm.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    mixedProvider.value = 'openai';
    mixedProvider.dispatch('change');
    mixedExportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(mixedExports.length, 1);
    assert.ok(mixedExports[0]!.includes('- **Mode:** `mixed` (`sample`, `anthropic`)'));
    assert.ok(mixedExports[0]!.includes('- **Model:** `varies by turn`'));
    assert.ok(mixedExports[0]!.includes(`### ${hero.name} (\`sample\`)`));
    assert.ok(mixedExports[0]!.includes(`### ${hero.name} (\`anthropic\` / \`claude-sonnet-4-5\`)`));
    assert.equal(mixedExports[0]!.includes('openai'), false);

    // Part 3: Rejected >32 KiB live prompt and failed live call must NOT credit requested model.
    const errDom = createFakeDom(deskDomIds);
    Object.defineProperty(globalThis, 'document', { value: errDom.doc, configurable: true });
    const errExports: string[] = [];
    const errIpc = {
      saveDownload: async (_name: string, bytes: Uint8Array) => {
        errExports.push(new TextDecoder().decode(bytes));
        return '/tmp/err.md';
      },
      secretSet: async () => {},
      characterDeskChat: async () => {
        throw new Error('simulated upstream error');
      },
    };
    const errProvider = errDom.byId.get('deskProviderSelect')!;
    const errPrompt = errDom.byId.get('deskPromptInput')!;
    const errForm = errDom.byId.get('deskForm')!;
    const errExportBtn = errDom.byId.get('deskExportBtn')!;
    errProvider.value = 'sample';

    initDesk({
      ipc: errIpc as unknown as Parameters<typeof initDesk>[0]['ipc'],
      initialCharacter: hero,
      initialUnlocked: true,
      initialState: { consentedProviders: ['anthropic'] },
      nowIso: () => '2026-12-30T14:22:33.000Z',
    });

    errProvider.value = 'anthropic';
    errProvider.dispatch('change');
    errPrompt.value = 'a'.repeat(33_000);
    errForm.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    errPrompt.value = 'short prompt that fails';
    errForm.dispatch('submit', { preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 15));

    errExportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(errExports.length, 1);
    assert.ok(errExports[0]!.includes('- **Mode:** `sample`'));
    assert.ok(errExports[0]!.includes('- **Model:** `sample`'));
    assert.equal(errExports[0]!.includes('anthropic'), false);
    assert.equal(errExports[0]!.includes('claude-sonnet-4-5'), false);
    assert.ok(errExports[0]!.includes('Desk error: Prompt exceeds the 32 KiB limit'));
    assert.ok(errExports[0]!.includes('Desk error: simulated upstream error'));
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

test('roster siteQuests validates against CK-2 site-quests.schema.json and stays synced with all 32 sampleQuests', async () => {
  const { SITE_QUEST_CATALOG, SITE_QUEST_SCHEMA_ID, validateSiteQuestCatalog } = await import('../roster/index.ts');
  const { buildColympusSiteQuestCatalog, toSiteQuestId } = await import('../ui/src-ts/quests.ts');

  const schemaPath = join(
    ROOT,
    'node_modules',
    '@colorado-startups',
    'character-kit',
    'packages',
    'game',
    'site-quests.schema.json',
  );
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as {
    $schema: string;
    additionalProperties: boolean;
    properties: {
      schema: { const: string };
      version: { const: number };
      storageKey: { pattern: string };
      quests: {
        minItems: number;
        maxItems: number;
        items: {
          properties: {
            id: { pattern: string };
            title: { pattern: string };
            description: { pattern: string };
            category: { pattern: string };
            keeper: { pattern: string };
            keeperSlug: { pattern: string };
            href: { pattern: string };
            anchor: { pattern: string };
            verification: { enum: string[] };
            evidenceIssuers: { minItems: number; maxItems: number; items: { pattern: string } };
          };
        };
      };
    };
  };

  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.additionalProperties, false);
  assert.equal(ROSTER_MANIFEST.siteQuestSchema, SITE_QUEST_SCHEMA_ID);
  assert.equal(ROSTER_MANIFEST.siteQuests.schema, schema.properties.schema.const);
  assert.equal(ROSTER_MANIFEST.siteQuests.version, schema.properties.version.const);

  const storageKeyRe = new RegExp(schema.properties.storageKey.pattern);
  assert.equal(storageKeyRe.test(ROSTER_MANIFEST.siteQuests.storageKey ?? ''), true);

  const validated = validateSiteQuestCatalog(ROSTER_MANIFEST.siteQuests);
  assert.equal(validated.ok, true, validated.errors.join('; '));
  assert.equal(SITE_QUEST_CATALOG.quests.length, 32);

  const itemProps = schema.properties.quests.items.properties;
  const idRe = new RegExp(itemProps.id.pattern);
  const nonBlankRe = new RegExp(itemProps.title.pattern);
  const catRe = new RegExp(itemProps.category.pattern);
  const slugRe = new RegExp(itemProps.keeperSlug.pattern);
  const hrefRe = new RegExp(itemProps.href.pattern);
  const anchorRe = new RegExp(itemProps.anchor.pattern);
  const issuerRe = new RegExp(itemProps.evidenceIssuers.items.pattern);

  for (const sq of SITE_QUEST_CATALOG.quests) {
    assert.equal(idRe.test(sq.id), true, `invalid id: ${sq.id}`);
    assert.equal(nonBlankRe.test(sq.title), true, `invalid title: ${sq.title}`);
    assert.equal(nonBlankRe.test(sq.description), true, `invalid description: ${sq.description}`);
    assert.equal(catRe.test(sq.category), true, `invalid category: ${sq.category}`);
    assert.equal(nonBlankRe.test(sq.keeper), true, `invalid keeper: ${sq.keeper}`);
    assert.equal(slugRe.test(sq.keeperSlug ?? ''), true, `invalid keeperSlug: ${sq.keeperSlug}`);
    assert.equal(hrefRe.test(sq.href), true, `invalid href: ${sq.href}`);
    assert.equal(anchorRe.test(sq.anchor ?? ''), true, `invalid anchor: ${sq.anchor}`);
    assert.equal(sq.verification, 'signed_evidence');
    assert.equal(itemProps.verification.enum.includes(sq.verification), true);
    assert.equal(sq.guestSyncable, false);
    assert.ok(sq.evidenceIssuers && sq.evidenceIssuers.length >= itemProps.evidenceIssuers.minItems);
    assert.ok(sq.evidenceIssuers.length <= itemProps.evidenceIssuers.maxItems);
    for (const issuer of sq.evidenceIssuers) {
      assert.equal(issuerRe.test(issuer), true, `invalid issuer: ${issuer}`);
    }
  }

  // Exact 1-to-1 parity with all 15 characters' sampleQuests.
  for (const character of CHARACTERS) {
    for (const q of character.sampleQuests) {
      const sq = SITE_QUEST_CATALOG.getQuest(toSiteQuestId(q.id));
      assert.ok(sq, `missing siteQuest for ${q.id}`);
      assert.equal(sq.title, q.title);
      assert.equal(sq.xp, q.xp);
      assert.equal(sq.keeperSlug, character.slug);
      assert.equal(sq.category, q.trigger);
      const issuers = new Set(sq.evidenceIssuers ?? []);
      assert.equal(issuers.has(`${character.slug}.coloradostartups.org`), true);
      assert.equal(issuers.has('coloradostartups.org'), true);
    }
  }

  // Drift, malformed, missing siteQuestSchema/evidenceIssuers, and prototype-polluting manifests fail closed.
  const built = buildColympusSiteQuestCatalog(ROSTER_MANIFEST);
  assert.equal(built.quests.length, 32);

  const driftedXp = {
    ...ROSTER_MANIFEST,
    siteQuests: {
      ...ROSTER_MANIFEST.siteQuests,
      quests: ROSTER_MANIFEST.siteQuests.quests.map((q, idx) =>
        idx === 0 ? { ...q, xp: (q.xp ?? 0) + 1 } : q,
      ),
    },
  };
  assert.throws(() => buildColympusSiteQuestCatalog(driftedXp), TypeError);

  const missingSchema = {
    ...ROSTER_MANIFEST,
    siteQuestSchema: undefined,
  };
  assert.throws(() => buildColympusSiteQuestCatalog(missingSchema), TypeError);

  const missingIssuers = {
    ...ROSTER_MANIFEST,
    siteQuests: {
      ...ROSTER_MANIFEST.siteQuests,
      quests: ROSTER_MANIFEST.siteQuests.quests.map((q, idx) => {
        if (idx !== 0) return q;
        const { evidenceIssuers: _omit, ...rest } = q;
        return rest;
      }),
    },
  };
  assert.throws(() => buildColympusSiteQuestCatalog(missingIssuers), TypeError);

  const driftedCategory = {
    ...ROSTER_MANIFEST,
    siteQuests: {
      ...ROSTER_MANIFEST.siteQuests,
      quests: ROSTER_MANIFEST.siteQuests.quests.map((q, idx) =>
        idx === 0 ? { ...q, category: 'room_act' } : q,
      ),
    },
  };
  assert.throws(() => buildColympusSiteQuestCatalog(driftedCategory), TypeError);

  const badSchema = {
    ...ROSTER_MANIFEST,
    siteQuestSchema: 'wrong/v1',
  };
  assert.throws(() => buildColympusSiteQuestCatalog(badSchema), TypeError);

  const protoPolluted = {
    ...ROSTER_MANIFEST,
    siteQuests: JSON.parse('{"__proto__":{"polluted":true},"schema":"colorado-startups.site-quests/v1","version":1,"quests":[]}'),
  };
  assert.throws(() => buildColympusSiteQuestCatalog(protoPolluted), TypeError);
});

test('isVerifiedQuestEvidence accepts CK-2 signed-evidence receipts and rejects forged, raw, blocked, and oversized strings', async () => {
  const { SITE_QUEST_CATALOG } = await import('../roster/index.ts');
  const { isVerifiedQuestEvidence, MAX_QUEST_EVIDENCE_LEN } = await import('../ui/src-ts/quests.ts');

  const validReceipt = 'signed-evidence:ml-dsa-65:assistwen_q1:hero-k1:0123456789abcdef@assistwen.coloradostartups.org';
  const validCrossHeroReceipt = 'signed-evidence:ml-dsa-65:calendriel_q2:hero-k2:abcdef0123456789@assistwen.coloradostartups.org';
  const validSiteReceipt = 'signed-evidence:ml-dsa-65:legallas_act_c:site-k1:deadbeefcafebabe@coloradostartups.org';

  // Accepted prefixes (existing + CK-2 signed-evidence receipt).
  assert.equal(isVerifiedQuestEvidence('live-desk:assistwen:ollama_local:llama3.2'), true);
  assert.equal(isVerifiedQuestEvidence('live-handoff:assistwen->calendriel:handoff-1'), true);
  assert.equal(isVerifiedQuestEvidence('live-room:legallas:act-c:wing-raise:https://legallas.coloradostartups.workers.dev'), true);
  assert.equal(isVerifiedQuestEvidence(validReceipt), true);
  assert.equal(isVerifiedQuestEvidence(validReceipt, SITE_QUEST_CATALOG), true);
  assert.equal(isVerifiedQuestEvidence(validCrossHeroReceipt, SITE_QUEST_CATALOG), true);
  assert.equal(isVerifiedQuestEvidence(validSiteReceipt, SITE_QUEST_CATALOG), true);

  // Rejected strings.
  const rejected: Array<[string, string, boolean]> = [
    ['sample click', 'sample:fake-click', false],
    ['signed sample issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@sample', false],
    ['signed sample prefix issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@sample:hero', false],
    ['signed unsigned prefix', 'signed-evidence:unsigned:assistwen_q1:k1:0123456789abcdef@assistwen.coloradostartups.org', false],
    ['signed ed25519 prefix', 'signed-evidence:ed25519:assistwen_q1:k1:0123456789abcdef@assistwen.coloradostartups.org', false],
    ['raw v2 unverified token', 'v2.k1.eyJ0eXAiOiJzaXRlX3F1ZXN0X2V2aWRlbmNlL3YxIn0.AAAA', false],
    ['hyphenated quest id in receipt', 'signed-evidence:ml-dsa-65:assistwen-q1:k1:0123456789abcdef@assistwen.coloradostartups.org', false],
    ['short digest', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:01234567@assistwen.coloradostartups.org', false],
    ['non-hex digest', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:zzzzzzzzzzzzzzzz@assistwen.coloradostartups.org', false],
    ['blocked example.com issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@example.com', false],
    ['blocked PRC issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@api.deepseek.com', false],
    ['blocked loopback ipv4 issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@127.0.0.1', false],
    ['blocked localhost issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@localhost', false],
    ['colon localhost:8080 issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@localhost:8080', false],
    ['colon nested localhost issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@local:localhost:3000', false],
    ['colon example.com:443 issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@example.com:443', false],
    ['colon trailing-dot example.com.:443 issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@example.com.:443', false],
    ['colon .example issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@foo.example:443', false],
    ['colon .local issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@foo.local:8080', false],
    ['colon .internal issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@foo.internal:443', false],
    ['colon loopback ip issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@a:127.0.0.1:443', false],
    ['colon private ip issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@a:10.0.0.1:443', false],
    ['colon metadata ip issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@a:169.254.169.254:80', false],
    ['colon PRC issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@a:qwen.ai:1', false],
    ['colon sample segment issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@hero:sample:fake', false],
    ['empty colon segment issuer', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@a::b', false],
    ['unauthorized issuer for catalog quest', 'signed-evidence:ml-dsa-65:assistwen_q1:k1:0123456789abcdef@perkules.coloradostartups.org', true],
    ['unknown quest in catalog', 'signed-evidence:ml-dsa-65:unknown_q9:k1:0123456789abcdef@coloradostartups.org', true],
    ['oversized receipt', `signed-evidence:ml-dsa-65:assistwen_q1:${'k'.repeat(64)}:0123456789abcdef@${'a'.repeat(80)}.coloradostartups.org`, true],
  ];

  for (const [label, candidate, withCatalog] of rejected) {
    if (label === 'oversized receipt') {
      assert.ok(candidate.length > MAX_QUEST_EVIDENCE_LEN);
    }
    assert.equal(
      isVerifiedQuestEvidence(candidate, withCatalog ? SITE_QUEST_CATALOG : undefined),
      false,
      `expected rejection for ${label}`,
    );
  }
});

test('recordSignedQuestEvidence verifies ML-DSA-65 cross-Hero tokens end-to-end and rejects tampering or Sample Mode', async () => {
  const {
    generateQuestEvidenceKeyPair,
    isMlDsa65Supported,
    signQuestEvidence,
  } = await import('@colorado-startups/character-kit/game/site-quests');
  const {
    createColympusQuestController,
    DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE,
    MAX_QUEST_EVIDENCE_LEN,
    renderXpBadge,
  } = await import('../ui/src-ts/quests.ts');

  assert.equal(isMlDsa65Supported(), true, 'Node >= 26 must support WebCrypto ML-DSA-65');

  const now = 1_800_000_000;
  const heroPair = await generateQuestEvidenceKeyPair(true);
  const sitePair = await generateQuestEvidenceKeyPair(true);
  const wrongPair = await generateQuestEvidenceKeyPair(true);

  const keyring = [
    { kid: 'assistwen-k1', publicKey: heroPair.publicKey, issuers: ['assistwen.coloradostartups.org'] },
    { kid: 'site-k1', publicKey: sitePair.publicKey, issuers: ['coloradostartups.org'] },
  ];

  const badge = new FakeElement('span');
  const controller = createColympusQuestController({
    manifest: ROSTER_MANIFEST,
    onProgressChange: (_persisted, snap) => {
      renderXpBadge(badge as unknown as HTMLElement, snap);
    },
  });

  // 1. Valid Hero issuer token awards assistwen-q1 (+120 XP -> 970 XP).
  const deskToken = await signQuestEvidence(
    {
      quest_id: 'assistwen_q1',
      sub: 'founder-1',
      iss: 'assistwen.coloradostartups.org',
      aud: DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE,
      evidence: 'live_desk:inbox_triaged',
    },
    { kid: 'assistwen-k1', privateKey: heroPair.privateKey },
    { nowSeconds: now, ttlSeconds: 300, catalog: controller.siteQuestCatalog },
  );

  // Sample Mode & Demo Mode & missing IPC & locked desk rejections award 0 XP.
  const sampleRes = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'sample',
    isUnlocked: true,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(sampleRes.awarded, false);
  assert.equal(sampleRes.verified, false);
  assert.equal(sampleRes.verificationCode, 'SAMPLE_MODE');

  controller.setDemoMode(true);
  const demoRes = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    isUnlocked: true,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(demoRes.awarded, false);
  assert.equal(demoRes.verificationCode, 'DEMO_MODE');
  controller.setDemoMode(false);

  const noIpcRes = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    isUnlocked: true,
    hasLiveIpc: false,
    nowSeconds: now + 5,
  });
  assert.equal(noIpcRes.awarded, false);
  assert.equal(noIpcRes.verificationCode, 'NO_IPC');

  const lockedBoolRes = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    isUnlocked: false,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(lockedBoolRes.awarded, false);
  assert.equal(lockedBoolRes.verificationCode, 'LOCKED');

  const lockedFnRes = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    isUnlocked: (slug) => slug !== 'assistwen',
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(lockedFnRes.awarded, false);
  assert.equal(lockedFnRes.verificationCode, 'LOCKED');

  // Cryptographic failure rejections.
  const parts = deskToken.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ typ: 'site_quest_evidence/v1', quest_id: 'webseidon_q1' }),
    'utf8',
  ).toString('base64url');
  const tamperedPayloadToken = `${parts[0]}.${parts[1]}.${tamperedPayload}.${parts[3]}`;
  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: tamperedPayloadToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    })).verificationCode,
    'INVALID_SIGNATURE',
  );

  const tamperedSigBytes = Buffer.from(parts[3]!, 'base64url');
  tamperedSigBytes[0] = (tamperedSigBytes[0] ?? 0) ^ 0xff;
  const tamperedSigToken = `${parts[0]}.${parts[1]}.${parts[2]}.${tamperedSigBytes.toString('base64url')}`;
  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: tamperedSigToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    })).verificationCode,
    'INVALID_SIGNATURE',
  );

  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring: [{ kid: 'assistwen-k1', publicKey: wrongPair.publicKey }],
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    })).verificationCode,
    'INVALID_SIGNATURE',
  );

  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring: [{ kid: 'other-kid', publicKey: heroPair.publicKey }],
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    })).verificationCode,
    'UNKNOWN_KID',
  );

  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 400,
    })).verificationCode,
    'TOKEN_EXPIRED',
  );

  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now - 120,
    })).verificationCode,
    'TOKEN_FROM_FUTURE',
  );

  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      expectedAud: 'other-app',
      nowSeconds: now + 5,
    })).verificationCode,
    'AUDIENCE_MISMATCH',
  );

  const unauthorizedIssuerToken = await signQuestEvidence(
    {
      quest_id: 'assistwen_q1',
      sub: 'founder-1',
      iss: 'perkules.coloradostartups.org',
      aud: DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE,
      evidence: 'wrong_issuer',
    },
    { kid: 'perkules-k1', privateKey: wrongPair.privateKey },
    { nowSeconds: now, ttlSeconds: 300 },
  );
  assert.equal(
    (await controller.recordSignedQuestEvidence({
      token: unauthorizedIssuerToken,
      keyring: [{ kid: 'perkules-k1', publicKey: wrongPair.publicKey }],
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    })).verificationCode,
    'UNAUTHORIZED_ISSUER',
  );

  // Mid-flight Demo Mode toggle race guard during async verification.
  const origVerify = globalThis.crypto.subtle.verify.bind(globalThis.crypto.subtle);
  globalThis.crypto.subtle.verify = async (...args) => {
    const ok = await origVerify(...args);
    controller.setDemoMode(true);
    return ok;
  };
  try {
    const raceRes = await controller.recordSignedQuestEvidence({
      token: deskToken,
      keyring,
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      nowSeconds: now + 5,
    });
    assert.equal(raceRes.awarded, false);
    assert.equal(raceRes.verificationCode, 'DEMO_MODE');
  } finally {
    globalThis.crypto.subtle.verify = origVerify;
    controller.setDemoMode(false);
  }

  assert.equal(controller.snapshot().earnedXp, 0);

  // Accepted Hero issuer token (with hyphenated expectedQuestId normalization) awards XP and stores compact receipt <= 160 chars.
  const acceptedDesk = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    expectedQuestId: 'assistwen-q1',
    isUnlocked: (slug) => slug === 'assistwen',
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(acceptedDesk.verified, true);
  assert.equal(acceptedDesk.awarded, true);
  assert.equal(acceptedDesk.questId, 'assistwen-q1');
  assert.equal(acceptedDesk.xpDelta, 120);
  assert.equal(acceptedDesk.issuer, 'assistwen.coloradostartups.org');
  assert.equal(acceptedDesk.kid, 'assistwen-k1');
  assert.equal(badge.textContent, '970 XP · Level 2 · 1/32 Quests');
  const persistedReceipt = controller.toPersisted().completed['assistwen-q1']?.evidence ?? '';
  assert.ok(persistedReceipt.startsWith('signed-evidence:ml-dsa-65:assistwen_q1:assistwen-k1:'));
  assert.ok(persistedReceipt.endsWith('@assistwen.coloradostartups.org'));
  assert.ok(persistedReceipt.length <= MAX_QUEST_EVIDENCE_LEN);

  // Idempotent repeat call.
  const repeatDesk = await controller.recordSignedQuestEvidence({
    token: deskToken,
    keyring,
    mode: 'live',
    isUnlocked: true,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(repeatDesk.verified, true);
  assert.equal(repeatDesk.awarded, false);
  assert.equal(repeatDesk.xpDelta, 0);

  // 2. Cross-Hero handoff partner issuer (assistwen -> calendriel_q2, +95 XP -> 1065 XP, Level 3).
  const crossHeroToken = await signQuestEvidence(
    {
      quest_id: 'calendriel_q2',
      sub: 'founder-1',
      iss: 'assistwen.coloradostartups.org',
      aud: DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE,
      evidence: 'handoff:assistwen->calendriel:h-101',
    },
    { kid: 'assistwen-k1', privateKey: heroPair.privateKey },
    { nowSeconds: now, ttlSeconds: 300, catalog: controller.siteQuestCatalog },
  );
  const crossHeroRes = await controller.recordSignedQuestEvidence({
    token: crossHeroToken,
    keyring,
    mode: 'live',
    isUnlocked: true,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(crossHeroRes.verified, true);
  assert.equal(crossHeroRes.awarded, true);
  assert.equal(crossHeroRes.questId, 'calendriel-q2');
  assert.equal(crossHeroRes.xpDelta, 95);
  assert.equal(badge.textContent, '1065 XP · Level 3 · 2/32 Quests');

  // 3. Site issuer token with DualVerifyKeyring ({ mlDsa65Keys }) shape (legallas_act_c, +150 XP -> 1215 XP).
  const siteToken = await signQuestEvidence(
    {
      quest_id: 'legallas_act_c',
      sub: 'founder-1',
      iss: 'coloradostartups.org',
      aud: ['colympus', 'coloradostartups.org'],
      evidence: 'atelier:wing-raise:verified',
    },
    { kid: 'site-k1', privateKey: sitePair.privateKey },
    { nowSeconds: now, ttlSeconds: 300, catalog: controller.siteQuestCatalog },
  );
  const siteRes = await controller.recordSignedQuestEvidence({
    token: siteToken,
    keyring: { mlDsa65Keys: keyring },
    mode: 'live',
    isUnlocked: true,
    hasLiveIpc: true,
    nowSeconds: now + 5,
  });
  assert.equal(siteRes.verified, true);
  assert.equal(siteRes.awarded, true);
  assert.equal(siteRes.questId, 'legallas-act-c');
  assert.equal(siteRes.xpDelta, 150);
  assert.equal(siteRes.snapshot.totalXp, 1215);
  assert.equal(badge.textContent, '1215 XP · Level 3 · 3/32 Quests');
});

test('state.ts preserves 11-field allowlist, persists signed receipts, drops transplants/raw tokens, and keeps legacy migrations', async () => {
  const { createColympusQuestController } = await import('../ui/src-ts/quests.ts');
  const {
    createColympusStateStore,
    DEFAULT_PERSISTED_STATE,
    sanitizePersistedState,
    trimDraftsToBudget,
  } = await import('../ui/src-ts/state.ts');

  const expectedKeys = [
    'activeSlug',
    'aiClientConfirmations',
    'consentedProviders',
    'customModelsByProvider',
    'deskDraftsBySlug',
    'deskProvider',
    'handoffDraftsBySlug',
    'questProgress',
    'recalledDrafts',
    'schemaVersion',
    'wizardUrlsBySlug',
  ];
  assert.deepEqual(Object.keys(DEFAULT_PERSISTED_STATE).sort(), expectedKeys);

  let storedJson: string | null = null;
  const mockIpc = {
    stateLoad: async () => storedJson,
    stateSave: async (raw: string) => {
      storedJson = raw;
    },
  };
  const store = createColympusStateStore(
    mockIpc as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  await store.load();

  store.scheduleSave({
    questProgress: {
      completed: {
        'assistwen-q1': {
          completedAt: '2026-12-30T12:00:00Z',
          evidence: 'signed-evidence:ml-dsa-65:assistwen_q1:hero-k1:0123456789abcdef@assistwen.coloradostartups.org',
        },
        'webseidon-q1': {
          completedAt: '2026-12-30T12:01:00Z',
          evidence: 'signed-evidence:ml-dsa-65:assistwen_q1:hero-k1:0123456789abcdef@assistwen.coloradostartups.org',
        },
        'gameia-q1': {
          completedAt: '2026-12-30T12:02:00Z',
          evidence: `v2.hero-k1.eyJ0eXAiOiJzaXRlX3F1ZXN0X2V2aWRlbmNlL3YxIn0.${'A'.repeat(200)}`,
        },
        'linken-q1': {
          completedAt: '2026-12-30T12:03:00Z',
          evidence: `signed-evidence:ml-dsa-65:linken_q1:k1:0123456789abcdef@linken.coloradostartups.org${'x'.repeat(100)}`,
        },
        'resourzeus-q1': {
          completedAt: '2026-12-30T12:04:00Z',
          evidence: 'live-desk:resourzeus:ollama_local:llama3.2',
        },
        'legallas-q1': {
          completedAt: '2026-12-30T12:05:00Z',
          evidence: 'live-desk:legallas:ollama_local:llama3.2',
        },
        'perkules-q1': {
          completedAt: '2026-12-30T12:06:00Z',
          evidence: 'signed-evidence:sample:perkules_q1:k1:0123456789abcdef@sample',
        },
      },
    },
  });
  await store.flush();
  assert.ok(storedJson);

  const loaded = sanitizePersistedState(JSON.parse(storedJson));
  assert.deepEqual(Object.keys(loaded).sort(), expectedKeys);
  assert.deepEqual(
    Object.keys(loaded.questProgress.completed).sort(),
    ['assistwen-q1', 'knowstor-q1', 'legallas-act-a'],
  );

  // Rehydrate controller from persisted signed + migrated entries.
  const hydrated = createColympusQuestController({
    manifest: ROSTER_MANIFEST,
    initialCompleted: loaded.questProgress.completed,
  });
  assert.equal(hydrated.snapshot().completedCount, 3);
  assert.equal(hydrated.snapshot().earnedXp, 120 + 115 + 140);

  // Draft eviction preserves durable signed questProgress under 120,000 bytes.
  const trimmed = trimDraftsToBudget({
    ...DEFAULT_PERSISTED_STATE,
    deskDraftsBySlug: { assistwen: 'd'.repeat(130_000) },
    questProgress: loaded.questProgress,
  });
  assert.ok(Buffer.byteLength(JSON.stringify(trimmed), 'utf8') <= 120_000);
  assert.deepEqual(
    Object.keys(trimmed.questProgress.completed).sort(),
    ['assistwen-q1', 'knowstor-q1', 'legallas-act-a'],
  );
});

test('portable workspace serialize/parse round-trips non-secret state, strips consent and secrets, and redacts drafts', async () => {
  const {
    buildWorkspaceBackupFilename,
    DEFAULT_PERSISTED_STATE,
    parsePortableWorkspace,
    PORTABLE_WORKSPACE_FORMAT,
    PORTABLE_WORKSPACE_SCHEMA_VERSION,
    serializePortableWorkspace,
  } = await import('../ui/src-ts/state.ts');

  const filename = buildWorkspaceBackupFilename('2026-12-30T12:34:56.789Z');
  assert.equal(filename, 'colympus-workspace-2026-12-30T12-34-56Z.json');
  assert.equal(filename.includes(':'), false);

  const signedReceipt =
    'signed-evidence:ml-dsa-65:assistwen_q1:hero-k1:0123456789abcdef@assistwen.coloradostartups.org';
  const sourceState = {
    ...DEFAULT_PERSISTED_STATE,
    activeSlug: 'legallas',
    wizardUrlsBySlug: {
      legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
      resourzeus: 'https://resourzeus.coloradostartups.org/mcp',
    },
    deskProvider: 'anthropic' as const,
    customModelsByProvider: {
      ollama_local: 'qwen3:8b',
      anthropic: 'claude-sonnet-4-5-custom',
    },
    consentedProviders: ['anthropic', 'openai'] as Array<'anthropic' | 'openai'>,
    deskDraftsBySlug: {
      legallas: 'Check key sk-ant-api03-secretvalue1234567890 and sync lgsync_abcdef1234567890abcdef1234567890 and lgsync_aaaaaaaaaaaaaaaaaaaaaaa- and sync_token=tok9876543210fedcba before sharing',
    },
    handoffDraftsBySlug: {
      legallas: { to: 'linken', summary: 'Review token api_key=abcd1234efgh5678' },
    },
    recalledDrafts: [
      { id: 'rec-1', from: 'assistwen', to: 'webseidon', summary: 'Verify TLS cert' },
    ],
    questProgress: {
      completed: {
        'knowstor-q1': {
          completedAt: '2026-12-30T10:00:00Z',
          evidence: 'live-desk:knowstor:ollama_local:llama3.2',
        },
        'assistwen-q1': {
          completedAt: '2026-12-30T11:00:00Z',
          evidence: signedReceipt,
        },
      },
    },
    aiClientConfirmations: {
      legallas: {
        hermes: {
          clientId: 'hermes',
          confirmedEndpoint: 'https://legallas.coloradostartups.workers.dev/mcp',
          confirmedAt: '2026-12-30T09:00:00Z',
          mode: 'auto_file' as const,
        },
      },
    },
    ...({
      anthropic_api_key: 'sk-ant-should-never-export',
      apiKey: 'secret-value-nope',
      token: 'tok-should-drop',
    } as Record<string, unknown>),
  };

  const exportedJson = serializePortableWorkspace(sourceState, {
    exportedAt: '2026-12-30T12:34:56Z',
  });
  assert.equal(exportedJson.includes('consentedProviders'), false);
  assert.equal(exportedJson.includes('aiClientConfirmations'), false);
  assert.equal(exportedJson.includes('anthropic_api_key'), false);
  assert.equal(exportedJson.includes('apiKey'), false);
  assert.equal(exportedJson.includes('sk-ant-should-never-export'), false);
  assert.equal(exportedJson.includes('sk-ant-api03-secretvalue1234567890'), false);
  assert.equal(exportedJson.includes('lgsync_abcdef1234567890abcdef1234567890'), false);
  assert.equal(exportedJson.includes('lgsync_aaaaaaaaaaaaaaaaaaaaaaa-'), false);
  assert.equal(exportedJson.includes('tok9876543210fedcba'), false);
  assert.equal(exportedJson.includes('abcd1234efgh5678'), false);
  assert.ok(exportedJson.includes('[REDACTED]'));

  const envelope = JSON.parse(exportedJson) as Record<string, unknown>;
  assert.equal(envelope.format, PORTABLE_WORKSPACE_FORMAT);
  assert.equal(envelope.schemaVersion, PORTABLE_WORKSPACE_SCHEMA_VERSION);
  assert.equal(envelope.exportedAt, '2026-12-30T12:34:56Z');
  assert.equal('consentedProviders' in (envelope.workspace as Record<string, unknown>), false);
  assert.equal('aiClientConfirmations' in (envelope.workspace as Record<string, unknown>), false);

  const imported = parsePortableWorkspace(exportedJson);
  assert.equal(imported.exportedAt, '2026-12-30T12:34:56Z');
  assert.equal(imported.strippedConsentCount, 0);
  assert.deepEqual(imported.rejectedUrlSlugs, []);
  assert.equal(imported.state.activeSlug, 'legallas');
  assert.deepEqual(imported.state.wizardUrlsBySlug, {
    legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
    knowstor: 'https://knowstor.coloradostartups.org/mcp',
  });
  assert.equal(imported.state.deskProvider, 'anthropic');
  assert.deepEqual(imported.state.customModelsByProvider, {
    ollama_local: 'qwen3:8b',
    anthropic: 'claude-sonnet-4-5-custom',
  });
  assert.deepEqual(imported.state.consentedProviders, []);
  assert.deepEqual(
    Object.keys(imported.state.questProgress.completed).sort(),
    ['assistwen-q1', 'knowstor-q1'],
  );
  assert.deepEqual(imported.state.aiClientConfirmations, {});
  assert.equal(imported.state.recalledDrafts[0]?.summary, 'Verify TLS cert');

  // Hand-edited backup injecting consentedProviders or aiClientConfirmations must still strip both.
  const tampered = JSON.stringify({
    ...envelope,
    workspace: {
      ...(envelope.workspace as Record<string, unknown>),
      consentedProviders: ['anthropic', 'openai'],
      aiClientConfirmations: sourceState.aiClientConfirmations,
    },
  });
  const importedTampered = parsePortableWorkspace(tampered);
  assert.deepEqual(importedTampered.state.consentedProviders, []);
  assert.deepEqual(importedTampered.state.aiClientConfirmations, {});
  assert.equal(importedTampered.strippedConsentCount, 2);
});

test('portable workspace enforces MAX_STATE_BYTES, blocks prototype pollution and unsafe URLs, and rejects invalid envelopes', async () => {
  const {
    DEFAULT_PERSISTED_STATE,
    MAX_STATE_BYTES,
    parsePortableWorkspace,
    PORTABLE_WORKSPACE_FORMAT,
    PORTABLE_WORKSPACE_SCHEMA_VERSION,
    serializePortableWorkspace,
  } = await import('../ui/src-ts/state.ts');

  const hugeSerialized = serializePortableWorkspace({
    ...DEFAULT_PERSISTED_STATE,
    deskProvider: 'openai',
    deskDraftsBySlug: { assistwen: 'd'.repeat(140_000) },
    recalledDrafts: [
      { id: 'big', from: 'assistwen', to: 'legallas', summary: 'r'.repeat(130_000) },
    ],
  });
  assert.ok(Buffer.byteLength(hugeSerialized, 'utf8') <= MAX_STATE_BYTES);
  const parsedHuge = parsePortableWorkspace(hugeSerialized);
  assert.equal(parsedHuge.state.deskProvider, 'openai');
  assert.equal(parsedHuge.state.deskDraftsBySlug.assistwen, undefined);
  assert.equal(parsedHuge.state.recalledDrafts.length, 0);

  const cjkSerialized = serializePortableWorkspace({
    ...DEFAULT_PERSISTED_STATE,
    deskDraftsBySlug: { legallas: '中'.repeat(45_000) },
  });
  assert.ok(Buffer.byteLength(cjkSerialized, 'utf8') <= MAX_STATE_BYTES);
  assert.equal(parsePortableWorkspace(cjkSerialized).state.deskDraftsBySlug.legallas, undefined);

  // Compact JSON fallback keeps payload <= maxBytes when pretty formatting would exceed it.
  const prettyLimitTarget = serializePortableWorkspace(
    { ...DEFAULT_PERSISTED_STATE, activeSlug: 'legallas' },
    { exportedAt: '2026-12-30T12:00:00Z' },
  );
  const compactTarget = JSON.stringify(JSON.parse(prettyLimitTarget));
  const compactBytes = Buffer.byteLength(compactTarget, 'utf8');
  const prettyBytes = Buffer.byteLength(prettyLimitTarget, 'utf8');
  assert.ok(compactBytes < prettyBytes);
  const compactSerialized = serializePortableWorkspace(
    { ...DEFAULT_PERSISTED_STATE, activeSlug: 'legallas' },
    { exportedAt: '2026-12-30T12:00:00Z', maxBytes: compactBytes },
  );
  assert.equal(compactSerialized, compactTarget);
  assert.ok(Buffer.byteLength(compactSerialized, 'utf8') <= compactBytes);

  assert.throws(
    () => parsePortableWorkspace('x'.repeat(MAX_STATE_BYTES + 1)),
    RangeError,
  );

  // Prototype-pollution attempt across envelope and nested objects.
  const protoPayload = `{
    "format": "${PORTABLE_WORKSPACE_FORMAT}",
    "schemaVersion": ${PORTABLE_WORKSPACE_SCHEMA_VERSION},
    "exportedAt": "2026-12-30T12:00:00Z",
    "__proto__": { "pollutedRoot": true },
    "constructor": { "prototype": { "pollutedCtor": true } },
    "workspace": {
      "schemaVersion": 1,
      "activeSlug": "__proto__",
      "__proto__": { "pollutedWorkspace": true },
      "wizardUrlsBySlug": {
        "__proto__": "https://evil.workers.dev/mcp",
        "constructor": "https://evil2.workers.dev/mcp",
        "prototype": "https://evil3.workers.dev/mcp",
        "legallas": "https://legallas.coloradostartups.workers.dev/mcp",
        "bad_http": "http://insecure.local/mcp",
        "bad_creds": "https://user:pass@legallas.coloradostartups.workers.dev/mcp",
        "bad_example": "https://example.com/mcp",
        "bad_trailing": "https://example.com./mcp",
        "bad_prc": "https://api.deepseek.com/mcp",
        "bad_loopback": "https://127.0.0.1/mcp",
        "bad_localhost": "https://localhost/mcp",
        "bad_meta": "https://169.254.169.254/latest/meta-data",
        "bad_ipv6": "https://[::1]/mcp",
        "bad_chars": "https://legallas.coloradostartups.workers.dev/mcp$evil"
      },
      "deskDraftsBySlug": {
        "__proto__": "nope",
        "constructor": "nope",
        "legallas": "Keep safe draft"
      },
      "handoffDraftsBySlug": {
        "__proto__": { "to": "linken", "summary": "nope" },
        "legallas": { "to": "__proto__", "summary": "drop target proto" },
        "linken": { "to": "webseidon", "summary": "Keep handoff" }
      },
      "recalledDrafts": [
        { "id": "bad1", "from": "constructor", "to": "legallas", "summary": "drop" },
        { "id": "ok1", "from": "assistwen", "to": "webseidon", "summary": "keep" }
      ],
      "questProgress": {
        "completed": {
          "__proto__": { "completedAt": "2026-12-30T00:00:00Z", "evidence": "live-desk:x:ollama_local:bad" }
        }
      }
    }
  }`;
  const protoResult = parsePortableWorkspace(protoPayload);
  assert.equal(({} as Record<string, unknown>).pollutedRoot, undefined);
  assert.equal(({} as Record<string, unknown>).pollutedCtor, undefined);
  assert.equal(({} as Record<string, unknown>).pollutedWorkspace, undefined);
  assert.equal(protoResult.state.activeSlug, '');
  assert.deepEqual(protoResult.state.wizardUrlsBySlug, {
    legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
  });
  assert.deepEqual(
    protoResult.rejectedUrlSlugs,
    [
      'bad_http',
      'bad_creds',
      'bad_example',
      'bad_trailing',
      'bad_prc',
      'bad_loopback',
      'bad_localhost',
      'bad_meta',
      'bad_ipv6',
      'bad_chars',
    ],
  );
  assert.deepEqual(protoResult.state.deskDraftsBySlug, { legallas: 'Keep safe draft' });
  assert.deepEqual(protoResult.state.handoffDraftsBySlug, {
    linken: { to: 'webseidon', summary: 'Keep handoff' },
  });
  assert.equal(protoResult.state.recalledDrafts.length, 1);
  assert.equal(protoResult.state.recalledDrafts[0]?.id, 'ok1');
  assert.equal(Object.hasOwn(protoResult.state.questProgress.completed, '__proto__'), false);

  // Reject empty, malformed, non-object, wrong format, wrong version, and unrelated JSON.
  const invalidPayloads = [
    '',
    '   ',
    '{not-json',
    '[]',
    '"hello"',
    JSON.stringify({ name: 'some-package' }),
    JSON.stringify({ format: 'wrong/v1', schemaVersion: 1, workspace: {} }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 2, workspace: {} }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1 }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { schemaVersion: 9 } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { deskDraftsBySlug: [] } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { wizardUrlsBySlug: [] } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { customModelsByProvider: 'bad' } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { handoffDraftsBySlug: [] } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { recalledDrafts: {} } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { questProgress: [] } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { questProgress: { completed: [] } } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { activeSlug: 123 } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { deskProvider: 42 } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { consentedProviders: 'anthropic' } }),
    JSON.stringify({ format: PORTABLE_WORKSPACE_FORMAT, schemaVersion: 1, workspace: { aiClientConfirmations: [] } }),
  ];
  for (const bad of invalidPayloads) {
    assert.throws(() => parsePortableWorkspace(bad), `Expected invalid payload to throw: ${bad}`);
  }
});

test('serializePortableWorkspace uses intact compact JSON before trimming drafts when indented JSON exceeds MAX_STATE_BYTES', async () => {
  const {
    DEFAULT_PERSISTED_STATE,
    MAX_STATE_BYTES,
    parsePortableWorkspace,
    PORTABLE_WORKSPACE_FORMAT,
    PORTABLE_WORKSPACE_SCHEMA_VERSION,
    serializePortableWorkspace,
  } = await import('../ui/src-ts/state.ts');

  const exportedAt = '2026-12-30T12:00:00Z';
  const recalledDrafts = Array.from({ length: 250 }, (_, idx) => {
    const label = String(idx).padStart(3, '0');
    return {
      id: `rec-${label}`,
      from: 'assistwen',
      to: 'webseidon',
      summary: `Follow-up note ${label}`,
    };
  });
  const baseWorkspace = {
    ...DEFAULT_PERSISTED_STATE,
    activeSlug: 'legallas',
    deskProvider: 'anthropic' as const,
    handoffDraftsBySlug: {
      legallas: { to: 'linken', summary: 'Keep handoff intact' },
    },
    recalledDrafts,
    deskDraftsBySlug: {
      assistwen: 'Keep small desk draft intact',
      legallas: '',
    },
  };
  const makeEnvelope = (ws: typeof DEFAULT_PERSISTED_STATE) => {
    const { consentedProviders: _c, aiClientConfirmations: _a, ...portable } = ws;
    return {
      format: PORTABLE_WORKSPACE_FORMAT,
      schemaVersion: PORTABLE_WORKSPACE_SCHEMA_VERSION,
      exportedAt,
      workspace: portable,
    };
  };
  const baseCompactBytes = Buffer.byteLength(JSON.stringify(makeEnvelope(baseWorkspace)), 'utf8');
  const padLen = MAX_STATE_BYTES - 256 - baseCompactBytes;
  assert.ok(padLen > 0, `Expected positive padLen, got ${padLen}`);

  const workspace = {
    ...baseWorkspace,
    deskDraftsBySlug: {
      ...baseWorkspace.deskDraftsBySlug,
      legallas: 'p'.repeat(padLen),
    },
  };
  const expectedCompact = JSON.stringify(makeEnvelope(workspace));
  const expectedPretty = JSON.stringify(makeEnvelope(workspace), null, 2);
  assert.ok(Buffer.byteLength(expectedPretty, 'utf8') > MAX_STATE_BYTES);
  assert.ok(Buffer.byteLength(expectedCompact, 'utf8') <= MAX_STATE_BYTES);

  const serialized = serializePortableWorkspace(workspace, { exportedAt });
  assert.equal(serialized, expectedCompact);
  assert.ok(Buffer.byteLength(serialized, 'utf8') <= MAX_STATE_BYTES);

  const reimported = parsePortableWorkspace(serialized);
  assert.deepEqual(reimported.state.deskDraftsBySlug, workspace.deskDraftsBySlug);
  assert.deepEqual(reimported.state.handoffDraftsBySlug, workspace.handoffDraftsBySlug);
  assert.deepEqual(reimported.state.recalledDrafts, workspace.recalledDrafts);
  assert.equal(reimported.state.recalledDrafts.length, 250);

  // Boundary trim case: compact JSON exceeds MAX_STATE_BYTES by +500 bytes while indented JSON
  // of the trimmed result still exceeds MAX_STATE_BYTES. Only the single largest draft (legallas)
  // should be trimmed, preserving assistwen, linken, handoffDraftsBySlug, and all 250 recalledDrafts.
  const paddedRecalled = Array.from({ length: 250 }, (_, idx) => {
    const label = String(idx).padStart(3, '0');
    return {
      id: `rec-${label}`,
      from: 'assistwen',
      to: 'webseidon',
      summary: `Follow-up note ${label} ${'r'.repeat(360)}`,
    };
  });
  const trimBase = {
    ...baseWorkspace,
    recalledDrafts: paddedRecalled,
    deskDraftsBySlug: {
      assistwen: 'Keep small desk draft intact',
      linken: 'k'.repeat(1500),
      legallas: '',
    },
  };
  const trimBaseCompactBytes = Buffer.byteLength(JSON.stringify(makeEnvelope(trimBase)), 'utf8');
  const trimPadLen = MAX_STATE_BYTES + 500 - trimBaseCompactBytes;
  assert.ok(
    trimPadLen > 1500,
    `Expected legallas padLen (${trimPadLen}) to exceed linken (1500) so only legallas is victim`,
  );

  const trimWorkspace = {
    ...trimBase,
    deskDraftsBySlug: {
      ...trimBase.deskDraftsBySlug,
      legallas: 'p'.repeat(trimPadLen),
    },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(makeEnvelope(trimWorkspace)), 'utf8') > MAX_STATE_BYTES);

  const trimmedSerialized = serializePortableWorkspace(trimWorkspace, { exportedAt });
  assert.ok(Buffer.byteLength(trimmedSerialized, 'utf8') <= MAX_STATE_BYTES);

  const trimmedReimported = parsePortableWorkspace(trimmedSerialized);
  assert.equal(trimmedReimported.state.deskDraftsBySlug.legallas, undefined);
  assert.equal(trimmedReimported.state.deskDraftsBySlug.assistwen, trimWorkspace.deskDraftsBySlug.assistwen);
  assert.equal(trimmedReimported.state.deskDraftsBySlug.linken, trimWorkspace.deskDraftsBySlug.linken);
  assert.deepEqual(trimmedReimported.state.handoffDraftsBySlug, trimWorkspace.handoffDraftsBySlug);
  assert.deepEqual(trimmedReimported.state.recalledDrafts, trimWorkspace.recalledDrafts);
  assert.equal(trimmedReimported.state.recalledDrafts.length, 250);

  const trimmedPretty = JSON.stringify(makeEnvelope(trimmedReimported.state), null, 2);
  assert.ok(
    Buffer.byteLength(trimmedPretty, 'utf8') > MAX_STATE_BYTES,
    'Expected indented JSON of the trimmed workspace to still exceed MAX_STATE_BYTES',
  );
  assert.equal(trimmedSerialized, JSON.stringify(makeEnvelope(trimmedReimported.state)));
});

test('workspace config controls handle saveDownload, Blob fallback, import success, and import error reporting', async () => {
  const indexHtml = readFileSync(join(ROOT, 'ui', 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('id="exportConfigBtn"'));
  assert.ok(indexHtml.includes('id="importConfigBtn"'));
  assert.ok(indexHtml.includes('id="importConfigInput"'));
  assert.ok(indexHtml.includes('id="workspaceConfigStatus"'));
  assert.match(indexHtml, /default-src 'self'/);

  const {
    bindWorkspaceConfigControls,
    DEFAULT_PERSISTED_STATE,
    MAX_STATE_BYTES,
    parsePortableWorkspace,
    PORTABLE_WORKSPACE_FORMAT,
    PORTABLE_WORKSPACE_SCHEMA_VERSION,
  } = await import('../ui/src-ts/state.ts');
  const { initDesk } = await import('../ui/src-ts/desk.ts');
  const { createColympusQuestController } = await import('../ui/src-ts/quests.ts');

  const ids = [
    'exportConfigBtn',
    'importConfigBtn',
    'importConfigInput',
    'workspaceConfigStatus',
    'deskProviderSelect',
    'deskModelInput',
    'byokConsentBox',
    'byokConsentCopy',
    'cloudConsentCheck',
    'byokConsentCheckLabel',
    'byokKeyInput',
    'saveKeyBtn',
    'deskTranscript',
    'deskForm',
    'deskPromptInput',
    'micBtn',
    'voiceBtn',
  ];
  const dom = createFakeDom(ids);
  const exportBtn = dom.byId.get('exportConfigBtn')!;
  const importBtn = dom.byId.get('importConfigBtn')!;
  const importInput = dom.byId.get('importConfigInput')! as FakeElement & {
    files?: Array<{ size: number; text: () => Promise<string> }>;
  };
  const statusEl = dom.byId.get('workspaceConfigStatus')!;

  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;
  Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });

  try {
    // 1. saveDownload success, cancel, and failure.
    const savedCalls: Array<{ filename: string; bytes: Uint8Array }> = [];
    let saveMode: 'ok' | 'cancel' | 'fail' = 'ok';
    const appliedStates: Array<typeof DEFAULT_PERSISTED_STATE> = [];

    bindWorkspaceConfigControls({
      exportBtn: exportBtn as unknown as HTMLButtonElement,
      importBtn: importBtn as unknown as HTMLButtonElement,
      importInput: importInput as unknown as HTMLInputElement,
      statusEl: statusEl as unknown as HTMLElement,
      nowIso: () => '2026-12-30T15:00:00.000Z',
      saveDownload: async (filename, bytes) => {
        savedCalls.push({ filename, bytes });
        if (saveMode === 'cancel') throw new Error('Save cancelled');
        if (saveMode === 'fail') throw new Error('disk full');
        return `/tmp/${filename}`;
      },
      getExportState: () => ({
        ...DEFAULT_PERSISTED_STATE,
        activeSlug: 'legallas',
        wizardUrlsBySlug: { legallas: 'https://legallas.coloradostartups.workers.dev/mcp' },
        consentedProviders: ['anthropic'],
      }),
      onApplyImportedState: async (state) => {
        appliedStates.push(state);
        return {
          appliedQuestCount: Object.keys(state.questProgress.completed).filter((id) => id !== 'fake-q1').length,
        };
      },
    });

    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(savedCalls.length, 1);
    assert.equal(savedCalls[0]!.filename, 'colympus-workspace-2026-12-30T15-00-00Z.json');
    const roundTripped = parsePortableWorkspace(new TextDecoder().decode(savedCalls[0]!.bytes));
    assert.deepEqual(roundTripped.state.consentedProviders, []);
    assert.equal(statusEl.hidden, false);
    assert.equal(statusEl.dataset.state, 'valid');
    assert.ok(statusEl.textContent.includes('API keys and cloud consent excluded'));
    assert.equal(exportBtn.disabled, false);

    saveMode = 'cancel';
    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(statusEl.dataset.state, 'info');
    assert.ok(statusEl.textContent.includes('cancelled'));

    saveMode = 'fail';
    exportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(statusEl.dataset.state, 'error');
    assert.ok(statusEl.textContent.includes('disk full'));

    // 2. Import success (including stripping injected consent and skipping invalid URL).
    importBtn.dispatch('click');
    assert.equal(importInput.clicked, true);
    const validImportJson = JSON.stringify({
      format: PORTABLE_WORKSPACE_FORMAT,
      schemaVersion: PORTABLE_WORKSPACE_SCHEMA_VERSION,
      exportedAt: '2026-12-30T14:00:00Z',
      workspace: {
        schemaVersion: 1,
        activeSlug: 'legallas',
        wizardUrlsBySlug: {
          legallas: 'https://legallas.coloradostartups.workers.dev/mcp',
          bad: 'http://insecure.local/mcp',
        },
        deskProvider: 'openai',
        customModelsByProvider: { openai: 'gpt-5-custom' },
        consentedProviders: ['openai'],
        questProgress: {
          completed: {
            'knowstor-q1': {
              completedAt: '2026-12-30T10:00:00Z',
              evidence: 'live-desk:knowstor:ollama_local:llama3.2',
            },
            'fake-q1': {
              completedAt: '2026-12-30T10:01:00Z',
              evidence: 'live-desk:fake:ollama_local:llama3.2',
            },
          },
        },
      },
    });
    importInput.value = 'backup.json';
    importInput.files = [{ size: validImportJson.length, text: async () => validImportJson }];
    importInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(appliedStates.length, 1);
    assert.deepEqual(appliedStates[0]!.consentedProviders, []);
    assert.equal(statusEl.dataset.state, 'valid');
    assert.ok(statusEl.textContent.includes('1 MCP URL'));
    assert.ok(statusEl.textContent.includes('1 custom model'));
    assert.ok(statusEl.textContent.includes('1 quest'));
    assert.ok(statusEl.textContent.includes('skipped 1 invalid URL'));
    assert.ok(statusEl.textContent.includes('skipped 1 unverified quest'));
    assert.ok(statusEl.textContent.includes('stripped 1 consent flag'));
    assert.equal(importInput.value, '');

    // 3. Import error cases: malformed JSON, wrong format, oversized file (without calling text()).
    importInput.files = [{ size: 10, text: async () => '{bad' }];
    importInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(appliedStates.length, 1);
    assert.equal(statusEl.dataset.state, 'error');
    assert.ok(statusEl.textContent.includes('Invalid JSON'));

    let textCalledOnOversized = false;
    importInput.files = [
      {
        size: MAX_STATE_BYTES + 1,
        text: async () => {
          textCalledOnOversized = true;
          return '{}';
        },
      },
    ];
    importInput.dispatch('change');
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(textCalledOnOversized, false);
    assert.equal(appliedStates.length, 1);
    assert.equal(statusEl.dataset.state, 'error');
    assert.ok(statusEl.textContent.includes('maximum size'));

    // 4. Browser Blob fallback when saveDownload is null.
    const blobDom = createFakeDom(['exportConfigBtn', 'workspaceConfigStatus']);
    const prevCreatedLen = blobDom.created.length;
    const blobExportBtn = blobDom.byId.get('exportConfigBtn')!;
    const blobStatusEl = blobDom.byId.get('workspaceConfigStatus')!;
    let createdBlobUrl = '';
    let revokedBlobUrl = '';
    Object.defineProperty(globalThis, 'document', { value: blobDom.doc, configurable: true });
    URL.createObjectURL = () => {
      createdBlobUrl = 'blob:colympus-test';
      return createdBlobUrl;
    };
    URL.revokeObjectURL = (u: string) => {
      revokedBlobUrl = u;
    };
    bindWorkspaceConfigControls({
      exportBtn: blobExportBtn as unknown as HTMLButtonElement,
      importBtn: null,
      importInput: null,
      statusEl: blobStatusEl as unknown as HTMLElement,
      saveDownload: null,
      nowIso: () => '2026-12-30T16:00:00Z',
      getExportState: () => DEFAULT_PERSISTED_STATE,
      onApplyImportedState: () => {},
    });
    blobExportBtn.dispatch('click');
    await new Promise((r) => setTimeout(r, 15));
    const anchor = blobDom.created.slice(prevCreatedLen).find((el) => el.tagName === 'A');
    assert.ok(anchor);
    assert.equal(anchor.getAttribute('href'), 'blob:colympus-test');
    assert.equal(anchor.getAttribute('download'), 'colympus-workspace-2026-12-30T16-00-00Z.json');
    assert.equal(anchor.clicked, true);
    assert.equal(revokedBlobUrl, 'blob:colympus-test');
    assert.equal(blobStatusEl.dataset.state, 'valid');
    assert.ok(blobStatusEl.textContent.includes('Downloaded non-secret workspace config'));

    // 5. desk.applyPersistedState and questController.replaceCompleted rehydrate live state without consent/keys.
    Object.defineProperty(globalThis, 'document', { value: dom.doc, configurable: true });
    const keyInput = dom.byId.get('byokKeyInput')!;
    const consentCheck = dom.byId.get('cloudConsentCheck')!;
    const providerSelect = dom.byId.get('deskProviderSelect')!;
    const modelInput = dom.byId.get('deskModelInput')!;
    const promptInput = dom.byId.get('deskPromptInput')!;
    keyInput.value = 'typed-unsaved-key';

    const desk = initDesk({
      ipc: null,
      initialCharacter: CHARACTERS[0],
      initialUnlocked: true,
      initialState: {
        provider: 'anthropic',
        consentedProviders: ['anthropic'],
      },
    });
    assert.equal(consentCheck.checked, true);
    desk.applyPersistedState({
      provider: 'openai',
      customModelsByProvider: { openai: 'gpt-5-imported' },
      consentedProviders: [],
      draftsBySlug: { [CHARACTERS[0].slug]: 'Imported draft' },
    });
    assert.equal(providerSelect.value, 'openai');
    assert.equal(modelInput.value, 'gpt-5-imported');
    assert.equal(consentCheck.checked, false);
    assert.equal(promptInput.value, 'Imported draft');
    assert.equal(keyInput.value, 'typed-unsaved-key');

    const quests = createColympusQuestController({ manifest: ROSTER_MANIFEST });
    quests.setDemoMode(true);
    const replaced = quests.replaceCompleted({
      'knowstor-q1': {
        completedAt: '2026-12-30T10:00:00Z',
        evidence: 'live-desk:knowstor:ollama_local:llama3.2',
      },
      'assistwen-q1': {
        completedAt: '2026-12-30T10:01:00Z',
        evidence: 'sample:forged',
      },
    });
    assert.equal(replaced.completedCount, 1);
    assert.equal(replaced.earnedXp, 115);
    const demoAttempt = quests.recordLiveDeskTurn({
      characterSlug: 'assistwen',
      provider: 'ollama_local',
      model: 'llama3.2',
      isUnlocked: true,
      hasLiveIpc: true,
      reply: 'Should not award while demoMode is true',
    });
    assert.equal(demoAttempt.awarded, false);

    // normalizeMcpEndpoint blocks private/metadata HTTPS hosts while preserving Tier 0 loopback.
    const { normalizeMcpEndpoint, sanitizeAiClientConfirmations } = await import('../ui/src-ts/ai-client-wiring.ts');
    assert.equal(normalizeMcpEndpoint('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
    assert.throws(() => normalizeMcpEndpoint('https://169.254.169.254/latest/meta-data'));
    assert.throws(() => normalizeMcpEndpoint('https://127.0.0.1/mcp'));
    const cleanedConfs = sanitizeAiClientConfirmations({
      legallas: {
        hermes: {
          clientId: 'hermes',
          confirmedEndpoint: 'https://169.254.169.254/mcp',
          confirmedAt: '2026-12-30T10:00:00Z',
          mode: 'auto_file',
        },
      },
    });
    assert.deepEqual(cleanedConfs, {});
  } finally {
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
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

test('mergeImportedWorkspaceWithLocalConfirmations rejects near-limit overflow atomically and preserves drafts + matching confirmations within budget', async () => {
  const {
    createColympusStateStore,
    DEFAULT_PERSISTED_STATE,
    MAX_STATE_BYTES,
    mergeImportedWorkspaceWithLocalConfirmations,
  } = await import('../ui/src-ts/state.ts');
  const { createColympusQuestController } = await import('../ui/src-ts/quests.ts');

  const legallasUrl = 'https://legallas.coloradostartups.workers.dev/mcp';
  const localConfs = {
    legallas: {
      hermes: {
        clientId: 'hermes',
        confirmedEndpoint: legallasUrl,
        confirmedAt: '2026-12-30T10:00:00Z',
        mode: 'auto_file' as const,
      },
      goose: {
        clientId: 'goose',
        confirmedEndpoint: legallasUrl,
        confirmedAt: '2026-12-30T10:01:00Z',
        mode: 'auto_file' as const,
      },
    },
    linken: {
      hermes: {
        clientId: 'hermes',
        confirmedEndpoint: 'https://linken.coloradostartups.workers.dev/mcp',
        confirmedAt: '2026-12-30T10:02:00Z',
        mode: 'auto_file' as const,
      },
    },
    assistwen: {
      hermes: {
        clientId: 'hermes',
        confirmedEndpoint: 'https://assistwen.coloradostartups.workers.dev/mcp',
        confirmedAt: '2026-12-30T10:03:00Z',
        mode: 'auto_file' as const,
      },
    },
  };

  const questCtrl = createColympusQuestController({ manifest: ROSTER_MANIFEST });
  const verifiedQuestProgress = questCtrl.filterCompleted({
    'knowstor-q1': {
      completedAt: '2026-12-30T10:00:00Z',
      evidence: 'live-desk:knowstor:ollama_local:llama3.2',
    },
    'fake-q1': {
      completedAt: '2026-12-30T10:01:00Z',
      evidence: 'live-desk:fake:ollama_local:llama3.2',
    },
  });
  assert.deepEqual(Object.keys(verifiedQuestProgress.completed), ['knowstor-q1']);

  const baseState = {
    ...DEFAULT_PERSISTED_STATE,
    activeSlug: 'legallas',
    wizardUrlsBySlug: {
      legallas: legallasUrl,
      linken: 'https://different-linken.coloradostartups.workers.dev/mcp',
    },
    deskDraftsBySlug: { legallas: 'Short draft' },
    questProgress: verifiedQuestProgress,
  };
  const emptyOverhead = Buffer.byteLength(JSON.stringify({ ...baseState, deskDraftsBySlug: { legallas: '' } }), 'utf8');
  const nearLimitDraft = 'x'.repeat(MAX_STATE_BYTES - emptyOverhead - 80);
  const nearLimitState = {
    ...baseState,
    deskDraftsBySlug: { legallas: nearLimitDraft },
  };
  assert.ok(Buffer.byteLength(JSON.stringify(nearLimitState), 'utf8') <= MAX_STATE_BYTES);

  // Near-limit backup + matching local confirmations exceeding MAX_STATE_BYTES must throw RangeError before mutation.
  assert.throws(
    () =>
      mergeImportedWorkspaceWithLocalConfirmations({
        imported: nearLimitState,
        resolvedActiveSlug: 'legallas',
        localConfirmations: localConfs,
        validSlugs: CHARACTERS.map((c) => c.slug),
        verifiedQuestProgress,
      }),
    RangeError,
  );

  // Within-budget merge retains only matching legallas confirmations, drops changed/removed slugs, and persists drafts intact.
  const withinBudget = {
    ...baseState,
    deskDraftsBySlug: { legallas: 'Keep intact after restart' },
  };
  const merged = mergeImportedWorkspaceWithLocalConfirmations({
    imported: withinBudget,
    resolvedActiveSlug: 'legallas',
    localConfirmations: localConfs,
    validSlugs: CHARACTERS.map((c) => c.slug),
    verifiedQuestProgress,
  });
  assert.deepEqual(Object.keys(merged.localConfirmations), ['legallas']);
  assert.deepEqual(Object.keys(merged.localConfirmations.legallas ?? {}).sort(), ['goose', 'hermes']);

  let storedJson: string | null = null;
  const store = createColympusStateStore(
    {
      stateLoad: async () => storedJson,
      stateSave: async (raw: string) => {
        storedJson = raw;
      },
    } as unknown as Parameters<typeof createColympusStateStore>[0],
    5,
  );
  await store.load();
  store.scheduleSave(merged.state);
  await store.flush();
  const reloaded = await store.load();
  assert.equal(reloaded.deskDraftsBySlug.legallas, 'Keep intact after restart');
  assert.deepEqual(Object.keys(reloaded.aiClientConfirmations), ['legallas']);
  assert.deepEqual(Object.keys(reloaded.questProgress.completed), ['knowstor-q1']);
});
