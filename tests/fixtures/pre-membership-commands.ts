import { readdirSync, readFileSync } from "node:fs";

import { preMembershipEntries } from "../../scripts/verify/command-entry-boundaries.mjs";

const migrations = new URL("../../supabase/migrations/", import.meta.url);

export function latestBody(name: string) {
  const qualifiedName = name.replace(".", "\\.");

  const pattern = new RegExp(
    String.raw`^[ \t]*CREATE (?:OR REPLACE )?FUNCTION ${qualifiedName}\([\s\S]*?\bAS\s+(\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$)([\s\S]*?)\1\s*;`,
    "gm",
  );

  let body: string | undefined;

  for (const file of readdirSync(migrations)
    .filter((entry) => /^\d{14}_.*\.sql$/.test(entry))
    .sort()) {
    const sql = readFileSync(new URL(file, migrations), "utf-8");

    for (const match of sql.matchAll(pattern)) {
      body = match[2];
    }
  }

  if (body === undefined) {
    throw new Error(`${name} is in no migration`);
  }

  return body;
}

export function preMembershipCommandRows() {
  return preMembershipEntries.map(({ function: signature }) => ({
    function: signature,
    schema: "tenant_guard",
    owner: "tenant_guard",
    language: "plpgsql",
    definer: true,
    authenticated: true,
    service_role: false,
    anon: false,
    public_execute: false,
    body: latestBody(signature.slice(0, signature.indexOf("("))),
  }));
}
