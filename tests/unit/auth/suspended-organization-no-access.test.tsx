// @vitest-environment jsdom

import { getByRole } from "@testing-library/dom";
import { afterEach, describe, expect, it } from "vitest";

import {
  ACTIVE,
  ADDRESS_ORGANIZATION,
  OTHER_SUSPENDED,
  SUSPENDED,
  suspendedOrganizationPages,
} from "./suspended-organization-pages";
import AdminNoAccessPage, {
  metadata as adminMetadata,
} from "../../../apps/admin/app/(auth)/no-access/page";
import DonorNoAccessPage, {
  generateMetadata as donorMetadata,
} from "../../../apps/donor/app/no-access/page";
import MissionaryNoAccessPage, {
  metadata as missionaryMetadata,
} from "../../../apps/missionary/app/no-access/page";
import { CORE_NAME_TENANT } from "../../../packages/auth/request-headers";

import type { HeldRow, Visitor } from "./suspended-organization-pages";

const pages = suspendedOrganizationPages();

const STAFF = {
  surface: "Mission Control",
  Page: AdminNoAccessPage,
  metadata: async () => adminMetadata,
  role: "staff",
  told: "Your organization is suspended or closed, so Mission Control is not available to it.",
  generic: "You need permission to view this page.",
} as const;

const MISSIONARY = {
  surface: "the missionary workspace",
  Page: MissionaryNoAccessPage,
  metadata: async () => missionaryMetadata,
  role: "missionary",
  told: "Your organization is suspended or closed, so this workspace is not available to it.",
  generic: "You need permission to view this page.",
} as const;

const DONOR = {
  surface: "the donor portal",
  Page: DonorNoAccessPage,
  metadata: donorMetadata,
  role: "donor",
  told: "Your organization is suspended, so its donor portal is not available right now.",
  generic: "Your account does not have permission to view this page.",
} as const;

type Surface = typeof STAFF | typeof MISSIONARY | typeof DONOR;

const CORE_ADDRESSES = [
  { address: "Core's own address while names are off", at: {} },
  {
    address: "Core's own name",
    at: { nameTenantId: CORE_NAME_TENANT },
  },
];

const ORGANIZATION_NAME = {
  address: "the organization's own name",
  at: { nameTenantId: SUSPENDED },
};

const USER = "GET /auth/v1/user";
const ACTIVE_ROWS = "POST /rest/v1/rpc/current_user_assignments";

const SUSPENDED_DONOR_ROWS =
  "POST /rest/v1/rpc/current_user_suspended_donor_assignments";

const RESOLVE = "POST /rest/v1/rpc/resolve_command_assignment";

const SUSPENDED_WORK_ROWS =
  "POST /rest/v1/rpc/current_user_in_suspended_organization";

function memberOf(...rows: HeldRow[]): Visitor {
  return { session: "accepted", rows };
}

function namesSuspension(text: string) {
  return /suspended|closed/i.test(text);
}

function texts({ told, generic }: Surface) {
  return {
    TOLD: { heading: "No access", says: [told], namesSuspension: true },
    GENERAL: { heading: "No access", says: [generic], namesSuspension: false },
  };
}

async function shownOn({ Page, told, generic }: Surface, visitor: Visitor) {
  const { main, markup } = await pages.read(visitor, <Page />);
  const text = main.textContent;

  return {
    heading: getByRole(main, "heading", { level: 1 }).textContent,
    says: [told, generic].filter((reason) => text.includes(reason)),
    namesSuspension: namesSuspension(markup),
  };
}

afterEach(pages.end);

describe.each([
  ...[...CORE_ADDRESSES, ORGANIZATION_NAME].map((where) => ({
    ...DONOR,
    ...where,
    membershipRead: SUSPENDED_DONOR_ROWS,
  })),
  ...[MISSIONARY, STAFF].flatMap((surface) => [
    ...CORE_ADDRESSES.map((where) => ({
      ...surface,
      ...where,
      membershipRead: SUSPENDED_WORK_ROWS,
    })),
    { ...surface, ...ORGANIZATION_NAME, membershipRead: RESOLVE },
  ]),
])(
  "the no-access page of $surface on $address during a suspension (AL-2671, FR-75, FR-130)",
  ({ at, address: _address, membershipRead, ...surface }) => {
    const { role } = surface;
    const { TOLD, GENERAL } = texts(surface);

    const shown = async (visitor: Visitor) =>
      await shownOn(surface, { ...at, ...visitor });

    it("tells a signed-in member that their organization is suspended, and reads nothing but their session and memberships", async () => {
      await expect(
        shown(memberOf({ tenantId: SUSPENDED, role })),
      ).resolves.toEqual(TOLD);
      expect(pages.reads).toEqual([USER, ACTIVE_ROWS, membershipRead]);
    });

    it("tells an anonymous caller nothing and asks the database nothing", async () => {
      await expect(
        shown({ session: "none", rows: [{ tenantId: SUSPENDED, role }] }),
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
      expect(new Set(pages.reads)).toEqual(new Set([USER]));
    });

    it("tells a signed-in person who holds no membership nothing", async () => {
      await expect(shown(memberOf())).resolves.toEqual(GENERAL);
    });

    it("tells a former member whose membership was revoked nothing", async () => {
      await expect(
        shown(memberOf({ tenantId: SUSPENDED, role, revoked: true })),
      ).resolves.toEqual(GENERAL);
    });

    it.each(["donor", "missionary", "staff"] as const)(
      "tells a signed-in %s of an active organization nothing",
      async (held) => {
        await expect(
          shown(memberOf({ tenantId: ACTIVE, role: held })),
        ).resolves.toEqual(GENERAL);
      },
    );

    it("keeps the general text when the app has no Supabase settings", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          unconfigured: true,
        }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it.each([USER, ACTIVE_ROWS, membershipRead])(
      "keeps the general text when %s fails",
      async (failing) => {
        await expect(
          shown({ ...memberOf({ tenantId: SUSPENDED, role }), failing }),
        ).resolves.toEqual(GENERAL);
        expect(pages.reads).toContain(failing);
      },
    );
  },
);

describe.each([DONOR, MISSIONARY, STAFF])(
  "the no-access page of $surface",
  (surface) => {
    const { Page, role, told, generic } = surface;
    const { GENERAL } = texts(surface);
    const member = memberOf({ tenantId: SUSPENDED, role });

    it("tells a member of one suspended organization nothing about another", async () => {
      await expect(
        shownOn(surface, { ...member, nameTenantId: OTHER_SUSPENDED }),
      ).resolves.toEqual(GENERAL);
    });

    it("keeps the general text when the request carries no verified name", async () => {
      await expect(
        shownOn(surface, { ...member, nameTenantId: null }),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([]);
    });

    it("sends every visitor the general text first, and the suspension only once the database has confirmed the member", async () => {
      const { first, rest } = await pages.readBeforeTheAnswer(
        { ...member, nameTenantId: SUSPENDED },
        <Page />,
      );

      expect(first).toContain(generic);
      expect(namesSuspension(first)).toBe(false);
      expect(rest).toContain(told);
    });

    it("never names a suspension in the page's title or description, which every visitor gets", async () => {
      const metadata = await pages.visit(
        { ...member, nameTenantId: SUSPENDED },
        surface.metadata,
      );

      const sent = JSON.stringify(metadata);
      expect(sent).toContain("No access");
      expect(namesSuspension(sent)).toBe(false);
    });
  },
);

describe.each(
  [MISSIONARY, STAFF].flatMap((surface) =>
    CORE_ADDRESSES.map((where) => ({ ...surface, ...where })),
  ),
)(
  "the no-access page of $surface on $address, which names no organization (AL-2671, FR-130)",
  ({ at, address: _address, ...surface }) => {
    const { role } = surface;
    const { TOLD, GENERAL } = texts(surface);
    const otherRole = role === "staff" ? "missionary" : "staff";

    const shown = async (visitor: Visitor) =>
      await shownOn(surface, { ...at, ...visitor });

    it("keeps the general text for a member of a suspended organization whom an active one still admits, and asks no further", async () => {
      await expect(
        shown(
          memberOf({ tenantId: SUSPENDED, role }, { tenantId: ACTIVE, role }),
        ),
      ).resolves.toEqual(GENERAL);
      expect(pages.reads).toEqual([USER, ACTIVE_ROWS]);
    });

    it("tells a member of two suspended organizations", async () => {
      await expect(
        shown(
          memberOf(
            { tenantId: SUSPENDED, role },
            { tenantId: OTHER_SUSPENDED, role },
          ),
        ),
      ).resolves.toEqual(TOLD);
    });

    it.each([otherRole, "donor"] as const)(
      "keeps the general text for a person who is only a %s of the suspended organization",
      async (held) => {
        await expect(
          shown(memberOf({ tenantId: SUSPENDED, role: held })),
        ).resolves.toEqual(GENERAL);
      },
    );

    it("keeps the general text when the person's own membership has ended, though they are still a donor there", async () => {
      await expect(
        shown(
          memberOf(
            { tenantId: SUSPENDED, role, revoked: true },
            { tenantId: SUSPENDED, role: "donor" },
          ),
        ),
      ).resolves.toEqual(GENERAL);
    });

    it("keeps the general text when the database asks for a new staff sign-in first", async () => {
      await expect(
        shown({
          ...memberOf({ tenantId: SUSPENDED, role }),
          staffProofDue: true,
        }),
      ).resolves.toEqual(GENERAL);
    });
  },
);

describe.each([MISSIONARY, STAFF])(
  "the refusals $surface does not take for a suspension on the organization's own name",
  (surface) => {
    const { role } = surface;
    const { GENERAL } = texts(surface);

    it.each([
      [
        "the database asks for a new staff sign-in first",
        {
          ...memberOf({ tenantId: SUSPENDED, role }),
          staffProofDue: true,
        },
      ],
      [
        "the person holds several live rows there",
        memberOf(
          { tenantId: SUSPENDED, role },
          { tenantId: SUSPENDED, role: "donor" },
        ),
      ],
    ] satisfies [string, Visitor][])(
      "keeps the general text when %s",
      async (_case, visitor) => {
        await expect(
          shownOn(surface, { ...visitor, nameTenantId: SUSPENDED }),
        ).resolves.toEqual(GENERAL);
        expect(pages.reads).toContain(RESOLVE);
      },
    );
  },
);

describe.each(CORE_ADDRESSES)("the donor portal on $address", ({ at }) => {
  it("keeps the general text when an active donor membership still opens it", async () => {
    await expect(
      shownOn(DONOR, {
        ...at,
        ...memberOf(
          { tenantId: SUSPENDED, role: "donor" },
          { tenantId: ACTIVE, role: "donor" },
        ),
      }),
    ).resolves.toEqual(texts(DONOR).GENERAL);
  });

  it("tells a donor of two suspended organizations, whom the portal sends here", async () => {
    await expect(
      shownOn(DONOR, {
        ...at,
        ...memberOf(
          { tenantId: SUSPENDED, role: "donor" },
          { tenantId: OTHER_SUSPENDED, role: "donor" },
        ),
      }),
    ).resolves.toEqual(texts(DONOR).TOLD);
  });
});

describe("the donor no-access page where every organization has its own donor address", () => {
  const BARE =
    "Open your donor account from your organization’s website, or from an email it sent you.";

  const donorAt = (...tenants: string[]) =>
    memberOf(
      ...tenants.map((tenantId) => ({ tenantId, role: "donor" as const })),
    );

  const bare = async (visitor: Visitor) =>
    (
      await pages.read(
        { ...visitor, accountTenantId: null },
        <DonorNoAccessPage />,
      )
    ).main.textContent;

  it("says the same to everybody on the bare address, and reads nothing", async () => {
    const stranger = await bare({ session: "none", rows: [] });
    expect(stranger).toContain(BARE);
    expect(stranger).toContain("Email me the address of my account");
    expect(namesSuspension(stranger)).toBe(false);

    for (const visitor of [
      memberOf(),
      donorAt(ACTIVE),
      donorAt(SUSPENDED),
      donorAt(SUSPENDED, OTHER_SUSPENDED),
    ]) {
      await expect(bare(visitor)).resolves.toBe(stranger);
      expect(pages.reads).toEqual([]);
    }
  });

  it("tells a donor of a suspended organization so on that organization's own address, and nothing about another", async () => {
    const visitor = donorAt(SUSPENDED, OTHER_SUSPENDED, ACTIVE);
    const { TOLD, GENERAL } = texts(DONOR);
    await expect(
      shownOn(DONOR, { ...visitor, accountTenantId: SUSPENDED }),
    ).resolves.toEqual(TOLD);
    await expect(
      shownOn(DONOR, { ...visitor, accountTenantId: ACTIVE }),
    ).resolves.toEqual(GENERAL);
    await expect(
      shownOn(DONOR, { ...donorAt(SUSPENDED), accountTenantId: ACTIVE }),
    ).resolves.toEqual({
      heading: "No giving history yet",
      says: [],
      namesSuspension: false,
    });
    expect(document.body.textContent).toContain(
      `${ADDRESS_ORGANIZATION} has no giving history to show for visitor@example.test yet.`,
    );
  });
});
