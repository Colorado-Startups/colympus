// SPDX-License-Identifier: Apache-2.0
// Tier 0 local-first SQLite + strict 127.0.0.1 loopback / stdio MCP bridge for unlocked Colympus desks.
// Requires zero GitHub or Cloudflare accounts. Uses the same SQLite schema as Cloudflare Durable Objects.

import {
  assertStrictLoopbackHost,
  assertStrictLoopbackUrl,
  startLocalMcpServer,
  type LocalMcpServerHandle,
  type LocalMcpTransport,
} from '@colorado-startups/character-kit/worker/local-mcp';
import { runSqlMigrations, type Sql } from '@colorado-startups/character-kit/worker/sqlite';
import type { StdioReadableStreamLike, StdioWritableStreamLike } from '@colorado-startups/character-kit/worker/stdio';
import { getCharacterBySlug, type CharacterDefinition } from '../roster/index.ts';

export { assertStrictLoopbackHost, assertStrictLoopbackUrl, runSqlMigrations };

export const COLYMPUS_LOCAL_MIGRATIONS: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS teammate_meta (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS desk_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_desk_notes_slug ON desk_notes (slug, id)',
  `CREATE TABLE IF NOT EXISTS handoff_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_slug TEXT NOT NULL,
    to_slug TEXT NOT NULL,
    summary TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_handoff_log_to ON handoff_log (to_slug, status)',
]);

export interface ColympusLocalMcpOptions {
  characterSlug: string;
  transport?: LocalMcpTransport;
  host?: string;
  port?: number;
  dbPath?: string;
  unlockedSlugs?: readonly string[];
  registerSignalHandlers?: boolean;
  stdin?: StdioReadableStreamLike;
  stdout?: StdioWritableStreamLike;
  onError?: (err: unknown) => void;
}

export interface ColympusLocalMcpHandle extends LocalMcpServerHandle {
  character: CharacterDefinition;
}

function buildToolsForCharacter(character: CharacterDefinition, sql: Sql | null) {
  return [
    {
      name: 'hero_profile',
      description: `Return Tier 0 local profile metadata for ${character.name}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: {
        title: `${character.name} Profile`,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: async () => ({
        slug: character.slug,
        name: character.name,
        title: character.title,
        role: character.role,
        domain: character.domain,
        wing: character.wing ?? 'hall',
        handoffTargets: [...character.handoffTargets],
        tier: 'tier0_local',
      }),
    },
    {
      name: 'desk_note_save',
      description: `Persist a local SQLite note for ${character.name} with zero cloud accounts.`,
      inputSchema: {
        type: 'object',
        properties: {
          body: { type: 'string', minLength: 1, maxLength: 8192 },
        },
        required: ['body'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Save Desk Note',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      handler: async (args: Record<string, unknown>) => {
        if (!sql) throw new Error('Local SQLite storage is unavailable');
        const body = String(args.body ?? '').trim();
        if (!body) throw new Error('Note body must be non-empty');
        sql.run(
          'INSERT INTO desk_notes (slug, body, created_at) VALUES (?, ?, ?)',
          character.slug,
          body,
          new Date().toISOString(),
        );
        const rows = sql.all<{ cnt: number }>(
          'SELECT COUNT(*) AS cnt FROM desk_notes WHERE slug = ?',
          character.slug,
        );
        return { saved: true, count: Number(rows[0]?.cnt ?? 0) };
      },
    },
    {
      name: 'desk_note_list',
      description: `List persisted local SQLite notes for ${character.name}.`,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: {
        title: 'List Desk Notes',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      handler: async () => {
        if (!sql) throw new Error('Local SQLite storage is unavailable');
        const rows = sql.all<{ id: number; body: string; created_at: string }>(
          'SELECT id, body, created_at FROM desk_notes WHERE slug = ? ORDER BY id ASC',
          character.slug,
        );
        return {
          notes: rows.map((row) => ({
            id: Number(row.id),
            body: String(row.body),
            createdAt: String(row.created_at),
          })),
        };
      },
    },
    {
      name: 'handoff_record',
      description: `Record a local cross-character handoff from ${character.name} in SQLite.`,
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string', minLength: 1 },
          summary: { type: 'string', minLength: 1, maxLength: 2048 },
        },
        required: ['to', 'summary'],
        additionalProperties: false,
      },
      annotations: {
        title: 'Record Handoff',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      handler: async (args: Record<string, unknown>) => {
        if (!sql) throw new Error('Local SQLite storage is unavailable');
        const toSlug = String(args.to ?? '').trim().toLowerCase();
        const target = getCharacterBySlug(toSlug);
        if (!target) {
          throw new Error(`Unknown handoff target teammate: ${toSlug}`);
        }
        if (target.slug === character.slug) {
          throw new Error('Handoff target must be a different teammate');
        }
        const summary = String(args.summary ?? '').trim();
        if (!summary) {
          throw new Error('Handoff summary must be non-empty');
        }
        sql.run(
          'INSERT INTO handoff_log (from_slug, to_slug, summary, status, created_at) VALUES (?, ?, ?, ?, ?)',
          character.slug,
          target.slug,
          summary,
          'pending',
          new Date().toISOString(),
        );
        return {
          recorded: true,
          from: character.slug,
          to: target.slug,
          summary,
        };
      },
    },
  ];
}

/**
 * Starts a Tier 0 local-first MCP server (strict 127.0.0.1 loopback or stdio) for an unlocked Hero Agent.
 */
export async function startColympusLocalMcp(
  options: ColympusLocalMcpOptions,
): Promise<ColympusLocalMcpHandle> {
  if (!options || typeof options !== 'object') {
    throw new TypeError('startColympusLocalMcp requires an options object');
  }
  const character = getCharacterBySlug(options.characterSlug);
  if (!character) {
    throw new TypeError(`Unknown Colympus character: ${options.characterSlug}`);
  }
  if (Array.isArray(options.unlockedSlugs)) {
    const allowed = new Set(options.unlockedSlugs.map((s) => String(s).trim().toLowerCase()));
    if (!allowed.has(character.slug)) {
      throw new Error(`Character ${character.slug} is locked in Sample Mode`);
    }
  }

  const transport: LocalMcpTransport = options.transport ?? 'loopback';
  if (transport === 'loopback' || options.host !== undefined) {
    assertStrictLoopbackHost(options.host ?? '127.0.0.1');
  }

  const handle = await startLocalMcpServer({
    transport,
    host: '127.0.0.1',
    port: options.port ?? 0,
    dbPath: options.dbPath ?? ':memory:',
    migrations: COLYMPUS_LOCAL_MIGRATIONS,
    registerSignalHandlers: options.registerSignalHandlers === true,
    stdin: options.stdin,
    stdout: options.stdout,
    onError: options.onError,
    createHandler: ({ sql }) => {
      if (sql) {
        sql.run(
          `INSERT INTO teammate_meta (slug, name, role, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (slug) DO UPDATE SET name = excluded.name, role = excluded.role, updated_at = excluded.updated_at`,
          character.slug,
          character.name,
          character.role,
          new Date().toISOString(),
        );
      }
      return {
        server: { name: `colympus-${character.slug}-local`, version: '1.3.0' },
        instructions: `Tier 0 local-first MCP server for ${character.name} (${character.role}). Zero cloud accounts required.`,
        tools: buildToolsForCharacter(character, sql),
      };
    },
  });

  return {
    ...handle,
    character,
  };
}
