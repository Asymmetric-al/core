-- AL-2350: an opt-out from one email list stays with that list.
--
-- EXPAND-EXCEPTION: idx_email_suppressions_tenant_email_type is the conflict target of one writer, public.mail_delivery_apply_event. This transaction builds the index that replaces it and moves that writer to it before the drop, so no committed state has the writer without its index. No application code writes this table. issue=AL-2350
--
-- public.email_suppressions held one row per address and kind, so an address
-- that left one list could not also leave a second one, or all marketing. The
-- unique rule now counts the list (group_id) too. A row with no list still
-- counts once per address and kind: NULLS NOT DISTINCT makes two rows with no
-- list equal, as they were.
--
-- What changes, in this one transaction:
--   1. The key on group_id also carries the organization, so an opt-out can
--      only name a list of its own organization. It keeps its name.
--   2. The new unique index is built, the functions below move to it, and
--      the old index is dropped.
--   3. public.mail_delivery_apply_event, the only writer, names the new
--      index's columns in ON CONFLICT. It writes no list, so it still
--      records one bounce, one complaint and one provider block per address.
--   4. private.mail_addresses_scrub and private.mail_suppressions_normalize
--      merge two rows of one address only when their list is also the same.
--      Before, they would have deleted the opt-out from a second list.
--   5. private.member_invitation_handoff_allowed and
--      public.staff_receipt_delivery_states(uuid[], boolean) refuse an address
--      with more rows than the consent gate reads. That limit rises from 50
--      to 150 with the gate's, because one address can now hold a row per
--      list, and leaving many lists must not stop a receipt or an invitation.
--      An address with more than 150 rows gets no mail at all, receipts and
--      sign-in mail included, as it did above 50.
-- Each function is patched from its definition in the database, and the
-- migration stops if the line it replaces is not there exactly once. Owner,
-- marks and grants do not change.
--
-- No row is written or rewritten, and nothing here sends mail. An opt-out
-- with no list keeps stopping all marketing. Deleting a list still clears
-- group_id on its opt-outs, which then stop all marketing; the delete is
-- refused while an address on that list already holds an opt-out with no
-- list. No release has ever written group_id.
--
-- What the running build does. The consent gate of the release before this
-- one stops marketing for every opt-out, list or no list, so it is stricter
-- until the new one is live, never looser. A provider event that is being
-- recorded while this commits can fail once with 42P10 (no matching index).
-- Its transaction rolls back and the provider sends the event again.
--
-- Locks: ACCESS EXCLUSIVE on public.email_suppressions and
-- public.email_suppression_groups until commit, while two indexes are built
-- and the key is checked. Both tables are small: one row per blocked address,
-- and one per list. lock_timeout = '5s' stops rather than queue behind
-- traffic, and nothing has changed then.
--
-- If a row names a list of another organization, the new key fails with
-- 23503 and nothing changes. Set that row's group_id to NULL, which keeps it
-- stopping all marketing, and run the migration again.
--
-- Recovery. This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('public.idx_email_suppressions_tenant_email_type_group') IS NOT NULL
--    AND pg_catalog.to_regclass('public.idx_email_suppressions_tenant_email_type') IS NULL AS committed;
-- Check ends
-- If the migration committed but its ledger row is missing, follow
-- docs/ops/release-job.md with this check and version 20270268100000.
--
-- Down: rollback_20270268100000_al2350_list_opt_out_scope.sql restores the
-- old index, key and function bodies. It stops with 23505 and changes nothing
-- while one address holds two opt-outs of one kind.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_suppression_groups
  ADD CONSTRAINT email_suppression_groups_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE public.email_suppressions
  DROP CONSTRAINT email_suppressions_group_id_fkey,
  ADD CONSTRAINT email_suppressions_group_id_fkey
    FOREIGN KEY (tenant_id, group_id)
    REFERENCES public.email_suppression_groups (tenant_id, id)
    ON DELETE SET NULL (group_id);

CREATE UNIQUE INDEX idx_email_suppressions_tenant_email_type_group
  ON public.email_suppressions (tenant_id, email, suppression_type, group_id)
  NULLS NOT DISTINCT;

DO $patch$
DECLARE
  v_edit RECORD;
  v_definition TEXT;
BEGIN
  FOR v_edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        (1, 'public.mail_delivery_apply_event(jsonb)',
         'ON CONFLICT (tenant_id, email, suppression_type) DO NOTHING',
         'ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING'),
        (2, 'private.mail_addresses_scrub(integer, integer)',
         'SELECT s.id, s.tenant_id, s.email, s.suppression_type',
         'SELECT s.id, s.tenant_id, s.email, s.suppression_type, s.group_id'),
        (3, 'private.mail_addresses_scrub(integer, integer)',
         'AND o.suppression_type = v_suppression.suppression_type',
         'AND o.suppression_type = v_suppression.suppression_type AND o.group_id IS NOT DISTINCT FROM v_suppression.group_id'),
        (4, 'private.mail_suppressions_normalize()',
         'SELECT s.id, s.tenant_id, s.suppression_type, k.key',
         'SELECT s.id, s.tenant_id, s.suppression_type, s.group_id, k.key'),
        (5, 'private.mail_suppressions_normalize()',
         'AND s.suppression_type = v_row.suppression_type',
         'AND s.suppression_type = v_row.suppression_type AND s.group_id IS NOT DISTINCT FROM v_row.group_id'),
        (6, 'private.member_invitation_handoff_allowed(uuid, text)',
         'HAVING count(*)>50 OR',
         'HAVING count(*)>150 OR'),
        (7, 'public.staff_receipt_delivery_states(uuid[], boolean)',
         'HAVING pg_catalog.count(*) > 50 OR',
         'HAVING pg_catalog.count(*) > 150 OR')
      ) AS e(step, target, before, after)
     ORDER BY e.step
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(v_edit.target::REGPROCEDURE);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_edit.before)) <> 2 THEN
      RAISE EXCEPTION 'Expected exactly one "%" in %', v_edit.before, v_edit.target;
    END IF;
    EXECUTE pg_catalog.replace(v_definition, v_edit.before, v_edit.after);
  END LOOP;
END
$patch$;

DROP INDEX public.idx_email_suppressions_tenant_email_type;

COMMIT;
