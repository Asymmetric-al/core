-- Rollback of 20270357366857_al1195_expense_card_findings.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest applied
-- and after the application that calls record_expense_card_payment is rolled back. It refuses
-- once a finding exists, because a later version could then claim what the card paid, and for a
-- role that row security would keep from seeing it.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

LOCK TABLE private.expense_card_findings IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.expense_card_findings) THEN
    RAISE EXCEPTION 'The expense card findings hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DROP FUNCTION public.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_expense_card_payment(UUID, UUID, UUID, BIGINT, TEXT, BIGINT, UUID, UUID);
RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$  SELECT v.version, v.incurred_on, v.currency, v.amount_minor, i.support_assignment_id
$old$,
       $new$  SELECT v.version, v.incurred_on, v.currency, i.support_assignment_id
$new$),
      ('tenant_guard.submit_expense_claim(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
  ELSIF v_newest.amount_minor
        > private.expense_claim_card_limit(v_ctx.tenant_id, p_claim_id, v_newest.currency) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'paid_by_card');
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'blocked', 'reason', 'other_currency');
$new$),
      ('tenant_guard.read_own_expenses(uuid,uuid,boolean)', 1,
       $old$               'previous_submission', previous.submission,
               'card_limit_minor', CASE WHEN page.sent_visible THEN
                 private.expense_claim_card_limit(v_ctx.tenant_id, page.claim_id, page.currency)
               END,
$old$,
       $new$               'previous_submission', previous.submission,
$new$),
      ('tenant_guard.read_submitted_expenses(uuid,uuid)', 1,
       $old$               'previous_submission', previous.submission,
               'previous_decision', (
                 SELECT pg_catalog.jsonb_build_object(
                          'disposition', d.disposition,
                          'note', d.note,
                          'decided_at', d.recorded_at,
                          'card_paid_minor', card.amount_minor
                        )
                   FROM private.expense_decisions AS d
                   LEFT JOIN private.expense_card_findings AS card
                     ON card.tenant_id = d.tenant_id
                    AND card.claim_id = d.claim_id
                    AND card.version = d.version
                    AND card.item = d.item
                  WHERE d.tenant_id = page.tenant_id
                    AND d.claim_id = page.claim_id
                    AND d.version = (previous.submission ->> 'version')::BIGINT
                    AND d.item = 1
               ),
               'card_limit_minor',
                 private.expense_claim_card_limit(page.tenant_id, page.claim_id, v.currency),
$old$,
       $new$               'previous_submission', previous.submission,
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    SET LOCAL ROLE tenant_guard;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'disposition', d.disposition,
           'note', d.note,
           'decided_at', d.recorded_at,
           'owed_minor', o.owed_minor,
           'reimbursement', CASE WHEN o.obligation_id IS NOT NULL THEN
             pg_catalog.jsonb_build_object(
               'stage', o.stage,
               'covered_minor', o.covered_minor,
               'overpaid_minor', o.overpaid_minor,
               'paid_on', o.paid_on
             )
           END
         )
    FROM private.expense_decisions AS d
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = d.tenant_id
     AND s.claim_id = d.claim_id
     AND s.version = d.version
    LEFT JOIN private.reimbursement_obligations AS owed
      ON owed.tenant_id = s.tenant_id
     AND owed.approved_snapshot_id = s.id
    LEFT JOIN private.reimbursement_standing(p_tenant_id) AS o
      ON o.obligation_id = owed.id
   WHERE d.tenant_id = p_tenant_id
     AND d.claim_id = p_claim_id
     AND d.version = p_version
     AND d.item = 1;
$$;
COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, why, what is owed for it and where that amount stands, or null while nobody decided (AL-1192, AL-1212).';

CREATE OR REPLACE FUNCTION private.check_approved_expense_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (
    SELECT pg_catalog.bool_and(COALESCE(d.disposition IN ('approved', 'rejected', 'excluded'), FALSE))
           AND pg_catalog.sum(i.amount_minor::NUMERIC) FILTER (WHERE d.disposition = 'approved') = NEW.amount_minor
           AND v.currency = NEW.currency
      FROM private.expense_claim_versions AS v
      JOIN private.expense_claim_items AS i
        ON i.tenant_id = v.tenant_id
       AND i.claim_id = v.claim_id
       AND i.version = v.version
      LEFT JOIN private.expense_decisions AS d
        ON d.tenant_id = i.tenant_id
       AND d.claim_id = i.claim_id
       AND d.version = i.version
       AND d.item = i.item
     WHERE v.tenant_id = NEW.tenant_id
       AND v.claim_id = NEW.claim_id
       AND v.version = NEW.version
     GROUP BY v.currency
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'approved_expense_does_not_match_its_decisions'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.check_approved_expense_snapshot() IS
  'Refuses an approval that is not the sum of the approved items of its version, or whose version has an item nobody finished deciding about (AL-1192).';

DROP FUNCTION private.expense_claim_card_limit(UUID, UUID, TEXT);
DROP TABLE private.expense_card_findings;
DROP FUNCTION private.check_expense_card_finding();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
