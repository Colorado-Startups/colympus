// SPDX-License-Identifier: Apache-2.0
// Node 26 conformance and boundary tests for the optional Colympus Hub Dispatcher Worker.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  runAlarmSchedulerConformance,
  runMcpConformance,
} from '@colorado-startups/character-kit/conformance';
import { CHARACTERS } from '../roster/index.ts';
import { probeHeroEndpoint, validateProbeEndpointUrl } from '../ui/src-ts/probe.ts';
import {
  createHubDispatcher,
  createStandaloneHeroWorker,
  heroTokenEnvKey,
  parseEnabledSlugs,
  resolveHubAuthConfigFromEnv,
} from '../worker/src/dispatcher.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('worker/wrangler.jsonc passes Zero-Cron DO alarm scheduler conformance', async () => {
  const wranglerConfig = readFileSync(join(ROOT, 'worker', 'wrangler.jsonc'), 'utf8');
  const res = await runAlarmSchedulerConformance({
    wranglerConfig,
    wranglerFormat: 'jsonc',
  });
  assert.equal(res.passed, true);
  assert.ok(res.checks.includes('alarm-scheduler:zero-cron-wrangler'));
});

test('standalone and Hub-routed Hero Workers pass character-kit MCP conformance', async () => {
  const standaloneBearer = 'fixture-standalone-bearer-val-1111';
  const standalone = createStandaloneHeroWorker('legallas', {
    auth: { mode: 'bearer', bearerSecret: standaloneBearer },
    rateLimit: false,
  });
  const standaloneReport = await runMcpConformance(standalone.handleRequest, {
    baseUrl: 'https://legallas.coloradostartups.workers.dev',
    mcpPath: '/mcp',
    authMode: 'bearer',
    bearerToken: standaloneBearer,
    limits: { iterations: 10 },
  });
  assert.equal(standaloneReport.passed, true);

  const hubBearer = 'fixture-hub-legallas-bearer-2222';
  const hub = createHubDispatcher({
    enabledSlugs: ['legallas'],
    authMode: 'bearer',
    authBySlug: {
      legallas: { mode: 'bearer', bearerSecret: hubBearer },
    },
    rateLimit: false,
  });
  const hubReport = await runMcpConformance(hub.handleRequest, {
    baseUrl: 'https://hub.coloradostartups.workers.dev',
    mcpPath: '/legallas/mcp',
    authMode: 'bearer',
    bearerToken: hubBearer,
    limits: { iterations: 10 },
  });
  assert.equal(hubReport.passed, true);
});

test('Hub Dispatcher supports external custom standalone handlers, OAuth path-scoped PRM, and all 15 roster heroes', async () => {
  // All 15 roster characters instantiate cleanly standalone and serve /.well-known/agent-card.json in default mode: 'none'.
  assert.equal(CHARACTERS.length, 15);
  for (const ch of CHARACTERS) {
    const worker = createStandaloneHeroWorker(ch.slug);
    assert.equal(worker.slug, ch.slug);
    assert.equal(worker.mcpPath, '/mcp');
    assert.equal(worker.agentCardPath, '/.well-known/agent-card.json');
  }
  const defaultNoneCardRes = await createStandaloneHeroWorker('assistwen').fetch(
    new Request('https://assistwen.coloradostartups.workers.dev/.well-known/agent-card.json'),
  );
  assert.equal(defaultNoneCardRes.status, 200);
  const defaultNoneCard = await defaultNoneCardRes.json();
  assert.deepEqual(Object.keys(defaultNoneCard.securitySchemes), ['none']);

  // Empty enabled list fails closed.
  assert.deepEqual(parseEnabledSlugs(''), []);
  assert.deepEqual(parseEnabledSlugs('nonexistent,../etc'), []);
  assert.deepEqual(parseEnabledSlugs('Legallas, assistwen, legallas'), ['assistwen', 'legallas']);
  assert.equal(heroTokenEnvKey('legallas'), 'HERO_TOKEN_LEGALLAS');

  // External custom handler mounted under /legallas/mcp keeps auth isolated.
  const externalStandalone = createStandaloneHeroWorker('legallas', {
    auth: { mode: 'none' },
  });
  const hubWithCustom = createHubDispatcher({
    enabledSlugs: ['legallas'],
    authMode: 'bearer',
    authBySlug: {
      legallas: { mode: 'bearer', bearerSecret: 'fixture-custom-legallas-key-3333' },
    },
    customHandlers: {
      legallas: externalStandalone,
    },
  });

  const denied = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/legallas/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }),
  );
  assert.equal(denied.status, 401);

  const allowed = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/legallas/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer fixture-custom-legallas-key-3333',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hero_profile', arguments: {} } }),
    }),
  );
  assert.equal(allowed.status, 200);
  const allowedJson = await allowed.json();
  assert.equal(allowedJson.result.structuredContent.slug, 'legallas');

  const disabled = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/assistwen/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer fixture-custom-legallas-key-3333',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
    }),
  );
  assert.equal(disabled.status, 404);

  // Custom mounted hero card adapts mcpUrl to /<slug>/mcp and regenerates ETag.
  const customCardRes = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/legallas/.well-known/agent-card.json'),
  );
  assert.equal(customCardRes.status, 200);
  const customCardEtag = customCardRes.headers.get('etag');
  assert.ok(customCardEtag);
  const customCard = await customCardRes.json();
  assert.equal(customCard.mcpUrl, 'https://hub.coloradostartups.workers.dev/legallas/mcp');
  const customCard304 = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/legallas/.well-known/agent-card.json', {
      headers: { 'if-none-match': customCardEtag! },
    }),
  );
  assert.equal(customCard304.status, 304);

  const customCardHead = await hubWithCustom.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/legallas/.well-known/agent-card.json', {
      method: 'HEAD',
    }),
  );
  assert.equal(customCardHead.status, 200);
  assert.equal(customCardHead.headers.get('etag'), customCardEtag);
  assert.equal(await customCardHead.text(), '');

  // OAuth hero without explicit non-blank external issuer fails closed.
  assert.throws(
    () =>
      createHubDispatcher({
        enabledSlugs: ['assistwen'],
        authMode: 'oauth',
        authBySlug: {
          assistwen: {
            mode: 'oauth',
            authorizationServers: ['   '],
            authorizationServer: {
              authorization_endpoint: 'https://auth.coloradostartups.workers.dev/authorize',
              token_endpoint: 'https://auth.coloradostartups.workers.dev/token',
            },
            verifyToken: async () => ({ sub: 'founder' }),
          },
        },
      }),
    /explicit external authorizationServer\.issuer/,
  );

  // Per-hero OAuth path-scoped PRM discovery, MCP discovery link, and WWW-Authenticate rewrite.
  const oauthHub = createHubDispatcher({
    enabledSlugs: ['assistwen'],
    authMode: 'oauth',
    authBySlug: {
      assistwen: {
        mode: 'oauth',
        authorizationServer: {
          issuer: 'https://auth.coloradostartups.workers.dev',
          authorization_endpoint: 'https://auth.coloradostartups.workers.dev/authorize',
          token_endpoint: 'https://auth.coloradostartups.workers.dev/token',
        },
        verifyToken: async (token) => (token === 'valid-oauth-tok' ? { sub: 'founder' } : null),
      },
    },
  });

  const authedDiscovery = await oauthHub.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/assistwen/mcp', {
      method: 'GET',
      headers: { authorization: 'Bearer valid-oauth-tok' },
    }),
  );
  assert.equal(authedDiscovery.status, 200);
  const authedDiscoveryJson = await authedDiscovery.json();
  assert.equal(
    authedDiscoveryJson.oauth_protected_resource,
    'https://hub.coloradostartups.workers.dev/.well-known/oauth-protected-resource/assistwen/mcp',
  );

  const prmEnabled = await oauthHub.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/.well-known/oauth-protected-resource/assistwen/mcp'),
  );
  assert.equal(prmEnabled.status, 200);
  const prmJson = await prmEnabled.json();
  assert.equal(prmJson.resource, 'https://hub.coloradostartups.workers.dev/assistwen/mcp');

  const prmTrailingSlash = await oauthHub.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/.well-known/oauth-protected-resource/assistwen/mcp/'),
  );
  assert.equal(prmTrailingSlash.status, 200);

  const prmDisabled = await oauthHub.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/.well-known/oauth-protected-resource/linken/mcp'),
  );
  assert.equal(prmDisabled.status, 404);

  const oauth401 = await oauthHub.handleRequest(
    new Request('https://hub.coloradostartups.workers.dev/assistwen/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
    }),
  );
  assert.equal(oauth401.status, 401);
  assert.ok(
    oauth401.headers
      .get('www-authenticate')
      ?.includes('/.well-known/oauth-protected-resource/assistwen/mcp'),
  );

  // resolveHubAuthConfigFromEnv flags missing secrets without falling back.
  const resolved = resolveHubAuthConfigFromEnv(
    ['assistwen', 'legallas'],
    { HERO_TOKEN_ASSISTWEN: 'fixture-env-assistwen-value-4444' },
    'bearer',
  );
  assert.deepEqual(resolved.unconfiguredSlugs, ['legallas']);
});

test('worker/src and dist-pkg/hub-dispatcher.mjs are pure Web Standards with zero node:* imports', async () => {
  const srcDir = join(ROOT, 'worker', 'src');
  for (const file of readdirSync(srcDir)) {
    if (!file.endsWith('.ts')) continue;
    const text = readFileSync(join(srcDir, file), 'utf8');
    assert.equal(/from\s+['"]node:/.test(text), false, `Forbidden node:* import in worker/src/${file}`);
  }

  const bundlePath = join(ROOT, 'dist-pkg', 'hub-dispatcher.mjs');
  assert.equal(existsSync(bundlePath), true, 'Expected dist-pkg/hub-dispatcher.mjs to be built');
  const bundleText = readFileSync(bundlePath, 'utf8');
  assert.equal(/from\s+['"]node:/.test(bundleText), false, 'Forbidden node:* import in dist-pkg/hub-dispatcher.mjs');
  assert.equal(/from\s+['"]cloudflare:/.test(bundleText), false, 'Forbidden cloudflare:* import in dist-pkg/hub-dispatcher.mjs');

  const mod = await import(pathToFileURL(bundlePath).href);
  assert.equal(typeof mod.createHubDispatcher, 'function');
  assert.equal(typeof mod.createStandaloneHeroWorker, 'function');
});

test('validateProbeEndpointUrl derives slug-scoped A2A card URL and falls back to root card on 404', async () => {
  const hubCheck = validateProbeEndpointUrl('https://hub.coloradostartups.workers.dev/legallas/mcp');
  assert.equal(hubCheck.ok, true);
  if (hubCheck.ok) {
    assert.equal(
      hubCheck.agentCardUrl,
      'https://hub.coloradostartups.workers.dev/legallas/.well-known/agent-card.json',
    );
  }

  const standaloneCheck = validateProbeEndpointUrl('https://linken.coloradostartups.workers.dev/mcp');
  assert.equal(standaloneCheck.ok, true);
  if (standaloneCheck.ok) {
    assert.equal(
      standaloneCheck.agentCardUrl,
      'https://linken.coloradostartups.workers.dev/.well-known/agent-card.json',
    );
  }

  // Non-Hub prefixed MCP server (/team/mcp) with card published at root /.well-known/agent-card.json.
  const probeRes = await probeHeroEndpoint({
    rawUrl: 'https://custom.coloradostartups.workers.dev/team/mcp',
    fetchPublicHttps: async (url) => {
      if (url === 'https://custom.coloradostartups.workers.dev/team/mcp') {
        return { status: 200, bodyPrefix: JSON.stringify({ service: 'team-mcp' }) };
      }
      if (url === 'https://custom.coloradostartups.workers.dev/team/.well-known/agent-card.json') {
        return { status: 404, bodyPrefix: '' };
      }
      if (url === 'https://custom.coloradostartups.workers.dev/.well-known/agent-card.json') {
        return { status: 200, bodyPrefix: JSON.stringify({ name: 'Team', schemaVersion: 'a2a/1.0' }) };
      }
      return { status: 404, bodyPrefix: '' };
    },
  });
  assert.equal(probeRes.agentCard?.reachable, true);
  assert.equal(probeRes.agentCard?.url, 'https://custom.coloradostartups.workers.dev/.well-known/agent-card.json');
});
