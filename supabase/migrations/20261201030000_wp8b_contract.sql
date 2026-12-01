-- AL-2681 (WP8b pull request 1, the contract): the line-based intake is the
-- only intake. Release 9 retired every writer of the legacy saga and of the
-- raw-event ledger; this file makes that a rule of the database and removes
-- what is left of the old path. Nothing a person meets changes.
--
-- In this order, in one transaction:
-- 1. Count gates (ruling 1, option A). Before any change, refuse 55000 with
--    counts only (never an id; nothing is deleted or guessed) when any of
--    these is not zero: legacy_saga outbox rows not completed; raw events
--    received, processing, failed or dead-lettered; legacy_header intakes
--    pending or processing that were created or updated within the last 30
--    days (older ones stay as they are); staged gifts whose donor belongs to
--    another organization; outbox rows whose donor belongs to another
--    organization or to none (a donor id with no donor row); outbox rows, in
--    any state, whose gift belongs to another organization. What makes each
--    zero: the coordinator decides, before the release, on that database, as
--    postgres. Each line starts from the provider's own record (Stripe, test
--    mode); a statement is given only for a state that is terminal there, and
--    otherwise the coordinator decides case by case; no statement is
--    prescribed.
--    a. legacy outbox row not completed: read its PaymentIntent
--       (stripe_payment_intent_id, else by the row's idempotency key). Only
--       when it is canceled, or succeeded with its gift showing that payment:
--       UPDATE public.donation_saga_outbox SET status = 'completed',
--       updated_at = now() WHERE id = <id> AND kind = 'legacy_saga'. Any
--       other state, or none found: no statement is prescribed.
--    b. raw event received, processing, failed or dead-lettered: read the
--       event and its PaymentIntent. Only when the PaymentIntent is canceled
--       or succeeded and its gift shows that state, or the event's type
--       needs nothing: UPDATE public.stripe_raw_events SET processing_status
--       = 'ignored', updated_at = now() WHERE id = <id>; the gate does not
--       count 'ignored' or 'processed'. Otherwise no statement is prescribed.
--    c. legacy intake pending or processing within 30 days: read its
--       PaymentIntent. Only when it is canceled: UPDATE public.donations SET
--       status = 'failed', failed_at = now(), updated_at = now() WHERE id =
--       <id> AND intake_format = 'legacy_header' AND status IN ('pending',
--       'processing'). Never while it is processing (a bank payment can still
--       settle) and never when it succeeded: no statement is prescribed.
--    d. staged gift with another organization's donor: read its
--       PaymentIntent and the gift's status. Only when the gift is still under
--       review (received, needs_review or ready_to_post) and the payment is
--       terminal at Stripe: UPDATE public.staged_gifts SET donor_id = NULL
--       WHERE id = <id> AND status IN ('received', 'needs_review',
--       'ready_to_post'), then staff choose its donor through the review's
--       relink. A posted, refunded, voided or failed gift: no statement is
--       prescribed.
--    e. outbox row with another or no organization's donor: read its
--       PaymentIntent. Only when its metadata names the row's gift and that
--       gift's donor belongs to the row's organization: UPDATE
--       public.donation_saga_outbox AS o SET donor_id = d.donor_id FROM
--       public.donations AS d WHERE o.id = <id> AND d.id = o.donation_id AND
--       d.tenant_id = o.tenant_id. Otherwise no statement is prescribed.
--    f. outbox row naming another organization's gift: read its
--       PaymentIntent (its metadata names the intake, its account the
--       organization); no statement is prescribed, the release waits and the
--       row is filed.
-- 2. The catch-up of account links (#2835 gate 3), the SQL of
--    20261126200000 with the coordinator's rules of 2 December: a confirmed
--    login that is not deleted, whose donor or worker rows name exactly one
--    Party in an organization, is linked to it, unless the login already has
--    a link there, the Party already has a linked login, or another login
--    would be linked to the same Party in this run; each link writes one
--    audit row (account_link_catch_up) that names this migration.
-- 3. What the Down restores is recorded, before anything below changes it,
--    in private.wp8b_contract_down: each function dropped or replaced here
--    (its definition, owner and privileges), the privileges on
--    public.donations (table and columns) and public.stripe_raw_events, and
--    the two donor keys as they were.
-- 4. The legacy saga's functions, donor_portal_lifetime and the three-
--    argument replace_staged_gift_allocations are dropped (no caller in
--    release 10). The four-argument replace_staged_gift_allocations,
--    donor_portal_login_lifetime, donor_party_for_insert and the anonymous
--    checkout_giving_config stay.
-- 5. No role but postgres inserts a legacy_header intake or staged gift or a
--    legacy_saga outbox row (23514), whether it names the format or leaves
--    it to the default, or moves a staged gift onto a legacy_header intake
--    it did not point at (23514); a row's format never changes (as before);
--    existing rows are not touched. A legacy_saga outbox row is history: no
--    role but postgres updates, deletes or truncates one (23514,
--    donation_saga_outbox_legacy_frozen); a delete that cascades from its
--    gift runs as the table's owner and goes on as before.
-- 6. staged_gifts_donor_id_fkey and donation_saga_outbox_donor_id_fkey become
--    (tenant_id, donor_id) keys to donors (tenant_id, id): a donor of
--    another organization can no longer be attached, and deleting a donor
--    never removes a staged gift or an outbox row. A staged gift's key is
--    ON DELETE SET NULL (donor_id), as its key was. An outbox row's key is
--    ON DELETE RESTRICT (23503), where it was CASCADE: a legacy_saga row
--    must name its donor (donation_saga_outbox_legacy_check), so SET NULL
--    would refuse with 23514, and a send request is money's record. A donor
--    who has outbox rows cannot be deleted until those rows are retired
--    (the coordinator's ruling of 1 December 2026). An outbox row names a
--    gift of its own organization (donation_saga_outbox_donation_same_tenant_fk,
--    on the new unique index donations_tenant_id_id_key), whatever its kind.
-- 7. authenticated reads public.donations only by the columns the field
--    manifest lists (docs/security/field-policies/manifest.json; at this
--    file all forty), so a column added later is not readable until the
--    manifest names it.
-- 8. public.stripe_raw_events is read-only: INSERT, UPDATE, DELETE and
--    TRUNCATE are revoked from anon, authenticated, service_role and
--    tenant_guard by name, and an origin-mode trigger refuses every write
--    (23514). Its two readers select only.
--
-- Locks. The rule: this file never waits for a lock while it holds one, so
-- no live transaction is ever the victim of a deadlock with it. Live writers
-- do not share one order (a guest checkout writes donations before the
-- outbox; the payment paths take the outbox first; a signed-in checkout reads
-- donors first; a staff relink reads staging first), so the file takes every
-- lock it needs in one step, each NOWAIT, inside a block that gives all of
-- them back when any one is held elsewhere, sleeps 0.10 to 0.25 seconds and
-- tries again. After 40 tries it stops with 55P03 wp8b_contract_busy,
-- holding nothing and having changed nothing; the release log shows that
-- error under its Supabase migrations step, the release stops before
-- anything is deployed, and a fresh dispatch runs the file again. The modes,
-- held to COMMIT, leave no row lock it could wait on: every table whose rows
-- it locks (through the catch-up's keys) is EXCLUSIVE, which no row lock
-- passes. public.donation_saga_outbox (ACCESS EXCLUSIVE), public.donations
-- (SHARE ROW EXCLUSIVE), public.staged_gifts (ACCESS EXCLUSIVE), public.donors
-- (ACCESS EXCLUSIVE, as replacing the two donor keys drops their triggers on
-- it), public.account_links (EXCLUSIVE: from the catch-up's read to COMMIT no
-- other session writes a link), public.audit_logs (ROW EXCLUSIVE),
-- public.stripe_raw_events (SHARE ROW EXCLUSIVE), public.tenants, public.parties
-- and auth.users (EXCLUSIVE), public.missionaries and public.profiles (ACCESS
-- SHARE). A live transaction that asks for one of them meanwhile waits for
-- this file's COMMIT and then goes on. lock_timeout bounds anything else.
-- Sizes: the gates and the catch-up read whole tables; the keys are added
-- NOT VALID and validated; the unique index on donations is built under the
-- held lock.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at CREATE TABLE private.wp8b_contract_down (42P07, relation
-- "wp8b_contract_down" already exists), rolling back and changing nothing.
-- This file has committed when this read-only check is true (false, never
-- an error, before it has):
--   SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed' AND tgrelid = pg_catalog.to_regclass('public.stripe_raw_events'))
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261201030000.
--
-- Down, an operator's last resort, only after the build of the release
-- before is back, only while this is the newest migration applied, and only
-- when no release job and no preview rebuild is running and none can start
-- (a release commits this file before its CLI writes the ledger row, and no
-- lock can see that interval): run, by this command line and never pasted
-- into an interactive session,
--   psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261201030000_wp8b_contract.sql
-- once. The file also sets ON_ERROR_STOP itself, so a
-- refusal or any error ends psql with a non-zero status and nothing after it
-- runs. Under the same lock rule as this file, it locks
-- supabase_migrations.schema_migrations EXCLUSIVE before it reads it, refuses
-- when a later version is there, and in the same transaction restores each
-- dropped and replaced function with the same definition, owner and
-- privileges, the two donor keys and the privileges on public.donations and
-- public.stripe_raw_events exactly as private.wp8b_contract_down recorded
-- them; removes the seal, the outbox's gift key and its index, the legacy
-- outbox freeze and the record; and deletes this version's ledger row, so the
-- next release counts 20261201030000 as pending and applies it again. The
-- catch-up's links and their audit rows stay.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 0. Every lock at once or none, never waiting while holding one.
DO $locks$
DECLARE
  v_try INTEGER := 0;
BEGIN
  LOOP
    BEGIN
      LOCK TABLE public.donation_saga_outbox IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donations IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.staged_gifts IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.donors IN ACCESS EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.account_links IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.audit_logs IN ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.stripe_raw_events IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.tenants IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.parties IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE public.missionaries IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE public.profiles IN ACCESS SHARE MODE NOWAIT;
      LOCK TABLE auth.users IN EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      v_try := v_try + 1;
      IF v_try >= 40 THEN
        RAISE EXCEPTION 'wp8b_contract_busy'
          USING ERRCODE = '55P03',
                DETAIL = 'A live transaction held a table this migration needs on each of 40 tries; it holds no lock and changed nothing.',
                HINT = 'Start the release again: the migration runs again from the start.';
      END IF;
      PERFORM pg_catalog.pg_sleep(0.1 + pg_catalog.random() * 0.15);
    END;
  END LOOP;
END
$locks$;

-- 1. The count gates.
DO $gates$
DECLARE
  v_outbox BIGINT;
  v_raw BIGINT;
  v_legacy BIGINT;
  v_staged BIGINT;
  v_outbox_donor BIGINT;
  v_outbox_donation BIGINT;
BEGIN
  SELECT pg_catalog.count(*)
    INTO v_outbox
    FROM public.donation_saga_outbox AS o
   WHERE o.kind = 'legacy_saga'
     AND o.status <> 'completed';

  SELECT pg_catalog.count(*)
    INTO v_raw
    FROM public.stripe_raw_events AS e
   WHERE e.processing_status IN ('received', 'processing', 'failed', 'dead_letter');

  SELECT pg_catalog.count(*)
    INTO v_legacy
    FROM public.donations AS d
   WHERE d.intake_format = 'legacy_header'
     AND d.status IN ('pending', 'processing')
     AND GREATEST(d.created_at, COALESCE(d.updated_at, d.created_at)) >= pg_catalog.now() - INTERVAL '30 days';

  SELECT pg_catalog.count(*)
    INTO v_staged
    FROM public.staged_gifts AS g
    JOIN public.donors AS d
      ON d.id = g.donor_id
   WHERE d.tenant_id IS DISTINCT FROM g.tenant_id;

  SELECT pg_catalog.count(*)
    INTO v_outbox_donor
    FROM public.donation_saga_outbox AS o
    LEFT JOIN public.donors AS d
      ON d.id = o.donor_id
   WHERE o.donor_id IS NOT NULL
     AND d.tenant_id IS DISTINCT FROM o.tenant_id;

  SELECT pg_catalog.count(*)
    INTO v_outbox_donation
    FROM public.donation_saga_outbox AS o
    JOIN public.donations AS d
      ON d.id = o.donation_id
   WHERE d.tenant_id IS DISTINCT FROM o.tenant_id;

  IF v_outbox + v_raw + v_legacy + v_staged + v_outbox_donor + v_outbox_donation > 0 THEN
    RAISE EXCEPTION 'wp8b_contract_not_drained'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format(
              'legacy saga outbox rows not completed: %s; raw events received, processing, failed or dead-lettered: %s; '
              'legacy intakes pending or processing within 30 days: %s; staged gifts with another organization''s donor: %s; '
              'outbox rows with another or no organization''s donor: %s; outbox rows naming another organization''s gift: %s.',
              v_outbox, v_raw, v_legacy, v_staged, v_outbox_donor, v_outbox_donation
            ),
            HINT = 'Drain or repair these rows first; this migration changes nothing while any count is above zero.';
  END IF;
END
$gates$;

-- 2. The catch-up of account links: 20261126200000's, with the rules of 2 December.
-- catch-up: begin
WITH candidates AS (
  SELECT c.tenant_id, c.user_id, (pg_catalog.array_agg(DISTINCT c.party_id))[1] AS party_id
    FROM (
      SELECT d.tenant_id, p.user_id, d.party_id
        FROM public.donors AS d
        JOIN public.profiles AS p ON p.id = d.profile_id
       WHERE d.tenant_id IS NOT NULL
         AND d.party_id IS NOT NULL
      UNION ALL
      SELECT m.tenant_id, p.user_id, m.party_id
        FROM public.missionaries AS m
        JOIN public.profiles AS p ON p.id = m.profile_id
    ) AS c
   WHERE EXISTS (
           SELECT 1 FROM auth.users AS u
            WHERE u.id = c.user_id
              AND (pg_catalog.to_jsonb(u) ->> 'deleted_at') IS NULL
              AND u.email_confirmed_at IS NOT NULL
         )
   GROUP BY c.tenant_id, c.user_id
  HAVING pg_catalog.count(DISTINCT c.party_id) = 1
), unlinked AS (
  SELECT k.tenant_id, k.user_id, k.party_id
    FROM candidates AS k
   WHERE NOT EXISTS (
           SELECT 1 FROM public.account_links AS a
            WHERE a.tenant_id = k.tenant_id
              AND a.user_id = k.user_id
         )
     AND NOT EXISTS (
           SELECT 1 FROM public.account_links AS a
            WHERE a.tenant_id = k.tenant_id
              AND a.party_id = k.party_id
         )
), single AS (
  SELECT n.tenant_id, n.user_id, n.party_id
    FROM unlinked AS n
   WHERE (SELECT pg_catalog.count(*)
            FROM unlinked AS o
           WHERE o.tenant_id = n.tenant_id
             AND o.party_id = n.party_id) = 1
), linked AS (
  INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
  SELECT s.tenant_id, s.user_id, s.party_id, 'profile_backfill'
    FROM single AS s
  ON CONFLICT DO NOTHING
  RETURNING tenant_id, user_id, party_id
)
INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
SELECT l.tenant_id, l.user_id, 'account_link_catch_up', 'party', l.party_id::TEXT,
       pg_catalog.jsonb_build_object('migration', '20261201030000', 'linked_via', 'profile_backfill')
  FROM linked AS l;
-- catch-up: end

-- 3. What the Down restores, recorded before anything below changes it.
CREATE TABLE private.wp8b_contract_down (
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  definition TEXT,
  owner TEXT,
  acl TEXT,
  PRIMARY KEY (kind, name)
);
ALTER TABLE private.wp8b_contract_down ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.wp8b_contract_down FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.wp8b_contract_down FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO private.wp8b_contract_down (kind, name, definition, owner, acl)
SELECT CASE WHEN f.replaced THEN 'replaced' ELSE 'function' END,
       f.name,
       pg_catalog.pg_get_functiondef(p.oid),
       pg_catalog.pg_get_userbyid(p.proowner),
       p.proacl::TEXT
  FROM (VALUES
    ('public.begin_donation_saga(uuid,uuid,uuid,bigint,text,uuid,uuid,text,text,text,jsonb)', false),
    ('public.atomic_create_donation_with_audit(uuid,uuid,uuid,uuid,bigint,text,uuid,text,text,jsonb,text,text)', false),
    ('public.claim_donation_saga_event(uuid,uuid)', false),
    ('public.claim_due_donation_saga_events(uuid,integer,uuid)', false),
    ('public.claim_donation_saga_event_with_fee_quote(uuid,uuid,jsonb)', false),
    ('public.complete_donation_saga_event(uuid,uuid,text,text,jsonb)', false),
    ('public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer)', false),
    ('public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer,uuid)', false),
    ('public.claim_stripe_raw_event(uuid,uuid)', false),
    ('public.complete_stripe_raw_event(uuid,uuid,text,jsonb,uuid)', false),
    ('public.record_stripe_raw_event_failure(uuid,uuid,text,text,boolean,integer,integer)', false),
    ('public.replace_staged_gift_allocations(uuid,uuid,jsonb)', false),
    ('public.donor_portal_lifetime(uuid,uuid,uuid[])', false),
    ('private.donations_intake_generation()', true),
    ('private.staged_gifts_generation()', true),
    ('private.donation_saga_outbox_kind()', true)
  ) AS f(name, replaced)
  JOIN pg_catalog.pg_proc AS p
    ON p.oid = pg_catalog.to_regprocedure(f.name);

INSERT INTO private.wp8b_contract_down (kind, name, definition, owner, acl)
SELECT 'table_acl', t.name, NULL, pg_catalog.pg_get_userbyid(c.relowner), c.relacl::TEXT
  FROM (VALUES ('public.donations'), ('public.stripe_raw_events')) AS t(name)
  JOIN pg_catalog.pg_class AS c
    ON c.oid = pg_catalog.to_regclass(t.name);

INSERT INTO private.wp8b_contract_down (kind, name, definition, owner, acl)
SELECT 'column_acl', a.attname::TEXT, NULL, NULL, a.attacl::TEXT
  FROM pg_catalog.pg_attribute AS a
 WHERE a.attrelid = 'public.donations'::REGCLASS
   AND a.attnum > 0
   AND NOT a.attisdropped
   AND a.attacl IS NOT NULL;

INSERT INTO private.wp8b_contract_down (kind, name, definition, owner, acl)
SELECT 'constraint', k.tbl || ' ' || k.conname, pg_catalog.pg_get_constraintdef(c.oid), NULL, NULL
  FROM (VALUES
    ('public.staged_gifts', 'staged_gifts_donor_id_fkey'),
    ('public.donation_saga_outbox', 'donation_saga_outbox_donor_id_fkey')
  ) AS k(tbl, conname)
  JOIN pg_catalog.pg_constraint AS c
    ON c.conrelid = pg_catalog.to_regclass(k.tbl)
   AND c.conname = k.conname;

-- 4. The drops.
DROP FUNCTION public.begin_donation_saga(UUID, UUID, UUID, BIGINT, TEXT, UUID, UUID, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION public.atomic_create_donation_with_audit(UUID, UUID, UUID, UUID, BIGINT, TEXT, UUID, TEXT, TEXT, JSONB, TEXT, TEXT);
DROP FUNCTION public.claim_donation_saga_event(UUID, UUID);
DROP FUNCTION public.claim_due_donation_saga_events(UUID, INTEGER, UUID);
DROP FUNCTION public.claim_donation_saga_event_with_fee_quote(UUID, UUID, JSONB);
DROP FUNCTION public.complete_donation_saga_event(UUID, UUID, TEXT, TEXT, JSONB);
DROP FUNCTION public.record_donation_saga_failure(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER);
DROP FUNCTION public.record_donation_saga_failure(UUID, UUID, TEXT, TEXT, INTEGER, INTEGER, UUID);
DROP FUNCTION public.claim_stripe_raw_event(UUID, UUID);
DROP FUNCTION public.complete_stripe_raw_event(UUID, UUID, TEXT, JSONB, UUID);
DROP FUNCTION public.record_stripe_raw_event_failure(UUID, UUID, TEXT, TEXT, BOOLEAN, INTEGER, INTEGER);
DROP FUNCTION public.replace_staged_gift_allocations(UUID, UUID, JSONB);
DROP FUNCTION public.donor_portal_lifetime(UUID, UUID, UUID[]);

-- 5. No role but postgres writes a legacy-format row.
CREATE OR REPLACE FUNCTION private.donations_intake_generation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_format TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_format := CASE WHEN current_user = 'tenant_guard' THEN 'line_based' ELSE 'legacy_header' END;
    IF NEW.intake_format IS NULL THEN
      NEW.intake_format := v_format;
    END IF;
    IF (NEW.intake_format = v_format) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_intake_format_mismatch'
        USING ERRCODE = '42501',
              DETAIL = pg_catalog.format('%s may insert only %s intakes', current_user, v_format);
    END IF;
    IF NEW.intake_format = 'legacy_header' AND current_user <> 'postgres' THEN
      RAISE EXCEPTION 'donation_legacy_intake_retired'
        USING ERRCODE = '23514',
              DETAIL = 'The legacy intake is retired: only the line-based intake writes a gift.';
    END IF;
    IF NEW.intake_format = 'line_based' THEN
      IF (NEW.currency ~ '^[a-z]{3}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'donation_line_intake_invalid'
          USING ERRCODE = '23514',
                DETAIL = 'A line-based intake names its currency as three lower-case letters.';
      END IF;
      IF (NEW.donor_id IS NULL
          AND NEW.stripe_payment_intent_id IS NULL
          AND NEW.stripe_charge_id IS NULL
          AND NEW.abandoned_by IS NULL) IS NOT TRUE THEN
        RAISE EXCEPTION 'donation_line_intake_invalid'
          USING ERRCODE = '23514',
                DETAIL = 'A line-based intake is created with no donor, payment reference, charge or abandonment.';
      END IF;
      IF NEW.is_anonymous IS NULL THEN
        NEW.is_anonymous := false;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF (OLD.intake_format <> 'line_based') IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_line_intake_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based intake is never deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.intake_format = OLD.intake_format) IS NOT TRUE THEN
    RAISE EXCEPTION 'donation_intake_format_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'An intake keeps the format it was created with.';
  END IF;

  IF OLD.tenant_id IS NOT NULL AND (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'donation_tenant_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'An intake keeps the organization it was recorded in.';
  END IF;

  IF OLD.intake_format = 'line_based' THEN
    IF (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
        AND NEW.amount IS NOT DISTINCT FROM OLD.amount
        AND NEW.currency IS NOT DISTINCT FROM OLD.currency
        AND NEW.fund_id IS NOT DISTINCT FROM OLD.fund_id
        AND NEW.missionary_id IS NOT DISTINCT FROM OLD.missionary_id
        AND NEW.legal_entity_id IS NOT DISTINCT FROM OLD.legal_entity_id
        AND NEW.payment_account_binding_id IS NOT DISTINCT FROM OLD.payment_account_binding_id
        AND NEW.provider_account_ref IS NOT DISTINCT FROM OLD.provider_account_ref
        AND NEW.livemode IS NOT DISTINCT FROM OLD.livemode
        AND NEW.is_anonymous IS NOT DISTINCT FROM OLD.is_anonymous
        AND NEW.site_id IS NOT DISTINCT FROM OLD.site_id
        AND NEW.entry_surface IS NOT DISTINCT FROM OLD.entry_surface
        AND NEW.source_code_id IS NOT DISTINCT FROM OLD.source_code_id
        AND NEW.unlisted_source_code IS NOT DISTINCT FROM OLD.unlisted_source_code) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_line_intake_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based intake keeps its tenant, amount, currency, target, entity, binding, account, mode, anonymity and attribution.';
    END IF;
    IF (OLD.stripe_payment_intent_id IS NULL
        OR NEW.stripe_payment_intent_id IS NOT DISTINCT FROM OLD.stripe_payment_intent_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_payment_reference_fixed'
        USING ERRCODE = '23514',
              DETAIL = 'A recorded payment reference never changes.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.staged_gifts_generation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_format TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT d.intake_format
      INTO v_format
      FROM public.donations AS d
     WHERE d.id = NEW.donation_id
       AND d.tenant_id = NEW.tenant_id;

    IF (v_format IS NOT NULL
        AND (v_format = 'line_based') = (current_user = 'tenant_guard')
        AND (NEW.intake_format IS NULL OR NEW.intake_format = v_format)) IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_generation_owner'
        USING ERRCODE = '42501',
              DETAIL = pg_catalog.format(
                '%s may stage only the intakes it may see of its own generation (intake format %s, supplied %s).',
                current_user, COALESCE(v_format, 'unseen'), COALESCE(NEW.intake_format, 'none')
              );
    END IF;

    IF v_format = 'legacy_header' AND current_user <> 'postgres' THEN
      RAISE EXCEPTION 'staged_gift_legacy_retired'
        USING ERRCODE = '23514',
              DETAIL = 'The legacy intake is retired: no legacy-format gift is staged.';
    END IF;

    NEW.intake_format := v_format;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF (OLD.intake_format <> 'line_based') IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_line_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A line-based staged gift is never deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.intake_format = OLD.intake_format) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_generation_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A staged gift keeps the format it was created with.';
  END IF;

  IF OLD.intake_format = 'line_based'
     AND (NEW.id IS NOT DISTINCT FROM OLD.id
          AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
          AND NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id
          AND NEW.legal_entity_id IS NOT DISTINCT FROM OLD.legal_entity_id
          AND NEW.amount IS NOT DISTINCT FROM OLD.amount
          AND NEW.currency IS NOT DISTINCT FROM OLD.currency) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_line_sealed'
      USING ERRCODE = '23514',
            DETAIL = 'A line-based staged gift keeps its id, tenant, intake, entity, amount and currency.';
  END IF;

  IF (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_tenant_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A staged gift keeps the organization it was created in.';
  END IF;

  IF (NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id) IS NOT TRUE THEN
    SELECT d.intake_format
      INTO v_format
      FROM public.donations AS d
     WHERE d.id = NEW.donation_id
       AND d.tenant_id = NEW.tenant_id;

    IF (v_format IS NOT NULL
        AND (v_format = 'line_based') = (current_user = 'tenant_guard')
        AND v_format = NEW.intake_format) IS NOT TRUE THEN
      RAISE EXCEPTION 'staged_gift_generation_owner'
        USING ERRCODE = '42501',
              DETAIL = pg_catalog.format(
                '%s may re-point a staged gift only at an intake it may see, of the gift''s organization and format (intake format %s, gift %s).',
                current_user, COALESCE(v_format, 'unseen'), NEW.intake_format
              );
    END IF;

    IF v_format = 'legacy_header' AND current_user <> 'postgres' THEN
      RAISE EXCEPTION 'staged_gift_legacy_retired'
        USING ERRCODE = '23514',
              DETAIL = 'The legacy intake is retired: no staged gift is moved onto a legacy-format gift.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.donation_saga_outbox_kind()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_kind TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_kind := CASE WHEN current_user = 'tenant_guard' THEN 'provider_request' ELSE 'legacy_saga' END;
    IF NEW.kind IS NULL THEN
      NEW.kind := v_kind;
    END IF;
    IF (NEW.kind = v_kind) IS NOT TRUE THEN
      RAISE EXCEPTION 'donation_saga_outbox_kind_mismatch'
        USING ERRCODE = '42501',
              DETAIL = pg_catalog.format('%s may insert only %s rows', current_user, v_kind);
    END IF;
    IF NEW.kind = 'legacy_saga' AND current_user <> 'postgres' THEN
      RAISE EXCEPTION 'donation_saga_outbox_legacy_retired'
        USING ERRCODE = '23514',
              DETAIL = 'The legacy saga is retired: only a provider request is queued.';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.kind = OLD.kind) IS NOT TRUE THEN
    RAISE EXCEPTION 'donation_saga_outbox_kind_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'An outbox row keeps the kind it was created with.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION private.donation_saga_outbox_legacy_frozen()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF current_user <> 'postgres'
     AND (TG_OP <> 'TRUNCATE'
          OR EXISTS (SELECT 1 FROM public.donation_saga_outbox AS o WHERE o.kind = 'legacy_saga')) THEN
    RAISE EXCEPTION 'donation_saga_outbox_legacy_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A legacy saga outbox row is history: no runtime role changes or removes it.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.donation_saga_outbox_legacy_frozen() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER donation_saga_outbox_legacy_frozen
  BEFORE UPDATE OR DELETE ON public.donation_saga_outbox
  FOR EACH ROW
  WHEN (OLD.kind = 'legacy_saga')
  EXECUTE FUNCTION private.donation_saga_outbox_legacy_frozen();

CREATE TRIGGER donation_saga_outbox_legacy_no_truncate
  BEFORE TRUNCATE ON public.donation_saga_outbox
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.donation_saga_outbox_legacy_frozen();

-- 6. The two donor keys, and the outbox's gift, name the organization.
ALTER TABLE public.staged_gifts
  DROP CONSTRAINT staged_gifts_donor_id_fkey,
  ADD CONSTRAINT staged_gifts_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors (tenant_id, id)
    ON DELETE SET NULL (donor_id) NOT VALID;
ALTER TABLE public.staged_gifts VALIDATE CONSTRAINT staged_gifts_donor_id_fkey;

ALTER TABLE public.donation_saga_outbox
  DROP CONSTRAINT donation_saga_outbox_donor_id_fkey,
  ADD CONSTRAINT donation_saga_outbox_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id) REFERENCES public.donors (tenant_id, id)
    ON DELETE RESTRICT NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_donor_id_fkey;

CREATE UNIQUE INDEX donations_tenant_id_id_key ON public.donations (tenant_id, id);

ALTER TABLE public.donation_saga_outbox
  ADD CONSTRAINT donation_saga_outbox_donation_same_tenant_fk
    FOREIGN KEY (tenant_id, donation_id) REFERENCES public.donations (tenant_id, id)
    NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_donation_same_tenant_fk;

-- 7. authenticated reads donations by the manifest's columns.
REVOKE SELECT ON public.donations FROM authenticated;
GRANT SELECT (
  id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status,
  donation_type, payment_method, is_recurring, recurring_interval, notes,
  stripe_payment_intent_id, created_at, updated_at, gift_date, campaign_id,
  pledge_id, processed_at, completed_at, failed_at, error_code, error_message,
  stripe_charge_id, refunded_at, refund_amount, source, stripe_refund_ids,
  intake_format, legal_entity_id, payment_account_binding_id,
  provider_account_ref, livemode, is_anonymous, site_id, entry_surface,
  source_code_id, unlisted_source_code, abandoned_by
) ON public.donations TO authenticated;

-- 8. The raw-event ledger is read-only.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.stripe_raw_events
  FROM anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.stripe_raw_events_sealed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'stripe_raw_events_sealed'
    USING ERRCODE = '23514',
          DETAIL = 'The raw-event ledger is read-only; connected-account events arrive through stripe_connect_events.';
END;
$$;

REVOKE ALL ON FUNCTION private.stripe_raw_events_sealed() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER stripe_raw_events_sealed
  BEFORE INSERT OR UPDATE OR DELETE ON public.stripe_raw_events
  FOR EACH ROW EXECUTE FUNCTION private.stripe_raw_events_sealed();

CREATE TRIGGER stripe_raw_events_no_truncate
  BEFORE TRUNCATE ON public.stripe_raw_events
  FOR EACH STATEMENT EXECUTE FUNCTION private.stripe_raw_events_sealed();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
