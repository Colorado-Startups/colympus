// SPDX-License-Identifier: Apache-2.0
// Cloudflare Worker entrypoint for the optional Colympus Hub Dispatcher (0 Cron Triggers).

import type { AuthMode } from '@colorado-startups/character-kit/worker';
import {
  createHubDispatcher,
  heroTokenEnvKey,
  parseEnabledSlugs,
  resolveHubAuthConfigFromEnv,
  type HubDispatcher,
} from './dispatcher.ts';
import type { HeroSchedulerClient } from './hero-worker.ts';
import { ColympusHubScheduler } from './scheduler-do.ts';

export { ColympusHubScheduler };

const MIN_BEARER_SECRET_LENGTH = 16;

interface HubSchedulerStubLike {
  scheduleHeroJob(heroSlug: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
  cancelHeroJob(heroSlug: string, taskName: string): Promise<Record<string, unknown>>;
  listHeroJobs(heroSlug: string): Promise<readonly Record<string, unknown>[]>;
  listHeroTicks(heroSlug: string, limit?: number): Promise<readonly Record<string, unknown>[]>;
}

export interface HubDispatcherEnv {
  readonly COLYMPUS_ENABLED_SLUGS?: string;
  readonly COLYMPUS_HUB_AUTH_MODE?: string;
  readonly COLYMPUS_PUBLIC_ORIGIN?: string;
  readonly HUB_SCHEDULER?: DurableObjectNamespace;
  readonly [key: string]: unknown;
}

const dispatcherCache = new WeakMap<object, { key: string; dispatcher: HubDispatcher }>();

function resolveAuthMode(raw: string | undefined): AuthMode {
  if (raw === 'none') return 'none';
  return 'bearer';
}

function createScopedSchedulerClient(
  namespace: DurableObjectNamespace,
  slug: string,
): HeroSchedulerClient {
  const getStub = (): HubSchedulerStubLike => {
    const id = namespace.idFromName('colympus-hub');
    return namespace.get(id) as unknown as HubSchedulerStubLike;
  };
  return {
    scheduleJob: (input) => getStub().scheduleHeroJob(slug, { ...input }),
    cancelJob: (taskName) => getStub().cancelHeroJob(slug, taskName),
    listJobs: () => getStub().listHeroJobs(slug),
    listTicks: (limit) => getStub().listHeroTicks(slug, limit),
  };
}

function getDispatcherForEnv(env: HubDispatcherEnv): HubDispatcher {
  const enabledSlugs = parseEnabledSlugs(env.COLYMPUS_ENABLED_SLUGS);
  const authMode = resolveAuthMode(env.COLYMPUS_HUB_AUTH_MODE);
  const publicOrigin = typeof env.COLYMPUS_PUBLIC_ORIGIN === 'string' && env.COLYMPUS_PUBLIC_ORIGIN.trim()
    ? env.COLYMPUS_PUBLIC_ORIGIN.trim()
    : undefined;
  const hasScheduler = Boolean(env.HUB_SCHEDULER);
  const cacheKey = `${enabledSlugs.join(',')}|${authMode}|${publicOrigin ?? ''}|${hasScheduler ? '1' : '0'}`;

  const cached = dispatcherCache.get(env);
  if (cached && cached.key === cacheKey) {
    return cached.dispatcher;
  }

  const { authBySlug } = resolveHubAuthConfigFromEnv(enabledSlugs, env, authMode);
  const dispatcher = createHubDispatcher({
    enabledSlugs,
    authMode,
    authBySlug,
    publicOrigin,
    schedulerConfigured: hasScheduler,
    schedulerForSlug: hasScheduler
      ? (slug, runtimeCtx) => {
          const runtimeEnv = runtimeCtx.env as HubDispatcherEnv | undefined;
          const ns = runtimeEnv?.HUB_SCHEDULER;
          return ns ? createScopedSchedulerClient(ns, slug) : null;
        }
      : undefined,
    isHeroAuthConfigured: (slug, runtimeCtx) => {
      if (authMode === 'none') return true;
      const runtimeEnv = (runtimeCtx.env as HubDispatcherEnv | undefined) ?? env;
      const secret = runtimeEnv[heroTokenEnvKey(slug)];
      return typeof secret === 'string' && secret.length >= MIN_BEARER_SECRET_LENGTH;
    },
  });

  dispatcherCache.set(env, { key: cacheKey, dispatcher });
  return dispatcher;
}

export default {
  fetch(request: Request, env: HubDispatcherEnv, ctx: ExecutionContext): Promise<Response> {
    return getDispatcherForEnv(env).handleRequest(request, { env, ctx });
  },
};
