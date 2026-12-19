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

test('Brand v5.5.0 lock and sunlit Mount Olympus light-only theme enforce Decisions 68 & 69', () => {
  const brandLock = JSON.parse(readFileSync(join(ROOT, 'brand.lock.json'), 'utf8'));
  assert.equal(brandLock.repo, 'Colorado-Startups/brand');
  assert.equal(brandLock.tag, 'v5.5.0');
  assert.equal(brandLock.commit, '79b904808aa1d5484f7896b5ffa8f30d3ff45c8c');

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

test('buildBrowserTeammatePack emits valid deterministic ZIP with A2A card and blocks unsafe URLs', async () => {
  const { buildBrowserTeammatePack } = await import('../ui/src-ts/teammate-pack.ts');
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
