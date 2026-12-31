-- AL-1139: who gets updates about a Support Assignment, and whether a waiting one may go out.
--
-- Taking part, access, responsibility and updates are four separate facts. This file adds the
-- fourth. A choice gives no access and no responsibility, and nothing here changes the others.
--
-- 1. private.field_support_update_choices: what finance staff chose for one login and one Support
--    Assignment, as a chain of versions. No row means every update is on (REQ28-F45).
-- 2. read_field_support_updates and save_field_support_updates, for the people who read and manage
--    People and access today. A choice can only be saved for a login with access.
-- 3. private.field_support_notice_offered_since(kind, channel): since when Core offers an update.
--    It answers never for all of them: both message keys are reserved, and Phase 17 owns the day
--    one goes live. Its owner replaces this function, and nothing before that day is caught up.
-- 4. private.field_support_notice_objection(tenant, login, support, event, channel): why a waiting
--    notice must not go out. NULL is no objection from Field Accounts. It never means "send":
--    content, the organization's own limits, delivery and history belong to Phases 6 and 17.
--
-- Core has no sender for these updates and this file adds none, so nobody has EXECUTE on the
-- objection. A sender must ask in the transaction that releases the notice, for one notice at a
-- time. The locks taken here make a withdrawal, a login that ends, a suspended organization and a
-- newer choice wait for that release, or the release wait for them. Access and the choice have to
-- have held without a break since the event was recorded, so a notice from before a gap stays
-- unsent. The organization only has to be active at the release.
--
-- Recovery. The file is one transaction, so a run that fails leaves nothing behind and can run
-- again as it is. A second run after a commit stops at CREATE TABLE with 42P07 and changes
-- nothing. Whether the file has committed:
-- SELECT to_regclass('private.field_support_update_choices') IS NOT NULL;
-- Grants: docs/security/function-execute-grants/al-1139-support-updates.md.
-- Down: rollback_20270357366791_al1139_support_updates.sql, before the first choice only.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.field_support_update_choices (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  support_assignment_id UUID NOT NULL,
  membership_id UUID NOT NULL,
  version BIGINT NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  gift_in_app BOOLEAN NOT NULL,
  gift_email BOOLEAN NOT NULL,
  gift_reversal_in_app BOOLEAN NOT NULL,
  gift_reversal_email BOOLEAN NOT NULL,
  effective_at TIMESTAMPTZ NOT NULL CHECK (pg_catalog.isfinite(effective_at)),
  recorded_by UUID NOT NULL,
  recorded_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, membership_id, support_assignment_id, version),
  UNIQUE (tenant_id, command_id),
  FOREIGN KEY (tenant_id, legal_entity_id, support_assignment_id)
    REFERENCES private.field_support_assignments(tenant_id, legal_entity_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, membership_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by_assignment_id)
    REFERENCES authz.memberships(tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.field_support_update_choices IS
  'Which updates about a Support Assignment a login gets, one row for each choice. It gives no access, and access gives no choice (AL-1139).';

ALTER TABLE private.field_support_update_choices OWNER TO postgres;
ALTER TABLE private.field_support_update_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.field_support_update_choices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.field_support_update_choices
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.field_support_update_choices TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.field_support_update_choices
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER field_support_update_choices_no_mutate
  BEFORE UPDATE OR DELETE ON private.field_support_update_choices
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_update_choices
  ENABLE ALWAYS TRIGGER field_support_update_choices_no_mutate;
CREATE TRIGGER field_support_update_choices_no_truncate
  BEFORE TRUNCATE ON private.field_support_update_choices
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.field_support_update_choices
  ENABLE ALWAYS TRIGGER field_support_update_choices_no_truncate;

CREATE FUNCTION private.field_support_notice_offered_since(p_kind TEXT, p_channel TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::TIMESTAMPTZ;
$$;
ALTER FUNCTION private.field_support_notice_offered_since(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_notice_offered_since(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.field_support_notice_offered_since(TEXT, TEXT) TO tenant_guard;

COMMENT ON FUNCTION private.field_support_notice_offered_since(TEXT, TEXT) IS
  'Since when Core offers one kind of update about a Support Assignment on one channel. NULL is never, which is the answer for all of them today. The owner of the message keys replaces this function when one goes live (AL-1139).';

CREATE FUNCTION private.field_support_notice_objection(
  p_tenant_id UUID,
  p_membership_id UUID,
  p_support_id UUID,
  p_occurrence_id UUID,
  p_channel TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_granted_at TIMESTAMPTZ;
  v_event private.field_account_occurrences;
  v_started_at TIMESTAMPTZ;
  v_published_at TIMESTAMPTZ;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN 'organization_not_active';
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.id = p_membership_id
      FOR SHARE;

  SELECT g.granted_at
    INTO v_granted_at
    FROM authz.assignment_support_grants AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.membership_id = p_membership_id
     AND g.support_assignment_id = p_support_id
     AND g.withdrawn_at IS NULL
     FOR SHARE;

  IF NOT FOUND
     OR (p_support_id = ANY (authz.assignment_support_assignments(p_membership_id))) IS NOT TRUE
     OR ('field_accounts.view_own' = ANY (authz.assignment_capabilities(p_membership_id))) IS NOT TRUE THEN
    RETURN 'no_access';
  END IF;

  SELECT o.*
    INTO v_event
    FROM private.field_account_occurrences AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.id = p_occurrence_id
     AND EXISTS (
       SELECT 1
         FROM private.field_account_entries AS e
         JOIN private.field_accounts AS a
           ON a.tenant_id = e.tenant_id
          AND a.id = e.field_account_id
        WHERE e.tenant_id = o.tenant_id
          AND e.occurrence_id = o.id
          AND e.side = 'account'
          AND a.support_assignment_id = p_support_id
     );

  IF NOT FOUND THEN
    RETURN 'unknown_event';
  END IF;

  IF (v_event.kind IN ('gift', 'gift_reversal') AND p_channel IN ('in_app', 'email')) IS NOT TRUE THEN
    RETURN 'unknown_update';
  END IF;

  IF (private.field_support_notice_offered_since(v_event.kind, p_channel) <= v_event.recorded_at) IS NOT TRUE THEN
    RETURN 'not_offered';
  END IF;

  SELECT s.started_at
    INTO v_started_at
    FROM private.field_accounts_started_at(
           p_tenant_id, v_event.legal_entity_id, v_event.currency) AS s;

  IF (v_started_at <= v_event.recorded_at) IS NOT TRUE THEN
    RETURN 'not_started';
  END IF;

  SELECT pg_catalog.min(p.effective_at)
    INTO v_published_at
    FROM private.field_account_publications AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = v_event.legal_entity_id;

  IF (v_published_at <= v_event.recorded_at) IS NOT TRUE THEN
    RETURN 'not_published';
  END IF;

  IF v_granted_at > v_event.recorded_at THEN
    RETURN 'access_is_newer';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (
        SELECT CASE v_event.kind || ' ' || p_channel
                 WHEN 'gift in_app' THEN c.gift_in_app
                 WHEN 'gift email' THEN c.gift_email
                 WHEN 'gift_reversal in_app' THEN c.gift_reversal_in_app
                 WHEN 'gift_reversal email' THEN c.gift_reversal_email
               END AS chosen,
               pg_catalog.lead(c.effective_at) OVER (ORDER BY c.version) AS replaced_at
          FROM private.field_support_update_choices AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.membership_id = p_membership_id
           AND c.support_assignment_id = p_support_id
      ) AS choice
     WHERE choice.chosen IS NOT TRUE
       AND (choice.replaced_at IS NULL OR choice.replaced_at > v_event.recorded_at)
  ) THEN
    RETURN 'updates_off';
  END IF;

  RETURN NULL;
END;
$$;
ALTER FUNCTION private.field_support_notice_objection(UUID, UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.field_support_notice_objection(UUID, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.field_support_notice_objection(UUID, UUID, UUID, UUID, TEXT) IS
  'Why a waiting notice about one event of a Support Assignment must not go to one login on one channel. Asked in the transaction that releases it, for one notice at a time. NULL is no objection from Field Accounts and never permission to send. Nobody has EXECUTE until Core has a sender (AL-1139).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_field_support_updates(p_tenant_id UUID, p_support_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_now TIMESTAMPTZ;
  v_choices JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view_assignments');
  v_now := pg_catalog.clock_timestamp();

  IF NOT EXISTS (
    SELECT 1
      FROM private.field_support_assignments AS s
     WHERE s.tenant_id = v_ctx.tenant_id
       AND s.id = p_support_id
       AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'membership_id', g.membership_id,
               'version', COALESCE(latest.version, 0),
               'gift_in_app', COALESCE(latest.gift_in_app, TRUE),
               'gift_email', COALESCE(latest.gift_email, TRUE),
               'gift_reversal_in_app', COALESCE(latest.gift_reversal_in_app, TRUE),
               'gift_reversal_email', COALESCE(latest.gift_reversal_email, TRUE),
               'changed_at', latest.effective_at
             )
             ORDER BY g.membership_id
           ),
           '[]'::JSONB
         )
    INTO v_choices
    FROM authz.assignment_support_grants AS g
    LEFT JOIN LATERAL (
      SELECT c.*
        FROM private.field_support_update_choices AS c
       WHERE c.tenant_id = g.tenant_id
         AND c.membership_id = g.membership_id
         AND c.support_assignment_id = g.support_assignment_id
       ORDER BY c.version DESC
       LIMIT 1
    ) AS latest ON TRUE
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.support_assignment_id = p_support_id
     AND g.withdrawn_at IS NULL;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'offered', pg_catalog.jsonb_build_object(
      'gift_in_app',
        (private.field_support_notice_offered_since('gift', 'in_app') <= v_now) IS TRUE,
      'gift_email',
        (private.field_support_notice_offered_since('gift', 'email') <= v_now) IS TRUE,
      'gift_reversal_in_app',
        (private.field_support_notice_offered_since('gift_reversal', 'in_app') <= v_now) IS TRUE,
      'gift_reversal_email',
        (private.field_support_notice_offered_since('gift_reversal', 'email') <= v_now) IS TRUE
    ),
    'choices', v_choices,
    'observed_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_field_support_updates(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_field_support_updates(UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.save_field_support_updates(
  p_tenant_id UUID,
  p_support_id UUID,
  p_membership_id UUID,
  p_expected_version BIGINT,
  p_gift_in_app BOOLEAN,
  p_gift_email BOOLEAN,
  p_gift_reversal_in_app BOOLEAN,
  p_gift_reversal_email BOOLEAN,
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
  v_entity_id UUID;
  v_prior private.field_support_update_choices;
  v_latest private.field_support_update_choices;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.manage_people');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_expected_version BETWEEN 0 AND 9007199254740990) IS NOT TRUE
     OR p_gift_in_app IS NULL
     OR p_gift_email IS NULL
     OR p_gift_reversal_in_app IS NULL
     OR p_gift_reversal_email IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'invalid_support_updates' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'field_accounts.manage_people');

  SELECT s.legal_entity_id
    INTO v_entity_id
    FROM private.field_support_assignments AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.id = p_support_id;

  PERFORM 1
     FROM authz.assignment_legal_entity_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.assignment_id = v_ctx.assignment_id
      AND g.withdrawn_at IS NULL
      AND (g.scope = 'all_legal_entities' OR g.legal_entity_id = v_entity_id)
    ORDER BY g.id
      FOR SHARE;

  IF (v_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = v_ctx.tenant_id
      AND m.id = p_membership_id
      FOR SHARE;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'field_accounts:' || v_ctx.tenant_id::TEXT || ':' || v_entity_id::TEXT, 0)
  );

  SELECT *
    INTO v_latest
    FROM private.field_support_update_choices AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.membership_id = p_membership_id
     AND c.support_assignment_id = p_support_id
   ORDER BY c.version DESC
   LIMIT 1;

  SELECT *
    INTO v_prior
    FROM private.field_support_update_choices AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.command_id = p_command_id;

  IF FOUND THEN
    IF v_prior.recorded_by <> v_ctx.actor_id
       OR v_prior.recorded_by_assignment_id <> v_ctx.assignment_id
       OR v_prior.legal_entity_id <> v_entity_id THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    END IF;

    IF (v_prior.support_assignment_id, v_prior.membership_id, v_prior.version,
        v_prior.gift_in_app, v_prior.gift_email,
        v_prior.gift_reversal_in_app, v_prior.gift_reversal_email)
       IS DISTINCT FROM
       (p_support_id, p_membership_id, p_expected_version + 1,
        p_gift_in_app, p_gift_email,
        p_gift_reversal_in_app, p_gift_reversal_email) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'version', v_prior.version,
      'superseded', v_latest.version > v_prior.version
    );
  END IF;

  PERFORM 1
     FROM authz.assignment_support_grants AS g
    WHERE g.tenant_id = v_ctx.tenant_id
      AND g.membership_id = p_membership_id
      AND g.support_assignment_id = p_support_id
      FOR NO KEY UPDATE;

  IF (p_support_id = ANY (authz.assignment_support_assignments(p_membership_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF COALESCE(v_latest.version, 0) <> p_expected_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_now <= v_latest.effective_at THEN
    RAISE EXCEPTION 'support_updates_clock_unavailable' USING ERRCODE = '40001';
  END IF;

  INSERT INTO private.field_support_update_choices (
    tenant_id, legal_entity_id, support_assignment_id, membership_id, version,
    gift_in_app, gift_email, gift_reversal_in_app, gift_reversal_email,
    effective_at, recorded_by, recorded_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity_id, p_support_id, p_membership_id, p_expected_version + 1,
    p_gift_in_app, p_gift_email, p_gift_reversal_in_app, p_gift_reversal_email,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  )
  ON CONFLICT (tenant_id, command_id) DO NOTHING;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'field_support_updates_changed',
    'field_support_assignment', p_support_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'legal_entity_id', v_entity_id,
      'membership_id', p_membership_id,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id,
      'version', p_expected_version + 1,
      'gift_in_app', p_gift_in_app,
      'gift_email', p_gift_email,
      'gift_reversal_in_app', p_gift_reversal_in_app,
      'gift_reversal_email', p_gift_reversal_email,
      'effective_at', v_now
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'version', p_expected_version + 1, 'superseded', FALSE);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_field_support_updates(p_tenant_id UUID, p_support_id UUID)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_field_support_updates(p_tenant_id, p_support_id);
$$;
ALTER FUNCTION public.read_field_support_updates(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_field_support_updates(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_field_support_updates(UUID, UUID) TO authenticated;

CREATE FUNCTION public.save_field_support_updates(
  p_tenant_id UUID,
  p_support_id UUID,
  p_membership_id UUID,
  p_expected_version BIGINT,
  p_gift_in_app BOOLEAN,
  p_gift_email BOOLEAN,
  p_gift_reversal_in_app BOOLEAN,
  p_gift_reversal_email BOOLEAN,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.save_field_support_updates(
    p_tenant_id, p_support_id, p_membership_id, p_expected_version,
    p_gift_in_app, p_gift_email, p_gift_reversal_in_app, p_gift_reversal_email,
    p_command_id, p_correlation_id
  );
$$;
ALTER FUNCTION public.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_field_support_updates(
  UUID, UUID, UUID, BIGINT, BOOLEAN, BOOLEAN, BOOLEAN, BOOLEAN, UUID, UUID
) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
