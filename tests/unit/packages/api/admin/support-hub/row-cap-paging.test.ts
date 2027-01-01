import { setImmediate } from "node:timers/promises";

import type { Json } from "@asym/database/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as getSupportConversations } from "../../../../../../apps/admin/app/api/admin/support/conversations/route";
import { GET as getSupportReports } from "../../../../../../apps/admin/app/api/admin/support/reports/route";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../../packages/api/tests/fixtures/strict-table-client";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter/supabase";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";
import {
  listSupportContacts,
  listSupportTickets,
} from "../../../../../../packages/api/src/admin/support/service";

const MAX_ROWS = 1000;
const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, Json>;

const scalar = z.union([z.string(), z.number(), z.boolean()]);

function field(row: Row, column: string): string {
  const value = row[column];

  if (value === null || value === undefined) {
    return "";
  }

  return String(scalar.parse(value));
}

type BeforeRead = (
  table: string,
  read: number,
  searchParams: URLSearchParams,
) => Promise<void> | void;

function dataApiFetch(
  tables: Record<string, Row[]>,
  beforeRead?: BeforeRead,
): typeof fetch {
  const readsByTable = new Map<string, number>();

  return async (input, init) => {
    if (init?.method !== undefined && init.method !== "GET") {
      throw new Error(`Unexpected ${init.method}`);
    }

    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);
    const rows = tables[table];

    if (!rows) {
      throw new Error(`Unexpected table ${table}`);
    }

    const read = (readsByTable.get(table) ?? 0) + 1;
    readsByTable.set(table, read);
    await beforeRead?.(table, read, searchParams);

    let out = read % 2 === 0 ? rows.toReversed() : [...rows];
    const orders: [string, boolean][] = [];

    for (const [column, filter] of searchParams) {
      if (["select", "limit", "offset"].includes(column)) {
        continue;
      }

      if (column === "order") {
        for (const rule of filter.split(",")) {
          const [key = "", direction] = rule.split(".");
          orders.push([key, direction !== "desc"]);
        }
      } else if (filter.startsWith("eq.")) {
        out = out.filter((row) => field(row, column) === filter.slice(3));
      } else if (filter.startsWith("gt.")) {
        out = out.filter((row) => field(row, column) > filter.slice(3));
      } else if (filter.startsWith("in.(")) {
        const values = new Set(filter.slice(4, -1).split(","));
        out = out.filter((row) => values.has(field(row, column)));
      } else {
        throw new Error(`Unexpected filter ${column}=${filter} on ${table}`);
      }
    }

    out.sort((a, b) => {
      for (const [column, asc] of orders) {
        const av = field(a, column);
        const bv = field(b, column);

        if (av !== bv) {
          return av < bv === asc ? -1 : 1;
        }
      }

      return 0;
    });

    const offset = Number(searchParams.get("offset") ?? 0);
    const asked = Number(searchParams.get("limit") ?? Number.POSITIVE_INFINITY);

    return Response.json(out.slice(offset, offset + Math.min(asked, MAX_ROWS)));
  };
}

function dataApi(tables: Record<string, Row[]>, beforeRead?: BeforeRead) {
  return createFakeSupabaseClient(dataApiFetch(tables, beforeRead));
}

function strictDataApiFetch(
  tables: Record<string, Row[]>,
  beforeRead?: BeforeRead,
  foreignTables: Record<string, Row[]> = {},
  caps: Record<string, number> = {},
): typeof fetch {
  const readsByTable = new Map<string, number>();

  return async (input, init) => {
    if (init?.method !== undefined && init.method !== "GET") {
      throw new Error(`Unexpected ${init.method}`);
    }

    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);
    const rows = tables[table];

    if (!rows) {
      throw new Error(`Unexpected table ${table}`);
    }

    const read = (readsByTable.get(table) ?? 0) + 1;
    readsByTable.set(table, read);
    await beforeRead?.(table, read, searchParams);

    const after = /^gt\.(.+)$/.exec(searchParams.get("id") ?? "")?.[1];

    const combined = [...(foreignTables[table] ?? []), ...rows].filter(
      (row) => after === undefined || field(row, "id") > after,
    );

    const client = strictTableClient(
      { [table]: read % 2 === 0 ? combined.toReversed() : combined },
      { cap: caps[table] ?? MAX_ROWS },
    );

    const counted = new Headers(init?.headers)
      .get("prefer")
      ?.includes("count=exact");

    const query = client
      .from(table)
      .select(
        searchParams.get("select") ?? "*",
        counted ? { count: "exact" } : undefined,
      );

    for (const [column, filter] of searchParams) {
      if (["select", "limit", "offset"].includes(column)) {
        continue;
      }

      if (column === "order") {
        for (const rule of filter.split(",")) {
          const [key = "", direction] = rule.split(".");
          query.order(key, { ascending: direction !== "desc" });
        }
      } else if (filter.startsWith("eq.")) {
        query.eq(column, filter.slice(3));
      } else if (filter.startsWith("neq.")) {
        query.neq(column, filter.slice(4));
      } else if (column === "id" && filter === `gt.${after}`) {
        continue;
      } else if (filter.startsWith("gte.")) {
        query.gte(column, filter.slice(4));
      } else if (filter.startsWith("in.(")) {
        query.in(column, filter.slice(4, -1).split(","));
      } else {
        throw new Error(`Unexpected filter ${column}=${filter} on ${table}`);
      }
    }

    if (searchParams.has("offset") || searchParams.has("limit")) {
      const offset = Number(searchParams.get("offset") ?? 0);
      const limit = Number(searchParams.get("limit") ?? MAX_ROWS);
      query.range(offset, offset + limit - 1);
    }

    const { data, error, count } = await query;
    const offset = Number(searchParams.get("offset") ?? 0);

    const range =
      Array.isArray(data) && data.length > 0
        ? `${offset}-${offset + data.length - 1}`
        : "*";

    return Response.json(error ?? data, {
      status: error ? 400 : 200,
      headers: { "Content-Range": `${range}/${count ?? "*"}` },
    });
  };
}

function strictDataApi(
  tables: Record<string, Row[]>,
  beforeRead?: BeforeRead,
  foreignTables?: Record<string, Row[]>,
) {
  return createFakeSupabaseClient(
    strictDataApiFetch(tables, beforeRead, foreignTables),
  );
}

const pad = (index: number) => String(index).padStart(5, "0");

function conversation(index: number) {
  return {
    tenant_id: TENANT,
    id: `conv-${pad(index)}`,
    inbox_id: "inbox-1",
    subject: `Subject ${index}`,
    status: "open",
    priority: "normal",
    channel: "email",
    assignee_agent_id: null,
    team_id: null,
    external_contact_email: `c${index}@example.org`,
    external_contact_name: null,
    contact_ref: null,
    unread_count: 0,
    message_count: 1,
    first_message_at: "2026-06-01T10:00:00.000Z",
    last_message_at: "2026-06-01T10:00:00.000Z",
    last_customer_message_at: null,
    last_message_direction: "inbound",
    first_responded_at: null,
    first_response_due_at: null,
    next_response_due_at: null,
    resolved_at: null,
    snoozed_until: null,
    escalated_at: null,
    board_order: index,
    sla_policy_id: null,
    created_at: "2026-06-01T10:00:00.000Z",
    updated_at: new Date(
      Date.UTC(2026, 0, 1) + (100_000 - index) * 60_000,
    ).toISOString(),
  };
}

function label(index: number) {
  return {
    tenant_id: TENANT,
    id: `label-${pad(index)}`,
    name: `Label ${index}`,
    slug: `label-${index}`,
    tone: "zinc",
    description: null,
  };
}

function settingsRow(index: number) {
  return {
    ...label(index),
    id: `row-${pad(index)}`,
    email: `r${index}@example.org`,
    avatar_url: null,
    title: null,
    user_id: null,
    initials: "R",
    owner_agent_id: null,
    actions: [],
    scope: "workspace",
    filter: {
      view: "all",
      layout: "table",
      status: "all",
      q: "",
      labelSlugs: [],
      assignee: "any",
    },
    created_at: "2026-06-01T10:00:00.000Z",
    updated_at: "2026-06-01T10:00:00.000Z",
  };
}

function supportMessage(index: number, conversationId = "conv-00000") {
  return {
    tenant_id: TENANT,
    id: `msg-${pad(index)}`,
    conversation_id: conversationId,
    type: "email",
    direction: "inbound",
    is_private: false,
    delivery_state: "delivered",
    author: {
      id: "donor-1",
      role: "donor",
      name: "Donor",
      email: "d@example.org",
      avatarUrl: null,
    },
    body: { json: null, html: "", text: "hi" },
    email_headers: null,
    outbound_send_log_id: null,
    inbound_email_id: `inbound-${pad(index)}`,
    posted_at: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
    created_at: "2026-06-01T10:00:00.000Z",
    updated_at: "2026-06-01T10:00:00.000Z",
  };
}

function labelJoin(conversationIndex: number, labelIndex: number) {
  return {
    tenant_id: TENANT,
    conversation_id: `conv-${pad(conversationIndex)}`,
    label_id: `label-${pad(labelIndex)}`,
    created_at: new Date(
      Date.UTC(2026, 1, 1) + conversationIndex * 60_000,
    ).toISOString(),
  };
}

const windowId = (index: number) =>
  `conv-12345678-1234-4321-8123-${String(index).padStart(12, "0")}`;

function windowConversation(index: number) {
  return { ...conversation(index), id: windowId(index) };
}

function windowJoin(index: number, labelIndex = 0) {
  return { ...labelJoin(index, labelIndex), conversation_id: windowId(index) };
}

function supportTables(tables: Record<string, Row[]>) {
  return {
    support_conversations: [],
    support_conversation_labels: [],
    support_labels: [],
    support_agents: [],
    support_teams: [],
    support_messages: [],
    support_message_attachments: [],
    email_inbound_messages: [],
    ...tables,
  };
}

function foreignSupportTables() {
  return {
    support_conversations: [
      { ...conversation(0), tenant_id: OTHER_TENANT, id: "other-conv-00000" },
    ],
    support_conversation_labels: [
      { ...labelJoin(0, 0), tenant_id: OTHER_TENANT },
    ],
    support_labels: [
      { ...label(0), tenant_id: OTHER_TENANT, id: "other-label-00000" },
    ],
    support_agents: [
      { ...settingsRow(0), tenant_id: OTHER_TENANT, id: "other-agent-00000" },
    ],
    support_teams: [
      { ...settingsRow(0), tenant_id: OTHER_TENANT, id: "other-team-00000" },
    ],
    support_messages: [
      {
        ...supportMessage(0),
        tenant_id: OTHER_TENANT,
        id: "other-msg-00000",
        inbound_email_id: null,
      },
    ],
    support_message_attachments: [
      {
        tenant_id: OTHER_TENANT,
        id: "other-file-00000",
        message_id: "msg-00000",
        filename: "other.pdf",
        content_type: "application/pdf",
        size_bytes: 1,
        url: null,
      },
    ],
    email_inbound_messages: [
      {
        tenant_id: OTHER_TENANT,
        id: "inbound-00000",
        attachment_retrieval_status: "failed",
      },
    ],
  };
}

const inTenant = <T>(
  tables: Record<string, Row[]>,
  fn: () => Promise<T>,
  beforeRead?: BeforeRead,
) =>
  runWithSupportHubRequestContext(
    {
      tenantId: TENANT,
      sessionClient: strictDataApi(
        supportTables(tables),
        beforeRead,
        foreignSupportTables(),
      ),
    },
    fn,
  );

function ticket(index: number) {
  return {
    tenant_id: TENANT,
    id: `ticket-${pad(index)}`,
    public_id: `T-${pad(index)}`,
    subject: `Ticket ${index}`,
    summary: "",
    status: "open",
    priority: "normal",
    channel: "email",
    queue_id: null,
    tags: [],
    updated_at: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
  };
}

function contact(index: number, lastSeenAt: string | null) {
  return {
    tenant_id: TENANT,
    id: `contact-${pad(index)}`,
    name: `Contact ${index}`,
    email: `c${index}@example.org`,
    relationship: "donor",
    organization: null,
    giving_summary: null,
    last_seen_at: lastSeenAt,
  };
}

const upTo = <T>(length: number, make: (index: number) => T) =>
  Array.from({ length }, (_, index) => make(index));

const labelIdsByConversation = (
  listed: Awaited<
    ReturnType<typeof supabaseSupportHubAdapter.conversations.list>
  >,
) => new Map(listed.map((row) => [row.id, row.labels.map(({ id }) => id)]));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ISM-37: Support Hub reads past the Data API row cap", () => {
  it("lists every conversation past 1,000 rows, newest first", async () => {
    const rows = Array.from({ length: 1500 }, (_, index) =>
      conversation(index),
    );

    const listed = await inTenant({ support_conversations: rows }, () =>
      supabaseSupportHubAdapter.conversations.list({}),
    );

    expect(listed).toHaveLength(1500);
    expect(listed.at(0)?.id).toBe("conv-00000");
    expect(listed.at(-1)?.id).toBe("conv-01499");
  });

  it("lists two conversations saved at the same instant once each across a page edge", async () => {
    const rows = upTo(1100, conversation);
    const [before, after] = rows.slice(499, 501);

    if (before && after) {
      after.updated_at = before.updated_at;
    }

    const listed = await inTenant({ support_conversations: rows }, () =>
      supabaseSupportHubAdapter.conversations.list({}),
    );

    expect(rows[500]?.updated_at).toBe(rows[499]?.updated_at);
    expect(listed.map((row) => row.id)).toEqual(
      upTo(1100, (index) => `conv-${pad(index)}`),
    );
  });

  it("stops at the 2,000-conversation application cap and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();

    const rows = Array.from({ length: 2100 }, (_, index) =>
      conversation(index),
    );

    const listed = await inTenant({ support_conversations: rows }, () =>
      supabaseSupportHubAdapter.conversations.listWindow({}),
    );

    expect(listed).toMatchObject({ truncated: true, limit: 2000 });
    expect(listed.conversations).toHaveLength(2000);
    expect(listed.conversations.at(-1)?.id).toBe("conv-01999");
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not warn when the tenant has exactly 2,000 conversations", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();

    const rows = Array.from({ length: 2000 }, (_, index) =>
      conversation(index),
    );

    const listed = await inTenant({ support_conversations: rows }, () =>
      supabaseSupportHubAdapter.conversations.listWindow({}),
    );

    expect(listed).toMatchObject({ truncated: false, limit: 2000 });
    expect(listed.conversations).toHaveLength(2000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("lists each conversation once and still says the window is cut when one is saved between two pages", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const rows = upTo(2001, conversation);

    const listed = await inTenant(
      { support_conversations: rows },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      (table, read) => {
        const oldest = rows.at(-1);

        if (table === "support_conversations" && read === 2 && oldest) {
          oldest.updated_at = "2027-01-01T00:00:00.000Z";
        }
      },
    );

    expect(listed.truncated).toBe(true);
    expect(listed.conversations.map((row) => row.id)).toEqual(
      upTo(2000, (index) => `conv-${pad(index)}`),
    );
    expect(warn).toHaveBeenCalledOnce();
  });

  const directoryOffsets = ["0", "500", "1000", "1100"];

  it.each([
    {
      load: "listWindow",
      extraJoins: [],
      filter: null,
      order: "created_at.asc,id.asc",
      offsets: directoryOffsets,
    },
    {
      load: "get",
      extraJoins: [],
      filter: "in.(label-01099,label-00001)",
      order: "id.asc",
      offsets: ["0"],
    },
    {
      load: "get with a missing literal ID",
      extraJoins: [{ ...labelJoin(0, 1100), label_id: "missing,(legacy)" }],
      filter: null,
      order: "id.asc",
      offsets: directoryOffsets,
    },
  ])(
    "$load reads the tenant's label pages once and preserves join order",
    async ({ load, extraJoins, filter, order, offsets }) => {
      const pages: URLSearchParams[] = [];
      const { conversations } = supabaseSupportHubAdapter;

      const loaded = await inTenant(
        {
          support_conversations: [conversation(0)],
          support_conversation_labels: [
            labelJoin(0, 1),
            { ...labelJoin(0, 1099), created_at: "2025-01-01T00:00:00.000Z" },
            ...extraJoins,
          ],
          support_labels: upTo(1100, label),
        },
        async () =>
          load === "listWindow"
            ? (await conversations.listWindow({})).conversations[0]
            : await conversations.get("conv-00000"),
        (table, _read, searchParams) => {
          if (table === "support_labels") {
            pages.push(searchParams);
          }
        },
      );

      expect(loaded?.labels.map(({ id }) => id)).toEqual([
        "label-01099",
        "label-00001",
      ]);

      for (const page of pages) {
        expect(page.get("tenant_id")).toBe(`eq.${TENANT}`);
        expect(page.get("order")).toBe(order);
        expect(page.get("id")).toBe(filter);
      }

      expect(pages.map((page) => page.get("offset"))).toEqual(offsets);
    },
  );

  it("reads only the selected tenant and conversation on every label assignment page", async () => {
    const pages: URLSearchParams[] = [];

    const detail = await inTenant(
      {
        support_conversations: [conversation(0)],
        support_conversation_labels: [
          ...upTo(1200, (index) => labelJoin(index + 1, 0)),
          labelJoin(0, 1),
        ],
        support_labels: [label(0), label(1)],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00000"),
      (table, _read, params) => {
        if (table === "support_conversation_labels") {
          pages.push(params);
        }
      },
    );

    expect(detail?.labels.map(({ id }) => id)).toEqual(["label-00001"]);
    expect(pages).toHaveLength(2);

    for (const params of pages) {
      expect(params.get("tenant_id")).toBe(`eq.${TENANT}`);
      expect(params.get("conversation_id")).toBe("eq.conv-00000");
      expect(params.get("select")).toBe("label_id");
    }
  });

  it("batches large sets of assigned labels without requesting the whole directory", async () => {
    const reads: URLSearchParams[] = [];
    const assigned = upTo(1001, (index) => labelJoin(1, index));

    const detail = await inTenant(
      {
        support_conversations: [conversation(1)],
        support_conversation_labels: [
          ...assigned.toReversed(),
          labelJoin(1, 500),
        ],
        support_labels: upTo(1200, label),
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (table, _read, params) => {
        if (table === "support_labels") {
          reads.push(params);
        }
      },
    );

    expect(detail?.labels.map(({ id }) => id)).toEqual(
      assigned.map(({ label_id }) => label_id),
    );
    expect(reads.length).toBeGreaterThan(1);
    expect(reads.length).toBeLessThan(10);

    for (const params of reads) {
      expect(params.get("tenant_id")).toBe(`eq.${TENANT}`);
      expect(params.get("id")).not.toBeNull();
      expect(params.toString().length).toBeLessThan(6500);
    }
  });

  it("uses one paged dictionary for literal IDs, skipping repeats and missing labels in assignment order", async () => {
    const dictionaryOffsets: number[] = [];
    const literal = { ...label(501), id: "label,(legacy)" };

    const detail = await inTenant(
      {
        support_conversations: [conversation(1)],
        support_conversation_labels: [
          ...upTo(501, (index) => labelJoin(1, index)).toReversed(),
          {
            ...labelJoin(1, 501),
            label_id: literal.id,
            created_at: "2025-01-01T00:00:00.000Z",
          },
          labelJoin(1, 500),
          labelJoin(1, 502),
        ],
        support_labels: [...upTo(501, label), literal],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (table, _read, params) => {
        if (table === "support_labels") {
          dictionaryOffsets.push(Number(params.get("offset")));
        }
      },
    );

    expect(detail?.labels.map(({ id }) => id)).toEqual([
      literal.id,
      ...upTo(501, (index) => `label-${pad(index)}`),
    ]);
    expect(dictionaryOffsets).toEqual([0, 500, 502]);
  });

  it("reads just the assigned agent and team, including historical assignments", async () => {
    const agent = {
      ...settingsRow(1001),
      id: 'agent,(old)"\\',
      email: "a@b",
      is_active: false,
    };

    const team = { ...settingsRow(1002), id: "team +#&", name: "Renamed" };
    const lookups: [string, string | null, string | null][] = [];

    const detail = await inTenant(
      {
        support_conversations: [
          { ...conversation(1), assignee_agent_id: agent.id, team_id: team.id },
        ],
        support_agents: [...upTo(1001, settingsRow), agent],
        support_teams: [...upTo(1001, settingsRow), team],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (table, _read, params) => {
        if (table === "support_agents" || table === "support_teams") {
          lookups.push([table, params.get("tenant_id"), params.get("id")]);
        }
      },
    );

    expect(detail?.assignee).toEqual({
      id: agent.id,
      name: agent.name,
      email: agent.email,
      avatarUrl: null,
      title: null,
    });
    expect(detail?.team).toMatchObject({ id: team.id, name: "Renamed" });
    expect(lookups.toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
      ["support_agents", `eq.${TENANT}`, `eq.${agent.id}`],
      ["support_teams", `eq.${TENANT}`, `eq.${team.id}`],
    ]);
  });

  it("skips unused directories when there is no assignment or label", async () => {
    const tables: string[] = [];

    const detail = await inTenant(
      {
        support_conversations: [conversation(1)],
        support_conversation_labels: [labelJoin(2, 1)],
        support_labels: [label(1)],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (table) => {
        tables.push(table);
      },
    );

    expect(detail).toMatchObject({ assignee: null, team: null, labels: [] });
    expect(tables).toEqual([
      "support_conversations",
      "support_conversation_labels",
    ]);
  });

  it("treats an empty conversation or label ID as a literal key", async () => {
    const detail = await inTenant(
      {
        support_conversations: [{ ...conversation(1), id: "" }],
        support_conversation_labels: [
          { ...labelJoin(1, 1), conversation_id: "", label_id: "" },
          labelJoin(2, 2),
        ],
        support_labels: [{ ...label(1), id: "" }, label(2)],
      },
      () => supabaseSupportHubAdapter.conversations.get(""),
    );

    expect(detail?.labels.map(({ id }) => id)).toEqual([""]);
  });

  it("loads label details while checking for another assignment page", async () => {
    let started = false;
    let overlapped = false;

    const detail = await inTenant(
      {
        support_conversations: [conversation(1)],
        support_conversation_labels: [labelJoin(1, 1)],
        support_labels: [label(1)],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      async (table, read) => {
        if (table === "support_labels") {
          started = true;
        }

        if (table === "support_conversation_labels" && read === 2) {
          await setImmediate();
          overlapped = started;
        }
      },
    );

    expect(detail?.labels.map(({ id }) => id)).toEqual(["label-00001"]);
    expect(overlapped).toBe(true);
  });

  it("batches only referenced definitions and returns them in assignment order", async () => {
    const reads: URLSearchParams[] = [];

    const detail = await inTenant(
      {
        support_conversations: [conversation(1)],
        support_conversation_labels: [
          labelJoin(1, 1),
          labelJoin(2, 2),
          labelJoin(1, 1),
          { ...labelJoin(1, 1001), created_at: "2025-01-01T00:00:00Z" },
        ],
        support_labels: [
          ...upTo(1001, label),
          { ...label(1001), name: "Renamed" },
        ],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (table, _read, params) => {
        if (table === "support_labels") {
          reads.push(params);
        }
      },
    );

    expect(detail?.labels.map(({ name }) => name)).toEqual([
      "Renamed",
      "Label 1",
    ]);
    expect(reads).toHaveLength(1);
    expect(reads[0]?.get("tenant_id")).toBe(`eq.${TENANT}`);
    expect(reads[0]?.get("id")).toBe("in.(label-01001,label-00001)");
  });

  it("skips hydration when the conversation exists only in another tenant", async () => {
    const tables: string[] = [];

    const detail = await inTenant(
      { support_conversations: [conversation(0)] },
      () => supabaseSupportHubAdapter.conversations.get("other-conv-00000"),
      (table) => {
        tables.push(table);
      },
    );

    expect(detail).toBeNull();
    expect(tables).toEqual(["support_conversations"]);
  });

  it("bounds encoded filters without dropping long identities or literal label IDs", async () => {
    const long = "名".repeat(900);
    const ids = ["", "a,b", '("quoted")', "x\\y", " a ", long];
    const queries: URLSearchParams[] = [];

    const detail = await inTenant(
      {
        support_conversations: [
          { ...conversation(1), assignee_agent_id: long, team_id: long },
        ],
        support_agents: [
          ...upTo(501, settingsRow),
          { ...settingsRow(501), id: long, user_id: "private" },
        ],
        support_teams: [
          ...upTo(501, settingsRow),
          { ...settingsRow(502), id: long },
        ],
        support_conversation_labels: ids.map((id, index) => ({
          ...labelJoin(1, index),
          label_id: id,
          created_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
        })),
        support_labels: [
          ...upTo(501, label),
          ...ids.map((id, index) => ({ ...label(index), id })),
        ],
      },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
      (_table, _read, params) => {
        queries.push(params);
      },
    );

    expect(detail?.assignee?.id).toBe(long);
    expect(detail?.assignee).not.toHaveProperty("userId");
    expect(detail?.team?.id).toBe(long);
    expect(detail?.labels.map(({ id }) => id)).toEqual(ids);

    for (const params of queries) {
      expect(params.get("tenant_id")).toBe(`eq.${TENANT}`);
      expect(params.toString().length).toBeLessThan(6500);
    }
  });

  it("follows short assignment pages without borrowing missing metadata from another tenant", async () => {
    const offsets: number[] = [];
    const lookups: (string | null)[] = [];

    const answer = strictDataApiFetch(
      supportTables({
        support_conversations: [
          {
            ...conversation(1),
            assignee_agent_id: "other-agent-00000",
            team_id: "other-team-00000",
          },
        ],
        support_conversation_labels: [
          ...upTo(3, () => ({ ...labelJoin(1, 0), label_id: "gone" })),
          ...[1, 2, 3, 3].map((index) => labelJoin(1, index)),
          { ...labelJoin(1, 4), label_id: "other-label-00000" },
        ],
        support_labels: [label(1), label(2), label(3)],
      }),
      (table, _read, params) => {
        if (table === "support_conversation_labels") {
          offsets.push(Number(params.get("offset")));
        }

        if (table === "support_labels") {
          lookups.push(params.get("id"));
        }
      },
      foreignSupportTables(),
      { support_conversation_labels: 2, support_labels: 1 },
    );

    const detail = await runWithSupportHubRequestContext(
      { tenantId: TENANT, sessionClient: createFakeSupabaseClient(answer) },
      () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
    );

    expect(offsets).toEqual([0, 2, 4, 6, 8]);
    expect(lookups.filter((filter) => filter?.includes("gone"))).toHaveLength(
      1,
    );
    expect(detail).toMatchObject({ assignee: null, team: null });
    expect(detail?.labels.map(({ name }) => name)).toEqual([
      "Label 1",
      "Label 2",
      "Label 3",
    ]);
  });

  it.each([
    ["support_conversation_labels", 2],
    ["support_labels", 2],
    ["support_agents", 1],
    ["support_teams", 1],
  ] as const)(
    "rejects partial conversation detail if %s read %i is denied",
    async (table, deniedRead) => {
      const answer = strictDataApiFetch(
        supportTables({
          support_conversations: [
            { ...conversation(1), assignee_agent_id: "agent", team_id: "team" },
          ],
          support_conversation_labels: upTo(501, (index) =>
            labelJoin(1, index),
          ),
          support_labels: upTo(501, label),
        }),
        undefined,
        foreignSupportTables(),
      );

      let reads = 0;

      const sessionClient = createFakeSupabaseClient(async (input, init) => {
        const { pathname } = postgrestRequestUrl(input);

        if (pathname !== `/rest/v1/${table}`) {
          return await answer(input, init);
        }

        reads += 1;

        if (reads === deniedRead) {
          return Response.json(
            { code: "42501", message: "permission denied" },
            { status: 403 },
          );
        }

        return await answer(input, init);
      });

      await expect(
        runWithSupportHubRequestContext(
          { tenantId: TENANT, sessionClient },
          () => supabaseSupportHubAdapter.conversations.get("conv-00001"),
        ),
      ).rejects.toMatchObject({
        name: "SupportHubDbError",
        code: "42501",
        message: `${table}.select: permission denied`,
      });
    },
  );

  it("shows a label added between two pages without repeating another label", async () => {
    const joins = upTo(1200, (index) => labelJoin(index, 0));

    const listed = await inTenant(
      {
        support_conversations: upTo(1200, conversation),
        support_conversation_labels: joins,
        support_labels: [label(0), label(1)],
      },
      () => supabaseSupportHubAdapter.conversations.list({}),
      (table, read) => {
        if (table === "support_conversation_labels" && read === 2) {
          joins.push({
            ...labelJoin(0, 1),
            created_at: "2027-01-01T00:00:00.000Z",
          });
        }
      },
    );

    expect(labelIdsByConversation(listed)).toEqual(
      new Map(
        upTo(1200, (index) => [
          `conv-${pad(index)}`,
          index === 0 ? ["label-00000", "label-00001"] : ["label-00000"],
        ]),
      ),
    );
  });

  it("shows no label twice when an earlier-dated label arrives between two pages", async () => {
    const joins = upTo(1200, (index) => labelJoin(index, 0));

    const listed = await inTenant(
      {
        support_conversations: upTo(1200, conversation),
        support_conversation_labels: joins,
        support_labels: [label(0), label(1)],
      },
      () => supabaseSupportHubAdapter.conversations.list({}),
      (table, read) => {
        if (table === "support_conversation_labels" && read === 2) {
          joins.push({
            ...labelJoin(0, 1),
            created_at: "2025-01-01T00:00:00.000Z",
          });
        }
      },
    );

    expect(labelIdsByConversation(listed)).toEqual(
      new Map(upTo(1200, (index) => [`conv-${pad(index)}`, ["label-00000"]])),
    );
  });

  it("keeps a conversation's labels when the tenant has more than 1,000 label joins", async () => {
    const conversations = Array.from({ length: 1200 }, (_, index) =>
      conversation(index),
    );

    const joins = conversations.map((_, index) => labelJoin(index, 0));

    const listed = await inTenant(
      {
        support_conversations: conversations,
        support_conversation_labels: joins,
        support_labels: [label(0)],
      },
      () => supabaseSupportHubAdapter.conversations.list({}),
    );

    expect(listed).toHaveLength(1200);
    expect(listed.filter((row) => row.labels.length === 1)).toHaveLength(1200);
  });

  it("finishes sparse assignment paging without waiting for the label dictionary", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    let reads = 0;
    let readsWhileLoading = 0;

    const listed = await inTenant(
      {
        support_conversations: upTo(2001, conversation),
        support_labels: [label(0)],
        support_conversation_labels: [labelJoin(1999, 0)],
      },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      async (table, read) => {
        if (table === "support_labels" && read === 2) {
          await setImmediate();
          readsWhileLoading = reads;
        }

        if (table === "support_conversation_labels") {
          reads += 1;
        }
      },
    );

    expect(listed.conversations.at(-1)?.labels.map(({ id }) => id)).toEqual([
      "label-00000",
    ]);
    expect(reads).toBeLessThanOrEqual(2);
    expect(readsWhileLoading).toBe(2);
  });

  it("continues short assignment pages before any labels arrive when batches cannot save bytes", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    let reads = 0;
    let readsWhileLoading = 0;

    const listed = await inTenant(
      {
        support_conversations: upTo(2191, windowConversation),
        support_labels: upTo(2191, label),
        support_conversation_labels: upTo(2191, windowJoin),
      },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      async (table, read, params) => {
        if (table === "support_labels" && read === 1) {
          await setImmediate();
          readsWhileLoading = reads;
        }

        if (table === "support_conversation_labels") {
          params.set("limit", "73");
          reads += 1;
        }
      },
    );

    expect(listed.conversations).toHaveLength(2000);
    expect(reads).toBe(32);
    expect(readsWhileLoading).toBeGreaterThan(1);
  });

  it("starts scoped assignment reads while later agent and team pages are loading", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    let scoped = false;
    const directories = new Map<string, number>();
    const pending = new Set<string>();

    const listed = await inTenant(
      {
        support_conversations: [
          {
            ...conversation(0),
            assignee_agent_id: "row-00500",
            team_id: "row-00500",
          },
          ...upTo(2000, (index) => conversation(index + 1)),
        ],
        support_labels: [label(0)],
        support_agents: upTo(501, settingsRow),
        support_teams: upTo(501, settingsRow),
        support_conversation_labels: upTo(9000, (index) => labelJoin(index, 0)),
      },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      async (table, read, params) => {
        if (table === "support_conversation_labels") {
          params.set("limit", "500");
          scoped ||= params.has("conversation_id");
        } else if (table !== "support_conversations") {
          directories.set(table, read);

          if (table !== "support_labels" && read === 2) {
            await setImmediate();

            if (scoped) {
              pending.add(table);
            }
          }
        }
      },
    );

    expect(listed.conversations[0]).toMatchObject({
      assignee: { id: "row-00500" },
      team: { id: "row-00500" },
      labels: [{ id: "label-00000" }],
    });
    expect(Object.fromEntries(directories)).toEqual({
      support_agents: 3,
      support_teams: 3,
      support_labels: 2,
    });
    expect(pending).toEqual(new Set(["support_agents", "support_teams"]));
  });

  it("resumes tenant paging once the labels seen rule out scoped batches", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    let reads = 0;
    let readsWhileLoading = 0;
    let labels = 0;

    const listed = await inTenant(
      {
        support_conversations: upTo(2001, conversation),
        support_labels: upTo(60, label),
        support_conversation_labels: upTo(9000, (index) =>
          labelJoin(index, 59),
        ),
      },
      () =>
        supabaseSupportHubAdapter.conversations.listWindow({
          labelSlugs: ["label-59"],
        }),
      async (table, read, params) => {
        if (table === "support_labels") {
          labels += 1;
          params.set("limit", "2");

          if (read === 3) {
            await setImmediate();
            readsWhileLoading = reads;
          }
        }

        if (table === "support_conversation_labels") {
          params.set("limit", "500");
          reads += 1;
        }
      },
    );

    expect(listed.conversations).toHaveLength(2000);
    expect(labels).toBe(31);
    expect(reads).toBe(19);
    expect(readsWhileLoading).toBeGreaterThan(1);
  });

  it.each(["support_labels", "support_agents", "support_teams"])(
    "cancels parallel reads when a later %s page fails",
    async (denied) => {
      vi.spyOn(console, "warn").mockReturnValue();

      const answer = strictDataApiFetch(
        supportTables({
          support_conversations: upTo(2001, conversation),
          support_conversation_labels: [labelJoin(0, 0)],
          support_labels: [label(0)],
          support_agents: [settingsRow(0)],
          support_teams: [settingsRow(0)],
        }),
        undefined,
        foreignSupportTables(),
      );

      const pending: (AbortSignal | null | undefined)[] = [];
      let settled = false;
      let lateRequests = 0;

      const sessionClient = createFakeSupabaseClient(async (input, init) => {
        const url = postgrestRequestUrl(input);
        const table = url.pathname.slice("/rest/v1/".length);

        if (settled) {
          lateRequests += 1;
        }

        if (table === denied) {
          if (url.searchParams.get("offset") === "1") {
            return Response.json(
              { code: "42501", message: "metadata denied" },
              { status: 403 },
            );
          }
        } else if (table !== "support_conversations") {
          pending.push(init?.signal);
          await setImmediate();
        }

        return await answer(input, init);
      });

      await expect(
        runWithSupportHubRequestContext(
          { tenantId: TENANT, sessionClient },
          () => supabaseSupportHubAdapter.conversations.listWindow({}),
        ),
      ).rejects.toMatchObject({
        code: "42501",
        message: `${denied}.select: metadata denied`,
      });

      settled = true;
      await setImmediate();
      expect(lateRequests).toBe(0);
      expect(pending).toHaveLength(3);
      expect(pending.every((signal) => signal?.aborted)).toBe(true);
    },
  );

  it("keeps a new assignment to an earlier conversation while paging a truncated window", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    const joins = upTo(2001, (index) => labelJoin(index, 0));

    const listed = await inTenant(
      {
        support_conversations: upTo(2001, conversation),
        support_labels: [label(0), label(1)],
        support_conversation_labels: joins,
      },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      (table, read) => {
        if (table === "support_conversation_labels" && read === 2) {
          joins.push({
            ...labelJoin(0, 1),
            created_at: "2027-01-01T00:00:00.000Z",
          });
        }
      },
    );

    expect(listed.conversations[0]?.labels.map(({ id }) => id)).toEqual([
      "label-00000",
      "label-00001",
    ]);
  });

  it.each([2191, 20_000])(
    "includes both ordered appends when filtering across batches of %i assignments",
    async (size) => {
      vi.spyOn(console, "warn").mockReturnValue();

      const joins = upTo(size, (index) =>
        index < 2191 ? windowJoin(index) : labelJoin(index, 0),
      );

      const batches = new Set<string>();

      const listed = await inTenant(
        {
          support_conversations: upTo(2191, windowConversation),
          support_labels: [label(0), label(1)],
          support_conversation_labels: joins,
        },
        () =>
          supabaseSupportHubAdapter.conversations.listWindow({
            labelSlugs: ["label-1"],
          }),
        (table, read, params) => {
          if (table !== "support_conversation_labels") {
            return;
          }

          const batch = params.get("conversation_id");

          if (batch) {
            batches.add(batch);
          }

          params.set(
            "limit",
            String(Math.min(73, Number(params.get("limit")))),
          );

          if (read === 13 || read === 14) {
            joins.push({
              ...windowJoin(read === 13 ? 0 : 1999, 1),
              created_at: `2027-01-01T00:00:${read}.000Z`,
            });
          }
        },
      );

      expect(listed.truncated).toBe(true);
      expect(listed.conversations.map((row) => row.id)).toEqual([
        windowId(0),
        windowId(1999),
      ]);
      expect(
        listed.conversations.map((row) => row.labels.map((item) => item.id)),
      ).toEqual([
        ["label-00000", "label-00001"],
        ["label-00000", "label-00001"],
      ]);

      expect(batches.size > 3).toBe(size === 20_000);
    },
  );

  it.each([
    [1501, 50],
    [2001, 64],
    [2191, 73],
  ] as const)(
    "bounds requests, URLs and offsets across tied timestamps for %i assignments with a %i-row cap",
    async (size, cap) => {
      vi.spyOn(console, "warn").mockReturnValue();
      const count = Math.max(size, 2001);
      const groupSize = 2 * cap + 1;

      const joins = upTo(size, (index) => ({
        ...windowJoin(index + count - size),
        created_at: labelJoin(Math.floor(index / groupSize), 0).created_at,
      }));

      let requests = 0;
      let bytes = 0;
      let largestOffset = 0;

      const answer = strictDataApiFetch(
        supportTables({
          support_conversations: upTo(count, windowConversation),
          support_labels: [label(0)],
          support_conversation_labels: joins,
        }),
        undefined,
        foreignSupportTables(),
      );

      const sessionClient = createFakeSupabaseClient(async (input, init) => {
        const url = postgrestRequestUrl(input);

        if (!url.pathname.endsWith("/support_conversation_labels")) {
          return await answer(input, init);
        }

        requests += 1;
        bytes += Buffer.byteLength(url.href);
        const params = url.searchParams;
        largestOffset = Math.max(largestOffset, Number(params.get("offset")));
        params.set("limit", String(Math.min(cap, Number(params.get("limit")))));

        const response = await answer(url, init);
        bytes += (await response.clone().arrayBuffer()).byteLength;

        return response;
      });

      const result = await runWithSupportHubRequestContext(
        { tenantId: TENANT, sessionClient },
        () =>
          supabaseSupportHubAdapter.conversations.listWindow({
            labelSlugs: ["label-0"],
          }),
      );

      expect(result.conversations.map((row) => row.id)).toEqual(
        joins.slice(0, 2000 - (count - size)).map((row) => row.conversation_id),
      );
      expect(requests).toBeLessThanOrEqual(Math.ceil(size / cap) + 1);
      expect(bytes).toBeLessThan(Buffer.byteLength(JSON.stringify(joins)));
      expect(largestOffset).toBeLessThanOrEqual(groupSize + cap);
    },
  );

  it("keeps a nearly full window of densely labelled conversations on a short read path", async () => {
    vi.spyOn(console, "warn").mockReturnValue();
    let reads = 0;

    const listed = await inTenant(
      {
        support_conversations: upTo(2001, conversation),
        support_labels: upTo(3, label),
        support_conversation_labels: upTo(2001, (index) =>
          upTo(3, (labelIndex) => labelJoin(index, labelIndex)),
        ).flat(),
      },
      () => supabaseSupportHubAdapter.conversations.listWindow({}),
      (table) => {
        if (table === "support_conversation_labels") {
          reads += 1;
        }
      },
    );

    expect(listed.conversations).toHaveLength(2000);
    expect(listed.conversations.every((row) => row.labels.length === 3)).toBe(
      true,
    );
    expect(reads).toBeLessThanOrEqual(14);
  });

  function windowWithShortPages(
    reads: URL[],
    { id = "conv-01999", refuse = false, large = false, noBodyOnRead = 0 } = {},
  ) {
    const answer = strictDataApiFetch(
      supportTables({
        support_conversations: [
          ...upTo(1999, conversation),
          { ...conversation(1999), id },
          conversation(2000),
        ],
        support_labels: upTo(3, label),
        support_conversation_labels: [
          labelJoin(2000, 0),
          ...upTo(large ? 9999 : 25, (index) => ({
            ...labelJoin(index + 2001, 0),
            conversation_id: `outside-${index}`,
          })),
          labelJoin(0, 1),
          ...[1, 0, 0, 99].map((index) => ({
            ...labelJoin(1999, index),
            conversation_id: id,
          })),
          {
            ...labelJoin(1999, 2),
            conversation_id: id,
            created_at: "2025-01-01T00:00:00.000Z",
          },
        ],
      }),
      undefined,
      foreignSupportTables(),
    );

    const sessionClient = createFakeSupabaseClient(async (input, init) => {
      const url = postgrestRequestUrl(input);

      if (url.pathname.endsWith("/support_conversation_labels")) {
        reads.push(url);

        if (reads.length === noBodyOnRead) {
          return new Response(null, { status: 404 });
        }

        const params = url.searchParams;

        if (
          refuse &&
          params.has("conversation_id") &&
          Number(params.get("offset")) > 0
        ) {
          return Response.json(
            { code: "42501", message: "assignment read denied" },
            { status: 403 },
          );
        }

        const limit = Number(params.get("limit") ?? MAX_ROWS);
        const cap = large && !params.has("conversation_id") ? 500 : 2;
        params.set("limit", String(Math.min(limit, cap)));
      }

      return await answer(url, init);
    });

    return runWithSupportHubRequestContext(
      { tenantId: TENANT, sessionClient },
      () =>
        supabaseSupportHubAdapter.conversations.listWindow({
          labelSlugs: ["label-0"],
        }),
    );
  }

  it("bounds label reads to the truncated window before filtering by slug", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue();
    const reads: URL[] = [];
    const listed = await windowWithShortPages(reads, { large: true });

    expect(listed).toMatchObject({ truncated: true, limit: 2000 });
    expect(labelIdsByConversation(listed.conversations)).toEqual(
      new Map([["conv-01999", ["label-00002", "label-00000", "label-00001"]]]),
    );
    expect(warn).toHaveBeenCalledOnce();
    expect(reads.length).toBeLessThan(17);
    expect(reads.some((url) => url.searchParams.has("conversation_id"))).toBe(
      true,
    );

    for (const url of reads) {
      expect(url.searchParams.get("tenant_id")).toBe(`eq.${TENANT}`);
      expect(url.href.length).toBeLessThan(7000);
      expect(url.searchParams.get("conversation_id") ?? "").not.toContain(
        "conv-02000",
      );
    }
  });

  it.each([
    ["conv-01999", false],
    ['unquoted,("value")\\text /你好', true],
    ["a".repeat(7000), true],
  ] as const)(
    "pages small assignment sets and arbitrary text IDs without ID filters (case %#)",
    async (id, large) => {
      vi.spyOn(console, "warn").mockReturnValue();
      const reads: URL[] = [];
      const listed = await windowWithShortPages(reads, { id, large });

      expect(labelIdsByConversation(listed.conversations)).toEqual(
        new Map([[id, ["label-00002", "label-00000", "label-00001"]]]),
      );
      expect(reads.some((url) => url.searchParams.has("conversation_id"))).toBe(
        false,
      );
    },
  );

  it.each([1, 2])(
    "rejects the filtered window when assignment read %i returns no body",
    async (noBodyOnRead) => {
      vi.spyOn(console, "warn").mockReturnValue();
      await expect(
        windowWithShortPages([], { large: true, noBodyOnRead }),
      ).rejects.toMatchObject({ name: "SupportHubDbError" });
    },
  );

  it("rejects the entire window when a later assignment batch page is denied", async () => {
    vi.spyOn(console, "warn").mockReturnValue();

    await expect(
      windowWithShortPages([], { refuse: true, large: true }),
    ).rejects.toMatchObject({
      name: "SupportHubDbError",
      code: "42501",
      message: "support_conversation_labels.select: assignment read denied",
    });
  });

  it.each([
    ["labels", "support_labels"],
    ["macros", "support_macros"],
    ["savedViews", "support_saved_views"],
    ["agents", "support_agents"],
    ["teams", "support_teams"],
  ] as const)(
    "lists all %s once each for the active tenant when 1,100 were created at the same instant",
    async (list, table) => {
      const rows = upTo(1100, settingsRow);

      const foreignRows = upTo(5, (index) => ({
        ...settingsRow(index),
        tenant_id: OTHER_TENANT,
        id: `other-${pad(index)}`,
      }));

      const sessionClient = strictDataApi({
        [table]: [...rows, ...foreignRows],
      });

      const listed = await runWithSupportHubRequestContext(
        { tenantId: TENANT, sessionClient },
        async () => {
          const items = await supabaseSupportHubAdapter[list].list();

          return items.map(({ id }) => id);
        },
      );

      expect(listed).toEqual(rows.map(({ id }) => id));
    },
  );

  it.each(["labels", "conversations"] as const)(
    "%s keeps the database error code when a later page of labels is refused",
    async (resource) => {
      const answer = strictDataApiFetch(
        supportTables({
          support_conversations: [conversation(0)],
          support_labels: upTo(1100, label),
        }),
        undefined,
        foreignSupportTables(),
      );

      let reads = 0;

      const sessionClient = createFakeSupabaseClient(async (input, init) => {
        if (postgrestRequestUrl(input).pathname !== "/rest/v1/support_labels") {
          return await answer(input, init);
        }

        reads += 1;

        return reads === 2
          ? Response.json(
              {
                code: "42501",
                message: "permission denied for table support_labels",
                details: null,
                hint: null,
              },
              { status: 403 },
            )
          : await answer(input, init);
      });

      await expect(
        runWithSupportHubRequestContext(
          { tenantId: TENANT, sessionClient },
          async () => {
            await supabaseSupportHubAdapter[resource].list({});
          },
        ),
      ).rejects.toMatchObject({
        name: "SupportHubDbError",
        code: "42501",
        message:
          "support_labels.select: permission denied for table support_labels",
      });
      expect(reads).toBe(2);
    },
  );

  it("keeps every attachment and attachment status on a thread past the cap", async () => {
    const messages = upTo(1100, (index) => supportMessage(index));

    const attachments = messages.slice(0, 100).flatMap((message) =>
      Array.from({ length: 11 }, (_, file) => ({
        tenant_id: TENANT,
        id: `${message.id}-file-${pad(file)}`,
        message_id: message.id,
        filename: `f${file}.pdf`,
        content_type: "application/pdf",
        size_bytes: 1,
        url: null,
      })),
    );

    const inbound = messages.map((message) => ({
      tenant_id: TENANT,
      id: message.inbound_email_id,
      attachment_retrieval_status: "available",
      attachment_count: 2,
    }));

    const listed = await inTenant(
      {
        support_messages: messages,
        support_message_attachments: attachments,
        email_inbound_messages: inbound,
      },
      () => supabaseSupportHubAdapter.conversations.listMessages("conv-00000"),
    );

    expect(
      listed.map((message) => [
        message.id,
        message.attachments.map(({ id }) => id),
      ]),
    ).toEqual(
      messages.map(({ id }, index) => [
        id,
        index < 100 ? upTo(11, (file) => `${id}-file-${pad(file)}`) : [],
      ]),
    );
    expect(
      listed.filter(
        (message) =>
          message.inboundAttachmentStatus === "available" &&
          message.inboundAttachmentCount === 2,
      ),
    ).toHaveLength(1100);
  });

  it("returns two messages posted at the same instant once each across a page edge", async () => {
    const messages = upTo(1100, (index) => ({
      ...supportMessage(index),
      inbound_email_id: null,
    }));

    const [before, after] = messages.slice(99, 101);

    if (before && after) {
      after.posted_at = before.posted_at;
    }

    const listed = await inTenant({ support_messages: messages }, () =>
      supabaseSupportHubAdapter.conversations.listMessages("conv-00000"),
    );

    expect(listed.map((row) => row.id)).toEqual(messages.map((row) => row.id));
  });

  it("reports on 1,500 conversations with at most 20 message reads in flight", async () => {
    const messages = upTo(15, (index) => ({
      ...supportMessage(index, `conv-${pad(index * 100)}`),
      inbound_email_id: null,
    }));

    let inFlight = 0;
    let mostInFlight = 0;

    vi.stubGlobal(
      "fetch",
      strictDataApiFetch(
        supportTables({
          support_conversations: upTo(1500, conversation),
          support_messages: messages,
        }),
        async (table) => {
          if (table === "support_messages") {
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            await setImmediate();
            inFlight -= 1;
          }
        },
        foreignSupportTables(),
      ),
    );

    const response = await runWithSupportRouteServices(
      {
        readAuth: async () => ({
          userId: "auth-user-admin",
          email: "admin@example.test",
          tenantId: TENANT,
          role: "admin",
          assignment: {
            assignmentId: "00000000-0000-4000-8000-000000000001",
            tenantId: TENANT,
            userId: "auth-user-admin",
            membershipRole: "staff",
            staffRole: "development",
            isTenantAdmin: true,
            revision: "1",
          },
          memberships: membershipsForRole("admin", TENANT),
          profileId: "profile-admin",
          isAuthenticated: true,
        }),
        adapter: supabaseSupportHubAdapter,
      },
      () =>
        getSupportReports(
          new Request("https://admin.example.test/api/admin/support/reports", {
            headers: {
              cookie: "__Host-sb-127-auth-token=session",
              authorization: "Bearer fixture",
            },
          }),
        ),
    );

    expect(response.status).toBe(200);

    const report = z
      .object({
        conversations: z.array(z.object({ id: z.string() })),
        messages: z.array(z.object({ id: z.string() })),
      })
      .parse(await response.json());

    expect(report.conversations).toHaveLength(1500);
    expect(report.messages.map((row) => row.id)).toEqual(
      messages.map((row) => row.id),
    );
    expect(mostInFlight).toBeLessThanOrEqual(20);
  });

  it("collects a 20-conversation report batch with more messages than the argument stack limit", async () => {
    const conversationCount = 20;
    const messagesPerConversation = 10_000;

    const [sampleConversation] = await inTenant(
      { support_conversations: [conversation(0)] },
      () => supabaseSupportHubAdapter.conversations.list({}),
    );

    const [sampleMessage] = await inTenant(
      {
        support_messages: [{ ...supportMessage(0), inbound_email_id: null }],
      },
      () => supabaseSupportHubAdapter.conversations.listMessages("conv-00000"),
    );

    if (!sampleConversation || !sampleMessage) {
      throw new Error("Expected sample conversation and message fixtures");
    }

    const batchConversations = upTo(conversationCount, (index) => ({
      ...sampleConversation,
      id: `conv-${pad(index)}`,
    }));

    const batchMessages = Array.from(
      { length: messagesPerConversation },
      () => sampleMessage,
    );

    vi.spyOn(
      supabaseSupportHubAdapter.conversations,
      "listWindow",
    ).mockResolvedValueOnce({
      conversations: batchConversations,
      truncated: false,
      limit: 2000,
    });
    vi.spyOn(
      supabaseSupportHubAdapter.conversations,
      "listMessages",
    ).mockResolvedValue(batchMessages);

    const response = await runWithSupportRouteServices(
      {
        readAuth: async () => ({
          userId: "auth-user-admin",
          email: "admin@example.test",
          tenantId: TENANT,
          role: "admin",
          assignment: {
            assignmentId: "00000000-0000-4000-8000-000000000001",
            tenantId: TENANT,
            userId: "auth-user-admin",
            membershipRole: "staff",
            staffRole: "development",
            isTenantAdmin: true,
            revision: "1",
          },
          memberships: membershipsForRole("admin", TENANT),
          profileId: "profile-admin",
          isAuthenticated: true,
        }),
        adapter: supabaseSupportHubAdapter,
      },
      () =>
        getSupportReports(
          new Request("https://admin.example.test/api/admin/support/reports", {
            headers: {
              cookie: "__Host-sb-127-auth-token=session",
              authorization: "Bearer fixture",
            },
          }),
        ),
    );

    expect(response.status).toBe(200);

    const report = z
      .object({
        conversations: z.array(z.object({ id: z.string() })),
        messages: z.array(z.object({ id: z.string() })),
      })
      .parse(await response.json());

    expect(report.conversations).toHaveLength(conversationCount);
    expect(report.messages).toHaveLength(
      conversationCount * messagesPerConversation,
    );
  });
});

describe("ISM-37: Support tickets and contacts past the Data API row cap", () => {
  it("lists every ticket past 1,000 rows, newest first with ties by id", async () => {
    const tickets = upTo(1200, ticket);

    for (const [index, updatedAt] of [
      [3, "2026-03-01T00:00:00.000001+00:00"],
      [9, "2026-03-01T00:00:00.000002+00:00"],
      [7, "2026-03-01T00:00:00.000001+00:00"],
    ] as const) {
      tickets[index] = { ...ticket(index), updated_at: updatedAt };
    }

    const listed = await listSupportTickets(
      dataApi({ support_tickets: tickets }),
      TENANT,
    );

    expect(listed).toHaveLength(1200);
    expect(listed.slice(0, 4).map((row) => row.id)).toEqual([
      "T-00009",
      "T-00003",
      "T-00007",
      "T-01199",
    ]);
  });

  it("lists every ticket once when one is saved between two page reads", async () => {
    const tickets = upTo(1200, ticket);

    const listed = await listSupportTickets(
      dataApi({ support_tickets: tickets }, (_table, read) => {
        const [oldest] = tickets;

        if (read === 2 && oldest) {
          oldest.updated_at = "2027-01-01T00:00:00.000Z";
        }
      }),
      TENANT,
    );

    expect(listed.map((row) => row.id).toSorted()).toEqual(
      upTo(1200, (index) => `T-${pad(index)}`),
    );
  });

  it("lists every contact past 1,000 rows, those never seen first", async () => {
    const contacts = upTo(1200, (index) =>
      contact(
        index,
        index === 700
          ? null
          : new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
      ),
    );

    const listed = await listSupportContacts(
      dataApi({ support_contacts: contacts }),
      TENANT,
    );

    expect(listed).toHaveLength(1200);
    expect(listed.slice(0, 2).map((row) => row.id)).toEqual([
      "contact-00700",
      "contact-01199",
    ]);
  });

  it.each([
    ["conversations", getSupportConversations, 2000, false],
    ["conversations", getSupportConversations, 2001, true],
    ["reports", getSupportReports, 2000, false],
    ["reports", getSupportReports, 2001, true],
  ])(
    "the $0 route says whether the window was cut ($2 conversations)",
    async (name, GET, count, truncated) => {
      vi.spyOn(console, "warn").mockReturnValue();
      vi.spyOn(
        supabaseSupportHubAdapter.conversations,
        "listMessages",
      ).mockResolvedValue([]);

      vi.stubGlobal(
        "fetch",
        strictDataApiFetch(
          supportTables({ support_conversations: upTo(count, conversation) }),
          undefined,
          foreignSupportTables(),
        ),
      );

      const response = await runWithSupportRouteServices(
        {
          readAuth: async () => ({
            userId: "auth-user-admin",
            email: "admin@example.test",
            tenantId: TENANT,
            role: "admin",
            assignment: {
              assignmentId: "00000000-0000-4000-8000-000000000001",
              tenantId: TENANT,
              userId: "auth-user-admin",
              membershipRole: "staff",
              staffRole: "development",
              isTenantAdmin: true,
              revision: "1",
            },
            memberships: membershipsForRole("admin", TENANT),
            profileId: "profile-admin",
            isAuthenticated: true,
          }),
          adapter: supabaseSupportHubAdapter,
        },
        () =>
          GET(
            new Request(
              `https://admin.example.test/api/admin/support/${name}`,
              {
                headers: {
                  cookie: "__Host-sb-127-auth-token=session",
                  authorization: "Bearer fixture",
                },
              },
            ),
          ),
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        truncated,
        limit: 2000,
      });
    },
  );
});

describe("AL-1668: what a person took stays in their list past the 2,000 limit", () => {
  const ANNA = "auth-user-anna";
  const ANNAS_AGENT = "row-00001";
  const COLLEAGUE = "row-00002";

  const agents = [
    { ...settingsRow(1), user_id: ANNA, name: "Anna" },
    settingsRow(2),
  ];

  const listed = z.object({
    conversations: z.array(z.object({ id: z.string() })),
    restOfMine: z
      .array(
        z.object({
          id: z.string(),
          status: z.string(),
          snoozedUntil: z.string().nullable(),
          assignee: z.object({ id: z.string(), name: z.string() }),
          labels: z.array(z.object({ slug: z.string() })),
        }),
      )
      .optional(),
    truncated: z.boolean(),
  });

  const stored = (index: number, fields: Row = {}) => ({
    ...conversation(index),
    ...fields,
  });

  const hers = (index: number, fields: Row = {}) =>
    stored(index, { assignee_agent_id: ANNAS_AGENT, ...fields });

  const newer = (fields: Row = {}) =>
    upTo(2000, (index) => stored(index, fields));

  const isReadOfHers = (searchParams: URLSearchParams) =>
    searchParams.get("assignee_agent_id") === `eq.${ANNAS_AGENT}`;

  async function askAsAnna(
    tables: Record<string, Row[]>,
    {
      beforeRead,
      foreignTables,
      refuseHers = false,
      search = "",
    }: AnnasRequest = {},
  ) {
    const answer = strictDataApiFetch(
      supportTables({ support_agents: agents, ...tables }),
      beforeRead,
      { ...foreignSupportTables(), ...foreignTables },
    );

    const fetchRows: typeof fetch = async (input, init) =>
      refuseHers && isReadOfHers(postgrestRequestUrl(input).searchParams)
        ? Response.json(
            { code: "42501", message: "denied", details: null, hint: null },
            { status: 403 },
          )
        : await answer(input, init);

    vi.spyOn(console, "warn").mockReturnValue();
    vi.stubGlobal("fetch", fetchRows);

    return await runWithSupportRouteServices(
      {
        readAuth: async () => ({
          userId: ANNA,
          email: "anna@example.test",
          tenantId: TENANT,
          role: "staff",
          assignment: {
            assignmentId: "00000000-0000-4000-8000-000000000001",
            tenantId: TENANT,
            userId: ANNA,
            membershipRole: "staff",
            staffRole: "development",
            isTenantAdmin: false,
            revision: "1",
          },
          memberships: membershipsForRole("staff", TENANT),
          profileId: "profile-anna",
          isAuthenticated: true,
        }),
        adapter: supabaseSupportHubAdapter,
      },
      () =>
        getSupportConversations(
          new Request(
            `https://admin.example.test/api/admin/support/conversations${search}`,
            {
              headers: {
                cookie: "__Host-sb-127-auth-token=session",
                authorization: "Bearer fixture",
              },
            },
          ),
        ),
    );
  }

  async function listForAnna(...request: Parameters<typeof askAsAnna>) {
    const response = await askAsAnna(...request);
    expect(response.status).toBe(200);

    return listed.parse(await response.json());
  }

  const idsOf = (rows: { id: string }[] | undefined) =>
    rows?.map(({ id }) => id);

  it("adds everything unfinished that is hers, also snoozed and after its reminder, the last changed first", async () => {
    const list = await listForAnna(
      {
        support_conversations: [
          ...newer(),
          hers(2000, { status: "pending" }),
          hers(3000, { status: "resolved" }),
          hers(3001, {
            status: "snoozed",
            snoozed_until: "2099-01-04T09:00:00.000Z",
          }),
          hers(3002, {
            status: "snoozed",
            snoozed_until: "2026-01-04T09:00:00.000Z",
          }),
          hers(3003),
          stored(3004, { assignee_agent_id: COLLEAGUE }),
          stored(3005),
        ].toReversed(),
        support_labels: [label(0)],
        support_conversation_labels: [labelJoin(3002, 0)],
      },
      {
        foreignTables: {
          support_conversations: [
            hers(3006, { tenant_id: OTHER_TENANT, id: "another-tenants" }),
          ],
        },
      },
    );

    expect(list.truncated).toBe(true);
    expect(idsOf(list.conversations)).toEqual(
      upTo(2000, (index) => `conv-${pad(index)}`),
    );
    expect(list.restOfMine).toEqual([
      {
        id: "conv-02000",
        status: "pending",
        snoozedUntil: null,
        assignee: { id: ANNAS_AGENT, name: "Anna" },
        labels: [],
      },
      {
        id: "conv-03001",
        status: "snoozed",
        snoozedUntil: "2099-01-04T09:00:00.000Z",
        assignee: { id: ANNAS_AGENT, name: "Anna" },
        labels: [],
      },
      {
        id: "conv-03002",
        status: "snoozed",
        snoozedUntil: "2026-01-04T09:00:00.000Z",
        assignee: { id: ANNAS_AGENT, name: "Anna" },
        labels: [{ slug: "label-0" }],
      },
      {
        id: "conv-03003",
        status: "open",
        snoozedUntil: null,
        assignee: { id: ANNAS_AGENT, name: "Anna" },
        labels: [],
      },
    ]);
  });

  it("repeats none of hers that the list shows already", async () => {
    const [first, ...others] = newer();

    const list = await listForAnna({
      support_conversations: [
        { ...first, assignee_agent_id: ANNAS_AGENT },
        ...others,
        hers(3000),
      ],
    });

    expect(idsOf(list.conversations)).toContain("conv-00000");
    expect(idsOf(list.restOfMine)).toEqual(["conv-03000"]);
  });

  it("adds no rest to a list that is complete", async () => {
    const [first, ...others] = newer();

    const list = await listForAnna({
      support_conversations: [
        { ...first, assignee_agent_id: ANNAS_AGENT },
        ...others,
      ],
    });

    expect(list.truncated).toBe(false);
    expect(list).not.toHaveProperty("restOfMine");
  });

  it("gives an empty rest to somebody who is no agent", async () => {
    const list = await listForAnna({
      support_agents: [settingsRow(2)],
      support_conversations: [
        ...newer(),
        stored(3000, { assignee_agent_id: COLLEAGUE }),
        stored(3001),
      ],
    });

    expect(list.truncated).toBe(true);
    expect(list.restOfMine).toEqual([]);
  });

  it.each<{ filter: string; search: string; fields: Row }>([
    {
      filter: "inbox",
      search: "?inboxId=inbox-2",
      fields: { inbox_id: "inbox-2" },
    },
    {
      filter: "status",
      search: "?status=pending",
      fields: { status: "pending" },
    },
    { filter: "words", search: "?q=the+well", fields: { subject: "The well" } },
    { filter: "label", search: "?labels=label-0", fields: {} },
  ])(
    "narrows the rest of hers by $filter like the list",
    async ({ search, fields }) => {
      const list = await listForAnna(
        {
          support_conversations: [
            ...newer(fields),
            hers(3000, fields),
            hers(3001),
          ],
          support_labels: [label(0)],
          support_conversation_labels: [labelJoin(3000, 0)],
        },
        { search },
      );

      expect(idsOf(list.restOfMine)).toEqual(["conv-03000"]);
    },
  );

  it("adds nothing of hers to a colleague's list", async () => {
    const list = await listForAnna(
      {
        support_conversations: [
          ...newer({ assignee_agent_id: COLLEAGUE }),
          hers(3000),
          stored(3001, { assignee_agent_id: COLLEAGUE }),
        ],
      },
      { search: `?assigneeAgentId=${COLLEAGUE}` },
    );

    expect(list.truncated).toBe(true);
    expect(list.restOfMine).toEqual([]);
  });

  it("keeps the labels of hers when only the listed conversations' labels are read", async () => {
    let batches = 0;

    const list = await listForAnna(
      {
        support_conversations: [...newer(), hers(3000)],
        support_labels: [label(0)],
        support_conversation_labels: [
          labelJoin(3000, 0),
          ...upTo(10_000, (index) => labelJoin(10_000 + index, 0)),
        ],
      },
      {
        beforeRead: (table, _read, searchParams) => {
          if (table !== "support_conversation_labels") {
            return;
          }

          if (searchParams.has("conversation_id")) {
            batches += 1;
          } else {
            searchParams.set("limit", "500");
          }
        },
      },
    );

    expect(batches).toBeGreaterThan(0);
    expect(list.restOfMine).toMatchObject([
      { id: "conv-03000", labels: [{ slug: "label-0" }] },
    ]);
  });

  it("loses none of hers when one is finished between two pages", async () => {
    const finished = hers(3000);
    const unfinished = upTo(700, (index) => hers(3001 + index));

    const list = await listForAnna(
      { support_conversations: [...newer(), finished, ...unfinished] },
      {
        beforeRead: (_table, _read, searchParams) => {
          if (isReadOfHers(searchParams) && searchParams.has("id")) {
            finished.status = "resolved";
          }
        },
      },
    );

    expect(finished.status).toBe("resolved");
    expect(idsOf(list.restOfMine)).toEqual(
      upTo(701, (index) => `conv-${pad(3000 + index)}`),
    );
  });

  it("refuses the list instead of leaving hers out when they cannot be read", async () => {
    const response = await askAsAnna(
      { support_conversations: [...newer(), hers(3000)] },
      { refuseHers: true },
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "Forbidden." });
  });
});

interface AnnasRequest {
  beforeRead?: BeforeRead;
  foreignTables?: Record<string, Row[]>;
  refuseHers?: boolean;
  search?: string;
}
