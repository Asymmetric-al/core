import { describe, expect, it } from "vitest";

import { resolveAssignmentCapabilities } from "../../../../packages/auth/capabilities/effective-capabilities";
import { STAFF_SUBROLES } from "../../../../packages/auth/staff-subroles";

import type {
  MembershipRole,
  StaffSubrole,
} from "../../../../packages/database/types";

const TENANT = "tenant-holders-by-text";

const SUBROLES_NAMED_IN_THE_PLAN = [
  "finance",
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const satisfies readonly StaffSubrole[];

const ADMINISTRATOR_ONLY = {
  "contributions.manage_settings":
    "PLAN:886 and ADR-0210 (2026-11-17): the contribution-settings bundle moves to the tenant administrator",
  "contributions.use_provider_actions":
    "ADR-0210 (2026-11-30) keeps provider actions with the tenant administrator",
  "system_messages.reply.manage":
    "PRD Phase 17, reply challenge: only a person with authority over the delivery settings of the whole organization proves an address for answers (AL-1806)",
} as const;

const HELD_BY_NO_ONE = {
  "permissions.approve_widening":
    "ADR-0210 (2026-11-17): approving a widening of permissions has no holder until Phase 12",
  "contributions.retry_crm_post":
    "ADR-0001 and the contribution-operations spec: Twenty CRM is retired and no Twenty posting or repost is queued, so retrying CRM posting has no holder (AL-2681)",
} as const;

const MEMBER_ROWS_HOLD_EXACTLY: Record<
  Exclude<MembershipRole, "staff">,
  string[]
> = {
  donor: [],
  missionary: [
    "expenses.submit_own",
    "field_accounts.view_own",
    "partners.add",
  ],
};

const memberRows = () =>
  Object.entries(MEMBER_ROWS_HOLD_EXACTLY).map(
    ([role, capabilities]): [Exclude<MembershipRole, "staff">, string[]] => {
      if (role !== "donor" && role !== "missionary") {
        throw new Error(`Unexpected member role ${role}`);
      }

      return [role, capabilities];
    },
  );

const memberRoles = () => memberRows().map(([role]) => role);

const held = (
  membershipRole: MembershipRole,
  staffRole: StaffSubrole | null,
  isTenantAdmin: boolean,
) =>
  new Set<string>(
    resolveAssignmentCapabilities({
      assignmentId: `assignment-${membershipRole}-${staffRole ?? "none"}-${isTenantAdmin}`,
      tenantId: TENANT,
      membershipRole,
      staffRole,
      isTenantAdmin,
    }),
  );

const STAFF_ROWS = SUBROLES_NAMED_IN_THE_PLAN.flatMap((subrole) =>
  [false, true].map((flag) => ({ subrole, flag })),
);

describe("capability holders, derived from the accepted text rather than the bundle table (AL-2671 T-A6, gap A-G7)", () => {
  it("judges every staff sub-role the resolver knows", () => {
    expect([...STAFF_SUBROLES].sort()).toEqual(
      [...SUBROLES_NAMED_IN_THE_PLAN].sort(),
    );
  });

  describe.each(Object.entries(ADMINISTRATOR_ONLY))(
    "%s is the tenant administrator's alone (%s)",
    (capability) => {
      it.each(SUBROLES_NAMED_IN_THE_PLAN)(
        "a staff:%s row without the administrator flag does not hold it",
        (subrole) => {
          expect(held("staff", subrole, false).has(capability)).toBe(false);
        },
      );

      it.each(SUBROLES_NAMED_IN_THE_PLAN)(
        "a staff:%s row with the administrator flag holds it",
        (subrole) => {
          expect(held("staff", subrole, true).has(capability)).toBe(true);
        },
      );

      it.each(memberRoles())(
        "a %s row does not hold it, with the flag set or not",
        (role) => {
          for (const flag of [false, true]) {
            expect(held(role, null, flag).has(capability)).toBe(false);
          }
        },
      );
    },
  );

  describe.each([
    "contributions.approve_corrections",
    "contributions.run_refunds",
  ])(
    "%s belongs to Finance and tenant administrators (ADR-0245 section 3)",
    (capability) => {
      it.each(STAFF_ROWS)(
        "staff:$subrole with administrator flag $flag",
        ({ subrole, flag }) => {
          expect(held("staff", subrole, flag).has(capability)).toBe(
            flag || subrole === "finance",
          );
        },
      );
    },
  );

  describe.each(Object.entries(HELD_BY_NO_ONE))(
    "%s has no holder (%s)",
    (capability) => {
      it("no staff row holds it, with the administrator flag set or not", () => {
        for (const { subrole, flag } of STAFF_ROWS) {
          expect(held("staff", subrole, flag).has(capability)).toBe(false);
        }
      });

      it("no member row holds it, with the flag set or not", () => {
        for (const role of memberRoles()) {
          for (const flag of [false, true]) {
            expect(held(role, null, flag).has(capability)).toBe(false);
          }
        }
      });
    },
  );

  describe("a member row never holds a staff capability (ADR-0227 section 1; ADR-0210 2026-11-26; D-16 ruling item 9)", () => {
    it.each(memberRows())(
      "a %s row holds exactly %j, with the administrator flag set or not, since the flag counts only on a staff row",
      (role, capabilities) => {
        for (const flag of [false, true]) {
          expect([...held(role, null, flag)].sort()).toEqual(capabilities);
        }
      },
    );

    it("no capability a member row holds is held by any staff row, with the administrator flag set or not", () => {
      const staff = new Set(
        STAFF_ROWS.flatMap(({ subrole, flag }) => [
          ...held("staff", subrole, flag),
        ]),
      );

      const shared = memberRoles().flatMap((role) =>
        [false, true].flatMap((flag) =>
          [...held(role, null, flag)].filter((capability) =>
            staff.has(capability),
          ),
        ),
      );

      expect(shared).toEqual([]);
    });
  });
});
