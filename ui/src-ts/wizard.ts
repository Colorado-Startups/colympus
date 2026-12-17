import { AI_CLIENTS, renderClientRecipe, type RenderedClientRecipe } from '@colorado-startups/character-kit/registry';
import type { UiCharacter } from './types.ts';

const configuredUrlsBySlug = new Map<string, string>();
let boundSlug = '';
let activeFeaturedHostId = 'hermes';
let activeCharacterRef: UiCharacter | null = null;
let listenersBound = false;

function buildValidatedRecipes(
  character: UiCharacter,
  rawUrl: string,
  featuredHostId: string,
): {
  validUrl: string;
  featuredRecipe: RenderedClientRecipe;
  otherRecipes: RenderedClientRecipe[];
} {
  const clean = rawUrl.trim();
  const parsed = new URL(clean);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) {
    throw new TypeError('Enter a valid https:// endpoint without embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'example.com' || host.endsWith('.example') || host.includes('.example.')) {
    throw new TypeError('Replace the placeholder domain with your live Worker /mcp URL.');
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

function renderRecipes(character: UiCharacter, featuredHostId: string): void {
  const featuredContainer = document.getElementById('featuredHostCard');
  const drawerContainer = document.getElementById('otherHostsList');
  const statusEl = document.getElementById('wizardUrlStatus');
  if (!featuredContainer || !drawerContainer) return;

  const rawUrl = (configuredUrlsBySlug.get(character.slug) ?? '').trim();
  const featuredClient = AI_CLIENTS.find((c) => c.id === featuredHostId) ?? AI_CLIENTS[0];
  const otherCount = AI_CLIENTS.filter((c) => c.id !== featuredClient.id).length;

  const summaryEl = document.querySelector('#otherHostsDrawer summary');
  if (summaryEl) {
    summaryEl.textContent = `Already use another AI app? (${otherCount} supported hosts)`;
  }

  const renderPlaceholder = (statusMessage: string): void => {
    featuredContainer.replaceChildren();
    drawerContainer.replaceChildren();
    if (statusEl) {
      statusEl.textContent = statusMessage;
    }

    const emptyTitle = document.createElement('strong');
    emptyTitle.textContent = `${featuredClient.name} (#1 Recommended OSS Host)`;
    featuredContainer.appendChild(emptyTitle);

    const emptyCopy = document.createElement('p');
    emptyCopy.className = 'consent-copy';
    emptyCopy.textContent = `License: ${featuredClient.licenseNote ?? 'MIT'} · Config: ${featuredClient.configPath}. Enter a valid https:// MCP URL above before copying or running host setup commands.`;
    featuredContainer.appendChild(emptyCopy);

    const hintRow = document.createElement('div');
    hintRow.className = 'host-row';
    hintRow.textContent = `Enter a valid teammate https://.../mcp URL above to unlock commands for the ${otherCount} additional hosts.`;
    drawerContainer.appendChild(hintRow);
  };

  if (!rawUrl) {
    renderPlaceholder(
      `No live endpoint configured for ${character.name} yet. Paste your deployed https://.../mcp URL above to generate runnable commands.`,
    );
    return;
  }

  let validated: ReturnType<typeof buildValidatedRecipes>;
  try {
    validated = buildValidatedRecipes(character, rawUrl, featuredHostId);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Enter a valid public https://.../mcp URL.';
    renderPlaceholder(`Endpoint check failed: ${detail}`);
    return;
  }

  if (statusEl) {
    statusEl.textContent = `Verified endpoint: ${validated.validUrl}`;
  }

  featuredContainer.replaceChildren();
  drawerContainer.replaceChildren();

  const { featuredRecipe, otherRecipes } = validated;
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

  for (const rendered of otherRecipes) {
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
