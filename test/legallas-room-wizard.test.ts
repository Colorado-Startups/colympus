// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CharacterKitIpc, CfRoomDeployResult } from '@colorado-startups/character-kit/app';
import { BASELINE } from '@colorado-startups/startup-legal-templates/checklist';
import { PRODUCT_NOTICES } from '@colorado-startups/startup-legal-templates/notices';
import { CHARACTERS } from '../roster/index.ts';
import { createLegallasRoomWizardController } from '../ui/src-ts/legallas-room-wizard.ts';
import {
  ALL_OPTIONAL_ROOM_SECRET_KEYS,
  buildLegallasRoomDeployRequest,
  canEnableMfaEnforcement,
  EMAIL_DELIVERY_CONTRACT,
  evaluateHealthReadiness,
  evaluateLegallasFreeTierPlan,
  evaluateTeardownSafety,
  formatInviteShareClipboard,
  getLegallasLegalContext,
  LEGALLAS_BUNDLE_KEYS,
  LEGALLAS_INVITES_SCHEMA,
  LEGALLAS_MIGRATION_RANGE,
  LEGALLAS_SETUP_SCHEMA,
  OAUTH_ENV_CONTRACT,
  parseInviteCreateResponse,
  parseInvitesListResponse,
  parseMcpHealthPayload,
  parseWebHealthPayload,
  PQ_SECRET_SCHEMA,
  validateCustomHostname,
  validateInviteInput,
  validateRoomAuthReadiness,
  validateRoomPrefix,
} from '../ui/src-ts/legallas-setup-contract.ts';
import { sanitizePersistedState } from '../ui/src-ts/state.ts';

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

  findById(id: string): FakeEl | null {
    return this.find((el) => el.id === id);
  }

  allText(): string {
    return [this.textContent, ...this.children.map((c) => c.allText())].join(' ');
  }
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15));
}

test('LG-3 setup contract defines least-privilege PQ secrets, OIDC callbacks, and email delivery', () => {
  assert.equal(LEGALLAS_SETUP_SCHEMA, 'colorado-startups.legallas-setup/v1');
  assert.equal(LEGALLAS_INVITES_SCHEMA, 'colorado-startups.legallas-invites/v1');
  assert.equal(LEGALLAS_MIGRATION_RANGE.count, 39);
  assert.equal(LEGALLAS_MIGRATION_RANGE.first, '0001_init.sql');
  assert.equal(PQ_SECRET_SCHEMA.length, 4);

  const webOnly = PQ_SECRET_SCHEMA.filter((s) => !s.publicOnly);
  assert.equal(webOnly.length, 3);
  for (const spec of webOnly) {
    assert.deepEqual(spec.workers, ['web']);
  }
  const verifySpec = PQ_SECRET_SCHEMA.find((s) => s.name === 'PQ_VERIFY_KEYS_V2');
  assert.ok(verifySpec);
  assert.equal(verifySpec.publicOnly, true);
  assert.deepEqual(verifySpec.workers, ['web', 'mcp']);

  assert.equal(OAUTH_ENV_CONTRACT.sharedSecret, 'OAUTH_STATE_SECRET');
  assert.equal(OAUTH_ENV_CONTRACT.providers.length, 5);
  assert.deepEqual(
    OAUTH_ENV_CONTRACT.providers.map((p) => p.provider),
    ['google', 'microsoft', 'apple', 'github', 'linkedin'],
  );
  for (const provider of OAUTH_ENV_CONTRACT.providers) {
    assert.equal(provider.callbackPath, `/api/auth/oauth/${provider.provider}/callback`);
  }
  assert.equal(EMAIL_DELIVERY_CONTRACT.secretBinding, 'RESEND_API_KEY');
  assert.equal(EMAIL_DELIVERY_CONTRACT.requiredWhenNoOidc, true);
  assert.equal(ALL_OPTIONAL_ROOM_SECRET_KEYS.length, 14);
});

test('buildLegallasRoomDeployRequest enforces non-destructive defaults, least privilege, and zero secret values', () => {
  assert.equal(validateRoomPrefix('  Acme-Legal  '), 'acme-legal');
  assert.throws(() => validateRoomPrefix('1bad'));
  assert.throws(() => validateRoomPrefix('bad--prefix'));
  assert.throws(() => validateRoomPrefix('bad-'));
  assert.throws(() => validateCustomHostname('https://room.acme.org'));
  assert.throws(() => validateCustomHostname('*.acme.org'));
  assert.throws(() => validateCustomHostname('room.example.com'));

  const req = buildLegallasRoomDeployRequest({
    accountId: '0123456789abcdef0123456789abcdef',
    roomPrefix: 'acme-room',
    includeBackupWorker: true,
    domainMode: 'custom-domain',
    webCustomHostname: 'room.acme.org',
    mcpCustomHostname: 'mcp.acme.org',
    rotatePqSecrets: true,
    configureNativePqSeam: true,
    selectedOAuthProviders: ['google'],
    savedSecretKeys: new Set([
      'RESEND_API_KEY',
      'OAUTH_STATE_SECRET',
      'GOOGLE_OAUTH_CLIENT_ID',
      'GOOGLE_OAUTH_CLIENT_SECRET',
      // Unchecked provider secret must NOT be forwarded.
      'GITHUB_OAUTH_CLIENT_ID',
      'GITHUB_OAUTH_CLIENT_SECRET',
      // Must be ignored if ever present; generated PQ secrets are minted natively only.
      'PQ_SIGNING_SEED_V2',
      'UNKNOWN_SECRET',
    ]),
  });

  assert.equal(req.mintPqSecrets, true);
  assert.equal(req.rotatePqSecrets, true);
  assert.equal(req.d1Name, 'acme-room-db');
  assert.deepEqual(req.r2Buckets, [
    'acme-room-docs',
    'acme-room-law',
    'acme-room-scratch',
    'acme-room-backups',
  ]);
  assert.equal(req.web.bundleKey, LEGALLAS_BUNDLE_KEYS.web);
  assert.equal(req.mcp.bundleKey, LEGALLAS_BUNDLE_KEYS.mcp);
  assert.equal(req.backup?.bundleKey, LEGALLAS_BUNDLE_KEYS.backup);
  assert.deepEqual(req.web.generatedSecrets, [
    'PQ_SIGNING_SEED_V2',
    'PQ_KEM_PRIVATE_SEED_V1',
    'PASSWORD_PEPPER',
    'PQ_VERIFY_KEYS_V2',
  ]);
  assert.deepEqual(req.mcp.generatedSecrets, ['PQ_VERIFY_KEYS_V2']);
  assert.deepEqual(req.backup?.generatedSecrets, []);
  assert.equal(req.backup?.skipHealthCheck, true);
  assert.equal(req.backup?.enableWorkersDev, false);
  assert.equal(req.backup?.addingCrons, 1);

  assert.deepEqual(req.web.secretKeys, [
    'RESEND_API_KEY',
    'OAUTH_STATE_SECRET',
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
  ]);
  assert.deepEqual(req.mcp.secretKeys, []);
  assert.deepEqual(req.backup?.secretKeys, []);
  assert.deepEqual(req.web.attachment, { kind: 'custom-domain', hostname: 'room.acme.org' });
  assert.deepEqual(req.mcp.attachment, { kind: 'custom-domain', hostname: 'mcp.acme.org' });
  assert.deepEqual(req.pqAuthSeam, { clientId: 'colympus-desktop', passkeyRpId: 'room.acme.org' });

  // Duplicate custom hostname fails closed.
  assert.throws(() =>
    buildLegallasRoomDeployRequest({
      roomPrefix: 'acme-room',
      includeBackupWorker: false,
      domainMode: 'custom-domain',
      webCustomHostname: 'same.acme.org',
      mcpCustomHostname: 'same.acme.org',
      selectedOAuthProviders: [],
      savedSecretKeys: new Set(['RESEND_API_KEY']),
    }),
  );

  // Default non-destructive mode keeps rotatePqSecrets false and rejects configureNativePqSeam without rotate.
  assert.throws(() =>
    buildLegallasRoomDeployRequest({
      roomPrefix: 'starter-room',
      includeBackupWorker: false,
      domainMode: 'workers-dev',
      configureNativePqSeam: true,
      selectedOAuthProviders: [],
      savedSecretKeys: new Set(['RESEND_API_KEY']),
    }),
  );

  // workers.dev mode omits backup cleanly when disabled.
  const devReq = buildLegallasRoomDeployRequest({
    roomPrefix: 'starter-room',
    includeBackupWorker: false,
    domainMode: 'workers-dev',
    selectedOAuthProviders: [],
    savedSecretKeys: new Set(['RESEND_API_KEY']),
  });
  assert.equal(devReq.rotatePqSecrets, false);
  assert.equal(devReq.backup, null);
  assert.equal(devReq.web.enableWorkersDev, true);
  assert.equal(devReq.mcp.enableWorkersDev, true);
  assert.equal(devReq.web.attachment, null);
  assert.equal(devReq.pqAuthSeam, null);
});

test('validateRoomAuthReadiness enforces Resend OR complete OIDC + OAUTH_STATE_SECRET', () => {
  const empty = validateRoomAuthReadiness([], new Set());
  assert.equal(empty.ready, false);
  assert.deepEqual(empty.missingKeys, ['RESEND_API_KEY']);

  const resendOnly = validateRoomAuthReadiness([], new Set(['RESEND_API_KEY']));
  assert.equal(resendOnly.ready, true);
  assert.equal(resendOnly.mode, 'magic-link-only');

  const partialGoogle = validateRoomAuthReadiness(['google'], new Set(['GOOGLE_OAUTH_CLIENT_ID']));
  assert.equal(partialGoogle.ready, false);
  assert.ok(partialGoogle.missingKeys.includes('OAUTH_STATE_SECRET'));
  assert.ok(partialGoogle.missingKeys.includes('GOOGLE_OAUTH_CLIENT_SECRET'));

  const fullGoogle = validateRoomAuthReadiness(
    ['google'],
    new Set(['OAUTH_STATE_SECRET', 'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']),
  );
  assert.equal(fullGoogle.ready, true);
  assert.equal(fullGoogle.mode, 'oauth-only');
  assert.deepEqual(fullGoogle.configuredOAuthProviders, ['google']);
});

test('cloudflare-free-tier-guard@1.0.0 and startup-legal-templates@0.2.2 metadata stay live and exact', () => {
  const within = evaluateLegallasFreeTierPlan({
    existingWorkers: 2,
    existingD1Databases: 1,
    includeBackupWorker: true,
  });
  assert.equal(within.withinFreeTier, true);
  assert.equal(within.workersAdded, 3);
  assert.equal(within.d1Added, 1);
  assert.equal(within.r2BucketsAdded, 4);
  assert.equal(within.kvNamespacesAdded, 2);
  assert.equal(within.cronsAdded, 1);
  assert.ok(within.highlights.some((h) => h.includes('10,000 Neurons/day')));
  assert.ok(within.highlights.some((h) => h.includes('3,000 emails/mo')));
  assert.ok(within.highlights.some((h) => h.includes('950 safe-cap contacts')));

  const atCap = evaluateLegallasFreeTierPlan({
    existingWorkers: 89,
    existingD1Databases: 9,
    includeBackupWorker: false,
  });
  assert.equal(atCap.withinFreeTier, false);
  assert.equal(atCap.warnings.length, 2);

  const legal = getLegallasLegalContext();
  assert.equal(legal.shortLine, PRODUCT_NOTICES.shortLine);
  assert.equal(legal.acknowledgementTick, PRODUCT_NOTICES.fullNoticeSections.acknowledgementTick);
  assert.equal(legal.checklistItemCount, BASELINE.items.length);
  assert.deepEqual(
    legal.starterFolders,
    BASELINE.folders.map((f) => ({ number: f.number, title: f.title, itemCount: f.items.length })),
  );
  assert.equal(legal.thirdPartyForms.length, 4);
  assert.ok(legal.thirdPartyForms.every((f) => f.allowCc0Relicensing === false));
});

test('/health parsers, strong-factor gate, legal-hold teardown, and /api/invites validate strictly', () => {
  const webHealth = parseWebHealthPayload({
    ok: true,
    service: 'legallas-web',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-self-hosted',
      signing_ready: true,
      kem_ready: true,
      pepper_ready: true,
      verify_keys_ready: true,
      magic_link_ready: true,
      mfa_required: false,
      oauth_providers: ['google'],
    },
    rooms_enabled: true,
  });
  const mcpHealth = parseMcpHealthPayload({
    ok: true,
    service: 'legallas-mcp',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-handoff',
      verify_keys_ready: true,
      mfa_required: false,
    },
  });
  assert.ok(webHealth && mcpHealth);
  const readiness = evaluateHealthReadiness(webHealth, mcpHealth);
  assert.equal(readiness.ready, true);
  assert.equal(readiness.roomsEnabled, true);
  assert.equal(readiness.mfaRequired, false);

  assert.equal(parseWebHealthPayload({ ok: true, service: 'wrong' }), null);
  assert.equal(evaluateHealthReadiness(null, mcpHealth).ready, false);

  assert.equal(canEnableMfaEnforcement({ passkeyVerified: false, totpVerified: false }).allowed, false);
  assert.equal(canEnableMfaEnforcement({ passkeyVerified: true, totpVerified: false }).allowed, true);
  assert.equal(canEnableMfaEnforcement({ passkeyVerified: false, totpVerified: true }).allowed, true);

  const held = evaluateTeardownSafety({
    legalHoldActive: true,
    deployedScripts: ['acme-web', 'acme-mcp'],
    confirmedRoomPrefix: 'acme',
    expectedRoomPrefix: 'acme',
  });
  assert.equal(held.allowed, false);
  assert.equal(held.blockedByLegalHold, true);
  assert.equal(held.preservesDataStores, true);

  const mismatch = evaluateTeardownSafety({
    legalHoldActive: false,
    deployedScripts: ['acme-web', 'acme-mcp'],
    confirmedRoomPrefix: 'other',
    expectedRoomPrefix: 'acme',
  });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.blockedByLegalHold, false);

  const allowedTeardown = evaluateTeardownSafety({
    legalHoldActive: false,
    deployedScripts: ['acme-web', 'acme-mcp'],
    confirmedRoomPrefix: 'acme',
    expectedRoomPrefix: 'acme',
  });
  assert.equal(allowedTeardown.allowed, true);

  assert.throws(() =>
    validateInviteInput({
      roomId: 'deal-1',
      roomKind: 'deal',
      role: 'counsel',
      email: 'guest@example.org',
    }),
  );
  assert.throws(() =>
    validateInviteInput({
      roomId: 'matter-1',
      roomKind: 'matter',
      role: 'investor',
      email: 'guest@example.org',
    }),
  );
  assert.throws(() =>
    validateInviteInput({
      roomId: 'deal-1',
      roomKind: 'deal',
      role: 'investor',
      email: 'guest@example.org',
      days: 731,
    }),
  );
  const okInvite = validateInviteInput({
    roomId: 'deal-1',
    roomKind: 'deal',
    role: 'investor',
    email: 'Investor@Example.org',
    name: 'Alice',
    days: 90,
  });
  assert.equal(okInvite.email, 'investor@example.org');
  assert.equal(okInvite.days, 90);

  const created = parseInviteCreateResponse({
    schema: LEGALLAS_INVITES_SCHEMA,
    roomId: 'deal-1',
    role: 'investor',
    share: {
      roomUrl: 'https://room.acme.org/',
      connectUrl: 'https://mcp.acme.org/connect',
      message: 'Welcome to deal-1',
    },
  });
  assert.ok(created);
  assert.equal(
    formatInviteShareClipboard(created).split('\n').includes('Room URL: https://room.acme.org/'),
    true,
  );

  const list = parseInvitesListResponse({
    schema: LEGALLAS_INVITES_SCHEMA,
    roomsEnabled: true,
    members: [{ email: 'owner@acme.org', role: 'owner', name: 'Owner', added_at: '2026-12-29' }],
    rooms: [
      {
        id: 'deal-1',
        name: 'Seed Deal',
        kind: 'deal',
        invites: [{ email: 'investor@example.org', role: 'investor', expiresAt: '2027-04-01' }],
      },
    ],
  });
  assert.ok(list);
  assert.equal(list.rooms.length, 1);
});

test('wizard DOM controller walks full end-to-end flow with zero secrets leaked in JS or persisted state', async () => {
  const prevDoc = globalThis.document;
  const fakeDoc = {
    createElement: (tag: string) => new FakeEl(tag),
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });

  const container = new FakeEl('section');
  const savedSecrets = new Map<string, string>();
  const events: string[] = [];
  const mcpUrlsReady: string[] = [];

  const mockDeployResult: CfRoomDeployResult = {
    accountId: '0123456789abcdef0123456789abcdef',
    d1Id: '11111111-1111-4111-8111-111111111111',
    kvNamespaces: [
      { binding: 'SESSION_KV', title: 'legallas-room-session-kv', id: 'kv1' },
      { binding: 'RATE_LIMIT_KV', title: 'legallas-room-rate-limit-kv', id: 'kv2' },
    ],
    r2Buckets: ['legallas-room-docs', 'legallas-room-law', 'legallas-room-scratch'],
    web: {
      role: 'web',
      scriptName: 'legallas-room-web',
      workerUrl: 'https://legallas-room-web.demo.workers.dev',
      workersDevUrl: 'https://legallas-room-web.demo.workers.dev',
      attachment: null,
      workersAiBinding: null,
      artifactsBindings: [],
      kvBindings: [],
      appliedSecrets: ['RESEND_API_KEY'],
    },
    mcp: {
      role: 'mcp',
      scriptName: 'legallas-room-mcp',
      workerUrl: 'https://legallas-room-mcp.demo.workers.dev',
      workersDevUrl: 'https://legallas-room-mcp.demo.workers.dev',
      attachment: null,
      workersAiBinding: null,
      artifactsBindings: [],
      kvBindings: [],
      appliedSecrets: [],
    },
    backup: null,
    pqSecrets: {
      signingKid: 'dsa-v2-primary',
      kemKid: 'kem-v1-primary',
      verifyKeySha256: 'abc123',
      generatedSecretNames: [
        'PQ_SIGNING_SEED_V2',
        'PQ_KEM_PRIVATE_SEED_V1',
        'PASSWORD_PEPPER',
        'PQ_VERIFY_KEYS_V2',
      ],
    },
    pqAuthConfigured: true,
  };

  const mockIpc = {
    secretHas: async (key: string) => savedSecrets.has(key),
    secretSet: async (key: string, value: string) => {
      events.push(`secretSet:${key}`);
      savedSecrets.set(key, value);
    },
    cfConnect: async () => {
      events.push('cfConnect');
      return true;
    },
    cfDisconnect: async () => {
      events.push('cfDisconnect');
    },
    cfAccounts: async () => [{ id: '0123456789abcdef0123456789abcdef', name: 'Demo Org' }],
    cfDeployRoom: async () => {
      events.push('cfDeployRoom');
      return mockDeployResult;
    },
    cfRemove: async ({ scriptName }: { accountId: string; scriptName: string }) => {
      events.push(`cfRemove:${scriptName}`);
      return true;
    },
    fetchPublicHttps: async (url: string) => {
      if (url.endsWith('legallas-room-web.demo.workers.dev/health')) {
        return {
          status: 200,
          bodyPrefix: JSON.stringify({
            ok: true,
            service: 'legallas-web',
            schema: LEGALLAS_SETUP_SCHEMA,
            auth: {
              mode: 'pq-self-hosted',
              signing_ready: true,
              kem_ready: true,
              pepper_ready: true,
              verify_keys_ready: true,
              magic_link_ready: true,
              mfa_required: false,
              oauth_providers: [],
            },
            rooms_enabled: true,
          }),
        };
      }
      return {
        status: 200,
        bodyPrefix: JSON.stringify({
          ok: true,
          service: 'legallas-mcp',
          schema: LEGALLAS_SETUP_SCHEMA,
          auth: {
            mode: 'pq-handoff',
            verify_keys_ready: true,
            mfa_required: false,
          },
        }),
      };
    },
    pqAuthStartLogin: async () => {
      events.push('pqAuthStartLogin');
      return {
        authenticated: true,
        member_id: 'owner-1',
        display_name: 'Founder',
        email_verified: true,
        expires_at: null,
      };
    },
    pqAuthSessionStatus: async () => ({
      authenticated: true,
      member_id: 'owner-1',
      display_name: 'Founder',
      email_verified: true,
      expires_at: null,
    }),
    pqPasskeyAvailable: async () => true,
    pqPasskeyRegister: async () => {
      events.push('pqPasskeyRegister');
      return {
        id: 'cred-1',
        type: 'public-key' as const,
        response: { clientDataJSON: 'e30', attestationObject: 'e30' },
      };
    },
    pqAuthLogout: async () => {
      events.push('pqAuthLogout');
      return { logged_out: true };
    },
    pqAuthFetchAuthenticated: async (req: { url: string; method: string }) => {
      events.push(`pqFetch:${req.method}:${new URL(req.url).pathname}`);
      if (req.url.endsWith('/api/auth/passkey/register/options')) {
        return { status: 200, headers: {}, body: JSON.stringify({ challenge: 'c1' }) };
      }
      if (req.url.endsWith('/api/auth/passkey/register/verify')) {
        return { status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
      }
      if (req.url.endsWith('/api/auth/status')) {
        return {
          status: 200,
          headers: {},
          body: JSON.stringify({ totp_enrolled: false, passkey_count: 0 }),
        };
      }
      if (req.url.endsWith('/api/invites/revoke') && req.method === 'POST') {
        return { status: 200, headers: {}, body: JSON.stringify({ ok: true }) };
      }
      if (req.url.endsWith('/api/invites') && req.method === 'POST') {
        return {
          status: 201,
          headers: {},
          body: JSON.stringify({
            schema: LEGALLAS_INVITES_SCHEMA,
            roomId: 'series-seed-deal',
            role: 'investor',
            share: {
              roomUrl: 'https://legallas-room-web.demo.workers.dev/',
              connectUrl: 'https://legallas-room-mcp.demo.workers.dev/connect',
              message: 'Invited investor to series-seed-deal',
            },
          }),
        };
      }
      return {
        status: 200,
        headers: {},
        body: JSON.stringify({
          schema: LEGALLAS_INVITES_SCHEMA,
          roomsEnabled: true,
          members: [],
          rooms: [
            {
              id: 'series-seed-deal',
              name: 'Series Seed Deal',
              kind: 'deal',
              invites: [
                { email: 'Angel@Example.org', role: 'investor', expiresAt: '2027-04-01' },
              ],
            },
          ],
        }),
      };
    },
  } as unknown as CharacterKitIpc;

  try {
    const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
    const assistwen = CHARACTERS.find((c) => c.slug === 'assistwen')!;
    const wizard = createLegallasRoomWizardController({
      container: container as unknown as HTMLElement,
      ipc: mockIpc,
      bundlesConfigured: true,
      onMcpUrlReady: (url) => mcpUrlsReady.push(url),
    });

    // Hidden on non-Legallas desks.
    wizard.render(assistwen);
    assert.equal(container.hidden, true);
    assert.equal(container.children.length, 0);

    // Visible on Legallas desk with verbatim non-lawyer notice.
    wizard.render(legallas);
    await flushMicrotasks();
    assert.equal(container.hidden, false);
    assert.ok(container.allText().includes(PRODUCT_NOTICES.shortLine));

    // Step 1: connect Cloudflare.
    container.findById('lwCfConnectBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.equal(wizard.getState().cfTokenState, 'active');

    // Step 2: save RESEND_API_KEY write-only and verify input cleared and busy locked synchronously.
    container.find((el) => el.dataset.stepBtn === '1')!.dispatch('click');
    const resendInput = container.find((el) => el.dataset.secretInput === 'RESEND_API_KEY')!;
    resendInput.value = 're_test_placeholder_value';
    container.find((el) => el.dataset.secretSave === 'RESEND_API_KEY')!.dispatch('click');
    assert.equal(resendInput.value, '');
    assert.equal(
      container.find((el) => el.dataset.secretSave === 'RESEND_API_KEY')!.disabled,
      true,
    );
    await flushMicrotasks();
    assert.ok(wizard.getState().savedSecretKeys.includes('RESEND_API_KEY'));

    // Step 3: deploy button stays gated until non-lawyer disclosure is acknowledged.
    container.find((el) => el.dataset.stepBtn === '2')!.dispatch('click');
    assert.equal(container.findById('lwDeployBtn')!.disabled, true);
    const ackCheck = container.findById('lwDisclosureAckCheck')!;
    ackCheck.checked = true;
    ackCheck.dispatch('change');
    assert.equal(container.findById('lwDeployBtn')!.disabled, false);

    // Deploy triggers cfDeployRoom, /health probes, onMcpUrlReady, and auto-revokes CF token.
    container.findById('lwDeployBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.ok(events.includes('cfDeployRoom'));
    assert.ok(events.includes('cfDisconnect'));
    assert.equal(wizard.getState().cfTokenState, 'revoked');
    assert.deepEqual(mcpUrlsReady, ['https://legallas-room-mcp.demo.workers.dev/mcp']);
    assert.equal(wizard.getState().webHealth?.auth.signing_ready, true);
    assert.equal(wizard.getState().mcpHealth?.auth.verify_keys_ready, true);

    // Step 4: PQ login + Passkey enrollment unlocks MFA enforcement gate.
    container.find((el) => el.dataset.stepBtn === '3')!.dispatch('click');
    assert.equal(container.findById('lwEnforceMfaBtn')!.disabled, true);
    container.findById('lwPqLoginBtn')!.dispatch('click');
    await flushMicrotasks();
    // /api/auth/status returns passkey_count: 0, so MFA gate stays locked until passkey enrollment.
    container.findById('lwTotpVerifyBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.ok(events.includes('pqFetch:GET:/api/auth/status'));
    assert.equal(wizard.getState().passkeyVerified, false);
    assert.equal(container.findById('lwEnforceMfaBtn')!.disabled, true);
    container.findById('lwPasskeyEnrollBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.ok(events.includes('pqFetch:POST:/api/auth/passkey/register/options'));
    assert.ok(events.includes('pqFetch:POST:/api/auth/passkey/register/verify'));
    assert.equal(wizard.getState().passkeyVerified, true);
    assert.equal(container.findById('lwEnforceMfaBtn')!.disabled, false);
    container.findById('lwEnforceMfaBtn')!.dispatch('click');
    assert.equal(wizard.getState().mfaEnforced, true);

    // Step 5: reject empty/non-numeric days, create investor invite, refresh list, and revoke.
    container.find((el) => el.dataset.stepBtn === '4')!.dispatch('click');
    const emailInput = container.findById('lwInviteEmailInput')!;
    emailInput.value = 'angel@example.org';
    emailInput.dispatch('input');
    const daysInput = container.findById('lwInviteDaysInput')!;
    daysInput.value = '';
    daysInput.dispatch('input');
    container.find((el) => el.tagName === 'FORM')!.dispatch('submit', { preventDefault: () => {} });
    assert.equal(wizard.getState().lastInviteCreated, null);
    assert.ok(wizard.getState().lastStatusMessage.includes('days'));

    const daysInputValid = container.findById('lwInviteDaysInput')!;
    daysInputValid.value = '90';
    daysInputValid.dispatch('input');
    const emailInputValid = container.findById('lwInviteEmailInput')!;
    emailInputValid.value = 'angel@example.org';
    emailInputValid.dispatch('input');
    container.find((el) => el.tagName === 'FORM')!.dispatch('submit', { preventDefault: () => {} });
    await flushMicrotasks();
    assert.equal(wizard.getState().lastInviteCreated?.role, 'investor');

    container.findById('lwInvitesRefreshBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.equal(wizard.getState().invitesList?.rooms[0]?.invites.length, 1);
    const revokeInviteBtn = container.find(
      (el) => el.tagName === 'BUTTON' && el.textContent === 'Revoke',
    )!;
    revokeInviteBtn.dispatch('click');
    await flushMicrotasks();
    assert.equal(wizard.getState().invitesList?.rooms[0]?.invites.length, 0);

    // Step 6: Legal Hold blocks teardown unconditionally even after re-auth and prefix match.
    container.find((el) => el.dataset.stepBtn === '5')!.dispatch('click');
    const confirmInput = container.findById('lwTeardownConfirmInput')!;
    confirmInput.value = 'legallas-room';
    confirmInput.dispatch('input');
    assert.equal(container.findById('lwRemoveWorkersBtn')!.disabled, true);

    // Sign out clears session-scoped strong-factor and invite state.
    container.find((el) => el.dataset.stepBtn === '3')!.dispatch('click');
    container.findById('lwPqLogoutBtn')!.dispatch('click');
    await flushMicrotasks();
    assert.ok(events.includes('pqAuthLogout'));
    assert.equal(wizard.getState().pqSessionAuthenticated, false);
    assert.equal(wizard.getState().passkeyVerified, false);
    assert.equal(wizard.getState().mfaEnforced, false);
    assert.equal(wizard.getState().invitesList, null);
    assert.equal(wizard.getState().lastInviteCreated, null);

    // State allowlist stays strictly 11 fields with zero secrets.
    const sanitized = sanitizePersistedState({
      schemaVersion: 1,
      activeSlug: 'legallas',
      RESEND_API_KEY: 'must-drop',
    } as unknown as Parameters<typeof sanitizePersistedState>[0]);
    assert.equal(Object.keys(sanitized).length, 11);
    assert.equal('RESEND_API_KEY' in sanitized, false);

    // Ensure capabilities/approve.json remains isolated and secret_get stays denied on main.
    const mainCaps = readFileSync(
      join(ROOT, 'desktop-linux', 'src-tauri', 'capabilities', 'default.json'),
      'utf8',
    );
    assert.equal(mainCaps.includes('allow-secret-get'), false);
    assert.ok(mainCaps.includes('character-kit:allow-cf-deploy-room'));
    assert.ok(mainCaps.includes('character-kit:allow-pq-passkey-register'));
    await flushMicrotasks();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('Legallas room wizard hides and disables native OAuth/PQ actions when __COLYMPUS_STORE_ADAPTER__ is present', async () => {
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let cfConnectCalls = 0;
  let pqLoginCalls = 0;
  let pqStatusCalls = 0;

  try {
    Object.defineProperty(globalThis, 'document', {
      value: { createElement: (tag: string) => new FakeEl(tag) },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'window', {
      value: { __COLYMPUS_STORE_ADAPTER__: { mount: async () => null } },
      configurable: true,
    });

    const legallas = CHARACTERS.find((c) => c.slug === 'legallas')!;
    const stubIpc = {
      secretHas: async () => false,
      cfConnect: async () => {
        cfConnectCalls += 1;
        return true;
      },
      pqAuthStartLogin: async () => {
        pqLoginCalls += 1;
        return { authenticated: true };
      },
      pqAuthSessionStatus: async () => {
        pqStatusCalls += 1;
        return { authenticated: false };
      },
    } as unknown as CharacterKitIpc;

    const container = new FakeEl('section');
    const wizard = createLegallasRoomWizardController({
      container: container as unknown as HTMLElement,
      ipc: stubIpc,
      bundlesConfigured: true,
    });
    wizard.render(legallas);
    await flushMicrotasks();

    // Step 0: Cloudflare OAuth buttons hidden and disabled with Remote /mcp guidance.
    for (const id of ['lwCfConnectBtn', 'lwCfRevokeBtn']) {
      const btn = container.findById(id)!;
      assert.ok(btn, `missing ${id}`);
      assert.equal(btn.hidden, true, `${id} must be hidden`);
      assert.equal(btn.disabled, true, `${id} must be disabled`);
    }
    const cfGuidance = container.findById('lwCfStoreGuidance');
    assert.ok(cfGuidance);
    assert.match(cfGuidance.textContent, /HTTPS Remote \/mcp/);
    container.findById('lwCfConnectBtn')!.dispatch('click');
    await flushMicrotasks();

    // Step 2: Deploy button hidden and disabled.
    container.find((el) => el.dataset.stepBtn === '2')!.dispatch('click');
    const deployBtn = container.findById('lwDeployBtn')!;
    assert.equal(deployBtn.hidden, true);
    assert.equal(deployBtn.disabled, true);

    // Step 3: PQ Auth & Passkey buttons hidden and disabled with Remote /mcp guidance.
    container.find((el) => el.dataset.stepBtn === '3')!.dispatch('click');
    for (const id of [
      'lwSavePqRoomBtn',
      'lwPqLoginBtn',
      'lwPasskeyLoginBtn',
      'lwPqStatusBtn',
      'lwPqLogoutBtn',
      'lwPasskeyEnrollBtn',
      'lwTotpVerifyBtn',
    ]) {
      const btn = container.findById(id)!;
      assert.ok(btn, `missing ${id}`);
      assert.equal(btn.hidden, true, `${id} must be hidden`);
      assert.equal(btn.disabled, true, `${id} must be disabled`);
    }
    const pqGuidance = container.findById('lwPqStoreGuidance');
    assert.ok(pqGuidance);
    assert.match(pqGuidance.textContent, /HTTPS Remote \/mcp/);
    container.findById('lwPqLoginBtn')!.dispatch('click');
    container.findById('lwPqStatusBtn')!.dispatch('click');
    await flushMicrotasks();

    // Step 4: Invites buttons hidden and disabled.
    container.find((el) => el.dataset.stepBtn === '4')!.dispatch('click');
    for (const id of ['lwInvitesRefreshBtn', 'lwInviteSubmitBtn']) {
      const btn = container.findById(id)!;
      assert.ok(btn, `missing ${id}`);
      assert.equal(btn.hidden, true, `${id} must be hidden`);
      assert.equal(btn.disabled, true, `${id} must be disabled`);
    }

    // Step 5: Teardown button hidden and disabled even after typing prefix.
    container.find((el) => el.dataset.stepBtn === '5')!.dispatch('click');
    const confirmInput = container.findById('lwTeardownConfirmInput')!;
    confirmInput.value = 'legallas-room';
    confirmInput.dispatch('input');
    const removeBtn = container.findById('lwRemoveWorkersBtn')!;
    assert.equal(removeBtn.hidden, true);
    assert.equal(removeBtn.disabled, true);

    assert.equal(cfConnectCalls, 0);
    assert.equal(pqLoginCalls, 0);
    assert.equal(pqStatusCalls, 0);

    // Explicit nativeOAuthEnabled: false works even without window.__COLYMPUS_STORE_ADAPTER__.
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const explicitContainer = new FakeEl('section');
    const explicitWizard = createLegallasRoomWizardController({
      container: explicitContainer as unknown as HTMLElement,
      ipc: stubIpc,
      nativeOAuthEnabled: false,
    });
    explicitWizard.render(legallas);
    assert.equal(explicitContainer.findById('lwCfConnectBtn')!.hidden, true);
    assert.equal(explicitContainer.findById('lwCfConnectBtn')!.disabled, true);
    assert.ok(explicitContainer.findById('lwCfStoreGuidance'));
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
