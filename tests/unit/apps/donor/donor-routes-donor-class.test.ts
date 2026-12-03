import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getAdminClient: vi.fn(),
  touched: [] as string[],
  drafts: [] as Array<[string, unknown]>,
}));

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
    headers: { "content-type": "application/json", cookie: "sb-a=b" },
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

  it("the donor app mounts no /api/posts/[postId] route", () => {
    const route = resolve(
      import.meta.dirname,
      "../../../../apps/donor/app/api/posts/[postId]/route.ts",
    );
    expect(existsSync(route), "Donor /api/posts/[postId] must be absent").toBe(
      false,
    );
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
