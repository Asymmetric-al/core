import { describe, expect, it } from "vitest";

import { loadDonorReceiptFiles } from "../../../../../packages/api/src/receipt-files/donor-file-states";
import { receiptFileRenderingOn } from "../../../../../packages/api/src/receipt-files/render-job";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER_TENANT = "00000000-0000-4000-8000-00000000000b";
const DONOR = "00000000-0000-4000-8000-0000000000a3";
const OTHER_DONOR = "00000000-0000-4000-8000-0000000000b3";

type Row = Record<string, unknown>;

const gift = (n: number) =>
  `00000000-0000-4000-8000-${String(200000 + n).padStart(12, "0")}`;
const factsId = (n: number, version = 1) =>
  `00000000-0000-4000-8000-${String(300000 + n * 10 + version).padStart(12, "0")}`;

function facts(
  n: number,
  input: { version?: number; donorId?: string; tenantId?: string } = {},
): Row {
  const version = input.version ?? 1;
  return {
    id: factsId(n, version),
    tenant_id: input.tenantId ?? TENANT,
    posted_gift_id: gift(n),
    facts_version: version,
    receipt_number: 1000 + n,
    donor_id: input.donorId ?? DONOR,
  };
}

function file(
  n: number,
  input: {
    version?: number;
    status: "pending" | "rendering" | "ready";
    reason?: string;
    template?: number;
    tenantId?: string;
  },
): Row {
  return {
    tenant_id: input.tenantId ?? TENANT,
    facts_id: factsId(n, input.version ?? 1),
    template_version: input.template ?? 1,
    status: input.status,
    pending_reason:
      input.status === "pending" ? (input.reason ?? "awaiting_render") : null,
  };
}

function fakeClient(tables: Record<string, Row[]>) {
  const reads: Array<{
    table: string;
    filters: Record<string, unknown>;
    lists: Record<string, unknown[]>;
  }> = [];
  return {
    reads,
    rpc() {
      throw new Error("no function may be called");
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      const lists: Record<string, unknown[]> = {};
      reads.push({ table, filters, lists });
      let rows = [...(tables[table] ?? [])];
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          rows = rows.filter((row) => row[column] === value);
          return builder;
        },
        in: (column: string, values: unknown[]) => {
          lists[column] = values;
          rows = rows.filter((row) => values.includes(row[column]));
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return builder;
    },
  };
}

async function load(
  tables: Record<string, Row[]>,
  postedGiftIds: string[],
  renderingOn: boolean,
) {
  const client = fakeClient(tables);
  const files = await loadDonorReceiptFiles(client as never, {
    tenantId: TENANT,
    donorId: DONOR,
    postedGiftIds,
    renderingOn,
  });
  return { files, client };
}

describe("AL-2681 P4b the donor's stored receipt files for the giving history", () => {
  it("reads nothing for no gifts", async () => {
    const { files, client } = await load({}, [], true);
    expect(files.size).toBe(0);
    expect(client.reads).toEqual([]);
  });

  it("offers a ready file at the donor route, whether or not rendering is on", async () => {
    for (const renderingOn of [true, false]) {
      const { files } = await load(
        {
          gift_receipt_facts: [facts(1)],
          gift_receipt_files: [file(1, { status: "ready" })],
        },
        [gift(1)],
        renderingOn,
      );
      expect(files.get(gift(1))).toEqual({
        state: "ready",
        url: `/api/donor/receipt-files/${gift(1)}`,
      });
    }
  });

  it("(rule 2) while rendering is on, shows 'not ready' only for a file being made: waiting, rendering, or with no row yet", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [1, 2, 3, 4, 5, 6].map((n) => facts(n)),
        gift_receipt_files: [
          file(1, { status: "pending", reason: "awaiting_render" }),
          file(2, { status: "rendering" }),
          file(4, { status: "pending", reason: "renderer_not_configured" }),
          file(5, { status: "pending", reason: "render_failed" }),
          file(6, { status: "pending", reason: "template_unknown" }),
        ],
      },
      [1, 2, 3, 4, 5, 6].map(gift),
      true,
    );
    expect(Object.fromEntries(files)).toEqual({
      [gift(1)]: { state: "pending" },
      [gift(2)]: { state: "pending" },
      [gift(3)]: { state: "pending" },
    });
  });

  it("(rule 2) while rendering is off, the donor sees nothing new: only a ready file is offered", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [1, 2, 3, 4, 5, 6, 7].map((n) => facts(n)),
        gift_receipt_files: [
          file(1, { status: "pending", reason: "awaiting_render" }),
          file(2, { status: "rendering" }),
          file(4, { status: "pending", reason: "renderer_not_configured" }),
          file(5, { status: "pending", reason: "render_failed" }),
          file(6, { status: "pending", reason: "template_unknown" }),
          file(7, { status: "ready" }),
        ],
      },
      [1, 2, 3, 4, 5, 6, 7].map(gift),
      false,
    );
    expect([...files.keys()]).toEqual([gift(7)]);
  });

  it("(rule 1) takes each gift's current facts version first: a ready v1 under a v2 being made is not offered", async () => {
    for (const renderingOn of [true, false]) {
      const { files } = await load(
        {
          gift_receipt_facts: [facts(1), facts(1, { version: 2 })],
          gift_receipt_files: [
            file(1, { status: "ready" }),
            file(1, { version: 2, status: "pending" }),
          ],
        },
        [gift(1)],
        renderingOn,
      );
      expect(files.get(gift(1))).toEqual(
        renderingOn ? { state: "pending" } : undefined,
      );
    }
  });

  it("(rule 1) then asks whose the current version is: a gift whose current version is another donor's offers nothing, even when an earlier one was this donor's", async () => {
    const { files, client } = await load(
      {
        gift_receipt_facts: [
          facts(1),
          facts(1, { version: 2, donorId: OTHER_DONOR }),
        ],
        gift_receipt_files: [
          file(1, { status: "ready" }),
          file(1, { version: 2, status: "ready" }),
        ],
      },
      [gift(1)],
      true,
    );
    expect(files.size).toBe(0);
    for (const read of client.reads.filter(
      (entry) => entry.table === "gift_receipt_files",
    )) {
      expect(read.lists.facts_id ?? []).not.toContain(factsId(1, 1));
      expect(read.lists.facts_id ?? []).not.toContain(factsId(1, 2));
    }
  });

  it("reads another organization's rows never: every read is by the organization", async () => {
    const { files, client } = await load(
      {
        gift_receipt_facts: [facts(1, { tenantId: OTHER_TENANT })],
        gift_receipt_files: [
          file(1, { status: "ready", tenantId: OTHER_TENANT }),
        ],
      },
      [gift(1)],
      true,
    );
    expect(files.size).toBe(0);
    for (const read of client.reads) {
      expect(read.filters.tenant_id, read.table).toBe(TENANT);
    }
  });

  it("serves the latest template version of the current facts", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [facts(1)],
        gift_receipt_files: [
          file(1, { status: "ready", template: 1 }),
          file(1, { status: "pending", template: 2 }),
        ],
      },
      [gift(1)],
      true,
    );
    expect(files.get(gift(1))).toEqual({ state: "pending" });
  });

  it("reads only the facts and file tables, in lists of at most 100 ids, with no function", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => gift(index + 1));
    const { files, client } = await load(
      {
        gift_receipt_facts: ids.map((_, index) => facts(index + 1)),
        gift_receipt_files: ids.map((_, index) =>
          file(index + 1, { status: "ready" }),
        ),
      },
      [...ids, ids[0]!],
      true,
    );
    expect(files.size).toBe(250);
    expect([...new Set(client.reads.map((read) => read.table))].sort()).toEqual(
      ["gift_receipt_facts", "gift_receipt_files"],
    );
    for (const read of client.reads) {
      const list = Object.values(read.lists)[0] ?? [];
      expect(list.length).toBeGreaterThan(0);
      expect(list.length).toBeLessThanOrEqual(100);
    }
  });
});

describe("AL-2681 P4b whether receipt-file rendering is on", () => {
  it("with the switch on, is on only with a configured renderer in production mode", () => {
    const env = { RECEIPT_FILE_RENDERING_ENABLED: "true" };
    expect(
      receiptFileRenderingOn({
        env,
        runtime: { configured: false, mode: "production" },
      }),
    ).toBe(false);
    expect(
      receiptFileRenderingOn({
        env,
        runtime: { configured: true, mode: "test" },
      }),
    ).toBe(false);
    expect(
      receiptFileRenderingOn({
        env,
        runtime: { configured: true, mode: null },
      }),
    ).toBe(false);
    expect(
      receiptFileRenderingOn({
        env,
        runtime: { configured: true, mode: "production" },
      }),
    ).toBe(true);
  });
});
