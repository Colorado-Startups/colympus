import { AI_CLIENTS, renderClientRecipe } from '@colorado-startups/character-kit/registry';
import type { UiCharacter } from './types.ts';

const configuredUrlsBySlug = new Map<string, string>();
let boundSlug = '';
let activeFeaturedHostId = 'hermes';
let activeCharacterRef: UiCharacter | null = null;
let listenersBound = false;

function validateMcpUrl(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.username || parsed.password || !parsed.hostname) return null;
    const host = parsed.hostname.toLowerCase();
    if (host === 'example.com' || host.endsWith('.example') || host.includes('.example.')) {
      return null;
    }
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function renderRecipes(character: UiCharacter, featuredHostId: string): void {
  const featuredContainer = document.getElementById('featuredHostCard');
  const drawerContainer = document.getElementById('otherHostsList');
  const statusEl = document.getElementById('wizardUrlStatus');
  if (!featuredContainer || !drawerContainer) return;

  const rawUrl = configuredUrlsBySlug.get(character.slug) ?? '';
  const validUrl = validateMcpUrl(rawUrl);

  featuredContainer.replaceChildren();
  drawerContainer.replaceChildren();

  const featuredClient = AI_CLIENTS.find((c) => c.id === featuredHostId) ?? AI_CLIENTS[0];
  const otherClients = AI_CLIENTS.filter((c) => c.id !== featuredClient.id);
  const summaryEl = document.querySelector('#otherHostsDrawer summary');
  if (summaryEl) {
    summaryEl.textContent = `Already use another AI app? (${otherClients.length} supported hosts)`;
  }

  if (!validUrl) {
    if (statusEl) {
      statusEl.textContent = rawUrl.trim()
        ? 'Invalid URL: use an https:// endpoint (or http://127.0.0.1 for local servers) without placeholder domains.'
        : `No live endpoint configured for ${character.name} yet. Paste your deployed /mcp URL above to generate runnable commands.`;
    }
    const emptyTitle = document.createElement('strong');
    emptyTitle.textContent = `${featuredClient.name} (#1 Recommended OSS Host)`;
    featuredContainer.appendChild(emptyTitle);

    const emptyCopy = document.createElement('p');
    emptyCopy.className = 'consent-copy';
    emptyCopy.textContent = `License: ${featuredClient.licenseNote ?? 'MIT'} · Config: ${featuredClient.configPath}. Enter a valid MCP URL above before copying or running host setup commands.`;
    featuredContainer.appendChild(emptyCopy);

    const hintRow = document.createElement('div');
    hintRow.className = 'host-row';
    hintRow.textContent = 'Enter a valid teammate /mcp URL above to unlock commands for the 18 additional hosts.';
    drawerContainer.appendChild(hintRow);
    return;
  }

  if (statusEl) {
    statusEl.textContent = `Verified endpoint format: ${validUrl}`;
  }

  const recipeOpts = {
    slug: character.slug,
    name: character.name,
    mcpUrl: validUrl,
    stdioPackage: `@colorado-startups/${character.slug}-mcp`,
  };
  const featuredRecipe = renderClientRecipe(featuredClient.id, recipeOpts);

  const title = document.createElement('strong');
  title.textContent = `${featuredRecipe.name} (#1 Recommended OSS Host)`;
  featuredContainer.appendChild(title);

  const note = document.createElement('p');
  note.className = 'consent-copy';
  note.textContent = `License: ${featuredRecipe.licenseNote ?? 'MIT'} · Config: ${featuredRecipe.configPath}`;
  featuredContainer.appendChild(note);

  if (featuredRecipe.remoteCli) {
    const code = document.createElement('code');
    code.className = 'code-snippet';
    code.textContent = featuredRecipe.remoteCli;
    featuredContainer.appendChild(code);
  }

  const snippet = document.createElement('pre');
  snippet.className = 'code-snippet';
  snippet.textContent = featuredRecipe.remoteConfig;
  featuredContainer.appendChild(snippet);

  for (const client of otherClients) {
    const rendered = renderClientRecipe(client.id, recipeOpts);
    const row = document.createElement('div');
    row.className = 'host-row';

    const head = document.createElement('strong');
    head.textContent = `${rendered.name}${rendered.oss ? ' [OSS]' : ''}`;
    row.appendChild(head);

    const meta = document.createElement('div');
    meta.textContent = rendered.remoteCli
      ? rendered.remoteCli
      : `Config: ${rendered.configPath}${rendered.deeplink ? ' · Deep link ready' : ''}`;
    row.appendChild(meta);

    drawerContainer.appendChild(row);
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
    if (!listenersBound) {
      listenersBound = true;
      urlInput.addEventListener('input', () => {
        if (!boundSlug || !activeCharacterRef) return;
        configuredUrlsBySlug.set(boundSlug, urlInput.value);
        renderRecipes(activeCharacterRef, activeFeaturedHostId);
      });
    }
  }

  renderRecipes(character, featuredHostId);
}
