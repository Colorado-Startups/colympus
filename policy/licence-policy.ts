// SPDX-License-Identifier: Apache-2.0
// Synced from Colorado-Startups/character-kit policy/ (canonical source once v1.8.0 releases).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type LicenceDecision = 'default' | 'opt-in' | 'refuse';

export interface ApprovedDefaultRecord {
  readonly version: string;
  readonly by: string;
  readonly date: string;
  readonly revenue_cap_usd?: number;
  readonly ai_label_required?: boolean;
  readonly attribution_required?: boolean;
}

export interface LicenceClassSpec {
  readonly meaning: string;
  readonly examples: readonly string[];
  readonly fallback: LicenceDecision;
  readonly pragmatic_oss_floor_usd?: number;
  readonly approved_defaults?: Readonly<Record<string, ApprovedDefaultRecord>>;
}

export interface LicenceEntry {
  readonly id?: string;
  readonly class?: string;
  readonly version?: string;
  readonly revenue_cap_usd?: number | null;
  readonly territory_excluded?: readonly string[];
  readonly commercial_model_use?: boolean;
  readonly commercial_outputs?: boolean;
  readonly ai_label_required?: boolean;
  readonly attribution_required?: boolean;
}

export const MODEL_WEIGHT_EXTENSIONS = Object.freeze([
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
] as const);

const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const CLASSES_PATH = join(MODULE_DIR, 'licence_classes.json');

function isNonNegFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function loadLicenceClasses(path: string = CLASSES_PATH): Record<string, LicenceClassSpec> {
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { classes: Record<string, LicenceClassSpec> };
  return parsed.classes;
}

export function decideLicence(
  entry: LicenceEntry,
  classes?: Record<string, LicenceClassSpec> | null,
): LicenceDecision {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return 'refuse';
  }
  const map = classes ?? loadLicenceClasses();
  const cls = entry.class;
  if (!cls || typeof cls !== 'string' || !Object.hasOwn(map, cls)) {
    return 'refuse';
  }
  if (entry.commercial_model_use === false || entry.commercial_outputs === false) {
    return 'refuse';
  }
  if (cls === 'revenue-capped' && !isNonNegFiniteNumber(entry.revenue_cap_usd)) {
    return 'refuse';
  }
  if (cls === 'territory-limited' && (!Array.isArray(entry.territory_excluded) || entry.territory_excluded.length === 0)) {
    return 'refuse';
  }
  if (cls !== 'revenue-capped' && entry.revenue_cap_usd !== undefined && entry.revenue_cap_usd !== null) {
    return 'refuse';
  }
  if (cls !== 'territory-limited' && Array.isArray(entry.territory_excluded) && entry.territory_excluded.length > 0) {
    return 'refuse';
  }

  const classSpec = map[cls];
  if (cls === 'use-restricted') {
    const approved = classSpec.approved_defaults;
    const record = approved && entry.id && Object.hasOwn(approved, entry.id) ? approved[entry.id] : null;
    if (record && record.version && record.version === entry.version) {
      return 'default';
    }
  } else if (cls === 'revenue-capped') {
    const floor = classSpec.pragmatic_oss_floor_usd;
    const approved = classSpec.approved_defaults;
    const record = approved && entry.id && Object.hasOwn(approved, entry.id) ? approved[entry.id] : null;
    if (
      record
      && isNonNegFiniteNumber(floor)
      && floor > 0
      && isNonNegFiniteNumber(record.revenue_cap_usd)
      && record.revenue_cap_usd >= floor
      && Boolean(record.version)
      && record.version === entry.version
      && entry.revenue_cap_usd === record.revenue_cap_usd
      && (!record.ai_label_required || entry.ai_label_required === true)
      && (!record.attribution_required || entry.attribution_required === true)
    ) {
      return 'default';
    }
  }

  return classSpec.fallback;
}
