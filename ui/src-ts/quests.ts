import { createQuestEngine, levelFromXp } from '@colorado-startups/character-kit/app';
import type { DeskMode } from './desk.ts';
import { hasUnsafeUrlChars, isBlockedHostname } from './url-safety.ts';
import type {
  AtelierTierId,
  AtelierWingId,
  LegallasActId,
  QuestTrigger,
  UiRosterManifest,
} from './types.ts';

export const DEFAULT_XP_PER_LEVEL = 500;
export const MAX_QUEST_EVIDENCE_LEN = 160;
export const MAX_PERSISTED_QUEST_ENTRIES = 100;

export interface PersistedQuestCompletion {
  readonly completedAt: string;
  readonly evidence: string;
}

export interface PersistedQuestProgress {
  completed: Record<string, PersistedQuestCompletion>;
}

export interface IndexedQuest {
  readonly id: string;
  readonly characterSlug: string;
  readonly title: string;
  readonly xp: number;
  readonly trigger: QuestTrigger;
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

export interface ColympusQuestController {
  readonly definitions: readonly IndexedQuest[];
  setDemoMode(isDemo: boolean): void;
  recordLiveDeskTurn(input: LiveDeskQuestInput): QuestAdvanceResult;
  recordCompletedHandoff(input: CompletedHandoffQuestInput): QuestAdvanceResult;
  recordLiveRoomAct(input: LiveRoomActQuestInput): QuestAdvanceResult;
  snapshot(): QuestProgressSnapshot;
  toPersisted(): PersistedQuestProgress;
}

const LIVE_DESK_EVIDENCE_RE =
  /^live-desk:[a-z0-9][a-z0-9_-]{0,63}:(ollama_local|anthropic|openai|gemini|openrouter):\S.*$/;
const LIVE_HANDOFF_EVIDENCE_RE =
  /^live-handoff:([a-z0-9][a-z0-9_-]{0,63})->([a-z0-9][a-z0-9_-]{0,63}):\S.*$/;
const LIVE_ROOM_EVIDENCE_RE =
  /^live-room:([a-z0-9][a-z0-9_-]{0,63}):(act-[abcd]):(wing-[a-z]+(?:,wing-[a-z]+)*):(https:\/\/\S+)$/;
const CANONICAL_LEGALLAS_ACT_WINGS: Readonly<Record<LegallasActId, string>> = {
  'act-a': 'wing-vault',
  'act-b': 'wing-entity,wing-equity,wing-ip',
  'act-c': 'wing-raise',
  'act-d': 'wing-shield',
};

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

export function isVerifiedQuestEvidence(evidence: string): boolean {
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
  return false;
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
  onProgressChange?: (persisted: PersistedQuestProgress, snapshot: QuestProgressSnapshot) => void;
}): ColympusQuestController {
  const definitions = extractQuestDefinitions(opts.manifest);
  const rawXpPerLevel = opts.xpPerLevel ?? opts.manifest.xpPerLevel ?? DEFAULT_XP_PER_LEVEL;
  const xpPerLevel =
    Number.isFinite(rawXpPerLevel) && rawXpPerLevel > 0 ? rawXpPerLevel : DEFAULT_XP_PER_LEVEL;
  const endowedXp =
    Number.isFinite(opts.manifest.endowedXp) && opts.manifest.endowedXp >= 0
      ? opts.manifest.endowedXp
      : 0;

  const sanitizedInitial: Record<string, { completedAt?: string; evidence?: string }> = {};
  if (opts.initialCompleted && typeof opts.initialCompleted === 'object' && !Array.isArray(opts.initialCompleted)) {
    for (const [questId, entry] of Object.entries(opts.initialCompleted)) {
      if (entry && typeof entry === 'object' && typeof entry.evidence === 'string' && isVerifiedQuestEvidence(entry.evidence)) {
        const targetId = Object.hasOwn(LEGACY_QUEST_ID_MAP, questId) ? LEGACY_QUEST_ID_MAP[questId]! : questId;
        if (targetId !== questId && Object.hasOwn(sanitizedInitial, targetId)) continue;
        sanitizedInitial[targetId] = {
          completedAt: typeof entry.completedAt === 'string' ? entry.completedAt : undefined,
          evidence: entry.evidence.trim().slice(0, MAX_QUEST_EVIDENCE_LEN),
        };
      }
    }
  }

  const engine = createQuestEngine(
    definitions.map((q) => ({ id: q.id, xp: q.xp })),
    {
      xpPerLevel,
      demoMode: false,
      completed: sanitizedInitial,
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
    const cleanEvidence = evidence.trim().slice(0, MAX_QUEST_EVIDENCE_LEN);
    if (!isVerifiedQuestEvidence(cleanEvidence)) return noop();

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
    opts.onProgressChange?.(toPersisted(), nextSnap);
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

  return {
    definitions,
    setDemoMode(isDemo: boolean): void {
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
      const model = input.model.trim() || 'default';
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
      const evidence = `live-handoff:${input.from}->${input.to}:${input.id}`;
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
      if (evidence.length > MAX_QUEST_EVIDENCE_LEN || !isVerifiedQuestEvidence(evidence)) {
        return noop();
      }
      return completeQuest(quest, evidence, input.completedAt);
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
