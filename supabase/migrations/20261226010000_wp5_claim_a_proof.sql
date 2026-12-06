-- AL-2678 (WP5 claim, pull request A: the claim's proof, and where a donor's
-- address came from). The rulings of 6 December 2026 on the claim: every
-- existing address counts as unproven (Q2 (a)), and a new request supersedes
-- an older open claim (Q3). Two things prove an address: a new gift, through
-- private.insert_giver_donor, and a staff confirmation, which no command
-- writes yet (the staff screens add it, through the same mark).
--
-- Adds:
-- 1. public.donors.email_source (text, NOT NULL, default 'unproven'; check
--    unproven, giver or staff, added NOT VALID and then validated) and
--    public.donors.email_revision (bigint, NOT NULL, default 1). Every
--    existing donor reads unproven at revision 1.
-- 2. public.account_claim_requests.donor_email_revision_at_issue (bigint),
--    and UPDATE of that column for tenant_guard, which the token step writes.
-- 3. private.donor_email_provenance(), an invoker owned by postgres that no
--    other role may execute, and the trigger zy_donor_email_provenance
--    (BEFORE INSERT OR UPDATE OF email, email_source, email_revision ON
--    public.donors; its name sorts just before zz_wp5_assignment_key_*,
--    which stay last, and neither writes a column the other reads).
--    It overwrites both columns on every such write. An insert starts at
--    revision 1; an update that changes the normalized address moves the
--    revision by one; any other update keeps it. The source is 'unproven'
--    after an insert or an address change and kept otherwise, unless the
--    writer is postgres and the transaction's setting app.donor_email_proof
--    names exactly that source, the row's organization and the row's id
--    ('giver:<organization>:<donor>'), and the row has an address. Only a
--    postgres-owned command sets the mark, and no Data API caller can set a
--    setting; a direct write by any other role, with or without the mark,
--    leaves the address unproven. A plpgsql body records no dependency, so
--    a later rename of either column fails the write (42703), never
--    silently.
-- 4. private.account_claim_other_giver(uuid, uuid, text, uuid), a STABLE
--    definer owned by postgres that only tenant_guard may execute (D-18):
--    true when another login's signed-in gift sits on the donor, or is still
--    open (no donor yet, not abandoned by staff) under the address
--    settlement would match it by (its confirmed actor address, else its
--    contact address; 20261206020000, lines 1318-1321).
-- 5. The ten public.field_policies rows of the two donor columns (internal,
--    visible in Mission Control only, never editable or exportable).
--
-- Replaces (each restates every mark it carries on develop):
-- 1. private.insert_giver_donor(uuid, uuid, text, text, jsonb), from
--    20261127030300 (lines 148-197): the same checks and row; it now names
--    the new donor's id and sets the mark 'giver:<organization>:<id>' around
--    its one INSERT, then clears it. Owner postgres; plpgsql VOLATILE
--    PARALLEL UNSAFE SECURITY DEFINER, empty search path; EXECUTE postgres
--    and tenant_guard, unchanged.
-- 2. private.account_claim_donor(uuid, text) and
--    private.account_claim_donor_by_id(uuid, uuid), from 20261125050500
--    (lines 164-211): dropped and created, since their result gains
--    email_source and email_revision; linked also counts a worker row that
--    holds a login, as private.own_giving_record does (20261219010000).
--    Owner postgres; sql STABLE PARALLEL UNSAFE SECURITY DEFINER, empty
--    search path; EXECUTE postgres and tenant_guard, granted again.
-- 3. tenant_guard.start_account_claim(uuid), from 20261125050500 (lines
--    228-331), as its owner. After the caller's memberships, an eligible
--    caller tries the donor writer's lock (donor_party_writer,
--    organization:caller) without waiting; a start that finds it held (the
--    same login's other start, claim or gift) is recorded as
--    claim_already_open, so no start waits on another. Holding it, the new
--    request closes the caller's open claims in the organization (status
--    expired, resolved now: Q3) before it matches. Only an address proven by
--    a gift or by staff opens a claim (email_unproven otherwise), and after
--    the Party's lock the reread by id must still carry the caller's
--    address, proven. A Party another caller holds is still recorded as
--    claim_already_open.
-- 4. tenant_guard.issue_account_claim_token(uuid, uuid, bytea), from
--    20261125050500 (lines 334-400), as its owner. It refuses a requester who
--    is a platform operator, deleted, or no longer confirmed at the claim's
--    address, and a donor whose address is not the claim's or is unproven;
--    it stores the donor's revision beside its address.
-- 5. tenant_guard.redeem_account_claim(uuid, text), from 20261127090200
--    (lines 78-246), as its owner. Once the claim is found it takes
--    settlement's lock on the donor's address (donor_email_writer,
--    organization:address; 20261206020000, lines 1333-1336) before the
--    Party's. It refuses a login whose confirmed address is not the claim's
--    (login_email_changed), a donor whose address or revision moved since
--    the token step (contact_changed, so A to B to A fails) or whose address
--    is unproven (email_unproven), and a record another login gave to, or is
--    giving to, under that address (other_giver).
--   The three keep their signatures, owners, grants and answers; their
--   comments say the new rules.
--
-- Locks at migration time: ACCESS EXCLUSIVE on public.donors and
-- public.account_claim_requests for the ADD COLUMNs (constant defaults, no
-- rewrite) and the trigger, briefly; SHARE UPDATE EXCLUSIVE on donors while
-- the check validates (a scan, no rewrite); object locks on the replaced
-- functions. lock_timeout stops a run rather than queue it.
--
-- The running build between this migration and the deploy, function by
-- function: no route calls the start, the token step or the redemption;
-- settlement calls private.insert_giver_donor with the same arguments and
-- gets the same answer, now proven by the giver; every other writer of
-- public.donors writes as before and leaves the address unproven, which only
-- the claim reads. A token issued before this migration has no revision and
-- is refused; none exists, since nothing issues one. Nothing is lost or newly
-- open in that window.
--
-- Recovery. One transaction: it commits whole or not at all. It has
-- committed when this read-only check returns true (false before it, never
-- an error):
-- Check begins
--   SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.account_claim_requests'::pg_catalog.regclass AND attname = 'donor_email_revision_at_issue' AND NOT attisdropped) AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261226010000.
--
-- Down (one transaction, once the build is rolled back): the functions'
-- earlier texts, each CREATE FUNCTION read as CREATE OR REPLACE FUNCTION,
-- then the columns; then restore the two reviewed digests in
-- scripts/verify/command-entry-boundaries.mjs and remove the two donor
-- columns from docs/security/field-policies/manifest.json.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DROP TRIGGER zy_donor_email_provenance ON public.donors;
--   DROP FUNCTION private.donor_email_provenance();
--   DROP FUNCTION private.account_claim_other_giver(uuid, uuid, text, uuid);
--   DELETE FROM public.field_policies WHERE record_type = 'donors' AND field_key IN ('email_source', 'email_revision');
--   \lines 148-197 of 20261127030300_wp8a2_rest_apply_core.sql
--   DROP FUNCTION private.account_claim_donor(uuid, text);
--   DROP FUNCTION private.account_claim_donor_by_id(uuid, uuid);
--   \lines 164-198 of 20261125050500_account_claim_commands.sql
--   \lines 202-203, 206-207 and 210-211 of 20261125050500_account_claim_commands.sql
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--   \lines 228-331 and 334-400 of 20261125050500_account_claim_commands.sql
--   \lines 551-554 of 20261125050500_account_claim_commands.sql
--   \lines 78-246 of 20261127090200_wp5_rest2b_claim_and_key_order.sql
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   REVOKE UPDATE (donor_email_revision_at_issue) ON TABLE public.account_claim_requests FROM tenant_guard;
--   ALTER TABLE public.account_claim_requests DROP COLUMN donor_email_revision_at_issue;
--   ALTER TABLE public.donors DROP COLUMN email_revision, DROP COLUMN email_source;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Where an address came from, and its revision.
ALTER TABLE public.donors
  ADD COLUMN email_source TEXT NOT NULL DEFAULT 'unproven',
  ADD COLUMN email_revision BIGINT NOT NULL DEFAULT 1;
ALTER TABLE public.donors
  ADD CONSTRAINT donors_email_source_check
  CHECK (email_source IN ('unproven', 'giver', 'staff')) NOT VALID;
ALTER TABLE public.donors VALIDATE CONSTRAINT donors_email_source_check;

COMMENT ON COLUMN public.donors.email_source IS
  'Where the address came from (AL-2678): unproven, giver (a new gift''s donor, private.insert_giver_donor) or staff (a staff confirmation). Written only by trigger zy_donor_email_provenance; only a proven address opens a claim.';
COMMENT ON COLUMN public.donors.email_revision IS
  'Moves by one whenever the normalized address changes (AL-2678); a claim binds the revision at its token step, so an address changed and changed back fails.';

-- 3. The trigger that alone writes both columns.
CREATE FUNCTION private.donor_email_provenance()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_mark TEXT := COALESCE(pg_catalog.current_setting('app.donor_email_proof', true), '');
  v_source TEXT := pg_catalog.split_part(v_mark, ':', 1);
  v_proven BOOLEAN;
BEGIN
  v_proven := (current_user = 'postgres'
               AND v_source IN ('giver', 'staff')
               AND v_mark = v_source || ':' || NEW.tenant_id::TEXT || ':' || NEW.id::TEXT
               AND public.normalize_email(NEW.email) IS NOT NULL) IS TRUE;

  IF TG_OP = 'INSERT' THEN
    NEW.email_revision := 1;
    NEW.email_source := CASE WHEN v_proven THEN v_source ELSE 'unproven' END;
  ELSIF public.normalize_email(NEW.email) IS DISTINCT FROM public.normalize_email(OLD.email) THEN
    NEW.email_revision := OLD.email_revision + 1;
    NEW.email_source := CASE WHEN v_proven THEN v_source ELSE 'unproven' END;
  ELSE
    NEW.email_revision := OLD.email_revision;
    NEW.email_source := CASE WHEN v_proven THEN v_source ELSE OLD.email_source END;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION private.donor_email_provenance() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_email_provenance()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.donor_email_provenance() IS
  'Trigger of public.donors (AL-2678): sets email_revision (1 on insert, plus one when the normalized address changes) and email_source (unproven after an insert or an address change, else kept), unless the writer is postgres and app.donor_email_proof names that source, the row''s organization and id.';

CREATE TRIGGER zy_donor_email_provenance
  BEFORE INSERT OR UPDATE OF email, email_source, email_revision ON public.donors
  FOR EACH ROW EXECUTE FUNCTION private.donor_email_provenance();

-- 4. A new gift's donor is the address a gift proves.
CREATE OR REPLACE FUNCTION private.insert_giver_donor(
  p_tenant_id UUID,
  p_party_id UUID,
  p_name TEXT,
  p_email TEXT,
  p_address JSONB
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_entered UUID;
  v_id UUID := pg_catalog.gen_random_uuid();
BEGIN
  v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
  IF (v_entered = p_tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'insert_giver_donor: the transaction did not enter this organization'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id
  ) THEN
    RAISE EXCEPTION 'insert_giver_donor: no such Party in this organization'
      USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config(
    'app.donor_email_proof', 'giver:' || p_tenant_id::TEXT || ':' || v_id::TEXT, true
  );
  INSERT INTO public.donors (id, tenant_id, party_id, name, email, address, giving_preferences, total_given)
  VALUES (
    v_id,
    p_tenant_id,
    p_party_id,
    p_name,
    p_email,
    CASE WHEN pg_catalog.jsonb_typeof(p_address) = 'object' THEN p_address END,
    '{}'::JSONB,
    0
  );
  PERFORM pg_catalog.set_config('app.donor_email_proof', '', true);

  RETURN v_id;
END;
$$;

-- 5. Field policies (plan 7.1): internal, visible in Mission Control only.
INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT 'donors', f.field_key, s.surface, NULL, s.surface = 'mission_control', false, false,
       'internal'::public.field_sensitivity_category
  FROM (VALUES ('email_source'), ('email_revision')) AS f (field_key)
  CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

COMMIT;
