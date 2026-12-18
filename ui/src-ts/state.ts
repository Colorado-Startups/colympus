import {
  createStatePersistence,
  type CharacterKitIpc,
  type DeskProvider,
} from '@colorado-startups/character-kit/app';
import type { DeskMode } from './desk.ts';
import type { HandoffDraftEntry } from './handoff-state.ts';
import type { RecalledHandoffDraft } from './handoffs.ts';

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
};

export function validatePersistedMcpUrl(rawUrl: string): string | null {
  const clean = rawUrl.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 'example.com' || host.endsWith('.example') || host.includes('.example.')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function sanitizePersistedState(
  raw: Partial<PersistedColympusState> | null | undefined,
): PersistedColympusState {
  const wizardUrlsBySlug: Record<string, string> = {};
  if (raw?.wizardUrlsBySlug && typeof raw.wizardUrlsBySlug === 'object') {
    for (const [slug, url] of Object.entries(raw.wizardUrlsBySlug)) {
      if (typeof url === 'string') {
        const valid = validatePersistedMcpUrl(url);
        if (slug && valid) {
          wizardUrlsBySlug[slug] = valid;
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
      if (slug && typeof draft === 'string' && draft.trim()) {
        deskDraftsBySlug[slug] = draft;
      }
    }
  }

  const handoffDraftsBySlug: Record<string, HandoffDraftEntry> = {};
  if (raw?.handoffDraftsBySlug && typeof raw.handoffDraftsBySlug === 'object') {
    for (const [slug, entry] of Object.entries(raw.handoffDraftsBySlug)) {
      if (slug && entry && typeof entry.to === 'string' && typeof entry.summary === 'string' && entry.summary.trim()) {
        handoffDraftsBySlug[slug] = { to: entry.to, summary: entry.summary };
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
          from: draft.from,
          to: draft.to,
          summary: draft.summary,
        });
      }
    }
  }

  const deskProvider: DeskMode =
    typeof raw?.deskProvider === 'string' && ALLOWED_DESK_MODES.has(raw.deskProvider as DeskMode)
      ? (raw.deskProvider as DeskMode)
      : 'sample';

  return {
    schemaVersion: 1,
    activeSlug: typeof raw?.activeSlug === 'string' ? raw.activeSlug : '',
    wizardUrlsBySlug,
    deskProvider,
    customModelsByProvider,
    consentedProviders,
    deskDraftsBySlug,
    handoffDraftsBySlug,
    recalledDrafts,
  };
}

export const MAX_STATE_BYTES = 120_000;
const STATE_UTF8 = new TextEncoder();

function utf8JsonBytes(value: unknown): number {
  return STATE_UTF8.encode(JSON.stringify(value)).length;
}

function trimDraftsToBudget(state: PersistedColympusState): PersistedColympusState {
  if (utf8JsonBytes(state) <= MAX_STATE_BYTES) {
    return state;
  }
  const deskDrafts = { ...state.deskDraftsBySlug };
  const handoffDrafts = { ...state.handoffDraftsBySlug };
  const recalledDrafts = [...state.recalledDrafts];

  type Candidate =
    | { kind: 'desk'; key: string; bytes: number }
    | { kind: 'handoff'; key: string; bytes: number }
    | { kind: 'recalled'; id: string; bytes: number };

  const candidates: Candidate[] = [
    ...Object.entries(deskDrafts).map(([key, text]) => ({
      kind: 'desk' as const,
      key,
      bytes: utf8JsonBytes({ [key]: text }),
    })),
    ...Object.entries(handoffDrafts).map(([key, entry]) => ({
      kind: 'handoff' as const,
      key,
      bytes: utf8JsonBytes({ [key]: entry }),
    })),
    ...recalledDrafts.map((entry) => ({
      kind: 'recalled' as const,
      id: entry.id,
      bytes: utf8JsonBytes(entry),
    })),
  ].sort((a, b) => b.bytes - a.bytes);

  for (const item of candidates) {
    if (item.kind === 'desk') {
      delete deskDrafts[item.key];
    } else if (item.kind === 'handoff') {
      delete handoffDrafts[item.key];
    } else {
      const idx = recalledDrafts.findIndex((d) => d.id === item.id);
      if (idx !== -1) recalledDrafts.splice(idx, 1);
    }
    const next: PersistedColympusState = {
      ...state,
      deskDraftsBySlug: deskDrafts,
      handoffDraftsBySlug: handoffDrafts,
      recalledDrafts,
    };
    if (utf8JsonBytes(next) <= MAX_STATE_BYTES) {
      return next;
    }
  }
  return { ...state, deskDraftsBySlug: {}, handoffDraftsBySlug: {}, recalledDrafts: [] };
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
