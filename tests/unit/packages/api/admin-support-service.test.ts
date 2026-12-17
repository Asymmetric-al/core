import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { randomUUIDMock } = vi.hoisted(() => ({
  randomUUIDMock: vi.fn(),
}));

vi.mock("node:crypto", () => ({
  randomUUID: randomUUIDMock,
}));

import {
  createSupportTicket,
  getSupportSummary,
  getSupportTicket,
  listSupportContacts,
  listSupportTickets,
} from "../../../../packages/api/src/admin/support/service";

const TENANT_A = "00000000-0000-0000-0000-0000000000aa";

beforeEach(() => {
  randomUUIDMock.mockReturnValue("aaaaaaaa-bbbb-4bbb-8bbb-aaaaaaaaaaaa");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function createQuery(result: unknown) {
  const query: Record<string, ReturnType<typeof vi.fn>> & {
    then?: PromiseLike<unknown>["then"];
  } = {
    eq: vi.fn(() => query),
    ilike: vi.fn(() => query),
    in: vi.fn(() => query),
    insert: vi.fn(() => query),
    limit: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    order: vi.fn(() => query),
    or: vi.fn(() => query),
    select: vi.fn(() => query),
    single: vi.fn(() => Promise.resolve(result)),
  };

  query.then = (onFulfilled, onRejected) =>
    Promise.resolve(result).then(onFulfilled, onRejected);

  return query;
}

describe("admin support service tenant isolation", () => {
  it("rejects malformed and foreign saved contacts without inserting a ticket", async () => {
    const rpc = vi.fn().mockResolvedValue({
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
      createSupportTicket({ rpc } as never, TENANT_A, "user-1", {
        ...input,
        contactId: "demo-contact",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(rpc).not.toHaveBeenCalled();
    await expect(
      createSupportTicket({ rpc } as never, TENANT_A, "user-1", {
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
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: {
        code: "23503",
        message: "private contact value",
        details: "private row",
      },
    });

    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      createSupportTicket({ rpc } as never, TENANT_A, "user-1", {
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
    const query = createQuery({ data: [], error: null });

    const model = await getSupportSummary(
      { from: () => query } as never,
      TENANT_A,
    );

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
      const query = createQuery({
        data: null,
        error,
      });

      const from = vi.fn(() => query);

      await expect(
        listSupportTickets({ from } as never, TENANT_A),
      ).rejects.toMatchObject({ name: "ApiHttpError", status: 503 });
      await expect(
        getSupportTicket({ from } as never, TENANT_A, "SUP-1"),
      ).rejects.toMatchObject({ name: "ApiHttpError", status: 503 });
      await expect(
        listSupportContacts({ from } as never, TENANT_A),
      ).rejects.toMatchObject({ name: "ApiHttpError", status: 503 });
      await expect(
        getSupportSummary({ from } as never, TENANT_A),
      ).rejects.toMatchObject({ name: "ApiHttpError", status: 503 });
    },
  );

  it("preserves 403 authorization failures on support reads", async () => {
    const query = createQuery({
      data: null,
      error: {
        code: "42501",
        message: "permission denied for table support_tickets",
      },
    });

    const from = vi.fn(() => query);

    await expect(
      listSupportTickets({ from } as never, TENANT_A),
    ).rejects.toMatchObject({ name: "ApiHttpError", status: 403 });
    await expect(
      getSupportTicket({ from } as never, TENANT_A, "SUP-1"),
    ).rejects.toMatchObject({ name: "ApiHttpError", status: 403 });
    await expect(
      listSupportContacts({ from } as never, TENANT_A),
    ).rejects.toMatchObject({ name: "ApiHttpError", status: 403 });
  });

  it("returns empty arrays and null strictly for successful empty queries", async () => {
    const listQuery = createQuery({ data: [], error: null });
    const detailQuery = createQuery({ data: null, error: null });

    await expect(
      listSupportTickets({ from: () => listQuery } as never, TENANT_A),
    ).resolves.toEqual([]);
    await expect(
      listSupportContacts({ from: () => listQuery } as never, TENANT_A),
    ).resolves.toEqual([]);
    await expect(
      getSupportTicket({ from: () => detailQuery } as never, TENANT_A, "SUP-1"),
    ).resolves.toBeNull();
  });

  it("filters ticket lists by tenant before other filters and matches tags as quoted PostgREST data (D-18: support search now uses shared LIKE escaping and quoted array literals)", async () => {
    const query = createQuery({ data: [], error: null });
    const from = vi.fn(() => query);

    await listSupportTickets({ from } as never, TENANT_A, {
      queueId: "donor_care",
      status: "open",
      search: "receipt",
    });

    expect(from).toHaveBeenCalledWith("support_tickets");
    expect(query.eq).toHaveBeenNthCalledWith(1, "tenant_id", TENANT_A);
    expect(query.eq).toHaveBeenCalledWith("queue_id", "donor_care");
    expect(query.eq).toHaveBeenCalledWith("status", "open");
    const orExpr = query.or.mock.calls[0]?.[0] as string;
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

    const filters: ((row: (typeof rows)[number]) => boolean)[] = [];

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        filters.push(
          (row) => (row as Record<string, unknown>)[column] === value,
        );

        return builder;
      },
      or: (expression: string) => {
        const terms = expression.split(",");
        filters.push((row) =>
          terms.some((term) => {
            const ilikeMatch = /^([a-z_]+)\.ilike\."%(.*)%"$/.exec(term);

            if (ilikeMatch) {
              const value = String(
                (row as Record<string, unknown>)[ilikeMatch[1]!] ?? "",
              );

              return value.toLowerCase().includes(ilikeMatch[2]!.toLowerCase());
            }

            const csMatch = /^tags\.cs\."\{\\"([^"]+)\\"\}"$/.exec(term);

            if (csMatch) {
              return row.tags.includes(csMatch[1]!);
            }

            return false;
          }),
        );

        return builder;
      },
      order: () =>
        Promise.resolve({
          data: rows.filter((row) => filters.every((fn) => fn(row))),
          error: null,
        }),
    };

    const tickets = await listSupportTickets(
      { from: () => builder } as never,
      TENANT_A,
      { search: "YEAR-END-AUDIT" },
    );

    expect(tickets.map((ticket) => ticket.id)).toEqual(["SUP-TAG-1"]);
    expect(tickets[0]?.tags).toEqual(["year-end-audit", "vip"]);
  });

  it("quotes PostgREST control characters, LIKE wildcards and literal null as data without stripping (D-18: replaces lossy punctuation stripping with quoting and LIKE escaping)", async () => {
    const query = createQuery({ data: [], error: null });
    const from = vi.fn(() => query);

    await listSupportTickets({ from } as never, TENANT_A, {
      search: 'vip},subject.eq."pwn',
    });

    const orExpr = query.or.mock.calls[0]?.[0] as string;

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
      const query = createQuery({ data: [], error: null });
      const from = vi.fn(() => query);

      await listSupportTickets({ from } as never, TENANT_A, {
        search: `a${character}b`,
      });

      expect(query.eq).toHaveBeenNthCalledWith(1, "tenant_id", TENANT_A);
      const orExpr = query.or.mock.calls[0]?.[0] as string;
      expect(orExpr).toContain(`subject.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`summary.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`contact_name_snapshot.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`contact_email_snapshot.ilike.${expectedIlike}`);
      expect(orExpr).toContain(`tags.cs.${expectedArray}`);
    },
  );

  it('quotes literal "null" safely as a text array element instead of dropping tag search', async () => {
    const query = createQuery({ data: [], error: null });
    const from = vi.fn(() => query);

    await listSupportTickets({ from } as never, TENANT_A, {
      search: "null",
    });

    const orExpr = query.or.mock.calls[0]?.[0] as string;
    expect(orExpr).toContain(String.raw`tags.cs."{\"null\"}"`);
    expect(orExpr).toContain(String.raw`tags.cs."{\"NULL\"}"`);
  });

  // AL-2675 (WP2a sweep; NR-68): the assignee belongs to the tenant by
  // membership (a revoked one included, since the ticket keeps them), read
  // through tenant_member_profiles; the profile is then read by id alone.
  it("resolves an assignee name only for a member of the tenant", async () => {
    const ticketQuery = createQuery({
      data: {
        public_id: "SUP-1",
        assigned_to_profile_id: "profile-1",
        tags: [],
      },
      error: null,
    });

    const from = vi.fn(() => ticketQuery);

    const rpc = vi.fn().mockResolvedValue({
      data: [
        { profile_id: "profile-1", first_name: "Mina", last_name: "Chen" },
      ],
      error: null,
    });

    const ticket = await getSupportTicket(
      { from, rpc } as never,
      TENANT_A,
      "SUP-1",
    );

    expect(ticket?.assignedToName).toBe("Mina Chen");
    expect(rpc).toHaveBeenCalledWith("support_member_names", {
      p_tenant_id: TENANT_A,
      p_profile_ids: ["profile-1"],
    });
    expect(from).not.toHaveBeenCalledWith("profiles");

    rpc.mockResolvedValue({ data: [], error: null });

    const outsider = await getSupportTicket(
      { from, rpc } as never,
      TENANT_A,
      "SUP-1",
    );

    expect(outsider?.assignedToName).toBeUndefined();
  });

  it("returns null when a ticket id belongs to another tenant", async () => {
    const query = createQuery({ data: null, error: null });
    const from = vi.fn(() => query);

    const ticket = await getSupportTicket(
      { from } as never,
      TENANT_A,
      "SUP-1000",
    );

    expect(ticket).toBeNull();
    expect(query.eq).toHaveBeenCalledWith("tenant_id", TENANT_A);
    expect(query.eq).toHaveBeenCalledWith("public_id", "SUP-1000");
  });

  it("creates tickets with tenant and creator fields", async () => {
    const rpc = vi.fn().mockResolvedValue({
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

    const ticket = await createSupportTicket(
      { rpc } as never,
      TENANT_A,
      "user-1",
      {
        contactId: "11111111-1111-4111-8111-111111111111",
        contactEmail: "spoof@example.org",
        contactName: "Spoofed",
        priority: "normal",
        queueId: "donor_care",
        subject: "Need receipt",
        summary: "Please resend the receipt.",
      },
    );

    expect(rpc).toHaveBeenCalledWith(
      "support_create_ticket",
      expect.objectContaining({
        p_contact_id: "11111111-1111-4111-8111-111111111111",
        p_tenant_id: TENANT_A,
        p_public_id: expect.stringMatching(/^SUP-/),
      }),
    );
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

    const rpc = vi.fn().mockResolvedValue({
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
    });

    const input = {
      contactEmail: "maria@example.org",
      contactName: "Maria Chen",
      priority: "normal" as const,
      queueId: "donor_care" as const,
      subject: "Need receipt",
      summary: "Please resend the receipt.",
    };

    await createSupportTicket({ rpc } as never, TENANT_A, "user-1", input);
    await createSupportTicket({ rpc } as never, TENANT_A, "user-1", input);

    const publicIds = rpc.mock.calls.map(
      ([, args]) => (args as { p_public_id: string }).p_public_id,
    );

    expect(publicIds).toEqual([
      "SUP-1777629895863-11111111AAAA",
      "SUP-1777629895863-22222222BBBB",
    ]);
    expect(new Set(publicIds)).toHaveLength(publicIds.length);
  });
});
