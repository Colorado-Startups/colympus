import {
  createCharacterKitIpc,
  createRecallQueue,
  type CharacterKitIpc,
  type EntitlementSnapshot,
  type RosterHandoff,
} from '@colorado-startups/character-kit/app';
import { createCompositionLinkerController } from './composition.ts';
import { createCreativeTerraceController } from './creative-terrace.ts';
import { initDesk } from './desk.ts';
import {
  bindHandoffDraftInputs,
  createHandoffDraftState,
  restoreRecalledHandoffDraft,
  saveCharacterHandoffDraft,
  stageCompositionHandoffDraft,
} from './handoff-state.ts';
import {
  createColympusRoster,
  getHandoffOriginMode,
  isAlwaysUnlockedEntitlement,
  isEntitlementSlugUnlocked,
  renderHandoffQueue,
  seedCompositionHandoffSuggestions,
  type CompositionHandoffSuggestion,
  type RecalledHandoffDraft,
} from './handoffs.ts';
import { hasConfirmedClientForEndpoint } from './ai-client-wiring.ts';
import { createLegallasFourActGameController } from './legallas-four-act-game.ts';
import {
  createLegallasRoomWizardController,
  type LegallasWizardNativeBridge,
  type PqRoomStatusSnapshot,
} from './legallas-room-wizard.ts';
import type { CloudDriveProvider, FolderSyncStatusSnapshot, PreservationLogRun, PreservationLogVerification } from './legallas-folder-sync.ts';
import { createHeroStageController } from './npc-stage.ts';
import { createColympusQuestController, renderXpBadge } from './quests.ts';
import {
  bindWorkspaceConfigControls,
  createColympusStateStore,
  mergeImportedWorkspaceWithLocalConfirmations,
  validatePersistedMcpUrl,
} from './state.ts';
import type { UiRosterManifest } from './types.ts';
import {
  getConfiguredWizardUrls,
  getWizardConfirmations,
  getWizardProbeResult,
  renderWizardForCharacter,
  seedWizardConfirmations,
  seedWizardUrls,
  setWizardNativeActions,
  setWizardProbeResult,
  setWizardUrlChangeHandler,
  setWizardUrlForSlug,
  type AiClientWireResult,
  type HermesWireResult,
} from './wizard.ts';

async function loadManifest(): Promise<UiRosterManifest> {
  const resp = await fetch('./roster/characters.json');
  if (!resp.ok) {
    throw new Error(`Failed loading character roster: HTTP ${resp.status}`);
  }
  return (await resp.json()) as UiRosterManifest;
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
  let deskRef: ReturnType<typeof initDesk> | null = null;
  let legallasGameRef: ReturnType<typeof createLegallasFourActGameController> | null = null;
  let compositionLinkerRef: ReturnType<typeof createCompositionLinkerController> | null = null;
  setWizardNativeActions({
    saveDownload: ipc ? (name, bytes) => ipc.saveDownload(name, bytes) : null,
    wireHermes:
      typeof rawInvoke === 'function' && !window.__COLYMPUS_STORE_ADAPTER__
        ? (slug, mcpUrl) =>
            rawInvoke('wire_hermes_config', { slug, mcpUrl }) as Promise<HermesWireResult>
        : null,
    wireAiClient:
      typeof rawInvoke === 'function' && !window.__COLYMPUS_STORE_ADAPTER__
        ? (clientId, slug, mcpUrl, confirmEndpointChange) =>
            rawInvoke('wire_ai_client_config', {
              clientId,
              slug,
              mcpUrl,
              confirmEndpointChange,
            }) as Promise<AiClientWireResult>
        : null,
    fetchPublicHttps: ipc ? (url, maxBytes) => ipc.fetchPublicHttps(url, maxBytes) : null,
    onProbeResult: (slug, result) => {
      if (slug === 'legallas') {
        legallasGameRef?.setProbeResult(result);
      }
      if (slug === activeSlug) {
        deskRef?.setConnectionStatus(result);
      }
      if (activeSlug === 'webseidon') {
        compositionLinkerRef?.refresh();
      }
    },
    onConfirmationsChange: (confirmations, slug, hasConfirmedCurrent) => {
      if (slug === 'legallas') {
        legallasGameRef?.setAiClientConnected(hasConfirmedCurrent);
      }
      stateStore.scheduleSave({ aiClientConfirmations: { ...confirmations } });
    },
  });

  const stateStore = createColympusStateStore(ipc);
  const persisted = await stateStore.load();
  const initialCharacter =
    characters.find((c) => c.slug === persisted.activeSlug) ?? characters[0];
  activeSlug = initialCharacter.slug;

  const persistedWizardUrls: Record<string, string> = { ...persisted.wizardUrlsBySlug };
  seedWizardUrls(persistedWizardUrls);
  seedWizardConfirmations(persisted.aiClientConfirmations);
  setWizardUrlChangeHandler((slug, validUrl) => {
    if (validUrl) {
      persistedWizardUrls[slug] = validUrl;
    } else {
      delete persistedWizardUrls[slug];
    }
    if (slug === 'legallas') {
      legallasGameRef?.setConfiguredMcpUrl(validUrl);
      legallasGameRef?.setAiClientConnected(
        hasConfirmedClientForEndpoint(getWizardConfirmations(), 'legallas', validUrl),
      );
    }
    if (activeSlug === 'webseidon') {
      compositionLinkerRef?.refresh();
    }
    stateStore.scheduleSave({ wizardUrlsBySlug: { ...persistedWizardUrls } });
  });
  window.addEventListener('pagehide', () => {
    heroStage?.dispose();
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

  const hasStoreAdapter = Boolean(window.__COLYMPUS_STORE_ADAPTER__);
  const isSlugUnlocked = (slug: string): boolean =>
    isEntitlementSlugUnlocked(entitlements, slug, hasStoreAdapter);

  const roster = createColympusRoster(
    characters,
    isAlwaysUnlockedEntitlement(entitlements, hasStoreAdapter),
  );
  if (entitlements) {
    roster.setUnlocked(entitlements.unlockedSlugs, entitlements.mode === 'always_unlocked');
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
  const creativeTerraceEl = document.getElementById('creativeTerracePanel') as HTMLElement | null;
  const legallasGameEl = document.getElementById('legallasGamePanel') as HTMLElement | null;
  const legallasWizardEl = document.getElementById('legallasRoomWizardPanel') as HTMLElement | null;
  const compositionLinkerEl = document.getElementById('compositionLinkerPanel') as HTMLElement | null;
  const unlockSummary = document.getElementById('unlockSummary') as HTMLElement;
  const xpBadge = document.getElementById('xpBadge') as HTMLElement | null;

  let legallasBundlesConfigured = false;
  if (typeof rawInvoke === 'function' && !window.__COLYMPUS_STORE_ADAPTER__) {
    try {
      const bStatus = (await rawInvoke('legallas_bundle_status')) as {
        web?: boolean;
        mcp?: boolean;
        backup?: boolean;
      };
      legallasBundlesConfigured = Boolean(bStatus?.web && bStatus?.mcp);
    } catch {
      legallasBundlesConfigured = false;
    }
  }

  let heroStage: ReturnType<typeof createHeroStageController> | null = null;

  const questController = createColympusQuestController({
    manifest,
    initialCompleted: persisted.questProgress.completed,
    onProgressChange: (questProgress, snapshot, completedCharacterSlug) => {
      renderXpBadge(xpBadge, snapshot);
      const active = characters.find((c) => c.slug === activeSlug) ?? characters[0];
      heroStage?.render(active, isSlugUnlocked(active.slug), snapshot);
      legallasGameRef?.render(active, isSlugUnlocked(active.slug), snapshot);
      if (!completedCharacterSlug || completedCharacterSlug === active.slug) {
        heroStage?.setMovement('dance');
        heroStage?.celebrate();
      }
      stateStore.scheduleSave({ questProgress });
    },
  });
  questController.setDemoMode(persisted.deskProvider === 'sample');
  renderXpBadge(xpBadge, questController.snapshot());

  const legallasGame = createLegallasFourActGameController({
    container: legallasGameEl,
    ipc,
    onLoadPrompt: (prompt) => {
      deskRef?.loadPrompt(prompt);
    },
    onVerifyLiveAct: ({ act, roomUrl, wings }) => {
      questController.recordLiveRoomAct({
        characterSlug: 'legallas',
        act,
        roomUrl,
        wings,
        mode: legallasGame.isLiveRoomBacked() ? 'live' : 'sample',
        isUnlocked: isSlugUnlocked('legallas'),
        hasLiveIpc: Boolean(ipc),
        roomVerified: legallasGame.isLiveRoomBacked(),
      });
    },
    onLiveModeChange: (liveRoomBacked) => {
      const deskMode = deskRef?.getMode() ?? persisted.deskProvider;
      questController.setDemoMode(
        deskMode === 'sample' && !(activeSlug === 'legallas' && liveRoomBacked),
      );
    },
  });
  legallasGameRef = legallasGame;
  legallasGame.setConfiguredMcpUrl(persistedWizardUrls.legallas ?? null);
  legallasGame.setAiClientConnected(
    hasConfirmedClientForEndpoint(
      persisted.aiClientConfirmations,
      'legallas',
      persistedWizardUrls.legallas ?? null,
    ),
  );

  const legallasNativeBridge: LegallasWizardNativeBridge | null =
    typeof rawInvoke === 'function' && !window.__COLYMPUS_STORE_ADAPTER__
      ? {
          configurePqRoom: (params) =>
            rawInvoke('legallas_configure_pq_room', params) as Promise<PqRoomStatusSnapshot>,
          getPqRoomStatus: () =>
            rawInvoke('legallas_pq_room_status') as Promise<PqRoomStatusSnapshot>,
          clearPqRoom: () =>
            rawInvoke('legallas_clear_pq_room') as Promise<{ cleared: boolean }>,
          pickSyncFolder: () =>
            rawInvoke('legallas_sync_pick_folder') as Promise<{
              path: string;
              cloudProvider: CloudDriveProvider;
            } | null>,
          configureSync: (params) =>
            rawInvoke('legallas_sync_configure', params) as Promise<FolderSyncStatusSnapshot>,
          setSyncToken: (params) =>
            rawInvoke('legallas_sync_set_token', params) as Promise<{
              saved: boolean;
              roomKey: string;
              tokenFingerprintPrefix: string;
            }>,
          hasSyncToken: (roomKey) =>
            rawInvoke('legallas_sync_has_token', { roomKey }) as Promise<boolean>,
          deleteSyncToken: (roomKey) =>
            rawInvoke('legallas_sync_delete_token', { roomKey }) as Promise<{ deleted: boolean }>,
          migrateSyncToken: (params) =>
            rawInvoke('legallas_sync_migrate_token', params) as Promise<{ migrated: boolean }>,
          getSyncStatus: () =>
            rawInvoke('legallas_sync_status') as Promise<FolderSyncStatusSnapshot>,
          runSync: (dryRun) =>
            rawInvoke('legallas_sync_run', { dryRun }) as Promise<{
              logPath: string;
              run: PreservationLogRun;
            }>,
          listSyncLogs: (limit) =>
            rawInvoke('legallas_sync_list_logs', { limit }) as Promise<{
              logs: PreservationLogVerification[];
            }>,
        }
      : null;

  const legallasRoomWizard = createLegallasRoomWizardController({
    container: legallasWizardEl,
    ipc,
    nativeBridge: legallasNativeBridge,
    bundlesConfigured: legallasBundlesConfigured,
    nativeOAuthEnabled: !hasStoreAdapter,
    onMcpUrlReady: (mcpUrl) => {
      const valid = validatePersistedMcpUrl(mcpUrl);
      if (!valid) return;
      persistedWizardUrls.legallas = valid;
      seedWizardUrls(persistedWizardUrls);
      legallasGame.setConfiguredMcpUrl(valid);
      stateStore.scheduleSave({ wizardUrlsBySlug: { ...persistedWizardUrls } });
      if (activeSlug === 'legallas') {
        const legallas = characters.find((c) => c.slug === 'legallas');
        if (legallas) {
          renderWizardForCharacter(legallas, manifest.featuredOssClientId);
        }
      }
    },
    onStateChange: (wizardState) => {
      legallasGame.setWizardState(wizardState);
    },
  });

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
      questController.setDemoMode(
        nextDesk.provider === 'sample' && !(activeSlug === 'legallas' && legallasGame.isLiveRoomBacked()),
      );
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
    onSecretsCleared: () => {
      legallasRoomWizard.refreshKeychainStatus();
    },
  });
  deskRef = desk;

  const draftState = createHandoffDraftState({
    draftsBySlug: persisted.handoffDraftsBySlug,
    recalledDrafts: persisted.recalledDrafts,
  });
  const recalledDrafts: RecalledHandoffDraft[] = draftState.recalledDrafts;
  const handoffDraftsBySlug = draftState.handoffDraftsBySlug;
  let compositionSuggestions: CompositionHandoffSuggestion[] = [];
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

  const handleAcceptCompositionSuggestion = (suggestion: CompositionHandoffSuggestion): void => {
    switchActiveCharacter(suggestion.from);
    const staged = stageCompositionHandoffDraft(
      draftState,
      suggestion,
      handoffSelect.value,
      handoffSummary.value,
    );
    if (Array.from(handoffSelect.options).some((o) => o.value === staged.to)) {
      handoffSelect.value = staged.to;
    }
    handoffSummary.value = staged.summary;
    saveCharacterHandoffDraft(draftState, activeSlug, handoffSelect.value, handoffSummary.value);
    compositionSuggestions = compositionSuggestions.filter((item) => item.id !== suggestion.id);
    persistHandoffs();
    renderCurrentHandoffs();
    handoffSummary.focus();
  };

  const handleDismissCompositionSuggestion = (id: string): void => {
    compositionSuggestions = compositionSuggestions.filter((item) => item.id !== id);
    renderCurrentHandoffs();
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
      compositionSuggestions,
      handleAcceptCompositionSuggestion,
      handleDismissCompositionSuggestion,
    );
  };

  heroStage = createHeroStageController(heroEl, {
    onLoadQuest: (prompt) => {
      desk.loadPrompt(prompt);
    },
  });

  const renderRoster = (): void => {
    rosterList.replaceChildren();
    let unlockedCount = 0;
    for (const c of characters) {
      const unlocked = isSlugUnlocked(c.slug);
      if (unlocked) unlockedCount += 1;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'roster-btn';
      btn.dataset.slug = c.slug;
      btn.dataset.unlockState = unlocked ? 'unlocked' : 'locked';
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

  rosterList.addEventListener('keydown', (ev) => {
    const buttons = Array.from(rosterList.querySelectorAll<HTMLButtonElement>('.roster-btn'));
    if (buttons.length === 0) return;
    const currentIdx = buttons.findIndex((b) => b === document.activeElement);
    let nextIdx = -1;
    if (ev.key === 'ArrowDown') {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % buttons.length;
    } else if (ev.key === 'ArrowUp') {
      nextIdx = currentIdx <= 0 ? buttons.length - 1 : currentIdx - 1;
    } else if (ev.key === 'Home') {
      nextIdx = 0;
    } else if (ev.key === 'End') {
      nextIdx = buttons.length - 1;
    }
    if (nextIdx === -1) return;
    ev.preventDefault();
    const targetBtn = buttons[nextIdx];
    const targetSlug = targetBtn.dataset.slug;
    if (targetSlug) {
      switchActiveCharacter(targetSlug);
      const refreshed = rosterList.querySelector<HTMLButtonElement>(`.roster-btn[data-slug="${targetSlug}"]`);
      refreshed?.focus();
    }
  });

  const creativeTerrace = createCreativeTerraceController({
    container: creativeTerraceEl,
    ipc,
    nativeOAuthEnabled: !hasStoreAdapter,
  });

  const compositionLinker = createCompositionLinkerController({
    container: compositionLinkerEl,
    characters,
    ipc,
    getConfiguredUrls: () => ({ ...persistedWizardUrls, ...getConfiguredWizardUrls() }),
    getProbeResult: getWizardProbeResult,
    onUrlUpdate: (slug, validUrl, rawUrl) => {
      if (validUrl) {
        persistedWizardUrls[slug] = validUrl;
        setWizardUrlForSlug(slug, validUrl);
        stateStore.scheduleSave({ wizardUrlsBySlug: { ...persistedWizardUrls } });
      } else if (!rawUrl.trim()) {
        delete persistedWizardUrls[slug];
        setWizardUrlForSlug(slug, '');
        stateStore.scheduleSave({ wizardUrlsBySlug: { ...persistedWizardUrls } });
      }
    },
    onProbeUpdate: (slug, result) => {
      if (slug === 'webseidon') return;
      setWizardProbeResult(slug, result);
      if (slug === activeSlug) {
        desk.setConnectionStatus(result);
      }
    },
    onSeedHandoffs: (suggestions) => {
      compositionSuggestions = seedCompositionHandoffSuggestions(
        compositionSuggestions,
        suggestions,
      );
      renderCurrentHandoffs();
    },
  });
  compositionLinkerRef = compositionLinker;

  const selectActiveCharacter = (): void => {
    const active = characters.find((c) => c.slug === activeSlug) ?? characters[0];
    const unlocked = isSlugUnlocked(active.slug);
    renderRoster();
    heroStage?.render(active, unlocked, questController.snapshot());
    creativeTerrace.render(active);
    legallasGame.render(active, unlocked, questController.snapshot());
    questController.setDemoMode(
      desk.getMode() === 'sample' && !(active.slug === 'legallas' && legallasGame.isLiveRoomBacked()),
    );
    legallasRoomWizard.render(active);
    compositionLinker.render(active);
    desk.setCharacter(active);
    desk.setUnlocked(unlocked);
    desk.setConnectionStatus(getWizardProbeResult(active.slug));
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
        roster.setUnlocked(nextSnap.unlockedSlugs, nextSnap.mode === 'always_unlocked');
        selectActiveCharacter();
      },
    });
    if (storeSnap) {
      entitlements = storeSnap;
      roster.setUnlocked(storeSnap.unlockedSlugs, storeSnap.mode === 'always_unlocked');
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

  bindWorkspaceConfigControls({
    exportBtn: document.getElementById('exportConfigBtn') as HTMLButtonElement | null,
    importBtn: document.getElementById('importConfigBtn') as HTMLButtonElement | null,
    importInput: document.getElementById('importConfigInput') as HTMLInputElement | null,
    statusEl: document.getElementById('workspaceConfigStatus') as HTMLElement | null,
    saveDownload: ipc ? (name, bytes) => ipc.saveDownload(name, bytes) : null,
    getExportState: () => {
      const draftsObj: Record<string, { to: string; summary: string }> = {};
      for (const [slug, entry] of handoffDraftsBySlug.entries()) {
        draftsObj[slug] = { to: entry.to, summary: entry.summary };
      }
      return {
        ...stateStore.getSnapshot(),
        activeSlug,
        wizardUrlsBySlug: { ...persistedWizardUrls },
        aiClientConfirmations: { ...getWizardConfirmations() },
        questProgress: questController.toPersisted(),
        handoffDraftsBySlug: draftsObj,
        recalledDrafts: recalledDrafts.map((d) => ({ ...d })),
      };
    },
    onApplyImportedState: async (imported) => {
      const nextActiveSlug = (characters.find((c) => c.slug === imported.activeSlug) ?? characters[0]).slug;
      const verifiedQuestProgress = questController.filterCompleted(imported.questProgress.completed);
      const merged = mergeImportedWorkspaceWithLocalConfirmations({
        imported,
        resolvedActiveSlug: nextActiveSlug,
        localConfirmations: getWizardConfirmations(),
        validSlugs: characters.map((c) => c.slug),
        verifiedQuestProgress,
      });

      for (const key of Object.keys(persistedWizardUrls)) {
        delete persistedWizardUrls[key];
      }
      for (const [slug, url] of Object.entries(merged.state.wizardUrlsBySlug)) {
        persistedWizardUrls[slug] = url;
      }
      seedWizardUrls(persistedWizardUrls);
      legallasGame.setProbeResult(null);
      seedWizardConfirmations(merged.localConfirmations);
      legallasGame.setConfiguredMcpUrl(persistedWizardUrls.legallas ?? null);
      legallasGame.setAiClientConnected(
        hasConfirmedClientForEndpoint(
          merged.localConfirmations,
          'legallas',
          persistedWizardUrls.legallas ?? null,
        ),
      );
      desk.applyPersistedState({
        provider: merged.state.deskProvider,
        customModelsByProvider: merged.state.customModelsByProvider,
        consentedProviders: [],
        draftsBySlug: merged.state.deskDraftsBySlug,
      });
      const nextQuestSnap = questController.replaceCompleted(merged.state.questProgress.completed);
      renderXpBadge(xpBadge, nextQuestSnap);
      handoffDraftsBySlug.clear();
      for (const [slug, entry] of Object.entries(merged.state.handoffDraftsBySlug)) {
        handoffDraftsBySlug.set(slug, { to: entry.to, summary: entry.summary });
      }
      recalledDrafts.splice(
        0,
        recalledDrafts.length,
        ...merged.state.recalledDrafts.map((d) => ({ ...d })),
      );
      activeSlug = nextActiveSlug;
      selectActiveCharacter();
      const restoredHandoffDraft = handoffDraftsBySlug.get(activeSlug);
      if (restoredHandoffDraft) {
        if (Array.from(handoffSelect.options).some((o) => o.value === restoredHandoffDraft.to)) {
          handoffSelect.value = restoredHandoffDraft.to;
        }
        handoffSummary.value = restoredHandoffDraft.summary;
      } else {
        handoffSummary.value = '';
      }
      stateStore.scheduleSave(merged.state);
      await stateStore.flush();
      return { appliedQuestCount: nextQuestSnap.completedCount };
    },
  });
}

void boot();
