-- AL-2681 / AL-2671. A bulk receipt resend that staff confirmed as another
-- copy of a receipt already sent now queues that copy with the sent delivery
-- as its parent, as the single receipt resend does. Before this, the bulk
-- command queued every item with no parent: the mail path then found the
-- sent delivery under the gift's ordinary receipt key, reused it, and sent
-- nothing, while the batch counted the item as queued.
--
-- An item of public.request_receipt_resends may now carry "copy": true. The
-- command stores it in the item's payload, compares it on a retry of the same
-- confirmation (another choice for a known key is refused as
-- contribution_batch_key_reused, 23505), and for a copy item passes the
-- gift's newest receipt delivery, read by the new
-- private.receipt_copy_parent, to private.queue_receipt_resend, which checks
-- it as it checks the single resend's parent (same organization, gift and
-- donor; a pending parent answers in progress; a bounced, unresolved or
-- corrected parent is refused) and freezes it in the dispatch request's
-- context. A replay of the same confirmation returns the stored items and
-- queues nothing again. An item without "copy", or with "copy": false, takes
-- the path it took before and stays parentless; "copy" of any other type is
-- refused as contribution_batch_items_invalid (22023).
--
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2681
--
-- New: private.receipt_copy_parent(uuid, uuid), SECURITY INVOKER, EXECUTE
-- for tenant_guard only. Patched by text, each target proved to occur
-- exactly once: tenant_guard.request_receipt_resends. No function is
-- replaced whole and every mark (volatility, PARALLEL, SECURITY, search
-- path, owner, grants) stays as the catalog has it. No row changes.
--
-- Locks: CREATE FUNCTION, CREATE OR REPLACE FUNCTION and the grants take no
-- lock on any table; the patched command takes the same row locks in the
-- same order as before, and the helper only reads email_send_logs rows of
-- one gift under the command's tenant context.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('private.receipt_copy_parent(uuid,uuid)') IS NOT NULL
--    AND pg_catalog.pg_get_functiondef('tenant_guard.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)'::regprocedure) LIKE '%private.receipt_copy_parent%';
-- Check ends
-- Expected: true.
--
-- Down begins
--   -- No statement. The previous release never sends a "copy" key, and an
--   -- item without one takes the unchanged path, so the patched command
--   -- serves it as before; the helper is called only for a copy item.
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.receipt_copy_parent(
  p_tenant_id uuid,
  p_staged_gift_id uuid
)
RETURNS uuid
LANGUAGE sql
STABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.id
    FROM public.email_send_logs AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.staged_gift_id = p_staged_gift_id
     AND l.purpose IN ('receipt', 'updated_receipt')
   ORDER BY l.requested_at DESC, l.id DESC
   LIMIT 1;
$$;

ALTER FUNCTION private.receipt_copy_parent(uuid, uuid) OWNER TO postgres;

REVOKE ALL ON FUNCTION private.receipt_copy_parent(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION private.receipt_copy_parent(uuid, uuid)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.request_receipt_resends(uuid,text,jsonb,text,text,jsonb,jsonb,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$      OR ((t.elem ->> 'staged_gift_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE;
$old$,
    $old$             'staged_gift_id', (t.elem ->> 'staged_gift_id')::UUID::TEXT
           )
$old$,
    $old$               'staged_gift_id', COALESCE(bi.staged_gift_id::TEXT, NULLIF(bi.payload ->> 'stagedGiftId', ''))
             )
$old$,
    $old$             (t.elem ->> 'staged_gift_id')::UUID AS staged_gift_id
$old$,
    $old$        pg_catalog.jsonb_build_object('stagedGiftId', v_req_staged_gift_id::TEXT),
$old$,
    $old$ AS req_staged_gift_id
$old$,
    $old$        v_item.req_staged_gift_id,
        NULL,
        v_item_key,
$old$
  ];
  revised text[] := ARRAY[
    $new$      OR ((t.elem ->> 'staged_gift_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE
      OR ((t.elem -> 'copy') IS NOT NULL
          AND pg_catalog.jsonb_typeof(t.elem -> 'copy') <> 'boolean');
$new$,
    $new$             'staged_gift_id', (t.elem ->> 'staged_gift_id')::UUID::TEXT
           ) || CASE WHEN (t.elem -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END
$new$,
    $new$               'staged_gift_id', COALESCE(bi.staged_gift_id::TEXT, NULLIF(bi.payload ->> 'stagedGiftId', ''))
             ) || CASE WHEN (bi.payload -> 'copy') = 'true'::JSONB THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END
$new$,
    $new$             (t.elem ->> 'staged_gift_id')::UUID AS staged_gift_id,
             COALESCE((t.elem -> 'copy') = 'true'::JSONB, FALSE) AS is_copy
$new$,
    $new$        pg_catalog.jsonb_build_object('stagedGiftId', v_req_staged_gift_id::TEXT)
          || CASE WHEN v_elem.is_copy THEN '{"copy": true}'::JSONB ELSE '{}'::JSONB END,
$new$,
    $new$ AS req_staged_gift_id,
           COALESCE((bi.payload -> 'copy') = 'true'::JSONB, FALSE) AS is_copy
$new$,
    $new$        v_item.req_staged_gift_id,
        CASE WHEN v_item.is_copy
             THEN private.receipt_copy_parent(v_ctx.tenant_id, v_item.req_staged_gift_id)
        END,
        v_item_key,
$new$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
