import { sql } from "@payloadcms/db-postgres";
import type { MigrateUpArgs, MigrateDownArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  CREATE TYPE "cms"."enum_navigation_items_links_site_path" AS ENUM('/', '/#support-our-ministry', '/privacy', '/terms', '/cookies');
  CREATE TYPE "cms"."enum_navigation_items_kind" AS ENUM('link', 'group');
  CREATE TYPE "cms"."enum_navigation_items_site_path" AS ENUM('/', '/#support-our-ministry', '/privacy', '/terms', '/cookies');
  CREATE TYPE "cms"."enum_navigation_purpose" AS ENUM('primary', 'footer');
  CREATE TABLE "cms"."navigation_items_links" (
    "_order" integer NOT NULL,
    "_parent_id" varchar NOT NULL,
    "id" varchar PRIMARY KEY NOT NULL,
    "label" varchar,
    "page_id" uuid,
    "site_path" "cms"."enum_navigation_items_links_site_path",
    "href" varchar,
    "open_in_new_tab" boolean DEFAULT false
  );

  GRANT SELECT, INSERT, UPDATE, DELETE ON cms.navigation_items_links TO cms_runtime;
  ALTER TABLE "cms"."navigation_items" ADD COLUMN "kind" "cms"."enum_navigation_items_kind" DEFAULT 'link' NOT NULL;
  ALTER TABLE "cms"."navigation_items" ADD COLUMN "site_path" "cms"."enum_navigation_items_site_path";
  ALTER TABLE "cms"."navigation_items" ADD COLUMN "prominent" boolean DEFAULT false;
  ALTER TABLE "cms"."navigation" ADD COLUMN "purpose" "cms"."enum_navigation_purpose" DEFAULT 'primary' NOT NULL;
  ALTER TABLE "cms"."navigation_items_links" ADD CONSTRAINT "navigation_items_links_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "cms"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "cms"."navigation_items_links" ADD CONSTRAINT "navigation_items_links_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "cms"."navigation_items"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "navigation_items_links_order_idx" ON "cms"."navigation_items_links" USING btree ("_order");
  CREATE INDEX "navigation_items_links_parent_id_idx" ON "cms"."navigation_items_links" USING btree ("_parent_id");
  CREATE INDEX "navigation_items_links_page_idx" ON "cms"."navigation_items_links" USING btree ("page_id");
  ALTER TABLE "cms"."navigation" ADD CONSTRAINT "navigation_site_required_check" CHECK ((site_id IS NOT NULL));`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  ALTER TABLE "cms"."navigation_items_links" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "cms"."navigation_items_links" CASCADE;
  ALTER TABLE "cms"."navigation" DROP CONSTRAINT "navigation_site_required_check";
  ALTER TABLE "cms"."navigation_items" DROP COLUMN "kind";
  ALTER TABLE "cms"."navigation_items" DROP COLUMN "site_path";
  ALTER TABLE "cms"."navigation_items" DROP COLUMN "prominent";
  ALTER TABLE "cms"."navigation" DROP COLUMN "purpose";
  DROP TYPE "cms"."enum_navigation_items_links_site_path";
  DROP TYPE "cms"."enum_navigation_items_kind";
  DROP TYPE "cms"."enum_navigation_items_site_path";
  DROP TYPE "cms"."enum_navigation_purpose";`);
}
