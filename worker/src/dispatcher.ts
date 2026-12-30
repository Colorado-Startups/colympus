// SPDX-License-Identifier: Apache-2.0
// Optional 1-Worker multi-hero Hub Dispatcher (pure Web Standards, zero node:* or cloudflare:* imports).
// Routes /<slug>/mcp, /<slug>/.well-known/agent-card.json, and /health strictly for enabled slugs.

import {
  applySecurityHeaders,
  createAuthGate,
  etagMatches,
  jsonResponse,
  makeServerCardEtag,
  timingSafeEqual,
  type AuthGateConfig,
  type AuthMode,
  type McpToolDefinition,
  type RateLimitConfig,
} from '@colorado-startups/character-kit/worker';
import {
  createStandaloneHeroWorker,
  DEFAULT_HERO_WORKER_VERSION,
  validateHeroTaskName,
  type HeroSchedulerClient,
  type HeroSchedulerJobInput,
  type StandaloneHeroWorker,
} from './hero-worker.ts';
import {
  getHubHeroMetadata,
  HERO_SLUG_RE,
  heroTokenEnvKey,
  HUB_ROSTER_BY_SLUG,
  HUB_ROSTER_CHARACTERS,
  parseEnabledSlugs,
  type HubHeroMetadata,
} from './roster-data.ts';

export {
  createStandaloneHeroWorker,
  getHubHeroMetadata,
  HERO_SLUG_RE,
  heroTokenEnvKey,
  HUB_ROSTER_BY_SLUG,
  HUB_ROSTER_CHARACTERS,
  parseEnabledSlugs,
  validateHeroTaskName,
  type HeroSchedulerClient,
  type HeroSchedulerJobInput,
  type HubHeroMetadata,
  type StandaloneHeroWorker,
};

export type StandaloneHeroHandlerLike =
  | ((request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response> | Response)
  | { fetch: (request: Request, env?: unknown, ctx?: unknown) => Promise<Response> | Response };

export interface HubDispatcherConfig {
  readonly enabledSlugs: readonly string[];
  readonly authMode?: AuthMode;
  readonly authBySlug?: Readonly<Record<string, AuthGateConfig>>;
  readonly customHandlers?: Readonly<Record<string, StandaloneHeroHandlerLike>>;
  readonly extraToolsBySlug?: Readonly<Record<string, readonly McpToolDefinition[]>>;
  readonly schedulerForSlug?: (slug: string, runtimeCtx: Record<string, unknown>) => HeroSchedulerClient | null;
  readonly schedulerConfigured?: boolean;
  readonly isHeroAuthConfigured?: (slug: string, runtimeCtx: Record<string, unknown>) => boolean;
  readonly publicOrigin?: string;
  readonly version?: string;
  readonly rateLimit?: RateLimitConfig | false;
}

export interface HubDispatcher {
  readonly enabledSlugs: readonly string[];
  readonly authMode: AuthMode;
  readonly fetch: (request: Request, env?: unknown, ctx?: unknown) => Promise<Response>;
  readonly handleRequest: (request: Request, runtimeCtx?: Record<string, unknown>) => Promise<Response>;
}

interface MountedHero {
  readonly slug: string;
  readonly authMode: AuthMode;
  readonly authConfigured: boolean;
  readonly externalAuthGate: ReturnType<typeof createAuthGate> | null;
  readonly customHandler: StandaloneHeroHandlerLike | null;
  readonly worker: StandaloneHeroWorker | null;
}

const MIN_BEARER_SECRET_LENGTH = 16;
const OAUTH_PRM_PREFIX = '/.well-known/oauth-protected-resource/';
const AGENT_CARD_SUFFIX = '/.well-known/agent-card.json';

function uniformNotFound(): Response {
  return jsonResponse({ error: 'not_found' }, 404, undefined, { cacheControl: 'no-store' });
}

function unconfiguredAuthResponse(): Response {
  return jsonResponse({ error: 'hero_auth_unconfigured' }, 503, undefined, { cacheControl: 'no-store' });
}

function hasValidBearerAuthConfig(cfg: AuthGateConfig | undefined): boolean {
  if (!cfg) return false;
  if (typeof cfg.verifyBearer === 'function') return true;
  return typeof cfg.bearerSecret === 'string' && cfg.bearerSecret.length >= MIN_BEARER_SECRET_LENGTH;
}

function isAuthConfigReady(cfg: AuthGateConfig | undefined, mode: AuthMode): boolean {
  if (mode === 'none') return true;
  if (mode === 'bearer') return hasValidBearerAuthConfig(cfg);
  if (mode === 'oauth') {
    return Boolean(
      cfg
      && (typeof cfg.verifyToken === 'function' || typeof cfg.verifySession === 'function'),
    );
  }
  return false;
}

function hasUnsafePathSequence(rawPathname: string): boolean {
  const lower = rawPathname.toLowerCase();
  if (
    lower.includes('%2f')
    || lower.includes('%5c')
    || lower.includes('%2e')
    || lower.includes('%00')
    || lower.includes('\\')
  ) {
    return true;
  }
  if (rawPathname.includes('//') || rawPathname.includes('/..') || rawPathname.includes('../')) {
    return true;
  }
  return false;
}

function parseHeroRoute(pathname: string): { slug: string; route: 'mcp' | 'agent-card' } | null {
  if (hasUnsafePathSequence(pathname)) return null;
  if (!pathname.startsWith('/')) return null;
  const secondSlash = pathname.indexOf('/', 1);
  if (secondSlash <= 1) return null;
  const slug = pathname.slice(1, secondSlash);
  if (!HERO_SLUG_RE.test(slug)) return null;
  const rest = pathname.slice(secondSlash);
  if (rest === '/mcp') {
    return { slug, route: 'mcp' };
  }
  if (rest === AGENT_CARD_SUFFIX) {
    return { slug, route: 'agent-card' };
  }
  return null;
}

function parseOauthPrmSlug(pathname: string): string | null {
  if (hasUnsafePathSequence(pathname)) return null;
  if (!pathname.startsWith(OAUTH_PRM_PREFIX) || !pathname.endsWith('/mcp')) return null;
  const slug = pathname.slice(OAUTH_PRM_PREFIX.length, pathname.length - '/mcp'.length);
  if (!HERO_SLUG_RE.test(slug)) return null;
  return slug;
}

function rewritePath(request: Request, targetPath: string): Request {
  const rewrittenUrl = new URL(request.url);
  rewrittenUrl.pathname = targetPath;
  return new Request(rewrittenUrl.toString(), request);
}

async function adaptCustomHeroCardResponse(
  handler: StandaloneHeroHandlerLike,
  request: Request,
  origin: string,
  slug: string,
  runtimeCtx: Record<string, unknown>,
): Promise<Response> {
  const ifNoneMatch = request.headers.get('if-none-match');
  const cardReq = rewritePath(request, '/.well-known/agent-card.json');
  const fwdHeaders = new Headers(cardReq.headers);
  fwdHeaders.delete('if-none-match');
  const upstreamMethod = request.method === 'HEAD' ? 'GET' : request.method;
  const uncachedReq = new Request(cardReq.url, {
    method: upstreamMethod,
    headers: fwdHeaders,
  });

  const upstream = await invokeCustomHandler(handler, uncachedReq, {
    ...runtimeCtx,
    heroSlug: slug,
  });
  const ct = (upstream.headers.get('content-type') ?? '').toLowerCase();
  if (upstream.status !== 200 || !ct.includes('json')) {
    return upstream;
  }

  const parsed: unknown = await upstream.json();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return upstream;
  }
  const card = parsed as Record<string, unknown>;
  const rootMcp = `${origin}/mcp`;
  const scopedMcp = `${origin}/${slug}/mcp`;
  if (card.mcpUrl === rootMcp) {
    card.mcpUrl = scopedMcp;
  }
  const body = `${JSON.stringify(card, null, 2)}\n`;
  const etag = makeServerCardEtag(body);
  const headers = new Headers(upstream.headers);
  headers.delete('content-length');
  headers.set('etag', etag);
  if (etagMatches(ifNoneMatch, etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    status: 200,
    headers,
  });
}

function rewriteOauthWwwAuthenticate(response: Response, origin: string, slug: string): Response {
  const raw = response.headers.get('www-authenticate');
  if (!raw || !raw.includes('resource_metadata=')) return response;
  const rootMarker = `resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
  if (!raw.includes(rootMarker)) return response;
  const scopedMarker = `resource_metadata="${origin}/.well-known/oauth-protected-resource/${slug}/mcp"`;
  const headers = new Headers(response.headers);
  headers.set('www-authenticate', raw.replace(rootMarker, scopedMarker));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function invokeCustomHandler(
  handler: StandaloneHeroHandlerLike,
  request: Request,
  runtimeCtx: Record<string, unknown>,
): Promise<Response> | Response {
  if (typeof handler === 'function') {
    return handler(request, runtimeCtx);
  }
  return handler.fetch(request, runtimeCtx.env, runtimeCtx.ctx);
}

/**
 * Resolves per-hero bearer auth configurations strictly from `HERO_TOKEN_<SLUG>` env entries.
 * Never shares one hero's token with another hero and never falls back to unauthenticated mode.
 */
export function resolveHubAuthConfigFromEnv(
  enabledSlugs: readonly string[],
  env: Readonly<Record<string, unknown>>,
  authMode: AuthMode = 'bearer',
): {
  readonly authBySlug: Readonly<Record<string, AuthGateConfig>>;
  readonly unconfiguredSlugs: readonly string[];
} {
  const authBySlug: Record<string, AuthGateConfig> = Object.create(null);
  const unconfiguredSlugs: string[] = [];

  for (const slug of enabledSlugs) {
    if (authMode === 'none') {
      authBySlug[slug] = { mode: 'none' };
      continue;
    }
    const tokenKey = heroTokenEnvKey(slug);
    const readSecret = (): string | null => {
      const candidate = env[tokenKey];
      return typeof candidate === 'string' && candidate.length >= MIN_BEARER_SECRET_LENGTH
        ? candidate
        : null;
    };
    if (!readSecret()) {
      unconfiguredSlugs.push(slug);
    }
    authBySlug[slug] = {
      mode: 'bearer',
      verifyBearer: async (token) => {
        const expected = readSecret();
        if (!expected) return false;
        const ok = await timingSafeEqual(token, expected);
        return ok ? { slug, via: 'bearer' } : false;
      },
    };
  }

  return {
    authBySlug: Object.freeze(authBySlug),
    unconfiguredSlugs: Object.freeze(unconfiguredSlugs),
  };
}

/**
 * Creates the optional 1-Worker multi-hero Hub Dispatcher routing `/<slug>/mcp`,
 * `/<slug>/.well-known/agent-card.json`, and `/health` strictly for enabled slugs.
 */
export function createHubDispatcher(config: HubDispatcherConfig): HubDispatcher {
  if (!config || typeof config !== 'object') {
    throw new TypeError('createHubDispatcher requires a config object');
  }
  const version = config.version ?? DEFAULT_HERO_WORKER_VERSION;
  const globalAuthMode: AuthMode = config.authMode ?? 'bearer';
  if (globalAuthMode !== 'bearer' && globalAuthMode !== 'oauth' && globalAuthMode !== 'none') {
    throw new TypeError(`Unsupported hub authMode: ${String(globalAuthMode)}`);
  }

  const enabledSlugs = parseEnabledSlugs(config.enabledSlugs);
  const mountedBySlug = new Map<string, MountedHero>();
  const authBySlug = config.authBySlug ?? {};
  const customHandlers = config.customHandlers ?? {};
  const extraToolsBySlug = config.extraToolsBySlug ?? {};

  for (const slug of enabledSlugs) {
    const rawAuthCfg = Object.hasOwn(authBySlug, slug) ? authBySlug[slug] : undefined;
    const effectiveMode: AuthMode = rawAuthCfg?.mode ?? globalAuthMode;
    const hasExternalServers = Array.isArray(rawAuthCfg?.authorizationServers)
      && rawAuthCfg.authorizationServers.some((s) => typeof s === 'string' && s.trim().length > 0);
    if (
      effectiveMode === 'oauth'
      && rawAuthCfg?.authorizationServer
      && !(typeof rawAuthCfg.authorizationServer.issuer === 'string' && rawAuthCfg.authorizationServer.issuer.trim().length > 0)
      && !hasExternalServers
    ) {
      throw new TypeError(
        `Hub OAuth hero "${slug}" requires an explicit external authorizationServer.issuer or authorizationServers.`,
      );
    }
    const authConfigured = isAuthConfigReady(rawAuthCfg, effectiveMode);
    const customHandler = Object.hasOwn(customHandlers, slug) ? customHandlers[slug] ?? null : null;

    if (customHandler) {
      mountedBySlug.set(slug, {
        slug,
        authMode: effectiveMode,
        authConfigured,
        externalAuthGate: authConfigured ? createAuthGate(rawAuthCfg ?? { mode: effectiveMode }) : null,
        customHandler,
        worker: null,
      });
      continue;
    }

    const heroWorker = authConfigured
      ? createStandaloneHeroWorker(slug, {
          basePath: `/${slug}`,
          version,
          auth: rawAuthCfg ?? { mode: effectiveMode },
          extraTools: Object.hasOwn(extraToolsBySlug, slug) ? extraToolsBySlug[slug] : undefined,
          publicOrigin: config.publicOrigin,
          rateLimit: config.rateLimit,
          schedulerResolver: config.schedulerForSlug
            ? (runtimeCtx) => config.schedulerForSlug!(slug, runtimeCtx)
            : undefined,
        })
      : null;

    const cardOnlyWorker = !authConfigured
      ? createStandaloneHeroWorker(slug, {
          basePath: `/${slug}`,
          version,
          auth: { mode: 'none' },
          cardAuthMode: effectiveMode,
          publicOrigin: config.publicOrigin,
          rateLimit: config.rateLimit,
        })
      : null;

    mountedBySlug.set(slug, {
      slug,
      authMode: effectiveMode,
      authConfigured,
      externalAuthGate: null,
      customHandler: null,
      worker: heroWorker ?? cardOnlyWorker,
    });
  }

  const handleRequest = async (
    request: Request,
    runtimeCtx: Record<string, unknown> = {},
  ): Promise<Response> => {
    const url = new URL(request.url);
    const pathname = url.pathname.length > 1 && url.pathname.endsWith('/')
      ? url.pathname.slice(0, -1)
      : url.pathname;
    const normalizedRequest = pathname === url.pathname
      ? request
      : rewritePath(request, pathname);

    // 1. Hub health probe.
    if (pathname === '/health') {
      if (request.method === 'GET' || request.method === 'HEAD') {
        if (request.method === 'HEAD') {
          return applySecurityHeaders(
            new Response(null, {
              status: 200,
              headers: { 'content-type': 'application/json; charset=utf-8' },
            }),
            { cacheControl: 'no-store' },
          );
        }
        return jsonResponse(
          {
            ok: true,
            service: 'colympus-hub-dispatcher',
            version,
            mode: 'hub_dispatcher',
            cronTriggers: 0,
            enabledSlugs: [...enabledSlugs],
            enabledCount: enabledSlugs.length,
            scheduler: {
              kind: 'durable_object_alarm',
              bindingConfigured: Boolean(config.schedulerConfigured ?? config.schedulerForSlug),
            },
          },
          200,
          undefined,
          { cacheControl: 'no-store' },
        );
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

    // 2. RFC 9728 path-scoped OAuth Protected Resource Metadata for enabled oauth heroes only.
    const prmSlug = parseOauthPrmSlug(pathname);
    if (prmSlug !== null) {
      const mounted = mountedBySlug.get(prmSlug);
      if (!mounted || mounted.authMode !== 'oauth' || !mounted.authConfigured) {
        return uniformNotFound();
      }
      if (mounted.customHandler && mounted.externalAuthGate) {
        const prm = mounted.externalAuthGate.protectedResourceMetadata(url.origin, `/${prmSlug}/mcp`);
        if (!prm) return uniformNotFound();
        return jsonResponse(prm, 200, undefined, { cacheControl: 'no-store' });
      }
      if (mounted.worker) {
        return mounted.worker.handleRequest(normalizedRequest, runtimeCtx);
      }
      return uniformNotFound();
    }

    // 3. Strictly scoped hero routes: /<slug>/mcp and /<slug>/.well-known/agent-card.json.
    const parsedRoute = parseHeroRoute(pathname);
    if (!parsedRoute) {
      return uniformNotFound();
    }

    // FAIL-CLOSED ENABLED CHECK FIRST: never read Authorization headers or secrets for disabled slugs.
    const mounted = mountedBySlug.get(parsedRoute.slug);
    if (!mounted) {
      return uniformNotFound();
    }

    if (parsedRoute.route === 'agent-card') {
      if (mounted.customHandler) {
        return adaptCustomHeroCardResponse(
          mounted.customHandler,
          normalizedRequest,
          url.origin,
          mounted.slug,
          runtimeCtx,
        );
      }
      if (mounted.worker) {
        return mounted.worker.handleRequest(normalizedRequest, runtimeCtx);
      }
      return uniformNotFound();
    }

    // MCP route: strict per-hero auth isolation and fail-closed 503 when unconfigured.
    const runtimeAuthReady = config.isHeroAuthConfigured
      ? config.isHeroAuthConfigured(mounted.slug, runtimeCtx)
      : true;
    if (!mounted.authConfigured || !runtimeAuthReady) {
      return unconfiguredAuthResponse();
    }

    if (mounted.customHandler) {
      if (!mounted.externalAuthGate) {
        return unconfiguredAuthResponse();
      }
      const authResult = await mounted.externalAuthGate.authenticate(normalizedRequest, new URL(normalizedRequest.url));
      if (!authResult.ok) {
        const unauthRes = jsonResponse(
          { error: authResult.error ?? 'unauthorized' },
          authResult.status ?? 401,
          authResult.headers,
          { cacheControl: 'no-store' },
        );
        return mounted.authMode === 'oauth'
          ? rewriteOauthWwwAuthenticate(unauthRes, url.origin, mounted.slug)
          : unauthRes;
      }
      return await invokeCustomHandler(
        mounted.customHandler,
        rewritePath(normalizedRequest, '/mcp'),
        { ...runtimeCtx, auth: authResult, heroSlug: mounted.slug },
      );
    }

    if (mounted.worker) {
      const response = await mounted.worker.handleRequest(normalizedRequest, runtimeCtx);
      if (mounted.authMode === 'oauth' && response.status === 401) {
        return rewriteOauthWwwAuthenticate(response, url.origin, mounted.slug);
      }
      return response;
    }

    return uniformNotFound();
  };

  return Object.freeze({
    enabledSlugs,
    authMode: globalAuthMode,
    handleRequest,
    fetch: (request: Request, env?: unknown, ctx?: unknown) =>
      handleRequest(request, { env, ctx }),
  });
}
