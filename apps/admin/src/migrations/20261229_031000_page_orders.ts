import { sql } from "@payloadcms/db-postgres";

import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  CREATE TABLE "cms"."page_orders" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "tenant" varchar NOT NULL,
    "site_id" uuid NOT NULL,
    "locale" varchar DEFAULT 'en' NOT NULL,
    "page_id" uuid NOT NULL,
    "position" numeric DEFAULT 0 NOT NULL,
    "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "page_orders_page_key" UNIQUE("tenant","site_id","locale","page_id"),
    CONSTRAINT "page_orders_tenant_check" CHECK (((tenant IS NOT NULL) AND ((tenant)::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text))),
    CONSTRAINT "page_orders_locale_check" CHECK (((locale)::text = 'en'::text)),
    CONSTRAINT "page_orders_position_check" CHECK (("position" >= (0)::numeric))
  );

  CREATE TABLE "cms"."page_orders_rels" (
    "id" serial PRIMARY KEY NOT NULL,
    "order" integer,
    "parent_id" uuid NOT NULL,
    "path" varchar NOT NULL,
    "principal_links_id" uuid
  );

  ALTER TABLE "cms"."payload_locked_documents_rels" ADD COLUMN "page_orders_id" uuid;
  ALTER TABLE "cms"."page_orders" ADD CONSTRAINT "page_orders_site_id_site_presentations_id_fk" FOREIGN KEY ("site_id") REFERENCES "cms"."site_presentations"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "cms"."page_orders" ADD CONSTRAINT "page_orders_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "cms"."pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."page_orders" ADD CONSTRAINT "page_orders_site_same_tenant_fk" FOREIGN KEY ("site_id","tenant") REFERENCES "cms"."site_presentations"("id","tenant") ON DELETE restrict ON UPDATE no action;
  ALTER TABLE "cms"."page_orders_rels" ADD CONSTRAINT "page_orders_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "cms"."page_orders"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "cms"."page_orders_rels" ADD CONSTRAINT "page_orders_rels_principal_links_fk" FOREIGN KEY ("principal_links_id") REFERENCES "cms"."principal_links"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "page_orders_tenant_idx" ON "cms"."page_orders" USING btree ("tenant");
  CREATE INDEX "page_orders_site_idx" ON "cms"."page_orders" USING btree ("site_id");
  CREATE INDEX "page_orders_page_idx" ON "cms"."page_orders" USING btree ("page_id");
  CREATE INDEX "page_orders_updated_at_idx" ON "cms"."page_orders" USING btree ("updated_at");
  CREATE INDEX "page_orders_created_at_idx" ON "cms"."page_orders" USING btree ("created_at");
  CREATE INDEX "page_orders_rels_order_idx" ON "cms"."page_orders_rels" USING btree ("order");
  CREATE INDEX "page_orders_rels_parent_idx" ON "cms"."page_orders_rels" USING btree ("parent_id");
  CREATE INDEX "page_orders_rels_path_idx" ON "cms"."page_orders_rels" USING btree ("path");
  CREATE INDEX "page_orders_rels_principal_links_id_idx" ON "cms"."page_orders_rels" USING btree ("principal_links_id");
  ALTER TABLE "cms"."payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_page_orders_fk" FOREIGN KEY ("page_orders_id") REFERENCES "cms"."page_orders"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_page_orders_id_idx" ON "cms"."payload_locked_documents_rels" USING btree ("page_orders_id");`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  LOCK TABLE cms.page_orders IN ACCESS EXCLUSIVE MODE;
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM cms.page_orders) THEN
      RAISE EXCEPTION 'Saved page orders still exist. Keep the current schema and roll forward.';
    END IF;
  END $$;
  ALTER TABLE "cms"."payload_locked_documents_rels" DROP COLUMN "page_orders_id";
  DROP TABLE "cms"."page_orders_rels";
  DROP TABLE "cms"."page_orders";`);
}
