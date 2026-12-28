-- AL-619. Supabase offers pg_trgm as a trusted extension. The migration
-- role needs CREATE on this database and access to extensions. If creation
-- is refused the transaction stops before changing the search contract.
-- Have the database owner enable pg_trgm in extensions, then retry.
-- Recovery. This transaction can be run again. Check for a completed run with
-- SELECT to_regprocedure('public.search_crm_records(uuid,text,integer)') IS NOT NULL;
-- Down: remove the three indexes first, then rollback_20270357475110_al619_search.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- Use the same alphabet as authz.search_term without indexing a regular
-- expression. Fold sigma, remove joiners after NFC, strip Latin marks only.
CREATE OR REPLACE FUNCTION authz.crm_search_fold(p_value text)
RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER
RETURN CASE WHEN pg_catalog.octet_length(p_value) = pg_catalog.char_length(p_value)
  THEN pg_catalog.lower(p_value COLLATE pg_catalog.pg_c_utf8)
  ELSE pg_catalog.regexp_replace(
    pg_catalog.translate(normalize(pg_catalog.lower(p_value COLLATE pg_catalog.pg_c_utf8), NFC),
      'àáâãäåāăąǎǟǡǻȁȃȧḁạảấầẩẫậắằẳẵặɓḃḅḇçćĉċčḉðďđɗḋḍḏḑḓèéêëēĕėęěɛȅȇȩḕḗḙḛḝẹẻẽếềểễệḟĝğġģǧǵḡĥħȟḣḥḧḩḫẖìíîïĩīĭįıǐȉȋḭḯỉịĵǰķƙǩḱḳḵĺļľłḷḹḻḽḿṁṃñńņňŋǹṅṇṉṋòóôõöøōŏőɔơǒǫǭǿȍȏȫȭȯȱṍṏṑṓọỏốồổỗộớờởỡợṕṗŕŗřȑȓṙṛṝṟśŝşšșṡṣṥṧṩţťŧțṫṭṯṱẗùúûüũūŭůűųưǔǖǘǚǜȕȗṳṵṷṹṻụủứừửữựṽṿŵẁẃẅẇẉẘẋẍýÿŷƴȳẏẙỳỵỷỹźżžẑẓẕς' || U&'\200C\200D',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaabbbbccccccdddddddddeeeeeeeeeeeeeeeeeeeeeeeeeefggggggghhhhhhhhhiiiiiiiiiiiiiiiijjkkkkkkllllllllmmmnnnnnnnnnnooooooooooooooooooooooooooooooooooooopprrrrrrrrrsssssssssstttttttttuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuvvwwwwwwwxxyyyyyyyyyyyzzzzzzσ'),
    '([a-z])[\u0300-\u036f]+', '\1', 'g')
END;

-- A two-character substring has no trigram. Keep adjacent pairs as a
-- second key in the same GIN index, including punctuation and spaces.
CREATE OR REPLACE FUNCTION authz.crm_search_pairs(p_value text)
RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER
RETURN ARRAY(SELECT pg_catalog.substr(p_value,i,2)
               FROM pg_catalog.generate_series(1,pg_catalog.char_length(p_value)-1) i);

-- The record lookup is the sole owner of these two branches. A parsed SQL
-- body records the column dependencies, including the sources of the sort.
CREATE OR REPLACE FUNCTION private.crm_search_candidates(
  p_tenant_id uuid, term text, patterns text[], digits text, p_limit integer
)
RETURNS TABLE (party_id uuid, email_id uuid, phone_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER
BEGIN ATOMIC
  WITH matches AS (
    SELECT p.id, NULL::uuid AS email_id, NULL::uuid AS phone_id,
           shown.name AS value, term AS needle,
           -- Look up the unique donor only for name hits. A hidden name
           -- or contact edit must not reorder two aliases.
           CASE WHEN p.security_level IN ('standard','sensitive')
                THEN GREATEST(p.updated_at, (
                  SELECT d.updated_at FROM public.donors d
                   WHERE (d.tenant_id, d.party_id) = (p.tenant_id, p.id)
                )) END AS touched
      FROM public.parties p
     CROSS JOIN LATERAL (
       SELECT authz.crm_search_fold(authz.staff_party_name(p.display_name, p.public_alias, p.security_level)) AS name
     ) shown
     WHERE p.tenant_id = p_tenant_id
       AND p.merged_into_party_id IS NULL AND p.import_archived_at IS NULL AND p.lifecycle_status <> 'archived'
       AND (p.security_level IN ('standard','sensitive') OR NULLIF(pg_catalog.btrim(p.public_alias), '') IS NOT NULL)
       AND ((pg_catalog.char_length(term) = 2 AND authz.crm_search_pairs(shown.name) @> ARRAY[term])
            OR (pg_catalog.char_length(term) > 2 AND shown.name LIKE ANY(patterns))
            OR (term ~ '^[[:alpha:]]{5,}$' AND shown.name OPERATOR(extensions.%>) term))
    UNION ALL
    SELECT p.id, CASE WHEN field.is_email THEN d.id END, CASE WHEN NOT field.is_email THEN d.id END,
           field.value, field.needle, GREATEST(p.updated_at, d.updated_at)
      FROM public.donors d
      JOIN public.parties p ON (p.tenant_id, p.id) = (d.tenant_id, d.party_id)
     CROSS JOIN LATERAL (
       SELECT authz.crm_search_fold(d.email) AS email,
              pg_catalog.regexp_replace(d.phone, '[^0-9]', '', 'g') AS phone
     ) contact
     CROSS JOIN LATERAL (VALUES (true, contact.email, term), (false, contact.phone, digits)) field(is_email, value, needle)
     WHERE d.tenant_id = p_tenant_id AND p.security_level IN ('standard','sensitive')
       AND p.merged_into_party_id IS NULL AND p.import_archived_at IS NULL AND p.lifecycle_status <> 'archived'
       AND ((pg_catalog.char_length(term) = 2 AND authz.crm_search_pairs(contact.email) @> ARRAY[term])
            OR (pg_catalog.char_length(term) > 2 AND contact.email LIKE patterns[1])
            OR (pg_catalog.char_length(digits) = 2 AND authz.crm_search_pairs(contact.phone) @> ARRAY[digits])
            OR (pg_catalog.char_length(digits) > 2 AND contact.phone LIKE '%' || digits || '%'))
       AND pg_catalog.strpos(field.value, field.needle) > 0
  ), ranked AS (
    SELECT DISTINCT ON (m.id) m.id, m.email_id, m.phone_id, m.touched,
           m.value = m.needle AS exact, pg_catalog.starts_with(m.value, m.needle) AS prefix,
           extensions.similarity(m.value, m.needle) AS score
      FROM matches m
     ORDER BY m.id, exact DESC, prefix DESC, score DESC, m.email_id IS NULL AND m.phone_id IS NULL DESC, m.email_id NULLS LAST
  )
  SELECT r.id, r.email_id, r.phone_id FROM ranked r
   ORDER BY r.exact DESC, r.prefix DESC, r.score DESC, r.touched DESC NULLS LAST, r.id
   LIMIT p_limit;
END;

-- A staff query under RLS cannot push the non-leakproof trigram operators
-- into the scans. Check the assignment before any lookup and return IDs
-- only. Plan for this term, including its literal punctuation and length.
CREATE OR REPLACE FUNCTION authz.crm_search_ids(p_tenant_id uuid, p_term text, p_limit integer)
RETURNS TABLE (party_id uuid, email_id uuid, phone_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 20
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  term text;
  digits text;
  patterns text[];
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_is('staff') IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE
     OR p_limit IS NULL OR p_limit < 1 OR p_term IS NULL OR pg_catalog.char_length(p_term) > 200 THEN
    RETURN;
  END IF;
  term := pg_catalog.regexp_replace(authz.crm_search_fold(p_term), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF pg_catalog.char_length(term) < 2 THEN RETURN; END IF;

  IF term ~ '^[+0-9() ./-]+$' THEN
    digits := pg_catalog.regexp_replace(term, '[^0-9]', '', 'g');
    IF pg_catalog.char_length(digits) < 2 THEN digits := NULL; END IF;
  END IF;
  patterns := ARRAY['%' || pg_catalog.regexp_replace(term, '([\\%_])', '\\\1', 'g') || '%'];
  -- Short transpositions like jhon / john share just one trigram. Probe
  -- adjacent swaps without lowering the threshold for the whole index.
  IF term ~ '^[[:alpha:]]{4,8}$' THEN
    patterns := patterns || ARRAY(
      SELECT '%' || pg_catalog.left(term, i-1) || pg_catalog.substr(term,i+1,1)
             || pg_catalog.substr(term,i,1) || pg_catalog.substr(term,i+2) || '%'
        FROM pg_catalog.generate_series(1,pg_catalog.char_length(term)-1) i
    );
  END IF;
  RETURN QUERY SELECT * FROM private.crm_search_candidates(p_tenant_id, term, patterns, digits, LEAST(p_limit, 50));
END;
$$;

CREATE OR REPLACE FUNCTION public.search_crm_records(p_tenant_id uuid, p_term text, p_limit integer)
RETURNS TABLE (party_id uuid, party_kind text, org_type text, display_name text, donor_id uuid, matched_by text)
LANGUAGE sql STABLE SECURITY INVOKER
BEGIN ATOMIC
  SELECT p.id, p.party_kind, o.org_type,
         authz.staff_party_name(p.display_name, p.public_alias, p.security_level), d.id,
         CASE WHEN hit.email_id IS NOT NULL THEN 'email' WHEN hit.phone_id IS NOT NULL THEN 'phone' ELSE 'name' END
    FROM authz.crm_search_ids(p_tenant_id, p_term, p_limit) WITH ORDINALITY hit
    JOIN public.parties p ON p.tenant_id = p_tenant_id AND p.id = hit.party_id
    LEFT JOIN public.donors d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
    LEFT JOIN public.org_profiles o ON o.tenant_id = p.tenant_id AND o.id = p.id
   WHERE p.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff')) AND (SELECT authz.assignment_holds('admin.crm.manage'))
     AND (COALESCE(hit.email_id,hit.phone_id) IS NULL OR
          (p.security_level IN ('standard','sensitive') AND d.id = COALESCE(hit.email_id,hit.phone_id)))
   ORDER BY hit.ordinality;
END;

REVOKE ALL ON FUNCTION authz.crm_search_pairs(text), authz.crm_search_fold(text), private.crm_search_candidates(uuid,text,text[],text,integer),
  authz.crm_search_ids(uuid,text,integer), public.search_crm_records(uuid,text,integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.crm_search_pairs(text), authz.crm_search_fold(text) TO authenticated, tenant_guard, service_role;
GRANT EXECUTE ON FUNCTION authz.crm_search_ids(uuid,text,integer), public.search_crm_records(uuid,text,integer)
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
