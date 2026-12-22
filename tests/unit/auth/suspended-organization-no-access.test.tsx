// @vitest-environment jsdom

import { getByRole } from "@testing-library/dom";
import { afterEach, describe, expect, it, test } from "vitest";

import {
  ACTIVE,
  OTHER_SUSPENDED,
  SUSPENDED,
  suspendedOrganizationPages,
} from "./suspended-organization-pages";
import AdminNoAccessPage from "../../../apps/admin/app/(auth)/no-access/page";
import DonorNoAccessPage from "../../../apps/donor/app/no-access/page";
import MissionaryNoAccessPage from "../../../apps/missionary/app/no-access/page";

import type { HeldRow, Visitor } from "./suspended-organization-pages";

const pages = suspendedOrganizationPages();

const SURFACES = [
  {
    surface: "Mission Control",
    Page: AdminNoAccessPage,
    role: "staff",
    told: "Your organization is suspended or closed, so Mission Control is not available to it.",
    generic: "You need permission to view this page.",
  },
  {
    surface: "the missionary workspace",
    Page: MissionaryNoAccessPage,
    role: "missionary",
    told: "Your organization is suspended or closed, so this workspace is not available to it.",
    generic: "Your account does not have permission to view this portal.",
  },
  {
    surface: "the donor portal",
    Page: DonorNoAccessPage,
    role: "donor",
    told: "Your organization is suspended, so its donor portal is not available right now.",
    generic: "Your account does not have permission to view this page.",
  },
] as const;

function memberOf(...rows: HeldRow[]): Visitor {
  return {
    session: "accepted",
    profileTenantId: rows[0]?.tenantId ?? SUSPENDED,
    rows,
  };
}

afterEach(pages.end);

describe.each(SURFACES)(
  "the no-access page of $surface during a suspension",
  ({ Page, role, told, generic }) => {
    const TOLD = {
      heading: "No access",
      says: [told],
      namesSuspension: true,
    };

    const GENERAL = {
      heading: "No access",
      says: [generic],
      namesSuspension: false,
    };

    async function shown(visitor: Visitor) {
      const { main, markup } = await pages.read(visitor, <Page />);
      const text = main.textContent;

      return {
        heading: getByRole(main, "heading", { level: 1 }).textContent,
        says: [told, generic].filter((reason) => text.includes(reason)),
        namesSuspension: /suspended|closed/i.test(markup),
      };
    }

    it("tells a signed-in member that their organization is suspended", async () => {
      await expect(
        shown(memberOf({ tenantId: SUSPENDED, role })),
      ).resolves.toEqual(TOLD);
    });

    it("tells a member who opens the page on their own organization's name", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          nameTenantId: SUSPENDED,
        }),
      ).resolves.toEqual(TOLD);
    });

    it("tells an anonymous caller nothing and asks the database nothing", async () => {
      await expect(
        shown({
          session: "none",
          profileTenantId: SUSPENDED,
          rows: [{ tenantId: SUSPENDED, role }],
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it("tells an anonymous caller on the suspended organization's name nothing", async () => {
      await expect(
        shown({
          session: "none",
          profileTenantId: SUSPENDED,
          rows: [{ tenantId: SUSPENDED, role }],
          nameTenantId: SUSPENDED,
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it("tells a caller whose session the provider rejects nothing", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          session: "rejected",
        }),
      ).resolves.toEqual(GENERAL);
      expect(new Set(pages.reads)).toEqual(new Set(["GET /auth/v1/user"]));
    });

    it("tells a signed-in person who holds no membership nothing", async () => {
      await expect(shown(memberOf())).resolves.toEqual(GENERAL);
    });

    it("tells a former member whose membership was revoked nothing", async () => {
      await expect(
        shown(memberOf({ tenantId: SUSPENDED, role, revoked: true })),
      ).resolves.toEqual(GENERAL);
    });

    it("tells a signed-in non-member on the suspended organization's name nothing", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: ACTIVE, role: "donor" }),
          nameTenantId: SUSPENDED,
        }),
      ).resolves.toEqual(GENERAL);
    });

    it("tells a member of one suspended organization nothing about another", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          nameTenantId: OTHER_SUSPENDED,
        }),
      ).resolves.toEqual(GENERAL);
    });

    it("keeps the general text when the request carries no verified name", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          nameTenantId: null,
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it("keeps the general text when the app has no Supabase settings", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          unconfigured: true,
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it("keeps the general text for a member of an active organization", async () => {
      await expect(
        shown(
          memberOf({
            tenantId: ACTIVE,
            role: role === "donor" ? "staff" : "donor",
          }),
        ),
      ).resolves.toEqual(GENERAL);
    });

    it("keeps the general text when an active membership still opens this surface", async () => {
      await expect(
        shown(
          memberOf({ tenantId: SUSPENDED, role }, { tenantId: ACTIVE, role }),
        ),
      ).resolves.toEqual(GENERAL);
    });

    it.each([
      "GET /auth/v1/user",
      "POST /rest/v1/rpc/current_user_assignments",
      role === "donor"
        ? "POST /rest/v1/rpc/current_user_suspended_donor_assignments"
        : "POST /rest/v1/rpc/resolve_command_assignment",
    ])("keeps the general text when %s fails", async (failing) => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          failing,
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toContain(failing);
    });
  },
);

describe.each(SURFACES.filter(({ role }) => role !== "donor"))(
  "the organization $surface asks about",
  ({ Page, role, generic }) => {
    it.each([
      [
        "the profile names no organization",
        {
          ...memberOf({ tenantId: SUSPENDED, role }),
          profileTenantId: null,
        },
      ],
      [
        "the profile cannot be read",
        {
          ...memberOf({ tenantId: SUSPENDED, role }),
          failing: "GET /rest/v1/profiles",
        },
      ],
      [
        "the database asks for a new staff sign-in first",
        {
          ...memberOf({ tenantId: SUSPENDED, role }),
          staffProofDue: true,
        },
      ],
    ] satisfies [string, Visitor][])(
      "keeps the general text when %s",
      async (_case, visitor) => {
        const { main, markup } = await pages.read(visitor, <Page />);
        expect(main.textContent).toContain(generic);
        expect(markup).not.toMatch(/suspended|closed/i);
      },
    );
  },
);

test("tells a donor of two suspended organizations, whom the portal sends here", async () => {
  const { main } = await pages.read(
    memberOf(
      { tenantId: SUSPENDED, role: "donor" },
      { tenantId: OTHER_SUSPENDED, role: "donor" },
    ),
    <DonorNoAccessPage />,
  );

  expect(main.textContent).toContain("Your organization is suspended");
});
