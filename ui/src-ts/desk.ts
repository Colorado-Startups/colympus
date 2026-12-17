import type { CharacterKitIpc, DeskProvider } from '@colorado-startups/character-kit/app';
import type { UiCharacter } from './types.ts';

export type DeskMode = 'sample' | DeskProvider;

export interface DeskController {
  setCharacter(character: UiCharacter): void;
  setUnlocked(unlocked: boolean): void;
}

const KEY_BY_PROVIDER: Partial<Record<DeskProvider, string>> = {
  anthropic: 'anthropic_api_key',
  openai: 'openai_api_key',
  gemini: 'gemini_api_key',
  openrouter: 'openrouter_api_key',
};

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

export function initDesk(opts: {
  ipc: CharacterKitIpc | null;
  initialCharacter: UiCharacter;
  initialUnlocked: boolean;
  onDraftQueued?: (label: string, onUndo: () => void) => void;
}): DeskController {
  let activeCharacter = opts.initialCharacter;
  let isUnlocked = opts.initialUnlocked;
  let lastReply = getSampleReply(activeCharacter, '');

  const providerSelect = document.getElementById('deskProviderSelect') as HTMLSelectElement;
  const modelInput = document.getElementById('deskModelInput') as HTMLInputElement;
  const consentBox = document.getElementById('byokConsentBox') as HTMLElement;
  const consentCheck = document.getElementById('cloudConsentCheck') as HTMLInputElement;
  const keyInput = document.getElementById('byokKeyInput') as HTMLInputElement;
  const saveKeyBtn = document.getElementById('saveKeyBtn') as HTMLButtonElement;
  const transcript = document.getElementById('deskTranscript') as HTMLElement;
  const form = document.getElementById('deskForm') as HTMLFormElement;
  const promptInput = document.getElementById('deskPromptInput') as HTMLTextAreaElement;
  const micBtn = document.getElementById('micBtn') as HTMLButtonElement;
  const voiceBtn = document.getElementById('voiceBtn') as HTMLButtonElement;

  const syncProviderUi = (): void => {
    const mode = providerSelect.value as DeskMode;
    const isCloud = mode !== 'sample' && mode !== 'ollama_local';
    consentBox.hidden = !isCloud;
    if (mode === 'ollama_local' && (!modelInput.value.trim() || modelInput.value === 'claude-sonnet-4-5')) {
      modelInput.value = 'llama3.2';
    } else if (mode === 'anthropic') {
      modelInput.value = 'claude-sonnet-4-5';
    } else if (mode === 'openai') {
      modelInput.value = 'gpt-5-mini';
    } else if (mode === 'gemini') {
      modelInput.value = 'gemini-2.5-flash';
    }
  };

  const renderGreeting = (): void => {
    transcript.replaceChildren();
    lastReply = getSampleReply(activeCharacter, '');
    appendBubble(transcript, 'assistant', `${activeCharacter.name}: ${lastReply}`);
  };

  providerSelect.addEventListener('change', syncProviderUi);
  syncProviderUi();
  renderGreeting();

  saveKeyBtn.addEventListener('click', async () => {
    const mode = providerSelect.value as DeskProvider;
    const keyName = KEY_BY_PROVIDER[mode];
    const secret = keyInput.value.trim();
    if (!keyName || !secret || !opts.ipc) {
      appendBubble(transcript, 'assistant', 'Enter a valid cloud API key inside the desktop app first.');
      return;
    }
    try {
      await opts.ipc.secretSet(keyName, secret);
      keyInput.value = '';
      appendBubble(transcript, 'assistant', `Saved ${keyName} securely to OS Keychain.`);
    } catch (err) {
      appendBubble(transcript, 'assistant', `Keychain save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  voiceBtn.addEventListener('click', () => {
    if ('speechSynthesis' in window && lastReply) {
      const utter = new SpeechSynthesisUtterance(lastReply);
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    }
  });

  micBtn.addEventListener('click', () => {
    const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Recognition) {
      appendBubble(transcript, 'assistant', 'Speech input is unavailable in this webview.');
      return;
    }
    const rec = new Recognition();
    rec.lang = 'en-US';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      const spoken = ev.results[0]?.[0]?.transcript ?? '';
      if (spoken) promptInput.value = spoken;
    };
    rec.start();
  });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const prompt = promptInput.value.trim();
    if (!prompt) return;
    promptInput.value = '';
    appendBubble(transcript, 'user', prompt);

    const mode = providerSelect.value as DeskMode;
    if (mode === 'sample' || !isUnlocked || !opts.ipc) {
      const preview = getSampleReply(activeCharacter, prompt);
      const prefix = !isUnlocked && mode !== 'sample'
        ? `[Sample Mode: unlock ${activeCharacter.name} for live keys] `
        : '';
      lastReply = `${prefix}${preview}`;
      appendBubble(transcript, 'assistant', `${activeCharacter.name}: ${lastReply}`);
      return;
    }

    try {
      const res = await opts.ipc.characterDeskChat({
        provider: mode,
        model: modelInput.value.trim() || 'llama3.2',
        systemPrompt: activeCharacter.systemPrompt,
        characterSlug: activeCharacter.slug,
        cloudConsentGranted: consentCheck.checked,
        messages: [{ role: 'user', content: prompt }],
      });
      lastReply = res.reply;
      appendBubble(transcript, 'assistant', `${activeCharacter.name}: ${res.reply}`);
      if (opts.onDraftQueued && /draft|send|publish|email/i.test(prompt)) {
        opts.onDraftQueued(`10s Recall: ${activeCharacter.name} external draft`, () => {
          appendBubble(transcript, 'assistant', `${activeCharacter.name}: Recalled queued action cleanly.`);
        });
      }
    } catch (err) {
      appendBubble(transcript, 'assistant', `${activeCharacter.name} Desk error: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  return {
    setCharacter(character: UiCharacter): void {
      activeCharacter = character;
      renderGreeting();
    },
    setUnlocked(unlocked: boolean): void {
      isUnlocked = unlocked;
    },
  };
}
