import { sql } from "@payloadcms/db-postgres";
import type { MigrateUpArgs, MigrateDownArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
   CREATE TABLE "cms"."page_checkpoints" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" text NOT NULL,
    "locale" text DEFAULT 'en' NOT NULL,
    "page_id" uuid NOT NULL,
    "version_id" uuid NOT NULL,
    "actor" uuid NOT NULL,
    "cause" text NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "page_checkpoints_event_key" UNIQUE("tenant","locale","page_id","version_id","cause"),
    CONSTRAINT "page_checkpoints_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "page_checkpoints_locale_check" CHECK (locale = 'en'),
    CONSTRAINT "page_checkpoints_cause_check" CHECK (cause in ('saved', 'autosave', 'taken_over', 'conflict', 'before_restore', 'restored'))
  );

  ALTER TABLE "cms"."page_checkpoints" ADD CONSTRAINT "page_checkpoints_version_id__pages_v_id_fk" FOREIGN KEY ("version_id") REFERENCES "cms"."_pages_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "page_checkpoints_version_idx" ON "cms"."page_checkpoints" USING btree ("version_id");

  REVOKE ALL ON cms.page_checkpoints FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
  GRANT SELECT, INSERT, DELETE ON cms.page_checkpoints TO cms_runtime;`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  LOCK TABLE cms.page_checkpoints IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT FROM cms.page_checkpoints) THEN
      RAISE EXCEPTION 'Preserve page history before removing checkpoints';
    END IF;
  END $$;
  DROP TABLE cms.page_checkpoints;`);
}
