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
--    any state, whose gift belongs to another organization.
-- 2. The catch-up of account links (#2835 gate 3), the SQL of
--    20261126200000 with the coordinator's rules of 2 December: a confirmed
--    login that is not deleted, whose donor or worker rows name exactly one
--    Party in an organization, is linked to it, unless the login already has
--    a link there, the Party already has a linked login, or another login
--    would be linked to the same Party in this run; each link writes one
--    audit row (account_link_catch_up) that names this migration.
-- 3. The legacy saga's functions, donor_portal_lifetime and the three-
--    argument replace_staged_gift_allocations are dropped (no caller in
--    release 10). The four-argument replace_staged_gift_allocations,
--    donor_portal_login_lifetime, donor_party_for_insert and the anonymous
--    checkout_giving_config stay.
-- 4. No role but postgres inserts a legacy_header intake or staged gift or a
--    legacy_saga outbox row (23514), whether it names the format or leaves
--    it to the default, or moves a staged gift onto a legacy_header intake
--    it did not point at (23514); a row's format never changes (as before);
--    existing rows are not touched.
-- 5. staged_gifts_donor_id_fkey and donation_saga_outbox_donor_id_fkey become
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
-- 6. authenticated reads public.donations only by the columns the field
--    manifest lists (docs/security/field-policies/manifest.json; at this
--    file all forty), so a column added later is not readable until the
--    manifest names it.
-- 7. public.stripe_raw_events is read-only: INSERT, UPDATE, DELETE and
--    TRUNCATE are revoked from anon, authenticated, service_role and
--    tenant_guard by name, and an origin-mode trigger refuses every write
--    (23514). Its two readers select only.
--
-- Locks, all held to COMMIT, every table locked first, once, in the live
-- writers' order (the outbox before donations, docs/security/tenant-guard.md)
-- and in the strongest mode this file needs for it, so nothing is upgraded
-- later: public.donation_saga_outbox (ACCESS EXCLUSIVE), public.donations (SHARE ROW EXCLUSIVE),
-- public.staged_gifts (ACCESS EXCLUSIVE), public.donors (ACCESS EXCLUSIVE, as
-- replacing the two donor keys drops their triggers on it),
-- public.account_links (ROW EXCLUSIVE), public.audit_logs (ROW EXCLUSIVE),
-- public.stripe_raw_events (SHARE ROW EXCLUSIVE), public.tenants (ROW SHARE),
-- public.parties (ROW SHARE), public.missionaries (ACCESS SHARE),
-- public.profiles (ACCESS SHARE), auth.users (ROW SHARE). A writer that holds
-- an outbox row and then writes its intake waits for this file or finishes
-- before it; neither is ended as a deadlock. lock_timeout stops a run rather
-- than queue it behind live traffic. Sizes: the gates and the catch-up read
-- whole tables; the keys are added NOT VALID and validated; the unique index
-- on donations is built under the held lock.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first DROP FUNCTION (42883, function
-- public.begin_donation_saga(...) does not exist), rolling back and changing
-- nothing. This file has committed when this read-only check is true (false,
-- never an error, before it has):
--   SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = 'stripe_raw_events_sealed' AND tgrelid = pg_catalog.to_regclass('public.stripe_raw_events'))
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261201030000.
--
-- Down, an operator's last resort, only after the build of the release
-- before is back and only while this is the newest migration applied (the
-- catch-up's links stay):
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version > '20261201030000') THEN
--       RAISE EXCEPTION 'wp8b_contract_down_refused'
--         USING DETAIL = 'A later migration is applied; roll that back first.';
--     END IF;
--   END $$;
--   DROP TRIGGER stripe_raw_events_sealed ON public.stripe_raw_events;
--   DROP TRIGGER stripe_raw_events_no_truncate ON public.stripe_raw_events;
--   DROP FUNCTION private.stripe_raw_events_sealed();
--   GRANT INSERT, UPDATE, DELETE ON public.stripe_raw_events TO service_role;
--   REVOKE SELECT ON public.donations FROM authenticated;
--   GRANT SELECT ON public.donations TO authenticated;
--   ALTER TABLE public.staged_gifts DROP CONSTRAINT staged_gifts_donor_id_fkey,
--     ADD CONSTRAINT staged_gifts_donor_id_fkey FOREIGN KEY (donor_id) REFERENCES public.donors (id) ON DELETE SET NULL;
--   ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_donor_id_fkey,
--     ADD CONSTRAINT donation_saga_outbox_donor_id_fkey FOREIGN KEY (donor_id) REFERENCES public.donors (id) ON DELETE CASCADE;
--   re-run, verbatim, the CREATE OR REPLACE of private.donations_intake_generation
--     from 20261127050100, of private.staged_gifts_generation from 20261126170200
--     and of private.donation_saga_outbox_kind from 20261126020100;
--   re-run, verbatim, with their grants to service_role, the newest CREATE of each
--     dropped function: begin_donation_saga and atomic_create_donation_with_audit
--     from 20261127060000; claim_donation_saga_event, claim_due_donation_saga_events,
--     complete_donation_saga_event and the six-argument record_donation_saga_failure
--     from 20260223170000; the seven-argument record_donation_saga_failure from
--     20260226100000; claim_donation_saga_event_with_fee_quote from 20261001053404;
--     the three stripe_raw_event functions from 20260512190000; the three-argument
--     replace_staged_gift_allocations from 20261127030400; donor_portal_lifetime
--     from 20261127050000;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.donation_saga_outbox IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.donations IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.staged_gifts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.donors IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.account_links IN ROW EXCLUSIVE MODE;
LOCK TABLE public.audit_logs IN ROW EXCLUSIVE MODE;
LOCK TABLE public.stripe_raw_events IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.tenants IN ROW SHARE MODE;
LOCK TABLE public.parties IN ROW SHARE MODE;
LOCK TABLE public.missionaries IN ACCESS SHARE MODE;
LOCK TABLE public.profiles IN ACCESS SHARE MODE;
LOCK TABLE auth.users IN ROW SHARE MODE;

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

-- 3. The drops.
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

-- 4. No role but postgres writes a legacy-format row.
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

-- 5. The two donor keys, and the outbox's gift, name the organization.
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

-- 6. authenticated reads donations by the manifest's columns.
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

-- 7. The raw-event ledger is read-only.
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
