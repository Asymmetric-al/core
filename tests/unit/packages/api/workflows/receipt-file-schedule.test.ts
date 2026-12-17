import { z } from "zod";
import { InngestTestEngine } from "@inngest/test";

import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { receiptFileSchedule } from "../../../../../packages/api/src/workflows/functions/receipt-file-schedule";

import { resolveProductionReceiptRenderer } from "../../../../../packages/api/src/receipt-files/render-job";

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

    const getClient = vi.fn(async () => {
      throw new Error("no PDF provider client is built while it is off");
    });

    await expect(
      resolveProductionReceiptRenderer({
        runtime: { configured: false, mode: "test" },
        getClient,
      }),
    ).resolves.toBeNull();
    expect(getClient).not.toHaveBeenCalled();

    const { receiptFileScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/receipt-file-schedule");

    await expect(receiptFileScheduleHandler()).rejects.toThrow(
      "receipt_file_schedule_admin_client_unavailable",
    );
    vi.resetModules();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");

    const rpc = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
        request.method !== "POST" ||
        request.headers.get("authorization") !== "Bearer offline-admin" ||
        url.pathname !== "/rest/v1/rpc/gift_receipt_file_hold"
      ) {
        throw new Error("a held run touches no store");
      }

      return Response.json({ held: 2 });
    });

    vi.stubGlobal("fetch", rpc);

    const { receiptFileSchedule: configured } =
      await import("../../../../../packages/api/src/workflows/functions/receipt-file-schedule");

    const engine = new InngestTestEngine({ function: configured });

    const { result } = await engine.execute({
      events: [{ name: "inngest/scheduled.timer", data: {} }],
    });

    expect(result).toEqual({
      outcome: "held",
      held: 2,
    });
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc.mock.settledResults.map((r) => r.type)).toEqual(["fulfilled"]);
  });

  it("registers the receipt scheduler in the served function list", async () => {
    vi.resetModules();
    vi.stubEnv("INNGEST_SIGNING_KEY", `signkey-test-${"0f".repeat(32)}`);
    vi.stubEnv("INNGEST_EVENT_KEY", "made-up-event-key");
    vi.stubEnv("INNGEST_SERVE_ORIGIN", "http://localhost:3000");
    vi.stubEnv("VERCEL_AUTOMATION_BYPASS_SECRET", "local-test-proof");
    const captured: unknown[] = [];

    const register = vi.fn<typeof fetch>(async (input, init) => {
      const request = new Request(input, init);

      if (
        request.method !== "POST" ||
        new URL(request.url).pathname !== "/fn/register"
      ) {
        throw new Error("Unexpected scheduler registration request");
      }

      captured.push(await request.json());

      return Response.json({ ok: true, modified: true });
    });

    vi.stubGlobal("fetch", register);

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

    expect(register.mock.settledResults.map((result) => result.type)).toEqual([
      "fulfilled",
    ]);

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
