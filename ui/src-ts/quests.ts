import { createQuestEngine, levelFromXp } from '@colorado-startups/character-kit/app';
import {
  createSiteQuestCatalog,
  isMlDsa65Supported,
  ML_DSA_65_ALGORITHM,
  SITE_QUEST_SCHEMA_ID,
  validateSiteQuestCatalog,
  verifyQuestEvidence,
  type QuestEvidenceErrorCode,
  type QuestEvidenceKeyring,
  type SiteQuestCatalog,
  type SiteQuestCatalogInput,
  type SiteQuestDefinition,
  type VerifyQuestEvidenceOptions,
  type VerifyQuestEvidenceResult,
} from '@colorado-startups/character-kit/game/site-quests';
import type { DeskMode } from './desk.ts';
import { hasUnsafeUrlChars, isBlockedHostname } from './url-safety.ts';
import type {
  AtelierTierId,
  AtelierWingId,
  LegallasActId,
  QuestTrigger,
  UiRosterManifest,
} from './types.ts';

export {
  createSiteQuestCatalog,
  isMlDsa65Supported,
  ML_DSA_65_ALGORITHM,
  SITE_QUEST_SCHEMA_ID,
  validateSiteQuestCatalog,
  verifyQuestEvidence,
  type QuestEvidenceErrorCode,
  type QuestEvidenceKeyring,
  type SiteQuestCatalog,
  type SiteQuestCatalogInput,
  type SiteQuestDefinition,
  type VerifyQuestEvidenceOptions,
  type VerifyQuestEvidenceResult,
};

export const DEFAULT_XP_PER_LEVEL = 500;
export const MAX_QUEST_EVIDENCE_LEN = 160;
export const MAX_PERSISTED_QUEST_ENTRIES = 100;
export const DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE = 'colympus';
export const SIGNED_EVIDENCE_PREFIX = 'signed-evidence:ml-dsa-65:';

export interface PersistedQuestCompletion {
  readonly completedAt: string;
  readonly evidence: string;
}

export interface PersistedQuestProgress {
  completed: Record<string, PersistedQuestCompletion>;
}

export interface IndexedQuest {
  readonly id: string;
  readonly siteQuestId: string;
  readonly characterSlug: string;
  readonly title: string;
  readonly xp: number;
  readonly trigger: QuestTrigger;
  readonly siteQuest?: SiteQuestDefinition;
  readonly act?: LegallasActId;
  readonly actLabel?: string;
  readonly atelierWings?: readonly AtelierWingId[];
  readonly atelierTiers?: readonly AtelierTierId[];
  readonly atelierRoute?: string;
  readonly summary?: string;
}

export interface QuestProgressSnapshot {
  readonly endowedXp: number;
  readonly earnedXp: number;
  readonly totalXp: number;
  readonly level: number;
  readonly xpPerLevel: number;
  readonly completedCount: number;
  readonly totalQuests: number;
  readonly completed: Record<string, { questId: string; completedAt: string; evidence: string }>;
}

export interface QuestAdvanceResult {
  readonly awarded: boolean;
  readonly questId: string | null;
  readonly questTitle: string | null;
  readonly xpDelta: number;
  readonly snapshot: QuestProgressSnapshot;
}

export interface LiveDeskQuestInput {
  readonly characterSlug: string;
  readonly provider: DeskMode;
  readonly model: string;
  readonly isUnlocked: boolean;
  readonly hasLiveIpc: boolean;
  readonly reply: string;
  readonly completedAt?: string;
}

export interface CompletedHandoffQuestInput {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly status: 'pending' | 'completed';
  readonly originMode: 'sample' | 'live';
  readonly currentMode: DeskMode;
  readonly fromUnlocked: boolean;
  readonly toUnlocked: boolean;
  readonly hasLiveIpc: boolean;
  readonly completedAt?: string;
}

export interface LiveRoomActQuestInput {
  readonly characterSlug: string;
  readonly act: LegallasActId;
  readonly roomUrl: string;
  readonly wings: readonly AtelierWingId[];
  readonly mode: 'sample' | 'live';
  readonly isUnlocked: boolean;
  readonly hasLiveIpc: boolean;
  readonly roomVerified: boolean;
  readonly completedAt?: string;
}

export type SignedQuestRejectionCode =
  | QuestEvidenceErrorCode
  | 'DEMO_MODE'
  | 'SAMPLE_MODE'
  | 'NO_IPC'
  | 'LOCKED'
  | 'UNSUPPORTED_CRYPTO'
  | 'QUEST_NOT_FOUND'
  | 'EVIDENCE_TOO_LONG';

export interface SignedQuestEvidenceInput {
  readonly token: string;
  readonly keyring: QuestEvidenceKeyring;
  readonly mode: 'sample' | 'live';
  readonly isUnlocked: boolean | ((characterSlug: string) => boolean);
  readonly hasLiveIpc: boolean;
  readonly expectedAud?: string | readonly string[];
  readonly expectedIss?: string | readonly string[];
  readonly expectedSub?: string;
  readonly expectedQuestId?: string;
  readonly nowSeconds?: number;
  readonly clockSkewSeconds?: number;
  readonly maxTokenBytes?: number;
  readonly maxLifetimeSeconds?: number;
  readonly completedAt?: string;
}

export interface SignedQuestAdvanceResult extends QuestAdvanceResult {
  readonly verified: boolean;
  readonly verificationCode?: SignedQuestRejectionCode;
  readonly verificationMessage?: string;
  readonly issuer?: string;
  readonly kid?: string;
}

export interface ParsedSignedQuestEvidenceReceipt {
  readonly algorithm: 'ml-dsa-65';
  readonly questId: string;
  readonly kid: string;
  readonly tokenDigest16: string;
  readonly issuer: string;
}

export interface ColympusQuestController {
  readonly definitions: readonly IndexedQuest[];
  readonly siteQuestCatalog: SiteQuestCatalog;
  setDemoMode(isDemo: boolean): void;
  recordLiveDeskTurn(input: LiveDeskQuestInput): QuestAdvanceResult;
  recordCompletedHandoff(input: CompletedHandoffQuestInput): QuestAdvanceResult;
  recordLiveRoomAct(input: LiveRoomActQuestInput): QuestAdvanceResult;
  recordSignedQuestEvidence(input: SignedQuestEvidenceInput): Promise<SignedQuestAdvanceResult>;
  filterCompleted(
    completed?: Record<string, { completedAt?: string; evidence?: string }>,
  ): PersistedQuestProgress;
  replaceCompleted(
    completed?: Record<string, { completedAt?: string; evidence?: string }>,
  ): QuestProgressSnapshot;
  snapshot(): QuestProgressSnapshot;
  toPersisted(): PersistedQuestProgress;
}

const LIVE_DESK_EVIDENCE_RE =
  /^live-desk:[a-z0-9][a-z0-9_-]{0,63}:(ollama_local|anthropic|openai|gemini|openrouter):\S.*$/;
const LIVE_HANDOFF_EVIDENCE_RE =
  /^live-handoff:([a-z0-9][a-z0-9_-]{0,63})->([a-z0-9][a-z0-9_-]{0,63}):\S.*$/;
const LIVE_ROOM_EVIDENCE_RE =
  /^live-room:([a-z0-9][a-z0-9_-]{0,63}):(act-[abcd]):(wing-[a-z]+(?:,wing-[a-z]+)*):(https:\/\/\S+)$/;
const SIGNED_EVIDENCE_RECEIPT_RE =
  /^signed-evidence:ml-dsa-65:([a-z][a-z0-9_]{1,63}):([A-Za-z0-9_-]{1,64}):([0-9a-f]{16})@([a-z][a-z0-9._:-]{0,127})$/;
const CANONICAL_LEGALLAS_ACT_WINGS: Readonly<Record<LegallasActId, string>> = {
  'act-a': 'wing-vault',
  'act-b': 'wing-entity,wing-equity,wing-ip',
  'act-c': 'wing-raise',
  'act-d': 'wing-shield',
};

export function toSiteQuestId(localQuestId: string): string {
  return localQuestId.trim().toLowerCase().replaceAll('-', '_');
}

function isSafeEvidenceIssuer(issuer: string): boolean {
  if (!issuer || /\s/.test(issuer)) return false;
  const lower = issuer.toLowerCase();
  const segments = lower.split(':');
  if (segments.some((seg) => seg.length === 0)) return false;
  for (const seg of segments) {
    if (
      seg === 'sample' ||
      seg.startsWith('sample.') ||
      seg.startsWith('sample-') ||
      seg.startsWith('sample_') ||
      seg === 'localhost'
    ) {
      return false;
    }
    if (seg.includes('.') || /^\d+(?:\.\d+){3}$/.test(seg)) {
      if (isBlockedHostname(seg) !== null) {
        return false;
      }
    }
  }
  return true;
}

export function parseSignedQuestEvidenceReceipt(
  evidence: string,
): ParsedSignedQuestEvidenceReceipt | null {
  if (typeof evidence !== 'string') return null;
  const trimmed = evidence.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUEST_EVIDENCE_LEN) return null;
  const match = SIGNED_EVIDENCE_RECEIPT_RE.exec(trimmed);
  if (!match) return null;
  const questId = match[1]!;
  const kid = match[2]!;
  const tokenDigest16 = match[3]!;
  const issuer = match[4]!;
  if (!isSafeEvidenceIssuer(issuer)) return null;
  return {
    algorithm: 'ml-dsa-65',
    questId,
    kid,
    tokenDigest16,
    issuer,
  };
}

export function formatSignedQuestEvidenceReceipt(
  parts: Omit<ParsedSignedQuestEvidenceReceipt, 'algorithm'>,
): string | null {
  const formatted = `${SIGNED_EVIDENCE_PREFIX}${parts.questId}:${parts.kid}:${parts.tokenDigest16}@${parts.issuer}`;
  if (formatted.length > MAX_QUEST_EVIDENCE_LEN) return null;
  return parseSignedQuestEvidenceReceipt(formatted) ? formatted : null;
}

/** Validates a public HTTPS room origin (rejects http, non-443 ports, credentials, paths/queries, placeholders, private/loopback, and PRC hosts). */
export function isSafeLiveRoomOrigin(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  if (!clean || hasUnsafeUrlChars(clean)) return false;
  try {
    const parsed = new URL(clean);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname ||
      (parsed.port !== '' && parsed.port !== '443')
    ) {
      return false;
    }
    return isBlockedHostname(parsed.hostname) === null;
  } catch {
    return false;
  }
}

function isStrictOriginOnly(raw: string): boolean {
  if (!isSafeLiveRoomOrigin(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.pathname === '/' && parsed.search === '' && parsed.hash === '' && raw === parsed.origin;
  } catch {
    return false;
  }
}

export function isVerifiedQuestEvidence(
  evidence: string,
  catalog?: Pick<SiteQuestCatalog, 'getQuest'>,
): boolean {
  if (typeof evidence !== 'string') return false;
  const trimmed = evidence.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUEST_EVIDENCE_LEN) return false;
  if (LIVE_DESK_EVIDENCE_RE.test(trimmed)) {
    return true;
  }
  const handoffMatch = LIVE_HANDOFF_EVIDENCE_RE.exec(trimmed);
  if (handoffMatch) {
    return handoffMatch[1] !== handoffMatch[2];
  }
  const roomMatch = LIVE_ROOM_EVIDENCE_RE.exec(trimmed);
  if (roomMatch) {
    const slug = roomMatch[1]!;
    const act = roomMatch[2] as LegallasActId;
    const wingsKey = roomMatch[3]!;
    const urlPart = roomMatch[4]!;
    return (
      slug === 'legallas' &&
      CANONICAL_LEGALLAS_ACT_WINGS[act] === wingsKey &&
      isStrictOriginOnly(urlPart)
    );
  }
  const signedReceipt = parseSignedQuestEvidenceReceipt(trimmed);
  if (signedReceipt) {
    if (!catalog) return true;
    const quest = catalog.getQuest(signedReceipt.questId);
    if (!quest || quest.verification !== 'signed_evidence') return false;
    if (quest.evidenceIssuers && !quest.evidenceIssuers.includes(signedReceipt.issuer)) {
      return false;
    }
    return true;
  }
  return false;
}

export function buildColympusSiteQuestCatalog(manifest: UiRosterManifest): SiteQuestCatalog {
  const localQuests = extractQuestDefinitions(manifest);
  const bySlug = new Map(manifest.characters.map((c) => [c.slug, c]));
  if (manifest.siteQuests !== undefined) {
    if (manifest.siteQuestSchema !== SITE_QUEST_SCHEMA_ID) {
      throw new TypeError(
        `manifest.siteQuestSchema must equal "${SITE_QUEST_SCHEMA_ID}"`,
      );
    }
    const catalog = createSiteQuestCatalog(manifest.siteQuests);
    if (catalog.quests.length !== localQuests.length) {
      throw new TypeError(
        `siteQuests count (${catalog.quests.length}) does not match local quest count (${localQuests.length})`,
      );
    }
    for (const local of localQuests) {
      const sq = catalog.getQuest(local.siteQuestId);
      const character = bySlug.get(local.characterSlug);
      if (!sq) {
        throw new TypeError(`siteQuests missing entry "${local.siteQuestId}" for "${local.id}"`);
      }
      const issuers = new Set(sq.evidenceIssuers ?? []);
      const heroIssuer = `${local.characterSlug}.coloradostartups.org`;
      const rootIssuer = 'coloradostartups.org';
      if (
        sq.title !== local.title ||
        sq.xp !== local.xp ||
        sq.keeper !== (character?.name ?? local.characterSlug) ||
        sq.keeperSlug !== local.characterSlug ||
        sq.category !== local.trigger ||
        sq.verification !== 'signed_evidence' ||
        sq.guestSyncable !== false ||
        !issuers.has(heroIssuer) ||
        !issuers.has(rootIssuer)
      ) {
        throw new TypeError(
          `siteQuests entry "${local.siteQuestId}" drifted from local quest "${local.id}"`,
        );
      }
    }
    return catalog;
  }

  const syntheticInput: SiteQuestCatalogInput = {
    schema: SITE_QUEST_SCHEMA_ID,
    version: 1,
    storageKey: 'colympus_site_quests_v1',
    quests: localQuests.map((q) => {
      const character = bySlug.get(q.characterSlug);
      return {
        id: q.siteQuestId,
        title: q.title,
        description: q.summary || q.title,
        category: q.trigger,
        keeper: character?.name || q.characterSlug,
        keeperSlug: q.characterSlug,
        href: q.atelierRoute || '/colympus/',
        anchor: `#${q.id}`,
        verification: 'signed_evidence',
        guestSyncable: false,
        optional: false,
        xp: q.xp,
        evidenceIssuers: [`${q.characterSlug}.coloradostartups.org`, 'coloradostartups.org'],
      };
    }),
  };
  return createSiteQuestCatalog(syntheticInput);
}

export function extractQuestDefinitions(manifest: UiRosterManifest): IndexedQuest[] {
  const out: IndexedQuest[] = [];
  for (const character of manifest.characters) {
    character.sampleQuests.forEach((quest, idx) => {
      const trigger: QuestTrigger =
        quest.trigger === 'desk_turn' ||
        quest.trigger === 'handoff_complete' ||
        quest.trigger === 'room_act'
          ? quest.trigger
          : idx === 0
            ? 'desk_turn'
            : 'handoff_complete';
      out.push({
        id: quest.id,
        siteQuestId: toSiteQuestId(quest.id),
        characterSlug: character.slug,
        title: quest.title,
        xp: quest.xp,
        trigger,
        ...(quest.act ? { act: quest.act } : {}),
        ...(quest.actLabel ? { actLabel: quest.actLabel } : {}),
        ...(quest.atelierWings ? { atelierWings: quest.atelierWings } : {}),
        ...(quest.atelierTiers ? { atelierTiers: quest.atelierTiers } : {}),
        ...(quest.atelierRoute ? { atelierRoute: quest.atelierRoute } : {}),
        ...(quest.summary ? { summary: quest.summary } : {}),
      });
    });
  }
  return out;
}

export const LEGACY_QUEST_ID_MAP: Readonly<Record<string, string>> = {
  'resourzeus-q1': 'knowstor-q1',
  'resourzeus-q2': 'knowstor-q2',
  'legallas-q1': 'legallas-act-a',
  'legallas-q2': 'legallas-act-b',
};

export function createColympusQuestController(opts: {
  manifest: UiRosterManifest;
  initialCompleted?: Record<string, { completedAt?: string; evidence?: string }>;
  xpPerLevel?: number;
  onProgressChange?: (
    persisted: PersistedQuestProgress,
    snapshot: QuestProgressSnapshot,
    completedCharacterSlug?: string,
  ) => void;
}): ColympusQuestController {
  const siteQuestCatalog = buildColympusSiteQuestCatalog(opts.manifest);
  const definitions: IndexedQuest[] = extractQuestDefinitions(opts.manifest).map((q) => {
    const siteQuest = siteQuestCatalog.getQuest(q.siteQuestId);
    return siteQuest ? { ...q, siteQuest } : q;
  });
  const localIdBySiteQuestId = new Map<string, string>(
    definitions.map((q) => [q.siteQuestId, q.id]),
  );
  const rawXpPerLevel = opts.xpPerLevel ?? opts.manifest.xpPerLevel ?? DEFAULT_XP_PER_LEVEL;
  const xpPerLevel =
    Number.isFinite(rawXpPerLevel) && rawXpPerLevel > 0 ? rawXpPerLevel : DEFAULT_XP_PER_LEVEL;
  const endowedXp =
    Number.isFinite(opts.manifest.endowedXp) && opts.manifest.endowedXp >= 0
      ? opts.manifest.endowedXp
      : 0;

  const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
  const sanitizeCompletedEntries = (
    raw?: Record<string, { completedAt?: string; evidence?: string }>,
  ): Record<string, { completedAt?: string; evidence?: string }> => {
    const out: Record<string, { completedAt?: string; evidence?: string }> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      let count = 0;
      for (const [questId, entry] of Object.entries(raw)) {
        if (count >= MAX_PERSISTED_QUEST_ENTRIES) break;
        if (forbiddenKeys.has(questId)) continue;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.evidence !== 'string') continue;
        const trimmedEvidence = entry.evidence.trim();
        if (!isVerifiedQuestEvidence(trimmedEvidence, siteQuestCatalog)) continue;
        const legacyMapped = Object.hasOwn(LEGACY_QUEST_ID_MAP, questId)
          ? LEGACY_QUEST_ID_MAP[questId]!
          : questId;
        const targetId = localIdBySiteQuestId.get(legacyMapped) ?? legacyMapped;
        const signedReceipt = parseSignedQuestEvidenceReceipt(trimmedEvidence);
        if (signedReceipt && signedReceipt.questId !== toSiteQuestId(targetId)) {
          continue;
        }
        if (targetId !== questId && Object.hasOwn(out, targetId)) continue;
        const isNewEntry = !Object.hasOwn(out, targetId);
        out[targetId] = {
          completedAt: typeof entry.completedAt === 'string' ? entry.completedAt : undefined,
          evidence: trimmedEvidence,
        };
        if (isNewEntry) count += 1;
      }
    }
    return out;
  };

  let demoMode = false;
  let engine = createQuestEngine(
    definitions.map((q) => ({ id: q.id, xp: q.xp })),
    {
      xpPerLevel,
      demoMode,
      completed: sanitizeCompletedEntries(opts.initialCompleted),
    },
  );

  const snapshot = (): QuestProgressSnapshot => {
    const snap = engine.snapshot();
    const earnedXp = snap.xp;
    const totalXp = endowedXp + earnedXp;
    return {
      endowedXp,
      earnedXp,
      totalXp,
      level: levelFromXp(totalXp, xpPerLevel),
      xpPerLevel,
      completedCount: snap.completedCount,
      totalQuests: snap.totalQuests,
      completed: snap.completed,
    };
  };

  const toPersisted = (): PersistedQuestProgress => {
    const completed: Record<string, PersistedQuestCompletion> = {};
    for (const [questId, entry] of Object.entries(engine.snapshot().completed)) {
      completed[questId] = {
        completedAt: entry.completedAt,
        evidence: entry.evidence,
      };
    }
    return { completed };
  };

  const noop = (): QuestAdvanceResult => ({
    awarded: false,
    questId: null,
    questTitle: null,
    xpDelta: 0,
    snapshot: snapshot(),
  });

  const completeQuest = (
    quest: IndexedQuest | undefined,
    evidence: string,
    completedAt?: string,
  ): QuestAdvanceResult => {
    if (engine.snapshot().demoMode || !quest) return noop();
    const cleanEvidence = evidence.trim();
    if (
      cleanEvidence.length > MAX_QUEST_EVIDENCE_LEN ||
      !isVerifiedQuestEvidence(cleanEvidence, siteQuestCatalog)
    ) {
      return noop();
    }

    const result = engine.completeQuest(quest.id, cleanEvidence, completedAt);
    const nextSnap = snapshot();
    if (!result.newlyCompleted) {
      return {
        awarded: false,
        questId: quest.id,
        questTitle: quest.title,
        xpDelta: 0,
        snapshot: nextSnap,
      };
    }
    opts.onProgressChange?.(toPersisted(), nextSnap, quest.characterSlug);
    return {
      awarded: true,
      questId: quest.id,
      questTitle: quest.title,
      xpDelta: quest.xp,
      snapshot: nextSnap,
    };
  };

  const completeNext = (
    characterSlug: string,
    trigger: QuestTrigger,
    evidence: string,
    completedAt?: string,
  ): QuestAdvanceResult => {
    if (engine.snapshot().demoMode) return noop();
    const quest = definitions.find(
      (q) => q.characterSlug === characterSlug && q.trigger === trigger && !engine.isCompleted(q.id),
    );
    return completeQuest(quest, evidence, completedAt);
  };

  const signedReject = (
    code: SignedQuestRejectionCode,
    message: string,
  ): SignedQuestAdvanceResult => ({
    ...noop(),
    verified: false,
    verificationCode: code,
    verificationMessage: message,
  });

  return {
    definitions,
    siteQuestCatalog,
    setDemoMode(isDemo: boolean): void {
      demoMode = isDemo;
      engine.setDemoMode(isDemo);
    },
    recordLiveDeskTurn(input: LiveDeskQuestInput): QuestAdvanceResult {
      if (
        !input.hasLiveIpc ||
        !input.isUnlocked ||
        input.provider === 'sample' ||
        typeof input.reply !== 'string' ||
        input.reply.trim().length === 0
      ) {
        return noop();
      }
      const model = (input.model.trim() || 'default').slice(0, 80);
      const evidence = `live-desk:${input.characterSlug}:${input.provider}:${model}`;
      return completeNext(input.characterSlug, 'desk_turn', evidence, input.completedAt);
    },
    recordCompletedHandoff(input: CompletedHandoffQuestInput): QuestAdvanceResult {
      if (
        !input.hasLiveIpc ||
        input.status !== 'completed' ||
        input.originMode !== 'live' ||
        input.currentMode === 'sample' ||
        !input.fromUnlocked ||
        !input.toUnlocked ||
        !input.from ||
        !input.to ||
        input.from === input.to
      ) {
        return noop();
      }
      const handoffId = input.id.trim().slice(0, 64);
      const evidence = `live-handoff:${input.from}->${input.to}:${handoffId}`;
      return completeNext(input.to, 'handoff_complete', evidence, input.completedAt);
    },
    recordLiveRoomAct(input: LiveRoomActQuestInput): QuestAdvanceResult {
      const expectedWings = CANONICAL_LEGALLAS_ACT_WINGS[input.act];
      if (
        !input.hasLiveIpc ||
        !input.isUnlocked ||
        input.mode !== 'live' ||
        !input.roomVerified ||
        input.characterSlug !== 'legallas' ||
        !Array.isArray(input.wings) ||
        input.wings.join(',') !== expectedWings ||
        !isSafeLiveRoomOrigin(input.roomUrl)
      ) {
        return noop();
      }
      const quest = definitions.find(
        (q) => q.characterSlug === input.characterSlug && q.act === input.act && !engine.isCompleted(q.id),
      );
      if (!quest) return noop();
      const origin = new URL(input.roomUrl.trim()).origin;
      const evidence = `live-room:${input.characterSlug}:${input.act}:${expectedWings}:${origin}`;
      if (evidence.length > MAX_QUEST_EVIDENCE_LEN || !isVerifiedQuestEvidence(evidence, siteQuestCatalog)) {
        return noop();
      }
      return completeQuest(quest, evidence, input.completedAt);
    },
    async recordSignedQuestEvidence(input: SignedQuestEvidenceInput): Promise<SignedQuestAdvanceResult> {
      if (engine.snapshot().demoMode) {
        return signedReject('DEMO_MODE', 'Signed evidence cannot award XP while Demo/Sample Mode is active');
      }
      if (input.mode !== 'live') {
        return signedReject('SAMPLE_MODE', 'Signed evidence cannot award XP in Sample Mode');
      }
      if (!input.hasLiveIpc) {
        return signedReject('NO_IPC', 'Signed evidence requires a live IPC session');
      }
      if (typeof input.isUnlocked === 'boolean' && !input.isUnlocked) {
        return signedReject('LOCKED', 'Character desk is locked');
      }
      if (!isMlDsa65Supported()) {
        return signedReject('UNSUPPORTED_CRYPTO', 'WebCrypto ML-DSA-65 is unavailable in this runtime');
      }

      const verifyOptions: VerifyQuestEvidenceOptions = {
        catalog: siteQuestCatalog,
        expectedAud: input.expectedAud ?? DEFAULT_COLYMPUS_EVIDENCE_AUDIENCE,
        ...(input.expectedIss !== undefined ? { expectedIss: input.expectedIss } : {}),
        ...(input.expectedSub !== undefined ? { expectedSub: input.expectedSub } : {}),
        ...(input.expectedQuestId !== undefined
          ? { expectedQuestId: toSiteQuestId(input.expectedQuestId) }
          : {}),
        ...(input.nowSeconds !== undefined ? { nowSeconds: input.nowSeconds } : {}),
        ...(input.clockSkewSeconds !== undefined ? { clockSkewSeconds: input.clockSkewSeconds } : {}),
        ...(input.maxTokenBytes !== undefined ? { maxTokenBytes: input.maxTokenBytes } : {}),
        ...(input.maxLifetimeSeconds !== undefined ? { maxLifetimeSeconds: input.maxLifetimeSeconds } : {}),
      };

      let verified: VerifyQuestEvidenceResult;
      try {
        verified = await verifyQuestEvidence(input.token, input.keyring, verifyOptions);
      } catch (err) {
        return signedReject(
          'UNSUPPORTED_CRYPTO',
          err instanceof Error ? err.message : 'ML-DSA-65 verification failed',
        );
      }
      if (!verified.ok) {
        return signedReject(verified.code, verified.message);
      }

      // Re-check Demo/Sample Mode after async verification to prevent TOCTOU XP grants.
      if (engine.snapshot().demoMode) {
        return signedReject('DEMO_MODE', 'Demo/Sample Mode activated before verification completed');
      }

      const quest = definitions.find(
        (q) => q.siteQuestId === verified.claims.quest_id || q.id === verified.claims.quest_id,
      );
      if (!quest) {
        return signedReject('QUEST_NOT_FOUND', `Unknown Colympus quest "${verified.claims.quest_id}"`);
      }
      if (typeof input.isUnlocked === 'function' && !input.isUnlocked(quest.characterSlug)) {
        return signedReject('LOCKED', `Character desk "${quest.characterSlug}" is locked`);
      }

      let tokenDigest16: string;
      try {
        const subtle = globalThis.crypto?.subtle;
        if (!subtle) {
          return signedReject('UNSUPPORTED_CRYPTO', 'WebCrypto SHA-256 is unavailable in this runtime');
        }
        const digest = await subtle.digest('SHA-256', new TextEncoder().encode(input.token));
        tokenDigest16 = Array.from(new Uint8Array(digest).subarray(0, 8))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch (err) {
        return signedReject(
          'UNSUPPORTED_CRYPTO',
          err instanceof Error ? err.message : 'SHA-256 digest failed',
        );
      }

      // Re-check Demo/Sample Mode and unlock state after async digest before persisting completion.
      if (engine.snapshot().demoMode) {
        return signedReject('DEMO_MODE', 'Demo/Sample Mode activated before receipt recording completed');
      }
      if (typeof input.isUnlocked === 'function' && !input.isUnlocked(quest.characterSlug)) {
        return signedReject('LOCKED', `Character desk "${quest.characterSlug}" is locked`);
      }

      const receipt = formatSignedQuestEvidenceReceipt({
        questId: verified.claims.quest_id,
        kid: verified.kid,
        tokenDigest16,
        issuer: verified.claims.iss,
      });
      if (!receipt || !isVerifiedQuestEvidence(receipt, siteQuestCatalog)) {
        return signedReject(
          'EVIDENCE_TOO_LONG',
          'Signed evidence receipt exceeds MAX_QUEST_EVIDENCE_LEN or failed validation',
        );
      }

      const res = completeQuest(quest, receipt, input.completedAt);
      return {
        ...res,
        verified: true,
        issuer: verified.claims.iss,
        kid: verified.kid,
      };
    },
    filterCompleted(
      completed?: Record<string, { completedAt?: string; evidence?: string }>,
    ): PersistedQuestProgress {
      const tempEngine = createQuestEngine(
        definitions.map((q) => ({ id: q.id, xp: q.xp })),
        {
          xpPerLevel,
          demoMode,
          completed: sanitizeCompletedEntries(completed),
        },
      );
      const out: Record<string, PersistedQuestCompletion> = {};
      for (const [questId, entry] of Object.entries(tempEngine.snapshot().completed)) {
        out[questId] = {
          completedAt: entry.completedAt,
          evidence: entry.evidence,
        };
      }
      return { completed: out };
    },
    replaceCompleted(
      completed?: Record<string, { completedAt?: string; evidence?: string }>,
    ): QuestProgressSnapshot {
      engine = createQuestEngine(
        definitions.map((q) => ({ id: q.id, xp: q.xp })),
        {
          xpPerLevel,
          demoMode,
          completed: sanitizeCompletedEntries(completed),
        },
      );
      return snapshot();
    },
    snapshot,
    toPersisted,
  };
}

export function formatXpBadgeText(snapshot: QuestProgressSnapshot): string {
  return `${snapshot.totalXp} XP · Level ${snapshot.level} · ${snapshot.completedCount}/${snapshot.totalQuests} Quests`;
}

export function renderXpBadge(el: HTMLElement | null, snapshot: QuestProgressSnapshot): void {
  if (!el) return;
  el.textContent = formatXpBadgeText(snapshot);
  el.title = `Endowed ${snapshot.endowedXp} XP + Live earned ${snapshot.earnedXp} XP (${snapshot.xpPerLevel} XP per level)`;
  el.dataset.xp = String(snapshot.totalXp);
  el.dataset.level = String(snapshot.level);
  el.dataset.completedQuests = String(snapshot.completedCount);
}
