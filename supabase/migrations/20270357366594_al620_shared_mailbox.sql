-- AL-620 meets AL-2569. Somebody can be added beside the person who has their e-mail address. One
-- address keeps one holder: the second person is added without it, and Asym knows that they share it.
--
-- 1. public.crm_shared_mailboxes: who shares which address, and which call added them. It names no
--    holder; who has the address now is read from public.donors. Nothing changes or deletes a row.
--    An erasure of a person has to delete their rows here, as the owner of the table.
-- 2. tenant_guard.create_person asks private.crm_address_now under the lock donor_email_writer:
--    For an import, check the reviewed list before deciding who gets the address, in this order:
--      sharer outside the survivors of the list, protected or not   -> changed_since_check
--      protected person on the list or among its survivors          -> changed_since_check
--      protected holder outside the list and its survivors          -> email_taken, before comparing names
--      person at the address who agrees by name but is not listed    -> changed_since_check
--    Then decide from the current holders, counting a merged record for its survivor:
--      nobody holds the address                  -> free, added with it
--      every holder is covered by the list       -> left_out, added without it, leftOut: ["email"]
--      another person holds it                   -> email_taken
--    Staff send no list (NULL). They get free or email_taken without a name comparison.
--    The audit event has the values that were written and left_out: ["email"], never the address.
--    The same call gets the same answer again, with leftOut, whoever has the address by then.
--    typed_email in p_person is the address before it was cleaned: the older importer stored some with a hidden
--    sign, and private.crm_people_by_email looks for both.
-- 3. private.find_crm_people also names the people who share an address, marked "shares". For an
--    address that nobody shares, the answer stays what it was.
-- 4. private.check_crm_people gets the people that the search named (separate_from). An address whose
--    holder is one of them is left_out, not refused. A change to an email search sends the planner back with CRM01.
--    Exact source matches do not depend on that search. A sharer has no change to the address
--    while it has a holder. Once it is free, the check can offer it to the sharer again.
-- 5. private.crm_person_values is the one rule for the values of a person. It names the fields it
--    refuses. The command and the check of an import both ask it.
--
-- The import entry verifies the reviewed people against the confirmed row. A retry must
-- present the same set, even after staging expires. The six-argument command stays in place.
--
-- Lock order: as in 20270357365575. crm_somebody_agrees_now takes the address's lock again, which the
-- same transaction holds already.
--
-- Locks of this file: the foreign keys of the new table take SHARE ROW EXCLUSIVE on public.tenants
-- and public.parties until COMMIT. Each lock waits at most five seconds. The new table is empty, so no
-- row is scanned. Adding a nullable digest without a default takes ACCESS EXCLUSIVE on the receipts
-- without a rewrite. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.crm_shared_mailboxes') IS NOT NULL;
-- Down: rollback_20270357366594_al620_shared_mailbox.sql after reverting the audit values
-- migration, and only before the first marker or receipt with a separation decision.
-- Otherwise repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.crm_shared_mailboxes (
  tenant_id uuid NOT NULL,
  party_id uuid NOT NULL,
  email_normalized text NOT NULL,
  identity text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT crm_shared_mailboxes_pkey PRIMARY KEY (tenant_id, party_id, email_normalized),
  CONSTRAINT crm_shared_mailboxes_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT crm_shared_mailboxes_party_fkey
    FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT crm_shared_mailboxes_email_check
    CHECK (email_normalized <> ''),
  CONSTRAINT crm_shared_mailboxes_identity_check
    CHECK (pg_catalog.char_length(identity) BETWEEN 1 AND 200)
);

CREATE INDEX crm_shared_mailboxes_email_idx
  ON public.crm_shared_mailboxes (tenant_id, email_normalized);

COMMENT ON TABLE public.crm_shared_mailboxes IS
  'Who uses an e-mail address that another person holds (AL-620). An erasure of a person deletes their rows. tenant_guard grants: SELECT, INSERT on public.crm_shared_mailboxes';

ALTER TABLE public.crm_shared_mailboxes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_shared_mailboxes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_shared_mailboxes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.crm_shared_mailboxes TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.crm_shared_mailboxes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER crm_shared_mailboxes_no_update
  BEFORE UPDATE ON public.crm_shared_mailboxes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.crm_shared_mailboxes ENABLE ALWAYS TRIGGER crm_shared_mailboxes_no_update;
CREATE TRIGGER crm_shared_mailboxes_no_truncate
  BEFORE TRUNCATE ON public.crm_shared_mailboxes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.crm_shared_mailboxes ENABLE ALWAYS TRIGGER crm_shared_mailboxes_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'crm_shared_mailboxes', field.field_key, surfaces.surface, false, false, false,
       (CASE field.field_key WHEN 'email_normalized' THEN 'contact' ELSE 'internal' END)::public.field_sensitivity_category
  FROM unnest(ARRAY['tenant_id', 'party_id', 'email_normalized', 'identity', 'created_at']) AS field (field_key)
 CROSS JOIN unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- Keep the decision apart from the requested values. Staging expires before the receipt.
-- The previous import entry accepted a list and ignored it. No application caller used the
-- command before this change. An empty list needs no digest or backfill.
ALTER TABLE public.crm_person_receipts ADD COLUMN separation_digest bytea;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'crm_person_receipts', 'separation_digest', surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION private.crm_separation_digest(p_ids uuid[])
RETURNS bytea
LANGUAGE sql
IMMUTABLE
STRICT
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.array_agg(DISTINCT id ORDER BY id)::text, 'UTF8'))
    FROM pg_catalog.unnest(p_ids) AS people (id);
$$;

ALTER FUNCTION private.crm_separation_digest(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_separation_digest(uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_separation_digest(uuid[]) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.guard_crm_person_receipt()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.erased_at IS NULL
     AND NEW.erased_at IS NOT NULL
     AND (NEW.tenant_id, NEW.identity, NEW.created_at)
         IS NOT DISTINCT FROM (OLD.tenant_id, OLD.identity, OLD.created_at) THEN
    NEW.separation_digest := NULL;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'crm_person_receipt_is_kept' USING ERRCODE = '23514';
END;
$$;

-- {"person": the cleaned values, "refused": the fields that cannot be accepted}, or NULL when the
-- list or one of its items has another form. An empty text is a value that was not given. An address is
-- kept in the form NFKC, because mail cannot go to a full-width at sign. Its domain may hold letters of
-- any script, but of ASCII only letters, digits and hyphens.
CREATE FUNCTION private.crm_person_values(p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_field text;
  v_limit integer;
  v_text text;
  v_refused text[] := ARRAY[]::text[];
  v_seen text[] := ARRAY[]::text[];
  v_person jsonb := '{}'::jsonb;
BEGIN
  IF pg_catalog.jsonb_typeof(p_values) IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;

  FOR v_item IN SELECT item.value FROM pg_catalog.jsonb_array_elements(p_values) AS item (value) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR pg_catalog.jsonb_typeof(v_item -> 'field') IS DISTINCT FROM 'string' THEN
      RETURN NULL;
    END IF;

    v_field := v_item ->> 'field';
    v_limit := CASE v_field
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

    IF v_limit IS NULL
       OR v_field = ANY (v_seen)
       OR v_item - ARRAY['field', 'value', 'country'] <> '{}'::jsonb
       OR (v_item ? 'country' AND (v_field = 'phone' AND v_item ->> 'country' ~ '^[A-Z]{2}$') IS NOT TRUE)
       OR pg_catalog.jsonb_typeof(v_item -> 'value') IS DISTINCT FROM 'string' THEN
      v_refused := v_refused || v_field;
      CONTINUE;
    END IF;

    v_seen := v_seen || v_field;
    v_text := CASE
      WHEN v_field IN ('first_name', 'last_name') THEN private.crm_name_text(v_item ->> 'value')
      WHEN v_field = 'phone' THEN private.crm_phone_text(v_item ->> 'value')
      WHEN v_field = 'email' THEN pg_catalog.normalize(private.normalize_safety_text(v_item ->> 'value'), 'NFKC')
      ELSE private.normalize_safety_text(v_item ->> 'value')
    END;

    IF pg_catalog.char_length(v_text) > v_limit
       OR (v_field = 'email'
           AND v_text IS NOT NULL
           AND (private.crm_email_key(v_text)
                ~ '^[^[:space:]@<>,;:"()\[\]\\]+@([a-z0-9-]|[^\u0001-\u007F])+(\.([a-z0-9-]|[^\u0001-\u007F])+)+$') IS NOT TRUE) THEN
      v_refused := v_refused || v_field;
      CONTINUE;
    END IF;

    IF v_text IS NOT NULL THEN
      v_person := v_person || pg_catalog.jsonb_build_object(v_field, v_text);

      IF v_item ? 'country' THEN
        v_person := v_person || pg_catalog.jsonb_build_object('phone_country', v_item -> 'country');
      END IF;
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('person', v_person, 'refused', pg_catalog.to_jsonb(v_refused));
END;
$$;

-- The address of a list of values as it was typed.
CREATE FUNCTION private.crm_typed_email(p_values jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT item.value ->> 'value'
    FROM pg_catalog.jsonb_array_elements(p_values) WITH ORDINALITY AS item (value, place)
   WHERE item.value ->> 'field' = 'email'
   ORDER BY item.place
   LIMIT 1;
$$;

ALTER FUNCTION private.crm_person_values(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_person_values(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_person_values(jsonb) TO tenant_guard;
ALTER FUNCTION private.crm_typed_email(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_typed_email(jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_typed_email(jsonb) TO tenant_guard;

-- The people who hold an address and, marked "shares", those who only share it. Somebody who took over
-- a merged record stands for it. A person who holds the address is no longer one who shares it.
CREATE FUNCTION private.crm_people_at_email(p_tenant_id uuid, p_email text)
RETURNS TABLE (person public.donors, shares boolean)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT holder, false
    FROM private.crm_people_by_email(p_tenant_id, p_email) AS holder;

  RETURN QUERY
  SELECT sharer, true
    FROM (SELECT DISTINCT private.crm_surviving_donor(p_tenant_id, d.id) AS id
            FROM public.crm_shared_mailboxes AS m
            JOIN public.donors AS d
              ON d.tenant_id = p_tenant_id
             AND d.party_id = m.party_id
           WHERE m.tenant_id = p_tenant_id
             AND m.email_normalized = private.crm_email_key(p_email)) AS known
    JOIN public.donors AS sharer
      ON sharer.tenant_id = p_tenant_id
     AND sharer.id = known.id
   WHERE NOT EXISTS (
     SELECT FROM private.crm_people_by_email(p_tenant_id, p_email) AS holder
      WHERE holder.id = known.id);
END;
$$;

-- The people who stand today for the given ones: themselves, or whoever took over their record.
CREATE FUNCTION private.crm_surviving_people(p_tenant_id uuid, p_party_ids uuid[])
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN ARRAY(
    SELECT DISTINCT survivor.party_id
      FROM public.donors AS d
      JOIN public.donors AS survivor
        ON survivor.tenant_id = p_tenant_id
       AND survivor.id = private.crm_surviving_donor(p_tenant_id, d.id)
     WHERE d.tenant_id = p_tenant_id
       AND d.party_id = ANY (p_party_ids));
END;
$$;

ALTER FUNCTION private.crm_people_at_email(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_people_at_email(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
ALTER FUNCTION private.crm_surviving_people(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_surviving_people(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE OR REPLACE FUNCTION private.find_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  -- A marker survives a transfer or merge even when all its parties now resolve to one holder.
  RETURN (
    WITH asked AS MATERIALIZED (
      SELECT g.*, (
               SELECT true FROM public.crm_shared_mailboxes AS m
                WHERE m.tenant_id = p_tenant_id
                  AND m.email_normalized = private.crm_email_key(g.email)
                LIMIT 1) IS TRUE AS marked
        FROM pg_catalog.jsonb_to_recordset(p_rows)
               AS g (row_number integer, email text, first_name text, last_name text)
    ), candidates AS (
      SELECT a.*, d AS person, false AS sharer
        FROM asked AS a
       CROSS JOIN LATERAL private.crm_people_by_email(p_tenant_id, a.email) AS d
       WHERE NOT a.marked
      UNION ALL
      SELECT a.*, k.person, k.shares
        FROM asked AS a
        LEFT JOIN LATERAL private.crm_people_at_email(p_tenant_id, a.email) AS k ON true
       WHERE a.marked
    )
    SELECT coalesce(pg_catalog.jsonb_agg(
             CASE WHEN (c.person).party_id IS NULL
               THEN pg_catalog.jsonb_build_object('row_number', c.row_number, 'shares', true)
               ELSE pg_catalog.jsonb_build_object(
             'row_number', c.row_number,
             'id', (c.person).party_id,
             'revision', private.crm_person_revision(c.person),
             'agrees', private.crm_first_name_agrees(
               (c.person).type, private.crm_present_name(c.person), c.first_name, c.last_name))
             || CASE WHEN c.marked THEN '{"shares": true}'::jsonb ELSE '{}'::jsonb END END
             ORDER BY c.row_number, c.sharer, (c.person).party_id), '[]'::jsonb)
      FROM candidates AS c);
END;
$$;

CREATE OR REPLACE FUNCTION private.check_crm_people(p_tenant_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row record;
  v_item record;
  v_values jsonb;
  v_text text;
  v_refused text[];
  v_given jsonb;
  v_person public.donors%ROWTYPE;
  v_archived boolean;
  v_holders uuid[];
  v_sharers uuid[];
  v_agreeing uuid[];
  v_beside uuid[];
  v_left_out boolean;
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
    SELECT asked.*
      FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS asked (row_number integer, record_id uuid, given jsonb, separate_from uuid[],
                       email_candidates uuid[], marked boolean, record_revision text)
  LOOP
    v_values := private.crm_person_values(v_row.given);

    IF v_values IS NULL THEN
      RAISE EXCEPTION 'crm: the values are not a list of fields' USING ERRCODE = '22023';
    END IF;

    v_given := v_values -> 'person';
    v_refused := ARRAY(SELECT pg_catalog.jsonb_array_elements_text(v_values -> 'refused'));
    v_changes := '[]'::jsonb;
    v_left_out := false;
    v_email := NULL;

    IF v_given ? 'email' THEN
      v_email := private.crm_typed_email(v_row.given);
    END IF;

    SELECT coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE NOT known.shares), '{}'),
           coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE known.shares), '{}'),
           coalesce(pg_catalog.array_agg((known.person).party_id) FILTER (WHERE v_row.record_id IS NULL
             AND private.crm_first_name_agrees(
                   (known.person).type, private.crm_present_name(known.person),
                   v_given ->> 'first_name', v_given ->> 'last_name')), '{}')
      INTO v_holders, v_sharers, v_agreeing
      FROM private.crm_people_at_email(p_tenant_id, v_email) AS known;

    IF v_row.email_candidates IS NOT NULL AND pg_catalog.cardinality(v_refused) = 0
       AND (NOT (v_holders || v_sharers) <@ v_row.email_candidates
            OR NOT v_row.email_candidates <@ (v_holders || v_sharers)
            OR v_row.marked IS DISTINCT FROM EXISTS (
              SELECT FROM public.crm_shared_mailboxes AS m
               WHERE m.tenant_id = p_tenant_id
                 AND m.email_normalized = private.crm_email_key(v_email))) THEN
      RAISE EXCEPTION 'crm: the mailbox changed after the search' USING ERRCODE = 'CRM01';
    END IF;

    IF v_row.record_id IS NULL THEN
      v_beside := private.crm_surviving_people(p_tenant_id, v_row.separate_from);

      -- Without a reviewed list the planner retries only for a single agreeing holder.
      -- With a list, every agreeing person must have been in the search and every sharer
      -- must be covered by the decision. Never retry a row that has a value to correct.
      IF pg_catalog.cardinality(v_refused) = 0 AND (
          (v_row.separate_from IS NULL AND pg_catalog.cardinality(v_holders) = 1
           AND v_holders && v_agreeing)
          OR (v_row.separate_from IS NOT NULL
              AND (NOT v_agreeing <@ v_row.separate_from OR NOT v_sharers <@ v_beside))) THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      -- One person of an organization holds an address. Beside a holder whom the search named, the new
      -- person comes without it; the address of anybody else is refused.
      IF pg_catalog.cardinality(v_holders) > 0 THEN
        IF v_holders <@ v_beside THEN
          v_left_out := true;
        ELSE
          v_refused := v_refused || 'email'::text;
        END IF;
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

      IF NOT FOUND OR (v_row.record_revision IS NOT NULL
                       AND private.crm_person_revision(v_person) <> v_row.record_revision) THEN
        RAISE EXCEPTION 'crm: a person moved after the search' USING ERRCODE = 'CRM01';
      END IF;

      v_archived := v_person.status IS NOT DISTINCT FROM 'archived' OR EXISTS (
        SELECT FROM public.parties AS p
         WHERE p.tenant_id = p_tenant_id
           AND p.id = v_person.party_id
           AND p.import_archived_at IS NOT NULL);

      IF pg_catalog.cardinality(v_holders) > 0
         AND v_person.email_normalized IS NULL
         AND NOT v_archived
         AND v_person.party_id <> ALL (v_holders || v_sharers) THEN
        v_refused := v_refused || 'email'::text;
      END IF;

      v_name := private.crm_folded_text(private.crm_present_name(v_person));

      SELECT pg_catalog.bool_or(private.normalize_safety_text(part.value) IS NOT NULL),
             pg_catalog.bool_and(
               private.crm_folded_text(part.value)
               IS NOT DISTINCT FROM private.crm_folded_text(v_given ->> ('address_' || part.key)))
        INTO v_has_address, v_same_address
        FROM (SELECT keys.key, v_person.address ->> keys.key AS value
                FROM pg_catalog.unnest(ARRAY['street', 'street2', 'city', 'state', 'zip', 'country']) AS keys (key)) AS part;

      FOR v_item IN
        SELECT given.value ->> 'field' AS field, v_given ->> (given.value ->> 'field') AS value
          FROM pg_catalog.jsonb_array_elements(v_row.given) WITH ORDINALITY AS given (value, place)
         WHERE v_given ? (given.value ->> 'field')
           AND given.value ->> 'field' <> ALL (v_refused)
         ORDER BY given.place
      LOOP
        v_kept := NULL;
        v_text := private.crm_folded_text(v_item.value);

        IF v_item.field = 'first_name' THEN
          IF v_name IS NULL THEN
            v_kept := false;
          ELSIF v_name <> v_text AND NOT pg_catalog.starts_with(v_name, v_text || ' ') THEN
            v_kept := true;
          END IF;
        ELSIF v_item.field = 'last_name' THEN
          IF v_name IS NULL THEN
            v_kept := false;
          ELSIF v_name <> v_text
                AND pg_catalog.right(v_name, pg_catalog.char_length(v_text) + 1) <> ' ' || v_text THEN
            v_kept := true;
          END IF;
        ELSIF v_item.field = 'email' THEN
          -- A holder includes the survivor of a merged record. Skip a sharer's address
          -- only while it still has a holder. A marker alone does not reserve it.
          IF pg_catalog.cardinality(v_holders) = 0
             OR v_person.party_id <> ALL (v_holders || v_sharers) THEN
            v_kept := v_person.email_normalized IS NOT NULL;
          END IF;
        ELSIF v_item.field = 'phone' THEN
          v_now := private.crm_folded_text(v_person.phone);

          IF v_now IS NULL THEN
            v_kept := false;
          ELSIF v_now <> v_text THEN
            v_kept := true;
          END IF;
        ELSIF NOT v_has_address THEN
          v_kept := false;
        ELSIF NOT v_same_address THEN
          v_kept := true;
        END IF;

        IF v_kept THEN
          v_changes := v_changes || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', true);
        ELSIF NOT v_kept AND NOT v_archived THEN
          v_changes := v_changes
            || pg_catalog.jsonb_build_object('field', v_item.field, 'kept', false, 'result', v_item.value);
        END IF;
      END LOOP;
    END IF;

    v_answers := v_answers || (pg_catalog.jsonb_build_object(
      'row_number', v_row.row_number,
      'refused', (SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT r.field), '[]'::jsonb)
                    FROM pg_catalog.unnest(v_refused) AS r (field)),
      'changes', v_changes)
      || CASE WHEN v_left_out THEN '{"left_out": ["email"]}'::jsonb ELSE '{}'::jsonb END);
  END LOOP;

  RETURN v_answers;
END;
$$;

CREATE OR REPLACE FUNCTION private.file_crm_duplicate(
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
  v_shared boolean;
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

      -- Follow both parties back to their predecessors. The label needs current evidence
      -- for this pair, independently of the reason supplied by the import.
      WITH RECURSIVE family (id, survivor) AS (
        VALUES (v_added, v_added), (v_matched, v_matched)
        UNION
        SELECT r.merged_donor_id, f.survivor
          FROM family AS f
          JOIN public.donor_merge_redirects AS r
            ON r.tenant_id = p_tenant_id AND r.surviving_donor_id = f.id
      ), addresses AS (
        SELECT f.survivor, private.crm_email_key(d.email_normalized) AS email, false AS marked
          FROM family AS f
          JOIN public.donors AS d ON d.tenant_id = p_tenant_id AND d.id = f.id
        UNION ALL
        SELECT f.survivor, m.email_normalized, true
          FROM family AS f
          JOIN public.donors AS d ON d.tenant_id = p_tenant_id AND d.id = f.id
          JOIN public.crm_shared_mailboxes AS m ON m.tenant_id = p_tenant_id AND m.party_id = d.party_id
      )
      SELECT EXISTS (
        SELECT FROM addresses AS a JOIN addresses AS b ON a.email = b.email
         WHERE a.marked AND a.survivor <> b.survivor)
        INTO v_shared;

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
                pg_catalog.jsonb_build_array('people_import', p_reason)
                || CASE WHEN v_shared THEN '["likely_spouses"]'::jsonb ELSE '[]'::jsonb END)
        RETURNING id, status INTO v_filing.candidate_id, v_status;
      END IF;

      IF v_status = 'open' THEN
        v_filing.duplicate_kind := CASE WHEN v_shared THEN 'likely_spouses' ELSE 'possible_duplicate' END;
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

-- For the command that adds a person, under the lock of the address: free, left_out,
-- changed_since_check or email_taken. Without a list (staff) nobody is asked about the name.
CREATE FUNCTION private.crm_address_now(
  p_tenant_id uuid,
  p_email text,
  p_first_name text,
  p_last_name text,
  p_separate_from uuid[]
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_beside uuid[];
  v_holders uuid[];
  v_protected_holder boolean;
  v_unreviewed_sharer boolean;
BEGIN
  PERFORM private.require_entered_crm(p_tenant_id);

  IF p_separate_from IS NOT NULL THEN
    v_beside := private.crm_surviving_people(p_tenant_id, p_separate_from);

    SELECT pg_catalog.bool_or(public.donor_is_restricted_party(candidate.person))
             FILTER (WHERE NOT candidate.shares
                       AND (candidate.person).party_id <> ALL (v_beside || p_separate_from)),
           pg_catalog.bool_or(candidate.shares AND (candidate.person).party_id <> ALL (v_beside))
      INTO v_protected_holder, v_unreviewed_sharer
      FROM private.crm_people_at_email(p_tenant_id, p_email) AS candidate;

    -- Two reasons to go back to the check that no holder outside the list can change, protected or not.
    IF v_unreviewed_sharer
       OR EXISTS (
         SELECT FROM public.donors AS d
          WHERE d.tenant_id = p_tenant_id
            AND d.party_id = ANY (v_beside || p_separate_from)
            AND public.donor_is_restricted_party(d)) THEN
      RETURN 'changed_since_check';
    END IF;

    -- Never let the answer reveal whether the name of an unlisted protected holder matched.
    IF v_protected_holder THEN
      RETURN 'email_taken';
    END IF;

    IF private.crm_somebody_agrees_now(p_tenant_id, p_email, p_first_name, p_last_name, p_separate_from) THEN
      RETURN 'changed_since_check';
    END IF;
  END IF;

  v_holders := ARRAY(SELECT h.party_id FROM private.crm_people_by_email(p_tenant_id, p_email) AS h);

  RETURN CASE
    WHEN pg_catalog.cardinality(v_holders) = 0 THEN 'free'
    WHEN v_holders <@ v_beside THEN 'left_out'
    ELSE 'email_taken'
  END;
END;
$$;

ALTER FUNCTION private.crm_address_now(uuid, text, text, text, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.crm_address_now(uuid, text, text, text, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.crm_address_now(uuid, text, text, text, uuid[]) TO tenant_guard;

-- The cleaned values, or NULL when one of them cannot be accepted or the person has no name.
CREATE OR REPLACE FUNCTION tenant_guard.person_values(p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_values jsonb := private.crm_person_values(p_values);
BEGIN
  IF (v_values -> 'refused' = '[]'::jsonb
      AND (v_values -> 'person' ? 'first_name' OR v_values -> 'person' ? 'last_name')) IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  RETURN v_values -> 'person';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.person_receipt_answer(p_tenant_id uuid, p_identity text, p_person jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_receipt public.crm_person_receipts%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('crm_person_receipt'),
    pg_catalog.hashtext(p_tenant_id::text || ':' || p_identity));

  SELECT * INTO v_receipt
    FROM public.crm_person_receipts AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.identity = p_identity;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_receipt.erased_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'erased');
  END IF;

  IF v_receipt.values_digest
     IS DISTINCT FROM pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_person::text, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'identity_used');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'added',
    'personId', v_receipt.party_id,
    'repeated', true,
    'state', private.crm_person_state(p_tenant_id, v_receipt.party_id))
    || CASE WHEN EXISTS (
         SELECT FROM public.crm_shared_mailboxes AS m
          WHERE m.tenant_id = p_tenant_id
            AND m.party_id = v_receipt.party_id
            AND m.identity = p_identity) THEN '{"leftOut": ["email"]}'::jsonb ELSE '{}'::jsonb END;
END;
$$;

-- The core. The entry has proved the right and the list, cleaned the values with person_values, added the
-- address as it was typed, and taken the receipt's key with person_receipt_answer.
CREATE OR REPLACE FUNCTION tenant_guard.create_person(
  p_tenant_id uuid,
  p_identity text,
  p_actor_profile_id uuid,
  p_source_surface text,
  p_person jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_name text := pg_catalog.concat_ws(' ', p_person ->> 'first_name', p_person ->> 'last_name');
  v_typed_email text := p_person ->> 'typed_email';
  v_written jsonb;
  v_address text;
  v_party uuid;
  v_constraint text;
BEGIN
  IF p_actor_profile_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: a person is created for a known person' USING ERRCODE = '42501';
  END IF;

  IF p_source_surface = 'api' AND NOT (p_person ? 'typed_email') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  p_person := p_person - 'typed_email';
  v_written := p_person;

  -- Settlement takes the same lock before it looks for the person of an address.
  IF p_person ? 'email' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::text || ':' || private.crm_email_key(p_person ->> 'email')));

    v_address := private.crm_address_now(
      p_tenant_id, v_typed_email, p_person ->> 'first_name', p_person ->> 'last_name', p_separate_from);

    IF v_address IN ('changed_since_check', 'email_taken') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', v_address);
    END IF;

    IF v_address = 'left_out' THEN
      v_written := p_person - 'email';
    END IF;
  END IF;

  BEGIN
    v_party := public.donor_party_for_insert(p_tenant_id, NULL, v_name, NULL);

    PERFORM private.insert_crm_donor(
      p_tenant_id,
      v_party,
      v_name,
      v_written ->> 'email',
      p_person ->> 'phone',
      NULLIF(
        pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
          'street', p_person -> 'address_street',
          'street2', p_person -> 'address_street2',
          'city', p_person -> 'address_city',
          'state', p_person -> 'address_state',
          'zip', p_person -> 'address_zip',
          'country', p_person -> 'address_country')),
        '{}'::jsonb));
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;

    IF v_constraint IS DISTINCT FROM 'donors_tenant_email_normalized_uidx' THEN
      RAISE;
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'email_taken');
  END;

  INSERT INTO public.crm_audit_events
    (tenant_id, actor_profile_id, actor_kind, operation, resource_type, resource_id, source_surface, after_snapshot)
  VALUES (p_tenant_id, p_actor_profile_id, 'human', 'person.create', 'party', v_party, p_source_surface,
          v_written || CASE WHEN v_address = 'left_out' THEN '{"left_out": ["email"]}'::jsonb ELSE '{}'::jsonb END);

  IF v_address = 'left_out' THEN
    INSERT INTO public.crm_shared_mailboxes (tenant_id, party_id, email_normalized, identity)
    VALUES (p_tenant_id, v_party, private.crm_email_key(p_person ->> 'email'), p_identity);
  END IF;

  -- Activity event (#617): the record_created row of crm_activity_events belongs here, in this
  -- transaction, once that table exists.

  INSERT INTO public.crm_person_receipts (tenant_id, identity, values_digest, separation_digest, party_id)
  VALUES (
    p_tenant_id,
    p_identity,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_person::text, 'UTF8')), 'hex'),
    private.crm_separation_digest(p_separate_from),
    v_party);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'added', 'personId', v_party, 'repeated', false, 'state', 'present')
    || CASE WHEN v_address = 'left_out' THEN '{"leftOut": ["email"]}'::jsonb ELSE '{}'::jsonb END;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_crm_person(p_tenant_id uuid, p_operation_id uuid, p_values jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.crm.manage');

  IF p_operation_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: an operation id is required' USING ERRCODE = '22023';
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'crm/' || p_operation_id::text;
  v_answer := tenant_guard.person_receipt_answer(v_ctx.tenant_id, v_identity, v_person);

  IF v_answer IS NOT NULL THEN
    RETURN v_answer;
  END IF;

  RETURN tenant_guard.create_person(
    v_ctx.tenant_id, v_identity, private.caller_profile_id(), 'crm_record',
    v_person || pg_catalog.jsonb_build_object('typed_email', private.crm_typed_email(p_values)), NULL);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.create_imported_person(
  p_tenant_id uuid,
  p_import_id uuid,
  p_row_number integer,
  p_acting_profile_id uuid,
  p_values jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_staged jsonb;
  v_beside uuid[];
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- hold_import locks the organization and the assignment before the import, so this does too.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run')
    AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'admin.crm.manage');

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR SHARE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  IF v_proved IS NOT TRUE OR p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'import/' || p_import_id::text || '/row/' || p_row_number::text;

  IF v_identity IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  v_answer := tenant_guard.person_receipt_answer(p_tenant_id, v_identity, v_person);

  -- The import knows one answer for a person who was erased, or was added with other values.
  IF v_answer ->> 'outcome' <> 'added' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'changed_since_check');
  END IF;

  -- Only an authorized replay with the same decision may recover the original answer, even after
  -- retention removes the staged row. The receipt key is locked by person_receipt_answer.
  IF v_answer IS NOT NULL THEN
    IF p_separate_from IS NULL OR NOT EXISTS (
      SELECT FROM public.crm_person_receipts AS r
       WHERE r.tenant_id = p_tenant_id AND r.identity = v_identity
         AND r.separation_digest IS NOT DISTINCT FROM private.crm_separation_digest(p_separate_from)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
    END IF;
    RETURN v_answer;
  END IF;

  IF v_import.status <> 'importing' OR v_import.importing_stopped IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'import_not_running');
  END IF;

  SELECT (SELECT pg_catalog.jsonb_agg(effect.value - 'column')
            FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS effect (value)),
         CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids ELSE '{}' END
    INTO v_staged, v_beside
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = p_row_number
     AND s.planned = 'new'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number);

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  -- The list decides whether the address stays with somebody else, so it has to be the one of the row
  -- that a member decided to add as a new person.
  IF (v_beside @> p_separate_from AND p_separate_from @> v_beside) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  -- No field comes twice (person_values), so containment both ways is the same list in any order.
  IF (v_staged @> p_values AND p_values @> v_staged) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  RETURN tenant_guard.create_person(p_tenant_id, v_identity, v_import.acting_profile_id, 'api',
    v_person || pg_catalog.jsonb_build_object('typed_email', private.crm_typed_email(p_values)), p_separate_from);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
