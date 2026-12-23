import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { jsonInstant } from "../shared/json-instant";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  compareText,
  keepAs,
} from "./harness";
import {
  readRequiredRow,
  readRow,
  readRows,
  readColumn,
  readText,
  readInteger,
  readRowId,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const NOTES = "public.crm_notes_page(uuid,text,text,boolean,integer,integer)";

const RELATIONSHIPS =
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)";

function readPage(value: unknown): ReturnType<typeof readRow> & {
  rows: ReturnType<typeof readRows>;
  totalCount: number;
} {
  const page = readRow(value);

  if (!Array.isArray(page.rows)) {
    throw new TypeError("Expected CRM rows");
  }

  const rows = readRows(page.rows);
  const totalCount = readInteger(page.totalCount);

  return { ...page, rows, totalCount };
}

type Row = ReturnType<typeof readRow>;

type Key = (row: Row) => string | number;

const RELATIONSHIP_KEYS = {
  updatedAt: (row) => Date.parse(String(row.updatedAt)),
  lastActivityAt: (row) => Date.parse(String(row.updatedAt)),
  createdAt: (row) => Date.parse(String(row.createdAt)),
  displayName: (row) => String(row.displayName),
  domain: (row) => String(row.domain),
  status: (row) => readText(row.status ?? ""),
  commitmentAmountCents: (row) => Number(row.commitmentAmountCents ?? 0),
} satisfies Record<string, Key>;

const NOTE_KEYS = {
  updatedAt: (row) => Date.parse(String(row.updated_at)),
  createdAt: (row) => Date.parse(String(row.created_at)),
  title: (row) => String(row.title),
} satisfies Record<string, Key>;

function compareStatus(left: string | null, right: string | null) {
  return compareText(String(left), String(right));
}

function ordered(rows: Row[], key: Key, descending: boolean) {
  const compare = (x: string | number, y: string | number) => {
    if (x < y) {
      return -1;
    }

    return x > y ? 1 : 0;
  };

  return [...rows]
    .sort((a, b) => {
      const by = compare(key(a), key(b));

      if (by !== 0) {
        return descending ? -by : by;
      }

      return compare(String(a.id), String(b.id));
    })
    .map((row) => readRowId(row));
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 WP5 rest r6 (brief invariants 9 and 10, ruling WP5 part 2 Q11): CRM notes and relationships page in Postgres on the caller's token, keeping what the Node model guaranteed and adding the paging and care-gate rules; each case rolls back",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const id: Record<string, string> = {};
    const key = (name: string) => (id[name] ??= randomUUID());
    const PEOPLE = ["staff", "care", "admin", "other"] as const;

    async function tx<T>(fn: () => Promise<T>) {
      for (const k of Object.keys(id)) {
        if (!Reflect.deleteProperty(id, k)) {
          throw new TypeError(`Cannot remove ${k}`);
        }
      }

      await db.query("begin");

      try {
        const T = key("T");
        const U = key("U");
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'r6 T', 'r6-t-' || $1::text), ($2::uuid, 'r6 U', 'r6-u-' || $2::text)",
          [T, U],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'T', 'US', 'usd', 'T'), ($2, $2, 'U', 'US', 'usd', 'U')",
          [T, U],
        );

        for (const who of PEOPLE) {
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'r6-' || $1::text || '@example.test', now())",
            [key(who)],
          );
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, 'staff', $4, $5, true)",
            [
              key(`m:${who}`),
              key(who),
              who === "other" ? U : T,
              who === "care" ? "member_care" : "development",
              who === "admin",
            ],
          );
        }

        return await fn();
      } finally {
        await db.query("rollback");
      }
    }

    const as = asRole(db, id);
    const keep = keepAs(db, id);

    async function call(who: (typeof PEOPLE)[number], sql: string) {
      const out = await as(
        "authenticated",
        {
          sub: who,
          headers: {
            "x-asym-tenant": readText(who === "other" ? id.U : id.T),
            "x-asym-assignment": readText(id[`m:${who}`]),
          },
        },
        sql,
      );

      expect(out.code, out.message).toBeNull();

      return readPage(readColumn(out.rows[0], "page"));
    }

    const relationships = (
      who: (typeof PEOPLE)[number],
      options: {
        search?: string;
        domains?: string[];
        sort?: string;
        descending?: boolean;
        offset?: number;
        limit?: number;
        tenant?: string;
      } = {},
    ) =>
      call(
        who,
        `select public.crm_relationships_page('${options.tenant ?? id.T}', ${options.search ? `'${options.search}'` : "null"}, '{${(options.domains ?? []).join(",")}}'::text[], '${options.sort ?? "updatedAt"}', ${options.descending ?? true}, ${options.offset ?? 0}, ${options.limit ?? 100}, '2026-11-26T00:00:00Z') page`,
      );

    const notes = (
      who: (typeof PEOPLE)[number],
      options: {
        search?: string;
        sort?: string;
        descending?: boolean;
        offset?: number;
        limit?: number;
      } = {},
    ) =>
      call(
        who,
        `select public.crm_notes_page('${id.T}', ${options.search ? `'${options.search}'` : "null"}, '${options.sort ?? "updatedAt"}', ${options.descending ?? true}, ${options.offset ?? 0}, ${options.limit ?? 100}) page`,
      );

    const donor = (
      name: string | null,
      fields: {
        type?: string | null;
        organization?: string;
        spouse?: string | null;
        status?: string | null;
        location?: string;
        at?: string;
      } = {},
      tenant = id.T,
    ) => {
      const row = randomUUID();

      return db
        .query(
          `insert into public.donors (id, tenant_id, party_id, name, type, organization, spouse, status, location, updated_at, created_at)
           values ($1, $2, public.donor_party_for_insert($2, null, $3, null), $3, $4, $5, $6, $7, $8, coalesce($9::timestamptz, now()), coalesce($9::timestamptz, now()))`,
          [
            row,
            tenant,
            name,
            fields.type === undefined ? "individual" : fields.type,
            fields.organization ?? null,
            fields.spouse ?? null,
            fields.status ?? null,
            fields.location ?? null,
            fields.at ?? "2026-08-18T12:00:00Z",
          ],
        )
        .then(() => row);
    };

    const pledge = (fields: {
      id?: string;
      donor?: string | null;
      amount?: number;
      frequency?: string | null;
      currency?: string;
      status?: string | null;
      start?: string | null;
    }) =>
      db.query(
        "insert into public.donor_pledges (id, tenant_id, donor_id, amount, frequency, currency, status, start_date, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8, '2026-01-01T00:00:00Z')",
        [
          fields.id ?? randomUUID(),
          id.T,
          fields.donor ?? null,
          fields.amount ?? 12_000,
          "frequency" in fields ? fields.frequency : "monthly",
          fields.currency ?? "usd",
          "status" in fields ? fields.status : "active",
          "start" in fields ? fields.start : "2026-01-01",
        ],
      );

    const careWorker = async () => {
      const party = randomUUID();
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Cared-for worker')",
        [party, id.T],
      );
      await db.query(
        "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id, created_at, updated_at) values ($1, $2, $3, $2, '2026-07-01T00:00:00Z', '2026-07-01T00:00:00Z')",
        [key("careWorker"), id.T, party],
      );
    };

    const care = (type: string, title: string, description = "Detail") =>
      db.query(
        "insert into public.member_care_activities (id, tenant_id, missionary_id, author_user_id, type, title, description, occurred_at) values ($1, $2, $3, $4, $5, $6, $7, '2026-08-02T00:00:00Z')",
        [randomUUID(), id.T, id.careWorker, id.care, type, title, description],
      );

    it("both functions are postgres-owned invokers with an empty search path, EXECUTE for authenticated only (red: 42883)", async () => {
      const r = await db.query(
        `select p.oid::regprocedure::text fn, p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig,
                (select string_agg(a.grantee::regrole::text, '+' order by a.grantee::regrole::text) from aclexplode(p.proacl) a
                  where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) grantees
           from pg_proc p where p.oid in ($1::regprocedure, $2::regprocedure) order by 1`,
        [NOTES, RELATIONSHIPS],
      );

      expect(r.rows).toEqual([
        {
          fn: "crm_notes_page(uuid,text,text,boolean,integer,integer)",
          prosecdef: false,
          owner: "postgres",
          proconfig: ['search_path=""'],
          grantees: "authenticated",
        },
        {
          fn: "crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)",
          prosecdef: false,
          owner: "postgres",
          proconfig: ['search_path=""'],
          grantees: "authenticated",
        },
      ]);
    });

    it("lists the tenant's people, households, churches, organizations, workers and pledges in the service's row shape, and never another tenant's (D-18, AL-2678 WP5-Expand: the worker's name comes from its Party's account-linked login; red: 42883)", () =>
      tx(async () => {
        const jordan = await donor("Jordan Lee");

        const pat = await donor("Pat Rivera", {
          spouse: "Alex Rivera",
          at: "2026-08-18T11:00:00Z",
        });

        const grace = await donor(null, {
          type: "church",
          organization: "Grace Church",
          at: "2026-08-18T10:00:00Z",
        });

        const acme = await donor(null, {
          type: "Company",
          organization: "Acme Builders",
          at: "2026-08-18T09:30:00Z",
        });

        await donor("Other Tenant Donor", {}, id.U);
        const party = randomUUID();
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Worker Party')",
          [party, id.T],
        );
        await db.query(
          "update public.profiles set display_name = 'Sam Ortiz' where id = $1",
          [id.staff],
        );
        await db.query(
          "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id, location, created_at, updated_at) values ($1, $2, $3, $2, ' Kampala ', '2026-08-18T08:00:00Z', '2026-08-18T08:00:00Z')",
          [key("worker"), id.T, party],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
          [id.T, id.staff, party],
        );
        await pledge({ id: key("pledge"), donor: jordan, amount: 25_000 });

        const page = await relationships("staff");

        const byId = Object.fromEntries(
          page.rows.map((row) => [readRowId(row), row]),
        );

        expect(Object.keys(byId).sort()).toEqual(
          [
            `person:${jordan}`,
            `person:${pat}`,
            `household:${pat}`,
            `church:${grace}`,
            `organization:${acme}`,
            `missionary:${id.worker}`,
            `commitment:${id.pledge}`,
          ].sort(),
        );
        const seededAt = await jsonInstant(db, "2026-08-18T12:00:00Z");

        expect(byId[`person:${jordan}`]).toEqual({
          authorityLabel: "Asym CRM",
          authorityScope: "crm_relationship",
          commitmentAmountCents: null,
          commitmentCurrency: null,
          commitmentFrequency: null,
          createdAt: seededAt,
          dedupeKey: "person:jordan-lee",
          displayName: "Jordan Lee",
          donorId: jordan,
          domain: "people",
          id: `person:${jordan}`,
          lastActivityAt: seededAt,
          location: null,
          memberCount: null,
          primaryContactName: null,
          recordId: jordan,
          recordKind: "person",
          relationshipKind: "person",
          secondaryLabel: null,
          sourceSystem: "Asym CRM",
          status: null,
          tenantId: id.T,
          typeKnown: true,
          updatedAt: seededAt,
        });
        expect(byId[`household:${pat}`]).toMatchObject({
          displayName: "Pat Rivera Household",
          domain: "households",
          donorId: pat,
          memberCount: 2,
          primaryContactName: "Alex Rivera",
          secondaryLabel: "Alex Rivera",
          dedupeKey: "household:pat-rivera-household",
        });
        expect(byId[`person:${pat}`]).toMatchObject({
          primaryContactName: "Alex Rivera",
          secondaryLabel: "Alex Rivera",
        });
        expect(byId[`church:${grace}`]).toMatchObject({
          displayName: "Grace Church",
          domain: "churches",
          secondaryLabel: null,
        });
        expect(byId[`organization:${acme}`]).toMatchObject({
          displayName: "Acme Builders",
          domain: "organizations",
        });
        expect(byId[`missionary:${id.worker}`]).toMatchObject({
          displayName: "Sam Ortiz",
          domain: "people",
          donorId: null,
          secondaryLabel: "Missionary",
          location: "Kampala",
          dedupeKey: "person:sam-ortiz",
        });
        expect(byId[`commitment:${id.pledge}`]).toMatchObject({
          displayName: "Jordan Lee pledge",
          domain: "pledges",
          donorId: jordan,
          commitmentAmountCents: 25_000,
          commitmentCurrency: "usd",
          commitmentFrequency: "monthly",
          primaryContactName: "Jordan Lee",
          secondaryLabel: "monthly",
          relationshipKind: "monthly",
          authorityLabel: "Asym finance summary",
          sourceSystem: "Asym finance summary",
          updatedAt: "2026-01-01",
        });
        expect(JSON.stringify(page)).not.toContain("Other Tenant Donor");
        expect(page.totalCount).toBe(7);
        expect(page.report).toMatchObject({
          totalRows: 7,
          householdCount: 1,
          domainCounts: {
            people: 3,
            households: 1,
            organizations: 1,
            churches: 1,
            pledges: 1,
            activity: 0,
          },
        });
      }));

    it("counts and lists a donor whose type is not known apart from people and a foundation as an organization, whatever the name says, and keeps the words the running release reads (AL-3544; red: both are people, or churches by name)", () =>
      tx(async () => {
        const person = await donor("Jordan Lee");
        const missing = await donor("Jordan Lee", { type: null });
        const blank = await donor("Casey Park", { type: " " });
        const named = await donor("Grace Church", { type: null });
        const churchill = await donor("Anna Churchill", { type: null });
        const trust = await donor("Hope Trust", { type: "foundation" });

        const mercy = await donor("Mercy Ministry Foundation", {
          type: "foundation",
        });

        const church = await donor("Hillside", { type: "church" });
        const individual = await donor("Harvest Ministry");

        const organization = await donor("Church Supplies", {
          type: "organization",
        });

        const page = await relationships("staff");

        const seen = Object.fromEntries(
          page.rows.map((row) => [
            String(row.recordId),
            [row.domain, row.recordKind, row.typeKnown],
          ]),
        );

        expect(seen).toEqual({
          [person]: ["people", "person", true],
          [missing]: ["people", "person", false],
          [blank]: ["people", "person", false],
          [named]: ["people", "person", false],
          [churchill]: ["people", "person", false],
          [trust]: ["organizations", "organization", true],
          [mercy]: ["organizations", "organization", true],
          [church]: ["churches", "church", true],
          [individual]: ["churches", "church", true],
          [organization]: ["churches", "church", true],
        });
        expect(page.report).toMatchObject({
          totalRows: 10,
          domainCounts: {
            people: 1,
            unknown: 4,
            churches: 3,
            organizations: 2,
          },
          duplicatePersonCandidates: 0,
        });

        const ids = async (options: Parameters<typeof relationships>[1]) =>
          (await relationships("staff", options)).rows
            .map((row) => String(row.recordId))
            .sort();

        await expect(ids({ domains: ["people"] })).resolves.toEqual([person]);
        await expect(ids({ domains: ["unknown"] })).resolves.toEqual(
          [missing, blank, named, churchill].sort(),
        );
        await expect(ids({ domains: ["organizations"] })).resolves.toEqual(
          [trust, mercy].sort(),
        );
        await expect(ids({ domains: ["churches"] })).resolves.toEqual(
          [church, individual, organization].sort(),
        );
        await expect(ids({ search: "person" })).resolves.toEqual([person]);
      }));

    it("names a worker with no profile 'Missionary' and one whose profile is no member 'Former member'; links a pledge only to a donor of this tenant; leaks no finance identifier (D-18, AL-2678 WP5-Expand: a worker's profile is its Party's account-linked login)", () =>
      tx(async () => {
        const jordan = await donor("Jordan Lee", { spouse: "Pat Lee" });
        const elsewhere = await donor("Elsewhere", {}, id.U);

        for (const [worker, profile] of [
          ["noProfile", null],
          ["former", id.other],
        ] as const) {
          const party = randomUUID();
          await db.query(
            "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Worker')",
            [party, id.T],
          );
          await db.query(
            "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $2)",
            [key(worker), id.T, party],
          );

          if (profile) {
            await db.query(
              "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
              [id.T, profile, party],
            );
          }
        }

        await pledge({ id: key("known"), donor: jordan, amount: 1000 });
        await pledge({ id: key("orphan"), donor: elsewhere, amount: 1000 });
        await db.query(
          "update public.donor_pledges set stripe_subscription_id = 'sub_secret', payment_method = 'pm_secret' where tenant_id = $1",
          [id.T],
        );

        const page = await relationships("staff");

        const row = (rid: string) =>
          readRequiredRow(page.rows.find((r) => r.id === rid));

        expect(row(`missionary:${id.noProfile}`).displayName).toBe(
          "Missionary",
        );
        expect(row(`missionary:${id.former}`).displayName).toBe(
          "Former member",
        );
        expect(row(`person:${jordan}`).donorId).toBe(jordan);
        expect(row(`household:${jordan}`).donorId).toBe(jordan);
        expect(row(`commitment:${id.known}`).donorId).toBe(jordan);
        expect(row(`commitment:${id.orphan}`)).toMatchObject({
          donorId: null,
          displayName: "Pledge",
          primaryContactName: null,
        });
        expect(JSON.stringify(page)).not.toMatch(/sub_secret|pm_secret/);

        const pledges = await relationships("staff", { domains: ["pledges"] });
        expect(pledges.rows.map((r) => readRowId(r)).sort()).toEqual(
          [`commitment:${id.known}`, `commitment:${id.orphan}`].sort(),
        );
        expect(pledges.totalCount).toBe(2);
        expect(pledges.report).toEqual(page.report);
      }));

    it("care: nobody sees Member Care here, the care reader included: adding care activity of every kind and marking the worker for attention changes no row, date, count, total, filter answer or page length (AL-2899 criterion 3; red: the care reader gets a row)", () =>
      tx(async () => {
        await donor("Jordan Lee", { spouse: "Alex Lee" });
        await donor("Check Point Church", { type: "church" });
        await pledge({ frequency: "monthly" });
        await careWorker();

        const capture = async (who: (typeof PEOPLE)[number]) => ({
          all: await relationships(who),
          activity: await relationships(who, { domains: ["activity"] }),
          people: await relationships(who, { domains: ["people"] }),
          search: await relationships(who, { search: "check" }),
          careSearch: await relationships(who, { search: "member care" }),
          byDomain: await relationships(who, { sort: "domain" }),
          firstPage: await relationships(who, { limit: 2 }),
          lastPage: await relationships(who, { limit: 2, offset: 4 }),
        });

        const before = {
          care: await capture("care"),
          admin: await capture("admin"),
          staff: await capture("staff"),
        };

        await care("check_in", "Weekly check-in", "Follow-up call");
        await care("video_call", "Scared of flying");
        await care("in_person_visit", "A private conversation");
        await care("pastoral_note", "Pastoral note", "Confidential");
        await care("crisis_intervention", "Crisis intervention");
        await care("care_plan_update", "Care plan");

        const careReader = {
          sub: "care",
          headers: {
            "x-asym-tenant": readText(id.T),
            "x-asym-assignment": readText(id["m:care"]),
          },
        };

        const marked = await keep(
          "authenticated",
          careReader,
          `select id from public.set_manual_attention_flag('${id.careWorker}', true)`,
        );

        expect(marked.code, marked.message).toBeNull();
        expect(marked.rows).toEqual([{ id: id.careWorker }]);

        const held = await as(
          "authenticated",
          careReader,
          `select id from public.member_care_activities where tenant_id = '${id.T}'`,
        );

        expect(held.code, held.message).toBeNull();
        expect(held.rows).toHaveLength(6);

        expect({
          care: await capture("care"),
          admin: await capture("admin"),
          staff: await capture("staff"),
        }).toEqual(before);

        for (const answers of Object.values(before)) {
          expect(answers.all.totalCount).toBe(5);
          expect(answers.firstPage.rows).toHaveLength(2);
          expect(answers.lastPage.rows).toHaveLength(1);
          expect(answers.activity).toMatchObject({ rows: [], totalCount: 0 });
          expect(answers.careSearch).toMatchObject({ rows: [], totalCount: 0 });
        }
      }));

    it("care: the CRM functions do not name a member care table (AL-2899 criterion 3; red: crm_relationships_page reads member_care_activities)", async () => {
      const r = await db.query(
        `select p.oid::regprocedure::text fn from pg_proc p
          where p.pronamespace = 'public'::regnamespace and p.proname like 'crm\\_%' and p.prosrc ~* 'member_care'`,
      );

      expect(r.rows).toEqual([]);
    });

    it("counts only active pledges toward commitments whatever the status spelling, states each as a monthly equivalent, counts unknown frequencies and keeps currencies apart, ordered by currency", () =>
      tx(async () => {
        for (const [status, amount, frequency, currency] of [
          ["active", 10_000, "monthly", "usd"],
          ["Active", 30_000, "quarterly", "usd"],
          [" ACTIVE ", 120_000, "Annually", "usd"],
          ["active", 1200, "weekly", "usd"],
          ["active", 50_000, "one_time", "usd"],
          ["active", 50_000, null, "usd"],
          ["active", 5000, "Semi-Annual", "CAD"],
          ["paused", 99_999, "monthly", "usd"],
          ["cancelled", 99_999, "monthly", "usd"],
          [null, 99_999, "monthly", "usd"],
        ] as const) {
          await pledge({ status, amount, frequency, currency });
        }

        const page = await relationships("staff");
        expect(readColumn(page.report, "activeCommitments")).toEqual({
          monthlyByCurrency: [
            { currency: "CAD", monthlyCents: 833, pledgeCount: 1 },
            {
              currency: "USD",
              monthlyCents: 10_000 + 10_000 + 10_000 + 5200,
              pledgeCount: 4,
            },
          ],
          pledgeCount: 7,
          unknownFrequencyCount: 2,
        });
        expect(
          page.rows
            .filter((row) => row.domain === "pledges")
            .map((row) => (row.status === null ? null : readText(row.status)))
            .sort(compareStatus),
        ).toEqual(
          [
            "ACTIVE",
            "Active",
            "active",
            "active",
            "active",
            "active",
            "active",
            "cancelled",
            "paused",
            null,
          ].sort(compareStatus),
        );
      }));

    it("states an annual pledge that does not divide by twelve as the removed TypeScript did, to the cent: 12,006 a year is 1,001 a month (fix round F15; red: 1,000, from a truncated one-twelfth)", () =>
      tx(async () => {
        await pledge({
          amount: 12_006,
          frequency: "annually",
          status: "active",
        });
        const page = await relationships("staff");
        expect(Math.round(12_006 * (1 / 12))).toBe(1001);
        expect(readColumn(page.report, "activeCommitments")).toMatchObject({
          monthlyByCurrency: [
            { currency: "USD", monthlyCents: 1001, pledgeCount: 1 },
          ],
        });
      }));

    it("an offset at the top of the integer range answers an empty page with the exact total, never an overflow (fix round F10; red: 22003)", () =>
      tx(async () => {
        await donor("Edge of the range");
        await db.query(
          "insert into public.crm_notes (tenant_id, title, body, visibility) values ($1, 'Edge note', 'Body', 'standard')",
          [id.T],
        );
        const whole = await relationships("staff");
        const far = await relationships("staff", { offset: 2_147_483_647 });
        expect(far.rows).toEqual([]);
        expect(far.totalCount).toBe(whole.totalCount);
        const farNotes = await notes("staff", { offset: 2_147_483_647 });
        expect(farNotes.rows).toEqual([]);
        expect(farNotes.totalCount).toBe(1);
      }));

    it("counts church-named organization duplicates and duplicate people as merge candidates, separately", () =>
      tx(async () => {
        await donor(null, { type: "church", organization: "Grace Church" });
        await donor(null, {
          type: "organization",
          organization: "Grace Church",
        });
        await donor("Jordan Lee");
        await donor("  jordan  LEE ");
        const page = await relationships("staff");
        expect(page.report).toMatchObject({
          duplicateCompanyCandidates: 1,
          duplicatePersonCandidates: 1,
        });
      }));

    it("pages exactly over tied sort keys in either direction and every sort field: disjoint, complete, in the order an independent comparator over the whole set gives, ending on the unique id; totalCount is the filtered set and the report the whole authorized set (fix round F11: compared in the order returned; red on a function that ignores the sort)", () =>
      tx(async () => {
        for (let i = 0; i < 37; i += 1) {
          await donor(`Tied ${i % 3}`, {
            status: i % 2 ? "active" : null,
            spouse: i % 5 === 0 ? "Spouse" : null,
          });
        }

        for (let i = 0; i < 11; i += 1) {
          await pledge({ amount: i % 2 ? 500 : 900 });
        }

        const whole = await relationships("staff", { limit: 100 });
        const everyId = whole.rows.map((row) => readRowId(row)).sort();
        expect(whole.totalCount).toBe(everyId.length);

        for (const sort of [
          "updatedAt",
          "lastActivityAt",
          "createdAt",
          "displayName",
          "domain",
          "status",
          "commitmentAmountCents",
        ] as const) {
          for (const descending of [false, true]) {
            const seen: string[] = [];

            for (let offset = 0; offset < whole.totalCount; offset += 7) {
              const page = await relationships("staff", {
                sort,
                descending,
                offset,
                limit: 7,
              });

              expect(page.totalCount).toBe(whole.totalCount);
              seen.push(...page.rows.map((row) => readRowId(row)));
            }

            expect([sort, descending, seen.length]).toEqual([
              sort,
              descending,
              everyId.length,
            ]);
            expect([sort, descending, seen]).toEqual([
              sort,
              descending,
              ordered(whole.rows, RELATIONSHIP_KEYS[sort], descending),
            ]);
          }
        }

        const people = await relationships("staff", {
          domains: ["people"],
          search: "tied 1",
        });

        expect(people.totalCount).toBe(12);
        expect(people.report).toEqual(whole.report);
        expect(readColumn(whole.report, "totalRows")).toBe(whole.totalCount);
      }));

    it("notes: restricted notes are in neither the rows nor the total for staff and in both for the administrator; search totals are exact; tied keys page disjoint and complete, in the order an independent comparator gives; another tenant's notes never (red: 42883; fix round F11: compared in the order returned)", () =>
      tx(async () => {
        const at = "2026-08-18T12:00:00Z";

        for (let i = 0; i < 29; i += 1) {
          await db.query(
            "insert into public.crm_notes (tenant_id, title, body, visibility, author_name, linked_record_label, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $7, $7)",
            [
              id.T,
              `Note ${i % 4}`,
              i % 3 ? "Plain body" : "Line one\n\n  line two",
              i < 5 ? "restricted" : "standard",
              i === 7 ? " " : "Author Ann",
              i === 9 ? "Linked Lab" : null,
              i < 20 ? at : `2026-08-${10 + (i % 5)}T00:00:00Z`,
            ],
          );
        }

        await db.query(
          "insert into public.crm_notes (tenant_id, title, body, visibility) values ($1, 'Other tenant', 'Body', 'standard')",
          [id.U],
        );
        const staff = await notes("staff", { limit: 100 });
        const admin = await notes("admin", { limit: 100 });
        expect(staff.totalCount).toBe(24);
        expect(admin.totalCount).toBe(29);
        expect(staff.rows.some((row) => row.visibility === "restricted")).toBe(
          false,
        );
        expect(JSON.stringify(admin)).not.toContain("Other tenant");
        expect(
          (await notes("staff", { search: "line one line two" })).totalCount,
        ).toBe((await notes("staff", { search: "line one" })).totalCount);
        expect(
          (await notes("staff", { search: "MISSION control" })).totalCount,
        ).toBe(1);
        expect((await notes("staff", { search: "lab" })).totalCount).toBe(1);
        expect((await notes("staff", { search: "note 1" })).totalCount).toBe(6);
        const everyId = staff.rows.map((row) => readRowId(row)).sort();

        for (const sort of ["updatedAt", "createdAt", "title"] as const) {
          for (const descending of [false, true]) {
            const seen: string[] = [];

            for (let offset = 0; offset < staff.totalCount; offset += 5) {
              seen.push(
                ...(
                  await notes("staff", { sort, descending, offset, limit: 5 })
                ).rows.map((row) => readRowId(row)),
              );
            }

            expect([sort, descending, [...seen].sort()]).toEqual([
              sort,
              descending,
              everyId,
            ]);
            expect([sort, descending, seen]).toEqual([
              sort,
              descending,
              ordered(staff.rows, NOTE_KEYS[sort], descending),
            ]);
          }
        }
      }));
  },
);
