// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type QuestTrigger = 'desk_turn' | 'handoff_complete';

export interface SampleQuest {
  readonly id: string;
  readonly title: string;
  readonly xp: number;
  readonly trigger: QuestTrigger;
}

export const NPC_PROP_IDS = [
  'ocarina',
  'ledger',
  'astrolabe',
  'staff',
  'spyglass',
  'scroll',
  'trident',
  'prism',
  'scales',
  'coin',
  'prism_lens',
  'zoetrope',
  'tuning_fork',
  'cittern',
  'speaking_horn',
] as const;

export type NpcPropId = (typeof NPC_PROP_IDS)[number];

export interface CharacterStageConfig {
  readonly model: string;
  readonly poster: string;
  readonly prop: NpcPropId;
  readonly baseYaw?: number;
  readonly cameraY?: number;
  readonly cameraZ?: number;
  readonly lookY?: number;
  readonly questBadge?: string;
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
  readonly stage: CharacterStageConfig;
  readonly systemPrompt: string;
  readonly sampleQuests: readonly SampleQuest[];
  readonly sampleReplies: Readonly<Record<string, string>>;
  readonly handoffTargets: readonly string[];
}

export interface RosterManifest {
  readonly schemaVersion: string;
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

export const ROSTER_MANIFEST: RosterManifest = Object.freeze(RAW_MANIFEST);
export const CHARACTERS: readonly CharacterDefinition[] = Object.freeze(RAW_MANIFEST.characters);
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
