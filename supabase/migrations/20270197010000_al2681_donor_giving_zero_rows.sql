-- AL-2681 / AL-2671. Every donor has a row in private.donor_giving from the
-- moment it is created, so a reader never meets a missing key for a donor who
-- has not given.
--
-- One AFTER INSERT statement trigger on public.donors writes, for each new
-- donor with an organization, one ready row at zero in every currency of the
-- organization's legal entities, the currencies the rebuild gives a donor
-- with no gift. The insert ignores a key that already exists and locks only
-- the rows it creates, in (organization, donor, currency) order: no
-- organization or advisory lock is taken, so a donor created during a
-- rebuild or a backfill run is neither blocked nor counted twice. A donor
-- without an organization, or of an organization without a legal entity,
-- gets no row. A currency added to an organization later is filled by
-- running scripts/db/backfill-donor-giving.mjs again, not by a trigger.
--
-- A row at zero never blocks a delete; a row with giving always does. One
-- BEFORE DELETE row trigger on public.donors removes the deleted donor's
-- placeholder rows, those in which every figure is zero and every first and
-- last gift column is empty, whatever ready says. The donor key of
-- private.donor_giving stays ON DELETE RESTRICT and decides the rest: a
-- donor with any figure left still fails donor_giving_donor_fkey, and a
-- donor whose gifts were all taken back is still refused by the posted
-- ledger's own key, posted_gifts_donor_same_tenant_fk, also RESTRICT. Either
-- refusal rolls the statement back, placeholder rows included.
--
-- Both functions are owned by postgres, run as their owner and are closed to
-- every request role. Creating the triggers takes SHARE ROW EXCLUSIVE on
-- public.donors, bounded by a short lock wait. No existing row is written.
--
-- Down drops both triggers and both functions and keeps every row.
-- Down begins
-- BEGIN;
-- SET LOCAL lock_timeout = '2s';
-- SET LOCAL statement_timeout = '30s';
--
-- DROP TRIGGER donors_donor_giving_delete ON public.donors;
-- DROP TRIGGER donors_donor_giving ON public.donors;
-- DROP FUNCTION private.donor_giving_before_donor_delete();
-- DROP FUNCTION private.donor_giving_after_donors();
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.donor_giving_after_donors()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO private.donor_giving (tenant_id, donor_id, currency, ready)
  SELECT DISTINCT n.tenant_id, n.id, le.currency, true
    FROM new_rows AS n
    JOIN public.legal_entities AS le ON le.tenant_id = n.tenant_id
   WHERE n.tenant_id IS NOT NULL
   ORDER BY n.tenant_id, n.id, le.currency
  ON CONFLICT (tenant_id, donor_id, currency) DO NOTHING;

  RETURN NULL;
END $$;
ALTER FUNCTION private.donor_giving_after_donors() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_after_donors()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.donor_giving_before_donor_delete()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1
     FROM private.donor_giving AS g
    WHERE g.tenant_id = OLD.tenant_id AND g.donor_id = OLD.id
    ORDER BY g.currency
      FOR UPDATE;

  DELETE FROM private.donor_giving AS g
   WHERE g.tenant_id = OLD.tenant_id
     AND g.donor_id = OLD.id
     AND g.designated_cents = 0
     AND g.fee_cover_cents = 0
     AND g.gift_count = 0
     AND g.named_designated_cents = 0
     AND g.named_fee_cover_cents = 0
     AND g.named_gift_count = 0
     AND g.last_gift_date IS NULL
     AND g.last_gift_id IS NULL
     AND g.last_designated_cents IS NULL
     AND g.last_fee_cover_cents IS NULL
     AND g.named_last_gift_date IS NULL
     AND g.named_last_gift_id IS NULL
     AND g.named_last_designated_cents IS NULL
     AND g.named_last_fee_cover_cents IS NULL;

  RETURN OLD;
END $$;
ALTER FUNCTION private.donor_giving_before_donor_delete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.donor_giving_before_donor_delete()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER donors_donor_giving
  AFTER INSERT ON public.donors
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.donor_giving_after_donors();

CREATE TRIGGER donors_donor_giving_delete
  BEFORE DELETE ON public.donors
  FOR EACH ROW EXECUTE FUNCTION private.donor_giving_before_donor_delete();

COMMIT;
