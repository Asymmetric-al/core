-- Roll back AL-2279 before the migrations of AL-570. Documented partner
-- kinds and submission receipts stay in place.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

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
          $part$p_type NOT IN ('Individual', 'Organization', 'Church', 'Person')$part$,
          $part$      CASE WHEN p_type = 'Person' THEN 'Individual' ELSE p_type END,
      p_frequency,$part$,
          $part$    RETURNING id INTO v_donor_id;

    IF p_type = 'Person' THEN
      PERFORM private.record_party_kind(v_ctx.tenant_id, v_party_id, 'person', 'donor_type', NULL, NULL);
    END IF;$part$
        ],
        ARRAY[
          $part$p_type NOT IN ('Individual', 'Organization', 'Church')$part$,
          $part$      p_type,
      p_frequency,$part$,
          $part$    RETURNING id INTO v_donor_id;$part$
        ]
      ),
      (
        'private.crm_first_name_agrees(text,text,text,text)',
        ARRAY[
          $part$(p_type IS NULL OR p_type = 'person')$part$
        ],
        ARRAY[
          $part$coalesce(p_type, 'individual') = 'individual'$part$
        ]
      ),
      (
        'private.find_crm_people(uuid,jsonb)',
        ARRAY[
          $part$private.crm_match_kind(c.person), private.crm_present_name(c.person)$part$
        ],
        ARRAY[
          $part$(c.person).type, private.crm_present_name(c.person)$part$
        ]
      ),
      (
        'private.check_crm_people(uuid,jsonb)',
        ARRAY[
          $part$private.crm_match_kind(known.person), private.crm_present_name(known.person)$part$
        ],
        ARRAY[
          $part$(known.person).type, private.crm_present_name(known.person)$part$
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

COMMENT ON FUNCTION private.crm_first_name_agrees(text,text,text,text) IS NULL;

CREATE OR REPLACE FUNCTION private.crm_person_revision(p_donor public.donors)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      p_donor.party_id, private.crm_present_name(p_donor), p_donor.email, p_donor.phone,
      p_donor.address ->> 'street', p_donor.address ->> 'street2', p_donor.address ->> 'city',
      p_donor.address ->> 'state', p_donor.address ->> 'zip', p_donor.address ->> 'country')::text,
    'UTF8')), 'hex');
$$;

DROP FUNCTION private.crm_match_kind(public.donors);
DROP FUNCTION public.missionary_partner_kinds(uuid[]);

UPDATE public.field_policies
   SET visible = false
 WHERE tenant_id IS NULL
   AND surface = 'missionary'
   AND (
     (record_type = 'parties' AND field_key = 'party_kind')
     OR (record_type = 'org_profiles' AND field_key IN ('org_type', 'legal_name'))
   );

UPDATE public.field_policies
   SET sensitivity_category = 'internal'
 WHERE tenant_id IS NULL
   AND (
     (record_type IN ('parties', 'households', 'org_profiles') AND field_key = 'party_kind')
     OR (record_type = 'org_profiles' AND field_key = 'org_type')
   );

COMMIT;
