import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  STAFF_ROLES,
  fixtureIds,
  fixtureSql,
  migration,
  pgError,
  who,
} from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { DONOR_MOVE_DEPENDENTS, undoing } from "../issue-1133/field-files";
import { migrationBody } from "../issue-2674/harness";
import { claimSql } from "../issue-2676/site-fixture";
import { checkSql } from "../issue-2678/harness";
import { fixtureSessionId } from "../shared/provider-session";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

import type { Ids, Who } from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const FORWARD =
  "supabase/migrations/20270357348200_al2671_restriction_pages.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270357348200_al2671_restriction_pages.sql";

const LATER_ROLLBACKS = [
  ...undoing(DONOR_MOVE_DEPENDENTS).map(
    (name) => `supabase/migrations/${name}`,
  ),
  ...[
    "_al2671_validate_donor_moves",
    "_al2671_donor_account_move",
    "_al2671_link_standing",
  ].map((name) => migration(name).replace(/(\d+_\w+\.sql)$/, "rollback_$1")),
];

const NAMES = "private.withheld_folded_names_for_parties(uuid,uuid[])";

const WITHDRAW =
  "private.withdraw_site_releases_for_parties(uuid,uuid[],boolean)";

const ON_PARTY = "private.withdraw_restricted_site_releases()";

const BODY_BEFORE = {
  [NAMES]: "da4bba0794159741274ed74266368438",
  [WITHDRAW]: "21932947b614ca37096261f3cf285e06",
  [ON_PARTY]: "a15f62641b0a9800c3ad12e8f6ec511d",
};

const ADDED = [
  "private.restriction_rises(text,boolean,text,boolean)",
  "private.withheld_folded_names_as_if(uuid,uuid[],uuid,text,text,boolean)",
  "private.judge_live_site_heads(uuid,uuid[],text[])",
  "private.screened_release_labels(uuid,uuid,uuid[])",
  "public.preview_worker_restriction(uuid,text,text,boolean)",
  "public.worker_withdrawn_pages(uuid)",
  "public.site_pages_withdrawn_for_safety()",
];

const RECORD = "private.site_release_withdrawals";

const LEGAL = "Ines Maria Duarte Santos";
const LEGAL_WORDS = /maria|santos/i;

const MENU_RESTRICTION = migration("_al1357_menu_restriction");
const MENU_ROLLBACK = MENU_RESTRICTION.replace(/([^/]+)$/, "rollback_$1");

type Level = "standard" | "sensitive" | "restricted" | "high_risk";

type Change = { level?: Level; alias?: string; doNotPublish?: true };

type Basis = "unreadable" | "worker" | "name";

const previewRow = z.strictObject({
  doc_kind: z.enum(["page", "navigation"]),
  doc_id: z.guid(),
  site_id: z.guid(),
  locale: z.literal("en"),
  title: z.string().nullable(),
  path: z.string().nullable(),
  basis: z.enum(["unreadable", "worker", "name"]),
});

const workerPageRow = previewRow.extend({ withdrawn_at: z.date() });

const editorPageRow = z.strictObject({
  doc_kind: z.enum(["page", "navigation"]),
  doc_id: z.guid(),
  site_id: z.guid(),
  locale: z.literal("en"),
  withdrawn_at: z.date(),
  safety_hold_lifted: z.boolean(),
});

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-82: a restriction says which live pages it takes down, before and after (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id: Ids = fixtureIds();
    const sites = { TA: randomUUID(), TB: randomUUID() };

    const admin = who(id, "US", "mS", "TA");
    const adminB = who(id, "UBS", "mBS", "TB");
    const editor = who(id, "U_member_care", "m_member_care", "TA");
    const missionary = who(id, "UMN", "mMN", "TA");

    type Tenant = keyof typeof sites;

    type Known = {
      display?: string;
      legal?: string;
      alias?: string;
      level?: Level;
      doNotPublish?: boolean;
    };

    type Page = Partial<
      Omit<Parameters<typeof insertRelease>[2], "tenant" | "site">
    >;

    const inserter = { TA: "US", TB: "UBS" } as const;
    const memberOf = { TA: "mS", TB: "mBS" } as const;

    async function act(caller: Who, sql: string, params: unknown[] = []) {
      await db.query("savepoint act");

      try {
        const user = id[caller.sub];

        const session = await fixtureSessionId(
          db,
          "authenticated",
          user,
          caller.headers["x-asym-tenant"],
        );

        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: session,
              sub: user,
              role: "authenticated",
            }),
            JSON.stringify(caller.headers),
          ],
        );
        const result = await db.query(sql, params);
        await db.query("reset role");
        await db.query(
          "select set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
        );
        await db.query("release savepoint act");

        return { code: null, rows: readRows(result.rows) };
      } catch (error) {
        await db.query("rollback to savepoint act");
        const { code, message } = pgError(error);

        return { code: code ?? "?", message, rows: [] };
      }
    }

    async function aside<T>(body: () => Promise<T>) {
      await db.query("savepoint aside");

      try {
        return await body();
      } finally {
        await db.query("rollback to savepoint aside");
        await db.query("release savepoint aside");
      }
    }

    async function addWorker(known: Known = {}, tenant: Tenant = "TA") {
      const party = randomUUID();
      const worker = randomUUID();
      const fund = randomUUID();
      const login = randomUUID();
      const label = `Label ${party.slice(0, 8)}`;

      await db.query(
        `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias, do_not_publish)
         values ($1, $2, $3, $4, 'manual', $5, $6)`,
        [
          party,
          id[tenant],
          known.display ?? label,
          known.level ?? "standard",
          known.alias ?? null,
          known.doNotPublish ?? false,
        ],
      );
      await db.query(
        "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $2)",
        [worker, id[tenant], party],
      );
      await db.query(
        "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, $3)",
        [party, id[tenant], known.legal ?? `Legal ${label}`],
      );
      await db.query(
        `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility, is_active)
         values ($1, $2, $2, $3, 'missionary', $4, 'listed', true)`,
        [fund, id[tenant], `Fund ${party.slice(0, 8)}`, worker],
      );
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'pages-' || $1::text || '@example.test', now())",
        [login],
      );
      await db.query(
        "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
        [id[tenant], login, party],
      );

      return { party, worker, fund, login };
    }

    type Worker = Awaited<ReturnType<typeof addWorker>>;

    async function addPage(page: Page, tenant: Tenant = "TA") {
      const release = await insertRelease(
        db,
        { user: id[inserter[tenant]], assignment: id[memberOf[tenant]] },
        {
          kind: "page",
          ...page,
          path:
            page.kind === "navigation"
              ? null
              : (page.path ?? `/${randomUUID()}`),
          tenant: id[tenant],
          site: sites[tenant],
        },
      );

      const { rows } = await db.query(
        "select doc_id from public.site_releases where id = $1",
        [release],
      );

      return readText(readColumn(rows[0], "doc_id"));
    }

    const about = (worker: Worker) => ({
      subject: { kind: "missionary" as const, worker: worker.worker },
    });

    async function pagesOf(worker: Worker, other: Worker, tenant?: Tenant) {
      const path = `/north-${worker.worker}`;

      const docs = {
        about: await addPage(
          { ...about(worker), path, body: { title: "Serving in the north" } },
          tenant,
        ),
        linkOnly: await addPage(
          {
            ...about(worker),
            reach: "link_only",
            body: { title: "For friends" },
          },
          tenant,
        ),
        oneHop: await addPage(
          {
            reach: "link_only",
            body: { title: "Read more", blocks: [{ buttonHref: path }] },
          },
          tenant,
        ),
        fund: await addPage(
          {
            subject: { kind: "project", fund: worker.fund },
            body: { title: "Support the work" },
          },
          tenant,
        ),
        fundButton: await addPage(
          {
            body: {
              title: "Give",
              blocks: [{ buttonHref: `/checkout?fund_id=${worker.fund}` }],
            },
          },
          tenant,
        ),
        title: await addPage({ body: { title: "Ines Duarte visits" } }, tenant),
        text: await addPage(
          {
            body: {
              title: "This year",
              blocks: [{ heading: "A year with Ines Duarte" }],
            },
          },
          tenant,
        ),
        address: await addPage(
          { path: "/ines-duarte-at-home", body: { title: "At home" } },
          tenant,
        ),
        legal: await addPage(
          { path: "/about-the-family", body: { title: `Meet ${LEGAL}` } },
          tenant,
        ),
        legalAddress: await addPage(
          {
            path: "/ines-maria-duarte-santos",
            body: { title: "Meet the family" },
          },
          tenant,
        ),
        turned: await addPage(
          { ...about(worker), body: { title: "Duarte Santos, Inés Maria" } },
          tenant,
        ),
        unreadable: await addPage(
          {
            body: { title: "Old link", href: "https://asymmetric.al:/team" },
          },
          tenant,
        ),
        alias: await addPage(
          { body: { title: "The Radio Worker speaks" } },
          tenant,
        ),
        menu: await addPage(
          {
            kind: "navigation",
            body: { label: "Main", items: [{ label: "North", href: path }] },
          },
          tenant,
        ),
        other: await addPage(
          { ...about(other), body: { title: "Another worker" } },
          tenant,
        ),
        plain: await addPage({ body: { title: "About us" } }, tenant),
      };

      return docs;
    }

    type Docs = Partial<Awaited<ReturnType<typeof pagesOf>>>;

    const namesOf = (docs: Docs) =>
      new Map(Object.entries(docs).map(([name, doc]) => [doc, name]));

    async function preview(party: string, change: Change, caller = admin) {
      return await act(
        caller,
        "select * from public.preview_worker_restriction($1, $2, $3, $4)",
        [
          party,
          change.level ?? null,
          change.alias ?? null,
          change.doNotPublish ?? null,
        ],
      );
    }

    async function previewed(party: string, change: Change) {
      const answer = await preview(party, change);
      expect(answer).toMatchObject({ code: null });

      return previewRow.array().parse(answer.rows);
    }

    async function restrict(party: string, change: Change, caller = admin) {
      const answer = await act(
        caller,
        "select public.restrict_worker_publication($1, $2, $3, $4, $5, 'Safety review', false)",
        [
          caller.headers["x-asym-tenant"],
          party,
          change.level ?? null,
          change.alias ?? null,
          change.doNotPublish ?? null,
        ],
      );

      expect(answer).toMatchObject({ code: null });
    }

    async function lift(party: string, caller = admin) {
      const answer = await act(
        caller,
        "select public.lift_worker_restriction($1, $2, 'standard', true, 'Returned home')",
        [caller.headers["x-asym-tenant"], party],
      );

      expect(answer).toMatchObject({ code: null });
    }

    async function workerPages(party: string, caller = admin) {
      const answer = await act(
        caller,
        "select * from public.worker_withdrawn_pages($1)",
        [party],
      );

      expect(answer).toMatchObject({ code: null });

      return workerPageRow.array().parse(answer.rows);
    }

    async function editorPages(caller = editor) {
      const answer = await act(
        caller,
        "select * from public.site_pages_withdrawn_for_safety()",
      );

      expect(answer).toMatchObject({ code: null });

      return editorPageRow.array().parse(answer.rows);
    }

    async function heads(tenant: Tenant = "TA") {
      const { rows } = await db.query(
        `select doc_id, id, status, release_id, head_revision::int as head_revision
           from public.site_release_heads where tenant_id = $1 order by id`,
        [id[tenant]],
      );

      return readRows(rows);
    }

    async function audits(tenant: Tenant = "TA") {
      const { rows } = await db.query(
        `select user_id, resource_type, resource_id, details from public.audit_logs
          where tenant_id = $1 and action = 'site_release.withdrawn'`,
        [id[tenant]],
      );

      return readRows(rows);
    }

    async function records(tenant: Tenant = "TA") {
      const { rows } = await db.query(
        `select w.head_id, h.doc_id, w.party_id, w.release_id, w.head_revision::int as head_revision, w.basis
           from ${RECORD} as w join public.site_release_heads as h on h.id = w.head_id
          where w.tenant_id = $1`,
        [id[tenant]],
      );

      return readRows(rows);
    }

    const byDoc = (rows: { doc_id: string; basis: Basis }[], docs: Docs) => {
      const names = namesOf(docs);

      return Object.fromEntries(
        rows.map((row) => [names.get(row.doc_id) ?? row.doc_id, row.basis]),
      );
    };

    async function takenDownBy(run: () => Promise<void>, docs: Docs) {
      const names = namesOf(docs);
      const before = new Map((await heads()).map((row) => [row.id, row]));
      await run();

      const down = (await heads()).filter(
        (row) =>
          row.status === "withdrawn" && before.get(row.id)?.status === "live",
      );

      return down
        .map((row) => names.get(readText(row.doc_id)) ?? readText(row.doc_id))
        .sort();
    }

    async function setStored(party: string, known: Known) {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `update public.parties set security_level = coalesce($2, security_level),
                public_alias = coalesce($3, public_alias), do_not_publish = coalesce($4, do_not_publish),
                display_name = coalesce($5, display_name)
          where id = $1`,
        [
          party,
          known.level ?? null,
          known.alias ?? null,
          known.doNotPublish ?? null,
          known.display ?? null,
        ],
      );
      await db.query("set local session_replication_role = origin");
    }

    async function statusOf(doc: string) {
      const { rows } = await db.query(
        "select status from public.site_release_heads where doc_id = $1",
        [doc],
      );

      return readText(readColumn(rows[0], "status"));
    }

    async function publishAgain(doc: string, title: string) {
      const { rows } = await db.query(
        `select r.path, r.subject_kind, r.ministry_assignment_id, r.reach
           from public.site_releases as r where r.doc_id = $1 order by r.published_at desc limit 1`,
        [doc],
      );

      const was = readRow(rows[0]);
      const version = randomUUID();
      const slug = readText(was.path).slice(1);

      const asked = await act(
        admin,
        `select public.request_site_publish($1, $2, $3, $4, $5, $6, $7, null, '{}', '{}', null, null, $8, 'en') as res`,
        [
          id.TA,
          sites.TA,
          doc,
          version,
          slug,
          was.subject_kind,
          was.ministry_assignment_id,
          was.reach,
        ],
      );

      expect(asked).toMatchObject({ code: null });
      await db.query("set local role service_role");
      await db.query(
        `select public.fulfil_site_publish($1, $2, $3, $4, $5::jsonb, '{}', '{}', '{}', null, null, null, $6)`,
        [
          readText(readColumn(asked.rows[0], "res", "intent_id")),
          doc,
          version,
          slug,
          JSON.stringify({ title, path: was.path }),
          "a".repeat(64),
        ],
      );
      await db.query("reset role");
      await expect(statusOf(doc)).resolves.toBe("live");
    }

    async function withdrawByHand(doc: string) {
      const { rows } = await db.query(
        "select release_id from public.site_release_heads where doc_id = $1",
        [doc],
      );

      const answer = await act(
        admin,
        "select public.withdraw_site_release($1, $2, 'page', $3, 'en', 'Out of date', $4)",
        [id.TA, sites.TA, doc, readText(readColumn(rows[0], "release_id"))],
      );

      expect(answer).toMatchObject({ code: null });
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "update authz.memberships set is_tenant_admin = true where id = $1",
        [id.mBS],
      );
      await db.query(
        `insert into public.sites (id, tenant_id, name, is_default, status) values
           ($1, $2, 'A pages', false, 'active'), ($3, $4, 'B pages', false, 'active')`,
        [sites.TA, id.TA, sites.TB, id.TB],
      );
    });

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    const ORDINARY = { display: "Ines Duarte", legal: LEGAL } satisfies Known;

    const STRUCTURAL = {
      about: "worker",
      linkOnly: "worker",
      oneHop: "worker",
      fund: "worker",
      fundButton: "worker",
      turned: "worker",
      menu: "worker",
    } satisfies Record<string, Basis>;

    const NAMED = {
      title: "name",
      text: "name",
      address: "name",
      legal: "name",
      legalAddress: "name",
    } satisfies Record<string, Basis>;

    const UNREADABLE = { unreadable: "unreadable" } satisfies Record<
      string,
      Basis
    >;

    const LISTED_ABOUT = {
      about: "worker",
      fund: "worker",
      fundButton: "worker",
      turned: "worker",
      menu: "worker",
    } satisfies Record<string, Basis>;

    const EVERYTHING = { ...STRUCTURAL, ...NAMED, ...UNREADABLE };

    describe("the pages the dialog names are the pages the restriction takes down", () => {
      it.each<[string, Known, Change, Record<string, Basis>]>([
        [
          "restricted, with an alias",
          ORDINARY,
          { level: "restricted", alias: "The Radio Worker" },
          EVERYTHING,
        ],
        [
          "high risk, with an alias",
          ORDINARY,
          { level: "high_risk", alias: "The Radio Worker" },
          EVERYTHING,
        ],
        [
          "do not publish alone, which also withholds the stored alias",
          { ...ORDINARY, alias: "The Radio Worker" },
          { doNotPublish: true },
          { ...EVERYTHING, alias: "name" },
        ],
        [
          "do not publish, a level and an alias together",
          ORDINARY,
          {
            level: "restricted",
            alias: "The Radio Worker",
            doNotPublish: true,
          },
          { ...EVERYTHING, alias: "name" },
        ],
        [
          "restricted to high risk",
          { ...ORDINARY, level: "restricted", alias: "The Radio Worker" },
          { level: "high_risk", alias: "The Radio Worker" },
          EVERYTHING,
        ],
        [
          "a new alias alone, for a restricted worker whose display name was the alias",
          {
            legal: LEGAL,
            display: "The Radio Worker",
            level: "restricted",
            alias: "The Radio Worker",
          },
          { alias: "The Quiet Carpenter" },
          {
            ...LISTED_ABOUT,
            legal: "name",
            legalAddress: "name",
            alias: "name",
            ...UNREADABLE,
          },
        ],
        [
          "a new alias alone, for a worker who may not be published",
          { ...ORDINARY, alias: "The Quiet Carpenter", doNotPublish: true },
          { alias: "The Radio Worker" },
          { ...EVERYTHING, alias: "name" },
        ],
        ["sensitive", ORDINARY, { level: "sensitive" }, {}],
        [
          "a new alias alone, for a worker who is not restricted",
          ORDINARY,
          { alias: "The Radio Worker" },
          {},
        ],
        [
          "the level the worker already has",
          { ...ORDINARY, level: "restricted", alias: "The Radio Worker" },
          { level: "restricted", alias: "The Radio Worker" },
          {},
        ],
      ])("%s", async (_name, stored, change, expected) => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const docs = await pagesOf(worker, await addWorker());
          await setStored(worker.party, stored);

          const said = byDoc(await previewed(worker.party, change), docs);

          const down = await takenDownBy(
            () => restrict(worker.party, change),
            docs,
          );

          expect(Object.keys(said).sort()).toEqual(down);
          expect(said).toEqual(expected);

          const recorded = z
            .array(
              z.object({
                doc_id: z.string(),
                party_id: z.string(),
                basis: previewRow.shape.basis,
              }),
            )
            .parse(await records());

          expect(byDoc(recorded, docs)).toEqual(said);
          expect(
            recorded.filter((row) => row.party_id !== worker.party),
          ).toEqual([]);
        });
      });

      async function addMoved(page: Page, from: string) {
        const doc = await addPage({ ...page, path: from });
        await addPage({ ...page, pageId: doc, path: `${from}-moved` });

        return doc;
      }

      it("menus follow a worker and a fund by page ID after a move while buttons keep the old addresses", async () => {
        await aside(async () => {
          const host = `pages-${randomUUID()}.example.test`;
          await db.query(claimSql({ host, tenant: id.TA, site: sites.TA }));
          await addPage({ path: "/" });
          await addMoved({}, "/team");
          const worker = await addWorker(ORDINARY);
          const project = { kind: "project" as const, fund: worker.fund };
          const north = `/north-${worker.worker}`;
          const support = `/support-${worker.worker}`;
          const own = await addPage({ ...about(worker), path: north });
          const fund = await addPage({ subject: project, path: support });

          const docs = {
            about: own,
            fund,
            oneHop: await addPage({
              workers: [worker.worker],
              body: { title: "Read more", blocks: [{ buttonHref: north }] },
            }),
            fundButton: await addPage({
              funds: [worker.fund],
              body: { title: "Give", blocks: [{ buttonHref: support }] },
            }),
            menu: await addPage({
              kind: "navigation",
              workers: [worker.worker],
              body: {
                label: "Main",
                items: [{ label: "North", href: north, pageId: own }],
              },
            }),
            fundMenu: await addPage({
              kind: "navigation",
              menuPurpose: "footer",
              funds: [worker.fund],
              body: {
                label: "Footer",
                items: [{ label: "Give", href: support, pageId: fund }],
              },
            }),
            plain: await addPage({ body: { title: "About us" } }),
          };

          await addPage({
            ...about(worker),
            pageId: own,
            path: `/moved-${worker.worker}`,
          });
          await addPage({
            subject: project,
            pageId: fund,
            path: `/moved-support-${worker.worker}`,
          });

          const oldAddress = async (path: string) =>
            (
              await db.query<{ path: string }>(
                "select path from public.read_public_old_address($1, $2)",
                [host, path],
              )
            ).rows;

          await expect(oldAddress("/team")).resolves.toEqual([
            { path: "/team-moved" },
          ]);
          await expect(oldAddress(north)).resolves.toEqual([]);
          await expect(oldAddress(support)).resolves.toEqual([]);

          const change = {
            level: "restricted",
            alias: "The Radio Worker",
          } satisfies Change;

          const said = byDoc(await previewed(worker.party, change), docs);

          const down = await takenDownBy(
            () => restrict(worker.party, change),
            docs,
          );

          expect(Object.keys(said).sort()).toEqual(down);
          expect(said).toEqual({
            about: "worker",
            fund: "worker",
            menu: "worker",
            fundMenu: "worker",
          });
          await expect(statusOf(docs.oneHop)).resolves.toBe("live");
          await expect(statusOf(docs.fundButton)).resolves.toBe("live");
        });
      });

      const addMenu = (...items: unknown[]) =>
        addPage({ kind: "navigation", body: { label: "Main", items } });

      it.each<[string, (worker: Worker, path: string) => Promise<Docs>]>([
        [
          "the ID of a page that became the worker's and moved after the menu was published",
          async (worker, path) => {
            const own = await addPage({ path });

            const menu = await addMenu({
              label: "About",
              items: [{ label: "North", href: path, pageId: own }],
            });

            await addPage({
              ...about(worker),
              pageId: own,
              path: `${path}-moved`,
            });

            return { about: own, menu };
          },
        ],
        [
          "the address that the worker's page left before the menu was published",
          async (worker, path) => ({
            about: await addMoved(about(worker), path),
            menu: await addMenu({ label: "North", href: path }),
          }),
        ],
        [
          "the address that the page of the worker's fund left before the menu was published",
          async (worker, path) => ({
            fund: await addMoved(
              { subject: { kind: "project", fund: worker.fund } },
              path,
            ),
            menu: await addMenu({ label: "Support", href: path }),
          }),
        ],
      ])(
        "a menu with %s goes down with that page, and a menu to other pages that moved stays",
        async (_link, publish) => {
          await aside(async () => {
            const worker = await addWorker(ORDINARY);
            const docs = await publish(worker, `/north-${worker.worker}`);
            const crew = `/crew-${worker.worker}`;
            const people = await addMoved({}, crew);

            await addPage({
              kind: "navigation",
              menuPurpose: "footer",
              body: {
                label: "Footer",
                items: [
                  { label: "Crew", href: crew },
                  { label: "People", href: crew, pageId: people },
                ],
              },
            });

            const change = {
              level: "restricted",
              alias: "The Radio Worker",
            } satisfies Change;

            expect(byDoc(await previewed(worker.party, change), docs)).toEqual(
              Object.fromEntries(
                Object.keys(docs).map((name) => [name, "worker"]),
              ),
            );
            await expect(
              takenDownBy(() => restrict(worker.party, change), docs),
            ).resolves.toEqual(Object.keys(docs).sort());
          });
        },
      );

      it("names nothing for a Party that is not a worker, as the restriction takes nothing down", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const docs = await pagesOf(worker, await addWorker());
          const donor = id.pDA;
          await setStored(donor, { alias: "The Radio Worker" });
          await expect(
            previewed(donor, { doNotPublish: true }),
          ).resolves.toEqual([]);
          await expect(
            takenDownBy(() => restrict(donor, { doNotPublish: true }), docs),
          ).resolves.toEqual([]);
        });
      });

      it("gives each page the title and address people see now, pages before menus", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const docs = await pagesOf(worker, await addWorker());
          const rows = await previewed(worker.party, { doNotPublish: true });
          const row = (doc: string) => rows.find((r) => r.doc_id === doc);

          expect(row(docs.about)).toEqual({
            doc_kind: "page",
            doc_id: docs.about,
            site_id: sites.TA,
            locale: "en",
            title: "Serving in the north",
            path: `/north-${worker.worker}`,
            basis: "worker",
          });
          expect(row(docs.menu)).toMatchObject({
            doc_kind: "navigation",
            title: "Main",
            path: null,
          });
          expect(rows.at(-1)?.doc_id).toBe(docs.menu);
        });
      });

      it("writes nothing and takes no lock that a publish or an edit waits for", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          await pagesOf(worker, await addWorker());

          const state = async () => ({
            heads: await heads(),
            audits: (
              await db.query(
                "select count(*)::int as n from public.audit_logs where tenant_id = $1",
                [id.TA],
              )
            ).rows,
            party: (
              await db.query("select * from public.parties where id = $1", [
                worker.party,
              ])
            ).rows,
          });

          const locks = async () =>
            readRows(
              (
                await db.query(
                  `select locktype, relation::regclass::text as relation, mode, objid
                   from pg_catalog.pg_locks
                  where pid = pg_backend_pid() and mode <> 'AccessShareLock'
                    and locktype in ('advisory', 'relation', 'tuple')
                  order by 1, 2, 3, 4`,
                )
              ).rows,
            );

          await fixtureSessionId(db, "authenticated", id.US, id.TA);
          await preview(randomUUID(), { doNotPublish: true });
          const before = { state: await state(), locks: await locks() };
          await expect(
            previewed(worker.party, { doNotPublish: true }),
          ).resolves.not.toEqual([]);
          expect({ state: await state(), locks: await locks() }).toEqual(
            before,
          );
        });
      });
    });

    it("a page still live with the name of a worker restricted earlier goes down with the next restriction, and the dialog names it", async () => {
      await aside(async () => {
        const worker = await addWorker({ display: "Staff label" });
        const earlier = await addWorker(ORDINARY);
        await setStored(earlier.party, {
          level: "restricted",
          alias: "The Radio Worker",
        });
        const own = await addPage({ ...about(worker) });

        const left = await addPage({ body: { title: "Ines Duarte visits" } });

        const change = {
          level: "restricted",
          alias: "The Quiet Carpenter",
        } as const;

        const said = await previewed(worker.party, change);

        expect(new Map(said.map((row) => [row.doc_id, row.basis]))).toEqual(
          new Map([
            [own, "worker"],
            [left, "name"],
          ]),
        );
        await expect(statusOf(left)).resolves.toBe("live");
        await restrict(worker.party, change);
        await expect(statusOf(own)).resolves.toBe("withdrawn");
        await expect(statusOf(left)).resolves.toBe("withdrawn");
      });
    });

    describe("what is written down", () => {
      it("one audit row and one private row per page taken down, with the release that was live and no name, address or worker in the audit row", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          await pagesOf(worker, await addWorker());

          const live = new Map(
            (await heads()).map((row) => [row.id, row.release_id]),
          );

          await restrict(worker.party, {
            level: "restricted",
            alias: "The Radio Worker",
          });

          const { rows } = await db.query(
            `select h.id, h.site_id, h.doc_kind, h.doc_id, h.locale, h.head_revision::int as head_revision, h.withdrawal_cause
               from public.site_release_heads as h where h.tenant_id = $1 and h.status = 'withdrawn'`,
            [id.TA],
          );

          const down = readRows(rows);
          expect(down).toHaveLength(Object.keys(EVERYTHING).length);
          expect(new Set(down.map((head) => head.withdrawal_cause))).toEqual(
            new Set(["worker_restriction", "manual"]),
          );

          const written = await audits();
          expect(written).toHaveLength(down.length);
          expect(written).toEqual(
            expect.arrayContaining(
              down.map((head) => ({
                user_id: id.US,
                resource_type: "site_release_head",
                resource_id: head.id,
                details: {
                  site_id: head.site_id,
                  doc_kind: head.doc_kind,
                  doc_id: head.doc_id,
                  locale: head.locale,
                  withdrawn_release_id: live.get(head.id),
                  head_revision: head.head_revision,
                  cause: head.withdrawal_cause,
                  database_profile: CAPACITY_PROFILE.version,
                },
              })),
            ),
          );

          const kept = await records();
          expect(kept).toHaveLength(down.length);
          expect(
            kept.map(({ head_id, party_id, release_id, head_revision }) => ({
              head_id,
              party_id,
              release_id,
              head_revision,
            })),
          ).toEqual(
            expect.arrayContaining(
              down.map((head) => ({
                head_id: head.id,
                party_id: worker.party,
                release_id: live.get(head.id),
                head_revision: head.head_revision,
              })),
            ),
          );
        });
      });

      it("a restricted worker who takes a page down by changing their own name is in no audit row, and staff read none about it directly", async () => {
        await aside(async () => {
          await restrict(id.pMN, {
            level: "restricted",
            alias: "The Radio Worker",
          });

          const doc = await addPage({
            body: { title: "A paper lantern evening" },
          });

          const changed = await act(
            missionary,
            "select public.update_own_profile($1, $2) is not null as saved",
            [
              id.TA,
              JSON.stringify({
                first_name: "Paper",
                last_name: "Lantern",
                full_name: "Paper Lantern",
              }),
            ],
          );

          expect(changed).toEqual({ code: null, rows: [{ saved: true }] });
          await expect(statusOf(doc)).resolves.toBe("withdrawn");

          const written = await db.query(
            "select * from public.audit_logs where tenant_id = $1 and action = 'site_release.withdrawn'",
            [id.TA],
          );

          expect(written.rows).toMatchObject([
            { user_id: null, details: { doc_id: doc } },
          ]);

          for (const own of [id.UMN, id.mMN, id.pMN, id.mN]) {
            expect(JSON.stringify(written.rows)).not.toContain(own);
          }

          await expect(
            act(
              editor,
              "select id from public.audit_logs where action = 'site_release.withdrawn'",
            ),
          ).resolves.toEqual({ code: null, rows: [] });

          await expect(workerPages(id.pMN)).resolves.toMatchObject([
            { doc_id: doc, basis: "name" },
          ]);
        });
      });

      it("a staff member who restricts the Party that their login is linked to is not named, and is named for another worker", async () => {
        await aside(async () => {
          const own = await addWorker(ORDINARY);
          const other = await addWorker();
          await db.query(
            "delete from public.account_links where tenant_id = $1 and user_id = $2",
            [id.TA, id.US],
          );
          await db.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
            [id.TA, id.US, own.party],
          );
          const ownPage = await addPage({ ...about(own) });
          const otherPage = await addPage({ ...about(other) });

          for (const { party } of [own, other]) {
            await restrict(party, {
              level: "restricted",
              alias: `Alias ${party.slice(0, 8)}`,
            });
          }

          const written = await audits();

          expect(written).toHaveLength(2);
          expect(written.filter((row) => row.user_id === null)).toMatchObject([
            { details: { doc_id: ownPage } },
          ]);
          expect(written.filter((row) => row.user_id === id.US)).toMatchObject([
            { details: { doc_id: otherPage } },
          ]);
        });
      });

      it.each<[string, (worker: Worker) => Promise<void>]>([
        [
          "a new legal name",
          async (worker) => {
            await db.query(
              "update private.party_restricted set legal_name = 'Paper Lantern' where party_id = $1",
              [worker.party],
            );
          },
        ],
        [
          "a new name on the worker's login",
          async (worker) => {
            await db.query(
              "update public.profiles set full_name = 'Paper Lantern' where user_id = $1",
              [worker.login],
            );
          },
        ],
        [
          "a new name of the worker's fund",
          async (worker) => {
            await db.query(
              "update public.funds set name = 'Paper Lantern' where id = $1",
              [worker.fund],
            );
          },
        ],
        [
          "a login linked to the worker",
          async (worker) => {
            const login = randomUUID();
            await db.query("insert into auth.users (id) values ($1)", [login]);
            await db.query(
              "update public.profiles set full_name = 'Paper Lantern' where user_id = $1",
              [login],
            );
            await db.query(
              "update public.account_links set user_id = $1 where party_id = $2",
              [login, worker.party],
            );
          },
        ],
        [
          "a profile text that names the worker",
          async (worker) => {
            await db.query(
              "insert into public.ministry_profile_revisions (tenant_id, ministry_assignment_id, author_user_id, story, display_name, review_state) values ($1, $2, $3, 'A story', 'Paper Lantern', 'withdrawn')",
              [id.TA, worker.worker, worker.login],
            );
          },
        ],
      ])(
        "%s also records what it takes down, with nobody named when no person did it",
        async (_name, change) => {
          await aside(async () => {
            const restricted = {
              level: "restricted",
              alias: "The Radio Worker",
            } as const;

            const worker = await addWorker(restricted);

            await addWorker({
              level: "restricted",
              alias: "The Quiet Carpenter",
            });

            const doc = await addPage({
              body: { title: "A paper lantern evening" },
            });

            await change(worker);
            await expect(statusOf(doc)).resolves.toBe("withdrawn");
            await expect(audits()).resolves.toMatchObject([
              { user_id: null, details: { doc_id: doc } },
            ]);

            await expect(records()).resolves.toMatchObject([
              { doc_id: doc, party_id: worker.party, basis: "name" },
            ]);
            await expect(workerPages(worker.party)).resolves.toMatchObject([
              { doc_id: doc, basis: "name" },
            ]);
          });
        },
      );
    });

    describe("what is still down", () => {
      const hidden = {
        level: "restricted",
        alias: "The Radio Worker",
      } as const;

      const docsOf = (rows: { doc_id: string }[]) =>
        rows.map((row) => row.doc_id).sort();

      it("after a lift every page stays down and listed, and publishing one takes exactly that one off both lists", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const docs = await pagesOf(worker, await addWorker());

          await restrict(worker.party, hidden);

          const all = Object.keys(EVERYTHING).map((name) =>
            readText(readColumn(docs, name)),
          );

          expect(docsOf(await workerPages(worker.party))).toEqual(all.sort());
          await lift(worker.party);
          expect(docsOf(await workerPages(worker.party))).toEqual(all);
          expect(docsOf(await editorPages())).toEqual(all);

          await publishAgain(docs.about, "Back in the north");
          const left = all.filter((doc) => doc !== docs.about);
          expect(docsOf(await workerPages(worker.party))).toEqual(left);
          expect(docsOf(await editorPages())).toEqual(left);

          for (const doc of left) {
            await expect(statusOf(doc)).resolves.toBe("withdrawn");
          }
        });
      });

      it("a second restriction lists the page that was up again once, and the rest as before", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const back = await addPage({ ...about(worker) });
          const left = await addPage({ ...about(worker) });
          await restrict(worker.party, hidden);
          await lift(worker.party);
          await publishAgain(back, "Back");
          await restrict(worker.party, { ...hidden, level: "high_risk" });

          expect(docsOf(await workerPages(worker.party))).toEqual(
            [back, left].sort(),
          );
          expect(docsOf(await editorPages())).toEqual([back, left].sort());
          await expect(records()).resolves.toHaveLength(3);
        });
      });

      it("a page published again and then taken down by hand is on neither list", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const doc = await addPage({ ...about(worker) });
          await restrict(worker.party, hidden);
          await lift(worker.party);
          await publishAgain(doc, "Back");
          await withdrawByHand(doc);
          await expect(statusOf(doc)).resolves.toBe("withdrawn");
          await expect(workerPages(worker.party)).resolves.toEqual([]);
          await expect(editorPages()).resolves.toEqual([]);
        });
      });

      it("a page taken down by hand before the restriction is not the restriction's", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const doc = await addPage({ ...about(worker) });
          await withdrawByHand(doc);
          await restrict(worker.party, hidden);
          await expect(workerPages(worker.party)).resolves.toEqual([]);
          await expect(editorPages()).resolves.toEqual([]);
        });
      });

      it("safety stops holding a page back only once no worker on it is restricted, whichever of them took it down", async () => {
        await aside(async () => {
          const first = await addWorker({ display: "Ines Duarte" });
          const second = await addWorker({ display: "Paper Lantern" });

          const docs = [
            await addPage({ ...about(first), workers: [second.worker] }),
            await addPage({
              body: { title: "Ines Duarte and Paper Lantern" },
            }),
          ].sort();

          await db.query("set local session_replication_role = replica");
          await db.query(
            "update public.site_releases set screened_text = ' ines duarte and paper lantern ' where doc_id = any($1::uuid[]) and ministry_assignment_id is null",
            [docs],
          );
          await db.query("set local session_replication_role = origin");

          const ready = async () =>
            Object.fromEntries(
              (await editorPages()).map((row) => [
                row.doc_id,
                row.safety_hold_lifted,
              ]),
            );

          const all = (can: boolean) =>
            Object.fromEntries(docs.map((doc) => [doc, can]));

          await restrict(first.party, hidden);
          await expect(ready()).resolves.toEqual(all(false));
          await restrict(second.party, {
            level: "restricted",
            alias: "The Quiet Carpenter",
          });
          await lift(first.party);
          expect(docsOf(await workerPages(first.party))).toEqual(docs);
          await expect(workerPages(second.party)).resolves.toEqual([]);
          await expect(ready()).resolves.toEqual(all(false));
          await lift(second.party);
          await expect(ready()).resolves.toEqual(all(true));
        });
      });

      it("a page two workers took down together stays marked until both are lifted", async () => {
        await aside(async () => {
          const first = await addWorker({
            ...hidden,
            display: "Paper Lantern",
          });

          const second = await addWorker({
            level: "restricted",
            alias: "The Quiet Carpenter",
          });

          const doc = await addPage({
            reach: "link_only",
            body: { title: "A paper lantern evening" },
          });

          await db.query(
            "select private.withdraw_site_releases_for_parties($1, $2, false)",
            [id.TA, [first.party, second.party]],
          );

          for (const { party } of [first, second]) {
            await expect(workerPages(party)).resolves.toMatchObject([
              { doc_id: doc },
            ]);
          }

          await lift(first.party);
          await expect(editorPages()).resolves.toMatchObject([
            { doc_id: doc, safety_hold_lifted: false },
          ]);
          await lift(second.party);
          await expect(editorPages()).resolves.toMatchObject([
            { doc_id: doc, safety_hold_lifted: true },
          ]);
        });
      });

      it("says nothing about the rest of publishing: a page whose fund has closed is no longer held back either", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);

          const doc = await addPage({
            subject: { kind: "project", fund: worker.fund },
            body: { title: "Support the work" },
          });

          await restrict(worker.party, hidden);
          await db.query(
            "update public.funds set is_active = false where id = $1",
            [worker.fund],
          );
          await lift(worker.party);
          await expect(editorPages()).resolves.toMatchObject([
            { doc_id: doc, safety_hold_lifted: true },
          ]);
        });
      });

      it("AL-2671 FR-182: a page is held back by a restricted worker its text links to on a name that became the organization's own later", async () => {
        await aside(async () => {
          const first = await addWorker(ORDINARY);
          const linked = await addWorker({ display: "Paper Lantern" });
          const host = `later.${id.TA}.example.org`;

          const doc = await addPage({
            ...about(first),
            body: { url: `https://${host}/workers/${linked.worker}` },
          });

          const isLifted = async () => {
            const rows = await editorPages();
            expect(docsOf(rows)).toEqual([doc]);

            return rows[0]?.safety_hold_lifted;
          };

          await restrict(first.party, hidden);
          await restrict(linked.party, hidden);
          await lift(first.party);
          await expect(isLifted()).resolves.toBe(true);

          await db.query(claimSql({ host, tenant: id.TA, site: sites.TA }));
          await expect(isLifted()).resolves.toBe(false);

          await lift(linked.party);
          await expect(isLifted()).resolves.toBe(true);
        });
      });

      it("a page with a link Core cannot check is never marked", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);

          const doc = await addPage({
            body: { href: "https://asymmetric.al:/team" },
          });

          await restrict(worker.party, hidden);
          await lift(worker.party);
          await expect(editorPages()).resolves.toMatchObject([
            { doc_id: doc, safety_hold_lifted: false },
          ]);
        });
      });
    });

    describe("the legal name", () => {
      it("is in no answer, no audit row and no record, while a title without it is shown", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          const docs = await pagesOf(worker, await addWorker());

          const change = {
            level: "restricted",
            alias: "The Radio Worker",
          } as const;

          const said = await previewed(worker.party, change);
          await restrict(worker.party, change);
          const listed = await workerPages(worker.party);
          const shown = await editorPages();

          for (const rows of [
            said,
            listed,
            shown,
            await audits(),
            await records(),
          ]) {
            expect(rows).not.toEqual([]);
            expect(JSON.stringify(rows)).not.toMatch(LEGAL_WORDS);
          }

          for (const rows of [said, listed]) {
            const row = (doc: string) => rows.find((r) => r.doc_id === doc);

            for (const doc of [docs.legal, docs.legalAddress, docs.turned]) {
              expect(row(doc)).toMatchObject({ title: null, path: null });
            }

            expect(row(docs.title)).toMatchObject({
              title: "Ines Duarte visits",
            });
            expect(row(docs.address)).toMatchObject({
              path: "/ines-duarte-at-home",
            });
          }

          for (const row of shown) {
            expect(Object.keys(row).sort()).toEqual([
              "doc_id",
              "doc_kind",
              "locale",
              "safety_hold_lifted",
              "site_id",
              "withdrawn_at",
            ]);
          }
        });
      });

      it.each([
        ["one word", "Madonna", "An evening with Madonna", "Evening news"],
        ["no spaces", "山田太郎", "山田太郎を支援", "支援"],
        ["letters an address drops", "Ødegård Åse", "Ase Odegard", "Ase"],
      ])(
        "of %s is found in a title",
        async (_name, legal, withIt, withoutIt) => {
          await aside(async () => {
            const worker = await addWorker({ display: "Staff label", legal });

            const hiddenPage = await addPage({
              ...about(worker),
              body: { title: withIt },
            });

            const shownPage = await addPage({
              ...about(worker),
              body: { title: withoutIt },
            });

            const rows = await previewed(worker.party, { doNotPublish: true });

            expect(
              Object.fromEntries(rows.map((row) => [row.doc_id, row.title])),
            ).toEqual({ [hiddenPage]: null, [shownPage]: withoutIt });
          });
        },
      );

      it.each([
        ["a title", LEGAL, `Friends of ${LEGAL}`, "/friends"],
        [
          "an address",
          LEGAL,
          "Friends",
          "/friends-of-ines-maria-duarte-santos",
        ],
        [
          "an address that dropped letters",
          "Ødegård Åse",
          "Friends",
          "/friends-of-deg-rd-se",
        ],
      ])(
        "of another restricted worker in %s is withheld from this worker's lists too",
        async (_name, legal, title, path) => {
          await aside(async () => {
            const worker = await addWorker({ display: "Staff label" });

            const doc = await addPage({
              ...about(worker),
              path,
              body: { title },
            });

            const change = {
              level: "restricted",
              alias: "The Quiet Carpenter",
            } as const;

            await expect(
              previewed(worker.party, change),
            ).resolves.toMatchObject([{ doc_id: doc, title, path }]);

            const other = await addWorker({ display: "Ines Duarte", legal });
            await setStored(other.party, {
              level: "restricted",
              alias: "The Radio Worker",
            });

            const withheld = [{ doc_id: doc, title: null, path: null }];

            await expect(
              previewed(worker.party, change),
            ).resolves.toMatchObject(withheld);
            await restrict(worker.party, change);
            await expect(workerPages(worker.party)).resolves.toMatchObject(
              withheld,
            );
          });
        },
      );
    });

    describe("who may ask", () => {
      const readers = (party: string) => ({
        preview: [
          "select * from public.preview_worker_restriction($1, null, null, true)",
          [party],
        ] as const,
        worker: [
          "select * from public.worker_withdrawn_pages($1)",
          [party],
        ] as const,
        editor: [
          "select * from public.site_pages_withdrawn_for_safety()",
          [],
        ] as const,
      });

      it("only staff who may restrict publication see a worker's pages, and only staff who edit or publish the site see the editor's list", async () => {
        await aside(async () => {
          const worker = await addWorker(ORDINARY);
          await pagesOf(worker, await addWorker());
          await restrict(worker.party, {
            level: "restricted",
            alias: "The Radio Worker",
          });

          const people = new Map<string, Who>([
            ["administrator", admin],
            ["missionary", who(id, "UM", "mM", "TA")],
            ["donor", who(id, "UDA", "mDA", "TA")],
            ...STAFF_ROLES.map(
              (role) =>
                [
                  role,
                  who(id, `U_${role}` as const, `m_${role}` as const, "TA"),
                ] as const,
            ),
          ]);

          const seen = { safety: 0, site: 0, neither: 0 };

          for (const [name, caller] of people) {
            const { rows } = await act(
              caller,
              `select authz.assignment_holds('safety.restrict_publication') as safety,
                      authz.assignment_holds('web_studio.edit') or authz.assignment_holds('web_studio.publish') as site`,
            );

            const { safety, site } = z
              .strictObject({ safety: z.boolean(), site: z.boolean() })
              .parse(rows[0]);

            seen.safety += safety ? 1 : 0;
            seen.site += site && !safety ? 1 : 0;
            seen.neither += safety || site ? 0 : 1;

            for (const [reader, [sql, params]] of Object.entries(
              readers(worker.party),
            )) {
              const allowed = reader === "editor" ? site : safety;
              const answer = await act(caller, sql, [...params]);

              expect(answer.code, `${name}: ${reader}`).toBe(
                allowed ? null : "42501",
              );
              expect(answer.rows.length > 0, `${name}: ${reader}`).toBe(
                allowed,
              );
            }
          }

          expect(seen.safety).toBeGreaterThan(0);
          expect(seen.site).toBeGreaterThan(0);
          expect(seen.neither).toBeGreaterThan(0);
        });
      });

      it("another organization's administrator gets nothing about these pages, and each organization sees its own", async () => {
        await aside(async () => {
          const ours = await addWorker(ORDINARY);
          const docs = await pagesOf(ours, await addWorker());
          const theirs = await addWorker(ORDINARY, "TB");

          const docsB = await pagesOf(theirs, await addWorker({}, "TB"), "TB");

          await expect(
            preview(ours.party, { doNotPublish: true }, adminB),
          ).resolves.toMatchObject({ code: "P0002", rows: [] });

          const own = await previewed(ours.party, { doNotPublish: true });
          const foreign = new Set<string>(Object.values(docsB));
          expect(own).not.toEqual([]);
          expect(own.filter((row) => foreign.has(row.doc_id))).toEqual([]);

          const headsB = await heads("TB");
          await restrict(ours.party, { doNotPublish: true });
          await expect(heads("TB")).resolves.toEqual(headsB);
          await expect(audits("TB")).resolves.toEqual([]);
          await expect(records("TB")).resolves.toEqual([]);

          await expect(workerPages(ours.party, adminB)).resolves.toEqual([]);
          await expect(editorPages(adminB)).resolves.toEqual([]);

          await restrict(theirs.party, { doNotPublish: true }, adminB);
          const mine = new Set<string>(Object.values(docs));

          for (const rows of [
            await workerPages(theirs.party, adminB),
            await editorPages(adminB),
          ]) {
            expect(rows).toHaveLength(Object.keys(EVERYTHING).length);
            expect(rows.filter((row) => mine.has(row.doc_id))).toEqual([]);
          }

          await expect(workerPages(theirs.party)).resolves.toEqual([]);

          const naming = {
            sub: "UBS",
            headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mBS },
          } satisfies Who;

          for (const [sql, params] of Object.values(readers(ours.party))) {
            await expect(act(naming, sql, [...params])).resolves.toMatchObject({
              code: "42501",
              rows: [],
            });
          }
        });
      });
    });

    describe("the migration", () => {
      async function catalog(signatures: string[]) {
        return readRows(
          (
            await db.query(
              `select s as signature,
                      pg_catalog.pg_get_functiondef(p.oid) as definition,
                      pg_catalog.md5(p.prosrc) as body,
                      pg_catalog.pg_get_userbyid(p.proowner)::text as owner,
                      p.proacl::text as acl,
                      pg_catalog.obj_description(p.oid, 'pg_proc') as comment
                 from unnest($1::text[]) with ordinality as u(s, n)
                 left join pg_catalog.pg_proc p on p.oid = to_regprocedure(s)
                order by n`,
              [signatures],
            )
          ).rows,
        );
      }

      const committed = async () =>
        readColumn((await db.query(checkSql(FORWARD))).rows[0], "committed");

      it("keeps the record private: row security is on and forced, no request role holds a privilege on it or on the private functions, and only signed-in callers run the public ones", async () => {
        await aside(async () => {
          const table = await db.query(
            `select c.relrowsecurity, c.relforcerowsecurity,
                  array(select r from unnest(array['anon', 'authenticated', 'service_role']) r
                         where has_table_privilege(r, c.oid, 'select, insert, update, delete, truncate, references, trigger')) as held
             from pg_catalog.pg_class c where c.oid = to_regclass($1)`,
            [RECORD],
          );

          expect(table.rows).toEqual([
            { relrowsecurity: true, relforcerowsecurity: true, held: [] },
          ]);

          const functions = await db.query(
            `select f as fn,
                  array(select r from unnest(array['public', 'anon', 'authenticated', 'service_role']) r
                         where has_function_privilege(r, f::regprocedure, 'execute')) as roles
             from unnest($1::text[]) f`,
            [ADDED],
          );

          for (const { fn, roles } of readRows(functions.rows)) {
            expect({ fn, roles }).toEqual({
              fn,
              roles: readText(fn).startsWith("private.")
                ? []
                : ["authenticated"],
            });
          }
        });
      });

      it("has one judge: the withdrawal and the dialog's list both call it, and neither keeps a copy", async () => {
        await aside(async () => {
          const read = await db.query(
            `select p.oid::regprocedure::text as fn from pg_catalog.pg_proc p
            where p.prosrc like '%private.judge_live_site_heads(%' order by p.oid::regprocedure::text collate "C"`,
          );

          expect(read.rows).toEqual([
            { fn: "preview_worker_restriction(uuid,text,text,boolean)" },
            { fn: WITHDRAW },
          ]);

          const readsLinks = await db.query(
            `select p.oid::regprocedure::text as fn from pg_catalog.pg_proc p
            where p.prosrc like '%private.extract_core_links_from_body(%'
              and p.prosrc like '%site_release_heads%' and p.prosrc like '%live%'
              and p.prosrc like '%unsafe_workers%'`,
          );

          expect(readsLinks.rows).toEqual([
            {
              fn: "private.judge_live_site_heads(uuid,uuid[],text[])",
            },
          ]);
        });
      });

      it("checks the alias before it takes pages down", async () => {
        const { rows } = await db.query(
          `select tgname::text as name from pg_catalog.pg_trigger
            where tgrelid = 'public.parties'::regclass
              and tgname in ('parties_alias_check', 'parties_withdraw_site_releases')
              and tgenabled = 'O' and (tgtype & 2) = 0
            order by tgname::text collate "C"`,
        );

        expect(rows).toEqual([
          { name: "parties_alias_check" },
          { name: "parties_withdraw_site_releases" },
        ]);
      });

      it("down removes what it added and restores each replaced function byte for byte, up again gives the same functions, and the recovery check is true only while it is in force", async () => {
        await aside(async () => {
          for (const rollback of [MENU_ROLLBACK, ...LATER_ROLLBACKS]) {
            await db.query(migrationBody(rollback));
          }

          const replaced = await catalog(Object.keys(BODY_BEFORE));
          const added = await catalog(ADDED);
          await expect(committed()).resolves.toBe(true);

          await db.query(migrationBody(ROLLBACK));
          await expect(committed()).resolves.toBe(false);
          expect((await catalog(ADDED)).map((row) => row.definition)).toEqual(
            ADDED.map(() => null),
          );
          await expect(
            db.query("select to_regclass($1) as t", [RECORD]),
          ).resolves.toMatchObject({ rows: [{ t: null }] });

          const restored = await catalog(Object.keys(BODY_BEFORE));
          expect(
            Object.fromEntries(
              restored.map((row) => [readText(row.signature), row.body]),
            ),
          ).toEqual(BODY_BEFORE);
          expect(
            restored.map(({ owner, acl, comment }) => ({
              owner,
              acl,
              comment,
            })),
          ).toEqual(
            replaced.map(({ owner, acl, comment }) => ({
              owner,
              acl,
              comment,
            })),
          );

          await db.query(migrationBody(FORWARD));
          await expect(committed()).resolves.toBe(true);
          await expect(catalog(Object.keys(BODY_BEFORE))).resolves.toEqual(
            replaced,
          );
          await expect(catalog(ADDED)).resolves.toEqual(added);
        });
      });

      it("the menu restriction check keeps its definition, owner, grants and comment after rollback and reapplication", async () => {
        await aside(async () => {
          const judge = ["private.judge_live_site_heads(uuid,uuid[],text[])"];

          const inForce = async () =>
            readColumn(
              (await db.query(checkSql(MENU_RESTRICTION))).rows[0],
              "committed",
            );

          const before = await catalog(judge);
          await expect(inForce()).resolves.toBe(true);

          await db.query(migrationBody(MENU_ROLLBACK));
          await expect(inForce()).resolves.toBe(false);

          await db.query(migrationBody(MENU_RESTRICTION));
          await expect(inForce()).resolves.toBe(true);
          await expect(catalog(judge)).resolves.toEqual(before);
          await expect(
            db.query(migrationBody(MENU_RESTRICTION)),
          ).rejects.toThrow("Expected one matching section");
        });
      });

      it("a second run stops at its first statement", async () => {
        await aside(async () => {
          await expect(db.query(migrationBody(FORWARD))).rejects.toThrow(
            /unexpected definition/i,
          );
        });
      });
    });
  },
);
