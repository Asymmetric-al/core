-- AL-1161 (P21 D9, D19 and D27; ADR-0098, ADR-0108, ADR-0116): finance can turn off what
-- missionaries see, and while it is off nothing says that an account exists.
--
-- 1. private.field_account_publications also takes 'hidden'. It is saved like the other two
--    views, as the next version, so every earlier version stays as it was.
-- 2. private.field_account_shown_profile(tenant, legal entity) is the one rule for the link, the
--    list and the content of an account: the newest committed version decides. NULL is nothing to
--    show, because nobody has chosen a view or the newest one is 'hidden'. The account is then as
--    absent as one without access, whether it has started or not. "Not started" is said only
--    about an account that finance shows.
-- 3. private.field_support_notice_objection holds a notice back for good once the account was
--    hidden at any time since its event, and waits for a view that is being saved. It is still
--    nobody's to ask, and Core still offers no notice.
-- 4. For the review before Field Accounts start (D27), which has to say what missionaries will
--    see and to notice when that changed:
--    private.field_account_publication_proof(tenant, legal entity): the view in force, since
--    when, and one digest over it. Version 0 is no choice yet. Nothing at all is a Legal Entity
--    that isn't in this organization.
--    private.field_account_publication_faults(tenant, legal entity, digest): what is wrong with a
--    proof that was reviewed earlier. An empty list is no objection from this proof and never
--    permission to start. A view that is off, or was never chosen, is no objection: publication
--    is an optional part (ADR-0116).
--
-- A visit takes no lock on the view. One that overlaps a save can still show the view before it. Every visit
-- that begins after the save was confirmed follows the new one.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind and can run
-- again as it is. A second run after a commit stops at the first new function with 42723 and
-- changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.field_account_shown_profile(uuid,uuid)') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1161-publication-off.md.
-- Down: rollback_20270357366792_al1161_publication_off.sql, before a view is turned off only.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.field_account_publications
  DROP CONSTRAINT field_account_publications_profile_check,
  ADD CONSTRAINT field_account_publications_profile_check
    CHECK (profile IN ('activity_only', 'balance_and_activity', 'hidden'));

CREATE FUNCTION private.field_account_shown_profile(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULLIF(p.profile, 'hidden')
    FROM private.field_account_publications AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
   ORDER BY p.version DESC
   LIMIT 1;
$$;
ALTER FUNCTION private.field_account_shown_profile(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_shown_profile(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_shown_profile(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.field_account_shown_profile(UUID, UUID) IS
  'What missionaries with access see of the accounts of a Legal Entity, by the newest committed version. NULL is nothing: no view was chosen, or the newest one is off (AL-1161).';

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
      ('tenant_guard.save_field_account_publication(uuid,uuid,bigint,text,uuid,uuid)', 1,
       $old$     OR (p_profile IN ('activity_only', 'balance_and_activity')) IS NOT TRUE
$old$,
       $new$     OR (p_profile IN ('activity_only', 'balance_and_activity', 'hidden')) IS NOT TRUE
$new$),
      ('tenant_guard.read_own_support_accounts(uuid)', 1,
       $old$  -- database and no publication, entry or amount is inspected for a link.
$old$,
       $new$  -- database, and no start, entry or amount is inspected for a link.
$new$),
      ('tenant_guard.read_own_support_accounts(uuid)', 2,
       $old$       WHERE a.tenant_id = v_ctx.tenant_id AND a.support_assignment_id = ANY (v_allowed)
    ) THEN
$old$,
       $new$       WHERE a.tenant_id = v_ctx.tenant_id AND a.support_assignment_id = ANY (v_allowed)
         AND private.field_account_shown_profile(a.tenant_id, a.legal_entity_id) IS NOT NULL
    ) THEN
$new$),
      ('tenant_guard.read_own_support_accounts(uuid)', 3,
       $old$   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.support_assignment_id = ANY (v_allowed);
$old$,
       $new$   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.support_assignment_id = ANY (v_allowed)
     AND private.field_account_shown_profile(a.tenant_id, a.legal_entity_id) IS NOT NULL;
$new$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 1,
       $old$  v_hidden CONSTANT JSONB := '{"status":"not_started"}';
$old$,
       $new$  v_not_started CONSTANT JSONB := '{"status":"not_started"}';
$new$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 2,
       $old$  SELECT p.profile INTO v_profile FROM private.field_account_publications AS p
   WHERE p.tenant_id = v_account.tenant_id AND p.legal_entity_id = v_account.legal_entity_id
   ORDER BY p.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN v_hidden;
  END IF;
$old$,
       $new$  v_profile := private.field_account_shown_profile(v_account.tenant_id, v_account.legal_entity_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'support_account_not_found' USING ERRCODE = '42501';
  END IF;
$new$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 3,
       $old$  IF v_start.started_at IS NULL OR v_start.started_at > p_as_of THEN
    RETURN v_hidden;
$old$,
       $new$  IF v_start.started_at IS NULL OR v_start.started_at > p_as_of THEN
    RETURN v_not_started;
$new$),
      ('private.field_support_notice_objection(uuid,uuid,uuid,uuid,text)', 1,
       $old$  SELECT pg_catalog.min(p.effective_at)
    INTO v_published_at
$old$,
       $new$  -- In a statement of its own, so that the next one sees the view that it waited for.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'field_account_publication:' || p_tenant_id::TEXT || ':' || v_event.legal_entity_id::TEXT, 0)
  );

  SELECT pg_catalog.min(p.effective_at)
    INTO v_published_at
$new$),
      ('private.field_support_notice_objection(uuid,uuid,uuid,uuid,text)', 2,
       $old$  IF (v_published_at <= v_event.recorded_at) IS NOT TRUE THEN
    RETURN 'not_published';
  END IF;
$old$,
       $new$  IF (v_published_at <= v_event.recorded_at) IS NOT TRUE
     OR EXISTS (
       SELECT 1
         FROM (
           SELECT p.profile,
                  pg_catalog.lead(p.effective_at) OVER (ORDER BY p.version) AS replaced_at
             FROM private.field_account_publications AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.legal_entity_id = v_event.legal_entity_id
         ) AS choice
        WHERE choice.profile = 'hidden'
          AND (choice.replaced_at IS NULL OR choice.replaced_at > v_event.recorded_at)
     ) THEN
    RETURN 'not_published';
  END IF;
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

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.field_account_publication_proof(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  OUT version BIGINT,
  OUT profile TEXT,
  OUT effective_at TIMESTAMPTZ,
  OUT proof_sha256 TEXT
)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(newest.version, 0), newest.profile, newest.effective_at,
         pg_catalog.encode(
           pg_catalog.sha256(
             pg_catalog.convert_to(
               pg_catalog.concat_ws(E'\n', le.tenant_id, le.id, COALESCE(newest.version, 0),
                 newest.profile, EXTRACT(EPOCH FROM newest.effective_at)),
               'UTF8')),
           'hex')
    FROM public.legal_entities AS le
    LEFT JOIN LATERAL (
      SELECT p.version, p.profile, p.effective_at
        FROM private.field_account_publications AS p
       WHERE p.tenant_id = le.tenant_id
         AND p.legal_entity_id = le.id
       ORDER BY p.version DESC
       LIMIT 1
    ) AS newest ON TRUE
   WHERE le.tenant_id = p_tenant_id
     AND le.id = p_legal_entity_id;
$$;
ALTER FUNCTION private.field_account_publication_proof(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_publication_proof(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_publication_proof(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.field_account_publication_proof(UUID, UUID) IS
  'Which view of its Field Accounts a Legal Entity shows missionaries with access, since when, and one digest over it. Version 0 is no choice yet (AL-1161).';

-- VOLATILE and in two statements, so that the proof is read in a snapshot taken after the lock.
CREATE FUNCTION private.field_account_publication_faults(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_proof_sha256 TEXT
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_proof_sha256 TEXT;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'field_account_publication:' || p_tenant_id::TEXT || ':' || p_legal_entity_id::TEXT, 0)
  );

  SELECT proof.proof_sha256
    INTO v_proof_sha256
    FROM private.field_account_publication_proof(p_tenant_id, p_legal_entity_id) AS proof;

  IF v_proof_sha256 = p_proof_sha256 THEN
    RETURN ARRAY[]::TEXT[];
  END IF;

  RETURN ARRAY['publication_changed'];
END;
$$;
ALTER FUNCTION private.field_account_publication_faults(UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_account_publication_faults(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_account_publication_faults(UUID, UUID, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.field_account_publication_faults(UUID, UUID, TEXT) IS
  'What is wrong with an earlier proof of what missionaries see. Asked in the transaction that starts Field Accounts: a view that is being saved comes first, and the next one waits for that transaction. An empty list is no objection from this proof and never permission to start (AL-1161).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
