import { EXCLUDED_SCHEMA_PATTERN } from "../release/schema-fingerprint.mjs";

const INVALID_INDEXES = `SELECT (pg_catalog.pg_identify_object('pg_catalog.pg_class'::pg_catalog.regclass, i.indexrelid, 0)).identity AS name
  FROM pg_catalog.pg_index AS i
  JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE NOT i.indisvalid
    AND n.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}'`;

export const INVALID_INDEX_REPAIR =
  "drop each with DROP INDEX CONCURRENTLY, then run the migration that builds it again (docs/ops/release-job.md, a migration that builds an index concurrently)";

export const INVALID_INDEX_SQL = `SELECT coalesce(pg_catalog.json_agg(name ORDER BY name), '[]'::pg_catalog.json)::text
  FROM (${INVALID_INDEXES}) AS invalid;`;

export const INVALID_INDEX_PROBE = `-- invalid-index-probe:v1
DO $probe$
DECLARE
  invalid text;
BEGIN
  SELECT pg_catalog.string_agg(name, ', ' ORDER BY name) INTO invalid
    FROM (${INVALID_INDEXES}) AS found;
  IF invalid IS NOT NULL THEN
    RAISE EXCEPTION 'invalid index left after the migrations: %', invalid
      USING HINT = '${INVALID_INDEX_REPAIR}';
  END IF;
END
$probe$;
`;

export function formatInvalidIndexResult({ ok, invalid }) {
  if (ok) {
    return "PASS: invalid-index gate (no index is invalid)";
  }

  return [
    `FAIL: invalid-index gate: ${invalid.length} invalid ${invalid.length === 1 ? "index" : "indexes"}`,
    ...invalid.map((name) => `- ${name}`),
    `Repair: ${INVALID_INDEX_REPAIR}.`,
  ].join("\n");
}
