-- N5 part 2, PR 3 (AL-2671): a signed-in gift is never posted to a donor
-- that another login owns at settlement, the config step answers for the
-- login's own held payment on a fund that has closed or been hidden, and a
-- giver who began on an active alias of a Site is sent back to it.
--
-- 1. The config step for a held payment. A login whose gift began on a fund
--    that has since closed or been hidden replays its limit, check, begin and
--    checked_begin steps (20261223060000), but its config step answered
--    target_not_found, so the page holding that payment could not show it.
--    tenant_guard.signed_in_gift now lets config through the closed-fund
--    pass on the same terms: only when the login's own key already began a
--    gift whose first line is that fund. Its config read then asks
--    private.giving_config_for(tenant, targets, source Site, held fund,
--    return host), new here, which admits that one fund whatever its state
--    (never the reserved fee-cover fund) and every other target as before,
--    so another closed or hidden target still answers nothing. The
--    three-argument form now calls it with no held fund and no return host,
--    so the guest config answers exactly as before. The new function is
--    SECURITY DEFINER, owner postgres, empty search path and executable by
--    tenant_guard alone; nothing new is granted to anon or authenticated.
--    tenant_guard.signed_in_gift is changed by two exact text replacements,
--    made as tenant_guard, its owner, under GRANT CREATE ON SCHEMA
--    tenant_guard TO tenant_guard, each required to match once; its
--    signature, owner and grants are unchanged.
--
-- 2. The way back from a signed-in config. The page on Core sends the host
--    of the public page the giver began on, and the guard passes it, as
--    return_host, to the new config read. Its way back is that host when it
--    is an active name of the source Site serving the website, and
--    otherwise, as before, the Site's primary name when that is active, so a
--    giver who began on an alias returns to it. Any other text names no
--    way back of its own: another Site's name, another organization's, a
--    name not yet active or no name all answer as before.
--
-- 3. tenant_guard.money_apply_payment_event: the intake admits a signed-in
--    gift only when private.own_giving_record (20261223060000) finds that
--    settlement will reach the gift's donor through the login, or through
--    the login's own confirmed address on a donor no other login owns.
--    Settlement asked nothing again: a signed-in giver with no Party was
--    matched by address alone (v_via 'email_match'), so a donor that staff
--    linked to another login between the intake and the settlement got the
--    gift. Now, for a gift with an actor, an address match whose donor is by
--    then another login's (its donor row's profile, an account link to its
--    Party, or a worker row on its Party, each naming another user: the
--    owner test of private.own_giving_record) is not used. The staged gift
--    gets no donor, its donor match waits for review (needs_review), the
--    donation names no donor, and the audit row says 'another_login'. Auto
--    post refuses a staged gift with no donor (staged_gift_donor_required),
--    so the gift waits for staff, who relink it; nothing else about the
--    gift changes. Guest gifts, and every signed-in gift whose donor is
--    found through the login or whose address donor no other login owns,
--    settle exactly as before. Two exact text replacements, made as
--    postgres (the function's owner; it is SECURITY INVOKER), each required
--    to match once.
--
-- Earlier migrations that replace a function this file replaces:
-- tenant_guard.money_apply_payment_event is created by 20261126170400 and
-- replaced by 20261127030300, 20261127050000, 20261127060000, 20261129020100,
-- 20261201000100 and 20261206020000, whose definition this file edits.
-- private.giving_config_for(uuid, jsonb, uuid) and tenant_guard.signed_in_gift
-- are created by 20261223060000 and replaced by no migration before this one.
--
-- Between this migration and the deploy, the build before it sends no key
-- and no return host with its config request, so on a closed or hidden fund
-- its config still answers target_not_found and its way back is still the
-- Site's primary name, as before; for guests every config answers as
-- before. It settles through the same
-- function: the settlement change applies to every settlement from the
-- migration on, whichever build began the gift.
--
-- Locks: the new function takes none on a live object; each replacement
-- takes its function's object lock. lock_timeout = '5s' stops a run rather
-- than let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its first statement, the CREATE of a function that then
-- exists, rolling back and changing nothing. This file has committed when
-- this read-only check is true:
--   SELECT pg_catalog.to_regprocedure(
--     'private.giving_config_for(uuid,jsonb,uuid,uuid,text)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261223080000.
--
-- The way back (no rollback file ships; run by hand, only after the build
-- that relies on it is rolled back):
--   1. Under GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard and SET
--      LOCAL ROLE tenant_guard, re-run verbatim, as CREATE OR REPLACE,
--      tenant_guard.signed_in_gift from 20261223060000; then RESET ROLE and
--      REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard.
--   2. As postgres, re-run verbatim, as CREATE OR REPLACE,
--      private.giving_config_for(uuid, jsonb, uuid) from 20261223060000,
--      then DROP FUNCTION private.giving_config_for(uuid, jsonb, uuid, uuid,
--      text).
--   3. As postgres, re-run verbatim the CREATE OR REPLACE of
--      tenant_guard.money_apply_payment_event from 20261206020000.
--   4. SELECT pg_notify('pgrst', 'reload schema');
-- Staged gifts settled with no donor in the meantime stay waiting for staff.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.giving_config_for(
  p_tenant_id UUID,
  p_targets JSONB,
  p_source_site UUID,
  p_held_fund UUID,
  p_return_host TEXT
)
RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH asked AS (
    SELECT e.value
      FROM pg_catalog.jsonb_array_elements(
             CASE
               WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
                    AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
               THEN p_targets
               ELSE '[]'::JSONB
             END
           ) AS e(value)
  ),
  resolved AS (
    SELECT f.legal_entity_id AS entity,
           f.missionary_id AS worker,
           CASE WHEN f.missionary_id IS NULL THEN f.name ELSE NULL END AS fund_name
      FROM asked AS a
      JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
       AND ((f.is_active IS TRUE AND f.public_visibility <> 'hidden') OR f.id = p_held_fund)
       AND NOT f.is_reserved_fee_cover
     WHERE NOT (a.value ? 'missionary_id')
    UNION ALL
    SELECT m.legal_entity_id,
           m.id,
           NULL::TEXT
      FROM asked AS a
      JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
     WHERE NOT (a.value ? 'fund_id')
  ),
  entity AS (
    SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
      FROM resolved AS r
    HAVING pg_catalog.count(*) > 0
       AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
       AND pg_catalog.count(DISTINCT r.entity) = 1
  ),
  way_back AS (
    SELECT d.host
      FROM public.sites AS s
      JOIN public.site_domains AS d
        ON d.tenant_id = s.tenant_id
       AND d.site_id = s.id
       AND (d.host = s.primary_domain OR d.host = p_return_host)
       AND d.state = 'active'
       AND 'website' = ANY (d.surfaces)
     WHERE s.tenant_id = p_tenant_id
       AND s.id = p_source_site
       AND s.status = 'active'
     ORDER BY (d.host = p_return_host) IS TRUE DESC
     LIMIT 1
  )
  SELECT b.provider_account_ref,
         (SELECT w.host FROM way_back AS w LIMIT 1),
         (SELECT CASE
                   WHEN r.worker IS NOT NULL
                   THEN private.worker_published_name(p_tenant_id, r.worker)
                   ELSE r.fund_name
                 END
            FROM resolved AS r
           WHERE (SELECT pg_catalog.count(*) FROM asked) = 1
           LIMIT 1)
    FROM entity
    JOIN public.payment_account_bindings AS b
      ON b.tenant_id = p_tenant_id
     AND b.legal_entity_id = entity.id
     AND b.livemode = false
     AND b.status = 'active';
$$;

REVOKE ALL ON FUNCTION private.giving_config_for(UUID, JSONB, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.giving_config_for(UUID, JSONB, UUID, UUID, TEXT) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.giving_config_for(p_tenant_id UUID, p_targets JSONB, p_source_site UUID)
RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.connected_account_id, c.way_back_host, c.recipient_name
    FROM private.giving_config_for(p_tenant_id, p_targets, p_source_site, NULL::UUID, NULL::TEXT) AS c;
$$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
  v_old CONSTANT text := $old$          IF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$old$;
  v_new CONSTANT text := $new$          IF v_donor_id IS NOT NULL
             AND v_contact.actor_user_id IS NOT NULL
             AND EXISTS (
                   SELECT 1
                     FROM public.donors AS d
                    WHERE d.tenant_id = v_intake.tenant_id
                      AND d.id = v_donor_id
                      AND ((d.profile_id IS NOT NULL AND d.profile_id <> v_contact.actor_user_id)
                           OR EXISTS (
                                SELECT 1
                                  FROM public.account_links AS al
                                 WHERE al.tenant_id = d.tenant_id
                                   AND al.party_id = d.party_id
                                   AND al.user_id <> v_contact.actor_user_id
                              )
                           OR EXISTS (
                                SELECT 1
                                  FROM public.missionaries AS m
                                 WHERE m.tenant_id = d.tenant_id
                                   AND m.party_id = d.party_id
                                   AND m.profile_id IS NOT NULL
                                   AND m.profile_id <> v_contact.actor_user_id
                              ))
                 ) THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'another_login';
          ELSIF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND NOT p.prosecdef
     AND p.proowner = 'postgres'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
  v_old CONSTANT text := $old$        v_attribution_held := pg_catalog.jsonb_path_exists($old$;
  v_new CONSTANT text := $new$        v_attribution_held := v_donor_id IS NULL OR pg_catalog.jsonb_path_exists($new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND NOT p.prosecdef
     AND p.proowner = 'postgres'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)';
  v_old CONSTANT text := $old$(p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE$old$;
  v_new CONSTANT text := $new$(p_step IN ('config', 'limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)';
  v_old CONSTANT text := $old$FROM private.giving_config_for(p_tenant_id, p_request -> 'targets', v_site) AS c;$old$;
  v_new CONSTANT text := $new$FROM private.giving_config_for(
             p_tenant_id, p_request -> 'targets', v_site, CASE WHEN v_live IS NOT TRUE THEN v_fund END,
             p_request ->> 'return_host'
           ) AS c;$new$;
  v_definition text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(p.oid) INTO STRICT v_definition
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_signature
     AND p.prosecdef
     AND p.proowner = 'tenant_guard'::regrole;
  IF (pg_catalog.length(v_definition) - pg_catalog.length(pg_catalog.replace(v_definition, v_old, '')))
     / pg_catalog.length(v_old) <> 1 THEN
    RAISE EXCEPTION 'n5_2_pr3: % does not hold the replaced text exactly once', v_signature;
  END IF;
  EXECUTE pg_catalog.replace(v_definition, v_old, v_new);
END
$replace$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
