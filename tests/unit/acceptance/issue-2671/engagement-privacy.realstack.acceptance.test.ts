import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { pgError } from "../issue-2680/harness";
import { fixtureSessionId } from "../shared/provider-session";

const REACTIONS = ["post_likes", "post_prayers", "post_fires"] as const;

type Who = "D1" | "D2" | "W1" | "W2" | "S" | "SB";

const PEOPLE: Record<
  Who,
  { org: "A" | "B"; role: "donor" | "missionary" | "staff"; name: string }
> = {
  D1: { org: "A", role: "donor", name: "Dee One" },
  D2: { org: "A", role: "donor", name: "Dee Two" },
  W1: { org: "A", role: "missionary", name: "Wren One" },
  W2: { org: "A", role: "missionary", name: "Wren Two" },
  S: { org: "A", role: "staff", name: "Sam Staff" },
  SB: { org: "B", role: "staff", name: "Bo Staff" },
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the engagement privacy database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: a member learns no other member's reactions and no commenter's login id; reactions are read by their owner, the organization's staff and the update's worker",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    type World = {
      org: Record<"A" | "B", string>;
      user: Record<Who, string>;
      assignment: Record<Who, string>;
      post: Record<"P1" | "P2", string>;
    };

    async function inWorld(body: (w: World) => Promise<void>) {
      await db.query("begin");

      try {
        const org = { A: randomUUID(), B: randomUUID() };

        for (const tenant of Object.values(org)) {
          await db.query(
            "insert into public.tenants (id, name, slug) values ($1::uuid, 'Engagement probe', 'engagement-probe-' || $1::text)",
            [tenant],
          );
        }

        const user = {
          D1: randomUUID(),
          D2: randomUUID(),
          W1: randomUUID(),
          W2: randomUUID(),
          S: randomUUID(),
          SB: randomUUID(),
        } satisfies Record<Who, string>;

        const enrol = async (who: Who) => {
          const person = PEOPLE[who];
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, $1::text || '@example.test', now())",
            [user[who]],
          );
          await db.query(
            "update public.profiles set display_name = $2 where user_id = $1",
            [user[who], person.name],
          );
          await db.query("delete from authz.memberships where user_id = $1", [
            user[who],
          ]);

          const membership = await db.query(
            "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_active) values ($1, $2, $3, $4, true) returning id",
            [
              user[who],
              org[person.org],
              person.role,
              person.role === "staff" ? "finance" : null,
            ],
          );

          return readText(readColumn(membership.rows[0], "id"));
        };

        const assignment = {
          D1: await enrol("D1"),
          D2: await enrol("D2"),
          W1: await enrol("W1"),
          W2: await enrol("W2"),
          S: await enrol("S"),
          SB: await enrol("SB"),
        } satisfies Record<Who, string>;

        const post = { P1: randomUUID(), P2: randomUUID() };
        await db.query("set local session_replication_role = replica");

        for (const [key, author] of [
          ["P1", "W1"],
          ["P2", "W2"],
        ] as const) {
          await db.query(
            `insert into public.posts (id, tenant_id, content, status, visibility, review_state, worker_withheld, author_user_id,
                                       like_count, prayer_count, fires_count, comment_count)
             values ($1, $2, 'engagement probe', 'published', 'public', 'approved', false, $3, $4, $5, $6, $7)`,
            key === "P1"
              ? [post.P1, org.A, user[author], 2, 2, 1, 2]
              : [post.P2, org.A, user[author], 1, 1, 1, 0],
          );
        }

        for (const [table, who, key] of [
          ["post_likes", "D1", "P1"],
          ["post_likes", "D2", "P1"],
          ["post_likes", "D2", "P2"],
          ["post_prayers", "D1", "P1"],
          ["post_prayers", "D2", "P1"],
          ["post_prayers", "D1", "P2"],
          ["post_fires", "D2", "P1"],
          ["post_fires", "D1", "P2"],
        ] as const) {
          await db.query(
            `insert into public.${table} (tenant_id, post_id, user_id) values ($1, $2, $3)`,
            [org.A, post[key], user[who]],
          );
        }

        await db.query(
          "insert into public.post_comments (tenant_id, post_id, user_id, content, created_at) values ($1, $2, $3, 'from d1', now() - interval '2 minutes'), ($1, $2, $4, 'from d2', now() - interval '1 minute')",
          [org.A, post.P1, user.D1, user.D2],
        );
        await db.query("set local session_replication_role = origin");
        await body({ org, user, assignment, post });
      } finally {
        await db.query("rollback");
      }
    }

    async function as<T>(
      w: World,
      who: Who,
      body: () => Promise<T>,
    ): Promise<{ value: T | null; code: string | null }> {
      const tenant = w.org[PEOPLE[who].org];

      const session = await fixtureSessionId(
        db,
        "authenticated",
        w.user[who],
        tenant,
      );

      await db.query("savepoint signed_in");
      await db.query(
        "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
        [
          JSON.stringify({
            sub: w.user[who],
            role: "authenticated",
            session_id: session,
          }),
          JSON.stringify({
            "x-asym-tenant": tenant,
            "x-asym-assignment": w.assignment[who],
          }),
        ],
      );
      await db.query("set local role authenticated");

      try {
        const value = await body();
        await db.query("reset role");
        await db.query("release savepoint signed_in");

        return { value, code: null };
      } catch (error) {
        await db.query("rollback to savepoint signed_in");

        return { value: null, code: pgError(error).code ?? "?" };
      }
    }

    const reactionsOn = (w: World, table: string, keys: ("P1" | "P2")[]) =>
      db
        .query(
          `select post_id::text, user_id::text from public.${table} where post_id = any($1::uuid[]) order by post_id, user_id`,
          [keys.map((k) => w.post[k])],
        )
        .then((r) =>
          readRows(r.rows).map((row) => ({
            post_id: readText(row.post_id),
            user_id: readText(row.user_id),
          })),
        );

    const seeded = (w: World, table: string, keys: ("P1" | "P2")[]) =>
      reactionsOn(w, table, keys);

    it.each(REACTIONS)(
      "%s: a donor reads the donor's own reactions and none of another donor's on the same update, and the read succeeds",
      (table) =>
        inWorld(async (w) => {
          const all = await seeded(w, table, ["P1", "P2"]);

          const seen = await as(w, "D1", () =>
            reactionsOn(w, table, ["P1", "P2"]),
          );

          expect(seen).toEqual({
            value: all.filter((r) => r.user_id === w.user.D1),
            code: null,
          });
        }),
    );

    it.each(REACTIONS)(
      "%s: the update's worker reads every reaction on the worker's own update and none on another worker's",
      (table) =>
        inWorld(async (w) => {
          const onP1 = await seeded(w, table, ["P1"]);
          await expect(
            as(w, "W1", () => reactionsOn(w, table, ["P1", "P2"])),
          ).resolves.toEqual({ value: onP1, code: null });
        }),
    );

    it.each(REACTIONS)(
      "%s: staff of the organization read every reaction, and staff of another organization read none",
      (table) =>
        inWorld(async (w) => {
          const all = await seeded(w, table, ["P1", "P2"]);
          await expect(
            as(w, "S", () => reactionsOn(w, table, ["P1", "P2"])),
          ).resolves.toEqual({ value: all, code: null });
          await expect(
            as(w, "SB", () => reactionsOn(w, table, ["P1", "P2"])),
          ).resolves.toEqual({ value: [], code: null });
        }),
    );

    it("get_user_post_interactions answers a donor for the donor alone, and nothing when asked about another member", () =>
      inWorld(async (w) => {
        const call = (subject: Who) =>
          db
            .query(
              "select post_id::text, user_liked, user_prayed, user_fired from public.get_user_post_interactions($1, $2::uuid[]) order by post_id",
              [w.user[subject], [w.post.P1, w.post.P2]],
            )
            .then((r) => readRows(r.rows));

        await expect(as(w, "D1", () => call("D1"))).resolves.toEqual({
          value: [
            {
              post_id: w.post.P1,
              user_liked: true,
              user_prayed: true,
              user_fired: false,
            },
            {
              post_id: w.post.P2,
              user_liked: false,
              user_prayed: true,
              user_fired: true,
            },
          ].sort((a, b) => a.post_id.localeCompare(b.post_id)),
          code: null,
        });
        await expect(as(w, "D1", () => call("D2"))).resolves.toEqual({
          value: [],
          code: null,
        });
      }));

    it("a member who may read an update reads its comments, each with its author's display name and no login id", () =>
      inWorld(async (w) => {
        for (const who of ["D1", "W1"] as const) {
          const comments = await as(w, who, () =>
            db
              .query("select * from public.post_comments_for_reader($1)", [
                w.post.P1,
              ])
              .then((r) => readRows(r.rows)),
          );

          expect(comments.code, who).toBeNull();
          assert.isNotNull(comments.value);
          expect(
            comments.value.map((row) => Object.keys(row).sort()),
            who,
          ).toEqual(
            Array.from({ length: 2 }, () =>
              [
                "author_avatar_url",
                "author_name",
                "content",
                "created_at",
                "id",
                "parent_id",
                "post_id",
                "updated_at",
              ].sort(),
            ),
          );
          expect(
            comments.value.map((row) => [row.content, row.author_name]),
            who,
          ).toEqual([
            ["from d1", "Dee One"],
            ["from d2", "Dee Two"],
          ]);
        }
      }));

    it("orders tied comment times by ID and puts undated comments last", () =>
      inWorld(async (w) => {
        const [earlier, later] = [randomUUID(), randomUUID()].sort();
        await db.query(
          `insert into public.post_comments (id, tenant_id, post_id, user_id, content, created_at)
           values ($1, $2, $3, $4, 'undated', null),
                  ($5, $2, $3, $4, 'second tie', now()),
                  ($6, $2, $3, $4, 'first tie', now())`,
          [randomUUID(), w.org.A, w.post.P1, w.user.D1, later, earlier],
        );

        const result = await as(w, "W1", () =>
          db
            .query(
              "select content, created_at from public.post_comments_for_reader($1)",
              [w.post.P1],
            )
            .then((r) => readRows(r.rows)),
        );

        expect(result.code).toBeNull();
        assert.isNotNull(result.value);
        expect(result.value.map((row) => row.content)).toEqual([
          "from d1",
          "from d2",
          "first tie",
          "second tie",
          "undated",
        ]);
        expect(result.value.at(-1)?.created_at).toBeNull();
      }));

    it("no comment row or commenter row a donor or worker receives carries another member's login id", () =>
      inWorld(async (w) => {
        for (const who of ["D1", "W1"] as const) {
          const logins = await as(w, who, async () => [
            ...readRows(
              (
                await db.query(
                  "select user_id::text as id from public.post_comments where post_id = $1",
                  [w.post.P1],
                )
              ).rows,
            ),
            ...readRows(
              (
                await db.query(
                  "select user_id::text as id from public.post_comment_authors($1)",
                  [w.post.P1],
                )
              ).rows,
            ),
          ]);

          expect(logins.code, who).toBeNull();
          assert.isNotNull(logins.value);
          expect(
            logins.value.filter((row) => row.id !== w.user[who]),
            who,
          ).toEqual([]);
        }
      }));

    it("staff of the organization still read the comments with their authors' login ids, for moderation", () =>
      inWorld(async (w) => {
        await expect(
          as(w, "S", () =>
            db
              .query(
                "select user_id::text from public.post_comments where post_id = $1 order by created_at",
                [w.post.P1],
              )
              .then((r) => readRows(r.rows).map((row) => row.user_id)),
          ),
        ).resolves.toEqual({ value: [w.user.D1, w.user.D2], code: null });
      }));

    it("the counts each screen shows are the update's counters, the same for every caller", () =>
      inWorld(async (w) => {
        for (const who of ["D1", "D2", "W1", "W2", "S"] as const) {
          await expect(
            as(w, who, () =>
              db
                .query(
                  "select like_count, prayer_count, fires_count, comment_count from public.posts where id = $1",
                  [w.post.P1],
                )
                .then((r) => readRows(r.rows)),
            ),
            who,
          ).resolves.toEqual({
            value: [
              {
                like_count: 2,
                prayer_count: 2,
                fires_count: 1,
                comment_count: 2,
              },
            ],
            code: null,
          });
        }
      }));
  },
);
