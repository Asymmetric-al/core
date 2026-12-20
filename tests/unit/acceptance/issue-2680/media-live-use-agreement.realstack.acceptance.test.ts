import type { UUID } from "node:crypto";
import { z } from "zod";
import {
  readBoolean,
  readColumn,
  readText,
} from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
  lit,
  who,
} from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { insertSameDocumentRelease } from "./same-document-release";
import { claimSql } from "../issue-2676/site-fixture";

import type { Ids, Who } from "./harness";
import type { AdmissionIds } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

type PostState = {
  worker: "mA" | "m2";
  status: "published" | "hidden";
  visibility: "public" | "partners_only";
  review: "submitted" | "approved" | "rejected" | "withdrawn";
  withheld: boolean;
  version: number;
  useVersion: number;
};

const POST_KEYS = [
  "postPublic",
  "postPartners",
  "postPartnersOfSecondWorker",
  "postSubmitted",
  "postRejected",
  "postWithdrawn",
  "postHidden",
  "postWithheld",
  "postOlderVersion",
] as const;

type PostKey = (typeof POST_KEYS)[number];

const POSTS = {
  postPublic: {
    worker: "mA",
    status: "published",
    visibility: "public",
    review: "approved",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postPartners: {
    worker: "mA",
    status: "published",
    visibility: "partners_only",
    review: "approved",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postPartnersOfSecondWorker: {
    worker: "m2",
    status: "published",
    visibility: "partners_only",
    review: "approved",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postSubmitted: {
    worker: "mA",
    status: "published",
    visibility: "public",
    review: "submitted",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postRejected: {
    worker: "mA",
    status: "published",
    visibility: "partners_only",
    review: "rejected",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postWithdrawn: {
    worker: "mA",
    status: "published",
    visibility: "public",
    review: "withdrawn",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postHidden: {
    worker: "mA",
    status: "hidden",
    visibility: "partners_only",
    review: "approved",
    withheld: false,
    version: 1,
    useVersion: 1,
  },
  postWithheld: {
    worker: "mA",
    status: "published",
    visibility: "partners_only",
    review: "approved",
    withheld: true,
    version: 1,
    useVersion: 1,
  },
  postOlderVersion: {
    worker: "mA",
    status: "published",
    visibility: "public",
    review: "approved",
    withheld: false,
    version: 2,
    useVersion: 1,
  },
} as const satisfies Record<PostKey, PostState>;

const RELEASES = [
  "releaseLive",
  "releaseSupersededBySamePage",
  "releaseWithdrawn",
] as const;

const PROFILES = [
  "profileApproved",
  "profileSafetyWithdrawn",
  "profileWithdrawn",
] as const;

type UseKey = PostKey | (typeof RELEASES)[number] | (typeof PROFILES)[number];

function isUuid(value: string): value is UUID {
  return z.uuid().safeParse(value).success;
}

function readUuid(value: string | undefined) {
  if (value === undefined || !isUuid(value)) {
    throw new TypeError("Expected a publisher UUID");
  }

  return value;
}

function isPostKey(key: string): key is PostKey {
  return Object.hasOwn(POSTS, key);
}

const ALL_KEYS: UseKey[] = [...RELEASES, ...POST_KEYS, ...PROFILES];

const readable = (post: PostState) =>
  post.review === "approved" && post.status === "published" && !post.withheld;

describe.skipIf(!ADMIN_URL)(
  "AL-2680 sections 6.6 and 6.7: the three live-use predicates and the two partners-only rules agree over one set of uses (real stack, each called as production calls it)",
  { timeout: 180_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const queryAs = asRole(db, id);
    const site = randomUUID();
    const host = `agree.${id.TA}.example.org`;

    const asset = Object.fromEntries(
      ALL_KEYS.map((key) => [key, randomUUID()]),
    );

    const post = Object.fromEntries(
      POST_KEYS.map((key) => [key, randomUUID()]),
    );

    const webStudioEditor = who(id, "U_finance", "m_finance", "TA");
    const reviewer = who(id, "UST", "mST", "TA");

    const replica = async (sql: string, params: unknown[] = []) => {
      await db.query("set local session_replication_role = replica");
      await db.query(sql, params);
      await db.query("set local session_replication_role = origin");
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "update public.profiles set display_name = 'Fixture Donor' where user_id = $1",
        [id.UDA],
      );
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status)
         values ($1, $2, 'Agreement Site', false, 'active')`,
        [site, id.TA],
      );
      await db.query(claimSql({ host, tenant: id.TA, site }));
      await replica(
        `update public.parties
            set security_level = 'standard', security_level_source = 'manual', do_not_publish = false
          where id = any($1::uuid[])`,
        [[id.pMA, id.pM2]],
      );
      await replica(
        "update public.follows set status = 'pending' where id = $1",
        [id.fC],
      );
      await replica(
        "update public.follows set ministry_assignment_id = $2 where id = $1",
        [id.fA, id.mA],
      );

      const publisher = {
        user: readUuid(id.UST),
        assignment: readUuid(id.mST),
      } satisfies Pick<AdmissionIds, "user" | "assignment">;

      for (const worker of [id.mA, id.m2]) {
        await insertRelease(db, publisher, {
          tenant: id.TA,
          site,
          path: `/w-${worker.slice(0, 8)}`,
          kind: "page",
          subject: { kind: "missionary", worker },
        });
      }

      const live = await insertRelease(db, publisher, {
        tenant: id.TA,
        site,
        path: "/live",
        kind: "page",
      });

      const superseded = await insertRelease(db, publisher, {
        tenant: id.TA,
        site,
        path: "/superseded",
        kind: "page",
      });

      const withdrawn = await insertRelease(db, publisher, {
        tenant: id.TA,
        site,
        path: "/withdrawn",
        kind: "page",
        status: "withdrawn",
      });

      await db.query("set local session_replication_role = replica");

      for (const key of ALL_KEYS) {
        await db.query(
          `insert into public.media_assets
             (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type,
              content_hash, master_key, byte_size, width, height, created_by)
           values ($1::uuid, $2, 'ready', 1000, 'image/png', 'image/png',
                   encode(sha256(convert_to($1::text, 'UTF8')), 'hex'), 'cms/' || $1::text,
                   1000, 10, 10, $3)`,
          [asset[key], id.TA, id.UST],
        );
      }

      for (const [key, release] of [
        ["releaseLive", live],
        ["releaseSupersededBySamePage", superseded],
        ["releaseWithdrawn", withdrawn],
      ] as const) {
        await db.query(
          `insert into public.media_uses (tenant_id, asset_id, release_id, created_by)
           values ($1, $2, $3, $4)`,
          [id.TA, asset[key], release, id.UST],
        );
      }

      for (const key of POST_KEYS) {
        const state = POSTS[key];
        await db.query(
          `insert into public.posts
             (id, tenant_id, ministry_assignment_id, author_user_id, title, content,
              status, visibility, review_state, worker_withheld, content_version)
           values ($1, $2, $3, $4, $5, 'Update body', $6, $7, $8, $9, $10)`,
          [
            post[key],
            id.TA,
            id[state.worker],
            state.worker === "mA" ? id.UM : id.UM2,
            key,
            state.status,
            state.visibility,
            state.review,
            state.withheld,
            state.version,
          ],
        );
        await db.query(
          `insert into public.media_uses (tenant_id, asset_id, post_id, content_version, created_by)
           values ($1, $2, $3, $4, $5)`,
          [id.TA, asset[key], post[key], state.useVersion, id.UST],
        );
        await db.query(
          `insert into public.post_comments (post_id, user_id, content, tenant_id)
           values ($1, $2, 'Praying', $3)`,
          [post[key], id.UDA, id.TA],
        );
      }

      const revisions = {
        profileApproved: [id.mA, id.UM, "approved", false],
        profileSafetyWithdrawn: [id.m2, id.UM2, "approved", true],
        profileWithdrawn: [id.m2, id.UM2, "withdrawn", false],
      } as const;

      for (const key of PROFILES) {
        const [worker, author, review, safetyWithdrawn] = revisions[key];
        const revision = randomUUID();
        await db.query(
          `insert into public.ministry_profile_revisions
             (id, tenant_id, ministry_assignment_id, author_user_id, story, tagline,
              display_name, photo_asset_id, review_state, safety_withdrawn)
           values ($1, $2, $3, $4, 'Story', 'Tagline', 'Profile name', $5, $6, $7)`,
          [
            revision,
            id.TA,
            worker,
            author,
            asset[key],
            review,
            safetyWithdrawn,
          ],
        );
        await db.query(
          `insert into public.media_uses (tenant_id, asset_id, profile_revision_id, created_by)
           values ($1, $2, $3, $4)`,
          [id.TA, asset[key], revision, id.UST],
        );
      }

      await db.query("set local session_replication_role = origin");
      await insertSameDocumentRelease(db, superseded);
    }, 180_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    const flag = async (caller: Who | null, sql: string) => {
      const r = caller
        ? await queryAs("authenticated", caller, sql)
        : await queryAs("anon", {}, sql);

      expect(r.code, `${sql}: ${r.message}`).toBeNull();

      return readBoolean(readColumn(r.rows[0], "v"));
    };

    const publiclyAdmitted = (key: UseKey) =>
      flag(
        null,
        `select exists(select 1 from public.admit_public_media(${lit(host)}, ${lit(readText(asset[key]))}::uuid)) as v`,
      );

    const deleteRefusedAsLive = async (key: UseKey) => {
      const r = await queryAs(
        "authenticated",
        webStudioEditor,
        `select public.delete_media_asset(${lit(id.TA)}, ${lit(readText(asset[key]))})`,
      );

      if (r.code === "55006") {
        return true;
      }

      expect(r.code, `${key}: ${r.message}`).toBeNull();

      return false;
    };

    const liveForSignedIn = (key: PostKey) =>
      flag(
        reviewer,
        `select authz.media_use_is_live(${lit(id.TA)}, ${lit(readText(post[key]))}, ${POSTS[key].useVersion}) as v`,
      );

    it("admits publicly only what deletion keeps as live, deletion and the signed-in read differ only on a withheld worker, and the public read matches deletion for every release and profile use on the Site", async () => {
      const disagreements: string[] = [];
      const admitted: UseKey[] = [];
      const kept: UseKey[] = [];
      const signedIn: UseKey[] = [];

      for (const key of ALL_KEYS) {
        const p1 = await publiclyAdmitted(key);
        const p2 = await deleteRefusedAsLive(key);

        if (p1) {
          admitted.push(key);
        }

        if (p2) {
          kept.push(key);
        }

        if (p1 && !p2) {
          disagreements.push(`${key}: public read admits, deletion allows`);
        }

        if (isPostKey(key)) {
          const state = POSTS[key];
          const p3 = await liveForSignedIn(key);

          if (p3) {
            signedIn.push(key);
          }

          if (p1 && !p3) {
            disagreements.push(`${key}: public read admits, signed-in refuses`);
          }

          if (p3 && !p2) {
            disagreements.push(`${key}: signed-in admits, deletion allows`);
          }

          if (p2 !== p3 && !state.withheld) {
            disagreements.push(
              `${key}: deletion ${p2}, signed-in ${p3}, worker not withheld`,
            );
          }
        } else if (p1 !== p2) {
          disagreements.push(`${key}: public read ${p1}, deletion ${p2}`);
        }
      }

      expect(disagreements).toEqual([]);
      expect(admitted).toEqual([
        "releaseLive",
        "postPublic",
        "profileApproved",
      ]);
      expect(kept).toEqual([
        "releaseLive",
        "postPublic",
        "postPartners",
        "postPartnersOfSecondWorker",
        "postWithheld",
        "profileApproved",
      ]);
      expect(signedIn).toEqual([
        "postPublic",
        "postPartners",
        "postPartnersOfSecondWorker",
      ]);
    });

    it("gives a signed-in caller the same partners-only answer from the posts policy, the image helper and the commenter-name helper (staff without updates.review are left out: the policy's staff read has no counterpart in the audience)", async () => {
      const callers = {
        follower: { as: who(id, "UDA", "mDA", "TA"), everyState: true },
        pendingFollower: { as: who(id, "UDC", "mDC", "TA"), everyState: true },
        nonFollower: { as: who(id, "UD2", "mD2", "TA"), everyState: true },
        followerNamingOtherOrganization: {
          as: who(id, "UDA", "mDAB", "TB"),
          everyState: true,
        },
        staffOfOtherOrganization: {
          as: who(id, "UBS", "mBS", "TB"),
          everyState: true,
        },
        author: { as: who(id, "UM", "mM", "TA"), everyState: false },
        secondMissionary: {
          as: who(id, "UM2", "mM2", "TA"),
          everyState: false,
        },
        reviewer: { as: reviewer, everyState: false },
      };

      const disagreements: string[] = [];
      const seen: string[] = [];

      for (const [name, caller] of Object.entries(callers)) {
        for (const key of POST_KEYS) {
          const state = POSTS[key];

          if (state.version !== state.useVersion) {
            continue;
          }

          if (!caller.everyState && !readable(state)) {
            continue;
          }

          const policy = await flag(
            caller.as,
            `select exists(select 1 from public.posts where id = ${lit(readText(post[key]))}) as v`,
          );

          const image = await flag(
            caller.as,
            `select exists(select 1 from authz.media_asset_candidates(${lit(readText(asset[key]))}) where post_id = ${lit(readText(post[key]))}) as v`,
          );

          const names = await flag(
            caller.as,
            `select exists(select 1 from public.post_comments_for_reader(${lit(readText(post[key]))})) as v`,
          );

          await expect(
            flag(
              caller.as,
              `select exists(select 1 from public.post_comments_for_reader(${lit(readText(post[key]))}) where content = 'Praying' and author_name = 'Fixture Donor') as v`,
            ),
            `${name} ${key} comment author`,
          ).resolves.toBe(policy);

          if (policy) {
            seen.push(`${name} ${key}`);
          }

          if (policy !== image || policy !== names) {
            disagreements.push(
              `${name} ${key}: policy ${policy}, image ${image}, names ${names}`,
            );
          }
        }
      }

      expect(disagreements).toEqual([]);
      expect(seen.sort()).toEqual(
        [
          "author postPartners",
          "author postPublic",
          "follower postPartners",
          "follower postPublic",
          "nonFollower postPublic",
          "pendingFollower postPublic",
          "reviewer postPartners",
          "reviewer postPartnersOfSecondWorker",
          "reviewer postPublic",
          "secondMissionary postPartnersOfSecondWorker",
          "secondMissionary postPublic",
        ].sort(),
      );
    });

    it("defines both privileged read helpers, at the head of the migration chain, on the request's organization and the approved-update audience, and the guard's delete outside ministry uploads", async () => {
      const definitions = new Map(
        (
          await db.query<{ name: string; body: string }>(
            `select p.proname as name, pg_get_functiondef(p.oid) as body
               from pg_proc as p
              where p.oid in ('authz.media_asset_candidates(uuid)'::regprocedure,
                              'authz.post_comment_author_names(uuid)'::regprocedure,
                              'tenant_guard.delete_media_asset(uuid,uuid)'::regprocedure)`,
          )
        ).rows.map((row) => [row.name, row.body]),
      );

      for (const name of [
        "media_asset_candidates",
        "post_comment_author_names",
      ]) {
        expect(definitions.get(name), name).toContain(
          "authz.current_tenant_id()",
        );
        expect(definitions.get(name), name).toContain(
          "private.approved_update_audience(",
        );
      }

      expect(definitions.get("delete_media_asset")).toContain(
        "public.ministry_media_uploads",
      );
    });
  },
);
