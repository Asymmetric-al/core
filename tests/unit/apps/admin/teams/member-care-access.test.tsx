// @vitest-environment jsdom
import { withAppBasePath } from "@asym/database/app-base-path";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { OrganizationChooser } from "@asym/ui/components/auth/organization-chooser";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MEMBER_CARE_EXPLANATION } from "../../../../../apps/admin/app/(app)/settings/teams/member-care-access";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

async function loadScreen() {
  vi.resetModules();

  const [{ DocumentScopeProvider }, { MCProvider }, { default: TeamsPage }] =
    await Promise.all([
      import("@asym/database/document-scope"),
      import("@asym/lib/mission-control/context"),
      import("../../../../../apps/admin/app/(app)/settings/teams/page-client"),
    ]);

  return { DocumentScopeProvider, MCProvider, TeamsPage };
}

const assign = vi.fn<(href: string) => void>();
const documentLocation = window.location;

function stubLocation() {
  vi.stubGlobal("location", {
    assign,
    reload: vi.fn<() => void>(),
    replace: vi.fn<(href: string) => void>(),
    origin: documentLocation.origin,
    protocol: documentLocation.protocol,
    host: documentLocation.host,
    hostname: documentLocation.hostname,
    port: documentLocation.port,
    get href() {
      return documentLocation.href;
    },
    get pathname() {
      return documentLocation.pathname;
    },
    get search() {
      return documentLocation.search;
    },
    get hash() {
      return documentLocation.hash;
    },
  });
}

const TENANT = "00000000-0000-4000-8000-000000000001";
const CARE_ROUTE = "/api/admin/members/member-care";

type Row = {
  id: string;
  membership_id: string;
  user_id: string;
  tenant_id: string;
  display_name: string;
  email: string;
  role: string;
  staff_role: string | null;
  is_tenant_admin: boolean;
  updated_at: string;
};

function member(
  user: string,
  name: string,
  staffRole: string | null,
  extra: Partial<Row> = {},
): Row {
  return {
    id: user,
    membership_id: `m-${user}-${staffRole}`,
    user_id: user,
    tenant_id: TENANT,
    display_name: name,
    email: `${user}@example.org`,
    role: "staff",
    staff_role: staffRole,
    is_tenant_admin: false,
    updated_at: "2026-12-23T09:00:00.000Z",
    ...extra,
  };
}

const me = member("u-self", "Ada Admin", "development", {
  membership_id: "m-self",
  role: "admin",
  is_tenant_admin: true,
});

const myCare = member("u-self", "Ada Admin", "member_care");
const myFinance = member("u-self", "Ada Admin", "finance");
const zoe = member("u-zoe", "Zoe Staff", "member_care");

const zoeFinance = member("u-zoe", "Zoe Staff", "finance");

const colleague = member("u-ben", "Ben Second", "hr", {
  role: "admin",
  is_tenant_admin: true,
});

let client: QueryClient;
let readUsers: () => Promise<Response>;
let answerCare: (body: unknown) => Promise<Response>;
const asked = vi.fn<(body: unknown) => void>();

const people =
  (...users: Row[]) =>
  async () =>
    Response.json({ users });

const accepted = (enabled: boolean) => async () =>
  Response.json({
    result: {
      changed: true,
      enabled,
      tenant_id: TENANT,
      user_id: "u-self",
      membership_id: myCare.membership_id,
    },
  });

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  assign.mockReset();
  stubLocation();
  asked.mockReset();
  readUsers = people(me);
  answerCare = accepted(true);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.split("?")[0];

    if (path === withAppBasePath("/api/admin/users")) {
      return await readUsers();
    }

    if (path === withAppBasePath("/api/admin/members/invitations")) {
      return Response.json({ invitations: [] });
    }

    if (path === withAppBasePath(CARE_ROUTE) && init?.method === "POST") {
      const body: unknown = await new Response(init.body).json();
      asked(body);

      return await answerCare(body);
    }

    return Response.json({ user: { id: "u-self", email: "ada@example.org" } });
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function show({ prefix = `/${TENANT}`, canManageMembers = true } = {}) {
  window.history.replaceState(null, "", `${prefix}/settings/teams`);

  const { DocumentScopeProvider, MCProvider, TeamsPage } = await loadScreen();

  const scope = {
    userId: "u-self",
    tenantId: TENANT,
    assignmentId: "m-self",
    addressPrefix: prefix,
  };

  const mission = {
    state: createMCBootstrapState({
      role: canManageMembers ? "admin" : "finance",
      canManageMembers,
      currentMembershipId: "m-self",
      userId: "u-self",
      tenantId: TENANT,
      email: "ada@example.org",
    }),
    pathname: `${prefix}/settings/teams`,
  };

  return render(
    <DocumentScopeProvider
      scope={scope}
      segment={prefix === "" ? "/settings" : undefined}
    >
      <QueryClientProvider client={client}>
        <PathnameContext.Provider value={mission.pathname}>
          <MCProvider initialState={mission.state}>
            <TeamsPage />
          </MCProvider>
        </PathnameContext.Provider>
      </QueryClientProvider>
    </DocumentScopeProvider>,
  );
}

const section = () =>
  within(screen.getByRole("region", { name: "Member Care access" }));

const status = () => section().getByRole("status").textContent;

const names = () =>
  section()
    .queryAllByRole("listitem")
    .map((item) => item.textContent);

async function openGive() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Give me Member Care access" }),
  );

  return within(await screen.findByRole("dialog"));
}

async function submitGive() {
  const dialog = await openGive();

  fireEvent.change(dialog.getByLabelText("Reason"), {
    target: { value: "Our families" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Give me access" }));

  return dialog;
}

describe("who has Member Care access", () => {
  it("explains why an administrator does not have it, and says when nobody does", async () => {
    await show();
    await waitFor(() => expect(status()).toBe("Nobody has Member Care access"));
    expect(
      section().getByText(/being an administrator does not open/),
    ).toBeTruthy();
    expect(names()).toEqual([]);
  });

  it("counts and names one person", async () => {
    readUsers = people(me, zoe);
    await show();
    await waitFor(() =>
      expect(status()).toBe("1 person has Member Care access"),
    );
    expect(names()).toEqual(["Zoe Staff"]);
  });

  it("counts a person with two roles once, an administrator whose own role is Member care, and nobody else", async () => {
    readUsers = people(
      me,
      myCare,
      zoe,
      zoeFinance,
      member("u-cy", "Cy Both", "member_care", {
        role: "admin",
        is_tenant_admin: true,
      }),
      member("u-mis", "Mo Field", null, { role: "missionary" }),
      member("u-hr", "Hana Staff", "hr"),
    );
    await show({ prefix: `/${TENANT}~development` });
    await waitFor(() =>
      expect(status()).toBe("3 people have Member Care access"),
    );
    expect(names().toSorted()).toEqual([
      "Ada Admin (you)",
      "Cy Both",
      "Zoe Staff",
    ]);
  });

  it("shows no number and no button while the list loads", async () => {
    const pending = Promise.withResolvers<Response>();
    readUsers = () => pending.promise;
    await show();
    expect(status()).toBe("Checking who has Member Care access…");
    expect(
      screen.queryByRole("button", { name: "Give me Member Care access" }),
    ).toBeNull();
    pending.resolve(Response.json({ users: [me] }));
    await waitFor(() => expect(status()).toBe("Nobody has Member Care access"));
  });

  it("shows no number and no button when the list cannot be read", async () => {
    readUsers = async () => Response.json({}, { status: 500 });
    await show();
    await waitFor(() =>
      expect(status()).toBe("Who has Member Care access couldn’t be read."),
    );
    expect(
      screen.queryByRole("button", { name: "Give me Member Care access" }),
    ).toBeNull();
  });

  it("is not shown to staff who cannot manage members", async () => {
    readUsers = people(zoe);
    await show({ canManageMembers: false });
    await screen.findByText("Zoe Staff");
    expect(
      screen.queryByRole("region", { name: "Member Care access" }),
    ).toBeNull();
  });
});

describe("taking the role", () => {
  it("offers no button beside another administrator, and says what to ask for", async () => {
    readUsers = people(me, colleague);
    await show();
    await expect(
      screen.findByText(/ask them to invite you with the Member care role/),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Give me Member Care access" }),
    ).toBeNull();
  });

  it("explains the second role, naming the administrator role as both screens do", async () => {
    await show();

    const dialog = await openGive();

    expect(dialog.getByText(MEMBER_CARE_EXPLANATION)).toBeTruthy();
    const said = dialog.getByText(/You get a second role/).textContent;
    expect(said).toContain(
      "Development (Fundraising in the members list) is your administrator role",
    );
    expect(said).toContain("Member care opens Member Care");
    expect(dialog.getByText(/records this change/)).toBeTruthy();
  });

  it.each(["development", "finance", "hr", "mobilizer"] as const)(
    "names the %s role with the word the role choice shows",
    async (subRole) => {
      readUsers = people({ ...me, staff_role: subRole });
      await show();

      const dialog = await openGive();

      const named = [
        ...dialog.getByText(/You get a second role/).querySelectorAll("strong"),
      ].map((word) => word.textContent);

      cleanup();

      render(
        <OrganizationChooser
          organizations={[
            {
              tenantId: TENANT,
              name: "Small Org",
              options: [
                { subRole, href: "/a" },
                { subRole: "member_care", href: "/b" },
              ],
            },
          ]}
        />,
      );
      expect(
        screen.getAllByRole("link").map((link) => link.textContent),
      ).toEqual(named.map((word) => `Small Org: ${word}`));
      expect(named).toHaveLength(2);
    },
  );

  it.each([
    [`/${TENANT}`, `/${TENANT}~development/settings/teams`],
    ["", "/~development/settings/teams"],
  ])(
    "from %j loads the page at the administrator's own address",
    async (prefix, address) => {
      await show({ prefix });
      await submitGive();
      await waitFor(() =>
        expect(assign).toHaveBeenCalledExactlyOnceWith(
          withAppBasePath(address),
        ),
      );
      expect(asked.mock.calls).toEqual([
        [{ enabled: true, reason: "Our families" }],
      ]);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("keeps the dialog and says why when the answer is a refusal", async () => {
    answerCare = async () =>
      Response.json(
        { error: "Your organization has another administrator." },
        { status: 403 },
      );
    await show();

    const dialog = await submitGive();
    await expect(dialog.findByRole("alert")).resolves.toHaveProperty(
      "textContent",
      "Your organization has another administrator.",
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("reads the list again after a lost answer, and moves on when the role is there", async () => {
    answerCare = async () => {
      readUsers = people(me, myCare);
      throw new TypeError("connection lost");
    };

    await show();
    await submitGive();
    await waitFor(() =>
      expect(assign).toHaveBeenCalledExactlyOnceWith(
        withAppBasePath(`/${TENANT}~development/settings/teams`),
      ),
    );
  });

  it("closes the dialog after a lost answer when the role is there and the address stays the same", async () => {
    readUsers = people(me, myFinance);
    answerCare = async () => {
      readUsers = people(me, myFinance, myCare);
      throw new TypeError("connection lost");
    };

    await show({ prefix: `/${TENANT}~development` });
    await submitGive();
    await waitFor(() =>
      expect(status()).toBe("1 person has Member Care access"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  });

  it("lets the person try again after a lost answer when the role is not there", async () => {
    answerCare = async () => {
      throw new TypeError("connection lost");
    };

    await show();

    const dialog = await submitGive();
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        dialog.getByRole("button", { name: "Give me access" }),
      ).toHaveProperty("disabled", false),
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows no number while a lost answer cannot be checked", async () => {
    answerCare = async () => {
      readUsers = async () => Response.json({}, { status: 500 });
      throw new TypeError("connection lost");
    };

    await show();

    const dialog = await submitGive();
    await dialog.findByRole("button", { name: "Reload members" });
    expect(document.body.textContent).not.toMatch(
      /(Nobody has|person has|people have) Member Care access/,
    );
  });
});

describe("with the role", () => {
  it.each([
    [`/${TENANT}~development`, `/${TENANT}~member_care/care`],
    ["/~development", "/~member_care/care"],
  ])("from %s opens Member Care under the other role", async (prefix, href) => {
    readUsers = people(me, myCare);
    await show({ prefix });

    const link = await screen.findByRole("link", { name: "Open Member Care" });

    expect(link.getAttribute("href")).toBe(withAppBasePath(href));
    expect(
      screen.queryByRole("button", { name: "Give me Member Care access" }),
    ).toBeNull();
  });

  it("opens Member Care at the present address when the administrator role is itself Member care", async () => {
    readUsers = people({ ...me, staff_role: "member_care" });
    await show();

    const link = await screen.findByRole("link", { name: "Open Member Care" });

    expect(link.getAttribute("href")).toBe(withAppBasePath(`/${TENANT}/care`));
    expect(
      screen.queryByRole("button", { name: "Give up Member Care" }),
    ).toBeNull();
  });

  it.each([1280, 390])(
    "at %i pixels gives it up from the person's own row, also beside another administrator",
    async (width) => {
      vi.stubGlobal("innerWidth", width);
      readUsers = people(me, myCare, colleague);
      answerCare = accepted(false);
      await show({ prefix: `/${TENANT}~development` });
      fireEvent.click(
        await screen.findByRole("button", { name: "Give up Member Care" }),
      );
      expect(
        screen.queryByText("You can’t revoke your own membership."),
      ).toBeNull();
      const dialog = within(await screen.findByRole("dialog"));
      fireEvent.change(dialog.getByLabelText("Reason"), {
        target: { value: "Handed over" },
      });
      fireEvent.click(
        dialog.getByRole("button", { name: "Give up Member Care" }),
      );
      await waitFor(() =>
        expect(assign).toHaveBeenCalledExactlyOnceWith(
          withAppBasePath(`/${TENANT}/settings/teams`),
        ),
      );
      expect(asked.mock.calls).toEqual([
        [{ enabled: false, reason: "Handed over" }],
      ]);
    },
  );

  it("closes the dialog after a lost answer when the role is gone and the address stays the same", async () => {
    readUsers = people(me, myFinance, myCare);
    answerCare = async () => {
      readUsers = people(me, myFinance);
      throw new TypeError("connection lost");
    };

    await show({ prefix: `/${TENANT}~development` });
    fireEvent.click(
      await screen.findByRole("button", { name: "Give up Member Care" }),
    );
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Reason"), {
      target: { value: "Handed over" },
    });
    fireEvent.click(
      dialog.getByRole("button", { name: "Give up Member Care" }),
    );
    await waitFor(() => expect(status()).toBe("Nobody has Member Care access"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(asked).toHaveBeenCalledOnce();
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("the explanation where the role is given to others", () => {
  async function choose(
    dialog: Pick<typeof screen, "getByRole">,
    name: string,
  ) {
    fireEvent.click(dialog.getByRole("combobox", { name: "Staff sub-role" }));
    const option = await screen.findByRole("option", { name });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  }

  it.each(["Invite member", "Change role for Hana Staff"])(
    "%s explains Member care when it is chosen, and only then",
    async (button) => {
      readUsers = people(me, member("u-hr", "Hana Staff", "hr"));
      await show();
      await screen.findByText("Hana Staff");
      fireEvent.click(screen.getByRole("button", { name: button }));
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.queryByText(MEMBER_CARE_EXPLANATION)).toBeNull();
      await choose(dialog, "Member care");
      const hint = await dialog.findByText(MEMBER_CARE_EXPLANATION);
      expect(
        dialog
          .getByRole("combobox", { name: "Staff sub-role" })
          .getAttribute("aria-describedby"),
      ).toContain(hint.id);
      await choose(dialog, "Finance");
      await waitFor(() =>
        expect(dialog.queryByText(MEMBER_CARE_EXPLANATION)).toBeNull(),
      );
    },
  );
});
