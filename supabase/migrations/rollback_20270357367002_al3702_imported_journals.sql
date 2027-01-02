-- AL-3702. Never erase evidence of a posted journal.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Fee rules use the journal plan. Named entries and loans use its entry writer.
DO $dependents$
BEGIN
  IF pg_catalog.to_regprocedure('private.fund_pays_processing_fees(uuid,uuid)') IS NOT NULL
     OR pg_catalog.to_regclass('private.accounting_entry_subjects') IS NOT NULL
     OR pg_catalog.to_regclass('private.accounting_fund_loans') IS NOT NULL THEN
    RAISE EXCEPTION 'journal_writers_still_installed' USING ERRCODE = '23514';
  END IF;
END;
$dependents$;
LOCK TABLE private.accounting_journal_imports, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_journal_imports) THEN
    RAISE EXCEPTION 'journals_already_imported';
  END IF;
  IF EXISTS (SELECT 1 FROM private.accounting_entries WHERE hand_separate_from IS NOT NULL) THEN
    RAISE EXCEPTION 'separate_hand_entries_exist' USING ERRCODE = '23514';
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
      ('tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)', 70,
       $old$FROM private.accounting_hand_check($old$,
       $new$FROM private.native_entry_check($new$),
      ('tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)', 71,
       $old$private.accounting_hand_request(p_entry)$old$,
       $new$private.native_entry_request(p_entry)$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 72,
       $old$v_request JSONB := CASE WHEN p_origin = 'by_hand' THEN private.accounting_hand_request(p_entry)
    ELSE private.native_entry_request_within($old$,
       $new$v_request JSONB := private.native_entry_request_within($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 73,
       $old$WHEN 'source_fact' THEN 1000 ELSE 200 END) END;$old$,
       $new$WHEN 'source_fact' THEN 1000 ELSE 200 END);$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 74,
       $old$FROM private.accounting_hand_check($old$,
       $new$FROM private.native_entry_check($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 75,
       $old$  IF (v_check.refusals #>> '{0,reason}') IN ('same_by_hand', 'separate_changed')
     AND v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_check.refusals <> '[]'::JSONB THEN$old$,
       $new$  IF v_check.refusals <> '[]'::JSONB THEN$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 60,
       $old$    ) || CASE WHEN p_origin IN ('by_hand', 'restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      -- Restoring the exact balances by reversal does not restore an earlier approval.$old$,
       $new$    ) || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      -- Restoring the exact balances by reversal does not restore an earlier approval.$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 61,
       $old$           AND prior.request_sha256 = entry.request_sha256
      )) ELSE '{}'::JSONB END
    || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      'restrictions', ($old$,
       $new$           AND prior.request_sha256 = entry.request_sha256
      ),
      'restrictions', ($new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 9,
       $old$        'restrictions', private.accounting_entry_classes() -> v_role -> 'restrictions',$old$,
       $new$        'restrictions', (
          SELECT pg_catalog.to_jsonb(r.donor_restrictions)
            FROM private.accounting_account_roles() AS r
           WHERE r.account_role = v_role
        ),$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 10,
       $old$  IF p_origin='by_hand' AND v_original.id IS NOT NULL AND v_next IS NULL THEN
    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'reason','entry_replaced','entry_id',m.latest,'imported',m.imported,'reference',m.other_ref,'match',m.difference))
        FROM private.accounting_journal_matches(p_tenant_id,p_legal_entity_id,'{}',v_original.id,lines) m
       ORDER BY m.payment_rank,m.other_ref LIMIT 1);
  END IF;

  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN$old$,
       $new$  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 11,
       $old$    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),
    'journal_import', (
      SELECT pg_catalog.jsonb_build_object('source',i.source,'version',i.version,
               'imported_at',i.imported_at,'imported_by_name',NULLIF(
                 private.profile_display_name(i.imported_by),i.imported_by::TEXT))
        FROM private.accounting_imported_journals AS j
        JOIN private.accounting_journal_imports AS i ON i.tenant_id = j.tenant_id AND i.command_id = j.command_id
       WHERE j.tenant_id = v_ctx.tenant_id AND i.legal_entity_id = v_entity AND v_entry.id IN (j.entry_id,j.turn_id)
    ),$old$,
       $new$    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 0,
       $old$|| CASE WHEN (p_entry).hand_separate_from IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('hand_separate_from', (p_entry).hand_separate_from) END
    || CASE WHEN (SELECT pg_catalog.jsonb_path_exists(
                    p_lines, '$[*].restriction_key ? (@ != null)'))$old$,
       $new$|| CASE WHEN pg_catalog.jsonb_path_exists(
                    p_lines, '$[*].restriction_key ? (@ != null)')$new$),
      ('private.native_expense_problems(text,text,text)', 1,
       $old$WHEN p_account_role = 'expense' OR p_account_role <> 'bank' AND EXISTS (
             SELECT 1 FROM private.accounting_account_roles()$old$,
       $new$WHEN EXISTS (
             SELECT 1 FROM private.accounting_account_roles()$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$WHEN (a.entry).origin = 'by_hand' THEN private.accounting_journal_evidence(a.entry) AND NOT EXISTS ($old$,
       $new$WHEN (a.entry).origin = 'by_hand' THEN NOT EXISTS ($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 3,
       $old$  RETURN private.accounting_store_entry(
    v_check.entry, v_check.lines, p_person, v_request, p_command_id, p_correlation_id);$old$,
       $new$  v_entry := v_check.entry;
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.content_seal := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  -- The lines hold their Funds by a foreign key, one after the other. Giving closes a Fund
  -- together with the pinned ones in the order of their IDs, so the books take that order.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = p_tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(fund_id UUID))
    ORDER BY f.id
      FOR KEY SHARE;

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, missionary_id, donor_restriction, expense_function, activity_region,
    restriction_key, evidence_entry_id, evidence_ordinal, evidence_on
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function,
         l.activity_region, l.restriction_key, l.evidence_entry_id, l.evidence_ordinal,
         l.evidence_on
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      expense_function TEXT, activity_region TEXT, restriction_key TEXT,
      evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    p_tenant_id, v_entry.posted_by, 'accounting_entry_posted', 'accounting_entry',
    v_entry.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_entry.posted_by_assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', v_entry.native_preparation,
      'origin', v_entry.origin,
      'entry_kind', v_entry.entry_kind,
      'entry_date', v_entry.entry_date,
      'amount', v_entry.amount / CASE WHEN p_origin = 'fund_transfer' THEN 2 ELSE 1 END,
      'correction', v_entry.correction,
      'corrects_entry_id', v_entry.corrects_entry_id,
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ) || CASE WHEN pg_catalog.jsonb_exists(v_request, 'other_order')
           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN pg_catalog.jsonb_exists(v_request, 'same_terms')
                    AND private.native_transfer_compares(
                      p_tenant_id, p_legal_entity_id, v_entry.native_preparation, v_check.lines)
           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 4,
       $old$  IF p_origin IN ('opening', 'source_fact') THEN
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$old$,
       $new$  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 5,
       $old$      entry.posting_intent_id) AS r;
  END IF;$old$,
       $new$      entry.posting_intent_id) AS r;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 6,
       $old$  v_named JSONB;
  v_built JSONB[] := '{}';$old$,
       $new$  v_named JSONB;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 7,
       $old$    v_built := pg_catalog.array_append(v_built, pg_catalog.jsonb_build_object($old$,
       $new$    lines := lines || pg_catalog.jsonb_build_object($new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 8,
       $old$      'evidence_on', v_line.evidence_on));
  END LOOP;
  lines := pg_catalog.to_jsonb(v_built);$old$,
       $new$      'evidence_on', v_line.evidence_on);
  END LOOP;$new$)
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

DROP FUNCTION public.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.accounting_store_entry(private.accounting_entries,JSONB,tenant_guard.command_context,JSONB,UUID,UUID);
DROP FUNCTION private.accounting_journal_plan(tenant_guard.command_context,UUID,JSONB,JSONB);
DROP FUNCTION private.accounting_journal_evidence(private.accounting_entries);
DROP FUNCTION private.accounting_hand_check(UUID,UUID,TEXT,tenant_guard.command_context,JSONB);
DROP FUNCTION private.accounting_hand_request(JSONB);
DROP FUNCTION private.accounting_entry_classes();
DROP FUNCTION private.accounting_journal_lines(JSONB,BOOLEAN);
DROP FUNCTION private.accounting_journal_matches(UUID,UUID,JSONB[],UUID,JSONB);
DROP FUNCTION private.accounting_bill_lines(JSONB);
DROP FUNCTION private.accounting_journal_digest(JSONB);
DROP TABLE private.accounting_imported_journals;
DROP TABLE private.accounting_journal_imports;
DROP FUNCTION private.accounting_journal_key(TEXT);
ALTER TABLE private.accounting_entries DROP COLUMN hand_separate_from;
COMMIT;
NOTIFY pgrst, 'reload schema';
