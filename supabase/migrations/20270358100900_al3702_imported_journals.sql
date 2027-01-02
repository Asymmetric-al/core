-- LOCK-REVIEWED: issue=AL-3702 New empty tables reference the entries and tenants by key.
-- AL-3702: payroll and other journals from a file.
-- 1. Keep a person's column and code choices with each import and its version.
--    Keep only its length and digest. No file or employee list enters the books.
-- 2. Under the same books lock as a release, compare references and economic content,
--    then post every journal and offset through the writer of entries by hand.
-- 3. Bind each imported entry to the file and mapping when checking a restore.
--
-- Locks. Brief key locks for new foreign keys and catalog locks for the functions.
-- Recovery. A failure rolls back the whole file. After commit a second run stops at
-- CREATE FUNCTION private.accounting_journal_key with SQLSTATE 42723. Check with
-- SELECT to_regclass('private.accounting_journal_imports') IS NOT NULL;
-- Down: rollback_20270358100900_al3702_imported_journals.sql, before the first import.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.accounting_entries ADD COLUMN hand_separate_from UUID[];
GRANT SELECT (hand_separate_from) ON TABLE private.accounting_entries TO tenant_guard;

CREATE FUNCTION private.accounting_journal_key(p_spelling TEXT)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT pg_catalog.lower(pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.normalize(p_spelling, 'NFKC'), '[[:space:]]+', ' ', 'g')));
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_key(TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_key(TEXT) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_key(TEXT) IS
  'The comparison form of a source or reference. The books keep its original spelling (AL-3702).';

CREATE TABLE private.accounting_journal_imports (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  command_id UUID NOT NULL,
  source TEXT NOT NULL CHECK (length(source) BETWEEN 1 AND 100),
  source_key TEXT GENERATED ALWAYS AS (private.accounting_journal_key(source)) STORED,
  version INTEGER NOT NULL CHECK (version > 0),
  mapping JSONB NOT NULL,
  set_by UUID NOT NULL,
  set_at TIMESTAMPTZ NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  file_sha256 TEXT NOT NULL CHECK (file_sha256 ~ '^[a-f0-9]{64}$'),
  request_sha256 TEXT NOT NULL,
  imported_by UUID NOT NULL,
  imported_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id) REFERENCES public.legal_entities(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX accounting_journal_mapping ON private.accounting_journal_imports
  (tenant_id, legal_entity_id, source_key, version DESC);
COMMENT ON TABLE private.accounting_journal_imports IS
  'One file a person posted, including the mapping version in force for it. Never the file itself (AL-3702).';

CREATE TABLE private.accounting_imported_journals (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  command_id UUID NOT NULL,
  entry_id UUID NOT NULL,
  turn_id UUID,
  reference TEXT NOT NULL,
  reference_key TEXT GENERATED ALWAYS AS (private.accounting_journal_key(reference)) STORED,
  journal_date DATE NOT NULL,
  lines_sha256 TEXT NOT NULL,
  facts UUID[] NOT NULL,
  first_payment UUID GENERATED ALWAYS AS (facts[1]) STORED,
  annotations JSONB NOT NULL,
  separate_from UUID[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, entry_id),
  UNIQUE (tenant_id, turn_id),
  UNIQUE (tenant_id, command_id, reference),
  FOREIGN KEY (tenant_id, command_id) REFERENCES private.accounting_journal_imports(tenant_id, command_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, entry_id) REFERENCES private.accounting_entries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, turn_id) REFERENCES private.accounting_entries(tenant_id, id) ON DELETE RESTRICT
);
CREATE INDEX accounting_journal_reference ON private.accounting_imported_journals (tenant_id, reference_key);
CREATE INDEX accounting_journal_payments ON private.accounting_imported_journals (tenant_id,first_payment)
  WHERE first_payment IS NOT NULL;
CREATE INDEX accounting_journal_more_payments ON private.accounting_imported_journals (tenant_id)
  WHERE pg_catalog.cardinality(facts)>1;
COMMENT ON TABLE private.accounting_imported_journals IS
  'The posting and optional next-month offset of one reference. Named payment facts and file rows follow the entry line numbers (AL-3702).';

ALTER TABLE private.accounting_journal_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_journal_imports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_journal_imports FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_journal_imports TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.accounting_journal_imports
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER accounting_journal_imports_no_mutate BEFORE UPDATE OR DELETE ON private.accounting_journal_imports
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_journal_imports_no_truncate BEFORE TRUNCATE ON private.accounting_journal_imports
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_journal_imports
  ENABLE ALWAYS TRIGGER accounting_journal_imports_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_journal_imports_no_truncate;

ALTER TABLE private.accounting_imported_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_imported_journals FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_imported_journals FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_imported_journals TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.accounting_imported_journals
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER accounting_imported_journals_no_mutate BEFORE UPDATE OR DELETE ON private.accounting_imported_journals
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_imported_journals_no_truncate BEFORE TRUNCATE ON private.accounting_imported_journals
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_imported_journals
  ENABLE ALWAYS TRIGGER accounting_imported_journals_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_imported_journals_no_truncate;

CREATE FUNCTION private.accounting_journal_digest(p_value JSONB)
RETURNS TEXT LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_value::TEXT, 'UTF8')), 'hex');
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_digest(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_digest(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_digest(JSONB) IS
  'Fingerprint of a canonical journal, preview or import record (AL-3702).';

-- Signed totals by ledger dimension. The same representation compares a
-- proposed journal, a corrected booking and the lines an undo would restore.
CREATE FUNCTION private.accounting_journal_lines(p_lines JSONB,p_sides BOOLEAN DEFAULT FALSE)
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_agg(t.dimension || pg_catalog.jsonb_build_object('cents',t.net) ORDER BY t.dimension)
    FROM (
      SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
               'accountId',l.account_id,'fundId',l.fund_id,'purpose',l.expense_function,'region',l.activity_region,
               'restriction',l.donor_restriction,'restrictionKey',l.restriction_key,'worker',l.missionary_id,
               'debit',CASE WHEN p_sides THEN l.debit_amount IS NOT NULL END)) AS dimension,
             pg_catalog.sum(COALESCE(l.debit_amount,-l.credit_amount)) AS net
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          account_id UUID, fund_id UUID, expense_function TEXT, activity_region TEXT, donor_restriction TEXT,
          restriction_key TEXT, missionary_id UUID, debit_amount BIGINT, credit_amount BIGINT)
       GROUP BY 1 HAVING pg_catalog.sum(COALESCE(l.debit_amount,-l.credit_amount)) <> 0
    ) AS t;
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_lines(JSONB,BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_lines(JSONB,BOOLEAN) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_lines(JSONB,BOOLEAN) IS
  'What remains per account, Fund, function, region, restriction, key and worker (AL-3702).';

-- A correction to the classification leaves the bill itself unchanged.
-- Only a move inside accounts and Funds needs the finer comparison.
CREATE FUNCTION private.accounting_bill_lines(p_balance JSONB)
RETURNS JSONB LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  WITH net AS (
    SELECT l."accountId", l."fundId", l.purpose, l.region,
           GROUPING(l.purpose) AS level, pg_catalog.sum(l.cents) AS cents
      FROM pg_catalog.jsonb_to_recordset(p_balance) AS l(
        "accountId" UUID, "fundId" UUID, purpose TEXT, region TEXT, cents NUMERIC)
     GROUP BY l."accountId", l."fundId", GROUPING SETS ((), (l.purpose, l.region))
    HAVING pg_catalog.sum(l.cents) <> 0
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'accountId', n."accountId", 'fundId', n."fundId", 'purpose', n.purpose,
           'region', n.region, 'cents', n.cents)
           ORDER BY n."accountId", n."fundId", n.purpose, n.region)
    FROM net AS n GROUP BY n.level ORDER BY n.level DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.accounting_bill_lines(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_bill_lines(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_bill_lines(JSONB) IS
  'Compare a bill by account and Fund, or an internal move by function and region (AL-3702).';

CREATE FUNCTION private.accounting_journal_matches(
  p_tenant_id UUID, p_entity UUID, p_plans JSONB[], p_undo UUID DEFAULT NULL, p_lines JSONB DEFAULT NULL
)
RETURNS TABLE(n BIGINT, reason TEXT, latest UUID, replay JSONB, balance JSONB, difference TEXT, payment UUID, other_ref TEXT,
              root_id UUID, payment_rank INTEGER, imported BOOLEAN)
LANGUAGE sql STABLE SET search_path = '' SET jit = off AS $$
  -- The recursive plan's estimates trigger seconds of JIT compilation even
  -- for an empty file. Bound the setting to this comparison.
  WITH RECURSIVE ancestors(id,parent) AS (
    SELECT e.id,e.corrects_entry_id FROM private.accounting_entries e
     WHERE e.tenant_id=p_tenant_id AND e.legal_entity_id=p_entity AND e.id=p_undo AND e.corrects_entry_id IS NOT NULL
    UNION ALL
    SELECT e.id,e.corrects_entry_id FROM ancestors a
      JOIN private.accounting_entries e ON e.tenant_id=p_tenant_id AND e.id=a.parent
  ), restored AS (
    SELECT private.accounting_journal_lines(p_lines || pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))) AS balance
      FROM ancestors a JOIN private.accounting_entry_lines l ON l.tenant_id=p_tenant_id AND l.entry_id=a.id
  ), proposals AS (
    SELECT p.n, p.plan ->> 'source' AS source, private.accounting_journal_key(p.plan ->> 'reference') AS ref,
           (m.move #>> '{entry,entry_date}')::DATE AS day, NULLIF(m.move -> 'balance','null'::JSONB) AS balance,
           ARRAY(SELECT pg_catalog.jsonb_array_elements_text(p.plan -> 'facts')::UUID) AS facts,
           m.move #>> '{entry,entry_kind}' AS kind, (p.plan #> '{moves,1}') IS NOT NULL AS paired,
           m.side, p.plan ->> 'signature' AS original, NULL::UUID AS own, NULL::UUID AS journal, '{}'::UUID[] AS separate,
           (p.plan #>> '{moves,0,entry,entry_date}')::DATE AS journal_day,p.plan ->> 'order' AS date_order
      FROM pg_catalog.unnest(p_plans) WITH ORDINALITY p(plan,n)
      LEFT JOIN LATERAL pg_catalog.jsonb_array_elements(p.plan -> 'moves') WITH ORDINALITY m(move,side) ON TRUE
    UNION ALL
    SELECT 1,i.source_key,private.accounting_journal_key(e.reference),e.entry_date,r.balance,
           j.facts,e.entry_kind,j.turn_id IS NOT NULL,1,NULL,a.id,j.entry_id,COALESCE(j.separate_from,e.hand_separate_from),
           COALESCE(j.journal_date,e.entry_date),i.mapping ->> 'dateOrder'
      FROM ancestors a CROSS JOIN restored r
      JOIN private.accounting_entries e ON e.tenant_id=p_tenant_id AND e.id=a.id
      LEFT JOIN private.accounting_imported_journals j ON j.tenant_id=p_tenant_id AND a.id IN (j.entry_id,j.turn_id)
      LEFT JOIN private.accounting_journal_imports i ON i.tenant_id=p_tenant_id AND i.command_id=j.command_id
     WHERE a.parent IS NULL AND r.balance IS NOT NULL
  ), asked AS MATERIALIZED (
    -- An accrual's offset carries the reference of the original day.
    SELECT p.*,private.accounting_bill_lines(p.balance) AS bill,p.ref<>p.journal_day::TEXT AND NOT (
      (p.date_order IS DISTINCT FROM 'ymd' AND p.ref ~ '^[0-9]{1,2}[./-][0-9]{1,2}[./-][0-9]{4}$'
       AND (COALESCE(p.date_order,'dmy')='dmy' AND pg_catalog.translate(p.ref,'./-','')=pg_catalog.to_char(p.journal_day,'DDMMYYYY')
         OR COALESCE(p.date_order,'mdy')='mdy' AND pg_catalog.translate(p.ref,'./-','')=pg_catalog.to_char(p.journal_day,'MMDDYYYY')))
       OR (COALESCE(p.date_order,'ymd')='ymd' AND pg_catalog.translate(p.ref,'./-','')=pg_catalog.to_char(p.journal_day,'YYYYMMDD'))
    ) AS meaningful FROM proposals p
  ), requested AS (
    SELECT a.n,pg_catalog.unnest(a.facts) AS id FROM asked a WHERE a.side IS DISTINCT FROM 2
  ), related(n,id,linked,priority) AS (
    SELECT n,id,id,0 FROM requested
    UNION
    SELECT r.n,r.id,b.id,GREATEST(r.priority,link.priority) FROM related r
      JOIN private.external_payment_occurrences a ON a.tenant_id=p_tenant_id AND a.id=r.linked AND a.legal_entity_id=p_entity
      JOIN private.external_payment_occurrences fix ON fix.tenant_id=p_tenant_id AND fix.corrects_id IS NOT NULL
      JOIN private.external_payment_occurrences b ON b.tenant_id=p_tenant_id AND b.legal_entity_id=p_entity
       AND b.kind='payment' AND (b.id=fix.corrects_id OR (p_undo IS NOT NULL AND fix.corrects_id=a.id))
     CROSS JOIN LATERAL (
       -- A transfer can be reattributed before the mistaken record is corrected.
       -- Otherwise require a later record. One shared detail calls for a choice.
       SELECT CASE WHEN s.ref AND s.amount_day THEN 1
                   WHEN (CASE WHEN b.id=fix.corrects_id THEN a.recorded_at ELSE b.recorded_at END)<=fix.recorded_at THEN NULL
                   WHEN s.ref::INT+s.claim::INT+s.amount_day::INT>1 THEN 1
                   WHEN s.ref OR s.claim OR s.amount_day THEN 2 END AS priority
         FROM (
           SELECT COALESCE(NULLIF(private.accounting_journal_key(a.reference),'')=private.accounting_journal_key(b.reference),FALSE) AS ref,
                  (a.happened_on,a.amount_minor)=(b.happened_on,b.amount_minor) AS amount_day,
                  EXISTS (SELECT 1 FROM private.reimbursement_payment_coverage x
                            JOIN private.reimbursement_payment_coverage y ON y.tenant_id=x.tenant_id AND y.obligation_id=x.obligation_id
                           WHERE x.tenant_id=p_tenant_id AND x.occurrence_id=a.id AND y.occurrence_id=b.id) AS claim
         ) s OFFSET 0
     ) link WHERE link.priority IS NOT NULL
  ), payments AS MATERIALIZED (
    -- A plain UUID comparison can use its index under row security. Only
    -- multi-payment journals have further elements to search.
    SELECT r.n,r.id,j.entry_id,r.priority FROM related r
     CROSS JOIN LATERAL (SELECT entry_id FROM private.accounting_imported_journals
                         WHERE tenant_id=p_tenant_id AND first_payment=r.linked OFFSET 0) j
    UNION
    SELECT r.n,r.id,j.entry_id,r.priority FROM private.accounting_imported_journals j
     CROSS JOIN LATERAL pg_catalog.unnest(j.facts[2:]) f(id)
      JOIN related r ON r.linked=f.id
     WHERE j.tenant_id=p_tenant_id AND pg_catalog.cardinality(j.facts)>1 AND j.facts && ARRAY(SELECT linked FROM related)
  ), named AS MATERIALIZED (
    SELECT pg_catalog.unnest(ARRAY[j.entry_id,j.turn_id]) AS id FROM private.accounting_imported_journals j
      JOIN private.accounting_journal_imports i ON i.tenant_id=p_tenant_id AND i.command_id=j.command_id
     WHERE j.tenant_id=p_tenant_id AND i.legal_entity_id=p_entity
       AND j.reference_key IN (SELECT ref FROM asked)
       AND i.source_key IN (SELECT source FROM asked)
    UNION
    SELECT entry_id FROM payments
  ), candidates AS (
    SELECT e.id FROM private.accounting_entries e
     WHERE e.tenant_id=p_tenant_id AND e.legal_entity_id=p_entity AND e.corrects_entry_id IS NULL
       AND e.entry_date IN (SELECT day FROM asked)
    UNION
    SELECT id FROM named
  ), chain(root,id,depth) AS (
    SELECT id,id,0 FROM candidates WHERE id IS NOT NULL
    UNION ALL
    SELECT c.root,e.id,c.depth+1 FROM chain c
      JOIN private.accounting_entries e ON e.tenant_id=p_tenant_id AND e.corrects_entry_id=c.id
  ), amounts AS (
    SELECT c.root,GROUPING(l.expense_function,l.donor_restriction) AS level,
           pg_catalog.sum(COALESCE(l.debit_amount,-l.credit_amount)) AS net
      FROM chain c JOIN private.accounting_entry_lines l ON l.tenant_id=p_tenant_id AND l.entry_id=c.id
     GROUP BY c.root,l.account_id,l.fund_id, GROUPING SETS (
       (), (l.expense_function,l.activity_region),
       (l.expense_function,l.activity_region,l.donor_restriction,l.restriction_key,l.missionary_id))
  ), possible AS MATERIALIZED (
    SELECT root FROM amounts GROUP BY root,level
    HAVING pg_catalog.sum(net) FILTER (WHERE net>0) IN (
      SELECT pg_catalog.sum(l.cents) FROM asked a
       CROSS JOIN LATERAL (VALUES (a.balance,1),(a.bill,2)) AS b(lines,level)
       CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(b.lines) l(cents NUMERIC)
       WHERE l.cents>0 GROUP BY a.n,a.side,b.level)
    UNION
    SELECT id FROM named
    UNION
    SELECT e.id FROM private.accounting_entries e
     WHERE e.tenant_id=p_tenant_id AND e.legal_entity_id=p_entity AND e.corrects_entry_id IS NULL
       AND e.entry_date IN (SELECT day FROM asked)
       AND private.accounting_journal_key(e.reference) IN (SELECT ref FROM asked WHERE meaningful)
  ), totals AS (
    SELECT c.root,(pg_catalog.array_agg(c.id ORDER BY c.depth DESC))[1] AS latest,
           private.accounting_journal_lines(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))) AS balance
      FROM chain c JOIN private.accounting_entry_lines l ON l.tenant_id=p_tenant_id AND l.entry_id=c.id
     WHERE c.root IN (SELECT root FROM possible)
     GROUP BY c.root
  ), standing AS MATERIALIZED (
    SELECT t.*,e.entry_date AS day,private.accounting_journal_key(e.reference) AS ref,
           private.accounting_bill_lines(t.balance) AS bill,
           e.origin='by_hand' AND j.entry_id IS NULL AS by_hand,
           COALESCE(j.separate_from,e.hand_separate_from) AS separate_from,i.source_key AS source,
           j.entry_id,j.turn_id,e.reference,j.facts,j.lines_sha256,e.entry_kind AS kind,
           EXISTS (SELECT 1 FROM private.accounting_entries x
                    WHERE x.tenant_id=p_tenant_id AND x.corrects_entry_id IN (j.entry_id,j.turn_id)) AS corrected
      FROM totals t JOIN private.accounting_entries e ON e.tenant_id=p_tenant_id AND e.id=t.root
      LEFT JOIN private.accounting_imported_journals j ON j.tenant_id=p_tenant_id AND t.root IN (j.entry_id,j.turn_id)
      LEFT JOIN private.accounting_journal_imports i ON i.tenant_id=p_tenant_id AND i.command_id=j.command_id
     WHERE t.balance IS NOT NULL
  ), hits AS (
    SELECT a.n,s.latest,s.balance,s.entry_id,s.turn_id,s.reference,s.root,p.id,p.priority,a.journal,
           CASE WHEN a.source=s.source AND a.side=1 AND (a.ref=s.ref OR NOT a.meaningful AND same.content) THEN
             CASE WHEN s.corrected THEN 'correction_stands'
                  WHEN same.content THEN 'already_imported' ELSE 'reference_changed' END
                WHEN p.id IS NOT NULL THEN 'payment_booked' ELSE 'same_journal' END AS reason,
           CASE WHEN p_undo IS NOT NULL THEN
                  CASE WHEN a.day=s.day AND (a.balance=s.balance OR same.bill) THEN 'amounts'
                       WHEN p.id IS NOT NULL THEN 'payment' ELSE 'reference' END
                WHEN a.day<>s.day THEN 'date' WHEN a.original<>s.lines_sha256 THEN 'lines'
                WHEN a.kind<>s.kind THEN 'kind' WHEN NOT s.facts @> a.facts THEN 'payment' ELSE 'offset' END AS difference
      FROM asked a CROSS JOIN standing s
      LEFT JOIN payments p ON p.n=a.n AND p.entry_id=s.root
      CROSS JOIN LATERAL (SELECT (a.day,a.original,a.kind,a.paired)=(s.day,s.lines_sha256,s.kind,s.turn_id IS NOT NULL)
                      AND s.facts @> a.facts AND NOT s.corrected AS content,
                   (s.by_hand OR (a.own IS NOT NULL AND a.journal IS NULL))
                     AND (a.ref IS NULL OR s.ref IS NULL OR a.ref=s.ref)
                     AND a.bill=s.bill AS bill) same
     WHERE (p_undo IS NULL OR (
         -- An import and its offset share a journal. Two entries by hand have
         -- no journal id, so compare their roots and the bill being restored.
         (a.journal IS DISTINCT FROM s.entry_id
          OR (a.journal IS NULL AND s.entry_id IS NULL AND a.own <> s.root
              AND a.day=s.day AND same.bill))
         AND NOT COALESCE(s.root=ANY(a.separate) OR a.own=ANY(s.separate_from),FALSE)))
       AND ((a.source=s.source AND a.ref=s.ref AND a.side=1 AND (s.root=s.entry_id OR s.corrected))
         OR (a.day=s.day AND a.ref=s.ref AND a.meaningful)
         OR (a.day=s.day AND (a.balance=s.balance OR same.bill))
         OR p.id IS NOT NULL)
  )
  SELECT h.n,h.reason,h.latest,
         CASE WHEN h.reason='already_imported' THEN pg_catalog.jsonb_build_object(
           'reference',h.reference,'entryId',h.entry_id,'turnId',h.turn_id) END,
         CASE WHEN h.reason='correction_stands' THEN h.balance END,
         CASE WHEN h.reason='reference_changed' OR p_undo IS NOT NULL THEN h.difference END,
         CASE WHEN h.reason='payment_booked' THEN h.id END,CASE WHEN p_undo IS NOT NULL THEN h.reference END,
         h.root,CASE WHEN h.reason='payment_booked' THEN h.priority END,h.journal IS NOT NULL
    FROM hits h
  UNION ALL
  SELECT DISTINCT a.n,CASE WHEN a.ref=b.ref THEN 'reference_repeated'
           WHEN a.facts && b.facts THEN 'payment_booked' ELSE 'same_journal' END,NULL::UUID,NULL::JSONB,NULL::JSONB,NULL::TEXT,NULL::UUID,p_plans[b.n] ->> 'reference',
           NULL::UUID,NULL::INTEGER,b.side=2
    FROM asked a JOIN asked b ON b.n<a.n
   WHERE a.ref=b.ref OR a.facts && b.facts OR (a.day,a.balance)=(b.day,b.balance)
  UNION ALL
  SELECT n,'payment_booked',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL FROM requested GROUP BY n,id HAVING count(*)>1;
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_matches(UUID,UUID,JSONB[],UUID,JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_matches(UUID,UUID,JSONB[],UUID,JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_matches(UUID,UUID,JSONB[],UUID,JSONB) IS
  'One comparison of whole bookings for a file, a payment list or the undo of an imported correction (AL-3702).';

CREATE FUNCTION private.accounting_hand_request(p_entry JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = '' AS $$
BEGIN
  IF NOT (p_entry ? 'separate') THEN
    RETURN private.native_entry_request(p_entry);
  END IF;
  IF p_entry ->> 'correction' IS NOT NULL
     OR pg_catalog.jsonb_typeof(p_entry -> 'separate') <> 'array'
     OR pg_catalog.jsonb_array_length(p_entry -> 'separate') = 0
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements_text(p_entry -> 'separate') AS s(id)
                 WHERE pg_catalog.pg_input_is_valid(s.id, 'uuid') IS NOT TRUE) THEN
    RAISE EXCEPTION 'accounting_entry_invalid' USING ERRCODE = '22023';
  END IF;

  RETURN private.native_entry_request(p_entry OPERATOR(pg_catalog.-) 'separate')
    || pg_catalog.jsonb_build_object('separate', p_entry -> 'separate');
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_hand_request(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_hand_request(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_hand_request(JSONB) IS
  'Only an entry by hand can confirm the exact other entries shown in its check (AL-3702).';

CREATE FUNCTION private.accounting_hand_check(
  p_tenant_id UUID, p_legal_entity_id UUID, p_origin TEXT, p_person tenant_guard.command_context,
  p_request JSONB, OUT refusals JSONB, OUT entry private.accounting_entries,
  OUT lines JSONB, OUT basis_sha256 TEXT)
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_checked RECORD;
  v_matches JSONB;
  v_history JSONB;
  v_bill JSONB;
BEGIN
  SELECT * INTO v_checked
    FROM private.native_entry_check(
      p_tenant_id, p_legal_entity_id, p_origin, p_person, p_request);
  entry := v_checked.entry;
  lines := v_checked.lines;
  refusals := v_checked.refusals;
  basis_sha256 := v_checked.basis_sha256;

  IF p_origin <> 'by_hand' OR entry.correction IS NOT NULL OR refusals <> '[]'::JSONB THEN
    RETURN;
  END IF;

  v_bill := private.accounting_bill_lines(private.accounting_journal_lines(lines));

  -- Follow the corrections to the latest standing entry. Keep the history
  -- of a named bill and of a matching charge even if it was taken back.
  WITH RECURSIVE chain(root, id, depth, named) AS (
    SELECT e.id, e.id, 0, e.reference IS NOT NULL AND entry.reference IS NOT NULL
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = entry.native_preparation
       AND e.entry_date = entry.entry_date AND e.corrects_entry_id IS NULL
       AND (e.reference IS NULL OR entry.reference IS NULL
            OR private.accounting_journal_key(e.reference) = private.accounting_journal_key(entry.reference))
    UNION ALL
    SELECT c.root, e.id, c.depth + 1, c.named FROM chain AS c
      JOIN private.accounting_entries AS e ON e.tenant_id = p_tenant_id AND e.corrects_entry_id = c.id
  ), parts AS (
    SELECT c.*, pg_catalog.jsonb_build_object(
             'accountId', l.account_id, 'fundId', l.fund_id, 'purpose', l.expense_function,
             'region', l.activity_region, 'cents', COALESCE(l.debit_amount, -l.credit_amount)) AS line
      FROM chain AS c JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = p_tenant_id AND l.entry_id = c.id
  ), balances AS MATERIALIZED (
    SELECT c.root, private.accounting_bill_lines(pg_catalog.jsonb_agg(c.line)) AS bill,
           c.named OR (pg_catalog.max(c.depth) > 0 AND
             private.accounting_bill_lines(pg_catalog.jsonb_agg(c.line) FILTER (WHERE c.depth = 0)) = v_bill) AS known
      FROM parts AS c GROUP BY c.root, c.named
  ), latest AS (
    SELECT DISTINCT ON (c.root) c.root, c.id FROM chain AS c ORDER BY c.root, c.depth DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(l.id ORDER BY l.id) FILTER (
           WHERE b.bill = v_bill), '[]'::JSONB),
         pg_catalog.jsonb_agg(l.id ORDER BY l.id) FILTER (WHERE b.known OR b.bill = v_bill)
    INTO v_matches, v_history
    FROM latest AS l JOIN balances AS b ON b.root = l.root;

  IF v_history IS NOT NULL OR p_request ? 'separate' THEN
    basis_sha256 := private.accounting_journal_digest(
      pg_catalog.jsonb_build_array(basis_sha256, v_history, v_matches, p_request -> 'separate'));
  END IF;
  IF v_matches <> COALESCE(p_request -> 'separate', '[]'::JSONB) THEN
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'reason', 'same_by_hand', 'entry_id', m.id) ORDER BY m.id),
             '[{"reason":"separate_changed"}]'::JSONB)
      INTO refusals FROM pg_catalog.jsonb_array_elements_text(v_matches) AS m(id);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_hand_check(UUID,UUID,TEXT,tenant_guard.command_context,JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_hand_check(UUID,UUID,TEXT,tenant_guard.command_context,JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_hand_check(UUID,UUID,TEXT,tenant_guard.command_context,JSONB) IS
  'Review standing entries on the same day unless both references are present and differ before posting by hand (AL-3702).';

CREATE FUNCTION private.accounting_entry_classes()
RETURNS JSONB LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_object_agg(r.account_role, pg_catalog.jsonb_build_object(
    'expense', r.account_class = 'expense', 'restrictions', r.donor_restrictions))
    FROM private.accounting_account_roles() AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_entry_classes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_classes() TO tenant_guard;
COMMENT ON FUNCTION private.accounting_entry_classes() IS
  'One immutable lookup of the classes and restrictions for all entry lines (AL-3702).';

CREATE FUNCTION private.accounting_journal_evidence(p_entry private.accounting_entries)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN j.entry_id IS NULL THEN a.id IS NULL
              ELSE a.details ->> 'evidence' = private.accounting_journal_digest(
                pg_catalog.jsonb_build_array(pg_catalog.to_jsonb(j) - 'reference_key' - 'first_payment', pg_catalog.to_jsonb(i) - 'source_key' - 'imported_at' - 'set_at',
                  EXTRACT(EPOCH FROM i.imported_at), EXTRACT(EPOCH FROM i.set_at)))
                AND i.legal_entity_id = (p_entry).legal_entity_id
                AND i.imported_by = (p_entry).posted_by
                AND j.reference = (p_entry).reference END
    FROM (SELECT 1) AS base
    LEFT JOIN private.accounting_imported_journals AS j
      ON j.tenant_id = (p_entry).tenant_id AND (j.entry_id = (p_entry).id OR j.turn_id = (p_entry).id)
    LEFT JOIN private.accounting_journal_imports AS i
      ON i.tenant_id = j.tenant_id AND i.command_id = j.command_id
    LEFT JOIN public.audit_logs AS a
      ON a.tenant_id = (p_entry).tenant_id AND a.resource_id = (p_entry).id::TEXT
     AND a.action = 'accounting_journal_imported';
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_evidence(private.accounting_entries) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_evidence(private.accounting_entries) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_evidence(private.accounting_entries) IS
  'During a restore, compare the mapping, file and journal links with the audit of each imported entry (AL-3702).';

CREATE FUNCTION private.accounting_journal_plan(
  p_ctx tenant_guard.command_context, p_entity UUID, p_mapping JSONB, p_journal JSONB
)
RETURNS JSONB LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_day DATE := (p_journal ->> 'date')::DATE;
  v_reference TEXT := pg_catalog.btrim(p_journal ->> 'reference');
  v_lines JSONB;
  v_annotations JSONB;
  v_facts UUID[];
  v_problems JSONB;
  v_moves JSONB := '[]';
  v_entry JSONB;
  v_check RECORD;
  v_side INTEGER;
  v_signature TEXT;
  v_row INTEGER := (p_journal #>> '{lines,0,row}')::INTEGER;
  v_reason TEXT;
BEGIN
  IF (pg_catalog.length(v_reference) BETWEEN 1 AND 100
      AND private.accounting_journal_key(v_reference) <> '' AND v_reference !~ '[[:cntrl:]]'
      AND v_day IS NOT NULL AND v_row > 0
      AND pg_catalog.jsonb_typeof(p_journal -> 'reverse') = 'boolean'
      AND pg_catalog.length(p_journal ->> 'reason') <= 350
      AND p_journal - ARRAY['reference','date','lines','reverse','reason','kind','separate'] = '{}'::JSONB
      AND COALESCE(pg_catalog.jsonb_array_length(p_journal -> 'separate'),1)>0
      AND COALESCE(p_journal ->> 'kind', 'ordinary') IN ('ordinary','adjusting','reconciling')) IS NOT TRUE THEN
    RAISE EXCEPTION 'journal_invalid' USING ERRCODE = '22023';
  END IF;

  WITH mapped AS MATERIALIZED (
    SELECT l.n, l.item, (l.item ->> 'row')::INTEGER AS file_row,
           (p_mapping -> 'accounts' ->> (l.item ->> 'account'))::UUID AS account_id,
           (p_mapping -> 'funds' ->> (l.item ->> 'fund'))::UUID AS fund_id,
           p_mapping -> 'functions' ->> (l.item ->> 'purpose') AS purpose,
           NULLIF(l.item ->> 'region', '') AS region, (l.item ->> 'cents')::BIGINT AS cents,
           CASE WHEN l.item ->> 'fact' = 'payment' THEN (l.item ->> 'factId')::UUID END AS payment
      FROM pg_catalog.jsonb_array_elements(p_journal -> 'lines') WITH ORDINALITY AS l(item,n)
  ), checked AS (
    SELECT m.*, f.is_active, pay.id AS confirmed,
           (private.accounting_entry_classes() -> a.account_role ->> 'expense')::BOOLEAN AS expense
      FROM mapped AS m
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = p_ctx.tenant_id AND a.legal_entity_id = p_entity AND a.account_id = m.account_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_ctx.tenant_id AND f.legal_entity_id = p_entity AND f.id = m.fund_id
       AND f.fund_kind NOT IN ('missionary','system')
      LEFT JOIN private.external_payment_occurrences AS pay
        ON pay.tenant_id = p_ctx.tenant_id AND pay.legal_entity_id = p_entity AND pay.id = m.payment
       AND pay.kind = 'payment' AND pay.happened_on = v_day AND pay.currency = 'usd'
       AND pay.amount_minor = -m.cents AND a.account_role = 'bank'
       AND NOT EXISTS (SELECT 1 FROM private.external_payment_occurrences AS fix
                        WHERE fix.tenant_id = pay.tenant_id AND fix.corrects_id = pay.id)
  ), issues AS (
    SELECT c.file_row, x.reason
      FROM checked AS c
     CROSS JOIN LATERAL (VALUES
       (CASE WHEN c.is_active IS FALSE THEN 'fund_closed' END),
       (CASE WHEN c.item ->> 'fact' = 'gift' THEN 'gift_release'
             WHEN c.item ->> 'fact' = 'payment' AND (c.confirmed IS NULL OR (p_journal ->> 'reverse')::BOOLEAN)
               THEN 'payment_unknown'
             WHEN COALESCE(c.item ->> 'fact','') NOT IN ('','payment') OR
                  (c.item ->> 'factId' IS NOT NULL AND c.payment IS NULL) THEN 'source_required' END),
       (CASE WHEN COALESCE(c.item ->> 'currency','USD') <> 'USD' THEN 'currency' END),
       (CASE WHEN c.expense AND c.item ->> 'purpose' <> '' AND c.purpose IS NULL THEN 'function_unknown' END),
       (CASE WHEN (c.file_row > 0 AND pg_catalog.abs(c.cents) BETWEEN 1 AND 9999999999999
         AND c.account_id IS NOT NULL AND c.fund_id IS NOT NULL
         AND c.item - ARRAY['row','account','fund','cents','purpose','region','fact','factId',
                            'currency','restriction','restrictionKey'] = '{}'::JSONB) IS NOT TRUE
         THEN 'line_invalid' END)
     ) AS x(reason) WHERE x.reason IS NOT NULL
  )
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'account_id', COALESCE(c.account_id, '00000000-0000-0000-0000-000000000000'::UUID),
           'fund_id', COALESCE(c.fund_id, '00000000-0000-0000-0000-000000000000'::UUID),
           'expense_function', CASE WHEN c.expense THEN c.purpose END,
           'activity_region', CASE WHEN c.expense THEN c.region END,
           'donor_restriction', c.item ->> 'restriction', 'restriction_key', c.item ->> 'restrictionKey',
           'debit_amount', CASE WHEN c.cents > 0 THEN c.cents END,
           'credit_amount', CASE WHEN c.cents < 0 THEN -c.cents END) ORDER BY c.n),
         pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
           'row', c.file_row, 'payment', c.payment)) ORDER BY c.n),
         COALESCE(pg_catalog.array_agg(c.payment ORDER BY c.payment) FILTER (WHERE c.payment IS NOT NULL), '{}'),
         COALESCE((SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'row', i.file_row, 'reason', i.reason)) FROM issues AS i),'[]'::JSONB)
           || CASE WHEN pg_catalog.sum(c.cents) <> 0 THEN pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('row', v_row, 'reason','unbalanced','difference',pg_catalog.sum(c.cents)))
              ELSE '[]'::JSONB END
    INTO v_lines, v_annotations, v_facts, v_problems
    FROM checked AS c;

  IF (COALESCE(p_journal ->> 'kind','ordinary') <> 'ordinary' OR p_journal ? 'separate')
     AND private.accounting_journal_key(p_journal ->> 'reason') = '' THEN
    v_problems := v_problems || pg_catalog.jsonb_build_object('row',v_row,'reason','reason_missing');
  END IF;
  v_reason := 'Imported from ' || (p_mapping ->> 'source') ||
    CASE WHEN p_journal ->> 'reason' ~ '[^[:space:]]' THEN '. ' || (p_journal ->> 'reason') ELSE '' END;

  FOR v_side IN 0 .. (p_journal ->> 'reverse')::BOOLEAN::INTEGER LOOP
    IF v_side = 1 THEN
      SELECT pg_catalog.jsonb_agg(l.item || pg_catalog.jsonb_build_object(
               'credit_amount',l.item -> 'debit_amount','debit_amount',l.item -> 'credit_amount') ORDER BY l.n)
        INTO v_lines FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS l(item,n);
      v_day := (pg_catalog.date_trunc('month',v_day::TIMESTAMP) + INTERVAL '1 month')::DATE;
      v_reason := 'Accrual offset. ' || v_reason;
    END IF;
    v_entry := pg_catalog.jsonb_build_object(
      'entry_date',v_day,'entry_kind',COALESCE(p_journal ->> 'kind','ordinary'),
      'reason',v_reason,'reference',v_reference,'lines',v_lines);
    SELECT * INTO v_check FROM private.native_entry_check(
      p_ctx.tenant_id, p_entity, 'by_hand', p_ctx, private.native_entry_request_within(v_entry,2000));
    v_moves := v_moves || pg_catalog.jsonb_build_object(
      'entry',v_check.entry,'lines',v_check.lines,'basis',v_check.basis_sha256,
      'balance',private.accounting_journal_lines(v_check.lines));
    SELECT v_problems || COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(
             pg_catalog.jsonb_build_object('reason',r.problem ->> 'reason','turn',v_side=1,
               'row', COALESCE((v_annotations -> ((r.problem ->> 'line')::INTEGER-1) ->> 'row')::INTEGER,
                              imbalance.file_row,v_row),
               'fundId', r.problem ->> 'fund_id','difference',imbalance.difference))), '[]'::JSONB)
      INTO v_problems
      FROM pg_catalog.jsonb_array_elements(v_check.refusals) AS r(problem)
      LEFT JOIN LATERAL (
        SELECT pg_catalog.min((v_annotations -> (l.n::INTEGER-1) ->> 'row')::INTEGER) AS file_row,
               pg_catalog.sum(COALESCE((l.item ->> 'debit_amount')::BIGINT,-(l.item ->> 'credit_amount')::BIGINT)) AS difference
          FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS l(item,n)
         WHERE l.item ->> 'fund_id' = r.problem ->> 'fund_id'
      ) AS imbalance ON r.problem ->> 'reason' = 'fund_unbalanced';
  END LOOP;
  v_signature := private.accounting_journal_digest(COALESCE(private.accounting_journal_lines(v_moves #> '{0,lines}',TRUE),'[]'::JSONB));
  RETURN pg_catalog.jsonb_build_object('moves',v_moves,'problems',v_problems,'facts',v_facts,
    'source',private.accounting_journal_key(p_mapping ->> 'source'),'separate',p_journal -> 'separate','order',p_mapping ->> 'dateOrder',
    'annotations',v_annotations,'signature',v_signature,'reference',v_reference,'row',v_row);
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_journal_plan(tenant_guard.command_context,UUID,JSONB,JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_journal_plan(tenant_guard.command_context,UUID,JSONB,JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_journal_plan(tenant_guard.command_context,UUID,JSONB,JSONB) IS
  'Resolve mapped codes and named facts and ask the hand-entry checker about both dates. Preserve source rows for every refusal (AL-3702).';

-- The write half of post_native_entry. Both callers have just run native_entry_check
-- under the books lock. Only this function assigns the seal, writes lines and audits.
CREATE FUNCTION private.accounting_store_entry(
  v_entry private.accounting_entries, p_lines JSONB, p_person tenant_guard.command_context,
  v_request JSONB, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  p_tenant_id UUID := v_entry.tenant_id;
  p_legal_entity_id UUID := v_entry.legal_entity_id;
  p_origin TEXT := v_entry.origin;
BEGIN
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.content_seal := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  -- The audit records what the person saw. Keep the roots with the entry
  -- so undo can recognize the same events after further adjustments.
  IF p_origin = 'by_hand' AND v_request ? 'separate' THEN
    WITH RECURSIVE chosen(id, parent) AS (
      SELECT e.id, e.corrects_entry_id
        FROM pg_catalog.jsonb_array_elements_text(v_request -> 'separate') AS s(id)
        JOIN private.accounting_entries AS e ON e.tenant_id = p_tenant_id AND e.id = s.id::UUID
      UNION ALL
      SELECT e.id, e.corrects_entry_id FROM chosen AS c
        JOIN private.accounting_entries AS e ON e.tenant_id = p_tenant_id AND e.id = c.parent
    )
    SELECT pg_catalog.array_agg(id ORDER BY id) INTO v_entry.hand_separate_from
      FROM chosen WHERE parent IS NULL;
  END IF;
  v_entry.content := private.native_entry_content(v_entry, p_lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  IF NOT pg_catalog.jsonb_exists(v_request, 'funds_locked') THEN
    -- The lines hold their Funds by a foreign key, one after the other. Giving closes a Fund
    -- together with the pinned ones in the order of their IDs, so the books take that order.
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.id IN (
          SELECT l.fund_id FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(fund_id UUID))
      ORDER BY f.id
        FOR KEY SHARE;
  END IF;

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
    FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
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
    ) || CASE WHEN v_request ? 'separate'
           THEN pg_catalog.jsonb_build_object('separate', v_request -> 'separate') ELSE '{}'::JSONB END
      || CASE WHEN pg_catalog.jsonb_exists(v_request, 'other_order')
           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN pg_catalog.jsonb_exists(v_request, 'same_terms')
                    AND private.native_transfer_compares(
                      p_tenant_id, p_legal_entity_id, v_entry.native_preparation, p_lines)
           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_store_entry(private.accounting_entries,JSONB,tenant_guard.command_context,JSONB,UUID,UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_entry(private.accounting_entries,JSONB,tenant_guard.command_context,JSONB,UUID,UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_entry(private.accounting_entries,JSONB,tenant_guard.command_context,JSONB,UUID,UUID) IS
  'The single writer for entries and their lines, after native_entry_check in the same transaction (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.import_accounting_journals(
  p_tenant_id UUID, p_legal_entity_id UUID, p_request JSONB, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' SET jit = off AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_action TEXT;
  v_source TEXT;
  v_file JSONB;
  v_mapping JSONB;
  v_held private.accounting_journal_imports;
  v_import private.accounting_journal_imports;
  v_journal private.accounting_imported_journals;
  v_match RECORD;
  v_version INTEGER;
  v_changed BOOLEAN;
  v_plan JSONB;
  v_plans JSONB[];
  v_item JSONB;
  v_move JSONB;
  v_answer JSONB;
  v_basis TEXT[];
  v_preview TEXT;
  v_problems JSONB;
  v_entries JSONB;
  v_seen JSONB;
  v_replayed BIGINT;
  v_pairs JSONB[];
  v_checked private.accounting_entries;
  v_late JSONB[];
  v_evidence TEXT;
  v_digest TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_action := p_request ->> 'action';
  v_source := private.accounting_journal_key(p_request ->> 'source');
  v_file := p_request -> 'file';
  v_mapping := v_file -> 'mapping';
  v_plans := '{}';
  v_basis := '{}';
  v_problems := '[]';
  v_entries := '[]';
  v_seen := '[]';
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF (v_action IN ('mapping','preview','post','sources','payments')
      AND (v_action IN ('sources','payments') OR (pg_catalog.length(p_request ->> 'source') BETWEEN 1 AND 100
        AND v_source <> '' AND p_request ->> 'source' !~ '[[:cntrl:]]')) AND p_command_id IS NOT NULL AND p_correlation_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'journal_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  IF v_action = 'post' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));
  ELSE
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));
  END IF;
  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id,p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome',v_problem);
  ELSIF NOT EXISTS (SELECT 1 FROM public.accounting_roots AS r
                     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','setup_not_started');
  END IF;

  IF v_action = 'sources' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','sources','sources',COALESCE((
      SELECT pg_catalog.jsonb_agg(latest.source ORDER BY latest.source)
        FROM (
          SELECT DISTINCT ON (i.source_key) i.source
            FROM private.accounting_journal_imports AS i
           WHERE i.tenant_id = v_ctx.tenant_id AND i.legal_entity_id = v_entity
           ORDER BY i.source_key,i.imported_at DESC
        ) AS latest), '[]'::JSONB));
  ELSIF v_action = 'payments' THEN
    BEGIN
      PERFORM tenant_guard.lock_live_assignment(v_ctx,'expenses.reimburse');
    EXCEPTION WHEN insufficient_privilege THEN
      RETURN '{"outcome":"payments_hidden"}'::JSONB;
    END;
    WITH available AS MATERIALIZED (
      SELECT pay.id,pay.reference,pay.amount_minor AS cents,pay.happened_on AS date
        FROM private.external_payment_occurrences pay
       WHERE pay.tenant_id=v_ctx.tenant_id AND pay.legal_entity_id=v_entity AND pay.kind='payment'
         AND pay.currency='usd' AND (pay.happened_on,pay.amount_minor) IN (
           SELECT l.date,l.cents FROM pg_catalog.jsonb_to_recordset(p_request -> 'lines') l(date DATE,cents BIGINT))
         AND NOT EXISTS (SELECT 1 FROM private.external_payment_occurrences fix
                          WHERE fix.tenant_id=pay.tenant_id AND fix.corrects_id=pay.id)
    ), booked AS (
      SELECT DISTINCT ON (m.payment) m.payment,m.latest,e.reference,m.payment_rank=2 AS possible
        FROM private.accounting_journal_matches(v_ctx.tenant_id,v_entity,
          ARRAY[pg_catalog.jsonb_build_object('facts',ARRAY(SELECT id FROM available))]) m
        JOIN private.accounting_entries e ON e.tenant_id=v_ctx.tenant_id AND e.id=m.root_id
       WHERE m.payment IS NOT NULL ORDER BY m.payment,m.payment_rank,e.posted_at DESC,e.reference
    )
    SELECT pg_catalog.jsonb_build_object('outcome','payments','payments',COALESCE(
             pg_catalog.jsonb_agg(pg_catalog.to_jsonb(a) || pg_catalog.jsonb_strip_nulls(
               pg_catalog.jsonb_build_object('entryId',b.latest,'entryReference',b.reference,'possible',b.possible))
               ORDER BY a.reference,a.id),'[]'::JSONB))
      INTO v_answer FROM available a LEFT JOIN booked b ON b.payment=a.id;
    RETURN v_answer;
  END IF;

  SELECT * INTO v_held FROM private.accounting_journal_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.legal_entity_id = v_entity AND i.source_key = v_source
   ORDER BY i.version DESC LIMIT 1;
  v_version := COALESCE(v_held.version,0);
  IF v_action = 'mapping' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','mapping','mapping',v_held.mapping,
      'version',v_version,'setBy',v_held.set_by,'setAt',v_held.set_at);
  END IF;
  IF (SELECT pg_catalog.sum(1 + (j.item ->> 'reverse')::BOOLEAN::INTEGER) > 60
          OR pg_catalog.sum(pg_catalog.jsonb_array_length(j.item -> 'lines') *
                            (1 + (j.item ->> 'reverse')::BOOLEAN::INTEGER)) > 2000
        FROM pg_catalog.jsonb_array_elements(v_file -> 'journals') AS j(item)) THEN
    RETURN '{"outcome":"refused","problems":[{"row":1,"reason":"file_limit"}]}'::JSONB;
  END IF;
  IF (pg_catalog.jsonb_array_length(v_file -> 'journals') BETWEEN 1 AND 60
      AND v_file - ARRAY['size','sha256','version','mapping','journals'] = '{}'::JSONB
      AND v_file ->> 'sha256' ~ '^[a-f0-9]{64}$' AND (v_file ->> 'size')::INTEGER BETWEEN 1 AND 15728640
      AND v_mapping - ARRAY['accounts','funds','functions','columns','decimal','dateOrder','negativeDebit'] = '{}'::JSONB
      AND COALESCE(v_mapping ->> 'dateOrder','ymd') IN ('dmy','mdy','ymd')
      AND COALESCE(v_mapping ->> 'decimal','.') IN ('.',',')
      AND COALESCE(pg_catalog.jsonb_typeof(v_mapping -> 'negativeDebit'),'boolean') = 'boolean'
      AND pg_catalog.jsonb_typeof(v_mapping -> 'columns') = 'object'
      AND pg_catalog.jsonb_typeof(v_mapping -> 'accounts') = 'object'
      AND pg_catalog.jsonb_typeof(v_mapping -> 'funds') = 'object'
      AND pg_catalog.jsonb_typeof(v_mapping -> 'functions') = 'object'
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_each(v_mapping) AS m(k,items)
         CROSS JOIN LATERAL pg_catalog.jsonb_each(CASE WHEN pg_catalog.jsonb_typeof(m.items)='object'
           THEN m.items ELSE '{}'::JSONB END) AS pair(code,val)
         WHERE pg_catalog.jsonb_typeof(pair.val) <> 'string'
            OR pg_catalog.length(pair.code) NOT BETWEEN 1 AND 150
            OR pg_catalog.length(pair.val #>> '{}') NOT BETWEEN 1 AND 150
            OR CASE m.k WHEN 'columns' THEN pair.code NOT IN ('date','reference','account','fund','purpose',
                 'region','amount','debit','credit','currency','restriction')
               WHEN 'functions' THEN pair.val #>> '{}' NOT IN ('program','management','fundraising','shared_cost_pool')
               ELSE NOT pg_catalog.pg_input_is_valid(pair.val #>> '{}','uuid') END)
      ) IS NOT TRUE THEN
    RAISE EXCEPTION 'journal_invalid' USING ERRCODE = '22023';
  END IF;

  v_digest := private.accounting_journal_digest(pg_catalog.jsonb_build_array(v_source,v_file));
  SELECT * INTO v_import FROM private.accounting_journal_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.command_id = p_command_id;
  IF FOUND THEN
    IF (v_import.legal_entity_id,v_import.request_sha256,v_import.imported_by)
       IS DISTINCT FROM (v_entity,v_digest,v_ctx.actor_id) THEN
      RETURN '{"outcome":"semantic_conflict"}'::JSONB;
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome','exact_replay','version',v_import.version,
      'entries',(SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'reference',j.reference,'entryId',j.entry_id,'turnId',j.turn_id) ORDER BY j.reference)
        FROM private.accounting_imported_journals AS j
       WHERE j.tenant_id = v_ctx.tenant_id AND j.command_id = p_command_id));
  END IF;

  IF pg_catalog.jsonb_path_exists(v_file, '$.journals[*].lines[*] ? (@.fact == "payment")') THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(
      'reimbursements:' || v_ctx.tenant_id::TEXT || ':' || v_entity::TEXT, 0));
    PERFORM tenant_guard.lock_live_assignment(v_ctx,'expenses.reimburse');
  END IF;
  v_changed := v_mapping IS DISTINCT FROM v_held.mapping;
  FOR v_item IN SELECT j.item FROM pg_catalog.jsonb_array_elements(v_file -> 'journals') AS j(item) LOOP
    v_plan := private.accounting_journal_plan(v_ctx,v_entity,
      v_mapping || pg_catalog.jsonb_build_object('source',pg_catalog.btrim(p_request ->> 'source')),v_item);
    v_plans := pg_catalog.array_append(v_plans,v_plan);
    v_problems := v_problems || (v_plan -> 'problems');
    v_basis := v_basis || ARRAY[v_plan #>> '{moves,0,basis}',v_plan #>> '{moves,1,basis}'];
  END LOOP;

  -- Compare all resolved legs together. Keep every matching leaf in the
  -- preview, including those for which the person explained a separate event.
  FOR v_match IN
    SELECT DISTINCT *,private.accounting_journal_key(replay ->> 'reference') = private.accounting_journal_key(v_plans[n] ->> 'reference') AS same_ref,
           pg_catalog.bool_or(reason<>'same_journal' AND COALESCE(payment_rank,0)<>2) OVER (PARTITION BY n) AS blocked
      FROM private.accounting_journal_matches(v_ctx.tenant_id,v_entity,v_plans)
     ORDER BY n,reason,same_ref DESC,replay,latest
  LOOP
    CONTINUE WHEN v_match.n=v_replayed AND v_match.latest IS NOT NULL;
    v_plan := v_plans[v_match.n];
    v_basis := pg_catalog.array_append(v_basis,v_match.latest::TEXT);
    IF v_match.replay IS NOT NULL THEN
      v_seen := v_seen || v_match.replay;
      v_replayed := v_match.n;
    ELSIF v_match.reason='same_journal' OR v_match.payment_rank=2 THEN
      CONTINUE WHEN v_match.blocked;
      IF v_plan -> 'separate' @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_strip_nulls(
           pg_catalog.jsonb_build_object('reference',v_match.other_ref,'entryId',v_match.latest))) THEN
        -- Remember only pairs found here. Never accept a caller's unrelated IDs.
        v_pairs[v_match.n] := COALESCE(v_pairs[v_match.n],'[]') || pg_catalog.jsonb_build_object(
              'root',v_match.root_id,'ref',v_match.other_ref,'turn',v_match.imported);
        CONTINUE;
      END IF;
    END IF;
    v_problems := v_problems || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'reason',v_match.reason,'row',v_plan -> 'row','entryId',v_match.latest,
      'possible',CASE WHEN v_match.payment_rank=2 THEN TRUE END,
      'differenceKind',v_match.difference,'balance',v_match.balance,'entryReference',v_match.other_ref));
  END LOOP;
  IF pg_catalog.jsonb_array_length(v_seen) = pg_catalog.cardinality(v_plans)
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(v_problems) AS p(problem)
       WHERE p.problem ->> 'reason' IN ('reference_repeated','payment_booked','gift_release','source_required','line_invalid','currency','function_unknown','payment_unknown','reason_missing')) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','exact_replay','version',v_version,'entries',v_seen);
  END IF;
  -- A retired balance can be cleared once. Compare the running amount in
  -- posting order with the amount held before the first journal.
  WITH movements AS (
    SELECT p.n, m.side, l.account_id, l.fund_id, l.expense_function, l.activity_region,
           pg_catalog.min((p.plan -> 'annotations' -> (l.ordinal-1) ->> 'row')::INTEGER) AS file_row,
           pg_catalog.sum(COALESCE(l.debit_amount,-l.credit_amount)) AS net
      FROM pg_catalog.unnest(v_plans) WITH ORDINALITY AS p(plan,n)
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(p.plan -> 'moves') WITH ORDINALITY AS m(move,side)
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(m.move -> 'lines') AS l(
       ordinal INTEGER, account_id UUID, fund_id UUID, expense_function TEXT, activity_region TEXT,
       debit_amount BIGINT, credit_amount BIGINT)
      JOIN private.accounting_accounts AS a ON a.tenant_id = v_ctx.tenant_id AND a.account_id = l.account_id
       AND a.legal_entity_id = v_entity AND a.retired_at IS NOT NULL
     GROUP BY p.n,m.side,l.account_id,l.fund_id,l.expense_function,l.activity_region
  ), running AS (
    SELECT m.*, pg_catalog.sum(m.net) OVER (
             PARTITION BY m.account_id,m.fund_id,m.expense_function,m.activity_region ORDER BY m.n,m.side) AS total
      FROM movements AS m
  )
  SELECT v_problems || COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'reason','account_retired','row',r.file_row,'turn',r.side=2)), '[]'::JSONB)
    INTO v_problems
    FROM running AS r
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(COALESCE(o.debit_amount,-o.credit_amount)),0) AS held
       FROM private.accounting_entry_lines AS o
      WHERE o.tenant_id = v_ctx.tenant_id AND o.account_id = r.account_id AND o.fund_id = r.fund_id
        AND o.expense_function IS NOT DISTINCT FROM r.expense_function
        AND o.activity_region IS NOT DISTINCT FROM r.activity_region
   ) AS original
   WHERE (original.held + r.total) * r.net > 0 AND r.total <> r.net;

  IF v_action='post' AND pg_catalog.jsonb_path_exists(v_problems,'$[*].entryId') THEN
    RETURN '{"outcome":"stale"}'::JSONB;
  END IF;
  IF v_problems <> '[]'::JSONB THEN
    SELECT pg_catalog.jsonb_agg(p.problem || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'entryDate',e.entry_date,'entryReference',e.reference)) ORDER BY p.n)
      INTO v_problems
      FROM pg_catalog.jsonb_array_elements(v_problems) WITH ORDINALITY AS p(problem,n)
      LEFT JOIN private.accounting_entries AS e
        ON e.tenant_id = v_ctx.tenant_id AND e.legal_entity_id = v_entity
       AND e.id = (p.problem ->> 'entryId')::UUID;
    RETURN pg_catalog.jsonb_build_object('outcome','refused','problems',v_problems);
  ELSIF (v_file ->> 'version')::INTEGER IS DISTINCT FROM v_version THEN
    RETURN '{"outcome":"stale"}'::JSONB;
  END IF;
  v_version := v_version + v_changed::INTEGER;
  v_preview := private.accounting_journal_digest(pg_catalog.jsonb_build_array(v_entity,v_ctx.actor_id,v_digest,v_basis));
  IF v_action = 'preview' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','ready','preview',v_preview,'version',v_version);
  ELSIF p_request ->> 'preview' IS DISTINCT FROM v_preview THEN
    RETURN '{"outcome":"stale"}'::JSONB;
  END IF;

  -- A late refusal (including a limit reached by another journal in this file)
  -- rolls back the file, its mapping, audit and every preceding journal together.
  BEGIN
    -- Take all Fund keys in the same order as Giving before any write.
    PERFORM 1 FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id AND f.legal_entity_id = v_entity
       AND f.id IN (
         SELECT (v_mapping -> 'funds' ->> (l.item ->> 'fund'))::UUID
           FROM pg_catalog.jsonb_path_query(v_file, '$.journals[*].lines[*]') AS l(item))
     ORDER BY f.id FOR KEY SHARE;

    INSERT INTO private.accounting_journal_imports (
      tenant_id,legal_entity_id,command_id,source,version,mapping,set_by,set_at,
      file_size,file_sha256,request_sha256,imported_by)
    VALUES (v_ctx.tenant_id,v_entity,p_command_id,pg_catalog.btrim(p_request ->> 'source'),v_version,v_mapping,
      CASE WHEN v_changed THEN v_ctx.actor_id ELSE v_held.set_by END,
      CASE WHEN v_changed THEN pg_catalog.clock_timestamp() ELSE v_held.set_at END,
      (v_file ->> 'size')::INTEGER,v_file ->> 'sha256',v_digest,v_ctx.actor_id)
    RETURNING * INTO v_import;

    FOREACH v_plan IN ARRAY v_plans LOOP
      v_journal.turn_id := NULL;
      FOR v_move IN SELECT m.item FROM pg_catalog.jsonb_array_elements(v_plan -> 'moves') AS m(item) LOOP
        v_checked := pg_catalog.jsonb_populate_record(NULL::private.accounting_entries,v_move -> 'entry');
        IF pg_catalog.jsonb_path_exists(v_move, '$.lines[*].restriction_key ? (@ != null)') THEN
          v_late := private.native_restriction_problems(v_checked,v_move -> 'lines',FALSE);
          IF pg_catalog.cardinality(v_late) > 0 THEN
            v_answer := v_late[1];
            RAISE EXCEPTION 'journal_not_posted' USING ERRCODE = 'PJ001';
          END IF;
        END IF;
        v_answer := private.accounting_store_entry(v_checked,v_move -> 'lines',v_ctx,
          '{"funds_locked":true}'::JSONB,pg_catalog.gen_random_uuid(),p_correlation_id);
        IF v_move = v_plan #> '{moves,0}' THEN
          v_journal.entry_id := (v_answer ->> 'entry_id')::UUID;
        ELSE
          v_journal.turn_id := (v_answer ->> 'entry_id')::UUID;
        END IF;
      END LOOP;
      INSERT INTO private.accounting_imported_journals (
        tenant_id,command_id,entry_id,turn_id,reference,journal_date,lines_sha256,facts,annotations,separate_from)
      VALUES (v_ctx.tenant_id,p_command_id,v_journal.entry_id,v_journal.turn_id,v_plan ->> 'reference',
        (v_plan #>> '{moves,0,entry,entry_date}')::DATE,v_plan ->> 'signature',
        ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_plan -> 'facts')::UUID),v_plan -> 'annotations',
        ARRAY(SELECT DISTINCT COALESCE(pair.root,CASE WHEN pair.turn THEN j.turn_id ELSE j.entry_id END)
                FROM pg_catalog.jsonb_to_recordset(v_pairs[pg_catalog.jsonb_array_length(v_entries)+1]) pair(root UUID,ref TEXT,turn BOOLEAN)
                LEFT JOIN private.accounting_imported_journals j ON j.tenant_id=v_ctx.tenant_id AND j.command_id=p_command_id
                  AND j.reference=pair.ref ORDER BY 1))
      RETURNING * INTO v_journal;
      v_evidence := private.accounting_journal_digest(pg_catalog.jsonb_build_array(
        pg_catalog.to_jsonb(v_journal) - 'reference_key' - 'first_payment',pg_catalog.to_jsonb(v_import) - 'source_key' - 'imported_at' - 'set_at',
        EXTRACT(EPOCH FROM v_import.imported_at),EXTRACT(EPOCH FROM v_import.set_at)));
      INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
      SELECT v_ctx.tenant_id,v_ctx.actor_id,'accounting_journal_imported','accounting_entry',a.id::TEXT,
             pg_catalog.jsonb_build_object('command_id',p_command_id,'correlation_id',p_correlation_id,
               'assignment_id',v_ctx.assignment_id,'evidence',v_evidence,'version',v_version)
        FROM pg_catalog.unnest(ARRAY[v_journal.entry_id,v_journal.turn_id]) AS a(id) WHERE a.id IS NOT NULL;
      v_entries := v_entries || pg_catalog.jsonb_build_object(
        'reference',v_journal.reference,'entryId',v_journal.entry_id,'turnId',v_journal.turn_id);
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'PJ001' THEN
    RETURN pg_catalog.jsonb_build_object('outcome','refused','problems',pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('row',v_plan -> 'row','reason',COALESCE(v_answer ->> 'reason','look_again'),
        'turn',COALESCE(v_move = v_plan #> '{moves,1}',FALSE))));
  END;
  RETURN pg_catalog.jsonb_build_object('outcome','applied','version',v_version,'entries',v_entries);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID) IS
  'Only a person managing accounting may check or confirm a mapping and post every journal of a file in one act (AL-3702).';
RESET ROLE;

CREATE FUNCTION public.import_accounting_journals(
  p_tenant_id UUID, p_legal_entity_id UUID, p_request JSONB, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.import_accounting_journals(p_tenant_id,p_legal_entity_id,p_request,p_command_id,p_correlation_id);
$$;
REVOKE ALL ON FUNCTION public.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID) TO authenticated;
COMMENT ON FUNCTION public.import_accounting_journals(UUID,UUID,JSONB,UUID,UUID) IS
  'Read a source mapping, preview or post a file of journals as a person (AL-3702).';
-- Extend the common writer only for the reviewed import. The public hand-entry
-- limit stays 200. Build its lines once, avoiding repeated copies of all prior lines.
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
       $old$FROM private.native_entry_check($old$,
       $new$FROM private.accounting_hand_check($new$),
      ('tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)', 71,
       $old$private.native_entry_request(p_entry)$old$,
       $new$private.accounting_hand_request(p_entry)$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 72,
       $old$v_request JSONB := private.native_entry_request_within($old$,
       $new$v_request JSONB := CASE WHEN p_origin = 'by_hand' THEN private.accounting_hand_request(p_entry)
    ELSE private.native_entry_request_within($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 73,
       $old$WHEN 'source_fact' THEN 1000 ELSE 200 END);$old$,
       $new$WHEN 'source_fact' THEN 1000 ELSE 200 END) END;$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 74,
       $old$FROM private.native_entry_check($old$,
       $new$FROM private.accounting_hand_check($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 75,
       $old$  IF v_check.refusals <> '[]'::JSONB THEN$old$,
       $new$  IF (v_check.refusals #>> '{0,reason}') IN ('same_by_hand', 'separate_changed')
     AND v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_check.refusals <> '[]'::JSONB THEN$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 60,
       $old$    ) || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      -- Restoring the exact balances by reversal does not restore an earlier approval.$old$,
       $new$    ) || CASE WHEN p_origin IN ('by_hand', 'restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      -- Restoring the exact balances by reversal does not restore an earlier approval.$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 61,
       $old$           AND prior.request_sha256 = entry.request_sha256
      ),
      'restrictions', ($old$,
       $new$           AND prior.request_sha256 = entry.request_sha256
      )) ELSE '{}'::JSONB END
    || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
      'restrictions', ($new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 9,
       $old$        'restrictions', (
          SELECT pg_catalog.to_jsonb(r.donor_restrictions)
            FROM private.accounting_account_roles() AS r
           WHERE r.account_role = v_role
        ),$old$,
       $new$        'restrictions', private.accounting_entry_classes() -> v_role -> 'restrictions',$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 10,
       $old$  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN$old$,
       $new$  IF p_origin='by_hand' AND v_original.id IS NOT NULL AND v_next IS NULL THEN
    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
        'reason','entry_replaced','entry_id',m.latest,'imported',m.imported,'reference',m.other_ref,'match',m.difference))
        FROM private.accounting_journal_matches(p_tenant_id,p_legal_entity_id,'{}',v_original.id,lines) m
       ORDER BY m.payment_rank,m.other_ref LIMIT 1);
  END IF;

  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 11,
       $old$    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),$old$,
       $new$    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),
    'journal_import', (
      SELECT pg_catalog.jsonb_build_object('source',i.source,'version',i.version,
               'imported_at',i.imported_at,'imported_by_name',NULLIF(
                 private.profile_display_name(i.imported_by),i.imported_by::TEXT))
        FROM private.accounting_imported_journals AS j
        JOIN private.accounting_journal_imports AS i ON i.tenant_id = j.tenant_id AND i.command_id = j.command_id
       WHERE j.tenant_id = v_ctx.tenant_id AND i.legal_entity_id = v_entity AND v_entry.id IN (j.entry_id,j.turn_id)
    ),$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 0,
       $old$|| CASE WHEN pg_catalog.jsonb_path_exists(
                    p_lines, '$[*].restriction_key ? (@ != null)')$old$,
       $new$|| CASE WHEN (p_entry).hand_separate_from IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('hand_separate_from', (p_entry).hand_separate_from) END
    || CASE WHEN (SELECT pg_catalog.jsonb_path_exists(
                    p_lines, '$[*].restriction_key ? (@ != null)'))$new$),
      ('private.native_expense_problems(text,text,text)', 1,
       $old$WHEN EXISTS (
             SELECT 1 FROM private.accounting_account_roles()$old$,
       $new$WHEN p_account_role = 'expense' OR p_account_role <> 'bank' AND EXISTS (
             SELECT 1 FROM private.accounting_account_roles()$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$WHEN (a.entry).origin = 'by_hand' THEN NOT EXISTS ($old$,
       $new$WHEN (a.entry).origin = 'by_hand' THEN private.accounting_journal_evidence(a.entry) AND NOT EXISTS ($new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 3,
       $old$  v_entry := v_check.entry;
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
  );$old$,
       $new$  RETURN private.accounting_store_entry(
    v_check.entry, v_check.lines, p_person, v_request, p_command_id, p_correlation_id);$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 4,
       $old$  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$old$,
       $new$  IF p_origin IN ('opening', 'source_fact') THEN
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 5,
       $old$      entry.posting_intent_id) AS r;$old$,
       $new$      entry.posting_intent_id) AS r;
  END IF;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 6,
       $old$  v_named JSONB;$old$,
       $new$  v_named JSONB;
  v_built JSONB[] := '{}';$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 7,
       $old$    lines := lines || pg_catalog.jsonb_build_object($old$,
       $new$    v_built := pg_catalog.array_append(v_built, pg_catalog.jsonb_build_object($new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 8,
       $old$      'evidence_on', v_line.evidence_on);
  END LOOP;$old$,
       $new$      'evidence_on', v_line.evidence_on));
  END LOOP;
  lines := pg_catalog.to_jsonb(v_built);$new$)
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

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
NOTIFY pgrst, 'reload schema';
