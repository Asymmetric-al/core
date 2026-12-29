-- AL-2671 FR-114 (AL-2686 WP13): list an organization's donors whose address holds
-- anything but plain characters (U+0021 to U+007E), without reading every donor.
-- private.import_address_confirmed, in the next file, asks for them each time a donor
-- from a confirmed import claims their record: two different addresses that are the same
-- once cleaned are possible only when one of them is in this index. Few addresses are,
-- so it stays small. A reader's condition has to imply this index's condition. Built
-- without blocking writes to donors; the drop first clears an invalid index that an
-- interrupted build left, so a fresh dispatch builds it again (docs/ops/release-job.md,
-- step Migrate). Never mark this version applied while the index has indisvalid = false.
-- Down: rollback_20270357366697_al2671_non_ascii_donor_address_index.sql

DROP INDEX CONCURRENTLY IF EXISTS public.donors_non_ascii_address_idx;
CREATE INDEX CONCURRENTLY donors_non_ascii_address_idx
  ON public.donors
  (tenant_id)
  WHERE email_normalized ~ '[^\u0021-\u007E]';
