-- AL-2671: attach the donor key without rebuilding its index under lock.
-- The portal and payment commands retain their defensive cardinality checks.
-- Down: rollback_20270156010000_donors_party_key.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.donors
  ADD CONSTRAINT donors_tenant_id_party_id_key
  UNIQUE USING INDEX donors_tenant_id_party_id_key;

COMMIT;
