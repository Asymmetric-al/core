import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import type { Client } from "pg";

import { authMailPorts } from "../../scripts/e2e/auth-mail-ports.mjs";
import {
  readAuthMailEnv,
  seedDonorPortalFixture,
  warmUpRoutes,
} from "./helpers/auth-mail";
import {
  createPerson,
  deletePerson,
  DEMO,
  documentScopeHeaders,
  SECOND,
  SEEDED,
  SEEDED_PASSWORD,
  signIn,
  withOwner,
} from "./helpers/request-scope-reads";
import type { Person } from "./helpers/request-scope-reads";

const env = readAuthMailEnv();

if (!env?.dbUrl) {
  throw new Error("Run with the member-comments.config.ts local stack.");
}

const stack = env;
const databaseUrl = env.dbUrl;
const ports = authMailPorts();
const post = randomUUID();
const root = randomUUID();
const reply = randomUUID();
const title = `Member comments ${post}`;
const path = `/api/posts/${post}/comments`;
const owner = SEEDED.owner;
const expansion = process.env.MEMBER_COMMENTS_PHASE === "expansion";
let care: Person;
let donor: Person;
let outsider: Person;

test.beforeAll(async () => {
  await withOwner(stack, async (db) => {
    const history = await db.query(
      "select version from supabase_migrations.schema_migrations where version in ('20270158000000', '20270250040000') order by version",
    );

    expect(history.rows).toEqual(
      expansion
        ? [{ version: "20270158000000" }]
        : [{ version: "20270158000000" }, { version: "20270250040000" }],
    );
  });
  donor = await createPerson(stack, "reader", [
    { role: "donor", tenantId: DEMO },
  ]);
  await seedDonorPortalFixture(databaseUrl, donor.userId, donor.email);
  care = await createPerson(stack, "care", [
    { role: "staff", staffRole: "member_care", tenantId: DEMO, admin: false },
  ]);
  await withOwner(stack, async (db) => {
    await db.query(
      "update public.profiles set display_name = 'Alex Reader', avatar_url = '/icon.svg' where user_id = $1",
      [donor.userId],
    );
    await db.query(
      "update public.profiles set display_name = 'Rae Care', avatar_url = '/icon.svg' where user_id = $1",
      [care.userId],
    );
    await db.query(
      `insert into public.posts (id, tenant_id, author_user_id, ministry_assignment_id, title, content, status, visibility, comment_count, like_count)
         values ($1, $2, $3, $3, $4, 'A published update', 'published', 'public', 2, 2)`,
      [post, DEMO, owner.userId, title],
    );
    await db.query(
      "update public.posts set review_state = 'approved' where id = $1",
      [post],
    );
    await db.query(
      `insert into public.post_comments (id, tenant_id, post_id, user_id, content, parent_id, created_at)
         values ($1, $2, $3, $4, 'Named comment', null, now()),
                ($5, $2, $3, $6, 'Undated reply', $1, null)`,
      [root, DEMO, post, donor.userId, reply, care.userId],
    );
    await db.query(
      "insert into public.post_likes (tenant_id, post_id, user_id) values ($1, $2, $3), ($1, $2, $4)",
      [DEMO, post, donor.userId, owner.userId],
    );
  });
  outsider = await createPerson(stack, "outsider", [
    { role: "missionary", tenantId: SECOND },
  ]);
});

test.afterAll(async () => {
  await withOwner(stack, (db) =>
    db.query("delete from public.posts where id = $1", [post]),
  );
  await deletePerson(stack, outsider);
  await deletePerson(stack, care);
  await deletePerson(stack, donor);
});

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());

    return url.hostname === "localhost" && url.pathname !== "/_next/image"
      ? route.continue()
      : route.abort();
  });
});

async function checkThread(page: Page, ownComment: boolean) {
  const card = page.locator('[data-slot="card"]').filter({ hasText: title });
  const button = card.getByRole("button", { name: "Comments 2", exact: true });
  await expect(button).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Love 2", exact: true }),
  ).toBeVisible();

  const response = page.waitForResponse(
    (res) => new URL(res.url()).pathname === path,
  );

  await button.click();
  const result = await response;
  expect(result.status()).toBe(200);
  expect(await result.json()).toEqual({
    comments: [
      {
        id: root,
        post_id: post,
        parent_id: null,
        content: "Named comment",
        created_at: expect.any(String),
        updated_at: expect.any(String),
        user: {
          id: null,
          first_name: "Alex Reader",
          last_name: "",
          avatar_url: ownComment ? "/icon.svg" : null,
        },
      },
      {
        id: reply,
        post_id: post,
        parent_id: root,
        content: "Undated reply",
        created_at: null,
        updated_at: expect.any(String),
        user: {
          id: null,
          first_name: "Rae Care",
          last_name: "",
          avatar_url: "/icon.svg",
        },
      },
    ],
  });
  const dialog = page.getByRole("dialog", { name: "Comments" });
  await expect(dialog.getByText("Alex Reader Named comment")).toBeVisible();
  await expect(dialog.locator('img[src="/icon.svg"]')).toHaveCount(
    ownComment ? 2 : 1,
  );
  await expect(dialog.getByText("Rae Care Undated reply")).toBeVisible();
  await expect(
    dialog.getByText("Rae Care", { exact: true }).locator("../.."),
  ).toHaveText("Rae Care Undated reply");
}

async function asMember(person: Person, work: (db: Client) => Promise<void>) {
  await withOwner(stack, async (db) => {
    await db.query("begin");

    try {
      const session = await db.query(
        `select set_config('request.jwt.claims', json_build_object(
           'sub', user_id, 'role', 'authenticated', 'session_id', id)::text, true),
           set_config('request.headers', $2, true)
         from auth.sessions where user_id = $1 order by created_at desc limit 1`,
        [
          person.userId,
          JSON.stringify(
            person === donor
              ? {
                  "x-asym-tenant": DEMO,
                  "x-asym-assignment": person.rows[`${DEMO}:donor`],
                }
              : {},
          ),
        ],
      );

      expect(session.rowCount).toBe(1);
      await db.query("set local role authenticated");
      await work(db);
    } finally {
      await db.query("rollback");
    }
  });
}

async function checkReaderAccess(db: Client) {
  const access = await db.query(
    `select (select count(*)::int from public.post_comments_for_reader($1)) as visible,
            (select count(*)::int from public.post_comments where post_id=$1) as raw,
            (select count(*)::int from public.post_comment_authors($1)) as names,
            has_function_privilege(current_user, 'authz.post_comment_author_names(uuid)', 'execute') as helper,
            (select count(*)::int from public.post_likes where post_id=$1) as likes,
            (select count(*)::int from public.post_likes where post_id=$1 and user_id=auth.uid()) as own,
            (select user_liked from public.get_user_post_interactions(auth.uid(), array[$1::uuid])) as liked,
            (select count(*)::int from public.get_user_post_interactions($2, array[$1::uuid])) as requested`,
    [post, owner.userId],
  );

  expect(access.rows).toEqual([
    {
      visible: 2,
      raw: expansion ? 2 : 0,
      names: expansion ? 2 : 0,
      helper: expansion,
      likes: expansion ? 2 : 1,
      own: 1,
      liked: true,
      requested: expansion ? 1 : 0,
    },
  ]);
}

test.describe("donor", () => {
  const baseURL = `http://localhost:${ports.donor}`;
  test.use({ baseURL });

  test("shows the named thread and enforces the member read grants", async ({
    page,
  }) => {
    const feed = "/donor-dashboard/feed";
    await warmUpRoutes(baseURL, [feed, path]);
    await signIn(page, donor.email, donor.password);
    await page.goto(feed);
    await checkThread(page, true);
    await asMember(donor, checkReaderAccess);
  });
});

test.describe("missionary", () => {
  const baseURL = `http://localhost:${ports.missionary}`;
  test.use({ baseURL });

  test("shows the named thread and withholds the donor avatar", async ({
    page,
  }) => {
    const feed = `/${DEMO}/feed`;
    await warmUpRoutes(baseURL, [
      feed,
      "/api/posts?status=published",
      "/api/posts?status=draft",
      "/api/follower-requests?status=pending",
      path,
    ]);
    await signIn(page, owner.email, SEEDED_PASSWORD);
    await page.goto(feed);
    await checkThread(page, false);
  });
});

test.describe("other organization", () => {
  test.use({ baseURL: `http://localhost:${ports.missionary}` });
  test("a signed-in assignment without access gets the missing update", async ({
    page,
  }) => {
    await signIn(page, outsider.email, outsider.password);
    const headers = await documentScopeHeaders(page);
    expect(headers["x-asym-tenant"]).toBe(SECOND);
    const response = await page.request.get(path, { headers });
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({ error: "Post not found" });
  });
});

test.describe("staff", () => {
  test.use({ baseURL: `http://localhost:${ports.admin}` });

  test("a current Member Care session can use its own editor folder", async ({
    page,
  }) => {
    await signIn(page, care.email, care.password);
    const headers = await documentScopeHeaders(page);
    expect(headers["x-asym-tenant"]).toBe(DEMO);
    await asMember(care, async (db) => {
      const write = await db.query(
        "insert into storage.objects (bucket_id, name, owner) values ('document-uploads', $1, auth.uid()) returning name",
        [`editor/${DEMO}/${care.userId}/${randomUUID()}.webp`],
      );

      expect(write.rowCount).toBe(1);
    });
  });
  test("moderation keeps the identities and the reply", async ({ page }) => {
    await signIn(page, owner.email, SEEDED_PASSWORD);
    const headers = await documentScopeHeaders(page);
    expect(headers["x-asym-tenant"]).toBe(DEMO);

    const response = await page.request.get(
      `/api/admin/comments?postId=${post}`,
      { headers },
    );

    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      total: 2,
      comments: expect.arrayContaining([
        expect.objectContaining({
          id: root,
          user_id: donor.userId,
          content: "Named comment",
        }),
        expect.objectContaining({
          id: reply,
          user_id: care.userId,
          content: "Undated reply",
          parent_id: root,
        }),
      ]),
    });
  });
});
