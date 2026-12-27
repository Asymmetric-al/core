import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";
import { IMPORT_RUN_EVENT } from "../../../../../packages/api/src/workflows/events";
import {
  importSchedule,
  importScheduleHandler,
} from "../../../../../packages/api/src/workflows/functions/import-schedule";

function parts(importsFail: boolean) {
  const calls: string[] = [];
  const tick = { state: "ready", cursor: 0, problem: null } as const;

  const db: WorkerImports & PurgeImports = {
    claim_import_chunk: vi.fn<WorkerImports["claim_import_chunk"]>(async () => {
      calls.push("imports");

      if (importsFail) {
        throw new Error("raw database text");
      }

      return null;
    }),
    stage_import_chunk: vi.fn(async () => tick),
    apply_import_chunk: vi.fn(async () => tick),
    reverse_import_chunk: vi.fn(async () => tick),
    report_import_purge: vi.fn<PurgeImports["report_import_purge"]>(
      async () => {
        calls.push("purge");

        return { deletes: false, total: 0, due: [] };
      },
    ),
    claim_import_purge: vi.fn<PurgeImports["claim_import_purge"]>(
      async () => null,
    ),
    purge_import_chunk: vi.fn(async () => tick),
  };

  const store: ImportStore = { read: vi.fn(), sign: vi.fn(), remove: vi.fn() };

  return { calls, db, store };
}

describe("import schedule", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts from the ten-minute schedule or a staff action, one run at a time, and never retries a run", () => {
    expect(importSchedule.opts).toMatchObject({
      triggers: [{ cron: "*/10 * * * *" }, { event: IMPORT_RUN_EVENT }],
      concurrency: [{ limit: 1 }],
      retries: 0,
    });
  });

  it("ends before the platform's 300 seconds when every read, write and removal takes as long as it may", async () => {
    vi.useFakeTimers();
    const started = Date.now();
    const { db, store } = parts(false);

    const claimed = (phase: "validate" | "purge") => ({
      batch_id: crypto.randomUUID(),
      phase,
      attempt: 1,
      byte_offset: 0,
      object_key: "key",
      cursor: 0,
    });

    const slow = (ms: number) => {
      vi.advanceTimersByTime(ms);
    };

    vi.mocked(db.claim_import_chunk).mockImplementation(async ({ p_phase }) => {
      slow(50);

      return p_phase === "validate" ? claimed(p_phase) : null;
    });
    vi.mocked(store.read).mockImplementation(async () => {
      slow(10_000);

      return { bytes: Buffer.from("{}\n"), eof: true };
    });
    vi.mocked(db.stage_import_chunk).mockImplementation(async () => {
      slow(2000);

      return { state: "validating", cursor: 1, problem: null };
    });
    vi.mocked(db.report_import_purge).mockResolvedValue({
      deletes: true,
      total: 100,
      due: [],
    });
    vi.mocked(db.claim_import_purge).mockImplementation(async () =>
      claimed("purge"),
    );
    vi.mocked(store.remove).mockImplementation(async () => {
      slow(5000);
    });
    vi.mocked(db.purge_import_chunk).mockImplementation(async () => {
      slow(2000);

      return { state: "committed", cursor: 1, problem: null };
    });

    const result = await importScheduleHandler({ db, store });

    expect(result.failed).toBe(0);
    expect(result.purge.chunks).toBeGreaterThan(0);
    expect(Date.now() - started).toBeGreaterThan(150_000);
    expect(Date.now() - started).toBeLessThan(200_000);
  });

  it("runs the imports first and the purge after them, and returns both", async () => {
    const { calls, db, store } = parts(false);

    await expect(importScheduleHandler({ db, store })).resolves.toEqual({
      chunks: 0,
      failed: 0,
      purge: {
        deletes: false,
        total: 0,
        due: [],
        chunks: 0,
        unremoved: 0,
        failed: 0,
      },
    });
    expect(calls.indexOf("imports")).toBe(0);
    expect(calls.at(-1)).toBe("purge");
    expect(calls.filter((call) => call === "purge")).toHaveLength(1);
  });

  it("still purges when the imports fail, and then fails the run", async () => {
    const { calls, db, store } = parts(true);

    await expect(importScheduleHandler({ db, store })).rejects.toThrow(
      /^import_chunk_failed$/,
    );
    expect(calls).toEqual(["imports", "purge"]);
  });
});
