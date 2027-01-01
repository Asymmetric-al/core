-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate standing exclusions on private.native_period_admission, private.correction_answer and tenant_guard.change_accounting_period, whose callers keep their grants through CREATE OR REPLACE. issue=AL-3702
-- AL-3702 (native fund accounting, task 4.4): after a restore, the books are
-- checked before they post.
--
-- A database that came out of a backup may hold entries that no trigger looked
-- at. Core notices it, keeps the books of each legal entity shut, checks every
-- entry, and lets a person in finance open them again. Gifts, receipts and
-- support balances read none of this and go on.
--
-- 1. private.database_identity(): which database this is, from three signs: the
--    system identifier of the server, the timeline of its write-ahead log, and
--    the number of the database. A dump that is loaded elsewhere changes the
--    first or the last; a recovery from a backup changes the timeline. A move or
--    an upgrade of the server can change it too: then the books are checked once
--    for nothing. This file calls it, so a server that refuses it stops the
--    release.
-- 2. private.accounting_book_checks: one line of numbers for each set of books,
--    appended only. started: the books began in this database. hold: the operator
--    says they came out of a backup. failed and passed: how a check ended, with
--    the text of its result. native_preparation is NULL on a hold of an entity
--    that has no Native books.
-- 3. private.accounting_book_check_parts: the check runs in parts of up to 5,000
--    entries. The server decides from these rows whether every entry was checked
--    since the newest row of 2, in this database.
-- 4. private.native_books_hold(...): the one answer to "do these books wait?". Every
--    command that posts, closes, issues or moves books asks it and nothing else.
--    private.native_period_admission and tenant_guard.change_accounting_period ask
--    it from now on. Their bodies are those of 20270357348000 with that added; the
--    audit row of a change also says its reason and its time, which the check
--    compares. private.correction_answer, from 20270357363500, names the wait instead
--    of stopping at a month it can't read. Two more get only the question, in the text
--    they have: private.accounting_refund_candidate, so that a release of refunds says
--    that it waits and not that something changed, and
--    tenant_guard.settle_bank_reconciliation, before it finishes or reopens one. A
--    release from a restriction asks through private.native_period_admission.
-- 5. Two triggers refuse an entry and a period change while the books wait, for
--    every role. They take no lock.
-- 6. private.hold_native_books(...): the operator's own word, after every restore.
--    Nobody but the owner may call it: only who has the database can know this.
-- 7. private.native_entry_faults(...) and private.native_book_faults(...): what is
--    wrong with an entry, and with the books as a whole. They answer with
--    identifiers, dates, amounts and codes, never with the text of an entry or its
--    digest. The second one also proves that a closed month still refuses: it
--    tries to store an entry of one cent there and always takes it back. Each entry
--    is compared with where it came from:
--    - a gift, a refund or a failed refund with what Giving holds, its effect lines
--      and what they cover (private.native_refund_intent_holds). What Giving wrote
--      after the release is no fault;
--    - the opening with its approved package (private.native_opening_entry_holds);
--    - a release from a restriction with its evidence and with those rules of
--      private.accounting_entry_restrictions_complete() that a later entry can't
--      change (private.native_release_entry_holds). What is left of the expense and
--      of the restriction can change rightly, so nothing here asks for it. No row
--      reviews a release that was made: private.accounting_release_reviews says why
--      one was not.
--    An entry of any other origin is a fault: a slice that brings a new source adds
--    its comparison. A correct entry must never be one, because nobody in finance can
--    settle it and the books stay shut.
-- 8. private.native_book_guards(): the triggers, keys and unique indexes that protect
--    the books and what they come from, by name. A slice that adds one to these tables
--    adds it here.
-- 9. Three human commands with their public wrappers. read_accounting_book_check
--    needs accounting.view. check_accounting_books (one part) and
--    confirm_accounting_book_check (the last step) need accounting.manage_setup. The
--    wrappers give the request 60 seconds, because the last step reads the whole book.
--
-- An entry by hand, a release from a restriction or a close that the audit log names
-- and the books lack can be settled with a reason: no backup has it, and somebody
-- enters it again. Nothing else can: an accepted change would make a changed entry
-- valid. An opening is missing also when no audit row names it, because the approved
-- package says that there was one.
--
-- The reconciliations of bank statements are outside the check: a line that one names
-- and the books lack is found as the entry that is missing.
--
-- What this can't find: an entry that vanished together with its audit row, an
-- entry by hand whose text, digest and audit row were changed together, and books
-- this database does not know at all. Only a record outside the database finds
-- those (task 16.5).
--
-- Expand only: nothing is backfilled and no existing row changes. The file refuses
-- to run where Native books have already started. None can have: nothing answers
-- yes to private.native_books_can_start.
--
-- Locks. A part takes the tenant row FOR SHARE, the assignment FOR SHARE, then
-- accounting_books:<tenant> shared. The last step and the hold take that lock
-- exclusively. Nothing in giving takes it. This file takes SHARE ROW EXCLUSIVE on
-- public.tenants, private.accounting_destinations, private.accounting_entries and
-- private.accounting_period_changes while it creates empty tables and triggers.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run
-- stops at CREATE FUNCTION private.database_identity() with SQLSTATE 42723
-- (duplicate_function) and changes nothing. Whether the file has committed:
-- SELECT to_regclass('private.accounting_book_checks') IS NOT NULL;
-- Down: rollback_20270357366840_al3702_restore_check.sql, which refuses while any
-- row exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_destinations AS d WHERE d.kind = 'core_ledger') THEN
    RAISE EXCEPTION 'Native books have already started; give them their first row by a reviewed migration'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE FUNCTION private.database_identity()
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.concat_ws(':',
           (SELECT c.system_identifier FROM pg_catalog.pg_control_system() AS c),
           pg_catalog.left(pg_catalog.pg_walfile_name(
             pg_catalog.pg_current_wal_insert_lsn()), 8),
           (SELECT d.oid FROM pg_catalog.pg_database AS d
             WHERE d.datname = pg_catalog.current_database()));
$$;

ALTER FUNCTION private.database_identity() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.database_identity()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.database_identity() TO tenant_guard;

COMMENT ON FUNCTION private.database_identity() IS
  'Which database this is: the system identifier of the server, the timeline of its write-ahead log and the number of the database. Another value than before means that these rows were restored or moved (AL-3702).';

DO $$
BEGIN
  IF (private.database_identity() ~ '^[0-9]+:[0-9A-F]{8}:[0-9]+$') IS NOT TRUE THEN
    RAISE EXCEPTION 'this server does not say which database it is'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE TABLE private.accounting_book_checks (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT,
  sequence BIGINT NOT NULL
    CONSTRAINT accounting_book_checks_sequence_check CHECK (sequence >= 1),
  kind TEXT NOT NULL
    CONSTRAINT accounting_book_checks_kind_check
      CHECK (kind IN ('started', 'hold', 'failed', 'passed')),
  database_identity TEXT NOT NULL,
  reason TEXT
    CONSTRAINT accounting_book_checks_reason_check CHECK (
      reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  content TEXT,
  content_sha256 TEXT,
  recorded_at TIMESTAMPTZ NOT NULL,
  recorded_by UUID,
  recorded_by_assignment_id UUID,
  command_id UUID,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT accounting_book_checks_sequence_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, legal_entity_id, native_preparation, sequence),
  CONSTRAINT accounting_book_checks_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_book_checks_shape_check CHECK (
    CASE WHEN kind IN ('failed', 'passed')
      THEN pg_catalog.num_nonnulls(
             content, content_sha256, recorded_by, recorded_by_assignment_id, command_id) = 5
      ELSE pg_catalog.num_nonnulls(
             content, content_sha256, recorded_by, recorded_by_assignment_id, command_id) = 0
    END
    AND (reason IS NOT NULL OR kind IN ('started', 'failed'))
    AND (native_preparation IS NOT NULL OR kind <> 'started')
  ),
  CONSTRAINT accounting_book_checks_digest_check CHECK (
    content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex')
  ),
  CONSTRAINT accounting_book_checks_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_book_checks_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT
);

CREATE TABLE private.accounting_book_check_parts (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  check_sequence BIGINT NOT NULL
    CONSTRAINT accounting_book_check_parts_sequence_check CHECK (check_sequence >= 0),
  database_identity TEXT NOT NULL,
  after_entry_id UUID,
  first_entry_id UUID NOT NULL,
  last_entry_id UUID NOT NULL,
  entry_count INTEGER NOT NULL
    CONSTRAINT accounting_book_check_parts_count_check CHECK (entry_count BETWEEN 1 AND 5000),
  findings JSONB NOT NULL
    CONSTRAINT accounting_book_check_parts_findings_check
      CHECK (pg_catalog.jsonb_typeof(findings) = 'array'),
  checked_at TIMESTAMPTZ NOT NULL,
  checked_by UUID NOT NULL,
  checked_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, command_id),
  CONSTRAINT accounting_book_check_parts_after_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, legal_entity_id, native_preparation,
                               check_sequence, database_identity, after_entry_id),
  CONSTRAINT accounting_book_check_parts_order_check CHECK (
    first_entry_id <= last_entry_id
    AND (after_entry_id < first_entry_id) IS NOT FALSE
  ),
  CONSTRAINT accounting_book_check_parts_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_book_checks OWNER TO postgres;
ALTER TABLE private.accounting_book_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_book_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_book_checks
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_book_checks TO tenant_guard;

ALTER TABLE private.accounting_book_check_parts OWNER TO postgres;
ALTER TABLE private.accounting_book_check_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_book_check_parts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_book_check_parts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_book_check_parts TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_book_checks
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON private.accounting_book_check_parts
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

COMMENT ON TABLE private.accounting_book_checks IS
  'Whether Native books may post after a restore, one appended row each time that changes: started, hold, failed or passed. The newest row of a set of books decides (AL-3702).';
COMMENT ON TABLE private.accounting_book_check_parts IS
  'The parts of a check of Native books after a restore, up to 5,000 entries each, append-only. A part counts only for the row of accounting_book_checks and the database it was made on (AL-3702).';

CREATE TRIGGER accounting_book_checks_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_book_checks
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_book_checks_no_truncate
  BEFORE TRUNCATE ON private.accounting_book_checks
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_book_check_parts_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_book_check_parts
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_book_check_parts_no_truncate
  BEFORE TRUNCATE ON private.accounting_book_check_parts
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_book_checks
  ENABLE ALWAYS TRIGGER accounting_book_checks_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_book_checks_no_truncate;
ALTER TABLE private.accounting_book_check_parts
  ENABLE ALWAYS TRIGGER accounting_book_check_parts_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_book_check_parts_no_truncate;

CREATE FUNCTION private.record_native_books_started()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO private.accounting_book_checks (
    tenant_id, legal_entity_id, native_preparation, sequence, kind, database_identity, recorded_at
  )
  VALUES (
    NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, 1, 'started',
    private.database_identity(), pg_catalog.clock_timestamp()
  );

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.record_native_books_started() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_native_books_started()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER accounting_destinations_books_started
  AFTER INSERT ON private.accounting_destinations
  FOR EACH ROW WHEN (NEW.kind = 'core_ledger')
  EXECUTE FUNCTION private.record_native_books_started();

COMMENT ON TRIGGER accounting_destinations_books_started ON private.accounting_destinations IS
  'Not enabled always, on purpose: a replayed or restored destination must not look like books that began in this database (AL-3702).';

CREATE FUNCTION private.native_books_hold(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN newest.kind = 'hold' THEN 'restore_check_due'
           WHEN newest.kind = 'failed' THEN 'restore_check_failed'
           WHEN p_native_preparation IS NULL THEN NULL
           WHEN newest.database_identity = private.database_identity() THEN NULL
           ELSE 'restore_check_due'
         END
    FROM (SELECT 1) AS asked
    LEFT JOIN LATERAL (
      SELECT c.kind, c.database_identity
        FROM private.accounting_book_checks AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation IS NOT DISTINCT FROM p_native_preparation
       ORDER BY c.sequence DESC
       LIMIT 1
    ) AS newest ON TRUE;
$$;

ALTER FUNCTION private.native_books_hold(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_hold(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_hold(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.native_books_hold(UUID, UUID, BIGINT) IS
  'Whether Native books wait for the check after a restore: restore_check_due, restore_check_failed or NULL. Whatever posts, closes, issues or moves books asks this and nothing else. A NULL preparation asks about an entity without Native books, which only a hold by the operator keeps waiting (AL-3702).';

COMMENT ON FUNCTION private.native_books_can_start(UUID, UUID) IS
  'Whether a Legal Entity may start Native books. No, until Core has the entries, periods, close and reports to keep them, the confirmed policy covers U.S. dollars and field offices, and nothing from a restore is unresolved. The slice that delivers those replaces this function. Before the answer becomes yes, approve_native_books must release gifts dated on or after the opening date instead of refusing them, and must take the approver''s choice of how often releases are made. The answer must stay no while private.native_books_hold(tenant, legal entity, NULL) is not NULL: the operator said that this entity came out of a backup (AL-3702).';

CREATE FUNCTION private.accounting_books_wait_for_check()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF private.native_books_hold(
       NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation) IS NOT NULL THEN
    RAISE EXCEPTION 'accounting_books_wait_for_check'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.accounting_books_wait_for_check() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_books_wait_for_check()
  FROM PUBLIC, anon, authenticated, service_role;

-- Triggers run in the order of their names: a change of a month that does not
-- follow from the ones before it keeps the refusal of accounting_period_changes_guard.
CREATE TRIGGER accounting_entries_wait_for_check
  BEFORE INSERT ON private.accounting_entries
  FOR EACH ROW EXECUTE FUNCTION private.accounting_books_wait_for_check();
CREATE TRIGGER accounting_period_changes_wait_for_check
  BEFORE INSERT ON private.accounting_period_changes
  FOR EACH ROW EXECUTE FUNCTION private.accounting_books_wait_for_check();
ALTER TABLE private.accounting_entries
  ENABLE ALWAYS TRIGGER accounting_entries_wait_for_check;
ALTER TABLE private.accounting_period_changes
  ENABLE ALWAYS TRIGGER accounting_period_changes_wait_for_check;

CREATE FUNCTION private.hold_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_reason TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_reason TEXT := pg_catalog.btrim(p_reason, E' \t\r\n');
  v_tenant UUID;
  v_entity UUID;
  v_preparation BIGINT;
  v_held INTEGER := 0;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  ELSIF (v_reason ~ '[^[:space:]]' AND pg_catalog.char_length(v_reason) <= 500) IS NOT TRUE
        OR (p_legal_entity_id IS NOT NULL AND p_tenant_id IS NULL) THEN
    RAISE EXCEPTION 'accounting_books_hold_invalid'
      USING ERRCODE = '22023';
  ELSIF p_tenant_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM public.accounting_roots AS r
           WHERE r.tenant_id = p_tenant_id
             AND r.legal_entity_id = COALESCE(p_legal_entity_id, r.legal_entity_id)) THEN
    RAISE EXCEPTION 'accounting_books_unknown'
      USING ERRCODE = '22023';
  END IF;

  FOR v_tenant IN
    SELECT DISTINCT r.tenant_id
      FROM public.accounting_roots AS r
     WHERE r.tenant_id = COALESCE(p_tenant_id, r.tenant_id)
     ORDER BY r.tenant_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('accounting_books:' || v_tenant::TEXT, 0)
    );

    FOR v_entity IN
      SELECT r.legal_entity_id
        FROM public.accounting_roots AS r
       WHERE r.tenant_id = v_tenant
         AND r.legal_entity_id = COALESCE(p_legal_entity_id, r.legal_entity_id)
       ORDER BY r.legal_entity_id
    LOOP
      SELECT b.native_preparation INTO v_preparation
        FROM private.accounting_books_state(v_tenant, v_entity) AS b;

      INSERT INTO private.accounting_book_checks (
        tenant_id, legal_entity_id, native_preparation, sequence, kind,
        database_identity, reason, recorded_at
      )
      SELECT v_tenant, v_entity, v_preparation, COALESCE(pg_catalog.max(c.sequence), 0) + 1,
             'hold', private.database_identity(), v_reason, pg_catalog.clock_timestamp()
        FROM private.accounting_book_checks AS c
       WHERE c.tenant_id = v_tenant
         AND c.legal_entity_id = v_entity
         AND c.native_preparation IS NOT DISTINCT FROM v_preparation;

      INSERT INTO public.audit_logs (
        tenant_id, user_id, action, resource_type, resource_id, details
      )
      VALUES (
        v_tenant, NULL, 'accounting_books_held', 'legal_entity', v_entity::TEXT,
        pg_catalog.jsonb_build_object('native_preparation', v_preparation)
      );

      v_held := v_held + 1;
    END LOOP;
  END LOOP;

  RETURN v_held;
END;
$$;

ALTER FUNCTION private.hold_native_books(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.hold_native_books(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.hold_native_books(UUID, UUID, TEXT) IS
  'The operator says that books came out of a backup: they wait until a person checked them. No tenant means every organization, no legal entity means every one of the tenant. Answers how many legal entities were held. Only the owner calls it (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_period_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry_date DATE,
  p_entry_kind TEXT,
  p_person tenant_guard.command_context,
  p_reason TEXT,
  OUT status TEXT,
  OUT native_preparation BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_opening DATE;
  v_permitted BOOLEAN;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_entry_date IS NULL
     OR NOT pg_catalog.isfinite(p_entry_date)
     OR (p_entry_kind IN ('ordinary', 'adjusting', 'reconciling', 'release')) IS NOT TRUE
     OR (p_person).tenant_id <> p_tenant_id THEN
    RAISE EXCEPTION 'native_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_books
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id);

  IF v_books.state <> 'native' THEN
    status := 'books_not_native';
    RETURN;
  END IF;

  native_preparation := v_books.native_preparation;
  status := private.native_books_hold(p_tenant_id, p_legal_entity_id, native_preparation);

  IF status IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = v_books.native_preparation;

  IF p_entry_date < v_opening THEN
    status := 'before_opening';
    RETURN;
  END IF;

  period_start := pg_catalog.date_trunc('month', p_entry_date::TIMESTAMP)::DATE;
  period_state := private.native_period_state(
    p_tenant_id, p_legal_entity_id, v_books.native_preparation, period_start);
  v_permitted := COALESCE(
    'accounting.adjust_closed_periods'
      = ANY (authz.assignment_capabilities((p_person).assignment_id)), FALSE);

  status := CASE
    WHEN period_state = 'open' THEN 'admitted'
    WHEN period_state = 'hard_closed' THEN 'period_hard_closed'
    WHEN p_entry_kind = 'ordinary' THEN 'period_soft_closed'
    WHEN p_entry_kind = 'release' THEN
      CASE WHEN v_permitted THEN 'admitted' ELSE 'release_waits' END
    WHEN NOT v_permitted THEN 'permission_needed'
    WHEN (p_reason ~ '[^[:space:]]') IS NOT TRUE THEN 'reason_missing'
    ELSE 'admitted'
  END;
END;
$$;

REVOKE ALL ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_period_admission(UUID, UUID, DATE, TEXT, tenant_guard.command_context, TEXT)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.correction_answer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_content JSONB,
  p_booking TEXT,
  p_cause TEXT,
  p_source_effective_date DATE,
  p_discovered_on DATE,
  p_provider_posting_date DATE,
  p_treatment TEXT,
  p_reason TEXT,
  p_person tenant_guard.command_context
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_settled_by TEXT;
  v_entry_kind TEXT := CASE p_cause
    WHEN 'accounting_policy_or_mapping_correction' THEN 'adjusting' ELSE 'release' END;
  v_gate RECORD;
  v_month RECORD;
  v_book RECORD;
  v_today DATE;
  v_start DATE;
  v_rule JSONB;
  v_status TEXT;
  v_because TEXT;
  v_treatments TEXT[] := ARRAY[]::TEXT[];
  v_recommended TEXT;
  v_treatment TEXT;
  v_first_open DATE;
  v_later_year BOOLEAN := FALSE;
  v_accounting_date DATE;
BEGIN
  IF (p_booking IN ('correction', 'late_first_booking')) IS NOT TRUE
     OR p_source_effective_date IS NULL
     OR NOT pg_catalog.isfinite(p_source_effective_date)
     OR p_discovered_on IS NULL
     OR NOT pg_catalog.isfinite(p_discovered_on) THEN
    RAISE EXCEPTION 'correction_question_invalid'
      USING ERRCODE = '22023';
  END IF;

  SELECT k.settled_by INTO v_settled_by
    FROM private.correction_causes() AS k
   WHERE k.cause = p_cause;

  SELECT * INTO v_gate
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, p_source_effective_date, v_entry_kind, p_person, p_reason);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  <<asked>>
  BEGIN
    IF p_booking = 'late_first_booking' AND p_cause IS NOT NULL THEN
      v_status := 'refused';
      v_because := 'cause_not_expected';
      EXIT asked;
    ELSIF p_booking = 'correction' AND v_settled_by IS NULL THEN
      v_status := 'refused';
      v_because := 'cause_unknown';
      EXIT asked;
    ELSIF v_settled_by = 'accountant' THEN
      v_status := 'accountant';
      v_because := 'potential_prior_period_error';
      EXIT asked;
    ELSIF v_settled_by = 'provider' THEN
      v_status := CASE WHEN v_gate.status = 'books_not_native'
        THEN 'not_covered_yet' ELSE 'does_not_apply' END;
      v_because := 'only_a_provider_causes_it';
      EXIT asked;
    ELSIF v_gate.status = 'books_not_native' OR p_content IS NULL THEN
      v_status := 'not_confirmed';
      v_because := 'no_version_for_these_books';
      EXIT asked;
    ELSIF p_provider_posting_date IS NOT NULL THEN
      v_status := 'refused';
      v_because := 'provider_date_not_expected';
      EXIT asked;
    ELSIF GREATEST(p_source_effective_date, p_discovered_on) > v_today THEN
      v_status := 'refused';
      v_because := 'date_in_future';
      EXIT asked;
    ELSIF p_discovered_on < p_source_effective_date THEN
      v_status := 'refused';
      v_because := 'discovered_before_it_happened';
      EXIT asked;
    ELSIF v_gate.status IN ('restore_check_due', 'restore_check_failed') THEN
      v_status := 'waits_for_person';
      v_because := v_gate.status;
      EXIT asked;
    ELSIF v_gate.status = 'reason_missing' THEN
      v_status := 'refused';
      v_because := 'reason_missing';
      EXIT asked;
    ELSIF v_entry_kind = 'adjusting' AND v_gate.period_state = 'soft_closed'
          AND v_gate.status = 'admitted' AND pg_catalog.char_length(p_reason) > 500 THEN
      v_status := 'refused';
      v_because := 'reason_too_long';
      EXIT asked;
    END IF;

    v_rule := p_content -> 'months' -> CASE v_gate.status
      WHEN 'admitted' THEN 'open'
      WHEN 'release_waits' THEN 'soft_closed'
      WHEN 'permission_needed' THEN 'soft_closed'
      WHEN 'period_hard_closed' THEN 'hard_closed'
      WHEN 'before_opening' THEN 'before_opening'
    END;

    IF v_rule IS NULL THEN
      RAISE EXCEPTION 'correction_month_unknown'
        USING ERRCODE = '55000';
    END IF;

    v_treatments := ARRAY(
      SELECT t.treatment
        FROM pg_catalog.jsonb_array_elements_text(v_rule -> 'treatments')
          WITH ORDINALITY AS t(treatment, place)
       ORDER BY t.place
    );
    v_recommended := v_rule ->> 'recommended';

    IF 'first_open_month' = ANY (v_treatments) THEN
      SELECT p.opening_date, p.fiscal_year_first_month
        INTO v_book
        FROM private.accounting_native_preparations AS p
       WHERE p.tenant_id = p_tenant_id
         AND p.legal_entity_id = p_legal_entity_id
         AND p.preparation = v_gate.native_preparation;

      v_start := GREATEST(
        pg_catalog.date_trunc('month', p_source_effective_date::TIMESTAMP)::DATE,
        v_book.opening_date);

      WHILE v_start <= v_today LOOP
        SELECT * INTO v_month
          FROM private.native_period_admission(
            p_tenant_id, p_legal_entity_id, v_start, 'ordinary', NULL, NULL);

        v_first_open := CASE WHEN v_month.status = 'admitted'
          THEN COALESCE(v_first_open, v_start) END;
        v_start := (v_start + INTERVAL '1 month')::DATE;
      END LOOP;

      IF v_first_open IS NULL THEN
        v_treatments := pg_catalog.array_remove(v_treatments, 'first_open_month');
        v_recommended := NULLIF(v_recommended, 'first_open_month');
      ELSE
        SELECT y.booked > y.happened
          INTO v_later_year
          FROM (
            SELECT pg_catalog.date_trunc('month', d.happened::TIMESTAMP)
                     - pg_catalog.make_interval(months =>
                         (EXTRACT(MONTH FROM d.happened)::INTEGER
                          - v_book.fiscal_year_first_month + 12) % 12) AS happened,
                   pg_catalog.date_trunc('month', d.booked::TIMESTAMP)
                     - pg_catalog.make_interval(months =>
                         (EXTRACT(MONTH FROM d.booked)::INTEGER
                          - v_book.fiscal_year_first_month + 12) % 12) AS booked
              FROM (SELECT p_source_effective_date AS happened, v_first_open AS booked) AS d
          ) AS y;
      END IF;
    END IF;

    IF pg_catalog.cardinality(v_treatments) = 0 THEN
      v_status := 'accountant';
      v_because := CASE WHEN pg_catalog.jsonb_array_length(v_rule -> 'treatments') = 0
        THEN 'policy_names_no_treatment' ELSE 'no_open_month' END;
      EXIT asked;
    ELSIF (p_treatment IS NULL OR p_treatment = ANY (v_treatments)) IS NOT TRUE THEN
      v_status := 'refused';
      v_because := 'treatment_not_permitted';
      EXIT asked;
    ELSIF v_later_year OR pg_catalog.cardinality(v_treatments) > 1 THEN
      v_because := CASE
        WHEN p_treatment IS NULL THEN NULL
        WHEN (p_person).assignment_id IS NULL THEN 'person_needed'
        WHEN ('accounting.adjust_closed_periods'
                = ANY (authz.assignment_capabilities((p_person).assignment_id))) IS NOT TRUE
          THEN 'permission_needed'
        WHEN (v_later_year OR p_treatment IS DISTINCT FROM v_recommended)
             AND (p_reason ~ '[^[:space:]]') IS NOT TRUE THEN 'reason_missing'
        WHEN pg_catalog.char_length(p_reason) > 500 THEN 'reason_too_long'
      END;

      IF v_because IS NOT NULL THEN
        v_status := 'refused';
        EXIT asked;
      ELSIF p_treatment IS NULL THEN
        v_status := 'choose';
        v_because := CASE WHEN v_later_year THEN 'later_fiscal_year' ELSE 'several_ways' END;
        EXIT asked;
      END IF;
    END IF;

    v_treatment := COALESCE(p_treatment, v_treatments[1]);
    v_because := CASE
      WHEN v_gate.status IN ('release_waits', 'permission_needed') THEN 'month_soft_closed'
      WHEN v_treatment = 'reopen_own_month' THEN 'month_must_be_reopened'
      WHEN v_treatment = 'first_open_month' THEN 'own_month_takes_nothing'
      ELSE 'own_month_takes_it'
    END;
    v_status := CASE
      WHEN v_because IN ('month_soft_closed', 'month_must_be_reopened') THEN 'waits_for_person'
      WHEN v_later_year OR pg_catalog.cardinality(v_treatments) > 1 THEN 'chosen'
      ELSE 'recommended'
    END;
    v_accounting_date := CASE
      WHEN v_status = 'waits_for_person' THEN NULL
      WHEN v_treatment = 'first_open_month' THEN v_first_open
      ELSE p_source_effective_date
    END;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'status', v_status,
    'because', v_because,
    'treatments', pg_catalog.to_jsonb(v_treatments),
    'recommended', v_recommended,
    'treatment', v_treatment,
    'first_open_month', v_first_open,
    'later_fiscal_year', v_later_year,
    'period_state', v_gate.period_state,
    'source_effective_date', p_source_effective_date,
    'discovered_on', p_discovered_on,
    'accounting_effective_date', v_accounting_date,
    'provider_posting_date', NULL,
    'provider_posting_date_is_empty_because', CASE WHEN v_gate.status = 'books_not_native'
      THEN 'not_covered_yet' ELSE 'these_books_have_no_provider' END
  );
END;
$$;

REVOKE ALL ON FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.correction_answer(
  UUID, UUID, JSONB, TEXT, TEXT, DATE, DATE, DATE, TEXT, TEXT, tenant_guard.command_context
) TO tenant_guard;

CREATE FUNCTION private.native_refund_intent_holds(
  p_intent private.accounting_posting_intents
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_intent).amount = (
           SELECT pg_catalog.sum(u.amount)
             FROM private.accounting_coverage_units AS u
            WHERE u.tenant_id = (p_intent).tenant_id
              AND u.posting_intent_id = (p_intent).id)
     AND NOT EXISTS (
       SELECT 1
         FROM (
           SELECT u.posted_gift_line_id, pg_catalog.sum(u.amount) AS amount
             FROM private.accounting_coverage_units AS u
            WHERE u.tenant_id = (p_intent).tenant_id
              AND u.posting_intent_id = (p_intent).id
            GROUP BY u.posted_gift_line_id
         ) AS c
         FULL JOIN (
           SELECT e.posted_gift_line_id,
                  pg_catalog.sum(CASE e.entry_kind
                    WHEN 'refund_reversal' THEN -e.amount_delta_cents
                    ELSE e.amount_delta_cents END) AS amount
             FROM public.posted_gift_entries AS e
            WHERE e.tenant_id = (p_intent).tenant_id
              AND e.posted_gift_id = (p_intent).posted_gift_id
              AND e.entry_kind = CASE (p_intent).source_event
                    WHEN 'refund' THEN 'refund_reversal'
                    WHEN 'refund_returned' THEN 'refund_reinstatement' END
              AND private.accounting_refund_fact_id(e.posted_gift_id, e.source_key, e.entry_kind)
                    = (p_intent).source_fact_id
              AND COALESCE(e.entry_number, 0) <= (p_intent).source_revision
            GROUP BY e.posted_gift_line_id
         ) AS g ON g.posted_gift_line_id = c.posted_gift_line_id
        WHERE c.amount IS DISTINCT FROM g.amount)
     AND CASE WHEN (p_intent).intent_content IS JSON OBJECT
           THEN (p_intent).intent_content::JSONB -> 'follows' @> pg_catalog.jsonb_build_object(
                  'gift_intent_sha256', (
                    SELECT o.intent_sha256 FROM private.accounting_posting_intents AS o
                     WHERE o.tenant_id = (p_intent).tenant_id
                       AND o.id = (p_intent).gift_intent_id
                       AND o.intent_content IS JSON OBJECT),
                  'returns_intent_sha256', (
                    SELECT o.intent_sha256 FROM private.accounting_posting_intents AS o
                     WHERE o.tenant_id = (p_intent).tenant_id
                       AND o.id = (p_intent).returns_intent_id))
         END
     AND CASE WHEN (p_intent).source_event = 'refund_returned'
           THEN private.accounting_effect_parts((p_intent).tenant_id, (p_intent).id)
                  = private.accounting_effect_parts(
                      (p_intent).tenant_id, (p_intent).returns_intent_id)
           ELSE TRUE END;
$$;

ALTER FUNCTION private.native_refund_intent_holds(private.accounting_posting_intents)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_refund_intent_holds(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_refund_intent_holds(private.accounting_posting_intents) IS
  'Whether a refund or a returned refund of the books takes from each line of its gift what Giving wrote for it, follows the gift and the refund it names, and gives back what that refund took. What Giving added to the same refund after its release is not asked (AL-3702).';

CREATE FUNCTION private.native_opening_entry_holds(p_entry private.accounting_entries)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
     WHERE p.tenant_id = (p_entry).tenant_id
       AND p.legal_entity_id = (p_entry).legal_entity_id
       AND p.preparation = (p_entry).native_preparation
       AND p.attested
       AND p.opening_date = (p_entry).entry_date
       AND d.outcome = 'approved'
       AND d.content_sha256 = p.content_sha256
       AND d.decided_by = (p_entry).posted_by
       AND (p_entry).entry_kind = 'ordinary'
       AND (p_entry).corrects_entry_id IS NULL
       AND CASE WHEN p.content IS JSON OBJECT
                 AND p.content_sha256 = pg_catalog.encode(pg_catalog.sha256(
                       pg_catalog.convert_to(p.content, 'UTF8')), 'hex')
             THEN p.content::JSONB ->> 'path' IS DISTINCT FROM 'from_nothing'
              AND NOT EXISTS (
                SELECT 1
                  FROM private.native_opening_lines(p.content::JSONB -> 'answers') AS o
                  FULL JOIN (
                    SELECT l.ordinal, l.account_role, l.fund_id, l.debit_amount, l.credit_amount,
                           a.number, a.revision
                      FROM private.accounting_entry_lines AS l
                      LEFT JOIN private.accounting_accounts AS a
                        ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
                     WHERE l.tenant_id = (p_entry).tenant_id AND l.entry_id = (p_entry).id
                  ) AS s ON s.ordinal = o.ordinal
                 WHERE (o.account_role, o.fund_id, o.debit_amount, o.credit_amount)
                         IS DISTINCT FROM (s.account_role, s.fund_id, s.debit_amount, s.credit_amount)
                    OR (s.revision = 1 AND s.number <> o.account))
           END);
$$;

ALTER FUNCTION private.native_opening_entry_holds(private.accounting_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_opening_entry_holds(private.accounting_entries)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_opening_entry_holds(private.accounting_entries) IS
  'Whether an opening entry is the one its approved package describes, as private.accounting_opening_complete() asks it at commit. The number of an account counts only while nobody changed that account: Finance may give it another number afterwards (AL-3702).';

CREATE FUNCTION private.native_release_entry_holds(p_entry private.accounting_entries)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (p_entry).correction IS NOT NULL THEN
      (p_entry).correction = 'reversal' AND NOT EXISTS (
        SELECT 1 FROM private.accounting_entries AS o
         WHERE o.tenant_id = (p_entry).tenant_id
           AND o.id = (p_entry).corrects_entry_id
           AND o.origin <> 'restriction_release')
    ELSE (
      SELECT pg_catalog.count(DISTINCT l.fund_id) = 1
             AND pg_catalog.count(DISTINCT l.restriction_key) = 1
             AND pg_catalog.bool_and((
               l.account_role = 'release_from_restriction'
               AND (l.restriction_key IS NOT NULL) = (l.debit_amount IS NOT NULL)
               AND CASE
                 WHEN l.debit_amount IS NULL
                   THEN pg_catalog.num_nonnulls(l.evidence_entry_id, l.evidence_on) = 0
                 WHEN l.evidence_entry_id IS NULL THEN l.evidence_on < (p_entry).entry_date
                 ELSE o.id IS NOT NULL
                      AND x.debit_amount IS NOT NULL
                      AND (x.account_role = 'property_and_equipment'
                           OR r.account_class = 'expense')
                      AND (x.account_role = 'property_and_equipment') = (l.evidence_on IS NOT NULL)
                      AND GREATEST(o.entry_date, l.evidence_on) <= (p_entry).entry_date
               END) IS TRUE)
        FROM private.accounting_entry_lines AS l
        LEFT JOIN private.accounting_entry_lines AS x
          ON x.tenant_id = l.tenant_id
         AND x.entry_id = l.evidence_entry_id
         AND x.ordinal = l.evidence_ordinal
        LEFT JOIN private.accounting_entries AS o
          ON o.tenant_id = x.tenant_id
         AND o.id = x.entry_id
         -- No index fits a comparison like these two, so PostgreSQL finds the entry by its key.
         -- Without statistics it would read all the books for each release.
         AND o.legal_entity_id IS NOT DISTINCT FROM (p_entry).legal_entity_id
         AND o.native_preparation IS NOT DISTINCT FROM (p_entry).native_preparation
        LEFT JOIN private.accounting_account_roles() AS r ON r.account_role = x.account_role
       WHERE l.tenant_id = (p_entry).tenant_id AND l.entry_id = (p_entry).id)
  END;
$$;

ALTER FUNCTION private.native_release_entry_holds(private.accounting_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_release_entry_holds(private.accounting_entries)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_release_entry_holds(private.accounting_entries) IS
  'Whether an entry that releases a donor restriction moves one restriction of one Fund for a cost, an asset or a day that these books hold, or takes such a release back. What may rightly change later is not asked: how much of the cost is left, and whether the restriction is still known (AL-3702).';

CREATE FUNCTION private.native_entry_faults(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_after_entry_id UUID,
  p_last_entry_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
BEGIN
  IF p_tenant_id::TEXT IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_books_outside_tenant'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH asked AS MATERIALIZED (
      SELECT e.id, e.posting_intent_id, e AS entry
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND (p_after_entry_id IS NULL OR e.id > p_after_entry_id)
         -- A bound of its own, so that a later part doesn't read the earlier entries again.
         AND e.id >= COALESCE(p_after_entry_id, '00000000-0000-0000-0000-000000000000')
         AND e.id <= p_last_entry_id
       ORDER BY e.id
    ),
    read AS MATERIALIZED (
      SELECT a.id, a.entry, line.lines, line.at_home, line.as_effect,
             line.debits = (a.entry).amount AND line.credits = (a.entry).amount
               AND NOT EXISTS (
                 SELECT 1 FROM pg_catalog.jsonb_to_recordset(line.lines) AS f(
                   fund_id UUID, debit_amount BIGINT, credit_amount BIGINT)
                  GROUP BY f.fund_id
                 HAVING pg_catalog.sum(COALESCE(f.debit_amount, -f.credit_amount)) <> 0
               ) AS balances,
             g.release_id, i.accounting_date, i.currency, i.amount, i.policy_version,
             i.policy_sha256, effect.as_booked,
             (i.source_family = 'posted_contributions'
              AND i.legal_entity_id = p_legal_entity_id
              AND i.intent_sha256 = pg_catalog.encode(pg_catalog.sha256(
                    pg_catalog.convert_to(i.intent_content, 'UTF8')), 'hex')
              AND i.effect_sha256 = pg_catalog.encode(pg_catalog.sha256(
                    pg_catalog.convert_to(i.effect_content, 'UTF8')), 'hex')
              AND i.coverage_sha256 = pg_catalog.encode(pg_catalog.sha256(
                    pg_catalog.convert_to(i.coverage_content, 'UTF8')), 'hex')
              AND CASE WHEN i.intent_content IS JSON OBJECT
                        AND i.effect_content IS JSON OBJECT
                        AND i.coverage_content IS JSON OBJECT
                    THEN i.intent_content::JSONB @> pg_catalog.jsonb_build_object(
                           'tenant_id', i.tenant_id,
                           'legal_entity_id', i.legal_entity_id,
                           'currency', i.currency,
                           'amount', i.amount,
                           'source', pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                             'event', i.source_event, 'refund_id', i.source_fact_id,
                             'posted_gift_id', i.posted_gift_id, 'revision', i.source_revision)),
                           'dates', pg_catalog.jsonb_build_object(
                             'accounting_date', i.accounting_date),
                           'policy', pg_catalog.jsonb_build_object(
                             'version', i.policy_version, 'sha256', i.policy_sha256))
                     AND i.effect_content::JSONB ->> 'intent_sha256' = i.intent_sha256
                     AND i.coverage_content::JSONB ->> 'effect_sha256' = i.effect_sha256
                     AND effect.as_written = pg_catalog.jsonb_strip_nulls(
                           i.effect_content::JSONB -> 'lines')
                     AND (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(w.unit)
                                ORDER BY w.unit ->> 'posted_gift_line_id',
                                         w.unit ->> 'covered_by_ordinal')
                         FROM pg_catalog.jsonb_array_elements(
                                i.coverage_content::JSONB -> 'units') AS w(unit)
                     ) = (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(pg_catalog.to_jsonb(u)
                                  - ARRAY['tenant_id', 'posting_intent_id', 'posted_gift_id',
                                          'legal_entity_id', 'currency'])
                                ORDER BY u.posted_gift_line_id::TEXT, u.covered_by_ordinal::TEXT)
                         FROM private.accounting_coverage_units AS u
                        WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
                     )
                  END
              AND CASE WHEN i.source_event = 'gift_posted' THEN
                    i.amount = (
                      SELECT p.amount FROM public.posted_gifts AS p
                       WHERE p.tenant_id = i.tenant_id AND p.id = i.posted_gift_id
                    )
                    AND NOT EXISTS (
                      SELECT 1
                        FROM (
                          SELECT o.posted_gift_line_id, pg_catalog.sum(o.amount) AS amount
                            FROM private.accounting_coverage_units AS o
                           WHERE o.tenant_id = i.tenant_id AND o.posting_intent_id = i.id
                           GROUP BY o.posted_gift_line_id
                        ) AS u
                        LEFT JOIN public.posted_gift_lines AS d
                          ON d.tenant_id = i.tenant_id
                         AND d.id = u.posted_gift_line_id
                         AND d.posted_gift_id = i.posted_gift_id
                       WHERE d.amount IS DISTINCT FROM u.amount
                    )
                    ELSE private.native_refund_intent_holds(i) END
              AND g.posted_gift_id = i.posted_gift_id) IS TRUE AS holds
        FROM asked AS a
       CROSS JOIN LATERAL (
         SELECT pg_catalog.jsonb_agg(
                  pg_catalog.to_jsonb(l) - 'entry_id' ORDER BY l.ordinal) AS lines,
                pg_catalog.sum(l.debit_amount) AS debits,
                pg_catalog.sum(l.credit_amount) AS credits,
                pg_catalog.bool_and(
                  c.account_id IS NOT NULL AND f.id IS NOT NULL) AS at_home,
                CASE WHEN a.posting_intent_id IS NOT NULL THEN
                  pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_strip_nulls(pg_catalog.to_jsonb(l)
                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'expense_function',
                              'activity_region', 'restriction_key'])
                    ORDER BY l.ordinal) END AS as_effect
           FROM private.accounting_entry_lines AS l
           LEFT JOIN private.accounting_accounts AS c
             ON c.tenant_id = l.tenant_id
            AND c.account_id = l.account_id
            AND c.legal_entity_id = p_legal_entity_id
            AND c.native_preparation = p_native_preparation
            AND c.account_role = l.account_role
           LEFT JOIN public.funds AS f
             ON f.tenant_id = l.tenant_id
            AND f.id = l.fund_id
            AND f.legal_entity_id = p_legal_entity_id
          WHERE l.tenant_id = p_tenant_id AND l.entry_id = a.id
       ) AS line
        LEFT JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = p_tenant_id AND i.id = a.posting_intent_id
        LEFT JOIN LATERAL (
         SELECT pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_strip_nulls(
                    pg_catalog.to_jsonb(l)
                      - ARRAY['tenant_id', 'posting_intent_id', 'currency', 'debit_amount',
                              'credit_amount']
                      || pg_catalog.jsonb_build_object(
                        'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
                        'amount', COALESCE(l.debit_amount, l.credit_amount)))
                  ORDER BY l.ordinal) AS as_written,
                pg_catalog.jsonb_agg(
                  pg_catalog.jsonb_strip_nulls(
                    pg_catalog.to_jsonb(l)
                      - ARRAY['tenant_id', 'posting_intent_id', 'currency', 'line_key',
                              'activity', 'purpose', 'support_condition']
                      || pg_catalog.jsonb_build_object(
                        'donor_restriction', COALESCE(l.donor_restriction, 'not_applicable')))
                  ORDER BY l.ordinal) AS as_booked
           FROM private.accounting_effect_lines AS l
          WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
       ) AS effect ON TRUE
        LEFT JOIN private.accounting_release_gifts AS g
          ON g.tenant_id = i.tenant_id AND g.posting_intent_id = i.id
    ),
    release AS MATERIALIZED (
      SELECT COALESCE(pg_catalog.jsonb_object_agg(r.id, pg_catalog.jsonb_build_object(
               'reason', r.reason,
               'released_by', r.released_by,
               'released_by_assignment_id', r.released_by_assignment_id,
               'accounts', CASE WHEN r.review_content IS JSON OBJECT
                   AND r.review_sha256 = pg_catalog.encode(pg_catalog.sha256(
                         pg_catalog.convert_to(r.review_content, 'UTF8')), 'hex') THEN (
               SELECT pg_catalog.jsonb_object_agg(c.account ->> 'role', c.account ->> 'account_id')
                 FROM pg_catalog.jsonb_array_elements(
                        r.review_content::JSONB -> 'accounts') AS c(account)
             ) END)), '{}'::JSONB) AS facts
        FROM private.accounting_releases AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.legal_entity_id = p_legal_entity_id
         AND r.native_preparation = p_native_preparation
         AND r.destination = 'core_ledger'
         AND r.id = ANY (ARRAY(
           SELECT DISTINCT o.release_id FROM read AS o WHERE o.release_id IS NOT NULL))
    ),
    judged AS MATERIALIZED (
      SELECT a.id, (a.entry).entry_date AS entry_date, (a.entry).amount AS amount,
             ((a.entry).content_sha256 = pg_catalog.encode(pg_catalog.sha256(
                pg_catalog.convert_to((a.entry).content, 'UTF8')), 'hex')
              AND (a.entry).content = private.native_entry_content(a.entry, a.lines)) AS text_changed,
             a.balances AS unbalanced,
             (a.at_home AND (
                SELECT p.opening_date <= (a.entry).entry_date
                  FROM private.accounting_native_preparations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.legal_entity_id = p_legal_entity_id
                   AND p.preparation = p_native_preparation)) AS wrong_books,
             ((a.entry).correction IS DISTINCT FROM 'reversal' OR a.lines = (
              SELECT pg_catalog.jsonb_agg(
                       pg_catalog.to_jsonb(o) - 'entry_id'
                         || pg_catalog.jsonb_build_object(
                           'debit_amount', o.credit_amount, 'credit_amount', o.debit_amount)
                       ORDER BY o.ordinal)
                FROM private.accounting_entry_lines AS o
               WHERE o.tenant_id = p_tenant_id AND o.entry_id = (a.entry).corrects_entry_id)) AS reversal_differs,
             -- Keep the lookup by entry ID even if a restored copy lost its unique key.
             ((a.entry).corrects_entry_id IS NULL OR (
              SELECT pg_catalog.bool_or(o.legal_entity_id = p_legal_entity_id
                                        AND o.native_preparation = p_native_preparation)
                FROM private.accounting_entries AS o
               WHERE o.tenant_id = p_tenant_id
                 AND o.id = (a.entry).corrects_entry_id)) AS corrected_entry_missing,
             CASE
               WHEN (a.entry).origin = 'by_hand' THEN NOT EXISTS (
                 SELECT 1 FROM private.accounting_entries AS o
                  WHERE o.tenant_id = p_tenant_id
                    AND o.id = (a.entry).corrects_entry_id
                    AND o.origin IN ('source_fact', 'restriction_release'))
               WHEN (a.entry).origin = 'restriction_release'
                 THEN private.native_release_entry_holds(a.entry)
               WHEN CASE (a.entry).origin
                 WHEN 'opening' THEN private.native_opening_entry_holds(a.entry)
                 WHEN 'source_fact' THEN
                   a.holds
                   AND ((a.entry).entry_kind, (a.entry).entry_date, (a.entry).currency,
                        (a.entry).amount, (a.entry).policy_version, (a.entry).policy_sha256)
                     = ('release', a.accounting_date, a.currency, a.amount, a.policy_version,
                        a.policy_sha256)
                   AND ((a.entry).reason, (a.entry).posted_by::TEXT,
                        (a.entry).posted_by_assignment_id::TEXT)
                     = (r.fact ->> 'reason', r.fact ->> 'released_by',
                        r.fact ->> 'released_by_assignment_id')
                   AND a.as_effect = a.as_booked
                   AND NOT EXISTS (
                     SELECT 1 FROM pg_catalog.jsonb_array_elements(a.lines) AS l(line)
                      WHERE l.line ->> 'account_id'
                        IS DISTINCT FROM r.fact -> 'accounts' ->> (l.line ->> 'account_role'))
               END THEN CASE WHEN pg_catalog.jsonb_path_exists(a.lines,
                   '$[*] ? (@.restriction_key != null || @.donor_restriction == "with_donor_restrictions")')
                 THEN NOT EXISTS (
                   SELECT 1
                     FROM pg_catalog.jsonb_to_recordset(a.lines) AS l(
                            ordinal INTEGER, donor_restriction TEXT, restriction_key TEXT)
                     LEFT JOIN private.native_line_restrictions(
                       p_tenant_id, p_legal_entity_id, p_native_preparation, (a.entry).origin,
                       (a.entry).posting_intent_id) AS s ON s.ordinal = l.ordinal
                    WHERE l.restriction_key IS DISTINCT FROM CASE
                            WHEN l.donor_restriction = 'with_donor_restrictions'
                            THEN s.restriction_key END
                       OR (l.donor_restriction = 'with_donor_restrictions'
                           AND l.restriction_key IS NULL))
                 ELSE TRUE END
             END AS source_differs,
             ((
              SELECT CASE WHEN (a.entry).origin IN ('source_fact', 'opening')
                       THEN pg_catalog.bool_or(
                              g.details ->> 'content_sha256' = (a.entry).content_sha256)
                            IS NOT FALSE
                       ELSE pg_catalog.bool_or(
                              g.details ->> 'content_sha256' = (a.entry).content_sha256)
                     END
                FROM public.audit_logs AS g
               WHERE g.tenant_id = p_tenant_id
                 AND g.resource_id = a.id::TEXT
                 AND g.action = 'accounting_entry_posted')) AS audit_log_differs
        FROM read AS a
       CROSS JOIN LATERAL (
         SELECT (SELECT o.facts FROM release AS o) -> a.release_id::TEXT AS fact
       ) AS r
    ),
    found AS (
      SELECT j.id, j.entry_date, j.amount, v.fault
        FROM judged AS j
       CROSS JOIN LATERAL (
         VALUES
           ('text_changed', j.text_changed),
           ('unbalanced', j.unbalanced),
           ('wrong_books', j.wrong_books),
           ('reversal_differs', j.reversal_differs),
           ('corrected_entry_missing', j.corrected_entry_missing),
           ('source_differs', j.source_differs),
           ('audit_log_differs', j.audit_log_differs)
       ) AS v(fault, holds)
       WHERE v.holds IS NOT TRUE
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fault', f.fault, 'entry_id', f.id, 'entry_date', f.entry_date, 'amount', f.amount)
             ORDER BY f.id, f.fault COLLATE "C"), '[]'::JSONB)
      FROM found AS f
  );
END;
$$;

ALTER FUNCTION private.native_entry_faults(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_faults(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_faults(UUID, UUID, BIGINT, UUID, UUID)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_faults(UUID, UUID, BIGINT, UUID, UUID) IS
  'What is wrong with the entries of Native books after one entry and up to another, in the order of their identifiers: the entry with its date and amount, and a code. It never returns the text of an entry, its digest, or which value of a line differs. Whether an entry still suits the policy, the mapping or the donor''s terms of today is not asked: those may have changed since (AL-3702).';

CREATE FUNCTION private.native_book_guards()
RETURNS TABLE (table_name TEXT, guard_kind TEXT, guard_name TEXT, function_name TEXT)
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES
    ('accounting_book_check_parts', 'trigger', 'accounting_book_check_parts_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_book_check_parts', 'trigger', 'accounting_book_check_parts_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_book_checks', 'trigger', 'accounting_book_checks_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_book_checks', 'trigger', 'accounting_book_checks_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_book_check_parts', 'foreign_key', 'accounting_book_check_parts_books_fk', NULL),
    ('accounting_book_check_parts', 'foreign_key', 'accounting_book_check_parts_tenant_id_fkey', NULL),
    ('accounting_book_checks', 'foreign_key', 'accounting_book_checks_books_fk', NULL),
    ('accounting_book_checks', 'foreign_key', 'accounting_book_checks_root_fk', NULL),
    ('accounting_book_checks', 'foreign_key', 'accounting_book_checks_tenant_id_fkey', NULL),
    ('accounting_coverage_units', 'trigger', 'accounting_coverage_units_closed', 'accounting_posting_intent_closed'),
    ('accounting_coverage_units', 'trigger', 'accounting_coverage_units_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_coverage_units', 'trigger', 'accounting_coverage_units_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_coverage_units', 'foreign_key', 'accounting_coverage_units_effect_line_fk', NULL),
    ('accounting_coverage_units', 'foreign_key', 'accounting_coverage_units_gift_line_fk', NULL),
    ('accounting_coverage_units', 'foreign_key', 'accounting_coverage_units_intent_fk', NULL),
    ('accounting_coverage_units', 'foreign_key', 'accounting_coverage_units_tenant_id_fkey', NULL),
    ('accounting_effect_lines', 'trigger', 'accounting_effect_lines_closed', 'accounting_posting_intent_closed'),
    ('accounting_effect_lines', 'trigger', 'accounting_effect_lines_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_effect_lines', 'trigger', 'accounting_effect_lines_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_effect_lines', 'foreign_key', 'accounting_effect_lines_intent_fk', NULL),
    ('accounting_effect_lines', 'foreign_key', 'accounting_effect_lines_tenant_id_fkey', NULL),
    ('accounting_entries', 'trigger', 'accounting_entries_wait_for_check', 'accounting_books_wait_for_check'),
    ('accounting_entries', 'trigger', 'accounting_entries_complete', 'accounting_entry_complete'),
    ('accounting_entries', 'trigger', 'accounting_entries_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_entries', 'trigger', 'accounting_entries_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_entries', 'trigger', 'accounting_entries_opening', 'accounting_opening_complete'),
    ('accounting_entries', 'trigger', 'accounting_entries_released', 'accounting_entry_released'),
    ('accounting_entries', 'trigger', 'accounting_entries_restrictions', 'accounting_entry_restrictions_complete'),
    ('accounting_entries', 'foreign_key', 'accounting_entries_books_fk', NULL),
    ('accounting_entries', 'foreign_key', 'accounting_entries_corrects_fk', NULL),
    ('accounting_entries', 'foreign_key', 'accounting_entries_intent_fk', NULL),
    ('accounting_entries', 'foreign_key', 'accounting_entries_tenant_id_fkey', NULL),
    ('accounting_entry_lines', 'trigger', 'accounting_entry_lines_closed', 'accounting_entry_closed'),
    ('accounting_entry_lines', 'trigger', 'accounting_entry_lines_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_entry_lines', 'trigger', 'accounting_entry_lines_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_entry_lines', 'trigger', 'accounting_entry_lines_reconciled', 'keep_reconciled_balance'),
    ('accounting_entry_lines', 'foreign_key', 'accounting_entry_lines_account_fk', NULL),
    ('accounting_entry_lines', 'foreign_key', 'accounting_entry_lines_entry_fk', NULL),
    ('accounting_entry_lines', 'foreign_key', 'accounting_entry_lines_evidence_fk', NULL),
    ('accounting_entry_lines', 'foreign_key', 'accounting_entry_lines_fund_fk', NULL),
    ('accounting_entry_lines', 'foreign_key', 'accounting_entry_lines_tenant_id_fkey', NULL),
    ('accounting_evidence_artifacts', 'trigger', 'accounting_evidence_artifacts_closed', 'accounting_release_closed'),
    ('accounting_evidence_artifacts', 'trigger', 'accounting_evidence_artifacts_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_evidence_artifacts', 'trigger', 'accounting_evidence_artifacts_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_evidence_artifacts', 'foreign_key', 'accounting_evidence_artifacts_release_fk', NULL),
    ('accounting_evidence_artifacts', 'foreign_key', 'accounting_evidence_artifacts_tenant_id_fkey', NULL),
    ('accounting_native_decisions', 'trigger', 'accounting_native_decisions_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_native_decisions', 'trigger', 'accounting_native_decisions_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_native_decisions', 'trigger', 'accounting_native_decisions_opening', 'accounting_opening_complete'),
    ('accounting_native_decisions', 'foreign_key', 'accounting_native_decisions_preparation_fk', NULL),
    ('accounting_native_decisions', 'foreign_key', 'accounting_native_decisions_tenant_id_fkey', NULL),
    ('accounting_native_preparations', 'trigger', 'accounting_native_preparations_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_native_preparations', 'trigger', 'accounting_native_preparations_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_native_preparations', 'foreign_key', 'accounting_native_preparations_root_fk', NULL),
    ('accounting_native_preparations', 'foreign_key', 'accounting_native_preparations_tenant_id_fkey', NULL),
    ('accounting_opening_files', 'trigger', 'accounting_opening_files_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_opening_files', 'trigger', 'accounting_opening_files_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_opening_files', 'foreign_key', 'accounting_opening_files_file_fk', NULL),
    ('accounting_opening_files', 'foreign_key', 'accounting_opening_files_root_fk', NULL),
    ('accounting_opening_files', 'foreign_key', 'accounting_opening_files_tenant_id_fkey', NULL),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_wait_for_check', 'accounting_books_wait_for_check'),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_guard', 'guard_accounting_period_change'),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_period_changes', 'trigger', 'accounting_period_changes_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_period_changes', 'foreign_key', 'accounting_period_changes_books_fk', NULL),
    ('accounting_period_changes', 'foreign_key', 'accounting_period_changes_tenant_id_fkey', NULL),
    ('accounting_posting_intents', 'trigger', 'accounting_posting_intents_complete', 'accounting_posting_intent_complete'),
    ('accounting_posting_intents', 'trigger', 'accounting_posting_intents_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_posting_intents', 'trigger', 'accounting_posting_intents_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_posting_intents', 'trigger', 'accounting_posting_intents_released', 'accounting_intent_released'),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_gift_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_gift_intent_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_policy_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_returns_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_root_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_tenant_id_fkey', NULL),
    ('accounting_release_gifts', 'trigger', 'accounting_release_gifts_closed', 'accounting_release_closed'),
    ('accounting_release_gifts', 'trigger', 'accounting_release_gifts_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_release_gifts', 'trigger', 'accounting_release_gifts_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_intent_fk', NULL),
    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_release_fk', NULL),
    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_tenant_id_fkey', NULL),
    ('accounting_release_reviews', 'trigger', 'accounting_release_reviews_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_release_reviews', 'trigger', 'accounting_release_reviews_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_release_reviews', 'foreign_key', 'accounting_release_reviews_books_fk', NULL),
    ('accounting_release_reviews', 'foreign_key', 'accounting_release_reviews_evidence_fk', NULL),
    ('accounting_release_reviews', 'foreign_key', 'accounting_release_reviews_fund_fk', NULL),
    ('accounting_release_reviews', 'foreign_key', 'accounting_release_reviews_tenant_id_fkey', NULL),
    ('accounting_releases', 'trigger', 'accounting_releases_complete', 'accounting_release_complete'),
    ('accounting_releases', 'trigger', 'accounting_releases_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_releases', 'trigger', 'accounting_releases_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_releases', 'foreign_key', 'accounting_releases_books_fk', NULL),
    ('accounting_releases', 'foreign_key', 'accounting_releases_mapping_fk', NULL),
    ('accounting_releases', 'foreign_key', 'accounting_releases_policy_fk', NULL),
    ('accounting_releases', 'foreign_key', 'accounting_releases_tenant_id_fkey', NULL),
    ('accounting_book_check_parts', 'unique_key', 'accounting_book_check_parts_after_key', NULL),
    ('accounting_book_check_parts', 'unique_key', 'accounting_book_check_parts_pkey', NULL),
    ('accounting_book_checks', 'unique_key', 'accounting_book_checks_command_key', NULL),
    ('accounting_book_checks', 'unique_key', 'accounting_book_checks_pkey', NULL),
    ('accounting_book_checks', 'unique_key', 'accounting_book_checks_sequence_key', NULL),
    ('accounting_coverage_units', 'unique_key', 'accounting_coverage_units_covered_key', NULL),
    ('accounting_coverage_units', 'unique_key', 'accounting_coverage_units_line_key', NULL),
    ('accounting_effect_lines', 'unique_key', 'accounting_effect_lines_key_key', NULL),
    ('accounting_effect_lines', 'unique_key', 'accounting_effect_lines_pkey', NULL),
    ('accounting_entries', 'unique_key', 'accounting_entries_books_key', NULL),
    ('accounting_entries', 'unique_key', 'accounting_entries_command_key', NULL),
    ('accounting_entries', 'unique_key', 'accounting_entries_corrects_key', NULL),
    ('accounting_entries', 'unique_key', 'accounting_entries_intent_key', NULL),
    ('accounting_entries', 'unique_key', 'accounting_entries_pkey', NULL),
    ('accounting_entry_lines', 'unique_key', 'accounting_entry_lines_pkey', NULL),
    ('accounting_evidence_artifacts', 'unique_key', 'accounting_evidence_artifacts_pkey', NULL),
    ('accounting_native_decisions', 'unique_key', 'accounting_native_decisions_command_key', NULL),
    ('accounting_native_decisions', 'unique_key', 'accounting_native_decisions_outcome_key', NULL),
    ('accounting_native_decisions', 'unique_key', 'accounting_native_decisions_pkey', NULL),
    ('accounting_native_preparations', 'unique_key', 'accounting_native_preparations_command_key', NULL),
    ('accounting_native_preparations', 'unique_key', 'accounting_native_preparations_content_key', NULL),
    ('accounting_native_preparations', 'unique_key', 'accounting_native_preparations_pkey', NULL),
    ('accounting_opening_files', 'unique_key', 'accounting_opening_files_pkey', NULL),
    ('accounting_period_changes', 'unique_key', 'accounting_period_changes_command_key', NULL),
    ('accounting_period_changes', 'unique_key', 'accounting_period_changes_pkey', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_command_key', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_currency_key', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_gift_key', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_pkey', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_returns_key', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_source_key', NULL),
    ('accounting_release_gifts', 'unique_key', 'accounting_release_gifts_intent_key', NULL),
    ('accounting_release_gifts', 'unique_key', 'accounting_release_gifts_pkey', NULL),
    ('accounting_release_reviews', 'unique_key', 'accounting_release_reviews_command_key', NULL),
    ('accounting_release_reviews', 'unique_key', 'accounting_release_reviews_pkey', NULL),
    ('accounting_releases', 'unique_key', 'accounting_releases_command_key', NULL),
    ('accounting_releases', 'unique_key', 'accounting_releases_pkey', NULL),
    ('accounting_releases', 'unique_key', 'accounting_releases_scope_key', NULL),
    ('accounting_releases', 'unique_key', 'accounting_releases_sequence_key', NULL),
    ('accounting_entries', 'unique_index', 'accounting_entries_one_opening_idx', NULL);
$$;

ALTER FUNCTION private.native_book_guards() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_book_guards()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_book_guards() IS
  'The triggers, foreign keys, primary keys, unique keys and unique indexes that protect Native books and what they come from, by name. The check after a restore finds each of them present, always on and proved. A migration that adds one to these tables adds it here (AL-3702).';

CREATE FUNCTION private.native_closed_month_refuses(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_period_start DATE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_entry private.accounting_entries;
  v_lines JSONB;
  v_problem TEXT;
BEGIN
  IF p_tenant_id::TEXT IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_books_outside_tenant'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'tenant_id', p_tenant_id,
             'ordinal', s.ordinal,
             'account_id', a.account_id,
             'account_role', a.account_role,
             'debit_amount', s.debit_amount,
             'credit_amount', s.credit_amount,
             'fund_id', f.id,
             'donor_restriction', 'not_applicable',
             'expense_function', CASE WHEN r.account_class = 'expense' THEN 'management' END,
             'activity_region', CASE WHEN r.account_class = 'expense' THEN 'united_states' END)
           ORDER BY s.ordinal)
    INTO v_lines
    FROM (VALUES (1, 1::BIGINT, NULL::BIGINT), (2, NULL, 1)) AS s(
      ordinal, debit_amount, credit_amount)
   CROSS JOIN LATERAL (
      SELECT c.account_id, c.account_role
        FROM private.accounting_accounts AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation
       ORDER BY CASE WHEN s.ordinal = 1 THEN c.account_id END, c.account_id DESC
       LIMIT 1
    ) AS a
    JOIN private.accounting_account_roles() AS r ON r.account_role = a.account_role
   CROSS JOIN (
      SELECT g.id
        FROM public.funds AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
       ORDER BY g.id
       LIMIT 1
    ) AS f;

  IF v_lines IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO private.accounting_book_checks (
      tenant_id, legal_entity_id, native_preparation, sequence, kind, database_identity, reason,
      content, content_sha256, recorded_at, recorded_by, recorded_by_assignment_id, command_id
    )
    SELECT p_tenant_id, p_legal_entity_id, p_native_preparation,
           COALESCE(pg_catalog.max(c.sequence), 0) + 1, 'passed', private.database_identity(),
           'Trial', 'Trial',
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('Trial', 'UTF8')), 'hex'),
           pg_catalog.clock_timestamp(), pg_catalog.gen_random_uuid(),
           pg_catalog.gen_random_uuid(), pg_catalog.gen_random_uuid()
      FROM private.accounting_book_checks AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation = p_native_preparation;

    v_entry := pg_catalog.jsonb_populate_record(v_entry, pg_catalog.jsonb_build_object(
      'tenant_id', p_tenant_id,
      'id', pg_catalog.gen_random_uuid(),
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', p_native_preparation,
      'origin', 'by_hand',
      'entry_kind', 'ordinary',
      'entry_date', p_period_start,
      'currency', 'usd',
      'amount', 1,
      'reason', 'Trial',
      'policy_version', 0,
      'policy_sha256', '',
      'request_sha256', '',
      'command_id', pg_catalog.gen_random_uuid(),
      'posted_at', pg_catalog.clock_timestamp(),
      'posted_by', pg_catalog.gen_random_uuid(),
      'posted_by_assignment_id', pg_catalog.gen_random_uuid(),
      'content_seal', pg_catalog.gen_random_uuid()));
    v_entry.content := private.native_entry_content(v_entry, v_lines);
    v_entry.content_sha256 := pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

    INSERT INTO private.accounting_entries SELECT v_entry.*;
    INSERT INTO private.accounting_entry_lines
    SELECT l.*
      FROM pg_catalog.jsonb_array_elements(v_lines) AS s(line)
     CROSS JOIN LATERAL pg_catalog.jsonb_populate_record(
       NULL::private.accounting_entry_lines,
       s.line || pg_catalog.jsonb_build_object('entry_id', v_entry.id)) AS l;
    SET CONSTRAINTS private.accounting_entries_complete IMMEDIATE;
    RAISE EXCEPTION 'accounting_closed_month_accepts'
      USING ERRCODE = 'P3702';
  EXCEPTION
    WHEN SQLSTATE 'P3702' OR undefined_object THEN
      RETURN FALSE;
    WHEN integrity_constraint_violation THEN
      GET STACKED DIAGNOSTICS v_problem = MESSAGE_TEXT;
      RETURN v_problem = 'accounting_entry_period_hard_closed';
  END;
END;
$$;

ALTER FUNCTION private.native_closed_month_refuses(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_closed_month_refuses(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_closed_month_refuses(UUID, UUID, BIGINT, DATE) IS
  'Whether a hard-closed month still refuses an entry. It tries to store a balanced entry of one cent there, with the books open, and always takes both back. NULL when there is no account or Fund to try it with (AL-3702).';

CREATE FUNCTION private.native_book_faults(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  OUT faults JSONB,
  OUT closed_month TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_found JSONB;
  v_named JSONB;
  v_opening_lost BOOLEAN;
  v_lost JSONB;
  v_month DATE;
  v_refuses BOOLEAN;
BEGIN
  IF p_tenant_id::TEXT IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_books_outside_tenant'
      USING ERRCODE = '42501';
  END IF;

  WITH lost AS MATERIALIZED (
    SELECT g.posting_intent_id AS id
      FROM private.accounting_releases AS r
      JOIN private.accounting_release_gifts AS g
        ON g.tenant_id = r.tenant_id AND g.release_id = r.id
     WHERE r.tenant_id = p_tenant_id
       AND r.legal_entity_id = p_legal_entity_id
       AND r.destination = 'core_ledger'
       AND r.native_preparation IS NOT DISTINCT FROM p_native_preparation
    EXCEPT
    SELECT e.posting_intent_id
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'gift_entry_missing', 'release_id', g.release_id, 'posting_intent_id', i.id,
             'entry_date', i.accounting_date, 'amount', i.amount)
           ORDER BY i.id), '[]'::JSONB),
         COALESCE(pg_catalog.jsonb_object_agg(pg_catalog.md5(
           g.command_id::TEXT || ':entry:' || COALESCE(i.source_fact_id, i.posted_gift_id)::TEXT
         )::UUID, TRUE), '{}'::JSONB)
    INTO faults, v_named
    FROM lost AS l
   CROSS JOIN LATERAL (
     SELECT o.release_id, r.command_id
       FROM private.accounting_release_gifts AS o
       JOIN private.accounting_releases AS r
         ON r.tenant_id = o.tenant_id AND r.id = o.release_id
      WHERE o.tenant_id = p_tenant_id AND o.posting_intent_id = l.id
      LIMIT 1
   ) AS g
   CROSS JOIN LATERAL (
     SELECT o.id, o.accounting_date, o.amount, o.source_fact_id, o.posted_gift_id
       FROM private.accounting_posting_intents AS o
      WHERE o.tenant_id = p_tenant_id AND o.id = l.id
      LIMIT 1
   ) AS i;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'gift_posted_twice', 'posting_intent_id', t.posting_intent_id,
             'entry_id', e.id, 'entry_date', e.entry_date, 'amount', e.amount)
           ORDER BY t.posting_intent_id, e.id), '[]'::JSONB)
    INTO v_found
    FROM (
      SELECT o.posting_intent_id, pg_catalog.array_agg(o.id) AS entries
        FROM private.accounting_entries AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.legal_entity_id = p_legal_entity_id
         AND o.native_preparation = p_native_preparation
         AND o.posting_intent_id IS NOT NULL
       GROUP BY o.posting_intent_id
      HAVING pg_catalog.count(*) > 1
    ) AS t
    JOIN private.accounting_entries AS e
      ON e.tenant_id = p_tenant_id AND e.id = ANY (t.entries);
  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'opening_posted_twice', 'entry_id', o.id, 'entry_date', o.entry_date,
             'amount', o.amount)
           ORDER BY o.id) FILTER (WHERE o.openings > 1), '[]'::JSONB)
    INTO v_found
    FROM (
      SELECT e.id, e.entry_date, e.amount, pg_catalog.count(*) OVER () AS openings
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
         AND e.origin = 'opening'
    ) AS o;
  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'opening_missing', 'entry_date', p.opening_date,
             'amount', CASE WHEN p.content IS JSON OBJECT
                 AND p.content_sha256 = pg_catalog.encode(pg_catalog.sha256(
                       pg_catalog.convert_to(p.content, 'UTF8')), 'hex') THEN (
               SELECT pg_catalog.sum(l.debit_amount)
                 FROM private.native_opening_lines(p.content::JSONB -> 'answers') AS l) END)),
           '[]'::JSONB)
    INTO v_found
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
     AND CASE WHEN p.content IS JSON OBJECT
           THEN p.content::JSONB ->> 'path' IS DISTINCT FROM 'from_nothing' ELSE TRUE END
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_entries AS e
        WHERE e.tenant_id = p_tenant_id
          AND e.legal_entity_id = p_legal_entity_id
          AND e.native_preparation = p_native_preparation
          AND e.origin = 'opening');
  faults := faults || v_found;
  v_opening_lost := v_found <> '[]'::JSONB;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fault', 'lines_without_entry', 'entry_id', o.entry_id)
           ORDER BY o.entry_id), '[]'::JSONB)
    INTO v_found
    FROM (
      SELECT l.entry_id
        FROM private.accounting_entry_lines AS l
        JOIN private.accounting_accounts AS c
          ON c.tenant_id = l.tenant_id AND c.account_id = l.account_id
       WHERE l.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation
      EXCEPT
      SELECT e.id
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
    ) AS o;
  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fault', 'release_incomplete', 'release_id', r.id)
           ORDER BY r.id), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_releases AS r
    LEFT JOIN private.accounting_evidence_artifacts AS a
      ON a.tenant_id = r.tenant_id AND a.release_id = r.id
   WHERE r.tenant_id = p_tenant_id
     AND r.legal_entity_id = p_legal_entity_id
     AND r.destination = 'core_ledger'
     AND r.native_preparation IS NOT DISTINCT FROM p_native_preparation
     AND (a.content_sha256 = pg_catalog.encode(pg_catalog.sha256(
            pg_catalog.convert_to(a.content, 'UTF8')), 'hex')
          AND CASE WHEN r.review_content IS JSON OBJECT
                THEN r.review_content::JSONB #>> '{period,start}' = r.period_start::TEXT END
          AND (r.gift_count, r.amount) = (
            SELECT pg_catalog.count(*), pg_catalog.sum(i.amount)
              FROM private.accounting_release_gifts AS g
              JOIN private.accounting_posting_intents AS i
                ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
             WHERE g.tenant_id = r.tenant_id
               AND g.release_id = r.id
               AND (i.source_event = 'gift_posted') = (r.holds = 'gifts'))) IS NOT TRUE;
  faults := faults || v_found;

  WITH RECURSIVE person AS (
    (SELECT g.user_id
       FROM public.audit_logs AS g
      WHERE g.tenant_id = p_tenant_id AND g.user_id IS NOT NULL
      ORDER BY g.user_id
      LIMIT 1)
    UNION ALL
    SELECT (
      SELECT g.user_id
        FROM public.audit_logs AS g
       WHERE g.tenant_id = p_tenant_id AND g.user_id > p.user_id
       ORDER BY g.user_id
       LIMIT 1)
      FROM person AS p
     WHERE p.user_id IS NOT NULL
  ),
  lost AS MATERIALIZED (
    (SELECT g.resource_id
       FROM person AS p
       JOIN public.audit_logs AS g
         ON g.tenant_id = p_tenant_id
        AND g.user_id = p.user_id
        AND g.action = 'accounting_entry_posted'
      WHERE g.details ->> 'legal_entity_id' = p_legal_entity_id::TEXT
     UNION ALL
     SELECT g.resource_id
       FROM public.audit_logs AS g
      WHERE g.tenant_id = p_tenant_id
        AND g.user_id IS NULL
        AND g.action = 'accounting_entry_posted'
        AND g.details ->> 'legal_entity_id' = p_legal_entity_id::TEXT)
    EXCEPT
    SELECT e.id::TEXT
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND (p_native_preparation IS NULL OR e.native_preparation = p_native_preparation)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', f.fault,
             'entry_id', l.resource_id,
             'entry_date', CASE WHEN g.details ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               AND pg_catalog.pg_input_is_valid(g.details ->> 'entry_date', 'date')
               THEN g.details -> 'entry_date' END,
             'amount', CASE WHEN pg_catalog.jsonb_typeof(g.details -> 'amount') = 'number'
               AND g.details ->> 'amount' ~ '^[0-9]{1,15}$' THEN g.details -> 'amount' END)
           ORDER BY l.resource_id COLLATE "C"), '[]'::JSONB)
    INTO v_found
    FROM lost AS l
   CROSS JOIN LATERAL (
     SELECT o.details
       FROM public.audit_logs AS o
      WHERE o.tenant_id = p_tenant_id
        AND o.resource_id = l.resource_id
        AND o.action = 'accounting_entry_posted'
        AND o.details ->> 'legal_entity_id' = p_legal_entity_id::TEXT
      ORDER BY o.created_at DESC
      LIMIT 1
   ) AS g
   CROSS JOIN LATERAL (
     SELECT CASE
              WHEN EXISTS (
                SELECT 1 FROM private.accounting_entries AS e
                 WHERE e.tenant_id = p_tenant_id
                   AND e.id = CASE WHEN pg_catalog.pg_input_is_valid(l.resource_id, 'uuid')
                     THEN l.resource_id::UUID END) THEN 'entry_in_other_books'
              WHEN g.details ->> 'origin' IN ('by_hand', 'restriction_release') THEN 'entry_missing'
              ELSE 'source_entry_missing' END AS fault
   ) AS f
   WHERE (p_native_preparation IS NULL
          OR g.details ->> 'native_preparation' = p_native_preparation::TEXT)
     AND pg_catalog.jsonb_exists(v_named, g.details ->> 'command_id') IS NOT TRUE
     AND (f.fault = 'source_entry_missing' AND v_opening_lost
          AND g.details ->> 'origin' = 'opening') IS NOT TRUE;
  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'period_change_differs', 'period_start', c.period_start,
             'revision', c.sequence)
           ORDER BY c.sequence), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_period_changes AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.legal_entity_id = p_legal_entity_id
     AND c.native_preparation = p_native_preparation
     AND NOT EXISTS (
       SELECT 1 FROM public.audit_logs AS g
        WHERE g.tenant_id = p_tenant_id
          AND g.resource_id = p_legal_entity_id::TEXT
          AND g.action = CASE
                WHEN c.to_state = 'hard_closed' THEN 'accounting_period_hard_closed'
                WHEN c.to_state = 'soft_closed' AND c.from_state <> 'hard_closed'
                  THEN 'accounting_period_soft_closed'
                ELSE 'accounting_period_reopened' END
          AND g.user_id = c.changed_by
          AND g.details @> pg_catalog.jsonb_build_object(
                'assignment_id', c.changed_by_assignment_id,
                'native_preparation', c.native_preparation,
                'period_start', c.period_start,
                'from_state', c.from_state,
                'to_state', c.to_state,
                'revision', c.sequence,
                'reason', c.reason,
                'changed_at', pg_catalog.to_char(
                  c.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                'command_id', c.command_id));
  faults := faults || v_found;

  WITH named AS (
    SELECT g.id, g.created_at, g.details -> 'command_id' AS command_id,
           CASE WHEN g.details ->> 'period_start' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                 AND pg_catalog.pg_input_is_valid(g.details ->> 'period_start', 'date')
             THEN (g.details ->> 'period_start')::DATE END AS period_start,
           CASE WHEN g.details ->> 'to_state' IN ('open', 'soft_closed', 'hard_closed')
             THEN g.details ->> 'to_state' END AS to_state,
           CASE WHEN g.details ->> 'revision' ~ '^[0-9]{1,18}$'
             THEN (g.details ->> 'revision')::BIGINT END AS revision,
           c.command_id IS NOT NULL AS present,
           c.legal_entity_id = p_legal_entity_id
             AND (p_native_preparation IS NULL
                  OR c.native_preparation = p_native_preparation) AS at_home
      FROM public.audit_logs AS g
      LEFT JOIN private.accounting_period_changes AS c
        ON c.tenant_id = p_tenant_id
       AND c.command_id::TEXT = g.details ->> 'command_id'
     WHERE g.tenant_id = p_tenant_id
       AND g.resource_id = p_legal_entity_id::TEXT
       AND g.action LIKE 'accounting\_period\_%'
       AND (p_native_preparation IS NULL
            OR g.details ->> 'native_preparation' = p_native_preparation::TEXT)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'close_missing',
             'period_start', n.period_start,
             'to_state', n.to_state,
             'revision', n.revision,
             'command_id', n.command_id)
           ORDER BY n.created_at, n.id) FILTER (WHERE NOT n.present), '[]'::JSONB),
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'period_change_differs',
             'period_start', n.period_start,
             'revision', n.revision)
           ORDER BY n.created_at, n.id) FILTER (WHERE n.present AND NOT n.at_home),
           '[]'::JSONB)
    INTO v_lost, v_found
    FROM named AS n;
  faults := faults || v_found;
  faults := faults || v_lost;

  IF p_native_preparation IS NOT NULL THEN
    WITH change AS (
      SELECT c.sequence, c.period_start, c.from_state,
             pg_catalog.lag(c.sequence, 1, 0::BIGINT) OVER (ORDER BY c.sequence) AS before,
             pg_catalog.lag(c.sequence, 1, 0::BIGINT) OVER period AS period_before,
             pg_catalog.lag(c.to_state, 1, 'open') OVER period AS state_before
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation
      WINDOW period AS (PARTITION BY c.period_start ORDER BY c.sequence)
    ),
    lost AS (
      SELECT (l.fault ->> 'revision')::BIGINT AS sequence, (l.fault ->> 'period_start')::DATE AS period_start
        FROM pg_catalog.jsonb_array_elements(v_lost) AS l(fault)
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fault', 'period_changes_broken', 'period_start', c.period_start,
               'revision', c.sequence)
             ORDER BY c.sequence), '[]'::JSONB)
      INTO v_found
      FROM change AS c
     WHERE c.sequence - c.before - 1 > (
             SELECT pg_catalog.count(DISTINCT l.sequence) FROM lost AS l
              WHERE l.sequence > c.before AND l.sequence < c.sequence)
        OR (c.from_state <> c.state_before AND NOT EXISTS (
              SELECT 1 FROM lost AS l
               WHERE l.period_start = c.period_start
                 AND l.sequence > c.period_before
                 AND l.sequence < c.sequence));
    faults := faults || v_found;

    WITH closed AS MATERIALIZED (
      SELECT c.period_start, c.changed_at, c.to_state,
             pg_catalog.lead(c.changed_at, 1, 'infinity'::TIMESTAMPTZ) OVER (
               PARTITION BY c.period_start ORDER BY c.sequence) AS until
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fault', 'entry_after_hard_close', 'entry_id', e.id, 'entry_date', e.entry_date,
               'amount', e.amount, 'period_start', c.period_start)
             ORDER BY e.id), '[]'::JSONB)
      INTO v_found
      FROM closed AS c
     CROSS JOIN LATERAL (
       SELECT o.id, o.entry_date, o.amount
         FROM private.accounting_entries AS o
        WHERE o.tenant_id = p_tenant_id
          AND o.legal_entity_id = p_legal_entity_id
          AND o.native_preparation = p_native_preparation
          AND o.entry_date >= c.period_start
          AND o.entry_date < (c.period_start::TIMESTAMP + INTERVAL '1 month')::DATE
          AND o.posted_at >= c.changed_at
          AND o.posted_at < c.until
       OFFSET 0
     ) AS e
     WHERE c.to_state = 'hard_closed';
    faults := faults || v_found;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fault', 'guard_missing', 'guard', w.guard)
           ORDER BY w.guard COLLATE "C"), '[]'::JSONB)
    INTO v_found
    FROM (
      SELECT g.table_name || '.' || g.guard_name AS guard
        FROM private.native_book_guards() AS g
       WHERE NOT CASE g.guard_kind
         WHEN 'trigger' THEN EXISTS (
           SELECT 1
             FROM pg_catalog.pg_trigger AS t
             JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
             JOIN pg_catalog.pg_proc AS f ON f.oid = t.tgfoid
            WHERE c.relnamespace = 'private'::REGNAMESPACE
              AND c.relname = g.table_name
              AND t.tgname = g.guard_name
              AND t.tgenabled = 'A'
              AND f.pronamespace = 'private'::REGNAMESPACE
              AND f.proname = g.function_name)
         WHEN 'unique_index' THEN EXISTS (
           SELECT 1
             FROM pg_catalog.pg_index AS x
             JOIN pg_catalog.pg_class AS c ON c.oid = x.indrelid
             JOIN pg_catalog.pg_class AS n ON n.oid = x.indexrelid
            WHERE c.relnamespace = 'private'::REGNAMESPACE
              AND c.relname = g.table_name
              AND n.relname = g.guard_name
              AND x.indisunique
              AND x.indisvalid)
         ELSE EXISTS (
           SELECT 1
             FROM pg_catalog.pg_constraint AS k
             JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
            WHERE c.relnamespace = 'private'::REGNAMESPACE
              AND c.relname = g.table_name
              AND k.conname = g.guard_name
              AND CASE g.guard_kind WHEN 'foreign_key' THEN k.contype = 'f'
                    ELSE k.contype IN ('p', 'u') END
              AND k.convalidated)
       END
      UNION
      SELECT c.relname || '.' || COALESCE(k.conname, t.tgname)
        FROM pg_catalog.pg_trigger AS t
        JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
        LEFT JOIN pg_catalog.pg_constraint AS k ON k.oid = t.tgconstraint
       WHERE c.relnamespace = 'private'::REGNAMESPACE
         AND c.relname IN (SELECT g.table_name FROM private.native_book_guards() AS g)
         AND t.tgenabled = 'D'
    ) AS w;
  faults := faults || v_found;

  SELECT p.period_start INTO v_month
    FROM (
      SELECT DISTINCT c.period_start
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation = p_native_preparation
    ) AS p
   WHERE private.native_period_state(
           p_tenant_id, p_legal_entity_id, p_native_preparation, p.period_start) = 'hard_closed'
   ORDER BY p.period_start DESC
   LIMIT 1;

  IF v_month IS NULL THEN
    closed_month := 'none_to_test';
    RETURN;
  END IF;

  v_refuses := private.native_closed_month_refuses(
    p_tenant_id, p_legal_entity_id, p_native_preparation, v_month);
  closed_month := CASE WHEN v_refuses THEN 'refuses' WHEN NOT v_refuses THEN 'accepts'
    ELSE 'not_tested' END;

  IF v_refuses IS NOT TRUE THEN
    faults := faults || pg_catalog.jsonb_build_object(
      'fault', CASE WHEN v_refuses IS NULL
        THEN 'closed_month_not_tested' ELSE 'closed_month_accepts' END,
      'period_start', v_month);
  END IF;
END;
$$;

ALTER FUNCTION private.native_book_faults(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_book_faults(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_book_faults(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.native_book_faults(UUID, UUID, BIGINT) IS
  'What is wrong with Native books as a whole: entries and closes that a release or the audit log names and the books lack or hold elsewhere, a gift or an opening with two entries, an opening that is gone, lines without their entry, period changes that the audit log does not confirm or that do not follow from each other, entries in a month after its hard close, protections that are off, and a closed month that accepts an entry. The caller holds accounting_books:<tenant> (AL-3702).';

CREATE FUNCTION private.native_book_check_progress(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  OUT sequence BIGINT,
  OUT entries BIGINT,
  OUT checked BIGINT,
  OUT last_entry_id UUID,
  OUT complete BOOLEAN,
  OUT faults JSONB
)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH RECURSIVE newest AS (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0) AS sequence,
           private.database_identity() AS database_identity
      FROM private.accounting_book_checks AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation IS NOT DISTINCT FROM p_native_preparation
  ),
  part AS (
    SELECT p.last_entry_id, p.entry_count, p.findings
      FROM newest AS n
      JOIN private.accounting_book_check_parts AS p
        ON p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.native_preparation = p_native_preparation
       AND p.check_sequence = n.sequence
       AND p.database_identity = n.database_identity
       AND p.after_entry_id IS NULL
    UNION ALL
    SELECT p.last_entry_id, p.entry_count, p.findings
      FROM part AS b
     CROSS JOIN newest AS n
      JOIN private.accounting_book_check_parts AS p
        ON p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.native_preparation = p_native_preparation
       AND p.check_sequence = n.sequence
       AND p.database_identity = n.database_identity
       AND p.after_entry_id = b.last_entry_id
  ),
  done AS (
    SELECT COALESCE(pg_catalog.sum(p.entry_count), 0)::BIGINT AS checked,
           (SELECT l.last_entry_id FROM part AS l ORDER BY l.last_entry_id DESC LIMIT 1)
             AS last_entry_id,
           (SELECT COALESCE(pg_catalog.jsonb_agg(f.fault), '[]'::JSONB)
              FROM part AS w
             CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(w.findings) AS f(fault)) AS faults
      FROM part AS p
  ),
  held AS (
    SELECT pg_catalog.count(*) AS entries
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
  )
  SELECT n.sequence, h.entries, d.checked, d.last_entry_id,
         d.checked = h.entries AND NOT EXISTS (
           SELECT 1 FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.native_preparation = p_native_preparation
              AND (d.last_entry_id IS NULL OR e.id > d.last_entry_id)),
         d.faults
    FROM newest AS n CROSS JOIN done AS d CROSS JOIN held AS h;
$$;

ALTER FUNCTION private.native_book_check_progress(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_book_check_progress(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_book_check_progress(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.native_book_check_progress(UUID, UUID, BIGINT) IS
  'How far the check of Native books has come since the newest row of accounting_book_checks, in this database. Parts count only from the first entry on and without a gap. complete means that every entry was checked (AL-3702).';

CREATE FUNCTION private.native_book_check_result(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_entry_faults JSONB
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_book RECORD;
  v_today DATE;
BEGIN
  SELECT * INTO v_book
    FROM private.native_book_faults(p_tenant_id, p_legal_entity_id, p_native_preparation);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  RETURN (
    WITH entry AS MATERIALIZED (
      SELECT e.id, e.entry_date, e.amount, e.posted_at, e.posted_by,
             pg_catalog.date_trunc('month', e.entry_date::TIMESTAMP)::DATE AS period_start
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.legal_entity_id = p_legal_entity_id
         AND e.native_preparation = p_native_preparation
    ),
    newest AS MATERIALIZED (
      SELECT DISTINCT ON (e.period_start) e.*
        FROM entry AS e
       ORDER BY e.period_start, e.posted_at DESC, e.id DESC
    ),
    counted AS MATERIALIZED (
      SELECT e.period_start, pg_catalog.count(*) AS entries
        FROM entry AS e GROUP BY e.period_start
    ),
    settled AS (
      SELECT DISTINCT f.fault ->> 'fault' AS fault,
             COALESCE(f.fault ->> 'entry_id', f.fault ->> 'command_id') AS named
        FROM private.accounting_book_checks AS c
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
              (c.content::JSONB -> 'findings') || (c.content::JSONB -> 'settled_before')) AS f(fault)
       WHERE c.tenant_id = p_tenant_id
         AND c.legal_entity_id = p_legal_entity_id
         AND c.native_preparation IS NOT DISTINCT FROM p_native_preparation
         AND c.kind = 'passed'
    ),
    finding AS (
      SELECT f.place, f.fault,
             f.fault ->> 'fault' IN ('entry_missing', 'close_missing') AS can_settle,
             s.fault IS NOT NULL AS settled
        FROM pg_catalog.jsonb_array_elements(p_entry_faults || v_book.faults)
             WITH ORDINALITY AS f(fault, place)
        LEFT JOIN settled AS s
          ON s.fault = f.fault ->> 'fault'
         AND s.named = COALESCE(f.fault ->> 'entry_id', f.fault ->> 'command_id')
    )
    SELECT pg_catalog.jsonb_build_object(
      'format', 'accounting_book_check.v1',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', p_native_preparation,
      'database_identity', private.database_identity(),
      'entries', (SELECT COALESCE(pg_catalog.sum(c.entries), 0)::BIGINT FROM counted AS c),
      'period_changes', (
        SELECT pg_catalog.count(*)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.legal_entity_id = p_legal_entity_id
           AND c.native_preparation = p_native_preparation
      ),
      'last_entry', (
        SELECT pg_catalog.jsonb_build_object(
                 'entry_id', e.id, 'entry_date', e.entry_date, 'amount', e.amount,
                 'posted_at', e.posted_at, 'posted_by', e.posted_by)
          FROM newest AS e
         ORDER BY e.posted_at DESC, e.id DESC
         LIMIT 1
      ),
      'months', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'period_start', p.period_start,
                   'state', p.state,
                   'entries', COALESCE(c.entries, 0),
                   'newest', CASE WHEN n.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                     'entry_id', n.id, 'entry_date', n.entry_date, 'amount', n.amount,
                     'posted_at', n.posted_at) END)
                 ORDER BY p.period_start), '[]'::JSONB)
          FROM private.native_periods(
                 p_tenant_id, p_legal_entity_id, p_native_preparation, v_today) AS p
          LEFT JOIN counted AS c ON c.period_start = p.period_start
          LEFT JOIN newest AS n ON n.period_start = p.period_start
         WHERE p.state <> 'hard_closed'
           AND (p.period_start <= v_today OR c.entries > 0)
      ),
      'closed_month', v_book.closed_month,
      'findings', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 f.fault || pg_catalog.jsonb_build_object('can_settle', f.can_settle)
                 ORDER BY f.can_settle, f.place), '[]'::JSONB)
          FROM finding AS f WHERE NOT f.settled
      ),
      'settled_before', (
        SELECT COALESCE(pg_catalog.jsonb_agg(f.fault ORDER BY f.place), '[]'::JSONB)
          FROM finding AS f WHERE f.settled
      )
    )::TEXT
  );
END;
$$;

ALTER FUNCTION private.native_book_check_result(UUID, UUID, BIGINT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_book_check_result(UUID, UUID, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_book_check_result(UUID, UUID, BIGINT, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.native_book_check_result(UUID, UUID, BIGINT, JSONB) IS
  'The canonical text of what a whole check found, from the faults of the entries and those of the books. It holds identifiers, dates, amounts and codes. It says the same until something in the books, the audit log or the month changes. A loss that finance settled in an earlier check stands under settled_before (AL-3702).';

CREATE FUNCTION private.native_book_check_shown(p_content TEXT, p_limit INTEGER)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'entries', c.said -> 'entries',
           'period_changes', c.said -> 'period_changes',
           'last_entry', CASE WHEN c.said -> 'last_entry' <> 'null'::JSONB THEN
             (c.said -> 'last_entry') - 'posted_by' || pg_catalog.jsonb_build_object(
               'posted_by_name', NULLIF(
                 private.profile_display_name((c.said #>> '{last_entry,posted_by}')::UUID),
                 c.said #>> '{last_entry,posted_by}')) END,
           'months', c.said -> 'months',
           'closed_month', c.said -> 'closed_month',
           'findings', (
             SELECT COALESCE(pg_catalog.jsonb_agg(f.fault - 'command_id' ORDER BY f.place), '[]'::JSONB)
               FROM pg_catalog.jsonb_array_elements(c.said -> 'findings')
                    WITH ORDINALITY AS f(fault, place)
              WHERE f.place <= p_limit
           ),
           'findings_total', pg_catalog.jsonb_array_length(c.said -> 'findings'),
           'settled_before', pg_catalog.jsonb_array_length(c.said -> 'settled_before'),
           'can_pass', (
             SELECT COALESCE(pg_catalog.bool_and((f.fault ->> 'can_settle')::BOOLEAN), TRUE)
               FROM pg_catalog.jsonb_array_elements(c.said -> 'findings') AS f(fault)
           ))
    FROM (SELECT p_content::JSONB AS said) AS c;
$$;

ALTER FUNCTION private.native_book_check_shown(TEXT, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_book_check_shown(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_book_check_shown(TEXT, INTEGER) TO tenant_guard;

COMMENT ON FUNCTION private.native_book_check_shown(TEXT, INTEGER) IS
  'A stored or new result of a check as a person sees it, with the first findings, how many there are, and how many losses an earlier check settled (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_book_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_hold TEXT;
  v_progress RECORD;
  v_shown JSONB;
  v_may_check BOOLEAN;
  v_content TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  v_may_check := COALESCE(
    'accounting.manage_setup'
      = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE);

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  v_hold := private.native_books_hold(
    v_ctx.tenant_id, v_entity, v_books.native_preparation);

  IF v_hold IS NOT NULL THEN
    SELECT * INTO v_progress
      FROM private.native_book_check_progress(
        v_ctx.tenant_id, v_entity, v_books.native_preparation);
    v_shown := pg_catalog.jsonb_build_object(
      'sequence', v_progress.sequence,
      'entries', v_progress.entries,
      'checked', v_progress.checked,
      'last_entry_id', v_progress.last_entry_id,
      'complete', v_progress.complete);

    IF v_may_check AND v_progress.complete THEN
      v_content := private.native_book_check_result(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_progress.faults);
    END IF;
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'state', v_books.state,
      'hold', v_hold,
      'may_check', v_may_check,
      'progress', v_shown,
      'result', CASE WHEN v_content IS NOT NULL THEN
        private.native_book_check_shown(v_content, 200) || pg_catalog.jsonb_build_object(
          'result_sha256', pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex')) END,
      'earlier', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 private.native_book_check_shown(
                   c.content, CASE WHEN c.place = 1 THEN 200 ELSE 50 END) || pg_catalog.jsonb_build_object(
                   'sequence', c.sequence,
                   'ended', c.kind,
                   'reason', c.reason,
                   'recorded_at', c.recorded_at,
                   'recorded_by_name', NULLIF(
                     private.profile_display_name(c.recorded_by), c.recorded_by::TEXT),
                   'command_id', c.command_id)
                 ORDER BY c.sequence DESC), '[]'::JSONB)
          FROM (
            SELECT k.*, pg_catalog.row_number() OVER (ORDER BY k.sequence DESC) AS place
              FROM private.accounting_book_checks AS k
             WHERE k.tenant_id = v_ctx.tenant_id
               AND k.legal_entity_id = v_entity
               AND k.native_preparation IS NOT DISTINCT FROM v_books.native_preparation
               AND k.kind IN ('failed', 'passed')
             ORDER BY k.sequence DESC
             LIMIT 10
          ) AS c
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_book_check(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_book_check(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.check_accounting_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_sequence BIGINT,
  p_after_entry_id UUID,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_identity TEXT;
  v_range RECORD;
  v_part private.accounting_book_check_parts;
  v_outcome TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_outcome := 'applied';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL OR (p_expected_sequence >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_book_check_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_part
    FROM private.accounting_book_check_parts AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    IF (v_part.checked_by = v_ctx.actor_id
        AND v_part.legal_entity_id = v_entity
        AND v_part.check_sequence = p_expected_sequence
        AND v_part.after_entry_id IS NOT DISTINCT FROM p_after_entry_id) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    v_outcome := 'exact_replay';
  ELSE
    SELECT * INTO v_books
      FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

    IF v_books.state <> 'native' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
    ELSIF private.native_books_hold(
            v_ctx.tenant_id, v_entity, v_books.native_preparation) IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_held');
    ELSIF p_expected_sequence <> (
      SELECT COALESCE(pg_catalog.max(c.sequence), 0)
        FROM private.accounting_book_checks AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.native_preparation = v_books.native_preparation
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
    ELSIF p_after_entry_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND e.id = p_after_entry_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
    END IF;

    v_identity := private.database_identity();

    SELECT * INTO v_part
      FROM private.accounting_book_check_parts AS p
     WHERE p.tenant_id = v_ctx.tenant_id
       AND p.legal_entity_id = v_entity
       AND p.native_preparation = v_books.native_preparation
       AND p.check_sequence = p_expected_sequence
       AND p.database_identity = v_identity
       AND p.after_entry_id IS NOT DISTINCT FROM p_after_entry_id;

    IF NOT FOUND THEN
      SELECT pg_catalog.count(*)::INTEGER AS entries,
             (pg_catalog.array_agg(n.id ORDER BY n.id))[1] AS first_id,
             (pg_catalog.array_agg(n.id ORDER BY n.id DESC))[1] AS last_id
        INTO v_range
        FROM (
          SELECT e.id
            FROM private.accounting_entries AS e
           WHERE e.tenant_id = v_ctx.tenant_id
             AND e.legal_entity_id = v_entity
             AND e.native_preparation = v_books.native_preparation
             AND (p_after_entry_id IS NULL OR e.id > p_after_entry_id)
             AND e.id >= COALESCE(p_after_entry_id, '00000000-0000-0000-0000-000000000000')
           ORDER BY e.id
           LIMIT 2500
        ) AS n;

      IF v_range.entries = 0 THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'nothing_left');
      END IF;

      INSERT INTO private.accounting_book_check_parts (
        tenant_id, legal_entity_id, native_preparation, check_sequence, database_identity,
        after_entry_id, first_entry_id, last_entry_id, entry_count, findings,
        checked_at, checked_by, checked_by_assignment_id, command_id
      )
      VALUES (
        v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_sequence, v_identity,
        p_after_entry_id, v_range.first_id, v_range.last_id, v_range.entries,
        private.native_entry_faults(
          v_ctx.tenant_id, v_entity, v_books.native_preparation, p_after_entry_id,
          v_range.last_id),
        pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      )
      ON CONFLICT ON CONSTRAINT accounting_book_check_parts_after_key DO NOTHING;

      SELECT * INTO v_part
        FROM private.accounting_book_check_parts AS p
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.legal_entity_id = v_entity
         AND p.native_preparation = v_books.native_preparation
         AND p.check_sequence = p_expected_sequence
         AND p.database_identity = v_identity
         AND p.after_entry_id IS NOT DISTINCT FROM p_after_entry_id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'sequence', v_part.check_sequence,
    'last_entry_id', v_part.last_entry_id,
    'entries', v_part.entry_count,
    'findings', pg_catalog.jsonb_array_length(v_part.findings),
    'more', EXISTS (
      SELECT 1 FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_part.native_preparation
         AND e.id > v_part.last_entry_id
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.confirm_accounting_book_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_sequence BIGINT,
  p_result_sha256 TEXT,
  p_looked_at_months BOOLEAN,
  p_settled BOOLEAN,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_books RECORD;
  v_progress RECORD;
  v_content TEXT;
  v_said JSONB;
  v_findings INTEGER;
  v_ends TEXT;
  v_check private.accounting_book_checks;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_expected_sequence >= 0) IS NOT TRUE
     OR (p_result_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR pg_catalog.num_nonnulls(p_looked_at_months, p_settled) <> 2 THEN
    RAISE EXCEPTION 'accounting_book_check_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_check
    FROM private.accounting_book_checks AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF (v_check.recorded_by = v_ctx.actor_id
        AND v_check.legal_entity_id = v_entity
        AND v_check.sequence = p_expected_sequence + 1
        AND v_check.content_sha256 = p_result_sha256
        AND v_check.reason IS NOT DISTINCT FROM v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'sequence', v_check.sequence,
      'ended', v_check.kind
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF private.native_books_hold(
       v_ctx.tenant_id, v_entity, v_books.native_preparation) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_held');
  END IF;

  SELECT * INTO v_progress
    FROM private.native_book_check_progress(
      v_ctx.tenant_id, v_entity, v_books.native_preparation);

  IF p_expected_sequence <> v_progress.sequence THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF v_progress.complete IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'check_not_complete');
  END IF;

  v_content := private.native_book_check_result(
    v_ctx.tenant_id, v_entity, v_books.native_preparation, v_progress.faults);

  IF p_result_sha256 <> pg_catalog.encode(
       pg_catalog.sha256(pg_catalog.convert_to(v_content, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_said := v_content::JSONB -> 'findings';
  v_findings := pg_catalog.jsonb_array_length(v_said);
  v_ends := CASE WHEN v_said @> '[{"can_settle": false}]'::JSONB THEN 'failed' ELSE 'passed' END;

  v_problem := CASE
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN v_ends = 'failed' THEN NULL
    WHEN NOT p_looked_at_months AND v_content::JSONB -> 'months' <> '[]'::JSONB
      THEN 'months_not_looked_at'
    WHEN v_findings > 0 AND NOT p_settled THEN 'findings_not_settled'
    WHEN v_reason IS NULL THEN 'reason_missing'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  INSERT INTO private.accounting_book_checks (
    tenant_id, legal_entity_id, native_preparation, sequence, kind, database_identity, reason,
    content, content_sha256, recorded_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_sequence + 1, v_ends,
    private.database_identity(), v_reason, v_content, p_result_sha256,
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  RETURNING * INTO v_check;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_books_check_' || v_ends,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_check.native_preparation,
      'sequence', v_check.sequence,
      'entries', v_progress.entries,
      'findings', v_findings,
      'result_sha256', v_check.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'sequence', v_check.sequence,
    'ended', v_check.kind
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.change_accounting_period(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_action TEXT,
  p_period_start DATE,
  p_expected_revision BIGINT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_books RECORD;
  v_period RECORD;
  v_from_hard_close BOOLEAN;
  v_change private.accounting_period_changes;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR p_period_start IS NULL
     OR (p_expected_revision >= 0) IS NOT TRUE
     OR (p_action IN ('soft_close', 'reopen_to_soft_closed', 'reopen_to_open')) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_period_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_change
    FROM private.accounting_period_changes AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF (v_change.changed_by = v_ctx.actor_id
        AND v_change.legal_entity_id = v_entity
        AND v_change.period_start = p_period_start
        AND v_change.sequence = p_expected_revision + 1
        AND v_change.reason = v_reason
        AND CASE
              WHEN v_change.to_state = 'open' THEN 'reopen_to_open'
              WHEN v_change.to_state = 'soft_closed' AND v_change.from_state = 'hard_closed'
                THEN 'reopen_to_soft_closed'
              WHEN v_change.to_state = 'soft_closed' THEN 'soft_close'
            END = p_action) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'period_start', v_change.period_start,
      'revision', v_change.sequence
    );
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  v_problem := private.native_books_hold(
    v_ctx.tenant_id, v_entity, v_books.native_preparation);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF p_expected_revision <> (
    SELECT COALESCE(pg_catalog.max(c.sequence), 0)
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT p.* INTO v_period
    FROM private.native_periods(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, (
        SELECT (pg_catalog.clock_timestamp()
                AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
          FROM public.legal_entities AS le
         WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
      )) AS p
   WHERE p.period_start = p_period_start;

  v_from_hard_close := v_period.state = 'hard_closed'
    OR (v_period.state = 'soft_closed' AND (
      SELECT c.from_state
        FROM private.accounting_period_changes AS c
       WHERE c.tenant_id = v_ctx.tenant_id
         AND c.legal_entity_id = v_entity
         AND c.native_preparation = v_books.native_preparation
         AND c.period_start = p_period_start
       ORDER BY c.sequence DESC
       LIMIT 1
    ) = 'hard_closed');

  v_problem := CASE
    WHEN v_period.period_start IS NULL THEN 'period_unknown'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN p_action = 'soft_close' THEN v_period.soft_close_refusal
    WHEN v_period.state = 'open' THEN 'period_is_open'
    WHEN p_action = 'reopen_to_soft_closed' AND v_period.state = 'soft_closed'
      THEN 'period_is_soft_closed'
    WHEN p_action = 'reopen_to_open' AND v_from_hard_close
         AND ('accounting.open_closed_periods'
                = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
      THEN 'full_opening_not_allowed'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  IF v_from_hard_close THEN
    PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  END IF;

  INSERT INTO private.accounting_period_changes (
    tenant_id, legal_entity_id, native_preparation, sequence, period_start, from_state,
    to_state, reason, changed_at, changed_by, changed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_expected_revision + 1,
    p_period_start, v_period.state,
    CASE p_action WHEN 'reopen_to_open' THEN 'open' ELSE 'soft_closed' END,
    v_reason, pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  RETURNING * INTO v_change;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id,
    CASE p_action WHEN 'soft_close' THEN 'accounting_period_soft_closed'
      ELSE 'accounting_period_reopened' END,
    'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_change.native_preparation,
      'period_start', v_change.period_start,
      'from_state', v_change.from_state,
      'to_state', v_change.to_state,
      'revision', v_change.sequence,
      'reason', v_change.reason,
      'changed_at', pg_catalog.to_char(
        v_change.changed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'period_start', v_change.period_start,
    'revision', v_change.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_accounting_period(UUID, UUID, TEXT, DATE, BIGINT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  -- Only these lines are new, so whatever text runs before this file stays. Only its
  -- owner may replace a function, and tenant_guard owns the commands.
  FOR change IN
    SELECT v.target, v.old_text, v.new_text
      FROM (VALUES
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)',
       $old$      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;
$old$,
       $new$      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;

  v_reason := private.native_books_hold(p_tenant_id, p_legal_entity_id, native_preparation);

  IF v_reason IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', v_reason);
  END IF;
$new$),
      ('tenant_guard.settle_bank_reconciliation(uuid,uuid,uuid,text,text,bigint,uuid,uuid)',
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  SELECT s.starts_on INTO v_starts_on
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := private.native_books_hold(
    v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  SELECT s.starts_on INTO v_starts_on
$new$)
      ) AS v(target, old_text, new_text)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, change.old_text, ''))
       <> pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of %', change.target;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE pg_catalog.replace(v_definition, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_book_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.read_accounting_book_check(
    p_tenant_id, p_legal_entity_id
  );
$$;

ALTER FUNCTION public.read_accounting_book_check(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_book_check(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_book_check(UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.check_accounting_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_sequence BIGINT,
  p_after_entry_id UUID,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.check_accounting_books(
    p_tenant_id, p_legal_entity_id, p_expected_sequence, p_after_entry_id, p_command_id
  );
$$;

ALTER FUNCTION public.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_accounting_books(UUID, UUID, BIGINT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION public.confirm_accounting_book_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_sequence BIGINT,
  p_result_sha256 TEXT,
  p_looked_at_months BOOLEAN,
  p_settled BOOLEAN,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
  SELECT tenant_guard.confirm_accounting_book_check(
    p_tenant_id, p_legal_entity_id, p_expected_sequence, p_result_sha256, p_looked_at_months, p_settled, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_book_check(UUID, UUID, BIGINT, TEXT, BOOLEAN, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

COMMIT;
