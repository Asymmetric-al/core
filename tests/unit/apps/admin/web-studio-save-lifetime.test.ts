import { setImmediate } from "node:timers/promises";
import { queryObjects } from "node:v8";

import { describe, expect, it } from "vitest";

import { afterPendingSave } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-loaded-save";

describe("the lifetime of a document save", () => {
  it("releases the last answer and failure of idle documents", async () => {
    class SaveResponse extends Response {}

    await Promise.allSettled([
      afterPendingSave("pages/saved", async () => new SaveResponse()),
      afterPendingSave("pages/failed", async () => {
        throw new Error("Save failed", { cause: new SaveResponse() });
      }),
    ]);
    await setImmediate();

    expect(queryObjects(SaveResponse)).toBe(0);
  });

  it("queues saves behind a rejected save's successor without blocking other pages", async () => {
    const key = "pages/queued";
    const failure = new Error("Save failed");
    const second = Promise.withResolvers<string>();
    const started: string[] = [];

    const first = afterPendingSave(key, () => {
      started.push("first");
      throw failure;
    });

    const next = afterPendingSave(key, () => {
      started.push("second");

      return second.promise;
    });

    await setImmediate();

    const last = afterPendingSave(key, async () => {
      started.push("third");

      return "third";
    });

    await expect(
      afterPendingSave("pages/other", async () => "other"),
    ).resolves.toBe("other");
    expect(started).toEqual(["first", "second"]);
    await expect(first).rejects.toBe(failure);
    second.resolve("second");
    await expect(Promise.all([next, last])).resolves.toEqual([
      "second",
      "third",
    ]);
    expect(started).toEqual(["first", "second", "third"]);
  });
});
