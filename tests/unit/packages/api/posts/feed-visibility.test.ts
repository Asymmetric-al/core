import type { Caller } from "../file-route-fixture";
import { getAdminClient } from "@asym/database/supabase/admin";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  callerTransport,
  checkTransport,
  hasMethod,
  observeSessionMethods,
  tenant,
  userId,
} from "../file-route-fixture";
import { NextRequest } from "next/server";
import {
  assert,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { GET, POST } from "../../../../../packages/api/src/posts/index";
import { FEED_POST_SELECT } from "../../../../../packages/api/src/posts/select";
import type { Json } from "@asym/database/types";
import { z } from "zod";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-service-key");
});

interface FeedState {
  sessionRows: Record<string, Json>[];
  authorRows: Record<string, Json>[];
  sessionCalls: [string, ...unknown[]][];
  authorError: { message: string } | null;
  createAnswer: Json;
}

const s: FeedState = {
  sessionRows: [],
  authorRows: [],
  sessionCalls: [],
  authorError: null,
  createAnswer: "post-new",
};

const caller: Caller = {
  token: "feed-fixture",
  userId,
  profileId: "profile-1",
  role: "donor",
};

function observeFeed() {
  const { client } = getAdminClient();

  if (!client) {
    throw new Error("Expected a configured admin client");
  }

  const probe = createFakeSupabaseClient(async () => {
    throw new Error("Unexpected observer request");
  });

  const table = probe.from("posts");
  const query = table.select("id");
  const tablePrototype = Reflect.getPrototypeOf(table);
  const filterPrototype = Reflect.getPrototypeOf(query);

  if (
    !hasMethod(tablePrototype, table, "select") ||
    !hasMethod(filterPrototype, query, "or")
  ) {
    throw new Error("Missing feed query methods");
  }

  return {
    adminFrom: vi.spyOn(client, "from"),
    adminRpc: vi.spyOn(client, "rpc"),
    select: vi.spyOn(tablePrototype, "select"),
    or: vi.spyOn(filterPrototype, "or"),
    ...observeSessionMethods(),
  };
}

const observed = observeFeed();

const transport = callerTransport(caller, async (input, init) => {
  const req = new Request(input, init);
  const { pathname, searchParams } = new URL(req.url);

  if (req.method === "GET" && pathname === "/rest/v1/posts") {
    const columns = searchParams.get("select");

    if (columns !== FEED_POST_SELECT.replaceAll(" ", "")) {
      throw new Error("Unexpected post projection");
    }

    s.sessionCalls.push(["from", "posts"]);

    for (const [name, value] of searchParams) {
      if (value.startsWith("eq.")) {
        s.sessionCalls.push(["eq", name, value.slice(3)]);
      } else if (name === "order") {
        s.sessionCalls.push(["order", value]);
      } else if (!["select", "offset", "limit"].includes(name)) {
        throw new Error(`Unexpected feed filter ${name}`);
      }
    }

    return Response.json(
      req.headers.get("accept") === "application/vnd.pgrst.object+json"
        ? (s.sessionRows[0] ?? null)
        : s.sessionRows,
    );
  }

  if (req.method !== "POST" || !pathname.startsWith("/rest/v1/rpc/")) {
    throw new Error("Unexpected feed request");
  }

  const name = pathname.slice("/rest/v1/rpc/".length);
  const args: unknown = await req.json();
  s.sessionCalls.push(["rpc", name, args]);

  switch (name) {
    case "missionary_own_workspace_record": {
      assert.strictEqual(searchParams.get("select"), "id");

      return Response.json([{ id: "worker-1" }]);
    }

    case "get_user_post_interactions": {
      assert.deepEqual(args, {
        p_user_id: userId,
        p_post_ids: s.sessionRows.map((row) => row.id),
      });

      return Response.json([]);
    }

    case "feed_post_authors": {
      return s.authorError
        ? Response.json(s.authorError, { status: 400 })
        : Response.json(s.authorRows);
    }

    case "create_ministry_update": {
      return Response.json(s.createAnswer);
    }

    default: {
      throw new Error(`Unexpected feed command ${name}`);
    }
  }
});

function request(search: string) {
  return new NextRequest(`https://donor.example.test/api/posts${search}`, {
    headers: {
      authorization: "Bearer feed-fixture",
      "x-asym-role-class": caller.role,
    },
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", transport);
  s.sessionCalls.length = 0;
  s.sessionRows = [];
  s.authorRows = [];
  s.authorError = null;
  s.createAnswer = "post-new";
  caller.role = "donor";
});

afterEach(() => {
  vi.unstubAllGlobals();
  checkTransport(transport);
  assert.strictEqual(observed.adminFrom.mock.invocationCallOrder.length, 0);
  assert.strictEqual(observed.adminRpc.mock.invocationCallOrder.length, 0);
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/posts reads on the caller's own token (AL-2680, WP7 pull request 1, invariants 2, 5 and 11)", () => {
  it("selects the feed through the request's own client, so row security decides which updates come back, with no audience filter of its own", async () => {
    const response = await GET(request("?status=published&limit=5"));

    expect(response.status).toBe(200);
    expect(observed.reads).toHaveBeenCalledExactlyOnceWith("posts");
    expect(observed.select).toHaveBeenCalledWith(FEED_POST_SELECT);
    expect(s.sessionCalls).toContainEqual(["eq", "tenant_id", tenant]);
    expect(s.sessionCalls).toContainEqual(["eq", "status", "published"]);
    expect(observed.or).not.toHaveBeenCalled();
    expect(observed.adminFrom).not.toHaveBeenCalled();
    expect(observed.adminRpc).not.toHaveBeenCalled();
  });

  it("names the authors of the rows the caller read, and only those, through caller-token feed_post_authors with zero admin calls; a withheld worker's update carries no name or photo", async () => {
    s.sessionRows = [
      { id: "post-1", worker_withheld: false },
      { id: "post-2", worker_withheld: true },
    ];
    s.authorRows = [
      {
        post_id: "post-1",
        author_id: "profile-9",
        post_author_public_name: "Cedar",
        post_author_photo: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
      },
      {
        post_id: "post-2",
        author_id: "profile-8",
        post_author_public_name: "Hidden Name",
        post_author_photo: "https://img.test/b.png",
      },
    ];
    const response = await GET(request("?status=published"));

    const body: unknown = await response.json();

    expect(observed.adminFrom).not.toHaveBeenCalled();
    expect(observed.adminRpc).not.toHaveBeenCalled();
    expect(s.sessionCalls).toContainEqual([
      "rpc",
      "feed_post_authors",
      { p_post_ids: ["post-1", "post-2"] },
    ]);
    expect(body).toHaveProperty("posts", [
      expect.objectContaining({
        id: "post-1",
        post_author_public_name: "Cedar",
        author: {
          id: "profile-9",
          avatar_url: "/api/media/608d64c0-6203-4d4f-8e51-3e26c6410603",
        },
      }),
      expect.objectContaining({
        id: "post-2",
        post_author_public_name: null,
        author: null,
      }),
    ]);
    expect(observed.reads).toHaveBeenCalledExactlyOnceWith("posts");
    const sessionClient = observed.reads.mock.contexts[0];

    expect(observed.commands).toHaveBeenCalledTimes(2);
    expect(observed.commands).toHaveBeenNthCalledWith(
      2,
      "get_user_post_interactions",
      { p_user_id: userId, p_post_ids: ["post-1", "post-2"] },
    );
    assert.strictEqual(observed.commands.mock.contexts[1], sessionClient);
  });

  it("reads one update by its id under the same organization, status and author checks, so a page can confirm what it saved (WP7 1b fix round, V1)", async () => {
    const id = "0b9c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
    caller.role = "missionary";
    const response = await GET(request(`?status=draft&id=${id}&limit=1`));
    expect(response.status).toBe(200);
    expect(s.sessionCalls).toContainEqual(["eq", "id", id]);
    expect(s.sessionCalls).toContainEqual(["eq", "tenant_id", tenant]);
    expect(s.sessionCalls).toContainEqual(["eq", "status", "draft"]);
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", userId]);

    s.sessionCalls.length = 0;
    const refused = await GET(request("?status=draft&id=not-an-id"));
    expect(refused.status).toBe(400);
    expect(s.sessionCalls).toEqual([]);
  });

  it("reads a missionary's drafts as their own only, and refuses drafts to anyone else", async () => {
    caller.role = "missionary";
    await GET(request("?status=draft"));
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", userId]);

    caller.role = "donor";
    const refused = await GET(request("?status=draft"));
    expect(refused.status).toBe(403);
  });
});

describe("AL-3338 UI-002: a missionary's own published updates are their worker's and their own, as their drafts are", () => {
  it("scopes scope=own published reads to the caller's worker and login, like drafts", async () => {
    caller.role = "missionary";
    const response = await GET(request("?status=published&scope=own"));

    expect(response.status).toBe(200);
    expect(s.sessionCalls).toContainEqual([
      "rpc",
      "missionary_own_workspace_record",
      expect.anything(),
    ]);
    expect(s.sessionCalls).toContainEqual(["eq", "tenant_id", tenant]);
    expect(s.sessionCalls).toContainEqual(["eq", "status", "published"]);
    expect(s.sessionCalls).toContainEqual([
      "eq",
      "ministry_assignment_id",
      "worker-1",
    ]);
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", userId]);
  });

  it("keeps the one update read by id under the same own scope", async () => {
    const id = "0b9c2d3e-4f50-4a61-8b72-93a4b5c6d7e8";
    caller.role = "missionary";

    const response = await GET(
      request(`?status=published&scope=own&id=${id}&limit=1`),
    );

    expect(response.status).toBe(200);
    expect(s.sessionCalls).toContainEqual(["eq", "id", id]);
    expect(s.sessionCalls).toContainEqual([
      "eq",
      "ministry_assignment_id",
      "worker-1",
    ]);
    expect(s.sessionCalls).toContainEqual(["eq", "author_user_id", userId]);
  });

  it("refuses the own scope to anyone who is not a missionary, and an unknown scope to everyone", async () => {
    const donor = await GET(request("?status=published&scope=own"));
    expect(donor.status).toBe(403);
    expect(s.sessionCalls).toEqual([]);

    caller.role = "missionary";
    const unknown = await GET(request("?status=published&scope=everyone"));
    expect(unknown.status).toBe(400);
    expect(s.sessionCalls).toEqual([]);
  });

  it("breaks a tie on the created time by id, so two pages neither repeat nor skip an update", async () => {
    caller.role = "missionary";
    await GET(request("?status=draft&scope=own&limit=100&offset=100"));

    expect(s.sessionCalls).toContainEqual(["order", "created_at.desc,id.desc"]);
  });

  it("leaves the shared published feed unscoped, so partners and donors still read every update row security lets them see", async () => {
    caller.role = "missionary";
    await GET(request("?status=published"));

    expect(s.sessionCalls).not.toContainEqual(["eq", "author_user_id", userId]);
    expect(s.sessionCalls).not.toContainEqual([
      "eq",
      "ministry_assignment_id",
      "worker-1",
    ]);
  });
});

describe("AL-2680 fix round S5: the feed names its columns, and a reviewer's reason and the author's login reach only the author here (a reviewer reads them in Mission Control)", () => {
  it("selects named columns only, none of them the reviewer's identity", () => {
    const columns = FEED_POST_SELECT.split(",").map((c) => c.trim());
    expect(columns).not.toContain("*");

    for (const hidden of ["reviewed_by", "reviewed_by_assignment_id"]) {
      expect(columns).not.toContain(hidden);
    }

    for (const shown of ["id", "content", "review_state", "worker_withheld"]) {
      expect(columns).toContain(shown);
    }
  });

  it("keeps the reason and the author's login on the caller's own update, and drops them from another person's update for every other reader, staff included", async () => {
    s.sessionRows = [
      {
        id: "post-1",
        author_user_id: userId,
        review_state: "rejected",
        review_reason: "Names a village",
        worker_withheld: false,
      },
      {
        id: "post-2",
        author_user_id: "user-2",
        review_state: "approved",
        review_reason: "automatic",
        worker_withheld: false,
      },
    ];
    caller.role = "missionary";

    const own: unknown = await (await GET(request("?status=published"))).json();

    expect(own).toHaveProperty(
      "posts.0",
      expect.objectContaining({
        author_user_id: userId,
        review_reason: "Names a village",
      }),
    );
    expect(own).not.toHaveProperty("posts.1.author_user_id");
    expect(own).toHaveProperty("posts.1.review_reason", null);

    caller.role = "staff";

    const staff: unknown = await (
      await GET(request("?status=published"))
    ).json();

    expect(staff).not.toHaveProperty("posts.1.author_user_id");
    expect(staff).toHaveProperty("posts.1.review_reason", null);
  });
});

describe("AL-2680 fix round A1: a submitted update is created once the command returned its id", () => {
  it("answers 201 with the update when naming its author fails, and logs the failure", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue(undefined);
    caller.role = "missionary";
    s.sessionRows = [{ id: "post-new", worker_withheld: false }];
    s.authorError = { message: "author lookup detail" };

    const response = await POST(
      new NextRequest("https://missionary.example.test/api/posts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer feed-fixture",
          "x-asym-role-class": caller.role,
        },
        body: JSON.stringify({
          content: JSON.stringify({
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
            ],
          }),
        }),
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      post: {
        id: "post-new",
        author: null,
        post_author_public_name: null,
      },
    });
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.anything());
    log.mockRestore();
  });
});

describe("AL-2678 r2a (F5): no proxy or browser keeps the feed, so a restriction shows at the next request", () => {
  it("answers an empty feed and a feed with posts with Cache-Control: private, no-store", async () => {
    const empty = await GET(request("?status=published"));
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("private, no-store");

    s.sessionRows = [{ id: "post-1", worker_withheld: false }];
    s.authorRows = [
      {
        post_id: "post-1",
        author_id: null,
        post_author_public_name: "Cedar",
        post_author_photo: null,
      },
    ];
    const full = await GET(request("?status=published"));
    expect(full.status).toBe(200);
    await expect(full.json()).resolves.toMatchObject({
      posts: [expect.any(Object)],
    });
    expect(full.headers.get("cache-control")).toBe("private, no-store");
  });
});

test("stores only supported legacy formatting and applies the same policy to rows on read", async () => {
  const content =
    '<p title="a<b<c" style="color:red">News <strong>today</strong><video></video></p>';

  const expected = "<p>News <strong>today</strong></p>";
  caller.role = "missionary";

  const response = await POST(
    new NextRequest("https://missionary.example.test/api/posts", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer feed-fixture",
        "x-asym-role-class": caller.role,
      },
      body: JSON.stringify({ content }),
    }),
  );

  expect(response.status).toBe(201);
  expect(s.sessionCalls).toContainEqual([
    "rpc",
    "create_ministry_update",
    expect.objectContaining({ p_content: expected }),
  ]);

  s.sessionRows = [{ id: "post-1", content }];
  const feed = await GET(request("?status=published"));
  await expect(feed.json()).resolves.toHaveProperty("posts", [
    expect.objectContaining({ content: expected }),
  ]);
});

describe("the key of a new update (AL-3339 ISM-06)", () => {
  function create(headers: Record<string, string> = {}) {
    caller.role = "missionary";

    return POST(
      new NextRequest("https://missionary.example.test/api/posts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer feed-fixture",
          "x-asym-role-class": caller.role,
          ...headers,
        },
        body: JSON.stringify({ content: "<p>Rainy season</p>" }),
      }),
    );
  }

  const createKeys = () =>
    s.sessionCalls
      .filter(([, name]) => name === "create_ministry_update")
      .map(
        (call) =>
          z.object({ p_create_key: z.string() }).parse(call[2]).p_create_key,
      );

  it("passes on the key the page names, the same for every try", async () => {
    const key = "0B8F9E2A-5C1D-4E6F-8A7B-9C0D1E2F3A4B";
    expect((await create({ "idempotency-key": key })).status).toBe(201);
    expect((await create({ "idempotency-key": key })).status).toBe(201);
    expect(createKeys()).toEqual([key.toLowerCase(), key.toLowerCase()]);
  });

  it("gives each request without a key its own", async () => {
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(201);
    const [first, second] = createKeys();
    expect(z.uuid().safeParse(first).success).toBe(true);
    expect(z.uuid().safeParse(second).success).toBe(true);
    expect(second).not.toBe(first);
  });

  it.each(["retry-1", ""])(
    "refuses (400) the key %j, which is not a UUID, before any command",
    async (key) => {
      const response = await create({ "idempotency-key": key });
      expect(response.status).toBe(400);
      expect(s.sessionCalls).toEqual([]);
    },
  );

  it("answers 409 with the update's id when that update changed elsewhere", async () => {
    s.createAnswer = { id: "post-7", changed: true };
    const response = await create();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error:
        "This update changed while you were editing. Reload it before saving again.",
      id: "post-7",
    });
  });
});
