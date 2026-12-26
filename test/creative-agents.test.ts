// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { decideLicence, loadLicenceClasses } from '../policy/licence-policy.ts';
import { computeWorkspaceDiskGib, CRUSOE_L40S_SPEC, estimateCrusoeCosts } from '../runtime/crusoe.ts';
import { CHARACTERS, ROSTER_MANIFEST } from '../roster/index.ts';
import {
  computeCrusoeMonthlyDiskUsd,
  computeCrusoeWorkspaceGib,
  evaluateVidionysGate,
  evaluateVocalrieState,
} from '../ui/src-ts/creative-terrace.ts';
import { createColympusQuestController } from '../ui/src-ts/quests.ts';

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

  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const hermesRs = readFileSync(join(root, 'desktop-linux', 'src-tauri', 'src', 'hermes.rs'), 'utf8');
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

test('Sample Mode awards 0 XP across all 30 Hero Agent quests', () => {
  const controller = createColympusQuestController({ manifest: ROSTER_MANIFEST });
  assert.equal(controller.snapshot().totalQuests, 30);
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
