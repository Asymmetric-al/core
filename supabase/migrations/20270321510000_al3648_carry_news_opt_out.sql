-- AL-3648. A donor's opt-out from news follows a change of their sign-in e-mail.
--
-- An opt-out is a public.email_suppressions row at the address a donor is mailed
-- at (private.donor_mail_key, 20270319020000): the donor record's own address,
-- else the sign-in address of the one linked login. A finished change of sign-in
-- e-mail moves a donor without a usable address of their own to a new key. The
-- opt-out stayed at the old one, and news would have started again.
--
-- private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)
-- now copies the opt-outs in the transaction that marks the request 'applied'.
-- A declined, refused or repeated finish copies nothing. The copy is
-- private.carry_news_opt_outs(uuid, text, text), new, which only the owner may
-- run:
--
--   * It looks at each organization where the login is the only one linked to a
--     donor whose record has no address a mail can be sent to, and whose mail key
--     is now the new sign-in address. A donor mailed at their own address, a
--     donor with several logins, who is never mailed at one of them, and an
--     organization without a link are not touched.
--   * It copies every 'unsubscribe' row at the old address, with and without a
--     list, with its group_id and source. A row the new address already has
--     stays as it is.
--   * A bounce, a complaint and a manual block are facts about the old mailbox.
--     They are not copied.
--   * The old rows stay, because another record can share that mailbox.
--
-- The finishing function is patched from its definition in the database, and the
-- migration stops if the text it replaces is not there exactly once. Its
-- signature, owner, marks, grants and the locks it takes first do not change.
-- The migration writes no row and sends nothing. The release before this one
-- calls the same function and needs no change.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.carry_news_opt_outs(uuid, text, text)') IS NOT NULL
--   AND pg_catalog.pg_get_functiondef('private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)'::regprocedure)
--     LIKE '%private.carry_news_opt_outs(%';
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270321510000_al3648_carry_news_opt_out.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.carry_news_opt_outs(
  p_user_id UUID,
  p_old_email TEXT,
  p_new_email TEXT
)
RETURNS VOID
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, group_id, source)
  SELECT s.tenant_id, public.mail_suppression_key(p_new_email), s.suppression_type, s.group_id, s.source
    FROM public.email_suppressions AS s
   WHERE s.email = public.mail_suppression_key(p_old_email)
     AND s.suppression_type = 'unsubscribe'
     AND EXISTS (
       SELECT 1
         FROM public.account_links AS l
         JOIN public.donors AS d
           ON d.tenant_id = l.tenant_id
          AND d.party_id = l.party_id
        WHERE l.user_id = p_user_id
          AND l.tenant_id = s.tenant_id
          AND (
            d.email = private.mail_bare_address(d.email)
            AND d.email = pg_catalog.normalize(d.email, 'NFKC')
          ) IS NOT TRUE
          AND private.donor_mail_key(d.tenant_id, d.id) = public.mail_suppression_key(p_new_email)
          AND NOT EXISTS (
            SELECT 1
              FROM public.account_links AS other
             WHERE other.tenant_id = l.tenant_id
               AND other.party_id = l.party_id
               AND other.user_id <> l.user_id
          )
     )
   ORDER BY s.tenant_id, s.group_id
  ON CONFLICT (tenant_id, email, suppression_type, group_id) DO NOTHING
$$;

ALTER FUNCTION private.carry_news_opt_outs(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.carry_news_opt_outs(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.carry_news_opt_outs(UUID, TEXT, TEXT) TO postgres;
COMMENT ON FUNCTION private.carry_news_opt_outs(UUID, TEXT, TEXT) IS
  'Copies the opt-outs from news of the donors a login is linked to from its old sign-in address to its new one, where they are mailed at that address. AL-3648.';

DO $patch$
DECLARE
  v_target CONSTANT REGPROCEDURE := 'private.finish_address_change_request(uuid, uuid, uuid, boolean, timestamptz)';
  v_before CONSTANT TEXT := $old$         finished_at = p_now
   WHERE c.id = v_change.id;
$old$;
  v_after CONSTANT TEXT := $new$         finished_at = p_now
   WHERE c.id = v_change.id;
  IF p_applied THEN
    PERFORM private.carry_news_opt_outs(
      v_change.user_id, v_change.current_email_normalized, v_change.new_email_normalized);
  END IF;
$new$;
  v_definition TEXT := pg_catalog.pg_get_functiondef(v_target);
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_definition, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Expected exactly one "%" in %', v_before, v_target;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_before, v_after);
END
$patch$;

COMMIT;
