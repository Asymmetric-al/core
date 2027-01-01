-- AL-1806. The saved Support routes no longer move an address by surprise, and no waiting email is left behind.
-- A saved route says which Support inbox gets the mail for an address or a domain. Until now a save for an
-- address that already had a route quietly moved that route to another inbox and named a new author. It let at
-- most 50 other waiting emails go and did not say that more were left. It closed the review of an email that
-- the route does not settle. When an email came back into review, the same route closed it and sent nothing.
--
-- Adds:
-- 1. private.support_address_reserved(uuid, text): whether a guided Support address setup holds an address.
--    There is no such setup yet, so the answer is no. 20270357366828 replaces the body.
-- 2. private.support_route_matches(uuid, text[]): what the inbox addresses and saved routes do with mail to
--    these recipients. It follows resolveInboundRouteDecision, with one difference: a domain default never
--    decides for mail that names a reserved address.
--    private.support_route_settles(support_inbound_routes, text[]): whether that is the inbox of this route.
--    private.support_route_holders(uuid, text, text): who already gets the mail of an address or a domain.
-- 3. private.lock_support_settings(uuid, boolean): the lock of 20270357366795. A change of routes takes it
--    alone. Whoever acts on the routes shares it.
-- 4. private.check_support_route_change(uuid, uuid, text, boolean): refuses an edit that gives one address two
--    inboxes.
-- 5. tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid): the one way in which a
--    route lets waiting mail go. It locks the route, takes a limited number of reviews, oldest first, closes
--    them and queues each email once. The new request owns the email, so a run before it ends, and an email of a
--    suspended organization comes back later. A body that could not be fetched is fetched again. The history
--    keeps the inbox of each request.
--    tenant_guard.continue_by_saved_route(uuid, uuid): the same for one email, by the route that settles it.
-- 6. tenant_guard.save_route_for_mail(tenant_guard.command_context, uuid, text, text, text, boolean): what a
--    save does now. It adds a route or uses the one that is there. It never changes a route. New answers, which
--    all change nothing: conflict (another inbox gets this mail), reserved, and not_waiting (nothing has to be
--    chosen for the email: it is on its way or delivered). An email waits while its review is open, and also
--    when its last run gave up. A correction after an administrator changed the destination supersedes a
--    worker that may have seen the old inbox. Mail that the route does not settle stays in review. The same save again
--    gives the same answer, also when the run that it started gave up: a retry is another command. An inbox
--    without an email address, which 20270357366796 allows, is refused like an unknown one (22023).
-- 7. support_resume_route_reviews, for the worker: one page of the job that a save queues when more than 50
--    other emails wait. The job runs on the chunks of AL-2547, with the subject support_route_resume. One job
--    lets an email go once, also when the worker sends that email back to review. It waits while the
--    organization is suspended.
-- 8. A trigger on public.support_inbound_routes. No writer can turn on a route for a reserved address.
--
-- Changes. Other migrations change the first three commands too. So each of them only gets one change at one
-- place, and what the others wrote stays, whichever file runs first. A command that has not exactly one such
-- place stops this file.
-- 1. tenant_guard.support_save_inbound_route_and_resume hands over to tenant_guard.save_route_for_mail as soon
--    as it has checked the caller. The old text after that line moves routes. It stays only for the files that
--    change it and does not run any more.
-- 2. tenant_guard.support_update_inbound_route asks private.check_support_route_change first (23505).
-- 3. tenant_guard.inbound_email_ensure_routing_review looks at the routes once more. When a route was saved
--    while the email was being judged, the email continues by it, and the answer is that no review is open.
-- 4. The dispatch policy and tenant_guard.inbound_route_resume_key stay in charge of retries. The
--    first dispatch has the base key, a new review names that review, and a correction names its save.
--
-- Locks, until COMMIT: SHARE ROW
-- EXCLUSIVE on public.support_inbound_routes for the trigger. Nothing is scanned or rewritten. Each wait is at
-- most five seconds.
--
-- The running release keeps working: the signatures, grants and existing answers of what it calls stay. Where it
-- moved a route before, it now answers 500 and nothing changes. It does not know the new job. The recovery scan
-- offers that job again every 30 minutes, up to ten times. Until the new release runs it, the emails stay in
-- review.
--
-- Recovery. This file runs in one transaction. A second run fails at its first CREATE FUNCTION (42723) and
-- changes nothing. The check is true only once this file has committed. Then follow docs/ops/release-job.md,
-- "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.support_address_reserved(uuid, text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366820.
--
-- Grants: docs/security/function-execute-grants/al-1806-legacy-route-safety.md.
-- Down: rollback_20270357366820_al1806_legacy_route_safety.sql, only after the rollback of 20270357366828.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.support_address_reserved(p_tenant_id uuid, p_address text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT false;
$$;

COMMENT ON FUNCTION private.support_address_reserved(uuid, text) IS
  'Whether a guided Support address setup holds this address for the organization (AL-1806). No setup exists before 20270357366828, so the answer is no. The old saved routes refuse an address that is held. The answer ignores letter case, because it only ever refuses: it never says who owns an address or where mail goes. EXECUTE for tenant_guard only.';
ALTER FUNCTION private.support_address_reserved(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.support_address_reserved(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.support_address_reserved(uuid, text) TO tenant_guard;

-- The addresses that resolveInboundRouteDecision can read, as it compares them. Thousands of emails can wait, so
-- this function and the next one are PL/pgSQL, which keeps their plans: as SQL functions they are planned again
-- for each email and take eight times as long.
CREATE FUNCTION private.support_named_addresses(p_recipients text[])
RETURNS TABLE (address text)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  -- Anybody can send an email to thousands of addresses, so they are grouped and never compared one by one.
  RETURN QUERY
    SELECT n.value
      FROM (SELECT pg_catalog.lower(private.mail_bare_address(line.value)) AS value, pg_catalog.min(line.place) AS place
              FROM pg_catalog.unnest(p_recipients) WITH ORDINALITY AS line (value, place)
             GROUP BY 1) AS n
     WHERE n.value IS NFKC NORMALIZED
     ORDER BY n.place;
END;
$$;

COMMENT ON FUNCTION private.support_named_addresses(text[]) IS
  'The addresses in the recipient lines of an email, in lower case, without the ones that Support routing cannot read (AL-1806).';
REVOKE ALL ON FUNCTION private.support_named_addresses(text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_named_addresses(text[]) TO tenant_guard;

CREATE FUNCTION private.support_route_matches(p_tenant_id uuid, p_recipients text[])
RETURNS TABLE (source text, inbox_id text, route_id uuid)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_named text[] := ARRAY(SELECT n.address FROM private.support_named_addresses(p_recipients) AS n);
BEGIN
  RETURN QUERY
  SELECT 'inbox_address', i.id, NULL::uuid
    FROM public.support_inboxes AS i
   WHERE i.tenant_id = p_tenant_id
     AND pg_catalog.lower(i.inbound_address) = ANY (v_named);

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT 'saved_route', r.inbox_id, r.id
      FROM public.support_inbound_routes AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.is_active
       AND r.scope <> 'domain_default'
       AND pg_catalog.lower(r.match_value) = ANY (v_named);
  END IF;

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT 'domain_default', r.inbox_id, r.id
      FROM public.support_inbound_routes AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.is_active
       AND r.scope = 'domain_default'
       AND pg_catalog.lower(r.match_value) IN (
             SELECT pg_catalog.split_part(n.value, '@', 2) FROM pg_catalog.unnest(v_named) AS n (value)
           )
       AND NOT EXISTS (
             SELECT
               FROM pg_catalog.unnest(v_named) AS n (value)
              WHERE private.support_address_reserved(p_tenant_id, n.value)
           );
  END IF;
END;
$$;

COMMENT ON FUNCTION private.support_route_matches(uuid, text[]) IS
  'What the inbox addresses and saved routes do with mail to these recipients: the strongest kind only, inbox_address before saved_route before domain_default. More than one inbox means that a person has to choose (AL-1806). Ask under private.lock_support_settings when the answer decides something.';
REVOKE ALL ON FUNCTION private.support_route_matches(uuid, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_route_matches(uuid, text[]) TO tenant_guard;

CREATE FUNCTION private.support_route_settles(p_route public.support_inbound_routes, p_recipients text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT ARRAY(
           SELECT DISTINCT m.inbox_id
             FROM private.support_route_matches(p_route.tenant_id, p_recipients) AS m
         ) = ARRAY[p_route.inbox_id]
     AND EXISTS (
           SELECT FROM private.support_named_addresses(p_recipients) AS n
            WHERE pg_catalog.lower(p_route.match_value) = CASE p_route.scope
                    WHEN 'domain_default' THEN pg_catalog.split_part(n.address, '@', 2)
                    ELSE n.address
                  END
         );
$$;

COMMENT ON FUNCTION private.support_route_settles(public.support_inbound_routes, text[]) IS
  'Whether an email with these recipients names the address or domain of this route, and its inbox is the only one that the settings give (AL-1806).';
REVOKE ALL ON FUNCTION private.support_route_settles(public.support_inbound_routes, text[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_route_settles(public.support_inbound_routes, text[]) TO tenant_guard;

CREATE FUNCTION private.support_route_holders(p_tenant_id uuid, p_scope text, p_match_value text)
RETURNS TABLE (route_id uuid, inbox_id text)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.id, r.inbox_id
    FROM public.support_inbound_routes AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.is_active
     AND (r.scope = 'domain_default') = (p_scope = 'domain_default')
     AND pg_catalog.lower(r.match_value) = pg_catalog.lower(p_match_value)
  UNION ALL
  SELECT NULL::uuid, i.id
    FROM public.support_inboxes AS i
   WHERE i.tenant_id = p_tenant_id
     AND p_scope <> 'domain_default'
     AND pg_catalog.lower(i.inbound_address) = pg_catalog.lower(p_match_value);
$$;

COMMENT ON FUNCTION private.support_route_holders(uuid, text, text) IS
  'Who already gets the mail of this address or domain: the active routes for it, and the inbox whose own address it is. A recipient and an alias are the same address (AL-1806).';
REVOKE ALL ON FUNCTION private.support_route_holders(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.support_route_holders(uuid, text, text) TO tenant_guard;

CREATE FUNCTION private.lock_support_settings(p_tenant_id uuid, p_alone boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_key bigint := pg_catalog.hashtextextended('support_settings:' || p_tenant_id::text, 0);
BEGIN
  PERFORM private.share_lock_tenant(p_tenant_id);

  IF p_alone THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(v_key);
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(v_key);
  END IF;
END;
$$;

COMMENT ON FUNCTION private.lock_support_settings(uuid, boolean) IS
  'Lets a change of the Support settings run alone. Whoever only reads them for a decision shares the lock. Take it before lock_support_handover and before any email (AL-1806).';
REVOKE ALL ON FUNCTION private.lock_support_settings(uuid, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.lock_support_settings(uuid, boolean) TO tenant_guard;

CREATE FUNCTION private.check_support_route_change(
  p_tenant_id uuid,
  p_route_id uuid,
  p_inbox_id text,
  p_is_active boolean
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.lock_support_settings(p_tenant_id, true);

  IF EXISTS (
    SELECT
      FROM public.support_inbound_routes AS r
     CROSS JOIN LATERAL private.support_route_holders(r.tenant_id, r.scope, r.match_value) AS h
     WHERE r.tenant_id = p_tenant_id
       AND r.id = p_route_id
       AND COALESCE(p_is_active, r.is_active)
       AND h.route_id IS DISTINCT FROM r.id
       AND h.inbox_id <> COALESCE(p_inbox_id, r.inbox_id)
  ) THEN
    RAISE EXCEPTION 'support_route_conflict' USING ERRCODE = '23505';
  END IF;
END;
$$;

COMMENT ON FUNCTION private.check_support_route_change(uuid, uuid, text, boolean) IS
  'Refuses an edit of a saved route after which its address or domain would have two inboxes. NULL keeps the inbox or the state. Lets the edit run alone until the transaction ends (AL-1806).';
REVOKE ALL ON FUNCTION private.check_support_route_change(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.check_support_route_change(uuid, uuid, text, boolean) TO tenant_guard;

CREATE FUNCTION private.support_route_address_is_free()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.lock_support_settings(NEW.tenant_id, true);

  IF private.support_address_reserved(NEW.tenant_id, NEW.match_value) THEN
    RAISE EXCEPTION 'support_address_reserved' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.support_route_address_is_free() IS
  'No saved route takes the mail of an address that a guided Support address setup holds (AL-1806).';
REVOKE ALL ON FUNCTION private.support_route_address_is_free()
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER support_route_address_is_free
  BEFORE INSERT OR UPDATE OF tenant_id, scope, match_value, inbox_id, is_active
  ON public.support_inbound_routes
  FOR EACH ROW WHEN (NEW.is_active AND NEW.scope <> 'domain_default')
  EXECUTE FUNCTION private.support_route_address_is_free();

CREATE FUNCTION tenant_guard.continue_route_mail(
  p_tenant_id uuid,
  p_route_id uuid,
  p_profile_id uuid,
  p_limit integer,
  p_once_since timestamptz,
  p_inbound_email_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_route public.support_inbound_routes%ROWTYPE;
  v_block record;
  v_waiting record;
  v_reviews uuid[] := '{}';
  v_emails uuid[] := '{}';
  v_refused text[];
  v_more boolean := false;
  v_requests jsonb;
BEGIN
  SELECT r.* INTO v_route
    FROM public.support_inbound_routes AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_route_id
     AND r.is_active
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN '{"requests": [], "more": false}'::jsonb;
  END IF;

  -- Thousands of emails can wait in one organization, so this reads 500 of them at a time and stops when it has
  -- enough. Each read names its emails in one array: a look-up of each single email, and a join too, can read all
  -- mail of the organization every time, when the planner takes the wrong index. The cheap look at the text comes
  -- before the exact answer. A no is kept for the next email with the same recipients, because all mail for an
  -- address can wait while somebody sets it up. An email that came back has a newer review, so an older review is
  -- not compared with the requests.
  <<reading>>
  FOR v_block IN
    SELECT pg_catalog.array_agg(w.id ORDER BY w.place) AS reviews,
           pg_catalog.array_agg(w.inbound_email_id ORDER BY w.place) AS emails
      FROM (
        SELECT v.id,
               v.inbound_email_id,
               pg_catalog.row_number() OVER (ORDER BY v.created_at, v.id) AS place
          FROM public.support_inbound_routing_reviews AS v
         WHERE v.tenant_id = p_tenant_id
           AND v.status = 'pending'
           AND v.reason IN ('no_route', 'ambiguous')
           AND (p_inbound_email_id IS NULL OR v.inbound_email_id = p_inbound_email_id)
           AND (v.created_at < p_once_since OR v.inbound_email_id::text NOT IN (
                 SELECT r.subject_id
                   FROM public.workflow_dispatch_requests AS r
                  WHERE r.tenant_id = p_tenant_id
                    AND r.subject_type = 'email_inbound_message'
                    AND (p_inbound_email_id IS NULL OR r.subject_id = p_inbound_email_id::text)
                    AND r.context ->> 'resumedByRouteId' = v_route.id::text
                    AND r.created_at >= p_once_since
               ))
      ) AS w
     GROUP BY (w.place - 1) / 500
     ORDER BY (w.place - 1) / 500
  LOOP
    v_refused := '{}';

    FOR v_waiting IN
      SELECT m.id,
             m.to_recipients || m.cc_recipients || m.bcc_recipients AS recipients,
             pg_catalog.array_position(v_block.emails, m.id) AS place
        FROM public.email_inbound_messages AS m
       WHERE m.tenant_id = p_tenant_id
         AND m.id = ANY (v_block.emails)
       ORDER BY place
    LOOP
      CONTINUE WHEN (pg_catalog.strpos(
        pg_catalog.lower(pg_catalog.array_to_string(v_waiting.recipients, ' ')),
        pg_catalog.lower(v_route.match_value)
      ) > 0) IS NOT TRUE OR v_waiting.recipients::text = ANY (v_refused);

      IF NOT private.support_route_settles(v_route, v_waiting.recipients) THEN
        v_refused := v_refused || v_waiting.recipients::text;
        CONTINUE;
      END IF;

      v_more := pg_catalog.cardinality(v_reviews) = p_limit;
      EXIT reading WHEN v_more;
      v_reviews := v_reviews || v_block.reviews[v_waiting.place];
      v_emails := v_emails || v_waiting.id;
    END LOOP;
  END LOOP;

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_emails)
   ORDER BY m.id
     FOR NO KEY UPDATE;

  UPDATE public.email_inbound_messages AS m
     SET body_retrieval_status = 'pending', body_retrieval_error = NULL
   WHERE m.tenant_id = p_tenant_id
     AND m.id = ANY (v_emails)
     AND m.support_message_id IS NULL
     AND m.body_retrieval_status = 'failed';

  WITH closed AS (
    UPDATE public.support_inbound_routing_reviews AS v
       SET status = 'resolved',
           resolved_by_profile_id = p_profile_id,
           resolved_route_id = v_route.id,
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now()
     WHERE v.id IN (
             SELECT l.id
               FROM public.support_inbound_routing_reviews AS l
              WHERE l.tenant_id = p_tenant_id
                AND l.id = ANY (v_reviews)
                AND l.status = 'pending'
              ORDER BY l.id
                FOR UPDATE
           )
    RETURNING v.id
  )
  SELECT pg_catalog.array_agg(c.id ORDER BY pg_catalog.array_position(v_reviews, c.id))
    INTO v_reviews FROM closed AS c;

  WITH closed AS (
    SELECT v.id, v.inbound_email_id
      FROM public.support_inbound_routing_reviews AS v
     WHERE v.tenant_id = p_tenant_id AND v.id = ANY (v_reviews)
  ), queued AS (
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    SELECT p_tenant_id, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
           c.inbound_email_id::text,
           tenant_guard.inbound_route_resume_key(p_tenant_id, c.inbound_email_id, v_route.id, c.id),
           pg_catalog.jsonb_build_object('resumedByRouteId', v_route.id::text)
      FROM closed AS c
    RETURNING *
  ), owned AS (
    UPDATE public.email_inbound_messages AS m
       SET initial_dispatch_request_id = (SELECT q.id FROM queued AS q WHERE q.subject_id = m.id::text)
     WHERE m.tenant_id = p_tenant_id
       AND m.id = ANY (ARRAY(SELECT q.subject_id::uuid FROM queued AS q))
  ), noted AS (
    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, verb, body, metadata)
    SELECT p_tenant_id, q.id, p_profile_id, 'inbound_route_resume_queued',
           'Queued a saved route for an inbound email.',
           pg_catalog.jsonb_build_object(
             'inboundEmailId', q.subject_id, 'routeId', v_route.id, 'savedInboxId', v_route.inbox_id
           )
      FROM queued AS q
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(pg_catalog.to_jsonb(q) ORDER BY pg_catalog.array_position(v_reviews, c.id)),
           '[]'::jsonb)
    INTO v_requests
    FROM queued AS q
    JOIN closed AS c ON c.inbound_email_id::text = q.subject_id;

  RETURN pg_catalog.jsonb_build_object('requests', v_requests, 'more', v_more);
END;
$$;

COMMENT ON FUNCTION tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid) IS
  'Closes up to a number of routing reviews that this route settles, oldest first, and queues each email. The new request owns its email. Says whether more wait. Leaves out an email that this route has let go since p_once_since: infinity leaves out none. With an email, only that one. Call it under lock_support_handover, and for more than one email alone (AL-1806).';
ALTER FUNCTION tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.continue_route_mail(uuid, uuid, uuid, integer, timestamptz, uuid)
  TO tenant_guard;

CREATE FUNCTION tenant_guard.continue_by_saved_route(p_tenant_id uuid, p_inbound_email_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_route_id uuid;
BEGIN
  SELECT s.route_id INTO v_route_id
    FROM public.email_inbound_messages AS m
   CROSS JOIN LATERAL private.support_route_matches(
     p_tenant_id, m.to_recipients || m.cc_recipients || m.bcc_recipients
   ) AS s
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id
   ORDER BY s.route_id
   LIMIT 1;

  RETURN tenant_guard.continue_route_mail(p_tenant_id, v_route_id, NULL, 1, '-infinity', p_inbound_email_id)
    -> 'requests' <> '[]';
END;
$$;

COMMENT ON FUNCTION tenant_guard.continue_by_saved_route(uuid, uuid) IS
  'Lets one email in review go by the saved route that settles it, and says whether it went. A route does this only once for an email: a worker that does not see what this function sees would bring the email back without end (AL-1806).';
ALTER FUNCTION tenant_guard.continue_by_saved_route(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.continue_by_saved_route(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.continue_by_saved_route(uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.save_route_for_mail(
  p_ctx tenant_guard.command_context,
  p_inbound_email_id uuid,
  p_inbox_id text,
  p_scope text,
  p_match_value text,
  p_domain_default_confirmed boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_nothing jsonb;
  v_agent_id text;
  v_profile_id uuid;
  v_value text;
  v_mail record;
  v_in_review boolean;
  v_waits boolean;
  v_saved_inbox text;
  v_changed boolean := false;
  v_holder uuid;
  v_route public.support_inbound_routes%ROWTYPE;
  v_added boolean;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_save_id uuid;
  v_key text;
  v_direct boolean;
  v_own jsonb;
  v_others jsonb;
BEGIN
  PERFORM private.lock_support_settings(p_ctx.tenant_id, true);
  PERFORM tenant_guard.lock_support_handover(p_ctx.tenant_id, true);

  SELECT a.id INTO v_agent_id
    FROM public.support_agents AS a
   WHERE a.tenant_id = p_ctx.tenant_id
     AND a.user_id = p_ctx.actor_id
     AND a.is_active
   ORDER BY a.id
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'support_active_agent_required' USING ERRCODE = '42501';
  END IF;

  IF p_scope IS NULL OR p_scope NOT IN ('recipient', 'alias', 'domain_default') THEN
    RAISE EXCEPTION 'Invalid inbound route scope.' USING ERRCODE = '22023';
  END IF;

  v_nothing :=
    '{"route_id": null, "primary_request": null, "resumed_requests": [], "resumed_pending_reviews": 0, "continuation_request": null}'::jsonb;
  v_value := pg_catalog.lower(
    pg_catalog.regexp_replace(COALESCE(p_match_value, ''), '^\s+|\s+$', '', 'g')
  );
  IF pg_catalog.char_length(v_value) NOT BETWEEN 3 AND 320 THEN
    RAISE EXCEPTION 'Invalid inbound route match value.' USING ERRCODE = '22023';
  END IF;

  SELECT m.to_recipients || m.cc_recipients || m.bcc_recipients AS recipients,
         m.support_message_id,
         m.initial_dispatch_request_id,
         m.routing_failure_dispatch_id,
         m.body_retrieval_status
    INTO v_mail
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_ctx.tenant_id
     AND m.id = p_inbound_email_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inbound email not found.' USING ERRCODE = 'P0002';
  END IF;

  v_profile_id := private.caller_profile_id();

  IF p_scope = 'domain_default' AND p_domain_default_confirmed IS NOT TRUE THEN
    INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, verb, body, metadata)
    VALUES (
      p_ctx.tenant_id,
      v_profile_id,
      v_agent_id,
      'inbound_route_confirmation_required',
      'Tenant-domain default route for ' || v_value || ' requires explicit confirmation.',
      pg_catalog.jsonb_build_object(
        'savedScope', p_scope,
        'savedValue', v_value,
        'domainDefaultConfirmationAccepted', false,
        'inboundEmailId', p_inbound_email_id
      )
    );
    RETURN v_nothing || '{"status": "confirmation_required"}';
  END IF;

  IF NOT EXISTS (
    SELECT FROM public.support_inboxes AS i
     WHERE i.tenant_id = p_ctx.tenant_id AND i.id = p_inbox_id AND i.inbound_address <> ''
  ) THEN
    RAISE EXCEPTION 'Unknown support inbox, or one without an email address.' USING ERRCODE = '22023';
  END IF;

  IF p_scope <> 'domain_default' AND private.support_address_reserved(p_ctx.tenant_id, v_value) THEN
    RETURN v_nothing || '{"status": "reserved"}';
  END IF;

  SELECT h.route_id INTO v_holder
    FROM private.support_route_holders(p_ctx.tenant_id, p_scope, v_value) AS h
   WHERE h.inbox_id <> p_inbox_id
   ORDER BY h.route_id
   LIMIT 1;
  IF FOUND THEN
    RETURN v_nothing || pg_catalog.jsonb_build_object(
      'status', 'conflict',
      'route_id', CASE WHEN p_ctx.is_tenant_admin THEN v_holder END
    );
  END IF;

  SELECT v.reason IN ('no_route', 'ambiguous') INTO v_waits
    FROM public.support_inbound_routing_reviews AS v
   WHERE v.tenant_id = p_ctx.tenant_id
     AND v.inbound_email_id = p_inbound_email_id
     AND v.status = 'pending';
  v_in_review := FOUND;

  -- Without a review, an email still waits when its last run gave up. A run for its files does not count, unless
  -- it is the one that could not route the email.
  IF NOT v_in_review THEN
    SELECT r.* INTO v_request
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_ctx.tenant_id
       AND r.workflow_name = 'email/inbound-email.process.requested'
       AND r.subject_type = 'email_inbound_message'
       AND r.subject_id = p_inbound_email_id::text
       AND (r.id IN (v_mail.initial_dispatch_request_id, v_mail.routing_failure_dispatch_id)
            OR pg_catalog.starts_with(r.idempotency_key, 'inbound-email-retry/' || r.subject_id || '/body/')
            OR pg_catalog.starts_with(r.idempotency_key, 'inbound-email-route-resume/' || r.subject_id || '/'))
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 1;

    IF EXISTS (
      SELECT FROM private.support_route_holders(p_ctx.tenant_id, p_scope, v_value) AS h
       WHERE h.route_id::text = v_request.context ->> 'resumedByRouteId'
    ) THEN
      SELECT a.metadata ->> 'savedInboxId' INTO v_saved_inbox
        FROM public.support_audit_log AS a
       WHERE a.tenant_id = p_ctx.tenant_id
         AND a.id = v_request.id
         AND a.verb = 'inbound_route_resume_queued'
         AND a.metadata ->> 'inboundEmailId' = v_request.subject_id
         AND a.metadata ->> 'routeId' = v_request.context ->> 'resumedByRouteId';

      -- A worker can have seen an intervening inbox even after a move back. As in inbound_route_resume_key,
      -- a stopped request needs a different recorded destination, and a legacy request has no receipt.
      v_changed := COALESCE(v_saved_inbox <> p_inbox_id, false)
        OR (v_request.status <> 'dead_letter' AND EXISTS (
          SELECT FROM public.support_audit_log AS a
           WHERE a.tenant_id = p_ctx.tenant_id AND a.conversation_id IS NULL
             AND (v_saved_inbox IS NULL OR a.created_at >= v_request.created_at)
             AND a.metadata ->> 'routeId' = v_request.context ->> 'resumedByRouteId'
             AND ((a.verb = 'inbound_route_saved' AND a.metadata ->> 'savedInboxId' <> p_inbox_id)
               OR (a.verb = 'inbound_route_updated' AND a.metadata #>> '{patch,inbox_id}' <> p_inbox_id)
               OR a.verb IN ('inbound_route_disabled', 'inbound_route_redirected'))
        ));

      IF NOT v_changed THEN
        RETURN v_nothing || pg_catalog.jsonb_build_object(
          'status', 'saved',
          'route_id', v_request.context ->> 'resumedByRouteId',
          'primary_request', pg_catalog.to_jsonb(v_request)
        );
      END IF;
    END IF;

    v_waits := v_mail.support_message_id IS NULL AND (
      (v_changed AND v_mail.initial_dispatch_request_id IS NOT NULL)
      OR v_mail.body_retrieval_status = 'failed'
      OR v_request.status = 'dead_letter'
      OR v_mail.routing_failure_dispatch_id = v_request.id
    );
  END IF;

  IF v_waits IS NOT TRUE THEN
    RETURN v_nothing || '{"status": "not_waiting"}';
  END IF;

  SELECT r.* INTO v_route
    FROM public.support_inbound_routes AS r
   WHERE r.tenant_id = p_ctx.tenant_id
     AND r.id IN (SELECT h.route_id FROM private.support_route_holders(p_ctx.tenant_id, p_scope, v_value) AS h)
   ORDER BY r.scope <> p_scope, r.created_at, r.id
   LIMIT 1
     FOR NO KEY UPDATE;
  v_added := NOT FOUND;

  IF v_added THEN
    INSERT INTO public.support_inbound_routes (
      tenant_id, scope, match_value, inbox_id, is_active, created_by_profile_id
    )
    VALUES (p_ctx.tenant_id, p_scope, v_value, p_inbox_id, true, v_profile_id)
    RETURNING * INTO v_route;
  END IF;

  v_direct := NOT v_in_review AND private.support_route_settles(v_route, v_mail.recipients);
  v_own := tenant_guard.continue_route_mail(
    p_ctx.tenant_id, v_route.id, v_profile_id, 1, 'infinity', p_inbound_email_id
  );
  v_others := tenant_guard.continue_route_mail(p_ctx.tenant_id, v_route.id, v_profile_id, 50, 'infinity');

  IF v_added OR v_direct OR v_own -> 'requests' <> '[]' OR v_others -> 'requests' <> '[]' THEN
    INSERT INTO public.support_audit_log (
      tenant_id, actor_profile_id, actor_agent_id, created_at, verb, body, metadata
    )
    VALUES (
      p_ctx.tenant_id,
      v_profile_id,
      v_agent_id,
      pg_catalog.clock_timestamp(),
      'inbound_route_saved',
      CASE WHEN v_added THEN 'Saved ' ELSE 'Used the saved ' END
        || v_route.scope || ' inbound route ' || v_value || '.',
      pg_catalog.jsonb_build_object(
        'savedScope', v_route.scope,
        'savedValue', v_value,
        'savedInboxId', p_inbox_id,
        'domainDefaultConfirmationAccepted', CASE WHEN p_scope = 'domain_default' THEN true END,
        'inboundEmailId', p_inbound_email_id,
        'routeId', v_route.id
      ) || CASE WHEN v_added THEN '{}'::jsonb ELSE '{"existingRoute": true}'::jsonb END
    ) RETURNING id INTO v_save_id;
  END IF;

  IF v_direct THEN
    v_key := tenant_guard.inbound_route_resume_key(
      p_ctx.tenant_id, p_inbound_email_id, v_route.id, NULL, v_save_id
    );
    SELECT r.* INTO v_request
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_ctx.tenant_id AND r.idempotency_key = v_key
       AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
       AND r.subject_type = 'email_inbound_message' AND r.subject_id = p_inbound_email_id::text;
    IF NOT FOUND THEN
      INSERT INTO public.workflow_dispatch_requests (
        tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
      ) VALUES (
        p_ctx.tenant_id, 'email', 'email/inbound-email.process.requested', 'email_inbound_message',
        p_inbound_email_id::text, v_key, pg_catalog.jsonb_build_object('resumedByRouteId', v_route.id::text)
      ) RETURNING * INTO v_request;

      INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, actor_agent_id, verb, body, metadata)
      VALUES (p_ctx.tenant_id, v_request.id, v_profile_id, v_agent_id,
              'inbound_route_resume_queued', 'Queued a saved route for an inbound email.',
              pg_catalog.jsonb_build_object('inboundEmailId', p_inbound_email_id, 'routeId', v_route.id,
                                            'savedInboxId', p_inbox_id, 'routeSaveId', v_save_id));

      UPDATE public.email_inbound_messages AS m
         SET initial_dispatch_request_id = v_request.id,
             body_retrieval_status = CASE WHEN m.body_retrieval_status = 'failed' THEN 'pending'
                                          ELSE m.body_retrieval_status END,
             body_retrieval_error = CASE WHEN m.body_retrieval_status = 'failed' THEN NULL
                                         ELSE m.body_retrieval_error END
       WHERE m.tenant_id = p_ctx.tenant_id AND m.id = p_inbound_email_id AND m.support_message_id IS NULL;
    END IF;
    v_own := pg_catalog.jsonb_build_object('requests', pg_catalog.jsonb_build_array(v_request));
  END IF;
  v_request := NULL;

  IF (v_others ->> 'more')::boolean THEN
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    SELECT p_ctx.tenant_id, 'email', 'workflows/chunk.requested', 'support_route_resume', v_route.id::text,
           'workflow-chunk/support_route_resume/' || v_route.id::text || '/' || n.revision::text || '/1',
           pg_catalog.jsonb_build_object('planRevision', n.revision, 'chunk', 1, 'actorId', p_ctx.actor_id)
      FROM (
        SELECT COALESCE(pg_catalog.max((r.context ->> 'planRevision')::integer), 0) + 1 AS revision
          FROM public.workflow_dispatch_requests AS r
         WHERE r.tenant_id = p_ctx.tenant_id
           AND r.subject_type = 'support_route_resume'
           AND r.subject_id = v_route.id::text
      ) AS n
    RETURNING * INTO v_request;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'saved',
    'route_id', v_route.id,
    'primary_request', v_own #> '{requests,0}',
    'resumed_requests', v_others -> 'requests',
    'resumed_pending_reviews', pg_catalog.jsonb_array_length(v_others -> 'requests'),
    'continuation_request', CASE WHEN v_request.id IS NOT NULL THEN pg_catalog.to_jsonb(v_request) END
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.save_route_for_mail(
  tenant_guard.command_context, uuid, text, text, text, boolean
) IS
  'What tenant_guard.support_save_inbound_route_and_resume does after it has checked its caller: a Support agent chooses the inbox for an email that waits for a route. Adds the route or uses the one that is there, and lets the mail go that it settles. Never changes a route (AL-1806).';
ALTER FUNCTION tenant_guard.save_route_for_mail(
  tenant_guard.command_context, uuid, text, text, text, boolean
) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.save_route_for_mail(
  tenant_guard.command_context, uuid, text, text, text, boolean
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_route_for_mail(
  tenant_guard.command_context, uuid, text, text, text, boolean
) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edits$
DECLARE
  v_edit record;
  v_definition text;
BEGIN
  FOR v_edit IN
    SELECT * FROM (
      VALUES
        ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::pg_catalog.regprocedure,
         $place$
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.dashboard.access');
$place$,
         $added$
  -- Nothing after this RETURN runs. The text stays for the migrations that change it.
  RETURN tenant_guard.save_route_for_mail(
    v_ctx, p_inbound_email_id, p_inbox_id, p_scope, p_match_value, p_domain_default_confirmed
  );
$added$),
        ('tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)'::pg_catalog.regprocedure,
         $place$
    RAISE EXCEPTION 'Tenant administrator access is required to manage inbound routes.'
      USING ERRCODE = '42501';
  END IF;
$place$,
         $added$
  PERFORM private.check_support_route_change(v_ctx.tenant_id, p_route_id, p_inbox_id, p_is_active);
$added$),
        ('tenant_guard.inbound_email_ensure_routing_review(uuid,uuid,text,text[])'::pg_catalog.regprocedure,
         $place$
  EXCEPTION WHEN unique_violation THEN
    v_created := FALSE;
  END;
$place$,
         $added$
  -- The worker read the routes before the lock above.
  IF tenant_guard.continue_by_saved_route(p_tenant_id, p_inbound_email_id) THEN
    v_created := FALSE;
  END IF;
$added$)
    ) AS e (command, place, added)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.command);

    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.place)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_edit.command;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, v_edit.place, v_edit.place || v_edit.added);
  END LOOP;
END;
$edits$;

CREATE FUNCTION tenant_guard.support_resume_route_reviews(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_began_at timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_limit BETWEEN 1 AND 200) IS NOT TRUE THEN
    RAISE EXCEPTION 'A page has 1 to 200 emails' USING ERRCODE = '22023';
  END IF;

  SELECT r.* INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_dispatch_request_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'support_route_resume'
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: route resume request not found in entered tenant' USING ERRCODE = '42501';
  END IF;

  SELECT l.* INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE;
  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'support_organization_not_active' USING ERRCODE = '55000';
  END IF;

  PERFORM private.lock_support_settings(p_tenant_id, false);
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, true);

  SELECT pg_catalog.min(r.created_at) INTO v_began_at
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.subject_type = v_request.subject_type
     AND r.subject_id = v_request.subject_id
     AND r.context -> 'planRevision' = v_request.context -> 'planRevision';

  RETURN tenant_guard.continue_route_mail(
    p_tenant_id,
    v_request.subject_id::uuid,
    private.eve_actor_profile_id((v_request.context ->> 'actorId')::uuid),
    p_limit,
    v_began_at
  );
END;
$$;

COMMENT ON FUNCTION tenant_guard.support_resume_route_reviews(uuid, uuid, bigint, integer) IS
  'Worker command: one page of the emails that wait for a saved route, for the job that the save queued. Needs the live lease of its chunk (AL-1806).';
REVOKE ALL ON FUNCTION tenant_guard.support_resume_route_reviews(uuid, uuid, bigint, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.support_resume_route_reviews(uuid, uuid, bigint, integer) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.support_resume_route_reviews(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.id = p_dispatch_request_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.support_resume_route_reviews(v_tenant, p_dispatch_request_id, p_fencing_token, p_limit);
END;
$$;

COMMENT ON FUNCTION public.support_resume_route_reviews(uuid, uuid, bigint, integer) IS
  'Wrapper of tenant_guard.support_resume_route_reviews for the worker (AL-1806). Runs as the caller; EXECUTE for service_role only.';
ALTER FUNCTION public.support_resume_route_reviews(uuid, uuid, bigint, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.support_resume_route_reviews(uuid, uuid, bigint, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.support_resume_route_reviews(uuid, uuid, bigint, integer) TO service_role;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
