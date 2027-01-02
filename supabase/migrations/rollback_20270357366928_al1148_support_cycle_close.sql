-- Takes AL-1148 and AL-1149 back. Before use only: it refuses once an occurrence has a
-- place, an organization has chosen a cadence or a cycle has closed. Then a follow-up
-- migration is the way, because a statement that was locked must stay. It also refuses
-- while a later migration still uses it: take the newest one back first.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_account_ingestion, private.field_account_cadences, private.field_account_closes,
  private.field_account_close_lines, private.field_account_close_items,
  private.field_account_assessment_determinations IN ACCESS EXCLUSIVE MODE;
SET LOCAL row_security = off;

DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_ingestion)
     OR EXISTS (SELECT 1 FROM private.field_account_cadences)
     OR EXISTS (SELECT 1 FROM private.field_account_closes) THEN
    RAISE EXCEPTION 'support cycles are in use: write a follow-up migration'
      USING ERRCODE = '23514';
  END IF;
END;
$empty$;
SET LOCAL row_security = on;

-- What a function calls leaves no trace in the catalog. While a later migration still uses
-- something of this one, taking it away would break that one's balances and lists.
DO $later$
DECLARE
  v_mine CONSTANT TEXT := '\m(' || pg_catalog.array_to_string(ARRAY[
    'field_account_ingestion', 'field_account_cadences', 'field_account_closes',
    'field_account_close_lines', 'field_account_close_items',
    'field_account_assessment_determinations', 'field_account_opening',
    'field_account_opening_positions', 'field_account_cycle_family', 'field_account_cycle_end',
    'field_account_cycle_cadence', 'field_account_digest', 'capture_field_account_ingestion',
    'field_account_opening_sha256', 'field_account_opening_history', 'field_account_opening_faults',
    'field_account_late_sources', 'field_account_misplaced_gifts', 'field_account_uncounted_gifts', 'field_account_gift_gaps',
    'field_account_settlement', 'field_account_cycle_unlinked',
    'field_account_occurrence_holds', 'field_account_open_occurrences',
    'field_account_unbalanced', 'field_account_close_faults', 'field_account_cycle_review',
    'field_account_close_sealed', 'field_account_close_proved', 'record_field_account_close',
    'field_account_review_summary', 'field_account_close_summary', 'staff_field_account_cycles',
    'staff_field_account_statements', 'read_field_account_cycles', 'read_field_account_close',
    'close_field_account_cycle', 'choose_field_account_cadence'
  ], '|') || ')\M';
  v_user TEXT;
BEGIN
  SELECT p.oid::REGPROCEDURE::TEXT INTO v_user
    FROM pg_catalog.pg_proc AS p
   WHERE p.prosrc LIKE '%field_account%' AND p.prosrc ~ v_mine AND p.proname !~ v_mine
   ORDER BY 1 LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'a later migration still uses the support cycles, take it back first: %', v_user
      USING ERRCODE = '2BP01';
  END IF;
END;
$later$;

DO $capability$
DECLARE
  v_added CONSTANT TEXT := $new$      ('staff_finance', 'field_accounts.close_cycles'),
$new$;
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_added, '');
END;
$capability$;

DROP FUNCTION public.read_field_account_cycles(UUID, UUID, TEXT, BIGINT);
DROP FUNCTION public.read_field_account_close(UUID, UUID, TEXT, BIGINT, UUID);
DROP FUNCTION public.close_field_account_cycle(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID);
DROP FUNCTION public.choose_field_account_cadence(UUID, TEXT, BIGINT, UUID, UUID);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_field_account_cycles(UUID, UUID, TEXT, BIGINT);
DROP FUNCTION tenant_guard.read_field_account_close(UUID, UUID, TEXT, BIGINT, UUID);
DROP FUNCTION tenant_guard.close_field_account_cycle(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.choose_field_account_cadence(UUID, TEXT, BIGINT, UUID, UUID);
RESET ROLE;

DROP FUNCTION private.staff_field_account_statements(UUID, UUID, TEXT, BIGINT, UUID);
DROP FUNCTION private.staff_field_account_cycles(UUID, UUID[], UUID, TEXT, BIGINT);
DROP FUNCTION private.record_field_account_close(UUID, UUID, TEXT, BIGINT, TEXT, UUID, UUID, UUID, UUID);
DROP FUNCTION private.field_account_close_summary(private.field_account_closes);
DROP FUNCTION private.field_account_review_summary(JSONB);

DROP TABLE private.field_account_assessment_determinations;
DROP TABLE private.field_account_close_items;
DROP TABLE private.field_account_close_lines;
DROP TABLE private.field_account_closes;
DROP TABLE private.field_account_cadences;
DROP TABLE private.field_account_ingestion;

DROP FUNCTION private.field_account_close_proved();
DROP FUNCTION private.field_account_close_sealed();
DROP FUNCTION private.field_account_cycle_review(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_close_faults(UUID, UUID, TEXT, BIGINT, BIGINT);
DROP FUNCTION private.field_account_unbalanced(UUID, UUID[]);
DROP FUNCTION private.field_account_open_occurrences(UUID, UUID, TEXT, BIGINT);
DROP FUNCTION private.field_account_occurrence_holds(UUID, UUID);
DROP FUNCTION private.field_account_cycle_unlinked(UUID, UUID, TEXT, DATE, DATE, TEXT);
DROP FUNCTION private.field_account_settlement(UUID, UUID[], TIMESTAMPTZ);
DROP FUNCTION private.field_account_gift_gaps(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT);
DROP FUNCTION private.field_account_uncounted_gifts(UUID, UUID, TEXT, TIMESTAMPTZ, TEXT);
DROP FUNCTION private.field_account_misplaced_gifts(UUID, UUID[], JSONB, DATE);
DROP FUNCTION private.field_account_late_sources(UUID, UUID);
DROP FUNCTION private.field_account_opening_faults(UUID, UUID, TEXT, BOOLEAN);
DROP FUNCTION private.field_account_opening_history(UUID, UUID, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.field_account_opening_sha256(UUID, UUID, TEXT);
DROP FUNCTION private.capture_field_account_ingestion(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_digest(TEXT);
DROP FUNCTION private.field_account_cycle_cadence(UUID, TIMESTAMPTZ);
DROP FUNCTION private.field_account_cycle_end(DATE, TEXT);
DROP FUNCTION private.field_account_cycle_family(TEXT);
DROP FUNCTION private.field_account_opening_positions(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_opening(UUID, UUID, TEXT);

ALTER TABLE private.field_account_occurrences DROP CONSTRAINT field_account_occurrences_tenant_key;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
