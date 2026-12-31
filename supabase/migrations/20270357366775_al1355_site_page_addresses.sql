-- AL-1355. Neither site_releases nor site_release_heads is in LARGE_TABLES.
-- Install the triggers before taking the backfill snapshot. The trigger DDL
-- excludes head writes through commit. Reads continue against the old snapshot.
-- Roll back the reader independently. Keep reservations and correct forward.
--
-- Recovery. A second run fails at CREATE TABLE. Confirm the column, index,
-- triggers and public reader before repairing the ledger. On an isolated
-- replay only, remove the three triggers, both trigger functions, the reader
-- and then the table before applying again. Never discard live reservations.
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_attribute
--                WHERE attrelid = to_regclass('private.site_page_addresses') AND attname = 'left_at')
--    AND to_regclass('private.site_page_addresses_current_uidx') IS NOT NULL
--    AND (SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgrelid = 'public.site_release_heads'::regclass
--          AND tgname IN ('check_site_page_address','record_site_page_address','clear_site_page_addresses')) = 3
--    AND to_regprocedure('public.read_public_old_address(text,text)') IS NOT NULL;
-- Check ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Clearing a head for safety must remove the spelling without freeing it.
-- Only a move ends the right to publish at an address.
CREATE TABLE private.site_page_addresses (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  locale text NOT NULL CHECK (locale = 'en'),
  path_key bytea NOT NULL,
  path text COLLATE "C",
  page_id uuid,
  kind text NOT NULL DEFAULT 'page' CHECK (kind IN ('page', 'repair')),
  reach text NOT NULL CHECK (reach IN ('listed', 'link_only')),
  since timestamptz NOT NULL DEFAULT pg_catalog.now(),
  left_at timestamptz,
  PRIMARY KEY (tenant_id, site_id, locale, path_key),
  FOREIGN KEY (tenant_id, site_id) REFERENCES public.sites (tenant_id, id) ON DELETE CASCADE,
  CHECK (path_key = pg_catalog.sha256(pg_catalog.convert_to(path, 'UTF8')))
);
CREATE INDEX site_page_addresses_page_idx
  ON private.site_page_addresses (tenant_id, site_id, locale, page_id)
  WHERE page_id IS NOT NULL;
CREATE UNIQUE INDEX site_page_addresses_current_uidx
  ON private.site_page_addresses (tenant_id, site_id, locale, page_id)
  WHERE kind = 'page' AND left_at IS NULL;
ALTER TABLE private.site_page_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.site_page_addresses FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.site_page_addresses FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Give the publisher the same explanation for an occupied live address
-- (before the partial unique index fires) and a predecessor.
CREATE FUNCTION private.check_site_page_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
  v_left_at timestamptz;
  v_title text;
  v_current text;
BEGIN
  SELECT a.page_id, a.left_at INTO v_owner, v_left_at
    FROM private.site_page_addresses AS a
   WHERE a.tenant_id = NEW.tenant_id AND a.site_id = NEW.site_id AND a.locale = NEW.locale
     AND a.path_key = pg_catalog.sha256(pg_catalog.convert_to(NEW.path, 'UTF8'));

  IF NOT FOUND OR (v_owner = NEW.doc_id AND v_left_at IS NULL) THEN
    RETURN NEW;
  END IF;

  SELECT h.path, NULLIF(pg_catalog.btrim(r.body->>'title'), '')
    INTO v_current, v_title
    FROM public.site_release_heads AS h
    JOIN public.site_releases AS r ON r.tenant_id = h.tenant_id AND r.id = h.release_id
   WHERE h.tenant_id = NEW.tenant_id AND h.site_id = NEW.site_id AND h.locale = NEW.locale
     AND h.doc_kind = 'page' AND h.doc_id = v_owner AND h.status = 'live'
     AND r.site_id = h.site_id AND r.doc_id = h.doc_id AND r.locale = h.locale;

  IF v_title IS NULL OR pg_catalog.cardinality(private.screen_publish_withheld_names(
       NEW.tenant_id, NEW.path, pg_catalog.jsonb_build_object('title', v_title), NULL)) > 0 THEN
    RAISE EXCEPTION '“%” is reserved. Choose another web address.', NEW.path
      USING ERRCODE = '23505', HINT = 'address_reserved';
  ELSIF v_current = NEW.path THEN
    RAISE EXCEPTION '“%” belongs to the page “%”. Choose another web address.', NEW.path, v_title
      USING ERRCODE = '23505', HINT = 'address_reserved';
  ELSE
    RAISE EXCEPTION '“%” is an old address of the page “%”. It can''t be used again.', NEW.path, v_title
      USING ERRCODE = '23505', HINT = 'address_reserved';
  END IF;
END;
$$;

-- Record only writes that actually took place. The unique key, not the
-- preliminary check, arbitrates between concurrent first claims.
CREATE FUNCTION private.record_site_page_address() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reach text;
  v_key bytea;
BEGIN
  IF TG_OP = 'DELETE' OR NEW.path IS NULL THEN
    UPDATE private.site_page_addresses
       SET path = NULL
     WHERE tenant_id = OLD.tenant_id AND site_id = OLD.site_id AND locale = OLD.locale
       AND page_id = OLD.doc_id AND kind = 'page';
    RETURN NULL;
  END IF;

  SELECT r.reach INTO v_reach
    FROM public.site_releases AS r
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.release_id
     AND r.site_id = NEW.site_id AND r.doc_id = NEW.doc_id AND r.locale = NEW.locale
     AND r.doc_kind = 'page' AND r.subject_kind IN ('standard', 'article');
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_key := pg_catalog.sha256(pg_catalog.convert_to(NEW.path, 'UTF8'));
  UPDATE private.site_page_addresses
     SET left_at = pg_catalog.now()
   WHERE tenant_id = NEW.tenant_id AND site_id = NEW.site_id AND locale = NEW.locale
     AND page_id = NEW.doc_id AND kind = 'page' AND left_at IS NULL AND path_key <> v_key;

  IF NEW.path = '/' THEN
    RETURN NULL;
  END IF;

  INSERT INTO private.site_page_addresses AS a
    (tenant_id, site_id, locale, path_key, path, page_id, reach)
  VALUES (NEW.tenant_id, NEW.site_id, NEW.locale, v_key, NEW.path, NEW.doc_id, v_reach)
  ON CONFLICT (tenant_id, site_id, locale, path_key) DO UPDATE
    SET reach = EXCLUDED.reach, path = EXCLUDED.path
    WHERE a.kind = 'page' AND a.page_id = EXCLUDED.page_id AND a.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION '“%” is reserved. Choose another web address.', NEW.path
      USING ERRCODE = '23505', HINT = 'address_reserved';
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.check_site_page_address(), private.record_site_page_address()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER check_site_page_address BEFORE INSERT OR UPDATE ON public.site_release_heads
  FOR EACH ROW WHEN (NEW.doc_kind = 'page' AND NEW.locale = 'en' AND NEW.status = 'live' AND NEW.path <> '/')
  EXECUTE FUNCTION private.check_site_page_address();
CREATE TRIGGER record_site_page_address AFTER INSERT OR UPDATE ON public.site_release_heads
  FOR EACH ROW WHEN (NEW.doc_kind = 'page' AND NEW.locale = 'en' AND (NEW.status = 'live' OR NEW.path IS NULL))
  EXECUTE FUNCTION private.record_site_page_address();
CREATE TRIGGER clear_site_page_addresses AFTER DELETE ON public.site_release_heads
  FOR EACH ROW WHEN (OLD.doc_kind = 'page' AND OLD.locale = 'en')
  EXECUTE FUNCTION private.record_site_page_address();

-- The incumbent wins. With no incumbent, a disputed address stays dark.
WITH history AS (
  SELECT r.tenant_id, r.site_id, r.locale, r.path, r.doc_id, r.reach, r.published_at, r.id,
         h.path AS head_path, h.status = 'live' AND h.path = r.path AND h.release_id = r.id AS incumbent,
         min(r.published_at) OVER address AS since,
         max(r.published_at) OVER address AS last_release,
         min(r.doc_id::text) OVER address = max(r.doc_id::text) OVER address AS undisputed,
         first_value(r.path) OVER (PARTITION BY r.tenant_id, r.site_id, r.locale, r.doc_id
                                   ORDER BY r.published_at DESC, r.id DESC) AS last_path
    FROM public.site_releases AS r
    LEFT JOIN public.site_release_heads AS h
      ON h.tenant_id = r.tenant_id AND h.site_id = r.site_id AND h.locale = r.locale
     AND h.doc_kind = r.doc_kind AND h.doc_id = r.doc_id
   WHERE r.doc_kind = 'page' AND r.locale = 'en' AND r.subject_kind IN ('standard', 'article')
     AND NOT EXISTS (
       SELECT 1
         FROM public.site_release_heads AS x
         JOIN public.site_releases AS xr ON xr.tenant_id = x.tenant_id AND xr.id = x.release_id
        WHERE x.tenant_id = r.tenant_id AND x.site_id = r.site_id AND x.locale = r.locale
          AND x.doc_kind = 'page' AND x.path = r.path AND x.status = 'live'
          AND xr.subject_kind NOT IN ('standard', 'article')
     )
  WINDOW address AS (PARTITION BY r.tenant_id, r.site_id, r.locale, r.path)
), claims AS (
  SELECT DISTINCT ON (tenant_id, site_id, locale, path) *,
         CASE WHEN incumbent OR undisputed THEN doc_id END AS page_id
    FROM history
   WHERE path <> '/'
   ORDER BY tenant_id, site_id, locale, path, incumbent IS TRUE DESC, published_at DESC, id DESC
)
INSERT INTO private.site_page_addresses (tenant_id, site_id, locale, path_key, path, page_id, reach, since, left_at)
SELECT tenant_id, site_id, locale, pg_catalog.sha256(pg_catalog.convert_to(path, 'UTF8')),
       CASE WHEN page_id IS NOT NULL AND head_path IS NOT NULL THEN path END, page_id, reach, since,
       CASE WHEN page_id IS NULL OR path <> COALESCE(head_path, last_path) THEN last_release END
  FROM claims;

CREATE FUNCTION public.read_public_old_address(p_host text, p_path text)
RETURNS TABLE(path text, site_id uuid, generation bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_page record;
BEGIN
  IF p_path IS NULL OR p_path = '/' OR
     private.normalize_site_page_path(pg_catalog.substr(p_path, 2)) IS DISTINCT FROM (p_path COLLATE "C") THEN
    RETURN;
  END IF;

  SELECT n.tenant_id, n.site_id, n.generation, a.reach, h.path, h.release_id
    INTO v_page
    FROM public.admit_public_request_v2(p_host, NULL) AS n
    JOIN private.site_page_addresses AS a
      ON a.tenant_id = n.tenant_id AND a.site_id = n.site_id AND a.locale = 'en'
     AND a.path_key = pg_catalog.sha256(pg_catalog.convert_to(p_path, 'UTF8'))
     AND a.kind = 'page'
    JOIN public.site_release_heads AS h
      ON h.tenant_id = a.tenant_id AND h.site_id = a.site_id AND h.locale = a.locale
     AND h.doc_kind = 'page' AND h.doc_id = a.page_id AND h.status = 'live'
     AND h.path <> (p_path COLLATE "C") AND h.path <> '/'
    JOIN public.site_releases AS r
      ON r.tenant_id = h.tenant_id AND r.site_id = h.site_id AND r.locale = h.locale
     AND r.id = h.release_id AND r.doc_id = h.doc_id AND r.doc_kind = h.doc_kind AND r.path = h.path
     AND r.subject_kind IN ('standard', 'article');

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF pg_catalog.cardinality(private.screen_publish_withheld_names(v_page.tenant_id, p_path, NULL, NULL)) <> 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT v_page.path, n.site_id, n.generation
    FROM public.admit_public_request_v2(p_host, v_page.path) AS n
   WHERE n.tenant_id = v_page.tenant_id AND n.site_id = v_page.site_id
     AND n.generation = v_page.generation AND n.release_id = v_page.release_id
     AND (n.listed OR v_page.reach = 'link_only');
END;
$$;
REVOKE ALL ON FUNCTION public.read_public_old_address(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.read_public_old_address(text, text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
