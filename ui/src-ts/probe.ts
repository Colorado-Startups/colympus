import { validatePersistedMcpUrl } from './state.ts';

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

function isBlockedIpv4Tuple(o0: number, o1: number, o2: number, o3: number): boolean {
  if (
    [o0, o1, o2, o3].some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  return (
    o0 === 0 ||
    o0 === 10 ||
    o0 === 127 ||
    o0 >= 224 ||
    (o0 === 100 && o1 >= 64 && o1 <= 127) ||
    (o0 === 169 && o1 === 254) ||
    (o0 === 172 && o1 >= 16 && o1 <= 31) ||
    (o0 === 192 && o1 === 0 && o2 === 2) ||
    (o0 === 192 && o1 === 168) ||
    (o0 === 198 && (o1 === 18 || o1 === 19)) ||
    (o0 === 198 && o1 === 51 && o2 === 100) ||
    (o0 === 203 && o1 === 0 && o2 === 113)
  );
}

function parseIpv4Literal(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  if (!parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return [nums[0], nums[1], nums[2], nums[3]];
}

function expandIpv6Segments(rawHost: string): number[] | null {
  let clean = rawHost.toLowerCase();
  if (clean.includes('%')) {
    return null;
  }
  const zoneFree = clean;
  // Convert trailing dotted-quad IPv4 form into two 16-bit hextets.
  const lastColon = zoneFree.lastIndexOf(':');
  if (lastColon !== -1 && zoneFree.slice(lastColon + 1).includes('.')) {
    const v4 = parseIpv4Literal(zoneFree.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    clean = `${zoneFree.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = clean.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const full = parsePart(halves[0]);
    return full && full.length === 8 ? full : null;
  }
  const left = parsePart(halves[0]);
  const right = parsePart(halves[1]);
  if (!left || !right || left.length + right.length >= 8) return null;
  const fill = new Array<number>(8 - left.length - right.length).fill(0);
  return [...left, ...fill, ...right];
}

function isBlockedIpv6Literal(host: string): boolean {
  const s = expandIpv6Segments(host);
  if (!s) return true;
  const isUnspecified = s.every((x) => x === 0);
  const isLoopback = s.slice(0, 7).every((x) => x === 0) && s[7] === 1;
  const isMulticast = (s[0] & 0xff00) === 0xff00;
  const isUla = (s[0] & 0xfe00) === 0xfc00;
  const isLinkLocal = (s[0] & 0xffc0) === 0xfe80;
  const isSiteLocal = (s[0] & 0xffc0) === 0xfec0;
  const isDoc = s[0] === 0x2001 && s[1] === 0x0db8;
  const isNat64 =
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0) ||
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0x0001);
  const isV4Mapped =
    s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0xffff;
  const isV4Compat =
    s[0] === 0 && s[1] === 0 && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0 && !isUnspecified && !isLoopback;
  const mappedBlocked =
    (isV4Mapped || isV4Compat) &&
    isBlockedIpv4Tuple((s[6] >> 8) & 0xff, s[6] & 0xff, (s[7] >> 8) & 0xff, s[7] & 0xff);
  return (
    isUnspecified ||
    isLoopback ||
    isMulticast ||
    isUla ||
    isLinkLocal ||
    isSiteLocal ||
    isDoc ||
    isNat64 ||
    mappedBlocked
  );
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
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.replace(/\.+$/, '');

  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return {
      ok: false,
      error: 'Private or loopback hosts are blocked for live endpoint probes.',
    };
  }

  if (host.startsWith('[') && host.endsWith(']')) {
    const inner = host.slice(1, -1);
    if (isBlockedIpv6Literal(inner)) {
      return {
        ok: false,
        error: 'Private, loopback, or reserved IPv6 targets are blocked.',
      };
    }
  } else {
    const v4 = parseIpv4Literal(host);
    if (v4 && isBlockedIpv4Tuple(v4[0], v4[1], v4[2], v4[3])) {
      return {
        ok: false,
        error: 'Private, loopback, or reserved IPv4 targets are blocked.',
      };
    }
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
