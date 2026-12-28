-- AL-607. Store one directed row per relationship and retain ended assignments.
-- Locks. The new foreign keys and tenant triggers briefly lock their parents.
-- The wider audit vocabulary needs ACCESS EXCLUSIVE but no scan of the event log.
-- Recovery. A second run stops at CREATE FUNCTION (42723). Check for commit with
--   SELECT to_regclass('public.crm_relationships') IS NOT NULL;
-- Down: rollback_20270357473000_al607_stored_relationships.sql before first use.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.crm_derived_relationship_kinds()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['supports','household_member','org_contact'];
$$;
REVOKE ALL ON FUNCTION private.crm_derived_relationship_kinds() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_derived_relationship_kinds() TO tenant_guard;

CREATE FUNCTION private.crm_relationship_roles_valid(p_roles text[])
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT cardinality(p_roles) > 0 AND array_ndims(p_roles) = 1
     AND NOT EXISTS (SELECT FROM unnest(p_roles) r WHERE r IS NULL OR r !~ '[^[:space:]]');
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_roles_valid(text[]) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TABLE public.crm_relationship_types (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  key text NOT NULL,
  forward_label text NOT NULL,
  inverse_label text NOT NULL,
  from_party_kinds text[] NOT NULL,
  to_party_kinds text[] NOT NULL,
  role_vocabulary text[],
  requires_staff_from boolean NOT NULL DEFAULT false,
  is_system boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_relationship_types_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT crm_relationship_types_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  CONSTRAINT crm_relationship_types_key_unique UNIQUE (tenant_id, key),
  CONSTRAINT crm_relationship_types_staff_unique UNIQUE (tenant_id, id, requires_staff_from),
  CONSTRAINT crm_relationship_types_key_check CHECK (key COLLATE "C" ~ '^[a-z][a-z0-9_]{0,62}$'),
  CONSTRAINT crm_relationship_types_derived_key_check CHECK (key <> ALL (private.crm_derived_relationship_kinds())),
  CONSTRAINT crm_relationship_types_labels_check CHECK (forward_label ~ '[^[:space:]]' AND inverse_label ~ '[^[:space:]]'),
  CONSTRAINT crm_relationship_types_from_check CHECK (cardinality(from_party_kinds) > 0 AND array_ndims(from_party_kinds) = 1
    AND from_party_kinds <@ ARRAY['person','household','org']),
  CONSTRAINT crm_relationship_types_to_check CHECK (cardinality(to_party_kinds) > 0 AND array_ndims(to_party_kinds) = 1
    AND to_party_kinds <@ ARRAY['person','household','org']),
  CONSTRAINT crm_relationship_types_roles_check CHECK (private.crm_relationship_roles_valid(role_vocabulary)),
  CONSTRAINT crm_relationship_types_staff_check CHECK (NOT requires_staff_from OR role_vocabulary IS NOT NULL)
);

CREATE TABLE public.crm_relationships (
  tenant_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  from_party_id uuid NOT NULL,
  to_party_id uuid NOT NULL,
  relationship_type_id uuid NOT NULL,
  relationship_role text,
  staff_from boolean NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_relationships_pkey PRIMARY KEY (tenant_id, id),
  CONSTRAINT crm_relationships_tenant_fk FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE RESTRICT,
  CONSTRAINT crm_relationships_from_fk FOREIGN KEY (tenant_id, from_party_id) REFERENCES public.parties(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT crm_relationships_to_fk FOREIGN KEY (tenant_id, to_party_id) REFERENCES public.parties(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT crm_relationships_type_fk FOREIGN KEY (tenant_id, relationship_type_id, staff_from)
    REFERENCES public.crm_relationship_types(tenant_id, id, requires_staff_from) ON DELETE RESTRICT,
  CONSTRAINT crm_relationships_distinct_check CHECK (from_party_id <> to_party_id),
  CONSTRAINT crm_relationships_dates_check CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT crm_relationships_primary_check CHECK (NOT is_primary OR staff_from),
  CONSTRAINT crm_relationships_staff_role_check CHECK (NOT staff_from OR relationship_role IS NOT NULL)
);
CREATE UNIQUE INDEX crm_relationships_active_pair ON public.crm_relationships
  (tenant_id, relationship_type_id, LEAST(from_party_id, to_party_id), GREATEST(from_party_id, to_party_id))
  WHERE ended_at IS NULL AND NOT staff_from;
CREATE UNIQUE INDEX crm_relationships_active_staff_role ON public.crm_relationships
  (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role)
  WHERE ended_at IS NULL AND staff_from;
CREATE UNIQUE INDEX crm_relationships_one_primary ON public.crm_relationships
  (tenant_id, to_party_id) WHERE ended_at IS NULL AND is_primary;
CREATE INDEX crm_relationships_from_idx ON public.crm_relationships (tenant_id, from_party_id);
CREATE INDEX crm_relationships_to_idx ON public.crm_relationships (tenant_id, to_party_id);

ALTER TABLE public.crm_relationship_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_relationship_types FORCE ROW LEVEL SECURITY;
ALTER TABLE public.crm_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_relationships FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_relationship_types, public.crm_relationships FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON public.crm_relationship_types, public.crm_relationships TO authenticated, tenant_guard;
GRANT INSERT, UPDATE (relationship_role, is_primary, ended_at, updated_at) ON public.crm_relationships TO tenant_guard;
COMMENT ON TABLE public.crm_relationship_types IS
  'Directional labels and eligibility rules. tenant_guard grants: SELECT on public.crm_relationship_types';
COMMENT ON TABLE public.crm_relationships IS
  'Assignment edges confer no permissions. tenant_guard grants: SELECT, INSERT, UPDATE (relationship_role, is_primary, ended_at, updated_at) on public.crm_relationships';
CREATE POLICY crm_relationship_types_staff_select ON public.crm_relationship_types FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY crm_relationships_staff_select ON public.crm_relationships FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY tenant_guard_isolation ON public.crm_relationship_types FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id()) WITH CHECK (tenant_id = tenant_guard.current_tenant_id());
CREATE POLICY tenant_guard_isolation ON public.crm_relationships FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id()) WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE TRIGGER import_person_touch_from_party_id AFTER INSERT OR DELETE OR UPDATE OF from_party_id ON public.crm_relationships
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'from_party_id', 'refuse');
CREATE TRIGGER import_person_touch_to_party_id AFTER INSERT OR DELETE OR UPDATE OF to_party_id ON public.crm_relationships
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'to_party_id', 'refuse');

CREATE FUNCTION private.crm_relationship_type_seed()
RETURNS TABLE (key text, forward_label text, inverse_label text, from_party_kinds text[], to_party_kinds text[],
               role_vocabulary text[], requires_staff_from boolean)
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  VALUES
    ('church_membership', 'Belongs to', 'Has member', '{person}'::text[], '{org}'::text[], '{member,attender}'::text[], false),
    ('sending_church', 'Sent by', 'Sends', '{person}', '{org}', NULL, false),
    ('reports_to', 'Reports to', 'Leads', '{person}', '{person}', '{field_leader,regional_leader}', false),
    ('family', 'Family of', 'Family of', '{person}', '{person}', '{spouse,child,parent,sibling}', false),
    ('board_member', 'Board member of', 'Has board member', '{person}', '{org}', NULL, false),
    ('volunteer', 'Volunteer of', 'Has volunteer', '{person}', '{org}', NULL, false),
    ('staff_assignment', 'Assigned to', 'Assigned staff', '{person}', '{person,household,org}',
     '{donor_rep,regional_rep,church_relations,mobilizer}', true);
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_type_seed() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_relationship_types_after_tenants()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.crm_relationship_types
    (tenant_id, key, forward_label, inverse_label, from_party_kinds, to_party_kinds, role_vocabulary, requires_staff_from)
  SELECT n.id, s.* FROM new_rows n CROSS JOIN private.crm_relationship_type_seed() s;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_types_after_tenants() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER tenants_crm_relationship_types AFTER INSERT ON public.tenants
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION private.crm_relationship_types_after_tenants();

CREATE FUNCTION private.crm_relationship_types_before_tenant_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Replica mode skips the foreign key that protects types with relationship history.
  IF pg_catalog.current_setting('session_replication_role') = 'replica'
     AND EXISTS (SELECT FROM public.crm_relationships WHERE tenant_id = OLD.id) THEN
    RAISE EXCEPTION 'Relationship history exists' USING ERRCODE = '23503', CONSTRAINT = 'crm_relationships_tenant_fk';
  END IF;
  DELETE FROM public.crm_relationship_types WHERE tenant_id = OLD.id;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_types_before_tenant_delete() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER tenants_crm_relationship_types_delete BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.crm_relationship_types_before_tenant_delete();
ALTER TABLE public.tenants ENABLE ALWAYS TRIGGER tenants_crm_relationship_types_delete;

INSERT INTO public.crm_relationship_types
  (tenant_id, key, forward_label, inverse_label, from_party_kinds, to_party_kinds, role_vocabulary, requires_staff_from)
SELECT t.id, s.* FROM public.tenants t CROSS JOIN private.crm_relationship_type_seed() s;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT t.record_type, k, s, false, false, false,
       (CASE k WHEN 'key' THEN 'public' ELSE 'internal' END)::public.field_sensitivity_category
  FROM (VALUES
    ('crm_relationship_types', ARRAY['tenant_id','id','key','forward_label','inverse_label','from_party_kinds',
      'to_party_kinds','role_vocabulary','requires_staff_from','is_system','created_at','updated_at']),
    ('crm_relationships', ARRAY['tenant_id','id','from_party_id','to_party_id','relationship_type_id',
      'relationship_role','staff_from','is_primary','started_at','ended_at','created_at','updated_at'])
  ) AS t(record_type, fields)
 CROSS JOIN unnest(t.fields) k
 CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) s;

-- The previous validated check implies this wider one. Do not scan the audit log under lock.
ALTER TABLE public.crm_audit_events
  DROP CONSTRAINT crm_audit_events_fields_check,
  ADD CONSTRAINT crm_audit_events_fields_check CHECK (
    cardinality(changed_fields) > 0 AND array_ndims(changed_fields) = 1
    AND array_position(changed_fields, NULL) IS NULL
    AND changed_fields <@ ARRAY[
      'first_name','last_name','email','phone','address_street','address_street2','address_city','address_state','address_zip','address_country','body',
      'display_name','party_kind','org_type','legal_name','ein','is_matching_gift_company',
      'household_id','head_party_id','member_party_id','role','include_in_name','include_in_greeting',
      'org_party_id','contact_party_id','started_at','ended_at',
      'relationship_type','from_party_id','to_party_id','relationship_role','is_primary']
  ) NOT VALID;

-- Lock givers and other people first, then workers, then the edge.
CREATE FUNCTION private.crm_relationship_problem(
  p_tenant_id uuid, p_from uuid, p_to uuid, p_type_id uuid, p_role text, p_primary boolean
) RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_type public.crm_relationship_types;
  v_party record;
  v_from text;
  v_to text;
  v_seen integer := 0;
  v_absent boolean := false;
BEGIN
  SELECT * INTO v_type FROM public.crm_relationship_types
   WHERE tenant_id = p_tenant_id AND id = p_type_id;
  IF NOT FOUND THEN RETURN 'unknown_type'; END IF;
  IF p_from = p_to THEN RETURN 'same_party'; END IF;

  FOR v_party IN
    SELECT id, party_kind, merged_into_party_id, import_archived_at, lifecycle_status FROM public.parties p
     WHERE tenant_id = p_tenant_id AND id IN (p_from, p_to)
     ORDER BY EXISTS (SELECT FROM public.missionaries m WHERE m.tenant_id = p.tenant_id AND m.party_id = p.id), p.id
     FOR NO KEY UPDATE OF p
  LOOP
    v_seen := v_seen + 1;
    IF v_party.id = p_from THEN v_from := v_party.party_kind; ELSE v_to := v_party.party_kind; END IF;
    v_absent := v_absent OR v_party.merged_into_party_id IS NOT NULL OR v_party.import_archived_at IS NOT NULL
      OR v_party.lifecycle_status = 'archived';
  END LOOP;
  IF v_seen <> pg_catalog.num_nonnulls(p_from, p_to) THEN RETURN 'unknown_party'; END IF;
  IF v_absent THEN RETURN 'party_not_present'; END IF;
  IF (p_from IS NOT NULL AND v_from IS NULL) OR (p_to IS NOT NULL AND v_to IS NULL) THEN
    RETURN 'kind_not_known';
  END IF;
  IF v_from <> ALL(v_type.from_party_kinds) OR v_to <> ALL(v_type.to_party_kinds) THEN
    RETURN 'kind_not_allowed';
  END IF;

  IF v_type.requires_staff_from AND p_from IS NOT NULL THEN
    IF v_from <> 'person' OR NOT EXISTS (
      SELECT FROM public.account_links l
      JOIN authz.memberships m ON (m.tenant_id, m.user_id) = (l.tenant_id, l.user_id)
       WHERE l.tenant_id = p_tenant_id AND l.party_id = p_from
         AND m.role = 'staff' AND m.is_active AND m.revoked_at IS NULL
    ) THEN RETURN 'not_staff'; END IF;
  END IF;
  IF p_primary IS NULL THEN RETURN NULL; END IF;
  IF p_primary AND NOT v_type.requires_staff_from THEN RETURN 'role_not_allowed'; END IF;
  IF p_role IS NULL AND v_type.role_vocabulary IS NOT NULL THEN RETURN 'role_missing'; END IF;
  IF p_role IS NOT NULL AND (v_type.role_vocabulary IS NULL OR p_role <> ALL(v_type.role_vocabulary)) THEN
    RETURN 'role_not_allowed';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.check_crm_relationship()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_problem text;
  v_from uuid := NEW.from_party_id;
  v_to uuid := NEW.to_party_id;
  v_primary boolean := NEW.is_primary;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.ended_at IS NOT NULL AND
     (NEW.tenant_id, NEW.id, NEW.relationship_type_id, NEW.relationship_role, NEW.staff_from,
      NEW.is_primary, NEW.started_at, NEW.ended_at, NEW.created_at, NEW.updated_at) IS DISTINCT FROM
     (OLD.tenant_id, OLD.id, OLD.relationship_type_id, OLD.relationship_role, OLD.staff_from,
      OLD.is_primary, OLD.started_at, OLD.ended_at, OLD.created_at, OLD.updated_at) THEN
    RAISE EXCEPTION 'Only the parties on an ended relationship can move'
      USING ERRCODE = '23514', CONSTRAINT = 'crm_relationships_ended_history';
  END IF;

  -- A merge keeps the history on the other side. Omit unchanged parties
  -- and omit the primary flag when the recorded role needs no validation.
  IF TG_OP = 'UPDATE' AND (NEW.tenant_id, NEW.relationship_type_id) = (OLD.tenant_id, OLD.relationship_type_id) THEN
    IF NEW.from_party_id = OLD.from_party_id THEN v_from := NULL; END IF;
    IF NEW.to_party_id = OLD.to_party_id THEN v_to := NULL; END IF;
    IF NEW.relationship_role IS NOT DISTINCT FROM OLD.relationship_role THEN v_primary := NULL; END IF;
    IF v_from IS NULL AND v_to IS NULL AND v_primary IS NULL THEN RETURN NULL; END IF;
  END IF;
  v_problem := private.crm_relationship_problem(NEW.tenant_id, v_from, v_to,
                                                NEW.relationship_type_id, NEW.relationship_role, v_primary);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514', CONSTRAINT = 'crm_relationships_eligibility';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.staff_from AND NEW.relationship_role IS DISTINCT FROM OLD.relationship_role THEN
    RAISE EXCEPTION 'End the original staff role first' USING ERRCODE = '23514', CONSTRAINT = 'crm_relationships_staff_history';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.check_crm_relationship() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE CONSTRAINT TRIGGER crm_relationships_eligibility
  AFTER INSERT OR UPDATE OF tenant_id, id, from_party_id, to_party_id, relationship_type_id, relationship_role,
    staff_from, is_primary, started_at, ended_at, created_at, updated_at
  ON public.crm_relationships FOR EACH ROW EXECUTE FUNCTION private.check_crm_relationship();

CREATE FUNCTION private.lock_crm_relationship(p_tenant_id uuid, p_relationship_id uuid)
RETURNS public.crm_relationships LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_edge public.crm_relationships;
BEGIN
  PERFORM p.id FROM public.parties p JOIN public.crm_relationships r
    ON p.tenant_id = r.tenant_id AND p.id IN (r.from_party_id, r.to_party_id)
   WHERE r.tenant_id = p_tenant_id AND r.id = p_relationship_id
     ORDER BY EXISTS (SELECT FROM public.missionaries m WHERE m.tenant_id = p.tenant_id AND m.party_id = p.id), p.id
     FOR NO KEY UPDATE OF p;
  SELECT * INTO v_edge FROM public.crm_relationships
   WHERE tenant_id = p_tenant_id AND id = p_relationship_id FOR UPDATE;
  RETURN v_edge;
END;
$$;

CREATE FUNCTION private.audit_crm_relationship(
  p_tenant_id uuid, p_id uuid, p_actor_profile_id uuid, p_event_id uuid, p_source_surface text,
  p_operation text, p_before jsonb, p_after jsonb
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF p_actor_profile_id IS NULL OR p_event_id IS NULL THEN
    RAISE EXCEPTION 'Missing relationship audit context' USING ERRCODE = '22004';
  END IF;
  WITH event AS (
    INSERT INTO public.crm_audit_events
      (tenant_id, id, actor_profile_id, actor_kind, operation, resource_type, resource_id, source_surface, changed_fields)
    VALUES (p_tenant_id, p_event_id, p_actor_profile_id, 'human', p_operation, 'relationship', p_id, p_source_surface,
            ARRAY(SELECT k FROM pg_catalog.jsonb_object_keys(p_after) k ORDER BY k COLLATE "C"))
    RETURNING 1
  )
  INSERT INTO private.crm_audit_values (tenant_id, event_id, before_snapshot, after_snapshot)
  SELECT p_tenant_id, p_event_id, p_before, p_after FROM event;
END;
$$;

CREATE FUNCTION tenant_guard.add_crm_relationship(
  p_tenant_id uuid, p_type_key text, p_from_party_id uuid, p_to_party_id uuid,
  p_role text, p_is_primary boolean, p_started_at timestamptz,
  p_actor_profile_id uuid, p_event_id uuid, p_source_surface text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_type public.crm_relationship_types;
  v_id uuid;
  v_problem text;
  v_constraint text;
BEGIN
  IF p_type_key = ANY(private.crm_derived_relationship_kinds()) THEN
    RETURN '{"outcome":"derived_kind"}'::jsonb;
  END IF;
  SELECT * INTO v_type FROM public.crm_relationship_types WHERE tenant_id = p_tenant_id AND key = p_type_key;
  IF NOT FOUND THEN RETURN '{"outcome":"unknown_type"}'::jsonb; END IF;
  IF p_from_party_id IS NULL OR p_to_party_id IS NULL THEN RETURN '{"outcome":"unknown_party"}'::jsonb; END IF;
  p_is_primary := coalesce(p_is_primary, false);
  p_started_at := coalesce(p_started_at, pg_catalog.clock_timestamp());
  IF NOT pg_catalog.isfinite(p_started_at) OR p_started_at > pg_catalog.clock_timestamp() THEN
    RETURN '{"outcome":"date_not_accepted"}'::jsonb;
  END IF;
  v_problem := private.crm_relationship_problem(p_tenant_id, p_from_party_id, p_to_party_id, v_type.id, p_role, p_is_primary);
  IF v_problem IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', v_problem); END IF;

  BEGIN
    INSERT INTO public.crm_relationships
      (tenant_id, from_party_id, to_party_id, relationship_type_id, relationship_role, staff_from, is_primary, started_at)
    VALUES (p_tenant_id, p_from_party_id, p_to_party_id, v_type.id, p_role, v_type.requires_staff_from, p_is_primary, p_started_at)
    RETURNING id INTO v_id;
  EXCEPTION
    WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'crm_relationships_one_primary' THEN RETURN '{"outcome":"other_primary"}'::jsonb; END IF;
      IF v_constraint IN ('crm_relationships_active_pair','crm_relationships_active_staff_role') THEN
        RETURN '{"outcome":"already_related"}'::jsonb;
      END IF;
      RAISE;
    WHEN SQLSTATE '55000' THEN
      IF SQLERRM = 'import_person_archived' THEN RETURN '{"outcome":"party_not_present"}'::jsonb; END IF;
      RAISE;
  END;

  PERFORM private.audit_crm_relationship(p_tenant_id, v_id, p_actor_profile_id, p_event_id, p_source_surface,
    'relationship.add', NULL, pg_catalog.jsonb_build_object(
      'relationship_type', p_type_key, 'from_party_id', p_from_party_id, 'to_party_id', p_to_party_id,
      'relationship_role', p_role, 'is_primary', p_is_primary, 'started_at', p_started_at));
  RETURN pg_catalog.jsonb_build_object('outcome', 'added', 'relationshipId', v_id);
END;
$$;

CREATE FUNCTION tenant_guard.end_crm_relationship(
  p_tenant_id uuid, p_relationship_id uuid, p_ended_at timestamptz,
  p_actor_profile_id uuid, p_event_id uuid, p_source_surface text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_edge public.crm_relationships;
BEGIN
  v_edge := private.lock_crm_relationship(p_tenant_id, p_relationship_id);
  IF v_edge.id IS NULL THEN RETURN '{"outcome":"unknown_relationship"}'::jsonb; END IF;
  IF v_edge.ended_at IS NOT NULL THEN RETURN '{"outcome":"already_ended"}'::jsonb; END IF;
  p_ended_at := coalesce(p_ended_at, pg_catalog.clock_timestamp());
  IF NOT pg_catalog.isfinite(p_ended_at) OR p_ended_at > pg_catalog.clock_timestamp() THEN
    RETURN '{"outcome":"date_not_accepted"}'::jsonb;
  END IF;
  IF p_ended_at < v_edge.started_at THEN RETURN '{"outcome":"ends_before_start"}'::jsonb; END IF;
  UPDATE public.crm_relationships SET ended_at = p_ended_at, updated_at = pg_catalog.clock_timestamp()
   WHERE tenant_id = p_tenant_id AND id = p_relationship_id;
  PERFORM private.audit_crm_relationship(p_tenant_id, p_relationship_id, p_actor_profile_id, p_event_id, p_source_surface,
    'relationship.end', '{"ended_at":null}'::jsonb, pg_catalog.jsonb_build_object('ended_at', p_ended_at));
  RETURN pg_catalog.jsonb_build_object('outcome', 'ended', 'relationshipId', p_relationship_id);
END;
$$;

CREATE FUNCTION tenant_guard.change_crm_relationship_role(
  p_tenant_id uuid, p_relationship_id uuid, p_role text, p_is_primary boolean,
  p_actor_profile_id uuid, p_event_id uuid, p_source_surface text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_edge public.crm_relationships;
  v_problem text;
  v_key text;
  v_at timestamptz;
  v_answer jsonb;
  v_constraint text;
  v_before jsonb;
  v_after jsonb;
BEGIN
  v_edge := private.lock_crm_relationship(p_tenant_id, p_relationship_id);
  IF v_edge.id IS NULL THEN RETURN '{"outcome":"unknown_relationship"}'::jsonb; END IF;
  IF v_edge.ended_at IS NOT NULL THEN RETURN '{"outcome":"already_ended"}'::jsonb; END IF;
  p_is_primary := coalesce(p_is_primary, v_edge.is_primary);

  IF v_edge.staff_from AND v_edge.relationship_role IS DISTINCT FROM p_role THEN
    SELECT key INTO v_key FROM public.crm_relationship_types
     WHERE tenant_id = p_tenant_id AND id = v_edge.relationship_type_id;
    v_at := pg_catalog.clock_timestamp();
    -- A refusal of the replacement must undo the end and its audit event too.
    BEGIN
      v_answer := tenant_guard.end_crm_relationship(p_tenant_id, p_relationship_id, v_at,
        p_actor_profile_id, pg_catalog.gen_random_uuid(), p_source_surface);
      IF v_answer ->> 'outcome' <> 'ended' THEN RETURN v_answer; END IF;
      v_answer := tenant_guard.add_crm_relationship(p_tenant_id, v_key, v_edge.from_party_id, v_edge.to_party_id,
        p_role, p_is_primary, v_at, p_actor_profile_id, p_event_id, p_source_surface);
      IF v_answer ->> 'outcome' <> 'added' THEN RAISE SQLSTATE 'P0607'; END IF;
    EXCEPTION WHEN SQLSTATE 'P0607' THEN RETURN v_answer;
    END;
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'previousRelationshipId', p_relationship_id,
                                         'relationshipId', v_answer ->> 'relationshipId');
  END IF;

  IF p_is_primary OR NOT v_edge.is_primary OR v_edge.relationship_role IS DISTINCT FROM p_role THEN
    v_problem := private.crm_relationship_problem(p_tenant_id, v_edge.from_party_id, v_edge.to_party_id,
                                                  v_edge.relationship_type_id, p_role, p_is_primary);
    IF v_problem IS NOT NULL THEN RETURN pg_catalog.jsonb_build_object('outcome', v_problem); END IF;
  END IF;

  IF v_edge.relationship_role IS DISTINCT FROM p_role THEN
    v_before := pg_catalog.jsonb_build_object('relationship_role', v_edge.relationship_role);
    v_after := pg_catalog.jsonb_build_object('relationship_role', p_role);
    UPDATE public.crm_relationships SET relationship_role = p_role, updated_at = pg_catalog.clock_timestamp()
     WHERE tenant_id = p_tenant_id AND id = p_relationship_id;
  ELSIF v_edge.is_primary <> p_is_primary THEN
    v_before := pg_catalog.jsonb_build_object('is_primary', v_edge.is_primary);
    v_after := pg_catalog.jsonb_build_object('is_primary', p_is_primary);
    BEGIN
      UPDATE public.crm_relationships SET is_primary = p_is_primary, updated_at = pg_catalog.clock_timestamp()
       WHERE tenant_id = p_tenant_id AND id = p_relationship_id;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
      IF v_constraint = 'crm_relationships_one_primary' THEN RETURN '{"outcome":"other_primary"}'::jsonb; END IF;
      RAISE;
    END;
  ELSE
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'relationshipId', p_relationship_id);
  END IF;
  PERFORM private.audit_crm_relationship(p_tenant_id, p_relationship_id, p_actor_profile_id, p_event_id, p_source_surface,
    'relationship.change', v_before, v_after);
  RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'relationshipId', p_relationship_id);
END;
$$;

REVOKE ALL ON FUNCTION
  private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean),
  private.lock_crm_relationship(uuid,uuid),
  private.audit_crm_relationship(uuid,uuid,uuid,uuid,text,text,jsonb,jsonb),
  tenant_guard.add_crm_relationship(uuid,text,uuid,uuid,text,boolean,timestamptz,uuid,uuid,text),
  tenant_guard.end_crm_relationship(uuid,uuid,timestamptz,uuid,uuid,text),
  tenant_guard.change_crm_relationship_role(uuid,uuid,text,boolean,uuid,uuid,text)
FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.crm_relationship_problem(uuid,uuid,uuid,uuid,text,boolean),
  private.lock_crm_relationship(uuid,uuid),
  private.audit_crm_relationship(uuid,uuid,uuid,uuid,text,text,jsonb,jsonb),
  tenant_guard.add_crm_relationship(uuid,text,uuid,uuid,text,boolean,timestamptz,uuid,uuid,text),
  tenant_guard.end_crm_relationship(uuid,uuid,timestamptz,uuid,uuid,text),
  tenant_guard.change_crm_relationship_role(uuid,uuid,text,boolean,uuid,uuid,text)
TO tenant_guard;

COMMIT;
