import {
  createCharacterKitIpc,
  createRecallQueue,
  type CharacterKitIpc,
  type EntitlementSnapshot,
  type RosterHandoff,
} from '@colorado-startups/character-kit/app';
import { initDesk } from './desk.ts';
import {
  bindHandoffDraftInputs,
  createHandoffDraftState,
  restoreRecalledHandoffDraft,
  saveCharacterHandoffDraft,
} from './handoff-state.ts';
import {
  createColympusRoster,
  getHandoffOriginMode,
  renderHandoffQueue,
  type RecalledHandoffDraft,
} from './handoffs.ts';
import { createColympusQuestController, renderXpBadge } from './quests.ts';
import { createColympusStateStore } from './state.ts';
import type { UiCharacter, UiRosterManifest } from './types.ts';
import {
  renderWizardForCharacter,
  seedWizardUrls,
  setWizardNativeActions,
  setWizardUrlChangeHandler,
  type HermesWireResult,
} from './wizard.ts';

async function loadManifest(): Promise<UiRosterManifest> {
  const resp = await fetch('./roster/characters.json');
  if (!resp.ok) {
    throw new Error(`Failed loading character roster: HTTP ${resp.status}`);
  }
  return (await resp.json()) as UiRosterManifest;
}

function renderHero(heroEl: HTMLElement, character: UiCharacter, unlocked: boolean): void {
  heroEl.replaceChildren();

  const left = document.createElement('div');
  left.className = 'hero-left';

  const img = document.createElement('img');
  img.src = character.avatar;
  img.alt = `${character.name} portrait`;
  img.className = 'hero-avatar';
  left.appendChild(img);

  const info = document.createElement('div');
  const title = document.createElement('h2');
  title.className = 'hero-title';
  title.textContent = `${character.name} · ${character.title}`;
  info.appendChild(title);

  const domain = document.createElement('p');
  domain.className = 'hero-domain';
  domain.textContent = `${character.role} · ${character.domain}`;
  info.appendChild(domain);
  left.appendChild(info);

  const statusPill = document.createElement('span');
  statusPill.className = unlocked ? 'pill pill-shields' : 'pill';
  statusPill.textContent = unlocked ? 'Desk Active' : 'Sample Mode';

  heroEl.appendChild(left);
  heroEl.appendChild(statusPill);
}

async function boot(): Promise<void> {
  const manifest = await loadManifest();
  const characters = manifest.characters;
  let activeSlug = characters[0].slug;

  let ipc: CharacterKitIpc | null = null;
  if (typeof globalThis.__TAURI__?.core?.invoke === 'function') {
    ipc = createCharacterKitIpc();
  }
  const rawInvoke = globalThis.__TAURI__?.core?.invoke;
  setWizardNativeActions({
    saveDownload: ipc ? (name, bytes) => ipc.saveDownload(name, bytes) : null,
    wireHermes:
      typeof rawInvoke === 'function' && !window.__COLYMPUS_STORE_ADAPTER__
        ? (slug, mcpUrl) =>
            rawInvoke('wire_hermes_config', { slug, mcpUrl }) as Promise<HermesWireResult>
        : null,
  });

  const stateStore = createColympusStateStore(ipc);
  const persisted = await stateStore.load();
  const initialCharacter =
    characters.find((c) => c.slug === persisted.activeSlug) ?? characters[0];
  activeSlug = initialCharacter.slug;

  const persistedWizardUrls: Record<string, string> = { ...persisted.wizardUrlsBySlug };
  seedWizardUrls(persistedWizardUrls);
  setWizardUrlChangeHandler((slug, validUrl) => {
    if (validUrl) {
      persistedWizardUrls[slug] = validUrl;
    } else {
      delete persistedWizardUrls[slug];
    }
    stateStore.scheduleSave({ wizardUrlsBySlug: { ...persistedWizardUrls } });
  });
  window.addEventListener('pagehide', () => {
    void stateStore.flush();
  });

  let entitlements: EntitlementSnapshot | null = null;
  if (ipc) {
    try {
      entitlements = await ipc.iapEntitlements();
    } catch {
      entitlements = null;
    }
  }

  const isSlugUnlocked = (slug: string): boolean => {
    if (!entitlements) {
      return !window.__COLYMPUS_STORE_ADAPTER__;
    }
    return entitlements.fullTeam || entitlements.unlockedSlugs.includes(slug);
  };

  const roster = createColympusRoster(
    characters,
    !window.__COLYMPUS_STORE_ADAPTER__ || Boolean(entitlements?.fullTeam),
  );
  if (entitlements) {
    roster.setUnlocked(entitlements.unlockedSlugs, entitlements.fullTeam);
  }

  const recallBanner = document.getElementById('recallBanner') as HTMLElement;
  const recallText = document.getElementById('recallText') as HTMLElement;
  const recallUndoBtn = document.getElementById('recallUndoBtn') as HTMLButtonElement;
  const recallQueue = createRecallQueue({ countdownSeconds: 10 });

  const syncRecallUi = (): void => {
    const cur = recallQueue.current();
    if (!cur) {
      recallBanner.hidden = true;
      return;
    }
    recallBanner.hidden = false;
    recallText.textContent = `${cur.label} (${cur.left}s remaining)`;
  };

  recallUndoBtn.addEventListener('click', () => {
    recallQueue.undoLatest();
    syncRecallUi();
  });

  const rosterList = document.getElementById('rosterList') as HTMLElement;
  const heroEl = document.getElementById('activeHero') as HTMLElement;
  const unlockSummary = document.getElementById('unlockSummary') as HTMLElement;
  const xpBadge = document.getElementById('xpBadge') as HTMLElement | null;

  const questController = createColympusQuestController({
    manifest,
    initialCompleted: persisted.questProgress.completed,
    onProgressChange: (questProgress, snapshot) => {
      renderXpBadge(xpBadge, snapshot);
      stateStore.scheduleSave({ questProgress });
    },
  });
  questController.setDemoMode(persisted.deskProvider === 'sample');
  renderXpBadge(xpBadge, questController.snapshot());

  const desk = initDesk({
    ipc,
    initialCharacter,
    initialUnlocked: isSlugUnlocked(initialCharacter.slug),
    initialState: {
      provider: persisted.deskProvider,
      customModelsByProvider: persisted.customModelsByProvider,
      consentedProviders: persisted.consentedProviders,
      draftsBySlug: persisted.deskDraftsBySlug,
    },
    onStateChange: (nextDesk) => {
      questController.setDemoMode(nextDesk.provider === 'sample');
      stateStore.scheduleSave({
        deskProvider: nextDesk.provider,
        customModelsByProvider: nextDesk.customModelsByProvider,
        consentedProviders: nextDesk.consentedProviders,
        deskDraftsBySlug: nextDesk.draftsBySlug,
      });
    },
    onLiveTurnComplete: (turn) => {
      questController.recordLiveDeskTurn({
        characterSlug: turn.characterSlug,
        provider: turn.provider,
        model: turn.model,
        isUnlocked: isSlugUnlocked(turn.characterSlug),
        hasLiveIpc: Boolean(ipc),
        reply: turn.reply,
      });
    },
  });

  const draftState = createHandoffDraftState({
    draftsBySlug: persisted.handoffDraftsBySlug,
    recalledDrafts: persisted.recalledDrafts,
  });
  const recalledDrafts: RecalledHandoffDraft[] = draftState.recalledDrafts;
  const handoffDraftsBySlug = draftState.handoffDraftsBySlug;
  const handoffForm = document.getElementById('handoffForm') as HTMLFormElement;
  const handoffSelect = document.getElementById('handoffTargetSelect') as HTMLSelectElement;
  const handoffSummary = document.getElementById('handoffSummaryInput') as HTMLInputElement;

  const persistHandoffs = (): void => {
    const draftsObj: Record<string, { to: string; summary: string }> = {};
    for (const [slug, entry] of handoffDraftsBySlug.entries()) {
      draftsObj[slug] = { to: entry.to, summary: entry.summary };
    }
    stateStore.scheduleSave({
      activeSlug,
      handoffDraftsBySlug: draftsObj,
      recalledDrafts: recalledDrafts.map((d) => ({ ...d })),
    });
  };

  bindHandoffDraftInputs({
    handoffSelect,
    handoffSummary,
    draftState,
    getActiveSlug: () => activeSlug,
    onPersist: persistHandoffs,
  });

  const switchActiveCharacter = (nextSlug: string): void => {
    if (nextSlug === activeSlug) {
      selectActiveCharacter();
      return;
    }
    saveCharacterHandoffDraft(draftState, activeSlug, handoffSelect.value, handoffSummary.value);

    activeSlug = nextSlug;
    handoffSummary.value = '';
    selectActiveCharacter();

    const saved = handoffDraftsBySlug.get(nextSlug);
    if (saved) {
      if (Array.from(handoffSelect.options).some((o) => o.value === saved.to)) {
        handoffSelect.value = saved.to;
      }
      handoffSummary.value = saved.summary;
    }
    persistHandoffs();
  };

  const handleOpenHandoffInDesk = (item: { from: string; to: string; summary: string }): void => {
    switchActiveCharacter(item.to);
    desk.loadPrompt(`[Handoff from ${item.from}] ${item.summary}`);
  };

  const handleRestoreRecalled = (draft: RecalledHandoffDraft): void => {
    switchActiveCharacter(draft.from);

    const restored = restoreRecalledHandoffDraft(
      draftState,
      draft,
      handoffSelect.value,
      handoffSummary.value,
    );

    if (Array.from(handoffSelect.options).some((o) => o.value === restored.to)) {
      handoffSelect.value = restored.to;
    }
    handoffSummary.value = restored.summary;
    saveCharacterHandoffDraft(draftState, activeSlug, handoffSelect.value, handoffSummary.value);
    persistHandoffs();
    renderCurrentHandoffs();
  };

  const handleDismissRecalled = (id: string): void => {
    const idx = recalledDrafts.findIndex((d) => d.id === id);
    if (idx !== -1) recalledDrafts.splice(idx, 1);
    persistHandoffs();
    renderCurrentHandoffs();
  };

  const handleCompleteHandoff = (completed: RosterHandoff): void => {
    questController.recordCompletedHandoff({
      id: completed.id,
      from: completed.from,
      to: completed.to,
      status: completed.status,
      originMode: getHandoffOriginMode(completed),
      currentMode: desk.getMode(),
      fromUnlocked: isSlugUnlocked(completed.from),
      toUnlocked: isSlugUnlocked(completed.to),
      hasLiveIpc: Boolean(ipc),
    });
  };

  const renderCurrentHandoffs = (): void => {
    renderHandoffQueue(
      roster,
      characters,
      activeSlug,
      handleOpenHandoffInDesk,
      recalledDrafts,
      handleRestoreRecalled,
      handleDismissRecalled,
      handleCompleteHandoff,
    );
  };

  const renderRoster = (): void => {
    rosterList.replaceChildren();
    let unlockedCount = 0;
    for (const c of characters) {
      const unlocked = isSlugUnlocked(c.slug);
      if (unlocked) unlockedCount += 1;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'roster-btn';
      btn.setAttribute('aria-current', c.slug === activeSlug ? 'true' : 'false');

      const img = document.createElement('img');
      img.src = c.avatar;
      img.alt = '';
      img.className = 'roster-avatar';
      btn.appendChild(img);

      const meta = document.createElement('div');
      meta.className = 'roster-meta';

      const nameRow = document.createElement('div');
      nameRow.className = 'roster-name';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = c.name;
      nameRow.appendChild(nameSpan);

      const chip = document.createElement('span');
      chip.className = unlocked ? 'status-chip unlocked' : 'status-chip';
      chip.textContent = unlocked ? 'Active' : 'Sample';
      nameRow.appendChild(chip);

      const roleDiv = document.createElement('div');
      roleDiv.className = 'roster-role';
      roleDiv.textContent = c.title;

      meta.appendChild(nameRow);
      meta.appendChild(roleDiv);
      btn.appendChild(meta);

      btn.addEventListener('click', () => {
        switchActiveCharacter(c.slug);
      });
      rosterList.appendChild(btn);
    }
    unlockSummary.textContent = `${unlockedCount}/${characters.length} active`;
  };

  const selectActiveCharacter = (): void => {
    const active = characters.find((c) => c.slug === activeSlug) ?? characters[0];
    const unlocked = isSlugUnlocked(active.slug);
    renderRoster();
    renderHero(heroEl, active, unlocked);
    desk.setCharacter(active);
    desk.setUnlocked(unlocked);
    renderWizardForCharacter(active, manifest.featuredOssClientId);
    renderCurrentHandoffs();
  };

  handoffForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const summary = handoffSummary.value.trim();
    const target = handoffSelect.value;
    const sourceSlug = activeSlug;
    const recallId = `handoff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!summary || !target) return;
    handoffSummary.value = '';
    handoffDraftsBySlug.delete(sourceSlug);
    persistHandoffs();
    const submitMode = desk.getMode();
    const originMode: 'sample' | 'live' =
      Boolean(ipc) && submitMode !== 'sample' && isSlugUnlocked(sourceSlug) && isSlugUnlocked(target)
        ? 'live'
        : 'sample';
    recallQueue.arm({
      id: recallId,
      label: `10s Recall: ${sourceSlug} -> ${target} handoff`,
      originMode,
      onCommit: () => {
        const commitMode = desk.getMode();
        const committedOriginMode: 'sample' | 'live' =
          originMode === 'live' &&
          Boolean(ipc) &&
          commitMode !== 'sample' &&
          isSlugUnlocked(sourceSlug) &&
          isSlugUnlocked(target)
            ? 'live'
            : 'sample';
        roster.enqueueHandoff({
          from: sourceSlug,
          to: target,
          summary,
          payload: {
            originMode: committedOriginMode,
            provider: committedOriginMode === 'live' ? commitMode : 'sample',
          },
        });
        renderCurrentHandoffs();
      },
      onUndo: () => {
        if (!handoffSummary.value.trim() && activeSlug === sourceSlug) {
          handoffSelect.value = target;
          handoffSummary.value = summary;
          saveCharacterHandoffDraft(draftState, sourceSlug, target, summary);
        } else {
          recalledDrafts.unshift({ id: recallId, from: sourceSlug, to: target, summary });
          renderCurrentHandoffs();
        }
        persistHandoffs();
      },
      onChange: syncRecallUi,
    });
    syncRecallUi();
  });

  const storeSlot = document.getElementById('storeAdapterSlot') as HTMLElement;
  if (window.__COLYMPUS_STORE_ADAPTER__ && ipc) {
    storeSlot.hidden = false;
    const storeSnap = await window.__COLYMPUS_STORE_ADAPTER__.mount({
      container: storeSlot,
      ipc,
      getActiveSlug: () => activeSlug,
      onEntitlementsChange: (nextSnap) => {
        entitlements = nextSnap;
        roster.setUnlocked(nextSnap.unlockedSlugs, nextSnap.fullTeam);
        selectActiveCharacter();
      },
    });
    if (storeSnap) {
      entitlements = storeSnap;
      roster.setUnlocked(storeSnap.unlockedSlugs, storeSnap.fullTeam);
    }
  }

  selectActiveCharacter();
  const initialHandoffDraft = handoffDraftsBySlug.get(activeSlug);
  if (initialHandoffDraft) {
    if (Array.from(handoffSelect.options).some((o) => o.value === initialHandoffDraft.to)) {
      handoffSelect.value = initialHandoffDraft.to;
    }
    handoffSummary.value = initialHandoffDraft.summary;
  }
}

void boot();
