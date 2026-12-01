-- WP7 Profile (AL-2680, issue #2850 item 41). Keep SQL image extraction aligned
-- with the update renderer by walking only content arrays from a type='doc'
-- root and stopping at leaf image nodes, ignoring image-shaped objects inside
-- attrs, marks or other keys.
--
-- Field-policy rows inserted: 0 (no rows are added to public.field_policies).
--
-- Locks at migration time (observed on PostgreSQL 17, bounded by
-- SET LOCAL lock_timeout = '5s'): no table locks (pg_locks holds no
-- non-catalog relation locks); takes only the catalog/function object lock
-- while replacing authz.ministry_update_asset_ids(text, jsonb).
--
-- Recovery. This file replaces one function in place, so a second run after
-- COMMIT succeeds idempotently (CREATE OR REPLACE FUNCTION). This file has
-- committed when this read-only check returns true (false before it, never an
-- error):
-- Check begins
--   SELECT COALESCE(
--     (SELECT pg_catalog.pg_get_functiondef(p) LIKE '%WITH RECURSIVE nodes%'
--        FROM (SELECT pg_catalog.to_regprocedure('authz.ministry_update_asset_ids(text,jsonb)') AS p) AS s
--       WHERE p IS NOT NULL),
--     false
--   ) AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261130010000.
--
-- Down (after the calling build is rolled back; one transaction): restore
-- authz.ministry_update_asset_ids(text, jsonb) from
-- 20261129070000_wp7_2a_images.sql (lines 229-257, with CREATE OR REPLACE
-- FUNCTION in place of CREATE FUNCTION, restoring line 257's GRANT EXECUTE TO
-- authenticated, tenant_guard together with line 256's REVOKE). No rows or
-- grants change.
-- Down begins
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   -- Replace CREATE FUNCTION with CREATE OR REPLACE FUNCTION:
--   -- lines 229-257 of 20261129070000_wp7_2a_images.sql
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION authz.ministry_update_asset_ids(p_content TEXT, p_media JSONB)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  WITH RECURSIVE nodes(node) AS (
    SELECT child
      FROM (
        SELECT CASE WHEN p_content IS JSON OBJECT THEN p_content::JSONB END AS doc
      ) AS root
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(root.doc -> 'content') AS child
     WHERE root.doc ->> 'type' = 'doc'
       AND pg_catalog.jsonb_typeof(root.doc -> 'content') = 'array'
    UNION ALL
    SELECT child
      FROM nodes
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(nodes.node -> 'content') AS child
     WHERE pg_catalog.jsonb_typeof(nodes.node) = 'object'
       AND nodes.node ->> 'type' IS DISTINCT FROM 'image'
       AND pg_catalog.jsonb_typeof(nodes.node -> 'content') = 'array'
  ),
  addresses(value) AS (
    SELECT nodes.node -> 'attrs' ->> 'src'
      FROM nodes
     WHERE pg_catalog.jsonb_typeof(nodes.node) = 'object'
       AND nodes.node ->> 'type' = 'image'
       AND pg_catalog.jsonb_typeof(nodes.node -> 'attrs') = 'object'
       AND pg_catalog.jsonb_typeof(nodes.node -> 'attrs' -> 'src') = 'string'
    UNION ALL
    SELECT item ->> 'url'
      FROM pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(p_media) = 'array' THEN p_media ELSE '[]'::JSONB END
      ) AS item
     WHERE pg_catalog.jsonb_typeof(item) = 'object'
       AND item ->> 'type' = 'image'
       AND pg_catalog.jsonb_typeof(item -> 'url') = 'string'
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::UUID), '{}'::UUID[])
    FROM addresses
    CROSS JOIN LATERAL pg_catalog.regexp_matches(
      value, '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?]variant=w(?:320|960|1600))?$', 'i'
    ) AS capture;
$$;

COMMIT;
