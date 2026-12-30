// SPDX-License-Identifier: Apache-2.0
// Interactive Legallas 4-Act Character Game panel on the Legallas desk in Colympus.
// Synced with Legallas Chambers Atelier (/adventure/) 6-wing progression arc.
// Strict CSP: pure DOM APIs only (zero innerHTML, zero inline scripts, zero inline styles).
// Preserves Sample Mode (0 XP) and verbatim non-lawyer disclosures across every Act.

import type { CharacterKitIpc } from '@colorado-startups/character-kit/app';
import {
  ENTITY_FORMS,
  FUNDRAISING_TRACK_LABELS,
  NO_INVESTOR_MATCHING_NOTICE,
  PRODUCT_NOTICES,
  SAMPLE_FIXTURE_COMPANY,
  SAMPLE_MANIFEST_SHA256,
  buildActDeskPrompt,
  computeLegallasCampaignProgress,
  createBlankLiveLegallasGameState,
  createSampleLegallasGameState,
  hasRequiredEndpointsForAct,
  mergeLiveRoomSnapshot,
  type EntityForm,
  type FundraisingTrack,
  type LegallasGameState,
  type LiveAtelierApiSnapshot,
} from './legallas-game-model.ts';
import type { LegallasWizardStateSnapshot } from './legallas-room-wizard.ts';
import type { EndpointProbeResult } from './probe.ts';
import { isSafeLiveRoomOrigin, type QuestProgressSnapshot } from './quests.ts';
import type { AtelierWingId, LegallasActId, UiCharacter } from './types.ts';

export type LegallasGameMode = 'sample' | 'live';

export interface LegallasGameUiSnapshot {
  readonly mode: LegallasGameMode;
  readonly liveAvailable: boolean;
  readonly liveRoomBacked: boolean;
  readonly state: LegallasGameState;
  readonly syncStatus: string;
}

export interface LegallasFourActGameController {
  render(character: UiCharacter, unlocked: boolean, questSnapshot: QuestProgressSnapshot): void;
  setWizardState(wizardState: LegallasWizardStateSnapshot | null): void;
  setConfiguredMcpUrl(url: string | null): void;
  setProbeResult(result: EndpointProbeResult | null): void;
  setAiClientConnected(connected: boolean): void;
  isLiveRoomBacked(): boolean;
  getState(): LegallasGameUiSnapshot;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makePill(label: string, variant?: 'ok' | 'warn' | 'danger' | 'info'): HTMLSpanElement {
  const pill = makeEl('span', 'badge lg-game-pill', label);
  if (variant) pill.dataset.variant = variant;
  return pill;
}

function stampVariant(stamp: string): 'ok' | 'warn' | 'danger' | 'info' {
  if (stamp === 'SEALED' || stamp === 'ARMORED') return 'ok';
  if (stamp === 'EXPOSED' || stamp === 'VULNERABLE') return 'danger';
  return 'warn';
}

function copyText(text: string, button: HTMLButtonElement, defaultLabel: string): void {
  void (async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => {
      button.textContent = defaultLabel;
    }, 1500);
  })();
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

export function createLegallasFourActGameController(opts: {
  container: HTMLElement | null;
  ipc: CharacterKitIpc | null;
  onLoadPrompt?: (prompt: string) => void;
  onVerifyLiveAct?: (payload: {
    act: LegallasActId;
    roomUrl: string;
    wings: readonly AtelierWingId[];
  }) => void;
  onLiveModeChange?: (isLiveRoomBacked: boolean) => void;
}): LegallasFourActGameController {
  const { container, ipc, onLoadPrompt, onVerifyLiveAct, onLiveModeChange } = opts;

  let activeCharacter: UiCharacter | null = null;
  let legallasUnlocked = false;
  let questSnapshot: QuestProgressSnapshot = {
    endowedXp: 850,
    earnedXp: 0,
    totalXp: 850,
    level: 2,
    xpPerLevel: 500,
    completedCount: 0,
    totalQuests: 32,
    completed: {},
  };

  let mode: LegallasGameMode = 'sample';
  let sampleState: LegallasGameState = createSampleLegallasGameState();
  let liveState: LegallasGameState = createBlankLiveLegallasGameState();
  let lastWizardState: LegallasWizardStateSnapshot | null = null;
  let configuredMcpUrl: string | null = null;
  let lastProbeResult: EndpointProbeResult | null = null;
  let aiClientVerified = false;
  let syncing = false;
  let syncStatusKind: 'info' | 'ok' | 'warn' | 'danger' = 'info';
  let syncStatusMessage =
    'Sample Mode preview active (0 XP awarded). Play all 4 Acts offline using the fictional Doe v. Harbor Labs fixture, or connect a live Legallas room to sync Chambers Atelier (/adventure/).';

  const activeState = (): LegallasGameState => (isLiveRoomBacked() ? liveState : sampleState);
  const updateSampleState = (updater: (prev: LegallasGameState) => LegallasGameState): void => {
    if (isLiveRoomBacked()) return;
    sampleState = updater(sampleState);
  };

  const isLiveAvailable = (): boolean => {
    if (!ipc || !legallasUnlocked) return false;
    const webUrl =
      lastWizardState?.deployedResult?.web?.workerUrl ??
      lastWizardState?.deployedResult?.web?.workersDevUrl ??
      null;
    return Boolean(webUrl && isSafeLiveRoomOrigin(webUrl));
  };

  const isLiveRoomBacked = (): boolean =>
    mode === 'live' && isLiveAvailable() && Boolean(liveState.roomOrigin && isSafeLiveRoomOrigin(liveState.roomOrigin));

  const getState = (): LegallasGameUiSnapshot => ({
    mode,
    liveAvailable: isLiveAvailable(),
    liveRoomBacked: isLiveRoomBacked(),
    state: activeState(),
    syncStatus: syncStatusMessage,
  });

  const setStatus = (kind: 'info' | 'ok' | 'warn' | 'danger', message: string): void => {
    syncStatusKind = kind;
    syncStatusMessage = message;
  };

  const syncFromKnownSources = (): void => {
    liveState = mergeLiveRoomSnapshot(liveState, {
      wizardState: lastWizardState,
      probeResult: lastProbeResult,
      configuredMcpUrl,
      aiClientVerified,
    });
  };

  const runLiveAtelierSync = async (): Promise<void> => {
    if (!ipc) {
      setStatus('warn', 'Desktop app IPC is required to sync live Chambers Atelier (/adventure/) APIs.');
      renderPanel();
      return;
    }
    const targetOrigin = liveState.roomOrigin;
    if (!targetOrigin || !isSafeLiveRoomOrigin(targetOrigin)) {
      setStatus('warn', 'Deploy or verify a public HTTPS Legallas room first before syncing /adventure/.');
      renderPanel();
      return;
    }
    if (!lastWizardState?.pqSessionAuthenticated) {
      setStatus('warn', 'Sign in with PQ Auth in the Data Room Setup Wizard below before syncing private /adventure/ endpoints.');
      renderPanel();
      return;
    }

    syncing = true;
    setStatus('info', `Syncing live Chambers Atelier state from ${targetOrigin}/adventure/ ...`);
    renderPanel();

    const fetchApi = async (path: string): Promise<Record<string, unknown> | null> => {
      try {
        const res = await ipc.pqAuthFetchAuthenticated({
          url: `${targetOrigin}${path}`,
          method: 'GET',
        });
        if (res.status < 200 || res.status >= 300) return null;
        return parseJsonObject(res.body);
      } catch {
        return null;
      }
    };

    try {
      const [startupProfile, starterFolders, hold, rooms, litigation, invites] = await Promise.all([
        fetchApi('/api/startup-profile'),
        fetchApi('/api/starter-folders'),
        fetchApi('/api/hold'),
        fetchApi('/api/rooms'),
        fetchApi('/api/litigation/status'),
        fetchApi('/api/invites'),
      ]);

      const fetchedCount = [startupProfile, starterFolders, hold, rooms, litigation, invites].filter(Boolean).length;
      if (fetchedCount === 0) {
        setStatus('warn', `No authenticated room responses returned from ${targetOrigin}. Confirm your PQ session is active.`);
        return;
      }

      const atelierApi: LiveAtelierApiSnapshot = {
        startupProfile: startupProfile as LiveAtelierApiSnapshot['startupProfile'],
        starterFolders: starterFolders as LiveAtelierApiSnapshot['starterFolders'],
        hold: hold as LiveAtelierApiSnapshot['hold'],
        rooms: rooms as LiveAtelierApiSnapshot['rooms'],
        litigation: litigation as LiveAtelierApiSnapshot['litigation'],
        invites: invites as LiveAtelierApiSnapshot['invites'],
      };
      liveState = mergeLiveRoomSnapshot(liveState, {
        wizardState: lastWizardState,
        probeResult: lastProbeResult,
        configuredMcpUrl,
        aiClientVerified,
        atelierApi,
        syncedAt: new Date().toISOString(),
      });
      mode = 'live';
      onLiveModeChange?.(isLiveRoomBacked());
      setStatus(
        'ok',
        `Synced ${fetchedCount}/6 live Chambers Atelier endpoints from ${targetOrigin}/adventure/.`,
      );
    } finally {
      syncing = false;
      renderPanel();
    }
  };

  const buildActAView = (cur: LegallasGameState): HTMLElement => {
    const wrap = makeEl('div', 'lg-game-act-body');
    const items: Array<{ key: keyof LegallasGameState['actA']; title: string; detail: string }> = [
      {
        key: 'healthVerified',
        title: '1. Cloudflare /health Verified',
        detail: 'Confirm web and MCP Workers respond cleanly within $0 Free Tier limits.',
      },
      {
        key: 'pqStrongFactorEnrolled',
        title: '2. PQ Passkey or ML-KEM-768 TOTP Enrolled',
        detail: 'Enroll a strong factor before enabling REQUIRE_MFA=1.',
      },
      {
        key: 'aiClientConnected',
        title: '3. AI Client Connected',
        detail: 'Connect Hermes or another non-PRC AI host to your live /mcp endpoint.',
      },
      {
        key: 'guestInviteCreated',
        title: '4. First Role-Scoped Guest Invite',
        detail: 'Issue one scoped deal (investor) or matter (counsel) invite via /api/invites.',
      },
    ];

    const grid = makeEl('div', 'lg-game-step-grid');
    for (const item of items) {
      const done = cur.actA[item.key];
      const card = makeEl('div', 'lg-game-step-card');
      card.dataset.done = String(done);
      const head = makeEl('div', 'lg-game-step-head');
      const label = makeEl('label', 'checkbox-label');
      const cb = makeEl('input');
      cb.type = 'checkbox';
      cb.id = `lgActACheck-${item.key}`;
      cb.name = item.key;
      cb.checked = done;
      cb.dataset.actACheck = item.key;
      cb.disabled = isLiveRoomBacked();
      cb.addEventListener('change', () => {
        updateSampleState((prev) => ({
          ...prev,
          actA: { ...prev.actA, [item.key]: cb.checked },
        }));
        renderPanel();
      });
      label.append(cb, makeEl('strong', undefined, item.title));
      head.append(label, makePill(done ? 'Done' : 'Open', done ? 'ok' : 'warn'));
      card.append(head, makeEl('p', 'lw-muted', item.detail));
      grid.appendChild(card);
    }
    wrap.appendChild(grid);

    const linkBar = makeEl('div', 'lg-game-link-bar');
    if (liveState.atelierUrl) {
      const urlSpan = makeEl('code', 'lg-game-mono', liveState.atelierUrl);
      const copyBtn = makeEl('button', 'btn btn-secondary btn-copy', 'Copy /adventure/ URL');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => copyText(liveState.atelierUrl!, copyBtn, 'Copy /adventure/ URL'));
      linkBar.append(
        makeEl('strong', undefined, 'Synced Chambers Atelier:'),
        urlSpan,
        copyBtn,
      );
    } else {
      linkBar.append(
        makeEl('strong', undefined, 'Chambers Atelier Route:'),
        makeEl('code', 'lg-game-mono', '/adventure/'),
        makeEl('span', 'lw-muted', 'Deploy or probe a live room in the Setup Wizard below to link your live HTTPS URL.'),
      );
    }
    wrap.appendChild(linkBar);
    return wrap;
  };

  const buildActBView = (cur: LegallasGameState, progress: ReturnType<typeof computeLegallasCampaignProgress>): HTMLElement => {
    const wrap = makeEl('div', 'lg-game-act-body');
    const evalB = progress.actB;
    const locked = isLiveRoomBacked();

    const topGrid = makeEl('div', 'lg-game-grid-2');

    // Entity comparison selector + 83(b) tracker
    const entityCard = makeEl('div', 'lw-subcard');
    entityCard.appendChild(makeEl('strong', undefined, 'Entity Matrix (CO vs DE)'));
    const entitySelect = makeEl('select', 'select');
    entitySelect.id = 'lgActBEntitySelect';
    entitySelect.name = 'entityForm';
    entitySelect.disabled = locked;
    entitySelect.setAttribute('aria-label', 'Entity type');
    for (const form of ENTITY_FORMS) {
      const opt = makeEl('option', undefined, form.name);
      opt.value = form.id;
      opt.selected = form.id === cur.actB.entityForm;
      entitySelect.appendChild(opt);
    }
    entitySelect.addEventListener('change', () => {
      const nextForm = entitySelect.value as EntityForm;
      updateSampleState((prev) => ({
        ...prev,
        actB: { ...prev.actB, entityForm: nextForm },
      }));
      renderPanel();
    });
    entityCard.appendChild(entitySelect);

    const matrixTable = makeEl('table', 'lw-table');
    const thead = makeEl('thead');
    const hr = makeEl('tr');
    hr.append(makeEl('th', undefined, 'Factor'), makeEl('th', undefined, evalB.entityLabel));
    thead.appendChild(hr);
    const tbody = makeEl('tbody');
    for (const row of evalB.matrixRows.slice(0, 6)) {
      const tr = makeEl('tr');
      const citeNote = row.cites.length > 0 ? ` (${row.cites.slice(0, 2).join('; ')})` : '';
      tr.append(makeEl('td', undefined, row.factor), makeEl('td', undefined, `${row.text}${citeNote}`));
      tbody.appendChild(tr);
    }
    matrixTable.append(thead, tbody);
    entityCard.appendChild(matrixTable);

    // 83(b) deadline calculator card
    const card83b = makeEl('div', 'lw-subcard');
    card83b.appendChild(makeEl('strong', undefined, '30-Day IRC Section 83(b) Tracker'));
    const dateLabel = makeEl('label', 'lw-field');
    dateLabel.appendChild(makeEl('span', undefined, 'Equity Grant / Purchase Date'));
    const dateInput = makeEl('input', 'input');
    dateInput.type = 'date';
    dateInput.id = 'lgActB83bDateInput';
    dateInput.name = 'equityGrantDate';
    dateInput.disabled = locked;
    dateInput.value = cur.actB.equityGrantDate;
    dateInput.addEventListener('change', () => {
      updateSampleState((prev) => ({
        ...prev,
        actB: { ...prev.actB, equityGrantDate: dateInput.value },
      }));
      renderPanel();
    });
    dateLabel.appendChild(dateInput);
    card83b.appendChild(dateLabel);

    const filedLabel = makeEl('label', 'checkbox-label');
    const filedCheck = makeEl('input');
    filedCheck.type = 'checkbox';
    filedCheck.id = 'lgActB83bFiledCheck';
    filedCheck.name = 'section83bFiled';
    filedCheck.disabled = locked;
    filedCheck.checked = cur.actB.section83bFiled;
    filedCheck.addEventListener('change', () => {
      updateSampleState((prev) => ({
        ...prev,
        actB: { ...prev.actB, section83bFiled: filedCheck.checked },
      }));
      renderPanel();
    });
    filedLabel.append(filedCheck, makeEl('span', undefined, 'Section 83(b) election mailed & logged (manual IRS mail only)'));
    card83b.appendChild(filedLabel);

    if (evalB.section83b) {
      const dueBox = makeEl('div', 'lg-game-callout');
      const shiftNote = evalB.section83b.shifted
        ? ` (shifted +${evalB.section83b.shiftDays}d from ${evalB.section83b.rawDay30} under 26 U.S.C. 7503)`
        : '';
      dueBox.append(
        makeEl('strong', undefined, `Postmark Deadline: ${evalB.section83b.dueDate}${shiftNote}`),
        makeEl('p', 'lw-muted', evalB.section83b.statutoryBasis),
      );
      card83b.appendChild(dueBox);
    } else {
      card83b.appendChild(makeEl('p', 'lw-muted', 'Enter an equity grant date to compute the 30-day postmark deadline.'));
    }

    card83b.append(
      makeEl('p', 'lg-game-notice', evalB.taxLawDisclosure),
      makeEl('p', 'lg-game-notice', evalB.deadlineWarning),
    );

    topGrid.append(entityCard, card83b);
    wrap.appendChild(topGrid);

    // CC0 Founder Docs checklist
    const docsCard = makeEl('div', 'lw-subcard');
    docsCard.append(
      makeEl('strong', undefined, `CC0 Founder Docs (${evalB.requiredDocs.length} templates for ${evalB.entityLabel})`),
      makeEl('p', 'lw-muted', 'Source: @colorado-startups/startup-legal-templates (CC0-1.0 original drafts; have your own lawyer review).'),
    );
    const docsList = makeEl('div', 'lg-game-doc-grid');
    const selectedSet = new Set(cur.actB.selectedDocIds);
    for (const doc of evalB.requiredDocs) {
      const lbl = makeEl('label', 'checkbox-label lg-game-doc-item');
      const cb = makeEl('input');
      cb.type = 'checkbox';
      cb.id = `lgActBDoc-${doc.id.replace(/[^a-z0-9]+/gi, '-')}`;
      cb.name = doc.id;
      cb.disabled = locked;
      cb.checked = selectedSet.has(doc.id);
      cb.addEventListener('change', () => {
        updateSampleState((prev) => {
          const next = new Set(prev.actB.selectedDocIds);
          if (cb.checked) next.add(doc.id);
          else next.delete(doc.id);
          return { ...prev, actB: { ...prev.actB, selectedDocIds: Array.from(next) } };
        });
        renderPanel();
      });
      lbl.append(cb, makeEl('span', undefined, `${doc.title} (${doc.filePath})`));
      docsList.appendChild(lbl);
    }
    docsCard.appendChild(docsList);
    wrap.appendChild(docsCard);
    return wrap;
  };

  const buildActCView = (cur: LegallasGameState, progress: ReturnType<typeof computeLegallasCampaignProgress>): HTMLElement => {
    const wrap = makeEl('div', 'lg-game-act-body');
    const evalC = progress.actC;
    const vd = evalC.ventureDebt;
    const locked = isLiveRoomBacked();

    // Track selector + Form D clock
    const topGrid = makeEl('div', 'lg-game-grid-2');
    const trackCard = makeEl('div', 'lw-subcard');
    trackCard.appendChild(makeEl('strong', undefined, 'Fundraising Track & 15-Day Form D Clock'));
    const trackSel = makeEl('select', 'select');
    trackSel.id = 'lgActCTrackSelect';
    trackSel.name = 'fundraisingTrack';
    trackSel.disabled = locked;
    trackSel.setAttribute('aria-label', 'Fundraising track');
    for (const trackKey of ['angel', 'seed-vc', 'venture-debt'] as FundraisingTrack[]) {
      const opt = makeEl('option', undefined, FUNDRAISING_TRACK_LABELS[trackKey]);
      opt.value = trackKey;
      opt.selected = trackKey === cur.actC.track;
      trackSel.appendChild(opt);
    }
    trackSel.addEventListener('change', () => {
      updateSampleState((prev) => ({
        ...prev,
        actC: { ...prev.actC, track: trackSel.value as FundraisingTrack },
      }));
      renderPanel();
    });
    trackCard.appendChild(trackSel);

    const saleLabel = makeEl('label', 'lw-field');
    saleLabel.appendChild(makeEl('span', undefined, 'First Irrevocable Sale Date (Form D trigger)'));
    const saleInput = makeEl('input', 'input');
    saleInput.type = 'date';
    saleInput.id = 'lgActCFirstSaleDate';
    saleInput.name = 'firstSaleDate';
    saleInput.disabled = locked;
    saleInput.value = cur.actC.firstSaleDate;
    saleInput.addEventListener('change', () => {
      updateSampleState((prev) => ({
        ...prev,
        actC: { ...prev.actC, firstSaleDate: saleInput.value },
      }));
      renderPanel();
    });
    saleLabel.appendChild(saleInput);
    trackCard.appendChild(saleLabel);

    const formDRow = makeEl('div', 'lg-game-inline-row');
    formDRow.append(
      makePill(`Form D: ${evalC.formDStatus}`, stampVariant(evalC.formDStatus)),
      makeEl(
        'span',
        'lw-muted',
        evalC.formDDueDate ? `Due ${evalC.formDDueDate} (15 calendar days)` : 'Enter first sale date to calculate.',
      ),
    );
    trackCard.appendChild(formDRow);
    trackCard.appendChild(makeEl('p', 'lg-game-notice', evalC.deadlineWarning));

    const roomCheckLabel = makeEl('label', 'checkbox-label');
    const roomCheck = makeEl('input');
    roomCheck.type = 'checkbox';
    roomCheck.id = 'lgActCDealRoomIsolated';
    roomCheck.name = 'dealRoomIsolated';
    roomCheck.disabled = locked;
    roomCheck.checked = cur.actC.dealRoomIsolated;
    roomCheck.addEventListener('change', () => {
      updateSampleState((prev) => ({
        ...prev,
        actC: { ...prev.actC, dealRoomIsolated: roomCheck.checked },
      }));
      renderPanel();
    });
    roomCheckLabel.append(roomCheck, makeEl('span', undefined, 'Investor / lender deal room privilege isolation verified'));
    trackCard.appendChild(roomCheckLabel);
    trackCard.appendChild(makeEl('p', 'lg-game-notice', NO_INVESTOR_MATCHING_NOTICE));

    // Venture Debt diligence simulator
    const vdCard = makeEl('div', 'lw-subcard');
    vdCard.appendChild(makeEl('strong', undefined, 'Venture Debt Diligence Simulator (SLT-13)'));
    const numGrid = makeEl('div', 'lg-game-num-grid');

    const mkNum = (id: string, name: string, label: string, value: number, onUpdate: (n: number) => void) => {
      const f = makeEl('label', 'lw-field');
      f.appendChild(makeEl('span', undefined, label));
      const inp = makeEl('input', 'input');
      inp.type = 'number';
      inp.id = id;
      inp.name = name;
      inp.disabled = locked;
      inp.min = '0';
      inp.value = String(value);
      inp.addEventListener('change', () => {
        const parsed = Number(inp.value);
        onUpdate(Number.isFinite(parsed) && parsed >= 0 ? parsed : 0);
        renderPanel();
      });
      f.appendChild(inp);
      return f;
    };

    numGrid.append(
      mkNum('lgActCFacilityUsd', 'facilityUsd', 'Facility ($)', cur.actC.facilityUsd, (n) => {
        updateSampleState((prev) => ({ ...prev, actC: { ...prev.actC, facilityUsd: n } }));
      }),
      mkNum('lgActCWarrantPct', 'warrantCoveragePct', 'Warrant (%)', cur.actC.warrantCoveragePct, (n) => {
        updateSampleState((prev) => ({ ...prev, actC: { ...prev.actC, warrantCoveragePct: n } }));
      }),
      mkNum('lgActCPreMoneyUsd', 'preMoneyUsd', 'Valuation ($)', cur.actC.preMoneyUsd, (n) => {
        updateSampleState((prev) => ({ ...prev, actC: { ...prev.actC, preMoneyUsd: n } }));
      }),
    );
    vdCard.appendChild(numGrid);

    const calcBox = makeEl('div', 'lg-game-callout');
    calcBox.append(
      makeEl(
        'strong',
        undefined,
        `Warrant Value: $${vd.warrantValueUsd.toLocaleString('en-US')} · Approx Dilution: ${vd.approxWarrantDilutionPct}%`,
      ),
      makeEl('p', 'lw-muted', vd.arithmeticDisclosure),
    );
    vdCard.appendChild(calcBox);

    const toggles: Array<{ key: 'ipLienCarveOutChecked' | 'boardConsentPrepared' | 'covenantCalendarReady' | 'macClauseReviewed'; label: string }> = [
      { key: 'ipLienCarveOutChecked', label: 'IP lien / negative pledge carve-out checked' },
      { key: 'boardConsentPrepared', label: 'Board consent for debt draw & warrant prepared' },
      { key: 'covenantCalendarReady', label: 'Debt covenant & reporting calendar staged' },
      { key: 'macClauseReviewed', label: 'Material Adverse Change (MAC) wording flagged' },
    ];
    for (const t of toggles) {
      const lbl = makeEl('label', 'checkbox-label');
      const cb = makeEl('input');
      cb.type = 'checkbox';
      cb.id = `lgActC-${t.key}`;
      cb.name = t.key;
      cb.disabled = locked;
      cb.checked = cur.actC[t.key];
      cb.addEventListener('change', () => {
        updateSampleState((prev) => ({ ...prev, actC: { ...prev.actC, [t.key]: cb.checked } }));
        renderPanel();
      });
      lbl.append(cb, makeEl('span', undefined, t.label));
      vdCard.appendChild(lbl);
    }

    topGrid.append(trackCard, vdCard);
    wrap.appendChild(topGrid);

    // Diligence stamps + SLT-13 template list
    const stampsCard = makeEl('div', 'lw-subcard');
    stampsCard.appendChild(makeEl('strong', undefined, 'Wing-Raise Diligence Stamps'));
    const stampList = makeEl('ul', 'lw-list');
    for (const item of vd.items) {
      const li = makeEl('li', 'lg-game-stamp-row');
      li.append(
        makePill(item.stamp, stampVariant(item.stamp)),
        makeEl('strong', undefined, item.title),
        makeEl('span', 'lw-muted', item.detail),
      );
      stampList.appendChild(li);
    }
    stampsCard.append(
      stampList,
      makeEl('p', 'lw-muted', `Templates (${evalC.recommendedTemplates.length}): ${evalC.recommendedTemplates.map((t) => t.filePath).join(', ')}`),
      makeEl('p', 'lg-game-notice', evalC.investmentAdviceDisclosure),
    );
    wrap.appendChild(stampsCard);
    return wrap;
  };

  const buildActDView = (cur: LegallasGameState, progress: ReturnType<typeof computeLegallasCampaignProgress>): HTMLElement => {
    const wrap = makeEl('div', 'lg-game-act-body');
    const evalD = progress.actD;
    const locked = isLiveRoomBacked();

    const topGrid = makeEl('div', 'lg-game-grid-2');
    const controlsCard = makeEl('div', 'lw-subcard');
    controlsCard.append(
      makeEl('strong', undefined, `War Room Controls (${evalD.matterLabel})`),
      makePill(`Resilience: ${evalD.resiliencePct}%`, evalD.resiliencePct === 100 ? 'ok' : evalD.resiliencePct >= 50 ? 'warn' : 'danger'),
    );

    const holdLbl = makeEl('label', 'checkbox-label');
    const holdCb = makeEl('input');
    holdCb.type = 'checkbox';
    holdCb.id = 'lgActDHoldCheck';
    holdCb.name = 'legalHoldActive';
    holdCb.disabled = locked;
    holdCb.checked = cur.actD.legalHoldActive;
    holdCb.addEventListener('change', () => {
      updateSampleState((prev) => ({ ...prev, actD: { ...prev.actD, legalHoldActive: holdCb.checked } }));
      renderPanel();
    });
    holdLbl.append(holdCb, makeEl('span', undefined, 'Legal Hold Active (blocks deletes & cleanup)'));
    controlsCard.appendChild(holdLbl);

    const custLabel = makeEl('label', 'lw-field');
    custLabel.appendChild(makeEl('span', undefined, 'Custodians Tracked'));
    const custInput = makeEl('input', 'input');
    custInput.type = 'number';
    custInput.id = 'lgActDCustodianCount';
    custInput.name = 'custodianCount';
    custInput.disabled = locked;
    custInput.min = '0';
    custInput.value = String(cur.actD.custodianCount);
    custInput.addEventListener('change', () => {
      const n = Math.max(0, Math.floor(Number(custInput.value) || 0));
      updateSampleState((prev) => ({ ...prev, actD: { ...prev.actD, custodianCount: n } }));
      renderPanel();
    });
    custLabel.appendChild(custInput);
    controlsCard.appendChild(custLabel);

    const sealBtn = makeEl(
      'button',
      'btn btn-secondary',
      cur.actD.manifestSealed
        ? 'Manifest Sealed (SHA-256)'
        : locked
          ? 'Manifest Seal Synced from Room Only'
          : 'Seal SHA-256 Manifest (Sample)',
    );
    sealBtn.type = 'button';
    sealBtn.id = 'lgActDSealBtn';
    sealBtn.disabled = locked;
    sealBtn.addEventListener('click', () => {
      updateSampleState((prev) => ({
        ...prev,
        actD: {
          ...prev.actD,
          manifestSealed: true,
          manifestDigest: prev.actD.manifestDigest || SAMPLE_MANIFEST_SHA256,
        },
      }));
      renderPanel();
    });
    controlsCard.appendChild(sealBtn);

    const revokeBtn = makeEl(
      'button',
      'btn btn-warn',
      cur.actD.activeInvestorInvites === 0
        ? 'Investor Invites Revoked (0)'
        : `Revoke ${cur.actD.activeInvestorInvites} Investor Invite(s)`,
    );
    revokeBtn.type = 'button';
    revokeBtn.id = 'lgActDRevokeBtn';
    revokeBtn.disabled = locked || cur.actD.activeInvestorInvites === 0;
    revokeBtn.addEventListener('click', () => {
      updateSampleState((prev) => ({ ...prev, actD: { ...prev.actD, activeInvestorInvites: 0 } }));
      renderPanel();
    });
    controlsCard.appendChild(revokeBtn);

    const counselLbl = makeEl('label', 'checkbox-label');
    const counselCb = makeEl('input');
    counselCb.type = 'checkbox';
    counselCb.id = 'lgActDCounselCheck';
    counselCb.name = 'counselRoomIsolated';
    counselCb.disabled = locked;
    counselCb.checked = cur.actD.counselRoomIsolated;
    counselCb.addEventListener('change', () => {
      updateSampleState((prev) => ({ ...prev, actD: { ...prev.actD, counselRoomIsolated: counselCb.checked } }));
      renderPanel();
    });
    counselLbl.append(counselCb, makeEl('span', undefined, 'Outside counsel PQ matter room isolated'));
    controlsCard.appendChild(counselLbl);

    const noAiLbl = makeEl('label', 'checkbox-label');
    const noAiCb = makeEl('input');
    noAiCb.type = 'checkbox';
    noAiCb.id = 'lgActDNoAiCheck';
    noAiCb.name = 'noAiBarrierActive';
    noAiCb.disabled = locked;
    noAiCb.checked = cur.actD.noAiBarrierActive;
    noAiCb.addEventListener('change', () => {
      updateSampleState((prev) => ({ ...prev, actD: { ...prev.actD, noAiBarrierActive: noAiCb.checked } }));
      renderPanel();
    });
    noAiLbl.append(noAiCb, makeEl('span', undefined, 'No-AI protective-order barrier enabled'));
    controlsCard.appendChild(noAiLbl);

    // Stamps & mandatory notices
    const statusCard = makeEl('div', 'lw-subcard');
    statusCard.appendChild(makeEl('strong', undefined, 'Wing-Shield Readiness Stamps'));
    const stampList = makeEl('ul', 'lw-list');
    for (const item of evalD.items) {
      const li = makeEl('li', 'lg-game-stamp-row');
      li.append(
        makePill(item.stamp, stampVariant(item.stamp)),
        makeEl('strong', undefined, item.title),
        makeEl('span', 'lw-muted', item.detail),
      );
      stampList.appendChild(li);
    }
    statusCard.append(
      stampList,
      makeEl('p', 'lg-game-notice', evalD.privilegeNotice),
      makeEl('p', 'lg-game-notice', evalD.preservationNotice),
    );

    topGrid.append(controlsCard, statusCard);
    wrap.appendChild(topGrid);
    return wrap;
  };

  const renderPanel = (): void => {
    if (!container) return;
    if (!activeCharacter || activeCharacter.slug !== 'legallas') {
      container.hidden = true;
      container.replaceChildren();
      return;
    }

    container.hidden = false;
    container.replaceChildren();

    const cur = activeState();
    const completedIds = new Set(Object.keys(questSnapshot.completed));
    const progress = computeLegallasCampaignProgress(cur, completedIds);
    const liveAvail = isLiveAvailable();
    const liveActive = isLiveRoomBacked();
    const liveSynced = Boolean(liveState.liveRoomSyncedAt);
    const activeSummary = progress.acts.find((a) => a.act.id === cur.activeAct) ?? progress.acts[0]!;

    // Header
    const head = makeEl('div', 'panel-head');
    const titleGroup = makeEl('div', 'lg-game-title-group');
    const heading = makeEl('h2', undefined, 'Legallas 4-Act Character Game');
    heading.id = 'legallasGameHeading';
    titleGroup.append(
      heading,
      makeEl(
        'span',
        'hint',
        `Synced with Chambers Atelier (/adventure/) · ${progress.endowedProgressPct}% Arc · ${progress.completedActsCount}/4 Acts Awarded`,
      ),
    );
    const badges = makeEl('div', 'lg-game-badges');
    badges.append(
      makePill(liveActive ? 'Live Room-Backed Mode' : 'Sample Mode · 0 XP', liveActive ? 'ok' : 'warn'),
      makePill(
        liveState.atelierUrl ? 'Atelier Linked' : 'Offline Fixture',
        liveState.atelierUrl ? 'info' : 'warn',
      ),
    );
    head.append(titleGroup, badges);
    container.appendChild(head);

    // Always-visible verbatim non-lawyer disclosure
    const disclosureBox = makeEl('div', 'lg-game-disclosure');
    disclosureBox.dataset.disclosure = 'non-lawyer';
    disclosureBox.append(
      makeEl('strong', undefined, `${PRODUCT_NOTICES.compactLabel} `),
      makeEl('span', undefined, PRODUCT_NOTICES.shortLine),
    );
    container.appendChild(disclosureBox);

    // Mode switch rail
    const modeRow = makeEl('div', 'lg-game-mode-row');
    const sampleBtn = makeEl('button', 'btn btn-ghost terrace-step-btn', 'Sample Mode (0 XP)');
    sampleBtn.type = 'button';
    sampleBtn.id = 'lgGameSampleModeBtn';
    sampleBtn.setAttribute('aria-pressed', String(!liveActive));
    sampleBtn.addEventListener('click', () => {
      mode = 'sample';
      setStatus(
        'info',
        `Sample Mode active (0 XP awarded). Exploring fictional ${SAMPLE_FIXTURE_COMPANY} fixture.`,
      );
      onLiveModeChange?.(false);
      renderPanel();
    });

    const liveBtn = makeEl('button', 'btn btn-ghost terrace-step-btn', 'Live Room-Backed Mode');
    liveBtn.type = 'button';
    liveBtn.id = 'lgGameLiveModeBtn';
    liveBtn.disabled = !liveAvail;
    liveBtn.title = liveAvail
      ? 'Switch to verified live room-backed mode'
      : 'Deploy or probe a live HTTPS Legallas room in the Setup Wizard below first';
    liveBtn.setAttribute('aria-pressed', String(liveActive));
    liveBtn.addEventListener('click', () => {
      if (!isLiveAvailable()) return;
      mode = 'live';
      syncFromKnownSources();
      setStatus(
        'ok',
        `Live Room-Backed Mode active (${liveState.roomOrigin ?? 'verified room'}). Click Sync Live Chambers Atelier to pull /adventure/ state.`,
      );
      onLiveModeChange?.(isLiveRoomBacked());
      renderPanel();
    });

    const syncBtn = makeEl(
      'button',
      'btn btn-secondary',
      syncing ? 'Syncing /adventure/...' : 'Sync Live Chambers Atelier (/adventure/)',
    );
    syncBtn.type = 'button';
    syncBtn.id = 'lgGameSyncBtn';
    syncBtn.disabled = syncing || !ipc || !liveState.roomOrigin;
    syncBtn.addEventListener('click', () => {
      void runLiveAtelierSync();
    });

    modeRow.append(sampleBtn, liveBtn, syncBtn);
    container.appendChild(modeRow);

    const statusBar = makeEl('p', 'lw-status', syncStatusMessage);
    statusBar.id = 'lgGameStatusBar';
    statusBar.dataset.kind = syncStatusKind;
    statusBar.setAttribute('role', 'status');
    statusBar.setAttribute('aria-live', 'polite');
    container.appendChild(statusBar);

    // 4-Act selector strip
    const actRail = makeEl('div', 'lg-game-act-rail');
    actRail.setAttribute('role', 'tablist');
    actRail.setAttribute('aria-label', 'Legallas 4-Act Character Game');
    for (const summary of progress.acts) {
      const btn = makeEl('button', 'btn btn-ghost lg-game-act-tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.dataset.actTab = summary.act.id;
      btn.setAttribute('aria-selected', String(summary.act.id === cur.activeAct));
      const stateTag = summary.questCompleted
        ? 'Awarded'
        : `${summary.stepsDone}/${summary.stepsTotal}`;
      btn.append(
        makeEl('strong', undefined, `${summary.act.label}: ${summary.act.shortTitle}`),
        makeEl('span', 'lg-game-act-meta', `${stateTag} · +${summary.act.xp} XP`),
      );
      btn.addEventListener('click', () => {
        sampleState = { ...sampleState, activeAct: summary.act.id };
        liveState = { ...liveState, activeAct: summary.act.id };
        renderPanel();
      });
      actRail.appendChild(btn);
    }
    container.appendChild(actRail);

    // 6-Wing Chambers Atelier Sync Strip
    const wingStrip = makeEl('div', 'lg-game-wing-strip');
    wingStrip.setAttribute('aria-label', 'Chambers Atelier 6-Wing sync map');
    for (const w of progress.wings) {
      const chip = makeEl('div', 'lg-game-wing-chip');
      chip.dataset.wingId = w.wing.id;
      chip.dataset.status = w.status;
      chip.dataset.linked = String(w.wing.actId === cur.activeAct);
      chip.append(
        makeEl('span', 'lg-game-wing-id', `Tier ${w.wing.tierRoman} · ${w.wing.id}`),
        makeEl('span', 'lg-game-wing-name', w.wing.tierName),
      );
      wingStrip.appendChild(chip);
    }
    container.appendChild(wingStrip);

    // Active Act content card
    const activeCard = makeEl('div', 'terrace-card');
    const activeHead = makeEl('div', 'lg-game-active-head');
    activeHead.append(
      makeEl('h3', 'terrace-subtitle', `${activeSummary.act.label}: ${activeSummary.act.title}`),
      makePill(
        `Wings: ${activeSummary.act.wings.join(', ')}`,
        'info',
      ),
    );
    activeCard.append(
      activeHead,
      makeEl('p', 'lw-muted', activeSummary.act.summary),
    );

    if (cur.activeAct === 'act-a') activeCard.appendChild(buildActAView(cur));
    else if (cur.activeAct === 'act-b') activeCard.appendChild(buildActBView(cur, progress));
    else if (cur.activeAct === 'act-c') activeCard.appendChild(buildActCView(cur, progress));
    else activeCard.appendChild(buildActDView(cur, progress));

    // Action footer
    const actEndpointsSynced = hasRequiredEndpointsForAct(cur.activeAct, liveState.syncedEndpoints);
    const eligibleForLiveXp =
      liveActive && liveSynced && actEndpointsSynced && activeSummary.readyForLiveXp && Boolean(liveState.roomOrigin);
    const footer = makeEl('div', 'lg-game-footer');
    const loadDeskBtn = makeEl('button', 'btn btn-secondary', 'Load Act Prompt in Desk');
    loadDeskBtn.type = 'button';
    loadDeskBtn.id = 'lgGameLoadPromptBtn';
    loadDeskBtn.addEventListener('click', () => {
      onLoadPrompt?.(buildActDeskPrompt(cur.activeAct, cur));
    });

    const recordXpBtn = makeEl(
      'button',
      'btn btn-primary',
      activeSummary.questCompleted
        ? `${activeSummary.act.label} XP Awarded`
        : liveActive
          ? `Record ${activeSummary.act.label} Live XP (+${activeSummary.act.xp})`
          : 'Record Live Act XP (0 XP in Sample Mode)',
    );
    recordXpBtn.type = 'button';
    recordXpBtn.id = 'lgGameRecordXpBtn';
    recordXpBtn.disabled = !eligibleForLiveXp;
    recordXpBtn.title = !liveActive
      ? 'Sample Mode awards 0 XP. Switch to verified Live Room-Backed Mode to earn quest XP.'
      : !liveSynced || !actEndpointsSynced
        ? 'Click Sync Live Chambers Atelier (/adventure/) to verify all endpoints backing this Act before awarding XP.'
        : activeSummary.questCompleted
          ? 'XP already recorded for this Act.'
          : !activeSummary.readyForLiveXp
            ? `Complete all ${activeSummary.stepsTotal} steps in ${activeSummary.act.label} in the live room first.`
            : `Record live room-backed completion for ${activeSummary.act.label}`;
    recordXpBtn.addEventListener('click', () => {
      if (
        !isLiveRoomBacked() ||
        !liveState.liveRoomSyncedAt ||
        !hasRequiredEndpointsForAct(activeSummary.act.id, liveState.syncedEndpoints) ||
        !liveState.roomOrigin ||
        !activeSummary.readyForLiveXp
      ) {
        return;
      }
      onVerifyLiveAct?.({
        act: activeSummary.act.id,
        roomUrl: liveState.roomOrigin,
        wings: activeSummary.act.wings,
      });
    });

    footer.append(loadDeskBtn, recordXpBtn);
    activeCard.appendChild(footer);
    container.appendChild(activeCard);
  };

  return {
    render(character: UiCharacter, unlocked: boolean, nextQuestSnapshot: QuestProgressSnapshot): void {
      activeCharacter = character;
      legallasUnlocked = unlocked;
      questSnapshot = nextQuestSnapshot;
      if (mode === 'live' && !isLiveAvailable()) {
        mode = 'sample';
        onLiveModeChange?.(false);
      }
      renderPanel();
    },
    setWizardState(wizardState: LegallasWizardStateSnapshot | null): void {
      lastWizardState = wizardState;
      syncFromKnownSources();
      if (mode === 'live' && !isLiveAvailable()) {
        mode = 'sample';
        onLiveModeChange?.(false);
      }
      if (activeCharacter?.slug === 'legallas') {
        renderPanel();
      }
    },
    setConfiguredMcpUrl(url: string | null): void {
      configuredMcpUrl = url && url.trim() ? url.trim() : null;
      syncFromKnownSources();
      if (mode === 'live' && !isLiveAvailable()) {
        mode = 'sample';
        onLiveModeChange?.(false);
      }
      if (activeCharacter?.slug === 'legallas') {
        renderPanel();
      }
    },
    setProbeResult(result: EndpointProbeResult | null): void {
      lastProbeResult = result;
      syncFromKnownSources();
      if (mode === 'live' && !isLiveAvailable()) {
        mode = 'sample';
        onLiveModeChange?.(false);
      }
      if (activeCharacter?.slug === 'legallas') {
        renderPanel();
      }
    },
    setAiClientConnected(connected: boolean): void {
      aiClientVerified = Boolean(connected);
      syncFromKnownSources();
      if (activeCharacter?.slug === 'legallas') {
        renderPanel();
      }
    },
    isLiveRoomBacked,
    getState,
  };
}
