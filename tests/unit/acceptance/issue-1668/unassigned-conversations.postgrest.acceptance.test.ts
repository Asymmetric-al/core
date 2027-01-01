import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  aroundEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { PATCH as patchAssignee } from "../../../../apps/admin/app/api/admin/support/conversations/[id]/assign/route";
import { GET as getConversations } from "../../../../apps/admin/app/api/admin/support/conversations/route";
import { GET as getUnassigned } from "../../../../apps/admin/app/api/admin/support/conversations/unassigned/route";
import { GET as getCounts } from "../../../../apps/admin/app/api/admin/support/counts/route";
import {
  supportConversationsAnswer,
  supportUnassignedConversationsAnswer,
} from "../../../../packages/api/src/admin/support-hub/answers";
import { readRowId, readRows } from "../../../fixtures/pg-results";
import type { JsonObject } from "@asym/database/types";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.WP3_TENANT_IT_URL);
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    process.env.WP3_TENANT_IT_ANON_KEY,
  );
});

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const anonKey = process.env.WP3_TENANT_IT_ANON_KEY;
const serviceKey = process.env.WP3_TENANT_IT_SERVICE_KEY;
const ready = [url, database, anonKey, serviceKey].every(Boolean);

const REMINDER = "2099-01-04T09:00:00.000Z";

const AT_ONE_MOMENT = Array.from(
  { length: 120 },
  (_, index) => `same-moment-${String(index + 1).padStart(3, "0")}`,
);

const QUEUE = [
  ...AT_ONE_MOMENT,
  "a-microsecond-older",
  "snoozed",
  "a-teams",
  "by-phone",
];

const countsAnswer = z.object({
  counts: z.looseObject({ unassigned: z.number() }),
});

type Seat = { user: string; token: string; tenant: string; assignment: string };

test.runIf(process.env.GITHUB_JOB === "local-supabase")(
  "the local-supabase job names the stack of this suite (fails, never skips)",
  () => expect(ready).toBe(true),
);

aroundEach(async (run) => {
  await withRequestStore(
    new NextRequest("http://localhost/api/admin/support"),
    run,
  );
});

describe.skipIf(!ready)(
  "AL-1668: the Unassigned view through its route and PostgREST",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: database });
    const seats = new Map<string, Seat>();

    function seatOf(name: string) {
      const seat = seats.get(name);
      assert.isDefined(seat);

      return seat;
    }

    async function auth(
      path: string,
      key: string | undefined,
      body: JsonObject,
    ) {
      const response = await fetch(`${url}/auth/v1/${path}`, {
        method: "POST",
        headers: {
          apikey: key ?? "",
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });

      expect(response.ok, `${path}: ${response.status}`).toBe(true);

      return z
        .looseObject({ access_token: z.string().default("") })
        .parse(await response.json());
    }

    async function staffOf(name: string) {
      const tenant = randomUUID();
      const user = randomUUID();
      const email = `al1668-${name}-${user}@example.test`;
      const password = randomUUID();
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, $2, 'al1668-' || $1::uuid::text)",
        [tenant, name],
      );
      await auth("admin/users", serviceKey, {
        id: user,
        email,
        password,
        email_confirm: true,
      });
      await db.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);

      const { rows } = await db.query(
        `insert into authz.memberships (user_id, tenant_id, role, staff_role)
         values ($1, $2, 'staff', 'development') returning id`,
        [user, tenant],
      );

      const { access_token } = await auth(
        "token?grant_type=password",
        anonKey,
        { email, password },
      );

      await db.query(
        `insert into private.staff_sessions (session_id, last_seen_at)
         select id, clock_timestamp() from auth.sessions where user_id = $1
         on conflict (session_id) do update set last_seen_at = excluded.last_seen_at`,
        [user],
      );
      await db.query(
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name, is_default)
         values ($1, 'inbox', 'Help', 'help@example.test', 'help@example.test', 'Help', true)`,
        [tenant],
      );
      seats.set(name, {
        user,
        tenant,
        token: access_token,
        assignment: readRowId(rows[0]),
      });
    }

    const requestAs = (
      name: string,
      search = "",
      tenant = seatOf(name).tenant,
      change: RequestInit = {},
    ) =>
      new Request(`http://localhost/api/admin/support/x${search}`, {
        ...change,
        headers: {
          authorization: `Bearer ${seatOf(name).token}`,
          "content-type": "application/json",
          origin: "http://localhost",
          "sec-fetch-site": "same-origin",
          "x-asym-role-class": "staff",
          "x-asym-tenant": tenant,
          "x-asym-assignment": seatOf(name).assignment,
        },
      });

    async function read(name: string, search = "") {
      const response = await getUnassigned(requestAs(name, search));
      const body: unknown = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      const page = supportUnassignedConversationsAnswer.parse(body);

      return { ...page, found: page.conversations.map(({ id }) => id) };
    }

    async function readList(name: string) {
      const response = await getConversations(requestAs(name));
      const body: unknown = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      const list = supportConversationsAnswer.parse(body);

      return { ...list, found: list.conversations.map(({ id }) => id) };
    }

    const stored = async () => {
      const { rows } = await db.query(
        "select to_jsonb(c) as conversation from public.support_conversations as c where tenant_id = $1 order by id",
        [seatOf("Anna").tenant],
      );

      return readRows(rows);
    };

    beforeAll(async () => {
      for (const address of [url, database]) {
        assert.isDefined(address);
        assert.include(
          ["localhost", "127.0.0.1", "[::1]"],
          new URL(address).hostname,
          "A disposable local Supabase stack is required",
        );
      }

      await db.connect();
      await staffOf("Anna");
      await staffOf("Ben");
      const { tenant } = seatOf("Anna");

      for (const seed of [
        "insert into public.support_inboxes (tenant_id, id, name) values ($1, 'gifts', 'Gifts')",
        `insert into public.support_agents (tenant_id, id, name, email)
         values ($1, 'cara', 'Cara', 'cara@example.test')`,
        `insert into public.support_teams (tenant_id, id, name, slug, initials)
         values ($1, 'gifts', 'Gift support', 'gifts', 'GS')`,
        `insert into public.support_labels (tenant_id, id, name, slug, tone)
         values ($1, 'refund', 'Refund', 'refund', 'blue')`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, assignee_agent_id, updated_at)
         select $1, 'taken-' || n, 'inbox', 'Taken', 'open', 'dana@example.test', 'cara', '2026-12-10T00:00:00Z'
           from generate_series(1, 2001) as n`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, updated_at)
         select $1, 'finished-' || n, 'inbox', 'Finished', 'resolved', 'dana@example.test', '2026-12-09T00:00:00Z'
           from generate_series(1, 3) as n`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, updated_at)
         select $1, 'same-moment-' || lpad(n::text, 3, '0'), 'inbox', 'Question', 'open', 'dana@example.test', '2026-12-01T08:00:00.123456Z'
           from generate_series(1, 120) as n`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, updated_at)
         values ($1, 'a-microsecond-older', 'inbox', 'Question', 'open', 'dana@example.test', '2026-12-01T08:00:00.123455Z')`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, external_contact_name, snoozed_until, updated_at)
         values ($1, 'snoozed', 'inbox', 'Receipt', 'snoozed', 'ana@example.test', 'Ana Quiñones', '${REMINDER}', '2026-11-01T08:00:00Z')`,
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email, team_id, updated_at)
         values ($1, 'a-teams', 'gifts', 'Pledge', 'pending', 'dana@example.test', 'gifts', '2026-10-01T08:00:00Z')`,
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, channel, external_contact_name, request_callback, request_received_on,
            first_message_at, last_message_at, last_message_direction, updated_at)
         values ($1, 'by-phone', 'inbox', 'Receipt', 'open', 'phone', 'Kari', '+1 555 0100, evenings', '2026-09-01',
            null, null, null, '2026-09-02T08:00:00Z')`,
        `insert into public.support_conversation_labels (tenant_id, conversation_id, label_id)
         values ($1, 'snoozed', 'refund')`,
      ]) {
        await db.query(seed, [tenant]);
      }

      await db.query(
        `insert into public.support_conversations (tenant_id, id, inbox_id, subject, status, external_contact_email)
         values ($1, 'theirs', 'inbox', 'Receipt', 'open', 'dana@example.test')`,
        [seatOf("Ben").tenant],
      );
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      const people = [...seats.values()];
      await removeTenantsAndLogins(db, {
        tenants: people.map(({ tenant }) => tenant),
        users: people.map(({ user }) => user),
      });
      await db.end();
    }, 60_000);

    it("lists work behind 2,001 newer conversations a page at a time, each once, with one total and no change to a row", async () => {
      const before = await stored();
      const first = await read("Anna");
      const second = await read("Anna", `?cursor=${first.nextCursor}`);

      expect(first.found).toHaveLength(100);
      expect([...first.found, ...second.found]).toEqual(QUEUE);
      expect([first.total, second.total]).toEqual([QUEUE.length, QUEUE.length]);
      expect([first.byStatus, second.byStatus]).toEqual([
        { open: 122, pending: 1, snoozed: 1 },
        { open: 122, pending: 1, snoozed: 1 },
      ]);
      expect(second.nextCursor).toBeNull();
      await expect(stored()).resolves.toEqual(before);
    });

    it.each([
      [
        "a snoozed conversation by a name written without its accent",
        "q=quinones",
        {
          id: "snoozed",
          status: "snoozed",
          snoozedUntil: REMINDER,
          assignee: null,
          labels: [{ slug: "refund" }],
        },
      ],
      [
        "a snoozed conversation by its status and label",
        "status=snoozed&label=refund",
        { id: "snoozed", snoozedUntil: REMINDER },
      ],
      [
        "a conversation only a team has",
        "status=pending",
        {
          id: "a-teams",
          status: "pending",
          assignee: null,
          team: { name: "Gift support" },
        },
      ],
      [
        "a request made by phone by how to reach the person",
        "q=555%200100",
        {
          id: "by-phone",
          channel: "phone",
          assignee: null,
          externalContactEmail: null,
          externalContactName: "Kari",
          requestCallback: "+1 555 0100, evenings",
          requestReceivedOn: "2026-09-01",
        },
      ],
    ])(
      "finds %s, and counts no more than it",
      async (_case, search, conversation) => {
        await expect(read("Anna", `?${search}`)).resolves.toMatchObject({
          total: 1,
          nextCursor: null,
          conversations: [conversation],
        });
      },
    );

    it("narrows the list, its pages and its counts to one inbox", async () => {
      const first = await read("Anna", "?inboxId=inbox");

      const second = await read(
        "Anna",
        `?inboxId=inbox&cursor=${first.nextCursor}`,
      );

      expect([...first.found, ...second.found]).toEqual(
        QUEUE.filter((id) => id !== "a-teams"),
      );
      expect([first.total, second.total]).toEqual([123, 123]);
      expect([first.byStatus, second.byStatus]).toEqual([
        { open: 122, pending: 0, snoozed: 1 },
        { open: 122, pending: 0, snoozed: 1 },
      ]);
      await expect(read("Anna", "?inboxId=gifts")).resolves.toMatchObject({
        total: 1,
        byStatus: { open: 0, pending: 1, snoozed: 0 },
        found: ["a-teams"],
      });
    });

    it("agrees with the count the counts route gives", async () => {
      const response = await getCounts(requestAs("Anna"));
      const { counts } = countsAnswer.parse(await response.json());

      expect(counts.unassigned).toBe(QUEUE.length);
    });

    it("shows another organization's staff their own work and nothing of this one", async () => {
      await expect(read("Ben")).resolves.toMatchObject({
        total: 1,
        found: ["theirs"],
      });
      await expect(read("Ben", "?inboxId=gifts")).resolves.toMatchObject({
        total: 0,
        found: [],
      });

      const response = await getUnassigned(
        requestAs("Ben", "", seatOf("Anna").tenant),
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    });

    it("keeps what a person takes from here in their own list behind 2,001 newer conversations, while it is snoozed and once its reminder has passed", async () => {
      const { tenant, user } = seatOf("Anna");

      const everybodyElseMovesOn = async () =>
        await db.query(
          "update public.support_conversations set updated_at = clock_timestamp() where tenant_id = $1 and assignee_agent_id = 'cara'",
          [tenant],
        );

      await db.query(
        `insert into public.support_agents (tenant_id, id, user_id, name, email)
         values ($1, 'anna', $2, 'Anna', 'anna@example.test')`,
        [tenant, user],
      );

      const taken = await patchAssignee(
        requestAs("Anna", "", tenant, {
          method: "PATCH",
          body: JSON.stringify({
            conversationId: "snoozed",
            assigneeAgentId: "anna",
            expectedAssigneeAgentId: null,
            requestId: randomUUID(),
          }),
        }),
        { params: Promise.resolve({ id: "snoozed" }) },
      );

      expect(taken.status).toBe(200);
      await everybodyElseMovesOn();

      const asleep = await readList("Anna");
      expect(asleep.found).toHaveLength(2000);
      expect(asleep.found).not.toContain("snoozed");
      expect(asleep.restOfMine).toMatchObject([
        {
          id: "snoozed",
          status: "snoozed",
          snoozedUntil: REMINDER,
          assignee: { id: "anna" },
          labels: [{ slug: "refund" }],
        },
      ]);

      await db.query(
        `update public.support_conversations set snoozed_until = clock_timestamp() + interval '50 milliseconds'
          where tenant_id = $1 and id = 'snoozed'`,
        [tenant],
      );
      await db.query("select pg_sleep(0.1)");
      await everybodyElseMovesOn();

      const back = await readList("Anna");
      expect(back.found).not.toContain("snoozed");
      expect(back.restOfMine).toMatchObject([
        { id: "snoozed", status: "snoozed", assignee: { id: "anna" } },
      ]);
      expect(Date.parse(back.restOfMine?.[0]?.snoozedUntil ?? "")).toBeLessThan(
        Date.now(),
      );
    });
  },
);
