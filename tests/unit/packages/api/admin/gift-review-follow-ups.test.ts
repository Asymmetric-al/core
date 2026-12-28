import { describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { listContributionNeedsAttention } from "../../../../../packages/api/src/admin/mission-control-tasks/store";

const TENANT = "tenant-1";

const STAFF_READABLE_COLUMNS = new Set([
  "id",
  "tenant_id",
  "donation_id",
  "status",
  "review_reason",
  "created_at",
  "updated_at",
  "fund_id",
  "missionary_id",
]);

const PAGING = new Set(["select", "order", "limit", "offset", "or"]);

function unreadableStagedColumns(params: URLSearchParams) {
  return [
    ...(params.get("select") ?? "").split(","),
    ...[...params.keys()].filter((key) => !PAGING.has(key)),
  ].filter((column) => !STAFF_READABLE_COLUMNS.has(column));
}

interface StagedRow {
  id: string;
  tenant_id: string;
  donation_id: string;
  status: string;
  review_reason: string | null;
  intake_format: string;
  fund_id: string | null;
  created_at: string;
  updated_at: string;
}

interface AttentionRow {
  id: string;
  issue_type: string;
  urgency?: string;
  summary: string;
  last_seen_at: string;
  contributionId?: string;
}

interface SortedRow {
  urgency: string;
  first_seen_at: string;
  last_seen_at: string;
}

type Comparison = (left: SortedRow, right: SortedRow) => number;

const ORDERS = new Map<string, Comparison>([
  ["urgency.asc", (left, right) => left.urgency.localeCompare(right.urgency)],
  [
    "last_seen_at.desc",
    (left, right) => right.last_seen_at.localeCompare(left.last_seen_at),
  ],
  [
    "first_seen_at.asc",
    (left, right) => left.first_seen_at.localeCompare(right.first_seen_at),
  ],
]);

function byRequestedOrder(order: string): Comparison {
  const comparisons = order.split(",").map((key) => {
    const comparison = ORDERS.get(key);

    if (!comparison) {
      throw new Error(`Unexpected order ${key}`);
    }

    return comparison;
  });

  return (left, right) =>
    comparisons
      .map((comparison) => comparison(left, right))
      .find((compared) => compared !== 0) ?? 0;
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
    fund_id: null,
    created_at: hour(1),
    updated_at: hour(2),
    ...row,
  };
}

function followUps(
  stagedRows: StagedRow[],
  attention: AttentionRow[] = [],
  failure: { staged?: string; gifts?: string } = {},
  afterStagedRead: () => void = () => {},
) {
  const writes: string[] = [];
  const reads: string[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const method = init?.method ?? "GET";

    if (method !== "GET") {
      writes.push(`${method} ${pathname}`);
    }

    if (pathname === "/rest/v1/mission_control_attention_items") {
      const kind = searchParams.get("issue_type") ?? "";

      return Response.json(
        attention
          .flatMap(({ contributionId, ...row }) => {
            const isAskedFor = kind.startsWith("not.in.")
              ? !kind.includes(row.issue_type)
              : kind === `eq.${row.issue_type}`;

            return isAskedFor
              ? [
                  {
                    task_id: null,
                    urgency: "high",
                    status: "open",
                    dedupe_key: row.id,
                    first_seen_at: row.last_seen_at,
                    details: contributionId ? { contributionId } : {},
                    ...row,
                  },
                ]
              : [];
          })
          .toSorted(byRequestedOrder(searchParams.get("order") ?? ""))
          .slice(0, Number(searchParams.get("limit") ?? "1000")),
      );
    }

    const equals = (column: string, value: string) =>
      searchParams.get(column) === `eq.${value}`;

    reads.push(pathname);

    if (pathname === "/rest/v1/donations") {
      if (failure.gifts) {
        return Response.json({ message: failure.gifts }, { status: 500 });
      }

      const ids = new Set(
        searchParams
          .get("id")
          ?.replaceAll(/^in\.\(|\)$/g, "")
          .split(","),
      );

      return Response.json(
        stagedRows.flatMap((row) =>
          ids.has(row.donation_id) &&
          equals("tenant_id", row.tenant_id) &&
          equals("intake_format", row.intake_format)
            ? [{ id: row.donation_id }]
            : [],
        ),
      );
    }

    if (pathname !== "/rest/v1/staged_gifts") {
      throw new Error(`Unexpected read ${pathname}`);
    }

    if (failure.staged) {
      return Response.json({ message: failure.staged }, { status: 500 });
    }

    const unreadable = unreadableStagedColumns(searchParams);

    if (unreadable.length > 0) {
      return Response.json(
        { message: `staff cannot read ${unreadable.join(", ")}` },
        { status: 403 },
      );
    }

    const offset = Number(searchParams.get("offset") ?? "0");

    const cursor =
      /^\(updated_at\.lt\."([^"]+)",and\(updated_at\.eq\."([^"]+)",id\.gt\.([^)]+)\)\)$/.exec(
        searchParams.get("or") ?? "",
      );

    if (searchParams.has("or") && !cursor) {
      return Response.json({ message: "unknown filter" }, { status: 400 });
    }

    const direction = searchParams.get("order")?.startsWith("updated_at.desc")
      ? -1
      : 1;

    const idDirection = searchParams.get("order")?.includes("id.desc") ? -1 : 1;

    const answer = Response.json(
      stagedRows
        .filter(
          (row) =>
            equals("tenant_id", row.tenant_id) &&
            equals("status", row.status) &&
            (searchParams.get("fund_id") !== "is.null" ||
              row.fund_id === null) &&
            (!cursor ||
              row.updated_at < String(cursor[1]) ||
              (row.updated_at === cursor[2] && row.id > String(cursor[3]))),
        )
        .toSorted(
          (left, right) =>
            direction * left.updated_at.localeCompare(right.updated_at) ||
            idDirection *
              (Number(left.id > right.id) - Number(left.id < right.id)),
        )
        .slice(offset, offset + Number(searchParams.get("limit") ?? "1000"))
        .map((row) => ({
          id: row.id,
          donation_id: row.donation_id,
          review_reason: row.review_reason,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })),
    );

    afterStagedRead();

    return answer;
  });

  return {
    writes,
    reads,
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
        destination: null,
        answers: [],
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

  it("newer gifts fill only the places that open tasks leave, newest first", async () => {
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
          id: "old-and-critical",
          issue_type: "payment_account_disconnected",
          urgency: "critical",
          summary: "Payment account disconnected",
          last_seen_at: hour(1),
        },
      ],
    ).read();

    expect(items).toHaveLength(100);
    expect(items[0]?.id).toBe("newest");
    expect(items.at(-1)?.id).toBe("old-and-critical");
    expect(
      items.filter((item) => item.issueType === "staged_gift_review"),
    ).toHaveLength(98);
  });

  it("names a receipt that waits for an answer in words, and opens its gift", async () => {
    const { items } = await followUps(
      [],
      [
        {
          id: "waiting",
          issue_type: "receipt_answer_missing",
          summary: "A receipt waits until you say what the donor received.",
          last_seen_at: hour(1),
          contributionId: "gift-waiting",
        },
      ],
    ).read();

    expect(items).toMatchObject([
      { issueLabel: "Receipt waiting", contributionId: "gift-waiting" },
    ]);
  });

  it("lists the oldest hundred waiting receipts, and they push out no money work", async () => {
    const { items } = await followUps(
      [staged("review", { updated_at: hour(1) })],
      [
        ...Array.from({ length: 120 }, (_, index) => ({
          id: `receipt${String(index).padStart(3, "0")}`,
          issue_type: "receipt_answer_missing",
          summary: "A receipt waits until you say what the donor received.",
          last_seen_at: `2026-12-22T09:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
          contributionId: `gift-receipt${index}`,
        })),
        {
          id: "dispute",
          issue_type: "payment_dispute",
          urgency: "critical",
          summary: "Payment dispute",
          last_seen_at: hour(1),
        },
      ],
    ).read();

    const ids = items.map((item) => item.id);

    expect(ids).toHaveLength(102);
    expect(ids).toContain("dispute");
    expect(ids).toContain("staged:review");
    expect(ids).toContain("receipt000");
    expect(ids).toContain("receipt099");
    expect(ids).not.toContain("receipt100");
  });

  it("a hundred open tasks all stay when gifts also wait", async () => {
    const { items } = await followUps(
      [staged("waiting", { updated_at: hour(9) })],
      Array.from({ length: 100 }, (_, index) => ({
        id: `task${index}`,
        issue_type: "payment_dispute",
        summary: "Payment dispute",
        last_seen_at: hour(1),
      })),
    ).read();

    expect(items).toHaveLength(100);
    expect(items.every((item) => item.issueType === "payment_dispute")).toBe(
      true,
    );
  });

  it("keeps an older urgent follow-up ahead of a hundred newer, less urgent ones (FR-191)", async () => {
    const newer = (urgency: string) =>
      Array.from({ length: 60 }, (_, index) => ({
        id: `${urgency}${index}`,
        issue_type: "receipt_failed",
        urgency,
        summary: "Receipt bounced",
        last_seen_at: hour(9),
      }));

    const { items, groups } = await followUps(
      [staged("waiting", { updated_at: hour(9) })],
      [
        ...newer("normal"),
        ...newer("high"),
        {
          id: "old-and-critical",
          issue_type: "payment_account_disconnected",
          urgency: "critical",
          summary: "Payment account disconnected",
          last_seen_at: hour(1),
        },
      ],
    ).read();

    expect(items).toHaveLength(100);
    expect(groups.map((group) => [group.key, group.count])).toEqual([
      ["critical:payment_account_disconnected", 1],
      ["high:receipt_failed", 60],
      ["normal:receipt_failed", 39],
    ]);
  });

  describe("says when more is open than it lists", () => {
    const rows = (count: number, issue_type: string) =>
      Array.from({ length: count }, (_, index) => ({
        id: `${issue_type}${String(index).padStart(3, "0")}`,
        issue_type,
        summary: "Open",
        last_seen_at: hour(1),
      }));

    const gifts = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        staged(`s${String(index).padStart(3, "0")}`),
      );

    it.each([
      ["nothing is open", [], [], 0, false],
      [
        "a hundred tasks are open",
        [],
        rows(100, "payment_dispute"),
        100,
        false,
      ],
      [
        "a hundred and one tasks are open",
        [],
        rows(101, "payment_dispute"),
        100,
        true,
      ],
      [
        "a hundred receipts wait beside a hundred tasks",
        [],
        [
          ...rows(100, "payment_dispute"),
          ...rows(100, "receipt_answer_missing"),
        ],
        200,
        false,
      ],
      [
        "a hundred and one receipts wait",
        [],
        rows(101, "receipt_answer_missing"),
        100,
        true,
      ],
      ["a hundred gifts wait", gifts(100), [], 100, false],
      ["a hundred and one gifts wait", gifts(101), [], 100, true],
      [
        "a gift finds no place left",
        gifts(1),
        rows(100, "payment_dispute"),
        100,
        true,
      ],
      [
        "the gifts fill the last places",
        gifts(40),
        rows(60, "payment_dispute"),
        100,
        false,
      ],
    ])("%s", async (_, stagedRows, attention, listed, hasMore) => {
      const answer = await followUps(stagedRows, attention).read();

      expect(answer.items).toHaveLength(listed);
      expect(answer.hasMore).toBe(hasMore);
    });

    it("does not count a gift that an open item already names", async () => {
      const answer = await followUps(
        [staged("a")],
        rows(100, "payment_dispute").map((row) => ({
          ...row,
          contributionId: "gift-a",
        })),
      ).read();

      expect(answer.items).toHaveLength(100);
      expect(answer.hasMore).toBe(false);
    });
  });

  it("a gift changed in the same moment as the last row of a page is on the next page", async () => {
    const { items } = await followUps([
      ...Array.from({ length: 100 }, (_, index) =>
        staged(`a${String(index).padStart(3, "0")}`, {
          intake_format: "legacy_header",
        }),
      ),
      staged("b-waiting"),
    ]).read();

    expect(items.map((item) => item.id)).toEqual(["staged:b-waiting"]);
  });

  it("keeps microsecond precision and offset across the second page when two gifts share updated_at to the microsecond (AL-2671 FR-144)", async () => {
    const sameMicrosecond = "2026-12-22T02:00:00.123456+00:00";
    const earlierMicrosecond = "2026-12-22T02:00:00.123455+00:00";

    const { items } = await followUps([
      ...Array.from({ length: 98 }, (_, index) =>
        staged(`00-newer-${String(index).padStart(3, "0")}`, {
          intake_format: "legacy_header",
          updated_at: "2026-12-22T02:00:00.123457+00:00",
        }),
      ),
      staged("10-page1-same-us", { updated_at: sameMicrosecond }),
      staged("20-boundary-legacy", {
        intake_format: "legacy_header",
        updated_at: sameMicrosecond,
      }),
      staged("30-page2-same-us", { updated_at: sameMicrosecond }),
      staged("40-page2-earlier-us", { updated_at: earlierMicrosecond }),
    ]).read();

    expect(items.map((item) => item.id)).toEqual([
      "staged:10-page1-same-us",
      "staged:30-page2-same-us",
      "staged:40-page2-earlier-us",
    ]);
  });

  it("a hundred newer gifts in the older format do not hide one that waits", async () => {
    const { items } = await followUps([
      ...Array.from({ length: 100 }, (_, index) =>
        staged(`older${index}`, {
          intake_format: "legacy_header",
          updated_at: hour(9),
        }),
      ),
      staged("waiting"),
    ]).read();

    expect(items.map((item) => item.id)).toEqual(["staged:waiting"]);
  });

  it("a gift posted between two pages hides no other gift that waits", async () => {
    const rows = [
      ...Array.from({ length: 100 }, (_, index) =>
        staged(`older${index}`, {
          intake_format: "legacy_header",
          updated_at: hour(9),
        }),
      ),
      staged("waiting"),
      staged("waiting-too"),
    ];

    const { items } = await followUps(rows, [], {}, () => {
      const first = rows.find((row) => row.id === "older0");

      if (first) {
        first.status = "posted";
      }
    }).read();

    expect(items.map((item) => item.id)).toEqual([
      "staged:waiting",
      "staged:waiting-too",
    ]);
  });

  it("when more than a hundred gifts wait, the most recent hundred are listed", async () => {
    const { items } = await followUps([
      ...Array.from({ length: 100 }, (_, index) =>
        staged(`recent${index}`, { updated_at: hour(5) }),
      ),
      staged("newest", { updated_at: hour(9) }),
      staged("oldest", { updated_at: hour(1) }),
    ]).read();

    const ids = items.map((item) => item.id);

    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe("staged:newest");
    expect(ids).not.toContain("staged:oldest");
  });

  it("older gifts that name a fund cost no further read", async () => {
    const queue = followUps([
      ...Array.from({ length: 300 }, (_, index) =>
        staged(`older${index}`, {
          intake_format: "legacy_header",
          fund_id: "fund-1",
          updated_at: hour(9),
        }),
      ),
      staged("waiting"),
    ]);

    expect((await queue.read()).items.map((item) => item.id)).toEqual([
      "staged:waiting",
    ]);
    expect(queue.reads).toEqual([
      "/rest/v1/staged_gifts",
      "/rest/v1/donations",
    ]);
  });

  it("nothing waiting needs one read of the staged gifts", async () => {
    const queue = followUps([]);

    expect((await queue.read()).items).toEqual([]);
    expect(queue.reads).toEqual(["/rest/v1/staged_gifts"]);
  });

  it.each(["staged", "gifts"])(
    "a failed read of %s is an error, never an empty queue",
    async (read) => {
      await expect(
        followUps([staged("a")], [], { [read]: "timeout" }).read(),
      ).rejects.toThrow("timeout");
    },
  );
});
