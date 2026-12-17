// @vitest-environment jsdom
import { OrganizationChooser } from "@asym/ui/components/auth/organization-chooser";
import { isValidElement } from "react";
import { SessionDocument } from "@asym/database/document-scope";
import * as real from "../../../../apps/admin/app/(auth)/web-studio/organization/actions";
import type { ComponentProps } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resolveAsyncElement } from "../../helpers/resolve-async-element";

const USER = "00000000-0000-4000-8000-0000000000c1";
const TA = "00000000-0000-0000-0000-000000000001";
const A_DEV = "00000000-0000-4000-8000-0000000000a1";
const A_FIN = "00000000-0000-4000-8000-0000000000a2";
const SECRET = "unit-test-web-studio-choice-load";

const state = vi.hoisted(() => ({
  signedIn: {
    kind: "signed_in",
    userId: "",
    assignments: new Array<ReturnType<typeof row>>(),
    organizationNames: new Map<string, string>(),
  },
  headers: new Headers(),
  set: new Array<{ name: string; value: string; path?: string }>(),
}));

const loadDocument = vi.fn();

const actions = {
  choose: vi.fn<(data: FormData) => Promise<void>>(),
  chooseToLoad: vi.fn(real.chooseWebStudioOrganizationToLoad),
};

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

      if (request.headers.get("authorization") === "Bearer studio-access") {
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
            state.signedIn.assignments.map((assignmentRow) => ({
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
            Array.from(
              state.signedIn.organizationNames,
              ([tenant_id, name]) => ({ tenant_id, name }),
            ),
          );
        }
      }

      throw new Error(operation);
    },
  );
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The chooser renders without a Next request lifecycle. Let its connection wait complete before resolving the document choice.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Provide the chooser session and next-action header and capture both cookies outside Next server action storage.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "__Host-sb-example-auth-token", value: session }],
    set: (cookie: { name: string; value: string; path?: string }) =>
      state.set.push(cookie),
  }),
  headers: async () => state.headers,
}));

const { default: WebStudioOrganizationPage } =
  await import("../../../../apps/admin/app/(auth)/web-studio/organization/page");

function row(id: string, staffRole: string) {
  return {
    assignmentId: id,
    userId: USER,
    tenantId: TA,
    revision: "r",
    membershipRole: "staff",
    staffRole,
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

function onName(js: boolean) {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  state.headers = new Headers({
    "x-asym-name-tenant": TA,
    "x-asym-name-generation": "7",
    ...(js ? { "next-action": "choose" } : undefined),
  });
}

async function openChooserPage(params: Record<string, string>) {
  const page = await resolveAsyncElement(
    WebStudioOrganizationPage({
      searchParams: Promise.resolve(params),
    }),
  );

  if (
    !isValidElement<ComponentProps<typeof SessionDocument>>(page) ||
    page.type !== SessionDocument
  ) {
    throw new Error("Missing signed-in document");
  }

  const chooser = page.props.children;

  if (
    !isValidElement<ComponentProps<typeof OrganizationChooser>>(chooser) ||
    chooser.type !== OrganizationChooser ||
    !chooser.props.choose
  ) {
    throw new Error("Missing Web Studio choice");
  }

  const { choose, organizations } = chooser.props;
  const callback = "action" in choose ? choose.action : choose.loadAction;

  const observed =
    "action" in choose
      ? { ...choose, action: actions.choose }
      : { ...choose, loadAction: actions.chooseToLoad };

  render(
    <SessionDocument signal={page.props.signal}>
      <OrganizationChooser organizations={organizations} choose={observed} />
    </SessionDocument>,
  );

  return callback;
}

beforeEach(() => {
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  state.signedIn = {
    kind: "signed_in",
    userId: USER,
    assignments: [row(A_DEV, "development"), row(A_FIN, "finance")],
    organizationNames: new Map([[TA, "Alpha Mission"]]),
  };
  state.headers = new Headers();
  state.set = [];
  provideSession();
  loadDocument.mockReset();
  vi.stubGlobal(
    "location",
    Object.assign(new URL(window.location.href), { assign: loadDocument }),
  );
  actions.choose.mockClear();
  actions.chooseToLoad.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.join(", ")}`);
  }
});

describe("on: the choice's action", () => {
  it("sets the cookie and answers the address to load, under the base path (base: no such action)", async () => {
    onName(true);

    const chooseToLoad = real.chooseWebStudioOrganizationToLoad;

    expect(chooseToLoad).toBeTypeOf("function");
    await expect(
      chooseToLoad(
        null,
        form({
          tenant: TA,
          assignment: A_FIN,
          next: "/web-studio/collections/pages",
        }),
      ),
    ).resolves.toEqual({ load: "/admin/web-studio/collections/pages" });
    expect(state.set).toHaveLength(2);
    expect(state.set[1]).toMatchObject({
      name: "asym_clipboard_reset",
      value: "1",
    });
    expect(state.set[0]?.path).toBe("/admin/web-studio");
  });

  it("still answers a post without JavaScript with a redirect, a document load already", async () => {
    onName(false);

    const chooseToLoad = real.chooseWebStudioOrganizationToLoad;

    expect(chooseToLoad).toBeTypeOf("function");
    await expect(
      chooseToLoad(
        null,
        form({ tenant: TA, assignment: A_FIN, next: "/web-studio" }),
      ),
    ).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/admin/web-studio;307;",
    });
  });

  it("sets nothing for a row the person does not hold, and sends them back to the chooser", async () => {
    onName(true);

    const chooseToLoad = real.chooseWebStudioOrganizationToLoad;

    expect(chooseToLoad).toBeTypeOf("function");
    await expect(
      chooseToLoad(
        null,
        form({
          tenant: TA,
          assignment: "00000000-0000-4000-8000-0000000000ff",
          next: "/web-studio",
        }),
      ),
    ).rejects.toMatchObject({
      digest:
        "NEXT_REDIRECT;replace;/web-studio/organization?next=%2Fweb-studio&refused=1;307;",
    });
    expect(state.set).toEqual([]);
  });
});

describe("on: the chooser loads Web Studio as a document", () => {
  it("loads the answered address after a choice (base: the redirect is soft)", async () => {
    onName(true);
    await expect(
      openChooserPage({ next: "/web-studio/collections/pages" }),
    ).resolves.toBe(real.chooseWebStudioOrganizationToLoad);
    const finance = screen.getByRole("button", { name: /Finance/ });
    const choice = finance.closest("form");
    assert.isNotNull(choice);
    expect(Object.fromEntries(new FormData(choice))).toMatchObject({
      assignment: A_FIN,
      tenant: TA,
      next: "/web-studio/collections/pages",
    });
    fireEvent.click(finance);
    await waitFor(() =>
      expect(loadDocument).toHaveBeenCalledWith(
        "/admin/web-studio/collections/pages",
      ),
    );
    expect(actions.chooseToLoad).toHaveBeenCalledOnce();
    expect(actions.choose).not.toHaveBeenCalled();
  });
});

describe("off: today's chooser and action (guard)", () => {
  it("posts the choice to today's action and loads nothing itself", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    actions.choose.mockImplementationOnce(async (data) => {
      await expect(
        real.chooseWebStudioOrganization(data),
      ).rejects.toMatchObject({
        digest: "NEXT_REDIRECT;replace;/web-studio/collections/pages;307;",
      });
    });
    await expect(
      openChooserPage({ next: "/web-studio/collections/pages" }),
    ).resolves.toBe(real.chooseWebStudioOrganization);
    const finance = screen.getByRole("button", { name: /Finance/ });
    const choice = finance.closest("form");
    assert.isNotNull(choice);
    expect(Object.fromEntries(new FormData(choice))).toMatchObject({
      assignment: A_FIN,
      tenant: TA,
      next: "/web-studio/collections/pages",
    });
    fireEvent.click(finance);
    await waitFor(() => expect(actions.choose).toHaveBeenCalledOnce());
    await actions.choose.mock.results[0]?.value;
    expect(actions.chooseToLoad).not.toHaveBeenCalled();
    expect(loadDocument).not.toHaveBeenCalled();
  });
});
