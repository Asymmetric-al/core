import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "@asym/auth/web-studio";
import {
  afterEach,
  beforeEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

/**
 * Payload's server functions in Web Studio (plan 5.2: "A save, upload or
 * publish whose tenant differs from the current cookie is refused with a
 * prompt to reload"; council on the joined release, JC2). They are server
 * actions posted to the page's own address, and they authenticate without a
 * REST request, so the REST check never saw them. The Payload layout runs
 * each through this check first: the document's claims (its tenant and row,
 * sent by the document's fetch hook) must name the row the Web Studio cookie
 * selects now, or the call is refused before any of Payload's handlers runs,
 * with the refusal the REST path gives, which the document recognizes and
 * asks the person to reload.
 */

const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const ROW_A = "00000000-0000-4000-8000-0000000000a1";
const ROW_B = "00000000-0000-4000-8000-0000000000b1";

const request = vi.hoisted(() => ({ headers: new Headers(), selection: "" }));

let unexpected: Error | undefined;
const userId = "00000000-0000-4000-8000-0000000000c1";
let unavailable = false;
let includeSecondOrg = false;

function sessionCookies() {
  return [
    {
      name: "__Host-sb-127-auth-token",
      value: JSON.stringify({
        access_token: "offline-user",
        refresh_token: "offline-refresh",
        expires_at: 4_102_444_800,
      }),
    },
  ];
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Supply the document claims independently from the signed selection cookie to exercise mismatched rows without a Next action server.
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    getAll: sessionCookies,
    get: (name: string) =>
      name === WEB_STUDIO_TENANT_COOKIE
        ? { name, value: request.selection }
        : undefined,
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The live assignment read in this server action depends on a Next render connection that Vitest cannot establish.
vi.mock("next/server", () => ({ connection: async () => undefined }));

const {
  runForWebStudioDocument,
  runNamedServerFunction,
  WEB_STUDIO_SERVER_FUNCTIONS,
  webStudioServerFunctionRefusal,
} = await import("../../../../apps/admin/src/cms/web-studio-server-function");

function claims(tenant?: string, assignment?: string): Headers {
  const headers = new Headers();

  if (tenant) {
    headers.set("x-asym-web-studio-tenant", tenant);
  }

  if (assignment) {
    headers.set("x-asym-web-studio-assignment", assignment);
  }

  return headers;
}

beforeEach(async () => {
  unavailable = false;
  includeSecondOrg = false;
  request.headers = claims(TA, ROW_A);
  request.selection = await signWebStudioSelection(
    { tenantId: TA, assignmentId: ROW_A },
    "unit-test-payload-secret",
  );
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const providerRequest = new Request(input, init);
      const { url, method } = providerRequest;
      const project = "http://127.0.0.1:54321";

      if (method === "GET" && url === `${project}/auth/v1/user`) {
        return Response.json({ id: userId });
      }

      if (
        method === "POST" &&
        url === `${project}/rest/v1/rpc/current_user_assignments`
      ) {
        if (unavailable) {
          return Response.json(
            { message: "Assignments unavailable" },
            { status: 500 },
          );
        }

        return Response.json([
          {
            id: ROW_A,
            user_id: userId,
            tenant_id: TA,
            role: "staff",
            staff_role: "development",
            is_tenant_admin: false,
            updated_at: "1",
          },
          ...(includeSecondOrg
            ? [
                {
                  id: ROW_B,
                  user_id: userId,
                  tenant_id: TB,
                  role: "staff",
                  staff_role: "development",
                  is_tenant_admin: false,
                  updated_at: "1",
                },
              ]
            : []),
        ]);
      }

      if (
        method === "POST" &&
        url === `${project}/rest/v1/rpc/current_user_organizations`
      ) {
        return Response.json([
          { tenant_id: TA, name: "Alpha Mission" },
          ...(includeSecondOrg
            ? [{ tenant_id: TB, name: "Bravo Mission" }]
            : []),
        ]);
      }

      unexpected = new Error(`Unexpected request: ${method} ${url}`);

      throw unexpected;
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("which server function a Web Studio document may run", () => {
  // Last read of the first release, L3: rows that could not be read are an
  // ordinary failure, which the person can retry, never a refusal that asks
  // them to choose an organization again.
  it("fails, unrefused, when the person's rows cannot be read: no handler runs", async () => {
    unavailable = true;
    const handler = vi.fn();

    const failed = await runForWebStudioDocument(handler, async () => []).catch(
      (error: unknown) => error,
    );

    expect(handler).not.toHaveBeenCalled();
    expect(failed).toBeInstanceOf(Error);
    assert.instanceOf(failed, Error);
    const { digest } = z.object({ digest: z.string().nullish() }).parse(failed);
    expect(digest ?? "").not.toMatch(/ASYM_WEB_STUDIO_REFUSAL/);
    expect(failed.message).toMatch(/try again/i);
  });

  const selectedWebsites = async () => [{ id: TB, label: "Site 1" }];

  async function chooseWebsite(site?: string) {
    request.selection = await signWebStudioSelection(
      { tenantId: TA, assignmentId: ROW_A, siteId: TB },
      "unit-test-payload-secret",
    );

    if (site) {
      request.headers.set("x-asym-web-studio-site", site);
    }
  }

  it.each([undefined, TA])(
    "refuses a missing or stale website claim %s before the action",
    async (site) => {
      await chooseWebsite(site);
      const handler = vi.fn();

      const call = runForWebStudioDocument(handler, selectedWebsites);

      await expect(call).rejects.toMatchObject({
        digest: "ASYM_WEB_STUDIO_REFUSAL;site_mismatch",
      });
      await expect(call).rejects.toThrow(/isn't open now.*reload/i);
      expect(handler).not.toHaveBeenCalled();
    },
  );

  it("runs a server action on the website selected in this document", async () => {
    await chooseWebsite(TB);
    await expect(
      runForWebStudioDocument(async () => "ran", selectedWebsites),
    ).resolves.toBe("ran");
  });

  it("runs one from a document rendered for the row the cookie selects", async () => {
    const handler = vi.fn(async () => ({ state: "ok" }));
    await expect(
      runForWebStudioDocument(handler, async () => []),
    ).resolves.toEqual({
      state: "ok",
    });
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each([
    ["no claims at all", claims()],
    ["a tenant without its row", claims(TA)],
    ["a row without its tenant", claims(undefined, ROW_A)],
    ["the other organization", claims(TB, ROW_B)],
    ["another row of the same organization", claims(TA, ROW_B)],
  ])(
    "refuses one that names %s, before any handler runs",
    async (_label, headers) => {
      request.headers = headers;
      const handler = vi.fn();

      const refused = await runForWebStudioDocument(
        handler,
        async () => [],
      ).catch((error: unknown) => error);

      expect(handler).not.toHaveBeenCalled();
      expect(refused).toBeInstanceOf(Error);
      assert.instanceOf(refused, Error);
      expect(refused).toHaveProperty(
        "digest",
        "ASYM_WEB_STUDIO_REFUSAL;scope_mismatch",
      );
      expect(refused.message).toBe(
        "This page was opened for a different organization, so changes here can't be saved. Reload the page to continue. If you just published something, go back to that organization to check it.",
      );
    },
  );

  it("names an ended session and a missing choice as the REST path does", () => {
    expect(
      webStudioServerFunctionRefusal(claims(TA, ROW_A), { kind: "signed_out" }),
    ).toBe("no_session");
    expect(
      webStudioServerFunctionRefusal(claims(TA, ROW_A), { kind: "none" }),
    ).toBe("no_selection");
    expect(
      webStudioServerFunctionRefusal(claims(TA, ROW_A), {
        kind: "selected",
        tenantId: TA,
        assignmentId: ROW_A,
      }),
    ).toBeNull();
  });

  it("reports a scope mismatch when another tab switched to an organization with several websites before choosing one", async () => {
    includeSecondOrg = true;

    request.selection = await signWebStudioSelection(
      { tenantId: TB, assignmentId: ROW_B },
      "unit-test-payload-secret",
    );

    const twoSites = async () => [
      { id: "00000000-0000-4000-8000-0000000000d1", label: "Site 1" },
      { id: "00000000-0000-4000-8000-0000000000d2", label: "Site 2" },
    ];

    const run = vi.fn(async () => "ran");

    await expect(runForWebStudioDocument(run, twoSites)).rejects.toMatchObject({
      refusal: "scope_mismatch",
    });

    request.headers = claims(TB, ROW_B);
    request.headers.set(
      "x-asym-web-studio-site",
      "00000000-0000-4000-8000-0000000000d1",
    );

    await expect(runForWebStudioDocument(run, twoSites)).rejects.toMatchObject({
      refusal: "site_mismatch",
    });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the server functions Web Studio uses", () => {
  it.each([...WEB_STUDIO_SERVER_FUNCTIONS])("runs %s", async (name) => {
    await expect(
      runNamedServerFunction(
        { name, args: {} },
        async () => "ran",
        async () => [],
      ),
    ).resolves.toBe("ran");
  });

  it.each([
    [{ name: "schedule-publish", args: {} }],
    [{ name: "get-upcoming-scheduled-publish", args: {} }],
    [{ name: "copy-data-from-locale", args: {} }],
    [{ name: "table-state", args: {} }],
    [{ name: "another-name", args: {} }],
    [{ name: ["form-state"], args: {} }],
    [{ args: {} }],
    ["form-state"],
    [["form-state"]],
    [null],
    [undefined],
  ])("runs nothing else (%j)", async (args) => {
    const run = vi.fn(async () => "ran");

    await expect(
      runNamedServerFunction(args, run, async () => []),
    ).rejects.toThrow("Web Studio has no server function of that name.");
    expect(run).not.toHaveBeenCalled();
  });

  it.each([[{ name: "form-state" }], [{ name: "another-name" }], [null]])(
    "asks for the open document's organization before anything else (%j)",
    async (args) => {
      request.headers = claims(TB, ROW_B);
      const run = vi.fn(async () => "ran");

      await expect(
        runNamedServerFunction(args, run, async () => []),
      ).rejects.toMatchObject({
        refusal: "scope_mismatch",
      });
      expect(run).not.toHaveBeenCalled();
    },
  );
});
