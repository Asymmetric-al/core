import type { Client } from "pg";

import { readRows } from "../issue-2681/postgres-result";

export const ledgerDefinitions = async (db: Client) =>
  readRows(
    (
      await db.query(
        `SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
                p.proowner::regrole::text AS owner, obj_description(p.oid) AS said,
                ARRAY(SELECT a::text FROM unnest(p.proacl) AS a ORDER BY a::text COLLATE "C") AS acl
           FROM pg_proc AS p
          WHERE p.pronamespace::regnamespace::text IN ('private', 'tenant_guard', 'public')
            AND p.proname ~ 'native_|accounting|settlement|payout|^close_'
         UNION ALL
         SELECT c.conrelid::regclass || '.' || c.conname, pg_get_constraintdef(c.oid), NULL, NULL, NULL
           FROM pg_constraint AS c
          WHERE c.conrelid::regclass::text ~ '^private.(accounting|payout)_'
         UNION ALL
         SELECT t.tgrelid::regclass || ' ' || t.tgname, pg_get_triggerdef(t.oid), NULL,
                t.tgenabled::text, NULL
           FROM pg_trigger AS t
          WHERE NOT t.tgisinternal AND t.tgrelid::regclass::text ~ '^private.(accounting|payout)_'
         UNION ALL
         SELECT a.attrelid::regclass || '.' || a.attname,
                format_type(a.atttypid, a.atttypmod) || a.attnotnull, NULL,
                col_description(a.attrelid, a.attnum), NULL
           FROM pg_attribute AS a
          WHERE a.attnum > 0 AND NOT a.attisdropped
            AND a.attrelid::regclass::text ~ '^private.(accounting|payout)_'
          ORDER BY 1, 2`,
      )
    ).rows,
  );
