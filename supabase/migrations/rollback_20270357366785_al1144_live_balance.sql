-- Undo AL-1144 only before any activity or pending gift. Take the writer
-- locks before the check so a concurrent post cannot slip past it. Undo 20270357366803 and
-- 20270357366789 first: they change or call the functions that this file drops.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.posted_gifts, public.posted_gift_lines,
  public.posted_gift_successors, public.posted_gift_entries,
  private.field_account_gift_work, private.field_account_provider_dates
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_gift_work)
     OR EXISTS (SELECT 1 FROM private.field_account_occurrences) THEN
    RAISE EXCEPTION 'Field Accounts hold activity or work. Repair forward.' USING ERRCODE = '23514';
  END IF;

  IF pg_catalog.to_regprocedure('private.gift_change_source(text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1144: roll back 20270357366803 first' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.to_regprocedure('private.published_support_account(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'al1144: roll back 20270357366789 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER posted_gifts_field_account ON public.posted_gifts;
DROP TRIGGER posted_gift_lines_field_account ON public.posted_gift_lines;
DROP TRIGGER posted_gift_successors_field_account ON public.posted_gift_successors;
DROP TRIGGER posted_gift_entries_field_account ON public.posted_gift_entries;

DROP FUNCTION public.settle_due_field_account_gift(UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.settle_due_field_account_gift(UUID, UUID);
RESET ROLE;
DROP FUNCTION public.due_field_account_gifts(INTEGER);
DROP FUNCTION private.retry_field_account_gift(UUID, UUID);
DROP VIEW tenant_guard.field_account_due_gifts;
DROP VIEW tenant_guard.field_account_gift_anchors;
DROP VIEW private.field_account_due_work;
DROP VIEW private.field_account_work_anchors;
DROP FUNCTION private.unlinked_field_account_gifts(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_live_balance(UUID, UUID);
DROP FUNCTION private.field_accounts_have_started_for(UUID, UUID);
DROP FUNCTION private.field_accounts_have_started(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_after_giving();
DROP FUNCTION private.process_field_account_gift(UUID, UUID, BOOLEAN);
DROP FUNCTION private.settle_field_account_gift(UUID, UUID);
DROP FUNCTION private.field_account_line_changes(UUID, UUID);
DROP FUNCTION private.field_account_gift_targets(UUID, UUID);
DROP VIEW private.field_account_provider_date_conflicts;
DROP TABLE private.field_account_provider_dates;
DROP TABLE private.field_account_gift_work;

-- Restore the original line-only basis check from AL-1140.
CREATE OR REPLACE FUNCTION private.check_field_account_occurrence(
  p_tenant_id UUID,
  p_occurrence_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT pg_catalog.sum(e.amount_minor::NUMERIC) = 0
             AND pg_catalog.bool_or(e.side = 'account')
             AND pg_catalog.bool_or(e.side = 'control')
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'field_account_occurrence_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.field_account_coverage AS c
     WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
  ) THEN
    RAISE EXCEPTION 'field_account_occurrence_uncovered'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.field_account_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.occurrence_id = p_occurrence_id
       AND e.side = 'account'
       AND NOT EXISTS (
         SELECT 1 FROM private.field_account_coverage AS c
          WHERE c.tenant_id = e.tenant_id
            AND c.source_kind = 'line'
            AND c.source_id = e.posted_gift_line_id
            AND c.posted_gift_line_id = e.posted_gift_line_id
       )
  ) THEN
    RAISE EXCEPTION 'field_account_line_uncounted'
      USING ERRCODE = '23514';
  END IF;

  -- A move can net to zero at any size. Match each line's credits and debits
  -- separately to Giving, with opposite signs on the control side.
  -- A successor identifies the change and adds no money.
  IF EXISTS (
    WITH facts AS MATERIALIZED (
      SELECT c.posted_gift_id, c.posted_gift_line_id AS line_id, c.source_id,
             CASE c.source_kind
               WHEN 'line' THEN (
                 SELECT l.amount FROM public.posted_gift_lines AS l
                  WHERE l.tenant_id = c.tenant_id AND l.id = c.source_id
               )
               WHEN 'entry' THEN (
                 SELECT p.amount_delta_cents FROM public.posted_gift_entries AS p
                  WHERE p.tenant_id = c.tenant_id AND p.posted_gift_id = c.posted_gift_id
                    AND p.id = c.source_id AND p.posted_gift_line_id = c.posted_gift_line_id
               )
               WHEN 'successor' THEN 0
             END AS direct_minor
        FROM private.field_account_coverage AS c
       WHERE c.tenant_id = p_tenant_id AND c.occurrence_id = p_occurrence_id
    ), ordered AS MATERIALIZED (
      -- Only a covered gift-wide entry needs replay. Unnumbered history comes first.
      SELECT e.id, e.posted_gift_id, e.posted_gift_line_id, pg_catalog.row_number() OVER (
               ORDER BY e.entry_number NULLS FIRST, e.created_at, e.effective_at,
                        e.posted_gift_line_id NULLS FIRST, e.id
             ) AS position
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.posted_gift_id = (SELECT DISTINCT posted_gift_id FROM facts WHERE direct_minor IS NULL)
    ), shares AS MATERIALIZED (
      -- Giving owns the split. The difference between adjacent prefixes is
      -- the entry's share, even when other lines will be counted later.
      SELECT e.id, b.line_id, b.cents - a.cents AS minor
        FROM ordered AS e
        CROSS JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position >= e.position)) AS a
        JOIN LATERAL private.historic_designated_balances(p_tenant_id, e.posted_gift_id,
          ARRAY(SELECT later.id FROM ordered AS later WHERE later.position > e.position)) AS b
          ON b.line_id = a.line_id
       WHERE e.posted_gift_line_id IS NULL AND b.cents <> a.cents
         AND e.id = ANY (ARRAY(SELECT source_id FROM facts WHERE direct_minor IS NULL))
    ), amounts AS (
      SELECT e.posted_gift_line_id AS line_id, e.amount_minor AS minor, e.side
        FROM private.field_account_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.occurrence_id = p_occurrence_id
      UNION ALL
      SELECT f.line_id, COALESCE(f.direct_minor, s.minor), 'source'
        FROM facts AS f
        LEFT JOIN shares AS s ON f.direct_minor IS NULL AND s.id = f.source_id AND s.line_id = f.line_id
    )
    SELECT 1 FROM amounts
     GROUP BY line_id
    HAVING pg_catalog.bool_or(minor IS NULL)
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'account')
           IS DISTINCT FROM pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'source')
        OR pg_catalog.sum(LEAST(minor, 0)) FILTER (WHERE side = 'control')
           IS DISTINCT FROM -pg_catalog.sum(GREATEST(minor, 0)) FILTER (WHERE side = 'source')
  ) THEN
    RAISE EXCEPTION 'field_account_coverage_amount'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER FUNCTION private.check_field_account_occurrence(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.check_field_account_occurrence(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.check_field_account_occurrence(UUID, UUID) IS
  'Refuses an occurrence without both sides, that does not add up to zero, that covers nothing, that changes a line whose own amount was never counted, or whose credits or debits differ from the covered facts on any line. Giving supplies each line''s share of a gift-wide entry. Every kind is held to all of this: a later kind that needs an exception, such as an opening figure (#1221), must be named here (AL-1140).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
