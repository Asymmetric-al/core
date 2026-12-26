-- AL-561, with the staff part of AL-560: staff see in a person's CRM record which
-- messages Core recorded for that person, and what became of each.
--
-- public.staff_person_communications (new, SECURITY DEFINER, owner postgres,
-- empty search_path, EXECUTE for authenticated only) is the one reader of
-- public.communication_events. No request role gains a right on the tables.
-- The caller must be active staff who hold admin.crm.manage, else 42501. The
-- organization comes from the request's assignment, never from an argument.
-- Another organization's person gives no rows, like one who does not exist.
--
-- It answers with kind, channel, occurred_at, outcome, stop_reason and
-- complained, newest first. It never returns an id, an address, a subject, the
-- consent snapshot or the stored reason.
--
--   - Only rows of the person's own Party. A row that names a login or a support
--     conversation is never matched to a person, by address or otherwise.
--   - Only the four kinds listed below. Any other kind gives no row until its
--     first writer adds it here and gives it a title.
--   - A caller who may not see an anonymous giver gets no line that would name
--     one. A receipt or updated receipt is shown only when its gift is known and
--     not anonymous: without the relation, the staged gift or the donation it is
--     left out. A correction notice names no gift, so it is left out when any
--     gift of this person is anonymous, the rule of public.staff_donor_activities.
--     Lines are left out before the limit is applied, and nothing says so.
--
-- private.staff_communication_outcome (new, IMMUTABLE, EXECUTE for no API role)
-- words what became of a message. A contradiction comes first, because such a
-- row is neither delivered nor failed. Then a refusal by Core, then the stored
-- status. The mail service is named only when the snapshot proves that Core had
-- allowed the mail. Without that proof a suppressed mail is only 'stopped'. The
-- reason Core stopped a mail is read from snapshot_version 1 only. Account mail
-- gives no reason. The gate checks only the do-not-send list for it, and the
-- address it checked is the login's or a newly typed one, which may not be the
-- one on this record.
--
-- communication_timeline_staff is the derived record type of this answer: 40
-- baseline rows in public.field_policies. Six fields are visible to Mission
-- Control. Nothing is visible elsewhere, and nothing is editable or exportable.
--
-- Expand only: two new functions and new policy rows. No table, index, policy,
-- existing function, grant or stored message changes.
--
-- Locks: ROW EXCLUSIVE on field_policies. The reader locks no row.
--
-- Recovery.
--   Where a second run fails: CREATE FUNCTION private.staff_communication_outcome
--   (42723, function already exists with same argument types).
--   Read-only check, true only once this file has committed:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.staff_person_communications(uuid,integer)') IS NOT NULL
--    AND (SELECT count(*) FROM public.field_policies
--          WHERE record_type = 'communication_timeline_staff' AND tenant_id IS NULL) = 40
--     AS committed;
-- Check ends
--   Version: 20270357366150.
--
-- Down: rollback_20270357366150_al561_staff_person_communications.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.staff_communication_outcome(
  p_kind text,
  p_status text,
  p_conflict text,
  p_snapshot jsonb
)
RETURNS TABLE(outcome text, stop_reason text)
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $function$
  SELECT CASE
           WHEN p_conflict IS NOT NULL THEN 'conflict'
           WHEN s.stopped THEN 'stopped_by_core'
           WHEN p_status = 'suppressed' AND p_snapshot -> 'allowed' = 'true'::jsonb
             THEN 'stopped_by_mail_service'
           WHEN p_status = 'suppressed' THEN 'stopped'
           WHEN p_status IN ('queued', 'sent', 'delayed', 'delivered', 'bounced', 'failed', 'not_sent')
             THEN p_status
           ELSE 'unknown'
         END,
         CASE
           WHEN p_conflict IS NULL
            AND s.stopped
            AND p_kind <> 'account_access'
            AND p_snapshot -> 'snapshot_version' = '1'::jsonb
            AND p_snapshot ->> 'reason' IN ('do_not_contact', 'do_not_email', 'suppressed')
             THEN p_snapshot ->> 'reason'
         END
    FROM (SELECT COALESCE(p_snapshot -> 'allowed' = 'false'::jsonb, FALSE) AS stopped) AS s;
$function$;

ALTER FUNCTION private.staff_communication_outcome(text, text, text, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.staff_communication_outcome(text, text, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION public.staff_person_communications(p_donor_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE(
  kind text,
  channel text,
  occurred_at timestamptz,
  outcome text,
  stop_reason text,
  complained boolean
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $function$
DECLARE
  v_tenant uuid;
  v_party uuid;
  v_sees_givers boolean;
BEGIN
  SELECT s.out_tenant_id INTO v_tenant FROM private.require_caller_staff_scope() AS s;

  IF authz.assignment_holds('admin.crm.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Forbidden: requires admin.crm.manage'
      USING ERRCODE = '42501';
  END IF;

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100.'
      USING ERRCODE = '22023';
  END IF;

  SELECT d.party_id
    INTO v_party
    FROM public.donors AS d
   WHERE d.tenant_id = v_tenant
     AND d.id = p_donor_id;

  IF v_party IS NULL THEN
    RETURN;
  END IF;

  v_sees_givers := private.staff_sees_anonymous_giver() IS TRUE;

  RETURN QUERY
  WITH shown AS MATERIALIZED (
    SELECT e.id, e.kind, e.channel, e.occurred_at, e.status, e.delivery_conflict,
           e.consent_snapshot, e.complained_at
      FROM public.communication_events AS e
     WHERE e.tenant_id = v_tenant
       AND e.recipient_party_id = v_party
       AND e.kind IN ('receipt', 'updated_receipt', 'correction_notice', 'account_access')
       AND CASE
             WHEN v_sees_givers OR e.kind = 'account_access' THEN TRUE
             WHEN e.kind = 'correction_notice' THEN NOT (
               SELECT EXISTS (
                 SELECT 1
                   FROM public.donations AS d
                  WHERE d.tenant_id = v_tenant
                    AND d.donor_id = p_donor_id
                    AND private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous)
               ) OR EXISTS (
                 SELECT 1
                   FROM public.posted_gifts AS g
                   JOIN private.posted_gift_revision_state AS r
                     ON r.tenant_id = g.tenant_id
                    AND r.posted_gift_id = g.id
                  WHERE g.tenant_id = v_tenant
                    AND g.donor_id = p_donor_id
                    AND r.is_anonymous
               )
             )
             ELSE COALESCE((
               SELECT pg_catalog.bool_and(
                        d.id IS NOT NULL
                        AND NOT private.contribution_is_anonymous(v_tenant, d.id, d.is_anonymous)
                      )
                 FROM public.communication_event_relations AS l
                 LEFT JOIN public.staged_gifts AS s
                   ON s.tenant_id = v_tenant
                  AND s.id = l.related_id
                 LEFT JOIN public.donations AS d
                   ON d.tenant_id = v_tenant
                  AND d.id = s.donation_id
                WHERE l.tenant_id = v_tenant
                  AND l.event_id = e.id
                  AND l.related_type = 'gift'
             ), FALSE)
           END
     ORDER BY e.occurred_at DESC, e.id DESC
     LIMIT p_limit
  )
  SELECT m.kind, m.channel, m.occurred_at, o.outcome, o.stop_reason, m.complained_at IS NOT NULL
    FROM shown AS m
    CROSS JOIN LATERAL private.staff_communication_outcome(
      m.kind, m.status, m.delivery_conflict, m.consent_snapshot
    ) AS o
   ORDER BY m.occurred_at DESC, m.id DESC;
END;
$function$;

ALTER FUNCTION public.staff_person_communications(uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_person_communications(uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_person_communications(uuid, integer) TO authenticated;

COMMENT ON FUNCTION public.staff_person_communications(uuid, integer) IS
  'The messages Core recorded for one person, newest first: kind, channel, time, what became of it and why Core stopped it. Leaves out what would name an anonymous giver to a caller who may not see one.';

INSERT INTO public.field_policies
  (record_type, field_key, surface, tenant_id, visible, editable, exportable, sensitivity_category)
SELECT 'communication_timeline_staff', f.field_key, s.surface, NULL,
       f.shown AND s.surface = 'mission_control', FALSE, FALSE,
       f.category::public.field_sensitivity_category
  FROM (VALUES
    ('id', 'internal', FALSE),
    ('tenant_id', 'internal', FALSE),
    ('kind', 'internal', TRUE),
    ('channel', 'internal', TRUE),
    ('occurred_at', 'care', TRUE),
    ('outcome', 'care', TRUE),
    ('stop_reason', 'internal', TRUE),
    ('complained', 'internal', TRUE)
  ) AS f(field_key, category, shown)
 CROSS JOIN (VALUES ('mission_control'), ('donor'), ('missionary'), ('public'), ('export')) AS s(surface);

NOTIFY pgrst, 'reload schema';
COMMIT;
