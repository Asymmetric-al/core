-- AL-2671 / FR-37: every reader takes a login's address from the login itself.
--
-- public.handle_new_user copies auth.users.email into public.profiles.email
-- once, when a person signs up. A change of sign-in address updates
-- auth.users only, so the copy keeps the address from before the change, and
-- receipts, annual statements, directories and profile reads went on using
-- it. From this file on, no function reads the copy.
--
--   * private.login_current_email(uuid) (new): the address in the login's own
--     auth.users record, or NULL. Only the owner may execute it; the readers
--     below run as the owner. An address without an "@" is no address: it is
--     blank, or the digest the identity provider stores in place of the
--     address of a login it deletes softly.
--   * public.tenant_login_emails(uuid, uuid[]) (new, service_role only): the
--     same for the server's own reads, for logins that hold an account link or
--     a live membership in the organization named, and no others.
--   * public.tenant_member_directory (both), platform.tenant_operators,
--     private.eve_notification_recipient_eligible,
--     public.validate_eve_notification_recipient, private.receipt_has_mailbox,
--     public.staff_receipt_delivery_states(uuid[], boolean),
--     public.donor_annual_activity, public.donor_own_donations and
--     public.update_own_profile read it instead of public.profiles.email.
--     tenant_member_directory(uuid) lists a whole organization, so it joins
--     auth.users once with the same rule.
--
-- Nothing else in the ten functions changes: signatures, callers' checks,
-- owners, grants, security, volatility, search path and which address comes
-- first (receipts: the donor record's, then the login's; the annual statement:
-- the login's, then the donor record's) stay as the live catalog had them.
--
-- public.profiles.email stays, and handle_new_user still writes it: the
-- release that runs while this file is applied reads it. No row is written.
--
-- Locks: none on a table. A build from before this file calls the same ten
-- functions and gets the login's address; it never calls the two new ones.
--
-- Recovery. This file cannot run twice: a run lost between its COMMIT and its
-- ledger row stops on the next run at its first CREATE FUNCTION (42723) and
-- changes nothing. This file has committed when this read-only check is true:
-- SELECT to_regprocedure('private.login_current_email(uuid)') IS NOT NULL.
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270318010000, in place of the section's own.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.login_current_email(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT u.email::text
    FROM auth.users AS u
   WHERE u.id = p_user_id
     AND pg_catalog.strpos(u.email, '@') > 0
$function$;

ALTER FUNCTION private.login_current_email(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.login_current_email(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.tenant_login_emails(p_tenant_id uuid, p_user_ids uuid[])
RETURNS TABLE (user_id uuid, email text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT asked.id, login.email
    FROM pg_catalog.unnest(p_user_ids) AS asked(id)
   CROSS JOIN LATERAL (SELECT private.login_current_email(asked.id) AS email) AS login
   WHERE login.email IS NOT NULL
     AND (EXISTS (
            SELECT 1 FROM public.account_links AS a
             WHERE a.tenant_id = p_tenant_id AND a.user_id = asked.id)
          OR EXISTS (
            SELECT 1 FROM authz.memberships AS m
             WHERE m.tenant_id = p_tenant_id AND m.user_id = asked.id
               AND m.is_active AND m.revoked_at IS NULL))
$function$;

ALTER FUNCTION public.tenant_login_emails(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.tenant_login_emails(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.tenant_login_emails(uuid, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.tenant_member_directory(p_tenant_id uuid)
 RETURNS TABLE(membership_id uuid, user_id uuid, profile_id uuid, display_name text, email text, role text, staff_role text, is_tenant_admin boolean, updated_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF authz.caller_assignment(p_tenant_id, 'staff') IS NULL THEN
    RAISE EXCEPTION 'Forbidden: the member directory requires a live staff membership in this tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT
      m.id,
      m.user_id,
      p.id,
      COALESCE(
        NULLIF(pg_catalog.btrim(p.display_name), ''),
        NULLIF(pg_catalog.btrim(p.full_name), ''),
        NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
      ),
      u.email::text,
      m.role::TEXT,
      m.staff_role::TEXT,
      m.is_tenant_admin,
      m.updated_at
    FROM authz.memberships AS m
    LEFT JOIN public.profiles AS p ON p.user_id = m.user_id
    LEFT JOIN auth.users AS u ON u.id = m.user_id AND pg_catalog.strpos(u.email, '@') > 0
    WHERE m.tenant_id = p_tenant_id
      AND m.is_active
      AND m.revoked_at IS NULL
    ORDER BY 4 NULLS LAST, m.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.tenant_member_directory(p_tenant_id uuid, p_profile_ids uuid[])
 RETURNS TABLE(profile_id uuid, display_name text, email text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.caller_assignment(p_tenant_id, 'staff') IS NULL THEN
    RAISE EXCEPTION 'The member directory requires an active staff assignment in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;
  IF COALESCE(pg_catalog.cardinality(p_profile_ids), 0) > 150 THEN
    RAISE EXCEPTION 'The member directory accepts at most 150 profile IDs.' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT p.id,
           COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.full_name), ''),
                    NULLIF(btrim(concat_ws(' ', p.first_name, p.last_name)), '')),
           private.login_current_email(p.user_id)
      FROM public.profiles p
     WHERE p.id = ANY (p_profile_ids)
       AND EXISTS (
         SELECT 1 FROM authz.memberships m
          WHERE m.user_id = p.user_id AND m.tenant_id = p_tenant_id
            AND m.is_active AND m.revoked_at IS NULL
       );
END;
$function$;

CREATE OR REPLACE FUNCTION platform.tenant_operators(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_operator uuid := platform.require_operator();
  v_request_tenant_id uuid;
  v_named uuid;
  v_named_readable boolean := true;
BEGIN
  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;

  BEGIN
    v_named := authz.request_assignment_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_named_readable := false;
  END;

  IF p_tenant_id IS NULL
     OR v_request_tenant_id IS NULL
     OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'platform: the organization asked for must be the request''s own organization'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_named_readable OR NOT EXISTS (
    SELECT 1
      FROM authz.memberships AS m
      JOIN public.tenants AS t ON t.id = m.tenant_id AND t.status = 'active'
     WHERE m.user_id = v_operator
       AND m.tenant_id = p_tenant_id
       AND m.role = 'staff'::authz.membership_role
       AND m.is_active
       AND m.revoked_at IS NULL
       AND (v_named IS NULL OR m.id = v_named)
  ) THEN
    RAISE EXCEPTION 'platform: the request has no live staff assignment of the caller in this organization'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE(
    (SELECT pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'id', o.id,
                'display_name', o.display_name,
                'email', o.email)
              ORDER BY o.display_name NULLS LAST, o.email NULLS LAST, o.id)
       FROM (
         SELECT p.id,
                COALESCE(
                  NULLIF(pg_catalog.btrim(p.display_name), ''),
                  NULLIF(pg_catalog.btrim(p.full_name), ''),
                  NULLIF(pg_catalog.btrim(pg_catalog.concat_ws(' ', p.first_name, p.last_name)), '')
                ) AS display_name,
                private.login_current_email(p.user_id) AS email
           FROM public.profiles AS p
          WHERE private.is_platform_operator(p.user_id)
            AND EXISTS (
              SELECT 1
                FROM authz.memberships AS m
               WHERE m.user_id = p.user_id
                 AND m.tenant_id = p_tenant_id
                 AND m.is_active
                 AND m.revoked_at IS NULL)
       ) AS o),
    '[]'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION private.eve_notification_recipient_eligible(p_tenant_id uuid, p_profile_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = p_profile_id
       AND private.login_current_email(p.user_id) IS NOT NULL
       AND m.tenant_id = p_tenant_id
       AND m.role = 'staff'::authz.membership_role
       AND m.is_tenant_admin
       AND m.is_active
       AND m.revoked_at IS NULL
  );
$function$;

CREATE OR REPLACE FUNCTION public.validate_eve_notification_recipient()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.profile_id = OLD.profile_id
     AND NOT (NEW.enabled AND NOT OLD.enabled)
     AND NOT (OLD.opted_out AND NOT NEW.opted_out) THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.profiles AS p
      JOIN authz.memberships AS m ON m.user_id = p.user_id
     WHERE p.id = NEW.profile_id
       AND private.login_current_email(p.user_id) IS NOT NULL
       AND m.tenant_id = NEW.tenant_id
       AND m.role = 'staff'::authz.membership_role
       AND m.is_tenant_admin
       AND m.is_active
       AND m.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'eve_notification_platform_owner_required';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.receipt_has_mailbox(p_tenant uuid, p_donor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.donors d
      LEFT JOIN LATERAL (
        SELECT (pg_catalog.array_agg(a.user_id))[1] AS profile_id
          FROM public.account_links a
         WHERE (a.tenant_id,a.party_id) = (d.tenant_id,d.party_id)
        HAVING pg_catalog.count(*) = 1
      ) link ON true
     CROSS JOIN LATERAL (VALUES (d.email), (private.login_current_email(link.profile_id))) AS address(value)
     WHERE (d.tenant_id,d.id) = (p_tenant,p_donor)
       AND address.value = pg_catalog.normalize(address.value,'NFKC')
       AND address.value COLLATE "C" ~ '^[^@[:space:][:cntrl:]<>()\[\]\\,;:"。]+@[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$'
       AND address.value !~ U&'[\0080-\009F\00AD\200B-\200F\2028-\202E\2060-\206F\FEFF]'
  )
$function$;

CREATE OR REPLACE FUNCTION public.staff_receipt_delivery_states(p_contribution_ids uuid[], p_include_attempts boolean)
 RETURNS TABLE(contribution_id uuid, state text, receipt_status text, facts_version integer, receipt_number bigint, reason text, attempted_at timestamp with time zone, next_attempt_at timestamp with time zone, attempt_id uuid, can_retry_suppressed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  tenant uuid := authz.current_tenant_id();
  manages boolean := authz.assignment_holds('contributions.manage_receipts');
BEGIN
  RETURN QUERY
    SELECT r.*, reviewed.id,
      CASE WHEN reviewed.id IS NOT NULL AND r.state = 'withheld' AND r.reason = 'contact_blocked'
        AND r.receipt_status = 'not_sent' THEN EXISTS (
        SELECT 1 FROM public.email_send_logs l
          JOIN public.donors d ON (d.tenant_id,d.id) = (l.tenant_id,l.recipient_id)
          CROSS JOIN LATERAL (
            SELECT public.mail_suppression_key(address.value) AS key
              FROM (VALUES (1,d.email), (2,(
                SELECT pg_catalog.max(private.login_current_email(a.user_id))
                  FROM public.account_links a
                 WHERE (a.tenant_id,a.party_id) = (d.tenant_id,d.party_id)
                HAVING pg_catalog.count(*) = 1
              ))) address(priority,value)
             WHERE address.value = private.mail_bare_address(address.value)
               AND address.value = pg_catalog.normalize(address.value,'NFKC')
             ORDER BY address.priority LIMIT 1
          ) mailbox
         WHERE (l.tenant_id,l.id,l.staged_gift_id,l.recipient_id) = (tenant,reviewed.id,s.id,s.donor_id)
           AND l.status = 'suppressed' AND s.status = 'posted' AND d.do_not_contact IS NOT TRUE
           AND mailbox.key IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM public.email_suppressions e
              WHERE (e.tenant_id,e.email) = (tenant,mailbox.key)
             HAVING pg_catalog.count(*) > 50 OR pg_catalog.bool_or(e.suppression_type IN ('bounce','spam','manual'))
           )
           AND EXISTS (
             SELECT 1 FROM private.current_receipt_source(tenant,g.id) src
              WHERE src.decision = 'current' AND src.facts_id = f.id
           )
      ) END
      FROM public.staff_receipt_delivery_states(p_contribution_ids) r
      LEFT JOIN public.staged_gifts s ON (s.tenant_id,s.donation_id) = (tenant,r.contribution_id)
      LEFT JOIN public.posted_gifts g ON (g.tenant_id,g.staged_gift_id) = (tenant,s.id)
      LEFT JOIN public.gift_receipt_facts f ON (f.tenant_id,f.posted_gift_id,f.facts_version) = (tenant,g.id,r.facts_version)
      CROSS JOIN LATERAL (
        SELECT CASE WHEN p_include_attempts AND manages AND r.facts_version IS NOT NULL AND r.state <> 'not_due'
          THEN CASE WHEN r.reason = 'previous_receipt_unresolved'
            THEN private.unresolved_prior_receipt(tenant,s.id,f.id)
            ELSE private.receipt_copy_parent(tenant,s.id) END END AS id
        OFFSET 0
      ) reviewed;
END $function$;

CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
 RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH ws(chars) AS (
    VALUES (E' \t\n\r\f\u000b\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
  ), matches AS MATERIALIZED (
    SELECT d.id, d.tenant_id,
           coalesce(
             nullif(pg_catalog.btrim(d.name, ws.chars),''),
             nullif(pg_catalog.btrim(p.display_name, ws.chars),''),
             nullif(pg_catalog.btrim(p.full_name, ws.chars),''),
             nullif(pg_catalog.btrim(pg_catalog.concat_ws(' ',nullif(pg_catalog.btrim(p.first_name, ws.chars),''),nullif(pg_catalog.btrim(p.last_name, ws.chars),'')), ws.chars),''),
             nullif(pg_catalog.btrim(login.email, ws.chars),''),
             'Donor'
           ) AS name,
           coalesce(nullif(pg_catalog.btrim(login.email, ws.chars),''), nullif(pg_catalog.btrim(d.email, ws.chars),'')) AS email
      FROM ws
      CROSS JOIN public.account_links a
      JOIN public.profiles p ON p.user_id=a.user_id
      JOIN public.donors d ON (d.tenant_id,d.party_id)=(a.tenant_id,a.party_id)
      CROSS JOIN LATERAL (SELECT private.login_current_email(a.user_id) AS email) login
     WHERE a.user_id=(SELECT auth.uid())
       AND a.tenant_id=(SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('donor'))
       AND p_year BETWEEN 2000 AND extract(year FROM CURRENT_DATE)::integer+1
  ), owner AS (
    SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
  ), legacy_rows AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM owner o JOIN public.donations d ON (d.tenant_id,d.donor_id)=(o.tenant_id,o.id)
     WHERE d.intake_format='legacy_header'
       AND lower(d.status) IN ('completed','succeeded','success','refunded')
       AND d.gift_date >= pg_catalog.make_date(p_year,1,1) AND d.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), posted_donations AS MATERIALIZED (
    -- One row: the keys are those gifts a posted gift records. Read once, in
    -- place of a search of the posted gifts for each gift.
    SELECT coalesce(jsonb_object_agg(g.donation_id::text, true),'{}') AS map
      FROM public.posted_gifts g
     WHERE g.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND g.donation_id=ANY(ARRAY(SELECT d.id FROM legacy_rows d))
  ), legacy AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM legacy_rows d
     WHERE NOT ((SELECT m.map FROM posted_donations m) ? d.id::text)
  ), posted_rows AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM owner o JOIN public.posted_gifts g ON (g.tenant_id,g.donor_id)=(o.tenant_id,o.id)
     WHERE g.gift_date >= pg_catalog.make_date(p_year,1,1) AND g.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), voided AS MATERIALIZED (
    -- One row: the keys are those posted gifts an imported_void successor
    -- voids.
    SELECT coalesce(jsonb_object_agg(s.posted_gift_id::text, true),'{}') AS map
      FROM public.posted_gift_successors s
     WHERE s.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND s.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted_rows g))
       AND s.action='imported_void'
  ), posted AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM posted_rows g
     WHERE NOT ((SELECT v.map FROM voided v) ? g.id::text)
  ), adjustments AS MATERIALIZED (
    -- One row: a map from posted gift id to its net correction delta and
    -- reversed amount (refunds and disputes, net of reinstatements), taken in
    -- one read of the entries.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, jsonb_build_object(
             'correction', x.correction,
             'reversed', x.reversed)),'{}') AS map
      FROM (
        SELECT e.posted_gift_id,
               coalesce(sum(e.amount_delta_cents) FILTER (
                 WHERE e.entry_kind = 'correction_delta'), 0)::bigint AS correction,
               coalesce(-sum(e.amount_delta_cents) FILTER (
                 WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement',
                                        'dispute_reversal','dispute_reinstatement')), 0)::bigint AS reversed
          FROM public.posted_gift_entries e
         WHERE e.tenant_id=(SELECT o.tenant_id FROM owner o)
           AND e.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
         GROUP BY e.posted_gift_id
      ) x
  ), lines AS MATERIALIZED (
    -- The line-target view without its worker column, so the view joins no
    -- fund to each line.
    SELECT l.tenant_id, l.posted_gift_id, l.id, l.line_number, l.fund_id, l.designation
      FROM private.posted_gift_line_targets l
     WHERE l.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND l.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND NOT l.is_fee_cover
  ), line_workers AS MATERIALIZED (
    -- One row: a map from line id to the worker a line names itself. A line
    -- names a worker or a fund, never both (the table's target check).
    SELECT coalesce(jsonb_object_agg(r.id::text, r.missionary_id),'{}') AS map
      FROM public.posted_gift_lines r
     WHERE r.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND r.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND r.missionary_id IS NOT NULL
  ), fund_rows AS MATERIALIZED (
    SELECT f.id, f.missionary_id, f.name
      FROM public.funds f
     WHERE f.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND f.id=ANY(ARRAY(SELECT x.fund_id FROM legacy x WHERE x.fund_id IS NOT NULL
                          UNION SELECT x.fund_id FROM lines x WHERE x.fund_id IS NOT NULL))
  ), worker_rows AS MATERIALIZED (
    -- Legacy gifts and posted lines name a worker directly only without a
    -- fund. A fund's own worker still enters through fund_rows.
    SELECT m
      FROM public.missionaries m
     WHERE m.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND m.id=ANY(ARRAY(SELECT x.missionary_id FROM legacy x WHERE x.fund_id IS NULL AND x.missionary_id IS NOT NULL
                          UNION SELECT ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid FROM lines x WHERE x.fund_id IS NULL
                          UNION SELECT x.missionary_id FROM fund_rows x WHERE x.missionary_id IS NOT NULL))
  ), publishable AS MATERIALIZED (
    -- One row: a map from party id to whether it may be published.
    SELECT coalesce(jsonb_object_agg(pt.id::text, NOT pt.do_not_publish),'{}') AS map
      FROM public.parties pt
     WHERE pt.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND pt.id=ANY(ARRAY(SELECT (w.m).party_id FROM worker_rows w))
  ), worker_names AS MATERIALIZED (
    -- One row: a map from worker id to public name ('' when it has none) for
    -- each publishable worker the statement names. A worker marked
    -- do-not-publish is absent from the map and its name never runs.
    SELECT coalesce(jsonb_object_agg((w.m).id::text, coalesce(public.worker_public_name(w.m),'')),'{}') AS map
      FROM worker_rows w
     WHERE ((SELECT p.map FROM publishable p) -> (w.m).party_id::text)='true'::jsonb
  ), fund_names AS MATERIALIZED (
    -- One row: a map from fund id to the name a gift to that fund shows and
    -- the fund's worker.
    SELECT coalesce(jsonb_object_agg(f.id::text, jsonb_build_object(
             'name', CASE WHEN f.missionary_id IS NULL THEN f.name
                          ELSE coalesce(nullif((SELECT w.map FROM worker_names w) ->> f.missionary_id::text,''),'Project') END,
             'worker', f.missionary_id)),'{}') AS map
      FROM fund_rows f
  ), line_designations AS MATERIALIZED (
    -- One row: a map from posted gift id to its lines' designations. A line's
    -- worker is the one it names when it has no fund, else its (corrected)
    -- fund's: private.line_worker_id's rule.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, x.designation),'{}') AS map
      FROM (
        SELECT l.posted_gift_id,
               string_agg(
                 CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif((SELECT f.map FROM fund_names f) -> l.fund_id::text ->> 'name',''),'Designated fund')
                      WHEN (SELECT w.map FROM worker_names w) ->> l.missionary_id::text IS NOT NULL THEN coalesce(
                        CASE WHEN l.designation IS NOT NULL THEN
                          nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
                        nullif((SELECT w.map FROM worker_names w) ->> l.missionary_id::text,''),'Project')
                      ELSE 'Project' END, ', ' ORDER BY l.line_number) AS designation
          FROM (SELECT x.tenant_id, x.posted_gift_id, x.line_number, x.fund_id, x.designation,
                       CASE WHEN x.fund_id IS NULL THEN ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid
                            ELSE ((SELECT f.map FROM fund_names f) -> x.fund_id::text ->> 'worker')::uuid END AS missionary_id
                  FROM lines x) l
         GROUP BY l.tenant_id, l.posted_gift_id
      ) x
  ), posted_adjusted AS (
    SELECT g.id, g.donation_id, g.gift_date, g.currency, g.recorded_outside_asym, g.posting_kind,
           greatest(0::bigint, g.amount + coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'correction')::bigint, 0::bigint)) AS gross,
           coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'reversed')::bigint, 0::bigint) AS reversed
      FROM posted g
  ), activity AS (
    SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
           d.amount::bigint AS gross,
           CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
           CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif((SELECT f.map FROM fund_names f) -> d.fund_id::text ->> 'name',''),'Designated fund')
                WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif((SELECT w.map FROM worker_names w) ->> d.missionary_id::text,''),'Project')
                ELSE 'General fund' END AS designation,
           'legacy'::text AS source
      FROM legacy d
    UNION ALL
    SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency),
           g.gross,
           least(g.gross, greatest(0::bigint, g.reversed)),
           coalesce((SELECT n.map FROM line_designations n) ->> g.id::text,'General fund'),
           CASE WHEN g.recorded_outside_asym THEN 'previous_system'
                WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END
      FROM posted_adjusted g
  ), numbered AS (
    SELECT (row_number() OVER (ORDER BY a.date,a.id)-1)/500+1 AS page,
           count(*) OVER () AS total, a.date, a.id, to_jsonb(a) AS gift
      FROM activity a
  ), pages AS (
    SELECT page, max(total) AS total, jsonb_agg(gift ORDER BY date,id) AS items
      FROM numbered GROUP BY page
  )
  SELECT coalesce(p.page,1), coalesce(p.total,0), o.name, o.email, coalesce(p.items,'[]'::jsonb)
    FROM owner o LEFT JOIN pages p ON true ORDER BY p.page;
$function$;

CREATE OR REPLACE FUNCTION public.donor_own_donations(p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_scope RECORD;
  v_profile JSONB;
  v_rows JSONB;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', pr.id,
           'email', private.login_current_email(v_scope.user_id),
           'first_name', pr.first_name,
           'last_name', pr.last_name,
           'full_name', pr.full_name,
           'display_name', pr.display_name,
           'avatar_url', pr.avatar_url
         )
    INTO v_profile
    FROM public.profiles AS pr
   WHERE pr.user_id = v_scope.user_id
      OR pr.id = v_scope.user_id
   ORDER BY (pr.user_id IS NOT DISTINCT FROM v_scope.user_id) DESC
   LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(row_obj ORDER BY created_at DESC, id),
    '[]'::JSONB
  )
    INTO v_rows
    FROM (
      SELECT d.id,
             d.created_at,
             pg_catalog.jsonb_build_object(
               'id', d.id,
               'tenant_id', d.tenant_id,
               'donor_id', d.donor_id,
               'missionary_id', d.missionary_id,
               'fund_id', d.fund_id,
               'amount', d.amount,
               'refund_amount', d.refund_amount,
               'currency', d.currency,
               'status', d.status,
               'donation_type', d.donation_type,
               'payment_method', d.payment_method,
               'is_recurring', d.is_recurring,
               'recurring_interval', d.recurring_interval,
               'gift_date', d.gift_date,
               'processed_at', d.processed_at,
               'completed_at', d.completed_at,
               'failed_at', d.failed_at,
               'refunded_at', d.refunded_at,
               'is_anonymous', d.is_anonymous,
               'intake_format', d.intake_format,
               'created_at', d.created_at,
               'updated_at', d.updated_at,
               'donor', pg_catalog.jsonb_build_object(
                 'id', v_scope.donor_id,
                 'profile', v_profile
               ),
               'missionary', CASE
                 WHEN m.id IS NOT NULL AND public.worker_is_publishable(m) THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', m.tenant_id,
                   'worker_public_profile', public.worker_public_profile(m),
                   'mission_field', m.mission_field,
                   'funding_goal', m.funding_goal,
                   'current_funding', m.current_funding,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', CASE
                     WHEN ml.user_id IS NOT NULL THEN pg_catalog.jsonb_build_object('id', ml.user_id)
                     ELSE NULL
                   END
                 )
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', NULL,
                   'worker_public_profile', NULL,
                   'mission_field', NULL,
                   'funding_goal', NULL,
                   'current_funding', NULL,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', NULL
                 )
                 ELSE NULL
               END
             ) AS row_obj
        FROM public.donations AS d
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = d.tenant_id
         AND m.id = d.missionary_id
        LEFT JOIN LATERAL (
          SELECT al.user_id
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id
           ORDER BY al.created_at, al.user_id
           LIMIT 1
        ) AS ml ON m.id IS NOT NULL
       WHERE d.tenant_id = v_scope.tenant_id
         AND d.donor_id = v_scope.donor_id
         AND NOT (
           d.intake_format = 'line_based'
           AND EXISTS (
             SELECT 1
               FROM public.staged_gift_holds AS h
              WHERE h.tenant_id = d.tenant_id
                AND h.donation_id = d.id
                AND h.resolved_at IS NULL
                AND h.reason IN ('name_mismatch', 'possible_duplicate')
           )
         )
       ORDER BY d.created_at DESC, d.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
       OFFSET GREATEST(0, COALESCE(p_offset, 0))
    ) AS sub;

  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_own_profile(p_tenant_id uuid, p_profile_patch jsonb DEFAULT '{}'::jsonb, p_missionary_patch jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_assignment_id UUID;
  v_req_tenant_id UUID;
  v_role authz.membership_role;
  v_tenant_status TEXT;
  v_profile_patch JSONB := COALESCE(p_profile_patch, '{}'::JSONB);
  v_missionary_patch JSONB := COALESCE(p_missionary_patch, '{}'::JSONB);
  v_avatar_url TEXT;
  v_worker_ids UUID[];
  v_worker_id UUID;
  v_missionary public.missionaries;
  v_profile public.profiles;
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_user_id IS NULL OR p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'update_own_profile: authentication and tenant are required'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_profile_patch) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(v_missionary_patch) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Profile patches must be JSON objects'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_req_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL OR v_req_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  SELECT t.status
    INTO v_tenant_status
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id
     FOR SHARE;
  IF v_tenant_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'update_own_profile: tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.id = v_assignment_id
      AND m.tenant_id = p_tenant_id
      AND m.user_id = v_user_id
      AND m.is_active
      AND m.revoked_at IS NULL
      FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'update_own_profile: active assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_object_keys(v_profile_patch) AS k
     WHERE k NOT IN ('first_name', 'last_name', 'full_name', 'display_name', 'phone', 'avatar_url')
  ) THEN
    RAISE EXCEPTION 'Unsupported profile field'
      USING ERRCODE = '22023';
  END IF;

  IF v_profile_patch ? 'display_name' AND v_role = 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'Missionary public display name must be submitted for review'
      USING ERRCODE = '42501';
  END IF;

  IF v_profile_patch ? 'avatar_url' THEN
    IF v_role = 'donor'::authz.membership_role THEN
      RAISE EXCEPTION 'Donor avatars must use set_donor_avatar'
        USING ERRCODE = '42501';
    END IF;
    IF v_role = 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile photos must be submitted for review'
        USING ERRCODE = '42501';
    END IF;
    IF pg_catalog.jsonb_typeof(v_profile_patch -> 'avatar_url') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
        USING ERRCODE = '22023';
    END IF;
    v_avatar_url := v_profile_patch ->> 'avatar_url';
    IF v_avatar_url IS NOT NULL THEN
      IF v_avatar_url ~ '[?#\\]'
         OR v_avatar_url ~* '%2e|%2f|%5c'
         OR v_avatar_url ~ '/\.{1,2}(/|$)'
         OR v_avatar_url !~ (
           '^https?://[^/?#@\\]+/storage/v1/object/public/profiles/avatars/'
           || p_tenant_id::TEXT || '/' || v_user_id::TEXT || '/[^/]+(/[^/]+)*$'
         ) THEN
        RAISE EXCEPTION 'Image URL must be an uploaded avatar in your own profile folder'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  IF v_missionary_patch <> '{}'::JSONB THEN
    IF v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
      RAISE EXCEPTION 'Missionary profile fields require missionary access'
        USING ERRCODE = '42501';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_object_keys(v_missionary_patch) AS k
       WHERE k NOT IN ('phone', 'location', 'mission_field', 'social_links')
    ) THEN
      RAISE EXCEPTION 'Missionary public profile fields must be submitted for review'
        USING ERRCODE = '42501';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('ministry_assignment_key'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user_id::TEXT)
    );

    SELECT COALESCE(pg_catalog.array_agg(worker.id ORDER BY worker.id), '{}'::UUID[])
      INTO v_worker_ids
      FROM public.missionaries AS worker
      JOIN public.account_links AS link
        ON link.tenant_id = worker.tenant_id
       AND link.party_id = worker.party_id
     WHERE worker.tenant_id = p_tenant_id
       AND link.user_id = v_user_id;

    IF pg_catalog.cardinality(v_worker_ids) <> 1 THEN
      RAISE EXCEPTION 'Your sign-in isn''t connected to a worker record in this organization yet.'
        USING ERRCODE = '42501', HINT = 'worker_record_not_set_up';
    END IF;
    v_worker_id := v_worker_ids[1];

    UPDATE public.missionaries AS missionary
       SET phone = CASE WHEN v_missionary_patch ? 'phone' THEN v_missionary_patch->>'phone' ELSE missionary.phone END,
           mission_field = CASE WHEN v_missionary_patch ? 'mission_field' THEN v_missionary_patch->>'mission_field' ELSE missionary.mission_field END,
           location = CASE WHEN v_missionary_patch ? 'location' THEN v_missionary_patch->>'location' ELSE missionary.location END,
           social_links = CASE
             WHEN v_missionary_patch ? 'social_links' THEN
               CASE WHEN pg_catalog.jsonb_typeof(v_missionary_patch->'social_links') = 'null' THEN NULL ELSE v_missionary_patch->'social_links' END
             ELSE missionary.social_links
           END,
           updated_at = v_now
     WHERE missionary.tenant_id = p_tenant_id
       AND missionary.id = v_worker_id
       AND EXISTS (
         SELECT 1
           FROM public.account_links AS link
          WHERE link.tenant_id = missionary.tenant_id
            AND link.party_id = missionary.party_id
            AND link.user_id = v_user_id
       )
    RETURNING missionary.* INTO v_missionary;

    IF v_missionary.id IS NULL THEN
      RAISE EXCEPTION 'The worker record changed during the write; nothing was written.'
        USING ERRCODE = '40001', HINT = 'worker_record_changed';
    END IF;
  END IF;

  SELECT p.*
    INTO v_profile
    FROM public.profiles AS p
   WHERE p.user_id = v_user_id OR p.id = v_user_id
   ORDER BY (p.user_id IS NOT DISTINCT FROM v_user_id) DESC
   LIMIT 1
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_profile_patch <> '{}'::JSONB THEN
    UPDATE public.profiles AS p
       SET first_name = CASE WHEN v_profile_patch ? 'first_name' THEN v_profile_patch->>'first_name' ELSE p.first_name END,
           last_name = CASE WHEN v_profile_patch ? 'last_name' THEN v_profile_patch->>'last_name' ELSE p.last_name END,
           full_name = CASE WHEN v_profile_patch ? 'full_name' THEN v_profile_patch->>'full_name' ELSE p.full_name END,
           display_name = CASE WHEN v_profile_patch ? 'display_name' THEN v_profile_patch->>'display_name' ELSE p.display_name END,
           phone = CASE WHEN v_profile_patch ? 'phone' THEN v_profile_patch->>'phone' ELSE p.phone END,
           avatar_url = CASE WHEN v_profile_patch ? 'avatar_url' THEN v_profile_patch->>'avatar_url' ELSE p.avatar_url END,
           updated_at = v_now
     WHERE p.id = v_profile.id
    RETURNING p.* INTO v_profile;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'profile', pg_catalog.jsonb_build_object(
      'id', v_profile.id,
      'email', private.login_current_email(v_user_id),
      'first_name', v_profile.first_name,
      'last_name', v_profile.last_name,
      'full_name', v_profile.full_name,
      'display_name', v_profile.display_name,
      'phone', v_profile.phone,
      'avatar_url', v_profile.avatar_url
    ),
    'missionary', CASE
      WHEN v_missionary.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'id', v_missionary.id,
        'phone', v_missionary.phone,
        'location', v_missionary.location,
        'tagline', v_missionary.tagline,
        'bio', v_missionary.bio,
        'cover_url', v_missionary.cover_url,
        'social_links', v_missionary.social_links
      )
      ELSE NULL
    END
  );
END;
$function$;

COMMIT;
