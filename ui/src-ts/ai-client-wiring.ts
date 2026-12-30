// SPDX-License-Identifier: Apache-2.0
// Pure browser-safe 23-app AI client auto-wiring and endpoint-confirmation state logic.
// Backed by @colorado-startups/ai-application-connectors/registry (zero node:* imports, zero secrets).

import {
  AI_CLIENTS,
  getClient,
  isBlockedPrcHost,
  renderClientRecipe,
  type AiClientEntry,
  type AppRecipeConfig,
  type RenderedClientRecipe,
} from '@colorado-startups/ai-application-connectors/registry';
import { isStrictLoopbackMcpUrl } from '@colorado-startups/character-kit/app';

export { AI_CLIENTS, getClient, isBlockedPrcHost, renderClientRecipe };
export type { AiClientEntry, AppRecipeConfig, RenderedClientRecipe };

export type AiClientConfirmationMode = 'auto_file' | 'manual_handoff';

export interface AiClientEndpointConfirmation {
  readonly clientId: string;
  readonly confirmedEndpoint: string;
  readonly confirmedAt: string;
  readonly mode: AiClientConfirmationMode;
}

export type AiClientConfirmationState = Record<
  string,
  Record<string, AiClientEndpointConfirmation>
>;

export interface ClientConfirmationEvaluation {
  readonly status: 'confirmed' | 'unconfirmed' | 'stale_endpoint_changed';
  readonly requiresFreshConfirmation: boolean;
  readonly previousEndpoint: string | null;
}

const VALID_TEAMMATE_SLUGS: ReadonlySet<string> = new Set([
  'assistwen',
  'calendriel',
  'gameia',
  'guildalf',
  'leaderbeard',
  'legallas',
  'linken',
  'perkules',
  'knowstor',
  'webseidon',
  'magelin',
  'vidionys',
  'foloki',
  'songstrider',
  'vocalrie',
]);

const VALID_CLIENT_IDS: ReadonlySet<string> = new Set(AI_CLIENTS.map((c) => c.id));
const VALID_MODES: ReadonlySet<string> = new Set(['auto_file', 'manual_handoff']);

const MANUAL_HANDOFF_CLIENT_IDS: ReadonlySet<string> = new Set([
  'boodlebox',
  'm365-copilot',
  'github-copilot',
]);

/** Returns true when a client uses a web/portal or workspace-relative manual handoff instead of a home-dir config file. */
export function isManualHandoffClient(client: Pick<AiClientEntry, 'id' | 'configFormat'>): boolean {
  return client.configFormat === 'portal' || MANUAL_HANDOFF_CLIENT_IDS.has(client.id);
}

/** Validates and normalizes an HTTPS non-PRC MCP URL or Tier 0 strict loopback URL. */
export function normalizeMcpEndpoint(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!clean) {
    throw new TypeError('Endpoint URL cannot be empty.');
  }
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (
      code <= 32 ||
      code === 127 ||
      code === 34 ||
      code === 39 ||
      code === 92 ||
      code === 96 ||
      code === 36
    ) {
      throw new TypeError('Enter a valid endpoint URL without whitespace or unsafe characters.');
    }
  }
  if (clean.startsWith('http://')) {
    if (!isStrictLoopbackMcpUrl(clean)) {
      throw new TypeError('Only https:// endpoints or strict http://127.0.0.1:<port>/... URLs are allowed.');
    }
    return new URL(clean).toString();
  }
  const parsed = new URL(clean);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    throw new TypeError('Enter a valid https:// endpoint without embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (
    host === 'example.com' ||
    host.endsWith('.example.com') ||
    host.endsWith('.example') ||
    host.includes('.example.')
  ) {
    throw new TypeError('Replace the placeholder domain with your live Worker /mcp URL.');
  }
  if (isBlockedPrcHost(host)) {
    throw new TypeError(`Blocked host domain: ${parsed.hostname}`);
  }
  return parsed.toString();
}

/** Evaluates whether a stored confirmation is valid for the current endpoint or stale due to change. */
export function evaluateClientConfirmation(
  confirmation: AiClientEndpointConfirmation | undefined,
  currentEndpoint: string | null,
): ClientConfirmationEvaluation {
  if (!confirmation) {
    return {
      status: 'unconfirmed',
      requiresFreshConfirmation: true,
      previousEndpoint: null,
    };
  }
  if (!currentEndpoint || !currentEndpoint.trim()) {
    return {
      status: 'stale_endpoint_changed',
      requiresFreshConfirmation: true,
      previousEndpoint: confirmation.confirmedEndpoint,
    };
  }
  let normalizedCurrent = '';
  try {
    normalizedCurrent = normalizeMcpEndpoint(currentEndpoint);
  } catch {
    return {
      status: 'stale_endpoint_changed',
      requiresFreshConfirmation: true,
      previousEndpoint: confirmation.confirmedEndpoint,
    };
  }
  if (normalizedCurrent !== confirmation.confirmedEndpoint) {
    return {
      status: 'stale_endpoint_changed',
      requiresFreshConfirmation: true,
      previousEndpoint: confirmation.confirmedEndpoint,
    };
  }
  return {
    status: 'confirmed',
    requiresFreshConfirmation: false,
    previousEndpoint: confirmation.confirmedEndpoint,
  };
}

/** Records a fresh confirmation bound strictly to the normalized endpoint URL. */
export function confirmClientEndpoint(
  state: AiClientConfirmationState,
  characterSlug: string,
  clientId: string,
  endpoint: string,
  mode: AiClientConfirmationMode,
  nowIso?: string,
): AiClientConfirmationState {
  const cleanSlug = characterSlug.trim().toLowerCase();
  if (!VALID_TEAMMATE_SLUGS.has(cleanSlug)) {
    throw new TypeError(`Unknown teammate slug: ${characterSlug}`);
  }
  const client = getClient(clientId);
  if (!client) {
    throw new TypeError(`Unknown AI client: ${clientId}`);
  }
  const normalizedEndpoint = normalizeMcpEndpoint(endpoint);
  const existingForSlug = state[cleanSlug] ? { ...state[cleanSlug] } : {};
  existingForSlug[client.id] = {
    clientId: client.id,
    confirmedEndpoint: normalizedEndpoint,
    confirmedAt: nowIso ?? new Date().toISOString(),
    mode: isManualHandoffClient(client) ? 'manual_handoff' : mode,
  };
  return {
    ...state,
    [cleanSlug]: existingForSlug,
  };
}

/** Removes any stale confirmations for `characterSlug` whose endpoint differs from `nextEndpoint`. */
export function invalidateStaleConfirmationsForSlug(
  state: AiClientConfirmationState,
  characterSlug: string,
  nextEndpoint: string | null,
): AiClientConfirmationState {
  const cleanSlug = characterSlug.trim().toLowerCase();
  const currentForSlug = state[cleanSlug];
  if (!currentForSlug) return state;

  const kept: Record<string, AiClientEndpointConfirmation> = {};
  let changed = false;
  for (const [cid, conf] of Object.entries(currentForSlug)) {
    const check = evaluateClientConfirmation(conf, nextEndpoint);
    if (check.status === 'confirmed') {
      kept[cid] = conf;
    } else {
      changed = true;
    }
  }
  if (!changed) return state;
  const next: AiClientConfirmationState = { ...state };
  if (Object.keys(kept).length === 0) {
    delete next[cleanSlug];
  } else {
    next[cleanSlug] = kept;
  }
  return next;
}

/** Returns true if at least one AI client has a fresh confirmation matching `currentEndpoint`. */
export function hasConfirmedClientForEndpoint(
  state: AiClientConfirmationState,
  characterSlug: string,
  currentEndpoint: string | null,
): boolean {
  const cleanSlug = characterSlug.trim().toLowerCase();
  const map = state[cleanSlug];
  if (!map || !currentEndpoint) return false;
  return Object.values(map).some(
    (entry) => evaluateClientConfirmation(entry, currentEndpoint).status === 'confirmed',
  );
}

/** Strict allowlist sanitizer for persisted `aiClientConfirmations` (zero secrets or unknown keys). */
export function sanitizeAiClientConfirmations(raw: unknown): AiClientConfirmationState {
  const out: AiClientConfirmationState = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [slug, slugVal] of Object.entries(raw as Record<string, unknown>)) {
    const cleanSlug = slug === 'resourzeus' ? 'knowstor' : slug.trim().toLowerCase();
    if (!VALID_TEAMMATE_SLUGS.has(cleanSlug)) continue;
    if (!slugVal || typeof slugVal !== 'object' || Array.isArray(slugVal)) continue;
    const perClient: Record<string, AiClientEndpointConfirmation> = {};
    for (const [cid, confRaw] of Object.entries(slugVal as Record<string, unknown>)) {
      if (!VALID_CLIENT_IDS.has(cid)) continue;
      if (!confRaw || typeof confRaw !== 'object' || Array.isArray(confRaw)) continue;
      const rec = confRaw as Record<string, unknown>;
      if (typeof rec.confirmedEndpoint !== 'string' || typeof rec.confirmedAt !== 'string') {
        continue;
      }
      if (typeof rec.mode !== 'string' || !VALID_MODES.has(rec.mode)) continue;
      let normalized = '';
      try {
        normalized = normalizeMcpEndpoint(rec.confirmedEndpoint);
      } catch {
        continue;
      }
      perClient[cid] = {
        clientId: cid,
        confirmedEndpoint: normalized,
        confirmedAt: rec.confirmedAt.trim().slice(0, 64),
        mode: rec.mode as AiClientConfirmationMode,
      };
    }
    if (Object.keys(perClient).length > 0) {
      out[cleanSlug] = perClient;
    }
  }
  return out;
}
