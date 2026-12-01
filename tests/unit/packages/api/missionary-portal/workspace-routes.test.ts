import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "../../../../../packages/database/worker-record-state";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";

const fake = vi.hoisted(() => ({
  placed: true,
  role: "missionary" as string,
  changed: false,
  answer: null as string | null,
  rpc: vi.fn(),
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
vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (original) => ({
    ...(await original<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: async () => fake,
    createBearerSessionClient: () => fake,
  }),
);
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
];
const COMMANDS = [
  "save_ministry_update",
  "withdraw_own_ministry_update",
  "add_partner",
];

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
  const chain: Record<string, unknown> = {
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
    then: (resolve: (value: unknown) => unknown) => resolve(listed),
  };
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
    if (COMMANDS.includes(fn))
      return query(
        fn,
        fake.placed
          ? fn === "save_ministry_update"
            ? { id: ID, revision: "2026-11-11T12:00:01.000Z" }
            : fn === "add_partner"
              ? {
                  donorId: ID,
                  partyId: ID,
                  commandLogId: ID,
                  duplicate: false,
                }
              : ID
          : null,
        fake.placed ? null : COMMAND_NOT_SET_UP,
        true,
      );
    if (!fn.startsWith("missionary_workspace_")) return query(fn, []);
    if (!fake.placed) return query(fn, null, NOT_SET_UP_ERROR);
    if (fake.changed && fn.endsWith("_write"))
      return query(fn, null, CHANGED_ERROR);
    if (
      fn === "missionary_workspace_post_delete" ||
      fn === "missionary_workspace_donor_write"
    )
      return query(fn, fake.answer, null, true);
    if (fn === "missionary_workspace_record") return query(fn, RECORD);
    if (fn === "missionary_workspace_record_write") return query(fn, RECORD);
    if (fn.endsWith("_write") || fn.endsWith("_create"))
      return query(fn, { id: ID, donor_id: null });
    return query(fn, []);
  });
  fake.from.mockImplementation((table: string) => {
    if (table === "profiles")
      return query(table, {
        id: PROFILE,
        email: "worker@example.test",
        first_name: "Ada",
        last_name: "Lovelace",
        avatar_url: null,
      });
    if (table === "donors")
      return query(table, {
        id: ID,
        giving_preferences: { defaultAnonymousToRecipient: false },
        donor_is_restricted_party: false,
      });
    if (table === "posts")
      return query(table, { id: ID, ministry_assignment_id: WORKER });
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
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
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
      expect(await response.json()).toMatchObject({
        error: WORKER_RECORD_NOT_SET_UP_MESSAGE,
        code: WORKER_RECORD_NOT_SET_UP,
      });
      expect(fake.update).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)(
    "%s asks the database with the organization and the selected membership only: no profile id, no released handler (never-2)",
    async (_name, invoke) => {
      const response = await invoke();
      expect(response.status, await response.clone().text()).toBeLessThan(300);
      const called = fake.rpc.mock.calls.map(([fn]) => fn as string);
      for (const fn of RELEASED) expect(called).not.toContain(fn);
      for (const [fn, args] of fake.rpc.mock.calls as [
        string,
        Record<string, unknown>,
      ][]) {
        if (!fn.startsWith("missionary_workspace_")) continue;
        expect(args, fn).toMatchObject({
          p_tenant_id: TENANT,
          p_assignment_id: MEMBERSHIP,
        });
        expect(args, fn).not.toHaveProperty("p_profile_id");
      }
    },
  );

  it("the dashboard reads partners and updates by the worker's key, gifts and pledges by the worker row, never by the caller's profile id (never-1)", async () => {
    expect((await portal.GET(request("GET"))).status).toBe(200);
    const by = (table: string) =>
      fake.filters
        .filter(([t, kind]) => t === table && kind === "eq")
        .map(([, , column, value]) => [column, value]);
    expect(by("donors")).toContainEqual(["ministry_assignment_id", WORKER]);
    expect(by("posts")).toContainEqual(["ministry_assignment_id", WORKER]);
    expect(by("donations")).toContainEqual(["missionary_id", WORKER]);
    expect(by("donor_pledges")).toContainEqual(["missionary_id", WORKER]);
    for (const table of ["donors", "posts"])
      expect(by(table)).not.toContainEqual(["missionary_id", PROFILE]);
  });

  it("the partner list reads partners by the worker's key and pledges by the worker row (never-1)", async () => {
    fake.from.mockImplementation((table: string) =>
      query(
        table,
        table === "donors"
          ? [{ id: ID, ministry_assignment_id: WORKER, name: "Pat" }]
          : [],
      ),
    );
    const response = await donors.GET(request("GET"));
    expect(response.status).toBe(200);
    expect(
      (await response.json()).donors.map((d: { id: string }) => d.id),
    ).toEqual([ID]);
    const by = (table: string) =>
      fake.filters
        .filter(([t, kind]) => t === table && kind === "eq")
        .map(([, , column, value]) => [column, value]);
    expect(by("donors")).toContainEqual(["ministry_assignment_id", WORKER]);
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
    ["tags", { tags: ["a"] }, { tags: ["a"] }],
    [
      "fields",
      PARTNER_FIELDS,
      {
        name: "Pat Doe",
        phone: null,
        mobile: "555",
        work_phone: null,
        type: "Individual",
        status: "Active",
        frequency: "Monthly",
        location: null,
        website: null,
        organization: null,
        title: null,
        spouse: null,
        birthday: null,
        anniversary: null,
        notes: "Met at church",
        address: {
          street: "1 Main",
          street2: "",
          city: "Gulu",
          state: "",
          zip: "",
          country: "USA",
        },
      },
    ],
  ] as const)(
    "a partner edit (%s) is one call to missionary_workspace_donor_write, which decides placement, the key, anonymity and the restricted-person rule where it writes; the route reads and updates no donor itself (C2; red: a read, then an update by key)",
    async (_name, body, patch) => {
      const response = await patchDonor(request("PATCH", "/x", body), params);
      expect(response.status).toBe(200);
      expect(fake.rpc.mock.calls).toEqual([
        [
          "missionary_workspace_donor_write",
          {
            p_tenant_id: TENANT,
            p_assignment_id: MEMBERSHIP,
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

  it("a partner activity is one call to missionary_workspace_activity_create, which decides whether the partner is shown where it writes; the route reads no donor (C2; red: a read first)", async () => {
    const response = await POST_ACTIVITY(
      request("POST", "/x", { activityType: "note", note: "Met" }),
      params,
    );
    expect(response.status).toBe(201);
    expect(fake.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "missionary_workspace_activity_create",
    ]);
    expect(fake.from).not.toHaveBeenCalledWith("donors");
  });

  it.each([
    [WORKER, 200],
    [PROFILE, 200],
    [OTHER, 404],
  ] as const)(
    "the gift history of a missionary asked by %s reads the resolved worker's gifts or nothing: an id never chooses whose (ruling 2, never-2)",
    async (asked, status) => {
      const response = await metricsFor(asked);
      expect(response.status).toBe(status);
      const gifts = fake.filters.filter(([t]) => t === "donations");
      if (status === 200)
        expect(gifts).toContainEqual([
          "donations",
          "eq",
          "missionary_id",
          WORKER,
        ]);
      else expect(gifts).toEqual([]);
      expect(fake.filters.filter(([t]) => t === "missionaries")).toEqual([]);
    },
  );

  const staffReads = (byId: unknown, byProfile: unknown) => {
    fake.role = "staff";
    fake.from.mockImplementation((table: string) => {
      if (table !== "missionaries") return query(table, []);
      const asked = fake.filters.filter(([t]) => t === "missionaries").length;
      return query(table, asked === 0 ? byId : byProfile);
    });
  };
  const missionaryFilters = () =>
    fake.filters
      .filter(([t]) => t === "missionaries")
      .map(([, kind, column, value]) => [kind, column, value]);

  it("staff read a worker's gift history by the worker's id, and never in one read by worker or profile id (C9; red: one .or read, which answers 500 when the id is one worker's id and another person's profile id)", async () => {
    staffReads({ id: OTHER, tenant_id: TENANT, profile_id: PROFILE }, null);
    expect((await metricsFor(OTHER)).status).toBe(200);
    expect(missionaryFilters().sort()).toEqual(
      [
        ["eq", "id", OTHER],
        ["eq", "tenant_id", TENANT],
      ].sort(),
    );
    expect(fake.filters).toContainEqual([
      "donations",
      "eq",
      "missionary_id",
      OTHER,
    ]);
    expect(fake.rpc.mock.calls).toEqual([
      [
        "posted_gift_effective_lines_for_tenant",
        expect.objectContaining({
          p_tenant_id: TENANT,
          p_missionary_id: OTHER,
        }),
      ],
    ]);
  });

  it("staff asking by a profile id read that person's worker only where no worker of the organization has that id (C9; red: one .or read)", async () => {
    staffReads(null, { id: WORKER, tenant_id: TENANT, profile_id: OTHER });
    expect((await metricsFor(OTHER)).status).toBe(200);
    expect(missionaryFilters().sort()).toEqual(
      [
        ["eq", "id", OTHER],
        ["eq", "tenant_id", TENANT],
        ["eq", "profile_id", OTHER],
        ["eq", "tenant_id", TENANT],
      ].sort(),
    );
    expect(fake.filters).toContainEqual([
      "donations",
      "eq",
      "missionary_id",
      WORKER,
    ]);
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
      "missionary_workspace_record",
      "missionary_workspace_record_write",
    ]);
  });

  it.each([
    [
      "follower requests",
      () => followers.GET(request("GET")),
      "missionary_workspace_follower_requests",
    ],
    [
      "follower decision",
      () =>
        follower.PATCH(request("PATCH", "/x", { status: "approved" }), params),
      "missionary_workspace_follower_request_write",
    ],
    [
      "follower delete",
      () => follower.DELETE(request("DELETE"), params),
      "missionary_workspace_follower_request_write",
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
    expect(await response.json()).toMatchObject({
      code: WORKER_RECORD_CHANGED,
    });
  });

  it("an update delete is one call to missionary_workspace_post_delete with the request's address and agent; the route reads no post and never calls atomic_delete_post_with_audit (C2; red: a read, then the unchecked delete)", async () => {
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
        "missionary_workspace_post_delete",
        {
          p_tenant_id: TENANT,
          p_assignment_id: MEMBERSHIP,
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
      .map(([, , column, value]) => [column, value]);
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
        fn === "missionary_workspace_record"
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
    const body = await response.json();
    expect(body.requests).toEqual([
      expect.objectContaining({
        name: "Anonymous partner",
        donor_id: null,
        avatar_url: null,
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("Hidden Name");
  });
});
