#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Tier 5 local MCP config auto-wirer and portable Teammate Pack exporter.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  removeClientConfig,
  removeLocalClientConfig,
  writeClientConfig,
  writeLocalClientConfig,
} from '@colorado-startups/character-kit/connect';
import { buildTeammatePack } from '@colorado-startups/character-kit/pack';
import { getClient } from '@colorado-startups/character-kit/registry';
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
}

export function resolveClientConfigPath(rawConfigPath: string, homeDir = os.homedir()): string {
  if (rawConfigPath.startsWith('~/')) {
    return join(homeDir, rawConfigPath.slice(2));
  }
  return resolve(rawConfigPath);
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
    return removeClientConfig({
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
      : removeClientConfig({
          filePath,
          clientId: client.id,
          slug: character.slug,
          backup: opts.backup,
        });
    if (!primaryRes.changed && !opts.filePath && client.id === 'antigravity') {
      const legacyPath = resolveClientConfigPath(LEGACY_ANTIGRAVITY_CONFIG_PATH);
      if (existsSync(legacyPath)) {
        const legacyRes = removeClientConfig({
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

  return writeClientConfig({
    filePath,
    clientId: client.id,
    slug: character.slug,
    name: character.name,
    mcpUrl: opts.mcpUrl,
    backup: opts.backup,
  });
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
  const characterSlug = parseArgValue(argv, '--character');
  const mcpUrl = parseArgValue(argv, '--mcp-url');
  const localUrl = parseArgValue(argv, '--local-url');
  const localStdio = argv.includes('--local-stdio');
  const serveLocal = argv.includes('--serve-local');
  const stdio = argv.includes('--stdio');
  const remove = argv.includes('--remove');
  const exportDir = parseArgValue(argv, '--export-pack');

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
      'Usage: colympus-connect --character <slug> [--mcp-url <https://.../mcp> | --local-url <http://127.0.0.1:PORT/mcp> | --local-stdio] [--client hermes] [--config-path <path>] [--export-pack <dir>] [--remove] | colympus-connect --serve-local --character <slug> [--port <port>] [--db <path>] [--stdio]\n',
    );
    process.exitCode = 2;
    return;
  }

  if (exportDir) {
    const res = exportTeammatePack({ characterSlug, mcpUrl: mcpUrl!, outDir: exportDir });
    process.stdout.write(`Wrote Teammate Pack: ${res.zipPath}\n`);
    return;
  }

  const res = wireClientConfig({
    clientId: parseArgValue(argv, '--client') ?? 'hermes',
    characterSlug,
    mcpUrl,
    localUrl,
    localStdio,
    filePath: parseArgValue(argv, '--config-path'),
    remove,
  });
  const action = res.changed ? 'Updated' : 'No change for';
  process.stdout.write(`${action} ${res.filePath} (dir: ${dirname(res.filePath)})\n`);
}
