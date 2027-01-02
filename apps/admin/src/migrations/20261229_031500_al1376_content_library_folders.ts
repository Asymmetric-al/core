import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   SET LOCAL lock_timeout = '5s';
   CREATE TABLE "cms"."library_folders" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" varchar NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" varchar DEFAULT 'en' NOT NULL,
    "name" varchar NOT NULL,
    "normalized_name" varchar NOT NULL,
    "parent_id" uuid,
    "revision" numeric DEFAULT 1 NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "library_folders_id_scope_key" UNIQUE("id","tenant","site_id","locale"),
    CONSTRAINT "library_folders_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "library_folders_locale_check" CHECK (((locale)::text = 'en'::text)),
    CONSTRAINT "library_folders_revision_check" CHECK (((revision >= (1)::numeric) AND (revision = trunc(revision)))),
    CONSTRAINT "library_folders_no_self_parent_check" CHECK (((parent_id IS NULL) OR (parent_id <> id)))
  );

  CREATE TABLE "cms"."library_placements" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" varchar NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" varchar DEFAULT 'en' NOT NULL,
    "page_id" uuid NOT NULL,
    "folder_id" uuid NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "library_placements_page_key" UNIQUE("page_id"),
    CONSTRAINT "library_placements_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "library_placements_locale_check" CHECK (((locale)::text = 'en'::text))
  );

  CREATE TABLE "cms"."library_folder_audit" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" text NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" text DEFAULT 'en' NOT NULL,
    "actor" uuid NOT NULL,
    "command_key" uuid NOT NULL,
    "action" text NOT NULL,
    "folder_id" uuid,
    "from_parent_id" uuid,
    "to_parent_id" uuid,
    "item_count" integer DEFAULT 0 NOT NULL,
    "child_folder_count" integer DEFAULT 0 NOT NULL,
    "consequence_digest" text,
    "revision" integer,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "library_folder_audit_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "library_folder_audit_locale_check" CHECK (locale = 'en'),
    CONSTRAINT "library_folder_audit_action_check" CHECK (action in ('create', 'rename', 'move_folder', 'move_items', 'remove')),
    CONSTRAINT "library_folder_audit_counts_check" CHECK (item_count >= 0 and child_folder_count >= 0)
  );

  REVOKE ALL ON cms.library_folder_audit FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
  GRANT SELECT, INSERT ON cms.library_folder_audit TO cms_runtime;

  ALTER TABLE "cms"."pages" ADD CONSTRAINT "pages_id_tenant_site_key" UNIQUE("id","tenant","site_id");
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD COLUMN "library_folders_id" uuid;
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD COLUMN "library_placements_id" uuid;
  ALTER TABLE "cms"."save_receipts" ADD COLUMN "result" jsonb;
  ALTER TABLE "cms"."library_folders" ADD CONSTRAINT "library_folders_site_id_site_presentations_id_fk" FOREIGN KEY ("site_id") REFERENCES "cms"."site_presentations"("id") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_folders" ADD CONSTRAINT "library_folders_parent_id_library_folders_id_fk" FOREIGN KEY ("parent_id") REFERENCES "cms"."library_folders"("id") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_folders" ADD CONSTRAINT "library_folders_site_same_tenant_fk" FOREIGN KEY ("site_id","tenant") REFERENCES "cms"."site_presentations"("id","tenant") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_folders" ADD CONSTRAINT "library_folders_parent_same_scope_fk" FOREIGN KEY ("parent_id","tenant","site_id","locale") REFERENCES "cms"."library_folders"("id","tenant","site_id","locale") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_site_id_site_presentations_id_fk" FOREIGN KEY ("site_id") REFERENCES "cms"."site_presentations"("id") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "cms"."pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_folder_id_library_folders_id_fk" FOREIGN KEY ("folder_id") REFERENCES "cms"."library_folders"("id") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_site_same_tenant_fk" FOREIGN KEY ("site_id","tenant") REFERENCES "cms"."site_presentations"("id","tenant") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_page_same_scope_fk" FOREIGN KEY ("page_id","tenant","site_id") REFERENCES "cms"."pages"("id","tenant","site_id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."library_placements" ADD CONSTRAINT "library_placements_folder_same_scope_fk" FOREIGN KEY ("folder_id","tenant","site_id","locale") REFERENCES "cms"."library_folders"("id","tenant","site_id","locale") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."library_folder_audit" ADD CONSTRAINT "library_folder_audit_site_fk" FOREIGN KEY ("site_id","tenant") REFERENCES "cms"."site_presentations"("id","tenant") ON DELETE restrict ON UPDATE no action;
  CREATE INDEX "library_folders_tenant_idx" ON "cms"."library_folders" USING btree ("tenant");
  CREATE INDEX "library_folders_site_idx" ON "cms"."library_folders" USING btree ("site_id");
  CREATE INDEX "library_folders_normalized_name_idx" ON "cms"."library_folders" USING btree ("normalized_name");
  CREATE INDEX "library_folders_parent_idx" ON "cms"."library_folders" USING btree ("parent_id");
  CREATE INDEX "library_folders_updated_at_idx" ON "cms"."library_folders" USING btree ("updated_at");
  CREATE INDEX "library_folders_created_at_idx" ON "cms"."library_folders" USING btree ("created_at");
  CREATE UNIQUE INDEX "library_folders_root_name_key" ON "cms"."library_folders" USING btree ("tenant","site_id","locale","normalized_name") WHERE parent_id IS NULL;
  CREATE UNIQUE INDEX "library_folders_child_name_key" ON "cms"."library_folders" USING btree ("tenant","site_id","locale","parent_id","normalized_name");
  CREATE INDEX "library_folders_scope_idx" ON "cms"."library_folders" USING btree ("tenant","site_id","locale");
  CREATE INDEX "library_placements_tenant_idx" ON "cms"."library_placements" USING btree ("tenant");
  CREATE INDEX "library_placements_site_idx" ON "cms"."library_placements" USING btree ("site_id");
  CREATE INDEX "library_placements_page_idx" ON "cms"."library_placements" USING btree ("page_id");
  CREATE INDEX "library_placements_folder_idx" ON "cms"."library_placements" USING btree ("folder_id");
  CREATE INDEX "library_placements_updated_at_idx" ON "cms"."library_placements" USING btree ("updated_at");
  CREATE INDEX "library_placements_created_at_idx" ON "cms"."library_placements" USING btree ("created_at");
  CREATE INDEX "library_placements_folder_scope_idx" ON "cms"."library_placements" USING btree ("tenant","site_id","locale","folder_id","page_id");
  CREATE INDEX "library_placements_scope_page_idx" ON "cms"."library_placements" USING btree ("tenant","site_id","locale","page_id");
  CREATE INDEX "library_folder_audit_scope_idx" ON "cms"."library_folder_audit" USING btree ("tenant","site_id","created_at");
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_library_folders_fk" FOREIGN KEY ("library_folders_id") REFERENCES "cms"."library_folders"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_library_placements_fk" FOREIGN KEY ("library_placements_id") REFERENCES "cms"."library_placements"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "pages_library_scope_idx" ON "cms"."pages" USING btree ("tenant","site_id","family","updated_at","id");
  CREATE INDEX "payload_locked_documents_rels_library_folders_id_idx" ON "cms"."payload_locked_documents_rels" USING btree ("library_folders_id");
  CREATE INDEX "payload_locked_documents_rels_library_placements_id_idx" ON "cms"."payload_locked_documents_rels" USING btree ("library_placements_id");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE cms.library_folders, cms.library_placements, cms.library_folder_audit IN ACCESS EXCLUSIVE MODE;
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM cms.library_folders)
      OR EXISTS (SELECT 1 FROM cms.library_placements)
      OR EXISTS (SELECT 1 FROM cms.library_folder_audit)
    THEN
      RAISE EXCEPTION 'Restore the backup or roll forward. Content library folders or audit records still exist.';
    END IF;
  END $$;
  ALTER TABLE "cms"."payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_library_folders_fk";
  ALTER TABLE "cms"."payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_library_placements_fk";
  DROP INDEX "cms"."pages_library_scope_idx";
  DROP INDEX "cms"."payload_locked_documents_rels_library_folders_id_idx";
  DROP INDEX "cms"."payload_locked_documents_rels_library_placements_id_idx";
  ALTER TABLE "cms"."payload_locked_documents_rels" DROP COLUMN "library_folders_id";
  ALTER TABLE "cms"."payload_locked_documents_rels" DROP COLUMN "library_placements_id";
  DROP TABLE "cms"."library_placements";
  DROP TABLE "cms"."library_folders";
  DROP TABLE "cms"."library_folder_audit";
  ALTER TABLE "cms"."pages" DROP CONSTRAINT "pages_id_tenant_site_key";
  ALTER TABLE "cms"."save_receipts" DROP COLUMN "result";`);
}
