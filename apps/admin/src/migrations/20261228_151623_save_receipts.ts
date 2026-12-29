import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "cms"."save_receipts" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" text NOT NULL,
    "locale" text DEFAULT 'en' NOT NULL,
    "save_key" uuid NOT NULL,
    "actor" uuid NOT NULL,
    "operation" text NOT NULL,
    "collection" text NOT NULL,
    "document_id" uuid NOT NULL,
    "content_digest" text NOT NULL,
    "saved_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "save_receipts_tenant_locale_save_key_key" UNIQUE("tenant","locale","save_key"),
    CONSTRAINT "save_receipts_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "save_receipts_locale_check" CHECK (locale = 'en'),
    CONSTRAINT "save_receipts_operation_check" CHECK (operation in ('create', 'update', 'restore')),
    CONSTRAINT "save_receipts_digest_check" CHECK (content_digest ~ '^[0-9a-f]{64}$')
  );

  CREATE INDEX "save_receipts_created_at_idx" ON "cms"."save_receipts" USING btree ("created_at");

  REVOKE ALL ON cms.save_receipts FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
  GRANT SELECT, INSERT, DELETE ON cms.save_receipts TO cms_runtime;

  CREATE FUNCTION cms.prune_save_receipts() RETURNS trigger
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
  $$;
  REVOKE ALL ON FUNCTION cms.prune_save_receipts() FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
  CREATE TRIGGER prune_save_receipts AFTER INSERT ON cms.save_receipts
    FOR EACH ROW EXECUTE FUNCTION cms.prune_save_receipts();`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "cms"."save_receipts";
   DROP FUNCTION cms.prune_save_receipts();`);
}
