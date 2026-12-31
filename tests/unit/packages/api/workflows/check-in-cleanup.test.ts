import { InngestTestEngine } from "@inngest/test";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkInCleanup,
  deleteExpiredCheckIns,
} from "../../../../../packages/api/src/workflows/functions/check-in-cleanup";

function expiredDrafts(rows: number) {
  let remaining = rows;

  return vi.fn(() => {
    const data = Math.min(100, remaining);
    remaining -= data;

    return Promise.resolve({ data, error: null });
  });
}

describe("AL-2141: the daily deletion of ended check-ins", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("keeps one daily run without automatic retries or overlap", () => {
    expect(checkInCleanup.opts.id).toBe("check-in-cleanup");
    expect(checkInCleanup.opts.triggers).toStrictEqual([
      { cron: "30 4 * * *" },
    ]);
    expect(checkInCleanup.opts.retries).toBe(0);
    expect(checkInCleanup.opts.concurrency).toStrictEqual([{ limit: 1 }]);
  });

  it("calls only the argument-free cleanup RPC and leaves a refused page for the next run", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://cleanup.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
    const calls: Request[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        calls.push(new Request(input, init));

        if (calls.length === 2) {
          return Response.json(
            { code: "57014", message: "private writing", details: "writer" },
            { status: 503 },
          );
        }

        return Response.json(calls.length === 1 ? 100 : 3);
      }),
    );

    const { checkInCleanup: configured } =
      await import("../../../../../packages/api/src/workflows/functions/check-in-cleanup");

    const engine = new InngestTestEngine({ function: configured });

    const run = () =>
      engine.execute({
        events: [{ name: "inngest/scheduled.timer", data: {} }],
      });

    const failed = await run();
    expect(failed.error).toMatchObject({
      message: "Check-in cleanup inconclusive (57014, 100 deletions confirmed)",
    });
    expect(calls).toHaveLength(2);
    const resumed = await run();
    expect(resumed.result).toStrictEqual({ deleted: 3 });
    expect(calls).toHaveLength(3);

    for (const request of calls) {
      expect(request.method).toBe("POST");
      expect(request.url).toBe(
        "https://cleanup.example.test/rest/v1/rpc/delete_expired_check_in_drafts",
      );
      expect(request.headers.get("authorization")).toBe("Bearer offline-admin");
      await expect(request.json()).resolves.toStrictEqual({});
    }
  });

  it.each([
    [0, 1],
    [3, 1],
    [99, 1],
    [100, 2],
    [101, 2],
    [237, 3],
    [999, 10],
  ])(
    "reports only the %i deletions and stops at the first short page after %i calls",
    async (rows, calls) => {
      const run = expiredDrafts(rows);

      await expect(deleteExpiredCheckIns(run)).resolves.toStrictEqual({
        deleted: rows,
      });
      expect(run).toHaveBeenCalledTimes(calls);
    },
  );

  it.each([
    [1000, 0],
    [1001, 1],
  ])(
    "warns without failing after ten full pages with %i due and leaves %i for the next run",
    async (rows, left) => {
      using warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      const run = expiredDrafts(rows);

      await expect(deleteExpiredCheckIns(run)).resolves.toStrictEqual({
        deleted: 1000,
        inconclusive: "page_limit_reached",
      });
      expect(run).toHaveBeenCalledTimes(10);
      await expect(deleteExpiredCheckIns(run)).resolves.toStrictEqual({
        deleted: left,
      });
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "[check-in-cleanup] page_limit_reached",
        { deleted: 1000 },
      );
    },
  );

  it.each([null, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 101])(
    "rejects an invalid count of %s without losing earlier confirmed deletions",
    async (data) => {
      const run = vi
        .fn(() => Promise.resolve({ data, error: null }))
        .mockResolvedValueOnce({ data: 100, error: null });

      await expect(deleteExpiredCheckIns(run)).rejects.toThrow(
        /invalid count.*100 deletions confirmed/u,
      );
      expect(run).toHaveBeenCalledTimes(2);
    },
  );

  it("leaves a locked draft for another run without polling", async () => {
    const run = expiredDrafts(1).mockResolvedValueOnce({
      data: 0,
      error: null,
    });

    await expect(deleteExpiredCheckIns(run)).resolves.toStrictEqual({
      deleted: 0,
    });
    expect(run).toHaveBeenCalledOnce();
    await expect(deleteExpiredCheckIns(run)).resolves.toStrictEqual({
      deleted: 1,
    });
  });

  it("keeps a refused first call distinct from an empty day", async () => {
    await expect(
      deleteExpiredCheckIns(() =>
        Promise.resolve({ data: null, error: { code: "57014" } }),
      ),
    ).rejects.toThrow(/57014, 0 deletions confirmed/u);
  });

  it.each([
    ["57014", "57014"],
    ["PGRST202", "PGRST202"],
    ["ALICE", "database error"],
    ["private writing", "database error"],
  ])(
    "limits a refusal (%s) to a safe code and confirmed count",
    async (code, reason) => {
      const error = {
        code,
        message: "private writing",
        details: "writer identity",
      };

      const run = vi
        .fn<Parameters<typeof deleteExpiredCheckIns>[0]>()
        .mockResolvedValueOnce({ data: 100, error: null })
        .mockResolvedValueOnce({ data: null, error });

      await expect(deleteExpiredCheckIns(run)).rejects.toThrow(
        new Error(
          `Check-in cleanup inconclusive (${reason}, 100 deletions confirmed)`,
        ),
      );
      expect(run).toHaveBeenCalledTimes(2);
    },
  );

  it("counts only confirmed pages after a lost reply and resumes from what remains", async () => {
    const remove = expiredDrafts(203);
    let calls = 0;

    const interrupted = async () => {
      const page = await remove();
      calls += 1;

      if (calls === 2) {
        throw new Error("private writing");
      }

      return page;
    };

    await expect(deleteExpiredCheckIns(interrupted)).rejects.toThrow(
      new Error(
        "Check-in cleanup inconclusive (no response, 100 deletions confirmed)",
      ),
    );
    expect(remove).toHaveBeenCalledTimes(2);
    await expect(deleteExpiredCheckIns(remove)).resolves.toStrictEqual({
      deleted: 3,
    });
  });
});
