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
--    while guest config uses its admitted website host for the Site return.
--    The new function is
--    SECURITY DEFINER, owner postgres, empty search path and executable by
--    tenant_guard alone; nothing new is granted to anon or authenticated.
--    tenant_guard.signed_in_gift is changed by exact text replacements,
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
--    The claim-proof migration refuses settlement if another login now owns
--    the donor matched by address. This migration preserves the successful
--    payment and leaves attribution to staff. For a confirmed actor, it
--    checks the matched donor's profile, the account link to the donor's
--    Party, and the worker row on that Party under lock. If any names
--    another login, the staged gift
--    gets no donor, its donor match waits for review (needs_review), the
--    donation names no donor, and the audit row says 'another_login'. Auto
--    post refuses a staged gift with no donor (staged_gift_donor_required),
--    so the gift waits for staff, who relink it; nothing else about the
--    gift changes. Guest gifts, and every signed-in gift whose donor is
--    found through the login, settle as before, as does a gift whose login
--    has no confirmed address: it matches on the typed address, as a
--    guest's does. The address fallback checks
--    the current confirmed Auth address and locks the candidate Party before
--    reading ownership again. Two exact text replacements, made as
--    postgres (the function's owner; it is SECURITY INVOKER), each required
--    to match once.
--
-- Earlier migrations that replace a function this file replaces:
-- tenant_guard.money_apply_payment_event is created by 20261126170400 and
-- replaced by 20261127030300, 20261127050000,
-- 20261201000100, 20261206020000 and 20261226010000 (claim proof).
-- 20261223060000 supplies private.giving_config_for(uuid, jsonb, uuid);
-- 20261226010000 also replaces tenant_guard.signed_in_gift.
--
-- Between this migration and the deploy, the build before it sends no key
-- and no return host with its config request, so on a closed or hidden fund
-- its config still answers target_not_found and its way back is still the
-- Site's primary name. A guest without a source Site receives no return host.
-- The earlier build settles through the same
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
-- 20270104010000.
--
-- After rolling back the donor build, run the inline Down at the end of this file.
-- Gifts already staged without a donor stay in staff review.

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
PARALLEL UNSAFE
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
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.connected_account_id, c.way_back_host, c.recipient_name
    FROM private.giving_config_for(p_tenant_id, p_targets, p_source_site, NULL::UUID, NULL::TEXT) AS c;
$$;

CREATE OR REPLACE FUNCTION public.checkout_giving_config(
  p_host TEXT,
  p_targets JSONB,
  p_surface TEXT,
  p_source_site UUID
)
RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.connected_account_id, c.way_back_host, c.recipient_name
    FROM public.site_domains AS d
    JOIN public.tenants AS t
      ON t.id = d.tenant_id
     AND t.status = 'active'
    JOIN public.sites AS s
      ON s.tenant_id = d.tenant_id
     AND s.id = d.site_id
     AND s.status = 'active'
   CROSS JOIN LATERAL private.giving_config_for(d.tenant_id, p_targets, p_source_site, NULL::uuid, d.host) AS c
   WHERE d.host = CASE
           WHEN pg_catalog.octet_length(p_host) <= 300
           THEN pg_catalog.lower(pg_catalog.regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''))
         END
     AND d.state = 'active'
     AND p_surface = 'website'
     AND 'website' = ANY (d.surfaces);
$$;

DO $replace$
DECLARE
  v_signature CONSTANT regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
  v_old CONSTANT text := $old$          IF v_donor_id IS NOT NULL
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
                             WHERE al.tenant_id = v_intake.tenant_id
                               AND al.party_id = d.party_id
                               AND al.user_id <> v_contact.actor_user_id
                          )
                       OR EXISTS (
                            SELECT 1
                              FROM public.missionaries AS m
                             WHERE m.tenant_id = v_intake.tenant_id
                               AND m.party_id = d.party_id
                               AND m.profile_id IS NOT NULL
                               AND m.profile_id <> v_contact.actor_user_id
                          ))
             ) THEN
            RAISE EXCEPTION 'giver_record_taken'
              USING ERRCODE = '21000',
                    DETAIL = 'A signed-in gift''s address names a giving record another login holds.';
          END IF;

          IF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';$old$;
  v_new CONSTANT text := $new$          IF v_donor_id IS NOT NULL AND v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN
            -- Invitation writers take the Party before updating any ownership row.
            PERFORM 1 FROM public.parties AS p
              JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
             WHERE d.tenant_id = v_intake.tenant_id AND d.id = v_donor_id
               FOR UPDATE OF p;
          END IF;
          IF v_contact.actor_user_id IS NOT NULL
             AND v_contact.actor_email_confirmed
             AND private.login_confirmed_email(v_contact.actor_user_id) IS DISTINCT FROM v_norm_email THEN
            v_donor_id := NULL;
            v_donor_name := NULL;
            v_via := 'address_changed';
          ELSIF v_donor_id IS NOT NULL
             AND v_contact.actor_user_id IS NOT NULL
             AND v_contact.actor_email_confirmed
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
  v_old CONSTANT text := $old$  v_live BOOLEAN;$old$;
  v_new CONSTANT text := $new$  v_live BOOLEAN;
  v_held BOOLEAN;$new$;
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
  v_old CONSTANT text := $old$  IF v_live IS NOT TRUE
     AND (v_live IS NULL
          OR (p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE
          OR v_key IS NULL
          OR NOT EXISTS (
               SELECT 1
                 FROM public.donation_intake_requests AS r
                WHERE r.tenant_id = p_tenant_id
                  AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
                  AND EXISTS (
                        SELECT 1
                          FROM public.donation_intake_lines AS l
                         WHERE l.tenant_id = r.tenant_id
                           AND l.donation_id = r.donation_id
                           AND l.line_number = 1
                           AND l.fund_id = v_fund
                      )
             )) THEN$old$;
  v_new CONSTANT text := $new$  v_held := false;
  IF v_key IS NOT NULL AND (p_step = 'config' OR v_live IS NOT TRUE) THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.donation_intake_requests AS r
        JOIN public.donation_intake_contacts AS c USING (tenant_id, donation_id)
        JOIN public.donation_intake_lines AS l USING (tenant_id, donation_id)
       WHERE r.tenant_id = p_tenant_id
         AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
         AND c.actor_user_id = v_user AND l.line_number = 1
         AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
              OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
    ) INTO v_held;
  END IF;
  IF v_live IS NOT TRUE
     AND (v_live IS NULL OR NOT v_held OR p_step NOT IN ('config','limit','check','begin','checked_begin')) THEN$new$;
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
  v_old CONSTANT text := $old$'recipient_name', v_config.recipient_name
    );$old$;
  v_new CONSTANT text := $new$'recipient_name', v_config.recipient_name
    ) || CASE WHEN v_held THEN pg_catalog.jsonb_build_object('verified_held_key', p_request ->> 'key') ELSE '{}'::jsonb END;$new$;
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

-- Down (after application rollback):
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
-- SET LOCAL ROLE tenant_guard;
-- DO $down$
-- DECLARE
--   f regprocedure := 'tenant_guard.signed_in_gift(uuid,jsonb,text,jsonb)';
--   body text := pg_catalog.pg_get_functiondef(f);
-- BEGIN
--   body := pg_catalog.replace(body, $after$FROM private.giving_config_for(
--              p_tenant_id, p_request -> 'targets', v_site, CASE WHEN v_live IS NOT TRUE THEN v_fund END,
--              p_request ->> 'return_host'
--            ) AS c;$after$, $before$FROM private.giving_config_for(p_tenant_id, p_request -> 'targets', v_site) AS c;$before$);
--   body := pg_catalog.replace(body, $after$'recipient_name', v_config.recipient_name
--     ) || CASE WHEN v_held THEN pg_catalog.jsonb_build_object('verified_held_key', p_request ->> 'key') ELSE '{}'::jsonb END;$after$, $before$'recipient_name', v_config.recipient_name
--     );$before$);
--   body := pg_catalog.replace(body, $after$  v_held := false;
--   IF v_key IS NOT NULL AND (p_step = 'config' OR v_live IS NOT TRUE) THEN
--     SELECT EXISTS (
--       SELECT 1
--         FROM public.donation_intake_requests AS r
--         JOIN public.donation_intake_contacts AS c USING (tenant_id, donation_id)
--         JOIN public.donation_intake_lines AS l USING (tenant_id, donation_id)
--        WHERE r.tenant_id = p_tenant_id
--          AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
--          AND c.actor_user_id = v_user AND l.line_number = 1
--          AND ((v_fund IS NOT NULL AND l.fund_id = v_fund)
--               OR (v_worker IS NOT NULL AND l.missionary_id = v_worker))
--     ) INTO v_held;
--   END IF;
--   IF v_live IS NOT TRUE
--      AND (v_live IS NULL OR NOT v_held OR p_step NOT IN ('config','limit','check','begin','checked_begin')) THEN$after$, $before$  IF v_live IS NOT TRUE
--      AND (v_live IS NULL
--           OR (p_step IN ('limit', 'check', 'begin', 'checked_begin')) IS NOT TRUE
--           OR v_key IS NULL
--           OR NOT EXISTS (
--                SELECT 1
--                  FROM public.donation_intake_requests AS r
--                 WHERE r.tenant_id = p_tenant_id
--                   AND r.key_digest = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_key, 'UTF8')), 'hex')
--                   AND EXISTS (
--                         SELECT 1
--                           FROM public.donation_intake_lines AS l
--                          WHERE l.tenant_id = r.tenant_id
--                            AND l.donation_id = r.donation_id
--                            AND l.line_number = 1
--                            AND l.fund_id = v_fund
--                       )
--              )) THEN$before$);
--   body := pg_catalog.replace(body, $after$  v_live BOOLEAN;
--   v_held BOOLEAN;$after$, $before$  v_live BOOLEAN;$before$);
--   EXECUTE body;
-- END
-- $down$;
-- RESET ROLE;
-- REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
-- DO $down$
-- DECLARE
--   f regprocedure := 'tenant_guard.money_apply_payment_event(uuid)';
--   body text := pg_catalog.pg_get_functiondef(f);
--   v_held_match CONSTANT text := $after$          IF v_donor_id IS NOT NULL AND v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN
--             -- Invitation writers take the Party before updating any ownership row.
--             PERFORM 1 FROM public.parties AS p
--               JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
--              WHERE d.tenant_id = v_intake.tenant_id AND d.id = v_donor_id
--                FOR UPDATE OF p;
--           END IF;
--           IF v_contact.actor_user_id IS NOT NULL
--              AND v_contact.actor_email_confirmed
--              AND private.login_confirmed_email(v_contact.actor_user_id) IS DISTINCT FROM v_norm_email THEN
--             v_donor_id := NULL;
--             v_donor_name := NULL;
--             v_via := 'address_changed';
--           ELSIF v_donor_id IS NOT NULL
--              AND v_contact.actor_user_id IS NOT NULL
--              AND v_contact.actor_email_confirmed
--              AND EXISTS (
--                    SELECT 1
--                      FROM public.donors AS d
--                     WHERE d.tenant_id = v_intake.tenant_id
--                       AND d.id = v_donor_id
--                       AND ((d.profile_id IS NOT NULL AND d.profile_id <> v_contact.actor_user_id)
--                            OR EXISTS (
--                                 SELECT 1
--                                   FROM public.account_links AS al
--                                  WHERE al.tenant_id = d.tenant_id
--                                    AND al.party_id = d.party_id
--                                    AND al.user_id <> v_contact.actor_user_id
--                               )
--                            OR EXISTS (
--                                 SELECT 1
--                                   FROM public.missionaries AS m
--                                  WHERE m.tenant_id = d.tenant_id
--                                    AND m.party_id = d.party_id
--                                    AND m.profile_id IS NOT NULL
--                                    AND m.profile_id <> v_contact.actor_user_id
--                               ))
--                  ) THEN
--             v_donor_id := NULL;
--             v_donor_name := NULL;
--             v_via := 'another_login';
--           ELSIF v_donor_id IS NOT NULL THEN
--             v_via := 'email_match';$after$;
-- BEGIN
--   body := pg_catalog.replace(body, $after$        v_attribution_held := v_donor_id IS NULL OR pg_catalog.jsonb_path_exists($after$, $before$        v_attribution_held := pg_catalog.jsonb_path_exists($before$);
--   IF (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, v_held_match, '')))
--        / pg_catalog.length(v_held_match) <> 1 THEN
--     RAISE EXCEPTION 'n5_2_pr3 Down: % does not hold the held-payment match exactly once', f;
--   END IF;
--   body := pg_catalog.replace(body, v_held_match, $before$          IF v_donor_id IS NOT NULL
--              AND v_contact.actor_user_id IS NOT NULL
--              AND EXISTS (
--                SELECT 1
--                  FROM public.donors AS d
--                 WHERE d.tenant_id = v_intake.tenant_id
--                   AND d.id = v_donor_id
--                   AND ((d.profile_id IS NOT NULL AND d.profile_id <> v_contact.actor_user_id)
--                        OR EXISTS (
--                             SELECT 1
--                               FROM public.account_links AS al
--                              WHERE al.tenant_id = v_intake.tenant_id
--                                AND al.party_id = d.party_id
--                                AND al.user_id <> v_contact.actor_user_id
--                           )
--                        OR EXISTS (
--                             SELECT 1
--                               FROM public.missionaries AS m
--                              WHERE m.tenant_id = v_intake.tenant_id
--                                AND m.party_id = d.party_id
--                                AND m.profile_id IS NOT NULL
--                                AND m.profile_id <> v_contact.actor_user_id
--                           ))
--              ) THEN
--             RAISE EXCEPTION 'giver_record_taken'
--               USING ERRCODE = '21000',
--                     DETAIL = 'A signed-in gift''s address names a giving record another login holds.';
--           END IF;$before$ || E'\n\n' ||
--     $before$          IF v_donor_id IS NOT NULL THEN
--             v_via := 'email_match';$before$);
--   EXECUTE body;
-- END
-- $down$;
-- DO $down$
-- DECLARE
--   f regprocedure := 'public.checkout_giving_config(text,jsonb,text,uuid)';
--   body text := pg_catalog.pg_get_functiondef(f);
-- BEGIN
--   body := pg_catalog.replace(body, $after$private.giving_config_for(d.tenant_id, p_targets, p_source_site, NULL::uuid, d.host)$after$, $before$private.giving_config_for(d.tenant_id, p_targets, p_source_site)$before$);
--   EXECUTE body;
-- END
-- $down$;
-- CREATE OR REPLACE FUNCTION private.giving_config_for(p_tenant_id UUID, p_targets JSONB, p_source_site UUID)
-- RETURNS TABLE(connected_account_id TEXT, way_back_host TEXT, recipient_name TEXT)
-- LANGUAGE sql
-- STABLE
-- PARALLEL UNSAFE
-- SECURITY DEFINER
-- SET search_path = ''
-- AS $$
--   WITH asked AS (
--     SELECT e.value
--       FROM pg_catalog.jsonb_array_elements(
--              CASE
--                WHEN pg_catalog.jsonb_typeof(p_targets) = 'array'
--                     AND pg_catalog.jsonb_array_length(p_targets) BETWEEN 1 AND 99
--                THEN p_targets
--                ELSE '[]'::JSONB
--              END
--            ) AS e(value)
--   ),
--   resolved AS (
--     SELECT f.legal_entity_id AS entity,
--            f.missionary_id AS worker,
--            CASE WHEN f.missionary_id IS NULL THEN f.name ELSE NULL END AS fund_name
--       FROM asked AS a
--       JOIN public.funds AS f
--         ON f.tenant_id = p_tenant_id
--        AND f.id::TEXT = pg_catalog.lower(a.value ->> 'fund_id')
--        AND f.is_active IS TRUE
--        AND f.public_visibility <> 'hidden'
--        AND NOT f.is_reserved_fee_cover
--      WHERE NOT (a.value ? 'missionary_id')
--     UNION ALL
--     SELECT m.legal_entity_id,
--            m.id,
--            NULL::TEXT
--       FROM asked AS a
--       JOIN public.missionaries AS m
--         ON m.tenant_id = p_tenant_id
--        AND m.id::TEXT = pg_catalog.lower(a.value ->> 'missionary_id')
--      WHERE NOT (a.value ? 'fund_id')
--   ),
--   entity AS (
--     SELECT pg_catalog.min(r.entity::TEXT)::UUID AS id
--       FROM resolved AS r
--     HAVING pg_catalog.count(*) > 0
--        AND pg_catalog.count(*) = (SELECT pg_catalog.count(*) FROM asked)
--        AND pg_catalog.count(DISTINCT r.entity) = 1
--   ),
--   way_back AS (
--     SELECT s.primary_domain
--       FROM public.sites AS s
--       JOIN public.site_domains AS d
--         ON d.tenant_id = s.tenant_id
--        AND d.site_id = s.id
--        AND d.host = s.primary_domain
--        AND d.state = 'active'
--        AND 'website' = ANY (d.surfaces)
--      WHERE s.tenant_id = p_tenant_id
--        AND s.id = p_source_site
--        AND s.status = 'active'
--   )
--   SELECT b.provider_account_ref,
--          (SELECT w.primary_domain FROM way_back AS w LIMIT 1),
--          (SELECT CASE
--                    WHEN r.worker IS NOT NULL
--                    THEN private.worker_published_name(p_tenant_id, r.worker)
--                    ELSE r.fund_name
--                  END
--             FROM resolved AS r
--            WHERE (SELECT pg_catalog.count(*) FROM asked) = 1
--            LIMIT 1)
--     FROM entity
--     JOIN public.payment_account_bindings AS b
--       ON b.tenant_id = p_tenant_id
--      AND b.legal_entity_id = entity.id
--      AND b.livemode = false
--      AND b.status = 'active';
-- $$;
-- DROP FUNCTION private.giving_config_for(uuid,jsonb,uuid,uuid,text);
-- SELECT pg_notify('pgrst','reload schema');
-- COMMIT;
