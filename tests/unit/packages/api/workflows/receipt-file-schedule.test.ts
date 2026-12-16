import { z } from "zod";
import { InngestTestEngine } from "@inngest/test";

import { NextRequest } from "next/server";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { receiptFileSchedule } from "../../../../../packages/api/src/workflows/functions/receipt-file-schedule";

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
    assert.strictEqual(name, "receipt_file_schedule");

    return adminClient;
  },
}));

vi.mock(
  "../../../../../packages/api/src/pdf-templates/docraptor",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/pdf-templates/docraptor")
    >()),
    resolvePdfStudioDocRaptorRuntime: () => ({
      configured: false,
      mode: "test",
    }),
    getPdfStudioDocRaptorClient: () => {
      throw new Error("no PDF provider client is built while it is off");
    },
  }),
);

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
    vi.stubEnv("RECEIPT_FILE_RENDERING_ENABLED", "false");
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
    vi.resetModules();
    vi.stubEnv("INNGEST_SIGNING_KEY", `signkey-test-${"0f".repeat(32)}`);
    vi.stubEnv("INNGEST_EVENT_KEY", "made-up-event-key");
    vi.stubEnv("INNGEST_SERVE_ORIGIN", "http://localhost:3000");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "local-test-proof");
    const captured: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        captured.push(await new Response(init?.body).json());

        return Response.json({ ok: true, modified: true });
      }),
    );

    const { PUT } =
      await import("../../../../../packages/api/src/workflows/serve");

    const response = await PUT(
      new NextRequest("http://localhost:3000/api/inngest", {
        method: "PUT",
        headers: { "x-vercel-protection-bypass": "local-test-proof" },
      }),
      undefined,
    );

    expect(response.status, await response.text()).toBe(200);

    const registration = z.object({
      functions: z.array(z.unknown()),
    });

    const scheduled = z.object({
      id: z.string().regex(/receipt-file-schedule$/),
    });

    const functions = captured.flatMap((payload) => {
      const parsed = registration.safeParse(payload);

      return parsed.success ? parsed.data.functions : [];
    });

    expect(functions.some((fn) => scheduled.safeParse(fn).success)).toBe(true);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
