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
  applyPersistedState(next: Partial<DeskPersistedState>): void;
  getMode(): DeskMode;
}

interface TranscriptEntry {
  role: 'user' | 'assistant';
  text: string;
  mode?: DeskMode;
  model?: string;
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

export interface TranscriptExportEntry {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly mode?: DeskMode;
  readonly model?: string;
}

export interface FormatTranscriptMarkdownOptions {
  readonly characterName: string;
  readonly characterTitle: string;
  readonly characterSlug: string;
  readonly mode: DeskMode;
  readonly model: string;
  readonly exportedAtIso: string;
  readonly entries: readonly TranscriptExportEntry[];
}

export const KEY_BY_PROVIDER: Readonly<Partial<Record<DeskProvider, string>>> = {
  anthropic: 'anthropic_api_key',
  openai: 'openai_api_key',
  gemini: 'gemini_api_key',
  openrouter: 'openrouter_api_key',
};

const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----/g;
const PEM_END_RE = /-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const ANTHROPIC_KEY_RE = /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g;
const OPENROUTER_KEY_RE = /\bsk-or-v1-[A-Za-z0-9_-]{16,}\b/g;
const OPENAI_KEY_RE = /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g;
const GEMINI_KEY_RE = /\bAIza[0-9A-Za-z_-]{20,}\b/g;
const GITHUB_TOKEN_RE = /\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
const HF_TOKEN_RE = /\bhf_[A-Za-z0-9]{20,}\b/g;
const LEGALLAS_SYNC_TOKEN_RE = /\blgsync_[A-Za-z0-9_-]{24,240}(?![A-Za-z0-9_-])/g;
const BEARER_TOKEN_RE = /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;
const ASSIGNMENT_SECRET_RE =
  /(\b[a-z0-9_]{0,32}(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|bearer[_-]?token|sync[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|webhook[_-]?secret|signing[_-]?secret|password|passwd|pwd)["']?[ \t]{0,16}[:=][ \t]{0,16}["']?)[A-Za-z0-9._~+/=-]{12,}(["']?)/gi;

function redactPemPrivateKeys(text: string): string {
  let cursor = 0;
  let out = '';
  while (cursor < text.length) {
    PEM_BEGIN_RE.lastIndex = cursor;
    const beginMatch = PEM_BEGIN_RE.exec(text);
    if (!beginMatch) {
      out += text.slice(cursor);
      break;
    }
    const beginStart = beginMatch.index;
    const bodyStart = beginStart + beginMatch[0].length;
    PEM_END_RE.lastIndex = bodyStart;
    const endMatch = PEM_END_RE.exec(text);
    if (!endMatch) {
      out += text.slice(cursor);
      break;
    }
    out += `${text.slice(cursor, beginStart)}[REDACTED_PRIVATE_KEY]`;
    cursor = endMatch.index + endMatch[0].length;
  }
  return out;
}

export function redactSecretsForExport(text: string): string {
  return redactPemPrivateKeys(text)
    .replace(JWT_RE, '[REDACTED_TOKEN]')
    .replace(ANTHROPIC_KEY_RE, '[REDACTED]')
    .replace(OPENROUTER_KEY_RE, '[REDACTED]')
    .replace(OPENAI_KEY_RE, '[REDACTED]')
    .replace(GEMINI_KEY_RE, '[REDACTED]')
    .replace(GITHUB_TOKEN_RE, '[REDACTED]')
    .replace(HF_TOKEN_RE, '[REDACTED]')
    .replace(LEGALLAS_SYNC_TOKEN_RE, '[REDACTED]')
    .replace(BEARER_TOKEN_RE, '$1[REDACTED]')
    .replace(ASSIGNMENT_SECRET_RE, '$1[REDACTED]$2');
}

export function buildTranscriptFilename(characterSlug: string, exportedAtIso: string): string {
  const safeSlug =
    characterSlug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'colympus';
  const safeStamp =
    exportedAtIso
      .trim()
      .replace(/\.\d+Z$/i, 'Z')
      .replace(/:/g, '-')
      .replace(/[^A-Za-z0-9TZ_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'export';
  return `${safeSlug}-transcript-${safeStamp}.md`;
}

export function formatTranscriptMarkdown(options: FormatTranscriptMarkdownOptions): string {
  const name = options.characterName.trim() || options.characterSlug;
  const title = options.characterTitle.trim() || 'Hero Agent';
  const provenancePairs: Array<{ mode: DeskMode; model: string }> = [];
  const seenPairs = new Set<string>();
  const uniqueModes: DeskMode[] = [];
  const seenModes = new Set<DeskMode>();
  for (const entry of options.entries) {
    if (!entry.mode) continue;
    const entryModel = entry.mode === 'sample' ? 'sample' : (entry.model?.trim() || 'unknown');
    const pairKey = `${entry.mode}\0${entryModel}`;
    if (!seenPairs.has(pairKey)) {
      seenPairs.add(pairKey);
      provenancePairs.push({ mode: entry.mode, model: entryModel });
    }
    if (!seenModes.has(entry.mode)) {
      seenModes.add(entry.mode);
      uniqueModes.push(entry.mode);
    }
  }

  let modeHeader = `\`${options.mode}\``;
  let modelHeader = `\`${options.model}\``;
  if (provenancePairs.length === 1) {
    modeHeader = `\`${provenancePairs[0]!.mode}\``;
    modelHeader = `\`${provenancePairs[0]!.model}\``;
  } else if (provenancePairs.length > 1) {
    modeHeader =
      uniqueModes.length === 1
        ? `\`${uniqueModes[0]}\``
        : `\`mixed\` (${uniqueModes.map((m) => `\`${m}\``).join(', ')})`;
    modelHeader = '`varies by turn`';
  }

  const header = [
    `# Colympus Direct Desk Transcript: ${name}`,
    '',
    `- **Hero Agent:** ${name} (${title})`,
    `- **Slug:** \`${options.characterSlug}\``,
    `- **Mode:** ${modeHeader}`,
    `- **Model:** ${modelHeader}`,
    `- **Exported:** \`${options.exportedAtIso}\``,
    '- **Privacy:** Local Markdown export only (retains up to latest 40 transcript entries per session). OS Keychain secrets and raw tokens are excluded.',
    '',
    '---',
    '',
    '## Conversation',
  ];

  if (options.entries.length === 0) {
    return `${header.join('\n')}\n\n_No messages in this session._\n`;
  }

  const prefix = `${name}: `;
  const blocks: string[] = [];
  for (const entry of options.entries) {
    const label = entry.role === 'user' ? 'You' : name;
    let heading = label;
    if (entry.role === 'assistant' && entry.mode) {
      heading =
        entry.mode === 'sample'
          ? `${label} (\`sample\`)`
          : `${label} (\`${entry.mode}\` / \`${entry.model?.trim() || 'unknown'}\`)`;
    }
    const normalized = entry.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const stripped =
      entry.role === 'assistant' && normalized.startsWith(prefix)
        ? normalized.slice(prefix.length)
        : normalized;
    const safeBody = redactSecretsForExport(stripped);
    blocks.push(`### ${heading}\n\n${safeBody}`);
  }

  return `${header.join('\n')}\n\n${blocks.join('\n\n')}\n`;
}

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
  onSecretsCleared?: () => void;
  nowIso?: () => string;
}): DeskController {
  let activeCharacter = opts.initialCharacter;
  let isUnlocked = opts.initialUnlocked;
  let lastReply = getSampleReply(activeCharacter, '');

  const transcriptsBySlug = new Map<string, TranscriptEntry[]>();
  const draftsBySlug = new Map<string, string>();
  const liveHistoryByScope = new Map<string, DeskMessage[]>();
  const resetEpochBySlug = new Map<string, number>();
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
  const keyStatusBadge = document.getElementById('byokKeyStatusBadge') as HTMLElement | null;
  const removeKeyBtn = document.getElementById('removeKeyBtn') as HTMLButtonElement | null;
  const clearAllKeysBtn = document.getElementById('clearAllKeysBtn') as HTMLButtonElement | null;
  const clearConfirmRow = document.getElementById('byokClearConfirmRow') as HTMLElement | null;
  const confirmClearAllKeysBtn = document.getElementById('confirmClearAllKeysBtn') as HTMLButtonElement | null;
  const cancelClearAllKeysBtn = document.getElementById('cancelClearAllKeysBtn') as HTMLButtonElement | null;
  const exportBtn = document.getElementById('deskExportBtn') as HTMLButtonElement | null;
  const resetBtn = document.getElementById('deskResetBtn') as HTMLButtonElement | null;
  const resetConfirmRow = document.getElementById('deskResetConfirmRow') as HTMLElement | null;
  const resetConfirmText = document.getElementById('deskResetConfirmText') as HTMLElement | null;
  const confirmResetChatBtn = document.getElementById('confirmResetChatBtn') as HTMLButtonElement | null;
  const cancelResetChatBtn = document.getElementById('cancelResetChatBtn') as HTMLButtonElement | null;
  const actionStatus = document.getElementById('deskActionStatus') as HTMLElement | null;
  const transcript = document.getElementById('deskTranscript') as HTMLElement;
  const form = document.getElementById('deskForm') as HTMLFormElement;
  const promptInput = document.getElementById('deskPromptInput') as HTMLTextAreaElement;
  const micBtn = document.getElementById('micBtn') as HTMLButtonElement;
  const voiceBtn = document.getElementById('voiceBtn') as HTMLButtonElement;
  const connectionBadge = document.getElementById('deskConnectionBadge') as HTMLElement | null;

  let keyStatusSeq = 0;

  const setActionStatus = (state: 'valid' | 'error' | 'info', message: string): void => {
    if (!actionStatus) return;
    actionStatus.hidden = false;
    actionStatus.dataset.state = state;
    actionStatus.textContent = message;
  };

  const clearActionStatus = (): void => {
    if (!actionStatus) return;
    actionStatus.hidden = true;
    actionStatus.dataset.state = '';
    actionStatus.textContent = '';
  };

  const reportActionOrTranscript = (state: 'valid' | 'error' | 'info', message: string): void => {
    if (actionStatus) {
      setActionStatus(state, message);
    } else {
      pushTranscript(activeCharacter, 'assistant', message);
    }
  };

  const hideClearConfirm = (): void => {
    if (clearConfirmRow) clearConfirmRow.hidden = true;
  };

  const hideResetConfirm = (): void => {
    if (resetConfirmRow) resetConfirmRow.hidden = true;
  };

  const canUseSecretHas = Boolean(opts.ipc && typeof opts.ipc.secretHas === 'function');
  const canUseSecretDelete = Boolean(opts.ipc && typeof opts.ipc.secretDelete === 'function');
  const canUseSecretClearAll = Boolean(opts.ipc && typeof opts.ipc.secretClearAll === 'function');

  const refreshKeyStatus = async (): Promise<void> => {
    const seq = ++keyStatusSeq;
    const mode = providerSelect.value as DeskMode;
    const keyName = isCloudProvider(mode) ? KEY_BY_PROVIDER[mode] : undefined;

    if (!keyName || !canUseSecretHas) {
      if (keyStatusBadge) {
        keyStatusBadge.dataset.state = 'unavailable';
        keyStatusBadge.textContent = 'Web preview (Keychain unavailable)';
      }
      if (removeKeyBtn) removeKeyBtn.disabled = true;
      if (clearAllKeysBtn) clearAllKeysBtn.disabled = true;
      return;
    }

    if (keyStatusBadge) {
      keyStatusBadge.dataset.state = 'checking';
      keyStatusBadge.textContent = 'Checking OS Keychain...';
    }
    if (removeKeyBtn) removeKeyBtn.disabled = true;
    if (clearAllKeysBtn) clearAllKeysBtn.disabled = !canUseSecretClearAll;

    try {
      const saved = await opts.ipc!.secretHas(keyName);
      if (seq !== keyStatusSeq) return;
      if (saved) {
        if (keyStatusBadge) {
          keyStatusBadge.dataset.state = 'saved';
          keyStatusBadge.textContent = 'Key saved in OS Keychain';
        }
        if (removeKeyBtn) removeKeyBtn.disabled = !canUseSecretDelete;
        if (clearAllKeysBtn) clearAllKeysBtn.disabled = !canUseSecretClearAll;
      } else {
        if (keyStatusBadge) {
          keyStatusBadge.dataset.state = 'missing';
          keyStatusBadge.textContent = 'No key saved';
        }
        if (removeKeyBtn) removeKeyBtn.disabled = true;
        if (clearAllKeysBtn) clearAllKeysBtn.disabled = !canUseSecretClearAll;
      }
    } catch {
      if (seq !== keyStatusSeq) return;
      if (keyStatusBadge) {
        keyStatusBadge.dataset.state = 'error';
        keyStatusBadge.textContent = 'Keychain status unavailable';
      }
      if (removeKeyBtn) removeKeyBtn.disabled = true;
      if (clearAllKeysBtn) clearAllKeysBtn.disabled = !canUseSecretClearAll;
    }
  };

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
      entries = [{ role: 'assistant', text: `${character.name}: ${greeting}`, mode: 'sample', model: 'sample' }];
      transcriptsBySlug.set(character.slug, entries);
    }
    return entries;
  };

  const pushTranscript = (
    character: UiCharacter,
    role: 'user' | 'assistant',
    text: string,
    provenance?: { mode?: DeskMode; model?: string },
  ): TranscriptEntry => {
    const entries = ensureTranscript(character);
    const entry: TranscriptEntry = { role, text };
    if (provenance?.mode) entry.mode = provenance.mode;
    if (provenance?.model) entry.model = provenance.model;
    entries.push(entry);
    if (entries.length > MAX_TRANSCRIPT_ENTRIES) {
      entries.splice(0, entries.length - MAX_TRANSCRIPT_ENTRIES);
    }
    if (character.slug !== activeCharacter.slug) {
      return entry;
    }
    appendBubble(transcript, role, text);
    while (transcript.children.length > MAX_TRANSCRIPT_ENTRIES) {
      const oldest = transcript.children[0] as (Element & { remove?: () => void }) | undefined;
      if (!oldest) break;
      if (typeof oldest.remove === 'function') {
        oldest.remove();
      } else if (typeof transcript.removeChild === 'function') {
        transcript.removeChild(oldest);
      } else {
        break;
      }
    }
    return entry;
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
    hideClearConfirm();
    void refreshKeyStatus();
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
    const mode = providerSelect.value as DeskMode;
    const keyName = isCloudProvider(mode) ? KEY_BY_PROVIDER[mode] : undefined;
    const secret = keyInput.value.trim();
    if (!keyName || !secret || !opts.ipc) {
      reportActionOrTranscript('error', 'Enter a valid cloud API key inside the desktop app first.');
      return;
    }
    try {
      await opts.ipc.secretSet(keyName, secret);
      keyInput.value = '';
      await refreshKeyStatus();
      reportActionOrTranscript('valid', `Saved ${keyName} securely to OS Keychain.`);
    } catch (err) {
      reportActionOrTranscript(
        'error',
        `Keychain save failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  if (removeKeyBtn) {
    removeKeyBtn.addEventListener('click', async () => {
      const mode = providerSelect.value as DeskMode;
      const keyName = isCloudProvider(mode) ? KEY_BY_PROVIDER[mode] : undefined;
      if (!keyName || !opts.ipc || !canUseSecretDelete) {
        reportActionOrTranscript('error', 'OS Keychain delete is unavailable in web preview.');
        return;
      }
      removeKeyBtn.disabled = true;
      try {
        await opts.ipc.secretDelete(keyName);
        keyInput.value = '';
        hideClearConfirm();
        await refreshKeyStatus();
        reportActionOrTranscript('valid', `Removed ${keyName} from OS Keychain.`);
      } catch (err) {
        await refreshKeyStatus();
        reportActionOrTranscript(
          'error',
          `Keychain delete failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  if (clearAllKeysBtn) {
    clearAllKeysBtn.addEventListener('click', () => {
      if (!opts.ipc || !canUseSecretClearAll) {
        reportActionOrTranscript('error', 'OS Keychain clear is unavailable in web preview.');
        return;
      }
      if (clearConfirmRow) clearConfirmRow.hidden = false;
    });
  }

  if (cancelClearAllKeysBtn) {
    cancelClearAllKeysBtn.addEventListener('click', () => {
      hideClearConfirm();
    });
  }

  if (confirmClearAllKeysBtn) {
    confirmClearAllKeysBtn.addEventListener('click', async () => {
      if (!opts.ipc || !canUseSecretClearAll) {
        hideClearConfirm();
        reportActionOrTranscript('error', 'OS Keychain clear is unavailable in web preview.');
        return;
      }
      confirmClearAllKeysBtn.disabled = true;
      try {
        await opts.ipc.secretClearAll();
        keyInput.value = '';
        hideClearConfirm();
        await refreshKeyStatus();
        reportActionOrTranscript(
          'valid',
          'Cleared saved BYOK and room keys from OS Keychain (folder sync tokens unchanged).',
        );
      } catch (err) {
        hideClearConfirm();
        await refreshKeyStatus();
        reportActionOrTranscript(
          'error',
          `Keychain clear failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        opts.onSecretsCleared?.();
        confirmClearAllKeysBtn.disabled = false;
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (resetConfirmText) {
        resetConfirmText.textContent = `Reset conversation and live context for ${activeCharacter.name}?`;
      }
      if (resetConfirmRow) resetConfirmRow.hidden = false;
    });
  }

  if (cancelResetChatBtn) {
    cancelResetChatBtn.addEventListener('click', () => {
      hideResetConfirm();
    });
  }

  if (confirmResetChatBtn) {
    confirmResetChatBtn.addEventListener('click', () => {
      const targetSlug = activeCharacter.slug;
      resetEpochBySlug.set(targetSlug, (resetEpochBySlug.get(targetSlug) ?? 0) + 1);
      transcriptsBySlug.delete(targetSlug);
      const scopePrefix = `${targetSlug}:`;
      for (const scopeKey of Array.from(liveHistoryByScope.keys())) {
        if (scopeKey.startsWith(scopePrefix)) {
          liveHistoryByScope.delete(scopeKey);
        }
      }
      hideResetConfirm();
      renderActiveTranscript();
      reportActionOrTranscript('valid', `Reset conversation and live context for ${activeCharacter.name}.`);
    });
  }

  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      const targetCharacter = activeCharacter;
      const mode = (providerSelect.value as DeskMode) || 'sample';
      const model =
        mode === 'sample'
          ? 'sample'
          : modelInput.value.trim() || resolveModelForProvider(mode, customModelsByProvider);
      const exportedAtIso = opts.nowIso ? opts.nowIso() : new Date().toISOString();
      const filename = buildTranscriptFilename(targetCharacter.slug, exportedAtIso);
      const markdown = formatTranscriptMarkdown({
        characterName: targetCharacter.name,
        characterTitle: targetCharacter.title,
        characterSlug: targetCharacter.slug,
        mode,
        model,
        exportedAtIso,
        entries: ensureTranscript(targetCharacter),
      });
      const bytes = UTF8_ENCODER.encode(markdown);

      if (opts.ipc && typeof opts.ipc.saveDownload === 'function') {
        exportBtn.disabled = true;
        try {
          const savedPath = await opts.ipc.saveDownload(filename, bytes);
          setActionStatus('valid', `Exported transcript: ${savedPath}`);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (message === 'Save cancelled') {
            setActionStatus('info', 'Transcript export cancelled.');
          } else {
            setActionStatus('error', `Transcript export failed: ${message}`);
          }
        } finally {
          exportBtn.disabled = false;
        }
        return;
      }

      if (typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([bytes], { type: 'text/markdown;charset=utf-8' });
        const objectUrl = URL.createObjectURL(blob);
        let clicked = false;
        try {
          const link = document.createElement('a') as HTMLAnchorElement & { click?: () => void };
          link.setAttribute('href', objectUrl);
          link.setAttribute('download', filename);
          if (typeof link.click === 'function') {
            link.click();
          }
          clicked = true;
          setActionStatus('valid', `Downloaded transcript: ${filename}`);
        } catch (err) {
          setActionStatus(
            'error',
            `Transcript export failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          if (typeof URL.revokeObjectURL === 'function') {
            if (clicked) {
              setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
            } else {
              URL.revokeObjectURL(objectUrl);
            }
          }
        }
      } else {
        setActionStatus('error', 'Transcript export is unavailable in this environment.');
      }
    });
  }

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
    const mode = ((providerSelect.value as DeskMode) || 'sample');
    const isLiveRequest = mode !== 'sample' && isUnlocked && Boolean(opts.ipc);
    const resolvedModel = isLiveRequest
      ? ((modelInput.value ?? '').trim() || resolveModelForProvider(mode as DeskProvider, customModelsByProvider))
      : 'sample';
    const turnProvenance = isLiveRequest
      ? { mode, model: resolvedModel }
      : { mode: 'sample' as const, model: 'sample' };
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

    if (!isLiveRequest) {
      pushTranscript(targetCharacter, 'user', prompt, turnProvenance);
      const preview = getSampleReply(targetCharacter, prompt);
      const prefix = !isUnlocked && mode !== 'sample'
        ? `[Sample Mode: unlock ${targetCharacter.name} for live keys] `
        : '';
      lastReply = `${prefix}${preview}`;
      pushTranscript(targetCharacter, 'assistant', `${targetCharacter.name}: ${lastReply}`, turnProvenance);
      return;
    }

    const userEntry = pushTranscript(targetCharacter, 'user', prompt);
    const cloudConsentGranted = isCloudProvider(mode) ? consentedProviders.has(mode) : false;
    const scopeKey = `${targetCharacter.slug}:${mode}`;
    const resetEpoch = resetEpochBySlug.get(targetCharacter.slug) ?? 0;
    const priorLiveTurns = liveHistoryByScope.get(scopeKey) ?? [];
    const outgoingMessages: DeskMessage[] = [
      ...priorLiveTurns,
      { role: 'user', content: prompt },
    ];

    try {
      const res = await opts.ipc!.characterDeskChat({
        provider: mode,
        model: resolvedModel,
        systemPrompt: targetCharacter.systemPrompt,
        characterSlug: targetCharacter.slug,
        cloudConsentGranted,
        messages: outgoingMessages,
      });
      if ((resetEpochBySlug.get(targetCharacter.slug) ?? 0) !== resetEpoch) {
        return;
      }
      if (userEntry) {
        userEntry.mode = turnProvenance.mode;
        userEntry.model = turnProvenance.model;
      }
      lastReply = res.reply;
      const updatedTurns: DeskMessage[] = [
        ...priorLiveTurns,
        { role: 'user', content: clipHistoryContent(prompt) },
        { role: 'assistant', content: clipHistoryContent(res.reply) },
      ];
      liveHistoryByScope.set(scopeKey, updatedTurns.slice(-MAX_LIVE_MESSAGES));
      pushTranscript(targetCharacter, 'assistant', `${targetCharacter.name}: ${res.reply}`, turnProvenance);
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
      if ((resetEpochBySlug.get(targetCharacter.slug) ?? 0) !== resetEpoch) {
        return;
      }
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
        if (promptInput.value.trim()) {
          draftsBySlug.set(activeCharacter.slug, promptInput.value);
        } else {
          draftsBySlug.delete(activeCharacter.slug);
        }
        activeCharacter = character;
        promptInput.value = draftsBySlug.get(character.slug) ?? '';
        hideResetConfirm();
        clearActionStatus();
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
    applyPersistedState(next: Partial<DeskPersistedState>): void {
      customModelsByProvider.clear();
      if (next.customModelsByProvider) {
        for (const [provider, model] of Object.entries(next.customModelsByProvider)) {
          const clean = model.trim();
          if (provider !== 'sample' && clean) {
            customModelsByProvider.set(provider as DeskProvider, clean);
          }
        }
      }
      consentedProviders.clear();
      if (Array.isArray(next.consentedProviders)) {
        for (const provider of next.consentedProviders) {
          if (isCloudProvider(provider)) consentedProviders.add(provider);
        }
      }
      draftsBySlug.clear();
      if (next.draftsBySlug) {
        for (const [slug, text] of Object.entries(next.draftsBySlug)) {
          if (slug && text.trim()) draftsBySlug.set(slug, text);
        }
      }
      providerSelect.value = next.provider ?? 'sample';
      promptInput.value = draftsBySlug.get(activeCharacter.slug) ?? '';
      syncProviderUi();
    },
    getMode(): DeskMode {
      return (providerSelect.value as DeskMode) || 'sample';
    },
  };
}
