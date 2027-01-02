-- AL-3702. Never erase what a posted entry is about, nor terms that were decided for a Fund
-- before it had a gift.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE private.accounting_entry_subjects, private.accounting_terms_decisions
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entry_subjects) THEN
    RAISE EXCEPTION 'named_entries_already_posted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.accounting_terms_decisions AS d WHERE d.read_from_line_id IS NULL
  ) THEN
    RAISE EXCEPTION 'terms_decided_without_a_gift';
  END IF;
END;
$empty$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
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
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $old$  v_built JSONB[] := '{}';
  v_subjects JSONB;
BEGIN$old$,
       $new$  v_built JSONB[] := '{}';
BEGIN$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 2,
       $old$     OR (p_origin <> 'source_fact'
         -- Only Core itself builds subjects. The gift's own entry says toward whom it was.
         AND NOT (p_origin = 'by_hand' AND pg_catalog.jsonb_exists(p_request, 'subjects'))
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)'))$old$,
       $new$     OR (p_origin <> 'source_fact'
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)'))$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 3,
       $old$    pg_catalog.sha256(pg_catalog.convert_to(
      COALESCE(p_request -> 'asked', p_request)::TEXT, 'UTF8')), 'hex');$old$,
       $new$    pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex');$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 4,
       $old$      WHEN entry.correction = 'adjustment' AND EXISTS (
        SELECT 1 FROM private.accounting_entry_subjects AS s
         WHERE s.tenant_id = p_tenant_id AND s.entry_id = v_original.id)
        THEN '{"reason": "entry_is_named"}'::JSONB
      WHEN (p_origin = 'restriction_release') <> (v_original.origin = 'restriction_release')
        THEN '{"reason": "entry_is_release"}'::JSONB$old$,
       $new$      WHEN (p_origin = 'restriction_release') <> (v_original.origin = 'restriction_release')
        THEN '{"reason": "entry_is_release"}'::JSONB$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 5,
       $old$    ELSE p_request -> 'lines' END;
  v_subjects := CASE WHEN p_origin <> 'by_hand' THEN NULL
    WHEN entry.correction = 'reversal' THEN (
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.ordinal)
        FROM private.accounting_entry_subjects AS s
       WHERE s.tenant_id = p_tenant_id AND s.entry_id = v_original.id)
    ELSE p_request -> 'subjects' END;
$old$,
       $new$    ELSE p_request -> 'lines' END;
$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 6,
       $old$      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        WHEN v_subjects IS NOT NULL AND v_role = ANY (private.accounting_subject_roles()) THEN NULL
        ELSE$old$,
       $new$      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        ELSE$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 7,
       $old$  v_found := private.accounting_named_problems(entry, lines, v_subjects,
    v_found || private.native_restriction_problems(
      entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order')))$old$,
       $new$  v_found := v_found || private.native_restriction_problems(
    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'))$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 1,
       $old$  p_origin TEXT := v_entry.origin;
  v_subjects TEXT;
BEGIN$old$,
       $new$  p_origin TEXT := v_entry.origin;
BEGIN$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 2,
       $old$  v_subjects := private.accounting_store_subjects(v_entry, v_request);

  INSERT INTO public.audit_logs ($old$,
       $new$  INSERT INTO public.audit_logs ($new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 3,
       $old$           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN v_subjects IS NOT NULL
           THEN pg_catalog.jsonb_build_object('subjects_sha256', v_subjects) ELSE '{}'::JSONB END
  );$old$,
       $new$           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
  );$new$),
      ('private.accounting_entry_complete()', 1,
       $old$       AND (l.donor_restriction <> ALL (r.donor_restrictions)
            OR ((private.native_entry_role_problem(l.account_role, NEW.origin) IS NOT NULL
                 OR (l.missionary_id IS NOT NULL AND NEW.origin <> 'source_fact'))
                AND (NEW.origin <> 'by_hand'
                     OR l.account_role <> ALL (private.accounting_subject_roles()))))
  ) OR NOT private.accounting_named_lines_hold(
         NEW.tenant_id, NEW.id, NEW.origin, NEW.correction, NEW.corrects_entry_id) THEN$old$,
       $new$       AND (private.native_entry_role_problem(l.account_role, NEW.origin) IS NOT NULL
            OR l.donor_restriction <> ALL (r.donor_restrictions)
            OR (l.missionary_id IS NOT NULL AND NEW.origin <> 'source_fact'))
  ) THEN$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 1,
       $old$                AND i.source_event = 'gift_posted')
           -- For a gift from another system it is the entry by hand that names it.
           OR EXISTS (
             SELECT 1 FROM private.accounting_entry_subjects AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.gift_id = p_posted_gift_id
                AND s.act = 'gift_from_history') AS has_entry$old$,
       $new$                AND i.source_event = 'gift_posted') AS has_entry$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 2,
       $old$       AND o.balance <> 0
     UNION ALL
    -- Entries by hand that name the gift, or the liability the opening holds for it.
    SELECT s.posted_gift_line_id,
           CASE WHEN l.account_role IN ('contribution_income', 'gift_in_kind_income')
             THEN 'named_income' ELSE l.account_role END,
           l.fund_id, l.missionary_id, l.donor_restriction,
           COALESCE(l.credit_amount, -l.debit_amount)
      FROM private.accounting_entry_subjects AS s
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
     WHERE s.tenant_id = p_tenant_id
       AND s.gift_id = ANY (ARRAY(
         SELECT pg_catalog.unnest(ARRAY[g.id, g.donation_id])
           FROM public.posted_gifts AS g
          WHERE g.tenant_id = p_tenant_id AND g.id = p_posted_gift_id))
  ), sorted AS ($old$,
       $new$       AND o.balance <> 0
  ), sorted AS ($new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 3,
       $old$IN ('contribution_income', 'refund', 'dispute', 'named_income') THEN 'revenue'$old$,
       $new$IN ('contribution_income', 'refund', 'dispute') THEN 'revenue'$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 4,
       $old$   GROUP BY 1, 2, 3, 4, 5, 6
  HAVING pg_catalog.sum(s.net) <> 0
     -- Revenue of a gift from before the opening is in the net assets of the opening, which
     -- names no gift, so only what the opening holds as a liability can be told. Unless a
     -- condition was met since: that entry says what income it brought. A refund may have
     -- taken more than that, out of the net assets of the opening.
     AND (pg_catalog.bool_and(s.has_entry OR s.stands_as = 'liability')
          OR pg_catalog.bool_or(s.account_role = 'named_income') AND pg_catalog.sum(s.net) > 0);$old$,
       $new$     -- Revenue of a gift from before the opening is in the net assets of the opening, which
     -- names no gift, so only what the opening holds as a liability can be told.
     AND (s.has_entry OR s.stands_as = 'liability')
   GROUP BY 1, 2, 3, 4, 5, 6
  HAVING pg_catalog.sum(s.net) <> 0;$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$ p.part #>> '{moves_to,free}' = 'false'
      -- What comes back goes where its refund or loss took it from, once that one is booked.
      ) AND v_fact.event NOT IN ('refund_returned', 'dispute_won_after_loss')
        AND NOT private.accounting_named_restriction_known(
          p_tenant_id, p_legal_entity_id, opening_date, approved_at, v_fact.posted_gift_id,
          v_known -> 'turns', v_fact.refund_id, v_known -> 'lines') THEN
        v_reason := 'opening_restriction_unknown';$old$,
       $new$ p.part #>> '{moves_to,free}' = 'false'
      ) THEN
        v_reason := 'opening_restriction_unknown';$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 1,
       $old$     AND g.id = CASE
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
       -- What comes back to a gift of the opening goes where its refund took it from.
       WHEN i.source_event IN ('refund_returned', 'dispute_won_after_loss')
            AND i.returns_intent_id IS NOT NULL THEN i.returns_intent_id
       ELSE i.id END
   -- A gift of the opening has no entry of its own, so its refund carries the terms.
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(
           g.intent_content::JSONB #> '{eligibility,lines}',
           NULLIF(g.intent_content::JSONB -> 'terms', 'null'::JSONB))) AS a(answer)$old$,
       $new$     AND g.id = CASE WHEN i.gift_intent_id IS NULL THEN i.id ELSE i.gift_intent_id END
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
           g.intent_content::JSONB #> '{eligibility,lines}') AS a(answer)$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$             private.accounting_named_evidence(a.entry) AND CASE
               WHEN (a.entry).origin = 'by_hand' THEN $old$,
       $new$             CASE
               WHEN (a.entry).origin = 'by_hand' THEN $new$),
      ('private.accounting_entry_restrictions_complete()', 1,
       $old$           AND l.restriction_key IS NOT NULL
           -- A gift line brings the restriction it was booked with, and its own check asks for it.
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_entry_subjects AS s
              WHERE s.tenant_id = l.tenant_id
                AND s.entry_id = l.entry_id
                AND s.ordinal = l.ordinal
                AND s.posted_gift_line_id IS NOT NULL)
           AND (NEW.origin <> 'fund_transfer'$old$,
       $new$           AND l.restriction_key IS NOT NULL
           AND (NEW.origin <> 'fund_transfer'$new$),
      ('private.accounting_line_terms(jsonb)', 1,
       $old$  -- A gift from another system had no intake here, and its import kept no words.
  IF ((p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
       OR p_snapshot #>> '{donor_terms,evidence,kind}' = 'import_row')
      AND ($old$,
       $new$  IF (p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
      AND ($new$),
      ('private.accounting_terms_sets(uuid,uuid,date)', 1,
       $old$      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id$old$,
       $new$      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id$new$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 1,
       $old$    -- Without a gift there are no words to read, but Finance can say what one will mean.
    -- Nobody records a gift by hand to a Fund that Asym keeps for itself.
    WHEN v_line.line_id IS NULL
         AND (p_terms_key = 'no_words_saved' AND v_fund.id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.funds AS f
            WHERE f.tenant_id = v_ctx.tenant_id AND f.id = v_fund.id
              AND f.fund_kind = 'system')) IS NOT TRUE
      THEN 'terms_not_found'$old$,
       $new$    WHEN v_line.line_id IS NULL THEN 'terms_not_found'$new$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 2,
       $old$    WHEN v_line.can_be_read IS FALSE THEN 'words_not_shown'$old$,
       $new$    WHEN v_line.can_be_read IS NOT TRUE THEN 'words_not_shown'$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $old$  WITH history AS MATERIALIZED (
    SELECT h.posted_gift_id, h.amount, h.state
      FROM private.accounting_history_gifts(
             p_tenant_id, p_legal_entity_id, p_native_preparation, NULL,
             (p_month + INTERVAL '1 month')::DATE) AS h
  ), opening AS ($old$,
       $new$  WITH opening AS ($new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 2,
       $old$    SELECT g.id, g.gift_date, COALESCE(h.amount, g.amount) AS amount, g.currency, h.state,
$old$,
       $new$    SELECT g.id, g.gift_date, g.amount, g.currency,
$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 3,
       $old$      FROM public.posted_gifts AS g
      LEFT JOIN history AS h ON h.posted_gift_id = g.id
      LEFT JOIN public.payment_account_bindings AS b$old$,
       $new$      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 4,
       $old$       AND (h.posted_gift_id IS NOT NULL OR NOT g.recorded_outside_asym
$old$,
       $new$       AND NOT g.recorded_outside_asym
$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 5,
       $old$            AND s.action = 'imported_void'))
  )$old$,
       $new$            AND s.action = 'imported_void')
  )$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 6,
       $old$'state', COALESCE(f.state, k.kind))$old$,
       $new$'state', k.kind)$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 1,
       $old$    'named', (
      SELECT private.accounting_named_shown(
               v_ctx.tenant_id, v_entity, v_entry.native_preparation,
               pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s)), (
                 SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))
                   FROM private.accounting_entry_lines AS l
                  WHERE l.tenant_id = v_ctx.tenant_id AND l.entry_id = v_entry.id))
        FROM private.accounting_entry_subjects AS s
       WHERE s.tenant_id = v_ctx.tenant_id AND s.entry_id = v_entry.id
      HAVING pg_catalog.count(*) > 0
    ),
    'content_sha256', v_entry.content_sha256,
    'posted_at'$old$,
       $new$    'content_sha256', v_entry.content_sha256,
    'posted_at'$new$),
      ('tenant_guard.open_opening_file(uuid,uuid)', 1,
       $old$          AND f.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) AND NOT EXISTS (
       SELECT 1 FROM private.accounting_entry_subjects AS s
        WHERE s.tenant_id = v_ctx.tenant_id
          AND s.file_kind = 'opening_evidence'
          AND s.file_id = p_file_id
          AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN$old$,
       $new$          AND f.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN$new$)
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

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

DROP FUNCTION public.read_named_entry_choices(UUID, UUID, UUID, UUID);
DROP FUNCTION public.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION public.preview_named_entry(UUID, UUID, JSONB);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_named_entry_choices(UUID, UUID, UUID, UUID);
DROP FUNCTION tenant_guard.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.preview_named_entry(UUID, UUID, JSONB);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.accounting_named_check(tenant_guard.command_context, UUID, JSONB);
DROP FUNCTION private.accounting_named_evidence(private.accounting_entries);
DROP FUNCTION private.accounting_named_lines_hold(UUID, UUID, TEXT, TEXT, UUID);
DROP TRIGGER accounting_entry_subjects_hold ON private.accounting_entry_subjects;
DROP FUNCTION private.accounting_subject_holds();
DROP FUNCTION private.accounting_goods_and_days_hold(UUID, UUID);
DROP FUNCTION private.accounting_store_subjects(private.accounting_entries, JSONB);
DROP FUNCTION private.accounting_named_shown(UUID, UUID, BIGINT, JSONB, JSONB);
DROP FUNCTION private.accounting_named_problems(private.accounting_entries, JSONB, JSONB, JSONB[]);
DROP FUNCTION private.accounting_history_lines(UUID, UUID, BIGINT, JSONB);
DROP FUNCTION private.accounting_moved_lines(UUID, UUID, BIGINT, JSONB);
DROP FUNCTION private.accounting_named_asked(JSONB);
DROP FUNCTION private.accounting_named_expense_valid(JSONB);
DROP FUNCTION private.accounting_history_gifts(UUID, UUID, BIGINT, UUID[], DATE);
DROP FUNCTION private.accounting_named_restriction_known(UUID, UUID, DATE, TIMESTAMPTZ, UUID, JSONB, UUID, JSONB);
DROP FUNCTION private.accounting_gift_parts(UUID, UUID, BIGINT, UUID[], INTEGER[], BOOLEAN);
DROP FUNCTION private.accounting_posted_terms(UUID, UUID, UUID, TIMESTAMPTZ);
DROP FUNCTION private.accounting_opening_standing(UUID, UUID, BIGINT, INTEGER[]);
DROP FUNCTION private.accounting_subjects_digest(UUID, UUID);
DROP FUNCTION private.accounting_subject_content(private.accounting_entry_subjects);
DROP FUNCTION private.accounting_subject_roles();
DROP TABLE private.accounting_entry_subjects;
ALTER TABLE private.accounting_terms_decisions
  DROP CONSTRAINT accounting_terms_decisions_read_check,
  ALTER COLUMN read_from_line_id SET NOT NULL;
COMMIT;
NOTIFY pgrst, 'reload schema';
