// SPDX-License-Identifier: Apache-2.0
// Zero-terminal Legallas Data Room Setup Wizard rendered on the Legallas desk in Colympus.
// Strict CSP: pure DOM APIs only (zero innerHTML, zero inline scripts, zero inline styles).
// Zero raw secrets in JS memory or persisted state: OS Keychain is write-only via secretSet/secretHas.

import type {
  CharacterKitIpc,
  CfRoomDeployResult,
  PasskeyCreationOptions,
} from '@colorado-startups/character-kit/app';
import {
  ALL_OPTIONAL_ROOM_SECRET_KEYS,
  buildLegallasRoomDeployRequest,
  canEnableMfaEnforcement,
  deriveDefaultRoomResources,
  EMAIL_DELIVERY_CONTRACT,
  evaluateHealthReadiness,
  evaluateLegallasFreeTierPlan,
  evaluateTeardownSafety,
  formatInviteShareClipboard,
  getLegallasLegalContext,
  LEGALLAS_MIGRATION_RANGE,
  OAUTH_ENV_CONTRACT,
  parseInviteCreateResponse,
  parseInvitesListResponse,
  parseMcpHealthPayload,
  parseWebHealthPayload,
  PQ_SECRET_SCHEMA,
  ROOM_KIND_TO_ROLE,
  validateCustomHostname,
  validateInviteInput,
  validateRoomAuthReadiness,
  validateRoomPrefix,
  type DomainMode,
  type GuestRole,
  type InviteCreateResponse,
  type InvitesListResponse,
  type LegallasMcpHealthPayload,
  type LegallasWebHealthPayload,
  type OAuthProviderKey,
  type RoomKind,
} from './legallas-setup-contract.ts';
import type { UiCharacter } from './types.ts';

export type CfTokenState = 'disconnected' | 'active' | 'revoked';

export interface CfAccountOption {
  readonly id: string;
  readonly name: string;
}

export interface LegallasWizardStateSnapshot {
  readonly activeStep: number;
  readonly disclosureAccepted: boolean;
  readonly cfTokenState: CfTokenState;
  readonly autoRevokeCfToken: boolean;
  readonly roomPrefix: string;
  readonly includeBackupWorker: boolean;
  readonly domainMode: DomainMode;
  readonly webCustomHostname: string;
  readonly mcpCustomHostname: string;
  readonly rotatePqSecrets: boolean;
  readonly configureNativePqSeam: boolean;
  readonly selectedOAuthProviders: readonly OAuthProviderKey[];
  readonly savedSecretKeys: readonly string[];
  readonly deployedResult: CfRoomDeployResult | null;
  readonly webHealth: LegallasWebHealthPayload | null;
  readonly mcpHealth: LegallasMcpHealthPayload | null;
  readonly pqSessionAuthenticated: boolean;
  readonly passkeyVerified: boolean;
  readonly totpVerified: boolean;
  readonly mfaEnforced: boolean;
  readonly legalHoldActive: boolean;
  readonly invitesList: InvitesListResponse | null;
  readonly lastInviteCreated: InviteCreateResponse | null;
  readonly lastStatusMessage: string;
}

export interface LegallasRoomWizardController {
  render(character: UiCharacter): void;
  getState(): LegallasWizardStateSnapshot;
}

interface WizardStepMeta {
  readonly id: number;
  readonly label: string;
  readonly title: string;
}

const WIZARD_STEPS: readonly WizardStepMeta[] = Object.freeze([
  { id: 0, label: '1. Cloudflare', title: '1-Login Cloudflare PKCE OAuth' },
  { id: 1, label: '2. Room & Secrets', title: 'Room Resources, PQ Keys & Auth Secrets' },
  { id: 2, label: '3. Deploy & /health', title: 'Wax Seal Multi-Worker Deploy & Health Check' },
  { id: 3, label: '4. PQ Auth & MFA', title: 'PQ Sign-In, Passkey & Strong-Factor Gate' },
  { id: 4, label: '5. Share Invites', title: 'Role-Scoped Room Invites (/api/invites)' },
  { id: 5, label: '6. Teardown', title: 'Legal-Hold-Safe Worker Removal' },
]);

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
  const pill = makeEl('span', 'badge lw-pill', label);
  if (variant) {
    pill.dataset.variant = variant;
  }
  return pill;
}

function copyText(text: string, button: HTMLButtonElement, defaultLabel: string): void {
  void (async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Copy failed';
    }
    setTimeout(() => {
      button.textContent = defaultLabel;
    }, 1500);
  })();
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function normalizeCfAccounts(raw: Array<Record<string, unknown>>): CfAccountOption[] {
  const out: CfAccountOption[] = [];
  for (const row of raw) {
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : id;
    if (id) out.push({ id, name: name || id });
  }
  return out;
}

export function createLegallasRoomWizardController(opts: {
  container: HTMLElement | null;
  ipc: CharacterKitIpc | null;
  bundlesConfigured?: boolean;
  onMcpUrlReady?: (mcpUrl: string) => void;
  onStateChange?: (state: LegallasWizardStateSnapshot) => void;
}): LegallasRoomWizardController {
  const { container, ipc, onMcpUrlReady, onStateChange } = opts;
  const bundlesConfigured = Boolean(opts.bundlesConfigured);
  const legalCtx = getLegallasLegalContext();

  let activeCharacter: UiCharacter | null = null;
  let activeStep = 0;
  let disclosureAccepted = false;
  let cfTokenState: CfTokenState = 'disconnected';
  let cfAccounts: CfAccountOption[] = [];
  let selectedAccountId = '';
  let autoRevokeCfToken = true;

  let roomPrefix = 'legallas-room';
  let includeBackupWorker = false;
  let domainMode: DomainMode = 'workers-dev';
  let webCustomHostname = '';
  let mcpCustomHostname = '';
  let rotatePqSecrets = false;
  let configureNativePqSeam = false;
  let selectedOAuthProviders: OAuthProviderKey[] = [];
  const savedSecretKeys = new Set<string>();
  let keychainHydrated = false;
  let keychainHydrating = false;

  let deployedResult: CfRoomDeployResult | null = null;
  let webHealth: LegallasWebHealthPayload | null = null;
  let mcpHealth: LegallasMcpHealthPayload | null = null;

  let pqSessionAuthenticated = false;
  let pqMemberLabel = '';
  let passkeyAvailable: boolean | null = null;
  let passkeyVerified = false;
  let totpVerified = false;
  let mfaEnforced = false;

  let inviteRoomId = 'series-seed-deal';
  let inviteRoomKind: RoomKind = 'deal';
  let inviteRole: GuestRole = ROOM_KIND_TO_ROLE.deal;
  let inviteEmail = '';
  let inviteName = '';
  let inviteDaysRaw = '120';
  let invitesList: InvitesListResponse | null = null;
  let lastInviteCreated: InviteCreateResponse | null = null;

  let legalHoldActive = true;
  let teardownConfirmPrefix = '';
  let busy = false;
  let statusKind: 'info' | 'ok' | 'warn' | 'danger' = 'info';
  let statusMessage = ipc
    ? 'Review the non-lawyer notice and connect Cloudflare to begin.'
    : 'Browser preview mode: full LG-3 plan, free-tier checks, and controls active; desktop app required for native OAuth, Keychain, and deploy.';

  const clearSessionState = (): void => {
    pqSessionAuthenticated = false;
    pqMemberLabel = '';
    passkeyVerified = false;
    totpVerified = false;
    mfaEnforced = false;
    invitesList = null;
    lastInviteCreated = null;
  };

  const setStatus = (kind: 'info' | 'ok' | 'warn' | 'danger', message: string): void => {
    statusKind = kind;
    statusMessage = message;
  };

  const getDeployedScripts = (): string[] => {
    if (!deployedResult) return [];
    const scripts = [deployedResult.web.scriptName, deployedResult.mcp.scriptName];
    if (deployedResult.backup?.scriptName) {
      scripts.push(deployedResult.backup.scriptName);
    }
    return scripts;
  };

  const getWebBaseUrl = (): string | null => {
    const raw = deployedResult?.web.workerUrl ?? deployedResult?.web.workersDevUrl ?? null;
    return raw ? raw.replace(/\/+$/, '') : null;
  };

  const getMcpBaseUrl = (): string | null => {
    const raw = deployedResult?.mcp.workerUrl ?? deployedResult?.mcp.workersDevUrl ?? null;
    return raw ? raw.replace(/\/+$/, '') : null;
  };

  const getState = (): LegallasWizardStateSnapshot => ({
    activeStep,
    disclosureAccepted,
    cfTokenState,
    autoRevokeCfToken,
    roomPrefix,
    includeBackupWorker,
    domainMode,
    webCustomHostname,
    mcpCustomHostname,
    rotatePqSecrets,
    configureNativePqSeam,
    selectedOAuthProviders: [...selectedOAuthProviders],
    savedSecretKeys: Array.from(savedSecretKeys).sort(),
    deployedResult,
    webHealth,
    mcpHealth,
    pqSessionAuthenticated,
    passkeyVerified,
    totpVerified,
    mfaEnforced,
    legalHoldActive,
    invitesList,
    lastInviteCreated,
    lastStatusMessage: statusMessage,
  });

  const hydrateKeychainStatus = async (): Promise<void> => {
    if (!ipc || keychainHydrated || keychainHydrating) return;
    keychainHydrating = true;
    try {
      const checks = await Promise.all(
        ALL_OPTIONAL_ROOM_SECRET_KEYS.map(async (key) => {
          try {
            return [key, await ipc.secretHas(key)] as const;
          } catch {
            return [key, false] as const;
          }
        }),
      );
      for (const [key, present] of checks) {
        if (present) savedSecretKeys.add(key);
        else savedSecretKeys.delete(key);
      }
      keychainHydrated = true;
      rerender();
    } finally {
      keychainHydrating = false;
    }
  };

  const probeHealthInternal = async (): Promise<{ ready: boolean; detail: string }> => {
    if (!ipc) {
      return { ready: false, detail: 'Desktop app required to probe deployed /health endpoints.' };
    }
    const webBase = getWebBaseUrl();
    const mcpBase = getMcpBaseUrl();
    if (!webBase || !mcpBase) {
      return {
        ready: false,
        detail: 'Deploy the room first so legallas-web and legallas-mcp URLs are available.',
      };
    }
    try {
      const [webResp, mcpResp] = await Promise.all([
        ipc.fetchPublicHttps(`${webBase}/health`, 16_384),
        ipc.fetchPublicHttps(`${mcpBase}/health`, 16_384),
      ]);
      webHealth = parseWebHealthPayload(parseJsonObject(webResp?.bodyPrefix));
      mcpHealth = parseMcpHealthPayload(parseJsonObject(mcpResp?.bodyPrefix));
      const readiness = evaluateHealthReadiness(webHealth, mcpHealth);
      if (readiness.ready) {
        return { ready: true, detail: 'Both /health probes are green and PQ auth bindings verified.' };
      }
      return { ready: false, detail: `Health issues: ${readiness.issues.join(' ')}` };
    } catch (err) {
      return {
        ready: false,
        detail: `Health probe failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  };

  const runHealthProbes = async (): Promise<void> => {
    if (!ipc) {
      setStatus('warn', 'Desktop app required to probe deployed /health endpoints.');
      rerender();
      return;
    }
    const webBase = getWebBaseUrl();
    const mcpBase = getMcpBaseUrl();
    if (!webBase || !mcpBase) {
      setStatus('warn', 'Deploy the room first so legallas-web and legallas-mcp URLs are available.');
      rerender();
      return;
    }
    busy = true;
    setStatus('info', 'Probing /health on legallas-web and legallas-mcp...');
    rerender();
    try {
      const result = await probeHealthInternal();
      setStatus(result.ready ? 'ok' : 'warn', result.detail);
    } finally {
      busy = false;
      rerender();
    }
  };

  const buildSecretRow = (keyName: string, noteText?: string): HTMLElement => {
    const row = makeEl('div', 'lw-secret-row');
    const meta = makeEl('div', 'lw-secret-meta');
    const code = makeEl('code', 'lw-secret-key', keyName);
    const saved = savedSecretKeys.has(keyName);
    const badge = makePill(saved ? 'Saved in Keychain' : 'Not set', saved ? 'ok' : undefined);
    badge.dataset.secretBadge = keyName;
    meta.append(code, badge);
    if (noteText) {
      meta.appendChild(makeEl('span', 'lw-muted', noteText));
    }

    const controls = makeEl('div', 'lw-secret-controls');
    const input = makeEl('input', 'input input-sm');
    input.type = 'password';
    input.autocomplete = 'off';
    input.placeholder = 'Write-only OS Keychain value';
    input.dataset.secretInput = keyName;
    input.setAttribute('aria-label', `${keyName} secret value`);

    const saveBtn = makeEl('button', 'btn btn-secondary btn-copy', 'Save');
    saveBtn.type = 'button';
    saveBtn.dataset.secretSave = keyName;
    saveBtn.disabled = !ipc || busy;
    saveBtn.addEventListener('click', () => {
      const secretVal = input.value.trim();
      if (!secretVal || !ipc) {
        setStatus('warn', `Enter a value for ${keyName} inside the desktop app first.`);
        rerender();
        return;
      }
      // Immediately clear the password field synchronously before async IPC so WebView JS retains no secret.
      input.value = '';
      busy = true;
      rerender();
      void (async () => {
        try {
          await ipc.secretSet(keyName, secretVal);
          savedSecretKeys.add(keyName);
          setStatus('ok', `Saved ${keyName} write-only in OS Keychain.`);
        } catch (err) {
          setStatus('danger', `Failed saving ${keyName}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    controls.append(input, saveBtn);
    row.append(meta, controls);
    return row;
  };

  const buildStepCloudflare = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '0';

    pane.appendChild(
      makeEl(
        'p',
        'consent-copy',
        'Sign in once with Cloudflare PKCE OAuth (no terminal or API token copy-paste). The temporary token stays in native Rust memory and is revoked automatically after deploy finishes.',
      ),
    );

    const actions = makeEl('div', 'lw-actions');
    const connectBtn = makeEl('button', 'btn btn-primary', 'Connect Cloudflare (1-Login PKCE)');
    connectBtn.type = 'button';
    connectBtn.id = 'lwCfConnectBtn';
    connectBtn.disabled = !ipc || busy;
    connectBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        setStatus('info', 'Waiting for Cloudflare browser PKCE sign-in...');
        rerender();
        try {
          const connected = await ipc.cfConnect();
          if (connected) {
            cfTokenState = 'active';
            const rawAccounts = await ipc.cfAccounts();
            cfAccounts = normalizeCfAccounts(rawAccounts);
            if (!selectedAccountId && cfAccounts[0]) {
              selectedAccountId = cfAccounts[0].id;
            }
            setStatus('ok', `Cloudflare connected (${cfAccounts.length} account(s) available).`);
          } else {
            cfTokenState = 'disconnected';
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

    const revokeBtn = makeEl('button', 'btn btn-secondary', 'Revoke Setup Token');
    revokeBtn.type = 'button';
    revokeBtn.id = 'lwCfRevokeBtn';
    revokeBtn.disabled = !ipc || busy || cfTokenState !== 'active';
    revokeBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        try {
          await ipc.cfDisconnect();
          cfTokenState = 'revoked';
          setStatus('ok', 'Temporary Cloudflare setup OAuth token revoked.');
        } catch (err) {
          setStatus('danger', `Failed revoking Cloudflare token: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    actions.append(connectBtn, revokeBtn);
    pane.appendChild(actions);

    if (cfAccounts.length > 0) {
      const acctField = makeEl('label', 'lw-field');
      acctField.appendChild(makeEl('span', undefined, 'Target Cloudflare Account'));
      const sel = makeEl('select', 'select');
      sel.id = 'lwCfAccountSelect';
      for (const acct of cfAccounts) {
        const opt = makeEl('option', undefined, `${acct.name} (${acct.id})`);
        opt.value = acct.id;
        opt.selected = acct.id === selectedAccountId;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        selectedAccountId = sel.value;
      });
      acctField.appendChild(sel);
      pane.appendChild(acctField);
    }

    const autoLabel = makeEl('label', 'checkbox-label lw-toggle');
    const autoCheck = makeEl('input');
    autoCheck.type = 'checkbox';
    autoCheck.id = 'lwAutoRevokeCheck';
    autoCheck.checked = autoRevokeCfToken;
    autoCheck.addEventListener('change', () => {
      autoRevokeCfToken = autoCheck.checked;
    });
    autoLabel.append(
      autoCheck,
      makeEl('span', undefined, 'Automatically revoke temporary Cloudflare OAuth token at end of successful deploy run'),
    );
    pane.appendChild(autoLabel);

    return pane;
  };

  const buildStepRoomAndSecrets = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '1';

    const grid = makeEl('div', 'lw-grid-2');

    const prefixField = makeEl('label', 'lw-field');
    prefixField.appendChild(makeEl('span', undefined, 'Room Resource Prefix (new-room safe default)'));
    const prefixInput = makeEl('input', 'input');
    prefixInput.type = 'text';
    prefixInput.id = 'lwRoomPrefixInput';
    prefixInput.value = roomPrefix;
    prefixInput.placeholder = 'legallas-room';
    prefixInput.addEventListener('change', () => {
      roomPrefix = prefixInput.value.trim();
      rerender();
    });
    prefixField.appendChild(prefixInput);
    grid.appendChild(prefixField);

    const domainField = makeEl('label', 'lw-field');
    domainField.appendChild(makeEl('span', undefined, 'Endpoint Routing Mode'));
    const domainSelect = makeEl('select', 'select');
    domainSelect.id = 'lwDomainModeSelect';
    for (const [val, label] of [
      ['workers-dev', 'workers.dev (fastest $0 setup)'],
      ['custom-domain', 'Custom Domain (Cloudflare zone)'],
    ] as const) {
      const opt = makeEl('option', undefined, label);
      opt.value = val;
      opt.selected = domainMode === val;
      domainSelect.appendChild(opt);
    }
    domainSelect.addEventListener('change', () => {
      domainMode = domainSelect.value === 'custom-domain' ? 'custom-domain' : 'workers-dev';
      rerender();
    });
    domainField.appendChild(domainSelect);
    grid.appendChild(domainField);

    pane.appendChild(grid);

    if (domainMode === 'custom-domain') {
      const hostGrid = makeEl('div', 'lw-grid-2');
      const webHostField = makeEl('label', 'lw-field');
      webHostField.appendChild(makeEl('span', undefined, 'legallas-web Custom Hostname'));
      const webHostInput = makeEl('input', 'input');
      webHostInput.type = 'text';
      webHostInput.id = 'lwWebHostnameInput';
      webHostInput.value = webCustomHostname;
      webHostInput.placeholder = 'room.yourdomain.com';
      webHostInput.addEventListener('change', () => {
        webCustomHostname = webHostInput.value.trim();
        rerender();
      });
      webHostField.appendChild(webHostInput);

      const mcpHostField = makeEl('label', 'lw-field');
      mcpHostField.appendChild(makeEl('span', undefined, 'legallas-mcp Custom Hostname'));
      const mcpHostInput = makeEl('input', 'input');
      mcpHostInput.type = 'text';
      mcpHostInput.id = 'lwMcpHostnameInput';
      mcpHostInput.value = mcpCustomHostname;
      mcpHostInput.placeholder = 'mcp.yourdomain.com';
      mcpHostInput.addEventListener('change', () => {
        mcpCustomHostname = mcpHostInput.value.trim();
        rerender();
      });
      mcpHostField.appendChild(mcpHostInput);

      hostGrid.append(webHostField, mcpHostField);
      pane.appendChild(hostGrid);
    }

    const toggles = makeEl('div', 'lw-toggle-list');
    const backupLbl = makeEl('label', 'checkbox-label');
    const backupChk = makeEl('input');
    backupChk.type = 'checkbox';
    backupChk.id = 'lwBackupWorkerCheck';
    backupChk.checked = includeBackupWorker;
    backupChk.addEventListener('change', () => {
      includeBackupWorker = backupChk.checked;
      rerender();
    });
    backupLbl.append(backupChk, makeEl('span', undefined, 'Include optional legallas-backup Worker (cron + R2 backup bucket)'));
    toggles.appendChild(backupLbl);

    const seamLbl = makeEl('label', 'checkbox-label');
    const seamChk = makeEl('input');
    seamChk.type = 'checkbox';
    seamChk.id = 'lwNativePqSeamCheck';
    seamChk.checked = configureNativePqSeam;
    seamChk.addEventListener('change', () => {
      configureNativePqSeam = seamChk.checked;
      rerender();
    });
    seamLbl.append(
      seamChk,
      makeEl(
        'span',
        undefined,
        'Wire native PQ Auth desktop session seam (requires Rotate existing PQ secrets and OAuth /authorize + /token issuer)',
      ),
    );
    toggles.appendChild(seamLbl);

    const rotateLbl = makeEl('label', 'checkbox-label');
    const rotateChk = makeEl('input');
    rotateChk.type = 'checkbox';
    rotateChk.id = 'lwRotatePqCheck';
    rotateChk.checked = rotatePqSecrets;
    rotateChk.addEventListener('change', () => {
      rotatePqSecrets = rotateChk.checked;
      rerender();
    });
    rotateLbl.append(rotateChk, makeEl('span', undefined, 'Rotate existing PQ secrets (off by default to protect existing rooms)'));
    toggles.appendChild(rotateLbl);
    pane.appendChild(toggles);

    try {
      const resources = deriveDefaultRoomResources(roomPrefix, includeBackupWorker);
      const table = makeEl('table', 'lw-table');
      const thead = makeEl('thead');
      const hrow = makeEl('tr');
      for (const h of ['Resource', 'Provisioned Name(s)', 'Notes']) {
        hrow.appendChild(makeEl('th', undefined, h));
      }
      thead.appendChild(hrow);
      const tbody = makeEl('tbody');
      const rows: Array<[string, string, string]> = [
        ['Workers', [resources.webScript, resources.mcpScript, resources.backupScript].filter(Boolean).join(', '), 'LG-3 multi-worker room'],
        ['D1 Database', resources.d1Name, `${LEGALLAS_MIGRATION_RANGE.count} migrations (${LEGALLAS_MIGRATION_RANGE.first}..${LEGALLAS_MIGRATION_RANGE.last})`],
        ['KV Namespaces', resources.kvNamespaces.map((k) => `${k.binding} (${k.title})`).join(', '), 'Session & rate-limit state'],
        ['R2 Buckets', resources.r2Buckets.join(', '), 'Docs, law pack, scratch' + (includeBackupWorker ? ', backups' : '')],
      ];
      for (const [k, v, n] of rows) {
        const tr = makeEl('tr');
        tr.append(makeEl('td', undefined, k), makeEl('td', undefined, v), makeEl('td', undefined, n));
        tbody.appendChild(tr);
      }
      table.append(thead, tbody);
      pane.appendChild(table);
    } catch (err) {
      pane.appendChild(makeEl('p', 'lw-error', err instanceof Error ? err.message : String(err)));
    }

    const pqBox = makeEl('div', 'lw-subcard');
    pqBox.appendChild(makeEl('h4', 'lw-subtitle', 'Post-Quantum Secret Seeds (Minted Natively in Rust, Zero JS Exposure)'));
    const pqTable = makeEl('table', 'lw-table');
    const pqHead = makeEl('thead');
    const pqHRow = makeEl('tr');
    for (const h of ['Binding', 'Workers', 'Encoding', 'Purpose']) {
      pqHRow.appendChild(makeEl('th', undefined, h));
    }
    pqHead.appendChild(pqHRow);
    const pqBody = makeEl('tbody');
    for (const spec of PQ_SECRET_SCHEMA) {
      const tr = makeEl('tr');
      tr.append(
        makeEl('td', undefined, spec.name),
        makeEl('td', undefined, spec.workers.join(', ')),
        makeEl('td', undefined, spec.publicOnly ? `${spec.encoding} (public)` : spec.encoding),
        makeEl('td', undefined, spec.description),
      );
      pqBody.appendChild(tr);
    }
    pqTable.append(pqHead, pqBody);
    pqBox.appendChild(pqTable);
    pane.appendChild(pqBox);

    const authBox = makeEl('div', 'lw-subcard');
    authBox.appendChild(makeEl('h4', 'lw-subtitle', 'Sign-In Delivery Secrets (Write-Only OS Keychain)'));
    const authReadiness = validateRoomAuthReadiness(selectedOAuthProviders, savedSecretKeys);
    const authPill = makePill(authReadiness.summary, authReadiness.ready ? 'ok' : 'warn');
    authPill.id = 'lwAuthReadinessBadge';
    authBox.appendChild(authPill);

    authBox.appendChild(
      buildSecretRow(EMAIL_DELIVERY_CONTRACT.secretBinding, 'Required for magic-link emails when no OIDC provider is set'),
    );

    const oidcRow = makeEl('div', 'lw-oidc-checks');
    for (const provider of OAUTH_ENV_CONTRACT.providers) {
      const lbl = makeEl('label', 'checkbox-label');
      const chk = makeEl('input');
      chk.type = 'checkbox';
      chk.dataset.oauthProvider = provider.provider;
      chk.checked = selectedOAuthProviders.includes(provider.provider);
      chk.addEventListener('change', () => {
        if (chk.checked) {
          if (!selectedOAuthProviders.includes(provider.provider)) {
            selectedOAuthProviders = [...selectedOAuthProviders, provider.provider];
          }
        } else {
          selectedOAuthProviders = selectedOAuthProviders.filter((p) => p !== provider.provider);
        }
        rerender();
      });
      lbl.append(chk, makeEl('span', undefined, `${provider.label} (${provider.callbackPath})`));
      oidcRow.appendChild(lbl);
    }
    authBox.appendChild(oidcRow);

    if (selectedOAuthProviders.length > 0) {
      authBox.appendChild(
        buildSecretRow(OAUTH_ENV_CONTRACT.sharedSecret, 'Shared HMAC secret for OIDC state signing'),
      );
      for (const key of selectedOAuthProviders) {
        const spec = OAUTH_ENV_CONTRACT.providers.find((p) => p.provider === key);
        if (!spec) continue;
        for (const secretName of spec.requiredSecrets) {
          authBox.appendChild(buildSecretRow(secretName, `${spec.label} OIDC`));
        }
      }
    }

    pane.appendChild(authBox);
    return pane;
  };

  const buildStepDeployAndHealth = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '2';

    const authReadiness = validateRoomAuthReadiness(selectedOAuthProviders, savedSecretKeys);
    let deployReqJson = '';
    let buildError = '';
    let deployReq: ReturnType<typeof buildLegallasRoomDeployRequest> | null = null;
    try {
      validateRoomPrefix(roomPrefix);
      if (domainMode === 'custom-domain') {
        validateCustomHostname(webCustomHostname);
        validateCustomHostname(mcpCustomHostname);
      }
      deployReq = buildLegallasRoomDeployRequest({
        accountId: selectedAccountId || null,
        roomPrefix,
        includeBackupWorker,
        domainMode,
        webCustomHostname,
        mcpCustomHostname,
        rotatePqSecrets,
        configureNativePqSeam,
        selectedOAuthProviders,
        savedSecretKeys,
      });
      deployReqJson = JSON.stringify(deployReq, null, 2);
    } catch (err) {
      buildError = err instanceof Error ? err.message : String(err);
    }

    const preLabel = makeEl('p', 'consent-copy', 'Secret-free CK-8 deployment plan (covered by isolated SHA-256 Wax Seal approval window):');
    pane.appendChild(preLabel);
    const planPre = makeEl('pre', 'code-snippet', buildError || deployReqJson);
    planPre.id = 'lwDeployPlanPreview';
    pane.appendChild(planPre);

    const actions = makeEl('div', 'lw-actions');
    const deployBtn = makeEl('button', 'btn btn-primary', 'Deploy Data Room (Wax Seal)');
    deployBtn.type = 'button';
    deployBtn.id = 'lwDeployBtn';
    const canDeploy = Boolean(
      ipc &&
        bundlesConfigured &&
        !busy &&
        disclosureAccepted &&
        cfTokenState === 'active' &&
        authReadiness.ready &&
        deployReq &&
        !buildError,
    );
    deployBtn.disabled = !canDeploy;
    deployBtn.title = !bundlesConfigured
      ? 'Load verified LG-3 Worker bundles (legallas_web, legallas_mcp, legallas_backup) into this desktop build first.'
      : !disclosureAccepted
        ? 'Acknowledge the non-lawyer disclosure first.'
        : cfTokenState !== 'active'
          ? 'Connect Cloudflare PKCE OAuth first.'
          : !authReadiness.ready
            ? authReadiness.summary
            : 'Launch multi-worker room deployment with SHA-256 Wax Seal approval.';
    deployBtn.addEventListener('click', () => {
      if (!ipc || !deployReq) return;
      void (async () => {
        busy = true;
        setStatus('info', 'Waiting for isolated Wax Seal SHA-256 approval to deploy room...');
        rerender();
        try {
          const result = await ipc.cfDeployRoom(deployReq);
          deployedResult = result;
          const mcpBase = getMcpBaseUrl();
          if (mcpBase) {
            onMcpUrlReady?.(`${mcpBase}/mcp`);
          }
          const healthOutcome = await probeHealthInternal();
          let revokeNote = '';
          let revokeFailed = false;
          if (autoRevokeCfToken) {
            try {
              await ipc.cfDisconnect();
              cfTokenState = 'revoked';
              revokeNote = ' Temporary Cloudflare token revoked.';
            } catch (revokeErr) {
              revokeFailed = true;
              revokeNote = ` Warning: temporary Cloudflare token revocation failed (${revokeErr instanceof Error ? revokeErr.message : String(revokeErr)}); click Revoke Setup Token.`;
            }
          }
          const deployedMsg = `Deployed ${result.web.scriptName} + ${result.mcp.scriptName}${result.backup ? ` + ${result.backup.scriptName}` : ''}.`;
          if (healthOutcome.ready && !revokeFailed) {
            setStatus('ok', `${deployedMsg} ${healthOutcome.detail}${revokeNote}`);
          } else {
            setStatus('warn', `${deployedMsg} ${healthOutcome.detail}${revokeNote}`);
          }
        } catch (err) {
          setStatus('danger', `Deploy failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const probeBtn = makeEl('button', 'btn btn-secondary', 'Probe /health (Web & MCP)');
    probeBtn.type = 'button';
    probeBtn.id = 'lwProbeHealthBtn';
    probeBtn.disabled = !ipc || busy || !deployedResult;
    probeBtn.addEventListener('click', () => {
      void runHealthProbes();
    });

    actions.append(deployBtn, probeBtn);
    pane.appendChild(actions);

    const gates: string[] = [];
    if (!bundlesConfigured) {
      gates.push('Verified LG-3 Worker bundles (legallas_web, legallas_mcp, legallas_backup) are not loaded in this build (set COLYMPUS_LEGALLAS_BUNDLE_DIR).');
    }
    if (!disclosureAccepted) gates.push('Tick the non-lawyer acknowledgement above.');
    if (cfTokenState !== 'active') gates.push('Connect Cloudflare in Step 1.');
    if (!authReadiness.ready) gates.push('Save RESEND_API_KEY or complete one OIDC provider in Step 2.');
    if (buildError) gates.push(buildError);
    if (gates.length > 0) {
      pane.appendChild(makeEl('p', 'lw-muted', `Deploy gate: ${gates.join(' ')}`));
    }

    const readiness = evaluateHealthReadiness(webHealth, mcpHealth);
    const healthGrid = makeEl('div', 'lw-grid-2');

    const webCard = makeEl('div', 'lw-subcard');
    webCard.append(
      makeEl('strong', undefined, 'legallas-web /health'),
      makePill(
        webHealth ? (readiness.webPqReady ? 'PQ Ready' : 'Incomplete') : 'Not probed',
        webHealth ? (readiness.webPqReady ? 'ok' : 'warn') : undefined,
      ),
      makeEl(
        'p',
        'lw-muted',
        webHealth
          ? `URL: ${getWebBaseUrl() ?? 'n/a'} | Magic Link: ${webHealth.auth.magic_link_ready ? 'yes' : 'no'} | OIDC: ${webHealth.auth.oauth_providers.join(', ') || 'none'} | MFA: ${webHealth.auth.mfa_required ? 'enforced' : 'off'}`
          : 'Waiting for deploy and probe.',
      ),
    );

    const mcpCard = makeEl('div', 'lw-subcard');
    mcpCard.append(
      makeEl('strong', undefined, 'legallas-mcp /health'),
      makePill(
        mcpHealth ? (readiness.mcpPqReady ? 'JWKS Ready' : 'Incomplete') : 'Not probed',
        mcpHealth ? (readiness.mcpPqReady ? 'ok' : 'warn') : undefined,
      ),
      makeEl(
        'p',
        'lw-muted',
        mcpHealth
          ? `URL: ${getMcpBaseUrl() ?? 'n/a'} | Mode: ${mcpHealth.auth.mode} | Verify Keys: ${mcpHealth.auth.verify_keys_ready ? 'valid' : 'missing'}`
          : 'Waiting for deploy and probe.',
      ),
    );

    healthGrid.append(webCard, mcpCard);
    pane.appendChild(healthGrid);

    return pane;
  };

  const buildStepPqAuthAndMfa = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '3';

    pane.appendChild(
      makeEl(
        'p',
        'consent-copy',
        'Sign in with native PQ Auth, then verify at least one strong factor (Hardware Passkey or ML-KEM-768 TOTP) before MFA enforcement unlocks.',
      ),
    );

    const sessionRow = makeEl('div', 'lw-actions');
    const loginBtn = makeEl('button', 'btn btn-primary', 'Sign In to Room (PQ Auth)');
    loginBtn.type = 'button';
    loginBtn.id = 'lwPqLoginBtn';
    loginBtn.disabled = !ipc || busy;
    loginBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        try {
          const snap = await ipc.pqAuthStartLogin();
          pqSessionAuthenticated = Boolean(snap.authenticated);
          pqMemberLabel = snap.display_name ?? snap.member_id ?? '';
          passkeyAvailable = await ipc.pqPasskeyAvailable().catch(() => false);
          setStatus(
            pqSessionAuthenticated ? 'ok' : 'warn',
            pqSessionAuthenticated
              ? `PQ Auth session active${pqMemberLabel ? ` (${pqMemberLabel})` : ''}.`
              : 'PQ Auth sign-in did not establish a session.',
          );
        } catch (err) {
          setStatus('danger', `PQ Auth sign-in failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const statusBtn = makeEl('button', 'btn btn-secondary', 'Check Session');
    statusBtn.type = 'button';
    statusBtn.id = 'lwPqStatusBtn';
    statusBtn.disabled = !ipc || busy;
    statusBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        try {
          const snap = await ipc.pqAuthSessionStatus();
          pqSessionAuthenticated = Boolean(snap.authenticated);
          pqMemberLabel = snap.display_name ?? snap.member_id ?? '';
          if (!pqSessionAuthenticated) {
            clearSessionState();
          }
          setStatus(
            pqSessionAuthenticated ? 'ok' : 'info',
            pqSessionAuthenticated ? 'Room PQ session is active.' : 'No active room PQ session.',
          );
        } catch (err) {
          setStatus('danger', `Session check failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const logoutBtn = makeEl('button', 'btn btn-secondary', 'Sign Out');
    logoutBtn.type = 'button';
    logoutBtn.id = 'lwPqLogoutBtn';
    logoutBtn.disabled = !ipc || busy || !pqSessionAuthenticated;
    logoutBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        try {
          await ipc.pqAuthLogout();
          clearSessionState();
          setStatus('ok', 'Signed out of room PQ Auth session.');
        } catch (err) {
          setStatus('danger', `Sign out failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    sessionRow.append(loginBtn, statusBtn, logoutBtn);
    pane.appendChild(sessionRow);

    const factorGrid = makeEl('div', 'lw-grid-2');

    const passkeyCard = makeEl('div', 'lw-subcard');
    passkeyCard.append(
      makeEl('strong', undefined, 'Hardware Passkey (WebAuthn)'),
      makePill(passkeyVerified ? 'Verified' : 'Not enrolled', passkeyVerified ? 'ok' : undefined),
    );
    const passkeyBtn = makeEl('button', 'btn btn-secondary', 'Enroll Hardware Passkey');
    passkeyBtn.type = 'button';
    passkeyBtn.id = 'lwPasskeyEnrollBtn';
    passkeyBtn.disabled = !ipc || busy || !pqSessionAuthenticated || !getWebBaseUrl();
    passkeyBtn.addEventListener('click', () => {
      const webBase = getWebBaseUrl();
      if (!ipc || !webBase) return;
      void (async () => {
        busy = true;
        try {
          const avail = await ipc.pqPasskeyAvailable();
          passkeyAvailable = avail;
          if (!avail) {
            setStatus('warn', 'No native Passkey authenticator reported on this device. Enroll ML-KEM-768 TOTP instead.');
            return;
          }
          const optResp = await ipc.pqAuthFetchAuthenticated({
            url: `${webBase}/api/auth/passkey/register/options`,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
          });
          if (optResp.status < 200 || optResp.status >= 300) {
            throw new Error(`Passkey options failed with HTTP ${optResp.status}`);
          }
          const options = JSON.parse(optResp.body) as PasskeyCreationOptions;
          const credential = await ipc.pqPasskeyRegister(options);
          const verifyResp = await ipc.pqAuthFetchAuthenticated({
            url: `${webBase}/api/auth/passkey/register/verify`,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(credential),
          });
          if (verifyResp.status < 200 || verifyResp.status >= 300) {
            throw new Error(`Passkey verification failed with HTTP ${verifyResp.status}`);
          }
          passkeyVerified = true;
          setStatus('ok', 'Hardware Passkey enrolled and verified with legallas-web.');
        } catch (err) {
          setStatus('danger', `Passkey enrollment failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    passkeyCard.append(
      makeEl(
        'p',
        'lw-muted',
        passkeyAvailable === false
          ? 'Platform authenticator unavailable on this host.'
          : 'Registers a FIDO2/WebAuthn resident key with your deployed room.',
      ),
      passkeyBtn,
    );

    const totpCard = makeEl('div', 'lw-subcard');
    totpCard.append(
      makeEl('strong', undefined, 'ML-KEM-768 TOTP Authenticator'),
      makePill(totpVerified ? 'Verified' : 'Not verified', totpVerified ? 'ok' : undefined),
    );
    const totpBtn = makeEl('button', 'btn btn-secondary', 'Verify ML-KEM-768 TOTP Status');
    totpBtn.type = 'button';
    totpBtn.id = 'lwTotpVerifyBtn';
    totpBtn.disabled = !ipc || busy || !pqSessionAuthenticated || !getWebBaseUrl();
    totpBtn.addEventListener('click', () => {
      const webBase = getWebBaseUrl();
      if (!ipc || !webBase) return;
      void (async () => {
        busy = true;
        try {
          const resp = await ipc.pqAuthFetchAuthenticated({
            url: `${webBase}/api/auth/status`,
            method: 'GET',
          });
          if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`Auth status probe returned HTTP ${resp.status}`);
          }
          const doc = parseJsonObject(resp.body);
          const hasTotp = Boolean(doc?.totp_enrolled);
          const hasPasskey = Number(doc?.passkey_count ?? 0) > 0;
          totpVerified = hasTotp;
          passkeyVerified = hasPasskey;
          if (hasTotp && hasPasskey) {
            setStatus('ok', 'Verified both Hardware Passkey and ML-KEM-768 TOTP on room.');
          } else if (hasTotp) {
            setStatus('ok', 'Verified ML-KEM-768 TOTP enrollment on room.');
          } else if (hasPasskey) {
            setStatus('ok', 'Verified Hardware Passkey on room (TOTP optional fallback not enrolled).');
          } else {
            mfaEnforced = false;
            setStatus('info', 'No strong factor enrolled yet. Register a Passkey here or complete TOTP at /security/, then re-verify.');
          }
        } catch (err) {
          setStatus('danger', `TOTP check failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    totpCard.append(
      makeEl('p', 'lw-muted', 'Secrets are sealed at rest with PQ_KEM_PRIVATE_SEED_V1 on legallas-web.'),
      totpBtn,
    );

    factorGrid.append(passkeyCard, totpCard);
    pane.appendChild(factorGrid);

    const mfaGate = canEnableMfaEnforcement({ passkeyVerified, totpVerified });
    const enforceBox = makeEl('div', 'lw-subcard');
    const enforceBtn = makeEl(
      'button',
      'btn btn-primary',
      mfaEnforced ? 'REQUIRE_MFA=1 Marked Ready' : 'Mark REQUIRE_MFA=1 Ready (manual Worker var)',
    );
    enforceBtn.type = 'button';
    enforceBtn.id = 'lwEnforceMfaBtn';
    enforceBtn.disabled = !mfaGate.allowed || mfaEnforced || busy;
    enforceBtn.addEventListener('click', () => {
      if (!mfaGate.allowed) return;
      mfaEnforced = true;
      setStatus(
        'ok',
        'Strong-factor gate passed. Set REQUIRE_MFA=1 on legallas-web and legallas-mcp Worker vars to enforce.',
      );
      rerender();
    });
    enforceBox.append(
      makeEl('strong', undefined, 'Strong-Factor Enforcement Gate'),
      makeEl('p', 'lw-muted', mfaGate.reason),
      enforceBtn,
    );
    pane.appendChild(enforceBox);

    return pane;
  };

  const buildStepShareInvites = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '4';

    const topActions = makeEl('div', 'lw-actions');
    const refreshBtn = makeEl('button', 'btn btn-secondary', 'Refresh Rooms & Invites');
    refreshBtn.type = 'button';
    refreshBtn.id = 'lwInvitesRefreshBtn';
    refreshBtn.disabled = !ipc || busy || !pqSessionAuthenticated || !getWebBaseUrl();
    refreshBtn.addEventListener('click', () => {
      const webBase = getWebBaseUrl();
      if (!ipc || !webBase) return;
      void (async () => {
        busy = true;
        try {
          const resp = await ipc.pqAuthFetchAuthenticated({
            url: `${webBase}/api/invites`,
            method: 'GET',
          });
          if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`GET /api/invites returned HTTP ${resp.status}`);
          }
          const parsed = parseInvitesListResponse(parseJsonObject(resp.body));
          if (!parsed) {
            throw new Error('Unexpected /api/invites response schema.');
          }
          invitesList = parsed;
          setStatus('ok', `Loaded ${parsed.members.length} member(s) and ${parsed.rooms.length} room(s).`);
        } catch (err) {
          setStatus('danger', `Invite refresh failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });
    topActions.appendChild(refreshBtn);
    pane.appendChild(topActions);

    const form = makeEl('form', 'lw-subcard lw-invite-form');
    form.appendChild(makeEl('h4', 'lw-subtitle', 'Create Role-Scoped Guest Invite (deal -> investor, matter -> counsel)'));

    const row1 = makeEl('div', 'lw-grid-2');
    const roomIdField = makeEl('label', 'lw-field');
    roomIdField.appendChild(makeEl('span', undefined, 'Room ID'));
    const roomIdInput = makeEl('input', 'input');
    roomIdInput.type = 'text';
    roomIdInput.id = 'lwInviteRoomIdInput';
    roomIdInput.value = inviteRoomId;
    roomIdInput.addEventListener('input', () => {
      inviteRoomId = roomIdInput.value;
    });
    roomIdField.appendChild(roomIdInput);

    const kindField = makeEl('label', 'lw-field');
    kindField.appendChild(makeEl('span', undefined, 'Room Kind (auto-locks role)'));
    const kindSel = makeEl('select', 'select');
    kindSel.id = 'lwInviteKindSelect';
    for (const [k, label] of [
      ['deal', 'deal -> investor'],
      ['matter', 'matter -> counsel'],
    ] as const) {
      const opt = makeEl('option', undefined, label);
      opt.value = k;
      opt.selected = inviteRoomKind === k;
      kindSel.appendChild(opt);
    }
    kindSel.addEventListener('change', () => {
      inviteRoomKind = kindSel.value === 'matter' ? 'matter' : 'deal';
      inviteRole = ROOM_KIND_TO_ROLE[inviteRoomKind];
      rerender();
    });
    kindField.appendChild(kindSel);
    row1.append(roomIdField, kindField);

    const row2 = makeEl('div', 'lw-grid-2');
    const emailField = makeEl('label', 'lw-field');
    emailField.appendChild(makeEl('span', undefined, 'Guest Email'));
    const emailInput = makeEl('input', 'input');
    emailInput.type = 'email';
    emailInput.id = 'lwInviteEmailInput';
    emailInput.value = inviteEmail;
    emailInput.placeholder = 'guest@example.org';
    emailInput.addEventListener('input', () => {
      inviteEmail = emailInput.value;
    });
    emailField.appendChild(emailInput);

    const nameField = makeEl('label', 'lw-field');
    nameField.appendChild(makeEl('span', undefined, 'Optional Display Name'));
    const nameInput = makeEl('input', 'input');
    nameInput.type = 'text';
    nameInput.id = 'lwInviteNameInput';
    nameInput.value = inviteName;
    nameInput.addEventListener('input', () => {
      inviteName = nameInput.value;
    });
    nameField.appendChild(nameInput);
    row2.append(emailField, nameField);

    const row3 = makeEl('div', 'lw-grid-2');
    const rolePillWrap = makeEl('div', 'lw-field');
    rolePillWrap.append(
      makeEl('span', undefined, 'Locked Guest Role'),
      makePill(inviteRole, 'info'),
    );
    const daysField = makeEl('label', 'lw-field');
    daysField.appendChild(makeEl('span', undefined, 'Access Duration (1 to 730 days)'));
    const daysInput = makeEl('input', 'input');
    daysInput.type = 'number';
    daysInput.min = '1';
    daysInput.max = '730';
    daysInput.id = 'lwInviteDaysInput';
    daysInput.value = inviteDaysRaw;
    daysInput.addEventListener('input', () => {
      inviteDaysRaw = daysInput.value;
    });
    daysField.appendChild(daysInput);
    row3.append(rolePillWrap, daysField);

    const submitBtn = makeEl('button', 'btn btn-primary', 'Create Role-Scoped Invite');
    submitBtn.type = 'submit';
    submitBtn.id = 'lwInviteSubmitBtn';
    submitBtn.disabled = !ipc || busy || !pqSessionAuthenticated || !getWebBaseUrl();

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const webBase = getWebBaseUrl();
      if (!ipc || !webBase) return;
      let payload: ReturnType<typeof validateInviteInput>;
      try {
        const cleanDays = inviteDaysRaw.trim();
        const parsedDays = cleanDays && /^\d+$/.test(cleanDays) ? Number(cleanDays) : Number.NaN;
        payload = validateInviteInput({
          roomId: inviteRoomId,
          roomKind: inviteRoomKind,
          role: inviteRole,
          email: inviteEmail,
          name: inviteName || undefined,
          days: parsedDays,
        });
      } catch (err) {
        setStatus('warn', err instanceof Error ? err.message : String(err));
        rerender();
        return;
      }
      void (async () => {
        busy = true;
        try {
          const resp = await ipc.pqAuthFetchAuthenticated({
            url: `${webBase}/api/invites`,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`POST /api/invites returned HTTP ${resp.status}`);
          }
          const created = parseInviteCreateResponse(parseJsonObject(resp.body));
          if (!created) {
            throw new Error('Unexpected invite creation response schema.');
          }
          lastInviteCreated = created;
          inviteEmail = '';
          inviteName = '';
          setStatus('ok', `Created ${created.role} invite for room ${created.roomId}.`);
        } catch (err) {
          setStatus('danger', `Invite creation failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    form.append(row1, row2, row3, submitBtn);
    pane.appendChild(form);

    if (lastInviteCreated) {
      const shareCard = makeEl('div', 'lw-subcard');
      shareCard.append(
        makeEl('strong', undefined, `Invite Ready: ${lastInviteCreated.roomId} (${lastInviteCreated.role})`),
        makeEl('pre', 'code-snippet', formatInviteShareClipboard(lastInviteCreated)),
      );
      const copyRow = makeEl('div', 'lw-actions');
      const copyLinkBtn = makeEl('button', 'btn btn-secondary btn-copy', 'Copy Share Link');
      copyLinkBtn.type = 'button';
      copyLinkBtn.addEventListener('click', () => {
        copyText(lastInviteCreated!.share.roomUrl, copyLinkBtn, 'Copy Share Link');
      });
      const copyMsgBtn = makeEl('button', 'btn btn-secondary btn-copy', 'Copy Invite Message');
      copyMsgBtn.type = 'button';
      copyMsgBtn.addEventListener('click', () => {
        copyText(formatInviteShareClipboard(lastInviteCreated!), copyMsgBtn, 'Copy Invite Message');
      });
      copyRow.append(copyLinkBtn, copyMsgBtn);
      shareCard.appendChild(copyRow);
      pane.appendChild(shareCard);
    }

    if (invitesList && invitesList.rooms.length > 0) {
      const listCard = makeEl('div', 'lw-subcard');
      listCard.appendChild(makeEl('h4', 'lw-subtitle', 'Active Room Invites'));
      for (const room of invitesList.rooms) {
        const roomHead = makeEl('div', 'lw-invite-room-head');
        roomHead.append(
          makeEl('strong', undefined, `${room.name} (${room.id})`),
          makePill(`${room.kind} -> ${ROOM_KIND_TO_ROLE[room.kind]}`, 'info'),
        );
        listCard.appendChild(roomHead);
        for (const inv of room.invites) {
          const row = makeEl('div', 'lw-invite-row');
          row.appendChild(
            makeEl(
              'span',
              undefined,
              `${inv.email} (${inv.role})${inv.expiresAt ? ` · expires ${inv.expiresAt}` : ''}`,
            ),
          );
          const revokeBtn = makeEl('button', 'btn btn-warn btn-copy', 'Revoke');
          revokeBtn.type = 'button';
          revokeBtn.disabled = !ipc || busy || !getWebBaseUrl();
          revokeBtn.addEventListener('click', () => {
            const webBase = getWebBaseUrl();
            if (!ipc || !webBase) return;
            void (async () => {
              busy = true;
              try {
                const resp = await ipc.pqAuthFetchAuthenticated({
                  url: `${webBase}/api/invites/revoke`,
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ roomId: room.id, email: inv.email }),
                });
                if (resp.status < 200 || resp.status >= 300) {
                  throw new Error(`POST /api/invites/revoke returned HTTP ${resp.status}`);
                }
                if (invitesList) {
                  invitesList = {
                    ...invitesList,
                    rooms: invitesList.rooms.map((entry) =>
                      entry.id === room.id
                        ? {
                            ...entry,
                            invites: entry.invites.filter(
                              (item) => item.email.toLowerCase() !== inv.email.toLowerCase(),
                            ),
                          }
                        : entry,
                    ),
                  };
                }
                setStatus('ok', `Revoked ${inv.email} from ${room.id}.`);
              } catch (err) {
                setStatus('danger', `Revoke failed: ${err instanceof Error ? err.message : String(err)}`);
              } finally {
                busy = false;
                rerender();
              }
            })();
          });
          row.appendChild(revokeBtn);
          listCard.appendChild(row);
        }
      }
      pane.appendChild(listCard);
    }

    return pane;
  };

  const buildStepTeardown = (): HTMLElement => {
    const pane = makeEl('div', 'lw-step-pane');
    pane.dataset.stepPane = '5';

    const scripts = getDeployedScripts();
    const safety = evaluateTeardownSafety({
      legalHoldActive,
      deployedScripts: scripts,
      confirmedRoomPrefix: teardownConfirmPrefix,
      expectedRoomPrefix: roomPrefix,
    });

    const holdBox = makeEl('div', legalHoldActive ? 'lw-alert lw-alert-danger' : 'lw-subcard');
    const holdLbl = makeEl('label', 'checkbox-label');
    const holdChk = makeEl('input');
    holdChk.type = 'checkbox';
    holdChk.id = 'lwLegalHoldCheck';
    holdChk.checked = legalHoldActive;
    holdChk.addEventListener('change', () => {
      legalHoldActive = holdChk.checked;
      rerender();
    });
    holdLbl.append(
      holdChk,
      makeEl('span', undefined, 'Legal Hold Active (blocks all Worker teardown and rollback unconditionally)'),
    );
    holdBox.append(holdLbl, makeEl('p', 'lw-muted', safety.reason));
    pane.appendChild(holdBox);

    const confirmField = makeEl('label', 'lw-field');
    confirmField.appendChild(makeEl('span', undefined, `Confirm room prefix ("${roomPrefix}") to remove Workers`));
    const confirmInput = makeEl('input', 'input');
    confirmInput.type = 'text';
    confirmInput.id = 'lwTeardownConfirmInput';
    confirmInput.value = teardownConfirmPrefix;
    confirmInput.placeholder = roomPrefix;
    confirmInput.addEventListener('input', () => {
      teardownConfirmPrefix = confirmInput.value;
      const next = evaluateTeardownSafety({
        legalHoldActive,
        deployedScripts: scripts,
        confirmedRoomPrefix: teardownConfirmPrefix,
        expectedRoomPrefix: roomPrefix,
      });
      removeBtn.disabled = !ipc || busy || !next.allowed || cfTokenState !== 'active';
    });
    confirmField.appendChild(confirmInput);
    pane.appendChild(confirmField);

    const actions = makeEl('div', 'lw-actions');
    const removeBtn = makeEl('button', 'btn btn-warn', 'Remove Workers (Wax Seal)');
    removeBtn.type = 'button';
    removeBtn.id = 'lwRemoveWorkersBtn';
    removeBtn.disabled = !ipc || busy || !safety.allowed || cfTokenState !== 'active';
    removeBtn.addEventListener('click', () => {
      if (!ipc || !deployedResult || !safety.allowed) return;
      void (async () => {
        busy = true;
        try {
          for (const scriptName of scripts) {
            await ipc.cfRemove({ accountId: deployedResult.accountId, scriptName });
          }
          deployedResult = null;
          webHealth = null;
          mcpHealth = null;
          teardownConfirmPrefix = '';
          setStatus('ok', 'Workers removed via Wax Seal. D1 databases, R2 buckets, and audit logs remain preserved.');
        } catch (err) {
          setStatus('danger', `Teardown failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    const revokeBtn = makeEl('button', 'btn btn-secondary', 'Revoke Cloudflare Setup Token');
    revokeBtn.type = 'button';
    revokeBtn.disabled = !ipc || busy || cfTokenState !== 'active';
    revokeBtn.addEventListener('click', () => {
      if (!ipc) return;
      void (async () => {
        busy = true;
        try {
          await ipc.cfDisconnect();
          cfTokenState = 'revoked';
          setStatus('ok', 'Temporary Cloudflare setup OAuth token revoked.');
        } catch (err) {
          setStatus('danger', `Revoke failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          busy = false;
          rerender();
        }
      })();
    });

    actions.append(removeBtn, revokeBtn);
    pane.appendChild(actions);

    return pane;
  };

  const rerender = (): void => {
    if (!container || typeof document === 'undefined') return;
    if (!activeCharacter || activeCharacter.slug !== 'legallas') {
      container.hidden = true;
      container.replaceChildren();
      return;
    }

    container.hidden = false;
    container.replaceChildren();

    const head = makeEl('div', 'panel-head');
    const heading = makeEl('h2', undefined, 'Legallas Data Room Setup Wizard');
    heading.id = 'legallasWizardHeading';

    const pills = makeEl('div', 'lw-pills');
    const cfLabel =
      cfTokenState === 'active'
        ? 'CF Token: Active'
        : cfTokenState === 'revoked'
          ? 'CF Token: Revoked'
          : 'CF Token: Disconnected';
    pills.append(
      makePill('LG-3 Contract', 'info'),
      makePill('$0 Free Tier', 'ok'),
      makePill(cfLabel, cfTokenState === 'active' ? 'info' : cfTokenState === 'revoked' ? 'ok' : undefined),
    );
    const readiness = evaluateHealthReadiness(webHealth, mcpHealth);
    if (readiness.ready) {
      pills.appendChild(makePill('/health: Green', 'ok'));
    }
    const mfaReady = canEnableMfaEnforcement({ passkeyVerified, totpVerified }).allowed;
    if (mfaReady) {
      pills.appendChild(makePill('Strong Factor Verified', 'ok'));
    }
    head.append(heading, pills);
    container.appendChild(head);

    // Verbatim non-lawyer disclosure from @colorado-startups/startup-legal-templates/notices.
    const disclosure = makeEl('div', 'consent-box lw-disclosure');
    disclosure.append(
      makeEl('p', 'consent-copy', legalCtx.shortLine),
      makeEl('p', 'lw-muted', legalCtx.whoCanSeeWhat),
    );
    const ackLabel = makeEl('label', 'checkbox-label');
    const ackCheck = makeEl('input');
    ackCheck.type = 'checkbox';
    ackCheck.id = 'lwDisclosureAckCheck';
    ackCheck.checked = disclosureAccepted;
    ackCheck.addEventListener('change', () => {
      disclosureAccepted = ackCheck.checked;
      rerender();
    });
    ackLabel.append(ackCheck, makeEl('span', undefined, legalCtx.acknowledgementTick));
    disclosure.appendChild(ackLabel);
    container.appendChild(disclosure);

    // Free-tier guardrails + starter vault metadata strip.
    const freeTier = evaluateLegallasFreeTierPlan({ includeBackupWorker });
    const summaryGrid = makeEl('div', 'lw-grid-2');

    const freeCard = makeEl('div', 'lw-subcard');
    freeCard.append(
      makeEl('strong', undefined, '$0 Cloudflare & Resend Free Tier Guardrails'),
      makePill(freeTier.withinFreeTier ? 'Within Free Tier' : 'Cap Warning', freeTier.withinFreeTier ? 'ok' : 'warn'),
    );
    const freeList = makeEl('ul', 'lw-list');
    for (const line of freeTier.highlights) {
      freeList.appendChild(makeEl('li', undefined, line));
    }
    freeCard.appendChild(freeList);

    const vaultCard = makeEl('div', 'lw-subcard');
    vaultCard.append(
      makeEl(
        'strong',
        undefined,
        `Starter Data Room (${legalCtx.starterFolders.length} Folders · ${legalCtx.checklistItemCount} Checklist Items)`,
      ),
      makeEl(
        'p',
        'lw-muted',
        `Folders: ${legalCtx.starterFolders.map((f) => `${f.number}. ${f.title}`).join(' · ')}`,
      ),
      makeEl(
        'p',
        'lw-muted',
        `Third-party form licenses pinned (not relicensed under CC0): ${legalCtx.thirdPartyForms.map((f) => `${f.id} (${f.spdxOrLicense})`).join(', ')}.`,
      ),
    );
    summaryGrid.append(freeCard, vaultCard);
    container.appendChild(summaryGrid);

    // 6-step interactive rail.
    const rail = makeEl('div', 'terrace-stepper lw-stepper');
    for (const step of WIZARD_STEPS) {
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
    container.appendChild(rail);

    const statusBar = makeEl('p', 'lw-status', statusMessage);
    statusBar.id = 'lwStatusBar';
    statusBar.dataset.kind = statusKind;
    statusBar.setAttribute('role', 'status');
    statusBar.setAttribute('aria-live', 'polite');
    container.appendChild(statusBar);

    const stepMeta = WIZARD_STEPS[activeStep] ?? WIZARD_STEPS[0];
    const body = makeEl('div', 'terrace-card');
    body.appendChild(makeEl('h3', 'terrace-subtitle', stepMeta.title));
    if (activeStep === 0) body.appendChild(buildStepCloudflare());
    else if (activeStep === 1) body.appendChild(buildStepRoomAndSecrets());
    else if (activeStep === 2) body.appendChild(buildStepDeployAndHealth());
    else if (activeStep === 3) body.appendChild(buildStepPqAuthAndMfa());
    else if (activeStep === 4) body.appendChild(buildStepShareInvites());
    else body.appendChild(buildStepTeardown());
    container.appendChild(body);
    onStateChange?.(getState());
  };

  return {
    render(character: UiCharacter): void {
      activeCharacter = character;
      rerender();
      if (character.slug === 'legallas') {
        void hydrateKeychainStatus();
      }
    },
    getState,
  };
}
