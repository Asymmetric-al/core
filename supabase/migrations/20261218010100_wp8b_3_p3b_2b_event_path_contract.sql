-- WP8b pull request 3, P3b-2b (AL-2681), the contract step of the event
-- path, after 20261218010000: the service key no longer writes
-- email_suppressions or email_events, and the rows kept before the gateway
-- lose their addresses.
--
-- The release job applies every pending migration before it promotes the
-- build, so each statement below also runs under the build before this pull
-- request, for the minutes until the new build is promoted, and again after
-- a rollback of the build alone (20261218010000's header has that build's
-- answers). Statement by statement, the ones that must hold first:
--
-- 1. REVOKE ALL ON public.email_suppressions and public.email_events FROM
--    service_role, then GRANT SELECT back. The service key keeps its reads
--    (every build's consent check reads the suppressions) and loses every
--    write. After 20261218010000 the one writer of both is
--    public.mail_delivery_apply_event, which runs as its owner, so an event
--    that attaches to a record is written, and its bounce or complaint
--    suppresses the address, in that record's organization, under either
--    build. Mission Control writes neither table.
-- 2. CREATE FUNCTION private.mail_addresses_scrub(rows, seconds): one pass by
--    key, in batches of at most rows, over four kinds of row:
--    - public.email_events rows that keep an address, a link, a user agent,
--      a network address, a campaign, a payload, an unknown bounce type or
--      bounce text beyond its tokens (the trigger of 20261218010000 empties
--      them when the row is updated);
--    - records written before the gateway by the two test senders (metadata
--      source admin_test_send or email_studio_template_test_send): toEmail
--      and fromEmail leave the metadata;
--    - records whose error_code is email.bounced, email.complained or
--      email.suppressed: error_message keeps its tokens;
--    - public.email_suppressions: 20261218010000 already normalized every
--      readable key atomically. This loop still scrubs old reason text and
--      visits an unreadable row only while its reason needs cleanup. The
--      reason keeps its tokens; a row whose normal form another row of the same
--      organization and type already holds is deleted (merged); a row whose
--      address cannot be read keeps it. suppressions_left counts unreadable
--      rows whose reasons this call cleaned. The Release query counts all kept.
--    A row another transaction holds is skipped and counted as locked. A
--    batch that fails is undone alone and counted as failed, with its
--    SQLSTATE. Past the seconds it stops (timed_out). It answers done (true
--    only when it did not time out and no row was locked or failed), the
--    counts, and others_left: other records written before the gateway whose
--    metadata holds an @, counted and not changed. Owned by postgres,
--    SECURITY INVOKER, with an empty search path; no other role may execute
--    it. No build calls it; no build reads what it removes.
-- 3. The data step (DO) calls it once, with 500 and 15, and reports its
--    answer in a NOTICE. Any error, a lock or statement timeout included,
--    is caught and reported in a NOTICE by its SQLSTATE; the file then
--    commits with the revokes and the function. Nothing that can fail
--    follows it. The rows it changes stay row-locked until COMMIT; an event
--    for such a record waits for the COMMIT.
--
-- On a fresh database this file runs before the seed and changes no row; the
-- seed writes no row of these tables.
--
-- Release. After the release job, read the step's NOTICE in its log. Then,
-- as the owner, run
--   SELECT private.mail_addresses_scrub(500, 15);
-- until it answers "done": true. A locked count means another transaction
-- held those rows: run it again. A failed count names the SQLSTATE of the
-- batch that failed: mend that row, then run it again. Then verify the
-- counts. Events, test_sends, event_errors, readable_mismatches and
-- suppression_reasons must be 0. unreadable is the number retained for review:
--   SELECT
--     (SELECT pg_catalog.count(*) FROM public.email_events AS e
--       WHERE e.recipient_email IS NOT NULL OR e.raw_event <> '{}'::jsonb
--          OR e.click_url IS NOT NULL OR e.user_agent IS NOT NULL
--          OR e.ip_address IS NOT NULL OR e.campaign_id IS NOT NULL
--          OR e.bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined')
--          OR e.bounce_reason IS DISTINCT FROM private.mail_reason_tokens(e.bounce_reason)) AS events,
--     (SELECT pg_catalog.count(*) FROM public.email_send_logs AS l
--       WHERE l.purpose IS NULL
--         AND l.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
--         AND (l.metadata ? 'toEmail' OR l.metadata ? 'fromEmail')) AS test_sends,
--     (SELECT pg_catalog.count(*) FROM public.email_send_logs AS l
--       WHERE l.error_code IN ('email.bounced', 'email.complained', 'email.suppressed')
--         AND l.error_message IS DISTINCT FROM private.mail_reason_tokens(l.error_message)) AS event_errors,
--     (SELECT pg_catalog.count(*) FROM public.email_suppressions AS s
--       WHERE public.mail_suppression_key(s.email) IS NOT NULL
--         AND s.email IS DISTINCT FROM public.mail_suppression_key(s.email)) AS readable_mismatches,
--     (SELECT pg_catalog.count(*) FROM public.email_suppressions AS s
--       WHERE public.mail_suppression_key(s.email) IS NULL) AS unreadable,
--     (SELECT pg_catalog.count(*) FROM public.email_suppressions AS s
--       WHERE s.reason IS DISTINCT FROM private.mail_reason_tokens(s.reason)) AS suppression_reasons;
--
-- Locks: REVOKE and GRANT change the catalog entries of the two tables (no
-- table lock that blocks a read). The data step takes ROW EXCLUSIVE on
-- public.email_events, public.email_send_logs and public.email_suppressions,
-- and the row locks above, never waiting for one (SKIP LOCKED).
--
-- Recovery. This file has committed when this read-only check is true
-- (false, never an error, before it has):
--   SELECT pg_catalog.to_regprocedure('private.mail_addresses_scrub(integer, integer)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261218010100.
--
-- Down, an operator's last resort: emptied addresses, merged suppressions
-- and reasons cut to tokens do not come back, by design. To give the
-- service key its three writes again, and nothing it did not hold before
-- this file (the older build's webhook then stores inbound mail again,
-- except a replay mapped to another organization, which the trigger of
-- 20261218010000 refuses: 503; and it writes a suppression under the
-- organization a payload names, for an event no record carries, as before
-- this pull request; the trigger of 20261218010000 still drops its event
-- insert):
--   BEGIN;
--   GRANT INSERT, UPDATE, DELETE ON TABLE public.email_suppressions, public.email_events TO service_role;
--   DROP FUNCTION private.mail_addresses_scrub(integer, integer);
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE ALL ON TABLE public.email_suppressions FROM service_role;
GRANT SELECT ON TABLE public.email_suppressions TO service_role;
REVOKE ALL ON TABLE public.email_events FROM service_role;
GRANT SELECT ON TABLE public.email_events TO service_role;

CREATE FUNCTION private.mail_addresses_scrub(p_rows INTEGER, p_seconds INTEGER)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_rows INTEGER := GREATEST(COALESCE(p_rows, 500), 1);
  v_until TIMESTAMPTZ := pg_catalog.clock_timestamp()
    + pg_catalog.make_interval(secs => GREATEST(COALESCE(p_seconds, 15), 1));
  v_last UUID;
  v_ids UUID[];
  v_done INTEGER;
  v_events BIGINT := 0;
  v_test_sends BIGINT := 0;
  v_event_errors BIGINT := 0;
  v_locked BIGINT := 0;
  v_failed BIGINT := 0;
  v_sqlstate TEXT;
  v_timed_out BOOLEAN := false;
  v_others BIGINT;
  v_rewritten BIGINT := 0;
  v_merged BIGINT := 0;
  v_left BIGINT := 0;
  v_batch_rewritten BIGINT;
  v_batch_merged BIGINT;
  v_batch_left BIGINT;
  v_key TEXT;
  v_suppression RECORD;
BEGIN
  v_last := NULL;
  LOOP
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT e.id
          FROM public.email_events AS e
         WHERE (v_last IS NULL OR e.id > v_last)
           AND (e.recipient_email IS NOT NULL
             OR e.raw_event <> '{}'::JSONB
             OR e.click_url IS NOT NULL
             OR e.user_agent IS NOT NULL
             OR e.ip_address IS NOT NULL
             OR e.campaign_id IS NOT NULL
             OR e.bounce_type NOT IN ('Permanent', 'Transient', 'Temporary', 'Undetermined')
             OR e.bounce_reason IS DISTINCT FROM private.mail_reason_tokens(e.bounce_reason))
         ORDER BY e.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_events AS e
         SET recipient_email = NULL
       WHERE e.id IN (
         SELECT y.id FROM public.email_events AS y
          WHERE y.id = ANY (v_ids)
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_events := v_events + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT l.id
          FROM public.email_send_logs AS l
         WHERE (v_last IS NULL OR l.id > v_last)
           AND l.purpose IS NULL
           AND l.metadata->>'source' IN ('admin_test_send', 'email_studio_template_test_send')
           AND (l.metadata ? 'toEmail' OR l.metadata ? 'fromEmail')
         ORDER BY l.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_send_logs AS l
         SET metadata = l.metadata - 'toEmail' - 'fromEmail'
       WHERE l.id IN (
         SELECT y.id FROM public.email_send_logs AS y
          WHERE y.id = ANY (v_ids)
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_test_sends := v_test_sends + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT l.id
          FROM public.email_send_logs AS l
         WHERE (v_last IS NULL OR l.id > v_last)
           AND l.error_code IN ('email.bounced', 'email.complained', 'email.suppressed')
           AND l.error_message IS DISTINCT FROM private.mail_reason_tokens(l.error_message)
         ORDER BY l.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      UPDATE public.email_send_logs AS l
         SET error_message = private.mail_reason_tokens(l.error_message)
       WHERE l.id IN (
         SELECT y.id FROM public.email_send_logs AS y
          WHERE y.id = ANY (v_ids)
            FOR UPDATE SKIP LOCKED
       );
      GET DIAGNOSTICS v_done = ROW_COUNT;
      v_event_errors := v_event_errors + v_done;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  v_last := NULL;
  LOOP
    EXIT WHEN v_timed_out;
    IF pg_catalog.clock_timestamp() >= v_until THEN
      v_timed_out := true;
      EXIT;
    END IF;
    SELECT pg_catalog.array_agg(x.id ORDER BY x.id) INTO v_ids
      FROM (
        SELECT s.id
          FROM public.email_suppressions AS s
          CROSS JOIN LATERAL (SELECT public.mail_suppression_key(s.email) AS key) AS k
         WHERE (v_last IS NULL OR s.id > v_last)
           AND ((k.key IS NOT NULL AND s.email IS DISTINCT FROM k.key)
             OR s.reason IS DISTINCT FROM private.mail_reason_tokens(s.reason))
         ORDER BY s.id
         LIMIT v_rows
      ) AS x;
    EXIT WHEN v_ids IS NULL;
    v_last := v_ids[pg_catalog.cardinality(v_ids)];
    BEGIN
      v_done := 0;
      v_batch_rewritten := 0;
      v_batch_merged := 0;
      v_batch_left := 0;
      FOR v_suppression IN
        SELECT s.id, s.tenant_id, s.email, s.suppression_type
          FROM public.email_suppressions AS s
         WHERE s.id = ANY (v_ids)
         ORDER BY s.id
           FOR UPDATE SKIP LOCKED
      LOOP
        v_done := v_done + 1;
        v_key := public.mail_suppression_key(v_suppression.email);
        IF v_key IS NULL THEN
          UPDATE public.email_suppressions AS s
             SET reason = private.mail_reason_tokens(s.reason)
           WHERE s.id = v_suppression.id;
          v_batch_left := v_batch_left + 1;
        ELSIF EXISTS (
          SELECT 1 FROM public.email_suppressions AS o
           WHERE o.tenant_id = v_suppression.tenant_id
             AND o.email = v_key
             AND o.suppression_type = v_suppression.suppression_type
             AND o.id <> v_suppression.id
        ) THEN
          DELETE FROM public.email_suppressions AS s
           WHERE s.id = v_suppression.id;
          v_batch_merged := v_batch_merged + 1;
        ELSE
          UPDATE public.email_suppressions AS s
             SET email = v_key,
                 reason = private.mail_reason_tokens(s.reason)
           WHERE s.id = v_suppression.id;
          v_batch_rewritten := v_batch_rewritten + 1;
        END IF;
      END LOOP;
      v_rewritten := v_rewritten + v_batch_rewritten;
      v_merged := v_merged + v_batch_merged;
      v_left := v_left + v_batch_left;
      v_locked := v_locked + pg_catalog.cardinality(v_ids) - v_done;
    EXCEPTION
      WHEN OTHERS OR query_canceled THEN
        v_failed := v_failed + pg_catalog.cardinality(v_ids);
        v_sqlstate := SQLSTATE;
    END;
  END LOOP;

  IF NOT v_timed_out THEN
    SELECT pg_catalog.count(*) INTO v_others
      FROM public.email_send_logs AS x
     WHERE x.purpose IS NULL
       AND pg_catalog.strpos(x.metadata::TEXT, '@') > 0;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'done', NOT v_timed_out AND v_locked = 0 AND v_failed = 0,
    'events', v_events,
    'test_sends', v_test_sends,
    'event_errors', v_event_errors,
    'suppressions_rewritten', v_rewritten,
    'suppressions_merged', v_merged,
    'suppressions_left', v_left,
    'locked', v_locked,
    'failed', v_failed,
    'sqlstate', v_sqlstate,
    'timed_out', v_timed_out,
    'others_left', v_others
  );
END;
$$;

ALTER FUNCTION private.mail_addresses_scrub(INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.mail_addresses_scrub(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  v_answer JSONB;
BEGIN
  v_answer := private.mail_addresses_scrub(500, 15);
  RAISE NOTICE 'mail address scrub: %', v_answer;
EXCEPTION
  WHEN OTHERS OR query_canceled OR assert_failure THEN
    RAISE NOTICE 'mail address scrub stopped with SQLSTATE %; rows may remain', SQLSTATE;
END;
$$;

COMMIT;
