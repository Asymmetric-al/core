import { describe, expect, it } from "vitest";

import {
  donorReceiptFileProjectionsArgs,
  loadDonorReceiptFiles,
} from "../../../../../packages/api/src/receipt-files/donor-file-states";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER_TENANT = "00000000-0000-4000-8000-00000000000b";
const DONOR = "00000000-0000-4000-8000-0000000000a3";
const OTHER_DONOR = "00000000-0000-4000-8000-0000000000b3";
const NOW = new Date("2026-12-06T12:00:00.000Z");

const minutesBefore = (minutes: number) =>
  new Date(NOW.getTime() - minutes * 60_000).toISOString();

type Row = Record<string, unknown>;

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
): Row {
  const version = input.version ?? 1;

  return {
    id: factsId(n, version),
    tenant_id: input.tenantId ?? TENANT,
    posted_gift_id: gift(n),
    facts_version: version,
    receipt_number: 1000 + n,
    donor_id: input.donorId ?? DONOR,
    ...(input.fileState ? { file_state: input.fileState } : {}),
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
    claimedAt?: string | null;
  },
): Row {
  return {
    tenant_id: input.tenantId ?? TENANT,
    receipt_file_reissue_pending: false,
    facts_id: factsId(n, input.version ?? 1),
    template_version: input.template ?? 1,
    status: input.status,
    pending_reason:
      input.status === "pending" ? (input.reason ?? "awaiting_render") : null,
    claimed_at:
      input.claimedAt === undefined
        ? input.status === "rendering"
          ? minutesBefore(2)
          : null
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

      const latestFiles = new Map<string, Row>();

      for (const row of tables.gift_receipt_files ?? []) {
        if (row.tenant_id !== TENANT) {
          continue;
        }

        const fId = String(row.facts_id);

        if (!ownFactsById.has(fId)) {
          continue;
        }

        const seen = latestFiles.get(fId);

        if (
          !seen ||
          Number(row.template_version) > Number(seen.template_version)
        ) {
          latestFiles.set(fId, row);
        }
      }

      const answer: Row[] = [];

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

        const fileRow = latestFiles.get(fId);

        const reason =
          typeof fileRow?.pending_reason === "string"
            ? fileRow.pending_reason
            : null;

        const fileState =
          fileRow?.receipt_file_reissue_pending === true
            ? "reissuing"
            : fileRow?.status === "ready"
              ? "ready"
              : fileRow?.status === "pending" &&
                  (reason === "render_failed" ||
                    reason === "template_unknown" ||
                    reason === "renderer_not_configured")
                ? "unavailable"
                : "pending";

        answer.push({
          posted_gift_id: fact.posted_gift_id,
          file_state: fileState,
          pending_reason: fileState === "ready" ? null : reason,
          facts_id: fact.id,
          facts_version: fact.facts_version,
          template_version: fileRow ? fileRow.template_version : 1,
          file_status: fileRow ? fileRow.status : null,
          claimed_at: fileRow ? (fileRow.claimed_at ?? null) : null,
          receipt_file_reissue_pending:
            fileRow?.receipt_file_reissue_pending ?? false,
        });
      }

      return new Promise((settle) => setTimeout(settle, 0)).then(() => {
        flight.open -= 1;

        return { data: answer, error: null };
      });
    },
  };
}

async function load(tables: Record<string, Row[]>, postedGiftIds: string[]) {
  const client = fakeClient(tables);

  const files = await loadDonorReceiptFiles(client as never, {
    tenantId: TENANT,
    donorId: DONOR,
    postedGiftIds,
    now: NOW,
  });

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

  it("(rule 1) takes each gift's current facts version first: a ready v1 under a v2 being made or waiting is never offered as ready", async () => {
    for (const status of ["rendering", "pending"] as const) {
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

      expect(files.get(gift(1)), status).toEqual({ state: "pending" });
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

  it("(item 3) reads through donor_own_receipt_file_projections sequentially in deduplicated groups of at most 100 ids with zero direct table reads", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => gift(index + 1));

    const { files, client } = await load(
      {
        gift_receipt_facts: ids.map((_, index) => facts(index + 1)),
        gift_receipt_files: ids.map((_, index) =>
          file(index + 1, { status: "ready" }),
        ),
      },
      [...ids, ids[0]!],
    );

    expect(files.size).toBe(250);
    expect(client.flight.most).toBe(1);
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

  it("fails closed when the RPC returns a malformed row", async () => {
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
    ).rejects.toThrow();
  });
});
