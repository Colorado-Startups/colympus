// SPDX-License-Identifier: Apache-2.0
// Sunlit Studio Terrace: Interactive Sample-Mode mini-games and 2-step onboarding
// (Step 1: Cloudflare Worker proxy, Step 2: unified Hugging Face ZeroGPU Space).
// Crusoe l40s-48gb.1x dedicated VM setup lives in an expandable Advanced drawer.
// Strict CSP: pure DOM APIs only (zero innerHTML, zero inline scripts, zero dark mode).
// Zero raw tokens in WebView JS: Cloudflare & Hugging Face OAuth stay strictly native.

import type {
  CharacterKitIpc,
  HfCreatedSpace,
  HfGatedModelCheck,
  HfUploadedSpaceCommit,
  HfWhoamiResult,
} from '@colorado-startups/character-kit/app';
import {
  computeWorkspaceDiskGib,
  CRUSOE_L40S_SPEC,
  estimateCrusoeCosts,
} from '../../runtime/crusoe.ts';
import {
  buildCfProxyDeployRequest,
  buildHfCreateSpaceRequest,
  buildHfUploadSpaceRequest,
  buildUnifiedCreativeSpaceFiles,
  CREATIVE_STUDIO_AGENTS,
  CREATIVE_ZEROGPU_SPEC,
  DEFAULT_CF_PROXY_SCRIPT_NAME,
  evaluateHfOnboardingAccount,
  UNIFIED_CREATIVE_SPACE_DEFAULT_NAME,
  UNIFIED_CREATIVE_SPACE_TITLE,
  validateSafeHfUrl,
  validateSpaceName,
  validateWorkerScriptName,
  type HfOnboardingAssessment,
} from './creative-terrace-contract.ts';
import type { UiCharacter } from './types.ts';

export const CRUSOE_HOURLY_USD = CRUSOE_L40S_SPEC.hourlyUsd;
export const CRUSOE_DISK_USD_PER_GIB_MONTH = CRUSOE_L40S_SPEC.diskMonthlyUsdPerGib;
export const CRUSOE_OS_DISK_GB = CRUSOE_L40S_SPEC.osDiskGb;

export interface OnboardingStepDef {
  readonly id: number;
  readonly label: string;
  readonly title: string;
  readonly detail: string;
  readonly command?: string;
}

export const CREATIVE_ONBOARDING_STEPS: readonly OnboardingStepDef[] = Object.freeze([
  {
    id: 0,
    label: '1. Cloudflare',
    title: 'Step 1: Cloudflare Worker Proxy (PKCE)',
    detail:
      'Sign in once with Cloudflare PKCE OAuth. Your token stays in native Rust memory and never enters WebView JS. Deploy or connect a lightweight HTTPS proxy Worker to front your ZeroGPU Space.',
  },
  {
    id: 1,
    label: '2. ZeroGPU Space',
    title: 'Step 2: Unified Hugging Face ZeroGPU Space',
    detail:
      'Connect Hugging Face via PKCE OAuth, verify >30-day free eligibility (or HF PRO $9/mo flat with Automatic Recharge OFF), and deploy 1 private Colympus Creative Studio Space lazy-loading all 5 agents at $0/mo idle.',
  },
]);

export const CRUSOE_ADVANCED_STEPS: readonly OnboardingStepDef[] = Object.freeze([
  {
    id: 0,
    label: '1. Auth',
    title: 'Crusoe Auth & Pre-Flight',
    detail:
      'Verify crusoe whoami, size the /workspace disk, run HF gated-repo HEAD checks, and review the hourly GPU and monthly disk cost card.',
    command: 'crusoe whoami # l40s-48gb.1x in us-east1-a / us-southcentral1-a',
  },
  {
    id: 1,
    label: '2. Provision',
    title: 'Wax Seal & Provision VM',
    detail:
      'Confirm the SHA-256 plan digest before creating the blank-checked ext4 disk and l40s-48gb.1x VM (60m auto-shutdown).',
    command: '# character-kit runtime/crusoe/: bash create-vm.sh',
  },
  {
    id: 2,
    label: '3. Licences',
    title: 'Fail-Closed Licence Gate',
    detail:
      'Read every model licence over ssh -t and type accept before downloading a single byte. Optional HF_TOKEN uses mode 0600 on the VM only.',
    command: 'ssh -t ubuntu@<public_ip> sudo bash /var/tmp/crusoe-incoming/startup.sh accept',
  },
  {
    id: 3,
    label: '4. Tunnel',
    title: 'Loopback SSH Tunnel',
    detail:
      'ComfyUI binds strictly to 127.0.0.1:8188 with no CORS header and ComfyUI-Manager security_level = strong.',
    command:
      'ssh -N -L 8188:127.0.0.1:8188 -o UserKnownHostsFile=~/.ssh/known_hosts-<vm> ubuntu@<public_ip>',
  },
  {
    id: 4,
    label: '5. Operate',
    title: 'Pause, Resume & Delete',
    detail:
      'Stop halts GPU billing (US$1.50/hr); OS (128 GB) + /workspace disks keep billing (US$0.08/GiB-mo) until deleted.',
    command: '# character-kit runtime/crusoe/: bash stop-vm.sh <vm> | bash delete-vm.sh <vm>',
  },
]);

export function computeCrusoeWorkspaceGib(modelGib: number): number {
  return computeWorkspaceDiskGib(modelGib);
}

export function computeCrusoeMonthlyDiskUsd(workspaceGib: number): number {
  return Number(((workspaceGib + CRUSOE_OS_DISK_GB) * CRUSOE_DISK_USD_PER_GIB_MONTH).toFixed(2));
}

export interface MiniGameGateState {
  readonly stageEnabled: boolean;
  readonly statusMessage: string;
  readonly payload: Record<string, unknown>;
}

export function evaluateVidionysGate(clause5Checked: boolean, beats: readonly string[]): MiniGameGateState {
  return {
    stageEnabled: clause5Checked,
    statusMessage: clause5Checked
      ? 'Clause 5 AI disclosure confirmed. Ready to stage (Sample Mode, 0 XP).'
      : 'Clause 5 checkbox required before staging.',
    payload: {
      agent: 'vidionys',
      model: 'Lightricks/LTX-2.5',
      licence_id: 'ltx-2-community',
      revenue_cap_usd: 10000000,
      ai_label_required: true,
      ai_label_acknowledged: clause5Checked,
      ai_label_text: 'Made with AI (LTX-2.5)',
      duration_seconds: 5,
      estimated_vram_gb: 39,
      beats: [...beats],
    },
  };
}

export function evaluateVocalrieState(opts: {
  mode: 'preset' | 'clone';
  language: string;
  presetVoiceIndex: number;
  pace: number;
  consentAge18: boolean;
  consentRecorded: boolean;
  consentLabelled: boolean;
}): MiniGameGateState {
  const allConsent = opts.consentAge18 && opts.consentRecorded && opts.consentLabelled;
  const cloneActive = opts.mode === 'clone' && allConsent;
  const blocked = opts.mode === 'clone' && !allConsent;
  return {
    stageEnabled: !blocked,
    statusMessage: blocked
      ? 'Opt-in voice cloning stays locked until all 3 Decision 30 consent gates are checked.'
      : cloneActive
        ? 'Opt-in voice clone unlocked with verified Decision 30 consent (Sample Mode, 0 XP).'
        : 'Preset voice mode active under Apache-2.0 (cloning off, Sample Mode, 0 XP).',
    payload: {
      agent: 'vocalrie',
      model: 'Zyphra/ZONOS3-Mini',
      licence_id: 'apache-2.0',
      revenue_cap_usd: null,
      mode: opts.mode,
      language: opts.language,
      preset_voice_index: opts.presetVoiceIndex,
      pace: opts.pace,
      voice_cloning_enabled: cloneActive,
      consent_verified: allConsent,
      output_labelled: opts.mode === 'preset' ? true : opts.consentLabelled,
    },
  };
}

export interface CfAccountEntry {
  readonly id: string;
  readonly name: string;
}

export interface CreativeTerraceStateSnapshot {
  readonly activeStep: number;
  readonly cfConnected: boolean;
  readonly cfAccounts: readonly CfAccountEntry[];
  readonly selectedCfAccountId: string;
  readonly cfScriptName: string;
  readonly cfProxyUrl: string | null;
  readonly hfConnected: boolean;
  readonly hfWhoami: HfWhoamiResult | null;
  readonly hfAssessment: HfOnboardingAssessment | null;
  readonly hfGatedChecks: readonly HfGatedModelCheck[];
  readonly hfSpaceName: string;
  readonly hfOrganization: string;
  readonly hfPrivate: boolean;
  readonly hfMcpServer: boolean;
  readonly deployedSpace: HfCreatedSpace | null;
  readonly uploadedCommit: HfUploadedSpaceCommit | null;
  readonly advancedDrawerOpen: boolean;
  readonly activeCrusoeStep: number;
  readonly lastStatusMessage: string;
}

export interface CreativeTerraceController {
  render(character: UiCharacter): void;
  getState(): CreativeTerraceStateSnapshot;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makePill(label: string, variant?: 'ok' | 'warn' | 'danger' | 'info'): HTMLSpanElement {
  const pill = makeEl('span', 'badge terrace-pill', label);
  if (variant) pill.dataset.variant = variant;
  return pill;
}

function normalizeCfAccounts(raw: Array<Record<string, unknown>>): CfAccountEntry[] {
  const out: CfAccountEntry[] = [];
  for (const row of raw) {
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : id;
    if (id) out.push({ id, name: name || id });
  }
  return out;
}

function validateProxyUrl(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

let previewAudioCtx: AudioContext | null = null;

function playPreviewTone(freq: number, dur = 0.14): void {
  try {
    const Ctor =
      (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      ?? (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!previewAudioCtx) {
      previewAudioCtx = new Ctor();
    }
    const ctx = previewAudioCtx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  } catch {
    // Headless or muted browsers skip preview audio safely.
  }
}

function makeSelectField(labelText: string, options: readonly string[], initial?: string): {
  label: HTMLLabelElement;
  select: HTMLSelectElement;
} {
  const label = makeEl('label', 'terrace-field');
  label.appendChild(makeEl('span', undefined, labelText));
  const select = makeEl('select', 'select');
  for (const opt of options) {
    const o = makeEl('option', undefined, opt);
    o.value = opt;
    if (initial === opt) o.selected = true;
    select.appendChild(o);
  }
  label.appendChild(select);
  return { label, select };
}

function buildMiniGameCard(character: UiCharacter): HTMLElement {
  const card = makeEl('div', 'terrace-card');
  const creative = character.creative;
  card.appendChild(
    makeEl('h3', 'terrace-subtitle', `Mini-Game: ${creative?.miniGameName ?? 'Sample Mode'}`),
  );

  const controls = makeEl('div', 'terrace-controls');
  const statusEl = makeEl('p', 'terrace-status');
  const payloadEl = makeEl('pre', 'code-snippet');
  payloadEl.id = 'creativePayloadPreview';

  const setPayload = (state: MiniGameGateState): void => {
    statusEl.textContent = state.statusMessage;
    statusEl.dataset.state = state.stageEnabled ? 'ready' : 'locked';
    payloadEl.textContent = JSON.stringify(state.payload, null, 2);
  };

  if (character.slug === 'magelin') {
    const subj = makeSelectField('Subject', ['foundry-desk', 'launch-product', 'guild-banner']);
    const light = makeSelectField('Lighting', ['front-range-noon', 'alpenglow-dusk', 'studio-north']);
    const ratio = makeSelectField('Aspect Ratio', ['16:9', '1:1', '4:5', '9:16']);
    controls.append(subj.label, light.label, ratio.label);
    const update = (): void => {
      setPayload({
        stageEnabled: true,
        statusMessage: 'Resonance 100% aligned (Sample Mode, 0 XP awarded).',
        payload: {
          agent: 'magelin',
          model: creative?.modelId,
          licence_id: creative?.licenceId,
          revenue_cap_usd: creative?.revenueCapUsd,
          aspect_ratio: ratio.select.value,
          steps: 8,
          guidance: 2.5,
          facets: { subject: subj.select.value, lighting: light.select.value },
        },
      });
    };
    subj.select.addEventListener('change', update);
    light.select.addEventListener('change', update);
    ratio.select.addEventListener('change', update);
    card.append(controls, statusEl, payloadEl);
    update();
  } else if (character.slug === 'vidionys') {
    const beatChoices = ['hold', 'push', 'pan', 'tilt'];
    const beatSelects = [
      makeSelectField('Beat 1', beatChoices, 'hold'),
      makeSelectField('Beat 2', beatChoices, 'push'),
      makeSelectField('Beat 3', beatChoices, 'pan'),
      makeSelectField('Beat 4', beatChoices, 'hold'),
    ];
    for (const bs of beatSelects) controls.appendChild(bs.label);

    const consentBox = makeEl('div', 'consent-box');
    const cbLabel = makeEl('label', 'checkbox-label');
    const cb = makeEl('input');
    cb.type = 'checkbox';
    cb.id = 'vidionysClause5Check';
    cbLabel.append(
      cb,
      makeEl('span', undefined, 'Clause 5 AI Disclosure (required): label exported clip "Made with AI (LTX-2.5)".'),
    );
    consentBox.appendChild(cbLabel);

    const stageBtn = makeEl('button', 'btn btn-primary', 'Stage LTX-2.5 Job (Sample)');
    stageBtn.type = 'button';
    stageBtn.id = 'vidionysStageBtn';
    stageBtn.disabled = true;

    const update = (): void => {
      const state = evaluateVidionysGate(
        cb.checked,
        beatSelects.map((b) => b.select.value),
      );
      stageBtn.disabled = !state.stageEnabled;
      setPayload(state);
    };
    for (const bs of beatSelects) bs.select.addEventListener('change', update);
    cb.addEventListener('change', update);
    stageBtn.addEventListener('click', () => {
      playPreviewTone(440, 0.12);
      statusEl.textContent = 'Staged 4-beat storyboard preview with Clause 5 AI stamp (Sample Mode, 0 XP).';
    });
    card.append(controls, consentBox, stageBtn, statusEl, payloadEl);
    update();
  } else if (character.slug === 'foloki') {
    const mats = ['brass', 'stone', 'timber', 'air', 'water'];
    const attack = makeSelectField('Attack', mats, 'brass');
    const body = makeSelectField('Body', mats, 'timber');
    const tail = makeSelectField('Tail', mats, 'air');
    controls.append(attack.label, body.label, tail.label);

    const previewBtn = makeEl('button', 'btn btn-secondary', 'Play Foley Transient');
    previewBtn.type = 'button';
    previewBtn.addEventListener('click', () => playPreviewTone(587.33, 0.12));

    const update = (): void => {
      setPayload({
        stageEnabled: true,
        statusMessage: 'Attribution required under Stability AI Community (<$1M). No vocals mode locked.',
        payload: {
          agent: 'foloki',
          model: creative?.modelId,
          licence_id: creative?.licenceId,
          revenue_cap_usd: creative?.revenueCapUsd,
          attribution_required: true,
          sample_rate_hz: 44100,
          vocals_allowed: false,
          duration_seconds: 6,
          layers: { attack: attack.select.value, body: body.select.value, tail: tail.select.value },
        },
      });
    };
    attack.select.addEventListener('change', update);
    body.select.addEventListener('change', update);
    tail.select.addEventListener('change', update);
    card.append(controls, previewBtn, statusEl, payloadEl);
    update();
  } else if (character.slug === 'songstrider') {
    const bars = ['I', 'V', 'vi', 'IV', 'I', 'V', 'IV', 'V'];
    const chords = ['I', 'IV', 'V', 'vi', 'ii'];
    const barRow = makeEl('div', 'terrace-bars');
    const update = (): void => {
      setPayload({
        stageEnabled: true,
        statusMessage: 'ACE-Step 1.5 XL carries MIT licence (zero revenue cap; pin LICENSE). Sample Mode awards 0 XP.',
        payload: {
          agent: 'songstrider',
          model: creative?.modelId,
          licence_id: 'mit',
          revenue_cap_usd: null,
          license_pin_required: true,
          bpm: 112,
          section: 'ascent',
          bars: [...bars],
        },
      });
    };
    bars.forEach((chord, idx) => {
      const btn = makeEl('button', 'btn btn-ghost terrace-bar-btn', chord);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        const next = chords[(chords.indexOf(bars[idx]) + 1) % chords.length];
        bars[idx] = next;
        btn.textContent = next;
        playPreviewTone(261.63 + idx * 32, 0.1);
        update();
      });
      barRow.appendChild(btn);
    });
    card.append(barRow, statusEl, payloadEl);
    update();
  } else if (character.slug === 'vocalrie') {
    const modeSel = makeSelectField('Voice Mode', ['preset', 'clone'], 'preset');
    const langSel = makeSelectField('Language (43 total)', ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP'], 'en-US');
    const presetSel = makeSelectField('Preset Voice (27 total)', ['7', '1', '3', '12', '19'], '7');
    controls.append(modeSel.label, langSel.label, presetSel.label);

    const consentBox = makeEl('div', 'consent-box');
    consentBox.id = 'vocalrieConsentBox';
    consentBox.hidden = true;
    const mkGate = (id: string, text: string): HTMLInputElement => {
      const lbl = makeEl('label', 'checkbox-label');
      const input = makeEl('input');
      input.type = 'checkbox';
      input.id = id;
      lbl.append(input, makeEl('span', undefined, text));
      consentBox.appendChild(lbl);
      return input;
    };
    const ageCheck = mkGate('vocalrieAge18Check', 'Speaker is confirmed 18+ (Decision 30).');
    const recCheck = mkGate('vocalrieRecordedCheck', 'Recorded revocable voice consent statement is stored.');
    const labelCheck = mkGate('vocalrieLabelCheck', 'Published outputs carry explicit AI narration labelling.');

    const update = (): void => {
      const isClone = modeSel.select.value === 'clone';
      consentBox.hidden = !isClone;
      const state = evaluateVocalrieState({
        mode: isClone ? 'clone' : 'preset',
        language: langSel.select.value,
        presetVoiceIndex: Number(presetSel.select.value),
        pace: 1.0,
        consentAge18: ageCheck.checked,
        consentRecorded: recCheck.checked,
        consentLabelled: labelCheck.checked,
      });
      setPayload(state);
    };
    modeSel.select.addEventListener('change', update);
    langSel.select.addEventListener('change', update);
    presetSel.select.addEventListener('change', update);
    ageCheck.addEventListener('change', update);
    recCheck.addEventListener('change', update);
    labelCheck.addEventListener('change', update);
    card.append(controls, consentBox, statusEl, payloadEl);
    update();
  }

  return card;
}

export interface CreativeTerraceControllerOptions {
  container: HTMLElement | null;
  ipc?: CharacterKitIpc | null;
  cfProxyBundleConfigured?: boolean;
  nativeOAuthEnabled?: boolean;
  onProxyUrlReady?: (proxyUrl: string) => void;
}

export function createCreativeTerraceController(
  opts: CreativeTerraceControllerOptions,
): CreativeTerraceController {
  const { container, onProxyUrlReady } = opts;
  const ipc = opts.ipc ?? null;
  const cfProxyBundleConfigured = Boolean(opts.cfProxyBundleConfigured);
  const nativeOAuthEnabled =
    opts.nativeOAuthEnabled ??
    (typeof window === 'undefined' ? true : !window.__COLYMPUS_STORE_ADAPTER__);
  const canUseNativeOAuth = Boolean(ipc && nativeOAuthEnabled);

  let activeCharacter: UiCharacter | null = null;
  let activeStep = 0;
  let busy = false;

  let cfConnected = false;
  let cfAccounts: CfAccountEntry[] = [];
  let selectedCfAccountId = '';
  let cfScriptName = DEFAULT_CF_PROXY_SCRIPT_NAME;
  let cfProxyUrl: string | null = null;
  let cfProxyUrlInputVal = '';

  let hfConnected = false;
  let hfWhoami: HfWhoamiResult | null = null;
  let hfAssessment: HfOnboardingAssessment | null = null;
  let hfGatedChecks: HfGatedModelCheck[] = [];
  let hfSpaceName = UNIFIED_CREATIVE_SPACE_DEFAULT_NAME;
  let hfOrganization = '';
  let hfPrivate = true;
  let hfMcpServer = true;
  let deployedSpace: HfCreatedSpace | null = null;
  let uploadedCommit: HfUploadedSpaceCommit | null = null;

  let advancedDrawerOpen = false;
  let activeCrusoeStep = 0;

  let statusKind: 'info' | 'ok' | 'warn' | 'danger' = 'info';
  let statusMessage = !nativeOAuthEnabled
    ? 'Sandboxed build: native loopback OAuth is disabled. Deploy your Worker proxy or ZeroGPU Space via CLI and connect with an HTTPS Remote /mcp or proxy URL.'
    : ipc
      ? 'Step 1: Connect Cloudflare (PKCE), then Step 2: Connect Hugging Face for your $0/mo unified ZeroGPU Space.'
      : 'Browser preview mode: 2-step Cloudflare + Hugging Face ZeroGPU plan active ($0/mo idle). Open the desktop app for native PKCE OAuth and Wax Seal deploys.';

  const setStatus = (kind: 'info' | 'ok' | 'warn' | 'danger', message: string): void => {
    statusKind = kind;
    statusMessage = message;
  };

  const getState = (): CreativeTerraceStateSnapshot => ({
    activeStep,
    cfConnected,
    cfAccounts: [...cfAccounts],
    selectedCfAccountId,
    cfScriptName,
    cfProxyUrl,
    hfConnected,
    hfWhoami,
    hfAssessment,
    hfGatedChecks: [...hfGatedChecks],
    hfSpaceName,
    hfOrganization,
    hfPrivate,
    hfMcpServer,
    deployedSpace,
    uploadedCommit,
    advancedDrawerOpen,
    activeCrusoeStep,
    lastStatusMessage: statusMessage,
  });

  const refreshWhoami = async (): Promise<void> => {
    if (!ipc) return;
    const who = await ipc.hfWhoami();
    hfWhoami = who;
    hfAssessment = evaluateHfOnboardingAccount(who);
    if (hfAssessment.eligible) {
      setStatus('ok', hfAssessment.summary);
    } else {
      setStatus('warn', `${hfAssessment.summary} ${hfAssessment.proGuidance}`);
    }
  };

  const buildStep1Cloudflare = (): HTMLElement => {
    const pane = makeEl('div', 'terrace-step-detail');
    pane.id = 'ctStep1Pane';
    pane.dataset.stepPane = '0';

    const step = CREATIVE_ONBOARDING_STEPS[0];
    pane.append(
      makeEl('strong', undefined, step.title),
      makeEl('p', 'consent-copy', step.detail),
    );
    if (!cfProxyBundleConfigured) {
      pane.appendChild(
        makeEl(
          'p',
          'consent-copy',
          'No creative_proxy Worker bundle is loaded in this desktop build. Connect Cloudflare PKCE or paste an existing CLI-deployed HTTPS proxy URL below.',
        ),
      );
    }

    if (!nativeOAuthEnabled) {
      const guidance = makeEl(
        'p',
        'consent-copy',
        onProxyUrlReady
          ? 'Native Cloudflare PKCE OAuth is unavailable in this sandboxed build. Deploy your proxy Worker externally via CLI and paste its HTTPS proxy URL below, or use an HTTPS Remote /mcp URL in the Setup Wizard.'
          : 'Native Cloudflare PKCE OAuth is unavailable in this sandboxed build. Deploy your proxy Worker externally via CLI and connect using its HTTPS Remote /mcp URL in the Setup Wizard.',
      );
      guidance.id = 'ctCfStoreGuidance';
      pane.appendChild(guidance);
    }

    const actions = makeEl('div', 'terrace-actions');
    const connectBtn = makeEl('button', 'btn btn-primary', 'Connect Cloudflare (PKCE)');
    connectBtn.type = 'button';
    connectBtn.id = 'ctCfConnectBtn';
    connectBtn.hidden = !nativeOAuthEnabled;
    connectBtn.disabled = !canUseNativeOAuth || busy;
    connectBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        setStatus('info', 'Waiting for Cloudflare browser PKCE sign-in...');
        rerender();
        try {
          const ok = await ipc.cfConnect();
          if (ok) {
            cfConnected = true;
            cfAccounts = [];
            selectedCfAccountId = '';
            cfAccounts = normalizeCfAccounts(await ipc.cfAccounts());
            if (cfAccounts[0]) {
              selectedCfAccountId = cfAccounts[0].id;
            }
            setStatus('ok', `Cloudflare connected (${cfAccounts.length} account(s) available). Tokens stay in native Rust memory.`);
          } else {
            cfConnected = false;
            cfAccounts = [];
            selectedCfAccountId = '';
            setStatus('warn', 'Cloudflare sign-in did not complete.');
          }
        } catch (err) {
          setStatus('danger', `Cloudflare sign-in failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const disconnectBtn = makeEl('button', 'btn btn-ghost', 'Revoke Setup Token');
    disconnectBtn.type = 'button';
    disconnectBtn.id = 'ctCfDisconnectBtn';
    disconnectBtn.hidden = !nativeOAuthEnabled;
    disconnectBtn.disabled = !canUseNativeOAuth || busy || !cfConnected;
    disconnectBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        try {
          await ipc.cfDisconnect();
          cfConnected = false;
          cfAccounts = [];
          selectedCfAccountId = '';
          setStatus('ok', 'Cloudflare setup OAuth token revoked.');
        } catch (err) {
          setStatus('danger', `Cloudflare revoke failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    actions.append(connectBtn, disconnectBtn);
    pane.appendChild(actions);

    if (cfAccounts.length > 0) {
      const acctField = makeEl('label', 'terrace-field');
      acctField.appendChild(makeEl('span', undefined, 'Target Cloudflare Account'));
      const sel = makeEl('select', 'select');
      sel.id = 'ctCfAccountSelect';
      for (const acct of cfAccounts) {
        const opt = makeEl('option', undefined, `${acct.name} (${acct.id})`);
        opt.value = acct.id;
        opt.selected = acct.id === selectedCfAccountId;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        selectedCfAccountId = sel.value;
        rerender();
      });
      acctField.appendChild(sel);
      pane.appendChild(acctField);
    }

    const scriptField = makeEl('label', 'terrace-field');
    scriptField.appendChild(makeEl('span', undefined, 'Proxy Worker Script Name'));
    const scriptInput = makeEl('input', 'input');
    scriptInput.type = 'text';
    scriptInput.id = 'ctCfScriptInput';
    scriptInput.value = cfScriptName;
    scriptInput.placeholder = DEFAULT_CF_PROXY_SCRIPT_NAME;
    scriptField.appendChild(scriptInput);
    pane.appendChild(scriptField);

    const deployBtn = makeEl('button', 'btn btn-secondary', 'Deploy Worker Proxy (Wax Seal)');
    deployBtn.type = 'button';
    deployBtn.id = 'ctCfDeployProxyBtn';
    deployBtn.hidden = !nativeOAuthEnabled;

    const planPre = makeEl('pre', 'code-snippet', '');
    planPre.id = 'ctCfPlanPreview';

    const syncCfPreview = (): void => {
      try {
        const cleanScript = validateWorkerScriptName(cfScriptName || DEFAULT_CF_PROXY_SCRIPT_NAME);
        const req = buildCfProxyDeployRequest({
          accountId: selectedCfAccountId || null,
          scriptName: cleanScript,
          bundleKey: cfProxyBundleConfigured ? 'creative_proxy' : null,
        });
        planPre.textContent = JSON.stringify(req, null, 2);
        deployBtn.disabled = !canUseNativeOAuth || busy || !cfConnected || !cfProxyBundleConfigured;
      } catch (err) {
        planPre.textContent = err instanceof Error ? err.message : String(err);
        deployBtn.disabled = true;
      }
    };

    scriptInput.addEventListener('input', () => {
      cfScriptName = scriptInput.value.trim();
      syncCfPreview();
    });
    scriptInput.addEventListener('change', () => {
      cfScriptName = scriptInput.value.trim();
      syncCfPreview();
    });

    deployBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc || !cfConnected || !cfProxyBundleConfigured || busy) return;
      let freshReq: ReturnType<typeof buildCfProxyDeployRequest>;
      try {
        const cleanScript = validateWorkerScriptName(cfScriptName || DEFAULT_CF_PROXY_SCRIPT_NAME);
        freshReq = buildCfProxyDeployRequest({
          accountId: selectedCfAccountId || null,
          scriptName: cleanScript,
          bundleKey: 'creative_proxy',
        });
      } catch (err) {
        setStatus('warn', err instanceof Error ? err.message : String(err));
        rerender();
        return;
      }
      void (async () => {
        busy = true;
        setStatus('info', 'Opening Wax Seal approval window for Cloudflare Worker proxy deploy...');
        rerender();
        try {
          const result = await ipc.cfDeploy(freshReq);
          cfProxyUrl = result.workerUrl;
          cfProxyUrlInputVal = result.workerUrl;
          onProxyUrlReady?.(result.workerUrl);
          setStatus('ok', `Cloudflare Worker proxy deployed at ${result.workerUrl}. Proceed to Step 2.`);
        } catch (err) {
          setStatus('danger', `Worker proxy deploy failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    syncCfPreview();

    const nextBtn = makeEl('button', 'btn btn-ghost', 'Next: Step 2 ZeroGPU Space');
    nextBtn.type = 'button';
    nextBtn.id = 'ctGoStep2Btn';
    nextBtn.addEventListener('click', () => {
      activeStep = 1;
      rerender();
    });

    const deployActions = makeEl('div', 'terrace-actions');
    deployActions.append(deployBtn, nextBtn);
    pane.appendChild(deployActions);

    if (nativeOAuthEnabled || onProxyUrlReady) {
      const urlField = makeEl('label', 'terrace-field');
      urlField.appendChild(makeEl('span', undefined, 'Existing Proxy Worker HTTPS URL (optional, if deployed via CLI)'));
      const urlRow = makeEl('div', 'terrace-actions');
      const urlInput = makeEl('input', 'input');
      urlInput.type = 'url';
      urlInput.id = 'ctCfProxyUrlInput';
      urlInput.value = cfProxyUrlInputVal;
      urlInput.placeholder = 'https://colympus-creative-proxy.your-subdomain.workers.dev';
      urlInput.addEventListener('input', () => {
        cfProxyUrlInputVal = urlInput.value;
      });
      const saveUrlBtn = makeEl('button', 'btn btn-ghost', 'Use Proxy URL');
      saveUrlBtn.type = 'button';
      saveUrlBtn.id = 'ctCfSaveProxyUrlBtn';
      saveUrlBtn.addEventListener('click', () => {
        const valid = validateProxyUrl(cfProxyUrlInputVal);
        if (!valid) {
          setStatus('warn', 'Enter a valid https:// Worker proxy URL with no embedded credentials.');
        } else {
          cfProxyUrl = valid;
          cfProxyUrlInputVal = valid;
          onProxyUrlReady?.(valid);
          setStatus('ok', `Using Cloudflare Worker proxy ${valid}.`);
        }
        rerender();
      });
      urlRow.append(urlInput, saveUrlBtn);
      urlField.appendChild(urlRow);
      pane.appendChild(urlField);
    }

    if (cfProxyUrl) {
      pane.appendChild(makeEl('p', 'terrace-status', `Active proxy: ${cfProxyUrl}`));
    }

    pane.appendChild(planPre);

    return pane;
  };

  const buildStep2HuggingFace = (): HTMLElement => {
    const pane = makeEl('div', 'terrace-step-detail');
    pane.id = 'ctStep2Pane';
    pane.dataset.stepPane = '1';

    const step = CREATIVE_ONBOARDING_STEPS[1];
    pane.append(
      makeEl('strong', undefined, step.title),
      makeEl('p', 'consent-copy', step.detail),
    );

    if (!nativeOAuthEnabled) {
      const guidance = makeEl(
        'p',
        'consent-copy',
        'Native Hugging Face PKCE OAuth is unavailable in this sandboxed build. Deploy your ZeroGPU Space on huggingface.co or via CLI, then connect using its HTTPS Remote /mcp URL in the Setup Wizard.',
      );
      guidance.id = 'ctHfStoreGuidance';
      pane.appendChild(guidance);
    }

    const actions = makeEl('div', 'terrace-actions');
    const connectBtn = makeEl('button', 'btn btn-primary', 'Connect Hugging Face (PKCE)');
    connectBtn.type = 'button';
    connectBtn.id = 'ctHfConnectBtn';
    connectBtn.hidden = !nativeOAuthEnabled;
    connectBtn.disabled = !canUseNativeOAuth || busy;
    connectBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        setStatus('info', 'Waiting for Hugging Face browser PKCE sign-in...');
        rerender();
        try {
          const ok = await ipc.hfConnect();
          // Clear any prior account's eligibility/state before refreshing whoami so a failed check fails closed.
          hfWhoami = null;
          hfAssessment = null;
          hfGatedChecks = [];
          hfOrganization = '';
          deployedSpace = null;
          uploadedCommit = null;
          if (ok) {
            hfConnected = true;
            await refreshWhoami();
          } else {
            hfConnected = false;
            setStatus('warn', 'Hugging Face sign-in did not complete.');
          }
        } catch (err) {
          setStatus('danger', `Hugging Face sign-in failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const refreshBtn = makeEl('button', 'btn btn-secondary', 'Refresh Account Check');
    refreshBtn.type = 'button';
    refreshBtn.id = 'ctHfRefreshBtn';
    refreshBtn.hidden = !nativeOAuthEnabled;
    refreshBtn.disabled = !canUseNativeOAuth || busy || !hfConnected;
    refreshBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        rerender();
        try {
          await refreshWhoami();
        } catch (err) {
          setStatus('danger', `hf_whoami failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const disconnectBtn = makeEl('button', 'btn btn-ghost', 'Disconnect Hugging Face');
    disconnectBtn.type = 'button';
    disconnectBtn.id = 'ctHfDisconnectBtn';
    disconnectBtn.hidden = !nativeOAuthEnabled;
    disconnectBtn.disabled = !canUseNativeOAuth || busy || !hfConnected;
    disconnectBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        try {
          await ipc.hfDisconnect();
          hfConnected = false;
          hfWhoami = null;
          hfAssessment = null;
          hfGatedChecks = [];
          hfOrganization = '';
          deployedSpace = null;
          uploadedCommit = null;
          setStatus('ok', 'Hugging Face OAuth session disconnected and cleared from native keychain.');
        } catch (err) {
          setStatus('danger', `Disconnect failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    actions.append(connectBtn, refreshBtn, disconnectBtn);
    pane.appendChild(actions);

    const eligBox = makeEl('div', 'terrace-eligibility');
    eligBox.id = 'ctHfEligibilityBox';
    eligBox.dataset.tier = hfAssessment?.tier ?? 'unknown';
    if (hfAssessment) {
      const badgeVariant = hfAssessment.eligible ? 'ok' : 'warn';
      eligBox.append(
        makePill(hfAssessment.badgeLabel, badgeVariant),
        makeEl('p', 'consent-copy', hfAssessment.summary),
        makeEl('p', 'consent-copy', `Quota: ${hfAssessment.quotaLabel} | Idle cost: $0/mo`),
        makeEl('p', 'consent-copy', hfAssessment.proGuidance),
      );
      if (!hfAssessment.eligible) {
        eligBox.appendChild(makeEl('p', 'consent-copy', hfAssessment.crusoeFallbackHint));
      }
    } else {
      eligBox.append(
        makePill('Eligibility Not Checked', 'info'),
        makeEl(
          'p',
          'consent-copy',
          `Free Hugging Face accounts (>${CREATIVE_ZEROGPU_SPEC.minFreeAccountAgeDays} days old, verified email) get up to ${CREATIVE_ZEROGPU_SPEC.freeMaxSpaces} ZeroGPU Spaces at $0/mo idle. Newer accounts (<${CREATIVE_ZEROGPU_SPEC.minFreeAccountAgeDays} days) can opt into HF PRO ($${CREATIVE_ZEROGPU_SPEC.proMonthlyUsd}/mo flat, Automatic Recharge OFF) or use the Crusoe fallback below.`,
        ),
      );
    }
    pane.appendChild(eligBox);

    const gatedRow = makeEl('div', 'terrace-actions');
    const gatedBtn = makeEl('button', 'btn btn-ghost', 'Check Gated Models (5 Agents)');
    gatedBtn.type = 'button';
    gatedBtn.id = 'ctHfCheckGatedBtn';
    gatedBtn.hidden = !nativeOAuthEnabled;
    gatedBtn.disabled = !canUseNativeOAuth || busy || !hfConnected;
    gatedBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc) return;
      void (async () => {
        busy = true;
        setStatus('info', 'Checking gated model access via native Hugging Face bridge...');
        rerender();
        try {
          hfGatedChecks = await ipc.hfCheckGatedModels(CREATIVE_STUDIO_AGENTS.map((a) => a.modelId));
          const blockedCount = hfGatedChecks.filter((c) => !c.accessGranted).length;
          setStatus(
            blockedCount === 0 ? 'ok' : 'warn',
            blockedCount === 0
              ? 'All 5 Creative Hero Agent models are accessible.'
              : `${blockedCount} model(s) need licence approval on huggingface.co before first download.`,
          );
        } catch (err) {
          setStatus('danger', `Gated model check failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    gatedRow.appendChild(gatedBtn);
    pane.appendChild(gatedRow);

    if (hfGatedChecks.length > 0) {
      const list = makeEl('ul', 'terrace-gated-list');
      list.id = 'ctHfGatedList';
      for (const item of hfGatedChecks) {
        const li = makeEl('li');
        li.appendChild(
          makePill(item.accessGranted ? 'Accessible' : item.status, item.accessGranted ? 'ok' : 'warn'),
        );
        li.appendChild(makeEl('span', undefined, ` ${item.modelId} `));
        const safeAccept = validateSafeHfUrl(item.acceptUrl);
        if (safeAccept && !item.accessGranted) {
          const link = makeEl('a', undefined, 'Accept licence');
          link.href = safeAccept;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          li.appendChild(link);
        }
        list.appendChild(li);
      }
      pane.appendChild(list);
    }

    const cfgGrid = makeEl('div', 'terrace-controls');
    const nameField = makeEl('label', 'terrace-field');
    nameField.appendChild(makeEl('span', undefined, 'Unified Space Name'));
    const nameInput = makeEl('input', 'input');
    nameInput.type = 'text';
    nameInput.id = 'ctHfSpaceNameInput';
    nameInput.value = hfSpaceName;
    nameInput.placeholder = UNIFIED_CREATIVE_SPACE_DEFAULT_NAME;
    nameField.appendChild(nameInput);
    cfgGrid.appendChild(nameField);

    if (hfWhoami && hfWhoami.orgs.length > 0) {
      const orgField = makeEl('label', 'terrace-field');
      orgField.appendChild(makeEl('span', undefined, 'Owner Namespace'));
      const orgSelect = makeEl('select', 'select');
      orgSelect.id = 'ctHfOrgSelect';
      const personalOpt = makeEl('option', undefined, `@${hfWhoami.username} (personal)`);
      personalOpt.value = '';
      personalOpt.selected = hfOrganization === '';
      orgSelect.appendChild(personalOpt);
      for (const org of hfWhoami.orgs) {
        const opt = makeEl('option', undefined, org.name);
        opt.value = org.name;
        opt.selected = hfOrganization === org.name;
        orgSelect.appendChild(opt);
      }
      orgSelect.addEventListener('change', () => {
        hfOrganization = orgSelect.value;
        rerender();
      });
      orgField.appendChild(orgSelect);
      cfgGrid.appendChild(orgField);
    }
    pane.appendChild(cfgGrid);

    const toggleRow = makeEl('div', 'terrace-actions');
    const privLbl = makeEl('label', 'checkbox-label');
    const privChk = makeEl('input');
    privChk.type = 'checkbox';
    privChk.id = 'ctHfPrivateCheck';
    privChk.checked = hfPrivate;
    privChk.addEventListener('change', () => {
      hfPrivate = privChk.checked;
      rerender();
    });
    privLbl.append(privChk, makeEl('span', undefined, 'Private Space (recommended default)'));

    const mcpLbl = makeEl('label', 'checkbox-label');
    const mcpChk = makeEl('input');
    mcpChk.type = 'checkbox';
    mcpChk.id = 'ctHfMcpCheck';
    mcpChk.checked = hfMcpServer;
    mcpChk.addEventListener('change', () => {
      hfMcpServer = mcpChk.checked;
      rerender();
    });
    mcpLbl.append(mcpChk, makeEl('span', undefined, 'Enable Gradio 5 MCP Server'));
    toggleRow.append(privLbl, mcpLbl);
    pane.appendChild(toggleRow);

    const deployBtn = makeEl('button', 'btn btn-primary', 'Deploy Unified ZeroGPU Space (Wax Seal)');
    deployBtn.type = 'button';
    deployBtn.id = 'ctHfDeployBtn';
    deployBtn.hidden = !nativeOAuthEnabled;

    const planPre = makeEl('pre', 'code-snippet', '');
    planPre.id = 'ctHfPlanPreview';

    const syncHfPreview = (): void => {
      try {
        const cleanSpaceName = validateSpaceName(hfSpaceName || UNIFIED_CREATIVE_SPACE_DEFAULT_NAME);
        const previewFiles = buildUnifiedCreativeSpaceFiles({
          spaceName: cleanSpaceName,
          title: UNIFIED_CREATIVE_SPACE_TITLE,
          privateSpace: hfPrivate,
          mcpServer: hfMcpServer,
        });
        planPre.textContent = JSON.stringify(
          {
            space: hfOrganization ? `${hfOrganization}/${cleanSpaceName}` : cleanSpaceName,
            sdk: CREATIVE_ZEROGPU_SPEC.sdk,
            sdk_version: CREATIVE_ZEROGPU_SPEC.sdkVersion,
            hardware: CREATIVE_ZEROGPU_SPEC.hardware,
            private: hfPrivate,
            mcp_server: hfMcpServer,
            idle_usd_per_month: 0,
            agents: CREATIVE_STUDIO_AGENTS.map((a) => a.slug),
            files: previewFiles.map((f) => f.path),
            credential_custody: 'Native OS Keychain PKCE OAuth (zero tokens in WebView JS)',
          },
          null,
          2,
        );
        deployBtn.disabled = !canUseNativeOAuth || busy || !hfConnected || !hfAssessment?.eligible;
      } catch (err) {
        planPre.textContent = err instanceof Error ? err.message : String(err);
        deployBtn.disabled = true;
      }
    };

    nameInput.addEventListener('input', () => {
      hfSpaceName = nameInput.value.trim();
      syncHfPreview();
    });
    nameInput.addEventListener('change', () => {
      hfSpaceName = nameInput.value.trim();
      syncHfPreview();
    });

    deployBtn.addEventListener('click', () => {
      if (!canUseNativeOAuth || !ipc || busy || !hfConnected || !hfAssessment?.eligible) return;
      let cleanSpaceName: string;
      let createReq: ReturnType<typeof buildHfCreateSpaceRequest>;
      try {
        cleanSpaceName = validateSpaceName(hfSpaceName || UNIFIED_CREATIVE_SPACE_DEFAULT_NAME);
        createReq = buildHfCreateSpaceRequest({
          spaceName: cleanSpaceName,
          organization: hfOrganization || null,
          privateSpace: hfPrivate,
          hardware: 'zero-gpu',
        });
      } catch (err) {
        setStatus('warn', err instanceof Error ? err.message : String(err));
        rerender();
        return;
      }
      void (async () => {
        busy = true;
        setStatus('info', 'Opening Wax Seal approval window to create your private ZeroGPU Space...');
        rerender();
        try {
          const created = await ipc.hfCreateSpace(createReq);
          deployedSpace = created;
          setStatus('info', `Space ${created.repoId} ready. Opening Wax Seal approval to upload 5-agent runtime...`);
          rerender();

          const uploadReq = buildHfUploadSpaceRequest({
            repoId: created.repoId,
            spaceName: cleanSpaceName,
            title: UNIFIED_CREATIVE_SPACE_TITLE,
            privateSpace: created.private,
            mcpServer: hfMcpServer,
          });
          const commit = await ipc.hfUploadSpace(uploadReq);
          uploadedCommit = commit;
          setStatus(
            'ok',
            `Deployed unified ZeroGPU Space ${created.repoId} (${commit.fileCount} files, $0/mo idle). Set a read-only HF_TOKEN Space Secret on Hugging Face only if using gated weights.`,
          );
        } catch (err) {
          setStatus('danger', `Space deployment failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    syncHfPreview();
    pane.appendChild(deployBtn);

    if (deployedSpace) {
      const safeSpaceUrl = validateSafeHfUrl(deployedSpace.url);
      const resultBox = makeEl('p', 'terrace-status');
      resultBox.appendChild(makeEl('span', undefined, `Deployed: ${deployedSpace.repoId} `));
      if (safeSpaceUrl) {
        const link = makeEl('a', undefined, 'Open Space');
        link.id = 'ctHfSpaceLink';
        link.href = safeSpaceUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        resultBox.appendChild(link);
      }
      if (uploadedCommit?.commitOid) {
        resultBox.appendChild(makeEl('span', undefined, ` (commit ${uploadedCommit.commitOid.slice(0, 8)})`));
      }
      pane.appendChild(resultBox);
    }

    pane.appendChild(planPre);

    return pane;
  };

  const buildAdvancedCrusoeDrawer = (character: UiCharacter): HTMLDetailsElement => {
    const drawer = makeEl('details', 'drawer terrace-advanced-drawer');
    drawer.id = 'crusoeAdvancedDrawer';
    drawer.open = advancedDrawerOpen;
    drawer.addEventListener('toggle', () => {
      advancedDrawerOpen = drawer.open;
    });

    drawer.appendChild(
      makeEl('summary', undefined, 'Advanced: Dedicated VM (Crusoe l40s-48gb.1x fallback)'),
    );

    const body = makeEl('div', 'terrace-advanced-body');
    const estModelGib = character.creative?.estModelGib ?? 16;
    const workspaceGib = computeCrusoeWorkspaceGib(estModelGib);
    const monthlyUsd = estimateCrusoeCosts(estModelGib, 'running').monthlyDiskUsd;

    const estBox = makeEl('div', 'terrace-estimator');
    estBox.appendChild(
      makeEl(
        'p',
        'consent-copy',
        `${character.name} est. weights: ${estModelGib} GiB (goal) | /workspace: ${workspaceGib} GiB | GPU: US$${CRUSOE_HOURLY_USD.toFixed(2)}/hr | OS (128 GB) + /workspace: US$${monthlyUsd.toFixed(2)}/mo while disks exist.`,
      ),
    );

    const rail = makeEl('div', 'terrace-stepper');
    const detail = makeEl('div', 'terrace-step-detail');
    const detailTitle = makeEl('strong');
    const detailCopy = makeEl('p', 'consent-copy');
    const detailCmd = makeEl('pre', 'code-snippet');
    detail.append(detailTitle, detailCopy, detailCmd);

    const buttons: HTMLButtonElement[] = [];
    const syncStep = (): void => {
      const step = CRUSOE_ADVANCED_STEPS[activeCrusoeStep] ?? CRUSOE_ADVANCED_STEPS[0];
      detailTitle.textContent = step.title;
      detailCopy.textContent = step.detail;
      detailCmd.textContent = step.command ?? '';
      buttons.forEach((b, idx) => {
        b.setAttribute('aria-pressed', String(idx === activeCrusoeStep));
      });
    };

    for (const step of CRUSOE_ADVANCED_STEPS) {
      const b = makeEl('button', 'btn btn-ghost terrace-step-btn', step.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        activeCrusoeStep = step.id;
        syncStep();
      });
      buttons.push(b);
      rail.appendChild(b);
    }
    syncStep();

    body.append(estBox, rail, detail);
    drawer.appendChild(body);
    return drawer;
  };

  const buildOnboardingCard = (character: UiCharacter): HTMLElement => {
    const card = makeEl('div', 'terrace-card');
    card.appendChild(
      makeEl('h3', 'terrace-subtitle', '2-Step Creative Studio Onboarding ($0/mo Idle)'),
    );

    const pills = makeEl('div', 'terrace-pills');
    pills.append(
      makePill(cfConnected ? 'CF: Connected' : 'CF: Not Connected', cfConnected ? 'ok' : 'info'),
      makePill(
        hfAssessment
          ? `HF: ${hfAssessment.badgeLabel}`
          : hfConnected
            ? 'HF: Connected'
            : 'HF: Not Connected',
        hfAssessment?.eligible ? 'ok' : hfConnected ? 'warn' : 'info',
      ),
      makePill('Tokens: Native Keychain Only', 'ok'),
    );

    const rail = makeEl('div', 'terrace-stepper');
    rail.id = 'creativeOnboardingStepper';
    for (const step of CREATIVE_ONBOARDING_STEPS) {
      const btn = makeEl('button', 'btn btn-ghost terrace-step-btn', step.label);
      btn.type = 'button';
      btn.dataset.stepBtn = String(step.id);
      btn.setAttribute('aria-pressed', String(step.id === activeStep));
      btn.addEventListener('click', () => {
        activeStep = step.id;
        rerender();
      });
      rail.appendChild(btn);
    }

    const activePane = activeStep === 0 ? buildStep1Cloudflare() : buildStep2HuggingFace();

    const statusBanner = makeEl('p', 'terrace-status-banner', statusMessage);
    statusBanner.id = 'ctOnboardingStatus';
    statusBanner.dataset.kind = statusKind;
    statusBanner.setAttribute('role', 'status');
    statusBanner.setAttribute('aria-live', 'polite');

    card.append(pills, rail, activePane, statusBanner, buildAdvancedCrusoeDrawer(character));
    return card;
  };

  const rerender = (): void => {
    if (!container || !activeCharacter) return;
    if (activeCharacter.wing !== 'creative_terrace' || !activeCharacter.creative) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }

    container.hidden = false;
    container.replaceChildren();

    const head = makeEl('div', 'panel-head');
    const heading = makeEl('h2', undefined, `Sunlit Studio Terrace: ${activeCharacter.name}`);
    heading.id = 'creativeTerraceHeading';
    const badgeLabel = uploadedCommit
      ? 'ZeroGPU Unified Space Deployed'
      : 'ZeroGPU 2-Step · Sample Mode (0 XP)';
    const badge = makeEl('span', 'badge badge-mit', badgeLabel);
    head.append(heading, badge);

    const disclosure = makeEl('p', 'consent-copy', activeCharacter.creative.disclosureText);
    const grid = makeEl('div', 'two-col');
    grid.append(buildMiniGameCard(activeCharacter), buildOnboardingCard(activeCharacter));

    container.append(head, disclosure, grid);
  };

  const render = (character: UiCharacter): void => {
    activeCharacter = character;
    rerender();
  };

  return { render, getState };
}

export function renderCreativeTerrace(container: HTMLElement | null, character: UiCharacter): void {
  const controller = createCreativeTerraceController({ container, ipc: null });
  controller.render(character);
}
