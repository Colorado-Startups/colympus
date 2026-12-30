// SPDX-License-Identifier: Apache-2.0
// Browser-safe portable Teammate Pack ZIP builder (zero Node built-ins).

import {
  filterClientsForApp,
  isBlockedPrcHost,
  renderClientRecipe,
  type RenderedClientRecipe,
} from '@colorado-startups/character-kit/registry';
import {
  buildAgentCard,
  DUAL_SPEC_PROTOCOL_VERSIONS,
  LATEST_PROTOCOL_VERSION,
  type AgentCardDocument,
} from '@colorado-startups/character-kit/worker';
import type { UiCharacter } from './types.ts';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS: readonly string[] = DUAL_SPEC_PROTOCOL_VERSIONS;
export const LATEST_MCP_PROTOCOL_VERSION = LATEST_PROTOCOL_VERSION;

const DOS_EPOCH_TIME = 0;
const DOS_EPOCH_DATE = 0x0021; // 1980-01-01
const UTF8_FLAG = 0x0800;
const DEFAULT_CLIENTS = [
  'hermes',
  'goose',
  'openclaw',
  'openhands',
  'opencode',
  'jan',
  'anythingllm',
  'claude',
];
const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export interface ZipEntryInput {
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface BrowserTeammatePack {
  readonly fileName: string;
  readonly agentJson: AgentCardDocument;
  readonly recipes: RenderedClientRecipe[];
  readonly entries: ZipEntryInput[];
  readonly zip: Uint8Array;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function normalizeZipPath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.startsWith('/')) {
    throw new TypeError(`Invalid ZIP entry path: ${rawPath}`);
  }
  const parts = rawPath.split('/');
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') {
      throw new TypeError(`ZIP entry path contains invalid segment: ${rawPath}`);
    }
  }
  const joined = parts.join('/');
  if (enc.encode(joined).length > 65535) {
    throw new RangeError(`ZIP entry path exceeds 65535 bytes: ${joined}`);
  }
  return joined;
}

function u16(view: DataView, offset: number, val: number): void {
  view.setUint16(offset, val & 0xffff, true);
}

function u32(view: DataView, offset: number, val: number): void {
  view.setUint32(offset, val >>> 0, true);
}

/**
 * Builds a deterministic STORE (method 0) ZIP archive using pure Web APIs.
 */
export function buildStoreZip(entries: readonly ZipEntryInput[]): Uint8Array {
  if (entries.length === 0) {
    throw new TypeError('buildStoreZip requires at least one entry');
  }
  if (entries.length > 65535) {
    throw new RangeError('ZIP archive cannot exceed 65535 entries');
  }

  const seen = new Set<string>();
  const normalized = entries.map((entry) => {
    const cleanPath = normalizeZipPath(entry.path);
    if (seen.has(cleanPath)) {
      throw new TypeError(`Duplicate ZIP entry path: ${cleanPath}`);
    }
    seen.add(cleanPath);
    const payload = typeof entry.content === 'string' ? enc.encode(entry.content) : entry.content;
    return {
      path: cleanPath,
      nameBytes: enc.encode(cleanPath),
      crc: crc32(payload),
      size: payload.length,
      payload,
    };
  });

  normalized.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const item of normalized) {
    const localHeader = new Uint8Array(30 + item.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    u32(lv, 0, 0x04034b50);
    u16(lv, 4, 20);
    u16(lv, 6, UTF8_FLAG);
    u16(lv, 8, 0);
    u16(lv, 10, DOS_EPOCH_TIME);
    u16(lv, 12, DOS_EPOCH_DATE);
    u32(lv, 14, item.crc);
    u32(lv, 18, item.size);
    u32(lv, 22, item.size);
    u16(lv, 26, item.nameBytes.length);
    u16(lv, 28, 0);
    localHeader.set(item.nameBytes, 30);

    const centralHeader = new Uint8Array(46 + item.nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    u32(cv, 0, 0x02014b50);
    u16(cv, 4, 0x031e);
    u16(cv, 6, 20);
    u16(cv, 8, UTF8_FLAG);
    u16(cv, 10, 0);
    u16(cv, 12, DOS_EPOCH_TIME);
    u16(cv, 14, DOS_EPOCH_DATE);
    u32(cv, 16, item.crc);
    u32(cv, 20, item.size);
    u32(cv, 24, item.size);
    u16(cv, 28, item.nameBytes.length);
    u16(cv, 30, 0);
    u16(cv, 32, 0);
    u16(cv, 34, 0);
    u16(cv, 36, 0);
    u32(cv, 38, 0o100644 << 16);
    u32(cv, 42, offset);
    centralHeader.set(item.nameBytes, 46);

    localParts.push(localHeader, item.payload);
    centralParts.push(centralHeader);
    offset += localHeader.length + item.payload.length;
  }

  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  u32(ev, 0, 0x06054b50);
  u16(ev, 4, 0);
  u16(ev, 6, 0);
  u16(ev, 8, normalized.length);
  u16(ev, 10, normalized.length);
  u32(ev, 12, cdSize);
  u32(ev, 16, offset);
  u16(ev, 20, 0);

  const archive = new Uint8Array(offset + cdSize + eocd.length);
  let cursor = 0;
  for (const part of localParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    archive.set(part, cursor);
    cursor += part.length;
  }
  archive.set(eocd, cursor);
  return archive;
}

function validatePackMcpUrl(rawUrl: string): string {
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
  return parsed.toString();
}

function renderSkillMarkdown(character: UiCharacter, mcpUrl: string): string {
  const handoffLine =
    character.handoffTargets.length > 0
      ? character.handoffTargets.map((target) => `- \`${target}\``).join('\n')
      : '- None configured';
  return [
    '---',
    `name: ${character.slug}`,
    `description: ${JSON.stringify(character.domain)}`,
    '---',
    '',
    `# ${character.name} (${character.role})`,
    '',
    character.domain,
    '',
    '## Connection',
    '',
    `- Remote MCP endpoint: \`${mcpUrl}\``,
    '- Transport: `streamable-http` with OAuth 2.1 PKCE',
    '- Write safety: External actions wait for explicit human approval in the desktop app.',
    '',
    '## Recommended Teammate Handoffs',
    '',
    handoffLine,
    '',
  ].join('\n');
}

export function buildBrowserTeammatePack(
  character: UiCharacter,
  rawMcpUrl: string,
): BrowserTeammatePack {
  const mcpUrl = validatePackMcpUrl(rawMcpUrl);
  const clients = filterClientsForApp(DEFAULT_CLIENTS);
  const recipes = clients.map((client) =>
    renderClientRecipe(client, {
      slug: character.slug,
      name: character.name,
      mcpUrl,
      stdioPackage: `@colorado-startups/${character.slug}-mcp`,
    }),
  );

  const agentJson = buildAgentCard({
    slug: character.slug,
    name: character.name,
    role: character.role,
    description: character.domain,
    mcpUrl,
    handoffTargets: [...character.handoffTargets],
  });

  const skillMd = renderSkillMarkdown(character, mcpUrl);
  const readmeMd = [
    `# ${character.name} Teammate Pack`,
    '',
    `Role: ${character.role}`,
    '',
    '## Included Files',
    '',
    '- `SKILL.md`: Portable persona and tool instructions for Hermes, OpenClaw, OpenCode, and Claude.',
    '- `agent-card.json`: A2A v1.0 compliant capability card.',
    '- `mcp-recipes.json`: Connection snippets for supported non-PRC desktop hosts.',
    '',
  ].join('\n');

  const entries: ZipEntryInput[] = [
    { path: 'README.md', content: readmeMd },
    { path: 'SKILL.md', content: skillMd },
    { path: 'agent-card.json', content: `${JSON.stringify(agentJson, null, 2)}\n` },
    {
      path: 'mcp-recipes.json',
      content: `${JSON.stringify({ slug: character.slug, name: character.name, mcpUrl, mcpProtocolVersions: [...DUAL_SPEC_PROTOCOL_VERSIONS], recipes }, null, 2)}\n`,
    },
  ];

  return {
    fileName: `${character.slug}-teammate-pack.zip`,
    agentJson,
    recipes,
    entries,
    zip: buildStoreZip(entries),
  };
}

export {
  buildCompositionHandoffSuggestions,
  buildCompositionManifest,
  COMPOSITION_FILE_NAME,
  COMPOSITION_SCHEMA_VERSION,
  serializeCompositionManifest,
  type CompositionManifest,
  type CompositionManifestHandoff,
  type CompositionManifestUnresolvedTarget,
  type CompositionManifestWorker,
  type SerializedCompositionManifest,
} from './composition.ts';
