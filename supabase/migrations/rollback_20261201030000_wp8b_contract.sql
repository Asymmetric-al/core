\set ON_ERROR_STOP on
-- AL-2681 (WP8b pull request 1): the Down of 20261201030000_wp8b_contract.sql.
--
-- Not a migration: the runner applies only files named <14 digits>_<name>.sql,
-- and this one is never applied by it. An operator's last resort, only after
-- the build of the release before is back, only while 20261201030000 is the
-- newest migration applied, and only when no release job and no preview
-- rebuild is running and none can start: the coordinator holds releases for
-- its length. A release commits the Up and only then does its CLI write the
-- ledger row; a Down started between the two finds no row to delete, and the
-- CLI then records a version whose schema is gone, so the next release skips
-- it. No lock on the ledger can see that interval. Run it as postgres by this
-- command line, never pasted into an interactive session:
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201030000_wp8b_contract.sql
-- The file sets ON_ERROR_STOP itself too: a refusal or any error ends psql at
-- once with a non-zero status, and nothing after it runs.
--
-- It refuses (wp8b_contract_down_refused, 55000) when a later migration is
-- in the ledger, or when private.wp8b_contract_down is missing. Otherwise, in
-- one transaction, it puts back what the Up recorded before it changed
-- anything: each dropped and replaced function with the same definition,
-- owner and privileges (no role gains EXECUTE); the two donor keys as they
-- were; the privileges on public.donations (table and columns) and on
-- public.stripe_raw_events exactly. It removes the seal, the outbox's gift
-- key and its index, the legacy outbox freeze, and the record, and deletes
-- 20261201030000 from supabase_migrations.schema_migrations in the same
-- transaction, so the ledger agrees with the schema and the next release
-- counts the version as pending and applies it again. The catch-up's links
-- and their audit rows stay, as people may already have signed in through
-- them.
--
-- Locks, under the Up's rule: it never waits for a lock while it holds one.
-- It takes public.donation_saga_outbox, public.donations,
-- public.staged_gifts, public.donors, public.stripe_raw_events and the
-- record private.wp8b_contract_down (when it exists; the Down drops it)
-- ACCESS EXCLUSIVE, and supabase_migrations.schema_migrations EXCLUSIVE
-- (when the ledger exists), in one step, each NOWAIT; when any is held elsewhere it
-- gives all back, sleeps 0.10 to 0.25 seconds and tries again, and after 40
-- tries stops with 55P03 wp8b_contract_down_busy, having changed nothing.
-- All are held to COMMIT, so no release records a version meanwhile.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = public, pg_catalog;

DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.donation_saga_outbox IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donations IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.staged_gifts IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donors IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.stripe_raw_events IN ACCESS EXCLUSIVE MODE NOWAIT;
      IF pg_catalog.to_regclass('private.wp8b_contract_down') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE private.wp8b_contract_down IN ACCESS EXCLUSIVE MODE NOWAIT';
      END IF;
      IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
        EXECUTE 'LOCK TABLE supabase_migrations.schema_migrations IN EXCLUSIVE MODE NOWAIT';
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8b_contract_down_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this Down needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Run the file again.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

DO $refuse$
DECLARE
  v_later TEXT;
BEGIN
  IF pg_catalog.to_regclass('private.wp8b_contract_down') IS NULL THEN
    RAISE EXCEPTION 'wp8b_contract_down_refused'
      USING ERRCODE = '55000',
            DETAIL = 'private.wp8b_contract_down is missing: 20261201030000 is not applied, or its Down has already run.';
  END IF;
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'SELECT pg_catalog.max(version) FROM supabase_migrations.schema_migrations WHERE version > ''20261201030000'''
      INTO v_later;
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'wp8b_contract_down_refused'
        USING ERRCODE = '55000',
              DETAIL = pg_catalog.format('A later migration is applied (%s); this Down is only for 20261201030000 as the newest.', v_later);
    END IF;
  END IF;
END;
$refuse$;

ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_donation_same_tenant_fk;
DROP INDEX public.donations_tenant_id_id_key;

DROP TRIGGER stripe_raw_events_sealed ON public.stripe_raw_events;
DROP TRIGGER stripe_raw_events_no_truncate ON public.stripe_raw_events;
DROP FUNCTION private.stripe_raw_events_sealed();

DROP TRIGGER donation_saga_outbox_legacy_frozen ON public.donation_saga_outbox;
DROP TRIGGER donation_saga_outbox_legacy_no_truncate ON public.donation_saga_outbox;
DROP FUNCTION private.donation_saga_outbox_legacy_frozen();

DO $restore$
DECLARE
  r RECORD;
  g RECORD;
  v_tbl TEXT;
  v_con TEXT;
BEGIN
  FOR r IN
    SELECT d.name, d.definition, d.owner, d.acl
      FROM private.wp8b_contract_down AS d
     WHERE d.kind IN ('function', 'replaced')
     ORDER BY d.kind, d.name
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
  END LOOP;

  FOR r IN
    SELECT d.name, d.owner, d.acl
      FROM private.wp8b_contract_down AS d
     WHERE d.kind = 'table_acl'
     ORDER BY d.name
  LOOP
    FOR g IN
      SELECT x.grantee, x.privilege_type
        FROM pg_catalog.pg_class AS c,
             pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS x
       WHERE c.oid = pg_catalog.to_regclass(r.name)
         AND x.grantee <> c.relowner
    LOOP
      EXECUTE pg_catalog.format(
        'REVOKE %s ON TABLE %s FROM %s CASCADE',
        g.privilege_type,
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
     WHERE a.attrelid = 'public.donations'::REGCLASS
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND a.attacl IS NOT NULL
  LOOP
    EXECUTE pg_catalog.format(
      'REVOKE %s (%I) ON TABLE public.donations FROM %s CASCADE',
      g.privilege_type,
      g.attname,
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END
    );
  END LOOP;
  FOR g IN
    SELECT d.name AS attname, x.grantee, x.privilege_type, x.is_grantable
      FROM private.wp8b_contract_down AS d,
           pg_catalog.aclexplode(d.acl::ACLITEM[]) AS x
     WHERE d.kind = 'column_acl'
  LOOP
    EXECUTE pg_catalog.format(
      'GRANT %s (%I) ON TABLE public.donations TO %s%s',
      g.privilege_type,
      g.attname,
      CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.quote_ident(g.grantee::REGROLE::TEXT) END,
      CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END
    );
  END LOOP;

  FOR r IN
    SELECT d.name, d.definition
      FROM private.wp8b_contract_down AS d
     WHERE d.kind = 'constraint'
     ORDER BY d.name
  LOOP
    v_tbl := pg_catalog.split_part(r.name, ' ', 1);
    v_con := pg_catalog.split_part(r.name, ' ', 2);
    EXECUTE pg_catalog.format(
      'ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',
      v_tbl, v_con, v_con, r.definition
    );
  END LOOP;
END;
$restore$;

DROP TABLE private.wp8b_contract_down;

DO $ledger$
BEGIN
  IF pg_catalog.to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    EXECUTE 'DELETE FROM supabase_migrations.schema_migrations WHERE version = ''20261201030000''';
  END IF;
END
$ledger$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
