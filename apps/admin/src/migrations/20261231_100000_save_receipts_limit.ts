import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  CREATE OR REPLACE FUNCTION cms.prune_save_receipts() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    WITH expired AS MATERIALIZED (
      SELECT tenant, locale, save_key FROM cms.save_receipts
       WHERE created_at < now() - interval '2 days'
         AND (operation <> 'create' OR created_at < now() - interval '30 days')
       ORDER BY created_at
       LIMIT 50 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM cms.save_receipts AS receipt
    USING expired
    WHERE (receipt.tenant, receipt.locale, receipt.save_key)
        = (expired.tenant, expired.locale, expired.save_key);
    RETURN NULL;
  END;
  $$;`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  CREATE OR REPLACE FUNCTION cms.prune_save_receipts() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    DELETE FROM cms.save_receipts AS receipt
    USING (
      SELECT tenant, locale, save_key FROM cms.save_receipts
       WHERE created_at < now() - interval '2 days'
         AND (operation <> 'create' OR created_at < now() - interval '30 days')
       ORDER BY created_at
       LIMIT 50 FOR UPDATE SKIP LOCKED
    ) AS expired
    WHERE (receipt.tenant, receipt.locale, receipt.save_key)
        = (expired.tenant, expired.locale, expired.save_key);
    RETURN NULL;
  END;
  $$;`);
}
