import { InngestTestEngine } from "@inngest/test";

import { describe, expect, it, vi } from "vitest";

const { served } = vi.hoisted(() => ({
  served: vi.fn(() => ({ GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() })),
}));
vi.mock("inngest/next", () => ({ serve: served }));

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

import { receiptFileSchedule } from "../../../../../packages/api/src/workflows/functions/receipt-file-schedule";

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
    vi.stubEnv("RECEIPT_FILE_RENDER_ENABLED", "false");
    const engine = new InngestTestEngine({ function: receiptFileSchedule });
    const { result } = await engine.execute({
      events: [{ name: "inngest/scheduled.timer", data: {} }],
    });
    expect(result).toEqual({
      outcome: "held",
      held: 2,
    });
    expect(adminClient.rpc.mock.calls.map((c) => c[0])).toEqual([
      "gift_receipt_file_hold",
    ]);
  });

  it("registers the receipt scheduler in the served function list", async () => {
    await import("../../../../../packages/api/src/workflows/serve");
    expect(served).toHaveBeenCalledWith(
      expect.objectContaining({
        functions: expect.arrayContaining([receiptFileSchedule]),
      }),
    );
  });
});
