-- AL-634 (Phase 10, narrowed): who may see a match of an import, and the record of the
-- matches that a person may not see.
--
-- 1. public.sensitive_read_audit, as #634 describes it. It holds identifiers and the time,
--    never a name, an address, a value or a file name. It only grows: UPDATE, DELETE and
--    TRUNCATE are refused for every role, the owner included. Nobody reads it yet: #634
--    gives that to a holder of security_clearance, a right that is not registered.
-- 2. tenant_guard.record_restricted_matches and its public wrapper: the one writer. The
--    organization comes from a stored assignment of the person, and the person from the
--    stored import, whose check that person started with their own token. A list of up to 1,000 is written whole or not at all.
--    The id of a row is made from the organization, the person, the record and the identity
--    of the attempt, so the same attempt is one row, also from two connections at once.
--    A held match is no completed view: its origin 'import.held_match' says so. The writer
--    does not check that a record exists, because its answer would then tell a missing
--    record from a protected one.
-- 3. public.crm_match_sight: which of the given Parties a member of staff may see, and their
--    present contact details. It proves the live staff assignment with admin.crm.manage in
--    the same statement. public.donor_is_restricted_party alone decides who is protected.
--    A protected, missing or merged person and one of another organization are all
--    simply absent from the answer.
-- 4. public.crm_staff_parties: which of the given Parties hold a live staff assignment.
--
-- Only service_role executes the wrapper and the two readers.
--
-- Locks: the foreign key takes SHARE ROW EXCLUSIVE on public.tenants until COMMIT. It waits
-- at most five seconds. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.sensitive_read_audit') IS NOT NULL;
-- Down: rollback_20270357403000_al634_match_sight.sql, only while the table is empty. After
-- the first row, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.sensitive_read_audit (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  actor_profile_id uuid NOT NULL,
  record_ref uuid NOT NULL,
  action text NOT NULL
    CONSTRAINT sensitive_read_audit_action_chk CHECK (action IN ('view', 'export', 'print')),
  reason text,
  origin text NOT NULL,
  at timestamptz NOT NULL DEFAULT pg_catalog.now(),
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE public.sensitive_read_audit OWNER TO postgres;
COMMENT ON TABLE public.sensitive_read_audit IS
  'Who asked for a protected record, and when (AL-634). Identifiers only, append-only, read by nobody yet. tenant_guard grants: INSERT, and SELECT of tenant_id and id, on public.sensitive_read_audit';
CREATE INDEX sensitive_read_audit_actor_idx ON public.sensitive_read_audit (actor_profile_id);
CREATE INDEX sensitive_read_audit_at_idx ON public.sensitive_read_audit (at);

ALTER TABLE public.sensitive_read_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sensitive_read_audit FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sensitive_read_audit
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT INSERT, SELECT (tenant_id, id) ON TABLE public.sensitive_read_audit TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.sensitive_read_audit
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER sensitive_read_audit_no_mutate
  BEFORE UPDATE OR DELETE ON public.sensitive_read_audit
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.sensitive_read_audit ENABLE ALWAYS TRIGGER sensitive_read_audit_no_mutate;

CREATE TRIGGER sensitive_read_audit_no_truncate
  BEFORE TRUNCATE ON public.sensitive_read_audit
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.sensitive_read_audit ENABLE ALWAYS TRIGGER sensitive_read_audit_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'sensitive_read_audit', field.field_key, surfaces.surface, false, false, false,
       field.category::public.field_sensitivity_category
  FROM (VALUES
    ('tenant_id', 'internal'),
    ('id', 'internal'),
    ('actor_profile_id', 'security'),
    ('record_ref', 'security'),
    ('action', 'financial'),
    ('reason', 'care'),
    ('origin', 'security'),
    ('at', 'security')
  ) AS field (field_key, category)
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.record_restricted_matches(
  p_tenant_id uuid,
  p_import_id uuid,
  p_expected_profile_id uuid,
  p_identities text[],
  p_record_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile uuid;
  v_outcomes jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT i.checking_profile_id INTO v_profile
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF v_profile IS NULL OR v_profile IS DISTINCT FROM p_expected_profile_id THEN
    RAISE EXCEPTION 'imports: this person checks no such import' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.cardinality(p_record_ids) BETWEEN 1 AND 1000 IS NOT TRUE
     OR pg_catalog.cardinality(p_identities) IS DISTINCT FROM pg_catalog.cardinality(p_record_ids)
     OR pg_catalog.array_position(p_record_ids, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_identities, NULL) IS NOT NULL
     OR pg_catalog.array_position(p_identities, '') IS NOT NULL THEN
    RAISE EXCEPTION 'imports: the list of matches is not valid' USING ERRCODE = '22023';
  END IF;

  WITH asked AS (
    SELECT given.place, given.record_id,
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
             pg_catalog.jsonb_build_array(p_tenant_id, v_profile, given.record_id, p_identities[given.place])::text,
             'UTF8')), 'hex') AS digest
      FROM pg_catalog.unnest(p_record_ids) WITH ORDINALITY AS given (record_id, place)
  ),
  named AS (
    SELECT asked.place, asked.record_id,
           -- RFC 9562 version 8: a UUID made from a name with SHA-256.
           (pg_catalog.substr(asked.digest, 1, 12) || '8' || pg_catalog.substr(asked.digest, 14, 3)
            || '8' || pg_catalog.substr(asked.digest, 18, 15))::uuid AS id
      FROM asked
  ),
  added AS (
    INSERT INTO public.sensitive_read_audit (tenant_id, id, actor_profile_id, record_ref, action, origin)
    SELECT DISTINCT ON (named.id)
           p_tenant_id, named.id, v_profile, named.record_id, 'view', 'import.held_match'
      FROM named
     ORDER BY named.id
    ON CONFLICT (tenant_id, id) DO NOTHING
    RETURNING id
  ),
  answered AS (
    SELECT named.place,
           added.id IS NOT NULL
             AND pg_catalog.row_number() OVER (PARTITION BY named.id ORDER BY named.place) = 1 AS counted
      FROM named
      LEFT JOIN added ON added.id = named.id
  )
  SELECT pg_catalog.jsonb_agg(
           CASE WHEN answered.counted THEN 'counted' ELSE 'already_counted' END
           ORDER BY answered.place)
    INTO v_outcomes
    FROM answered;

  RETURN pg_catalog.jsonb_build_object('tenant_id', p_tenant_id, 'outcomes', v_outcomes);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])
  TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.record_restricted_matches(
  p_expected_tenant_id uuid,
  p_import_id uuid,
  p_expected_profile_id uuid,
  p_identities text[],
  p_record_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_tenant uuid;
BEGIN
  SELECT p.user_id INTO v_user
    FROM public.profiles AS p
   WHERE p.id = p_expected_profile_id;

  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_expected_tenant_id
     AND m.user_id = v_user;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: this person checks no such import' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.record_restricted_matches(
    v_tenant, p_import_id, p_expected_profile_id, p_identities, p_record_ids);
END;
$$;

ALTER FUNCTION public.record_restricted_matches(uuid, uuid, uuid, text[], uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_restricted_matches(uuid, uuid, uuid, text[], uuid[])
  TO service_role;

CREATE FUNCTION public.crm_match_sight(
  p_tenant_id uuid,
  p_viewer_profile_id uuid,
  p_party_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.cardinality(p_party_ids) <= 1000 IS NOT TRUE THEN
    RAISE EXCEPTION 'crm: ask for at most 1000 people' USING ERRCODE = '22023';
  END IF;

  RETURN (
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'party_id', d.party_id,
             'name', d.name,
             'organization', d.organization,
             'email', d.email,
             'phone', d.phone,
             'address', (
               SELECT coalesce(pg_catalog.jsonb_object_agg(part.key, d.address ->> part.key), '{}'::jsonb)
                 FROM pg_catalog.unnest(
                        ARRAY['street', 'street2', 'city', 'state', 'zip', 'country']) AS part (key)
                WHERE pg_catalog.jsonb_typeof(d.address -> part.key) IN ('string', 'number')
                  AND private.normalize_safety_text(d.address ->> part.key) IS NOT NULL),
             'do_not_contact', d.do_not_contact)), '[]'::jsonb)
      FROM (SELECT DISTINCT given.id FROM pg_catalog.unnest(p_party_ids) AS given (id)) AS asked
      JOIN public.donors AS d
        ON d.tenant_id = p_tenant_id
       AND d.party_id = asked.id
     WHERE (SELECT EXISTS (
              SELECT
                FROM public.profiles AS viewer
                JOIN authz.memberships AS m
                  ON m.user_id = viewer.user_id
                JOIN public.tenants AS t
                  ON t.id = m.tenant_id
               WHERE viewer.id = p_viewer_profile_id
                 AND m.tenant_id = p_tenant_id
                 AND m.role = 'staff'
                 AND m.is_active
                 AND m.revoked_at IS NULL
                 AND t.status = 'active'
                 AND 'admin.crm.manage' = ANY (authz.assignment_capabilities(m.id))))
       AND NOT EXISTS (
             SELECT FROM public.donor_merge_redirects AS merged
              WHERE merged.merged_donor_id = d.id)
       AND public.donor_is_restricted_party(d) IS FALSE);
END;
$$;

ALTER FUNCTION public.crm_match_sight(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_match_sight(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_match_sight(uuid, uuid, uuid[]) TO service_role;

CREATE FUNCTION public.crm_staff_parties(p_tenant_id uuid, p_party_ids uuid[])
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.cardinality(p_party_ids) <= 1000 IS NOT TRUE THEN
    RAISE EXCEPTION 'crm: ask for at most 1000 people' USING ERRCODE = '22023';
  END IF;

  -- One index lookup for each Party. A join would read every account link instead.
  RETURN ARRAY(
    SELECT asked.id
      FROM pg_catalog.unnest(p_party_ids) AS asked (id)
     WHERE (SELECT EXISTS (
              SELECT
                FROM public.account_links AS link
                JOIN authz.memberships AS m
                  ON m.tenant_id = link.tenant_id
                 AND m.user_id = link.user_id
               WHERE link.tenant_id = p_tenant_id
                 AND link.party_id = asked.id
                 AND m.role = 'staff'
                 AND m.is_active
                 AND m.revoked_at IS NULL)));
END;
$$;

ALTER FUNCTION public.crm_staff_parties(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_staff_parties(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.crm_staff_parties(uuid, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
