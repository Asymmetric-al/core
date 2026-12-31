import { existsSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import {
  findNavDestination,
  getNavItemsByRole,
  getNavSectionsByRole,
  navigation,
} from "../../../../packages/config/navigation";
import {
  isTileAllowed,
  quickActionsForRole,
  tiles,
} from "../../../../packages/config/tiles";
import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

import type { StaffPersona } from "../../../fixtures/staff-personas";

const ADMIN_APP = path.join(import.meta.dirname, "../../../../apps/admin/app");

function session({ role, capabilities }: StaffPersona) {
  return [role, capabilities] as const;
}

const PERSONAS = Object.entries(STAFF_PERSONAS);

/** The admin page file a Mission Control href renders. */
function pageExists(href: string) {
  // Web Studio pages are served by Payload's catch-all route.
  if (href === "/web-studio" || href.startsWith("/web-studio/")) {
    return existsSync(
      path.join(ADMIN_APP, "(payload)/web-studio/[[...segments]]/page.tsx"),
    );
  }

  const segment = href === "/" ? "" : href.slice(1);

  return existsSync(path.join(ADMIN_APP, "(app)", segment, "page.tsx"));
}

describe("Mission Control navigation", () => {
  it("links every destination and sub-page to a page that exists", () => {
    for (const item of navigation) {
      expect(pageExists(item.href), item.href).toBe(true);

      for (const sub of item.items ?? []) {
        expect(pageExists(sub.href), sub.href).toBe(true);
      }
    }
  });

  it("offers the six CRM lists in page order to staff with CRM access and finds each breadcrumb", () => {
    const lists = [
      ["All records", "/crm"],
      ["People", "/crm/people"],
      ["Churches", "/crm/churches"],
      ["Organizations", "/crm/organizations"],
      ["Households", "/crm/households"],
      ["Tasks", "/crm/tasks"],
    ] as const;

    const visible = getNavItemsByRole("staff", ["admin.crm.manage"]).find(
      (item) => item.id === "crm",
    );

    expect(
      visible?.items?.slice(0, 6).map((item) => [item.title, item.href]),
    ).toEqual(lists);
    expect(
      getNavItemsByRole("staff", []).some((item) => item.id === "crm"),
    ).toBe(false);

    for (const [title, href] of lists) {
      expect(findNavDestination(href)).toMatchObject({
        item: { title: "CRM" },
        sub: { title, href },
      });
    }
  });

  it("names each destination once", () => {
    const titles = navigation.map((item) => item.title);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it("groups an administrator's destinations into the sidebar sections (D-18, AL-2678 r2b1: Workers joins the modules after CRM, for every staff role)", () => {
    const sections = getNavSectionsByRole(
      ...session(STAFF_PERSONAS.tenant_admin),
    ).map((group) => ({
      label: group.label,
      ids: group.items.map((item) => item.id),
    }));

    expect(sections).toEqual([
      { label: null, ids: ["home"] },
      {
        label: "Modules",
        ids: [
          "crm",
          "workers",
          "contributions",
          "accounting",
          "field-accounts",
          "reports",
          "feed",
          "mobilize",
        ],
      },
      {
        label: "Tools",
        ids: [
          "web-studio",
          "email",
          "pdf",
          "tasks",
          "support",
          "events",
          "automations",
        ],
      },
      { label: "System", ids: ["admin"] },
    ]);
  });

  it("shows a role only the destinations it works in", () => {
    const ids = getNavSectionsByRole(
      ...session(STAFF_PERSONAS.finance),
    ).flatMap((group) => group.items.map((item) => item.id));

    expect(ids).toContain("contributions");
    expect(ids).toContain("crm");
    expect(ids).not.toContain("care");
    expect(ids).not.toContain("admin");
  });

  it("offers Workers to every staff role, with no capability, at /workers and its records (AL-2678 r2b1, R-P7)", () => {
    for (const [name, persona] of PERSONAS) {
      expect(
        getNavItemsByRole(...session(persona)).map((item) => item.id),
        name,
      ).toContain("workers");
    }

    expect(getNavItemsByRole("staff").map((item) => item.id)).toContain(
      "workers",
    );

    const workers = navigation.find((item) => item.id === "workers");
    expect(workers).toMatchObject({
      title: "Workers",
      href: "/workers",
      section: "modules",
    });
    expect(workers?.requiredCapability).toBeUndefined();
    expect(findNavDestination("/workers")?.item.id).toBe("workers");
    expect(
      findNavDestination("/workers/00000000-0000-4000-8000-000000000001")?.item
        .id,
    ).toBe("workers");
  });

  it("offers Accounting only with accounting.view, whatever the role (AL-1041)", () => {
    const offered = (role: "staff" | "admin", capabilities: string[]) =>
      getNavItemsByRole(role, capabilities).some(
        (item) => item.id === "accounting",
      );

    expect(offered("staff", ["accounting.view"])).toBe(true);
    expect(offered("admin", ["accounting.view"])).toBe(true);
    expect(offered("staff", ["contributions.manage_receipts"])).toBe(false);
    expect(offered("admin", [])).toBe(false);
    expect(findNavDestination("/accounting")?.item).toMatchObject({
      title: "Accounting",
      section: "modules",
    });
  });

  it("offers Field Accounts only with field_accounts.view, beside Accounting (AL-1134)", () => {
    const offered = (role: "staff" | "admin", capabilities: string[]) =>
      getNavItemsByRole(role, capabilities).some(
        (item) => item.id === "field-accounts",
      );

    expect(offered("staff", ["field_accounts.view"])).toBe(true);
    expect(offered("admin", ["field_accounts.view"])).toBe(true);
    expect(offered("staff", ["accounting.view"])).toBe(false);
    expect(offered("admin", [])).toBe(false);
    expect(findNavDestination("/field-accounts")?.item).toMatchObject({
      title: "Field Accounts",
      section: "modules",
    });

    const order = navigation.map((item) => item.id);
    expect(order.indexOf("field-accounts")).toBe(
      order.indexOf("accounting") + 1,
    );
  });

  it("offers the starting guide only with workspace_guide.manage (AL-2147)", () => {
    const offered = (capabilities: string[]) =>
      getNavItemsByRole("admin", capabilities).some((item) =>
        item.items?.some(({ id }) => id === "admin-starting-guide"),
      );

    expect(offered(["workspace_guide.manage"])).toBe(true);
    expect(offered(["sites.manage"])).toBe(false);
    expect(findNavDestination("/settings/starting-guide")).toMatchObject({
      item: { id: "admin" },
    });
  });

  it("finds the destination and sub-page for a path", () => {
    expect(findNavDestination("/")?.item.id).toBe("home");
    expect(findNavDestination("/crm")).toMatchObject({
      item: { id: "crm" },
      sub: { id: "crm-records" },
    });
    expect(findNavDestination("/crm/notes")).toMatchObject({
      item: { id: "crm" },
      sub: { id: "crm-notes" },
    });
    expect(findNavDestination("/care/directory/abc")).toMatchObject({
      item: { id: "care" },
      sub: { id: "care-directory" },
    });
    expect(findNavDestination("/settings")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-overview" },
    });
    expect(findNavDestination("/settings/teams")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-teams" },
    });
    expect(findNavDestination("/settings/eve")?.sub?.id).not.toBe("admin-eve");
    expect(findNavDestination("/settings/payments")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-payments" },
    });
    expect(findNavDestination("/settings/integrations/resend")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-email-delivery" },
    });
    expect(findNavDestination("/admin")).toBeNull();
    expect(findNavDestination("/admin/teams")).toBeNull();
    expect(findNavDestination("/admin/eve")).toBeNull();
    expect(findNavDestination("/contributions/abc")).toMatchObject({
      item: { id: "contributions" },
      sub: null,
    });
    expect(findNavDestination("/crmx")).toBeNull();
  });

  it("offers Support Hub tickets beside its inbox, to the same roles", () => {
    const support = navigation.find((item) => item.id === "support");
    assert.isDefined(support);
    expect(support.items?.map((sub) => sub.href)).toEqual([
      "/support",
      "/support/tickets",
      "/support/reports",
      "/support/settings",
    ]);
    const tickets = support.items?.find((sub) => sub.id === "support-tickets");
    expect(tickets).toMatchObject({ title: "Tickets" });
    expect(tickets?.roles).toBeUndefined();
    expect(findNavDestination("/support/tickets/abc")).toMatchObject({
      item: { id: "support" },
      sub: { id: "support-tickets" },
    });
  });
});

describe("Mission Control search aliases", () => {
  const entries = navigation.flatMap((item) => [
    { title: item.title, keywords: item.keywords },
    ...(item.items ?? []).map((sub) => ({
      title: `${item.title} › ${sub.title}`,
      keywords: sub.keywords,
    })),
  ]);

  it("gives every destination aliases that are trimmed, lowercase and distinct", () => {
    for (const { title, keywords } of entries) {
      expect(keywords?.length ?? 0, title).toBeGreaterThan(0);

      for (const keyword of keywords ?? []) {
        expect(keyword, title).toBe(keyword.trim().toLowerCase());
        expect(keyword.length, title).toBeGreaterThan(0);
        // An alias that repeats the title adds nothing to search.
        expect(keyword, title).not.toBe(title.toLowerCase());
      }

      expect(new Set(keywords).size, title).toBe(keywords?.length);
    }
  });

  it("finds pages by the words staff use for them", () => {
    const keywordsOf = (id: string) =>
      navigation.flatMap((item) =>
        item.id === id
          ? [...(item.keywords ?? [])]
          : (item.items ?? [])
              .filter((sub) => sub.id === id)
              .flatMap((sub) => [...(sub.keywords ?? [])]),
      );

    expect(keywordsOf("contributions")).toEqual(
      expect.arrayContaining(["donations", "gifts", "receipts"]),
    );
    expect(keywordsOf("crm-records")).toContain("contacts");
    expect(keywordsOf("crm-relationships")).toContain("households");
    expect(keywordsOf("support")).toContain("help desk");
    expect(keywordsOf("automations-runs")).toContain("workflows");
    expect(keywordsOf("admin-email-delivery")).toContain("resend");
  });

  it("keeps aliases out of the role filter", () => {
    const support = getNavItemsByRole(
      ...session(STAFF_PERSONAS.member_care),
    ).find((item) => item.id === "support");

    expect(support?.keywords).toEqual(
      navigation.find((item) => item.id === "support")?.keywords,
    );
    expect(
      getNavItemsByRole(...session(STAFF_PERSONAS.tenant_admin))
        .find((item) => item.id === "admin")
        ?.items?.find((sub) => sub.id === "admin-email-delivery")?.keywords,
    ).toBeDefined();
  });
});

describe("Mission Control destinations by role", () => {
  // ADR-0241: Eve is an internal platform-operator tool, never a tenant
  // Mission Control destination, for any role.
  const hrefs = (persona: StaffPersona) =>
    getNavItemsByRole(...session(persona)).flatMap((item) => [
      item.href,
      ...(item.items ?? []).map((sub) => sub.href),
    ]);

  it("offers Eve in navigation and search to no tenant role (ADR-0241)", () => {
    expect(hrefs(STAFF_PERSONAS.tenant_admin)).toContain("/settings");

    for (const [name, persona] of PERSONAS) {
      expect(hrefs(persona), name).not.toContain("/admin");
      expect(hrefs(persona), name).not.toContain("/settings/eve");
      expect(hrefs(persona), name).not.toContain("/admin/eve");
    }
  });

  it("offers Home's Eve shortcut to no tenant role (ADR-0241)", () => {
    const admin = tiles.find((tile) => tile.id === "admin");
    assert.isDefined(admin);

    const labels = (role: Parameters<typeof quickActionsForRole>[1]) =>
      quickActionsForRole(admin, role).map((action) => action.href);

    expect(labels("admin")).not.toContain("/settings/eve");
    expect(labels("admin")).not.toContain("/admin/eve");
    expect(labels("staff")).not.toContain("/settings/eve");
    expect(labels("staff")).not.toContain("/admin/eve");
    expect(labels("staff")).toContain("/settings");
    expect(labels("staff")).not.toContain("/admin");
  });

  it("offers Members in navigation and shortcuts only to who manages members (FR-67)", () => {
    const admin = tiles.find((tile) => tile.id === "admin");
    assert.isDefined(admin);

    const shortcuts = (persona: StaffPersona) =>
      isTileAllowed(admin, ...session(persona))
        ? quickActionsForRole(admin, persona.role).map((action) => action.href)
        : [];

    for (const [name, persona] of PERSONAS) {
      const managesMembers = persona.isTenantAdmin;
      expect(hrefs(persona).includes("/settings/teams"), name).toBe(
        managesMembers,
      );
      expect(shortcuts(persona).includes("/settings/teams"), name).toBe(
        managesMembers,
      );
      expect(hrefs(persona), name).not.toContain("/admin/teams");
      expect(shortcuts(persona), name).not.toContain("/admin/teams");
    }
  });

  it.each([
    ["people.manage_members", ["/settings/teams"]],
    ["payments.manage_account", ["/settings/payments"]],
    [
      "contributions.manage_settings",
      ["/settings/funds", "/settings/approval-policy"],
    ],
    ["sites.manage", ["/settings/sites"]],
    ["workspace_guide.manage", ["/settings/starting-guide"]],
    ["workspace_resources.manage", ["/settings/resource-library"]],
  ])(
    "offers a holder of %s alone just the pages it opens in Administration (FR-67)",
    (capability, pages) => {
      const administration = getNavItemsByRole("staff", [capability]).find(
        (item) => item.id === "admin",
      );

      expect(administration?.items?.map((sub) => sub.href)).toEqual([
        "/settings",
        ...pages,
      ]);
    },
  );

  it("exposes no /admin page href for any role", () => {
    for (const [name, persona] of PERSONAS) {
      expect(
        hrefs(persona).filter(
          (href) => href === "/admin" || href.startsWith("/admin/"),
        ),
        name,
      ).toEqual([]);
    }
  });

  it("offers Member Care only when the active assignment holds care.access", () => {
    expect(
      getNavItemsByRole("admin", ["admin.dashboard.access"]).map(
        (item) => item.id,
      ),
    ).not.toContain("care");
    expect(
      getNavItemsByRole("staff", ["admin.dashboard.access", "care.access"]).map(
        (item) => item.id,
      ),
    ).toContain("care");
  });

  const sitesHrefs = (
    role: Parameters<typeof getNavItemsByRole>[0],
    capabilities?: readonly string[],
  ) =>
    getNavItemsByRole(role, capabilities)
      .flatMap((item) => item.items ?? [])
      .filter((sub) => sub.href === "/settings/sites");

  it("finds the Sites page under Administration (AL-2676 WP3b part 3)", () => {
    expect(findNavDestination("/settings/sites")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-sites", title: "Sites" },
    });
  });

  it("offers Sites last under Administration, only when the active assignment holds sites.manage", () => {
    const withSites = getNavItemsByRole("admin", [
      "admin.dashboard.access",
      "sites.manage",
    ]).find((item) => item.id === "admin");

    expect(withSites?.items?.at(-1)).toMatchObject({
      id: "admin-sites",
      href: "/settings/sites",
      requiredCapability: "sites.manage",
    });
    expect(sitesHrefs("admin", [])).toEqual([]);
    expect(sitesHrefs("admin")).toEqual([]);
    expect(sitesHrefs(...session(STAFF_PERSONAS.finance))).toEqual([]);
  });

  it("offers Import last under CRM, only when the active assignment holds imports.commit (AL-2686)", () => {
    expect(findNavDestination("/crm/imports")).toMatchObject({
      item: { id: "crm" },
      sub: { id: "crm-imports", title: "Import" },
    });

    const importHrefs = (
      role: Parameters<typeof getNavItemsByRole>[0],
      capabilities?: readonly string[],
    ) =>
      getNavItemsByRole(role, capabilities)
        .flatMap((item) => item.items ?? [])
        .filter((sub) => sub.href === "/crm/imports");

    expect(
      getNavItemsByRole(...session(STAFF_PERSONAS.tenant_admin))
        .find((item) => item.id === "crm")
        ?.items?.at(-1),
    ).toMatchObject({
      id: "crm-imports",
      href: "/crm/imports",
      requiredCapability: "imports.commit",
    });
    expect(importHrefs("admin")).toEqual([]);
    expect(importHrefs("admin", ["admin.crm.manage"])).toEqual([]);
    expect(importHrefs(...session(STAFF_PERSONAS.development))).toEqual([]);
  });

  it("finds Funds under Administration, offered only with contributions.manage_settings (AL-2681)", () => {
    expect(findNavDestination("/settings/funds")).toMatchObject({
      item: { id: "admin" },
      sub: { id: "admin-funds", title: "Funds" },
    });

    const fundsHrefs = (
      role: Parameters<typeof getNavItemsByRole>[0],
      capabilities?: readonly string[],
    ) =>
      getNavItemsByRole(role, capabilities)
        .flatMap((item) => item.items ?? [])
        .filter((sub) => sub.href === "/settings/funds");

    expect(
      fundsHrefs("admin", [
        "admin.dashboard.access",
        "contributions.manage_settings",
      ]),
    ).toHaveLength(1);
    expect(fundsHrefs(...session(STAFF_PERSONAS.finance))).toEqual([]);
    expect(fundsHrefs("admin")).toEqual([]);

    const titles = navigation.flatMap((item) =>
      (item.items ?? []).map((sub) => sub.title),
    );

    expect(titles.filter((title) => title.includes("General Fund"))).toEqual(
      [],
    );
  });
});

describe("Mission Control destinations narrowed by their pages", () => {
  it("hands back a destination as configured unless one of its pages narrows access, as Administration's, CRM's and Automations' pages do", () => {
    const narrowed = ["admin", "crm", "automations"];

    const offered = getNavItemsByRole(
      ...session(STAFF_PERSONAS.member_care_tenant_admin),
    );

    const configured = new Map(navigation.map((item) => [item.id, item]));
    const administration = offered.find((item) => item.id === "admin");

    expect(administration).toBeDefined();
    expect(administration).not.toBe(configured.get("admin"));
    expect(administration?.items).toEqual(configured.get("admin")?.items);

    for (const id of narrowed) {
      expect(offered.find((item) => item.id === id)?.items, id).toEqual(
        configured.get(id)?.items,
      );
    }

    expect(offered).toHaveLength(navigation.length);

    for (const item of offered.filter(({ id }) => !narrowed.includes(id))) {
      expect(item).toBe(configured.get(item.id));
    }
  });
});
