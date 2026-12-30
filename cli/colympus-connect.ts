#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Tier 5 local MCP config auto-wirer (23 apps via @colorado-startups/ai-application-connectors)
// and portable Teammate Pack exporter.

import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  detectInstalledClients,
  removeClientConfig as removeAacClientConfig,
  resolveClientConfigPath as resolveAacClientConfigPath,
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
import {
  assertSafePublicUrl,
  buildTeammatePack,
  buildZip,
  type ZipEntry,
} from '@colorado-startups/character-kit/pack';
import {
  CHARACTERS,
  getCharacterBySlug,
  type CharacterDefinition,
} from '../roster/index.ts';
import { startColympusLocalMcp } from '../runtime/local-mcp.ts';
import { hasUnsafeUrlChars, isBlockedHostname } from '../ui/src-ts/url-safety.ts';

export const DEFAULT_LOCAL_LOOPBACK_PORT = 8787;
export const TEAM_PACK_FILE_NAME = 'colympus-team-pack.zip';
export const TEAM_PACK_SCHEMA_VERSION = 'colorado-startups.team-pack/v1';
const COMPOSITION_SCHEMA_VERSION = 'colorado-startups.composition/v1';
const MAX_MANIFEST_BYTES = 1_048_576;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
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

function extractYamlMappingKey(trimmed: string): { key: string; rest: string } | null {
  if (!trimmed || trimmed.startsWith('#')) return null;
  if (trimmed.startsWith('"')) {
    let esc = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i]!;
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        continue;
      }
      if (ch === '"') {
        let j = i + 1;
        while (j < trimmed.length && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
        if (trimmed[j] !== ':') return null;
        if (j + 1 < trimmed.length && trimmed[j + 1] !== ' ' && trimmed[j + 1] !== '\t') return null;
        try {
          const key = JSON.parse(trimmed.slice(0, i + 1)) as unknown;
          if (typeof key !== 'string') return null;
          return { key, rest: trimmed.slice(j + 1) };
        } catch {
          return null;
        }
      }
    }
    return null;
  }
  if (trimmed.startsWith('\'')) {
    for (let i = 1; i < trimmed.length; i += 1) {
      if (trimmed[i] === '\'') {
        if (trimmed[i + 1] === '\'') {
          i += 1;
          continue;
        }
        let j = i + 1;
        while (j < trimmed.length && (trimmed[j] === ' ' || trimmed[j] === '\t')) j += 1;
        if (trimmed[j] !== ':') return null;
        if (j + 1 < trimmed.length && trimmed[j + 1] !== ' ' && trimmed[j + 1] !== '\t') return null;
        return { key: trimmed.slice(1, i).replaceAll('\'\'', '\''), rest: trimmed.slice(j + 1) };
      }
    }
    return null;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === ':' && (i + 1 === trimmed.length || trimmed[i + 1] === ' ' || trimmed[i + 1] === '\t')) {
      const key = trimmed.slice(0, i).trim();
      return key ? { key, rest: trimmed.slice(i + 1) } : null;
    }
  }
  return null;
}

function assertNoDuplicateJsonKeys(rawJson: string): void {
  type Frame = { kind: 'object'; keys: Set<string>; expectingKey: boolean } | { kind: 'array' };
  const stack: Frame[] = [];
  for (let i = 0; i < rawJson.length; i += 1) {
    const ch = rawJson[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') continue;
    if (ch === '{') {
      stack.push({ kind: 'object', keys: new Set(), expectingKey: true });
      continue;
    }
    if (ch === '}') {
      if (stack.length > 0 && stack[stack.length - 1]!.kind === 'object') stack.pop();
      continue;
    }
    if (ch === '[') {
      stack.push({ kind: 'array' });
      continue;
    }
    if (ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1]!.kind === 'array') stack.pop();
      continue;
    }
    if (ch === ',') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') top.expectingKey = true;
      continue;
    }
    if (ch === ':') {
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object') top.expectingKey = false;
      continue;
    }
    if (ch === '"') {
      const start = i;
      let esc = false;
      i += 1;
      while (i < rawJson.length) {
        const sc = rawJson[i]!;
        if (esc) {
          esc = false;
        } else if (sc === '\\') {
          esc = true;
        } else if (sc === '"') {
          break;
        }
        i += 1;
      }
      const top = stack[stack.length - 1];
      if (top && top.kind === 'object' && top.expectingKey && i < rawJson.length) {
        const key = JSON.parse(rawJson.slice(start, i + 1)) as string;
        if (top.keys.has(key)) {
          throw new TypeError(`Duplicate JSON key in manifest: ${key}`);
        }
        top.keys.add(key);
        top.expectingKey = false;
      }
    }
  }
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
      const pair = extractYamlMappingKey(trimmed);
      if (!inEntry && pair?.key === slug) {
        inEntry = true;
        entryIndent = indent;
        continue;
      }
      if (inEntry) {
        if (trimmed && !trimmed.startsWith('#') && indent <= entryIndent) {
          inEntry = pair?.key === slug;
          entryIndent = indent;
          continue;
        }
        if (pair && (pair.key === 'url' || pair.key === 'uri')) {
          const value = unquoteScalar(pair.rest);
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

export interface HeroManifestEntry {
  readonly slug: string;
  readonly name: string;
  readonly mcpUrl: string;
  readonly character: CharacterDefinition;
}

export interface ParsedHeroManifest {
  readonly format: 'slug-map' | 'composition-v1';
  readonly entries: readonly HeroManifestEntry[];
  readonly compositionManifest?: Record<string, unknown>;
}

export interface BatchWireOutcome {
  readonly clientId: string;
  readonly name: string;
  readonly mode: 'auto_file' | 'manual_handoff';
  readonly filePath: string | null;
  readonly changed: boolean;
  readonly backupPath: string | null;
  readonly wiredSlugs: readonly string[];
  readonly manualHandoffRequired: boolean;
}

export interface BatchRemoveOutcome {
  readonly clientId: string;
  readonly name: string;
  readonly mode: 'auto_file' | 'manual_handoff';
  readonly filePath: string | null;
  readonly changed: boolean;
  readonly backupPath: string | null;
  readonly removedSlugs: readonly string[];
  readonly manualHandoffRequired: boolean;
}

export interface TeamPackResult {
  readonly fileName: typeof TEAM_PACK_FILE_NAME;
  readonly manifest: Record<string, unknown>;
  readonly entries: ZipEntry[];
  readonly zip: Uint8Array;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/** Strict HTTPS/public/non-PRC URL validator for batch manifests and team packs. */
export function validateManifestHttpsUrl(rawUrl: unknown, label: string): string {
  if (typeof rawUrl !== 'string') {
    throw new TypeError(`${label} must be an https:// URL string`);
  }
  const clean = rawUrl.trim();
  if (!clean) {
    throw new TypeError(`${label} must be a non-empty https:// URL`);
  }
  if (hasUnpairedSurrogate(clean)) {
    throw new TypeError(`${label} contains unpaired UTF-16 surrogates`);
  }
  if (hasUnsafeUrlChars(clean)) {
    throw new TypeError(`${label} contains whitespace or unsafe characters`);
  }
  const parsed = assertSafePublicUrl(clean, label);
  const blockedReason = isBlockedHostname(parsed.hostname);
  if (blockedReason) {
    throw new TypeError(`${label}: ${blockedReason}`);
  }
  return parsed.toString();
}

function resolveValidatedHeroEntry(rawSlug: unknown, rawUrl: unknown, label: string): HeroManifestEntry {
  if (typeof rawSlug !== 'string') {
    throw new TypeError(`${label} slug must be a string`);
  }
  const trimmed = rawSlug.trim();
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) {
    throw new TypeError(`Invalid Hero Agent slug in manifest: ${String(rawSlug)}`);
  }
  const slug = trimmed.toLowerCase();
  if (FORBIDDEN_KEYS.has(slug)) {
    throw new TypeError(`Invalid Hero Agent slug in manifest: ${String(rawSlug)}`);
  }
  const character = getCharacterBySlug(slug);
  if (!character) {
    throw new TypeError(`Unknown Colympus character in manifest: ${slug}`);
  }
  const mcpUrl = validateManifestHttpsUrl(rawUrl, label);
  return {
    slug: character.slug,
    name: character.name,
    mcpUrl,
    character,
  };
}

/** Parses either a `slug -> https://.../mcp` map or a CO-1 `composition.json` manifest. */
export function parseHeroManifest(raw: unknown): ParsedHeroManifest {
  if (!isPlainObject(raw)) {
    throw new TypeError('Manifest root must be a JSON object');
  }

  if (Object.hasOwn(raw, 'schemaVersion') || Object.hasOwn(raw, 'workers')) {
    if (raw.schemaVersion !== COMPOSITION_SCHEMA_VERSION) {
      throw new TypeError(
        `Unsupported composition manifest schemaVersion: ${String(raw.schemaVersion)} (expected ${COMPOSITION_SCHEMA_VERSION})`,
      );
    }
    if (!Array.isArray(raw.workers) || raw.workers.length === 0) {
      throw new TypeError('Composition manifest workers must be a non-empty array');
    }
    if (raw.webseidon !== undefined) {
      if (!isPlainObject(raw.webseidon)) {
        throw new TypeError('Composition manifest webseidon must be an object');
      }
      if (raw.webseidon.siteUrl !== undefined) {
        validateManifestHttpsUrl(raw.webseidon.siteUrl, 'webseidon.siteUrl');
      }
    }

    const seen = new Set<string>();
    const entries: HeroManifestEntry[] = [];
    for (let i = 0; i < raw.workers.length; i += 1) {
      const worker = raw.workers[i];
      if (!isPlainObject(worker)) {
        throw new TypeError(`workers[${i}] must be an object`);
      }
      const entry = resolveValidatedHeroEntry(worker.slug, worker.mcpUrl, `workers[${i}].mcpUrl`);
      if (worker.agentCardUrl !== undefined) {
        validateManifestHttpsUrl(worker.agentCardUrl, `workers[${i}].agentCardUrl`);
      }
      if (seen.has(entry.slug)) {
        throw new TypeError(`Duplicate Hero Agent slug in manifest: ${entry.slug}`);
      }
      seen.add(entry.slug);
      entries.push(entry);
    }
    entries.sort((a, b) => compareAscii(a.slug, b.slug));
    return {
      format: 'composition-v1',
      entries,
      compositionManifest: raw,
    };
  }

  const pairs = Object.entries(raw);
  if (pairs.length === 0) {
    throw new TypeError('Manifest must define at least one Hero Agent entry');
  }
  const seen = new Set<string>();
  const entries: HeroManifestEntry[] = [];
  for (const [rawSlug, rawUrl] of pairs) {
    const entry = resolveValidatedHeroEntry(rawSlug, rawUrl, rawSlug.trim() || 'manifest');
    if (seen.has(entry.slug)) {
      throw new TypeError(`Duplicate Hero Agent slug in manifest: ${entry.slug}`);
    }
    seen.add(entry.slug);
    entries.push(entry);
  }
  entries.sort((a, b) => compareAscii(a.slug, b.slug));
  return {
    format: 'slug-map',
    entries,
  };
}

function isParsedHeroManifest(value: unknown): value is ParsedHeroManifest {
  if (!isPlainObject(value)) return false;
  return (
    (value.format === 'slug-map' || value.format === 'composition-v1') &&
    Array.isArray(value.entries)
  );
}

function normalizeParsedManifest(input: ParsedHeroManifest | Record<string, unknown>): ParsedHeroManifest {
  if (!isParsedHeroManifest(input)) {
    return parseHeroManifest(input);
  }
  if (input.entries.length === 0) {
    throw new TypeError('Manifest must define at least one Hero Agent entry');
  }
  const seen = new Set<string>();
  const entries: HeroManifestEntry[] = [];
  for (let i = 0; i < input.entries.length; i += 1) {
    const item = input.entries[i];
    if (!isPlainObject(item)) {
      throw new TypeError(`entries[${i}] must be an object`);
    }
    const entry = resolveValidatedHeroEntry(item.slug, item.mcpUrl, `entries[${i}].mcpUrl`);
    if (seen.has(entry.slug)) {
      throw new TypeError(`Duplicate Hero Agent slug in manifest: ${entry.slug}`);
    }
    seen.add(entry.slug);
    entries.push(entry);
  }
  entries.sort((a, b) => compareAscii(a.slug, b.slug));
  if (input.format === 'composition-v1' && input.compositionManifest !== undefined) {
    if (!isPlainObject(input.compositionManifest)) {
      throw new TypeError('compositionManifest must be an object');
    }
    parseHeroManifest(input.compositionManifest);
    return {
      format: 'composition-v1',
      entries,
      compositionManifest: input.compositionManifest,
    };
  }
  return {
    format: input.format,
    entries,
  };
}

export function readHeroManifest(manifestPath: string): ParsedHeroManifest {
  if (typeof manifestPath !== 'string' || !manifestPath.trim() || manifestPath.includes('\0')) {
    throw new TypeError('manifestPath must be a non-empty file path');
  }
  const resolved = resolve(manifestPath);
  const st = statSync(resolved);
  if (!st.isFile()) {
    throw new TypeError(`Manifest path must be a regular file: ${resolved}`);
  }
  if (st.size === 0) {
    throw new TypeError(`Manifest file is empty: ${resolved}`);
  }
  if (st.size > MAX_MANIFEST_BYTES) {
    throw new RangeError(`Manifest file exceeds ${MAX_MANIFEST_BYTES} bytes: ${resolved}`);
  }
  const buf = readFileSync(resolved);
  if (buf.byteLength === 0) {
    throw new TypeError(`Manifest file is empty: ${resolved}`);
  }
  if (buf.byteLength > MAX_MANIFEST_BYTES) {
    throw new RangeError(`Manifest file exceeds ${MAX_MANIFEST_BYTES} bytes: ${resolved}`);
  }
  const rawText = buf.toString('utf8');
  assertNoDuplicateJsonKeys(rawText);
  const parsedJson = JSON.parse(rawText) as unknown;
  return parseHeroManifest(parsedJson);
}

interface WritableTargetSpec {
  readonly clientId: string;
  readonly name: string;
  readonly filePath: string;
  readonly isLegacy?: boolean;
}

function resolveBatchTargets(opts: {
  clientId?: string;
  filePath?: string;
  homeDir?: string;
  detectOpts?: DetectInstalledClientsOptions;
  includeLegacyAntigravity?: boolean;
}): {
  writable: WritableTargetSpec[];
  manual: Array<{ clientId: string; name: string }>;
} {
  const requestedClient = (opts.clientId || 'hermes').trim();
  const writable: WritableTargetSpec[] = [];
  const manual: Array<{ clientId: string; name: string }> = [];
  const seenPaths = new Set<string>();

  const pushLegacyIfPresent = () => {
    if (!opts.includeLegacyAntigravity || opts.filePath) return;
    const legacyPath = resolveClientConfigPath(LEGACY_ANTIGRAVITY_CONFIG_PATH, opts.homeDir);
    if (seenPaths.has(legacyPath)) return;
    if (existsSync(legacyPath)) {
      seenPaths.add(legacyPath);
      writable.push({
        clientId: 'antigravity',
        name: 'Antigravity (legacy)',
        filePath: legacyPath,
        isLegacy: true,
      });
    }
  };

  if (requestedClient === 'auto') {
    if (opts.filePath) {
      throw new TypeError('--config-path cannot be combined with --client auto');
    }
    const detected = detectInstalledClients({
      homeDir: opts.homeDir,
      includeMissing: false,
      ...opts.detectOpts,
    });
    for (const entry of detected) {
      if (entry.configFormat === 'portal') {
        manual.push({ clientId: entry.id, name: entry.name });
        continue;
      }
      if (!entry.configPath || entry.symlinkRefused) continue;
      if (!seenPaths.has(entry.configPath)) {
        seenPaths.add(entry.configPath);
        writable.push({
          clientId: entry.id,
          name: entry.name,
          filePath: entry.configPath,
        });
      }
    }
    pushLegacyIfPresent();
    return { writable, manual };
  }

  const client = getClient(requestedClient);
  if (!client) {
    throw new TypeError(`Unknown AI host client: ${requestedClient}`);
  }
  if (client.configFormat === 'portal') {
    throw new TypeError(
      `${client.name} uses manual portal handoff (${client.configPath}) and has no local config file.`,
    );
  }
  const resolvedClientId = requestedClient.toLowerCase() === 'claude-code' ? 'claude-code' : client.id;
  const targetPath = opts.filePath
    ? resolve(opts.filePath)
    : (resolveAacClientConfigPath(requestedClient, { homeDir: opts.homeDir }) ??
      resolveClientConfigPath(client.configPath, opts.homeDir));
  seenPaths.add(targetPath);
  writable.push({
    clientId: resolvedClientId,
    name: client.name,
    filePath: targetPath,
  });
  if (client.id === 'antigravity') {
    pushLegacyIfPresent();
  }
  return { writable, manual };
}

/** Fail-closed batch wiring from a slug-map or CO-1 composition.json manifest.
 *  Validates every entry and target before writing any file; creates at most one .bak per file per run. */
export function wireManifestClients(opts: {
  manifestPath?: string;
  manifest?: ParsedHeroManifest | Record<string, unknown>;
  clientId?: string;
  filePath?: string;
  homeDir?: string;
  backup?: boolean;
  confirmEndpointChange?: boolean;
  requireEndpointChangeConfirmation?: boolean;
  detectOpts?: DetectInstalledClientsOptions;
}): BatchWireOutcome[] {
  const parsed = opts.manifestPath
    ? readHeroManifest(opts.manifestPath)
    : opts.manifest !== undefined
      ? normalizeParsedManifest(opts.manifest)
      : (() => {
          throw new TypeError('Either manifestPath or manifest is required');
        })();

  const { writable, manual } = resolveBatchTargets({
    clientId: opts.clientId,
    filePath: opts.filePath,
    homeDir: opts.homeDir,
    detectOpts: opts.detectOpts,
  });

  const requireConfirm = opts.requireEndpointChangeConfirmation ?? true;
  const existedBefore = new Map<string, boolean>();

  // Pre-flight across ALL writable targets and ALL manifest entries before mutating disk.
  for (const target of writable) {
    for (const entry of parsed.entries) {
      writeAacClientConfig({
        filePath: target.filePath,
        clientId: target.clientId,
        slug: entry.slug,
        name: entry.name,
        mcpUrl: entry.mcpUrl,
        dryRun: true,
      });
      if (requireConfirm && !opts.confirmEndpointChange) {
        const prevUrl = extractExistingConfiguredUrl(target.filePath, target.clientId, entry.slug);
        if (prevUrl && normalizeUrlForCompare(prevUrl) !== normalizeUrlForCompare(entry.mcpUrl)) {
          throw new Error(
            `Endpoint changed for ${target.name} (${entry.slug}) from ${prevUrl} to ${entry.mcpUrl}; pass --confirm-endpoint-change to approve.`,
          );
        }
      }
    }
    existedBefore.set(target.filePath, existsSync(target.filePath));
  }

  const backedUpFiles = new Set<string>();
  for (const [fp, existed] of existedBefore) {
    if (!existed) {
      backedUpFiles.add(fp);
    }
  }

  const outcomes: BatchWireOutcome[] = [];
  const wiredSlugs = parsed.entries.map((entry) => entry.slug);
  for (const target of writable) {
    let anyChanged = false;
    let targetBackupPath: string | null = null;
    for (const entry of parsed.entries) {
      const allowBackup = opts.backup !== false && !backedUpFiles.has(target.filePath);
      const res = writeAacClientConfig({
        filePath: target.filePath,
        clientId: target.clientId,
        slug: entry.slug,
        name: entry.name,
        mcpUrl: entry.mcpUrl,
        backup: allowBackup,
      });
      if (res.backupPath) {
        backedUpFiles.add(target.filePath);
        targetBackupPath = res.backupPath;
      }
      if (res.changed) {
        anyChanged = true;
      }
    }
    outcomes.push({
      clientId: target.clientId,
      name: target.name,
      mode: 'auto_file',
      filePath: target.filePath,
      changed: anyChanged,
      backupPath: targetBackupPath,
      wiredSlugs,
      manualHandoffRequired: false,
    });
  }

  for (const entry of manual) {
    outcomes.push({
      clientId: entry.clientId,
      name: entry.name,
      mode: 'manual_handoff',
      filePath: null,
      changed: false,
      backupPath: null,
      wiredSlugs: [],
      manualHandoffRequired: true,
    });
  }

  return outcomes;
}

/** Fail-closed batch removal for `--all --remove` or `--manifest <path> --remove`.
 *  Preserves non-Colympus MCP servers and creates at most one .bak per target file per run. */
export function removeBatchClients(opts: {
  all?: boolean;
  manifestPath?: string;
  slugs?: readonly string[];
  clientId?: string;
  filePath?: string;
  homeDir?: string;
  backup?: boolean;
  detectOpts?: DetectInstalledClientsOptions;
}): BatchRemoveOutcome[] {
  let targetSlugs: string[];
  if (opts.all) {
    targetSlugs = [...CHARACTERS.map((c) => c.slug), 'resourzeus'];
  } else if (opts.manifestPath) {
    targetSlugs = readHeroManifest(opts.manifestPath).entries.map((entry) => entry.slug);
  } else if (opts.slugs && opts.slugs.length > 0) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rawSlug of opts.slugs) {
      const clean = String(rawSlug || '').trim().toLowerCase();
      if (!clean || FORBIDDEN_KEYS.has(clean)) {
        throw new TypeError(`Invalid Colympus slug for removal: ${String(rawSlug)}`);
      }
      if (clean !== 'resourzeus' && !getCharacterBySlug(clean)) {
        throw new TypeError(`Unknown Colympus character: ${clean}`);
      }
      if (!seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    out.sort(compareAscii);
    targetSlugs = out;
  } else {
    throw new TypeError('Specify all, manifestPath, or slugs for batch removal');
  }

  const { writable, manual } = resolveBatchTargets({
    clientId: opts.clientId,
    filePath: opts.filePath,
    homeDir: opts.homeDir,
    detectOpts: opts.detectOpts,
    includeLegacyAntigravity: true,
  });

  // Pre-flight symlink and parseability checks across ALL targets and ALL slugs before mutating any file.
  for (const target of writable) {
    for (const slug of targetSlugs) {
      if (target.isLegacy) {
        removeAacClientConfig({
          filePath: target.filePath,
          slug,
          format: 'json',
          remoteConfigKind: 'mcpServers',
          dryRun: true,
        });
      } else {
        removeAacClientConfig({
          filePath: target.filePath,
          clientId: target.clientId,
          slug,
          dryRun: true,
        });
      }
    }
  }

  const backedUpFiles = new Set<string>();
  const outcomes: BatchRemoveOutcome[] = [];
  for (const target of writable) {
    let anyChanged = false;
    let targetBackupPath: string | null = null;
    const removedSlugs: string[] = [];
    for (const slug of targetSlugs) {
      const allowBackup = opts.backup !== false && !backedUpFiles.has(target.filePath);
      const res = target.isLegacy
        ? removeAacClientConfig({
            filePath: target.filePath,
            slug,
            format: 'json',
            remoteConfigKind: 'mcpServers',
            backup: allowBackup,
          })
        : removeAacClientConfig({
            filePath: target.filePath,
            clientId: target.clientId,
            slug,
            backup: allowBackup,
          });
      if (res.backupPath) {
        backedUpFiles.add(target.filePath);
        targetBackupPath = res.backupPath;
      }
      if (res.changed) {
        anyChanged = true;
        removedSlugs.push(slug);
      }
    }
    outcomes.push({
      clientId: target.clientId,
      name: target.name,
      mode: 'auto_file',
      filePath: target.filePath,
      changed: anyChanged,
      backupPath: targetBackupPath,
      removedSlugs,
      manualHandoffRequired: false,
    });
  }

  for (const entry of manual) {
    outcomes.push({
      clientId: entry.clientId,
      name: entry.name,
      mode: 'manual_handoff',
      filePath: null,
      changed: false,
      backupPath: null,
      removedSlugs: [],
      manualHandoffRequired: true,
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

/** Builds a deterministic multi-Hero Teammate Pack ZIP (`colympus-team-pack.zip`). */
export function buildTeamPack(input: ParsedHeroManifest | Record<string, unknown>): TeamPackResult {
  const parsed = normalizeParsedManifest(input);
  const urls: Record<string, string> = {};
  const heroes = parsed.entries.map((entry) => {
    urls[entry.slug] = entry.mcpUrl;
    return {
      slug: entry.slug,
      name: entry.character.name,
      role: entry.character.role,
      mcpUrl: entry.mcpUrl,
      skillPath: `heroes/${entry.slug}/SKILL.md`,
      agentCardPath: `heroes/${entry.slug}/agent-card.json`,
      recipesPath: `heroes/${entry.slug}/mcp-recipes.json`,
    };
  });

  const teamManifest: Record<string, unknown> = {
    schemaVersion: TEAM_PACK_SCHEMA_VERSION,
    sourceFormat: parsed.format,
    heroes,
    urls,
  };

  const heroRows = parsed.entries.map(
    (entry) => `| \`${entry.slug}\` | ${entry.character.name} | ${entry.character.role} | \`${entry.mcpUrl}\` |`,
  );
  const includedFiles = [
    '- `team-manifest.json`: Combined schema manifest for all bundled Hero Agents.',
    '- `urls.json`: Clean `slug -> mcpUrl` map ready for `colympus-connect --manifest urls.json --client hermes`.',
    ...(parsed.format === 'composition-v1' && parsed.compositionManifest
      ? ['- `composition.json`: Original CO-1 cross-character composition manifest.']
      : []),
    '- `heroes/<slug>/`: Per-hero `README.md`, `SKILL.md`, `agent-card.json` (A2A v1.0), and `mcp-recipes.json`.',
  ];
  const readmeMd = [
    '# Colympus Team Pack',
    '',
    'Portable multi-Hero Teammate Pack for non-PRC MCP hosts.',
    '',
    '## Included Hero Agents',
    '',
    '| Slug | Name | Role | MCP URL |',
    '| --- | --- | --- | --- |',
    ...heroRows,
    '',
    '## Included Files',
    '',
    ...includedFiles,
    '',
    '## Quick Wire',
    '',
    '```bash',
    'colympus-connect --manifest urls.json --client hermes',
    '```',
    '',
  ].join('\n');

  const entries: ZipEntry[] = [
    { path: 'README.md', content: readmeMd },
    { path: 'team-manifest.json', content: `${JSON.stringify(teamManifest, null, 2)}\n` },
    { path: 'urls.json', content: `${JSON.stringify(urls, null, 2)}\n` },
  ];

  if (parsed.format === 'composition-v1' && parsed.compositionManifest) {
    entries.push({
      path: 'composition.json',
      content: `${JSON.stringify(parsed.compositionManifest, null, 2)}\n`,
    });
  }

  for (const entry of parsed.entries) {
    const heroPack = buildTeammatePack({
      slug: entry.slug,
      name: entry.character.name,
      role: entry.character.role,
      description: entry.character.domain,
      mcpUrl: entry.mcpUrl,
      handoffTargets: [...entry.character.handoffTargets],
    });
    for (const heroEntry of heroPack.entries) {
      entries.push({
        path: `heroes/${entry.slug}/${heroEntry.path}`,
        content: heroEntry.content,
      });
    }
  }

  const zip = buildZip(entries);
  return {
    fileName: TEAM_PACK_FILE_NAME,
    manifest: teamManifest,
    entries,
    zip,
  };
}

/** Validates manifest fail-closed and writes deterministic `colympus-team-pack.zip` into `outDir`. */
export function exportTeamPack(opts: {
  manifestPath: string;
  outDir: string;
}): { zipPath: string; pack: TeamPackResult } {
  const parsed = readHeroManifest(opts.manifestPath);
  const pack = buildTeamPack(parsed);
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const zipPath = join(outDir, TEAM_PACK_FILE_NAME);
  try {
    const st = lstatSync(zipPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link at export path: ${zipPath}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
      throw err;
    }
  }
  writeFileSync(zipPath, pack.zip);
  return { zipPath, pack };
}

function parseArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx === -1) return undefined;
  const next = argv[idx + 1];
  if (next === undefined || next.startsWith('--')) return undefined;
  return next;
}

const CLI_USAGE =
  'Usage: colympus-connect --character <slug> [--mcp-url <https://.../mcp> | --local-url <http://127.0.0.1:PORT/mcp> | --local-stdio] [--client hermes|auto|<id>] [--confirm-endpoint-change] [--config-path <path>] [--export-pack <dir>] [--remove] | colympus-connect --manifest <path> [--client hermes|auto|<id>] [--confirm-endpoint-change] [--config-path <path>] [--export-pack <dir> | --remove] | colympus-connect --all --remove [--client hermes|auto|<id>] [--config-path <path>] | colympus-connect --list-clients | colympus-connect --serve-local --character <slug> [--port <port>] [--db <path>] [--stdio]\n';

const VALUE_FLAGS = [
  '--character',
  '--manifest',
  '--mcp-url',
  '--local-url',
  '--client',
  '--config-path',
  '--export-pack',
  '--port',
  '--db',
] as const;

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

  for (const flag of VALUE_FLAGS) {
    if (argv.includes(flag) && parseArgValue(argv, flag) === undefined) {
      process.stderr.write(CLI_USAGE);
      process.exitCode = 2;
      return;
    }
  }

  const characterSlug = parseArgValue(argv, '--character');
  const manifestPath = parseArgValue(argv, '--manifest');
  const allFlag = argv.includes('--all');
  const hasManifestFlag = argv.includes('--manifest');
  const mcpUrl = parseArgValue(argv, '--mcp-url');
  const localUrl = parseArgValue(argv, '--local-url');
  const localStdio = argv.includes('--local-stdio');
  const serveLocal = argv.includes('--serve-local');
  const stdio = argv.includes('--stdio');
  const remove = argv.includes('--remove');
  const exportDir = parseArgValue(argv, '--export-pack');
  const confirmEndpointChange = argv.includes('--confirm-endpoint-change');
  const requestedClient = (parseArgValue(argv, '--client') ?? 'hermes').trim();
  const configPath = parseArgValue(argv, '--config-path');

  if (serveLocal) {
    if (!characterSlug || hasManifestFlag || allFlag) {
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

  if (hasManifestFlag && !manifestPath) {
    process.stderr.write(CLI_USAGE);
    process.exitCode = 2;
    return;
  }

  const selectorCount = [Boolean(characterSlug), Boolean(manifestPath), allFlag].filter(Boolean).length;
  if (selectorCount !== 1) {
    process.stderr.write(CLI_USAGE);
    process.exitCode = 2;
    return;
  }

  if (allFlag) {
    if (!remove || mcpUrl || localUrl || localStdio || exportDir) {
      process.stderr.write(CLI_USAGE);
      process.exitCode = 2;
      return;
    }
    const outcomes = removeBatchClients({
      all: true,
      clientId: requestedClient,
      filePath: configPath,
    });
    if (outcomes.length === 0) {
      process.stdout.write('No installed writable AI clients detected.\n');
      return;
    }
    for (const o of outcomes) {
      if (o.mode === 'manual_handoff') {
        process.stdout.write(`Manual handoff required for ${o.name} (${o.clientId})\n`);
      } else if (o.changed) {
        process.stdout.write(`Removed ${o.removedSlugs.length} Colympus entries from ${o.filePath} (${o.clientId})\n`);
      } else {
        process.stdout.write(`No change for ${o.filePath} (${o.clientId})\n`);
      }
    }
    return;
  }

  if (manifestPath) {
    if (mcpUrl || localUrl || localStdio || (exportDir && remove) || (argv.includes('--export-pack') && !exportDir)) {
      process.stderr.write(CLI_USAGE);
      process.exitCode = 2;
      return;
    }
    if (exportDir) {
      const res = exportTeamPack({ manifestPath, outDir: exportDir });
      process.stdout.write(`Wrote Team Pack: ${res.zipPath}\n`);
      return;
    }
    if (remove) {
      const outcomes = removeBatchClients({
        manifestPath,
        clientId: requestedClient,
        filePath: configPath,
      });
      if (outcomes.length === 0) {
        process.stdout.write('No installed writable AI clients detected.\n');
        return;
      }
      for (const o of outcomes) {
        if (o.mode === 'manual_handoff') {
          process.stdout.write(`Manual handoff required for ${o.name} (${o.clientId})\n`);
        } else if (o.changed) {
          process.stdout.write(`Removed ${o.removedSlugs.length} Colympus entries from ${o.filePath} (${o.clientId})\n`);
        } else {
          process.stdout.write(`No change for ${o.filePath} (${o.clientId})\n`);
        }
      }
      return;
    }
    const outcomes = wireManifestClients({
      manifestPath,
      clientId: requestedClient,
      filePath: configPath,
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
        process.stdout.write(`${action} ${o.filePath} (${o.clientId}, ${o.wiredSlugs.length} heroes)\n`);
      }
    }
    return;
  }

  if (!characterSlug || (!remove && !mcpUrl && !localUrl && !localStdio) || (exportDir && !mcpUrl)) {
    process.stderr.write(CLI_USAGE);
    process.exitCode = 2;
    return;
  }

  if (exportDir) {
    const res = exportTeammatePack({ characterSlug, mcpUrl: mcpUrl!, outDir: exportDir });
    process.stdout.write(`Wrote Teammate Pack: ${res.zipPath}\n`);
    return;
  }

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
    filePath: configPath,
    remove,
    confirmEndpointChange,
    requireEndpointChangeConfirmation: true,
  });
  const action = res.changed ? 'Updated' : 'No change for';
  process.stdout.write(`${action} ${res.filePath} (dir: ${dirname(res.filePath)})\n`);
}
