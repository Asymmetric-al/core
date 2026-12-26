-- EXPAND-EXCEPTION: The REVOKE statements clear the default grants of the table and functions this file creates. issue=AL-2569
-- AL-2569, live half (Phase 4; O47, O95). Finds a person who is already in the CRM for the rows of a
-- People import, says what a row would change, and files a possible duplicate. No page, route or
-- job calls it yet.
--
-- 1. private.crm_first_name_agrees is the one rule for a first name. The CRM keeps one name for a
--    person and no first name, and an import never splits a combined name (Q10). So the first name
--    agrees only when the CRM's name is the row's first and last name, or the row's first name and
--    exactly one more word, or, for a row without a last name, the row's first name alone. Before
--    that both lose invisible signs, extra spaces and capitals and are normalized (NFKC). Everything
--    else differs, and a person decides. A record that is no individual always differs.
-- 2. private.crm_person_revision is the one revision of a person: a digest of the fields an import
--    may name, and of nothing else. A gift changes donors.updated_at and no revision.
-- 3. private.find_crm_people finds by e-mail address, never by name alone. A record that was merged
--    away answers with its last survivor. An archived person is found like anybody else, as in the
--    CRM's list and page. A protected person is found like anybody else too: the import holds the row.
-- 4. private.crm_somebody_agrees_now asks 3 again for the command that adds a person. It holds a lock
--    on the organization and the address until the end of the transaction, so that of two commands
--    that ask, the second one sees the person of the first.
-- 5. private.check_crm_people says what a row would change. A person has one e-mail address, one
--    phone number and one address here: a value that is there stays, and an empty one is filled.
-- 6. private.crm_duplicate_filings: what was answered for one identity, once, with the import's ID.
--    private.file_crm_duplicate writes public.donor_merge_candidates. It never merges, and it never
--    changes or repeats a pair that staff decided. Core has no household record, so nothing is filed
--    as likely spouses today.
-- 7. Worker entries for the server (service_role), each with a public wrapper that takes the
--    organization from a stored row: the dispatch request of the check or the import, the first
--    record, or the first duplicate.
--
-- The answers name records of the CRM and never say why. The server shows a record only after its
-- owner said that this person may see it.
--
-- Lock order: the filings of the organization, then the pair, as private.record_claim_merge_candidate.
-- crm_somebody_agrees_now takes its lock before the Party and the donor.
--
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on public.donor_merge_candidates while it
-- builds a unique key on the organization and the ID, which the new table refers to. That table
-- holds one row for each open or decided pair and is small. The other foreign key takes SHARE ROW
-- EXCLUSIVE on public.tenants. All until COMMIT; each lock waits at most five seconds.
--
-- Recovery. A second run stops at ADD CONSTRAINT (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('private.crm_duplicate_filings') IS NOT NULL;
-- Down: rollback_20270357404000_al2569_live_matching.sql, only while nothing was filed. After the
-- first filing, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.donor_merge_candidates
  ADD CONSTRAINT donor_merge_candidates_tenant_id_id_key UNIQUE (tenant_id, id);

CREATE TABLE private.crm_duplicate_filings (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  identity text NOT NULL CHECK (pg_catalog.char_length(identity) BETWEEN 1 AND 200),
  import_id uuid NOT NULL,
  candidate_id uuid,
  duplicate_kind text CHECK (duplicate_kind IN ('possible_duplicate', 'likely_spouses')),
  other_party_id uuid,
  filed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (tenant_id, identity),
  CONSTRAINT crm_duplicate_filings_candidate_fkey
    FOREIGN KEY (tenant_id, candidate_id)
    REFERENCES public.donor_merge_candidates (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT crm_duplicate_filings_whole_check
    CHECK (pg_catalog.num_nonnulls(candidate_id, duplicate_kind, other_party_id) IN (0, 3))
);

CREATE INDEX crm_duplicate_filings_candidate_idx
  ON private.crm_duplicate_filings (tenant_id, candidate_id) WHERE candidate_id IS NOT NULL;

COMMENT ON TABLE private.crm_duplicate_filings IS
  'What was filed as a possible duplicate for one identity of an import (AL-2569, O95). Written only by private.file_crm_duplicate. An answer without a candidate means there was nothing to file.';

ALTER TABLE private.crm_duplicate_filings ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.crm_duplicate_filings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.crm_duplicate_filings FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.crm_folded_text(p_value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.lower(pg_catalog.normalize(private.normalize_safety_text(p_value), 'NFKC'));
$$;

CREATE FUNCTION private.crm_first_name_agrees(
  p_type text,
  p_name text,
  p_first_name text,
  p_last_name text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(
    coalesce(p_type, 'individual') = 'individual'
    AND (known.name = known.first || ' ' || known.last
         OR (known.last IS NULL AND known.name = known.first)
         OR (pg_catalog.starts_with(known.name, known.first || ' ')
             AND pg_catalog.strpos(
                   pg_catalog.substr(known.name, pg_catalog.char_length(known.first) + 2), ' ') = 0)),
    false)
    FROM (SELECT private.crm_folded_text(p_name) AS name,
                 private.crm_folded_text(p_first_name) AS first,
                 private.crm_folded_text(p_last_name) AS last) AS known;
$$;

CREATE FUNCTION private.crm_person_revision(p_donor public.donors)
RETURNS text
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      p_donor.party_id, p_donor.name, p_donor.email, p_donor.phone,
      p_donor.address ->> 'street', p_donor.address ->> 'street2', p_donor.address ->> 'city',
      p_donor.address ->> 'state', p_donor.address ->> 'zip', p_donor.address ->> 'country')::text,
    'UTF8')), 'hex');
$$;

ALTER FUNCTION private.crm_folded_text(text) OWNER TO postgres;
ALTER FUNCTION private.crm_first_name_agrees(text, text, text, text) OWNER TO postgres;
ALTER FUNCTION private.crm_person_revision(public.donors) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_folded_text(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.crm_first_name_agrees(text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.crm_person_revision(public.donors)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.require_entered_crm(p_tenant_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'crm: the transaction did not enter this organization' USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER FUNCTION private.require_entered_crm(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.require_entered_crm(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.crm_surviving_donor(p_tenant_id uuid, p_donor_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_survivor uuid;
BEGIN
  WITH RECURSIVE chain (id) AS (
    SELECT p_donor_id
    UNION
    SELECT m.surviving_donor_id
      FROM chain AS c
      JOIN public.donor_merge_redirects AS m
        ON m.tenant_id = p_tenant_id AND m.merged_donor_id = c.id
  )
  SELECT c.id
    INTO v_survivor
    FROM chain AS c
   WHERE NOT EXISTS (
     SELECT FROM public.donor_merge_redirects AS m
      WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = c.id);

  IF v_survivor IS NULL THEN
    RAISE EXCEPTION 'crm: the merges of a record have no last survivor' USING ERRCODE = 'P0001';
  END IF;

  RETURN v_survivor;
END;
$$;

ALTER FUNCTION private.crm_surviving_donor(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_surviving_donor(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.find_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  RETURN (
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'row_number', asked.row_number,
             'id', person.party_id,
             'revision', private.crm_person_revision(person),
             'agrees', private.crm_first_name_agrees(
               person.type, person.name, asked.first_name, asked.last_name))), '[]'::jsonb)
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, email text, first_name text, last_name text)
      JOIN public.donors AS hit
        ON hit.tenant_id = p_tenant_id
       AND hit.email_normalized = public.normalize_email(private.normalize_safety_text(asked.email))
      LEFT JOIN public.donor_merge_redirects AS merged
        ON merged.tenant_id = p_tenant_id
       AND merged.merged_donor_id = hit.id
      JOIN public.donors AS person
        ON person.tenant_id = p_tenant_id
       AND person.id = CASE
             WHEN merged.merged_donor_id IS NULL THEN hit.id
             ELSE private.crm_surviving_donor(p_tenant_id, hit.id)
           END);
END;
$$;

CREATE FUNCTION private.crm_person_revisions(p_tenant_id uuid, p_party_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  RETURN (
    SELECT coalesce(pg_catalog.jsonb_object_agg(person.party_id, private.crm_person_revision(person)), '{}'::jsonb)
      FROM public.donors AS person
     WHERE person.tenant_id = p_tenant_id
       AND person.party_id = ANY (p_party_ids)
       AND NOT EXISTS (
         SELECT FROM public.donor_merge_redirects AS m
          WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = person.id));
END;
$$;

-- For the command that adds a person, inside its transaction and before it writes. The people left
-- out are the ones a member decided to add this person beside.
CREATE FUNCTION private.crm_somebody_agrees_now(
  p_tenant_id uuid,
  p_email text,
  p_first_name text,
  p_last_name text,
  p_left_out uuid[]
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email text := public.normalize_email(private.normalize_safety_text(p_email));
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  IF v_email IS NULL THEN
    RETURN false;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('crm_person_email'),
    pg_catalog.hashtext(p_tenant_id::text || ':' || v_email));

  RETURN EXISTS (
    SELECT
      FROM pg_catalog.jsonb_to_recordset(private.find_crm_people(
             p_tenant_id,
             pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
               'row_number', 1, 'email', p_email, 'first_name', p_first_name, 'last_name', p_last_name))))
             AS found (id uuid, agrees boolean)
     WHERE found.agrees
       AND pg_catalog.array_position(p_left_out, found.id) IS NULL);
END;
$$;

CREATE FUNCTION private.check_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_item record;
  v_limit integer;
  v_text text;
  v_seen text[];
  v_refused text[];
  v_given jsonb;
  v_person public.donors%ROWTYPE;
  v_holder uuid;
  v_email text;
  v_name text;
  v_has_address boolean;
  v_same_address boolean;
  v_now text;
  v_kept boolean;
  v_changes jsonb;
  v_answers jsonb := '[]'::jsonb;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  FOR v_row IN
    SELECT asked.row_number, asked.record_id, asked.given
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, record_id uuid, given jsonb)
  LOOP
    v_seen := ARRAY[]::text[];
    v_refused := ARRAY[]::text[];
    v_given := '{}'::jsonb;
    v_changes := '[]'::jsonb;

    FOR v_item IN
      SELECT item.field, item.value
        FROM pg_catalog.jsonb_to_recordset(v_row.given) AS item (field text, value text)
    LOOP
      v_limit := CASE v_item.field
        WHEN 'first_name' THEN 100
        WHEN 'last_name' THEN 100
        WHEN 'email' THEN 254
        WHEN 'phone' THEN 50
        WHEN 'address_street' THEN 200
        WHEN 'address_street2' THEN 200
        WHEN 'address_city' THEN 200
        WHEN 'address_state' THEN 200
        WHEN 'address_zip' THEN 200
        WHEN 'address_country' THEN 200
      END;
      v_text := private.normalize_safety_text(v_item.value);

      IF v_limit IS NULL
         OR v_item.field = ANY (v_seen)
         OR pg_catalog.char_length(v_text) > v_limit
         OR (v_item.field = 'email'
             AND v_text IS NOT NULL
             AND (public.normalize_email(v_text)
                  ~ '^[^[:space:]@<>,;:"()\[\]\\]+@[^[:space:]@<>,;:"()\[\]\\]+\.[^[:space:]@<>,;:"()\[\]\\.]+$') IS NOT TRUE) THEN
        v_refused := v_refused || v_item.field;
      ELSIF v_text IS NOT NULL THEN
        v_given := v_given || pg_catalog.jsonb_build_object(v_item.field, v_text);
      END IF;

      v_seen := v_seen || v_item.field;
    END LOOP;

    v_email := public.normalize_email(v_given ->> 'email');
    v_holder := NULL;

    IF v_email IS NOT NULL THEN
      SELECT d.id INTO v_holder
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.email_normalized = v_email;
    END IF;

    IF v_row.record_id IS NULL THEN
      -- The e-mail address stands on one person of an organization, so a second one is refused here.
      IF v_holder IS NOT NULL THEN
        v_refused := v_refused || 'email'::text;
      END IF;

      IF NOT (v_given ? 'first_name' OR v_given ? 'last_name') THEN
        v_refused := v_refused || ARRAY['first_name', 'last_name'];
      END IF;
    ELSE
      SELECT d.* INTO v_person
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.party_id = v_row.record_id
         AND NOT EXISTS (
           SELECT FROM public.donor_merge_redirects AS m
            WHERE m.tenant_id = p_tenant_id AND m.merged_donor_id = d.id);

      IF NOT FOUND THEN
        v_refused := v_refused || ARRAY['first_name', 'last_name'];
      ELSE
        IF v_holder IS NOT NULL
           AND v_person.email_normalized IS NULL
           AND private.crm_surviving_donor(p_tenant_id, v_holder) <> v_person.id THEN
          v_refused := v_refused || 'email'::text;
        END IF;

        v_name := private.crm_folded_text(v_person.name);

        SELECT pg_catalog.bool_or(private.normalize_safety_text(part.value) IS NOT NULL),
               pg_catalog.bool_and(
                 private.crm_folded_text(part.value)
                 IS NOT DISTINCT FROM private.crm_folded_text(v_given ->> ('address_' || part.key)))
          INTO v_has_address, v_same_address
          FROM (SELECT keys.key, v_person.address ->> keys.key AS value
                  FROM pg_catalog.unnest(ARRAY['street', 'street2', 'city', 'state', 'zip', 'country']) AS keys (key)) AS part;

        FOR v_item IN
          SELECT given.key AS field, given.value
            FROM pg_catalog.jsonb_each_text(v_given) AS given
           ORDER BY pg_catalog.array_position(v_seen, given.key)
        LOOP
          v_kept := NULL;

          IF v_item.field = 'first_name' THEN
            IF v_name IS NULL THEN
              v_kept := false;
            ELSIF NOT private.crm_first_name_agrees(
                    v_person.type, v_person.name, v_item.value, v_given ->> 'last_name') THEN
              v_kept := true;
            END IF;
          ELSIF v_item.field = 'last_name' THEN
            v_text := private.crm_folded_text(v_item.value);

            IF v_name IS NULL THEN
              v_kept := false;
            ELSIF v_name <> v_text
                  AND pg_catalog.right(v_name, pg_catalog.char_length(v_text) + 1) <> ' ' || v_text THEN
              v_kept := true;
            END IF;
          ELSIF v_item.field = 'email' THEN
            IF v_person.email_normalized IS NULL THEN
              v_kept := v_holder IS NOT NULL;
            ELSIF v_person.email_normalized <> v_email THEN
              v_kept := true;
            END IF;
          ELSIF v_item.field = 'phone' THEN
            v_now := private.crm_folded_text(v_person.phone);

            IF v_now IS NULL THEN
              v_kept := false;
            ELSIF v_now <> private.crm_folded_text(v_item.value) THEN
              v_kept := true;
            END IF;
          ELSIF NOT v_has_address THEN
            v_kept := false;
          ELSIF NOT v_same_address THEN
            v_kept := true;
          END IF;

          IF v_kept THEN
            v_changes := v_changes || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', true);
          ELSIF NOT v_kept THEN
            v_changes := v_changes
              || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', false, 'result', v_item.value);
          END IF;
        END LOOP;
      END IF;
    END IF;

    v_answers := v_answers || pg_catalog.jsonb_build_object(
      'row_number', v_row.row_number,
      'refused', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT r.field), '[]'::jsonb)
                    FROM pg_catalog.unnest(v_refused) AS r (field)),
      'changes', v_changes);
  END LOOP;

  RETURN v_answers;
END;
$$;

CREATE FUNCTION private.file_crm_duplicate(
  p_tenant_id uuid,
  p_import_id uuid,
  p_identity text,
  p_added_party_id uuid,
  p_matched_party_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_filing private.crm_duplicate_filings%ROWTYPE;
  v_added uuid;
  v_matched uuid;
  v_status text;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('crm_duplicate_filing'), pg_catalog.hashtext(p_tenant_id::text));

  SELECT f.* INTO v_filing
    FROM private.crm_duplicate_filings AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.identity = p_identity;

  IF NOT FOUND THEN
    v_filing.tenant_id := p_tenant_id;
    v_filing.identity := p_identity;
    v_filing.import_id := p_import_id;
    v_filing.filed_at := pg_catalog.clock_timestamp();

    SELECT private.crm_surviving_donor(p_tenant_id, d.id) INTO v_added
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.party_id = p_added_party_id;

    SELECT private.crm_surviving_donor(p_tenant_id, d.id) INTO v_matched
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.party_id = p_matched_party_id;

    IF v_added <> v_matched THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_merge_candidate'),
        pg_catalog.hashtext(
          p_tenant_id::text || ':' || LEAST(v_added, v_matched)::text || ':' || GREATEST(v_added, v_matched)::text));

      SELECT c.id, c.status INTO v_filing.candidate_id, v_status
        FROM public.donor_merge_candidates AS c
       WHERE c.tenant_id = p_tenant_id
         AND ((c.existing_donor_id = v_matched AND c.incoming_donor_id = v_added)
           OR (c.existing_donor_id = v_added AND c.incoming_donor_id = v_matched))
       ORDER BY c.status = 'open', c.created_at DESC, c.id
       LIMIT 1;

      IF NOT FOUND THEN
        INSERT INTO public.donor_merge_candidates
          (tenant_id, existing_donor_id, incoming_donor_id, confidence, signals)
        VALUES (p_tenant_id, v_matched, v_added, 'possible',
                pg_catalog.jsonb_build_array('people_import', p_reason))
        RETURNING id, status INTO v_filing.candidate_id, v_status;
      END IF;

      IF v_status = 'open' THEN
        v_filing.duplicate_kind := 'possible_duplicate';
        SELECT d.party_id INTO v_filing.other_party_id
          FROM public.donors AS d
         WHERE d.tenant_id = p_tenant_id
           AND d.id = v_matched;
      ELSE
        v_filing.candidate_id := NULL;
      END IF;
    END IF;

    INSERT INTO private.crm_duplicate_filings SELECT v_filing.*;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'duplicate_id', v_filing.candidate_id,
    'duplicate_kind', v_filing.duplicate_kind,
    'other_record_id', v_filing.other_party_id);
END;
$$;

-- The donor on whose CRM page a viewer finds each pair: the one who came later, or who took over that
-- record. A pair is left out when the viewer has no live right to the CRM or when one of the two is
-- protected.
CREATE FUNCTION private.crm_duplicate_donors(
  p_tenant_id uuid,
  p_viewer_profile_id uuid,
  p_duplicate_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  IF NOT EXISTS (
    SELECT
      FROM public.profiles AS viewer
      JOIN authz.memberships AS m ON m.user_id = viewer.user_id
      JOIN public.tenants AS t ON t.id = m.tenant_id
     WHERE viewer.id = p_viewer_profile_id
       AND m.tenant_id = p_tenant_id
       AND m.is_active
       AND t.status = 'active'
       AND 'admin.crm.manage' = ANY (authz.assignment_capabilities(m.id))) THEN
    RETURN '{}'::jsonb;
  END IF;

  RETURN (
    SELECT coalesce(pg_catalog.jsonb_object_agg(
             c.id, private.crm_surviving_donor(p_tenant_id, incoming.id)), '{}'::jsonb)
      FROM public.donor_merge_candidates AS c
      JOIN public.donors AS incoming
        ON incoming.tenant_id = p_tenant_id AND incoming.id = c.incoming_donor_id
      JOIN public.donors AS existing
        ON existing.tenant_id = p_tenant_id AND existing.id = c.existing_donor_id
     WHERE c.tenant_id = p_tenant_id
       AND c.id = ANY (p_duplicate_ids)
       AND NOT public.donor_is_restricted_party(incoming)
       AND NOT public.donor_is_restricted_party(existing));
END;
$$;

ALTER FUNCTION private.find_crm_people(uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION private.crm_person_revisions(uuid, uuid[]) OWNER TO postgres;
ALTER FUNCTION private.crm_somebody_agrees_now(uuid, text, text, text, uuid[]) OWNER TO postgres;
ALTER FUNCTION private.check_crm_people(uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text) OWNER TO postgres;
ALTER FUNCTION private.crm_duplicate_donors(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.find_crm_people(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.crm_person_revisions(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.crm_somebody_agrees_now(uuid, text, text, text, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.check_crm_people(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.crm_duplicate_donors(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.find_crm_people(uuid, jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_person_revisions(uuid, uuid[]) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_somebody_agrees_now(uuid, text, text, text, uuid[]) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.check_crm_people(uuid, jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.file_crm_duplicate(uuid, uuid, text, uuid, uuid, text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.crm_duplicate_donors(uuid, uuid, uuid[]) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.find_crm_people(p_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'people', private.find_crm_people(p_tenant_id, p_rows));
END;
$$;

CREATE FUNCTION tenant_guard.check_crm_people(p_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'people', private.check_crm_people(p_tenant_id, p_rows));
END;
$$;

CREATE FUNCTION tenant_guard.read_crm_person_revisions(p_tenant_id uuid, p_record_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'revisions', private.crm_person_revisions(p_tenant_id, p_record_ids));
END;
$$;

CREATE FUNCTION tenant_guard.file_crm_duplicates(
  p_tenant_id uuid,
  p_import_id uuid,
  p_acting_profile_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_answers jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_answers := '[]'::jsonb;

  IF NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = p_import_id
       AND i.acting_profile_id = p_acting_profile_id) THEN
    RAISE EXCEPTION 'crm: the import is not known' USING ERRCODE = '42501';
  END IF;

  FOR v_row IN
    SELECT asked.row_number, asked.identity, asked.added_id, asked.matched_id, asked.reason
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, identity text, added_id uuid, matched_id uuid, reason text)
  LOOP
    IF pg_catalog.starts_with(v_row.identity, 'import/' || p_import_id::text || '/') IS NOT TRUE THEN
      RAISE EXCEPTION 'crm: the identity is not one of this import' USING ERRCODE = '22023';
    END IF;

    v_answers := v_answers || (
      pg_catalog.jsonb_build_object('row_number', v_row.row_number)
      || private.file_crm_duplicate(
           p_tenant_id, p_import_id, v_row.identity, v_row.added_id, v_row.matched_id, v_row.reason));
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(), 'people', v_answers);
END;
$$;

CREATE FUNCTION tenant_guard.read_crm_duplicate_donors(
  p_tenant_id uuid,
  p_viewer_profile_id uuid,
  p_duplicate_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'answered', 'tenant_id', tenant_guard.current_tenant_id(),
    'donors', private.crm_duplicate_donors(p_tenant_id, p_viewer_profile_id, p_duplicate_ids));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.find_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.check_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_crm_person_revisions(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_crm_duplicate_donors(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.find_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.check_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_crm_person_revisions(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_crm_duplicate_donors(uuid, uuid, uuid[]) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.find_crm_people(p_expected_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type IN ('import_plan', 'import');

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.find_crm_people(v_tenant, p_import_id, p_rows);
END;
$$;

CREATE FUNCTION public.check_crm_people(p_expected_tenant_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type IN ('import_plan', 'import');

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.check_crm_people(v_tenant, p_import_id, p_rows);
END;
$$;

CREATE FUNCTION public.read_crm_person_revisions(p_expected_tenant_id uuid, p_record_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_first uuid := p_record_ids[1];
  v_tenant uuid;
BEGIN
  SELECT p.tenant_id INTO v_tenant
    FROM public.parties AS p
   WHERE p.tenant_id = p_expected_tenant_id
     AND p.id = v_first;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_crm_person_revisions(v_tenant, p_record_ids);
END;
$$;

CREATE FUNCTION public.file_crm_duplicates(
  p_expected_tenant_id uuid,
  p_import_id uuid,
  p_acting_profile_id uuid,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type = 'import';

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.file_crm_duplicates(v_tenant, p_import_id, p_acting_profile_id, p_rows);
END;
$$;

CREATE FUNCTION public.read_crm_duplicate_donors(
  p_expected_tenant_id uuid,
  p_viewer_profile_id uuid,
  p_duplicate_ids uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_first uuid := p_duplicate_ids[1];
  v_tenant uuid;
BEGIN
  SELECT c.tenant_id INTO v_tenant
    FROM public.donor_merge_candidates AS c
   WHERE c.tenant_id = p_expected_tenant_id
     AND c.id = v_first;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_crm_duplicate_donors(v_tenant, p_viewer_profile_id, p_duplicate_ids);
END;
$$;

ALTER FUNCTION public.find_crm_people(uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.check_crm_people(uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.read_crm_person_revisions(uuid, uuid[]) OWNER TO postgres;
ALTER FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb) OWNER TO postgres;
ALTER FUNCTION public.read_crm_duplicate_donors(uuid, uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.find_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.check_crm_people(uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_crm_person_revisions(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_crm_duplicate_donors(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.find_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_crm_people(uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.read_crm_person_revisions(uuid, uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.read_crm_duplicate_donors(uuid, uuid, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
