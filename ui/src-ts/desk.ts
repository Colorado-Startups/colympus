import type { CharacterKitIpc, DeskChatRequest, DeskProvider } from '@colorado-startups/character-kit/app';
import { formatProbeSummary, type EndpointProbeResult } from './probe.ts';
import type { UiCharacter } from './types.ts';

type DeskMessage = DeskChatRequest['messages'][number];
export type DeskMode = 'sample' | DeskProvider;

export interface LiveDeskTurnResult {
  readonly characterSlug: string;
  readonly provider: DeskProvider;
  readonly model: string;
  readonly reply: string;
  readonly usageTokens?: number | null;
}

export interface DeskController {
  setCharacter(character: UiCharacter): void;
  setUnlocked(unlocked: boolean): void;
  setConnectionStatus(result: EndpointProbeResult | null): void;
  loadPrompt(text: string): void;
  getMode(): DeskMode;
}

interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
}

const MAX_TRANSCRIPT_ENTRIES = 40;
const MAX_LIVE_MESSAGES = 24;
const MAX_NATIVE_PROMPT_BYTES = 32768;
const MAX_HISTORY_MSG_BYTES = 16000;
const UTF8_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).length;
}

export function clipHistoryContent(text: string, maxBytes = MAX_HISTORY_MSG_BYTES): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const suffix = '... [truncated for follow-up history]';
  const budget = Math.max(0, maxBytes - utf8ByteLength(suffix));
  let used = 0;
  let out = '';
  for (const ch of text) {
    const chBytes = UTF8_ENCODER.encode(ch).length;
    if (used + chBytes > budget) break;
    out += ch;
    used += chBytes;
  }
  return `${out}${suffix}`;
}

export const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<DeskProvider, string>> = {
  ollama_local: 'llama3.2',
  anthropic: 'claude-sonnet-4-5',
  openai: 'gpt-5-mini',
  gemini: 'gemini-2.5-flash',
  openrouter: 'anthropic/claude-sonnet-4.5',
};

export function resolveModelForProvider(
  mode: DeskMode,
  customModels: ReadonlyMap<DeskProvider, string>,
): string {
  if (mode === 'sample') {
    return DEFAULT_MODEL_BY_PROVIDER.ollama_local;
  }
  return customModels.get(mode) ?? DEFAULT_MODEL_BY_PROVIDER[mode];
}

const KEY_BY_PROVIDER: Partial<Record<DeskProvider, string>> = {
  anthropic: 'anthropic_api_key',
  openai: 'openai_api_key',
  gemini: 'gemini_api_key',
  openrouter: 'openrouter_api_key',
};

export const CLOUD_PRIVACY_POLICY_URL = 'https://coloradostartups.org/privacy';

export const CLOUD_PROVIDER_DISCLOSURES: Readonly<
  Record<Exclude<DeskProvider, 'ollama_local'>, { name: string; host: string; forwardsToModelProvider?: boolean }>
> = {
  anthropic: { name: 'Anthropic', host: 'api.anthropic.com' },
  openai: { name: 'OpenAI', host: 'api.openai.com' },
  gemini: { name: 'Google Gemini', host: 'generativelanguage.googleapis.com' },
  openrouter: { name: 'OpenRouter', host: 'openrouter.ai', forwardsToModelProvider: true },
};

function isCloudProvider(mode: DeskMode): mode is Exclude<DeskProvider, 'ollama_local'> {
  return Object.hasOwn(CLOUD_PROVIDER_DISCLOSURES, mode);
}

export function getSpeechRecognitionCtor(
  win?: Pick<Window, 'SpeechRecognition' | 'webkitSpeechRecognition'>,
): Window['SpeechRecognition'] | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function appendBubble(transcript: HTMLElement, role: 'user' | 'assistant', text: string): void {
  const bubble = document.createElement('div');
  bubble.className = role === 'user' ? 'bubble bubble-user' : 'bubble';
  bubble.textContent = text;
  transcript.appendChild(bubble);
  transcript.scrollTop = transcript.scrollHeight;
}

function getSampleReply(character: UiCharacter, prompt: string): string {
  const clean = prompt.trim();
  if (clean && Object.hasOwn(character.sampleReplies, clean)) {
    return character.sampleReplies[clean];
  }
  return character.sampleReplies.default ?? `${character.name} is ready in Sample Mode.`;
}

export interface DeskPersistedState {
  provider: DeskMode;
  customModelsByProvider: Record<string, string>;
  consentedProviders: DeskProvider[];
  draftsBySlug: Record<string, string>;
}

export function initDesk(opts: {
  ipc: CharacterKitIpc | null;
  initialCharacter: UiCharacter;
  initialUnlocked: boolean;
  initialState?: Partial<DeskPersistedState>;
  onStateChange?: (state: DeskPersistedState) => void;
  onLiveTurnComplete?: (turn: LiveDeskTurnResult) => void;
}): DeskController {
  let activeCharacter = opts.initialCharacter;
  let isUnlocked = opts.initialUnlocked;
  let lastReply = getSampleReply(activeCharacter, '');

  const transcriptsBySlug = new Map<string, TranscriptEntry[]>();
  const draftsBySlug = new Map<string, string>();
  const liveHistoryByScope = new Map<string, DeskMessage[]>();
  const consentedProviders = new Set<DeskProvider>();
  const customModelsByProvider = new Map<DeskProvider, string>();

  if (opts.initialState?.draftsBySlug) {
    for (const [slug, text] of Object.entries(opts.initialState.draftsBySlug)) {
      if (slug && text.trim()) draftsBySlug.set(slug, text);
    }
  }
  if (opts.initialState?.consentedProviders) {
    for (const provider of opts.initialState.consentedProviders) {
      if (isCloudProvider(provider)) consentedProviders.add(provider);
    }
  }
  if (opts.initialState?.customModelsByProvider) {
    for (const [provider, model] of Object.entries(opts.initialState.customModelsByProvider)) {
      const clean = model.trim();
      if (provider !== 'sample' && clean) {
        customModelsByProvider.set(provider as DeskProvider, clean);
      }
    }
  }

  const providerSelect = document.getElementById('deskProviderSelect') as HTMLSelectElement;
  const modelInput = document.getElementById('deskModelInput') as HTMLInputElement;
  const consentBox = document.getElementById('byokConsentBox') as HTMLElement;
  const consentCopy = document.getElementById('byokConsentCopy') as HTMLElement | null;
  const consentCheck = document.getElementById('cloudConsentCheck') as HTMLInputElement;
  const consentCheckLabel = document.getElementById('byokConsentCheckLabel') as HTMLElement | null;
  const keyInput = document.getElementById('byokKeyInput') as HTMLInputElement;
  const saveKeyBtn = document.getElementById('saveKeyBtn') as HTMLButtonElement;
  const transcript = document.getElementById('deskTranscript') as HTMLElement;
  const form = document.getElementById('deskForm') as HTMLFormElement;
  const promptInput = document.getElementById('deskPromptInput') as HTMLTextAreaElement;
  const micBtn = document.getElementById('micBtn') as HTMLButtonElement;
  const voiceBtn = document.getElementById('voiceBtn') as HTMLButtonElement;
  const connectionBadge = document.getElementById('deskConnectionBadge') as HTMLElement | null;

  const setConnectionStatus = (result: EndpointProbeResult | null): void => {
    if (!connectionBadge) return;
    if (!result) {
      connectionBadge.dataset.state = 'sample';
      connectionBadge.textContent = 'Sample Mode';
      connectionBadge.title = formatProbeSummary(null);
      return;
    }
    connectionBadge.dataset.state = result.state;
    connectionBadge.textContent = result.label;
    connectionBadge.title = formatProbeSummary(result);
  };

  const ensureTranscript = (character: UiCharacter): TranscriptEntry[] => {
    let entries = transcriptsBySlug.get(character.slug);
    if (!entries) {
      const greeting = getSampleReply(character, '');
      entries = [{ role: 'assistant', text: `${character.name}: ${greeting}` }];
      transcriptsBySlug.set(character.slug, entries);
    }
    return entries;
  };

  const pushTranscript = (character: UiCharacter, role: 'user' | 'assistant', text: string): void => {
    const entries = ensureTranscript(character);
    entries.push({ role, text });
    if (entries.length > MAX_TRANSCRIPT_ENTRIES) {
      entries.splice(0, entries.length - MAX_TRANSCRIPT_ENTRIES);
    }
    appendBubble(transcript, role, text);
  };

  const renderActiveTranscript = (): void => {
    transcript.replaceChildren();
    const entries = ensureTranscript(activeCharacter);
    for (const entry of entries) {
      appendBubble(transcript, entry.role, entry.text);
    }
    const lastAssistant = [...entries].reverse().find((e) => e.role === 'assistant');
    lastReply = lastAssistant ? lastAssistant.text : getSampleReply(activeCharacter, '');
  };

  const emitState = (): void => {
    if (!opts.onStateChange) return;
    const customModelsObj: Record<string, string> = {};
    for (const [provider, model] of customModelsByProvider.entries()) {
      customModelsObj[provider] = model;
    }
    const draftsObj: Record<string, string> = {};
    for (const [slug, draft] of draftsBySlug.entries()) {
      if (draft.trim()) draftsObj[slug] = draft;
    }
    opts.onStateChange({
      provider: (providerSelect.value as DeskMode) || 'sample',
      customModelsByProvider: customModelsObj,
      consentedProviders: Array.from(consentedProviders),
      draftsBySlug: draftsObj,
    });
  };

  const syncProviderUi = (): void => {
    const mode = providerSelect.value as DeskMode;
    const isCloud = isCloudProvider(mode);
    consentBox.hidden = !isCloud;
    consentCheck.checked = isCloud && consentedProviders.has(mode);
    if (isCloud) {
      const info = CLOUD_PROVIDER_DISCLOSURES[mode];
      if (consentCopy) {
        const heading = document.createElement('strong');
        heading.textContent = `Cloud Privacy Consent (${info.name}): `;

        const lead = document.createElement('span');
        lead.textContent = `Your prompts, active conversation history, and teammate system instructions are sent directly to ${info.name} (`;

        const hostEl = document.createElement('code');
        hostEl.textContent = info.host;

        const tail = document.createElement('span');
        const routingNote = info.forwardsToModelProvider
          ? ' OpenRouter forwards this data to the upstream provider serving your selected model.'
          : '';
        tail.textContent = `) for inference only.${routingNote} Local Ollama runs stay 100% on 127.0.0.1. Uncheck this box to revoke consent at any time. `;

        const policyLink = document.createElement('a');
        policyLink.textContent = 'Privacy Policy';
        policyLink.setAttribute('href', CLOUD_PRIVACY_POLICY_URL);
        policyLink.setAttribute('target', '_blank');
        policyLink.setAttribute('rel', 'noopener noreferrer');

        consentCopy.replaceChildren(heading, lead, hostEl, tail, policyLink);
      }
      if (consentCheckLabel) {
        const routingClause = info.forwardsToModelProvider
          ? ' and the upstream provider serving my selected model'
          : '';
        consentCheckLabel.textContent = `I consent to sending prompts, active conversation history, and teammate system instructions to ${info.name} (${info.host})${routingClause}`;
      }
    }
    modelInput.value = resolveModelForProvider(mode, customModelsByProvider);
  };

  modelInput.addEventListener('input', () => {
    const mode = providerSelect.value as DeskMode;
    if (mode === 'sample') return;
    const trimmed = modelInput.value.trim();
    if (trimmed && trimmed !== DEFAULT_MODEL_BY_PROVIDER[mode]) {
      customModelsByProvider.set(mode, trimmed);
    } else {
      customModelsByProvider.delete(mode);
    }
    emitState();
  });

  consentCheck.addEventListener('change', () => {
    const mode = providerSelect.value as DeskMode;
    if (!isCloudProvider(mode)) return;
    if (consentCheck.checked) {
      consentedProviders.add(mode);
    } else {
      consentedProviders.delete(mode);
    }
    emitState();
  });

  providerSelect.addEventListener('change', () => {
    syncProviderUi();
    emitState();
  });
  promptInput.addEventListener('input', () => {
    if (promptInput.value.trim()) {
      draftsBySlug.set(activeCharacter.slug, promptInput.value);
    } else {
      draftsBySlug.delete(activeCharacter.slug);
    }
    emitState();
  });

  if (opts.initialState?.provider) {
    providerSelect.value = opts.initialState.provider;
  }
  promptInput.value = draftsBySlug.get(activeCharacter.slug) ?? '';
  syncProviderUi();
  renderActiveTranscript();

  saveKeyBtn.addEventListener('click', async () => {
    const mode = providerSelect.value as DeskProvider;
    const keyName = KEY_BY_PROVIDER[mode];
    const secret = keyInput.value.trim();
    if (!keyName || !secret || !opts.ipc) {
      pushTranscript(activeCharacter, 'assistant', 'Enter a valid cloud API key inside the desktop app first.');
      return;
    }
    try {
      await opts.ipc.secretSet(keyName, secret);
      keyInput.value = '';
      pushTranscript(activeCharacter, 'assistant', `Saved ${keyName} securely to OS Keychain.`);
    } catch (err) {
      pushTranscript(
        activeCharacter,
        'assistant',
        `Keychain save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  voiceBtn.addEventListener('click', () => {
    if ('speechSynthesis' in window && lastReply) {
      const utter = new SpeechSynthesisUtterance(lastReply);
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    }
  });

  const speechCtor = getSpeechRecognitionCtor(typeof window !== 'undefined' ? window : undefined);
  if (!speechCtor) {
    micBtn.hidden = true;
    micBtn.disabled = true;
    micBtn.title = 'Voice input is unavailable in this webview.';
  } else {
    micBtn.hidden = false;
    micBtn.disabled = false;
    micBtn.title = 'Dictate a prompt using browser speech recognition';
  }

  micBtn.addEventListener('click', () => {
    const Recognition = getSpeechRecognitionCtor(typeof window !== 'undefined' ? window : undefined);
    if (!Recognition) {
      pushTranscript(activeCharacter, 'assistant', 'Speech input is unavailable in this webview.');
      return;
    }
    const targetSlug = activeCharacter.slug;
    const rec = new Recognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      const spoken = ev.results[0]?.[0]?.transcript ?? '';
      if (!spoken.trim()) return;
      draftsBySlug.set(targetSlug, spoken);
      if (activeCharacter.slug === targetSlug) {
        promptInput.value = spoken;
      }
      emitState();
    };
    rec.onerror = (ev) => {
      const reason = ev?.error || ev?.message || 'speech error';
      pushTranscript(activeCharacter, 'assistant', `Voice input failed (${reason}).`);
    };
    try {
      rec.start();
    } catch (err) {
      pushTranscript(
        activeCharacter,
        'assistant',
        `Voice input could not start: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const prompt = promptInput.value.trim();
    if (!prompt) return;

    const targetCharacter = activeCharacter;
    const mode = providerSelect.value as DeskMode;
    const isLiveRequest = mode !== 'sample' && isUnlocked && Boolean(opts.ipc);
    const promptBytes = utf8ByteLength(prompt);
    if (isLiveRequest && promptBytes > MAX_NATIVE_PROMPT_BYTES) {
      pushTranscript(
        targetCharacter,
        'assistant',
        `${targetCharacter.name} Desk error: Prompt exceeds the 32 KiB limit (${promptBytes} bytes). Edit your draft above before resending.`,
      );
      return;
    }

    promptInput.value = '';
    draftsBySlug.delete(activeCharacter.slug);
    emitState();
    pushTranscript(targetCharacter, 'user', prompt);

    if (mode === 'sample' || !isUnlocked || !opts.ipc) {
      const preview = getSampleReply(targetCharacter, prompt);
      const prefix = !isUnlocked && mode !== 'sample'
        ? `[Sample Mode: unlock ${targetCharacter.name} for live keys] `
        : '';
      lastReply = `${prefix}${preview}`;
      pushTranscript(targetCharacter, 'assistant', `${targetCharacter.name}: ${lastReply}`);
      return;
    }

    const cloudConsentGranted = isCloudProvider(mode) ? consentedProviders.has(mode) : false;
    const scopeKey = `${targetCharacter.slug}:${mode}`;
    const priorLiveTurns = liveHistoryByScope.get(scopeKey) ?? [];
    const outgoingMessages: DeskMessage[] = [
      ...priorLiveTurns,
      { role: 'user', content: prompt },
    ];

    try {
      const resolvedModel = modelInput.value.trim() || resolveModelForProvider(mode, customModelsByProvider);
      const res = await opts.ipc.characterDeskChat({
        provider: mode,
        model: resolvedModel,
        systemPrompt: targetCharacter.systemPrompt,
        characterSlug: targetCharacter.slug,
        cloudConsentGranted,
        messages: outgoingMessages,
      });
      lastReply = res.reply;
      const updatedTurns: DeskMessage[] = [
        ...priorLiveTurns,
        { role: 'user', content: clipHistoryContent(prompt) },
        { role: 'assistant', content: clipHistoryContent(res.reply) },
      ];
      liveHistoryByScope.set(scopeKey, updatedTurns.slice(-MAX_LIVE_MESSAGES));
      pushTranscript(targetCharacter, 'assistant', `${targetCharacter.name}: ${res.reply}`);
      if (typeof res.reply === 'string' && res.reply.trim().length > 0) {
        opts.onLiveTurnComplete?.({
          characterSlug: targetCharacter.slug,
          provider: mode,
          model: resolvedModel,
          reply: res.reply,
          usageTokens: res.usageTokens ?? null,
        });
      }
    } catch (err) {
      pushTranscript(
        targetCharacter,
        'assistant',
        `${targetCharacter.name} Desk error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  return {
    setCharacter(character: UiCharacter): void {
      if (character.slug !== activeCharacter.slug) {
        draftsBySlug.set(activeCharacter.slug, promptInput.value);
        activeCharacter = character;
        promptInput.value = draftsBySlug.get(character.slug) ?? '';
        renderActiveTranscript();
      }
    },
    setUnlocked(unlocked: boolean): void {
      isUnlocked = unlocked;
    },
    setConnectionStatus,
    loadPrompt(text: string): void {
      const existing = promptInput.value.trim();
      const next = existing ? `${existing}\n\n${text}` : text;
      promptInput.value = next;
      draftsBySlug.set(activeCharacter.slug, next);
      emitState();
      promptInput.focus();
    },
    getMode(): DeskMode {
      return (providerSelect.value as DeskMode) || 'sample';
    },
  };
}
