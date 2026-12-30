import { sql } from "@payloadcms/db-postgres";
import type { MigrateDownArgs, MigrateUpArgs } from "@payloadcms/db-postgres";

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  -- At most one newest version per page is renamed, and only excess claims.
  -- Find repairs in cms._pages_v where latest and version_slug like
  -- '%-' || left(parent_id::text,8), including a numeric suffix on a second collision.
  DROP INDEX "cms"."pages_site_slug_key";
  ALTER TABLE "cms"."pages" ADD COLUMN "parent_page_id" uuid;
  ALTER TABLE "cms"."_pages_v" ADD COLUMN "version_parent_page_id" uuid;
  ALTER TABLE "cms"."pages" ADD CONSTRAINT "pages_parent_page_id_pages_id_fk" FOREIGN KEY ("parent_page_id") REFERENCES "cms"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "cms"."_pages_v" ADD CONSTRAINT "_pages_v_version_parent_page_id_pages_id_fk" FOREIGN KEY ("version_parent_page_id") REFERENCES "cms"."pages"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "pages_parent_page_idx" ON "cms"."pages" USING btree ("parent_page_id");
  DO $placements$
  DECLARE
    draft record;
    candidate text;
    suffix text;
    attempt integer;
  BEGIN
    FOR draft IN
      WITH placements AS (
        SELECT p.id,p.tenant,p.site_id,p.slug,p.created_at,v.id AS version_id,
               COALESCE(v.version_slug,p.slug) AS claim
          FROM cms.pages p
          LEFT JOIN (SELECT DISTINCT ON (parent_id) id,parent_id,version_slug
                       FROM cms._pages_v WHERE latest
                      ORDER BY parent_id,updated_at DESC,id DESC) v ON v.parent_id=p.id
      ), ranked AS (
        SELECT *,row_number() OVER (PARTITION BY tenant,site_id,claim
           ORDER BY (slug=claim) DESC NULLS LAST,created_at,id) AS position
          FROM placements WHERE claim IS NOT NULL
      )
      SELECT * FROM ranked WHERE position>1 ORDER BY id
    LOOP
      attempt := 0;
      LOOP
        suffix := '-' || left(draft.id::text,8) || CASE WHEN attempt=0 THEN '' ELSE '-' || attempt END;
        candidate := rtrim(left(draft.claim,80-length(suffix)),'-') || suffix;
        EXIT WHEN NOT EXISTS (
          SELECT FROM cms.pages WHERE tenant=draft.tenant AND site_id=draft.site_id AND slug=candidate
          UNION ALL
          SELECT FROM cms._pages_v WHERE latest AND version_tenant=draft.tenant
            AND version_site_id=draft.site_id AND version_slug=candidate
        );
        attempt := attempt + 1;
      END LOOP;
      UPDATE cms._pages_v SET version_slug=candidate WHERE id=draft.version_id;
      UPDATE cms.pages SET slug=candidate WHERE id=draft.id;
    END LOOP;
  END;
  $placements$;
  UPDATE cms.pages p SET slug = v.version_slug
    FROM (SELECT DISTINCT ON (parent_id) parent_id, version_slug FROM cms._pages_v
           WHERE latest ORDER BY parent_id, updated_at DESC, id DESC) v
   WHERE p.id = v.parent_id AND p.slug IS DISTINCT FROM v.version_slug;
  CREATE UNIQUE INDEX "pages_root_slug_key" ON "cms"."pages" USING btree ("tenant","site_id","slug") WHERE parent_page_id IS NULL;
  CREATE UNIQUE INDEX "pages_child_slug_key" ON "cms"."pages" USING btree ("tenant","site_id","parent_page_id","slug");
  CREATE INDEX "_pages_v_version_version_parent_page_idx" ON "cms"."_pages_v" USING btree ("version_parent_page_id");

  CREATE FUNCTION cms.guard_page_parent() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $guard$
  BEGIN
    IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('page_tree:' || COALESCE(NEW.site_id,OLD.site_id)::text, 0)) THEN
      RAISE EXCEPTION 'Somebody else is changing the page structure. Your text is still here. Try again.' USING ERRCODE = '55P03';
    END IF;
    IF TG_OP = 'DELETE' THEN
      IF EXISTS (SELECT FROM cms.pages WHERE parent_page_id = OLD.id) THEN
        RAISE EXCEPTION 'Move or delete the pages below it first.' USING ERRCODE = '23503';
      END IF;
      RETURN OLD;
    END IF;
    IF NEW.family = 'article' AND EXISTS (SELECT FROM cms.pages WHERE parent_page_id = NEW.id) THEN
      RAISE EXCEPTION 'Move or delete the pages below it first.' USING ERRCODE = '23503';
    END IF;
    IF NEW.parent_page_id IS NOT NULL AND (
      NEW.parent_page_id = NEW.id OR NOT EXISTS (
        SELECT FROM cms.pages p WHERE p.id = NEW.parent_page_id
          AND p.tenant = NEW.tenant AND p.site_id = NEW.site_id
          AND p.family IS DISTINCT FROM 'article'
          AND NOT EXISTS (
            SELECT FROM cms._pages_v v WHERE v.parent_id = p.id AND v.latest AND v.version_family = 'article'
          )
      ) OR EXISTS (
        WITH RECURSIVE ancestors AS (
          SELECT id, parent_page_id FROM cms.pages WHERE id = NEW.parent_page_id
          UNION
          SELECT p.id, p.parent_page_id FROM cms.pages p JOIN ancestors a ON p.id = a.parent_page_id
        )
        SELECT FROM ancestors WHERE id = NEW.id
      )
    ) THEN
      RAISE EXCEPTION 'Choose another parent on this website.' USING ERRCODE = '23503';
    END IF;
    RETURN NEW;
  END;
  $guard$;
  CREATE TRIGGER guard_page_parent BEFORE INSERT OR DELETE
    ON cms.pages FOR EACH ROW EXECUTE FUNCTION cms.guard_page_parent();

  CREATE TRIGGER guard_changed_page_parent BEFORE UPDATE OF slug, parent_page_id, tenant, site_id, family
    ON cms.pages FOR EACH ROW WHEN (
      (OLD.slug,OLD.parent_page_id,OLD.tenant,OLD.site_id,OLD.family) IS DISTINCT FROM
      (NEW.slug,NEW.parent_page_id,NEW.tenant,NEW.site_id,NEW.family)
    ) EXECUTE FUNCTION cms.guard_page_parent();

  CREATE FUNCTION cms.keep_latest_page_placement() RETURNS trigger
  LANGUAGE plpgsql SET search_path = '' AS $sync$
  BEGIN
    IF NEW.version_family = 'article' AND EXISTS (
      SELECT FROM cms.pages WHERE id = NEW.parent_id AND family IS DISTINCT FROM 'article'
    ) THEN
      RAISE EXCEPTION 'A page keeps the kind it was created with.' USING ERRCODE = '23503';
    END IF;
    UPDATE cms.pages SET slug = NEW.version_slug, parent_page_id = NEW.version_parent_page_id
     WHERE id = NEW.parent_id AND tenant = NEW.version_tenant AND site_id = NEW.version_site_id
       AND (slug,parent_page_id) IS DISTINCT FROM (NEW.version_slug,NEW.version_parent_page_id);
    IF NOT FOUND AND NOT EXISTS (
      SELECT FROM cms.pages WHERE id = NEW.parent_id AND tenant = NEW.version_tenant AND site_id = NEW.version_site_id
    ) THEN
      RAISE EXCEPTION 'Choose a page on this website.' USING ERRCODE = '23503';
    END IF;
    RETURN NULL;
  END;
  $sync$;
  CREATE TRIGGER keep_latest_page_placement AFTER INSERT OR UPDATE OF latest,version_family,version_slug,version_parent_page_id,version_site_id,version_tenant,parent_id
    ON cms._pages_v FOR EACH ROW WHEN (NEW.latest AND NEW.parent_id IS NOT NULL)
    EXECUTE FUNCTION cms.keep_latest_page_placement();`);
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
  SET LOCAL lock_timeout = '5s';
  DO $flat$
  BEGIN
    IF EXISTS (SELECT FROM cms.pages WHERE parent_page_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Move all pages to the top level first.';
    END IF;
  END;
  $flat$;
  DROP TRIGGER keep_latest_page_placement ON cms._pages_v;
  DROP FUNCTION cms.keep_latest_page_placement();
  DROP TRIGGER guard_changed_page_parent ON cms.pages;
  DROP TRIGGER guard_page_parent ON cms.pages;
  DROP FUNCTION cms.guard_page_parent();
  ALTER TABLE "cms"."pages" DROP CONSTRAINT "pages_parent_page_id_pages_id_fk";

  ALTER TABLE "cms"."_pages_v" DROP CONSTRAINT "_pages_v_version_parent_page_id_pages_id_fk";

  DROP INDEX "cms"."pages_parent_page_idx";
  DROP INDEX "cms"."pages_root_slug_key";
  DROP INDEX "cms"."pages_child_slug_key";
  DROP INDEX "cms"."_pages_v_version_version_parent_page_idx";
  CREATE UNIQUE INDEX "pages_site_slug_key" ON "cms"."pages" USING btree ("site_id","slug");
  ALTER TABLE "cms"."pages" DROP COLUMN "parent_page_id";
  ALTER TABLE "cms"."_pages_v" DROP COLUMN "version_parent_page_id";`);
}
