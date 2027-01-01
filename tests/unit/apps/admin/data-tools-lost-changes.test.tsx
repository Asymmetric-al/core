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
import { changedBy, TOO_LATE } from "./draft-saves-fixture";
import {
  answer,
  button,
  CHOICES,
  choiceIn,
  correctSurname,
  decided,
  groupsOf,
  importWith,
  link,
  mountReview,
  openReview,
  pageOf,
  pass,
  plainRow,
  press,
  readAgain,
  REASONS,
  refuse,
  reviewServer,
  saved,
  startReadingAgain,
  surnameRow,
  SURNAMES,
  waitingRow,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CONFIRM = "Add 1 person";
const LEAVE_OUT = "Leave out row 4";
const COMPANY = "Company Use as Employer";
const FIXING = "?group=needs_fixing";
const DECIDING = "?group=needs_decision";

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

const ignoring = () => within(modes()).getByRole("radio", { name: "Ignore" });

const ignore = async () => {
  await press(ignoring());
};

const isIgnored = () => ignoring().getAttribute("aria-checked") === "true";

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

const openBeside = async (first: Page, search = "") => {
  await first.turn("hidden");

  return await mountReview(server, search);
};

const WAYS_BACK = ["at once", "after a while"] as const;

const goBack = async (
  from: Page,
  to: Page,
  how: (typeof WAYS_BACK)[number] = "after a while",
) => {
  if (how === "at once") {
    await to.turn("visible");
    await from.turn("hidden");
  } else {
    await from.turn("hidden");
    await to.turn("visible");
  }
};

const notice = () =>
  screen
    .queryByRole("button", { name: PAGE_WORDS.goOn })
    ?.closest('[role="alert"]') ?? null;

const alerts = () =>
  screen
    .queryAllByRole("alert")
    .filter(({ textContent }) => textContent !== "");

const isWaiting = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true";

const waitsWithConfirm = () => isWaiting(button(CONFIRM));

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
      DECIDING,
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
  it("goes on waiting for what was saved after the person went on with it", async () => {
    const finish = refusedAt("POST mode", 7);
    await openReview(server);
    await ignore();
    cleanup();
    await mountReview(server);
    await finish();
    server.on("POST clear", () => answer(saved(8)));
    await clear();
    cleanup();
    await mountReview(server);
    await press(button(PAGE_WORDS.goOn));
    expect(notice()).toBeNull();
    expect(waitsWithConfirm()).toBe(true);
    await confirm();
    expect(server.askedFor("POST confirm")).toEqual([]);

    server.shows(viewAt(8));
    await pass(2000);
    await confirm();
    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { expectedRevision: 8 } },
    ]);
  });

  it("waits for the newest change, also when the answer to an older one comes last", async () => {
    const finish = answersLater("POST clear", () => answer(saved(9)));

    const finishOlder = answersLater("POST decisions", () =>
      answer(decided({ revision: 8 })),
    );

    await openReview(server, DECIDING);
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

  describe.each(WAYS_BACK)("beside another page, %s", (how) => {
    const losesClear = async () => {
      server.on("POST clear", () => {
        server.shows(viewAt(8));

        return refuse("temporarily_unavailable");
      });
      const first = await openReview(server);
      await clear();
      const second = await openBeside(first);
      await pass(6000);
      expect(server.askedFor("POST clear")).toHaveLength(4);
      expect(notice()).not.toBeNull();

      return { first, second };
    };

    it("goes on saying that a Clear may not be saved, and says it once", async () => {
      const { first, second } = await losesClear();
      await goBack(second, first, how);

      expect(alerts()).toEqual([notice()]);
      expect(waitsWithConfirm()).toBe(true);
    });

    it("says nothing more of a Clear once the person went on with what is saved", async () => {
      const { first, second } = await losesClear();
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);

      expect(alerts()).toEqual([]);
      expect(modes().textContent).not.toContain(CLEAR_NOTES.notSaved);
      expect(modes().textContent).not.toContain(PAGE_WORDS.notKnown);
      expect(waitsWithConfirm()).toBe(false);
    });

    it("says of the next Clear at its own place that it may not be saved", async () => {
      const { first, second } = await losesClear();
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);
      await clear();
      await pass(6000);

      expect(server.askedFor("POST clear")).toHaveLength(8);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
    });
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

describe("#2575 a choice that wasn't saved before its page was left", () => {
  const isRefused = async () => {
    server.on("POST mode", () => {
      server.shows(viewAt(9));

      return refuse("changed_elsewhere");
    });
    const page = await openReview(server);
    await ignore();
    expect(button(COLUMN_WORDS.saveMine)).toBeDefined();
    expect(notice()).toBeNull();

    return page;
  };

  it("is told on a page opened again, and holds Confirm until the person goes on", async () => {
    await isRefused();
    cleanup();
    await mountReview(server);
    expect(notice()).not.toBeNull();
    expect(waitsWithConfirm()).toBe(true);

    await press(button(PAGE_WORDS.goOn));
    expect(isIgnored()).toBe(false);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("is told when the rows are the first to say that values are hidden now", async () => {
    server.on("POST mode", () => refuse("changed_elsewhere"));
    await openReview(server, FIXING);
    await ignore();
    expect(button(COLUMN_WORDS.saveMine)).toBeDefined();
    expect(notice()).toBeNull();
    server.on("GET", async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });

      return answer(viewAt(8, { hidden: true }));
    });
    server.on("GET rows", () => answer(pageOf([], { hidden: true })));
    await readAgain();
    await pass();

    expect(alerts()).toEqual([notice()]);
  });

  describe.each(WAYS_BACK)("beside another page, %s", (how) => {
    it("is told wherever the person goes until they answer it", async () => {
      const first = await isRefused();
      const second = await openBeside(first);
      expect(notice()).not.toBeNull();
      expect(waitsWithConfirm()).toBe(true);

      await goBack(second, first, how);
      expect(notice()).toBeNull();
      expect(button(COLUMN_WORDS.saveMine)).toBeDefined();
      expect(waitsWithConfirm()).toBe(true);

      await goBack(first, second, how);
      expect(notice()).not.toBeNull();
      expect(waitsWithConfirm()).toBe(true);

      await goBack(second, first, how);
      await press(button(COLUMN_WORDS.showSaved));
      await goBack(first, second, how);
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    });

    it("is gone once the person went on with what is saved on the other page", async () => {
      const first = await isRefused();
      const second = await openBeside(first);
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);
      await pass(2000);

      expect(alerts()).toEqual([]);
      expect(isIgnored()).toBe(false);
      expect(waitsWithConfirm()).toBe(false);
      expect(server.askedFor("POST mode")).toHaveLength(1);

      await goBack(first, second, how);
      expect(alerts()).toEqual([]);
    });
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

describe("#2575 a waiting choice that the person answered on another page", () => {
  it.each(WAYS_BACK)(
    "isn't sent any more when its own page comes back %s",
    async (how) => {
      const finish = answersLater("POST clear", () => {
        server.shows(viewAt(8));

        return answer(saved(8));
      });

      server.on("POST mode", () => answer(saved(9)));
      const first = await openReview(server);
      await clear();
      await ignore();
      const second = await openBeside(first);
      await finish();
      expect(notice()).not.toBeNull();
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);
      await pass(2000);

      expect(server.askedFor("POST mode")).toEqual([]);
      expect(isIgnored()).toBe(false);
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    },
  );
});

describe("#2561 a decision that isn't saved while its rows aren't shown", () => {
  const elsewhere = {
    "on another step": {
      goThere: async () => {
        await goTo("Columns");
      },
      goBackToRows: async () => {
        await goTo("Review");
      },
    },
    "in another group": {
      goThere: async () => {
        await press(link(/^Needs fixing/));
      },
      goBackToRows: async () => {
        await press(link(/^Needs your decision/));
      },
    },
  };

  const theirs = {
    choice: "leave_out",
    label: "Leave out",
    id: 8,
    at: "2027-01-01T08:00:00.000Z",
    yours: false,
  } as const;

  const answers = {
    "is refused": () => refuse("changed_elsewhere"),
    "gets no answer": () => refuse("temporarily_unavailable"),
    "comes after another one": () => refuse("changed_elsewhere", theirs),
  };

  const ROW_DECISION = "Somebody else decided this row";

  const decide = async () => {
    await press(choiceIn(3, CHOICES.add_as_new.label));
  };

  it.each(
    Object.entries(elsewhere).flatMap(([where, moves]) =>
      Object.entries(answers).map(
        ([what, reply]) => [what, where, reply, moves] as const,
      ),
    ),
  )(
    "is told when it %s %s, once, and holds Confirm",
    async (_what, _where, reply, { goThere, goBackToRows }) => {
      const reached = Promise.withResolvers<null>();
      server.on("POST decisions", async () => {
        await reached.promise;

        return reply();
      });
      await openReview(server, DECIDING);
      await decide();
      await goThere();
      expect(notice()).toBeNull();
      reached.resolve(null);
      await pass(6000);
      expect(alerts()).toEqual([notice()]);

      await goBackToRows();
      expect(alerts()).toEqual([notice()]);
      expect(document.body.textContent).not.toContain(ROW_DECISION);
      expect(waitsWithConfirm()).toBe(true);

      await press(button(PAGE_WORDS.goOn));
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    },
  );

  it("goes on being told when the person leaves the page and comes back", async () => {
    const finish = refusedAt("POST decisions");
    const page = await openReview(server, DECIDING);
    await decide();
    await goTo("Columns");
    await finish();
    expect(notice()).not.toBeNull();
    await page.turn("hidden");
    await page.turn("visible");

    expect(alerts()).toEqual([notice()]);
    await goTo("Review");
    expect(alerts()).toEqual([notice()]);
    expect(waitsWithConfirm()).toBe(true);
  });

  it("is told among its rows, and only there, while they are shown", async () => {
    server.on("POST decisions", () => refuse("changed_elsewhere"));
    await openReview(server, DECIDING);
    await decide();

    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    expect(waitsWithConfirm()).toBe(false);
  });

  describe("for many rows", () => {
    const decideMany = async (result: Parameters<typeof decided>[0]) => {
      server.on("GET rows", () =>
        answer(pageOf([waitingRow(3)], { reasons: REASONS })),
      );

      const finish = answersLater("POST decisions", () =>
        answer(decided(result)),
      );

      const page = await openReview(server, DECIDING);
      await press(button("Add as a new person: 240 rows"));
      await press(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: CHOICES.add_as_new.label,
        }),
      );
      expect(server.askedFor("POST decisions")).toHaveLength(1);

      return { page, finish };
    };

    const count = () =>
      screen.queryByText(/^230 rows decided/u, { selector: "p" });

    it.each([
      ["some rows can't have it", { decided: 230, notPossible: 10 }],
      ["somebody else decided some rows", { decided: 230, others: 10 }],
    ])("is told when %s", async (_why, result) => {
      const { finish } = await decideMany(result);
      await goTo("Columns");
      await finish();
      expect(notice()).not.toBeNull();

      await goTo("Review");
      expect(waitsWithConfirm()).toBe(true);
      expect(count()).toBeNull();
    });

    it("isn't told when all of them have it", async () => {
      const { finish } = await decideMany({ decided: 240 });
      await goTo("Columns");
      await finish();
      await goTo("Review");

      expect(notice()).toBeNull();
    });

    it.each(WAYS_BACK)(
      "is told above, and only there, when some rows can't have it and its page comes back %s",
      async (how) => {
        const { page: first, finish } = await decideMany({
          decided: 230,
          notPossible: 10,
        });

        const second = await openBeside(first, DECIDING);
        await finish();
        await goBack(second, first, how);

        expect(alerts()).toEqual([notice()]);
        expect(count()).toBeNull();
        expect(waitsWithConfirm()).toBe(true);
      },
    );
  });
});

describe("#2567 a correction that lost to a colleague's", () => {
  const MINE = "Chen";
  const WAITS = CORRECTION_WORDS.finishFirst;

  const corrected = (
    revision: number,
    changes: Partial<ImportAnswer> = {},
  ): ImportAnswer =>
    viewAt(revision, {
      prepared: SURNAMES,
      plan: { revision: 2, rows: 2, new: 1, updates: 0, needsFixing: 1 },
      ...changes,
    });

  const checkedAgain = (revision: number) =>
    corrected(revision, {
      plan: { revision: 3, rows: 2, new: 2, updates: 0, needsFixing: 0 },
    });

  const isKept = () => screen.queryByText(MINE) !== null;

  const corrects = async (after = corrected(8)) => {
    server.shows(corrected(7));
    server.on("GET rows", () => answer(pageOf([surnameRow(4, "Old")])));

    const lose = answersLater("POST edits", () => {
      server.shows(after);
      server.on("GET rows", () => answer(pageOf([surnameRow(4, "Reyes")])));

      return changedBy(TOO_LATE);
    });

    const page = await openReview(server, FIXING);
    await correctSurname("Old", MINE);

    return { page, lose };
  };

  it.each([
    ["in the same check", corrected(8)],
    ["after a colleague checked the rows again", checkedAgain(10)],
  ])(
    "holds Confirm and each Clear until the person answers it, %s",
    async (_when, after) => {
      const { lose } = await corrects(after);
      await lose();
      expect(isKept()).toBe(true);
      expect(notice()).toBeNull();
      expect(reasonAtConfirm()).toContain(WAITS);
      expect(isWaiting(clearButton())).toBe(true);
      await confirm();
      await clear();
      expect(server.askedFor("POST confirm")).toEqual([]);
      expect(server.askedFor("POST clear")).toEqual([]);

      await press(button(CORRECTION_WORDS.dismissYours));
      expect(isKept()).toBe(false);
      expect(waitsWithConfirm()).toBe(false);
      expect(isWaiting(clearButton())).toBe(false);
    },
  );

  it("frees Confirm once the person saved their own value", async () => {
    const { lose } = await corrects();
    await lose();
    server.on("POST edits", () => {
      server.shows(corrected(9));

      return Response.json({ ...saved(9), operationRevision: 9, changed: 1 });
    });
    await press(button(CORRECTION_WORDS.saveYours));

    expect(isKept()).toBe(false);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("is asked about once when its rows were closed meanwhile", async () => {
    const { lose } = await corrects();
    await goTo("Columns");
    await lose();
    expect(alerts()).toEqual([]);

    await goTo("Review");
    expect(isKept()).toBe(true);
    expect(notice()).toBeNull();
    expect(waitsWithConfirm()).toBe(true);
  });

  it.each<[string, () => Promise<Response>, number]>([
    [
      "got no answer",
      async () => await Promise.reject(new TypeError("Failed to fetch")),
      5,
    ],
    [
      "was refused for another reason",
      async () => await Promise.resolve(refuse("not_switched_on")),
      2,
    ],
  ])(
    "is asked about once when the next try %s after its rows were closed",
    async (_what, reply, tries) => {
      const { lose } = await corrects();
      await lose();
      const reached = Promise.withResolvers<null>();
      server.on("POST edits", async () => {
        await reached.promise;

        return await reply();
      });
      await press(button(CORRECTION_WORDS.saveYours));
      await goTo("Columns");
      reached.resolve(null);
      await pass(6000);
      expect(alerts()).toEqual([]);
      await goTo("Review");

      expect(server.askedFor("POST edits")).toHaveLength(tries);
      expect(isKept()).toBe(true);
      expect(notice()).toBeNull();
      expect(waitsWithConfirm()).toBe(true);
    },
  );

  it.each(["before", "after"] as const)(
    "is told on a page opened again when its own was closed %s it lost",
    async (when) => {
      const { lose } = await corrects();

      if (when === "after") {
        await lose();
      }

      cleanup();
      await mountReview(server);

      if (when === "before") {
        await lose();
      }

      expect(notice()).not.toBeNull();
      expect(isKept()).toBe(false);
      expect(reasonAtConfirm()).toContain(PAGE_WORDS.maybeLost);
    },
  );

  it.each(["before", "after"] as const)(
    "is told on every page until the person answers it when its own was left %s it lost",
    async (when) => {
      const { page: first, lose } = await corrects();

      if (when === "after") {
        await lose();
      }

      const second = await openBeside(first, FIXING);

      if (when === "before") {
        await lose();
      }

      expect(notice()).not.toBeNull();

      await goBack(second, first);
      expect(isKept()).toBe(true);
      expect(notice()).toBeNull();
      expect(waitsWithConfirm()).toBe(true);

      await goBack(first, second);
      expect(notice()).not.toBeNull();
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first);
      expect(isKept()).toBe(false);
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    },
  );

  it("is told no more once the next try is saved, also when its page was closed meanwhile", async () => {
    const { lose } = await corrects();
    await lose();

    const save = answersLater("POST edits", () => {
      server.shows(corrected(9));

      return Response.json({ ...saved(9), operationRevision: 9, changed: 1 });
    });

    await press(button(CORRECTION_WORDS.saveYours));
    cleanup();
    await mountReview(server);
    expect(waitsWithConfirm()).toBe(true);
    await save();
    await pass(2000);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  const ANEW = {
    prepared: {
      ...SURNAMES,
      mapping: { ...SURNAMES.mapping, version: 9 },
    },
  };

  it.each<[string, Partial<ImportAnswer>]>([
    ["the columns were set anew", ANEW],
    ["values are hidden", { hidden: true }],
    [
      "a colleague started the import",
      {
        confirm: null,
        confirmed: true,
        status: { code: "importing", label: "Importing" },
      },
    ],
  ])(
    "is told until the person answers it when it can't be shown any more, as %s",
    async (_why, changes) => {
      const { page, lose } = await corrects();
      await lose();
      expect(isKept()).toBe(true);
      server.shows(corrected(9, changes));
      server.on("GET rows", () =>
        answer(
          pageOf([surnameRow(4, "Reyes")], { hidden: changes.hidden === true }),
        ),
      );
      await readAgain();
      expect(isKept()).toBe(false);
      expect(alerts()).toEqual([notice()]);

      await page.turn("hidden");
      await page.turn("visible");
      expect(alerts()).toEqual([notice()]);
      await press(button(PAGE_WORDS.goOn));
      await page.turn("hidden");
      await page.turn("visible");
      expect(alerts()).toEqual([]);
    },
  );

  it("is told when values are hidden while its rows are closed", async () => {
    const { lose } = await corrects();
    await lose();
    await goTo("Columns");
    server.shows(corrected(9, { hidden: true }));
    await readAgain();

    expect(alerts()).toEqual([notice()]);
  });

  it("is told when its columns are set anew in the moment its page is left", async () => {
    const { page, lose } = await corrects();
    await lose();
    server.shows(corrected(9, ANEW));
    await act(async () => {
      startReadingAgain();
      await page.turn("hidden");
    });
    await mountReview(server);

    expect(alerts()).toEqual([notice()]);
  });

  const meanwhile = {
    "whose columns were set anew": () => {
      server.shows(corrected(9, ANEW));
    },
    "whose newest value is withheld": () => {
      server.on("GET rows", () => answer(pageOf([surnameRow(4, null)])));
    },
  };

  describe.each(
    Object.entries(meanwhile).flatMap(([what, change]) =>
      WAYS_BACK.map((how) => [what, how, change] as const),
    ),
  )("%s meanwhile, %s", (_what, how, change) => {
    const comesBack = async (answers: () => Promise<void>) => {
      const { page: first, lose } = await corrects();
      await lose();
      const second = await openBeside(first, FIXING);
      await answers();
      change();
      await readAgain();
      await goBack(second, first, how);
      expect(isKept()).toBe(false);
    };

    it("is told above when its page comes back", async () => {
      await comesBack(async () => {
        await pass();
      });

      expect(alerts()).toEqual([notice()]);
      expect(waitsWithConfirm()).toBe(true);
    });

    it("is told no more once the person went on with what is saved", async () => {
      await comesBack(async () => {
        await press(button(PAGE_WORDS.goOn));
      });

      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    });
  });

  it("is told to nobody who may not see the rows any more", async () => {
    const { lose } = await corrects();
    await lose();
    server.on("GET", () => refuse("access_refused"));
    await readAgain();
    server.shows(corrected(8));
    await press(button(PAGE_WORDS.tryAgain));

    expect(isKept()).toBe(false);
    expect(notice()).toBeNull();
    expect(waitsWithConfirm()).toBe(false);
  });
});

describe("#2575 a colleague who starts the import", () => {
  const started = (revision: number) =>
    viewAt(revision, {
      confirm: null,
      confirmed: true,
      status: { code: "importing", label: "Importing" },
    });

  it("doesn't take away the word that a choice wasn't saved", async () => {
    server.on("POST mode", () => refuse("changed_elsewhere"));
    const page = await openReview(server);
    await ignore();
    expect(notice()).toBeNull();
    server.shows(started(8));
    await readAgain();
    expect(alerts()).toEqual([notice()]);
    await page.turn("hidden");
    await page.turn("visible");
    expect(alerts()).toEqual([notice()]);

    await press(button(PAGE_WORDS.goOn));
    await readAgain();
    expect(alerts()).toEqual([]);
  });

  it.each([
    ["isn't saved", () => refuse("changed_elsewhere"), 1],
    ["is saved", () => answer(saved(8)), 0],
  ])(
    "leaves a choice on its way, and the page says so if it %s",
    async (_what, reply, notices) => {
      const finish = answersLater("POST mode", reply);
      await openReview(server);
      await ignore();
      server.shows(started(9));
      await readAgain();
      expect(notice()).toBeNull();
      await finish();
      await pass(2000);

      expect(alerts()).toHaveLength(notices);
      expect(notice() === null).toBe(notices === 0);
    },
  );
});

describe("#2561 a Confirm that checks the rows again after its page was left", () => {
  it.each([
    ["is told", false],
    ["isn't told once it started the import", true],
  ])("%s", async (_what, isStarted) => {
    const finish = answersLater("POST confirm", () => {
      server.shows(
        viewAt(
          8,
          isStarted
            ? {
                confirm: null,
                confirmed: true,
                status: { code: "importing", label: "Importing" },
              }
            : {},
        ),
      );

      return answer({ ...saved(8), started: isStarted });
    });

    await openReview(server);
    await confirm();
    cleanup();
    await mountReview(server);
    await finish();
    await pass(2000);

    expect(notice() === null).toBe(isStarted);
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
