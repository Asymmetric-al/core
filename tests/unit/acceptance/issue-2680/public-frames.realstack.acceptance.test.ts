import { readRequiredRow } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResultRow } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  ADMISSION_TABLES,
  admissionIds,
  insertRelease,
  seedAdmission,
  releaseFor,
} from "./public-admission-fixture";

import type { Seeded } from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const anyTimestamp: unknown = expect.any(String);
const WORKER_FRAME = "public.read_public_worker_frame(text,text,uuid)";
const PROJECT_FRAME = "public.read_public_project_frame(text,text,uuid)";

const FRAME_TABLES = [
  ...ADMISSION_TABLES,
  "tenants",
  "posts",
  "ministry_profile_revisions",
] as const;

const PRIVILEGES = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
  "REFERENCES",
  "TRIGGER",
] as const;

type WorkerFrame = {
  worker_id: string;
  name: string | null;
  tagline: string | null;
  story: string | null;
  updates: {
    title: string | null;
    content: string | null;
    created_at: string;
    time_zone: string;
  }[];
  photo_asset_id: string | null;
};

type ProjectFrame = {
  fund_id: string;
  name: string;
  public_note: string | null;
};

const WORKER_KEYS = [
  "ok",
  "restricted",
  "highRisk",
  "dnp",
  "unreviewed",
] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4e part 1: the worker and project frames on the real database",
  () => {
    const id = admissionIds();

    const sensitive = {
      party: randomUUID(),
      worker: randomUUID(),
      fund: randomUUID(),
    };

    let db: Client;
    let seeded: Seeded;
    const pages: Record<string, string> = {};

    const posts = {
      newest: randomUUID(),
      second: randomUUID(),
      third: randomUUID(),
      fourth: randomUUID(),
      partners: randomUUID(),
      draft: randomUUID(),
      submitted: randomUUID(),
      withheld: randomUUID(),
      otherWorker: randomUUID(),
      otherOrganization: randomUUID(),
      restricted: randomUUID(),
      sensitive: randomUUID(),
    };

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
      await db.query("begin");
      seeded = await seedAdmission(db, id);

      for (const key of WORKER_KEYS) {
        await db.query(
          "update public.parties set display_name = $2, public_alias = $3 where id = $1",
          [id.parties[key], `Legal ${key}`, `Alias ${key}`],
        );
      }

      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
         values ($1, $2, 'Legal sensitive', 'Alias sensitive', 'sensitive', 'manual', false)`,
        [sensitive.party, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
         values ($1, $2, $3, null, $2)`,
        [sensitive.worker, id.TA, sensitive.party],
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id)
         values ($1, $2, $2, 'Legal sensitive''s clinic fund', true, 'missionary', 'direct_link_only', $3)`,
        [sensitive.fund, id.TA, sensitive.worker],
      );
      await db.query(
        "update public.funds set name = 'Legal ok''s water fund' where id = $1",
        [id.funds.worker],
      );
      await db.query(
        "update public.funds set public_note = 'A note anyone may read' where id = any($1::uuid[])",
        [
          [
            id.funds.open,
            id.funds.worker,
            id.funds.projectClosed,
            id.funds.restrictedWorker,
            id.funds.highRiskWorker,
            sensitive.fund,
          ],
        ],
      );
      await db.query(
        "update public.funds set description = 'Care description, never public', goal_amount = 7654321 where tenant_id = $1",
        [id.TA],
      );
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.payment_account_bindings
           (tenant_id, legal_entity_id, version, status, provider_account_ref, livemode, activated_at)
         values ($1, $1, 1, 'active', 'acct_frames_test', false, now())`,
        [id.TA],
      );
      await db.query("set local session_replication_role = origin");
      const A = { tenant: id.TA, site: id.sites.a };

      const extra = {
        "/w-highrisk-link": {
          ...A,
          path: "/w-highrisk-link",
          kind: "page",
          reach: "link_only",
          subject: { kind: "missionary", worker: id.workers.highRisk },
        },
        "/w-highrisk-listed": {
          ...A,
          path: "/w-highrisk-listed",
          kind: "page",
          subject: { kind: "missionary", worker: id.workers.highRisk },
        },
        "/w-sensitive": {
          ...A,
          path: "/w-sensitive",
          kind: "page",
          subject: { kind: "missionary", worker: sensitive.worker },
        },
        "/p-sensitive": {
          ...A,
          path: "/p-sensitive",
          kind: "page",
          subject: { kind: "project", fund: sensitive.fund },
        },
        "/p-highrisk-listed": {
          ...A,
          path: "/p-highrisk-listed",
          kind: "page",
          subject: { kind: "project", fund: id.funds.highRiskWorker },
        },
        "/p-open": {
          ...A,
          path: "/p-open",
          kind: "page",
          subject: { kind: "project", fund: id.funds.open },
        },
        "/p-worker": {
          ...A,
          path: "/p-worker",
          kind: "page",
          subject: { kind: "project", fund: id.funds.worker },
        },
        "/p-project-closed": {
          ...A,
          path: "/p-project-closed",
          kind: "page",
          subject: { kind: "project", fund: id.funds.projectClosed },
        },
        "/p-restricted-link": {
          ...A,
          path: "/p-restricted-link",
          kind: "page",
          reach: "link_only",
          subject: { kind: "project", fund: id.funds.restrictedWorker },
        },
        "/p-highrisk-link": {
          ...A,
          path: "/p-highrisk-link",
          kind: "page",
          reach: "link_only",
          subject: { kind: "project", fund: id.funds.highRiskWorker },
        },
        "/p-restricted-listed": {
          ...A,
          path: "/p-restricted-listed",
          kind: "page",
          subject: { kind: "project", fund: id.funds.restrictedWorker },
        },
        "/p-dnp": {
          ...A,
          path: "/p-dnp",
          kind: "page",
          reach: "link_only",
          subject: { kind: "project", fund: id.funds.dnpWorker },
        },
        "/p-unreviewed": {
          ...A,
          path: "/p-unreviewed",
          kind: "page",
          reach: "link_only",
          subject: { kind: "project", fund: id.funds.unreviewedWorker },
        },
        "b /w-foreign": {
          tenant: id.TB,
          site: id.sites.b,
          path: "/w-foreign",
          kind: "page",
          subject: { kind: "missionary", worker: id.workers.foreign },
        },
      } satisfies Record<string, Parameters<typeof insertRelease>[2]>;

      for (const [key, page] of Object.entries(extra)) {
        pages[key] = await insertRelease(db, id, page);
      }

      Object.assign(pages, seeded.releases);

      await db.query("savepoint seed");
      await db.query("set local session_replication_role = replica");

      for (const [key, worker] of [
        ["ok", id.workers.ok],
        ["restricted", id.workers.restricted],
        ["highRisk", id.workers.highRisk],
        ["sensitive", sensitive.worker],
      ] as const) {
        await db.query(
          `insert into public.ministry_profile_revisions
             (tenant_id, ministry_assignment_id, author_user_id, story, tagline, display_name, review_state)
           values ($1, $2, $3, $4, $5, $6, 'approved')`,
          [
            id.TA,
            worker,
            id.user,
            `Story of ${key}`,
            `Tagline of ${key}`,
            `Profile name of ${key}`,
          ],
        );
      }

      const post = (
        postId: string,
        tenant: string,
        worker: string,
        title: string,
        minutesAgo: number,
        overrides: Partial<{
          status: string;
          visibility: string;
          review_state: string;
          worker_withheld: boolean;
        }> = {},
      ) =>
        db.query(
          `insert into public.posts
             (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
              review_state, worker_withheld, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9,
                   now() - make_interval(mins => $10), now() - make_interval(mins => $10))`,
          [
            postId,
            tenant,
            worker,
            title,
            `${title} body`,
            overrides.status ?? "published",
            overrides.visibility ?? "public",
            overrides.review_state ?? "approved",
            overrides.worker_withheld ?? false,
            minutesAgo,
          ],
        );

      await post(posts.newest, id.TA, id.workers.ok, "Newest", 1);
      await post(posts.second, id.TA, id.workers.ok, "Second", 2);
      await post(posts.third, id.TA, id.workers.ok, "Third", 3);
      await post(posts.fourth, id.TA, id.workers.ok, "Fourth", 4);
      await post(posts.partners, id.TA, id.workers.ok, "Partners only", 0, {
        visibility: "partners_only",
      });
      await post(posts.draft, id.TA, id.workers.ok, "Draft", 0, {
        status: "draft",
      });
      await post(posts.submitted, id.TA, id.workers.ok, "Submitted", 0, {
        review_state: "submitted",
      });
      await post(posts.withheld, id.TA, id.workers.ok, "Withheld", 0, {
        worker_withheld: true,
      });
      await post(posts.otherWorker, id.TA, id.workers.highRisk, "Other", 0);
      await post(
        posts.otherOrganization,
        id.TB,
        id.workers.ok,
        "Other organization",
        0,
      );
      await post(posts.restricted, id.TA, id.workers.restricted, "Hidden", 0);
      await post(posts.sensitive, id.TA, sensitive.worker, "Sensitive", 0);
      await db.query("release savepoint seed");
      await db.query("set local session_replication_role = origin");
    });

    afterAll(async () => {
      await db?.query("rollback").catch(() => undefined);
      await db?.end();
    });

    async function read<T extends QueryResultRow>(
      sql: string,
      params: unknown[] = [],
      role?: string,
    ): Promise<T[]> {
      await db.query("savepoint read");

      try {
        if (role) {
          await db.query(`set local role ${role}`);
        }

        return (await db.query<T>(sql, params)).rows;
      } finally {
        await db.query("rollback to savepoint read");
      }
    }

    async function within<T>(run: () => Promise<T>): Promise<T> {
      await db.query("savepoint change");

      try {
        return await run();
      } finally {
        await db.query("rollback to savepoint change");
      }
    }

    const worker = (
      host: string | null,
      path: string | null,
      release: string | null,
      role = "anon",
    ) =>
      read<WorkerFrame>(
        "select * from public.read_public_worker_frame($1, $2, $3)",
        [host, path, release],
        role,
      );

    const project = (
      host: string | null,
      path: string | null,
      release: string | null,
      role = "anon",
    ) =>
      read<ProjectFrame>(
        "select * from public.read_public_project_frame($1, $2, $3)",
        [host, path, release],
        role,
      );

    const onA = (path: string) =>
      [id.hosts.a, path, releaseFor(pages, path)] as const;

    describe("the worker frame", () => {
      it("reads the admitted worker's ID, published name, approved tagline and story, and the three newest approved public updates", async () => {
        const rows = await worker(...onA("/w-ok"));
        expect(rows).toHaveLength(1);
        const [frame] = rows;
        expect(frame).toMatchObject({
          worker_id: id.workers.ok,
          name: "Alias ok",
          tagline: "Tagline of ok",
          story: "Story of ok",
        });
        expect(
          readRequiredRow(frame).updates.map((update) => update.title),
        ).toEqual(["Newest", "Second", "Third"]);
        expect(readRequiredRow(frame).updates[0]).toEqual({
          title: "Newest",
          content: "Newest body",
          created_at: anyTimestamp,
          time_zone: "UTC",
        });
      });

      it("gives every update its own organization's time zone, never another organization's", async () => {
        await within(async () => {
          await db.query("set local session_replication_role = replica");
          await db.query(
            `insert into public.posts
               (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
                review_state, worker_withheld, created_at, updated_at)
             values ($1, $2, $3, 'From B', 'From B body', 'published', 'public',
                     'approved', false, now(), now())`,
            [randomUUID(), id.TB, id.workers.foreign],
          );
          await db.query("set local session_replication_role = origin");

          const setZone = (tenant: string, zone: string) =>
            db.query(
              "update public.tenants set default_timezone = $2 where id = $1",
              [tenant, zone],
            );

          await setZone(id.TA, "Asia/Bangkok");
          await setZone(id.TB, "America/Los_Angeles");

          const [onSiteA] = await worker(...onA("/w-ok"));
          expect(
            readRequiredRow(onSiteA).updates.map((update) => update.time_zone),
          ).toEqual(["Asia/Bangkok", "Asia/Bangkok", "Asia/Bangkok"]);

          const [onSiteB] = await worker(
            id.hosts.b,
            "/w-foreign",
            releaseFor(pages, "b /w-foreign"),
          );

          expect(
            readRequiredRow(onSiteB).updates.map((update) => [
              update.title,
              update.time_zone,
            ]),
          ).toEqual([["From B", "America/Los_Angeles"]]);
        });
      });

      it("reads the same frame to authenticated and service_role", async () => {
        const anon = await worker(...onA("/w-ok"));

        for (const role of ["authenticated", "service_role"]) {
          await expect(worker(...onA("/w-ok"), role), role).resolves.toEqual(
            anon,
          );
        }
      });

      it("never reads a partners-only, draft, unapproved or withheld update, another worker's, or one of the same worker ID in another organization", async () => {
        await within(async () => {
          await db.query(
            "update public.posts set review_state = 'rejected' where id = any($1::uuid[])",
            [[posts.newest, posts.second, posts.third, posts.fourth]],
          );
          const [frame] = await worker(...onA("/w-ok"));
          expect(readRequiredRow(frame).updates).toEqual([]);
        });
      });

      it("with no alias, names the worker by the approved profile's display name, and with neither names nobody: never the party's display name", async () => {
        await within(async () => {
          await db.query(
            "update public.parties set public_alias = null where id = $1",
            [id.parties.ok],
          );
          expect(readRequiredRow((await worker(...onA("/w-ok")))[0]).name).toBe(
            "Profile name of ok",
          );
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.ministry_profile_revisions set safety_withdrawn = true where ministry_assignment_id = $1",
            [id.workers.ok],
          );
          await db.query("set local session_replication_role = origin");
          await expect(worker(...onA("/w-ok"))).resolves.toEqual([
            expect.objectContaining({
              worker_id: id.workers.ok,
              name: null,
              tagline: null,
              story: null,
            }),
          ]);
        });
      });

      it.each([
        ["restricted", "/w-restricted-link"],
        ["highRisk", "/w-highrisk-link"],
      ] as const)(
        "a %s worker on a link-only page reads the alias alone, no tagline or story, and no update",
        async (key, path) => {
          await expect(worker(...onA(path))).resolves.toEqual([
            {
              worker_id: id.workers[key],
              name: `Alias ${key}`,
              tagline: null,
              story: null,
              updates: [],
              photo_asset_id: null,
            },
          ]);
        },
      );

      it("a restricted worker with no alias, which parties_alias_check refuses and only a row written past it can hold, reads no name on a link-only page: the frame names nobody", async () => {
        await within(async () => {
          await expect(
            within(() =>
              db.query(
                "update public.parties set public_alias = null where id = $1",
                [id.parties.restricted],
              ),
            ),
          ).rejects.toThrow(/needs a public alias/);
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.parties set public_alias = null where id = $1",
            [id.parties.restricted],
          );
          await db.query("set local session_replication_role = origin");
          await expect(worker(...onA("/w-restricted-link"))).resolves.toEqual([
            {
              worker_id: id.workers.restricted,
              name: null,
              tagline: null,
              story: null,
              updates: [],
              photo_asset_id: null,
            },
          ]);
        });
      });

      it("a sensitive worker's listed page reads the whole frame: the alias, the approved tagline and story, and the approved public update", async () => {
        await expect(worker(...onA("/w-sensitive"))).resolves.toEqual([
          {
            worker_id: sensitive.worker,
            name: "Alias sensitive",
            tagline: "Tagline of sensitive",
            story: "Story of sensitive",
            updates: [
              {
                title: "Sensitive",
                content: "Sensitive body",
                created_at: anyTimestamp,
                time_zone: "UTC",
              },
            ],
            photo_asset_id: null,
          },
        ]);
      });

      it("a restricted or high-risk worker on a listed page, and a do-not-publish or unreviewed worker, read nothing", async () => {
        for (const path of [
          "/w-restricted-listed",
          "/w-highrisk-listed",
          "/w-dnp",
          "/w-unreviewed",
        ]) {
          await expect(worker(...onA(path)), path).resolves.toEqual([]);
        }
      });

      it("a worker whose Party row is missing, written past the foreign key, reads nothing on either frame", async () => {
        await within(async () => {
          const orphan = randomUUID();
          const orphanFund = randomUUID();
          await db.query("set local session_replication_role = replica");
          await db.query(
            `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
             values ($1, $2, $3, null, $2)`,
            [orphan, id.TA, randomUUID()],
          );
          await db.query(
            `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id, fund_code)
             values ($1, $2, $2, 'Fund of nobody', true, 'missionary', 'direct_link_only', $3, 'fund-of-nobody')`,
            [orphanFund, id.TA, orphan],
          );
          const A = { tenant: id.TA, site: id.sites.a, kind: "page" as const };

          const own = {
            "/w-no-party": await insertRelease(db, id, {
              ...A,
              path: "/w-no-party",
              subject: { kind: "missionary", worker: orphan },
            }),
            "/p-no-party": await insertRelease(db, id, {
              ...A,
              path: "/p-no-party",
              subject: { kind: "project", fund: orphanFund },
            }),
          };

          await db.query("set local session_replication_role = origin");
          await expect(
            worker(id.hosts.a, "/w-no-party", own["/w-no-party"]),
          ).resolves.toEqual([]);
          await expect(
            project(id.hosts.a, "/p-no-party", own["/p-no-party"]),
          ).resolves.toEqual([]);
        });
      });

      it("an update with no date is drawn after every dated one, without a date", async () => {
        await within(async () => {
          await db.query(
            "update public.posts set review_state = 'rejected' where id = any($1::uuid[])",
            [[posts.second, posts.third, posts.fourth]],
          );
          await db.query("set local session_replication_role = replica");
          await db.query(
            `insert into public.posts
               (id, tenant_id, ministry_assignment_id, title, content, status, visibility,
                review_state, worker_withheld, created_at, updated_at)
             values ($1, $2, $3, 'Undated', 'Undated body', 'published', 'public',
                     'approved', false, null, now())`,
            [randomUUID(), id.TA, id.workers.ok],
          );
          await db.query("set local session_replication_role = origin");
          const [frame] = await worker(...onA("/w-ok"));
          expect(
            readRequiredRow(frame).updates.map((update) => [
              update.title,
              update.created_at,
            ]),
          ).toEqual([
            ["Newest", expect.any(String)],
            ["Undated", null],
          ]);
        });
      });

      it("restricting the worker reads nothing on the next call, on a listed page", async () => {
        await within(async () => {
          await db.query(
            "update public.parties set security_level = 'restricted' where id = $1",
            [id.parties.ok],
          );
          await expect(worker(...onA("/w-ok"))).resolves.toEqual([]);
        });
      });

      it("marking the worker do-not-publish reads nothing on the next call, even on a link-only page", async () => {
        await within(async () => {
          await db.query(
            "update public.parties set do_not_publish = true where id = $1",
            [id.parties.restricted],
          );
          await expect(worker(...onA("/w-restricted-link"))).resolves.toEqual(
            [],
          );
        });
      });

      it("a stale withheld mark is not trusted: the party's own level keeps a restricted worker's updates off a link-only page", async () => {
        await within(async () => {
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.posts set worker_withheld = false where id = $1",
            [posts.restricted],
          );
          await db.query("set local session_replication_role = origin");
          expect(
            readRequiredRow((await worker(...onA("/w-restricted-link")))[0])
              .updates,
          ).toEqual([]);
        });
      });

      it("a project page, a standard page and a refused page read no worker frame", async () => {
        for (const path of ["/p-open", "/about-us", "/", "/withdrawn"]) {
          await expect(
            worker(id.hosts.a, path, pages[path] ?? randomUUID()),
            path,
          ).resolves.toEqual([]);
        }
      });
    });

    describe("the project frame", () => {
      it("reads an organization fund's ID, name and public note", async () => {
        await expect(project(...onA("/p-open"))).resolves.toEqual([
          {
            fund_id: id.funds.open,
            name: "Open",
            public_note: "A note anyone may read",
          },
        ]);
      });

      it.each([
        ["standard", "/p-worker", "ok"],
        ["sensitive", "/p-sensitive", "sensitive"],
      ] as const)(
        "names a %s worker's fund as checkout does, by the worker's published name, never by its staff-written name, which here holds the person's name, and reads no note",
        async (_label, path, key) => {
          await expect(project(...onA(path))).resolves.toEqual([
            {
              fund_id: key === "ok" ? id.funds.worker : sensitive.fund,
              name: `Alias ${key}`,
              public_note: null,
            },
          ]);
        },
      );

      it.each([
        ["standard", "/p-worker", "ok"],
        ["sensitive", "/p-sensitive", "sensitive"],
      ] as const)(
        "with no alias a %s worker's fund reads the approved profile's display name, and with neither it reads Project: never the Party's display name or the fund's own",
        async (_label, path, key) => {
          const party = key === "ok" ? id.parties.ok : sensitive.party;
          const workerId = key === "ok" ? id.workers.ok : sensitive.worker;
          await within(async () => {
            await db.query(
              "update public.parties set public_alias = null where id = $1",
              [party],
            );
            expect((await project(...onA(path)))[0]).toMatchObject({
              name: `Profile name of ${key}`,
              public_note: null,
            });
            await db.query("set local session_replication_role = replica");
            await db.query(
              "update public.ministry_profile_revisions set safety_withdrawn = true where ministry_assignment_id = $1",
              [workerId],
            );
            await db.query("set local session_replication_role = origin");
            expect((await project(...onA(path)))[0]).toMatchObject({
              name: "Project",
              public_note: null,
            });
          });
        },
      );

      it("a kind of worker the reads do not know is held to the strictest rule: the fund reads the alias or Project and no note, and the worker frame the alias alone", async () => {
        await within(async () => {
          await db.query(
            "alter table public.parties drop constraint parties_security_level_check",
          );
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.parties set security_level = 'unheard_of' where id = $1",
            [id.parties.ok],
          );
          await db.query("set local session_replication_role = origin");
          await expect(project(...onA("/p-worker"))).resolves.toEqual([
            { fund_id: id.funds.worker, name: "Alias ok", public_note: null },
          ]);
          await expect(worker(...onA("/w-ok"))).resolves.toEqual([
            {
              worker_id: id.workers.ok,
              name: "Alias ok",
              tagline: null,
              story: null,
              updates: [],
              photo_asset_id: null,
            },
          ]);
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.parties set public_alias = null where id = $1",
            [id.parties.ok],
          );
          await db.query("set local session_replication_role = origin");
          await expect(project(...onA("/p-worker"))).resolves.toEqual([
            { fund_id: id.funds.worker, name: "Project", public_note: null },
          ]);
          expect(
            readRequiredRow((await worker(...onA("/w-ok")))[0]).name,
          ).toBeNull();
        });
      });

      it.each([
        ["restricted", "/p-restricted-link"],
        ["highRisk", "/p-highrisk-link"],
      ] as const)(
        "a %s worker's fund on a link-only page reads that worker's alias for its name and no note",
        async (key, path) => {
          await expect(project(...onA(path))).resolves.toEqual([
            {
              fund_id: id.funds[`${key}Worker`],
              name: `Alias ${key}`,
              public_note: null,
            },
          ]);
        },
      );

      it("a restricted worker with no alias, written past parties_alias_check: the fund reads as Project, naming nobody", async () => {
        await within(async () => {
          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.parties set public_alias = null where id = $1",
            [id.parties.restricted],
          );
          await db.query("set local session_replication_role = origin");
          await expect(project(...onA("/p-restricted-link"))).resolves.toEqual([
            {
              fund_id: id.funds.restrictedWorker,
              name: "Project",
              public_note: null,
            },
          ]);
        });
      });

      it("a restricted or high-risk worker's fund on a listed page, and a do-not-publish or unreviewed worker's fund, read nothing", async () => {
        for (const path of [
          "/p-restricted-listed",
          "/p-highrisk-listed",
          "/p-dnp",
          "/p-unreviewed",
        ]) {
          await expect(project(...onA(path)), path).resolves.toEqual([]);
        }
      });

      it("an inactive project fund that is not the organization's own keeps admission's rule and reads its frame, while checkout takes no gift to it", async () => {
        await expect(project(...onA("/p-project-closed"))).resolves.toEqual([
          {
            fund_id: id.funds.projectClosed,
            name: "Closed project",
            public_note: "A note anyone may read",
          },
        ]);

        const checkout = (target: Record<string, string>) =>
          read(
            "select * from public.checkout_giving_config($1, $2::jsonb, 'website', null)",
            [id.hosts.a, JSON.stringify([target])],
            "anon",
          );

        await expect(
          checkout({ fund_id: id.funds.open }),
        ).resolves.toHaveLength(1);
        await expect(
          checkout({ missionary_id: id.workers.ok }),
        ).resolves.toHaveLength(1);
        await expect(
          checkout({ fund_id: id.funds.projectClosed }),
        ).resolves.toEqual([]);
      });

      it.each(["hidden", "closed"])(
        "keeps the release but returns no fund details or checkout when the organization fund is %s",
        async (state) => {
          await within(async () => {
            await db.query(
              "update public.funds set public_visibility = 'direct_link_only' where id = $1",
              [id.funds.open],
            );
            await expect(project(...onA("/p-open"))).resolves.toHaveLength(1);
            await db.query(
              "update public.funds set is_active = $2, public_visibility = $3 where id = $1",
              [
                id.funds.open,
                state !== "closed",
                state === "hidden" ? "hidden" : "listed",
              ],
            );
            const [host, path, release] = onA("/p-open");
            await expect(
              read(
                "select tenant_id, release_id, listed from public.admit_public_request_v2($1,$2)",
                [host, path],
                "anon",
              ),
            ).resolves.toEqual([
              { tenant_id: null, release_id: null, listed: null },
            ]);
            await db.query(
              `set local request.headers = '{"x-asym-live-fund-links":"1"}'`,
            );
            await expect(
              read(
                "select release_id from public.admit_public_request_v2($1,$2)",
                [host, path],
                "anon",
              ),
            ).resolves.toEqual([{ release_id: release }]);
            await expect(
              read(
                "select body from public.read_public_release($1,$2,$3)",
                [host, path, release],
                "anon",
              ),
            ).resolves.toHaveLength(1);
            await expect(project(host, path, release)).resolves.toEqual([]);
            await expect(
              read(
                "select * from public.checkout_giving_config($1, $2::jsonb, 'website', null)",
                [host, JSON.stringify([{ fund_id: id.funds.open }])],
                "anon",
              ),
            ).resolves.toEqual([]);
          });
        },
      );

      it("a worker page, a standard page and a closed fund read no project frame", async () => {
        for (const path of ["/w-ok", "/about-us", "/", "/p-closed"]) {
          await expect(
            project(id.hosts.a, path, pages[path] ?? randomUUID()),
            path,
          ).resolves.toEqual([]);
        }
      });
    });

    describe("both frames", () => {
      const reads = [
        ["worker", worker, "/w-ok"],
        ["project", project, "/p-open"],
      ] as const;

      it.each(reads)(
        "the %s frame reads nothing for another organization's name, another Site, another path, another release, no release or a withdrawn head",
        async (_label, frame, path) => {
          const release = releaseFor(pages, path);

          for (const [host, requestedPath, requestedRelease] of [
            [id.hosts.b, path, release],
            [id.hosts.a3, path, release],
            [id.hosts.unknown, path, release],
            [id.hosts.ready, path, release],
            [id.hosts.a, "/about-us", release],
            [id.hosts.a, path, releaseFor(pages, "/about-us")],
            [id.hosts.a, path, releaseFor(pages, "b /w-foreign")],
            [id.hosts.a, path, randomUUID()],
            [id.hosts.a, path, null],
            [null, path, release],
            [id.hosts.a, null, release],
          ] as const) {
            await expect(
              frame(host, requestedPath, requestedRelease),
              JSON.stringify([host, requestedPath, requestedRelease]),
            ).resolves.toEqual([]);
          }

          await within(async () => {
            await db.query(
              `update public.site_release_heads
                  set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
                where tenant_id = $1 and site_id = $2 and path = $3`,
              [id.TA, id.sites.a, path],
            );
            await expect(frame(...onA(path))).resolves.toEqual([]);
          });
        },
      );

      it.each(reads)(
        "the %s frame reads nothing on the next call after the Site goes inactive or the organization is suspended",
        async (_label, frame, path) => {
          await within(async () => {
            await db.query(
              "update public.sites set is_default = false, status = 'inactive' where id = $1",
              [id.sites.a],
            );
            await expect(frame(...onA(path))).resolves.toEqual([]);
          });
          await within(async () => {
            await db.query(
              "update public.tenants set status = 'suspended' where id = $1",
              [id.TA],
            );
            await expect(frame(...onA(path))).resolves.toEqual([]);
          });
        },
      );

      it("another organization's own page reads its own worker frame on its own name, and nothing on A's", async () => {
        const release = releaseFor(pages, "b /w-foreign");
        expect(
          (await worker(id.hosts.b, "/w-foreign", release)).map(
            (row) => row.worker_id,
          ),
        ).toEqual([id.workers.foreign]);
        await expect(
          worker(id.hosts.a, "/w-foreign", release),
        ).resolves.toEqual([]);
      });

      it("each frame needs its admitted release, matching family and available binding on every name and path", async () => {
        const kinds = Object.fromEntries(
          (
            await read<{ id: string; kind: string }>(
              "select id, subject_kind as kind from public.site_releases where id = any($1::uuid[])",
              [Object.values(pages)],
            )
          ).map((row) => [row.id, row.kind]),
        );

        const hosts = [...Object.values(id.hosts), null];

        const entries = Object.entries(pages).map(([key, release]) => ({
          path: key.slice(key.lastIndexOf(" ") + 1),
          release,
        }));

        const other = releaseFor(pages, "/about-us");

        const rows = await read<{
          release: string | null;
          worker: boolean;
          project: boolean;
          admits: boolean;
        }>(
          `select x.release,
                  exists (select 1 from public.read_public_worker_frame(h.host, p.path, x.release)) as worker,
                  exists (select 1 from public.read_public_project_frame(h.host, p.path, x.release)) as project,
                  exists (select 1 from public.admit_public_request(h.host, p.path) as a
                           where a.release_id = x.release) as admits
             from unnest($1::text[]) as h(host)
            cross join unnest($2::text[], $3::uuid[]) as p(path, own)
            cross join lateral unnest(array[p.own, $4::uuid, $5::uuid, null]) as x(release)`,
          [
            hosts,
            entries.map((entry) => entry.path),
            entries.map((entry) => entry.release),
            other,
            randomUUID(),
          ],
          "anon",
        );

        const kind = (release: string | null) =>
          release ? kinds[release] : undefined;

        expect(
          rows.filter(
            (row) =>
              row.worker !==
                (row.admits && kind(row.release) === "missionary") ||
              row.project !==
                (row.admits &&
                  kind(row.release) === "project" &&
                  row.release !== pages["/p-closed"]),
          ),
        ).toEqual([]);
        expect(rows.filter((row) => row.worker)).toHaveLength(5);
        expect(rows.filter((row) => row.project)).toHaveLength(6);
      }, 180_000);

      it("no legal name, care description or money reaches either frame, on any name, for any page", async () => {
        await db.query("savepoint legal");
        await db.query("set local session_replication_role = replica");

        for (const key of ["restricted", "highRisk"] as const) {
          await db.query(
            "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, $3)",
            [id.parties[key], id.TA, `Legal name of ${key}`],
          );
        }

        await db.query("set local session_replication_role = origin");

        try {
          const rows = await read<{ frames: unknown }>(
            `select coalesce(jsonb_agg(to_jsonb(w)) filter (where w.worker_id is not null), '[]'::jsonb)
                    || coalesce(jsonb_agg(to_jsonb(f)) filter (where f.fund_id is not null), '[]'::jsonb) as frames
               from unnest($1::text[]) as h(host)
              cross join unnest($2::text[], $3::uuid[]) as p(path, release)
               left join lateral public.read_public_worker_frame(h.host, p.path, p.release) as w on true
               left join lateral public.read_public_project_frame(h.host, p.path, p.release) as f on true`,
            [
              Object.values(id.hosts),
              Object.keys(pages).map((key) =>
                key.slice(key.lastIndexOf(" ") + 1),
              ),
              Object.values(pages),
            ],
            "anon",
          );

          const text = JSON.stringify(rows);
          expect(text).toContain("Alias ok");
          expect(text).toContain("Alias restricted");
          expect(text).not.toMatch(/Legal /);
          expect(text).not.toContain("Care description");
          expect(text).not.toContain("7654321");
        } finally {
          await db.query("rollback to savepoint legal");
        }
      });
    });

    describe("their grants and field policy", () => {
      it.each([
        [
          WORKER_FRAME,
          "TABLE(worker_id uuid, name text, tagline text, story text, updates jsonb, photo_asset_id uuid)",
        ],
        [PROJECT_FRAME, "TABLE(fund_id uuid, name text, public_note text)"],
      ])(
        "%s is a stable definer owned by postgres, with an empty search path and exactly its projection",
        async (signature, result) => {
          await expect(
            read(
              `select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
                      p.provolatile as volatility, p.proconfig as config,
                      pg_get_function_identity_arguments(p.oid) as args,
                      pg_get_function_result(p.oid) as result
                 from pg_proc p where p.oid = $1::regprocedure`,
              [signature],
            ),
          ).resolves.toEqual([
            {
              owner: "postgres",
              definer: true,
              volatility: "s",
              config: ['search_path=""'],
              args: "p_host text, p_path text, p_release_id uuid",
              result,
            },
          ]);
        },
      );

      it.each([WORKER_FRAME, PROJECT_FRAME])(
        "%s may be executed by anon, authenticated and service_role, and not PUBLIC",
        async (signature) => {
          const rows = await read<{ grantees: string[] }>(
            `select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                       order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}') as grantees
               from pg_proc p, aclexplode(p.proacl) a
              where p.oid = $1::regprocedure
                and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner`,
            [signature],
          );

          expect(readRequiredRow(rows[0]).grantees).toEqual([
            "anon",
            "authenticated",
            "service_role",
          ]);
        },
      );

      it.each(FRAME_TABLES)(
        "leaves anon, and every role anon is a member of, no privilege on %s or any of its columns",
        async (table) => {
          const rows = await read(
            `select r.rolname, p.privilege
               from pg_roles r
              cross join unnest($2::text[]) as p(privilege)
              where pg_has_role('anon', r.oid, 'MEMBER')
                and (has_table_privilege(r.oid, ('public.' || $1)::regclass, p.privilege)
                     or (p.privilege in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                         and exists (select 1 from pg_attribute a
                                      where a.attrelid = ('public.' || $1)::regclass
                                        and a.attnum > 0 and not a.attisdropped
                                        and has_column_privilege(r.oid, a.attrelid, a.attnum, p.privilege))))`,
            [table, PRIVILEGES],
          );

          expect(rows).toEqual([]);
        },
      );

      it("records missionaries.id and funds.id as public on the public surface, and the frames' derived fields", async () => {
        const rows = await read<{
          key: string;
          surface: string;
          flags: string;
          category: string;
        }>(
          `select record_type || '.' || field_key as key, surface,
                  (case when visible then 'v' else '-' end) ||
                  (case when editable then 'e' else '-' end) ||
                  (case when exportable then 'x' else '-' end) as flags,
                  sensitivity_category::text as category
             from public.field_policies
            where tenant_id is null
              and (record_type, field_key) in (('missionaries', 'id'), ('funds', 'id'),
                   ('public_worker_frames', 'name'), ('public_worker_frames', 'updates'),
                   ('public_project_frames', 'name'))
            order by 1, 2`,
        );

        const flags = (key: string) =>
          Object.fromEntries(
            rows
              .filter((row) => row.key === key)
              .map((row) => [row.surface, `${row.flags} ${row.category}`]),
          );

        expect(flags("missionaries.id")).toEqual({
          mission_control: "ve- public",
          donor: "--- public",
          missionary: "--- public",
          public: "v-- public",
          export: "--- public",
        });
        expect(flags("funds.id")).toEqual({
          mission_control: "v-- public",
          donor: "--- public",
          missionary: "--- public",
          public: "v-- public",
          export: "--- public",
        });

        for (const [key, category] of [
          ["public_worker_frames.name", "contact"],
          ["public_worker_frames.updates", "public"],
          ["public_project_frames.name", "contact"],
        ] as const) {
          expect(flags(key), key).toEqual({
            mission_control: `--- ${category}`,
            donor: `--- ${category}`,
            missionary: `--- ${category}`,
            public: `v-- ${category}`,
            export: `--- ${category}`,
          });
        }
      });
    });
  },
);
