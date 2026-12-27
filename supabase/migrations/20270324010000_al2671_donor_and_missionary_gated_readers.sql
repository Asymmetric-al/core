-- EXPAND-EXCEPTION: Adds three functions and repoints five policies to the same rows. Each REVOKE ALL covers only a function this migration creates, before its one grant. issue=AL-2671
--
-- AL-2671: move donor profile self-reads and missionary pledge reads behind
-- gated readers, and repoint the dependent own-donor policies.
--
-- 1. authz.caller_donor_ids() returns the donors of the request's tenant whose
--    Party is linked to the signed-in caller, as authz.caller_missionary_ids()
--    does for ministry assignments.
-- 2. Five policies find the caller's donor through it instead of a sub-select
--    on public.donors: three on donor_feed_preferences, "tenant scoped own or
--    staff read" on follows and the partners-only branch of "posts tenant
--    read". Names, roles, commands and every other condition stay as they are,
--    and each policy admits the same rows.
-- 3. public.donor_own_record() returns the donor portal's own profile fields,
--    with stripe_customer_configured as a boolean. No row means that the login
--    has no donor record; 21000 with hint multiple_donor_records means more
--    than one.
-- 4. public.missionary_own_pledge_rows(...) pages the pledges to the caller's
--    own ministry by id. donor_id is given only where
--    private.donor_named_to_worker holds, and p_donor_ids selects only such
--    donors. is_current_commitment marks each giver's newest active recurring
--    pledge, so a caller that adds up monthly support counts each giver once
--    without needing to know who they are.
--
-- Locks: ALTER POLICY takes ACCESS EXCLUSIVE on its table for a catalog
-- change; no row is read or written. lock_timeout = '5s' stops rather than
-- queue behind traffic.
--
-- Recovery. A second run does not fail: every statement writes the same
-- function, grant or policy text again, so after a run lost between its COMMIT
-- and its ledger row a fresh dispatch is safe. This file has committed when
-- this read-only check is true (false, never an error, before it has):
-- Check begins
--   SELECT
--     pg_catalog.to_regprocedure('authz.caller_donor_ids()') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.donor_own_record()') IS NOT NULL
--     AND pg_catalog.to_regprocedure('public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)') IS NOT NULL
--     AND (
--       SELECT pg_catalog.count(*)
--         FROM pg_catalog.pg_policies AS p
--        WHERE p.schemaname = 'public'
--          AND (p.tablename, p.policyname) IN (
--            ('donor_feed_preferences', 'donor_feed_preferences_own_select'),
--            ('donor_feed_preferences', 'donor_feed_preferences_own_insert'),
--            ('donor_feed_preferences', 'donor_feed_preferences_own_update'),
--            ('follows', 'tenant scoped own or staff read'),
--            ('posts', 'posts tenant read'))
--          AND pg_catalog.concat(p.qual, p.with_check) LIKE '%authz.caller_donor_ids()%'
--     ) = 5 AS committed;
-- Check ends
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270324010000.
--
-- Down: rollback_20270324010000_al2671_donor_and_missionary_gated_readers.sql
-- restores the five policies and drops the three functions. Roll the apps back
-- first: the donor portal and the missionary workspace call two of them.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION authz.caller_donor_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id
    FROM public.donors AS d
    JOIN public.account_links AS al
      ON al.tenant_id = d.tenant_id
     AND al.party_id = d.party_id
   WHERE d.tenant_id = authz.current_tenant_id()
     AND al.user_id = auth.uid();
$$;

COMMENT ON FUNCTION authz.caller_donor_ids() IS
  'The donors the signed-in caller is linked to in the request''s tenant, for the own-donor policies (AL-2671).';

ALTER FUNCTION authz.caller_donor_ids() OWNER TO postgres;
REVOKE ALL ON FUNCTION authz.caller_donor_ids()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.caller_donor_ids() TO authenticated;

ALTER POLICY "donor_feed_preferences_own_select" ON public.donor_feed_preferences
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'::authz.membership_role))
    AND donor_id IN (SELECT authz.caller_donor_ids())
  );

ALTER POLICY "donor_feed_preferences_own_insert" ON public.donor_feed_preferences
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'::authz.membership_role))
    AND donor_id IN (SELECT authz.caller_donor_ids())
  );

ALTER POLICY "donor_feed_preferences_own_update" ON public.donor_feed_preferences
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'::authz.membership_role))
    AND donor_id IN (SELECT authz.caller_donor_ids())
  )
  WITH CHECK (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (SELECT authz.assignment_is('donor'::authz.membership_role))
    AND donor_id IN (SELECT authz.caller_donor_ids())
  );

ALTER POLICY "tenant scoped own or staff read" ON public.follows
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (SELECT authz.staff_read())
      OR (
        (SELECT authz.assignment_is('donor'::authz.membership_role))
        AND donor_id IN (SELECT authz.caller_donor_ids())
      )
    )
  );

ALTER POLICY "posts tenant read" ON public.posts
  USING (
    tenant_id = (SELECT authz.current_tenant_id())
    AND (
      (
        author_user_id = (SELECT authz.current_user_id())
        AND (SELECT authz.assignment_is('missionary'::authz.membership_role))
      )
      OR (
        status IN ('published', 'hidden', 'flagged')
        AND (SELECT authz.assignment_holds('updates.review'))
      )
      OR (
        review_state = 'approved'
        AND status = 'published'
        AND NOT worker_withheld
        AND (
          visibility = 'public'
          OR (SELECT authz.staff_read())
          OR (
            visibility = 'partners_only'
            AND (SELECT authz.assignment_is('donor'::authz.membership_role))
            AND ministry_assignment_id IN (
              SELECT follow.ministry_assignment_id
                FROM public.follows AS follow
               WHERE follow.tenant_id = (SELECT authz.current_tenant_id())
                 AND follow.status = 'approved'
                 AND follow.donor_id IN (SELECT authz.caller_donor_ids())
            )
          )
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.donor_own_record()
RETURNS TABLE(
  id uuid,
  tenant_id uuid,
  name text,
  email text,
  phone text,
  mobile text,
  preferred_contact text,
  avatar_url text,
  location text,
  status text,
  giving_preferences jsonb,
  total_given bigint,
  first_gift_date date,
  last_gift_date timestamp with time zone,
  last_gift_amount bigint,
  gift_count integer,
  frequency text,
  joined_date date,
  receipt_email_frequency text,
  default_update_frequency text,
  preferred_language text,
  do_not_contact boolean,
  do_not_email boolean,
  has_active_pledge boolean,
  address jsonb,
  stripe_customer_configured boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
  v_donor_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_donor_id
    INTO v_tenant_id, v_donor_id
    FROM private.require_caller_donor_scope() AS s;

  RETURN QUERY
  SELECT d.id,
         d.tenant_id,
         d.name,
         d.email,
         d.phone,
         d.mobile,
         d.preferred_contact,
         d.avatar_url,
         d.location,
         d.status,
         d.giving_preferences,
         d.total_given,
         d.first_gift_date,
         d.last_gift_date,
         d.last_gift_amount,
         d.gift_count,
         d.frequency,
         d.joined_date,
         d.receipt_email_frequency,
         d.default_update_frequency,
         d.preferred_language,
         d.do_not_contact,
         d.do_not_email,
         d.has_active_pledge,
         d.address,
         COALESCE(d.stripe_customer_id, '') <> ''
    FROM public.donors AS d
   WHERE d.tenant_id = v_tenant_id
     AND d.id = v_donor_id;
END;
$$;

COMMENT ON FUNCTION public.donor_own_record() IS
  'The signed-in donor''s own profile fields in the request''s tenant, for the donor portal (AL-2671).';

ALTER FUNCTION public.donor_own_record() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_own_record()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_own_record() TO authenticated;

CREATE OR REPLACE FUNCTION public.missionary_own_pledge_rows(
  p_donor_ids uuid[] DEFAULT NULL::uuid[],
  p_active_only boolean DEFAULT FALSE,
  p_after_id uuid DEFAULT NULL::uuid,
  p_limit integer DEFAULT 1000
)
RETURNS TABLE(
  id uuid,
  donor_id uuid,
  missionary_id uuid,
  amount bigint,
  currency text,
  frequency text,
  status text,
  start_date date,
  created_at timestamp with time zone,
  end_date date,
  next_payment_date date,
  total_paid bigint,
  total_expected bigint,
  payments_completed integer,
  payments_remaining integer,
  payment_method text,
  is_current_commitment boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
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
         page.payment_method,
         page.id IN (SELECT commitment.id FROM commitments AS commitment)
    FROM page
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = page.donor_id
   ORDER BY page.id;
END;
$$;

COMMENT ON FUNCTION public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer) IS
  'The pledges to the signed-in worker''s own ministry, paged by id, naming a giver only where the giver is named to that worker (AL-2671).';

ALTER FUNCTION public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer)
  TO authenticated;

SELECT pg_notify('pgrst', 'reload schema');
COMMIT;
