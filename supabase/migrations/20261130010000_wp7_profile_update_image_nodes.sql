-- WP7 Profile (AL-2680, issue 2850 item 41). Only image nodes and image
-- attachments identify a custody asset. Keep the signature, owner and grants
-- of 20261129070000. Release 8 writes the same update fields as before.
-- Locks: the function's object lock only, bounded to five seconds.
-- Recovery: replay is idempotent. If the ledger row is missing after COMMIT,
-- verify pg_get_functiondef('authz.ministry_update_asset_ids(text,jsonb)'::regprocedure)
-- contains the image-type predicates in both branches, then follow the
-- missing-ledger procedure in docs/ops/release-job.md.
-- Down: restore the function body from 20261129070000 in one transaction
-- using CREATE OR REPLACE. No data or privilege changes need reversing.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION authz.ministry_update_asset_ids(p_content TEXT, p_media JSONB)
RETURNS UUID[]
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  WITH addresses(value) AS (
    SELECT src #>> '{}'
      FROM pg_catalog.jsonb_path_query(
        CASE WHEN p_content IS JSON OBJECT THEN p_content::JSONB END,
        'strict $.**?(@.type == "image").attrs.src', '{}', true
      ) AS src
    UNION ALL
    SELECT item ->> 'url'
      FROM pg_catalog.jsonb_array_elements(
        CASE WHEN pg_catalog.jsonb_typeof(p_media) = 'array' THEN p_media ELSE '[]'::JSONB END
      ) AS item
     WHERE item ->> 'type' = 'image'
  )
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT capture[1]::UUID), '{}'::UUID[])
    FROM addresses
    CROSS JOIN LATERAL pg_catalog.regexp_matches(
      value, '^(?:/(?:admin|missionary))?/api/media/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?]variant=w(?:320|960|1600))?$', 'i'
    ) AS capture;
$$;

COMMIT;
