import {
  createStatePersistence,
  type CharacterKitIpc,
  type DeskProvider,
} from '@colorado-startups/character-kit/app';
import {
  invalidateStaleConfirmationsForSlug,
  sanitizeAiClientConfirmations,
  type AiClientConfirmationState,
} from './ai-client-wiring.ts';
import { redactSecretsForExport, type DeskMode } from './desk.ts';
import type { HandoffDraftEntry } from './handoff-state.ts';
import type { RecalledHandoffDraft } from './handoffs.ts';
import {
  isVerifiedQuestEvidence,
  LEGACY_QUEST_ID_MAP,
  MAX_PERSISTED_QUEST_ENTRIES,
  parseSignedQuestEvidenceReceipt,
  toSiteQuestId,
  type PersistedQuestCompletion,
  type PersistedQuestProgress,
} from './quests.ts';
import { hasUnsafeUrlChars, isBlockedHostname } from './url-safety.ts';

export const ALLOWED_CLOUD_PROVIDERS: ReadonlySet<DeskProvider> = new Set([
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
]);

export const ALLOWED_DESK_MODES: ReadonlySet<DeskMode> = new Set([
  'sample',
  'ollama_local',
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
]);

export interface PersistedColympusState {
  schemaVersion: number;
  activeSlug: string;
  wizardUrlsBySlug: Record<string, string>;
  deskProvider: DeskMode;
  customModelsByProvider: Record<string, string>;
  consentedProviders: DeskProvider[];
  deskDraftsBySlug: Record<string, string>;
  handoffDraftsBySlug: Record<string, HandoffDraftEntry>;
  recalledDrafts: RecalledHandoffDraft[];
  questProgress: PersistedQuestProgress;
  aiClientConfirmations: AiClientConfirmationState;
}

export const DEFAULT_PERSISTED_STATE: PersistedColympusState = {
  schemaVersion: 1,
  activeSlug: '',
  wizardUrlsBySlug: {},
  deskProvider: 'sample',
  customModelsByProvider: {},
  consentedProviders: [],
  deskDraftsBySlug: {},
  handoffDraftsBySlug: {},
  recalledDrafts: [],
  questProgress: { completed: {} },
  aiClientConfirmations: {},
};

const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function validatePersistedMcpUrl(rawUrl: string): string | null {
  const clean = rawUrl.trim();
  if (!clean || hasUnsafeUrlChars(clean)) {
    return null;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    if (isBlockedHostname(parsed.hostname) !== null) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

const LEGACY_SLUG_MAP: Readonly<Record<string, string>> = {
  resourzeus: 'knowstor',
};

const OFFICIAL_LEGACY_KNOWSTOR_URL = 'https://resourzeus.coloradostartups.org/mcp';
const OFFICIAL_CANONICAL_KNOWSTOR_URL = 'https://knowstor.coloradostartups.org/mcp';

function normalizeLegacySlug(slug: string): string {
  return Object.hasOwn(LEGACY_SLUG_MAP, slug) ? LEGACY_SLUG_MAP[slug]! : slug;
}

function migrateLegacyMcpUrl(slug: string, url: string): string {
  if (slug !== 'resourzeus') return url;
  try {
    const parsed = new URL(url);
    const legacy = new URL(OFFICIAL_LEGACY_KNOWSTOR_URL);
    const normPath = parsed.pathname.replace(/\/+$/, '');
    if (parsed.href === `${legacy.origin}${parsed.pathname}` && normPath === legacy.pathname) {
      return OFFICIAL_CANONICAL_KNOWSTOR_URL;
    }
  } catch {
    return url;
  }
  return url;
}

export function sanitizePersistedState(
  raw: Partial<PersistedColympusState> | null | undefined,
): PersistedColympusState {
  const wizardUrlsBySlug: Record<string, string> = {};
  if (raw?.wizardUrlsBySlug && typeof raw.wizardUrlsBySlug === 'object' && !Array.isArray(raw.wizardUrlsBySlug)) {
    for (const [slug, url] of Object.entries(raw.wizardUrlsBySlug)) {
      if (FORBIDDEN_PROTO_KEYS.has(slug)) continue;
      if (typeof url === 'string') {
        const valid = validatePersistedMcpUrl(url);
        const targetSlug = normalizeLegacySlug(slug);
        if (
          targetSlug &&
          !FORBIDDEN_PROTO_KEYS.has(targetSlug) &&
          valid &&
          (targetSlug === slug || !Object.hasOwn(wizardUrlsBySlug, targetSlug))
        ) {
          wizardUrlsBySlug[targetSlug] = migrateLegacyMcpUrl(slug, valid);
        }
      }
    }
  }

  const customModelsByProvider: Record<string, string> = {};
  if (
    raw?.customModelsByProvider &&
    typeof raw.customModelsByProvider === 'object' &&
    !Array.isArray(raw.customModelsByProvider)
  ) {
    for (const [provider, model] of Object.entries(raw.customModelsByProvider)) {
      if (FORBIDDEN_PROTO_KEYS.has(provider)) continue;
      if (ALLOWED_DESK_MODES.has(provider as DeskMode) && provider !== 'sample' && typeof model === 'string') {
        const clean = model.trim();
        if (clean) {
          customModelsByProvider[provider] = clean;
        }
      }
    }
  }

  const consentedProviders: DeskProvider[] = [];
  if (Array.isArray(raw?.consentedProviders)) {
    for (const provider of raw.consentedProviders) {
      if (
        ALLOWED_CLOUD_PROVIDERS.has(provider as DeskProvider) &&
        !consentedProviders.includes(provider as DeskProvider)
      ) {
        consentedProviders.push(provider as DeskProvider);
      }
    }
  }

  const deskDraftsBySlug: Record<string, string> = {};
  if (raw?.deskDraftsBySlug && typeof raw.deskDraftsBySlug === 'object' && !Array.isArray(raw.deskDraftsBySlug)) {
    for (const [slug, draft] of Object.entries(raw.deskDraftsBySlug)) {
      if (FORBIDDEN_PROTO_KEYS.has(slug)) continue;
      const targetSlug = normalizeLegacySlug(slug);
      if (targetSlug && !FORBIDDEN_PROTO_KEYS.has(targetSlug) && typeof draft === 'string' && draft.trim()) {
        if (targetSlug === slug || !Object.hasOwn(deskDraftsBySlug, targetSlug)) {
          deskDraftsBySlug[targetSlug] = draft;
        }
      }
    }
  }

  const handoffDraftsBySlug: Record<string, HandoffDraftEntry> = {};
  if (
    raw?.handoffDraftsBySlug &&
    typeof raw.handoffDraftsBySlug === 'object' &&
    !Array.isArray(raw.handoffDraftsBySlug)
  ) {
    for (const [slug, entry] of Object.entries(raw.handoffDraftsBySlug)) {
      if (FORBIDDEN_PROTO_KEYS.has(slug)) continue;
      const targetSlug = normalizeLegacySlug(slug);
      if (
        targetSlug &&
        !FORBIDDEN_PROTO_KEYS.has(targetSlug) &&
        entry &&
        typeof entry === 'object' &&
        !Array.isArray(entry) &&
        typeof entry.to === 'string' &&
        typeof entry.summary === 'string' &&
        entry.summary.trim()
      ) {
        const targetTo = normalizeLegacySlug(entry.to);
        if (FORBIDDEN_PROTO_KEYS.has(entry.to) || FORBIDDEN_PROTO_KEYS.has(targetTo) || !targetTo) {
          continue;
        }
        if (targetSlug === slug || !Object.hasOwn(handoffDraftsBySlug, targetSlug)) {
          handoffDraftsBySlug[targetSlug] = { to: targetTo, summary: entry.summary };
        }
      }
    }
  }

  const recalledDrafts: RecalledHandoffDraft[] = [];
  if (Array.isArray(raw?.recalledDrafts)) {
    for (const draft of raw.recalledDrafts) {
      if (
        draft &&
        typeof draft === 'object' &&
        !Array.isArray(draft) &&
        typeof draft.id === 'string' &&
        typeof draft.from === 'string' &&
        typeof draft.to === 'string' &&
        typeof draft.summary === 'string' &&
        draft.id &&
        draft.from &&
        draft.to &&
        draft.summary.trim()
      ) {
        const fromSlug = normalizeLegacySlug(draft.from);
        const toSlug = normalizeLegacySlug(draft.to);
        if (
          FORBIDDEN_PROTO_KEYS.has(draft.from) ||
          FORBIDDEN_PROTO_KEYS.has(draft.to) ||
          FORBIDDEN_PROTO_KEYS.has(fromSlug) ||
          FORBIDDEN_PROTO_KEYS.has(toSlug) ||
          !fromSlug ||
          !toSlug
        ) {
          continue;
        }
        recalledDrafts.push({
          id: draft.id,
          from: fromSlug,
          to: toSlug,
          summary: draft.summary,
        });
      }
    }
  }

  const deskProvider: DeskMode =
    typeof raw?.deskProvider === 'string' && ALLOWED_DESK_MODES.has(raw.deskProvider as DeskMode)
      ? (raw.deskProvider as DeskMode)
      : 'sample';

  const completedQuests: Record<string, PersistedQuestCompletion> = {};
  const rawCompleted = raw?.questProgress?.completed;
  if (rawCompleted && typeof rawCompleted === 'object' && !Array.isArray(rawCompleted)) {
    const questIdPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
    let count = 0;
    for (const [questId, entry] of Object.entries(rawCompleted)) {
      if (count >= MAX_PERSISTED_QUEST_ENTRIES) break;
      if (FORBIDDEN_PROTO_KEYS.has(questId) || !questIdPattern.test(questId)) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rawEvidence = (entry as { evidence?: unknown }).evidence;
      if (typeof rawEvidence !== 'string') continue;
      const trimmedEvidence = rawEvidence.trim();
      if (!isVerifiedQuestEvidence(trimmedEvidence)) continue;
      const rawCompletedAt = (entry as { completedAt?: unknown }).completedAt;
      const completedAt =
        typeof rawCompletedAt === 'string' && rawCompletedAt.trim()
          ? rawCompletedAt.trim().slice(0, 64)
          : new Date(0).toISOString();
      const targetQuestId = Object.hasOwn(LEGACY_QUEST_ID_MAP, questId) ? LEGACY_QUEST_ID_MAP[questId]! : questId;
      const signedReceipt = parseSignedQuestEvidenceReceipt(trimmedEvidence);
      if (signedReceipt && signedReceipt.questId !== toSiteQuestId(targetQuestId)) {
        continue;
      }
      if (targetQuestId !== questId && Object.hasOwn(completedQuests, targetQuestId)) {
        continue;
      }
      const isNewEntry = !Object.hasOwn(completedQuests, targetQuestId);
      completedQuests[targetQuestId] = {
        completedAt,
        evidence: trimmedEvidence,
      };
      if (isNewEntry) count += 1;
    }
  }

  return {
    schemaVersion: 1,
    activeSlug: typeof raw?.activeSlug === 'string' ? normalizeLegacySlug(raw.activeSlug) : '',
    wizardUrlsBySlug,
    deskProvider,
    customModelsByProvider,
    consentedProviders,
    deskDraftsBySlug,
    handoffDraftsBySlug,
    recalledDrafts,
    questProgress: { completed: completedQuests },
    aiClientConfirmations: sanitizeAiClientConfirmations(raw?.aiClientConfirmations),
  };
}

export const MAX_STATE_BYTES = 120_000;
const STATE_UTF8 = new TextEncoder();

function utf8JsonBytes(value: unknown): number {
  return STATE_UTF8.encode(JSON.stringify(value)).length;
}

export function trimDraftsToBudget(
  state: PersistedColympusState,
  maxBytes = MAX_STATE_BYTES,
): PersistedColympusState {
  if (utf8JsonBytes(state) <= maxBytes) {
    return state;
  }
  const deskDrafts = { ...state.deskDraftsBySlug };
  const handoffDrafts = { ...state.handoffDraftsBySlug };
  const recalledDrafts = [...state.recalledDrafts];

  type Candidate =
    | { kind: 'desk'; key: string; bytes: number; order: number; tieKey: string }
    | { kind: 'handoff'; key: string; bytes: number; order: number; tieKey: string }
    | { kind: 'recalled'; id: string; bytes: number; order: number; tieKey: string };

  let next: PersistedColympusState = {
    ...state,
    deskDraftsBySlug: deskDrafts,
    handoffDraftsBySlug: handoffDrafts,
    recalledDrafts,
  };

  while (utf8JsonBytes(next) > maxBytes) {
    const deskEntries = Object.entries(deskDrafts);
    const handoffEntries = Object.entries(handoffDrafts);
    const deskCount = deskEntries.length;
    const handoffCount = handoffEntries.length;
    const recalledCount = recalledDrafts.length;

    const candidates: Candidate[] = [
      ...recalledDrafts.map((entry) => ({
        kind: 'recalled' as const,
        id: entry.id,
        bytes: utf8JsonBytes(entry) + (recalledCount > 1 ? 1 : 0),
        order: 0,
        tieKey: entry.id,
      })),
      ...handoffEntries.map(([key, entry]) => ({
        kind: 'handoff' as const,
        key,
        bytes: utf8JsonBytes(key) + 1 + utf8JsonBytes(entry) + (handoffCount > 1 ? 1 : 0),
        order: 1,
        tieKey: key,
      })),
      ...deskEntries.map(([key, text]) => ({
        kind: 'desk' as const,
        key,
        bytes: utf8JsonBytes(key) + 1 + utf8JsonBytes(text) + (deskCount > 1 ? 1 : 0),
        order: 2,
        tieKey: key,
      })),
    ].sort((a, b) => {
      if (b.bytes !== a.bytes) return b.bytes - a.bytes;
      if (a.order !== b.order) return a.order - b.order;
      return a.tieKey < b.tieKey ? -1 : a.tieKey > b.tieKey ? 1 : 0;
    });

    const victim = candidates[0];
    if (!victim) {
      break;
    }
    if (victim.kind === 'desk') {
      delete deskDrafts[victim.key];
    } else if (victim.kind === 'handoff') {
      delete handoffDrafts[victim.key];
    } else {
      const idx = recalledDrafts.findIndex((d) => d.id === victim.id);
      if (idx !== -1) recalledDrafts.splice(idx, 1);
    }
    next = {
      ...state,
      deskDraftsBySlug: deskDrafts,
      handoffDraftsBySlug: handoffDrafts,
      recalledDrafts,
    };
  }
  return next;
}

export const PORTABLE_WORKSPACE_FORMAT = 'colympus-workspace/v1' as const;
export const PORTABLE_WORKSPACE_SCHEMA_VERSION = 1 as const;

export type PortableWorkspaceState = Omit<
  PersistedColympusState,
  'consentedProviders' | 'aiClientConfirmations'
>;

export interface PortableWorkspaceEnvelope {
  readonly format: typeof PORTABLE_WORKSPACE_FORMAT;
  readonly schemaVersion: typeof PORTABLE_WORKSPACE_SCHEMA_VERSION;
  readonly exportedAt: string;
  readonly workspace: PortableWorkspaceState;
}

export interface PortableWorkspaceImportResult {
  readonly state: PersistedColympusState;
  readonly exportedAt: string | null;
  readonly strippedConsentCount: number;
  readonly rejectedUrlSlugs: readonly string[];
}

export function buildWorkspaceBackupFilename(exportedAtIso: string): string {
  const safeStamp =
    exportedAtIso
      .trim()
      .replace(/\.\d+Z$/i, 'Z')
      .replace(/:/g, '-')
      .replace(/[^A-Za-z0-9TZ_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'export';
  return `colympus-workspace-${safeStamp}.json`;
}

function redactDraftSecrets(state: PersistedColympusState): PersistedColympusState {
  const deskDraftsBySlug: Record<string, string> = {};
  for (const [slug, draft] of Object.entries(state.deskDraftsBySlug)) {
    deskDraftsBySlug[slug] = redactSecretsForExport(draft);
  }
  const handoffDraftsBySlug: Record<string, HandoffDraftEntry> = {};
  for (const [slug, entry] of Object.entries(state.handoffDraftsBySlug)) {
    handoffDraftsBySlug[slug] = {
      to: entry.to,
      summary: redactSecretsForExport(entry.summary),
    };
  }
  const recalledDrafts = state.recalledDrafts.map((draft) => ({
    ...draft,
    summary: redactSecretsForExport(draft.summary),
  }));
  return {
    ...state,
    deskDraftsBySlug,
    handoffDraftsBySlug,
    recalledDrafts,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function buildPortableEnvelope(
  state: PersistedColympusState,
  exportedAt: string,
): PortableWorkspaceEnvelope {
  const { consentedProviders: _omittedConsent, aiClientConfirmations: _omittedConfs, ...workspace } = state;
  return {
    format: PORTABLE_WORKSPACE_FORMAT,
    schemaVersion: PORTABLE_WORKSPACE_SCHEMA_VERSION,
    exportedAt,
    workspace,
  };
}

export function serializePortableWorkspace(
  state: Partial<PersistedColympusState> | null | undefined,
  opts?: { exportedAt?: string; maxBytes?: number },
): string {
  const maxBytes = opts?.maxBytes ?? MAX_STATE_BYTES;
  const sanitized = sanitizePersistedState(state);
  let working: PersistedColympusState = redactDraftSecrets({
    ...sanitized,
    activeSlug: FORBIDDEN_PROTO_KEYS.has(sanitized.activeSlug) ? '' : sanitized.activeSlug,
    consentedProviders: [],
    aiClientConfirmations: {},
  });
  const exportedAt =
    typeof opts?.exportedAt === 'string' && opts.exportedAt.trim()
      ? opts.exportedAt.trim().slice(0, 64)
      : new Date().toISOString();

  const pretty = JSON.stringify(buildPortableEnvelope(working, exportedAt), null, 2);
  if (STATE_UTF8.encode(pretty).length <= maxBytes) {
    return pretty;
  }

  let serialized = JSON.stringify(buildPortableEnvelope(working, exportedAt));
  while (STATE_UTF8.encode(serialized).length > maxBytes) {
    const currentBytes = STATE_UTF8.encode(serialized).length;
    const overage = currentBytes - maxBytes;
    const prevWorkingBytes = utf8JsonBytes(working);
    const trimmed = trimDraftsToBudget(working, Math.max(0, prevWorkingBytes - Math.max(1, overage)));
    const nextWorkingBytes = utf8JsonBytes(trimmed);
    if (nextWorkingBytes >= prevWorkingBytes) {
      break;
    }
    working = trimmed;
    serialized = JSON.stringify(buildPortableEnvelope(working, exportedAt));
  }
  if (STATE_UTF8.encode(serialized).length > maxBytes) {
    throw new RangeError(`Serialized workspace exceeds maximum size of ${maxBytes} bytes.`);
  }
  return serialized;
}

export function parsePortableWorkspace(
  rawJson: string,
  maxBytes = MAX_STATE_BYTES,
): PortableWorkspaceImportResult {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    throw new TypeError('Workspace backup file is empty.');
  }
  if (STATE_UTF8.encode(rawJson).length > maxBytes) {
    throw new RangeError(`Workspace backup exceeds maximum size of ${maxBytes} bytes.`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson, (key, value) => (FORBIDDEN_PROTO_KEYS.has(key) ? undefined : value));
  } catch {
    throw new SyntaxError('Invalid JSON in workspace backup file.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('Workspace backup must be a JSON object.');
  }
  const envelope = parsed as Record<string, unknown>;
  if (envelope.format !== PORTABLE_WORKSPACE_FORMAT) {
    throw new TypeError('Unsupported workspace backup format.');
  }
  if (envelope.schemaVersion !== PORTABLE_WORKSPACE_SCHEMA_VERSION) {
    throw new TypeError('Unsupported workspace backup schema version.');
  }
  if (!isPlainObject(envelope.workspace)) {
    throw new TypeError('Workspace backup is missing workspace state.');
  }
  const rawWorkspace = envelope.workspace;
  if (rawWorkspace.schemaVersion !== undefined && rawWorkspace.schemaVersion !== 1) {
    throw new TypeError('Unsupported workspace state schema version.');
  }
  if (rawWorkspace.activeSlug !== undefined && typeof rawWorkspace.activeSlug !== 'string') {
    throw new TypeError('Workspace backup field "activeSlug" must be a string.');
  }
  if (rawWorkspace.deskProvider !== undefined && typeof rawWorkspace.deskProvider !== 'string') {
    throw new TypeError('Workspace backup field "deskProvider" must be a string.');
  }
  for (const mapField of [
    'wizardUrlsBySlug',
    'customModelsByProvider',
    'deskDraftsBySlug',
    'handoffDraftsBySlug',
    'aiClientConfirmations',
  ] as const) {
    if (rawWorkspace[mapField] !== undefined && !isPlainObject(rawWorkspace[mapField])) {
      throw new TypeError(`Workspace backup field "${mapField}" must be an object.`);
    }
  }
  for (const arrayField of ['consentedProviders', 'recalledDrafts'] as const) {
    if (rawWorkspace[arrayField] !== undefined && !Array.isArray(rawWorkspace[arrayField])) {
      throw new TypeError(`Workspace backup field "${arrayField}" must be an array.`);
    }
  }
  if (rawWorkspace.questProgress !== undefined) {
    if (!isPlainObject(rawWorkspace.questProgress)) {
      throw new TypeError('Workspace backup field "questProgress" is malformed.');
    }
    const rawCompleted = rawWorkspace.questProgress.completed;
    if (rawCompleted !== undefined && !isPlainObject(rawCompleted)) {
      throw new TypeError('Workspace backup field "questProgress" is malformed.');
    }
  }

  const strippedConsentCount = Array.isArray(rawWorkspace.consentedProviders)
    ? rawWorkspace.consentedProviders.length
    : 0;

  const rejectedUrlSlugs: string[] = [];
  if (isPlainObject(rawWorkspace.wizardUrlsBySlug)) {
    for (const [slug, url] of Object.entries(rawWorkspace.wizardUrlsBySlug)) {
      if (FORBIDDEN_PROTO_KEYS.has(slug)) continue;
      if (typeof url !== 'string' || validatePersistedMcpUrl(url) === null) {
        rejectedUrlSlugs.push(slug);
      }
    }
  }

  const sanitized = sanitizePersistedState({
    ...(rawWorkspace as Partial<PersistedColympusState>),
    consentedProviders: [],
    aiClientConfirmations: {},
  });
  const redacted = redactDraftSecrets({
    ...sanitized,
    activeSlug: FORBIDDEN_PROTO_KEYS.has(sanitized.activeSlug) ? '' : sanitized.activeSlug,
    consentedProviders: [],
    aiClientConfirmations: {},
  });
  const state: PersistedColympusState = {
    ...trimDraftsToBudget(redacted, maxBytes),
    consentedProviders: [],
    aiClientConfirmations: {},
  };

  return {
    state,
    exportedAt:
      typeof envelope.exportedAt === 'string' && envelope.exportedAt.trim()
        ? envelope.exportedAt.trim().slice(0, 64)
        : null,
    strippedConsentCount,
    rejectedUrlSlugs,
  };
}

export function mergeImportedWorkspaceWithLocalConfirmations(opts: {
  imported: PersistedColympusState;
  resolvedActiveSlug: string;
  localConfirmations: AiClientConfirmationState;
  validSlugs: readonly string[];
  verifiedQuestProgress: PersistedQuestProgress;
  maxBytes?: number;
}): { state: PersistedColympusState; localConfirmations: AiClientConfirmationState } {
  const maxBytes = opts.maxBytes ?? MAX_STATE_BYTES;
  let retainedConfirmations: AiClientConfirmationState = { ...opts.localConfirmations };
  for (const slug of opts.validSlugs) {
    retainedConfirmations = invalidateStaleConfirmationsForSlug(
      retainedConfirmations,
      slug,
      opts.imported.wizardUrlsBySlug[slug] ?? null,
    );
  }
  for (const slug of Object.keys(retainedConfirmations)) {
    if (!Object.hasOwn(opts.imported.wizardUrlsBySlug, slug)) {
      delete retainedConfirmations[slug];
    }
  }
  const merged = sanitizePersistedState({
    ...opts.imported,
    activeSlug: opts.resolvedActiveSlug,
    aiClientConfirmations: retainedConfirmations,
    questProgress: opts.verifiedQuestProgress,
    consentedProviders: [],
  });
  if (utf8JsonBytes(merged) > maxBytes) {
    throw new RangeError(
      `Imported workspace combined with local client confirmations exceeds maximum size of ${maxBytes} bytes.`,
    );
  }
  return { state: merged, localConfirmations: merged.aiClientConfirmations };
}

export interface WorkspaceConfigApplyResult {
  readonly appliedQuestCount?: number;
}

export interface WorkspaceConfigControlsOptions {
  exportBtn: HTMLButtonElement | null;
  importBtn: HTMLButtonElement | null;
  importInput: HTMLInputElement | null;
  statusEl: HTMLElement | null;
  saveDownload?: ((filename: string, bytes: Uint8Array) => Promise<string>) | null;
  getExportState: () => PersistedColympusState;
  onApplyImportedState: (
    state: PersistedColympusState,
  ) => Promise<WorkspaceConfigApplyResult | void> | WorkspaceConfigApplyResult | void;
  nowIso?: () => string;
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function bindWorkspaceConfigControls(opts: WorkspaceConfigControlsOptions): void {
  const { exportBtn, importBtn, importInput, statusEl } = opts;
  const setStatus = (state: 'valid' | 'error' | 'info', message: string): void => {
    if (!statusEl) return;
    statusEl.hidden = false;
    statusEl.dataset.state = state;
    statusEl.textContent = message;
  };

  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const exportedAtIso = opts.nowIso ? opts.nowIso() : new Date().toISOString();
      const filename = buildWorkspaceBackupFilename(exportedAtIso);
      let bytes: Uint8Array;
      try {
        const json = serializePortableWorkspace(opts.getExportState(), { exportedAt: exportedAtIso });
        bytes = STATE_UTF8.encode(json);
      } catch (err) {
        setStatus(
          'error',
          `Workspace export failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }

      if (typeof opts.saveDownload === 'function') {
        exportBtn.disabled = true;
        try {
          const savedPath = await opts.saveDownload(filename, bytes);
          setStatus(
            'valid',
            `Exported non-secret workspace config: ${savedPath} (API keys and cloud consent excluded).`,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message === 'Save cancelled') {
            setStatus('info', 'Workspace export cancelled.');
          } else {
            setStatus('error', `Workspace export failed: ${message}`);
          }
        } finally {
          exportBtn.disabled = false;
        }
        return;
      }

      if (typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const blob = new Blob([copy], { type: 'application/json;charset=utf-8' });
        const objectUrl = URL.createObjectURL(blob);
        let clicked = false;
        try {
          const link = document.createElement('a') as HTMLAnchorElement & { click?: () => void };
          link.setAttribute('href', objectUrl);
          link.setAttribute('download', filename);
          if (typeof link.click === 'function') {
            link.click();
          }
          clicked = true;
          setStatus(
            'valid',
            `Downloaded non-secret workspace config: ${filename} (API keys and cloud consent excluded).`,
          );
        } catch (err) {
          setStatus(
            'error',
            `Workspace export failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          if (typeof URL.revokeObjectURL === 'function') {
            if (clicked) {
              setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
            } else {
              URL.revokeObjectURL(objectUrl);
            }
          }
        }
      } else {
        setStatus('error', 'Workspace export is unavailable in this environment.');
      }
    });
  }

  if (importBtn && importInput) {
    importBtn.addEventListener('click', () => {
      importInput.value = '';
      importInput.click();
    });

    importInput.addEventListener('change', async () => {
      const file = importInput.files?.[0];
      if (!file) return;
      if (typeof file.size === 'number' && file.size > MAX_STATE_BYTES) {
        importInput.value = '';
        setStatus(
          'error',
          `Workspace import failed: file exceeds maximum size of ${MAX_STATE_BYTES} bytes.`,
        );
        return;
      }

      importBtn.disabled = true;
      try {
        const rawText = await file.text();
        const parsed = parsePortableWorkspace(rawText);
        const applied = await opts.onApplyImportedState(parsed.state);
        const urlCount = Object.keys(parsed.state.wizardUrlsBySlug).length;
        const modelCount = Object.keys(parsed.state.customModelsByProvider).length;
        const parsedQuestCount = Object.keys(parsed.state.questProgress.completed).length;
        const questCount =
          typeof applied?.appliedQuestCount === 'number'
            ? applied.appliedQuestCount
            : parsedQuestCount;
        const skippedQuestCount = Math.max(0, parsedQuestCount - questCount);
        const notes: string[] = [];
        if (parsed.rejectedUrlSlugs.length > 0) {
          notes.push(`skipped ${pluralize(parsed.rejectedUrlSlugs.length, 'invalid URL')}`);
        }
        if (skippedQuestCount > 0) {
          notes.push(`skipped ${pluralize(skippedQuestCount, 'unverified quest')}`);
        }
        if (parsed.strippedConsentCount > 0) {
          notes.push(`stripped ${pluralize(parsed.strippedConsentCount, 'consent flag')}`);
        }
        const suffix = notes.length > 0 ? `; ${notes.join(', ')}` : '';
        setStatus(
          'valid',
          `Imported workspace config (${pluralize(urlCount, 'MCP URL')}, ${pluralize(modelCount, 'custom model')}, ${pluralize(questCount, 'quest')}${suffix}). Cloud consent stays opt-in on this device.`,
        );
      } catch (err) {
        setStatus(
          'error',
          `Workspace import failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        importInput.value = '';
        importBtn.disabled = false;
      }
    });
  }
}

export interface StateStoreController {
  load(): Promise<PersistedColympusState>;
  getSnapshot(): PersistedColympusState;
  scheduleSave(next: Partial<PersistedColympusState>): void;
  flush(): Promise<void>;
}

export function createColympusStateStore(
  ipc: CharacterKitIpc | null,
  debounceMs = 250,
): StateStoreController {
  const persistence = ipc
    ? createStatePersistence(ipc, {
        schemaVersion: 1,
        defaults: DEFAULT_PERSISTED_STATE as unknown as Record<string, unknown>,
      })
    : null;

  let current: PersistedColympusState = sanitizePersistedState(DEFAULT_PERSISTED_STATE);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;

  const commit = async (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (!persistence || !dirty) return;
    dirty = false;
    try {
      const fitted = trimDraftsToBudget(sanitizePersistedState(current));
      await persistence.save(fitted as unknown as Record<string, unknown>);
    } catch {
      // Non-fatal in browser previews or read-only sandboxes.
    }
  };

  return {
    async load(): Promise<PersistedColympusState> {
      if (!persistence) {
        current = sanitizePersistedState(DEFAULT_PERSISTED_STATE);
        return current;
      }
      try {
        const loaded = (await persistence.load()) as Partial<PersistedColympusState>;
        current = sanitizePersistedState(loaded);
      } catch {
        current = sanitizePersistedState(DEFAULT_PERSISTED_STATE);
      }
      return current;
    },
    getSnapshot(): PersistedColympusState {
      return sanitizePersistedState(current);
    },
    scheduleSave(next: Partial<PersistedColympusState>): void {
      current = sanitizePersistedState({ ...current, ...next });
      dirty = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        void commit();
      }, debounceMs);
    },
    async flush(): Promise<void> {
      await commit();
    },
  };
}
