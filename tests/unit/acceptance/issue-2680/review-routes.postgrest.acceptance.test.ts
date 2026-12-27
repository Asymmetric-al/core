import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { NextRequest } from "next/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET as moderationFeed } from "../../../../packages/api/src/admin/posts/index";
import { POST as review } from "../../../../packages/api/src/admin/posts/review";
import {
  GET as feed,
  POST as submit,
} from "../../../../packages/api/src/posts/index";
import { GET as readComments } from "../../../../packages/api/src/posts/comments";
import { PATCH as edit } from "../../../../packages/api/src/posts/post";
import { POST as withdrawOwn } from "../../../../packages/api/src/posts/withdraw";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  anon,
  database,
  identityKeysFixture,
  required,
  service,
  url,
} from "../issue-2678/identity-keys.postgrest-fixture";

import type { AuthContext } from "../../../../packages/auth/context";
import {
  readColumn,
  readRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Editing the reviewed post calls revalidateTag outside a Next.js request store. This suite checks the write and subsequent reads through PostgREST.
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  revalidateTag: vi.fn(),
}));

const reviewRequests = new Set([
  "GET /rest/v1/posts",
  "HEAD /rest/v1/posts",
  "POST /rest/v1/rpc/approve_ministry_update",
  "POST /rest/v1/rpc/create_ministry_update",
  "POST /rest/v1/rpc/feed_post_authors",
  "POST /rest/v1/rpc/get_user_post_interactions",
  "POST /rest/v1/rpc/post_comments_for_reader",
  "POST /rest/v1/rpc/save_ministry_update",
  "POST /rest/v1/rpc/staff_post_authors",
  "POST /rest/v1/rpc/withdraw_own_ministry_update",
]);

function postIds(posts: unknown) {
  if (posts === null || posts === undefined) {
    return [];
  }

  if (!Array.isArray(posts)) {
    throw new TypeError("Expected a feed of posts");
  }

  return posts.map(readRowId);
}

const doc = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2680 WP7 pull request 1: an update under review through the routes, on real tokens",
  () => {
    const fx = identityKeysFixture();
    const { TA, TB, ids, user, token } = fx;

    const publicEnv = {
      url: process.env.NEXT_PUBLIC_SUPABASE_URL,
      key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    };

    const member = (
      who: string,
      assignmentId: string,
      role: "donor" | "missionary",
    ): AuthContext => ({
      userId: who,
      email: null,
      tenantId: TA,
      role,
      memberships: membershipsForRole(role, TA),
      profileId: who,
      isAuthenticated: true,
      assignment: {
        userId: who,
        tenantId: TA,
        membershipRole: role,
        assignmentId,
        staffRole: null,
        isTenantAdmin: false,
        revision: "1",
      },
    });

    const reviewer = (): AuthContext => ({
      userId: user.admin,
      email: null,
      tenantId: TA,
      role: "admin",
      memberships: [
        {
          tenantId: TA,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: true,
        },
      ],
      profileId: user.admin,
      isAuthenticated: true,
      assignment: {
        userId: user.admin,
        tenantId: TA,
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: true,
        revision: "1",
        assignmentId: ids.mAdmin,
      },
      assignmentDenial: null,
    });

    let currentCaller: AuthContext | { isAuthenticated: false } | null = null;

    const send = fetch;
    const unexpected: unknown[] = [];

    const call = (
      who: keyof typeof token,
      path: string,
      init?: Pick<RequestInit, "body" | "method"> & {
        headers?: Record<string, string>;
      },
    ) => {
      const auth = currentCaller;

      if (!auth?.isAuthenticated) {
        throw new Error("Expected a signed-in review caller");
      }

      const { assignment } = auth;
      const [tenantId, assignmentId] = fx.assignment[who];

      if (
        !assignment ||
        auth.userId !== user[who] ||
        auth.tenantId !== tenantId ||
        assignment.userId !== user[who] ||
        assignment.tenantId !== tenantId ||
        assignment.assignmentId !== assignmentId
      ) {
        throw new Error("Review caller does not match the fixture assignment");
      }

      const authorization = `Bearer ${token[who]}`;
      const serviceOrigin = new URL(readText(url)).origin;

      const transport: typeof fetch = async (input, options) => {
        try {
          const request = new Request(input, options);
          const { origin, pathname, searchParams } = new URL(request.url);

          if (
            origin !== serviceOrigin ||
            request.headers.get("authorization") !== authorization
          ) {
            throw new Error("Unexpected review caller or origin");
          }

          if (
            !request.headers.has("x-asym-tenant") &&
            !request.headers.has("x-asym-assignment")
          ) {
            if (
              request.method === "GET" &&
              !searchParams.size &&
              pathname === "/auth/v1/user"
            ) {
              return Response.json({ id: auth.userId, email: auth.email });
            }

            if (
              request.method === "GET" &&
              pathname === "/rest/v1/profiles" &&
              searchParams.size === 2 &&
              searchParams.get("user_id") === `eq.${auth.userId}` &&
              searchParams.get("select") === "id"
            ) {
              return Response.json({ id: auth.profileId });
            }

            if (
              request.method === "POST" &&
              pathname === "/rest/v1/rpc/current_user_assignments" &&
              !searchParams.size &&
              (await request.text()) === "{}"
            ) {
              return Response.json([
                {
                  id: assignmentId,
                  user_id: assignment.userId,
                  tenant_id: tenantId,
                  role: assignment.membershipRole,
                  staff_role: assignment.staffRole,
                  is_tenant_admin: assignment.isTenantAdmin,
                  updated_at: assignment.revision,
                },
              ]);
            }
          }

          if (
            request.headers.get("x-asym-tenant") !== tenantId ||
            request.headers.get("x-asym-assignment") !== assignmentId ||
            !reviewRequests.has(`${request.method} ${pathname}`)
          ) {
            throw new Error("Unexpected review request or scope");
          }

          return await send(request);
        } catch (error) {
          unexpected.push(error);
          throw error;
        }
      };

      vi.stubGlobal("fetch", transport);

      return new NextRequest(`http://localhost${path}`, {
        ...init,
        headers: {
          authorization,
          "x-asym-role-class": assignment.membershipRole,
          "x-asym-tenant": tenantId,
          "x-asym-assignment": assignmentId,
          "content-type": "application/json",
          ...init?.headers,
        },
      });
    };

    const feedIds = async (
      who: "donor" | "giver",
      assignment: string,
    ): Promise<string[]> => {
      currentCaller = member(user[who], assignment, "donor");
      const response = await feed(call(who, "/api/posts?limit=100"));
      const json = readRow(await response.json());
      expect(response.status, JSON.stringify(json)).toBe(200);

      return postIds(json.posts);
    };

    const follow = (status: "approved" | "pending" | null) =>
      status === null
        ? fx.db.query(
            "delete from public.follows where tenant_id = $1 and donor_id = $2",
            [TA, ids.dDonor],
          )
        : fx.db.query(
            `insert into public.follows (tenant_id, donor_id, ministry_assignment_id, status)
             values ($1, $2, $3, $4)
             on conflict (donor_id, ministry_assignment_id) do update set status = excluded.status`,
            [TA, ids.dDonor, ids.mi, status],
          );

    const versionOf = async (post: string) =>
      (
        await fx.db.query<{ content_version: number }>(
          "select content_version from public.posts where id = $1",
          [post],
        )
      ).rows[0]?.content_version;

    const seenBy = async (
      who: keyof typeof token | null,
      auth: AuthContext | { isAuthenticated: false },
      post: string,
    ) => {
      currentCaller = auth;

      const response = await feed(
        who
          ? call(who, "/api/posts?limit=100")
          : new NextRequest("http://localhost/api/posts?limit=100"),
      );

      if (response.status !== 200) {
        return response.status;
      }

      const json = readRow(await response.json());

      return postIds(json.posts).includes(post);
    };

    const revoke = (live: boolean) =>
      fx.db.query(
        live
          ? "update authz.memberships set is_active = true, revoked_at = null where id = $1"
          : "update authz.memberships set is_active = false, revoked_at = now() where id = $1",
        [ids.mMissionary],
      );

    beforeAll(() => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
    });

    afterEach(() => {
      currentCaller = null;
      vi.unstubAllGlobals();

      if (unexpected.length > 0) {
        throw new AggregateError(
          unexpected.splice(0),
          "Unexpected review request",
        );
      }
    });

    afterAll(() => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnv.url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnv.key;
    });

    it("keeps simultaneous submissions in a stable order across the 100-update boundary", async () => {
      const inserted = await fx.db.query(
        `insert into public.posts (tenant_id, ministry_assignment_id, author_user_id, content, status, review_state, visibility, created_at)
         select $1, $2, $3, 'Field report', 'published', 'submitted', 'public', now()
         from generate_series(1, 101) returning id`,
        [TA, ids.mi, user.missionary],
      );

      const expected = inserted.rows.map(readRowId).sort().reverse();

      const page = async (offset: number) => {
        currentCaller = reviewer();

        const response = await moderationFeed(
          call(
            "admin",
            `/api/admin/posts?reviewState=submitted&status=published&limit=100&offset=${offset}`,
          ),
        );

        const body = readRow(await response.json());
        expect(response.status, JSON.stringify(body)).toBe(200);

        return { ids: postIds(body.posts), total: body.total };
      };

      try {
        await expect(page(0)).resolves.toEqual({
          ids: expected.slice(0, 100),
          total: 101,
        });
        await expect(page(100)).resolves.toEqual({
          ids: expected.slice(100),
          total: 101,
        });
        await fx.db.query("delete from public.posts where id = $1", [
          expected[100],
        ]);
        await expect(page(100)).resolves.toEqual({ ids: [], total: 100 });
        await fx.db.query("delete from public.posts where id = $1", [
          expected[99],
        ]);
        await expect(page(100)).resolves.toEqual({ ids: [], total: 99 });
      } finally {
        await fx.db.query(
          "delete from public.posts where id = any($1::uuid[])",
          [expected],
        );
      }
    });

    it("a missionary's partners-only update waits for review, reaches only a following donor once another person approves it, leaves when the follow goes, and leaves every feed when its author withdraws it", async () => {
      await follow("approved");
      currentCaller = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      const created = await submit(
        call("missionary", "/api/posts", {
          method: "POST",
          body: JSON.stringify({
            title: "For our partners",
            content: doc("A letter for partners"),
            visibility: "partners",
            status: "published",
          }),
        }),
      );

      const createdBody = readRow(await created.json());

      expect(created.status, JSON.stringify(createdBody)).toBe(201);
      const post = readRow(createdBody.post);
      expect(post).toMatchObject({
        review_state: "submitted",
        author_user_id: user.missionary,
      });

      const postId = readRowId(post);

      await expect(
        feedIds("donor", readText(ids.mDonor)),
      ).resolves.not.toContain(postId);

      currentCaller = reviewer();

      const approved = await review(
        call("admin", `/api/admin/posts/${postId}/review`, {
          method: "POST",
          body: JSON.stringify({
            decision: "approve",
            version: await versionOf(postId),
          }),
        }),
        { params: Promise.resolve({ postId }) },
      );

      expect(approved.status, JSON.stringify(await approved.json())).toBe(200);

      await expect(feedIds("donor", readText(ids.mDonor))).resolves.toContain(
        postId,
      );
      await expect(
        feedIds("giver", readText(ids.mGiver)),
      ).resolves.not.toContain(postId);

      await follow(null);
      await expect(
        feedIds("donor", readText(ids.mDonor)),
      ).resolves.not.toContain(postId);
      await follow("approved");
      await expect(feedIds("donor", readText(ids.mDonor))).resolves.toContain(
        postId,
      );

      currentCaller = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      const withdrawn = await withdrawOwn(
        call("missionary", `/api/posts/${postId}/withdraw`, {
          method: "POST",
        }),
        { params: Promise.resolve({ postId }) },
      );

      expect(withdrawn.status, JSON.stringify(await withdrawn.json())).toBe(
        200,
      );
      await expect(
        feedIds("donor", readText(ids.mDonor)),
      ).resolves.not.toContain(postId);
      await follow(null);
    });

    it("a donor is refused by the review route (403), and the update stays waiting and out of every feed", async () => {
      currentCaller = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      const created = await submit(
        call("missionary", "/api/posts", {
          method: "POST",
          body: JSON.stringify({
            content: doc("Waiting"),
            visibility: "public",
            status: "published",
          }),
        }),
      );

      const post = {
        id: readText(readColumn(await created.json(), "post", "id")),
      };

      currentCaller = member(user.donor, readText(ids.mDonor), "donor");

      const refused = await review(
        call("donor", `/api/admin/posts/${post.id}/review`, {
          method: "POST",
          body: JSON.stringify({
            decision: "approve",
            version: await versionOf(post.id),
          }),
        }),
        { params: Promise.resolve({ postId: post.id }) },
      );

      expect(refused.status).toBe(403);

      const state = await fx.db.query(
        "select review_state from public.posts where id = $1",
        [post.id],
      );

      expect(state.rows).toEqual([{ review_state: "submitted" }]);
      await expect(
        feedIds("giver", readText(ids.mGiver)),
      ).resolves.not.toContain(post.id);
    });

    it("T5 partners.11: the feed route answers 401 to anon and leaves an approved partners-only update out for a pending follow, staff of another organization and its author once their assignment is revoked", async () => {
      await follow("approved");
      currentCaller = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      const created = await submit(
        call("missionary", "/api/posts", {
          method: "POST",
          body: JSON.stringify({
            content: doc("Partners only"),
            visibility: "partners",
            status: "published",
          }),
        }),
      );

      const post = {
        id: readText(readColumn(await created.json(), "post", "id")),
      };

      currentCaller = reviewer();

      const approved = await review(
        call("admin", `/api/admin/posts/${post.id}/review`, {
          method: "POST",
          body: JSON.stringify({
            decision: "approve",
            version: await versionOf(post.id),
          }),
        }),
        { params: Promise.resolve({ postId: post.id }) },
      );

      expect(approved.status).toBe(200);
      const donor = member(user.donor, readText(ids.mDonor), "donor");
      await expect(seenBy("donor", donor, post.id)).resolves.toBe(true);

      await expect(
        seenBy(null, { isAuthenticated: false }, post.id),
      ).resolves.toBe(401);
      await follow("pending");
      await expect(seenBy("donor", donor, post.id)).resolves.toBe(false);
      await follow("approved");

      const staffB: AuthContext = {
        userId: user.staffB,
        email: null,
        tenantId: TB,
        role: "staff",
        memberships: membershipsForRole("staff", TB),
        profileId: user.staffB,
        isAuthenticated: true,
        assignment: {
          userId: user.staffB,
          tenantId: TB,
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
          revision: "1",
          assignmentId: ids.mStaffB,
        },
        assignmentDenial: null,
      };

      await expect(seenBy("staffB", staffB, post.id)).resolves.toBe(false);

      const author = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      await expect(seenBy("missionary", author, post.id)).resolves.toBe(true);
      await revoke(false);

      try {
        await expect(seenBy("missionary", author, post.id)).resolves.toBe(
          false,
        );
      } finally {
        await revoke(true);
      }

      await follow(null);
    });

    it("R1 (round 3): the comments route gives an approved public update's comments, with the commenters' names, to a member of its organization, and the missing post (404) to a member of another organization under their own scope, a non-follower on a partners-only update, and a donor on a waiting and on a withheld update", async () => {
      await follow("approved");

      const nameBefore = (
        await fx.db.query<{ display_name: string | null }>(
          "select display_name from public.profiles where user_id = $1",
          [user.giver],
        )
      ).rows[0]?.display_name;

      await fx.db.query(
        "update public.profiles set display_name = 'Gale Giver' where user_id = $1",
        [user.giver],
      );

      try {
        const create = async (
          visibility: "public" | "partners",
          approve: boolean,
        ) => {
          currentCaller = member(
            user.missionary,
            readText(ids.mMissionary),
            "missionary",
          );

          const created = await submit(
            call("missionary", "/api/posts", {
              method: "POST",
              body: JSON.stringify({
                content: doc(`R1 ${visibility}`),
                visibility,
                status: "published",
              }),
            }),
          );

          const post = {
            id: readText(readColumn(await created.json(), "post", "id")),
          };

          let approvalStatus: number | undefined;

          if (approve) {
            currentCaller = reviewer();

            const approved = await review(
              call("admin", `/api/admin/posts/${post.id}/review`, {
                method: "POST",
                body: JSON.stringify({
                  decision: "approve",
                  version: await versionOf(post.id),
                }),
              }),
              { params: Promise.resolve({ postId: post.id }) },
            );

            approvalStatus = approved.status;
          }

          expect(approvalStatus).toBe(approve ? 200 : undefined);

          const comment = readRowId(
            (
              await fx.db.query(
                "insert into public.post_comments (tenant_id, post_id, user_id, content) values ($1, $2, $3, 'R1') returning id::text as id",
                [TA, post.id, user.giver],
              )
            ).rows[0],
          );

          return { post: post.id, comment };
        };

        const read = async (
          who: keyof typeof token,
          auth: AuthContext,
          post: string,
        ) => {
          currentCaller = auth;

          const response = await readComments(
            call(who, `/api/posts/${post}/comments`),
            { params: Promise.resolve({ postId: post }) },
          );

          return {
            status: response.status,
            body: z
              .looseObject({
                error: z.string().optional(),
                comments: z
                  .array(
                    z.looseObject({
                      id: z.string(),
                      user: z.looseObject({
                        first_name: z.string().nullable(),
                      }),
                    }),
                  )
                  .optional(),
              })
              .parse(await response.json()),
          };
        };

        const missing = { status: 404, body: { error: "Post not found" } };
        const donor = member(user.donor, readText(ids.mDonor), "donor");
        const giver = member(user.giver, readText(ids.mGiver), "donor");

        const staffB: AuthContext = {
          userId: user.staffB,
          email: null,
          tenantId: TB,
          role: "staff",
          memberships: membershipsForRole("staff", TB),
          profileId: user.staffB,
          isAuthenticated: true,
          assignment: {
            userId: user.staffB,
            tenantId: TB,
            membershipRole: "staff",
            staffRole: "development",
            isTenantAdmin: false,
            revision: "1",
            assignmentId: ids.mStaffB,
          },
          assignmentDenial: null,
        };

        const approvedPublic = await create("public", true);
        const approvedPartners = await create("partners", true);
        const waiting = await create("public", false);

        const byMember = await read("donor", donor, approvedPublic.post);
        expect(byMember.status, JSON.stringify(byMember.body)).toBe(200);
        expect(
          byMember.body.comments?.map((c) => [c.id, c.user.first_name]),
        ).toEqual([[approvedPublic.comment, "Gale Giver"]]);
        await expect(
          read("staffB", staffB, approvedPublic.post),
        ).resolves.toEqual(missing);

        expect(
          (
            await read("donor", donor, approvedPartners.post)
          ).body.comments?.map((c) => c.id),
        ).toEqual([approvedPartners.comment]);
        await expect(
          read("giver", giver, approvedPartners.post),
        ).resolves.toEqual(missing);

        expect(
          (await read("admin", reviewer(), waiting.post)).body.comments?.map(
            (c) => c.id,
          ),
        ).toEqual([waiting.comment]);
        await expect(read("donor", donor, waiting.post)).resolves.toEqual(
          missing,
        );

        await fx.db.query(
          "update public.parties set do_not_publish = true where id = $1",
          [ids.pMissionary],
        );

        try {
          expect(
            (
              await fx.db.query(
                "select worker_withheld from public.posts where id = $1",
                [approvedPublic.post],
              )
            ).rows,
          ).toEqual([{ worker_withheld: true }]);
          await expect(
            read("donor", donor, approvedPublic.post),
          ).resolves.toEqual(missing);
        } finally {
          await fx.db.query(
            "update public.parties set do_not_publish = false where id = $1",
            [ids.pMissionary],
          );
        }
      } finally {
        await fx.db.query(
          "update public.profiles set display_name = $2 where user_id = $1",
          [user.giver, nameBefore],
        );
        await follow(null);
      }
    });

    it("C1: an edit goes through the lane on the missionary's own token: refused while their assignment is revoked, writing nothing, and once it is live again it lands with an audit row naming the assignment", async () => {
      currentCaller = member(
        user.missionary,
        readText(ids.mMissionary),
        "missionary",
      );

      const created = await submit(
        call("missionary", "/api/posts", {
          method: "POST",
          body: JSON.stringify({
            title: "Before",
            content: doc("Before"),
            visibility: "public",
            status: "published",
          }),
        }),
      );

      expect(created.status).toBe(201);

      const post = {
        id: readText(readColumn(await created.json(), "post", "id")),
      };

      const change = () =>
        edit(
          call("missionary", `/api/posts/${post.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              title: "After",
              content: doc("After"),
              visibility: "public",
              status: "published",
              post_type: "Update",
              media: [],
            }),
          }),
          { params: Promise.resolve({ postId: post.id }) },
        );

      await revoke(false);

      try {
        expect((await change()).status).toBe(404);
      } finally {
        await revoke(true);
      }

      const before = await fx.db.query(
        "select title from public.posts where id = $1",
        [post.id],
      );

      expect(before.rows).toEqual([{ title: "Before" }]);
      const done = await change();
      expect(done.status, JSON.stringify(await done.clone().json())).toBe(200);

      const after = await fx.db.query(
        "select title from public.posts where id = $1",
        [post.id],
      );

      expect(after.rows).toEqual([{ title: "After" }]);

      const audits = await fx.db.query(
        "select details->>'assignment_id' as assignment from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'ministry_update.submit'",
        [TA, post.id],
      );

      expect(audits.rows).toEqual([
        { assignment: ids.mMissionary },
        { assignment: ids.mMissionary },
      ]);
    });

    it("7a: each comment reader's embed answers the same rows through the composite key as through the single-column key it replaces", async () => {
      const post = readRowId(
        (
          await fx.db.query(
            "insert into public.posts (tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility) values ($1, $3, $2, '7a', 'Body', 'published', 'public') returning id::text as id",
            [TA, user.missionary, ids.mi],
          )
        ).rows[0],
      );

      const comment = readRowId(
        (
          await fx.db.query(
            "insert into public.post_comments (tenant_id, post_id, user_id, content) values ($1, $2, $3, '7a') returning id::text as id",
            [TA, post, user.donor],
          )
        ).rows[0],
      );

      const postB = readRowId(
        (
          await fx.db.query(
            "insert into public.posts (tenant_id, title, content, status, visibility) values ($1, '7a in B', 'Body', 'published', 'public') returning id::text as id",
            [TB],
          )
        ).rows[0],
      );

      const commentB = readRowId(
        (
          await fx.db.query(
            "insert into public.post_comments (tenant_id, post_id, user_id, content) values ($1, $2, $3, '7a in B') returning id::text as id",
            [TB, postB, user.staffB],
          )
        ).rows[0],
      );

      const admin = createClient<Database>(readText(url), readText(service), {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      try {
        type PostKey = "post_id" | "post_comments_same_tenant_post_fkey";

        const listed = (key: PostKey) =>
          admin
            .from("post_comments")
            .select(
              `*, post:posts!${key}!inner(id, content, ministry_assignment_id, tenant_id)`,
            )
            .eq("post.tenant_id", TA)
            .order("created_at", { ascending: false })
            .order("id", { ascending: true });

        const one = (key: PostKey) =>
          admin
            .from("post_comments")
            .select(`*, post:posts!${key}(tenant_id)`)
            .eq("id", comment)
            .single();

        for (const read of [listed, one]) {
          const before = await read("post_id");
          const after = await read("post_comments_same_tenant_post_fkey");
          expect(before.error).toBeNull();
          expect(after.error).toBeNull();
          expect(after.data).toEqual(before.data);
        }

        const listedIds = (
          (await listed("post_comments_same_tenant_post_fkey")).data ?? []
        ).map(readRowId);

        expect(listedIds).toContain(comment);
        expect(listedIds).not.toContain(commentB);
      } finally {
        await fx.db.query(
          "delete from public.post_comments where id = any($1::uuid[])",
          [[comment, commentB]],
        );
        await fx.db.query(
          "delete from public.posts where id = any($1::uuid[])",
          [[post, postB]],
        );
      }
    });

    it("11: a reviewer reads and counts hidden and flagged updates separately from the waiting queue and reads no draft", async () => {
      const inserted = await fx.db.query<{
        id: string;
        status: string;
      }>(
        `insert into public.posts (tenant_id, ministry_assignment_id, author_user_id, title, content, status, visibility)
         values ($1, $3, $2, 'Hidden by a reviewer', 'Body', 'hidden', 'public'),
                ($1, $3, $2, 'Flagged by a reader', 'Body', 'flagged', 'public'),
                ($1, $3, $2, 'Ready for review', 'Body', 'published', 'public'),
                ($1, $3, $2, 'Still a draft', 'Body', 'draft', 'public')
         returning id, status`,
        [TA, user.missionary, ids.mi],
      );

      const id = (status: string) =>
        readRowId(inserted.rows.find((row) => row.status === status));

      const read = async (path: string) => {
        currentCaller = reviewer();
        const response = await moderationFeed(call("admin", path));

        const json = readRow(await response.json());

        expect(response.status, JSON.stringify(json)).toBe(200);

        return {
          seen: (status: string) => postIds(json.posts).includes(id(status)),
          stats: json.stats,
          total: json.total,
        };
      };

      try {
        const all = await read("/api/admin/posts?limit=100");
        expect(["hidden", "flagged", "draft"].map(all.seen)).toEqual([
          true,
          true,
          false,
        ]);

        const stored = await fx.db.query(
          `select count(*) filter (where status = 'hidden')::int as hidden,
                  count(*) filter (where status = 'flagged')::int as flagged
             from public.posts where tenant_id = $1`,
          [TA],
        );

        expect(all.stats).toMatchObject(stored.rows[0]);

        const queue = await read(
          "/api/admin/posts?reviewState=submitted&status=published&limit=100",
        );

        expect(queue.seen("published")).toBe(true);
        expect(queue.seen("hidden")).toBe(false);
        expect(queue.seen("flagged")).toBe(false);
        expect(all.stats).toMatchObject({ waiting: queue.total });

        const filtered = await read(
          "/api/admin/posts?status=hidden,flagged&limit=100",
        );

        expect(["hidden", "flagged", "draft"].map(filtered.seen)).toEqual([
          true,
          true,
          false,
        ]);
      } finally {
        await fx.db.query("delete from public.posts where id = any($1)", [
          inserted.rows.map((row) => row.id),
        ]);
      }
    });
  },
);
