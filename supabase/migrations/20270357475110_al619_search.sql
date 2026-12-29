-- AL-619. Supabase offers pg_trgm and btree_gin as trusted extensions. The migration
-- role needs CREATE on this database and access to extensions. If creation
-- is refused the transaction stops before changing the search contract.
-- Have the database owner enable pg_trgm and btree_gin in extensions, then retry.
-- Recovery. This transaction can be run again. Check for a completed run with
-- SELECT to_regprocedure('public.search_crm_records(uuid,text,integer,uuid[])') IS NOT NULL;
-- Down: remove the three indexes first, then rollback_20270357475110_al619_search.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS btree_gin WITH SCHEMA extensions;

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
-- key in the same GIN index, including punctuation and spaces. The longer
-- equality key reserves a separate lookup for exact contacts.
CREATE OR REPLACE FUNCTION authz.crm_search_pairs(p_value text)
RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER
RETURN ARRAY['=' || pg_catalog.left(p_value,101)] || ARRAY(SELECT pg_catalog.substr(p_value,i,2)
               FROM pg_catalog.generate_series(1,pg_catalog.char_length(p_value)-1) i);

-- Keep exact names and word starts independently searchable even when a
-- common substring fills the candidate pool. Queries take at most 100 chars.
CREATE OR REPLACE FUNCTION authz.crm_search_name_keys(p_value text)
RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SECURITY INVOKER
RETURN ARRAY(
  SELECT '^' || pg_catalog.left(w.word,i)
    FROM pg_catalog.unnest(ARRAY[p_value] || pg_catalog.regexp_split_to_array(p_value COLLATE pg_catalog.pg_c_utf8, '[^[:alnum:]]+')) w(word)
   CROSS JOIN LATERAL pg_catalog.generate_series(2,LEAST(100,pg_catalog.char_length(w.word))) i
);

-- Each indexed probe contributes at most 128 candidates before scoring,
-- taking active rows first and filling at most 20 spare slots with archives.
-- Equality, word starts and recent IDs do not compete with broad matches.
CREATE OR REPLACE FUNCTION private.crm_search_candidates(
  p_tenant_id uuid, term text, patterns text[], digits text, p_limit integer, p_recent_ids uuid[]
)
RETURNS TABLE (party_id uuid, email_id uuid, phone_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER
BEGIN ATOMIC
  WITH tiers AS MATERIALIZED (
    SELECT * FROM (VALUES (false,128), (true,20)) t(archived,slots) ORDER BY archived
  ), names AS NOT MATERIALIZED (
    SELECT p.id, p.updated_at, p.security_level IN ('standard','sensitive') AS named,
           p.lifecycle_status = 'archived' OR p.import_archived_at IS NOT NULL AS archived,
           authz.crm_search_fold(pg_catalog.left(authz.staff_party_name(p.display_name,p.public_alias,p.security_level),200)) AS label,
           term ~ '^[[:alpha:] ,''’-]+$' AND pg_catalog.char_length(pg_catalog.regexp_replace(term,'[^[:alpha:]]','','g')) >= 5 AS fuzzy
      FROM public.parties p
     WHERE p.tenant_id = p_tenant_id AND p.merged_into_party_id IS NULL
       AND (p.security_level IN ('standard','sensitive') OR NULLIF(pg_catalog.btrim(p.public_alias), '') IS NOT NULL)
  ), contacts AS NOT MATERIALIZED (
    SELECT d.id, d.party_id, GREATEST(p.updated_at,d.updated_at) AS touched, p.archived,
           authz.crm_search_fold(pg_catalog.left(d.email,320)) AS email,
           pg_catalog.regexp_replace(pg_catalog.left(authz.staff_party_phone(d.phone, d.mobile, d.work_phone),60), '[^0-9]', '', 'g') AS phone
      FROM public.donors d
      JOIN LATERAL (SELECT * FROM names n WHERE n.id=d.party_id AND n.named OFFSET 0) p ON true
     WHERE d.tenant_id = p_tenant_id
  ), name_pool AS MATERIALIZED (
    SELECT n.* FROM names n WHERE n.id = ANY(
      ARRAY(SELECT hit.id FROM tiers t CROSS JOIN LATERAL (
        SELECT id FROM names WHERE archived = t.archived AND authz.crm_search_pairs(label) @> ARRAY['=' || term]
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.id FROM tiers t CROSS JOIN LATERAL (
        SELECT id FROM names WHERE archived = t.archived AND authz.crm_search_name_keys(label) @> ARRAY['^' || term]
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.id FROM tiers t CROSS JOIN LATERAL (
        SELECT id FROM names WHERE archived = t.archived AND (
              (pg_catalog.char_length(term) = 2 AND authz.crm_search_pairs(label) @> ARRAY[term])
           OR (pg_catalog.char_length(term) > 2 AND label LIKE ANY(patterns))
           OR (fuzzy AND label OPERATOR(extensions.%>) term))
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.id FROM tiers t CROSS JOIN LATERAL (
        SELECT id FROM names WHERE archived = t.archived AND fuzzy AND term ~ '[ ,''’-]'
          AND authz.crm_search_name_keys(label) @> pg_catalog.string_to_array('^' || pg_catalog.regexp_replace(pg_catalog.btrim(term,' ,''’-'),'[^[:alnum:]]+','|^','g'),'|')
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT id FROM names WHERE named AND id = ANY(p_recent_ids))
    )
  ), contact_pool AS MATERIALIZED (
    SELECT c.* FROM contacts c WHERE c.party_id = ANY(
      ARRAY(SELECT hit.party_id FROM tiers t CROSS JOIN LATERAL (
        SELECT party_id FROM contacts WHERE archived = t.archived AND authz.crm_search_pairs(email) @> ARRAY['=' || term]
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.party_id FROM tiers t CROSS JOIN LATERAL (
        SELECT party_id FROM contacts WHERE archived = t.archived AND digits IS NOT NULL AND authz.crm_search_pairs(phone) @> ARRAY['=' || digits]
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.party_id FROM tiers t CROSS JOIN LATERAL (
        SELECT party_id FROM contacts WHERE archived = t.archived AND (
              (pg_catalog.char_length(term) = 2 AND authz.crm_search_pairs(email) @> ARRAY[term])
           OR (pg_catalog.char_length(term) > 2 AND email LIKE patterns[1]))
        LIMIT t.slots
      ) hit LIMIT 128)
      || ARRAY(SELECT hit.party_id FROM tiers t CROSS JOIN LATERAL (
        SELECT party_id FROM contacts WHERE archived = t.archived AND (
              (pg_catalog.char_length(digits) = 2 AND authz.crm_search_pairs(phone) @> ARRAY[digits])
           OR (pg_catalog.char_length(digits) > 2 AND phone LIKE '%' || digits || '%'))
        LIMIT t.slots
      ) hit LIMIT 128)
      || p_recent_ids
    )
  ), matches AS (
    SELECT n.id, NULL::uuid AS email_id, NULL::uuid AS phone_id,
           n.label AS value, term AS needle, n.archived,
           CASE WHEN n.named THEN pg_catalog.array_position(p_recent_ids,n.id) END AS recent,
           authz.crm_search_name_keys(n.label) @> ARRAY['^' || term] AS name_prefix,
           CASE WHEN n.named THEN GREATEST(n.updated_at, (
             SELECT d.updated_at FROM public.donors d
              WHERE (d.tenant_id,d.party_id) = (p_tenant_id,n.id)
           )) END AS touched
      FROM name_pool n
     WHERE n.label LIKE ANY(patterns) OR (n.fuzzy AND n.label OPERATOR(extensions.%>) term)
    UNION ALL
    SELECT c.party_id, CASE WHEN field.is_email THEN c.id END, CASE WHEN NOT field.is_email THEN c.id END,
           field.value, field.needle, c.archived, pg_catalog.array_position(p_recent_ids,c.party_id), false, c.touched
      FROM contact_pool c
     CROSS JOIN LATERAL (VALUES (true, c.email, term), (false, c.phone, digits)) field(is_email, value, needle)
     WHERE pg_catalog.strpos(field.value, field.needle) > 0
  ), ranked AS (
    SELECT DISTINCT ON (m.id) m.id, m.email_id, m.phone_id, m.recent, m.archived, m.touched,
           m.value, m.needle,
           CASE WHEN m.value = m.needle THEN 0
                WHEN m.name_prefix AND pg_catalog.starts_with(m.value,m.needle) THEN 1
                WHEN m.name_prefix THEN 2
                WHEN pg_catalog.strpos(m.value,m.needle) > 0 THEN 3
                ELSE 4 END AS priority
      FROM matches m
     ORDER BY m.id, priority, m.email_id IS NULL AND m.phone_id IS NULL DESC, m.email_id NULLS LAST
  )
  SELECT r.id, r.email_id, r.phone_id FROM ranked r
   ORDER BY r.recent NULLS LAST, r.archived, r.priority,
            CASE WHEN r.priority = 4 THEN extensions.word_similarity(r.needle, r.value) END DESC NULLS LAST,
            r.touched DESC NULLS LAST, r.id
   LIMIT p_limit;
END;

-- A staff query under RLS cannot push the non-leakproof trigram operators
-- into the scans. Check the assignment before any lookup and return IDs
-- only. Plan for this term, including its literal punctuation and length.
CREATE OR REPLACE FUNCTION authz.crm_search_ids(p_tenant_id uuid, p_term text, p_limit integer, p_recent_ids uuid[] DEFAULT '{}')
RETURNS TABLE (party_id uuid, email_id uuid, phone_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER ROWS 20
SET search_path = ''
SET plan_cache_mode = force_custom_plan
-- Prefer tenant-qualified bitmap probes; the search indexes carry no term statistics so plans do not depend on how common a term is across tenants.
SET enable_indexscan = off
SET enable_seqscan = off
AS $$
DECLARE
  term text;
  digits text;
  patterns text[];
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id IS DISTINCT FROM authz.current_tenant_id()
     OR authz.assignment_is('staff') IS NOT TRUE
     OR authz.assignment_holds('admin.crm.manage') IS NOT TRUE
     OR pg_catalog.cardinality(p_recent_ids) > 20 OR pg_catalog.array_ndims(p_recent_ids) > 1
     OR p_limit IS NULL OR p_limit < 1 OR p_term IS NULL THEN
    RETURN;
  END IF;
  -- Count Unicode code points after the same trim as the list and palette.
  term := pg_catalog.btrim(p_term, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
  IF pg_catalog.char_length(term) > 100 THEN RETURN; END IF;
  term := pg_catalog.regexp_replace(authz.crm_search_fold(term), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  IF pg_catalog.char_length(term) < 2 THEN RETURN; END IF;
  IF pg_catalog.char_length(term) > 2 AND pg_catalog.cardinality(extensions.show_trgm(term)) = 0 THEN RETURN; END IF;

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
  RETURN QUERY SELECT * FROM private.crm_search_candidates(p_tenant_id, term, patterns, digits, LEAST(p_limit, 50), COALESCE(p_recent_ids,'{}'));
END;
$$;

CREATE OR REPLACE FUNCTION public.search_crm_records(p_tenant_id uuid, p_term text, p_limit integer, p_recent_ids uuid[] DEFAULT '{}')
RETURNS TABLE (party_id uuid, party_kind text, org_type text, display_name text, donor_id uuid, worker_id uuid, can_open_list boolean, matched_by text, lifecycle_status text, is_recent boolean)
LANGUAGE sql STABLE SECURITY INVOKER
BEGIN ATOMIC
  SELECT p.id, p.party_kind, o.org_type,
         pg_catalog.left(authz.staff_party_name(p.display_name, p.public_alias, p.security_level),200),
         CASE WHEN p.security_level IN ('standard','sensitive') THEN d.id END,
         CASE WHEN d.id IS NULL OR p.security_level NOT IN ('standard','sensitive') THEN
           (SELECT r.worker_id FROM public.crm_party_rows(p_tenant_id) r WHERE r.party_id = p.id) END,
         p.security_level IN ('standard','sensitive'),
         CASE WHEN hit.email_id IS NOT NULL THEN 'email' WHEN hit.phone_id IS NOT NULL THEN 'phone' ELSE 'name' END,
         CASE WHEN p.import_archived_at IS NOT NULL THEN 'archived' ELSE p.lifecycle_status END,
         p.security_level IN ('standard','sensitive') AND COALESCE(p.id = ANY(p_recent_ids),false)
    FROM authz.crm_search_ids(p_tenant_id, p_term, p_limit, p_recent_ids) WITH ORDINALITY hit
    JOIN public.parties p ON p.tenant_id = p_tenant_id AND p.id = hit.party_id
    LEFT JOIN public.donors d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
    LEFT JOIN public.org_profiles o ON o.tenant_id = p.tenant_id AND o.id = p.id
   WHERE p.tenant_id = (SELECT authz.current_tenant_id())
     AND (SELECT authz.assignment_is('staff')) AND (SELECT authz.assignment_holds('admin.crm.manage'))
     AND (COALESCE(hit.email_id,hit.phone_id) IS NULL OR
          (p.security_level IN ('standard','sensitive') AND d.id = COALESCE(hit.email_id,hit.phone_id)))
   ORDER BY hit.ordinality;
END;

REVOKE ALL ON FUNCTION authz.crm_search_name_keys(text), authz.crm_search_pairs(text), authz.crm_search_fold(text), private.crm_search_candidates(uuid,text,text[],text,integer,uuid[]),
  authz.crm_search_ids(uuid,text,integer,uuid[]), public.search_crm_records(uuid,text,integer,uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION authz.crm_search_name_keys(text), authz.crm_search_pairs(text), authz.crm_search_fold(text) TO authenticated, tenant_guard, service_role;
-- Index maintenance runs as the writer. Both functions read only their arguments and expose no table data.
GRANT EXECUTE ON FUNCTION authz.staff_party_name(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION authz.staff_party_phone(text,text,text) TO tenant_guard, service_role;
GRANT EXECUTE ON FUNCTION authz.crm_search_ids(uuid,text,integer,uuid[]), public.search_crm_records(uuid,text,integer,uuid[])
  TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
