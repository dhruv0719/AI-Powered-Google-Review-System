import { describe, it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, '../drizzle/migrations');
const rollbackDir = path.resolve(__dirname, '../drizzle/rollback');

interface TenantColumnInfo {
  column_name: string;
  data_type: string;
  udt_name: string;
  character_maximum_length: number | null;
  is_nullable: string;
  column_default: string | null;
}

interface TenantBaseRow {
  id: string;
  slug: string;
  display_name: string;
  logo_url: string | null;
  brand_color: string | null;
  status: string;
  owner_contact_name: string | null;
  owner_contact_email: string | null;
  owner_contact_phone: string | null;
  operator_notes: string | null;
  created_at: string;
  updated_at: string;
}

interface TenantProfileRow {
  id: string;
  business_category: string | null;
  business_description: string | null;
  brand_voice: string;
  preferred_language: string;
  custom_ai_instructions: string | null;
  restricted_claims: string | null;
}

async function executeMigrationFile(client: PGlite, sqlContent: string) {
  const statements = sqlContent
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean);

  for (const statement of statements) {
    await client.exec(statement);
  }
}

async function getTenantColumns(client: PGlite): Promise<TenantColumnInfo[]> {
  const result = await client.query<TenantColumnInfo>(
    `SELECT
       column_name,
       data_type,
       udt_name,
       character_maximum_length,
       is_nullable,
       column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'tenants'
     ORDER BY column_name`
  );
  return result.rows.map((row) => ({
    column_name: String(row.column_name),
    data_type: String(row.data_type),
    udt_name: String(row.udt_name),
    character_maximum_length:
      row.character_maximum_length === null || row.character_maximum_length === undefined
        ? null
        : Number(row.character_maximum_length),
    is_nullable: String(row.is_nullable),
    column_default:
      row.column_default === null || row.column_default === undefined
        ? null
        : String(row.column_default),
  }));
}

async function getTenantCheckConstraints(client: PGlite) {
  const result = await client.query<{ conname: string; definition: string }>(
    `SELECT c.conname, pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname = 'tenants'
       AND c.contype = 'c'
     ORDER BY c.conname`
  );
  return result.rows.map((row) => ({
    conname: String(row.conname),
    definition: String(row.definition),
  }));
}

async function getTenantBaseRows(client: PGlite): Promise<TenantBaseRow[]> {
  const result = await client.query<TenantBaseRow>(
    `SELECT
       id::text AS id,
       slug,
       display_name,
       logo_url,
       brand_color,
       status,
       owner_contact_name,
       owner_contact_email,
       owner_contact_phone,
       operator_notes,
       created_at::text AS created_at,
       updated_at::text AS updated_at
     FROM tenants
     ORDER BY slug`
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    slug: String(row.slug),
    display_name: String(row.display_name),
    logo_url: row.logo_url === null ? null : String(row.logo_url),
    brand_color: row.brand_color === null ? null : String(row.brand_color),
    status: String(row.status),
    owner_contact_name:
      row.owner_contact_name === null ? null : String(row.owner_contact_name),
    owner_contact_email:
      row.owner_contact_email === null ? null : String(row.owner_contact_email),
    owner_contact_phone:
      row.owner_contact_phone === null ? null : String(row.owner_contact_phone),
    operator_notes: row.operator_notes === null ? null : String(row.operator_notes),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }));
}

async function getTenantProfileRows(client: PGlite): Promise<TenantProfileRow[]> {
  const result = await client.query<TenantProfileRow>(
    `SELECT
       id::text AS id,
       business_category,
       business_description,
       brand_voice,
       preferred_language,
       custom_ai_instructions,
       restricted_claims
     FROM tenants
     ORDER BY slug`
  );
  return result.rows.map((row) => ({
    id: String(row.id),
    business_category:
      row.business_category === null ? null : String(row.business_category),
    business_description:
      row.business_description === null ? null : String(row.business_description),
    brand_voice: String(row.brand_voice),
    preferred_language: String(row.preferred_language),
    custom_ai_instructions:
      row.custom_ai_instructions === null ? null : String(row.custom_ai_instructions),
    restricted_claims:
      row.restricted_claims === null ? null : String(row.restricted_claims),
  }));
}

describe('Migration 0007 business AI profile rollback safety', () => {
  it('applies 0007 over pre-migration tenants, preserves data, rolls back to the original schema, and reapplies cleanly', async () => {
    const client = new PGlite();

    try {
      // 1. Apply the real pre-migration schema (0000 through 0006).
      const preMigrationFiles = fs
        .readdirSync(migrationsDir)
        .filter((file) => file.endsWith('.sql') && file < '0007_')
        .sort();

      expect(preMigrationFiles).toEqual([
        '0000_melted_lorna_dane.sql',
        '0001_eager_turbo.sql',
        '0002_harsh_blindfold.sql',
        '0003_add_feedback_idempotency.sql',
        '0004_add_ai_drafts_and_quota.sql',
        '0005_operator_managed_model.sql',
        '0006_ai_quota_reservations.sql',
      ]);

      for (const file of preMigrationFiles) {
        await executeMigrationFile(
          client,
          fs.readFileSync(path.join(migrationsDir, file), 'utf-8')
        );
      }

      const preColumns = await getTenantColumns(client);
      const preConstraintNames = (await getTenantCheckConstraints(client)).map(
        (constraint) => constraint.conname
      );
      expect(preColumns.map((column) => column.column_name)).not.toContain('brand_voice');
      expect(preColumns.map((column) => column.column_name)).not.toContain('preferred_language');
      expect(preConstraintNames).toEqual(['check_tenant_status']);

      // 2. Seed representative existing tenant data before applying 0007.
      const tenantAId = '11111111-1111-4111-8111-111111111111';
      const tenantBId = '22222222-2222-4222-8222-222222222222';
      await client.query(
        `INSERT INTO tenants (
           id, slug, display_name, logo_url, brand_color, status,
           owner_contact_name, owner_contact_email, owner_contact_phone,
           operator_notes, created_at, updated_at
         ) VALUES
           ($1, 'legacy-cafe', 'Legacy Cafe', 'https://cdn.example.test/logo.png', '#123ABC',
            'active', 'Asha Owner', 'asha@example.test', '+911234567890',
            'Preserved operator note', '2025-01-02T03:04:05.000Z', '2025-01-03T04:05:06.000Z'),
           ($2, 'suspended-spa', 'Suspended Spa', NULL, '#2563EB', 'suspended',
            NULL, NULL, NULL, NULL, '2025-02-03T04:05:06.000Z', '2025-02-04T05:06:07.000Z')`,
        [tenantAId, tenantBId]
      );

      const preBaseRows = await getTenantBaseRows(client);
      expect(preBaseRows).toHaveLength(2);
      expect(preBaseRows[0]!.slug).toBe('legacy-cafe');
      expect(preBaseRows[0]!.owner_contact_email).toBe('asha@example.test');
      expect(preBaseRows[0]!.operator_notes).toBe('Preserved operator note');
      expect(preBaseRows[1]!.status).toBe('suspended');

      // 3. Apply the actual migration 0007 SQL.
      const migration0007Sql = fs.readFileSync(
        path.join(migrationsDir, '0007_amused_tyrannus.sql'),
        'utf-8'
      );
      await executeMigrationFile(client, migration0007Sql);

      const postUpColumns = await getTenantColumns(client);
      const postUpColumnMap = new Map(
        postUpColumns.map((column) => [column.column_name, column])
      );

      expect(postUpColumnMap.get('business_category')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 80,
        is_nullable: 'YES',
        column_default: null,
      });
      expect(postUpColumnMap.get('business_description')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 500,
        is_nullable: 'YES',
        column_default: null,
      });
      expect(postUpColumnMap.get('brand_voice')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 30,
        is_nullable: 'NO',
      });
      expect(postUpColumnMap.get('brand_voice')!.column_default).toContain(
        'friendly_professional'
      );
      expect(postUpColumnMap.get('preferred_language')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 10,
        is_nullable: 'NO',
      });
      expect(postUpColumnMap.get('preferred_language')!.column_default).toContain("'en'");
      expect(postUpColumnMap.get('custom_ai_instructions')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 1000,
        is_nullable: 'YES',
        column_default: null,
      });
      expect(postUpColumnMap.get('restricted_claims')).toMatchObject({
        data_type: 'character varying',
        character_maximum_length: 1000,
        is_nullable: 'YES',
        column_default: null,
      });

      const postUpConstraints = await getTenantCheckConstraints(client);
      const postUpConstraintNames = postUpConstraints.map((constraint) => constraint.conname);
      expect(postUpConstraintNames).toEqual([
        'check_brand_voice',
        'check_preferred_language',
        'check_tenant_status',
      ]);

      // Existing tenants keep every original value and receive the column defaults.
      expect(await getTenantBaseRows(client)).toEqual(preBaseRows);
      expect(await getTenantProfileRows(client)).toEqual([
        {
          id: tenantAId,
          business_category: null,
          business_description: null,
          brand_voice: 'friendly_professional',
          preferred_language: 'en',
          custom_ai_instructions: null,
          restricted_claims: null,
        },
        {
          id: tenantBId,
          business_category: null,
          business_description: null,
          brand_voice: 'friendly_professional',
          preferred_language: 'en',
          custom_ai_instructions: null,
          restricted_claims: null,
        },
      ]);

      // Insert a new tenant and verify defaults plus all profile column behavior.
      const tenantCId = '33333333-3333-4333-8333-333333333333';
      const inserted = await client.query<TenantProfileRow>(
        `INSERT INTO tenants (id, slug, display_name)
         VALUES ($1, 'profile-check', 'Profile Check')
         RETURNING
           id::text AS id,
           business_category,
           business_description,
           brand_voice,
           preferred_language,
           custom_ai_instructions,
           restricted_claims`,
        [tenantCId]
      );
      expect(inserted.rows[0]).toEqual({
        id: tenantCId,
        business_category: null,
        business_description: null,
        brand_voice: 'friendly_professional',
        preferred_language: 'en',
        custom_ai_instructions: null,
        restricted_claims: null,
      });

      const baseRowsAfterUp = await getTenantBaseRows(client);
      expect(baseRowsAfterUp).toHaveLength(3);

      const validBrandVoices = [
        'friendly_professional',
        'professional',
        'friendly',
        'premium',
        'casual',
        'warm_casual',
      ];
      for (const brandVoice of validBrandVoices) {
        const result = await client.query<{ brand_voice: string }>(
          `UPDATE tenants SET brand_voice = $1 WHERE id = $2 RETURNING brand_voice`,
          [brandVoice, tenantCId]
        );
        expect(result.rows[0]!.brand_voice).toBe(brandVoice);
      }

      for (const invalidBrandVoice of [
        '',
        'FRIENDLY_PROFESSIONAL',
        'sarcastic',
        'friendly professional',
      ]) {
        await expect(
          client.query(`UPDATE tenants SET brand_voice = $1 WHERE id = $2`, [
            invalidBrandVoice,
            tenantCId,
          ])
        ).rejects.toThrow();
      }

      const validPreferredLanguages = [
        'en',
        'hi',
        'gu',
        'eng',
        'en-us',
        'hi-latn',
        'zh-hant',
      ];
      for (const preferredLanguage of validPreferredLanguages) {
        const result = await client.query<{ preferred_language: string }>(
          `UPDATE tenants SET preferred_language = $1 WHERE id = $2 RETURNING preferred_language`,
          [preferredLanguage, tenantCId]
        );
        expect(result.rows[0]!.preferred_language).toBe(preferredLanguage);
      }

      for (const invalidPreferredLanguage of [
        '',
        'e',
        'EN',
        'english',
        'en_US',
        'en-a',
        '12',
      ]) {
        await expect(
          client.query(`UPDATE tenants SET preferred_language = $1 WHERE id = $2`, [
            invalidPreferredLanguage,
            tenantCId,
          ])
        ).rejects.toThrow();
      }

      const boundedColumns = [
        ['business_category', 80],
        ['business_description', 500],
        ['custom_ai_instructions', 1000],
        ['restricted_claims', 1000],
      ] as const;
      for (const [column, maxLength] of boundedColumns) {
        const maxValue = 'x'.repeat(maxLength);
        const accepted = await client.query<Record<string, string>>(
          `UPDATE tenants SET ${column} = $1 WHERE id = $2 RETURNING ${column}`,
          [maxValue, tenantCId]
        );
        expect(accepted.rows[0]![column]).toBe(maxValue);
        await expect(
          client.query(`UPDATE tenants SET ${column} = $1 WHERE id = $2`, [
            'x'.repeat(maxLength + 1),
            tenantCId,
          ])
        ).rejects.toThrow();
      }

      const updated = await client.query<TenantProfileRow>(
        `UPDATE tenants
         SET business_category = 'Bakery',
             business_description = 'Fresh bread and pastries',
             brand_voice = 'premium',
             preferred_language = 'hi-latn',
             custom_ai_instructions = 'Mention the morning bake',
             restricted_claims = 'free money'
         WHERE id = $1
         RETURNING
           id::text AS id,
           business_category,
           business_description,
           brand_voice,
           preferred_language,
           custom_ai_instructions,
           restricted_claims`,
        [tenantCId]
      );
      expect(updated.rows[0]).toEqual({
        id: tenantCId,
        business_category: 'Bakery',
        business_description: 'Fresh bread and pastries',
        brand_voice: 'premium',
        preferred_language: 'hi-latn',
        custom_ai_instructions: 'Mention the morning bake',
        restricted_claims: 'free money',
      });

      // 4. Execute the actual rollback SQL and verify the pre-0007 schema/data return.
      const rollback0007Sql = fs.readFileSync(
        path.join(rollbackDir, '0007_amused_tyrannus.down.sql'),
        'utf-8'
      );
      await client.exec(rollback0007Sql);

      expect(await getTenantColumns(client)).toEqual(preColumns);
      expect(
        (await getTenantCheckConstraints(client)).map((constraint) => constraint.conname)
      ).toEqual(preConstraintNames);
      expect(await getTenantBaseRows(client)).toEqual(baseRowsAfterUp);
      await expect(client.query(`SELECT brand_voice FROM tenants LIMIT 1`)).rejects.toThrow();

      // 5. Reapply migration 0007 and verify schema, constraints, defaults, and data again.
      await executeMigrationFile(client, migration0007Sql);

      expect(await getTenantColumns(client)).toEqual(postUpColumns);
      const postReapplyConstraints = await getTenantCheckConstraints(client);
      expect(postReapplyConstraints).toEqual(postUpConstraints);
      expect(await getTenantBaseRows(client)).toEqual(baseRowsAfterUp);

      const reAppliedProfiles = await getTenantProfileRows(client);
      expect(reAppliedProfiles).toEqual([
        {
          id: tenantAId,
          business_category: null,
          business_description: null,
          brand_voice: 'friendly_professional',
          preferred_language: 'en',
          custom_ai_instructions: null,
          restricted_claims: null,
        },
        {
          id: tenantCId,
          business_category: null,
          business_description: null,
          brand_voice: 'friendly_professional',
          preferred_language: 'en',
          custom_ai_instructions: null,
          restricted_claims: null,
        },
        {
          id: tenantBId,
          business_category: null,
          business_description: null,
          brand_voice: 'friendly_professional',
          preferred_language: 'en',
          custom_ai_instructions: null,
          restricted_claims: null,
        },
      ]);

      await expect(
        client.query(`UPDATE tenants SET brand_voice = 'invalid_voice' WHERE id = $1`, [
          tenantCId,
        ])
      ).rejects.toThrow();
      await expect(
        client.query(`UPDATE tenants SET preferred_language = 'EN_US' WHERE id = $1`, [
          tenantCId,
        ])
      ).rejects.toThrow();

      const reAppliedUpdate = await client.query<{ brand_voice: string; preferred_language: string }>(
        `UPDATE tenants
         SET brand_voice = 'casual', preferred_language = 'gu'
         WHERE id = $1
         RETURNING brand_voice, preferred_language`,
        [tenantCId]
      );
      expect(reAppliedUpdate.rows[0]).toEqual({
        brand_voice: 'casual',
        preferred_language: 'gu',
      });
    } finally {
      await client.close();
    }
  });
});
