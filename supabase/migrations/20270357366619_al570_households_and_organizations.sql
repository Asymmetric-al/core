-- AL-570. Link a household or organization to its one party, and people to those groups.
-- Locks. VALIDATE takes SHARE UPDATE EXCLUSIVE on parties for the scan. Attaching the
-- completed index takes ACCESS EXCLUSIVE after the scan. The foreign keys and triggers
-- take SHARE ROW EXCLUSIVE on their parents and writers. No data changes on those tables.
-- Recovery. A second run stops at UNIQUE USING INDEX (the index already belongs to the
-- constraint). This file committed if the following check is true:
--   SELECT to_regprocedure('private.fill_party_kinds(uuid,integer)') IS NOT NULL;
-- Down: rollback_20270357366619_al570_households_and_organizations.sql before staff use.
-- See docs/security/party-spine.md for the facts, including why a gift alone proves nothing.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.parties
  VALIDATE CONSTRAINT parties_party_kind_check,
  VALIDATE CONSTRAINT parties_party_kind_source_check,
  VALIDATE CONSTRAINT parties_party_kind_documented_check;

ALTER TABLE public.parties ADD CONSTRAINT parties_tenant_id_id_kind_key
  UNIQUE USING INDEX parties_tenant_id_id_kind_key;

CREATE TABLE public.households (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  party_kind text GENERATED ALWAYS AS ('household'::text) STORED NOT NULL,
  head_party_id uuid,
  head_party_kind text GENERATED ALWAYS AS ('person'::text) STORED NOT NULL,
  include_in_name boolean NOT NULL DEFAULT true,
  include_in_greeting boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT households_party_fk FOREIGN KEY (tenant_id, id, party_kind)
    REFERENCES public.parties (tenant_id, id, party_kind),
  CONSTRAINT households_head_fk FOREIGN KEY (tenant_id, head_party_id, head_party_kind)
    REFERENCES public.parties (tenant_id, id, party_kind)
);
CREATE INDEX households_head_idx ON public.households (tenant_id, head_party_id);

CREATE TABLE public.household_members (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL,
  member_party_id uuid NOT NULL,
  member_party_kind text GENERATED ALWAYS AS ('person'::text) STORED NOT NULL,
  role text,
  include_in_name boolean NOT NULL DEFAULT true,
  include_in_greeting boolean NOT NULL DEFAULT true,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT household_members_role_check CHECK (role IN ('spouse', 'partner', 'child')),
  CONSTRAINT household_members_interval_check CHECK (ended_at IS NULL OR ended_at > started_at),
  CONSTRAINT household_members_household_fk FOREIGN KEY (tenant_id, household_id)
    REFERENCES public.households (tenant_id, id),
  CONSTRAINT household_members_member_fk FOREIGN KEY (tenant_id, member_party_id, member_party_kind)
    REFERENCES public.parties (tenant_id, id, party_kind)
);
CREATE UNIQUE INDEX household_members_one_open_uidx
  ON public.household_members (tenant_id, member_party_id) WHERE ended_at IS NULL;
CREATE INDEX household_members_person_idx ON public.household_members (tenant_id, member_party_id, started_at);
CREATE INDEX household_members_household_idx ON public.household_members (tenant_id, household_id);

CREATE TABLE public.org_profiles (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL,
  party_kind text GENERATED ALWAYS AS ('org'::text) STORED NOT NULL,
  org_type text,
  legal_name text,
  ein text,
  is_matching_gift_company boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT org_profiles_org_type_check
    CHECK (org_type IN ('church', 'school', 'foundation', 'business', 'daf_sponsor', 'partner', 'agency')),
  CONSTRAINT org_profiles_ein_format_check CHECK (ein COLLATE "C" ~ '^[0-9]{9}$'),
  CONSTRAINT org_profiles_party_fk FOREIGN KEY (tenant_id, id, party_kind)
    REFERENCES public.parties (tenant_id, id, party_kind)
);

CREATE TABLE public.org_contacts (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  org_party_id uuid NOT NULL,
  contact_party_id uuid NOT NULL,
  contact_party_kind text GENERATED ALWAYS AS ('person'::text) STORED NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT org_contacts_interval_check CHECK (ended_at IS NULL OR ended_at > started_at),
  CONSTRAINT org_contacts_org_fk FOREIGN KEY (tenant_id, org_party_id)
    REFERENCES public.org_profiles (tenant_id, id),
  CONSTRAINT org_contacts_contact_fk FOREIGN KEY (tenant_id, contact_party_id, contact_party_kind)
    REFERENCES public.parties (tenant_id, id, party_kind)
);
CREATE UNIQUE INDEX org_contacts_one_open_uidx
  ON public.org_contacts (tenant_id, org_party_id, contact_party_id) WHERE ended_at IS NULL;
CREATE INDEX org_contacts_org_idx ON public.org_contacts (tenant_id, org_party_id);
CREATE INDEX org_contacts_contact_idx ON public.org_contacts (tenant_id, contact_party_id);

-- Donors whose type or party changed after creation cannot supply donor-type
-- evidence to private.fill_party_kinds.
CREATE TABLE private.party_kind_donor_exclusions (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  donor_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, donor_id),
  CONSTRAINT party_kind_donor_exclusions_donor_fk FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id) ON DELETE CASCADE
);

REVOKE ALL ON private.party_kind_donor_exclusions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER TABLE private.party_kind_donor_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.party_kind_donor_exclusions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.households, public.household_members, public.org_profiles, public.org_contacts
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT ON public.households, public.household_members, public.org_profiles, public.org_contacts
  TO authenticated;

ALTER TABLE public.households ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.households FORCE ROW LEVEL SECURITY;
CREATE POLICY households_staff_select ON public.households
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY tenant_guard_isolation ON public.households
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

ALTER TABLE public.household_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.household_members FORCE ROW LEVEL SECURITY;
CREATE POLICY household_members_staff_select ON public.household_members
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY tenant_guard_isolation ON public.household_members
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

ALTER TABLE public.org_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY org_profiles_staff_select ON public.org_profiles
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY tenant_guard_isolation ON public.org_profiles
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

ALTER TABLE public.org_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_contacts FORCE ROW LEVEL SECURITY;
CREATE POLICY org_contacts_staff_select ON public.org_contacts
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()));
CREATE POLICY tenant_guard_isolation ON public.org_contacts
  FOR ALL TO tenant_guard
  USING (tenant_id = tenant_guard.current_tenant_id())
  WITH CHECK (tenant_id = tenant_guard.current_tenant_id());

CREATE FUNCTION private.household_members_no_overlap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Household membership writes require READ COMMITTED.' USING ERRCODE = '25001';
  END IF;

  -- Leave a bad interval to the named check, before constructing a range.
  IF NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(NEW.tenant_id::text), pg_catalog.hashtext(NEW.member_party_id::text)
  );
  IF EXISTS (
    SELECT FROM public.household_members m
     WHERE m.tenant_id = NEW.tenant_id AND m.member_party_id = NEW.member_party_id
       AND (TG_OP = 'INSERT' OR (m.tenant_id, m.id) <> (OLD.tenant_id, OLD.id))
       AND tstzrange(m.started_at, m.ended_at, '[)') && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'Household memberships overlap.' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER household_members_no_overlap
  BEFORE INSERT OR UPDATE ON public.household_members
  FOR EACH ROW EXECUTE FUNCTION private.household_members_no_overlap();

-- A fresh import creates its own profile before it creates the reversible binding.
-- A later use of a party records that use, including either end of a contact.
CREATE TRIGGER import_person_touch_id AFTER INSERT OR DELETE OR UPDATE OF id ON public.households
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'id', 'refuse');
CREATE TRIGGER import_person_touch_head_party_id AFTER INSERT OR DELETE OR UPDATE OF head_party_id ON public.households
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'head_party_id', 'refuse');
CREATE TRIGGER import_person_touch_member_party_id AFTER INSERT OR DELETE OR UPDATE OF member_party_id ON public.household_members
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'member_party_id', 'refuse');
CREATE TRIGGER import_person_touch_id AFTER INSERT OR DELETE OR UPDATE OF id ON public.org_profiles
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'id', 'latch');
CREATE TRIGGER import_person_touch_org_party_id AFTER INSERT OR DELETE OR UPDATE OF org_party_id ON public.org_contacts
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'org_party_id', 'refuse');
CREATE TRIGGER import_person_touch_contact_party_id AFTER INSERT OR DELETE OR UPDATE OF contact_party_id ON public.org_contacts
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'contact_party_id', 'refuse');

CREATE TRIGGER import_person_touch_self AFTER UPDATE OR DELETE ON public.org_profiles
  FOR EACH ROW EXECUTE FUNCTION private.import_person_touch('party', 'id', 'self');

CREATE FUNCTION private.record_party_kind(
  p_tenant_id uuid, p_party_id uuid, p_kind text, p_source text, p_org_type text, p_legal_name text
) RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_kind text;
BEGIN
  SELECT p.party_kind INTO STRICT v_kind
    FROM public.parties p
   WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id
     FOR UPDATE;

  IF v_kind IS NOT NULL THEN
    RETURN v_kind;
  END IF;

  UPDATE public.parties
     SET party_kind = p_kind, party_kind_source = p_source
   WHERE tenant_id = p_tenant_id AND id = p_party_id;
  IF p_kind = 'org' THEN
    INSERT INTO public.org_profiles (tenant_id, id, org_type, legal_name)
    VALUES (p_tenant_id, p_party_id, p_org_type, NULLIF(btrim(p_legal_name), ''));
  END IF;
  RETURN p_kind;
END;
$$;

CREATE FUNCTION private.record_worker_party_kind()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF private.record_party_kind(NEW.tenant_id, NEW.party_id, 'person', 'ministry', NULL, NULL) <> 'person' THEN
    RAISE EXCEPTION 'A worker must be a person.' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE FUNCTION private.record_donor_party_kind()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_type text := lower(btrim(NEW.type));
  v_kind text;
BEGIN
  -- An existing party cannot become a household. A gift with no new fact
  -- therefore needs only the foreign key's lock.
  IF TG_OP = 'INSERT' OR NEW.party_id IS DISTINCT FROM OLD.party_id THEN
    SELECT p.party_kind INTO v_kind FROM public.parties p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.party_id;
    IF v_kind = 'household' THEN
      RAISE EXCEPTION 'A household cannot be a donor.' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.party_id IS DISTINCT FROM OLD.party_id
       OR lower(btrim(NEW.type)) IS DISTINCT FROM lower(btrim(OLD.type)) THEN
      INSERT INTO private.party_kind_donor_exclusions (tenant_id, donor_id)
      VALUES (NEW.tenant_id, NEW.id)
      ON CONFLICT (tenant_id, donor_id) DO NOTHING;
    END IF;
    RETURN NULL;
  END IF;

  IF v_kind IS NOT NULL THEN
    RETURN NULL;
  END IF;

  IF v_type IN ('church', 'foundation', 'organization') THEN
    -- A worker may predate the fill. Give the ministry assignment the same
    -- precedence here so that the donor can be saved on either side of it.
    IF EXISTS (
      SELECT FROM public.missionaries m WHERE (m.tenant_id, m.party_id) = (NEW.tenant_id, NEW.party_id)
    ) THEN
      PERFORM private.record_party_kind(NEW.tenant_id, NEW.party_id, 'person', 'ministry', NULL, NULL);
      RETURN NULL;
    END IF;

    PERFORM private.record_party_kind(
      NEW.tenant_id, NEW.party_id, 'org',
      CASE WHEN NEW.import_batch_id IS NULL THEN 'donor_type' ELSE 'import' END,
      NULLIF(v_type, 'organization'), NEW.organization
    );
  END IF;
  RETURN NULL;
END;
$$;

-- WP13 originally omitted donors.type, and donors.type is mutable. Only the
-- exact sealed row supplies creation-time import evidence, even after use.
CREATE FUNCTION private.import_donor_type(p_binding private.import_bindings)
RETURNS text
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT r.payload ->> 'type'
    FROM private.import_rows r
    JOIN public.donors d ON (d.tenant_id, d.import_batch_id) = (r.tenant_id, r.batch_id)
   WHERE (r.tenant_id, r.batch_id, r.row_no) =
         ((p_binding).tenant_id, (p_binding).batch_id, (p_binding).row_no)
     AND (d.id, d.party_id) = ((p_binding).target_id, (p_binding).party_id)
     AND r.kind = 'donor' AND r.code IS NULL
     AND r.external_id = (p_binding).external_id AND r.row_hash = (p_binding).row_hash
     AND r.payload ->> 'source' = (p_binding).source
     AND r.payload ->> 'id' = d.id::text
     AND r.payload ->> 'type' IN ('individual', 'church', 'foundation', 'organization')
   LIMIT 1;
$$;

CREATE FUNCTION private.record_import_party_kind()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- Record the fact before the binding exists so the write cannot mark it used.
  IF private.import_donor_type(NEW) = 'individual' THEN
    PERFORM private.record_party_kind(NEW.tenant_id, NEW.party_id, 'person', 'import', NULL, NULL);
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER missionaries_record_party_kind
  AFTER INSERT OR UPDATE OF party_id ON public.missionaries
  FOR EACH ROW EXECUTE FUNCTION private.record_worker_party_kind();
CREATE TRIGGER donors_record_party_kind
  AFTER INSERT OR UPDATE OF party_id, type ON public.donors
  FOR EACH ROW EXECUTE FUNCTION private.record_donor_party_kind();
CREATE TRIGGER import_bindings_record_party_kind
  BEFORE INSERT ON private.import_bindings
  FOR EACH ROW WHEN (NEW.kind = 'donor') EXECUTE FUNCTION private.record_import_party_kind();

CREATE FUNCTION private.fill_party_kinds(p_after uuid, p_limit integer)
RETURNS TABLE(last_id uuid, rows_read integer, filled integer, skipped integer, refused integer)
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  r record;
  v_kind text;
  v_source text;
  v_org_type text;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Batch size must be between 1 and 1000.' USING ERRCODE = '22023';
  END IF;
  rows_read := 0;
  filled := 0;
  skipped := 0;
  refused := 0;

  -- Lock in cursor order and recheck the null kind after a competing fill.
  -- Workers win even when an old donor record on the same party contradicts them.
  FOR r IN
    SELECT p.id, p.tenant_id, m.id IS NOT NULL AS worker,
           (SELECT CASE WHEN pg_catalog.starts_with(c.identity, 'import/') THEN 'import' ELSE 'staff' END
              FROM public.crm_person_receipts c
             WHERE (c.tenant_id, c.party_id) = (p.tenant_id, p.id)
             ORDER BY c.created_at, c.identity COLLATE "C" LIMIT 1) AS receipt_source,
           lower(btrim(d.type)) AS donor_type, d.import_batch_id, d.organization,
           (SELECT private.import_donor_type(b)
              FROM private.import_bindings b
             WHERE (b.tenant_id, b.party_id, b.batch_id, b.target_id) =
                   (p.tenant_id, p.id, d.import_batch_id, d.id)
               AND b.kind = 'donor'
             ORDER BY b.row_no LIMIT 1) AS import_type,
           EXISTS (
             SELECT FROM private.party_kind_donor_exclusions e
              WHERE (e.tenant_id, e.donor_id) = (p.tenant_id, d.id)
           ) AS donor_excluded
      FROM public.parties p
      LEFT JOIN public.missionaries m ON (m.tenant_id, m.party_id) = (p.tenant_id, p.id)
      LEFT JOIN public.donors d ON (d.tenant_id, d.party_id) = (p.tenant_id, p.id)
     WHERE p.party_kind IS NULL AND (p_after IS NULL OR p.id > p_after)
     ORDER BY p.id LIMIT p_limit FOR UPDATE OF p
  LOOP
    last_id := r.id;
    rows_read := rows_read + 1;
    IF EXISTS (
      SELECT FROM private.import_bindings b
       WHERE b.tenant_id = r.tenant_id AND b.party_id = r.id
         AND b.touched_at IS NULL AND b.archived_at IS NULL
    ) THEN
      skipped := skipped + 1;
      CONTINUE;
    END IF;

    IF r.worker THEN
      v_kind := 'person';
      v_source := 'ministry';
      v_org_type := NULL;
    ELSIF r.receipt_source IS NOT NULL THEN
      v_kind := 'person';
      v_source := r.receipt_source;
      v_org_type := NULL;
    ELSIF r.import_batch_id IS NOT NULL THEN
      IF r.import_type IN ('church', 'foundation', 'organization') THEN
        v_kind := 'org';
        v_source := 'import';
        v_org_type := NULLIF(r.import_type, 'organization');
      ELSIF r.import_type = 'individual' THEN
        v_kind := 'person';
        v_source := 'import';
        v_org_type := NULL;
      ELSE
        CONTINUE;
      END IF;
    ELSIF NOT r.donor_excluded AND r.donor_type IN ('church', 'foundation', 'organization') THEN
      v_kind := 'org';
      v_source := 'donor_type';
      v_org_type := NULLIF(r.donor_type, 'organization');
    ELSE
      CONTINUE;
    END IF;

    BEGIN
      PERFORM private.record_party_kind(
        r.tenant_id, r.id, v_kind, v_source, v_org_type, r.organization
      );
    EXCEPTION WHEN check_violation THEN
      refused := refused + 1;
      CONTINUE;
    END;
    filled := filled + 1;
  END LOOP;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION
  private.household_members_no_overlap(),
  private.record_party_kind(uuid, uuid, text, text, text, text),
  private.record_worker_party_kind(),
  private.record_donor_party_kind(),
  private.import_donor_type(private.import_bindings),
  private.record_import_party_kind(),
  private.fill_party_kinds(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT t.record_type, k, s, false, false, false,
       (CASE k WHEN 'role' THEN 'security' WHEN 'legal_name' THEN 'contact'
               WHEN 'ein' THEN 'financial' ELSE 'internal' END)::public.field_sensitivity_category
  FROM (VALUES
    ('households', ARRAY['tenant_id','id','party_kind','head_party_id','head_party_kind',
      'include_in_name','include_in_greeting','created_at','updated_at']),
    ('household_members', ARRAY['tenant_id','id','household_id','member_party_id','member_party_kind',
      'role','include_in_name','include_in_greeting','started_at','ended_at','created_at','updated_at']),
    ('org_profiles', ARRAY['tenant_id','id','party_kind','org_type','legal_name','ein',
      'is_matching_gift_company','created_at','updated_at']),
    ('org_contacts', ARRAY['tenant_id','id','org_party_id','contact_party_id','contact_party_kind',
      'started_at','ended_at','created_at','updated_at'])
  ) AS t(record_type, fields)
 CROSS JOIN unnest(t.fields) k
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) s
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

COMMIT;
