// SPDX-License-Identifier: Apache-2.0
// Shared Zero-Cron SQLite Durable Object scheduler for the Colympus Hub Dispatcher.
// Built on @colorado-startups/character-kit/worker/alarm-scheduler (CFG-7 SQL caps).

import { DurableObject } from 'cloudflare:workers';
import {
  createDoAlarmScheduler,
  validateAlarmJobId,
  type DoAlarmInfoLike,
  type DoAlarmJobRecord,
  type DoAlarmSchedulerOptions,
  type DoAlarmStorageLike,
} from '@colorado-startups/character-kit/worker/alarm-scheduler';
import { validateHeroTaskName, type HeroSchedulerJobInput } from './hero-worker.ts';
import { HERO_SLUG_RE, parseEnabledSlugs } from './roster-data.ts';

export const MAX_TICKS_PER_HERO = 200;

export const HUB_SCHEDULER_MIGRATION_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE TABLE IF NOT EXISTS hub_scheduler_ticks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hero_slug TEXT NOT NULL,
    job_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    scheduled_for_ms INTEGER NOT NULL,
    executed_at_ms INTEGER NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}'
  )`,
  'CREATE INDEX IF NOT EXISTS idx_hub_scheduler_ticks_hero_id ON hub_scheduler_ticks (hero_slug, id DESC)',
]);

export interface HubTickRecord {
  readonly id: number;
  readonly heroSlug: string;
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly scheduledForMs: number;
  readonly executedAtMs: number;
  readonly payload: unknown;
}

export interface HubSchedulerControllerOptions {
  readonly getEnabledSlugs: () => readonly string[];
  readonly schedulerOptions?: Omit<DoAlarmSchedulerOptions, 'budget'> & {
    readonly budget?: DoAlarmSchedulerOptions['budget'];
  };
  readonly maxTicksPerHero?: number;
  readonly now?: () => number;
}

function parseScopedHeroJob(jobId: string): { heroSlug: string; taskName: string } | null {
  const sep = jobId.indexOf(':');
  if (sep <= 0 || sep >= jobId.length - 1) return null;
  const heroSlug = jobId.slice(0, sep);
  const taskName = jobId.slice(sep + 1);
  if (!HERO_SLUG_RE.test(heroSlug) || !taskName) return null;
  return { heroSlug, taskName };
}

function assertValidHeroSlug(rawSlug: string): string | null {
  if (typeof rawSlug !== 'string') return null;
  const clean = rawSlug.trim().toLowerCase();
  return HERO_SLUG_RE.test(clean) ? clean : null;
}

function buildScopedJobId(heroSlug: string, taskName: string): { ok: true; heroSlug: string; taskName: string; jobId: string } | { ok: false; status: 400; reason: string; error: string } {
  const cleanSlug = assertValidHeroSlug(heroSlug);
  if (!cleanSlug) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid_hero_slug',
      error: 'Invalid Hero Agent slug.',
    };
  }
  let cleanTask: string;
  try {
    cleanTask = validateHeroTaskName(taskName);
  } catch (err) {
    return {
      ok: false,
      status: 400,
      reason: 'invalid_task_name',
      error: err instanceof Error ? err.message : 'Invalid task name.',
    };
  }
  const jobId = `${cleanSlug}:${cleanTask}`;
  const validId = validateAlarmJobId(jobId);
  if (!validId.valid) {
    return {
      ok: false,
      status: 400,
      reason: validId.reason,
      error: `Invalid scoped alarm job ID (${validId.reason}).`,
    };
  }
  return { ok: true, heroSlug: cleanSlug, taskName: cleanTask, jobId: validId.jobId };
}

function parseJsonSafe(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function createHubSchedulerController(
  storage: DoAlarmStorageLike,
  options: HubSchedulerControllerOptions,
) {
  const nowFn = options.now ?? options.schedulerOptions?.now ?? (() => Date.now());
  const maxTicksPerHero = options.maxTicksPerHero ?? MAX_TICKS_PER_HERO;
  const scheduler = createDoAlarmScheduler(storage, {
    ...options.schedulerOptions,
    now: nowFn,
    budget: options.schedulerOptions?.budget ?? { mode: 'sql' },
  });

  function init(): void {
    scheduler.init();
    storage.transactionSync(() => {
      for (const stmt of HUB_SCHEDULER_MIGRATION_STATEMENTS) {
        storage.sql.exec(stmt);
      }
    });
  }

  function isHeroEnabled(heroSlug: string): boolean {
    const enabled = options.getEnabledSlugs();
    return enabled.includes(heroSlug);
  }

  async function scheduleHeroJob(heroSlug: string, input: HeroSchedulerJobInput) {
    const scoped = buildScopedJobId(heroSlug, input?.taskName);
    if (!scoped.ok) return scoped;
    if (!isHeroEnabled(scoped.heroSlug)) {
      return {
        ok: false,
        status: 404,
        reason: 'hero_disabled',
        error: 'Hero Agent is not enabled in this Hub Dispatcher.',
      };
    }
    let scopedIdempotencyKey: string | undefined;
    if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
      if (typeof input.idempotencyKey !== 'string') {
        return {
          ok: false,
          status: 400,
          reason: 'invalid_idempotency_key',
          error: 'idempotencyKey must be a string.',
        };
      }
      const rawKey = input.idempotencyKey.trim();
      const prefix = `${scoped.heroSlug}:`;
      const maxLen = 256 - prefix.length;
      if (!rawKey || rawKey.length > maxLen) {
        return {
          ok: false,
          status: 400,
          reason: 'invalid_idempotency_key',
          error: `idempotencyKey length must be between 1 and ${maxLen}.`,
        };
      }
      scopedIdempotencyKey = `${prefix}${rawKey}`;
    }
    init();
    return scheduler.scheduleJob({
      jobId: scoped.jobId,
      intervalMs: input.intervalMs,
      ...(input.initialDelayMs !== undefined ? { initialDelayMs: input.initialDelayMs } : {}),
      ...(input.oneShot !== undefined ? { oneShot: input.oneShot } : {}),
      ...(scopedIdempotencyKey !== undefined ? { idempotencyKey: scopedIdempotencyKey } : {}),
      payload: {
        heroSlug: scoped.heroSlug,
        taskName: scoped.taskName,
        data: input.payload ?? {},
      },
    });
  }

  async function cancelHeroJob(heroSlug: string, taskName: string) {
    const scoped = buildScopedJobId(heroSlug, taskName);
    if (!scoped.ok) return scoped;
    init();
    return scheduler.cancelJob(scoped.jobId);
  }

  async function pauseHeroJob(heroSlug: string, taskName: string) {
    const scoped = buildScopedJobId(heroSlug, taskName);
    if (!scoped.ok) return scoped;
    init();
    return scheduler.pauseJob(scoped.jobId);
  }

  async function resumeHeroJob(
    heroSlug: string,
    taskName: string,
    resumeOpts?: { nextRunAtMs?: number; runImmediately?: boolean; resetRetries?: boolean },
  ) {
    const scoped = buildScopedJobId(heroSlug, taskName);
    if (!scoped.ok) return scoped;
    if (!isHeroEnabled(scoped.heroSlug)) {
      return {
        ok: false,
        status: 404,
        reason: 'hero_disabled',
        error: 'Hero Agent is not enabled in this Hub Dispatcher.',
      };
    }
    init();
    return scheduler.resumeJob(scoped.jobId, resumeOpts);
  }

  function listHeroJobs(heroSlug: string): readonly DoAlarmJobRecord[] {
    const cleanSlug = assertValidHeroSlug(heroSlug);
    if (!cleanSlug) return [];
    init();
    const prefix = `${cleanSlug}:`;
    return scheduler.listJobs().filter((job) => job.jobId.startsWith(prefix));
  }

  function listHeroTicks(heroSlug: string, limit = 20): readonly HubTickRecord[] {
    const cleanSlug = assertValidHeroSlug(heroSlug);
    if (!cleanSlug) return [];
    init();
    const bounded = Math.max(1, Math.min(maxTicksPerHero, Math.trunc(Number(limit) || 20)));
    const rows = storage.sql
      .exec(
        `SELECT id, hero_slug, job_id, idempotency_key, scheduled_for_ms, executed_at_ms, payload_json
         FROM hub_scheduler_ticks
         WHERE hero_slug = ?1
         ORDER BY id DESC
         LIMIT ?2`,
        cleanSlug,
        bounded,
      )
      .toArray();
    return rows.map((row) => ({
      id: Number(row.id),
      heroSlug: String(row.hero_slug),
      jobId: String(row.job_id),
      idempotencyKey: String(row.idempotency_key),
      scheduledForMs: Number(row.scheduled_for_ms),
      executedAtMs: Number(row.executed_at_ms),
      payload: parseJsonSafe(row.payload_json),
    }));
  }

  async function getStatus() {
    init();
    const activeJobs = scheduler.listJobs({ enabledOnly: true });
    const nextAlarmAtMs = await storage.getAlarm();
    return {
      ok: true,
      cronTriggers: 0,
      activeJobCount: activeJobs.length,
      nextAlarmAtMs,
    };
  }

  async function handleAlarm(alarmInfo?: DoAlarmInfoLike) {
    init();
    const enabledSet = new Set(options.getEnabledSlugs());

    // Cancel disabled or malformed jobs BEFORE calling scheduler.handleAlarm so they
    // never burn CFG-7 SQL budget, mark executed, or poison 24h do_alarm_idempotency.
    const activeJobs = scheduler.listJobs({ enabledOnly: true });
    for (const job of activeJobs) {
      const parsed = parseScopedHeroJob(job.jobId);
      if (!parsed || !enabledSet.has(parsed.heroSlug)) {
        await scheduler.cancelJob(job.jobId);
      }
    }

    return scheduler.handleAlarm(
      {
        '*': async (execCtx) => {
          const parsed = parseScopedHeroJob(execCtx.jobId);
          if (!parsed || !enabledSet.has(parsed.heroSlug)) {
            throw new Error(`Hero Agent is disabled for job ${execCtx.jobId}`);
          }
          const executedAtMs = nowFn();
          const payloadJson = JSON.stringify(execCtx.payload ?? {});
          storage.transactionSync(() => {
            storage.sql.exec(
              `INSERT INTO hub_scheduler_ticks (
                hero_slug, job_id, idempotency_key, scheduled_for_ms, executed_at_ms, payload_json
              ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
              parsed.heroSlug,
              execCtx.jobId,
              execCtx.idempotencyKey,
              execCtx.scheduledForMs,
              executedAtMs,
              payloadJson,
            );
            storage.sql.exec(
              `DELETE FROM hub_scheduler_ticks
               WHERE hero_slug = ?1 AND id NOT IN (
                 SELECT id FROM hub_scheduler_ticks
                 WHERE hero_slug = ?1
                 ORDER BY id DESC
                 LIMIT ?2
               )`,
              parsed.heroSlug,
              maxTicksPerHero,
            );
          });
          return {
            ok: true,
            heroSlug: parsed.heroSlug,
            jobId: execCtx.jobId,
            idempotencyKey: execCtx.idempotencyKey,
            executedAtMs,
          };
        },
      },
      alarmInfo,
    );
  }

  return Object.freeze({
    init,
    scheduleHeroJob,
    cancelHeroJob,
    pauseHeroJob,
    resumeHeroJob,
    listHeroJobs,
    listHeroTicks,
    getStatus,
    handleAlarm,
  });
}

interface SchedulerEnvLike {
  COLYMPUS_ENABLED_SLUGS?: string;
}

/**
 * Shared SQLite Durable Object consolidating recurring ticks for all enabled Hero Agents
 * onto a single DO alarm slot at 0 Cron Triggers.
 */
export class ColympusHubScheduler extends DurableObject<SchedulerEnvLike> {
  private readonly controller;

  constructor(ctx: DurableObjectState, env: SchedulerEnvLike) {
    super(ctx, env);
    this.controller = createHubSchedulerController(
      this.ctx.storage as unknown as DoAlarmStorageLike,
      {
        getEnabledSlugs: () => parseEnabledSlugs(this.env.COLYMPUS_ENABLED_SLUGS),
      },
    );
    this.ctx.blockConcurrencyWhile(async () => {
      this.controller.init();
    });
  }

  async scheduleHeroJob(heroSlug: string, input: HeroSchedulerJobInput) {
    return this.controller.scheduleHeroJob(heroSlug, input);
  }

  async cancelHeroJob(heroSlug: string, taskName: string) {
    return this.controller.cancelHeroJob(heroSlug, taskName);
  }

  async pauseHeroJob(heroSlug: string, taskName: string) {
    return this.controller.pauseHeroJob(heroSlug, taskName);
  }

  async resumeHeroJob(
    heroSlug: string,
    taskName: string,
    resumeOpts?: { nextRunAtMs?: number; runImmediately?: boolean; resetRetries?: boolean },
  ) {
    return this.controller.resumeHeroJob(heroSlug, taskName, resumeOpts);
  }

  async listHeroJobs(heroSlug: string) {
    return this.controller.listHeroJobs(heroSlug);
  }

  async listHeroTicks(heroSlug: string, limit = 20) {
    return this.controller.listHeroTicks(heroSlug, limit);
  }

  async getStatus() {
    return this.controller.getStatus();
  }

  async alarm(alarmInfo?: AlarmInvocationInfo): Promise<void> {
    await this.controller.handleAlarm(alarmInfo);
  }
}
