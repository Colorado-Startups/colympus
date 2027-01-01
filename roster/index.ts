// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHARACTER_NPC_DEFAULTS,
  CHARACTER_NPC_SCHEMA_ID,
  CHARACTER_NPC_SCHEMA_VERSION,
  createCharacterNpcCatalog,
  isNpcPropId,
  NPC_PROP_IDS,
  validateCharacterNpc,
  type CharacterNpcCatalog,
  type NpcPropId,
  type ValidatedCharacterNpc,
} from '@colorado-startups/character-kit/game/character-npc';
import {
  createSiteQuestCatalog,
  SITE_QUEST_SCHEMA_ID,
  validateSiteQuestCatalog,
  type SiteQuestCatalog,
  type SiteQuestCatalogInput,
  type SiteQuestDefinition,
} from '@colorado-startups/character-kit/game/site-quests';
import {
  NON_DUPLICATING_DOMAIN_API_BOUNDARIES,
  type NonDuplicatingDomainBoundary,
} from '@colorado-startups/character-kit/worker/federation';

export {
  CHARACTER_NPC_DEFAULTS,
  CHARACTER_NPC_SCHEMA_ID,
  CHARACTER_NPC_SCHEMA_VERSION,
  createCharacterNpcCatalog,
  createSiteQuestCatalog,
  isNpcPropId,
  NPC_PROP_IDS,
  SITE_QUEST_SCHEMA_ID,
  validateCharacterNpc,
  validateSiteQuestCatalog,
  type CharacterNpcCatalog,
  type NpcPropId,
  type SiteQuestCatalog,
  type SiteQuestCatalogInput,
  type SiteQuestDefinition,
  type ValidatedCharacterNpc,
};

export type QuestTrigger = 'desk_turn' | 'handoff_complete' | 'room_act';

export type NpcMovementMode = 'greeting' | 'dance' | 'battle';
export type NpcClipRef = string | readonly string[];
export type NpcMovementsMap = Partial<Readonly<Record<NpcMovementMode, NpcClipRef>>>;
const VALID_MOVEMENT_MODES = new Set<string>(['greeting', 'dance', 'battle']);

export type LegallasActId = 'act-a' | 'act-b' | 'act-c' | 'act-d';

export type AtelierWingId =
  | 'wing-vault'
  | 'wing-entity'
  | 'wing-equity'
  | 'wing-ip'
  | 'wing-raise'
  | 'wing-shield';

export type AtelierTierId =
  | 'blueprint'
  | 'chartered'
  | 'founder-locked'
  | 'operating-vault'
  | 'investor-ready'
  | 'litigation-armored';

export interface SampleQuest {
  readonly id: string;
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

export interface CharacterStageConfig {
  readonly model: string;
  readonly poster: string;
  readonly prop: NpcPropId;
  readonly baseYaw?: number;
  readonly cameraY?: number;
  readonly cameraZ?: number;
  readonly lookY?: number;
  readonly questBadge?: string;
  readonly defaultMovement?: NpcMovementMode;
  readonly movements?: NpcMovementsMap;
  readonly npc: ValidatedCharacterNpc;
}

export interface CreativeHeroConfig {
  readonly modelId: string;
  readonly licenceId: string;
  readonly licenceClass: 'unrestricted' | 'revenue-capped' | 'use-restricted';
  readonly licenceVersion?: string;
  readonly revenueCapUsd: number | null;
  readonly vramGoalGb: number;
  readonly estModelGib: number;
  readonly miniGameName: string;
  readonly aiLabelRequired?: boolean;
  readonly attributionRequired?: boolean;
  readonly licensePinRequired?: boolean;
  readonly voiceCloningOptIn?: boolean;
  readonly disclosureText: string;
}

export interface CharacterCompositionTarget {
  readonly slug: string;
  readonly boundary: NonDuplicatingDomainBoundary;
  readonly defaultSlot: string;
}

export interface CharacterCompositionConfig {
  readonly role: 'site_host';
  readonly defaultTargets: readonly CharacterCompositionTarget[];
}

export interface CharacterDefinition {
  readonly slug: string;
  readonly name: string;
  readonly title: string;
  readonly role: string;
  readonly domain: string;
  readonly avatar: string;
  readonly wing?: 'hall' | 'creative_terrace';
  readonly runtime?: 'cloudflare' | 'crusoe-l40s';
  readonly creative?: CreativeHeroConfig;
  readonly composition?: CharacterCompositionConfig;
  readonly stage: CharacterStageConfig;
  readonly systemPrompt: string;
  readonly sampleQuests: readonly SampleQuest[];
  readonly sampleReplies: Readonly<Record<string, string>>;
  readonly handoffTargets: readonly string[];
}

export interface RosterManifest {
  readonly schemaVersion: string;
  readonly characterNpcSchema: typeof CHARACTER_NPC_SCHEMA_ID;
  readonly siteQuestSchema: typeof SITE_QUEST_SCHEMA_ID;
  readonly siteQuests: SiteQuestCatalogInput;
  readonly featuredOssClientId: string;
  readonly endowedXp: number;
  readonly xpPerLevel: number;
  readonly characters: readonly CharacterDefinition[];
}

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const CANDIDATE_LOCAL = join(MODULE_DIR, 'characters.json');
const ROSTER_PATH = existsSync(CANDIDATE_LOCAL)
  ? CANDIDATE_LOCAL
  : join(MODULE_DIR, '..', 'roster', 'characters.json');
const RAW_MANIFEST = JSON.parse(readFileSync(ROSTER_PATH, 'utf8')) as RosterManifest;

if (RAW_MANIFEST.characterNpcSchema !== CHARACTER_NPC_SCHEMA_ID) {
  throw new TypeError(
    `roster/characters.json characterNpcSchema must equal "${CHARACTER_NPC_SCHEMA_ID}"`,
  );
}

const npcCatalog = createCharacterNpcCatalog(
  RAW_MANIFEST.characters.map((entry) => entry.stage.npc),
);

for (const entry of RAW_MANIFEST.characters) {
  if (entry.stage.npc?.slug !== entry.slug) {
    throw new TypeError(`stage.npc.slug must match character slug "${entry.slug}"`);
  }
  const npc = npcCatalog.getNpc(entry.slug);
  if (!npc) {
    throw new TypeError(`Missing validated stage.npc entry for "${entry.slug}"`);
  }
  const st = entry.stage;
  if (
    npc.slug !== entry.slug ||
    npc.modelUrl !== st.model ||
    npc.posterSrc !== st.poster ||
    npc.prop !== st.prop ||
    npc.baseYaw !== (st.baseYaw ?? CHARACTER_NPC_DEFAULTS.baseYaw) ||
    npc.cameraY !== (st.cameraY ?? CHARACTER_NPC_DEFAULTS.cameraY) ||
    npc.cameraZ !== (st.cameraZ ?? CHARACTER_NPC_DEFAULTS.cameraZ)
  ) {
    throw new TypeError(`stage.npc metadata drifted from stage fields for "${entry.slug}"`);
  }
  if (st.defaultMovement !== undefined && !VALID_MOVEMENT_MODES.has(st.defaultMovement)) {
    throw new TypeError(`stage.defaultMovement "${String(st.defaultMovement)}" invalid for "${entry.slug}"`);
  }
  if (st.movements !== undefined) {
    if (!st.movements || typeof st.movements !== 'object' || Array.isArray(st.movements)) {
      throw new TypeError(`stage.movements must be an object for "${entry.slug}"`);
    }
    for (const [mode, ref] of Object.entries(st.movements)) {
      if (!VALID_MOVEMENT_MODES.has(mode)) {
        throw new TypeError(`stage.movements key "${mode}" invalid for "${entry.slug}"`);
      }
      const list = Array.isArray(ref) ? ref : [ref];
      if (list.length === 0 || list.some((name) => typeof name !== 'string' || !name.trim())) {
        throw new TypeError(`stage.movements.${mode} must contain non-empty clip name(s) for "${entry.slug}"`);
      }
    }
  }
}

if (RAW_MANIFEST.siteQuestSchema !== SITE_QUEST_SCHEMA_ID) {
  throw new TypeError(
    `roster/characters.json siteQuestSchema must equal "${SITE_QUEST_SCHEMA_ID}"`,
  );
}

const siteQuestCatalog = createSiteQuestCatalog(RAW_MANIFEST.siteQuests);
const expectedSiteQuestCount = RAW_MANIFEST.characters.reduce(
  (sum, entry) => sum + entry.sampleQuests.length,
  0,
);
if (siteQuestCatalog.quests.length !== expectedSiteQuestCount) {
  throw new TypeError(
    `siteQuests count (${siteQuestCatalog.quests.length}) drifted from sampleQuests count (${expectedSiteQuestCount})`,
  );
}

for (const entry of RAW_MANIFEST.characters) {
  const heroIssuer = `${entry.slug}.coloradostartups.org`;
  const rootIssuer = 'coloradostartups.org';
  for (const sampleQuest of entry.sampleQuests) {
    const siteQuestId = sampleQuest.id.replaceAll('-', '_');
    const sq = siteQuestCatalog.getQuest(siteQuestId);
    if (!sq) {
      throw new TypeError(`Missing siteQuests entry "${siteQuestId}" for "${sampleQuest.id}"`);
    }
    const issuers = new Set(sq.evidenceIssuers ?? []);
    if (
      sq.title !== sampleQuest.title ||
      sq.xp !== sampleQuest.xp ||
      sq.keeper !== entry.name ||
      sq.keeperSlug !== entry.slug ||
      sq.category !== sampleQuest.trigger ||
      sq.verification !== 'signed_evidence' ||
      sq.guestSyncable !== false ||
      !issuers.has(heroIssuer) ||
      !issuers.has(rootIssuer)
    ) {
      throw new TypeError(`siteQuests entry "${siteQuestId}" drifted from sampleQuests "${sampleQuest.id}"`);
    }
  }
}

const VALID_ROSTER_SLUGS = new Set(RAW_MANIFEST.characters.map((entry) => entry.slug));
const VALID_BOUNDARIES = new Set<string>(NON_DUPLICATING_DOMAIN_API_BOUNDARIES);
for (const entry of RAW_MANIFEST.characters) {
  if (!entry.composition) continue;
  if (entry.composition.role !== 'site_host') {
    throw new TypeError(`composition.role must be "site_host" for "${entry.slug}"`);
  }
  const seenTargets = new Set<string>();
  for (const target of entry.composition.defaultTargets) {
    if (!VALID_ROSTER_SLUGS.has(target.slug)) {
      throw new TypeError(`composition target "${target.slug}" for "${entry.slug}" is not in roster`);
    }
    if (!VALID_BOUNDARIES.has(target.boundary)) {
      throw new TypeError(`composition boundary "${target.boundary}" for "${entry.slug}" -> "${target.slug}" is invalid`);
    }
    if (!target.defaultSlot || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(target.defaultSlot)) {
      throw new TypeError(`composition defaultSlot "${target.defaultSlot}" for "${entry.slug}" -> "${target.slug}" is invalid`);
    }
    if (seenTargets.has(target.slug)) {
      throw new TypeError(`composition target "${target.slug}" is duplicated for "${entry.slug}"`);
    }
    seenTargets.add(target.slug);
  }
}

export const ROSTER_MANIFEST: RosterManifest = Object.freeze(RAW_MANIFEST);
export const CHARACTERS: readonly CharacterDefinition[] = Object.freeze(RAW_MANIFEST.characters);
export const CHARACTER_NPC_CATALOG: CharacterNpcCatalog = npcCatalog;
export const SITE_QUEST_CATALOG: SiteQuestCatalog = siteQuestCatalog;
export const FEATURED_OSS_CLIENT_ID = RAW_MANIFEST.featuredOssClientId;
export const ENDOWED_XP = RAW_MANIFEST.endowedXp;
export const XP_PER_LEVEL = RAW_MANIFEST.xpPerLevel;

export function getCharacterBySlug(slug: string): CharacterDefinition | null {
  const clean = String(slug || '').trim().toLowerCase();
  return CHARACTERS.find((entry) => entry.slug === clean) ?? null;
}

export function getSampleReply(slug: string, prompt: string): string {
  const char = getCharacterBySlug(slug);
  if (!char) {
    return 'Select a Colympus teammate to preview Sample Mode.';
  }
  const cleanPrompt = String(prompt || '').trim();
  if (cleanPrompt && Object.hasOwn(char.sampleReplies, cleanPrompt)) {
    return char.sampleReplies[cleanPrompt];
  }
  return char.sampleReplies.default ?? `${char.name} is ready in Sample Mode.`;
}
