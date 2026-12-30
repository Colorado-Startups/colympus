// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type {
  CharacterKitIpc,
  HfCreatedSpace,
  HfCreateSpaceRequest,
  HfGatedModelCheck,
  HfUploadedSpaceCommit,
  HfUploadSpaceRequest,
  HfWhoamiResult,
} from '@colorado-startups/character-kit/app';
import {
  HF_ZEROGPU_SPEC,
  selectZeroGpuSlice,
  validateSpaceBundle,
} from '@colorado-startups/character-kit/hf-spaces';
import { decideLicence, loadLicenceClasses } from '../policy/licence-policy.ts';
import { computeWorkspaceDiskGib, CRUSOE_L40S_SPEC, estimateCrusoeCosts } from '../runtime/crusoe.ts';
import { CHARACTERS, ROSTER_MANIFEST } from '../roster/index.ts';
import {
  buildUnifiedCreativeSpaceFiles,
  CREATIVE_STUDIO_AGENTS,
  CREATIVE_ZEROGPU_SPEC,
  evaluateHfOnboardingAccount,
  selectCreativeZeroGpuSlice,
} from '../ui/src-ts/creative-terrace-contract.ts';
import {
  computeCrusoeMonthlyDiskUsd,
  computeCrusoeWorkspaceGib,
  createCreativeTerraceController,
  CREATIVE_ONBOARDING_STEPS,
  CRUSOE_ADVANCED_STEPS,
  evaluateVidionysGate,
  evaluateVocalrieState,
} from '../ui/src-ts/creative-terrace.ts';
import { createColympusQuestController } from '../ui/src-ts/quests.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class FakeEl {
  tagName: string;
  id = '';
  className = '';
  type = '';
  textContent = '';
  value = '';
  placeholder = '';
  title = '';
  href = '';
  target = '';
  rel = '';
  disabled = false;
  hidden = false;
  checked = false;
  open = false;
  selected = false;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: FakeEl[] = [];
  listeners = new Map<string, Array<(ev?: unknown) => unknown>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  appendChild(child: FakeEl): FakeEl {
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes: FakeEl[]): void {
    this.children = [...nodes];
  }

  setAttribute(name: string, val: string): void {
    this.attributes[name] = val;
  }

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  addEventListener(event: string, fn: (ev?: unknown) => unknown): void {
    const list = this.listeners.get(event) ?? [];
    list.push(fn);
    this.listeners.set(event, list);
  }

  dispatch(event: string, ev?: unknown): void {
    for (const fn of this.listeners.get(event) ?? []) {
      fn(ev);
    }
  }

  findAll(predicate: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    if (predicate(this)) out.push(this);
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }

  findById(id: string): FakeEl | undefined {
    return this.findAll((el) => el.id === id)[0];
  }

  textDeep(): string {
    return [this.textContent, ...this.children.map((c) => c.textDeep())].join(' ');
  }
}

async function flushAsync(): Promise<void> {
  await new Promise((r) => setTimeout(r, 15));
}

function makeWhoami(overrides: Partial<HfWhoamiResult>): HfWhoamiResult {
  return {
    id: '650000000000000000000001',
    username: 'founder-builder',
    fullname: 'Founder Builder',
    isPro: false,
    emailVerified: true,
    canPay: false,
    createdAtUnix: 1_700_000_000,
    eligibility: {
      eligible: true,
      tier: 'free',
      maxZerogpuSpaces: 2,
      quotaMultiplier: 1,
      accountAgeDays: 120,
      reasons: [],
    },
    orgs: [{ name: 'co-startups-lab', fullname: 'CO Startups Lab', role: 'admin' }],
    ...overrides,
  };
}

test('all 5 Creative Hero Agents pass Pragmatic OSS decideLicence() === default and fit 48 GB VRAM', () => {
  const classes = loadLicenceClasses();
  const creative = CHARACTERS.filter((c) => c.wing === 'creative_terrace');
  assert.equal(creative.length, 5);
  assert.deepEqual(
    creative.map((c) => c.slug),
    ['magelin', 'vidionys', 'foloki', 'songstrider', 'vocalrie'],
  );

  for (const c of creative) {
    assert.ok(c.creative, `${c.slug} missing creative config`);
    assert.equal(c.runtime, 'crusoe-l40s');
    assert.ok(c.creative.vramGoalGb <= CRUSOE_L40S_SPEC.vramGb, `${c.slug} exceeds 48 GB VRAM`);
    assert.equal(
      decideLicence(
        {
          id: c.creative.licenceId,
          class: c.creative.licenceClass,
          version: c.creative.licenceVersion,
          revenue_cap_usd: c.creative.revenueCapUsd,
          ai_label_required: c.creative.aiLabelRequired,
          attribution_required: c.creative.attributionRequired,
          commercial_model_use: true,
          commercial_outputs: true,
        },
        classes,
      ),
      'default',
      `${c.slug} licence did not resolve to default`,
    );
  }

  // Disqualified Decision 36 models remain refused.
  assert.equal(decideLicence({ id: 'minimax-h3', class: 'territory-limited', territory_excluded: ['US'] }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'fibo-2.0-hf', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'qwen-image-2.1', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'kandinsky-6.0', class: 'territory-limited', territory_excluded: ['US'] }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'voxtral', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'audiox', class: 'noncommercial' }, classes), 'refuse');
  assert.equal(decideLicence({ id: 'mmaudio', class: 'noncommercial' }, classes), 'refuse');
});

test('ZeroGPU spec parity and unified 5-agent Space bundle pass character-kit validateSpaceBundle() and py_compile', () => {
  assert.deepEqual(CREATIVE_ZEROGPU_SPEC, HF_ZEROGPU_SPEC);
  assert.deepEqual(selectCreativeZeroGpuSlice(24), selectZeroGpuSlice(24));
  assert.deepEqual(selectCreativeZeroGpuSlice(39), selectZeroGpuSlice(39));
  assert.deepEqual(selectCreativeZeroGpuSlice(64), selectZeroGpuSlice(64));

  const files = buildUnifiedCreativeSpaceFiles({
    spaceName: 'colympus-creative-studio',
    title: 'Colympus Creative Studio',
    privateSpace: true,
    mcpServer: true,
  });
  const validated = validateSpaceBundle(files);
  assert.equal(validated.ok, true);
  assert.equal(validated.packageId, 'colympus-creative-studio');
  assert.deepEqual(validated.filePaths, [
    'README.md',
    'app.py',
    'licence_gate.py',
    'licences.json',
    'requirements.txt',
  ]);

  const licencesJson = JSON.parse(files.find((f) => f.path === 'licences.json')!.content) as {
    schema: string;
    licences: Array<{ id: string; files: string[] }>;
  };
  assert.equal(licencesJson.schema, 'licences/1');
  assert.equal(licencesJson.licences.length, 5);
  for (const agent of CREATIVE_STUDIO_AGENTS) {
    assert.ok(
      licencesJson.licences.some((l) => l.id === agent.licenceId && l.files.includes(agent.modelId)),
      `Unified licences.json missing ${agent.slug}`,
    );
  }

  const tmp = mkdtempSync(join(os.tmpdir(), 'colympus-hf-bundle-'));
  try {
    for (const f of files) {
      writeFileSync(join(tmp, f.path), f.content, 'utf8');
    }
    execFileSync('python3', ['-m', 'py_compile', join(tmp, 'app.py'), join(tmp, 'licence_gate.py')]);
    const dryRunOut = execFileSync('python3', [join(tmp, 'app.py'), '--dry-run'], { encoding: 'utf8' });
    const dryRun = JSON.parse(dryRunOut) as { ok: boolean; agents: string[]; licenceGate: { ok: boolean } };
    assert.equal(dryRun.ok, true);
    assert.equal(dryRun.licenceGate.ok, true);
    assert.deepEqual(dryRun.agents, ['magelin', 'vidionys', 'foloki', 'songstrider', 'vocalrie']);

    // Negative governance gate checks: fail closed on non-bool strings, case variants, and unknown voice modes.
    const gateCheckPy = `
import json, sys
sys.path.insert(0, ${JSON.stringify(tmp)})
import app
results = {
    "vid_false_str": app.validate_agent_gates("vidionys", "false", "preset", False, False, False),
    "vid_true": app.validate_agent_gates("vidionys", True, "preset", False, False, False),
    "voc_CLONE": app.validate_agent_gates("vocalrie", False, "CLONE", False, False, False),
    "voc_custom": app.validate_agent_gates("vocalrie", False, "custom", False, False, False),
    "voc_str_bools": app.validate_agent_gates("vocalrie", False, "clone", "true", "true", "true"),
    "voc_preset": app.validate_agent_gates("vocalrie", False, "preset", False, False, False),
    "voc_clone_ok": app.validate_agent_gates("vocalrie", False, "clone", True, True, True),
}
print(json.dumps(results))
`;
    const gateRes = JSON.parse(execFileSync('python3', ['-c', gateCheckPy], { encoding: 'utf8' })) as Record<string, string | null>;
    assert.ok(gateRes.vid_false_str, 'vidionys must reject non-bool string "false"');
    assert.equal(gateRes.vid_true, null);
    assert.ok(gateRes.voc_CLONE, 'vocalrie must reject case variant "CLONE"');
    assert.ok(gateRes.voc_custom, 'vocalrie must reject unknown mode "custom"');
    assert.ok(gateRes.voc_str_bools, 'vocalrie must reject non-bool consent strings');
    assert.equal(gateRes.voc_preset, null);
    assert.equal(gateRes.voc_clone_ok, null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // Verify package_id normalization collapses consecutive punctuation like "foo-_bar".
  const normFiles = buildUnifiedCreativeSpaceFiles({ spaceName: 'foo-_bar' });
  const normValidated = validateSpaceBundle(normFiles);
  assert.equal(normValidated.packageId, 'foo-bar');
});

test('evaluateHfOnboardingAccount handles Free (>30d), new (<30d), unverified email, and PRO accounts', () => {
  const freeEligible = evaluateHfOnboardingAccount(makeWhoami({}));
  assert.equal(freeEligible.eligible, true);
  assert.equal(freeEligible.tier, 'free');
  assert.equal(freeEligible.maxSpaces, 2);
  assert.match(freeEligible.summary, /\$0\/mo/);
  assert.match(freeEligible.summary, /5 Creative Hero Agents/);

  const tooNew = evaluateHfOnboardingAccount(
    makeWhoami({
      eligibility: {
        eligible: false,
        tier: 'ineligible',
        maxZerogpuSpaces: 0,
        quotaMultiplier: 0,
        accountAgeDays: 12,
        reasons: [{ kind: 'account-too-new', accountAgeDays: 12, requiredDays: 30 }],
      },
    }),
  );
  assert.equal(tooNew.eligible, false);
  assert.equal(tooNew.tier, 'ineligible');
  assert.equal(tooNew.daysUntilFreeEligible, 18);
  assert.match(tooNew.proGuidance, /\$9\/mo/);
  assert.match(tooNew.proGuidance, /Automatic Recharge OFF/i);
  assert.match(tooNew.crusoeFallbackHint, /Advanced: Dedicated VM/);

  const unverified = evaluateHfOnboardingAccount(
    makeWhoami({
      emailVerified: false,
      eligibility: {
        eligible: false,
        tier: 'ineligible',
        maxZerogpuSpaces: 0,
        quotaMultiplier: 0,
        accountAgeDays: 90,
        reasons: [{ kind: 'email-unverified' }],
      },
    }),
  );
  assert.equal(unverified.eligible, false);
  assert.equal(unverified.needsEmailVerification, true);

  const pro = evaluateHfOnboardingAccount(
    makeWhoami({
      isPro: true,
      eligibility: {
        eligible: true,
        tier: 'pro',
        maxZerogpuSpaces: 10,
        quotaMultiplier: 8,
        accountAgeDays: 4,
        reasons: [],
      },
    }),
  );
  assert.equal(pro.eligible, true);
  assert.equal(pro.tier, 'pro');
  assert.equal(pro.maxSpaces, 10);
  assert.match(pro.summary, /Automatic Recharge OFF/i);
  assert.match(pro.summary, /\$9\/mo/);
});

test('Crusoe l40s-48gb.1x disk sizing and billing formulas match runtime spec', () => {
  assert.equal(computeWorkspaceDiskGib(16), 150);
  assert.equal(computeWorkspaceDiskGib(80), 200);
  assert.equal(computeCrusoeWorkspaceGib(80), 200);
  assert.equal(computeCrusoeMonthlyDiskUsd(200), 26.24);
  assert.deepEqual(estimateCrusoeCosts(80, 'stopped'), {
    workspaceGib: 200,
    osDiskGb: 128,
    hourlyGpuUsd: 0,
    monthlyDiskUsd: 26.24,
  });
  assert.equal(estimateCrusoeCosts(80, 'deleted').monthlyDiskUsd, 0);

  const hermesRs = readFileSync(join(ROOT, 'desktop-linux', 'src-tauri', 'src', 'hermes.rs'), 'utf8');
  for (const c of CHARACTERS) {
    assert.ok(hermesRs.includes(`"${c.slug}"`), `hermes.rs missing ALLOWED_TEAMMATE_SLUGS entry for ${c.slug}`);
  }
});

test('Vidionys Clause 5 gate and Vocalrie Decision 30 voice-cloning consent gate fail closed', () => {
  const lockedVid = evaluateVidionysGate(false, ['hold', 'push', 'pan', 'hold']);
  assert.equal(lockedVid.stageEnabled, false);
  const unlockedVid = evaluateVidionysGate(true, ['hold', 'push', 'pan', 'hold']);
  assert.equal(unlockedVid.stageEnabled, true);
  assert.equal(unlockedVid.payload.ai_label_required, true);

  const presetVoc = evaluateVocalrieState({
    mode: 'preset',
    language: 'en-US',
    presetVoiceIndex: 7,
    pace: 1.0,
    consentAge18: false,
    consentRecorded: false,
    consentLabelled: false,
  });
  assert.equal(presetVoc.stageEnabled, true);
  assert.equal(presetVoc.payload.voice_cloning_enabled, false);

  const partialClone = evaluateVocalrieState({
    mode: 'clone',
    language: 'en-US',
    presetVoiceIndex: 7,
    pace: 1.0,
    consentAge18: true,
    consentRecorded: true,
    consentLabelled: false,
  });
  assert.equal(partialClone.stageEnabled, false);
  assert.equal(partialClone.payload.voice_cloning_enabled, false);

  const fullClone = evaluateVocalrieState({
    mode: 'clone',
    language: 'en-US',
    presetVoiceIndex: 7,
    pace: 1.0,
    consentAge18: true,
    consentRecorded: true,
    consentLabelled: true,
  });
  assert.equal(fullClone.stageEnabled, true);
  assert.equal(fullClone.payload.voice_cloning_enabled, true);
  assert.equal(fullClone.payload.consent_verified, true);
});

test('Creative Terrace 2-step DOM flow drives Cloudflare proxy, HF free (>30d) deploy, <30d PRO guidance, and Crusoe drawer', async () => {
  assert.equal(CREATIVE_ONBOARDING_STEPS.length, 2);
  assert.equal(CRUSOE_ADVANCED_STEPS.length, 5);

  const prevDoc = globalThis.document;
  const doc = { createElement: (tag: string) => new FakeEl(tag) };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true });

  const magelin = CHARACTERS.find((c) => c.slug === 'magelin')!;
  const vidionys = CHARACTERS.find((c) => c.slug === 'vidionys')!;
  const vocalrie = CHARACTERS.find((c) => c.slug === 'vocalrie')!;

  try {
    // 1. Free eligible (>30d) account + Step 1 Cloudflare proxy flow
    const calls: string[] = [];
    let createdReq: HfCreateSpaceRequest | null = null;
    let uploadedReq: HfUploadSpaceRequest | null = null;

    const freeIpc = {
      cfConnect: async () => {
        calls.push('cfConnect');
        return true;
      },
      cfAccounts: async () => {
        calls.push('cfAccounts');
        return [{ id: 'acct-1', name: 'Founders Org' }];
      },
      cfDeploy: async () => {
        calls.push('cfDeploy');
        return {
          accountId: 'acct-1',
          scriptName: 'colympus-creative-proxy',
          workerUrl: 'https://colympus-creative-proxy.founders.workers.dev',
          appliedSecrets: [],
        };
      },
      cfDisconnect: async () => {
        calls.push('cfDisconnect');
      },
      hfConnect: async () => {
        calls.push('hfConnect');
        return true;
      },
      hfDisconnect: async () => {
        calls.push('hfDisconnect');
      },
      hfWhoami: async () => {
        calls.push('hfWhoami');
        return makeWhoami({});
      },
      hfCheckGatedModels: async (modelIds: string[]): Promise<HfGatedModelCheck[]> => {
        calls.push(`hfCheckGatedModels:${modelIds.length}`);
        return modelIds.map((modelId) => ({
          modelId,
          gated: modelId.includes('flux'),
          accessGranted: !modelId.includes('flux'),
          status: modelId.includes('flux') ? 'gated-approval-required' : 'accessible',
          acceptUrl: modelId.includes('flux') ? `https://huggingface.co/${modelId}` : null,
        }));
      },
      hfCreateSpace: async (req: HfCreateSpaceRequest): Promise<HfCreatedSpace> => {
        calls.push('hfCreateSpace');
        createdReq = req;
        return {
          repoId: `founder-builder/${req.name}`,
          url: `https://huggingface.co/spaces/founder-builder/${req.name}`,
          private: true,
          sdk: 'gradio',
          hardware: 'zero-gpu',
          alreadyExisted: false,
        };
      },
      hfUploadSpace: async (req: HfUploadSpaceRequest): Promise<HfUploadedSpaceCommit> => {
        calls.push('hfUploadSpace');
        uploadedReq = req;
        return {
          repoId: req.repoId,
          revision: 'main',
          commitOid: 'abc1234567890def',
          commitUrl: `https://huggingface.co/spaces/${req.repoId}/commit/abc1234567890def`,
          fileCount: req.files.length,
          filePaths: req.files.map((f) => f.path),
          totalBytes: req.files.reduce((sum, f) => sum + f.content.length, 0),
          dryRun: false,
        };
      },
    } as unknown as CharacterKitIpc;

    const rootEl = new FakeEl('section');
    const controller = createCreativeTerraceController({
      container: rootEl as unknown as HTMLElement,
      ipc: freeIpc,
      cfProxyBundleConfigured: true,
    });
    controller.render(magelin);

    // Crusoe drawer exists and starts collapsed
    const drawer = rootEl.findById('crusoeAdvancedDrawer');
    assert.ok(drawer);
    assert.equal(drawer.tagName, 'DETAILS');
    assert.equal(drawer.open, false);
    assert.match(drawer.textDeep(), /l40s-48gb\.1x/);

    // Step 1: Cloudflare connect -> accounts -> deploy -> revoke
    rootEl.findById('ctCfConnectBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(controller.getState().cfConnected, true);
    assert.equal(controller.getState().selectedCfAccountId, 'acct-1');

    rootEl.findById('ctCfDeployProxyBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(
      controller.getState().cfProxyUrl,
      'https://colympus-creative-proxy.founders.workers.dev',
    );

    // Switch to Step 2
    rootEl.findById('ctGoStep2Btn')!.dispatch('click');
    assert.equal(controller.getState().activeStep, 1);

    rootEl.findById('ctHfConnectBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(controller.getState().hfConnected, true);
    assert.equal(controller.getState().hfAssessment?.tier, 'free');

    rootEl.findById('ctHfCheckGatedBtn')!.dispatch('click');
    await flushAsync();
    assert.ok(rootEl.findById('ctHfGatedList'));

    const deployBtn = rootEl.findById('ctHfDeployBtn')!;
    assert.equal(deployBtn.disabled, false);
    deployBtn.dispatch('click');
    await flushAsync();

    assert.ok(createdReq);
    assert.equal((createdReq as HfCreateSpaceRequest).private, true);
    assert.equal((createdReq as HfCreateSpaceRequest).hardware, 'zero-gpu');
    assert.equal((createdReq as HfCreateSpaceRequest).sdk, 'gradio');
    assert.ok(uploadedReq);
    assert.equal(validateSpaceBundle((uploadedReq as HfUploadSpaceRequest).files).ok, true);
    assert.equal(rootEl.findById('ctHfSpaceLink')?.href, 'https://huggingface.co/spaces/founder-builder/colympus-creative-studio');
    assert.deepEqual(calls, [
      'cfConnect',
      'cfAccounts',
      'cfDeploy',
      'hfConnect',
      'hfWhoami',
      'hfCheckGatedModels:5',
      'hfCreateSpace',
      'hfUploadSpace',
    ]);

    // 2. New account (<30d) fails closed and shows PRO + Crusoe fallback guidance
    //    Also test reconnect after eligible session when whoami throws clears stale eligibility.
    let whoamiShouldThrow = false;
    const newAcctIpc = {
      hfConnect: async () => true,
      hfWhoami: async () => {
        if (whoamiShouldThrow) throw new Error('network timeout');
        return makeWhoami({
          username: 'new-founder',
          eligibility: {
            eligible: false,
            tier: 'ineligible',
            maxZerogpuSpaces: 0,
            quotaMultiplier: 0,
            accountAgeDays: 9,
            reasons: [{ kind: 'account-too-new', accountAgeDays: 9, requiredDays: 30 }],
          },
        });
      },
    } as unknown as CharacterKitIpc;

    const newRoot = new FakeEl('section');
    const newController = createCreativeTerraceController({
      container: newRoot as unknown as HTMLElement,
      ipc: newAcctIpc,
    });
    newController.render(magelin);
    newRoot.findById('ctGoStep2Btn')!.dispatch('click');
    newRoot.findById('ctHfConnectBtn')!.dispatch('click');
    await flushAsync();

    assert.equal(newController.getState().hfAssessment?.eligible, false);
    assert.equal(newRoot.findById('ctHfDeployBtn')!.disabled, true);
    const eligText = newRoot.findById('ctHfEligibilityBox')!.textDeep();
    assert.match(eligText, /\$9\/mo/);
    assert.match(eligText, /Automatic Recharge OFF/i);
    assert.match(eligText, /Advanced: Dedicated VM/);

    // Verify editing Space name updates preview in-place and click deploys fresh name without firing change.
    let redeployName = '';
    let deployCreated: HfCreateSpaceRequest | null = null;
    const freshDeployIpc = {
      hfConnect: async () => true,
      hfWhoami: async () => {
        if (whoamiShouldThrow) throw new Error('network timeout');
        return makeWhoami({});
      },
      hfCreateSpace: async (req: HfCreateSpaceRequest): Promise<HfCreatedSpace> => {
        deployCreated = req;
        redeployName = req.name;
        return {
          repoId: `founder-builder/${req.name}`,
          url: `https://huggingface.co/spaces/founder-builder/${req.name}`,
          private: true,
          sdk: 'gradio',
          hardware: 'zero-gpu',
          alreadyExisted: false,
        };
      },
      hfUploadSpace: async (req: HfUploadSpaceRequest): Promise<HfUploadedSpaceCommit> => ({
        repoId: req.repoId,
        revision: 'main',
        commitOid: 'def4567890abc123',
        commitUrl: `https://huggingface.co/spaces/${req.repoId}/commit/def4567890abc123`,
        fileCount: req.files.length,
        filePaths: req.files.map((f) => f.path),
        totalBytes: 100,
        dryRun: false,
      }),
    } as unknown as CharacterKitIpc;

    const freshRoot = new FakeEl('section');
    const freshCtrl = createCreativeTerraceController({
      container: freshRoot as unknown as HTMLElement,
      ipc: freshDeployIpc,
    });
    freshCtrl.render(magelin);
    freshRoot.findById('ctGoStep2Btn')!.dispatch('click');
    freshRoot.findById('ctHfConnectBtn')!.dispatch('click');
    await flushAsync();
    const spaceInput = freshRoot.findById('ctHfSpaceNameInput')!;
    spaceInput.value = 'my-fresh-studio';
    spaceInput.dispatch('input');
    freshRoot.findById('ctHfDeployBtn')!.dispatch('click');
    await flushAsync();
    assert.ok(deployCreated);
    assert.equal(redeployName, 'my-fresh-studio');

    // Reconnect when whoami throws clears prior eligible state and disables deploy.
    whoamiShouldThrow = true;
    freshRoot.findById('ctHfConnectBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(freshCtrl.getState().hfAssessment, null);
    assert.equal(freshCtrl.getState().hfWhoami, null);
    assert.equal(freshCtrl.getState().deployedSpace, null);
    assert.equal(freshRoot.findById('ctHfDeployBtn')!.disabled, true);

    // 3. Vidionys Clause 5 gate works in DOM
    newController.render(vidionys);
    const vidBtn = newRoot.findById('vidionysStageBtn')!;
    const vidCb = newRoot.findById('vidionysClause5Check')!;
    assert.equal(vidBtn.disabled, true);
    vidCb.checked = true;
    vidCb.dispatch('change');
    assert.equal(vidBtn.disabled, false);

    // 4. Vocalrie Decision 30 cloning gate stays locked in DOM until all 3 checked
    newController.render(vocalrie);
    const modeSelect = newRoot.findAll((el) => el.tagName === 'SELECT')[0]!;
    modeSelect.value = 'clone';
    modeSelect.dispatch('change');
    assert.equal(newRoot.findById('vocalrieConsentBox')!.hidden, false);
    assert.match(newRoot.findById('creativePayloadPreview')!.textContent, /"voice_cloning_enabled": false/);
    for (const id of ['vocalrieAge18Check', 'vocalrieRecordedCheck', 'vocalrieLabelCheck']) {
      const cb = newRoot.findById(id)!;
      cb.checked = true;
      cb.dispatch('change');
    }
    assert.match(newRoot.findById('creativePayloadPreview')!.textContent, /"voice_cloning_enabled": true/);

    // 5. Zero password/token inputs anywhere in Creative Terrace DOM
    assert.equal(
      rootEl.findAll((el) => el.tagName === 'INPUT' && el.type === 'password').length,
      0,
    );
    assert.equal(
      newRoot.findAll((el) => el.tagName === 'INPUT' && el.type === 'password').length,
      0,
    );
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
  }
});

test('creative terrace source modules never call secretGet or expose token inputs to WebView JS', () => {
  for (const rel of ['ui/src-ts/creative-terrace.ts', 'ui/src-ts/creative-terrace-contract.ts']) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.equal(/\bsecretGet\b|\bsecret_get\b/.test(codeOnly), false, `${rel} must never call secretGet`);
    assert.equal(/\.type\s*=\s*['"]password['"]/.test(codeOnly), false, `${rel} must never collect raw tokens in WebView JS`);
    assert.equal(/\binnerHTML\b/.test(codeOnly), false, `${rel} must use pure DOM APIs (zero innerHTML)`);
    assert.equal(/from\s+['"]node:/.test(codeOnly), false, `${rel} must remain browser-safe with zero node:* imports`);
  }
});

test('Sample Mode awards 0 XP across all 32 Hero Agent quests', () => {
  const controller = createColympusQuestController({ manifest: ROSTER_MANIFEST });
  assert.equal(controller.snapshot().totalQuests, 32);
  controller.setDemoMode(true);
  const attempt = controller.recordLiveDeskTurn({
    characterSlug: 'magelin',
    provider: 'ollama_local',
    model: 'flux-3-klein',
    isUnlocked: true,
    hasLiveIpc: true,
    reply: 'sample output',
  });
  assert.equal(attempt.awarded, false);
  assert.equal(attempt.snapshot.earnedXp, 0);
});

test('Creative Terrace hides and disables native OAuth actions when __COLYMPUS_STORE_ADAPTER__ is present', async () => {
  const prevDoc = globalThis.document;
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  let cfConnectCalls = 0;
  let hfConnectCalls = 0;

  try {
    const fakeDoc = {
      createElement: (tag: string) => new FakeEl(tag),
    };
    Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
    Object.defineProperty(globalThis, 'window', {
      value: { __COLYMPUS_STORE_ADAPTER__: { mount: async () => null } },
      configurable: true,
    });

    const magelin = ROSTER_MANIFEST.characters.find((c) => c.slug === 'magelin')!;
    const stubIpc = {
      cfConnect: async () => {
        cfConnectCalls += 1;
        return true;
      },
      hfConnect: async () => {
        hfConnectCalls += 1;
        return true;
      },
    } as unknown as CharacterKitIpc;

    const rootEl = new FakeEl('section');
    let readyProxyUrl = '';
    const controller = createCreativeTerraceController({
      container: rootEl as unknown as HTMLElement,
      ipc: stubIpc,
      cfProxyBundleConfigured: true,
      onProxyUrlReady: (url) => {
        readyProxyUrl = url;
      },
    });
    controller.render(magelin);

    for (const id of ['ctCfConnectBtn', 'ctCfDisconnectBtn', 'ctCfDeployProxyBtn']) {
      const btn = rootEl.findById(id)!;
      assert.ok(btn, `missing ${id}`);
      assert.equal(btn.hidden, true, `${id} must be hidden in sandboxed mode`);
      assert.equal(btn.disabled, true, `${id} must be disabled in sandboxed mode`);
    }
    const cfGuidance = rootEl.findById('ctCfStoreGuidance');
    assert.ok(cfGuidance);
    assert.match(cfGuidance.textContent, /HTTPS Remote \/mcp/);

    rootEl.findById('ctCfConnectBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(cfConnectCalls, 0);

    // Existing proxy URL input remains usable without loopback OAuth.
    const urlInput = rootEl.findById('ctCfProxyUrlInput')!;
    urlInput.value = 'https://proxy.example.workers.dev';
    urlInput.dispatch('input');
    rootEl.findById('ctCfSaveProxyUrlBtn')!.dispatch('click');
    assert.equal(readyProxyUrl, 'https://proxy.example.workers.dev/');

    // Switch to Step 2 and check Hugging Face gating.
    rootEl.findById('ctGoStep2Btn')!.dispatch('click');
    for (const id of [
      'ctHfConnectBtn',
      'ctHfRefreshBtn',
      'ctHfDisconnectBtn',
      'ctHfCheckGatedBtn',
      'ctHfDeployBtn',
    ]) {
      const btn = rootEl.findById(id)!;
      assert.ok(btn, `missing ${id}`);
      assert.equal(btn.hidden, true, `${id} must be hidden in sandboxed mode`);
      assert.equal(btn.disabled, true, `${id} must be disabled in sandboxed mode`);
    }
    const hfGuidance = rootEl.findById('ctHfStoreGuidance');
    assert.ok(hfGuidance);
    assert.match(hfGuidance.textContent, /HTTPS Remote \/mcp/);

    rootEl.findById('ctHfConnectBtn')!.dispatch('click');
    await flushAsync();
    assert.equal(hfConnectCalls, 0);

    // Explicit nativeOAuthEnabled: false without onProxyUrlReady hides the dead proxy URL input too.
    Object.defineProperty(globalThis, 'window', { value: {}, configurable: true });
    const explicitRoot = new FakeEl('section');
    const explicitCtrl = createCreativeTerraceController({
      container: explicitRoot as unknown as HTMLElement,
      ipc: stubIpc,
      nativeOAuthEnabled: false,
    });
    explicitCtrl.render(magelin);
    assert.equal(explicitRoot.findById('ctCfConnectBtn')!.hidden, true);
    assert.equal(explicitRoot.findById('ctCfConnectBtn')!.disabled, true);
    assert.equal(explicitRoot.findById('ctCfProxyUrlInput'), undefined);
    assert.equal(explicitRoot.findById('ctCfSaveProxyUrlBtn'), undefined);
    const explicitGuidance = explicitRoot.findById('ctCfStoreGuidance');
    assert.ok(explicitGuidance);
    assert.match(explicitGuidance.textContent, /HTTPS Remote \/mcp/);
    assert.equal(explicitGuidance.textContent.includes('paste its HTTPS proxy URL below'), false);
  } finally {
    if (prevDoc === undefined) {
      delete (globalThis as { document?: Document }).document;
    } else {
      Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true });
    }
    if (prevWin) {
      Object.defineProperty(globalThis, 'window', prevWin);
    } else {
      delete (globalThis as { window?: Window }).window;
    }
  }
});
