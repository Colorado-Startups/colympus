// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CharacterKitIpc } from '@colorado-startups/character-kit/app';
import { TEMPLATES } from '@colorado-startups/startup-legal-templates/catalog';
import { PRODUCT_NOTICES } from '@colorado-startups/startup-legal-templates/notices';
import { CHARACTERS, ROSTER_MANIFEST } from '../roster/index.ts';
import { createLegallasFourActGameController } from '../ui/src-ts/legallas-four-act-game.ts';
import {
  CHAMBERS_ATELIER_WINGS,
  LEGALLAS_ACT_TEMPLATES,
  LEGALLAS_FOUR_ACTS,
  NO_INVESTOR_MATCHING_NOTICE,
  SAMPLE_FIXTURE_MATTER,
  buildActDeskPrompt,
  calculateFormDDeadline,
  computeLegallasCampaignProgress,
  createBlankLiveLegallasGameState,
  createSampleLegallasGameState,
  deriveAtelierOriginFromUrls,
  evaluateActBIncorporation,
  evaluateActCFundraising,
  evaluateActDLitigationWarRoom,
  evaluateVentureDebtDiligence,
  hasRequiredEndpointsForAct,
  mergeLiveRoomSnapshot,
} from '../ui/src-ts/legallas-game-model.ts';
import type { LegallasWizardStateSnapshot } from '../ui/src-ts/legallas-room-wizard.ts';
import {
  LEGACY_QUEST_ID_MAP,
  createColympusQuestController,
  isSafeLiveRoomOrigin,
  isVerifiedQuestEvidence,
} from '../ui/src-ts/quests.ts';
import { sanitizePersistedState } from '../ui/src-ts/state.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LEGALLAS = CHARACTERS.find((c) => c.slug === 'legallas')!;

class FakeEl {
  tagName: string;
  id = '';
  className = '';
  textContent = '';
  value = '';
  type = '';
  min = '';
  title = '';
  disabled = false;
  hidden = false;
  checked = false;
  selected = false;
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  children: FakeEl[] = [];
  listeners = new Map<string, Array<(ev?: unknown) => unknown>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: Array<FakeEl | string>): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        const t = new FakeEl('#text');
        t.textContent = n;
        this.children.push(t);
      } else {
        this.children.push(n);
      }
    }
  }

  appendChild(node: FakeEl): FakeEl {
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    this.children = [...nodes];
  }

  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }

  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }

  addEventListener(type: string, fn: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ target: this, currentTarget: this, preventDefault: () => {} });
    }
  }

  allText(): string {
    return [this.textContent, ...this.children.map((c) => c.allText())].join(' ').trim();
  }

  findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  findById(id: string): FakeEl | undefined {
    return this.findAll((el) => el.id === id)[0];
  }
}

function withFakeDoc<T>(fn: () => T): T {
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement: (tag: string) => new FakeEl(tag),
    },
    configurable: true,
  });
  try {
    return fn();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
}

async function withFakeDocAsync<T>(fn: () => Promise<T>): Promise<T> {
  const prevDoc = globalThis.document;
  Object.defineProperty(globalThis, 'document', {
    value: {
      createElement: (tag: string) => new FakeEl(tag),
    },
    configurable: true,
  });
  try {
    return await fn();
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
}

test('roster legallas upgrades to 4 Acts mapped cleanly to all 6 Chambers Atelier wings with verbatim non-lawyer disclosure', () => {
  assert.equal(LEGALLAS.sampleQuests.length, 4);
  assert.equal(LEGALLAS.sampleQuests.reduce((s, q) => s + q.xp, 0), 580);
  assert.deepEqual(
    LEGALLAS.sampleQuests.map((q) => q.id),
    ['legallas-act-a', 'legallas-act-b', 'legallas-act-c', 'legallas-act-d'],
  );
  assert.equal(LEGALLAS.sampleQuests[0]?.trigger, 'desk_turn');
  assert.equal(LEGALLAS.sampleQuests[1]?.trigger, 'handoff_complete');
  assert.equal(LEGALLAS.sampleQuests[2]?.trigger, 'room_act');
  assert.equal(LEGALLAS.sampleQuests[3]?.trigger, 'room_act');

  assert.deepEqual(
    LEGALLAS.sampleQuests.map((q) => q.atelierWings),
    [
      ['wing-vault'],
      ['wing-entity', 'wing-equity', 'wing-ip'],
      ['wing-raise'],
      ['wing-shield'],
    ],
  );
  assert.deepEqual(
    LEGALLAS.sampleQuests.map((q) => q.atelierTiers),
    [
      ['operating-vault'],
      ['blueprint', 'chartered', 'founder-locked'],
      ['investor-ready'],
      ['litigation-armored'],
    ],
  );
  assert.equal(CHAMBERS_ATELIER_WINGS.length, 6);
  assert.equal(LEGALLAS_FOUR_ACTS.length, 4);
  assert.ok(LEGALLAS.stage.npc.disclosure.includes(PRODUCT_NOTICES.shortLine));
  assert.ok(/review\s+and\s+approve\s+outbound\s+actions/i.test(LEGALLAS.stage.npc.disclosure));
  assert.ok(LEGALLAS.sampleReplies.default.includes('Sample Mode'));
  assert.ok(LEGALLAS.sampleReplies.default.includes('not a lawyer or law firm'));
});

test('LEGALLAS_ACT_TEMPLATES maintains exact ID and filePath parity with @colorado-startups/startup-legal-templates catalog', () => {
  const byId = new Map(TEMPLATES.map((t) => [t.id, t]));
  assert.ok(LEGALLAS_ACT_TEMPLATES.length >= 22);
  for (const ref of LEGALLAS_ACT_TEMPLATES) {
    const actual = byId.get(ref.id);
    assert.ok(actual, `Missing template in catalog: ${ref.id}`);
    assert.equal(actual.filePath, ref.filePath, `Path mismatch for ${ref.id}`);
  }
  const debtTemplates = LEGALLAS_ACT_TEMPLATES.filter((t) => t.group === 'venture-debt');
  assert.equal(debtTemplates.length, 5);
});

test('Act B evaluates ENTITY_MATRIX and real 30-day IRC 83(b) holiday shifts with disclosures', () => {
  // 2026-06-05 + 30 days = 2026-07-05 (Sunday) -> rolls to Monday 2026-07-06 under 26 U.S.C. 7503.
  const deEval = evaluateActBIncorporation({
    entityForm: 'de-corp',
    equityGrantDate: '2026-06-05',
    selectedDocIds: [
      'founders/entity-comparison',
      'founders/delaware-corporation-certificate',
      'founders/delaware-corporation-bylaws',
      'founders/founder-stock-purchase',
      'founders/invention-assignment',
      'founders/section-83b-election',
    ],
    section83bFiled: false,
    starterFoldersReady: 6,
  });
  assert.equal(deEval.entityLabel, 'Delaware C corp');
  assert.ok(deEval.matrixRows.length >= 6);
  assert.ok(deEval.section83b);
  assert.equal(deEval.section83b.rawDay30, '2026-07-05');
  assert.equal(deEval.section83b.dueDate, '2026-07-06');
  assert.equal(deEval.section83b.shifted, true);
  assert.equal(deEval.section83b.shiftDays, 1);
  assert.equal(deEval.taxLawDisclosure, PRODUCT_NOTICES.taxLawDisclosure);
  assert.equal(deEval.deadlineWarning, PRODUCT_NOTICES.deadlineWarning);
  assert.equal(deEval.stepsDone, 4);

  const coLlcEval = evaluateActBIncorporation({
    entityForm: 'co-llc',
    equityGrantDate: '',
    selectedDocIds: [],
    section83bFiled: false,
    starterFoldersReady: 0,
  });
  assert.equal(coLlcEval.entityLabel, 'Colorado LLC');
  assert.equal(coLlcEval.section83b, null);
  assert.ok(coLlcEval.requiredDocs.some((d) => d.id === 'founders/colorado-llc-articles'));

  // 4 non-charter docs must NOT satisfy charterDocsReady
  const nonCharterEval = evaluateActBIncorporation({
    entityForm: 'de-corp',
    equityGrantDate: '2026-12-15',
    selectedDocIds: [
      'founders/entity-comparison',
      'founders/founder-stock-purchase',
      'founders/invention-assignment',
      'founders/section-83b-election',
    ],
    section83bFiled: false,
    starterFoldersReady: 0,
  });
  assert.equal(nonCharterEval.charterDocsReady, false);
});

test('Act C evaluates Angel, Seed VC, and Venture Debt diligence simulator with arithmetic and non-adviser disclosures', () => {
  const sample = createSampleLegallasGameState();
  const vd = evaluateVentureDebtDiligence({
    ...sample.actC,
    facilityUsd: 2_000_000,
    warrantCoveragePct: 10,
    preMoneyUsd: 10_000_000,
    ipLienCarveOutChecked: false,
    boardConsentPrepared: false,
    covenantCalendarReady: false,
    macClauseReviewed: true,
    dealRoomIsolated: true,
  });
  assert.equal(vd.warrantValueUsd, 200_000);
  assert.equal(vd.approxWarrantDilutionPct, 1.961);
  assert.equal(vd.items.find((i) => i.id === 'vd-ip-lien')?.stamp, 'EXPOSED');
  assert.equal(vd.items.find((i) => i.id === 'vd-warrant-consent')?.stamp, 'GAP');
  assert.equal(vd.items.find((i) => i.id === 'vd-covenants')?.stamp, 'CLOCK');
  assert.equal(vd.items.find((i) => i.id === 'vd-mac-room')?.stamp, 'SEALED');
  assert.equal(vd.arithmeticDisclosure, PRODUCT_NOTICES.arithmeticDisclosure);
  assert.equal(vd.investmentAdviceDisclosure, PRODUCT_NOTICES.investmentAdviceDisclosure);
  assert.equal(vd.noInvestorMatchingNotice, NO_INVESTOR_MATCHING_NOTICE);

  // Form D 15-day next-business-day rollover: Fri 2026-12-04 + 15 = Sat 2026-12-19 -> Mon 2026-12-21
  const weekendFormD = calculateFormDDeadline('2026-12-04');
  assert.ok(weekendFormD);
  assert.equal(weekendFormD.rawDay15, '2026-12-19');
  assert.equal(weekendFormD.dueDate, '2026-12-21');
  assert.equal(weekendFormD.shifted, true);
  assert.equal(weekendFormD.shiftDays, 2);
  // Holiday rollover: 2026-12-10 + 15 = Fri 2026-12-25 (Christmas) -> Mon 2026-12-28
  const holidayFormD = calculateFormDDeadline('2026-12-10');
  assert.ok(holidayFormD);
  assert.equal(holidayFormD.rawDay15, '2026-12-25');
  assert.equal(holidayFormD.dueDate, '2026-12-28');
  assert.equal(holidayFormD.shifted, true);
  // D.C. Emancipation Day (Thu 2026-04-16) is NOT a federal 5 U.S.C. 6103(a) holiday for SEC Form D
  const apr16FormD = calculateFormDDeadline('2026-04-01');
  assert.ok(apr16FormD);
  assert.equal(apr16FormD.rawDay15, '2026-04-16');
  assert.equal(apr16FormD.dueDate, '2026-04-16');
  assert.equal(apr16FormD.shifted, false);

  const angel = evaluateActCFundraising({ ...sample.actC, track: 'angel', firstSaleDate: '2026-12-01' });
  assert.equal(angel.formDDueDate, '2026-12-16');
  assert.ok(angel.recommendedTemplates.some((t) => t.id === 'raise/safe'));

  const vc = evaluateActCFundraising({ ...sample.actC, track: 'seed-vc', formDFiled: true });
  assert.equal(vc.formDStatus, 'SEALED');
  assert.ok(vc.recommendedTemplates.some((t) => t.id === 'raise/series-seed-delaware'));
});

test('Act D evaluates Doe v. Harbor Labs War Room with privilege and preservation notices', () => {
  const vulnerable = evaluateActDLitigationWarRoom({
    matterLabel: SAMPLE_FIXTURE_MATTER,
    legalHoldActive: false,
    custodianCount: 0,
    manifestSealed: false,
    manifestDigest: '',
    activeInvestorInvites: 2,
    counselRoomIsolated: false,
    noAiBarrierActive: false,
  });
  assert.equal(vulnerable.resiliencePct, 0);
  assert.ok(vulnerable.items.some((i) => i.stamp === 'VULNERABLE'));
  assert.ok(vulnerable.privilegeNotice.includes('Not private like talking to your lawyer'));
  assert.ok(vulnerable.preservationNotice.includes('Keep everything'));

  const armored = evaluateActDLitigationWarRoom({
    matterLabel: SAMPLE_FIXTURE_MATTER,
    legalHoldActive: true,
    custodianCount: 4,
    manifestSealed: true,
    manifestDigest: '4f6c8e91a2b3c4d5e6f708192a3b4c5d',
    activeInvestorInvites: 0,
    counselRoomIsolated: true,
    noAiBarrierActive: true,
  });
  assert.equal(armored.resiliencePct, 100);
  assert.ok(armored.items.every((i) => i.stamp === 'ARMORED'));
});

test('quest controller migrates legallas-q1/q2, blocks Sample Mode XP, and persists verified live-room Acts in 10-field state', () => {
  assert.equal(LEGACY_QUEST_ID_MAP['legallas-q1'], 'legallas-act-a');
  assert.equal(LEGACY_QUEST_ID_MAP['legallas-q2'], 'legallas-act-b');

  // Safe origin checks
  assert.equal(isSafeLiveRoomOrigin('https://legallas.coloradostartups.workers.dev'), true);
  assert.equal(isSafeLiveRoomOrigin('http://legallas.coloradostartups.workers.dev'), false);
  assert.equal(isSafeLiveRoomOrigin('https://example.com'), false);
  assert.equal(isSafeLiveRoomOrigin('https://127.0.0.1/mcp'), false);
  assert.equal(isSafeLiveRoomOrigin('https://api.deepseek.com/mcp'), false);
  assert.equal(isSafeLiveRoomOrigin('https://[::1]/mcp'), false);
  assert.equal(isSafeLiveRoomOrigin('https://[2002:7f00:1::]/'), false);
  assert.equal(isSafeLiveRoomOrigin('https://[0100::1]/'), false);
  assert.equal(isSafeLiveRoomOrigin('https://[2001:0000::1]/'), false);
  assert.equal(isSafeLiveRoomOrigin('https://legallas.coloradostartups.workers.dev:8443'), false);
  assert.equal(isSafeLiveRoomOrigin('https://legallas.coloradostartups.workers.dev/mcp'), true);

  // Evidence verification
  assert.equal(
    isVerifiedQuestEvidence('live-room:legallas:act-c:wing-raise:https://legallas.coloradostartups.workers.dev'),
    true,
  );
  assert.equal(
    isVerifiedQuestEvidence('live-room:legallas:act-c:wing-raise:http://insecure.local'),
    false,
  );
  assert.equal(
    isVerifiedQuestEvidence('live-room:legallas:act-c:wing-raise:https://example.com'),
    false,
  );
  assert.equal(
    isVerifiedQuestEvidence('live-room:legallas:act-d:wing-unknown:https://legallas.coloradostartups.workers.dev'),
    false,
  );
  assert.equal(
    isVerifiedQuestEvidence('live-room:assistwen:act-a:wing-shield:https://legallas.coloradostartups.workers.dev'),
    false,
  );
  assert.equal(
    isVerifiedQuestEvidence('live-room:legallas:act-a:wing-vault:https://legallas.coloradostartups.workers.dev/extra'),
    false,
  );
  assert.equal(
    isVerifiedQuestEvidence(`live-room:legallas:act-a:wing-vault:https://${'a'.repeat(130)}.workers.dev`),
    false,
  );

  // Legacy migration check
  const migrated = createColympusQuestController({
    manifest: ROSTER_MANIFEST,
    initialCompleted: {
      'legallas-q1': { completedAt: '2026-12-20T00:00:00Z', evidence: 'live-desk:legallas:ollama_local:llama3.2' },
      'legallas-q2': { completedAt: '2026-12-20T00:01:00Z', evidence: 'live-handoff:assistwen->legallas:h1' },
    },
  });
  assert.equal(migrated.snapshot().completedCount, 2);
  assert.equal(migrated.snapshot().earnedXp, 265);
  assert.ok(Object.hasOwn(migrated.snapshot().completed, 'legallas-act-a'));
  assert.ok(Object.hasOwn(migrated.snapshot().completed, 'legallas-act-b'));

  // Fresh 4-Act live campaign
  const ctrl = createColympusQuestController({ manifest: ROSTER_MANIFEST });
  const roomUrl = 'https://room.coloradostartups.workers.dev';

  // Sample Mode awards 0 XP
  assert.equal(
    ctrl.recordLiveRoomAct({
      characterSlug: 'legallas',
      act: 'act-a',
      roomUrl,
      wings: ['wing-vault'],
      mode: 'sample',
      isUnlocked: true,
      hasLiveIpc: true,
      roomVerified: true,
    }).awarded,
    false,
  );
  ctrl.setDemoMode(true);
  assert.equal(
    ctrl.recordLiveRoomAct({
      characterSlug: 'legallas',
      act: 'act-a',
      roomUrl,
      wings: ['wing-vault'],
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      roomVerified: true,
    }).awarded,
    false,
  );
  ctrl.setDemoMode(false);
  assert.equal(
    ctrl.recordLiveRoomAct({
      characterSlug: 'legallas',
      act: 'act-c',
      roomUrl: 'http://bad.local',
      wings: ['wing-raise'],
      mode: 'live',
      isUnlocked: true,
      hasLiveIpc: true,
      roomVerified: true,
    }).awarded,
    false,
  );
  assert.equal(ctrl.snapshot().earnedXp, 0);

  // All 4 Acts award exact XP in live room-backed mode and stay idempotent
  const a = ctrl.recordLiveRoomAct({ characterSlug: 'legallas', act: 'act-a', roomUrl, wings: ['wing-vault'], mode: 'live', isUnlocked: true, hasLiveIpc: true, roomVerified: true });
  const b = ctrl.recordLiveRoomAct({ characterSlug: 'legallas', act: 'act-b', roomUrl, wings: ['wing-entity', 'wing-equity', 'wing-ip'], mode: 'live', isUnlocked: true, hasLiveIpc: true, roomVerified: true });
  const c = ctrl.recordLiveRoomAct({ characterSlug: 'legallas', act: 'act-c', roomUrl, wings: ['wing-raise'], mode: 'live', isUnlocked: true, hasLiveIpc: true, roomVerified: true });
  const d = ctrl.recordLiveRoomAct({ characterSlug: 'legallas', act: 'act-d', roomUrl, wings: ['wing-shield'], mode: 'live', isUnlocked: true, hasLiveIpc: true, roomVerified: true });
  const dup = ctrl.recordLiveRoomAct({ characterSlug: 'legallas', act: 'act-d', roomUrl, wings: ['wing-shield'], mode: 'live', isUnlocked: true, hasLiveIpc: true, roomVerified: true });
  assert.equal(a.xpDelta, 140);
  assert.equal(b.xpDelta, 125);
  assert.equal(c.xpDelta, 150);
  assert.equal(d.xpDelta, 165);
  assert.equal(dup.awarded, false);
  assert.equal(ctrl.snapshot().earnedXp, 580);
  assert.equal(ctrl.snapshot().completedCount, 4);

  // State allowlist stays exactly 11 fields and drops forged live-room entries
  const clean = sanitizePersistedState({
    schemaVersion: 1,
    activeSlug: 'legallas',
    questProgress: {
      completed: {
        ...ctrl.toPersisted().completed,
        'forged-act': { completedAt: '2026-12-29T00:00:00Z', evidence: 'live-room:legallas:act-a:wing-vault:https://example.com' },
      },
    },
  });
  assert.equal(Object.keys(clean).length, 11);
  assert.equal(Object.keys(clean.questProgress.completed).length, 4);
  assert.equal(clean.questProgress.completed['forged-act'], undefined);
});

test('Legallas 4-Act UI panel stays hidden for other heroes, works offline in Sample Mode (0 XP), and syncs live Chambers Atelier', async () => {
  await withFakeDocAsync(async () => {
    const container = new FakeEl('section');
    const prompts: string[] = [];
    const verifiedCalls: Array<{ act: string; roomUrl: string; wings: readonly string[] }> = [];
    const fetchedUrls: string[] = [];

    const mockIpc = {
      pqAuthFetchAuthenticated: async (request: { url: string; method: string }) => {
        const url = request.url;
        fetchedUrls.push(url);
        if (url.endsWith('/api/startup-profile')) {
          return {
            status: 200,
            body: JSON.stringify({
              entityType: 'delaware-c-corporation',
              election83bFiled: true,
              details: { equityGrantDate: '2026-12-01', firstSaleDate: '2026-12-10', formDFiled: false },
            }),
          };
        }
        if (url.endsWith('/api/starter-folders')) {
          return {
            status: 200,
            body: JSON.stringify({ folders: Array.from({ length: 6 }, () => ({ guidePresent: true, fileCount: 1 })) }),
          };
        }
        if (url.endsWith('/api/hold')) {
          return { status: 200, body: JSON.stringify({ hold: { started_at: '2026-12-28' }, custodians: [{ id: 1 }, { id: 2 }] }) };
        }
        if (url.endsWith('/api/rooms')) {
          return { status: 200, body: JSON.stringify({ rooms: [{ kind: 'deal', archivedAt: null }, { kind: 'matter', archivedAt: null }] }) };
        }
        if (url.endsWith('/api/litigation/status')) {
          return { status: 200, body: JSON.stringify({ converted: true, hold: { active: true, custodians: 2 }, impact: { matterRooms: 1 } }) };
        }
        if (url.endsWith('/api/invites')) {
          return {
            status: 200,
            body: JSON.stringify({
              schema: 'colorado-startups.legallas-invites/v1',
              roomsEnabled: true,
              members: [],
              rooms: [
                {
                  id: 'matter-1',
                  name: 'Counsel Matter Room',
                  kind: 'matter',
                  invites: [{ email: 'counsel@example.org', role: 'counsel', expiresAt: null }],
                },
              ],
            }),
          };
        }
        return { status: 404, body: '{}' };
      },
    } as unknown as CharacterKitIpc;

    const questCtrl = createColympusQuestController({ manifest: ROSTER_MANIFEST });
    const game = createLegallasFourActGameController({
      container: container as unknown as HTMLElement,
      ipc: mockIpc,
      onLoadPrompt: (p) => prompts.push(p),
      onVerifyLiveAct: (payload) => {
        verifiedCalls.push(payload);
        questCtrl.recordLiveRoomAct({
          characterSlug: 'legallas',
          act: payload.act,
          roomUrl: payload.roomUrl,
          wings: payload.wings,
          mode: game.isLiveRoomBacked() ? 'live' : 'sample',
          isUnlocked: true,
          hasLiveIpc: true,
          roomVerified: game.isLiveRoomBacked(),
        });
      },
    });

    // Hidden for non-Legallas hero
    const otherHero = CHARACTERS.find((c) => c.slug !== 'legallas')!;
    game.render(otherHero, true, questCtrl.snapshot());
    assert.equal(container.hidden, true);
    assert.equal(container.children.length, 0);

    // Visible for Legallas with 0 network calls on load and non-lawyer disclosure visible
    game.render(LEGALLAS, true, questCtrl.snapshot());
    assert.equal(container.hidden, false);
    assert.equal(fetchedUrls.length, 0);
    assert.ok(container.allText().includes(PRODUCT_NOTICES.shortLine));
    assert.equal(container.findById('lgGameRecordXpBtn')?.disabled, true);
    assert.equal(game.isLiveRoomBacked(), false);

    // Step through Act B, Act C, Act D in Sample Mode
    container.findAll((e) => e.dataset.actTab === 'act-b')[0]?.dispatch('click');
    assert.ok(container.allText().includes(PRODUCT_NOTICES.taxLawDisclosure));
    container.findAll((e) => e.dataset.actTab === 'act-c')[0]?.dispatch('click');
    assert.ok(container.allText().includes(PRODUCT_NOTICES.investmentAdviceDisclosure));
    assert.ok(container.allText().includes(NO_INVESTOR_MATCHING_NOTICE));
    container.findAll((e) => e.dataset.actTab === 'act-d')[0]?.dispatch('click');
    assert.ok(container.allText().includes('Doe v. Harbor Labs'));
    container.findById('lgActDSealBtn')?.dispatch('click');
    container.findById('lgActDRevokeBtn')?.dispatch('click');
    container.findById('lgGameLoadPromptBtn')?.dispatch('click');
    assert.equal(prompts.length, 1);
    assert.equal(questCtrl.snapshot().earnedXp, 0);

    // Check all 4 Act A boxes in Sample Mode -> must NOT bleed into Live Room-Backed Mode
    container.findAll((e) => e.dataset.actTab === 'act-a')[0]?.dispatch('click');
    for (const key of ['healthVerified', 'pqStrongFactorEnrolled', 'aiClientConnected', 'guestInviteCreated']) {
      const cb = container.findById(`lgActACheck-${key}`);
      if (cb) {
        cb.checked = true;
        cb.dispatch('change');
      }
    }
    assert.equal(questCtrl.snapshot().earnedXp, 0);

    // Wire live room wizard state WITHOUT sync yet -> Record Live Act XP stays disabled!
    const origin = 'https://legallas-room.coloradostartups.workers.dev';
    const wizardState: LegallasWizardStateSnapshot = {
      activeStep: 4,
      disclosureAccepted: true,
      cfTokenState: 'revoked',
      autoRevokeCfToken: true,
      roomPrefix: 'legallas-room',
      includeBackupWorker: false,
      domainMode: 'workers-dev',
      webCustomHostname: '',
      mcpCustomHostname: '',
      rotatePqSecrets: false,
      configureNativePqSeam: false,
      selectedOAuthProviders: [],
      savedSecretKeys: [],
      deployedResult: {
        roomPrefix: 'legallas-room',
        web: { scriptName: 'legallas-room-web', workerUrl: origin, workersDevUrl: origin },
        mcp: { scriptName: 'legallas-room-mcp', workerUrl: `${origin}/mcp`, workersDevUrl: `${origin}/mcp` },
      } as unknown as LegallasWizardStateSnapshot['deployedResult'],
      webHealth: { ok: true } as unknown as LegallasWizardStateSnapshot['webHealth'],
      mcpHealth: { ok: true } as unknown as LegallasWizardStateSnapshot['mcpHealth'],
      pqSessionAuthenticated: true,
      passkeyVerified: true,
      totpVerified: false,
      mfaEnforced: true,
      legalHoldActive: true,
      invitesList: {
        schema: 'colorado-startups.legallas-invites/v1',
        roomsEnabled: true,
        members: [],
        rooms: [
          {
            id: 'matter-1',
            name: 'Counsel Matter Room',
            kind: 'matter',
            invites: [{ email: 'counsel@example.org', role: 'counsel', expiresAt: null }],
          },
        ],
      } as unknown as LegallasWizardStateSnapshot['invitesList'],
      lastInviteCreated: null,
      pqRoomOrigin: origin,
      syncConfigured: false,
      syncTokenReady: false,
      syncCloudProvider: null,
      syncRootFolder: null,
      syncLogs: [],
      lastStatusMessage: 'ready',
    };
    game.setConfiguredMcpUrl(`${origin}/mcp`);
    game.setWizardState(wizardState);
    container.findById('lgGameLiveModeBtn')?.dispatch('click');
    assert.equal(game.isLiveRoomBacked(), true);
    assert.equal(container.findById('lgGameRecordXpBtn')?.disabled, true);
    // Switching to Act D in Live Mode must NOT carry Sample Mode manifest seal or disable guard
    container.findAll((e) => e.dataset.actTab === 'act-d')[0]?.dispatch('click');
    assert.equal(container.findById('lgActDSealBtn')?.disabled, true);
    assert.equal(game.getState().state.actD.manifestSealed, false);
    assert.equal(container.findById('lgGameRecordXpBtn')?.disabled, true);

    // Explicit live sync pulls /adventure/ state and unlocks Act A live XP once AI host connection is verified
    game.setAiClientConnected(true);
    container.findById('lgGameSyncBtn')?.dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchedUrls.length, 6);
    assert.equal(game.isLiveRoomBacked(), true);
    assert.equal(game.getState().state.atelierUrl, `${origin}/adventure/`);

    // Act A is now 4/4 and eligible for live room-backed XP
    container.findAll((e) => e.dataset.actTab === 'act-a')[0]?.dispatch('click');
    const recordBtn = container.findById('lgGameRecordXpBtn');
    assert.ok(recordBtn);
    assert.equal(recordBtn.disabled, false);
    recordBtn.dispatch('click');
    assert.equal(verifiedCalls.length, 1);
    assert.equal(questCtrl.snapshot().earnedXp, 140);

    // Regressing wizard health clears actA.healthVerified instead of latching true
    game.setWizardState({
      ...wizardState,
      webHealth: { ok: false } as unknown as LegallasWizardStateSnapshot['webHealth'],
    });
    assert.equal(game.getState().state.actA.healthVerified, false);

    // Switching to a second room origin resets synced endpoints and liveRoomSyncedAt
    const secondOrigin = 'https://room-two.coloradostartups.workers.dev';
    game.setWizardState({
      ...wizardState,
      deployedResult: {
        roomPrefix: 'room-two',
        web: { scriptName: 'room-two-web', workerUrl: secondOrigin, workersDevUrl: secondOrigin },
        mcp: { scriptName: 'room-two-mcp', workerUrl: `${secondOrigin}/mcp`, workersDevUrl: `${secondOrigin}/mcp` },
      } as unknown as LegallasWizardStateSnapshot['deployedResult'],
    });
    assert.equal(game.getState().state.roomOrigin, secondOrigin);
    assert.equal(game.getState().state.liveRoomSyncedAt, null);
    assert.equal(game.getState().state.syncedEndpoints.length, 0);

    // Teardown (deployedResult = null) clears roomOrigin, atelierUrl, liveRoomSyncedAt, and syncedEndpoints
    game.setWizardState({
      ...wizardState,
      deployedResult: null,
    });
    assert.equal(game.getState().state.roomOrigin, null);
    assert.equal(game.getState().state.atelierUrl, null);
    assert.equal(game.getState().state.liveRoomSyncedAt, null);
    assert.equal(game.getState().state.syncedEndpoints.length, 0);
  });
});

test('deriveAtelierOriginFromUrls, mergeLiveRoomSnapshot, and buildActDeskPrompt handle edge cases cleanly', () => {
  assert.deepEqual(
    deriveAtelierOriginFromUrls('https://room.coloradostartups.workers.dev', null),
    {
      origin: 'https://room.coloradostartups.workers.dev',
      atelierUrl: 'https://room.coloradostartups.workers.dev/adventure/',
    },
  );
  assert.equal(deriveAtelierOriginFromUrls('http://insecure.local', 'https://example.com/mcp'), null);
  // MCP URL alone never substitutes for an explicit web Worker origin by default
  assert.equal(deriveAtelierOriginFromUrls(null, 'https://mcp-only.coloradostartups.workers.dev/mcp'), null);
  assert.deepEqual(
    deriveAtelierOriginFromUrls(null, 'https://same-origin.coloradostartups.workers.dev/mcp', { allowMcpFallback: true }),
    {
      origin: 'https://same-origin.coloradostartups.workers.dev',
      atelierUrl: 'https://same-origin.coloradostartups.workers.dev/adventure/',
    },
  );

  const blank = createBlankLiveLegallasGameState();
  const merged = mergeLiveRoomSnapshot(blank, {
    configuredMcpUrl: 'https://room.coloradostartups.workers.dev/mcp',
    allowMcpAsWebOrigin: true,
    atelierApi: {
      startupProfile: { entityType: 'colorado-llc', election83bFiled: false },
      starterFolders: { folders: [{ guidePresent: true, fileCount: 2 }] },
      hold: { hold: true, custodians: [{}] },
    },
  });
  assert.equal(merged.actB.entityForm, 'co-llc');
  assert.equal(merged.actB.starterFoldersReady, 1);
  assert.equal(merged.actD.legalHoldActive, true);
  assert.equal(merged.actD.custodianCount, 1);
  assert.equal(hasRequiredEndpointsForAct('act-b', merged.syncedEndpoints), true);
  assert.equal(hasRequiredEndpointsForAct('act-d', merged.syncedEndpoints), false);
  // Local wizard teardown checkbox never flips server-synced legalHoldActive
  const holdUnchanged = mergeLiveRoomSnapshot(
    { ...blank, actD: { ...blank.actD, legalHoldActive: false } },
    {
      wizardState: {
        deployedResult: { web: { workerUrl: 'https://room.coloradostartups.workers.dev' }, mcp: { workerUrl: 'https://mcp.coloradostartups.workers.dev/mcp' } },
        legalHoldActive: true,
      } as unknown as LegallasWizardStateSnapshot,
    },
  );
  assert.equal(holdUnchanged.actD.legalHoldActive, false);

  const sample = createSampleLegallasGameState();
  const progress = computeLegallasCampaignProgress(sample, new Set());
  assert.ok(progress.endowedProgressPct >= 6);
  assert.equal(progress.wings.length, 6);
  assert.ok(buildActDeskPrompt('act-a', sample).includes('wing-vault'));
  assert.ok(buildActDeskPrompt('act-b', sample).includes('83(b)'));
  assert.ok(buildActDeskPrompt('act-c', sample).includes('without suggesting investors'));
  assert.ok(buildActDeskPrompt('act-d', sample).includes('Doe v. Harbor Labs'));
});

test('strict CSP and zero commercial prices hold in Legallas 4-Act source files', () => {
  for (const rel of [
    'ui/src-ts/legallas-game-model.ts',
    'ui/src-ts/legallas-four-act-game.ts',
    'roster/characters.json',
    'ui/index.html',
  ]) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    assert.equal(/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b|document\.write\b/.test(src), false, `${rel} must not use unsafe HTML sinks`);
    assert.equal(/\$[1-9]\d+\.\d{2}/.test(src), false, `${rel} must not contain commercial pricing strings`);
    assert.equal(/StoreKit2|WinRtStore|Colorado-Startups\/[a-z0-9-]+-app/i.test(src), false, `${rel} must not reference private store repos`);
  }
});
