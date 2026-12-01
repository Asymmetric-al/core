-- AL-2681 (WP8d PR 1): the single-transaction Down of
-- 20261203010100_wp8d_1_org_funds_commands_and_checkout.sql and
-- 20261203010000_wp8d_1_org_funds_schema.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this file is never applied by it. An operator's last resort, only after
-- rolling back the application code, only while 20261203010100 (or 20261203010000
-- if M2 did not apply) is the newest migration in the ledger, and only while no
-- organization-level fund has been created, edited, hidden, pinned, closed, or
-- referenced by money or audit rows. Once used, the way back is a forward fix.
--
-- Run as written, in one psql session, as postgres:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261203010100_wp8d_1_org_funds.sql
--
-- Web Studio draft residue (A5):
--   An editor can save a Web Studio project-page draft naming an untouched
--   starter organization-level fund (apps/admin/src/cms/create-from-template-endpoint.ts
--   writes the fund ID as text into cms.pages.fund_id and cms._pages_v.version_fund_id).
--   No gift or fund command ran, so the guards below pass and deleting the
--   untouched starter fund would leave that draft pointing at a nonexistent
--   fund_id. Run this read-only query FIRST before running rollback:
--
--     SELECT 'cms.pages' AS source, p.id::TEXT AS page_id, p.tenant_id, p.slug, p._status::TEXT AS status, p.fund_id
--       FROM cms.pages AS p
--       JOIN public.funds AS f ON f.id::TEXT = p.fund_id
--      WHERE f.fund_kind = 'organization'
--     UNION ALL
--     SELECT 'cms._pages_v' AS source, v.parent_id::TEXT AS page_id, v.version_tenant_id AS tenant_id, v.version_slug AS slug, v.version__status::TEXT AS status, v.version_fund_id AS fund_id
--       FROM cms._pages_v AS v
--       JOIN public.funds AS f ON f.id::TEXT = v.version_fund_id
--      WHERE f.fund_kind = 'organization';
--
--   If any row returns, delete or re-target that Web Studio draft in Mission
--   Control before executing this script.
--
-- Locks, taken first in writer order and held to COMMIT so no money row,
-- audit row, or fund change can arrive between the precondition checks and
-- the rollback DDL:
--   SHARE ROW EXCLUSIVE on public.tenants, public.legal_entities,
--   public.donation_saga_outbox, public.donations, public.donation_intake_lines,
--   public.staged_gifts, public.staged_gift_allocations, public.posted_gift_lines,
--   public.donor_pledges, public.giving_target_entity_locks, public.audit_logs,
--   public.field_policies;
--   ACCESS EXCLUSIVE on public.funds.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

LOCK TABLE public.tenants IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.legal_entities IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donation_saga_outbox IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donation_intake_lines IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.staged_gifts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.staged_gift_allocations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.posted_gift_lines IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.donor_pledges IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.giving_target_entity_locks IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.audit_logs IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.field_policies IN SHARE ROW EXCLUSIVE MODE;

DO $refuse$
DECLARE
  v_later TEXT;
  v_money_refs BIGINT;
  v_audit_refs BIGINT;
  v_hidden_non_starter BIGINT;
  v_non_starter_org BIGINT;
  v_replaced_count INTEGER;
  v_m2_present BOOLEAN;
BEGIN
  IF pg_catalog.to_regclass('private.wp8d_1_org_funds_down') IS NULL THEN
    RAISE EXCEPTION 'wp8d_1_org_funds_down_refused: private.wp8d_1_org_funds_down is missing; WP8d PR 1 is not applied or its Down already ran.'
      USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261203010100'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'Down refused: a later migration (%) is applied; use a forward fix instead.', v_later
        USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_replaced_count
    FROM private.wp8d_1_org_funds_down
   WHERE kind = 'replaced';
  v_m2_present := pg_catalog.to_regprocedure('public.list_public_organization_funds(text)') IS NOT NULL;
  IF v_m2_present AND v_replaced_count <> 6 THEN
    RAISE EXCEPTION 'Down refused: private.wp8d_1_org_funds_down has % replaced function records (expected 6).', v_replaced_count
      USING ERRCODE = '55000';
  END IF;

  SELECT (
    (SELECT pg_catalog.count(*) FROM public.donations AS d JOIN public.funds AS f ON f.id = d.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.donation_intake_lines AS l JOIN public.funds AS f ON f.id = l.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.staged_gifts AS g JOIN public.funds AS f ON f.id = g.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.staged_gift_allocations AS a JOIN public.funds AS f ON f.id = a.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.posted_gift_lines AS pl JOIN public.funds AS f ON f.id = pl.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.donor_pledges AS dp JOIN public.funds AS f ON f.id = dp.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.donation_saga_outbox AS o JOIN public.funds AS f ON f.id = o.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*) FROM public.giving_target_entity_locks AS lk JOIN public.funds AS f ON f.id = lk.fund_id WHERE f.fund_kind = 'organization')
  ) INTO v_money_refs;
  IF v_money_refs > 0 THEN
    RAISE EXCEPTION 'Down refused: % money row(s) reference an organization-level fund; use a forward fix instead.', v_money_refs
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*) INTO v_audit_refs
    FROM public.audit_logs AS al
   WHERE al.action IN (
     'organization_fund_created',
     'organization_fund_updated',
     'organization_fund_visibility_changed',
     'organization_fund_shortcuts_updated',
     'organization_fund_pinned',
     'organization_fund_closed'
   );
  IF v_audit_refs > 0 THEN
    RAISE EXCEPTION 'Down refused: % organization-fund audit row(s) exist; use a forward fix instead.', v_audit_refs
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*) INTO v_hidden_non_starter
    FROM public.funds AS f
   WHERE f.public_visibility = 'hidden'
     AND f.system_purpose IS DISTINCT FROM 'fee_cover'
     AND NOT (
       f.fund_kind = 'organization'
       AND f.id = pg_catalog.md5(f.legal_entity_id::TEXT || ':starter_org_fund')::UUID
       AND f.name = 'General Fund'
       AND f.restriction_class = 'unrestricted'
       AND f.public_note IS NULL
       AND f.shortcut_rank IS NULL
       AND f.is_active IS TRUE
     );
  IF v_hidden_non_starter > 0 THEN
    RAISE EXCEPTION 'Down refused: % fund(s) are hidden beyond migration-created fee-cover and untouched starter funds; use a forward fix instead.', v_hidden_non_starter
      USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*) INTO v_non_starter_org
    FROM public.funds AS f
   WHERE f.fund_kind = 'organization'
     AND NOT (
       f.id = pg_catalog.md5(f.legal_entity_id::TEXT || ':starter_org_fund')::UUID
       AND f.name = 'General Fund'
       AND f.public_visibility = 'hidden'
       AND f.restriction_class = 'unrestricted'
       AND f.public_note IS NULL
       AND f.shortcut_rank IS NULL
       AND f.is_active IS TRUE
     );
  IF v_non_starter_org > 0 THEN
    RAISE EXCEPTION 'Down refused: % non-starter or modified organization-level fund(s) exist; use a forward fix instead.', v_non_starter_org
      USING ERRCODE = '55000';
  END IF;
END;
$refuse$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $restore_functions$
DECLARE
  r RECORD;
  g RECORD;
BEGIN
  FOR r IN
    SELECT d.name, d.definition, d.owner, d.acl
      FROM private.wp8d_1_org_funds_down AS d
     WHERE d.kind = 'replaced'
     ORDER BY d.name
  LOOP
    EXECUTE r.definition;
    EXECUTE pg_catalog.format('ALTER FUNCTION %s OWNER TO %I', r.name, r.owner);

    FOR g IN
      SELECT DISTINCT x.grantee
        FROM pg_catalog.pg_proc AS p,
             pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x
       WHERE p.oid = pg_catalog.to_regprocedure(r.name)
         AND x.grantee <> p.proowner
    LOOP
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON FUNCTION %s FROM %s CASCADE',
        r.name,
        CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END
      );
    END LOOP;

    IF r.owner <> current_user THEN
      EXECUTE pg_catalog.format('SET LOCAL ROLE %I', r.owner);
    END IF;
    FOR g IN
      SELECT x.grantee, x.privilege_type, x.is_grantable
        FROM pg_catalog.aclexplode(COALESCE(r.acl::ACLITEM[], pg_catalog.acldefault('f', r.owner::REGROLE))) AS x
       WHERE x.grantee <> r.owner::REGROLE
    LOOP
      EXECUTE pg_catalog.format(
        'GRANT %s ON FUNCTION %s TO %s%s',
        g.privilege_type,
        r.name,
        CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END,
        CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
      );
    END LOOP;
    RESET ROLE;
  END LOOP;
END;
$restore_functions$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION IF EXISTS public.list_public_organization_funds(TEXT);
DROP FUNCTION IF EXISTS public.close_organization_fund(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.pin_organization_fund(UUID, UUID);
DROP FUNCTION IF EXISTS public.set_organization_fund_shortcuts(UUID, UUID[]);
DROP FUNCTION IF EXISTS public.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS public.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS tenant_guard.close_organization_fund(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS tenant_guard.pin_organization_fund(UUID, UUID);
DROP FUNCTION IF EXISTS tenant_guard.set_organization_fund_shortcuts(UUID, UUID[]);
DROP FUNCTION IF EXISTS tenant_guard.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS tenant_guard.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS tenant_guard.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS private.fund_has_money_history(UUID, UUID);
DROP FUNCTION IF EXISTS private.normalize_fund_text(TEXT);

DELETE FROM public.funds WHERE fund_kind = 'organization';

DROP FUNCTION private.create_legal_entity_with_starter_funds(UUID, TEXT, TEXT, TEXT, TEXT);
DROP TRIGGER funds_default_fund_kind ON public.funds;
DROP FUNCTION private.funds_default_fund_kind();

DROP POLICY tenant_guard_isolation ON public.funds;
CREATE POLICY tenant_guard_isolation
  ON public.funds
  FOR SELECT
  TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()));

UPDATE public.field_policies
   SET visible = false
 WHERE record_type = 'funds'
   AND field_key = 'name'
   AND surface IN ('donor', 'public')
   AND tenant_id IS NULL;

DELETE FROM public.field_policies
 WHERE record_type = 'funds'
   AND field_key IN ('fund_kind', 'public_visibility', 'restriction_class', 'public_note', 'shortcut_rank')
   AND tenant_id IS NULL;

DROP INDEX public.funds_tenant_org_active_idx;

ALTER TABLE public.funds
  DROP CONSTRAINT funds_tenant_shortcut_rank_key,
  DROP CONSTRAINT funds_public_note_length_check,
  DROP CONSTRAINT funds_shortcut_rank_active_org_check,
  DROP CONSTRAINT funds_shortcut_rank_range_check,
  DROP CONSTRAINT funds_restriction_class_check,
  DROP CONSTRAINT funds_reserved_hidden_check,
  DROP CONSTRAINT funds_public_visibility_check,
  DROP CONSTRAINT funds_missionary_kind_check,
  DROP CONSTRAINT funds_system_kind_check,
  DROP CONSTRAINT funds_organization_kind_check,
  DROP CONSTRAINT funds_fund_kind_check,
  DROP COLUMN shortcut_rank,
  DROP COLUMN public_note,
  DROP COLUMN restriction_class,
  DROP COLUMN public_visibility,
  DROP COLUMN fund_kind;

DO $restore_acls$
DECLARE
  r RECORD;
  g RECORD;
BEGIN
  FOR r IN
    SELECT d.name, d.owner, d.acl
      FROM private.wp8d_1_org_funds_down AS d
     WHERE d.kind = 'table_acl'
     ORDER BY d.name
  LOOP
    FOR g IN
      SELECT DISTINCT x.grantee
        FROM pg_catalog.pg_class AS c,
             pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS x
       WHERE c.oid = pg_catalog.to_regclass(r.name)
         AND x.grantee <> c.relowner
    LOOP
      EXECUTE pg_catalog.format(
        'REVOKE ALL ON TABLE %s FROM %s CASCADE',
        r.name,
        CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END
      );
    END LOOP;

    FOR g IN
      SELECT x.grantee, x.privilege_type, x.is_grantable
        FROM pg_catalog.aclexplode(COALESCE(r.acl::ACLITEM[], pg_catalog.acldefault('r', r.owner::REGROLE))) AS x
       WHERE x.grantee <> r.owner::REGROLE
    LOOP
      EXECUTE pg_catalog.format(
        'GRANT %s ON TABLE %s TO %s%s',
        g.privilege_type,
        r.name,
        CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END,
        CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
      );
    END LOOP;
  END LOOP;

  FOR g IN
    SELECT a.attname, x.grantee, x.privilege_type
      FROM pg_catalog.pg_attribute AS a,
           pg_catalog.aclexplode(a.attacl) AS x
     WHERE a.attrelid = 'public.funds'::REGCLASS
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND a.attacl IS NOT NULL
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE %s (%I) ON TABLE public.funds FROM %s CASCADE',
      g.privilege_type,
      g.attname,
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END
    );
  END LOOP;

  FOR g IN
    SELECT d.name AS attname, x.grantee, x.privilege_type, x.is_grantable
      FROM private.wp8d_1_org_funds_down AS d,
           pg_catalog.aclexplode(d.acl::ACLITEM[]) AS x
     WHERE d.kind = 'column_acl'
  LOOP
    EXECUTE pg_catalog.format(
      'GRANT %s (%I) ON TABLE public.funds TO %s%s',
      g.privilege_type,
      g.attname,
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END,
      CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
    );
  END LOOP;
END;
$restore_acls$;

DROP TABLE private.wp8d_1_org_funds_down;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
