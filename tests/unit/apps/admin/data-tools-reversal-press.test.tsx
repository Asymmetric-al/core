// @vitest-environment jsdom

import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  COLUMN_WORDS,
  PAGE_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { ReversalAnswer } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { REVERSAL_WORDS } from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
  mountReview,
  openReview,
  pass,
  press,
  refuse,
  reviewServer,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";
import {
  comeBack,
  CONFIRM,
  confirmable,
  ended,
  finished,
  offering,
  onPhone,
  preparing,
  region,
  REVERSAL,
  running,
  shownText,
  summary,
} from "./reversal-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const HOUR = 60 * 60 * 1000;
const PREPARE = REVERSAL_WORDS.prepare;

let server: ReviewServer;
let current: ReversalAnswer;

const section = () => region("Import reversal");

const sectionText = () =>
  screen.queryByRole("region", { name: "Import reversal" })?.textContent;

const textsInPassing = () => {
  const texts: (string | null)[] = [];

  const keep = (records: MutationRecord[]) => {
    for (const { addedNodes, oldValue, removedNodes } of records) {
      texts.push(
        oldValue,
        ...[...addedNodes, ...removedNodes].map((node) => node.textContent),
      );
    }
  };

  const watch = new MutationObserver(keep);

  watch.observe(document.body, {
    characterData: true,
    characterDataOldValue: true,
    childList: true,
    subtree: true,
  });

  return () => {
    keep(watch.takeRecords());
    watch.disconnect();

    return texts.join("\n");
  };
};

const asked = () => server.askedFor("GET reversal").length;

const inHours = (hours: number) =>
  new Date(Date.now() + hours * HOUR).toISOString();

const isFree = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") !== "true";

const timesSaid = (text: string) => shownText().split(text).length - 1;

const changed = (
  outcome: "recorded" | "resumed" | "stopped",
  version: number,
) => answer({ outcome, reversalId: REVERSAL, version });

const offline = () => {
  throw new Error("offline");
};

const held = (reply: () => Response) => {
  const { promise, resolve } = Promise.withResolvers<undefined>();

  return {
    reply: async () => {
      await promise;

      return reply();
    },
    arrives: async () => {
      resolve(undefined);
      await pass(500);
    },
  };
};

const closed = (
  problem: NonNullable<ReversalAnswer["problem"]>,
  changes: Partial<ReversalAnswer> = {},
) =>
  summary({
    state: "closed",
    problem,
    reversalId: REVERSAL,
    version: 2,
    ...changes,
  });

const EXPIRED = {
  happened: "This page expired.",
  nextStep: "Prepare again.",
};

const PEOPLE: readonly (readonly [string, () => void])[] = [
  ["a person who sees the import", () => undefined],
  [
    "a person who can only reverse",
    () => {
      server.on("GET", () => refuse("access_refused"));
    },
  ],
];

const hideable = (arrive: () => void) => {
  let isHidden = false;

  server.on("GET", () => answer(finished({ hidden: isHidden })));
  arrive();
  server.on("GET reversal", () =>
    answer({ ...current, ...(isHidden && { valuesHidden: true as const }) }),
  );

  return (hidden: boolean) => {
    isHidden = hidden;
  };
};

type Page = Awaited<ReturnType<typeof openReview>>;

const WAYS: readonly (readonly [
  string,
  (page: Page, sets: ReturnType<typeof hideable>) => Promise<void>,
])[] = [
  [
    "hides the values",
    async ({ hide }, sets) => {
      sets(true);
      await hide(true);
    },
  ],
  [
    "leaves and comes back",
    async () => {
      cleanup();
      await mountReview(server);
    },
  ],
];

beforeEach(() => {
  vi.useFakeTimers();
  onPhone(false);
  server = reviewServer();
  server.shows(finished());
  server.on("GET reversal", () => answer(current));
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#2589 an import that still saves rows", () => {
  it.each(PEOPLE)(
    "says so to %s, asks again by itself and then offers to prepare",
    async (_who, arrive) => {
      arrive();
      current = summary({
        waiting: REVERSAL_WORDS.stillSaving,
        offers: offering(),
      });
      await openReview(server);

      expect(section().textContent).toContain(REVERSAL_WORDS.stillSaving);
      expect(section().textContent).not.toContain(REVERSAL_WORDS.notPrepared);
      expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();

      current = summary();
      await pass(4000);
      expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();
      await pass(1500);
      expect(button(PREPARE)).toBeDefined();
      expect(shownText()).not.toContain(REVERSAL_WORDS.stillSaving);
      expect(shownText()).not.toContain(REVERSAL_WORDS.notPrepared);
    },
  );

  it("says so aloud when it begins while the page is open, and keeps the place", async () => {
    current = summary();
    await openReview(server);
    button(PREPARE).focus();

    current = summary({
      waiting: REVERSAL_WORDS.stillSaving,
      offers: offering(),
    });
    await comeBack();
    await pass(1500);
    expect(server.spoken.join(" ")).toContain(REVERSAL_WORDS.stillSaving);
    expect(document.activeElement?.textContent).toBe("Import reversal");
  });

  it("says it once beside a page that it closed, and asks again there too", async () => {
    const { reason, nextStep } = OUTCOMES.reversal_still_writing;
    current = closed(
      { happened: reason, nextStep },
      { waiting: REVERSAL_WORDS.stillSaving, offers: offering() },
    );
    await openReview(server);

    expect(timesSaid(reason)).toBe(1);
    expect(shownText()).not.toContain(REVERSAL_WORDS.stillSaving);

    current = confirmable();
    await pass(5500);
    expect(button(CONFIRM)).toBeDefined();
    expect(shownText()).not.toContain(reason);
  });
});

describe("#2589 what stands in the way before anybody pressed", () => {
  const { reason, nextStep } = OUTCOMES.import_reversal_off;

  const OPEN = [
    { when: "nobody prepared one", name: PREPARE, page: summary },
    { when: "a page is prepared", name: CONFIRM, page: confirmable },
  ] as const;

  const kept = (
    page: (typeof OPEN)[number]["page"],
    changes: Partial<ReversalAnswer>,
  ) => page({ confirm: null, offers: offering(), ...changes });

  it.each(
    PEOPLE.flatMap(([who, arrive]) =>
      OPEN.map((each) => ({ ...each, who, arrive })),
    ),
  )(
    "says to $who that it is switched off while $when",
    async ({ arrive, name, page }) => {
      current = kept(page, {
        problem: { happened: reason, nextStep },
        hint: null,
      });
      arrive();
      await openReview(server);

      expect(timesSaid(reason)).toBe(1);
      expect(section().textContent).toContain(nextStep);
      expect(screen.queryByRole("button", { name })).toBeNull();
      expect(shownText()).not.toContain("You can reverse this import until");
    },
  );

  it.each(OPEN)(
    "checks every five seconds while nobody can tell whether it is on and $when",
    async ({ name, page }) => {
      current = page();
      await openReview(server);
      expect(button(name)).toBeDefined();

      current = kept(page, { waiting: REVERSAL_WORDS.checksSwitch });
      await comeBack();
      await pass(1500);
      expect(section().textContent).toContain(REVERSAL_WORDS.checksSwitch);
      expect(server.spoken.join(" ")).toContain(REVERSAL_WORDS.checksSwitch);
      expect(screen.queryByRole("button", { name })).toBeNull();
      const before = asked();
      await pass(20_000);
      expect(asked() - before).toBe(4);

      current = page();
      await pass(5000);
      expect(isFree(button(name))).toBe(true);
      expect(section().textContent).not.toContain(REVERSAL_WORDS.checksSwitch);
    },
  );
});

describe("#2598 an answer that comes after the page has moved on", () => {
  it("leaves the button of the prepared page free, and ends the asking", async () => {
    const late = held(() =>
      answer({ reversalId: REVERSAL, version: 1, state: "preparing" }),
    );

    current = summary();
    server.on("POST reversal/prepare", late.reply);
    await openReview(server);
    await press(button(PREPARE));
    expect(isFree(button(REVERSAL_WORDS.preparing))).toBe(false);

    current = confirmable();
    await comeBack();
    expect(isFree(button(CONFIRM))).toBe(true);

    await late.arrives();
    expect(isFree(button(CONFIRM))).toBe(true);
    const before = asked();
    await pass(20_000);
    expect(asked()).toBe(before);
  });

  it("lets a person stop an import reversal that waits", async () => {
    const late = held(() => changed("recorded", 3));

    current = confirmable();
    server.on("POST reversal/confirm", late.reply);
    await openReview(server);
    await press(button(CONFIRM));
    current = running(0, { waiting: "Paused." });
    await comeBack();
    await late.arrives();

    expect(isFree(button("Stop"))).toBe(true);
    const before = asked();
    await pass(20_000);
    expect(asked() - before).toBeLessThan(6);

    server.on("POST reversal/stop", () => changed("stopped", 6));
    await press(button("Stop"));
    expect(server.askedFor("POST reversal/stop")).toHaveLength(1);
  });

  it("lets a person stop it a second time after a colleague resumed it", async () => {
    current = running(40);
    server.on("POST reversal/stop", () => {
      current = ended("stopped", { offers: offering("items", "resume") });

      return changed("stopped", 7);
    });
    await openReview(server);
    await press(button("Stop"));
    await pass(2500);
    expect(isFree(button(REVERSAL_WORDS.resume))).toBe(true);

    current = running(60, { version: 8, stopVersion: 8 });
    await comeBack();
    expect(isFree(button("Stop"))).toBe(true);
    await press(button("Stop"));
    expect(server.askedFor("POST reversal/stop")).toHaveLength(2);
  });

  it("lets a person stop it again when the answer to the first press comes only then", async () => {
    const late = held(() => changed("stopped", 7));

    current = running(40);
    server.on("POST reversal/stop", late.reply);
    await openReview(server);
    await press(button("Stop"));
    current = ended("stopped", { offers: offering("items", "resume") });
    await comeBack();
    current = running(60, { version: 8, stopVersion: 8 });
    await comeBack();
    expect(isFree(button("Stop"))).toBe(true);

    await late.arrives();
    expect(isFree(button("Stop"))).toBe(true);
  });

  it("offers nothing a second time before the state after the press is there", async () => {
    current = confirmable();
    server.on("POST reversal/confirm", () => changed("recorded", 3));
    await openReview(server);
    await press(button(CONFIRM));

    expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
    current = running();
    await pass(2500);
    expect(isFree(button("Stop"))).toBe(true);
  });

  it("says nothing of a refusal before the page is read again, which may settle it", async () => {
    const late = held(() => answer(current));

    current = confirmable();
    await openReview(server);
    server.on("POST reversal/confirm", () => {
      current = running(40);
      server.on("GET reversal", late.reply);

      return refuse("changed_elsewhere");
    });
    await press(button(CONFIRM));
    await pass(500);
    expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
    expect(shownText()).not.toContain(OUTCOMES.changed_elsewhere.reason);

    await late.arrives();
    expect(shownText()).toContain("40 of 1,200 items checked.");
    expect(shownText()).not.toContain(OUTCOMES.changed_elsewhere.reason);
  });

  it("lets a person resume again after a resumed reversal stopped once more", async () => {
    const stopped = (version: number) =>
      running(40, {
        state: "stopped",
        version,
        problem: {
          happened: "Stopped. Items already reversed stay reversed.",
          nextStep: "Resume it to go on with the items that are left.",
        },
        offers: offering("items", "resume"),
      });

    current = stopped(7);
    server.on("POST reversal/resume", () => {
      current = stopped(12);

      return changed("resumed", 8);
    });
    await openReview(server);
    await press(button(REVERSAL_WORDS.resume));
    await pass(2500);

    expect(isFree(button(REVERSAL_WORDS.resume))).toBe(true);
  });
});

describe("#2598 a press that got no answer", () => {
  const pressInVain = async () => {
    await press(button(CONFIRM));
    await pass(10_000);
  };

  const isTold = () =>
    within(section()).queryByText(PAGE_WORDS.notKnown) !== null;

  beforeEach(() => {
    current = confirmable();
    server.on("POST reversal/confirm", offline);
  });

  it.each(PEOPLE)(
    "is still told beside the button when %s comes back to the page, until the next press gets through",
    async (_who, arrive) => {
      arrive();
      await openReview(server);
      await pressInVain();
      expect(isTold()).toBe(true);

      cleanup();
      await pass(HOUR);
      await mountReview(server);
      expect(isTold()).toBe(true);
      expect(timesSaid(PAGE_WORDS.notKnown)).toBe(1);
      expect(shownText()).not.toContain(PAGE_WORDS.maybeLost);

      server.on("POST reversal/confirm", () => changed("recorded", 3));
      await press(button(CONFIRM));
      expect(isTold()).toBe(false);

      cleanup();
      await mountReview(server);
      expect(isTold()).toBe(false);
      expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
    },
  );

  it.each(PEOPLE)(
    "stays told while %s hides the values and shows them again",
    async (_who, arrive) => {
      const sets = hideable(arrive);
      const { hide } = await openReview(server);
      await pressInVain();

      sets(true);
      await hide(true);
      expect(isTold()).toBe(true);

      sets(false);
      await hide(false);
      expect(isTold()).toBe(true);
    },
  );

  it.each<[string, string, () => ReversalAnswer, () => ReversalAnswer, string]>(
    [
      ["Prepare", "prepare", () => summary(), () => preparing(), PREPARE],
      ["Confirm", "confirm", () => confirmable(), () => running(), CONFIRM],
      [
        "Resume",
        "resume",
        () => ended("stopped", { offers: offering("items", "resume") }),
        () => running(40, { version: 8, stopVersion: 8 }),
        REVERSAL_WORDS.resume,
      ],
      [
        "Stop",
        "stop",
        () => running(40),
        () =>
          running(40, {
            state: "stopping",
            version: 6,
            offers: offering("items"),
          }),
        "Stop",
      ],
    ],
  )(
    "is found out by the page itself when %s got through all the same",
    async (_what, sent, before, after, name) => {
      current = before();
      server.on(`POST reversal/${sent}`, offline);
      await openReview(server);
      await press(button(name));
      await pass(3600);
      expect(isTold()).toBe(true);

      current = after();
      await pass(2100);
      expect(isTold()).toBe(false);
      expect(screen.queryByRole("button", { name })).toBeNull();
    },
  );

  it("keeps the page asking for as long as it is told", async () => {
    await openReview(server);
    await pressInVain();
    const before = asked();
    await pass(10_000);
    expect(asked() - before).toBeGreaterThan(3);
    expect(asked() - before).toBeLessThan(7);

    server.on("POST reversal/confirm", () => refuse("changed_elsewhere"));
    await press(button(CONFIRM));
    await pass(500);
    expect(isTold()).toBe(false);
    const after = asked();
    await pass(10_000);
    expect(asked()).toBe(after);
  });

  it("is told no more once the page shows that it got through, not for a moment", async () => {
    const shown: string[] = [];

    await openReview(server);
    await pressInVain();
    cleanup();
    await pass(HOUR);

    current = running(40);
    await mountReview(server, "", false, () => {
      shown.push(shownText());
    });
    expect(shownText()).toContain("40 of 1,200 items checked.");

    current = confirmable();
    await comeBack();
    expect(button(CONFIRM)).toBeDefined();
    expect(shown.join(" ")).not.toContain(PAGE_WORDS.notKnown);
  });

  it("is told no more when the reversal stopped and went on while the person was away", async () => {
    current = running(40);
    server.on("POST reversal/stop", offline);
    await openReview(server);
    await press(button("Stop"));
    await pass(10_000);
    expect(isTold()).toBe(true);

    cleanup();
    current = running(60, { version: 9, stopVersion: 8 });
    await mountReview(server);
    expect(isTold()).toBe(false);
    expect(isFree(button("Stop"))).toBe(true);
  });

  it("is told no more once its page expired, and another button stands there", async () => {
    await openReview(server);
    const pressed = button(CONFIRM);
    await pressInVain();
    expect(document.activeElement).toBe(pressed);

    current = closed(EXPIRED);
    await comeBack();
    expect(shownText()).not.toContain(PAGE_WORDS.notKnown);
    expect(pressed.isConnected).toBe(false);
    expect(button(PREPARE)).not.toBe(document.activeElement);
    expect(document.activeElement?.textContent).toBe("Import reversal");
  });

  it("stays beside Stop, and leaves the place there, while items are reversed", async () => {
    current = running(40);
    server.on("POST reversal/stop", offline);
    await openReview(server);
    const stop = button("Stop");
    await press(stop);
    await pass(10_000);
    expect(isTold()).toBe(true);

    current = running(80, { version: 6 });
    await pass(2100);
    expect(shownText()).toContain("80 of 1,200 items checked.");
    expect(isTold()).toBe(true);
    expect(document.activeElement).toBe(stop);
  });

  it("isn't told to a person who lost the right to see it and got it back", async () => {
    await openReview(server);
    await pressInVain();

    server.on("GET", () => refuse("access_refused"));
    server.on("GET reversal", () => refuse("access_refused"));
    await comeBack();
    expect(shownText()).not.toContain(PAGE_WORDS.notKnown);
    cleanup();

    server.shows(finished());
    server.on("GET reversal", () => answer(current));
    await mountReview(server);
    expect(button(CONFIRM)).toBeDefined();
    expect(shownText()).not.toContain(PAGE_WORDS.notKnown);
  });
});

describe("#2598 a Stop that came after somebody had stopped and resumed the reversal", () => {
  const again = (checked: number, version: number) =>
    running(checked, { version, stopVersion: 8 });

  const CASES = [
    {
      how: "refused",
      reply: () => refuse("changed_elsewhere"),
      said: OUTCOMES.changed_elsewhere.reason,
      focused: OUTCOMES.changed_elsewhere.reason,
    },
    {
      how: "refused for a reason which is over",
      reply: () => refuse("access_refused"),
      said: PAGE_WORDS.notDone,
      focused: PAGE_WORDS.notDone,
    },
    {
      how: "never answered",
      reply: offline,
      said: PAGE_WORDS.notKnown,
      focused: "Import reversal",
    },
  ] as const;

  const stopInVain = async ({ reply }: (typeof CASES)[number]) => {
    current = running(40);
    server.on("POST reversal/stop", () => {
      current = again(60, 9);

      return reply();
    });
    await openReview(server);
    await press(button("Stop"));
    await pass(6000);
  };

  it.each(CASES)(
    "is told once beside a free Stop when it was $how, while the reversal goes on",
    async (each) => {
      await stopInVain(each);
      expect(timesSaid(each.said)).toBe(1);
      expect(isFree(button("Stop"))).toBe(true);
      expect(document.activeElement?.textContent).toContain(each.focused);

      current = again(80, 10);
      await pass(4100);
      expect(shownText()).toContain("80 of 1,200 items checked.");
      expect(timesSaid(each.said)).toBe(1);
    },
  );

  it.each(CASES)(
    "is told no more with the next press when it was $how",
    async (each) => {
      await stopInVain(each);

      server.on("POST reversal/stop", () => {
        current = ended("stopped", { offers: offering("items", "resume") });

        return changed("stopped", 11);
      });
      await press(button("Stop"));
      await pass(2100);
      expect(isFree(button(REVERSAL_WORDS.resume))).toBe(true);
      expect(timesSaid(each.said)).toBe(0);
    },
  );

  it.each(CASES)(
    "is told no more once nothing is left to stop when it was $how",
    async (each) => {
      await stopInVain(each);

      current = ended("finished");
      await pass(2100);
      expect(timesSaid(each.said)).toBe(0);

      current = running(60, { version: 20, stopVersion: 18 });
      await comeBack();
      expect(timesSaid(each.said)).toBe(0);
    },
  );

  it.each(CASES.flatMap((each) => WAYS.map((way) => ({ ...each, way }))))(
    "is still told to a person who $way.0 before it was $how",
    async ({ reply, said, way: [, go] }) => {
      const late = held(reply);
      const sets = hideable(() => undefined);

      current = running(40);
      server.on("POST reversal/stop", late.reply);
      const page = await openReview(server);
      await press(button("Stop"));
      current = again(60, 9);
      await go(page, sets);
      expect(isFree(button("Stop"))).toBe(true);
      expect(timesSaid(said)).toBe(0);

      await late.arrives();
      await pass(6000);
      expect(timesSaid(said)).toBe(1);
      expect(isFree(button("Stop"))).toBe(true);
    },
  );

  it.each(CASES)(
    "says nothing when it was $how, but somebody else's Stop came first",
    async ({ reply, said }) => {
      const shown: string[] = [];

      current = running(40);
      server.on("POST reversal/stop", () => {
        current = running(40, {
          state: "stopping",
          version: 6,
          offers: offering("items"),
        });

        return reply();
      });
      await mountReview(server, "", false, () => {
        shown.push(shownText());
      });
      await press(button("Stop"));
      await pass(6000);
      expect(section().textContent).toContain(REVERSAL_WORDS.stopping);
      expect(shown.join(" ")).not.toContain(said);
    },
  );

  it("says nothing and keeps Stop free when it had got through before", async () => {
    const late = held(() => changed("stopped", 7));

    current = running(40);
    server.on("POST reversal/stop", late.reply);
    await openReview(server);
    await press(button("Stop"));
    current = again(60, 9);
    await comeBack();

    await late.arrives();
    await pass(6000);
    expect(isFree(button("Stop"))).toBe(true);
    expect(within(section()).queryByRole("alert")).toBeNull();
  });
});

describe("#2598 a refusal that comes while the person is somewhere else", () => {
  const { reason } = OUTCOMES.changed_elsewhere;

  it.each(
    PEOPLE.flatMap(([who, arrive]) =>
      (["kept", "gone"] as const).map((page) => [who, page, arrive] as const),
    ),
  )(
    "is told to %s at its own place when they come back (page %s)",
    async (_who, page, arrive) => {
      const late = held(() => refuse("changed_elsewhere"));

      arrive();
      current = confirmable();
      server.on("POST reversal/confirm", late.reply);
      const { turn } = await openReview(server);
      await press(button(CONFIRM));

      if (page === "gone") {
        cleanup();
      } else {
        await turn("hidden");
      }

      await late.arrives();

      await (page === "gone" ? mountReview(server) : turn("visible"));
      await pass(500);
      expect(within(section()).getByText(reason)).toBeDefined();
      expect(timesSaid(reason)).toBe(1);
      expect(shownText()).not.toContain(PAGE_WORDS.maybeLost);
      expect(isFree(button(CONFIRM))).toBe(true);
    },
  );

  it.each(PEOPLE)(
    "says to %s that the session had ended, and not to sign in again",
    async (_who, arrive) => {
      let isSignedOut = false;

      current = confirmable();
      server.on("GET reversal", () =>
        isSignedOut ? refuse("sign_in_needed") : answer(current),
      );
      server.on("POST reversal/confirm", () => {
        isSignedOut = true;
        server.on("GET", () => refuse("sign_in_needed"));

        return refuse("sign_in_needed");
      });
      arrive();
      await openReview(server);
      await press(button(CONFIRM));
      await pass(500);
      cleanup();

      isSignedOut = false;
      server.shows(finished());
      arrive();
      await mountReview(server);

      expect(
        within(section()).getByText(COLUMN_WORDS.signedOutBefore),
      ).toBeDefined();
      expect(shownText()).not.toContain(OUTCOMES.sign_in_needed.reason);
      expect(shownText()).not.toContain(PAGE_WORDS.maybeLost);
      expect(isFree(button(CONFIRM))).toBe(true);
    },
  );
});

describe("#2598 a press that is still on its way", () => {
  const cases = PEOPLE.flatMap(([who, arrive]) =>
    WAYS.map(([what, go]) => [who, what, arrive, go] as const),
  );

  it.each(cases)(
    "can't be pressed again by %s who %s, and its answer shows at once",
    async (_who, _what, arrive, go) => {
      const late = held(() => changed("recorded", 3));

      current = confirmable();
      server.on("POST reversal/confirm", late.reply);
      const sets = hideable(arrive);
      const page = await openReview(server);
      await press(button(CONFIRM));
      await go(page, sets);

      const waiting = button(REVERSAL_WORDS.starting);
      expect(isFree(waiting)).toBe(false);
      await press(waiting);
      expect(server.askedFor("POST reversal/confirm")).toHaveLength(1);

      current = running(40);
      await late.arrives();
      expect(isFree(button("Stop"))).toBe(true);
    },
  );

  it("is not asked about while it is still on its way", async () => {
    const late = held(() => changed("recorded", 3));

    current = confirmable();
    server.on("POST reversal/confirm", late.reply);
    await openReview(server);
    await press(button(CONFIRM));
    const before = asked();
    await pass(20_000);
    expect(asked()).toBe(before);
    expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
  });

  it.each(cases)(
    "is asked about every two seconds after %s who %s, until its state is there",
    async (_who, _what, arrive, go) => {
      const late = held(() => changed("recorded", 3));

      current = confirmable();
      server.on("POST reversal/confirm", late.reply);
      const sets = hideable(arrive);
      const page = await openReview(server);
      await press(button(CONFIRM));
      await go(page, sets);
      await late.arrives();
      expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);

      current = running(40);
      await pass(2100);
      expect(isFree(button("Stop"))).toBe(true);
    },
  );

  it.each(cases)(
    "is refused for %s who %s only after the page was read again",
    async (_who, _what, arrive, go) => {
      const { reason } = OUTCOMES.changed_elsewhere;
      const refused = held(() => refuse("changed_elsewhere"));
      const read = held(() => answer(current));

      current = confirmable();
      server.on("POST reversal/confirm", refused.reply);
      const sets = hideable(arrive);
      const page = await openReview(server);
      await press(button(CONFIRM));
      await go(page, sets);

      server.on("GET reversal", read.reply);
      await refused.arrives();
      expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
      expect(shownText()).not.toContain(reason);

      await read.arrives();
      expect(isFree(button(CONFIRM))).toBe(true);
      expect(timesSaid(reason)).toBe(1);
    },
  );

  it("keeps the place of a button that goes meanwhile", async () => {
    const late = held(() => refuse("access_refused"));

    current = summary();
    server.on("POST reversal/prepare", late.reply);
    await openReview(server);
    await press(button(PREPARE));

    current = summary({ offers: offering() });
    await comeBack();
    expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();
    expect(section().contains(document.activeElement)).toBe(true);

    await late.arrives();
    expect(timesSaid(OUTCOMES.access_refused.reason)).toBe(1);
    expect(section().contains(document.activeElement)).toBe(true);
  });
});

describe("#2598 an earlier press that is answered after a newer one", () => {
  const pressBoth = async (answered: () => Promise<Response>) => {
    current = summary();
    server.on("POST reversal/prepare", answered);
    await openReview(server);
    await press(button(PREPARE));
    current = confirmable();
    await comeBack();
    await press(button(CONFIRM));
  };

  it("leaves the newer one busy, and the page asking, until its state is there", async () => {
    const late = held(() =>
      answer({ reversalId: REVERSAL, version: 1, state: "preparing" }),
    );

    server.on("POST reversal/confirm", () => {
      server.on("GET reversal", () => refuse("temporarily_unavailable"));

      return changed("recorded", 3);
    });
    await pressBoth(late.reply);
    expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);

    await late.arrives();
    expect(isFree(button(REVERSAL_WORDS.starting))).toBe(false);
    const before = asked();
    await pass(10_000);
    expect(asked() - before).toBeGreaterThan(3);
  });

  it("leaves the notice that no answer came to the newer one", async () => {
    const late = held(() => refuse("changed_elsewhere"));

    server.on("POST reversal/confirm", offline);
    await pressBoth(late.reply);
    await pass(10_000);
    expect(timesSaid(PAGE_WORDS.notKnown)).toBe(1);

    await late.arrives();
    expect(timesSaid(PAGE_WORDS.notKnown)).toBe(1);
    expect(shownText()).not.toContain(OUTCOMES.changed_elsewhere.reason);
  });
});

describe("#2589 a press that was refused for a reason which is over", () => {
  const OFF = OUTCOMES.import_reversal_off;
  const WRITING = OUTCOMES.reversal_still_writing;

  const OFF_FOR_NOW = {
    problem: { happened: OFF.reason, nextStep: OFF.nextStep },
    hint: null,
  };

  const RESUME_IT = "Resume it to go on with the items that are left.";

  const stoppedWith = (
    nextStep: string,
    offers: ReversalAnswer["offers"],
  ): ReversalAnswer =>
    ended("stopped", {
      problem: {
        happened: "Stopped. Items already reversed stay reversed.",
        nextStep,
      },
      offers,
    });

  const CASES = [
    {
      what: "Prepare, while the import saves rows",
      code: "reversal_still_writing",
      said: WRITING.reason,
      address: "POST reversal/prepare",
      name: PREPARE,
      offered: summary(),
      barred: summary({
        waiting: REVERSAL_WORDS.stillSaving,
        offers: offering(),
      }),
    },
    {
      what: "Prepare, while reversal is switched off",
      code: "import_reversal_off",
      said: OFF.reason,
      address: "POST reversal/prepare",
      name: PREPARE,
      offered: summary(),
      barred: summary({ ...OFF_FOR_NOW, offers: offering() }),
    },
    {
      what: "Prepare on a closed page, while the import saves rows",
      code: "reversal_still_writing",
      said: WRITING.reason,
      address: "POST reversal/prepare",
      name: PREPARE,
      offered: closed(EXPIRED),
      barred: closed(
        { ...EXPIRED, nextStep: `${WRITING.reason} ${WRITING.nextStep}` },
        { waiting: REVERSAL_WORDS.stillSaving, offers: offering() },
      ),
    },
    {
      what: "Prepare on a closed page, while reversal is switched off",
      code: "import_reversal_off",
      said: OFF.reason,
      address: "POST reversal/prepare",
      name: PREPARE,
      offered: closed(EXPIRED),
      barred: closed(
        { ...EXPIRED, nextStep: `${OFF.reason} ${OFF.nextStep}` },
        { offers: offering() },
      ),
    },
    {
      what: "Confirm, while reversal is switched off",
      code: "import_reversal_off",
      said: OFF.reason,
      address: "POST reversal/confirm",
      name: CONFIRM,
      offered: confirmable(),
      barred: confirmable({
        ...OFF_FOR_NOW,
        confirm: null,
        offers: offering("items"),
      }),
    },
    {
      what: "Resume, while reversal is switched off",
      code: "import_reversal_off",
      said: OFF.reason,
      address: "POST reversal/resume",
      name: REVERSAL_WORDS.resume,
      offered: stoppedWith(RESUME_IT, offering("items", "resume")),
      barred: stoppedWith(`${OFF.reason} ${OFF.nextStep}`, offering("items")),
    },
    {
      what: "Stop, by a person who lost the right while another job is in front",
      code: "access_refused",
      said: OUTCOMES.access_refused.reason,
      address: "POST reversal/stop",
      name: REVERSAL_WORDS.stop,
      offered: running(0, { waiting: REVERSAL_WORDS.paused }),
      barred: running(0, {
        waiting: REVERSAL_WORDS.paused,
        offers: offering("items"),
      }),
    },
  ] as const;

  const pressRefused = async ({
    code,
    address,
    name,
    offered,
    barred,
  }: (typeof CASES)[number]) => {
    current = offered;
    server.on(address, () => {
      current = barred;

      return refuse(code);
    });
    await openReview(server);
    await press(button(name));
  };

  it.each(CASES)(
    "says it once while the button is gone, and no more when it is back: $what",
    async (each) => {
      await pressRefused(each);
      expect(screen.queryByRole("button", { name: each.name })).toBeNull();
      expect(timesSaid(each.said)).toBe(1);
      expect(section().contains(document.activeElement)).toBe(true);

      current = each.offered;
      await comeBack();
      expect(isFree(button(each.name))).toBe(true);
      expect(timesSaid(each.said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(0);
    },
  );

  it.each(CASES)(
    "says it once to a person who comes back, until the button is back: $what",
    async (each) => {
      await pressRefused(each);
      cleanup();
      await mountReview(server);
      expect(timesSaid(each.said)).toBe(1);

      cleanup();
      current = each.offered;
      await mountReview(server);
      expect(isFree(button(each.name))).toBe(true);
      expect(timesSaid(each.said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(0);
    },
  );

  it.each(CASES)(
    "asks to try again when the button is free by the time the page was read: $what",
    async ({ code, said, address, name, offered }) => {
      current = offered;
      server.on(address, () => refuse(code));
      await openReview(server);
      await press(button(name));
      expect(isFree(button(name))).toBe(true);
      expect(timesSaid(said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);
      expect(timesSaid(REVERSAL_WORDS.pressAgain)).toBe(1);
      expect(section().contains(document.activeElement)).toBe(true);
    },
  );

  it.each(CASES)(
    "asks a person who was away to try again when the reason is over: $what",
    async ({ code, said, address, name, offered }) => {
      const late = held(() => refuse(code));

      current = offered;
      server.on(address, late.reply);
      await openReview(server);
      await press(button(name));
      cleanup();
      await late.arrives();
      await mountReview(server);
      expect(isFree(button(name))).toBe(true);
      expect(timesSaid(said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);
      expect(timesSaid(REVERSAL_WORDS.pressAgain)).toBe(1);
    },
  );

  it.each(CASES)(
    "goes on asking to try again when the page can't be read later: $what",
    async ({ code, said, address, name, offered }) => {
      current = offered;
      server.on(address, () => refuse(code));
      await openReview(server);
      await press(button(name));
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);

      server.on("GET reversal", offline);
      await comeBack();
      await pass(10_000);
      expect(timesSaid(PAGE_WORDS.notRefreshed)).toBe(1);
      expect(isFree(button(name))).toBe(true);
      expect(timesSaid(said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);
      expect(timesSaid(REVERSAL_WORDS.pressAgain)).toBe(1);
    },
  );

  it.each(CASES)(
    "goes on asking to try again while the values are hidden and shown again: $what",
    async ({ code, said, address, name, offered }) => {
      const sets = hideable(() => undefined);

      current = offered;
      server.on(address, () => refuse(code));

      const { hide } = await openReview(server);
      await press(button(name));
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);

      sets(true);
      await hide(true);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);

      sets(false);
      await hide(false);
      expect(isFree(button(name))).toBe(true);
      expect(timesSaid(said)).toBe(0);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);
      expect(timesSaid(REVERSAL_WORDS.pressAgain)).toBe(1);
    },
  );

  it.each(CASES)(
    "says nothing about it any more once the button goes after that: $what",
    async ({ code, said, address, name, offered }) => {
      const without = { ...offered, offers: offering() };

      current = without;
      await openReview(server);
      const neverPressed = sectionText();
      cleanup();

      current = offered;
      server.on(address, () => refuse(code));
      await openReview(server);
      await press(button(name));
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(1);

      const passing = textsInPassing();
      current = without;
      await comeBack();
      expect(screen.queryByRole("button", { name })).toBeNull();
      expect(sectionText()).toBe(neverPressed);

      const seen = passing();
      expect(seen).toContain(PAGE_WORDS.notDone);
      expect(seen).not.toContain(said);

      current = offered;
      await comeBack();
      expect(isFree(button(name))).toBe(true);
      expect(timesSaid(PAGE_WORDS.notDone)).toBe(0);
    },
  );

  it("keeps the reason beside the button while the page can't be read again", async () => {
    current = summary();
    server.on("POST reversal/prepare", () => {
      server.on("GET reversal", offline);

      return refuse("import_reversal_off");
    });
    await openReview(server);
    await press(button(PREPARE));
    await pass(10_000);
    expect(isFree(button(PREPARE))).toBe(true);
    expect(timesSaid(OFF.reason)).toBe(1);
    expect(timesSaid(PAGE_WORDS.notDone)).toBe(0);
  });

  it("goes on saying that no answer came when the button was gone for a while", async () => {
    current = summary();
    server.on("POST reversal/prepare", offline);
    await openReview(server);
    await press(button(PREPARE));
    await pass(10_000);

    current = summary({ offers: offering() });
    await comeBack();
    expect(timesSaid(PAGE_WORDS.notKnown)).toBe(1);

    current = summary();
    await comeBack();
    expect(isFree(button(PREPARE))).toBe(true);
    expect(timesSaid(PAGE_WORDS.notKnown)).toBe(1);
  });
});

describe("#2598 a session that ends while a press is on its way", () => {
  it.each(PEOPLE)(
    "asks %s to sign in again, and then says what became of the press",
    async (_who, arrive) => {
      const signedOut = () => refuse("sign_in_needed");

      arrive();
      current = confirmable();
      await openReview(server);
      server.on("POST reversal/confirm", () => {
        server.on("GET reversal", signedOut);

        return signedOut();
      });
      await press(button(CONFIRM));
      await pass(500);
      expect(timesSaid(OUTCOMES.sign_in_needed.reason)).toBe(1);
      expect(shownText()).not.toContain(OUTCOMES.access_refused.reason);

      server.on("GET reversal", () => answer(current));
      await press(button(PAGE_WORDS.tryAgain));
      await pass(500);
      expect(isFree(button(CONFIRM))).toBe(true);
      expect(timesSaid(COLUMN_WORDS.signedOutBefore)).toBe(1);
      expect(shownText()).not.toContain(OUTCOMES.sign_in_needed.reason);
    },
  );
});

describe("#2589 a Prepare that didn't happen on a closed page", () => {
  it("says once what stands in the way", async () => {
    const { reason, nextStep } = OUTCOMES.import_reversal_off;

    current = closed(EXPIRED);
    server.on("POST reversal/prepare", () => {
      current = closed(
        { ...EXPIRED, nextStep: `${reason} ${nextStep}` },
        { offers: offering() },
      );

      return refuse("import_reversal_off");
    });
    await openReview(server);
    await press(button(PREPARE));

    expect(section().textContent).toContain("This page expired.");
    expect(timesSaid(reason)).toBe(1);
    expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();
    expect(document.activeElement?.textContent).toBe("Import reversal");
  });

  it("says that no answer came, also when it can't be pressed any more", async () => {
    current = closed(EXPIRED);
    server.on("POST reversal/prepare", offline);
    await openReview(server);
    await press(button(PREPARE));
    await pass(10_000);
    expect(screen.getByText(PAGE_WORDS.notKnown)).toBeDefined();

    current = closed(EXPIRED, { offers: offering() });
    await comeBack();
    expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();
    expect(screen.getByText(PAGE_WORDS.notKnown)).toBeDefined();
  });
});

describe("#2589 a page that stays open until its time is over", () => {
  it("says by itself that a prepared page expired, after few questions", async () => {
    current = confirmable({ changesAt: inHours(2) });
    await openReview(server);
    const before = asked();
    await pass(2 * HOUR - 60_000);
    expect(asked() - before).toBeLessThan(3);
    expect(button(CONFIRM)).toBeDefined();

    current = closed(EXPIRED);
    await pass(61_000);
    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
    expect(section().textContent).toContain("This page expired.");
    expect(button(PREPARE)).toBeDefined();
  });

  it("says by itself that the time to reverse is over", async () => {
    current = summary({ changesAt: inHours(30) });
    await openReview(server);
    await pass(30 * HOUR - 60_000);
    expect(asked()).toBeLessThan(35);

    current = summary({ hint: null, offers: offering() });
    await pass(61_000);
    expect(shownText()).not.toContain("You can reverse this import until");
    expect(screen.queryByRole("button", { name: PREPARE })).toBeNull();

    const before = asked();
    await pass(10 * HOUR);
    expect(asked()).toBe(before);
  });

  it("asks seldom while the time to reverse ends weeks from now", async () => {
    current = summary({ changesAt: inHours(27 * 24) });
    await openReview(server);
    const before = asked();
    await pass(10_000);
    expect(asked()).toBe(before);
    await pass(5 * HOUR);
    expect(asked() - before).toBe(5);
  });

  it("asks every five seconds at most while the two clocks differ", async () => {
    current = confirmable({ changesAt: inHours(-1) });
    await openReview(server);
    const before = asked();
    await pass(60_000);
    expect(asked() - before).toBeGreaterThan(5);
    expect(asked() - before).toBeLessThan(13);
  });

  it("goes on reading every two seconds while it is prepared", async () => {
    current = { ...preparing(), changesAt: inHours(40) };
    await openReview(server);
    const before = asked();
    await pass(10_500);
    expect(asked() - before).toBe(5);
  });
});
