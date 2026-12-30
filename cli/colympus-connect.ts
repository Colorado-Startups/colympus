#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Tier 5 local MCP config auto-wirer (23 apps via @colorado-startups/ai-application-connectors)
// and portable Teammate Pack exporter.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  detectInstalledClients,
  removeClientConfig as removeAacClientConfig,
  writeClientConfig as writeAacClientConfig,
  type DetectedClientEntry,
  type DetectInstalledClientsOptions,
} from '@colorado-startups/ai-application-connectors/connect';
import {
  AI_CLIENTS,
  getClient,
} from '@colorado-startups/ai-application-connectors/registry';
import {
  removeLocalClientConfig,
  writeLocalClientConfig,
} from '@colorado-startups/character-kit/connect';
import { buildTeammatePack } from '@colorado-startups/character-kit/pack';
import { getCharacterBySlug } from '../roster/index.ts';
import { startColympusLocalMcp } from '../runtime/local-mcp.ts';

export const DEFAULT_LOCAL_LOOPBACK_PORT = 8787;
const LEGACY_ANTIGRAVITY_CONFIG_PATH = '~/.gemini/config/mcp_config.json';

export function defaultLocalDbPath(characterSlug: string, homeDir = os.homedir()): string {
  const clean = String(characterSlug || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(clean)) {
    throw new TypeError(`Invalid character slug for local DB path: ${characterSlug}`);
  }
  return join(homeDir, '.local', 'share', 'colympus', 'tier0', `${clean}.sqlite`);
}

export interface WireOptions {
  clientId?: string;
  characterSlug: string;
  mcpUrl?: string;
  localUrl?: string;
  localStdio?: boolean;
  command?: string;
  args?: string[];
  filePath?: string;
  remove?: boolean;
  backup?: boolean;
  confirmEndpointChange?: boolean;
  requireEndpointChangeConfirmation?: boolean;
}

export function resolveClientConfigPath(rawConfigPath: string, homeDir = os.homedir()): string {
  if (rawConfigPath.startsWith('~/')) {
    return join(homeDir, rawConfigPath.slice(2));
  }
  return resolve(rawConfigPath);
}

/** Lists all 23 supported AI apps from `@colorado-startups/ai-application-connectors` with detection status. */
export function listSupportedAiClients(opts?: DetectInstalledClientsOptions): DetectedClientEntry[] {
  return detectInstalledClients({
    includeMissing: true,
    ...opts,
  });
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith('\'') && trimmed.endsWith('\'')))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** Strips JSONC line/block comments and trailing commas outside string literals. */
function parseJsonc(raw: string): Record<string, unknown> {
  let stripped = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (inStr) {
      stripped += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      stripped += ch;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '/') {
      i += 1;
      while (i + 1 < raw.length && raw[i + 1] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && raw[i + 1] === '*') {
      i += 1;
      while (i + 1 < raw.length && !(raw[i + 1] === '*' && raw[i + 2] === '/')) i += 1;
      i += 2;
      continue;
    }
    stripped += ch;
  }
  let clean = '';
  inStr = false;
  esc = false;
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i]!;
    if (inStr) {
      clean += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      clean += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < stripped.length && /\s/.test(stripped[j]!)) j += 1;
      if (stripped[j] === '}' || stripped[j] === ']') continue;
    }
    clean += ch;
  }
  const parsed = JSON.parse(clean) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Existing JSON/JSONC config root must be an object');
  }
  return parsed as Record<string, unknown>;
}

/** Extracts an existing wired MCP URL for `slug` from a JSON/JSONC, TOML, or YAML config file.
 *  Throws on malformed non-empty JSON/JSONC so endpoint-change confirmation fails closed. */
export function extractExistingConfiguredUrl(
  filePath: string,
  clientId: string,
  slug: string,
): string | null {
  if (!existsSync(filePath)) return null;
  const client = getClient(clientId);
  if (!client || client.configFormat === 'portal') return null;
  const raw = readFileSync(filePath, 'utf8');
  if (!raw.trim()) return null;

  if (client.configFormat === 'json') {
    const parsed = parseJsonc(raw);
    let section: unknown;
    if (client.remoteConfigKind === 'openclawMcp') {
      const mcpRoot = parsed.mcp;
      section =
        mcpRoot && typeof mcpRoot === 'object' && !Array.isArray(mcpRoot)
          ? (mcpRoot as Record<string, unknown>).servers
          : undefined;
    } else {
      const rootKey =
        client.remoteConfigKind === 'vscodeServers'
          ? 'servers'
          : client.remoteConfigKind === 'zedContextServers'
            ? 'context_servers'
            : client.remoteConfigKind === 'opencodeMcp'
              ? 'mcp'
              : 'mcpServers';
      section = parsed[rootKey];
    }
    if (!section || typeof section !== 'object' || Array.isArray(section)) return null;
    const entry = (section as Record<string, unknown>)[slug];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const rec = entry as Record<string, unknown>;
    for (const field of ['url', 'serverUrl', 'httpUrl']) {
      const val = rec[field];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    return null;
  }

  if (client.configFormat === 'yaml') {
    const allowedSectionKeys =
      client.remoteConfigKind === 'gooseYaml'
        ? new Set(['extensions', '"extensions"', "'extensions'"])
        : new Set(['mcp_servers', '"mcp_servers"', "'mcp_servers'"]);
    const marker = `${slug}:`;
    let inSection = false;
    let inEntry = false;
    let entryIndent = 0;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      const indent = line.length - line.trimStart().length;
      if (indent === 0 && trimmed && !trimmed.startsWith('#')) {
        const colonIdx = line.indexOf(':');
        const key = colonIdx > 0 ? line.slice(0, colonIdx).trim() : '';
        inSection = allowedSectionKeys.has(key);
        inEntry = false;
        continue;
      }
      if (!inSection) continue;
      if (!inEntry && (trimmed === marker || trimmed.startsWith(`${marker} `))) {
        inEntry = true;
        entryIndent = indent;
        continue;
      }
      if (inEntry) {
        if (trimmed && !trimmed.startsWith('#') && indent <= entryIndent) {
          inEntry = trimmed === marker || trimmed.startsWith(`${marker} `);
          entryIndent = indent;
          continue;
        }
        if (trimmed.startsWith('url:') || trimmed.startsWith('uri:')) {
          const idx = trimmed.indexOf(':');
          const value = unquoteScalar(trimmed.slice(idx + 1));
          if (value) return value;
        }
      }
    }
    return null;
  }

  if (client.configFormat === 'toml') {
    const isVibe = client.remoteConfigKind === 'vibeTomlArray';
    const sectionHeader = `[mcp_servers.${slug}]`;
    let inVibe = false;
    let inTarget = false;
    let blockName: string | null = null;
    let blockUrl: string | null = null;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (isVibe) {
        if (trimmed === '[[mcp_servers]]') {
          if (inVibe && blockName === slug && blockUrl) return blockUrl;
          inVibe = true;
          blockName = null;
          blockUrl = null;
          continue;
        }
        if (trimmed.startsWith('[')) {
          if (inVibe && blockName === slug && blockUrl) return blockUrl;
          inVibe = false;
          blockName = null;
          blockUrl = null;
          continue;
        }
        if (inVibe) {
          if (trimmed.startsWith('name =')) {
            blockName = unquoteScalar(trimmed.slice('name ='.length)) || null;
          } else if (trimmed.startsWith('url =')) {
            blockUrl = unquoteScalar(trimmed.slice('url ='.length)) || null;
          }
        }
      } else {
        if (trimmed === sectionHeader) {
          inTarget = true;
          continue;
        }
        if (trimmed.startsWith('[')) {
          inTarget = false;
          continue;
        }
        if (inTarget && trimmed.startsWith('url =')) {
          const value = unquoteScalar(trimmed.slice('url ='.length));
          if (value) return value;
        }
      }
    }
    if (isVibe && inVibe && blockName === slug && blockUrl) return blockUrl;
    return null;
  }

  return null;
}

function normalizeUrlForCompare(raw: string): string {
  try {
    return new URL(raw.trim()).toString();
  } catch {
    return raw.trim();
  }
}

export function wireClientConfig(opts: WireOptions) {
  const clientId = (opts.clientId || 'hermes').trim();
  const normalizedSlug = opts.characterSlug.trim().toLowerCase();
  const client = getClient(clientId);
  if (!client) {
    throw new TypeError(`Unknown AI host client: ${clientId}`);
  }
  const filePath = opts.filePath
    ? resolve(opts.filePath)
    : resolveClientConfigPath(client.configPath);

  if (opts.remove && normalizedSlug === 'resourzeus') {
    return removeAacClientConfig({
      filePath,
      clientId: client.id,
      slug: 'resourzeus',
      backup: opts.backup,
    });
  }

  const character = getCharacterBySlug(opts.characterSlug);
  if (!character) {
    throw new TypeError(`Unknown Colympus character: ${opts.characterSlug}`);
  }

  if (opts.remove) {
    const primaryRes = opts.localUrl || opts.localStdio
      ? removeLocalClientConfig({
          filePath,
          clientId: client.id,
          slug: character.slug,
          backup: opts.backup,
        })
      : removeAacClientConfig({
          filePath,
          clientId: client.id,
          slug: character.slug,
          backup: opts.backup,
        });
    if (!primaryRes.changed && !opts.filePath && client.id === 'antigravity') {
      const legacyPath = resolveClientConfigPath(LEGACY_ANTIGRAVITY_CONFIG_PATH);
      if (existsSync(legacyPath)) {
        const legacyRes = removeAacClientConfig({
          filePath: legacyPath,
          slug: character.slug,
          format: 'json',
          remoteConfigKind: 'mcpServers',
          backup: opts.backup,
        });
        if (legacyRes.changed) {
          return legacyRes;
        }
      }
    }
    return primaryRes;
  }

  if (opts.localUrl || opts.localStdio) {
    if (opts.localUrl && opts.localStdio) {
      throw new TypeError('Specify either localUrl or localStdio, not both');
    }
    if (opts.localUrl) {
      if (opts.requireEndpointChangeConfirmation && !opts.confirmEndpointChange) {
        const prevUrl = extractExistingConfiguredUrl(filePath, client.id, character.slug);
        if (prevUrl && normalizeUrlForCompare(prevUrl) !== normalizeUrlForCompare(opts.localUrl)) {
          throw new Error(
            `Endpoint changed for ${client.name} (${character.slug}) from ${prevUrl} to ${opts.localUrl}; pass --confirm-endpoint-change to approve.`,
          );
        }
      }
      return writeLocalClientConfig({
        filePath,
        clientId: client.id,
        slug: character.slug,
        name: character.name,
        localUrl: opts.localUrl,
        backup: opts.backup,
      });
    }
    return writeLocalClientConfig({
      filePath,
      clientId: client.id,
      slug: character.slug,
      name: character.name,
      command: opts.command || 'colympus-connect',
      args: opts.args || ['--serve-local', '--character', character.slug, '--stdio'],
      backup: opts.backup,
    });
  }

  if (!opts.mcpUrl) {
    throw new TypeError('mcpUrl, localUrl, or localStdio is required when adding or updating a client config');
  }

  if (client.configFormat === 'portal') {
    throw new TypeError(
      `${client.name} uses manual portal handoff (${client.configPath}) and has no local config file.`,
    );
  }

  if (opts.requireEndpointChangeConfirmation && !opts.confirmEndpointChange) {
    const prevUrl = extractExistingConfiguredUrl(filePath, client.id, character.slug);
    if (prevUrl && normalizeUrlForCompare(prevUrl) !== normalizeUrlForCompare(opts.mcpUrl)) {
      throw new Error(
        `Endpoint changed for ${client.name} (${character.slug}) from ${prevUrl} to ${opts.mcpUrl}; pass --confirm-endpoint-change to approve.`,
      );
    }
  }

  return writeAacClientConfig({
    filePath,
    clientId: client.id,
    slug: character.slug,
    name: character.name,
    mcpUrl: opts.mcpUrl,
    backup: opts.backup,
  });
}

export interface AutoWireClientOutcome {
  readonly clientId: string;
  readonly name: string;
  readonly mode: 'auto_file' | 'manual_handoff';
  readonly filePath: string | null;
  readonly changed: boolean;
  readonly manualHandoffRequired: boolean;
}

/** Auto-wires all detected writable apps from the 23-app registry (skipping portal-only apps). */
export function wireAllDetectedClients(opts: {
  characterSlug: string;
  mcpUrl: string;
  homeDir?: string;
  backup?: boolean;
  confirmEndpointChange?: boolean;
  requireEndpointChangeConfirmation?: boolean;
  detectOpts?: DetectInstalledClientsOptions;
}): AutoWireClientOutcome[] {
  const detected = detectInstalledClients({
    homeDir: opts.homeDir,
    includeMissing: false,
    ...opts.detectOpts,
  });
  const outcomes: AutoWireClientOutcome[] = [];
  for (const entry of detected) {
    if (entry.configFormat === 'portal' || !entry.configPath || entry.symlinkRefused) {
      if (entry.configFormat === 'portal') {
        outcomes.push({
          clientId: entry.id,
          name: entry.name,
          mode: 'manual_handoff',
          filePath: null,
          changed: false,
          manualHandoffRequired: true,
        });
      }
      continue;
    }
    const res = wireClientConfig({
      clientId: entry.id,
      characterSlug: opts.characterSlug,
      mcpUrl: opts.mcpUrl,
      filePath: entry.configPath,
      backup: opts.backup,
      confirmEndpointChange: opts.confirmEndpointChange,
      requireEndpointChangeConfirmation: opts.requireEndpointChangeConfirmation ?? true,
    });
    outcomes.push({
      clientId: entry.id,
      name: entry.name,
      mode: 'auto_file',
      filePath: res.filePath,
      changed: res.changed,
      manualHandoffRequired: false,
    });
  }
  return outcomes;
}

export function exportTeammatePack(opts: {
  characterSlug: string;
  mcpUrl: string;
  outDir: string;
}) {
  const character = getCharacterBySlug(opts.characterSlug);
  if (!character) {
    throw new TypeError(`Unknown Colympus character: ${opts.characterSlug}`);
  }
  const pack = buildTeammatePack({
    slug: character.slug,
    name: character.name,
    role: character.role,
    description: character.domain,
    mcpUrl: opts.mcpUrl,
    handoffTargets: [...character.handoffTargets],
  });
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const zipPath = join(outDir, `${character.slug}-teammate-pack.zip`);
  writeFileSync(zipPath, pack.zip);
  return { zipPath, pack };
}

function parseArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  return argv[idx + 1];
}

export async function runCli(argv: string[]): Promise<void> {
  const listClients = argv.includes('--list-clients') || argv.includes('--detect');
  if (listClients) {
    const clients = listSupportedAiClients();
    process.stdout.write(
      JSON.stringify(
        {
          count: AI_CLIENTS.length,
          clients: clients.map((c) => ({
            id: c.id,
            name: c.name,
            configFormat: c.configFormat,
            installed: c.installed,
            configPath: c.configPath,
            reason: c.reason,
          })),
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }

  const characterSlug = parseArgValue(argv, '--character');
  const mcpUrl = parseArgValue(argv, '--mcp-url');
  const localUrl = parseArgValue(argv, '--local-url');
  const localStdio = argv.includes('--local-stdio');
  const serveLocal = argv.includes('--serve-local');
  const stdio = argv.includes('--stdio');
  const remove = argv.includes('--remove');
  const exportDir = parseArgValue(argv, '--export-pack');
  const confirmEndpointChange = argv.includes('--confirm-endpoint-change');

  if (serveLocal) {
    if (!characterSlug) {
      process.stderr.write(
        'Usage: colympus-connect --serve-local --character <slug> [--port <port>] [--db <path>] [--stdio]\n',
      );
      process.exitCode = 2;
      return;
    }
    const character = getCharacterBySlug(characterSlug);
    if (!character) {
      throw new TypeError(`Unknown Colympus character: ${characterSlug}`);
    }
    const rawPort = parseArgValue(argv, '--port');
    if (rawPort !== undefined && !/^\d+$/.test(rawPort)) {
      throw new RangeError(`Invalid --port value: ${rawPort}`);
    }
    const port = rawPort !== undefined ? Number(rawPort) : (stdio ? 0 : DEFAULT_LOCAL_LOOPBACK_PORT);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new RangeError(`Invalid --port value: ${rawPort}`);
    }
    const handle = await startColympusLocalMcp({
      characterSlug: character.slug,
      transport: stdio ? 'stdio' : 'loopback',
      port,
      dbPath: parseArgValue(argv, '--db') ?? defaultLocalDbPath(character.slug),
      registerSignalHandlers: true,
    });
    if (handle.url) {
      process.stdout.write(`Tier 0 local MCP listening on ${handle.url}\n`);
    }
    if (handle.done) {
      await handle.done;
      await handle.close();
    }
    return;
  }

  if (!characterSlug || (!remove && !mcpUrl && !localUrl && !localStdio) || (exportDir && !mcpUrl)) {
    process.stderr.write(
      'Usage: colympus-connect --character <slug> [--mcp-url <https://.../mcp> | --local-url <http://127.0.0.1:PORT/mcp> | --local-stdio] [--client hermes|auto|<id>] [--confirm-endpoint-change] [--config-path <path>] [--export-pack <dir>] [--remove] | colympus-connect --list-clients | colympus-connect --serve-local --character <slug> [--port <port>] [--db <path>] [--stdio]\n',
    );
    process.exitCode = 2;
    return;
  }

  if (exportDir) {
    const res = exportTeammatePack({ characterSlug, mcpUrl: mcpUrl!, outDir: exportDir });
    process.stdout.write(`Wrote Teammate Pack: ${res.zipPath}\n`);
    return;
  }

  const requestedClient = (parseArgValue(argv, '--client') ?? 'hermes').trim();
  if (requestedClient === 'auto' && mcpUrl && !remove && !localUrl && !localStdio) {
    const outcomes = wireAllDetectedClients({
      characterSlug,
      mcpUrl,
      confirmEndpointChange,
      requireEndpointChangeConfirmation: true,
    });
    if (outcomes.length === 0) {
      process.stdout.write('No installed writable AI clients detected.\n');
      return;
    }
    for (const o of outcomes) {
      if (o.mode === 'manual_handoff') {
        process.stdout.write(`Manual handoff required for ${o.name} (${o.clientId})\n`);
      } else {
        const action = o.changed ? 'Updated' : 'No change for';
        process.stdout.write(`${action} ${o.filePath} (${o.clientId})\n`);
      }
    }
    return;
  }

  const res = wireClientConfig({
    clientId: requestedClient,
    characterSlug,
    mcpUrl,
    localUrl,
    localStdio,
    filePath: parseArgValue(argv, '--config-path'),
    remove,
    confirmEndpointChange,
    requireEndpointChangeConfirmation: true,
  });
  const action = res.changed ? 'Updated' : 'No change for';
  process.stdout.write(`${action} ${res.filePath} (dir: ${dirname(res.filePath)})\n`);
}
