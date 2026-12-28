import { createCheckedFetch } from "./checked-fetch";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";

import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/service";
import { getMissionaryPortalSnapshot } from "../../../../packages/api/src/missionary-portal/service";
import { sendTaskCommand } from "../../../../packages/api/src/missionary-portal/task-commands";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import {
  loadMissionaryPostedGiftHistory,
  loadPostedEffectiveLinesForStaff,
} from "../../../../packages/api/src/shared/line-based-gifts";
import {
  expectedFieldPolicyRows,
  loadManifest,
} from "../../../../scripts/verify/field-policy-census.mjs";
import {
  TASK_COMMAND_KEY,
  taskCommandDone,
} from "../../../../packages/api/tests/fixtures/missionary-task-command";
import { administrator, callerFetch } from "./admin/organization-funds-fixture";

import type { Database } from "@asym/database/types";
import { NO_MONTHLY_SUPPORT } from "../../../../packages/api/tests/fixtures/monthly-support";

const MANIFEST_ROWS = z
  .array(
    z.looseObject({
      surface: z.string(),
      record_type: z.string(),
      field_key: z.string(),
    }),
  )
  .parse(expectedFieldPolicyRows(loadManifest()));

const { checkedFetch, transportFailures } = createCheckedFetch();

afterEach(() => {
  vi.unstubAllGlobals();
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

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

type Reply = {
  data: unknown;
  error: { code: string; message: string; hint?: string } | null;
};

function portalFetch(answers: {
  from?: (table: string, filters: URLSearchParams) => Reply;
  rpc: (name: string) => Reply;
}): typeof fetch {
  return async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const name = pathname.replace("/rest/v1/", "");

    const result = name.startsWith("rpc/")
      ? answers.rpc(name.slice(4))
      : answers.from?.(name, searchParams);

    if (!result) {
      throw new Error(`Unexpected portal read: ${name}`);
    }

    if (result.error) {
      return Response.json(result.error, { status: 400 });
    }

    const idFilter = searchParams.get("id");

    if (name.startsWith("rpc/") && idFilter?.startsWith("gt.")) {
      const after = idFilter.slice(3);

      return Response.json(
        z
          .array(z.looseObject({ id: z.string() }))
          .parse(result.data)
          .filter((row) => row.id > after),
      );
    }

    if (name === "account_links" || name === "donor_feed_preferences") {
      return Response.json(result.data === null ? [] : [result.data]);
    }

    if (
      name === "profiles" &&
      new Headers(init?.headers).get("accept") !==
        "application/vnd.pgrst.object+json"
    ) {
      return Response.json([result.data]);
    }

    return Response.json(result.data);
  };
}

function donorFetch(transport: typeof fetch) {
  return checkedFetch(
    callerFetch(
      {
        ...administrator,
        role: "donor",
        isTenantAdmin: false,
        staffRole: null,
        tenantId: TENANT,
        assignmentId: ASSIGNMENT,
        userId: USER,
        profileId: USER,
        email: "donor@example.test",
      },
      async (_url, request) =>
        await transport(request, { headers: request.headers }),
      "test-token",
    ),
  );
}

function policyQuery(rows: typeof MANIFEST_ROWS, filters: URLSearchParams) {
  return {
    data: rows.filter(
      (row) =>
        filters.get("surface") === `eq.${row.surface}` &&
        filters.get("record_type") === `eq.${row.record_type}`,
    ),
    error: null,
  };
}

describe("WP4b Wave 2A Fix Round 1 regressions (A10, B4-B7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("A10: missionary portal snapshot projects donorRelationships[].tags through field_policies for named donors", async () => {
    const client = {
      from(table: string, filters: URLSearchParams) {
        if (table === "profiles") {
          return {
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
          };
        }

        if (table === "field_policies") {
          return policyQuery(MANIFEST_ROWS, filters);
        }

        return { data: [], error: null };
      },
      rpc(fn: string) {
        if (fn === "missionary_own_workspace_record") {
          return {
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
          };
        }

        if (fn === "missionary_task_page") {
          return { data: { tasks: [], next: null }, error: null };
        }

        if (fn === "missionary_supporter_monthly") {
          return { data: NO_MONTHLY_SUPPORT, error: null };
        }

        if (fn === "missionary_supporter_recent_gifts") {
          return {
            data: [
              {
                posted_gift_id: "gift-1",
                donor_id: DONOR,
                gift_date: "2026-08-01",
                currency: "usd",
                amount_cents: 5000,
                is_recurring: false,
              },
            ],
            error: null,
          };
        }

        if (fn === "missionary_supporter_names") {
          return {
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
          };
        }

        return { data: [], error: null };
      },
    };

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: createFakeSupabaseClient(portalFetch(client)),
      tenantId: TENANT,
      profileId: USER,
      assignmentId: ASSIGNMENT,
      assignment: makeAssignment("missionary"),
      loginEmail: null,
    });

    expect(snapshot.donorRelationships).toHaveLength(1);
    expect(snapshot.donorRelationships?.[0]?.displayName).toBe("Named Partner");
    expect(snapshot.donorRelationships?.[0]?.tags).toEqual([]);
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
      from(table: string, filters: URLSearchParams) {
        if (table === "profiles") {
          return {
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
          };
        }

        if (table === "field_policies") {
          return policyQuery(denyAmountPolicies, filters);
        }

        if (table === "account_links") {
          return {
            data: { party_id: "66666666-6666-4666-8666-666666666660" },
            error: null,
          };
        }

        if (table === "donor_feed_preferences") {
          return { data: null, error: null };
        }

        return { data: [], error: null };
      },
      rpc(fn: string) {
        if (fn === "donor_own_record") {
          return {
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
          };
        }

        if (fn === "donor_own_profile") {
          return {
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
          };
        }

        if (fn === "donor_own_gift_page") {
          return {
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
          };
        }

        if (fn === "donor_own_lifetime") {
          return {
            data: [{ given_cents: 0, gift_count: 1 }],
            error: null,
          };
        }

        if (fn === "donor_own_refund_entry_count") {
          return { data: 0, error: null };
        }

        if (fn === "donor_own_pledges") {
          return {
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
          };
        }

        if (fn === "donor_own_news_opt_out") {
          return { data: false, error: null };
        }

        if (fn === "donor_own_avatar_state") {
          return {
            data: [{ state: "none", asset_id: null }],
            error: null,
          };
        }

        if (
          fn === "donor_own_receipt_file_states" ||
          fn === "donor_own_receipt_file_projections"
        ) {
          return { data: [], error: null };
        }

        return { data: [], error: null };
      },
    };

    const snapshot = await getDonorPortalSnapshot({
      sessionClient: createFakeSupabaseClient(portalFetch(client)),
      profileId: USER,
      tenantId: TENANT,
      assignment: makeAssignment("donor"),
      loginEmail: null,
    });

    expect(snapshot.donor.givingPreferences).toEqual({
      defaultAnonymousToRecipient: false,
      defaultAnonymousToPublic: true,
    });
    expect(snapshot.donor.address).toBeNull();
    expect(snapshot.donations[0]?.amountCents).toBe(0);
    expect(snapshot.recurringGifts[0]?.amountCents).toBe(0);
  });

  it("GET /api/donor/portal shows the address of the verified login, not the stored copy (AL-2671, FR-37)", async () => {
    vi.stubGlobal(
      "fetch",
      donorFetch(
        portalFetch({
          from(table: string, filters: URLSearchParams) {
            if (table === "profiles") {
              return {
                data: {
                  id: USER,
                  user_id: USER,
                  display_name: "Grace Hopper",
                  email: "before@example.test",
                },
                error: null,
              };
            }

            if (table === "account_links") {
              return { data: { party_id: "party-1" }, error: null };
            }

            if (table === "field_policies") {
              return policyQuery(MANIFEST_ROWS, filters);
            }

            return { data: null, error: null };
          },
          rpc(fn: string) {
            if (fn === "donor_own_record") {
              return {
                data: [
                  {
                    id: DONOR,
                    tenant_id: TENANT,
                    email: "record@example.test",
                  },
                ],
                error: null,
              };
            }

            if (fn === "donor_own_lifetime") {
              return { data: [{ given_cents: 0, gift_count: 0 }], error: null };
            }

            if (fn === "donor_own_refund_entry_count") {
              return { data: 0, error: null };
            }

            if (fn === "donor_own_news_opt_out") {
              return { data: false, error: null };
            }

            if (fn === "donor_own_avatar_state") {
              return { data: [{ state: "none", asset_id: null }], error: null };
            }

            return { data: [], error: null };
          },
        }),
      ),
    );

    const { GET } =
      await import("../../../../packages/api/src/donor-portal/index");

    const res = await GET(
      new NextRequest("http://localhost/api/donor/portal", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "donor",
        },
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      portal: { profile: { email: "donor@example.test" } },
    });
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
      loadMissionaryPostedGiftHistory(workerNotSetUpClient),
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
    vi.stubGlobal(
      "fetch",
      donorFetch(
        portalFetch({
          from(table: string) {
            if (table === "profiles") {
              return {
                data: {
                  id: USER,
                  first_name: "Multi",
                  last_name: "Donor",
                  email: "donor@example.test",
                  avatar_url: "https://cdn.example/legacy.png",
                },
                error: null,
              };
            }

            if (table === "field_policies") {
              return {
                data: MANIFEST_ROWS.filter(
                  (r) => r.surface === "donor" && r.record_type === "profiles",
                ),
                error: null,
              };
            }

            throw new Error(`Unexpected portal table ${table}`);
          },
          rpc(fn: string) {
            if (fn === "donor_own_news_opt_out") {
              return { data: false, error: null };
            }

            if (fn === "donor_own_avatar_state") {
              return {
                data: null,
                error: {
                  code: "21000",
                  hint: "multiple_donor_records",
                  message: "Multiple donor records for this account",
                },
              };
            }

            throw new Error(`Unexpected portal RPC ${fn}`);
          },
        }),
      ),
    );

    const { GET } = await import("../../../../packages/api/src/profile/index");

    const res = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "donor",
        },
      }),
    );

    expect(res.status).toBe(200);

    const body = z
      .object({
        profile: z.object({
          avatar_url: z.string().nullable(),
          first_name: z.string().nullable(),
        }),
      })
      .parse(await res.json());

    expect(body.profile.first_name).toBe("Multi");
    expect(body.profile.avatar_url).toBe("https://cdn.example/legacy.png");
  });

  it("B6: a task command returns the committed task with donor: null if post-write donor enrichment fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const client = {
        rpc(fn: string) {
          if (fn === "missionary_task_command") {
            return {
              data: taskCommandDone("task-committed", {
                donor_id: DONOR,
                title: "Send thank-you card",
              }),
              error: null,
            };
          }

          if (fn === "missionary_supporter_names") {
            return {
              data: null,
              error: { code: "57014", message: "transient enrichment timeout" },
            };
          }

          return { data: null, error: null };
        },
      };

      const { task } = await sendTaskCommand(
        {
          sessionClient: createFakeSupabaseClient(portalFetch(client)),
          tenantId: TENANT,
        },
        {
          key: TASK_COMMAND_KEY,
          requestId: TASK_COMMAND_KEY,
          operation: "create",
          patch: { title: "Send thank-you card", donor_id: DONOR },
        },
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

  it.each([
    [
      "names a partner the missionary sees by name",
      [
        {
          id: DONOR,
          name: "Grace Hopper",
          email: "grace@example.test",
          avatar_url: null,
        },
      ],
      { name: "Grace Hopper", email: "grace@example.test" },
    ],
    [
      "keeps any other partner without a name",
      [],
      { name: "Anonymous partner", email: null },
    ],
  ])("a task command %s", async (_label, names, shown) => {
    const asked: string[] = [];

    const { task } = await sendTaskCommand(
      {
        sessionClient: createFakeSupabaseClient(
          portalFetch({
            rpc(fn) {
              asked.push(fn);

              return {
                data:
                  fn === "missionary_task_command"
                    ? taskCommandDone("task-1", { donor_id: DONOR })
                    : names,
                error: null,
              };
            },
          }),
        ),
        tenantId: TENANT,
      },
      {
        key: TASK_COMMAND_KEY,
        requestId: TASK_COMMAND_KEY,
        operation: "create",
        patch: { title: "Call", donor_id: DONOR },
      },
    );

    expect(asked).toEqual([
      "missionary_task_command",
      "missionary_supporter_names",
    ]);
    expect(task).toMatchObject({
      donor_id: DONOR,
      donor: { id: DONOR, avatar_url: null, ...shown },
    });
  });

  it("B6: a task command reports a missing task timestamp as missing instead of dating it", async () => {
    const updateTask = async (timestamps: {
      created_at: string | null;
      updated_at: string | null;
    }) => {
      const { task } = await sendTaskCommand(
        {
          sessionClient: createClient<Database>(
            "http://127.0.0.1:54321",
            "test-anon-key",
            {
              auth: { autoRefreshToken: false, persistSession: false },
              global: {
                fetch: async () =>
                  Response.json(taskCommandDone("task-committed", timestamps)),
              },
            },
          ),
          tenantId: TENANT,
        },
        {
          key: TASK_COMMAND_KEY,
          requestId: TASK_COMMAND_KEY,
          operation: "update",
          taskId: "task-committed",
          expectedVersion: 1,
          patch: { title: "Send thank-you card" },
        },
      );

      return task;
    };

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
    vi.stubGlobal(
      "fetch",
      donorFetch(
        portalFetch({
          from(table: string) {
            if (table === "posts") {
              return {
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
              };
            }

            throw new Error(`Unexpected portal table ${table}`);
          },
          rpc(fn: string) {
            if (fn === "feed_post_authors") {
              return {
                data: [{ bad_field: 123 }],
                error: null,
              };
            }

            throw new Error(`Unexpected portal RPC ${fn}`);
          },
        }),
      ),
    );

    const { GET } = await import("../../../../packages/api/src/posts/index");

    const res = await GET(
      new NextRequest("http://localhost/api/posts", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "donor",
        },
      }),
    );

    expect(res.status).toBe(400);
  });
});
