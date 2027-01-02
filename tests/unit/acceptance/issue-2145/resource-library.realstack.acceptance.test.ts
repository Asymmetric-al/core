import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { filesFrom, newestFirst } from "../issue-1133/field-files";
import { migration } from "../issue-2675/harness";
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
import { auditsOf, member } from "../issue-2147/starting-guide-harness";
import {
  filesFrom as booksFilesFrom,
  NAMES_MIGRATIONS,
} from "../issue-3702/books-files";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  LIBRARY_CALLS,
  callLibrary,
  find,
  libraryOrg,
  libraryParams,
  librarySql,
  offeredPage,
  open,
  publish,
  published,
  readAll,
  readOne,
  resource,
  save,
  stored,
  withdraw,
} from "./resource-library-harness";
import type { LibraryOrg } from "./resource-library-harness";

const MIGRATIONS = path.resolve(
  import.meta.dirname,
  "../../../../supabase/migrations",
);

const MIGRATION = "20270357296000_al2145_resource_library.sql";

const LATER_MIGRATIONS = [
  ...newestFirst(
    booksFilesFrom("20270357366772_al3702_dispute_above_balance.sql"),
    [
      "20270357352690_al3702_donor_terms.sql",
      "20270357366140_al3702_missionary_gifts.sql",
      "20270357366770_al3702_dispute_program_fund.sql",
      "20270357366771_al3702_books_locks_and_speed.sql",
      "20270357366784_al695_missionary_words.sql",
    ],
    filesFrom("20270357366789_al1153_support_publication.sql"),
  ),
  "20270357366768_al1184_expense_program.sql",
  path.basename(migration("_al2983_finance_approvals")),
  path.basename(migration("_al1137_people_and_access")),
  "20270357352670_al1063_accounting_release.sql",
  "20270357348000_al3702_accounting_periods.sql",
];

const WITHOUT_NAMES = LATER_MIGRATIONS.toReversed().filter(
  (file) => !NAMES_MIGRATIONS.some((name) => name === file),
);

const insideOneTransaction = (file: string) =>
  readFileSync(path.join(MIGRATIONS, file), "utf-8")
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const REFUSED = { data: null, error: { code: "42501" } };
const INVALID = { data: null, error: { code: "22023" } };
const NOT_AVAILABLE = { data: { outcome: "not_available" }, error: null };

const NOTHING = {
  offered: false,
  titles: [],
  categories: [],
  total: 0,
  next: null,
};

const TABLES = [
  "workspace_resources",
  "workspace_resource_publications",
  "workspace_resource_withdrawals",
];

const APPEND_ONLY = TABLES.slice(1);

const MISSIONARY_CALLS = new Set([
  "read_offered_resources",
  "read_offered_resource",
]);

const SIGN_IN_TABLES = [
  "auth.sessions",
  "private.staff_session_proofs",
  "private.staff_sessions",
];

const committed = {
  tenants: Array.of<string>(),
  users: Array.of<string>(),
};

async function withTwoSessions(
  db: Client,
  run: (sessions: {
    org: LibraryOrg;
    id: string;
    s1: Client;
    s2: Client;
    pid: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: ADMIN_URL });
  const s2 = new Client({ connectionString: ADMIN_URL });
  await Promise.all([s1.connect(), s2.connect()]);
  const org = await libraryOrg(db);
  committed.tenants.push(org.tenant);
  committed.users.push(
    org.curator.user,
    org.colleague.user,
    org.missionary.user,
  );

  try {
    await s1.query("BEGIN");
    const id = await published(s1, org, "First");
    await launch(s1, "COMMIT");
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({ org, id, s1, s2, pid: await pidOf(s2) });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}

const expectNothing = async (db: Client, org: LibraryOrg) =>
  await inTx(db, async () => {
    await expect(offeredPage(db, org.missionary)).resolves.toEqual(NOTHING);
  });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2145: the resource library on the real database",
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

    it("offers nothing until a curator publishes, saved draft or not (AC28-C40-02)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();
        await expect(readOne(db, org.curator, id)).resolves.toMatchObject({
          data: { revision: 0, state: "unpublished", draft: null },
        });
        await expect(
          save(db, org.curator, id, resource("Draft"), 0),
        ).resolves.toMatchObject({
          data: {
            outcome: "applied",
            current: {
              revision: 1,
              state: "unpublished",
              unpublished_changes: true,
            },
          },
        });
        await expect(offeredPage(db, org.missionary)).resolves.toEqual(NOTHING);
        await expect(open(db, org.missionary, id)).resolves.toEqual(
          NOT_AVAILABLE,
        );
      });
    });

    it("offers exactly the reviewed text, and a later draft only after the next publish (AC28-C39-02)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        const { audience: _, ...text } = resource("First");

        const first = {
          data: { outcome: "offered", resource: { ...text, id } },
          error: null,
        };

        await expect(open(db, org.missionary, id)).resolves.toEqual(first);
        await expect(find(db, org.missionary)).resolves.toMatchObject({
          data: { offered: true, resources: [{ ...text, id }], total: 1 },
        });

        await save(db, org.colleague, id, resource("Second"), 2);
        await expect(open(db, org.missionary, id)).resolves.toEqual(first);
        await expect(publish(db, org.curator, id, 2)).resolves.toMatchObject({
          data: { outcome: "stale" },
        });
        await expect(open(db, org.missionary, id)).resolves.toEqual(first);
        await expect(publish(db, org.curator, id, 3)).resolves.toMatchObject({
          data: {
            outcome: "applied",
            current: { state: "published", unpublished_changes: false },
          },
        });
        await expect(open(db, org.missionary, id)).resolves.toMatchObject({
          data: { resource: { title: "Second" } },
        });
      });
    });

    it("keeps two organizations apart, in every read and every command", async () => {
      await inTx(db, async () => {
        const a = await libraryOrg(db);
        const b = await libraryOrg(db);
        const id = await published(db, a, "Alpha");
        const before = await stored(db, a.tenant);
        await expect(offeredPage(db, b.missionary)).resolves.toEqual(NOTHING);
        await expect(open(db, b.missionary, id)).resolves.toEqual(
          NOT_AVAILABLE,
        );
        await expect(readOne(db, b.curator, id)).resolves.toMatchObject({
          data: { revision: 0, draft: null },
        });
        await expect(readAll(db, b.curator)).resolves.toMatchObject({
          data: { total: 0, resources: [] },
        });

        for (const name of LIBRARY_CALLS) {
          await expect(
            callLibrary(
              db,
              MISSIONARY_CALLS.has(name) ? b.missionary : b.curator,
              name,
              {
                p_tenant_id: a.tenant,
                p_resource_id: id,
                p_draft: resource("Beta"),
                p_expected_revision: 2,
                p_accessible_confirmed: true,
                p_sharing_confirmed: true,
                p_command_id: randomUUID(),
                p_correlation_id: randomUUID(),
              },
            ),
            name,
          ).resolves.toMatchObject(REFUSED);
        }

        await expect(stored(db, a.tenant)).resolves.toEqual(before);
      });
    });

    it("gives staff calls to the curator alone and the library to a live missionary alone", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        const before = await stored(db, org.tenant);
        const donor = await member(db, org.tenant, "donor");
        const former = await member(db, org.tenant, "missionary");
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [former.assignment],
        );
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [org.colleague.assignment],
        );

        for (const who of [
          donor,
          former,
          org.missionary,
          org.colleague,
          await staff(db, org, "finance"),
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
        ]) {
          for (const answer of [
            await readAll(db, who),
            await readOne(db, who, id),
            await save(db, who, id, resource("No"), 2),
            await publish(db, who, id, 2),
            await withdraw(db, who, id),
          ]) {
            expect(answer).toMatchObject(REFUSED);
          }
        }

        for (const who of [donor, former, org.curator]) {
          await expect(find(db, who)).resolves.toMatchObject(REFUSED);
          await expect(open(db, who, id)).resolves.toMatchObject(REFUSED);
        }

        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("shows a missionary only what names missionaries, in every place it could show (AC28-C38-01)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);

        const forStaff = await published(db, org, "Staff only", {
          audience: ["staff"],
          category: "Internal",
        });

        await expect(offeredPage(db, org.missionary)).resolves.toEqual(NOTHING);
        await expect(open(db, org.missionary, forStaff)).resolves.toEqual(
          NOT_AVAILABLE,
        );
        await published(db, org, "For both", {
          audience: ["staff", "missionaries"],
        });
        await expect(offeredPage(db, org.missionary)).resolves.toEqual({
          offered: true,
          titles: ["For both"],
          categories: ["Fundraising"],
          total: 1,
          next: null,
        });
      });
    });

    it("takes a withdrawn resource out of search, categories, totals, pages and its own link (AC28-C38-01, AC28-C40-05)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        await published(db, org, "Aardvark");

        const gone = await published(db, org, "Budget", {
          category: "Money",
          description: "Secretword",
        });

        await published(db, org, "Calling");

        const pageOne = await offeredPage(db, org.missionary, { p_limit: 1 });
        expect(pageOne).toMatchObject({ titles: ["Aardvark"], total: 3 });

        const nextPage = {
          p_limit: 1,
          p_after_title: pageOne.next?.title ?? null,
          p_after_id: pageOne.next?.id ?? null,
        };

        await expect(
          offeredPage(db, org.missionary, nextPage),
        ).resolves.toMatchObject({ titles: ["Budget"] });

        await expect(withdraw(db, org.curator, gone)).resolves.toMatchObject({
          data: { outcome: "applied", current: { state: "withdrawn" } },
        });

        await expect(
          offeredPage(db, org.missionary, nextPage),
        ).resolves.toEqual({
          offered: true,
          titles: ["Calling"],
          categories: ["Fundraising"],
          total: 2,
          next: null,
        });

        for (const args of [
          { p_search: "budget" },
          { p_search: "secretword" },
          { p_category: "Money" },
        ]) {
          await expect(
            offeredPage(db, org.missionary, args),
          ).resolves.toMatchObject({
            titles: [],
            total: 0,
            next: null,
            categories: ["Fundraising"],
          });
        }

        const answers = [
          await open(db, org.missionary, gone),
          await open(db, org.missionary, randomUUID()),
        ];

        expect(answers).toEqual([NOT_AVAILABLE, NOT_AVAILABLE]);
      });
    });

    it("searches and filters without regard to case, and reads % and _ as they are", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        await published(db, org, "Résumé tips", { category: "  WRITING " });
        await published(db, org, "Letters", { category: "Writing" });
        await published(db, org, "Give 100% today", { category: "" });

        const titles = async (args: Record<string, string>) =>
          (await offeredPage(db, org.missionary, args)).titles;

        await expect(
          titles({ p_search: "RE\u0301SUME\u0301" }),
        ).resolves.toEqual(["Résumé tips"]);
        await expect(titles({ p_search: "0%" })).resolves.toEqual([
          "Give 100% today",
        ]);
        await expect(titles({ p_search: "_" })).resolves.toEqual([]);
        await expect(titles({ p_search: "  " })).resolves.toHaveLength(3);
        await expect(titles({ p_category: "writing" })).resolves.toEqual([
          "Letters",
          "Résumé tips",
        ]);
        await expect(
          titles({ p_category: "writing", p_search: "letters" }),
        ).resolves.toEqual(["Letters"]);

        const { categories } = await offeredPage(db, org.missionary);
        expect(categories).toHaveLength(1);
      });
    });

    it("reads every resource once, page by page, and never more than 100 at a time", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);

        for (let place = 0; place < 104; place += 1) {
          await published(db, org, place % 2 ? "Same title" : `Title ${place}`);
        }

        const seen: string[] = [];
        let next: { title: string; id: string } | null = null;

        do {
          const page: Awaited<ReturnType<typeof offeredPage>> =
            await offeredPage(db, org.missionary, {
              p_after_title: next?.title ?? null,
              p_after_id: next?.id ?? null,
            });

          expect(page.total).toBe(104);
          expect(page.titles.length).toBeLessThanOrEqual(25);
          seen.push(...page.titles);
          ({ next } = page);
        } while (next);

        expect(seen).toHaveLength(104);
        expect(seen.filter((title) => title === "Same title")).toHaveLength(52);
        const most = await offeredPage(db, org.missionary, { p_limit: 5000 });
        expect(most.titles).toHaveLength(100);
        await expect(
          readAll(db, org.curator, { p_limit: 5000 }),
        ).resolves.toMatchObject({ data: { total: 104 } });
        await expect(
          find(db, org.missionary, { p_after_title: "x" }),
        ).resolves.toMatchObject(INVALID);
      });
    });

    it("lets a withdrawal win over an old publish, an old correction and every retry (AC28-C40-01)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();
        const lost = randomUUID();
        await save(db, org.curator, id, resource("First"), 0);
        await publish(db, org.curator, id, 1, lost);
        await withdraw(db, org.colleague, id);
        const before = await stored(db, org.tenant);

        await expect(publish(db, org.curator, id, 2)).resolves.toMatchObject({
          data: { outcome: "stale" },
        });
        await expect(
          save(db, org.curator, id, resource("Old"), 2),
        ).resolves.toMatchObject({ data: { outcome: "stale" } });
        await expect(
          publish(db, org.curator, id, 1, lost),
        ).resolves.toMatchObject({
          data: { outcome: "exact_replay", current: { state: "withdrawn" } },
        });
        await expect(stored(db, org.tenant)).resolves.toEqual(before);
        await expect(offeredPage(db, org.missionary)).resolves.toEqual(NOTHING);

        await expect(publish(db, org.curator, id, 3)).resolves.toMatchObject({
          data: { outcome: "applied", current: { state: "published" } },
        });
        await expect(offeredPage(db, org.missionary)).resolves.toMatchObject({
          titles: ["First"],
        });
      });
    });

    it("withdraws while a colleague's unfinished draft waits, and keeps that draft (AC28-C40-01)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        const unfinished = resource("", { link: "", audience: [] });
        await save(db, org.colleague, id, unfinished, 2);
        await expect(withdraw(db, org.curator, id)).resolves.toMatchObject({
          data: { outcome: "applied", current: { state: "withdrawn" } },
        });
        await expect(readOne(db, org.curator, id)).resolves.toMatchObject({
          data: { draft: unfinished },
        });
        await expect(withdraw(db, org.curator, id)).resolves.toMatchObject({
          data: { outcome: "not_published" },
        });
        await expect(
          withdraw(db, org.curator, randomUUID()),
        ).resolves.toMatchObject({ data: { outcome: "not_published" } });
      });
    });

    it("answers a repeated command with its first result and refuses its id for anything else", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();
        const other = randomUUID();

        const [saving, publishing, withdrawing] = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ];

        const text = resource("First");
        await save(db, org.curator, id, text, 0, saving);
        await expect(
          save(db, org.curator, id, text, 0, saving),
        ).resolves.toMatchObject({ data: { outcome: "exact_replay" } });
        await publish(db, org.curator, id, 1, publishing);
        await withdraw(db, org.curator, id, withdrawing);
        await publish(db, org.curator, id, 3);
        const before = await stored(db, org.tenant);
        await expect(
          withdraw(db, org.curator, id, withdrawing),
        ).resolves.toMatchObject({
          data: { outcome: "exact_replay", current: { state: "published" } },
        });

        for (const answer of [
          await save(db, org.curator, id, resource("Other"), 0, saving),
          await save(db, org.curator, other, text, 0, saving),
          await save(db, org.curator, other, text, 0, publishing),
          await save(db, org.curator, other, text, 0, withdrawing),
          await publish(db, org.curator, id, 4, saving),
          await publish(db, org.curator, id, 4, publishing),
          await publish(db, org.colleague, id, 1, publishing),
          await publish(db, org.curator, other, 1, publishing),
          await publish(db, org.curator, id, 4, withdrawing),
          await withdraw(db, org.curator, id, saving),
          await withdraw(db, org.curator, id, publishing),
          await withdraw(db, org.colleague, id, withdrawing),
          await withdraw(db, org.curator, other, withdrawing),
        ]) {
          expect(answer).toMatchObject({
            data: { outcome: "semantic_conflict" },
          });
        }

        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it.each([
      ["no title", { title: " \n" }],
      ["no description", { description: "\t" }],
      ["no link", { link: "" }],
      ["no audience", { audience: [] }],
    ])("saves a draft with %s but does not publish it", async (_, extra) => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();
        await expect(
          save(db, org.curator, id, resource("Draft", extra), 0),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });
        await expect(publish(db, org.curator, id, 1)).resolves.toMatchObject({
          data: { outcome: "draft_not_ready" },
        });
        await expect(stored(db, org.tenant)).resolves.toMatchObject({
          publications: 0,
          audits: 0,
        });
      });
    });

    it("publishes only with both confirmations and keeps them with the publication (AC28-C39-02, AC28-C39-06)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();
        await save(db, org.curator, id, resource("First"), 0);

        for (const extra of [
          { p_accessible_confirmed: false },
          { p_accessible_confirmed: null },
          { p_sharing_confirmed: false },
          { p_sharing_confirmed: null },
        ]) {
          await expect(
            publish(db, org.curator, id, 1, randomUUID(), extra),
          ).resolves.toMatchObject(INVALID);
        }

        await publish(db, org.curator, id, 1);
        await role(db, null);
        await expect(
          db.query(
            `SELECT accessible_confirmed, sharing_confirmed, published_by
               FROM public.workspace_resource_publications WHERE tenant_id = $1`,
            [org.tenant],
          ),
        ).resolves.toMatchObject({
          rows: [
            {
              accessible_confirmed: true,
              sharing_confirmed: true,
              published_by: org.curator.user,
            },
          ],
        });
      });
    });

    it("needs no second person: one curator prepares, publishes and withdraws (AC28-C39-05)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "Alone");
        await expect(withdraw(db, org.curator, id)).resolves.toMatchObject({
          data: { outcome: "applied" },
        });
        const audits = await auditsOf(db, org.tenant);
        expect(audits).toMatchObject([
          {
            user_id: org.curator.user,
            action: "workspace_resource_published",
            resource_type: "workspace_resource",
            resource_id: id,
            details: {
              publication_number: 1,
              from_state: "unpublished",
              to_state: "published",
            },
          },
          {
            user_id: org.curator.user,
            action: "workspace_resource_withdrawn",
            resource_id: id,
            details: { from_state: "published", to_state: "withdrawn" },
          },
        ]);
        expect(JSON.stringify(audits)).not.toContain("Alone");
      });
    });

    it.each([
      "http://example.org/",
      "HTTPS://example.org/",
      "data:text/html,hello",
      "//example.org/",
      "https://user@example.org/",
      "https://user:secret@example.org/",
      "https://example.org:8443/",
      "https://localhost/",
      "https://app.localhost/",
      "https://intranet/",
      "https://files.internal/",
      "https://printer.local/",
      "https://127.0.0.1/",
      "https://10.0.0.8/",
      "https://2130706433/",
      "https://0x7f.0x1/",
      "https://[::1]/",
      "https://example.org\\@evil.example.net/",
      "https://example.org/a b",
      "https://example.org/a\nb",
      "https://exämple.org/",
      "https://-bad.org/",
      "https://bad..org/",
    ])("stores no link such as %s (AC28-C38-05)", async (link) => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        await expect(
          save(db, org.curator, randomUUID(), resource("Bad", { link }), 0),
        ).resolves.toMatchObject(INVALID);
      });
    });

    it("keeps text at the limit whole and refuses one character more or an unknown field", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = randomUUID();

        const full = resource("🕊".repeat(120), {
          description: "é".repeat(1000),
          link: `https://example.org/${"a".repeat(1980)}`,
          category: "ك".repeat(60),
          language: "x".repeat(60),
          format: "x".repeat(60),
          size: "x".repeat(40),
        });

        await expect(save(db, org.curator, id, full, 0)).resolves.toMatchObject(
          { data: { outcome: "applied" } },
        );
        await publish(db, org.curator, id, 1);
        await expect(open(db, org.missionary, id)).resolves.toMatchObject({
          data: { resource: { title: full.title, link: full.link } },
        });

        for (const poison of [
          { ...full, title: `${full.title}x` },
          { ...full, description: `${full.description}x` },
          { ...full, link: `${full.link}a` },
          { ...full, category: `${full.category}x` },
          { ...full, language: `${full.language}x` },
          { ...full, format: `${full.format}x` },
          { ...full, size: `${full.size}x` },
          { ...full, audience: ["donors"] },
          { ...full, audience: ["missionaries", "missionaries"] },
          { ...full, audience: "missionaries" },
          { ...full, thumbnail: "x" },
          { ...full, title: 4 },
          { title: "a" },
        ]) {
          await expect(
            save(db, org.curator, id, poison, 2),
          ).resolves.toMatchObject(INVALID);
        }
      });
    });

    it("changes nothing when the audit row cannot be written", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        await save(db, org.curator, id, resource("Second"), 2);
        const before = await stored(db, org.tenant);
        await db.query(
          `CREATE FUNCTION pg_temp.refuse_audit() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION 'audit store is down' USING ERRCODE = '53100'; END $$`,
        );
        await db.query(
          "CREATE TRIGGER refuse_audit BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse_audit()",
        );

        for (const answer of [
          await publish(db, org.curator, id, 3),
          await withdraw(db, org.curator, id),
        ]) {
          expect(answer).toMatchObject({ error: { code: "53100" } });
        }

        await expect(stored(db, org.tenant)).resolves.toEqual(before);
      });
    });

    it("closes the tables and the calls to every other role, and keeps published history from its owner too", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        await withdraw(db, org.curator, id);

        for (const table of TABLES) {
          for (const sql of [
            `SELECT * FROM public.${table}`,
            `INSERT INTO public.${table} (tenant_id) VALUES ('${org.tenant}')`,
            `UPDATE public.${table} SET revision = 9`,
            `DELETE FROM public.${table}`,
          ]) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
                "42501",
              );
            }

            for (const who of [org.curator, org.missionary]) {
              expect((await asCaller(db, who, sql)).code, sql).toBe("42501");
            }
          }
        }

        for (const table of APPEND_ONLY) {
          await role(db, "tenant_guard");
          expect(
            (await attempt(db, `UPDATE public.${table} SET revision = 9`)).code,
          ).toBe("42501");
          await role(db, null);

          for (const sql of [
            `UPDATE public.${table} SET revision = 9`,
            `DELETE FROM public.${table}`,
            `TRUNCATE public.${table} CASCADE`,
          ]) {
            expect((await attempt(db, sql)).code, sql).toBe("23514");
          }
        }

        for (const name of LIBRARY_CALLS) {
          for (const denied of ["anon", "service_role"]) {
            await role(db, denied);
            const params = libraryParams(name, { p_tenant_id: org.tenant });
            expect(
              (await attempt(db, librarySql(name), params)).code,
              `${denied}: ${name}`,
            ).toBe("42501");
          }
        }
      });
    });

    it("writes nothing when anybody searches or opens a resource (AC28-C38-06)", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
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
        await find(db, org.missionary, { p_search: "first" });
        await open(db, org.missionary, id);
        await readAll(db, org.curator);
        await readOne(db, org.curator, id);
        await role(db, null);
        await expect(writes()).resolves.toEqual(before);
      });
    });

    it("lists every resource and its state to the curator, by title", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const a = await published(db, org, "alpha");
        const b = await published(db, org, "Beta", { category: "Money" });
        await withdraw(db, org.curator, b);
        const c = randomUUID();
        await save(db, org.curator, c, resource("Gamma"), 0);
        await expect(readAll(db, org.curator)).resolves.toMatchObject({
          data: {
            total: 3,
            next: null,
            resources: [
              { id: a, title: "alpha", standing: { state: "published" } },
              { id: b, title: "Beta", standing: { state: "withdrawn" } },
              { id: c, title: "Gamma", standing: { state: "unpublished" } },
            ],
          },
        });
        await expect(
          readAll(db, org.curator, { p_search: "MONEY" }),
        ).resolves.toMatchObject({
          data: { total: 1, resources: [{ id: b }] },
        });
      });
    });

    it("refuses every call in a suspended organization", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const id = await published(db, org, "First");
        await db.query(
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [org.tenant],
        );
        await expect(find(db, org.missionary)).resolves.toMatchObject(REFUSED);
        await expect(open(db, org.missionary, id)).resolves.toMatchObject(
          REFUSED,
        );
        await expect(withdraw(db, org.curator, id)).resolves.toMatchObject(
          REFUSED,
        );
      });
    });

    it("runs the rollback only while there is no resource, and applies again", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        await db.query("SAVEPOINT before_the_resource");
        await expect(
          save(db, org.curator, randomUUID(), resource("Writing home"), 0),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT before_the_resource");
        await role(db, null);

        const rights = async () => {
          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [org.curator.assignment],
          );

          return rows[0]?.rights ?? [];
        };

        const left = async () => {
          const { rows } = await db.query<{ left: number }>(
            `SELECT ((SELECT count(*) FROM pg_catalog.pg_class WHERE relname = ANY ($1))
                   + (SELECT count(*) FROM pg_catalog.pg_proc
                       WHERE proname ~ '(workspace|offered)_resource'
                         AND pronamespace <> 'pg_catalog'::regnamespace)
                   + (SELECT count(*) FROM public.field_policies
                       WHERE record_type = ANY ($1)))::integer AS left`,
            [TABLES],
          );

          return rows[0]?.left;
        };

        for (const later of LATER_MIGRATIONS) {
          await db.query(insideOneTransaction(`rollback_${later}`));
        }

        const held = await rights();
        const before = await left();
        expect(held).toContain("workspace_resources.manage");
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(left()).resolves.toBe(0);
        await expect(rights()).resolves.toEqual(
          held.filter((right) => right !== "workspace_resources.manage"),
        );
        await db.query(insideOneTransaction(MIGRATION));
        await expect(left()).resolves.toBe(before);
        await expect(rights()).resolves.toEqual(held);
        await expect(
          save(db, org.curator, randomUUID(), resource("Writing home"), 0),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        for (const later of WITHOUT_NAMES) {
          await db.query(insideOneTransaction(later));
        }
      });
    });

    it("lets a withdrawal win over the publish that waited for it", async () => {
      await withTwoSessions(db, async ({ org, id, s1, s2, pid }) => {
        await withdraw(s1, org.curator, id);
        const waiting = publish(s2, org.colleague, id, 2);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "stale", current: { state: "withdrawn" } },
        });
        await s2.query("COMMIT");
        await expectNothing(db, org);
      });
    });

    it("lets a withdrawal win over the publish it waited for", async () => {
      await withTwoSessions(db, async ({ org, id, s1, s2, pid }) => {
        await publish(s1, org.curator, id, 2);
        const waiting = withdraw(s2, org.colleague, id);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "applied", current: { state: "withdrawn" } },
        });
        await s2.query("COMMIT");
        await expectNothing(db, org);
        await expect(stored(db, org.tenant)).resolves.toMatchObject({
          publications: 2,
          withdrawals: 1,
        });
      });
    });

    it("refuses a publish that was waiting while the curator's right was taken away", async () => {
      await withTwoSessions(db, async ({ org, id, s1, s2, pid }) => {
        await s1.query(
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
          [org.curator.assignment],
        );
        const waiting = publish(s2, org.curator, id, 2);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject(REFUSED);
      });
    });
  },
);
