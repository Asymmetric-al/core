-- WP8b pull request 3, P3b-2b (AL-2681), the contract step of the event
-- path, after 20261218010000: the service key no longer writes
-- email_suppressions, and the rows kept before the gateway lose their
-- addresses.
--
-- The release job applies every pending migration before it promotes the
-- build, so each statement below also runs under the build before this pull
-- request, for the minutes until the new build is promoted, and again after
-- a rollback of the build alone. Statement by statement:
--
-- 1. REVOKE ALL ON public.email_suppressions FROM service_role, then GRANT
--    SELECT back. The service key keeps its read (the consent check of
--    every build reads it) and loses INSERT, UPDATE and DELETE. After
--    20261218010000 the one writer is public.mail_delivery_apply_event,
--    which runs as its owner, so a bounce or a complaint that attaches to
--    a record still suppresses the address in that record's organization,
--    under either build. Mission Control has no writer of this table. The
--    older build's own write is in its webhook, for an event no record
--    carries and the payload names an organization for: it is refused
--    (42501), the older webhook answers 503 and the provider retries. The
--    event is already held by 20261218010000's function, so every retry
--    finds it held and nothing more is written; the provider stops after
--    its last retry, and the hold keeps the event for 90 days.
-- 2. CREATE FUNCTION private.mail_addresses_scrub(limit): empties, in one
--    call, at most limit rows of public.email_events that still keep an
--    address, a link, a user agent, a network address or a payload (the
--    trigger of 20261218010000 does the emptying when the row is
--    updated), and removes toEmail and fromEmail from the metadata of at
--    most limit rows written before the gateway by the two test senders
--    (metadata source admin_test_send or email_studio_template_test_send).
--    It skips a row another transaction holds and answers
--    {"events": n, "test_sends": m}. Owned by postgres, SECURITY INVOKER,
--    with an empty search path; no other role may execute it. No build
--    calls it; no build reads what it removes.
-- 3. The data step (DO): calls the function with 500 until it answers 0
--    and 0, for at most 20 seconds, then reports in one NOTICE how many
--    rows it emptied and how many still keep an address, including any
--    other row written before the gateway whose metadata holds one, which
--    it counts and does not change. A lock wait over lock_timeout (5s) or
--    a statement timeout ends the step, not the file: the file commits
--    with the batches done. Nothing it leaves is read by either build.
--    The rows it changes are row-locked until COMMIT, and so is a record
--    written before the gateway whose test-send metadata it changes; an
--    event for such a record waits for the COMMIT, at most the step's
--    20 seconds and the lock waits.
--
-- On a fresh database this file runs before the seed and changes no row;
-- the seed writes no row of either table. On a hosted database, count first
-- what the step will change (the release text names the query). A re-run
-- continues: as the owner,
--   SELECT private.mail_addresses_scrub(500);
-- until it answers {"events": 0, "test_sends": 0}.
--
-- Locks: REVOKE and GRANT change the catalog entry of email_suppressions
-- (no table lock that blocks a read). The data step takes ROW EXCLUSIVE on
-- public.email_events and public.email_send_logs and the row locks above.
--
-- Recovery. This file has committed when this read-only check is true
-- (false, never an error, before it has):
--   SELECT pg_catalog.to_regprocedure('private.mail_addresses_scrub(integer)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261218010100.
--
-- Down, an operator's last resort: the emptied addresses do not come back,
-- by design. To give the service key its writes again (the older build's
-- webhook then writes a suppression under the organization a payload names
-- for an event no record carries, as before this pull request):
--   BEGIN;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.email_suppressions TO service_role;
--   DROP FUNCTION private.mail_addresses_scrub(integer);
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE ALL ON TABLE public.email_suppressions FROM service_role;
GRANT SELECT ON TABLE public.email_suppressions TO service_role;
REVOKE ALL ON TABLE public.email_events FROM service_role;
GRANT SELECT ON TABLE public.email_events TO service_role;

CREATE FUNCTION private.mail_addresses_scrub(p_limit INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER := GREATEST(COALESCE(p_limit, 500), 1);
  v_events INTEGER;
  v_test_sends INTEGER;
BEGIN
  UPDATE public.email_events AS e
     SET recipient_email = NULL
   WHERE e.id IN (
     SELECT x.id
       FROM public.email_events AS x
      WHERE x.recipient_email IS NOT NULL
         OR x.raw_event <> '{}'::JSONB
         OR x.click_url IS NOT NULL
         OR x.user_agent IS NOT NULL
         OR x.ip_address IS NOT NULL
         OR x.bounce_reason IS DISTINCT FROM private.mail_text_without_address(x.bounce_reason)
      ORDER BY x.id
      LIMIT v_limit
        FOR UPDATE SKIP LOCKED
   );
  GET DIAGNOSTICS v_events = ROW_COUNT;

  UPDATE public.email_send_logs AS l
     SET metadata = l.metadata - 'toEmail' - 'fromEmail'
   WHERE l.id IN (
     SELECT x.id
       FROM public.email_send_logs AS x
      WHERE x.purpose IS NULL
        AND x.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
        AND (x.metadata ? 'toEmail' OR x.metadata ? 'fromEmail')
      ORDER BY x.id
      LIMIT v_limit
        FOR UPDATE SKIP LOCKED
   );
  GET DIAGNOSTICS v_test_sends = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object(
    'events', v_events, 'test_sends', v_test_sends
  );
END;
$$;

ALTER FUNCTION private.mail_addresses_scrub(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.mail_addresses_scrub(INTEGER) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_started TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_step JSONB;
  v_events BIGINT := 0;
  v_test_sends BIGINT := 0;
  v_events_left BIGINT;
  v_test_sends_left BIGINT;
  v_others BIGINT;
BEGIN
  WHILE pg_catalog.clock_timestamp() - v_started < INTERVAL '20 seconds' LOOP
    BEGIN
      v_step := private.mail_addresses_scrub(500);
    EXCEPTION
      WHEN lock_not_available OR query_canceled THEN
        EXIT;
    END;
    v_events := v_events + (v_step->>'events')::BIGINT;
    v_test_sends := v_test_sends + (v_step->>'test_sends')::BIGINT;
    EXIT WHEN (v_step->>'events')::BIGINT = 0
          AND (v_step->>'test_sends')::BIGINT = 0;
  END LOOP;

  SELECT pg_catalog.count(*) INTO v_events_left
    FROM public.email_events AS x
   WHERE x.recipient_email IS NOT NULL
      OR x.raw_event <> '{}'::JSONB
      OR x.click_url IS NOT NULL
      OR x.user_agent IS NOT NULL
      OR x.ip_address IS NOT NULL
      OR x.bounce_reason IS DISTINCT FROM private.mail_text_without_address(x.bounce_reason);
  SELECT pg_catalog.count(*) INTO v_test_sends_left
    FROM public.email_send_logs AS x
   WHERE x.purpose IS NULL
     AND x.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
     AND (x.metadata ? 'toEmail' OR x.metadata ? 'fromEmail');
  SELECT pg_catalog.count(*) INTO v_others
    FROM public.email_send_logs AS x
   WHERE x.purpose IS NULL
     AND pg_catalog.strpos(x.metadata::TEXT, '@') > 0;

  RAISE NOTICE 'mail address scrub: % event rows and % test-send rows emptied; % event rows and % test-send rows left; % rows written before the gateway whose metadata holds an address, left unchanged',
    v_events, v_test_sends, v_events_left, v_test_sends_left, v_others;
END;
$$;

COMMIT;
