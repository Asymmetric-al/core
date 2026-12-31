-- AL-2141, disposable rehearsal only. Compare in memory on the two isolated
-- databases. Zero rows or an error means hold. This cannot establish provenance.
WITH records AS (
  SELECT jsonb_build_array('draft', d) AS item FROM private.check_in_drafts d
  UNION ALL
  SELECT jsonb_build_array('receipt', r) FROM private.check_in_draft_operations r
  UNION ALL
  SELECT jsonb_build_array('assignment', m) FROM authz.memberships m
  UNION ALL
  SELECT jsonb_build_array('organization', t.id, t.status) FROM public.tenants t
  UNION ALL
  SELECT jsonb_build_array('login', u.id) FROM auth.users u
), parts AS (
  SELECT sha256(convert_to(item::text, 'UTF8')) AS part FROM records
)
SELECT sha256(string_agg(part, ''::bytea ORDER BY part)) AS checkpoint
FROM parts
HAVING count(*) > 0
   AND current_setting('is_superuser') = 'on'
   AND platform.environment_kind() = 'disposable'
   AND EXISTS (SELECT FROM pg_database WHERE datname = current_database() AND NOT datallowconn)
   AND NOT EXISTS (SELECT FROM pg_stat_activity
                   WHERE datname = current_database() AND pid <> pg_backend_pid()
                     AND backend_type = 'client backend')
   AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database = current_database())
   AND NOT EXISTS (SELECT FROM auth.sessions)
   AND NOT EXISTS (SELECT FROM private.check_in_draft_period);
