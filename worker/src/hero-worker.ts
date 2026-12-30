// SPDX-License-Identifier: Apache-2.0
// Standalone-deployable Hero Agent Worker factory (pure Web Standards, zero node:* imports).
// Each Hero Agent can run standalone at /mcp + /.well-known/agent-card.json + /health,
// or be mounted behind the optional Colympus Hub Dispatcher under /<slug>/*.

import {
  applySecurityHeaders,
  createAgentCardHandler,
  createMcpWorkerHandler,
  jsonResponse,
  type AuthGateConfig,
  type AuthMode,
  type McpToolDefinition,
  type RateLimitConfig,
} from '@colorado-startups/character-kit/worker';
import { getHubHeroMetadata, type HubHeroMetadata } from './roster-data.ts';

export const DEFAULT_HERO_WORKER_VERSION = '1.3.0';
const TASK_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_CACHED_ORIGINS = 8;

export interface HeroSchedulerJobInput {
  readonly taskName: string;
  readonly intervalMs: number;
  readonly payload?: unknown;
  readonly oneShot?: boolean;
  readonly initialDelayMs?: number;
  readonly idempotencyKey?: string;
}

export interface HeroSchedulerClient {
  scheduleJob(input: HeroSchedulerJobInput): Promise<Record<string, unknown>>;
  cancelJob(taskName: string): Promise<Record<string, unknown>>;
  listJobs(): Promise<readonly Record<string, unknown>[]>;
  listTicks(limit?: number): Promise<readonly Record<string, unknown>[]>;
}

export interface StandaloneHeroWorkerOptions {
  /** Mount prefix, e.g. "" for standalone or "/legallas" for Hub Dispatcher. */
  readonly basePath?: string;
  readonly version?: string;
  readonly auth?: AuthGateConfig;
  /** Optional auth mode advertised on A2A Agent Card when serving card-only (e.g. unconfigured hero). */
  readonly cardAuthMode?: AuthMode;
  readonly extraTools?: readonly McpToolDefinition[];
  readonly publicOrigin?: string;
  readonly rateLimit?: RateLimitConfig | false;
  readonly schedulerClient?: HeroSchedulerClient | null;
  readonly schedulerResolver?: (runtimeCtx: Record<string, unknown>) => HeroSchedulerClient | null;
}

export interface StandaloneHeroWorker {
  readonly slug: string;
  readonly hero: HubHeroMetadata;
  readonly basePath: string;
  readonly mcpPath: string;
  readonly agentCardPath: string;
  readonly handleRequest: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>;
  readonly fetch: (request: Request, env?: unknown, ctx?: unknown) => Promise<Response>;
}

export function validateHeroTaskName(taskName: unknown): string {
  if (typeof taskName !== 'string') {
    throw new TypeError('taskName must be a string matching /^[a-z0-9][a-z0-9._-]{0,63}$/');
  }
  const clean = taskName.trim().toLowerCase();
  if (!TASK_NAME_RE.test(clean)) {
    throw new RangeError('taskName must match /^[a-z0-9][a-z0-9._-]{0,63}$/');
  }
  return clean;
}

function normalizeBasePath(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return '';
  const withLead = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  let end = withLead.length;
  while (end > 1 && withLead.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return withLead.slice(0, end);
}

function normalizeHttpsOrigin(rawOrigin: string): string {
  const parsed = new URL(rawOrigin);
  if (!parsed.host || parsed.username || parsed.password) {
    throw new TypeError(`Invalid publicOrigin: ${rawOrigin}`);
  }
  return `https://${parsed.host}`;
}

function resolveCardOrigin(url: URL, publicOrigin: string | undefined): string {
  if (publicOrigin) {
    return normalizeHttpsOrigin(publicOrigin);
  }
  return `https://${url.host}`;
}

function resolveHeroMetadata(slugOrMeta: string | HubHeroMetadata): HubHeroMetadata {
  if (typeof slugOrMeta === 'string') {
    const found = getHubHeroMetadata(slugOrMeta);
    if (!found) {
      throw new TypeError(`Unknown Colympus Hero Agent slug: ${slugOrMeta}`);
    }
    return found;
  }
  if (!slugOrMeta || typeof slugOrMeta !== 'object' || !slugOrMeta.slug) {
    throw new TypeError('Hero Agent metadata with a valid slug is required');
  }
  return slugOrMeta;
}

function resolveAuthSchemes(mode: AuthMode): readonly string[] {
  if (mode === 'oauth') return Object.freeze(['oauth2']);
  if (mode === 'bearer') return Object.freeze(['bearer']);
  return Object.freeze(['none']);
}

function formatSchedulerToolResult(res: Record<string, unknown>) {
  if (res && res.ok === false) {
    return {
      content: [{ type: 'text', text: JSON.stringify(res) }],
      structuredContent: res,
      isError: true,
    };
  }
  return res;
}

function buildBuiltinHeroTools(
  hero: HubHeroMetadata,
  mode: 'standalone' | 'hub_dispatcher',
  getScheduler: (runtimeCtx: Record<string, unknown>) => HeroSchedulerClient | null,
): McpToolDefinition[] {
  return [
    {
      name: 'hero_profile',
      description: `Return profile metadata for Hero Agent ${hero.name}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: {
        title: `${hero.name} Profile`,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: async () => ({
        slug: hero.slug,
        name: hero.name,
        title: hero.title,
        role: hero.role,
        domain: hero.domain,
        wing: hero.wing,
        runtime: hero.runtime,
        handoffTargets: [...hero.handoffTargets],
        mode,
        cronTriggers: 0,
      }),
    },
    {
      name: 'hero_schedule_status',
      description: `List recurring DO alarm jobs and recent ticks scoped strictly to ${hero.name}.`,
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        additionalProperties: false,
      },
      annotations: {
        title: `${hero.name} Schedule Status`,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: async (args, ctx) => {
        const scheduler = getScheduler(ctx);
        if (!scheduler) {
          return {
            slug: hero.slug,
            schedulerConfigured: false,
            cronTriggers: 0,
            jobs: [],
            recentTicks: [],
          };
        }
        const rawLimit = args?.limit;
        const limit = typeof rawLimit === 'number' && Number.isInteger(rawLimit)
          ? Math.max(1, Math.min(50, rawLimit))
          : 20;
        const [jobs, recentTicks] = await Promise.all([
          scheduler.listJobs(),
          scheduler.listTicks(limit),
        ]);
        return {
          slug: hero.slug,
          schedulerConfigured: true,
          cronTriggers: 0,
          jobs: [...jobs],
          recentTicks: [...recentTicks],
        };
      },
    },
    {
      name: 'hero_schedule_job',
      description: `Schedule a DO alarm job strictly under ${hero.slug}:<taskName> with zero Cron Triggers.`,
      inputSchema: {
        type: 'object',
        properties: {
          taskName: { type: 'string', minLength: 1, maxLength: 64 },
          intervalMs: { type: 'integer', minimum: 60000 },
          initialDelayMs: { type: 'integer', minimum: 0 },
          oneShot: { type: 'boolean' },
          idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 },
          payload: { type: 'object' },
        },
        required: ['taskName', 'intervalMs'],
        additionalProperties: false,
      },
      annotations: {
        title: `Schedule ${hero.name} Job`,
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      handler: async (args, ctx) => {
        const scheduler = getScheduler(ctx);
        if (!scheduler) {
          return formatSchedulerToolResult({
            ok: false,
            status: 503,
            reason: 'scheduler_unconfigured',
            error: 'Durable Object alarm scheduler is not configured for this Hero Agent.',
          });
        }
        const taskName = validateHeroTaskName(args?.taskName);
        const intervalMs = args?.intervalMs;
        if (typeof intervalMs !== 'number' || !Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
          throw new RangeError('intervalMs must be a positive safe integer');
        }
        const initialDelayMs = args?.initialDelayMs;
        if (
          initialDelayMs !== undefined
          && (typeof initialDelayMs !== 'number' || !Number.isSafeInteger(initialDelayMs) || initialDelayMs < 0)
        ) {
          throw new RangeError('initialDelayMs must be a non-negative safe integer');
        }
        const idempotencyKey = typeof args?.idempotencyKey === 'string' ? args.idempotencyKey : undefined;
        const result = await scheduler.scheduleJob({
          taskName,
          intervalMs,
          ...(initialDelayMs !== undefined ? { initialDelayMs } : {}),
          ...(typeof args?.oneShot === 'boolean' ? { oneShot: args.oneShot } : {}),
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          ...(args?.payload !== undefined ? { payload: args.payload } : {}),
        });
        return formatSchedulerToolResult(result);
      },
    },
    {
      name: 'hero_cancel_job',
      description: `Cancel a scheduled DO alarm job strictly scoped to ${hero.slug}:<taskName>.`,
      inputSchema: {
        type: 'object',
        properties: {
          taskName: { type: 'string', minLength: 1, maxLength: 64 },
        },
        required: ['taskName'],
        additionalProperties: false,
      },
      annotations: {
        title: `Cancel ${hero.name} Job`,
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
      handler: async (args, ctx) => {
        const scheduler = getScheduler(ctx);
        if (!scheduler) {
          return formatSchedulerToolResult({
            ok: false,
            status: 503,
            reason: 'scheduler_unconfigured',
            error: 'Durable Object alarm scheduler is not configured for this Hero Agent.',
          });
        }
        const taskName = validateHeroTaskName(args?.taskName);
        const result = await scheduler.cancelJob(taskName);
        return formatSchedulerToolResult(result);
      },
    },
  ];
}

/**
 * Creates a standalone-deployable Web Standards Worker for a single Hero Agent.
 * Pass `basePath: '/<slug>'` only when mounted inside the optional Hub Dispatcher.
 */
export function createStandaloneHeroWorker(
  slugOrMeta: string | HubHeroMetadata,
  options: StandaloneHeroWorkerOptions = {},
): StandaloneHeroWorker {
  const hero = resolveHeroMetadata(slugOrMeta);
  const basePath = normalizeBasePath(options.basePath);
  const mode: 'standalone' | 'hub_dispatcher' = basePath ? 'hub_dispatcher' : 'standalone';
  const version = options.version ?? DEFAULT_HERO_WORKER_VERSION;
  const mcpPath = `${basePath}/mcp`;
  const agentCardPath = `${basePath}/.well-known/agent-card.json`;
  const publicOrigin = options.publicOrigin ? normalizeHttpsOrigin(options.publicOrigin) : undefined;
  const auth = options.auth ?? { mode: 'none' };
  const authSchemes = resolveAuthSchemes(options.cardAuthMode ?? auth.mode ?? 'none');

  const getScheduler = (runtimeCtx: Record<string, unknown>): HeroSchedulerClient | null => {
    if (typeof options.schedulerResolver === 'function') {
      return options.schedulerResolver(runtimeCtx);
    }
    return options.schedulerClient ?? null;
  };

  const tools: McpToolDefinition[] = [
    ...buildBuiltinHeroTools(hero, mode, getScheduler),
    ...(options.extraTools ? [...options.extraTools] : []),
  ];

  const cardHandlerCache = new Map<string, ReturnType<typeof createAgentCardHandler>>();
  function getCardHandler(origin: string) {
    const existing = cardHandlerCache.get(origin);
    if (existing) return existing;
    const handler = createAgentCardHandler(
      {
        slug: hero.slug,
        name: hero.name,
        role: hero.role,
        description: hero.domain,
        version,
        a2aUrl: `${origin}${basePath || ''}`,
        mcpUrl: `${origin}${mcpPath}`,
        authSchemes,
        handoffTargets: hero.handoffTargets,
        skills: [
          {
            id: 'hero-profile',
            name: `${hero.name} Profile`,
            description: hero.domain,
            tags: [hero.wing, hero.slug],
          },
          {
            id: 'hero-scheduler',
            name: `${hero.name} Alarm Scheduler`,
            description: 'Zero-Cron recurring DO alarm scheduling scoped to this Hero Agent.',
            tags: ['scheduler', 'zero-cron'],
          },
        ],
      },
      { path: agentCardPath },
    );
    if (cardHandlerCache.size < MAX_CACHED_ORIGINS) {
      cardHandlerCache.set(origin, handler);
    }
    return handler;
  }

  const mcpHandler = createMcpWorkerHandler({
    server: {
      name: `colympus-${hero.slug}`,
      version,
    },
    instructions: `Hero Agent ${hero.name} (${hero.role}). Powered by AI. Zero Cron Triggers.`,
    mcpPath,
    tools,
    auth,
    rateLimit: options.rateLimit,
    cardExtras: mode === 'hub_dispatcher' && auth.mode === 'oauth'
      ? (origin) => ({
          oauth_protected_resource: `${origin}/.well-known/oauth-protected-resource${mcpPath}`,
        })
      : undefined,
    fallback: async (request, runtimeCtx) => {
      const url = new URL(request.url);
      if (mode === 'standalone' && url.pathname === '/health') {
        if (request.method === 'GET' || request.method === 'HEAD') {
          const payload = {
            ok: true,
            mode: 'standalone',
            character: hero.slug,
            version,
            cronTriggers: 0,
          };
          if (request.method === 'HEAD') {
            return applySecurityHeaders(
              new Response(null, {
                status: 200,
                headers: { 'content-type': 'application/json; charset=utf-8' },
              }),
              { cacheControl: 'no-store' },
            );
          }
          return jsonResponse(payload, 200, undefined, { cacheControl: 'no-store' });
        }
        return applySecurityHeaders(
          new Response(JSON.stringify({ error: 'method_not_allowed' }), {
            status: 405,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              allow: 'GET, HEAD',
            },
          }),
          { cacheControl: 'no-store' },
        );
      }
      if (url.pathname === agentCardPath) {
        const cardOrigin = resolveCardOrigin(url, publicOrigin);
        const cardRes = await getCardHandler(cardOrigin)(request, runtimeCtx);
        if (cardRes) return cardRes;
      }
      return null;
    },
  });

  const handleRequest = async (
    request: Request,
    runtimeCtx: Record<string, unknown> = {},
  ): Promise<Response> => {
    const url = new URL(request.url);
    if (url.pathname === agentCardPath) {
      const cardOrigin = resolveCardOrigin(url, publicOrigin);
      const cardRes = await getCardHandler(cardOrigin)(request, runtimeCtx);
      if (cardRes) return cardRes;
    }
    return mcpHandler(request, runtimeCtx);
  };

  return Object.freeze({
    slug: hero.slug,
    hero,
    basePath,
    mcpPath,
    agentCardPath,
    handleRequest,
    fetch: (request: Request, env?: unknown, ctx?: unknown) =>
      handleRequest(request, { env, ctx }),
  });
}
