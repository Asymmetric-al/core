import { isDeepStrictEqual } from "node:util";
import type { SessionRpc } from "./admin/staff-clients";
import type { Database, JsonObject } from "@asym/database/types";
import { createServerClient } from "@supabase/ssr";
import { AuthClient, SupabaseClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { GET as comments } from "../../../../packages/api/src/admin/comments/index";
import {
  GET as posts,
  POST as createAdminPost,
} from "../../../../packages/api/src/admin/posts/index";
import { GET as onePost } from "../../../../packages/api/src/admin/posts/post";
import { GET as feed } from "../../../../packages/api/src/posts/index";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";
import {
  administrator,
  applyReadFilters,
  callerFetch,
  callerHeaders,
  strictReadFetch,
} from "./admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "forbidden-admin-fixture");
});

const staff = {
  ...administrator,
  tenantId: "00000000-0000-4000-8000-000000000901",
  assignmentId: "00000000-0000-4000-8000-000000000902",
};

const rejected: unknown[] = [];

function readRequest(url: string) {
  return new NextRequest(url, { headers: callerHeaders(staff) });
}

interface Reply {
  data?: unknown;
  error: { message: string } | null;
  count?: number | null;
}

function query(result: Reply) {
  return {
    result,
    select: vi.fn<(columns: string) => void>(),
    eq: vi.fn(),
    in: vi.fn(),
  };
}

type Read = ReturnType<typeof query>;

type AuthorLookup = (name: string, args: unknown) => Promise<Reply>;

let respond: (url: URL, request: Request) => Promise<Response>;

function moderation(
  table: "post_comments" | "posts",
  rows: Read,
  rpc: AuthorLookup,
  counts: Read = rows,
  single?: () => Promise<Reply>,
) {
  respond = async (url, request) => {
    const { searchParams, pathname } = url;

    if (
      request.method === "POST" &&
      pathname ===
        (table === "posts"
          ? "/rest/v1/rpc/staff_post_authors"
          : "/rest/v1/rpc/admin_comment_authors")
    ) {
      const args: unknown = await request.json();

      const { data, error } = await rpc(
        pathname.slice("/rest/v1/rpc/".length),
        args,
      );

      return Response.json(error ?? data, { status: error ? 400 : 200 });
    }

    const head = request.method === "HEAD";

    if (
      pathname !== `/rest/v1/${table}` ||
      (request.method !== "GET" && !(head && table === "posts"))
    ) {
      throw new Error(
        `Unexpected moderation request ${request.method} ${pathname}`,
      );
    }

    const read = head ? counts : rows;
    read.select(z.string().parse(searchParams.get("select")));
    const tenantColumn = table === "posts" ? "tenant_id" : "post.tenant_id";

    if (searchParams.get(tenantColumn) !== `eq.${staff.tenantId}`) {
      throw new Error("Missing moderation tenant");
    }

    for (const [column, value] of searchParams) {
      if (value.startsWith("eq.")) {
        read.eq(column, value.slice(3));
      } else if (value.startsWith("in.(") && value.endsWith(")")) {
        read.in(column, value.slice(4, -1).split(","));
      } else if (!["select", "order", "limit", "offset"].includes(column)) {
        throw new Error(`Unexpected moderation filter ${column}`);
      }
    }

    const one =
      request.headers.get("accept") === "application/vnd.pgrst.object+json";

    if (one !== Boolean(single)) {
      throw new Error("Unexpected moderation cardinality");
    }

    const { data, error, count } = single ? await single() : read.result;
    const headers = new Headers();

    if (count !== null && count !== undefined) {
      headers.set("content-range", `*/${count}`);
    }

    const options = { status: error ? 400 : 200, headers };

    return head
      ? new Response(null, options)
      : Response.json(error ?? data, options);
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

function observeClients() {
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

  const auth = Reflect.getPrototypeOf(client.auth);

  if (!hasMethod(auth, client.auth, "onAuthStateChange")) {
    throw new Error("Session auth unavailable");
  }

  return {
    auth: vi.spyOn(AuthClient.prototype, "onAuthStateChange"),
    session: vi.spyOn(auth, "onAuthStateChange"),
    from: vi.spyOn(prototype, "from"),
    rpc: vi.spyOn<SessionRpc, "rpc">(prototype, "rpc"),
    directFrom: vi.spyOn(SupabaseClient.prototype, "from"),
    directRpc: vi.spyOn(SupabaseClient.prototype, "rpc"),
  };
}

let clients: ReturnType<typeof observeClients>;
const sent: string[] = [];

beforeEach(() => {
  clients = observeClients();
  sent.length = 0;
  respond = async (url) => {
    throw new Error(`Unexpected moderation request ${url.pathname}`);
  };

  const session = callerFetch(
    staff,
    async (url, request) => await respond(url, request),
  );

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (
          url.origin !== "http://127.0.0.1:54321" ||
          request.headers.get("apikey") !== "test-anon-key"
        ) {
          throw new Error("Unexpected moderation client");
        }

        if (url.pathname.startsWith("/rest/v1/")) {
          sent.push(url.pathname);
        }

        return await session(request);
      } catch (error) {
        rejected.push(error);
        throw error;
      }
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  const { auth, from, rpc, directFrom, directRpc } = clients;
  const opened = [...auth.mock.contexts];

  const reads = [
    ...[...directFrom.mock.calls, ...from.mock.calls].map(
      ([table]) => `/rest/v1/${table}`,
    ),
    ...[...directRpc.mock.calls, ...rpc.mock.calls].map(
      ([name]) => `/rest/v1/rpc/${name}`,
    ),
  ];

  vi.restoreAllMocks();

  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }

  if (
    opened.some(
      (client) =>
        z
          .object({
            headers: z.object({ apikey: z.literal("forbidden-admin-fixture") }),
          })
          .safeParse(client).success,
    )
  ) {
    throw new Error("Unexpected moderation admin client");
  }

  if (!isDeepStrictEqual(reads.toSorted(), sent.toSorted())) {
    throw new Error(
      `Client calls did not match requests: ${reads.join(", ")} vs ${sent.join(", ")}`,
    );
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

interface AuthorRow {
  user_id: string;
  profile_id: string;
  first_name: string;
  last_name: string;
  full_name: string | null;
  avatar_url: string | null;
}

const authorsOf = (...rows: AuthorRow[]) =>
  vi.fn(async () => ({ data: rows, error: null }));

test.each([
  ["/api/posts", feed],
  ["/api/admin/posts", posts],
] as const)(
  "%s ignores a login filter and still limits posts to this organization",
  async (path, read) => {
    const first = {
      tenant_id: staff.tenantId,
      status: "published",
      id: "first",
      missionary_id: "login-1",
      ministry_assignment_id: "worker-1",
      created_at: "2026-01-02",
    };

    const readPosts = strictReadFetch({
      posts: [
        first,
        {
          ...first,
          id: "second",
          missionary_id: "login-2",
          ministry_assignment_id: "worker-2",
          created_at: "2026-01-01",
        },
        {
          ...first,
          id: "outside",
          tenant_id: "00000000-0000-4000-8000-000000000903",
        },
      ],
    });

    respond = async (url, request) => {
      if (
        request.method === "POST" &&
        [
          "/rest/v1/rpc/feed_post_authors",
          "/rest/v1/rpc/get_user_post_interactions",
          "/rest/v1/rpc/staff_post_authors",
        ].includes(url.pathname)
      ) {
        return Response.json([]);
      }

      if (url.pathname !== "/rest/v1/posts") {
        throw new Error(`Unexpected feed read ${url.pathname}`);
      }

      const reply = await readPosts(url, {
        method: "GET",
        headers: request.headers,
      });

      const rows = z.array(z.unknown()).parse(await reply.json());
      const headers = { "content-range": `*/${rows.length}` };

      if (request.method === "HEAD") {
        return new Response(null, { headers });
      }

      if (request.method !== "GET") {
        throw new Error("Unexpected post write");
      }

      return Response.json(rows, { headers });
    };

    const list = async (search: string) => {
      const response = await read(
        readRequest(`https://core.test${path}${search}`),
      );

      expect(response.status).toBe(200);

      return z
        .object({ posts: z.array(z.unknown()) })
        .parse(await response.json()).posts;
    };

    const all = await list("");
    expect(all).toMatchObject([
      { id: "first", ministry_assignment_id: "worker-1" },
      { id: "second", ministry_assignment_id: "worker-2" },
    ]);
    await expect(list("?missionaryId=login-1")).resolves.toEqual(all);

    if (read !== feed) {
      return;
    }

    expect(all[0]).not.toHaveProperty("missionary_id");
  },
);

test("looks up comment authors by login within the authenticated tenant (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [
      {
        id: "comment",
        user_id: "person",
        content: "Hello",
        created_at: "2026-01-01",
        post: {
          id: "update",
          tenant_id: staff.tenantId,
          content: "News",
          ministry_assignment_id: "worker-1",
        },
      },
    ],
    error: null,
    count: 1,
  });

  const rpc = authorsOf({
    user_id: "person",
    profile_id: "person-profile",
    first_name: "Ada",
    last_name: "Lee",
    full_name: null,
    avatar_url: null,
  });

  moderation("post_comments", rows, rpc);

  const response = await comments(
    readRequest("https://core.test/api/admin/comments?limit=20"),
  );

  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith("admin_comment_authors", {
    p_user_ids: ["person"],
  });
  expect(rows.eq).toHaveBeenCalledWith("post.tenant_id", staff.tenantId);
  const select = z.string().parse(rows.select.mock.calls[0]?.[0]);
  expect(select).not.toContain("profiles!user_id");
  expect(select).not.toContain("missionary_id");
  expect(/!inner\(([^)]+)\)/.exec(select)?.[1]?.split(/,\s*/)).toEqual(
    expect.arrayContaining([
      "id",
      "content",
      "ministry_assignment_id",
      "tenant_id",
    ]),
  );

  const body: unknown = await response.json();
  expect(body).toMatchObject({
    total: 1,
    comments: [
      {
        id: "comment",
        content: "Hello",
        created_at: "2026-01-01",
        post: { content: "News" },
        author: {
          id: "person-profile",
          first_name: "Ada",
          last_name: "Lee",
          full_name: "Ada Lee",
          avatar_url: null,
        },
      },
    ],
  });
});

test("reports author lookup errors with a sanitized message (AL-2671) (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "person" }],
    error: null,
  });

  moderation("post_comments", rows, async () => ({
    data: null,
    error: { message: "Profile lookup failed" },
  }));

  const response = await comments(
    readRequest("https://core.test/api/admin/comments"),
  );

  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toHaveProperty(
    "error",
    "Failed to load comment authors.",
  );
});

test("keeps a missing tenant author anonymous (D-18: AL-2677 WP4b Wave 3: authors come from admin_comment_authors on the reviewer's session)", async () => {
  const rows = query({
    data: [{ id: "comment", user_id: "outside" }],
    error: null,
  });

  moderation("post_comments", rows, authorsOf());

  const response = await comments(
    readRequest("https://core.test/api/admin/comments"),
  );

  await expect(response.json()).resolves.toHaveProperty(
    "comments.0.author",
    null,
  );
});

const commentsPageSchema = z.object({
  comments: z.array(z.object({ id: z.string() })),
  total: z.number().nullable(),
  nextCursor: z.string().nullable(),
});

test.each([
  ["100", 100],
  ["1000", 100],
  ["2000", 100],
  ["0", 50],
  ["-1", 50],
  ["invalid", 50],
] as const)(
  "comment limit %s leaves room for lookahead and fetches one batch of authors",
  async (limit, size) => {
    let requested = 0;
    let authorRequests = 0;

    respond = async (url, request) => {
      if (
        request.method === "POST" &&
        url.pathname === "/rest/v1/rpc/admin_comment_authors"
      ) {
        authorRequests += 1;

        return Response.json([]);
      }

      if (
        request.method !== "GET" ||
        url.pathname !== "/rest/v1/post_comments"
      ) {
        throw new Error(`Unexpected moderation request ${url.pathname}`);
      }

      requested = Number(url.searchParams.get("limit"));

      return Response.json(
        Array.from({ length: Math.min(requested, 1000) }, (_, index) => ({
          id: `00000000-0000-4000-8000-${String(9999 - index).padStart(12, "0")}`,
          created_at: "2026-12-20T10:00:00Z",
          user_id: `author-${index}`,
        })),
      );
    };

    const response = await comments(
      readRequest(`https://core.test/api/admin/comments?limit=${limit}`),
    );

    const page = commentsPageSchema.parse(await response.json());

    expect(page.nextCursor).toEqual(expect.any(String));
    expect(authorRequests).toBe(1);
    expect(page.comments).toHaveLength(size);
    expect(requested).toBe(size + 1);
  },
);

test("FR-57 (AL-2671, plan 9.2 'keyset-paged, no unbounded read'): the comment list pages by keyset, newest first with the id breaking ties; a page asks for one row more than it shows and answers its last row as the cursor, and the next page starts at that row instead of skipping an offset", async () => {
  const comment = (id: string, createdAt: string) => ({
    id,
    post_id: "post",
    user_id: null,
    parent_id: null,
    content: "Hello",
    created_at: createdAt,
    updated_at: createdAt,
    tenant_id: staff.tenantId,
    post: { id: "post", content: "News", tenant_id: staff.tenantId },
  });

  const newest = comment(
    "00000000-0000-4000-8000-0000000000c3",
    "2026-12-20T10:00:00.000003+00:00",
  );

  const middle = comment(
    "00000000-0000-4000-8000-0000000000c2",
    "2026-12-20T10:00:00.000002+00:00",
  );

  const oldest = comment(
    "00000000-0000-4000-8000-0000000000c1",
    "2026-12-20T10:00:00.000001+00:00",
  );

  const pages = [[newest, middle, oldest], [oldest]];
  const asked: { params: URLSearchParams; prefer: string }[] = [];

  respond = async (url, request) => {
    if (request.method !== "GET" || url.pathname !== "/rest/v1/post_comments") {
      throw new Error(`Unexpected moderation request ${url.pathname}`);
    }

    const prefer = request.headers.get("prefer") ?? "";
    asked.push({ params: url.searchParams, prefer });

    return Response.json(pages.shift() ?? [], {
      headers: prefer.includes("count=exact")
        ? { "content-range": "0-2/7" }
        : {},
    });
  };

  const firstResponse = await comments(
    readRequest("https://core.test/api/admin/comments?limit=2&offset=40"),
  );

  const [firstAsked] = asked;

  expect({
    order: firstAsked?.params.get("order"),
    limit: firstAsked?.params.get("limit"),
    offset: firstAsked?.params.get("offset"),
    tenant: firstAsked?.params.get("post.tenant_id"),
    from: firstAsked?.params.get("created_at"),
    after: firstAsked?.params.get("or"),
    counted: firstAsked?.prefer.includes("count=exact"),
  }).toEqual({
    order: "created_at.desc,id.desc",
    limit: "3",
    offset: null,
    tenant: `eq.${staff.tenantId}`,
    from: null,
    after: null,
    counted: false,
  });

  const first = commentsPageSchema.parse(await firstResponse.json());

  expect(first.comments.map(({ id }) => id)).toEqual([newest.id, middle.id]);
  expect(first.total).toBeNull();
  expect(first.nextCursor).toEqual(expect.any(String));

  const second = commentsPageSchema.parse(
    await (
      await comments(
        readRequest(
          `https://core.test/api/admin/comments?limit=2&after=${encodeURIComponent(first.nextCursor ?? "")}`,
        ),
      )
    ).json(),
  );

  expect(second).toEqual({
    comments: [expect.objectContaining({ id: oldest.id })],
    total: null,
    nextCursor: null,
  });

  const [, secondAsked] = asked;

  expect(asked).toHaveLength(2);
  expect({
    order: secondAsked?.params.get("order"),
    limit: secondAsked?.params.get("limit"),
    offset: secondAsked?.params.get("offset"),
    tenant: secondAsked?.params.get("post.tenant_id"),
    from: secondAsked?.params.get("created_at"),
    after: secondAsked?.params.get("or"),
    counted: secondAsked?.prefer.includes("count=exact"),
  }).toEqual({
    order: "created_at.desc,id.desc",
    limit: "3",
    offset: null,
    tenant: `eq.${staff.tenantId}`,
    from: `lte.${middle.created_at}`,
    after: `(created_at.lt."${middle.created_at}",id.lt.${middle.id})`,
    counted: false,
  });
});

test("FR-57 (AL-2671): a page that ends on a comment with no created_at (the column allows null, and descending order puts those first) still answers a cursor, and the next page reads the rest of those comments by id and then every dated one", async () => {
  const comment = (id: string, createdAt: string | null) => ({
    id,
    post_id: "post",
    user_id: null,
    parent_id: null,
    content: "Hello",
    created_at: createdAt,
    updated_at: createdAt,
    tenant_id: staff.tenantId,
    post: { id: "post", content: "News", tenant_id: staff.tenantId },
  });

  const undatedNewer = comment("00000000-0000-4000-8000-0000000000d9", null);
  const undatedOlder = comment("00000000-0000-4000-8000-0000000000d8", null);

  const dated = comment(
    "00000000-0000-4000-8000-0000000000d1",
    "2026-12-20T10:00:00+00:00",
  );

  const pages = [[undatedNewer, undatedOlder, dated], [dated]];
  const asked: URLSearchParams[] = [];

  respond = async (url, request) => {
    if (request.method !== "GET" || url.pathname !== "/rest/v1/post_comments") {
      throw new Error(`Unexpected moderation request ${url.pathname}`);
    }

    asked.push(url.searchParams);

    return Response.json(pages.shift() ?? []);
  };

  const first = commentsPageSchema.parse(
    await (
      await comments(
        readRequest("https://core.test/api/admin/comments?limit=2"),
      )
    ).json(),
  );

  expect(first.comments.map(({ id }) => id)).toEqual([
    undatedNewer.id,
    undatedOlder.id,
  ]);
  expect(first.nextCursor).toEqual(expect.any(String));

  const secondResponse = await comments(
    readRequest(
      `https://core.test/api/admin/comments?limit=2&after=${encodeURIComponent(first.nextCursor ?? "")}`,
    ),
  );

  expect(secondResponse.status).toBe(200);
  expect(asked).toHaveLength(2);
  expect({
    from: asked[1]?.get("created_at"),
    after: asked[1]?.get("or"),
  }).toEqual({
    from: null,
    after: `(and(created_at.is.null,id.lt.${undatedOlder.id}),created_at.not.is.null)`,
  });

  const second = commentsPageSchema.parse(await secondResponse.json());

  expect(second.comments.map(({ id }) => id)).toEqual([dated.id]);
  expect(second.nextCursor).toBeNull();
});

test.each([
  ["not a cursor", "not a cursor"],
  [
    "a cursor whose id is not a comment id",
    Buffer.from(
      JSON.stringify({
        createdAt: "2026-12-20T10:00:00.000002+00:00",
        id: "c2),id.gt.0",
      }),
    ).toString("base64url"),
  ],
  [
    "a cursor whose instant is not a timestamp",
    Buffer.from(
      JSON.stringify({
        createdAt: "yesterday",
        id: "00000000-0000-4000-8000-0000000000c2",
      }),
    ).toString("base64url"),
  ],
])(
  "FR-57 (AL-2671): the comment list refuses %s with 400 INVALID_CURSOR and never reads the comments",
  async (_name, after) => {
    const response = await comments(
      readRequest(
        `https://core.test/api/admin/comments?after=${encodeURIComponent(after)}`,
      ),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      code: "INVALID_CURSOR",
    });
    expect(sent).not.toContain("/rest/v1/post_comments");
  },
);

test.each([
  ["", 7, 3],
  ["status=flagged", 2, 3],
  ["status=hidden", 1, 3],
  ["status=published&reviewState=submitted", 3, 3],
  ["status=flagged&visibility=public", 1, 4],
  ["status=published&reviewState=submitted&postType=update", 1, 4],
  ["status=hidden,flagged", 3, 4],
  ["status=published,hidden&reviewState=submitted", 3, 4],
  ["status=published&reviewState=submitted,approved", 4, 4],
  ["status=published", 4, 4],
  ["reviewState=submitted", 3, 4],
  ["status=flagged&reviewState=submitted", 0, 4],
] as const)(
  "moderation page '%s' returns %i matches with %i additional exact counts",
  async (search, total, heads) => {
    const post = (
      id: string,
      status: string,
      review_state: string | null = null,
    ) => ({
      id,
      tenant_id: staff.tenantId,
      status,
      review_state,
    });

    const tables = strictTableClient<JsonObject>({
      posts: [
        { ...post("a", "flagged"), visibility: "public" },
        post("b", "flagged"),
        post("c", "hidden"),
        { ...post("d", "published", "submitted"), post_type: "update" },
        post("e", "published", "submitted"),
        post("f", "published", "submitted"),
        post("g", "published", "approved"),
        {
          ...post("h", "hidden"),
          tenant_id: "00000000-0000-4000-8000-000000000903",
        },
      ],
    });

    const methods: string[] = [];
    respond = async ({ pathname, searchParams }, request) => {
      if (
        pathname === "/rest/v1/rpc/staff_post_authors" &&
        request.method === "POST"
      ) {
        return Response.json([]);
      }

      if (
        pathname !== "/rest/v1/posts" ||
        !request.headers.get("prefer")?.includes("count=exact")
      ) {
        throw new Error("Expected an exact post count");
      }

      methods.push(request.method);
      const head = request.method === "HEAD";
      const read = tables.from("posts").select("*", { count: "exact", head });
      applyReadFilters(read, searchParams);
      const { data, count } = await read;
      const headers = { "content-range": `*/${count}` };

      return head
        ? new Response(null, { headers })
        : Response.json(data, { headers });
    };

    const response = await posts(
      readRequest(`https://core.test/api/admin/posts?limit=1&${search}`),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      total,
      stats: { total: 7, flagged: 2, hidden: 1, waiting: 3 },
    });
    expect(methods).toEqual([
      "GET",
      ...Array.from({ length: heads }, () => "HEAD"),
    ]);
  },
);

test("supports a multi-status review queue and returns its exact filtered count, read on the reviewer's own token", async () => {
  const q = query({
    data: [
      {
        id: "old-flagged",
        image_url: "https://example.org/x.jpg",
        media: [{ type: "image", url: "https://example.org/x.jpg" }],
        content: 'News<img src="https://example.org/x.jpg">',
      },
    ],
    error: null,
    count: 7,
  });

  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  moderation("posts", q, rpc);

  const response = await posts(
    readRequest(
      "https://core.test/api/admin/posts?status=flagged,hidden,pending_review&limit=100",
    ),
  );

  expect(response.status).toBe(200);
  expect(q.in).toHaveBeenCalledWith("status", [
    "flagged",
    "hidden",
    "pending_review",
  ]);
  expect(q.eq).toHaveBeenCalledWith("tenant_id", staff.tenantId);
  const body: unknown = await response.json();
  expect(body).toMatchObject({
    total: 7,
    posts: [
      {
        image_url: null,
        media: [],
        content: "News",
      },
    ],
  });
});

test("filters by review state and counts the updates waiting for review (AL-2680, WP7 pull request 1)", async () => {
  const q = query({ data: [], error: null, count: 3 });
  const rpc = vi.fn().mockResolvedValue({ data: [], error: null });
  moderation("posts", q, rpc);

  const response = await posts(
    readRequest(
      "https://core.test/api/admin/posts?reviewState=submitted&status=published",
    ),
  );

  expect(response.status).toBe(200);
  expect(q.eq).toHaveBeenCalledWith("review_state", "submitted");
  expect(q.eq).toHaveBeenCalledWith("status", "published");
  await expect(response.json()).resolves.toHaveProperty("stats.waiting", 3);
});

test("reads updates and author public names/photos on the reviewer's own token via staff_post_authors without calling getAdminClient, showing restricted aliases", async () => {
  const rows = query({
    data: [
      { id: "post-1", missionary_id: "profile-1" },
      { id: "post-2", missionary_id: "profile-2" },
    ],
    error: null,
    count: 2,
  });

  const rpc = vi.fn().mockResolvedValue({
    data: [
      {
        post_id: "post-1",
        author_public_name: "Grace Approved",
        author_photo: "/api/media/00000000-0000-4000-8000-000000000010",
      },
      {
        post_id: "post-2",
        author_public_name: "Alias Cedar",
        author_photo: null,
      },
    ],
    error: null,
  });

  moderation("posts", rows, rpc);

  const response = await posts(
    readRequest("https://core.test/api/admin/posts"),
  );

  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("staff_post_authors", {
    p_post_ids: ["post-1", "post-2"],
  });
  const json: unknown = await response.json();
  expect(json).toHaveProperty("posts.0.author", {
    full_name: "Grace Approved",
    first_name: null,
    last_name: null,
    avatar_url: "/api/media/00000000-0000-4000-8000-000000000010",
  });
  expect(json).toHaveProperty("posts.1.author", {
    full_name: "Alias Cedar",
    first_name: null,
    last_name: null,
    avatar_url: null,
  });
});

test("reuses a zero count for an empty hidden queue without looking up authors", async () => {
  const rows = query({ data: [], error: null, count: 0 });
  const counts = query({ error: null, count: 0 });
  const rpc = vi.fn<AuthorLookup>();
  moderation("posts", rows, rpc, counts);

  const response = await posts(
    readRequest("https://core.test/api/admin/posts?status=hidden"),
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    posts: [],
    total: 0,
    stats: { total: 0, flagged: 0, hidden: 0, waiting: 0 },
  });
  expect(counts.select).toHaveBeenCalledTimes(3);
  expect(rpc).not.toHaveBeenCalled();
});

test.each([
  ["a failed statistic", 0, null, { message: "Count unavailable" }],
  ["a missing statistic", 0, null, null],
  ["a missing page count", null, 3, null],
] as const)(
  "fails the read with a sanitized message for %s rather than claiming zero (AL-2671)",
  async (_reason, count, statistic, error) => {
    const rows = query({ data: [], error: null, count });
    const counts = query({ count: statistic, error });
    const rpc = vi.fn<AuthorLookup>();
    moderation("posts", rows, rpc, counts);

    const response = await posts(
      readRequest("https://core.test/api/admin/posts"),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      error: "Post counts unavailable",
    });
    expect(rpc).not.toHaveBeenCalled();
  },
);

test("T5 partners.24 (AL-2680): Mission Control writes no update of its own: its POST answers 403 and opens no client", async () => {
  const response = await createAdminPost(
    new NextRequest("https://core.test/api/admin/posts", {
      method: "POST",
      body: JSON.stringify({ content: "x" }),
    }),
  );

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({ error: "Read-only demo" });
  expect(clients.auth).not.toHaveBeenCalled();
  expect(clients.session).not.toHaveBeenCalled();
  expect(clients.from).not.toHaveBeenCalled();
  expect(clients.rpc).not.toHaveBeenCalled();
});

test("T5 races.11 (AL-2680): the single-update read takes the row on the reviewer's own token and names its author via staff_post_authors with zero getAdminClient calls", async () => {
  const order: string[] = [];

  const row = Object.assign(query({ data: null, error: null }), {
    single: vi.fn(async () => {
      order.push("token read");

      return {
        data: {
          id: "post-1",
          missionary_id: "profile-1",
          media: [{ type: "image", url: "https://example.org/a.jpg" }],
          image_url: "https://example.org/a.jpg",
          content: 'News<img src="https://example.org/a.jpg">',
        },
        error: null,
      };
    }),
  });

  const rpc = vi.fn(async (fn: string, args: unknown) => {
    order.push(`session rpc ${fn} ${JSON.stringify(args)}`);

    return {
      data: [
        {
          post_id: "post-1",
          author_public_name: "Alias Cedar",
          author_photo: null,
        },
      ],
      error: null,
    };
  });

  moderation("posts", row, rpc, row, row.single);

  const response = await onePost(
    readRequest("https://core.test/api/admin/posts/post-1"),
    { params: Promise.resolve({ postId: "post-1" }) },
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    post: {
      media: [],
      image_url: null,
      content: "News",
      author: {
        full_name: "Alias Cedar",
        first_name: null,
        last_name: null,
        avatar_url: null,
      },
    },
  });
  expect(order).toEqual([
    "token read",
    'session rpc staff_post_authors {"p_post_ids":["post-1"]}',
  ]);
  expect(row.eq).toHaveBeenCalledWith("id", "post-1");
  expect(row.eq).toHaveBeenCalledWith("tenant_id", staff.tenantId);
});
