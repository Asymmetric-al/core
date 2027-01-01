// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  COLUMN_WORDS,
  CORRECTION_WORDS,
  MODE_WORDS,
  PAGE_WORDS,
  STEP_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import {
  answer,
  button,
  CHOICES,
  choiceIn,
  decided,
  groupsOf,
  importWith,
  mountReview,
  openReview,
  pageOf,
  pass,
  plainRow,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
  waitingRow,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CONFIRM = "Add 1 person";
const LEAVE_OUT = "Leave out row 4";
const COMPANY = "Company Use as Employer";
const FIXING = "?group=needs_fixing";

type Columns = NonNullable<ImportAnswer["columnModes"]>;

type Page = Awaited<ReturnType<typeof openReview>>;

const COLUMNS: Columns = [
  {
    column: 2,
    header: "Company",
    label: "Employer",
    mode: "fill_empty",
    modes: ["fill_empty", "ignore"],
    mayChoose: true,
    note: null,
    changes: null,
    clear: {
      isOn: false,
      isConfirmed: false,
      values: null,
      since: null,
      words: null,
      note: null,
      may: ["add"],
    },
  },
];

const viewAt = (revision: number, changes: Partial<ImportAnswer> = {}) =>
  importWith(
    { new: 1 },
    {
      revision,
      confirm: CONFIRM,
      columnModes: COLUMNS,
      groups: groupsOf({ needs_fixing: 1, needs_decision: 1, new: 1 }),
      ...changes,
    },
  );

let server: ReviewServer;

const unanswered: (() => void)[] = [];

const answersLater = (address: string, settle: () => Response) => {
  server.on(
    address,
    async () =>
      await new Promise<Response>((resolve) => {
        unanswered.push(() => {
          resolve(settle());
        });
      }),
  );

  return async () => {
    unanswered.shift()?.();
    await pass();
  };
};

const refusedAt = (address: string, revision = 9) =>
  answersLater(address, () => {
    server.shows(viewAt(revision));

    return refuse("changed_elsewhere");
  });

const modes = () => screen.getByRole("region", { name: MODE_WORDS.heading });

const clearButton = () =>
  within(modes()).getByRole("button", { name: `Clear ${COMPANY}` });

const ignore = async () => {
  await press(within(modes()).getByRole("radio", { name: "Ignore" }));
};

const leaveRowOut = async () => {
  await press(button(LEAVE_OUT));
};

const clear = async () => {
  await press(clearButton());
};

const confirm = async () => {
  await press(button(CONFIRM));
};

const goTo = async (step: "Columns" | "Review") => {
  await press(button(new RegExp(`^${step}`)));
};

const notice = () =>
  screen
    .queryByRole("button", { name: PAGE_WORDS.goOn })
    ?.closest('[role="alert"]') ?? null;

const waitsWithConfirm = () =>
  button(CONFIRM).getAttribute("aria-disabled") === "true";

const reasonAtConfirm = () =>
  button(CONFIRM)
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  server = reviewServer();
  server.shows(viewAt(7));
  server.on("GET rows", ({ query }) =>
    answer(
      pageOf([
        query.group === "needs_decision"
          ? waitingRow(3)
          : plainRow(4, "needs_fixing", {
              repairs: [
                {
                  label: "Email",
                  column: 1,
                  code: "merged_cell",
                  value: "a@b@c",
                },
              ],
            }),
      ]),
    ),
  );
});

const answerAll = async (): Promise<void> => {
  for (const answerNow of unanswered.splice(0)) {
    answerNow();
  }

  await pass(60_000);

  if (unanswered.length > 0) {
    await answerAll();
  }
};

afterEach(async () => {
  cleanup();
  await answerAll();
  server.observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#2575 a change that isn't saved after its page was left", () => {
  it.each<[string, string, string, () => Promise<void>]>([
    ["a choice for a column", "POST mode", "", ignore],
    ["a Clear", "POST clear", "", clear],
    ["a corrected row", "POST edits", FIXING, leaveRowOut],
    [
      "a decision",
      "POST decisions",
      "?group=needs_decision",
      async () => {
        await press(choiceIn(3, CHOICES.add_as_new.label));
      },
    ],
    ["Confirm", "POST confirm", "", confirm],
  ])(
    "says on a page opened again that %s may not be saved, and waits with Confirm until the person goes on",
    async (_what, address, search, change) => {
      const finish = refusedAt(address);
      await openReview(server, search);
      await change();
      cleanup();
      await mountReview(server, search);
      expect(server.askedFor(address)).toHaveLength(1);
      expect(notice()).toBeNull();

      await finish();
      expect(notice()?.textContent).toBe(
        [PAGE_WORDS.maybeLost, PAGE_WORDS.lookAgain, PAGE_WORDS.goOn].join(""),
      );
      expect(reasonAtConfirm()).toContain(PAGE_WORDS.maybeLost);
      const before = server.askedFor("POST confirm").length;
      await confirm();
      expect(server.askedFor("POST confirm")).toHaveLength(before);

      await press(button(PAGE_WORDS.goOn));
      expect(notice()).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { name: STEP_WORDS.review }),
      );
      await confirm();
      expect(server.askedFor("POST confirm")).toHaveLength(before + 1);
    },
  );

  it("says so again until the person goes on, also after another change and another step", async () => {
    const finish = refusedAt("POST mode");
    await openReview(server);
    await ignore();
    cleanup();
    await mountReview(server);
    await finish();
    server.on("POST clear", () => {
      server.shows(viewAt(10));

      return answer(saved(10));
    });
    await clear();
    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(notice()).not.toBeNull();

    await goTo("Columns");
    expect(notice()).not.toBeNull();
    await goTo("Review");
    expect(waitsWithConfirm()).toBe(true);
  });

  it("still says so to a person who comes back much later", async () => {
    const finish = refusedAt("POST mode");
    await openReview(server);
    await ignore();
    cleanup();
    await finish();
    await pass(3_600_000);
    await mountReview(server);

    expect(notice()).not.toBeNull();
    expect(waitsWithConfirm()).toBe(true);
  });

  it("says nothing of a Confirm that got through without an answer", async () => {
    server.on("POST confirm", () => refuse("temporarily_unavailable"));
    await openReview(server);
    await confirm();
    cleanup();
    server.shows(
      viewAt(8, {
        confirm: null,
        confirmed: true,
        status: { code: "importing", label: "Importing" },
      }),
    );
    await mountReview(server);
    await pass(6000);

    expect(server.askedFor("POST confirm")).toHaveLength(4);
    expect(notice()).toBeNull();
  });

  it("says it of another change than Confirm also once the import is confirmed", async () => {
    const stopped = (revision: number) =>
      viewAt(revision, {
        confirm: null,
        confirmed: true,
        status: { code: "needs_attention", label: "Needs attention" },
        notice: "This import stopped.",
        resume: { remaining: 50 },
      });

    server.shows(stopped(7));

    const finish = answersLater("POST resume", () => {
      server.shows(stopped(9));

      return refuse("changed_elsewhere");
    });

    await openReview(server);
    await press(button("Go on with this import"));
    cleanup();
    await mountReview(server);
    await finish();

    expect(server.askedFor("POST resume")).toHaveLength(1);
    expect(notice()).not.toBeNull();
  });

  it("says on the page itself what wasn't saved after its rows were closed", async () => {
    const finish = refusedAt("POST edits");
    await openReview(server, FIXING);
    await leaveRowOut();
    await goTo("Columns");
    await finish();
    expect(notice()).not.toBeNull();

    await goTo("Review");
    expect(waitsWithConfirm()).toBe(true);
    await press(button(PAGE_WORDS.goOn));
    expect(waitsWithConfirm()).toBe(false);
  });

  it("says nothing of a count that failed after its rows were closed", async () => {
    const finish = refusedAt("POST edits");
    await openReview(server, FIXING);
    fireEvent.change(
      screen.getByRole("textbox", { name: CORRECTION_WORDS.find }),
      { target: { value: "@" } },
    );
    await press(button(CORRECTION_WORDS.countChanges));
    expect(server.askedFor("POST edits")).toMatchObject([
      { sent: { action: "replace", preview: true } },
    ]);
    await goTo("Columns");
    await finish();
    await goTo("Review");

    expect(notice()).toBeNull();
    expect(waitsWithConfirm()).toBe(false);
  });
});

describe("#2575 a page that is older than what was saved", () => {
  it("waits for the newest change, also when the answer to an older one comes last", async () => {
    const finish = answersLater("POST clear", () => answer(saved(9)));

    const finishOlder = answersLater("POST decisions", () =>
      answer(decided({ revision: 8 })),
    );

    await openReview(server, "?group=needs_decision");
    await clear();
    await press(choiceIn(3, CHOICES.add_as_new.label));
    cleanup();
    await mountReview(server);
    await finish();
    await finishOlder();
    server.shows(viewAt(8));
    await pass(2000);
    expect(server.askedFor("POST decisions")).toHaveLength(1);
    expect(waitsWithConfirm()).toBe(true);

    server.shows(viewAt(9));
    await pass(2000);
    expect(waitsWithConfirm()).toBe(false);
  });
});

describe("#2575 a page that comes back after its change wasn't saved", () => {
  it.each<[string, string, string, () => Promise<void>]>([
    ["a Clear", "POST clear", "", clear],
    ["a corrected row", "POST edits", FIXING, leaveRowOut],
    ["Confirm", "POST confirm", "", confirm],
  ])(
    "says that %s may not be saved, and waits with Confirm",
    async (_what, address, search, change) => {
      const finish = refusedAt(address);
      const { turn } = await openReview(server, search);
      await change();
      await turn("hidden");
      await finish();
      await turn("visible");

      expect(notice()).not.toBeNull();
      expect(waitsWithConfirm()).toBe(true);
    },
  );

  it("says of a choice that it isn't saved where the person made it, and only there", async () => {
    server.on("POST mode", () => refuse("temporarily_unavailable"));
    const { turn } = await openReview(server);
    await ignore();
    await turn("hidden");
    await pass(6000);
    await turn("visible");

    expect(screen.getByText(PAGE_WORDS.notKnown)).toBeDefined();
    expect(button(COLUMN_WORDS.saveMine)).toBeDefined();
    expect(waitsWithConfirm()).toBe(true);
    expect(notice()).toBeNull();

    await press(button(COLUMN_WORDS.showSaved));
    expect(waitsWithConfirm()).toBe(false);
    await ignore();
    await pass(6000);
    expect(button(COLUMN_WORDS.saveMine)).toBeDefined();
    expect(notice()).toBeNull();
  });

  const isNoted = () => modes().textContent.includes(CLEAR_NOTES.notSaved);

  const comesBackBeside = async (answered: () => Promise<void>) => {
    const finish = refusedAt("POST clear");
    const first = await openReview(server);
    await clear();
    await first.turn("hidden");
    const second = await mountReview(server);
    await finish();
    expect(notice()).not.toBeNull();
    await answered();
    await first.turn("visible");
    await second.turn("hidden");
    await goTo("Columns");
    await goTo("Review");
  };

  it("says it at the column of a Clear when its page was kept beside another one", async () => {
    await comesBackBeside(async () => {
      await pass();
    });

    expect(isNoted()).toBe(true);
    expect(notice()).toBeNull();
  });

  it("doesn't say again what the person answered on another page meanwhile", async () => {
    await comesBackBeside(async () => {
      await press(button(PAGE_WORDS.goOn));
    });

    expect(isNoted()).toBe(false);
    expect(notice()).toBeNull();
  });

  it("keeps saying what another place couldn't say", async () => {
    const finish = refusedAt("POST edits");
    const { turn } = await openReview(server, FIXING);
    await leaveRowOut();
    await goTo("Columns");
    await finish();
    await goTo("Review");
    server.on("POST mode", () => refuse("temporarily_unavailable"));
    await ignore();
    await turn("hidden");
    await pass(6000);
    await turn("visible");
    await press(button(COLUMN_WORDS.showSaved));

    expect(notice()).not.toBeNull();
    expect(waitsWithConfirm()).toBe(true);
  });
});

describe("#2575 a choice that waits for a Clear when the page is left", () => {
  const leavesWaiting = async (leave: (page: Page) => Promise<void>) => {
    const finish = answersLater("POST clear", () => {
      server.shows(viewAt(8));

      return answer(saved(8));
    });

    server.on("POST mode", () => answer(saved(9)));
    const page = await openReview(server);
    await clear();
    await ignore();
    expect(server.askedFor("POST mode")).toEqual([]);
    await leave(page);
    await finish();

    return page;
  };

  it("says on a page opened again that it may not be saved, and waits with Confirm", async () => {
    await leavesWaiting(async () => {
      cleanup();
      await mountReview(server);
    });

    expect(server.askedFor("POST mode")).toEqual([]);
    expect(notice()).not.toBeNull();
    expect(waitsWithConfirm()).toBe(true);
  });

  it("sends it when the same page comes back, and says nothing", async () => {
    const { turn } = await leavesWaiting(async (page) => {
      await page.turn("hidden");
    });

    expect(server.askedFor("POST mode")).toEqual([]);
    await turn("visible");

    expect(server.askedFor("POST mode")).toMatchObject([
      { sent: { mode: "ignore", expectedRevision: 8 } },
    ]);
    expect(notice()).toBeNull();
  });
});

describe("#2575 a change that pauses in a hidden tab", () => {
  const turnTab = async (state: "hidden" | "visible") => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await pass();
  };

  it("holds Confirm until the change goes on, also when the page started again meanwhile", async () => {
    server.on("POST clear", () => refuse("temporarily_unavailable"));
    await openReview(server);
    await clear();
    await turnTab("hidden");
    await pass(6000);
    const refusals = [refuse("access_refused")];
    server.on("GET", () => refusals.shift() ?? answer(viewAt(7)));
    const reads = server.askedFor("GET").length;
    await readAgain();
    expect(server.askedFor("GET").length).toBeGreaterThan(reads + 1);
    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(waitsWithConfirm()).toBe(true);

    server.on("POST clear", () => {
      server.shows(viewAt(8));

      return answer(saved(8));
    });
    await turnTab("visible");
    await pass(2000);
    expect(server.askedFor("POST clear")).toHaveLength(2);
    expect(waitsWithConfirm()).toBe(false);
  });
});
