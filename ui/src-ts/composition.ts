// SPDX-License-Identifier: Apache-2.0
// CO-1 Cross-Character Composition Linker: Webseidon Site to Multi-Hero Workers.
// Pure Web Standards ESM: zero node:* imports, zero innerHTML, zero proxy traffic.

import type { CharacterKitIpc } from '@colorado-startups/character-kit/app';
import { isBlockedPrcHost } from '@colorado-startups/character-kit/registry';
import {
  assertSafeFederationUrl,
  EMBED_CONTRACT_VERSION,
  FEDERATION_CONTRACT_VERSION,
  QUEST_HOOK_CONTRACT_VERSION,
  type CardFederationDocument,
  type EmbedContractDocument,
  type NonDuplicatingDomainBoundary,
  type QuestHooksDocument,
} from '@colorado-startups/character-kit/worker/federation';
import type { CompositionHandoffSuggestion } from './handoffs.ts';
import {
  probeHeroEndpoint,
  validateProbeEndpointUrl,
  type EndpointProbeResult,
  type PublicHttpsFetcher,
} from './probe.ts';
import type { CharacterCompositionTarget, UiCharacter } from './types.ts';
import { hasUnsafeUrlChars, isBlockedHostname } from './url-safety.ts';

export const COMPOSITION_SCHEMA_VERSION = 'colorado-startups.composition/v1' as const;
export const COMPOSITION_FILE_NAME = 'composition.json' as const;

const utf8Encoder = new TextEncoder();

export type CompositionSiteValidationResult =
  | { readonly ok: true; readonly url: string; readonly origin: string }
  | {
      readonly ok: false;
      readonly error: string;
      readonly code: 'empty' | 'prc_blocked' | 'unsafe_url';
    };

export type CompositionTargetStatus =
  | 'ready'
  | 'degraded'
  | 'failed'
  | 'blocked'
  | 'unconfigured';

export type CompositionFailureKind =
  | 'prc_blocked'
  | 'unsafe_url'
  | 'metadata_mismatch'
  | 'probe_error';

export interface CompositionTargetInput {
  readonly slug: string;
  readonly enabled: boolean;
  readonly mcpUrl: string;
  readonly probe?: EndpointProbeResult | null;
}

export interface EvaluatedCompositionTarget {
  readonly slug: string;
  readonly name: string;
  readonly boundary: NonDuplicatingDomainBoundary;
  readonly slot: string;
  readonly enabled: boolean;
  readonly rawUrl: string;
  readonly mcpUrl: string | null;
  readonly agentCardUrl: string | null;
  readonly status: CompositionTargetStatus;
  readonly failureKind?: CompositionFailureKind;
  readonly error?: string;
  readonly warnings: readonly string[];
  readonly capabilities: {
    readonly pqFederation: boolean;
    readonly embeddableSections: boolean;
    readonly questHooks: boolean;
  };
  readonly federation?: CardFederationDocument;
  readonly embed?: EmbedContractDocument;
  readonly questHooks?: QuestHooksDocument;
}

export interface CompositionEvaluation {
  readonly webseidonSite: CompositionSiteValidationResult;
  readonly webseidonOrigin: string | null;
  readonly webseidonFederation: CardFederationDocument | null;
  readonly targets: readonly EvaluatedCompositionTarget[];
  readonly exportableTargets: readonly EvaluatedCompositionTarget[];
  readonly unresolvedTargets: readonly EvaluatedCompositionTarget[];
  readonly blockedTargets: readonly EvaluatedCompositionTarget[];
  readonly hasSecurityOrContractBlock: boolean;
  readonly partial: boolean;
  readonly canExport: boolean;
  readonly blockingReasons: readonly string[];
}

export interface CompositionManifestWorker {
  readonly slug: string;
  readonly name: string;
  readonly boundary: NonDuplicatingDomainBoundary;
  readonly slot: string;
  readonly mcpUrl: string;
  readonly agentCardUrl: string;
  readonly status: 'ready' | 'degraded';
  readonly warnings: readonly string[];
  readonly capabilities: {
    readonly pqFederation: boolean;
    readonly embeddableSections: boolean;
    readonly questHooks: boolean;
  };
  readonly federation?: CardFederationDocument;
  readonly embed?: EmbedContractDocument;
  readonly questHooks?: QuestHooksDocument;
}

export interface CompositionManifestHandoff {
  readonly from: 'webseidon';
  readonly to: string;
  readonly boundary: NonDuplicatingDomainBoundary;
  readonly slot: string;
  readonly summary: string;
}

export interface CompositionManifestUnresolvedTarget {
  readonly slug: string;
  readonly boundary: NonDuplicatingDomainBoundary;
  readonly slot: string;
  readonly reason: string;
  readonly status: 'failed';
}

export interface CompositionManifest {
  readonly schemaVersion: typeof COMPOSITION_SCHEMA_VERSION;
  readonly contracts: {
    readonly federation: typeof FEDERATION_CONTRACT_VERSION;
    readonly embed: typeof EMBED_CONTRACT_VERSION;
    readonly questHooks: typeof QUEST_HOOK_CONTRACT_VERSION;
  };
  readonly mode: 'user-owned-direct';
  readonly partial: boolean;
  readonly webseidon: {
    readonly slug: 'webseidon';
    readonly siteUrl: string;
    readonly origin: string;
    readonly federation?: CardFederationDocument;
  };
  readonly workers: readonly CompositionManifestWorker[];
  readonly handoffs: readonly CompositionManifestHandoff[];
  readonly unresolvedTargets?: readonly CompositionManifestUnresolvedTarget[];
}

export interface SerializedCompositionManifest {
  readonly fileName: typeof COMPOSITION_FILE_NAME;
  readonly json: string;
  readonly bytes: Uint8Array;
}

function getHostnameSafe(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }
}

export function validateCompositionSiteUrl(rawUrl: string): CompositionSiteValidationResult {
  const clean = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!clean) {
    return {
      ok: false,
      code: 'empty',
      error: 'Enter your deployed Webseidon https:// site URL.',
    };
  }
  if (hasUnsafeUrlChars(clean)) {
    return {
      ok: false,
      code: 'unsafe_url',
      error: 'Enter a valid public https:// URL without whitespace or unsafe characters.',
    };
  }
  const host = getHostnameSafe(clean);
  if (host && isBlockedPrcHost(host)) {
    return {
      ok: false,
      code: 'prc_blocked',
      error: `Blocked host domain: ${host}`,
    };
  }
  let normalized: string;
  try {
    normalized = assertSafeFederationUrl(clean, 'webseidon.siteUrl');
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Enter a valid public https:// URL.';
    return {
      ok: false,
      code: host && isBlockedPrcHost(host) ? 'prc_blocked' : 'unsafe_url',
      error: message,
    };
  }
  const parsed = new URL(normalized);
  const blockedReason = isBlockedHostname(parsed.hostname);
  if (blockedReason) {
    return {
      ok: false,
      code: isBlockedPrcHost(parsed.hostname) ? 'prc_blocked' : 'unsafe_url',
      error: blockedReason,
    };
  }
  return {
    ok: true,
    url: normalized,
    origin: parsed.origin,
  };
}

function getDefaultTargets(webseidonCharacter: UiCharacter): readonly CharacterCompositionTarget[] {
  return webseidonCharacter.composition?.defaultTargets ?? [];
}

function classifyTargetUrlFailure(rawUrl: string): {
  failureKind: 'prc_blocked' | 'unsafe_url';
  error: string;
} {
  const clean = rawUrl.trim();
  const host = getHostnameSafe(clean);
  if (host && isBlockedPrcHost(host)) {
    return {
      failureKind: 'prc_blocked',
      error: `Blocked host domain: ${host}`,
    };
  }
  const check = validateProbeEndpointUrl(clean);
  return {
    failureKind: host && isBlockedPrcHost(host) ? 'prc_blocked' : 'unsafe_url',
    error: check.ok ? 'Invalid Worker endpoint URL.' : check.error,
  };
}

export function evaluateComposition(input: {
  readonly webseidonCharacter: UiCharacter;
  readonly characters: readonly UiCharacter[];
  readonly webseidonSiteUrl: string;
  readonly webseidonProbe?: EndpointProbeResult | null;
  readonly targets: readonly CompositionTargetInput[];
}): CompositionEvaluation {
  const webseidonSite = validateCompositionSiteUrl(input.webseidonSiteUrl);
  const webseidonOrigin = webseidonSite.ok ? webseidonSite.origin : null;
  const webseidonMetaErrors = input.webseidonProbe?.agentCard?.metadataErrors ?? [];
  const webseidonFederation =
    webseidonMetaErrors.length === 0 && input.webseidonProbe?.agentCard?.federation
      ? input.webseidonProbe.agentCard.federation
      : null;

  const charBySlug = new Map<string, UiCharacter>();
  for (const c of input.characters) {
    charBySlug.set(c.slug, c);
  }
  const defaultMetaBySlug = new Map<string, CharacterCompositionTarget>();
  for (const item of getDefaultTargets(input.webseidonCharacter)) {
    defaultMetaBySlug.set(item.slug, item);
  }

  const evaluated: EvaluatedCompositionTarget[] = [];
  for (const item of input.targets) {
    const meta = defaultMetaBySlug.get(item.slug);
    if (!meta) continue;
    const hero = charBySlug.get(item.slug);
    const name = hero?.name ?? item.slug;
    const rawUrl = typeof item.mcpUrl === 'string' ? item.mcpUrl.trim() : '';

    if (!item.enabled) {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: false,
        rawUrl,
        mcpUrl: null,
        agentCardUrl: null,
        status: 'unconfigured',
        warnings: [],
        capabilities: {
          pqFederation: false,
          embeddableSections: false,
          questHooks: false,
        },
      });
      continue;
    }

    if (!rawUrl) {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl: '',
        mcpUrl: null,
        agentCardUrl: null,
        status: 'unconfigured',
        warnings: [],
        capabilities: {
          pqFederation: false,
          embeddableSections: false,
          questHooks: false,
        },
      });
      continue;
    }

    const urlCheck = validateProbeEndpointUrl(rawUrl);
    if (!urlCheck.ok) {
      const urlFail = classifyTargetUrlFailure(rawUrl);
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: null,
        agentCardUrl: null,
        status: 'blocked',
        failureKind: urlFail.failureKind,
        error: urlFail.error,
        warnings: [],
        capabilities: {
          pqFederation: false,
          embeddableSections: false,
          questHooks: false,
        },
      });
      continue;
    }

    const probe = item.probe && item.probe.url === urlCheck.url ? item.probe : null;
    const card = probe?.agentCard ?? null;
    const capabilities = {
      pqFederation: Boolean(card?.federation),
      embeddableSections: Boolean(card?.embed),
      questHooks: Boolean(card?.questHooks),
    };

    if (probe?.state === 'error') {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: urlCheck.url,
        agentCardUrl: urlCheck.agentCardUrl,
        status: 'failed',
        failureKind: 'probe_error',
        error: probe.mcpDetail,
        warnings: [],
        capabilities,
      });
      continue;
    }

    if (card?.metadataErrors && card.metadataErrors.length > 0) {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: urlCheck.url,
        agentCardUrl: urlCheck.agentCardUrl,
        status: 'blocked',
        failureKind: 'metadata_mismatch',
        error: card.metadataErrors.join('; '),
        warnings: [],
        capabilities,
        ...(card.federation ? { federation: card.federation } : {}),
        ...(card.embed ? { embed: card.embed } : {}),
        ...(card.questHooks ? { questHooks: card.questHooks } : {}),
      });
      continue;
    }

    if (
      webseidonOrigin &&
      card?.embed?.allowedParents &&
      card.embed.allowedParents.length > 0 &&
      !card.embed.allowedParents.includes(webseidonOrigin)
    ) {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: urlCheck.url,
        agentCardUrl: urlCheck.agentCardUrl,
        status: 'blocked',
        failureKind: 'metadata_mismatch',
        error: `Webseidon origin ${webseidonOrigin} is not permitted by embed.allowedParents.`,
        warnings: [],
        capabilities,
        ...(card.federation ? { federation: card.federation } : {}),
        ...(card.embed ? { embed: card.embed } : {}),
        ...(card.questHooks ? { questHooks: card.questHooks } : {}),
      });
      continue;
    }

    if (
      webseidonFederation &&
      card?.federation &&
      webseidonFederation.issuer !== card.federation.issuer
    ) {
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: urlCheck.url,
        agentCardUrl: urlCheck.agentCardUrl,
        status: 'blocked',
        failureKind: 'metadata_mismatch',
        error: `PQ-6 federation issuer mismatch (expected ${webseidonFederation.issuer}, got ${card.federation.issuer}).`,
        warnings: [],
        capabilities,
        ...(card.federation ? { federation: card.federation } : {}),
        ...(card.embed ? { embed: card.embed } : {}),
        ...(card.questHooks ? { questHooks: card.questHooks } : {}),
      });
      continue;
    }

    const warnings: string[] = [];
    if (probe?.state === 'connected' && card?.reachable) {
      if (!card.embed) {
        warnings.push('No CK-3 embed metadata published on agent-card.json yet.');
      }
      evaluated.push({
        slug: item.slug,
        name,
        boundary: meta.boundary,
        slot: meta.defaultSlot,
        enabled: true,
        rawUrl,
        mcpUrl: urlCheck.url,
        agentCardUrl: card.url || urlCheck.agentCardUrl,
        status: 'ready',
        warnings,
        capabilities,
        ...(card.federation ? { federation: card.federation } : {}),
        ...(card.embed ? { embed: card.embed } : {}),
        ...(card.questHooks ? { questHooks: card.questHooks } : {}),
      });
      continue;
    }

    if (!probe) {
      warnings.push('URL validated locally. Run Probe Selected Workers for live CK-3 checks.');
    } else if (probe.state === 'unavailable') {
      warnings.push('Desktop app required for live HTTPS health and CK-3 probe.');
    } else if (probe.state === 'auth_required') {
      warnings.push(probe.mcpDetail);
    } else if (probe.state === 'connected' && (!card || !card.reachable)) {
      warnings.push(`A2A agent-card.json unavailable (${card?.error ?? 'not found'}).`);
    } else {
      warnings.push(probe.mcpDetail);
    }

    evaluated.push({
      slug: item.slug,
      name,
      boundary: meta.boundary,
      slot: meta.defaultSlot,
      enabled: true,
      rawUrl,
      mcpUrl: urlCheck.url,
      agentCardUrl: card?.url || urlCheck.agentCardUrl,
      status: 'degraded',
      warnings,
      capabilities,
      ...(card?.federation ? { federation: card.federation } : {}),
      ...(card?.embed ? { embed: card.embed } : {}),
      ...(card?.questHooks ? { questHooks: card.questHooks } : {}),
    });
  }

  const exportableTargets = evaluated.filter(
    (t) => t.enabled && (t.status === 'ready' || t.status === 'degraded'),
  );
  const unresolvedTargets = evaluated.filter(
    (t) => t.enabled && t.status === 'failed' && t.failureKind === 'probe_error',
  );
  const blockedTargets = evaluated.filter((t) => t.enabled && t.status === 'blocked');

  const blockingReasons: string[] = [];
  if (!webseidonSite.ok) {
    blockingReasons.push(webseidonSite.error);
  }
  if (webseidonMetaErrors.length > 0) {
    blockingReasons.push(`Webseidon CK-3 metadata mismatch: ${webseidonMetaErrors.join('; ')}`);
  }
  for (const target of blockedTargets) {
    blockingReasons.push(`${target.name}: ${target.error ?? 'Blocked target URL or metadata'}`);
  }
  if (exportableTargets.length === 0) {
    blockingReasons.push('Configure at least one valid Hero Agent Worker URL to link.');
  }

  const hasSecurityOrContractBlock =
    !webseidonSite.ok || webseidonMetaErrors.length > 0 || blockedTargets.length > 0;
  const partial = unresolvedTargets.length > 0;
  const canExport = !hasSecurityOrContractBlock && exportableTargets.length > 0;

  return {
    webseidonSite,
    webseidonOrigin,
    webseidonFederation,
    targets: evaluated,
    exportableTargets,
    unresolvedTargets,
    blockedTargets,
    hasSecurityOrContractBlock,
    partial,
    canExport,
    blockingReasons,
  };
}

export function buildCompositionManifest(evaluation: CompositionEvaluation): CompositionManifest {
  if (!evaluation.canExport || !evaluation.webseidonSite.ok) {
    const detail =
      evaluation.blockingReasons.join(' | ') || 'Composition is not ready to export.';
    throw new TypeError(`Cannot export composition.json: ${detail}`);
  }

  const sortedWorkers = [...evaluation.exportableTargets].sort((a, b) =>
    a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0,
  );

  const workers: CompositionManifestWorker[] = sortedWorkers.map((target) => ({
    slug: target.slug,
    name: target.name,
    boundary: target.boundary,
    slot: target.slot,
    mcpUrl: target.mcpUrl!,
    agentCardUrl: target.agentCardUrl!,
    status: target.status === 'ready' ? 'ready' : 'degraded',
    warnings: [...target.warnings],
    capabilities: { ...target.capabilities },
    ...(target.federation ? { federation: target.federation } : {}),
    ...(target.embed ? { embed: target.embed } : {}),
    ...(target.questHooks ? { questHooks: target.questHooks } : {}),
  }));

  const handoffs: CompositionManifestHandoff[] = workers.map((worker) => ({
    from: 'webseidon',
    to: worker.slug,
    boundary: worker.boundary,
    slot: worker.slot,
    summary: `Wire ${worker.boundary} slot "${worker.slot}" on ${evaluation.webseidonSite.ok ? evaluation.webseidonSite.origin : ''} to ${worker.name} (${worker.mcpUrl}).`,
  }));

  const unresolved: CompositionManifestUnresolvedTarget[] = [...evaluation.unresolvedTargets]
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((target) => ({
      slug: target.slug,
      boundary: target.boundary,
      slot: target.slot,
      reason: target.error ?? 'Probe failed.',
      status: 'failed',
    }));

  return {
    schemaVersion: COMPOSITION_SCHEMA_VERSION,
    contracts: {
      federation: FEDERATION_CONTRACT_VERSION,
      embed: EMBED_CONTRACT_VERSION,
      questHooks: QUEST_HOOK_CONTRACT_VERSION,
    },
    mode: 'user-owned-direct',
    partial: unresolved.length > 0,
    webseidon: {
      slug: 'webseidon',
      siteUrl: evaluation.webseidonSite.url,
      origin: evaluation.webseidonSite.origin,
      ...(evaluation.webseidonFederation ? { federation: evaluation.webseidonFederation } : {}),
    },
    workers,
    handoffs,
    ...(unresolved.length > 0 ? { unresolvedTargets: unresolved } : {}),
  };
}

export function serializeCompositionManifest(
  manifest: CompositionManifest,
): SerializedCompositionManifest {
  const json = `${JSON.stringify(manifest, null, 2)}\n`;
  return {
    fileName: COMPOSITION_FILE_NAME,
    json,
    bytes: utf8Encoder.encode(json),
  };
}

export function buildCompositionHandoffSuggestions(
  manifest: CompositionManifest,
): CompositionHandoffSuggestion[] {
  return manifest.handoffs.map((handoff) => ({
    id: `composition:${handoff.from}->${handoff.to}:${handoff.boundary}`,
    from: handoff.from,
    to: handoff.to,
    boundary: handoff.boundary,
    summary: handoff.summary,
  }));
}

export async function probeCompositionEndpoints(opts: {
  readonly webseidonSiteUrl: string;
  readonly targets: readonly CompositionTargetInput[];
  readonly fetchPublicHttps: PublicHttpsFetcher | null;
  readonly timeoutMs?: number;
}): Promise<Map<string, EndpointProbeResult>> {
  const results = new Map<string, EndpointProbeResult>();
  const tasks: Array<Promise<void>> = [];

  const siteTrimmed = opts.webseidonSiteUrl.trim();
  if (siteTrimmed && validateProbeEndpointUrl(siteTrimmed).ok) {
    tasks.push(
      probeHeroEndpoint({
        rawUrl: siteTrimmed,
        fetchPublicHttps: opts.fetchPublicHttps,
        timeoutMs: opts.timeoutMs,
      }).then((res) => {
        results.set('webseidon', res);
      }),
    );
  }

  for (const target of opts.targets) {
    if (!target.enabled) continue;
    const raw = target.mcpUrl.trim();
    if (!raw || !validateProbeEndpointUrl(raw).ok) continue;
    tasks.push(
      probeHeroEndpoint({
        rawUrl: raw,
        fetchPublicHttps: opts.fetchPublicHttps,
        timeoutMs: opts.timeoutMs,
      }).then((res) => {
        results.set(target.slug, res);
      }),
    );
  }

  await Promise.all(tasks);
  return results;
}

function triggerBrowserBlobDownload(fileName: string, bytes: Uint8Array): void {
  if (typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    throw new Error('Download API unavailable in this environment.');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/json;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    link.style.display = 'none';
    document.body?.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 1000);
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export interface CompositionLinkerController {
  render(activeCharacter: UiCharacter): void;
  refresh(): void;
  getEvaluation(): CompositionEvaluation | null;
}

function statusBadgeLabel(status: CompositionTargetStatus): string {
  switch (status) {
    case 'ready':
      return 'Ready';
    case 'degraded':
      return 'Degraded';
    case 'failed':
      return 'Probe Failed';
    case 'blocked':
      return 'Blocked';
    case 'unconfigured':
      return 'Unconfigured';
  }
}

export function createCompositionLinkerController(opts: {
  readonly container: HTMLElement | null;
  readonly characters: readonly UiCharacter[];
  readonly ipc: CharacterKitIpc | null;
  readonly getConfiguredUrls: () => Record<string, string>;
  readonly getProbeResult: (slug: string) => EndpointProbeResult | null;
  readonly onUrlUpdate?: (slug: string, validUrl: string | null, rawUrl: string) => void;
  readonly onProbeUpdate?: (slug: string, result: EndpointProbeResult | null) => void;
  readonly onSeedHandoffs?: (suggestions: CompositionHandoffSuggestion[]) => void;
}): CompositionLinkerController {
  const { container, characters, ipc } = opts;
  const webseidonCharacter = characters.find((c) => c.slug === 'webseidon') ?? null;
  const defaultTargets = webseidonCharacter ? getDefaultTargets(webseidonCharacter) : [];
  const enabledBySlug = new Map<string, boolean>();
  const urlDraftsBySlug = new Map<string, string>();
  let webseidonSiteDraft = '';
  let webseidonSiteProbe: EndpointProbeResult | null = null;
  let initialized = false;
  let probing = false;
  let probeRunSeq = 0;
  let lastActiveSlug = '';
  let lastEvaluation: CompositionEvaluation | null = null;
  let statusMessage = '';
  let statusKind: 'idle' | 'pending' | 'valid' | 'warn' | 'error' = 'idle';

  // Persistent DOM references built once so typing never loses input focus.
  let siteInputEl: HTMLInputElement | null = null;
  let siteBadgeEl: HTMLSpanElement | null = null;
  let siteNoteEl: HTMLParagraphElement | null = null;
  let probeBtnEl: HTMLButtonElement | null = null;
  let exportBtnEl: HTMLButtonElement | null = null;
  let seedBtnEl: HTMLButtonElement | null = null;
  let previewListEl: HTMLUListElement | null = null;
  let statusEl: HTMLParagraphElement | null = null;
  const rowRefs = new Map<
    string,
    {
      toggle: HTMLInputElement;
      urlInput: HTMLInputElement;
      badge: HTMLSpanElement;
      caps: HTMLDivElement;
      note: HTMLParagraphElement;
    }
  >();

  const seedFromExternal = (): void => {
    const externalUrls = opts.getConfiguredUrls();
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (!initialized) {
      webseidonSiteDraft = '';
      for (const target of defaultTargets) {
        enabledBySlug.set(target.slug, true);
        urlDraftsBySlug.set(target.slug, externalUrls[target.slug] ?? '');
      }
      initialized = true;
      return;
    }
    for (const target of defaultTargets) {
      const ref = rowRefs.get(target.slug);
      if (ref && activeEl === ref.urlInput) continue;
      const extUrl = externalUrls[target.slug];
      if (extUrl !== undefined) {
        urlDraftsBySlug.set(target.slug, extUrl);
      } else if (urlDraftsBySlug.get(target.slug)) {
        const cur = urlDraftsBySlug.get(target.slug) ?? '';
        if (validateProbeEndpointUrl(cur).ok) {
          urlDraftsBySlug.set(target.slug, '');
        }
      }
    }
  };

  const setStatus = (
    message: string,
    kind: 'idle' | 'pending' | 'valid' | 'warn' | 'error',
  ): void => {
    statusMessage = message;
    statusKind = kind;
    if (statusEl) {
      statusEl.textContent = message;
      statusEl.dataset.state = kind;
      statusEl.hidden = !message;
    }
  };

  const computeEvaluation = (): CompositionEvaluation | null => {
    if (!webseidonCharacter) return null;
    const targets: CompositionTargetInput[] = defaultTargets.map((target) => ({
      slug: target.slug,
      enabled: enabledBySlug.get(target.slug) ?? true,
      mcpUrl: urlDraftsBySlug.get(target.slug) ?? '',
      probe: opts.getProbeResult(target.slug),
    }));
    const evaluation = evaluateComposition({
      webseidonCharacter,
      characters,
      webseidonSiteUrl: webseidonSiteDraft,
      webseidonProbe: webseidonSiteProbe,
      targets,
    });
    lastEvaluation = evaluation;
    return evaluation;
  };

  const syncDom = (): void => {
    const evaluation = computeEvaluation();
    if (!evaluation || !container) return;

    if (siteInputEl && siteInputEl.value !== webseidonSiteDraft) {
      siteInputEl.value = webseidonSiteDraft;
    }
    if (siteBadgeEl) {
      if (evaluation.webseidonSite.ok) {
        siteBadgeEl.dataset.state = 'ready';
        siteBadgeEl.textContent = 'Valid Origin';
      } else if (evaluation.webseidonSite.code === 'empty') {
        siteBadgeEl.dataset.state = 'unconfigured';
        siteBadgeEl.textContent = 'Unconfigured';
      } else {
        siteBadgeEl.dataset.state = 'blocked';
        siteBadgeEl.textContent =
          evaluation.webseidonSite.code === 'prc_blocked' ? 'PRC Blocked' : 'Invalid URL';
      }
    }
    if (siteNoteEl) {
      siteNoteEl.textContent = evaluation.webseidonSite.ok
        ? `Origin: ${evaluation.webseidonSite.origin}`
        : evaluation.webseidonSite.error;
      siteNoteEl.dataset.state = evaluation.webseidonSite.ok
        ? 'ready'
        : evaluation.webseidonSite.code === 'empty'
          ? 'unconfigured'
          : 'blocked';
    }

    for (const target of evaluation.targets) {
      const ref = rowRefs.get(target.slug);
      if (!ref) continue;
      if (ref.toggle.checked !== target.enabled) {
        ref.toggle.checked = target.enabled;
      }
      if (ref.urlInput.value !== (urlDraftsBySlug.get(target.slug) ?? '')) {
        ref.urlInput.value = urlDraftsBySlug.get(target.slug) ?? '';
      }
      ref.urlInput.disabled = !target.enabled;
      ref.badge.dataset.state = target.enabled ? target.status : 'unconfigured';
      ref.badge.textContent = target.enabled ? statusBadgeLabel(target.status) : 'Skipped';

      ref.caps.replaceChildren();
      const capLabels: string[] = [];
      if (target.capabilities.pqFederation) capLabels.push('PQ-6');
      if (target.capabilities.embeddableSections) capLabels.push('Embed');
      if (target.capabilities.questHooks) capLabels.push('Quest Hooks');
      for (const label of capLabels) {
        const chip = document.createElement('span');
        chip.className = 'badge badge-composition-cap';
        chip.textContent = label;
        ref.caps.appendChild(chip);
      }

      if (!target.enabled) {
        ref.note.textContent = 'Excluded from this composition export.';
        ref.note.dataset.state = 'unconfigured';
      } else if (target.error) {
        ref.note.textContent = target.error;
        ref.note.dataset.state = target.status;
      } else if (target.warnings.length > 0) {
        ref.note.textContent = target.warnings.join(' ');
        ref.note.dataset.state = target.status;
      } else {
        ref.note.textContent = target.mcpUrl ? `Verified: ${target.mcpUrl}` : 'Enter https://.../mcp URL.';
        ref.note.dataset.state = target.status;
      }
    }

    const hasProbeableUrl =
      (webseidonSiteDraft.trim() !== '' && validateProbeEndpointUrl(webseidonSiteDraft).ok) ||
      evaluation.targets.some(
        (t) => t.enabled && t.rawUrl !== '' && validateProbeEndpointUrl(t.rawUrl).ok,
      );

    if (probeBtnEl) {
      probeBtnEl.disabled = probing || !hasProbeableUrl;
      probeBtnEl.textContent = probing ? 'Probing Workers...' : 'Probe Selected Workers';
    }
    if (exportBtnEl) {
      exportBtnEl.disabled = !evaluation.canExport;
    }
    if (seedBtnEl) {
      seedBtnEl.disabled = !evaluation.canExport;
    }

    if (previewListEl) {
      previewListEl.replaceChildren();
      if (evaluation.canExport && evaluation.webseidonOrigin) {
        for (const target of evaluation.exportableTargets) {
          const li = document.createElement('li');
          li.className = 'composition-preview-item';
          li.dataset.state = target.status;
          li.textContent = `Webseidon (${evaluation.webseidonOrigin}) -> ${target.name} (${target.boundary}, slot: ${target.slot}) [${statusBadgeLabel(target.status)}]`;
          previewListEl.appendChild(li);
        }
        for (const unresolved of evaluation.unresolvedTargets) {
          const li = document.createElement('li');
          li.className = 'composition-preview-item';
          li.dataset.state = 'failed';
          li.textContent = `Unresolved: ${unresolved.name} (${unresolved.boundary}) - ${unresolved.error ?? 'Probe failed'}`;
          previewListEl.appendChild(li);
        }
      } else {
        const li = document.createElement('li');
        li.className = 'composition-preview-item';
        li.dataset.state = evaluation.hasSecurityOrContractBlock ? 'blocked' : 'unconfigured';
        li.textContent =
          evaluation.blockingReasons[0] ?? 'Enter Webseidon and Hero Worker URLs to preview links.';
        previewListEl.appendChild(li);
      }
    }

    if (statusEl) {
      statusEl.textContent = statusMessage;
      statusEl.dataset.state = statusKind;
      statusEl.hidden = !statusMessage;
    }
  };

  const mountDom = (): void => {
    if (!container || !webseidonCharacter) return;
    container.replaceChildren();
    rowRefs.clear();

    const head = document.createElement('div');
    head.className = 'panel-head';
    const heading = document.createElement('h2');
    heading.id = 'compositionHeading';
    heading.textContent = 'Cross-Character Composition Linker';
    head.appendChild(heading);

    const badge = document.createElement('span');
    badge.className = 'badge badge-composition';
    badge.dataset.state = 'ready';
    badge.textContent = 'CK-3 Federation';
    head.appendChild(badge);
    container.appendChild(head);

    const intro = document.createElement('p');
    intro.className = 'consent-copy';
    intro.textContent =
      'Link your deployed Webseidon site to your Knowstor, Leaderbeard, Perkules, Calendriel, and Guildalf Workers. All connections stay in your own Cloudflare and desktop setup; Colympus never proxies traffic.';
    container.appendChild(intro);

    const siteGroup = document.createElement('div');
    siteGroup.className = 'composition-site-group';
    const siteHead = document.createElement('div');
    siteHead.className = 'composition-target-head';
    const siteLabel = document.createElement('label');
    siteLabel.htmlFor = 'compositionSiteUrlInput';
    siteLabel.textContent = 'Webseidon Site URL (https://)';
    siteHead.appendChild(siteLabel);

    siteBadgeEl = document.createElement('span');
    siteBadgeEl.id = 'compositionSiteBadge';
    siteBadgeEl.className = 'badge badge-composition';
    siteHead.appendChild(siteBadgeEl);
    siteGroup.appendChild(siteHead);

    siteInputEl = document.createElement('input');
    siteInputEl.id = 'compositionSiteUrlInput';
    siteInputEl.className = 'input wizard-url-input';
    siteInputEl.type = 'url';
    siteInputEl.placeholder = 'https://your-site.workers.dev';
    siteInputEl.value = webseidonSiteDraft;
    siteInputEl.addEventListener('input', () => {
      const nextSite = siteInputEl?.value ?? '';
      if (nextSite.trim() !== (webseidonSiteProbe?.url ?? '')) {
        webseidonSiteProbe = null;
      }
      webseidonSiteDraft = nextSite;
      setStatus('', 'idle');
      syncDom();
    });
    siteGroup.appendChild(siteInputEl);

    siteNoteEl = document.createElement('p');
    siteNoteEl.className = 'consent-copy composition-note';
    siteGroup.appendChild(siteNoteEl);
    container.appendChild(siteGroup);

    const listEl = document.createElement('div');
    listEl.id = 'compositionTargetsList';
    listEl.className = 'composition-grid';

    for (const target of defaultTargets) {
      const hero = characters.find((c) => c.slug === target.slug);
      const row = document.createElement('div');
      row.className = 'composition-target-row';
      row.dataset.compositionTarget = target.slug;

      const rowHead = document.createElement('div');
      rowHead.className = 'composition-target-head';

      const toggleLabel = document.createElement('label');
      toggleLabel.className = 'checkbox-label';
      const toggle = document.createElement('input');
      toggle.type = 'checkbox';
      toggle.dataset.compositionToggle = target.slug;
      toggle.checked = enabledBySlug.get(target.slug) ?? true;
      toggle.addEventListener('change', () => {
        enabledBySlug.set(target.slug, toggle.checked);
        setStatus('', 'idle');
        syncDom();
      });
      toggleLabel.appendChild(toggle);

      const titleSpan = document.createElement('strong');
      titleSpan.textContent = hero?.name ?? target.slug;
      toggleLabel.appendChild(titleSpan);
      rowHead.appendChild(toggleLabel);

      const metaBadges = document.createElement('div');
      metaBadges.className = 'composition-badges';

      const boundaryBadge = document.createElement('span');
      boundaryBadge.className = 'badge';
      boundaryBadge.textContent = target.boundary;
      metaBadges.appendChild(boundaryBadge);

      const targetBadge = document.createElement('span');
      targetBadge.className = 'badge badge-composition';
      targetBadge.dataset.compositionStatus = target.slug;
      metaBadges.appendChild(targetBadge);
      rowHead.appendChild(metaBadges);
      row.appendChild(rowHead);

      const urlInput = document.createElement('input');
      urlInput.type = 'url';
      urlInput.className = 'input';
      urlInput.dataset.compositionUrl = target.slug;
      urlInput.placeholder = `https://${target.slug}.your-domain.workers.dev/mcp`;
      urlInput.value = urlDraftsBySlug.get(target.slug) ?? '';
      urlInput.addEventListener('input', () => {
        const raw = urlInput.value;
        urlDraftsBySlug.set(target.slug, raw);
        const check = validateProbeEndpointUrl(raw);
        opts.onUrlUpdate?.(target.slug, check.ok ? check.url : null, raw);
        setStatus('', 'idle');
        syncDom();
      });
      row.appendChild(urlInput);

      const caps = document.createElement('div');
      caps.className = 'composition-caps';
      row.appendChild(caps);

      const note = document.createElement('p');
      note.className = 'consent-copy composition-note';
      row.appendChild(note);

      rowRefs.set(target.slug, {
        toggle,
        urlInput,
        badge: targetBadge,
        caps,
        note,
      });
      listEl.appendChild(row);
    }
    container.appendChild(listEl);

    const actions = document.createElement('div');
    actions.className = 'wizard-actions';

    probeBtnEl = document.createElement('button');
    probeBtnEl.type = 'button';
    probeBtnEl.id = 'compositionProbeBtn';
    probeBtnEl.className = 'btn btn-secondary';
    probeBtnEl.textContent = 'Probe Selected Workers';
    probeBtnEl.addEventListener('click', () => {
      if (probing) return;
      void (async () => {
        const runSeq = ++probeRunSeq;
        probing = true;
        setStatus('Probing /mcp and /.well-known/agent-card.json for CK-3 metadata...', 'pending');
        syncDom();
        try {
          const targets: CompositionTargetInput[] = defaultTargets.map((target) => ({
            slug: target.slug,
            enabled: enabledBySlug.get(target.slug) ?? true,
            mcpUrl: urlDraftsBySlug.get(target.slug) ?? '',
            probe: opts.getProbeResult(target.slug),
          }));
          const results = await probeCompositionEndpoints({
            webseidonSiteUrl: webseidonSiteDraft,
            targets,
            fetchPublicHttps: ipc ? (url, maxBytes) => ipc.fetchPublicHttps(url, maxBytes) : null,
          });
          if (runSeq !== probeRunSeq) return;
          let appliedCount = 0;
          for (const [slug, res] of results.entries()) {
            const currentRaw =
              slug === 'webseidon' ? webseidonSiteDraft : (urlDraftsBySlug.get(slug) ?? '');
            const currentCheck = validateProbeEndpointUrl(currentRaw);
            if (!currentCheck.ok || !res.url || currentCheck.url !== res.url) {
              continue;
            }
            if (slug === 'webseidon') {
              webseidonSiteProbe = res;
            } else {
              opts.onProbeUpdate?.(slug, res);
            }
            appliedCount += 1;
          }
          const evalAfter = computeEvaluation();
          if (evalAfter?.hasSecurityOrContractBlock) {
            setStatus(evalAfter.blockingReasons.join(' | '), 'error');
          } else if (evalAfter?.partial) {
            setStatus(
              `Partial probe complete: ${evalAfter.exportableTargets.length} usable, ${evalAfter.unresolvedTargets.length} unreachable.`,
              'warn',
            );
          } else if (appliedCount === 0) {
            setStatus('No valid https:// endpoints matched the current URLs.', 'warn');
          } else {
            setStatus(`Probed ${appliedCount} endpoint${appliedCount === 1 ? '' : 's'}.`, 'valid');
          }
        } catch (err) {
          setStatus(err instanceof Error ? err.message : String(err), 'error');
        } finally {
          if (runSeq === probeRunSeq) {
            probing = false;
            syncDom();
          }
        }
      })();
    });
    actions.appendChild(probeBtnEl);

    exportBtnEl = document.createElement('button');
    exportBtnEl.type = 'button';
    exportBtnEl.id = 'compositionExportBtn';
    exportBtnEl.className = 'btn btn-primary';
    exportBtnEl.textContent = 'Export composition.json';
    exportBtnEl.addEventListener('click', () => {
      void (async () => {
        const evalNow = computeEvaluation();
        if (!evalNow || !evalNow.canExport) {
          setStatus(
            evalNow?.blockingReasons.join(' | ') || 'Fix validation errors before exporting.',
            'error',
          );
          return;
        }
        try {
          const manifest = buildCompositionManifest(evalNow);
          const serialized = serializeCompositionManifest(manifest);
          if (ipc) {
            const savedPath = await ipc.saveDownload(serialized.fileName, serialized.bytes);
            setStatus(
              manifest.partial
                ? `Saved partial composition.json (${manifest.workers.length} linked, ${manifest.unresolvedTargets?.length ?? 0} unresolved): ${savedPath}`
                : `Saved composition.json (${manifest.workers.length} linked): ${savedPath}`,
              manifest.partial ? 'warn' : 'valid',
            );
          } else {
            triggerBrowserBlobDownload(serialized.fileName, serialized.bytes);
            setStatus(
              manifest.partial
                ? `Downloaded partial composition.json (${manifest.workers.length} linked, ${manifest.unresolvedTargets?.length ?? 0} unresolved).`
                : `Downloaded composition.json (${manifest.workers.length} linked).`,
              manifest.partial ? 'warn' : 'valid',
            );
          }
        } catch (err) {
          setStatus(err instanceof Error ? err.message : String(err), 'error');
        }
      })();
    });
    actions.appendChild(exportBtnEl);

    seedBtnEl = document.createElement('button');
    seedBtnEl.type = 'button';
    seedBtnEl.id = 'compositionSeedHandoffsBtn';
    seedBtnEl.className = 'btn btn-secondary';
    seedBtnEl.textContent = 'Seed Cross-Hero Handoffs';
    seedBtnEl.addEventListener('click', () => {
      const evalNow = computeEvaluation();
      if (!evalNow || !evalNow.canExport) {
        setStatus(
          evalNow?.blockingReasons.join(' | ') || 'Fix validation errors before seeding handoffs.',
          'error',
        );
        return;
      }
      const manifest = buildCompositionManifest(evalNow);
      const suggestions = buildCompositionHandoffSuggestions(manifest);
      opts.onSeedHandoffs?.(suggestions);
      setStatus(
        `Seeded ${suggestions.length} cross-Hero handoff suggestion${suggestions.length === 1 ? '' : 's'} in the Handoffs queue.`,
        manifest.partial ? 'warn' : 'valid',
      );
    });
    actions.appendChild(seedBtnEl);
    container.appendChild(actions);

    const previewHeading = document.createElement('h3');
    previewHeading.className = 'composition-preview-head';
    previewHeading.textContent = 'Cross-Hero Link Preview';
    container.appendChild(previewHeading);

    previewListEl = document.createElement('ul');
    previewListEl.id = 'compositionPreview';
    previewListEl.className = 'composition-preview';
    container.appendChild(previewListEl);

    statusEl = document.createElement('p');
    statusEl.id = 'compositionStatus';
    statusEl.className = 'consent-copy desk-action-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.hidden = true;
    container.appendChild(statusEl);
  };

  return {
    render(activeCharacter: UiCharacter): void {
      lastActiveSlug = activeCharacter.slug;
      if (!container) return;
      const isWebseidon = activeCharacter.slug === 'webseidon' && Boolean(webseidonCharacter);
      container.hidden = !isWebseidon;
      if (!isWebseidon) {
        return;
      }
      seedFromExternal();
      if (rowRefs.size === 0) {
        mountDom();
      }
      syncDom();
    },
    refresh(): void {
      if (!container || lastActiveSlug !== 'webseidon' || rowRefs.size === 0) return;
      seedFromExternal();
      syncDom();
    },
    getEvaluation(): CompositionEvaluation | null {
      return lastEvaluation;
    },
  };
}
