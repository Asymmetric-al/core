-- LOCK-REVIEWED: issue=AL-3702 The nullable timestamp and the constant empty JSON object take ACCESS EXCLUSIVE only for catalog edits, with no scan or rewrite.
-- EXPAND-EXCEPTION: REVOKE removes the default grant on the private undo dependency. issue=AL-3702
-- AL-3702. A payout can still be on its way after its expected arrival date.
-- A good answer on either kind of page counts even if another payout fails or
-- the pass stops. The page holds the account lock. Save the request time per
-- open payout there, after copying its previous time onto a new paid revision.
-- Do not infer earlier observations. The next hourly pass supplies them.
--
-- Recovery. Failure rolls back the transaction. Check this before retrying.
-- SELECT to_regtype('private.undo_20270357366922_before_20270357366921') IS NOT NULL;
-- A second run fails on the existing domain (42710). Until evidence or a release
-- needs the new rule, undo with rollback_20270357366922_al3702_late_payouts.sql before 921.
-- After that, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE DOMAIN private.undo_20270357366922_before_20270357366921 AS private.undo_20270357366921_before_20270357366909;
REVOKE ALL ON DOMAIN private.undo_20270357366922_before_20270357366921 FROM PUBLIC;

ALTER TABLE private.settlement_accounts ADD COLUMN open_payout_reads JSONB NOT NULL DEFAULT '{}';
COMMENT ON COLUMN private.settlement_accounts.open_payout_reads IS
  'Latest request answered pending or in transit for each still-open payout ID (AL-3702).';

ALTER TABLE private.processor_payouts ADD COLUMN open_read_until TIMESTAMPTZ;
COMMENT ON COLUMN private.processor_payouts.open_read_until IS
  'Last request answered pending or in transit before this paid revision (AL-3702).';

-- Replace each fragment exactly once. Keep the signatures, owners and grants.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $$
DECLARE
  change RECORD;
  fragment TEXT[];
  v_definition TEXT;
BEGIN
  FOR change IN SELECT * FROM (VALUES
      ('tenant_guard.record_settlement_page(uuid,uuid,uuid,jsonb)', ARRAY[
        [$old$    v_state.unread_payouts := private.settlement_unread_payouts(v_state.id,$old$,
         $new$    SELECT (v_state.open_payout_reads - COALESCE(
             pg_catalog.array_agg(i.item ->> 'id') FILTER (
               WHERE i.item ->> 'status' NOT IN ('pending', 'in_transit')), '{}'::TEXT[]))
           || COALESCE(pg_catalog.jsonb_object_agg(i.item ->> 'id',
                GREATEST((v_state.open_payout_reads ->> (i.item ->> 'id'))::TIMESTAMPTZ,
                         v_state.last_read_at, v_state.last_page_at)) FILTER (
                  WHERE i.item ->> 'status' IN ('pending', 'in_transit')), '{}'::JSONB)
      INTO v_state.open_payout_reads
      FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
     WHERE NOT i.item ? 'unread';
    v_state.unread_payouts := private.settlement_unread_payouts(v_state.id,$new$],
        [$old$         unread_payouts = v_state.unread_payouts,$old$,
         $new$         unread_payouts = v_state.unread_payouts,
         open_payout_reads = v_state.open_payout_reads,$new$]
      ]),
      ('private.keep_processor_payouts(uuid,uuid,jsonb)', ARRAY[
        [$old$evidence_sha256, provider_request_id, recorded_at)$old$,
         $new$evidence_sha256, provider_request_id, recorded_at, open_read_until)$new$],
        [$old$i.destination, i.sha256, i.request_id, pg_catalog.clock_timestamp()$old$,
         $new$i.destination, i.sha256, i.request_id, pg_catalog.clock_timestamp(),
         CASE WHEN newest.status IN ('pending', 'in_transit') AND i.status = 'paid' THEN (
           SELECT (a.open_payout_reads ->> i.id)::TIMESTAMPTZ
             FROM private.settlement_accounts AS a
            WHERE a.id = p_account_id AND a.tenant_id = p_tenant_id
         ) END$new$]
      ]),
      ('private.accounting_payout_days(private.processor_payouts,text,text,date)', ARRAY[
        [$old$d.left_early AND d.arrives_on < p_opening_date$old$,
         $new$d.left_early AND CASE
           -- With no paid report, carry a later failure from transit.
           -- A first report of failure cannot prove the bank never saw it.
           WHEN paid.revision IS NULL THEN CASE
             WHEN (p_payout).status IN ('failed', 'canceled') OR d.returned_early
               OR EXISTS (
                 SELECT 1 FROM private.settlement_accounts AS a
                  WHERE a.id = (p_payout).settlement_account_id
                    AND a.tenant_id = (p_payout).tenant_id
                    AND (a.open_payout_reads ->> (p_payout).payout_id)::TIMESTAMPTZ >= cut.opens_at)
             THEN FALSE END
           -- A standard payout has a bank day, so a paid report after UTC midnight can still fall on the previous local evening.
           -- Only a report before both midnights proves early arrival, while an instant payout has an actual expected time.
           WHEN paid.due >= p_opening_date THEN paid.recorded_at < cut.opens_at
             AND (paid.method = 'instant' OR paid.recorded_at < (paid.due::TIMESTAMP AT TIME ZONE 'UTC'))
           WHEN paid.recorded_at < cut.opens_at OR paid.revision = 1 THEN TRUE
           WHEN paid.open_read_until >= cut.opens_at THEN FALSE
           -- Allow one hourly poll and the five-minute safety lag after the
           -- expected day. A longer gap with no proof on either side stays unknown.
           WHEN paid.recorded_at <=
             ((paid.due + 1)::TIMESTAMP AT TIME ZONE p_opening_zone) + INTERVAL '65 minutes'
           THEN TRUE
         END$new$],
        [$old$FROM day AS d;$old$,
         $new$FROM day AS d
   CROSS JOIN (
     SELECT p_opening_date::TIMESTAMP AT TIME ZONE p_opening_zone AS opens_at
   ) AS cut
    LEFT JOIN LATERAL (
      SELECT p.revision, p.recorded_at, p.open_read_until, p.method,
             (p.arrival_date AT TIME ZONE CASE WHEN p.method = 'instant' THEN p_opening_zone ELSE 'UTC' END)::DATE AS due
        FROM private.processor_payouts AS p
       WHERE d.left_early AND p.settlement_account_id = (p_payout).settlement_account_id
         AND p.payout_id = (p_payout).payout_id AND p.revision <= (p_payout).revision
         AND p.status = 'paid'
       ORDER BY p.revision LIMIT 1
    ) AS paid ON TRUE;$new$],
        [$old$((p_payout).arrival_date AT TIME ZONE 'UTC')::DATE AS arrives_on$old$,
         $new$((p_payout).arrival_date AT TIME ZONE CASE WHEN (p_payout).method = 'instant' THEN p_opening_zone ELSE 'UTC' END)::DATE AS arrives_on$new$]
      ]),
      ('private.accounting_payouts_open(uuid,uuid,date,uuid[],uuid)', ARRAY[
        [$old$CASE WHEN d.left_before AND NOT s.early THEN
             CASE WHEN d.arrived_before THEN 'bank' ELSE 'payout_in_transit' END$old$,
         $new$CASE WHEN d.left_before AND s.early IS NOT TRUE THEN
             CASE WHEN d.arrived_before IS NULL THEN 'unknown'
                  WHEN d.arrived_before THEN 'bank' ELSE 'payout_in_transit' END$new$],
        [$old$d.arrived_on, d.arrived_before, h.left_on)$old$,
         $new$d.arrived_on, d.arrived_before, GREATEST(h.left_on, p_opening_date))$new$]
      ]),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', ARRAY[
        [$old$v_reason := CASE WHEN v_step.opening_role IS NOT NULL THEN 'payout_crosses_the_opening'$old$,
         $new$v_reason := CASE WHEN v_step.opening_role = 'unknown' THEN 'payout_arrival_unclear'
          WHEN v_step.opening_role IS NOT NULL THEN 'payout_crosses_the_opening'$new$],
        [$old$(p.arrival_date AT TIME ZONE 'UTC')::DATE AS arrival_date$old$,
         $new$(p.arrival_date AT TIME ZONE CASE WHEN p.method = 'instant'
             THEN private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, opening_date)
             ELSE 'UTC' END)::DATE AS arrival_date$new$]
      ]),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', ARRAY[
        [$old$v_day := GREATEST(v_own_day, v_day);$old$,
         $new$v_day := GREATEST(v_own_day, v_day, v_books.opening_date);$new$],
        [$old$(v_payout.arrival_date AT TIME ZONE 'UTC')::DATE END$old$,
         $new$(v_payout.arrival_date AT TIME ZONE CASE WHEN v_payout.method = 'instant' THEN v_books.opening_zone ELSE 'UTC' END)::DATE END$new$]
      ]),
      ('private.native_opening_at_processor(uuid,uuid,date)', ARRAY[
        [$old$v_payouts BIGINT;$old$,
         $new$v_payouts BIGINT;
  v_unclear BIGINT;$new$],
        [$old$SELECT COALESCE(pg_catalog.sum((n.payout).amount), 0), pg_catalog.count(*)
      INTO v_on_its_way, v_payouts$old$,
         $new$SELECT COALESCE(pg_catalog.sum((n.payout).amount), 0), pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE d.arrived_before IS NULL)
      INTO v_on_its_way, v_payouts, v_unclear$new$],
        [$old$AND d.left_before AND NOT d.arrived_before AND NOT d.returned_before;$old$,
         $new$AND d.left_before AND d.arrived_before IS NOT TRUE AND NOT d.returned_before;

    IF v_unclear > 0 THEN
      -- Older readers must not compare a partial transit amount.
      RETURN pg_catalog.jsonb_build_object(
        'read', FALSE, 'amount', v_amount, 'undecided', v_undecided,
        'on_its_way', NULL, 'payouts', NULL, 'unclear_payouts', v_unclear);
    END IF;$new$]
      ]),
      ('private.close_payouts(uuid,uuid,bigint,date)', ARRAY[
        [$old$(t.told ->> 'read')::BOOLEAN IS FALSE AS unread,$old$,
         $new$(t.told ->> 'read')::BOOLEAN IS FALSE AND NOT t.told ? 'unclear_payouts' AS unread,
           CASE WHEN r.role = 'payout_in_transit' THEN (t.told ->> 'unclear_payouts')::BIGINT END AS unclear,
           (t.told ->> 'amount')::BIGINT AS at_processor,$new$],
        [$old$SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.amount, 'usd', h.role,$old$,
         $new$SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.at_processor, 'usd', h.role,
           'payout_arrival_unclear', NULL, NULL, NULL, NULL, NULL
      FROM held AS h WHERE h.unclear > 0
    UNION ALL
    SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.amount, 'usd', h.role,$new$],
        [$old$WHERE CASE WHEN h.unread THEN$old$,
         $new$WHERE h.unclear IS NULL AND CASE WHEN h.unread THEN$new$],
        [$old$WHEN s.kind = 'processor_cost' THEN ($old$,
         $new$WHEN s.state = 'payout_arrival_unclear' THEN
                        pg_catalog.jsonb_build_object('unclear_payouts',
                          (SELECT h.unclear FROM held AS h WHERE h.role = 'payout_in_transit'))
                      WHEN s.kind = 'processor_cost' THEN ($new$]
      ])
    ) AS changes(target, fragments)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);
    FOREACH fragment SLICE 1 IN ARRAY change.fragments LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, fragment[1], ''))
           <> pg_catalog.length(fragment[1]) THEN
        RAISE EXCEPTION 'unexpected definition of %', change.target;
      END IF;
      v_definition := pg_catalog.replace(v_definition, fragment[1], fragment[2]);
    END LOOP;
    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
