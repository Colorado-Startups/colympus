import type { CharacterKitIpc, EntitlementSnapshot } from '@colorado-startups/character-kit/app';
import {
  NPC_PROP_IDS,
  type NpcPropId,
  type ValidatedCharacterNpc,
} from '@colorado-startups/character-kit/game/character-npc';
import type { SiteQuestCatalogInput } from '@colorado-startups/character-kit/game/site-quests';
import type { NonDuplicatingDomainBoundary } from '@colorado-startups/character-kit/worker/federation';

export type QuestTrigger = 'desk_turn' | 'handoff_complete' | 'room_act';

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
  readonly trigger?: QuestTrigger;
  readonly act?: LegallasActId;
  readonly actLabel?: string;
  readonly atelierWings?: readonly AtelierWingId[];
  readonly atelierTiers?: readonly AtelierTierId[];
  readonly atelierRoute?: string;
  readonly summary?: string;
}

export { NPC_PROP_IDS, type NpcPropId, type ValidatedCharacterNpc };

export type NpcMovementMode = 'greeting' | 'dance' | 'battle';
export type NpcClipRef = string | readonly string[];
export type NpcMovementsMap = Partial<Readonly<Record<NpcMovementMode, NpcClipRef>>>;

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
  readonly npc?: ValidatedCharacterNpc;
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

export interface UiCharacter {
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

export interface UiRosterManifest {
  readonly schemaVersion: string;
  readonly characterNpcSchema?: string;
  readonly siteQuestSchema?: string;
  readonly siteQuests?: SiteQuestCatalogInput;
  readonly featuredOssClientId: string;
  readonly endowedXp: number;
  readonly xpPerLevel?: number;
  readonly characters: readonly UiCharacter[];
}

export interface StoreAdapterHooks {
  mount(context: {
    container: HTMLElement;
    ipc: CharacterKitIpc;
    onEntitlementsChange: (snapshot: EntitlementSnapshot) => void;
    getActiveSlug: () => string;
  }): Promise<EntitlementSnapshot | null>;
}

declare global {
  var __TAURI__:
    | {
        core?: {
          invoke?: (...args: unknown[]) => unknown;
        };
      }
    | undefined;
  interface Window {
    __COLYMPUS_STORE_ADAPTER__?: StoreAdapterHooks;
    webkitSpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: ((ev: { error?: string; message?: string }) => void) | null;
      onend?: (() => void) | null;
      start(): void;
    };
    SpeechRecognition?: Window['webkitSpeechRecognition'];
  }
}
