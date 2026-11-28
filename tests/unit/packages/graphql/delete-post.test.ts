import { beforeEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../fixtures/auth-memberships";

const TENANT = "00000000-0000-4000-8000-0000000000d1";
const PROFILE = "00000000-0000-4000-8000-0000000000d2";
const POST = "00000000-0000-4000-8000-0000000000d3";

const fake = vi.hoisted(() => ({
  role: "missionary",
  rpc: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: fake, error: null }),
}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));
vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: async () => ({
    userId: PROFILE,
    profileId: PROFILE,
    email: null,
    tenantId: TENANT,
    isAuthenticated: true,
    role: fake.role,
    memberships: membershipsForRole(fake.role, TENANT),
    assignment: {
      assignmentId: "00000000-0000-4000-8000-0000000000d4",
      membershipRole: fake.role,
      tenantId: TENANT,
      userId: PROFILE,
      revision: "1",
      staffRole: fake.role === "staff" ? "development" : null,
      isTenantAdmin: false,
    },
    assignmentDenial: null,
  }),
}));

import { createGraphQLHandler } from "../../../../packages/graphql/handler";

function chain(data: unknown) {
  const query: Record<string, unknown> = {
    select: () => query,
    eq: () => query,
    single: async () => ({ data, error: null }),
    then: (resolve: (value: unknown) => unknown) =>
      resolve({ data, error: null }),
  };
  return query;
}

async function deletePost() {
  const response = await createGraphQLHandler().POST(
    new Request("http://localhost/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `mutation { deletePost(id: "${POST}") }`,
      }),
    }),
  );
  return (await response.json()) as {
    data?: { deletePost: boolean } | null;
    errors?: { message: string }[];
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fake.from.mockImplementation(() =>
    chain({ id: POST, missionary: { profile_id: PROFILE } }),
  );
  fake.rpc.mockImplementation(() => chain({ deleted: true }));
});

describe("AL-2678 WP5 rest part C, fix round C2: GraphQL's deletePost", () => {
  it("refuses a missionary, whose lane compared a profile id and never placed the caller, and deletes nothing; the workspace's update delete is the missionary's one way (red: the post is deleted)", async () => {
    fake.role = "missionary";
    const body = await deletePost();
    expect(body.errors?.length ?? 0).toBeGreaterThan(0);
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it("still lets staff delete an update of their organization (guard)", async () => {
    fake.role = "staff";
    const body = await deletePost();
    expect(body.errors).toBeUndefined();
    expect(body.data?.deletePost).toBe(true);
    expect(fake.rpc).toHaveBeenCalledWith(
      "atomic_delete_post_with_audit",
      expect.objectContaining({ p_post_id: POST, p_tenant_id: TENANT }),
    );
  });
});
