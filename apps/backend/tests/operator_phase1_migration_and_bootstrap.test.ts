import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { eq } from 'drizzle-orm';
import { adminAuditLogs, sessions, users } from '../src/drizzle/schema.js';
import { generateSessionToken, hashPassword, hashSessionToken, verifyPassword } from '../src/utils/crypto.js';
import { bootstrapOperator } from '../scripts/bootstrap-operator.js';
import { createTestApp } from './setup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, '../drizzle/migrations');
const rollbackFile = path.resolve(__dirname, '../drizzle/rollback/0005_operator_managed_model.down.sql');

async function executeSqlFile(client: PGlite, sqlContent: string) {
  const statements = sqlContent
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await client.exec(stmt);
  }
}

describe('Phase 1: Bootstrap CLI & Migration 0005 / Rollback Verification', () => {
  it('1. bootstrapOperator creates operator, stays idempotent on repeat run, promotes non-admin, and supports password rotation', async () => {
    const { db } = await createTestApp();

    // 1a. Reject weak/short password (<12 chars)
    await expect(
      bootstrapOperator(db as any, {
        email: 'op@platform.test',
        password: 'short',
      })
    ).rejects.toThrow('at least 12 characters');

    // 1b. Reject invalid email
    await expect(
      bootstrapOperator(db as any, {
        email: 'not-an-email',
        password: 'VeryStrongPassword123!',
      })
    ).rejects.toThrow();

    // 1c. Create operator
    const res1 = await bootstrapOperator(db as any, {
      email: '  Operator@Platform.Test ',
      password: 'VeryStrongPassword123!',
      fullName: 'Lead Operator',
    });
    expect(res1.action).toBe('created');
    expect(res1.user.email).toBe('operator@platform.test');
    expect(res1.user.isPlatformAdmin).toBe(true);
    expect(res1.user.isActive).toBe(true);

    // 1d. Repeat without rotatePassword -> 'unchanged'
    const res2 = await bootstrapOperator(db as any, {
      email: 'operator@platform.test',
      password: 'DifferentPassword123!',
    });
    expect(res2.action).toBe('unchanged');

    // Password remains original
    const [uAfterUnchanged] = await db
      .select()
      .from(users)
      .where(eq(users.id, res1.user.id));
    expect(await verifyPassword('VeryStrongPassword123!', uAfterUnchanged!.passwordHash)).toBe(true);

    // 1e. Rotate password clears active sessions and sets new Argon2id hash
    await db.insert(sessions).values({
      tokenHash: hashSessionToken(generateSessionToken()),
      userId: res1.user.id,
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    const res3 = await bootstrapOperator(db as any, {
      email: 'operator@platform.test',
      password: 'RotatedOperatorPassword456!',
      rotatePassword: true,
    });
    expect(res3.action).toBe('updated');
    expect(await db.select().from(sessions)).toHaveLength(0);

    const [uAfterRotate] = await db
      .select()
      .from(users)
      .where(eq(users.id, res1.user.id));
    expect(await verifyPassword('RotatedOperatorPassword456!', uAfterRotate!.passwordHash)).toBe(true);

    // 1f. Sole-operator invariant: cannot accidentally create or promote a 2nd admin without replaceExisting=true
    const legacyHash = await hashPassword('LegacyPass123!');
    const [legacyUser] = await db
      .insert(users)
      .values({
        email: 'promote-me@platform.test',
        passwordHash: legacyHash,
        fullName: 'Old Owner',
        isPlatformAdmin: false,
        isActive: false,
      })
      .returning();

    await expect(
      bootstrapOperator(db as any, {
        email: 'second-admin@platform.test',
        password: 'AnotherStrongPassword123!',
      })
    ).rejects.toThrow(/already exists/i);

    await expect(
      bootstrapOperator(db as any, {
        email: 'promote-me@platform.test',
        password: 'PromotedOperatorPassword789!',
      })
    ).rejects.toThrow(/already exists/i);

    await db.insert(sessions).values({
      tokenHash: hashSessionToken(generateSessionToken()),
      userId: legacyUser!.id,
      activeTenantId: null,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    // Explicit transfer (replaceExisting: true) demotes/deactivates prior admin and promotes new sole operator
    const promoted = await bootstrapOperator(db as any, {
      email: 'promote-me@platform.test',
      password: 'PromotedOperatorPassword789!',
      replaceExisting: true,
    });
    expect(promoted.action).toBe('promoted');
    expect(promoted.user.isPlatformAdmin).toBe(true);
    expect(promoted.user.isActive).toBe(true);
    expect(await db.select().from(sessions)).toHaveLength(0);

    const [priorAfterReplace] = await db.select().from(users).where(eq(users.id, res1.user.id));
    expect(priorAfterReplace!.isPlatformAdmin).toBe(false);
    expect(priorAfterReplace!.isActive).toBe(false);

    const audits = await db.select().from(adminAuditLogs);
    expect(audits.length).toBeGreaterThanOrEqual(4);
  });

  it('2. applies Migration 0005 over pre-0005 schema cleanly, preserves data, backfills contacts, revokes non-admins, and rolls back cleanly', async () => {
    const client = new PGlite();

    // Step A: Apply migrations 0000..0004 (pre-Phase-1 schema)
    const pre0005Files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql') && f < '0005_')
      .sort();

    expect(pre0005Files.length).toBeGreaterThanOrEqual(5);

    for (const file of pre0005Files) {
      const content = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
      await executeSqlFile(client, content);
    }

    // Step B: Seed pre-0005 production data (1 legacy owner + session, 1 existing admin + session, 2 tenants, 1 location, 1 campaign, 1 private feedback)
    const adminId = '11111111-1111-4111-8111-111111111111';
    const ownerId = '22222222-2222-4222-8222-222222222222';
    const tenantWithOwnerId = '33333333-3333-4333-8333-333333333333';
    const tenantOrphanId = '44444444-4444-4444-8444-444444444444';
    const locationId = '55555555-5555-4555-8555-555555555555';
    const campaignId = '66666666-6666-4666-8666-666666666666';
    const feedbackSessionId = '77777777-7777-4777-8777-777777777777';
    const feedbackId = '88888888-8888-4888-8888-888888888888';

    await client.query(
      `INSERT INTO users (id, email, password_hash, full_name, is_platform_admin) VALUES
        ($1, 'admin@platform.test', 'hash-admin', 'Admin User', true),
        ($2, 'owner@legacy.test', 'hash-owner', 'Legacy Shopkeeper', false)`,
      [adminId, ownerId]
    );

    await client.query(
      `INSERT INTO tenants (id, slug, display_name, status) VALUES
        ($1, 'legacy-salon', 'Legacy Salon', 'active'),
        ($2, 'orphan-spa', 'Orphan Spa', 'active')`,
      [tenantWithOwnerId, tenantOrphanId]
    );

    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan, status) VALUES ($1, 'pilot_free', 'active'), ($2, 'pilot_free', 'active')`,
      [tenantWithOwnerId, tenantOrphanId]
    );

    await client.query(
      `INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES
        ($1, $2, 'owner'),
        ($1, $3, 'manager')`,
      [tenantWithOwnerId, ownerId, adminId]
    );

    await client.query(
      `INSERT INTO sessions (token_hash, user_id, active_tenant_id, expires_at) VALUES
        ($1, $2, $3, NOW() + INTERVAL '1 day'),
        ($4, $5, $3, NOW() + INTERVAL '1 day')`,
      [
        hashSessionToken('seed-admin-session'),
        adminId,
        tenantWithOwnerId,
        hashSessionToken('seed-owner-session'),
        ownerId,
      ]
    );

    await client.query(
      `INSERT INTO locations (id, tenant_id, name, google_review_url, is_primary, is_active) VALUES
        ($1, $2, 'Main Salon', 'https://g.page/r/legacy/review', true, true)`,
      [locationId, tenantWithOwnerId]
    );

    await client.query(
      `INSERT INTO qr_campaigns (id, tenant_id, location_id, code, name, status) VALUES
        ($1, $2, $3, 'LEGACYQR01', 'Front Desk QR', 'active')`,
      [campaignId, tenantWithOwnerId, locationId]
    );

    await client.query(
      `INSERT INTO ephemeral_sessions (id, tenant_id, location_id, campaign_id, token_hash, issued_code, expires_at, feedback_submitted_at) VALUES
        ($1, $2, $3, $4, $5, 'LEGACYQR01', NOW() + INTERVAL '1 hour', NOW())`,
      [feedbackSessionId, tenantWithOwnerId, locationId, campaignId, hashSessionToken('seed-ephem')]
    );

    await client.query(
      `INSERT INTO private_feedback (id, tenant_id, location_id, campaign_id, session_id, rating, feedback_text, consent_given, status) VALUES
        ($1, $2, $3, $4, $5, 3, 'Historical private note preserved cleanly', true, 'new')`,
      [feedbackId, tenantWithOwnerId, locationId, campaignId, feedbackSessionId]
    );

    // Step C: Execute Migration 0005
    const migration0005Sql = fs.readFileSync(
      path.join(migrationsDir, '0005_operator_managed_model.sql'),
      'utf-8'
    );
    await executeSqlFile(client, migration0005Sql);

    // Assert zero destructive deletion of historical business/feedback records
    const tenantsRes = await client.query<{
      id: string;
      owner_contact_name: string | null;
      owner_contact_email: string | null;
    }>(`SELECT id, owner_contact_name, owner_contact_email FROM tenants ORDER BY slug ASC`);
    expect(tenantsRes.rows).toHaveLength(2);
    const legacyRow = tenantsRes.rows.find((r) => r.id === tenantWithOwnerId)!;
    const orphanRow = tenantsRes.rows.find((r) => r.id === tenantOrphanId)!;
    expect(legacyRow.owner_contact_email).toBe('owner@legacy.test');
    expect(legacyRow.owner_contact_name).toBe('Legacy Shopkeeper');
    expect(orphanRow.owner_contact_email).toBeNull();

    const feedbackRes = await client.query<{ feedback_text: string }>(
      `SELECT feedback_text FROM private_feedback WHERE id = $1`,
      [feedbackId]
    );
    expect(feedbackRes.rows).toHaveLength(1);
    expect(feedbackRes.rows[0]!.feedback_text).toBe('Historical private note preserved cleanly');

    // Assert non-admin users disabled, admin remains active
    const usersRes = await client.query<{ id: string; is_platform_admin: boolean; is_active: boolean }>(
      `SELECT id, is_platform_admin, is_active FROM users`
    );
    const migratedOwner = usersRes.rows.find((u) => u.id === ownerId)!;
    const migratedAdmin = usersRes.rows.find((u) => u.id === adminId)!;
    expect(migratedOwner.is_active).toBe(false);
    expect(migratedAdmin.is_active).toBe(true);

    // Assert non-admin session deleted while admin session survived
    const sessionsRes = await client.query<{ user_id: string }>(`SELECT user_id FROM sessions`);
    expect(sessionsRes.rows).toHaveLength(1);
    expect(sessionsRes.rows[0]!.user_id).toBe(adminId);

    // Assert default AI monthly quota = 200 on existing subscriptions
    const subsRes = await client.query<{ ai_monthly_quota: number }>(
      `SELECT ai_monthly_quota FROM subscriptions`
    );
    expect(subsRes.rows.every((s) => s.ai_monthly_quota === 200)).toBe(true);

    // Assert operator can hold a 0-tenant session (active_tenant_id = NULL) after 0005
    await client.query(
      `INSERT INTO sessions (token_hash, user_id, active_tenant_id, expires_at) VALUES
        ($1, $2, NULL, NOW() + INTERVAL '1 day')`,
      [hashSessionToken('admin-null-tenant-token'), adminId]
    );

    // Assert CHECK constraint check_ai_monthly_quota_non_negative & check_tenant_status
    await expect(
      client.query(`UPDATE subscriptions SET ai_monthly_quota = -1 WHERE tenant_id = $1`, [tenantWithOwnerId])
    ).rejects.toThrow();
    await expect(
      client.query(`UPDATE tenants SET status = 'invalid_status' WHERE id = $1`, [tenantWithOwnerId])
    ).rejects.toThrow();

    // Step D: Verify documented rollback script executes cleanly and preserves core business/feedback data
    const rollbackSql = fs.readFileSync(rollbackFile, 'utf-8');
    await client.exec(rollbackSql);

    const postRollbackFeedback = await client.query(`SELECT id FROM private_feedback WHERE id = $1`, [feedbackId]);
    expect(postRollbackFeedback.rows).toHaveLength(1);

    const postRollbackNullSessions = await client.query(
      `SELECT token_hash FROM sessions WHERE active_tenant_id IS NULL`
    );
    expect(postRollbackNullSessions.rows).toHaveLength(0);

    await client.close();
  });
});
