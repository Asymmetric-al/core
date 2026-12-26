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
  params: URLSearchParams,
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

    const combined = [...(foreignTables[table] ?? []), ...rows];

    const client = strictTableClient(
      { [table]: read % 2 === 0 ? combined.toReversed() : combined },
      { cap: caps[table] ?? MAX_ROWS },
    );

    const query = client.from(table).select(searchParams.get("select") ?? "*");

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

    const { data, error } = await query;

    return Response.json(error ?? data, { status: error ? 400 : 200 });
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

  it("keeps the database error code when a later page of labels is refused", async () => {
    const answer = strictDataApiFetch({
      support_labels: [
        ...upTo(1100, label),
        { ...label(0), tenant_id: OTHER_TENANT, id: "other-label-00000" },
      ],
    });

    let reads = 0;

    const sessionClient = createFakeSupabaseClient(async (input, init) => {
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
      runWithSupportHubRequestContext({ tenantId: TENANT, sessionClient }, () =>
        supabaseSupportHubAdapter.labels.list(),
      ),
    ).rejects.toMatchObject({
      name: "SupportHubDbError",
      code: "42501",
      message:
        "support_labels.select: permission denied for table support_labels",
    });
    expect(reads).toBe(2);
  });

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
        (message) => message.inboundAttachmentStatus === "available",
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
