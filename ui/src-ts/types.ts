import type { CharacterKitIpc, EntitlementSnapshot } from '@colorado-startups/character-kit/app';

export type QuestTrigger = 'desk_turn' | 'handoff_complete';

export interface SampleQuest {
  readonly id: string;
  readonly title: string;
  readonly xp: number;
  readonly trigger?: QuestTrigger;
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

export interface UiCharacter {
  readonly slug: string;
  readonly name: string;
  readonly title: string;
  readonly role: string;
  readonly domain: string;
  readonly avatar: string;
  readonly stage: CharacterStageConfig;
  readonly systemPrompt: string;
  readonly sampleQuests: readonly SampleQuest[];
  readonly sampleReplies: Readonly<Record<string, string>>;
  readonly handoffTargets: readonly string[];
}

export interface UiRosterManifest {
  readonly schemaVersion: string;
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
