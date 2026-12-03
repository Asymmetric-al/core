-- AL-2681 (WP8d PR 1, M1): organization-level funds schema on ordinary
-- public.funds rows (no parallel table), existing-row classification before
-- CHECK constraints, six-pin deferrable unique cap, field-policy updates and
-- rows, widened tenant_guard policy and column grants (no UPDATE on
-- legal_entity_id/system_purpose/fund_kind, no DELETE), and single
-- transactional Legal Entity creator
-- (private.create_legal_entity_with_starter_funds). Replacing
-- platform.provision_tenant and backfilling hidden starter organization-level
-- funds happen atomically in 20261203010100 (M2) alongside the checkout,
-- intake, repeat-gift, and review visibility checks so no committed state
-- ever holds a starter fund without visibility checks (A2).
--
-- Locks. Rule: this file never waits for a lock while it holds one, so no live
-- transaction is ever the victim of a deadlock with it. It acquires every lock
-- it needs in one step, each NOWAIT:
--   EXCLUSIVE on public.tenants, public.legal_entities, public.field_policies;
--   ACCESS EXCLUSIVE on public.funds.
-- When any lock is held elsewhere, the inner block releases all acquired locks,
-- sleeps 0.10 to 0.25 seconds, and retries up to 40 times (~4 to 10 seconds).
-- After 40 tries it stops with 55P03 wp8d_1_schema_busy, holding no lock and
-- having changed nothing; the release job shows that error under its Supabase
-- migrations step, deploys nothing, and a fresh run can apply the file again.
-- While it runs, donors and staff meet only a short wait until COMMIT (plain
-- SELECT reads on tenants, legal_entities, and field_policies stay unblocked
-- by EXCLUSIVE).
-- lock_timeout = '5s' bounds any remaining catalog lock.
--
-- Recovery. A run lost between COMMIT and its ledger row stops on replay at
-- CREATE TABLE private.wp8d_1_org_funds_down (42P07, relation already exists).
-- This file has committed when this read-only check returns true:
--   SELECT EXISTS (
--            SELECT 1 FROM pg_catalog.pg_attribute
--             WHERE attrelid = to_regclass('public.funds')
--               AND attname = 'shortcut_rank'
--               AND NOT attisdropped
--          )
--      AND to_regprocedure('private.create_legal_entity_with_starter_funds(uuid,text,text,text,text)') IS NOT NULL
--      AS committed;
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with version 20261203010000.
--
-- Down. Once any organization-level fund has been created, edited, hidden,
-- pinned, closed, or referenced by money or audit rows, the way back is a
-- forward fix. For an UNUSED release (whether both 20261203010000 and
-- 20261203010100 applied, or only 20261203010000 applied), run the
-- standalone single-transaction script:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261203010100_wp8d_1_org_funds.sql
-- as postgres in one psql session after rolling back application code.
--
-- Web Studio draft residue (A5/D3): before running rollback, an editor could
-- have saved a Web Studio project-page draft naming an untouched starter fund
-- (cms.pages.fund_id / cms._pages_v.version_fund_id). Run this read-only
-- query first and delete or re-target any returned draft in Mission Control,
-- then run it again, and start the rollback only when it returns no rows
-- (older saved versions of a re-targeted draft can still name the fund), so
-- deleting the untouched starter fund leaves no dangling fund_id:
--   SELECT 'cms.pages' AS source, p.id::TEXT AS page_id, p.tenant, p.slug, p._status::TEXT AS status, p.fund_id
--     FROM cms.pages AS p JOIN public.funds AS f ON f.id::TEXT = p.fund_id
--    WHERE f.fund_kind = 'organization'
--   UNION ALL
--   SELECT 'cms._pages_v' AS source, v.parent_id::TEXT AS page_id, v.version_tenant AS tenant, v.version_slug AS slug, v.version__status::TEXT AS status, v.version_fund_id AS fund_id
--     FROM cms._pages_v AS v JOIN public.funds AS f ON f.id::TEXT = v.version_fund_id
--    WHERE f.fund_kind = 'organization';

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.legal_entities IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8d_1_schema_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table 20261203010000 needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the migration again.';
      END IF;
      RAISE NOTICE 'wp8d_1_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

CREATE TABLE private.wp8d_1_org_funds_down (
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  definition TEXT,
  owner TEXT,
  acl TEXT,
  PRIMARY KEY (kind, name)
);
ALTER TABLE private.wp8d_1_org_funds_down ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.wp8d_1_org_funds_down FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.wp8d_1_org_funds_down
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO private.wp8d_1_org_funds_down (kind, name, definition, owner, acl)
SELECT 'table_acl', 'public.funds', NULL, pg_catalog.pg_get_userbyid(c.relowner), c.relacl::TEXT
  FROM pg_catalog.pg_class AS c
 WHERE c.oid = 'public.funds'::REGCLASS;

INSERT INTO private.wp8d_1_org_funds_down (kind, name, definition, owner, acl)
SELECT 'column_acl', a.attname::TEXT, NULL, NULL, a.attacl::TEXT
  FROM pg_catalog.pg_attribute AS a
 WHERE a.attrelid = 'public.funds'::REGCLASS
   AND a.attnum > 0
   AND NOT a.attisdropped
   AND a.attacl IS NOT NULL;

ALTER TABLE public.funds
  ADD COLUMN fund_kind TEXT,
  ADD COLUMN public_visibility TEXT,
  ADD COLUMN restriction_class TEXT,
  ADD COLUMN public_note TEXT,
  ADD COLUMN shortcut_rank SMALLINT;

UPDATE public.funds
   SET fund_kind = CASE
         WHEN system_purpose IS NOT NULL THEN 'system'
         WHEN missionary_id IS NOT NULL THEN 'missionary'
         WHEN start_date IS NOT NULL OR end_date IS NOT NULL THEN 'campaign'
         WHEN COALESCE(goal_amount, 0) > 0 THEN 'project'
         ELSE 'other'
       END,
       public_visibility = CASE
         WHEN system_purpose IS NOT NULL THEN 'hidden'
         ELSE 'direct_link_only'
       END,
       restriction_class = 'unrestricted';

ALTER TABLE public.funds
  ALTER COLUMN fund_kind SET NOT NULL,
  ALTER COLUMN public_visibility SET NOT NULL,
  ALTER COLUMN public_visibility SET DEFAULT 'hidden',
  ALTER COLUMN restriction_class SET NOT NULL,
  ALTER COLUMN restriction_class SET DEFAULT 'unrestricted';

ALTER TABLE public.funds
  ADD CONSTRAINT funds_fund_kind_check
    CHECK (fund_kind IN ('organization', 'missionary', 'project', 'campaign', 'other', 'system')),
  ADD CONSTRAINT funds_organization_kind_check
    CHECK (fund_kind <> 'organization' OR (missionary_id IS NULL AND system_purpose IS NULL)),
  ADD CONSTRAINT funds_system_kind_check
    CHECK ((system_purpose IS NOT NULL) = (fund_kind = 'system')),
  ADD CONSTRAINT funds_missionary_kind_check
    CHECK ((missionary_id IS NOT NULL) = (fund_kind = 'missionary')),
  ADD CONSTRAINT funds_public_visibility_check
    CHECK (public_visibility IN ('listed', 'direct_link_only', 'hidden')),
  ADD CONSTRAINT funds_reserved_hidden_check
    CHECK (system_purpose IS NULL OR public_visibility = 'hidden'),
  ADD CONSTRAINT funds_restriction_class_check
    CHECK (restriction_class IN ('unrestricted', 'purpose_restricted')),
  ADD CONSTRAINT funds_shortcut_rank_range_check
    CHECK (shortcut_rank IS NULL OR shortcut_rank BETWEEN 1 AND 6),
  ADD CONSTRAINT funds_shortcut_rank_active_org_check
    CHECK (shortcut_rank IS NULL OR (is_active IS TRUE AND fund_kind = 'organization')),
  ADD CONSTRAINT funds_public_note_length_check
    CHECK (public_note IS NULL OR (pg_catalog.char_length(public_note) BETWEEN 1 AND 500)),
  ADD CONSTRAINT funds_tenant_shortcut_rank_key
    UNIQUE (tenant_id, shortcut_rank)
    DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION private.funds_default_fund_kind()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.fund_kind IS NULL THEN
    NEW.fund_kind := CASE
      WHEN NEW.system_purpose IS NOT NULL THEN 'system'
      WHEN NEW.missionary_id IS NOT NULL THEN 'missionary'
      WHEN NEW.start_date IS NOT NULL OR NEW.end_date IS NOT NULL THEN 'campaign'
      WHEN COALESCE(NEW.goal_amount, 0) > 0 THEN 'project'
      ELSE 'other'
    END;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.funds_default_fund_kind() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.funds_default_fund_kind()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER funds_default_fund_kind
  BEFORE INSERT ON public.funds
  FOR EACH ROW
  EXECUTE FUNCTION private.funds_default_fund_kind();

CREATE INDEX funds_tenant_org_active_idx
  ON public.funds (tenant_id, shortcut_rank ASC NULLS LAST, id)
  WHERE fund_kind = 'organization' AND is_active IS TRUE;

UPDATE public.field_policies
   SET visible = true
 WHERE record_type = 'funds'
   AND field_key = 'name'
   AND surface IN ('donor', 'public')
   AND tenant_id IS NULL;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT 'funds',
       f.field_key,
       s.surface,
       pg_catalog.substr(s.flags, 1, 1) = 'v',
       pg_catalog.substr(s.flags, 2, 1) = 'e',
       pg_catalog.substr(s.flags, 3, 1) = 'x',
       f.category::public.field_sensitivity_category
  FROM (
    VALUES
      ('fund_kind', 'internal', 'v--', '---', '---', '---', '---'),
      ('public_visibility', 'internal', 've-', '---', '---', '---', '---'),
      ('restriction_class', 'financial', 've-', '---', '---', '---', '---'),
      ('public_note', 'public', 've-', 'v--', '---', 'v--', '---'),
      ('shortcut_rank', 'internal', 've-', '---', '---', '---', '---')
  ) AS f(field_key, category, mc, dn, ms, pb, ex)
 CROSS JOIN LATERAL (
   VALUES
     ('mission_control', f.mc),
     ('donor', f.dn),
     ('missionary', f.ms),
     ('public', f.pb),
     ('export', f.ex)
 ) AS s(surface, flags);

DROP POLICY tenant_guard_isolation ON public.funds;
CREATE POLICY tenant_guard_isolation
  ON public.funds
  FOR ALL
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

GRANT SELECT (
  fund_kind,
  public_visibility,
  restriction_class,
  public_note,
  shortcut_rank,
  currency,
  missionary_id,
  system_purpose,
  created_at,
  updated_at
) ON TABLE public.funds TO tenant_guard;

GRANT INSERT (
  tenant_id,
  legal_entity_id,
  name,
  currency,
  fund_kind,
  public_visibility,
  restriction_class,
  public_note,
  is_active,
  created_at,
  updated_at
) ON TABLE public.funds TO tenant_guard;

GRANT UPDATE (
  name,
  public_visibility,
  restriction_class,
  public_note,
  shortcut_rank,
  is_active,
  updated_at
) ON TABLE public.funds TO tenant_guard;

CREATE FUNCTION private.create_legal_entity_with_starter_funds(
  p_tenant_id UUID,
  p_name TEXT,
  p_country_code TEXT DEFAULT 'US',
  p_currency TEXT DEFAULT 'usd',
  p_legal_name TEXT DEFAULT NULL
)
RETURNS TABLE (
  legal_entity_id UUID,
  fee_cover_fund_id UUID,
  starter_fund_id UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_country TEXT;
  v_currency TEXT;
  v_legal_name TEXT;
  v_entity UUID;
  v_fee_fund UUID;
  v_starter_fund UUID;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
     FROM public.tenants AS t
    WHERE t.id = p_tenant_id
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'private: organization not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_name IS NULL
     OR p_name ~ '^[[:space:]]|[[:space:]]$'
     OR pg_catalog.length(p_name) NOT BETWEEN 1 AND 160 THEN
    RAISE EXCEPTION 'private: a valid legal entity name is required' USING ERRCODE = '22023';
  END IF;

  v_country := COALESCE(NULLIF(pg_catalog.upper(pg_catalog.btrim(p_country_code)), ''), 'US');
  v_currency := COALESCE(NULLIF(pg_catalog.lower(pg_catalog.btrim(p_currency)), ''), 'usd');
  v_legal_name := COALESCE(NULLIF(p_legal_name, ''), p_name);

  INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name)
  VALUES (p_tenant_id, p_name, v_country, v_currency, v_legal_name)
  RETURNING id INTO v_entity;

  INSERT INTO public.funds (
    tenant_id,
    legal_entity_id,
    name,
    currency,
    system_purpose,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    p_tenant_id,
    v_entity,
    'Fee cover',
    v_currency,
    'fee_cover',
    'system',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_fee_fund;

  INSERT INTO public.funds (
    id,
    tenant_id,
    legal_entity_id,
    name,
    currency,
    fund_kind,
    public_visibility,
    restriction_class,
    is_active
  )
  VALUES (
    pg_catalog.md5(v_entity::TEXT || ':starter_org_fund')::UUID,
    p_tenant_id,
    v_entity,
    'General Fund',
    v_currency,
    'organization',
    'hidden',
    'unrestricted',
    true
  )
  RETURNING id INTO v_starter_fund;

  RETURN QUERY SELECT v_entity, v_fee_fund, v_starter_fund;
END;
$$;

COMMENT ON FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT) IS
  'Single transactional Legal Entity creation path (AL-2681 WP8d PR 1, B3): creates a Legal Entity, its reserved Fee cover fund, and its hidden unrestricted starter organization-level fund atomically.';

ALTER FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
