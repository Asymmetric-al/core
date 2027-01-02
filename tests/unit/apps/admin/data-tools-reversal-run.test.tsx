// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { ReversalAnswer } from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import { REVERSAL_WORDS } from "../../../../packages/api/src/admin/imports-migration/reversal-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import {
  answer,
  button,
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
  COUNTS,
  countsOf,
  ended,
  finished,
  itemOf,
  itemsPage,
  mountPage,
  offering,
  onPhone,
  part,
  region,
  REVERSAL,
  running,
  shownText,
  summary,
  UNTIL,
} from "./reversal-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let server: ReviewServer;
let current: ReversalAnswer;

const section = () => region("Import reversal");

const buttonsIn = () =>
  within(section())
    .getAllByRole("button")
    .map(({ textContent }) => textContent);

const describedBy = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

const changed = (
  outcome: "recorded" | "resumed" | "stopped",
  version: number,
) => answer({ outcome, reversalId: REVERSAL, version });

const spoken = () => server.spoken.join(" ");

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

describe("#2598 confirming an import reversal", () => {
  it("names the result on the button and says beforehand what can't be done afterwards", async () => {
    current = confirmable();
    await openReview(server);

    expect(buttonsIn()).toEqual(["Show each item", CONFIRM]);
    expect(describedBy(button(CONFIRM))).toBe(
      "Once you confirm, you can't resume this import or review its held rows. We'll check each item again.",
    );
  });

  it("takes one press, sends the numbers that were shown, and goes on by itself", async () => {
    current = confirmable();
    server.on("POST reversal/confirm", () => {
      current = running();

      return changed("recorded", 3);
    });
    await openReview(server);
    const before = server.askedFor("GET").length;
    await press(button(CONFIRM));

    const [sent, ...others] = server.askedFor("POST reversal/confirm");
    expect(others).toEqual([]);
    expect(sent?.sent).toEqual({
      operationId: expect.any(String) as unknown,
      reversalId: REVERSAL,
      expectedVersion: 2,
      expectedImportRevision: 7,
      counts: COUNTS,
    });

    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
    expect(within(section()).getByRole("progressbar")).toBeDefined();
    expect(document.activeElement?.textContent).toBe("Import reversal");
    expect(server.askedFor("GET").length).toBeGreaterThan(before);
    await pass(1500);
    expect(spoken()).toContain("Reversing. 0 of 1,200 items checked.");
  });

  it("sends the same press again after a lost answer, and never two", async () => {
    let isLost = true;

    current = confirmable();
    server.on("POST reversal/confirm", async () => {
      if (isLost) {
        isLost = false;

        return await Promise.reject(new Error("The connection was cut."));
      }

      current = running();

      return changed("recorded", 3);
    });
    await openReview(server);
    const pressed = button(CONFIRM);
    fireEvent.click(pressed);
    await pass(0);
    expect(pressed.textContent).toBe("Starting the import reversal…");
    expect(pressed.getAttribute("aria-disabled")).toBe("true");
    expect(pressed.hasAttribute("disabled")).toBe(false);
    fireEvent.click(pressed);
    await pass(5000);

    const sent = server
      .askedFor("POST reversal/confirm")
      .map(({ sent: { operationId } }) => operationId);

    expect(sent).toHaveLength(2);
    expect(new Set(sent).size).toBe(1);
    expect(within(section()).getByRole("progressbar")).toBeDefined();
  });

  it.each([
    "changed_elsewhere",
    "reversal_already_confirmed",
    "reversal_expired",
    "reversal_out_of_date",
  ] as const)("names one next step after %s and reads again", async (code) => {
    current = confirmable();
    server.on("POST reversal/confirm", () => refuse(code));
    await openReview(server);
    const before = server.askedFor("GET reversal").length;
    await press(button(CONFIRM));

    expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
    expect(screen.getByText(OUTCOMES[code].nextStep)).toBeDefined();
    expect(server.askedFor("GET reversal").length).toBeGreaterThan(before);
  });

  it("lets the list of imports read its second label again", async () => {
    const list = ["data-tools", "imports-list", false, ""];

    current = confirmable();
    server.on("POST reversal/confirm", () => {
      current = running();

      return changed("recorded", 3);
    });
    await openReview(server);
    getQueryClient().setQueryData(list, { rows: [] });
    await press(button(CONFIRM));

    expect(getQueryClient().getQueryState(list)?.isInvalidated).toBe(true);
  });

  it.each([
    ["a person who sees the import", () => openReview(server)],
    [
      "a person who can only reverse",
      async () => {
        server.on("GET", () => refuse("access_refused"));
        await mountPage();
      },
    ],
  ])(
    "offers it no second time while the new state can't be read, and goes on by itself (%s)",
    async (_who, open) => {
      let isDown = false;

      current = confirmable();
      server.on("GET reversal", () =>
        isDown ? refuse("temporarily_unavailable") : answer(current),
      );
      server.on("POST reversal/confirm", () => {
        isDown = true;
        current = running();

        return changed("recorded", 3);
      });
      await open();
      await press(button(CONFIRM));

      const waits = button(REVERSAL_WORDS.starting);
      expect(waits.getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.getByText(OUTCOMES.temporarily_unavailable.reason),
      ).toBeDefined();
      fireEvent.click(waits);
      await pass(6000);
      expect(server.askedFor("POST reversal/confirm")).toHaveLength(1);
      expect(button(REVERSAL_WORDS.starting)).toBeDefined();

      isDown = false;
      await pass(2100);
      expect(within(section()).getByRole("progressbar")).toBeDefined();
      expect(button("Stop")).toBeDefined();
    },
  );

  it("drops the refusal once the page shows another state", async () => {
    current = confirmable();
    server.on("POST reversal/confirm", () => {
      current = running(40);

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button(CONFIRM));

    expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
    expect(shownText()).toContain("40 of 1,200 items checked. 40 changed.");
  });

  it("needs no typed phrase, no second person and no further question", async () => {
    current = confirmable();
    await openReview(server);

    expect(within(section()).queryByRole("textbox")).toBeNull();
    expect(button(CONFIRM).getAttribute("aria-haspopup")).toBeNull();
    expect(shownText()).not.toMatch(/type |approve/i);
  });

  it("isn't there when nothing was changed by the import", async () => {
    current = confirmable({ confirm: null, offers: offering() });
    await openReview(server);

    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
    expect(shownText()).not.toContain(REVERSAL_WORDS.closesImport);
  });
});

describe("#2598 an import reversal that runs", () => {
  it("shows real progress, asks again every two seconds, and lets a person stop it", async () => {
    current = running(300);
    server.on("POST reversal/stop", () => {
      current = running(500, {
        state: "stopping",
        offers: offering("items"),
      });

      return changed("stopped", 6);
    });
    await openReview(server);

    const bar = within(section()).getByRole("progressbar", {
      name: "Progress of the import reversal",
    });

    expect(bar.getAttribute("aria-valuenow")).toBe("25");
    expect(shownText()).toContain("300 of 1,200 items checked. 300 changed.");
    expect(shownText()).toContain("You can leave this page.");
    expect(describedBy(button("Stop"))).toBe(
      "Items already reversed stay reversed.",
    );

    current = running(400);
    await pass(2100);
    expect(shownText()).toContain("400 of 1,200 items checked.");

    await press(button("Stop"));
    expect(server.askedFor("POST reversal/stop")).toMatchObject([
      {
        sent: {
          reversalId: REVERSAL,
          expectedVersion: 3,
          expectedImportRevision: 7,
        },
      },
    ]);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(section().textContent).toContain("Stopping…");

    current = ended("stopped", {
      problem: {
        happened: "Stopped. Items already reversed stay reversed.",
        nextStep: "Resume it to go on with the items that are left.",
      },
    });
    await pass(2100);
    expect(section().textContent).toContain(
      "Stopped. Items already reversed stay reversed.",
    );
  });

  it.each([
    ["Waiting to start, after a People import.", "Reversing. Waiting to start"],
    ["Paused. We'll try again.", "Paused. We'll try again."],
  ])("says “%s” and asks less often", async (waiting, words) => {
    current = running(0);
    await openReview(server);
    current = running(0, { waiting });
    await pass(2100);

    expect(section().textContent).toContain(waiting);
    expect(buttonsIn()).toContain("Stop");
    await pass(500);
    expect(spoken()).toContain(words);

    const before = server.askedFor("GET reversal").length;
    await pass(9900);
    expect(server.askedFor("GET reversal").length - before).toBe(2);
  });

  it("says the start, each quarter and the end once, and nothing in between", async () => {
    current = running(0);
    await openReview(server);

    for (const checked of [40, 290, 310, 330, 620, 640]) {
      current = running(checked);
      await pass(2100);
    }

    current = ended("finished");
    await pass(6000);

    const said = server.spoken.filter((words) =>
      /items checked|Finished/.test(words),
    );

    expect(said).toEqual([
      "Reversing. 310 of 1,200 items checked. 310 changed.",
      "Reversing. 620 of 1,200 items checked. 620 changed.",
      "Finished. Values restored: 1,159. People archived: 37. Stays as it is: 30.",
    ]);
  });

  it.each([
    ["stopped", "Stopped. Items already reversed stay reversed."],
    [
      "failed",
      "This import reversal couldn't be finished. Items already reversed stay reversed.",
    ],
  ] as const)(
    "says once why it is %s, and what it changed until then",
    async (state, happened) => {
      current = running(300);
      await openReview(server);
      current = ended(state, {
        problem: {
          happened,
          nextStep: "Resume it to go on with the items that are left.",
        },
        offers: offering("items", "resume"),
      });
      await pass(6000);

      const said = server.spoken.filter((words) => words.includes(happened));

      expect(said).toHaveLength(1);
      expect(said[0]).toContain("Values restored: 1,159.");
    },
  );

  it("shows the progress without a button to a person who follows along", async () => {
    current = running(300, { offers: offering() });
    await openReview(server);

    expect(within(section()).getByRole("progressbar")).toBeDefined();
    expect(within(section()).queryAllByRole("button")).toEqual([]);
  });

  it("names no value that will become empty and no group as still possible", async () => {
    current = running(300);
    await openReview(server);

    expect(part("Reversed or still to do").textContent).toContain(
      "1,200 items",
    );
    expect(shownText()).not.toContain("will become empty again");
    expect(shownText()).not.toContain("There is nothing to reverse.");
  });

  it("reads the import again when the state changes, so its own buttons go", async () => {
    current = running(300);
    await openReview(server);
    const before = server.askedFor("GET").length;
    await pass(2100);
    expect(server.askedFor("GET")).toHaveLength(before);

    current = ended("finished");
    await pass(2100);
    expect(server.askedFor("GET").length).toBeGreaterThan(before);
  });
});

describe("#2598 the lasting result of an import reversal", () => {
  it.each([
    ["finished", "Finished"],
    ["finished_left", "Finished with items left as they are"],
  ] as const)(
    "stays on the page with its counts (%s)",
    async (state, title) => {
      current = ended(state);
      await openReview(server);

      const banner = screen.getByRole("group", { name: title });
      expect(banner.textContent).toContain("Values restored: 1,159");
      expect(banner.textContent).toContain("People archived: 37");
      expect(banner.textContent).toContain("Stays as it is: 30");

      const before = server.askedFor("GET reversal").length;
      await pass(60_000);
      expect(screen.getByRole("group", { name: title })).toBeDefined();
      expect(server.askedFor("GET reversal")).toHaveLength(before);
      expect(buttonsIn()).toEqual(["Show each item"]);
    },
  );

  it("doesn't say that there was nothing to reverse when every item was left", async () => {
    current = ended("finished_left", {
      counts: countsOf(0, 0, 4, 0, "Reversed"),
    });
    await openReview(server);

    expect(part("Stays as it is").textContent).toContain("4 items");
    expect(shownText()).not.toContain(REVERSAL_WORDS.nothing);
  });

  it("offers nothing that does it again", async () => {
    current = ended("finished");
    await openReview(server);

    expect(shownText()).not.toMatch(/redo|again/i);
  });

  it.each([
    ["stopped", "Stopped. Jo Rivers no longer has permission."],
    [
      "failed",
      "This import reversal couldn't be finished. Items already reversed stay reversed.",
    ],
  ] as const)("goes on with the rest after %s", async (state, happened) => {
    current = ended(state, {
      problem: {
        happened,
        nextStep: "Resume it to go on with the items that are left.",
      },
      offers: offering("items", "resume"),
    });
    server.on("POST reversal/resume", () => {
      current = running(1196);

      return changed("resumed", 8);
    });
    await openReview(server);

    expect(section().textContent).toContain(happened);
    expect(section().textContent).toContain("Values restored: 1,159");
    expect(section().textContent).toContain("1,200 of 1,200 items checked.");
    await press(button("Resume"));

    expect(server.askedFor("POST reversal/resume")).toMatchObject([
      {
        sent: {
          reversalId: REVERSAL,
          expectedVersion: 7,
          expectedImportRevision: 7,
        },
      },
    ]);
    expect(document.activeElement?.textContent).toBe("Import reversal");
    expect(within(section()).getByRole("progressbar")).toBeDefined();
  });

  it("says why a resume was refused, beside what stopped it", async () => {
    current = ended("stopped", {
      problem: {
        happened: "Stopped. Items already reversed stay reversed.",
        nextStep: "Resume it to go on with the items that are left.",
      },
      offers: offering("items", "resume"),
    });
    server.on("POST reversal/resume", () => refuse("changed_elsewhere"));
    await openReview(server);
    await press(button("Resume"));

    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
    expect(section().textContent).toContain(
      "Stopped. Items already reversed stay reversed.",
    );
  });
});

describe("#2598 each item of an import reversal that runs", () => {
  it("keeps one list while batches run, and reads it again once at the end", async () => {
    current = running(300);
    server.on("GET reversal/items", () =>
      answer(itemsPage([itemOf("Ana", { group: "Still to do" })])),
    );
    await openReview(server);
    await press(button("Show each item"));

    const table = within(part("Itemised results")).getByRole("table");
    expect(within(table).getByText("Still to do")).toBeDefined();
    expect(server.askedFor("GET reversal/items")).toMatchObject([
      { query: { reversalId: REVERSAL, version: "3" } },
    ]);

    current = running(600, { version: 9 });
    await pass(6100);
    expect(server.askedFor("GET reversal/items")).toHaveLength(1);

    server.on("GET reversal/items", () =>
      answer(
        itemsPage([
          itemOf("Ana", {
            group: "Reversed",
            happens: "Went back to what it was before the import",
          }),
        ]),
      ),
    );
    current = ended("finished", { version: 10 });
    await pass(4100);
    expect(server.askedFor("GET reversal/items")).toHaveLength(2);
    expect(
      within(part("Itemised results")).getByText(
        "Went back to what it was before the import",
      ),
    ).toBeDefined();
    expect(screen.queryByText("Still to do")).toBeNull();
  });
});

describe("#2598 the note beside the items of an import reversal", () => {
  it("says while it runs that items can move, and no longer at the end", async () => {
    current = running(300);
    server.on("GET reversal/items", () => answer(itemsPage([itemOf("Ana")])));
    await openReview(server);
    expect(shownText()).not.toContain(REVERSAL_WORDS.itemsMove);
    await press(button("Show each item"));
    expect(shownText()).toContain(REVERSAL_WORDS.itemsMove);

    current = running(700, { state: "stopping", offers: offering("items") });
    await pass(2100);
    expect(shownText()).toContain(REVERSAL_WORDS.itemsMove);

    current = ended("finished");
    await pass(2100);
    expect(shownText()).not.toContain(REVERSAL_WORDS.itemsMove);
    expect(shownText()).toContain(REVERSAL_WORDS.itemsNote);
  });
});

describe("#2598 the steps of an import reversal", () => {
  it("keeps two pauses of one minute apart, each with its own moment", async () => {
    const problems = vi.spyOn(console, "error").mockReturnValue(undefined);
    const when = "5 March 2027, 4:00 PM Indochina Time";

    current = running(300, {
      steps: [
        { label: "Paused", when, at: "2027-03-05T09:00:05.1Z", by: null },
        { label: "Paused", when, at: "2027-03-05T09:00:35.4Z", by: null },
        {
          label: "Stopped the import reversal",
          when,
          at: "2027-03-05T09:00:40Z",
          by: "דנה",
        },
      ],
    });
    await openReview(server);

    const steps = within(
      within(section()).getByRole("list", { name: REVERSAL_WORDS.history }),
    ).getAllByRole("listitem");

    expect(
      steps.map((step) => [
        step.textContent,
        step.querySelector("time")?.getAttribute("datetime"),
      ]),
    ).toEqual([
      [`Paused${when}`, "2027-03-05T09:00:05.1Z"],
      [`Paused${when}`, "2027-03-05T09:00:35.4Z"],
      [`דנה: Stopped the import reversal${when}`, "2027-03-05T09:00:40Z"],
    ]);
    expect(steps[2]?.querySelector("bdi")?.textContent).toBe("דנה");
    expect(problems).not.toHaveBeenCalled();
  });
});

describe("#2607 the words of a press", () => {
  const all = offering("items", "stop", "resume");

  it.each([
    ["none", () => summary()],
    ["prepared", () => confirmable()],
    ["running", () => running(300, { offers: all })],
    ["stopping", () => running(300, { state: "stopping", offers: all })],
    ["stopped", () => ended("stopped", { offers: all })],
    ["failed", () => ended("failed", { offers: all })],
    ["finished", () => ended("finished")],
    ["finished_left", () => ended("finished_left")],
  ])(
    "say what happens, and never “reverse” or “undo” (%s)",
    async (_, shows) => {
      current = shows();
      await openReview(server);

      const presses = ["button", "link"].flatMap((role) =>
        screen.queryAllByRole(role).map(({ textContent }) => textContent),
      );

      expect(presses).not.toEqual([]);
      expect(
        presses.filter((words) =>
          /\b(?:reverse|undo|void|refund)\b/i.test(words),
        ),
      ).toEqual([]);
    },
  );
});

describe("#2607 the second label beside the status", () => {
  it.each([
    [confirmable(), "prepared", "Reversal prepared"],
    [running(), "reversing", "Reversing"],
    [ended("finished"), "reversed", "Reversed"],
    [ended("finished_left"), "partly_reversed", "Partly reversed"],
    [ended("stopped"), "partly_reversed", "Partly reversed"],
    [ended("failed"), "partly_reversed", "Partly reversed"],
  ])("has a colour, an icon and words (%#)", async (answered, code, words) => {
    current = answered;
    await openReview(server);

    const status = document.querySelector('[data-status="done"]');
    const label = document.querySelector(`[data-reversal="${code}"]`);
    expect(status?.nextElementSibling).toBe(label);
    expect(label?.textContent).toBe(words);
    expect(label?.querySelector("svg")).not.toBeNull();
    expect(label?.getAttribute("data-variant")).toBe(
      {
        prepared: "outline",
        reversing: "info",
        reversed: "success",
        partly_reversed: "warning",
      }[code],
    );
    expect(status?.textContent).toBe("Done");
  });

  it("isn't there while none was prepared", async () => {
    current = summary();
    await openReview(server);

    expect(document.querySelector("[data-reversal]")).toBeNull();
  });
});

describe("#2601 until when an import can be reversed", () => {
  const LINE = `You can reverse this import until ${UNTIL} (in 27 days).`;

  it("is told to everybody who sees the import, with the time that is left", async () => {
    current = summary({ offers: offering() });
    server.shows(
      finished({ reversalDeadline: UNTIL, reversalHint: "in 27 days" }),
    );
    await openReview(server);

    expect(shownText()).toContain(LINE);
    expect(
      screen.queryByRole("button", { name: "Prepare reversal" }),
    ).toBeNull();
    expect(server.askedFor("GET")).toHaveLength(1);
  });

  it("is told from the import itself while nobody can read its reversal", async () => {
    server.on("GET reversal", () => refuse("temporarily_unavailable"));
    server.shows(
      finished({ reversalDeadline: UNTIL, reversalHint: "in 27 days" }),
    );
    await openReview(server);

    expect(shownText()).toContain(LINE);
  });

  it.each([
    ["it is over or somebody confirmed", null, { reversalHint: null }],
    [
      "nobody can reverse an import here",
      "in 27 days",
      { reversalHint: "in 27 days", reversal: undefined },
    ],
  ])("isn't promised when %s", async (_when, hint, changes) => {
    current = summary({ hint, offers: offering() });
    server.shows(finished({ reversalDeadline: UNTIL, ...changes }));
    await openReview(server);

    expect(shownText()).not.toContain("You can reverse this import until");
  });

  const open = { reversalDeadline: UNTIL, reversalHint: "in 27 days" };

  it("isn't promised beside a reversal that a colleague started meanwhile, and the import is read again", async () => {
    current = running(300);
    server.shows(finished(open));
    await openReview(server);

    expect(within(section()).getByRole("progressbar")).toBeDefined();
    expect(shownText()).not.toContain("You can reverse this import until");
    expect(server.askedFor("GET")).toHaveLength(2);
    await pass(10_000);
    expect(server.askedFor("GET")).toHaveLength(2);
  });

  it("is told with the time that is left now, also a day later", async () => {
    current = summary();
    server.shows(finished(open));
    await openReview(server);
    expect(shownText()).toContain(LINE);

    current = summary({ hint: "in 26 days" });
    await comeBack();
    expect(shownText()).toContain(
      `You can reverse this import until ${UNTIL} (in 26 days).`,
    );
    expect(shownText()).not.toContain("in 27 days");
  });

  it("is told to a person who can only reverse", async () => {
    server.on("GET", () => refuse("access_refused"));
    current = summary();
    await mountPage();

    expect(shownText()).toContain(LINE);
  });
});

describe("#2598 a person who can only reverse", () => {
  beforeEach(() => {
    server.on("GET", () => refuse("access_refused"));
  });

  it("keeps the name on the page after a press was refused", async () => {
    current = confirmable();
    server.on("POST reversal/confirm", () => refuse("changed_elsewhere"));
    await mountPage();
    await press(button(CONFIRM));

    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
    expect(shownText()).toContain("Spring letters");
  });

  it("follows it to its end", async () => {
    current = running(300);
    await mountPage();
    current = ended("finished");
    await pass(2100);

    expect(screen.getByRole("group", { name: "Finished" })).toBeDefined();
    expect(shownText()).toContain("Spring letters");
  });
});

describe("#2598 losing the right while it runs", () => {
  it("takes the progress and the buttons off the screen", async () => {
    current = running(300);
    await openReview(server);
    server.on("GET reversal", () => refuse("access_refused"));
    await comeBack();

    expect(shownText()).not.toContain("300 of 1,200");
    expect(document.querySelector("[data-reversal]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("asks no more after the refusal, and goes on asking after an outage", async () => {
    const asked = () => server.askedFor("GET reversal").length;

    current = running(300);
    await openReview(server);
    server.on("GET reversal", () => refuse("temporarily_unavailable"));
    await pass(2100);
    const duringOutage = asked();
    await pass(10_000);
    expect(asked()).toBeGreaterThan(duringOutage);

    server.on("GET reversal", () => refuse("access_refused"));
    await pass(10_000);
    const afterRefusal = asked();
    await pass(30_000);
    await comeBack();
    expect(asked()).toBe(afterRefusal);
  });
});
