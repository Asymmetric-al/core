import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { assert, describe, expect, it } from "vitest";

/**
 * Source-text guards for the edge's membership read.
 *
 * The edge resolves a role snapshot before it will serve any protected route.
 * If that read targets a schema PostgREST does not serve, every signed-in user
 * is redirected off every gated surface -- and nothing catches it: the unit
 * doubles answer any schema, and CI's e2e runs entirely under `E2E_AUTH_BYPASS`,
 * which returns before the resolver is ever called. These assertions are the
 * only automated check that the read is reachable at all.
 */
const read = (relativePath: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../${relativePath}`, import.meta.url)),
    "utf-8",
  );

const migrations = readdirSync(
  fileURLToPath(new URL("../../../supabase/migrations", import.meta.url)),
)
  .filter((file) => /^\d{14}_.+\.sql$/.test(file))
  .sort()
  .map((file) => read(`supabase/migrations/${file}`));

describe("edge membership read stays inside the Data API", () => {
  it("exposes only public and graphql_public", () => {
    const config = read("supabase/config.toml");
    const schemas = /^schemas\s*=\s*\[(.*)\]/m.exec(config)?.[1];

    // The rest of this suite exists because `authz` is not here. If that ever
    // changes deliberately, this is the assertion to revisit first.
    expect(schemas).toBeTruthy();
    expect(schemas).toContain('"public"');
    expect(schemas).not.toContain('"authz"');
  });

  it("keeps the resolvers off unexposed schemas", () => {
    // AL-2675: the proxies' role check, the request's auth context and Web
    // Studio's strategy all resolve through the principal resolver, whose one
    // reader calls the assignments RPC. `.schema("authz")` in any of them
    // returns PGRST106, which a resolver turns into "no role": a lockout.
    for (const file of [
      "packages/auth/resolve-user-role.ts",
      "packages/auth/context.ts",
      "packages/auth/principal/reader.ts",
      "apps/admin/src/cms/auth/supabase-strategy.ts",
    ]) {
      const source = read(file).replaceAll(/\/\*[\s\S]*?\*\//g, "");
      expect(source, file).not.toMatch(/\.schema\(/);
    }

    for (const file of [
      "packages/auth/resolve-user-role.ts",
      "packages/auth/context.ts",
      "apps/admin/src/cms/auth/supabase-strategy.ts",
    ]) {
      expect(read(file), file).toMatch(/createRpcAssignmentReader\(/);
    }

    expect(read("packages/auth/principal/reader.ts")).toMatch(
      /\.rpc\("current_user_assignments"\)/,
    );
  });

  it("ships the RPC the resolver calls, callable by signed-in users", () => {
    const changesAccess =
      /^(?:DROP FUNCTION|GRANT|REVOKE)\b[^;]*\bpublic\.current_user_assignments\(\)[^;]*;/gm;

    const migration = migrations.findLast((sql) => sql.match(changesAccess));

    assert.isDefined(migration);
    expect(migration.match(changesAccess)?.at(-1)).toBe(
      "GRANT EXECUTE ON FUNCTION public.current_user_assignments() TO authenticated;",
    );

    // PostgREST will not route to a function it has not seen.
    expect(migration).toMatch(/NOTIFY\(?\s*'?pgrst\b/i);
  });

  it("scopes the RPC to the caller rather than to an argument", () => {
    const definition = migrations
      .flatMap(
        (sql) =>
          sql.match(
            /^CREATE (?:OR REPLACE )?FUNCTION public\.current_user_assignments\([\s\S]*?^\$\w*\$;/gm,
          ) ?? [],
      )
      .at(-1);

    expect(definition).toMatch(/FUNCTION public\.current_user_assignments\(\)/);
    expect(definition).toMatch(/SECURITY INVOKER/);
    expect(definition).toMatch(/WHERE m\.user_id = auth\.uid\(\)\n\s+AND /);

    // An empty search_path forces every reference to be schema-qualified, so a
    // shadowed `memberships` table cannot be substituted for the real one.
    expect(definition).toMatch(/SET search_path = ''/);
    expect(definition).toMatch(/FROM authz\.memberships/);
  });
});
