/**
 * #2269 acceptance (spec r1 = issue comment 6385584133, approved with all
 * defaults in 6385601889). Static C1 and C8 on the donations reads. The (R)
 * real-catalog check C3, and the spec 1.1 selects it resolved, retired with
 * the GraphQL handler that sent them (AL-2677 WP4b PR 9). REST GET
 * /api/donations reads the caller-token donor_own_donations RPC, which
 * issue-2269/donations-embed.postgrest (C7) and
 * issue-2678/own-donor-reads.postgrest drive on the real stack.
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { checkDonorsEmbed } from "../issue-2370/donors-embed-scan";

const REST = "packages/api/src/donations/index.ts";
const GQL = "packages/graphql/handler.ts";
const SELECT_TS = "packages/api/src/donations/select.ts";
const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");

describe("#2269 static (C1, C2, C8)", () => {
  it("C1: no profiles!donor_id hint under apps/ or packages/; donors!donor_id repo-wide only in allow-listed files", () => {
    const grep = (pattern: string, ...paths: string[]) =>
      spawnSync(
        "git",
        ["grep", "-n", "--untracked", "-F", "-e", pattern, "--", ...paths],
        {
          encoding: "utf8",
        },
      );
    for (const r of [grep("profiles!donor_id", "apps", "packages")]) {
      expect(r.stdout).toBe("");
      expect(r.status).toBe(1);
    }
    // donors!donor_id is scanned across the whole repository (#2370, widening
    // the #2269 narrowing): only the allow-listed files may hit, namely the
    // follower-requests reads that use it on purpose and this test. Both
    // follower-requests reads must still hit so the allow-list can't go stale.
    const donors = checkDonorsEmbed();
    expect(donors.violations).toEqual([]);
    expect(donors.missing).toEqual([]);
  });
  it("C1 and C3: D-18, AL-2677 WP4b PR 9: DONATION_WITH_PARTIES_SELECT (spec 1.1, site 3) and SUPPORTER_DONATION_SELECT (site 4) are deleted with the GraphQL handler, their one reader, so the pinned spec 1.1 case, the real-catalog C3 cases that resolved their embeds and the migrate-job guard for those cases retire; the select module now exports only the gift worker mapper", async () => {
    const mod = (await import(/* @vite-ignore */ resolve(SELECT_TS))) as Record<
      string,
      unknown
    >;
    expect(Object.keys(mod)).toEqual(["giftWorker"]);
    expect(read(SELECT_TS)).not.toMatch(
      /\bselect\s*\(|missionaries\(|donors\(/,
    );
  });
  it("C1, C2, C3/C7 and C8: D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, whose myDonations and mySupporters resolvers were sites 3 and 4, with its SDL, its tenant filters and its two admin-client calls", () =>
    expect(existsSync(GQL)).toBe(false));
  it("C1/In 5: package.json exports ./donations/select", () => {
    const pkg = JSON.parse(read("packages/api/package.json")) as {
      exports: Record<string, string>;
    };
    expect(pkg.exports["./donations/select"]).toBe("./src/donations/select.ts");
  });
  it.each([
    [REST, 0],
    [SELECT_TS, 0],
  ] as const)(
    "C8: %s has %i getAdminClient(/createAdminClient( call(s)",
    (file, n) => {
      const src = read(file);
      expect(src.match(/\b(get|create)AdminClient\(/g) ?? []).toHaveLength(n);
      if (n === 0) expect(src).not.toContain("@asym/database/supabase/admin");
    },
  );
  it("C1 (D-18, AL-2677 WP4b Wave 2A): REST GET /api/donations reads through caller-token donor_own_donations RPC with zero profiles!profile_id embeds", () => {
    const src = read(REST);
    expect(src).toContain('"donor_own_donations"');
    expect(src).not.toContain("profiles!profile_id");
    expect(read(SELECT_TS)).not.toContain("profiles!profile_id");
  });
});
