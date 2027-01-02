// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CharacterKitIpc } from '@colorado-startups/character-kit/app';
import {
  listSupportedAiClients,
  wireAllDetectedClients,
  wireClientConfig,
} from '../cli/colympus-connect.ts';
import { CHARACTERS } from '../roster/index.ts';
import {
  TARGET_FILE as GENERATED_AI_CLIENTS_FILE,
  renderRustAiClientTargets,
} from '../scripts/generate-ai-clients.ts';
import {
  AI_CLIENTS,
  confirmClientEndpoint,
  evaluateClientConfirmation,
  hasConfirmedClientForEndpoint,
  invalidateStaleConfirmationsForSlug,
  sanitizeAiClientConfirmations,
} from '../ui/src-ts/ai-client-wiring.ts';
import {
  containsUnredactedPii,
  detectCloudDriveProvider,
  isValidSyncTokenFormat,
  shouldSkipSyncEntry,
  validateSyncRoomKey,
  verifyPreservationLogChain,
  type PreservationLogRun,
} from '../ui/src-ts/legallas-folder-sync.ts';
import {
  createLegallasRoomWizardController,
  type LegallasWizardNativeBridge,
} from '../ui/src-ts/legallas-room-wizard.ts';
import { sanitizePersistedState } from '../ui/src-ts/state.ts';
import {
  renderWizardForCharacter,
  seedWizardConfirmations,
  seedWizardUrls,
  setWizardNativeActions,
} from '../ui/src-ts/wizard.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class FakeEl {
  tagName: string;
  id = '';
  className = '';
  type = '';
  textContent = '';
  value = '';
  placeholder = '';
  title = '';
  autocomplete = '';
  min = '';
  max = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeEl[] = [];
  listeners = new Map<string, Array<(ev?: unknown) => unknown>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  appendChild(child: FakeEl): FakeEl {
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeEl[]): void {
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

  find(predicate: (el: FakeEl) => boolean): FakeEl | null {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const hit = child.find(predicate);
      if (hit) return hit;
    }
    return null;
  }

  findAll(predicate: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }

  findById(id: string): FakeEl | null {
    return this.find((el) => el.id === id);
  }

  allText(): string {
    return [this.textContent, ...this.children.map((c) => c.allText())].join(' ');
  }
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15));
}

test('ai-application-connectors registry exposes 33 non-PRC AI apps with Hermes first', () => {
  assert.equal(AI_CLIENTS.length, 33);
  assert.equal(AI_CLIENTS[0]?.id, 'hermes');
  const listed = listSupportedAiClients({ homeDir: os.tmpdir() });
  assert.equal(listed.length, 33);
  const portalCount = listed.filter((c) => c.configFormat === 'portal').length;
  assert.equal(portalCount, 10);
});

test('CLI --client auto wires detected JSON/TOML/YAML configs at 0600 and enforces fresh confirmation on endpoint change', () => {
  const home = mkdtempSync(join(os.tmpdir(), 'colympus-aac-home-'));
  try {
    mkdirSync(join(home, '.hermes'), { recursive: true });
    mkdirSync(join(home, '.gemini', 'antigravity'), { recursive: true });
    mkdirSync(join(home, '.codex'), { recursive: true });
    mkdirSync(join(home, '.openclaw'), { recursive: true });
    writeFileSync(join(home, '.hermes', 'config.yaml'), 'model: llama3.2\n', 'utf8');
    writeFileSync(join(home, '.gemini', 'antigravity', 'mcp_config.json'), '{}\n', 'utf8');
    writeFileSync(join(home, '.codex', 'config.toml'), 'model = "gpt-5"\n', 'utf8');
    writeFileSync(join(home, '.openclaw', 'openclaw.json'), '{}\n', 'utf8');

    const urlA = 'https://legallas-a.acmelegal.workers.dev/mcp';
    const urlB = 'https://legallas-b.acmelegal.workers.dev/mcp';

    const first = wireAllDetectedClients({
      characterSlug: 'legallas',
      mcpUrl: urlA,
      homeDir: home,
    });
    const fileWired = first.filter((o) => o.mode === 'auto_file');
    assert.ok(fileWired.length >= 3);
    assert.ok(fileWired.every((o) => o.changed));

    for (const outcome of fileWired) {
      assert.ok(outcome.filePath);
      assert.equal(statSync(outcome.filePath).mode & 0o777, 0o600);
    }

    // Re-wiring to a DIFFERENT endpoint WITHOUT confirmation must throw and preserve original file.
    const agPath = join(home, '.gemini', 'antigravity', 'mcp_config.json');
    const before = readFileSync(agPath, 'utf8');
    assert.throws(() =>
      wireClientConfig({
        clientId: 'antigravity',
        characterSlug: 'legallas',
        mcpUrl: urlB,
        filePath: agPath,
        requireEndpointChangeConfirmation: true,
        confirmEndpointChange: false,
      }),
    );
    assert.equal(readFileSync(agPath, 'utf8'), before);

    // Re-wiring WITH explicit fresh confirmation updates cleanly at 0600 with .bak backup.
    const confirmed = wireClientConfig({
      clientId: 'antigravity',
      characterSlug: 'legallas',
      mcpUrl: urlB,
      filePath: agPath,
      requireEndpointChangeConfirmation: true,
      confirmEndpointChange: true,
    });
    assert.equal(confirmed.changed, true);
    assert.ok(confirmed.backupPath);
    assert.equal(statSync(agPath).mode & 0o777, 0o600);
    const updatedAg = JSON.parse(readFileSync(agPath, 'utf8')) as {
      mcpServers: { legallas: { serverUrl: string } };
    };
    assert.equal(updatedAg.mcpServers.legallas.serverUrl, urlB);

    // OpenClaw nests under mcp.servers.<slug> and enforces fresh endpoint-change confirmation.
    const ocPath = join(home, '.openclaw', 'openclaw.json');
    const initialOc = JSON.parse(readFileSync(ocPath, 'utf8')) as {
      mcp: { servers: { legallas: { url: string; auth?: string } } };
    };
    assert.equal(initialOc.mcp.servers.legallas.url, urlA);
    assert.throws(() =>
      wireClientConfig({
        clientId: 'openclaw',
        characterSlug: 'legallas',
        mcpUrl: urlB,
        filePath: ocPath,
        requireEndpointChangeConfirmation: true,
        confirmEndpointChange: false,
      }),
    );
    const confirmedOc = wireClientConfig({
      clientId: 'openclaw',
      characterSlug: 'legallas',
      mcpUrl: urlB,
      filePath: ocPath,
      requireEndpointChangeConfirmation: true,
      confirmEndpointChange: true,
    });
    assert.equal(confirmedOc.changed, true);
    const updatedOc = JSON.parse(readFileSync(ocPath, 'utf8')) as {
      mcp: { servers: { legallas: { url: string } } };
    };
    assert.equal(updatedOc.mcp.servers.legallas.url, urlB);

    // Malformed JSON/JSONC fails closed instead of silently bypassing endpoint-change confirmation.
    const badJsonPath = join(home, 'broken.json');
    writeFileSync(badJsonPath, '{ not valid json', 'utf8');
    assert.throws(() =>
      wireClientConfig({
        clientId: 'antigravity',
        characterSlug: 'legallas',
        mcpUrl: urlB,
        filePath: badJsonPath,
        requireEndpointChangeConfirmation: true,
        confirmEndpointChange: false,
      }),
    );

    // Commented Zed JSONC config triggers endpoint-change guard cleanly.
    const zedPath = join(home, 'zed-settings.json');
    writeFileSync(
      zedPath,
      `{\n  // Default Zed comment\n  "context_servers": {\n    "legallas": { "source": "custom", "url": "${urlA}", },\n  },\n}\n`,
      'utf8',
    );
    assert.throws(() =>
      wireClientConfig({
        clientId: 'zed',
        characterSlug: 'legallas',
        mcpUrl: urlB,
        filePath: zedPath,
        requireEndpointChangeConfirmation: true,
        confirmEndpointChange: false,
      }),
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('manual AI handoff requires fresh confirmation immediately when endpoint URL changes', async () => {
  const urlA = 'https://legallas-room-a.acmelegal.workers.dev/mcp';
  const urlB = 'https://legallas-room-b.acmelegal.workers.dev/mcp';

  let state = confirmClientEndpoint({}, 'legallas', 'boodlebox', urlA, 'manual_handoff', '2026-12-29T00:00:00Z');
  assert.equal(evaluateClientConfirmation(state.legallas?.boodlebox, urlA).status, 'confirmed');
  assert.equal(hasConfirmedClientForEndpoint(state, 'legallas', urlA), true);

  const staleEval = evaluateClientConfirmation(state.legallas?.boodlebox, urlB);
  assert.equal(staleEval.status, 'stale_endpoint_changed');
  assert.equal(staleEval.requiresFreshConfirmation, true);
  assert.equal(hasConfirmedClientForEndpoint(state, 'legallas', urlB), false);

  state = invalidateStaleConfirmationsForSlug(state, 'legallas', urlB);
  assert.equal(state.legallas, undefined);

  // Sanitizer strips unknown clients, invalid URLs, and secret keys.
  const sanitized = sanitizeAiClientConfirmations({
    legallas: {
      boodlebox: {
        clientId: 'boodlebox',
        confirmedEndpoint: urlB,
        confirmedAt: '2026-12-29T01:00:00Z',
        mode: 'manual_handoff',
      },
      unknown: {
        clientId: 'unknown',
        confirmedEndpoint: urlB,
        confirmedAt: '2026-12-29T01:00:00Z',
        mode: 'manual_handoff',
      },
      hermes: {
        clientId: 'hermes',
        confirmedEndpoint: 'https://bad.deepseek.com/mcp',
        confirmedAt: '2026-12-29T01:00:00Z',
        mode: 'auto_file',
      },
    },
    notARealSlug: {},
  });
  assert.deepEqual(Object.keys(sanitized), ['legallas']);
  assert.deepEqual(Object.keys(sanitized.legallas ?? {}), ['boodlebox']);

  // Verify live DOM wizard invalidates manual confirmation when endpoint input changes.
  const ids = [
    'wizardMcpUrlInput',
    'wizardUrlStatus',
    'featuredHostCard',
    'otherHostsList',
  ];
  const byId = new Map<string, FakeEl>();
  for (const id of ids) {
    const el = new FakeEl('div');
    el.id = id;
    byId.set(id, el);
  }
  const summaryEl = new FakeEl('summary');
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById: (id: string) => byId.get(id) ?? null,
      createElement: (tag: string) => new FakeEl(tag),
      querySelector: (sel: string) => (sel === '#otherHostsDrawer summary' ? summaryEl : null),
    },
    configurable: true,
  });

  const confirmEvents: Array<{ hasConfirmed: boolean }> = [];
  try {
    seedWizardUrls({ legallas: urlA });
    seedWizardConfirmations({});
    setWizardNativeActions({
      onConfirmationsChange: (_c, _slug, hasConfirmed) => {
        confirmEvents.push({ hasConfirmed });
      },
    });
    const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
    renderWizardForCharacter(legallas, 'hermes');

    const boodleConfirmBtn = byId
      .get('otherHostsList')!
      .find((el) => el.dataset.confirmClient === 'boodlebox')!;
    assert.equal(boodleConfirmBtn.disabled, false);
    assert.equal(boodleConfirmBtn.textContent, 'Confirm Manual Handoff');
    boodleConfirmBtn.dispatch('click');
    assert.equal(confirmEvents.at(-1)?.hasConfirmed, true);

    const boodleConfirmedBtn = byId
      .get('otherHostsList')!
      .find((el) => el.dataset.confirmClient === 'boodlebox')!;
    assert.equal(boodleConfirmedBtn.disabled, true);
    assert.equal(boodleConfirmedBtn.textContent, 'Confirmed');

    // Change endpoint URL -> confirmation must invalidate immediately and re-enable button.
    const urlInput = byId.get('wizardMcpUrlInput')!;
    urlInput.value = urlB;
    urlInput.dispatch('input');
    assert.equal(confirmEvents.at(-1)?.hasConfirmed, false);

    const boodleAfterChange = byId
      .get('otherHostsList')!
      .find((el) => el.dataset.confirmClient === 'boodlebox')!;
    assert.equal(boodleAfterChange.disabled, false);
    assert.equal(boodleAfterChange.textContent, 'Confirm Manual Handoff');
  } finally {
    seedWizardUrls({});
    seedWizardConfirmations({});
    setWizardNativeActions({});
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('folder sync detects iCloud/OneDrive/Google Drive, validates scoped tokens, screens PII, and verifies preservation log chain', () => {
  assert.equal(
    detectCloudDriveProvider('/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Room'),
    'icloud',
  );
  assert.equal(detectCloudDriveProvider('C:\\Users\\a\\OneDrive - Acme\\Room'), 'onedrive');
  assert.equal(
    detectCloudDriveProvider('/Users/a/Library/CloudStorage/GoogleDrive-a@acme.org/My Drive/Room'),
    'google_drive',
  );
  assert.equal(detectCloudDriveProvider('/home/a/Documents/Room'), 'local');

  assert.equal(validateSyncRoomKey('Acme-Room_01'), 'acme-room_01');
  assert.throws(() => validateSyncRoomKey('__character_kit_cf_token'));
  assert.equal(isValidSyncTokenFormat('lgsync_abcdefghijklmnopqrstuvwxyz012345'), true);
  assert.equal(isValidSyncTokenFormat('bad_token'), false);

  assert.equal(shouldSkipSyncEntry('draft.pdf.icloud'), true);
  assert.equal(shouldSkipSyncEntry('~$budget.xlsx'), true);
  assert.equal(shouldSkipSyncEntry('NDA.pdf'), false);
  assert.equal(containsUnredactedPii('SSN 123-45-6789'), true);
  assert.equal(containsUnredactedPii('Clean board minutes.'), false);

  const hashA = createHash('sha256').update('run-1').digest('hex');
  const hashB = createHash('sha256').update('run-2').digest('hex');
  const fileHash = createHash('sha256').update('nda').digest('hex');
  const runs: PreservationLogRun[] = [
    {
      schema: 'colorado-startups.legallas-preservation-log/v1',
      runId: 'r1',
      timestampUtc: '2026-12-29T10:00:00Z',
      dateUtc: '2026-12-29',
      dryRun: true,
      roomOrigin: 'https://room.acmelegal.org',
      roomKey: 'acme-room',
      cloudProvider: 'icloud',
      rootFolder: '/tmp/room',
      summary: {
        scanned: 1,
        uploaded: 0,
        skippedUnchanged: 0,
        skippedPlaceholder: 0,
        skippedTooLarge: 0,
        blockedPii: 0,
        originalsVerifiedUnchanged: 1,
        allOriginalsSha256Unchanged: true,
      },
      entries: [
        {
          relPath: 'NDA.md',
          sizeBytes: 12,
          sha256Before: fileHash,
          sha256After: fileHash,
          originalUnchanged: true,
          action: 'dry_run_ready',
        },
      ],
      prevEntrySha256: null,
      entrySha256: hashA,
    },
    {
      schema: 'colorado-startups.legallas-preservation-log/v1',
      runId: 'r2',
      timestampUtc: '2026-12-29T11:00:00Z',
      dateUtc: '2026-12-29',
      dryRun: false,
      roomOrigin: 'https://room.acmelegal.org',
      roomKey: 'acme-room',
      cloudProvider: 'icloud',
      rootFolder: '/tmp/room',
      summary: {
        scanned: 1,
        uploaded: 1,
        skippedUnchanged: 0,
        skippedPlaceholder: 0,
        skippedTooLarge: 0,
        blockedPii: 0,
        originalsVerifiedUnchanged: 1,
        allOriginalsSha256Unchanged: true,
      },
      entries: [
        {
          relPath: 'NDA.md',
          sizeBytes: 12,
          sha256Before: fileHash,
          sha256After: fileHash,
          originalUnchanged: true,
          action: 'uploaded',
        },
      ],
      prevEntrySha256: hashA,
      entrySha256: hashB,
    },
  ];
  const okChain = verifyPreservationLogChain(runs);
  assert.equal(okChain.chainValid, true);
  assert.equal(okChain.allOriginalsUnchanged, true);
  assert.equal(okChain.totalFilesVerified, 2);

  // Tampered original SHA-256 must fail verification immediately.
  const tampered: PreservationLogRun[] = [
    {
      ...runs[0]!,
      entries: [{ ...runs[0]!.entries[0]!, sha256After: '0'.repeat(64) }],
    },
  ];
  assert.equal(verifyPreservationLogChain(tampered).allOriginalsUnchanged, false);
});

test('Legallas wizard Step 4 & Step 7 persist PQ login and scoped sync credentials across restart with zero token leakage', async () => {
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    value: { createElement: (tag: string) => new FakeEl(tag) },
    configurable: true,
  });

  const savedTokens = new Map<string, string>();
  let configuredOrigin = 'https://room.acmelegal.org';
  const events: string[] = [];

  const mockIpc = {
    secretHas: async () => false,
    pqAuthSessionStatus: async () => ({
      authenticated: true,
      member_id: 'owner-1',
      display_name: 'Founder',
      email_verified: true,
      expires_at: null,
    }),
    pqPasskeyAvailable: async () => true,
    pqPasskeyAuthenticate: async () => {
      events.push('pqPasskeyAuthenticate');
      return {
        id: 'pk-1',
        type: 'public-key' as const,
        response: {
          clientDataJSON: 'e30',
          authenticatorData: 'e30',
          signature: 'sig',
        },
      };
    },
    pqAuthFetchAuthenticated: async (req: { url: string }) => {
      events.push(`pqFetch:${new URL(req.url).pathname}`);
      if (req.url.endsWith('/api/auth/passkey/login/options')) {
        return { status: 200, headers: {}, body: JSON.stringify({ challenge: 'c1', rpId: 'room.acmelegal.org' }) };
      }
      return { status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
    },
  } as unknown as CharacterKitIpc;

  const nativeBridge: LegallasWizardNativeBridge = {
    configurePqRoom: async (params) => {
      configuredOrigin = params.roomOrigin;
      return {
        configured: true,
        runtimeActive: true,
        profile: {
          roomOrigin: configuredOrigin,
          issuer: configuredOrigin,
          passkeyRpId: 'room.acmelegal.org',
          jwksConfigured: true,
        },
        session: { authenticated: true, member_id: 'owner-1', display_name: 'Founder' },
        passkeyAvailable: true,
      };
    },
    getPqRoomStatus: async () => ({
      configured: true,
      runtimeActive: true,
      profile: {
        roomOrigin: configuredOrigin,
        issuer: configuredOrigin,
        passkeyRpId: 'room.acmelegal.org',
        jwksConfigured: true,
      },
      session: { authenticated: true, member_id: 'owner-1', display_name: 'Founder' },
      passkeyAvailable: true,
    }),
    pickSyncFolder: async () => ({
      path: '/Users/founder/Library/Mobile Documents/com~apple~CloudDocs/AcmeRoom',
      cloudProvider: 'icloud',
    }),
    configureSync: async (params) => ({
      configured: true,
      config: {
        schema: 'colorado-startups.colympus-folder-sync/v1',
        roomKey: params.roomKey,
        roomOrigin: params.roomOrigin,
        rootFolder: params.rootFolder,
        cloudProvider: params.cloudProvider ?? 'icloud',
        tokenFingerprintPrefix: savedTokens.has(params.roomKey) ? 'abcd1234' : null,
        updatedAt: '2026-12-29T12:00:00Z',
      },
      tokenReady: savedTokens.has(params.roomKey),
      latestLog: null,
    }),
    setSyncToken: async ({ roomKey, token }) => {
      savedTokens.set(roomKey, token);
      return { saved: true, roomKey, tokenFingerprintPrefix: 'abcd1234' };
    },
    migrateSyncToken: async ({ fromRoomKey, toRoomKey }) => {
      const tok = savedTokens.get(fromRoomKey);
      if (!tok) return { migrated: false };
      savedTokens.set(toRoomKey, tok);
      return { migrated: true };
    },
    getSyncStatus: async () => ({
      configured: true,
      config: {
        schema: 'colorado-startups.colympus-folder-sync/v1',
        roomKey: 'legallas-room',
        roomOrigin: configuredOrigin,
        rootFolder: '/Users/founder/Library/Mobile Documents/com~apple~CloudDocs/AcmeRoom',
        cloudProvider: 'icloud',
        tokenFingerprintPrefix: savedTokens.has('legallas-room') ? 'abcd1234' : null,
        updatedAt: '2026-12-29T12:00:00Z',
      },
      tokenReady: savedTokens.has('legallas-room'),
      latestLog: null,
    }),
    runSync: async (dryRun) => ({
      logPath: '/app_data/preservation-logs/2026-12-29.jsonl',
      run: {
        schema: 'colorado-startups.legallas-preservation-log/v1',
        runId: 'run-1',
        timestampUtc: '2026-12-29T12:00:00Z',
        dateUtc: '2026-12-29',
        dryRun,
        roomOrigin: configuredOrigin,
        roomKey: 'legallas-room',
        cloudProvider: 'icloud',
        rootFolder: '/Users/founder/Library/Mobile Documents/com~apple~CloudDocs/AcmeRoom',
        summary: {
          scanned: 3,
          uploaded: dryRun ? 0 : 2,
          skippedUnchanged: 0,
          skippedPlaceholder: 1,
          skippedTooLarge: 0,
          blockedPii: 1,
          originalsVerifiedUnchanged: 3,
          allOriginalsSha256Unchanged: true,
        },
        entries: [],
        prevEntrySha256: null,
        entrySha256: 'a'.repeat(64),
      },
    }),
    listSyncLogs: async () => ({
      logs: [
        {
          path: '/app_data/preservation-logs/2026-12-29.jsonl',
          dateUtc: '2026-12-29',
          runCount: 1,
          chainValid: true,
          allOriginalsUnchanged: true,
          totalFilesVerified: 3,
          latestRunAt: '2026-12-29T12:00:00Z',
        },
      ],
    }),
  };

  try {
    const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
    const container1 = new FakeEl('section');
    const wizard1 = createLegallasRoomWizardController({
      container: container1 as unknown as HTMLElement,
      ipc: mockIpc,
      nativeBridge,
    });
    wizard1.render(legallas);
    await flush();

    // Hydrated persisted PQ session and buyer room origin immediately on mount.
    assert.equal(wizard1.getState().pqSessionAuthenticated, true);
    assert.equal(wizard1.getState().pqRoomOrigin, 'https://room.acmelegal.org');

    // Step 4: native hardware passkey sign-in works against buyer room.
    container1.find((el) => el.dataset.stepBtn === '3')!.dispatch('click');
    container1.findById('lwPasskeyLoginBtn')!.dispatch('click');
    await flush();
    assert.ok(events.includes('pqPasskeyAuthenticate'));
    assert.ok(events.includes('pqFetch:/api/auth/passkey/login/verify'));

    // Step 7: Folder Sync picks iCloud Drive, wipes sync token input synchronously, runs dry-run & live sync.
    container1.find((el) => el.dataset.stepBtn === '6')!.dispatch('click');
    container1.findById('lwSyncPickFolderBtn')!.dispatch('click');
    await flush();
    assert.equal(wizard1.getState().syncCloudProvider, 'icloud');

    const tokenInput = container1.findById('lwSyncTokenInput')!;
    tokenInput.value = 'lgsync_abcdefghijklmnopqrstuvwxyz012345';
    container1.findById('lwSyncSaveTokenBtn')!.dispatch('click');
    // Cleared synchronously before async IPC returns.
    assert.equal(tokenInput.value, '');
    await flush();
    assert.equal(wizard1.getState().syncTokenReady, true);

    container1.findById('lwSyncDryRunBtn')!.dispatch('click');
    await flush();
    assert.ok(container1.allText().includes('100% unchanged'));

    container1.findById('lwSyncRunNowBtn')!.dispatch('click');
    await flush();
    assert.ok(wizard1.getState().lastStatusMessage.includes('Synced 2 file(s)'));

    // Simulate app restart with a brand new controller instance: PQ login & sync token stay ready!
    const container2 = new FakeEl('section');
    const wizard2 = createLegallasRoomWizardController({
      container: container2 as unknown as HTMLElement,
      ipc: mockIpc,
      nativeBridge,
    });
    wizard2.render(legallas);
    await flush();
    assert.equal(wizard2.getState().pqSessionAuthenticated, true);
    assert.equal(wizard2.getState().syncTokenReady, true);
    assert.equal(wizard2.getState().syncLogs.length, 1);

    // Persisted Colympus state never contains raw sync tokens.
    const clean = sanitizePersistedState({
      schemaVersion: 1,
      activeSlug: 'legallas',
      syncToken: 'lgsync_should_drop',
    } as unknown as Parameters<typeof sanitizePersistedState>[0]);
    assert.equal('syncToken' in clean, false);
    assert.equal(Object.keys(clean).length, 11);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('desktop-linux Cargo.toml wires pq-auth-native and pq-auth-tauri v0.2.0 directly', () => {
  const cargoToml = readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'Cargo.toml'), 'utf8');
  assert.ok(cargoToml.includes('pq-auth-native = { git = "https://github.com/Colorado-Startups/post-quantum-encrypted-logins.git"'));
  assert.ok(cargoToml.includes('pq-auth-tauri = { git = "https://github.com/Colorado-Startups/post-quantum-encrypted-logins.git"'));
  assert.ok(cargoToml.includes('features = ["tauri-plugin", "os-keychain"]'));
  assert.ok(cargoToml.includes('sha2 = "0.11"'));

  const approveCap = readFileSync(
    join(ROOT, 'desktop-linux', 'src-tauri', 'capabilities', 'approve.json'),
    'utf8',
  );
  assert.equal(approveCap.includes('allow-legallas-'), false);
  assert.equal(approveCap.includes('allow-wire-ai-client-config'), false);
});

test('desktop-linux ai_clients_generated.rs matches @colorado-startups/ai-application-connectors registry', () => {
  const generated = readFileSync(GENERATED_AI_CLIENTS_FILE, 'utf8');
  assert.equal(generated, renderRustAiClientTargets());
  assert.ok(
    generated.startsWith(
      '// SPDX-License-Identifier: Apache-2.0\n// GENERATED FROM @colorado-startups/ai-application-connectors/registry/ai-clients.json',
    ),
  );
  assert.ok(generated.includes('DO NOT EDIT BY HAND'));

  const aiConnect = readFileSync(
    join(ROOT, 'desktop-linux', 'src-tauri', 'src', 'ai_connect.rs'),
    'utf8',
  );
  assert.ok(aiConnect.includes('pub use crate::ai_clients_generated::AI_CLIENT_TARGETS;'));
  assert.equal(aiConnect.includes('pub const AI_CLIENT_TARGETS'), false);
});
