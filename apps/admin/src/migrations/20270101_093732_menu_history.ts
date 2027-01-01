import { sql } from "@payloadcms/db-postgres";
import type { MigrateUpArgs, MigrateDownArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  REVOKE DELETE ON cms.page_checkpoints FROM cms_runtime;
  CREATE INDEX "page_history_order_idx" ON "cms"."_pages_v" USING btree ("parent_id","updated_at","id");
  CREATE TABLE "cms"."menu_checkpoints" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" text NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" text DEFAULT 'en' NOT NULL,
    "menu_id" uuid NOT NULL,
    "saved_at" timestamp with time zone NOT NULL,
    "snapshot" jsonb NOT NULL,
    "actor" uuid,
    "cause" text NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "menu_checkpoints_event_key" UNIQUE("menu_id","saved_at","cause"),
    CONSTRAINT "menu_checkpoints_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "menu_checkpoints_locale_check" CHECK (locale = 'en'),
    CONSTRAINT "menu_checkpoints_cause_check" CHECK (cause in ('saved','taken_over','conflict','before_restore','restored'))
  );

  ALTER TABLE "cms"."menu_checkpoints" ADD CONSTRAINT "menu_checkpoints_menu_id_navigation_id_fk" FOREIGN KEY ("menu_id") REFERENCES "cms"."navigation"("id") ON DELETE cascade ON UPDATE no action;
  REVOKE ALL ON cms.menu_checkpoints FROM PUBLIC, anon, authenticated, service_role, cms_runtime;
  GRANT SELECT, INSERT, DELETE ON cms.menu_checkpoints TO cms_runtime;`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  LOCK TABLE cms.menu_checkpoints IN ACCESS EXCLUSIVE MODE;
  DO $$ BEGIN
    IF EXISTS (SELECT FROM cms.menu_checkpoints) THEN
      RAISE EXCEPTION 'Preserve menu history before removing checkpoints';
    END IF;
  END $$;
  GRANT DELETE ON cms.page_checkpoints TO cms_runtime;
  DROP INDEX cms.page_history_order_idx;
  DROP TABLE cms.menu_checkpoints;`);
}
