import { describe, expect, it } from "vitest";

import {
  evaluate,
  isScanned,
  RELEASE_12_RETIREMENT_LIST,
  scanRepository,
  scanText,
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
