import {
  createCharacterKitIpc,
  createRecallQueue,
  type CharacterKitIpc,
  type EntitlementSnapshot,
} from '@colorado-startups/character-kit/app';
import { initDesk } from './desk.ts';
import {
  createColympusRoster,
  renderHandoffQueue,
  type RecalledHandoffDraft,
} from './handoffs.ts';
import type { UiCharacter, UiRosterManifest } from './types.ts';
import { renderWizardForCharacter } from './wizard.ts';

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
  const themeToggle = document.getElementById('themeToggle') as HTMLButtonElement;

  const desk = initDesk({
    ipc,
    initialCharacter: characters[0],
    initialUnlocked: isSlugUnlocked(characters[0].slug),
  });

  const recalledDrafts: RecalledHandoffDraft[] = [];
  const handoffDraftsBySlug = new Map<string, { to: string; summary: string }>();
  const handoffForm = document.getElementById('handoffForm') as HTMLFormElement;
  const handoffSelect = document.getElementById('handoffTargetSelect') as HTMLSelectElement;
  const handoffSummary = document.getElementById('handoffSummaryInput') as HTMLInputElement;

  const switchActiveCharacter = (nextSlug: string): void => {
    if (nextSlug === activeSlug) {
      selectActiveCharacter();
      return;
    }
    const unsentSummary = handoffSummary.value;
    if (unsentSummary.trim() && handoffSelect.value) {
      handoffDraftsBySlug.set(activeSlug, { to: handoffSelect.value, summary: unsentSummary });
    } else {
      handoffDraftsBySlug.delete(activeSlug);
    }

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
  };

  const handleOpenHandoffInDesk = (item: { from: string; to: string; summary: string }): void => {
    switchActiveCharacter(item.to);
    desk.loadPrompt(`[Handoff from ${item.from}] ${item.summary}`);
  };

  const handleRestoreRecalled = (draft: RecalledHandoffDraft): void => {
    const idx = recalledDrafts.findIndex((d) => d.id === draft.id);
    if (idx !== -1) recalledDrafts.splice(idx, 1);

    const occupiedSummary = handoffSummary.value.trim();
    const occupiedTarget = handoffSelect.value;
    if (occupiedSummary && occupiedTarget && activeSlug !== occupiedTarget) {
      recalledDrafts.unshift({
        id: `handoff-draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        from: activeSlug,
        to: occupiedTarget,
        summary: occupiedSummary,
      });
      handoffSummary.value = '';
      handoffDraftsBySlug.delete(activeSlug);
    }

    switchActiveCharacter(draft.from);
    if (Array.from(handoffSelect.options).some((o) => o.value === draft.to)) {
      handoffSelect.value = draft.to;
    }
    handoffSummary.value = draft.summary;
    handoffDraftsBySlug.delete(draft.from);
  };

  const handleDismissRecalled = (id: string): void => {
    const idx = recalledDrafts.findIndex((d) => d.id === id);
    if (idx !== -1) recalledDrafts.splice(idx, 1);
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
    recallQueue.arm({
      id: recallId,
      label: `10s Recall: ${sourceSlug} -> ${target} handoff`,
      originMode: 'sample',
      onCommit: () => {
        roster.enqueueHandoff({ from: sourceSlug, to: target, summary });
        renderCurrentHandoffs();
      },
      onUndo: () => {
        if (!handoffSummary.value.trim() && activeSlug === sourceSlug) {
          handoffSelect.value = target;
          handoffSummary.value = summary;
        } else {
          recalledDrafts.unshift({ id: recallId, from: sourceSlug, to: target, summary });
          renderCurrentHandoffs();
        }
      },
      onChange: syncRecallUi,
    });
    syncRecallUi();
  });

  themeToggle.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    themeToggle.textContent = next === 'dark' ? 'Light Mode' : 'Dark Mode';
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
}

void boot();
