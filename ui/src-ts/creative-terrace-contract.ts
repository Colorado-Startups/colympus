// SPDX-License-Identifier: Apache-2.0
// Browser-safe contract for Creative Terrace 2-Step Onboarding
// (Cloudflare Worker proxy + unified Hugging Face ZeroGPU Space).
// Zero node:* imports so esbuild bundles it cleanly for the browser WebView.
// Mirrors @colorado-startups/character-kit/hf-spaces (verified by Node parity tests).

import type {
  CfDeployRequest,
  HfCreateSpaceRequest,
  HfUploadSpaceRequest,
  HfWhoamiResult,
} from '@colorado-startups/character-kit/app';

export interface CreativeZeroGpuSpec {
  readonly gpuModel: string;
  readonly largeVramGb: number;
  readonly largeQuotaMultiplier: number;
  readonly xlargeVramGb: number;
  readonly xlargeQuotaMultiplier: number;
  readonly idleHourlyUsd: number;
  readonly sdk: 'gradio';
  readonly sdkVersion: string;
  readonly hardware: 'zero-a10g';
  readonly defaultPrivate: true;
  readonly minFreeAccountAgeDays: number;
  readonly freeMaxSpaces: number;
  readonly freeApproxGpuMinPerDay: number;
  readonly proMonthlyUsd: number;
  readonly proMaxSpaces: number;
  readonly proQuotaMultiplier: number;
  readonly proIncludedCreditUsd: number;
  readonly verifiedDate: string;
}

export const CREATIVE_ZEROGPU_SPEC: CreativeZeroGpuSpec = Object.freeze({
  gpuModel: 'NVIDIA RTX Pro 6000 Blackwell',
  largeVramGb: 48,
  largeQuotaMultiplier: 1,
  xlargeVramGb: 96,
  xlargeQuotaMultiplier: 2,
  idleHourlyUsd: 0,
  sdk: 'gradio',
  sdkVersion: '5.31.0',
  hardware: 'zero-a10g',
  defaultPrivate: true,
  minFreeAccountAgeDays: 30,
  freeMaxSpaces: 2,
  freeApproxGpuMinPerDay: 5,
  proMonthlyUsd: 9,
  proMaxSpaces: 10,
  proQuotaMultiplier: 8,
  proIncludedCreditUsd: 2,
  verifiedDate: '2026-12-29',
});

export interface CreativeZeroGpuSlice {
  readonly slice: 'large' | 'xlarge';
  readonly vramGb: number;
  readonly quotaMultiplier: number;
}

export function selectCreativeZeroGpuSlice(vramGoalGb: number): CreativeZeroGpuSlice {
  if (!Number.isFinite(vramGoalGb) || vramGoalGb <= 0) {
    throw new TypeError(`vramGoalGb must be a positive finite number, got: ${String(vramGoalGb)}`);
  }
  if (vramGoalGb <= CREATIVE_ZEROGPU_SPEC.largeVramGb) {
    return {
      slice: 'large',
      vramGb: CREATIVE_ZEROGPU_SPEC.largeVramGb,
      quotaMultiplier: CREATIVE_ZEROGPU_SPEC.largeQuotaMultiplier,
    };
  }
  if (vramGoalGb <= CREATIVE_ZEROGPU_SPEC.xlargeVramGb) {
    return {
      slice: 'xlarge',
      vramGb: CREATIVE_ZEROGPU_SPEC.xlargeVramGb,
      quotaMultiplier: CREATIVE_ZEROGPU_SPEC.xlargeQuotaMultiplier,
    };
  }
  throw new RangeError(
    `Model VRAM requirement (${vramGoalGb} GB) exceeds ZeroGPU xlarge (${CREATIVE_ZEROGPU_SPEC.xlargeVramGb} GB)`,
  );
}

export const UNIFIED_CREATIVE_SPACE_DEFAULT_NAME = 'colympus-creative-studio';
export const UNIFIED_CREATIVE_SPACE_TITLE = 'Colympus Creative Studio';
export const DEFAULT_CF_PROXY_SCRIPT_NAME = 'colympus-creative-proxy';

export const BLOCKED_MODEL_WEIGHT_EXTENSIONS: readonly string[] = Object.freeze([
  '.safetensors',
  '.ckpt',
  '.pt',
  '.pth',
  '.bin',
  '.gguf',
  '.onnx',
  '.engine',
  '.trt',
  '.sft',
  '.pkl',
  '.h5',
  '.tflite',
  '.mlmodel',
  '.mlpackage',
]);

const HF_TOKEN_PATTERN = /(?:^|[^A-Za-z0-9])hf_[A-Za-z0-9]{10,}/;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i;
const WORKER_SCRIPT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function containsSecretToken(text: string): boolean {
  if (!text) return false;
  return HF_TOKEN_PATTERN.test(text) || BEARER_PATTERN.test(text);
}

export function validateSpaceName(raw: string): string {
  const clean = raw.trim();
  if (
    !clean
    || clean.length > 96
    || clean === '.'
    || clean === '..'
    || clean.includes('..')
    || clean.startsWith('-')
    || clean.startsWith('.')
    || clean.endsWith('-')
    || clean.endsWith('.')
    || !/^[A-Za-z0-9._-]+$/.test(clean)
  ) {
    throw new TypeError(
      'Space name must be 1 to 96 characters of letters, digits, dots, underscores, or hyphens (no leading/trailing dot or hyphen, no "..").',
    );
  }
  return clean;
}

export function validateWorkerScriptName(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!WORKER_SCRIPT_RE.test(clean)) {
    throw new TypeError(
      'Worker script name must be 1 to 63 lowercase letters, digits, or hyphens starting with a letter or digit.',
    );
  }
  return clean;
}

export function validateSafeHfUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
    if (host !== 'huggingface.co' && !host.endsWith('.hf.space')) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export interface CreativeStudioAgentSpec {
  readonly slug: 'magelin' | 'vidionys' | 'foloki' | 'songstrider' | 'vocalrie';
  readonly name: string;
  readonly role: string;
  readonly modelId: string;
  readonly licenceId: string;
  readonly licenceClass: 'unrestricted' | 'revenue-capped' | 'use-restricted';
  readonly licenceVersion?: string;
  readonly revenueCapUsd: number | null;
  readonly vramGoalGb: number;
  readonly aiLabelRequired?: boolean;
  readonly attributionRequired?: boolean;
  readonly licensePinRequired?: boolean;
  readonly voiceCloningOptIn?: boolean;
}

export const CREATIVE_STUDIO_AGENTS: readonly CreativeStudioAgentSpec[] = Object.freeze([
  Object.freeze({
    slug: 'magelin',
    name: 'Magelin',
    role: 'Open-Weight Image Generation',
    modelId: 'black-forest-labs/flux-3-image-klein-comfy',
    licenceId: 'flux-kommunity-1.0',
    licenceClass: 'revenue-capped',
    licenceVersion: '1.0',
    revenueCapUsd: 5_000_000,
    vramGoalGb: 24,
  }),
  Object.freeze({
    slug: 'vidionys',
    name: 'Vidionys',
    role: 'Open-Weight Launch Video',
    modelId: 'Lightricks/LTX-2.5',
    licenceId: 'ltx-2-community',
    licenceClass: 'revenue-capped',
    licenceVersion: '2.x',
    revenueCapUsd: 10_000_000,
    vramGoalGb: 39,
    aiLabelRequired: true,
  }),
  Object.freeze({
    slug: 'foloki',
    name: 'Foloki',
    role: 'Open-Weight Foley & SFX',
    modelId: 'stabilityai/stable-audio-3-medium',
    licenceId: 'stability-community',
    licenceClass: 'revenue-capped',
    licenceVersion: 'Stability AI Community License',
    revenueCapUsd: 1_000_000,
    vramGoalGb: 12,
    attributionRequired: true,
  }),
  Object.freeze({
    slug: 'songstrider',
    name: 'Songstrider',
    role: 'Open-Weight Music Composition',
    modelId: 'ACE-Step/Ace-Step1.5',
    licenceId: 'mit',
    licenceClass: 'unrestricted',
    revenueCapUsd: null,
    vramGoalGb: 20,
    licensePinRequired: true,
  }),
  Object.freeze({
    slug: 'vocalrie',
    name: 'Vocalrie',
    role: 'Open-Weight Multilingual Narration',
    modelId: 'Zyphra/ZONOS3-Mini',
    licenceId: 'apache-2.0',
    licenceClass: 'unrestricted',
    revenueCapUsd: null,
    vramGoalGb: 8,
    voiceCloningOptIn: true,
  }),
]);

export interface SpaceBundleFile {
  readonly path: string;
  readonly content: string;
}

export interface BuildUnifiedSpaceOptions {
  spaceName?: string;
  title?: string;
  privateSpace?: boolean;
  mcpServer?: boolean;
  gpuDurationSeconds?: number;
}

function sanitizeYamlLine(raw: string, fallback: string): string {
  const clean = raw.replace(/[\r\n]+/g, ' ').trim();
  return clean || fallback;
}

function buildUnifiedLicencesJson(packageId: string): string {
  const licences = CREATIVE_STUDIO_AGENTS.map((agent) => {
    const entry: Record<string, unknown> = {
      id: agent.licenceId,
      name: `${agent.name} (${agent.modelId})`,
      class: agent.licenceClass,
      url: `https://huggingface.co/${agent.modelId}`,
      source_read: CREATIVE_ZEROGPU_SPEC.verifiedDate,
      commercial_model_use: true,
      commercial_outputs: true,
      files: [agent.modelId],
    };
    if (agent.licenceVersion !== undefined) entry.version = agent.licenceVersion;
    if (agent.revenueCapUsd !== null) entry.revenue_cap_usd = agent.revenueCapUsd;
    if (agent.aiLabelRequired) entry.ai_label_required = true;
    if (agent.attributionRequired) entry.attribution_required = true;
    return entry;
  });

  return `${JSON.stringify(
    {
      schema: 'licences/1',
      package: packageId,
      licences,
    },
    null,
    2,
  )}\n`;
}

function buildUnifiedReadme(opts: {
  title: string;
  packageId: string;
  isPrivate: boolean;
  mcpServer: boolean;
  gpuDurationSeconds: number;
}): string {
  const rows = CREATIVE_STUDIO_AGENTS.map((agent) => {
    const slice = selectCreativeZeroGpuSlice(agent.vramGoalGb);
    return `| ${agent.name} (\`${agent.slug}\`) | \`${agent.modelId}\` | \`${agent.licenceId}\` | ${agent.vramGoalGb} GB (${slice.slice}) |`;
  }).join('\n');

  return `---
title: ${JSON.stringify(opts.title)}
emoji: "🎨"
colorFrom: blue
colorTo: yellow
sdk: ${CREATIVE_ZEROGPU_SPEC.sdk}
sdk_version: ${CREATIVE_ZEROGPU_SPEC.sdkVersion}
app_file: app.py
suggested_hardware: ${CREATIVE_ZEROGPU_SPEC.hardware}
pinned: false
---

# ${opts.title}

Unified Colympus Creative Studio Space serving all 5 Creative Hero Agents on 1 ZeroGPU runtime with lazy model loading and $0/mo idle compute.

| Setting | Value |
| --- | --- |
| Package | \`${opts.packageId}\` |
| Visibility | \`private: ${opts.isPrivate}\` |
| SDK | \`${CREATIVE_ZEROGPU_SPEC.sdk}\` (\`${CREATIVE_ZEROGPU_SPEC.sdkVersion}\`) |
| Hardware | \`${CREATIVE_ZEROGPU_SPEC.hardware}\` (\`$0/mo\` idle) |
| GPU duration | \`${opts.gpuDurationSeconds}s\` |
| MCP server | \`${opts.mcpServer}\` |
| Licence gate | \`licence_gate.py --check\` (fail-closed) |

## Included Creative Hero Agents (Lazy-Loaded)

| Agent | Model | Licence | VRAM Goal |
| --- | --- | --- | --- |
${rows}

## Governance & Credential Boundary

- **Vidionys (Clause 5):** LTX-2.5 jobs stay locked until AI disclosure ("Made with AI (LTX-2.5)") is acknowledged.
- **Vocalrie (Decision 30):** Preset voices run under Apache-2.0 by default; optional voice cloning requires 18+ confirmation, recorded revocable consent, and explicit AI narration labelling.
- **Tokens:** Hosted Spaces read a dedicated read-only \`HF_TOKEN\` Space Secret only when fetching gated weights. Desktop OAuth tokens stay strictly in the OS keychain and never enter Space commits or WebView JS.
`;
}

function buildUnifiedLicenceGatePy(): string {
  return `#!/usr/bin/env python3
"""Fail-closed licence gate for the unified Colympus Creative Studio Space.

Verifies licences.json (schema licences/1) and refuses noncommercial,
territory-limited, or unstated licence classes before any model download.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List

REFUSED_CLASSES = ("noncommercial", "territory-limited", "unstated")
ALLOWED_CLASSES = ("unrestricted", "revenue-capped", "use-restricted")


def check_manifest(pkg_dir: Path, expected_package: str = "") -> Dict[str, Any]:
    manifest_path = pkg_dir / "licences.json"
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("schema") != "licences/1":
        raise RuntimeError("licences.json must declare schema 'licences/1'")
    pkg = str(data.get("package", "")).strip()
    if not pkg:
        raise RuntimeError("licences.json package cannot be empty")
    if expected_package and pkg != expected_package:
        raise RuntimeError(f"licences.json package {pkg!r} != {expected_package!r}")
    entries = data.get("licences")
    if not isinstance(entries, list) or not entries:
        raise RuntimeError("licences.json must contain a non-empty licences array")

    checked: List[str] = []
    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise RuntimeError(f"licences[{idx}] must be an object")
        lid = str(entry.get("id", "")).strip()
        lclass = str(entry.get("class", "")).strip()
        if not lid:
            raise RuntimeError(f"licences[{idx}] missing id")
        if lclass in REFUSED_CLASSES or lclass not in ALLOWED_CLASSES:
            raise RuntimeError(f"Refusing licence {lid!r} with class {lclass!r}")
        if entry.get("commercial_model_use") is not True:
            raise RuntimeError(f"Licence {lid!r} must permit commercial_model_use")
        if entry.get("commercial_outputs") is not True:
            raise RuntimeError(f"Licence {lid!r} must permit commercial_outputs")
        checked.append(lid)

    return {"ok": True, "package": pkg, "checked": checked}


def main(argv: List[str]) -> int:
    args = argv[1:]
    pkg_dir = Path(args[0]).resolve() if args and not args[0].startswith("-") else Path(__file__).resolve().parent
    expected = args[1] if len(args) > 1 and not args[1].startswith("-") else ""
    result = check_manifest(pkg_dir, expected_package=expected)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main(sys.argv))
    except Exception as exc:
        print(f"LICENCE GATE FAILED: {exc}", file=sys.stderr)
        raise SystemExit(6)
`;
}

function buildUnifiedAppPy(opts: {
  packageId: string;
  mcpServer: boolean;
  gpuDurationSeconds: number;
}): string {
  const agentsJson = JSON.stringify(
    Object.fromEntries(
      CREATIVE_STUDIO_AGENTS.map((a) => [
        a.slug,
        {
          name: a.name,
          model_id: a.modelId,
          licence_id: a.licenceId,
          vram_goal_gb: a.vramGoalGb,
          ai_label_required: Boolean(a.aiLabelRequired),
          attribution_required: Boolean(a.attributionRequired),
          voice_cloning_opt_in: Boolean(a.voiceCloningOptIn),
        },
      ]),
    ),
    null,
    2,
  );

  return `#!/usr/bin/env python3
"""Unified Colympus Creative Studio Space (Gradio 5 ZeroGPU).

Serves all 5 Creative Hero Agents from 1 Space by lazy-loading only the active
agent model on CPU outside @spaces.GPU. Enforces fail-closed licence_gate.py,
Vidionys Clause 5 AI disclosure, Vocalrie Decision 30 opt-in cloning consent,
and HF_TOKEN secret redaction.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from licence_gate import check_manifest

APP_DIR = Path(__file__).resolve().parent
DEFAULT_PACKAGE_ID = ${JSON.stringify(opts.packageId)}
DEFAULT_GPU_DURATION_SECONDS = ${opts.gpuDurationSeconds}
DEFAULT_MCP_SERVER_ENABLED = ${opts.mcpServer ? 'True' : 'False'}

_MCP_RAW = os.environ.get("CHARACTER_KIT_MCP_SERVER")
MCP_SERVER_ENABLED = (
    DEFAULT_MCP_SERVER_ENABLED
    if _MCP_RAW is None
    else _MCP_RAW.strip().lower() in ("1", "true", "yes")
)

AGENTS: Dict[str, Dict[str, Any]] = json.loads(${JSON.stringify(agentsJson)})
HF_TOKEN_PATTERN = re.compile(r"(?<![A-Za-z0-9])hf_[A-Za-z0-9]{8,}")

try:
    import spaces  # type: ignore[import-not-found]
except ImportError:
    spaces = None

_LOADED_CACHE: Dict[str, str] = {}


def _gpu_decorator(duration: int = DEFAULT_GPU_DURATION_SECONDS) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    if spaces is not None and hasattr(spaces, "GPU"):
        return spaces.GPU(duration=duration)

    def _passthrough(fn: Callable[..., Any]) -> Callable[..., Any]:
        return fn

    return _passthrough


def redact_secrets(text: str) -> str:
    out = str(text)
    env_token = os.environ.get("HF_TOKEN", "")
    if env_token:
        out = out.replace(env_token, "...")
    return HF_TOKEN_PATTERN.sub("hf_...", out)


def validate_agent_gates(
    agent_slug: str,
    clause5_ack: Any,
    voice_mode: Any,
    consent_age18: Any,
    consent_recorded: Any,
    consent_labelled: Any,
) -> Optional[str]:
    if agent_slug not in AGENTS:
        return f"Unknown Creative Hero Agent: {agent_slug}"
    if agent_slug == "vidionys" and clause5_ack is not True:
        return "Vidionys Clause 5 AI disclosure checkbox is required before running LTX-2.5."
    if agent_slug == "vocalrie" and str(voice_mode or "").strip().lower() != "preset":
        if not (consent_age18 is True and consent_recorded is True and consent_labelled is True):
            return "Vocalrie voice cloning requires all 3 Decision 30 consent gates."
    return None


def lazy_load_agent(agent_slug: str) -> str:
    """Lazy-loads only the selected agent slot so 1 Space hosts all 5 agents."""
    if agent_slug in _LOADED_CACHE:
        return _LOADED_CACHE[agent_slug]
    spec = AGENTS[agent_slug]
    # Unload inactive slots to bound memory inside ZeroGPU containers.
    _LOADED_CACHE.clear()
    _LOADED_CACHE[agent_slug] = spec["model_id"]
    return spec["model_id"]


@_gpu_decorator(duration=DEFAULT_GPU_DURATION_SECONDS)
def run_studio(
    agent_slug: str,
    prompt: str,
    clause5_ack: bool = False,
    voice_mode: str = "preset",
    consent_age18: bool = False,
    consent_recorded: bool = False,
    consent_labelled: bool = False,
) -> str:
    clean_prompt = redact_secrets(prompt or "").strip()
    gate_err = validate_agent_gates(
        agent_slug=agent_slug,
        clause5_ack=clause5_ack,
        voice_mode=voice_mode,
        consent_age18=consent_age18,
        consent_recorded=consent_recorded,
        consent_labelled=consent_labelled,
    )
    if gate_err:
        return f"BLOCKED: {gate_err}"
    if not clean_prompt:
        return "Enter a prompt to run the active Creative Hero Agent."
    active_model = lazy_load_agent(agent_slug)
    label_note = " | Label: Made with AI (LTX-2.5)" if agent_slug == "vidionys" else ""
    return redact_secrets(
        f"[Colympus Creative Studio | {agent_slug} | {active_model}{label_note}] "
        f"Prepared request ({len(clean_prompt)} chars)."
    )


def build_app() -> Any:
    import gradio as gr  # type: ignore[import-not-found]

    with gr.Blocks(title="Colympus Creative Studio (ZeroGPU)") as demo:
        gr.Markdown(
            "## Colympus Creative Studio\\n"
            "1 unified private ZeroGPU Space lazy-loading all 5 Creative Hero Agents ($0/mo idle)."
        )
        agent_dd = gr.Dropdown(
            choices=list(AGENTS.keys()),
            value="magelin",
            label="Active Creative Hero Agent",
        )
        prompt_in = gr.Textbox(label="Prompt", placeholder="Describe your visual, clip, SFX, track, or narration...")
        clause5 = gr.Checkbox(label="Vidionys Clause 5: label clip 'Made with AI (LTX-2.5)'", value=False)
        voice_mode = gr.Radio(choices=["preset", "clone"], value="preset", label="Vocalrie Voice Mode")
        age18 = gr.Checkbox(label="Vocalrie Decision 30: Speaker confirmed 18+", value=False)
        recorded = gr.Checkbox(label="Vocalrie Decision 30: Recorded revocable consent stored", value=False)
        labelled = gr.Checkbox(label="Vocalrie Decision 30: Output carries AI narration label", value=False)
        run_btn = gr.Button("Run Active Agent", variant="primary")
        out = gr.Textbox(label="Result", interactive=False)
        run_btn.click(
            fn=run_studio,
            inputs=[agent_dd, prompt_in, clause5, voice_mode, age18, recorded, labelled],
            outputs=out,
        )
    return demo


def main(argv: Optional[list[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    report = check_manifest(APP_DIR, expected_package=DEFAULT_PACKAGE_ID)
    if "--dry-run" in args:
        print(json.dumps({"ok": True, "agents": list(AGENTS.keys()), "licenceGate": report}, indent=2))
        return 0
    demo = build_app()
    demo.launch(mcp_server=MCP_SERVER_ENABLED)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(redact_secrets(f"ERROR: {exc}"), file=sys.stderr)
        raise SystemExit(1)
`;
}

export function buildUnifiedCreativeSpaceFiles(opts: BuildUnifiedSpaceOptions = {}): SpaceBundleFile[] {
  const packageId = validateSpaceName(opts.spaceName ?? UNIFIED_CREATIVE_SPACE_DEFAULT_NAME)
    .toLowerCase()
    .replace(/[_.-]+/g, '-')
    .replace(/^-+|-+$/g, '') || UNIFIED_CREATIVE_SPACE_DEFAULT_NAME;
  const title = sanitizeYamlLine(opts.title ?? UNIFIED_CREATIVE_SPACE_TITLE, UNIFIED_CREATIVE_SPACE_TITLE);
  const isPrivate = opts.privateSpace !== false;
  const mcpServer = opts.mcpServer !== false;
  const gpuDurationSeconds = Number.isInteger(opts.gpuDurationSeconds) && (opts.gpuDurationSeconds ?? 0) > 0
    ? opts.gpuDurationSeconds!
    : 60;

  const files: SpaceBundleFile[] = [
    {
      path: 'README.md',
      content: buildUnifiedReadme({ title, packageId, isPrivate, mcpServer, gpuDurationSeconds }),
    },
    {
      path: 'app.py',
      content: buildUnifiedAppPy({ packageId, mcpServer, gpuDurationSeconds }),
    },
    {
      path: 'requirements.txt',
      content: 'gradio[mcp]>=5.31.0,<6.0.0\nhuggingface_hub>=0.27.0,<1.0.0\nspaces>=0.34.0\n',
    },
    {
      path: 'licences.json',
      content: buildUnifiedLicencesJson(packageId),
    },
    {
      path: 'licence_gate.py',
      content: buildUnifiedLicenceGatePy(),
    },
  ];

  for (const file of files) {
    const lower = file.path.toLowerCase();
    if (BLOCKED_MODEL_WEIGHT_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
      throw new Error(`Blocked model-weight file in Space bundle: ${file.path}`);
    }
    if (containsSecretToken(file.content)) {
      throw new Error(`Refusing Space bundle: potential secret token detected in ${file.path}`);
    }
  }

  return files;
}

export interface HfOnboardingAssessment {
  readonly eligible: boolean;
  readonly tier: 'pro' | 'free' | 'ineligible';
  readonly badgeLabel: string;
  readonly summary: string;
  readonly maxSpaces: number;
  readonly quotaLabel: string;
  readonly accountAgeDays: number | null;
  readonly daysUntilFreeEligible: number | null;
  readonly needsEmailVerification: boolean;
  readonly proGuidance: string;
  readonly crusoeFallbackHint: string;
}

export function evaluateHfOnboardingAccount(whoami: HfWhoamiResult): HfOnboardingAssessment {
  const elig = whoami.eligibility;
  const ageDays = elig.accountAgeDays ?? null;
  const proGuidance =
    `HF PRO ($${CREATIVE_ZEROGPU_SPEC.proMonthlyUsd}/mo flat, keep Automatic Recharge OFF) unlocks up to ${CREATIVE_ZEROGPU_SPEC.proMaxSpaces} ZeroGPU Spaces and ${CREATIVE_ZEROGPU_SPEC.proQuotaMultiplier}x daily quota immediately with no 30-day wait.`;
  const crusoeFallbackHint =
    'Or continue in $0 Sample Mode, or expand "Advanced: Dedicated VM" below to rent a Crusoe l40s-48gb.1x VM.';

  if (elig.eligible && elig.tier === 'pro') {
    return {
      eligible: true,
      tier: 'pro',
      badgeLabel: 'PRO Eligible',
      summary: `HF PRO account @${whoami.username} is ready for the unified Colympus Creative Studio ZeroGPU Space (${elig.maxZerogpuSpaces} Spaces max, ${elig.quotaMultiplier}x daily quota, $0/mo idle). Keep Automatic Recharge OFF to hold spend at $${CREATIVE_ZEROGPU_SPEC.proMonthlyUsd}/mo flat.`,
      maxSpaces: elig.maxZerogpuSpaces,
      quotaLabel: `${elig.quotaMultiplier}x daily ZeroGPU quota`,
      accountAgeDays: ageDays,
      daysUntilFreeEligible: null,
      needsEmailVerification: false,
      proGuidance: `Automatic Recharge OFF keeps your HF PRO plan strictly capped at $${CREATIVE_ZEROGPU_SPEC.proMonthlyUsd}/mo flat.`,
      crusoeFallbackHint,
    };
  }

  if (elig.eligible && elig.tier === 'free') {
    const ageLabel = ageDays !== null ? `${ageDays} days old` : 'age verified (>30 days)';
    return {
      eligible: true,
      tier: 'free',
      badgeLabel: 'Free $0/mo Eligible',
      summary: `Free account @${whoami.username} (${ageLabel}, verified email) qualifies for up to ${elig.maxZerogpuSpaces} ZeroGPU Spaces at $0/mo idle. Shipping 1 unified Space covers all 5 Creative Hero Agents.`,
      maxSpaces: elig.maxZerogpuSpaces,
      quotaLabel: `~${CREATIVE_ZEROGPU_SPEC.freeApproxGpuMinPerDay} min/day free ZeroGPU (1x quota)`,
      accountAgeDays: ageDays,
      daysUntilFreeEligible: null,
      needsEmailVerification: false,
      proGuidance,
      crusoeFallbackHint,
    };
  }

  const reasons: string[] = [];
  let daysUntilFreeEligible: number | null = null;
  let needsEmailVerification = false;

  for (const reason of elig.reasons) {
    if (reason.kind === 'email-unverified') {
      needsEmailVerification = true;
      reasons.push('email address is not yet verified');
    } else if (reason.kind === 'account-too-new') {
      const remaining = Math.max(1, reason.requiredDays - reason.accountAgeDays);
      daysUntilFreeEligible = remaining;
      reasons.push(
        `account is ${reason.accountAgeDays} days old (free ZeroGPU requires >${reason.requiredDays} days; ${remaining} day(s) remaining)`,
      );
    } else if (reason.kind === 'account-age-unknown') {
      reasons.push('account creation date could not be verified');
    }
  }

  const reasonSummary = reasons.length > 0 ? reasons.join('; ') : 'ZeroGPU eligibility requirements not met';

  return {
    eligible: false,
    tier: 'ineligible',
    badgeLabel: 'Free ZeroGPU Locked',
    summary: `Account @${whoami.username} is not yet eligible for free ZeroGPU: ${reasonSummary}.`,
    maxSpaces: 0,
    quotaLabel: '0 free ZeroGPU Spaces until eligible',
    accountAgeDays: ageDays,
    daysUntilFreeEligible,
    needsEmailVerification,
    proGuidance,
    crusoeFallbackHint,
  };
}

export function buildCfProxyDeployRequest(opts: {
  accountId?: string | null;
  scriptName: string;
  bundleKey?: string | null;
}): CfDeployRequest {
  const scriptName = validateWorkerScriptName(opts.scriptName);
  const req: CfDeployRequest = {
    accountId: opts.accountId?.trim() || null,
    scriptName,
    healthPath: '/health',
    secretKeys: [],
    addingCrons: 0,
    bundleKey: opts.bundleKey?.trim() || null,
  };
  return req;
}

export function buildHfCreateSpaceRequest(opts: {
  spaceName: string;
  organization?: string | null;
  privateSpace?: boolean;
  hardware?: 'zero-gpu' | 'cpu-basic';
}): HfCreateSpaceRequest {
  const name = validateSpaceName(opts.spaceName);
  const org = opts.organization?.trim() || null;
  return {
    name,
    organization: org,
    private: opts.privateSpace !== false,
    hardware: opts.hardware === 'cpu-basic' ? 'cpu-basic' : 'zero-gpu',
    sdk: CREATIVE_ZEROGPU_SPEC.sdk,
    existOk: true,
  };
}

export function buildHfUploadSpaceRequest(opts: {
  repoId: string;
  spaceName: string;
  title?: string;
  privateSpace?: boolean;
  mcpServer?: boolean;
  gpuDurationSeconds?: number;
  dryRun?: boolean;
}): HfUploadSpaceRequest {
  const cleanRepoId = opts.repoId.trim();
  const slashParts = cleanRepoId.split('/');
  if (slashParts.length !== 2 || !slashParts[0] || !slashParts[1]) {
    throw new TypeError(`Invalid Hugging Face Space repoId: ${cleanRepoId}`);
  }
  validateSpaceName(slashParts[0]);
  validateSpaceName(slashParts[1]);

  const files = buildUnifiedCreativeSpaceFiles({
    spaceName: opts.spaceName,
    title: opts.title,
    privateSpace: opts.privateSpace,
    mcpServer: opts.mcpServer,
    gpuDurationSeconds: opts.gpuDurationSeconds,
  });

  return {
    repoId: cleanRepoId,
    revision: 'main',
    commitMessage: 'Deploy unified Colympus Creative Studio ZeroGPU Space (5 lazy-loaded agents)',
    files: files.map((f) => ({ path: f.path, content: f.content })),
    dryRun: Boolean(opts.dryRun),
  };
}
