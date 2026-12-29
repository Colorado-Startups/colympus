#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Tier 5 local MCP config auto-wirer and portable Teammate Pack exporter.

import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { removeClientConfig, writeClientConfig } from '@colorado-startups/character-kit/connect';
import { buildTeammatePack } from '@colorado-startups/character-kit/pack';
import { getClient } from '@colorado-startups/character-kit/registry';
import { getCharacterBySlug } from '../roster/index.ts';

export interface WireOptions {
  clientId?: string;
  characterSlug: string;
  mcpUrl?: string;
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
    return removeClientConfig({
      filePath,
      clientId: client.id,
      slug: character.slug,
      backup: opts.backup,
    });
  }

  if (!opts.mcpUrl) {
    throw new TypeError('mcpUrl is required when adding or updating a client config');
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

export function runCli(argv: string[]): void {
  const characterSlug = parseArgValue(argv, '--character');
  const mcpUrl = parseArgValue(argv, '--mcp-url');
  const remove = argv.includes('--remove');
  const exportDir = parseArgValue(argv, '--export-pack');
  if (!characterSlug || (!remove && !mcpUrl) || (exportDir && !mcpUrl)) {
    process.stderr.write(
      'Usage: colympus-connect --character <slug> [--mcp-url <https://.../mcp>] [--client hermes] [--config-path <path>] [--export-pack <dir>] [--remove]\n',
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
    filePath: parseArgValue(argv, '--config-path'),
    remove,
  });
  const action = res.changed ? 'Updated' : 'No change for';
  process.stdout.write(`${action} ${res.filePath} (dir: ${dirname(res.filePath)})\n`);
}
