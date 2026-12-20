-- Rollback of 20270250020000_al2671_public_function_execute.sql: the eight
-- dropped functions return with their former definitions, and all fourteen
-- get back the access list a hosted project gave them before 20270250020000.
--
-- A hosted project's default privileges (scripts/sql/hosted-default-privileges.sql)
-- granted postgres's functions in public to anon, authenticated and
-- service_role by name, beside PUBLIC's built-in EXECUTE. 20270250020000
-- revoked those entries by name, so each function here is reset to exactly
-- PUBLIC, anon, authenticated and service_role with postgres as owner: the
-- release job's schema fingerprint then matches the replay of the chain
-- without the retirement. Revoking first keeps the result independent of
-- the default privileges in force when the eight are created again, and
-- removes the grants 20270250020000 added (authenticated on
-- get_user_post_interactions, service_role and tenant_guard on
-- normalize_email). No role can execute more than before: PUBLIC already
-- covered every role named. A database replayed without hosted defaults
-- held the default access list (NULL) instead; it ends with the same
-- effective access, listed explicitly.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.increment_post_like_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET like_count = COALESCE(like_count, 0) + 1,
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.increment_post_like_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.increment_post_like_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_post_like_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.decrement_post_like_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET like_count = GREATEST(COALESCE(like_count, 0) - 1, 0),
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.decrement_post_like_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decrement_post_like_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decrement_post_like_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.increment_post_prayer_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET prayer_count = COALESCE(prayer_count, 0) + 1,
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.increment_post_prayer_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.increment_post_prayer_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_post_prayer_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.decrement_post_prayer_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET prayer_count = GREATEST(COALESCE(prayer_count, 0) - 1, 0),
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.decrement_post_prayer_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decrement_post_prayer_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decrement_post_prayer_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.increment_post_fire_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET fires_count = COALESCE(fires_count, 0) + 1,
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.increment_post_fire_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.increment_post_fire_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_post_fire_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.decrement_post_fire_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET fires_count = GREATEST(COALESCE(fires_count, 0) - 1, 0),
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.decrement_post_fire_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decrement_post_fire_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decrement_post_fire_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.increment_post_comment_count(post_id uuid)
 RETURNS void
 LANGUAGE plpgsql
AS $function$
BEGIN
  UPDATE public.posts
  SET comment_count = COALESCE(comment_count, 0) + 1,
      updated_at = NOW()
  WHERE id = post_id;
END;
$function$;

ALTER FUNCTION public.increment_post_comment_count(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.increment_post_comment_count(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.increment_post_comment_count(uuid)
  TO PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.assert_amount_columns_multiple_of_100()
 RETURNS void
 LANGUAGE plpgsql
AS $function$
DECLARE
    invalid_count BIGINT;
BEGIN
    SELECT COUNT(*) INTO invalid_count
    FROM (
        SELECT amount AS v FROM public.donations WHERE amount IS NOT NULL AND mod(amount, 100) <> 0
        UNION ALL
        SELECT amount AS v FROM public.donor_pledges WHERE amount IS NOT NULL AND mod(amount, 100) <> 0
        UNION ALL
        SELECT total_paid AS v FROM public.donor_pledges WHERE total_paid IS NOT NULL AND mod(total_paid, 100) <> 0
        UNION ALL
        SELECT total_expected AS v FROM public.donor_pledges WHERE total_expected IS NOT NULL AND mod(total_expected, 100) <> 0
        UNION ALL
        SELECT target_amount AS v FROM public.funds WHERE target_amount IS NOT NULL AND mod(target_amount, 100) <> 0
        UNION ALL
        SELECT goal_amount AS v FROM public.funds WHERE goal_amount IS NOT NULL AND mod(goal_amount, 100) <> 0
        UNION ALL
        SELECT current_amount AS v FROM public.funds WHERE current_amount IS NOT NULL AND mod(current_amount, 100) <> 0
        UNION ALL
        SELECT amount AS v FROM public.pledge_charge_attempts WHERE amount IS NOT NULL AND mod(amount, 100) <> 0
        UNION ALL
        SELECT total_given AS v FROM public.donors WHERE total_given IS NOT NULL AND mod(total_given, 100) <> 0
        UNION ALL
        SELECT last_gift_amount AS v FROM public.donors WHERE last_gift_amount IS NOT NULL AND mod(last_gift_amount, 100) <> 0
        UNION ALL
        SELECT amount AS v FROM public.donor_activities WHERE amount IS NOT NULL AND mod(amount, 100) <> 0
        UNION ALL
        SELECT funding_goal AS v FROM public.missionaries WHERE funding_goal IS NOT NULL AND mod(funding_goal, 100) <> 0
        UNION ALL
        SELECT current_funding AS v FROM public.missionaries WHERE current_funding IS NOT NULL AND mod(current_funding, 100) <> 0
    ) violations;

    IF invalid_count > 0 THEN
        RAISE EXCEPTION 'Amount verification failed: % rows are not integer cent amounts', invalid_count;
    END IF;
END;
$function$;

ALTER FUNCTION public.assert_amount_columns_multiple_of_100() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_amount_columns_multiple_of_100()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assert_amount_columns_multiple_of_100()
  TO PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_user_post_interactions(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_user_post_interactions(uuid, uuid[])
  TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.normalize_email(text)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.normalize_email(text)
  TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_support_workspace_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_support_workspace_updated_at()
  TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_support_hub_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_support_hub_updated_at()
  TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_pdf_template_native_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_pdf_template_native_updated_at()
  TO PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.set_workflow_dispatch_updated_at()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_workflow_dispatch_updated_at()
  TO PUBLIC, anon, authenticated, service_role;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
