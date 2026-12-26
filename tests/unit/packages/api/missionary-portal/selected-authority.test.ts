import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { getAuthContext, requireAuth } from "@asym/auth/context";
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
import { crmPersonRecordDocument } from "../admin/crm-person-record-document";
import {
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import { membershipsForRole } from "../../../../fixtures/auth-memberships";
import * as portal from "../../../../../packages/api/src/missionary-portal";
import * as donors from "../../../../../packages/api/src/missionary-portal/donors";
import * as crm from "../../../../../packages/api/src/admin/crm/detail";
import * as adminDirectory from "../../../../../packages/api/src/admin/missionary-directory";
import {
  TASK_COMMAND_KEY,
  taskCommandDone,
} from "../../../../../packages/api/tests/fixtures/missionary-task-command";
import * as tasks from "../../../../../packages/api/src/missionary-portal/tasks";
import * as task from "../../../../../packages/api/src/missionary-portal/task";
import * as followers from "../../../../../packages/api/src/follower-requests";
import * as follower from "../../../../../packages/api/src/follower-requests/request";
import * as profile from "../../../../../packages/api/src/profile";
import * as directory from "../../../../../packages/api/src/missionaries";
import {
  createDonorPatch,
  createDonorActivityPost,
  POST_ACTIVITY,
  PATCH as patchDonor,
} from "../../../../../packages/api/src/missionary-portal/donor";
import { NO_MONTHLY_SUPPORT } from "../../../../../packages/api/tests/fixtures/monthly-support";

const fake = {
  rpcReply: vi.fn<(name: string, args?: unknown) => ReturnType<typeof query>>(),
  tableReply:
    vi.fn<
      (table: string, params: URLSearchParams) => ReturnType<typeof query>
    >(),
  role: "missionary",
};

const tenant = "00000000-0000-4000-8000-000000000001";
const id = "00000000-0000-4000-8000-000000000002";
const assignment = "00000000-0000-4000-8000-000000000003";

let expectedToken: string;

function caller() {
  const [membership] = membershipsForRole(fake.role, tenant);

  if (!membership) {
    throw new Error("Missing test membership");
  }

  return {
    ...membership,
    isTenantAdmin: false,
    userId: id,
    profileId: id,
    email: "person@example.test",
    assignmentId: assignment,
    revision: "1",
  };
}

function crmRequest(record: string) {
  expectedToken = "staff-fixture";

  return new NextRequest(`https://app.test/api/admin/crm/records/${record}`, {
    headers: callerHeaders(caller(), "staff-fixture"),
  });
}

function query(data: unknown, error: unknown = null) {
  return { data, error };
}

function taskReply(fn: string) {
  if (fn === "missionary_task_page") {
    return query({ tasks: [], next: null });
  }

  if (fn === "missionary_monthly_support") {
    return query(NO_MONTHLY_SUPPORT);
  }

  return fn === "missionary_task_command" ? query(taskCommandDone(id)) : null;
}

function fieldPolicyQuery(params: URLSearchParams) {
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

  const record = params.get("record_type");
  const selected = params.get("surface");

  if (
    !record?.startsWith("eq.") ||
    !selected?.startsWith("eq.") ||
    params.get("tenant_id") !== "is.null"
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

function hasMethod<T extends object, K extends keyof T>(
  prototype: unknown,
  instance: T,
  name: K,
): prototype is Pick<T, K> {
  if (
    prototype === null ||
    typeof prototype !== "object" ||
    typeof instance[name] !== "function"
  ) {
    return false;
  }

  const method = Object.getOwnPropertyDescriptor(prototype, name);

  return method
    ? method.value === instance[name]
    : hasMethod(Reflect.getPrototypeOf(prototype), instance, name);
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
  const result = client.rpc("missionary_own_tasks");
  const resultPrototype = Reflect.getPrototypeOf(result);

  if (
    !hasMethod(tablePrototype, table, "update") ||
    !hasMethod(tablePrototype, table, "select") ||
    !hasMethod(resultPrototype, result, "select")
  ) {
    throw new Error("Query methods unavailable");
  }

  return {
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
    update: vi.spyOn(tablePrototype, "update"),
    select: vi.spyOn(resultPrototype, "select"),
    tableSelect: vi.spyOn(tablePrototype, "select"),
  };
}

let observed: ReturnType<typeof observeSession>;
const dispatched: string[] = [];

const transport = vi.fn<typeof fetch>();
const authReads: string[] = [];

const tables = new Set([
  "ministry_profile_revisions",
  "profiles",
  "field_policies",
  "donors",
  "donor_pledges",
  "posts",
  "donations",
  "posted_gifts",
  "donor_merge_candidates",
  "contribution_approval_policies",
  "donor_avatar_uploads",
  "donor_avatar_clears",
]);

const functions = new Set([
  "missionary_own_workspace_record",
  "missionary_own_legacy_gifts",
  "missionary_own_partners",
  "missionary_own_tasks",
  "missionary_task_page",
  "missionary_task_command",
  "missionary_own_follower_requests",
  "missionary_own_donor_activities",
  "missionary_own_pledge_rows",
  "missionary_monthly_support",
  "missionary_tenant_directory",
  "missionary_partners_with_gifts",
  "missionary_removed_update_readers",
  "missionary_recent_gifts",
  "decide_follower_request",
  "record_missionary_partner_activity",
  "update_own_profile",
  "donor_own_avatar_state",
  "admin_missionary_directory_rows",
  "staff_crm_person_record",
  "staff_donor_activities",
  "staff_person_communications",
]);

afterEach(() => {
  vi.unstubAllGlobals();

  const reads = [
    ...observed.from.mock.calls.map(([table]) => `/rest/v1/${table}`),
    ...observed.rpc.mock.calls.map(([name]) => `/rest/v1/rpc/${name}`),
  ];

  vi.restoreAllMocks();

  if (!isDeepStrictEqual(reads.toSorted(), dispatched.toSorted())) {
    throw new Error(
      `Session calls did not match requests: ${reads.join(", ")} vs ${dispatched.join(", ")}`,
    );
  }

  const failed = transport.mock.settledResults.filter(
    (result) => result.type !== "fulfilled",
  );

  if (failed.length > 0) {
    throw new Error("Unexpected offline request", { cause: failed });
  }

  if (
    !isDeepStrictEqual(authReads, [
      "/auth/v1/user",
      "/rest/v1/profiles",
      "/rest/v1/rpc/current_user_assignments",
    ])
  ) {
    throw new Error(`Unexpected authority reads: ${authReads.join(", ")}`);
  }
});

function request(method: string, body?: unknown) {
  // Typed as the browser sends it: the shared JSON reader refuses an untyped
  // or text/plain body (AL-2677, fix check G1).
  return new NextRequest("https://app.test/api/resource", {
    method,
    headers: {
      ...callerHeaders(caller(), "test-token"),
      "idempotency-key": TASK_COMMAND_KEY,
      ...(Boolean(body) && { "content-type": "application/json" }),
    },
    ...(Boolean(body) && { body: JSON.stringify(body) }),
  });
}

const args = { params: Promise.resolve({ taskId: id, requestId: id }) };

async function withoutAssignment(req?: Request) {
  const auth = await getAuthContext(req);
  requireAuth(auth);

  return { ...auth, assignment: null };
}

const mounted = {
  portal: portal.GET,
  donors: donors.GET,
  taskList: tasks.GET,
  taskUpdate: task.PATCH,
  profile: profile.GET,
  profileUpdate: profile.PATCH,
};

const unassigned = {
  portal: portal.createPortalGet(withoutAssignment),
  donors: donors.createDonorsGet(withoutAssignment),
  taskList: tasks.createMissionaryTasksGetHandler({
    readAuth: withoutAssignment,
  }),
  taskUpdate: task.createTaskPatch(withoutAssignment),
  profile: profile.createProfileGet(withoutAssignment),
  profileUpdate: profile.createProfilePatch(withoutAssignment),
  createTask: tasks.createTaskPost(withoutAssignment),
  decideFollower: follower.createDecisionHandler("update", withoutAssignment),
  updateDonor: createDonorPatch(withoutAssignment),
  logActivity: createDonorActivityPost(withoutAssignment),
};

const routes = [
  [
    "portal",
    "missionary_own_workspace_record",
    (handlers = mounted) => handlers.portal(request("GET")),
  ],
  [
    "donors",
    "missionary_own_donor_activities",
    (handlers = mounted) => handlers.donors(request("GET")),
  ],
  [
    "directory",
    "missionary_tenant_directory",
    () => directory.GET(request("GET")),
  ],
  [
    "activity create",
    "record_missionary_partner_activity",
    () =>
      POST_ACTIVITY(request("POST", { activityType: "note", note: "called" }), {
        params: Promise.resolve({ donorId: id }),
      }),
  ],
  [
    "task list",
    "missionary_own_tasks",
    (handlers = mounted) => handlers.taskList(request("GET")),
  ],
  [
    "task create",
    "missionary_task_command",
    () => tasks.POST(request("POST", { title: "call", donor_id: id })),
  ],
  [
    "task update",
    "missionary_task_command",
    (handlers = mounted) =>
      handlers.taskUpdate(
        request("PATCH", { title: "call", expectedVersion: 1 }),
        args,
      ),
  ],
  [
    "task delete",
    "missionary_task_command",
    () => task.DELETE(request("DELETE", { expectedVersion: 1 }), args),
  ],
  [
    "follower list",
    "missionary_own_follower_requests",
    () => followers.GET(request("GET")),
  ],
  [
    "follower update",
    "decide_follower_request",
    () => follower.PATCH(request("PATCH", { status: "approved" }), args),
  ],
  [
    "follower delete",
    "decide_follower_request",
    () => follower.DELETE(request("DELETE"), args),
  ],
  [
    "missionary profile",
    "missionary_own_workspace_record",
    (handlers = mounted) => handlers.profile(request("GET")),
  ],
  [
    "missionary profile update",
    "update_own_profile",
    (handlers = mounted) =>
      handlers.profileUpdate(request("PATCH", { location: "Training" })),
  ],
] as const;

const expectedProfile = {
  first_name: "Ada",
  last_name: "Lovelace",
  email: "person@example.test",
  avatar_url: null,
};

const expectedMissionary = {
  id,
  phone: null,
  location: null,
  tagline: null,
  bio: null,
  cover_url: null,
  social_links: null,
};

const careFields = [
  "health_status",
  "health_signals",
  "manual_attention",
  "care_notes",
  "last_check_in",
] as const;

function isRecord(value: unknown): value is object {
  return isObjectValue(value) && !Array.isArray(value);
}

function expectProjectedProfile(
  payload: unknown,
  withMissionary: boolean,
): void {
  const expected = withMissionary
    ? {
        ...expectedProfile,
        display_name: null,
        public_revision: null,
        missionary: expectedMissionary,
      }
    : expectedProfile;

  expect(payload).toStrictEqual({ profile: expected });

  if (
    !isRecord(payload) ||
    !("profile" in payload) ||
    !isRecord(payload.profile)
  ) {
    throw new Error("expected profile object");
  }

  expect(Object.keys(payload.profile).sort()).toEqual(
    Object.keys(expected).sort(),
  );

  for (const field of careFields) {
    expect(payload.profile).not.toHaveProperty(field);
  }

  if (!withMissionary) {
    return;
  }

  if (
    !("missionary" in payload.profile) ||
    !isRecord(payload.profile.missionary)
  ) {
    throw new Error("expected missionary object");
  }

  expect(Object.keys(payload.profile.missionary).sort()).toEqual(
    Object.keys(expectedMissionary).sort(),
  );

  for (const field of careFields) {
    expect(payload.profile.missionary).not.toHaveProperty(field);
  }
}

async function serveSession({ pathname, searchParams }: URL, req: Request) {
  const name = pathname.slice(pathname.lastIndexOf("/") + 1);

  const rpc =
    req.method === "POST" &&
    pathname === `/rest/v1/rpc/${name}` &&
    functions.has(name);

  const table =
    req.method === "GET" && pathname === `/rest/v1/${name}` && tables.has(name);

  if (
    req.headers.get("x-asym-tenant") !== tenant ||
    req.headers.get("x-asym-assignment") !== assignment ||
    (!rpc && !table)
  ) {
    throw new Error(`Unexpected authority request ${req.method} ${pathname}`);
  }

  dispatched.push(pathname);

  const { data, error } = rpc
    ? fake.rpcReply(name, await req.json())
    : fake.tableReply(name, searchParams);

  const single =
    req.headers.get("accept") === "application/vnd.pgrst.object+json";

  const idFilter = searchParams.get("id");
  const after = rpc && idFilter?.startsWith("gt.") ? idFilter.slice(3) : null;

  const body =
    single ||
    name === "update_own_profile" ||
    name === "staff_crm_person_record" ||
    taskReply(name) !== null ||
    data === null ||
    Array.isArray(data)
      ? data
      : [data];

  const page =
    after !== null && Array.isArray(body)
      ? z
          .array(z.looseObject({ id: z.string() }))
          .parse(body)
          .filter((row) => row.id > after)
      : body;

  return Response.json(error ?? page, { status: error === null ? 200 : 400 });
}

beforeEach(() => {
  vi.clearAllMocks();
  dispatched.length = 0;
  authReads.length = 0;
  observed = observeSession();
  fake.role = "missionary";
  expectedToken = "test-token";
  transport.mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    const { origin, pathname } = new URL(req.url);

    if (
      origin !== "http://127.0.0.1:54321" ||
      req.headers.get("apikey") !== "test-anon-key" ||
      req.headers.get("authorization") !== `Bearer ${expectedToken}`
    ) {
      throw new Error(`Unexpected authority request ${req.method} ${pathname}`);
    }

    if (!req.headers.has("x-asym-tenant")) {
      authReads.push(pathname);
    }

    return await callerFetch(caller(), serveSession, expectedToken)(req);
  });
  vi.stubGlobal("fetch", transport);
  fake.tableReply.mockImplementation(
    (table: string, params: URLSearchParams) => {
      if (table === "field_policies") {
        return fieldPolicyQuery(params);
      }

      if (table === "donors") {
        if (params.get("select")?.includes("giving_preferences")) {
          return query({
            id,
            missionary_id: id,
            giving_preferences: { defaultAnonymousToRecipient: false },
            donor_is_restricted_party: false,
          });
        }

        return query([{ id, missionary_id: id, ministry_assignment_id: id }]);
      }

      if (table === "ministry_profile_revisions") {
        if (
          params.get("tenant_id") !== `eq.${tenant}` ||
          params.get("ministry_assignment_id") !== `eq.${id}` ||
          params.get("limit") !== "1"
        ) {
          throw new Error("Unexpected profile revision scope");
        }

        return query(null);
      }

      if (table === "donor_avatar_uploads" || table === "donor_avatar_clears") {
        return query(null);
      }

      if (table === "donations" || table === "posts") {
        return query([]);
      }

      if (table !== "profiles") {
        throw new Error("unscoped access");
      }

      return query({ id, ...expectedProfile, email: "before@example.test" });
    },
  );
  fake.rpcReply.mockImplementation((fn: string) => {
    switch (fn) {
      case "missionary_own_workspace_record": {
        return query({ id });
      }

      case "missionary_own_partners": {
        return query([{ id, ministry_assignment_id: id }]);
      }

      case "donor_own_avatar_state": {
        return query([{ state: "none", asset_id: null }]);
      }

      case "missionary_own_tasks":
      case "missionary_own_follower_requests":
      case "missionary_own_donor_activities":
      case "missionary_own_pledge_rows":
      case "missionary_tenant_directory":
      case "missionary_partners_with_gifts":
      case "missionary_removed_update_readers":
      case "missionary_recent_gifts": {
        return query([]);
      }

      default: {
        return taskReply(fn) ?? query(null);
      }
    }
  });
});

describe("missionary handler delegation", () => {
  it.each([
    ["POST", { title: "General task" }, "create", 201],
    ["POST", { title: "General task", donor_id: null }, "create", 201],
    ["PATCH", { donor_id: null }, "update", 200],
  ] as const)(
    "%s delegates %j to the database history check",
    async (method, body, operation, status) => {
      fake.rpcReply.mockImplementation(
        (fn: string) => taskReply(fn) ?? query({ id, donor_id: null }),
      );

      const response =
        method === "POST"
          ? await tasks.POST(request(method, body))
          : await task.PATCH(
              request(method, { ...body, expectedVersion: 1 }),
              args,
            );

      expect(response.status).toBe(status);
      const expectedPatch: unknown = expect.objectContaining(body);
      const requestId: unknown = expect.any(String);
      expect(observed.rpc).toHaveBeenCalledWith("missionary_task_command", {
        p_tenant_id: tenant,
        p_command_id: TASK_COMMAND_KEY,
        p_operation: operation,
        ...(method === "PATCH" && { p_task_id: id, p_expected_version: 1 }),
        p_patch: expectedPatch,
        p_request_id: requestId,
      });
    },
  );

  it.each(routes)(
    "%s uses caller-token RPCs and never passes a profile id or assignment id (D-18, AL-2677 WP4b Wave 2A)",
    async (_name, fn, invoke) => {
      const response = await invoke();

      const matching = observed.rpc.mock.calls.filter(
        ([called]) => called === fn,
      );

      expect(matching.length).toBeGreaterThan(0);

      for (const [, callArgs] of observed.rpc.mock.calls) {
        if (!isObjectValue(callArgs)) {
          continue;
        }

        expect(callArgs).not.toHaveProperty("p_profile_id");
        expect(callArgs).not.toHaveProperty("p_assignment_id");
      }

      const bodies = {
        directory: { missionaries: [] },
        donors: { donors: [{ id }], hasMore: false },
        "task list": { tasks: [] },
        "follower list": { requests: [] },
        "missionary profile": {
          profile: {
            ...expectedProfile,
            display_name: null,
            public_revision: null,
            missionary: expectedMissionary,
          },
        },
        "missionary profile update": {
          profile: {
            ...expectedProfile,
            display_name: null,
            public_revision: null,
            missionary: expectedMissionary,
          },
        },
        portal: { portal: { publicPage: { missionaryId: id } } },
        "task create": { task: { id } },
        "task update": { task: { id } },
        "task delete": { success: true },
      };

      const payload: unknown = await response.json();
      const error: unknown = expect.any(String);

      const expectedBody = Object.entries(bodies).find(
        ([name]) => name === _name,
      )?.[1] ?? { error };

      expect(payload).toMatchObject(expectedBody);

      if (_name === "missionary profile") {
        expectProjectedProfile(payload, true);
      }

      const found = [
        "task update",
        "task delete",
        "portal",
        "directory",
        "donors",
        "task list",
        "follower list",
        "missionary profile",
        "missionary profile update",
      ].includes(_name)
        ? 200
        : 404;

      expect(response.status).toBe(_name === "task create" ? 201 : found);
    },
  );

  describe.each(["staff", "donor"])("%s class", (role) => {
    it.each(routes)(
      "%s does not dispatch missionary work",
      async (name, _fn, invoke) => {
        fake.role = role;
        const response = await invoke();
        expect(response.status).toBe(name === "missionary profile" ? 200 : 403);
        const payload: unknown = await response.json();
        const error: unknown = expect.any(String);

        const expectedBody =
          name === "missionary profile"
            ? { profile: expectedProfile }
            : { error };

        expect(payload).toMatchObject(expectedBody);

        if (name === "missionary profile") {
          expectProjectedProfile(payload, false);
        }

        const calledFns = observed.rpc.mock.calls.map(([called]) => called);
        expect(
          calledFns.filter(
            (called) =>
              called.startsWith("missionary_") ||
              called.includes("_missionary_") ||
              called === "decide_follower_request",
          ),
        ).toEqual([]);
      },
    );

    it("saves common profile fields without a missionary write", async () => {
      fake.role = role;
      expect(
        (
          await profile.PATCH(
            request("PATCH", { firstName: "Jo", phone: "123" }),
          )
        ).status,
      ).toBe(200);

      const expectedProfilePatch: unknown = expect.objectContaining({
        first_name: "Jo",
        phone: "123",
      });

      expect(observed.rpc).toHaveBeenCalledWith("update_own_profile", {
        p_tenant_id: tenant,
        p_profile_patch: expectedProfilePatch,
        p_missionary_patch: {},
      });
    });
  });

  it.each(["staff_donor_activities", "admin_missionary_directory_rows"])(
    "preserves staff read refusal on %s",
    async (reader) => {
      fake.role = "staff";
      fake.tableReply.mockReturnValue(query([]));
      fake.rpcReply.mockImplementation((name: string) => {
        if (name === reader) {
          return query(null, {
            code: "42501",
            message: "Insufficient privilege",
          });
        }

        return query(
          name === "staff_crm_person_record"
            ? crmPersonRecordDocument(
                { donors: [{ id }] },
                { p_donor_id: id, p_limit: 100 },
              )
            : [],
        );
      });

      expectedToken = "staff-fixture";

      const response =
        reader === "admin_missionary_directory_rows"
          ? await adminDirectory.GET(
              new NextRequest("https://app.test/api/admin/missionaries", {
                headers: callerHeaders(caller(), "staff-fixture"),
              }),
            )
          : await crm.GET(crmRequest(id));

      expect(observed.rpc).toHaveBeenCalledWith(
        reader,
        reader === "admin_missionary_directory_rows"
          ? { p_limit: 50, p_offset: 0 }
          : { p_donor_id: id, p_limit: 51 },
      );

      expect(response.status).toBe(403);
      const body: unknown = await response.json();
      expect(body).toMatchObject({
        error: "You do not have permission to perform this action.",
      });
      expect(JSON.stringify(body)).not.toContain("Insufficient privilege");
    },
  );

  it.each(["missionary", "donor", "staff"])(
    "enforces CRM record read access for %s",
    async (role) => {
      fake.role = role;
      fake.tableReply.mockReturnValue(query([]));
      fake.rpcReply.mockImplementation((name: string) =>
        query(name === "staff_crm_person_record" ? null : []),
      );
      const response = await crm.GET(crmRequest(id));
      expect(response.status).toBe(role === "staff" ? 404 : 403);
      expect(
        observed.from.mock.calls.map(([table]: unknown[]) => table),
      ).toEqual(
        role === "staff" ? ["donor_merge_candidates", "field_policies"] : [],
      );
      expect(observed.rpc.mock.calls.map(([name]) => name)).toEqual(
        role === "staff"
          ? [
              "staff_crm_person_record",
              "staff_donor_activities",
              "staff_person_communications",
            ]
          : [],
      );
    },
  );

  it.each(
    routes.filter(([name]) =>
      [
        "task list",
        "task update",
        "portal",
        "donors",
        "missionary profile",
        "missionary profile update",
      ].includes(name),
    ),
  )(
    "%s refuses missing assignment before accessing data",
    async (_name, _fn, invoke) => {
      const response = await invoke(unassigned);
      expect(response.status).toBe(403);
      expect(observed.rpc).not.toHaveBeenCalled();
      expect(observed.from).not.toHaveBeenCalled();
      await expect(response.json()).resolves.toMatchObject({
        error: "Active assignment required",
      });
    },
  );

  it.each([
    ["task create", () => unassigned.createTask(request("POST", {}))],
    [
      "task update",
      () =>
        unassigned.taskUpdate(request("PATCH", { priority: "invalid" }), args),
    ],
    [
      "follower decision",
      () =>
        unassigned.decideFollower(
          request("PATCH", { status: "invalid" }),
          args,
        ),
    ],
    [
      "donor edit",
      () =>
        unassigned.updateDonor(request("PATCH", {}), {
          params: Promise.resolve({ donorId: "invalid" }),
        }),
    ],
    [
      "donor activity",
      () =>
        unassigned.logActivity(request("POST", {}), {
          params: Promise.resolve({ donorId: "invalid" }),
        }),
    ],
  ] as const)(
    "requires an assignment before validating %s",
    async (_name, invoke) => {
      const response = await invoke();
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        error: "Active assignment required",
      });
      expect(observed.rpc).not.toHaveBeenCalled();
      expect(observed.from).not.toHaveBeenCalled();
    },
  );

  it("returns the selected missionary portal snapshot", async () => {
    fake.tableReply.mockImplementation(
      (name: string, params: URLSearchParams) =>
        name === "field_policies"
          ? fieldPolicyQuery(params)
          : query(
              name === "profiles" ? { id, email: "before@example.test" } : [],
            ),
    );
    fake.rpcReply.mockImplementation(
      (fn: string) =>
        taskReply(fn) ??
        query(fn === "missionary_own_workspace_record" ? { id } : []),
    );
    const response = await portal.GET(request("GET"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      portal: {
        profile: { id, email: "person@example.test" },
        publicPage: { missionaryId: id },
      },
    });
  });

  it("preserves a database permission refusal", async () => {
    fake.rpcReply.mockReturnValue(
      query(null, { code: "42501", message: "permission denied" }),
    );
    expect((await tasks.GET(request("GET"))).status).toBe(403);
  });

  it.each(
    routes.filter(([, fn]) =>
      [
        "missionary_task_command",
        "decide_follower_request",
        "record_missionary_partner_activity",
        "update_own_profile",
      ].includes(fn),
    ),
  )("%s returns its success status", async (name, _fn, invoke) => {
    fake.rpcReply.mockImplementation(
      (fn: string) =>
        taskReply(fn) ??
        query(
          fn === "update_own_profile"
            ? { profile: expectedProfile, missionary: expectedMissionary }
            : { id },
        ),
    );
    const response = await invoke();
    expect(response.status).toBe(name.endsWith("create") ? 201 : 200);

    const bodies = {
      "task create": { task: { id } },
      "task update": { task: { id } },
      "task delete": { success: true },
      "follower update": { request: { id } },
      "follower delete": { success: true },
      "activity create": { ok: true },
      "missionary profile update": {
        profile: {
          ...expectedProfile,
          display_name: null,
          public_revision: null,
          missionary: expectedMissionary,
        },
      },
    };

    const payload: unknown = await response.json();

    const expectedBody = Object.entries(bodies).find(
      ([key]) => key === name,
    )?.[1];

    assert(isRecord(expectedBody));
    expect(payload).toMatchObject(expectedBody);

    if (name === "missionary profile update") {
      expectProjectedProfile(payload, true);
    }
  });

  it.each([false, true])(
    "a profile save whose worker record the workspace refuses writes nothing, its profile fields included, missionary-only field %s (D-18, fix round C7: the entry answers a row or refuses, so the save's 404 for a missing record is gone)",
    async (missionaryField) => {
      fake.rpcReply.mockReturnValue(
        query(null, {
          code: "55000",
          message:
            "Your sign-in isn't connected to a worker record in this organization yet.",
          hint: "worker_record_not_set_up",
        }),
      );

      const response = await profile.PATCH(
        request("PATCH", {
          firstName: "Jo",
          phone: "123",
          ...(missionaryField && { bio: "new" }),
        }),
      );

      expect(response.status).toBe(409);
      expect(observed.update).not.toHaveBeenCalled();
    },
  );

  it.each(["POST", "PATCH"])(
    "%s keeps a fractional sort key, the midpoint between two cards (AL-2678, record line 594)",
    async (method) => {
      fake.rpcReply.mockReturnValue(query(taskCommandDone(id)));

      const req = request(method, {
        title: "task",
        sort_key: 15.5,
        ...(method === "PATCH" && { expectedVersion: 1 }),
      });

      const response =
        method === "POST" ? await tasks.POST(req) : await task.PATCH(req, args);

      expect(response.status).toBe(method === "POST" ? 201 : 200);

      const expectedPatch: unknown = expect.objectContaining({
        sort_key: 15.5,
      });

      expect(observed.rpc).toHaveBeenCalledWith(
        "missionary_task_command",
        expect.objectContaining({
          p_patch: expectedPatch,
        }),
      );
    },
  );

  it("passes an echoed null donor and the title to the scoped task update", async () => {
    const patch = { donor_id: null, title: "edited" };
    fake.rpcReply.mockReturnValue(query(taskCommandDone(id, patch)));

    const response = await task.PATCH(
      request("PATCH", { ...patch, expectedVersion: 1 }),
      args,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      task: { id, ...patch, donor: null },
    });
    const expectedPatch: unknown = expect.objectContaining(patch);
    expect(observed.rpc).toHaveBeenCalledWith(
      "missionary_task_command",
      expect.objectContaining({
        p_operation: "update",
        p_task_id: id,
        p_tenant_id: tenant,
        p_patch: expectedPatch,
      }),
    );
  });

  it("answers a delete without the task", async () => {
    fake.rpcReply.mockReturnValue(
      query({ outcome: "done", task_id: id, row_version: 2, task: null }),
    );
    expect(
      (await task.DELETE(request("DELETE", { expectedVersion: 1 }), args))
        .status,
    ).toBe(200);
    expect(observed.select).not.toHaveBeenCalled();
    expect(observed.tableSelect).not.toHaveBeenCalled();
  });

  const invalid = {
    params: Promise.resolve({
      taskId: "invalid",
      requestId: "invalid",
      donorId: "invalid",
    }),
  };

  it("rejects a malformed CRM donor id before its lookup", async () => {
    fake.role = "staff";
    const response = await crm.GET(crmRequest("invalid"));
    expect(response.status).toBe(404);
    expect(observed.from).not.toHaveBeenCalled();
  });

  it("refuses a donor update without a selected missionary row", async () => {
    const response = await unassigned.updateDonor(
      request("PATCH", { spouse: "Sam" }),
      {
        params: Promise.resolve({ donorId: id }),
      },
    );

    expect(response.status).toBe(403);
    expect(observed.from).not.toHaveBeenCalled();
    expect(observed.rpc).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      error: "Active assignment required",
    });
  });

  it.each([
    () => patchDonor(request("PATCH", { spouse: "Sam" }), invalid),
    () =>
      tasks.GET(
        new NextRequest(
          "https://app.test/api/missionary/tasks?donorId=invalid",
          { headers: callerHeaders(caller(), "test-token") },
        ),
      ),
    () => task.PATCH(request("PATCH", { title: "task" }), invalid),
    () => task.DELETE(request("DELETE"), invalid),
    () => follower.PATCH(request("PATCH", { status: "approved" }), invalid),
    () => follower.DELETE(request("DELETE"), invalid),
    () =>
      POST_ACTIVITY(
        request("POST", { activityType: "note", note: "called" }),
        invalid,
      ),
  ])("rejects an invalid path or query id before dispatch", async (invoke) => {
    expect((await invoke()).status).toBe(404);
    expect(observed.rpc).not.toHaveBeenCalled();
  });
});
