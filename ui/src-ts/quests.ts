import { createQuestEngine, levelFromXp } from '@colorado-startups/character-kit/app';
import { isBlockedPrcHost } from '@colorado-startups/character-kit/registry';
import type { DeskMode } from './desk.ts';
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
const VALID_ATELIER_WINGS: ReadonlySet<string> = new Set([
  'wing-vault',
  'wing-entity',
  'wing-equity',
  'wing-ip',
  'wing-raise',
  'wing-shield',
]);

function isBlockedIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const [a, b, c, d] = parts.map(Number);
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isBlockedIpv6Inner(rawHost: string): boolean {
  let clean = rawHost.toLowerCase();
  if (clean.includes('%')) return true;
  const lastColon = clean.lastIndexOf(':');
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const tail = clean.slice(lastColon + 1).split('.');
    if (tail.length !== 4 || !tail.every((p) => /^\d{1,3}$/.test(p))) return true;
    const nums = tail.map(Number);
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const hi = ((nums[0]! << 8) | nums[1]!).toString(16);
    const lo = ((nums[2]! << 8) | nums[3]!).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = clean.split('::');
  if (halves.length > 2) return true;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };
  let s: number[] | null = null;
  if (halves.length === 1) {
    const full = parsePart(halves[0]!);
    s = full && full.length === 8 ? full : null;
  } else {
    const left = parsePart(halves[0]!);
    const right = parsePart(halves[1]!);
    if (left && right && left.length + right.length < 8) {
      s = [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
    }
  }
  if (!s) return true;
  const isUnspecified = s.every((x) => x === 0);
  const isLoopback = s.slice(0, 7).every((x) => x === 0) && s[7] === 1;
  const isMulticast = (s[0]! & 0xff00) === 0xff00;
  const isUla = (s[0]! & 0xfe00) === 0xfc00;
  const isLinkLocal = (s[0]! & 0xffc0) === 0xfe80;
  const isSiteLocal = (s[0]! & 0xffc0) === 0xfec0;
  const isDoc = s[0] === 0x2001 && s[1] === 0x0db8;
  const isNat64 =
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0 && s[3] === 0 && s[4] === 0 && s[5] === 0) ||
    (s[0] === 0x0064 && s[1] === 0xff9b && s[2] === 0x0001);
  const isV4Mapped = s.slice(0, 5).every((x) => x === 0) && s[5] === 0xffff;
  const isV4Compat = s.slice(0, 6).every((x) => x === 0) && !isUnspecified && !isLoopback;
  const mappedHost = `${(s[6]! >> 8) & 0xff}.${s[6]! & 0xff}.${(s[7]! >> 8) & 0xff}.${s[7]! & 0xff}`;
  return (
    isUnspecified ||
    isLoopback ||
    isMulticast ||
    isUla ||
    isLinkLocal ||
    isSiteLocal ||
    isDoc ||
    isNat64 ||
    ((isV4Mapped || isV4Compat) && isBlockedIpv4(mappedHost))
  );
}

/** Validates a public HTTPS room origin (rejects http, credentials, placeholders, private/loopback, and PRC hosts). */
export function isSafeLiveRoomOrigin(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  if (!clean) return false;
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (
      code <= 32 ||
      code === 127 ||
      code === 34 ||
      code === 39 ||
      code === 92 ||
      code === 96 ||
      code === 36
    ) {
      return false;
    }
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      !host ||
      host === 'example.com' ||
      host.endsWith('.example.com') ||
      host.endsWith('.example') ||
      host.includes('.example.') ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    if (host.startsWith('[') && host.endsWith(']')) {
      if (isBlockedIpv6Inner(host.slice(1, -1))) return false;
    } else if (isBlockedIpv4(host)) {
      return false;
    }
    if (isBlockedPrcHost(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isVerifiedQuestEvidence(evidence: string): boolean {
  if (typeof evidence !== 'string') return false;
  const trimmed = evidence.trim();
  if (LIVE_DESK_EVIDENCE_RE.test(trimmed)) {
    return true;
  }
  const handoffMatch = LIVE_HANDOFF_EVIDENCE_RE.exec(trimmed);
  if (handoffMatch) {
    return handoffMatch[1] !== handoffMatch[2];
  }
  const roomMatch = LIVE_ROOM_EVIDENCE_RE.exec(trimmed);
  if (roomMatch) {
    const wings = roomMatch[3]!.split(',');
    const urlPart = roomMatch[4]!;
    return wings.length > 0 && wings.every((w) => VALID_ATELIER_WINGS.has(w)) && isSafeLiveRoomOrigin(urlPart);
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
      if (
        !input.hasLiveIpc ||
        !input.isUnlocked ||
        input.mode !== 'live' ||
        !input.roomVerified ||
        !Array.isArray(input.wings) ||
        input.wings.length === 0 ||
        !input.wings.every((w) => VALID_ATELIER_WINGS.has(w)) ||
        !isSafeLiveRoomOrigin(input.roomUrl)
      ) {
        return noop();
      }
      const quest = definitions.find(
        (q) => q.characterSlug === input.characterSlug && q.act === input.act && !engine.isCompleted(q.id),
      );
      if (!quest) return noop();
      const origin = new URL(input.roomUrl.trim()).origin;
      const evidence = `live-room:${input.characterSlug}:${input.act}:${input.wings.join(',')}:${origin}`;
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
