-- Rollback of 20270357366922_al3702_late_payouts.sql. Operator use only, before undoing 921.
-- Never lose evidence or invalidate releases that need the new rule.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.processor_payouts, private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.processor_payouts WHERE open_read_until IS NOT NULL)
     OR EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
         JOIN private.processor_payouts AS p
           ON p.settlement_account_id = i.settlement_account_id AND p.payout_id = i.payout_id
          AND p.revision = i.source_revision
         JOIN private.accounting_native_preparations AS b
           ON b.tenant_id = i.tenant_id AND b.legal_entity_id = i.legal_entity_id
        WHERE i.source_event IN ('payout_arrived', 'payout_returned')
          AND i.payout_intent_id IS NULL
          AND (p.method = 'instant' OR (p.arrival_date AT TIME ZONE 'UTC')::DATE < b.opening_date)) THEN
    RAISE EXCEPTION 'a payout needs the opening evidence, repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

-- Replace each fragment exactly once. Keep the signatures, owners and grants.
DO $$
DECLARE
  change RECORD;
  fragment TEXT[];
  v_definition TEXT;
BEGIN
  FOR change IN SELECT * FROM (VALUES
      ('private.settlement_unread_payouts(uuid,jsonb,jsonb,jsonb,timestamp with time zone)', ARRAY[
                [$old$'class', a.class, 'since', COALESCE(same.entry -> 'since', pg_catalog.to_jsonb(p_asked)),
               'open_until', COALESCE(p_unread -> a.payout_id -> 'open_until', (
                 SELECT pg_catalog.to_jsonb(LEAST(s.payouts_complete_until, p_asked,
                          (p_unread -> a.payout_id ->> 'since')::TIMESTAMPTZ))
                   FROM private.settlement_accounts AS s
                  WHERE s.id = p_account_id AND s.payouts_complete_until IS NOT NULL)),$old$,
         $new$'class', a.class, 'since', COALESCE(same.entry -> 'since', pg_catalog.to_jsonb(p_asked)),$new$]
      ]),
      ('private.keep_processor_payouts(uuid,uuid,jsonb)', ARRAY[
                [$old$evidence_sha256, provider_request_id, recorded_at, open_read_until)$old$,
         $new$evidence_sha256, provider_request_id, recorded_at)$new$],
                [$old$i.destination, i.sha256, i.request_id, pg_catalog.clock_timestamp(),
         CASE WHEN newest.status IN ('pending', 'in_transit') AND i.status = 'paid' THEN (
           SELECT CASE WHEN a.unread_payouts -> i.id ? 'open_until'
                    THEN (a.unread_payouts -> i.id ->> 'open_until')::TIMESTAMPTZ
                    WHEN a.payouts_complete_until IS NOT NULL THEN
                      LEAST(a.payouts_complete_until, (a.unread_payouts -> i.id ->> 'since')::TIMESTAMPTZ)
                  END
             FROM private.settlement_accounts AS a
            WHERE a.id = p_account_id AND a.tenant_id = p_tenant_id
         ) END$old$,
         $new$i.destination, i.sha256, i.request_id, pg_catalog.clock_timestamp()$new$]
      ]),
      ('private.accounting_payout_days(private.processor_payouts,text,text,date)', ARRAY[
                [$old$d.left_early AND CASE
           -- With no paid report, carry a later failure from transit.
           -- A first report of failure cannot prove the bank never saw it.
           WHEN paid.revision IS NULL THEN CASE
             WHEN (p_payout).status IN ('failed', 'canceled') OR d.returned_early
               OR (p_payout).recorded_at >= cut.opens_at
               OR EXISTS (
                 SELECT 1 FROM private.settlement_accounts AS a
                  WHERE a.id = (p_payout).settlement_account_id
                    AND a.tenant_id = (p_payout).tenant_id
                    AND CASE WHEN a.unread_payouts -> (p_payout).payout_id ? 'open_until'
                          THEN (a.unread_payouts -> (p_payout).payout_id ->> 'open_until')::TIMESTAMPTZ
                          WHEN a.payouts_complete_until IS NOT NULL THEN
                            LEAST(a.payouts_complete_until, (a.unread_payouts -> (p_payout).payout_id ->> 'since')::TIMESTAMPTZ)
                        END >= cut.opens_at)
             THEN FALSE END
           WHEN paid.recorded_at < cut.opens_at THEN TRUE
           WHEN paid.due >= p_opening_date THEN FALSE
           -- A paid history imported later keeps its Stripe day. Otherwise a
           -- positive observation of the open payout at the cutoff takes priority.
           WHEN paid.revision = 1 THEN TRUE
           WHEN paid.open_read_until >= cut.opens_at OR EXISTS (
             SELECT 1 FROM private.processor_payouts AS o
              WHERE o.settlement_account_id = (p_payout).settlement_account_id
                AND o.payout_id = (p_payout).payout_id AND o.revision < paid.revision
                AND o.status IN ('pending', 'in_transit') AND o.recorded_at >= cut.opens_at
           ) THEN FALSE
           -- Allow one hourly poll and the five-minute safety lag after the
           -- expected day. A longer gap with no proof on either side stays unknown.
           WHEN paid.recorded_at <=
             ((paid.due + 1)::TIMESTAMP AT TIME ZONE p_opening_zone) + INTERVAL '65 minutes'
           THEN TRUE
         END$old$,
         $new$d.left_early AND d.arrives_on < p_opening_date$new$],
                [$old$FROM day AS d
   CROSS JOIN (
     SELECT p_opening_date::TIMESTAMP AT TIME ZONE p_opening_zone AS opens_at
   ) AS cut
    LEFT JOIN LATERAL (
      SELECT p.revision, p.recorded_at, p.open_read_until,
             (p.arrival_date AT TIME ZONE CASE WHEN p.method = 'instant' THEN p_opening_zone ELSE 'UTC' END)::DATE AS due
        FROM private.processor_payouts AS p
       WHERE d.left_early AND p.settlement_account_id = (p_payout).settlement_account_id
         AND p.payout_id = (p_payout).payout_id AND p.revision <= (p_payout).revision
         AND p.status = 'paid'
       ORDER BY p.revision LIMIT 1
    ) AS paid ON TRUE;$old$,
         $new$FROM day AS d;$new$],
                [$old$((p_payout).arrival_date AT TIME ZONE CASE WHEN (p_payout).method = 'instant' THEN p_opening_zone ELSE 'UTC' END)::DATE AS arrives_on$old$,
         $new$((p_payout).arrival_date AT TIME ZONE 'UTC')::DATE AS arrives_on$new$]
      ]),
      ('private.accounting_payouts_open(uuid,uuid,date,uuid[],uuid)', ARRAY[
                [$old$CASE WHEN d.left_before AND s.early IS NOT TRUE THEN
             CASE WHEN d.arrived_before IS NULL THEN 'unknown'
                  WHEN d.arrived_before THEN 'bank' ELSE 'payout_in_transit' END$old$,
         $new$CASE WHEN d.left_before AND NOT s.early THEN
             CASE WHEN d.arrived_before THEN 'bank' ELSE 'payout_in_transit' END$new$],
                [$old$d.arrived_on, d.arrived_before, GREATEST(h.left_on, p_opening_date))$old$,
         $new$d.arrived_on, d.arrived_before, h.left_on)$new$]
      ]),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', ARRAY[
                [$old$v_reason := CASE WHEN v_step.opening_role = 'unknown' THEN 'payout_arrival_unclear'
          WHEN v_step.opening_role IS NOT NULL THEN 'payout_crosses_the_opening'$old$,
         $new$v_reason := CASE WHEN v_step.opening_role IS NOT NULL THEN 'payout_crosses_the_opening'$new$],
                [$old$(p.arrival_date AT TIME ZONE CASE WHEN p.method = 'instant'
             THEN private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, opening_date)
             ELSE 'UTC' END)::DATE AS arrival_date$old$,
         $new$(p.arrival_date AT TIME ZONE 'UTC')::DATE AS arrival_date$new$]
      ]),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', ARRAY[
                [$old$v_day := GREATEST(v_own_day, v_day, v_books.opening_date);$old$,
         $new$v_day := GREATEST(v_own_day, v_day);$new$],
                [$old$(v_payout.arrival_date AT TIME ZONE CASE WHEN v_payout.method = 'instant' THEN v_books.opening_zone ELSE 'UTC' END)::DATE END$old$,
         $new$(v_payout.arrival_date AT TIME ZONE 'UTC')::DATE END$new$]
      ]),
      ('private.native_opening_at_processor(uuid,uuid,date)', ARRAY[
                [$old$v_payouts BIGINT;
  v_unclear BIGINT;$old$,
         $new$v_payouts BIGINT;$new$],
                [$old$SELECT COALESCE(pg_catalog.sum((n.payout).amount), 0), pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE d.arrived_before IS NULL)
      INTO v_on_its_way, v_payouts, v_unclear$old$,
         $new$SELECT COALESCE(pg_catalog.sum((n.payout).amount), 0), pg_catalog.count(*)
      INTO v_on_its_way, v_payouts$new$],
                [$old$AND d.left_before AND d.arrived_before IS NOT TRUE AND NOT d.returned_before;

    IF v_unclear > 0 THEN
      -- Older readers must not compare a partial transit amount.
      RETURN pg_catalog.jsonb_build_object(
        'read', FALSE, 'amount', v_amount, 'undecided', v_undecided,
        'on_its_way', NULL, 'payouts', NULL, 'unclear_payouts', v_unclear);
    END IF;$old$,
         $new$AND d.left_before AND NOT d.arrived_before AND NOT d.returned_before;$new$]
      ]),
      ('private.close_payouts(uuid,uuid,bigint,date)', ARRAY[
                [$old$(t.told ->> 'read')::BOOLEAN IS FALSE AND NOT t.told ? 'unclear_payouts' AS unread,
           CASE WHEN r.role = 'payout_in_transit' THEN (t.told ->> 'unclear_payouts')::BIGINT END AS unclear,
           (t.told ->> 'amount')::BIGINT AS at_processor,$old$,
         $new$(t.told ->> 'read')::BOOLEAN IS FALSE AS unread,$new$],
                [$old$SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.at_processor, 'usd', h.role,
           'payout_arrival_unclear', NULL, NULL, NULL, NULL, NULL
      FROM held AS h WHERE h.unclear > 0
    UNION ALL
    SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.amount, 'usd', h.role,$old$,
         $new$SELECT 2, 'opening', h.id::TEXT, h.entry_date, NULL, h.amount, 'usd', h.role,$new$],
                [$old$WHERE h.unclear IS NULL AND CASE WHEN h.unread THEN$old$,
         $new$WHERE CASE WHEN h.unread THEN$new$],
                [$old$WHEN s.state = 'payout_arrival_unclear' THEN
                        pg_catalog.jsonb_build_object('unclear_payouts',
                          (SELECT h.unclear FROM held AS h WHERE h.role = 'payout_in_transit'))
                      WHEN s.kind = 'processor_cost' THEN ($old$,
         $new$WHEN s.kind = 'processor_cost' THEN ($new$]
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
    EXECUTE v_definition;
  END LOOP;
END;
$$;

ALTER TABLE private.processor_payouts DROP COLUMN open_read_until;
DROP DOMAIN private.undo_20270357366922_before_20270357366921;

COMMIT;
