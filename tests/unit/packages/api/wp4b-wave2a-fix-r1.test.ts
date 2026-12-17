import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/service";
import {
  getMissionaryPortalSnapshot,
  writeMissionaryTask,
} from "../../../../packages/api/src/missionary-portal/service";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import {
  loadPostedEffectiveLinesForMissionary,
  loadPostedEffectiveLinesForStaff,
} from "../../../../packages/api/src/shared/line-based-gifts";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../../scripts/verify/field-policy-census.mjs";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import type * as AuthModule from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import type { Database } from "@asym/database/types";

const MANIFEST_ROWS = expectedFieldPolicyRows(loadManifest()) as Record<
  string,
  unknown
>[];

const mocks = vi.hoisted(() => ({
  auth: null as AuthContext | null,
  sessionClient: null as unknown,
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  getAuthContext: async () => mocks.auth,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    createRequestSessionClient: async () => mocks.sessionClient,
  }),
);

vi.mock("@asym/database/supabase/post-interactions", () => ({
  fetchUserPostInteractions: async () => [],
  toUserPostInteractionSets: () => ({
    likedPostIds: new Set<string>(),
    prayedPostIds: new Set<string>(),
    firedPostIds: new Set<string>(),
  }),
}));

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const ASSIGNMENT = "33333333-3333-4333-8333-333333333333";
const WORKER = "44444444-4444-4444-8444-444444444444";
const DONOR = "55555555-5555-4555-8555-555555555555";

function makeAssignment(role: "donor" | "missionary") {
  return {
    assignmentId: ASSIGNMENT,
    userId: USER,
    tenantId: TENANT,
    revision: "1",
    membershipRole: role,
    staffRole: null,
    isTenantAdmin: false,
  };
}

function makeChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    neq: () => chain,
    is: () => chain,
    in: () => chain,
    gt: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    single: async () => result,
    maybeSingle: async () => result,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(result).then(onFulfilled, onRejected),
  };

  return chain;
}

describe("WP4b Wave 2A Fix Round 1 regressions (A10, B4-B7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("A10: missionary portal snapshot projects donorRelationships[].tags through field_policies for named donors", async () => {
    const client = {
      from(table: string) {
        if (table === "profiles") {
          return makeChain({
            data: {
              id: USER,
              email: "m@example.test",
              first_name: "Ada",
              last_name: "Worker",
              full_name: "Ada Worker",
              display_name: "Ada Worker",
              phone: null,
            },
            error: null,
          });
        }

        if (table === "field_policies") {
          const filters: Record<string, unknown> = {};

          const q: Record<string, unknown> = {
            select: () => q,
            eq: (col: string, val: unknown) => {
              filters[col] = val;

              return q;
            },
            is: () => q,
            then: (ok: (v: unknown) => unknown) =>
              Promise.resolve({
                data: MANIFEST_ROWS.filter(
                  (r) =>
                    r.surface === filters.surface &&
                    r.record_type === filters.record_type,
                ),
                error: null,
              }).then(ok),
          };

          return q;
        }

        return makeChain({ data: [], error: null });
      },
      rpc(fn: string) {
        if (fn === "missionary_own_workspace_record") {
          return makeChain({
            data: {
              id: WORKER,
              tenant_id: TENANT,
              worker_public_profile: null,
              mission_field: "Field",
              funding_goal: 10_000,
              current_funding: 0,
              location: "City",
              phone: null,
              timezone: null,
              region: null,
              social_links: null,
            },
            error: null,
          });
        }

        if (fn === "missionary_own_partners") {
          return makeChain({
            data: [
              {
                id: DONOR,
                name: "Named Partner",
                email: "partner@example.test",
                status: "active",
                tags: ["secret-crm-tag"],
                giving_preferences: { defaultAnonymousToRecipient: false },
                named_to_worker: true,
                donor_is_restricted_party: false,
                total_given: 0,
                gift_count: 0,
                has_active_pledge: false,
              },
            ],
            error: null,
          });
        }

        return makeChain({ data: [], error: null });
      },
    };

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client as never,
      tenantId: TENANT,
      profileId: USER,
      assignmentId: ASSIGNMENT,
      assignment: makeAssignment("missionary"),
    });

    expect(snapshot.donorRelationships).toHaveLength(1);
    expect(snapshot.donorRelationships[0]?.displayName).toBe("Named Partner");
    expect(snapshot.donorRelationships[0]?.tags).toEqual([]);
  });

  it("A10: donor portal snapshot strips unapproved giving_preferences keys, projects address, and never falls back to raw amount when field_policies deny amount", async () => {
    const denyAmountPolicies = MANIFEST_ROWS.map((row) =>
      row.surface === "donor" &&
      (row.record_type === "donations" ||
        row.record_type === "donor_pledges") &&
      row.field_key === "amount"
        ? { ...row, visible: false }
        : row,
    );

    const client = {
      from(table: string) {
        if (table === "profiles") {
          return makeChain({
            data: {
              id: USER,
              email: "donor@example.test",
              first_name: "Grace",
              last_name: "Hopper",
              full_name: "Grace Hopper",
              display_name: "Grace Hopper",
              phone: null,
              avatar_url: null,
            },
            error: null,
          });
        }

        if (table === "field_policies") {
          const filters: Record<string, unknown> = {};

          const q: Record<string, unknown> = {
            select: () => q,
            eq: (col: string, val: unknown) => {
              filters[col] = val;

              return q;
            },
            is: () => q,
            then: (ok: (v: unknown) => unknown) =>
              Promise.resolve({
                data: denyAmountPolicies.filter(
                  (r) =>
                    r.surface === filters.surface &&
                    r.record_type === filters.record_type,
                ),
                error: null,
              }).then(ok),
          };

          return q;
        }

        if (table === "account_links") {
          return makeChain({
            data: { party_id: "66666666-6666-4666-8666-666666666660" },
            error: null,
          });
        }

        if (table === "donors") {
          return makeChain({
            data: [
              {
                id: DONOR,
                tenant_id: TENANT,
                missionary_id: null,
                name: "Grace Hopper",
                email: "donor@example.test",
                phone: null,
                mobile: null,
                preferred_contact: "email",
                avatar_url: null,
                location: null,
                status: "active",
                giving_preferences: {
                  defaultAnonymousToRecipient: false,
                  defaultAnonymousToPublic: true,
                  internalNote: "MUST_NOT_LEAK",
                },
                address: { street: "123 Secret St", city: "Hidden" },
                total_given: 5000,
                first_gift_date: null,
                last_gift_date: null,
                last_gift_amount: null,
                gift_count: 1,
                frequency: null,
                joined_date: "2026-01-01",
                receipt_email_frequency: "monthly",
                default_update_frequency: null,
                preferred_language: "en",
                do_not_contact: false,
                do_not_email: false,
                has_active_pledge: true,
                stripe_customer_configured: true,
              },
            ],
            error: null,
          });
        }

        if (table === "donor_feed_preferences") {
          return makeChain({ data: null, error: null });
        }

        return makeChain({ data: [], error: null });
      },
      rpc(fn: string) {
        if (fn === "donor_own_profile") {
          return makeChain({
            data: {
              id: DONOR,
              tenant_id: TENANT,
              missionary_id: null,
              name: "Grace Hopper",
              email: "donor@example.test",
              phone: null,
              mobile: null,
              preferred_contact: "email",
              avatar_url: null,
              location: null,
              status: "active",
              giving_preferences: {
                defaultAnonymousToRecipient: false,
                defaultAnonymousToPublic: true,
                internalNote: "MUST_NOT_LEAK",
              },
              address: { street: "123 Secret St", city: "Hidden" },
              total_given: 5000,
              first_gift_date: null,
              last_gift_date: null,
              last_gift_amount: null,
              gift_count: 1,
              frequency: null,
              joined_date: "2026-01-01",
              receipt_email_frequency: "monthly",
              default_update_frequency: null,
              preferred_language: "en",
              do_not_contact: false,
              do_not_email: false,
              has_active_pledge: true,
              stripe_customer_configured: true,
            },
            error: null,
          });
        }

        if (fn === "donor_own_gift_page") {
          return makeChain({
            data: [
              {
                entry_kind: "donation",
                entry_id: "don-1",
                donation: {
                  id: "don-1",
                  amount: 7777,
                  currency: "usd",
                  status: "completed",
                  donation_type: "one_time",
                  payment_method: "card",
                  is_recurring: false,
                  recurring_interval: null,
                  gift_date: "2026-05-01",
                  created_at: "2026-05-01T00:00:00.000Z",
                  completed_at: null,
                  processed_at: null,
                  fund: null,
                  missionary: null,
                },
                posted_line: null,
              },
            ],
            error: null,
          });
        }

        if (fn === "donor_own_lifetime") {
          return makeChain({
            data: [{ given_cents: 0, gift_count: 1 }],
            error: null,
          });
        }

        if (fn === "donor_own_refund_entry_count") {
          return Promise.resolve({ data: 0, error: null });
        }

        if (fn === "donor_own_pledges") {
          return Promise.resolve({
            data: [
              {
                id: "pledge-1",
                amount: 8888,
                currency: "usd",
                frequency: "monthly",
                status: "active",
                start_date: "2026-01-01",
                end_date: null,
                next_payment_date: null,
                next_charge_at: null,
                has_stripe_subscription: true,
                payment_method: "card",
                total_paid: 0,
                total_expected: 0,
                payments_completed: 0,
                payments_remaining: 12,
                fund: null,
                missionary: null,
              },
            ],
            error: null,
          });
        }

        if (fn === "donor_own_avatar_state") {
          return Promise.resolve({
            data: [{ state: "none", asset_id: null }],
            error: null,
          });
        }

        if (
          fn === "donor_own_receipt_file_states" ||
          fn === "donor_own_receipt_file_projections"
        ) {
          return Promise.resolve({ data: [], error: null });
        }

        return makeChain({ data: [], error: null });
      },
    };

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: client as never,
      profileId: USER,
      tenantId: TENANT,
      assignment: makeAssignment("donor"),
    });

    expect(snapshot.donor.givingPreferences).toEqual({
      defaultAnonymousToRecipient: false,
      defaultAnonymousToPublic: true,
    });
    expect(snapshot.donor.address).toBeNull();
    expect(snapshot.donations[0]?.amountCents).toBe(0);
    expect(snapshot.recurringGifts[0]?.amountCents).toBe(0);
  });

  it("B4: preserves RPC error code and worker-state hints in posted effective-line loaders", async () => {
    const rpcErrorClient = (error: {
      code: string;
      hint?: string;
      message: string;
    }) =>
      createClient<Database>("http://127.0.0.1:54321", "test-anon-key", {
        auth: { autoRefreshToken: false, persistSession: false },
        global: {
          fetch: async () => Response.json(error, { status: 403 }),
        },
      });

    const workerNotSetUpClient = rpcErrorClient({
      code: "42501",
      hint: "worker_record_not_set_up",
      message: "worker record missing",
    });

    await expect(
      loadPostedEffectiveLinesForMissionary(workerNotSetUpClient),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiHttpError &&
        err.status === 409 &&
        err.code === "WORKER_RECORD_NOT_SET_UP",
    );

    const forbiddenClient = rpcErrorClient({
      code: "42501",
      message: "permission denied",
    });

    await expect(
      loadPostedEffectiveLinesForStaff(forbiddenClient),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiHttpError && err.status === 403,
    );
  });

  it("B5: GET /api/profile tolerates multi-donor 21000 ambiguity on donor_own_avatar_state read", async () => {
    const memberships = membershipsForRole("donor", TENANT);
    mocks.auth = {
      userId: USER,
      email: "donor@example.test",
      tenantId: TENANT,
      role: "donor",
      memberships,
      assignment: makeAssignment("donor"),
      profileId: USER,
      isAuthenticated: true,
    };
    mocks.sessionClient = {
      from(table: string) {
        if (table === "profiles") {
          return makeChain({
            data: {
              id: USER,
              first_name: "Multi",
              last_name: "Donor",
              email: "donor@example.test",
              avatar_url: "https://cdn.example/legacy.png",
            },
            error: null,
          });
        }

        if (table === "field_policies") {
          return makeChain({
            data: MANIFEST_ROWS.filter(
              (r) => r.surface === "donor" && r.record_type === "profiles",
            ),
            error: null,
          });
        }

        return makeChain({ data: [], error: null });
      },
      rpc(fn: string) {
        if (fn === "donor_own_avatar_state") {
          return Promise.resolve({
            data: null,
            error: {
              code: "21000",
              hint: "multiple_donor_records",
              message: "Multiple donor records for this account",
            },
          });
        }

        return makeChain({ data: null, error: null });
      },
    };

    const { GET } = await import("../../../../packages/api/src/profile/index");

    const res = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      profile: { avatar_url: string | null; first_name: string | null };
    };

    expect(body.profile.first_name).toBe("Multi");
    expect(body.profile.avatar_url).toBe("https://cdn.example/legacy.png");
  });

  it("B6: writeMissionaryTask returns the committed task with donor: null if post-write donor enrichment fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const client = {
        rpc(fn: string) {
          if (fn === "write_missionary_task") {
            return makeChain({
              data: {
                id: "task-committed",
                missionary_id: USER,
                donor_id: DONOR,
                title: "Send thank-you card",
                description: null,
                task_type: "note",
                status: "pending",
                priority: "medium",
                sort_key: 1,
                due_date: null,
                completed_at: null,
                created_at: "2026-06-01T00:00:00.000Z",
                updated_at: "2026-06-01T00:00:00.000Z",
              },
              error: null,
            });
          }

          if (fn === "missionary_own_partners") {
            return makeChain({
              data: null,
              error: { code: "57014", message: "transient enrichment timeout" },
            });
          }

          return makeChain({ data: null, error: null });
        },
      };

      const task = await writeMissionaryTask(
        {
          sessionClient: client as never,
          tenantId: TENANT,
          profileId: USER,
          assignmentId: ASSIGNMENT,
        },
        "create",
        null,
        { title: "Send thank-you card", donor_id: DONOR },
      );

      expect(task).toMatchObject({
        id: "task-committed",
        title: "Send thank-you card",
        donor: null,
      });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.anything(),
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("B6: writeMissionaryTask reports a missing task timestamp as missing instead of dating it", async () => {
    const writtenTask = {
      id: "task-committed",
      tenant_id: TENANT,
      missionary_id: USER,
      ministry_assignment_id: ASSIGNMENT,
      donor_id: null,
      title: "Send thank-you card",
      description: null,
      task_type: "note",
      status: "pending",
      priority: "medium",
      sort_key: 1,
      due_date: null,
      completed_at: null,
    };

    const updateTask = async (timestamps: {
      created_at: string | null;
      updated_at: string | null;
    }) =>
      await writeMissionaryTask(
        {
          sessionClient: createClient<Database>(
            "http://127.0.0.1:54321",
            "test-anon-key",
            {
              auth: { autoRefreshToken: false, persistSession: false },
              global: {
                fetch: async () =>
                  Response.json({ ...writtenTask, ...timestamps }),
              },
            },
          ),
          tenantId: TENANT,
          profileId: USER,
          assignmentId: ASSIGNMENT,
        },
        "update",
        "task-committed",
        { title: "Send thank-you card" },
      );

    await expect(
      updateTask({ created_at: null, updated_at: null }),
    ).resolves.toMatchObject({ created_at: null, updated_at: null });

    await expect(
      updateTask({ created_at: "2026-06-01T00:00:00.000Z", updated_at: null }),
    ).resolves.toMatchObject({
      created_at: "2026-06-01T00:00:00.000Z",
      updated_at: "2026-06-01T00:00:00.000Z",
    });
  });

  it("B7: GET /api/posts validates feed_post_authors RPC response with Zod at the boundary", async () => {
    const memberships = membershipsForRole("donor", TENANT);
    mocks.auth = {
      userId: USER,
      email: "donor@example.test",
      tenantId: TENANT,
      role: "donor",
      memberships,
      assignment: makeAssignment("donor"),
      profileId: USER,
      isAuthenticated: true,
    };
    mocks.sessionClient = {
      from(table: string) {
        if (table === "posts") {
          return makeChain({
            data: [
              {
                id: "66666666-6666-4666-8666-666666666666",
                tenant_id: TENANT,
                missionary_id: USER,
                ministry_assignment_id: WORKER,
                title: "Update",
                content: "Hello",
                post_type: "update",
                visibility: "public",
                status: "published",
                created_at: "2026-06-01T00:00:00.000Z",
                like_count: 0,
                prayer_count: 0,
                comment_count: 0,
                fires_count: 0,
                image_url: null,
                media: [],
                worker_withheld: false,
              },
            ],
            error: null,
          });
        }

        return makeChain({ data: [], error: null });
      },
      rpc(fn: string) {
        if (fn === "feed_post_authors") {
          return Promise.resolve({
            data: [{ bad_field: 123 }],
            error: null,
          });
        }

        return makeChain({ data: [], error: null });
      },
    };

    const { GET } = await import("../../../../packages/api/src/posts/index");

    const res = await GET(
      new NextRequest("http://localhost/api/posts", {
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(res.status).toBe(400);
  });
});
