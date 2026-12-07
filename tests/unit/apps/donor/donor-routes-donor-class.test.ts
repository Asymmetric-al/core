import { globSync } from "node:fs";
import { resolve, sep } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  resolveDonorPortalContext: vi.fn(),
  findOwnDonor: vi.fn(),
  touched: [] as string[],
  drafts: [] as Array<[string, unknown]>,
}));

vi.mock(
  import("../../../../packages/api/src/shared/queries"),
  async (original) => ({ ...(await original()), findOwnDonor: h.findOwnDonor }),
);
vi.mock("next/cache", () => ({
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
  revalidateTag: vi.fn(),
}));
vi.mock(import("@asym/auth/context"), async (importOriginal) => ({
  ...(await importOriginal()),
  getAuthContext: h.getAuthContext,
}));
vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: h.getAdminClient,
}));
vi.mock("../../../../packages/api/src/donor-portal/service", () => ({
  resolveDonorPortalContext: h.resolveDonorPortalContext,
  getOwnedDonation: async () => {
    h.touched.push("receipt lookup");
    return {
      id: "gift-1",
      status: "completed",
      amount: 2500,
      currency: "usd",
      gift_date: "2025-01-01",
    };
  },
  getOwnedStatementDonations: async () => {
    h.touched.push("statement lookup");
    return [];
  },
}));
vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<typeof SessionModule>()),
    createRequestSessionClient: async () => postsClient(),
  }),
);
vi.mock("@asym/database/supabase/post-interactions", () => ({
  fetchUserPostInteractions: vi.fn(async () => []),
  toUserPostInteractionSets: () => ({
    likedPostIds: new Set(),
    prayedPostIds: new Set(),
    firedPostIds: new Set(),
  }),
}));

import { GET as donationsGET } from "../../../../packages/api/src/donations";
import {
  POST as billingPOST,
  GET as billingGET,
} from "../../../../packages/api/src/donor-portal/billing";
import { GET as receiptGET } from "../../../../packages/api/src/donor-portal/receipts";
import { GET as statementGET } from "../../../../packages/api/src/donor-portal/statements";
import {
  GET as postsGET,
  POST as postsPOST,
} from "../../../../packages/api/src/posts/index";
import {
  PATCH as postPATCH,
  DELETE as postDELETE,
} from "../../../../packages/api/src/posts/post";

import type * as SessionModule from "../../../../packages/api/src/shared/request-session-client";

const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";

type RoleClass = "donor" | "missionary" | "staff";

function context(roleClass: RoleClass) {
  return {
    isAuthenticated: true,
    userId: `user-${roleClass}`,
    email: null,
    tenantId: TENANT,
    role: roleClass,
    profileId: PROFILE,
    memberships: [
      {
        tenantId: TENANT,
        role: roleClass,
        staffRole: roleClass === "staff" ? "development" : null,
        isActive: true,
        isTenantAdmin: false,
      },
    ],
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000b1",
      userId: `user-${roleClass}`,
      tenantId: TENANT,
      revision: "r1",
      membershipRole: roleClass,
      staffRole: roleClass === "staff" ? "development" : null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  };
}

function throwingClient() {
  return new Proxy(
    {},
    {
      get(_target, property) {
        h.touched.push(`client.${String(property)}`);
        throw new Error("the service-key client was used");
      },
    },
  );
}

function postsClient() {
  const query: Record<string, unknown> = {};
  for (const name of ["select", "order", "range", "or"]) {
    query[name] = vi.fn(() => query);
  }
  query.eq = vi.fn((column: string, value: unknown) => {
    h.drafts.push([column, value]);
    return query;
  });
  query.then = (resolve: (value: unknown) => unknown) =>
    resolve({ data: [], error: null });
  const placed = {
    select: () => ({
      maybeSingle: async () => ({
        data: { id: "worker-missionary" },
        error: null,
      }),
    }),
  };
  return { from: vi.fn(() => query), rpc: vi.fn(() => placed) };
}

function watchedRequest(url: string, method = "POST") {
  const request = new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: "Bearer fixture",
      cookie: "sb-a=b",
    },
    ...(method === "GET" ? {} : { body: "{}" }),
  });
  for (const reader of ["text", "json", "arrayBuffer", "blob", "formData"]) {
    Object.defineProperty(request, reader, {
      value: () => {
        h.touched.push(`body.${reader}`);
        throw new Error("the body was read");
      },
    });
  }
  return request;
}

beforeEach(() => {
  h.touched.length = 0;
  h.drafts.length = 0;
  h.getAdminClient.mockReset();
  h.getAdminClient.mockImplementation(() => ({
    client: throwingClient(),
    error: null,
  }));
  h.getAuthContext.mockReset();
});

describe.each([
  {
    route: "receipt download",
    call: () =>
      receiptGET(
        watchedRequest(
          "https://donor.example.test/api/donor/receipts/gift-1",
          "GET",
        ),
        {
          params: Promise.resolve({ donationId: "gift-1" }),
        },
      ),
    status: 200,
    content: "Receipt ID: gift-1",
  },
  {
    route: "statement download",
    call: () =>
      statementGET(
        watchedRequest(
          "https://donor.example.test/api/donor/statements/2025",
          "GET",
        ),
        {
          params: Promise.resolve({ year: "2025" }),
        },
      ),
    status: 200,
    content: "2025 Giving activity",
  },
  {
    route: "billing GET",
    call: () =>
      billingGET(
        watchedRequest(
          "https://donor.example.test/api/donor/payment-methods",
          "GET",
        ),
      ),
    status: 200,
    content: "not_linked",
  },
  {
    route: "billing POST",
    call: () =>
      billingPOST(
        watchedRequest("https://donor.example.test/api/donor/billing-portal"),
      ),
    status: 503,
    content: "billing_unavailable",
  },
])("$route", ({ route, call, status, content }) => {
  beforeEach(() => {
    h.resolveDonorPortalContext.mockResolvedValue({
      profile: { id: PROFILE, display_name: "Donor" },
      donor: { id: "donor-1", stripe_customer_id: null },
    });
    h.findOwnDonor.mockResolvedValue({
      status: "found",
      donor: { id: "donor-1" },
    });
  });

  it.each(["staff", "missionary"] as const)(
    "refuses a %s-only membership before donor data or billing access",
    async (role) => {
      h.getAuthContext.mockResolvedValue(context(role));
      const response = await call();
      expect(response.status, `${route} requires a donor membership`).toBe(403);
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining("requires a donor membership"),
      });
      expect(
        h.touched,
        "no gift lookup, body read or service-key client use",
      ).toEqual([]);
      expect(
        h.resolveDonorPortalContext.mock.calls.length,
        "no donor account lookup",
      ).toBe(0);
      expect(h.findOwnDonor).not.toHaveBeenCalled();
    },
  );

  it("serves the donor after looking up their account", async () => {
    const adminClient = throwingClient();
    h.getAdminClient.mockReturnValue({ client: adminClient, error: null });
    h.getAuthContext.mockResolvedValue(context("donor"));
    const response = await call();
    expect(response.status, `donor reaches ${route}`).toBe(status);
    expect(await response.text()).toContain(content);
    if (route.startsWith("billing")) {
      expect(h.findOwnDonor).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ userId: "user-donor", tenantId: TENANT }),
      );
      expect(h.getAdminClient).not.toHaveBeenCalled();
      return;
    }
    expect(
      h.resolveDonorPortalContext.mock.calls.map(([, profile, tenant]) => [
        profile,
        tenant,
      ]),
      "the account lookup uses the caller's profile and tenant",
    ).toEqual([[PROFILE, TENANT]]);
    expect(
      h.resolveDonorPortalContext.mock.calls.every(
        ([client]) => client === adminClient,
      ),
      "the account lookup receives the acquired database client",
    ).toBe(true);
  });
});

describe("AL-2676 (record row WP2c, WP3): the donor app mounts only what a donor membership can pass (D-18, AL-2681 PR 2b: POST /api/donate is now the guest intake, which needs no membership; part C-2a: /api/donations serves GET only)", () => {
  it.each([
    [
      "GET",
      () =>
        donationsGET(
          watchedRequest("http://localhost:3000/api/donations", "GET"),
        ),
    ],
  ] as const)(
    "%s /api/donations refuses a staff-only membership with 403 'requires a donor membership' before any read",
    async (_method, call) => {
      h.getAuthContext.mockResolvedValue(context("staff"));
      const response = await call();
      expect(response.status).toBe(403);
      expect(JSON.stringify(await response.json())).toContain(
        "requires a donor membership",
      );
      expect(h.touched).toEqual([]);
    },
  );

  it("the donor app mounts only the shared GET at /api/posts", async () => {
    const route = await import("../../../../apps/donor/app/api/posts/route");
    expect(Object.keys(route), "Donor /api/posts must export only GET").toEqual(
      ["GET"],
    );
    expect(route.GET, "Donor GET must use the shared posts handler").toBe(
      postsGET,
    );
  });

  it("the donor app mounts no /api/posts item route under any segment name", () => {
    const app = "apps/donor/app";
    const scanned = globSync("**/route.{ts,tsx,js,jsx}", {
      cwd: resolve(import.meta.dirname, "../../../..", app),
      followSymlinks: true,
    }).map((route) => route.split(sep).join("/"));
    expect(scanned, "the scan must find the donor posts list route").toContain(
      "api/posts/route.ts",
    );
    const routes = scanned
      .filter((route) => {
        const segments = route.split("/").slice(0, -1);
        const pathname = segments
          .filter(
            (segment) => !segment.startsWith("@") && !/^\(.*\)$/.test(segment),
          )
          .join("/");
        return /^api\/posts\/\[[^/]+\]$/.test(pathname);
      })
      .map((route) => app + "/" + route);
    expect(
      routes,
      "Donor /api/posts/[segment] item routes must be absent",
    ).toEqual([]);
  });

  it("the missionary app mounts the shared list, create, update and delete handlers", async () => {
    const posts =
      await import("../../../../apps/missionary/app/api/posts/route");
    const post =
      await import("../../../../apps/missionary/app/api/posts/[postId]/route");
    expect(
      { ...posts },
      "Missionary /api/posts must mount the shared GET and POST",
    ).toEqual({ GET: postsGET, POST: postsPOST });
    expect(
      { ...post },
      "Missionary /api/posts/[postId] must mount the shared PATCH and DELETE",
    ).toEqual({ PATCH: postPATCH, DELETE: postDELETE });
  });

  it("GET /api/posts?status=draft refuses a staff-only membership with 403", async () => {
    h.getAdminClient.mockImplementation(() => ({
      client: postsClient(),
      error: null,
    }));
    h.getAuthContext.mockResolvedValue(context("staff"));
    const response = await postsGET(
      new NextRequest("http://localhost:3000/api/posts?status=draft"),
    );
    expect(response.status).toBe(403);
  });

  it.each([
    [
      "GET /api/donations",
      () =>
        donationsGET(
          watchedRequest("http://localhost:3000/api/donations", "GET"),
        ),
    ],
  ] as const)(
    "guard: a donor membership passes the gate of %s",
    async (_route, call) => {
      h.getAuthContext.mockResolvedValue(context("donor"));
      const response = await call();
      expect([401, 403]).not.toContain(response.status);
      expect(h.touched.length).toBeGreaterThan(0);
    },
  );

  it("guard: a missionary reads its own drafts (AL-2680: on the caller's own token, by the author's login)", async () => {
    h.getAdminClient.mockImplementation(() => ({
      client: postsClient(),
      error: null,
    }));
    h.getAuthContext.mockResolvedValue(context("missionary"));
    const response = await postsGET(
      new NextRequest("http://localhost:4000/api/posts?status=draft"),
    );
    expect(response.status).toBe(200);
    expect(h.drafts).toContainEqual(["author_user_id", "user-missionary"]);
  });

  it("guard: a donor asking for drafts gets 403", async () => {
    h.getAdminClient.mockImplementation(() => ({
      client: postsClient(),
      error: null,
    }));
    h.getAuthContext.mockResolvedValue(context("donor"));
    const response = await postsGET(
      new NextRequest("http://localhost:3000/api/posts?status=draft"),
    );
    expect(response.status).toBe(403);
  });
});
