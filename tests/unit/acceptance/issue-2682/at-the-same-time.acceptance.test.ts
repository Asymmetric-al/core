import {
  setImmediate as nextTurn,
  setTimeout as pause,
} from "node:timers/promises";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { askWhileHeld, gate, together, workLog } from "./at-the-same-time";

const neverEnds = () => Promise.withResolvers<string>().promise;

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

  it("tell the first failure, even when one of them fails later and one never stops", async () => {
    const enough = new AbortController();

    const stoppedHalfway = async () => {
      while (!enough.signal.aborted) {
        await nextTurn();
      }

      throw new Error("the import was stopped halfway");
    };

    const refused = nextTurn().then(() => {
      throw new Error("the second clerk was refused");
    });

    await expect(
      together(enough, [neverEnds(), stoppedHalfway(), refused], 20),
    ).rejects.toThrow("the second clerk was refused");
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

describe("a request while somebody holds a lock", () => {
  it.each([{ waited: true }, { waited: false }])(
    "gives its answer, and the lock is let go (waited: $waited)",
    async ({ waited }) => {
      const file = Promise.withResolvers<string>();

      const holdsUsUp = vi
        .fn(() => Promise.resolve(waited))
        .mockResolvedValueOnce(false);

      const letGo = vi.fn(() => {
        file.resolve("our file");

        return Promise.resolve();
      });

      if (!waited) {
        file.resolve("our file");
      }

      await expect(
        askWhileHeld({ holdsUsUp, letGo }, () => file.promise),
      ).resolves.toEqual({ waited, answer: "our file" });
      expect(letGo).toHaveBeenCalledOnce();
    },
  );

  it.each([
    {
      told: "The request neither ended nor waited for the lock within 0.02 s",
      waits: false,
      letsGo: true,
    },
    {
      told: "The lock was gone, but the request did not end within 0.02 s",
      waits: true,
      letsGo: true,
    },
    {
      told: "The lock was not let go within 0.02 s",
      waits: true,
      letsGo: false,
    },
  ])(
    "is given up when it never ends, and what it answers later bothers nobody: $told",
    async ({ told, waits, letsGo }) => {
      const never = Promise.withResolvers<undefined>();

      const letGo = vi.fn(() => (letsGo ? Promise.resolve() : never.promise));

      const unhandled = vi.fn<() => void>();
      process.on("unhandledRejection", unhandled);
      onTestFinished(() => {
        process.off("unhandledRejection", unhandled);
      });

      await expect(
        askWhileHeld(
          { holdsUsUp: () => Promise.resolve(waits), letGo },
          () => never.promise,
          { limitMs: 20 },
        ),
      ).rejects.toThrow(told);
      expect(letGo).toHaveBeenCalledOnce();

      never.reject(new Error("refused after all"));
      await nextTurn();
      expect(unhandled).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      first: "The request neither ended nor waited for the lock within 0.02 s",
      holdsUsUp: () => Promise.resolve(false),
      ask: neverEnds,
    },
    {
      first: "the look failed",
      holdsUsUp: () => Promise.reject(new Error("the look failed")),
      ask: neverEnds,
    },
    {
      first: "our export was refused",
      holdsUsUp: () => Promise.resolve(false),
      ask: () => Promise.reject(new Error("our export was refused")),
    },
  ])(
    "tells the first failure, even when the lock cannot be let go: $first",
    async ({ first, holdsUsUp, ask }) => {
      const letGo = vi.fn(() =>
        Promise.reject(new Error("the connection is gone")),
      );

      await expect(
        askWhileHeld({ holdsUsUp, letGo }, ask, { limitMs: 20 }),
      ).rejects.toThrow(first);
      expect(letGo).toHaveBeenCalledOnce();
    },
  );
});

describe("a gate", () => {
  it("lets nobody in once it closes, waits for those inside, and sends away who stays too long", async () => {
    const { enter, close } = gate(20);
    const file = Promise.withResolvers<string>();
    const closed = vi.fn<() => void>();

    const answered = enter(() => file.promise);

    const endless = enter((over) =>
      pause(60_000, "too late", { signal: over }),
    );

    const closing = close().then(closed);
    const late = vi.fn(() => Promise.resolve("one more file"));

    await expect(enter(late)).rejects.toThrow("aborted");
    expect(late).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();

    file.resolve("our file");
    await expect(answered).resolves.toBe("our file");
    await expect(endless).rejects.toThrow("aborted");
    await closing;
  });

  it("closes at once when nobody is inside", async () => {
    const { enter, close } = gate(600_000);
    await enter(() => Promise.resolve("our file"));
    await expect(
      enter(() => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");

    await expect(close()).resolves.toBeUndefined();
  });
});
