import { isObjectValue } from "../../../../../packages/auth/guards";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "../../../../../packages/database/worker-record-state";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import * as portal from "../../../../../packages/api/src/missionary-portal";
import { POST as addPartner } from "../../../../../packages/api/src/missionary-portal/add-partner";
import {
  PATCH as patchDonor,
  POST_ACTIVITY,
} from "../../../../../packages/api/src/missionary-portal/donor";
import * as donors from "../../../../../packages/api/src/missionary-portal/donors";
import * as task from "../../../../../packages/api/src/missionary-portal/task";
import * as tasks from "../../../../../packages/api/src/missionary-portal/tasks";
import * as followers from "../../../../../packages/api/src/follower-requests";
import * as follower from "../../../../../packages/api/src/follower-requests/request";
import { GET as metrics } from "../../../../../packages/api/src/missionaries/metrics";
import * as posts from "../../../../../packages/api/src/posts";
import * as post from "../../../../../packages/api/src/posts/post";
import { POST as withdraw } from "../../../../../packages/api/src/posts/withdraw";
import * as profile from "../../../../../packages/api/src/profile";

const fake = vi.hoisted(() => ({
  placed: true,
  role: "missionary" as string,
  changed: false,
  answer: null as string | null,
  rpc: vi.fn<(name: string, args?: unknown) => ReturnType<typeof query>>(),
  from: vi.fn(),
  update: vi.fn(),
  filters: [] as [string, string, string, unknown][],
}));

const TENANT = "00000000-0000-4000-8000-0000000000c1";
const PROFILE = "00000000-0000-4000-8000-0000000000c2";
const MEMBERSHIP = "00000000-0000-4000-8000-0000000000c3";
const WORKER = "00000000-0000-4000-8000-0000000000c4";
const OTHER = "00000000-0000-4000-8000-0000000000c5";
const ID = "00000000-0000-4000-8000-0000000000c6";

vi.mock("../../../../../packages/api/src/profile/revisions", () => ({
  readOwnProfileRevision: async () => null,
  submitProfileChanges: async () => null,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => ({ client: fake, error: null }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => fake,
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
      assignmentId: MEMBERSHIP,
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

const NOT_SET_UP_ERROR = {
  code: "55000",
  message:
    "Your sign-in isn't connected to a worker record in this organization yet.",
  hint: "worker_record_not_set_up",
  details: null,
};

const COMMAND_NOT_SET_UP = {
  code: "42501",
  message: "tenant_guard: the caller has no ministry in this tenant",
  hint: "worker_record_not_set_up",
  details: null,
};

const CHANGED_ERROR = {
  code: "40001",
  message: "The worker record changed during the write; nothing was written.",
  hint: "worker_record_changed",
  details: null,
};

const RELEASED = [
  "missionary_own_record",
  "missionary_own_record_write",
  "missionary_owned_tasks",
  "missionary_task_write",
  "missionary_activities",
  "missionary_activity_create",
  "missionary_follower_requests",
  "missionary_follower_request_write",
  "missionary_directory",
  "missionary_workspace_record",
  "missionary_workspace_record_write",
  "missionary_workspace_tasks",
  "missionary_workspace_task_write",
  "missionary_workspace_activities",
  "missionary_workspace_activity_create",
  "missionary_workspace_follower_requests",
  "missionary_workspace_follower_request_write",
  "missionary_workspace_donor_write",
  "missionary_workspace_post_delete",
];

const COMMANDS = new Set([
  "save_ministry_update",
  "withdraw_own_ministry_update",
  "add_partner",
]);

const WORKER_RPCS = new Set([
  "missionary_own_workspace_record",
  "missionary_own_legacy_gifts",
  "missionary_own_partners",
  "missionary_own_donor_activities",
  "missionary_own_tasks",
  "missionary_own_follower_requests",
  "update_missionary_partner",
  "record_missionary_partner_activity",
  "write_missionary_task",
  "decide_follower_request",
  "delete_own_ministry_update",
  "update_own_profile",
]);

function fieldPolicyQuery() {
  const filters: Record<string, string> = {};

  const fieldsByRecord = new Map<string, readonly string[]>([
    ["profiles", ["email", "first_name", "last_name", "avatar_url"]],
    [
      "missionaries",
      [
        "bio",
        "mission_field",
        "funding_goal",
        "current_funding",
        "tagline",
        "location",
        "phone",
        "cover_url",
        "social_links",
      ],
    ],
    [
      "donors",
      [
        "name",
        "email",
        "phone",
        "mobile",
        "work_phone",
        "preferred_contact",
        "avatar_url",
        "location",
        "website",
        "organization",
        "birthday",
        "anniversary",
        "spouse",
        "total_given",
        "last_gift_date",
        "last_gift_amount",
        "gift_count",
        "frequency",
        "has_active_pledge",
      ],
    ],
  ]);

  const chain = {
    select: () => chain,
    eq: (column: string, value: string) => {
      filters[column] = value;

      return chain;
    },
    is: async () => {
      const recordType = filters.record_type ?? "";
      const surface = filters.surface ?? "";

      return {
        data: (fieldsByRecord.get(recordType) ?? []).map((field_key) => ({
          record_type: recordType,
          field_key,
          surface,
          tenant_id: null,
          visible: true,
          editable: true,
          exportable: false,
          sensitivity_category: "contact",
        })),
        error: null,
      };
    },
  };

  return chain;
}

function query(
  table: string,
  data: unknown,
  error: unknown = null,
  scalar = false,
) {
  const result = { data, error };

  const listed = {
    data: scalar || data === null || Array.isArray(data) ? data : [data],
    error,
  };

  const chain = Object.assign(Promise.resolve(listed), {
    select: () => chain,
    update: (value: unknown) => {
      fake.update(table, value);

      return chain;
    },
    eq: (column: string, value: unknown) => {
      fake.filters.push([table, "eq", column, value]);

      return chain;
    },
    neq: (column: string, value: unknown) => {
      fake.filters.push([table, "neq", column, value]);

      return chain;
    },
    in: () => chain,
    or: (value: string) => {
      fake.filters.push([table, "or", value, null]);

      return chain;
    },
    gt: () => chain,
    gte: () => chain,
    contains: () => chain,
    order: () => chain,
    range: () => chain,
    limit: () => chain,
    single: async () => result,
    maybeSingle: async () => result,
  });

  return chain;
}

const RECORD = {
  id: WORKER,
  tenant_id: TENANT,
  profile_id: PROFILE,
  bio: null,
  tagline: null,
  location: null,
  phone: null,
  cover_url: null,
  social_links: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  fake.placed = true;
  fake.changed = false;
  fake.answer = ID;
  fake.role = "missionary";
  fake.filters.length = 0;
  fake.rpc.mockImplementation((fn: string) => {
    if (COMMANDS.has(fn)) {
      if (!fake.placed) {
        return query(fn, null, COMMAND_NOT_SET_UP, true);
      }

      if (fn === "save_ministry_update") {
        return query(
          fn,
          { id: ID, revision: "2026-11-11T12:00:01.000Z" },
          null,
          true,
        );
      }

      const result =
        fn === "add_partner"
          ? { donorId: ID, partyId: ID, commandLogId: ID, duplicate: false }
          : ID;

      return query(fn, result, null, true);
    }

    if (!WORKER_RPCS.has(fn)) {
      return query(fn, []);
    }

    if (!fake.placed) {
      return query(fn, null, NOT_SET_UP_ERROR);
    }

    if (
      fake.changed &&
      (fn === "update_own_profile" ||
        fn === "update_missionary_partner" ||
        fn === "write_missionary_task" ||
        fn === "decide_follower_request")
    ) {
      return query(fn, null, CHANGED_ERROR);
    }

    if (
      fn === "delete_own_ministry_update" ||
      fn === "update_missionary_partner"
    ) {
      return query(fn, fake.answer, null, true);
    }

    if (fn === "missionary_own_workspace_record") {
      return query(fn, RECORD);
    }

    if (fn === "update_own_profile") {
      return query(
        fn,
        {
          profile: {
            id: PROFILE,
            email: "worker@example.test",
            first_name: "Ada",
            last_name: "Lovelace",
            avatar_url: null,
          },
          missionary: RECORD,
        },
        null,
        true,
      );
    }

    if (
      fn === "write_missionary_task" ||
      fn === "decide_follower_request" ||
      fn === "record_missionary_partner_activity"
    ) {
      return query(fn, { id: ID, donor_id: null });
    }

    return query(fn, []);
  });
  fake.from.mockImplementation((table: string) => {
    if (table === "field_policies") {
      return fieldPolicyQuery();
    }

    if (table === "profiles") {
      return query(table, {
        id: PROFILE,
        email: "worker@example.test",
        first_name: "Ada",
        last_name: "Lovelace",
        avatar_url: null,
      });
    }

    if (table === "donors") {
      return query(table, {
        id: ID,
        giving_preferences: { defaultAnonymousToRecipient: false },
        donor_is_restricted_party: false,
      });
    }

    if (table === "posts") {
      return query(table, { id: ID, ministry_assignment_id: WORKER });
    }

    return query(table, []);
  });
});

function request(method: string, path = "/api/resource", body?: unknown) {
  return new NextRequest(`https://app.test${path}`, {
    method,
    headers: {
      authorization: "Bearer caller-token",
      "sec-fetch-site": "same-origin",
      "idempotency-key": "88888888-8888-4888-8888-888888888888",
      ...(Boolean(body) && { "content-type": "application/json" }),
    },
    ...(Boolean(body) && { body: JSON.stringify(body) }),
  });
}

const params = {
  params: Promise.resolve({
    taskId: ID,
    requestId: ID,
    donorId: ID,
    postId: ID,
    id: WORKER,
  }),
};

const metricsFor = (id: string) =>
  metrics(request("GET", `/api/missionaries/${id}/metrics`), {
    params: Promise.resolve({ id }),
  });

const POST_BODY = { content: "<p>News</p>", visibility: "public" };

const ROUTES: [string, () => Promise<Response>][] = [
  ["dashboard figures", () => portal.GET(request("GET"))],
  ["gift history", () => metricsFor(WORKER)],
  ["partner list", () => donors.GET(request("GET"))],
  [
    "partner add",
    () =>
      addPartner(
        request("POST", "/api/missionary/donors", {
          name: "Pat",
          type: "Individual",
          frequency: "Monthly",
          location: "Gulu",
        }),
      ),
  ],
  [
    "partner tags",
    () => patchDonor(request("PATCH", "/x", { tags: [] }), params),
  ],
  [
    "partner activity",
    () =>
      POST_ACTIVITY(
        request("POST", "/x", { activityType: "note", note: "Met" }),
        params,
      ),
  ],
  ["task list", () => tasks.GET(request("GET"))],
  ["task create", () => tasks.POST(request("POST", "/x", { title: "Call" }))],
  [
    "task edit",
    () => task.PATCH(request("PATCH", "/x", { title: "Call" }), params),
  ],
  ["task delete", () => task.DELETE(request("DELETE"), params)],
  ["follower requests", () => followers.GET(request("GET"))],
  [
    "follower decision",
    () =>
      follower.PATCH(request("PATCH", "/x", { status: "approved" }), params),
  ],
  ["follower delete", () => follower.DELETE(request("DELETE"), params)],
  ["own updates", () => posts.GET(request("GET", "/api/posts?status=draft"))],
  ["update create", () => posts.POST(request("POST", "/api/posts", POST_BODY))],
  [
    "update edit",
    () =>
      post.PATCH(
        request("PATCH", "/x", {
          title: "T",
          content: "<p>News</p>",
          visibility: "public",
          status: "draft",
        }),
        params,
      ),
  ],
  ["update withdraw", () => withdraw(request("POST"), params)],
  ["update delete", () => post.DELETE(request("DELETE"), params)],
  ["own record", () => profile.GET(request("GET"))],
  [
    "own record write",
    () => profile.PATCH(request("PATCH", "/x", { missionField: "Training" })),
  ],
];

describe("AL-2678 WP5 rest part C: the workspace routes", () => {
  it.each(ROUTES)(
    "%s answers a caller the workspace cannot place 409 WORKER_RECORD_NOT_SET_UP with the one sentence, never an empty list, and writes nothing (ruling 3, never-4; red: the routes answer 200 with empty lists, 404 or 403)",
    async (_name, invoke) => {
      fake.placed = false;
      const response = await invoke();
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
        code: WORKER_RECORD_NOT_SET_UP,
      });
      expect(fake.update).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)(
    "%s uses caller-token RPCs with no profile id, no assignment id, and no released handler (never-2)",
    async (_name, invoke) => {
      const response = await invoke();
      expect(response.status, await response.clone().text()).toBeLessThan(300);
      const called = fake.rpc.mock.calls.map(([fn]) => fn);

      for (const fn of RELEASED) {
        expect(called).not.toContain(fn);
      }

      for (const [fn, callArgs] of fake.rpc.mock.calls) {
        if (!isObjectValue(callArgs)) {
          continue;
        }

        expect(callArgs, fn).not.toHaveProperty("p_profile_id");
        expect(callArgs, fn).not.toHaveProperty("p_assignment_id");
      }
    },
  );

  it("the dashboard reads partners through missionary_own_partners, legacy gifts through missionary_own_legacy_gifts with no id from the caller, and updates/pledges by the worker row, never by the caller's profile id (never-1)", async () => {
    expect((await portal.GET(request("GET"))).status).toBe(200);

    const by = (table: string) =>
      fake.filters
        .filter(([t, kind]) => t === table && kind === "eq")
        .map((filter) => [filter[2], filter[3]]);

    expect(fake.rpc.mock.calls.map(([fn]) => fn)).toContain(
      "missionary_own_partners",
    );
    expect(by("posts")).toContainEqual(["ministry_assignment_id", WORKER]);
    expect(
      fake.rpc.mock.calls.filter(
        ([fn]) => fn === "missionary_own_legacy_gifts",
      ),
    ).toEqual([["missionary_own_legacy_gifts"]]);
    expect(by("missionary_own_legacy_gifts")).toEqual([["tenant_id", TENANT]]);
    expect(by("donations")).toEqual([]);
    expect(by("donor_pledges")).toContainEqual(["missionary_id", WORKER]);

    for (const table of ["donors", "posts"]) {
      expect(by(table)).not.toContainEqual(["missionary_id", PROFILE]);
    }
  });

  it("the partner list reads partners through missionary_own_partners and pledges by the worker row (never-1)", async () => {
    const baseRpc = fake.rpc.getMockImplementation();
    assert.isDefined(baseRpc);
    fake.rpc.mockImplementation((fn: string, callArgs?: unknown) =>
      fn === "missionary_own_partners"
        ? query(fn, [{ id: ID, ministry_assignment_id: WORKER, name: "Pat" }])
        : baseRpc(fn, callArgs),
    );
    const response = await donors.GET(request("GET"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      donors: [{ id: ID }],
    });

    const by = (table: string) =>
      fake.filters
        .filter(([t, kind]) => t === table && kind === "eq")
        .map((filter) => [filter[2], filter[3]]);

    expect(fake.rpc.mock.calls.map(([fn]) => fn)).toContain(
      "missionary_own_partners",
    );
    expect(by("donor_pledges")).toContainEqual(["missionary_id", WORKER]);
    expect(by("donors")).not.toContainEqual(["missionary_id", PROFILE]);
  });

  const PARTNER_FIELDS = {
    name: " Pat Doe ",
    phone: "",
    mobile: "555",
    work_phone: "",
    preferred_contact: null,
    type: "Individual",
    status: "Active",
    frequency: " Monthly ",
    location: "",
    website: "",
    organization: "",
    title: "",
    spouse: "",
    birthday: "",
    anniversary: "",
    notes: "Met at church",
    street: "1 Main",
    street2: "",
    city: "Gulu",
    state: "",
    zip: "",
  };

  it.each([
    ["tags", { tags: ["a"] }, {}],
    [
      "fields",
      PARTNER_FIELDS,
      {
        name: "Pat Doe",
        phone: null,
        mobile: "555",
        work_phone: null,
        location: null,
        website: null,
        organization: null,
        spouse: null,
        birthday: null,
        anniversary: null,
      },
    ],
    [
      "manifest-only fields beside a phone",
      {
        phone: "555-0199",
        type: "Church",
        status: "At Risk",
        frequency: "Quarterly",
        title: "Pastor",
        notes: "Staff note",
        street: "1 Main",
        street2: "Unit 2",
        city: "Gulu",
        state: "Northern",
        zip: "256",
      },
      { phone: "555-0199" },
    ],
  ] as const)(
    "a partner edit (%s) is one call to update_missionary_partner, which decides placement, the key, anonymity and the restricted-person rule where it writes; the route reads and updates no donor itself (C2; red: a read, then an update by key)",
    async (_name, body, patch) => {
      const response = await patchDonor(request("PATCH", "/x", body), params);
      expect(response.status).toBe(200);
      expect(fake.rpc.mock.calls).toEqual([
        [
          "update_missionary_partner",
          {
            p_tenant_id: TENANT,
            p_donor_id: ID,
            p_patch: patch,
          },
        ],
      ]);
      expect(fake.from).not.toHaveBeenCalledWith("donors");
      expect(fake.update).not.toHaveBeenCalled();
    },
  );

  it("a partner edit the entry answers with nothing (not the worker's, anonymous or a restricted person) is 404 (C2)", async () => {
    fake.answer = null;

    const response = await patchDonor(
      request("PATCH", "/x", { tags: ["a"] }),
      params,
    );

    expect(response.status).toBe(404);
  });

  it("a partner activity is one call to record_missionary_partner_activity, which decides whether the partner is shown where it writes; the route reads no donor (C2; red: a read first)", async () => {
    const response = await POST_ACTIVITY(
      request("POST", "/x", { activityType: "note", note: "Met" }),
      params,
    );

    expect(response.status).toBe(201);
    expect(fake.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "record_missionary_partner_activity",
    ]);
    expect(fake.from).not.toHaveBeenCalledWith("donors");
  });

  it.each([
    [WORKER, 200],
    [PROFILE, 200],
    [OTHER, 404],
  ] as const)(
    "the gift history of a missionary asked by %s reads the caller's own legacy gifts through missionary_own_legacy_gifts, with no id, or nothing: an id never chooses whose (ruling 2, never-2)",
    async (asked, status) => {
      const response = await metricsFor(asked);
      expect(response.status).toBe(status);

      const legacy = fake.rpc.mock.calls.filter(
        ([fn]) => fn === "missionary_own_legacy_gifts",
      );

      expect(legacy).toEqual(
        status === 200 ? [["missionary_own_legacy_gifts"]] : [],
      );
      expect(fake.filters.filter(([t]) => t === "donations")).toEqual([]);
      expect(fake.filters.filter(([t]) => t === "missionaries")).toEqual([]);
    },
  );

  const staffReads = (byId: unknown, byProfile: unknown) => {
    fake.role = "staff";
    fake.from.mockImplementation((table: string) => {
      if (table !== "missionaries") {
        return query(table, []);
      }

      const asked = fake.filters.filter(([t]) => t === "missionaries").length;

      return query(table, asked === 0 ? byId : byProfile);
    });
  };

  const compareFilters = (
    left: readonly unknown[],
    right: readonly unknown[],
  ) => {
    const a = left.join(",");
    const b = right.join(",");

    if (a === b) {
      return 0;
    }

    return a < b ? -1 : 1;
  };

  const missionaryFilters = () =>
    fake.filters
      .filter(([t]) => t === "missionaries")
      .map(([, kind, column, value]) => [kind, column, value]);

  it("staff read a worker's gift history by the worker's id, and never in one read by worker or profile id (C9; red: one .or read, which answers 500 when the id is one worker's id and another person's profile id)", async () => {
    staffReads({ id: OTHER, tenant_id: TENANT, profile_id: PROFILE }, null);
    expect((await metricsFor(OTHER)).status).toBe(200);
    expect(missionaryFilters().sort(compareFilters)).toEqual(
      [
        ["eq", "id", OTHER],
        ["eq", "tenant_id", TENANT],
      ].sort(compareFilters),
    );
    expect(fake.filters).toContainEqual([
      "donations",
      "eq",
      "missionary_id",
      OTHER,
    ]);
    expect(fake.rpc.mock.calls).toEqual([
      [
        "posted_gift_effective_lines_for_staff",
        expect.objectContaining({
          p_missionary_id: OTHER,
        }),
      ],
    ]);
  });

  it("staff asking by a profile id does not fall back to missionaries.profile_id (AL-2677 WP5 unblocker)", async () => {
    staffReads(null, { id: WORKER, tenant_id: TENANT, profile_id: OTHER });
    expect((await metricsFor(OTHER)).status).toBe(404);
    expect(missionaryFilters().sort(compareFilters)).toEqual(
      [
        ["eq", "id", OTHER],
        ["eq", "tenant_id", TENANT],
      ].sort(compareFilters),
    );
    expect(fake.filters.filter(([t]) => t === "donations")).toEqual([]);
  });

  it("staff asking by an id no worker of the organization has, as a worker or a login, are answered 404 (C9)", async () => {
    staffReads(null, null);
    expect((await metricsFor(OTHER)).status).toBe(404);
    expect(fake.filters.filter(([t]) => t === "donations")).toEqual([]);
  });

  it("a profile save asks for the caller's worker once and writes it once, the write's answer being the record it shows (C7; red: the record read three times)", async () => {
    const response = await profile.PATCH(
      request("PATCH", "/x", { missionField: "Training" }),
    );

    expect(response.status).toBe(200);
    expect(fake.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "missionary_own_workspace_record",
      "update_own_profile",
    ]);
  });

  it.each([
    [
      "follower requests",
      () => followers.GET(request("GET")),
      "missionary_own_follower_requests",
    ],
    [
      "follower decision",
      () =>
        follower.PATCH(request("PATCH", "/x", { status: "approved" }), params),
      "decide_follower_request",
    ],
    [
      "follower delete",
      () => follower.DELETE(request("DELETE"), params),
      "decide_follower_request",
    ],
  ] as const)(
    "%s asks the database once: its entry is the check (C7; red: the record read first)",
    async (_name, invoke, entry) => {
      const response = await invoke();
      expect(response.status).toBeLessThan(300);
      expect(fake.rpc.mock.calls.map(([fn]) => fn)).toEqual([entry]);
    },
  );

  it("the own record write, whose worker row a re-link changed while it ran, answers 409 WORKER_RECORD_CHANGED; the other writers lock the login's key first, so they meet the unplaced answer instead (never-3; C6)", async () => {
    fake.changed = true;

    const response = await profile.PATCH(
      request("PATCH", "/x", { missionField: "Training" }),
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: WORKER_RECORD_CHANGED,
    });
  });

  it("an update delete is one call to delete_own_ministry_update with the request's address and agent; the route reads no post and never calls atomic_delete_post_with_audit (C2; red: a read, then the unchecked delete)", async () => {
    const response = await post.DELETE(
      new NextRequest("https://app.test/x", {
        method: "DELETE",
        headers: {
          authorization: "Bearer caller-token",
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.9",
          "user-agent": "vitest",
        },
      }),
      params,
    );

    expect(response.status).toBe(200);
    expect(fake.rpc.mock.calls).toEqual([
      [
        "delete_own_ministry_update",
        {
          p_tenant_id: TENANT,
          p_post_id: ID,
          p_ip_address: "203.0.113.9",
          p_user_agent: "vitest",
        },
      ],
    ]);
    expect(fake.from).not.toHaveBeenCalledWith("posts");
  });

  it("an update delete the entry answers with nothing (not the caller's under the worker's key) is 404 (C2, C3)", async () => {
    fake.answer = null;
    const response = await post.DELETE(request("DELETE"), params);
    expect(response.status).toBe(404);
  });

  it("the own lane lists exactly what its writers accept: the organization's updates under the worker's key that the caller authored (C3; red: by author only)", async () => {
    const response = await posts.GET(request("GET", "/api/posts?status=draft"));
    expect(response.status).toBe(200);

    const by = fake.filters
      .filter(([t, kind]) => t === "posts" && kind === "eq")
      .map((filter) => [filter[2], filter[3]]);

    expect(by).toEqual(
      expect.arrayContaining([
        ["tenant_id", TENANT],
        ["ministry_assignment_id", WORKER],
        ["author_user_id", PROFILE],
      ]),
    );
  });

  it("follower requests name their donor from the columns joined in SQL, masked when anonymous, never through a hint (invariant 4, never-5)", async () => {
    fake.rpc.mockImplementation((fn: string) =>
      query(
        fn,
        fn === "missionary_own_workspace_record"
          ? RECORD
          : [
              {
                id: ID,
                donor_id: ID,
                status: "pending",
                access_level: "view",
                created_at: "2026-11-28T00:00:00Z",
                updated_at: null,
                donor_name: "Hidden Name",
                donor_avatar_url: "https://img.test/a.png",
                donor_total_given: 10,
                donor_giving_preferences: {},
                donor_is_restricted_party: false,
              },
            ],
      ),
    );
    const response = await followers.GET(request("GET"));
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    expect(body).toHaveProperty("requests", [
      expect.objectContaining({
        name: "Anonymous partner",
        donor_id: null,
        avatar_url: null,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("Hidden Name");
  });
});
