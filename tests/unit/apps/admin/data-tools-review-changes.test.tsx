// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PAGE_WORDS,
  REASON_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  answer,
  button,
  checking,
  choiceIn,
  CHOICES,
  decided,
  importWith,
  link,
  openReview,
  pageOf,
  pass,
  plainRow,
  PREPARED,
  press,
  readAgain,
  REASONS,
  refuse,
  reviewServer,
  rowNamed,
  saved,
  SEARCH,
  startReadingAgain,
  waiting,
  waitingRow,
  NO_OUTCOMES,
} from "./review-page-fixture";
import type { ReviewServer, Row } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const DECIDE = "?group=needs_decision";

const CHECKED_AGAIN =
  "Your file was checked again. Look at the new numbers first.";

const NO_ANSWER = "We didn't get an answer. Try again: nothing happens twice.";
const THEIRS = "Somebody else decided this row while you were looking at it.";

let server: ReviewServer;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  server = reviewServer();
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const stepHeading = () =>
  screen.getByRole("heading", { level: 3, name: "Review and import" });

const isOff = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true";

const never = async () => await new Promise<Response>(() => {});

const ready = (changes = {}) =>
  importWith({ new: 2 }, { confirm: "Add 2 people", ...changes });

const replaced = () => ({
  ...importWith({ needs_decision: 2, new: 2 }, { revision: 9 }),
  plan: { revision: 3, rows: 4, new: 2, updates: 0, needsFixing: 0 },
});

const madeRow = (row: number, changes: Partial<Row> = {}) =>
  waitingRow(row, {
    group: "new",
    decision: { ...CHOICES.add_as_new, id: 6 },
    ...changes,
  });

const collision = (id = 8, yours = false) =>
  refuse("changed_elsewhere", { ...CHOICES.leave_out, id, yours });

describe("#2561 a plan that is replaced while the page is open", () => {
  it("takes no decision for a row of the plan before it", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, DECIDE);
    server.on("POST decisions", () => {
      server.shows(replaced());
      server.on("GET rows", never);

      return collision();
    });
    await press(choiceIn(5, "Add as a new person"));
    await pass(1000);

    for (const offered of screen.queryAllByRole("button", {
      name: "Add as a new person",
    })) {
      await press(offered);
    }

    expect(server.askedFor("POST decisions")).toHaveLength(1);
  });

  it("closes an open question, starts with the counts again and says why once", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, `${DECIDE}&reason=email_in_use`);
    await press(button("Leave out: 240 rows"));
    expect(screen.getByRole("alertdialog")).toBeDefined();

    server.shows(replaced());
    await readAgain();
    await pass(5000);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(stepHeading());
    expect(server.addresses.at(-1)).toBe("");
    expect(
      screen.queryByRole("heading", { name: "Needs your decision" }),
    ).toBeNull();
    expect(server.messages.filter((text) => text === CHECKED_AGAIN)).toEqual([
      CHECKED_AGAIN,
    ]);
    expect(server.askedFor("POST decisions")).toEqual([]);
    expect(
      server
        .askedFor("GET rows")
        .some(({ query }) => query.planRevision === "3"),
    ).toBe(false);
  });

  it("takes no focus from a person who is elsewhere, and forgets an old problem", async () => {
    server.shows(importWith({ needs_fixing: 1, new: 1 }));
    server.on("GET rows", () => answer(pageOf([plainRow(2, "needs_fixing")])));
    await openReview(server, "?group=needs_fixing&problem=totals_row");

    server.shows(checking(true));
    await readAgain();
    server.shows(replaced());
    await pass(6000);

    expect(server.addresses.at(-1)).toBe("");
    expect(screen.queryByRole("textbox", { name: SEARCH })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("opens no empty group from an address, and keeps its group over a reload", async () => {
    server.shows(importWith({ new: 1 }));
    server.on("GET rows", () => answer(pageOf([plainRow(2, "new")])));
    await openReview(server, "?group=needs_fixing");

    expect(screen.queryByRole("textbox", { name: SEARCH })).toBeNull();
    expect(server.askedFor("GET rows")).toEqual([]);
    cleanup();
    await openReview(server, "?group=new");
    expect(rowNamed(2)).toBeDefined();
  });

  it("sends a question for a reason with the revision it was asked with", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, DECIDE);
    await press(button("Leave out: 3 rows"));
    server.shows(importWith({ needs_decision: 1, new: 2 }, { revision: 12 }));
    await readAgain();
    await press(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Leave out",
      }),
    );

    expect(server.askedFor("POST decisions")).toMatchObject([
      { sent: { planRevision: 2, seenRevision: 7 } },
    ]);
  });
});

describe("#2561 counts that may be old", () => {
  const loseEveryAnswer = () => {
    server.on("POST decisions", () => {
      throw new Error("offline");
    });
  };

  it("hold Confirm after a lost decision until an import asked for later arrives", async () => {
    const later = Promise.withResolvers<Response>();
    let rows = [madeRow(5), madeRow(9)];
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf(rows)));
    server.on("POST confirm", () => answer({ ...saved(9), started: true }));
    await openReview(server, "?group=new");
    loseEveryAnswer();
    await press(choiceIn(5, "Leave out"));
    expect(isOff(button("Add 2 people"))).toBe(true);
    rows = [madeRow(9)];
    server.on("GET", async () => await later.promise);
    await pass(10_000);

    expect(server.askedFor("POST decisions")).toHaveLength(4);
    expect(
      new Set(
        server.askedFor("POST decisions").map(({ sent }) => sent.operationId),
      ).size,
    ).toBe(1);
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(screen.queryByText(NO_ANSWER)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    await press(button(PAGE_WORDS.goOn));
    await press(button("Add 2 people"));
    expect(server.askedFor("POST confirm")).toEqual([]);

    later.resolve(answer(importWith({ new: 1 }, { confirm: "Add 1 person" })));
    await pass();
    await press(button("Add 1 person"));
    expect(server.askedFor("POST confirm")).toHaveLength(1);
  });

  it("keep the row and say what to do when the lost decision was not saved", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, DECIDE);
    loseEveryAnswer();
    await press(choiceIn(5, "Leave out"));
    await pass(10_000);

    expect(rowNamed(5)).toBeDefined();
    expect(screen.getByText(NO_ANSWER)).toBeDefined();
    expect(document.activeElement).toBe(choiceIn(5, "Leave out"));
  });

  it("hold Confirm and the reasons, and offer to try again, when the import can't be read", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    server.shows(
      importWith({ needs_decision: 2, new: 2 }, { confirm: "Add 2 people" }),
    );
    await openReview(server, DECIDE);
    loseEveryAnswer();
    server.on("GET", () => refuse("temporarily_unavailable"));
    await press(choiceIn(5, "Leave out"));
    await pass(20_000);

    expect(isOff(button("Add 2 people"))).toBe(true);
    expect(isOff(button("Leave out: 3 rows"))).toBe(true);
    await press(button("Leave out: 3 rows"));
    expect(screen.queryByRole("alertdialog")).toBeNull();

    server.shows(
      importWith({ needs_decision: 2, new: 2 }, { confirm: "Add 2 people" }),
    );
    await press(button("Try again"));
    expect(isOff(button("Add 2 people"))).toBe(false);
    expect(isOff(button("Leave out: 3 rows"))).toBe(false);
  });

  it.each([
    ["while the decision runs", never],
    ["after its answer was lost", () => Promise.reject(new Error("offline"))],
  ])("hold Confirm for a person who left and came back %s", async (_, lose) => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([madeRow(5)])));
    await openReview(server, "?group=new");
    server.on("POST decisions", lose);
    server.on("GET", never);
    await press(choiceIn(5, "Leave out"));
    await pass(10_000);
    await press(button(/Columns/));
    expect(screen.queryByRole("button", { name: "Add 2 people" })).toBeNull();
    await press(button(/Review and import/));

    expect(isOff(button("Add 2 people"))).toBe(true);
    await press(button("Add 2 people"));
    expect(server.askedFor("POST confirm")).toEqual([]);
  });
});

describe("#2561 more rows", () => {
  it("are not asked for while rows are being read", async () => {
    server.shows(importWith({ new: 300 }));
    server.on("GET rows", () =>
      answer(pageOf([plainRow(2, "new")], { nextAfterRow: 101 })),
    );
    await openReview(server, "?group=new");
    server.on("GET rows", never);
    startReadingAgain();
    await pass();

    const known = server.askedFor("GET rows").length;
    expect(isOff(button("Show more rows"))).toBe(true);
    await press(button("Show more rows"));
    expect(server.askedFor("GET rows")).toHaveLength(known);
  });
});

const searchField = () => screen.getByRole("textbox", { name: SEARCH });

const searchFor = async (value: string) => {
  fireEvent.change(searchField(), { target: { value } });
  await pass(1000);
  await pass();
};

const chooseReason = async (reason: "email_in_use" | "shared_mailbox") => {
  fireEvent.click(screen.getByRole("combobox", { name: "Reason" }));
  await pass();

  const option = screen.getByRole("option", {
    name: REASON_WORDS[reason].happened,
  });

  fireEvent.mouseMove(option);
  await pass();
  fireEvent.pointerDown(option);
  fireEvent.click(option);
  await pass(1000);
};

const leaveOutSharedMailbox = async () => {
  await press(button("Leave out: 3 rows"));
  await press(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Leave out",
    }),
  );
};

describe("#2561 a contested row", () => {
  const collide = async (address = DECIDE, yours = false) => {
    waiting(server, waitingRow(5), waitingRow(9));
    server.shows(importWith({ needs_decision: 2, left_out: 1, new: 2 }));
    await openReview(server, address);
    server.on("GET rows", ({ query, search }) =>
      answer(
        pageOf(
          query.group === "left_out"
            ? [
                waitingRow(5, {
                  group: "left_out",
                  decision: { ...CHOICES.leave_out, id: 8 },
                }),
              ]
            : [waitingRow(9)],
          { reasons: search === null ? REASONS : null },
        ),
      ),
    );
    server.on("POST decisions", () => collision(8, yours));
    await press(choiceIn(5, "Add as a new person"));
    await pass(1000);
  };

  it("shows as the server sends it in the group where it is now", async () => {
    await collide();
    await press(link(/^Left out/));

    expect(rowNamed(5).textContent).toContain("Decision: Leave out");
    expect(screen.queryByText(THEIRS)).toBeNull();
    expect(
      within(rowNamed(5)).queryByRole("button", { name: "Keep this decision" }),
    ).toBeNull();
  });

  it("doesn't speak of somebody else when it was the person themselves", async () => {
    await collide(DECIDE, true);

    expect(screen.queryByText(THEIRS)).toBeNull();
    expect(
      within(rowNamed(5)).getByText("You already decided this row."),
    ).toBeDefined();
    expect(
      within(rowNamed(5)).getByText("Decide again, or keep your decision."),
    ).toBeDefined();
  });

  it("follows the filter by reason, and isn't shown under a search that doesn't find it", async () => {
    await collide();
    expect(screen.getByText(THEIRS)).toBeDefined();
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: "row9" },
    });
    await pass(1000);
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    cleanup();

    await collide(`${DECIDE}&reason=email_in_use`);
    expect(screen.getByText(THEIRS)).toBeDefined();
    cleanup();

    waiting(server, waitingRow(5), waitingRow(9));
    server.shows(importWith({ needs_decision: 2, new: 2 }));
    await openReview(server, DECIDE);
    server.on("POST decisions", () => collision());
    server.on("GET rows", ({ query }) =>
      answer(
        pageOf(query.reason === undefined ? [waitingRow(9)] : [], {
          reasons: REASONS,
        }),
      ),
    );
    await press(choiceIn(5, "Add as a new person"));
    expect(screen.getByText(THEIRS)).toBeDefined();
    await chooseReason("shared_mailbox");
    expect(server.addresses.at(-1)).toContain("shared_mailbox");
    expect(screen.queryByText(THEIRS)).toBeNull();
  });

  it("stays under the search it was met under, and is told above once another one hides it", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, DECIDE);
    await searchFor("row5");
    server.on("POST decisions", () => collision());
    server.on("GET rows", ({ search }) =>
      answer(
        pageOf(search === "row5" ? [] : [waitingRow(9)], { reasons: REASONS }),
      ),
    );
    await press(choiceIn(5, "Add as a new person"));
    await pass(3000);

    expect(within(rowNamed(5)).getByText(THEIRS)).toBeDefined();
    expect(choiceIn(5, "Keep this decision")).toBeDefined();
    expect(choiceIn(5, "Add as a new person")).toBeDefined();

    expect(screen.queryByText(PAGE_WORDS.maybeLost)).toBeNull();

    searchField().focus();
    await searchFor("row9");
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(screen.getByText(PAGE_WORDS.maybeLost)).toBeDefined();

    await searchFor("");
    expect(screen.queryByText(THEIRS)).toBeNull();
    expect(screen.getByText(PAGE_WORDS.maybeLost)).toBeDefined();
    expect(document.activeElement).toBe(searchField());
  });

  it("leaves the focus with a person who has gone on to the search", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, DECIDE);
    const late = Promise.withResolvers<Response>();
    server.on("POST decisions", async () => await late.promise);
    await press(choiceIn(5, "Add as a new person"));
    searchField().focus();
    late.resolve(collision());
    await pass(1000);

    expect(within(rowNamed(5)).getByText(THEIRS)).toBeDefined();
    expect(document.activeElement).toBe(searchField());
  });

  it("takes the focus again at a second collision", async () => {
    await collide();
    const first = document.activeElement;
    server.on("POST decisions", () => collision(9));
    await press(choiceIn(5, "Add as a new person"));
    await pass(1000);

    expect(document.activeElement).not.toBe(first);
    expect(document.activeElement).toBe(
      screen.getByText(THEIRS).closest("[tabindex]"),
    );
  });
});

describe("#2561 the focus after a decision", () => {
  const lateDecision = async () => {
    const late = Promise.withResolvers<Response>();
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, DECIDE);
    server.on("POST decisions", async () => await late.promise);

    return late;
  };

  const lateReload = async () => {
    const late = Promise.withResolvers<undefined>();
    server.shows(importWith({ needs_decision: 2, new: 2 }));
    server.on("GET rows", () =>
      answer(pageOf([waitingRow(5), waitingRow(9)], { reasons: REASONS })),
    );
    await openReview(server, DECIDE);
    server.on("POST decisions", () => answer(decided({ decided: 3 })));
    server.on("GET rows", async ({ query }) => {
      await late.promise;

      return answer(
        pageOf(query.group === "new" ? [plainRow(2, "new")] : [waitingRow(5)], {
          reasons: REASONS,
        }),
      );
    });

    return late;
  };

  it("goes on when a row was decided and the person stayed", async () => {
    const late = await lateDecision();
    await press(choiceIn(5, "Leave out"));
    late.resolve(answer(decided()));
    await pass(1000);

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 9" }),
    );
  });

  it("stays in the search while a row is being decided", async () => {
    const late = await lateDecision();
    await press(choiceIn(5, "Leave out"));
    searchField().focus();
    late.resolve(answer(decided()));
    await pass(1000);

    expect(document.activeElement).toBe(searchField());
    expect(server.messages).toContain("Row 5 decided: Leave out.");
  });

  it("stays in another row while a row is being decided", async () => {
    const late = await lateDecision();
    await press(choiceIn(5, "Leave out"));
    choiceIn(9, "Leave out").focus();
    late.resolve(answer(decided()));
    await pass(1000);

    expect(document.activeElement).toBe(choiceIn(9, "Leave out"));
  });

  it("goes on when a reason was decided and the person stayed", async () => {
    const late = await lateReload();
    await leaveOutSharedMailbox();
    expect(document.activeElement).toBe(button("Leave out: 3 rows"));
    late.resolve(undefined);
    await pass(1000);

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 5" }),
    );
  });

  it("stays in the search while the rows of a reason are read again", async () => {
    const late = await lateReload();
    await leaveOutSharedMailbox();
    searchField().focus();
    late.resolve(undefined);
    await pass(1000);

    expect(document.activeElement).toBe(searchField());
    expect(server.messages).toContain("3 rows decided.");
  });

  it.each(["row", "reason"])(
    "stays in a group opened after a %s was decided",
    async (kind) => {
      const late = await lateReload();
      const post = Promise.withResolvers<Response>();

      if (kind === "row") {
        server.on("POST decisions", async () => await post.promise);
        await press(choiceIn(5, "Leave out"));
      } else {
        await leaveOutSharedMailbox();
      }

      await press(link(/^New/));
      searchField().focus();
      post.resolve(answer(decided()));
      late.resolve(undefined);
      await pass(1000);

      expect(rowNamed(2)).toBeDefined();
      expect(document.activeElement).toBe(searchField());
    },
  );
});

describe("#2561 values hidden in another tab", () => {
  it("drops the typed word, sends it no more, and still refreshes the rows", async () => {
    server.shows(importWith({ new: 5 }));
    server.on("GET rows", () => answer(pageOf([plainRow(2, "new")])));
    await openReview(server, "?group=new");
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: "Ana" },
    });
    await pass(1000);
    expect(server.askedFor("GET rows").at(-1)?.search).toBe("Ana");

    const hiddenRows = pageOf([plainRow(2, "new", { cells: null })], {
      hidden: true,
    });

    const late = Promise.withResolvers<undefined>();
    server.on("GET rows", async () => {
      await late.promise;

      return answer(hiddenRows);
    });
    server.shows(importWith({ new: 5 }, { hidden: true }));
    await readAgain();
    expect(document.body.textContent).not.toContain("row2@example.org");
    late.resolve(undefined);
    await pass();
    expect(server.askedFor("GET rows").at(-1)?.search).toBeNull();
    expect(rowNamed(2).textContent).toContain("Values hidden");

    const known = server.askedFor("GET rows").length;
    await readAgain();
    expect(server.askedFor("GET rows").length).toBeGreaterThan(known);

    server.shows(importWith({ new: 5 }));
    server.on("GET rows", () => answer(pageOf([plainRow(3, "new")])));
    await readAgain();
    expect(rowNamed(3).textContent).toContain("row3@example.org");
    expect(document.body.textContent).not.toContain("row2@example.org");
    expect(screen.getByRole("textbox", { name: SEARCH })).toHaveProperty(
      "value",
      "",
    );
  });
});

describe("#2561 the page's own refresh after values were hidden elsewhere", () => {
  const hiddenRow = (row: number) => waitingRow(row, { cells: null });

  const hiddenPage = (...rows: Row[]) =>
    answer(pageOf(rows, { hidden: true, reasons: REASONS }));

  const hideWhileOpen = async () => {
    server.shows(importWith({ needs_decision: 2 }));
    server.on("GET rows", () =>
      answer(pageOf([waitingRow(5), waitingRow(9)], { reasons: REASONS })),
    );
    await openReview(server, DECIDE);
    server.shows(importWith({ needs_decision: 2 }, { hidden: true }));
    server.on("GET rows", () => hiddenPage(hiddenRow(5), hiddenRow(9)));
    await readAgain();
    expect(rowNamed(5).textContent).toContain("Values hidden");
  };

  const readsWithoutRowFive = () => {
    server.on("GET rows", () => hiddenPage(hiddenRow(9), hiddenRow(12)));

    return answer(decided());
  };

  it("reads the rows again after a decision", async () => {
    await hideWhileOpen();
    const known = server.askedFor("GET rows").length;
    server.on("POST decisions", readsWithoutRowFive);
    await press(choiceIn(5, "Leave out"));
    await pass(1000);

    expect(server.askedFor("GET rows").length).toBeGreaterThan(known);
    expect(rowNamed(12)).toBeDefined();
  });

  it("drops the first answer of a filter that was asked for before the decision", async () => {
    await hideWhileOpen();
    const post = Promise.withResolvers<undefined>();
    const old = Promise.withResolvers<Response>();
    server.on("POST decisions", async () => {
      await post.promise;

      return readsWithoutRowFive();
    });
    await press(choiceIn(5, "Leave out"));
    server.on("GET rows", async ({ query }) =>
      query.reason === undefined
        ? hiddenPage(hiddenRow(5), hiddenRow(9))
        : await old.promise,
    );
    await chooseReason("email_in_use");
    post.resolve(undefined);
    await pass(1000);
    old.resolve(hiddenPage(hiddenRow(5), hiddenRow(9)));
    await pass(1000);

    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(rowNamed(12)).toBeDefined();
  });
});

describe("#2561 a reason without rows", () => {
  it("leaves the address and the filter once the reasons are known", async () => {
    server.shows(importWith({ needs_decision: 3 }));
    const whole = Promise.withResolvers<Response>();
    server.on("GET rows", async ({ query }) =>
      query.reason === undefined ? await whole.promise : answer(pageOf([])),
    );
    await openReview(server, `${DECIDE}&reason=email_in_use`);

    const filter = screen.getByRole("combobox", { name: "Reason" });
    expect(filter.textContent).toContain(REASON_WORDS.email_in_use.happened);

    server.on("GET rows", () =>
      answer(pageOf([waitingRow(9)], { reasons: REASONS.slice(1) })),
    );
    whole.resolve(
      answer(pageOf([waitingRow(9)], { reasons: REASONS.slice(1) })),
    );
    await pass(1000);

    expect(server.addresses.at(-1)).toBe(DECIDE);
    expect(rowNamed(9)).toBeDefined();
    expect(filter.textContent).toContain("All reasons");
  });

  it("does so too after its last row was decided", async () => {
    let reasons = REASONS;
    server.shows(importWith({ needs_decision: 2 }));
    server.on("GET rows", ({ query }) =>
      answer(
        pageOf(
          [waitingRow(5), waitingRow(9)].filter(
            ({ row }) =>
              (row === 5 && reasons === REASONS) ||
              (row === 9 && query.reason === undefined),
          ),
          { reasons },
        ),
      ),
    );
    server.on("POST decisions", () => {
      reasons = REASONS.slice(1);

      return answer(decided());
    });
    await openReview(server, `${DECIDE}&reason=email_in_use`);
    await press(choiceIn(5, "Leave out"));
    await pass(2000);

    expect(server.addresses.at(-1)).toBe(DECIDE);
    expect(rowNamed(9)).toBeDefined();
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("#2561 what is said", () => {
  it("is said again when two decisions end in the same words", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, DECIDE);
    server.on("POST decisions", () => answer(decided({ decided: 3 })));

    for (const _turn of [1, 2]) {
      await press(button("Leave out: 3 rows"));
      await press(
        within(screen.getByRole("alertdialog")).getByRole("button", {
          name: "Leave out",
        }),
      );
      await pass(3000);
    }

    expect(
      server.messages.filter((text) => text === "3 rows decided."),
    ).toHaveLength(2);
  });

  it("is said again when a row is decided the same way twice", async () => {
    server.shows(ready());
    server.on("GET rows", () => answer(pageOf([madeRow(5)])));
    server.on("POST decisions", () => answer(decided()));
    await openReview(server, "?group=new");
    await press(choiceIn(5, "Leave out"));
    await pass(3000);
    await press(choiceIn(5, "Leave out"));
    await pass(3000);

    expect(
      server.messages.filter((text) => text === "Row 5 decided: Leave out."),
    ).toHaveLength(2);
  });

  it("is said at the end of every check", async () => {
    server.shows(checking(true));
    await openReview(server);
    server.shows(importWith({ new: 3 }));
    await pass(6000);
    server.shows(checking(true));
    await readAgain();
    server.shows(replaced());
    await pass(6000);

    expect(
      server.messages.filter((text) => text === "Your rows are checked."),
    ).toHaveLength(2);
    expect(server.messages).not.toContain(CHECKED_AGAIN);
  });

  it("stays in the group it belongs to", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, DECIDE);
    server.on("POST decisions", () => refuse("rows_need_decision"));
    await press(choiceIn(5, "Leave out"));

    const problem = OUTCOMES.rows_need_decision.reason;
    expect(screen.getByText(problem)).toBeDefined();
    await press(link(/^New/));
    expect(screen.queryByText(problem)).toBeNull();
    await press(link(/^Needs your decision/));
    expect(screen.queryByText(problem)).toBeNull();

    server.on("POST decisions", () => answer(decided({ decided: 3 })));
    await press(button("Leave out: 3 rows"));
    await press(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Leave out",
      }),
    );
    await pass(2000);
    expect(
      screen.getByText("3 rows decided.", { selector: "p" }),
    ).toBeDefined();
    await press(link(/^New/));
    expect(screen.queryByText("3 rows decided.", { selector: "p" })).toBeNull();
    await press(link(/^Needs your decision/));
    expect(screen.queryByText("3 rows decided.", { selector: "p" })).toBeNull();
  });

  it("names the row on the button that opens all its values", async () => {
    const cells = Array.from({ length: 9 }, (_, at) => ({
      column: at + 1,
      label: `Column ${at + 1}`,
      value: `value ${at + 1}`,
    }));

    server.shows(importWith({ new: 2 }));
    server.on("GET rows", () =>
      answer(
        pageOf([plainRow(2, "new", { cells }), plainRow(3, "new", { cells })]),
      ),
    );
    await openReview(server, "?group=new");
    await press(button("Show all 9 values: Row 3"));

    expect(within(rowNamed(3)).getByText("value 9")).toBeDefined();
    expect(button("Show fewer values: Row 3")).toBeDefined();
    expect(button("Show all 9 values: Row 2")).toBeDefined();
  });
});

describe("#2561 a person who may no longer see the import", () => {
  const withdrawn = (code: OutcomeCode) => {
    server.on("GET", () => refuse(code));
    server.on("GET rows", () => refuse(code));
    server.on("POST decisions", () => refuse(code));
  };

  it.each(["sign_in_needed", "access_refused"] as const)(
    "sees no value after rows are refused with %s",
    async (code) => {
      waiting(server, waitingRow(5));
      server.on("GET rows", () =>
        answer(pageOf([waitingRow(5)], { reasons: REASONS, nextAfterRow: 5 })),
      );
      await openReview(server, DECIDE);
      withdrawn(code);
      await press(button("Show more rows"));
      await pass(1000);

      expect(document.body.textContent).not.toContain("row5@example.org");
      expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
      expect(button("Try again")).toBeDefined();
    },
  );

  it.each(["sign_in_needed", "access_refused"] as const)(
    "sees no value after a decision is refused with %s",
    async (code) => {
      waiting(server, waitingRow(5));
      await openReview(server, DECIDE);
      withdrawn(code);
      await press(choiceIn(5, "Leave out"));
      await pass(1000);

      expect(document.body.textContent).not.toContain("row5@example.org");
      expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
      expect(button("Try again")).toBeDefined();
    },
  );

  it("asks once, and shows no rows, when only the rows are refused", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, DECIDE);
    server.on("GET rows", () => refuse("access_refused"));
    await readAgain();
    await pass(10_000);

    expect(document.body.textContent).not.toContain("row5@example.org");
    expect(server.askedFor("GET").length).toBeLessThan(6);
  });
});

describe("#2561 words for a person who can't act", () => {
  it("doesn't send a person with View to choose a file", async () => {
    server.shows(importWith({ no_change: 2 }, { prepared: null }));
    await openReview(server);

    expect(screen.getByText("This file has no rows to add.")).toBeDefined();
    expect(screen.queryByText("Choose another file.")).toBeNull();
    cleanup();

    server.shows(importWith({ no_change: 2 }));
    await openReview(server);
    expect(screen.getByText("Choose another file.")).toBeDefined();
  });

  it.each([
    ["View", null],
    ["Prepare", PREPARED],
  ])(
    "sends a person with %s to who may start an import that only updates",
    async (_, prepared) => {
      const view = importWith({ fill_in: 3 }, { prepared });

      server.shows({
        ...view,
        plan: view.plan && { ...view.plan, updates: 3 },
      });
      await openReview(server);

      expect(
        screen.getByText("You don't have permission to start this import."),
      ).toBeDefined();
      expect(
        screen.getByText("Ask a person who may start imports."),
      ).toBeDefined();
      expect(screen.queryByText("This file has no rows to add.")).toBeNull();
      expect(screen.queryByText("Choose another file.")).toBeNull();
    },
  );

  it.each([true, false])(
    "offers a new check only to a person who may prepare: %s",
    async (prepares) => {
      server.shows(ready({ prepared: prepares ? PREPARED : null }));
      server.on("POST confirm", () => refuse("check_out_of_date"));
      await openReview(server);
      await press(button("Add 2 people"));

      const ask = "Ask a person who prepares imports to check the rows again.";

      expect(screen.getByText(OUTCOMES.check_out_of_date.reason)).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Check the rows again" }) !== null,
      ).toBe(prepares);
      expect(screen.queryByText(ask) === null).toBe(prepares);
      expect(
        screen.queryByText(OUTCOMES.check_out_of_date.nextStep) !== null,
      ).toBe(prepares);
    },
  );
});

describe("#2561 the results of a finished import", () => {
  it("count the rows it adds, and list the rows it didn't add", async () => {
    server.shows(
      importWith(
        { new: 2, left_out: 1, no_change: 1, held: 1200 },
        {
          status: { code: "needs_attention", label: "Needs attention" },
          confirmed: true,
          outcomes: { ...NO_OUTCOMES, written: 2, notWritten: 0 },
          summary: [
            { code: "added", label: "Added", count: 2 },
            { code: "not_added", label: "Not added", count: 0 },
            { code: "no_change", label: "No change", count: 1 },
            { code: "left_out", label: "Left out", count: 1 },
            { code: "held", label: "Held for review", count: 1200 },
          ],
        },
      ),
    );
    await openReview(server);
    await pass(2000);

    expect(screen.getByText("2 of 2 rows finished")).toBeDefined();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "100",
    );
    expect(server.spoken).toEqual(["Needs attention. 2 of 2 rows finished."]);

    const others = screen.getByRole("region", {
      name: "Rows this import didn't add",
    });

    expect(
      within(others)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["No change1", "Left out1", "Held for review1,200"]);
    expect(screen.getByLabelText("Results").textContent).not.toContain(
      "Still to do",
    );
  });

  it.each([
    [{ new: 2, kept: 3 }, 0, "Rows this import didn't add", ["Kept3"]],
    [
      { fill_in: 2, no_change: 4 },
      2,
      "Rows this import didn't add or change",
      ["No change4"],
    ],
  ] as const)(
    "list the rows that stayed as they were: %o",
    async (groups, updates, title, listed) => {
      const labels = { kept: "Kept", no_change: "No change" };

      const view = importWith(groups, {
        status: { code: "done", label: "Done" },
        confirmed: true,
        summary: Object.entries(labels).flatMap(([code, label]) => {
          const count = new Map(Object.entries(groups)).get(code);

          return count === undefined ? [] : [{ code, label, count }];
        }),
      });

      server.shows({
        ...view,
        plan: view.plan && { ...view.plan, updates },
      });
      await openReview(server);

      expect(
        within(screen.getByRole("region", { name: title }))
          .getAllByRole("listitem")
          .map(({ textContent }) => textContent),
      ).toEqual(listed);
    },
  );

  it("list nothing when every row is added", async () => {
    server.shows(
      importWith(
        { new: 2 },
        {
          status: { code: "importing", label: "Importing" },
          confirmed: true,
          outcomes: { ...NO_OUTCOMES, written: 1, notWritten: 0 },
        },
      ),
    );
    await openReview(server);

    expect(screen.getByText("Saving 1 of 2 rows")).toBeDefined();
    expect(
      screen.queryByRole("region", { name: "Rows this import didn't add" }),
    ).toBeNull();
  });
});
