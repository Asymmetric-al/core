import { SUPPORT_CONVERSATION_STATUSES } from "@asym/database/collections/support-hub.schema";
import { Client, escapeLiteral } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
  migration,
} from "../issue-2675/harness";
import { readMembershipIds } from "../issue-2676/membership-ids";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const SUFFIX = "_al1668_unassigned_conversations";
const REMINDER = "2099-01-04T09:00:00+00:00";

type Stored = {
  id: string;
  at?: string;
  status?: string;
  assignee?: string;
  team?: string;
  inbox?: string;
  subject?: string;
  email?: string;
  name?: string;
};

type Ask = {
  status?: string;
  inbox?: string;
  labels?: string[];
  term?: string;
  after?: { at: string; id: string };
  limit?: number | null;
};

const literal = (value: string | number | null | undefined) =>
  value === null || value === undefined ? "null" : escapeLiteral(String(value));

const listOf = (values: readonly string[] | undefined) =>
  values ? `array[${values.map(literal).join(", ")}]::text[]` : "null";

const objects = (value: unknown) => readRows(Array.isArray(value) ? value : []);

describe.skipIf(!ADMIN_URL)(
  "AL-1668: the unfinished conversations nobody has (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const ids = readMembershipIds(fixtureIds());
    const { TA, TB } = ids;

    const staff = (sub: string, tenant: string, assignment: string) => ({
      sub,
      headers: { "x-asym-tenant": tenant, "x-asym-assignment": assignment },
    });

    const STAFF = staff("UDEV", TA, ids.mDev);
    const OTHER_STAFF = staff("UB", TB, ids.mB);
    const DONOR = staff("UDON", TA, ids.mDonA);

    const callOf = (tenant: string, ask: Ask = {}) =>
      `public.unassigned_support_conversations(${[
        literal(tenant),
        literal(ask.status),
        literal(ask.inbox),
        listOf(ask.labels),
        literal(ask.term),
        literal(ask.after?.at),
        literal(ask.after?.id),
        ask.limit === undefined ? "50" : String(ask.limit),
      ].join(", ")})`;

    async function read(ask: Ask = {}, caller = STAFF, tenant: string = TA) {
      const answer = await asRole(db, ids)(
        "authenticated",
        caller,
        `select to_jsonb(p) as page from ${callOf(tenant, ask)} as p`,
      );

      expect(answer.code, answer.message).toBeNull();
      expect(answer.rows).toHaveLength(1);
      const page = readRow(readColumn(answer.rows[0], "page"));
      const conversations = objects(page.conversations);

      return {
        page,
        conversations,
        total: readInteger(page.total),
        byStatus: {
          open: readInteger(page.open_total),
          pending: readInteger(page.pending_total),
          snoozed: readInteger(page.snoozed_total),
        },
        found: conversations.map((row) => readText(row.id)),
      };
    }

    async function everyPage(limit: number, ask: Ask = {}) {
      const pages: string[][] = [];
      const totals: number[] = [];
      let after: Ask["after"];

      for (;;) {
        const { conversations, found, total } = await read({
          ...ask,
          after,
          limit,
        });

        const last = conversations.at(-1);
        const listed = new Set(pages.flat());

        if (last === undefined || found.some((id) => listed.has(id))) {
          return { pages: last ? [...pages, found] : pages, totals };
        }

        pages.push(found);
        totals.push(total);
        after = { at: readText(last.updated_at), id: readText(last.id) };
      }
    }

    async function store(tenant: string, rows: readonly Stored[]) {
      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, assignee_agent_id, team_id,
            external_contact_email, external_contact_name, snoozed_until, updated_at)
         select $1, r.id, coalesce(r.inbox, 'inbox'), coalesce(r.subject, 'Question'), coalesce(r.status, 'open'),
                r.assignee, r.team, coalesce(r.email, 'someone@example.test'), r.name,
                case when r.status = 'snoozed' then $3::timestamptz end,
                coalesce(r.at, '2026-12-01T00:00:00Z')::timestamptz
           from jsonb_to_recordset($2::jsonb)
             as r(id text, at text, status text, assignee text, team text, inbox text, subject text, email text, name text)`,
        [tenant, JSON.stringify(rows), REMINDER],
      );
    }

    async function record(id: string, name: string, reach: string) {
      await db.query(
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, channel, external_contact_name, request_callback,
            first_message_at, last_message_at, last_message_direction, updated_at)
         values ($1, $2, 'inbox', 'Receipt', 'phone', $3, $4, null, null, null, '2026-12-03T00:00Z')`,
        [TA, id, name, reach],
      );
    }

    async function label(conversation: string, slug: string) {
      await db.query(
        "insert into public.support_conversation_labels (tenant_id, conversation_id, label_id) values ($1, $2, $3)",
        [TA, conversation, `label-${slug}`],
      );
    }

    const during =
      (seed: () => Promise<void>, body: () => Promise<void>) => async () => {
        await db.query("savepoint during");

        try {
          await seed();
          await body();
        } finally {
          await db.query("rollback to savepoint during");
        }
      };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(ids));

      for (const tenant of [TA, TB]) {
        await db.query(
          `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
           select $1, i.id, i.id, i.id || '@org.example.test', i.id || '@org.example.test', i.id, i.id = 'inbox'
             from unnest(array['inbox', 'second']) as i(id)`,
          [tenant],
        );
        await db.query(
          "insert into public.support_agents (tenant_id, id, name, email) values ($1, 'agent', 'Ada Agent', 'ada@org.example.test')",
          [tenant],
        );
        await db.query(
          "insert into public.support_teams (tenant_id, id, name, slug, initials) values ($1, 'team', 'Gift support', 'gifts', 'GS')",
          [tenant],
        );
        await db.query(
          `insert into public.support_labels (tenant_id, id, name, slug, tone)
           select $1, 'label-' || slug, slug, slug, 'blue' from unnest(array['refund', 'visit', 'unused']) as slug`,
          [tenant],
        );
        await store(tenant, [
          {
            id: "waiting-for-a-date",
            at: "2026-12-01T10:00Z",
            status: "snoozed",
          },
          { id: "with-a-team", at: "2026-12-01T10:01Z", team: "team" },
          {
            id: "waiting-for-an-answer",
            at: "2026-12-01T10:02Z",
            status: "pending",
          },
          { id: "finished", at: "2026-12-01T10:04Z", status: "resolved" },
          { id: "somebody-has-it", at: "2026-12-01T10:05Z", assignee: "agent" },
        ]);
      }

      await store(TB, [{ id: "elsewhere", at: "2026-12-01T10:06Z" }]);
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const NOBODY_HAS = [
      "waiting-for-an-answer",
      "with-a-team",
      "waiting-for-a-date",
    ];

    it("lists each one newest first with its own status, reminder and team, and counts exactly those", async () => {
      const { conversations, page, total } = await read();

      expect(total).toBe(3);
      expect(conversations).toMatchObject([
        { id: "waiting-for-an-answer", status: "pending", snoozed_until: null },
        {
          id: "with-a-team",
          status: "open",
          team_id: "team",
          assignee_agent_id: null,
        },
        {
          id: "waiting-for-a-date",
          status: "snoozed",
          snoozed_until: REMINDER,
        },
      ]);
      expect(objects(page.teams)).toMatchObject([
        { id: "team", name: "Gift support", tenant_id: TA },
      ]);
    });

    it(
      "keeps every status but resolved",
      during(
        () =>
          store(
            TA,
            SUPPORT_CONVERSATION_STATUSES.map((status) => ({
              id: `is-${status}`,
              status,
              at: "2026-12-02T00:00Z",
            })),
          ),
        async () => {
          const { found, total } = await read();

          expect(found.filter((id) => id.startsWith("is-")).toSorted()).toEqual(
            SUPPORT_CONVERSATION_STATUSES.filter(
              (status) => status !== "resolved",
            )
              .map((status) => `is-${status}`)
              .toSorted(),
          );
          expect(total).toBe(
            NOBODY_HAS.length + SUPPORT_CONVERSATION_STATUSES.length - 1,
          );
        },
      ),
    );

    it(
      "counts the open, the pending and the snoozed ones apart, over every page and under the same conditions",
      during(
        () =>
          store(TA, [
            { id: "asleep", status: "snoozed", inbox: "second" },
            { id: "asleep-and-taken", status: "snoozed", assignee: "agent" },
            { id: "new", inbox: "second" },
            { id: "new-and-finished", status: "resolved", inbox: "second" },
          ]),
        async () => {
          await expect(read({ limit: 1 })).resolves.toMatchObject({
            total: 5,
            byStatus: { open: 2, pending: 1, snoozed: 2 },
          });
          await expect(read({ inbox: "second" })).resolves.toMatchObject({
            total: 2,
            byStatus: { open: 1, pending: 0, snoozed: 1 },
          });
        },
      ),
    );

    it(
      "finds it on the first page behind 2,001 newer conversations that are taken or finished",
      during(
        () =>
          store(
            TA,
            Array.from({ length: 2001 }, (_, index) => ({
              id: `newer-${index}`,
              at: new Date(Date.UTC(2026, 11, 5, 0, 0, index)).toISOString(),
              ...(index % 2 === 0
                ? { assignee: "agent" }
                : { status: "resolved" }),
            })),
          ),
        async () => {
          await expect(read()).resolves.toMatchObject({
            found: NOBODY_HAS,
            total: 3,
          });
        },
      ),
    );

    it(
      "reaches the oldest by paging past 2,001 newer ones that nobody has either, with one total throughout",
      during(
        () =>
          store(
            TA,
            Array.from({ length: 2001 }, (_, index) => ({
              id: `newer-${index}`,
              at: new Date(Date.UTC(2026, 11, 5, 0, 0, index)).toISOString(),
            })),
          ),
        async () => {
          const { pages, totals } = await everyPage(100);
          const found = pages.flat();

          expect(found).toHaveLength(2004);
          expect(new Set(found).size).toBe(2004);
          expect(found.slice(-3)).toEqual(NOBODY_HAS);
          expect(new Set(totals)).toEqual(new Set([2004]));
        },
      ),
    );

    it(
      "gives every conversation once when a page ends among equal times or times a microsecond apart",
      during(
        () =>
          store(TA, [
            ...["d", "b", "g", "a", "f", "c", "e"].map((id) => ({
              id: `same-${id}`,
              at: "2026-12-09T08:00:00.123456Z",
            })),
            ...["1", "2", "3", "4"].map((step) => ({
              id: `close-${step}`,
              at: `2026-12-08T08:00:00.00000${step}Z`,
            })),
          ]),
        async () => {
          const expected = [
            ...["a", "b", "c", "d", "e", "f", "g"].map((id) => `same-${id}`),
            ...["4", "3", "2", "1"].map((step) => `close-${step}`),
            ...NOBODY_HAS,
          ];

          for (const limit of [1, 3, 4]) {
            const { pages, totals } = await everyPage(limit);

            expect(pages.flat()).toEqual(expected);
            expect(new Set(totals)).toEqual(new Set([expected.length]));
          }
        },
      ),
    );

    describe("narrows before it pages and counts", () => {
      const seed = async () => {
        await store(TA, [
          {
            id: "refund-here",
            at: "2026-12-03T03:00Z",
            subject: "Refund for Ana Quiñones",
          },
          {
            id: "refund-there",
            at: "2026-12-03T02:00Z",
            inbox: "second",
            status: "pending",
            name: "Luis Quin\u0303ones",
          },
          {
            id: "visit-there",
            at: "2026-12-03T01:00Z",
            inbox: "second",
            status: "snoozed",
            email: "QUINONES@example.test",
            subject: "  ",
          },
          ...Array.from({ length: 5 }, (_, index) => ({
            id: `noise-${index}`,
            at: `2026-12-04T00:00:0${index}Z`,
          })),
        ]);
        await record("by-phone", "Kari", "+1 555 0100, evenings");
        await label("refund-here", "refund");
        await label("refund-here", "visit");
        await label("refund-there", "refund");
        await label("visit-there", "visit");
        await label("finished", "refund");
        await label("somebody-has-it", "refund");
      };

      it.each<[string, Ask, string[]]>([
        [
          "a status",
          { status: "snoozed" },
          ["visit-there", "waiting-for-a-date"],
        ],
        [
          "resolved, which is never unassigned work",
          { status: "resolved" },
          [],
        ],
        ["an inbox", { inbox: "second" }, ["refund-there", "visit-there"]],
        ["one label", { labels: ["refund"] }, ["refund-here", "refund-there"]],
        [
          "any of several labels, each conversation once",
          { labels: ["refund", "visit"] },
          ["refund-here", "refund-there", "visit-there"],
        ],
        ["a label nothing here has", { labels: ["unused"] }, []],
        [
          "a name typed without its accents, in the subject, the name or the address",
          { term: "quinones" },
          ["refund-here", "refund-there", "visit-there"],
        ],
        [
          "the subject and the address read as one line",
          { term: "ana QUIÑONES someone@" },
          ["refund-here"],
        ],
        [
          "the name and how to reach the person whose request was recorded",
          { term: "receipt kari +1 555 0100, EVENINGS" },
          ["by-phone"],
        ],
        [
          "the words shown for a blank subject",
          { term: "no subject" },
          ["visit-there"],
        ],
        ["text with a wildcard in it, taken as typed", { term: "%" }, []],
        [
          "all of them together",
          {
            status: "pending",
            inbox: "second",
            labels: ["refund"],
            term: "luis",
          },
          ["refund-there"],
        ],
      ])("by %s", async (_case, ask, expected) => {
        await during(seed, async () => {
          await expect(read(ask)).resolves.toMatchObject({
            found: expected,
            total: expected.length,
          });

          const { pages, totals } = await everyPage(1, ask);
          expect(pages.flat()).toEqual(expected);
          expect(totals.every((total) => total === expected.length)).toBe(true);
        })();
      });

      it(
        "brings the labels of the conversations on the page, and of no others",
        during(seed, async () => {
          const { page } = await read({ inbox: "second" });

          expect(
            objects(page.conversation_labels)
              .map(
                (row) =>
                  `${readText(row.conversation_id)} ${readText(row.label_id)}`,
              )
              .toSorted(),
          ).toEqual(["refund-there label-refund", "visit-there label-visit"]);
          expect(
            objects(page.labels)
              .map((row) => readText(row.slug))
              .toSorted(),
          ).toEqual(["refund", "visit"]);
        }),
      );
    });

    it("holds a page to 101 conversations whatever is asked for", async () => {
      await during(
        () =>
          store(
            TA,
            Array.from({ length: 120 }, (_, index) => ({
              id: `many-${index}`,
            })),
          ),
        async () => {
          for (const [limit, expected] of [
            [null, 101],
            [5000, 101],
            [2, 2],
          ] as const) {
            const { found, total } = await read({ limit });

            expect([found.length, total]).toEqual([expected, 123]);
          }
        },
      )();
    });

    it("tells nobody but the organization's own staff that any exists", async () => {
      for (const [caller, tenant] of [
        [DONOR, TA],
        [OTHER_STAFF, TA],
        [STAFF, TB],
      ] as const) {
        const { page } = await read({}, caller, tenant);

        expect(page).toEqual({
          total: 0,
          open_total: 0,
          pending_total: 0,
          snoozed_total: 0,
          conversations: [],
          teams: [],
          labels: [],
          conversation_labels: [],
        });
      }

      await expect(read({}, OTHER_STAFF, TB)).resolves.toMatchObject({
        found: ["elsewhere", ...NOBODY_HAS],
        total: 4,
      });

      const signedOut = await asRole(db, ids)(
        "anon",
        {},
        `select * from ${callOf(TA)}`,
      );

      expect(signedOut.code).toBe("42501");
    });

    it("can only read, so looking never takes a conversation", async () => {
      const rowsNow = async () => {
        const { rows } = await db.query(
          "select c.*, c.xmin::text as written_by from public.support_conversations c where tenant_id = $1 order by id",
          [TA],
        );

        return readRows(rows);
      };

      const { rows } = await db.query(
        "select prosecdef as owner_rights, provolatile::text as volatility from pg_proc where proname = 'unassigned_support_conversations'",
      );

      expect(rows).toEqual([{ owner_rights: false, volatility: "s" }]);

      const before = await rowsNow();
      await read();
      await expect(rowsNow()).resolves.toEqual(before);
    });

    it("goes back to the release before it and forward again", async () => {
      const file = migration(SUFFIX);
      const rollback = file.replace("/migrations/", "/migrations/rollback_");

      const present = async () => {
        const { rows } = await db.query(
          `select pg_get_functiondef(p.oid) as text, p.proowner::regrole::text as owner, p.proacl::text as acl
             from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'unassigned_support_conversations'
            union all
           select indexdef, tableowner::text, null from pg_indexes join pg_tables using (schemaname, tablename)
            where schemaname = 'public' and indexname = 'support_conversations_unassigned_idx'`,
        );

        return readRows(rows);
      };

      const first = await present();
      expect(first).toHaveLength(2);

      await during(
        async () => {
          await db.query(migrationBody(rollback));
        },
        async () => {
          await expect(present()).resolves.toEqual([]);
          await db.query(migrationBody(file));
          await expect(present()).resolves.toEqual(first);
          await expect(read()).resolves.toMatchObject({ total: 3 });
        },
      )();
    });
  },
);
