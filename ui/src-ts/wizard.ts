import { AI_CLIENTS, renderClientRecipe } from '@colorado-startups/character-kit/registry';
import type { UiCharacter } from './types.ts';

function getWorkerBaseUrl(slug: string): string {
  return `https://${slug}.colympus.example.workers.dev/mcp`;
}

export function renderWizardForCharacter(
  character: UiCharacter,
  featuredHostId = 'hermes',
): void {
  const featuredContainer = document.getElementById('featuredHostCard');
  const drawerContainer = document.getElementById('otherHostsList');
  if (!featuredContainer || !drawerContainer) return;

  const recipeOpts = {
    slug: character.slug,
    name: character.name,
    mcpUrl: getWorkerBaseUrl(character.slug),
    stdioPackage: `@colorado-startups/${character.slug}-mcp`,
  };

  const featuredClient = AI_CLIENTS.find((c) => c.id === featuredHostId) ?? AI_CLIENTS[0];
  const featuredRecipe = renderClientRecipe(featuredClient.id, recipeOpts);

  featuredContainer.replaceChildren();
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

  drawerContainer.replaceChildren();
  const otherClients = AI_CLIENTS.filter((c) => c.id !== featuredClient.id);
  const summaryEl = document.querySelector('#otherHostsDrawer summary');
  if (summaryEl) {
    summaryEl.textContent = `Already use another AI app? (${otherClients.length} supported hosts)`;
  }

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
