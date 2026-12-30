import {
  buildTierSetupGuidance,
  isStrictLoopbackMcpUrl,
} from '@colorado-startups/character-kit/app';
import {
  AI_CLIENTS,
  confirmClientEndpoint,
  evaluateClientConfirmation,
  hasConfirmedClientForEndpoint,
  invalidateStaleConfirmationsForSlug,
  isBlockedPrcHost,
  isManualHandoffClient,
  renderClientRecipe,
  type AiClientConfirmationState,
  type RenderedClientRecipe,
} from './ai-client-wiring.ts';
import {
  formatProbeSummary,
  probeHeroEndpoint,
  validateProbeEndpointUrl,
  type EndpointProbeResult,
  type PublicHttpsFetcher,
} from './probe.ts';
import { buildBrowserTeammatePack } from './teammate-pack.ts';
import type { UiCharacter } from './types.ts';

export const DEFAULT_LOCAL_LOOPBACK_PORT = 8787;

export interface LocalTier0Recipes {
  readonly localUrl: string;
  readonly loopbackCommand: string;
  readonly stdioCommand: string;
  readonly hermesCliStdio: string;
  readonly hermesCliLoopback: string;
  readonly hermesYamlStdio: string;
  readonly hermesYamlLoopback: string;
  readonly desktopHosts: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly snippet: string;
  }>;
}

export function validateLocalLoopbackUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  if (!isStrictLoopbackMcpUrl(clean)) {
    throw new TypeError(
      'Tier 0 local MCP URL must use http://127.0.0.1:<port>/... (no LAN, localhost, 0.0.0.0, or credentials).',
    );
  }
  return new URL(clean).toString();
}

export function buildLocalTier0Recipes(
  character: UiCharacter,
  rawLocalUrl?: string,
): LocalTier0Recipes {
  const localUrl = validateLocalLoopbackUrl(
    rawLocalUrl ?? `http://127.0.0.1:${DEFAULT_LOCAL_LOOPBACK_PORT}/mcp`,
  );
  const slug = character.slug;
  const loopbackCommand = `colympus-connect --serve-local --character ${slug} --port ${DEFAULT_LOCAL_LOOPBACK_PORT}`;
  const stdioCommand = `colympus-connect --serve-local --character ${slug} --stdio`;
  const hermesCliStdio = `colympus-connect --character ${slug} --local-stdio --client hermes`;
  const hermesCliLoopback = `colympus-connect --character ${slug} --local-url ${localUrl} --client hermes`;
  const hermesYamlStdio = [
    'mcp_servers:',
    `  ${slug}:`,
    '    command: "colympus-connect"',
    '    args:',
    '      - "--serve-local"',
    '      - "--character"',
    `      - "${slug}"`,
    '      - "--stdio"',
  ].join('\n');
  const hermesYamlLoopback = [
    'mcp_servers:',
    `  ${slug}:`,
    `    url: "${localUrl}"`,
  ].join('\n');

  const stdioEntry = {
    command: 'colympus-connect',
    args: ['--serve-local', '--character', slug, '--stdio'],
  };
  const desktopHosts = [
    {
      id: 'hermes',
      name: 'Hermes Agent',
      snippet: hermesYamlStdio,
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      snippet: JSON.stringify({ mcpServers: { [slug]: { serverUrl: localUrl } } }, null, 2),
    },
    {
      id: 'claude',
      name: 'Claude Desktop',
      snippet: JSON.stringify({ mcpServers: { [slug]: stdioEntry } }, null, 2),
    },
    {
      id: 'cursor',
      name: 'Cursor',
      snippet: JSON.stringify({ mcpServers: { [slug]: stdioEntry } }, null, 2),
    },
  ];

  return {
    localUrl,
    loopbackCommand,
    stdioCommand,
    hermesCliStdio,
    hermesCliLoopback,
    hermesYamlStdio,
    hermesYamlLoopback,
    desktopHosts,
  };
}

export interface HermesWireResult {
  changed: boolean;
  filePath: string;
  backupPath?: string | null;
}

export interface AiClientWireResult {
  mode: 'auto_file' | 'manual_handoff';
  clientId: string;
  changed: boolean;
  endpointChanged?: boolean;
  filePath?: string;
  backupPath?: string | null;
}

export interface WizardNativeActions {
  saveDownload?: ((name: string, bytes: Uint8Array) => Promise<string>) | null;
  wireHermes?: ((slug: string, mcpUrl: string) => Promise<HermesWireResult>) | null;
  wireAiClient?: ((
    clientId: string,
    slug: string,
    mcpUrl: string,
    confirmEndpointChange: boolean,
  ) => Promise<AiClientWireResult>) | null;
  fetchPublicHttps?: PublicHttpsFetcher | null;
  onProbeResult?: ((slug: string, result: EndpointProbeResult | null) => void) | null;
  onConfirmationsChange?: ((
    confirmations: AiClientConfirmationState,
    slug: string,
    hasConfirmedCurrentEndpoint: boolean,
  ) => void) | null;
}

const configuredUrlsBySlug = new Map<string, string>();
const probeResultsBySlug = new Map<string, EndpointProbeResult>();
const probeSeqBySlug = new Map<string, number>();
const probeInFlightBySlug = new Set<string>();
let clientConfirmations: AiClientConfirmationState = {};
let boundSlug = '';
let activeFeaturedHostId = 'hermes';
let activeCharacterRef: UiCharacter | null = null;
let boundInputEl: HTMLInputElement | null = null;
let boundProbeBtnEl: HTMLButtonElement | null = null;
let onUrlChangeHandler: ((slug: string, validUrl: string | null) => void) | null = null;
let nativeActions: WizardNativeActions = {};

export function seedWizardConfirmations(initial: AiClientConfirmationState): void {
  clientConfirmations = { ...initial };
}

export function getWizardConfirmations(): AiClientConfirmationState {
  return clientConfirmations;
}

export function setWizardNativeActions(actions: WizardNativeActions): void {
  nativeActions = { ...actions };
}

export function getWizardProbeResult(slug: string): EndpointProbeResult | null {
  return probeResultsBySlug.get(slug) ?? null;
}

export function setWizardProbeResult(slug: string, result: EndpointProbeResult | null): void {
  if (!slug) return;
  if (result) {
    probeResultsBySlug.set(slug, result);
  } else {
    probeResultsBySlug.delete(slug);
  }
  if (slug === boundSlug) {
    syncProbeUi(slug, configuredUrlsBySlug.get(slug) ?? '');
  }
}

export function getConfiguredWizardUrls(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [slug, url] of configuredUrlsBySlug.entries()) {
    if (slug && url) {
      out[slug] = url;
    }
  }
  return out;
}

export function setWizardUrlForSlug(slug: string, rawUrl: string): void {
  if (!slug) return;
  const clean = rawUrl.trim();
  const prev = configuredUrlsBySlug.get(slug) ?? '';
  if (clean) {
    configuredUrlsBySlug.set(slug, clean);
  } else {
    configuredUrlsBySlug.delete(slug);
  }
  if (prev.trim() !== clean) {
    const nextValidation = clean ? validateProbeEndpointUrl(clean) : null;
    const cached = probeResultsBySlug.get(slug);
    if (!nextValidation?.ok || !cached || cached.url !== nextValidation.url) {
      probeSeqBySlug.set(slug, (probeSeqBySlug.get(slug) ?? 0) + 1);
      probeInFlightBySlug.delete(slug);
      probeResultsBySlug.delete(slug);
    }
  }
  if (slug === boundSlug && activeCharacterRef) {
    const urlInput = document.getElementById('wizardMcpUrlInput') as HTMLInputElement | null;
    if (urlInput && urlInput.value !== clean) {
      urlInput.value = clean;
    }
    renderTierCards(activeCharacterRef);
    renderRecipes(activeCharacterRef, activeFeaturedHostId);
    syncProbeUi(slug, clean);
  }
}

export function clearWizardProbeCache(): void {
  probeResultsBySlug.clear();
  probeSeqBySlug.clear();
  probeInFlightBySlug.clear();
}

export function seedWizardUrls(urls: Record<string, string>): void {
  configuredUrlsBySlug.clear();
  clearWizardProbeCache();
  for (const [slug, url] of Object.entries(urls)) {
    if (slug && url) {
      configuredUrlsBySlug.set(slug, url);
    }
  }
}

export function setWizardUrlChangeHandler(
  handler: ((slug: string, validUrl: string | null) => void) | null,
): void {
  onUrlChangeHandler = handler;
}

export function buildValidatedRecipes(
  character: UiCharacter,
  rawUrl: string,
  featuredHostId: string,
): {
  validUrl: string;
  featuredRecipe: RenderedClientRecipe;
  otherRecipes: RenderedClientRecipe[];
} {
  const clean = rawUrl.trim();
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    if (
      code <= 32 ||
      code === 127 ||
      code === 34 ||
      code === 39 ||
      code === 92 ||
      code === 96 ||
      code === 36
    ) {
      throw new TypeError('Enter a valid https:// endpoint without whitespace or unsafe characters.');
    }
  }
  const parsed = new URL(clean);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    throw new TypeError('Enter a valid https:// endpoint without embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (host === 'example.com' || host.endsWith('.example') || host.includes('.example.')) {
    throw new TypeError('Replace the placeholder domain with your live Worker /mcp URL.');
  }
  if (isBlockedPrcHost(host)) {
    throw new TypeError(`Blocked host domain: ${parsed.hostname}`);
  }

  const validUrl = parsed.toString();
  const recipeOpts = {
    slug: character.slug,
    name: character.name,
    mcpUrl: validUrl,
    stdioPackage: `@colorado-startups/${character.slug}-mcp`,
  };

  const featuredClient = AI_CLIENTS.find((c) => c.id === featuredHostId) ?? AI_CLIENTS[0];
  const featuredRecipe = renderClientRecipe(featuredClient.id, recipeOpts);
  const otherRecipes = AI_CLIENTS.filter((c) => c.id !== featuredClient.id).map((client) =>
    renderClientRecipe(client.id, recipeOpts),
  );

  return { validUrl, featuredRecipe, otherRecipes };
}

export interface AuthCapabilityBadge {
  readonly kind: 'oauth' | 'mcp-dcr' | 'mcp-guided';
  readonly label: string;
  readonly title: string;
}

export function formatAuthCapabilityBadge(
  client: { readonly authModes: readonly string[]; readonly recommendedOAuthProvider: string | null },
): AuthCapabilityBadge {
  if (client.recommendedOAuthProvider) {
    return {
      kind: 'oauth',
      label: 'OAuth',
      title: client.authModes.includes('oauth21_dcr')
        ? `OAuth (${client.recommendedOAuthProvider}) + MCP DCR`
        : `OAuth (${client.recommendedOAuthProvider})`,
    };
  }
  if (client.authModes.includes('oauth21_dcr')) {
    return {
      kind: 'mcp-dcr',
      label: 'MCP-Guided / DCR',
      title: 'MCP-Guided OAuth 2.1 Dynamic Client Registration (DCR) or pairing code',
    };
  }
  return {
    kind: 'mcp-guided',
    label: 'MCP-Guided',
    title: 'MCP-Guided pairing code setup',
  };
}

function createAuthBadgeElement(
  client: { readonly authModes: readonly string[]; readonly recommendedOAuthProvider: string | null },
): HTMLSpanElement {
  const info = formatAuthCapabilityBadge(client);
  const badge = document.createElement('span');
  badge.className = 'badge badge-auth';
  badge.dataset.authKind = info.kind;
  badge.textContent = info.label;
  badge.title = info.title;
  return badge;
}

function createCopyButton(text: string, label: string, disabled: boolean): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn-secondary btn-copy';
  btn.textContent = label;
  btn.disabled = disabled;
  btn.title = disabled ? 'Enter a valid https://.../mcp URL first' : label;
  if (!disabled) {
    let resetTimer: ReturnType<typeof setTimeout> | undefined;
    btn.addEventListener('click', () => {
      void (async () => {
        try {
          if (!navigator.clipboard?.writeText) {
            throw new Error('Clipboard unavailable');
          }
          await navigator.clipboard.writeText(text);
          btn.textContent = 'Copied';
        } catch {
          btn.textContent = 'Copy failed';
        }
        if (resetTimer !== undefined) {
          clearTimeout(resetTimer);
        }
        resetTimer = setTimeout(() => {
          btn.textContent = label;
          resetTimer = undefined;
        }, 1500);
      })();
    });
  }
  return btn;
}

function renderRecipes(character: UiCharacter, featuredHostId: string): void {
  const featuredContainer = document.getElementById('featuredHostCard');
  const drawerContainer = document.getElementById('otherHostsList');
  const statusEl = document.getElementById('wizardUrlStatus');
  const urlInput = document.getElementById('wizardMcpUrlInput') as HTMLInputElement | null;
  if (!featuredContainer || !drawerContainer) return;

  const rawUrl = (configuredUrlsBySlug.get(character.slug) ?? '').trim();
  const featuredClient = AI_CLIENTS.find((c) => c.id === featuredHostId) ?? AI_CLIENTS[0];
  const otherCount = AI_CLIENTS.filter((c) => c.id !== featuredClient.id).length;

  const summaryEl = document.querySelector('#otherHostsDrawer summary');
  if (summaryEl) {
    summaryEl.textContent = `Already use another AI app? (${otherCount} supported hosts)`;
  }

  const renderPlaceholder = (statusMessage: string, isError: boolean): void => {
    featuredContainer.replaceChildren();
    drawerContainer.replaceChildren();
    if (statusEl) {
      statusEl.textContent = statusMessage;
      statusEl.dataset.state = isError ? 'error' : 'empty';
    }
    if (urlInput) {
      urlInput.setAttribute('aria-invalid', isError ? 'true' : 'false');
    }

    const emptyHead = document.createElement('div');
    emptyHead.className = 'host-row-head';
    const emptyTitle = document.createElement('strong');
    emptyTitle.textContent = `${featuredClient.name} (#1 Recommended OSS Host)`;
    emptyHead.appendChild(emptyTitle);
    emptyHead.appendChild(createAuthBadgeElement(featuredClient));
    featuredContainer.appendChild(emptyHead);

    const emptyCopy = document.createElement('p');
    emptyCopy.className = 'consent-copy';
    emptyCopy.textContent = `License: ${featuredClient.licenseNote ?? 'MIT'} · Config: ${featuredClient.configPath}. Enter a valid https:// MCP URL above before copying or running host setup commands.`;
    featuredContainer.appendChild(emptyCopy);

    const copyActions = document.createElement('div');
    copyActions.className = 'copy-actions';
    copyActions.appendChild(createCopyButton('', 'Copy Hermes CLI', true));
    copyActions.appendChild(createCopyButton('', 'Copy Hermes YAML', true));
    featuredContainer.appendChild(copyActions);

    if (nativeActions.wireHermes || nativeActions.saveDownload) {
      const nativeRow = document.createElement('div');
      nativeRow.className = 'wizard-actions';
      if (nativeActions.wireHermes) {
        const wireBtn = document.createElement('button');
        wireBtn.type = 'button';
        wireBtn.className = 'btn btn-primary';
        wireBtn.textContent = 'Connect Hermes';
        wireBtn.disabled = true;
        wireBtn.title = 'Enter a valid https://.../mcp URL first';
        nativeRow.appendChild(wireBtn);
      }
      if (nativeActions.saveDownload) {
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.className = 'btn btn-secondary';
        exportBtn.textContent = 'Export Teammate Pack (.zip)';
        exportBtn.disabled = true;
        exportBtn.title = 'Enter a valid https://.../mcp URL first';
        nativeRow.appendChild(exportBtn);
      }
      featuredContainer.appendChild(nativeRow);
    }

    const hintRow = document.createElement('div');
    hintRow.className = 'host-row';
    hintRow.textContent = `Enter a valid teammate https://.../mcp URL above to unlock commands for the ${otherCount} additional hosts.`;
    drawerContainer.appendChild(hintRow);
  };

  if (!rawUrl) {
    renderPlaceholder(
      `No live endpoint configured for ${character.name} yet. Paste your deployed https://.../mcp URL above to generate runnable commands.`,
      false,
    );
    return;
  }

  let validated: ReturnType<typeof buildValidatedRecipes>;
  try {
    validated = buildValidatedRecipes(character, rawUrl, featuredHostId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Enter a valid public https://.../mcp URL.';
    renderPlaceholder(`Endpoint check failed: ${detail}`, true);
    return;
  }

  if (statusEl) {
    statusEl.textContent = `Verified endpoint: ${validated.validUrl}`;
    statusEl.dataset.state = 'valid';
  }
  if (urlInput) {
    urlInput.setAttribute('aria-invalid', 'false');
  }

  featuredContainer.replaceChildren();
  drawerContainer.replaceChildren();

  const { featuredRecipe, otherRecipes } = validated;
  const featuredHead = document.createElement('div');
  featuredHead.className = 'host-row-head';
  const title = document.createElement('strong');
  title.textContent = `${featuredRecipe.name} (#1 Recommended OSS Host)`;
  featuredHead.appendChild(title);
  featuredHead.appendChild(createAuthBadgeElement(featuredRecipe));
  featuredContainer.appendChild(featuredHead);

  const note = document.createElement('p');
  note.className = 'consent-copy';
  note.textContent = `License: ${featuredRecipe.licenseNote ?? 'MIT'} · Config: ${featuredRecipe.configPath}`;
  featuredContainer.appendChild(note);

  if (featuredRecipe.remoteCli) {
    const block = document.createElement('div');
    block.className = 'code-block';

    const head = document.createElement('div');
    head.className = 'code-block-head';
    const headLabel = document.createElement('span');
    headLabel.textContent = 'Hermes CLI Command';
    head.appendChild(headLabel);
    head.appendChild(createCopyButton(featuredRecipe.remoteCli, 'Copy CLI', false));
    block.appendChild(head);

    const code = document.createElement('code');
    code.className = 'code-snippet';
    code.textContent = featuredRecipe.remoteCli;
    block.appendChild(code);

    featuredContainer.appendChild(block);
  }

  const yamlBlock = document.createElement('div');
  yamlBlock.className = 'code-block';

  const yamlHead = document.createElement('div');
  yamlHead.className = 'code-block-head';
  const yamlLabel = document.createElement('span');
  yamlLabel.textContent = 'Hermes YAML Config';
  yamlHead.appendChild(yamlLabel);
  yamlHead.appendChild(createCopyButton(featuredRecipe.remoteConfig, 'Copy YAML', false));
  yamlBlock.appendChild(yamlHead);

  const snippet = document.createElement('pre');
  snippet.className = 'code-snippet';
  snippet.textContent = featuredRecipe.remoteConfig;
  yamlBlock.appendChild(snippet);

  featuredContainer.appendChild(yamlBlock);

  if (nativeActions.wireHermes || nativeActions.saveDownload) {
    const actionRow = document.createElement('div');
    actionRow.className = 'wizard-actions';

    const actionStatus = document.createElement('p');
    actionStatus.id = 'wizardActionStatus';
    actionStatus.className = 'consent-copy';
    actionStatus.setAttribute('role', 'status');
    actionStatus.setAttribute('aria-live', 'polite');

    if (nativeActions.wireHermes) {
      const wireFn = nativeActions.wireHermes;
      const wireBtn = document.createElement('button');
      wireBtn.type = 'button';
      wireBtn.className = 'btn btn-primary';
      wireBtn.textContent = 'Connect Hermes';
      wireBtn.addEventListener('click', () => {
        void (async () => {
          wireBtn.disabled = true;
          actionStatus.dataset.state = 'pending';
          actionStatus.textContent = 'Waiting for Wax Seal approval to update ~/.hermes/config.yaml...';
          try {
            const res = await wireFn(character.slug, validated.validUrl);
            clientConfirmations = confirmClientEndpoint(
              clientConfirmations,
              character.slug,
              featuredRecipe.id,
              validated.validUrl,
              'auto_file',
            );
            nativeActions.onConfirmationsChange?.(
              clientConfirmations,
              character.slug,
              hasConfirmedClientForEndpoint(clientConfirmations, character.slug, validated.validUrl),
            );
            actionStatus.dataset.state = 'valid';
            if (res.changed) {
              const backupNote = res.backupPath ? ` (backup: ${res.backupPath})` : '';
              actionStatus.textContent = `Updated Hermes config: ${res.filePath}${backupNote}`;
            } else {
              actionStatus.textContent = `Hermes config already up to date: ${res.filePath}`;
            }
          } catch (err) {
            actionStatus.dataset.state = 'error';
            actionStatus.textContent = err instanceof Error ? err.message : String(err);
          } finally {
            wireBtn.disabled = false;
          }
        })();
      });
      actionRow.appendChild(wireBtn);
    }

    if (nativeActions.saveDownload) {
      const saveFn = nativeActions.saveDownload;
      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'btn btn-secondary';
      exportBtn.textContent = 'Export Teammate Pack (.zip)';
      exportBtn.addEventListener('click', () => {
        void (async () => {
          exportBtn.disabled = true;
          actionStatus.dataset.state = 'pending';
          actionStatus.textContent = `Building ${character.slug}-teammate-pack.zip...`;
          try {
            const pack = buildBrowserTeammatePack(character, validated.validUrl);
            const savedPath = await saveFn(pack.fileName, pack.zip);
            actionStatus.dataset.state = 'valid';
            actionStatus.textContent = `Saved Teammate Pack: ${savedPath}`;
          } catch (err) {
            actionStatus.dataset.state = 'error';
            actionStatus.textContent = err instanceof Error ? err.message : String(err);
          } finally {
            exportBtn.disabled = false;
          }
        })();
      });
      actionRow.appendChild(exportBtn);
    }

    featuredContainer.appendChild(actionRow);
    featuredContainer.appendChild(actionStatus);
  }

  for (const rendered of otherRecipes) {
    const row = document.createElement('div');
    row.className = 'host-row';

    const rowHead = document.createElement('div');
    rowHead.className = 'host-row-head';
    const head = document.createElement('strong');
    head.textContent = `${rendered.name}${rendered.oss ? ' [OSS]' : ''}`;
    rowHead.appendChild(head);
    rowHead.appendChild(createAuthBadgeElement(rendered));
    const isPortal = rendered.configFormat === 'portal';
    const copyPayload = isPortal ? validated.validUrl : rendered.remoteCli || rendered.remoteConfig;
    const copyLabel = isPortal ? 'Copy URL' : rendered.remoteCli ? 'Copy CLI' : 'Copy Config';
    rowHead.appendChild(createCopyButton(copyPayload, copyLabel, false));
    row.appendChild(rowHead);

    const meta = document.createElement('div');
    meta.textContent = rendered.remoteCli
      ? rendered.remoteCli
      : `Config: ${rendered.configPath}${rendered.deeplink ? ' · Deep link ready' : ''}`;
    row.appendChild(meta);

    // Endpoint-bound confirmation row (kept below rowHead so rowHead child indices stay stable).
    const confirmRow = document.createElement('div');
    confirmRow.className = 'host-confirm-row';
    const currentConf = clientConfirmations[character.slug]?.[rendered.id];
    const confEval = evaluateClientConfirmation(currentConf, validated.validUrl);
    const confBadge = document.createElement('span');
    confBadge.className = 'badge badge-confirm';
    confBadge.dataset.confirmState = confEval.status;
    confBadge.textContent =
      confEval.status === 'confirmed'
        ? 'Confirmed for endpoint'
        : confEval.status === 'stale_endpoint_changed'
          ? 'Endpoint changed: confirm again'
          : 'Unconfirmed';
    confirmRow.appendChild(confBadge);

    const recordConfirmation = (mode: 'auto_file' | 'manual_handoff'): void => {
      clientConfirmations = confirmClientEndpoint(
        clientConfirmations,
        character.slug,
        rendered.id,
        validated.validUrl,
        mode,
      );
      nativeActions.onConfirmationsChange?.(
        clientConfirmations,
        character.slug,
        hasConfirmedClientForEndpoint(clientConfirmations, character.slug, validated.validUrl),
      );
      renderRecipes(character, featuredHostId);
    };

    if (nativeActions.wireAiClient && !isManualHandoffClient(rendered)) {
      const wireBtn = document.createElement('button');
      wireBtn.type = 'button';
      wireBtn.className = 'btn btn-secondary btn-copy';
      wireBtn.dataset.wireClient = rendered.id;
      wireBtn.textContent =
        confEval.status === 'stale_endpoint_changed' ? 'Re-confirm & Wire' : 'Auto-Wire';
      wireBtn.addEventListener('click', () => {
        void (async () => {
          wireBtn.disabled = true;
          try {
            const res = await nativeActions.wireAiClient!(
              rendered.id,
              character.slug,
              validated.validUrl,
              true,
            );
            if (res.mode === 'manual_handoff') {
              confBadge.dataset.confirmState = 'unconfirmed';
              confBadge.textContent = 'Manual workspace/portal setup required';
              return;
            }
            recordConfirmation('auto_file');
          } catch (err) {
            confBadge.dataset.confirmState = 'stale_endpoint_changed';
            confBadge.textContent = err instanceof Error ? err.message : String(err);
          } finally {
            wireBtn.disabled = false;
          }
        })();
      });
      confirmRow.appendChild(wireBtn);
    } else {
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn btn-secondary btn-copy';
      confirmBtn.dataset.confirmClient = rendered.id;
      confirmBtn.textContent =
        confEval.status === 'confirmed'
          ? 'Confirmed'
          : confEval.status === 'stale_endpoint_changed'
            ? 'Confirm New Endpoint'
            : 'Confirm Manual Handoff';
      confirmBtn.disabled = confEval.status === 'confirmed';
      confirmBtn.addEventListener('click', () => {
        recordConfirmation('manual_handoff');
      });
      confirmRow.appendChild(confirmBtn);
    }
    row.appendChild(confirmRow);

    drawerContainer.appendChild(row);
  }
}

function syncProbeUi(slug: string, rawUrl: string): void {
  const probeBadge = document.getElementById('wizardConnectionBadge');
  const probeBtn = document.getElementById('wizardProbeBtn') as HTMLButtonElement | null;
  const probeStatus = document.getElementById('wizardProbeStatus');

  const trimmed = rawUrl.trim();
  const validation = trimmed ? validateProbeEndpointUrl(trimmed) : null;
  const isProbing = probeInFlightBySlug.has(slug);
  const cached = probeResultsBySlug.get(slug) ?? null;

  if (probeBtn) {
    probeBtn.disabled = !validation?.ok || isProbing;
    probeBtn.textContent = isProbing ? 'Testing...' : 'Test Connection';
  }

  if (isProbing) {
    if (probeBadge) {
      probeBadge.dataset.state = 'probing';
      probeBadge.textContent = 'Probing...';
      probeBadge.title = 'Checking /mcp and /.well-known/agent-card.json';
    }
    if (probeStatus) {
      probeStatus.dataset.state = 'probing';
      probeStatus.textContent = 'Checking /mcp reachability and A2A agent card...';
    }
    return;
  }

  if (!trimmed) {
    if (probeBadge) {
      probeBadge.dataset.state = 'sample';
      probeBadge.textContent = 'Sample Mode';
      probeBadge.title = 'No endpoint configured. Running in Sample Mode.';
    }
    if (probeStatus) {
      probeStatus.dataset.state = 'sample';
      probeStatus.textContent = '';
    }
    return;
  }

  if (!validation?.ok) {
    if (probeBadge) {
      probeBadge.dataset.state = 'error';
      probeBadge.textContent = 'Probe Blocked';
      probeBadge.title = validation?.error ?? 'Invalid endpoint URL.';
    }
    if (probeStatus) {
      probeStatus.dataset.state = 'error';
      probeStatus.textContent = '';
    }
    return;
  }

  if (cached && cached.url === validation.url) {
    const summary = formatProbeSummary(cached);
    if (probeBadge) {
      probeBadge.dataset.state = cached.state;
      probeBadge.textContent = cached.label;
      probeBadge.title = summary;
    }
    if (probeStatus) {
      probeStatus.dataset.state = cached.state;
      probeStatus.textContent = summary;
    }
    return;
  }

  if (probeBadge) {
    probeBadge.dataset.state = 'sample';
    probeBadge.textContent = 'Sample Mode';
    probeBadge.title = 'Endpoint validated locally. Click Test Connection to verify live reachability.';
  }
  if (probeStatus) {
    probeStatus.dataset.state = 'sample';
    probeStatus.textContent = 'Click Test Connection to verify live /mcp and A2A agent-card.json reachability.';
  }
}

async function runProbeForSlug(slug: string, rawUrl: string): Promise<void> {
  const trimmed = rawUrl.trim();
  const nextSeq = (probeSeqBySlug.get(slug) ?? 0) + 1;
  probeSeqBySlug.set(slug, nextSeq);

  if (!trimmed) {
    probeInFlightBySlug.delete(slug);
    probeResultsBySlug.delete(slug);
    if (slug === boundSlug) {
      syncProbeUi(slug, '');
    }
    nativeActions.onProbeResult?.(slug, null);
    return;
  }

  const validation = validateProbeEndpointUrl(trimmed);
  if (!validation.ok) {
    probeInFlightBySlug.delete(slug);
    const blocked: EndpointProbeResult = {
      state: 'error',
      url: null,
      mcpStatus: null,
      mcpDetail: validation.error,
      label: 'Probe Blocked',
      agentCard: null,
      checkedAt: new Date().toISOString(),
    };
    probeResultsBySlug.set(slug, blocked);
    if (slug === boundSlug) {
      syncProbeUi(slug, trimmed);
    }
    nativeActions.onProbeResult?.(slug, blocked);
    return;
  }

  probeInFlightBySlug.add(slug);
  if (slug === boundSlug) {
    syncProbeUi(slug, trimmed);
  }
  nativeActions.onProbeResult?.(slug, {
    state: 'probing',
    url: validation.url,
    mcpStatus: null,
    mcpDetail: 'Checking /mcp and /.well-known/agent-card.json...',
    label: 'Probing...',
    agentCard: null,
    checkedAt: new Date().toISOString(),
  });

  const result = await probeHeroEndpoint({
    rawUrl: trimmed,
    fetchPublicHttps: nativeActions.fetchPublicHttps ?? null,
  });

  if (probeSeqBySlug.get(slug) !== nextSeq) {
    return;
  }
  probeInFlightBySlug.delete(slug);
  probeResultsBySlug.set(slug, result);
  if (slug === boundSlug) {
    syncProbeUi(slug, configuredUrlsBySlug.get(slug) ?? '');
  }
  nativeActions.onProbeResult?.(slug, result);
}

function renderTierCards(character: UiCharacter): void {
  const tierListEl = document.getElementById('wizardTierList');
  if (!tierListEl) return;

  tierListEl.replaceChildren();
  const isCreative = character.wing === 'creative_terrace';
  const rawRemote = (configuredUrlsBySlug.get(character.slug) ?? '').trim();
  const hasRemote = (() => {
    if (!rawRemote) return false;
    try {
      buildValidatedRecipes(character, rawRemote, activeFeaturedHostId);
      return true;
    } catch {
      return false;
    }
  })();

  const localRecipes = buildLocalTier0Recipes(character);
  const guidance = buildTierSetupGuidance({
    hasLocalMcp: true,
    hasCloudflareWorker: hasRemote,
    isCreativeAgent: isCreative,
    includeTier2: true,
    localUrl: localRecipes.localUrl,
    remoteUrl: hasRemote ? rawRemote : null,
  });

  for (const tier of guidance.tiers) {
    const card = document.createElement('article');
    card.className = 'tier-card';
    card.dataset.tier = tier.id;
    card.dataset.active = tier.active ? 'true' : 'false';

    const head = document.createElement('div');
    head.className = 'tier-card-head';
    const title = document.createElement('strong');
    title.textContent = tier.label;
    head.appendChild(title);

    const badge = document.createElement('span');
    badge.className = tier.id === 'tier0_local' ? 'badge badge-mit' : 'badge';
    badge.textContent = tier.id === 'tier0_local'
      ? 'Recommended · 0 Accounts'
      : tier.id === 'tier1_cloudflare'
        ? (hasRemote ? 'Configured · 1 Login' : '1-Click Upgrade · 1 Login')
        : (isCreative ? 'Creative Studio Terrace' : 'Creative Only');
    head.appendChild(badge);
    card.appendChild(head);

    const desc = document.createElement('p');
    desc.className = 'consent-copy';
    desc.textContent = tier.summary;
    card.appendChild(desc);

    const meta = document.createElement('p');
    meta.className = 'tier-meta';
    meta.textContent = tier.id === 'tier0_local'
      ? `Storage: ${tier.storage} · Bind: ${tier.bindHost ?? '127.0.0.1'} (loopback/stdio)`
      : tier.id === 'tier1_cloudflare'
        ? `Same SQLite schema · Remote, mobile, and team /mcp access`
        : (isCreative
            ? 'Available on Creative Studio Terrace (licence gates remain enforced).'
            : 'Creative Studio Terrace only (not needed for Hall teammates).');
    card.appendChild(meta);

    if (tier.id === 'tier0_local') {
      const actions = document.createElement('div');
      actions.className = 'copy-actions';
      actions.appendChild(createCopyButton(localRecipes.stdioCommand, 'Copy Local Stdio', false));
      actions.appendChild(createCopyButton(localRecipes.hermesYamlStdio, 'Copy Hermes YAML', false));
      actions.appendChild(createCopyButton(localRecipes.hermesCliStdio, 'Copy Hermes CLI', false));

      if (nativeActions.wireHermes) {
        const wireFn = nativeActions.wireHermes;
        const localStatus = document.createElement('p');
        localStatus.className = 'consent-copy';
        localStatus.setAttribute('role', 'status');
        localStatus.setAttribute('aria-live', 'polite');

        const wireLocalBtn = document.createElement('button');
        wireLocalBtn.type = 'button';
        wireLocalBtn.className = 'btn btn-primary';
        wireLocalBtn.textContent = 'Connect Hermes (Local)';
        wireLocalBtn.title = `Start local listener with: ${localRecipes.loopbackCommand}`;
        localStatus.textContent = `Start local server with: ${localRecipes.loopbackCommand}`;
        wireLocalBtn.addEventListener('click', () => {
          void (async () => {
            wireLocalBtn.disabled = true;
            localStatus.textContent = 'Waiting for Wax Seal approval for local 127.0.0.1 Hermes config...';
            try {
              const res = await wireFn(character.slug, localRecipes.localUrl);
              localStatus.textContent = res.changed
                ? `Updated local Hermes config: ${res.filePath} (start with: ${localRecipes.loopbackCommand})`
                : `Local Hermes config already up to date: ${res.filePath}`;
            } catch (err) {
              localStatus.textContent = err instanceof Error ? err.message : String(err);
            } finally {
              wireLocalBtn.disabled = false;
            }
          })();
        });
        actions.appendChild(wireLocalBtn);
        card.appendChild(actions);
        card.appendChild(localStatus);
      } else {
        card.appendChild(actions);
      }
    }

    tierListEl.appendChild(card);
  }
}

export function renderWizardForCharacter(
  character: UiCharacter,
  featuredHostId = 'hermes',
): void {
  activeCharacterRef = character;
  activeFeaturedHostId = featuredHostId;
  boundSlug = character.slug;

  const urlInput = document.getElementById('wizardMcpUrlInput') as HTMLInputElement | null;
  if (urlInput) {
    urlInput.placeholder = `https://${character.slug}.your-domain.workers.dev/mcp`;
    urlInput.value = configuredUrlsBySlug.get(character.slug) ?? '';
    if (boundInputEl !== urlInput) {
      boundInputEl = urlInput;
      urlInput.addEventListener('input', () => {
        if (!boundSlug || !activeCharacterRef) return;
        const slug = boundSlug;
        configuredUrlsBySlug.set(slug, urlInput.value);
        // Cancel any stale in-flight probe and drop cached result when the URL changes.
        const nextValidation = urlInput.value.trim()
          ? validateProbeEndpointUrl(urlInput.value)
          : null;
        const cached = probeResultsBySlug.get(slug);
        if (!nextValidation?.ok || !cached || cached.url !== nextValidation.url) {
          probeSeqBySlug.set(slug, (probeSeqBySlug.get(slug) ?? 0) + 1);
          probeInFlightBySlug.delete(slug);
          probeResultsBySlug.delete(slug);
          nativeActions.onProbeResult?.(slug, null);
        }
        let validUrl: string | null = null;
        try {
          validUrl = buildValidatedRecipes(activeCharacterRef, urlInput.value, activeFeaturedHostId).validUrl;
        } catch {
          validUrl = null;
        }
        const nextConfirmations = invalidateStaleConfirmationsForSlug(
          clientConfirmations,
          slug,
          validUrl,
        );
        if (nextConfirmations !== clientConfirmations) {
          clientConfirmations = nextConfirmations;
          nativeActions.onConfirmationsChange?.(
            clientConfirmations,
            slug,
            hasConfirmedClientForEndpoint(clientConfirmations, slug, validUrl),
          );
        }
        renderTierCards(activeCharacterRef);
        renderRecipes(activeCharacterRef, activeFeaturedHostId);
        syncProbeUi(slug, urlInput.value);
        if (onUrlChangeHandler) {
          onUrlChangeHandler(slug, validUrl);
        }
      });
      urlInput.addEventListener('change', () => {
        if (!boundSlug || !activeCharacterRef) return;
        const slug = boundSlug;
        const rawUrl = urlInput.value.trim();
        if (!rawUrl) {
          void runProbeForSlug(slug, '');
          return;
        }
        if (!nativeActions.fetchPublicHttps) return;
        const validation = validateProbeEndpointUrl(rawUrl);
        if (!validation.ok) return;
        const cached = probeResultsBySlug.get(slug);
        if (cached && cached.url === validation.url) return;
        void runProbeForSlug(slug, rawUrl);
      });
    }
  }

  const probeBtn = document.getElementById('wizardProbeBtn') as HTMLButtonElement | null;
  if (probeBtn && boundProbeBtnEl !== probeBtn) {
    boundProbeBtnEl = probeBtn;
    probeBtn.addEventListener('click', () => {
      if (!boundSlug || probeInFlightBySlug.has(boundSlug)) return;
      const rawUrl = configuredUrlsBySlug.get(boundSlug) ?? '';
      void runProbeForSlug(boundSlug, rawUrl);
    });
  }

  renderTierCards(character);
  renderRecipes(character, featuredHostId);
  syncProbeUi(character.slug, configuredUrlsBySlug.get(character.slug) ?? '');
}
