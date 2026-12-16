import type { Database } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  anon,
  database,
  identityKeysFixture,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import { GET as getDonations } from "../../../../packages/api/src/donations";
import { loadAnnualActivity } from "../../../../packages/api/src/donor-portal/annual-activity";
import { getDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/service";
import { GET as getComments } from "../../../../packages/api/src/posts/comments";
import { GET as getFeed } from "../../../../packages/api/src/posts/index";
import { postAuthorName } from "../../../../packages/database/hooks/donor-feed-posts";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import type { AuthContext } from "../../../../packages/auth/context";
import type * as AuthModule from "../../../../packages/auth/context";
import {
  fixtureSetting,
  readResponseRows,
  readResponse,
  readResponseText,
} from "./harness";

const s = vi.hoisted((): { auth: AuthModule.AuthContext | null } => ({
  auth: null,
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));

vi.mock("@asym/database/supabase/admin", () => {
  let client: ReturnType<typeof createClient> | undefined;

  return {
    getAdminClient: () => {
      client ??= createClient(
        process.env.WP5_IDENTITY_IT_URL ?? "http://127.0.0.1:1",
        process.env.WP5_IDENTITY_IT_SERVICE_KEY ?? "no-key",
        { auth: { persistSession: false, autoRefreshToken: false } },
      );

      return { client, error: null };
    },
  };
});

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));

const FORBIDDEN =
  /Legal Rowan|Profile Rowan|Party Rowan|Party Xu|Profile Vale|Profile Xu|Profile Yew|Profile Zed|Profile Gone|Profile Orphan|Profile Fern|Profile Reed|Profile Fen|Profile Briar|Profile Moss|Profile Hazel|Party Hazel|Profile Fenn|Profile Linden/;

const PRIVATE_WORKER_COLUMNS = [
  "phone",
  "birth_date",
  "location",
  "region",
  "timezone",
  "social_links",
  "health_status",
  "health_signals",
  "last_check_in",
  "manual_attention",
  "party_id",
  "profile_id",
  "legal_entity_id",
  "import_batch_id",
  "tagline",
];

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "AL-2678 identity keys through PostgREST with real tokens",
  () => {
    const fx = identityKeysFixture();
    const { TA, ids, user, token, worker, api, as, body } = fx;

    describe("AL-2678 r1: a worker's name outside Mission Control (plan :1003)", () => {
      const publicEnvR1 = {
        url: process.env.NEXT_PUBLIC_SUPABASE_URL,
        key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      };

      const serviceClient = () =>
        createClient(fixtureSetting(url), fixtureSetting(service), {
          auth: { persistSession: false, autoRefreshToken: false },
        });

      const asDonor = (): AuthContext => ({
        userId: user.giver,
        email: null,
        tenantId: TA,
        role: "donor",
        memberships: membershipsForRole("donor", TA),
        profileId: user.giver,
        isAuthenticated: true,
        assignment: {
          assignmentId: ids.mGiver,
          userId: user.giver,
          tenantId: TA,
          revision: "1",
          membershipRole: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
      });

      async function prepareWorkerNames() {
        process.env.NEXT_PUBLIC_SUPABASE_URL = url;
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;

        const restricted = await as(
          "admin",
          "rest/v1/rpc/set_worker_identity",
          {
            body: {
              p_tenant_id: TA,
              p_party_id: ids.pW,
              p_legal_name: "Legal Rowan",
              p_real_country: null,
              p_precise_location: null,
              p_display_name: null,
              p_security_level: "restricted",
              p_public_alias: "Cedar",
              p_reason: "Field security",
            },
          },
        );

        expect(restricted.status, JSON.stringify(await body(restricted))).toBe(
          200,
        );
        await fx.db.query("begin");

        try {
          await fx.db.query(
            "alter table public.parties disable trigger parties_alias_check",
          );
          await fx.db.query(
            "update public.parties set security_level = 'restricted', security_level_source = 'manual' where id = $1",
            [ids.pX],
          );
          await fx.db.query(
            "alter table public.parties enable trigger parties_alias_check",
          );
          await fx.db.query("commit");
        } catch (error) {
          await fx.db.query("rollback");
          throw error;
        }
      }

      beforeAll(prepareWorkerNames);

      afterAll(() => {
        process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnvR1.url;
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnvR1.key;
      });

      it("with the service key the computed columns give the alias for a restricted worker, the Party name for an unrestricted one and null for a restricted worker without an alias; a post's author the same; no body holds a forbidden name", async () => {
        const workers = await api(
          `rest/v1/missionaries?select=id,worker_public_name&id=in.(${ids.mW},${ids.mV},${ids.mX})`,
          { key: service, bearer: service },
        );

        const workerRows = readResponseRows(await body(workers));
        expect(workers.status, JSON.stringify(workerRows)).toBe(200);
        expect(
          Object.fromEntries(
            workerRows.map((r) => [
              readResponseText(r, "id"),
              r.worker_public_name,
            ]),
          ),
        ).toEqual({
          [ids.mW]: "Cedar",
          [ids.mV]: "Party Vale",
          [ids.mX]: null,
        });

        const posts = await api(
          `rest/v1/posts?select=id,post_author_public_name&id=in.(${ids.postW},${ids.postX})`,
          { key: service, bearer: service },
        );

        const postRows = readResponseRows(await body(posts));
        expect(posts.status, JSON.stringify(postRows)).toBe(200);
        expect(
          Object.fromEntries(
            postRows.map((r) => [
              readResponseText(r, "id"),
              r.post_author_public_name,
            ]),
          ),
        ).toEqual({ [ids.postW]: "Cedar", [ids.postX]: null });
        expect(JSON.stringify([workerRows, postRows])).not.toMatch(FORBIDDEN);
      });

      it("anonymous, a donor and a staff member reach neither computed column nor its function: as a column, and over rpc with valid row arguments that the service key's call binds and answers (B4), each is refused 42501, and no name comes back (AL-2680 fix round S5: anon reads only the posts columns that existed before review, so the column over the whole row is refused at the table)", async () => {
        const rpcCalls = () =>
          [
            ["worker_public_name", { p_worker: { id: ids.mW, tenant_id: TA } }],
            [
              "post_author_public_name",
              {
                p_post: {
                  id: ids.postW,
                  tenant_id: TA,
                  missionary_id: worker.W,
                  ministry_assignment_id: ids.mW,
                },
              },
            ],
          ] as const;

        for (const [fn, args] of rpcCalls()) {
          const served = await api(`rest/v1/rpc/${fn}`, {
            key: service,
            bearer: service,
            body: args,
          });

          expect(
            [served.status, await body(served)],
            `service key rpc ${fn} binds the row argument`,
          ).toEqual([200, "Cedar"]);
        }

        const callers: [
          string,
          (path: string, init?: { body?: unknown }) => Promise<Response>,
        ][] = [
          ["anon", (path, init = {}) => api(path, init)],
          ["donor", (path, init = {}) => as("giver", path, init)],
          ["staff", (path, init = {}) => as("admin", path, init)],
        ];

        for (const [label, call] of callers) {
          const workers = await call(
            `rest/v1/missionaries?select=id,worker_public_name&id=eq.${ids.mW}`,
          );

          const refused = readResponse(await body(workers));
          expect(workers.status, `${label} missionaries`).toBe(
            label === "anon" ? 401 : 403,
          );
          expect(
            [refused.code, refused.message],
            `${label} missionaries`,
          ).toEqual(["42501", "permission denied for table missionaries"]);

          const posts = await call(
            `rest/v1/posts?select=id,post_author_public_name&id=eq.${ids.postW}`,
          );

          const postBody = readResponse(await body(posts));
          expect(
            posts.status,
            `${label} posts ${JSON.stringify(postBody)}`,
          ).toBe(label === "anon" ? 401 : 403);
          expect([postBody.code, postBody.message], `${label} posts`).toEqual([
            "42501",
            label === "anon"
              ? "permission denied for table posts"
              : "permission denied for function post_author_public_name",
          ]);

          for (const [fn, args] of rpcCalls()) {
            const rpc = await call(`rest/v1/rpc/${fn}`, { body: args });
            const rpcBody = readResponse(await body(rpc));
            expect(rpc.status, `${label} rpc ${fn}`).toBe(
              label === "anon" ? 401 : 403,
            );
            expect(
              [rpcBody.code, rpcBody.message],
              `${label} rpc ${fn}`,
            ).toEqual(["42501", `permission denied for function ${fn}`]);
          }

          expect(JSON.stringify([refused, postBody])).not.toMatch(FORBIDDEN);
        }
      });

      it("the donor portal's own code names W by the alias and V by the Party name on gifts, recurring gifts, a receipt's gift and a statement's gifts, and a gift to X as Missionary support; no response holds a forbidden name", async () => {
        const giverClient = createClient<Database>(
          fixtureSetting(url),
          fixtureSetting(anon),
          {
            auth: { persistSession: false, autoRefreshToken: false },
            global: {
              headers: {
                Authorization: `Bearer ${token.giver}`,
                "x-asym-tenant": TA,
                "x-asym-assignment": ids.mGiver,
              },
            },
          },
        );

        const snapshot = await getDonorPortalSnapshot({
          sessionClient: giverClient,
          profileId: user.giver,
          tenantId: TA,
        });

        expect(
          snapshot.donations.map((g) => [
            g.id,
            g.designation.name,
            g.missionary?.name,
          ]),
        ).toEqual([
          [ids.gW, "Cedar", "Cedar"],
          [ids.gV, "Party Vale", "Party Vale"],
          [ids.gX, "Missionary support", "Missionary support"],
        ]);
        expect(
          Object.fromEntries(
            snapshot.recurringGifts.map((g) => [
              g.id,
              [g.designation.name, g.missionary?.name],
            ]),
          ),
        ).toEqual({
          [ids.plW]: ["Cedar", "Cedar"],
          [ids.plV]: ["Party Vale", "Party Vale"],
        });

        const statement = await loadAnnualActivity(
          giverClient,
          new Date().getUTCFullYear(),
        );

        expect(
          statement.gifts.map(({ id, designation }) => [id, designation]),
        ).toEqual([
          [ids.gV, "Party Vale"],
          [ids.gW, "Cedar"],
        ]);
        expect(JSON.stringify([snapshot, statement])).not.toMatch(FORBIDDEN);
      });

      it("the computed author names render as Cedar and Missionary for W and X, the donor feed omits both, and only V has a profile on the gift list (AL-2678, D-18)", async () => {
        const client = serviceClient();

        const computed = await client
          .from("posts")
          .select("id, post_author_public_name, post_author_photo")
          .in("id", [ids.postW, ids.postX]);

        expect(computed.error).toBeNull();
        expect(
          Object.fromEntries(
            (computed.data ?? []).map((post) => [
              post.id,
              postAuthorName(post),
            ]),
          ),
        ).toEqual({ [ids.postW]: "Cedar", [ids.postX]: "Missionary" });

        for (const post of computed.data ?? []) {
          expect(post.post_author_photo).toBeNull();
        }

        const feed = await as("giver", "rest/v1/rpc/feed_post_authors", {
          body: { p_post_ids: [ids.postW, ids.postX] },
        });

        expect(feed.status).toBe(200);
        await expect(body(feed)).resolves.toEqual([]);

        s.auth = asDonor();

        const rest = await getDonations(
          new NextRequest("http://localhost/api/donations", {
            method: "GET",
            headers: { authorization: `Bearer ${token.giver}` },
          }),
        );

        const restBody = readResponse(await rest.json());

        expect(rest.status, JSON.stringify(restBody)).toBe(200);

        const byGift = Object.fromEntries(
          readResponseRows(restBody.donations ?? []).map((d) => [
            readResponseText(d, "id"),
            readResponse(d.missionary),
          ]),
        );

        expect(byGift[ids.gW]?.worker_public_name).toBe("Cedar");
        expect(byGift[ids.gV]?.worker_public_name).toBe("Party Vale");
        expect(byGift[ids.gX]?.worker_public_name).toBeNull();
        expect(byGift[ids.gW]?.profile).toBeNull();
        expect(byGift[ids.gX]?.profile).toBeNull();

        for (const [gift, missionary] of Object.entries(byGift)) {
          const expectedKeys =
            gift === ids.gW || gift === ids.gX ? [] : ["avatar_url", "id"];

          expect(Object.keys(missionary.profile ?? {}).sort(), gift).toEqual(
            expectedKeys,
          );
        }

        expect(JSON.stringify([computed.data, restBody])).not.toMatch(
          FORBIDDEN,
        );
      });

      it("a donor's GET /api/donations carries none of a restricted worker's private columns (Q4)", async () => {
        s.auth = asDonor();

        const rest = await getDonations(
          new NextRequest("http://localhost/api/donations", {
            method: "GET",
            headers: { authorization: `Bearer ${token.giver}` },
          }),
        );

        const restBody = readResponse(await rest.json());

        expect(rest.status, JSON.stringify(restBody)).toBe(200);

        const gifts = readResponseRows(restBody.donations ?? []);

        const restrictedWorker = readResponse(
          readResponse(gifts.find((d) => d.id === ids.gW)).missionary,
        );

        expect(restrictedWorker.worker_public_name).toBe("Cedar");

        for (const d of gifts) {
          expect(
            PRIVATE_WORKER_COLUMNS.filter(
              (c) => c in readResponse(d.missionary),
            ),
            readResponseText(d, "id"),
          ).toEqual([]);
        }

        expect(JSON.stringify(restBody)).not.toMatch(
          /\+15555550101|1981-02-02|Another place/,
        );
      });

      it("F8: D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, and with it the GraphQL missionary read that named a worker with no profile", () =>
        expect(
          existsSync(
            new URL("../../../../packages/graphql/handler.ts", import.meta.url),
          ),
        ).toBe(false));

      describe("AL-2678 r2a: commenters, an added comment's author, a stored receipt and the feed name a worker by the projection at the next request (gates a, b; D-18, AL-2678 r2b1 Q6: V's alias is cleared on the owner connection, because the service key may no longer write public_alias)", () => {
        const postV = randomUUID();
        const wMembership = randomUUID();
        const commentBy = new Map<string, string>();
        const giverAvatar = `https://example.test/${randomUUID()}.png`;

        const publicEnv = {
          url: process.env.NEXT_PUBLIC_SUPABASE_URL,
          key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
        };

        const asMember = (
          who: string,
          assignmentId: string,
          role: "donor" | "missionary",
        ): AuthContext =>
          ({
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
            },
          }) as AuthContext;

        const restrictV = async () => {
          const restricted = await as(
            "admin",
            "rest/v1/rpc/restrict_worker_publication",
            {
              body: {
                p_tenant_id: TA,
                p_party_id: ids.pV,
                p_security_level: "restricted",
                p_public_alias: "Birch",
                p_do_not_publish: null,
                p_reason: "r2a: the next request",
              },
            },
          );

          expect(
            restricted.status,
            JSON.stringify(await body(restricted)),
          ).toBe(200);
        };

        const restoreV = async () => {
          const lifted = await as(
            "admin",
            "rest/v1/rpc/lift_worker_restriction",
            {
              body: {
                p_tenant_id: TA,
                p_party_id: ids.pV,
                p_security_level: "standard",
                p_clear_do_not_publish: false,
                p_reason: "r2a: restore",
              },
            },
          );

          expect(lifted.status, JSON.stringify(await body(lifted))).toBe(200);

          const cleared = await fx.db.query(
            "update public.parties set public_alias = null where id = $1",
            [ids.pV],
          );

          expect(cleared.rowCount).toBe(1);
        };

        beforeAll(async () => {
          process.env.NEXT_PUBLIC_SUPABASE_URL = url;
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
          const db = fx.db;
          await db.query("begin");

          try {
            await db.query(
              "update public.profiles set display_name = 'Profile Xu', full_name = 'Profile Xu', first_name = 'Profile', last_name = 'Xu' where id = $1",
              [worker.X],
            );
            await db.query(
              "update public.profiles set display_name = 'Donor Dee', full_name = 'Donor Dee', first_name = 'Donor', last_name = 'Dee' where id = $1",
              [user.giver],
            );
            await db.query(
              "update public.profiles set avatar_url = case when id = $1 then $2 else 'https://example.test/' || gen_random_uuid() || '.png' end where id = any($3::uuid[])",
              [
                user.giver,
                giverAvatar,
                [...Object.values(worker), ...Object.values(user)],
              ],
            );
            await db.query(
              "insert into authz.memberships (id, user_id, tenant_id, role) values ($1, $2, $3, 'missionary')",
              [wMembership, worker.W, TA],
            );
            await db.query(
              "insert into public.posts (id, tenant_id, ministry_assignment_id, content, visibility, status) values ($1, $2, $3, 'From V', 'public', 'published')",
              [postV, TA, ids.mV],
            );
            await db.query(
              "update public.posts set review_state = 'approved' where id = $1",
              [postV],
            );

            for (const who of [worker.W, worker.V, worker.X, user.giver]) {
              const comment = randomUUID();
              commentBy.set(comment, who);
              await db.query(
                "insert into public.post_comments (id, post_id, user_id, content) values ($1, $2, $3, 'r2a')",
                [comment, postV, who],
              );
            }

            await db.query("commit");
          } catch (error) {
            await db.query("rollback");
            throw error;
          }
        });

        afterAll(() => {
          process.env.NEXT_PUBLIC_SUPABASE_URL = publicEnv.url;
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = publicEnv.key;
        });

        it("r2a test 2, amended by AL-2671 (a member reads commenters by name, with independent avatar filenames and no login ids): a post's commenters through rpc/post_comments_for_reader with a donor's token and through the comments route's own code: W as Cedar with no photo, V as Party Vale with no photo, X nameless with no photo, D as Donor Dee with the photo; no body holds a forbidden name or a commenter's login id", async () => {
          const rpc = await as(
            "giver",
            "rest/v1/rpc/post_comments_for_reader",
            { body: { p_post_id: postV } },
          );

          const rows = readResponseRows(await body(rpc));

          expect(rpc.status, JSON.stringify(rows)).toBe(200);
          expect(
            Object.fromEntries(
              rows.map((r) => [
                commentBy.get(readResponseText(r, "id")),
                [r.author_name, r.author_avatar_url],
              ]),
            ),
          ).toEqual({
            [worker.W]: ["Cedar", null],
            [worker.V]: ["Party Vale", null],
            [worker.X]: [null, null],
            [user.giver]: ["Donor Dee", giverAvatar],
          });

          s.auth = asMember(user.giver, ids.mGiver, "donor");

          const route = await getComments(
            new NextRequest(`http://localhost/api/posts/${postV}/comments`, {
              headers: { authorization: `Bearer ${token.giver}` },
            }),
            { params: Promise.resolve({ postId: postV }) },
          );

          const routeBody = readResponse(await route.json());

          expect(route.status, JSON.stringify(routeBody)).toBe(200);
          expect(
            Object.fromEntries(
              readResponseRows(routeBody.comments ?? []).map((c) => {
                const author = readResponse(c.user);

                return [
                  commentBy.get(readResponseText(c, "id")),
                  [author.first_name, author.avatar_url],
                ];
              }),
            ),
          ).toEqual({
            [worker.W]: ["Cedar", null],
            [worker.V]: ["Party Vale", null],
            [worker.X]: ["", null],
            [user.giver]: ["Donor Dee", giverAvatar],
          });
          expect(JSON.stringify([rows, routeBody])).not.toMatch(FORBIDDEN);

          for (const who of commentBy.values()) {
            expect(
              JSON.stringify([rows, routeBody]),
              "a member's read carries no commenter's login id",
            ).not.toContain(who);
          }
        });

        it("r2a test 3: D-18, AL-2677 WP4b PR 9: D-07 retires the donor GraphQL endpoint, and with it GraphQL addComment, whose returned author this test read", () =>
          expect(
            existsSync(
              new URL(
                "../../../../packages/graphql/handler.ts",
                import.meta.url,
              ),
            ),
          ).toBe(false));

        it("r2a test 6, guard (\"use cache\" is inert under vitest, so this passes on the base; rule 2 of the contract is the red), amended by WP7 pull request 1 (AL-2680): the feed's GET, on the donor's own token, names V Party Vale and leaves out the restricted W and X, and after V is restricted through the Data API, with no handler and no revalidateTag, the next GET leaves V's update out too", async () => {
          s.auth = asMember(user.giver, ids.mGiver, "donor");

          const feed = async () => {
            const response = await getFeed(
              new NextRequest("http://localhost/api/posts?limit=100", {
                headers: { authorization: `Bearer ${token.giver}` },
              }),
            );

            const json = readResponse(await response.json());

            expect(response.status, JSON.stringify(json)).toBe(200);

            return Object.fromEntries(
              readResponseRows(json.posts ?? []).flatMap((p) => {
                const postId = readResponseText(p, "id");

                return postId === ids.postW ||
                  postId === ids.postX ||
                  postId === postV
                  ? [[postId, p.post_author_public_name]]
                  : [];
              }),
            );
          };

          await expect(feed()).resolves.toEqual({ [postV]: "Party Vale" });
          await restrictV();

          try {
            await expect(feed()).resolves.toEqual({});
          } finally {
            await restoreV();
          }
        });
      });
    });
  },
);
