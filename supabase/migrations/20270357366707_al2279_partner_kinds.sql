-- Down: rollback_20270357366707_al2279_partner_kinds.sql
-- Recovery. A second run fails at CREATE FUNCTION public.missionary_partner_kinds.
-- Check SELECT to_regprocedure('public.missionary_partner_kinds(uuid[])').
-- If present, reconcile the ledger. Otherwise retry this transaction.
-- The command digest keeps the submitted word. Only the stored donor type
-- maps Person to Individual for readers from the previous release.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION public.missionary_partner_kinds(p_donor_ids uuid[])
RETURNS TABLE(donor_id uuid, party_kind text, org_type text, legal_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_show_party_kind boolean;
  v_show_org_type boolean;
  v_show_legal_name boolean;
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF pg_catalog.cardinality(p_donor_ids) > 250 THEN
    RAISE EXCEPTION 'Request at most 250 partners.' USING ERRCODE = '22023';
  END IF;

  SELECT
    coalesce(pg_catalog.bool_or(fp.record_type = 'parties' AND fp.field_key = 'party_kind'), false),
    coalesce(pg_catalog.bool_or(fp.record_type = 'org_profiles' AND fp.field_key = 'org_type'), false),
    coalesce(pg_catalog.bool_or(fp.record_type = 'org_profiles' AND fp.field_key = 'legal_name'), false)
    INTO v_show_party_kind, v_show_org_type, v_show_legal_name
    FROM public.field_policies AS fp
   WHERE fp.tenant_id IS NULL
     AND fp.surface = 'missionary'
     AND fp.visible
     AND fp.sensitivity_category NOT IN ('internal', 'care', 'security')
     AND (
       (fp.record_type = 'parties' AND fp.field_key = 'party_kind')
       OR (fp.record_type = 'org_profiles' AND fp.field_key IN ('org_type', 'legal_name'))
     );

  RETURN QUERY
  SELECT d.id,
         CASE WHEN v_show_party_kind THEN p.party_kind END,
         CASE WHEN v_show_org_type THEN o.org_type END,
         CASE WHEN v_show_legal_name THEN o.legal_name END
    FROM public.donors AS d
    JOIN public.parties AS p
      ON p.tenant_id = d.tenant_id AND p.id = d.party_id
    LEFT JOIN public.org_profiles AS o
      ON o.tenant_id = p.tenant_id AND o.id = p.id
   WHERE d.tenant_id = v_tenant_id
     AND d.id = ANY (p_donor_ids)
     AND private.donor_named_to_worker(d, v_worker_id);
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_partner_kinds(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.missionary_partner_kinds(uuid[]) TO authenticated;

-- The fill leaves reversible imports untouched. Until a fact is recorded,
-- exclude creation-time organization evidence from first-name matching only.
CREATE FUNCTION private.crm_match_kind(p_donor public.donors)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
BEGIN ATOMIC
  SELECT coalesce(p.party_kind,
           CASE WHEN private.donor_organization_evidence(p_donor.tenant_id, p_donor.party_id) IS NOT NULL THEN 'org' END)
    FROM public.parties AS p
   WHERE p.tenant_id = p_donor.tenant_id AND p.id = p_donor.party_id;
END;

REVOKE ALL ON FUNCTION private.crm_match_kind(public.donors) FROM PUBLIC, anon, authenticated, service_role;

-- Patch only the fragments owned here so the name normalization can ship independently.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE
  change record;
  definition text;
  i integer;
BEGIN
  FOR change IN
    SELECT * FROM (VALUES
      (
        'tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)',
        ARRAY[
          $part$p_type NOT IN ('Individual', 'Organization', 'Church')$part$,
          $part$      p_type,
      p_frequency,$part$,
          $part$    RETURNING id INTO v_donor_id;$part$
        ],
        ARRAY[
          $part$p_type NOT IN ('Individual', 'Organization', 'Church', 'Person')$part$,
          $part$      CASE WHEN p_type = 'Person' THEN 'Individual' ELSE p_type END,
      p_frequency,$part$,
          $part$    RETURNING id INTO v_donor_id;

    IF p_type = 'Person' THEN
      PERFORM private.record_party_kind(v_ctx.tenant_id, v_party_id, 'person', 'donor_type', NULL, NULL);
    END IF;$part$
        ]
      ),
      (
        'private.crm_first_name_agrees(text,text,text,text)',
        ARRAY[
          $part$coalesce(p_type, 'individual') = 'individual'$part$
        ],
        ARRAY[
          $part$(p_type IS NULL OR p_type = 'person')$part$
        ]
      ),
      (
        'private.find_crm_people(uuid,jsonb)',
        ARRAY[
          $part$(c.person).type, private.crm_present_name(c.person)$part$
        ],
        ARRAY[
          $part$private.crm_match_kind(c.person), private.crm_present_name(c.person)$part$
        ]
      ),
      (
        'private.check_crm_people(uuid,jsonb)',
        ARRAY[
          $part$(known.person).type, private.crm_present_name(known.person)$part$
        ],
        ARRAY[
          $part$private.crm_match_kind(known.person), private.crm_present_name(known.person)$part$
        ]
      )
    ) AS v(target, before_parts, after_parts)
  LOOP
    definition := pg_catalog.pg_get_functiondef(change.target::regprocedure);
    FOR i IN 1..pg_catalog.cardinality(change.before_parts) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, change.before_parts[i])) <> 2 THEN
        RAISE EXCEPTION 'AL-2279: expected exactly one match for % fragment %', change.target, i;
      END IF;
      definition := pg_catalog.replace(definition, change.before_parts[i], change.after_parts[i]);
    END LOOP;
    -- Only its owner may replace a function, and those of tenant_guard have their own.
    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMENT ON FUNCTION private.crm_first_name_agrees(text,text,text,text) IS
  'p_type takes a party kind or NULL from private.crm_match_kind. Only person or NULL can match a first name.';

CREATE OR REPLACE FUNCTION private.crm_person_revision(p_donor public.donors)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      p_donor.party_id, private.crm_present_name(p_donor), p_donor.email, p_donor.phone,
      p_donor.address ->> 'street', p_donor.address ->> 'street2', p_donor.address ->> 'city',
      p_donor.address ->> 'state', p_donor.address ->> 'zip', p_donor.address ->> 'country',
      private.crm_match_kind(p_donor))::text,
    'UTF8')), 'hex');
$$;

UPDATE public.field_policies
   SET sensitivity_category = 'contact'
 WHERE tenant_id IS NULL
   AND (
     (record_type IN ('parties', 'households', 'org_profiles') AND field_key = 'party_kind')
     OR (record_type = 'org_profiles' AND field_key = 'org_type')
   );

UPDATE public.field_policies
   SET visible = true
 WHERE tenant_id IS NULL
   AND surface = 'missionary'
   AND (
     (record_type = 'parties' AND field_key = 'party_kind')
     OR (record_type = 'org_profiles' AND field_key IN ('org_type', 'legal_name'))
   );

COMMIT;
