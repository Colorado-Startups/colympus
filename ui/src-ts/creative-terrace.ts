// SPDX-License-Identifier: Apache-2.0
// Sunlit Studio Terrace: Interactive Sample-Mode mini-games and GitHub + Crusoe l40s-48gb.1x onboarding.
// Strict CSP: pure DOM APIs only (zero innerHTML, zero inline scripts, zero dark mode).

import {
  computeWorkspaceDiskGib,
  CRUSOE_L40S_SPEC,
  estimateCrusoeCosts,
} from '../../runtime/crusoe.ts';
import type { UiCharacter } from './types.ts';

export const CRUSOE_HOURLY_USD = CRUSOE_L40S_SPEC.hourlyUsd;
export const CRUSOE_DISK_USD_PER_GIB_MONTH = CRUSOE_L40S_SPEC.diskMonthlyUsdPerGib;
export const CRUSOE_OS_DISK_GB = CRUSOE_L40S_SPEC.osDiskGb;

export interface CrusoeStepDef {
  readonly id: number;
  readonly label: string;
  readonly title: string;
  readonly detail: string;
  readonly command: string;
}

export const ONBOARDING_STEPS: readonly CrusoeStepDef[] = Object.freeze([
  {
    id: 0,
    label: '0. Sample',
    title: 'Step 0: $0 Instant Sample Mode',
    detail: 'Learn every Creative Hero Agent mini-game offline with zero accounts, zero downloads, and 0 XP awarded.',
    command: '# Offline preview active in Colympus (0 GPU charges)',
  },
  {
    id: 1,
    label: '1. GitHub',
    title: 'Step 1: Private GitHub Vault',
    detail: 'Save workflow presets and product.lock in a private GitHub repo whose .gitignore blocks all 15 weight extensions.',
    command: 'gh auth status # zero weights or secrets ever enter GitHub',
  },
  {
    id: 2,
    label: '2. Crusoe',
    title: 'Step 2: Crusoe Auth & Pre-Flight',
    detail: 'Verify crusoe whoami, compute /workspace disk size, run HF gated-repo HEAD checks, and review the cost card.',
    command: 'crusoe whoami # checks l40s-48gb.1x in us-east1-a / us-southcentral1-a',
  },
  {
    id: 3,
    label: '3. Provision',
    title: 'Step 3: Wax Seal & Provision VM',
    detail: 'Confirm the SHA-256 plan digest before creating the blank-checked ext4 disk and l40s-48gb.1x VM (60m auto-shutdown).',
    command: '# Preview template (run from character-kit runtime/crusoe/): bash create-vm.sh',
  },
  {
    id: 4,
    label: '4. Licences',
    title: 'Step 4: Fail-Closed Licence Gate',
    detail: 'Read every model licence over ssh -t and type accept before downloading a single byte. Optional HF_TOKEN uses mode 0600.',
    command: '# Preview template: ssh -t ubuntu@<public_ip> sudo bash /var/tmp/crusoe-incoming/startup.sh accept',
  },
  {
    id: 5,
    label: '5. Tunnel',
    title: 'Step 5: Loopback SSH Tunnel',
    detail: 'ComfyUI binds strictly to 127.0.0.1:8188 with no CORS header and ComfyUI-Manager security_level = strong.',
    command: '# Preview template: ssh -N -L 8188:127.0.0.1:8188 -o UserKnownHostsFile=~/.ssh/known_hosts-<vm> ubuntu@<public_ip>',
  },
  {
    id: 6,
    label: '6. Operate',
    title: 'Step 6: Pause, Resume & Delete',
    detail: 'Stop halts GPU billing ($1.50/hr); OS (128 GB) + /workspace disks keep billing ($0.08/GiB-mo) until deleted.',
    command: '# Preview template (character-kit runtime/crusoe/): bash stop-vm.sh <vm> | bash delete-vm.sh <vm>',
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

let activeOnboardingStep = 0;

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

let previewAudioCtx: AudioContext | null = null;

function playPreviewTone(freq: number, dur = 0.14): void {
  try {
    const Ctor = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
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

function buildCrusoeOnboardingCard(character: UiCharacter): HTMLElement {
  const card = makeEl('div', 'terrace-card');
  card.appendChild(
    makeEl('h3', 'terrace-subtitle', 'GitHub + Crusoe Cloud l40s-48gb.1x Onboarding'),
  );

  const rail = makeEl('div', 'terrace-stepper');
  const detail = makeEl('div', 'terrace-step-detail');
  const detailTitle = makeEl('strong');
  const detailCopy = makeEl('p', 'consent-copy');
  const detailCmd = makeEl('pre', 'code-snippet');
  detail.append(detailTitle, detailCopy, detailCmd);

  const buttons: HTMLButtonElement[] = [];
  const syncStep = (): void => {
    const step = ONBOARDING_STEPS[activeOnboardingStep] ?? ONBOARDING_STEPS[0];
    detailTitle.textContent = step.title;
    detailCopy.textContent = step.detail;
    detailCmd.textContent = step.command;
    buttons.forEach((b, idx) => {
      b.setAttribute('aria-pressed', String(idx === activeOnboardingStep));
    });
  };

  for (const step of ONBOARDING_STEPS) {
    const b = makeEl('button', 'btn btn-ghost terrace-step-btn', step.label);
    b.type = 'button';
    b.addEventListener('click', () => {
      activeOnboardingStep = step.id;
      syncStep();
    });
    buttons.push(b);
    rail.appendChild(b);
  }
  syncStep();

  const estBox = makeEl('div', 'terrace-estimator');
  const estModelGib = character.creative?.estModelGib ?? 16;
  const workspaceGib = computeCrusoeWorkspaceGib(estModelGib);
  const monthlyUsd = estimateCrusoeCosts(estModelGib, 'running').monthlyDiskUsd;
  estBox.appendChild(
    makeEl(
      'p',
      'consent-copy',
      `${character.name} est. weights: ${estModelGib} GiB (goal) | /workspace: ${workspaceGib} GiB | GPU: US$${CRUSOE_HOURLY_USD.toFixed(2)}/hr | OS (128 GB) + /workspace: US$${monthlyUsd.toFixed(2)}/mo while disks exist.`,
    ),
  );
  card.append(rail, detail, estBox);
  return card;
}

export function renderCreativeTerrace(container: HTMLElement | null, character: UiCharacter): void {
  if (!container) return;
  if (character.wing !== 'creative_terrace' || !character.creative) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }

  container.hidden = false;
  container.replaceChildren();

  const head = makeEl('div', 'panel-head');
  const heading = makeEl('h2', undefined, `Sunlit Studio Terrace: ${character.name}`);
  heading.id = 'creativeTerraceHeading';
  const badge = makeEl('span', 'badge badge-mit', 'Crusoe l40s-48gb.1x · Sample Mode (0 XP)');
  head.append(heading, badge);

  const disclosure = makeEl('p', 'consent-copy', character.creative.disclosureText);
  const grid = makeEl('div', 'two-col');
  grid.append(buildMiniGameCard(character), buildCrusoeOnboardingCard(character));

  container.append(head, disclosure, grid);
}
