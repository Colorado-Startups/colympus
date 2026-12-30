// SPDX-License-Identifier: Apache-2.0
// Pure Web Standards roster lookup for Cloudflare Workers (zero node:* imports).

import rosterManifest from '../../roster/characters.json' with { type: 'json' };

export const HERO_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface HubHeroMetadata {
  readonly slug: string;
  readonly name: string;
  readonly title: string;
  readonly role: string;
  readonly domain: string;
  readonly wing: 'hall' | 'creative_terrace';
  readonly runtime: 'cloudflare' | 'crusoe-l40s';
  readonly handoffTargets: readonly string[];
}

interface RawCharacterEntry {
  slug: string;
  name: string;
  title: string;
  role: string;
  domain: string;
  wing?: string;
  runtime?: string;
  handoffTargets?: readonly string[];
}

function normalizeCharacter(entry: RawCharacterEntry): HubHeroMetadata {
  const wing = entry.wing === 'creative_terrace' ? 'creative_terrace' : 'hall';
  const runtime = entry.runtime === 'crusoe-l40s' ? 'crusoe-l40s' : 'cloudflare';
  return Object.freeze({
    slug: entry.slug.trim().toLowerCase(),
    name: entry.name,
    title: entry.title,
    role: entry.role,
    domain: entry.domain,
    wing,
    runtime,
    handoffTargets: Object.freeze([...(entry.handoffTargets ?? [])]),
  });
}

export const HUB_ROSTER_CHARACTERS: readonly HubHeroMetadata[] = Object.freeze(
  (rosterManifest.characters as readonly RawCharacterEntry[]).map(normalizeCharacter),
);

export const HUB_ROSTER_BY_SLUG: ReadonlyMap<string, HubHeroMetadata> = new Map(
  HUB_ROSTER_CHARACTERS.map((hero) => [hero.slug, hero]),
);

export function getHubHeroMetadata(slug: string): HubHeroMetadata | null {
  if (typeof slug !== 'string') return null;
  const clean = slug.trim().toLowerCase();
  if (!HERO_SLUG_RE.test(clean)) return null;
  return HUB_ROSTER_BY_SLUG.get(clean) ?? null;
}

/**
 * Parses an allowlist of enabled Hero Agent slugs.
 * Fails closed: empty, missing, invalid, or unknown entries produce an empty list.
 */
export function parseEnabledSlugs(
  raw: string | readonly string[] | undefined | null,
  allowedSlugs?: ReadonlySet<string>,
): readonly string[] {
  if (raw === undefined || raw === null) return Object.freeze([]);
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const allowSet = allowedSlugs ?? HUB_ROSTER_BY_SLUG;
  const out = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase();
    if (!HERO_SLUG_RE.test(clean)) continue;
    if (!allowSet.has(clean)) continue;
    out.add(clean);
  }
  return Object.freeze([...out].sort());
}

/**
 * Derives the Wrangler secret environment variable name for a hero's bearer token.
 * Example: "legallas" -> "HERO_TOKEN_LEGALLAS".
 */
export function heroTokenEnvKey(slug: string): string {
  const clean = String(slug || '').trim().toLowerCase();
  if (!HERO_SLUG_RE.test(clean)) {
    throw new TypeError(`Invalid hero slug for token env key: ${slug}`);
  }
  return `HERO_TOKEN_${clean.toUpperCase().replace(/-/g, '_')}`;
}
