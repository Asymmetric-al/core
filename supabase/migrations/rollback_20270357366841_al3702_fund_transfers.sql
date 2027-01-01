-- Rollback of 20270357366841_al3702_fund_transfers.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and
-- after the application that moves money between Funds is rolled back. It refuses while an
-- entry exists, and while 20270357366842 is still applied. It restores the texts that the
-- functions had before that migration.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries, private.accounting_entry_lines IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regclass('private.gift_change_days') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366842 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.preview_fund_transfer(UUID, UUID, JSONB);
DROP FUNCTION public.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.preview_fund_transfer(UUID, UUID, JSONB);
DROP FUNCTION tenant_guard.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID);
RESET ROLE;

-- The same changes the other way round.
DO $change$
DECLARE
  change RECORD;
  v_text TEXT;
BEGIN
  FOR change IN SELECT c.*, p.oid AS changed
                  FROM (VALUES
    (1, 'private.native_book_faults(uuid,uuid,bigint)',
$old$       SELECT o.id, o.entry_date,
              o.amount / CASE WHEN o.origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount
         FROM private.accounting_entries AS o
$old$,
$new$       SELECT o.id, o.entry_date, o.amount
         FROM private.accounting_entries AS o
$new$, 1),
    (2, 'private.native_book_faults(uuid,uuid,bigint)',
$old$              WHEN g.details ->> 'origin' IN ('by_hand', 'restriction_release', 'fund_transfer')
                THEN 'entry_missing'
$old$,
$new$              WHEN g.details ->> 'origin' IN ('by_hand', 'restriction_release') THEN 'entry_missing'
$new$, 1),
    (3, 'private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)',
$old$      SELECT a.id, (a.entry).entry_date AS entry_date,
             (a.entry).amount
               / CASE WHEN (a.entry).origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount,
$old$,
$new$      SELECT a.id, (a.entry).entry_date AS entry_date, (a.entry).amount AS amount,
$new$, 1),
    (4, 'private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)',
$old$                    AND o.origin IN ('source_fact', 'restriction_release', 'fund_transfer'))
               WHEN (a.entry).origin = 'fund_transfer'
                 THEN private.native_transfer_entry_holds(a.entry)
$old$,
$new$                    AND o.origin IN ('source_fact', 'restriction_release'))
$new$, 1),
    (5, 'tenant_guard.read_accounting_entry(uuid,uuid,uuid)',
$old$    'amount', v_entry.amount / CASE WHEN v_entry.origin = 'fund_transfer' THEN 2 ELSE 1 END,
$old$,
$new$    'amount', v_entry.amount,
$new$, 1),
    (6, 'tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)',
$old$             'amount', s.amount / CASE WHEN s.origin = 'fund_transfer' THEN 2 ELSE 1 END,
$old$,
$new$             'amount', s.amount,
$new$, 1),
    (7, 'tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)',
$old$  IF (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release',
                   'fund_transfer')) IS FALSE THEN
$old$,
$new$  IF (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS FALSE THEN
$new$, 1),
    (8, 'private.native_books_waiting_for(uuid,uuid,bigint,uuid)',
$old$           ) OR private.accounting_chart_problem(
             p.content::JSONB #> '{answers,chart}') IS NOT NULL
             THEN 'preparation_out_of_date' END,
$old$,
$new$           ) THEN 'preparation_out_of_date' END,
$new$, 1),
    (9, 'private.accounting_entry_restrictions_complete()',
$old$           AND l.restriction_key IS NOT NULL
           AND (NEW.origin <> 'fund_transfer' OR NEW.correction IS NOT NULL
                OR l.credit_amount IS NULL)
      ) AS r
     WHERE NOT private.native_restriction_is_known(
$old$,
$new$           AND l.restriction_key IS NOT NULL
      ) AS r
     WHERE NOT private.native_restriction_is_known(
$new$, 1),
    (10, 'private.accounting_entry_restrictions_complete()',
$old$  IF (NEW.origin = 'fund_transfer' OR v_origin = 'fund_transfer')
     AND (NEW.origin IS DISTINCT FROM COALESCE(v_origin, NEW.origin)
          OR NEW.correction = 'adjustment') THEN
    RAISE EXCEPTION 'accounting_entry_is_transfer'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin = 'fund_transfer' AND private.native_transfer_entry_holds(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_transfer_malformed'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin <> 'restriction_release' AND EXISTS (
$old$,
$new$  IF NEW.origin <> 'restriction_release' AND EXISTS (
$new$, 1),
    (11, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN pg_catalog.jsonb_exists(v_request, 'same_terms')
                    AND private.native_transfer_compares(
                      p_tenant_id, p_legal_entity_id, v_entry.native_preparation, v_check.lines)
           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
$old$,
$new$           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
$new$, 1),
    (12, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$     OR (p_origin IN ('by_hand', 'restriction_release', 'fund_transfer') AND p_basis_sha256 IS NULL)
$old$,
$new$     OR (p_origin IN ('by_hand', 'restriction_release') AND p_basis_sha256 IS NULL)
$new$, 1),
    (13, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$     OR (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release',
                      'fund_transfer')) IS NOT TRUE
$old$,
$new$     OR (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS NOT TRUE
$new$, 1),
    (14, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$      'amount', v_entry.amount / CASE WHEN p_origin = 'fund_transfer' THEN 2 ELSE 1 END,
$old$,
$new$      'amount', v_entry.amount,
$new$, 1),
    (15, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$            OR entry.amount / CASE WHEN p_origin = 'fund_transfer' THEN 2 ELSE 1 END
               > a.second_approver_amount_cents)
$old$,
$new$            OR entry.amount > a.second_approver_amount_cents)
$new$, 1),
    (16, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$            WHERE (l.restriction_key = n.restriction_key
                   OR p_origin = 'fund_transfer' AND n.fund_id IS NOT NULL)
              AND l.fund_id = COALESCE(n.fund_id, l.fund_id))
$old$,
$new$            WHERE l.restriction_key = n.restriction_key
              AND l.fund_id = COALESCE(n.fund_id, l.fund_id))
$new$, 1),
    (17, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$    ) || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
$old$,
$new$    ) || CASE WHEN p_origin = 'restriction_release' THEN pg_catalog.jsonb_build_object(
$new$, 1),
    (18, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'))
    || private.native_transfer_problems(
      entry, lines, pg_catalog.jsonb_exists(p_request, 'same_terms'), p_person);
$old$,
$new$    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'));
$new$, 1),
    (19, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$         AND (p_origin NOT IN ('by_hand', 'fund_transfer') OR f.fund_kind <> 'system')
$old$,
$new$         AND (p_origin <> 'by_hand' OR f.fund_kind <> 'system')
$new$, 1),
    (20, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$        THEN '{"reason": "entry_is_release"}'::JSONB
      WHEN (p_origin = 'fund_transfer') <> (v_original.origin = 'fund_transfer')
        THEN '{"reason": "entry_is_transfer"}'::JSONB
$old$,
$new$        THEN '{"reason": "entry_is_release"}'::JSONB
$new$, 1),
    (21, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))
     OR (p_origin IN ('restriction_release', 'fund_transfer')
         AND p_request ->> 'correction' = 'adjustment') THEN
$old$,
$new$     OR (p_origin = 'restriction_release' AND p_request ->> 'correction' = 'adjustment') THEN
$new$, 1),
    (22, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$p_origin IN ('by_hand', 'restriction_release', 'fund_transfer')$old$,
$new$p_origin IN ('by_hand', 'restriction_release')$new$, 4),
    (23, 'private.native_restriction_problems(private.accounting_entries,jsonb,boolean)',
$old$             ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
             restriction_key TEXT, credit_amount BIGINT)
     WHERE (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
       -- A transfer brings the restriction into the Fund that gets the money.
       AND (p_entry.origin <> 'fund_transfer' OR p_entry.correction IS NOT NULL
            OR l.credit_amount IS NULL)
$old$,
$new$             ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
             restriction_key TEXT)
     WHERE (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
$new$, 1),
    (24, 'private.native_restriction_problems(private.accounting_entries,jsonb,boolean)',
$old$  IF p_entry.origin NOT IN ('by_hand', 'restriction_release', 'fund_transfer') THEN
$old$,
$new$  IF p_entry.origin NOT IN ('by_hand', 'restriction_release') THEN
$new$, 1),
    (25, 'private.native_release_entry(jsonb)',
$old$        ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$old$,
$new$        ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$new$, 1),
    (26, 'private.native_entry_request_within(jsonb,integer)',
$old$         THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
    || CASE WHEN (p_entry ->> 'same_terms')::BOOLEAN
         THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END;
$old$,
$new$         THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END;
$new$, 1),
    (27, 'private.native_entry_request_within(jsonb,integer)',
$old$                       ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$old$,
$new$                       ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$new$, 1),
    (28, 'private.native_entry_request_within(jsonb,integer)',
$old$                               'lines', 'other_order', 'same_terms'] = '{}'::JSONB
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'same_terms'), 'null') IN ('boolean', 'null')
$old$,
$new$                               'lines', 'other_order'] = '{}'::JSONB
$new$, 1),
    (29, 'private.native_origin_of_correction(uuid,uuid,jsonb)',
$old$  SELECT COALESCE(CASE WHEN p_entry ->> 'correction' = 'reversal' THEN (
           SELECT e.origin FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.id = CASE WHEN p_entry ->> 'corrects_entry_id'
                    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_entry ->> 'corrects_entry_id')::UUID END
              AND e.origin IN ('restriction_release', 'fund_transfer'))
         END, 'by_hand');
$old$,
$new$  SELECT CASE WHEN p_entry ->> 'correction' = 'reversal' AND EXISTS (
           SELECT 1 FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.id = CASE WHEN p_entry ->> 'corrects_entry_id'
                    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_entry ->> 'corrects_entry_id')::UUID END
              AND e.origin = 'restriction_release')
         THEN 'restriction_release' ELSE 'by_hand' END;
$new$, 1),
    (30, 'private.native_entry_role_problem(text,text)',
$old$           WHEN p_origin = 'fund_transfer' THEN
             CASE WHEN p_account_role NOT IN ('bank', 'fund_transfer') THEN 'not_a_transfer_account' END
           WHEN p_origin <> 'by_hand' THEN NULL
           WHEN p_account_role = 'fund_transfer' THEN 'fund_transfer_account'
$old$,
$new$           WHEN p_origin <> 'by_hand' THEN NULL
$new$, 1),
    (31, 'private.accounting_account_roles()',
$old$      (28, 'dispute_fee', 'expense', 'debit', 'without', FALSE, '6010', 'Dispute fees'),
      (29, 'fund_transfer', 'transfer', 'credit', 'either', FALSE, '4950', 'Moved between Funds')
$old$,
$new$      (28, 'dispute_fee', 'expense', 'debit', 'without', FALSE, '6010', 'Dispute fees')
$new$, 1),
    (32, 'private.native_book_check_result(uuid,uuid,bigint,jsonb)',
$old$      SELECT e.id, e.entry_date,
             e.amount / CASE WHEN e.origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount,
             e.posted_at, e.posted_by,
$old$,
$new$      SELECT e.id, e.entry_date, e.amount, e.posted_at, e.posted_by,
$new$, 1),
    (33, 'tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)',
$old$    'amount', (v_check.entry).amount
      / CASE WHEN (v_check.entry).origin = 'fund_transfer' THEN 2 ELSE 1 END,
$old$,
$new$    'amount', (v_check.entry).amount,
$new$, 1)
  ) AS c(place, target, old_text, new_text, times)
    JOIN pg_catalog.pg_proc AS p ON p.oid = c.target::REGPROCEDURE
   ORDER BY c.place
  LOOP
    v_text := pg_catalog.pg_get_functiondef(change.changed);

    IF pg_catalog.length(v_text)
         - pg_catalog.length(pg_catalog.replace(v_text, change.old_text, ''))
       <> change.times * pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of % at change %', change.target, change.place;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;

    EXECUTE pg_catalog.replace(v_text, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$change$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context);
DROP FUNCTION private.native_transfer_compares(UUID, UUID, BIGINT, JSONB);
DROP FUNCTION private.native_transfer_entry(JSONB);
DROP FUNCTION private.native_transfer_entry_holds(private.accounting_entries);

CREATE OR REPLACE FUNCTION private.native_restriction_ends(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TABLE (
  fund_id UUID,
  restriction_key TEXT,
  version BIGINT,
  restricted BOOLEAN,
  ends_by TEXT,
  ends_on DATE,
  purpose TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
AS $$
  (SELECT DISTINCT ON (d.fund_id, d.terms_key)
          d.fund_id, d.terms_key, d.version,
          d.donor_restriction = 'with_donor_restrictions', d.ends_by, d.ends_on, NULL::TEXT
     FROM private.accounting_terms_decisions AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.legal_entity_id = p_legal_entity_id
    ORDER BY d.fund_id, d.terms_key, d.version DESC)
  UNION ALL
  SELECT NULL::UUID, 'opening:' || l.line, NULL::BIGINT, TRUE,
         CASE WHEN l.perpetual THEN 'never'
              WHEN l.ends_on IS NOT NULL AND l.date_alone THEN 'date'
              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
              WHEN l.perpetual IS FALSE THEN 'purpose' END,
         l.ends_on, l.purpose
    FROM private.accounting_native_preparations AS p
   CROSS JOIN LATERAL private.native_package_lines(p.content::JSONB -> 'answers') AS l
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
     AND l.account_role = 'net_assets_with_donor_restrictions';
$$;

DROP FUNCTION private.native_moved_restriction(UUID, TEXT, UUID);

COMMENT ON FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT) IS
  'How each donor restriction ends, one reading for both sources: the newest decision on donor terms, and the restricted lines of the opening package. ends_on is the last day the restriction lasts. A line of an opening has no Fund here: its restriction keeps its key wherever its money is (AL-3702).';
COMMENT ON FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB) IS
  'The origin of an entry that a person posts: the reversal of a release from a restriction is itself of that origin, and everything else is by hand (AL-3702).';
COMMENT ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) IS
  'Everything about donor restrictions that would refuse an entry by hand or a release: which restriction a line names, whether an entry by hand moves income of a restriction to income without one or under another one, or against an expense of the same Fund (only the correction of the entry that booked it may, up to its amount), whether the restriction has ended, whether the evidence fits and still has room on that day and later, whether the restriction holds the money on that day and later, and the order between restrictions. An entry from a gift or an opening is never refused here: what Giving takes back is booked even when it was spent (AL-3702).';
COMMENT ON FUNCTION private.accounting_entry_restrictions_complete() IS
  'Checks that run one after the other before the transaction ends, whoever writes: a restricted line of a gift or an opening names the restriction of its source, a line by hand one that exists, a release has its shape and its evidence, a release rests on no more than what its evidence has left on its day and later, and it and an entry by hand leave no restriction below zero on their day or later. The posting commands hold accounting_books exclusively, which makes these checks exact between two of them; this function takes that lock shared and cannot see an entry that another transaction has not committed (AL-3702).';
COMMENT ON COLUMN private.accounting_entry_lines.restriction_key IS
  'Which donor restriction of the Fund this line belongs to: the set of donor terms of the gift, or opening: with the line of the opening package. Every line with donor restrictions has one, and no other line. The balance of a restriction is the sum of its lines and is stored nowhere (AL-3702).';

ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_restriction_check,
  ADD CONSTRAINT accounting_entry_lines_restriction_check CHECK (
    (donor_restriction = 'with_donor_restrictions') = (restriction_key IS NOT NULL)
    AND (restriction_key IS NULL OR restriction_key
      ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'));

ALTER TABLE private.accounting_entries
  DROP CONSTRAINT accounting_entries_origin_check,
  ADD CONSTRAINT accounting_entries_origin_check
    CHECK (origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release'));

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
