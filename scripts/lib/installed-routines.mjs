import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { EXCLUDED_SCHEMA_PATTERN } from "../release/schema-fingerprint.mjs";

export const INSTALLED_ROUTINES_SQL = `
SET search_path = pg_catalog;
SELECT json_build_object(
  'schema', n.nspname,
  'name', p.proname,
  'identity', format('%I.%I(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)),
  'owner', pg_get_userbyid(p.proowner),
  'acl', ARRAY(SELECT entry::text FROM unnest(COALESCE(p.proacl, acldefault('f', p.proowner))) entry
               ORDER BY entry::text COLLATE "C"),
  'definition', pg_get_functiondef(p.oid)
)
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname !~ '${EXCLUDED_SCHEMA_PATTERN}' AND p.prokind IN ('f', 'p', 'w')
  AND NOT EXISTS (
    SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
    AND d.objid = p.oid AND d.deptype = 'e'
  );`;

function label(value) {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9_]/gu, "_")
    .slice(0, 63);
}

export function writeRoutineReport(directory, rows) {
  if (!rows.length) {
    throw new Error("Refusing to publish an empty routine report");
  }

  mkdirSync(directory, { mode: 0o700 });

  for (const { schema, name, identity, owner, acl, definition } of rows) {
    const digest = createHash("sha256").update(identity).digest("hex");
    const file = `routine-${label(schema)}.${label(name)}-${digest}.sql`;
    const metadata = JSON.stringify({ identity, owner, acl });
    writeFileSync(path.join(directory, file), `-- ${metadata}\n${definition}`, {
      flag: "wx",
      mode: 0o600,
    });
  }
}
