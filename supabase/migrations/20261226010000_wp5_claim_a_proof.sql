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
--    contact address; 20261206020000, lines 1321-1324).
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
-- public.account_claim_requests, held until commit, for the ADD COLUMNs
-- (constant defaults, no rewrite) and the trigger; the check's validation
-- scans donors under that lock (no rewrite); object locks on the replaced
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

-- 2. The claim keeps the donor's revision at its token step.
ALTER TABLE public.account_claim_requests
  ADD COLUMN donor_email_revision_at_issue BIGINT;
GRANT UPDATE (donor_email_revision_at_issue) ON TABLE public.account_claim_requests TO tenant_guard;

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

-- 6. The claim's matchers: the address's source and revision, and a worker
-- row that holds a login counts as linked.
DROP FUNCTION private.account_claim_donor(UUID, TEXT);
DROP FUNCTION private.account_claim_donor_by_id(UUID, UUID);

CREATE FUNCTION private.account_claim_donor(p_tenant_id UUID, p_email_normalized TEXT)
RETURNS TABLE (
  donor_id UUID,
  party_id UUID,
  email TEXT,
  email_normalized TEXT,
  email_source TEXT,
  email_revision BIGINT,
  linked BOOLEAN
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id, d.party_id, d.email, d.email_normalized, d.email_source, d.email_revision,
         d.profile_id IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
         OR EXISTS (
           SELECT 1 FROM public.missionaries AS m
            WHERE m.tenant_id = d.tenant_id AND m.party_id = d.party_id AND m.profile_id IS NOT NULL
         )
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.party_id IS NOT NULL
     AND d.email_normalized = p_email_normalized;
$$;

CREATE FUNCTION private.account_claim_donor_by_id(p_tenant_id UUID, p_donor_id UUID)
RETURNS TABLE (
  donor_id UUID,
  party_id UUID,
  email TEXT,
  email_normalized TEXT,
  email_source TEXT,
  email_revision BIGINT,
  linked BOOLEAN
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT d.id, d.party_id, d.email, d.email_normalized, d.email_source, d.email_revision,
         d.profile_id IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
         OR EXISTS (
           SELECT 1 FROM public.missionaries AS m
            WHERE m.tenant_id = d.tenant_id AND m.party_id = d.party_id AND m.profile_id IS NOT NULL
         )
    FROM public.donors AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donor_id
     AND d.party_id IS NOT NULL;
$$;

ALTER FUNCTION private.account_claim_donor(UUID, TEXT) OWNER TO postgres;
ALTER FUNCTION private.account_claim_donor_by_id(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.account_claim_donor(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.account_claim_donor_by_id(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.account_claim_donor(UUID, TEXT) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.account_claim_donor_by_id(UUID, UUID) TO tenant_guard;

-- 7. Another login's gift on the record, or open under its address.
CREATE FUNCTION private.account_claim_other_giver(
  p_tenant_id UUID,
  p_donor_id UUID,
  p_email_normalized TEXT,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.donation_intake_contacts AS c
      JOIN public.donations AS d
        ON d.tenant_id = c.tenant_id
       AND d.id = c.donation_id
     WHERE c.tenant_id = p_tenant_id
       AND c.actor_user_id IS NOT NULL
       AND c.actor_user_id IS DISTINCT FROM p_user_id
       AND (
         d.donor_id = p_donor_id
         OR (d.donor_id IS NULL
             AND (d.status = 'abandoned' AND d.abandoned_by = 'staff') IS NOT TRUE
             AND public.normalize_email(
                   CASE WHEN c.actor_email_confirmed THEN c.actor_email ELSE c.email END
                 ) = p_email_normalized)
       )
  );
$$;

ALTER FUNCTION private.account_claim_other_giver(UUID, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.account_claim_other_giver(UUID, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.account_claim_other_giver(UUID, UUID, TEXT, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.account_claim_other_giver(UUID, UUID, TEXT, UUID) IS
  'Claim helper (AL-2678, carry item 16): true when a signed-in gift of a login other than p_user_id sits on the donor, or is still open (no donor, not abandoned by staff) under the address settlement would match it by. The redemption asks it under settlement''s lock on that address.';

-- 8. The three claim commands, replaced as their owner, which holds CREATE on
-- its schema only for this.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.start_account_claim(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_email TEXT;
  v_donor RECORD;
  v_outcome TEXT;
  v_claim UUID;
  v_superseded INTEGER := 0;
BEGIN
  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'received');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = v_user
    ORDER BY m.id
      FOR UPDATE;

  v_email := private.login_confirmed_email(v_user);
  IF v_email IS NULL THEN
    v_outcome := 'email_not_confirmed';
  ELSIF private.is_platform_operator(v_user) THEN
    v_outcome := 'platform_operator';
  ELSIF EXISTS (
    SELECT 1 FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
  ) THEN
    v_outcome := 'caller_already_linked';
  ELSIF NOT pg_catalog.pg_try_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  ) THEN
    v_outcome := 'claim_already_open';
  ELSE
    UPDATE public.account_claim_requests AS c
       SET status = 'expired',
           resolved_at = pg_catalog.now(),
           updated_at = pg_catalog.now()
     WHERE c.tenant_id = p_tenant_id
       AND c.requested_by = v_user
       AND c.status = 'pending'
       AND c.token_redeemed_at IS NULL;
    GET DIAGNOSTICS v_superseded = ROW_COUNT;

    SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email);
    IF NOT FOUND THEN
      v_outcome := 'no_matching_donor';
    ELSIF v_donor.linked THEN
      v_outcome := 'donor_already_linked';
    ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
      v_outcome := 'email_unproven';
    ELSE
      BEGIN
        PERFORM 1
           FROM public.parties AS p
          WHERE p.tenant_id = p_tenant_id
            AND p.id = v_donor.party_id
            FOR UPDATE NOWAIT;
        SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id);
        IF NOT FOUND OR v_donor.email_normalized IS DISTINCT FROM v_email THEN
          v_outcome := 'no_matching_donor';
        ELSIF v_donor.linked THEN
          v_outcome := 'donor_already_linked';
        ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
          v_outcome := 'email_unproven';
        ELSE
          INSERT INTO public.account_claim_requests (
            tenant_id, donor_id, email, requested_by, status, match_type, match_confidence
          )
          VALUES (p_tenant_id, v_donor.donor_id, v_email, v_user, 'pending', 'confirmed_email', 'exact')
          RETURNING id INTO v_claim;
          v_outcome := 'claim_opened';
        END IF;
      EXCEPTION WHEN unique_violation OR lock_not_available THEN
        v_claim := NULL;
        v_outcome := 'claim_already_open';
      END;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_started', 'account_claim', v_claim::TEXT,
    pg_catalog.jsonb_build_object('outcome', v_outcome, 'superseded', v_superseded)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'received');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.issue_account_claim_token(
  p_tenant_id UUID,
  p_claim_id UUID,
  p_token_sha256 BYTEA
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_claim RECORD;
  v_donor RECORD;
  v_expires TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_sha256
    INTO v_claim
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.id = p_claim_id
   FOR UPDATE;
  IF NOT FOUND
     OR v_claim.status <> 'pending'
     OR v_claim.token_sha256 IS NOT NULL
     OR v_claim.donor_id IS NULL
     OR v_claim.requested_by IS NULL
     OR p_token_sha256 IS NULL
     OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
    RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  IF private.is_platform_operator(v_claim.requested_by)
     OR private.login_confirmed_email(v_claim.requested_by) IS DISTINCT FROM v_claim.email_normalized
     OR EXISTS (
       SELECT 1 FROM public.account_links AS al
        WHERE al.tenant_id = p_tenant_id AND al.user_id = v_claim.requested_by
     ) THEN
    RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id);
  IF NOT FOUND
     OR v_donor.linked
     OR v_donor.email_normalized IS DISTINCT FROM v_claim.email_normalized
     OR (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
  END IF;

  v_expires := pg_catalog.now() + private.account_claim_token_lifetime();
  UPDATE public.account_claim_requests AS c
     SET token_sha256 = p_token_sha256,
         token_expires_at = v_expires,
         donor_email_at_issue = v_donor.email_normalized,
         donor_email_revision_at_issue = v_donor.email_revision,
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_claim.id;

  RETURN pg_catalog.jsonb_build_object(
    'issued', true,
    'tenant_id', tenant_guard.current_tenant_id(),
    'claim_id', v_claim.id,
    'email', v_donor.email,
    'expires_at', v_expires
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.redeem_account_claim(p_tenant_id UUID, p_token TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user UUID;
  v_request_tenant_id UUID;
  v_found RECORD;
  v_known BOOLEAN;
  v_target_party UUID;
  v_target_email TEXT;
  v_claim RECORD;
  v_donor RECORD;
  v_email TEXT;
  v_reason TEXT;
  v_link UUID;
  v_other_party UUID;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The claim''s redemption runs only at READ COMMITTED.';
  END IF;

  v_user := tenant_guard.caller_id();
  IF v_user IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  BEGIN
    v_request_tenant_id := authz.request_tenant_id();
  EXCEPTION WHEN invalid_text_representation THEN
    v_request_tenant_id := NULL;
  END;
  IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
    RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
      USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL OR (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;
  PERFORM tenant_guard.enter(p_tenant_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('donor_party_writer'),
    pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
  );

  PERFORM 1
     FROM authz.memberships AS m
    WHERE m.tenant_id = p_tenant_id
      AND m.user_id = v_user
    ORDER BY m.id
      FOR UPDATE;

  SELECT c.id, c.donor_id
    INTO v_found
    FROM public.account_claim_requests AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  v_known := FOUND;

  IF v_known THEN
    SELECT d.party_id, d.email_normalized
      INTO v_target_party, v_target_email
      FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id) AS d;
    IF v_target_email IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_target_email)
      );
    END IF;
    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id = v_target_party
        FOR UPDATE;
    SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_expires_at,
           c.token_redeemed_at, c.donor_email_at_issue, c.donor_email_revision_at_issue
      INTO v_claim
      FROM public.account_claim_requests AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_found.id
     FOR UPDATE;
  END IF;

  IF NOT v_known THEN
    v_reason := 'unknown_token';
  ELSIF v_claim.token_redeemed_at IS NOT NULL THEN
    v_reason := 'already_redeemed';
  ELSIF v_claim.token_expires_at <= pg_catalog.now() THEN
    v_reason := 'expired';
  ELSIF v_claim.requested_by IS DISTINCT FROM v_user THEN
    v_reason := 'wrong_user';
  ELSIF v_claim.status <> 'pending' THEN
    v_reason := 'not_pending';
  ELSIF private.is_platform_operator(v_user) THEN
    v_reason := 'platform_operator';
  ELSE
    v_email := private.login_confirmed_email(v_user);
    IF v_email IS NULL THEN
      v_reason := 'login_not_confirmed';
    ELSIF v_email IS DISTINCT FROM v_claim.email_normalized THEN
      v_reason := 'login_email_changed';
    ELSE
      SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id);
      IF NOT FOUND
         OR v_claim.donor_email_at_issue IS NULL
         OR v_claim.donor_email_revision_at_issue IS NULL
         OR v_donor.email_normalized IS DISTINCT FROM v_claim.donor_email_at_issue
         OR v_donor.email_revision IS DISTINCT FROM v_claim.donor_email_revision_at_issue THEN
        v_reason := 'contact_changed';
      ELSIF (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE THEN
        v_reason := 'email_unproven';
      ELSIF v_donor.linked THEN
        v_reason := 'donor_already_linked';
      ELSIF private.account_claim_other_giver(p_tenant_id, v_donor.donor_id, v_donor.email_normalized, v_user) THEN
        v_reason := 'other_giver';
      ELSE
        v_other_party := private.login_party(p_tenant_id, v_user);
        IF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          PERFORM private.record_claim_merge_candidate(p_tenant_id, v_donor.donor_id, v_other_party);
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.account_links AS al
           WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
        ) THEN
          v_reason := 'caller_already_linked';
        ELSIF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
          v_reason := 'caller_has_other_party';
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_reason IS NULL THEN
    INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
    VALUES (p_tenant_id, v_user, v_donor.party_id, 'account_claim')
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_link;
    IF v_link IS NULL THEN
      v_reason := 'caller_already_linked';
    END IF;
  END IF;

  IF v_reason IS NOT NULL THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id, v_user, 'account_claim_refused', 'account_claim', v_found.id::TEXT,
      pg_catalog.jsonb_build_object('reason', v_reason)
    );
    RETURN pg_catalog.jsonb_build_object('status', 'refused');
  END IF;

  UPDATE public.account_claim_requests AS c
     SET status = 'verified',
         token_redeemed_at = pg_catalog.now(),
         resolved_at = pg_catalog.now(),
         updated_at = pg_catalog.now()
   WHERE c.tenant_id = p_tenant_id
     AND c.id = v_claim.id;

  UPDATE authz.memberships AS m
     SET is_active = true,
         granted_by = v_user,
         updated_at = pg_catalog.now()
   WHERE m.user_id = v_user
     AND m.tenant_id = p_tenant_id
     AND m.role = 'donor'
     AND m.staff_role IS NULL;
  IF NOT FOUND THEN
    INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, granted_by)
    VALUES (v_user, p_tenant_id, 'donor', true, v_user);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (
    p_tenant_id, v_user, 'account_claim_redeemed', 'account_claim', v_claim.id::TEXT,
    pg_catalog.jsonb_build_object('donor_id', v_claim.donor_id, 'party_id', v_donor.party_id)
  );

  RETURN pg_catalog.jsonb_build_object('status', 'linked');
END;
$$;

COMMENT ON FUNCTION tenant_guard.start_account_claim(UUID) IS
  'Pre-membership human command (AL-2678, W5-R5; WP5 claim A): in the organization the request names, after the caller''s memberships and under the donor writer''s lock (donor_party_writer, organization:caller), tried without waiting (held elsewhere, the start records claim_already_open), closes the caller''s open claims there (a new request supersedes them) and opens a claim on the unclaimed donor whose address is the caller''s confirmed Auth address and was proven by a gift or by staff; the reread after the Party''s lock must still carry that address, proven; a worker row holding a login counts as linked. Answers {"status":"received"} for every outcome.';
COMMENT ON FUNCTION tenant_guard.issue_account_claim_token(UUID, UUID, BYTEA) IS
  'Worker command (AL-2678; WP5 claim A): sets the digest and 24-hour expiry of an open claim''s token, storing the donor''s address and its revision, and returns the address the mail step sends it to; nothing for a requester who is an operator, deleted or no longer confirmed at the claim''s address, or a donor whose address moved or is unproven.';
COMMENT ON FUNCTION tenant_guard.redeem_account_claim(UUID, TEXT) IS
  'Pre-membership human command (AL-2678, W5-R5; WP5 rest 2 item zero (b); issue 2835, 28 November, items 1 and 4; WP5 claim A): redeems a claim token once, in the organization the request names, linking the caller to the donor''s Party with a donor membership. It runs only at READ COMMITTED (25001 otherwise, before any read). It share-locks the organization''s row first, then takes the donor writer''s lock (donor_party_writer, organization:caller) before any other row lock, then settlement''s lock on the donor''s address (donor_email_writer, organization:address) before the Party''s. It refuses a login no longer confirmed at the claim''s address, a donor whose address or revision moved since the token step or whose address is unproven, a record another login gave to or is giving to under that address, and a caller whose login already resolves to another Party there (link, sole worker row, own donor), offering that pair to staff only when that Party holds exactly one donor and no open candidate pairs the two in either direction. Answers {"status":"refused"} for every failure.';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
