-- AL-3702 (agents, AL-2898): the two report reads say more about what they answer,
-- and read no later month than they need.
--
-- 1. What a report may be missing (private.accounting_report_gaps), asked for a month before
--    the books: the refusal names the day the books start (opening_date). The reason stays
--    month_unknown, which the running release knows. The new release makes an answer of its own
--    from the two. A month that hasn't come yet gets no opening_date.
-- 2. The same read names the months whose shared costs aren't divided
--    (shared_cost_month_starts, the newest 24, the newest first) and says whether there are
--    more (more_shared_cost_months). The number (shared_cost_months) stays.
-- 3. Both reads name the currency of the books: the one of their legal entity, in which every
--    entry is kept. A report that has no figures names none.
-- 4. Three reads under them read only up to the end of the month they are asked for
--    (private.native_shared_cost_left, private.accounting_report_figures and
--    private.accounting_report_figure_lines). They compared entry_date with a timestamp.
--    Row security lets only a leakproof comparison limit an index, and a date with a timestamp
--    isn't one, so each month also read every later entry. A date plus one month is always
--    midnight, so its date is the same limit and no answer changes.
--
-- Nothing else in the five functions changes: each old text must be there exactly once.
-- CREATE OR REPLACE keeps their owner, grants, settings and comments. They stay reads, and
-- nothing new in them is a name or comes from a provider.
--
-- Running release: every field it reads is still there, and it leaves out the ones it doesn't
-- know.
--
-- Locks. Catalog locks on the five functions, bounded by lock_timeout = '5s'. No table.
--
-- Recovery. This file runs in one transaction. A second run stops with "Unexpected text of"
-- and changes nothing. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
--   SELECT p.prosrc LIKE '%shared_cost_month_starts%' AS committed
--     FROM pg_catalog.pg_proc AS p
--    WHERE p.oid = pg_catalog.to_regprocedure(
--            'private.accounting_report_gaps(tenant_guard.command_context,uuid,date)');
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-3702-clearer-doorway.md.
-- Down: rollback_20270357366910_al3702_clearer_doorway.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 1,
       $old$  v_before DATE;
$old$,
       $new$  v_before DATE;
  v_currency TEXT;
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 2,
       $old$  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
$old$,
       $new$  SELECT le.currency INTO v_currency
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_ctx.tenant_id AND le.id = v_entity;

  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 3,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown')
      OPERATOR(pg_catalog.||) CASE WHEN v_before <= v_opening
        THEN pg_catalog.jsonb_build_object('opening_date', v_opening)
        ELSE '{}'::JSONB END;
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 4,
       $old$    'legal_entity_id', v_entity,
    'entries', (
$old$,
       $new$    'legal_entity_id', v_entity,
    'currency', v_currency,
    'entries', (
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 5,
       $old$      p_ctx.tenant_id, v_entity, v_books.native_preparation, v_before),
    'shared_cost_months', (
      SELECT pg_catalog.count(*)
        FROM pg_catalog.generate_series(
          v_opening::TIMESTAMP, v_before - INTERVAL '1 month', INTERVAL '1 month') AS m(starts)
       WHERE EXISTS (
         SELECT 1 FROM private.native_shared_cost_left(
           p_ctx.tenant_id, v_entity, v_books.native_preparation, m.starts::DATE))
    ),
    'fees_not_released', (
$old$,
       $new$      p_ctx.tenant_id, v_entity, v_books.native_preparation, v_before),
    'fees_not_released', (
$new$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 6,
       $old$  ) OPERATOR(pg_catalog.||) private.accounting_terms_not_decided(
    p_ctx.tenant_id, v_entity, v_opening, v_before);
$old$,
       $new$  ) OPERATOR(pg_catalog.||) private.accounting_terms_not_decided(
    p_ctx.tenant_id, v_entity, v_opening, v_before)
    OPERATOR(pg_catalog.||) (
      SELECT pg_catalog.jsonb_build_object(
               'shared_cost_months', pg_catalog.count(*),
               'shared_cost_month_starts', COALESCE(
                 pg_catalog.jsonb_agg(u.starts ORDER BY u.starts DESC) FILTER (WHERE u.place <= 24),
                 '[]'::JSONB),
               'more_shared_cost_months', pg_catalog.count(*) > 24)
        FROM (
          SELECT m.starts::DATE AS starts,
                 pg_catalog.row_number() OVER (ORDER BY m.starts DESC) AS place
            FROM pg_catalog.generate_series(
              v_opening::TIMESTAMP, v_before - INTERVAL '1 month', INTERVAL '1 month') AS m(starts)
           WHERE EXISTS (
             SELECT 1 FROM private.native_shared_cost_left(
               p_ctx.tenant_id, v_entity, v_books.native_preparation, m.starts::DATE))
        ) AS u
    );
$new$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 1,
       $old$  v_today DATE;
$old$,
       $new$  v_today DATE;
  v_currency TEXT;
$new$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 2,
       $old$  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
$old$,
       $new$  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE,
         le.currency
    INTO v_today, v_currency
$new$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 3,
       $old$  RETURN v_scope OPERATOR(pg_catalog.||) v_report$old$,
       $new$  RETURN v_scope OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object('currency', v_currency)
    OPERATOR(pg_catalog.||) v_report$new$),
      ('private.native_shared_cost_left(uuid,uuid,bigint,date)', 1,
       $old$AND e.entry_date < p_period_start + INTERVAL '1 month'
$old$,
       $new$AND e.entry_date < (p_period_start + INTERVAL '1 month')::DATE
$new$),
      ('private.accounting_report_figures(uuid,uuid,bigint,date,date)', 1,
       $old$AND e.entry_date < p_last_month + INTERVAL '1 month'
$old$,
       $new$AND e.entry_date < (p_last_month + INTERVAL '1 month')::DATE
$new$),
      ('private.accounting_report_figure_lines(uuid,uuid,bigint,date,uuid,bigint,date,date,text[],uuid,uuid,text,text,uuid,integer)', 1,
       $old$AND e.entry_date < p_last_month + INTERVAL '1 month'
$old$,
       $new$AND e.entry_date < (p_last_month + INTERVAL '1 month')::DATE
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

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

COMMIT;
