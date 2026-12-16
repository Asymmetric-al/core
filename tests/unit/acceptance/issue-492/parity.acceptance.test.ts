/** #492 done criteria 4, 5: parity with the incumbent resolvers (spec r1). Owned by Acceptance.
 * Amended by AL-2675 (WP2a): `platform_admin` is retired with `super_admin`, and
 * the incumbent table gives an administrator the contribution-settings set the
 * registry's `tenant_admin` now holds. The WP2a sweep (AL-2675) retired the
 * incumbent table: `resolveContributionCapabilities` reads the registry by the
 * one selected membership. Criterion 4 therefore pins that the contribution
 * projection of each selected row equals its registry subject's, and the
 * administrator fixture is the flagged staff row (a role name alone resolves
 * nothing), so the comparison stays exact per fixture.
 * Amended by AL-2675 (council round 1 on WP2a, F12): `STAFF_SUBROLE_CAPABILITIES`
 * is retired, because nothing but tests used it and plan 5.1 allows one
 * capability vocabulary. Criterion 5 compares each sub-role's `staff_base`
 * projection with the incumbent set itself, the harness's `STAFF` (the four
 * `admin.*` capabilities the map gave every sub-role), as strictly as before.
 * Amended by AL-2671 (test-signal audit A, lane T-A6; D-18): criterion 4 and
 * the second half of its pin compared the registry with itself, because
 * `resolveContributionCapabilities` reads the registry, so a widened bundle
 * passed (A1-P3, `contributions.manage_settings` added to `staff_finance`,
 * stayed green). Criterion 4 now requires both the registry subject's
 * contribution projection and `resolveContributionCapabilities` to equal the
 * fixture's incumbent tier from the harness's own table (`CONTRIB`, in tier
 * order 3 / 5 / 8 / 10 since AL-2681: finance 5, every other sub-role 3, the
 * tenant administrator 10, a member row none), which implies the old one. The
 * pin's second half now names the three capabilities of an unspecialized
 * staff row, for the resolver and for `resolveContributionCapabilities`. */
import { describe, expect, it } from "vitest";

import {
  BUNDLES,
  CONTRIB,
  STAFF,
  SUBROLES,
  T,
  assignment,
  ctx,
  load,
  loadBundles,
  members,
  resolveFor,
  sorted,
} from "./harness";
import { resolveContributionCapabilities } from "../../../../packages/api/src/admin/contribution-operations/permissions";

import type { AuthenticatedContext } from "@asym/auth/context";

type Membership = AuthenticatedContext["memberships"][number];

const m = (role: string, staffRole: string | null = null) =>
  ({
    tenantId: T,
    role,
    staffRole,
    isActive: true,
    isTenantAdmin: false,
  }) as Membership;

const auth = (
  role: AuthenticatedContext["role"],
  ...memberships: Membership[]
) =>
  ({
    userId: "u",
    email: null,
    tenantId: T,
    profileId: "p",
    role,
    memberships,
    isAuthenticated: true,
  }) as AuthenticatedContext;

const INCUMBENT_TIER: Record<string, number> = {
  "staff:finance": 5,
  "staff:mobilizer": 3,
  "staff:development": 3,
  "staff:hr": 3,
  "staff:member_care": 3,
  tenant_admin: 10,
  "member:donor": 0,
  "member:missionary": 0,
};

const UNSPECIALIZED_STAFF = [
  "contributions.manage_table_preferences",
  "contributions.request_corrections",
  "contributions.view_detail",
];

/** Single-hat incumbent fixture -> [auth, matching registry subject] (criterion 4 table). */
const FIXTURES: [string, AuthenticatedContext, string][] = [
  ...SUBROLES.map((s): [string, AuthenticatedContext, string] => [
    `staff/${s}`,
    auth("staff", m("staff", s)),
    `staff:${s}`,
  ]),
  [
    "tenant administrator (flagged staff row)",
    auth("admin", { ...m("staff", "development"), isTenantAdmin: true }),
    "tenant_admin",
  ],
  ["donor", auth("donor", m("donor")), "member:donor"],
  ["missionary", auth("missionary", m("missionary")), "member:missionary"],
];

describe("#492 criterion 4: contribution parity for single-hat fixtures", () => {
  it.each(FIXTURES)(
    "criterion 4: %s holds exactly its incumbent tier, through its registry subject and through resolveContributionCapabilities",
    async (_name, a, subject) => {
      expect(Object.hasOwn(INCUMBENT_TIER, subject)).toBe(true);
      const tier = sorted(CONTRIB.slice(0, INCUMBENT_TIER[subject]));

      const mine = (await resolveFor(subject)).filter((c) =>
        CONTRIB.includes(c),
      );

      expect(sorted(mine)).toEqual(tier);
      expect(sorted(resolveContributionCapabilities(a))).toEqual(tier);
    },
  );

  it("criterion 4 pin (Samson, 6388725367): staff with no subrole resolves to exactly donor_care, as today", async () => {
    const { resolveEffectiveCapabilities: r } = await load(
      "effective-capabilities",
    );

    const out = r(ctx(assignment("staff", null)));
    expect(out).toEqual(sorted(members(BUNDLES, "donor_care")));
    expect(out).toEqual(UNSPECIALIZED_STAFF);
    const today = resolveContributionCapabilities(auth("staff", m("staff")));
    expect(sorted(today)).toEqual(UNSPECIALIZED_STAFF);
  });
});

describe("#492 criterion 5: staff_base parity with the incumbent staff set", () => {
  it.each(SUBROLES)("criterion 5: staff:%s", async (s) => {
    const { CAPABILITY_BUNDLES: B } = await loadBundles();

    const mine = (await resolveFor(`staff:${s}`)).filter((c) =>
      members(B, "staff_base").includes(c),
    );

    expect(new Set(mine)).toEqual(new Set(STAFF));
  });
});
