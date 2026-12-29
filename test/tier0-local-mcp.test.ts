// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_LOCAL_LOOPBACK_PORT,
  defaultLocalDbPath,
  wireClientConfig,
} from '../cli/colympus-connect.ts';
import { CHARACTERS } from '../roster/index.ts';
import { startColympusLocalMcp } from '../runtime/local-mcp.ts';
import {
  buildLocalTier0Recipes,
  buildValidatedRecipes,
  renderWizardForCharacter,
  validateLocalLoopbackUrl,
} from '../ui/src-ts/wizard.ts';

function makeMiniDom(ids: string[]) {
  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    value = '';
    type = '';
    placeholder = '';
    title = '';
    disabled = false;
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    children: MiniEl[] = [];
    listeners = new Map<string, Array<() => void>>();

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }
    appendChild(child: MiniEl) {
      this.children.push(child);
      return child;
    }
    replaceChildren(...items: MiniEl[]) {
      this.children = [...items];
    }
    setAttribute(k: string, v: string) {
      this.attrs[k] = v;
    }
    addEventListener(type: string, fn: () => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    querySelector() {
      return null;
    }
  }

  const byId = new Map<string, MiniEl>();
  for (const id of ids) {
    const el = new MiniEl('div');
    el.id = id;
    byId.set(id, el);
  }
  const prevDoc = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    getElementById: (id: string) => byId.get(id) ?? null,
    createElement: (tag: string) => new MiniEl(tag),
    querySelector: () => null,
  };
  return {
    byId,
    restore() {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
    },
  };
}

test('fresh Linux OSS user connects Hermes to local Tier 0 Hero Agent MCP with 0 cloud credentials and persists SQLite state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colympus-tier0-'));
  const dbPath = path.join(dir, 'legallas.sqlite');
  const hermesCfg = path.join(dir, 'hermes.yaml');

  try {
    // Locked character guard remains fail-closed.
    await assert.rejects(
      () => startColympusLocalMcp({
        characterSlug: 'legallas',
        unlockedSlugs: ['assistwen'],
        dbPath,
      }),
      /locked in Sample Mode/,
    );

    // 1. Start Tier 0 loopback MCP with zero GitHub or Cloudflare credentials.
    const srv1 = await startColympusLocalMcp({
      characterSlug: 'legallas',
      transport: 'loopback',
      port: 0,
      dbPath,
    });
    try {
      assert.equal(srv1.host, '127.0.0.1');
      assert.ok(srv1.url && srv1.url.startsWith('http://127.0.0.1:'));

      // Wire Hermes config with strict 127.0.0.1 loopback URL, mode 0600, no auth: oauth.
      const wired = wireClientConfig({
        clientId: 'hermes',
        characterSlug: 'legallas',
        localUrl: srv1.url,
        filePath: hermesCfg,
      });
      assert.equal(wired.changed, true);
      assert.equal(fs.statSync(hermesCfg).mode & 0o777, 0o600);
      const yaml = fs.readFileSync(hermesCfg, 'utf8');
      assert.ok(yaml.includes(srv1.url));
      assert.equal(yaml.includes('auth: oauth'), false);

      // Call hero_profile and desk_note_save.
      const profileRes = await fetch(srv1.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'hero_profile', arguments: {} },
        }),
      });
      assert.equal(profileRes.status, 200);
      const profileJson = await profileRes.json();
      assert.equal(profileJson.result.structuredContent.slug, 'legallas');
      assert.equal(profileJson.result.structuredContent.tier, 'tier0_local');

      const saveRes = await fetch(srv1.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'desk_note_save', arguments: { body: 'Zero cloud accounts works' } },
        }),
      });
      assert.equal(saveRes.status, 200);
      assert.equal((await saveRes.json()).result.structuredContent.count, 1);

      const handoffRes = await fetch(srv1.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'handoff_record', arguments: { to: 'assistwen', summary: 'Send summary email' } },
        }),
      });
      assert.equal(handoffRes.status, 200);
      assert.equal((await handoffRes.json()).result.structuredContent.recorded, true);
    } finally {
      await srv1.close();
    }

    // 2. Restart on same SQLite DB and verify persistence.
    const srv2 = await startColympusLocalMcp({
      characterSlug: 'legallas',
      transport: 'loopback',
      port: 0,
      dbPath,
    });
    try {
      const listRes = await fetch(srv2.url!, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'desk_note_list', arguments: {} },
        }),
      });
      assert.equal(listRes.status, 200);
      const notes = (await listRes.json()).result.structuredContent.notes;
      assert.equal(notes.length, 1);
      assert.equal(notes[0].body, 'Zero cloud accounts works');
    } finally {
      await srv2.close();
    }

    // Stdio config wiring uses colympus-connect --serve-local.
    const stdioCfg = path.join(dir, 'hermes-stdio.yaml');
    wireClientConfig({
      clientId: 'hermes',
      characterSlug: 'legallas',
      localStdio: true,
      filePath: stdioCfg,
    });
    assert.equal(fs.statSync(stdioCfg).mode & 0o777, 0o600);
    const stdioYaml = fs.readFileSync(stdioCfg, 'utf8');
    assert.ok(stdioYaml.includes('command: "colympus-connect"'));
    assert.ok(stdioYaml.includes('- "--serve-local"'));
    assert.equal(stdioYaml.includes('auth: oauth'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wizard renders Tier 0 -> Tier 1 -> Tier 2 in order while preserving Tier 1 HTTPS and BYOK guards', () => {
  const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
  const magelin = CHARACTERS.find((c) => c.slug === 'magelin')!;

  assert.equal(validateLocalLoopbackUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
  for (const bad of ['http://0.0.0.0:8787/mcp', 'http://localhost:8787/mcp', 'https://127.0.0.1:8787/mcp']) {
    assert.throws(() => validateLocalLoopbackUrl(bad), TypeError);
  }

  // Tier 1 remote builder must continue rejecting local HTTP URLs.
  assert.throws(() => buildValidatedRecipes(legallas, 'http://127.0.0.1:8787/mcp', 'hermes'), TypeError);

  const localRecipes = buildLocalTier0Recipes(legallas);
  assert.equal(DEFAULT_LOCAL_LOOPBACK_PORT, 8787);
  assert.equal(
    localRecipes.loopbackCommand,
    'colympus-connect --serve-local --character legallas --port 8787',
  );
  assert.equal(
    defaultLocalDbPath('legallas', '/tmp/fake-home'),
    path.join('/tmp/fake-home', '.local', 'share', 'colympus', 'tier0', 'legallas.sqlite'),
  );
  assert.deepEqual(
    localRecipes.desktopHosts.map((h) => h.id),
    ['hermes', 'antigravity', 'claude', 'cursor'],
  );
  assert.equal(localRecipes.hermesYamlLoopback.includes('auth: oauth'), false);

  // Legacy Antigravity cleanup removes ~/.gemini/config/mcp_config.json when canonical path is absent.
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'colympus-legacy-agy-'));
  const prevHome = process.env.HOME;
  try {
    const legacyDir = path.join(tmpHome, '.gemini', 'config');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyPath = path.join(legacyDir, 'mcp_config.json');
    fs.writeFileSync(
      legacyPath,
      JSON.stringify({ mcpServers: { linken: { url: 'https://linken.coloradostartups.workers.dev/mcp' } } }, null, 2),
      'utf8',
    );
    process.env.HOME = tmpHome;
    const rmLegacy = wireClientConfig({ clientId: 'antigravity', characterSlug: 'linken', remove: true });
    assert.equal(rmLegacy.changed, true);
    assert.equal(rmLegacy.filePath, legacyPath);
    assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(legacyPath, 'utf8')).mcpServers, 'linken'), false);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  const dom = makeMiniDom([
    'wizardTierList',
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'featuredHostCard',
    'otherHostsList',
    'wizardConnectionBadge',
    'wizardProbeBtn',
    'wizardProbeStatus',
  ]);
  try {
    renderWizardForCharacter(legallas, 'hermes');
    const hallCards = dom.byId.get('wizardTierList')!.children;
    assert.deepEqual(
      hallCards.map((c) => c.dataset.tier),
      ['tier0_local', 'tier1_cloudflare', 'tier2_zerogpu'],
    );
    assert.ok(hallCards[0].children[0].children[0].textContent.includes('Tier 0'));
    assert.ok(hallCards[1].children[0].children[0].textContent.includes('Tier 1'));
    assert.ok(hallCards[2].children[0].children[0].textContent.includes('Tier 2'));
    assert.equal(hallCards[2].children[0].children[1].textContent, 'Creative Only');

    renderWizardForCharacter(magelin, 'hermes');
    const creativeCards = dom.byId.get('wizardTierList')!.children;
    assert.equal(creativeCards[2].children[0].children[1].textContent, 'Creative Studio Terrace');
  } finally {
    dom.restore();
  }

  // Ensure Apple 5.1.2(i) BYOK consent markup remains intact in index.html.
  const indexHtml = fs.readFileSync(
    new URL('../ui/index.html', import.meta.url),
    'utf8',
  );
  assert.ok(indexHtml.includes('id="byokConsentBox"'));
  assert.ok(indexHtml.includes('id="cloudConsentCheck"'));
  assert.ok(indexHtml.includes('127.0.0.1:11434'));
  assert.equal(/'unsafe-inline'|'unsafe-eval'/.test(indexHtml), false);
});
