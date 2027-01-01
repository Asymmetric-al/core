-- Rollback of 20270358100000_al3702_disputes_at_the_opening.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while an admitted gift or an entry exists. From the functions that the migration changed in
-- named places it takes only the lines that the migration added, and stops when it doesn't find
-- them. The functions that it replaced get their older text back.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts or entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 0,
       $new$           COALESCE(w.recorded_at, s.recorded_at),
           -- A corrected day learned after approval cannot move the end into the opening
           -- that still carries the receivable. Keep the applied day in that case.
           CASE WHEN (s.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
                     AND EXISTS (SELECT 1 FROM carried AS c
                                  WHERE c.gift_dispute_id = s.gift_dispute_id AND c.step = s.step - 1)
                THEN s.applied_happened_at ELSE s.happened_at END,
           COALESCE(w.last_number, 0),
$new$,
       $old$           COALESCE(w.recorded_at, s.recorded_at), s.happened_at, COALESCE(w.last_number, 0),
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $new$        AND (a.entry_kind = 'dispute_lost_more'
             AND k.recorded_at < p_approved_at
             AND (k.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) IS NOT TRUE
$new$,
       $old$        -- A dispute that was called off before the opening left nothing there. What came after
        -- it begins anew. So does what a lost dispute took later: the opening has the gift
        -- without what the loss took.
        AND ((k.kind = 'called_off' OR a.entry_kind = 'dispute_lost_more')
             AND k.recorded_at < p_approved_at
             AND (k.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) IS NOT TRUE
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 2,
       $new$          FROM pg_catalog.jsonb_each_text(
                 CASE WHEN a.ends_the_opening AND k.kind IN ('won', 'called_off')
                   THEN private.accounting_opening_dispute_shares(
                     p_tenant_id, p_legal_entity_id, a.gift_id, p_opening_date, a.carried_total,
                     k.line_shares)
                   ELSE k.line_shares END) AS c(line_id, cents)
$new$,
       $old$          FROM pg_catalog.jsonb_each_text(k.line_shares) AS c(line_id, cents)
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 3,
       $new$     SELECT CASE WHEN a.ends_the_opening THEN GREATEST(k.amount_cents, h.amount)
              ELSE k.amount_cents END AS disputed,$new$,
       $old$     SELECT k.amount_cents AS disputed,$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 4,
       $new$           'before_event', CASE WHEN b.before_id IS NOT NULL THEN a.kind_before END,
           -- What the opening holds of it, which this step ends.
           'opening', CASE WHEN a.ends_the_opening THEN CASE a.entry_kind
             WHEN 'dispute_won_after_loss' THEN '[]'::JSONB ELSE a.carried_held END END,
$new$,
       $old$           'before_event', CASE WHEN b.before_id IS NOT NULL THEN a.kind_before END,
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 5,
       $new$                ELSE COALESCE((
$new$,
       $old$                -- A step has the provider's own time already.
                WHEN f.step IS NOT NULL THEN FALSE
                ELSE COALESCE((
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 6,
       $new$           CASE WHEN f.step IS NOT NULL THEN f.step_held
                WHEN f.recorded_at >= p_approved_at THEN FALSE
$new$,
       $old$           CASE WHEN f.recorded_at >= p_approved_at THEN FALSE
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 7,
       $new$     -- The way a dispute that was opened without shares ended took nothing either, nor did that
     -- of one that began before the opening and that no line of it holds.
     WHERE q.ends_the_opening
        OR (q.entry_kind IN ('dispute_won', 'dispute_called_off')
            AND (NOT q.shared OR q.held_before)) IS NOT TRUE
$new$,
       $old$     -- The way a dispute that was opened without shares ended took nothing either.
     WHERE (q.entry_kind IN ('dispute_won', 'dispute_called_off') AND NOT q.shared) IS NOT TRUE
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 8,
       $new$                            ORDER BY f.last_number, f.recorded_at, f.id) END AS written_in_turn,
                   c.step AS carried_step, c.total AS carried_total, c.held AS carried_held,
                   CASE WHEN f.step IS NULL THEN NULL
                        WHEN c.step >= f.step THEN TRUE
                        WHEN GREATEST(f.recorded_at, f.accepted_at) >= p_approved_at THEN FALSE
                        WHEN (f.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
                          THEN TRUE
                        ELSE (
                          SELECT private.gift_dispute_over_before(
                                   d, f.step, p_opening_date, v_opening_zone, p_approved_at)
                            FROM public.gift_disputes AS d
                           WHERE d.tenant_id = p_tenant_id AND d.id = f.dispute_id)
                   END AS step_held
              FROM found AS f
              LEFT JOIN carried AS c ON c.gift_dispute_id = f.dispute_id
$new$,
       $old$                            ORDER BY f.last_number, f.recorded_at, f.id) END AS written_in_turn
              FROM found AS f
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 9,
       $new$        SELECT p.*,
               pg_catalog.lag(p.step_held) OVER steps AS held_before,
               -- The first step after what the opening holds: the end of a dispute that was open
               -- then, or a win after a loss that lowered its net assets.
               COALESCE(CASE p.entry_kind
                 WHEN 'dispute_opened' THEN FALSE
                 WHEN 'dispute_won_after_loss' THEN
                   p.one_entry IS NOT NULL
                   AND pg_catalog.lag(p.entry_kind) OVER steps = 'dispute_lost'
                   AND pg_catalog.lag(p.step_held) OVER steps
                 ELSE p.carried_step = p.step - 1 END, FALSE) AS ends_the_opening,
               pg_catalog.min(p.written_in_turn) OVER (
                 steps ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS placed_at,
$new$,
       $old$        SELECT p.*,
               pg_catalog.min(p.written_in_turn) OVER (
                 steps ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS placed_at,
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 10,
       $new$             ELSE q.cents_before > 0 AND q.shared_before END
             AND q.held_before IS NOT TRUE AS follows,
           CASE WHEN q.step IS NULL OR q.ends_the_opening THEN NULL
$new$,
       $old$             ELSE q.cents_before > 0 AND q.shared_before END AS follows,
           CASE WHEN q.step IS NULL THEN NULL
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 11,
       $new$  ), carried AS MATERIALIZED (
    -- What the opening holds for a dispute that was open then, with the step that opened it.
    SELECT o.gift_dispute_id, o.step, pg_catalog.sum(o.amount)::BIGINT AS total,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'fund_id', o.fund_id, 'amount', o.amount, 'restricted', o.restricted)
             ORDER BY o.fund_id) AS held
      FROM (
        SELECT g.donation_id FROM public.posted_gifts AS g
         WHERE g.tenant_id = p_tenant_id
           AND g.id = p_posted_gift_id
           AND EXISTS (
             SELECT 1 FROM public.gift_disputes AS d
              WHERE d.tenant_id = g.tenant_id AND d.donation_id = g.donation_id)
         UNION ALL
        SELECT NULL
         WHERE p_posted_gift_id IS NULL
           AND EXISTS (
             SELECT 1 FROM private.gift_dispute_steps AS s WHERE s.tenant_id = p_tenant_id)
      ) AS w
     CROSS JOIN LATERAL private.accounting_opening_disputes(
       p_tenant_id, p_legal_entity_id, w.donation_id) AS o
     GROUP BY o.gift_dispute_id, o.step
  ), found AS (
    SELECT private.accounting_refund_fact_id(
$new$,
       $old$  ), found AS (
    SELECT private.accounting_refund_fact_id(
$old$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 1,
       $new$    held := '[]';

    IF v_event = 'dispute_lost' AND v_change ->> 'opening' IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(o.owed OPERATOR(pg_catalog.-) 'restricted' ORDER BY o.place)
        INTO held
        FROM pg_catalog.jsonb_array_elements(v_change -> 'opening')
               WITH ORDINALITY AS o(owed, place);
    ELSIF v_event = 'dispute_lost' AND$new$,
       $old$    held := '[]';

    IF v_event = 'dispute_lost' AND$old$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 2,
       $new$    parts := CASE
      WHEN v_change ->> 'opening' IS NOT NULL THEN private.accounting_opening_dispute_parts(
        p_tenant_id, p_posted_gift_id, v_event, v_change -> 'lines', p_gift_lines,
        v_change -> 'opening', p_dispute_role, p_undecided, v_unposted)
$new$,
       $old$    parts := CASE
$old$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 3,
       $new$             'before_event', f.dispute -> 'before_event',
             'opening', f.dispute -> 'opening',
$new$,
       $old$             'before_event', f.dispute -> 'before_event',
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $new$                   WHERE b.intent -> 'refund_id' = v_item -> 'before_id')))
              || CASE WHEN (v_item ->> 'ends_the_opening')::BOOLEAN
                   THEN pg_catalog.jsonb_build_object('opening_sha256', v_opening_sha256)
                   ELSE '{}'::JSONB END,
$new$,
       $old$                   WHERE b.intent -> 'refund_id' = v_item -> 'before_id'))),
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $new$      'before_id', CASE WHEN v_fact.dispute IS NOT NULL THEN v_before END,
      'ends_the_opening', v_fact.dispute ->> 'opening' IS NOT NULL,
$new$,
       $old$      'before_id', CASE WHEN v_fact.dispute IS NOT NULL THEN v_before END,
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 3,
       $new$               || CASE WHEN v_turn -> 'parts' @> '[{"moves_to": {}}]' THEN
                    pg_catalog.jsonb_build_object('moves', (
                      SELECT pg_catalog.jsonb_agg(
                               pg_catalog.jsonb_build_object(
                                 'from_fund_id', m.from_fund_id, 'from_fund_name', a.name,
                                 'fund_id', m.fund_id, 'fund_name', b.name,
                                 'amount', m.amount)
                               ORDER BY m.place)
                        FROM (
                          SELECT p.part ->> 'fund_id' AS from_fund_id,
                                 p.part #>> '{moves_to,fund_id}' AS fund_id,
                                 pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount,
                                 pg_catalog.min(p.place) AS place
                            FROM pg_catalog.jsonb_array_elements(v_turn -> 'parts')
                                   WITH ORDINALITY AS p(part, place)
                           WHERE p.part ->> 'moves_to' IS NOT NULL
                           GROUP BY 1, 2
                        ) AS m
                        LEFT JOIN public.funds AS a
                          ON a.tenant_id = p_tenant_id AND a.id = m.from_fund_id::UUID
                         AND a.missionary_id IS NULL AND a.fund_kind <> 'missionary'
                        LEFT JOIN public.funds AS b
                          ON b.tenant_id = p_tenant_id AND b.id = m.fund_id::UUID
                         AND b.missionary_id IS NULL AND b.fund_kind <> 'missionary'))
                    ELSE '{}'::JSONB END
               || CASE WHEN v_fact.event = 'dispute_lost_more'$new$,
       $old$               || CASE WHEN v_fact.event = 'dispute_lost_more'$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 4,
       $new$         WHERE p.part ->> 'donor_restriction' = 'with_donor_restrictions'
            OR p.part #>> '{moves_to,free}' = 'false'
      ) THEN
$new$,
       $old$         WHERE p.part ->> 'donor_restriction' = 'with_donor_restrictions'
      ) THEN
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 5,
       $new$               WHERE t.turn ->> 'refund_id' = v_before::TEXT) THEN
        v_reason := 'dispute_step_first';
      ELSIF v_known ->> 'waits_for' IS NOT NULL AND (
              v_fact.event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
              -- The terms say where money goes that comes back to a gift of the opening.
              OR v_fact.dispute ->> 'opening' IS NOT NULL AND (
                v_turn IS NULL
                OR v_fact.event = 'dispute_won_after_loss'
                OR v_turn -> 'parts' @> '[{"moves_to": {}}]')) THEN
$new$,
       $old$               WHERE t.turn ->> 'refund_id' = v_before::TEXT) THEN
        SELECT CASE WHEN r.in_the_opening THEN 'dispute_open_at_the_opening'
                    ELSE 'dispute_step_first' END
          INTO v_reason
          FROM private.accounting_refund_facts(
            p_tenant_id, p_legal_entity_id, opening_date, approved_at, ARRAY[v_before], NULL,
            v_fact.posted_gift_id) AS r;
      ELSIF v_fact.event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
            AND v_known ->> 'waits_for' IS NOT NULL THEN
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 6,
       $new$    ELSIF v_gift.id IS NULL AND v_fact.dispute ->> 'opening' IS NULL
          AND NOT private.accounting_opening_covers_gift(
$new$,
       $old$    ELSIF v_gift.id IS NULL AND NOT private.accounting_opening_covers_gift(
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 7,
       $new$  SELECT p.preparation, p.opening_date, d.decided_at, p.content_sha256
    INTO native_preparation, opening_date, approved_at, v_opening_sha256
$new$,
       $old$  SELECT p.preparation, p.opening_date, d.decided_at
    INTO native_preparation, opening_date, approved_at
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 8,
       $new$  v_dispute_role TEXT;
  v_opening_sha256 TEXT;
$new$,
       $old$  v_dispute_role TEXT;
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 1,
       $new$      'step_before_sha256', p_facts -> 'step_before_sha256'
    ) || CASE WHEN p_facts ->> 'opening_sha256' IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('opening_sha256', p_facts -> 'opening_sha256') END,
$new$,
       $old$      'step_before_sha256', p_facts -> 'step_before_sha256'
    ),
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 2,
       $new$      FROM cash AS c CROSS JOIN empty AS n
     UNION ALL
    SELECT 4, 2 * m.place + (s.side = 'to')::INTEGER, s.side = 'from', m.cents,
           pg_catalog.jsonb_build_object(
             'fund_id', CASE s.side WHEN 'from' THEN m.from_fund_id ELSE m.fund_id END,
             'account_role', 'contribution_income',
             'activity', 'contribution',
             'purpose', m.purpose,
             'missionary_id', CASE s.side WHEN 'to' THEN m.missionary_id END,
             'donor_restriction', 'without_donor_restrictions',
             'support_condition', CASE m.purpose
               WHEN 'fee_cover' THEN 'not_applicable' ELSE 'unconditional' END),
           v_event || ':moved_' || s.side || ':' || m.place
      FROM moved AS m CROSS JOIN (VALUES ('from'), ('to')) AS s(side)
$new$,
       $old$      FROM cash AS c CROSS JOIN empty AS n
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 3,
       $new$           p.line OPERATOR(pg_catalog.-) ARRAY['posted_gift_line_id', 'moves_to'] AS line,
$new$,
       $old$           p.line OPERATOR(pg_catalog.-) 'posted_gift_line_id' AS line,
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 4,
       $new$  ), moved AS (
    -- The opening has this part of the gift in another Fund than the one it belongs to now. Its
    -- contribution goes there with the money.
    SELECT p.fund_id AS from_fund_id, p.line #>> '{moves_to,fund_id}' AS fund_id,
           p.line #>> '{moves_to,purpose}' AS purpose,
           p.line #>> '{moves_to,missionary_id}' AS missionary_id,
           pg_catalog.sum(p.cents) AS cents, pg_catalog.min(p.place) AS place
      FROM part AS p
     WHERE p.line ->> 'moves_to' IS NOT NULL
     GROUP BY 1, 2, 3, 4
  ), cash AS (
    SELECT f.fund_id, pg_catalog.sum(f.cents) AS cents, pg_catalog.min(f.place) AS place
      FROM (
        SELECT COALESCE(p.line #>> '{moves_to,fund_id}', p.fund_id) AS fund_id, p.cents, p.place
          FROM part AS p
$new$,
       $old$  ), cash AS (
    SELECT f.fund_id, pg_catalog.sum(f.cents) AS cents, pg_catalog.min(f.place) AS place
      FROM (
        SELECT p.fund_id, p.cents, p.place FROM part AS p
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 5,
       $new$      AND (NOT v_returns OR p_facts ->> 'step_before_sha256' IS NOT NULL
           OR p_facts ->> 'opening_sha256' IS NOT NULL)
      AND pg_catalog.num_nonnulls(
        p_facts ->> 'step_before_sha256', p_facts ->> 'opening_sha256') <= 1
$new$,
       $old$      AND (NOT v_returns OR p_facts ->> 'step_before_sha256' IS NOT NULL)
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 6,
       $new$                 ELSE l.line ->> 'account_role' = 'processor_dispute_receivable' END
           AND (l.line ->> 'moves_to' IS NULL
                OR (v_event IN ('dispute_won', 'dispute_called_off')
                    AND p_facts ->> 'opening_sha256' IS NOT NULL
                    AND (l.line #>> '{moves_to,free}')::BOOLEAN
                    AND l.line #>> '{moves_to,purpose}' IN ('gift', 'fee_cover')
                    AND l.line #>> '{moves_to,fund_id}' <> l.line ->> 'fund_id'))) IS TRUE), TRUE)
$new$,
       $old$                 ELSE l.line ->> 'account_role' = 'processor_dispute_receivable' END) IS TRUE), TRUE)
$old$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 7,
       $new$    -- A step that ends what the opening holds names the opening in place of a step before it.
    FROM pg_catalog.jsonb_each(
           p_facts OPERATOR(pg_catalog.-) 'taken_before' OPERATOR(pg_catalog.-) 'opening_sha256') AS f(name, value);
$new$,
       $old$    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'taken_before') AS f(name, value);
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 1,
       $new$    -- What the opening holds has no step to name: its amounts are proved by what stands below.
    AND CASE WHEN v_takes OR v_ends_the_opening THEN (p_intent).returns_intent_id IS NULL
$new$,
       $old$    AND CASE WHEN v_takes THEN (p_intent).returns_intent_id IS NULL
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 2,
       $new$    -- What goes to another Fund leaves the total of the contributions as it is.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id
         AND l.posting_intent_id = (p_intent).id
         AND l.account_role = 'contribution_income'
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_coverage_units AS u
            WHERE u.tenant_id = l.tenant_id
              AND u.posting_intent_id = l.posting_intent_id
              AND u.covered_by_ordinal = l.ordinal)
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)
    -- Per gift line exactly the shares of the step.
$new$,
       $old$    -- Per gift line exactly the shares of the step.
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 3,
       $new$                WHEN l.account_role = 'contribution_income' THEN
                  v_ends_the_opening
                  AND (p_intent).source_event IN ('dispute_won', 'dispute_called_off')
                WHEN l.account_role = 'processor_clearing' THEN
                  (p_intent).source_event = 'dispute_lost'
$new$,
       $old$                WHEN l.account_role = 'processor_clearing' THEN
                  (p_intent).source_event = 'dispute_lost'
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 4,
       $new$    -- A line that names a gift line is of the gift or, while the dispute is open, of the
    -- receivable. The money at the provider names none, nor does what a loss clears, nor the
    -- contribution that goes to another Fund with it.
$new$,
       $old$    -- A line that names a gift line is of the gift or, while the dispute is open, of the
    -- receivable. The money at the provider names none, nor does what a loss clears.
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 5,
       $new$        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND pg_catalog.jsonb_exists(v_intent -> 'follows', 'opening_sha256') = v_ends_the_opening
$new$,
       $old$        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 6,
       $new$        'step_before_sha256', v_before.intent_sha256)
        || CASE WHEN v_ends_the_opening
             THEN pg_catalog.jsonb_build_object('opening_sha256', v_books.content_sha256)
             ELSE '{}'::JSONB END,
$new$,
       $old$        'step_before_sha256', v_before.intent_sha256),
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 7,
       $new$    AND (v_gift.id IS NOT NULL OR v_ends_the_opening
         OR private.accounting_opening_covers_gift_stored(
$new$,
       $old$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 8,
       $new$      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

  v_ends_the_opening := v_fact.dispute ->> 'opening' IS NOT NULL;

$new$,
       $old$      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

$old$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 9,
       $new$  v_last RECORD;
  v_ends_the_opening BOOLEAN;
BEGIN
  SELECT p.preparation, p.opening_date, p.content_sha256, d.decided_at
$new$,
       $old$  v_last RECORD;
BEGIN
  SELECT p.preparation, p.opening_date, d.decided_at
$old$),
      ('private.accounting_refund_complete(private.accounting_posting_intents)', 1,
       $new$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift_stored(
$new$,
       $old$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
$old$),
      ('private.native_dispute_intent_holds(private.accounting_posting_intents)', 1,
       $new$           ELSE (p_intent).source_event IN ('dispute_opened', 'dispute_lost', 'dispute_lost_more')
                OR EXISTS (SELECT 1 FROM opening) END
     AND (NOT COALESCE((p_intent).intent_content::JSONB #>> '{follows,opening_sha256}' IS NOT NULL,
                       FALSE)
          OR EXISTS (SELECT 1 FROM opening));
$new$,
       $old$           ELSE TRUE END;
$old$),
      ('private.native_dispute_intent_holds(private.accounting_posting_intents)', 2,
       $new$  WITH opening AS MATERIALIZED (
    -- The opening that this step names, when it ends what that one holds.
    SELECT p.opening_date
      FROM private.accounting_entries AS e
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = e.tenant_id
       AND p.legal_entity_id = e.legal_entity_id
       AND p.preparation = e.native_preparation
     WHERE e.tenant_id = (p_intent).tenant_id
       AND e.legal_entity_id = (p_intent).legal_entity_id
       AND e.origin = 'opening'
       AND CASE WHEN (p_intent).intent_content IS JSON OBJECT
             THEN (p_intent).intent_content::JSONB #>> '{follows,opening_sha256}'
                    = p.content_sha256 END
  ), step AS (
    SELECT s.kind, CASE WHEN s.kind IN ('won', 'called_off') AND o.opening_date IS NOT NULL THEN
             private.accounting_opening_dispute_shares(
               (p_intent).tenant_id, (p_intent).legal_entity_id, (p_intent).posted_gift_id,
               o.opening_date, (
                 SELECT pg_catalog.sum(c.amount)::BIGINT
                   FROM private.accounting_opening_disputes(
                          (p_intent).tenant_id, (p_intent).legal_entity_id, d.donation_id) AS c
                  WHERE c.gift_dispute_id = d.id), s.line_shares)
             ELSE s.line_shares END AS line_shares,
           d.dispute_id
      FROM private.gift_dispute_steps AS s
      LEFT JOIN opening AS o ON TRUE
$new$,
       $old$  WITH step AS (
    SELECT s.kind, s.line_shares, d.dispute_id
      FROM private.gift_dispute_steps AS s
$old$),
      ('private.native_package_disputes(uuid,uuid,jsonb)', 1,
       $new$     -- Also one that was decided since: the provider held its money as that day began.
     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, a.opening_date) AS c
     WHERE c.currency = 'usd'
       AND c.gift_date < a.opening_date
$new$,
       $old$     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, 'infinity') AS c
     WHERE c.status = 'open'
       AND c.currency = 'usd'
       AND c.gift_date < a.opening_date
       AND c.opened_on < a.opening_date
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 1,
       $new$     WHERE d.unrecorded
    UNION ALL
    SELECT 2, NULL, 7, 'dispute_above_the_gift', NULL, a.beyond - a.carried, a.reference
      FROM above_the_gift AS a
     WHERE a.carried <> a.beyond
       AND NOT (a.carried = 0 AND a.explained)
    UNION ALL
$new$,
       $old$     WHERE d.unrecorded
    UNION ALL
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 2,
       $new$       (4, CASE
             WHEN c.only_says_why THEN NULL
             WHEN NOT c.old_books THEN CASE
$new$,
       $old$       (4, CASE
             WHEN NOT c.old_books THEN CASE
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 3,
       $new$             WHEN c.only_says_why THEN NULL
             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
$new$,
       $old$             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 4,
       $new$    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing,
           d.gift_id, d.beyond
      FROM private.native_package_disputes(p_tenant_id, p_legal_entity_id, p_answers) AS d
     WHERE p_disputes IS NULL
    UNION ALL
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing,
           d.gift_id, d.beyond
      FROM pg_catalog.jsonb_to_recordset(p_disputes) AS d(
             reference UUID, unrecorded BOOLEAN, shared_lines INTEGER[], fund_id UUID,
             without_program_fund BOOLEAN, missing BIGINT, gift_id UUID, beyond BIGINT)
  ), above_the_gift AS (
    -- What the provider holds beyond a gift is no balance of the gift. Someone owes it to the
    -- organization, or a person says why not.
    SELECT d.reference, d.beyond, COALESCE(pg_catalog.sum(l.balance), 0)::BIGINT AS carried,
           COALESCE(pg_catalog.bool_or(l.only_says_why), FALSE) AS explained
      FROM (SELECT DISTINCT o.reference, o.gift_id, o.beyond FROM dispute AS o
             WHERE o.beyond > 0) AS d
      LEFT JOIN line AS l
        ON l.account_role = 'other_asset'
       AND (l.gift_id IN (d.gift_id, d.reference)
            OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.reference::TEXT) > 0
            OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.gift_id::TEXT) > 0)
     GROUP BY d.reference, d.gift_id, d.beyond
  ), found AS (
$new$,
       $old$    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM private.native_package_disputes(p_tenant_id, p_legal_entity_id, p_answers) AS d
     WHERE p_disputes IS NULL
    UNION ALL
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM pg_catalog.jsonb_to_recordset(p_disputes) AS d(
             reference UUID, unrecorded BOOLEAN, shared_lines INTEGER[], fund_id UUID,
             without_program_fund BOOLEAN, missing BIGINT)
  ), found AS (
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 5,
       $new$           -- A line of 0.00 says why nothing is asked for beyond a gift.
           (l.account_role = 'other_asset'
            AND l.balance = 0
            AND COALESCE(l.closing_balance, 0) = 0
            AND l.reason IS NOT NULL
            AND pg_catalog.num_nonnulls(l.gift_id, l.gift_reference) > 0) IS TRUE AS only_says_why,
           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
$new$,
       $old$           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
$old$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 1,
       $new$         ) OR EXISTS (
           -- The new books can post an ordinary later step. They cannot use an earlier
           -- hold for a reopening, move an applied decision across the opening, or
           -- reinstate a loss that determined another dispute's share of the gift.
           SELECT 1
             FROM public.gift_disputes AS c
             JOIN public.donations AS d
               ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
             LEFT JOIN public.posted_gifts AS g
               ON g.tenant_id = c.tenant_id AND g.donation_id = c.donation_id
             JOIN private.gift_dispute_steps AS s
               ON s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(g.legal_entity_id, d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE
                WHEN s.after_close THEN (s.happened_at AT TIME ZONE v_zone)::DATE >= p_from
                WHEN s.kind NOT IN ('lost', 'won', 'won_after_loss') THEN FALSE
                WHEN (s.happened_at AT TIME ZONE v_zone)::DATE < p_from THEN
                  CASE WHEN EXISTS (
                    SELECT 1 FROM private.gift_dispute_date_checks AS q
                     WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id
                  ) THEN (
                    SELECT (CASE WHEN s.kind = 'lost' THEN t.lost_at ELSE t.changed_at END
                              AT TIME ZONE v_zone)::DATE >= p_from
                      FROM private.gift_dispute_days(c) AS t
                  ) END
                WHEN s.kind = 'lost' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id
                ) THEN EXISTS (
                  SELECT 1 FROM private.gift_dispute_days(c) AS t
                   WHERE (t.lost_at AT TIME ZONE v_zone)::DATE < p_from
                )
                WHEN s.kind = 'won_after_loss' AND EXISTS (
                  SELECT 1 FROM public.gift_disputes AS other
                   CROSS JOIN LATERAL private.gift_dispute_open_at(other, p_from, v_zone, NULL) AS held
                   WHERE other.tenant_id = c.tenant_id AND other.donation_id = c.donation_id
                     AND other.id <> c.id AND other.status <> 'warning'
                ) THEN EXISTS (
                  SELECT 1 FROM private.gift_dispute_days(c) AS t
                   WHERE (t.lost_at AT TIME ZONE v_zone)::DATE < p_from
                     AND (t.changed_at AT TIME ZONE v_zone)::DATE >= p_from
                )
                ELSE FALSE END
         ) OR EXISTS (
           -- The provider can date a withdrawal$new$,
       $old$         ) OR EXISTS (
           SELECT 1
             FROM private.accounting_gift_disputes(p_tenant_id, p_legal_entity_id, p_from) AS c
            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
         ) OR EXISTS (
           -- The provider can date a withdrawal$old$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 2,
       $new$              AND e.legal_entity_id = p_legal_entity_id
              AND e.entry_kind NOT IN ('dispute_reversal', 'dispute_reinstatement')
              AND CASE WHEN (e.effective_at$new$,
       $old$              AND e.legal_entity_id = p_legal_entity_id
              AND CASE WHEN (e.effective_at$old$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 3,
       $new$  -- planner is free to turn conditions joined by AND around. Check dispute steps separately
  -- because their effective day can be later than the entry.
$new$,
       $old$  -- planner is free to turn conditions joined by AND around.
$old$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $new$          WHERE g.gift_date < o.opening_date
            AND (g.created_at < o.decided_at
                 OR private.accounting_opening_carries_gift(p_tenant_id, g.id)))
$new$,
       $old$          WHERE g.gift_date < o.opening_date AND g.created_at < o.decided_at)
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
    END LOOP;

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

CREATE OR REPLACE FUNCTION private.accounting_gifts_left(p_tenant_id uuid, p_legal_entity_id uuid, p_before date, p_gift_ids uuid[])
 RETURNS TABLE(posted_gift_id uuid, line_number integer, fund_id uuid, books_fund_id uuid, amount bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
AS $function$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  v_zone := private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, p_before);

  RETURN QUERY
    WITH gift AS (
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND g.id = ANY (p_gift_ids)
    ), entry AS (
      SELECT e.id, e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
             e.amount_delta_cents AS delta,
             CASE WHEN e.entry_kind NOT IN ('dispute_reversal', 'dispute_reinstatement')
                    AND (e.effective_at AT TIME ZONE v_zone)::DATE < p_before THEN TRUE
               ELSE (private.gift_change_happened_at(e) AT TIME ZONE v_zone)::DATE < p_before
             END AS earlier
        FROM gift
        JOIN public.posted_gift_entries AS e
          ON e.tenant_id = p_tenant_id AND e.posted_gift_id = gift.id
    ), change AS (
      SELECT e.line_id, pg_catalog.sum(e.delta) AS delta
        FROM entry AS e
       WHERE e.earlier AND e.line_id IS NOT NULL
       GROUP BY e.line_id
    ), replayed AS (
      -- An old change names no line. Giving's own rule says which lines it took from.
      SELECT h.line_id, h.cents
        FROM (
          SELECT e.gift_id,
                 COALESCE(pg_catalog.array_agg(e.id) FILTER (WHERE NOT e.earlier),
                          ARRAY[]::UUID[]) AS later
            FROM entry AS e
           GROUP BY e.gift_id
          HAVING pg_catalog.bool_or(e.earlier AND e.line_id IS NULL)
        ) AS o
       CROSS JOIN LATERAL private.historic_designated_balances(
         p_tenant_id, o.gift_id, o.later) AS h
    ), line AS MATERIALIZED (
      SELECT t.posted_gift_id, t.line_number, t.fund_id, t.missionary_id,
             GREATEST(0, COALESCE(h.cents, t.amount + COALESCE(c.delta, 0)))::BIGINT AS amount
        FROM gift
        JOIN private.posted_gift_line_targets AS t
          ON t.tenant_id = p_tenant_id AND t.posted_gift_id = gift.id
        LEFT JOIN change AS c ON c.line_id = t.id
        LEFT JOIN replayed AS h ON h.line_id = t.id
    )
    SELECT l.posted_gift_id, l.line_number, l.fund_id,
           CASE WHEN l.missionary_id IS NULL THEN l.fund_id ELSE b.fund_id END, l.amount
      FROM line AS l
      LEFT JOIN private.accounting_open_program_funds(
             p_tenant_id, p_legal_entity_id,
             ARRAY(SELECT DISTINCT w.missionary_id FROM line AS w
                    WHERE w.missionary_id IS NOT NULL)) AS b
        ON b.missionary_id = l.missionary_id;
END;
$function$;

COMMENT ON FUNCTION private.accounting_gifts_left(uuid,uuid,date,uuid[]) IS 'What each line of the gifts it is asked for, of a Legal Entity and dated before a day, still had when that day began, and its Fund today: its amount minus what went back or was corrected until then. fund_id is the Fund the line names, NULL when it was given directly to a missionary. books_fund_id is the Fund it stands in in the books: for a line toward a missionary, named directly or by a Fund of their own, the program Fund the mapping in force gives them while Giving has it open, and otherwise NULL. It never says which missionary. private.accounting_gifts_before adds up all gifts (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_dispute_standing(p_tenant_id uuid, p_gift_dispute_id uuid)
 RETURNS TABLE(fund_id uuid, amount bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT l.fund_id, pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))::BIGINT
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
    JOIN private.accounting_entry_lines AS l
      ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
   WHERE i.tenant_id = p_tenant_id
     AND i.gift_dispute_id = p_gift_dispute_id
     AND l.account_role = 'processor_dispute_receivable'
   GROUP BY l.fund_id
  HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0;
$function$;

COMMENT ON FUNCTION private.accounting_dispute_standing(uuid,uuid) IS 'What the payment provider owes for one dispute, by Fund, from posted entries. Nothing after every end of the dispute (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_opening_covers_gift(p_tenant_id uuid, p_posted_gift_id uuid, p_opening_date date, p_approved_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
       AND g.gift_date < p_opening_date
       AND g.created_at < p_approved_at
  );
$function$;

COMMENT ON FUNCTION private.accounting_opening_covers_gift(uuid,uuid,date,timestamp with time zone) IS 'Whether the opening balances could hold a gift: it is dated before the opening and Giving had posted it before the approval. The one place that answers this, for the review of refunds and for the check at commit. A refund of a gift that is neither here nor in an entry waits (AL-1091).';

CREATE OR REPLACE FUNCTION private.accounting_gift_disputes(p_tenant_id uuid, p_legal_entity_id uuid, p_from date)
 RETURNS TABLE(posted_gift_id uuid, donation_id uuid, gift_date date, status text, currency text, amount bigint, opened_on date, last_change_on date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gift_disputes: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  -- A prevention alone held no money. A backdated decision or a late
  -- withdrawal can make a day of the dispute later than observed_at.
  -- OFFSET 0 keeps ordinary older decisions out of the provider lookup.
  RETURN QUERY
    SELECT k.gift_id, k.given_id, k.given_on, (k.held).status, (k.held).currency,
           (k.held).amount_cents, h.opened_on,
           (t.changed_at AT TIME ZONE k.zone)::DATE
      FROM (
        SELECT c AS held, g.id AS gift_id, d.id AS given_id,
               COALESCE(g.gift_date, d.gift_date) AS given_on, z.zone
          FROM (
            SELECT COALESCE((
              SELECT le.tax_time_zone FROM public.legal_entities AS le
               WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
            ), 'UTC') AS zone
          ) AS z
         CROSS JOIN public.gift_disputes AS c
          JOIN public.donations AS d
            ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
          LEFT JOIN public.posted_gifts AS g
            ON g.tenant_id = c.tenant_id AND g.donation_id = c.donation_id
         WHERE c.tenant_id = p_tenant_id
           AND COALESCE(g.legal_entity_id, d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
           AND c.status <> 'warning'
           AND (c.status <> 'closed' OR EXISTS (
                 SELECT 1 FROM private.gift_dispute_steps AS s
                  WHERE s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
                    AND s.kind = 'called_off'))
           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from
                OR (p_from <> 'infinity' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id)))
        OFFSET 0
      ) AS k
     CROSS JOIN LATERAL private.gift_dispute_days(k.held) AS t
     CROSS JOIN LATERAL (
       SELECT (COALESCE((
                SELECT private.gift_dispute_hold_day(s)
                  FROM private.gift_dispute_steps AS s
                 WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = (k.held).id
                   AND s.kind = 'opened' AND s.step > 1
                 ORDER BY s.step DESC LIMIT 1
              ), t.opened_at) AT TIME ZONE k.zone)::DATE AS opened_on
     ) AS h
     WHERE t.opened_at IS NOT NULL
       AND (p_from IS NULL OR (k.held).status = 'open'
            OR (t.changed_at AT TIME ZONE k.zone)::DATE >= p_from);
END;
$function$;

COMMENT ON FUNCTION private.accounting_gift_disputes(uuid,uuid,date) IS 'The disputes Core knows of on the gifts of a Legal Entity that hold or held money: open, lost, won, or closed when the provider called it off, with the days they began to hold it and became what they are in its time zone. From a day on, those that were over before it are left out; NULL leaves out none (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_posted_gifts_changed(p_tenant_id uuid, p_legal_entity_id uuid, p_native_preparation bigint, p_before date)
 RETURNS bigint
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_zone TEXT;
  v_opening DATE;
  v_approved TIMESTAMPTZ;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT d.tax_time_zone, p.opening_date, d.decided_at
    INTO v_zone, v_opening, v_approved
    FROM private.accounting_native_preparations AS p
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation;

  RETURN (
    WITH not_booked AS MATERIALIZED (
      SELECT l.posted_gift_id
        FROM public.posted_gift_entries AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.legal_entity_id = p_legal_entity_id
         AND l.entry_kind IN ('refund_reversal', 'refund_reinstatement')
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS b
            WHERE b.tenant_id = l.tenant_id
              AND b.posted_gift_id = l.posted_gift_id
              AND b.source_fact_id = private.accounting_refund_fact_id(
                l.posted_gift_id, l.source_key, l.entry_kind))
         -- What the opening holds is in the books.
         AND NOT (l.created_at < v_approved
                  AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
       UNION
      -- A step of a dispute that has something to book, by the same rule as the list of what
      -- waits, so that nobody is sent to an empty one.
      SELECT g.id
        FROM private.effective_gift_dispute_steps AS s
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
        JOIN public.posted_gifts AS g
          ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
        LEFT JOIN private.gift_dispute_steps AS b
          ON b.tenant_id = s.tenant_id
         AND b.gift_dispute_id = s.gift_dispute_id
         AND b.step = s.step - 1
        LEFT JOIN LATERAL (
          SELECT pg_catalog.min(l.created_at) AS written_at
            FROM public.posted_gift_entries AS l
           WHERE l.tenant_id = s.tenant_id
             AND l.posted_gift_id = g.id
             AND l.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                                  WHEN 'lost_more' THEN 'dispute_reversal'
                                  WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
             AND pg_catalog.split_part(l.source_key, '/', 1) = d.dispute_id
             -- A later take names its step between the dispute and the line.
             AND CASE s.kind
                   WHEN 'lost' THEN pg_catalog.split_part(l.source_key, '/', 3) = ''
                   WHEN 'lost_more' THEN pg_catalog.split_part(l.source_key, '/', 3) <> ''
                     AND pg_catalog.split_part(l.source_key, '/', 2) = s.step::TEXT
                   ELSE TRUE END
        ) AS w ON true
       WHERE s.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = s.tenant_id
              AND i.gift_dispute_id = s.gift_dispute_id
              AND i.source_revision = s.step)
         AND CASE WHEN w.written_at IS NOT NULL THEN
                 s.kind IN ('lost', 'lost_more') OR b.kind IN ('lost', 'lost_more')
               WHEN s.kind = 'lost' THEN
                 b.kind = 'opened' AND b.gift_cents > 0 AND b.line_shares IS NOT NULL
               ELSE s.kind NOT IN ('won_after_loss', 'lost_more') AND s.gift_cents > 0 AND s.line_shares IS NOT NULL
             END
         AND NOT (GREATEST(w.written_at, s.recorded_at) < v_approved
                  AND (s.happened_at AT TIME ZONE v_zone)::DATE < v_opening)
       UNION
      -- A loss that has no kept step. The list can't show it, but it lowered its gift.
      SELECT l.posted_gift_id
        FROM public.posted_gift_entries AS l
        JOIN public.posted_gifts AS g
          ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
       WHERE l.tenant_id = p_tenant_id
         AND l.legal_entity_id = p_legal_entity_id
         AND l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
         AND NOT EXISTS (
           SELECT 1
             FROM public.gift_disputes AS d
             JOIN private.gift_dispute_steps AS s
               ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id AND s.kind = 'lost'
            WHERE d.tenant_id = l.tenant_id
              AND d.donation_id = g.donation_id
              AND d.dispute_id = pg_catalog.split_part(l.source_key, '/', 1))
         AND NOT (l.created_at < v_approved
                  AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
    )
    SELECT pg_catalog.count(*) + (
             SELECT pg_catalog.count(*)
               FROM not_booked AS n
               JOIN public.posted_gifts AS g
                 ON g.tenant_id = p_tenant_id AND g.id = n.posted_gift_id
               LEFT JOIN public.payment_account_bindings AS b
                 ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
              WHERE g.gift_date < v_opening
                AND NOT g.recorded_outside_asym
                AND (b.livemode IS NOT FALSE
                     OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE))
      FROM private.accounting_entries AS e
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_before
       AND i.source_event = 'gift_posted'
       AND i.posted_gift_id IN (
         SELECT n.posted_gift_id FROM not_booked AS n
          UNION ALL
         SELECT l.posted_gift_id
           FROM public.posted_gift_entries AS l
          WHERE l.tenant_id = p_tenant_id
          GROUP BY l.posted_gift_id
         HAVING pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
          UNION ALL
         SELECT s.posted_gift_id
           FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.action <> 'anonymity_correction'
          UNION ALL
         SELECT f.posted_gift_id
           FROM public.contribution_dating_facts AS f
          WHERE f.tenant_id = p_tenant_id
            AND f.revision > 1)
  );
END;
$function$;

COMMENT ON FUNCTION private.accounting_posted_gifts_changed(uuid,uuid,bigint,date) IS 'How many gifts with an entry dated before a day had money go back, or were voided, written off or corrected by staff, which the books do not record yet. Each counts once. A refund that failed, a dispute that was won and a gift only shown as anonymous do not count (AL-3702).';

CREATE OR REPLACE FUNCTION private.close_ended_disputes(p_tenant_id uuid, p_legal_entity_id uuid, p_native_preparation bigint, p_month date, OUT state text, OUT found bigint, OUT amount bigint, OUT items jsonb)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_count ALIAS FOR $6;
  v_end DATE := (p_month + INTERVAL '1 month')::DATE;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  WITH waiting AS (
    SELECT s.gift_dispute_id AS id, pg_catalog.min(s.happened_on) AS since,
           (pg_catalog.array_agg(s.amount ORDER BY s.step))[1] AS cents
      FROM private.accounting_dispute_steps_not_booked(
             p_tenant_id, p_legal_entity_id, p_native_preparation) AS s
     WHERE s.happened_on < v_end
     GROUP BY s.gift_dispute_id
  ), booked AS MATERIALIZED (
    SELECT i.gift_dispute_id AS id, i.source_revision AS step, i.source_event AS event,
           e.entry_date,
           COALESCE((
             SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
               FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = e.tenant_id
                AND l.entry_id = e.id
                AND l.account_role = 'processor_dispute_receivable'), 0) AS cents
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.gift_dispute_id IS NOT NULL
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < v_end
  ), owed AS (
    SELECT o.id, pg_catalog.sum(o.cents)::BIGINT AS cents
      FROM booked AS o
     GROUP BY o.id
    HAVING pg_catalog.sum(o.cents) <> 0
  ), ended AS (
    -- An end that is booked in a later month doesn't hold this one up: the provider still
    -- owed the money in these books.
    SELECT o.id, l.entry_date AS since, o.cents
      FROM owed AS o
     CROSS JOIN LATERAL (
       SELECT b.event, b.entry_date FROM booked AS b
        WHERE b.id = o.id
        ORDER BY b.step DESC
        LIMIT 1
     ) AS l
     WHERE l.event <> 'dispute_opened'
  ), problem AS (
    SELECT w.id, w.since, w.cents, 'step_not_booked' AS what FROM waiting AS w
     UNION ALL
    SELECT e.id, e.since, e.cents, 'still_owed' FROM ended AS e
     WHERE NOT EXISTS (SELECT 1 FROM waiting AS w WHERE w.id = e.id)
  ), counted AS MATERIALIZED (
    SELECT p.*, d.donation_id,
           pg_catalog.row_number() OVER (ORDER BY p.since, p.id) AS place
      FROM problem AS p
      JOIN public.gift_disputes AS d
        ON d.tenant_id = p_tenant_id AND d.id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
     WHERE g.recorded_outside_asym IS NOT TRUE
       AND (d.livemode
            OR (SELECT private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*), pg_catalog.sum(c.cents)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'dispute', 'id', c.donation_id, 'date', c.since, 'amount', c.cents,
             'what', c.what)
           ORDER BY c.place) FILTER (WHERE c.place <= 20), '[]'::JSONB)
    INTO state, v_count, amount, items
    FROM counted AS c;
END;
$function$;

COMMENT ON FUNCTION private.close_ended_disputes(uuid,uuid,bigint,date) IS 'Hard close, disputes: a step until the end of the month that isn''t booked, and a dispute whose end is booked while processor_dispute_receivable still holds money for it. One item for each dispute; its id is the page of the gift (AL-3702).';

GRANT EXECUTE ON FUNCTION private.accounting_dispute_standing(UUID, UUID) TO tenant_guard;

DROP FUNCTION private.accounting_gift_changes_not_booked(UUID, UUID, BIGINT);
CREATE OR REPLACE FUNCTION private.accounting_dispute_steps_not_booked(p_tenant_id uuid, p_legal_entity_id uuid, p_native_preparation bigint)
 RETURNS TABLE(gift_dispute_id uuid, step integer, kind text, happened_on date, amount bigint, donation_id uuid, posted_gift_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH books AS MATERIALIZED (
    SELECT p.opening_date, d.decided_at, COALESCE(d.tax_time_zone, 'UTC') AS zone
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  )
      SELECT s.gift_dispute_id, s.step, s.kind,
             (s.happened_at AT TIME ZONE o.zone)::DATE,
             CASE WHEN s.kind IN ('lost', 'lost_more', 'won_after_loss') THEN COALESCE(w.amount, 0)
                  ELSE s.gift_cents END,
             d.donation_id, g.id
        FROM books AS o
        JOIN private.effective_gift_dispute_steps AS s ON s.tenant_id = p_tenant_id
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
        JOIN public.posted_gifts AS g
          ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
        LEFT JOIN private.gift_dispute_steps AS b
          ON b.tenant_id = s.tenant_id
         AND b.gift_dispute_id = s.gift_dispute_id
         AND b.step = s.step - 1
        LEFT JOIN LATERAL (
          SELECT pg_catalog.min(l.created_at) AS written_at,
                 pg_catalog.abs(pg_catalog.sum(l.amount_delta_cents))::BIGINT AS amount
            FROM public.posted_gift_entries AS l
           WHERE l.tenant_id = s.tenant_id
             AND l.posted_gift_id = g.id
             AND l.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                                  WHEN 'lost_more' THEN 'dispute_reversal'
                                  WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
             AND pg_catalog.split_part(l.source_key, '/', 1) = d.dispute_id
             -- A later take names its step between the dispute and the line.
             AND CASE s.kind
                   WHEN 'lost' THEN pg_catalog.split_part(l.source_key, '/', 3) = ''
                   WHEN 'lost_more' THEN pg_catalog.split_part(l.source_key, '/', 3) <> ''
                     AND pg_catalog.split_part(l.source_key, '/', 2) = s.step::TEXT
                   ELSE TRUE END
        ) AS w ON true
       WHERE g.legal_entity_id = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = s.tenant_id
              AND i.gift_dispute_id = s.gift_dispute_id
              AND i.source_revision = s.step)
         AND CASE WHEN w.written_at IS NOT NULL THEN
                 s.kind IN ('lost', 'lost_more') OR b.kind IN ('lost', 'lost_more')
               WHEN s.kind = 'lost' THEN
                 b.kind = 'opened' AND b.gift_cents > 0 AND b.line_shares IS NOT NULL
               ELSE s.kind NOT IN ('won_after_loss', 'lost_more') AND s.gift_cents > 0 AND s.line_shares IS NOT NULL
             END
         AND NOT (GREATEST(w.written_at, s.recorded_at) < o.decided_at
                  AND (s.happened_at AT TIME ZONE o.zone)::DATE < o.opening_date);
$function$;

COMMENT ON FUNCTION private.accounting_dispute_steps_not_booked(uuid,uuid,bigint) IS 'Dispute steps still to be booked under the rules of accounting_posted_gifts_changed. A later loss takes only its own part (AL-3702).';
DROP FUNCTION private.accounting_opening_covers_gift_stored(UUID, UUID, DATE, TIMESTAMPTZ);
DROP FUNCTION private.accounting_opening_carries_gift(UUID, UUID);
DROP FUNCTION private.accounting_opening_dispute_parts(UUID, UUID, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, JSONB);
DROP FUNCTION private.accounting_opening_dispute_funds(UUID, UUID, JSONB, JSONB, JSONB);
DROP FUNCTION private.accounting_opening_dispute_shares(UUID, UUID, UUID, DATE, BIGINT, JSONB);
DROP FUNCTION private.accounting_opening_disputes(UUID, UUID, UUID);
DROP FUNCTION private.gift_dispute_open_at(public.gift_disputes, DATE, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.gift_dispute_over_before(public.gift_disputes, INTEGER, DATE, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.accounting_gifts_left_stored(UUID, UUID, DATE, UUID[]);

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE source_event
        WHEN 'payout_left'::text THEN ((num_nonnulls(snapshot_revision, payout_intent_id) <= 1) AND ((opening_amount IS NULL) OR (payout_intent_id IS NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
    CASE
        WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
        ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
        CASE
            WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
            WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
            ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
        END)
    END)
END));

COMMIT;
