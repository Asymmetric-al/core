import { describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { listContributionNeedsAttention } from "../../../../../packages/api/src/admin/mission-control-tasks/store";

const TENANT = "tenant-1";

interface StagedRow {
  id: string;
  tenant_id: string;
  donation_id: string;
  status: string;
  review_reason: string | null;
  intake_format: string;
  created_at: string;
  updated_at: string;
}

interface AttentionRow {
  id: string;
  issue_type: string;
  summary: string;
  last_seen_at: string;
  contributionId?: string;
}

const hour = (value: number) =>
  `2026-12-22T${String(value).padStart(2, "0")}:00:00.000Z`;

function staged(id: string, row: Partial<StagedRow> = {}): StagedRow {
  return {
    id,
    tenant_id: TENANT,
    donation_id: `gift-${id}`,
    status: "needs_review",
    review_reason: "awaiting_review",
    intake_format: "line_based",
    created_at: hour(1),
    updated_at: hour(2),
    ...row,
  };
}

function followUps(
  stagedRows: StagedRow[],
  attention: AttentionRow[] = [],
  stagedFailure?: string,
) {
  const writes: string[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const method = init?.method ?? "GET";

    if (method !== "GET") {
      writes.push(`${method} ${pathname}`);
    }

    if (pathname === "/rest/v1/mission_control_attention_items") {
      return Response.json(
        attention.map(({ contributionId, ...row }) => ({
          task_id: null,
          urgency: "high",
          status: "open",
          dedupe_key: row.id,
          first_seen_at: row.last_seen_at,
          details: contributionId ? { contributionId } : {},
          ...row,
        })),
      );
    }

    if (pathname !== "/rest/v1/staged_gifts") {
      throw new Error(`Unexpected read ${pathname}`);
    }

    if (stagedFailure) {
      return Response.json({ message: stagedFailure }, { status: 500 });
    }

    const equals = (column: string, value: string) => {
      const filter = searchParams.get(column);

      return filter === null || filter === `eq.${value}`;
    };

    const intake = [...searchParams.entries()].find(([column]) =>
      column.endsWith(".intake_format"),
    )?.[1];

    return Response.json(
      stagedRows
        .filter(
          (row) =>
            equals("tenant_id", row.tenant_id) &&
            equals("status", row.status) &&
            (intake === undefined || intake === `eq.${row.intake_format}`),
        )
        .sort((left, right) => right.updated_at.localeCompare(left.updated_at))
        .slice(0, Number(searchParams.get("limit") ?? "1000"))
        .map((row) => ({
          id: row.id,
          donation_id: row.donation_id,
          review_reason: row.review_reason,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })),
    );
  });

  return {
    writes,
    read: () =>
      listContributionNeedsAttention({
        sessionClient: client,
        tenantId: TENANT,
      }),
  };
}

describe("a gift that waits for review is a follow-up (FR-68)", () => {
  it("appears once, links to its gift, and writes nothing", async () => {
    const queue = followUps([staged("a")]);
    const { items, groups } = await queue.read();

    expect(items).toEqual([
      {
        id: "staged:a",
        taskId: null,
        issueType: "staged_gift_review",
        issueLabel: "Staged gift review",
        urgency: "normal",
        status: "open",
        summary: "Waiting for a finance review",
        contributionId: "gift-a",
        donorId: null,
        firstSeenAt: hour(1),
        lastSeenAt: hour(2),
      },
    ]);
    expect(groups.map((group) => [group.key, group.count])).toEqual([
      ["normal:staged_gift_review", 1],
    ]);
    expect(queue.writes).toEqual([]);
  });

  it.each(["received", "ready_to_post", "posted", "refunded", "voided"])(
    "a %s gift is not one, so it leaves the list by itself",
    async (status) => {
      expect((await followUps([staged("a", { status })]).read()).items).toEqual(
        [],
      );
    },
  );

  it("is not listed twice when an open item already names the gift", async () => {
    const { items } = await followUps(
      [staged("a"), staged("b")],
      [
        {
          id: "attention-1",
          issue_type: "payment_dispute",
          summary: "Payment dispute",
          last_seen_at: hour(5),
          contributionId: "gift-a",
        },
      ],
    ).read();

    expect(items.map((item) => item.id)).toEqual(["attention-1", "staged:b"]);
  });

  it("names no donor and no amount, whatever a staff note says", async () => {
    const { items } = await followUps([
      staged("a", { review_reason: "Ask Ada Giver about her $500.00" }),
      staged("b", { review_reason: "ada@example.invalid" }),
      staged("c", { review_reason: null }),
      staged("d", { review_reason: "held" }),
    ]).read();

    expect(items.map((item) => item.summary)).toEqual([
      "Needs a review",
      "Needs a review",
      "Needs a review",
      "Held for a check",
    ]);
    expect(JSON.stringify(items)).not.toMatch(/Ada|ada@|500/);
  });

  it("another organization's gift and a gift in the older format are not listed", async () => {
    const { items } = await followUps([
      staged("other", { tenant_id: "tenant-2" }),
      staged("older", { intake_format: "legacy_header" }),
    ]).read();

    expect(items).toEqual([]);
  });

  it("the merged list is newest first and stops at 100", async () => {
    const { items } = await followUps(
      Array.from({ length: 100 }, (_, index) =>
        staged(`s${index}`, { updated_at: hour(3) }),
      ),
      [
        {
          id: "newest",
          issue_type: "receipt_failed",
          summary: "Receipt bounced",
          last_seen_at: hour(9),
        },
        {
          id: "oldest",
          issue_type: "receipt_failed",
          summary: "Receipt bounced",
          last_seen_at: hour(1),
        },
      ],
    ).read();

    expect(items).toHaveLength(100);
    expect(items[0]?.id).toBe("newest");
    expect(items.map((item) => item.id)).not.toContain("oldest");
  });

  it("a read that fails is an error, never an empty queue", async () => {
    await expect(followUps([], [], "timeout").read()).rejects.toThrow(
      "timeout",
    );
  });
});
