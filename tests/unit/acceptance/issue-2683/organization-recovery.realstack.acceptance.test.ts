import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { runCli } from "../../../../scripts/ops/organization-recovery.mts";
import { connectDatabase } from "../../../../scripts/ops/organization-recovery/database.mts";
import { planSchema } from "../../../../scripts/ops/organization-recovery/updates.mts";
import type { Plan } from "../../../../scripts/ops/organization-recovery/updates.mts";
import {
  dumpDatabase,
  restoreIntoNewServer,
} from "../../../../scripts/verify/backup-restore-proof.mjs";
import {
  approveSql,
  rejectSql,
  reviewedAsStandardSql,
  submitSql,
  withdrawSql,
} from "../issue-2680/harness";
import {
  removeTenantsAndLogins,
  tenantTables,
} from "../issue-2681/money-proofs-lane-harness";
import { readRowId, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  person,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import { rowsOf, skippableGift } from "../issue-2685/al813-skip-harness";
import type { Caller, Gift } from "../issue-2685/al813-skip-harness";
import { donorStops } from "../issue-2685/monthly-requests-harness";

const LONG = 240_000;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

async function committed<T>(db: Client, work: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    const result = await work();
    await db.query("COMMIT");

    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

async function connected(url: string) {
  const db = new Client({ connectionString: url });
  await db.connect();

  return db;
}

async function rowsOfOrganization(db: Client, tenant: string) {
  const { rows } = await db.query(
    [
      "SELECT 'public.tenants' AS name, t::text AS content FROM public.tenants AS t WHERE id = $1",
      ...(await tenantTables(db)).map(
        (table) =>
          `SELECT '${table}', t::text FROM ${table} AS t WHERE tenant_id = $1`,
      ),
    ].join(" UNION ALL "),
    [tenant],
  );

  return z
    .array(z.object({ name: z.string(), content: z.string() }))
    .parse(rows)
    .map(({ name, content }) => `${name} ${content}`)
    .sort();
}

const tablesOf = (rows: string[]) => [
  ...new Set(rows.map((row) => row.slice(0, row.indexOf(" ")))),
];

const without = (rows: string[], others: string[]) => {
  const known = new Set(others);

  return rows.filter((row) => !known.has(row));
};

test.runIf(ADMIN_URL)(
  "the organization inventory excludes private check-ins and their receipts",
  async () => {
    const database = await connectDatabase(ADMIN_URL);

    try {
      const tables = (await database.tables()).map(({ name }) => name);
      expect(tables).toContain("public.posts");
      expect(tables).not.toContain("private.check_in_drafts");
      expect(tables).not.toContain("private.check_in_draft_operations");
    } finally {
      await database.close();
    }
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2914: one organization gets its lost updates back from a backup",
  { timeout: LONG },
  () => {
    let db: Client;
    let copy: Awaited<ReturnType<typeof restoreIntoNewServer>> | undefined;
    let folder = "";
    let A: Side;
    let B: Side;
    let gift: Gift;
    let neighbour: Gift;
    let reviewer: Staff;
    let otherReviewer: Staff;
    let guest = "";
    let tenants: string[] = [];
    let answer = "";

    let updates: Record<
      | "harvest"
      | "moving"
      | "refused"
      | "withdrawn"
      | "waiting"
      | "stays"
      | "old"
      | "authorless"
      | "neighbours",
      string
    >;

    async function act(who: Caller, sql: string) {
      const done = await committed(db, () => asCaller(db, who, sql));
      expect(done.ok, done.message).toBe(true);

      return done.rows[0];
    }

    const submit = async (who: Caller, title: string) =>
      readRowId(await act(who, submitSql(who.tenant, null, title)));

    const approve = (who: Caller, update: string) =>
      act(who, approveSql(who.tenant, update, 1));

    async function comment(
      who: { user: string; tenant: string },
      update: string,
      content: string,
      parent: string | null = null,
    ) {
      const [row] = await rowsOf(
        db,
        "SELECT public.atomic_add_post_comment($1, $2, $3, $4, $5) ->> 'comment_id' AS id",
        [update, who.user, who.tenant, content, parent],
      );

      return readRowId(row);
    }

    const react = async (
      who: { user: string; tenant: string },
      update: string,
      command: "atomic_like_post" | "atomic_pray_for_post",
    ) =>
      await rowsOf(db, `SELECT public.${command}($1, $2, $3)`, [
        update,
        who.user,
        who.tenant,
      ]);

    const remove = (who: Caller, update: string) =>
      act(
        who,
        `SELECT public.delete_own_ministry_update('${who.tenant}', '${update}', NULL, NULL)`,
      );

    const updateRow = async (update: string) => {
      const [row] = await rowsOf(
        db,
        `SELECT title, content, review_state, review_reason, reviewed_by, worker_withheld,
                comment_count, like_count, prayer_count,
                (SELECT array_agg(c.id ORDER BY c.created_at) FROM public.post_comments AS c WHERE c.post_id = p.id) AS comments,
                (SELECT count(*)::int FROM public.post_likes AS l WHERE l.post_id = p.id) AS likes,
                (SELECT count(*)::int FROM public.post_prayers AS l WHERE l.post_id = p.id) AS prayers
           FROM public.posts AS p WHERE id = $1`,
        [update],
      );

      return row;
    };

    async function runOn(live: string, ...args: string[]) {
      const lines: string[] = [];

      const status = await runCli(
        [...args, "--copy-url-env", "COPY", "--live-url-env", "LIVE"],
        {
          env: { ...process.env, COPY: copy?.url, LIVE: live },
          log: (line) => {
            lines.push(line);
          },
        },
      );

      return [...lines, `exit ${status}`].join("\n");
    }

    const run = async (...args: string[]) => await runOn(ADMIN_URL, ...args);

    async function planFile(plan: Plan) {
      const file = path.join(folder, `${randomUUID()}.json`);
      await writeFile(file, JSON.stringify(plan));

      return file;
    }

    const putBack = async (plan: Plan, ...options: string[]) =>
      await run("put-back", "--plan", await planFile(plan), ...options);

    const naming = (organization: string, ...ids: string[]): Plan => ({
      organization,
      updates: ids.map((id) => ({
        id,
        title: null,
        written: null,
        deleted: null,
        deletedBy: null,
      })),
    });

    beforeAll(async () => {
      folder = await mkdtemp(path.join(tmpdir(), "al2914-"));
      db = await connected(ADMIN_URL);
      await committed(db, async () => {
        ({ A, B } = await seedTwoTenants(db));
        tenants = [A.tenant, B.tenant];
        gift = await skippableGift(db, { sides: { A, B } });
        neighbour = await skippableGift(db, { sides: { A: B, B: A } });
        reviewer = await staff(db, A, "admin");
        otherReviewer = await staff(db, B, "admin");
        guest = (await person(db, A)).user;
      });

      for (const [who, by] of [
        [gift.missionary, reviewer],
        [neighbour.missionary, otherReviewer],
      ] as const) {
        const [link] = await rowsOf(
          db,
          "SELECT party_id FROM public.account_links WHERE user_id = $1",
          [who.user],
        );

        await act(
          by,
          reviewedAsStandardSql(who.tenant, readText(link?.party_id)),
        );
      }

      const { donor, missionary } = gift;

      updates = {
        harvest: await submit(missionary, "Harvest"),
        moving: await submit(missionary, "Moving house"),
        refused: await submit(missionary, "Refused"),
        withdrawn: await submit(missionary, "Withdrawn"),
        waiting: await submit(missionary, "Waiting"),
        stays: await submit(missionary, "Stays"),
        old: randomUUID(),
        authorless: randomUUID(),
        neighbours: await submit(neighbour.missionary, "Next door"),
      };
      await approve(reviewer, updates.harvest);
      await approve(reviewer, updates.moving);
      await approve(reviewer, updates.withdrawn);
      await approve(reviewer, updates.stays);
      await approve(otherReviewer, updates.neighbours);
      await act(
        reviewer,
        rejectSql(A.tenant, updates.refused, 1, "Names a village"),
      );

      await rowsOf(
        db,
        `INSERT INTO public.posts (id, tenant_id, author_user_id, title, media, created_at)
         VALUES ($1, $3, $4, 'Old', '[{"size": 12345678901234567890}]', now()), ($2, $3, NULL, 'No author', '[]', now() + interval '1 second')`,
        [updates.old, updates.authorless, A.tenant, missionary.user],
      );
      await rowsOf(
        db,
        "UPDATE public.posts SET review_state = 'rejected', review_reason = 'From before the audit log' WHERE id = $1",
        [updates.old],
      );

      const thread = await comment(donor, updates.harvest, "Rude");
      await comment(missionary, updates.harvest, "Please don't", thread);
      answer = await comment(donor, updates.harvest, "We pray for you");
      await comment(
        { user: guest, tenant: A.tenant },
        updates.harvest,
        "From a login that goes",
      );
      await react(donor, updates.harvest, "atomic_like_post");
      await react(missionary, updates.harvest, "atomic_pray_for_post");
      await react(donor, updates.stays, "atomic_like_post");
      await comment(neighbour.donor, updates.neighbours, "Good news");

      const dump = dumpDatabase(ADMIN_URL);
      copy = await restoreIntoNewServer(dump).finally(() => dump.remove());

      await act(
        reviewer,
        `SELECT public.delete_admin_post_comment_thread('${A.tenant}', '${thread}', NULL, NULL)`,
      );

      await act(
        reviewer,
        withdrawSql(A.tenant, updates.withdrawn, "Puts the worker at risk"),
      );

      for (const update of [
        "harvest",
        "moving",
        "refused",
        "withdrawn",
        "waiting",
      ] as const) {
        await remove(missionary, updates[update]);
      }

      await rowsOf(db, "DELETE FROM public.posts WHERE id = ANY ($1)", [
        [updates.old, updates.authorless],
      ]);
      await rowsOf(
        db,
        `WITH draft AS (
           INSERT INTO private.check_in_drafts
             (tenant_id, user_id, body, revision, operation_id, operation_days, saved_at, kept_until)
           VALUES ($1, $2, 'For nobody else', gen_random_uuid(), gen_random_uuid(), 90, now(), now() + interval '90 days')
           RETURNING tenant_id, user_id, draft_id, kept_until
         )
         INSERT INTO private.check_in_draft_operations (tenant_id, user_id, draft_id, operation_id, expires_at)
         SELECT tenant_id, user_id, draft_id, gen_random_uuid(), kept_until FROM draft`,
        [A.tenant, gift.missionary.user],
      );

      await rowsOf(db, "DELETE FROM auth.users WHERE id = $1", [guest]);
      await comment(donor, updates.stays, "Written after the backup");
      await submit(missionary, "Written after the backup");
      await rowsOf(
        db,
        "UPDATE public.donors SET name = 'Corrected name' WHERE id = $1",
        [gift.donorId],
      );
      await comment(neighbour.donor, updates.neighbours, "More good news");
      await react(neighbour.donor, updates.neighbours, "atomic_like_post");
      await submit(neighbour.missionary, "Next door, after the backup");
      await committed(db, () => donorStops(db, neighbour));
    }, LONG);

    afterAll(async () => {
      copy?.stop();
      await rm(folder, { recursive: true, force: true });

      const logins = z
        .array(z.object({ id: z.string() }))
        .parse(
          (
            await db.query(
              "SELECT DISTINCT user_id AS id FROM authz.memberships WHERE tenant_id = ANY ($1::uuid[])",
              [tenants],
            )
          ).rows,
        );

      await removeTenantsAndLogins(db, {
        tenants,
        users: logins.map((login) => login.id),
      });
      await db.end();
    }, LONG);

    it("puts back what a person chose, while a donor stops a gift, and leaves the other organization as it was", async () => {
      const mine = await rowsOfOrganization(db, A.tenant);
      const theirs = await rowsOfOrganization(db, B.tenant);
      expect(theirs.length).toBeGreaterThan(10);

      const file = path.join(folder, "plan.json");

      const compared = await run(
        "compare",
        "--organization",
        A.tenant,
        "--plan",
        file,
      );

      expect(compared).toContain("- public.posts: 7 missing, 1 changed, 1 new");
      expect(compared).toContain(
        "- public.post_comments: 4 missing, 0 changed, 1 new",
      );
      expect(compared).toContain(
        "- public.donors: 0 missing, 1 changed, 0 new",
      );
      expect(compared).not.toContain("only in the copy");
      expect(compared).toContain("Missing ministry updates: 7");
      expect(compared).toContain("without the website's pages and check-ins");
      expect(compared).not.toMatch(/check_in/u);

      const plan = planSchema.parse(JSON.parse(await readFile(file, "utf-8")));
      expect(plan.organization).toBe(A.tenant);
      expect(
        plan.updates.map(({ title, deleted, deletedBy }) => [
          title,
          deleted !== null,
          deletedBy,
        ]),
      ).toEqual([
        ...["Harvest", "Moving house", "Refused", "Withdrawn", "Waiting"].map(
          (title) => [title, true, gift.missionary.user],
        ),
        ["Old", false, null],
        ["No author", false, null],
      ]);
      await expect(
        run("compare", "--organization", A.tenant, "--plan", file),
      ).rejects.toThrow("exists already");

      const chosen = {
        ...plan,
        updates: plan.updates.filter(({ id }) => id !== updates.moving),
      };

      const brought = "5 updates, 1 comment, 2 reactions";
      await expect(putBack(chosen)).resolves.toContain(
        `Would put back: ${brought}`,
      );
      await expect(rowsOfOrganization(db, A.tenant)).resolves.toEqual(mine);

      const other = await connected(ADMIN_URL);

      try {
        await other.query("BEGIN");
        await other.query(
          "INSERT INTO public.posts (id, tenant_id) VALUES ($1, $2)",
          [updates.waiting, A.tenant],
        );
        const repair = putBack(chosen, "--apply");
        await expect
          .poll(
            async () =>
              (
                await rowsOf(
                  db,
                  "SELECT 1 FROM pg_stat_activity WHERE application_name = 'organization-recovery' AND wait_event_type = 'Lock'",
                )
              ).length,
            { timeout: 8000 },
          )
          .toBe(1);
        await expect(updateRow(updates.harvest)).resolves.toBeDefined();
        await committed(db, async () => {
          await db.query("SET LOCAL lock_timeout = '1s'");
          await donorStops(db, gift);
        });
        await other.query("ROLLBACK");

        const report = await repair;
        expect(report).toContain(`Put back: ${brought}`);
        expect(report).toContain(
          `There already: 0\nNot put back: 1\n- ${updates.authorless}: Its author isn't known, so staff could not approve it.`,
        );
        expect(report).toContain("the login is gone: 3");
        expect(report).toContain("exit 1");
      } finally {
        await other.end();
      }

      await expect(updateRow(updates.harvest)).resolves.toEqual({
        title: "Harvest",
        content: "Harvest body",
        review_state: "submitted",
        review_reason: null,
        reviewed_by: null,
        worker_withheld: false,
        comment_count: 1,
        like_count: 1,
        prayer_count: 1,
        comments: [answer],
        likes: 1,
        prayers: 1,
      });
      await expect(updateRow(updates.refused)).resolves.toMatchObject({
        review_state: "rejected",
        review_reason: "Names a village",
        reviewed_by: reviewer.user,
      });
      await expect(updateRow(updates.withdrawn)).resolves.toMatchObject({
        review_state: "withdrawn",
        review_reason: "Puts the worker at risk",
        reviewed_by: reviewer.user,
      });
      await expect(updateRow(updates.old)).resolves.toMatchObject({
        review_state: "rejected",
        review_reason: "From before the audit log",
      });
      await expect(updateRow(updates.waiting)).resolves.toMatchObject({
        review_state: "submitted",
      });

      const older = await connected(copy?.url ?? "");

      try {
        const exact =
          "SELECT media::text, created_at::text, updated_at::text FROM public.posts WHERE id = $1";

        const [before] = await rowsOf(older, exact, [updates.old]);
        expect(before?.media).toContain("12345678901234567890");
        await expect(rowsOf(db, exact, [updates.old])).resolves.toEqual([
          before,
        ]);
      } finally {
        await older.end();
      }

      await expect(updateRow(updates.moving)).resolves.toBeUndefined();
      await expect(
        rowsOf(
          db,
          "SELECT commitment_status FROM public.recurring_groups WHERE id = $1",
          [gift.group],
        ),
      ).resolves.toEqual([{ commitment_status: "stop_pending" }]);

      const now = await rowsOfOrganization(db, A.tenant);
      const isGift = (row: string) => row.startsWith("public.recurring_");
      expect(without(mine, now).filter((row) => !isGift(row))).toEqual([]);
      expect(
        tablesOf(without(now, mine).filter((row) => !isGift(row))),
      ).toEqual([
        "public.audit_logs",
        "public.post_comments",
        "public.post_likes",
        "public.post_prayers",
        "public.posts",
      ]);
      await expect(rowsOfOrganization(db, B.tenant)).resolves.toEqual(theirs);

      await expect(putBack(chosen, "--apply")).resolves.toContain(
        "Put back: 0 updates, 0 comments, 0 reactions\nThere already: 5",
      );
      await expect(rowsOfOrganization(db, A.tenant)).resolves.toEqual(now);
      await approve(reviewer, updates.harvest);
    });

    it("shows nothing before staff approve it, and adds it once when two repairs run", async () => {
      await act(
        reviewer,
        `SELECT public.set_publication_policy('${A.tenant}', (SELECT ministry_assignment_id FROM public.posts WHERE id = '${updates.harvest}'), 'update', 'automatic', 'Trusted writer')`,
      );
      const plan = naming(A.tenant, updates.moving);

      const answers = await Promise.all([
        putBack(plan, "--apply"),
        putBack(plan, "--apply"),
      ]);

      expect(
        answers
          .join("\n")
          .match(/There already: \d/g)
          ?.sort(),
      ).toEqual(["There already: 0", "There already: 1"]);
      await expect(updateRow(updates.moving)).resolves.toMatchObject({
        review_state: "submitted",
        review_reason: null,
      });
      await expect(
        rowsOf(
          db,
          "SELECT 1 FROM public.audit_logs WHERE resource_id = $1 AND action = 'ministry_update.put_back'",
          [updates.moving],
        ),
      ).resolves.toHaveLength(1);
    });

    it("refuses another organization's update and an organization it doesn't know", async () => {
      await remove(gift.missionary, updates.waiting);
      const theirs = await rowsOfOrganization(db, B.tenant);

      const report = await putBack(
        naming(A.tenant, updates.neighbours, updates.waiting),
        "--apply",
      );

      expect(report).toContain("Put back: 1 update,");
      expect(report).toContain(
        `Not put back: 1\n- ${updates.neighbours}: The copy has no such update of this organization.`,
      );
      expect(report).toContain("exit 1");
      await expect(rowsOfOrganization(db, B.tenant)).resolves.toEqual(theirs);
      await expect(
        putBack(naming(randomUUID(), updates.waiting), "--apply"),
      ).resolves.toContain("The live database has no such organization.");
      await expect(
        run(
          "compare",
          "--organization",
          randomUUID(),
          "--plan",
          path.join(folder, "none.json"),
        ),
      ).rejects.toThrow("The copy has no such organization.");
    });

    it("refuses one database under two addresses", async () => {
      const address = new URL(copy?.url ?? "");
      address.hostname = "localhost";
      await expect(
        runOn(
          address.toString(),
          "compare",
          "--organization",
          A.tenant,
          "--plan",
          path.join(folder, "same.json"),
        ),
      ).rejects.toThrow("The copy and the live database are the same.");
    });

    it("hides the updates of a worker who is protected now", async () => {
      await remove(gift.missionary, updates.waiting);
      await rowsOf(
        db,
        `UPDATE public.parties SET do_not_publish = true
          WHERE id = (SELECT party_id FROM public.account_links WHERE user_id = $1)`,
        [gift.missionary.user],
      );
      await putBack(naming(A.tenant, updates.waiting), "--apply");
      await expect(updateRow(updates.waiting)).resolves.toMatchObject({
        worker_withheld: true,
      });
    });

    it("works for a suspended organization, and with a copy from before a migration", async () => {
      await remove(gift.missionary, updates.waiting);
      const older = await connected(copy?.url ?? "");

      try {
        await older.query(
          `ALTER TABLE public.posts DROP COLUMN updated_at CASCADE;
           ALTER TABLE public.donor_feed_preferences RENAME TO old_preferences`,
        );
      } finally {
        await older.end();
      }

      const compared = await run(
        "compare",
        "--organization",
        A.tenant,
        "--plan",
        path.join(folder, "older.json"),
      );

      expect(compared).toContain(
        "- public.donor_feed_preferences: not in the copy",
      );
      expect(compared).toContain("- public.old_preferences: only in the copy");

      const setStatus = (status: string) =>
        rowsOf(db, "UPDATE public.tenants SET status = $2 WHERE id = $1", [
          A.tenant,
          status,
        ]);

      await setStatus("suspended");
      await expect(
        putBack(naming(A.tenant, updates.waiting), "--apply"),
      ).resolves.toContain("Put back: 1 update,");
      await setStatus("active");
    });

    it("refuses a login that row security would hide records from", async () => {
      const login = `al2914_${randomUUID().slice(0, 8)}`;
      const address = new URL(ADMIN_URL);
      address.username = login;
      address.password = login;
      await db.query(`CREATE ROLE ${login} LOGIN PASSWORD '${login}'`);

      try {
        await expect(
          runOn(
            address.toString(),
            "compare",
            "--organization",
            A.tenant,
            "--plan",
            path.join(folder, "hidden.json"),
          ),
        ).rejects.toThrow("The database login can't read every record.");
      } finally {
        await db.query(`DROP ROLE ${login}`);
      }
    });

    it("leaves a closed organization closed", async () => {
      await remove(gift.missionary, updates.waiting);
      await committed(db, async () => {
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.tenants SET status = 'closed' WHERE id = $1",
          [A.tenant],
        );
      });
      await expect(
        putBack(naming(A.tenant, updates.waiting), "--apply"),
      ).resolves.toContain("The organization is closed, and it stays closed.");
      await expect(updateRow(updates.waiting)).resolves.toBeUndefined();
    });
  },
);
