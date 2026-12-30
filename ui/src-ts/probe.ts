import { validatePersistedMcpUrl } from './state.ts';
import { isBlockedHostname } from './url-safety.ts';

export type ProbeState =
  | 'sample'
  | 'probing'
  | 'connected'
  | 'auth_required'
  | 'error'
  | 'unavailable';

export interface AgentCardProbeResult {
  readonly url: string;
  readonly reachable: boolean;
  readonly status: number | null;
  readonly name?: string;
  readonly version?: string;
  readonly protocolVersion?: string;
  readonly skillsCount?: number;
  readonly error?: string;
}

export interface EndpointProbeResult {
  readonly state: ProbeState;
  readonly url: string | null;
  readonly mcpStatus: number | null;
  readonly mcpDetail: string;
  readonly label: string;
  readonly agentCard: AgentCardProbeResult | null;
  readonly checkedAt: string;
}

export interface PublicHttpsFetchResponse {
  status?: unknown;
  bodyPrefix?: unknown;
  bodyBytes?: unknown;
  hasCspHeaders?: unknown;
}

export type PublicHttpsFetcher = (
  url: string,
  maxBytes?: number | null,
) => Promise<PublicHttpsFetchResponse>;

export type ProbeValidationResult =
  | { ok: true; url: string; agentCardUrl: string }
  | { ok: false; error: string };

const DEFAULT_PROBE_TIMEOUT_MS = 8_000;
const MCP_PROBE_MAX_BYTES = 32_768;
const AGENT_CARD_PROBE_MAX_BYTES = 65_536;
const MAX_DISPLAY_TEXT_LEN = 120;

function sanitizeDisplayText(raw: unknown, maxLen = MAX_DISPLAY_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i += 1) {
    const code = raw.charCodeAt(i);
    if (code >= 32 && code !== 127) {
      out += raw[i];
    }
  }
  return out.trim();
}

export function validateProbeEndpointUrl(rawUrl: string): ProbeValidationResult {
  const validUrl = validatePersistedMcpUrl(rawUrl);
  if (!validUrl) {
    return {
      ok: false,
      error: 'Enter a valid public https://.../mcp URL without credentials, placeholders, or blocked hosts.',
    };
  }
  const parsed = new URL(validUrl);
  const blockedReason = isBlockedHostname(parsed.hostname);
  if (blockedReason) {
    return { ok: false, error: blockedReason };
  }

  const trimmedPath = parsed.pathname.length > 1 && parsed.pathname.endsWith('/')
    ? parsed.pathname.slice(0, -1)
    : parsed.pathname;
  const hubMatch = /^\/([a-z0-9][a-z0-9-]{0,63})\/mcp$/.exec(trimmedPath);
  const agentCardPath = hubMatch
    ? `/${hubMatch[1]}/.well-known/agent-card.json`
    : '/.well-known/agent-card.json';
  const agentCardUrl = new URL(agentCardPath, validUrl).toString();
  return { ok: true, url: validUrl, agentCardUrl };
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const bounded = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_PROBE_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${bounded}ms.`));
        }, bounded);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeHttpStatus(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 100 || raw > 599) {
    return null;
  }
  return raw;
}

async function probeAgentCard(
  agentCardUrl: string,
  fetchPublicHttps: PublicHttpsFetcher,
  timeoutMs: number,
): Promise<AgentCardProbeResult> {
  try {
    const resp = await withTimeout(
      fetchPublicHttps(agentCardUrl, AGENT_CARD_PROBE_MAX_BYTES),
      timeoutMs,
      'A2A agent card probe',
    );
    const status = normalizeHttpStatus(resp?.status);
    if (status === null) {
      return {
        url: agentCardUrl,
        reachable: false,
        status: null,
        error: 'Invalid probe response',
      };
    }
    if (status < 200 || status >= 300) {
      return {
        url: agentCardUrl,
        reachable: false,
        status,
        error: `HTTP ${status}`,
      };
    }
    const doc = parseJsonObject(resp?.bodyPrefix);
    if (!doc) {
      return {
        url: agentCardUrl,
        reachable: false,
        status,
        error: 'Invalid JSON body',
      };
    }
    const name = sanitizeDisplayText(doc.name);
    const version = sanitizeDisplayText(doc.version);
    const protocolVersion = sanitizeDisplayText(doc.protocolVersion ?? doc.schemaVersion);
    const skillsCount = Array.isArray(doc.skills) ? doc.skills.length : undefined;
    return {
      url: agentCardUrl,
      reachable: true,
      status,
      ...(name ? { name } : {}),
      ...(version ? { version } : {}),
      ...(protocolVersion ? { protocolVersion } : {}),
      ...(skillsCount !== undefined ? { skillsCount } : {}),
    };
  } catch (err) {
    return {
      url: agentCardUrl,
      reachable: false,
      status: null,
      error: sanitizeDisplayText(err instanceof Error ? err.message : String(err)) || 'Probe failed',
    };
  }
}

export async function probeHeroEndpoint(opts: {
  rawUrl: string;
  fetchPublicHttps: PublicHttpsFetcher | null;
  timeoutMs?: number;
}): Promise<EndpointProbeResult> {
  const checkedAt = new Date().toISOString();
  const cleanRaw = typeof opts.rawUrl === 'string' ? opts.rawUrl.trim() : '';

  if (!cleanRaw) {
    return {
      state: 'sample',
      url: null,
      mcpStatus: null,
      mcpDetail: 'No endpoint configured. Running in Sample Mode.',
      label: 'Sample Mode',
      agentCard: null,
      checkedAt,
    };
  }

  const validation = validateProbeEndpointUrl(cleanRaw);
  if (!validation.ok) {
    return {
      state: 'error',
      url: null,
      mcpStatus: null,
      mcpDetail: validation.error,
      label: 'Probe Blocked',
      agentCard: null,
      checkedAt,
    };
  }

  if (!opts.fetchPublicHttps) {
    return {
      state: 'unavailable',
      url: validation.url,
      mcpStatus: null,
      mcpDetail: 'Desktop app required for live HTTPS endpoint probe.',
      label: 'Sample Mode',
      agentCard: null,
      checkedAt,
    };
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  let state: ProbeState = 'error';
  let label = 'Endpoint Error';
  let mcpStatus: number | null = null;
  let mcpDetail = 'Endpoint check failed.';
  let gotHttpResponse = false;

  try {
    const resp = await withTimeout(
      opts.fetchPublicHttps(validation.url, MCP_PROBE_MAX_BYTES),
      timeoutMs,
      'MCP endpoint probe',
    );
    mcpStatus = normalizeHttpStatus(resp?.status);
    if (mcpStatus === null) {
      state = 'error';
      label = 'Endpoint Error';
      mcpDetail = 'Unexpected response from native probe.';
    } else {
      gotHttpResponse = true;
      if (mcpStatus >= 200 && mcpStatus < 300) {
        state = 'connected';
        label = 'Connected';
        const doc = parseJsonObject(resp?.bodyPrefix);
        const service = doc ? sanitizeDisplayText(doc.service ?? doc.name) : '';
        const proto = doc ? sanitizeDisplayText(doc.mcp_protocol_version ?? doc.version) : '';
        if (service && proto) {
          mcpDetail = `HTTP ${mcpStatus} (${service}, protocol ${proto})`;
        } else if (service) {
          mcpDetail = `HTTP ${mcpStatus} (${service})`;
        } else {
          mcpDetail = `HTTP ${mcpStatus} (/mcp reachable)`;
        }
      } else if (mcpStatus === 405) {
        state = 'connected';
        label = 'Connected';
        mcpDetail = 'HTTP 405 (Streamable HTTP POST-only /mcp reachable)';
      } else if (mcpStatus === 401 || mcpStatus === 403) {
        state = 'auth_required';
        label = 'Auth Required';
        mcpDetail = `HTTP ${mcpStatus} (endpoint reachable; authorization required)`;
      } else if (mcpStatus >= 300 && mcpStatus < 400) {
        state = 'error';
        label = 'Endpoint Error';
        mcpDetail = `HTTP ${mcpStatus} (redirects are disabled for security)`;
      } else {
        state = 'error';
        label = 'Endpoint Error';
        mcpDetail = `HTTP ${mcpStatus} from /mcp endpoint`;
      }
    }
  } catch (err) {
    state = 'error';
    label = 'Endpoint Error';
    mcpDetail =
      sanitizeDisplayText(err instanceof Error ? err.message : String(err)) ||
      'Unable to reach /mcp endpoint.';
  }

  const rootCardUrl = new URL('/.well-known/agent-card.json', validation.url).toString();
  let agentCard: AgentCardProbeResult | null = null;
  if (gotHttpResponse) {
    agentCard = await probeAgentCard(validation.agentCardUrl, opts.fetchPublicHttps, timeoutMs);
    if (
      !agentCard.reachable
      && (agentCard.status === 404 || agentCard.status === 410)
      && validation.agentCardUrl !== rootCardUrl
    ) {
      const fallbackCard = await probeAgentCard(rootCardUrl, opts.fetchPublicHttps, timeoutMs);
      if (fallbackCard.reachable || (fallbackCard.status !== 404 && fallbackCard.status !== 410)) {
        agentCard = fallbackCard;
      }
    }
  }

  return {
    state,
    url: validation.url,
    mcpStatus,
    mcpDetail,
    label,
    agentCard,
    checkedAt,
  };
}

export function formatProbeSummary(result: EndpointProbeResult | null): string {
  if (!result) {
    return 'No endpoint probed yet. Running in Sample Mode.';
  }
  const parts: string[] = [result.mcpDetail];
  if (result.agentCard) {
    if (result.agentCard.reachable) {
      const cardMeta: string[] = [];
      if (result.agentCard.name) cardMeta.push(result.agentCard.name);
      if (result.agentCard.protocolVersion) cardMeta.push(result.agentCard.protocolVersion);
      if (typeof result.agentCard.skillsCount === 'number') {
        cardMeta.push(`${result.agentCard.skillsCount} skills`);
      }
      const suffix = cardMeta.length > 0 ? ` (${cardMeta.join(', ')})` : '';
      parts.push(`A2A card: reachable${suffix}`);
    } else {
      const reason = result.agentCard.error ?? 'unavailable';
      parts.push(`A2A card: ${reason}`);
    }
  }
  return parts.join(' | ');
}
