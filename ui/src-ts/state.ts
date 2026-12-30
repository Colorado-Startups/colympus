import {
  createStatePersistence,
  type CharacterKitIpc,
  type DeskProvider,
} from '@colorado-startups/character-kit/app';
import { isBlockedPrcHost } from '@colorado-startups/character-kit/registry';
import {
  sanitizeAiClientConfirmations,
  type AiClientConfirmationState,
} from './ai-client-wiring.ts';
import type { DeskMode } from './desk.ts';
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

export function validatePersistedMcpUrl(rawUrl: string): string | null {
  const clean = rawUrl.trim();
  if (!clean) return null;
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
      return null;
    }
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (host === 'example.com' || host.endsWith('.example') || host.includes('.example.')) {
      return null;
    }
    if (isBlockedPrcHost(host)) {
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
  if (raw?.wizardUrlsBySlug && typeof raw.wizardUrlsBySlug === 'object') {
    for (const [slug, url] of Object.entries(raw.wizardUrlsBySlug)) {
      if (typeof url === 'string') {
        const valid = validatePersistedMcpUrl(url);
        const targetSlug = normalizeLegacySlug(slug);
        if (targetSlug && valid && (targetSlug === slug || !Object.hasOwn(wizardUrlsBySlug, targetSlug))) {
          wizardUrlsBySlug[targetSlug] = migrateLegacyMcpUrl(slug, valid);
        }
      }
    }
  }

  const customModelsByProvider: Record<string, string> = {};
  if (raw?.customModelsByProvider && typeof raw.customModelsByProvider === 'object') {
    for (const [provider, model] of Object.entries(raw.customModelsByProvider)) {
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
  if (raw?.deskDraftsBySlug && typeof raw.deskDraftsBySlug === 'object') {
    for (const [slug, draft] of Object.entries(raw.deskDraftsBySlug)) {
      const targetSlug = normalizeLegacySlug(slug);
      if (targetSlug && typeof draft === 'string' && draft.trim()) {
        if (targetSlug === slug || !Object.hasOwn(deskDraftsBySlug, targetSlug)) {
          deskDraftsBySlug[targetSlug] = draft;
        }
      }
    }
  }

  const handoffDraftsBySlug: Record<string, HandoffDraftEntry> = {};
  if (raw?.handoffDraftsBySlug && typeof raw.handoffDraftsBySlug === 'object') {
    for (const [slug, entry] of Object.entries(raw.handoffDraftsBySlug)) {
      const targetSlug = normalizeLegacySlug(slug);
      if (targetSlug && entry && typeof entry.to === 'string' && typeof entry.summary === 'string' && entry.summary.trim()) {
        if (targetSlug === slug || !Object.hasOwn(handoffDraftsBySlug, targetSlug)) {
          handoffDraftsBySlug[targetSlug] = { to: normalizeLegacySlug(entry.to), summary: entry.summary };
        }
      }
    }
  }

  const recalledDrafts: RecalledHandoffDraft[] = [];
  if (Array.isArray(raw?.recalledDrafts)) {
    for (const draft of raw.recalledDrafts) {
      if (
        draft &&
        typeof draft.id === 'string' &&
        typeof draft.from === 'string' &&
        typeof draft.to === 'string' &&
        typeof draft.summary === 'string' &&
        draft.id &&
        draft.from &&
        draft.to &&
        draft.summary.trim()
      ) {
        recalledDrafts.push({
          id: draft.id,
          from: normalizeLegacySlug(draft.from),
          to: normalizeLegacySlug(draft.to),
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
    const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
    const questIdPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/;
    let count = 0;
    for (const [questId, entry] of Object.entries(rawCompleted)) {
      if (count >= MAX_PERSISTED_QUEST_ENTRIES) break;
      if (forbiddenKeys.has(questId) || !questIdPattern.test(questId)) continue;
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

export interface StateStoreController {
  load(): Promise<PersistedColympusState>;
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
