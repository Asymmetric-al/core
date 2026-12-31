-- AL-695, Phase 13 PRD section D rule 6: what a donor reads before giving
-- toward a missionary. The organization writes it, one statement for each legal
-- entity, and the gift keeps exactly those words. It extends the words of Funds
-- of 20270356810000.
--
-- 1. private.missionary_gift_statements holds every saved version, appended.
--    The newest one is shown; a statement that was cleared is a version without
--    text. No older place keeps versions that a gift can point to: the audit
--    log is not read by commands, and a column on legal_entities would lose the
--    text a donor saw.
-- 2. private.checkout_line_terms(tenant, lines, compared) is the one place that
--    says which words each line has. For a missionary, and for a Fund that stands
--    for one, it is the statement of the target's legal entity. Otherwise
--    private.checkout_fund_terms answers as before.
--    It gives no statement that names a withheld worker (3).
-- 3. private.names_withheld_worker(tenant, text) answers one question: does this
--    text have the name of a worker who is withheld now? It compares as the
--    check of a Fund's public note does (private.refuse_worker_name_in_fund).
--    private.texts_naming_withheld_worker answers it for many texts at once.
--    Saving a statement asks it, and so does every reader, because a worker can
--    be withheld after the text was saved. While a statement names one, checkout
--    is as without a statement, and it has the same words again once the worker
--    is free. The words that a gift kept stay on the gift, as evidence of what
--    its donor read. Accounting shows them to nobody for as long as they name
--    somebody: tenant_guard.read_accounting_donor_terms leaves them out and says
--    so in words_kept_back. Finance can decide on them all the same, or their
--    month could never be closed; the reason that Finance gives is the record.
--    A reason can quote such words, or have been saved before the worker was
--    withheld. The reader leaves it out in the same way, with reason_kept_back,
--    and the decision still counts.
--    words_state stays removed for them, because the running release refuses
--    the whole answer when it has a state that it does not know.
-- 4. The statement holds for every missionary alike. Text, reference and
--    digest are the same whoever the gift is for: the reference names the legal
--    entity and the version, and the answer to checkout has "missionary": true
--    where the words of a Fund have its ID and name. So checkout shows it once,
--    with the places of the lines it belongs to, counted from 1.
-- 5. The browser sends the digest and these places back under the word missionary
--    in p_contact.shown_terms, beside the fund IDs. private.shown_line_digest says
--    which digest a line has there. The intake commands compare line by line:
--    another digest, or one for a line that has no such words now, is refused with
--    terms_changed (22023) and the words of now as detail. A line without a digest
--    is not_captured. Neither command counts shown_terms when it decides whether
--    a request is a repeat. What was compared is what is written:
--    private.with_shown_terms finds the words of a line by that digest, without
--    asking for names again, and refuses with terms_changed if they are others by
--    then. So a worker who is withheld between the check and the lines takes no
--    words from the gift, and none is saved with fewer than its donor confirmed.
-- 6. private.donor_terms_at_posting still takes a Fund's own words from the
--    line when the Fund has become a missionary's since, because a note may
--    name the person. The statement names nobody and stays.
-- 7. tenant_guard.set_missionary_gift_statement and its public wrapper
--    (payments.manage_account) save it. The command copies
--    tenant_guard.set_legal_entity_tax_time_zone: fresh staff proof, a reason, a
--    command log and an audit row. That row has the versions and a digest of the
--    text and of the reason, and neither text, so that no record outside the
--    table repeats a name that may have to be withheld later. The command takes
--    the version that staff saw, 0 for none, and a differing one is refused (40001
--    missionary_statement_changed). The same words again make no new version.
--    A text with nothing that anybody can see clears the statement
--    (private.normalize_safety_text). One with a withheld name is refused (23514
--    missionary_statement_names_person) without saying whose.
--    Links and formatting are not recognized anywhere: the text is shown as
--    plain characters. Control and direction signs are refused, because the
--    donor app shows no text that has one.
--
-- Replaced in place, with signature, owner, security and grants as they were:
-- public.checkout_shown_terms, private.checkout_terms_for, private.shown_terms_changed,
-- private.with_shown_terms, private.donor_terms_at_posting,
-- tenant_guard.begin_line_gift, tenant_guard.begin_recurring_gift and
-- tenant_guard.list_payment_legal_entities, which answers the statement, its
-- version and whether donors are not shown it because of a name.
--
-- Edited in place, in three spots and only when the text is the expected one:
-- tenant_guard.read_accounting_donor_terms (3). Another change of it, before or
-- after this file, stays. The other accounting functions stay:
-- private.accounting_line_terms already reads the words of a gift toward a
-- missionary from the line.
--
-- The running release. Its server reads a list of words that names a fund in
-- each entry. A list with a statement is no such list, so its checkout shows no
-- words for such a gift. A new page that reaches it sends the statement beside
-- that list, in a field that this server doesn't read, so the words of Funds are
-- kept and the line of the missionary is not_captured.
--
-- Two at once. Both intake commands take the legal entity FOR KEY SHARE before
-- they check the words, and the command that saves a statement takes it FOR
-- UPDATE. The later key check of each gift takes the same lock. A worker who is
-- withheld takes no lock that the intake holds, see 5.
--
-- Locks: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants and
-- public.legal_entities while the empty table is created. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('private.missionary_gift_statements') IS NOT NULL;
-- Down: rollback_20270357366784_al695_missionary_words.sql, which refuses once
-- a statement was saved. To show nothing again, staff clear the field.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.missionary_gift_statements (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  version INTEGER NOT NULL
    CONSTRAINT missionary_gift_statements_version_check CHECK (version >= 1),
  statement TEXT
    CONSTRAINT missionary_gift_statements_statement_check CHECK (
      statement ~ '[^[:space:]]' AND pg_catalog.char_length(statement) <= 500
    ),
  saved_by UUID NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, legal_entity_id, version),
  CONSTRAINT missionary_gift_statements_entity_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.legal_entities (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.missionary_gift_statements OWNER TO postgres;
ALTER TABLE private.missionary_gift_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.missionary_gift_statements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.missionary_gift_statements
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.missionary_gift_statements TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.missionary_gift_statements
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER missionary_gift_statements_no_mutate
  BEFORE UPDATE OR DELETE ON private.missionary_gift_statements
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.missionary_gift_statements
  ENABLE ALWAYS TRIGGER missionary_gift_statements_no_mutate;

CREATE TRIGGER missionary_gift_statements_no_truncate
  BEFORE TRUNCATE ON private.missionary_gift_statements
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.missionary_gift_statements
  ENABLE ALWAYS TRIGGER missionary_gift_statements_no_truncate;

COMMENT ON TABLE private.missionary_gift_statements IS
  'What donors read when they give to a missionary, written by staff for each legal entity: every saved version, appended. The newest one is shown at checkout; statement is NULL when staff cleared it. A gift keeps the text it showed and names the legal entity and version, never the missionary (AL-695).';

-- Which of these texts have the name of a worker who is withheld now. It compares
-- as private.refuse_worker_name_in_fund does, and reads the names once however
-- many texts there are. A command asks about the organization it entered; the
-- checkout reader has entered none.
CREATE FUNCTION private.texts_naming_withheld_worker(p_tenant_id UUID, p_texts TEXT[])
RETURNS SETOF TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID <> p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH withheld AS MATERIALIZED (
    SELECT w.folded_name FROM private.withheld_worker_names(p_tenant_id) AS w
  ), folded AS MATERIALIZED (
    SELECT u.text, ' ' || private.fold_name_for_screening(u.text) || ' ' AS plain
      FROM (SELECT DISTINCT t.text FROM pg_catalog.unnest(p_texts) AS t(text)) AS u
     WHERE u.text IS NOT NULL
  )
  SELECT f.text
    FROM folded AS f
   WHERE EXISTS (
     SELECT 1 FROM withheld AS w
      WHERE pg_catalog.strpos(f.plain, ' ' || w.folded_name || ' ') > 0
   );
END;
$$;

ALTER FUNCTION private.texts_naming_withheld_worker(UUID, TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.texts_naming_withheld_worker(UUID, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.texts_naming_withheld_worker(UUID, TEXT[]) TO tenant_guard;

-- The same question for one text.
CREATE FUNCTION private.names_withheld_worker(p_tenant_id UUID, p_text TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.texts_naming_withheld_worker(p_tenant_id, ARRAY[p_text]));
$$;

ALTER FUNCTION private.names_withheld_worker(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.names_withheld_worker(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.names_withheld_worker(UUID, TEXT) TO tenant_guard;

-- What checkout shows for each target or gift line that has words, by its place
-- in the list, counted from 1. p_compared says that an intake has compared these
-- words with what the donor confirmed and is writing them now. The names are not
-- asked again then: a worker who is withheld in that moment is as one who is
-- withheld after the gift, and takes no words from it.
CREATE FUNCTION private.checkout_line_terms(p_tenant_id UUID, p_lines JSONB, p_compared BOOLEAN)
RETURNS TABLE (place INTEGER, terms JSONB)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS MATERIALIZED (
    SELECT l.place::INTEGER AS place,
           (l.value ->> 'fund_id')::UUID AS fund_id,
           (l.value ->> 'missionary_id')::UUID AS missionary_id
      FROM pg_catalog.jsonb_array_elements(
             CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::JSONB END
           ) WITH ORDINALITY AS l(value, place)
     WHERE (l.value ? 'fund_id') <> (l.value ? 'missionary_id')
       AND COALESCE(l.value ->> 'fund_id', l.value ->> 'missionary_id')
             ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ), target AS MATERIALIZED (
    SELECT l.place, NULL::UUID AS fund_id, m.legal_entity_id, TRUE AS for_missionary
      FROM line AS l
      JOIN public.missionaries AS m ON m.tenant_id = p_tenant_id AND m.id = l.missionary_id
    UNION ALL
    SELECT l.place, f.id, f.legal_entity_id, f.missionary_id IS NOT NULL
      FROM line AS l
      JOIN public.funds AS f ON f.tenant_id = p_tenant_id AND f.id = l.fund_id
  ), newest AS (
    SELECT DISTINCT ON (s.legal_entity_id)
           s.legal_entity_id,
           s.statement AS text,
           pg_catalog.jsonb_build_object(
             'kind', 'checkout_missionary_terms',
             'version', 1,
             'legal_entity_id', s.legal_entity_id,
             'statement_version', s.version
           ) AS reference
      FROM private.missionary_gift_statements AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.legal_entity_id IN (SELECT t.legal_entity_id FROM target AS t WHERE t.for_missionary)
     ORDER BY s.legal_entity_id, s.version DESC
  ), statement AS MATERIALIZED (
    -- The names are read once for each statement, however many lines have it.
    SELECT n.legal_entity_id,
           pg_catalog.jsonb_build_object(
             'missionary', TRUE,
             'text', n.text,
             'reference', n.reference,
             'digest', private.line_purpose_digest(
               pg_catalog.jsonb_build_object('text', n.text, 'reference', n.reference)
             )
           ) AS terms
      FROM newest AS n
     WHERE n.text IS NOT NULL
       AND (p_compared OR NOT private.names_withheld_worker(p_tenant_id, n.text))
  )
  SELECT t.place, s.terms
    FROM target AS t
    JOIN statement AS s ON s.legal_entity_id = t.legal_entity_id
   WHERE t.for_missionary
  UNION ALL
  SELECT t.place, w.terms || pg_catalog.jsonb_build_object('fund_id', t.fund_id)
    FROM target AS t
   CROSS JOIN LATERAL (SELECT private.checkout_fund_terms(p_tenant_id, t.fund_id) AS terms) AS w
   WHERE NOT t.for_missionary
     AND w.terms IS NOT NULL;
$$;

ALTER FUNCTION private.checkout_line_terms(UUID, JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.checkout_line_terms(UUID, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.checkout_line_terms(UUID, JSONB, BOOLEAN) TO postgres;

-- The words for a list of targets or gift lines, each once, in the order of
-- the list: one entry for each Fund, and one for all missionaries together with
-- the places that it belongs to.
CREATE OR REPLACE FUNCTION private.checkout_terms_for(p_tenant_id UUID, p_targets JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             words.terms || CASE WHEN words.terms ? 'missionary'
                              THEN pg_catalog.jsonb_build_object('lines', words.places)
                              ELSE '{}'::JSONB END
             ORDER BY words.places -> 0
           ),
           '[]'::JSONB
         )
    FROM (
      SELECT line.terms, pg_catalog.jsonb_agg(line.place ORDER BY line.place) AS places
        FROM private.checkout_line_terms(p_tenant_id, p_targets, FALSE) AS line
       GROUP BY line.terms
    ) AS words;
$$;

-- The server asks with {"with_config": [...]} so the name, account, way back
-- and words all come from this one admitted snapshot, including on a retry.
-- A bare array still gives the running release only its list of words.
CREATE OR REPLACE FUNCTION public.checkout_shown_terms(
  p_host TEXT,
  p_targets JSONB,
  p_source_site UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH asked AS (
    SELECT CASE WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
             THEN p_targets ELSE p_targets -> 'with_config' END AS targets
  )
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
           THEN private.checkout_terms_for(d.tenant_id, asked.targets)
           ELSE pg_catalog.jsonb_build_object(
             'connected_account_id', c.connected_account_id,
             'way_back_host', c.way_back_host,
             'recipient_name', c.recipient_name,
             'fund_terms', private.checkout_terms_for(d.tenant_id, asked.targets)
           )
         END
    FROM public.site_domains AS d
    JOIN public.tenants AS t
      ON t.id = d.tenant_id
     AND t.status = 'active'
    JOIN public.sites AS s
      ON s.tenant_id = d.tenant_id
     AND s.id = d.site_id
     AND s.status = 'active'
   CROSS JOIN asked
   CROSS JOIN LATERAL private.giving_config_for(d.tenant_id, asked.targets, p_source_site, NULL::UUID, d.host) AS c
   WHERE d.host = CASE
           WHEN pg_catalog.octet_length(p_host) <= 300
           THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
         END
     AND d.state = 'active'
     AND 'website' = ANY (d.surfaces);
$$;

-- The digest of the words that the page showed for one line, NULL for none. The
-- page names those of a Fund by its ID, and the statement by the places of its
-- lines, counted from 1.
CREATE FUNCTION private.shown_line_digest(p_shown JSONB, p_place INTEGER, p_fund_id TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN p_shown #> '{missionary,lines}' @> pg_catalog.to_jsonb(p_place)
           THEN p_shown #>> '{missionary,digest}'
           ELSE p_shown ->> pg_catalog.lower(p_fund_id)
         END;
$$;

ALTER FUNCTION private.shown_line_digest(JSONB, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.shown_line_digest(JSONB, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.shown_line_digest(JSONB, INTEGER, TEXT) TO tenant_guard;

-- Whether the donor saw other words for a line than it has now, or the statement
-- for a line that the gift does not have.
CREATE OR REPLACE FUNCTION private.shown_terms_changed(p_tenant_id UUID, p_lines JSONB, p_shown JSONB)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, place)
     CROSS JOIN LATERAL (
       SELECT private.shown_line_digest(p_shown, l.place::INTEGER, l.value ->> 'fund_id') AS digest
     ) AS shown
      LEFT JOIN private.checkout_line_terms(p_tenant_id, p_lines, FALSE) AS present ON present.place = l.place
     WHERE shown.digest IS NOT NULL
       AND shown.digest IS DISTINCT FROM present.terms ->> 'digest'
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(p_shown #> '{missionary,lines}') AS s(place)
     WHERE s.place::INTEGER NOT BETWEEN 1 AND pg_catalog.jsonb_array_length(p_lines)
  );
$$;

-- Puts the words that the donor confirmed on the line. They are found by the
-- digest that the intake has just compared. If the line has other words by now,
-- the gift is refused: none is saved with fewer words than its donor confirmed.
CREATE OR REPLACE FUNCTION private.with_shown_terms(
  p_value JSONB,
  p_tenant_id UUID,
  p_fund_id UUID,
  p_shown_digest TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_terms JSONB;
BEGIN
  IF p_shown_digest IS NULL
     OR p_value #>> '{donor_terms,state}' IS DISTINCT FROM 'not_captured' THEN
    RETURN p_value;
  END IF;

  SELECT line.terms
    INTO v_terms
    FROM private.checkout_line_terms(
           p_tenant_id,
           pg_catalog.jsonb_build_array(
             CASE WHEN p_fund_id IS NULL
               THEN pg_catalog.jsonb_build_object('missionary_id', p_value #> '{identity,missionary_id}')
               ELSE pg_catalog.jsonb_build_object('fund_id', p_fund_id)
             END
           ),
           TRUE
         ) AS line;

  IF (v_terms ->> 'digest' = p_shown_digest) IS NOT TRUE THEN
    RAISE EXCEPTION 'terms_changed'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_set(
    p_value,
    '{donor_terms}',
    (p_value -> 'donor_terms')
      || (v_terms - '{name,fund_id,missionary}'::TEXT[])
      || '{"state": "captured"}'::JSONB
  );
END;
$$;

CREATE OR REPLACE FUNCTION private.donor_terms_at_posting(p_donor_terms JSONB, p_present JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_donor_terms - 'evidence')
           || CASE
                WHEN p_donor_terms ->> 'state' = 'captured'
                 AND p_donor_terms #>> '{reference,kind}' IS DISTINCT FROM 'checkout_missionary_terms'
                 AND (p_present -> 'identity' ->> 'kind' = 'ministry_assignment'
                      OR p_present -> 'identity' ->> 'fund_kind' = 'missionary')
                  THEN '{"text": null}'::JSONB
                ELSE '{}'::JSONB
              END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_missionary_gift_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_statement TEXT,
  p_expected_version INTEGER,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_blank TEXT;
  v_statement TEXT;
  v_reason TEXT;
  v_previous TEXT;
  v_previous_version INTEGER;
  v_version INTEGER;
  v_changed BOOLEAN;
  v_payload JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'payments.manage_account' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_blank := E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF';
  v_statement := CASE WHEN private.normalize_safety_text(p_statement) IS NOT NULL
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(p_statement, E'\r\n?', E'\n', 'g'), v_blank)
  END;
  IF pg_catalog.char_length(v_statement) > 500
     OR v_statement ~ '[\u0001-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\u2028\u2029]'
     OR (p_expected_version >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'missionary_statement_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A statement has at most 500 characters and no control or direction signs.';
  END IF;
  IF private.names_withheld_worker(v_ctx.tenant_id, v_statement) THEN
    RAISE EXCEPTION 'missionary_statement_names_person'
      USING ERRCODE = '23514',
            DETAIL = 'A statement has no person''s name.';
  END IF;

  v_reason := pg_catalog.btrim(COALESCE(p_reason, ''), v_blank);
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'missionary_statement_reason_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A reason of 3 to 500 characters is required.';
  END IF;

  -- The second of two people who save at once waits here, and so does a gift
  -- that is being started.
  PERFORM 1
     FROM public.legal_entities AS le
    WHERE le.tenant_id = v_ctx.tenant_id
      AND le.id = p_legal_entity_id
      FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002',
            DETAIL = 'No legal entity with this id in the entered organization.';
  END IF;

  SELECT s.statement, s.version
    INTO v_previous, v_previous_version
    FROM private.missionary_gift_statements AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.legal_entity_id = p_legal_entity_id
   ORDER BY s.version DESC
   LIMIT 1;
  v_previous_version := COALESCE(v_previous_version, 0);
  v_version := v_previous_version;

  IF v_version <> p_expected_version THEN
    RAISE EXCEPTION 'missionary_statement_changed'
      USING ERRCODE = '40001',
            DETAIL = 'Somebody else saved this statement after it was read. Nothing was changed.';
  END IF;

  v_changed := v_previous IS DISTINCT FROM v_statement;
  IF v_changed THEN
    v_version := v_version + 1;
    INSERT INTO private.missionary_gift_statements (tenant_id, legal_entity_id, version, statement, saved_by)
    VALUES (v_ctx.tenant_id, p_legal_entity_id, v_version, v_statement, v_ctx.actor_id);
  END IF;

  v_payload := pg_catalog.jsonb_build_object(
    'legal_entity_id', p_legal_entity_id,
    'statement', v_statement,
    'version', v_version,
    'reason', v_reason
  );

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    NULL,
    'payments.legal_entity.set_missionary_statement',
    'legal_entity',
    p_legal_entity_id::TEXT,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')), 'hex'
    )),
    pg_catalog.jsonb_build_object(
      'legal_entity_id', p_legal_entity_id,
      'version', v_version,
      'changed', v_changed
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'missionary_gift_statement_set',
    'legal_entity',
    p_legal_entity_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'previous_version', v_previous_version,
      'version', v_version,
      'statement_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_statement, 'UTF8')), 'hex'
      ),
      'changed', v_changed,
      'reason_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')), 'hex'
      )
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'legal_entity_id', p_legal_entity_id,
    'missionary_statement', v_statement,
    'missionary_statement_version', v_version,
    'changed', v_changed
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_missionary_gift_statement(UUID, UUID, TEXT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_missionary_gift_statement(UUID, UUID, TEXT, INTEGER, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.list_payment_legal_entities(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rows JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'payments.manage_account');

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', le.id,
               'tenant_id', le.tenant_id,
               'name', le.name,
               'legal_name', le.legal_name,
               'country_code', le.country_code,
               'currency', le.currency,
               'tax_id', le.tax_id,
               'tax_time_zone', le.tax_time_zone,
               'missionary_statement', words.statement,
               'missionary_statement_version', COALESCE(words.version, 0),
               'missionary_statement_withheld', private.names_withheld_worker(le.tenant_id, words.statement),
               'created_at', le.created_at
             )
             ORDER BY le.created_at, le.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM public.legal_entities AS le
    LEFT JOIN LATERAL (
      SELECT s.statement, s.version
        FROM private.missionary_gift_statements AS s
       WHERE s.tenant_id = le.tenant_id
         AND s.legal_entity_id = le.id
       ORDER BY s.version DESC
       LIMIT 1
    ) AS words ON TRUE
   WHERE le.tenant_id = v_ctx.tenant_id;

  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_line_gift(p_tenant_id uuid, p_host text, p_entry_surface text, p_client_key text, p_lines jsonb, p_fee_cover bigint, p_payment_method text, p_is_anonymous boolean, p_source_code text, p_contact jsonb, p_actor jsonb, p_site_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_status TEXT;
  v_host TEXT;
  v_state TEXT;
  v_site UUID;
  v_surfaces TEXT[];
  v_site_status TEXT;
  v_key_digest TEXT;
  v_code TEXT;
  v_email TEXT;
  v_first TEXT;
  v_last TEXT;
  v_address JSONB;
  v_actor_user UUID;
  v_actor_email TEXT;
  v_actor_confirmed BOOLEAN;
  v_request JSONB;
  v_request_digest TEXT;
  v_existing RECORD;
  v_line RECORD;
  v_target RECORD;
  v_entity UUID;
  v_sum BIGINT;
  v_binding RECORD;
  v_fee_fund UUID;
  v_currency TEXT;
  v_source UUID;
  v_unlisted TEXT;
  v_id UUID;
  v_number INTEGER;
  v_operation UUID;
  v_operation_status TEXT;
  v_operation_unknown BOOLEAN;
  v_replay RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The intake command runs only at READ COMMITTED.';
  END IF;

  v_status := private.share_lock_tenant(p_tenant_id);
  v_host := CASE
              WHEN pg_catalog.octet_length(p_host) <= 300
              THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
            END;
  v_actor_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_actor ->> 'email')), '');
  v_actor_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_actor -> 'email_confirmed') = 'boolean'
                            THEN (p_actor ->> 'email_confirmed')::BOOLEAN END;
  v_actor_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                       THEN (p_actor ->> 'user_id')::UUID END;

  IF p_entry_surface = 'website' THEN
    SELECT l.state, l.surfaces
      INTO v_state, v_surfaces
      FROM private.share_lock_site_domain(p_tenant_id, v_host) AS l;
    IF FOUND THEN
      SELECT d.site_id
        INTO v_site
        FROM public.site_domains AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.host = v_host;
    END IF;
    IF (v_state = 'active'
        AND 'website' = ANY (v_surfaces)
        AND v_site IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active claimed name of a Site.';
    END IF;
    SELECT s.status
      INTO v_site_status
      FROM public.sites AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.id = v_site
       FOR SHARE;
    IF (v_site_status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'host_not_admitted'
        USING ERRCODE = '42501',
              DETAIL = 'A guest gives only on an active Site.';
    END IF;
    IF p_actor IS NOT NULL THEN
      RAISE EXCEPTION 'actor_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A gift on a Site''s name is a guest''s; a signed-in gift is given on Core by its designation.';
    END IF;
    IF p_site_id IS NOT NULL THEN
      RAISE EXCEPTION 'source_site_not_admitted'
        USING ERRCODE = '22023',
              DETAIL = 'A Site''s checkout takes its Site from its name; only a hand-off to the home domain names one.';
    END IF;
  ELSIF p_entry_surface = 'donor_account' THEN
    IF (v_actor_user IS NOT NULL AND v_actor_confirmed IS NOT NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'actor_required'
        USING ERRCODE = '22023',
              DETAIL = 'A signed-in gift names the verified signed-in giver.';
    END IF;
    IF private.lock_donor_assignment(p_tenant_id, v_actor_user) IS NOT TRUE THEN
      RAISE EXCEPTION 'donor_assignment_required'
        USING ERRCODE = '42501',
              DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
    END IF;
    v_site := NULL;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id
        INTO v_site
        FROM public.sites AS s
       WHERE s.tenant_id = p_tenant_id
         AND s.id = p_site_id
         AND s.status = 'active'
         FOR SHARE;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted'
      USING ERRCODE = '42501',
            DETAIL = 'The entry surface is website or donor_account.';
  END IF;

  IF (v_status = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF (p_client_key IS NOT NULL
      AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
      AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'A client key is 1 to 200 characters with no control character.';
  END IF;

  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    CASE WHEN p_entry_surface = 'website'
         THEN 'guest:' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex')
         ELSE p_client_key
    END, 'UTF8')), 'hex');
  v_code := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_source_code)), '');
  v_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(p_contact ->> 'email')), '');
  v_first := NULLIF(pg_catalog.btrim(p_contact ->> 'first_name'), '');
  v_last := NULLIF(pg_catalog.btrim(p_contact ->> 'last_name'), '');
  v_address := CASE WHEN pg_catalog.jsonb_typeof(p_contact -> 'address') = 'object'
                    THEN p_contact -> 'address' END;
  v_request := pg_catalog.jsonb_build_object(
    'host', v_host,
    'entry_surface', p_entry_surface,
    'lines', p_lines,
    'fee_cover', p_fee_cover,
    'payment_method', p_payment_method,
    'is_anonymous', p_is_anonymous,
    'source_code', v_code,
    'contact', pg_catalog.jsonb_build_object(
      'email', v_email, 'first_name', v_first, 'last_name', v_last, 'address', v_address
    ),
    'actor', pg_catalog.jsonb_build_object(
      'user_id', v_actor_user, 'email', v_actor_email, 'email_confirmed', v_actor_confirmed
    ),
    'source_site', p_site_id
  );
  v_request_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  SELECT r.request_digest, r.donation_id
    INTO v_existing
    FROM public.donation_intake_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.key_digest = v_key_digest;

  IF NOT FOUND THEN
    IF (p_payment_method = 'card') IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_method_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A gift is paid by card.';
    END IF;

    IF p_is_anonymous IS NULL THEN
      RAISE EXCEPTION 'anonymity_required'
        USING ERRCODE = '22023',
              DETAIL = 'The giver chooses whether the gift is anonymous.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_contact) = 'object'
        AND v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
        AND pg_catalog.char_length(v_email) <= 254
        AND pg_catalog.char_length(COALESCE(v_first, '')) <= 200
        AND pg_catalog.char_length(COALESCE(v_last, '')) <= 200) IS NOT TRUE THEN
      RAISE EXCEPTION 'contact_required'
        USING ERRCODE = '22023',
              DETAIL = 'A gift names an address to write to.';
    END IF;

    IF (pg_catalog.jsonb_typeof(p_lines) = 'array'
        AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 99
        AND p_fee_cover IS NOT NULL
        AND p_fee_cover >= 0
        AND p_fee_cover <= 1000000000000) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid'
        USING ERRCODE = '22023',
              DETAIL = 'A gift has 1 to 99 donor lines and a fee cover of zero or more cents.';
    END IF;

    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.id IN (
          SELECT (l.value ->> 'fund_id')::UUID
            FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
           WHERE pg_catalog.jsonb_typeof(l.value) = 'object'
             AND l.value ? 'fund_id'
             AND NOT (l.value ? 'missionary_id')
             AND (l.value ->> 'fund_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        )
      ORDER BY f.id
        FOR KEY SHARE;

    v_sum := 0;
    v_entity := NULL;
    FOR v_line IN
      SELECT l.value, l.ordinality
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
    LOOP
      IF (pg_catalog.jsonb_typeof(v_line.value) = 'object'
          AND pg_catalog.jsonb_typeof(v_line.value -> 'amount') = 'number'
          AND (v_line.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
          AND ((v_line.value ? 'fund_id') <> (v_line.value ? 'missionary_id'))
          AND (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(v_line.value)) = 2
          AND COALESCE(v_line.value ->> 'fund_id', v_line.value ->> 'missionary_id')
                ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'lines_invalid'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names one fund or worker and a whole number of cents above zero.', v_line.ordinality);
      END IF;

      SELECT t.legal_entity_id, t.currency, t.standing
        INTO v_target
        FROM private.new_gift_target(
               p_tenant_id, (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID
             ) AS t;

      IF v_target.standing = 'reserved' THEN
        RAISE EXCEPTION 'reserved_fund_line'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names the reserved fee-cover fund.', v_line.ordinality);
      END IF;
      IF (v_target.standing = 'open') IS NOT TRUE THEN
        RAISE EXCEPTION 'target_not_found'
          USING ERRCODE = '22023',
                DETAIL = pg_catalog.format('Line %s names no active fund or worker of the organization.', v_line.ordinality);
      END IF;
      IF v_entity IS NULL THEN
        v_entity := v_target.legal_entity_id;
        v_currency := v_target.currency;
      ELSIF v_entity <> v_target.legal_entity_id THEN
        RAISE EXCEPTION 'lines_span_entities'
          USING ERRCODE = '22023',
                DETAIL = 'A gift''s lines name targets of one legal entity.';
      END IF;
      v_sum := v_sum + (v_line.value ->> 'amount')::BIGINT;
    END LOOP;

    IF p_fee_cover * 100 > v_sum * 6 + 10000 THEN
      RAISE EXCEPTION 'fee_cover_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A fee cover is at most six percent of the donor''s lines plus 100 cents.';
    END IF;

    SELECT b.id, b.provider_account_ref, b.livemode, b.status
      INTO v_binding
      FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant_id
       AND b.legal_entity_id = v_entity
       AND b.livemode = false
       AND b.status IN ('pending', 'active', 'restricted')
       FOR SHARE;

    IF NOT FOUND OR (v_binding.status = 'active') IS NOT TRUE THEN
      RAISE EXCEPTION 'binding_unavailable'
        USING ERRCODE = '55000',
              DETAIL = 'The legal entity has no active test-mode payment account binding.';
    END IF;

    IF p_fee_cover > 0 THEN
      SELECT f.id
        INTO v_fee_fund
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'fee_fund_missing'
          USING ERRCODE = '55000',
                DETAIL = 'The legal entity has no reserved fee-cover fund.';
      END IF;
    END IF;

    IF v_currency = 'usd' AND (v_sum + p_fee_cover NOT BETWEEN 50 AND 99999999) THEN
      RAISE EXCEPTION 'amount_out_of_range'
        USING ERRCODE = '22023',
              DETAIL = 'A gift in US dollars is between 50 and 99,999,999 cents, fee cover included.';
    END IF;

    -- No statement about gifts to missionaries can be saved between this check
    -- and the lines.
    PERFORM 1
       FROM public.legal_entities AS e
      WHERE e.tenant_id = p_tenant_id
        AND e.id = v_entity
        FOR KEY SHARE;

    IF private.shown_terms_changed(p_tenant_id, p_lines, p_contact -> 'shown_terms') THEN
      RAISE EXCEPTION 'terms_changed'
        USING ERRCODE = '22023',
              DETAIL = private.checkout_terms_for(p_tenant_id, p_lines)::TEXT;
    END IF;

    IF private.shown_card_fee_changed(p_tenant_id, p_fee_cover, p_contact -> 'shown_card_rate_bps') THEN
      RAISE EXCEPTION 'fee_changed'
        USING ERRCODE = '22023',
              DETAIL = private.checkout_card_fee(p_tenant_id)::TEXT;
    END IF;

    IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
      SELECT c.id
        INTO v_source
        FROM public.giving_source_codes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.code = v_code
         AND c.is_active;
      IF NOT FOUND THEN
        v_unlisted := v_code;
      END IF;
    END IF;

    v_id := pg_catalog.gen_random_uuid();

    INSERT INTO public.donation_intake_requests (tenant_id, key_digest, request_digest, donation_id)
    VALUES (p_tenant_id, v_key_digest, v_request_digest, v_id)
    ON CONFLICT (tenant_id, key_digest) DO NOTHING;

    IF FOUND THEN
      INSERT INTO public.donations (
        id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
        amount, currency, payment_method, is_anonymous, site_id, entry_surface, source_code_id,
        unlisted_source_code
      )
      VALUES (
        v_id, p_tenant_id, v_entity, v_binding.id, v_binding.provider_account_ref, false,
        v_sum + p_fee_cover, v_currency, p_payment_method, p_is_anonymous, v_site, p_entry_surface,
        v_source, v_unlisted
      );

      v_number := 0;
      FOR v_line IN
        SELECT l.value
          FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ordinality)
         ORDER BY l.ordinality
      LOOP
        v_number := v_number + 1;
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount,
          purpose_snapshot
        )
        VALUES (
          p_tenant_id, v_id, v_entity, v_number,
          (v_line.value ->> 'fund_id')::UUID, (v_line.value ->> 'missionary_id')::UUID,
          false, (v_line.value ->> 'amount')::BIGINT,
          pg_catalog.jsonb_build_object(
            'shown_digest', private.shown_line_digest(
              p_contact -> 'shown_terms', v_number, v_line.value ->> 'fund_id'
            )
          )
        );
      END LOOP;

      IF p_fee_cover > 0 THEN
        INSERT INTO public.donation_intake_lines (
          tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount
        )
        VALUES (p_tenant_id, v_id, v_entity, v_number + 1, v_fee_fund, NULL, true, p_fee_cover);
      END IF;

      INSERT INTO public.donation_intake_contacts (
        tenant_id, donation_id, legal_entity_id, email, first_name, last_name, address,
        actor_user_id, actor_email, actor_email_confirmed
      )
      VALUES (
        p_tenant_id, v_id, v_entity, v_email, v_first, v_last, v_address,
        v_actor_user, v_actor_email, v_actor_confirmed
      );

      v_operation := tenant_guard.money_enqueue_payment_request(v_id);

      INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
      VALUES (
        p_tenant_id,
        v_actor_user,
        'gift_intake_begun',
        'donation',
        v_id::TEXT,
        pg_catalog.jsonb_build_object(
          'entry_surface', p_entry_surface,
          'site_id', v_site,
          'lines', pg_catalog.jsonb_array_length(p_lines),
          'fee_cover', p_fee_cover,
          'request_digest', v_request_digest,
          'operation_id', v_operation
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'created',
        'donation_id', v_id,
        'operation_id', v_operation,
        'tenant_id', tenant_guard.current_tenant_id(),
        'amount', v_sum + p_fee_cover,
        'currency', v_currency,
        'provider_account', v_binding.provider_account_ref,
        'payment_intent', NULL,
        'gift_state', 'open'
      );
    END IF;

    SELECT r.request_digest, r.donation_id
      INTO v_existing
      FROM public.donation_intake_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.key_digest = v_key_digest;
  END IF;

  IF (v_existing.request_digest = v_request_digest) IS NOT TRUE THEN
    RAISE EXCEPTION 'idempotency_key_reused'
      USING ERRCODE = '23505',
            DETAIL = 'This key began another gift; a new gift needs a new key.';
  END IF;

  SELECT d.id, d.amount, d.currency, d.provider_account_ref, d.stripe_payment_intent_id, d.status
    INTO v_replay
    FROM public.donations AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = v_existing.donation_id;

  SELECT o.id, o.status, o.outcome_unknown
    INTO v_operation, v_operation_status, v_operation_unknown
    FROM public.donation_saga_outbox AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.donation_id = v_existing.donation_id
     AND o.request_kind = 'create_payment';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'replayed',
    'donation_id', v_replay.id,
    'operation_id', v_operation,
    'tenant_id', tenant_guard.current_tenant_id(),
    'amount', v_replay.amount,
    'currency', v_replay.currency,
    'provider_account', v_replay.provider_account_ref,
    'payment_intent', v_replay.stripe_payment_intent_id,
    'gift_state', CASE
                    WHEN v_replay.status = 'completed'
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'succeeded'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.payment_event_cases AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
                         )
                    THEN 'paid'
                    WHEN EXISTS (
                           SELECT 1
                             FROM public.payment_observations AS p
                            WHERE p.tenant_id = p_tenant_id
                              AND p.donation_id = v_replay.id
                              AND p.effect_kind = 'canceled'
                         )
                      OR EXISTS (
                           SELECT 1
                             FROM public.donation_saga_outbox AS c
                            WHERE c.tenant_id = p_tenant_id
                              AND c.donation_id = v_replay.id
                              AND c.request_kind = 'cancel_payment'
                              AND c.status = 'linked'
                         )
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status IN ('refused', 'abandoned'))
                      OR (v_replay.stripe_payment_intent_id IS NULL
                          AND v_operation_status = 'dead_letter'
                          AND v_operation_unknown IS FALSE)
                    THEN 'closed'
                    WHEN v_replay.status = 'abandoned'
                      OR v_operation_status IN ('refused', 'dead_letter', 'abandoned')
                    THEN 'unconfirmed'
                    ELSE 'open'
                  END
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_host text;
  v_site uuid;
  v_user uuid;
  v_email text;
  v_key text;
  v_digest text;
  v_existing record;
  v_line jsonb;
  v_entity uuid;
  v_target_entity uuid;
  v_binding record;
  v_fee_fund uuid;
  v_code text;
  v_source uuid;
  v_group uuid;
  v_cohort uuid;
  v_leg uuid;
  v_epoch uuid;
  v_op uuid;
  v_total bigint;
  v_anchor date;
  v_params jsonb;
  v_customer text;
  v_items jsonb;
  v_pred uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := lower(regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''));
  v_user := (p_actor->>'user_id')::uuid;
  v_email := lower(btrim(p_contact->>'email'));
  v_code := lower(btrim(p_source));
  v_group := gen_random_uuid();
  v_cohort := gen_random_uuid();
  v_leg := gen_random_uuid();
  v_epoch := gen_random_uuid();
  v_op := gen_random_uuid();
  v_total := p_fee;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'organization_inactive' USING ERRCODE='55000';
  END IF;
  IF p_surface = 'website' AND p_actor IS NULL AND p_site_id IS NULL THEN
    PERFORM 1 FROM private.share_lock_site_domain(p_tenant_id,v_host) d
     WHERE d.state='active' AND 'website'=ANY(d.surfaces);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
    SELECT s.id INTO v_site FROM public.site_domains d
      JOIN public.sites s ON s.tenant_id=d.tenant_id AND s.id=d.site_id
     WHERE d.tenant_id=p_tenant_id AND d.host=v_host AND s.status='active' FOR SHARE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
  ELSIF p_surface='donor_account' AND v_user IS NOT NULL THEN
    IF private.lock_donor_assignment(p_tenant_id,v_user) IS NOT TRUE
       OR NOT EXISTS (
         SELECT FROM public.account_links al
          WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND al.party_id IS NOT NULL
       )
       OR private.own_giving_record(p_tenant_id,v_user,p_actor) IS NOT TRUE
       OR v_email IS DISTINCT FROM lower(btrim(p_actor->>'email')) THEN
      RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE='42501';
    END IF;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id INTO v_site FROM public.sites s WHERE s.tenant_id=p_tenant_id
       AND s.id=p_site_id AND s.status='active' FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'source_site_not_admitted' USING ERRCODE='22023';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
  END IF;

  IF (length(p_key) BETWEEN 1 AND 200 AND p_key !~ '[[:cntrl:]]'
      AND (v_user IS NOT NULL OR p_key NOT LIKE 'login:%')) IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(coalesce('login:'||v_user::text||':','')||p_key,'UTF8')),'hex');
  v_digest := encode(sha256(convert_to(jsonb_build_array(v_host,p_surface,v_site,p_lines,p_fee,
    p_pm,p_anon,v_code,p_contact - '{shown_terms,shown_card_rate_bps}'::text[] #- '{restart,known}',p_actor,p_cadence)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('monthly:'||p_tenant_id::text||':'||v_key,0));

  SELECT g.id,g.req_digest,g.commitment_status,g.provider_account_id,g.currency,c.id AS cohort_id,
         c.ctrl_state,l.sub_id,e.giving_tz,e.anchor_date,o.expected_cents,op.id AS op_id,
         -- Collection can precede allocation. Only the invoice returned by
         -- this checkout's create operation can confirm its first payment.
         EXISTS (
           SELECT FROM public.recurring_invoices i
           JOIN public.recurring_invoice_effects fx
             ON fx.tenant_id=i.tenant_id AND fx.inv_row_id=i.id
            AND (fx.provider_account_id,fx.livemode,fx.invoice_id)=(i.provider_account_id,i.livemode,i.invoice_id)
            AND fx.effect_kind='paid' AND fx.amount_cents=i.paid_cents
           WHERE i.tenant_id=g.tenant_id AND i.group_id=g.id AND i.leg_id=l.id
             AND i.provider_account_id=g.provider_account_id AND i.livemode=g.livemode
             AND op.request_kind='create_subscription' AND i.invoice_id=op.res_payload->>'latest_invoice_id'
             AND i.due_cents>0 AND i.paid_cents>0 AND i.pi_id IS NOT NULL
         ) AS first_invoice_paid,
         (op.request_kind='create_subscription' AND op.status='refused' AND NOT op.unknown_out
          AND g.commitment_status='not_started' AND o.status='not_started' AND l.sub_id IS NULL) AS creation_refused,
         op.res_payload->>'latest_invoice_id' AS invoice
    INTO v_existing
    FROM public.recurring_groups g
    JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
    JOIN public.recurring_schedule_epochs e ON e.tenant_id=g.tenant_id AND e.cohort_id=c.id AND e.epoch_num=1
    JOIN public.recurring_execution_legs l ON l.tenant_id=g.tenant_id AND l.cohort_id=c.id AND l.leg_index=1 AND l.binding_epoch=1
    JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.leg_id=l.id AND o.occ_num=1
    JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.cohort_id=c.id AND op.cohort_seq=1
   WHERE g.tenant_id=p_tenant_id AND g.key_digest=v_key;
  IF FOUND THEN
    IF v_existing.req_digest <> v_digest THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505';
    END IF;
    IF v_existing.ctrl_state <> 'managed'
       AND NOT (v_existing.ctrl_state='control_lost' AND v_existing.creation_refused) THEN
      RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
    END IF;
    RETURN jsonb_build_object('outcome','replayed','group_id',v_existing.id,'cohort_id',v_existing.cohort_id,
      'op_id',v_existing.op_id,'amount_cents',v_existing.expected_cents,'currency',v_existing.currency,
      'giving_tz',v_existing.giving_tz,'anchor_date',v_existing.anchor_date,'provider_account_id',v_existing.provider_account_id,
      'sub_id',v_existing.sub_id,'latest_invoice_id',v_existing.invoice,'status',v_existing.commitment_status,
      'first_invoice_paid',v_existing.first_invoice_paid);
  END IF;

  IF (p_pm='card' AND p_cadence='monthly' AND p_anon IS NOT NULL
      AND jsonb_typeof(p_lines)='array' AND jsonb_array_length(p_lines) BETWEEN 1 AND 20
      AND jsonb_array_length(p_lines)+(p_fee>0)::int<=20 AND p_fee BETWEEN 0 AND 99999999) IS NOT TRUE THEN
    RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
  END IF;
  IF (v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      AND length(v_email)<=254 AND length(coalesce(p_contact->>'first_name',''))<=200
      AND length(coalesce(p_contact->>'last_name',''))<=200) IS NOT TRUE THEN
    RAISE EXCEPTION 'contact_required' USING ERRCODE='22023';
  END IF;
  IF p_contact ? 'restart' THEN
    v_pred := private.lock_restarted_gift(p_tenant_id,v_user,p_contact->'restart',p_lines);
  END IF;
  -- Match the close command's shortcut lock order without reordering stored lines.
  FOR v_line IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_lines)
    ORDER BY (value->>'fund_id')::uuid
  LOOP
    IF (jsonb_typeof(v_line->'amount')='number' AND v_line->>'amount' ~ '^[1-9][0-9]{0,7}$'
        AND (v_line ? 'fund_id') <> (v_line ? 'missionary_id')) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
    END IF;
    -- The lock comes first, so that a close that was under way is seen.
    PERFORM f.id FROM public.funds f
     WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid FOR SHARE;
    SELECT t.legal_entity_id INTO v_target_entity
      FROM private.new_gift_target(p_tenant_id,(v_line->>'fund_id')::uuid,(v_line->>'missionary_id')::uuid) t
     WHERE t.standing='open';
    IF v_target_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found' USING ERRCODE='22023';
    END IF;
    IF v_entity <> v_target_entity THEN
      RAISE EXCEPTION 'lines_span_entities' USING ERRCODE='22023';
    END IF;
    v_entity := v_target_entity;
    v_total := v_total+(v_line->>'amount')::bigint;
  END LOOP;
  IF v_total NOT BETWEEN 50 AND 99999999 OR p_fee*100>(v_total-p_fee)*6+10000 THEN
    RAISE EXCEPTION 'amount_out_of_range' USING ERRCODE='22023';
  END IF;
  SELECT b.id,b.provider_account_ref AS account INTO v_binding FROM public.payment_account_bindings b
    JOIN public.legal_entities e ON e.tenant_id=b.tenant_id AND e.id=b.legal_entity_id
   WHERE b.tenant_id=p_tenant_id AND b.legal_entity_id=v_entity AND NOT b.livemode
     AND b.status='active' AND e.currency='usd' FOR SHARE OF b
     -- As in begin_line_gift: no statement is saved between the check and the lines.
     FOR KEY SHARE OF e;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
  END IF;
  IF private.shown_terms_changed(p_tenant_id,p_lines,p_contact->'shown_terms') THEN
    RAISE EXCEPTION 'terms_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_terms_for(p_tenant_id,p_lines)::text;
  END IF;
  IF private.shown_card_fee_changed(p_tenant_id,p_fee,p_contact->'shown_card_rate_bps') THEN
    RAISE EXCEPTION 'fee_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_card_fee(p_tenant_id)::text;
  END IF;
  IF p_fee>0 THEN
    SELECT f.id INTO STRICT v_fee_fund FROM public.funds f WHERE f.tenant_id=p_tenant_id
      AND f.legal_entity_id=v_entity AND f.is_reserved_fee_cover;
    p_lines := p_lines || jsonb_build_object('fund_id',v_fee_fund,'amount',p_fee);
  END IF;
  IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
    SELECT id INTO v_source FROM public.giving_source_codes WHERE tenant_id=p_tenant_id AND code=v_code AND is_active;
  ELSE
    v_code := NULL;
  END IF;

  v_anchor := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  IF p_contact->>'anchor_date' IS DISTINCT FROM to_char(v_anchor,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'schedule_changed' USING ERRCODE='22023', DETAIL=to_char(v_anchor,'YYYY-MM-DD');
  END IF;

  INSERT INTO public.recurring_groups
    (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,
     cover_fees,pm_class,is_anonymous,site_id,surface,source_code_id,unlisted_code,
     key_digest,req_digest,needs_proof,commitment_status,commitment_revision,pred_group_id)
  VALUES (p_tenant_id,v_group,v_entity,v_binding.id,v_binding.account,false,'usd','monthly',
          p_fee>0,'card',p_anon,v_site,p_surface,v_source,CASE WHEN v_source IS NULL THEN v_code END,
          v_key,v_digest,false,'pending',1,v_pred);
  INSERT INTO public.recurring_intake_contacts
    (tenant_id,group_id,email,first_name,last_name,address,actor_user_id,actor_email,email_confirmed)
  VALUES (p_tenant_id,v_group,v_email,nullif(btrim(p_contact->>'first_name'),''),
          nullif(btrim(p_contact->>'last_name'),''),nullif(p_contact->'address','null'::jsonb),
          v_user,p_actor->>'email',coalesce((p_actor->>'email_confirmed')::boolean,false));

  WITH "added" AS (
    INSERT INTO public.recurring_lines
      (tenant_id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
    SELECT p_tenant_id,v_group,v_entity,n,(l->>'fund_id')::uuid,(l->>'missionary_id')::uuid,
           p_fee>0 AND n=jsonb_array_length(p_lines),'active'
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS lines(l,n)
    RETURNING *
  ), "terms" AS (
    INSERT INTO public.recurring_line_terms
      (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,
       amount_cents,effective_date,by_kind,by_user_id,purpose_snapshot)
    SELECT tenant_id,group_id,id,1,1,fund_id,missionary_id,is_fee_cover,
           (p_lines->(line_num-1)->>'amount')::bigint,v_anchor,'intake',v_user,
           pg_catalog.jsonb_build_object('shown_digest',
             private.shown_line_digest(p_contact->'shown_terms',line_num,fund_id::text)) FROM "added"
    RETURNING line_id,amount_cents
  )
  SELECT jsonb_agg(jsonb_build_object('line_id',t.line_id,'amount_cents',t.amount_cents) ORDER BY a.line_num)
    INTO v_items FROM "terms" t JOIN "added" a ON a.id=t.line_id;

  IF v_user IS NOT NULL THEN
    SELECT pc.customer_id INTO v_customer FROM public.account_links al
      JOIN public.donors d ON d.tenant_id=al.tenant_id AND d.party_id=al.party_id
      JOIN public.donor_provider_customers pc ON pc.tenant_id=d.tenant_id AND pc.donor_id=d.id
     WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND pc.binding_id=v_binding.id
       AND pc.provider_account_id=v_binding.account AND NOT pc.livemode;
  END IF;
  INSERT INTO public.recurring_cohorts
    (tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
  VALUES (p_tenant_id,v_cohort,v_group,v_binding.id,v_binding.account,false,v_customer,'managed',1);
  INSERT INTO public.recurring_schedule_epochs
    (tenant_id,id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
  VALUES (p_tenant_id,v_epoch,v_cohort,1,'monthly','UTC',v_anchor,extract(day FROM v_anchor),v_anchor);
  INSERT INTO public.recurring_execution_legs
    (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
  VALUES (p_tenant_id,v_leg,v_cohort,1,1,v_binding.account,false,true);
  INSERT INTO public.recurring_occurrences
    (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
  VALUES (p_tenant_id,v_cohort,v_leg,v_epoch,1,1,v_anchor,v_total,'scheduled');

  v_params := jsonb_build_object('group_id',v_group,'currency','usd',
    'customer_id',v_customer,'items',v_items,'anchor_date',v_anchor);
  INSERT INTO public.recurring_provider_ops
    (tenant_id,id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
     idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
  VALUES (p_tenant_id,v_op,v_group,v_cohort,1,v_binding.id,v_binding.account,false,'create_subscription',
          'rec:'||v_group::text||':create_subscription',v_params,
          encode(sha256(convert_to(v_params::text,'UTF8')),'hex'),'queued',0,5,now(),false);
  RETURN jsonb_build_object('outcome','created','group_id',v_group,'cohort_id',v_cohort,
    'op_id',v_op,'amount_cents',v_total,'currency','usd','giving_tz','UTC','anchor_date',v_anchor,
    'provider_account_id',v_binding.account,'sub_id',NULL,'latest_invoice_id',NULL,'status','pending','first_invoice_paid',false);
END;

$function$;

-- What Finance reads: words and reasons that name a withheld worker are not in
-- the answer, and words_kept_back or reason_kept_back beside them says that this
-- is why. Finance can still decide on them, and what it decided still counts.
DO $edit$
DECLARE
  v_source TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.read_accounting_donor_terms(uuid,uuid)'::REGPROCEDURE
  );
  v_old TEXT := $old$  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
$old$;
  v_new TEXT := $new$  -- Words and reasons that name a withheld worker are not in the answer.
  WITH one AS MATERIALIZED (
    SELECT o.value AS terms, o.place
      FROM pg_catalog.jsonb_array_elements(v_sets) WITH ORDINALITY AS o(value, place)
  ), decision AS MATERIALIZED (
    SELECT o.place AS terms_place, d.value AS said, d.place
      FROM one AS o
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(o.terms -> 'decisions')
           WITH ORDINALITY AS d(value, place)
  ), naming AS MATERIALIZED (
    SELECT t.text
      FROM private.texts_naming_withheld_worker(v_ctx.tenant_id, ARRAY(
             SELECT o.terms ->> 'words' FROM one AS o
             UNION
             SELECT d.said ->> 'reason' FROM decision AS d
           )) AS t(text)
  ), answered AS (
    SELECT d.terms_place,
           pg_catalog.jsonb_agg(
             d.said || CASE WHEN d.said ->> 'reason' IN (SELECT n.text FROM naming AS n)
                            THEN '{"reason": null, "reason_kept_back": true}'::JSONB
                            ELSE '{"reason_kept_back": false}'::JSONB END
             ORDER BY d.place) AS decisions
      FROM decision AS d
     GROUP BY d.terms_place
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           o.terms
             || CASE WHEN o.terms ->> 'words' IN (SELECT n.text FROM naming AS n)
                     THEN '{"words": null, "words_state": "removed", "words_kept_back": true}'::JSONB
                     ELSE '{"words_kept_back": false}'::JSONB END
             || pg_catalog.jsonb_build_object('decisions', COALESCE(a.decisions, '[]'::JSONB))
           ORDER BY o.place), '[]'::JSONB)
    INTO v_sets
    FROM one AS o
    LEFT JOIN answered AS a ON a.terms_place = o.place;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_source, v_old)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected text of tenant_guard.read_accounting_donor_terms(uuid,uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_source, v_old, v_new);
END;
$edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_missionary_gift_statement(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_statement TEXT,
  p_expected_version INTEGER,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.set_missionary_gift_statement(
    p_tenant_id, p_legal_entity_id, p_statement, p_expected_version, p_reason
  );
$$;

ALTER FUNCTION public.set_missionary_gift_statement(UUID, UUID, TEXT, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_missionary_gift_statement(UUID, UUID, TEXT, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_missionary_gift_statement(UUID, UUID, TEXT, INTEGER, TEXT)
  TO authenticated;

COMMENT ON COLUMN public.donation_intake_lines.purpose_snapshot IS
  'What the gift was for at giving, filled by the table itself; NULL on lines from before AL-695, which are never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms.state is captured: text is exactly what checkout showed for this fund when the gift was started; a repeated request keeps it. For a missionary, and for a fund that stands for one, it is the legal entity''s statement in private.missionary_gift_statements, the same for every missionary. It is built by private.checkout_line_terms() and never sent by the browser, and is saved with its reference and digest. The reference of a statement names the legal entity and the version, never the missionary. not_captured: checkout showed no such words, or an older page did not say; not_applicable on the fee line. That digest is lowercase hex SHA-256 of the UTF-8 bytes of (jsonb with text and reference)::text. A worker is saved by ID only: missionary_display_name is always null here. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. monthly_signup_terms is not_applicable when the gift is not monthly, not_recorded on monthly lines from before sign-up terms were kept, and otherwise an object with a state. found: what the donor signed up for, in the version this payment was charged under. allocated_by_staff: the same, but the payment did not match the terms and staff divided it, so the amounts may differ. signup_older_than_record: the donor signed up before Core kept this. terms_version_not_found: no terms are known for this payment or line. line_not_identified: staff divided the payment and two sign-up lines have this target. Its digest covers its own identity in the same way. Its donor_terms has the words of the sign-up page. Only postgres reads it.';

COMMENT ON COLUMN public.posted_gift_lines.purpose_snapshot IS
  'What the gift was for, filled by the table itself at posting; NULL on lines from before AL-695, which are never filled in later. A fund keeps the donor''s version from the intake line; a worker''s name is asked at posting. allocation.state chosen_by_staff means that staff chose the fund or worker of a payment that had no checkout. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. Evidence digest, as lowercase hex SHA-256 of UTF-8 bytes: of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text; when allocation.state is changed_in_review, of the text of allocation.donor_lines as a jsonb array, each element without missionary_display_name; for an import, the row_hash of the import row, NULL when that row was not found. monthly_signup_terms has the states described on donation_intake_lines, and changed_in_review when staff changed the split: the intake lines then keep the terms. donor_terms has the state and words of the donor''s intake line, with text null when these are a fund''s own words and the fund is a worker''s now (the statement about gifts to missionaries names nobody and stays), and is not_captured when staff changed the split: the intake lines then keep the words. Only postgres reads it: a worker may since have been restricted.';

NOTIFY pgrst, 'reload schema';

COMMIT;
