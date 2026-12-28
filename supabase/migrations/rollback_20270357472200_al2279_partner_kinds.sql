-- Roll back AL-2279 before the migrations of AL-570. Documented partner
-- kinds and submission receipts stay in place.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Patch only the fragments owned here so the name normalization can ship independently.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE
  target regprocedure;
  before_parts text[];
  after_parts text[];
  definition text;
  i integer;
BEGIN
  FOR target, before_parts, after_parts IN
    VALUES
      (
        'tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)'::regprocedure,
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
        'private.crm_first_name_agrees(text,text,text,text)'::regprocedure,
        ARRAY[
          $part$(p_type IS NULL OR p_type = 'person')$part$
        ],
        ARRAY[
          $part$coalesce(p_type, 'individual') = 'individual'$part$
        ]
      ),
      (
        'private.find_crm_people(uuid,jsonb)'::regprocedure,
        ARRAY[
          $part$private.crm_match_kind(c.person), private.crm_present_name(c.person)$part$
        ],
        ARRAY[
          $part$(c.person).type, private.crm_present_name(c.person)$part$
        ]
      ),
      (
        'private.check_crm_people(uuid,jsonb)'::regprocedure,
        ARRAY[
          $part$private.crm_match_kind(known.person), private.crm_present_name(known.person)$part$
        ],
        ARRAY[
          $part$(known.person).type, private.crm_present_name(known.person)$part$
        ]
      )
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    FOR i IN 1..pg_catalog.cardinality(before_parts) LOOP
      IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_parts[i])) <> 2 THEN
        RAISE EXCEPTION 'AL-2279: expected exactly one match for % fragment %', target, i;
      END IF;
      definition := pg_catalog.replace(definition, before_parts[i], after_parts[i]);
    END LOOP;
    IF target = 'tenant_guard.add_partner(uuid,uuid,text,text,text,text,text,uuid)'::regprocedure THEN
      SET LOCAL ROLE tenant_guard;
      EXECUTE definition;
      RESET ROLE;
    ELSE
      EXECUTE definition;
    END IF;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMENT ON FUNCTION private.crm_first_name_agrees(text,text,text,text) IS NULL;

DROP FUNCTION private.crm_match_kind(public.donors);
DROP FUNCTION public.missionary_partner_kinds(uuid[]);

COMMIT;
