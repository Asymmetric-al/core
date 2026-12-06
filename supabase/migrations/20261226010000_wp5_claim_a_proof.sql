-- AL-2678 (WP5 claim, pull request A: the claim's proof, and where a donor's
-- address came from). The rulings of 6 December 2026 on the claim: every
-- existing address counts as unproven (Q2 (a)), and a new request supersedes
-- an older open claim (Q3). Two things prove an address: a new gift's donor,
-- written by private.insert_giver_donor, and a staff confirmation, which no
-- command writes yet. Where an address came from, and its revision, live in
-- a private table that no API role can read or write; public.donors gains no
-- column.
--
-- Adds:
-- 1. private.donor_email_provenance (tenant_id, donor_id, email_source,
--    email_revision): one row per donor with an organization, keyed
--    (tenant_id, donor_id), deleted with its donor (foreign key to
--    public.donors (tenant_id, id) ON UPDATE CASCADE ON DELETE CASCADE; to public.tenants (id)
--    ON DELETE RESTRICT). email_source is unproven, giver or staff (default
--    unproven); email_revision is 1 or more (default 1). Owner postgres, row
--    level security enabled with no policy, every privilege revoked from
--    PUBLIC, anon, authenticated, service_role and tenant_guard. Every
--    existing donor gets ('unproven', 1).
-- 2. private.track_donor_email_provenance(), a trigger function owned by
--    postgres (plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER, empty
--    search path) that no other role may execute, and its trigger
--    zy_donor_email_provenance (AFTER INSERT OR UPDATE OF email, tenant_id ON
--    public.donors, FOR EACH ROW). An insert writes ('unproven', 1) (over a
--    row left by a delete that skipped triggers); an update that changes
--    email_normalized or tenant_id sets unproven and moves the revision by one; a change
--    of case or spacing keeps both. Every writer of public.donors, whatever
--    its role, passes through it, and only a postgres-owned function writes
--    the table otherwise.
-- 3. public.account_claim_requests.donor_email_revision_at_issue (bigint),
--    and UPDATE of that column for tenant_guard, which the token step writes.
-- 4. private.account_claim_other_giver(uuid, uuid, text, uuid), a STABLE
--    definer owned by postgres that only tenant_guard may execute (D-18):
--    true when another login's signed-in gift sits on the donor, or is still
--    open (no donor yet, not abandoned by staff) under the address
--    settlement would match it by (its confirmed actor address, else its
--    contact address; 20261206020000, lines 1321-1324).
-- 5. private.account_claim_donor(uuid, text, uuid) and
--    private.account_claim_donor_by_id(uuid, uuid, uuid), in place of the
--    two-argument matchers of 20261125050500 (lines 164-211), which are
--    dropped. Their result adds email_source (unproven when the private
--    table has no row) and email_revision, and linked counts the donor's own
--    login, an account link on its Party, or a worker row there held by a
--    login other than the one named in the third argument; that login's own
--    worker row does not count. Owner postgres; sql STABLE PARALLEL UNSAFE
--    SECURITY DEFINER, empty search path; EXECUTE postgres and tenant_guard.
--
-- Replaces (each restates every mark it carries on develop):
-- 1. private.insert_giver_donor(uuid, uuid, text, text, jsonb), from
--    20261127030300 (lines 148-197): the same checks and row; right after
--    its INSERT, when the address is not empty, it sets the new donor's
--    email_source to giver. Owner postgres; plpgsql VOLATILE PARALLEL UNSAFE
--    SECURITY DEFINER, empty search path; EXECUTE postgres and tenant_guard,
--    unchanged. A gift that settles on an existing donor by address proves
--    nothing: an unproven donor stays unproven.
-- 2. tenant_guard.start_account_claim(uuid), from 20261125050500 (lines
--    228-331), as its owner. After the caller's memberships, an eligible
--    caller tries the donor writer's lock (donor_party_writer,
--    organization:caller) without waiting; a start that finds it held (the
--    same login's other start, claim or gift) is recorded as
--    claim_already_open. Holding it, the new request locks the caller's open
--    claims in the organization with NOWAIT and closes them (status expired,
--    resolved now: Q3); when the token step holds one, the start records
--    claim_already_open and closes nothing, so no start waits on another.
--    Only an address proven by a gift or by staff opens a claim
--    (email_unproven otherwise), and after the Party's lock the reread by id
--    must still carry the caller's address, proven. A Party another caller
--    holds is still recorded as claim_already_open.
-- 3. tenant_guard.issue_account_claim_token(uuid, uuid, bytea), from
--    20261125050500 (lines 334-400), as its owner. It refuses a requester who
--    is a platform operator, deleted, or no longer confirmed at the claim's
--    address, a donor whose address is not the claim's or is unproven, and a
--    record another login gave to, or is giving to, under that address
--    (private.account_claim_other_giver); it stores the donor's revision
--    beside its address.
-- 4. tenant_guard.redeem_account_claim(uuid, text), from 20261127090200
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
-- 5. tenant_guard.signed_in_gift(uuid, jsonb, text, jsonb), from
--    20261223060000 (lines 823-1012), whole, as its owner. Its begin step
--    takes settlement's lock on the login's confirmed address
--    (donor_email_writer, organization:address) after the donor assignment's
--    membership lock and before, in a statement of its own, the check of the
--    login's own giving record, so that check reads a claim committed while
--    the begin waited. Owner tenant_guard; plpgsql VOLATILE PARALLEL UNSAFE
--    SECURITY DEFINER, empty search path; EXECUTE service_role, unchanged.
-- 6. tenant_guard.begin_checked_line_gift(uuid, text, text, text, jsonb,
--    bigint, text, boolean, text, jsonb, jsonb, uuid, text), from
--    20261201000200 (lines 595-899) as 20261223060000 (lines 781-821)
--    changed it, whole, as its owner: the checked_begin step. It keeps that
--    change's surface, organization and assignment checks. Once its check's
--    own locks are held (the earlier gift's outbox and donation rows, which
--    settlement locks before the address, and the check's row), and just
--    before it begins the gift, it takes the same address lock and checks the
--    login's own giving record again in a statement of its own. Taken any
--    earlier, the lock would invert with a settlement of the earlier gift.
--    Owner tenant_guard; plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER,
--    empty search path; EXECUTE service_role, unchanged.
-- 7. tenant_guard.money_apply_payment_event(uuid), from 20261206020000
--    (lines 352-1628), whole, as postgres. When a signed-in gift whose login
--    has no Party there matches a donor by address, and that donor's own
--    login, an account link on its Party or a worker row there belongs to
--    another login, it raises giver_record_taken (21000) and attaches
--    nothing. Owner postgres; plpgsql VOLATILE PARALLEL UNSAFE SECURITY
--    INVOKER, empty search path; EXECUTE postgres and tenant_guard,
--    unchanged.
--
-- Lock orders: a redemption takes the organization's row (share), the donor
-- writer's lock for its caller, the caller's memberships, the address's lock,
-- then the Party; a signed-in begin takes the organization's row (share), the
-- giver's memberships (share), then the address's lock, and after it only
-- rows settlement and a redemption do not write (the Site, designations and
-- binding, shared) and rows of its own; a checked begin takes the address's
-- lock after its check's locks; settlement takes its gift's outbox and
-- donation rows and the giver's writer lock, then the address's lock, and
-- after it writes only new rows and its gift's own. None takes them in
-- another order.
--
-- Locks at migration time: ACCESS EXCLUSIVE on public.account_claim_requests
-- for its ADD COLUMN (no default, no rewrite); SHARE ROW EXCLUSIVE on
-- public.donors and public.tenants for the new table's foreign keys and on
-- public.donors for the trigger, which holds writes to donors but not reads
-- until commit, while the backfill reads every donor once; object locks on
-- the replaced functions. lock_timeout stops a run rather than queue it.
--
-- The running build between this migration and the deploy, function by
-- function: no route calls the start, the token step or the redemption;
-- settlement calls private.insert_giver_donor with the same arguments and
-- gets the same answer, now proven by the giver; every other writer of
-- public.donors writes as before and leaves the address unproven, which only
-- the claim reads; no column the build reads changes. A signed-in begin
-- or checked begin takes one more lock and answers as before, and
-- settlement refuses (giver_record_taken) the one gift it would have
-- attached to another login's record. Nothing is lost or newly open in that
-- window.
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
-- Down (one transaction, once the build is rolled back): the text between
-- the two markers, each line's leading "--   " removed, run as postgres. It
-- drops the trigger, its function and the claim helper, restores the earlier
-- texts of every replaced function from the migrations named above (the
-- three claim commands and the signed-in gift's two begins as tenant_guard,
-- which holds CREATE on its schema only for this), drops the private table,
-- then the
-- claim's revision column. Then restore the two reviewed digests in
-- scripts/verify/command-entry-boundaries.mjs with the code.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--
--   DROP TRIGGER zy_donor_email_provenance ON public.donors;
--   DROP FUNCTION private.track_donor_email_provenance();
--   DROP FUNCTION private.account_claim_other_giver(uuid, uuid, text, uuid);
--
--   -- 20261127030300, lines 148-197:
--   CREATE OR REPLACE FUNCTION private.insert_giver_donor(
--     p_tenant_id UUID,
--     p_party_id UUID,
--     p_name TEXT,
--     p_email TEXT,
--     p_address JSONB
--   )
--   RETURNS UUID
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_entered UUID;
--     v_id UUID;
--   BEGIN
--     v_entered := NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID;
--     IF (v_entered = p_tenant_id) IS NOT TRUE THEN
--       RAISE EXCEPTION 'insert_giver_donor: the transaction did not enter this organization'
--         USING ERRCODE = '42501';
--     END IF;
--
--     IF NOT EXISTS (
--       SELECT 1 FROM public.parties AS p WHERE p.tenant_id = p_tenant_id AND p.id = p_party_id
--     ) THEN
--       RAISE EXCEPTION 'insert_giver_donor: no such Party in this organization'
--         USING ERRCODE = '42501';
--     END IF;
--
--     INSERT INTO public.donors (tenant_id, party_id, name, email, address, giving_preferences, total_given)
--     VALUES (
--       p_tenant_id,
--       p_party_id,
--       p_name,
--       p_email,
--       CASE WHEN pg_catalog.jsonb_typeof(p_address) = 'object' THEN p_address END,
--       '{}'::JSONB,
--       0
--     )
--     RETURNING id INTO v_id;
--
--     RETURN v_id;
--   END;
--   $$;
--
--   ALTER FUNCTION private.insert_giver_donor(UUID, UUID, TEXT, TEXT, JSONB) OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.insert_giver_donor(UUID, UUID, TEXT, TEXT, JSONB)
--     FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION private.insert_giver_donor(UUID, UUID, TEXT, TEXT, JSONB) TO tenant_guard;
--
--   DROP FUNCTION private.account_claim_donor(uuid, text, uuid);
--   DROP FUNCTION private.account_claim_donor_by_id(uuid, uuid, uuid);
--
--   -- 20261125050500, lines 164-198, 202-203, 206-207 and 210-211:
--   CREATE FUNCTION private.account_claim_donor(p_tenant_id UUID, p_email_normalized TEXT)
--   RETURNS TABLE (donor_id UUID, party_id UUID, email TEXT, email_normalized TEXT, linked BOOLEAN)
--   LANGUAGE sql
--   STABLE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--     SELECT d.id, d.party_id, d.email, d.email_normalized,
--            d.profile_id IS NOT NULL OR EXISTS (
--              SELECT 1 FROM public.account_links AS al
--               WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
--            )
--       FROM public.donors AS d
--      WHERE d.tenant_id = p_tenant_id
--        AND d.party_id IS NOT NULL
--        AND d.email_normalized = p_email_normalized;
--   $$;
--
--   CREATE FUNCTION private.account_claim_donor_by_id(p_tenant_id UUID, p_donor_id UUID)
--   RETURNS TABLE (donor_id UUID, party_id UUID, email TEXT, email_normalized TEXT, linked BOOLEAN)
--   LANGUAGE sql
--   STABLE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--     SELECT d.id, d.party_id, d.email, d.email_normalized,
--            d.profile_id IS NOT NULL OR EXISTS (
--              SELECT 1 FROM public.account_links AS al
--               WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
--            )
--       FROM public.donors AS d
--      WHERE d.tenant_id = p_tenant_id
--        AND d.id = p_donor_id
--        AND d.party_id IS NOT NULL;
--   $$;
--
--   ALTER FUNCTION private.account_claim_donor(UUID, TEXT) OWNER TO postgres;
--   ALTER FUNCTION private.account_claim_donor_by_id(UUID, UUID) OWNER TO postgres;
--   REVOKE ALL ON FUNCTION private.account_claim_donor(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
--   REVOKE ALL ON FUNCTION private.account_claim_donor_by_id(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
--   GRANT EXECUTE ON FUNCTION private.account_claim_donor(UUID, TEXT) TO tenant_guard;
--   GRANT EXECUTE ON FUNCTION private.account_claim_donor_by_id(UUID, UUID) TO tenant_guard;
--
--   -- 20261206020000, lines 352-1628:
--   CREATE OR REPLACE FUNCTION tenant_guard.money_apply_payment_event(p_event_id UUID)
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY INVOKER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_event RECORD;
--     v_found BOOLEAN;
--     v_payload JSONB;
--     v_object JSONB;
--     v_effect TEXT;
--     v_pi TEXT;
--     v_amount BIGINT;
--     v_received BIGINT;
--     v_currency TEXT;
--     v_operation TEXT;
--     v_link RECORD;
--     v_intake RECORD;
--     v_request RECORD;
--     v_candidate UUID;
--     v_create RECORD;
--     v_cancel_id UUID;
--     v_case_id UUID;
--     v_reason TEXT;
--     v_operation_id UUID;
--     v_earlier TEXT;
--     v_newer BOOLEAN;
--     v_status_after TEXT;
--     v_gift_id UUID;
--     v_line_count BIGINT;
--     v_observed UUID;
--     v_task_id UUID;
--     v_outcome TEXT;
--     v_contact RECORD;
--     v_party UUID;
--     v_via TEXT;
--     v_donor_count BIGINT;
--     v_donor_id UUID;
--     v_donor_name TEXT;
--     v_membership BOOLEAN;
--     v_match_email TEXT;
--     v_norm_email TEXT;
--     v_given_name TEXT;
--     v_candidates UUID[];
--     v_holds JSONB;
--     v_restricted UUID[];
--     v_threshold BIGINT;
--     v_large TEXT;
--     v_attribution_held BOOLEAN;
--     v_cancels UUID[];
--     v_declines BIGINT;
--     v_abandoned UUID[];
--     v_moved BIGINT;
--     v_cancel_params JSONB;
--     v_cancel_op UUID;
--     v_parked_op UUID;
--     v_binding_id UUID;
--     v_binding_status TEXT;
--     v_disconnect_task UUID;
--     v_abandon_at TIMESTAMPTZ;
--   BEGIN
--     IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
--       RAISE EXCEPTION 'read_committed_required'
--         USING ERRCODE = '25001',
--               DETAIL = 'The money core runs only at READ COMMITTED.';
--     END IF;
--
--     SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode,
--            e.provider_account_id, e.event_created_at, e.raw_payload
--       INTO v_event
--       FROM public.stripe_connect_events AS e
--      WHERE e.id = p_event_id;
--     v_found := FOUND;
--
--     IF NOT v_found THEN
--       RAISE EXCEPTION 'not_found'
--         USING ERRCODE = '42501',
--               DETAIL = 'No payment event with this id in the entered tenant.';
--     END IF;
--
--     v_payload := v_event.raw_payload;
--
--     IF (pg_catalog.jsonb_typeof(v_payload) = 'object'
--         AND pg_catalog.jsonb_typeof(v_payload -> 'object') = 'string'
--         AND (v_payload ->> 'object') = 'event'
--         AND pg_catalog.jsonb_typeof(v_payload -> 'id') = 'string'
--         AND (v_payload ->> 'id') = v_event.stripe_event_id
--         AND pg_catalog.jsonb_typeof(v_payload -> 'type') = 'string'
--         AND (v_payload ->> 'type') = v_event.event_type
--         AND pg_catalog.jsonb_typeof(v_payload -> 'account') = 'string'
--         AND (v_payload ->> 'account') = v_event.provider_account_id
--         AND pg_catalog.jsonb_typeof(v_payload -> 'livemode') = 'boolean'
--         AND (v_payload -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
--         AND pg_catalog.jsonb_typeof(v_payload -> 'created') = 'number'
--         AND CASE
--               WHEN (v_payload ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$' THEN
--                 pg_catalog.to_timestamp((v_payload ->> 'created')::DOUBLE PRECISION) = v_event.event_created_at
--               ELSE false
--             END) IS NOT TRUE THEN
--       RAISE EXCEPTION 'payment_event_malformed'
--         USING ERRCODE = '22023',
--               DETAIL = 'The stored event''s object, id, type, account, mode or creation time disagrees with its row.';
--     END IF;
--
--     v_effect := CASE v_event.event_type
--       WHEN 'payment_intent.succeeded' THEN 'succeeded'
--       WHEN 'payment_intent.canceled' THEN 'canceled'
--       WHEN 'payment_intent.processing' THEN 'processing'
--       WHEN 'payment_intent.payment_failed' THEN 'payment_failed'
--     END;
--
--     IF v_effect IS NULL THEN
--       RETURN pg_catalog.jsonb_build_object('outcome', 'ignored_type');
--     END IF;
--
--     v_object := v_payload -> 'data' -> 'object';
--
--     IF (pg_catalog.jsonb_typeof(v_payload -> 'data') = 'object'
--         AND pg_catalog.jsonb_typeof(v_object) = 'object'
--         AND pg_catalog.jsonb_typeof(v_object -> 'object') = 'string'
--         AND (v_object ->> 'object') = 'payment_intent'
--         AND pg_catalog.jsonb_typeof(v_object -> 'id') = 'string'
--         AND (v_object ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
--         AND pg_catalog.jsonb_typeof(v_object -> 'amount') = 'number'
--         AND (v_object ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
--         AND (v_effect <> 'succeeded'
--              OR (pg_catalog.jsonb_typeof(v_object -> 'amount_received') = 'number'
--                  AND (v_object ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'))
--         AND pg_catalog.jsonb_typeof(v_object -> 'currency') = 'string'
--         AND (v_object ->> 'currency') ~ '^[a-z]{3}$'
--         AND pg_catalog.jsonb_typeof(v_object -> 'livemode') = 'boolean'
--         AND (v_object -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
--         AND pg_catalog.jsonb_typeof(v_object -> 'metadata') = 'object') IS NOT TRUE THEN
--       RAISE EXCEPTION 'payment_event_malformed'
--         USING ERRCODE = '22023',
--               DETAIL = 'The stored event''s PaymentIntent is not a PaymentIntent of this mode with integer amounts, a currency and metadata.';
--     END IF;
--
--     v_pi := v_object ->> 'id';
--     v_amount := (v_object ->> 'amount')::BIGINT;
--     v_received := CASE WHEN v_effect = 'succeeded' THEN (v_object ->> 'amount_received')::BIGINT END;
--     v_currency := v_object ->> 'currency';
--
--     SELECT l.task_id, l.metadata
--       INTO v_link
--       FROM public.mission_control_task_links AS l
--      WHERE l.tenant_id = v_event.tenant_id
--        AND l.record_type = 'stripe_connect_event'
--        AND l.record_id = p_event_id::TEXT
--        AND l.relationship = 'payment_contradiction';
--     IF FOUND THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'contradiction',
--         'reason', v_link.metadata ->> 'reason',
--         'task_id', v_link.task_id,
--         'effect', v_effect,
--         'payment_object_id', v_pi,
--         'donation_id', v_link.metadata -> 'donation_id'
--       );
--     END IF;
--
--     <<decide>>
--     BEGIN
--       SELECT d.id
--         INTO v_candidate
--         FROM public.donations AS d
--        WHERE d.tenant_id = v_event.tenant_id
--          AND d.provider_account_ref = v_event.provider_account_id
--          AND d.livemode = v_event.livemode
--          AND d.stripe_payment_intent_id = v_pi;
--       v_found := FOUND;
--
--       IF v_found THEN
--         PERFORM 1
--            FROM public.donation_saga_outbox AS o
--           WHERE o.tenant_id = v_event.tenant_id
--             AND o.donation_id = v_candidate
--             AND o.kind = 'provider_request'
--           ORDER BY o.id
--             FOR NO KEY UPDATE;
--
--         SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
--                d.stripe_payment_intent_id, d.abandoned_by
--           INTO v_intake
--           FROM public.donations AS d
--          WHERE d.id = v_candidate
--            AND d.stripe_payment_intent_id = v_pi
--            FOR NO KEY UPDATE;
--         v_found := FOUND;
--       END IF;
--
--       IF v_found THEN
--         SELECT l.task_id, l.metadata
--           INTO v_link
--           FROM public.mission_control_task_links AS l
--          WHERE l.tenant_id = v_event.tenant_id
--            AND l.record_type = 'stripe_connect_event'
--            AND l.record_id = p_event_id::TEXT
--            AND l.relationship = 'payment_contradiction';
--         IF FOUND THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'contradiction',
--             'reason', v_link.metadata ->> 'reason',
--             'task_id', v_link.task_id,
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'donation_id', v_link.metadata -> 'donation_id'
--           );
--         END IF;
--       END IF;
--
--       IF NOT v_found THEN
--         IF (pg_catalog.jsonb_typeof(v_object -> 'metadata' -> 'asym_operation') = 'string'
--             AND (v_object -> 'metadata' ->> 'asym_operation')
--                   ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'unmatched',
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'reason', 'no_operation'
--           );
--         END IF;
--         v_operation := v_object -> 'metadata' ->> 'asym_operation';
--
--         SELECT o.donation_id
--           INTO v_candidate
--           FROM public.donation_saga_outbox AS o
--          WHERE o.id = v_operation::UUID
--            AND o.kind = 'provider_request'
--            AND o.tenant_id = v_event.tenant_id
--            AND o.provider_account_ref = v_event.provider_account_id
--            AND o.livemode = v_event.livemode;
--         v_found := FOUND;
--
--         IF NOT v_found THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'unmatched',
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'reason', 'unknown_operation'
--           );
--         END IF;
--         PERFORM 1
--            FROM public.donation_saga_outbox AS o
--           WHERE o.tenant_id = v_event.tenant_id
--             AND o.donation_id = v_candidate
--             AND o.kind = 'provider_request'
--           ORDER BY o.id
--             FOR NO KEY UPDATE;
--
--         SELECT o.id, o.donation_id, o.status, o.first_sent_at, o.amount, o.currency
--           INTO v_request
--           FROM public.donation_saga_outbox AS o
--          WHERE o.id = v_operation::UUID;
--         v_operation_id := v_request.id;
--
--         SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
--                d.stripe_payment_intent_id, d.abandoned_by
--           INTO v_intake
--           FROM public.donations AS d
--          WHERE d.id = v_request.donation_id
--            FOR NO KEY UPDATE;
--
--         SELECT l.task_id, l.metadata
--           INTO v_link
--           FROM public.mission_control_task_links AS l
--          WHERE l.tenant_id = v_event.tenant_id
--            AND l.record_type = 'stripe_connect_event'
--            AND l.record_id = p_event_id::TEXT
--            AND l.relationship = 'payment_contradiction';
--         IF FOUND THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'contradiction',
--             'reason', v_link.metadata ->> 'reason',
--             'task_id', v_link.task_id,
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'donation_id', v_link.metadata -> 'donation_id'
--           );
--         END IF;
--
--         IF (v_intake.stripe_payment_intent_id = v_pi) IS TRUE THEN
--           NULL;
--         ELSIF ((v_object -> 'metadata' -> 'asym_intake') = pg_catalog.to_jsonb(v_request.donation_id::TEXT)) IS NOT TRUE THEN
--           v_reason := 'operation_mismatch';
--           EXIT decide;
--         ELSIF v_intake.stripe_payment_intent_id IS NOT NULL THEN
--           v_reason := 'intake_names_another_object';
--           EXIT decide;
--         ELSIF v_request.status = 'parked' THEN
--           NULL;
--         ELSIF v_request.status IN ('sending', 'retry_wait') AND v_request.first_sent_at IS NOT NULL THEN
--           IF (v_amount = v_request.amount
--               AND v_currency = v_request.currency
--               AND (v_effect <> 'succeeded' OR v_received = v_request.amount)) IS NOT TRUE THEN
--             v_reason := 'amount_mismatch';
--             EXIT decide;
--           END IF;
--           UPDATE public.donations
--              SET stripe_payment_intent_id = v_pi,
--                  updated_at = pg_catalog.clock_timestamp()
--            WHERE id = v_intake.id;
--           v_intake.stripe_payment_intent_id := v_pi;
--         ELSE
--           v_reason := 'request_' || v_request.status;
--           EXIT decide;
--         END IF;
--       END IF;
--
--       IF (v_amount = v_intake.amount
--           AND v_currency = v_intake.currency
--           AND (v_effect <> 'succeeded' OR v_received = v_intake.amount)) IS NOT TRUE THEN
--         v_reason := 'amount_mismatch';
--         EXIT decide;
--       END IF;
--
--       IF v_intake.status = 'abandoned' AND v_effect = 'succeeded' AND v_intake.abandoned_by = 'staff' THEN
--         SELECT c.id
--           INTO v_case_id
--           FROM public.payment_event_cases AS c
--          WHERE c.tenant_id = v_event.tenant_id
--            AND c.event_id = p_event_id
--            AND c.kind = 'paid_after_abandon';
--         IF NOT FOUND THEN
--           INSERT INTO public.payment_event_cases (
--             tenant_id,
--             kind,
--             event_id,
--             payment_object_id,
--             donation_id,
--             legal_entity_id
--           )
--           VALUES (
--             v_event.tenant_id,
--             'paid_after_abandon',
--             p_event_id,
--             v_pi,
--             v_intake.id,
--             v_intake.legal_entity_id
--           )
--           RETURNING id INTO v_case_id;
--
--           INSERT INTO public.mission_control_tasks (
--             tenant_id,
--             title,
--             description,
--             status,
--             urgency,
--             source_module,
--             issue_type,
--             created_by_kind
--           )
--           VALUES (
--             v_event.tenant_id,
--             'Payment received for an abandoned gift',
--             pg_catalog.format(
--               'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, which staff abandoned. No gift was created; case %s needs a decision.',
--               p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
--               v_pi, v_intake.id, v_case_id
--             ),
--             'open',
--             'high',
--             'payments',
--             'payment_after_abandon',
--             'system'
--           )
--           RETURNING id INTO v_task_id;
--
--           INSERT INTO public.mission_control_task_links (
--             tenant_id,
--             task_id,
--             record_type,
--             record_id,
--             relationship,
--             metadata
--           )
--           VALUES (
--             v_event.tenant_id,
--             v_task_id,
--             'payment_event_case',
--             v_case_id::TEXT,
--             'payment_event_case_opened',
--             pg_catalog.jsonb_build_object(
--               'kind', 'paid_after_abandon',
--               'event_id', p_event_id,
--               'donation_id', v_intake.id,
--               'payment_object_id', v_pi
--             )
--           );
--         END IF;
--
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', 'case_opened',
--           'kind', 'paid_after_abandon',
--           'effect', v_effect,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'case_id', v_case_id
--         );
--       END IF;
--
--       IF v_intake.status = 'abandoned' AND v_intake.abandoned_by = 'staff' THEN
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', CASE WHEN v_effect = 'canceled' THEN 'applied' ELSE 'stale' END,
--           'effect', v_effect,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'status', v_intake.status
--         );
--       END IF;
--
--       SELECT o.id, o.status, o.amount, o.currency
--         INTO v_create
--         FROM public.donation_saga_outbox AS o
--        WHERE o.tenant_id = v_intake.tenant_id
--          AND o.donation_id = v_intake.id
--          AND o.kind = 'provider_request'
--          AND o.request_kind = 'create_payment';
--       IF FOUND AND v_create.status = 'parked' THEN
--         IF (v_amount = v_create.amount
--             AND v_currency = v_create.currency
--             AND (v_effect <> 'succeeded' OR v_received = v_create.amount)
--             AND v_amount = v_intake.amount
--             AND v_currency = v_intake.currency) IS NOT TRUE THEN
--           v_reason := 'amount_mismatch';
--           EXIT decide;
--         END IF;
--         SELECT c.id
--           INTO v_case_id
--           FROM public.payment_repair_cases AS c
--          WHERE c.tenant_id = v_event.tenant_id
--            AND c.operation_id = v_create.id
--            AND c.resolved_at IS NULL;
--         IF v_case_id IS NOT NULL OR v_effect <> 'succeeded' THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'case_evidence',
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'donation_id', v_intake.id,
--             'case_id', v_case_id
--           );
--         END IF;
--
--         SELECT c.id
--           INTO v_case_id
--           FROM public.payment_event_cases AS c
--          WHERE c.tenant_id = v_event.tenant_id
--            AND c.event_id = p_event_id
--            AND c.kind = 'paid_while_parked';
--         IF NOT FOUND THEN
--           INSERT INTO public.payment_event_cases (
--             tenant_id,
--             kind,
--             event_id,
--             payment_object_id,
--             donation_id,
--             legal_entity_id
--           )
--           VALUES (
--             v_event.tenant_id,
--             'paid_while_parked',
--             p_event_id,
--             v_pi,
--             v_intake.id,
--             v_intake.legal_entity_id
--           )
--           RETURNING id INTO v_case_id;
--
--           INSERT INTO public.mission_control_tasks (
--             tenant_id,
--             title,
--             description,
--             status,
--             urgency,
--             source_module,
--             issue_type,
--             created_by_kind
--           )
--           VALUES (
--             v_event.tenant_id,
--             'Payment received while its request was parked',
--             pg_catalog.format(
--               'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, whose payment request %s is parked with no open repair case. No gift was created; case %s needs a decision.',
--               p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
--               v_pi, v_intake.id, v_create.id, v_case_id
--             ),
--             'open',
--             'high',
--             'payments',
--             'payment_while_parked',
--             'system'
--           )
--           RETURNING id INTO v_task_id;
--
--           INSERT INTO public.mission_control_task_links (
--             tenant_id,
--             task_id,
--             record_type,
--             record_id,
--             relationship,
--             metadata
--           )
--           VALUES (
--             v_event.tenant_id,
--             v_task_id,
--             'payment_event_case',
--             v_case_id::TEXT,
--             'payment_event_case_opened',
--             pg_catalog.jsonb_build_object(
--               'kind', 'paid_while_parked',
--               'event_id', p_event_id,
--               'donation_id', v_intake.id,
--               'payment_object_id', v_pi,
--               'operation_id', v_create.id
--             )
--           );
--         END IF;
--
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', 'case_opened',
--           'kind', 'paid_while_parked',
--           'effect', v_effect,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'case_id', v_case_id
--         );
--       END IF;
--
--       SELECT p.effect_kind
--         INTO v_earlier
--         FROM public.payment_observations AS p
--        WHERE p.event_id = p_event_id;
--       IF FOUND THEN
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', 'no_change',
--           'effect', v_earlier,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'status', v_intake.status
--         );
--       END IF;
--
--       SELECT p.effect_kind
--         INTO v_earlier
--         FROM public.payment_observations AS p
--        WHERE p.provider_account_ref = v_event.provider_account_id
--          AND p.livemode = v_event.livemode
--          AND p.payment_object_id = v_pi
--          AND p.effect_kind IN ('succeeded', 'canceled');
--       IF NOT FOUND THEN
--         v_earlier := NULL;
--       END IF;
--
--       IF v_earlier IS NOT NULL AND v_effect = v_earlier THEN
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', 'no_change',
--           'effect', v_effect,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'status', v_intake.status
--         );
--       END IF;
--
--       IF v_earlier = 'succeeded' AND v_effect = 'canceled' THEN
--         v_reason := 'cancel_after_success';
--         EXIT decide;
--       END IF;
--
--       IF v_earlier = 'canceled' AND v_effect = 'succeeded' THEN
--         v_reason := 'success_after_cancel';
--         EXIT decide;
--       END IF;
--
--       IF v_effect IN ('processing', 'payment_failed') THEN
--         SELECT NOT EXISTS (
--                  SELECT 1
--                    FROM public.payment_observations AS p
--                   WHERE p.tenant_id = v_intake.tenant_id
--                     AND p.donation_id = v_intake.id
--                     AND p.payment_object_id = v_pi
--                     AND p.effect_kind IN ('processing', 'payment_failed')
--                     AND p.provider_created_at >= v_event.event_created_at
--                )
--           INTO v_newer;
--         IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN
--           v_outcome := 'stale';
--           v_status_after := v_intake.status;
--         ELSE
--           v_outcome := 'applied';
--           v_status_after := CASE v_effect WHEN 'processing' THEN 'processing' ELSE 'failed' END;
--         END IF;
--       ELSE
--         v_outcome := 'applied';
--         v_status_after := CASE
--           WHEN v_effect = 'succeeded' THEN 'completed'
--           WHEN v_intake.status = 'abandoned' THEN 'abandoned'
--           ELSE 'failed'
--         END;
--       END IF;
--
--       INSERT INTO public.payment_observations (
--         tenant_id,
--         donation_id,
--         event_id,
--         provider_account_ref,
--         livemode,
--         payment_object_id,
--         effect_kind,
--         provider_created_at,
--         amount,
--         currency
--       )
--       VALUES (
--         v_intake.tenant_id,
--         v_intake.id,
--         p_event_id,
--         v_event.provider_account_id,
--         v_event.livemode,
--         v_pi,
--         v_effect,
--         v_event.event_created_at,
--         v_amount,
--         v_currency
--       )
--       ON CONFLICT DO NOTHING
--       RETURNING id INTO v_observed;
--
--       IF v_observed IS NULL THEN
--         SELECT p.effect_kind
--           INTO v_earlier
--           FROM public.payment_observations AS p
--          WHERE p.event_id = p_event_id;
--         IF FOUND THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'no_change',
--             'effect', v_earlier,
--             'payment_object_id', v_pi,
--             'donation_id', v_intake.id,
--             'status', v_intake.status
--           );
--         END IF;
--         SELECT p.effect_kind
--           INTO v_earlier
--           FROM public.payment_observations AS p
--          WHERE p.provider_account_ref = v_event.provider_account_id
--            AND p.livemode = v_event.livemode
--            AND p.payment_object_id = v_pi
--            AND p.effect_kind IN ('succeeded', 'canceled');
--         IF v_earlier = v_effect THEN
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'no_change',
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'donation_id', v_intake.id,
--             'status', v_intake.status
--           );
--         END IF;
--         v_reason := CASE v_effect WHEN 'canceled' THEN 'cancel_after_success' ELSE 'success_after_cancel' END;
--         EXIT decide;
--       END IF;
--
--       IF v_effect = 'payment_failed' AND v_intake.status IN ('pending', 'processing', 'failed') THEN
--         SELECT pg_catalog.count(DISTINCT p.event_id)
--           INTO v_declines
--           FROM public.payment_observations AS p
--          WHERE p.tenant_id = v_intake.tenant_id
--            AND p.donation_id = v_intake.id
--            AND p.provider_account_ref = v_event.provider_account_id
--            AND p.livemode = v_event.livemode
--            AND p.payment_object_id = v_pi
--            AND p.effect_kind = 'payment_failed';
--
--         IF v_declines >= 4 AND NOT EXISTS (
--              SELECT 1
--                FROM public.payment_observations AS p
--               WHERE p.provider_account_ref = v_event.provider_account_id
--                 AND p.livemode = v_event.livemode
--                 AND p.payment_object_id = v_pi
--                 AND p.effect_kind IN ('succeeded', 'canceled')
--            ) THEN
--           v_abandon_at := pg_catalog.clock_timestamp();
--
--           IF v_intake.status = 'processing' THEN
--             UPDATE public.donations
--                SET status = 'failed',
--                    updated_at = v_abandon_at
--              WHERE id = v_intake.id;
--           END IF;
--
--           UPDATE public.donations
--              SET status = 'abandoned',
--                  abandoned_by = 'sweep',
--                  updated_at = v_abandon_at
--            WHERE id = v_intake.id;
--
--           v_abandoned := ARRAY(
--             SELECT o.id
--               FROM public.donation_saga_outbox AS o
--              WHERE o.tenant_id = v_intake.tenant_id
--                AND o.donation_id = v_intake.id
--                AND o.kind = 'provider_request'
--                AND o.request_kind = 'create_payment'
--                AND o.status = 'queued'
--              ORDER BY o.id
--           );
--
--           UPDATE public.donation_saga_outbox AS o
--              SET status = 'abandoned',
--                  updated_at = v_abandon_at
--            WHERE o.tenant_id = v_intake.tenant_id
--              AND o.id = ANY (v_abandoned)
--              AND o.status = 'queued';
--           GET DIAGNOSTICS v_moved = ROW_COUNT;
--           IF v_moved <> COALESCE(pg_catalog.cardinality(v_abandoned), 0) THEN
--             RAISE EXCEPTION 'provider_request_abandon_lost'
--               USING ERRCODE = '40001',
--                     DETAIL = 'A request locked for abandoning was not abandoned.';
--           END IF;
--
--           v_cancel_params := pg_catalog.jsonb_build_object(
--             'payment_intent', v_pi,
--             'cancellation_reason', 'abandoned'
--           );
--           INSERT INTO public.donation_saga_outbox (
--             id,
--             tenant_id,
--             donation_id,
--             amount,
--             currency,
--             idempotency_key,
--             status,
--             next_attempt_at,
--             request_kind,
--             provider_account_ref,
--             livemode,
--             request_params,
--             request_digest
--           )
--           VALUES (
--             pg_catalog.gen_random_uuid(),
--             v_intake.tenant_id,
--             v_intake.id,
--             v_intake.amount,
--             v_intake.currency,
--             'gift:' || v_intake.id::TEXT || ':cancel_payment',
--             'queued',
--             v_abandon_at,
--             'cancel_payment',
--             v_event.provider_account_id,
--             v_event.livemode,
--             v_cancel_params,
--             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_cancel_params::TEXT, 'UTF8')), 'hex')
--           )
--           ON CONFLICT DO NOTHING
--           RETURNING id INTO v_cancel_op;
--
--           SELECT b.id, b.status
--             INTO v_binding_id, v_binding_status
--             FROM public.donations AS d
--             JOIN public.payment_account_bindings AS b
--               ON b.tenant_id = d.tenant_id
--              AND b.id = d.payment_account_binding_id
--            WHERE d.id = v_intake.id;
--
--           IF v_cancel_op IS NOT NULL AND v_binding_status = 'disconnected' THEN
--             UPDATE public.donation_saga_outbox AS o
--                SET status = 'parked',
--                    last_error_code = 'binding_disconnected',
--                    updated_at = v_abandon_at
--              WHERE o.tenant_id = v_intake.tenant_id
--                AND o.id = v_cancel_op
--                AND o.status = 'queued';
--
--             SELECT l.task_id
--               INTO v_disconnect_task
--               FROM public.mission_control_task_links AS l
--              WHERE l.tenant_id = v_intake.tenant_id
--                AND l.record_type = 'payment_account_binding'
--                AND l.record_id = v_binding_id::TEXT
--                AND l.relationship = 'disconnected_binding'
--              ORDER BY l.created_at DESC, l.id DESC
--              LIMIT 1;
--
--             IF v_disconnect_task IS NOT NULL THEN
--               INSERT INTO public.mission_control_task_links (
--                 tenant_id,
--                 task_id,
--                 record_type,
--                 record_id,
--                 relationship,
--                 metadata
--               )
--               VALUES (
--                 v_intake.tenant_id,
--                 v_disconnect_task,
--                 'donation_saga_outbox',
--                 v_cancel_op::TEXT,
--                 'provider_request_parked_disconnected',
--                 pg_catalog.jsonb_build_object('binding_id', v_binding_id, 'event_id', p_event_id)
--               );
--             END IF;
--
--             v_parked_op := v_cancel_op;
--             v_cancel_op := NULL;
--           END IF;
--
--           INSERT INTO public.audit_logs (
--             tenant_id,
--             user_id,
--             action,
--             resource_type,
--             resource_id,
--             details
--           )
--           VALUES (
--             v_intake.tenant_id,
--             NULL,
--             'donation_abandoned',
--             'donation',
--             v_intake.id::TEXT,
--             pg_catalog.jsonb_build_object(
--               'abandoned_by', 'sweep',
--               'reason', 'fourth_decline',
--               'declines', v_declines,
--               'event_id', p_event_id,
--               'status_before', v_intake.status,
--               'abandoned_requests', pg_catalog.to_jsonb(v_abandoned),
--               'cancel_operation_id', COALESCE(v_cancel_op, v_parked_op),
--               'cancel_parked', v_parked_op IS NOT NULL
--             )
--           );
--
--           RETURN pg_catalog.jsonb_build_object(
--             'outcome', 'abandoned',
--             'reason', 'fourth_decline',
--             'effect', v_effect,
--             'payment_object_id', v_pi,
--             'donation_id', v_intake.id,
--             'declines', v_declines,
--             'cancel_operation_id', v_cancel_op,
--             'cancel_parked_operation_id', v_parked_op
--           );
--         END IF;
--       END IF;
--
--       IF v_outcome = 'stale' THEN
--         RETURN pg_catalog.jsonb_build_object(
--           'outcome', 'stale',
--           'effect', v_effect,
--           'payment_object_id', v_pi,
--           'donation_id', v_intake.id,
--           'status', v_intake.status
--         );
--       END IF;
--
--       IF v_status_after IS DISTINCT FROM v_intake.status THEN
--         UPDATE public.donations
--            SET status = v_status_after,
--                updated_at = pg_catalog.clock_timestamp()
--          WHERE id = v_intake.id;
--       END IF;
--
--       v_holds := '[]'::JSONB;
--       v_cancels := ARRAY[]::UUID[];
--
--       IF v_effect = 'succeeded' THEN
--         SELECT g.id
--           INTO v_gift_id
--           FROM public.staged_gifts AS g
--          WHERE g.tenant_id = v_intake.tenant_id
--            AND g.donation_id = v_intake.id;
--         IF FOUND THEN
--           v_gift_id := NULL;
--         ELSE
--           SELECT c.email, c.first_name, c.last_name, c.address,
--                  c.actor_user_id, c.actor_email, c.actor_email_confirmed
--             INTO v_contact
--             FROM public.donation_intake_contacts AS c
--            WHERE c.tenant_id = v_intake.tenant_id
--              AND c.donation_id = v_intake.id;
--
--           v_given_name := NULLIF(pg_catalog.btrim(
--             pg_catalog.btrim(COALESCE(v_contact.first_name, ''),
--               E' \t\n\r\u000B\f                 　﻿')
--             || ' ' ||
--             pg_catalog.btrim(COALESCE(v_contact.last_name, ''),
--               E' \t\n\r\u000B\f                 　﻿'),
--             ' '), '');
--
--           v_party := NULL;
--           v_via := NULL;
--           v_membership := false;
--
--           IF v_contact.actor_user_id IS NOT NULL THEN
--             PERFORM pg_catalog.pg_advisory_xact_lock(
--               pg_catalog.hashtext('donor_party_writer'),
--               pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_contact.actor_user_id::TEXT)
--             );
--
--             SELECT al.party_id
--               INTO v_party
--               FROM public.account_links AS al
--              WHERE al.tenant_id = v_intake.tenant_id
--                AND al.user_id = v_contact.actor_user_id;
--             IF v_party IS NOT NULL THEN
--               v_via := 'account_link';
--             ELSE
--               SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(m.party_id))[1] END
--                 INTO v_party
--                 FROM public.missionaries AS m
--                WHERE m.tenant_id = v_intake.tenant_id
--                  AND m.profile_id = v_contact.actor_user_id;
--               IF v_party IS NOT NULL THEN
--                 v_via := 'worker_row';
--               ELSE
--                 SELECT d.party_id
--                   INTO v_party
--                   FROM public.donors AS d
--                  WHERE d.tenant_id = v_intake.tenant_id
--                    AND d.profile_id = v_contact.actor_user_id
--                    AND d.party_id IS NOT NULL;
--                 IF v_party IS NOT NULL THEN
--                   v_via := 'login_donor';
--                 END IF;
--               END IF;
--             END IF;
--
--             IF v_party IS NOT NULL THEN
--               SELECT p.display_name
--                 INTO v_donor_name
--                 FROM public.parties AS p
--                WHERE p.tenant_id = v_intake.tenant_id
--                  AND p.id = v_party
--                  FOR UPDATE;
--
--               SELECT pg_catalog.count(*), (pg_catalog.array_agg(d.id ORDER BY d.id))[1]
--                 INTO v_donor_count, v_donor_id
--                 FROM public.donors AS d
--                WHERE d.tenant_id = v_intake.tenant_id
--                  AND d.party_id = v_party;
--
--               IF v_donor_count > 1 THEN
--                 RAISE EXCEPTION 'more_than_one_donor'
--                   USING ERRCODE = '21000',
--                         DETAIL = 'The giver''s Party has more than one donor in this organization.';
--               END IF;
--
--               IF v_donor_count = 0 THEN
--                 IF public.donor_party_for_insert(v_intake.tenant_id, v_contact.actor_user_id, NULL, NULL)
--                      IS DISTINCT FROM v_party THEN
--                   RAISE EXCEPTION 'giver_party_moved'
--                     USING ERRCODE = '40001',
--                           DETAIL = 'The Party writer named another Party under the same lock.';
--                 END IF;
--                 INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences, total_given)
--                 VALUES (v_intake.tenant_id, v_party, v_donor_name, '{}'::JSONB, 0)
--                 RETURNING id INTO v_donor_id;
--                 IF v_via = 'account_link' THEN
--                   v_membership := private.grant_linked_donor_membership(
--                     v_intake.tenant_id, v_contact.actor_user_id, v_party);
--                 END IF;
--                 v_via := v_via || ':new_donor';
--               END IF;
--             END IF;
--           END IF;
--
--           IF v_party IS NULL THEN
--             v_match_email := CASE
--               WHEN v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN v_contact.actor_email
--               ELSE v_contact.email
--             END;
--             v_norm_email := NULLIF(public.normalize_email(v_match_email), '');
--
--             IF v_norm_email IS NULL THEN
--               RAISE EXCEPTION 'giver_email_missing'
--                 USING ERRCODE = '22023',
--                       DETAIL = 'A paid intake with no account to resolve needs the giver''s email.';
--             END IF;
--
--             PERFORM pg_catalog.pg_advisory_xact_lock(
--               pg_catalog.hashtext('donor_email_writer'),
--               pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_norm_email)
--             );
--
--             SELECT d.id, d.name
--               INTO v_donor_id, v_donor_name
--               FROM public.donors AS d
--              WHERE d.tenant_id = v_intake.tenant_id
--                AND d.email_normalized = v_norm_email;
--
--             IF v_donor_id IS NOT NULL THEN
--               v_via := 'email_match';
--               IF private.money_entered_name(v_contact.first_name, v_contact.last_name)
--                    IS DISTINCT FROM private.money_norm(v_donor_name) THEN
--                 v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--                   'reason', 'name_mismatch',
--                   'details', pg_catalog.jsonb_build_object('donor_id', v_donor_id)));
--               END IF;
--             ELSE
--               v_candidates := private.money_duplicate_donors(
--                 v_intake.tenant_id, v_contact.first_name, v_contact.last_name, v_contact.address, NULL);
--
--               v_party := public.donor_party_for_insert(v_intake.tenant_id, NULL, v_given_name, v_match_email);
--               v_donor_id := private.insert_giver_donor(
--                 v_intake.tenant_id, v_party, v_given_name, v_match_email, v_contact.address);
--               v_via := 'new_party';
--
--               IF pg_catalog.cardinality(v_candidates) > 0 THEN
--                 v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--                   'reason', 'possible_duplicate',
--                   'details', pg_catalog.jsonb_build_object(
--                     'donor_id', v_donor_id,
--                     'candidates', pg_catalog.to_jsonb(v_candidates))));
--               END IF;
--             END IF;
--           END IF;
--
--           SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
--             INTO v_restricted
--             FROM (
--               SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
--                 FROM public.donation_intake_lines AS l
--                WHERE l.tenant_id = v_intake.tenant_id
--                  AND l.donation_id = v_intake.id
--             ) AS w
--             LEFT JOIN public.missionaries AS m
--               ON m.tenant_id = v_intake.tenant_id
--              AND m.id = w.missionary_id
--             LEFT JOIN public.parties AS p
--               ON p.tenant_id = m.tenant_id
--              AND p.id = m.party_id
--            WHERE w.missionary_id IS NOT NULL
--              AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;
--           IF pg_catalog.cardinality(v_restricted) > 0 THEN
--             v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--               'reason', 'restricted_worker',
--               'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
--           END IF;
--
--           SELECT cp.large_gift_threshold_cents
--             INTO v_threshold
--             FROM public.contribution_approval_policies AS cp
--            WHERE cp.tenant_id = v_intake.tenant_id;
--           v_large := private.money_large_gift_hold(v_intake.amount, v_intake.currency, v_threshold);
--           IF v_large IS NOT NULL THEN
--             v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
--               'reason', v_large,
--               'details', pg_catalog.jsonb_build_object(
--                 'amount', v_intake.amount,
--                 'currency', v_intake.currency,
--                 'threshold_cents', v_threshold)));
--           END IF;
--
--           v_attribution_held := pg_catalog.jsonb_path_exists(
--             v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');
--
--           SELECT pg_catalog.count(*)
--             INTO v_line_count
--             FROM public.donation_intake_lines AS l
--            WHERE l.tenant_id = v_intake.tenant_id
--              AND l.donation_id = v_intake.id;
--
--           INSERT INTO public.staged_gifts (
--             tenant_id,
--             donation_id,
--             legal_entity_id,
--             donor_id,
--             amount,
--             currency,
--             status,
--             donor_match_status,
--             allocation_status,
--             review_reason,
--             stripe_payment_intent_id,
--             stripe_event_id
--           )
--           VALUES (
--             v_intake.tenant_id,
--             v_intake.id,
--             v_intake.legal_entity_id,
--             v_donor_id,
--             v_intake.amount,
--             v_intake.currency,
--             'needs_review',
--             CASE WHEN v_attribution_held THEN 'needs_review' ELSE 'matched' END,
--             CASE WHEN v_line_count > 1 THEN 'split' ELSE 'single_allocation' END,
--             CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
--             v_pi,
--             v_event.stripe_event_id
--           )
--           RETURNING id INTO v_gift_id;
--
--           INSERT INTO public.staged_gift_allocations (
--             tenant_id,
--             staged_gift_id,
--             legal_entity_id,
--             line_number,
--             fund_id,
--             missionary_id,
--             is_fee_cover,
--             amount
--           )
--           SELECT l.tenant_id,
--                  v_gift_id,
--                  l.legal_entity_id,
--                  l.line_number,
--                  l.fund_id,
--                  l.missionary_id,
--                  l.is_fee_cover,
--                  l.amount
--             FROM public.donation_intake_lines AS l
--            WHERE l.tenant_id = v_intake.tenant_id
--              AND l.donation_id = v_intake.id
--            ORDER BY l.line_number;
--
--           INSERT INTO public.staged_gift_holds (
--             tenant_id,
--             staged_gift_id,
--             donation_id,
--             legal_entity_id,
--             reason,
--             details
--           )
--           SELECT v_intake.tenant_id,
--                  v_gift_id,
--                  v_intake.id,
--                  v_intake.legal_entity_id,
--                  h.value ->> 'reason',
--                  h.value -> 'details'
--             FROM pg_catalog.jsonb_array_elements(v_holds) AS h;
--
--           UPDATE public.donations
--              SET donor_id = v_donor_id,
--                  updated_at = pg_catalog.clock_timestamp()
--            WHERE id = v_intake.id;
--
--           IF v_intake.status = 'abandoned' THEN
--             FOR v_cancel_id IN
--               UPDATE public.donation_saga_outbox AS o
--                  SET status = 'abandoned',
--                      updated_at = pg_catalog.clock_timestamp()
--                WHERE o.tenant_id = v_intake.tenant_id
--                  AND o.donation_id = v_intake.id
--                  AND o.kind = 'provider_request'
--                  AND o.request_kind = 'cancel_payment'
--                  AND o.status = 'queued'
--               RETURNING o.id
--             LOOP
--               v_cancels := v_cancels || v_cancel_id;
--             END LOOP;
--           END IF;
--         END IF;
--       END IF;
--
--       INSERT INTO public.audit_logs (
--         tenant_id,
--         user_id,
--         action,
--         resource_type,
--         resource_id,
--         details
--       )
--       VALUES (
--         v_intake.tenant_id,
--         NULL,
--         'payment_applied',
--         'donation',
--         v_intake.id::TEXT,
--         pg_catalog.jsonb_build_object(
--           'event_id', p_event_id,
--           'stripe_event_id', v_event.stripe_event_id,
--           'effect', v_effect,
--           'status_before', v_intake.status,
--           'status_after', v_status_after,
--           'staged_gift_id', v_gift_id,
--           'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
--           'giver_resolved_by', CASE WHEN v_gift_id IS NOT NULL THEN v_via END,
--           'donor_membership_granted', CASE WHEN v_gift_id IS NOT NULL THEN v_membership END,
--           'holds', CASE WHEN v_gift_id IS NOT NULL THEN v_holds END,
--           'cancel_requests_abandoned', pg_catalog.to_jsonb(v_cancels)
--         )
--       );
--
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'applied',
--         'effect', v_effect,
--         'payment_object_id', v_pi,
--         'donation_id', v_intake.id,
--         'status', v_status_after,
--         'staged_gift_id', v_gift_id,
--         'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
--         'holds', CASE WHEN v_gift_id IS NOT NULL
--                       THEN (SELECT COALESCE(pg_catalog.jsonb_agg(h.value ->> 'reason' ORDER BY h.value ->> 'reason'), '[]'::JSONB)
--                               FROM pg_catalog.jsonb_array_elements(v_holds) AS h)
--                       END
--       );
--     END decide;
--
--     SELECT l.task_id, l.metadata
--       INTO v_link
--       FROM public.mission_control_task_links AS l
--      WHERE l.tenant_id = v_event.tenant_id
--        AND l.record_type = 'stripe_connect_event'
--        AND l.record_id = p_event_id::TEXT
--        AND l.relationship = 'payment_contradiction';
--     IF FOUND THEN
--       RETURN pg_catalog.jsonb_build_object(
--         'outcome', 'contradiction',
--         'reason', v_link.metadata ->> 'reason',
--         'task_id', v_link.task_id,
--         'effect', v_effect,
--         'payment_object_id', v_pi,
--         'donation_id', v_link.metadata -> 'donation_id'
--       );
--     END IF;
--
--     INSERT INTO public.mission_control_tasks (
--       tenant_id,
--       title,
--       description,
--       status,
--       urgency,
--       source_module,
--       issue_type,
--       created_by_kind
--     )
--     VALUES (
--       v_event.tenant_id,
--       'Payment event contradicts its intake',
--       pg_catalog.format(
--         'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s contradicts intake %s (request %s): %s. No money row was changed.',
--         p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
--         v_event.livemode, v_pi, COALESCE(v_intake.id::TEXT, 'none'),
--         COALESCE(v_operation_id::TEXT, 'none'), v_reason
--       ),
--       'open',
--       'high',
--       'payments',
--       'payment_contradiction',
--       'system'
--     )
--     RETURNING id INTO v_task_id;
--
--     INSERT INTO public.mission_control_task_links (
--       tenant_id,
--       task_id,
--       record_type,
--       record_id,
--       relationship,
--       metadata
--     )
--     VALUES (
--       v_event.tenant_id,
--       v_task_id,
--       'stripe_connect_event',
--       p_event_id::TEXT,
--       'payment_contradiction',
--       pg_catalog.jsonb_build_object(
--         'reason', v_reason,
--         'donation_id', v_intake.id,
--         'operation_id', v_operation_id,
--         'payment_object_id', v_pi
--       )
--     );
--
--     RETURN pg_catalog.jsonb_build_object(
--       'outcome', 'contradiction',
--       'reason', v_reason,
--       'task_id', v_task_id,
--       'effect', v_effect,
--       'payment_object_id', v_pi,
--       'donation_id', pg_catalog.to_jsonb(v_intake.id)
--     );
--   END;
--   $$;
--
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
--   SET LOCAL ROLE tenant_guard;
--
--   -- 20261125050500, lines 228-331 and 334-400 (CREATE OR REPLACE) and 551-554:
--   CREATE OR REPLACE FUNCTION tenant_guard.start_account_claim(p_tenant_id UUID)
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_user UUID;
--     v_request_tenant_id UUID;
--     v_email TEXT;
--     v_donor RECORD;
--     v_outcome TEXT;
--     v_claim UUID;
--   BEGIN
--     v_user := tenant_guard.caller_id();
--     IF v_user IS NULL THEN
--       RETURN pg_catalog.jsonb_build_object('status', 'received');
--     END IF;
--
--     BEGIN
--       v_request_tenant_id := authz.request_tenant_id();
--     EXCEPTION WHEN invalid_text_representation THEN
--       v_request_tenant_id := NULL;
--     END;
--     IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
--       RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
--         USING ERRCODE = '42501';
--     END IF;
--
--     IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--       RETURN pg_catalog.jsonb_build_object('status', 'received');
--     END IF;
--     PERFORM tenant_guard.enter(p_tenant_id);
--
--     PERFORM 1
--        FROM authz.memberships AS m
--       WHERE m.tenant_id = p_tenant_id
--         AND m.user_id = v_user
--       ORDER BY m.id
--         FOR UPDATE;
--
--     v_email := private.login_confirmed_email(v_user);
--     IF v_email IS NULL THEN
--       v_outcome := 'email_not_confirmed';
--     ELSIF private.is_platform_operator(v_user) THEN
--       v_outcome := 'platform_operator';
--     ELSIF EXISTS (
--       SELECT 1 FROM public.account_links AS al
--        WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
--     ) THEN
--       v_outcome := 'caller_already_linked';
--     ELSE
--       SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email);
--       IF NOT FOUND THEN
--         v_outcome := 'no_matching_donor';
--       ELSIF v_donor.linked THEN
--         v_outcome := 'donor_already_linked';
--       ELSE
--         BEGIN
--           PERFORM 1
--              FROM public.parties AS p
--             WHERE p.tenant_id = p_tenant_id
--               AND p.id = v_donor.party_id
--               FOR UPDATE NOWAIT;
--           SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id);
--           IF NOT FOUND THEN
--             v_outcome := 'no_matching_donor';
--           ELSIF v_donor.linked THEN
--             v_outcome := 'donor_already_linked';
--           ELSIF EXISTS (
--             SELECT 1 FROM public.account_claim_requests AS c
--              WHERE c.tenant_id = p_tenant_id
--                AND c.requested_by = v_user
--                AND c.donor_id = v_donor.donor_id
--                AND c.status = 'pending'
--                AND c.token_redeemed_at IS NULL
--                AND (c.token_expires_at IS NULL OR c.token_expires_at > pg_catalog.now())
--           ) THEN
--             v_outcome := 'claim_already_open';
--           ELSE
--             INSERT INTO public.account_claim_requests (
--               tenant_id, donor_id, email, requested_by, status, match_type, match_confidence
--             )
--             VALUES (p_tenant_id, v_donor.donor_id, v_email, v_user, 'pending', 'confirmed_email', 'exact')
--             RETURNING id INTO v_claim;
--             v_outcome := 'claim_opened';
--           END IF;
--         EXCEPTION WHEN unique_violation OR lock_not_available THEN
--           v_claim := NULL;
--           v_outcome := 'claim_already_open';
--         END;
--       END IF;
--     END IF;
--
--     INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--     VALUES (
--       p_tenant_id, v_user, 'account_claim_started', 'account_claim', v_claim::TEXT,
--       pg_catalog.jsonb_build_object('outcome', v_outcome)
--     );
--
--     RETURN pg_catalog.jsonb_build_object('status', 'received');
--   END;
--   $$;
--
--   CREATE OR REPLACE FUNCTION tenant_guard.issue_account_claim_token(
--     p_tenant_id UUID,
--     p_claim_id UUID,
--     p_token_sha256 BYTEA
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_claim RECORD;
--     v_donor RECORD;
--     v_expires TIMESTAMPTZ;
--   BEGIN
--     PERFORM tenant_guard.enter(p_tenant_id);
--     IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--       RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
--     END IF;
--
--     SELECT c.id, c.donor_id, c.email_normalized, c.requested_by, c.status, c.token_sha256
--       INTO v_claim
--       FROM public.account_claim_requests AS c
--      WHERE c.tenant_id = p_tenant_id
--        AND c.id = p_claim_id
--      FOR UPDATE;
--     IF NOT FOUND
--        OR v_claim.status <> 'pending'
--        OR v_claim.token_sha256 IS NOT NULL
--        OR v_claim.donor_id IS NULL
--        OR v_claim.requested_by IS NULL
--        OR p_token_sha256 IS NULL
--        OR pg_catalog.octet_length(p_token_sha256) <> 32 THEN
--       RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
--     END IF;
--
--     IF EXISTS (
--       SELECT 1 FROM public.account_links AS al
--        WHERE al.tenant_id = p_tenant_id AND al.user_id = v_claim.requested_by
--     ) THEN
--       RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
--     END IF;
--
--     SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id);
--     IF NOT FOUND OR v_donor.linked OR v_donor.email_normalized IS DISTINCT FROM v_claim.email_normalized THEN
--       RETURN pg_catalog.jsonb_build_object('issued', false, 'tenant_id', tenant_guard.current_tenant_id());
--     END IF;
--
--     v_expires := pg_catalog.now() + private.account_claim_token_lifetime();
--     UPDATE public.account_claim_requests AS c
--        SET token_sha256 = p_token_sha256,
--            token_expires_at = v_expires,
--            donor_email_at_issue = v_donor.email_normalized,
--            updated_at = pg_catalog.now()
--      WHERE c.tenant_id = p_tenant_id
--        AND c.id = v_claim.id;
--
--     RETURN pg_catalog.jsonb_build_object(
--       'issued', true,
--       'tenant_id', tenant_guard.current_tenant_id(),
--       'claim_id', v_claim.id,
--       'email', v_donor.email,
--       'expires_at', v_expires
--     );
--   END;
--   $$;
--
--   COMMENT ON FUNCTION tenant_guard.start_account_claim(UUID) IS
--     'Pre-membership human command (AL-2678, W5-R5): opens a claim on the unclaimed donor whose email matches the caller''s confirmed Auth email, in the organization the request names. Answers {"status":"received"} for every outcome.';
--   COMMENT ON FUNCTION tenant_guard.issue_account_claim_token(UUID, UUID, BYTEA) IS
--     'Worker command (AL-2678): sets the digest and 24-hour expiry of an open claim''s token and returns the address the mail step sends it to.';
--
--   -- 20261127090200, lines 78-246:
--   CREATE OR REPLACE FUNCTION tenant_guard.redeem_account_claim(p_tenant_id UUID, p_token TEXT)
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_user UUID;
--     v_request_tenant_id UUID;
--     v_found RECORD;
--     v_known BOOLEAN;
--     v_claim RECORD;
--     v_donor RECORD;
--     v_reason TEXT;
--     v_link UUID;
--     v_other_party UUID;
--   BEGIN
--     IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
--       RAISE EXCEPTION 'read_committed_required'
--         USING ERRCODE = '25001',
--               DETAIL = 'The claim''s redemption runs only at READ COMMITTED.';
--     END IF;
--
--     v_user := tenant_guard.caller_id();
--     IF v_user IS NULL THEN
--       RETURN pg_catalog.jsonb_build_object('status', 'refused');
--     END IF;
--
--     BEGIN
--       v_request_tenant_id := authz.request_tenant_id();
--     EXCEPTION WHEN invalid_text_representation THEN
--       v_request_tenant_id := NULL;
--     END;
--     IF v_request_tenant_id IS NULL OR v_request_tenant_id IS DISTINCT FROM p_tenant_id THEN
--       RAISE EXCEPTION 'tenant_guard: request tenant scope is required and must match command tenant'
--         USING ERRCODE = '42501';
--     END IF;
--
--     IF p_token IS NULL OR (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--       RETURN pg_catalog.jsonb_build_object('status', 'refused');
--     END IF;
--     PERFORM tenant_guard.enter(p_tenant_id);
--
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtext('donor_party_writer'),
--       pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_user::TEXT)
--     );
--
--     PERFORM 1
--        FROM authz.memberships AS m
--       WHERE m.tenant_id = p_tenant_id
--         AND m.user_id = v_user
--       ORDER BY m.id
--         FOR UPDATE;
--
--     SELECT c.id, c.donor_id
--       INTO v_found
--       FROM public.account_claim_requests AS c
--      WHERE c.tenant_id = p_tenant_id
--        AND c.token_sha256 = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
--     v_known := FOUND;
--
--     IF v_known THEN
--       PERFORM 1
--          FROM public.parties AS p
--         WHERE p.tenant_id = p_tenant_id
--           AND p.id = (
--             SELECT d.party_id FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id) AS d
--           )
--           FOR UPDATE;
--       SELECT c.id, c.donor_id, c.requested_by, c.status, c.token_expires_at,
--              c.token_redeemed_at, c.donor_email_at_issue
--         INTO v_claim
--         FROM public.account_claim_requests AS c
--        WHERE c.tenant_id = p_tenant_id
--          AND c.id = v_found.id
--        FOR UPDATE;
--     END IF;
--
--     IF NOT v_known THEN
--       v_reason := 'unknown_token';
--     ELSIF v_claim.token_redeemed_at IS NOT NULL THEN
--       v_reason := 'already_redeemed';
--     ELSIF v_claim.token_expires_at <= pg_catalog.now() THEN
--       v_reason := 'expired';
--     ELSIF v_claim.requested_by IS DISTINCT FROM v_user THEN
--       v_reason := 'wrong_user';
--     ELSIF v_claim.status <> 'pending' THEN
--       v_reason := 'not_pending';
--     ELSIF private.is_platform_operator(v_user) THEN
--       v_reason := 'platform_operator';
--     ELSIF private.login_confirmed_email(v_user) IS NULL THEN
--       v_reason := 'login_not_confirmed';
--     ELSE
--       SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id);
--       IF NOT FOUND
--          OR v_claim.donor_email_at_issue IS NULL
--          OR v_donor.email_normalized IS DISTINCT FROM v_claim.donor_email_at_issue THEN
--         v_reason := 'contact_changed';
--       ELSIF v_donor.linked THEN
--         v_reason := 'donor_already_linked';
--       ELSE
--         v_other_party := private.login_party(p_tenant_id, v_user);
--         IF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
--           PERFORM private.record_claim_merge_candidate(p_tenant_id, v_donor.donor_id, v_other_party);
--         END IF;
--         IF EXISTS (
--           SELECT 1 FROM public.account_links AS al
--            WHERE al.tenant_id = p_tenant_id AND al.user_id = v_user
--         ) THEN
--           v_reason := 'caller_already_linked';
--         ELSIF v_other_party IS NOT NULL AND v_other_party IS DISTINCT FROM v_donor.party_id THEN
--           v_reason := 'caller_has_other_party';
--         END IF;
--       END IF;
--     END IF;
--
--     IF v_reason IS NULL THEN
--       INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
--       VALUES (p_tenant_id, v_user, v_donor.party_id, 'account_claim')
--       ON CONFLICT DO NOTHING
--       RETURNING id INTO v_link;
--       IF v_link IS NULL THEN
--         v_reason := 'caller_already_linked';
--       END IF;
--     END IF;
--
--     IF v_reason IS NOT NULL THEN
--       INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--       VALUES (
--         p_tenant_id, v_user, 'account_claim_refused', 'account_claim', v_found.id::TEXT,
--         pg_catalog.jsonb_build_object('reason', v_reason)
--       );
--       RETURN pg_catalog.jsonb_build_object('status', 'refused');
--     END IF;
--
--     UPDATE public.account_claim_requests AS c
--        SET status = 'verified',
--            token_redeemed_at = pg_catalog.now(),
--            resolved_at = pg_catalog.now(),
--            updated_at = pg_catalog.now()
--      WHERE c.tenant_id = p_tenant_id
--        AND c.id = v_claim.id;
--
--     UPDATE authz.memberships AS m
--        SET is_active = true,
--            granted_by = v_user,
--            updated_at = pg_catalog.now()
--      WHERE m.user_id = v_user
--        AND m.tenant_id = p_tenant_id
--        AND m.role = 'donor'
--        AND m.staff_role IS NULL;
--     IF NOT FOUND THEN
--       INSERT INTO authz.memberships (user_id, tenant_id, role, is_active, granted_by)
--       VALUES (v_user, p_tenant_id, 'donor', true, v_user);
--     END IF;
--
--     INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--     VALUES (
--       p_tenant_id, v_user, 'account_claim_redeemed', 'account_claim', v_claim.id::TEXT,
--       pg_catalog.jsonb_build_object('donor_id', v_claim.donor_id, 'party_id', v_donor.party_id)
--     );
--
--     RETURN pg_catalog.jsonb_build_object('status', 'linked');
--   END;
--   $$;
--   COMMENT ON FUNCTION tenant_guard.redeem_account_claim(UUID, TEXT) IS
--     'Pre-membership human command (AL-2678, W5-R5; WP5 rest 2 item zero (b); issue 2835, 28 November, items 1 and 4): redeems a claim token once, in the organization the request names, linking the caller to the donor''s Party with a donor membership. It runs only at READ COMMITTED (25001 otherwise, before any read). It share-locks the organization''s row first, then takes the donor writer''s lock (donor_party_writer, organization:caller) before any other row lock, and refuses a caller whose login already resolves to another Party there (link, sole worker row, own donor), offering that pair to staff only when that Party holds exactly one donor and no open candidate pairs the two in either direction. Answers {"status":"refused"} for every failure.';
--
--   -- 20261223060000, lines 823-1012 (CREATE OR REPLACE):
--   CREATE OR REPLACE FUNCTION tenant_guard.signed_in_gift(
--     p_tenant_id UUID,
--     p_anchor JSONB,
--     p_step TEXT,
--     p_request JSONB
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_uuid TEXT;
--     v_fund UUID;
--     v_worker UUID;
--     v_site UUID;
--     v_way TEXT;
--     v_user UUID;
--     v_confirmed BOOLEAN;
--     v_key TEXT;
--     v_live BOOLEAN;
--     v_first JSONB;
--     v_fee BIGINT;
--     v_anonymous BOOLEAN;
--     v_config RECORD;
--   BEGIN
--     PERFORM tenant_guard.enter(p_tenant_id);
--     v_uuid := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
--
--     IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--       RAISE EXCEPTION 'read_committed_required'
--         USING ERRCODE = '25001',
--               DETAIL = 'A signed-in gift runs only at READ COMMITTED.';
--     END IF;
--
--     IF (p_step IN ('guest_way', 'config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE THEN
--       RAISE EXCEPTION 'step_unknown'
--         USING ERRCODE = '22023',
--               DETAIL = 'The step is guest_way, config, limit, check, begin or checked_begin.';
--     END IF;
--
--     IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--       RAISE EXCEPTION 'organization_inactive'
--         USING ERRCODE = '55000',
--               DETAIL = 'The organization is not active.';
--     END IF;
--
--     v_user := CASE WHEN (p_request #>> '{actor,user_id}') ~* v_uuid THEN (p_request #>> '{actor,user_id}')::UUID END;
--     v_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_request #> '{actor,email_confirmed}') = 'boolean'
--                         THEN (p_request #>> '{actor,email_confirmed}')::BOOLEAN END;
--     v_key := CASE WHEN v_user IS NOT NULL
--                        AND pg_catalog.char_length(p_request ->> 'key') BETWEEN 1 AND 200
--                        AND (p_request ->> 'key') !~ '[[:cntrl:]]'
--                   THEN 'login:' || v_user::TEXT || ':'
--                        || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request ->> 'key', 'UTF8')), 'hex')
--              END;
--
--     v_fund := CASE WHEN (p_anchor ->> 'fund_id') ~* v_uuid THEN (p_anchor ->> 'fund_id')::UUID END;
--     v_worker := CASE WHEN (p_anchor ->> 'missionary_id') ~* v_uuid THEN (p_anchor ->> 'missionary_id')::UUID END;
--     v_live := NULL;
--     IF v_fund IS NOT NULL AND v_worker IS NULL THEN
--       SELECT (f.is_active IS TRUE AND f.public_visibility <> 'hidden')
--         INTO v_live
--         FROM public.funds AS f
--        WHERE f.tenant_id = p_tenant_id
--          AND f.id = v_fund
--          AND NOT f.is_reserved_fee_cover;
--     ELSIF v_worker IS NOT NULL AND v_fund IS NULL THEN
--       SELECT true
--         INTO v_live
--         FROM public.missionaries AS m
--        WHERE m.tenant_id = p_tenant_id
--          AND m.id = v_worker;
--     END IF;
--     IF v_live IS NOT TRUE
--        AND (v_live IS NULL
--             OR (p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE
--             OR v_key IS NULL
--             OR NOT EXISTS (
--                  SELECT 1
--                    FROM public.donation_intake_requests AS r
--                   WHERE r.tenant_id = p_tenant_id
--                     AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
--                     AND EXISTS (
--                           SELECT 1
--                             FROM public.donation_intake_lines AS l
--                            WHERE l.tenant_id = r.tenant_id
--                              AND l.donation_id = r.donation_id
--                              AND l.line_number = 1
--                              AND l.fund_id = v_fund
--                         )
--                )) THEN
--       RAISE EXCEPTION 'target_not_found'
--         USING ERRCODE = '22023',
--               DETAIL = 'The designation is not an active fund or worker of an organization.';
--     END IF;
--
--     v_site := CASE WHEN (p_request ->> 'source_site') ~* v_uuid THEN (p_request ->> 'source_site')::UUID END;
--
--     IF p_step = 'guest_way' THEN
--       SELECT s.primary_domain
--         INTO v_way
--         FROM public.sites AS s
--         JOIN public.site_domains AS d
--           ON d.tenant_id = s.tenant_id
--          AND d.site_id = s.id
--          AND d.host = s.primary_domain
--          AND d.state = 'active'
--          AND 'website' = ANY (d.surfaces)
--        WHERE s.tenant_id = p_tenant_id
--          AND s.status = 'active'
--        ORDER BY (s.id IS NOT DISTINCT FROM v_site) DESC, s.is_default DESC, s.id
--        LIMIT 1;
--       RETURN pg_catalog.jsonb_build_object('way_back_host', v_way);
--     END IF;
--
--     IF (v_user IS NOT NULL AND v_confirmed IS NOT NULL) IS NOT TRUE THEN
--       RAISE EXCEPTION 'actor_required'
--         USING ERRCODE = '22023',
--               DETAIL = 'A signed-in gift names the verified signed-in giver.';
--     END IF;
--
--     IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE
--        OR private.own_giving_record(p_tenant_id, v_user, p_request -> 'actor') IS NOT TRUE THEN
--       RAISE EXCEPTION 'donor_assignment_required'
--         USING ERRCODE = '42501',
--               DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
--     END IF;
--
--     IF p_step <> 'limit' THEN
--       v_first := CASE WHEN p_step = 'config' THEN p_request #> '{targets,0}' ELSE p_request #> '{lines,0}' END;
--       IF (pg_catalog.jsonb_typeof(v_first) = 'object'
--           AND pg_catalog.lower(v_first ->> 'fund_id') IS NOT DISTINCT FROM v_fund::TEXT
--           AND pg_catalog.lower(v_first ->> 'missionary_id') IS NOT DISTINCT FROM v_worker::TEXT) IS NOT TRUE THEN
--         RAISE EXCEPTION 'anchor_not_first_line'
--           USING ERRCODE = '22023',
--                 DETAIL = 'The designation that chose the organization is the gift''s first line.';
--       END IF;
--     END IF;
--
--     IF p_step = 'config' THEN
--       SELECT c.connected_account_id, c.way_back_host, c.recipient_name
--         INTO v_config
--         FROM private.giving_config_for(p_tenant_id, p_request -> 'targets', v_site) AS c;
--       IF NOT FOUND THEN
--         RETURN NULL;
--       END IF;
--       RETURN pg_catalog.jsonb_build_object(
--         'connected_account_id', v_config.connected_account_id,
--         'way_back_host', v_config.way_back_host,
--         'recipient_name', v_config.recipient_name
--       );
--     END IF;
--
--     IF p_step = 'limit' THEN
--       RETURN private.take_intake_attempt_for(
--         p_tenant_id, 'account:' || p_tenant_id::TEXT, p_request ->> 'address', v_key, v_user
--       );
--     END IF;
--
--     v_fee := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'fee_cover') = 'number'
--                        AND (p_request ->> 'fee_cover') ~ '^[0-9]{1,13}$'
--                   THEN (p_request ->> 'fee_cover')::BIGINT END;
--
--     IF p_step = 'check' THEN
--       RETURN tenant_guard.check_signed_in_repeat_gift(
--         p_tenant_id, 'donor_account', v_key, p_request -> 'lines', v_fee, v_user,
--         CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'provider') = 'object' THEN p_request -> 'provider' END
--       );
--     END IF;
--
--     v_anonymous := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'is_anonymous') = 'boolean'
--                         THEN (p_request ->> 'is_anonymous')::BOOLEAN END;
--
--     IF p_step = 'begin' THEN
--       RETURN tenant_guard.begin_line_gift(
--         p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
--         p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
--         p_request -> 'actor', v_site
--       );
--     END IF;
--
--     RETURN tenant_guard.begin_checked_line_gift(
--       p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
--       p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
--       p_request -> 'actor', v_site, p_request ->> 'repeat_check'
--     );
--   END;
--   $$;
--
--   -- 20261201000200, lines 595-899 (CREATE OR REPLACE), then 20261223060000, lines 781-821:
--   CREATE OR REPLACE FUNCTION tenant_guard.begin_checked_line_gift(
--     p_tenant_id UUID,
--     p_host TEXT,
--     p_entry_surface TEXT,
--     p_client_key TEXT,
--     p_lines JSONB,
--     p_fee_cover BIGINT,
--     p_payment_method TEXT,
--     p_is_anonymous BOOLEAN,
--     p_source_code TEXT,
--     p_contact JSONB,
--     p_actor JSONB,
--     p_site_id UUID,
--     p_repeat_check TEXT
--   )
--   RETURNS JSONB
--   LANGUAGE plpgsql
--   VOLATILE
--   SECURITY DEFINER
--   SET search_path = ''
--   AS $$
--   DECLARE
--     v_now TIMESTAMPTZ;
--     v_user UUID;
--     v_key_digest TEXT;
--     v_terms TEXT;
--     v_want JSONB;
--     v_check RECORD;
--     v_prior UUID;
--     v_result JSONB;
--     v_stale UUID;
--     v_party UUID;
--     v_donor UUID;
--     v_donors INTEGER;
--   BEGIN
--     PERFORM tenant_guard.enter(p_tenant_id);
--
--     IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
--       RAISE EXCEPTION 'read_committed_required'
--         USING ERRCODE = '25001',
--               DETAIL = 'The checked intake runs only at READ COMMITTED.';
--     END IF;
--
--     IF (p_repeat_check IN ('clear', 'confirmed_repeat', 'confirmed_unchecked')) IS NOT TRUE THEN
--       RAISE EXCEPTION 'repeat_check_invalid'
--         USING ERRCODE = '22023',
--               DETAIL = 'The decision is clear, confirmed_repeat or confirmed_unchecked.';
--     END IF;
--
--     v_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                    THEN (p_actor ->> 'user_id')::UUID END;
--     IF v_user IS NULL
--        OR (p_client_key IS NOT NULL
--            AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
--            AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
--       RAISE EXCEPTION 'actor_required'
--         USING ERRCODE = '22023',
--               DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
--     END IF;
--
--     v_now := pg_catalog.clock_timestamp();
--     v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
--     v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
--       pg_catalog.jsonb_build_object(
--         'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
--       )::TEXT, 'UTF8')), 'hex');
--
--     PERFORM pg_catalog.pg_advisory_xact_lock(
--       pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
--     );
--
--     IF EXISTS (
--          SELECT 1
--            FROM public.donation_intake_requests AS r
--           WHERE r.tenant_id = p_tenant_id
--             AND r.key_digest = v_key_digest
--        ) THEN
--       RETURN tenant_guard.begin_line_gift(
--         p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
--         p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
--       );
--     END IF;
--
--     IF p_repeat_check = 'clear' THEN
--       IF EXISTS (
--            SELECT 1
--              FROM public.signed_in_repeat_checks AS s
--             WHERE s.tenant_id = p_tenant_id
--               AND s.key_digest = v_key_digest
--          ) THEN
--         RAISE EXCEPTION 'repeat_check_stale'
--           USING ERRCODE = '22023',
--                 DETAIL = 'The last check of this key paused; check again.';
--       END IF;
--
--       PERFORM 1
--          FROM public.payment_account_bindings AS b
--         WHERE b.tenant_id = p_tenant_id
--           AND b.livemode = false
--           AND b.status IN ('pending', 'active', 'restricted')
--           AND b.legal_entity_id = (
--                 SELECT COALESCE(f.legal_entity_id, m.legal_entity_id)
--                   FROM (SELECT CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array'
--                                     THEN p_lines -> 0 END AS line) AS l
--                   LEFT JOIN public.funds AS f
--                     ON f.tenant_id = p_tenant_id
--                    AND f.id = CASE WHEN (l.line ->> 'fund_id')
--                                           ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                                    THEN (l.line ->> 'fund_id')::UUID END
--                   LEFT JOIN public.missionaries AS m
--                     ON m.tenant_id = p_tenant_id
--                    AND m.id = CASE WHEN (l.line ->> 'missionary_id')
--                                           ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
--                                    THEN (l.line ->> 'missionary_id')::UUID END
--               )
--         ORDER BY b.id
--           FOR SHARE OF b;
--
--       IF pg_catalog.jsonb_typeof(p_lines) = 'array' THEN
--         v_want := (
--           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
--                                       ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
--             FROM (
--               SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
--                      pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
--                      CASE WHEN (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
--                           THEN (l.value ->> 'amount')::BIGINT END AS amount
--                 FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
--             ) AS x
--         );
--       END IF;
--
--       SELECT k.party_id
--         INTO v_party
--         FROM public.account_links AS k
--        WHERE k.tenant_id = p_tenant_id
--          AND k.user_id = v_user;
--       IF v_party IS NOT NULL THEN
--         SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
--           INTO v_donors, v_donor
--           FROM (
--             SELECT o.id
--               FROM public.donors AS o
--              WHERE o.tenant_id = p_tenant_id
--                AND o.party_id = v_party
--              LIMIT 2
--           ) AS d;
--         IF v_donors > 1 THEN
--           RAISE EXCEPTION 'repeat_check_stale'
--             USING ERRCODE = '22023',
--                   DETAIL = 'The login''s Party holds more than one donor; check again.';
--         END IF;
--         IF v_donors <> 1 THEN
--           v_donor := NULL;
--         END IF;
--       END IF;
--
--       PERFORM 1
--          FROM public.donation_saga_outbox AS o
--          JOIN public.donations AS d
--            ON d.tenant_id = o.tenant_id
--           AND d.id = o.donation_id
--          JOIN public.donation_intake_contacts AS c
--            ON c.tenant_id = d.tenant_id
--           AND c.donation_id = d.id
--         WHERE o.tenant_id = p_tenant_id
--           AND o.request_kind = 'create_payment'
--           AND d.intake_format = 'line_based'
--           AND d.created_at >= v_now - INTERVAL '24 hours'
--           AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--         ORDER BY o.id
--           FOR SHARE OF o;
--
--       PERFORM 1
--          FROM public.donations AS d
--          JOIN public.donation_intake_contacts AS c
--            ON c.tenant_id = d.tenant_id
--           AND c.donation_id = d.id
--         WHERE d.tenant_id = p_tenant_id
--           AND d.intake_format = 'line_based'
--           AND d.created_at >= v_now - INTERVAL '24 hours'
--           AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--         ORDER BY d.id
--           FOR SHARE OF d;
--
--       SELECT d.id
--         INTO v_stale
--         FROM public.donations AS d
--         JOIN public.donation_intake_contacts AS c
--           ON c.tenant_id = d.tenant_id
--          AND c.donation_id = d.id
--        WHERE d.tenant_id = p_tenant_id
--          AND d.intake_format = 'line_based'
--          AND d.created_at >= v_now - INTERVAL '24 hours'
--          AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
--          AND (
--                SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
--                         pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
--                       ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
--                                pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
--                  FROM public.donation_intake_lines AS i
--                 WHERE i.tenant_id = d.tenant_id
--                   AND i.donation_id = d.id
--                   AND NOT i.is_fee_cover
--              ) = v_want
--          AND (
--                ((d.status = 'completed'
--                  OR EXISTS (
--                       SELECT 1 FROM public.payment_observations AS p
--                        WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded')
--                  OR EXISTS (
--                       SELECT 1 FROM public.payment_event_cases AS e
--                        WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
--                          AND e.kind IN ('paid_after_abandon', 'paid_while_parked')))
--                 AND COALESCE(
--                       LEAST(
--                         (SELECT pg_catalog.min(p.provider_created_at)
--                            FROM public.payment_observations AS p
--                           WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded'),
--                         (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
--                            FROM public.payment_event_cases AS e
--                            LEFT JOIN public.stripe_connect_events AS v
--                              ON v.tenant_id = e.tenant_id AND v.id = e.event_id
--                           WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
--                             AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))),
--                       d.created_at) >= v_now - INTERVAL '15 minutes')
--             OR (d.status = 'processing'
--                 AND COALESCE(
--                       (SELECT pg_catalog.max(p.provider_created_at)
--                          FROM public.payment_observations AS p
--                         WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'processing'),
--                       d.created_at) >= v_now - INTERVAL '15 minutes')
--             OR (d.stripe_payment_intent_id IS NULL
--                 AND d.created_at >= v_now - INTERVAL '15 minutes'
--                 AND EXISTS (
--                       SELECT 1 FROM public.donation_saga_outbox AS o
--                        WHERE o.tenant_id = p_tenant_id AND o.donation_id = d.id
--                          AND o.request_kind = 'create_payment'
--                          AND o.status IN ('sending', 'retry_wait', 'parked', 'dead_letter')))
--              )
--        ORDER BY d.id
--        LIMIT 1;
--
--       IF FOUND THEN
--         RAISE EXCEPTION 'repeat_check_stale'
--           USING ERRCODE = '22023',
--                 DETAIL = 'A gift these terms repeat was recorded, or its send became unknown, after the check; check again.';
--       END IF;
--     ELSE
--       SELECT s.actor_user_id, s.terms_digest, s.outcome, s.prior_donation_id, s.expires_at
--         INTO v_check
--         FROM public.signed_in_repeat_checks AS s
--        WHERE s.tenant_id = p_tenant_id
--          AND s.key_digest = v_key_digest
--          FOR UPDATE;
--
--       IF NOT FOUND THEN
--         RAISE EXCEPTION 'repeat_check_missing'
--           USING ERRCODE = '22023',
--                 DETAIL = 'No check of this key is waiting for a decision; check again.';
--       END IF;
--       IF (pg_catalog.clock_timestamp() < v_check.expires_at) IS NOT TRUE THEN
--         RAISE EXCEPTION 'repeat_check_expired'
--           USING ERRCODE = '22023',
--                 DETAIL = 'The check of this key has expired; check again.';
--       END IF;
--       IF v_check.actor_user_id <> v_user
--          OR v_check.terms_digest <> v_terms
--          OR (p_repeat_check = 'confirmed_repeat') <> (v_check.outcome = 'match_found') THEN
--         RAISE EXCEPTION 'repeat_check_mismatch'
--           USING ERRCODE = '22023',
--                 DETAIL = 'The decision does not answer this key''s check; check again.';
--       END IF;
--       IF p_repeat_check = 'confirmed_repeat' THEN
--         v_prior := v_check.prior_donation_id;
--       END IF;
--     END IF;
--
--     v_result := tenant_guard.begin_line_gift(
--       p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
--       p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
--     );
--
--     IF (v_result ->> 'outcome') = 'created' THEN
--       INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
--       VALUES (
--         p_tenant_id,
--         v_user,
--         'gift_repeat_checked',
--         'donation',
--         v_result ->> 'donation_id',
--         pg_catalog.jsonb_build_object(
--           'repeat_check', p_repeat_check,
--           'prior_donation_id', v_prior
--         )
--       );
--
--       DELETE FROM public.signed_in_repeat_checks AS s
--        WHERE s.tenant_id = p_tenant_id
--          AND s.key_digest = v_key_digest;
--     END IF;
--
--     RETURN v_result;
--   END;
--   $$;
--
--   DO $replace$
--   DECLARE
--     v_signature CONSTANT regprocedure := 'tenant_guard.begin_checked_line_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)';
--     v_old CONSTANT text := $old$            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
--     END IF;
--   $old$;
--     v_new CONSTANT text := $new$            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
--     END IF;
--
--     IF p_entry_surface IS DISTINCT FROM 'donor_account' THEN
--       RAISE EXCEPTION 'actor_not_admitted'
--         USING ERRCODE = '22023',
--               DETAIL = 'A checked gift is a signed-in gift on Core.';
--     END IF;
--
--     IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
--       RAISE EXCEPTION 'organization_inactive'
--         USING ERRCODE = '55000',
--               DETAIL = 'The organization is not active.';
--     END IF;
--
--     IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
--       RAISE EXCEPTION 'donor_assignment_required'
--         USING ERRCODE = '42501',
--               DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
--     END IF;
--   $new$;
--     v_definition text;
--   BEGIN
--     SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
--       FROM pg_catalog.pg_proc AS p
--      WHERE p.oid = v_signature
--        AND p.prosecdef
--        AND p.proowner = 'tenant_guard'::regrole;
--     IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
--        / pg_catalog.length(v_old) <> 1 THEN
--       RAISE EXCEPTION 'n5_2_pr2: % does not hold the replaced text exactly once', v_signature;
--     END IF;
--     EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
--   END
--   $replace$;
--
--   RESET ROLE;
--   REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--
--   DROP TABLE private.donor_email_provenance;
--   REVOKE UPDATE (donor_email_revision_at_issue) ON TABLE public.account_claim_requests FROM tenant_guard;
--   ALTER TABLE public.account_claim_requests DROP COLUMN donor_email_revision_at_issue;
--   COMMIT;
--
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 1. Where a donor's address came from, and its revision, kept private.
CREATE TABLE private.donor_email_provenance (
  tenant_id UUID NOT NULL,
  donor_id UUID NOT NULL,
  email_source TEXT NOT NULL DEFAULT 'unproven',
  email_revision BIGINT NOT NULL DEFAULT 1,
  CONSTRAINT donor_email_provenance_pkey PRIMARY KEY (tenant_id, donor_id),
  CONSTRAINT donor_email_provenance_source_check
    CHECK (email_source IN ('unproven', 'giver', 'staff')),
  CONSTRAINT donor_email_provenance_revision_check CHECK (email_revision >= 1),
  CONSTRAINT donor_email_provenance_donor_fk FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT donor_email_provenance_tenant_fk FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id) ON DELETE RESTRICT
);

ALTER TABLE private.donor_email_provenance OWNER TO postgres;
ALTER TABLE private.donor_email_provenance ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.donor_email_provenance
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON TABLE private.donor_email_provenance IS
  'Where a donor''s address came from (AL-2678): unproven, giver (a new gift''s donor, private.insert_giver_donor) or staff (a staff confirmation), and a revision that moves by one whenever the organization or normalized address changes. Written only by trigger zy_donor_email_provenance and postgres-owned functions; no API role reads or writes it. Only a proven address opens a claim, and a claim binds the revision at its token step.';

-- 2. The claim keeps the donor's revision at its token step.
ALTER TABLE public.account_claim_requests
  ADD COLUMN donor_email_revision_at_issue BIGINT;
GRANT UPDATE (donor_email_revision_at_issue) ON TABLE public.account_claim_requests TO tenant_guard;

-- 3. The trigger every writer of public.donors passes through.
CREATE FUNCTION private.track_donor_email_provenance()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    INSERT INTO private.donor_email_provenance AS p (tenant_id, donor_id, email_source, email_revision)
    VALUES (NEW.tenant_id, NEW.id, 'unproven', 1)
    ON CONFLICT (tenant_id, donor_id) DO UPDATE
      SET email_source = 'unproven',
          email_revision = 1;
  ELSIF OLD.tenant_id IS DISTINCT FROM NEW.tenant_id
     OR OLD.email_normalized IS DISTINCT FROM NEW.email_normalized THEN
    UPDATE private.donor_email_provenance AS p
       SET email_source = 'unproven',
           email_revision = p.email_revision + 1
     WHERE p.tenant_id = NEW.tenant_id
       AND p.donor_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$;

ALTER FUNCTION private.track_donor_email_provenance() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.track_donor_email_provenance()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.track_donor_email_provenance() IS
  'Trigger of public.donors (AL-2678): an insert writes (unproven, 1) to private.donor_email_provenance; an update that changes tenant_id or email_normalized sets unproven and moves the revision by one; any other update keeps both.';

CREATE TRIGGER zy_donor_email_provenance
  AFTER INSERT OR UPDATE OF email, tenant_id ON public.donors
  FOR EACH ROW EXECUTE FUNCTION private.track_donor_email_provenance();

INSERT INTO private.donor_email_provenance (tenant_id, donor_id, email_source, email_revision)
SELECT d.tenant_id, d.id, 'unproven', 1
  FROM public.donors AS d
 WHERE d.tenant_id IS NOT NULL;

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
  v_id UUID;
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

  INSERT INTO public.donors (tenant_id, party_id, name, email, address, giving_preferences, total_given)
  VALUES (
    p_tenant_id,
    p_party_id,
    p_name,
    p_email,
    CASE WHEN pg_catalog.jsonb_typeof(p_address) = 'object' THEN p_address END,
    '{}'::JSONB,
    0
  )
  RETURNING id INTO v_id;

  IF NULLIF(public.normalize_email(p_email), '') IS NOT NULL THEN
    UPDATE private.donor_email_provenance AS p
       SET email_source = 'giver'
     WHERE p.tenant_id = p_tenant_id
       AND p.donor_id = v_id;
  END IF;

  RETURN v_id;
END;
$$;

-- 5. The claim's matchers: the address's source and revision, and a worker
-- row another login holds counts as linked.
DROP FUNCTION private.account_claim_donor(UUID, TEXT);
DROP FUNCTION private.account_claim_donor_by_id(UUID, UUID);

CREATE FUNCTION private.account_claim_donor(p_tenant_id UUID, p_email_normalized TEXT, p_user_id UUID)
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
  SELECT d.id, d.party_id, d.email, d.email_normalized,
         COALESCE(p.email_source, 'unproven'), p.email_revision,
         d.profile_id IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
         OR EXISTS (
           SELECT 1 FROM public.missionaries AS m
            WHERE m.tenant_id = d.tenant_id AND m.party_id = d.party_id
              AND m.profile_id IS NOT NULL AND m.profile_id IS DISTINCT FROM p_user_id
         )
    FROM public.donors AS d
    LEFT JOIN private.donor_email_provenance AS p
      ON p.tenant_id = d.tenant_id AND p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.party_id IS NOT NULL
     AND d.email_normalized = p_email_normalized;
$$;

CREATE FUNCTION private.account_claim_donor_by_id(p_tenant_id UUID, p_donor_id UUID, p_user_id UUID)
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
  SELECT d.id, d.party_id, d.email, d.email_normalized,
         COALESCE(p.email_source, 'unproven'), p.email_revision,
         d.profile_id IS NOT NULL
         OR EXISTS (
           SELECT 1 FROM public.account_links AS al
            WHERE al.tenant_id = d.tenant_id AND al.party_id = d.party_id
         )
         OR EXISTS (
           SELECT 1 FROM public.missionaries AS m
            WHERE m.tenant_id = d.tenant_id AND m.party_id = d.party_id
              AND m.profile_id IS NOT NULL AND m.profile_id IS DISTINCT FROM p_user_id
         )
    FROM public.donors AS d
    LEFT JOIN private.donor_email_provenance AS p
      ON p.tenant_id = d.tenant_id AND p.donor_id = d.id
   WHERE d.tenant_id = p_tenant_id
     AND d.id = p_donor_id
     AND d.party_id IS NOT NULL;
$$;

ALTER FUNCTION private.account_claim_donor(UUID, TEXT, UUID) OWNER TO postgres;
ALTER FUNCTION private.account_claim_donor_by_id(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.account_claim_donor(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.account_claim_donor_by_id(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.account_claim_donor(UUID, TEXT, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.account_claim_donor_by_id(UUID, UUID, UUID) TO tenant_guard;

-- 6. Another login's gift on the record, or open under its address.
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

-- 7. Settlement does not attach a signed-in gift to another login's record
-- (as postgres, its owner).
CREATE OR REPLACE FUNCTION tenant_guard.money_apply_payment_event(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_payload JSONB;
  v_object JSONB;
  v_effect TEXT;
  v_pi TEXT;
  v_amount BIGINT;
  v_received BIGINT;
  v_currency TEXT;
  v_operation TEXT;
  v_link RECORD;
  v_intake RECORD;
  v_request RECORD;
  v_candidate UUID;
  v_create RECORD;
  v_cancel_id UUID;
  v_case_id UUID;
  v_reason TEXT;
  v_operation_id UUID;
  v_earlier TEXT;
  v_newer BOOLEAN;
  v_status_after TEXT;
  v_gift_id UUID;
  v_line_count BIGINT;
  v_observed UUID;
  v_task_id UUID;
  v_outcome TEXT;
  v_contact RECORD;
  v_party UUID;
  v_via TEXT;
  v_donor_count BIGINT;
  v_donor_id UUID;
  v_donor_name TEXT;
  v_membership BOOLEAN;
  v_match_email TEXT;
  v_norm_email TEXT;
  v_given_name TEXT;
  v_candidates UUID[];
  v_holds JSONB;
  v_restricted UUID[];
  v_threshold BIGINT;
  v_large TEXT;
  v_attribution_held BOOLEAN;
  v_cancels UUID[];
  v_declines BIGINT;
  v_abandoned UUID[];
  v_moved BIGINT;
  v_cancel_params JSONB;
  v_cancel_op UUID;
  v_parked_op UUID;
  v_binding_id UUID;
  v_binding_status TEXT;
  v_disconnect_task UUID;
  v_abandon_at TIMESTAMPTZ;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The money core runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode,
         e.provider_account_id, e.event_created_at, e.raw_payload
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  v_payload := v_event.raw_payload;

  IF (pg_catalog.jsonb_typeof(v_payload) = 'object'
      AND pg_catalog.jsonb_typeof(v_payload -> 'object') = 'string'
      AND (v_payload ->> 'object') = 'event'
      AND pg_catalog.jsonb_typeof(v_payload -> 'id') = 'string'
      AND (v_payload ->> 'id') = v_event.stripe_event_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'type') = 'string'
      AND (v_payload ->> 'type') = v_event.event_type
      AND pg_catalog.jsonb_typeof(v_payload -> 'account') = 'string'
      AND (v_payload ->> 'account') = v_event.provider_account_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'livemode') = 'boolean'
      AND (v_payload -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_payload -> 'created') = 'number'
      AND CASE
            WHEN (v_payload ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$' THEN
              pg_catalog.to_timestamp((v_payload ->> 'created')::DOUBLE PRECISION) = v_event.event_created_at
            ELSE false
          END) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s object, id, type, account, mode or creation time disagrees with its row.';
  END IF;

  v_effect := CASE v_event.event_type
    WHEN 'payment_intent.succeeded' THEN 'succeeded'
    WHEN 'payment_intent.canceled' THEN 'canceled'
    WHEN 'payment_intent.processing' THEN 'processing'
    WHEN 'payment_intent.payment_failed' THEN 'payment_failed'
  END;

  IF v_effect IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ignored_type');
  END IF;

  v_object := v_payload -> 'data' -> 'object';

  IF (pg_catalog.jsonb_typeof(v_payload -> 'data') = 'object'
      AND pg_catalog.jsonb_typeof(v_object) = 'object'
      AND pg_catalog.jsonb_typeof(v_object -> 'object') = 'string'
      AND (v_object ->> 'object') = 'payment_intent'
      AND pg_catalog.jsonb_typeof(v_object -> 'id') = 'string'
      AND (v_object ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_object -> 'amount') = 'number'
      AND (v_object ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_effect <> 'succeeded'
           OR (pg_catalog.jsonb_typeof(v_object -> 'amount_received') = 'number'
               AND (v_object ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'))
      AND pg_catalog.jsonb_typeof(v_object -> 'currency') = 'string'
      AND (v_object ->> 'currency') ~ '^[a-z]{3}$'
      AND pg_catalog.jsonb_typeof(v_object -> 'livemode') = 'boolean'
      AND (v_object -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_object -> 'metadata') = 'object') IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s PaymentIntent is not a PaymentIntent of this mode with integer amounts, a currency and metadata.';
  END IF;

  v_pi := v_object ->> 'id';
  v_amount := (v_object ->> 'amount')::BIGINT;
  v_received := CASE WHEN v_effect = 'succeeded' THEN (v_object ->> 'amount_received')::BIGINT END;
  v_currency := v_object ->> 'currency';

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  <<decide>>
  BEGIN
    SELECT d.id
      INTO v_candidate
      FROM public.donations AS d
     WHERE d.tenant_id = v_event.tenant_id
       AND d.provider_account_ref = v_event.provider_account_id
       AND d.livemode = v_event.livemode
       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_candidate
         AND d.stripe_payment_intent_id = v_pi
         FOR NO KEY UPDATE;
      v_found := FOUND;
    END IF;

    IF v_found THEN
      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;
    END IF;

    IF NOT v_found THEN
      IF (pg_catalog.jsonb_typeof(v_object -> 'metadata' -> 'asym_operation') = 'string'
          AND (v_object -> 'metadata' ->> 'asym_operation')
                ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'no_operation'
        );
      END IF;
      v_operation := v_object -> 'metadata' ->> 'asym_operation';

      SELECT o.donation_id
        INTO v_candidate
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID
         AND o.kind = 'provider_request'
         AND o.tenant_id = v_event.tenant_id
         AND o.provider_account_ref = v_event.provider_account_id
         AND o.livemode = v_event.livemode;
      v_found := FOUND;

      IF NOT v_found THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'unknown_operation'
        );
      END IF;
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT o.id, o.donation_id, o.status, o.first_sent_at, o.amount, o.currency
        INTO v_request
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID;
      v_operation_id := v_request.id;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_request.donation_id
         FOR NO KEY UPDATE;

      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;

      IF (v_intake.stripe_payment_intent_id = v_pi) IS TRUE THEN
        NULL;
      ELSIF ((v_object -> 'metadata' -> 'asym_intake') = pg_catalog.to_jsonb(v_request.donation_id::TEXT)) IS NOT TRUE THEN
        v_reason := 'operation_mismatch';
        EXIT decide;
      ELSIF v_intake.stripe_payment_intent_id IS NOT NULL THEN
        v_reason := 'intake_names_another_object';
        EXIT decide;
      ELSIF v_request.status = 'parked' THEN
        NULL;
      ELSIF v_request.status IN ('sending', 'retry_wait') AND v_request.first_sent_at IS NOT NULL THEN
        IF (v_amount = v_request.amount
            AND v_currency = v_request.currency
            AND (v_effect <> 'succeeded' OR v_received = v_request.amount)) IS NOT TRUE THEN
          v_reason := 'amount_mismatch';
          EXIT decide;
        END IF;
        UPDATE public.donations
           SET stripe_payment_intent_id = v_pi,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;
        v_intake.stripe_payment_intent_id := v_pi;
      ELSE
        v_reason := 'request_' || v_request.status;
        EXIT decide;
      END IF;
    END IF;

    IF (v_amount = v_intake.amount
        AND v_currency = v_intake.currency
        AND (v_effect <> 'succeeded' OR v_received = v_intake.amount)) IS NOT TRUE THEN
      v_reason := 'amount_mismatch';
      EXIT decide;
    END IF;

    IF v_intake.status = 'abandoned' AND v_effect = 'succeeded' AND v_intake.abandoned_by = 'staff' THEN
      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_after_abandon';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_after_abandon',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received for an abandoned gift',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, which staff abandoned. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_after_abandon',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_after_abandon',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_after_abandon',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    IF v_intake.status = 'abandoned' AND v_intake.abandoned_by = 'staff' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', CASE WHEN v_effect = 'canceled' THEN 'applied' ELSE 'stale' END,
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT o.id, o.status, o.amount, o.currency
      INTO v_create
      FROM public.donation_saga_outbox AS o
     WHERE o.tenant_id = v_intake.tenant_id
       AND o.donation_id = v_intake.id
       AND o.kind = 'provider_request'
       AND o.request_kind = 'create_payment';
    IF FOUND AND v_create.status = 'parked' THEN
      IF (v_amount = v_create.amount
          AND v_currency = v_create.currency
          AND (v_effect <> 'succeeded' OR v_received = v_create.amount)
          AND v_amount = v_intake.amount
          AND v_currency = v_intake.currency) IS NOT TRUE THEN
        v_reason := 'amount_mismatch';
        EXIT decide;
      END IF;
      SELECT c.id
        INTO v_case_id
        FROM public.payment_repair_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.operation_id = v_create.id
         AND c.resolved_at IS NULL;
      IF v_case_id IS NOT NULL OR v_effect <> 'succeeded' THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'case_evidence',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'case_id', v_case_id
        );
      END IF;

      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_while_parked';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_while_parked',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received while its request was parked',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, whose payment request %s is parked with no open repair case. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_create.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_while_parked',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_while_parked',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi,
            'operation_id', v_create.id
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_while_parked',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.event_id = p_event_id;
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_earlier,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.provider_account_ref = v_event.provider_account_id
       AND p.livemode = v_event.livemode
       AND p.payment_object_id = v_pi
       AND p.effect_kind IN ('succeeded', 'canceled');
    IF NOT FOUND THEN
      v_earlier := NULL;
    END IF;

    IF v_earlier IS NOT NULL AND v_effect = v_earlier THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_earlier = 'succeeded' AND v_effect = 'canceled' THEN
      v_reason := 'cancel_after_success';
      EXIT decide;
    END IF;

    IF v_earlier = 'canceled' AND v_effect = 'succeeded' THEN
      v_reason := 'success_after_cancel';
      EXIT decide;
    END IF;

    IF v_effect IN ('processing', 'payment_failed') THEN
      SELECT NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS p
                WHERE p.tenant_id = v_intake.tenant_id
                  AND p.donation_id = v_intake.id
                  AND p.payment_object_id = v_pi
                  AND p.effect_kind IN ('processing', 'payment_failed')
                  AND p.provider_created_at >= v_event.event_created_at
             )
        INTO v_newer;
      IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN
        v_outcome := 'stale';
        v_status_after := v_intake.status;
      ELSE
        v_outcome := 'applied';
        v_status_after := CASE v_effect WHEN 'processing' THEN 'processing' ELSE 'failed' END;
      END IF;
    ELSE
      v_outcome := 'applied';
      v_status_after := CASE
        WHEN v_effect = 'succeeded' THEN 'completed'
        WHEN v_intake.status = 'abandoned' THEN 'abandoned'
        ELSE 'failed'
      END;
    END IF;

    INSERT INTO public.payment_observations (
      tenant_id,
      donation_id,
      event_id,
      provider_account_ref,
      livemode,
      payment_object_id,
      effect_kind,
      provider_created_at,
      amount,
      currency
    )
    VALUES (
      v_intake.tenant_id,
      v_intake.id,
      p_event_id,
      v_event.provider_account_id,
      v_event.livemode,
      v_pi,
      v_effect,
      v_event.event_created_at,
      v_amount,
      v_currency
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_observed;

    IF v_observed IS NULL THEN
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.event_id = p_event_id;
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_earlier,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind IN ('succeeded', 'canceled');
      IF v_earlier = v_effect THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      v_reason := CASE v_effect WHEN 'canceled' THEN 'cancel_after_success' ELSE 'success_after_cancel' END;
      EXIT decide;
    END IF;

    IF v_effect = 'payment_failed' AND v_intake.status IN ('pending', 'processing', 'failed') THEN
      SELECT pg_catalog.count(DISTINCT p.event_id)
        INTO v_declines
        FROM public.payment_observations AS p
       WHERE p.tenant_id = v_intake.tenant_id
         AND p.donation_id = v_intake.id
         AND p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind = 'payment_failed';

      IF v_declines >= 4 AND NOT EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.provider_account_ref = v_event.provider_account_id
              AND p.livemode = v_event.livemode
              AND p.payment_object_id = v_pi
              AND p.effect_kind IN ('succeeded', 'canceled')
         ) THEN
        v_abandon_at := pg_catalog.clock_timestamp();

        IF v_intake.status = 'processing' THEN
          UPDATE public.donations
             SET status = 'failed',
                 updated_at = v_abandon_at
           WHERE id = v_intake.id;
        END IF;

        UPDATE public.donations
           SET status = 'abandoned',
               abandoned_by = 'sweep',
               updated_at = v_abandon_at
         WHERE id = v_intake.id;

        v_abandoned := ARRAY(
          SELECT o.id
            FROM public.donation_saga_outbox AS o
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.donation_id = v_intake.id
             AND o.kind = 'provider_request'
             AND o.request_kind = 'create_payment'
             AND o.status = 'queued'
           ORDER BY o.id
        );

        UPDATE public.donation_saga_outbox AS o
           SET status = 'abandoned',
               updated_at = v_abandon_at
         WHERE o.tenant_id = v_intake.tenant_id
           AND o.id = ANY (v_abandoned)
           AND o.status = 'queued';
        GET DIAGNOSTICS v_moved = ROW_COUNT;
        IF v_moved <> COALESCE(pg_catalog.cardinality(v_abandoned), 0) THEN
          RAISE EXCEPTION 'provider_request_abandon_lost'
            USING ERRCODE = '40001',
                  DETAIL = 'A request locked for abandoning was not abandoned.';
        END IF;

        v_cancel_params := pg_catalog.jsonb_build_object(
          'payment_intent', v_pi,
          'cancellation_reason', 'abandoned'
        );
        INSERT INTO public.donation_saga_outbox (
          id,
          tenant_id,
          donation_id,
          amount,
          currency,
          idempotency_key,
          status,
          next_attempt_at,
          request_kind,
          provider_account_ref,
          livemode,
          request_params,
          request_digest
        )
        VALUES (
          pg_catalog.gen_random_uuid(),
          v_intake.tenant_id,
          v_intake.id,
          v_intake.amount,
          v_intake.currency,
          'gift:' || v_intake.id::TEXT || ':cancel_payment',
          'queued',
          v_abandon_at,
          'cancel_payment',
          v_event.provider_account_id,
          v_event.livemode,
          v_cancel_params,
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_cancel_params::TEXT, 'UTF8')), 'hex')
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_cancel_op;

        SELECT b.id, b.status
          INTO v_binding_id, v_binding_status
          FROM public.donations AS d
          JOIN public.payment_account_bindings AS b
            ON b.tenant_id = d.tenant_id
           AND b.id = d.payment_account_binding_id
         WHERE d.id = v_intake.id;

        IF v_cancel_op IS NOT NULL AND v_binding_status = 'disconnected' THEN
          UPDATE public.donation_saga_outbox AS o
             SET status = 'parked',
                 last_error_code = 'binding_disconnected',
                 updated_at = v_abandon_at
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.id = v_cancel_op
             AND o.status = 'queued';

          SELECT l.task_id
            INTO v_disconnect_task
            FROM public.mission_control_task_links AS l
           WHERE l.tenant_id = v_intake.tenant_id
             AND l.record_type = 'payment_account_binding'
             AND l.record_id = v_binding_id::TEXT
             AND l.relationship = 'disconnected_binding'
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT 1;

          IF v_disconnect_task IS NOT NULL THEN
            INSERT INTO public.mission_control_task_links (
              tenant_id,
              task_id,
              record_type,
              record_id,
              relationship,
              metadata
            )
            VALUES (
              v_intake.tenant_id,
              v_disconnect_task,
              'donation_saga_outbox',
              v_cancel_op::TEXT,
              'provider_request_parked_disconnected',
              pg_catalog.jsonb_build_object('binding_id', v_binding_id, 'event_id', p_event_id)
            );
          END IF;

          v_parked_op := v_cancel_op;
          v_cancel_op := NULL;
        END IF;

        INSERT INTO public.audit_logs (
          tenant_id,
          user_id,
          action,
          resource_type,
          resource_id,
          details
        )
        VALUES (
          v_intake.tenant_id,
          NULL,
          'donation_abandoned',
          'donation',
          v_intake.id::TEXT,
          pg_catalog.jsonb_build_object(
            'abandoned_by', 'sweep',
            'reason', 'fourth_decline',
            'declines', v_declines,
            'event_id', p_event_id,
            'status_before', v_intake.status,
            'abandoned_requests', pg_catalog.to_jsonb(v_abandoned),
            'cancel_operation_id', COALESCE(v_cancel_op, v_parked_op),
            'cancel_parked', v_parked_op IS NOT NULL
          )
        );

        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'abandoned',
          'reason', 'fourth_decline',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'declines', v_declines,
          'cancel_operation_id', v_cancel_op,
          'cancel_parked_operation_id', v_parked_op
        );
      END IF;
    END IF;

    IF v_outcome = 'stale' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'stale',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_status_after IS DISTINCT FROM v_intake.status THEN
      UPDATE public.donations
         SET status = v_status_after,
             updated_at = pg_catalog.clock_timestamp()
       WHERE id = v_intake.id;
    END IF;

    v_holds := '[]'::JSONB;
    v_cancels := ARRAY[]::UUID[];

    IF v_effect = 'succeeded' THEN
      SELECT g.id
        INTO v_gift_id
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = v_intake.tenant_id
         AND g.donation_id = v_intake.id;
      IF FOUND THEN
        v_gift_id := NULL;
      ELSE
        SELECT c.email, c.first_name, c.last_name, c.address,
               c.actor_user_id, c.actor_email, c.actor_email_confirmed
          INTO v_contact
          FROM public.donation_intake_contacts AS c
         WHERE c.tenant_id = v_intake.tenant_id
           AND c.donation_id = v_intake.id;

        v_given_name := NULLIF(pg_catalog.btrim(
          pg_catalog.btrim(COALESCE(v_contact.first_name, ''),
            E' \t\n\r\u000B\f                 　﻿')
          || ' ' ||
          pg_catalog.btrim(COALESCE(v_contact.last_name, ''),
            E' \t\n\r\u000B\f                 　﻿'),
          ' '), '');

        v_party := NULL;
        v_via := NULL;
        v_membership := false;

        IF v_contact.actor_user_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_party_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_contact.actor_user_id::TEXT)
          );

          SELECT al.party_id
            INTO v_party
            FROM public.account_links AS al
           WHERE al.tenant_id = v_intake.tenant_id
             AND al.user_id = v_contact.actor_user_id;
          IF v_party IS NOT NULL THEN
            v_via := 'account_link';
          ELSE
            SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(m.party_id))[1] END
              INTO v_party
              FROM public.missionaries AS m
             WHERE m.tenant_id = v_intake.tenant_id
               AND m.profile_id = v_contact.actor_user_id;
            IF v_party IS NOT NULL THEN
              v_via := 'worker_row';
            ELSE
              SELECT d.party_id
                INTO v_party
                FROM public.donors AS d
               WHERE d.tenant_id = v_intake.tenant_id
                 AND d.profile_id = v_contact.actor_user_id
                 AND d.party_id IS NOT NULL;
              IF v_party IS NOT NULL THEN
                v_via := 'login_donor';
              END IF;
            END IF;
          END IF;

          IF v_party IS NOT NULL THEN
            SELECT p.display_name
              INTO v_donor_name
              FROM public.parties AS p
             WHERE p.tenant_id = v_intake.tenant_id
               AND p.id = v_party
               FOR UPDATE;

            SELECT pg_catalog.count(*), (pg_catalog.array_agg(d.id ORDER BY d.id))[1]
              INTO v_donor_count, v_donor_id
              FROM public.donors AS d
             WHERE d.tenant_id = v_intake.tenant_id
               AND d.party_id = v_party;

            IF v_donor_count > 1 THEN
              RAISE EXCEPTION 'more_than_one_donor'
                USING ERRCODE = '21000',
                      DETAIL = 'The giver''s Party has more than one donor in this organization.';
            END IF;

            IF v_donor_count = 0 THEN
              IF public.donor_party_for_insert(v_intake.tenant_id, v_contact.actor_user_id, NULL, NULL)
                   IS DISTINCT FROM v_party THEN
                RAISE EXCEPTION 'giver_party_moved'
                  USING ERRCODE = '40001',
                        DETAIL = 'The Party writer named another Party under the same lock.';
              END IF;
              INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences, total_given)
              VALUES (v_intake.tenant_id, v_party, v_donor_name, '{}'::JSONB, 0)
              RETURNING id INTO v_donor_id;
              IF v_via = 'account_link' THEN
                v_membership := private.grant_linked_donor_membership(
                  v_intake.tenant_id, v_contact.actor_user_id, v_party);
              END IF;
              v_via := v_via || ':new_donor';
            END IF;
          END IF;
        END IF;

        IF v_party IS NULL THEN
          v_match_email := CASE
            WHEN v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN v_contact.actor_email
            ELSE v_contact.email
          END;
          v_norm_email := NULLIF(public.normalize_email(v_match_email), '');

          IF v_norm_email IS NULL THEN
            RAISE EXCEPTION 'giver_email_missing'
              USING ERRCODE = '22023',
                    DETAIL = 'A paid intake with no account to resolve needs the giver''s email.';
          END IF;

          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_email_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_norm_email)
          );

          SELECT d.id, d.name
            INTO v_donor_id, v_donor_name
            FROM public.donors AS d
           WHERE d.tenant_id = v_intake.tenant_id
             AND d.email_normalized = v_norm_email;

          IF v_donor_id IS NOT NULL
             AND v_contact.actor_user_id IS NOT NULL
             AND EXISTS (
               SELECT 1
                 FROM public.donors AS d
                WHERE d.tenant_id = v_intake.tenant_id
                  AND d.id = v_donor_id
                  AND ((d.profile_id IS NOT NULL AND d.profile_id <> v_contact.actor_user_id)
                       OR EXISTS (
                            SELECT 1
                              FROM public.account_links AS al
                             WHERE al.tenant_id = v_intake.tenant_id
                               AND al.party_id = d.party_id
                               AND al.user_id <> v_contact.actor_user_id
                          )
                       OR EXISTS (
                            SELECT 1
                              FROM public.missionaries AS m
                             WHERE m.tenant_id = v_intake.tenant_id
                               AND m.party_id = d.party_id
                               AND m.profile_id IS NOT NULL
                               AND m.profile_id <> v_contact.actor_user_id
                          ))
             ) THEN
            RAISE EXCEPTION 'giver_record_taken'
              USING ERRCODE = '21000',
                    DETAIL = 'A signed-in gift''s address names a giving record another login holds.';
          END IF;

          IF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';
            IF private.money_entered_name(v_contact.first_name, v_contact.last_name)
                 IS DISTINCT FROM private.money_norm(v_donor_name) THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'name_mismatch',
                'details', pg_catalog.jsonb_build_object('donor_id', v_donor_id)));
            END IF;
          ELSE
            v_candidates := private.money_duplicate_donors(
              v_intake.tenant_id, v_contact.first_name, v_contact.last_name, v_contact.address, NULL);

            v_party := public.donor_party_for_insert(v_intake.tenant_id, NULL, v_given_name, v_match_email);
            v_donor_id := private.insert_giver_donor(
              v_intake.tenant_id, v_party, v_given_name, v_match_email, v_contact.address);
            v_via := 'new_party';

            IF pg_catalog.cardinality(v_candidates) > 0 THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'possible_duplicate',
                'details', pg_catalog.jsonb_build_object(
                  'donor_id', v_donor_id,
                  'candidates', pg_catalog.to_jsonb(v_candidates))));
            END IF;
          END IF;
        END IF;

        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
          INTO v_restricted
          FROM (
            SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
              FROM public.donation_intake_lines AS l
             WHERE l.tenant_id = v_intake.tenant_id
               AND l.donation_id = v_intake.id
          ) AS w
          LEFT JOIN public.missionaries AS m
            ON m.tenant_id = v_intake.tenant_id
           AND m.id = w.missionary_id
          LEFT JOIN public.parties AS p
            ON p.tenant_id = m.tenant_id
           AND p.id = m.party_id
         WHERE w.missionary_id IS NOT NULL
           AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;
        IF pg_catalog.cardinality(v_restricted) > 0 THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', 'restricted_worker',
            'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
        END IF;

        SELECT cp.large_gift_threshold_cents
          INTO v_threshold
          FROM public.contribution_approval_policies AS cp
         WHERE cp.tenant_id = v_intake.tenant_id;
        v_large := private.money_large_gift_hold(v_intake.amount, v_intake.currency, v_threshold);
        IF v_large IS NOT NULL THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', v_large,
            'details', pg_catalog.jsonb_build_object(
              'amount', v_intake.amount,
              'currency', v_intake.currency,
              'threshold_cents', v_threshold)));
        END IF;

        v_attribution_held := pg_catalog.jsonb_path_exists(
          v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

        SELECT pg_catalog.count(*)
          INTO v_line_count
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id;

        INSERT INTO public.staged_gifts (
          tenant_id,
          donation_id,
          legal_entity_id,
          donor_id,
          amount,
          currency,
          status,
          donor_match_status,
          allocation_status,
          review_reason,
          stripe_payment_intent_id,
          stripe_event_id
        )
        VALUES (
          v_intake.tenant_id,
          v_intake.id,
          v_intake.legal_entity_id,
          v_donor_id,
          v_intake.amount,
          v_intake.currency,
          'needs_review',
          CASE WHEN v_attribution_held THEN 'needs_review' ELSE 'matched' END,
          CASE WHEN v_line_count > 1 THEN 'split' ELSE 'single_allocation' END,
          CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
          v_pi,
          v_event.stripe_event_id
        )
        RETURNING id INTO v_gift_id;

        INSERT INTO public.staged_gift_allocations (
          tenant_id,
          staged_gift_id,
          legal_entity_id,
          line_number,
          fund_id,
          missionary_id,
          is_fee_cover,
          amount
        )
        SELECT l.tenant_id,
               v_gift_id,
               l.legal_entity_id,
               l.line_number,
               l.fund_id,
               l.missionary_id,
               l.is_fee_cover,
               l.amount
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id
         ORDER BY l.line_number;

        INSERT INTO public.staged_gift_holds (
          tenant_id,
          staged_gift_id,
          donation_id,
          legal_entity_id,
          reason,
          details
        )
        SELECT v_intake.tenant_id,
               v_gift_id,
               v_intake.id,
               v_intake.legal_entity_id,
               h.value ->> 'reason',
               h.value -> 'details'
          FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

        UPDATE public.donations
           SET donor_id = v_donor_id,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;

        IF v_intake.status = 'abandoned' THEN
          FOR v_cancel_id IN
            UPDATE public.donation_saga_outbox AS o
               SET status = 'abandoned',
                   updated_at = pg_catalog.clock_timestamp()
             WHERE o.tenant_id = v_intake.tenant_id
               AND o.donation_id = v_intake.id
               AND o.kind = 'provider_request'
               AND o.request_kind = 'cancel_payment'
               AND o.status = 'queued'
            RETURNING o.id
          LOOP
            v_cancels := v_cancels || v_cancel_id;
          END LOOP;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_intake.tenant_id,
      NULL,
      'payment_applied',
      'donation',
      v_intake.id::TEXT,
      pg_catalog.jsonb_build_object(
        'event_id', p_event_id,
        'stripe_event_id', v_event.stripe_event_id,
        'effect', v_effect,
        'status_before', v_intake.status,
        'status_after', v_status_after,
        'staged_gift_id', v_gift_id,
        'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
        'giver_resolved_by', CASE WHEN v_gift_id IS NOT NULL THEN v_via END,
        'donor_membership_granted', CASE WHEN v_gift_id IS NOT NULL THEN v_membership END,
        'holds', CASE WHEN v_gift_id IS NOT NULL THEN v_holds END,
        'cancel_requests_abandoned', pg_catalog.to_jsonb(v_cancels)
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'applied',
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_intake.id,
      'status', v_status_after,
      'staged_gift_id', v_gift_id,
      'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
      'holds', CASE WHEN v_gift_id IS NOT NULL
                    THEN (SELECT COALESCE(pg_catalog.jsonb_agg(h.value ->> 'reason' ORDER BY h.value ->> 'reason'), '[]'::JSONB)
                            FROM pg_catalog.jsonb_array_elements(v_holds) AS h)
                    END
    );
  END decide;

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  INSERT INTO public.mission_control_tasks (
    tenant_id,
    title,
    description,
    status,
    urgency,
    source_module,
    issue_type,
    created_by_kind
  )
  VALUES (
    v_event.tenant_id,
    'Payment event contradicts its intake',
    pg_catalog.format(
      'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s contradicts intake %s (request %s): %s. No money row was changed.',
      p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
      v_event.livemode, v_pi, COALESCE(v_intake.id::TEXT, 'none'),
      COALESCE(v_operation_id::TEXT, 'none'), v_reason
    ),
    'open',
    'high',
    'payments',
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;

  INSERT INTO public.mission_control_task_links (
    tenant_id,
    task_id,
    record_type,
    record_id,
    relationship,
    metadata
  )
  VALUES (
    v_event.tenant_id,
    v_task_id,
    'stripe_connect_event',
    p_event_id::TEXT,
    'payment_contradiction',
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'donation_id', v_intake.id,
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'contradiction',
    'reason', v_reason,
    'task_id', v_task_id,
    'effect', v_effect,
    'payment_object_id', v_pi,
    'donation_id', pg_catalog.to_jsonb(v_intake.id)
  );
END;
$$;

-- 8. The three claim commands and the signed-in gift's two begins, replaced
-- as their owner, which holds CREATE on its schema only for this.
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
    BEGIN
      PERFORM 1
         FROM public.account_claim_requests AS c
        WHERE c.tenant_id = p_tenant_id
          AND c.requested_by = v_user
          AND c.status = 'pending'
          AND c.token_redeemed_at IS NULL
        ORDER BY c.id
          FOR UPDATE NOWAIT;
      UPDATE public.account_claim_requests AS c
         SET status = 'expired',
             resolved_at = pg_catalog.now(),
             updated_at = pg_catalog.now()
       WHERE c.tenant_id = p_tenant_id
         AND c.requested_by = v_user
         AND c.status = 'pending'
         AND c.token_redeemed_at IS NULL;
      GET DIAGNOSTICS v_superseded = ROW_COUNT;
    EXCEPTION WHEN lock_not_available THEN
      v_outcome := 'claim_already_open';
    END;

    IF v_outcome IS NULL THEN
      SELECT * INTO v_donor FROM private.account_claim_donor(p_tenant_id, v_email, v_user);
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
          SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_donor.donor_id, v_user);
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

  SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id, v_claim.requested_by);
  IF NOT FOUND
     OR v_donor.linked
     OR v_donor.email_normalized IS DISTINCT FROM v_claim.email_normalized
     OR (v_donor.email_source IN ('giver', 'staff')) IS NOT TRUE
     OR private.account_claim_other_giver(
          p_tenant_id, v_donor.donor_id, v_donor.email_normalized, v_claim.requested_by
        ) THEN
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
      FROM private.account_claim_donor_by_id(p_tenant_id, v_found.donor_id, v_user) AS d;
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
      SELECT * INTO v_donor FROM private.account_claim_donor_by_id(p_tenant_id, v_claim.donor_id, v_user);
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
  'Pre-membership human command (AL-2678, W5-R5; WP5 claim A): in the organization the request names, after the caller''s memberships and under the donor writer''s lock (donor_party_writer, organization:caller), tried without waiting (held elsewhere, the start records claim_already_open), locks the caller''s open claims there without waiting and closes them (a new request supersedes them; one the token step holds makes the start record claim_already_open instead), then opens a claim on the unclaimed donor whose address is the caller''s confirmed Auth address and was proven by a gift or by staff; the reread after the Party''s lock must still carry that address, proven; a worker row another login holds counts as linked, the caller''s own does not. Answers {"status":"received"} for every outcome.';
COMMENT ON FUNCTION tenant_guard.issue_account_claim_token(UUID, UUID, BYTEA) IS
  'Worker command (AL-2678; WP5 claim A): sets the digest and 24-hour expiry of an open claim''s token, storing the donor''s address and its revision, and returns the address the mail step sends it to; nothing for a requester who is an operator, deleted or no longer confirmed at the claim''s address, a donor whose address moved or is unproven, or a record another login gave to or is giving to under that address.';
COMMENT ON FUNCTION tenant_guard.redeem_account_claim(UUID, TEXT) IS
  'Pre-membership human command (AL-2678, W5-R5; WP5 rest 2 item zero (b); issue 2835, 28 November, items 1 and 4; WP5 claim A): redeems a claim token once, in the organization the request names, linking the caller to the donor''s Party with a donor membership. It runs only at READ COMMITTED (25001 otherwise, before any read). It share-locks the organization''s row first, then takes the donor writer''s lock (donor_party_writer, organization:caller) before any other row lock, then settlement''s lock on the donor''s address (donor_email_writer, organization:address), which a signed-in begin at that address also takes, before the Party''s. It refuses a login no longer confirmed at the claim''s address, a donor whose address or revision moved since the token step or whose address is unproven, a record another login gave to or is giving to under that address, and a caller whose login already resolves to another Party there (link, sole worker row, own donor), offering that pair to staff only when that Party holds exactly one donor and no open candidate pairs the two in either direction; a worker row another login holds counts as linked, the caller''s own does not. Answers {"status":"refused"} for every failure.';

CREATE OR REPLACE FUNCTION tenant_guard.signed_in_gift(
  p_tenant_id UUID,
  p_anchor JSONB,
  p_step TEXT,
  p_request JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uuid TEXT;
  v_fund UUID;
  v_worker UUID;
  v_site UUID;
  v_way TEXT;
  v_user UUID;
  v_confirmed BOOLEAN;
  v_key TEXT;
  v_live BOOLEAN;
  v_first JSONB;
  v_fee BIGINT;
  v_anonymous BOOLEAN;
  v_config RECORD;
  v_address TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_uuid := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'A signed-in gift runs only at READ COMMITTED.';
  END IF;

  IF (p_step IN ('guest_way', 'config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE THEN
    RAISE EXCEPTION 'step_unknown'
      USING ERRCODE = '22023',
            DETAIL = 'The step is guest_way, config, limit, check, begin or checked_begin.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  v_user := CASE WHEN (p_request #>> '{actor,user_id}') ~* v_uuid THEN (p_request #>> '{actor,user_id}')::UUID END;
  v_confirmed := CASE WHEN pg_catalog.jsonb_typeof(p_request #> '{actor,email_confirmed}') = 'boolean'
                      THEN (p_request #>> '{actor,email_confirmed}')::BOOLEAN END;
  v_key := CASE WHEN v_user IS NOT NULL
                     AND pg_catalog.char_length(p_request ->> 'key') BETWEEN 1 AND 200
                     AND (p_request ->> 'key') !~ '[[:cntrl:]]'
                THEN 'login:' || v_user::TEXT || ':'
                     || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_request ->> 'key', 'UTF8')), 'hex')
           END;

  v_fund := CASE WHEN (p_anchor ->> 'fund_id') ~* v_uuid THEN (p_anchor ->> 'fund_id')::UUID END;
  v_worker := CASE WHEN (p_anchor ->> 'missionary_id') ~* v_uuid THEN (p_anchor ->> 'missionary_id')::UUID END;
  v_live := NULL;
  IF v_fund IS NOT NULL AND v_worker IS NULL THEN
    SELECT (f.is_active IS TRUE AND f.public_visibility <> 'hidden')
      INTO v_live
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = v_fund
       AND NOT f.is_reserved_fee_cover;
  ELSIF v_worker IS NOT NULL AND v_fund IS NULL THEN
    SELECT true
      INTO v_live
      FROM public.missionaries AS m
     WHERE m.tenant_id = p_tenant_id
       AND m.id = v_worker;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL
          OR (p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE
          OR v_key IS NULL
          OR NOT EXISTS (
               SELECT 1
                 FROM public.donation_intake_requests AS r
                WHERE r.tenant_id = p_tenant_id
                  AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
                  AND EXISTS (
                        SELECT 1
                          FROM public.donation_intake_lines AS l
                         WHERE l.tenant_id = r.tenant_id
                           AND l.donation_id = r.donation_id
                           AND l.line_number = 1
                           AND l.fund_id = v_fund
                      )
             )) THEN
    RAISE EXCEPTION 'target_not_found'
      USING ERRCODE = '22023',
            DETAIL = 'The designation is not an active fund or worker of an organization.';
  END IF;

  v_site := CASE WHEN (p_request ->> 'source_site') ~* v_uuid THEN (p_request ->> 'source_site')::UUID END;

  IF p_step = 'guest_way' THEN
    SELECT s.primary_domain
      INTO v_way
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND d.host = s.primary_domain
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.status = 'active'
     ORDER BY (s.id IS NOT DISTINCT FROM v_site) DESC, s.is_default DESC, s.id
     LIMIT 1;
    RETURN pg_catalog.jsonb_build_object('way_back_host', v_way);
  END IF;

  IF (v_user IS NOT NULL AND v_confirmed IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A signed-in gift names the verified signed-in giver.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step = 'begin' THEN
    v_address := private.login_confirmed_email(v_user);
    IF v_address IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('donor_email_writer'),
        pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
      );
    END IF;
  END IF;

  IF private.own_giving_record(p_tenant_id, v_user, p_request -> 'actor') IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  IF p_step <> 'limit' THEN
    v_first := CASE WHEN p_step = 'config' THEN p_request #> '{targets,0}' ELSE p_request #> '{lines,0}' END;
    IF (pg_catalog.jsonb_typeof(v_first) = 'object'
        AND pg_catalog.lower(v_first ->> 'fund_id') IS NOT DISTINCT FROM v_fund::TEXT
        AND pg_catalog.lower(v_first ->> 'missionary_id') IS NOT DISTINCT FROM v_worker::TEXT) IS NOT TRUE THEN
      RAISE EXCEPTION 'anchor_not_first_line'
        USING ERRCODE = '22023',
              DETAIL = 'The designation that chose the organization is the gift''s first line.';
    END IF;
  END IF;

  IF p_step = 'config' THEN
    SELECT c.connected_account_id, c.way_back_host, c.recipient_name
      INTO v_config
      FROM private.giving_config_for(p_tenant_id, p_request -> 'targets', v_site) AS c;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'connected_account_id', v_config.connected_account_id,
      'way_back_host', v_config.way_back_host,
      'recipient_name', v_config.recipient_name
    );
  END IF;

  IF p_step = 'limit' THEN
    RETURN private.take_intake_attempt_for(
      p_tenant_id, 'account:' || p_tenant_id::TEXT, p_request ->> 'address', v_key, v_user
    );
  END IF;

  v_fee := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'fee_cover') = 'number'
                     AND (p_request ->> 'fee_cover') ~ '^[0-9]{1,13}$'
                THEN (p_request ->> 'fee_cover')::BIGINT END;

  IF p_step = 'check' THEN
    RETURN tenant_guard.check_signed_in_repeat_gift(
      p_tenant_id, 'donor_account', v_key, p_request -> 'lines', v_fee, v_user,
      CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'provider') = 'object' THEN p_request -> 'provider' END
    );
  END IF;

  v_anonymous := CASE WHEN pg_catalog.jsonb_typeof(p_request -> 'is_anonymous') = 'boolean'
                      THEN (p_request ->> 'is_anonymous')::BOOLEAN END;

  IF p_step = 'begin' THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
      p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
      p_request -> 'actor', v_site
    );
  END IF;

  RETURN tenant_guard.begin_checked_line_gift(
    p_tenant_id, p_request ->> 'host', 'donor_account', v_key, p_request -> 'lines', v_fee,
    p_request ->> 'payment_method', v_anonymous, p_request ->> 'source_code', p_request -> 'contact',
    p_request -> 'actor', v_site, p_request ->> 'repeat_check'
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.begin_checked_line_gift(
  p_tenant_id UUID,
  p_host TEXT,
  p_entry_surface TEXT,
  p_client_key TEXT,
  p_lines JSONB,
  p_fee_cover BIGINT,
  p_payment_method TEXT,
  p_is_anonymous BOOLEAN,
  p_source_code TEXT,
  p_contact JSONB,
  p_actor JSONB,
  p_site_id UUID,
  p_repeat_check TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ;
  v_user UUID;
  v_key_digest TEXT;
  v_terms TEXT;
  v_want JSONB;
  v_check RECORD;
  v_prior UUID;
  v_result JSONB;
  v_stale UUID;
  v_party UUID;
  v_donor UUID;
  v_donors INTEGER;
  v_address TEXT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The checked intake runs only at READ COMMITTED.';
  END IF;

  IF (p_repeat_check IN ('clear', 'confirmed_repeat', 'confirmed_unchecked')) IS NOT TRUE THEN
    RAISE EXCEPTION 'repeat_check_invalid'
      USING ERRCODE = '22023',
            DETAIL = 'The decision is clear, confirmed_repeat or confirmed_unchecked.';
  END IF;

  v_user := CASE WHEN (p_actor ->> 'user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                 THEN (p_actor ->> 'user_id')::UUID END;
  IF v_user IS NULL
     OR (p_client_key IS NOT NULL
         AND pg_catalog.char_length(p_client_key) BETWEEN 1 AND 200
         AND p_client_key !~ '[[:cntrl:]]') IS NOT TRUE THEN
    RAISE EXCEPTION 'actor_required'
      USING ERRCODE = '22023',
            DETAIL = 'A checked gift names the verified signed-in giver and a client key.';
  END IF;

  IF p_entry_surface IS DISTINCT FROM 'donor_account' THEN
    RAISE EXCEPTION 'actor_not_admitted'
      USING ERRCODE = '22023',
            DETAIL = 'A checked gift is a signed-in gift on Core.';
  END IF;

  IF (private.share_lock_tenant(p_tenant_id) = 'active') IS NOT TRUE THEN
    RAISE EXCEPTION 'organization_inactive'
      USING ERRCODE = '55000',
            DETAIL = 'The organization is not active.';
  END IF;

  IF private.lock_donor_assignment(p_tenant_id, v_user) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_key_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_client_key, 'UTF8')), 'hex');
  v_terms := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'entry_surface', p_entry_surface, 'lines', p_lines, 'fee_cover', p_fee_cover
    )::TEXT, 'UTF8')), 'hex');

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('begin_line_gift:' || p_tenant_id::TEXT || ':' || v_key_digest, 0)
  );

  IF EXISTS (
       SELECT 1
         FROM public.donation_intake_requests AS r
        WHERE r.tenant_id = p_tenant_id
          AND r.key_digest = v_key_digest
     ) THEN
    RETURN tenant_guard.begin_line_gift(
      p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
      p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
    );
  END IF;

  IF p_repeat_check = 'clear' THEN
    IF EXISTS (
         SELECT 1
           FROM public.signed_in_repeat_checks AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.key_digest = v_key_digest
       ) THEN
      RAISE EXCEPTION 'repeat_check_stale'
        USING ERRCODE = '22023',
              DETAIL = 'The last check of this key paused; check again.';
    END IF;

    PERFORM 1
       FROM public.payment_account_bindings AS b
      WHERE b.tenant_id = p_tenant_id
        AND b.livemode = false
        AND b.status IN ('pending', 'active', 'restricted')
        AND b.legal_entity_id = (
              SELECT COALESCE(f.legal_entity_id, m.legal_entity_id)
                FROM (SELECT CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array'
                                  THEN p_lines -> 0 END AS line) AS l
                LEFT JOIN public.funds AS f
                  ON f.tenant_id = p_tenant_id
                 AND f.id = CASE WHEN (l.line ->> 'fund_id')
                                        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 THEN (l.line ->> 'fund_id')::UUID END
                LEFT JOIN public.missionaries AS m
                  ON m.tenant_id = p_tenant_id
                 AND m.id = CASE WHEN (l.line ->> 'missionary_id')
                                        ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                 THEN (l.line ->> 'missionary_id')::UUID END
            )
      ORDER BY b.id
        FOR SHARE OF b;

    IF pg_catalog.jsonb_typeof(p_lines) = 'array' THEN
      v_want := (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.fund, x.worker, x.amount)
                                    ORDER BY x.fund NULLS FIRST, x.worker NULLS FIRST, x.amount)
          FROM (
            SELECT pg_catalog.lower(l.value ->> 'fund_id') AS fund,
                   pg_catalog.lower(l.value ->> 'missionary_id') AS worker,
                   CASE WHEN (l.value ->> 'amount') ~ '^[1-9][0-9]{0,11}$'
                        THEN (l.value ->> 'amount')::BIGINT END AS amount
              FROM pg_catalog.jsonb_array_elements(p_lines) AS l(value)
          ) AS x
      );
    END IF;

    SELECT k.party_id
      INTO v_party
      FROM public.account_links AS k
     WHERE k.tenant_id = p_tenant_id
       AND k.user_id = v_user;
    IF v_party IS NOT NULL THEN
      SELECT pg_catalog.count(*)::INTEGER, (pg_catalog.array_agg(d.id))[1]
        INTO v_donors, v_donor
        FROM (
          SELECT o.id
            FROM public.donors AS o
           WHERE o.tenant_id = p_tenant_id
             AND o.party_id = v_party
           LIMIT 2
        ) AS d;
      IF v_donors > 1 THEN
        RAISE EXCEPTION 'repeat_check_stale'
          USING ERRCODE = '22023',
                DETAIL = 'The login''s Party holds more than one donor; check again.';
      END IF;
      IF v_donors <> 1 THEN
        v_donor := NULL;
      END IF;
    END IF;

    PERFORM 1
       FROM public.donation_saga_outbox AS o
       JOIN public.donations AS d
         ON d.tenant_id = o.tenant_id
        AND d.id = o.donation_id
       JOIN public.donation_intake_contacts AS c
         ON c.tenant_id = d.tenant_id
        AND c.donation_id = d.id
      WHERE o.tenant_id = p_tenant_id
        AND o.request_kind = 'create_payment'
        AND d.intake_format = 'line_based'
        AND d.created_at >= v_now - INTERVAL '24 hours'
        AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
      ORDER BY o.id
        FOR SHARE OF o;

    PERFORM 1
       FROM public.donations AS d
       JOIN public.donation_intake_contacts AS c
         ON c.tenant_id = d.tenant_id
        AND c.donation_id = d.id
      WHERE d.tenant_id = p_tenant_id
        AND d.intake_format = 'line_based'
        AND d.created_at >= v_now - INTERVAL '24 hours'
        AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
      ORDER BY d.id
        FOR SHARE OF d;

    SELECT d.id
      INTO v_stale
      FROM public.donations AS d
      JOIN public.donation_intake_contacts AS c
        ON c.tenant_id = d.tenant_id
       AND c.donation_id = d.id
     WHERE d.tenant_id = p_tenant_id
       AND d.intake_format = 'line_based'
       AND d.created_at >= v_now - INTERVAL '24 hours'
       AND private.is_own_line_gift(v_donor, v_user, d.donor_id, c.actor_user_id)
       AND (
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
                      pg_catalog.lower(i.fund_id::TEXT), pg_catalog.lower(i.missionary_id::TEXT), i.amount)
                    ORDER BY pg_catalog.lower(i.fund_id::TEXT) NULLS FIRST,
                             pg_catalog.lower(i.missionary_id::TEXT) NULLS FIRST, i.amount)
               FROM public.donation_intake_lines AS i
              WHERE i.tenant_id = d.tenant_id
                AND i.donation_id = d.id
                AND NOT i.is_fee_cover
           ) = v_want
       AND (
             ((d.status = 'completed'
               OR EXISTS (
                    SELECT 1 FROM public.payment_observations AS p
                     WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded')
               OR EXISTS (
                    SELECT 1 FROM public.payment_event_cases AS e
                     WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
                       AND e.kind IN ('paid_after_abandon', 'paid_while_parked')))
              AND COALESCE(
                    LEAST(
                      (SELECT pg_catalog.min(p.provider_created_at)
                         FROM public.payment_observations AS p
                        WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'succeeded'),
                      (SELECT pg_catalog.min(COALESCE(v.event_created_at, e.created_at))
                         FROM public.payment_event_cases AS e
                         LEFT JOIN public.stripe_connect_events AS v
                           ON v.tenant_id = e.tenant_id AND v.id = e.event_id
                        WHERE e.tenant_id = p_tenant_id AND e.donation_id = d.id
                          AND e.kind IN ('paid_after_abandon', 'paid_while_parked'))),
                    d.created_at) >= v_now - INTERVAL '15 minutes')
          OR (d.status = 'processing'
              AND COALESCE(
                    (SELECT pg_catalog.max(p.provider_created_at)
                       FROM public.payment_observations AS p
                      WHERE p.tenant_id = p_tenant_id AND p.donation_id = d.id AND p.effect_kind = 'processing'),
                    d.created_at) >= v_now - INTERVAL '15 minutes')
          OR (d.stripe_payment_intent_id IS NULL
              AND d.created_at >= v_now - INTERVAL '15 minutes'
              AND EXISTS (
                    SELECT 1 FROM public.donation_saga_outbox AS o
                     WHERE o.tenant_id = p_tenant_id AND o.donation_id = d.id
                       AND o.request_kind = 'create_payment'
                       AND o.status IN ('sending', 'retry_wait', 'parked', 'dead_letter')))
           )
     ORDER BY d.id
     LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'repeat_check_stale'
        USING ERRCODE = '22023',
              DETAIL = 'A gift these terms repeat was recorded, or its send became unknown, after the check; check again.';
    END IF;
  ELSE
    SELECT s.actor_user_id, s.terms_digest, s.outcome, s.prior_donation_id, s.expires_at
      INTO v_check
      FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'repeat_check_missing'
        USING ERRCODE = '22023',
              DETAIL = 'No check of this key is waiting for a decision; check again.';
    END IF;
    IF (pg_catalog.clock_timestamp() < v_check.expires_at) IS NOT TRUE THEN
      RAISE EXCEPTION 'repeat_check_expired'
        USING ERRCODE = '22023',
              DETAIL = 'The check of this key has expired; check again.';
    END IF;
    IF v_check.actor_user_id <> v_user
       OR v_check.terms_digest <> v_terms
       OR (p_repeat_check = 'confirmed_repeat') <> (v_check.outcome = 'match_found') THEN
      RAISE EXCEPTION 'repeat_check_mismatch'
        USING ERRCODE = '22023',
              DETAIL = 'The decision does not answer this key''s check; check again.';
    END IF;
    IF p_repeat_check = 'confirmed_repeat' THEN
      v_prior := v_check.prior_donation_id;
    END IF;
  END IF;

  v_address := private.login_confirmed_email(v_user);
  IF v_address IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant_id::TEXT || ':' || v_address)
    );
  END IF;

  IF private.own_giving_record(p_tenant_id, v_user, p_actor) IS NOT TRUE THEN
    RAISE EXCEPTION 'donor_assignment_required'
      USING ERRCODE = '42501',
            DETAIL = 'A signed-in gift needs a live donor assignment in the designation''s organization and a giving record of the login''s own there.';
  END IF;

  v_result := tenant_guard.begin_line_gift(
    p_tenant_id, p_host, p_entry_surface, p_client_key, p_lines, p_fee_cover,
    p_payment_method, p_is_anonymous, p_source_code, p_contact, p_actor, p_site_id
  );

  IF (v_result ->> 'outcome') = 'created' THEN
    INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
    VALUES (
      p_tenant_id,
      v_user,
      'gift_repeat_checked',
      'donation',
      v_result ->> 'donation_id',
      pg_catalog.jsonb_build_object(
        'repeat_check', p_repeat_check,
        'prior_donation_id', v_prior
      )
    );

    DELETE FROM public.signed_in_repeat_checks AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.key_digest = v_key_digest;
  END IF;

  RETURN v_result;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
