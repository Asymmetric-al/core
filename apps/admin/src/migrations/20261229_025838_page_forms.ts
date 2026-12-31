import { sql } from "@payloadcms/db-postgres";
import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "cms"."forms" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" varchar NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" varchar DEFAULT 'en' NOT NULL,
    "title" varchar NOT NULL,
    "purpose_locked" boolean DEFAULT false,
    "definition" jsonb NOT NULL,
    "confirmation_page_id" uuid,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "forms_site_identity_key" UNIQUE("tenant","site_id","locale","id"),
    CONSTRAINT "forms_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "forms_locale_check" CHECK (((locale)::text = 'en'::text))
  );

  CREATE TABLE "cms"."forms_rels" (
    "id" serial PRIMARY KEY NOT NULL,
    "order" integer,
    "parent_id" uuid NOT NULL,
    "path" varchar NOT NULL,
    "principal_links_id" uuid
  );

  ALTER TABLE "cms"."payload_locked_documents_rels" ADD COLUMN "forms_id" uuid;
  ALTER TABLE "cms"."forms" ADD CONSTRAINT "forms_site_id_site_presentations_id_fk" FOREIGN KEY ("site_id") REFERENCES "cms"."site_presentations"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "cms"."forms" ADD CONSTRAINT "forms_confirmation_page_id_pages_id_fk" FOREIGN KEY ("confirmation_page_id") REFERENCES "cms"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "cms"."forms" ADD CONSTRAINT "forms_site_same_tenant_fk" FOREIGN KEY ("site_id","tenant") REFERENCES "cms"."site_presentations"("id","tenant") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."forms_rels" ADD CONSTRAINT "forms_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "cms"."forms"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."forms_rels" ADD CONSTRAINT "forms_rels_principal_links_fk" FOREIGN KEY ("principal_links_id") REFERENCES "cms"."principal_links"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "forms_tenant_idx" ON "cms"."forms" USING btree ("tenant");
  CREATE INDEX "forms_site_idx" ON "cms"."forms" USING btree ("site_id");
  CREATE INDEX "forms_confirmation_page_idx" ON "cms"."forms" USING btree ("confirmation_page_id");
  CREATE INDEX "forms_updated_at_idx" ON "cms"."forms" USING btree ("updated_at");
  CREATE INDEX "forms_created_at_idx" ON "cms"."forms" USING btree ("created_at");
  CREATE INDEX "forms_rels_order_idx" ON "cms"."forms_rels" USING btree ("order");
  CREATE INDEX "forms_rels_parent_idx" ON "cms"."forms_rels" USING btree ("parent_id");
  CREATE INDEX "forms_rels_path_idx" ON "cms"."forms_rels" USING btree ("path");
  CREATE INDEX "forms_rels_principal_links_id_idx" ON "cms"."forms_rels" USING btree ("principal_links_id");
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_forms_fk" FOREIGN KEY ("forms_id") REFERENCES "cms"."forms"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_forms_id_idx" ON "cms"."payload_locked_documents_rels" USING btree ("forms_id");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE cms.forms IN ACCESS EXCLUSIVE MODE;
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM cms.forms)
      OR EXISTS (SELECT 1 FROM cms._pages_v WHERE version_layout @> '[{"blockType":"form"}]'::jsonb)
      OR EXISTS (SELECT 1 FROM cms.pages WHERE layout @> '[{"blockType":"form"}]'::jsonb)
    THEN
      RAISE EXCEPTION 'Restore the backup or roll forward. Forms or saved placements still exist.';
    END IF;
  END $$;
  ALTER TABLE cms.payload_locked_documents_rels DROP COLUMN forms_id;
  DROP TABLE cms.forms_rels;
  DROP TABLE cms.forms;`);
}
