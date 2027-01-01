// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { isRedirectError } from "next/dist/client/components/redirect-error";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isValidElement } from "react";
import { isAsyncFunction } from "node:util/types";
import {
  readWebStudioCookie,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../../packages/auth/web-studio";

/**
 * The organization choice inside Web Studio (plan 5.2; AL-2675, WP2b slice
 * C). A person with several staff rows picks one; the choice is checked
 * against their live rows before the signed cookie is set, scoped to
 * `/web-studio`, and they go back where they were inside Web Studio.
 */

const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";

type Cookie = { name: string; value: string };

type ChoiceState = {
  signedIn:
    | { kind: "signed_out" }
    | {
        kind: "signed_in";
        userId: string;
        assignments: ReturnType<typeof row>[];
        organizationNames: Map<string, string>;
      };
};

let signedIn: ChoiceState["signedIn"];
let cookiesSet: Cookie[];

const session = JSON.stringify({
  access_token: "studio-access",
  refresh_token: "studio-refresh",
  expires_at: 4_102_444_800,
  user: { id: USER, email: "staff@example.org" },
});

const unexpected: string[] = [];

function provideSession() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  unexpected.length = 0;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      unexpected.push(input instanceof Request ? input.url : input.toString());
      const request = new Request(input, init);
      const operation = `${request.method} ${request.url}`;

      if (
        signedIn.kind === "signed_in" &&
        request.headers.get("authorization") === "Bearer studio-access"
      ) {
        if (operation === "GET https://example.supabase.co/auth/v1/user") {
          unexpected.pop();

          return Response.json({ id: USER, email: "staff@example.org" });
        }

        if (
          operation ===
          "POST https://example.supabase.co/rest/v1/rpc/current_user_assignments"
        ) {
          unexpected.pop();

          return Response.json(
            signedIn.assignments.map((assignmentRow) => ({
              id: assignmentRow.assignmentId,
              user_id: assignmentRow.userId,
              tenant_id: assignmentRow.tenantId,
              role: assignmentRow.membershipRole,
              staff_role: assignmentRow.staffRole,
              is_tenant_admin: assignmentRow.isTenantAdmin,
              updated_at: assignmentRow.revision,
            })),
          );
        }

        if (
          operation ===
          "POST https://example.supabase.co/rest/v1/rpc/current_user_organizations"
        ) {
          unexpected.pop();

          return Response.json(
            Array.from(signedIn.organizationNames, ([tenant_id, name]) => ({
              tenant_id,
              name,
            })),
          );
        }
      }

      throw new Error(operation);
    },
  );
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The organization chooser has no live Next render lifecycle to resolve connection before the session read.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Exercise signed-in and signed-out choices and record cookie writes without a Next action request store.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: () => undefined,
    getAll: () =>
      signedIn.kind === "signed_in"
        ? [{ name: "__Host-sb-example-auth-token", value: session }]
        : [],
    set: (cookie: Cookie) => cookiesSet.push(cookie),
  }),
  // Slice A's redirect reads the proxy's address prefix; Web Studio has none.
  headers: async () => new Headers(),
}));

const { chooseWebStudioOrganization } =
  await import("../../../../apps/admin/app/(auth)/web-studio/organization/actions");

const { OrganizationChooser } =
  await import("../../../../packages/ui/components/auth/organization-chooser");

const { default: WebStudioOrganizationPage } =
  await import("../../../../apps/admin/app/(auth)/web-studio/organization/page");

function row(id: string, tenantId: string, membershipRole = "staff") {
  return {
    assignmentId: id,
    userId: USER,
    tenantId,
    revision: "r",
    membershipRole,
    staffRole: membershipRole === "staff" ? "development" : null,
    isTenantAdmin: false,
  };
}

function form(fields: Record<string, string>) {
  const data = new FormData();

  for (const [key, value] of Object.entries(fields)) {
    data.set(key, value);
  }

  return data;
}

async function choose(fields: Record<string, string>) {
  try {
    await chooseWebStudioOrganization(form(fields));
  } catch (error) {
    if (!isRedirectError(error)) {
      throw error;
    }

    const target = getURLFromRedirectError(error);

    if (target !== null) {
      return target;
    }

    throw error;
  }

  throw new Error("expected a redirect");
}

beforeEach(() => {
  signedIn = {
    kind: "signed_in",
    userId: USER,
    assignments: [
      row(A, TA),
      row(B, TB),
      row("00000000-0000-4000-8000-0000000000b2", TB, "donor"),
    ],
    organizationNames: new Map([
      [TA, "Alpha Mission"],
      [TB, "Bravo Mission"],
    ]),
  };
  cookiesSet = [];
  provideSession();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
  }
});

function isAsyncPage(
  value: React.ReactElement["type"],
): value is (props: unknown) => Promise<React.ReactNode> {
  return isAsyncFunction(value);
}

/**
 * Renders the chooser page as Next would: its Suspense boundary holds the
 * async part, which is called here like the server component it is.
 */
async function openChooserPage(params: Record<string, string>) {
  const page: React.ReactElement<React.PropsWithChildren> =
    WebStudioOrganizationPage({
      searchParams: Promise.resolve(params),
    });

  const choices = page.props.children;

  if (!isValidElement(choices) || !isAsyncPage(choices.type)) {
    throw new Error("Expected the chooser's async page content");
  }

  try {
    const result = await choices.type(choices.props);

    if (!isValidElement(result)) {
      throw new Error("Expected the chooser page to render an element");
    }

    return result;
  } catch (error) {
    if (!isRedirectError(error)) {
      throw error;
    }

    const target = getURLFromRedirectError(error);

    if (target !== null) {
      return target;
    }

    throw error;
  }
}

describe("choosing an organization inside Web Studio", () => {
  it("sets the signed cookie for a row the person holds, scoped to /web-studio, and returns to the page", async () => {
    const target = await choose({
      tenant: TB,
      assignment: B,
      next: "/web-studio/collections/pages?limit=10",
    });

    expect(target).toBe("/web-studio/collections/pages?limit=10");
    expect(cookiesSet).toHaveLength(2);
    expect(cookiesSet[1]).toMatchObject({
      name: "asym_clipboard_reset",
      value: "1",
    });
    const [cookie] = cookiesSet;
    assert.isDefined(cookie);
    expect(cookie).toMatchObject({
      name: WEB_STUDIO_TENANT_COOKIE,
      httpOnly: true,
      sameSite: "strict",
      path: "/web-studio",
    });
    await expect(
      readWebStudioCookie(cookie.value, "unit-test-payload-secret"),
    ).resolves.toEqual({
      kind: "selected",
      selection: { tenantId: TB, assignmentId: B },
    });
  });

  it("sets nothing for a row the person does not hold, a donor row, or a row in another tenant", async () => {
    for (const fields of [
      { tenant: TB, assignment: "00000000-0000-4000-8000-0000000000ff" },
      { tenant: TB, assignment: "00000000-0000-4000-8000-0000000000b2" },
      { tenant: TA, assignment: B },
      { tenant: "acme", assignment: "x" },
    ]) {
      // Back to the chooser, which says the choice did not go through
      // (council C11).
      await expect(choose({ ...fields, next: "/web-studio" })).resolves.toBe(
        "/web-studio/organization?next=%2Fweb-studio&refused=1",
      );
    }

    expect(cookiesSet).toEqual([]);
  });

  it("only ever returns inside Web Studio", async () => {
    for (const next of [
      "https://evil.example/web-studio",
      "//evil.example/web-studio",
      "/\\evil.example/web-studio",
      "/\\/evil.example/web-studio",
      "\\\\evil.example/web-studio",
      "/%2F%2Fevil.example/web-studio",
      "/web-studio//evil.example",
      "/web-studio/%5Cevil.example",
      "/",
      "/api/admin/missionaries",
      "/web-studio/api/pages",
      "/web-studio/organization",
      "",
    ]) {
      await expect(choose({ tenant: TA, assignment: A, next })).resolves.toBe(
        "/web-studio",
      );
    }
  });

  it("sends a signed-out person to sign in and back to this choice and page", async () => {
    signedIn = { kind: "signed_out" };
    await expect(
      choose({
        tenant: TA,
        assignment: A,
        next: "/web-studio/collections/pages",
      }),
    ).resolves.toBe(
      `/login?next=${encodeURIComponent(
        "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages",
      )}`,
    );
  });
});

describe("the chooser page (council C11)", () => {
  it("keeps the return address when it sends a signed-out person to sign in", async () => {
    signedIn = { kind: "signed_out" };
    await expect(
      openChooserPage({ next: "/web-studio/collections/pages?limit=10" }),
    ).resolves.toBe(
      `/login?next=${encodeURIComponent(
        "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages%3Flimit%3D10",
      )}`,
    );
    // A return address outside Web Studio is dropped, as everywhere else.
    await expect(openChooserPage({ next: "//evil.example" })).resolves.toBe(
      `/login?next=${encodeURIComponent("/web-studio/organization?next=%2Fweb-studio")}`,
    );
  });

  it("says when the last choice did not go through", async () => {
    const chooser = await openChooserPage({
      next: "/web-studio",
      refused: "1",
    });

    render(chooser);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/That choice didn’t go through/);
    expect(alert.textContent).toMatch(/Choose again/);
  });

  it("asks for confirmation after a refusal when only one staff choice remains", async () => {
    signedIn = {
      kind: "signed_in",
      userId: USER,
      assignments: [row(A, TA), row(B, TB, "donor")],
      organizationNames: new Map([
        [TA, "Alpha Mission"],
        [TB, "Bravo Mission"],
      ]),
    };

    render(await openChooserPage({ refused: "1", from: TB }));

    expect(
      screen.getByRole("button", { name: "Open Alpha Mission" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Bravo Mission/)).toBeNull();
    const message = screen.getByRole("alert").textContent;
    expect(message).toMatch(/Confirm the organization/i);
    expect(message).not.toMatch(/role|list/i);
    const exit = screen.getByRole("link", { name: "Back to Mission Control" });
    expect(exit.getAttribute("href")).toBe("/");
    expect(exit.closest("form")).toBeNull();
  });

  it("shows no such message on a first visit", async () => {
    const chooser = await openChooserPage({ next: "/web-studio" });
    render(chooser);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Council on the joined release, JC3: a link from Mission Control names
  // the organization and row it was opened in; when Web Studio works in
  // another, or under another role of the same organization, or in none yet,
  // the proxy sends the person here instead of switching. The sentence is
  // true in each (check of the fix lists, JR7).
  it("offers first the organization the person came from in Mission Control, and says in one sentence why it asks", async () => {
    const chooser = await openChooserPage({ next: "/web-studio", from: TB });
    render(chooser);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Bravo Mission", "Alpha Mission"]);
    expect(screen.getByRole("alert").textContent).toBe(
      "You came from Bravo Mission in Mission Control. Web Studio asks before it changes the organization or the role it works in.",
    );
  });

  it("says nothing of an organization the person holds no staff row in", async () => {
    const chooser = await openChooserPage({
      next: "/web-studio",
      from: "00000000-0000-0000-0000-000000000009",
    });

    render(chooser);
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual(["Alpha Mission", "Bravo Mission"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the chooser's Web Studio form", () => {
  it.each([
    {
      subRole: null,
      heading: "Confirm organization",
      label: "Open Alpha Mission",
    },
    {
      subRole: "finance" as const,
      heading: "Confirm Alpha Mission",
      label: /^Alpha Mission:\s*Finance$/,
    },
  ])(
    "confirms one available assignment with $label",
    ({ subRole, heading, label }) => {
      render(
        <OrganizationChooser
          organizations={[
            {
              tenantId: TA,
              name: "Alpha Mission",
              options: [{ subRole, assignmentId: A }],
            },
          ]}
          choose={{ action: vi.fn(), next: "/web-studio" }}
        />,
      );
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    },
  );

  it("offers each organization as a form that posts the tenant, row and return address", () => {
    const action = vi.fn();
    render(
      <OrganizationChooser
        organizations={[
          {
            tenantId: TA,
            name: "Alpha Mission",
            options: [{ subRole: null, assignmentId: A }],
          },
          {
            tenantId: TB,
            name: "Bravo Mission",
            options: [{ subRole: null, assignmentId: B }],
          },
        ]}
        choose={{ action, next: "/web-studio/collections/pages" }}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "Choose an organization" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Web Studio works in one organization at a time/),
    ).toBeTruthy();

    const button = screen.getByRole("button", {
      // Named once, as every chooser option is (slice A, council A13).
      name: /^Open Bravo Mission$/,
    });

    const formElement = button.closest("form");
    assert.isNotNull(formElement);
    const fields = Object.fromEntries(new FormData(formElement).entries());
    expect(fields).toEqual({
      tenant: TB,
      assignment: B,
      next: "/web-studio/collections/pages",
    });
    expect(within(formElement).queryByRole("link")).toBeNull();
  });

  it("shows that a posted choice is opening and takes no second press", async () => {
    // The action never settles, as while the server is still answering.
    const action = vi.fn(() => new Promise<void>(() => {}));
    render(
      <OrganizationChooser
        organizations={[
          {
            tenantId: TA,
            name: "Alpha Mission",
            options: [{ subRole: null, assignmentId: A }],
          },
          {
            tenantId: TB,
            name: "Bravo Mission",
            options: [{ subRole: null, assignmentId: B }],
          },
        ]}
        choose={{ action, next: "/web-studio" }}
      />,
    );

    const bravo = screen.getByRole<HTMLButtonElement>("button", {
      name: /Bravo Mission/,
    });

    expect(bravo.disabled).toBe(false);
    bravo.focus();
    fireEvent.click(bravo);

    // Busy and unavailable, but still focusable, so keyboard focus stays on
    // it while the server answers (council r2, minor): a disabled button
    // drops focus in the browser.
    await waitFor(() =>
      expect(bravo.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(bravo.disabled).toBe(false);
    expect(document.activeElement).toBe(bravo);
    expect(bravo.getAttribute("aria-busy")).toBe("true");
    expect(bravo.querySelector("svg")).not.toBeNull();
    expect(action).toHaveBeenCalledOnce();
    fireEvent.click(bravo);
    expect(action).toHaveBeenCalledOnce();
  });
});

const { WebsiteChooser } =
  await import("../../../../apps/admin/app/(auth)/web-studio/organization/website-chooser");

describe("the website step inside the Studio chooser", () => {
  const options = {
    organization: "Alpha Mission",
    tenantId: TA,
    assignmentId: A,
    next: "/web-studio/collections/pages?limit=20",
    refused: false,
    canSwitchOrganization: true,
  };

  it("goes back to organization choice when the website step has no current membership", async () => {
    await expect(
      openChooserPage({ website: "1", next: options.next }),
    ).resolves.toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages%3Flimit%3D20&refused=1",
    );
    expect(cookiesSet).toEqual([]);
  });

  it("offers one named button for each website and sends the choice only in the form", () => {
    const websites = [
      { id: "first", label: "alpha.example.org" },
      { id: "second", label: "Site 2" },
    ];

    render(<WebsiteChooser {...options} websites={websites} />);
    expect(
      screen.getByRole("heading", { name: "Choose a website" }),
    ).toBeTruthy();
    expect(screen.getByText(/Alpha Mission/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    for (const { id, label } of websites) {
      const button = screen.getByRole("button", { name: `Open ${label}` });
      const container = button.closest("form");
      assert.isNotNull(container);
      const data = new FormData(container);
      expect(data.get("website")).toBe(id);
      expect(data.get("tenant")).toBe(TA);
      expect(data.get("assignment")).toBe(A);
      expect(data.get("next")).toBe(options.next);
    }
  });

  it("identifies the current website and skips a redundant organization choice", () => {
    const { rerender } = render(
      <WebsiteChooser
        {...options}
        canSwitchOrganization={false}
        currentWebsite="second"
        websites={[
          { id: "first", label: "Site 1" },
          { id: "second", label: "Site 2" },
        ]}
      />,
    );

    const current = screen.getByText("Current website").closest("li");
    assert.isNotNull(current);
    expect(
      within(current).getByRole("button", { name: "Open Site 2" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Back to organizations" }),
    ).toBeNull();

    rerender(
      <WebsiteChooser
        {...options}
        websites={[]}
        canSwitchOrganization={false}
      />,
    );
    expect(
      screen
        .getByRole("link", { name: "Open Web Studio" })
        .getAttribute("href"),
    ).toBe("/web-studio");
  });

  it("names no former website when a choice is refused and asks for confirmation", () => {
    render(
      <WebsiteChooser
        {...options}
        websites={[{ id: "first", label: "Site 1" }]}
        refused
      />,
    );

    expect(screen.getByRole("alert").textContent).toMatch(/Choose again/);
    expect(screen.getByRole("button", { name: "Open Site 1" })).toBeTruthy();
  });

  it("offers a retry on a failed read, with a safe way back on an empty list", () => {
    const { rerender } = render(
      <WebsiteChooser {...options} websites={null} />,
    );

    expect(screen.getByRole("alert").textContent).toMatch(/couldn’t check/);
    expect(
      screen.getByRole("link", { name: "Try again" }).getAttribute("href"),
    ).toBe(options.next);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<WebsiteChooser {...options} websites={[]} />);
    expect(screen.getByText(/no websites/i)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Back to organizations" })
        .getAttribute("href"),
    ).toBe(
      "/web-studio/organization?next=%2Fweb-studio%2Fcollections%2Fpages%3Flimit%3D20",
    );
  });
});
