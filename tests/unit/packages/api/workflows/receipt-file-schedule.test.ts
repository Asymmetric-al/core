import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

const adminClient = vi.hoisted(() => ({
  rpc: vi.fn(async (fn: string) =>
    fn === "gift_receipt_file_hold"
      ? { data: { held: 2 }, error: null }
      : { data: null, error: { message: `unexpected ${fn}` } },
  ),
  storage: {
    from: () => {
      throw new Error("a held run touches no store");
    },
  },
}));

vi.mock("../../../../../packages/api/src/workflows/admin-client", () => ({
  requireWorkflowAdminClient: (name: string) => {
    expect(name).toBe("receipt_file_schedule");
    return adminClient;
  },
}));

vi.mock(
  "../../../../../packages/api/src/pdf-templates/docraptor",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolvePdfStudioDocRaptorRuntime: () => ({
      configured: false,
      mode: "test",
    }),
    getPdfStudioDocRaptorClient: () => {
      throw new Error("no PDF provider client is built while it is off");
    },
  }),
);

import {
  receiptFileSchedule,
  receiptFileScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/receipt-file-schedule";

describe("AL-2681 WP8b P4a: the receipt-file schedule", () => {
  it("runs every 30 minutes, one at a time, without retries", () => {
    expect(receiptFileSchedule.opts).toMatchObject({
      id: "receipt-file-schedule",
      triggers: [{ cron: "*/30 * * * *" }],
      retries: 0,
      concurrency: [{ limit: 1 }],
    });
  });

  it("with the PDF provider off, holds the waiting files and builds no provider client", async () => {
    await expect(receiptFileScheduleHandler()).resolves.toEqual({
      outcome: "held",
      held: 2,
    });
    expect(adminClient.rpc.mock.calls.map((c) => c[0])).toEqual([
      "gift_receipt_file_hold",
    ]);
  });

  it("is served with the other workflow functions", () => {
    const serve = readFileSync("packages/api/src/workflows/serve.ts", "utf8");
    expect(serve).toContain(
      'import { receiptFileSchedule } from "./functions/receipt-file-schedule";',
    );
    expect(serve).toMatch(/const functions = \[[^\]]*\breceiptFileSchedule,/);
  });
});
