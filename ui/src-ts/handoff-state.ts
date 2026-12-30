import type { RecalledHandoffDraft } from './handoffs.ts';

export interface HandoffDraftEntry {
  readonly to: string;
  readonly summary: string;
}

export interface HandoffDraftState {
  readonly handoffDraftsBySlug: Map<string, HandoffDraftEntry>;
  readonly recalledDrafts: RecalledHandoffDraft[];
}

export function createHandoffDraftState(initial?: {
  draftsBySlug?: Record<string, HandoffDraftEntry>;
  recalledDrafts?: RecalledHandoffDraft[];
}): HandoffDraftState {
  const handoffDraftsBySlug = new Map<string, HandoffDraftEntry>();
  if (initial?.draftsBySlug) {
    for (const [slug, entry] of Object.entries(initial.draftsBySlug)) {
      if (slug && entry?.to && entry?.summary) {
        handoffDraftsBySlug.set(slug, { to: entry.to, summary: entry.summary });
      }
    }
  }
  const recalledDrafts = Array.isArray(initial?.recalledDrafts)
    ? initial.recalledDrafts
        .filter((d) => d && d.id && d.from && d.to && d.summary)
        .map((d) => ({ id: d.id, from: d.from, to: d.to, summary: d.summary }))
    : [];
  return { handoffDraftsBySlug, recalledDrafts };
}

export function saveCharacterHandoffDraft(
  state: HandoffDraftState,
  fromSlug: string,
  targetSlug: string,
  summary: string,
): void {
  if (summary.trim() && targetSlug) {
    state.handoffDraftsBySlug.set(fromSlug, { to: targetSlug, summary });
  } else {
    state.handoffDraftsBySlug.delete(fromSlug);
  }
}

export interface HandoffDraftInputControl {
  value: string;
  addEventListener(event: string, cb: () => void): void;
}

export function bindHandoffDraftInputs(opts: {
  handoffSelect: HandoffDraftInputControl;
  handoffSummary: HandoffDraftInputControl;
  draftState: HandoffDraftState;
  getActiveSlug: () => string;
  onPersist: () => void;
}): void {
  const { handoffSelect, handoffSummary, draftState, getActiveSlug, onPersist } = opts;
  const syncDraft = (): void => {
    const slug = getActiveSlug();
    const hadDraft = draftState.handoffDraftsBySlug.has(slug);
    saveCharacterHandoffDraft(draftState, slug, handoffSelect.value, handoffSummary.value);
    if (hadDraft || draftState.handoffDraftsBySlug.has(slug)) {
      onPersist();
    }
  };
  handoffSummary.addEventListener('input', syncDraft);
  handoffSelect.addEventListener('change', syncDraft);
}

export function restoreRecalledHandoffDraft(
  state: HandoffDraftState,
  draft: RecalledHandoffDraft,
  currentTarget: string,
  currentSummary: string,
): { activeSlug: string; to: string; summary: string } {
  const idx = state.recalledDrafts.findIndex((d) => d.id === draft.id);
  if (idx !== -1) {
    state.recalledDrafts.splice(idx, 1);
  }

  const occupiedSummary = currentSummary.trim();
  if (occupiedSummary && currentTarget && draft.from !== currentTarget) {
    state.recalledDrafts.unshift({
      id: `handoff-draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      from: draft.from,
      to: currentTarget,
      summary: occupiedSummary,
    });
  }

  state.handoffDraftsBySlug.delete(draft.from);
  return {
    activeSlug: draft.from,
    to: draft.to,
    summary: draft.summary,
  };
}

export function stageCompositionHandoffDraft(
  state: HandoffDraftState,
  suggestion: { readonly from: string; readonly to: string; readonly summary: string },
  currentTarget: string,
  currentSummary: string,
): { activeSlug: string; to: string; summary: string; preservedDraft: RecalledHandoffDraft | null } {
  const existingSaved = state.handoffDraftsBySlug.get(suggestion.from);
  const trimmedCurrent = currentSummary.trim();
  const occupiedSummary = trimmedCurrent || existingSaved?.summary.trim() || '';
  const occupiedTarget = trimmedCurrent
    ? currentTarget.trim()
    : (existingSaved?.to.trim() ?? currentTarget.trim());
  const nextSummary = suggestion.summary.trim();

  let preservedDraft: RecalledHandoffDraft | null = null;
  if (
    occupiedSummary &&
    occupiedTarget &&
    suggestion.from !== occupiedTarget &&
    (occupiedTarget !== suggestion.to || occupiedSummary !== nextSummary)
  ) {
    preservedDraft = {
      id: `handoff-draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      from: suggestion.from,
      to: occupiedTarget,
      summary: occupiedSummary,
    };
    state.recalledDrafts.unshift(preservedDraft);
  }

  saveCharacterHandoffDraft(state, suggestion.from, suggestion.to, suggestion.summary);
  return {
    activeSlug: suggestion.from,
    to: suggestion.to,
    summary: suggestion.summary,
    preservedDraft,
  };
}
