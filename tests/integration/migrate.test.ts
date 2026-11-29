import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { asExecutor, withTenant } from '../../packages/database/src/index.js';
import { applyInstallationConfig } from '../../packages/domain/src/index.js';
import {
  MIGRATION_ADVISORY_LOCK_KEY,
  MIGRATIONS_DIR,
  migrate,
} from '../../packages/database/src/migrate.js';
import type { DatabaseNames } from '../../packages/database/src/types.js';
import {
  clusterCredentials,
  createScratchDatabase,
  scratchMigrationPool,
} from '../support/scratch.js';

/**
 * These run the migration runner **in this process**, against a throwaway
 * database on the same real PostgreSQL. P1-T1 executed the same code only
 * inside Vitest's global-setup process, where the v8 provider cannot see it --
 * so it was exercised but never measured, and its failure paths were never
 * exercised at all.
 */
/** Every migration on disk, which is what a fresh database ends up holding. */
const MIGRATION_FILES = readdirSync(
  fileURLToPath(new URL('../../packages/database/migrations', import.meta.url)),
).filter((name) => name.endsWith('.sql'));

describe('migrate', () => {
  let names: DatabaseNames;
  let pool: Pool;

  beforeAll(async () => {
    names = await createScratchDatabase('convo_migrate');
    pool = scratchMigrationPool(names);
  }, 120_000);

  afterAll(async () => {
    await pool.end();
  });

  it('applies every migration in filename order on a fresh database', async () => {
    const applied = await migrate(clusterCredentials(), names);

    expect(applied.map((m) => m.name)).toEqual([...MIGRATION_FILES].sort());
    expect(applied[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(applied[0]?.appliedAt).toBeInstanceOf(Date);

    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' ORDER BY table_name`,
    );
    expect(tables.rows.map((r) => r.table_name)).toEqual([
      'account_security_events',
      'admin_audit_events',
      'audience_snapshot_members',
      'audience_snapshots',
      'audiences',
      'auth_rate_limits',
      'automation_action_executions',
      'automation_events',
      'automation_logs',
      'automation_recipients',
      'automation_runs',
      'automation_schedule_queue',
      'automation_templates',
      'automation_work_queue',
      'automations',
      'broker_dead_letters',
      'broker_deliveries',
      'broker_outbox',
      'budget_reservations',
      'builtin_role_definitions',
      'builtin_role_grants',
      'campaign_approvals',
      'campaign_audit',
      'campaign_conversation_attributions',
      'campaign_executions',
      'campaign_inbox_repairs',
      'campaign_lead_events',
      'campaign_leads',
      'campaign_recipients',
      'campaign_report_export_queue',
      'campaign_report_exports',
      'campaign_report_rows',
      'campaign_retry_recipients',
      'campaign_retry_runs',
      'campaign_revisions',
      'campaign_test_sends',
      'campaign_work_queue',
      'campaigns',
      'channel_apps',
      'channel_asset_registry',
      'channel_connections',
      'channel_credentials',
      'channel_event_queue',
      'channel_events',
      'channel_suppressions',
      'channel_test_recipients',
      'consents',
      'contact_custom_field_values',
      'contact_identities',
      'contact_labels',
      'contact_phone_keys',
      'contact_profile_queue',
      'contacts',
      'conversation_audit',
      'conversation_collaborators',
      'conversation_custom_field_values',
      'conversation_episodes',
      'conversation_handoff_expiries',
      'conversation_handoffs',
      'conversation_labels',
      'conversation_notes',
      'conversation_participants',
      'conversation_read_receipts',
      'conversation_reads',
      'conversation_wakes',
      'conversations',
      'crm_whatsapp_keys',
      'crm_whatsapp_sends',
      'crm_whatsapp_webhook_queue',
      'custom_fields',
      'delivery_receipt_work',
      'email_deliveries',
      'idempotency_records',
      'inbound_events',
      'installations',
      'invitation_scopes',
      'invitations',
      'labels',
      'membership_scopes',
      'memberships',
      'metadata_audit',
      'notification_devices',
      'notification_push_queue',
      'notifications',
      'outbound_attempts',
      'outbound_message_media',
      'outbound_messages',
      'outbox',
      'ownership_transfers',
      'password_recovery_challenges',
      'permissions',
      'quick_replies',
      'realtime_events',
      'role_permissions',
      'roles',
      'saved_views',
      'schema_migrations',
      'team_members',
      'teams',
      'template_revisions',
      'templates',
      'tenant_event_sequences',
      'tenants',
      'user_membership_index',
      'user_sessions',
      'users',
      'webhook_receipts',
      'whatsapp_template_teams',
      'whatsapp_templates',
    ]);
  });

  it('is idempotent: a second run applies nothing', async () => {
    const applied = await migrate(clusterCredentials(), names);
    expect(applied).toEqual([]);

    const recorded = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM schema_migrations',
    );
    // Counted from the directory rather than pinned: a forward-only migration
    // added by a later slice must not make this assertion a lie somebody edits.
    expect(recorded.rows[0]?.count).toBe(String(MIGRATION_FILES.length));
  });

  it('keeps valid CRM tokens going through an upgrade without reactivating invalid ones', async () => {
    const target = await createScratchDatabase('convo_crm_upgrade');
    const migrationPool = scratchMigrationPool(target);
    const directory = await mkdtemp(path.join(os.tmpdir(), 'convo-crm-upgrade-'));
    const upgrade = '0068_crm_whatsapp_key_no_expiry.sql';
    const tenant = randomUUID();
    const sender = randomUUID();
    try {
      await Promise.all(MIGRATION_FILES.filter((name) => name < upgrade).map((name) =>
        copyFile(path.join(MIGRATIONS_DIR, name), path.join(directory, name)),
      ));
      await migrate(clusterCredentials(), target, { migrationsDir: directory });
      await applyInstallationConfig(asExecutor(migrationPool), 'saas');
      const before = await withTenant(migrationPool, tenant, async (client) => {
        await client.query("INSERT INTO tenants (id,name,slug,status) VALUES ($1,'CRM upgrade','crm-upgrade','active')", [tenant]);
        const user = await client.query<{ id: string }>("INSERT INTO users (email) VALUES ('crm-upgrade@example.test') RETURNING id::text");
        const role = await client.query<{ id: string }>(
          "INSERT INTO roles (tenant_id,key,name) VALUES ($1,'crm_test','CRM test') RETURNING id::text", [tenant],
        );
        const membership = await client.query<{ id: string }>(
          'INSERT INTO memberships (tenant_id,user_id,role_id) VALUES ($1,$2,$3) RETURNING id::text',
          [tenant, user.rows[0]!.id, role.rows[0]!.id],
        );
        const keys = await client.query<{ id: string; label: string; connection_ids: string[]; token_hash: string; expires_at: Date; revoked_at: Date | null }>(
          `INSERT INTO crm_whatsapp_keys (tenant_id,created_by,connection_ids,label,token_hash,expires_at,revoked_at)
           VALUES
             ($1,$2,$3,'active','active-hash',now() + interval '1 day',NULL),
             ($1,$2,$3,'expired','expired-hash',now() - interval '1 day',NULL),
             ($1,$2,$3,'revoked','revoked-hash',now() + interval '1 day',now())
           RETURNING id::text,label,connection_ids,token_hash,expires_at,revoked_at`,
          [tenant, membership.rows[0]!.id, [sender]],
        );
        return keys.rows;
      });

      const applied = await migrate(clusterCredentials(), target);
      expect(applied.map((item) => item.name)).toContain(upgrade);
      const after = await withTenant(migrationPool, tenant, (client) =>
        client.query('SELECT id::text,label,connection_ids,token_hash,expires_at,revoked_at FROM crm_whatsapp_keys ORDER BY label'),
      );
      expect(after.rows).toEqual(before.map((key) => key.label === 'active' ? { ...key, expires_at: null } : key));
      expect((await migrationPool.query('SELECT id FROM crm_whatsapp_keys')).rows).toEqual([]);
    } finally {
      await migrationPool.end();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('backfills unresolved Meta names under each tenant RLS context', async () => {
    await applyInstallationConfig(asExecutor(pool), 'saas');
    const client = await pool.connect();
    let contactId = '';
    const tenantId = randomUUID();
    let connectionId = '';
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1,$2,true)', ['convo.tenant_id', tenantId]);
      await client.query(
        `INSERT INTO tenants (id,name,slug,status) VALUES ($1,'Profile fixture','profile-fixture','active')`, [tenantId],
      );
      const connection = await client.query<{ id: string }>(
        `INSERT INTO channel_connections (tenant_id,kind,external_asset_id,display_name)
         VALUES ($1,'instagram','controlled-asset','Test Instagram') RETURNING id::text`, [tenantId],
      );
      connectionId = connection.rows[0]!.id;
      const contact = await client.query<{ id: string }>(
        `INSERT INTO contacts (tenant_id,display_name,search_name)
         VALUES ($1,'123456789','123456789') RETURNING id::text`, [tenantId],
      );
      contactId = contact.rows[0]!.id;
      await client.query(
        `INSERT INTO contact_identities (tenant_id,contact_id,kind,scope_id,external_id)
         VALUES ($1,$2,'instagram',$3,'123456789')`, [tenantId, contactId, connectionId],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // Without a context, FORCE RLS hid this row from the initial 0041 SELECT.
    const invisible = await pool.query('SELECT count(*)::int AS count FROM contact_identities');
    expect(invisible.rows[0]?.count).toBe(0);
    const migration = readFileSync(fileURLToPath(new URL(
      '../../packages/database/migrations/0042_meta_profile_tenant_backfill.sql', import.meta.url,
    )), 'utf8');
    const applyBackfill = async (): Promise<void> => {
      const migrationClient = await pool.connect();
      try {
        await migrationClient.query('BEGIN');
        await migrationClient.query(migration);
        await migrationClient.query('COMMIT');
      } catch (error) {
        await migrationClient.query('ROLLBACK');
        throw error;
      } finally {
        migrationClient.release();
      }
    };
    await applyBackfill();
    const queued = await pool.query<{ tenant_id: string; connection_id: string }>(
      'SELECT tenant_id::text,connection_id::text FROM contact_profile_queue WHERE contact_id=$1', [contactId],
    );
    expect(queued.rows).toEqual([{ tenant_id: tenantId, connection_id: connectionId }]);
    const tenantRls = await pool.query<{ relforcerowsecurity: boolean }>(
      "SELECT relforcerowsecurity FROM pg_class WHERE oid='tenants'::regclass",
    );
    expect(tenantRls.rows[0]?.relforcerowsecurity).toBe(true);
    await applyBackfill();
    const once = await pool.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM contact_profile_queue WHERE contact_id=$1', [contactId],
    );
    expect(once.rows[0]?.count).toBe(1);
  });

  it('configures episode actor FKs to clear only actor IDs on membership deletion', async () => {
    const constraints = await pool.query<{
      conname: string;
      confdeltype: string;
      set_null_columns: string[];
    }>(
      `SELECT conname, confdeltype,
              ARRAY(SELECT attribute.attname
                      FROM unnest(confdelsetcols) WITH ORDINALITY AS column_ref(attnum,ordinality)
                      JOIN pg_attribute attribute
                        ON attribute.attrelid=pg_constraint.conrelid
                       AND attribute.attnum=column_ref.attnum
                     ORDER BY column_ref.ordinality)::text[] AS set_null_columns
         FROM pg_constraint
        WHERE conrelid='public.conversation_episodes'::regclass
          AND conname IN ('conversation_episodes_first_response_actor_fk',
                          'conversation_episodes_closed_actor_fk')
        ORDER BY conname`,
    );

    expect(constraints.rows).toEqual([
      { conname: 'conversation_episodes_closed_actor_fk', confdeltype: 'n', set_null_columns: ['closed_by_membership_id'] },
      { conname: 'conversation_episodes_first_response_actor_fk', confdeltype: 'n', set_null_columns: ['first_response_by_membership_id'] },
    ]);
  });

  it('serializes two migration jobs instead of racing schema writes', async () => {
    const target = await createScratchDatabase('convo_migrate_concurrent');
    const [first, second] = await Promise.all([
      migrate(clusterCredentials(), target),
      migrate(clusterCredentials(), target),
    ]);

    expect(first.length + second.length).toBe(MIGRATION_FILES.length);
    expect([first.length, second.length].sort((a, b) => a - b)).toEqual([
      0,
      MIGRATION_FILES.length,
    ]);
  }, 120_000);

  it('fails clearly after a bounded wait when another migrator holds the lock', async () => {
    const lockClient = await pool.connect();
    try {
      await lockClient.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      await expect(
        migrate(clusterCredentials(), names, { lockTimeoutMs: 25, lockPollMs: 5 }),
      ).rejects.toThrow(/Migration lock timed out after 25 ms.*another migrator is still running/);
    } finally {
      await lockClient.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      lockClient.release();
    }
  });

  it.each([
    [{ lockTimeoutMs: 1.5 }, /timeout must be a non-negative integer/],
    [{ lockTimeoutMs: -1 }, /timeout must be a non-negative integer/],
    [{ lockPollMs: 1.5 }, /poll interval must be a positive integer/],
    [{ lockPollMs: 0 }, /poll interval must be a positive integer/],
  ] as const)('rejects invalid advisory-lock timing options: %o', async (options, message) => {
    await expect(migrate(clusterCredentials(), names, options)).rejects.toThrow(message);
  });

  /**
   * The drift guard is the whole reason checksums are stored. Editing an
   * applied migration is how two environments end up with different schemas
   * while both report "up to date".
   */
  it('refuses to continue when an applied migration has been edited', async () => {
    await pool.query(
      `UPDATE schema_migrations SET checksum = repeat('0', 64) WHERE name = '0002_rls.sql'`,
    );

    await expect(migrate(clusterCredentials(), names)).rejects.toThrow(
      /Migration 0002_rls\.sql changed after it was applied/,
    );
    await expect(migrate(clusterCredentials(), names)).rejects.toThrow(
      /Add a new migration instead of editing an applied one/,
    );

    // Restore so later assertions in this file see a consistent database.
    const real = await migrate(clusterCredentials(), await restoreChecksum(pool, names));
    expect(real).toEqual([]);
  });

  describe('when a migration fails', () => {
    let failingDir: string;

    beforeAll(async () => {
      failingDir = await mkdtemp(path.join(os.tmpdir(), 'convo-bad-migrations-'));
      await writeFile(
        path.join(failingDir, '0001_ok.sql'),
        'CREATE TABLE demo_ok (id integer PRIMARY KEY);',
      );
      await writeFile(
        path.join(failingDir, '0002_bad.sql'),
        'CREATE TABLE demo_partial (id integer PRIMARY KEY);\nSELECT 1 / 0;',
      );
      // A non-.sql file must be ignored rather than executed.
      await writeFile(path.join(failingDir, 'README.md'), 'not a migration');
    });

    afterAll(async () => {
      await rm(failingDir, { recursive: true, force: true });
    });

    it('rolls the whole file back, records nothing, and names the file', async () => {
      const target = await createScratchDatabase('convo_migrate_fail');
      const scratchPool = scratchMigrationPool(target);
      try {
        await expect(
          migrate(clusterCredentials(), target, { migrationsDir: failingDir }),
        ).rejects.toThrow(/Migration 0002_bad\.sql failed: division by zero/);

        const recorded = await scratchPool.query<{ name: string }>(
          'SELECT name FROM schema_migrations ORDER BY name',
        );
        expect(recorded.rows.map((r) => r.name)).toEqual(['0001_ok.sql']);

        const partial = await scratchPool.query<{ exists: boolean }>(
          `SELECT to_regclass('public.demo_partial') IS NOT NULL AS exists`,
        );
        expect(partial.rows[0]?.exists).toBe(false);

        const succeeded = await scratchPool.query<{ exists: boolean }>(
          `SELECT to_regclass('public.demo_ok') IS NOT NULL AS exists`,
        );
        expect(succeeded.rows[0]?.exists).toBe(true);
      } finally {
        await scratchPool.end();
      }
    }, 120_000);

    it('keeps the original driver error as the cause', async () => {
      const target = await createScratchDatabase('convo_migrate_cause');
      await migrate(clusterCredentials(), target, { migrationsDir: failingDir }).then(
        () => {
          throw new Error('expected the migration to fail');
        },
        (error: unknown) => {
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).cause).toBeDefined();
        },
      );
    }, 120_000);
  });
});

/** Puts the real checksum back so the drift guard stops firing. */
async function restoreChecksum(pool: Pool, names: DatabaseNames): Promise<DatabaseNames> {
  const { createHash } = await import('node:crypto');
  const { readFile } = await import('node:fs/promises');
  const { MIGRATIONS_DIR } = await import('../../packages/database/src/migrate.js');
  const sql = await readFile(path.join(MIGRATIONS_DIR, '0002_rls.sql'), 'utf8');
  await pool.query('UPDATE schema_migrations SET checksum = $1 WHERE name = $2', [
    createHash('sha256').update(sql).digest('hex'),
    '0002_rls.sql',
  ]);
  return names;
}
