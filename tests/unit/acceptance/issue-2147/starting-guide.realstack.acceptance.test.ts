import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  GUIDE_CALLS,
  auditsOf,
  callGuide,
  disable,
  guideOrg,
  guideParams,
  guideSql,
  member,
  offered,
  publish,
  readMissionary,
  readStaff,
  save,
  stored,
  text,
} from "./starting-guide-harness";
import type { GuideOrg } from "./starting-guide-harness";

const NOT_OFFERED = { data: { outcome: "not_offered" }, error: null };
const REFUSED = { data: null, error: { code: "42501" } };

const committed = {
  tenants: Array.of<string>(),
  users: Array.of<string>(),
};

const SIGN_IN_TABLES = [
  "auth.sessions",
  "private.staff_session_proofs",
  "private.staff_sessions",
];

async function withTwoSessions(
  db: Client,
  run: (sessions: {
    org: GuideOrg;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);
  const org = await guideOrg(db);
  committed.tenants.push(org.tenant);
  committed.users.push(
    org.curator.user,
    org.colleague.user,
    org.missionary.user,
  );

  try {
    await s1.query("BEGIN");
    await save(s1, org.curator, text("First"), 0);
    await publish(s1, org.curator, 1);
    await launch(s1, "COMMIT");
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2147: the starting guide on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    it("offers nothing in an organization that never published, saved draft or not (AC28-R40-01)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );
        await expect(readStaff(db, org.curator)).resolves.toMatchObject({
          data: {
            revision: 0,
            state: "not_offered",
            draft: null,
            release_number: null,
            unpublished_changes: false,
          },
        });

        await expect(
          save(db, org.curator, text("Draft"), 0),
        ).resolves.toMatchObject({
          data: {
            outcome: "applied",
            current: {
              revision: 1,
              state: "not_offered",
              unpublished_changes: true,
            },
          },
        });
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );
        await expect(stored(db, org.tenant)).resolves.toEqual({
          revision: 1,
          releases: 0,
          disables: 0,
          audits: 0,
        });
      });
    });

    it("offers exactly the saved draft, and a later draft changes nothing the missionary reads (AC28-C43-01, AC28-C42-04)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await expect(offered(db, org)).resolves.toMatchObject({
          data: {
            outcome: "applied",
            release_number: 1,
            current: {
              state: "available",
              revision: 2,
              release_number: 1,
              unpublished_changes: false,
            },
          },
        });

        const first = {
          data: { outcome: "offered", guide: text("First") },
          error: null,
        };

        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          first,
        );

        await save(db, org.curator, text("Second"), 2);
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          first,
        );
        await expect(readStaff(db, org.curator)).resolves.toMatchObject({
          data: {
            state: "available",
            release_number: 1,
            unpublished_changes: true,
            draft: text("Second"),
          },
        });
      });
    });

    it("keeps two organizations apart, in the read and in every command", async () => {
      await inTx(db, async () => {
        const a = await guideOrg(db);
        const b = await guideOrg(db);
        await offered(db, a, "Alpha");
        await expect(readMissionary(db, b.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );

        for (const name of GUIDE_CALLS) {
          const who =
            name === "read_offered_starting_guide" ? b.missionary : b.curator;

          await expect(
            callGuide(db, who, name, {
              p_tenant_id: a.tenant,
              p_draft: text("Beta"),
              p_expected_revision: 2,
              p_release_number: 1,
              p_command_id: randomUUID(),
              p_correlation_id: randomUUID(),
            }),
            name,
          ).resolves.toMatchObject(REFUSED);
        }

        await expect(stored(db, a.tenant)).resolves.toMatchObject({
          revision: 2,
          releases: 1,
          disables: 0,
        });
        await expect(stored(db, b.tenant)).resolves.toMatchObject({
          revision: 0,
        });
      });
    });

    it("refuses every staff call to a donor, a missionary and staff without the right, and the reader to all but a missionary", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        const before = await stored(db, org.tenant);
        const donor = await member(db, org.tenant, "donor");

        for (const who of [
          donor,
          org.missionary,
          await staff(db, org, "finance"),
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
        ]) {
          await expect(readStaff(db, who)).resolves.toMatchObject(REFUSED);
          await expect(save(db, who, text("No"), 2)).resolves.toMatchObject(
            REFUSED,
          );
          await expect(publish(db, who, 2)).resolves.toMatchObject(REFUSED);
          await expect(disable(db, who, 1)).resolves.toMatchObject(REFUSED);
        }

        for (const who of [donor, org.curator]) {
          await expect(readMissionary(db, who)).resolves.toMatchObject(REFUSED);
        }

        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("refuses a curator whose right was taken away and a missionary whose membership ended", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        const before = await stored(db, org.tenant);
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [org.curator.assignment],
        );
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [org.missionary.assignment],
        );
        await expect(readStaff(db, org.curator)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(
          save(db, org.curator, text("No"), 2),
        ).resolves.toMatchObject(REFUSED);
        await expect(publish(db, org.curator, 2)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(disable(db, org.curator, 1)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("gives the second of two editors a conflict and keeps the first one's draft (AC28-C43-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await save(db, org.curator, text("Mine"), 0);
        await expect(
          save(db, org.colleague, text("Theirs"), 0),
        ).resolves.toMatchObject({
          data: { outcome: "stale", current: { revision: 1 } },
        });
        await expect(publish(db, org.colleague, 0)).resolves.toMatchObject({
          data: { outcome: "stale", release_number: null },
        });
        await expect(readStaff(db, org.colleague)).resolves.toMatchObject({
          data: { draft: text("Mine"), state: "not_offered" },
        });
      });
    });

    it("answers a publish whose answer was lost with its first result, also after another person's command (AC28-C43-05)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await save(db, org.curator, text("First"), 0);
        const lost = randomUUID();
        await publish(db, org.curator, 1, lost);
        await save(db, org.colleague, text("Theirs"), 2);
        const before = await stored(db, org.tenant);

        await expect(publish(db, org.curator, 1, lost)).resolves.toMatchObject({
          data: {
            outcome: "exact_replay",
            release_number: 1,
            current: {
              revision: 3,
              state: "available",
              unpublished_changes: true,
            },
          },
        });
        await expect(
          publish(db, org.colleague, 1, lost),
        ).resolves.toMatchObject({ data: { outcome: "semantic_conflict" } });
        await expect(publish(db, org.curator, 3, lost)).resolves.toMatchObject({
          data: { outcome: "semantic_conflict" },
        });
        await expect(disable(db, org.curator, 1, lost)).resolves.toMatchObject({
          data: { outcome: "semantic_conflict" },
        });
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("answers a repeated save and a repeated disable with their first result", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        const saving = randomUUID();
        await save(db, org.curator, text("First"), 0, saving);
        await expect(
          save(db, org.curator, text("First"), 0, saving),
        ).resolves.toMatchObject({
          data: { outcome: "exact_replay", current: { revision: 1 } },
        });
        await expect(
          save(db, org.curator, text("Other"), 0, saving),
        ).resolves.toMatchObject({ data: { outcome: "semantic_conflict" } });

        await publish(db, org.curator, 1);
        const disabling = randomUUID();
        await disable(db, org.curator, 1, disabling);
        await publish(db, org.colleague, 3);
        const before = await stored(db, org.tenant);
        await expect(
          disable(db, org.curator, 1, disabling),
        ).resolves.toMatchObject({
          data: {
            outcome: "exact_replay",
            release_number: 1,
            current: { state: "available", release_number: 2 },
          },
        });
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("refuses a command id that another kind of command already used", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);

        const [saving, publishing, disabling] = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ];

        await save(db, org.curator, text("First"), 0, saving);

        const conflicts = async (
          answer: ReturnType<typeof save | typeof publish | typeof disable>,
        ) => {
          const before = await stored(db, org.tenant);
          await expect(answer).resolves.toMatchObject({
            data: { outcome: "semantic_conflict" },
          });
          await expect(stored(db, org.tenant)).resolves.toEqual(before);
        };

        await conflicts(publish(db, org.curator, 1, saving));
        await publish(db, org.curator, 1, publishing);
        await conflicts(disable(db, org.curator, 1, saving));
        await conflicts(save(db, org.curator, text("Second"), 2, publishing));
        await disable(db, org.curator, 1, disabling);
        await conflicts(save(db, org.curator, text("Second"), 3, disabling));
      });
    });

    it("keeps every release and disable even from the owner of the tables", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await disable(db, org.curator, 1);
        await role(db, null);

        for (const table of [
          "workspace_guide_releases",
          "workspace_guide_disables",
        ]) {
          for (const sql of [
            `UPDATE public.${table} SET revision = 9`,
            `DELETE FROM public.${table}`,
            `TRUNCATE public.${table} CASCADE`,
          ]) {
            expect((await attempt(db, sql)).code, sql).toBe("23514");
          }
        }
      });
    });

    it("keeps a disabled guide disabled against an old save, an old publish and a retry, until somebody offers it again (AC28-C45-04, AC28-R40-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await save(db, org.curator, text("First"), 0);
        const lost = randomUUID();
        await publish(db, org.curator, 1, lost);
        await expect(disable(db, org.colleague, 1)).resolves.toMatchObject({
          data: {
            outcome: "applied",
            current: { state: "disabled", release_number: null, revision: 3 },
          },
        });

        await expect(
          save(db, org.curator, text("Old"), 2),
        ).resolves.toMatchObject({ data: { outcome: "stale" } });
        await expect(publish(db, org.curator, 2)).resolves.toMatchObject({
          data: { outcome: "stale" },
        });
        await expect(publish(db, org.curator, 1, lost)).resolves.toMatchObject({
          data: {
            outcome: "exact_replay",
            release_number: 1,
            current: { state: "disabled" },
          },
        });
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );

        await save(db, org.curator, text("Edited"), 3);
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );
        await expect(publish(db, org.curator, 4)).resolves.toMatchObject({
          data: {
            outcome: "applied",
            release_number: 2,
            current: { state: "available" },
          },
        });
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          { data: { outcome: "offered", guide: text("Edited") } },
        );
      });
    });

    it("disables with an unfinished draft that a colleague just saved, and never falls back to an older release (AC28-C45-01, AC28-C45-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await save(db, org.colleague, text("", { suggestions: [] }), 2);
        await expect(publish(db, org.curator, 3)).resolves.toMatchObject({
          data: {
            outcome: "draft_not_ready",
            release_number: null,
            current: { state: "available", release_number: 1 },
          },
        });
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          { data: { guide: text("First") } },
        );
        await expect(disable(db, org.curator, 1)).resolves.toMatchObject({
          data: { outcome: "applied", current: { state: "disabled" } },
        });
        await expect(publish(db, org.curator, 4)).resolves.toMatchObject({
          data: { outcome: "draft_not_ready", current: { state: "disabled" } },
        });
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );
        await expect(disable(db, org.curator, 1)).resolves.toMatchObject({
          data: { outcome: "stale" },
        });
      });
    });

    it("refuses the page's old revision after a colleague's save and a Disable (AC28-C43-03, AC28-C45-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await save(db, org.colleague, text("Theirs"), 2);
        await expect(disable(db, org.curator, 1)).resolves.toMatchObject({
          data: { outcome: "applied", current: { revision: 4 } },
        });

        for (const answer of [
          await publish(db, org.curator, 2),
          await save(db, org.curator, text("Mine"), 2),
        ]) {
          expect(answer).toMatchObject({
            data: {
              outcome: "stale",
              current: { state: "disabled", revision: 4 },
            },
          });
        }

        await expect(
          callGuide(db, org.curator, "read_workspace_guide"),
        ).resolves.toMatchObject({ data: { draft: text("Theirs") } });
        await expect(readMissionary(db, org.missionary)).resolves.toEqual(
          NOT_OFFERED,
        );
      });
    });

    it.each([
      ["no title", { title: " \u00A0\n" }],
      ["no suggestion", { suggestions: [] }],
      ["a blank heading", { suggestions: [{ heading: "\t", advice: "Do" }] }],
      ["blank advice", { suggestions: [{ heading: "Do", advice: " " }] }],
    ])("saves a draft with %s but does not offer it", async (_name, extra) => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await expect(
          save(db, org.curator, text("Draft", extra), 0),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });
        await expect(publish(db, org.curator, 1)).resolves.toMatchObject({
          data: { outcome: "draft_not_ready" },
        });
        await expect(stored(db, org.tenant)).resolves.toMatchObject({
          releases: 0,
          audits: 0,
        });
      });
    });

    it("counts Unicode characters, keeps text at the limit whole and refuses one more", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);

        const full = {
          title: "🕊".repeat(120),
          introduction: "é".repeat(1000),
          suggestions: Array.from({ length: 20 }, () => ({
            heading: "مرحبا".repeat(24),
            advice: "👍".repeat(2000),
          })),
        };

        await expect(save(db, org.curator, full, 0)).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        await publish(db, org.curator, 1);
        await expect(readMissionary(db, org.missionary)).resolves.toEqual({
          data: { outcome: "offered", guide: full },
          error: null,
        });

        for (const poison of [
          { ...full, title: `${full.title}x` },
          { ...full, introduction: `${full.introduction}x` },
          {
            ...full,
            suggestions: [...full.suggestions, { heading: "a", advice: "b" }],
          },
          text("x", {
            suggestions: [{ heading: "x".repeat(121), advice: "b" }],
          }),
          text("x", {
            suggestions: [{ heading: "a", advice: "x".repeat(2001) }],
          }),
          { ...full, url: "https://example.test" },
          {
            ...full,
            suggestions: [{ heading: "a", advice: "b", href: "/tasks" }],
          },
          { ...full, title: 4 },
          { title: "a" },
          [],
        ]) {
          await expect(
            callGuide(db, org.curator, "save_workspace_guide_draft", {
              p_draft: poison,
              p_expected_revision: 2,
              p_command_id: randomUUID(),
            }),
          ).resolves.toMatchObject({ error: { code: "22023" } });
        }
      });
    });

    it("records who, which release and the change of state, and no guide text", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org, "Secretword");
        await disable(db, org.colleague, 1);
        await publish(db, org.curator, 3);
        const audits = await auditsOf(db, org.tenant);
        expect(audits).toMatchObject([
          {
            user_id: org.curator.user,
            action: "workspace_guide_published",
            resource_type: "workspace_guide",
            resource_id: "1",
            details: {
              assignment_id: org.curator.assignment,
              release_number: 1,
              from_state: "not_offered",
              to_state: "available",
            },
          },
          {
            user_id: org.colleague.user,
            action: "workspace_guide_disabled",
            resource_id: "1",
            details: { from_state: "available", to_state: "disabled" },
          },
          {
            user_id: org.curator.user,
            action: "workspace_guide_published",
            resource_id: "2",
            details: { from_state: "disabled", to_state: "available" },
          },
        ]);
        expect(JSON.stringify(audits)).not.toContain("Secretword");
      });
    });

    it("changes nothing when the audit row cannot be written (AC28-C43-04)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await save(db, org.curator, text("Second"), 2);
        const before = await stored(db, org.tenant);
        await role(db, null);
        await db.query(
          `CREATE FUNCTION pg_temp.refuse_audit() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'audit store is down' USING ERRCODE = '53100'; END $$`,
        );
        await db.query(
          "CREATE TRIGGER refuse_audit BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_audit()",
        );
        await expect(publish(db, org.curator, 3)).resolves.toMatchObject({
          error: { code: "53100" },
        });
        await expect(disable(db, org.curator, 1)).resolves.toMatchObject({
          error: { code: "53100" },
        });
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          { data: { guide: text("First") } },
        );
      });
    });

    it("closes the tables to every request role, and releases and disables to change by the guard too", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await disable(db, org.curator, 1);

        for (const table of [
          "workspace_guides",
          "workspace_guide_releases",
          "workspace_guide_disables",
        ]) {
          const statements = [
            `SELECT * FROM public.${table}`,
            `INSERT INTO public.${table} (tenant_id) VALUES ('${org.tenant}')`,
            `UPDATE public.${table} SET revision = 9`,
            `DELETE FROM public.${table}`,
          ];

          for (const sql of statements) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
                "42501",
              );
            }

            expect((await asCaller(db, org.curator, sql)).code, sql).toBe(
              "42501",
            );
          }

          await role(db, "tenant_guard");
          expect((await attempt(db, `DELETE FROM public.${table}`)).code).toBe(
            "42501",
          );
        }

        await role(db, "tenant_guard");

        for (const table of [
          "workspace_guide_releases",
          "workspace_guide_disables",
        ]) {
          expect(
            (await attempt(db, `UPDATE public.${table} SET revision = 9`)).code,
            table,
          ).toBe("42501");
        }

        for (const name of GUIDE_CALLS) {
          for (const denied of ["anon", "service_role"]) {
            await role(db, denied);
            const params = guideParams(name, { p_tenant_id: org.tenant });
            expect(
              (await attempt(db, guideSql(name), params)).code,
              `${denied}: ${name}`,
            ).toBe("42501");
          }
        }
      });
    });

    it("writes nothing when staff or a missionary reads (AC28-C41-05, AC28-R39-03)", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await role(db, null);

        const writes = async () =>
          (
            await db.query<{ name: string; writes: string }>(
              `SELECT schemaname || '.' || relname AS name,
                      n_tup_ins + n_tup_upd + n_tup_del AS writes
                 FROM pg_catalog.pg_stat_xact_user_tables
                WHERE n_tup_ins + n_tup_upd + n_tup_del > 0
                  AND schemaname || '.' || relname <> ALL ($1::text[])
                ORDER BY 1`,
              [SIGN_IN_TABLES],
            )
          ).rows;

        const before = await writes();
        await readMissionary(db, org.missionary);
        await readStaff(db, org.curator);
        await expect(writes()).resolves.toEqual(before);
      });
    });

    it("refuses every call in a suspended organization", async () => {
      await inTx(db, async () => {
        const org = await guideOrg(db);
        await offered(db, org);
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [org.tenant],
        );
        await expect(readMissionary(db, org.missionary)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(publish(db, org.curator, 2)).resolves.toMatchObject(
          REFUSED,
        );
      });
    });

    it("gives the reader the whole old guide until a running publish commits, then the whole new one (AC28-C43-02)", async () => {
      await withTwoSessions(db, async ({ org, s1, s2 }) => {
        await save(s1, org.curator, text("Second"), 2);
        await publish(s1, org.curator, 3);
        await expect(readMissionary(s2, org.missionary)).resolves.toMatchObject(
          { data: { guide: text("First") } },
        );
        await launch(s1, "COMMIT");
        await expect(readMissionary(s2, org.missionary)).resolves.toMatchObject(
          { data: { guide: text("Second") } },
        );
      });
    });

    it("lets a disable win over the publish that waited for it", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await disable(s1, org.curator, 1);
        const waiting = publish(s2, org.colleague, 2);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "stale", current: { state: "disabled" } },
        });
        await s2.query("COMMIT");
        await expect(stored(db, org.tenant)).resolves.toEqual({
          revision: 3,
          releases: 1,
          disables: 1,
          audits: 2,
        });
      });
    });

    it("tells a disable that waited behind a publish that another release is offered now", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await publish(s1, org.curator, 2);
        const waiting = disable(s2, org.colleague, 1);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: {
            outcome: "stale",
            current: { state: "available", release_number: 2 },
          },
        });
      });
    });

    it("refuses a publish that was waiting while the curator's right was taken away", async () => {
      await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
        await s1.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [org.curator.assignment],
        );
        const waiting = publish(s2, org.curator, 2);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject(REFUSED);
        await s2.query("COMMIT");
        await expect(stored(db, org.tenant)).resolves.toMatchObject({
          releases: 1,
        });
      });
    });
  },
);
