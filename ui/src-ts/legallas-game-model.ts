// SPDX-License-Identifier: Apache-2.0
// Pure browser-safe domain model for the Legallas 4-Act Character Game in Colympus.
// Synced with Legallas Chambers Atelier (/adventure/) 6-wing progression arc.
// Zero DOM, network, or Node built-in dependencies. Zero private names or real case data.

import {
  ENTITY_FORMS,
  ENTITY_MATRIX,
  type EntityForm,
  type MatrixFactor,
} from '@colorado-startups/startup-legal-templates/entity-matrix';
import {
  PRODUCT_NOTICES,
  THIRD_PARTY_FORM_LICENSES,
} from '@colorado-startups/startup-legal-templates/notices';
import {
  SECTION_83B_DAYS,
  addCalendarDays,
  calculateSection83bDeadline,
  parseIsoDayMs,
  type Section83bCalculationResult,
} from '@colorado-startups/startup-legal-templates/section-83b';
import type { LegallasWizardStateSnapshot } from './legallas-room-wizard.ts';
import {
  parseInvitesListResponse,
  type InvitesListResponse,
} from './legallas-setup-contract.ts';
import type { EndpointProbeResult } from './probe.ts';
import { isSafeLiveRoomOrigin } from './quests.ts';
import type {
  AtelierTierId,
  AtelierWingId,
  LegallasActId,
} from './types.ts';

export { ENTITY_FORMS, ENTITY_MATRIX, PRODUCT_NOTICES, SECTION_83B_DAYS, THIRD_PARTY_FORM_LICENSES };
export type { EntityForm, MatrixFactor, Section83bCalculationResult };

export const FORM_D_DAYS = 15;
export const SAMPLE_FIXTURE_COMPANY = 'Harbor Labs Inc.';
export const SAMPLE_FIXTURE_MATTER = 'Doe v. Harbor Labs (fictional fixture, prefix DOE)';
export const SAMPLE_MANIFEST_SHA256 =
  '4f6c8e91a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d';

export const NO_INVESTOR_MATCHING_NOTICE =
  'Legallas does not find or suggest investors. You can look up a firm or person you have already met.';

export const PRIVILEGE_NOTICE_A7 =
  'Not private like talking to your lawyer. Legallas is not a lawyer, and what you tell it or an AI connected to it is not privileged just because it is about legal matters. Do not paste your lawyer\'s advice into an AI unless your lawyer has told you to.';

export const DISPUTE_PRESERVATION_NOTICE_A8 =
  'Keep everything. Do not delete documents, chats, or messages. Some clocks are short, and rights can be lost by what you sign, say, or delay. Legallas will not draft anything to the other side or for a court unless your lawyer is in the room.';

export type FundraisingTrack = 'angel' | 'seed-vc' | 'venture-debt';
export type DiligenceStamp = 'SEALED' | 'GAP' | 'CLOCK' | 'EXPOSED';
export type DisputeStamp = 'ARMORED' | 'WATCH' | 'VULNERABLE';
export type WingStatus = 'complete' | 'active' | 'gap';

export interface AtelierWingSpec {
  readonly id: AtelierWingId;
  readonly order: number;
  readonly tierId: AtelierTierId;
  readonly tierRoman: string;
  readonly tierName: string;
  readonly title: string;
  readonly actId: LegallasActId;
  readonly route: string;
}

export const CHAMBERS_ATELIER_WINGS: readonly AtelierWingSpec[] = Object.freeze([
  Object.freeze({
    id: 'wing-vault',
    order: 1,
    tierId: 'operating-vault',
    tierRoman: 'IV',
    tierName: 'Operating Vault',
    title: 'Data Room Setup, PQ Sign-In & Share',
    actId: 'act-a',
    route: '/adventure/',
  }),
  Object.freeze({
    id: 'wing-entity',
    order: 2,
    tierId: 'blueprint',
    tierRoman: 'I',
    tierName: 'Blueprint',
    title: 'Entity & Charter',
    actId: 'act-b',
    route: '/setup/',
  }),
  Object.freeze({
    id: 'wing-equity',
    order: 3,
    tierId: 'chartered',
    tierRoman: 'II',
    tierName: 'Chartered',
    title: 'Founder Equity & Governance',
    actId: 'act-b',
    route: '/template/',
  }),
  Object.freeze({
    id: 'wing-ip',
    order: 4,
    tierId: 'founder-locked',
    tierRoman: 'III',
    tierName: 'Founder-Locked',
    title: 'IP Assignment & 83(b)',
    actId: 'act-b',
    route: '/template/',
  }),
  Object.freeze({
    id: 'wing-raise',
    order: 5,
    tierId: 'investor-ready',
    tierRoman: 'V',
    tierName: 'Investor-Ready',
    title: 'Fundraising & Venture Debt',
    actId: 'act-c',
    route: '/rooms/',
  }),
  Object.freeze({
    id: 'wing-shield',
    order: 6,
    tierId: 'litigation-armored',
    tierRoman: 'VI',
    tierName: 'Litigation-Armored',
    title: 'Litigation War Room',
    actId: 'act-d',
    route: '/litigation/',
  }),
]);

export interface LegallasActSpec {
  readonly id: LegallasActId;
  readonly questId: string;
  readonly label: string;
  readonly shortTitle: string;
  readonly title: string;
  readonly xp: number;
  readonly wings: readonly AtelierWingId[];
  readonly tiers: readonly AtelierTierId[];
  readonly routes: readonly string[];
  readonly summary: string;
}

export const LEGALLAS_FOUR_ACTS: readonly LegallasActSpec[] = Object.freeze([
  Object.freeze({
    id: 'act-a',
    questId: 'legallas-act-a',
    label: 'Act A',
    shortTitle: 'Setup & Share',
    title: 'Cloudflare Data Room Setup, PQ Sign-In & Share',
    xp: 140,
    wings: Object.freeze(['wing-vault'] as const),
    tiers: Object.freeze(['operating-vault'] as const),
    routes: Object.freeze(['/adventure/', '/setup/', '/security/'] as const),
    summary: 'Verify Cloudflare /health, enroll Passkey or ML-KEM-768 TOTP strong factor, connect an AI host, and send one role-scoped guest invite.',
  }),
  Object.freeze({
    id: 'act-b',
    questId: 'legallas-act-b',
    label: 'Act B',
    shortTitle: 'Incorporation & 83(b)',
    title: 'Startup Incorporation, Founder Docs & 83(b) Tracker',
    xp: 125,
    wings: Object.freeze(['wing-entity', 'wing-equity', 'wing-ip'] as const),
    tiers: Object.freeze(['blueprint', 'chartered', 'founder-locked'] as const),
    routes: Object.freeze(['/adventure/', '/setup/', '/template/'] as const),
    summary: 'Compare CO vs DE entities, prepare CC0 Founder Docs, and verify the 30-day IRC 83(b) postmark deadline.',
  }),
  Object.freeze({
    id: 'act-c',
    questId: 'legallas-act-c',
    label: 'Act C',
    shortTitle: 'Fundraising & Debt',
    title: 'Fundraising (Angels, VCs, Venture Debt & Deal Rooms)',
    xp: 150,
    wings: Object.freeze(['wing-raise'] as const),
    tiers: Object.freeze(['investor-ready'] as const),
    routes: Object.freeze(['/adventure/', '/rooms/', '/checklist/', '/template/'] as const),
    summary: 'Run Angel, Seed VC, and Venture Debt diligence simulations, track 15-day Form D, and isolate investor deal rooms.',
  }),
  Object.freeze({
    id: 'act-d',
    questId: 'legallas-act-d',
    label: 'Act D',
    shortTitle: 'Litigation War Room',
    title: 'Litigation War Room (Legal Hold, Seal & Counsel Isolation)',
    xp: 165,
    wings: Object.freeze(['wing-shield'] as const),
    tiers: Object.freeze(['litigation-armored'] as const),
    routes: Object.freeze(['/adventure/', '/litigation/', '/hold/', '/chronology/', '/claims/', '/binder/'] as const),
    summary: 'Activate Legal Hold with custodians, seal the SHA-256 manifest, revoke investor links, isolate outside counsel, and enforce No-AI barriers.',
  }),
]);

export interface LegallasTemplateRef {
  readonly id: string;
  readonly filePath: string;
  readonly title: string;
  readonly actId: 'act-b' | 'act-c';
  readonly group: 'founder-docs' | 'fundraising' | 'venture-debt';
  readonly licenceNote: string;
}

/**
 * Compact template references aligned with @colorado-startups/startup-legal-templates@^0.2.2.
 * Exact ID and filePath parity against TEMPLATES is enforced in test/legallas-four-act-game.test.ts.
 */
export const LEGALLAS_ACT_TEMPLATES: readonly LegallasTemplateRef[] = Object.freeze([
  Object.freeze({ id: 'founders/entity-comparison', filePath: 'founders/entity-comparison.md', title: 'Colorado LLC, Colorado C corporation or Delaware C corporation', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/colorado-llc-articles', filePath: 'founders/colorado-llc-articles.md', title: 'Articles of Organization (Colorado LLC)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/colorado-llc-operating-agreement', filePath: 'founders/colorado-llc-operating-agreement.md', title: 'Operating Agreement (Colorado LLC with two or more members)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/colorado-corporation-articles', filePath: 'founders/colorado-corporation-articles.md', title: 'Articles of Incorporation (Colorado corporation)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/colorado-corporation-bylaws', filePath: 'founders/colorado-corporation-bylaws.md', title: 'Bylaws (Colorado corporation)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/delaware-corporation-certificate', filePath: 'founders/delaware-corporation-certificate.md', title: 'Certificate of Incorporation (Delaware corporation)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/delaware-corporation-bylaws', filePath: 'founders/delaware-corporation-bylaws.md', title: 'Bylaws (Delaware corporation)', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/founder-stock-purchase', filePath: 'founders/founder-stock-purchase.md', title: 'Founder Stock Purchase Agreement, with vesting', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/invention-assignment', filePath: 'founders/invention-assignment.md', title: 'Invention Assignment and Confidentiality Agreement', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/initial-board-consent', filePath: 'founders/initial-board-consent.md', title: 'Initial Consent of the Board of Directors', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'founders/section-83b-election', filePath: 'founders/section-83b-election.md', title: 'Section 83(b) Election, with company copy and filing record', actId: 'act-b', group: 'founder-docs', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/safe', filePath: 'raise/safe.md', title: 'Simple Agreement for Future Equity', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/convertible-note', filePath: 'raise/convertible-note.md', title: 'Convertible Promissory Note', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/series-seed-delaware', filePath: 'raise/series-seed-delaware.md', title: 'Series Seed for a Delaware Corporation', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/series-seed-colorado', filePath: 'raise/series-seed-colorado.md', title: 'Series Seed for a Colorado Corporation', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/offering-record', filePath: 'raise/offering-record.md', title: 'Offering Record', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/closing-checklist', filePath: 'raise/closing-checklist.md', title: 'Closing Checklist for a Priced Round or SAFE', actId: 'act-c', group: 'fundraising', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/venture-debt/term-sheet-comparison', filePath: 'raise/venture-debt/term-sheet-comparison.md', title: 'Venture Debt, Equipment Financing & Credit Facility Term Sheet Comparison', actId: 'act-c', group: 'venture-debt', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/venture-debt/board-consent-debt-warrant', filePath: 'raise/venture-debt/board-consent-debt-warrant.md', title: 'Board Consent Approving Venture Debt Facility and Warrant Issuance', actId: 'act-c', group: 'venture-debt', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/venture-debt/subordination-negative-pledge-checklist', filePath: 'raise/venture-debt/subordination-negative-pledge-checklist.md', title: 'Subordination, Negative Pledge & UCC-1 Lien Checklist', actId: 'act-c', group: 'venture-debt', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/venture-debt/debt-covenant-reporting-calendar', filePath: 'raise/venture-debt/debt-covenant-reporting-calendar.md', title: 'Debt Covenant & Lender Reporting Calendar', actId: 'act-c', group: 'venture-debt', licenceNote: 'CC0-1.0' }),
  Object.freeze({ id: 'raise/venture-debt/warrant-coverage-dilution-guide', filePath: 'raise/venture-debt/warrant-coverage-dilution-guide.md', title: 'Venture Debt Warrant Coverage & Dilution Guide', actId: 'act-c', group: 'venture-debt', licenceNote: 'CC0-1.0' }),
]);

export interface ActASetupState {
  readonly healthVerified: boolean;
  readonly pqStrongFactorEnrolled: boolean;
  readonly aiClientConnected: boolean;
  readonly guestInviteCreated: boolean;
}

export interface ActBIncorporationInput {
  readonly entityForm: EntityForm;
  readonly equityGrantDate: string;
  readonly selectedDocIds: readonly string[];
  readonly section83bFiled: boolean;
  readonly starterFoldersReady: number;
}

export interface ActCFundraisingInput {
  readonly track: FundraisingTrack;
  readonly firstSaleDate: string;
  readonly formDFiled: boolean;
  readonly dealRoomIsolated: boolean;
  readonly facilityUsd: number;
  readonly warrantCoveragePct: number;
  readonly preMoneyUsd: number;
  readonly ipLienCarveOutChecked: boolean;
  readonly boardConsentPrepared: boolean;
  readonly covenantCalendarReady: boolean;
  readonly macClauseReviewed: boolean;
}

export interface ActDLitigationInput {
  readonly matterLabel: string;
  readonly legalHoldActive: boolean;
  readonly custodianCount: number;
  readonly manifestSealed: boolean;
  readonly manifestDigest: string;
  readonly activeInvestorInvites: number;
  readonly counselRoomIsolated: boolean;
  readonly noAiBarrierActive: boolean;
}

export type LiveAtelierEndpointKey =
  | 'startupProfile'
  | 'starterFolders'
  | 'hold'
  | 'rooms'
  | 'litigation'
  | 'invites';

export const REQUIRED_LIVE_ENDPOINTS_BY_ACT: Readonly<Record<LegallasActId, readonly LiveAtelierEndpointKey[]>> = Object.freeze({
  'act-a': Object.freeze(['invites'] as const),
  'act-b': Object.freeze(['startupProfile', 'starterFolders'] as const),
  'act-c': Object.freeze(['startupProfile', 'rooms'] as const),
  'act-d': Object.freeze(['hold', 'litigation', 'invites', 'rooms'] as const),
});

export function hasRequiredEndpointsForAct(
  actId: LegallasActId,
  syncedEndpoints: readonly LiveAtelierEndpointKey[],
): boolean {
  const syncedSet = new Set(syncedEndpoints);
  return REQUIRED_LIVE_ENDPOINTS_BY_ACT[actId].every((ep) => syncedSet.has(ep));
}

export interface LegallasGameState {
  readonly activeAct: LegallasActId;
  readonly companyLabel: string;
  readonly roomOrigin: string | null;
  readonly atelierUrl: string | null;
  readonly liveRoomSyncedAt: string | null;
  readonly syncedEndpoints: readonly LiveAtelierEndpointKey[];
  readonly actA: ActASetupState;
  readonly actB: ActBIncorporationInput;
  readonly actC: ActCFundraisingInput;
  readonly actD: ActDLitigationInput;
}

export interface ActBMilestoneEvaluation {
  readonly entityForm: EntityForm;
  readonly entityLabel: string;
  readonly matrixRows: ReadonlyArray<{
    readonly id: string;
    readonly factor: string;
    readonly text: string;
    readonly cites: readonly string[];
  }>;
  readonly requiredDocs: readonly LegallasTemplateRef[];
  readonly section83b: Section83bCalculationResult | null;
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly entityReady: boolean;
  readonly charterDocsReady: boolean;
  readonly ipAnd83bReady: boolean;
  readonly taxLawDisclosure: string;
  readonly deadlineWarning: string;
}

export interface DiligenceAuditStampItem {
  readonly id: string;
  readonly title: string;
  readonly stamp: DiligenceStamp;
  readonly detail: string;
  readonly templatePath?: string;
}

export interface VentureDebtDiligenceResult {
  readonly facilityUsd: number;
  readonly warrantCoveragePct: number;
  readonly preMoneyUsd: number;
  readonly warrantValueUsd: number;
  readonly approxWarrantDilutionPct: number;
  readonly items: readonly DiligenceAuditStampItem[];
  readonly templates: readonly LegallasTemplateRef[];
  readonly arithmeticDisclosure: string;
  readonly investmentAdviceDisclosure: string;
  readonly noInvestorMatchingNotice: string;
}

export interface ActCFundraisingEvaluation {
  readonly track: FundraisingTrack;
  readonly trackLabel: string;
  readonly formDDueDate: string | null;
  readonly formDStatus: DiligenceStamp;
  readonly ventureDebt: VentureDebtDiligenceResult;
  readonly recommendedTemplates: readonly LegallasTemplateRef[];
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly investmentAdviceDisclosure: string;
  readonly noInvestorMatchingNotice: string;
  readonly deadlineWarning: string;
}

export interface DisputeStampItem {
  readonly id: string;
  readonly title: string;
  readonly stamp: DisputeStamp;
  readonly detail: string;
}

export interface ActDLitigationEvaluation {
  readonly matterLabel: string;
  readonly resiliencePct: number;
  readonly items: readonly DisputeStampItem[];
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly privilegeNotice: string;
  readonly preservationNotice: string;
}

export interface ActProgressSummary {
  readonly act: LegallasActSpec;
  readonly stepsDone: number;
  readonly stepsTotal: number;
  readonly readyForLiveXp: boolean;
  readonly questCompleted: boolean;
}

export interface WingProgressSummary {
  readonly wing: AtelierWingSpec;
  readonly status: WingStatus;
}

export interface LegallasCampaignProgress {
  readonly acts: readonly ActProgressSummary[];
  readonly wings: readonly WingProgressSummary[];
  readonly completedActsCount: number;
  readonly totalStepsDone: number;
  readonly totalSteps: number;
  readonly endowedProgressPct: number;
  readonly actB: ActBMilestoneEvaluation;
  readonly actC: ActCFundraisingEvaluation;
  readonly actD: ActDLitigationEvaluation;
}

export const FUNDRAISING_TRACK_LABELS: Readonly<Record<FundraisingTrack, string>> = Object.freeze({
  angel: 'Angels & Angel Groups',
  'seed-vc': 'Pre-Seed / Seed VC',
  'venture-debt': 'Venture Debt Lenders',
});

export function getFounderDocsForEntity(entityForm: EntityForm): readonly LegallasTemplateRef[] {
  const charterPaths =
    entityForm === 'co-llc'
      ? ['founders/colorado-llc-articles.md', 'founders/colorado-llc-operating-agreement.md']
      : entityForm === 'co-corp'
        ? ['founders/colorado-corporation-articles.md', 'founders/colorado-corporation-bylaws.md']
        : ['founders/delaware-corporation-certificate.md', 'founders/delaware-corporation-bylaws.md'];
  const keep = new Set([
    'founders/entity-comparison.md',
    ...charterPaths,
    'founders/founder-stock-purchase.md',
    'founders/invention-assignment.md',
    'founders/initial-board-consent.md',
    'founders/section-83b-election.md',
  ]);
  return LEGALLAS_ACT_TEMPLATES.filter((t) => t.actId === 'act-b' && keep.has(t.filePath));
}

export interface FormDDeadlineResult {
  readonly firstSaleDate: string;
  readonly rawDay15: string;
  readonly dueDate: string;
  readonly shifted: boolean;
  readonly shiftDays: number;
}

function observedFixedHolidayMs(year: number, month: number, day: number): number {
  const dayMs = 86_400_000;
  const ms = Date.UTC(year, month - 1, day);
  const dow = new Date(ms).getUTCDay();
  if (dow === 6) return ms - dayMs;
  if (dow === 0) return ms + dayMs;
  return ms;
}

function nthWeekdayMs(year: number, month: number, weekday: number, nth: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  return Date.UTC(year, month - 1, 1 + offset + (nth - 1) * 7);
}

function lastWeekdayMs(year: number, month: number, weekday: number): number {
  const lastDate = new Date(Date.UTC(year, month, 0));
  const offset = (lastDate.getUTCDay() - weekday + 7) % 7;
  return lastDate.getTime() - offset * 86_400_000;
}

function secFederalHolidaysForYear(year: number): Set<number> {
  // 11 federal public holidays under 5 U.S.C. 6103(a) (excludes D.C.-only Emancipation Day and Inauguration Day).
  return new Set<number>([
    observedFixedHolidayMs(year, 1, 1), // New Year's Day
    nthWeekdayMs(year, 1, 1, 3), // Martin Luther King Jr. Day
    nthWeekdayMs(year, 2, 1, 3), // Washington's Birthday
    lastWeekdayMs(year, 5, 1), // Memorial Day
    observedFixedHolidayMs(year, 6, 19), // Juneteenth
    observedFixedHolidayMs(year, 7, 4), // Independence Day
    nthWeekdayMs(year, 9, 1, 1), // Labor Day
    nthWeekdayMs(year, 10, 1, 2), // Columbus Day
    observedFixedHolidayMs(year, 11, 11), // Veterans Day
    nthWeekdayMs(year, 11, 4, 4), // Thanksgiving Day
    observedFixedHolidayMs(year, 12, 25), // Christmas Day
  ]);
}

function isSecNonBusinessDayMs(ms: number): boolean {
  const dt = new Date(ms);
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return true;
  const year = dt.getUTCFullYear();
  if (secFederalHolidaysForYear(year).has(ms)) return true;
  // Dec 31 observes next year's Jan 1 New Year's Day when Jan 1 falls on Saturday.
  if (dt.getUTCMonth() === 11 && dt.getUTCDate() === 31 && secFederalHolidaysForYear(year + 1).has(ms)) {
    return true;
  }
  return false;
}

/**
 * Computes the 15-day SEC Form D filing deadline, rolling weekends and the 11 federal
 * holidays under 5 U.S.C. 6103(a) forward to the next SEC/EDGAR business day under
 * 17 CFR 230.503(a)(1) (excludes D.C. Emancipation Day Apr 16).
 */
export function calculateFormDDeadline(firstSaleDate: string): FormDDeadlineResult | null {
  const clean = firstSaleDate.trim();
  const startMs = parseIsoDayMs(clean);
  if (startMs === null) return null;
  const rawDay15 = addCalendarDays(clean, FORM_D_DAYS);
  if (!rawDay15) return null;
  const rawMs = parseIsoDayMs(rawDay15);
  if (rawMs === null) return null;
  const dayMs = 86_400_000;
  let dueMs = rawMs;
  while (isSecNonBusinessDayMs(dueMs)) dueMs += dayMs;
  const dueDate = new Date(dueMs).toISOString().slice(0, 10);
  const shiftDays = Math.round((dueMs - rawMs) / dayMs);
  return {
    firstSaleDate: clean,
    rawDay15,
    dueDate,
    shifted: shiftDays > 0,
    shiftDays,
  };
}

export function getCharterDocIdsForEntity(entityForm: EntityForm): readonly string[] {
  if (entityForm === 'co-llc') {
    return ['founders/colorado-llc-articles', 'founders/colorado-llc-operating-agreement'];
  }
  if (entityForm === 'co-corp') {
    return ['founders/colorado-corporation-articles', 'founders/colorado-corporation-bylaws'];
  }
  return ['founders/delaware-corporation-certificate', 'founders/delaware-corporation-bylaws'];
}

export function createBlankLiveLegallasGameState(): LegallasGameState {
  return {
    activeAct: 'act-a',
    companyLabel: 'Live Data Room',
    roomOrigin: null,
    atelierUrl: null,
    liveRoomSyncedAt: null,
    syncedEndpoints: [],
    actA: {
      healthVerified: false,
      pqStrongFactorEnrolled: false,
      aiClientConnected: false,
      guestInviteCreated: false,
    },
    actB: {
      entityForm: 'de-corp',
      equityGrantDate: '',
      selectedDocIds: [],
      section83bFiled: false,
      starterFoldersReady: 0,
    },
    actC: {
      track: 'seed-vc',
      firstSaleDate: '',
      formDFiled: false,
      dealRoomIsolated: false,
      facilityUsd: 0,
      warrantCoveragePct: 0,
      preMoneyUsd: 0,
      ipLienCarveOutChecked: false,
      boardConsentPrepared: false,
      covenantCalendarReady: false,
      macClauseReviewed: false,
    },
    actD: {
      matterLabel: 'Live Matter Room',
      legalHoldActive: false,
      custodianCount: 0,
      manifestSealed: false,
      manifestDigest: '',
      activeInvestorInvites: 0,
      counselRoomIsolated: false,
      noAiBarrierActive: false,
    },
  };
}

export function createSampleLegallasGameState(): LegallasGameState {
  return {
    activeAct: 'act-a',
    companyLabel: SAMPLE_FIXTURE_COMPANY,
    roomOrigin: null,
    atelierUrl: null,
    liveRoomSyncedAt: null,
    syncedEndpoints: [],
    actA: {
      healthVerified: false,
      pqStrongFactorEnrolled: false,
      aiClientConnected: false,
      guestInviteCreated: false,
    },
    actB: {
      entityForm: 'de-corp',
      equityGrantDate: '2026-12-15',
      selectedDocIds: [
        'founders/entity-comparison',
        'founders/delaware-corporation-certificate',
        'founders/founder-stock-purchase',
        'founders/invention-assignment',
      ],
      section83bFiled: false,
      starterFoldersReady: 4,
    },
    actC: {
      track: 'venture-debt',
      firstSaleDate: '2026-12-20',
      formDFiled: false,
      dealRoomIsolated: true,
      facilityUsd: 1_500_000,
      warrantCoveragePct: 12,
      preMoneyUsd: 12_000_000,
      ipLienCarveOutChecked: true,
      boardConsentPrepared: false,
      covenantCalendarReady: false,
      macClauseReviewed: true,
    },
    actD: {
      matterLabel: SAMPLE_FIXTURE_MATTER,
      legalHoldActive: false,
      custodianCount: 3,
      manifestSealed: false,
      manifestDigest: '',
      activeInvestorInvites: 2,
      counselRoomIsolated: false,
      noAiBarrierActive: true,
    },
  };
}

export function evaluateActBIncorporation(input: ActBIncorporationInput): ActBMilestoneEvaluation {
  const formMeta = ENTITY_FORMS.find((f) => f.id === input.entityForm) ?? ENTITY_FORMS[2];
  const matrixRows = ENTITY_MATRIX.map((factor) => ({
    id: factor.id,
    factor: factor.factor,
    text: factor.cells[input.entityForm].text,
    cites: factor.cells[input.entityForm].cites,
  }));
  const requiredDocs = getFounderDocsForEntity(input.entityForm);
  const selectedSet = new Set(input.selectedDocIds);
  const charterDocIds = getCharterDocIdsForEntity(input.entityForm);
  const section83b = input.equityGrantDate.trim()
    ? calculateSection83bDeadline(input.equityGrantDate.trim())
    : null;

  const entityReady = selectedSet.has('founders/entity-comparison') || Boolean(input.entityForm);
  const charterDocsReady = charterDocIds.every((id) => selectedSet.has(id));
  const ipAssigned = selectedSet.has('founders/invention-assignment');
  const clock83bReady = Boolean(section83b) || input.section83bFiled;
  const ipAnd83bReady = ipAssigned && clock83bReady;

  const stepsDone = [
    entityReady,
    charterDocsReady,
    ipAssigned,
    clock83bReady && (input.section83bFiled || selectedSet.has('founders/section-83b-election')),
  ].filter(Boolean).length;

  return {
    entityForm: input.entityForm,
    entityLabel: formMeta.name,
    matrixRows,
    requiredDocs,
    section83b,
    stepsDone,
    stepsTotal: 4,
    entityReady,
    charterDocsReady,
    ipAnd83bReady,
    taxLawDisclosure: PRODUCT_NOTICES.taxLawDisclosure,
    deadlineWarning: PRODUCT_NOTICES.deadlineWarning,
  };
}

export function evaluateVentureDebtDiligence(input: ActCFundraisingInput): VentureDebtDiligenceResult {
  const facilityUsd = Number.isFinite(input.facilityUsd) && input.facilityUsd > 0 ? Math.round(input.facilityUsd) : 0;
  const warrantCoveragePct =
    Number.isFinite(input.warrantCoveragePct) && input.warrantCoveragePct >= 0
      ? Math.min(100, Number(input.warrantCoveragePct.toFixed(2)))
      : 0;
  const preMoneyUsd = Number.isFinite(input.preMoneyUsd) && input.preMoneyUsd > 0 ? Math.round(input.preMoneyUsd) : 0;

  const warrantValueUsd = Math.round(facilityUsd * (warrantCoveragePct / 100));
  const approxWarrantDilutionPct =
    preMoneyUsd > 0 ? Number(((warrantValueUsd / (preMoneyUsd + warrantValueUsd)) * 100).toFixed(3)) : 0;

  const items: DiligenceAuditStampItem[] = [
    {
      id: 'vd-ip-lien',
      title: 'Negative pledge & IP lien carve-out',
      stamp: input.ipLienCarveOutChecked ? 'SEALED' : 'EXPOSED',
      detail: input.ipLienCarveOutChecked
        ? 'Negative pledge and UCC-1 collateral scope reviewed to avoid accidental IP lockup.'
        : 'All-asset or IP lien not yet carved out; lender consent may be required for licensing or exits.',
      templatePath: 'raise/venture-debt/subordination-negative-pledge-checklist.md',
    },
    {
      id: 'vd-warrant-consent',
      title: 'Warrant coverage & board consent',
      stamp: input.boardConsentPrepared ? 'SEALED' : 'GAP',
      detail: input.boardConsentPrepared
        ? `Board consent staged for ${warrantCoveragePct}% warrant coverage (est. value $${warrantValueUsd.toLocaleString('en-US')}).`
        : 'Prepare board consent covering debt draw, warrant issuance, and charter share reserve.',
      templatePath: 'raise/venture-debt/board-consent-debt-warrant.md',
    },
    {
      id: 'vd-covenants',
      title: 'Debt covenant & reporting calendar',
      stamp: input.covenantCalendarReady ? 'SEALED' : 'CLOCK',
      detail: input.covenantCalendarReady
        ? 'Financial reporting, liquidity, and notice deadlines tracked on calendar.'
        : 'Log monthly/quarterly lender reporting deadlines to avoid technical default.',
      templatePath: 'raise/venture-debt/debt-covenant-reporting-calendar.md',
    },
    {
      id: 'vd-mac-room',
      title: 'MAC clause & deal-room privilege separation',
      stamp: input.macClauseReviewed && input.dealRoomIsolated ? 'SEALED' : 'GAP',
      detail:
        input.macClauseReviewed && input.dealRoomIsolated
          ? 'Investor/lender deal room stays isolated and Material Adverse Change wording is flagged for counsel.'
          : 'Confirm investor/lender room privilege isolation and review MAC trigger language with counsel.',
      templatePath: 'raise/venture-debt/term-sheet-comparison.md',
    },
  ];

  const templates = LEGALLAS_ACT_TEMPLATES.filter((t) => t.group === 'venture-debt');

  return {
    facilityUsd,
    warrantCoveragePct,
    preMoneyUsd,
    warrantValueUsd,
    approxWarrantDilutionPct,
    items,
    templates,
    arithmeticDisclosure: PRODUCT_NOTICES.arithmeticDisclosure,
    investmentAdviceDisclosure: PRODUCT_NOTICES.investmentAdviceDisclosure,
    noInvestorMatchingNotice: NO_INVESTOR_MATCHING_NOTICE,
  };
}

export function evaluateActCFundraising(input: ActCFundraisingInput): ActCFundraisingEvaluation {
  const formD = input.firstSaleDate.trim()
    ? calculateFormDDeadline(input.firstSaleDate.trim())
    : null;
  const formDDueDate = formD?.dueDate ?? null;
  const formDStatus: DiligenceStamp = input.formDFiled
    ? 'SEALED'
    : formDDueDate
      ? 'CLOCK'
      : 'GAP';
  const ventureDebt = evaluateVentureDebtDiligence(input);
  const equityTemplates = LEGALLAS_ACT_TEMPLATES.filter((t) => t.group === 'fundraising');
  const recommendedTemplates =
    input.track === 'venture-debt'
      ? ventureDebt.templates
      : input.track === 'seed-vc'
        ? equityTemplates.filter((t) =>
            ['raise/series-seed-delaware', 'raise/series-seed-colorado', 'raise/offering-record', 'raise/closing-checklist'].includes(t.id),
          )
        : equityTemplates.filter((t) =>
            ['raise/safe', 'raise/convertible-note', 'raise/offering-record', 'raise/closing-checklist'].includes(t.id),
          );

  const vdSealedCount = ventureDebt.items.filter((i) => i.stamp === 'SEALED').length;
  const stepsDone = [
    Boolean(input.track),
    input.formDFiled || Boolean(formDDueDate),
    input.dealRoomIsolated,
    input.track === 'venture-debt'
      ? vdSealedCount === ventureDebt.items.length
      : input.boardConsentPrepared && input.covenantCalendarReady,
  ].filter(Boolean).length;

  return {
    track: input.track,
    trackLabel: FUNDRAISING_TRACK_LABELS[input.track],
    formDDueDate,
    formDStatus,
    ventureDebt,
    recommendedTemplates,
    stepsDone,
    stepsTotal: 4,
    investmentAdviceDisclosure: PRODUCT_NOTICES.investmentAdviceDisclosure,
    noInvestorMatchingNotice: NO_INVESTOR_MATCHING_NOTICE,
    deadlineWarning: PRODUCT_NOTICES.deadlineWarning,
  };
}

export function evaluateActDLitigationWarRoom(input: ActDLitigationInput): ActDLitigationEvaluation {
  const holdReady = input.legalHoldActive && input.custodianCount > 0;
  const sealReady = input.manifestSealed && input.manifestDigest.trim().length >= 16;
  const invitesClean = input.activeInvestorInvites === 0;
  const counselIsolated = input.counselRoomIsolated && input.noAiBarrierActive;

  const items: DisputeStampItem[] = [
    {
      id: 'lit-hold',
      title: 'Custodian Legal Hold preservation duty',
      stamp: holdReady ? 'ARMORED' : input.legalHoldActive ? 'WATCH' : 'VULNERABLE',
      detail: holdReady
        ? `Legal Hold active across ${input.custodianCount} custodian(s). Deleting and cleanup stay blocked.`
        : input.legalHoldActive
          ? 'Legal Hold is on, but zero custodians are assigned.'
          : 'Activate Legal Hold and record custodians immediately upon anticipating a dispute.',
    },
    {
      id: 'lit-manifest',
      title: 'SHA-256 manifest seal',
      stamp: sealReady ? 'ARMORED' : 'VULNERABLE',
      detail: sealReady
        ? `Manifest sealed (SHA-256 prefix: ${input.manifestDigest.slice(0, 16)}...).`
        : 'Seal the data-room manifest to snapshot document hashes before review or production.',
    },
    {
      id: 'lit-invites',
      title: 'Investor invite revocation',
      stamp: invitesClean ? 'ARMORED' : 'WATCH',
      detail: invitesClean
        ? 'Zero active investor guest invites remain open.'
        : `${input.activeInvestorInvites} investor invite(s) remain active; revoke before entering War Room posture.`,
    },
    {
      id: 'lit-counsel-noai',
      title: 'Outside counsel matter isolation & No-AI barrier',
      stamp: counselIsolated ? 'ARMORED' : input.noAiBarrierActive ? 'WATCH' : 'VULNERABLE',
      detail: counselIsolated
        ? 'PQ-authenticated counsel matter room isolated and protective-order No-AI barrier enabled.'
        : 'Isolate the outside counsel matter room and keep protective-order No-AI material blocked from indexing.',
    },
  ];

  const stepsDone = [holdReady, sealReady, invitesClean, counselIsolated].filter(Boolean).length;
  const resiliencePct = Math.round((stepsDone / 4) * 100);

  return {
    matterLabel: input.matterLabel.trim() || SAMPLE_FIXTURE_MATTER,
    resiliencePct,
    items,
    stepsDone,
    stepsTotal: 4,
    privilegeNotice: PRIVILEGE_NOTICE_A7,
    preservationNotice: DISPUTE_PRESERVATION_NOTICE_A8,
  };
}

export function computeLegallasCampaignProgress(
  state: LegallasGameState,
  completedQuestIds: ReadonlySet<string>,
): LegallasCampaignProgress {
  const actADone = [
    state.actA.healthVerified,
    state.actA.pqStrongFactorEnrolled,
    state.actA.aiClientConnected,
    state.actA.guestInviteCreated,
  ].filter(Boolean).length;
  const actB = evaluateActBIncorporation(state.actB);
  const actC = evaluateActCFundraising(state.actC);
  const actD = evaluateActDLitigationWarRoom(state.actD);

  const stepsByAct: Record<LegallasActId, { done: number; total: number }> = {
    'act-a': { done: actADone, total: 4 },
    'act-b': { done: actB.stepsDone, total: actB.stepsTotal },
    'act-c': { done: actC.stepsDone, total: actC.stepsTotal },
    'act-d': { done: actD.stepsDone, total: actD.stepsTotal },
  };

  const acts: ActProgressSummary[] = LEGALLAS_FOUR_ACTS.map((act) => {
    const counts = stepsByAct[act.id];
    const questCompleted = completedQuestIds.has(act.questId);
    return {
      act,
      stepsDone: counts.done,
      stepsTotal: counts.total,
      readyForLiveXp: counts.done === counts.total && !questCompleted,
      questCompleted,
    };
  });

  const wings: WingProgressSummary[] = CHAMBERS_ATELIER_WINGS.map((wing) => {
    let status: WingStatus = 'gap';
    if (wing.id === 'wing-vault') {
      status = actADone === 4 ? 'complete' : actADone > 0 ? 'active' : 'gap';
    } else if (wing.id === 'wing-entity') {
      status = actB.entityReady ? 'complete' : 'active';
    } else if (wing.id === 'wing-equity') {
      status = actB.charterDocsReady ? 'complete' : state.actB.selectedDocIds.length > 0 ? 'active' : 'gap';
    } else if (wing.id === 'wing-ip') {
      status = actB.ipAnd83bReady ? 'complete' : state.actB.equityGrantDate ? 'active' : 'gap';
    } else if (wing.id === 'wing-raise') {
      status = actC.stepsDone === actC.stepsTotal ? 'complete' : actC.stepsDone > 0 ? 'active' : 'gap';
    } else {
      status = actD.stepsDone === actD.stepsTotal ? 'complete' : actD.stepsDone > 0 ? 'active' : 'gap';
    }
    return { wing, status };
  });

  const totalStepsDone = acts.reduce((sum, a) => sum + a.stepsDone, 0);
  const totalSteps = acts.reduce((sum, a) => sum + a.stepsTotal, 0);
  const completedActsCount = acts.filter((a) => a.questCompleted).length;
  // Endowed Step 1 mirrors Chambers Atelier (/adventure/): never shows 0%.
  const endowedProgressPct = Math.max(6, Math.round(((totalStepsDone + 1) / (totalSteps + 1)) * 100));

  return {
    acts,
    wings,
    completedActsCount,
    totalStepsDone,
    totalSteps,
    endowedProgressPct,
    actB,
    actC,
    actD,
  };
}

/**
 * Derives the Chambers Atelier origin strictly from an explicit verified Web Worker URL.
 * Never substitutes an MCP Worker URL unless the caller passes explicit same-origin confirmation.
 */
export function deriveAtelierOriginFromUrls(
  webUrl: string | null | undefined,
  mcpUrl?: string | null | undefined,
  opts?: { allowMcpFallback?: boolean },
): { origin: string; atelierUrl: string } | null {
  const candidates = opts?.allowMcpFallback ? [webUrl, mcpUrl] : [webUrl];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.trim()) continue;
    if (!isSafeLiveRoomOrigin(candidate)) continue;
    try {
      const origin = new URL(candidate.trim()).origin;
      return { origin, atelierUrl: `${origin}/adventure/` };
    } catch {
      continue;
    }
  }
  return null;
}

export interface LiveAtelierApiSnapshot {
  readonly startupProfile?: {
    entityType?: unknown;
    election83bFiled?: unknown;
    details?: Record<string, unknown>;
  } | null;
  readonly starterFolders?: {
    folders?: Array<{ guidePresent?: unknown; fileCount?: unknown }>;
  } | null;
  readonly hold?: {
    hold?: unknown;
    custodians?: unknown[];
  } | null;
  readonly rooms?: {
    rooms?: Array<{ kind?: unknown; archivedAt?: unknown }>;
  } | null;
  readonly litigation?: {
    converted?: unknown;
    hold?: { active?: unknown; custodians?: unknown };
    impact?: { matterRooms?: unknown };
  } | null;
  readonly invites?: InvitesListResponse | Record<string, unknown> | null;
}

function flattenCanonicalInvites(raw: unknown): Array<{ role: string; status: string }> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  try {
    const parsed = parseInvitesListResponse(raw);
    if (!parsed) return null;
    return parsed.rooms.flatMap((room) =>
      room.invites.map((inv) => ({ role: inv.role, status: 'active' })),
    );
  } catch {
    return null;
  }
}

export function mergeLiveRoomSnapshot(
  state: LegallasGameState,
  input: {
    wizardState?: LegallasWizardStateSnapshot | null;
    probeResult?: EndpointProbeResult | null;
    configuredMcpUrl?: string | null;
    atelierApi?: LiveAtelierApiSnapshot | null;
    aiClientVerified?: boolean;
    allowMcpAsWebOrigin?: boolean;
    syncedAt?: string;
  },
): LegallasGameState {
  const wizard = input.wizardState ?? null;
  const wizardWebUrl =
    wizard?.deployedResult?.web?.workerUrl ??
    wizard?.deployedResult?.web?.workersDevUrl ??
    null;
  const wizardMcpUrl =
    wizard?.deployedResult?.mcp?.workerUrl ??
    wizard?.deployedResult?.mcp?.workersDevUrl ??
    null;
  const derived = deriveAtelierOriginFromUrls(
    wizardWebUrl,
    wizardMcpUrl ?? input.configuredMcpUrl ?? null,
    { allowMcpFallback: Boolean(input.allowMcpAsWebOrigin) },
  );

  const originChanged = derived?.origin !== undefined && derived.origin !== state.roomOrigin;
  const originCleared = derived === null && (wizardWebUrl !== null || Boolean(input.wizardState));
  const baseState = originChanged || originCleared
    ? {
        ...createBlankLiveLegallasGameState(),
        activeAct: state.activeAct,
      }
    : state;

  const roomOrigin = derived?.origin ?? (originCleared ? null : baseState.roomOrigin);
  const atelierUrl = derived?.atelierUrl ?? (originCleared ? null : baseState.atelierUrl);

  const healthVerified = Boolean(
    (wizard?.webHealth?.ok && wizard?.mcpHealth?.ok) ||
      input.probeResult?.state === 'connected',
  );
  const pqStrongFactorEnrolled = Boolean(
    wizard?.passkeyVerified ||
      wizard?.totpVerified ||
      wizard?.mfaEnforced,
  );
  const aiClientConnected = Boolean(input.aiClientVerified);

  const parsedApiInvites = input.atelierApi?.invites !== undefined && input.atelierApi?.invites !== null
    ? flattenCanonicalInvites(input.atelierApi.invites)
    : null;
  const wizardInvitesFlat = wizard?.invitesList
    ? flattenCanonicalInvites(wizard.invitesList)
    : null;
  const effectiveInvites = parsedApiInvites ?? wizardInvitesFlat;
  const guestInviteCreated = Boolean(
    (effectiveInvites && effectiveInvites.length > 0) || wizard?.lastInviteCreated,
  );

  let entityForm: EntityForm = baseState.actB.entityForm;
  let section83bFiled = baseState.actB.section83bFiled;
  let equityGrantDate = baseState.actB.equityGrantDate;
  let firstSaleDate = baseState.actC.firstSaleDate;
  let formDFiled = baseState.actC.formDFiled;
  let starterFoldersReady = baseState.actB.starterFoldersReady;
  let legalHoldActive = baseState.actD.legalHoldActive;
  let custodianCount = baseState.actD.custodianCount;
  let activeInvestorInvites = baseState.actD.activeInvestorInvites;
  let counselRoomIsolated = baseState.actD.counselRoomIsolated;
  let dealRoomIsolated = baseState.actC.dealRoomIsolated;

  const syncedSet = new Set<LiveAtelierEndpointKey>(
    input.atelierApi ? [] : baseState.syncedEndpoints,
  );

  const profile = input.atelierApi?.startupProfile;
  if (profile) {
    syncedSet.add('startupProfile');
    if (profile.entityType === 'colorado-llc') entityForm = 'co-llc';
    else if (profile.entityType === 'colorado-corporation') entityForm = 'co-corp';
    else if (profile.entityType === 'delaware-c-corporation') entityForm = 'de-corp';
    if (typeof profile.election83bFiled === 'boolean') section83bFiled = profile.election83bFiled;
    if (profile.details && typeof profile.details === 'object') {
      if (typeof profile.details.equityGrantDate === 'string') {
        equityGrantDate = profile.details.equityGrantDate;
      } else if (typeof profile.details.stockPurchaseDate === 'string') {
        equityGrantDate = profile.details.stockPurchaseDate;
      }
      if (typeof profile.details.firstSaleDate === 'string') {
        firstSaleDate = profile.details.firstSaleDate;
      }
      if (typeof profile.details.formDFiled === 'boolean') {
        formDFiled = profile.details.formDFiled;
      }
    }
  }

  const folders = input.atelierApi?.starterFolders?.folders;
  if (Array.isArray(folders)) {
    syncedSet.add('starterFolders');
    starterFoldersReady = folders.filter(
      (f) => Boolean(f.guidePresent) || (typeof f.fileCount === 'number' && f.fileCount > 0),
    ).length;
  }

  const holdApi = input.atelierApi?.hold;
  if (holdApi) {
    syncedSet.add('hold');
    legalHoldActive = Boolean(holdApi.hold);
    if (Array.isArray(holdApi.custodians)) custodianCount = holdApi.custodians.length;
  }

  const litApi = input.atelierApi?.litigation;
  if (litApi) {
    syncedSet.add('litigation');
    if (typeof litApi.hold?.active === 'boolean') legalHoldActive = litApi.hold.active;
    if (typeof litApi.hold?.custodians === 'number') custodianCount = litApi.hold.custodians;
    if (litApi.converted || (typeof litApi.impact?.matterRooms === 'number' && litApi.impact.matterRooms > 0)) {
      counselRoomIsolated = true;
    }
  }

  const roomsApi = input.atelierApi?.rooms?.rooms;
  if (Array.isArray(roomsApi)) {
    syncedSet.add('rooms');
    const activeRooms = roomsApi.filter((r) => r.archivedAt === null || r.archivedAt === undefined);
    if (activeRooms.some((r) => r.kind === 'deal' || r.kind === 'fund' || r.kind === 'investor')) {
      dealRoomIsolated = true;
    }
    if (activeRooms.some((r) => r.kind === 'matter' || r.kind === 'case')) {
      counselRoomIsolated = true;
    }
  }

  if (parsedApiInvites !== null) {
    syncedSet.add('invites');
  }
  if (effectiveInvites !== null) {
    activeInvestorInvites = effectiveInvites.filter(
      (inv) => inv.role === 'investor' && (inv.status === 'active' || inv.status === 'invited'),
    ).length;
  }

  const syncedEndpoints = Array.from(syncedSet);
  return {
    ...baseState,
    roomOrigin,
    atelierUrl,
    liveRoomSyncedAt:
      input.syncedAt ?? (input.atelierApi && syncedEndpoints.length > 0
        ? new Date().toISOString()
        : input.atelierApi
          ? null
          : baseState.liveRoomSyncedAt),
    syncedEndpoints,
    actA: {
      healthVerified,
      pqStrongFactorEnrolled,
      aiClientConnected,
      guestInviteCreated,
    },
    actB: {
      ...baseState.actB,
      entityForm,
      equityGrantDate,
      section83bFiled,
      starterFoldersReady,
    },
    actC: {
      ...baseState.actC,
      firstSaleDate,
      formDFiled,
      dealRoomIsolated,
    },
    actD: {
      ...baseState.actD,
      legalHoldActive,
      custodianCount,
      activeInvestorInvites,
      counselRoomIsolated,
    },
  };
}

export function buildActDeskPrompt(actId: LegallasActId, state: LegallasGameState): string {
  if (actId === 'act-a') {
    return `Act A: Cloudflare Data Room Setup, PQ Sign-In & Share (wing-vault). Health verified: ${state.actA.healthVerified}. Strong factor enrolled: ${state.actA.pqStrongFactorEnrolled}. AI client connected: ${state.actA.aiClientConnected}. Guest invite created: ${state.actA.guestInviteCreated}. Summarize next steps with options and non-lawyer reminders.`;
  }
  if (actId === 'act-b') {
    const evalB = evaluateActBIncorporation(state.actB);
    const due = evalB.section83b?.dueDate ?? 'not scheduled';
    return `Act B: Startup Incorporation, Founder Docs & 83(b) Tracker (wing-entity, wing-equity, wing-ip). Entity: ${evalB.entityLabel}. 83(b) grant date: ${state.actB.equityGrantDate || 'unset'}, due: ${due}. Founder docs selected: ${state.actB.selectedDocIds.length}. List options and sources for my lawyer to review.`;
  }
  if (actId === 'act-c') {
    const evalC = evaluateActCFundraising(state.actC);
    return `Act C: Fundraising (wing-raise). Track: ${evalC.trackLabel}. Form D due: ${evalC.formDDueDate ?? 'unset'}. Venture Debt facility: $${evalC.ventureDebt.facilityUsd.toLocaleString('en-US')}, warrant coverage: ${evalC.ventureDebt.warrantCoveragePct}% (approx dilution ${evalC.ventureDebt.approxWarrantDilutionPct}%). Review diligence gaps without suggesting investors.`;
  }
  const evalD = evaluateActDLitigationWarRoom(state.actD);
  return `Act D: Litigation War Room (wing-shield). Matter: ${evalD.matterLabel}. Legal Hold: ${state.actD.legalHoldActive} (${state.actD.custodianCount} custodians). Manifest sealed: ${state.actD.manifestSealed}. Active investor invites: ${state.actD.activeInvestorInvites}. No-AI barrier: ${state.actD.noAiBarrierActive}. Outline preservation priorities for my lawyer.`;
}
