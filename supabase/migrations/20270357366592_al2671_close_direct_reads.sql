-- CONTRACT-MIGRATION: after-release=14 issue=AL-2671 Apply only after a release containing 1059bafe55 serves all three apps and older deployments have drained. Confirm the release number before merging. Release 13 still uses direct reads and crm_missionary_labels. This migration keeps staff-only reads on public.donors and public.donor_pledges, removes 16 column grants from authenticated and retires six functions.
-- LOCK-REVIEWED: issue=AL-2671 The DO block's only dynamic statements are one REVOKE SELECT and one GRANT SELECT on each of public.donors and public.donor_activities. Both change the catalog alone: they read and rewrite no row, and lock_timeout bounds their wait. They are built from the catalog so that every other column keeps the right it has.
--
-- AL-2671: finish the move of direct table reads to the gated readers that
-- 20270323010000 began.
--
-- 1. "donors owner or staff select" and "donor pledges owner or staff select"
--    keep the staff read alone. A donor reads their record and pledges through
--    public.donor_own_record and public.donor_own_pledges; a missionary reads
--    partners and pledges through public.missionary_own_partners and
--    public.missionary_own_pledge_rows. With donations and donor_activities,
--    narrowed by 20270323010000, all four tables now admit staff alone.
-- 2. The column grants of authenticated lose the columns only the service role
--    and gated functions read. authenticated held all of donors and
--    donor_activities, and a table grant overrides a column revoke, so there
--    the grant becomes the list of the other columns it could read. The list
--    comes from the catalog: a column added before this runs stays readable.
-- 3. public.missionary_own_pledge_rows loses its result column payment_method,
--    whose value is always NULL. The function is dropped and created again because a
--    result column cannot be removed in place; its remaining text, owner, mode,
--    settings and grants are the ones in force.
-- 4. Six functions retired by the preceding release are dropped without CASCADE:
--    public.staff_giving_report and public.staff_giving_report_members, which
--    public.staff_giving_report_snapshot replaced, with their three private
--    helpers, and public.crm_missionary_labels.
--
-- The policies keep their names. No row and no grant of another role changes.
-- A column added to one of these tables after this needs its own grant.
-- scripts/verify/tenant-rls-catalog.mjs holds the column list and the four
-- tables from this version on.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on its table for a catalog
-- change; no row is read or written. The locks are taken one after another and
-- held until COMMIT, so each wait can hold back requests on that table, and on
-- the tables already locked, for up to five seconds. Then lock_timeout = '5s'
-- ends it: the whole file rolls back and can be applied again.
--
-- If a check refuses, compare the pledge reader, its settings and EXECUTE
-- grants, both policies and the table grants with the migrations in force.
-- Reconcile both directions and replay them on a copy before retrying.
--
-- Recovery. A second run does not fail: it sets the same policy text and
-- grants, creates the pledge reader again and finds the six functions gone, so
-- after a run lost between its COMMIT and its ledger row a fresh dispatch is
-- safe. This file has committed when this read-only check is true (false,
-- never an error, before it has):
-- Check begins
--   SELECT
--     EXISTS (
--       SELECT 1 FROM pg_catalog.pg_proc AS p
--        WHERE p.oid = pg_catalog.to_regprocedure('public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)')
--          AND pg_catalog.md5(p.prosrc) = 'adf39edeb82e56a05c3ae5a8bca10b69'
--     )
--     AND NOT EXISTS (
--       SELECT 1
--         FROM (VALUES
--           ('public.donors', 'stripe_customer_id'),
--           ('public.donations', 'donor_id'),
--           ('public.donations', 'pledge_id'),
--           ('public.donations', 'provider_account_ref'),
--           ('public.donations', 'stripe_charge_id'),
--           ('public.donations', 'stripe_payment_intent_id'),
--           ('public.donations', 'stripe_refund_ids'),
--           ('public.donor_activities', 'donor_id'),
--           ('public.donor_pledges', 'donor_id'),
--           ('public.donor_pledges', 'payment_method'),
--           ('public.donor_pledges', 'stripe_subscription_id'),
--           ('public.posted_gift_entries', 'entry_kind'),
--           ('public.posted_gift_entries', 'source_key'),
--           ('public.gift_receipt_facts', 'fact_reason'),
--           ('public.email_send_logs', 'recipient_id'),
--           ('public.email_send_logs', 'recipient_kind')
--         ) AS c(relation, col)
--        WHERE pg_catalog.has_column_privilege('authenticated', c.relation, c.col, 'SELECT')
--     )
--     AND NOT EXISTS (
--       SELECT 1
--         FROM pg_catalog.pg_policies AS p
--        WHERE p.schemaname = 'public'
--          AND (p.tablename, p.policyname) IN (
--            ('donors', 'donors owner or staff select'),
--            ('donor_pledges', 'donor pledges owner or staff select'))
--          AND p.qual LIKE '%assignment_is%'
--     )
--     AND NOT EXISTS (
--       SELECT 1
--         FROM (VALUES
--           ('public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer)'),
--           ('public.staff_giving_report(text,date,date,jsonb,text,integer)'),
--           ('private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean)'),
--           ('private.giving_report_request(text,date,date,jsonb,integer)'),
--           ('private.giving_report_population(uuid,date,date)'),
--           ('public.crm_missionary_labels(uuid,uuid[])')
--         ) AS f(name)
--        WHERE pg_catalog.to_regprocedure(f.name) IS NOT NULL
--     ) AS committed;
-- Check ends
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270357366592.
--
-- Down: rollback_20270357366592_al2671_close_direct_reads.sql restores the
-- policies, the grants and the seven functions.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_signature constant text := 'public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)';
  v_original constant text := '99070e0615664d425082bb89f156824d';
  v_path constant text := pg_catalog.current_setting('search_path');
  v_definition text;
  v_policy record;
  v_table text;
  v_closed text;
BEGIN
  PERFORM pg_catalog.set_config('search_path', '', true);

  SELECT pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) INTO v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = pg_catalog.to_regprocedure(v_signature)
     AND p.proowner = 'postgres'::regrole
     AND ARRAY(SELECT acl::text FROM pg_catalog.unnest(p.proacl) AS acl ORDER BY acl::text COLLATE "C")
         = ARRAY['authenticated=X/postgres', 'postgres=X/postgres'];

  IF v_definition IS DISTINCT FROM v_original
     AND v_definition IS DISTINCT FROM 'a7ab967a4c598a1c64f8a4d77376333d' THEN
    RAISE EXCEPTION 'Unexpected definition of %', v_signature;
  END IF;

  FOR v_policy IN
    SELECT * FROM (VALUES
      ('donors', 'donors owner or staff select', 'd5d67c1ea345ff8afd96a75fbe537c1d'),
      ('donor_pledges', 'donor pledges owner or staff select', 'fecaefe4a1178c2cc381b32de823b7e1')
    ) AS expected(relation, policy, prior_qual)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policies AS p
       WHERE p.schemaname = 'public' AND p.tablename = v_policy.relation
         AND p.policyname = v_policy.policy
         AND p.roles = ARRAY['authenticated']::name[]
         AND p.cmd = 'SELECT' AND p.permissive = 'PERMISSIVE'
         AND pg_catalog.md5(p.qual) = CASE
               WHEN v_definition = v_original THEN v_policy.prior_qual
               ELSE '11b94666d7492cd1af0c27e1a80dc18b'
             END
    ) THEN
      RAISE EXCEPTION 'Unexpected policy % on public.%', v_policy.policy, v_policy.relation;
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('search_path', v_path, true);

  FOR v_table, v_closed IN
    VALUES ('public.donors', 'stripe_customer_id'), ('public.donor_activities', 'donor_id')
  LOOP
    IF v_definition = v_original THEN
      IF NOT pg_catalog.has_table_privilege('authenticated', v_table, 'SELECT') THEN
        RAISE EXCEPTION 'Unexpected SELECT grants on %', v_table;
      END IF;
    ELSIF EXISTS (
      SELECT 1 FROM pg_catalog.pg_attribute AS a
       WHERE a.attrelid = v_table::regclass
         AND a.attnum > 0 AND NOT a.attisdropped
         AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
             IS DISTINCT FROM (a.attname <> v_closed)
    ) THEN
      RAISE EXCEPTION 'Unexpected SELECT grants on %', v_table;
    END IF;
  END LOOP;
END
$check$;

ALTER POLICY "donors owner or staff select" ON public.donors
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

ALTER POLICY "donor pledges owner or staff select" ON public.donor_pledges
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));

DO $grants$
DECLARE
  v_relation regclass;
  v_columns text;
BEGIN
  FOR v_relation, v_columns IN
    SELECT a.attrelid::regclass,
           pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
      FROM pg_catalog.pg_attribute AS a
     WHERE a.attrelid IN ('public.donors'::regclass, 'public.donor_activities'::regclass)
       AND a.attnum > 0
       AND NOT a.attisdropped
       AND (a.attrelid, a.attname) NOT IN (
         ('public.donors'::regclass, 'stripe_customer_id'),
         ('public.donor_activities'::regclass, 'donor_id'))
       AND pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT')
     GROUP BY a.attrelid
  LOOP
    EXECUTE pg_catalog.format('REVOKE SELECT ON %s FROM authenticated', v_relation);
    EXECUTE pg_catalog.format('GRANT SELECT (%s) ON %s TO authenticated', v_columns, v_relation);
  END LOOP;
END;
$grants$;

REVOKE SELECT (
  donor_id, pledge_id, provider_account_ref, stripe_charge_id,
  stripe_payment_intent_id, stripe_refund_ids
) ON public.donations FROM authenticated;

REVOKE SELECT (
  donor_id, payment_method, stripe_subscription_id
) ON public.donor_pledges FROM authenticated;

REVOKE SELECT (entry_kind, source_key) ON public.posted_gift_entries FROM authenticated;

REVOKE SELECT (fact_reason) ON public.gift_receipt_facts FROM authenticated;

REVOKE SELECT (recipient_id, recipient_kind) ON public.email_send_logs FROM authenticated;

DROP FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer);

CREATE FUNCTION public.missionary_own_pledge_rows(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_active_only boolean DEFAULT false, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 1000)
 RETURNS TABLE(id uuid, donor_id uuid, missionary_id uuid, amount bigint, currency text, frequency text, status text, start_date date, created_at timestamp with time zone, end_date date, next_payment_date date, total_paid bigint, total_expected bigint, payments_completed integer, payments_remaining integer, is_current_commitment boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_donor_ids uuid[];
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donor_ids IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(donor.id), '{}'::uuid[])
      INTO v_donor_ids
      FROM public.donors AS donor
     WHERE donor.tenant_id = v_tenant_id
       AND donor.id = ANY (p_donor_ids)
       AND private.donor_named_to_worker(donor, v_worker_id);
  END IF;

  RETURN QUERY
  WITH page AS MATERIALIZED (
    SELECT pledge.*
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND (p_donor_ids IS NULL OR pledge.donor_id = ANY (v_donor_ids))
       AND (p_active_only IS NOT TRUE OR pledge.status = 'active')
       AND (p_after_id IS NULL OR pledge.id > p_after_id)
     ORDER BY pledge.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000)
  ),
  commitments AS MATERIALIZED (
    SELECT DISTINCT ON (pledge.donor_id) pledge.id
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND pledge.status = 'active'
       AND pg_catalog.lower(pledge.frequency) IN (
         'weekly', 'biweekly', 'monthly', 'quarterly', 'annually', 'annual', 'yearly'
       )
     ORDER BY pledge.donor_id,
              pg_catalog.date_trunc('milliseconds', pledge.created_at) DESC NULLS FIRST,
              pledge.id DESC
  )
  SELECT page.id,
         CASE
           WHEN private.donor_named_to_worker(donor, v_worker_id) THEN page.donor_id
         END,
         page.missionary_id,
         page.amount,
         page.currency,
         page.frequency,
         page.status,
         page.start_date,
         page.created_at,
         page.end_date,
         page.next_payment_date,
         page.total_paid,
         page.total_expected,
         page.payments_completed,
         page.payments_remaining,
         page.id IN (SELECT commitment.id FROM commitments AS commitment)
    FROM page
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = page.donor_id
   ORDER BY page.id;
END;
$function$;

COMMENT ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) IS
  'The pledges to the signed-in worker''s own ministry, paged by id, naming a giver only where the giver is named to that worker (AL-2671).';
ALTER FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer) TO authenticated;

DROP FUNCTION IF EXISTS public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer);
DROP FUNCTION IF EXISTS public.staff_giving_report(text,date,date,jsonb,text,integer);
DROP FUNCTION IF EXISTS private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean);
DROP FUNCTION IF EXISTS private.giving_report_request(text,date,date,jsonb,integer);
DROP FUNCTION IF EXISTS private.giving_report_population(uuid,date,date);
DROP FUNCTION IF EXISTS public.crm_missionary_labels(uuid,uuid[]);

NOTIFY pgrst, 'reload schema';

COMMIT;
