// SPDX-License-Identifier: Apache-2.0
// Real workerd integration tests for the Colympus Hub Dispatcher Worker and shared SQLite DO scheduler.

import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import {
  createHubDispatcher,
  createStandaloneHeroWorker,
} from '../src/dispatcher.ts';
import workerEntry, { ColympusHubScheduler, type HubDispatcherEnv } from '../src/index.ts';
import { createHubSchedulerController } from '../src/scheduler-do.ts';
import {
  getDurableObjectSqlUsage,
  type DoAlarmStorageLike,
} from '@colorado-startups/character-kit/worker/alarm-scheduler';

const ORIGIN = 'https://hub.coloradostartups.workers.dev';
const ASSISTWEN_AUTH = 'Bearer fixture-assistwen-bearer-value-0001';
const LEGALLAS_AUTH = 'Bearer fixture-legallas-bearer-value-0002';
const LINKEN_DISABLED_AUTH = 'Bearer fixture-linken-disabled-value-0003';

const testEnv = env as unknown as HubDispatcherEnv;
const testCtx = {
  waitUntil: (_p: Promise<unknown>) => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;

function rpcPost(path: string, body: unknown, auth?: string): Request {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (auth) {
    headers.authorization = auth;
  }
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('Colympus Hub Dispatcher Worker (workerd)', () => {
  it('serves /health with 0 Cron Triggers and rejects non-GET/HEAD methods', async () => {
    const res = await workerEntry.fetch(new Request(`${ORIGIN}/health`), testEnv, testCtx);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json = (await res.json()) as {
      ok: boolean;
      mode: string;
      cronTriggers: number;
      enabledSlugs: string[];
      enabledCount: number;
      scheduler: { kind: string; bindingConfigured: boolean };
    };
    expect(json.ok).toBe(true);
    expect(json.mode).toBe('hub_dispatcher');
    expect(json.cronTriggers).toBe(0);
    expect(json.enabledSlugs).toEqual(['assistwen', 'legallas']);
    expect(json.enabledCount).toBe(2);
    expect(json.scheduler).toEqual({
      kind: 'durable_object_alarm',
      bindingConfigured: true,
    });

    const headRes = await workerEntry.fetch(
      new Request(`${ORIGIN}/health`, { method: 'HEAD' }),
      testEnv,
      testCtx,
    );
    expect(headRes.status).toBe(200);

    const postRes = await workerEntry.fetch(
      new Request(`${ORIGIN}/health`, { method: 'POST' }),
      testEnv,
      testCtx,
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
  });

  it('routes /<slug>/mcp and /<slug>/.well-known/agent-card.json for enabled heroes', async () => {
    const initRes = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-11-25' },
        },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe('colympus-assistwen');

    const profileA = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hero_profile', arguments: {} } },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    expect(profileA.status).toBe(200);
    const profileAJson = (await profileA.json()) as {
      result: { structuredContent: { slug: string; mode: string; cronTriggers: number } };
    };
    expect(profileAJson.result.structuredContent.slug).toBe('assistwen');
    expect(profileAJson.result.structuredContent.mode).toBe('hub_dispatcher');
    expect(profileAJson.result.structuredContent.cronTriggers).toBe(0);

    const profileB = await workerEntry.fetch(
      rpcPost(
        '/legallas/mcp',
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hero_profile', arguments: {} } },
        LEGALLAS_AUTH,
      ),
      testEnv,
      testCtx,
    );
    expect(profileB.status).toBe(200);
    const profileBJson = (await profileB.json()) as {
      result: { structuredContent: { slug: string; mode: string } };
    };
    expect(profileBJson.result.structuredContent.slug).toBe('legallas');
    expect(profileBJson.result.structuredContent.mode).toBe('hub_dispatcher');

    const cardA = await workerEntry.fetch(
      new Request(`${ORIGIN}/assistwen/.well-known/agent-card.json`),
      testEnv,
      testCtx,
    );
    expect(cardA.status).toBe(200);
    const etag = cardA.headers.get('etag');
    expect(etag).toBeTruthy();
    const cardAJson = (await cardA.json()) as { schemaVersion: string; slug: string; mcpUrl: string };
    expect(cardAJson.schemaVersion).toBe('a2a/1.0');
    expect(cardAJson.slug).toBe('assistwen');
    expect(cardAJson.mcpUrl).toBe(`${ORIGIN}/assistwen/mcp`);

    const notModified = await workerEntry.fetch(
      new Request(`${ORIGIN}/assistwen/.well-known/agent-card.json`, {
        headers: { 'if-none-match': etag! },
      }),
      testEnv,
      testCtx,
    );
    expect(notModified.status).toBe(304);

    const cardB = await workerEntry.fetch(
      new Request(`${ORIGIN}/legallas/.well-known/agent-card.json`),
      testEnv,
      testCtx,
    );
    expect(cardB.status).toBe(200);
    const cardBJson = (await cardB.json()) as { slug: string; mcpUrl: string };
    expect(cardBJson.slug).toBe('legallas');
    expect(cardBJson.mcpUrl).toBe(`${ORIGIN}/legallas/mcp`);
  });

  it('returns uniform 404 for disabled, unknown, root, and traversal paths even with stale tokens', async () => {
    const paths = [
      '/linken/mcp',
      '/linken/.well-known/agent-card.json',
      '/%2e%2e/linken/mcp',
      '/unknown-hero/mcp',
      '/unknown-hero/.well-known/agent-card.json',
      '/assistwen/..%2flegallas/mcp',
      '/assistwen%2fmcp',
      '/assistwen%5cmcp',
      '/assistwen/mcp/extra',
      '/mcp',
      '/.well-known/agent-card.json',
      '/.well-known/oauth-protected-resource',
      '/',
    ];

    for (const p of paths) {
      const res = await workerEntry.fetch(
        new Request(`${ORIGIN}${p}`, {
          method: p.endsWith('/mcp') ? 'POST' : 'GET',
          headers: {
            'content-type': 'application/json',
            authorization: p.startsWith('/linken') ? LINKEN_DISABLED_AUTH : ASSISTWEN_AUTH,
          },
          body: p.endsWith('/mcp')
            ? JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
            : undefined,
        }),
        testEnv,
        testCtx,
      );
      expect(res.status, `expected 404 for ${p}`).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await res.json()).toEqual({ error: 'not_found' });
    }
  });

  it('enforces strict per-hero auth isolation and fails closed with 503 when a hero secret is missing', async () => {
    // Missing token -> 401
    const unauth = await workerEntry.fetch(
      rpcPost('/assistwen/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }),
      testEnv,
      testCtx,
    );
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('www-authenticate')).toBe('Bearer');

    // Assistwen token rejected on Legallas route -> 401
    const crossAtoB = await workerEntry.fetch(
      rpcPost('/legallas/mcp', { jsonrpc: '2.0', id: 2, method: 'ping' }, ASSISTWEN_AUTH),
      testEnv,
      testCtx,
    );
    expect(crossAtoB.status).toBe(401);

    // Legallas token rejected on Assistwen route -> 401
    const crossBtoA = await workerEntry.fetch(
      rpcPost('/assistwen/mcp', { jsonrpc: '2.0', id: 3, method: 'ping' }, LEGALLAS_AUTH),
      testEnv,
      testCtx,
    );
    expect(crossBtoA.status).toBe(401);

    // Enabled hero missing its bearer secret fails closed with 503 and advertises bearer on agent card.
    const unconfiguredDispatcher = createHubDispatcher({
      enabledSlugs: ['assistwen'],
      authMode: 'bearer',
      authBySlug: {},
    });
    const unconfCard = await unconfiguredDispatcher.handleRequest(
      new Request(`${ORIGIN}/assistwen/.well-known/agent-card.json`),
    );
    expect(unconfCard.status).toBe(200);
    const unconfCardJson = (await unconfCard.json()) as {
      securitySchemes: Record<string, unknown>;
    };
    expect(Object.keys(unconfCardJson.securitySchemes)).toEqual(['bearer']);

    const unconfRes = await unconfiguredDispatcher.handleRequest(
      rpcPost('/assistwen/mcp', { jsonrpc: '2.0', id: 4, method: 'ping' }, ASSISTWEN_AUTH),
    );
    expect(unconfRes.status).toBe(503);
    expect(await unconfRes.json()).toEqual({ error: 'hero_auth_unconfigured' });

    // Trailing-slash normalization forwards rewritten pathname to MCP and agent-card handlers.
    const mcpSlash = await workerEntry.fetch(
      rpcPost('/assistwen/mcp/', { jsonrpc: '2.0', id: 5, method: 'ping' }, ASSISTWEN_AUTH),
      testEnv,
      testCtx,
    );
    expect(mcpSlash.status).toBe(200);

    const cardSlash = await workerEntry.fetch(
      new Request(`${ORIGIN}/assistwen/.well-known/agent-card.json/`),
      testEnv,
      testCtx,
    );
    expect(cardSlash.status).toBe(200);
    expect((await cardSlash.json()) as { slug: string }).toMatchObject({ slug: 'assistwen' });
  });

  it('cancels disabled hero jobs before handleAlarm without burning SQL budget or poisoning idempotency', async () => {
    const ns = testEnv.HUB_SCHEDULER!;
    const isolatedStub = ns.get(ns.idFromName('disabled-cancel-check')) as unknown as DurableObjectStub<ColympusHubScheduler>;

    await runInDurableObject(isolatedStub, async (_instance, state) => {
      const storage = state.storage as unknown as DoAlarmStorageLike;
      let enabled: readonly string[] = ['assistwen'];
      let nowMs = Date.parse('2026-12-29T18:00:00.000Z');
      const controller = createHubSchedulerController(storage, {
        getEnabledSlugs: () => enabled,
        now: () => nowMs,
      });
      controller.init();

      const scheduled = await controller.scheduleHeroJob('assistwen', {
        taskName: 'digest',
        intervalMs: 60_000,
        initialDelayMs: 0,
        idempotencyKey: 'digest-once-key',
      });
      expect(scheduled.ok).toBe(true);

      // Disable assistwen before the alarm fires.
      enabled = [];
      const res = await controller.handleAlarm();
      expect(res.ok).toBe(true);
      expect(res.executed).toEqual([]);
      expect(res.skipped).toEqual([]);
      expect(controller.listHeroJobs('assistwen')).toEqual([]);
      expect(controller.listHeroTicks('assistwen')).toEqual([]);
      expect(await storage.getAlarm()).toBeNull();

      // Zero SQL alarm budget burned and zero idempotency row poisoned.
      const usage = getDurableObjectSqlUsage(storage, new Date(nowMs));
      expect(usage.alarms).toBe(0);
      const idemRows = storage.sql
        .exec('SELECT idempotency_key FROM do_alarm_idempotency')
        .toArray();
      expect(idemRows).toEqual([]);

      // Re-enabling assistwen allows reusing the same idempotencyKey cleanly.
      enabled = ['assistwen'];
      const rescheduled = await controller.scheduleHeroJob('assistwen', {
        taskName: 'digest',
        intervalMs: 60_000,
        initialDelayMs: 0,
        idempotencyKey: 'digest-once-key',
      });
      expect(rescheduled.ok).toBe(true);
      expect('deduplicated' in rescheduled && rescheduled.deduplicated).toBe(false);
      const secondRun = await controller.handleAlarm();
      expect(secondRun.executed.length).toBe(1);
      expect(controller.listHeroTicks('assistwen').length).toBe(1);
      await controller.cancelHeroJob('assistwen', 'digest');

      // Shared caller-supplied idempotencyKey across two heroes must NOT suppress the second hero.
      enabled = ['assistwen', 'legallas'];
      const sharedA = await controller.scheduleHeroJob('assistwen', {
        taskName: 'shared-run',
        intervalMs: 60_000,
        initialDelayMs: 0,
        oneShot: true,
        idempotencyKey: 'same-user-key',
      });
      const sharedB = await controller.scheduleHeroJob('legallas', {
        taskName: 'shared-run',
        intervalMs: 60_000,
        initialDelayMs: 0,
        oneShot: true,
        idempotencyKey: 'same-user-key',
      });
      expect(sharedA.ok).toBe(true);
      expect(sharedB.ok).toBe(true);
      expect('deduplicated' in sharedB && sharedB.deduplicated).toBe(false);
      const sharedRun = await controller.handleAlarm();
      expect(sharedRun.executed.length).toBe(2);
      expect(controller.listHeroTicks('legallas').length).toBe(1);
    });
  });

  it('schedules, isolates, fires, and cancels shared SQLite DO alarms with 0 Cron Triggers', async () => {
    const ns = testEnv.HUB_SCHEDULER!;
    const stub = ns.get(ns.idFromName('colympus-hub')) as unknown as {
      scheduleHeroJob(slug: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
      getStatus(): Promise<{ ok: boolean; cronTriggers: number; activeJobCount: number; nextAlarmAtMs: number | null }>;
    };

    // Disabled slug cannot schedule directly on the DO.
    const disabledAttempt = await stub.scheduleHeroJob('linken', {
      taskName: 'digest',
      intervalMs: 60_000,
    });
    expect(disabledAttempt.ok).toBe(false);
    expect(disabledAttempt.status).toBe(404);
    expect(disabledAttempt.reason).toBe('hero_disabled');

    // Schedule due jobs for both enabled heroes via their isolated MCP endpoints.
    const schedA = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        {
          jsonrpc: '2.0',
          id: 10,
          method: 'tools/call',
          params: {
            name: 'hero_schedule_job',
            arguments: { taskName: 'inbox-triage', intervalMs: 60_000, initialDelayMs: 0, payload: { tag: 'a' } },
          },
        },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    expect(schedA.status).toBe(200);
    const schedAJson = (await schedA.json()) as { result: { structuredContent: { ok: boolean } } };
    expect(schedAJson.result.structuredContent.ok).toBe(true);

    const schedB = await workerEntry.fetch(
      rpcPost(
        '/legallas/mcp',
        {
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: {
            name: 'hero_schedule_job',
            arguments: { taskName: 'nda-check', intervalMs: 120_000, initialDelayMs: 0, payload: { tag: 'b' } },
          },
        },
        LEGALLAS_AUTH,
      ),
      testEnv,
      testCtx,
    );
    expect(schedB.status).toBe(200);
    const schedBJson = (await schedB.json()) as { result: { structuredContent: { ok: boolean } } };
    expect(schedBJson.result.structuredContent.ok).toBe(true);

    // Assistwen cannot see or cancel Legallas's job.
    const statusA = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'hero_schedule_status', arguments: {} } },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    const statusAJson = (await statusA.json()) as {
      result: { structuredContent: { jobs: Array<{ jobId: string }> } };
    };
    expect(statusAJson.result.structuredContent.jobs.map((j) => j.jobId)).toEqual(['assistwen:inbox-triage']);

    const cancelCross = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        {
          jsonrpc: '2.0',
          id: 13,
          method: 'tools/call',
          params: { name: 'hero_cancel_job', arguments: { taskName: 'nda-check' } },
        },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    const cancelCrossJson = (await cancelCross.json()) as {
      result: { structuredContent: { cancelled: boolean } };
    };
    expect(cancelCrossJson.result.structuredContent.cancelled).toBe(false);

    // Fire the real SQLite DO alarm inside workerd.
    const ran = await runDurableObjectAlarm(ns.get(ns.idFromName('colympus-hub')));
    expect(ran).toBe(true);

    const afterA = await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'hero_schedule_status', arguments: {} } },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    const afterAJson = (await afterA.json()) as {
      result: { structuredContent: { recentTicks: Array<{ heroSlug: string; jobId: string }> } };
    };
    expect(afterAJson.result.structuredContent.recentTicks.length).toBeGreaterThanOrEqual(1);
    expect(afterAJson.result.structuredContent.recentTicks.every((t) => t.heroSlug === 'assistwen')).toBe(true);

    const afterB = await workerEntry.fetch(
      rpcPost(
        '/legallas/mcp',
        { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'hero_schedule_status', arguments: {} } },
        LEGALLAS_AUTH,
      ),
      testEnv,
      testCtx,
    );
    const afterBJson = (await afterB.json()) as {
      result: { structuredContent: { recentTicks: Array<{ heroSlug: string; jobId: string }> } };
    };
    expect(afterBJson.result.structuredContent.recentTicks.length).toBeGreaterThanOrEqual(1);
    expect(afterBJson.result.structuredContent.recentTicks.every((t) => t.heroSlug === 'legallas')).toBe(true);

    // Cancel both jobs and confirm alarm is cleared.
    await workerEntry.fetch(
      rpcPost(
        '/assistwen/mcp',
        { jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'hero_cancel_job', arguments: { taskName: 'inbox-triage' } } },
        ASSISTWEN_AUTH,
      ),
      testEnv,
      testCtx,
    );
    await workerEntry.fetch(
      rpcPost(
        '/legallas/mcp',
        { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'hero_cancel_job', arguments: { taskName: 'nda-check' } } },
        LEGALLAS_AUTH,
      ),
      testEnv,
      testCtx,
    );
    const finalStatus = await stub.getStatus();
    expect(finalStatus.cronTriggers).toBe(0);
    expect(finalStatus.activeJobCount).toBe(0);
    expect(finalStatus.nextAlarmAtMs).toBeNull();
    expect(await runDurableObjectAlarm(ns.get(ns.idFromName('colympus-hub')))).toBe(false);
  });

  it('keeps every Hero Agent independently deployable standalone in workerd', async () => {
    const standalone = createStandaloneHeroWorker('webseidon', {
      auth: { mode: 'bearer', bearerSecret: 'fixture-webseidon-standalone-0009' },
    });

    const health = await standalone.fetch(new Request('https://webseidon.workers.dev/health'));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      ok: true,
      mode: 'standalone',
      character: 'webseidon',
      cronTriggers: 0,
    });

    const card = await standalone.fetch(new Request('https://webseidon.workers.dev/.well-known/agent-card.json'));
    expect(card.status).toBe(200);
    expect(await card.json()).toMatchObject({
      slug: 'webseidon',
      mcpUrl: 'https://webseidon.workers.dev/mcp',
    });

    const unauth = await standalone.fetch(
      new Request('https://webseidon.workers.dev/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      }),
    );
    expect(unauth.status).toBe(401);

    const ok = await standalone.fetch(
      new Request('https://webseidon.workers.dev/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer fixture-webseidon-standalone-0009',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'hero_profile', arguments: {} },
        }),
      }),
    );
    expect(ok.status).toBe(200);
    const okJson = (await ok.json()) as { result: { structuredContent: { slug: string; mode: string } } };
    expect(okJson.result.structuredContent.slug).toBe('webseidon');
    expect(okJson.result.structuredContent.mode).toBe('standalone');

    // Unconfigured scheduler returns MCP isError: true on mutating scheduler tools.
    const unconfSched = await standalone.fetch(
      new Request('https://webseidon.workers.dev/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer fixture-webseidon-standalone-0009',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'hero_schedule_job', arguments: { taskName: 'ping', intervalMs: 60_000 } },
        }),
      }),
    );
    expect(unconfSched.status).toBe(200);
    const unconfSchedJson = (await unconfSched.json()) as {
      result: { isError?: boolean; structuredContent: { ok: boolean; status: number } };
    };
    expect(unconfSchedJson.result.isError).toBe(true);
    expect(unconfSchedJson.result.structuredContent.ok).toBe(false);
    expect(unconfSchedJson.result.structuredContent.status).toBe(503);
  });
});
