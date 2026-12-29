import {
  setImmediate as nextTurn,
  setTimeout as pause,
} from "node:timers/promises";

import { describe, expect, it, vi } from "vitest";

import { together, workLog } from "./at-the-same-time";

function answerWithALateBody() {
  const { promise, resolve } = Promise.withResolvers<string>();

  const answer = new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(await promise));
        controller.close();
      },
    }),
  );

  return { answer, deliver: resolve };
}

describe("people who work at the same time", () => {
  it("are done only when the last body has been read, not when its headers arrive", async () => {
    const { during, metBetween } = workLog();
    const enough = new AbortController();
    const first = answerWithALateBody();
    const second = answerWithALateBody();
    const read: string[] = [];

    const theyExport = async ({ answer }: typeof first) => {
      do {
        await during("export", async () => {
          read.push(await answer.text());
        });
      } while (!enough.signal.aborted);
    };

    const ended = vi.fn<() => void>();

    const day = together(enough, [theyExport(first), theyExport(second)]).then(
      ended,
    );

    enough.abort();
    first.deliver("the first clerk's last row");
    await pause(20);
    expect(read).toEqual(["the first clerk's last row"]);
    expect(ended).not.toHaveBeenCalled();

    const start = performance.now();
    second.deliver("the second clerk's last row");
    await day;
    const quiet = performance.now();

    expect(read).toHaveLength(2);
    expect(metBetween(start, quiet)).toEqual(["export"]);
    expect(metBetween(quiet, performance.now())).toEqual([]);
  });

  it("stop at the first failure, and it is told only when all of them have stopped", async () => {
    const enough = new AbortController();
    const stopped: string[] = [];

    const untilEnough = async (who: string) => {
      while (!enough.signal.aborted) {
        await nextTurn();
      }

      await pause(5);
      stopped.push(who);
    };

    const refused = nextTurn().then(() => {
      throw new Error("the second clerk was refused");
    });

    await expect(
      together(enough, [untilEnough("import"), refused, untilEnough("mail")]),
    ).rejects.toThrow("the second clerk was refused");
    expect(stopped.toSorted()).toEqual(["import", "mail"]);
  });

  it("each give their answer", async () => {
    await expect(
      together(new AbortController(), [
        Promise.resolve("our file"),
        Promise.resolve(40),
      ]),
    ).resolves.toEqual(["our file", 40]);
  });
});
