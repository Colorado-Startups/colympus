// SPDX-License-Identifier: Apache-2.0
// Deterministically generates desktop-linux/src-tauri/src/ai_clients_generated.rs
// from @colorado-startups/ai-application-connectors/registry (schema 1.2.0).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_CLIENTS,
  type AiClientEntry,
} from '@colorado-startups/ai-application-connectors/registry';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TARGET_FILE = join(
  ROOT,
  'desktop-linux',
  'src-tauri',
  'src',
  'ai_clients_generated.rs',
);

const FORMAT_MAP: Record<string, string> = {
  json: 'Json',
  toml: 'Toml',
  yaml: 'Yaml',
  portal: 'Portal',
};

const KIND_MAP: Record<string, string> = {
  hermesYaml: 'McpServersYaml',
  gooseYaml: 'ExtensionsYaml',
  mcpServers: 'McpServers',
  openclawMcp: 'NestedMcpServers',
  opencodeMcp: 'RemoteMcpObject',
  clineStreamableHttp: 'StreamableHttpMcpServers',
  zedContextServers: 'ContextServers',
  anythingllmMcp: 'StreamableMcpServers',
  geminiHttpUrl: 'HttpUrlMcpServers',
  windsurfServerUrl: 'ServerUrlMcpServers',
  vscodeServers: 'HttpServers',
  mcpServersHttp: 'HttpMcpServers',
  tomlMcpServers: 'TomlMcpServers',
  vibeTomlArray: 'TomlMcpServersArray',
};

function toHomeRel(raw: string | null | undefined, os: 'darwin' | 'linux' | 'win32'): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replaceAll('\\', '/');
  if (!normalized) return null;
  if (os === 'darwin') {
    return normalized.startsWith('~/') ? normalized.slice(2) : null;
  }
  if (os === 'linux') {
    if (normalized.startsWith('~/')) return normalized.slice(2);
    if (normalized.startsWith('$XDG_CONFIG_HOME/')) {
      return `.config/${normalized.slice('$XDG_CONFIG_HOME/'.length)}`;
    }
    if (normalized.startsWith('$XDG_DATA_HOME/')) {
      return `.local/share/${normalized.slice('$XDG_DATA_HOME/'.length)}`;
    }
    return null;
  }
  if (normalized.startsWith('%USERPROFILE%/')) {
    return normalized.slice('%USERPROFILE%/'.length);
  }
  if (normalized.startsWith('%APPDATA%/')) {
    return `AppData/Roaming/${normalized.slice('%APPDATA%/'.length)}`;
  }
  return null;
}

function fmtOptStr(val: string | null): string {
  return val === null ? 'None' : `Some(${JSON.stringify(val)})`;
}

export function renderRustAiClientTargets(
  clients: readonly AiClientEntry[] = AI_CLIENTS,
): string {
  const lines: string[] = [
    '// SPDX-License-Identifier: Apache-2.0',
    '// GENERATED FROM @colorado-startups/ai-application-connectors/registry/ai-clients.json via scripts/generate-ai-clients.ts. DO NOT EDIT BY HAND.',
    '',
    'use crate::ai_connect::{AiClientTarget, AiConfigFormat, AiRemoteConfigKind};',
    '',
    'pub const AI_CLIENT_TARGETS: &[AiClientTarget] = &[',
  ];

  for (const entry of clients) {
    const darwinRel = entry.configPaths ? toHomeRel(entry.configPaths.darwin, 'darwin') : null;
    const linuxRel = entry.configPaths ? toHomeRel(entry.configPaths.linux, 'linux') : null;
    const winRel = entry.configPaths ? toHomeRel(entry.configPaths.win32, 'win32') : null;
    const isPortal = entry.configFormat === 'portal' || (!darwinRel && !linuxRel && !winRel);

    let format: string;
    let kind: string;
    let portalLabel: string | null;

    if (isPortal) {
      format = 'Portal';
      kind = 'Portal';
      portalLabel =
        entry.configFormat === 'portal'
          ? entry.configPath
          : `${entry.configPath} (workspace)`;
    } else {
      const mappedFormat = FORMAT_MAP[entry.configFormat];
      if (!mappedFormat) {
        throw new Error(`Unsupported configFormat "${entry.configFormat}" for client "${entry.id}"`);
      }
      const mappedKind = KIND_MAP[entry.remoteConfigKind];
      if (!mappedKind) {
        throw new Error(`Unsupported remoteConfigKind "${entry.remoteConfigKind}" for client "${entry.id}"`);
      }
      format = mappedFormat;
      kind = mappedKind;
      portalLabel = null;
    }

    lines.push('    AiClientTarget {');
    lines.push(`        id: ${JSON.stringify(entry.id)},`);
    lines.push(`        name: ${JSON.stringify(entry.name)},`);
    lines.push(`        format: AiConfigFormat::${format},`);
    lines.push(`        kind: AiRemoteConfigKind::${kind},`);
    lines.push(`        darwin_rel: ${fmtOptStr(isPortal ? null : darwinRel)},`);
    lines.push(`        linux_rel: ${fmtOptStr(isPortal ? null : linuxRel)},`);
    lines.push(`        win_rel: ${fmtOptStr(isPortal ? null : winRel)},`);
    lines.push(`        portal_label: ${fmtOptStr(portalLabel)},`);
    lines.push('    },');
  }

  lines.push('];');
  lines.push('');
  return lines.join('\n');
}

function main(): number {
  const expected = renderRustAiClientTargets();
  if (process.argv.includes('--check')) {
    let actual: string;
    try {
      actual = readFileSync(TARGET_FILE, 'utf8');
    } catch {
      process.stderr.write(
        `generate-ai-clients: missing ${TARGET_FILE}; run npm run generate:ai-clients\n`,
      );
      return 1;
    }
    if (actual !== expected) {
      process.stderr.write(
        `generate-ai-clients: ${TARGET_FILE} is out of date; run npm run generate:ai-clients\n`,
      );
      return 1;
    }
    process.stdout.write(`generate-ai-clients: ${AI_CLIENTS.length} targets up to date\n`);
    return 0;
  }

  writeFileSync(TARGET_FILE, expected, 'utf8');
  process.stdout.write(`generate-ai-clients: wrote ${AI_CLIENTS.length} targets to ${TARGET_FILE}\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
