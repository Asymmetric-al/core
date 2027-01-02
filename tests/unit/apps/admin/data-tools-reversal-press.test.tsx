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
      expect(button(CONFIRM)).toBeDefined();
    },
  );

  it.each(PEOPLE)(
    "stays told while %s hides the values and shows them again",
    async (_who, arrive) => {
      let hidden = false;
      const flag = () => (hidden ? { valuesHidden: true as const } : {});

      server.on("GET", () => answer(finished({ hidden })));
      arrive();
      server.on("GET reversal", () => answer({ ...current, ...flag() }));
      const { hide } = await openReview(server);
      await pressInVain();

      hidden = true;
      await hide(true);
      expect(isTold()).toBe(true);

      hidden = false;
      await hide(false);
      expect(isTold()).toBe(true);
    },
  );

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
