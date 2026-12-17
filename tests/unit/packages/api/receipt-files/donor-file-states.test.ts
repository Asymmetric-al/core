import {
  portalClient,
  fixtureReceiptProjection,
} from "../donor-portal/portal-admin-fake";
import { assert, describe, expect, it, test } from "vitest";

import {
  donorReceiptFileProjectionsArgs,
  loadDonorReceiptFiles,
} from "../../../../../packages/api/src/receipt-files/donor-file-states";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER_TENANT = "00000000-0000-4000-8000-00000000000b";
const DONOR = "00000000-0000-4000-8000-0000000000a3";
const NOW = new Date("2026-12-06T12:00:00.000Z");

const minutesBefore = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

const OTHER_DONOR = "00000000-0000-4000-8000-0000000000b3";

type Row = {
  file_state?: "not_due" | "unavailable";
  id?: string;
  tenant_id?: string;
  posted_gift_id?: string;
  donor_id?: string;
  receipt_number?: number;
  facts_version?: number;
  facts_id?: string;
  template_version?: number;
  status?: string;
  claimed_at?: string | null;
  pending_reason?: string | null;
  receipt_file_reissue_pending?: boolean | string;
};

const gift = (n: number) =>
  `00000000-0000-4000-8000-${String(200_000 + n).padStart(12, "0")}`;

const factsId = (n: number, version = 1) =>
  `00000000-0000-4000-8000-${String(300_000 + n * 10 + version).padStart(12, "0")}`;

function facts(
  n: number,
  input: {
    version?: number;
    donorId?: string;
    tenantId?: string;
    fileState?: "not_due" | "unavailable";
  } = {},
) {
  const version = input.version ?? 1;

  return {
    id: factsId(n, version),
    file_state: input.fileState,
    tenant_id: input.tenantId ?? TENANT,
    posted_gift_id: gift(n),
    facts_version: version,
    receipt_number: 1000 + n,
    donor_id: input.donorId ?? DONOR,
  };
}

function defaultClaimTime(status: string) {
  return status === "rendering" ? minutesBefore(2) : null;
}

function file(
  n: number,
  input: {
    version?: number;
    status: "pending" | "rendering" | "ready";
    reason?: string;
    template?: number;
    tenantId?: string;
    claimedAt?: string | null;
  },
) {
  return {
    tenant_id: input.tenantId ?? TENANT,
    receipt_file_reissue_pending: false,
    facts_id: factsId(n, input.version ?? 1),
    template_version: input.template ?? ((input.version ?? 1) > 1 ? 2 : 1),
    status: input.status,
    pending_reason:
      input.status === "pending" ? (input.reason ?? "awaiting_render") : null,
    claimed_at:
      input.claimedAt === undefined
        ? defaultClaimTime(input.status)
        : input.claimedAt,
  };
}

function fakeClient(tables: Record<string, Row[]>) {
  const calls: { fn: string; ids: string[] }[] = [];
  const flight = { open: 0, most: 0 };

  return {
    calls,
    flight,
    from() {
      throw new Error("no direct table read may be called");
    },
    rpc(fn: string, args: { p_posted_gift_ids?: string[] }) {
      if (fn !== "donor_own_receipt_file_projections") {
        throw new Error(`unexpected rpc: ${fn}`);
      }

      const requested = args.p_posted_gift_ids ?? [];
      calls.push({ fn, ids: requested });
      flight.open += 1;
      flight.most = Math.max(flight.most, flight.open);
      const idSet = new Set(requested);
      const latestFacts = new Map<string, Row>();

      for (const row of tables.gift_receipt_facts ?? []) {
        if (row.tenant_id !== TENANT) {
          continue;
        }

        const gId = String(row.posted_gift_id);

        if (!idSet.has(gId)) {
          continue;
        }

        const seen = latestFacts.get(gId);

        if (!seen || Number(row.facts_version) > Number(seen.facts_version)) {
          latestFacts.set(gId, row);
        }
      }

      const ownFactsById = new Map<string, Row>();

      for (const fact of latestFacts.values()) {
        if (fact.donor_id === DONOR) {
          ownFactsById.set(String(fact.id), fact);
        }
      }

      const answer: {
        posted_gift_id?: string;
        file_state: string;
        pending_reason: string | null;
        facts_id: string | null | undefined;
        facts_version: number | null | undefined;
        template_version: number | null | undefined;
        file_status: string | null | undefined;
        claimed_at: string | null;
        receipt_file_reissue_pending: boolean | string;
      }[] = [];

      for (const [fId, fact] of ownFactsById) {
        if (
          fact.file_state === "not_due" ||
          fact.file_state === "unavailable"
        ) {
          answer.push({
            posted_gift_id: fact.posted_gift_id,
            file_state: fact.file_state,
            pending_reason: null,
            facts_id: null,
            facts_version: null,
            template_version: null,
            file_status: null,
            claimed_at: null,
            receipt_file_reissue_pending: false,
          });
          continue;
        }

        const {
          file: fileRow,
          template,
          fileState,
          reason,
        } = fixtureReceiptProjection(
          tables.gift_receipt_files ?? [],
          TENANT,
          fId,
          fact.facts_version,
        );

        answer.push({
          posted_gift_id: fact.posted_gift_id,
          file_state: fileState,
          pending_reason: fileState === "ready" ? null : reason,
          facts_id: fact.id,
          facts_version: fact.facts_version,
          template_version: template,
          file_status: fileRow ? fileRow.status : null,
          claimed_at: fileRow?.claimed_at ?? null,
          receipt_file_reissue_pending:
            fileRow?.receipt_file_reissue_pending ?? false,
        });
      }

      return new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      }).then(() => {
        flight.open -= 1;

        return { data: answer, error: null };
      });
    },
  };
}

async function load(tables: Record<string, Row[]>, postedGiftIds: string[]) {
  const client = fakeClient(tables);

  const files = await loadDonorReceiptFiles(
    portalClient(
      (name, args) => client.rpc(name, args),
      () => client.from(),
    ),
    {
      tenantId: TENANT,
      donorId: DONOR,
      postedGiftIds,
      now: NOW,
    },
  );

  return { files, client };
}

describe("AL-2681 RC1-7 the donor's stored receipt files for the giving history", () => {
  it("builds the exact named argument object for donor_own_receipt_file_projections", () => {
    expect(donorReceiptFileProjectionsArgs([gift(1), gift(2)])).toEqual({
      p_posted_gift_ids: [gift(1), gift(2)],
    });
  });

  it("reads nothing for no gifts", async () => {
    const { files, client } = await load({}, []);
    expect(files.size).toBe(0);
    expect(client.calls).toEqual([]);
  });

  it("offers a ready file at the donor route", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [facts(1)],
        gift_receipt_files: [file(1, { status: "ready" })],
      },
      [gift(1)],
    );

    expect(files.get(gift(1))).toEqual({
      state: "ready",
      url: `/api/donor/receipt-files/${gift(1)}`,
    });
  });

  it("(D-18 AL-2681: maps all five donor portal receipt states) distinguishes ready, pending, reissuing, unavailable, and not_due", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [
          facts(1),
          facts(2),
          facts(3),
          facts(4),
          facts(5),
          facts(6, { fileState: "not_due" }),
          facts(7, { fileState: "unavailable" }),
        ],
        gift_receipt_files: [
          file(1, { status: "ready" }),
          file(2, { status: "pending", reason: "awaiting_render" }),
          file(3, { status: "rendering", claimedAt: minutesBefore(2) }),
          {
            ...file(4, { status: "ready" }),
            receipt_file_reissue_pending: true,
          },
          file(5, { status: "pending", reason: "render_failed" }),
        ],
      },
      [1, 2, 3, 4, 5, 6, 7].map(gift),
    );

    expect(Object.fromEntries(files)).toEqual({
      [gift(1)]: { state: "ready", url: `/api/donor/receipt-files/${gift(1)}` },
      [gift(2)]: { state: "pending" },
      [gift(3)]: { state: "pending" },
      [gift(4)]: { state: "reissuing" },
      [gift(5)]: { state: "unavailable" },
      [gift(6)]: { state: "not_due" },
      [gift(7)]: { state: "unavailable" },
    });
  });

  it("keeps live, lapsed, unclaimed and missing files pending and distinguishes held files", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) =>
          facts(n),
        ),
        gift_receipt_files: [
          file(1, { status: "rendering", claimedAt: minutesBefore(2) }),
          file(2, { status: "rendering", claimedAt: minutesBefore(10) }),
          file(3, { status: "rendering", claimedAt: minutesBefore(11) }),
          file(4, { status: "rendering", claimedAt: null }),
          file(5, { status: "pending", reason: "awaiting_render" }),
          file(6, { status: "pending", reason: "renderer_not_configured" }),
          file(7, { status: "pending", reason: "render_failed" }),
          file(8, { status: "pending", reason: "template_unknown" }),
          file(10, { status: "ready" }),
        ],
      },
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(gift),
    );

    expect(Object.fromEntries(files)).toEqual({
      [gift(1)]: { state: "pending" },
      [gift(2)]: { state: "pending" },
      [gift(3)]: { state: "pending" },
      [gift(4)]: { state: "pending" },
      [gift(5)]: { state: "pending" },
      [gift(6)]: { state: "unavailable" },
      [gift(7)]: { state: "unavailable" },
      [gift(8)]: { state: "unavailable" },
      [gift(9)]: { state: "pending" },
      [gift(10)]: {
        state: "ready",
        url: `/api/donor/receipt-files/${gift(10)}`,
      },
    });
  });

  it("(rule 1) takes each gift's current facts version first: a ready v1 under a v2 being made or waiting is not offered", async () => {
    for (const [status, expected] of [
      ["rendering", { state: "pending" }],
      ["pending", { state: "pending" }],
    ] as const) {
      const { files } = await load(
        {
          gift_receipt_facts: [facts(1), facts(1, { version: 2 })],
          gift_receipt_files: [
            file(1, { status: "ready" }),
            file(1, { version: 2, status }),
          ],
        },
        [gift(1)],
      );

      expect(files.get(gift(1)), status).toEqual(expected);
    }
  });

  it("(rule 1) then asks whose the current version is: a gift whose current version is another donor's offers nothing, even when an earlier one was this donor's", async () => {
    const { files } = await load(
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
    );

    expect(files.size).toBe(0);
  });

  it("reads another organization's rows never: caller-token RPC filters by caller tenant", async () => {
    const { files, client } = await load(
      {
        gift_receipt_facts: [facts(1, { tenantId: OTHER_TENANT })],
        gift_receipt_files: [
          file(1, { status: "ready", tenantId: OTHER_TENANT }),
        ],
      },
      [gift(1)],
    );

    expect(files.size).toBe(0);
    expect(client.calls).toEqual([
      { fn: "donor_own_receipt_file_projections", ids: [gift(1)] },
    ]);
  });

  it("does not offer a ready file from an older template when current facts require template 2", async () => {
    const { files } = await load(
      {
        gift_receipt_facts: [
          facts(1, { version: 2 }),
          facts(2, { version: 3 }),
          facts(3, { version: 2 }),
        ],
        gift_receipt_files: [
          file(1, { version: 2, template: 1, status: "ready" }),
          file(2, { version: 3, template: 1, status: "pending" }),
          file(3, { version: 2, template: 2, status: "ready" }),
          file(3, { version: 2, template: 3, status: "pending" }),
        ],
      },
      [gift(1), gift(2), gift(3)],
    );

    expect(files.get(gift(1))).toEqual({ state: "unavailable" });
    expect(files.get(gift(2))).toEqual({ state: "pending" });
    expect(files.get(gift(3))).toEqual({
      state: "ready",
      url: `/api/donor/receipt-files/${gift(3)}`,
    });
  });

  it("uses template one for initial facts and waits for template two for later facts", async () => {
    for (const [status, expected] of [
      ["rendering", { state: "pending" }],
      ["pending", { state: "pending" }],
    ] as const) {
      const { files } = await load(
        {
          gift_receipt_facts: [facts(1), facts(2, { version: 2 })],
          gift_receipt_files: [
            file(1, { status: "ready", template: 1 }),
            file(1, { status, template: 2 }),
            file(2, { version: 2, status: "ready", template: 1 }),
            file(2, { version: 2, status, template: 2 }),
          ],
        },
        [gift(1), gift(2)],
      );

      expect(files.get(gift(1)), status).toEqual({
        state: "ready",
        url: `/api/donor/receipt-files/${gift(1)}`,
      });
      expect(files.get(gift(2)), status).toEqual(expected);
    }
  });

  it("(item 2) the database's row limit never leaves out a gift's newest version: of 1,001 versions the newest is another donor's, so this donor is offered nothing", async () => {
    const versionId = (version: number) =>
      `00000000-0000-4000-9000-${String(version).padStart(12, "0")}`;

    const versions: Row[] = Array.from({ length: 1001 }, (_, index) => ({
      id: versionId(index + 1),
      tenant_id: TENANT,
      posted_gift_id: gift(1),
      facts_version: index + 1,
      receipt_number: 1001,
      donor_id: index === 1000 ? OTHER_DONOR : DONOR,
    }));

    const { files } = await load(
      {
        gift_receipt_facts: versions,
        gift_receipt_files: versions.map((row) => ({
          tenant_id: TENANT,
          facts_id: row.id,
          template_version: 1,
          status: "ready",
          pending_reason: null,
          claimed_at: null,
        })),
      },
      [gift(1)],
    );

    expect(files.size).toBe(0);
  });

  it("(item 2) the required template is held in row 1,001, so no ready file with a different template is offered", async () => {
    const templates: Row[] = Array.from({ length: 1001 }, (_, index) => ({
      id: `00000000-0000-4000-9100-${String(index + 1).padStart(12, "0")}`,
      tenant_id: TENANT,
      receipt_file_reissue_pending: false,
      facts_id: factsId(1, 2),
      template_version: index + 1,
      status: index < 2 ? "pending" : "ready",
      pending_reason: index === 1 ? "renderer_not_configured" : null,
      claimed_at: null,
    }));

    const [required] = templates.splice(1, 1);
    assert.isDefined(required);
    templates.push(required);

    const { files } = await load(
      {
        gift_receipt_facts: [facts(1, { version: 2 })],
        gift_receipt_files: templates,
      },
      [gift(1)],
    );

    expect(files.get(gift(1))).toEqual({ state: "unavailable" });
  });

  it("(item 3) asks one group of 100 gifts after another, never all at once", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => gift(index + 1));
    const first = ids[0];
    assert.isDefined(first);

    const { files, client } = await load(
      {
        gift_receipt_facts: ids.map((_, index) => facts(index + 1)),
        gift_receipt_files: ids.map((_, index) =>
          file(index + 1, { status: "ready" }),
        ),
      },
      ids,
    );

    expect(files.size).toBe(250);
    expect(client.calls).toHaveLength(3);
    expect(client.flight.most).toBe(1);
  });

  it("reads through donor_own_receipt_file_projections in deduplicated groups of at most 100 ids with zero direct table reads", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => gift(index + 1));
    const first = ids[0];
    assert.isDefined(first);

    const { files, client } = await load(
      {
        gift_receipt_facts: ids.map((_, index) => facts(index + 1)),
        gift_receipt_files: ids.map((_, index) =>
          file(index + 1, { status: "ready" }),
        ),
      },
      [...ids, first],
    );

    expect(files.size).toBe(250);
    expect(client.flight.most).toBe(1);
    expect(client.calls.flatMap((call) => call.ids)).toEqual(ids);
    expect(client.calls.map((c) => c.fn)).toEqual([
      "donor_own_receipt_file_projections",
      "donor_own_receipt_file_projections",
      "donor_own_receipt_file_projections",
    ]);

    for (const call of client.calls) {
      expect(call.ids.length).toBeGreaterThan(0);
      expect(call.ids.length).toBeLessThanOrEqual(100);
    }
  });
});

test("withholds even a ready file when the database marks it for reissue", async () => {
  const { files } = await load(
    {
      gift_receipt_facts: [facts(1)],
      gift_receipt_files: [
        { ...file(1, { status: "ready" }), receipt_file_reissue_pending: true },
      ],
    },
    [gift(1)],
  );

  expect(files.get(gift(1))).toEqual({ state: "reissuing" });
});

test("fails closed when the current file's reissue marker is malformed", async () => {
  await expect(
    load(
      {
        gift_receipt_facts: [facts(1)],
        gift_receipt_files: [
          {
            ...file(1, { status: "ready" }),
            receipt_file_reissue_pending: "false",
          },
        ],
      },
      [gift(1)],
    ),
  ).rejects.toThrow(/receipt_file_reissue_pending/);
});
