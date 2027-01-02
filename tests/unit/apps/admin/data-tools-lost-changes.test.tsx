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
  clearValues,
  COLUMN_WORDS,
  CORRECTION_WORDS,
  MODE_NAMES,
  MODE_WORDS,
  PAGE_WORDS,
  REASON_WORDS,
  replaceIn,
  REVIEW_WORDS,
  SHARED_ADDRESS_WORDS,
  STEP_WORDS,
  tooManyToReplace,
  unsavedEdit,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { changedBy, TOO_LATE } from "./draft-saves-fixture";
import { openUploadScope } from "./file-fixture";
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
  SEARCH,
  startReadingAgain,
  surnameRow,
  SURNAMES,
  waitingRow,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CONFIRM = "Add 1 person";
const LEAVE_OUT = "Leave out row 4";
const STOP = "Stop after this batch";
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

const started = (revision: number) =>
  viewAt(revision, {
    confirm: null,
    confirmed: true,
    status: { code: "importing", label: "Importing" },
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

const goneAfterReturn = async (page: Page) => {
  const records: MutationRecord[] = [];

  const observer = new MutationObserver((found) => {
    records.push(...found);
  });

  observer.observe(document.body, {
    attributeFilter: ["style"],
    childList: true,
    subtree: true,
  });
  await page.turn("visible");
  await pass(1000);
  observer.disconnect();
  const shownAt = records.findIndex(({ type }) => type === "attributes");
  expect(shownAt).toBeGreaterThan(-1);

  return records
    .slice(shownAt)
    .flatMap(({ removedNodes }) =>
      [...removedNodes].map(({ textContent }) => textContent),
    )
    .join(" ");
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

const reasonAt = (element: HTMLElement) =>
  element
    .getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ") ?? "";

const reasonAtConfirm = () => reasonAt(button(CONFIRM));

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

  it("says it of a Confirm that was refused for the right to run", async () => {
    const finish = answersLater("POST confirm", () => refuse("access_refused"));
    await openReview(server);
    await confirm();
    cleanup();
    await mountReview(server);
    await finish();

    expect(notice()).not.toBeNull();
  });

  it("says nothing of a Confirm that had already told the person so", async () => {
    server.on("POST confirm", () => refuse("changed_elsewhere"));
    const page = await openReview(server);
    await confirm();
    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    await page.turn("hidden");
    await page.turn("visible");
    await pass(1000);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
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

    it("isn't told again once the import was started on the other page", async () => {
      const first = await isRefused();
      const second = await openBeside(first);
      await press(button(PAGE_WORDS.goOn));
      server.on("POST confirm", () => {
        server.shows(started(10));

        return answer({ ...saved(10), started: true });
      });
      await confirm();
      await pass(3000);
      expect(alerts()).toEqual([]);
      await goBack(second, first, how);
      await pass(3000);

      expect(alerts()).toEqual([]);
    });
  });

  it("isn't told again after a short look at its own page, which hadn't read the import yet", async () => {
    const first = await isRefused();
    const second = await openBeside(first);
    await press(button(PAGE_WORDS.goOn));
    const reached = Promise.withResolvers<null>();
    server.on("GET", async () => {
      await reached.promise;

      return answer(viewAt(9));
    });
    await second.turn("hidden");
    await first.turn("visible");
    await first.turn("hidden");
    server.shows(viewAt(9));
    await second.turn("visible");
    reached.resolve(null);
    await pass(3000);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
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

const ROW_DECISION = "Somebody else decided this row";

const DECISION_ANSWERS = {
  "is refused": () => refuse("changed_elsewhere"),
  "gets no answer": () => refuse("temporarily_unavailable"),
  "comes after another one": () =>
    refuse("changed_elsewhere", {
      ...CHOICES.leave_out,
      id: 8,
      yours: false,
    }),
};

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

  const decide = async () => {
    await press(choiceIn(3, CHOICES.add_as_new.label));
  };

  it.each(
    Object.entries(elsewhere).flatMap(([where, moves]) =>
      Object.entries(DECISION_ANSWERS).map(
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

describe("#2561 a decision whose row is out of sight", () => {
  const ADDED = "?group=new";

  const addedRow = (row: number) =>
    waitingRow(row, {
      group: "new",
      decision: { ...CHOICES.add_as_new, id: 6 },
    });

  const ready = (changes: Partial<ImportAnswer> = {}) =>
    importWith({ new: 2, left_out: 1 }, { confirm: CONFIRM, ...changes });

  const search = async (words: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: words },
    });
    await pass(1000);
    await pass();
  };

  const showMore = async () => {
    await press(button("Show more rows"));
  };

  const leaveOut = async (row: number) => {
    await press(choiceIn(row, CHOICES.leave_out.label));
  };

  const showRows = () => {
    server.shows(ready());
    server.on("GET rows", ({ query, search: words }) =>
      answer(
        pageOf(
          [addedRow(5), addedRow(9)].filter(
            ({ row, group }) =>
              group === query.group &&
              (words === null || words === `row${row}`),
          ),
        ),
      ),
    );
  };

  const showPages = () => {
    server.shows(ready());
    server.on("GET rows", ({ query }) =>
      answer(
        query.afterRow === "0" && query.group === "new"
          ? pageOf([addedRow(2)], { nextAfterRow: 4 })
          : pageOf(query.group === "new" ? [addedRow(5)] : []),
      ),
    );
  };

  const decidesLater = (reply: () => Response) => {
    const reached = Promise.withResolvers<null>();
    server.on("POST decisions", async () => {
      await reached.promise;

      return reply();
    });

    return async () => {
      reached.resolve(null);
      await pass(8000);
    };
  };

  const expectToldAbove = async () => {
    expect(alerts()).toEqual([notice()]);
    expect(document.body.textContent).not.toContain(ROW_DECISION);
    expect(waitsWithConfirm()).toBe(true);
    await confirm();
    expect(server.askedFor("POST confirm")).toEqual([]);

    await press(button(PAGE_WORDS.goOn));
    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  };

  it.each(Object.entries(DECISION_ANSWERS))(
    "is told above when it %s while a search hides the row",
    async (_what, reply) => {
      showRows();
      const finish = decidesLater(reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await search("row9");
      expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
      expect(alerts()).toEqual([]);
      await finish();

      await expectToldAbove();
    },
  );

  it.each([
    ["is refused", DECISION_ANSWERS["is refused"]],
    ["gets no answer", DECISION_ANSWERS["gets no answer"]],
  ])(
    "is told above when it %s and the row isn't loaded any more",
    async (_what, reply) => {
      showPages();
      const finish = decidesLater(reply);
      await openReview(server, ADDED);
      await showMore();
      await leaveOut(5);
      await press(link(/^Left out/));
      await press(link(/^New/));
      expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
      await finish();

      await expectToldAbove();
    },
  );

  it("is told above when it gets no answer and a colleague decided the row meanwhile", async () => {
    server.on("GET rows", () => answer(pageOf([waitingRow(5)])));
    server.shows(importWith({ needs_decision: 1, new: 1 }));
    const finish = decidesLater(DECISION_ANSWERS["gets no answer"]);
    await openReview(server, DECIDING);
    await press(choiceIn(5, CHOICES.add_as_new.label));
    server.on("GET rows", () => answer(pageOf([])));
    server.shows(ready({ revision: 8 }));
    await finish();
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();

    await expectToldAbove();
  });

  const keepIt = "This person keeps the address";

  const sharing = {
    ...addedRow(5),
    sharedAddress: {
      state: "open" as const,
      summary: "Rows 5 and 9 have the same email address.",
      seen: 7,
      ownGroup: "new" as const,
      firstRows: [5, 9],
      holderRow: null,
      yours: false,
      action: keepIt,
    },
  };

  it("is told above when nobody knows who keeps an address and a search hides the row", async () => {
    server.shows(ready());
    server.on("GET rows", ({ search: words }) =>
      answer(pageOf(words === null ? [sharing] : [addedRow(9)])),
    );
    const finish = decidesLater(DECISION_ANSWERS["gets no answer"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    await search("row9");
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    await finish();

    await expectToldAbove();
  });

  it("says so at the row when nobody knows who keeps an address that somebody else had decided", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([sharing])));
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    expect(document.body.textContent).toContain(SHARED_ADDRESS_WORDS.changed);
    expect(alerts()).toEqual([]);

    server.on("POST decisions", DECISION_ANSWERS["gets no answer"]);
    await press(choiceIn(5, keepIt));
    await pass(8000);

    expect(alerts()).toHaveLength(1);
    expect(alerts()[0]?.textContent).toContain(PAGE_WORDS.notKnown);
  });

  it.each(Object.entries(DECISION_ANSWERS))(
    "moves above when the person then says who keeps the row's address, after the decision %s",
    async (_what, reply) => {
      server.shows(ready());
      server.on("GET rows", () => answer(pageOf([sharing])));
      server.on("POST decisions", reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      server.on("POST decisions", () => answer(decided({ revision: 7 })));
      await press(choiceIn(5, keepIt));

      await expectToldAbove();
    },
  );

  it("moves above when nobody knows who keeps the row's address and the person then decides the row", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([sharing])));
    server.on("POST decisions", DECISION_ANSWERS["gets no answer"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    await pass(8000);
    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(5);

    await expectToldAbove();
  });

  it("moves above when somebody else decided who keeps the row's address and the person then decides the row", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([sharing])));
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    expect(document.body.textContent).toContain(SHARED_ADDRESS_WORDS.changed);
    expect(alerts()).toEqual([]);
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(5);

    expect(document.body.textContent).not.toContain(
      SHARED_ADDRESS_WORDS.changed,
    );
    await expectToldAbove();
  });

  it("isn't shown at the row again when the next decision there isn't saved either", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([sharing])));
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    expect(document.body.textContent).toContain(SHARED_ADDRESS_WORDS.changed);
    server.on("POST decisions", DECISION_ANSWERS["gets no answer"]);
    await leaveOut(5);
    await pass(8000);

    expect(document.body.textContent).not.toContain(
      SHARED_ADDRESS_WORDS.changed,
    );
    expect(notice()).not.toBeNull();
    expect(alerts()).toHaveLength(2);
    expect(alerts()[1]?.textContent).toContain(PAGE_WORDS.notKnown);
  });

  it("stays at the row whose address somebody else decided when the person goes on with another row", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([sharing, addedRow(9)])));
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await press(choiceIn(5, keepIt));
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(9);

    expect(document.body.textContent).toContain(SHARED_ADDRESS_WORDS.changed);
    expect(alerts()).toEqual([]);
  });

  it.each(Object.entries(DECISION_ANSWERS))(
    "moves above when a search hides the row after it was told that the decision %s",
    async (_what, reply) => {
      showRows();
      server.on("POST decisions", reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      await search("row9");

      await expectToldAbove();
    },
  );

  it.each(Object.entries(DECISION_ANSWERS))(
    "stays at its row, and only there, under a search that finds the row after the decision %s",
    async (_what, reply) => {
      showRows();
      server.on("POST decisions", reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);
      const [told] = alerts();
      const found = Promise.withResolvers<null>();
      server.on("GET rows", async () => {
        await found.promise;

        return answer(pageOf([addedRow(5)]));
      });
      await search("row5");
      expect(alerts().map(({ textContent }) => textContent)).toEqual([
        told?.textContent,
      ]);
      found.resolve(null);
      await pass();

      expect(alerts().map(({ textContent }) => textContent)).toEqual([
        told?.textContent,
      ]);
      expect(notice()).toBeNull();
    },
  );

  const closing = {
    "another step": async () => {
      await goTo("Columns");
      await goTo("Review");
    },
    "another group": async () => {
      await press(link(/^Left out/));
      await press(link(/^New/));
    },
  };

  it.each(
    Object.entries(closing).flatMap(([where, close]) =>
      Object.entries(DECISION_ANSWERS).map(([what, reply]) => ({
        what,
        where,
        reply,
        close,
      })),
    ),
  )(
    "moves above when the person looks at $where after the decision $what",
    async ({ reply, close }) => {
      showRows();
      server.on("POST decisions", reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);
      expect(notice()).toBeNull();
      await close();

      await expectToldAbove();
    },
  );

  it("moves above when the person decides another row first", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await leaveOut(5);
    expect(notice()).toBeNull();
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(9);

    await expectToldAbove();
  });

  describe("when a row that somebody else decided is decided again", () => {
    const decideAgain = async (reply: () => Response) => {
      showRows();
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      const page = await openReview(server, ADDED);
      await leaveOut(5);
      expect(document.body.textContent).toContain(ROW_DECISION);
      const finish = decidesLater(reply);
      await press(choiceIn(5, CHOICES.add_as_new.label));

      return { page, finish };
    };

    const endings = [
      ["is told once if it isn't saved", DECISION_ANSWERS["is refused"], 1],
      ["isn't told if it is saved", () => answer(decided({ revision: 7 })), 0],
    ] as const;

    it.each(endings)(
      "%s while a search hides the row",
      async (_what, reply, told) => {
        const { finish } = await decideAgain(reply);
        await search("row9");
        expect(alerts()).toEqual([]);
        await finish();

        expect(alerts()).toHaveLength(told);
        expect(alerts()).toEqual(told === 0 ? [] : [notice()]);
      },
    );

    it.each(endings)(
      "%s after the person left the page",
      async (_what, reply, told) => {
        const { page, finish } = await decideAgain(reply);
        await page.turn("hidden");
        await finish();
        await page.turn("visible");
        await pass(1000);

        expect(alerts()).toHaveLength(told);
        expect(alerts()).toEqual(told === 0 ? [] : [notice()]);
      },
    );
  });

  describe("for a whole reason", () => {
    const decideReason = async (offer: string, label: string) => {
      await press(button(offer));
      await press(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: label,
        }),
      );
    };

    const addAll = async () => {
      await decideReason(
        "Add as a new person: 240 rows",
        CHOICES.add_as_new.label,
      );
    };

    const showReason = async (name: string) => {
      fireEvent.click(screen.getByRole("combobox", { name: "Reason" }));
      await pass();
      const option = screen.getByRole("option", { name });
      fireEvent.mouseMove(option);
      await pass();
      fireEvent.pointerDown(option);
      fireEvent.click(option);
      await pass(1000);
    };

    const isRefused = async () => {
      server.on("GET rows", () =>
        answer(pageOf([waitingRow(3)], { reasons: REASONS })),
      );
      server.on("POST decisions", DECISION_ANSWERS["is refused"]);
      await openReview(server, DECIDING);
      await addAll();
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      server.on("POST decisions", () =>
        answer(decided({ decided: 240, revision: 7 })),
      );
    };

    it("moves above when the person decides another reason first", async () => {
      await isRefused();
      await decideReason("Leave out: 3 rows", CHOICES.leave_out.label);

      expect(alerts()).toEqual([notice()]);
    });

    it("moves above when the person looks at another reason only", async () => {
      await isRefused();
      await showReason(REASON_WORDS.email_in_use.happened);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      await showReason(REASON_WORDS.shared_mailbox.happened);

      expect(button("Leave out: 3 rows")).toBeDefined();
      expect(alerts()).toEqual([notice()]);
    });

    it("moves above when the person looks at another reason while the reasons can't be read", async () => {
      await isRefused();
      server.on("GET rows", ({ query }) =>
        query.reason === undefined
          ? refuse("temporarily_unavailable")
          : answer(pageOf([], { reasons: [] })),
      );
      await showReason(REASON_WORDS.shared_mailbox.happened);
      await pass(30_000);

      expect(notice()).not.toBeNull();
      expect(waitsWithConfirm()).toBe(true);
    });

    it.each([
      ["no row is left", [], []],
      [
        "only rows with another reason are left",
        [waitingRow(3)],
        REASONS.filter(({ code }) => code === "shared_mailbox"),
      ],
    ])(
      "moves above when a colleague decided its rows and %s",
      async (_what, rows, reasons) => {
        await isRefused();
        server.on("GET rows", () => answer(pageOf(rows, { reasons })));
        await readAgain();

        expect(alerts()).toEqual([notice()]);
        expect(waitsWithConfirm()).toBe(true);
      },
    );

    it("is told no more once the same reason is decided", async () => {
      await isRefused();
      await addAll();

      expect(alerts()).toEqual([]);
    });
  });

  it("is told no more once the same row is decided", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, ADDED);
    await leaveOut(5);
    expect(alerts()).toHaveLength(1);
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(5);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("is still told after the person keeps a colleague's decision for another row", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
    await openReview(server, ADDED);
    await leaveOut(5);
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await leaveOut(9);
    expect(alerts()).toHaveLength(2);
    await press(choiceIn(5, "Keep this decision"));

    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    expect(alerts()[0]?.textContent).not.toContain(ROW_DECISION);
  });

  const replacedBy = {
    "a new check": ready({
      revision: 9,
      plan: { revision: 3, rows: 3, new: 2, updates: 0, needsFixing: 0 },
    }),
    "a colleague's start": ready({
      revision: 9,
      confirm: null,
      confirmed: true,
      status: { code: "importing", label: "Importing" },
    }),
  };

  it.each(
    Object.entries(replacedBy).flatMap(([by, view]) =>
      Object.entries(DECISION_ANSWERS).map(([what, reply]) => ({
        what,
        by,
        view,
        reply,
      })),
    ),
  )(
    "is told above when it $what and $by closes its rows",
    async ({ view, reply }) => {
      showRows();
      server.on("POST decisions", () => {
        server.shows(view);

        return reply();
      });
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);

      expect(alerts()).toEqual([notice()]);
      expect(document.body.textContent).not.toContain(ROW_DECISION);
    },
  );

  describe("when its values are hidden now", () => {
    const VALUE = "row5@example.org";

    const HIDDEN = {
      GET: () => answer(ready({ hidden: true })),
      "GET rows": () =>
        answer(
          pageOf(
            [5, 9].map((row) => ({ ...addedRow(row), cells: null })),
            { hidden: true },
          ),
        ),
    };

    const hidesValues = async (last: keyof typeof HIDDEN) => {
      const isRead = Promise.withResolvers<null>();
      server.on("GET", HIDDEN.GET);
      server.on("GET rows", HIDDEN["GET rows"]);
      server.on(last, async () => {
        await isRead.promise;

        return HIDDEN[last]();
      });
      await readAgain();

      return async () => {
        isRead.resolve(null);
        await pass(1000);
      };
    };

    const isHidden = () =>
      screen.queryByRole("textbox", { name: SEARCH }) === null;

    it.each([
      ["the rows", "GET"],
      ["the import", "GET rows"],
    ] as const)(
      "is told above, without its values, when %s can be read first",
      async (_first, last) => {
        showRows();
        server.on(
          "POST decisions",
          DECISION_ANSWERS["comes after another one"],
        );

        const seen: {
          readonly isHidden: boolean;
          readonly hasValue: boolean;
        }[] = [];

        await openReview(server, ADDED, false, () => {
          seen.push({
            isHidden: isHidden(),
            hasValue: document.body.textContent.includes(VALUE),
          });
        });
        await leaveOut(5);
        expect(document.body.textContent).toContain(ROW_DECISION);
        expect(seen.at(-1)).toEqual({ isHidden: false, hasValue: true });
        const finish = await hidesValues(last);
        await finish();

        expect(screen.getByRole("heading", { name: "Row 5" })).toBeTruthy();
        expect(alerts()).toEqual([notice()]);
        expect(document.body.textContent).not.toContain(ROW_DECISION);
        expect(seen.at(-1)).toEqual({ isHidden: true, hasValue: false });
        expect(seen).not.toContainEqual({ isHidden: true, hasValue: true });
      },
    );

    it("leaves the message about another row where it stands", async () => {
      showRows();
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      await openReview(server, ADDED);
      await leaveOut(5);
      server.on("POST decisions", DECISION_ANSWERS["is refused"]);
      await leaveOut(9);
      const [told] = alerts();
      expect(alerts()).toHaveLength(2);
      expect(told?.textContent).not.toContain(ROW_DECISION);
      const finish = await hidesValues("GET rows");
      await finish();

      expect(alerts()).toHaveLength(2);
      expect(alerts()).toContain(notice());
      expect(alerts().map(({ textContent }) => textContent)).toContain(
        told?.textContent,
      );
    });

    it("is shown without them also while it is decided again", async () => {
      showRows();
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      await openReview(server, ADDED);
      await leaveOut(5);
      const decide = decidesLater(DECISION_ANSWERS["is refused"]);
      await press(choiceIn(5, CHOICES.add_as_new.label));
      expect(document.body.textContent).toContain(VALUE);
      const finish = await hidesValues("GET rows");
      expect(isHidden()).toBe(true);
      await finish();
      expect(screen.getByRole("heading", { name: "Row 5" })).toBeTruthy();
      expect(document.body.textContent).not.toContain(VALUE);
      await decide();

      expect(alerts()).toHaveLength(1);
      expect(document.body.textContent).not.toContain(VALUE);
    });
  });

  it("is told once, and only above, to a person who leaves the page and comes back", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
    const page = await openReview(server, ADDED);
    await leaveOut(5);
    expect(notice()).toBeNull();
    await page.turn("hidden");
    await page.turn("visible");
    await pass(1000);

    await expectToldAbove();
  });

  it("is told once, and only above, also when its page comes back at once", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
    const first = await openReview(server, ADDED);
    await leaveOut(5);
    expect(document.body.textContent).toContain(ROW_DECISION);
    const second = await openBeside(first, ADDED);
    await goBack(second, first, "at once");

    await expectToldAbove();
  });

  it.each([
    [
      "kept the colleague's decision",
      async () => {
        await press(choiceIn(5, "Keep this decision"));
      },
    ],
    [
      "went on with what is saved",
      async () => {
        await search("row9");
        await press(button(PAGE_WORDS.goOn));
      },
    ],
  ])(
    "isn't told after the page was left once the person %s",
    async (_what, answerIt) => {
      showRows();
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      const page = await openReview(server, ADDED);
      await leaveOut(5);
      expect(document.body.textContent).toContain(ROW_DECISION);
      await answerIt();
      expect(alerts()).toEqual([]);
      await page.turn("hidden");
      await page.turn("visible");
      await pass(1000);

      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    },
  );

  it.each(Object.entries(DECISION_ANSWERS))(
    "is told on a page opened again when its own was closed after the decision %s",
    async (_what, reply) => {
      showRows();
      server.on("POST decisions", reply);
      await openReview(server, ADDED);
      await leaveOut(5);
      await pass(8000);
      expect(notice()).toBeNull();
      cleanup();
      await mountReview(server, ADDED);

      await expectToldAbove();
    },
  );

  it("is told on a page opened again, also when another row was decided before its own was closed", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
    await openReview(server, ADDED);
    await leaveOut(5);
    server.on("POST decisions", () => answer(decided({ revision: 7 })));
    await leaveOut(9);
    expect(document.body.textContent).toContain(ROW_DECISION);
    expect(notice()).toBeNull();
    cleanup();
    await mountReview(server, ADDED);

    await expectToldAbove();
  });

  it.each(WAYS_BACK)(
    "is told apart from one that was on its way when the page was left, and comes back %s",
    async (how) => {
      showRows();
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      const first = await openReview(server, ADDED);
      await leaveOut(5);
      const finish = decidesLater(DECISION_ANSWERS["is refused"]);
      await leaveOut(9);
      const second = await openBeside(first, ADDED);
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);
      expect(alerts()).toEqual([]);
      await finish();

      expect(alerts()).toHaveLength(1);
    },
  );

  it("isn't told again when its page is left a second time", async () => {
    showRows();
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    const first = await openReview(server, ADDED);
    await leaveOut(5);
    const second = await openBeside(first, ADDED);
    await press(button(PAGE_WORDS.goOn));
    await goBack(second, first, "at once");
    await openBeside(first, ADDED);

    expect(alerts()).toEqual([]);
  });

  it("stays at its row while the rows of every reason are read, when values are hidden", async () => {
    const rows = () =>
      answer(
        pageOf([waitingRow(3, { cells: null })], {
          hidden: true,
          reasons: REASONS,
        }),
      );

    server.shows(
      importWith(
        { needs_decision: 1, new: 1 },
        { confirm: CONFIRM, hidden: true },
      ),
    );
    server.on("GET rows", rows);
    server.on("POST decisions", DECISION_ANSWERS["is refused"]);
    await openReview(server, `${DECIDING}&reason=related`, true);
    await press(choiceIn(3, CHOICES.add_as_new.label));
    const told = alerts().map(({ textContent }) => textContent);
    expect(told).toHaveLength(1);
    expect(notice()).toBeNull();
    const finish = answersLater("GET rows", rows);
    await press(button(REVIEW_WORDS.everyReason));
    expect(screen.queryByRole("heading", { name: "Row 3" })).toBeNull();
    await finish();

    expect(alerts().map(({ textContent }) => textContent)).toEqual(told);
    expect(notice()).toBeNull();
  });

  it.each(["before", "after"] as const)(
    "isn't shown at its row again, not even for a moment, when it was refused %s the page was left",
    async (when) => {
      showRows();
      const finish = decidesLater(DECISION_ANSWERS["is refused"]);
      const page = await openReview(server, ADDED);
      await leaveOut(5);

      if (when === "before") {
        await finish();
      }

      await page.turn("hidden");
      await finish();
      const gone = await goneAfterReturn(page);

      expect(gone).not.toContain(OUTCOMES.changed_elsewhere.reason);
      await expectToldAbove();
    },
  );
});

describe("#2567 an edit that isn't saved and whose rows are gone", () => {
  const showsFixing = (changes: Partial<ImportAnswer> = {}) => {
    server.shows(importWith({ needs_fixing: 1, new: 1 }, changes));
  };

  const replies = {
    "is refused": () => refuse("changed_elsewhere"),
    "gets no answer": async () =>
      await Promise.reject(new TypeError("Failed to fetch")),
  };

  const closedBy = {
    "a new check": {
      revision: 9,
      confirm: CONFIRM,
      groups: groupsOf({ new: 2 }),
      plan: { revision: 3, rows: 2, new: 2, updates: 0, needsFixing: 0 },
    },
    "a colleague's start": {
      revision: 9,
      confirmed: true,
      status: { code: "importing", label: "Importing" },
    },
  } satisfies Record<string, Partial<ImportAnswer>>;

  it.each(
    Object.entries(closedBy).flatMap(([by, changes]) =>
      Object.entries(replies).map(([what, reply]) => ({
        what,
        by,
        changes,
        reply,
      })),
    ),
  )(
    "is told above when it $what and $by closes them",
    async ({ changes, reply }) => {
      showsFixing();
      server.on("POST edits", async () => {
        showsFixing(changes);

        return await reply();
      });
      await openReview(server, FIXING);
      await leaveRowOut();
      await pass(8000);
      await readAgain();

      expect(alerts()).toEqual([notice()]);
    },
  );

  it.each(Object.entries(replies))(
    "moves above when the person closes them after the edit %s",
    async (_what, reply) => {
      showsFixing();
      server.on("POST edits", reply);
      await openReview(server, FIXING);
      await leaveRowOut();
      await pass(8000);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      await press(link(/^New/));

      expect(alerts()).toEqual([notice()]);
      await press(link(/^Needs fixing/));
      expect(alerts()).toEqual([notice()]);
    },
  );

  it.each([
    ["isn't saved", () => refuse("changed_elsewhere"), 1],
    [
      "is saved",
      () => Response.json({ ...saved(8), operationRevision: 8, changed: 1 }),
      0,
    ],
  ])(
    "is still waited for when a colleague starts the import, and told if it %s",
    async (_what, reply, told) => {
      showsFixing();
      const finish = answersLater("POST edits", reply);
      await openReview(server, FIXING);
      await leaveRowOut();
      showsFixing(closedBy["a colleague's start"]);
      await readAgain();
      expect(alerts()).toEqual([]);
      await finish();
      await pass(2000);

      expect(alerts()).toHaveLength(told);
      expect(notice() === null).toBe(told === 0);
    },
  );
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

  const checkedAgain = (
    revision: number,
    changes: Partial<ImportAnswer> = {},
  ) =>
    corrected(revision, {
      plan: { revision: 3, rows: 2, new: 2, updates: 0, needsFixing: 0 },
      ...changes,
    });

  const isKept = () => screen.queryByText(unsavedEdit(4, 2)) !== null;

  const showsSurname = (value: string | null) => {
    server.on("GET rows", () => answer(pageOf([surnameRow(4, value)])));
  };

  const corrects = async (after = corrected(8), theirs = "Reyes") => {
    server.shows(corrected(7));
    showsSurname("Old");

    const lose = answersLater("POST edits", () => {
      server.shows(after);
      showsSurname(theirs);

      return changedBy(TOO_LATE);
    });

    const page = await openReview(server, FIXING);
    await correctSurname("Old", MINE);

    return { page, lose };
  };

  const startsCorrection = () => {
    fireEvent.keyDown(screen.getByRole("gridcell", { name: "Old" }), {
      key: "Enter",
    });
    const edit = screen.getByRole("textbox", { name: /^Last name, row/u });
    fireEvent.change(edit, { target: { value: MINE } });
    fireEvent.keyDown(edit, { key: "Enter" });
  };

  const pressAtOnce = async (...presses: readonly (() => void)[]) => {
    for (const start of presses) {
      start();
    }

    await pass();
  };

  const fixed = (revision: number) =>
    Response.json({
      ...saved(revision),
      operationRevision: revision,
      changed: 1,
    });

  const clears = () => within(modes()).getAllByRole("button");

  it("holds Confirm until the person answers it, after a colleague checked the rows again", async () => {
    const { lose } = await corrects(checkedAgain(10));
    await lose();
    expect(isKept()).toBe(true);
    expect(notice()).toBeNull();
    expect(reasonAtConfirm()).toContain(WAITS);
    await confirm();
    expect(server.askedFor("POST confirm")).toEqual([]);

    await press(button(CORRECTION_WORDS.dismissYours));
    expect(isKept()).toBe(false);
    expect(waitsWithConfirm()).toBe(false);
  });

  const NEEDS_CHECK = corrected(8, {
    confirm: null,
    plan: {
      revision: 2,
      rows: 2,
      new: 1,
      updates: 0,
      needsFixing: 1,
      needsCheck: true,
    },
  });

  const DUE = checkedAgain(10, {
    confirm: null,
    columnModes: COLUMNS.map((column) => ({
      ...column,
      clear: {
        isOn: true,
        isConfirmed: false,
        values: 3,
        since: 5,
        words: "3 stored values would be cleared.",
        note: null,
        may: ["confirm", "take_back"],
      },
    })),
  });

  it.each([
    ["a Clear that can be chosen", NEEDS_CHECK, 1],
    ["a Clear that is due", DUE, 2],
  ])(
    "holds %s until the person answers it, and says why",
    async (_what, after, buttons) => {
      const { lose } = await corrects(after);
      await lose();
      expect(clears()).toHaveLength(buttons);

      for (const each of clears()) {
        expect(isWaiting(each)).toBe(true);
        expect(reasonAt(each)).toContain(WAITS);
        fireEvent.click(each);
      }

      await pass();
      expect(screen.getAllByText(WAITS)).toHaveLength(1);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(server.askedFor("POST clear")).toEqual([]);

      await press(button(CORRECTION_WORDS.dismissYours));
      expect(clears().filter(isWaiting)).toEqual([]);
      expect(screen.queryByText(WAITS)).toBeNull();
    },
  );

  it("gives no reason among the columns while no Clear is offered", async () => {
    const { lose } = await corrects({
      ...NEEDS_CHECK,
      columnModes: COLUMNS.map((column) => ({ ...column, clear: null })),
    });

    await lose();

    expect(isKept()).toBe(true);
    expect(within(modes()).queryByText(WAITS)).toBeNull();
  });

  it("holds a Clear whose question was open already, and says that it wasn't saved", async () => {
    const due = { columnModes: DUE.columnModes ?? [] };
    server.shows(corrected(7, due));
    showsSurname("Old");

    const lose = answersLater("POST edits", () => {
      server.shows(corrected(8, due));
      showsSurname("Reyes");

      return changedBy(TOO_LATE);
    });

    await openReview(server, FIXING);
    await pressAtOnce(startsCorrection, () => {
      fireEvent.click(clears()[0] ?? document.body);
    });
    await lose();
    expect(isKept()).toBe(true);
    await press(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: clearValues(3),
      }),
    );

    expect(server.askedFor("POST clear")).toEqual([]);
    expect(modes().textContent).toContain(CLEAR_NOTES.notSaved);
    expect(modes().textContent).toContain(WAITS);
    expect(isKept()).toBe(true);
  });

  it("isn't lost to another edit that the person asks for in the same moment", async () => {
    server.shows(corrected(7));
    server.on("GET rows", () =>
      answer(pageOf([surnameRow(4, "Old"), surnameRow(5, "Ann")])),
    );

    const lose = answersLater("POST edits", () => {
      server.shows(corrected(8));
      server.on("GET rows", () =>
        answer(pageOf([surnameRow(4, "Reyes"), surnameRow(5, "Ann")])),
      );

      return changedBy(TOO_LATE);
    });

    await openReview(server, FIXING);
    await pressAtOnce(startsCorrection, () => {
      fireEvent.click(button("Leave out row 5"));
    });

    expect(server.askedFor("POST edits")).toMatchObject([
      { sent: { action: "fix", row: 4 } },
    ]);
    await lose();
    expect(isKept()).toBe(true);
  });

  it.each([
    ["a second press", CORRECTION_WORDS.saveYours],
    ["a dismissal", CORRECTION_WORDS.dismissYours],
  ])(
    "is asked about again after %s in the same moment",
    async (_what, label) => {
      const { lose } = await corrects();
      await lose();

      const finish = answersLater("POST edits", () =>
        refuse("not_switched_on"),
      );

      await pressAtOnce(
        () => {
          fireEvent.click(button(CORRECTION_WORDS.saveYours));
        },
        () => {
          fireEvent.click(button(label));
        },
      );
      expect(server.askedFor("POST edits")).toHaveLength(2);
      await finish();
      await pass(1000);

      expect(server.askedFor("POST edits")).toHaveLength(2);
      expect(isKept()).toBe(true);
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
    },
  );

  it("is asked about when a colleague saved the same letters in another case", async () => {
    const { lose } = await corrects(NEEDS_CHECK, MINE.toLowerCase());
    await lose();

    expect(screen.getByRole("gridcell", { name: "chen" })).toBeDefined();
    expect(isKept()).toBe(true);
  });

  it("frees each Clear once the person saved their own value", async () => {
    const { lose } = await corrects(NEEDS_CHECK);
    await lose();
    server.on("POST edits", () => {
      server.shows({ ...NEEDS_CHECK, revision: 9 });

      return fixed(9);
    });
    await press(button(CORRECTION_WORDS.saveYours));

    expect(isKept()).toBe(false);
    expect(clears().filter(isWaiting)).toEqual([]);
  });

  it("isn't asked about when a colleague saved the same value first", async () => {
    const { lose } = await corrects(NEEDS_CHECK, MINE);
    await lose();

    expect(screen.getByRole("gridcell", { name: MINE })).toBeDefined();
    expect(isKept()).toBe(false);
    expect(alerts()).toEqual([]);
    expect(clears().filter(isWaiting)).toEqual([]);
  });

  it("isn't asked about any more once the page shows that the next try was saved after all", async () => {
    const { lose } = await corrects(NEEDS_CHECK);
    await lose();
    server.on("POST edits", async () => {
      server.shows({ ...NEEDS_CHECK, revision: 9 });
      showsSurname(MINE);

      return await Promise.reject(new TypeError("Failed to fetch"));
    });
    await press(button(CORRECTION_WORDS.saveYours));
    await readAgain();
    expect(isKept()).toBe(true);
    await pass(8000);

    expect(server.askedFor("POST edits")).toHaveLength(5);
    expect(screen.getByRole("gridcell", { name: MINE })).toBeDefined();
    expect(isKept()).toBe(false);
    expect(alerts()).toEqual([]);
    expect(clears().filter(isWaiting)).toEqual([]);
  });

  describe("while the next try is on its way", () => {
    const savesLater = async () => {
      const { lose } = await corrects();
      await lose();

      const finish = answersLater("POST edits", () => {
        server.shows(corrected(9));
        showsSurname("Ortiz");

        return changedBy(TOO_LATE);
      });

      await press(button(CORRECTION_WORDS.saveYours));

      return finish;
    };

    const reopening = {
      "at its place": async () => {
        await pass();
      },
      "with its rows closed": async () => {
        await press(link(/^New/));
      },
      "with its rows opened again": async () => {
        await press(link(/^New/));
        await press(link(/^Needs fixing/));
      },
    };

    it.each(Object.entries(reopening))(
      "can't be dismissed, %s",
      async (_where, reopen) => {
        const finish = await savesLater();
        await reopen();
        const dismiss = button(CORRECTION_WORDS.dismissYours);
        expect(isWaiting(dismiss)).toBe(true);
        await press(dismiss);
        expect(isKept()).toBe(true);
        expect(document.activeElement).toBe(dismiss);

        await finish();
        await pass(1000);
        expect(isKept()).toBe(true);
        expect(notice()).toBeNull();
        await press(button(CORRECTION_WORDS.dismissYours));
        expect(isKept()).toBe(false);
        expect(alerts()).toEqual([]);
      },
    );

    it("isn't sent a second time", async () => {
      const finish = await savesLater();
      await press(link(/^New/));
      await press(link(/^Needs fixing/));
      const again = button(CORRECTION_WORDS.saveYours);
      expect(isWaiting(again)).toBe(true);
      await press(again);
      expect(server.askedFor("POST edits")).toHaveLength(2);
      await finish();

      expect(isWaiting(button(CORRECTION_WORDS.saveYours))).toBe(false);
    });
  });

  it.each([
    ["is refused", () => changedBy(TOO_LATE), true],
    ["is saved", () => fixed(8), false],
  ])(
    "waits for an earlier one on its way, also when the rows were opened again, until it %s",
    async (_what, reply, keeps) => {
      const second = surnameRow(5, "Ann");
      server.shows(corrected(7));
      server.on("GET rows", () =>
        answer(pageOf([surnameRow(4, "Old"), second])),
      );

      const finish = answersLater("POST edits", () => {
        server.shows(corrected(8));
        server.on("GET rows", () =>
          answer(pageOf([surnameRow(4, keeps ? "Reyes" : MINE), second])),
        );

        return reply();
      });

      await openReview(server, FIXING);
      await correctSurname("Old", MINE);
      await press(link(/^New/));
      await press(link(/^Needs fixing/));

      const open = () => {
        fireEvent.keyDown(screen.getByRole("gridcell", { name: "Ann" }), {
          key: "Enter",
        });
      };

      open();
      expect(
        screen.queryByRole("textbox", { name: /^Last name, row/u }),
      ).toBeNull();
      await press(button("Leave out row 5"));
      expect(server.askedFor("POST edits")).toHaveLength(1);
      await finish();
      await pass(1000);

      expect(isKept()).toBe(keeps);
      open();
      expect(
        screen.queryByRole("textbox", { name: /^Last name, row/u }) === null,
      ).toBe(keeps);
    },
  );

  describe("leaves the keyboard where the person can go on", () => {
    const dismiss = async () => {
      await press(button(CORRECTION_WORDS.dismissYours));
    };

    it("after the person dismissed it among its rows", async () => {
      const { lose } = await corrects();
      await lose();
      await dismiss();

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
      );
    });

    it("after the person saved their own value", async () => {
      const { lose } = await corrects();
      await lose();
      server.on("POST edits", () => {
        server.shows(corrected(9));

        return fixed(9);
      });
      await press(button(CORRECTION_WORDS.saveYours));

      expect(isKept()).toBe(false);
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
      );
    });

    it("while the rows are read after the person's own value lost again", async () => {
      const { lose } = await corrects();
      await lose();
      const read = Promise.withResolvers<null>();
      server.on("POST edits", () => {
        server.shows(corrected(9));
        server.on("GET rows", async () => {
          await read.promise;

          return answer(pageOf([surnameRow(4, "Davis")]));
        });

        return changedBy(TOO_LATE);
      });
      await press(button(CORRECTION_WORDS.saveYours));
      const again = button(CORRECTION_WORDS.saveYours);
      expect(document.activeElement).toBe(again);
      expect(isWaiting(again)).toBe(true);
      read.resolve(null);
      await pass(1000);

      expect(document.body.textContent).toContain("Davis");
      expect(document.activeElement).toBe(button(CORRECTION_WORDS.saveYours));
      expect(isWaiting(button(CORRECTION_WORDS.saveYours))).toBe(false);
    });

    it("when the person's own value lost again and the row needs no fixing any more", async () => {
      const { lose } = await corrects();
      await lose();
      server.on("POST edits", () => {
        server.shows(corrected(9));
        server.on("GET rows", () => answer(pageOf([surnameRow(5, "Ann")])));

        return changedBy(TOO_LATE);
      });
      await press(button(CORRECTION_WORDS.saveYours));
      await pass(1000);

      expect(isKept()).toBe(true);
      expect(
        screen.queryByRole("button", { name: CORRECTION_WORDS.saveYours }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
      );
    });

    it("after the person took back the last fix", async () => {
      server.shows(corrected(7));
      showsSurname("Old");
      server.on("POST edits", () => {
        server.shows(corrected(8));
        showsSurname(MINE);

        return fixed(8);
      });
      await openReview(server, FIXING);
      await correctSurname("Old", MINE);
      server.on("POST edits", () => {
        server.shows(corrected(9));
        showsSurname("Old");

        return fixed(9);
      });
      await press(button(CORRECTION_WORDS.undoLast));

      expect(
        screen.queryByRole("button", { name: CORRECTION_WORDS.undoLast }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
      );
    });

    it.each([
      ["some cells would change", { changed: 2 }, replaceIn(2)],
      ["no cell would", { changed: 0 }, CORRECTION_WORDS.noChanges],
      [
        "too many would",
        { changed: 9000, overBudget: true },
        tooManyToReplace(9000),
      ],
    ])("after the person counted and %s", async (_what, counted, words) => {
      server.shows(corrected(7));
      showsSurname("Old");
      server.on("POST edits", () =>
        Response.json({ ...saved(7), operationRevision: 7, ...counted }),
      );
      await openReview(server, FIXING);
      fireEvent.change(
        screen.getByRole("textbox", { name: CORRECTION_WORDS.find }),
        { target: { value: "Old" } },
      );
      await press(button(CORRECTION_WORDS.countChanges));

      expect(
        screen.queryByRole("button", { name: CORRECTION_WORDS.countChanges }),
      ).toBeNull();
      expect(document.activeElement?.textContent).toBe(words);
    });

    it.each([
      ["is saved", () => fixed(8)],
      ["isn't saved", () => refuse("not_switched_on")],
    ])(
      "after the person replaced what was counted and it %s",
      async (_what, reply) => {
        server.shows(corrected(7));
        showsSurname("Old");
        server.on("POST edits", () =>
          Response.json({ ...saved(7), operationRevision: 7, changed: 2 }),
        );
        await openReview(server, FIXING);
        fireEvent.change(
          screen.getByRole("textbox", { name: CORRECTION_WORDS.find }),
          { target: { value: "Old" } },
        );
        await press(button(CORRECTION_WORDS.countChanges));
        server.on("POST edits", reply);
        await press(button(replaceIn(2)));

        expect(server.askedFor("POST edits")).toHaveLength(2);
        expect(document.activeElement).toBe(
          screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
        );
      },
    );

    it("after the person dismissed it with its rows closed", async () => {
      const { lose } = await corrects();
      await lose();
      await press(link(/^New/));
      await dismiss();

      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 3, name: "Review and import" }),
      );
    });

    it("after a colleague's change took away the button to take back the last fix", async () => {
      server.shows(corrected(7));
      showsSurname("Old");
      server.on("POST edits", () => {
        server.shows(corrected(8));
        showsSurname(MINE);

        return fixed(8);
      });
      await openReview(server, FIXING);
      await correctSurname("Old", MINE);
      button(CORRECTION_WORDS.undoLast).focus();
      server.shows(corrected(9));
      await readAgain();

      expect(
        screen.queryByRole("button", { name: CORRECTION_WORDS.undoLast }),
      ).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 4, name: "Needs fixing" }),
      );
    });

    it("but doesn't move it when something new is offered", async () => {
      server.shows(corrected(7));
      showsSurname("Old");

      const finish = answersLater("POST edits", () => {
        server.shows(corrected(8));
        showsSurname(MINE);

        return fixed(8);
      });

      await openReview(server, FIXING);
      await correctSurname("Old", MINE);
      const field = screen.getByRole("textbox", { name: SEARCH });
      act(() => {
        field.focus();
        field.blur();
      });
      expect(document.activeElement).toBe(document.body);
      await finish();

      expect(button(CORRECTION_WORDS.undoLast)).toBeDefined();
      expect(document.activeElement).toBe(document.body);
    });

    it("but doesn't take it from a person who searches while the cells are counted", async () => {
      server.shows(corrected(7));
      showsSurname("Old");

      const finish = answersLater("POST edits", () =>
        Response.json({ ...saved(7), operationRevision: 7, changed: 2 }),
      );

      await openReview(server, FIXING);
      fireEvent.change(
        screen.getByRole("textbox", { name: CORRECTION_WORDS.find }),
        { target: { value: "Old" } },
      );
      await press(button(CORRECTION_WORDS.countChanges));
      const field = screen.getByRole("textbox", { name: SEARCH });
      field.focus();
      await finish();

      expect(button(replaceIn(2))).toBeDefined();
      expect(document.activeElement).toBe(field);
    });

    it("but doesn't take it from a person who is somewhere else", async () => {
      const { lose } = await corrects(NEEDS_CHECK);
      await lose();
      const field = screen.getByRole("textbox", { name: SEARCH });
      field.focus();
      showsSurname(MINE);
      server.shows({ ...NEEDS_CHECK, revision: 9 });
      await readAgain();

      expect(isKept()).toBe(false);
      expect(document.activeElement).toBe(field);
    });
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

  const triesAgain = async (reply: () => Response) => {
    const { page, lose } = await corrects();
    await lose();
    const finish = answersLater("POST edits", reply);
    await press(button(CORRECTION_WORDS.saveYours));

    return { page, finish };
  };

  it.each([
    ["is saved", () => fixed(9), 0],
    ["isn't saved", () => refuse("changed_elsewhere"), 1],
  ] as const)(
    "is told on a page opened again only when the next try %s",
    async (_what, reply, told) => {
      const { finish } = await triesAgain(reply);
      cleanup();
      await mountReview(server);
      expect(alerts()).toEqual([]);
      await finish();

      expect(alerts()).toHaveLength(told);
      expect(notice() === null).toBe(told === 0);
    },
  );

  it("isn't told when the next try ends with the person's access after the page was left", async () => {
    const { page, finish } = await triesAgain(() => refuse("access_refused"));
    await page.turn("hidden");
    await finish();
    await page.turn("visible");
    await pass(2000);

    expect(screen.getByRole("heading", { level: 3 })).toBeDefined();
    expect(notice()).toBeNull();
  });

  const endsSession = async (refused: "GET" | "GET rows" = "GET") => {
    server.on(refused, () => refuse("sign_in_needed"));
    await readAgain();
    await pass(2000);
    expect(isKept()).toBe(false);
    expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();
  };

  const signsInAgain = async (revision: number) => {
    server.shows(corrected(revision));
    showsSurname("Reyes");
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);
    expect(screen.queryByRole("button", { name: CONFIRM })).not.toBeNull();
    expect(isKept()).toBe(false);
  };

  it.each(["GET", "GET rows"] as const)(
    "is told above once the same person is signed in again after a %s",
    async (refused) => {
      const { lose } = await corrects();
      await lose();
      expect(isKept()).toBe(true);
      await endsSession(refused);
      await signsInAgain(9);

      expect(alerts()).toEqual([notice()]);
      expect(reasonAtConfirm()).toContain(PAGE_WORDS.maybeLost);
    },
  );

  it.each([
    ["before", "changed_elsewhere"],
    ["before", "sign_in_needed"],
    ["after", "changed_elsewhere"],
    ["after", "sign_in_needed"],
  ] as const)(
    "is told above when its next try ends %s the same person is signed in again, with %s",
    async (when, code) => {
      const { finish } = await triesAgain(() => refuse(code));
      await endsSession();

      const signsIn = async () => {
        await signsInAgain(9);
      };

      const [first, second] =
        when === "before" ? [finish, signsIn] : [signsIn, finish];

      await first();
      expect(notice()).toBeNull();
      await second();
      await pass(1000);

      expect(alerts()).toEqual([notice()]);
      expect(reasonAtConfirm()).toContain(PAGE_WORDS.maybeLost);
    },
  );

  it("isn't told when its next try got through while the person was signed out", async () => {
    const { finish } = await triesAgain(() => fixed(9));
    await endsSession();
    await finish();
    await signsInAgain(9);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  it.each([
    ["gets no answer", "temporarily_unavailable"],
    ["is refused for another reason", "not_switched_on"],
  ] as const)("says at its rows that the first try %s", async (_what, code) => {
    server.shows(corrected(7));
    showsSurname("Old");
    server.on("POST edits", () => refuse(code));
    await openReview(server, FIXING);
    await correctSurname("Old", MINE);
    await pass(8000);

    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    expect(isKept()).toBe(false);
  });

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

  it("is told once when the import is the first to say that values are hidden", async () => {
    const { lose } = await corrects();
    await lose();
    server.shows(corrected(9, { hidden: true }));

    const finish = answersLater("GET rows", () =>
      answer(pageOf([surnameRow(4, null)], { hidden: true })),
    );

    await readAgain();
    expect(isKept()).toBe(false);
    expect(alerts()).toEqual([notice()]);
    await finish();
    await finish();

    expect(screen.queryByRole("textbox", { name: SEARCH })).toBeNull();
    expect(alerts()).toEqual([notice()]);
  });

  describe("while the next try is on its way and its question goes away", () => {
    const WITHHELD = pageOf([surnameRow(4, null)]);

    const answers = [
      { what: "is saved", reply: () => fixed(10), told: 0 },
      { what: "isn't saved", reply: () => refuse("not_switched_on"), told: 1 },
      { what: "loses again", reply: () => changedBy(TOO_LATE), told: 1 },
    ];

    it.each(
      [
        { why: "the columns were set anew", changes: ANEW },
        { why: "the newest value is withheld", changes: {} },
      ].flatMap((gone) => answers.map((reply) => ({ ...gone, ...reply }))),
    )("as $why, and it $what then", async ({ changes, reply, told }) => {
      const { lose } = await corrects();
      await lose();

      const finish = answersLater("POST edits", () => {
        server.shows(corrected(10, changes));

        return reply();
      });

      await press(button(CORRECTION_WORDS.saveYours));
      server.shows(corrected(9, changes));
      server.on("GET rows", () => answer(WITHHELD));
      await readAgain();
      expect(isKept()).toBe(false);
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(true);
      await finish();
      await pass(2000);

      expect(isKept()).toBe(false);
      expect(alerts()).toEqual(told === 0 ? [] : [notice()]);
      expect(waitsWithConfirm()).toBe(told > 0);
    });

    it.each(answers)(
      "as access ended, and it $what after the person may see the import again",
      async ({ reply, told }) => {
        const { lose } = await corrects();
        await lose();

        const finish = answersLater("POST edits", () => {
          server.shows(corrected(10));

          return reply();
        });

        await press(button(CORRECTION_WORDS.saveYours));
        server.on("GET", () => refuse("access_refused"));
        await readAgain();
        server.shows(corrected(9));
        await press(button(PAGE_WORDS.tryAgain));
        expect(isKept()).toBe(false);
        expect(alerts()).toEqual([]);
        await finish();
        await pass(2000);

        expect(isKept()).toBe(false);
        expect(alerts()).toEqual(told === 0 ? [] : [notice()]);
        expect(waitsWithConfirm()).toBe(told > 0);
      },
    );
  });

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
      showsSurname(null);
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

  const isRefusedAgain = async (code: "access_refused" | "sign_in_needed") => {
    const { lose } = await corrects();
    await lose();
    server.on("POST edits", () => refuse(code));
    await press(button(CORRECTION_WORDS.saveYours));
    await pass(2000);
    expect(isKept()).toBe(false);
  };

  it("is told to nobody when the next try is refused with access_refused, and the import can still be read", async () => {
    await isRefusedAgain("access_refused");

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("is told above when the next try says that the person is signed out, and the import can still be read", async () => {
    await isRefusedAgain("sign_in_needed");

    expect(alerts()).toEqual([notice()]);
    expect(waitsWithConfirm()).toBe(true);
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

describe("#2561 a message that stands among its rows when access ends", () => {
  const decides = async () => {
    await openReview(server, DECIDING);
    await press(choiceIn(3, CHOICES.leave_out.label));
  };

  const standing = {
    "a refused decision": async () => {
      server.on("POST decisions", DECISION_ANSWERS["is refused"]);
      await decides();
    },
    "a decision that comes after another one": async () => {
      server.on("POST decisions", DECISION_ANSWERS["comes after another one"]);
      await decides();
    },
    "a refused edit": async () => {
      server.on("POST edits", () => refuse("changed_elsewhere"));
      await openReview(server, FIXING);
      await leaveRowOut();
    },
  };

  const ROWS = pageOf([waitingRow(3)]);

  const endings = Object.entries(standing).flatMap(([what, stand]) =>
    (["GET", "GET rows"] as const).map((refused) => ({
      what,
      stand,
      refused,
    })),
  );

  const endsAccess = async (
    stand: () => Promise<void>,
    refused: "GET" | "GET rows",
    code: "access_refused" | "sign_in_needed",
  ) => {
    await stand();
    await pass(2000);
    expect(alerts()).toHaveLength(1);
    expect(notice()).toBeNull();
    server.on(refused, () => refuse(code));
    await readAgain();
    await pass(2000);
    server.shows(viewAt(9));
    server.on("GET rows", () => answer(ROWS));
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);
  };

  it.each(endings)(
    "is told to nobody after $what and a $refused with access_refused",
    async ({ stand, refused }) => {
      await endsAccess(stand, refused, "access_refused");

      expect(waitsWithConfirm()).toBe(false);
      expect(alerts()).toEqual([]);
    },
  );

  it.each(endings)(
    "is told above after $what, once the same person is signed in again after a $refused",
    async ({ stand, refused }) => {
      await endsAccess(stand, refused, "sign_in_needed");

      expect(waitsWithConfirm()).toBe(true);
      expect(alerts()).toEqual([notice()]);
    },
  );

  const signsInAgain = async (after: ImportAnswer) => {
    server.on("GET", () => refuse("sign_in_needed"));
    await readAgain();
    await pass(1000);
    expect(document.body.textContent).toContain(OUTCOMES.sign_in_needed.reason);
    server.shows(after);
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);
  };

  const importing = (revision: number) => ({
    ...started(revision),
    end: { wish: "stop" as const, label: STOP, note: "Saved rows stay." },
  });

  const asksForTheStep = {
    "a refused Confirm": async () => {
      server.on("POST confirm", () => refuse("request_refused"));
      await openReview(server);
      await confirm();

      return viewAt(9);
    },
    "a Confirm without an answer": async () => {
      server.on("POST confirm", () => refuse("temporarily_unavailable"));
      await openReview(server);
      await confirm();
      await pass(8000);

      return viewAt(9);
    },
    "a refused Stop": async () => {
      server.on("POST end", () => refuse("request_refused"));
      server.shows(importing(8));
      await openReview(server);
      await press(button(STOP));

      return importing(9);
    },
  };

  it.each(Object.entries(asksForTheStep))(
    "is told above after %s, once the same person is signed in again",
    async (_what, asks) => {
      const after = await asks();
      expect(alerts()).toHaveLength(1);
      expect(notice()).toBeNull();
      await signsInAgain(after);

      expect(alerts()).toEqual([notice()]);
    },
  );

  it("is told no more after a Confirm that got through before the same person signed in again", async () => {
    await asksForTheStep["a Confirm without an answer"]();
    await signsInAgain(started(9));

    expect(alerts()).toEqual([]);
  });

  it("is told no more after the page moved on from it before the session ended", async () => {
    await asksForTheStep["a refused Confirm"]();
    server.shows(
      viewAt(9, { status: { code: "checking_file", label: "Checking file" } }),
    );
    await readAgain();
    expect(alerts()).toEqual([]);
    await signsInAgain(viewAt(10));

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("stays at its column after a Clear that wasn't saved, also when the person is away for long", async () => {
    server.on("POST clear", () => refuse("request_refused"));
    await openReview(server);
    await clear();
    server.on("GET", () => refuse("sign_in_needed"));
    await readAgain();
    await pass(3_600_000);
    server.shows(viewAt(9));
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);

    expect(modes().textContent).toContain(CLEAR_NOTES.notSaved);
    expect(notice()).toBeNull();
  });

  it("is told about a change that fails while the import can't be read again", async () => {
    const finish = answersLater(
      "POST decisions",
      DECISION_ANSWERS["is refused"],
    );

    await decides();
    await goTo("Columns");
    server.on("GET", () => refuse("temporarily_unavailable"));
    await readAgain();
    expect(document.body.textContent).toContain(PAGE_WORDS.notRefreshed);
    expect(notice()).toBeNull();
    await finish();

    expect(notice()).not.toBeNull();
  });

  it.each([
    ["a decision", "POST decisions", decides],
    [
      "a choice for a column",
      "POST mode",
      async () => {
        await openReview(server);
        await ignore();
      },
    ],
  ])(
    "is told about %s that fails after the person may see the import again",
    async (_what, address, change) => {
      const finish = refusedAt(address, 10);
      await change();
      server.on("GET", () => refuse("access_refused"));
      await readAgain();
      server.shows(viewAt(9));
      await press(button(PAGE_WORDS.tryAgain));
      expect(notice()).toBeNull();
      await finish();

      expect(alerts()).toEqual([notice()]);
      expect(waitsWithConfirm()).toBe(true);
    },
  );

  const CHANGES: readonly [string, string, string, () => Promise<void>][] = [
    [
      "a decision",
      "POST decisions",
      DECIDING,
      async () => {
        await press(choiceIn(3, CHOICES.leave_out.label));
      },
    ],
    ["a corrected row", "POST edits", FIXING, leaveRowOut],
    ["a Clear", "POST clear", "", clear],
    ["Confirm", "POST confirm", "", confirm],
  ];

  const signsInOn = {
    "is still open": async () => {
      await press(button(PAGE_WORDS.tryAgain));
    },
    "was hidden": async (page: Page, search: string) => {
      await page.turn("hidden");
      await mountReview(server, search);
    },
    "was closed": async (_page: Page, search: string) => {
      cleanup();
      await mountReview(server, search);
    },
  };

  const returns = Object.entries(signsInOn).flatMap(([what, signsIn]) =>
    (["changed_elsewhere", "sign_in_needed"] as const).flatMap((code) =>
      (["before", "after"] as const).map((when) => ({
        what,
        signsIn,
        code,
        when,
      })),
    ),
  );

  describe.each(returns)(
    "when the page $what and $code comes $when the same person signed in again",
    ({ signsIn, code, when }) => {
      it.each(CHANGES)("is told above about %s", async (...given) => {
        const [, address, search, change] = given;
        const finish = answersLater(address, () => refuse(code));
        const page = await openReview(server, search);
        await change();
        server.on("GET", () => refuse("sign_in_needed"));
        await readAgain();
        expect(screen.queryByRole("button", { name: CONFIRM })).toBeNull();

        const comesBack = async () => {
          server.shows(viewAt(10));
          await signsIn(page, search);
          await pass(1000);
          expect(
            screen.queryByRole("button", { name: CONFIRM }),
          ).not.toBeNull();
        };

        const [first, second] =
          when === "before" ? [finish, comesBack] : [comesBack, finish];

        await first();
        expect(notice()).toBeNull();
        await second();
        await pass(1000);

        expect(alerts()).toEqual([notice()]);
        expect(waitsWithConfirm()).toBe(true);
      });
    },
  );

  it.each(CHANGES.filter(([what]) => what !== "a Clear"))(
    "is told above about %s that is the first to say that the person is signed out",
    async (_what, address, search, change) => {
      server.on(address, () => {
        server.on("GET", () => refuse("sign_in_needed"));

        return refuse("sign_in_needed");
      });
      await openReview(server, search);
      await change();
      await pass(1000);
      expect(document.body.textContent).toContain(
        OUTCOMES.sign_in_needed.reason,
      );
      server.shows(viewAt(10));
      await press(button(PAGE_WORDS.tryAgain));
      await pass(1000);

      expect(alerts()).toEqual([notice()]);
      expect(waitsWithConfirm()).toBe(true);
    },
  );

  it("stays at its column after a Clear that is the first to say that the person is signed out", async () => {
    server.on("POST clear", () => {
      server.on("GET", () => refuse("sign_in_needed"));

      return refuse("sign_in_needed");
    });
    await openReview(server);
    await clear();
    await pass(1000);
    server.shows(viewAt(10));
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);

    expect(modes().textContent).toContain(CLEAR_NOTES.notSaved);
    expect(notice()).toBeNull();
  });

  it("is told nothing about a choice that fails while the import is refused", async () => {
    const finish = answersLater("POST mode", () => refuse("changed_elsewhere"));
    await openReview(server);
    await ignore();
    server.on("GET", () => refuse("access_refused"));
    await readAgain();
    await finish();
    server.shows(viewAt(9));
    await press(button(PAGE_WORDS.tryAgain));
    await pass(1000);

    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });
});

describe("#2566 a column left alone on Review when the session ends", () => {
  beforeEach(async () => {
    await openUploadScope();
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
  });

  const ignoresAsTheSessionEnds = async () => {
    const finish = answersLater("POST mode", () => refuse("changed_elsewhere"));
    const page = await openReview(server);
    await ignore();
    server.on("GET", () => refuse("sign_in_needed"));
    await readAgain();
    expect(document.body.textContent).toContain(OUTCOMES.sign_in_needed.reason);

    return { page, finish };
  };

  const follows = async () => {
    server.shows(viewAt(9, { followOnly: true, prepared: null }));
    await press(button(PAGE_WORDS.tryAgain));
    expect(document.body.textContent).toContain(PAGE_WORDS.followOnly);
  };

  it.each<[string, (finish: () => Promise<void>) => Promise<void>]>([
    [
      "was closed before the save failed",
      async (finish) => {
        cleanup();
        await finish();
      },
    ],
    [
      "was closed after the save failed",
      async (finish) => {
        await finish();
        cleanup();
      },
    ],
    [
      "could only follow the import before the save failed",
      async (finish) => {
        await follows();
        await finish();
        cleanup();
      },
    ],
    [
      "could only follow the import after the save failed",
      async (finish) => {
        await finish();
        await follows();
        cleanup();
      },
    ],
  ])("is told about once its page %s", async (_what, ends) => {
    const { finish } = await ignoresAsTheSessionEnds();
    await ends(finish);
    server.shows(viewAt(9));
    await mountReview(server);

    expect(isIgnored()).toBe(false);
    expect(alerts()).toEqual([notice()]);
    expect(waitsWithConfirm()).toBe(true);
  });

  const LIMITED = {
    follow: { followOnly: true, prepared: null },
    start: { prepared: null },
  };

  const mayOnly = async (
    what: keyof typeof LIMITED,
    revision: number,
    again: () => Promise<void> = readAgain,
  ) => {
    server.shows(viewAt(revision, LIMITED[what]));
    await again();
    expect(document.body.textContent?.includes(PAGE_WORDS.followOnly)).toBe(
      what === "follow",
    );
  };

  const signsIn = async () => {
    await press(button(PAGE_WORDS.tryAgain));
  };

  const expectNoneLeft = async () => {
    expect(isIgnored()).toBe(false);
    expect(waitsWithConfirm()).toBe(true);
    await press(button(PAGE_WORDS.goOn));
    await pass(5000);
    expect(isIgnored()).toBe(false);
    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
    expect(server.askedFor("POST mode")).toHaveLength(1);
  };

  describe.each(["follow", "start"] as const)(
    "when the person could only %s the import for a while",
    (what) => {
      it("is told above once they may prepare it again, and isn't sent by itself", async () => {
        server.on("POST mode", () => refuse("changed_elsewhere"));
        await openReview(server);
        await ignore();
        expect(alerts()).toHaveLength(1);
        expect(notice()).toBeNull();
        await mayOnly(what, 9);
        server.shows(viewAt(10));
        await readAgain();

        expect(alerts()).toEqual([notice()]);
        await expectNoneLeft();
      });

      it("is told above when its save failed meanwhile", async () => {
        const finish = answersLater("POST mode", () =>
          refuse("changed_elsewhere"),
        );

        await openReview(server);
        await ignore();
        await mayOnly(what, 9);
        await finish();
        server.shows(viewAt(10));
        await readAgain();

        expect(alerts()).toEqual([notice()]);
        await expectNoneLeft();
      });

      it("is told above when nobody can say whether its save got through, and they may prepare it again at once", async () => {
        const finish = answersLater("POST mode", () => {
          server.shows(viewAt(10));

          return answer(saved(10));
        });

        await openReview(server);
        await ignore();
        await mayOnly(what, 9);
        await finish();

        expect(alerts()).toEqual([notice()]);
        await expectNoneLeft();
      });

      it("says nothing when its save got through meanwhile", async () => {
        const finish = answersLater("POST mode", () => {
          server.shows(
            viewAt(8, {
              columnModes: COLUMNS.map((each) => ({
                ...each,
                mode: "ignore" as const,
              })),
            }),
          );

          return answer(saved(8));
        });

        await openReview(server);
        await ignore();
        await mayOnly(what, 7);
        await finish();
        await readAgain();
        await pass(5000);

        expect(isIgnored()).toBe(true);
        expect(alerts()).toEqual([]);
        expect(waitsWithConfirm()).toBe(false);
        expect(server.askedFor("POST mode")).toHaveLength(1);
      });

      it.each(["before", "after"] as const)(
        "is told above when its save failed %s they signed in again",
        async (when) => {
          const { finish } = await ignoresAsTheSessionEnds();

          const comesBack = async () => {
            await mayOnly(what, 9, signsIn);
          };

          const [first, second] =
            when === "before" ? [finish, comesBack] : [comesBack, finish];

          await first();
          await second();
          server.shows(viewAt(10));
          await readAgain();

          expect(alerts()).toEqual([notice()]);
          await expectNoneLeft();
        },
      );

      it("is gone once the person went on with what is saved on another page", async () => {
        const { page: first, finish } = await ignoresAsTheSessionEnds();
        await finish();
        await first.turn("hidden");
        server.shows(viewAt(9));
        const second = await mountReview(server);
        await press(button(PAGE_WORDS.goOn));
        server.shows(viewAt(9, LIMITED[what]));
        await goBack(second, first);
        await pass(1000);
        server.shows(viewAt(10));
        await readAgain();
        await pass(5000);

        expect(isIgnored()).toBe(false);
        expect(alerts()).toEqual([]);
        expect(waitsWithConfirm()).toBe(false);
        expect(server.askedFor("POST mode")).toHaveLength(1);
      });
    },
  );

  it("is told above to a person who may only start the import now, and holds Confirm", async () => {
    server.on("POST mode", () => refuse("changed_elsewhere"));
    await openReview(server);
    await ignore();
    await mayOnly("start", 9);

    expect(alerts().map(({ textContent }) => textContent)).toEqual([
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.askPreparer}${PAGE_WORDS.goOn}`,
    ]);
    expect(waitsWithConfirm()).toBe(true);

    await press(button(PAGE_WORDS.goOn));
    expect(alerts()).toEqual([]);
    expect(waitsWithConfirm()).toBe(false);
  });

  it("asks a person who may only start the import to look again after a lost Confirm", async () => {
    const finish = answersLater("POST confirm", () =>
      refuse("request_refused"),
    );

    server.shows(viewAt(9, LIMITED.start));
    await openReview(server);
    await confirm();
    cleanup();
    await mountReview(server);
    await finish();

    expect(alerts().map(({ textContent }) => textContent)).toEqual([
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.lookAgain}${PAGE_WORDS.goOn}`,
    ]);
  });

  it("asks the same after a Confirm that only checked the rows again, until the import starts", async () => {
    const finish = answersLater("POST confirm", () =>
      answer({ ...saved(10), started: false }),
    );

    server.shows(viewAt(9, LIMITED.start));
    await openReview(server);
    await confirm();
    cleanup();
    server.shows(viewAt(10, LIMITED.start));
    await mountReview(server);
    await finish();
    expect(alerts().map(({ textContent }) => textContent)).toEqual([
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.lookAgain}${PAGE_WORDS.goOn}`,
    ]);

    server.shows(started(11));
    await readAgain();
    expect(alerts()).toEqual([]);
  });

  it("asks a person who prepares imports as soon as another change is lost beside a Confirm", async () => {
    const isLost = answersLater("POST confirm", () =>
      refuse("request_refused"),
    );

    const first = await openReview(server);
    await confirm();
    await openBeside(first);
    await isLost();
    expect(notice()).not.toBeNull();
    server.on("POST mode", () => refuse("changed_elsewhere"));
    await ignore();
    await mayOnly("start", 9);

    expect(alerts().map(({ textContent }) => textContent)).toEqual([
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.askPreparer}${PAGE_WORDS.goOn}`,
    ]);
  });

  it.each(WAYS_BACK)(
    "comes back with its page %s, and is told only there",
    async (how) => {
      const { page: first, finish } = await ignoresAsTheSessionEnds();
      await first.turn("hidden");
      server.shows(viewAt(9));
      const second = await mountReview(server);
      await finish();
      expect(alerts()).toEqual([notice()]);
      await goBack(second, first, how);
      await pass(1000);

      expect(isIgnored()).toBe(true);
      expect(notice()).toBeNull();
      expect(alerts()).toHaveLength(1);
      expect(waitsWithConfirm()).toBe(true);
    },
  );

  it.each(WAYS_BACK)(
    "doesn't come back %s once the person went on with what is saved",
    async (how) => {
      const { page: first, finish } = await ignoresAsTheSessionEnds();
      await first.turn("hidden");
      server.shows(viewAt(9));
      const second = await mountReview(server);
      await finish();
      await press(button(PAGE_WORDS.goOn));
      await goBack(second, first, how);
      await pass(1000);

      expect(isIgnored()).toBe(false);
      expect(alerts()).toEqual([]);
      expect(waitsWithConfirm()).toBe(false);
    },
  );
});

describe("#2575 a colleague who starts the import", () => {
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

  it("changes what the person can still do about it", async () => {
    server.on("POST mode", () => refuse("changed_elsewhere"));
    const page = await openReview(server);
    await ignore();
    await page.turn("hidden");
    await mountReview(server);
    expect(notice()?.textContent).toContain(PAGE_WORDS.lookAgain);
    server.shows(started(8));
    await readAgain();

    expect(notice()?.textContent).toBe(
      [PAGE_WORDS.maybeLost, PAGE_WORDS.afterStart, PAGE_WORDS.goOn].join(""),
    );
  });

  describe("while a second choice waits for the first", () => {
    const NOTES = COLUMNS.map((each) => ({
      ...each,
      column: 3,
      header: "Notes",
      label: "Comment",
    }));

    const modeOf = (name: string) =>
      within(modes()).getByRole("radiogroup", { name });

    const picks = async (name: string, mode: "fill_empty" | "ignore") => {
      await press(
        within(modeOf(name)).getByRole("radio", { name: MODE_NAMES[mode] }),
      );
    };

    const chooses = async (
      again: () => Promise<void>,
      reply: () => Response,
    ) => {
      server.shows(viewAt(7, { columnModes: [...COLUMNS, ...NOTES] }));
      const finish = answersLater("POST mode", reply);
      await openReview(server);
      await picks(COMPANY, "ignore");
      await again();
      expect(server.askedFor("POST mode")).toHaveLength(1);

      return finish;
    };

    const waiting = {
      "for another column": async () => {
        await picks("Notes Use as Comment", "ignore");
      },
      "for the same column": async () => {
        await picks(COMPANY, "fill_empty");
      },
    };

    it.each(Object.entries(waiting))(
      "doesn't send the one %s any more, and says that it may not be saved",
      async (_what, again) => {
        const finish = await chooses(again, () => answer(saved(8)));
        server.shows(started(9));
        await readAgain();
        expect(alerts()).toEqual([notice()]);
        await finish();
        await pass(6000);

        expect(alerts()).toEqual([notice()]);
        expect(server.askedFor("POST mode")).toHaveLength(1);
      },
    );

    it("says it once when neither of them is saved", async () => {
      const finish = await chooses(waiting["for another column"], () =>
        refuse("changed_elsewhere"),
      );

      server.shows(started(9));
      await readAgain();
      await finish();
      await pass(6000);

      expect(alerts()).toEqual([notice()]);
    });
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
