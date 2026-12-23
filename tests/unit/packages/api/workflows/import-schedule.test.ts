import { describe, expect, it, vi } from "vitest";

import type {
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "../../../../../packages/api/src/admin/crm/imports/contract";
import { importScheduleHandler } from "../../../../../packages/api/src/workflows/functions/import-schedule";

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
