-- Rollback of 20270268125000_al2350_list_opt_out_scope.sql.
--
-- Restores the unique rule of one row per address and kind, the key on
-- group_id alone, and the five function bodies, with their owner, marks and
-- grants unchanged. No row is written.
--
-- The old rule cannot hold two opt-outs of one address. While an address has
-- them, the first statement fails with 23505 and nothing changes. Do not
-- delete opt-outs to get past it: a person asked for each one. Leave the
-- schema as it is and roll back the application alone; the release before
-- this one stops marketing for every opt-out, so it is stricter, not looser.
-- The earlier release sends nothing, receipts and sign-in mail included, to
-- an address with more than 50 rows; check for such addresses first.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE UNIQUE INDEX idx_email_suppressions_tenant_email_type
  ON public.email_suppressions (tenant_id, email, suppression_type);

DO $patch$
DECLARE
  v_edit RECORD;
  v_definition TEXT;
BEGIN
  FOR v_edit IN
    SELECT e.target, e.before, e.after
      FROM (VALUES
        (1, 'public.mail_delivery_apply_event(jsonb)',
         'ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING',
         'ON CONFLICT (tenant_id, email, suppression_type) DO NOTHING'),
        (2, 'private.mail_addresses_scrub(integer, integer)',
         'SELECT s.id, s.tenant_id, s.email, s.suppression_type, s.group_id',
         'SELECT s.id, s.tenant_id, s.email, s.suppression_type'),
        (3, 'private.mail_addresses_scrub(integer, integer)',
         'AND o.suppression_type = v_suppression.suppression_type AND o.group_id IS NOT DISTINCT FROM v_suppression.group_id',
         'AND o.suppression_type = v_suppression.suppression_type'),
        (4, 'private.mail_suppressions_normalize()',
         'SELECT s.id, s.tenant_id, s.suppression_type, s.group_id, k.key',
         'SELECT s.id, s.tenant_id, s.suppression_type, k.key'),
        (5, 'private.mail_suppressions_normalize()',
         'AND s.suppression_type = v_row.suppression_type AND s.group_id IS NOT DISTINCT FROM v_row.group_id',
         'AND s.suppression_type = v_row.suppression_type'),
        (6, 'private.member_invitation_handoff_allowed(uuid, text)',
         'HAVING count(*)>150 OR',
         'HAVING count(*)>50 OR'),
        (7, 'public.staff_receipt_delivery_states(uuid[], boolean)',
         'HAVING pg_catalog.count(*) > 150 OR',
         'HAVING pg_catalog.count(*) > 50 OR')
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

DROP INDEX public.idx_email_suppressions_tenant_email_type_group;

ALTER TABLE public.email_suppressions
  DROP CONSTRAINT email_suppressions_group_id_fkey,
  ADD CONSTRAINT email_suppressions_group_id_fkey
    FOREIGN KEY (group_id)
    REFERENCES public.email_suppression_groups (id)
    ON DELETE SET NULL;

ALTER TABLE public.email_suppression_groups
  DROP CONSTRAINT email_suppression_groups_tenant_id_id_key;

COMMIT;
