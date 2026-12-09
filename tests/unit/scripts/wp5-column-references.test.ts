import { describe, expect, it } from "vitest";

import {
  evaluate,
  isScanned,
  RELEASE_12_RETIREMENT_LIST,
  scanRepository,
  scanText,
  triggerRowFindings,
} from "../../../scripts/verify/wp5-column-references.mjs";

const kinds = (path: string, text: string) =>
  scanText(path, text).map((finding: { kind: string }) => finding.kind);

describe("wp5-column-references (AL-2678 WP5-Expand)", () => {
  it("finds a Supabase chain that selects or filters a retired column", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        `await client.from("donors").select("id, profile_id").eq("tenant_id", t);`,
      ),
    ).toEqual(["chain"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `await client.from("profiles").upsert({ id, role: "staff" });`,
      ),
    ).toEqual(["chain"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `const own = () => admin.from("donors").select("id");\nawait own().in("profile_id", ids);`,
      ),
    ).toEqual(["chain"]);
  });

  it("finds the retired foreign-key embeds and SQL writes or aliased reads", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("missionaries").select("id, profile:profiles!missionaries_profile_id_fkey(email)");`,
      ),
    ).toContain("fk-hint");
    expect(
      kinds(
        "supabase/seed.sql",
        `INSERT INTO public.profiles (id, email, role, tenant_id) VALUES ($1, $2, 'donor', $3);`,
      ),
    ).toEqual(["sql-write"]);
    expect(
      kinds(
        "scripts/cms/seed.mjs",
        "const q = `SELECT m.id FROM public.missionaries m JOIN public.profiles p ON p.id = m.profile_id`;",
      ),
    ).toEqual(["sql-column"]);
  });

  it("finds the column-name form of a retired embed hint by the embed's parent, and leaves another table's profile_id embed alone", () => {
    expect(
      kinds(
        "packages/graphql/a.ts",
        `const S = "id, missionary:missionaries!missionary_id(id, profile:profiles!profile_id(id))";`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("donors").select("id, login:profiles!profile_id (email)");`,
      ),
    ).toContain("fk-hint");
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("tenants").select("id, people:profiles!tenant_id(id)");`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        `client.from("profiles").select("id, gifts:donors!profile_id(id)");`,
      ),
    ).toEqual(["fk-hint"]);
    expect(
      kinds(
        "packages/api/src/a.ts",
        [
          `client.from("notification_queue").select("id, profile:profiles!profile_id(email)");`,
          `const S = "id, queue:notification_queue!queue_id(id, profile:profiles!profile_id(id))";`,
          `client.from("donors").select("id, tenant:tenants!tenant_id(name)");`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("finds a trigger function's NEW or OLD read of a retired column on the table the catalog gives, and not another table's live column of that name", () => {
    const fn = [
      "CREATE FUNCTION private.f() RETURNS trigger LANGUAGE plpgsql AS $$",
      "BEGIN",
      "  -- NEW.role",
      "  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id",
      "     OR NEW.tenant_id <> OLD.tenant_id THEN RETURN NEW; END IF;",
      "  RETURN NEW;",
      "END $$;",
    ].join("\n");
    const rows = (table: string) =>
      triggerRowFindings(fn, table).map(
        (finding: { kind: string; line: number }) =>
          `${finding.kind}@${finding.line}`,
      );

    expect(rows("missionaries")).toEqual(["trigger-row@4", "trigger-row@4"]);
    expect(rows("donors")).toEqual(["trigger-row@4", "trigger-row@4"]);
    expect(rows("profiles")).toEqual(["trigger-row@5", "trigger-row@5"]);
    expect(rows("parties")).toEqual([]);
  });

  it("finds an unqualified retired column in a statement that names only the retired tables, and leaves other tables' columns, parameters, aliases and strings alone", () => {
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT profile_id FROM public.missionaries WHERE id = $1;",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT id FROM public.profiles WHERE role = 'staff';",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        "SELECT p.id FROM public.profiles AS p WHERE tenant_id = $1;",
      ),
    ).toEqual(["sql-column"]);
    expect(
      kinds(
        "supabase/a.sql",
        [
          "SELECT m.id FROM public.missionaries m JOIN public.notification_queue q ON q.id = m.id WHERE profile_id = $1;",
          "SELECT d.id FROM public.donors d, public.eve_ai_settings_grants g WHERE profile_id = $1;",
          "SELECT id FROM public.donors WHERE tenant_id = $1 AND party_id = p_profile_id;",
          "SELECT p.id FROM public.profiles p JOIN public.donors d ON d.party_id = p.id WHERE tenant_id = $1;",
          "SELECT 'x' AS role FROM public.profiles WHERE display_name = 'role';",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("ignores comments, other tables' columns and the replacement reads", () => {
    expect(
      kinds(
        "packages/api/src/a.ts",
        [
          "// it reads memberships, never profiles.role or donors.profile_id",
          `await client.from("profiles").select("id, email, display_name").in("id", ids);`,
          `await client.from("account_links").select("party_id").in("user_id", ids);`,
          `await client.from("eve_threads").select("profile_id").eq("tenant_id", t);`,
          `await client.from("donors").select("id, party_id").in("party_id", parties);`,
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("scans live source only, never migration history or tests", () => {
    expect(isScanned("packages/api/src/email/consent.ts")).toBe(true);
    expect(isScanned("supabase/seed.sql")).toBe(true);
    expect(
      isScanned("supabase/migrations/20261201030000_wp8b_contract.sql"),
    ).toBe(false);
    expect(isScanned("tests/unit/packages/api/email/consent.test.ts")).toBe(
      false,
    );
  });

  it("fails a retirement entry that no longer matches anything", () => {
    const { stale, unallowed } = evaluate(
      [],
      [{ path: "packages/x.ts", kinds: ["chain"], reason: "test" }],
    );
    expect(unallowed).toEqual([]);
    expect(stale.map((entry: { path: string }) => entry.path)).toEqual([
      "packages/x.ts",
    ]);
  });

  it("gives every retirement entry a reason the contract release can act on", () => {
    for (const entry of RELEASE_12_RETIREMENT_LIST) {
      expect(entry.reason.length).toBeGreaterThan(40);
      expect(entry.kinds.length).toBeGreaterThan(0);
    }
  });

  it("leaves no live reference in the repository outside the retirement list", () => {
    const { stale, unallowed } = evaluate(scanRepository());
    expect(
      unallowed.map(
        (finding: { path: string; line: number; kind: string }) =>
          `${finding.path}:${finding.line} ${finding.kind}`,
      ),
    ).toEqual([]);
    expect(stale).toEqual([]);
  }, 60_000);
});
