-- Rollback for 20270357366920_al3702_clearer_doorway.sql.
--
-- Gives the five functions the text they had before it, byte for byte. The release that reads
-- the new fields goes on without them: they are optional in its answers, and a month before the
-- books is then an unknown month again. No stored fact is changed.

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
       $new$  v_before DATE;
  v_currency TEXT;
$new$,
       $old$  v_before DATE;
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 2,
       $new$  SELECT le.currency INTO v_currency
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_ctx.tenant_id AND le.id = v_entity;

  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
$new$,
       $old$  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 3,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown')
      OPERATOR(pg_catalog.||) CASE WHEN v_before <= v_opening
        THEN pg_catalog.jsonb_build_object('opening_date', v_opening)
        ELSE '{}'::JSONB END;
$new$,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 4,
       $new$    'legal_entity_id', v_entity,
    'currency', v_currency,
    'entries', (
$new$,
       $old$    'legal_entity_id', v_entity,
    'entries', (
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 5,
       $new$      p_ctx.tenant_id, v_entity, v_books.native_preparation, v_before),
    'fees_not_released', (
$new$,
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
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 6,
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
$new$,
       $old$  ) OPERATOR(pg_catalog.||) private.accounting_terms_not_decided(
    p_ctx.tenant_id, v_entity, v_opening, v_before);
$old$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 1,
       $new$  v_today DATE;
  v_currency TEXT;
$new$,
       $old$  v_today DATE;
$old$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 2,
       $new$  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE,
         le.currency
    INTO v_today, v_currency
$new$,
       $old$  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
$old$),
      ('private.accounting_report(tenant_guard.command_context,uuid,date,date)', 3,
       $new$  RETURN v_scope OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object('currency', v_currency)
    OPERATOR(pg_catalog.||) v_report$new$,
       $old$  RETURN v_scope OPERATOR(pg_catalog.||) v_report$old$),
      ('private.native_shared_cost_left(uuid,uuid,bigint,date)', 1,
       $new$AND e.entry_date < (p_period_start + INTERVAL '1 month')::DATE
$new$,
       $old$AND e.entry_date < p_period_start + INTERVAL '1 month'
$old$),
      ('private.accounting_report_figures(uuid,uuid,bigint,date,date)', 1,
       $new$AND e.entry_date < (p_last_month + INTERVAL '1 month')::DATE
$new$,
       $old$AND e.entry_date < p_last_month + INTERVAL '1 month'
$old$),
      ('private.accounting_report_figure_lines(uuid,uuid,bigint,date,uuid,bigint,date,date,text[],uuid,uuid,text,text,uuid,integer)', 1,
       $new$AND e.entry_date < (p_last_month + INTERVAL '1 month')::DATE
$new$,
       $old$AND e.entry_date < p_last_month + INTERVAL '1 month'
$old$)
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
