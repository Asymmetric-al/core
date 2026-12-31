import type { MigrateUpArgs, MigrateDownArgs } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "cms"."enum_pages_family" ADD VALUE 'article' BEFORE 'missionary';
  ALTER TYPE "cms"."enum__pages_v_version_family" ADD VALUE 'article' BEFORE 'missionary';
  ALTER TABLE "cms"."pages" ADD COLUMN "article_date" varchar;
  ALTER TABLE "cms"."pages" ADD COLUMN "template_version" numeric;
  ALTER TABLE "cms"."pages" ADD COLUMN "template_digest" varchar;
  ALTER TABLE "cms"."_pages_v" ADD COLUMN "version_article_date" varchar;
  ALTER TABLE "cms"."_pages_v" ADD COLUMN "version_template_version" numeric;
  ALTER TABLE "cms"."_pages_v" ADD COLUMN "version_template_digest" varchar;`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  LOCK TABLE cms.pages, cms._pages_v IN ACCESS EXCLUSIVE MODE;
  DO $protect$
  BEGIN
    IF EXISTS (SELECT 1 FROM cms.pages WHERE family = 'article' OR template_digest IS NOT NULL OR article_date IS NOT NULL OR template_version IS NOT NULL)
       OR EXISTS (SELECT 1 FROM cms._pages_v WHERE version_family = 'article' OR version_template_digest IS NOT NULL OR version_article_date IS NOT NULL OR version_template_version IS NOT NULL) THEN
      RAISE EXCEPTION 'New articles or template history exist. Keep the current schema and roll forward.';
    END IF;
  END
  $protect$;
   ALTER TABLE "cms"."pages" ALTER COLUMN "family" SET DATA TYPE text;
  ALTER TABLE "cms"."pages" ALTER COLUMN "family" SET DEFAULT 'standard'::text;
  DROP TYPE "cms"."enum_pages_family";
  CREATE TYPE "cms"."enum_pages_family" AS ENUM('standard', 'missionary', 'project');
  ALTER TABLE "cms"."pages" ALTER COLUMN "family" SET DEFAULT 'standard'::"cms"."enum_pages_family";
  ALTER TABLE "cms"."pages" ALTER COLUMN "family" SET DATA TYPE "cms"."enum_pages_family" USING "family"::"cms"."enum_pages_family";
  ALTER TABLE "cms"."_pages_v" ALTER COLUMN "version_family" SET DATA TYPE text;
  ALTER TABLE "cms"."_pages_v" ALTER COLUMN "version_family" SET DEFAULT 'standard'::text;
  DROP TYPE "cms"."enum__pages_v_version_family";
  CREATE TYPE "cms"."enum__pages_v_version_family" AS ENUM('standard', 'missionary', 'project');
  ALTER TABLE "cms"."_pages_v" ALTER COLUMN "version_family" SET DEFAULT 'standard'::"cms"."enum__pages_v_version_family";
  ALTER TABLE "cms"."_pages_v" ALTER COLUMN "version_family" SET DATA TYPE "cms"."enum__pages_v_version_family" USING "version_family"::"cms"."enum__pages_v_version_family";
  ALTER TABLE "cms"."pages" DROP COLUMN "article_date";
  ALTER TABLE "cms"."pages" DROP COLUMN "template_version";
  ALTER TABLE "cms"."pages" DROP COLUMN "template_digest";
  ALTER TABLE "cms"."_pages_v" DROP COLUMN "version_article_date";
  ALTER TABLE "cms"."_pages_v" DROP COLUMN "version_template_version";
  ALTER TABLE "cms"."_pages_v" DROP COLUMN "version_template_digest";`);
}
