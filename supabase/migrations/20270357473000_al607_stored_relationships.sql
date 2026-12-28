-- AL-607. Store one directed row per relationship and retain ended assignments.
-- Locks. The new foreign keys and tenant triggers briefly lock their parents.
-- The wider audit vocabulary needs ACCESS EXCLUSIVE but no scan of the event log.
-- Recovery. A retry stops at CREATE FUNCTION (42723). Check for commit with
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
  DELETE FROM public.crm_relationship_types WHERE tenant_id = OLD.id;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.crm_relationship_types_before_tenant_delete() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER tenants_crm_relationship_types_delete BEFORE DELETE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION private.crm_relationship_types_before_tenant_delete();

INSERT INTO public.crm_relationship_types
  (tenant_id, key, forward_label, inverse_label, from_party_kinds, to_party_kinds, role_vocabulary, requires_staff_from)
SELECT t.id, s.* FROM public.tenants t CROSS JOIN private.crm_relationship_type_seed() s;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT t.record_type, k, s, false, false, false, 'internal'
  FROM (VALUES
    ('crm_relationship_types', ARRAY['tenant_id','id','key','forward_label','inverse_label','from_party_kinds',
      'to_party_kinds','role_vocabulary','requires_staff_from','is_system','created_at','updated_at']),
    ('crm_relationships', ARRAY['tenant_id','id','from_party_id','to_party_id','relationship_type_id',
      'relationship_role','staff_from','is_primary','started_at','ended_at','created_at','updated_at'])
  ) AS t(record_type, fields)
 CROSS JOIN unnest(t.fields) k
 CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) s;

COMMIT;
