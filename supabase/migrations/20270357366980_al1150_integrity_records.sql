-- AL-1150 (D26, ADR-0115). The records of the account checks (20270357366919) under the
-- schedules of 20270357366973. It needs both files.
--
-- 1. integrity_case: a problem that a check found, with all that was ever said of it. Its period
--    starts when a later check has proved it solved. It stays in use until then, and also while a
--    later case says that the same problem came back, because that one follows it.
-- 2. integrity_work: how far the last check of a Legal Entity and currency got. The next check
--    works it out again without it.
--
-- A case is about the support assignments whose Field Accounts it ever held. When nobody can tell
-- whose a gift or an occurrence is, it is about somebody unknown. A case of a whole Legal Entity
-- and currency names nobody.
--
-- A case points to its gift, its occurrence or its close, so it has to go before them.
--
-- This file maps records only. It adds no schedule, table or right and changes none of theirs.
--
-- Recovery. A second run stops at the INSERT (23505) and changes nothing.
-- SELECT EXISTS (SELECT 1 FROM private.field_records_purposes WHERE purpose = 'integrity_case');
-- Down: rollback_20270357366980_al1150_integrity_records.sql, before a schedule or a decision names
-- one of these kinds only.
-- Grants: docs/security/function-execute-grants/al-1150-field-account-integrity.md.

BEGIN;
SET LOCAL lock_timeout = '5s';

INSERT INTO private.field_records_purposes
  (purpose, family, starts_from, read_capability, tables, refers_to)
VALUES
  ('integrity_case', 'support', 'case_cleared', 'field_accounts.view_integrity',
   ARRAY['private.field_account_integrity_cases', 'private.field_account_integrity_events'],
   ARRAY['activity_log', 'gifts']),
  ('integrity_work', 'working', 'finished', 'field_accounts.view_integrity',
   ARRAY['private.field_account_integrity_checkpoints'], ARRAY['gifts']);

CREATE FUNCTION private.field_records_of_integrity_case(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT s.id::TEXT, s.opened_at, CASE WHEN s.standing = 'cleared' THEN s.changed_at END,
         s.standing <> 'cleared' OR EXISTS (
           SELECT 1 FROM private.field_account_integrity_cases AS n
            WHERE n.tenant_id = s.tenant_id AND n.legal_entity_id = s.legal_entity_id
              AND n.currency = s.currency AND n.cause = s.cause AND n.subject = s.subject
              AND n.previous_recurrence = s.recurrence),
         NULL::TEXT,
         -- By the two primary keys. The tenant is only checked, because a database without
         -- statistics would look up by it and read every event for every case.
         ARRAY(SELECT DISTINCT a.support_assignment_id
                 FROM private.field_account_integrity_events AS e
                CROSS JOIN LATERAL pg_catalog.unnest(e.accounts) AS one (id)
                 JOIN private.field_accounts AS a ON a.id = one.id
                WHERE e.case_id = s.id AND (a.tenant_id = s.tenant_id) IS TRUE),
         CASE WHEN s.accounts IS NULL AND COALESCE(s.posted_gift_id, s.occurrence_id) IS NOT NULL
              THEN ARRAY[NULL]::UUID[] ELSE '{}'::UUID[] END,
         NULL::BIGINT, s.currency, s.cause
    FROM private.field_account_integrity_state AS s
   WHERE s.tenant_id = p_tenant_id AND s.legal_entity_id = p_legal_entity_id;
$$;

CREATE FUNCTION private.field_records_of_integrity_work(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS SETOF private.field_record LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT k.currency, k.attempted_at, NULL::TIMESTAMPTZ, TRUE, NULL::TEXT,
         '{}'::UUID[], '{}'::UUID[], NULL::BIGINT, k.currency, NULL::TEXT
    FROM private.field_account_integrity_checkpoints AS k
   WHERE k.tenant_id = p_tenant_id AND k.legal_entity_id = p_legal_entity_id;
$$;

ALTER FUNCTION private.field_records_of_integrity_case(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.field_records_of_integrity_work(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_records_of_integrity_case(UUID, UUID),
  private.field_records_of_integrity_work(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMIT;
