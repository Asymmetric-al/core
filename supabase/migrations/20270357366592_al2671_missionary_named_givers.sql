-- AL-2671: a missionary sees who gave to them.
--
-- Readers beside the ones in force, and two functions of 20270357366576 with one
-- condition widened. No row is touched. The next release calls the new readers;
-- a later contract migration drops the ones it no longer calls.
--
--   * private.worker_named_givers(uuid, uuid, uuid[]): the one rule. A donor is
--     a named giver of a worker when a posted gift to that worker, or to a fund
--     of theirs, is not anonymous now, still has money left, and the donor is
--     not restricted. The gift's own choice decides, with its corrections. The
--     donor's setting plays no part: it is only where a new gift's choice
--     starts (contracts 83309d47007d0aba6d98 and 838f47898c80fed58764).
--   * private.worker_seen_donors(uuid, uuid, uuid[]): whom a worker sees by name,
--     of the donors asked about: an assigned partner as before, or a named giver.
--   * public.missionary_supporters: Partners. Assigned partners first, as
--     today, then everyone else who is a named giver.
--   * public.missionary_supporter_names, _recent_gifts, _gifts, _summary,
--     _monthly, _recurring and _requests: the same answers as
--     missionary_named_partners, missionary_recent_gifts,
--     missionary_partner_gifts, missionary_giving_summary,
--     missionary_monthly_support, missionary_recurring_support and
--     missionary_own_follower_requests, with named givers named as well.
--
--   * tenant_guard.set_partner_update_access and
--     public.missionary_removed_update_readers, replaced: a missionary removes
--     anyone they see by name from their partners-only updates, and lets them back
--     in (ADR-0242, decision 2, path 1). Both ask worker_seen_donors, where they
--     asked for an assigned partner. Everything else about them stays: the
--     capability, the worker's own ministry, the lock, what a missionary may know
--     of a removal, the audit entry, the owner and the grants. For anybody else
--     they answer NULL and nothing, as before. A removal stays in force when the
--     giver can no longer be named. The release that is running lists assigned
--     partners only, so it asks both about nobody else.
--
-- What stays as it is: a partner the missionary added keeps the rule of
-- private.donor_named_to_worker. Older-format gifts, pledges, activities and
-- tasks name only those partners. A monthly gift names its giver only when the
-- monthly gift itself is not anonymous. Someone who is not an assigned partner
-- gets name, email, phones, preferred contact and picture; birthday, spouse,
-- location, website and organization stay with assigned partners. The mailing
-- address is on no row, because the platform field policy withholds it.
--
-- An unknown donor, a restricted one and one who gave only anonymously answer
-- alike: with nothing. The organization and the worker come only from the
-- caller's own membership.
--
-- worker_named_givers and worker_seen_donors are SECURITY DEFINER so that
-- tenant_guard, which runs the recurring reader and the command, can ask them
-- without rights of its own on the gift readers.
--
-- Locks: none on any table.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION (42723). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT pg_catalog.count(*) = 11
--        AND pg_catalog.bool_and(NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE'))
--        AND pg_catalog.bool_and(
--              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
--              = (p.proname NOT IN ('worker_named_givers', 'worker_seen_donors'))) AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid IN (
--    pg_catalog.to_regprocedure('private.worker_named_givers(uuid, uuid, uuid[])'),
--    pg_catalog.to_regprocedure('private.worker_seen_donors(uuid, uuid, uuid[])'),
--    pg_catalog.to_regprocedure('public.missionary_supporters(integer, integer)'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_names(uuid[])'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_recent_gifts()'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_gifts(uuid)'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_summary(timestamptz, date)'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_monthly(uuid[])'),
--    pg_catalog.to_regprocedure('tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer)'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_recurring(uuid, uuid[], integer)'),
--    pg_catalog.to_regprocedure('public.missionary_supporter_requests()')
--  );
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2671-missionary-named-givers.md.
-- Down: this file's rollback_ file, after the release that calls the readers is
-- no longer serving. Take this file back before 20270357366576 is taken back, and
-- apply it again after that one.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE FUNCTION private.worker_named_givers(p_tenant_id uuid, p_worker_id uuid, p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid, first_date date, last_date date)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  WITH given AS MATERIALIZED (
    SELECT gift.donor_id,
           pg_catalog.min(gift.gift_date) AS first_date,
           pg_catalog.max(gift.gift_date) AS last_date
      FROM private.worker_posted_gifts(p_tenant_id, p_worker_id, NULL, NULL) AS gift
     WHERE gift.donor_id IS NOT NULL
       AND (p_donor_ids IS NULL OR gift.donor_id = ANY (p_donor_ids))
     GROUP BY gift.donor_id
  )
  SELECT given.donor_id, given.first_date, given.last_date
    FROM given
    JOIN private.worker_visible_donor_ids(
           p_tenant_id, ARRAY(SELECT g.donor_id FROM given AS g)
         ) AS visible
      ON visible.donor_id = given.donor_id;
$function$;

ALTER FUNCTION private.worker_named_givers(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_named_givers(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.worker_named_givers(uuid, uuid, uuid[]) TO tenant_guard;

COMMENT ON FUNCTION private.worker_named_givers(uuid, uuid, uuid[]) IS
  'AL-2671: the donors with a posted gift to this worker that has money left and may carry their name, with the first and last date of those gifts. NULL asks for all of them.';

CREATE FUNCTION private.worker_seen_donors(p_tenant_id uuid, p_worker_id uuid, p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT donor.id
    FROM public.donors AS donor
    LEFT JOIN private.worker_named_givers(
           p_tenant_id, p_worker_id, COALESCE(p_donor_ids, '{}'::uuid[])
         ) AS giver
      ON giver.donor_id = donor.id
   WHERE donor.tenant_id = p_tenant_id
     AND donor.id = ANY (p_donor_ids)
     AND (giver.donor_id IS NOT NULL OR private.donor_named_to_worker(donor, p_worker_id));
$function$;

ALTER FUNCTION private.worker_seen_donors(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_seen_donors(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.worker_seen_donors(uuid, uuid, uuid[]) TO tenant_guard;

COMMENT ON FUNCTION private.worker_seen_donors(uuid, uuid, uuid[]) IS
  'AL-2671: of the donors asked about, those this worker sees by name: a partner assigned to them who shows their name, or a named giver.';

CREATE FUNCTION public.missionary_supporters(p_limit integer DEFAULT NULL, p_offset integer DEFAULT 0)
RETURNS TABLE (
  place bigint, id uuid, name text, email text, phone text, mobile text, work_phone text,
  preferred_contact text, avatar_url text, location text, website text, organization text,
  birthday date, anniversary date, spouse text, contact_wish text, first_gift_date date,
  last_gift_date timestamptz, frequency text, has_active_pledge boolean, created_at timestamptz,
  donor_is_restricted_party boolean, named_to_worker boolean, own_partner boolean, can_edit boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH giver AS MATERIALIZED (
    SELECT * FROM private.worker_named_givers(v_tenant_id, v_worker_id, NULL)
  ),
  roster AS (
    SELECT donor.id, TRUE AS own, donor.created_at AS added, NULL::date AS gave
      FROM public.donors AS donor
     WHERE donor.tenant_id = v_tenant_id
       AND donor.ministry_assignment_id = v_worker_id
    UNION ALL
    SELECT donor.id, FALSE, NULL, giver.last_date
      FROM giver
      JOIN public.donors AS donor
        ON donor.tenant_id = v_tenant_id
       AND donor.id = giver.donor_id
     WHERE donor.ministry_assignment_id IS DISTINCT FROM v_worker_id
  ),
  page AS MATERIALIZED (
    SELECT roster.id,
           roster.own,
           pg_catalog.row_number() OVER (
             ORDER BY roster.own DESC, roster.added DESC NULLS LAST, roster.gave DESC, roster.id
           ) AS place
      FROM roster
     ORDER BY place
     LIMIT CASE WHEN p_limit IS NOT NULL THEN GREATEST(0, LEAST(p_limit, 250)) END
    OFFSET GREATEST(0, COALESCE(p_offset, 0))
  )
  SELECT page.place,
         donor.id,
         CASE WHEN shown.named THEN donor.name END,
         CASE WHEN shown.named THEN donor.email END,
         CASE WHEN shown.named THEN donor.phone END,
         CASE WHEN shown.named THEN donor.mobile END,
         CASE WHEN shown.named THEN donor.work_phone END,
         CASE WHEN shown.named THEN donor.preferred_contact END,
         CASE WHEN shown.named THEN donor.avatar_url END,
         CASE WHEN rule.added_by_name THEN donor.location END,
         CASE WHEN rule.added_by_name THEN donor.website END,
         CASE WHEN rule.added_by_name THEN donor.organization END,
         CASE WHEN rule.added_by_name THEN donor.birthday END,
         CASE WHEN rule.added_by_name THEN donor.anniversary END,
         CASE WHEN rule.added_by_name THEN donor.spouse END,
         CASE
           WHEN NOT shown.named THEN NULL
           WHEN donor.do_not_contact THEN 'no_contact'
           WHEN donor.do_not_email THEN 'no_email'
         END,
         giver.first_date,
         pg_catalog.timezone('UTC', giver.last_date::timestamp),
         CASE WHEN page.own THEN donor.frequency END,
         CASE WHEN page.own THEN EXISTS (
           SELECT FROM public.donor_pledges AS pledge
            WHERE pledge.tenant_id = v_tenant_id
              AND pledge.missionary_id = v_worker_id
              AND pledge.donor_id = donor.id
              AND pg_catalog.lower(pledge.status) = 'active'
         ) END,
         CASE WHEN page.own THEN donor.created_at END,
         CASE WHEN shown.named THEN FALSE END,
         shown.named,
         page.own,
         rule.added_by_name
    FROM page
    JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = page.id
    LEFT JOIN giver
      ON giver.donor_id = donor.id
   CROSS JOIN LATERAL (
     SELECT private.donor_named_to_worker(donor, v_worker_id) AS added_by_name
   ) AS rule
   CROSS JOIN LATERAL (
     SELECT rule.added_by_name OR giver.donor_id IS NOT NULL AS named
   ) AS shown
   ORDER BY page.place;
END;
$function$;

ALTER FUNCTION public.missionary_supporters(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporters(integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporters(integer, integer) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporters(integer, integer) IS
  'AL-2671: the partners assigned to the calling missionary, and after them everyone else who gave to them by name.';

CREATE FUNCTION public.missionary_supporter_names(p_donor_ids uuid[])
RETURNS TABLE (id uuid, name text, email text, avatar_url text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 1000 THEN
    RAISE EXCEPTION 'Ask about at most 1,000 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT donor.id, donor.name, donor.email, donor.avatar_url
    FROM private.worker_seen_donors(v_tenant_id, v_worker_id, p_donor_ids) AS seen
    JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = seen.donor_id;
END;
$function$;

ALTER FUNCTION public.missionary_supporter_names(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_names(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_names(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_names(uuid[]) IS
  'AL-2671: of the partners asked about, name, email and picture of those who gave to the calling missionary by name or were added by them.';

CREATE FUNCTION public.missionary_supporter_recent_gifts()
 RETURNS TABLE(posted_gift_id uuid, donor_id uuid, gift_date date, currency text, amount_cents bigint, is_recurring boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER ROWS 250
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH gift AS MATERIALIZED (
    SELECT * FROM private.worker_posted_gifts(v_tenant_id, v_worker_id, NULL, 250)
  )
  SELECT gift.posted_gift_id,
         visible.donor_id,
         gift.gift_date,
         gift.currency,
         gift.amount_cents,
         gift.is_recurring
    FROM gift
    LEFT JOIN private.worker_visible_donor_ids(
           v_tenant_id, ARRAY(SELECT g.donor_id FROM gift AS g)
         ) AS visible
      ON visible.donor_id = gift.donor_id
   ORDER BY gift.gift_date DESC, gift.posted_gift_id DESC;
END;
$function$;

ALTER FUNCTION public.missionary_supporter_recent_gifts() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_recent_gifts()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_recent_gifts() TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_recent_gifts() IS
  'AL-2671: the calling missionary''s newest 250 posted gifts with money left after refunds, with the giver''s id where the gift may carry their name.';

CREATE FUNCTION public.missionary_supporter_gifts(p_donor_id uuid)
 RETURNS TABLE(gift_id uuid, gift_date date, currency text, amount_cents bigint, is_recurring boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER ROWS 100
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_added_by_name boolean;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF private.donor_is_restricted_by_id(v_tenant_id, p_donor_id) IS NOT FALSE THEN
    RETURN;
  END IF;

  v_added_by_name := private.donor_named_to_worker_by_id(v_tenant_id, p_donor_id, v_worker_id);

  RETURN QUERY
  WITH posted AS (
    SELECT gift.id, gift.gift_date, gift.currency, gift.donation_id, kept.cents
      FROM public.posted_gifts AS gift
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(GREATEST(0::bigint, line.effective_amount_cents))::bigint AS cents
         FROM private.posted_gift_current_lines AS line
        WHERE line.tenant_id = v_tenant_id
          AND line.posted_gift_id = gift.id
          AND line.missionary_id = v_worker_id
          AND line.is_anonymous IS FALSE
     ) AS kept
     WHERE gift.tenant_id = v_tenant_id
       AND gift.donor_id = p_donor_id
       AND kept.cents > 0
     ORDER BY gift.gift_date DESC, gift.id DESC
     LIMIT 250
  ),
  older AS (
    SELECT gift.id, gift.gift_date, own.currency,
           own.amount - COALESCE(own.refund_amount, 0::bigint) AS cents,
           gift.recurring
      FROM (
        SELECT stored.id, stored.gift_date, stored.is_recurring IS TRUE AS recurring
          FROM public.donations AS stored
         WHERE stored.tenant_id = v_tenant_id
           AND stored.donor_id = p_donor_id
           AND stored.missionary_id = v_worker_id
           AND stored.intake_format = 'legacy_header'
           AND stored.is_anonymous IS NOT TRUE
           AND v_added_by_name
         ORDER BY stored.gift_date DESC, stored.id DESC
        OFFSET 0
      ) AS gift
     CROSS JOIN LATERAL private.legacy_gift_worker_view(v_tenant_id, gift.id, v_worker_id) AS own
     WHERE own.holds
       AND own.status = 'completed'
       AND own.amount > COALESCE(own.refund_amount, 0::bigint)
     ORDER BY gift.gift_date DESC, gift.id DESC
     LIMIT 250
  ),
  gifts AS (
    SELECT p.id, p.gift_date, p.currency, p.cents,
           (intake.is_recurring AND intake.intake_format = 'line_based') IS TRUE AS recurring
      FROM posted AS p
      LEFT JOIN public.donations AS intake
        ON intake.tenant_id = v_tenant_id
       AND intake.id = p.donation_id
    UNION ALL
    SELECT o.id, o.gift_date, o.currency, o.cents, o.recurring
      FROM older AS o
  )
  SELECT g.id, g.gift_date, g.currency, g.cents, g.recurring
    FROM gifts AS g
   ORDER BY g.gift_date DESC, g.id DESC
   LIMIT 250;
END;
$function$;

ALTER FUNCTION public.missionary_supporter_gifts(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_gifts(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_gifts(uuid) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_gifts(uuid) IS
  'AL-2671: one supporter''s gifts to the calling missionary that may carry their name, newest first.';

CREATE FUNCTION public.missionary_supporter_summary(p_since timestamp with time zone, p_month date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_month timestamp := pg_catalog.date_trunc('month', p_month::timestamp);
  v_before date := v_month - INTERVAL '23 months';
  v_lately date := v_month - INTERVAL '11 months';
  v_until date := v_month + INTERVAL '1 month';
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_since IS NULL OR p_month IS NULL THEN
    RAISE EXCEPTION 'Say from when, and up to which month.'
      USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH gift AS MATERIALIZED (
      SELECT posted.donor_id,
             posted.gift_date,
             posted.currency,
             CASE WHEN posted.is_recurring THEN 'recurring' ELSE 'one_time' END AS kind,
             posted.amount_cents AS cents
        FROM private.worker_posted_gifts(
               v_tenant_id, v_worker_id, (p_since AT TIME ZONE 'UTC')::date, NULL
             ) AS posted
      UNION ALL
      SELECT legacy.donor_id,
             legacy.gift_date,
             legacy.currency,
             legacy.donation_type,
             legacy.amount - GREATEST(0::bigint, legacy.refund_amount)
        FROM public.missionary_own_legacy_gifts() AS legacy
       WHERE legacy.status = 'completed'
         AND legacy.created_at >= p_since
         AND legacy.amount > GREATEST(0::bigint, legacy.refund_amount)
    ),
    day AS (
      SELECT gift.gift_date,
             gift.kind,
             gift.currency,
             pg_catalog.sum(gift.cents)::bigint AS cents
        FROM gift
       GROUP BY gift.gift_date, gift.kind, gift.currency
    ),
    giver AS (
      SELECT gift.donor_id,
             pg_catalog.bool_or(gift.gift_date >= v_lately) AS again
        FROM gift
       WHERE gift.donor_id IS NOT NULL
         AND gift.gift_date >= v_before
         AND gift.gift_date < v_until
       GROUP BY gift.donor_id
      HAVING pg_catalog.bool_or(gift.gift_date < v_lately)
    )
    SELECT pg_catalog.jsonb_build_object(
             'days', COALESCE(
               (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(day)
                         ORDER BY day.gift_date, day.kind, day.currency)
                  FROM day),
               '[]'::jsonb
             ),
             'year', (
               SELECT pg_catalog.jsonb_build_object(
                        'gift_count', pg_catalog.count(*),
                        'median_cents', pg_catalog.round(
                          (pg_catalog.percentile_cont(0.5)
                             WITHIN GROUP (ORDER BY gift.cents))::numeric
                        )
                      )
                 FROM gift
                WHERE gift.gift_date >= v_lately
                  AND gift.gift_date < v_until
             ) || (
               SELECT pg_catalog.jsonb_build_object(
                        'partners_before', pg_catalog.count(*),
                        'partners_again', pg_catalog.count(*) FILTER (WHERE giver.again)
                      )
                 FROM giver
                 JOIN private.worker_visible_donor_ids(
                        v_tenant_id, ARRAY(SELECT g.donor_id FROM giver AS g)
                      ) AS visible
                   ON visible.donor_id = giver.donor_id
             )
           )
  );
END;
$function$;

ALTER FUNCTION public.missionary_supporter_summary(timestamptz, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_summary(timestamptz, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_summary(timestamptz, date) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_summary(timestamptz, date) IS
  'AL-2671: the calling missionary''s giving by day, and how many who gave by name gave again.';

CREATE FUNCTION public.missionary_supporter_monthly(p_donor_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_answer jsonb;
BEGIN
  SELECT scope.out_tenant_id, scope.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS scope;

  WITH lines AS MATERIALIZED (
    SELECT * FROM private.worker_monthly_lines(v_tenant_id, v_worker_id)
  ), gave AS MATERIALIZED (
    SELECT given.donor_id
      FROM private.worker_named_givers(
             v_tenant_id, v_worker_id, ARRAY(SELECT line.donor_id FROM lines AS line WHERE NOT line.unnamed_gift)
           ) AS given
     WHERE NOT EXISTS (
             SELECT FROM public.donor_pledges AS pledge
              WHERE pledge.tenant_id = v_tenant_id
                AND pledge.missionary_id = v_worker_id
                AND pledge.donor_id = given.donor_id
                AND pledge.status IN ('active', 'paused')
           )
  ), named AS MATERIALIZED (
    SELECT donor.id,
           private.donor_named_to_worker(donor, v_worker_id)
           OR donor.id IN (SELECT gave.donor_id FROM gave) AS is_named
      FROM (
        SELECT DISTINCT line.donor_id
          FROM lines AS line
         WHERE NOT line.unnamed_gift
           AND (line.standing <> 'current' OR p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
      ) AS giver
      JOIN public.donors AS donor
        ON donor.tenant_id = v_tenant_id
       AND donor.id = giver.donor_id
  ), givers AS (
    SELECT line.standing,
           count(DISTINCT (line.unnamed_gift, line.giver_id)) AS giver_count,
           pg_catalog.bool_and(NOT line.unnamed_gift AND named.is_named IS TRUE) AS all_named
      FROM lines AS line
      LEFT JOIN named ON named.id = line.donor_id
     GROUP BY line.standing
  ), totals AS (
    SELECT line.standing,
           line.currency,
           pg_catalog.div(pg_catalog.sum(line.annual_cents) + 6, 12) AS cents
      FROM lines AS line
     GROUP BY line.standing, line.currency
  ), amounts AS (
    SELECT total.standing,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('currency', total.currency, 'cents', total.cents)
             ORDER BY total.currency COLLATE "C"
           ) AS monthly
      FROM totals AS total
     GROUP BY total.standing
  )
  SELECT pg_catalog.jsonb_object_agg(kind.standing, pg_catalog.jsonb_build_object(
           'giver_count', COALESCE(giver.giver_count, 0),
           'monthly', CASE
             WHEN giver.standing IS NULL THEN '[]'::jsonb
             WHEN kind.standing = 'current' OR giver.all_named THEN amount.monthly
           END
         )) || pg_catalog.jsonb_build_object('named_donor_ids', (
           SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT line.donor_id), '[]'::jsonb)
             FROM lines AS line
             JOIN named ON named.id = line.donor_id AND named.is_named
            WHERE line.standing = 'current'
              AND NOT line.unnamed_gift
              AND (p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
         ))
    INTO v_answer
    FROM pg_catalog.unnest(ARRAY['current', 'paused', 'uncollected']) AS kind (standing)
    LEFT JOIN givers AS giver ON giver.standing = kind.standing
    LEFT JOIN amounts AS amount ON amount.standing = kind.standing;

  RETURN v_answer;
END;
$function$;

ALTER FUNCTION public.missionary_supporter_monthly(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_monthly(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_monthly(uuid[]) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_monthly(uuid[]) IS
  'AL-2671: the calling missionary''s monthly support, with the ids of the monthly givers who are named to them.';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.missionary_supporter_recurring(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_limit integer;
  v_rows jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'active missionary assignment required' USING ERRCODE = '42501';
  END IF;

  v_worker := tenant_guard.own_ministry(v_ctx);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);

  WITH "gave" AS MATERIALIZED (
    SELECT given.donor_id
      FROM private.worker_named_givers(v_ctx.tenant_id, v_worker, p_donor_ids) AS given
  ), "lines" AS MATERIALIZED (
    SELECT g.tenant_id,
           g.id AS group_id,
           g.donor_id,
           g.is_anonymous,
           g.created_at,
           g.commitment_status,
           g.currency,
           own.id AS line_id,
           own.to_worker
      FROM private.worker_recurring_lines(v_ctx.tenant_id, v_worker) AS own
      JOIN public.recurring_groups AS g ON g.tenant_id = v_ctx.tenant_id AND g.id = own.group_id
     WHERE g.needs_proof IS FALSE
  ), "support" AS (
    SELECT l.group_id,
           l.created_at,
           l.commitment_status,
           l.currency,
           l.line_id,
           l.to_worker,
           CASE
             WHEN l.is_anonymous IS FALSE
              AND (l.donor_id IN (SELECT gave.donor_id FROM "gave" AS gave)
                   OR private.donor_named_to_worker_by_id(l.tenant_id, l.donor_id, v_worker))
             THEN l.donor_id
           END AS donor_id,
           charge.amount_cents,
           charge.stopped
      FROM "lines" AS l, LATERAL (
       SELECT COALESCE(b.active_cents, t.amount_cents) AS amount_cents,
              COALESCE(x.p_status IN ('unpaid', 'paused'), FALSE) AS stopped
         FROM public.recurring_line_terms AS t
         JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
         LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
         LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
        WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.line_id AND t.by_kind = 'intake'
        ORDER BY t.version_num DESC, c.created_at DESC, c.id DESC, x.leg_index
        LIMIT 1
     ) AS charge
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE CASE WHEN p_donor_ids IS NULL THEN s.to_worker OR s.donor_id IS NOT NULL
                ELSE s.donor_id = ANY (p_donor_ids) END
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           s.commitment_status <> 'stop_pending' AND (s.donor_id IS NULL OR NOT s.stopped) AS coming,
           e.final_date,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
                    OR (s.commitment_status = 'stop_pending' AND s.donor_id IS NOT NULL)
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
      FROM "shown" AS s
      JOIN public.recurring_cohorts AS c ON c.tenant_id = v_ctx.tenant_id AND c.group_id = s.group_id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     ORDER BY s.group_id, c.created_at DESC, c.id DESC, e.epoch_num DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', CASE WHEN sk.coming AND sk.facts #>> '{pause,state}' IS DISTINCT FROM 'resume_requested'
                             THEN sk.facts -> 'next_date' END,
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.coming AND sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'pause', CASE WHEN sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')
                         THEN pg_catalog.jsonb_build_object('resumes_on', sk.facts #> '{pause,resumes_on}',
                           'indefinite', sk.facts #>> '{pause,starts_on}' IS NOT NULL AND sk.facts #>> '{pause,resumes_on}' IS NULL) END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) || CASE WHEN s.donor_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
           'end_date', sk.final_date,
           'uncollected', (s.stopped OR sk.facts #>> '{pause,provider_paused}' = 'true') IS TRUE
             AND s.commitment_status IN ('active', 'past_due', 'stop_pending')
             AND (sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')) IS NOT TRUE)
         END ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer) TO authenticated;

COMMENT ON FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer) IS
  'AL-2671: the monthly gifts to the calling missionary, with the giver of each that may carry their name.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.missionary_supporter_recurring(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  RETURN tenant_guard.missionary_supporter_recurring(p_tenant, p_donor_ids, p_limit);
END;
$function$;

ALTER FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer) TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer) IS
  'AL-2671: runs the reader of the same name in tenant_guard.';

CREATE FUNCTION public.missionary_supporter_requests()
 RETURNS TABLE(id uuid, donor_id uuid, status text, access_level text, created_at timestamp with time zone, updated_at timestamp with time zone, donor_name text, donor_avatar_url text, donor_has_given boolean, donor_named_to_worker boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_scope RECORD;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_worker_id AS worker_id
    INTO v_scope
    FROM private.require_caller_missionary_worker() AS s;

  RETURN QUERY
  WITH giver AS MATERIALIZED (
    SELECT given.donor_id
      FROM private.worker_named_givers(v_scope.tenant_id, v_scope.worker_id, ARRAY(
             SELECT asked.donor_id
               FROM public.follower_requests AS asked
              WHERE asked.tenant_id = v_scope.tenant_id
                AND asked.ministry_assignment_id = v_scope.worker_id
           )) AS given
  ),
  requests AS MATERIALIZED (
    SELECT request.id AS request_id,
           request.donor_id AS requester_id,
           request.status AS request_status,
           request.access_level AS request_access_level,
           request.created_at AS request_created_at,
           request.updated_at AS request_updated_at,
           donor.name AS requester_name,
           donor.avatar_url AS requester_avatar_url,
           giver.donor_id IS NOT NULL AS requester_has_given,
           flags.named
      FROM public.follower_requests AS request
      JOIN public.donors AS donor
        ON donor.id = request.donor_id
       AND donor.tenant_id = request.tenant_id
      LEFT JOIN giver
        ON giver.donor_id = donor.id
      CROSS JOIN LATERAL (
        SELECT (
                 public.donor_is_restricted_party(donor) IS FALSE
                 AND (giver.donor_id IS NOT NULL OR COALESCE(
                   pg_catalog.jsonb_typeof(donor.giving_preferences) = 'object'
                   AND pg_catalog.jsonb_typeof(donor.giving_preferences -> 'defaultAnonymousToRecipient') = 'boolean'
                   AND (donor.giving_preferences ->> 'defaultAnonymousToRecipient') = 'false',
                   FALSE
                 ))
               ) AS named
      ) AS flags
     WHERE request.tenant_id = v_scope.tenant_id
       AND request.ministry_assignment_id = v_scope.worker_id
  )
  SELECT r.request_id,
         CASE WHEN r.named THEN r.requester_id ELSE NULL END,
         r.request_status,
         r.request_access_level,
         r.request_created_at,
         r.request_updated_at,
         CASE WHEN r.named THEN r.requester_name ELSE NULL END,
         CASE WHEN r.named THEN r.requester_avatar_url ELSE NULL END,
         r.requester_has_given,
         r.named
    FROM requests AS r
   ORDER BY r.request_created_at DESC, r.request_id;
END;
$function$;

ALTER FUNCTION public.missionary_supporter_requests() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_supporter_requests()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_supporter_requests() TO authenticated;

COMMENT ON FUNCTION public.missionary_supporter_requests() IS
  'AL-2671: the follower requests to the calling missionary, naming who gave to them by name or shows their name.';

CREATE OR REPLACE FUNCTION public.missionary_removed_update_readers(p_donor_ids uuid[])
RETURNS TABLE (donor_id uuid)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
ROWS 100
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_removed uuid[];
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Ask about at most 250 partners at a time.'
      USING ERRCODE = '22023';
  END IF;

  v_removed := ARRAY(
    SELECT follow.donor_id
      FROM public.follows AS follow
     WHERE follow.tenant_id = v_tenant_id
       AND follow.ministry_assignment_id = v_worker_id
       AND follow.status = 'removed'
       AND follow.donor_id = ANY (p_donor_ids)
       AND private.worker_may_know_removal(v_tenant_id, v_worker_id, follow.donor_id)
  );

  IF v_removed = '{}'::uuid[] THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT seen.donor_id
    FROM private.worker_seen_donors(v_tenant_id, v_worker_id, v_removed) AS seen;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_partner_update_access(
  p_tenant_id uuid,
  p_donor_id uuid,
  p_removed boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'partners.add');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'partners.add');
  v_worker := tenant_guard.own_ministry(v_ctx);

  IF p_removed IS NULL THEN
    RAISE EXCEPTION 'Say whether the partner is removed or let back in'
      USING ERRCODE = '22023';
  END IF;

  -- What is decided below about a removal still holds when it is written.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'update_reader:' || v_ctx.tenant_id::text || ':' || v_worker::text || ':' || p_donor_id::text, 0));

  IF NOT EXISTS (
    SELECT 1
      FROM private.worker_seen_donors(v_ctx.tenant_id, v_worker, ARRAY[p_donor_id])
  ) THEN
    RETURN NULL;
  END IF;

  -- To a missionary who may not know of a removal, the person is not removed, so
  -- letting them in is a repeat.
  IF p_removed OR private.worker_may_know_removal(v_ctx.tenant_id, v_worker, p_donor_id) THEN
    PERFORM tenant_guard.write_update_reader(v_ctx, v_worker, p_donor_id, p_removed, FALSE);
  END IF;

  RETURN TRUE;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
