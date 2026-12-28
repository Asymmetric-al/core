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
import { z } from "zod";

import * as followers from "../../../../../packages/api/src/follower-requests";
import * as follower from "../../../../../packages/api/src/follower-requests/request";
import { mapMissionaryTask } from "../../../../../packages/api/src/missionary-portal/model";
import * as tasks from "../../../../../packages/api/src/missionary-portal/tasks";
import { callerFetch } from "../admin/organization-funds-fixture";

import type { Json } from "@asym/database/types";

interface Fields {
  [field: string]: Json | undefined;
}

interface FollowerRows {
  rows: Fields[];
  row: Fields | null;
  selects: { name: string; columns: string | undefined }[];
}

const fake: FollowerRows = {
  rows: [],
  row: null,
  selects: [],
};

const tenant = "00000000-0000-4000-8000-0000000000b1";
const caller = "00000000-0000-4000-8000-0000000000b2";
const assignment = "00000000-0000-4000-8000-0000000000b3";
const requestId = "00000000-0000-4000-8000-0000000000b4";
const donorId = "00000000-0000-4000-8000-0000000000b5";

const rejected: unknown[] = [];

const missionaryCaller = {
  userId: caller,
  profileId: caller,
  tenantId: tenant,
  assignmentId: assignment,
  role: "missionary",
  isTenantAdmin: false,
  staffRole: null,
  revision: "1",
  email: null,
} as const;

const send = callerFetch(
  missionaryCaller,
  async (url, request) => {
    if (url.origin !== "http://127.0.0.1:54321" || request.method !== "POST") {
      throw new Error("Unexpected missionary request");
    }

    const name = url.pathname.slice("/rest/v1/rpc/".length);
    const columns = url.searchParams.get("select");

    if (columns !== null) {
      fake.selects.push({ name, columns });
    }

    switch (url.pathname) {
      case "/rest/v1/rpc/missionary_own_workspace_record": {
        return Response.json([{ id: caller }]);
      }

      case "/rest/v1/rpc/decide_follower_request": {
        return Response.json(fake.row === null ? [] : [fake.row]);
      }

      case "/rest/v1/rpc/missionary_own_follower_requests": {
        return Response.json(fake.rows, {
          headers: {
            "content-range":
              fake.rows.length === 0
                ? "*/0"
                : `0-${fake.rows.length - 1}/${fake.rows.length}`,
          },
        });
      }

      case "/rest/v1/rpc/missionary_own_tasks": {
        const after = url.searchParams.get("id")?.replace(/^gt\./, "");

        return Response.json(
          after === undefined
            ? fake.rows
            : fake.rows.filter((row) => z.string().parse(row.id) > after),
        );
      }

      default: {
        throw new Error(`Unexpected missionary RPC ${name}`);
      }
    }
  },
  "test-token",
);

const OLD_NAMED_SIGNALS = {
  donor_giving_preferences: { defaultAnonymousToRecipient: false },
  donor_is_restricted_party: false,
};

const WITHOUT_A_NAME: [
  string,
  {
    donor_named_to_worker?: "true" | boolean | null;
    donor_giving_preferences?: { defaultAnonymousToRecipient: boolean };
    donor_is_restricted_party?: boolean;
  },
][] = [
  ["absent, with the old columns saying named", { ...OLD_NAMED_SIGNALS }],
  ["absent", {}],
  ["null", { donor_named_to_worker: null }],
  ["false", { donor_named_to_worker: false }],
  ["the string true", { donor_named_to_worker: "true" }],
  [
    "false, with the old columns saying named",
    {
      ...OLD_NAMED_SIGNALS,
      donor_named_to_worker: false,
    },
  ],
];

const requestRow = (naming: Fields) => ({
  id: requestId,
  donor_id: donorId,
  status: "pending",
  access_level: "view",
  created_at: "2026-12-04",
  updated_at: "2026-12-04",
  donor_name: "Donor Wren",
  donor_avatar_url: "https://example.test/wren.png",
  donor_total_given: 4200,
  ...naming,
});

const taskRow = (naming: Fields) => ({
  id: "task-wren",
  tenant_id: tenant,
  donor_id: donorId,
  title: "Follow up",
  description: null,
  task_type: "call",
  status: "not_started",
  priority: "none",
  sort_key: 1,
  due_date: null,
  completed_at: null,
  created_at: "2026-12-04",
  updated_at: "2026-12-04",
  donor_name: "Donor Wren",
  donor_email: "wren@example.test",
  donor_avatar_url: "https://example.test/wren.png",
  ...naming,
});

const listRequests = async () => {
  const response = await followers.GET(
    new NextRequest("https://app.test/api/follower-requests?status=pending", {
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
      },
    }),
  );

  expect(response.status).toBe(200);

  const body = z
    .object({ requests: z.array(z.unknown()) })
    .parse(await response.json());

  return body.requests;
};

const decide = async () => {
  const response = await follower.PATCH(
    new NextRequest(`https://app.test/api/follower-requests/${requestId}`, {
      method: "PATCH",
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "approved", access_level: "view" }),
    }),
    { params: Promise.resolve({ requestId }) },
  );

  expect(response.status).toBe(200);

  const body: unknown = await response.json();
  assert(isObjectValue(body));
  assert("request" in body);
  assert(isObjectValue(body.request));

  return body.request;
};

const listTasks = async () => {
  const response = await tasks.GET(
    new NextRequest("https://app.test/api/missionary/tasks", {
      headers: {
        authorization: "Bearer test-token",
        "x-asym-role-class": "missionary",
      },
    }),
  );

  expect(response.status).toBe(200);

  const body = z
    .object({ tasks: z.array(z.unknown()) })
    .parse(await response.json());

  return body.tasks;
};

const selectOf = (name: string) =>
  fake.selects.findLast((select) => select.name === name)?.columns ?? "";

beforeEach(() => {
  rejected.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        return await send(input, init);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
  fake.rows = [];
  fake.row = null;
  fake.selects = [];
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

describe("AL-2671 lane A4b: a follower request names its donor only when the reader's flag is exactly true", () => {
  it("GET reads the flag and neither the preferences nor the restricted-party mark", async () => {
    fake.rows = [requestRow({ donor_named_to_worker: true })];
    await listRequests();
    const columns = selectOf("missionary_own_follower_requests");
    expect(columns).toMatch(/\bdonor_named_to_worker\b/);
    expect(columns).not.toMatch(
      /donor_giving_preferences|donor_is_restricted_party/,
    );
  });

  it("GET names the donor when the flag is true", async () => {
    fake.rows = [requestRow({ donor_named_to_worker: true })];
    await expect(listRequests()).resolves.toEqual([
      {
        id: requestId,
        donor_id: donorId,
        name: "Donor Wren",
        avatar_url: "https://example.test/wren.png",
        is_donor: true,
        access_level: "view",
        status: "pending",
        created_at: "2026-12-04",
        initials: "DW",
      },
    ]);
  });

  it.each(WITHOUT_A_NAME)(
    "GET names nobody when the flag is %s",
    async (_label, naming) => {
      fake.rows = [requestRow(naming)];
      await expect(listRequests()).resolves.toEqual([
        {
          id: requestId,
          donor_id: null,
          name: "Anonymous partner",
          avatar_url: null,
          is_donor: true,
          access_level: "view",
          status: "pending",
          created_at: "2026-12-04",
          initials: "AP",
        },
      ]);
    },
  );

  it("PATCH reads the flag and neither the preferences nor the restricted-party mark", async () => {
    fake.row = requestRow({ donor_named_to_worker: true });
    await decide();
    const columns = selectOf("decide_follower_request");
    expect(columns).toMatch(/\bdonor_named_to_worker\b/);
    expect(columns).not.toMatch(
      /donor_giving_preferences|donor_is_restricted_party/,
    );
  });

  it("PATCH names the donor when the flag is true", async () => {
    fake.row = requestRow({ donor_named_to_worker: true });
    await expect(decide()).resolves.toEqual({
      id: requestId,
      donor_id: donorId,
      status: "pending",
      access_level: "view",
      created_at: "2026-12-04",
      updated_at: "2026-12-04",
      donor: {
        id: donorId,
        name: "Donor Wren",
        avatar_url: "https://example.test/wren.png",
      },
      name: "Donor Wren",
      initials: "DW",
    });
  });

  it.each(WITHOUT_A_NAME)(
    "PATCH names nobody when the flag is %s",
    async (_label, naming) => {
      fake.row = requestRow(naming);
      await expect(decide()).resolves.toEqual({
        id: requestId,
        donor_id: null,
        status: "pending",
        access_level: "view",
        created_at: "2026-12-04",
        updated_at: "2026-12-04",
        donor: null,
        name: "Anonymous partner",
        initials: "AP",
      });
    },
  );
});

describe("AL-2671 lane A4b: a task names its donor only when the reader's flag is exactly true", () => {
  it("names the donor when the flag is true and keeps the donor id", async () => {
    fake.rows = [taskRow({ donor_named_to_worker: true })];
    const [task] = await listTasks();
    expect(task).toHaveProperty("donor", {
      id: donorId,
      name: "Donor Wren",
      email: "wren@example.test",
      avatar_url: "https://example.test/wren.png",
    });
  });

  it.each(WITHOUT_A_NAME)(
    "names nobody when the flag is %s, and keeps the donor id",
    async (_label, naming) => {
      fake.rows = [taskRow(naming)];
      const [task] = await listTasks();
      expect(task).toHaveProperty("donor", {
        id: donorId,
        name: "Anonymous partner",
        email: null,
        avatar_url: null,
      });
      expect(JSON.stringify(task)).not.toMatch(
        /Donor Wren|wren@example|wren\.png/,
      );
    },
  );

  it.each(WITHOUT_A_NAME)(
    "the task model names nobody when the donor's flag is %s",
    (_label, naming) => {
      const donor = {
        id: donorId,
        name: "Donor Wren",
        email: "wren@example.test",
        avatar_url: null,
        ...("donor_named_to_worker" in naming
          ? { named_to_worker: naming.donor_named_to_worker }
          : undefined),
        ...("donor_giving_preferences" in naming
          ? {
              giving_preferences: naming.donor_giving_preferences,
              donor_is_restricted_party: naming.donor_is_restricted_party,
            }
          : undefined),
      };

      const task = mapMissionaryTask({
        id: "task-wren",
        donor_id: donorId,
        title: "Follow up",
        description: null,
        task_type: "call",
        status: "not_started",
        priority: "none",
        sort_key: 1,
        due_date: null,
        completed_at: null,
        created_at: "2026-12-04",
        updated_at: "2026-12-04",
        // @ts-expect-error -- AL-2728: The wire value "true" must not disclose the donor when the model requires a boolean.
        donor,
      });

      expect(task.donor).toEqual({
        id: donorId,
        name: "Anonymous partner",
        email: null,
        avatar_url: null,
      });
    },
  );
});
