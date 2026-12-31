import { isDeepStrictEqual } from "node:util";
import type { SessionRpc } from "../admin/staff-clients";
import type { Database } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { isObjectValue } from "../../../../../packages/auth/guards";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "../../../../../packages/database/worker-record-state";
import { callerFetch } from "../admin/organization-funds-fixture";
import * as portal from "../../../../../packages/api/src/missionary-portal";
import { POST as addPartner } from "../../../../../packages/api/src/missionary-portal/add-partner";
import {
  PATCH as patchDonor,
  POST_ACTIVITY,
  PUT_UPDATE_ACCESS,
} from "../../../../../packages/api/src/missionary-portal/donor";
import * as donors from "../../../../../packages/api/src/missionary-portal/donors";
import { taskCommandDone } from "../../../../../packages/api/tests/fixtures/missionary-task-command";
import * as task from "../../../../../packages/api/src/missionary-portal/task";
import * as taskCounts from "../../../../../packages/api/src/missionary-portal/task-counts";
import * as tasks from "../../../../../packages/api/src/missionary-portal/tasks";
import * as followers from "../../../../../packages/api/src/follower-requests";
import * as follower from "../../../../../packages/api/src/follower-requests/request";
import { GET as metrics } from "../../../../../packages/api/src/missionaries/metrics";
import * as posts from "../../../../../packages/api/src/posts";
import * as post from "../../../../../packages/api/src/posts/post";
import { POST as withdraw } from "../../../../../packages/api/src/posts/withdraw";
import * as profile from "../../../../../packages/api/src/profile";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";
import { hasMethod } from "../file-route-fixture";

let answer: string | null = null;

const fake = {
  placed: true,
  role: "missionary",
  changed: false,
  rpcReply: vi.fn<(name: string, args?: unknown) => ReturnType<typeof query>>(),
  tableReply:
    vi.fn<
      (
        table: string,
        params: URLSearchParams,
      ) => { data: unknown; error: unknown }
    >(),
  filters: new Array<[string, string, string, unknown]>(),
};

const TENANT = "00000000-0000-4000-8000-0000000000c1";
const PROFILE = "00000000-0000-4000-8000-0000000000c2";
const MEMBERSHIP = "00000000-0000-4000-8000-0000000000c3";
const WORKER = "00000000-0000-4000-8000-0000000000c4";
const OTHER = "00000000-0000-4000-8000-0000000000c5";
const ID = "00000000-0000-4000-8000-0000000000c6";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Workspace writes trigger Next cache invalidation without a live incremental cache in this suite.
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));

const unexpected: unknown[] = [];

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
  "write_missionary_task",
];

const COMMANDS = new Set([
  "create_ministry_update",
  "save_ministry_update",
  "withdraw_own_ministry_update",
  "add_partner",
]);

const WORKER_RPCS = new Set([
  "missionary_own_workspace_record",
  "missionary_own_legacy_gifts",
  "missionary_supporters",
  "missionary_supporter_recent_gifts",
  "missionary_own_donor_activities",
  "missionary_own_pledge_rows",
  "missionary_supporter_monthly",
  "missionary_own_tasks",
  "missionary_task_page",
  "missionary_task_counts",
  "missionary_task_command",
  "missionary_removed_update_readers",
  "missionary_partner_kinds",
  "set_partner_update_access",
  "missionary_supporter_requests",
  "update_missionary_partner",
  "record_missionary_partner_activity",
  "decide_follower_request",
  "delete_own_ministry_update",
  "update_own_profile",
]);

function fieldPolicyQuery(filters: URLSearchParams) {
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
    ["parties", ["party_kind"]],
    ["org_profiles", ["org_type", "legal_name"]],
  ]);

  const record = filters.get("record_type");
  const selected = filters.get("surface");

  if (
    !record?.startsWith("eq.") ||
    !selected?.startsWith("eq.") ||
    filters.get("tenant_id") !== "is.null"
  ) {
    throw new Error("Unscoped field policy");
  }

  const recordType = record.slice(3);
  const surface = selected.slice(3);
  const fields = fieldsByRecord.get(recordType);

  if (!fields) {
    throw new Error(`Unexpected field policy ${recordType}`);
  }

  return {
    data: fields.map((field_key) => ({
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
}

function query(data: unknown, error: unknown = null, scalar = false) {
  return { data, error, scalar };
}

function observeSession() {
  const client = createServerClient<Database>(
    "http://127.0.0.1:54321",
    "test-anon-key",
    {
      cookies: { getAll: () => [] },
    },
  );

  const prototype = Reflect.getPrototypeOf(client);

  if (
    !hasMethod(prototype, client, "from") ||
    !hasMethod(prototype, client, "rpc")
  ) {
    throw new Error("Session methods unavailable");
  }

  const table = client.from("profiles");
  const tablePrototype = Reflect.getPrototypeOf(table);

  if (!hasMethod(tablePrototype, table, "update")) {
    throw new Error("Query methods unavailable");
  }

  return {
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
    update: vi.spyOn(tablePrototype, "update"),
  };
}

let observed: ReturnType<typeof observeSession>;
const dispatched: string[] = [];

const otherRpcs = new Set([
  "missionary_partners_with_gifts",
  "missionary_posted_gift_history",
  "posted_gift_effective_lines_for_staff",
  "staff_resolve_metrics_worker",
  "staff_worker_legacy_gifts",
  "feed_post_authors",
  "get_user_post_interactions",
  "donor_own_avatar_state",
]);

const tables = new Set([
  "profiles",
  "donors",
  "posts",
  "missionaries",
  "donations",
  "contribution_adjustments",
  "ministry_profile_revisions",
  "field_policies",
]);

function countedRange(req: Request, body: unknown) {
  const headers = new Headers();

  if (
    Array.isArray(body) &&
    (req.headers.get("prefer") ?? "").includes("count=exact")
  ) {
    headers.set(
      "content-range",
      body.length === 0 ? "*/0" : `0-${body.length - 1}/${body.length}`,
    );
  }

  return headers;
}

function sortedByUnselectedColumn(searchParams: URLSearchParams) {
  const selected = searchParams.get("select")?.split(",") ?? ["*"];

  return (searchParams.get("order")?.split(",") ?? [])
    .map((clause) => clause.split(".")[0] ?? "")
    .find((column) => !selected.includes("*") && !selected.includes(column));
}

async function workspaceReply(url: URL, req: Request) {
  const { pathname, searchParams } = url;
  const name = pathname.slice(pathname.lastIndexOf("/") + 1);
  const rpc = pathname === `/rest/v1/rpc/${name}` && req.method === "POST";
  const table = pathname === `/rest/v1/${name}` && req.method === "GET";

  if (
    !(
      rpc &&
      (COMMANDS.has(name) || WORKER_RPCS.has(name) || otherRpcs.has(name))
    ) &&
    !(table && tables.has(name))
  ) {
    throw new Error(`Unexpected workspace request ${req.method} ${pathname}`);
  }

  dispatched.push(pathname);

  const unselected = rpc ? sortedByUnselectedColumn(searchParams) : undefined;

  if (unselected !== undefined) {
    return Response.json(
      {
        code: "42703",
        message: `column record.${unselected} does not exist`,
      },
      { status: 400 },
    );
  }

  const reply: { data: unknown; error: unknown; scalar?: boolean } = rpc
    ? fake.rpcReply(name, await req.json())
    : fake.tableReply(name, searchParams);

  for (const [column, value] of searchParams) {
    if (column === "or") {
      fake.filters.push([name, "or", value.slice(1, -1), null]);
    } else if (value.startsWith("eq.") || value.startsWith("neq.")) {
      const kind = value.startsWith("eq.") ? "eq" : "neq";
      fake.filters.push([name, kind, column, value.slice(kind.length + 1)]);
    }
  }

  const single =
    req.headers.get("accept") === "application/vnd.pgrst.object+json";

  const { data, error, scalar } = reply;

  const body =
    scalar || single || data === null || Array.isArray(data) ? data : [data];

  return Response.json(error ?? body, {
    status: error === null ? 200 : 400,
    headers: countedRange(req, error === null ? body : null),
  });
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

const NO_TASKS_COUNTED = {
  by_status: {
    not_started: 0,
    in_progress: 0,
    waiting: 0,
    completed: 0,
    deferred: 0,
  },
  overdue: 0,
  due_today: 0,
  oldest_overdue: null,
};

const DAY = "dayStart=2026-12-23T00:00:00.000Z&dayEnd=2026-12-24T00:00:00.000Z";

beforeEach(() => {
  vi.clearAllMocks();
  dispatched.length = 0;
  observed = observeSession();
  fake.placed = true;
  fake.changed = false;
  answer = ID;
  fake.role = "missionary";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const staff = fake.role === "staff";

      const session = callerFetch(
        {
          userId: PROFILE,
          profileId: PROFILE,
          email: null,
          tenantId: TENANT,
          assignmentId: MEMBERSHIP,
          role: staff ? "staff" : "missionary",
          revision: "1",
          staffRole: staff ? "development" : null,
          isTenantAdmin: false,
        },
        workspaceReply,
        "caller-token",
      );

      try {
        const req = new Request(input, init);

        if (
          new URL(req.url).origin !== "http://127.0.0.1:54321" ||
          req.headers.get("apikey") !== "test-anon-key"
        ) {
          throw new Error("Unexpected workspace client");
        }

        return await session(req);
      } catch (error) {
        unexpected.push(error);
        throw error;
      }
    }),
  );
  fake.filters.length = 0;
  fake.rpcReply.mockImplementation((fn: string) => {
    if (COMMANDS.has(fn)) {
      if (!fake.placed) {
        return query(null, COMMAND_NOT_SET_UP, true);
      }

      if (fn === "save_ministry_update" || fn === "create_ministry_update") {
        return query(
          { id: ID, revision: "2026-11-11T12:00:01.000Z" },
          null,
          true,
        );
      }

      const result =
        fn === "add_partner"
          ? { donorId: ID, partyId: ID, commandLogId: ID, duplicate: false }
          : ID;

      return query(result, null, true);
    }

    if (!WORKER_RPCS.has(fn)) {
      return query([]);
    }

    if (!fake.placed) {
      return query(null, NOT_SET_UP_ERROR);
    }

    if (
      fake.changed &&
      (fn === "update_own_profile" ||
        fn === "update_missionary_partner" ||
        fn === "missionary_task_command" ||
        fn === "decide_follower_request")
    ) {
      return query(null, CHANGED_ERROR);
    }

    if (
      fn === "delete_own_ministry_update" ||
      fn === "update_missionary_partner"
    ) {
      return query(answer, null, true);
    }

    if (fn === "set_partner_update_access") {
      return query(answer === null ? null : true, null, true);
    }

    if (
      fn === "missionary_removed_update_readers" ||
      fn === "missionary_partner_kinds"
    ) {
      return query([]);
    }

    if (fn === "missionary_own_workspace_record") {
      return query(RECORD);
    }

    if (fn === "missionary_task_page") {
      return query({ tasks: [], next: null }, null, true);
    }

    if (fn === "missionary_supporter_monthly") {
      return query(NO_MONTHLY_SUPPORT, null, true);
    }

    if (fn === "missionary_task_counts") {
      return query(NO_TASKS_COUNTED, null, true);
    }

    if (fn === "missionary_task_command") {
      return query(taskCommandDone(ID), null, true);
    }

    if (fn === "update_own_profile") {
      return query(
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
      fn === "decide_follower_request" ||
      fn === "record_missionary_partner_activity"
    ) {
      return query({ id: ID, donor_id: null });
    }

    return query([]);
  });
  fake.tableReply.mockImplementation(
    (table: string, policy: URLSearchParams) => {
      if (table === "ministry_profile_revisions") {
        return query(null);
      }

      if (table === "field_policies") {
        return fieldPolicyQuery(policy);
      }

      if (table === "profiles") {
        return query({
          id: PROFILE,
          email: "worker@example.test",
          first_name: "Ada",
          last_name: "Lovelace",
          avatar_url: null,
        });
      }

      if (table === "donors") {
        return query({
          id: ID,
          giving_preferences: { defaultAnonymousToRecipient: false },
          donor_is_restricted_party: false,
        });
      }

      if (table === "posts") {
        return query({ id: ID, ministry_assignment_id: WORKER });
      }

      return query([]);
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  const reads = [
    ...observed.from.mock.calls.map(([table]) => `/rest/v1/${table}`),
    ...observed.rpc.mock.calls.map(([name]) => `/rest/v1/rpc/${name}`),
  ];

  vi.restoreAllMocks();

  if (unexpected.length > 0) {
    throw new AggregateError(
      unexpected.splice(0),
      "Unexpected offline request",
    );
  }

  if (!isDeepStrictEqual(reads.toSorted(), dispatched.toSorted())) {
    throw new Error(
      `Session calls did not match requests: ${reads.join(", ")} vs ${dispatched.join(", ")}`,
    );
  }
});

function request(method: string, path = "/api/resource", body?: unknown) {
  return new NextRequest(`https://app.test${path}`, {
    method,
    headers: {
      authorization: "Bearer caller-token",
      "x-asym-role-class": fake.role,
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

const TASK_PICKER = "/api/missionary/donors?view=task-picker";

function portalRequest(omitTaskCards: string) {
  const req = request("GET", "/api/missionary/portal");
  req.headers.set("x-asym-omit-task-cards", omitTaskCards);

  return req;
}

const ROUTES: [string, () => Promise<Response>][] = [
  ["dashboard figures", () => portal.GET(request("GET"))],
  ["dashboard without task cards", () => portal.GET(portalRequest("1"))],
  ["gift history", () => metricsFor(WORKER)],
  ["partner list", () => donors.GET(request("GET"))],
  ["task picker", () => donors.GET(request("GET", TASK_PICKER))],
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
    "partner edit",
    () => patchDonor(request("PATCH", "/x", { location: "Paris" }), params),
  ],
  [
    "partner removed from updates",
    () => PUT_UPDATE_ACCESS(request("PUT", "/x", { removed: true }), params),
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
  ["task page", () => tasks.GET(request("GET", "/x?view=open"))],
  ["task counts", () => taskCounts.GET(request("GET", `/x?${DAY}`))],
  ["task create", () => tasks.POST(request("POST", "/x", { title: "Call" }))],
  [
    "task edit",
    () =>
      task.PATCH(
        request("PATCH", "/x", { title: "Call", expectedVersion: 1 }),
        params,
      ),
  ],
  [
    "task move",
    () =>
      task.PATCH(
        request("PATCH", "/x", {
          expectedVersion: 1,
          status: "waiting",
          place: { before_id: ID, after_id: null },
        }),
        params,
      ),
  ],
  [
    "task delete",
    () => task.DELETE(request("DELETE", "/x", { expectedVersion: 1 }), params),
  ],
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
    () => profile.PATCH(request("PATCH", "/x", { location: "Training" })),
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
      expect(observed.update).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES)(
    "%s uses caller-token RPCs with no profile id, no assignment id, and no released handler (never-2)",
    async (_name, invoke) => {
      const response = await invoke();
      expect(response.status, await response.clone().text()).toBeLessThan(300);
      const called = observed.rpc.mock.calls.map(([fn]) => fn);

      for (const fn of RELEASED) {
        expect(called).not.toContain(fn);
      }

      for (const [fn, callArgs] of observed.rpc.mock.calls) {
        if (!isObjectValue(callArgs)) {
          continue;
        }

        expect(callArgs, fn).not.toHaveProperty("p_profile_id");
        expect(callArgs, fn).not.toHaveProperty("p_assignment_id");
      }
    },
  );

  const pledgeReads = () =>
    observed.rpc.mock.calls
      .filter(([fn]) => fn === "missionary_own_pledge_rows")
      .map(([, callArgs]) => callArgs);

  const monthlyReads = () =>
    observed.rpc.mock.calls
      .filter(([fn]) => fn === "missionary_supporter_monthly")
      .map(([, callArgs]) => callArgs);

  it("omits only task cards and their one RPC when requested, leaving the separate counts read intact", async () => {
    const full = await portal.GET(request("GET", "/api/missionary/portal"));
    expect(full.status).toBe(200);
    const fullBody: unknown = await full.json();
    expect(fullBody).toHaveProperty("portal.tasks", []);
    const fullReads = [...dispatched];
    const page = "/rest/v1/rpc/missionary_task_page";
    expect(fullReads.filter((path) => path === page)).toHaveLength(1);
    expect(fake.rpcReply).toHaveBeenCalledWith("missionary_task_page", {
      p_view: "open",
      p_limit: 100,
    });

    const slim = await portal.GET(portalRequest("1"));
    expect(slim.status).toBe(200);
    expect(dispatched.slice(fullReads.length).toSorted()).toEqual(
      fullReads.filter((path) => path !== page).toSorted(),
    );
    const slimBody: unknown = await slim.json();
    assert(isObjectValue(slimBody) && "portal" in slimBody);
    assert(isObjectValue(slimBody.portal));
    expect(slimBody.portal).not.toHaveProperty("tasks");
    expect(fullBody).toEqual({ portal: { ...slimBody.portal, tasks: [] } });

    for (const response of [full, slim]) {
      expect(response.headers.get("vary")).toContain("x-asym-omit-task-cards");
    }

    const beforeCounts = dispatched.length;
    const counts = await taskCounts.GET(request("GET", `/x?${DAY}`));
    await expect(counts.json()).resolves.toEqual(NO_TASKS_COUNTED);
    expect(dispatched.slice(beforeCounts)).toEqual([
      "/rest/v1/rpc/missionary_task_counts",
    ]);
  });

  it("keeps a task-page refusal fatal unless the caller explicitly omits the cards", async () => {
    const baseRpc = fake.rpcReply.getMockImplementation();
    assert.isDefined(baseRpc);
    fake.rpcReply.mockImplementation((fn, args) =>
      fn === "missionary_task_page"
        ? query(null, COMMAND_NOT_SET_UP)
        : baseRpc(fn, args),
    );

    for (const req of [request("GET"), portalRequest("0")]) {
      const response = await portal.GET(req);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: WORKER_RECORD_NOT_SET_UP,
      });
    }

    expect((await portal.GET(portalRequest("1"))).status).toBe(200);
  });

  it("the dashboard reads gifts through missionary_supporter_recent_gifts and missionary_own_legacy_gifts and monthly support through missionary_supporter_monthly with no id from the caller, and updates by the worker row, never by the caller's profile id (never-1)", async () => {
    expect((await portal.GET(request("GET"))).status).toBe(200);

    const by = (table: string) =>
      fake.filters
        .filter(([t, kind]) => t === table && kind === "eq")
        .map((filter) => [filter[2], filter[3]]);

    expect(
      observed.rpc.mock.calls.filter(
        ([fn]) => fn === "missionary_supporter_recent_gifts",
      ),
    ).toEqual([["missionary_supporter_recent_gifts"]]);
    expect(by("posts")).toContainEqual(["ministry_assignment_id", WORKER]);
    expect(
      observed.rpc.mock.calls.filter(
        ([fn]) => fn === "missionary_own_legacy_gifts",
      ),
    ).toEqual([["missionary_own_legacy_gifts"]]);
    expect(by("missionary_own_legacy_gifts")).toEqual([["tenant_id", TENANT]]);
    expect(by("donations")).toEqual([]);
    expect(monthlyReads()).toEqual([{}]);
    expect(pledgeReads()).toEqual([]);

    for (const table of ["donors", "posts"]) {
      expect(by(table)).not.toContainEqual(["missionary_id", PROFILE]);
    }
  });

  it("the partner list reads partners through missionary_supporters and pledges through missionary_own_pledge_rows, by the page's partners alone (never-1)", async () => {
    const baseRpc = fake.rpcReply.getMockImplementation();
    assert.isDefined(baseRpc);
    fake.rpcReply.mockImplementation((fn: string, callArgs?: unknown) =>
      fn === "missionary_supporters"
        ? query([{ id: ID, ministry_assignment_id: WORKER, name: "Pat" }])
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

    expect(observed.rpc.mock.calls.map(([fn]) => fn)).toContain(
      "missionary_supporters",
    );
    expect(pledgeReads()).toEqual([{ p_donor_ids: [ID], p_limit: 500 }]);
    expect(monthlyReads()).toEqual([{ p_donor_ids: [ID] }]);
    expect(by("donors")).not.toContainEqual(["missionary_id", PROFILE]);
  });

  function servePartners(rows: donors.MissionaryDonorSourceRow[]) {
    const baseRpc = fake.rpcReply.getMockImplementation();
    assert.isDefined(baseRpc);

    fake.rpcReply.mockImplementation((fn, args) =>
      fn === "missionary_supporters" ? query(rows) : baseRpc(fn, args),
    );
  }

  const namedPartner = {
    named_to_worker: true,
    donor_is_restricted_party: false,
    own_partner: true,
  };

  it("the task picker reads only the worker, partners and field policy and returns only permitted picker fields", async () => {
    const partner = {
      id: ID,
      name: "Pat Doe",
      email: "pat@example.test",
      avatar_url: "https://images.example.test/pat.png",
    };

    servePartners([
      {
        ...partner,
        ...namedPartner,
        phone: "555-0117",
        notes: "Private notes",
      },
    ]);

    const response = await donors.GET(request("GET", TASK_PICKER));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      donors: [partner],
      hasMore: false,
      nextOffset: null,
    });
    expect(dispatched).toEqual([
      "/rest/v1/rpc/missionary_own_workspace_record",
      "/rest/v1/rpc/missionary_supporters",
      "/rest/v1/field_policies",
    ]);
  });

  it("the picker keeps the roster's visible order, anonymous labels, fallbacks, hidden photos and lookahead", async () => {
    const hidden = {
      name: "Zoe",
      email: "zoe@example.test",
      avatar_url: "https://images.example.test/zoe.png",
    };

    servePartners([
      { ...namedPartner, id: "unnamed" },
      { ...namedPartner, ...hidden, id: "anonymous", named_to_worker: false },
      {
        ...namedPartner,
        ...hidden,
        id: "restricted",
        donor_is_restricted_party: true,
      },
      { ...hidden, id: "unknown", own_partner: true },
      { ...namedPartner, id: "email", email: "lee@example.test" },
      {
        ...namedPartner,
        id: "custody",
        name: "Beth",
        avatar_url: `/api/media/${ID}`,
      },
      { ...namedPartner, id: "next", name: "Aaron" },
    ]);

    const expected = {
      donors: [
        { id: "anonymous", name: "Anonymous partner", email: "" },
        { id: "restricted", name: "Anonymous partner", email: "" },
        { id: "unknown", name: "Anonymous partner", email: "" },
        { id: "custody", name: "Beth", email: "" },
        { id: "email", name: "lee@example.test", email: "lee@example.test" },
        { id: "unnamed", name: "Unnamed donor", email: "" },
      ],
      hasMore: true,
      nextOffset: 12,
    };

    const path = "/api/missionary/donors?limit=6&offset=6";
    const roster = await donors.GET(request("GET", path));
    const picker = await donors.GET(request("GET", `${path}&view=task-picker`));

    await expect(roster.json()).resolves.toMatchObject(expected);
    await expect(picker.json()).resolves.toEqual(expected);
    expect(fake.rpcReply).toHaveBeenLastCalledWith("missionary_supporters", {
      p_limit: 7,
      p_offset: 6,
    });
  });

  it.each([
    ["none", "Unnamed donor", ""],
    ["name", "Pat", ""],
    ["email", "pat@example.test", "pat@example.test"],
  ])(
    "the roster and picker agree when the only visible contact field is %s",
    async (visibleField, name, email) => {
      servePartners([
        {
          ...namedPartner,
          id: ID,
          name: "Pat",
          email: "pat@example.test",
          avatar_url: "https://images.example.test/private.png",
        },
      ]);
      fake.tableReply.mockImplementation((_table, filters) =>
        query(
          fieldPolicyQuery(filters).data.map((policy) => ({
            ...policy,
            visible: policy.field_key === visibleField,
          })),
        ),
      );

      const expected = [{ id: ID, name, email }];
      const roster = await donors.GET(request("GET", "/api/missionary/donors"));
      const picker = await donors.GET(request("GET", TASK_PICKER));

      await expect(roster.json()).resolves.toMatchObject({ donors: expected });
      await expect(picker.json()).resolves.toEqual({
        donors: expected,
        hasMore: false,
        nextOffset: null,
      });
    },
  );

  it("an empty picker needs no policy or enrichment reads", async () => {
    const response = await donors.GET(request("GET", TASK_PICKER));
    await expect(response.json()).resolves.toEqual({
      donors: [],
      hasMore: false,
      nextOffset: null,
    });
    expect(dispatched).toEqual([
      "/rest/v1/rpc/missionary_own_workspace_record",
      "/rest/v1/rpc/missionary_supporters",
    ]);
  });

  it.each(["authorization", "x-asym-tenant", "x-asym-assignment"])(
    "refuses the picker before reading partners with missing or wrong %s",
    async (header) => {
      const req = request("GET", TASK_PICKER);

      if (header === "authorization") {
        req.headers.delete(header);
      } else {
        req.headers.set(header, OTHER);
      }

      const response = await donors.GET(req);
      expect(response.status).toBe(401);
      expect(dispatched).toEqual([]);
    },
  );

  it.each(["other", "task-picker&view=list"])(
    "keeps the full roster for a non-picker or ambiguous view %s",
    async (view) => {
      servePartners([{ ...namedPartner, id: ID, name: "Pat", phone: "555" }]);

      const response = await donors.GET(
        request("GET", `/api/missionary/donors?view=${view}`),
      );

      await expect(response.json()).resolves.toMatchObject({
        donors: [
          { id: ID, phone: "555", activities: [], recurring_donations: [] },
        ],
      });
    },
  );

  const PARTNER_FIELDS = {
    name: " Pat Doe ",
    phone: "",
    mobile: "555",
    work_phone: "",
    preferred_contact: "text",
    location: "",
    website: "",
    birthday: "",
    anniversary: "",
  };

  it.each([
    ["location", { location: " Paris " }, { location: "Paris" }],
    [
      "fields",
      PARTNER_FIELDS,
      {
        name: "Pat Doe",
        phone: null,
        mobile: "555",
        work_phone: null,
        preferred_contact: "text",
        location: null,
        website: null,
        birthday: null,
        anniversary: null,
      },
    ],
  ] as const)(
    "a partner edit (%s) is one call to update_missionary_partner, which decides placement, the key, anonymity and the restricted-person rule where it writes; the route reads and updates no donor itself (C2; red: a read, then an update by key)",
    async (_name, body, patch) => {
      const response = await patchDonor(request("PATCH", "/x", body), params);
      expect(response.status).toBe(200);
      expect(observed.rpc.mock.calls).toEqual([
        [
          "update_missionary_partner",
          {
            p_tenant_id: TENANT,
            p_donor_id: ID,
            p_patch: patch,
          },
        ],
      ]);
      expect(observed.from).not.toHaveBeenCalledWith("donors");
      expect(observed.update).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["type", { type: "Church" }, "type"],
    ["organization", { organization: "Legacy" }, "organization"],
    ["spouse", { spouse: "Sam" }, "spouse"],
    ["status", { status: "At Risk" }, "status"],
    ["frequency", { frequency: "Quarterly" }, "frequency"],
    ["title", { title: "Pastor" }, "title"],
    ["notes", { notes: "Staff note" }, "notes"],
    ["street", { street: "1 Main" }, "street"],
    ["street2", { street2: "Unit 2" }, "street2"],
    ["city", { city: "Gulu" }, "city"],
    ["state", { state: "Northern" }, "state"],
    ["zip", { zip: "256" }, "zip"],
    ["tags", { tags: ["a"] }, "tags"],
    ["email", { email: "new@example.test" }, "email"],
    ["an empty street", { street: "" }, "street"],
    ["two fields", { street: "1 Main", city: "Gulu" }, "street, city"],
  ])(
    "a partner edit that carries %s beside a phone is refused by name and saves nothing (AL-3535; red: 200 with the phone alone saved)",
    async (_name, refused, named) => {
      const response = await patchDonor(
        request("PATCH", "/x", { phone: "555-0199", ...refused }),
        params,
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({
        error: `Nothing was saved. These fields can’t be changed here: ${named}.`,
      });
      expect(observed.rpc).not.toHaveBeenCalled();
    },
  );

  it("a partner edit that clears the preferred contact is refused and saves nothing (AL-3535; red: 200 with nothing cleared)", async () => {
    const response = await patchDonor(
      request("PATCH", "/x", { phone: "555-0199", preferred_contact: null }),
      params,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error:
        "Nothing was saved. Preferred contact must be email, phone or text.",
    });
    expect(observed.rpc).not.toHaveBeenCalled();
  });

  it("a partner edit the entry answers with nothing (not the worker's, anonymous or a restricted person) is 404 (C2)", async () => {
    answer = null;

    const response = await patchDonor(
      request("PATCH", "/x", { location: "Paris" }),
      params,
    );

    expect(response.status).toBe(404);
  });

  it.each([true, false])(
    "removing a partner from updates (%s) is one call to set_partner_update_access, which decides whose partner it is where it writes (AL-3534)",
    async (removed) => {
      const response = await PUT_UPDATE_ACCESS(
        request("PUT", "/x", { removed }),
        params,
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ ok: true });
      expect(observed.rpc.mock.calls).toEqual([
        [
          "set_partner_update_access",
          { p_tenant_id: TENANT, p_donor_id: ID, p_removed: removed },
        ],
      ]);
      expect(observed.from).not.toHaveBeenCalledWith("donors");
    },
  );

  it("a partner the entry answers with nothing cannot be removed from updates: 404 (AL-3534)", async () => {
    answer = null;

    const response = await PUT_UPDATE_ACCESS(
      request("PUT", "/x", { removed: true }),
      params,
    );

    expect(response.status).toBe(404);
  });

  it.each([
    ["no answer", {}],
    ["a word", { removed: "yes" }],
    ["a second field", { removed: true, donorId: ID }],
  ])(
    "removing a partner from updates with %s is refused and saves nothing (AL-3534)",
    async (_name, body) => {
      const response = await PUT_UPDATE_ACCESS(
        request("PUT", "/x", body),
        params,
      );

      expect(response.status).toBe(400);
      expect(observed.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["removed", [{ donor_id: ID }], null, true],
    ["not removed", [], null, false],
    ["unknown because the read failed", null, { message: "down" }, null],
  ])(
    "the partner list says a partner is %s from updates (AL-3534)",
    async (_name, data, error, expected) => {
      const baseRpc = fake.rpcReply.getMockImplementation();
      assert.isDefined(baseRpc);
      vi.spyOn(console, "error").mockReturnValue(undefined);
      fake.rpcReply.mockImplementation((fn: string, callArgs?: unknown) => {
        if (fn === "missionary_supporters") {
          return query([
            {
              id: ID,
              ministry_assignment_id: WORKER,
              name: "Pat",
              named_to_worker: true,
              donor_is_restricted_party: false,
            },
          ]);
        }

        return fn === "missionary_removed_update_readers"
          ? query(data, error)
          : baseRpc(fn, callArgs);
      });
      const response = await donors.GET(request("GET"));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        donors: [{ id: ID, updates_removed: expected }],
      });
      expect(observed.rpc.mock.calls).toContainEqual([
        "missionary_removed_update_readers",
        { p_donor_ids: [ID] },
      ]);
    },
  );

  it("a partner activity is one call to record_missionary_partner_activity, which decides whether the partner is shown where it writes; the route reads no donor (C2; red: a read first)", async () => {
    const response = await POST_ACTIVITY(
      request("POST", "/x", { activityType: "note", note: "Met" }),
      params,
    );

    expect(response.status).toBe(201);
    expect(observed.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "record_missionary_partner_activity",
    ]);
    expect(observed.from).not.toHaveBeenCalledWith("donors");
  });

  const activityWithKey = (key: string | null) => {
    const headers = new Headers({
      authorization: "Bearer caller-token",
      "x-asym-role-class": fake.role,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });

    if (key !== null) {
      headers.set("idempotency-key", key);
    }

    return new NextRequest("https://app.test/x", {
      method: "POST",
      headers,
      body: JSON.stringify({ activityType: "note", note: "Met" }),
    });
  };

  it("a partner activity forwards its Idempotency-Key as p_idempotency_key, sends null without one, and refuses a key that is not a UUID before any call (ISM-06, #3339)", async () => {
    const statusFor = async (key: string | null) =>
      (await POST_ACTIVITY(activityWithKey(key), params)).status;

    await expect(
      statusFor("AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA"),
    ).resolves.toBe(201);
    await expect(statusFor(null)).resolves.toBe(201);
    await expect(statusFor("not-a-key")).resolves.toBe(400);
    expect(
      fake.rpcReply.mock.calls
        .filter(([fn]) => fn === "record_missionary_partner_activity")
        .map(([, args]) => args),
    ).toEqual([
      expect.objectContaining({
        p_idempotency_key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }),
      expect.objectContaining({ p_idempotency_key: null }),
    ]);
  });

  it.each([
    [
      "partner_activity_key",
      {
        code: "idempotency_conflict",
        error: "An earlier version of this note was already saved.",
      },
    ],
    [null, { error: "Conflict with an existing record." }],
  ])(
    "a partner activity refused with 23505 and the hint %s answers 409 with its own words only for the used key (ISM-06, #3339)",
    async (hint, body) => {
      fake.rpcReply.mockReturnValue(
        query(null, { code: "23505", message: "duplicate", hint }),
      );

      const response = await POST_ACTIVITY(activityWithKey(ID), params);

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject(body);
    },
  );

  it.each([
    [WORKER, 200],
    [PROFILE, 200],
    [OTHER, 404],
  ] as const)(
    "the gift history of a missionary asked by %s reads the caller's own legacy gifts through missionary_own_legacy_gifts, with no id, or nothing: an id never chooses whose (ruling 2, never-2)",
    async (asked, status) => {
      const response = await metricsFor(asked);
      expect(response.status).toBe(status);

      const legacy = observed.rpc.mock.calls.filter(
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
    fake.tableReply.mockImplementation((table: string) => {
      if (table !== "missionaries") {
        return query([]);
      }

      const asked = fake.filters.filter(([t]) => t === "missionaries").length;

      return query(asked === 0 ? byId : byProfile);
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
    expect(fake.filters.filter(([t]) => t === "donations")).toEqual([]);
    expect(observed.rpc.mock.calls).toEqual([
      [
        "staff_worker_legacy_gifts",
        expect.objectContaining({ p_worker_id: OTHER }),
      ],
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
      request("PATCH", "/x", { location: "Training" }),
    );

    expect(response.status).toBe(200);
    expect(observed.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "missionary_own_workspace_record",
      "update_own_profile",
    ]);
  });

  it.each([
    [
      "follower requests",
      () => followers.GET(request("GET")),
      "missionary_supporter_requests",
    ],
    [
      "follower decision",
      () =>
        follower.PATCH(request("PATCH", "/x", { status: "approved" }), params),
      "decide_follower_request",
      "missionary_supporter_requests",
    ],
    [
      "follower delete",
      () => follower.DELETE(request("DELETE"), params),
      "decide_follower_request",
    ],
  ] as const)(
    "%s asks its own entry first: the entry is the check, and a decision then reads only who asked (C7; red: the record read first)",
    async (_name, invoke, ...entries) => {
      const response = await invoke();
      expect(response.status).toBeLessThan(300);
      expect(observed.rpc.mock.calls.map(([fn]) => fn)).toEqual(entries);
    },
  );

  it("the own record write, whose worker row a re-link changed while it ran, answers 409 WORKER_RECORD_CHANGED; the other writers lock the login's key first, so they meet the unplaced answer instead (never-3; C6)", async () => {
    fake.changed = true;

    const response = await profile.PATCH(
      request("PATCH", "/x", { location: "Training" }),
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
          "x-asym-role-class": fake.role,
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": "203.0.113.9",
          "user-agent": "vitest",
        },
      }),
      params,
    );

    expect(response.status).toBe(200);
    expect(observed.rpc.mock.calls).toEqual([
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
    expect(observed.from).not.toHaveBeenCalledWith("posts");
  });

  it("an update delete the entry answers with nothing (not the caller's under the worker's key) is 404 (C2, C3)", async () => {
    answer = null;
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
    fake.rpcReply.mockImplementation((fn: string) =>
      query(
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
                donor_has_given: true,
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
