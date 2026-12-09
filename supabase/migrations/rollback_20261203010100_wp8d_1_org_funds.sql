\set ON_ERROR_STOP on
-- AL-2681 (WP8d PR 1): the single-transaction Down of
-- 20261203010100_wp8d_1_org_funds_commands_and_checkout.sql and
-- 20261203010000_wp8d_1_org_funds_schema.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this file is never applied by it. An operator's last resort, only after
-- rolling back the application code, only while 20261203010100 (or 20261203010000
-- if M2 did not apply) is the newest migration in the ledger, and only while no
-- organization-level fund has been created, edited, hidden, pinned, closed, or
-- referenced by money or audit rows (including tenant_provisioned starter_fund_id)
-- or by a publish intent or site release. Once used, the way back is a forward fix.
--
-- Run as written, in one psql session, as postgres:
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261203010100_wp8d_1_org_funds.sql
-- The file also sets \set ON_ERROR_STOP on itself, so a refusal or any error
-- exits psql non-zero immediately with nothing after it executed.
--
-- Release hold required (B3): run this rollback only while no release job and
-- no preview rebuild is running and none can start (the coordinator holds
-- releases for the length of a rollback). Locking
-- supabase_migrations.schema_migrations stops new ledger writes, but cannot
-- see a release that has already committed a later migration's SQL and has
-- not yet written its ledger row.
--
-- Known residue: an in-flight guest gift already inside M2's begin_line_gift
-- function at the instant this rollback commits fails once; run rollback only
-- after rolling back application code.
--
-- Web Studio draft residue (A5/D3):
--   An editor can save a Web Studio project-page draft naming an untouched
--   starter organization-level fund (apps/admin/src/cms/create-from-template-endpoint.ts
--   writes the fund ID as text into cms.pages.fund_id and cms._pages_v.version_fund_id).
--   No gift or fund command ran, so the guards below pass and deleting the
--   untouched starter fund would leave that draft pointing at a nonexistent
--   fund_id. Run this read-only query FIRST before running rollback:
--
--     SELECT 'cms.pages' AS source, p.id::TEXT AS page_id, p.tenant, p.slug, p._status::TEXT AS status, p.fund_id
--       FROM cms.pages AS p
--       JOIN public.funds AS f ON f.id::TEXT = p.fund_id
--      WHERE f.fund_kind = 'organization'
--     UNION ALL
--     SELECT 'cms._pages_v' AS source, v.parent_id::TEXT AS page_id, v.version_tenant AS tenant, v.version_slug AS slug, v.version__status::TEXT AS status, v.version_fund_id AS fund_id
--       FROM cms._pages_v AS v
--       JOIN public.funds AS f ON f.id::TEXT = v.version_fund_id
--      WHERE f.fund_kind = 'organization';
--
--   If any row returns, delete or re-target that Web Studio draft in Mission
--   Control, then run the query again: a re-targeted draft can keep older
--   saved versions in cms._pages_v that still name the starter fund, and
--   this script deletes that fund without checking cms. Execute this script
--   only when the query returns no rows.
--
-- Publish references (P1):
--   A site can name an untouched starter fund without any gift or fund
--   command: a page or navigation link to /funds/<id> is stored in
--   public.publish_intents.referenced_fund_ids or
--   navigation_referenced_fund_ids, then in
--   public.site_releases.referenced_fund_ids and the release's body and
--   screened_text; a project page stores it in fund_id. Unlike the drafts
--   above, these are checked here: when any of them names an
--   organization-level fund, the operator sees
--     ERROR:  55000: Down refused: N publish intent or site release row(s) name an organization-level fund; use a forward fix instead.
--   and nothing has changed. That fund was requested or published on a site,
--   so it is no longer untouched and the way back is a forward fix. Do not
--   delete or edit Publish rows to get past the refusal: they are the site's
--   publication record. This read-only query lists the rows:
--
--     SELECT 'publish_intents' AS source, pi.tenant_id, pi.id AS row_id, pi.status, f.id AS fund_id
--       FROM public.publish_intents AS pi
--       JOIN public.funds AS f
--         ON f.id = pi.fund_id OR f.id = ANY (pi.referenced_fund_ids) OR f.id = ANY (pi.navigation_referenced_fund_ids)
--      WHERE f.fund_kind = 'organization'
--     UNION ALL
--     SELECT 'site_releases' AS source, sr.tenant_id, sr.id AS row_id, sr.doc_kind AS status, f.id AS fund_id
--       FROM public.site_releases AS sr
--       JOIN public.funds AS f
--         ON f.id = sr.fund_id OR f.id = ANY (sr.referenced_fund_ids)
--         OR strpos(lower(sr.body::TEXT || ' ' || sr.screened_text), f.id::TEXT) > 0
--      WHERE f.fund_kind = 'organization';
--
-- Locks (D1 + D2). Rule: this file never waits for a lock while it holds one,
-- so no live guest checkout, review, or staff transaction is ever the victim
-- of a deadlock with it. It acquires every lock it needs in one step, each
-- NOWAIT, and holds them to COMMIT:
--   EXCLUSIVE on public.tenants, public.legal_entities,
--   public.donation_saga_outbox, public.donations, public.donation_intake_lines,
--   public.staged_gifts, public.staged_gift_allocations, public.posted_gift_lines,
--   public.donor_pledges, public.giving_target_entity_locks,
--   public.external_identifiers, public.audit_logs, public.field_policies,
--   and supabase_migrations.schema_migrations (when present);
--   ACCESS EXCLUSIVE on public.funds, public.contribution_adjustments (its
--   trigger is dropped), and private.wp8d_1_org_funds_down (when present);
--   SHARE on public.publish_intents and public.site_releases (no Publish row
--   is written or changed between the publish-reference check and COMMIT;
--   reads go on);
--   ACCESS SHARE on public.site_domains, public.sites,
--   public.donor_portal_hosts, public.missionaries,
--   public.payment_account_bindings (validated when restoring SQL function
--   public.checkout_giving_config; blocks no live read or write).
-- When any lock is held elsewhere, the inner block releases all acquired locks,
-- sleeps 0.10 to 0.25 seconds, and retries up to 40 times (~4 to 10 seconds).
-- After 40 tries it stops with 55P03 wp8d_1_down_busy, holding no lock and
-- having changed nothing. While it runs, live callers meet only a short wait
-- until COMMIT. In the same transaction, both 20261203010000 and 20261203010100
-- are removed from supabase_migrations.schema_migrations so the next release
-- computes both as pending and applies them again.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.tenants IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.legal_entities IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donation_saga_outbox IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donations IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donation_intake_lines IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.staged_gifts IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.staged_gift_allocations IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.posted_gift_lines IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donor_pledges IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.giving_target_entity_locks IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.contribution_adjustments IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.external_identifiers IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.funds IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.audit_logs IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.field_policies IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.publish_intents IN SHARE MODE NOWAIT;
      LOCK TABLE public.site_releases IN SHARE MODE NOWAIT;
      LOCK TABLE public.site_domains IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.sites IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.donor_portal_hosts IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.missionaries IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.payment_account_bindings IN ACCESS SHARE MODE NOWAIT;
      IF pg_catalog.to_regclass('private.wp8d_1_org_funds_down') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE private.wp8d_1_org_funds_down IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8d_1_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this Down needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the file again.';
      END IF;
      RAISE NOTICE 'wp8d_1_lock_retry try=%', v_try;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

DO $refuse$
DECLARE
  v_later TEXT;
  v_money_refs BIGINT;
  v_publish_refs BIGINT;
  v_audit_refs BIGINT;
  v_provisioned_starter_refs BIGINT;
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
    (SELECT pg_catalog.count(*) FROM public.giving_target_entity_locks AS lk JOIN public.funds AS f ON f.id = lk.fund_id WHERE f.fund_kind = 'organization') +
    (SELECT pg_catalog.count(*)
       FROM public.contribution_adjustments AS ca
       JOIN public.funds AS f
         ON f.tenant_id = ca.tenant_id
        AND (
          pg_catalog.lower(ca.effective_values ->> 'fundId') = f.id::TEXT
          OR EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(
                     CASE
                       WHEN pg_catalog.jsonb_typeof(ca.effective_values -> 'designationLines') = 'array'
                         THEN ca.effective_values -> 'designationLines'
                       ELSE '[]'::JSONB
                     END
                   ) AS line(value)
             WHERE pg_catalog.lower(line.value ->> 'fundId') = f.id::TEXT
          )
        )
      WHERE f.fund_kind = 'organization')
  ) INTO v_money_refs;
  IF v_money_refs > 0 THEN
    RAISE EXCEPTION 'Down refused: % money row(s) reference an organization-level fund; use a forward fix instead.', v_money_refs
      USING ERRCODE = '55000';
  END IF;

  SELECT (
    (SELECT pg_catalog.count(*)
       FROM public.publish_intents AS pi
      WHERE EXISTS (
        SELECT 1
          FROM public.funds AS f
         WHERE f.fund_kind = 'organization'
           AND (
             f.id = pi.fund_id
             OR f.id = ANY (pi.referenced_fund_ids)
             OR f.id = ANY (pi.navigation_referenced_fund_ids)
           )
      )) +
    (SELECT pg_catalog.count(*)
       FROM public.site_releases AS sr
      WHERE EXISTS (
        SELECT 1
          FROM public.funds AS f
         WHERE f.fund_kind = 'organization'
           AND (
             f.id = sr.fund_id
             OR f.id = ANY (sr.referenced_fund_ids)
             OR pg_catalog.strpos(pg_catalog.lower(sr.body::TEXT || ' ' || sr.screened_text), f.id::TEXT) > 0
           )
      ))
  ) INTO v_publish_refs;
  IF v_publish_refs > 0 THEN
    RAISE EXCEPTION 'Down refused: % publish intent or site release row(s) name an organization-level fund; use a forward fix instead.', v_publish_refs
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

  SELECT pg_catalog.count(*) INTO v_provisioned_starter_refs
    FROM public.audit_logs AS al
    JOIN public.funds AS f
      ON f.fund_kind = 'organization'
     AND f.id::TEXT = al.details ->> 'starter_fund_id'
   WHERE al.action = 'tenant_provisioned'
     AND al.details ? 'starter_fund_id'
     AND NULLIF(al.details ->> 'starter_fund_id', '') IS NOT NULL;
  IF v_provisioned_starter_refs > 0 THEN
    RAISE EXCEPTION 'Down refused: % tenant_provisioned audit row(s) reference a starter organization-level fund; use a forward fix instead.', v_provisioned_starter_refs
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
SET LOCAL ROLE tenant_guard;
DROP FUNCTION IF EXISTS tenant_guard.close_organization_fund(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS tenant_guard.pin_organization_fund(UUID, UUID);
DROP FUNCTION IF EXISTS tenant_guard.set_organization_fund_shortcuts(UUID, UUID[]);
DROP FUNCTION IF EXISTS tenant_guard.set_organization_fund_visibility(UUID, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS tenant_guard.update_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN);
DROP FUNCTION IF EXISTS tenant_guard.create_organization_fund(UUID, UUID, TEXT, TEXT, TEXT, TEXT);
RESET ROLE;
DROP TRIGGER IF EXISTS contribution_adjustments_lock_destination_funds ON public.contribution_adjustments;
DROP FUNCTION IF EXISTS private.lock_contribution_adjustment_funds();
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

DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version IN (''20261203010000'', ''20261203010100'')';
  END IF;
END
$ledger$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
