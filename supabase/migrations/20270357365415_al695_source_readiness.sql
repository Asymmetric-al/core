-- AL-695 (for AL-1042, AL-1053 and AL-3702): Giving checks its own posted
-- gifts for each Legal Entity and tells accounting that they are ready.
--
-- 20270271010000 (AL-1042) made the record and its one writer and left every
-- family dark until its producer declares. This file is Giving's declaration
-- for 'posted_contributions'. The other three families stay closed.
--
-- 1. tenant_guard.check_posted_gifts_contract(tenant, entity): the command.
--    It proves two things each time. The rules stand: every named rule of the
--    giving tables exists, is still that rule and is switched on. The rows
--    agree: for every posted gift of the entity the lines add up, each line has
--    one Fund or one worker of the same entity, fee cover is only in the
--    reserved Fund, an entry's line is a line of the same gift, an entry is of
--    one of the seven kinds that accounting tells apart, and the revisions of a
--    gift's date have no gap. A gift without a saved purpose,
--    without a date basis, with undecided terms, in another currency or from an
--    import keeps the contract; accounting holds that one gift back with its own
--    reason.
--    A rule is compared by its shape, not by its name alone: a foreign key by
--    its target and both lists of columns; a CHECK by the columns it speaks of;
--    a unique constraint or index by its columns and by having a predicate or
--    none; a trigger by its function, its moments, and the columns of its WHEN;
--    the guard's read policies by the column and the function they compare; the
--    functions behind the triggers by the SHA-256 of their text.
--    Limits. A CHECK, a WHEN or a predicate that was rewritten over the same
--    columns is not noticed. Neither is a changed helper that one of the
--    trigger functions calls. Every migration that changes one of the six
--    functions, or one of the rules on purpose, must replace this function too:
--    otherwise every entity stops. The "ready" tests are red until it does.
--    Its owner tenant_guard may not execute it, so such a migration grants
--    EXECUTE to tenant_guard before CREATE OR REPLACE and revokes it after.
--    The proof takes no lock while the newest record is good. The record is
--    written after it by private.record_accounting_source_readiness, which
--    waits at most two seconds for a release that holds the same lock. When the
--    newest record is a fault, the lock is taken before the proof, so that an
--    older proof can't overrule a fault that another check has just seen again.
--    enable_nestloop is off for this function: just after a large import the
--    planner has no counts yet, and a nested loop over 100,000 gifts does not
--    end.
--    It holds for 35 days and is renewed after seven. A fault is one row with
--    is_enabled = false, not one for each run, and the next check that passes
--    certifies the contract again. It changes no giving row. The trail is
--    permanent, so a Legal Entity can't be deleted after its first check. No
--    product path deletes one; only the seed and tests do.
--    The answer has counts and the names of broken rules, never a gift, a
--    name or an amount. Only the SHA-256 of the evidence is stored.
-- 2. public.check_posted_gifts_contract(entity): the entry for the schedule.
--    The tenant comes from the entity's row.
-- 3. public.posted_gifts_contract_due(limit): the entities whose check is due,
--    at most 500. It reads across organizations, so postgres owns it and it
--    answers with identifiers only. Suspended and closed organizations are left
--    out. Each entity is due once every night, in the one hour between 01:00
--    and 05:00 of its own time zone (UTC where it has none) that its ID names,
--    so that a rule that went missing is found within a day. That look writes
--    nothing for seven days, because a renewal makes an open review of a release
--    out of date. An entity that has no usable record, has a fault, or was not
--    renewed for nine days is due every hour. The order changes each hour, so
--    that entities whose check fails keep no other one waiting for good. One
--    run a night hour takes 500, so up to about 2,000 entities of one time zone
--    get their look every night; with more, some wait for a later night. A zone
--    name that PostgreSQL doesn't know makes the list fail for everybody.
-- 4. tenant_guard may execute the writer and insert into the trail, by a
--    policy for its own tenant and this family only.
--
-- The contract version is Giving's own: 1, written in both functions and
-- never read from private.accounting_source_contracts(). If accounting moves
-- to version 2, every entity shows 'contract_unsupported' until a migration of
-- Giving replaces both functions with version 2. Then every entity is due at
-- once. A new occurrence type of this family is added the same way.
--
-- To take the contract back, a later migration of Giving writes this for each
-- entity. The schedule leaves such an entity alone until a migration declares
-- it again:
--   SELECT private.record_accounting_source_readiness(
--            r.tenant_id, r.legal_entity_id, r.source_family, r.revision, false,
--            r.owner_domain, r.contract_version, r.attributes_legal_entity,
--            r.occurrence_types, r.evidence_sha256, r.proved_at, r.valid_until,
--            'contract_withdrawn', 'giving:<migration number>')
--     FROM (SELECT DISTINCT ON (h.tenant_id, h.legal_entity_id) h.*
--             FROM private.accounting_source_readiness_changes AS h
--            WHERE h.source_family = 'posted_contributions'
--            ORDER BY h.tenant_id, h.legal_entity_id, h.revision DESC) AS r;
--
-- No row is written by this file, and no release becomes possible by it: books
-- cannot be started (private.native_books_can_start).
--
-- Locks: CREATE POLICY and GRANT take ACCESS EXCLUSIVE and SHARE UPDATE
-- EXCLUSIVE on private.accounting_source_readiness_changes for a moment.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run stops at CREATE POLICY (42710) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.posted_gifts_contract_due(integer)') IS NOT NULL;
-- Down: rollback_20270357365415_al695_source_readiness.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE POLICY tenant_guard_giving_declares
  ON private.accounting_source_readiness_changes
  FOR INSERT TO tenant_guard
  WITH CHECK (
    tenant_id = (SELECT tenant_guard.current_tenant_id())
    AND source_family = 'posted_contributions'
  );

GRANT INSERT ON private.accounting_source_readiness_changes TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.check_posted_gifts_contract(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '2s'
SET enable_nestloop = off
SET jit = off
AS $$
DECLARE
  v_version INTEGER;
  v_types TEXT[];
  v_environment TEXT;
  v_newest private.accounting_source_readiness_changes%ROWTYPE;
  v_proved_at TIMESTAMPTZ;
  v_valid_until TIMESTAMPTZ;
  v_rules JSONB;
  v_rows JSONB;
  v_counts JSONB;
  v_last_posted_at TIMESTAMPTZ;
  v_faults TEXT[];
  v_attributed BOOLEAN;
  v_is_sound BOOLEAN;
  v_evidence TEXT;
  v_answer JSONB;
  v_written JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT 1
      FROM public.legal_entities AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.id = p_legal_entity_id
  ) THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = '42501';
  END IF;

  v_version := 1;
  v_types := ARRAY['posted_contribution'];
  v_environment := private.accounting_environment();

  IF v_environment IS NULL THEN
    RAISE EXCEPTION 'environment_not_marked'
      USING ERRCODE = '55000';
  END IF;

  SELECT h.*
    INTO v_newest
    FROM private.accounting_source_readiness_changes AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.legal_entity_id = p_legal_entity_id
     AND h.source_family = 'posted_contributions'
   ORDER BY h.revision DESC
   LIMIT 1;

  IF NOT v_newest.is_enabled THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format(
          'accounting_source:%s:%s:%s', p_tenant_id, p_legal_entity_id, 'posted_contributions'
        ), 0
      )
    );

    SELECT h.*
      INTO v_newest
      FROM private.accounting_source_readiness_changes AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.legal_entity_id = p_legal_entity_id
       AND h.source_family = 'posted_contributions'
     ORDER BY h.revision DESC
     LIMIT 1;
  END IF;

  v_proved_at := pg_catalog.clock_timestamp();
  v_valid_until := v_proved_at + INTERVAL '35 days';

  SELECT pg_catalog.jsonb_object_agg(
           r.table_name || '.' || r.rule_name,
           CASE
             WHEN r.kind = 'column' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_attribute AS a
                WHERE a.attrelid = t.oid
                  AND a.attname = r.rule_name
                  AND a.attnotnull
                  AND NOT a.attisdropped
             )
             WHEN r.kind = 'index' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_index AS i
                 JOIN pg_catalog.pg_class AS n
                   ON n.oid = i.indexrelid
                WHERE i.indrelid = t.oid
                  AND n.relname = r.rule_name
                  AND i.indisunique
                  AND i.indisvalid
                  AND i.indnkeyatts = i.indnatts
                  AND i.indexprs IS NULL
                  AND (i.indpred IS NOT NULL) = r.is_partial
                  AND r.own_columns = (
                    SELECT pg_catalog.string_agg(a.attname, ' ' ORDER BY k.place)
                      FROM pg_catalog.unnest(i.indkey) WITH ORDINALITY AS k(attnum, place)
                      JOIN pg_catalog.pg_attribute AS a
                        ON a.attrelid = i.indrelid
                       AND a.attnum = k.attnum
                  )
             )
             WHEN r.kind = 'function' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_proc AS p
                WHERE p.pronamespace = 'private'::pg_catalog.regnamespace
                  AND p.proname = r.rule_name
                  AND p.pronargs = 0
                  AND pg_catalog.encode(
                        pg_catalog.sha256(pg_catalog.convert_to(p.prosrc, 'UTF8')), 'hex'
                      ) = r.target
             )
             WHEN r.kind = 'policy' THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_policy AS p
                WHERE p.polrelid = t.oid
                  AND p.polname = r.rule_name
                  AND p.polpermissive
                  AND p.polcmd IN ('r', '*')
                  AND 'tenant_guard'::pg_catalog.regrole = ANY (p.polroles)
                  AND (
                    p.polwithcheck IS NULL
                    OR pg_catalog.pg_get_expr(p.polqual, p.polrelid)
                       = pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid)
                  )
                  AND r.own_columns = (
                    SELECT pg_catalog.string_agg(DISTINCT a.attname, ' ')
                      FROM pg_catalog.pg_depend AS d
                      JOIN pg_catalog.pg_attribute AS a
                        ON a.attrelid = d.refobjid
                       AND a.attnum = d.refobjsubid
                     WHERE d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass
                       AND d.objid = p.oid
                       AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
                       AND d.refobjsubid > 0
                  )
                  AND EXISTS (
                    SELECT 1
                      FROM pg_catalog.pg_depend AS d
                      JOIN pg_catalog.pg_proc AS f
                        ON f.oid = d.refobjid
                     WHERE d.classid = 'pg_catalog.pg_policy'::pg_catalog.regclass
                       AND d.objid = p.oid
                       AND d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
                       AND f.pronamespace = 'tenant_guard'::pg_catalog.regnamespace
                       AND f.proname = r.target
                  )
             ) AND NOT EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_policy AS p
                WHERE p.polrelid = t.oid
                  AND NOT p.polpermissive
                  AND p.polcmd IN ('r', '*')
                  AND p.polroles && ARRAY[0, 'tenant_guard'::pg_catalog.regrole]::OID[]
             )
             WHEN r.kind IN ('trigger', 'always') THEN EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_trigger AS g
                 JOIN pg_catalog.pg_proc AS f
                   ON f.oid = g.tgfoid
                WHERE g.tgrelid = t.oid
                  AND g.tgname = r.rule_name
                  AND NOT g.tgisinternal
                  AND (g.tgenabled = 'A' OR (r.kind = 'trigger' AND g.tgenabled = 'O'))
                  AND f.pronamespace = 'private'::pg_catalog.regnamespace
                  AND f.proname = r.target
                  AND g.tgtype = r.trigger_type
                  AND pg_catalog.cardinality(g.tgattr::SMALLINT[]) = 0
                  AND (g.tgqual IS NULL) = (r.own_columns IS NULL)
                  AND r.own_columns IS NOT DISTINCT FROM (
                    SELECT pg_catalog.string_agg(DISTINCT a.attname, ' ')
                      FROM pg_catalog.pg_depend AS d
                      JOIN pg_catalog.pg_attribute AS a
                        ON a.attrelid = d.refobjid
                       AND a.attnum = d.refobjsubid
                     WHERE d.classid = 'pg_catalog.pg_trigger'::pg_catalog.regclass
                       AND d.objid = g.oid
                       AND d.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
                       AND d.refobjsubid > 0
                  )
             )
             ELSE EXISTS (
               SELECT 1
                 FROM pg_catalog.pg_constraint AS c
                WHERE c.conrelid = t.oid
                  AND c.conname = r.rule_name
                  AND c.contype = CASE r.kind
                                    WHEN 'foreign key' THEN 'f' WHEN 'check' THEN 'c' WHEN 'unique' THEN 'u'
                                  END
                  AND (c.convalidated OR r.is_partial)
                  AND r.own_columns = (
                    SELECT pg_catalog.string_agg(
                             a.attname, ' '
                             ORDER BY CASE WHEN c.contype = 'c' THEN a.attname::TEXT END COLLATE "C", k.place
                           )
                      FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, place)
                      JOIN pg_catalog.pg_attribute AS a
                        ON a.attrelid = c.conrelid
                       AND a.attnum = k.attnum
                  )
                  AND (
                    c.contype <> 'f'
                    OR (
                      EXISTS (
                        SELECT 1
                          FROM pg_catalog.pg_class AS f
                         WHERE f.oid = c.confrelid
                           AND f.relnamespace = 'public'::pg_catalog.regnamespace
                           AND f.relname = r.target
                      )
                      AND r.target_columns = (
                        SELECT pg_catalog.string_agg(a.attname, ' ' ORDER BY k.place)
                          FROM pg_catalog.unnest(c.confkey) WITH ORDINALITY AS k(attnum, place)
                          JOIN pg_catalog.pg_attribute AS a
                            ON a.attrelid = c.confrelid
                           AND a.attnum = k.attnum
                      )
                      AND (
                        SELECT pg_catalog.count(*) FILTER (WHERE g.tgenabled IN ('O', 'A')) = 4
                          FROM pg_catalog.pg_trigger AS g
                         WHERE g.tgconstraint = c.oid
                      )
                    )
                  )
                  AND (
                    c.contype <> 'u'
                    OR EXISTS (
                      SELECT 1
                        FROM pg_catalog.pg_index AS i
                       WHERE i.indexrelid = c.conindid
                         AND i.indisunique
                         AND i.indisvalid
                         AND i.indpred IS NULL
                    )
                  )
             )
           END
         )
    INTO v_rules
    FROM (VALUES
      ('posted_gifts', 'tenant_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gifts', 'legal_entity_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gifts', 'currency', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gifts', 'posted_gifts_legal_entity_currency_fk', 'foreign key',
       'tenant_id legal_entity_id currency', 'legal_entities', 'tenant_id id currency', NULL, false),
      ('posted_gifts', 'posted_gifts_donation_fk', 'foreign key',
       'tenant_id donation_id legal_entity_id amount currency', 'donations', 'tenant_id id legal_entity_id amount currency', NULL, false),
      ('posted_gifts', 'posted_gifts_binding_fk', 'foreign key',
       'tenant_id payment_account_binding_id', 'payment_account_bindings', 'tenant_id id', NULL, false),
      ('posted_gifts', 'posted_gifts_amount_check', 'check', 'amount', NULL, NULL, NULL, false),
      ('posted_gifts', 'posted_gifts_fee_cover_check', 'check',
       'amount fee_cover_amount_cents', NULL, NULL, NULL, false),
      ('posted_gifts', 'posted_gifts_online_intake_check', 'check',
       'donation_id payment_account_binding_id posting_kind recorded_outside_asym staged_gift_id', NULL, NULL, NULL, false),
      ('posted_gifts', 'posted_gifts_source_occurrence_unique', 'unique',
       'tenant_id source_occurrence_key posting_kind', NULL, NULL, NULL, false),
      ('posted_gifts', 'posted_gifts_tenant_donation_unique', 'index',
       'tenant_id donation_id', NULL, NULL, NULL, true),
      ('posted_gifts', 'posted_gifts_tenant_staged_gift_unique', 'index',
       'tenant_id staged_gift_id', NULL, NULL, NULL, true),
      ('posted_gifts', 'posted_gifts_lines_balance', 'trigger',
       NULL, 'posted_gift_lines_balance_check', NULL, 5, false),
      ('posted_gifts', 'posted_gifts_insert_guard', 'trigger', NULL, 'posted_gifts_insert_guard', NULL, 7, false),
      ('posted_gifts', 'posted_gifts_check_disputes', 'trigger',
       'donation_id', 'block_disputed_posting', NULL, 7, false),
      ('posted_gifts', 'posted_gifts_no_mutate', 'always', NULL, 'refuse_posted_fact_mutation', NULL, 27, false),
      ('posted_gifts', 'posted_gifts_no_truncate', 'always', NULL, 'refuse_posted_fact_mutation', NULL, 34, false),
      ('posted_gift_lines', 'tenant_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_lines', 'legal_entity_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_lines', 'currency', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_gift_fk', 'foreign key',
       'tenant_id posted_gift_id legal_entity_id currency', 'posted_gifts', 'tenant_id id legal_entity_id currency', NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_fund_fk', 'foreign key',
       'tenant_id fund_id legal_entity_id is_fee_cover', 'funds', 'tenant_id id legal_entity_id is_reserved_fee_cover', NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_missionary_fk', 'foreign key',
       'tenant_id missionary_id legal_entity_id', 'missionaries', 'tenant_id id legal_entity_id', NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_target_check', 'check',
       'fund_id missionary_id', NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_fee_cover_target_check', 'check',
       'fund_id is_fee_cover missionary_id', NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_amount_check', 'check', 'amount', NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_gift_line_number_key', 'unique',
       'tenant_id posted_gift_id line_number', NULL, NULL, NULL, false),
      ('posted_gift_lines', 'posted_gift_lines_one_fee_cover_idx', 'index',
       'tenant_id posted_gift_id', NULL, NULL, NULL, true),
      ('posted_gift_lines', 'posted_gift_lines_balance', 'trigger',
       NULL, 'posted_gift_lines_balance_check', NULL, 5, false),
      ('posted_gift_lines', 'posted_gift_lines_no_mutate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 27, false),
      ('posted_gift_lines', 'posted_gift_lines_no_truncate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 34, false),
      ('posted_gift_entries', 'tenant_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_entries', 'posted_gift_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_entries', 'legal_entity_id', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_entries', 'currency', 'column', NULL, NULL, NULL, NULL, false),
      ('posted_gift_entries', 'posted_gift_entries_gift_fk', 'foreign key',
       'tenant_id posted_gift_id legal_entity_id currency', 'posted_gifts', 'tenant_id id legal_entity_id currency', NULL, false),
      ('posted_gift_entries', 'posted_gift_entries_line_fk', 'foreign key',
       'tenant_id posted_gift_line_id posted_gift_id legal_entity_id currency', 'posted_gift_lines', 'tenant_id id posted_gift_id legal_entity_id currency', NULL, false),
      ('posted_gift_entries', 'posted_gift_entries_kind_check', 'check', 'entry_kind', NULL, NULL, NULL, true),
      ('posted_gift_entries', 'posted_gift_entries_number_required', 'check', 'entry_number', NULL, NULL, NULL, true),
      ('posted_gift_entries', 'posted_gift_entries_source_unique', 'unique',
       'tenant_id posted_gift_id entry_kind source_key', NULL, NULL, NULL, false),
      ('posted_gift_entries', 'posted_gift_entries_gift_number_key', 'index',
       'tenant_id posted_gift_id entry_number', NULL, NULL, NULL, true),
      ('posted_gift_entries', 'posted_gift_entries_number', 'trigger',
       NULL, 'number_posted_gift_entry', NULL, 7, false),
      ('posted_gift_entries', 'posted_gift_entries_no_mutate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 27, false),
      ('posted_gift_entries', 'posted_gift_entries_no_truncate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 34, false),
      ('posted_gift_successors', 'posted_gift_successors_no_mutate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 27, false),
      ('posted_gift_successors', 'posted_gift_successors_no_truncate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 34, false),
      ('contribution_dating_facts', 'tenant_id', 'column', NULL, NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'posted_gift_id', 'column', NULL, NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'legal_entity_id', 'column', NULL, NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'currency', 'column', NULL, NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_gift_fk', 'foreign key',
       'tenant_id posted_gift_id legal_entity_id currency', 'posted_gifts', 'tenant_id id legal_entity_id currency', NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_supersedes_fk', 'foreign key',
       'tenant_id posted_gift_id supersedes_dating_fact_id', 'contribution_dating_facts', 'tenant_id posted_gift_id id', NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_correction_check', 'check',
       'corrected_by_assignment_id corrected_by_user_id correction_reason revision supersedes_dating_fact_id', NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_evidence_check', 'check',
       'delivery_basis evidence_ref settlement_at', NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_revision_key', 'unique',
       'tenant_id posted_gift_id revision', NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_successor_key', 'unique',
       'tenant_id supersedes_dating_fact_id', NULL, NULL, NULL, false),
      ('contribution_dating_facts', 'contribution_dating_facts_insert_guard', 'trigger',
       NULL, 'contribution_dating_facts_insert_guard', NULL, 7, false),
      ('contribution_dating_facts', 'contribution_dating_facts_no_mutate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 27, false),
      ('contribution_dating_facts', 'contribution_dating_facts_no_truncate', 'always',
       NULL, 'refuse_posted_fact_mutation', NULL, 34, false),
      ('private', 'block_disputed_posting', 'function', NULL,
       '3060b0b3327a90613a5e5eb99b75e63872f8db69c791d378ec490af019b995ff', NULL, NULL, false),
      ('private', 'contribution_dating_facts_insert_guard', 'function', NULL,
       '7b646e3cbbb27b001492b31f48edf9e9047a573b3f32b7f01ffa71f55a708897', NULL, NULL, false),
      ('private', 'number_posted_gift_entry', 'function', NULL,
       '80ec61fb7fd3e13a04c7fa727c3a2990810d9a001899442d34855242b55aa03c', NULL, NULL, false),
      ('private', 'posted_gift_lines_balance_check', 'function', NULL,
       '78ba68b842e25b9fd7be7d31cf17b1cbd69d3e9024eee1fb28f9ee5c9fd0bc71', NULL, NULL, false),
      ('private', 'posted_gifts_insert_guard', 'function', NULL,
       'dcf293b14a83fc032cc2ae83a27fda37fb0225f7e25b7de1d574f00bd0ae14d4', NULL, NULL, false),
      ('private', 'refuse_posted_fact_mutation', 'function', NULL,
       '1eee0a9c376b51e5a74befbfd9f7858d920fccb3fd9de29bbd895d4442f47d23', NULL, NULL, false),
      ('posted_gifts', 'tenant_guard_isolation', 'policy', 'tenant_id', 'current_tenant_id', NULL, NULL, false),
      ('posted_gift_lines', 'tenant_guard_isolation', 'policy', 'tenant_id', 'current_tenant_id', NULL, NULL, false),
      ('posted_gift_entries', 'tenant_guard_isolation', 'policy',
       'tenant_id', 'current_tenant_id', NULL, NULL, false),
      ('contribution_dating_facts', 'tenant_guard_isolation', 'policy',
       'tenant_id', 'current_tenant_id', NULL, NULL, false)
    ) AS r (table_name, rule_name, kind, own_columns, target, target_columns, trigger_type, is_partial)
    LEFT JOIN pg_catalog.pg_class AS t
      ON t.relnamespace = 'public'::pg_catalog.regnamespace
     AND t.relname = r.table_name;

  WITH gifts AS MATERIALIZED (
    SELECT g.id, g.legal_entity_id, g.currency, g.amount, g.fee_cover_amount_cents, g.posted_at
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
  ),
  line_facts AS (
    SELECT g.id AS gift_id,
           l.amount,
           l.is_fee_cover,
           (l.legal_entity_id, l.currency) IS DISTINCT FROM (g.legal_entity_id, g.currency)
             AS is_elsewhere,
           pg_catalog.num_nonnulls(l.fund_id, l.missionary_id) <> 1 AS has_no_single_target,
           (l.fund_id IS NOT NULL AND f.legal_entity_id IS DISTINCT FROM l.legal_entity_id)
             OR (l.missionary_id IS NOT NULL AND m.legal_entity_id IS DISTINCT FROM l.legal_entity_id)
             AS has_foreign_target,
           (l.is_fee_cover AND f.is_reserved_fee_cover IS NOT TRUE)
             OR (NOT l.is_fee_cover AND f.is_reserved_fee_cover IS TRUE)
             AS has_wrong_fee_fund
      FROM gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posted_gift_id = g.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = l.missionary_id
  ),
  line_sums AS (
    SELECT l.gift_id,
           pg_catalog.count(*) AS line_count,
           pg_catalog.sum(l.amount) AS total,
           COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.is_fee_cover), 0) AS fee_total,
           pg_catalog.count(*) FILTER (WHERE l.is_fee_cover) AS fee_count,
           pg_catalog.count(*) FILTER (WHERE l.is_elsewhere) AS elsewhere,
           pg_catalog.count(*) FILTER (WHERE l.has_no_single_target) AS no_single_target,
           pg_catalog.count(*) FILTER (WHERE l.has_foreign_target) AS foreign_target,
           pg_catalog.count(*) FILTER (WHERE l.has_wrong_fee_fund) AS wrong_fee_fund
      FROM line_facts AS l
     GROUP BY l.gift_id
  ),
  gift_facts AS (
    SELECT pg_catalog.count(*) AS gifts,
           COALESCE(pg_catalog.sum(s.line_count), 0) AS lines,
           pg_catalog.max(g.posted_at) AS last_posted_at,
           pg_catalog.count(*) FILTER (
             WHERE (s.total = g.amount
                    AND s.fee_total = g.fee_cover_amount_cents
                    AND s.fee_count <= 1) IS NOT TRUE
           ) AS unbalanced,
           COALESCE(pg_catalog.sum(s.elsewhere), 0) AS elsewhere,
           COALESCE(pg_catalog.sum(s.no_single_target), 0) AS no_single_target,
           COALESCE(pg_catalog.sum(s.foreign_target), 0) AS foreign_target,
           COALESCE(pg_catalog.sum(s.wrong_fee_fund), 0) AS wrong_fee_fund
      FROM gifts AS g
      LEFT JOIN line_sums AS s
        ON s.gift_id = g.id
  ),
  entry_facts AS (
    SELECT pg_catalog.count(*) AS entries,
           pg_catalog.count(*) FILTER (
             WHERE (e.legal_entity_id, e.currency) IS DISTINCT FROM (g.legal_entity_id, g.currency)
                OR (e.posted_gift_line_id IS NOT NULL
                    AND l.posted_gift_id IS DISTINCT FROM e.posted_gift_id)
           ) AS misplaced,
           pg_catalog.count(*) FILTER (
             WHERE (e.entry_kind IN (
                      'correction_delta', 'refund_reversal', 'refund_reinstatement', 'dispute_reversal',
                      'dispute_reinstatement', 'void', 'write_off'
                    )) IS NOT TRUE
           ) AS unknown_kind
      FROM gifts AS g
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = p_tenant_id
       AND e.posted_gift_id = g.id
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.id = e.posted_gift_line_id
  ),
  dating_facts AS (
    SELECT pg_catalog.count(*) AS dating_facts,
           pg_catalog.count(*) FILTER (
             WHERE c.revision <> 1
               AND (b.posted_gift_id = c.posted_gift_id AND b.revision = c.revision - 1) IS NOT TRUE
           ) AS gaps
      FROM gifts AS g
      JOIN public.contribution_dating_facts AS c
        ON c.tenant_id = p_tenant_id
       AND c.posted_gift_id = g.id
      LEFT JOIN public.contribution_dating_facts AS b
        ON b.tenant_id = p_tenant_id
       AND b.id = c.supersedes_dating_fact_id
  )
  SELECT pg_catalog.jsonb_build_object(
           'lines_do_not_add_up', g.unbalanced,
           'line_of_another_entity', g.elsewhere,
           'line_without_one_target', g.no_single_target,
           'target_of_another_entity', g.foreign_target,
           'fee_cover_outside_its_fund', g.wrong_fee_fund,
           'entry_of_another_gift', e.misplaced,
           'entry_of_unknown_kind', e.unknown_kind,
           'dating_revision_gap', d.gaps
         ),
         pg_catalog.jsonb_build_object(
           'gifts', g.gifts,
           'lines', g.lines,
           'entries', e.entries,
           'dating_facts', d.dating_facts
         ),
         g.last_posted_at
    INTO v_rows, v_counts, v_last_posted_at
    FROM gift_facts AS g, entry_facts AS e, dating_facts AS d;

  SELECT COALESCE(pg_catalog.array_agg(f.fault ORDER BY f.fault COLLATE "C"), ARRAY[]::TEXT[])
    INTO v_faults
    FROM (
      SELECT 'rule:' || r.key AS fault
        FROM pg_catalog.jsonb_each(v_rules) AS r
       WHERE r.value <> 'true'::JSONB
      UNION ALL
      SELECT 'rows:' || b.key
        FROM pg_catalog.jsonb_each(v_rows) AS b
       WHERE b.value <> '0'::JSONB
    ) AS f;

  v_attributed := (v_rules ->> 'posted_gifts.tenant_id')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.legal_entity_id')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.currency')::BOOLEAN
    AND (v_rules ->> 'posted_gifts.posted_gifts_legal_entity_currency_fk')::BOOLEAN;
  v_is_sound := pg_catalog.cardinality(v_faults) = 0;

  v_evidence := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'source_family', 'posted_contributions',
      'contract_version', v_version,
      'environment', v_environment,
      'legal_entity_id', p_legal_entity_id,
      'rules', v_rules,
      'rows', v_rows,
      'counts', v_counts,
      'last_posted_at', EXTRACT(EPOCH FROM v_last_posted_at),
      'proved_at', EXTRACT(EPOCH FROM v_proved_at)
    )::TEXT, 'UTF8'
  )), 'hex');

  v_answer := v_counts || pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_is_sound THEN 'ready' ELSE 'fault_found' END,
    'recorded', false,
    'faults', v_faults
  );

  LOOP
    IF v_newest.change_reason = 'contract_withdrawn' THEN
      RETURN v_answer || '{"outcome": "withdrawn"}'::JSONB;
    END IF;

    IF v_newest.environment = v_environment
       AND v_newest.is_enabled = v_is_sound
       AND (
         NOT v_is_sound
         OR (
           v_newest.contract_version = v_version
           AND v_newest.occurrence_types = v_types
           AND v_newest.proved_at > v_proved_at - INTERVAL '7 days'
         )
       ) THEN
      RETURN v_answer;
    END IF;

    v_written := private.record_accounting_source_readiness(
      p_tenant_id, p_legal_entity_id, 'posted_contributions',
      COALESCE(v_newest.revision, 0), v_is_sound, 'contributions', v_version,
      v_attributed, v_types, v_evidence, v_proved_at, v_valid_until,
      CASE
        WHEN NOT v_is_sound THEN 'fault_found'
        WHEN v_newest.is_enabled IS NOT TRUE
          OR v_newest.environment <> v_environment THEN 'contract_certified'
        WHEN v_newest.contract_version <> v_version
          OR v_newest.occurrence_types <> v_types THEN 'contract_changed'
        ELSE 'evidence_renewed'
      END,
      'giving:posted-gifts-contract'
    );

    IF v_written ->> 'outcome' = 'applied' THEN
      RETURN v_answer || '{"recorded": true}'::JSONB;
    END IF;

    IF v_is_sound THEN
      RETURN v_answer;
    END IF;

    SELECT h.*
      INTO v_newest
      FROM private.accounting_source_readiness_changes AS h
     WHERE h.tenant_id = p_tenant_id
       AND h.legal_entity_id = p_legal_entity_id
       AND h.source_family = 'posted_contributions'
     ORDER BY h.revision DESC
     LIMIT 1;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.check_posted_gifts_contract(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.check_posted_gifts_contract(UUID, UUID) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.check_posted_gifts_contract(p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  SELECT e.tenant_id
    INTO v_tenant_id
    FROM public.legal_entities AS e
   WHERE e.id = p_legal_entity_id;

  IF v_tenant_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.check_posted_gifts_contract(v_tenant_id, p_legal_entity_id);
END;
$$;

ALTER FUNCTION public.check_posted_gifts_contract(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_posted_gifts_contract(UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.check_posted_gifts_contract(UUID) TO service_role;

CREATE FUNCTION public.posted_gifts_contract_due(p_limit INTEGER)
RETURNS TABLE (legal_entity_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
  SELECT e.id
    FROM public.legal_entities AS e
    JOIN public.tenants AS t
      ON t.id = e.tenant_id
     AND t.status = 'active'
    LEFT JOIN LATERAL (
      SELECT h.*
        FROM private.accounting_source_readiness_changes AS h
       WHERE h.tenant_id = e.tenant_id
         AND h.legal_entity_id = e.id
         AND h.source_family = 'posted_contributions'
       ORDER BY h.revision DESC
       LIMIT 1
    ) AS r ON TRUE
   WHERE r.change_reason IS DISTINCT FROM 'contract_withdrawn'
     AND (
       r.revision IS NULL
       OR r.environment IS DISTINCT FROM (SELECT private.accounting_environment())
       OR r.contract_version <> 1
       OR r.occurrence_types <> ARRAY['posted_contribution']
       OR NOT r.is_enabled
       OR r.proved_at <= pg_catalog.statement_timestamp() - INTERVAL '9 days'
       OR EXTRACT(HOUR FROM pg_catalog.timezone(
            COALESCE(e.tax_time_zone, 'UTC'), pg_catalog.statement_timestamp()
          )) = 1 + (pg_catalog.hashtextextended(e.id::TEXT, 0) & 3)
     )
   ORDER BY pg_catalog.hashtextextended(
              e.id::TEXT,
              pg_catalog.floor(EXTRACT(EPOCH FROM pg_catalog.statement_timestamp()) / 3600)::BIGINT
            ),
            e.id
   LIMIT LEAST(p_limit, 500);
$$;

ALTER FUNCTION public.posted_gifts_contract_due(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.posted_gifts_contract_due(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.posted_gifts_contract_due(INTEGER) TO service_role;

COMMIT;
