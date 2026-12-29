// SPDX-License-Identifier: Apache-2.0
// Pure browser-safe LG-3 Legallas Data Room Setup Contract module.
// Combines LG-3 schemas (colorado-startups.legallas-setup/v1, -room-bundle/v1, -invites/v1),
// @colorado-startups/cloudflare-free-tier-guard@^1.0.0 limits/guards,
// @colorado-startups/startup-legal-templates@^0.2.2 verbatim notices and checklist metadata,
// and Character Kit CK-8 CfRoomDeployRequest builders. Zero node:* imports, zero raw secrets.

import type { CfRoomDeployRequest, RoomKvSpec } from '@colorado-startups/character-kit/app';
import { isBlockedPrcHost } from '@colorado-startups/character-kit/registry';
import {
  CLOUDFLARE_FREE_TIER_LIMITS,
  RESEND_FREE_TIER_LIMITS,
} from '@colorado-startups/cloudflare-free-tier-guard/core';
import {
  evaluateD1Guard,
  evaluateWorkersAccountGuard,
  type D1GuardResult,
  type WorkersAccountGuardResult,
} from '@colorado-startups/cloudflare-free-tier-guard/platform';
import {
  PRODUCT_NOTICES,
  THIRD_PARTY_FORM_LICENSES,
  type ThirdPartyFormLicense,
} from '@colorado-startups/startup-legal-templates/notices';
import {
  LEGALLAS_CHECKLIST_ITEM_COUNT,
  LEGALLAS_STARTER_FOLDERS,
  type LegallasStarterFolderMeta,
} from './legallas-vault-meta.ts';

export const LEGALLAS_SETUP_SCHEMA = 'colorado-startups.legallas-setup/v1';
export const LEGALLAS_ROOM_BUNDLE_SCHEMA = 'colorado-startups.legallas-room-bundle/v1';
export const LEGALLAS_INVITES_SCHEMA = 'colorado-startups.legallas-invites/v1';

export const LEGALLAS_BUNDLE_KEYS = Object.freeze({
  web: 'legallas_web',
  mcp: 'legallas_mcp',
  backup: 'legallas_backup',
} as const);

export const LEGALLAS_MIGRATION_RANGE = Object.freeze({
  first: '0001_init.sql',
  last: '0037_mcp_handoff_jti.sql',
  count: 39,
} as const);

export type RoomWorkerRole = 'web' | 'mcp' | 'backup';

export type PqSecretName =
  | 'PQ_SIGNING_SEED_V2'
  | 'PQ_KEM_PRIVATE_SEED_V1'
  | 'PASSWORD_PEPPER'
  | 'PQ_VERIFY_KEYS_V2';

export interface PqSecretSpec {
  readonly name: PqSecretName;
  readonly workers: readonly RoomWorkerRole[];
  readonly encoding: 'base64url-seed-32' | 'base64url-seed-64' | 'random-secret-32' | 'jwks-json';
  readonly required: true;
  readonly publicOnly: boolean;
  readonly description: string;
}

export const PQ_SECRET_SCHEMA: readonly PqSecretSpec[] = Object.freeze([
  Object.freeze({
    name: 'PQ_SIGNING_SEED_V2',
    workers: Object.freeze(['web'] as const),
    encoding: 'base64url-seed-32',
    required: true,
    publicOnly: false,
    description: 'ML-DSA-65 raw signing seed for step-up proofs and MCP handoff assertions.',
  }),
  Object.freeze({
    name: 'PQ_KEM_PRIVATE_SEED_V1',
    workers: Object.freeze(['web'] as const),
    encoding: 'base64url-seed-64',
    required: true,
    publicOnly: false,
    description: 'ML-KEM-768 private seed for encrypting TOTP MFA secrets at rest.',
  }),
  Object.freeze({
    name: 'PASSWORD_PEPPER',
    workers: Object.freeze(['web'] as const),
    encoding: 'random-secret-32',
    required: true,
    publicOnly: false,
    description: 'HMAC-SHA256 pepper for recovery codes and password hashes.',
  }),
  Object.freeze({
    name: 'PQ_VERIFY_KEYS_V2',
    workers: Object.freeze(['web', 'mcp'] as const),
    encoding: 'jwks-json',
    required: true,
    publicOnly: true,
    description: 'Public-only ML-DSA-65 JWKS verifying room-to-MCP handoff assertions.',
  }),
]);

export type OAuthProviderKey = 'google' | 'microsoft' | 'apple' | 'github' | 'linkedin';

export interface OAuthProviderEnvSpec {
  readonly provider: OAuthProviderKey;
  readonly label: string;
  readonly requiredSecrets: readonly string[];
  readonly callbackPath: string;
}

export const OAUTH_ENV_CONTRACT = Object.freeze({
  sharedSecret: 'OAUTH_STATE_SECRET',
  callbackPathTemplate: '/api/auth/oauth/:provider/callback',
  providers: Object.freeze([
    Object.freeze({
      provider: 'google' as const,
      label: 'Google',
      requiredSecrets: Object.freeze(['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']),
      callbackPath: '/api/auth/oauth/google/callback',
    }),
    Object.freeze({
      provider: 'microsoft' as const,
      label: 'Microsoft',
      requiredSecrets: Object.freeze(['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET']),
      callbackPath: '/api/auth/oauth/microsoft/callback',
    }),
    Object.freeze({
      provider: 'apple' as const,
      label: 'Apple',
      requiredSecrets: Object.freeze([
        'APPLE_CLIENT_ID',
        'APPLE_TEAM_ID',
        'APPLE_KEY_ID',
        'APPLE_PRIVATE_KEY',
      ]),
      callbackPath: '/api/auth/oauth/apple/callback',
    }),
    Object.freeze({
      provider: 'github' as const,
      label: 'GitHub',
      requiredSecrets: Object.freeze(['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET']),
      callbackPath: '/api/auth/oauth/github/callback',
    }),
    Object.freeze({
      provider: 'linkedin' as const,
      label: 'LinkedIn',
      requiredSecrets: Object.freeze(['LINKEDIN_OAUTH_CLIENT_ID', 'LINKEDIN_OAUTH_CLIENT_SECRET']),
      callbackPath: '/api/auth/oauth/linkedin/callback',
    }),
  ] as readonly OAuthProviderEnvSpec[]),
});

export const EMAIL_DELIVERY_CONTRACT = Object.freeze({
  transport: 'resend' as const,
  requiredWhenNoOidc: true as const,
  secretBinding: 'RESEND_API_KEY',
  fromBinding: 'AUTH_EMAIL_FROM',
  note: 'Required on legallas-web for email sign-in links when no OIDC provider is configured.',
});

export const ALL_OPTIONAL_ROOM_SECRET_KEYS: readonly string[] = Object.freeze([
  EMAIL_DELIVERY_CONTRACT.secretBinding,
  OAUTH_ENV_CONTRACT.sharedSecret,
  ...OAUTH_ENV_CONTRACT.providers.flatMap((provider) => provider.requiredSecrets),
]);

export const ROOM_KIND_TO_ROLE = Object.freeze({
  deal: 'investor' as const,
  matter: 'counsel' as const,
});

export type RoomKind = keyof typeof ROOM_KIND_TO_ROLE;
export type GuestRole = (typeof ROOM_KIND_TO_ROLE)[RoomKind];
export type DomainMode = 'workers-dev' | 'custom-domain';

const ROOM_PREFIX_RE = /^[a-z][a-z0-9-]{1,31}$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const GENERATED_PQ_SECRET_SET: ReadonlySet<string> = new Set(PQ_SECRET_SCHEMA.map((s) => s.name));
const ALLOWED_OPTIONAL_SECRET_SET: ReadonlySet<string> = new Set(ALL_OPTIONAL_ROOM_SECRET_KEYS);
const VALID_OAUTH_PROVIDERS: ReadonlySet<string> = new Set(
  OAUTH_ENV_CONTRACT.providers.map((p) => p.provider),
);

export function validateRoomPrefix(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!ROOM_PREFIX_RE.test(clean) || clean.endsWith('-') || clean.includes('--')) {
    throw new TypeError(
      'Room prefix must be 2 to 32 lowercase letters, digits, or single hyphens, starting with a letter.',
    );
  }
  return clean;
}

export function validateCustomHostname(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/\.+$/, '');
  if (
    !clean ||
    clean.includes('://') ||
    clean.includes('/') ||
    clean.includes(':') ||
    clean.includes('*') ||
    !HOSTNAME_RE.test(clean)
  ) {
    throw new TypeError('Enter a bare custom hostname (for example room.yourdomain.com) with no scheme, path, port, or wildcard.');
  }
  if (
    clean === 'example.com' ||
    clean.endsWith('.example.com') ||
    clean.endsWith('.example') ||
    clean.includes('.example.') ||
    clean.endsWith('.local') ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.internal')
  ) {
    throw new TypeError('Replace placeholder or local hostnames with your live Cloudflare zone hostname.');
  }
  if (isBlockedPrcHost(clean)) {
    throw new TypeError(`Blocked hostname domain: ${clean}`);
  }
  return clean;
}

export interface DerivedRoomResources {
  readonly prefix: string;
  readonly webScript: string;
  readonly mcpScript: string;
  readonly backupScript: string | null;
  readonly d1Name: string;
  readonly kvNamespaces: readonly RoomKvSpec[];
  readonly r2Buckets: readonly string[];
}

export function deriveDefaultRoomResources(
  rawPrefix: string,
  includeBackupWorker: boolean,
): DerivedRoomResources {
  const prefix = validateRoomPrefix(rawPrefix);
  const r2Buckets = [`${prefix}-docs`, `${prefix}-law`, `${prefix}-scratch`];
  if (includeBackupWorker) {
    r2Buckets.push(`${prefix}-backups`);
  }
  return {
    prefix,
    webScript: `${prefix}-web`,
    mcpScript: `${prefix}-mcp`,
    backupScript: includeBackupWorker ? `${prefix}-backup` : null,
    d1Name: `${prefix}-db`,
    kvNamespaces: [
      { binding: 'SESSION_KV', title: `${prefix}-session-kv` },
      { binding: 'RATE_LIMIT_KV', title: `${prefix}-rate-limit-kv` },
    ],
    r2Buckets,
  };
}

export interface RoomAuthReadinessResult {
  readonly ready: boolean;
  readonly mode: 'oauth-and-magic-link' | 'oauth-only' | 'magic-link-only' | 'incomplete';
  readonly configuredOAuthProviders: readonly OAuthProviderKey[];
  readonly magicLinkReady: boolean;
  readonly missingKeys: readonly string[];
  readonly summary: string;
}

export function validateRoomAuthReadiness(
  selectedProviders: readonly OAuthProviderKey[],
  savedSecretKeys: ReadonlySet<string>,
): RoomAuthReadinessResult {
  const magicLinkReady = savedSecretKeys.has(EMAIL_DELIVERY_CONTRACT.secretBinding);
  const hasStateSecret = savedSecretKeys.has(OAUTH_ENV_CONTRACT.sharedSecret);
  const configuredOAuthProviders: OAuthProviderKey[] = [];
  const missingSet = new Set<string>();

  const uniqueSelected = Array.from(new Set(selectedProviders));
  for (const provider of uniqueSelected) {
    const spec = OAUTH_ENV_CONTRACT.providers.find((entry) => entry.provider === provider);
    if (!spec) continue;
    const missingForProvider = spec.requiredSecrets.filter((key) => !savedSecretKeys.has(key));
    if (hasStateSecret && missingForProvider.length === 0) {
      configuredOAuthProviders.push(provider);
    } else {
      if (!hasStateSecret) {
        missingSet.add(OAUTH_ENV_CONTRACT.sharedSecret);
      }
      for (const key of missingForProvider) {
        missingSet.add(key);
      }
    }
  }

  const hasOAuth = configuredOAuthProviders.length > 0;
  if (uniqueSelected.length === 0 && !magicLinkReady) {
    missingSet.add(EMAIL_DELIVERY_CONTRACT.secretBinding);
  } else if (!hasOAuth && !magicLinkReady) {
    missingSet.add(EMAIL_DELIVERY_CONTRACT.secretBinding);
  }

  if (hasOAuth && magicLinkReady) {
    return {
      ready: true,
      mode: 'oauth-and-magic-link',
      configuredOAuthProviders,
      magicLinkReady: true,
      missingKeys: Array.from(missingSet),
      summary: `Ready: ${configuredOAuthProviders.join(', ')} OIDC + Resend magic links configured in OS Keychain.`,
    };
  }
  if (hasOAuth) {
    return {
      ready: true,
      mode: 'oauth-only',
      configuredOAuthProviders,
      magicLinkReady: false,
      missingKeys: Array.from(missingSet),
      summary: `Ready: ${configuredOAuthProviders.join(', ')} OIDC configured in OS Keychain.`,
    };
  }
  if (magicLinkReady) {
    return {
      ready: true,
      mode: 'magic-link-only',
      configuredOAuthProviders: [],
      magicLinkReady: true,
      missingKeys: Array.from(missingSet),
      summary: 'Ready: RESEND_API_KEY saved in OS Keychain for magic-link sign-in.',
    };
  }
  return {
    ready: false,
    mode: 'incomplete',
    configuredOAuthProviders: [],
    magicLinkReady: false,
    missingKeys: Array.from(missingSet),
    summary: `Save either RESEND_API_KEY or complete at least one OIDC provider (plus OAUTH_STATE_SECRET) before deploying.`,
  };
}

export interface LegallasRoomWizardConfig {
  readonly accountId?: string | null;
  readonly roomPrefix: string;
  readonly includeBackupWorker: boolean;
  readonly domainMode: DomainMode;
  readonly webCustomHostname?: string;
  readonly mcpCustomHostname?: string;
  readonly rotatePqSecrets?: boolean;
  readonly configureNativePqSeam?: boolean;
  readonly selectedOAuthProviders: readonly OAuthProviderKey[];
  readonly savedSecretKeys: ReadonlySet<string>;
}

/**
 * Builds a Character Kit CK-8 CfRoomDeployRequest containing ONLY secret key names
 * (never secret values) and enforcing least-privilege PQ secret scoping per Worker.
 */
export function buildLegallasRoomDeployRequest(config: LegallasRoomWizardConfig): CfRoomDeployRequest {
  const resources = deriveDefaultRoomResources(config.roomPrefix, config.includeBackupWorker);
  const useCustomDomain = config.domainMode === 'custom-domain';
  const webHost = useCustomDomain ? validateCustomHostname(config.webCustomHostname ?? '') : null;
  const mcpHost = useCustomDomain ? validateCustomHostname(config.mcpCustomHostname ?? '') : null;

  if (useCustomDomain && webHost && mcpHost && webHost === mcpHost) {
    throw new TypeError('legallas-web and legallas-mcp require distinct custom hostnames.');
  }

  const authReadiness = validateRoomAuthReadiness(
    config.selectedOAuthProviders,
    config.savedSecretKeys,
  );
  // Forward only RESEND_API_KEY (if saved) plus OAUTH_STATE_SECRET and required secrets
  // for selected, completely configured OIDC providers. Never forward unchecked or partial keys
  // or generated PQ secret names.
  const webSecretKeySet = new Set<string>();
  if (
    config.savedSecretKeys.has(EMAIL_DELIVERY_CONTRACT.secretBinding) &&
    !GENERATED_PQ_SECRET_SET.has(EMAIL_DELIVERY_CONTRACT.secretBinding)
  ) {
    webSecretKeySet.add(EMAIL_DELIVERY_CONTRACT.secretBinding);
  }
  if (authReadiness.configuredOAuthProviders.length > 0) {
    webSecretKeySet.add(OAUTH_ENV_CONTRACT.sharedSecret);
    for (const providerKey of authReadiness.configuredOAuthProviders) {
      const spec = OAUTH_ENV_CONTRACT.providers.find((entry) => entry.provider === providerKey);
      if (!spec) continue;
      for (const secretName of spec.requiredSecrets) {
        if (
          ALLOWED_OPTIONAL_SECRET_SET.has(secretName) &&
          !GENERATED_PQ_SECRET_SET.has(secretName)
        ) {
          webSecretKeySet.add(secretName);
        }
      }
    }
  }
  const webSecretKeys = ALL_OPTIONAL_ROOM_SECRET_KEYS.filter((key) => webSecretKeySet.has(key));

  const rotatePqSecrets = Boolean(config.rotatePqSecrets);
  const configureSeam = Boolean(config.configureNativePqSeam);
  if (configureSeam && !rotatePqSecrets) {
    throw new TypeError(
      'Native PQ Auth desktop seam requires rotatePqSecrets: true when deploying (preserving existing room PQ secrets cannot wire a new runtime).',
    );
  }

  const req: CfRoomDeployRequest = {
    accountId: config.accountId?.trim() || null,
    d1Name: resources.d1Name,
    kvNamespaces: resources.kvNamespaces.map((ns) => ({ binding: ns.binding, title: ns.title })),
    r2Buckets: [...resources.r2Buckets],
    web: {
      scriptName: resources.webScript,
      bundleKey: LEGALLAS_BUNDLE_KEYS.web,
      bindD1: true,
      kvBindingNames: resources.kvNamespaces.map((ns) => ns.binding),
      attachment: webHost ? { kind: 'custom-domain', hostname: webHost } : null,
      enableWorkersDev: !useCustomDomain,
      healthPath: '/health',
      skipHealthCheck: false,
      secretKeys: webSecretKeys,
      generatedSecrets: [
        'PQ_SIGNING_SEED_V2',
        'PQ_KEM_PRIVATE_SEED_V1',
        'PASSWORD_PEPPER',
        'PQ_VERIFY_KEYS_V2',
      ],
      addingCrons: 0,
    },
    mcp: {
      scriptName: resources.mcpScript,
      bundleKey: LEGALLAS_BUNDLE_KEYS.mcp,
      bindD1: true,
      kvBindingNames: ['RATE_LIMIT_KV'],
      attachment: mcpHost ? { kind: 'custom-domain', hostname: mcpHost } : null,
      enableWorkersDev: !useCustomDomain,
      healthPath: '/health',
      skipHealthCheck: false,
      secretKeys: [],
      generatedSecrets: ['PQ_VERIFY_KEYS_V2'],
      addingCrons: 0,
    },
    backup: resources.backupScript
      ? {
          scriptName: resources.backupScript,
          bundleKey: LEGALLAS_BUNDLE_KEYS.backup,
          bindD1: true,
          kvBindingNames: [],
          attachment: null,
          enableWorkersDev: false,
          healthPath: null,
          skipHealthCheck: true,
          secretKeys: [],
          generatedSecrets: [],
          addingCrons: 1,
        }
      : null,
    mintPqSecrets: true,
    rotatePqSecrets,
    pqAuthSeam: configureSeam
      ? {
          clientId: 'colympus-desktop',
          passkeyRpId: webHost,
        }
      : null,
  };

  return req;
}

export interface FreeTierPlanEvaluation {
  readonly withinFreeTier: boolean;
  readonly workersAdded: number;
  readonly d1Added: number;
  readonly r2BucketsAdded: number;
  readonly kvNamespacesAdded: number;
  readonly cronsAdded: number;
  readonly workersGuard: WorkersAccountGuardResult;
  readonly d1Guard: D1GuardResult;
  readonly highlights: readonly string[];
  readonly warnings: readonly string[];
}

export function evaluateLegallasFreeTierPlan(opts: {
  readonly existingWorkers?: number;
  readonly existingD1Databases?: number;
  readonly includeBackupWorker: boolean;
}): FreeTierPlanEvaluation {
  const existingWorkers = Math.max(0, Math.floor(opts.existingWorkers ?? 0));
  const existingD1Databases = Math.max(0, Math.floor(opts.existingD1Databases ?? 0));
  const workersAdded = opts.includeBackupWorker ? 3 : 2;
  const d1Added = 1;
  const kvNamespacesAdded = 2;
  const r2BucketsAdded = opts.includeBackupWorker ? 4 : 3;
  const cronsAdded = opts.includeBackupWorker ? 1 : 0;

  const workersGuard = evaluateWorkersAccountGuard({
    workersCount: existingWorkers,
    requestedWorkers: workersAdded,
    cronTriggers: 0,
    requestedCronTriggers: cronsAdded,
  });

  const d1Guard = evaluateD1Guard({
    databaseCount: existingD1Databases,
    requestedDatabases: d1Added,
  });

  const warnings: string[] = [];
  if (!workersGuard.allowed) {
    warnings.push(
      `Workers free-tier safe cap reached (metric: ${workersGuard.breachedMetric ?? 'workers_per_account'}).`,
    );
  }
  if (!d1Guard.allowed) {
    warnings.push(
      `D1 free-tier safe cap reached (metric: ${d1Guard.breachedMetric ?? 'databases_per_account'}).`,
    );
  }

  const cf = CLOUDFLARE_FREE_TIER_LIMITS;
  const highlights = [
    `$0 Workers: ${cf.workers.requestsPerDay.toLocaleString('en-US')} req/day, ${cf.workers.workersPerAccountSafeCap} safe-cap Workers (${cf.workers.workersPerAccountLimit} max)`,
    `$0 D1: ${cf.d1.storageGb} GB storage, ${cf.d1.databasesPerAccountSafeCap} safe-cap DBs (${cf.d1.databasesPerAccountLimit} max), ${cf.d1.rowsReadPerDay.toLocaleString('en-US')} reads/day`,
    `$0 R2: ${cf.r2.storageGbLimit} GB storage, ${cf.r2.classAOpsPerMonthSafeCap.toLocaleString('en-US')} safe-cap Class A ops/mo`,
    `$0 KV: ${cf.kv.readsPerDayLimit.toLocaleString('en-US')} reads/day, ${cf.kv.writesPerDayLimit.toLocaleString('en-US')} writes/day`,
    `$0 Workers AI: ${cf.workersAi.neuronsPerDay.toLocaleString('en-US')} Neurons/day free (resets ${cf.workersAi.resetUtc} UTC)`,
    `$0 Resend: ${RESEND_FREE_TIER_LIMITS.emailsPerMonthLimit.toLocaleString('en-US')} emails/mo, ${RESEND_FREE_TIER_LIMITS.safeContactCap} safe-cap contacts (${RESEND_FREE_TIER_LIMITS.maxContactsLimit} max)`,
  ];

  return {
    withinFreeTier: workersGuard.allowed && d1Guard.allowed,
    workersAdded,
    d1Added,
    r2BucketsAdded,
    kvNamespacesAdded,
    cronsAdded,
    workersGuard,
    d1Guard,
    highlights,
    warnings,
  };
}

export type StarterFolderSummary = LegallasStarterFolderMeta;

export interface LegallasLegalContext {
  readonly shortLine: string;
  readonly compactLabel: string;
  readonly acknowledgementTick: string;
  readonly whoCanSeeWhat: string;
  readonly templateLicenceLine: string;
  readonly checklistItemCount: number;
  readonly starterFolders: readonly StarterFolderSummary[];
  readonly thirdPartyForms: readonly ThirdPartyFormLicense[];
}

export function getLegallasLegalContext(): LegallasLegalContext {
  const starterFolders: StarterFolderSummary[] = LEGALLAS_STARTER_FOLDERS.map((folder) => ({
    number: folder.number,
    title: folder.title,
    itemCount: folder.itemCount,
  }));
  const thirdPartyForms: ThirdPartyFormLicense[] = Object.values(THIRD_PARTY_FORM_LICENSES);
  return {
    shortLine: PRODUCT_NOTICES.shortLine,
    compactLabel: PRODUCT_NOTICES.compactLabel,
    acknowledgementTick: PRODUCT_NOTICES.fullNoticeSections.acknowledgementTick,
    whoCanSeeWhat: PRODUCT_NOTICES.fullNoticeSections.whoCanSeeWhat,
    templateLicenceLine: PRODUCT_NOTICES.templateLicenceLine,
    checklistItemCount: LEGALLAS_CHECKLIST_ITEM_COUNT,
    starterFolders,
    thirdPartyForms,
  };
}

export interface LegallasWebHealthPayload {
  readonly ok: true;
  readonly service: 'legallas-web';
  readonly schema: typeof LEGALLAS_SETUP_SCHEMA;
  readonly auth: {
    readonly mode: 'pq-self-hosted';
    readonly signing_ready: boolean;
    readonly kem_ready: boolean;
    readonly pepper_ready: boolean;
    readonly verify_keys_ready: boolean;
    readonly magic_link_ready: boolean;
    readonly mfa_required: boolean;
    readonly oauth_providers: readonly OAuthProviderKey[];
  };
  readonly rooms_enabled: boolean;
}

export interface LegallasMcpHealthPayload {
  readonly ok: true;
  readonly service: 'legallas-mcp';
  readonly schema: typeof LEGALLAS_SETUP_SCHEMA;
  readonly auth: {
    readonly mode: 'pq-handoff';
    readonly verify_keys_ready: boolean;
    readonly mfa_required: boolean;
  };
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

export function parseWebHealthPayload(raw: unknown): LegallasWebHealthPayload | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  if (obj.ok !== true || obj.service !== 'legallas-web' || obj.schema !== LEGALLAS_SETUP_SCHEMA) {
    return null;
  }
  const auth = asRecord(obj.auth);
  if (!auth || auth.mode !== 'pq-self-hosted') return null;
  const boolFlags = [
    auth.signing_ready,
    auth.kem_ready,
    auth.pepper_ready,
    auth.verify_keys_ready,
    auth.magic_link_ready,
    auth.mfa_required,
    obj.rooms_enabled,
  ];
  if (!boolFlags.every((flag) => typeof flag === 'boolean')) return null;
  const rawProviders = Array.isArray(auth.oauth_providers) ? auth.oauth_providers : null;
  if (!rawProviders) return null;
  const oauthProviders = rawProviders.filter(
    (entry): entry is OAuthProviderKey => typeof entry === 'string' && VALID_OAUTH_PROVIDERS.has(entry),
  );
  return {
    ok: true,
    service: 'legallas-web',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-self-hosted',
      signing_ready: auth.signing_ready as boolean,
      kem_ready: auth.kem_ready as boolean,
      pepper_ready: auth.pepper_ready as boolean,
      verify_keys_ready: auth.verify_keys_ready as boolean,
      magic_link_ready: auth.magic_link_ready as boolean,
      mfa_required: auth.mfa_required as boolean,
      oauth_providers: oauthProviders,
    },
    rooms_enabled: obj.rooms_enabled as boolean,
  };
}

export function parseMcpHealthPayload(raw: unknown): LegallasMcpHealthPayload | null {
  const obj = asRecord(raw);
  if (!obj) return null;
  if (obj.ok !== true || obj.service !== 'legallas-mcp' || obj.schema !== LEGALLAS_SETUP_SCHEMA) {
    return null;
  }
  const auth = asRecord(obj.auth);
  if (!auth || auth.mode !== 'pq-handoff') return null;
  if (typeof auth.verify_keys_ready !== 'boolean' || typeof auth.mfa_required !== 'boolean') {
    return null;
  }
  return {
    ok: true,
    service: 'legallas-mcp',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-handoff',
      verify_keys_ready: auth.verify_keys_ready,
      mfa_required: auth.mfa_required,
    },
  };
}

export interface HealthReadinessEvaluation {
  readonly ready: boolean;
  readonly webPqReady: boolean;
  readonly mcpPqReady: boolean;
  readonly loginMethodReady: boolean;
  readonly mfaRequired: boolean;
  readonly roomsEnabled: boolean;
  readonly issues: readonly string[];
}

export function evaluateHealthReadiness(
  web: LegallasWebHealthPayload | null,
  mcp: LegallasMcpHealthPayload | null,
): HealthReadinessEvaluation {
  const issues: string[] = [];
  if (!web) {
    issues.push('legallas-web /health payload missing or invalid.');
  }
  if (!mcp) {
    issues.push('legallas-mcp /health payload missing or invalid.');
  }
  const webPqReady = Boolean(
    web &&
      web.auth.signing_ready &&
      web.auth.kem_ready &&
      web.auth.pepper_ready &&
      web.auth.verify_keys_ready,
  );
  if (web && !webPqReady) {
    issues.push('legallas-web is missing one or more PQ secrets.');
  }
  const mcpPqReady = Boolean(mcp && mcp.auth.verify_keys_ready);
  if (mcp && !mcpPqReady) {
    issues.push('legallas-mcp is missing valid PQ_VERIFY_KEYS_V2.');
  }
  const loginMethodReady = Boolean(
    web && (web.auth.magic_link_ready || web.auth.oauth_providers.length > 0),
  );
  if (web && !loginMethodReady) {
    issues.push('No login delivery configured on legallas-web (RESEND_API_KEY or OIDC).');
  }
  return {
    ready: Boolean(web && mcp && webPqReady && mcpPqReady && loginMethodReady),
    webPqReady,
    mcpPqReady,
    loginMethodReady,
    mfaRequired: Boolean(web?.auth.mfa_required),
    roomsEnabled: Boolean(web?.rooms_enabled),
    issues,
  };
}

export function canEnableMfaEnforcement(state: {
  readonly passkeyVerified: boolean;
  readonly totpVerified: boolean;
}): { readonly allowed: boolean; readonly reason: string } {
  if (state.passkeyVerified && state.totpVerified) {
    return {
      allowed: true,
      reason: 'Passkey and ML-KEM-768 TOTP both verified. Safe to enforce REQUIRE_MFA=1.',
    };
  }
  if (state.passkeyVerified) {
    return {
      allowed: true,
      reason: 'Hardware Passkey verified. Safe to enforce REQUIRE_MFA=1.',
    };
  }
  if (state.totpVerified) {
    return {
      allowed: true,
      reason: 'ML-KEM-768 TOTP verified. Safe to enforce REQUIRE_MFA=1.',
    };
  }
  return {
    allowed: false,
    reason: 'Verify at least one strong factor (Passkey or ML-KEM-768 TOTP) before enforcing REQUIRE_MFA=1.',
  };
}

export function evaluateTeardownSafety(input: {
  readonly legalHoldActive: boolean;
  readonly deployedScripts: readonly string[];
  readonly confirmedRoomPrefix: string;
  readonly expectedRoomPrefix: string;
}): {
  readonly allowed: boolean;
  readonly blockedByLegalHold: boolean;
  readonly preservesDataStores: true;
  readonly reason: string;
} {
  if (input.legalHoldActive) {
    return {
      allowed: false,
      blockedByLegalHold: true,
      preservesDataStores: true,
      reason: 'Teardown blocked: Legal Hold is active. Lift the hold before removing any Worker.',
    };
  }
  if (input.deployedScripts.length === 0) {
    return {
      allowed: false,
      blockedByLegalHold: false,
      preservesDataStores: true,
      reason: 'No deployed Workers are registered for teardown.',
    };
  }
  const cleanExpected = input.expectedRoomPrefix.trim().toLowerCase();
  const cleanConfirmed = input.confirmedRoomPrefix.trim().toLowerCase();
  if (!cleanExpected || cleanConfirmed !== cleanExpected) {
    return {
      allowed: false,
      blockedByLegalHold: false,
      preservesDataStores: true,
      reason: `Type "${cleanExpected}" to confirm Worker removal. D1 and R2 data remain preserved.`,
    };
  }
  return {
    allowed: true,
    blockedByLegalHold: false,
    preservesDataStores: true,
    reason: `Ready to remove ${input.deployedScripts.length} Worker(s) via Wax Seal. D1 databases, R2 buckets, and audit records are preserved non-destructively.`,
  };
}

export interface InviteInput {
  readonly roomId: string;
  readonly roomKind: RoomKind;
  readonly role: GuestRole;
  readonly email: string;
  readonly name?: string;
  readonly days?: number;
}

export interface ValidatedInvitePayload {
  readonly roomId: string;
  readonly role: GuestRole;
  readonly email: string;
  readonly name?: string;
  readonly days: number;
}

export function validateInviteInput(input: InviteInput): ValidatedInvitePayload {
  const roomId = input.roomId.trim();
  if (!roomId || roomId.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(roomId)) {
    throw new TypeError('Enter a valid room ID (letters, digits, hyphens, or underscores).');
  }
  const expectedRole = ROOM_KIND_TO_ROLE[input.roomKind];
  if (!expectedRole) {
    throw new TypeError('Room kind must be deal or matter.');
  }
  if (input.role !== expectedRole) {
    throw new TypeError(`Role mismatch: ${input.roomKind} rooms only accept "${expectedRole}" guest invites.`);
  }
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    throw new TypeError('Enter a valid guest email address.');
  }
  const rawDays = input.days ?? 120;
  if (!Number.isInteger(rawDays) || rawDays < 1 || rawDays > 730) {
    throw new TypeError('Invite duration must be a whole number of days between 1 and 730.');
  }
  const name = input.name?.trim();
  return {
    roomId,
    role: expectedRole,
    email,
    ...(name ? { name } : {}),
    days: rawDays,
  };
}

export interface InvitesListResponse {
  readonly schema: typeof LEGALLAS_INVITES_SCHEMA;
  readonly roomsEnabled: boolean;
  readonly members: ReadonlyArray<{
    readonly email: string;
    readonly role: string;
    readonly name: string | null;
    readonly added_at: string;
  }>;
  readonly rooms: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly kind: RoomKind;
    readonly invites: ReadonlyArray<{
      readonly email: string;
      readonly role: string;
      readonly expiresAt: string | null;
    }>;
  }>;
}

export interface InviteCreateResponse {
  readonly schema: typeof LEGALLAS_INVITES_SCHEMA;
  readonly roomId: string;
  readonly role: GuestRole;
  readonly share: {
    readonly roomUrl: string;
    readonly connectUrl: string;
    readonly message: string;
  };
}

export function parseInvitesListResponse(raw: unknown): InvitesListResponse | null {
  const obj = asRecord(raw);
  if (!obj || obj.schema !== LEGALLAS_INVITES_SCHEMA || typeof obj.roomsEnabled !== 'boolean') {
    return null;
  }
  if (!Array.isArray(obj.members) || !Array.isArray(obj.rooms)) {
    return null;
  }
  const members = obj.members
    .map((m) => asRecord(m))
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m.email === 'string' && typeof m.role === 'string'))
    .map((m) => ({
      email: m.email as string,
      role: m.role as string,
      name: typeof m.name === 'string' ? m.name : null,
      added_at: typeof m.added_at === 'string' ? m.added_at : '',
    }));
  const rooms = obj.rooms
    .map((r) => asRecord(r))
    .filter(
      (r): r is Record<string, unknown> =>
        Boolean(r && typeof r.id === 'string' && (r.kind === 'deal' || r.kind === 'matter')),
    )
    .map((r) => ({
      id: r.id as string,
      name: typeof r.name === 'string' ? r.name : (r.id as string),
      kind: r.kind as RoomKind,
      invites: Array.isArray(r.invites)
        ? r.invites
            .map((inv) => asRecord(inv))
            .filter((inv): inv is Record<string, unknown> => Boolean(inv && typeof inv.email === 'string'))
            .map((inv) => ({
              email: inv.email as string,
              role: typeof inv.role === 'string' ? inv.role : ROOM_KIND_TO_ROLE[r.kind as RoomKind],
              expiresAt: typeof inv.expiresAt === 'string' ? inv.expiresAt : null,
            }))
        : [],
    }));
  return {
    schema: LEGALLAS_INVITES_SCHEMA,
    roomsEnabled: obj.roomsEnabled,
    members,
    rooms,
  };
}

export function parseInviteCreateResponse(raw: unknown): InviteCreateResponse | null {
  const obj = asRecord(raw);
  if (!obj || obj.schema !== LEGALLAS_INVITES_SCHEMA) return null;
  if (typeof obj.roomId !== 'string' || (obj.role !== 'investor' && obj.role !== 'counsel')) {
    return null;
  }
  const share = asRecord(obj.share);
  if (
    !share ||
    typeof share.roomUrl !== 'string' ||
    typeof share.connectUrl !== 'string' ||
    typeof share.message !== 'string'
  ) {
    return null;
  }
  return {
    schema: LEGALLAS_INVITES_SCHEMA,
    roomId: obj.roomId,
    role: obj.role,
    share: {
      roomUrl: share.roomUrl,
      connectUrl: share.connectUrl,
      message: share.message,
    },
  };
}

export function formatInviteShareClipboard(res: InviteCreateResponse): string {
  return [
    res.share.message,
    `Room URL: ${res.share.roomUrl}`,
    `AI Connect URL: ${res.share.connectUrl}`,
  ].join('\n');
}
