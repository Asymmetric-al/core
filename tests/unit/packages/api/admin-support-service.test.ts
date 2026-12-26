import type { Json } from "@asym/database/types";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSupportTicket,
  getSupportSummary,
  getSupportTicket,
  listSupportContacts,
  listSupportTickets,
} from "../../../../packages/api/src/admin/support/service";

const { randomUUIDMock } = vi.hoisted(() => ({
  randomUUIDMock: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Two tickets share a fixed millisecond. Supply successive UUIDs to verify the exact truncated, uppercase public IDs and catch reuse of the first suffix.
vi.mock("node:crypto", () => ({
  randomUUID: randomUUIDMock,
}));

const TENANT_A = "00000000-0000-0000-0000-0000000000aa";

beforeEach(() => {
  randomUUIDMock.mockReturnValue("aaaaaaaa-bbbb-4bbb-8bbb-aaaaaaaaaaaa");
});

afterEach(() => {
  vi.restoreAllMocks();
});

type SupportResult = {
  data: unknown;
  error: { message: string; code?: string; details?: string } | null;
};

function reply({ data, error }: SupportResult) {
  return error === null
    ? Response.json(data)
    : Response.json(error, { status: 400 });
}

function supportReads(result: SupportResult) {
  const requests: URL[] = [];

  const client = createFakeSupabaseClient(async (input) => {
    requests.push(postgrestRequestUrl(input));

    return reply(result);
  });

  return { client, requests };
}

const ticketPage = z.object({ p_after_id: z.string().nullable() });

const NO_TICKET_SEARCH = () =>
  Response.json({ code: "PGRST202" }, { status: 404 });

function searchBeforeTicketFunction() {
  const requests: URL[] = [];

  const client = createFakeSupabaseClient(async (input) => {
    const url = postgrestRequestUrl(input);

    if (url.pathname === "/rest/v1/rpc/search_support_tickets") {
      return NO_TICKET_SEARCH();
    }

    requests.push(url);

    return Response.json([]);
  });

  return { client, requests };
}

function ticketWriter(result: SupportResult) {
  const rpc = vi.fn<(name: string, args: Record<string, Json>) => void>();

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);

    const args = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    rpc(url.pathname.replace("/rest/v1/rpc/", ""), args);

    return reply(result);
  });

  return { client, rpc };
}

describe("admin support service tenant isolation", () => {
  it("rejects malformed and foreign saved contacts without inserting a ticket", async () => {
    const { client, rpc } = ticketWriter({
      data: null,
      error: { code: "22023", message: "invalid_contact" },
    });

    const input = {
      contactName: "Spoofed",
      contactEmail: "spoof@example.test",
      priority: "normal",
      queueId: "donor_care",
      subject: "Help",
      summary: "Help",
    } as const;

    await expect(
      createSupportTicket(client, TENANT_A, "user-1", {
        ...input,
        contactId: "demo-contact",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(rpc).not.toHaveBeenCalled();
    await expect(
      createSupportTicket(client, TENANT_A, "user-1", {
        ...input,
        contactId: "11111111-1111-4111-8111-111111111111",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(rpc).toHaveBeenCalledWith(
      "support_create_ticket",
      expect.objectContaining({
        p_tenant_id: TENANT_A,
        p_contact_id: "11111111-1111-4111-8111-111111111111",
      }),
    );
  });

  it("keeps database wording out of ticket creation errors and logs safe context only", async () => {
    const { client } = ticketWriter({
      data: null,
      error: {
        code: "23503",
        message: "private contact value",
        details: "private row",
      },
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      createSupportTicket(client, TENANT_A, "user-1", {
        contactName: "Name",
        priority: "normal",
        queueId: "donor_care",
        subject: "Help",
        summary: "Help",
      }),
    ).rejects.toMatchObject({
      message: "The ticket couldn’t be saved. Try again.",
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });

  it("does not return a sample macro or knowledge library", async () => {
    const { client } = supportReads({ data: [], error: null });

    const model = await getSupportSummary(client, TENANT_A);

    expect(model.macros).toEqual([]);
    expect(model.knowledge).toEqual([]);
  });

  it.each([
    [
      "PostgREST schema cache misses",
      {
        code: "PGRST205",
        message:
          "Could not find the table 'public.support_tickets' in the schema cache",
      },
    ],
    [
      "Postgres undefined-table errors",
      {
        code: "42P01",
        message: 'relation "public.support_tickets" does not exist',
      },
    ],
    [
      "message-only missing support relation errors",
      {
        message: 'relation "support_contacts" does not exist',
      },
    ],
    [
      "Postgres connection outages",
      {
        code: "08006",
        message: "connection failure",
      },
    ],
  ])(
    "throws a 503 service error instead of returning empty or null for %s",
    async (_name, error) => {
      const { client } = supportReads({
        data: null,
        error,
      });

      await expect(listSupportTickets(client, TENANT_A)).rejects.toMatchObject({
        name: "ApiHttpError",
        status: 503,
      });
      await expect(
        getSupportTicket(client, TENANT_A, "SUP-1"),
      ).rejects.toMatchObject({ name: "ApiHttpError", status: 503 });
      await expect(listSupportContacts(client, TENANT_A)).rejects.toMatchObject(
        { name: "ApiHttpError", status: 503 },
      );
      await expect(getSupportSummary(client, TENANT_A)).rejects.toMatchObject({
        name: "ApiHttpError",
        status: 503,
      });
    },
  );

  it("preserves 403 authorization failures on support reads", async () => {
    const { client } = supportReads({
      data: null,
      error: {
        code: "42501",
        message: "permission denied for table support_tickets",
      },
    });

    await expect(listSupportTickets(client, TENANT_A)).rejects.toMatchObject({
      name: "ApiHttpError",
      status: 403,
    });
    await expect(
      getSupportTicket(client, TENANT_A, "SUP-1"),
    ).rejects.toMatchObject({ name: "ApiHttpError", status: 403 });
    await expect(listSupportContacts(client, TENANT_A)).rejects.toMatchObject({
      name: "ApiHttpError",
      status: 403,
    });
  });

  it("returns empty arrays and null strictly for successful empty queries", async () => {
    const { client } = supportReads({ data: [], error: null });
    await expect(listSupportTickets(client, TENANT_A)).resolves.toEqual([]);
    await expect(listSupportContacts(client, TENANT_A)).resolves.toEqual([]);
    await expect(
      getSupportTicket(client, TENANT_A, "SUP-1"),
    ).resolves.toBeNull();
  });

  it("sends the term as it was typed, the filters and the page to the database's ticket search (FR-76)", async () => {
    const calls: { url: URL; body: unknown }[] = [];

    const client = createFakeSupabaseClient(async (input, init) => {
      calls.push({
        url: postgrestRequestUrl(input),
        body: await new Request(input, init).json(),
      });

      return Response.json([]);
    });

    await listSupportTickets(client, TENANT_A, {
      queueId: "donor_care",
      status: "open",
      search: ' Quiñones_"% ',
    });
    await listSupportTickets(client, TENANT_A, { search: "vip" });

    expect(calls.map(({ url }) => url.pathname)).toEqual([
      "/rest/v1/rpc/search_support_tickets",
      "/rest/v1/rpc/search_support_tickets",
    ]);
    expect(calls.map(({ body }) => body)).toEqual([
      {
        p_tenant_id: TENANT_A,
        p_term: 'Quiñones_"%',
        p_tags: ['Quiñones_"%', 'quiñones_"%', 'QUIÑONES_"%'],
        p_queue_id: "donor_care",
        p_status: "open",
        p_after_id: null,
        p_limit: 500,
      },
      {
        p_tenant_id: TENANT_A,
        p_term: "vip",
        p_tags: ["vip", "VIP", "Vip"],
        p_queue_id: null,
        p_status: null,
        p_after_id: null,
        p_limit: 500,
      },
    ]);

    for (const { url } of calls) {
      expect([...url.searchParams]).toEqual([
        ["select", "*"],
        ["tenant_id", `eq.${TENANT_A}`],
        ["order", "id.asc"],
      ]);
    }
  });

  it.each([
    ["the ticket search", true],
    ["the search of the release before, asking for the new one once", false],
  ])("reads every page of %s (FR-76)", async (_name, hasTicketSearch) => {
    const search = "/rest/v1/rpc/search_support_tickets";
    const table = "/rest/v1/support_tickets";
    const asked: [string, string | null][] = [];

    const stored = ["a", "b", "c"].map((id, place) => ({
      id,
      public_id: `SUP-${id}`,
      updated_at: `2026-05-0${place + 1}T00:00:00.000Z`,
    }));

    const client = createFakeSupabaseClient(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);

      const after =
        pathname === search
          ? (await parsePostgrestJsonBody(init, ticketPage)).p_after_id
          : (searchParams.get("id")?.replace("gt.", "") ?? null);

      asked.push([pathname, after]);

      if (pathname === search && !hasTicketSearch) {
        return NO_TICKET_SEARCH();
      }

      return Response.json(
        stored.filter((row) => row.id > (after ?? "")).slice(0, 2),
      );
    });

    const found = await listSupportTickets(client, TENANT_A, {
      search: "quinones",
    });

    expect(found.map((ticket) => ticket.id)).toEqual([
      "SUP-c",
      "SUP-b",
      "SUP-a",
    ]);
    expect(asked).toEqual(
      hasTicketSearch
        ? [
            [search, null],
            [search, "b"],
            [search, "c"],
          ]
        : [
            [search, null],
            [table, null],
            [table, "b"],
            [table, "c"],
          ],
    );
  });

  it("reports an unavailable search instead of switching matching rules after the first page", async () => {
    const client = createFakeSupabaseClient(async (input, init) => {
      if (postgrestRequestUrl(input).pathname === "/rest/v1/support_tickets") {
        return Response.json([]);
      }

      const { p_after_id } = await parsePostgrestJsonBody(init, ticketPage);

      return p_after_id === null
        ? Response.json([{ id: "a", public_id: "SUP-a", subject: "Quiñones" }])
        : NO_TICKET_SEARCH();
    });

    await expect(
      listSupportTickets(client, TENANT_A, { search: "quinones" }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("filters ticket lists by tenant before other filters and matches tags as quoted PostgREST data (D-18: support search now uses shared LIKE escaping and quoted array literals)", async () => {
    const { client, requests } = searchBeforeTicketFunction();

    await listSupportTickets(client, TENANT_A, {
      queueId: "donor_care",
      status: "open",
      search: "receipt",
    });

    expect(requests[0]?.pathname).toBe("/rest/v1/support_tickets");
    const params = requests[0]?.searchParams;
    expect(
      [...(params ?? [])].filter(([, value]) => value.startsWith("eq.")),
    ).toEqual([
      ["tenant_id", `eq.${TENANT_A}`],
      ["queue_id", "eq.donor_care"],
      ["status", "eq.open"],
    ]);
    const orExpr = params?.get("or");
    expect(orExpr).toBeTypeOf("string");
    expect(orExpr).toContain('subject.ilike."%receipt%"');
    expect(orExpr).toContain(String.raw`tags.cs."{\"receipt\"}"`);
  });

  it("matches a tenant-scoped ticket by tag even when the tag does not appear in subject, summary, or contact (D-18: parser reads quoted LIKE patterns and quoted text-array literals)", async () => {
    const rows = [
      {
        id: "db-1",
        public_id: "SUP-TAG-1",
        tenant_id: TENANT_A,
        contact_id: null,
        contact_name_snapshot: "Alex Rivera",
        contact_email_snapshot: "alex@example.org",
        created_by: "user-1",
        assigned_to_profile_id: null,
        queue_id: "donor_care",
        status: "open",
        priority: "normal",
        channel: "form",
        subject: "General question",
        summary: "Checking in on account details.",
        tags: ["year-end-audit", "vip"],
        follow_up_at: null,
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-02T00:00:00.000Z",
      },
      {
        id: "db-2",
        public_id: "SUP-OTHER-TENANT",
        tenant_id: "00000000-0000-0000-0000-0000000000bb",
        contact_id: null,
        contact_name_snapshot: "Other Tenant",
        contact_email_snapshot: "other@example.org",
        created_by: "user-2",
        assigned_to_profile_id: null,
        queue_id: "donor_care",
        status: "open",
        priority: "normal",
        channel: "form",
        subject: "Other org",
        summary: "Other org summary",
        tags: ["year-end-audit"],
        follow_up_at: null,
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-02T00:00:00.000Z",
      },
    ];

    const client = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);

      if (pathname === "/rest/v1/rpc/search_support_tickets") {
        return NO_TICKET_SEARCH();
      }

      const filters: ((row: (typeof rows)[number]) => boolean)[] = [];

      for (const [column, value] of searchParams) {
        if (value.startsWith("eq.")) {
          filters.push((row) =>
            Object.entries(row).some(
              ([key, field]) => key === column && field === value.slice(3),
            ),
          );
        }

        if (column === "id" && value.startsWith("gt.")) {
          filters.push((row) => row.id > value.slice(3));
        }
      }

      const expression = searchParams.get("or");

      if (expression !== null) {
        const terms = expression.slice(1, -1).split(",");
        filters.push((row) =>
          terms.some((term) => {
            const ilikeMatch = /^([a-z_]+)\.ilike\."%(.*)%"$/.exec(term);

            const column = ilikeMatch?.[1];
            const pattern = ilikeMatch?.[2];

            if (column !== undefined && pattern !== undefined) {
              const entry = Object.entries(row).find(
                ([name]) => name === column,
              );

              const value = String(entry?.[1] ?? "");

              return value.toLowerCase().includes(pattern.toLowerCase());
            }

            const tag = /^tags\.cs\."\{\\"([^"]+)\\"\}"$/.exec(term)?.[1];

            if (tag !== undefined) {
              return row.tags.includes(tag);
            }

            return false;
          }),
        );
      }

      return Response.json(
        rows.filter((row) => filters.every((fn) => fn(row))),
      );
    });

    const tickets = await listSupportTickets(client, TENANT_A, {
      search: "YEAR-END-AUDIT",
    });

    expect(tickets.map((ticket) => ticket.id)).toEqual(["SUP-TAG-1"]);
    expect(tickets[0]?.tags).toEqual(["year-end-audit", "vip"]);
  });

  it("quotes PostgREST control characters, LIKE wildcards and literal null as data without stripping (D-18: replaces lossy punctuation stripping with quoting and LIKE escaping)", async () => {
    const { client, requests } = searchBeforeTicketFunction();

    await listSupportTickets(client, TENANT_A, {
      search: 'vip},subject.eq."pwn',
    });

    const orExpr = requests[0]?.searchParams.get("or");
    expect(orExpr).toBeTypeOf("string");
    expect(orExpr).not.toContain('subject.eq."pwn');
    expect(orExpr).toContain(
      String.raw`subject.ilike."%vip},subject.eq.\"pwn%"`,
    );
    expect(orExpr).toContain(
      String.raw`tags.cs."{\"vip},subject.eq.\\\"pwn\"}"`,
    );
    expect(orExpr).not.toContain("tags.cs.{vip}");
  });

  it.each([
    ["_", String.raw`"%a\\_b%"`, String.raw`"{\"a_b\"}"`],
    ["%", String.raw`"%a\\%b%"`, String.raw`"{\"a%b\"}"`],
    ["\\", String.raw`"%a\\\\b%"`, String.raw`"{\"a\\\\b\"}"`],
    ['"', String.raw`"%a\"b%"`, String.raw`"{\"a\\\"b\"}"`],
    [",", String.raw`"%a,b%"`, String.raw`"{\"a,b\"}"`],
    ["(", String.raw`"%a(b%"`, String.raw`"{\"a(b\"}"`],
    [")", String.raw`"%a)b%"`, String.raw`"{\"a)b\"}"`],
    ["{", String.raw`"%a{b%"`, String.raw`"{\"a{b\"}"`],
    ["}", String.raw`"%a}b%"`, String.raw`"{\"a}b\"}"`],
  ])(
    "carries %s literally in all four ilike filters and quoted tags.cs filters while keeping tenant_id scope",
    async (character, expectedIlike, expectedArray) => {
      const { client, requests } = searchBeforeTicketFunction();

      await listSupportTickets(client, TENANT_A, {
        search: `a${character}b`,
      });

      expect(
        [...(requests[0]?.searchParams ?? [])].find(([, value]) =>
          value.startsWith("eq."),
        ),
      ).toEqual(["tenant_id", `eq.${TENANT_A}`]);
      const orExpr = requests[0]?.searchParams.get("or");
      expect(orExpr).toContain(`subject.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`summary.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`contact_name_snapshot.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`contact_email_snapshot.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`tags.cs.${expectedArray}`);
    },
  );

  it('quotes literal "null" safely as a text array element instead of dropping tag search', async () => {
    const { client, requests } = searchBeforeTicketFunction();

    await listSupportTickets(client, TENANT_A, {
      search: "null",
    });

    const orExpr = requests[0]?.searchParams.get("or");
    expect(orExpr).toContain(String.raw`tags.cs."{\"null\"}"`);
    expect(orExpr).toContain(String.raw`tags.cs."{\"NULL\"}"`);
  });

  // AL-2675 (WP2a sweep; NR-68): the assignee belongs to the tenant by
  // membership (a revoked one included, since the ticket keeps them), read
  // through tenant_member_profiles; the profile is then read by id alone.
  it("resolves an assignee name only for a member of the tenant", async () => {
    const rpc = vi.fn<(name: string, args: unknown) => void>();

    const members = [
      { profile_id: "profile-1", first_name: "Mina", last_name: "Chen" },
    ];

    const client = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);

      if (pathname.startsWith("/rest/v1/rpc/")) {
        rpc(
          pathname.slice("/rest/v1/rpc/".length),
          await parsePostgrestJsonBody(init, z.json()),
        );

        return Response.json(members);
      }

      return Response.json([
        { public_id: "SUP-1", assigned_to_profile_id: "profile-1", tags: [] },
      ]);
    });

    const from = vi.spyOn(client, "from");
    const ticket = await getSupportTicket(client, TENANT_A, "SUP-1");

    expect(ticket?.assignedToName).toBe("Mina Chen");
    expect(rpc).toHaveBeenCalledWith("support_member_names", {
      p_tenant_id: TENANT_A,
      p_profile_ids: ["profile-1"],
    });
    expect(from).not.toHaveBeenCalledWith("profiles");

    members.length = 0;

    const outsider = await getSupportTicket(client, TENANT_A, "SUP-1");

    expect(outsider?.assignedToName).toBeUndefined();
    expect(from).not.toHaveBeenCalledWith("profiles");
  });

  it("returns null when a ticket id belongs to another tenant", async () => {
    const { client, requests } = supportReads({ data: [], error: null });

    const ticket = await getSupportTicket(client, TENANT_A, "SUP-1000");

    expect(ticket).toBeNull();
    expect(requests[0]?.searchParams.get("tenant_id")).toBe(`eq.${TENANT_A}`);
    expect(requests[0]?.searchParams.get("public_id")).toBe("eq.SUP-1000");
  });

  it("creates tickets with tenant and creator fields", async () => {
    const { client, rpc } = ticketWriter({
      data: {
        id: "ticket-db-id",
        public_id: "SUP-2000",
        tenant_id: TENANT_A,
        subject: "Need receipt",
        summary: "Please resend the receipt.",
        queue_id: "donor_care",
        status: "open",
        priority: "normal",
        channel: "form",
        contact_id: "11111111-1111-4111-8111-111111111111",
        contact_name_snapshot: "Maria Chen",
        contact_email_snapshot: "maria@example.org",
        tags: [],
        created_by: "user-1",
        assigned_to_profile_id: null,
        follow_up_at: null,
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-01T00:00:00.000Z",
      },
      error: null,
    });

    const ticket = await createSupportTicket(client, TENANT_A, "user-1", {
      contactId: "11111111-1111-4111-8111-111111111111",
      contactEmail: "spoof@example.org",
      contactName: "Spoofed",
      priority: "normal",
      queueId: "donor_care",
      subject: "Need receipt",
      summary: "Please resend the receipt.",
    });

    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "support_create_ticket",
      expect.objectContaining({
        p_contact_id: "11111111-1111-4111-8111-111111111111",
        p_tenant_id: TENANT_A,
      }),
    );
    expect(rpc.mock.calls[0]?.[1].p_public_id).toMatch(/^SUP-/);
    expect(ticket.id).toBe("SUP-2000");
    expect(ticket.contactId).toBe("11111111-1111-4111-8111-111111111111");
    expect(ticket.contactEmailSnapshot).toBe("maria@example.org");
    expect(ticket.contactNameSnapshot).toBe("Maria Chen");
  });

  it("uses a collision-resistant public id when tickets are created in the same millisecond", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_777_629_895_863);
    randomUUIDMock
      .mockReturnValueOnce("11111111-aaaa-4aaa-8aaa-111111111111")
      .mockReturnValueOnce("22222222-bbbb-4bbb-8bbb-222222222222");

    const result = {
      data: {
        id: "ticket-db-id",
        public_id: "SUP-2000",
        tenant_id: TENANT_A,
        subject: "Need receipt",
        summary: "Please resend the receipt.",
        queue_id: "donor_care",
        status: "open",
        priority: "normal",
        channel: "form",
        contact_id: null,
        contact_name_snapshot: "Maria Chen",
        contact_email_snapshot: "maria@example.org",
        tags: [],
        created_by: "user-1",
        assigned_to_profile_id: null,
        follow_up_at: null,
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-01T00:00:00.000Z",
      },
      error: null,
    };

    const { client, rpc } = ticketWriter(result);

    const input = {
      contactEmail: "maria@example.org",
      contactName: "Maria Chen",
      priority: "normal" as const,
      queueId: "donor_care" as const,
      subject: "Need receipt",
      summary: "Please resend the receipt.",
    };

    await createSupportTicket(client, TENANT_A, "user-1", input);
    await createSupportTicket(client, TENANT_A, "user-1", input);

    const publicIds = rpc.mock.calls.map(([, args]) => args.p_public_id);

    expect(publicIds).toEqual([
      "SUP-1777629895863-11111111AAAA",
      "SUP-1777629895863-22222222BBBB",
    ]);
    expect(new Set(publicIds)).toHaveLength(publicIds.length);
  });
});
