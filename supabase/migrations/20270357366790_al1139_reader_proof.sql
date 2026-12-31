-- AL-1139: the proof of who takes part in each Support Assignment and who can open it.
--
-- Before Field Accounts start for a Legal Entity and currency, somebody reviews who takes part
-- and who will be able to see each account. The review of that start (D27) refers to this proof
-- and asks again whether it still stands. Two functions, for that caller only:
--
-- 1. private.field_support_reader_proof(tenant, legal entity, currency): counts, and one digest
--    over what people recorded for the Support Assignments with an account in the currency:
--    every association with its end, and every access that a live login has now. No name and no
--    ID leaves the function. The digest follows records alone, so neither a planned end that
--    passes nor the session's time zone changes it.
-- 2. private.field_support_reader_faults(tenant, legal entity, currency, digest): what is wrong
--    with a proof that was reviewed earlier. An empty list means that this proof has no
--    objection. It never means that anything may start.
--
-- Who gets updates and who reviews expenses are left out on purpose: both are optional parts, and
-- an optional part never holds back the start (ADR-0116).
--
-- Both read under the caller's own rights and row security, and write nothing.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind and can run
-- again as it is. A second run after a commit stops at the first function with 42723 and changes
-- nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.field_support_reader_proof(uuid,uuid,text)') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1139-support-updates.md.
-- Down: rollback_20270357366790_al1139_reader_proof.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.field_support_reader_proof(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  OUT support_assignments BIGINT,
  OUT taking_part BIGINT,
  OUT with_access BIGINT,
  OUT nobody_can_open BIGINT,
  OUT proof_sha256 TEXT
)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH cohort AS (
    SELECT a.support_assignment_id AS id
      FROM private.field_accounts AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.currency = p_currency
  ),
  association AS (
    SELECT cohort.id, p.party_id,
           p.starts_at <= pg_catalog.clock_timestamp()
             AND (e.ends_at IS NULL OR e.ends_at > pg_catalog.clock_timestamp()) AS in_force,
           pg_catalog.concat_ws(' ', 'part', p.id,
             EXTRACT(EPOCH FROM p.starts_at), EXTRACT(EPOCH FROM e.ends_at)) AS fact
      FROM cohort
      JOIN private.field_support_participants AS p
        ON p.tenant_id = p_tenant_id
       AND p.support_assignment_id = cohort.id
      LEFT JOIN LATERAL private.field_support_effective_end(p.id) AS e ON TRUE
  ),
  access AS (
    SELECT cohort.id,
           pg_catalog.concat_ws(' ', 'access', g.membership_id,
             EXTRACT(EPOCH FROM g.granted_at)) AS fact
      FROM cohort
      JOIN authz.assignment_support_grants AS g
        ON g.tenant_id = p_tenant_id
       AND g.support_assignment_id = cohort.id
     WHERE cohort.id = ANY (authz.assignment_support_assignments(g.membership_id))
  ),
  fact AS (
    SELECT cohort.id, 'support' AS fact FROM cohort
    UNION ALL
    SELECT association.id, association.fact FROM association
    UNION ALL
    SELECT access.id, access.fact FROM access
  )
  SELECT (SELECT pg_catalog.count(*) FROM cohort),
         (SELECT pg_catalog.count(DISTINCT (association.id, association.party_id))
            FROM association WHERE association.in_force),
         (SELECT pg_catalog.count(*) FROM access),
         (SELECT pg_catalog.count(*)
            FROM cohort
           WHERE NOT EXISTS (SELECT 1 FROM access WHERE access.id = cohort.id)),
         pg_catalog.encode(
           pg_catalog.sha256(
             pg_catalog.convert_to(
               pg_catalog.concat_ws(E'\n', p_tenant_id, p_legal_entity_id, p_currency,
                 (SELECT pg_catalog.string_agg(fact.id || ' ' || fact.fact, E'\n'
                           ORDER BY fact.id, fact.fact COLLATE "C")
                    FROM fact)),
               'UTF8')),
           'hex');
$$;
ALTER FUNCTION private.field_support_reader_proof(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_reader_proof(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_support_reader_proof(UUID, UUID, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.field_support_reader_proof(UUID, UUID, TEXT) IS
  'Who takes part in and who can open the Field Accounts of one Legal Entity and currency, as counts and one digest without a name (AL-1139).';

CREATE FUNCTION private.field_support_reader_faults(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  p_proof_sha256 TEXT
)
RETURNS TEXT[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN proof.proof_sha256 = p_proof_sha256 THEN ARRAY[]::TEXT[]
           ELSE ARRAY['readers_changed']
         END
    FROM private.field_support_reader_proof(p_tenant_id, p_legal_entity_id, p_currency) AS proof;
$$;
ALTER FUNCTION private.field_support_reader_faults(UUID, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_reader_faults(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_support_reader_faults(UUID, UUID, TEXT, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.field_support_reader_faults(UUID, UUID, TEXT, TEXT) IS
  'What is wrong with an earlier proof of who takes part and who has access. An empty list is no objection from this proof and never permission to start (AL-1139).';

COMMIT;
