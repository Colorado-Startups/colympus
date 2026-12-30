import {
  createRosterState,
  type EntitlementSnapshot,
  type RosterHandoff,
} from '@colorado-startups/character-kit/app';
import type { UiCharacter } from './types.ts';

export type RosterManager = ReturnType<typeof createRosterState>;
export type HandoffOriginMode = 'sample' | 'live';

/** Only `always_unlocked` (OSS Linux/dev) bypasses slug-level entitlement checks. */
export function isAlwaysUnlockedEntitlement(
  entitlements: EntitlementSnapshot | null,
  hasStoreAdapter: boolean,
): boolean {
  return entitlements ? entitlements.mode === 'always_unlocked' : !hasStoreAdapter;
}

/** In Store modes, check `unlockedSlugs` strictly even when `fullTeam` is true. */
export function isEntitlementSlugUnlocked(
  entitlements: EntitlementSnapshot | null,
  slug: string,
  hasStoreAdapter: boolean,
): boolean {
  const clean = slug.trim().toLowerCase();
  if (!clean) return false;
  if (!entitlements) {
    return !hasStoreAdapter;
  }
  return entitlements.mode === 'always_unlocked' || entitlements.unlockedSlugs.includes(clean);
}

export interface HandoffPayload {
  readonly originMode: HandoffOriginMode;
  readonly provider?: string;
}

export function getHandoffOriginMode(item: { payload?: unknown }): HandoffOriginMode {
  if (
    item.payload &&
    typeof item.payload === 'object' &&
    (item.payload as { originMode?: unknown }).originMode === 'live'
  ) {
    return 'live';
  }
  return 'sample';
}

export function createColympusRoster(
  characters: readonly UiCharacter[],
  allUnlocked = true,
): RosterManager {
  return createRosterState(
    characters.map((c) => ({
      slug: c.slug,
      name: c.name,
      role: c.role,
      handoffTargets: [...c.handoffTargets],
    })),
    { allUnlocked, selectedSlug: characters[0]?.slug },
  );
}

export interface RecalledHandoffDraft {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly summary: string;
}

export interface CompositionHandoffSuggestion {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly boundary: string;
  readonly summary: string;
}

export function seedCompositionHandoffSuggestions(
  existing: readonly CompositionHandoffSuggestion[],
  incoming: readonly CompositionHandoffSuggestion[],
): CompositionHandoffSuggestion[] {
  const byId = new Map<string, CompositionHandoffSuggestion>();
  for (const item of existing) {
    if (item.id && item.from && item.to && item.summary.trim()) {
      byId.set(item.id, item);
    }
  }
  for (const item of incoming) {
    if (item.id && item.from && item.to && item.summary.trim()) {
      byId.set(item.id, {
        id: item.id,
        from: item.from,
        to: item.to,
        boundary: item.boundary,
        summary: item.summary.trim(),
      });
    }
  }
  return [...byId.values()].sort((a, b) => {
    if (a.to !== b.to) return a.to < b.to ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function renderHandoffQueue(
  roster: RosterManager,
  characters: readonly UiCharacter[],
  activeSlug: string,
  onOpenInDesk?: (item: { id: string; from: string; to: string; summary: string }) => void,
  recalledDrafts: readonly RecalledHandoffDraft[] = [],
  onRestoreRecalled?: (draft: RecalledHandoffDraft) => void,
  onDismissRecalled?: (id: string) => void,
  onCompleteHandoff?: (completed: RosterHandoff) => void,
  compositionSuggestions: readonly CompositionHandoffSuggestion[] = [],
  onAcceptCompositionSuggestion?: (suggestion: CompositionHandoffSuggestion) => void,
  onDismissCompositionSuggestion?: (id: string) => void,
): void {
  const select = document.getElementById('handoffTargetSelect') as HTMLSelectElement | null;
  const list = document.getElementById('handoffQueue');
  if (!select || !list) return;

  const active = characters.find((c) => c.slug === activeSlug) ?? characters[0];
  const prevSelection = select.dataset.activeSlug === active.slug ? select.value : '';
  select.dataset.activeSlug = active.slug;
  select.replaceChildren();
  const targets = characters.filter((c) => c.slug !== active.slug);
  targets.sort((a, b) => {
    const aPreferred = active.handoffTargets.includes(a.slug) ? 0 : 1;
    const bPreferred = active.handoffTargets.includes(b.slug) ? 0 : 1;
    return aPreferred - bPreferred;
  });

  for (const target of targets) {
    const opt = document.createElement('option');
    opt.value = target.slug;
    opt.textContent = `${target.name} (${target.title})`;
    select.appendChild(opt);
  }
  if (prevSelection && targets.some((t) => t.slug === prevSelection)) {
    select.value = prevSelection;
  }

  const snap = roster.snapshot();
  list.replaceChildren();
  if (snap.handoffs.length === 0 && recalledDrafts.length === 0 && compositionSuggestions.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.textContent = 'No teammate handoffs queued yet.';
    list.appendChild(empty);
    return;
  }

  for (const suggestion of compositionSuggestions) {
    const li = document.createElement('li');
    li.className = 'handoff-item';
    li.dataset.compositionSuggestionId = suggestion.id;

    const label = document.createElement('span');
    label.textContent = `[Composition · ${suggestion.boundary}] ${suggestion.from} -> ${suggestion.to}: ${suggestion.summary}`;
    li.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'approve-actions';

    if (onAcceptCompositionSuggestion) {
      const stageBtn = document.createElement('button');
      stageBtn.type = 'button';
      stageBtn.className = 'btn btn-secondary';
      stageBtn.textContent = 'Stage Handoff';
      stageBtn.addEventListener('click', () => {
        onAcceptCompositionSuggestion(suggestion);
      });
      actions.appendChild(stageBtn);
    }

    if (onDismissCompositionSuggestion) {
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-ghost';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        onDismissCompositionSuggestion(suggestion.id);
      });
      actions.appendChild(dismissBtn);
    }

    li.appendChild(actions);
    list.appendChild(li);
  }

  for (const draft of recalledDrafts) {
    const li = document.createElement('li');
    li.className = 'handoff-item';

    const label = document.createElement('span');
    label.textContent = `[Recalled draft] ${draft.from} -> ${draft.to}: ${draft.summary}`;
    li.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'approve-actions';

    if (onRestoreRecalled) {
      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'btn btn-secondary';
      restoreBtn.textContent = 'Restore Draft';
      restoreBtn.addEventListener('click', () => {
        onRestoreRecalled(draft);
      });
      actions.appendChild(restoreBtn);
    }

    if (onDismissRecalled) {
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-ghost';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        onDismissRecalled(draft.id);
      });
      actions.appendChild(dismissBtn);
    }

    li.appendChild(actions);
    list.appendChild(li);
  }

  for (const item of snap.handoffs) {
    const li = document.createElement('li');
    li.className = 'handoff-item';

    const label = document.createElement('span');
    label.textContent = `${item.from} -> ${item.to}: ${item.summary}`;
    li.appendChild(label);

    const actions = document.createElement('div');
    actions.className = 'approve-actions';

    if (item.status !== 'completed' && onOpenInDesk) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-secondary';
      openBtn.textContent = 'Open in Desk';
      openBtn.addEventListener('click', () => {
        onOpenInDesk(item);
      });
      actions.appendChild(openBtn);
    }

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'btn btn-ghost';
    doneBtn.textContent = item.status === 'completed' ? 'Done' : 'Complete';
    doneBtn.disabled = item.status === 'completed';
    doneBtn.addEventListener('click', () => {
      if (item.status === 'completed') return;
      const completed = roster.completeHandoff(item.id);
      onCompleteHandoff?.(completed);
      renderHandoffQueue(
        roster,
        characters,
        activeSlug,
        onOpenInDesk,
        recalledDrafts,
        onRestoreRecalled,
        onDismissRecalled,
        onCompleteHandoff,
        compositionSuggestions,
        onAcceptCompositionSuggestion,
        onDismissCompositionSuggestion,
      );
    });
    actions.appendChild(doneBtn);

    li.appendChild(actions);
    list.appendChild(li);
  }
}
