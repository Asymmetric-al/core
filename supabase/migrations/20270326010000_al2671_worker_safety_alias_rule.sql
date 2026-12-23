-- AL-2671 (foundation review FR-78): the alias rule for restricted and
-- high-risk workers covers every name the publish check withholds, and a rise
-- into those levels names its alias explicitly.
--
-- 1. One list of names. private.worker_known_names returns, for the workers it
--    is asked about, each name Core holds and where it comes from: the staff
--    display name, the legal name, the login profile's names, every profile
--    revision's name and the worker's own funds. The publish check
--    (private.withheld_folded_names_for_parties) and the alias rule both read
--    it. The publish check returns exactly what it returned before.
-- 2. One comparison. private.alias_repeats_name compares on the publish check's
--    fold: equal, or either text has two or more words and all of them are
--    among the other's.
-- 3. The rule. An UPDATE of a Party that raises the level into restricted or
--    high risk, raises restricted to high risk, or changes the alias at those
--    levels is refused (23514) when the alias repeats a known name. The legal
--    name is never accepted. Any other known name is accepted once staff
--    confirm that it is already a pseudonym. The rule does not run on any
--    other write: do-not-publish alone, a name edit, a lift and every other
--    column behave as before, and the earlier checks (an alias is present and
--    is not the legal name) still run on every write.
-- 4. A confirmation (private.worker_pseudonym_confirmations) is accepted only
--    when a legal name is on file and shares no word with the alias. It is
--    bound to that alias, it is asked for again at each rise, and the audit row
--    records that it was given, without a name.
-- 5. Commands. restrict_worker_publication and create_worker gain a signature
--    with p_alias_is_pseudonym and no default, so the Data API tells the calls
--    apart by argument name. In the new signature a rise needs its alias
--    typed. The earlier signatures stay for the running release and pass NULL.
-- 6. Import uses the same comparison for the legal name at validation and at
--    commit, with the codes it already has, and records a confirmation when the
--    alias shares no word with the legal name.
-- 7. public.worker_alias_warnings() lists, for staff who hold
--    safety.restrict_publication, the workers whose alias needs a decision:
--    the assignment id and the kinds of source, never a name.
--
-- Existing rows. This file writes no Party and adds no constraint to one. A
-- worker restricted earlier keeps every permitted write; the list above names
-- those to look at.
--
-- The running release. It calls the earlier signatures and reads each new
-- refusal by its message, which ends "needs a public alias" or "must differ
-- from the legal name", as one it already shows.
-- EXPAND-EXCEPTION: The one REVOKE on an existing object removes only this transaction's temporary CREATE on schema tenant_guard, which the owner needs to replace its functions. Every role ends with the privileges it had. issue=AL-2671
--
-- Locks: catalog locks on the replaced functions, and a brief SHARE ROW
-- EXCLUSIVE lock on public.tenants and public.parties while the new, empty
-- table's foreign keys are created. No existing row is read or written.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- statement and changes nothing, because the functions it replaces are no
-- longer the text it expects. This file has committed when this read-only
-- check is true (false, never an error, before it has):
--   SELECT to_regclass('private.worker_pseudonym_confirmations') IS NOT NULL
--      AND to_regprocedure('public.restrict_worker_publication(uuid,uuid,text,text,boolean,text,boolean)') IS NOT NULL
--      AND to_regprocedure('public.create_worker(uuid,text,text,text,text,text,text,uuid,text,boolean)') IS NOT NULL
--      AND to_regprocedure('public.worker_alias_warnings()') IS NOT NULL
--      AND position('require_distinct_worker_alias' IN pg_catalog.pg_get_functiondef(
--            'private.parties_alias_check()'::regprocedure)) > 0
--     AS committed;
-- When it is true and the ledger row is missing, follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is
-- missing", with this check and this file's version, 20270326010000. When it is
-- false, clear the cause and start a fresh dispatch.
--
-- Down: rollback_20270326010000_al2671_worker_safety_alias_rule.sql, after the
-- application release that calls the new signatures is rolled back. It restores
-- the replaced functions byte for byte and drops what this file adds. The
-- confirmations are lost; their audit rows stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The bodies below are written in full. Stop when one of them is no longer the
-- text they were written from.
DO $check$
DECLARE
  v_expected RECORD;
BEGIN
  FOR v_expected IN
    SELECT * FROM (VALUES
      ('private.withheld_folded_names_for_parties(uuid,uuid[])', '716c715f7c646835f8be31f72bbafade'),
      ('private.parties_alias_check()', '68147074a74f0a9170d6644fdbba19ab'),
      ('private.party_restricted_alias_check()', 'b6da583406ec962eb805eea66ad4670e'),
      ('private.import_create_person_or_fund(uuid,uuid,bigint)', '85a58ab25751ecc772f364d3eae44380'),
      ('tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)', '72994c75c326aaa795141ba8bf1df403'),
      ('tenant_guard.restrict_worker_publication(uuid,uuid,text,text,boolean,text)', 'cfc68c836a893033927cf6d55c23e81b'),
      ('tenant_guard.create_worker(uuid,text,text,text,text,text,text,uuid,text)', '99187227f1325e1558d7f09f9adaa0d8')
    ) AS f (signature, body)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.body THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE FUNCTION private.alias_repeats_name(p_alias text, p_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT COALESCE(
           f.alias <> '' AND f.name <> '' AND (
             f.alias = f.name
             OR (pg_catalog.strpos(f.alias, ' ') > 0
                 AND pg_catalog.string_to_array(f.alias, ' ') <@ pg_catalog.string_to_array(f.name, ' '))
             OR (pg_catalog.strpos(f.name, ' ') > 0
                 AND pg_catalog.string_to_array(f.name, ' ') <@ pg_catalog.string_to_array(f.alias, ' '))
           ),
           FALSE
         )
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_name) AS name) AS f;
$function$;
COMMENT ON FUNCTION private.alias_repeats_name(text, text) IS
  'Whether a public alias repeats a name, on the publish check''s fold: equal, or all the words of one with two or more words are among the other''s (AL-2671).';

CREATE FUNCTION private.alias_is_confirmable(p_alias text, p_legal_name text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT f.alias <> '' AND f.legal_name <> ''
         AND NOT (pg_catalog.string_to_array(f.alias, ' ') && pg_catalog.string_to_array(f.legal_name, ' '))
    FROM (SELECT private.fold_name_for_screening(p_alias) AS alias,
                 private.fold_name_for_screening(p_legal_name) AS legal_name) AS f;
$function$;
COMMENT ON FUNCTION private.alias_is_confirmable(text, text) IS
  'Whether an alias can be confirmed as a pseudonym: a legal name is given and the two share no word on the publish check''s fold (AL-2671).';

CREATE TABLE private.worker_pseudonym_confirmations (
  party_id UUID NOT NULL,
  tenant_id UUID NOT NULL,
  alias_folded TEXT NOT NULL,
  source TEXT NOT NULL,
  confirmed_by UUID,
  assignment_id UUID,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT worker_pseudonym_confirmations_pkey PRIMARY KEY (party_id),
  CONSTRAINT worker_pseudonym_confirmations_alias_check CHECK (alias_folded <> ''),
  CONSTRAINT worker_pseudonym_confirmations_source_check CHECK (source IN ('staff', 'import')),
  CONSTRAINT worker_pseudonym_confirmations_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES public.tenants (id) ON DELETE RESTRICT,
  CONSTRAINT worker_pseudonym_confirmations_party_same_tenant_fk
    FOREIGN KEY (tenant_id, party_id) REFERENCES public.parties (tenant_id, id) ON DELETE CASCADE
);
COMMENT ON TABLE private.worker_pseudonym_confirmations IS
  'The alias of a restricted or high-risk worker that staff, or an import, confirmed as a pseudonym (AL-2671). It counts for that folded alias only, and only while no legal name on file shares a word with it. Written by tenant_guard.restrict_worker_publication, tenant_guard.create_worker and private.import_create_person_or_fund.';
ALTER TABLE private.worker_pseudonym_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.worker_pseudonym_confirmations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.worker_pseudonym_confirmations FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.worker_pseudonym_confirmations
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT SELECT (party_id, tenant_id), DELETE,
      INSERT (party_id, tenant_id, alias_folded, source, confirmed_by, assignment_id)
  ON TABLE private.worker_pseudonym_confirmations TO tenant_guard;

CREATE FUNCTION private.worker_known_names(p_tenant_id uuid, p_party_ids uuid[])
 RETURNS TABLE(party_id uuid, source text, raw_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.id, 'display_name'::TEXT, p.display_name
    FROM public.parties AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.id = ANY (p_party_ids)
  UNION ALL
  SELECT pr.party_id, 'legal_name'::TEXT, pr.legal_name
    FROM private.party_restricted AS pr
   WHERE pr.tenant_id = p_tenant_id
     AND pr.party_id = ANY (p_party_ids)
     AND pr.legal_name IS NOT NULL
  UNION ALL
  SELECT al.party_id, 'profile'::TEXT, prof_name.val
    FROM public.account_links AS al
    JOIN public.profiles AS prof
      ON prof.user_id = al.user_id
    CROSS JOIN LATERAL (
      VALUES
        (prof.full_name),
        (prof.display_name),
        (CASE
           WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
            AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
             THEN pg_catalog.btrim(prof.first_name) || ' ' || pg_catalog.btrim(prof.last_name)
           ELSE NULL
         END),
        (CASE
           WHEN NULLIF(pg_catalog.btrim(COALESCE(prof.first_name, '')), '') IS NOT NULL
            AND NULLIF(pg_catalog.btrim(COALESCE(prof.last_name, '')), '') IS NOT NULL
             THEN pg_catalog.btrim(prof.last_name) || ', ' || pg_catalog.btrim(prof.first_name)
           ELSE NULL
         END)
    ) AS prof_name(val)
   WHERE al.tenant_id = p_tenant_id
     AND al.party_id = ANY (p_party_ids)
     AND prof_name.val IS NOT NULL
  UNION ALL
  SELECT m.party_id, 'profile_revision'::TEXT, rev.display_name
    FROM public.missionaries AS m
    JOIN public.ministry_profile_revisions AS rev
      ON rev.tenant_id = m.tenant_id
     AND rev.ministry_assignment_id = m.id
   WHERE m.tenant_id = p_tenant_id
     AND m.party_id = ANY (p_party_ids)
     AND rev.display_name IS NOT NULL
  UNION ALL
  SELECT m.party_id, 'fund'::TEXT, f.name
    FROM public.missionaries AS m
    JOIN public.funds AS f
      ON f.tenant_id = m.tenant_id
     AND f.missionary_id = m.id
     AND f.system_purpose IS NULL
   WHERE m.tenant_id = p_tenant_id
     AND m.party_id = ANY (p_party_ids)
     AND f.name IS NOT NULL;
$function$;
COMMENT ON FUNCTION private.worker_known_names(uuid, uuid[]) IS
  'Every name Core holds for the named Parties of one organization, with its source: display_name, legal_name, profile, profile_revision or fund (AL-2671). The one list that the publish check and the alias rule read. A NULL array names no Party.';

CREATE FUNCTION private.worker_alias_conflicts(p_tenant_id uuid, p_party_ids uuid[])
 RETURNS TABLE(party_id uuid, sources text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH workers AS (
    SELECT p.id,
           p.public_alias,
           EXISTS (SELECT 1
                     FROM private.worker_pseudonym_confirmations AS c
                    WHERE c.tenant_id = p.tenant_id
                      AND c.party_id = p.id
                      AND c.alias_folded = private.fold_name_for_screening(p.public_alias))
           AND NOT EXISTS (SELECT 1
                             FROM private.party_restricted AS r
                            WHERE r.tenant_id = p.tenant_id
                              AND r.party_id = p.id
                              AND r.legal_name IS NOT NULL
                              AND NOT private.alias_is_confirmable(p.public_alias, r.legal_name)) AS confirmed
      FROM public.parties AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.id = ANY (p_party_ids)
       AND p.security_level IN ('restricted', 'high_risk')
  )
  SELECT w.id, pg_catalog.array_agg(DISTINCT kn.source COLLATE "C" ORDER BY kn.source COLLATE "C")
    FROM private.worker_known_names(p_tenant_id, ARRAY(SELECT x.id FROM workers AS x)) AS kn
    JOIN workers AS w
      ON w.id = kn.party_id
   WHERE private.alias_repeats_name(w.public_alias, kn.raw_name)
     AND (kn.source = 'legal_name' OR NOT w.confirmed)
   GROUP BY w.id;
$function$;
COMMENT ON FUNCTION private.worker_alias_conflicts(uuid, uuid[]) IS
  'The restricted and high-risk workers among the named Parties whose public alias repeats a known name that no confirmation covers, with the kinds of source and no name (AL-2671).';

CREATE FUNCTION private.require_distinct_worker_alias(p_tenant_id uuid, p_party_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_sources TEXT[];
BEGIN
  SELECT c.sources
    INTO v_sources
    FROM private.worker_alias_conflicts(p_tenant_id, ARRAY[p_party_id]) AS c;
  IF 'legal_name' = ANY (v_sources) THEN
    RAISE EXCEPTION 'a restricted or high-risk worker''s public alias must differ from the legal name'
      USING ERRCODE = '23514';
  END IF;
  IF v_sources IS NOT NULL THEN
    RAISE EXCEPTION 'a name Core already holds for a restricted or high-risk worker is not an alias; the worker needs a public alias'
      USING ERRCODE = '23514', HINT = 'alias_repeats_known_name';
  END IF;
END;
$function$;
COMMENT ON FUNCTION private.require_distinct_worker_alias(uuid, uuid) IS
  'Refuses (23514) a restricted or high-risk worker whose public alias repeats a known name that no confirmation covers (AL-2671). The message names no name.';

CREATE FUNCTION private.require_confirmable_pseudonym(p_alias text, p_legal_name text)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
BEGIN
  IF private.normalize_safety_text(p_alias) IS NULL THEN
    RAISE EXCEPTION 'a restricted or high-risk worker needs a public alias' USING ERRCODE = '23514';
  END IF;
  IF private.alias_repeats_name(p_alias, p_legal_name) THEN
    RAISE EXCEPTION 'a restricted or high-risk worker''s public alias must differ from the legal name'
      USING ERRCODE = '23514';
  END IF;
  IF NOT private.alias_is_confirmable(p_alias, p_legal_name) THEN
    RAISE EXCEPTION 'this alias cannot be confirmed as a pseudonym; a restricted or high-risk worker needs a public alias'
      USING ERRCODE = '23514', HINT = 'alias_confirmation_refused';
  END IF;
END;
$function$;
COMMENT ON FUNCTION private.require_confirmable_pseudonym(text, text) IS
  'Refuses (23514) an alias that staff may not confirm as a pseudonym against this legal name (AL-2671). The message does not say why.';

REVOKE ALL ON FUNCTION
  private.alias_repeats_name(text, text),
  private.alias_is_confirmable(text, text),
  private.worker_known_names(uuid, uuid[]),
  private.worker_alias_conflicts(uuid, uuid[]),
  private.require_distinct_worker_alias(uuid, uuid),
  private.require_confirmable_pseudonym(text, text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.alias_repeats_name(text, text),
  private.alias_is_confirmable(text, text),
  private.require_distinct_worker_alias(uuid, uuid),
  private.require_confirmable_pseudonym(text, text)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.withheld_folded_names_for_parties(p_tenant_id uuid, p_party_ids uuid[] DEFAULT NULL::uuid[])
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH target_workers AS (
    SELECT p.id AS party_id,
           p.public_alias,
           p.do_not_publish,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.fold_name_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias,
           CASE
             WHEN p.do_not_publish IS FALSE
               THEN NULLIF(private.web_address_segment_for_screening(p.public_alias), '')
             ELSE NULL
           END AS allowed_alias_slug
      FROM public.missionaries AS m
      JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE m.tenant_id = p_tenant_id
       AND (p_party_ids IS NULL OR p.id = ANY (p_party_ids))
       AND (p.do_not_publish IS TRUE OR p.security_level IN ('restricted', 'high_risk'))
  ),
  raw_names AS (
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, kn.raw_name
      FROM private.worker_known_names(
             p_tenant_id, ARRAY(SELECT t.party_id FROM target_workers AS t)
           ) AS kn
      JOIN target_workers AS tw
        ON tw.party_id = kn.party_id
    UNION ALL
    SELECT tw.party_id, tw.allowed_alias, tw.allowed_alias_slug, tw.public_alias AS raw_name
      FROM target_workers AS tw
     WHERE tw.do_not_publish IS TRUE
       AND tw.public_alias IS NOT NULL
  ),
  folded_names AS (
    SELECT private.fold_name_for_screening(rn.raw_name) AS folded,
           private.web_address_segment_for_screening(rn.raw_name) AS addr_slug,
           rn.allowed_alias,
           rn.allowed_alias_slug
      FROM raw_names AS rn
     WHERE rn.raw_name IS NOT NULL
  ),
  patterns AS (
    SELECT ' ' || fn.folded || ' ' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
    UNION
    SELECT '-' || fn.addr_slug || '-' AS pat
      FROM folded_names AS fn
     WHERE pg_catalog.strpos(fn.folded, ' ') > 0
       AND pg_catalog.strpos(fn.addr_slug, '-') > 0
       AND (fn.allowed_alias IS NULL OR fn.folded <> fn.allowed_alias)
       AND (fn.allowed_alias_slug IS NULL OR fn.addr_slug <> fn.allowed_alias_slug)
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT pt.pat ORDER BY pt.pat), '{}'::TEXT[])
    FROM patterns AS pt;
$function$;

CREATE OR REPLACE FUNCTION private.parties_alias_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_problem TEXT;
BEGIN
  v_problem := private.party_alias_problem(NEW.id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.security_level IN ('restricted', 'high_risk')
     AND (OLD.security_level NOT IN ('restricted', 'high_risk')
          OR (OLD.security_level = 'restricted' AND NEW.security_level = 'high_risk')
          OR NEW.public_alias IS DISTINCT FROM OLD.public_alias) THEN
    PERFORM private.require_distinct_worker_alias(NEW.tenant_id, NEW.id);
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.party_restricted_alias_check()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_problem TEXT;
  v_alias TEXT;
  v_confirmed BOOLEAN;
BEGIN
  PERFORM 1 FROM public.parties AS p WHERE p.id = NEW.party_id FOR SHARE;
  v_problem := private.party_alias_problem(NEW.party_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' OR NEW.legal_name IS DISTINCT FROM OLD.legal_name THEN
    SELECT p.public_alias,
           EXISTS (SELECT 1
                     FROM private.worker_pseudonym_confirmations AS c
                    WHERE c.party_id = p.id
                      AND c.alias_folded = private.fold_name_for_screening(p.public_alias))
      INTO v_alias, v_confirmed
      FROM public.parties AS p
     WHERE p.id = NEW.party_id
       AND p.security_level IN ('restricted', 'high_risk');
    IF FOUND
       AND (private.alias_repeats_name(v_alias, NEW.legal_name)
            OR (v_confirmed AND NOT private.alias_is_confirmable(v_alias, NEW.legal_name))) THEN
      RAISE EXCEPTION 'a restricted or high-risk worker''s public alias must differ from the legal name'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  kinds CONSTANT TEXT[] := ARRAY['worker','fund','donor','gift'];
  slug CONSTANT TEXT := '^[A-Za-z0-9_-]{1,100}$';
  uuid_pattern CONSTANT TEXT := '^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$';
  amount_pattern CONSTANT TEXT := '^[1-9][0-9]{0,14}$';
  src TEXT;
  k TEXT := p_input->>'kind';
  ext TEXT := p_input->>'external_id';
  hash TEXT := encode(sha256(convert_to(p_input::text, 'UTF8')), 'hex');
  payload JSONB := p_input;
  allowed TEXT[];
  previous TEXT;
  binding private.import_bindings%ROWTYPE;
  ident RECORD;
  target UUID;
  entity UUID;
  target_entity UUID;
  name_key TEXT := CASE WHEN k = 'worker' THEN 'legal_name' ELSE 'name' END;
  normalized_name TEXT;
  normalized_alias TEXT;
  level_name TEXT;
  email_key TEXT;
  line JSONB;
  lines JSONB := '[]';
  pos INTEGER;
  ref TEXT;
  ref_kind TEXT;
  ref_id UUID;
  ref_party UUID;
  staged JSONB;
  v_donor_id UUID;
  total NUMERIC := 0;
  problem TEXT;
BEGIN
  SELECT b.source INTO STRICT src FROM private.import_batches b
   WHERE b.tenant_id = p_tenant_id AND b.id = p_batch_id AND b.state = 'validating';

  <<validate>>
  BEGIN
    allowed := ARRAY['kind','source','external_id'] || CASE k
      WHEN 'worker' THEN ARRAY['legal_name','alias','security_level','legal_entity_id']
      WHEN 'fund' THEN ARRAY['name','restriction_class','legal_entity_id']
      WHEN 'donor' THEN ARRAY['name','email','type']
      WHEN 'gift' THEN ARRAY['donor_ref','gift_date','currency','amount','is_anonymous','lines']
    END;
    IF k IS NULL OR NOT k = ANY(kinds)
       OR jsonb_typeof(p_input->'source') IS DISTINCT FROM 'string'
       OR p_input->>'source' IS DISTINCT FROM src
       OR jsonb_typeof(p_input->'external_id') IS DISTINCT FROM 'string'
       OR ext !~ slug OR p_input - allowed <> '{}'::jsonb THEN
      problem := 'invalid_row';
      EXIT validate;
    END IF;

    SELECT r.kind INTO previous FROM private.import_rows r
     WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
       AND r.row_no < p_row_no AND r.code IS NULL
     ORDER BY r.row_no DESC LIMIT 1;
    IF array_position(kinds, previous) > array_position(kinds, k) THEN
      problem := 'wrong_order';
      EXIT validate;
    END IF;
    IF EXISTS (SELECT FROM private.import_rows r WHERE r.tenant_id = p_tenant_id
        AND r.batch_id = p_batch_id AND r.code IS NULL AND r.external_id = ext) THEN
      problem := 'duplicate_id';
      EXIT validate;
    END IF;

    SELECT ib.* INTO binding FROM private.import_bindings ib
     WHERE ib.tenant_id = p_tenant_id AND ib.source = src AND ib.external_id = ext;
    IF FOUND AND (binding.kind <> k OR binding.row_hash <> hash OR binding.archived_at IS NOT NULL) THEN
      problem := 'binding_conflict';
      EXIT validate;
    END IF;
    SELECT e.target_type, e.target_id INTO ident FROM public.external_identifiers e
     WHERE e.tenant_id = p_tenant_id AND e.source = src AND e.external_id = ext;
    IF FOUND AND (ident.target_id IS DISTINCT FROM binding.target_id OR
       ident.target_type <> CASE WHEN k = 'worker' THEN 'missionary' ELSE k END) THEN
      problem := 'identifier_conflict';
      EXIT validate;
    END IF;
    target := coalesce(binding.target_id, gen_random_uuid());

    IF k <> 'gift' THEN
      IF jsonb_typeof(p_input->name_key) IS DISTINCT FROM 'string' THEN
        problem := 'invalid_name';
        EXIT validate;
      END IF;
      IF k = 'fund' THEN
        BEGIN
          normalized_name := private.normalize_fund_text(p_input->>'name');
        EXCEPTION WHEN invalid_parameter_value THEN
          problem := 'fund_text_invalid_characters';
          EXIT validate;
        END;
        IF char_length(normalized_name) NOT BETWEEN 1 AND 160
           OR private.normalize_safety_text(normalized_name) IS NULL THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      ELSE
        normalized_name := private.normalize_safety_text(p_input->>name_key);
        IF normalized_name IS NULL OR char_length(normalized_name) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
      END IF;
    END IF;
    IF k = 'donor' AND coalesce(p_input->'type', 'null')
       NOT IN ('null','"individual"','"church"','"foundation"','"organization"') THEN
      problem := 'invalid_donor_type';
      EXIT validate;
    END IF;
    IF k IN ('worker','fund') THEN
      -- An exact repeat with no explicit entity inherits it from the live target below.
      IF binding.target_id IS NULL OR p_input->>'legal_entity_id' IS NOT NULL THEN
        IF p_input->>'legal_entity_id' IS NULL THEN
          SELECT (array_agg(e.id))[1] INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id HAVING count(*) = 1;
        ELSIF p_input->>'legal_entity_id' ~ uuid_pattern THEN
          SELECT e.id INTO entity FROM public.legal_entities e
           WHERE e.tenant_id = p_tenant_id AND e.id = (p_input->>'legal_entity_id')::uuid;
        END IF;
        IF entity IS NULL THEN
          problem := 'invalid_entity';
          EXIT validate;
        END IF;
      END IF;
      IF k = 'worker' THEN
        level_name := coalesce(p_input->>'security_level', 'standard');
        IF level_name NOT IN ('standard','sensitive','restricted','high_risk')
           OR jsonb_typeof(p_input->'alias') NOT IN ('string','null') THEN
          problem := 'invalid_worker';
          EXIT validate;
        END IF;
        normalized_alias := private.normalize_safety_text(p_input->>'alias');
        IF char_length(normalized_alias) > 200 THEN
          problem := 'invalid_name';
          EXIT validate;
        END IF;
        IF level_name IN ('restricted','high_risk') AND (
           normalized_alias IS NULL OR
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_alias,'NFKC'))) =
           lower(private.normalize_safety_text(pg_catalog.normalize(normalized_name,'NFKC'))) OR
           private.alias_repeats_name(normalized_alias, normalized_name)) THEN
          problem := 'distinct_alias_required';
          EXIT validate;
        END IF;
        payload := payload || jsonb_build_object('security_level',level_name,
          'security_level_source',CASE WHEN p_input->>'security_level' IS NULL THEN 'unreviewed_default' ELSE 'manual' END);
      ELSIF coalesce(p_input->>'restriction_class','') NOT IN ('unrestricted','purpose_restricted') THEN
        problem := 'invalid_restriction';
        EXIT validate;
      END IF;
    ELSIF k = 'donor' AND p_input->>'email' IS NOT NULL THEN
      email_key := public.normalize_email(p_input->>'email');
      IF jsonb_typeof(p_input->'email') <> 'string' OR email_key IS NULL OR octet_length(email_key) > 254
         OR email_key !~ '^[^[:space:]@]+@[^[:space:]@]+$' THEN
        problem := 'invalid_email';
        EXIT validate;
      END IF;
      IF EXISTS (SELECT FROM private.import_rows r
          WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id AND r.code IS NULL
            AND r.kind = 'donor' AND public.normalize_email(r.payload->>'email') = email_key)
         OR EXISTS (SELECT FROM public.donors d WHERE d.tenant_id = p_tenant_id
              AND d.email_normalized = email_key AND d.id IS DISTINCT FROM binding.target_id) THEN
        problem := 'email_conflict';
        EXIT validate;
      END IF;
    END IF;
    IF k = 'gift' THEN
      IF jsonb_typeof(p_input->'amount') IS DISTINCT FROM 'string'
         OR p_input->>'amount' !~ amount_pattern
         OR jsonb_typeof(p_input->'is_anonymous') IS DISTINCT FROM 'boolean'
         OR coalesce(p_input->>'currency','') !~ '^[a-z]{3}$'
         OR coalesce(p_input->>'gift_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         OR NOT pg_input_is_valid(p_input->>'gift_date','date')
         OR jsonb_typeof(p_input->'lines') IS DISTINCT FROM 'array' THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
      IF jsonb_array_length(p_input->'lines') NOT BETWEEN 1 AND 20 THEN
        problem := 'invalid_gift';
        EXIT validate;
      END IF;
    END IF;

    -- Position zero is the donor. Reuse the same live-target checks for
    -- repeats of an owner row, even when no gift references that owner.
    IF k = 'gift' OR binding.target_id IS NOT NULL THEN
      FOR pos IN 0..coalesce(jsonb_array_length(p_input->'lines'),0) LOOP
        ref_party := NULL;
        target_entity := NULL;
        staged := NULL;
        IF k <> 'gift' THEN
          ref_kind := k;
          ref_id := binding.target_id;
          ref_party := binding.party_id;
        ELSE
          IF pos = 0 THEN
            ref_kind := 'donor';
            ref := p_input->>'donor_ref';
          ELSE
            line := p_input->'lines'->(pos-1);
            IF jsonb_typeof(line) IS DISTINCT FROM 'object' THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            ref_kind := line->>'kind';
            ref := line->>'target_ref';
            IF coalesce(ref_kind,'') NOT IN ('worker','fund')
               OR line - ARRAY['kind','target_ref','amount'] <> '{}'::jsonb
               OR jsonb_typeof(line->'amount') IS DISTINCT FROM 'string'
               OR line->>'amount' !~ amount_pattern THEN
              problem := 'invalid_allocation';
              EXIT validate;
            END IF;
            total := total + (line->>'amount')::numeric;
          END IF;
          IF left(ref,4) = 'ext:' AND substr(ref,5) ~ slug THEN
            SELECT r.payload INTO staged FROM private.import_rows r
             WHERE r.tenant_id = p_tenant_id AND r.batch_id = p_batch_id
               AND r.external_id = substr(ref,5) AND r.code IS NULL
               AND r.kind = ref_kind AND r.row_no < p_row_no;
            -- Only a new staged owner can be used without a live target.
            IF FOUND AND NOT EXISTS (
              SELECT FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5)
            ) THEN
              ref_id := (staged->>'id')::uuid;
              target_entity := (staged->>'legal_entity_id')::uuid;
            ELSE
              SELECT ib.target_id, ib.party_id INTO ref_id, ref_party
                FROM private.import_bindings ib
               WHERE ib.tenant_id = p_tenant_id AND ib.source = src
                 AND ib.external_id = substr(ref,5) AND ib.kind = ref_kind
                 AND ib.archived_at IS NULL
                 AND (staged IS NULL OR ib.target_id = (staged->>'id')::uuid)
                 AND NOT EXISTS (SELECT FROM public.external_identifiers e
                   WHERE e.tenant_id = p_tenant_id AND e.source = src
                     AND e.external_id = ib.external_id AND (e.target_id <> ib.target_id
                       OR e.target_type <> CASE WHEN ref_kind = 'worker' THEN 'missionary' ELSE ref_kind END));
              staged := NULL;
            END IF;
          ELSIF left(ref,5) = 'core:' AND substr(ref,6) ~ uuid_pattern THEN
            ref_id := substr(ref,6)::uuid;
          ELSE
            problem := 'invalid_reference';
            EXIT validate;
          END IF;
        END IF;

        IF staged IS NULL THEN
          IF ref_kind = 'donor' THEN
            SELECT d.id INTO ref_id FROM public.donors d
              JOIN public.parties p ON p.tenant_id = d.tenant_id AND p.id = d.party_id
             WHERE d.tenant_id = p_tenant_id AND d.id = ref_id AND d.status = 'active'
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSIF ref_kind = 'worker' THEN
            SELECT m.id, m.legal_entity_id INTO ref_id, target_entity FROM public.missionaries m
              JOIN public.parties p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
             WHERE m.tenant_id = p_tenant_id AND m.id = ref_id
               AND (ref_party IS NULL OR p.id = ref_party) AND p.import_archived_at IS NULL;
          ELSE
            SELECT f.id, f.legal_entity_id INTO ref_id, target_entity FROM public.funds f
             WHERE f.tenant_id = p_tenant_id AND f.id = ref_id AND f.is_active
               AND NOT f.is_reserved_fee_cover AND f.system_purpose IS NULL;
          END IF;
        END IF;
        IF ref_id IS NULL THEN
          problem := 'target_unavailable';
          EXIT validate;
        END IF;
        IF ref_kind = 'donor' THEN
          v_donor_id := ref_id;
        ELSE
          entity := coalesce(entity,target_entity);
          IF target_entity IS NULL OR target_entity <> entity THEN
            problem := 'entity_mismatch';
            EXIT validate;
          END IF;
          IF k = 'gift' THEN
            lines := lines || jsonb_build_array(line || jsonb_build_object('target_ref',ref_id));
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF k IN ('worker','fund') THEN
      payload := payload || jsonb_build_object('legal_entity_id',entity);
    ELSIF k = 'gift' THEN
      IF total <> (p_input->>'amount')::numeric THEN
        problem := 'allocation_sum';
        EXIT validate;
      END IF;
      IF NOT EXISTS (SELECT FROM public.legal_entities e
          WHERE e.tenant_id = p_tenant_id AND e.id = entity AND e.currency = p_input->>'currency') THEN
        problem := 'currency_mismatch';
        EXIT validate;
      END IF;
      IF binding.target_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.posted_gifts g
         WHERE g.tenant_id = p_tenant_id AND g.id = target AND g.posting_kind = 'import'
           AND g.legal_entity_id = entity AND g.donor_id = v_donor_id
           AND g.source_occurrence_key = src || ':' || ext
           AND (SELECT jsonb_agg(jsonb_build_object(
                       'kind',CASE WHEN l.missionary_id IS NULL THEN 'fund' ELSE 'worker' END,
                       'target_ref',coalesce(l.missionary_id,l.fund_id),'amount',l.amount::text)
                       ORDER BY l.line_number)
                  FROM public.posted_gift_lines l
                 WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id) = lines
      ) THEN
        problem := 'binding_conflict';
        EXIT validate;
      END IF;
      payload := payload || jsonb_build_object('donor_ref',v_donor_id,'lines',lines,'legal_entity_id',entity);
    END IF;
  END validate;

  IF problem IS NOT NULL THEN
    RETURN jsonb_build_object('kind',NULL,'external_id',NULL,'payload',NULL,'row_hash',hash,'code',problem);
  END IF;
  RETURN jsonb_build_object('kind',k,'external_id',ext,'payload',payload || jsonb_build_object('id',target),
                            'row_hash',hash,'code',NULL);
END;
$function$;

CREATE OR REPLACE FUNCTION private.import_create_person_or_fund(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_entered UUID;
  v_batch RECORD;
  v_row RECORD;
  v_payload JSONB;
  v_source TEXT;
  v_external TEXT;
  v_target UUID;
  v_party UUID;
  v_entity UUID;
  v_entity_currency TEXT;
  v_entity_ids UUID[];
  v_entity_currencies TEXT[];
  v_level TEXT;
  v_level_source TEXT;
  v_alias TEXT;
  v_legal_name TEXT;
  v_name TEXT;
  v_email TEXT;
  v_restriction_class TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF p_tenant_id IS NULL OR (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'import_create_person_or_fund: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  SELECT b.state, b.phase, b.source
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  IF NOT FOUND OR v_batch.state <> 'committing' OR v_batch.phase <> 'apply' THEN
    RAISE EXCEPTION 'import_batch_not_applying'
      USING ERRCODE = '55000';
  END IF;

  SELECT r.kind, r.external_id, r.payload, r.code
    INTO v_row
    FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no = p_row_no;

  IF NOT FOUND
     OR v_row.code IS NOT NULL
     OR v_row.kind IS NULL
     OR v_row.kind NOT IN ('worker', 'fund', 'donor')
     OR pg_catalog.jsonb_typeof(v_row.payload) IS DISTINCT FROM 'object'
     OR (v_row.payload ->> 'kind') IS DISTINCT FROM v_row.kind
     OR (v_row.payload ->> 'external_id') IS DISTINCT FROM v_row.external_id
     OR (v_row.payload ->> 'id') IS NULL
     OR (v_row.payload ->> 'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
  END IF;

  v_payload := v_row.payload;
  v_source := v_payload ->> 'source';
  v_external := v_row.external_id;
  v_target := (v_payload ->> 'id')::UUID;

  IF v_source IS NULL OR v_source !~ '^[A-Za-z0-9_-]{1,100}$'
     OR v_external IS NULL OR v_external !~ '^[A-Za-z0-9_-]{1,100}$' THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.external_identifiers AS x
     WHERE x.tenant_id = p_tenant_id
       AND x.source = v_source
       AND x.external_id = v_external
  ) THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'external_identifier_conflict');
  END IF;

  IF (v_row.kind = 'worker' AND EXISTS (SELECT 1 FROM public.missionaries AS m WHERE m.id = v_target))
     OR (v_row.kind = 'donor' AND EXISTS (SELECT 1 FROM public.donors AS d WHERE d.id = v_target))
     OR (v_row.kind = 'fund' AND EXISTS (SELECT 1 FROM public.funds AS f WHERE f.id = v_target)) THEN
    RETURN pg_catalog.jsonb_build_object('problem', 'target_conflict');
  END IF;

  IF v_row.kind IN ('worker', 'fund') THEN
    IF NULLIF(v_payload ->> 'legal_entity_id', '') IS NOT NULL THEN
      IF (v_payload ->> 'legal_entity_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
      END IF;

      SELECT le.id, le.currency
        INTO v_entity, v_entity_currency
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id
         AND le.id = (v_payload ->> 'legal_entity_id')::UUID
         FOR SHARE;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'legal_entity_not_found');
      END IF;
    ELSE
      SELECT pg_catalog.array_agg(e.id), pg_catalog.array_agg(e.currency)
        INTO v_entity_ids, v_entity_currencies
        FROM (
          SELECT le.id, le.currency
            FROM public.legal_entities AS le
           WHERE le.tenant_id = p_tenant_id
           ORDER BY le.id
             FOR SHARE
        ) AS e;

      IF COALESCE(pg_catalog.cardinality(v_entity_ids), 0) <> 1 THEN
        RETURN pg_catalog.jsonb_build_object('problem', 'legal_entity_required');
      END IF;

      v_entity := v_entity_ids[1];
      v_entity_currency := v_entity_currencies[1];
    END IF;
  END IF;

  IF v_row.kind = 'worker' THEN
    v_legal_name := private.normalize_safety_text(v_payload ->> 'legal_name');
    v_alias := private.normalize_safety_text(v_payload ->> 'alias');
    v_level := COALESCE(NULLIF(v_payload ->> 'security_level', ''), 'standard');
    v_level_source := COALESCE(
      NULLIF(v_payload ->> 'security_level_source', ''),
      CASE WHEN NULLIF(v_payload ->> 'security_level', '') IS NULL THEN 'unreviewed_default' ELSE 'manual' END
    );

    IF v_legal_name IS NULL
       OR pg_catalog.char_length(v_legal_name) > 200
       OR (v_alias IS NOT NULL AND pg_catalog.char_length(v_alias) > 200)
       OR v_level NOT IN ('standard', 'sensitive', 'restricted', 'high_risk')
       OR v_level_source NOT IN ('manual', 'unreviewed_default')
       OR (v_level_source = 'unreviewed_default' AND v_level <> 'standard') THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    IF v_level IN ('restricted', 'high_risk')
       AND (
         v_alias IS NULL
         OR pg_catalog.lower(private.normalize_safety_text(pg_catalog.normalize(v_alias, 'NFKC')))
          = pg_catalog.lower(private.normalize_safety_text(pg_catalog.normalize(v_legal_name, 'NFKC')))
         OR private.alias_repeats_name(v_alias, v_legal_name)
       ) THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'worker_alias_invalid');
    END IF;

    INSERT INTO public.parties (
      tenant_id,
      display_name,
      security_level,
      security_level_source,
      public_alias,
      import_batch_id,
      created_at,
      updated_at
    )
    VALUES (
      p_tenant_id,
      COALESCE(v_alias, 'Imported worker'),
      v_level,
      v_level_source,
      v_alias,
      p_batch_id,
      v_now,
      v_now
    )
    RETURNING id INTO v_party;

    INSERT INTO private.party_restricted (party_id, tenant_id, legal_name, created_at, updated_at)
    VALUES (v_party, p_tenant_id, v_legal_name, v_now, v_now);

    IF v_level IN ('restricted', 'high_risk') AND private.alias_is_confirmable(v_alias, v_legal_name) THEN
      INSERT INTO private.worker_pseudonym_confirmations (party_id, tenant_id, alias_folded, source, confirmed_at)
      VALUES (v_party, p_tenant_id, private.fold_name_for_screening(v_alias), 'import', v_now);
    END IF;

    INSERT INTO public.missionaries (id, tenant_id, party_id, legal_entity_id, import_batch_id)
    VALUES (v_target, p_tenant_id, v_party, v_entity, p_batch_id);

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, missionary_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'missionary', v_target, v_target, p_batch_id);
  ELSIF v_row.kind = 'donor' THEN
    v_name := private.normalize_safety_text(v_payload ->> 'name');
    v_email := NULLIF(pg_catalog.btrim(v_payload ->> 'email'), '');

    IF v_name IS NULL OR pg_catalog.char_length(v_name) > 200
       OR v_payload ->> 'type' NOT IN ('individual', 'church', 'foundation', 'organization') THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    IF v_email IS NOT NULL AND EXISTS (
      SELECT 1
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant_id
         AND d.email_normalized = public.normalize_email(v_email)
    ) THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'donor_email_conflict');
    END IF;

    INSERT INTO public.parties (tenant_id, display_name, import_batch_id, created_at, updated_at)
    VALUES (p_tenant_id, v_name, p_batch_id, v_now, v_now)
    RETURNING id INTO v_party;

    INSERT INTO public.donors (
      id, tenant_id, party_id, ministry_assignment_id, name, email, type, status, import_batch_id, created_at, updated_at
    )
    VALUES (v_target, p_tenant_id, v_party, NULL, v_name, v_email, v_payload ->> 'type', 'active', p_batch_id, v_now, v_now);

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, donor_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'donor', v_target, v_target, p_batch_id);
  ELSE
    BEGIN
      v_name := private.normalize_fund_text(v_payload ->> 'name');
    EXCEPTION WHEN invalid_parameter_value THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'fund_text_invalid_characters');
    END;
    v_restriction_class := COALESCE(NULLIF(pg_catalog.btrim(v_payload ->> 'restriction_class'), ''), 'unrestricted');

    IF v_name IS NULL
       OR pg_catalog.char_length(
            pg_catalog.regexp_replace(v_name, E'[​‌‍⁠﻿]', '', 'g')
          ) < 1
       OR pg_catalog.char_length(v_name) NOT BETWEEN 1 AND 160
       OR v_restriction_class NOT IN ('unrestricted', 'purpose_restricted') THEN
      RETURN pg_catalog.jsonb_build_object('problem', 'invalid_staged_row');
    END IF;

    INSERT INTO public.funds (
      id,
      tenant_id,
      legal_entity_id,
      name,
      currency,
      fund_kind,
      public_visibility,
      restriction_class,
      is_active,
      import_batch_id,
      created_at,
      updated_at
    )
    VALUES (
      v_target,
      p_tenant_id,
      v_entity,
      v_name,
      v_entity_currency,
      'organization',
      'hidden',
      v_restriction_class,
      TRUE,
      p_batch_id,
      v_now,
      v_now
    );

    INSERT INTO public.external_identifiers (
      tenant_id, source, external_id, target_type, target_id, fund_id, import_batch_id
    )
    VALUES (p_tenant_id, v_source, v_external, 'fund', v_target, v_target, p_batch_id);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'target_id', v_target,
    'party_id', v_party,
    'source', v_source,
    'external_id', v_external
  );
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.restrict_worker_publication(p_tenant_id uuid, p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean, p_reason text, p_alias_is_pseudonym boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_request_tenant_id UUID;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_party RECORD;
  v_open_gifts uuid[];
  v_gift_id uuid;
  v_levels TEXT[];
  v_after RECORD;
  v_alias TEXT;
  v_level TEXT;
  v_rises BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM v_ctx.tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  v_alias := private.normalize_safety_text(p_public_alias);
  v_levels := ARRAY['standard', 'sensitive', 'restricted', 'high_risk'];
  IF p_security_level IS NOT NULL AND NOT (p_security_level = ANY (v_levels)) THEN
    RAISE EXCEPTION 'Unknown security level' USING ERRCODE = '22023';
  END IF;
  IF p_do_not_publish IS FALSE THEN
    RAISE EXCEPTION 'Clearing do-not-publish is lift_worker_restriction''s' USING ERRCODE = '22023';
  END IF;
  IF p_security_level IS NULL AND v_alias IS NULL AND p_do_not_publish IS NULL THEN
    RAISE EXCEPTION 'Nothing to change' USING ERRCODE = '22023';
  END IF;

  FOR attempt IN 1..5 LOOP
    BEGIN
      SELECT COALESCE(array_agg(g.id ORDER BY g.id),'{}'::uuid[]) INTO v_open_gifts
        FROM (SELECT s.id FROM public.staged_gifts s
               WHERE s.tenant_id=p_tenant_id AND s.id IN (SELECT private.open_gifts_for_worker_party(p_tenant_id,p_party_id))
               ORDER BY s.id FOR UPDATE OF s) g;
      PERFORM p.id FROM public.parties p WHERE p.tenant_id=p_tenant_id
       AND (p.id=p_party_id OR p.id IN (
         SELECT m.party_id FROM public.staged_gift_allocations a
         LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(a.tenant_id,a.fund_id)
         JOIN public.missionaries m ON (m.tenant_id,m.id)=(a.tenant_id,COALESCE(a.missionary_id,f.missionary_id))
         WHERE a.tenant_id=p_tenant_id AND a.staged_gift_id=ANY(v_open_gifts)))
       ORDER BY p.id FOR UPDATE OF p;
      IF EXISTS (SELECT 1 FROM private.open_gifts_for_worker_party(p_tenant_id,p_party_id) id
                  WHERE NOT (id = ANY(v_open_gifts))) THEN
        RAISE EXCEPTION 'Worker gift set changed' USING ERRCODE='P6001';
      END IF;
      EXIT;
    EXCEPTION WHEN SQLSTATE 'P6001' THEN
      IF attempt=5 THEN RAISE EXCEPTION 'Worker gifts changed during restriction. Retry.' USING ERRCODE='40001'; END IF;
    END;
  END LOOP;
  SELECT p.id, p.security_level, p.security_level_source, p.public_alias, p.do_not_publish
    INTO v_party
    FROM public.parties AS p
   WHERE p.id = p_party_id
     AND p.tenant_id = v_ctx.tenant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No Party with that id in this organization' USING ERRCODE = 'P0002';
  END IF;
  IF p_security_level IS NOT NULL
     AND pg_catalog.array_position(v_levels, p_security_level) < pg_catalog.array_position(v_levels, v_party.security_level) THEN
    RAISE EXCEPTION 'Lowering a level is lift_worker_restriction''s' USING ERRCODE = '22023';
  END IF;

  v_level := COALESCE(p_security_level, v_party.security_level);
  v_rises := v_level IN ('restricted', 'high_risk')
             AND pg_catalog.array_position(v_levels, v_level) > pg_catalog.array_position(v_levels, v_party.security_level);
  IF p_alias_is_pseudonym AND v_level NOT IN ('restricted', 'high_risk') THEN
    RAISE EXCEPTION 'Only a restricted or high-risk worker''s alias is confirmed as a pseudonym'
      USING ERRCODE = '22023';
  END IF;
  IF p_alias_is_pseudonym IS NOT NULL AND v_alias IS NULL AND (v_rises OR p_alias_is_pseudonym) THEN
    RAISE EXCEPTION 'a restricted or high-risk worker needs a public alias' USING ERRCODE = '23514';
  END IF;
  IF p_alias_is_pseudonym THEN
    PERFORM private.require_confirmable_pseudonym(
      v_alias,
      (SELECT r.legal_name FROM private.party_restricted AS r WHERE r.party_id = v_party.id)
    );
  END IF;
  IF p_alias_is_pseudonym
     OR (p_alias_is_pseudonym IS FALSE
         AND (v_rises OR (v_alias IS NOT NULL AND v_alias IS DISTINCT FROM v_party.public_alias))) THEN
    DELETE FROM private.worker_pseudonym_confirmations AS c WHERE c.party_id = v_party.id;
  END IF;
  IF p_alias_is_pseudonym THEN
    INSERT INTO private.worker_pseudonym_confirmations
      (party_id, tenant_id, alias_folded, source, confirmed_by, assignment_id)
    VALUES (v_party.id, v_ctx.tenant_id, private.fold_name_for_screening(v_alias), 'staff',
            v_ctx.actor_id, v_ctx.assignment_id);
  END IF;

  UPDATE public.parties AS p
     SET security_level = COALESCE(p_security_level, p.security_level),
         security_level_source = CASE WHEN p_security_level IS NULL THEN p.security_level_source ELSE 'manual' END,
         public_alias = COALESCE(v_alias, p.public_alias),
         do_not_publish = COALESCE(p_do_not_publish, p.do_not_publish),
         updated_at = pg_catalog.now()
   WHERE p.id = v_party.id
  RETURNING p.security_level, p.security_level_source, p.public_alias, p.do_not_publish INTO v_after;

  IF p_alias_is_pseudonym IS FALSE AND v_alias IS NOT NULL THEN
    PERFORM private.require_distinct_worker_alias(v_ctx.tenant_id, v_party.id);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_publication_restricted',
    'party',
    v_party.id::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'before', pg_catalog.jsonb_build_object(
        'security_level', v_party.security_level,
        'security_level_source', v_party.security_level_source,
        'do_not_publish', v_party.do_not_publish
      ),
      'after', pg_catalog.jsonb_build_object(
        'security_level', v_after.security_level,
        'security_level_source', v_after.security_level_source,
        'do_not_publish', v_after.do_not_publish
      ),
      'alias_changed', private.normalize_safety_text(v_party.public_alias)
                       IS DISTINCT FROM private.normalize_safety_text(v_after.public_alias)
    ) || CASE
      WHEN p_alias_is_pseudonym THEN pg_catalog.jsonb_build_object('alias_confirmed_as_pseudonym', true)
      ELSE '{}'::JSONB
    END
  );

  IF p_security_level IS NOT NULL AND p_security_level NOT IN ('standard','sensitive')
     AND v_party.security_level IS DISTINCT FROM p_security_level THEN
    FOREACH v_gift_id IN ARRAY v_open_gifts LOOP
      PERFORM private.hold_restricted_gift_lines(p_tenant_id,v_gift_id,true);
    END LOOP;
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'party_id', v_party.id,
    'security_level', v_after.security_level,
    'security_level_source', v_after.security_level_source,
    'do_not_publish', v_after.do_not_publish
  );
END;
$function$;
COMMENT ON FUNCTION tenant_guard.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean) IS
  'Human command (plan 5.4, AL-2678; AL-2671): raises or confirms a worker''s level, sets the alias or do-not-publish. A rise into restricted or high risk names its alias. p_alias_is_pseudonym true confirms that alias as a pseudonym, false does not, NULL is the earlier signature''s call. Needs safety.restrict_publication and a reason.';

CREATE FUNCTION tenant_guard.create_worker(p_tenant_id uuid, p_display_name text, p_legal_name text, p_real_country text, p_precise_location text, p_security_level text, p_public_alias text, p_legal_entity_id uuid, p_reason text, p_alias_is_pseudonym boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_reason TEXT;
  v_display TEXT;
  v_party UUID;
  v_worker UUID;
  v_identity JSONB;
  v_restricted BOOLEAN;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');

  v_reason := private.normalize_safety_text(p_reason);
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'A reason is required' USING ERRCODE = '22023';
  END IF;
  v_display := private.normalize_safety_text(p_display_name);
  IF v_display IS NULL THEN
    RAISE EXCEPTION 'A display name is required' USING ERRCODE = '22023';
  END IF;
  IF private.normalize_safety_text(p_legal_name) IS NULL THEN
    RAISE EXCEPTION 'A legal name is required' USING ERRCODE = '22023';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);
  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;
  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR ('safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_restricted := COALESCE(p_security_level IN ('restricted', 'high_risk'), FALSE);
  IF p_alias_is_pseudonym AND NOT v_restricted THEN
    RAISE EXCEPTION 'Only a restricted or high-risk worker''s alias is confirmed as a pseudonym'
      USING ERRCODE = '22023';
  END IF;
  IF p_alias_is_pseudonym THEN
    PERFORM private.require_confirmable_pseudonym(p_public_alias, p_legal_name);
  ELSIF v_restricted AND private.alias_repeats_name(p_public_alias, p_legal_name) THEN
    RAISE EXCEPTION 'a restricted or high-risk worker''s public alias must differ from the legal name'
      USING ERRCODE = '23514';
  END IF;

  SELECT w.party_id, w.assignment_id
    INTO v_party, v_worker
    FROM private.insert_worker(v_ctx.tenant_id, v_display, p_legal_entity_id) AS w;

  IF p_alias_is_pseudonym THEN
    INSERT INTO private.worker_pseudonym_confirmations
      (party_id, tenant_id, alias_folded, source, confirmed_by, assignment_id)
    VALUES (v_party, v_ctx.tenant_id, private.fold_name_for_screening(p_public_alias), 'staff',
            v_ctx.actor_id, v_ctx.assignment_id);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'worker_created',
    'party',
    v_party::TEXT,
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'worker_id', v_worker
    ) || CASE
      WHEN p_alias_is_pseudonym THEN pg_catalog.jsonb_build_object('alias_confirmed_as_pseudonym', true)
      ELSE '{}'::JSONB
    END
  );

  v_identity := tenant_guard.set_worker_identity(
    v_ctx.tenant_id, v_party, p_legal_name, p_real_country, p_precise_location,
    v_display, p_security_level, p_public_alias, p_reason
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id,
    'party_id', v_party,
    'assignment_id', v_worker,
    'security_level', v_identity->>'security_level',
    'security_level_source', v_identity->>'security_level_source'
  );
END;
$function$;
COMMENT ON FUNCTION tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean) IS
  'Human command (AL-2678, WP5 rest part B; AL-2671): staff with safety.restrict_publication add a worker with no login: one Party and worker row, worker_created, then set_worker_identity. p_alias_is_pseudonym true confirms the alias as a pseudonym, checked against p_legal_name; false or NULL does not. The legal name is in no answer.';

REVOKE ALL ON FUNCTION
  tenant_guard.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean),
  tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean),
  tenant_guard.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.restrict_worker_publication(p_tenant_id uuid, p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  RETURN tenant_guard.restrict_worker_publication(
    p_tenant_id, p_party_id, p_security_level, p_public_alias, p_do_not_publish, p_reason, NULL::BOOLEAN
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.create_worker(p_tenant_id uuid, p_display_name text, p_legal_name text, p_real_country text, p_precise_location text, p_security_level text, p_public_alias text, p_legal_entity_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication');
  RETURN tenant_guard.create_worker(
    p_tenant_id, p_display_name, p_legal_name, p_real_country, p_precise_location,
    p_security_level, p_public_alias, p_legal_entity_id, p_reason, NULL::BOOLEAN
  );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.restrict_worker_publication(p_tenant_id uuid, p_party_id uuid, p_security_level text, p_public_alias text, p_do_not_publish boolean, p_reason text, p_alias_is_pseudonym boolean)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.restrict_worker_publication(
    p_tenant_id, p_party_id, p_security_level, p_public_alias, p_do_not_publish, p_reason, p_alias_is_pseudonym
  );
$function$;
COMMENT ON FUNCTION public.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean) IS
  'Wrapper of tenant_guard.restrict_worker_publication for the Data API (AL-2671). Runs as the caller; EXECUTE for authenticated only.';

CREATE FUNCTION public.create_worker(p_tenant_id uuid, p_display_name text, p_legal_name text, p_real_country text, p_precise_location text, p_security_level text, p_public_alias text, p_legal_entity_id uuid, p_reason text, p_alias_is_pseudonym boolean)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.create_worker(
    p_tenant_id, p_display_name, p_legal_name, p_real_country, p_precise_location,
    p_security_level, p_public_alias, p_legal_entity_id, p_reason, p_alias_is_pseudonym
  );
$function$;
COMMENT ON FUNCTION public.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean) IS
  'Wrapper of tenant_guard.create_worker for the Data API (AL-2671). Runs as the caller; EXECUTE for authenticated only.';

CREATE FUNCTION public.worker_alias_warnings()
 RETURNS TABLE(assignment_id uuid, sources text[])
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id UUID := authz.current_tenant_id();
BEGIN
  IF v_tenant_id IS NULL OR authz.assignment_holds('safety.restrict_publication') IS NOT TRUE THEN
    RAISE EXCEPTION 'The caller does not hold the capability this list requires' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT m.id, c.sources
      FROM private.worker_alias_conflicts(
             v_tenant_id,
             ARRAY(SELECT p.id
                     FROM public.parties AS p
                    WHERE p.tenant_id = v_tenant_id
                      AND p.security_level IN ('restricted', 'high_risk')
                      AND p.import_archived_at IS NULL)
           ) AS c
      JOIN public.missionaries AS m
        ON m.tenant_id = v_tenant_id
       AND m.party_id = c.party_id
     ORDER BY m.id;
END;
$function$;
COMMENT ON FUNCTION public.worker_alias_warnings() IS
  'Restricted and high-risk workers of the request''s organization whose public alias needs a decision, for staff who hold safety.restrict_publication (42501 otherwise): the assignment id and the kinds of source, never a name (AL-2671).';

REVOKE ALL ON FUNCTION
  public.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean),
  public.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean),
  public.worker_alias_warnings()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.restrict_worker_publication(uuid, uuid, text, text, boolean, text, boolean),
  public.create_worker(uuid, text, text, text, text, text, text, uuid, text, boolean),
  public.worker_alias_warnings()
  TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
