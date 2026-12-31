-- Rollback of 20270357366792_al1161_publication_off.sql. Operator use only; the migration runner
-- never applies it. Run it only while that migration is the newest applied. It stops once a view
-- was ever turned off: the older code would show such an account again, and would let out a
-- notice from before the time it was hidden. Repair forward then. Every other version stays.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_account_publications IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_publications WHERE profile = 'hidden') THEN
    RAISE EXCEPTION 'publication_was_turned_off' USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION private.field_account_publication_faults(UUID, UUID, TEXT);
DROP FUNCTION private.field_account_publication_proof(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('tenant_guard.save_field_account_publication(uuid,uuid,bigint,text,uuid,uuid)', 1,
       $new$     OR (p_profile IN ('activity_only', 'balance_and_activity', 'hidden')) IS NOT TRUE
$new$,
       $old$     OR (p_profile IN ('activity_only', 'balance_and_activity')) IS NOT TRUE
$old$),
      ('tenant_guard.read_own_support_accounts(uuid)', 1,
       $new$  -- database, and no start, entry or amount is inspected for a link.
$new$,
       $old$  -- database and no publication, entry or amount is inspected for a link.
$old$),
      ('tenant_guard.read_own_support_accounts(uuid)', 2,
       $new$       WHERE a.tenant_id = v_ctx.tenant_id AND a.support_assignment_id = ANY (v_allowed)
         AND private.field_account_shown_profile(a.tenant_id, a.legal_entity_id) IS NOT NULL
    ) THEN
$new$,
       $old$       WHERE a.tenant_id = v_ctx.tenant_id AND a.support_assignment_id = ANY (v_allowed)
    ) THEN
$old$),
      ('tenant_guard.read_own_support_accounts(uuid)', 3,
       $new$   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.support_assignment_id = ANY (v_allowed)
     AND private.field_account_shown_profile(a.tenant_id, a.legal_entity_id) IS NOT NULL;
$new$,
       $old$   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.support_assignment_id = ANY (v_allowed);
$old$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 1,
       $new$  v_not_started CONSTANT JSONB := '{"status":"not_started"}';
$new$,
       $old$  v_hidden CONSTANT JSONB := '{"status":"not_started"}';
$old$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 2,
       $new$  v_profile := private.field_account_shown_profile(v_account.tenant_id, v_account.legal_entity_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'support_account_not_found' USING ERRCODE = '42501';
  END IF;
$new$,
       $old$  SELECT p.profile INTO v_profile FROM private.field_account_publications AS p
   WHERE p.tenant_id = v_account.tenant_id AND p.legal_entity_id = v_account.legal_entity_id
   ORDER BY p.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN v_hidden;
  END IF;
$old$),
      ('private.published_support_account(uuid,uuid,timestamptz)', 3,
       $new$  IF v_start.started_at IS NULL OR v_start.started_at > p_as_of THEN
    RETURN v_not_started;
$new$,
       $old$  IF v_start.started_at IS NULL OR v_start.started_at > p_as_of THEN
    RETURN v_hidden;
$old$),
      ('private.field_support_notice_objection(uuid,uuid,uuid,uuid,text)', 1,
       $new$  -- In a statement of its own, so that the next one sees the view that it waited for.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(
      'field_account_publication:' || p_tenant_id::TEXT || ':' || v_event.legal_entity_id::TEXT, 0)
  );

  SELECT pg_catalog.min(p.effective_at)
    INTO v_published_at
$new$,
       $old$  SELECT pg_catalog.min(p.effective_at)
    INTO v_published_at
$old$),
      ('private.field_support_notice_objection(uuid,uuid,uuid,uuid,text)', 2,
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
$new$,
       $old$  IF (v_published_at <= v_event.recorded_at) IS NOT TRUE THEN
    RETURN 'not_published';
  END IF;
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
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

DROP FUNCTION private.field_account_shown_profile(UUID, UUID);

ALTER TABLE private.field_account_publications
  DROP CONSTRAINT field_account_publications_profile_check,
  ADD CONSTRAINT field_account_publications_profile_check
    CHECK (profile IN ('activity_only', 'balance_and_activity'));

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
