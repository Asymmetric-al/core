// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  alsoFromService,
  REASON_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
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
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const COUNTS = "What this import will do";

const IF_ADDED =
  "If you add this person as new, the email address stays with the person who has it now.";

const ADDING =
  "The email address stays with the person who has it now. This person is added without it.";

let server: ReviewServer;

const screenIs = (narrow: boolean) => {
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: narrow }),
  );
};

beforeEach(() => {
  vi.useFakeTimers();
  screenIs(false);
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

describe("#2561 the check of the rows", () => {
  it("says that it runs, then says once that it is finished, and moves no focus", async () => {
    server.shows(checking(true));
    await openReview(server);

    expect(
      screen.getByText("We're checking your rows. You can leave this page."),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Check the rows again" }),
    ).toBeNull();

    server.shows(importWith({ new: 3 }));
    await pass(5000);

    expect(screen.getByRole("region", { name: COUNTS })).toBeDefined();
    expect(document.activeElement).toBe(document.body);
    await pass(10_000);
    expect(
      server.spoken.filter((text) => text === "Your rows are checked."),
    ).toHaveLength(1);
  });

  it("says nothing about a check that ended before the page was opened", async () => {
    server.shows(importWith({ new: 3 }));
    await openReview(server);
    await pass(5000);

    expect(server.spoken).toEqual([]);
  });

  it("can be asked for again while it waits", async () => {
    server.shows(checking(false));
    server.on("POST plan", () => answer(saved()));
    await openReview(server);

    expect(
      screen.getByText(
        "This check hasn't started yet. You can leave this page, or ask for the check again.",
      ),
    ).toBeDefined();
    await press(button("Check the rows again"));

    expect(server.askedFor("POST plan")).toMatchObject([
      { sent: { expectedRevision: 7 } },
    ]);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Review and import" }),
    );
  });

  it("says why it stopped and offers the check again", async () => {
    server.shows({
      ...checking(true),
      check: {
        state: "stopped",
        happened: "The file changed while we checked it.",
        nextStep: "Check the rows again.",
      },
    });
    await openReview(server);

    expect(
      screen.getByText(
        "The file changed while we checked it. Check the rows again.",
      ),
    ).toBeDefined();
    expect(button("Check the rows again")).toBeDefined();
  });
});

describe("#2561 the counts", () => {
  it("shows all eight groups in the server's order, with the rows of the file as their sum", async () => {
    server.shows(importWith({ needs_decision: 2, new: 1200, left_out: 1 }));
    await openReview(server);

    const counts = screen.getByRole("region", { name: COUNTS });

    expect(
      within(counts)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Needs fixing0",
      "Needs your decision2",
      "New1,200",
      "Will be filled in0",
      "No change0",
      "Changed in Asym since: kept0",
      "Left out1",
      "Held for review0",
    ]);
    expect(counts.textContent).toContain("Rows in your file1,203");
    expect(
      within(counts)
        .getAllByRole("link")
        .map(({ textContent }) => textContent),
    ).toEqual(["Needs your decision2", "New1,200", "Left out1"]);
    expect(server.askedFor("GET rows")).toEqual([]);
  });

  it("gives a person without Prepare the counts, and nothing to open or to do", async () => {
    server.shows(
      importWith(
        { needs_fixing: 2, needs_decision: 1, new: 3 },
        { prepared: null, name: null },
      ),
    );
    await openReview(server, "?group=needs_decision");

    expect(
      within(screen.getByRole("region", { name: COUNTS })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(8);
    expect(screen.getByText("2 rows need fixing")).toBeDefined();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(server.askedFor("GET rows")).toEqual([]);
    expect(
      screen.queryByRole("button", { name: /Choose another|Check|Add/ }),
    ).toBeNull();
  });
});

describe("#2561 the rows of one group", () => {
  it("opens a group by its link, marks it, and keeps it in the address", async () => {
    server.shows(importWith({ new: 2 }));
    server.on("GET rows", () => answer(pageOf([plainRow(2, "new")])));
    await openReview(server);
    await press(link(/^New/));

    expect(server.askedFor("GET rows")).toMatchObject([
      { query: { group: "new", planRevision: "2", afterRow: "0" } },
    ]);
    expect(link(/^New/).getAttribute("aria-current")).toBe("true");
    expect(server.addresses.at(-1)).toBe("?group=new");
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "New" }),
    );
    expect(rowNamed(2).textContent).toContain("row2@example.org");
  });

  it("takes the next hundred from where the server says, and accepts an empty page", async () => {
    const hundred = Array.from({ length: 100 }, (_, at) =>
      plainRow(at + 2, "new"),
    );

    server.shows(importWith({ new: 100 }));
    server.on("GET rows", ({ query }) =>
      answer(
        query.afterRow === "0"
          ? pageOf(hundred, { nextAfterRow: 101 })
          : pageOf([]),
      ),
    );
    await openReview(server, "?group=new");

    expect(
      screen.getByText("100 rows shown. More rows are below.", {
        selector: "p",
      }),
    ).toBeDefined();
    await press(button("Show more rows"));

    expect(server.askedFor("GET rows").at(-1)?.query.afterRow).toBe("101");
    expect(
      screen.getByText("100 rows shown.", { selector: "p" }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show more rows" })).toBeNull();
    await pass(2000);
    expect(server.spoken).toContain("100 rows shown.");
  });

  it("searches on the server, says what is shown, and keeps the word out of the address", async () => {
    server.shows(importWith({ new: 5 }));
    server.on("GET rows", ({ search }) =>
      answer(
        search === null
          ? pageOf([plainRow(2, "new"), plainRow(3, "new")])
          : pageOf([plainRow(77, "new")]),
      ),
    );
    await openReview(server, "?group=new");
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: " Reyes " },
    });
    await pass(1000);
    await pass();

    expect(server.askedFor("GET rows").at(-1)?.search).toBe("Reyes");
    expect(rowNamed(77)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Row 2" })).toBeNull();
    expect(server.spoken).toEqual(["1 row shown."]);
    expect(JSON.stringify(server.asked.map(({ query }) => query))).not.toMatch(
      /reyes/iu,
    );
    expect(server.addresses.join("")).not.toContain("Reyes");
  });

  it("offers no search while values are hidden, and says why", async () => {
    server.shows(importWith({ new: 1 }, { hidden: true, name: null }));
    server.on("GET rows", () =>
      answer(
        pageOf([plainRow(2, "new", { cells: null })], {
          hidden: true,
        }),
      ),
    );
    await openReview(server, "?group=new", true);

    expect(screen.queryByRole("textbox", { name: SEARCH })).toBeNull();
    expect(
      screen.getByText(
        "You can't search while values are hidden. Switch Hide values off to search.",
      ),
    ).toBeDefined();
    expect(within(rowNamed(2)).getByText("Values hidden")).toBeDefined();
  });

  it("asks the server for one problem or one reason that the address names", async () => {
    server.shows(importWith({ needs_fixing: 1, needs_decision: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(4, "needs_fixing", {
            problems: [
              {
                label: "Email",
                happened: "This row looks like a total, not a person.",
                nextStep: "Remove this row from your file.",
              },
            ],
          }),
        ]),
      ),
    );
    await openReview(server, "?group=needs_fixing&problem=totals_row");

    expect(server.askedFor("GET rows").at(-1)?.query).toMatchObject({
      group: "needs_fixing",
      problem: "totals_row",
    });
    expect(rowNamed(4).textContent).toContain(
      "Email: This row looks like a total, not a person. Remove this row from your file.",
    );

    await press(link(/^1 row needs your decision/));
    expect(server.askedFor("GET rows").at(-1)?.query).not.toHaveProperty(
      "problem",
    );
  });

  it("keeps the reasons and their numbers beside a filter by reason", async () => {
    server.shows(importWith({ needs_decision: 243 }));
    server.on("GET rows", ({ query }) =>
      answer(
        query.reason === undefined
          ? pageOf([waitingRow(2)], { reasons: REASONS })
          : pageOf([waitingRow(9)]),
      ),
    );
    await openReview(server, "?group=needs_decision&reason=email_in_use");

    expect(rowNamed(9)).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Row 2" })).toBeNull();
    expect(button("Add as a new person: 240 rows")).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Leave out: 3/ })).toBeNull();
  });

  it("reads the import again, not only the rows, when a newer plan has replaced this one", async () => {
    server.shows(importWith({ new: 1 }));
    server.on("GET rows", ({ query }) =>
      query.planRevision === "3"
        ? answer(pageOf([plainRow(2, "new")]))
        : refuse("changed_elsewhere"),
    );
    await openReview(server, "?group=new");

    const newer = importWith({ new: 1 }, { revision: 9 });
    server.shows({
      ...newer,
      plan: { revision: 3, rows: 1, new: 1, updates: 0, needsFixing: 0 },
    });
    await press(button("Try again"));
    await press(link(/^New/));

    expect(rowNamed(2)).toBeDefined();
  });

  it("ends the group with the server's sentence about rows this person can't open", async () => {
    const label = "2 more rows are about people you can't open.";
    server.shows(importWith({ new: 3 }));
    server.on("GET rows", () =>
      answer(pageOf([plainRow(2, "new")], { notOpen: { rows: 2, label } })),
    );
    await openReview(server, "?group=new");

    expect(screen.getByText(label)).toBeDefined();
    expect(within(rowNamed(2)).queryByText(label)).toBeNull();
  });
});

describe("#2570 a held row", () => {
  const notice = "Held for review: these are the server's own words.";

  it.each([
    ["with its cells", false],
    ["without cells", true],
  ])(
    "shows the server's sentence and nothing of Asym, %s",
    async (_, hidden) => {
      server.shows(importWith({ held: 2 }, { hidden }));
      server.on("GET rows", () =>
        answer(
          pageOf(
            [2, 3].map((row) => {
              const held = plainRow(row, "held", { notice });

              return hidden ? { ...held, cells: null } : held;
            }),
            { hidden },
          ),
        ),
      );
      await openReview(server, "?group=held", hidden);

      for (const row of [2, 3]) {
        const held = rowNamed(row);

        expect(within(held).getAllByText(notice)).toHaveLength(1);
        expect(held.textContent).toBe(
          `Row ${row}${notice}In your file${
            hidden ? "Values hidden" : `Emailrow${row}@example.org`
          }`,
        );
        expect(within(held).queryAllByRole("button")).toEqual([]);
      }
    },
  );

  it("is only counted for a person with View", async () => {
    server.shows(importWith({ held: 2 }, { prepared: null }));
    await openReview(server, "?group=held");

    expect(screen.queryByRole("link", { name: /^Held for review/ })).toBeNull();
    expect(server.askedFor("GET rows")).toEqual([]);
  });
});

describe("#2561 the differences", () => {
  it("names Now, In your file and Result, with words for empty, removed and kept", async () => {
    server.shows(importWith({ fill_in: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(2, "fill_in", {
            match: { record: "Ana Reyes", how: "Same details" },
            changes: [
              {
                label: "Phone",
                now: null,
                inYourFile: "555",
                result: "555",
                note: null,
              },
              {
                label: "City",
                now: "Oslo",
                inYourFile: null,
                result: null,
                note: null,
              },
              {
                label: "Email",
                now: "old@example.org",
                inYourFile: "new@example.org",
                result: "old@example.org",
                note: "The value in Asym stays.",
              },
            ],
          }),
        ]),
      ),
    );
    await openReview(server, "?group=fill_in");

    const table = within(rowNamed(2)).getByRole("table");

    expect(
      within(table)
        .getAllByRole("row")
        .map((row) =>
          [...row.children].map(({ textContent }) => textContent).join(" | "),
        ),
    ).toEqual([
      "Field | Now | In your file | Result",
      "Phone | Empty | 555 | 555",
      "City | Oslo | Empty | Removed",
      "Email | old@example.org | new@example.org | old@example.org The value in Asym stays.",
    ]);
    expect(rowNamed(2).textContent).toContain("Ana Reyes");
    expect(rowNamed(2).textContent).toContain("Same details");
  });

  it("puts the three under each other with their names on a narrow screen", async () => {
    screenIs(true);
    server.shows(importWith({ fill_in: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(2, "fill_in", {
            changes: [
              {
                label: "City",
                now: "Oslo",
                inYourFile: null,
                result: null,
                note: null,
              },
            ],
          }),
        ]),
      ),
    );
    await openReview(server, "?group=fill_in");

    expect(within(rowNamed(2)).queryByRole("table")).toBeNull();
    expect(rowNamed(2).textContent).toContain(
      "CityNow: OsloIn your file: EmptyResult: Removed",
    );
  });

  it("shows every changed field of a row, however many", async () => {
    server.shows(importWith({ fill_in: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(2, "fill_in", {
            changes: Array.from({ length: 12 }, (_value, index) => ({
              label: `Field ${index + 1}`,
              now: null,
              inYourFile: "555",
              result: "555",
              note: null,
            })),
          }),
        ]),
      ),
    );
    await openReview(server, "?group=fill_in");

    expect(within(rowNamed(2)).getAllByRole("row")).toHaveLength(13);
  });

  it("shows a row of 200 columns in part, isolates its text, and opens the rest", async () => {
    const cells = Array.from({ length: 200 }, (_, at) => ({
      column: at + 1,
      label: `Column ${at + 1}`,
      value: at === 0 ? "עברית\nline" : `value ${at + 1}`,
    }));

    server.shows(importWith({ new: 1 }));
    server.on("GET rows", () =>
      answer(pageOf([plainRow(2, "new", { cells })])),
    );
    await openReview(server, "?group=new");

    expect(screen.queryByText("value 200")).toBeNull();
    expect(rowNamed(2).querySelector("bdi")?.textContent).toBe("עברית\nline");
    await press(button("Show all 200 values: Row 2"));
    expect(screen.getByText("value 200")).toBeDefined();
    expect(
      button("Show fewer values: Row 2").getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("#2561 a decision for one row", () => {
  it("shows both sides, the reason and only the choices the server offers", async () => {
    waiting(
      server,
      waitingRow(5, {
        choices: [CHOICES.add_as_new, CHOICES.leave_out],
        notPossible: [
          {
            ...CHOICES.use_match,
            happened: "The value for Email can't be used for this choice.",
            nextStep: "To use this choice, correct the row in your file.",
          },
        ],
      }),
    );
    await openReview(server, "?group=needs_decision");

    const text = rowNamed(5).textContent;
    expect(text).toContain("row5@example.org");
    expect(text).toContain("Person 5");
    expect(text).toContain(REASON_WORDS.email_in_use.happened);
    expect(text).toContain(
      "Use the person in Asym: The value for Email can't be used for this choice. To use this choice, correct the row in your file.",
    );
    expect(
      within(rowNamed(5))
        .getAllByRole("button")
        .map(({ textContent }) => textContent),
    ).toEqual(["Add as a new person", "Leave out"]);
  });

  it("names the address from a change-of-address service beside another reason", async () => {
    waiting(
      server,
      waitingRow(5, { address: REASON_WORDS.address_from_service }),
      waitingRow(6),
    );
    server.on("GET rows", () =>
      answer(
        pageOf(
          [
            waitingRow(5, { address: REASON_WORDS.address_from_service }),
            waitingRow(6),
          ],
          {
            reasons: REASONS.map((reason, index) =>
              index === 0
                ? { ...reason, address: alsoFromService(12) }
                : reason,
            ),
          },
        ),
      ),
    );
    await openReview(server, "?group=needs_decision");

    const { happened } = REASON_WORDS.address_from_service;
    const both = rowNamed(5).textContent;
    expect(both).toContain(REASON_WORDS.email_in_use.happened);
    expect(both).toContain(happened);
    expect(both.indexOf(happened)).toBeLessThan(
      both.indexOf("Add as a new person"),
    );
    expect(rowNamed(6).textContent).not.toContain(happened);

    const said =
      "12 of these rows also have an address from a change-of-address service.";

    expect(screen.getAllByText(said)).toHaveLength(1);
    await press(button("Add as a new person: 240 rows"));
    expect(screen.getByRole("alertdialog").textContent).toContain(said);
  });

  it.each([false, true])(
    "says how many people fit a row, and nothing about one person (values hidden: %s)",
    async (hidden) => {
      const fits = "2 people in Asym fit this row.";
      waiting(server, waitingRow(5, { fits }), waitingRow(9));
      await openReview(server, "?group=needs_decision", hidden);

      expect(within(rowNamed(5)).getByText(fits)).toBeDefined();
      expect(within(rowNamed(9)).queryByText(/fit this row/)).toBeNull();
    },
  );

  it("sends the decision the page showed, then goes to the next row, and to the heading after the last", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, "?group=needs_decision");
    await press(choiceIn(5, "Leave out"));

    expect(server.askedFor("POST decisions")).toMatchObject([
      {
        sent: {
          row: 5,
          choice: "leave_out",
          seenDecision: null,
          planRevision: 2,
        },
      },
    ]);
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 9" }),
    );

    await press(choiceIn(9, "Add as a new person"));
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Needs your decision" }),
    );
    await pass(3000);
    expect(server.spoken).toContain("Row 5 decided: Leave out.");
  });

  it("goes back to an earlier row that still needs a decision", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, "?group=needs_decision");
    await press(choiceIn(9, "Leave out"));

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 5" }),
    );
  });

  it.each([
    ["left_out", CHOICES.leave_out],
    ["fill_in", CHOICES.use_match],
  ] as const)(
    "describes Add before changing a decision in %s",
    async (group, choice) => {
      server.shows(importWith({ [group]: 1 }));
      server.on("GET rows", () =>
        answer(
          pageOf([
            waitingRow(5, {
              group,
              decision: { ...choice, id: 6 },
              notice: IF_ADDED,
            }),
          ]),
        ),
      );
      server.on("POST decisions", () => answer(decided()));
      await openReview(server, `?group=${group}`);

      const row = within(rowNamed(5));
      expect(row.getByText(`Decision: ${choice.label}`)).toBeDefined();
      expect(row.getByText(IF_ADDED)).toBeDefined();
      expect(row.queryByText(/This person is added without it/)).toBeNull();

      const add = row.getByRole("button", {
        name: "Add as a new person",
        description: IF_ADDED,
      });

      expect(server.askedFor("POST decisions")).toEqual([]);
      await press(add);
      expect(server.askedFor("POST decisions")).toMatchObject([
        { sent: { row: 5, choice: "add_as_new", seenDecision: 6 } },
      ]);
    },
  );

  it("can be changed until Confirm, against the decision the page shows", async () => {
    server.shows(importWith({ new: 1 }, { confirm: "Add 1 person" }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          waitingRow(5, {
            group: "new",
            decision: { ...CHOICES.add_as_new, id: 6 },
          }),
        ]),
      ),
    );
    server.on("POST decisions", () => answer(decided()));
    await openReview(server, "?group=new");

    expect(rowNamed(5).textContent).toContain("Decision: Add as a new person");
    expect(
      within(rowNamed(5)).queryByRole("button", {
        name: "Add as a new person",
      }),
    ).toBeNull();
    await press(choiceIn(5, "Leave out"));
    expect(server.askedFor("POST decisions")).toMatchObject([
      { sent: { row: 5, choice: "leave_out", seenDecision: 6 } },
    ]);
  });

  it("offers nothing where the server gives no choices", async () => {
    server.shows(importWith({ needs_decision: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([waitingRow(5, { choices: null, notPossible: null })], {
          reasons: [
            {
              code: "email_in_use",
              ...REASON_WORDS.email_in_use,
              rows: 1,
              choices: null,
            },
          ],
        }),
      ),
    );
    await openReview(server, "?group=needs_decision");

    expect(within(rowNamed(5)).queryAllByRole("button")).toEqual([]);
    expect(
      screen.queryByRole("button", { name: /Leave out|Add as/ }),
    ).toBeNull();
  });

  it("does not come back undecided with an older answer", async () => {
    const late = Promise.withResolvers<Response>();
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, "?group=needs_decision");
    server.on("GET rows", async () => await late.promise);
    fireEvent.change(screen.getByRole("textbox", { name: SEARCH }), {
      target: { value: "Rey" },
    });
    await pass(1000);
    await press(choiceIn(5, "Leave out"));
    expect(server.askedFor("POST decisions")).toEqual([]);

    const old = pageOf([waitingRow(5), waitingRow(9)], { reasons: REASONS });
    late.resolve(answer(old));
    await pass(1000);

    const later = Promise.withResolvers<Response>();
    const known = server.askedFor("GET rows").length;
    server.on("GET rows", async () => await later.promise);
    startReadingAgain();
    await pass(1000);
    expect(server.askedFor("GET rows").length).toBeGreaterThan(known);
    server.on("POST decisions", () => {
      server.on("GET rows", () =>
        answer(pageOf([waitingRow(9)], { reasons: REASONS })),
      );

      return answer(decided());
    });
    await press(choiceIn(5, "Leave out"));
    later.resolve(answer(old));
    await pass(1000);

    expect(server.askedFor("POST decisions")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(rowNamed(9)).toBeDefined();
  });

  it("is not offered again when it was saved and only the reload failed", async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, "?group=needs_decision");
    server.on("POST decisions", () => {
      server.on("GET rows", () => refuse("temporarily_unavailable"));
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer(decided());
    });
    await press(choiceIn(5, "Leave out"));
    await pass(20_000);

    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(rowNamed(9)).toBeDefined();
    expect(
      screen.getAllByText("Data Tools isn't available right now.").length,
    ).toBeGreaterThan(0);
    expect(
      button("Add as a new person: 240 rows").getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("is repeated as the same request when its answer was lost", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, "?group=needs_decision");
    let lost = true;
    server.on("POST decisions", () => {
      if (lost) {
        lost = false;
        throw new Error("offline");
      }

      return answer(decided());
    });
    await press(choiceIn(5, "Leave out"));
    await pass(5000);

    const [first, second] = server.askedFor("POST decisions");
    expect(second?.sent.operationId).toBe(first?.sent.operationId);
    expect(server.askedFor("POST decisions")).toHaveLength(2);
  });
});

describe("#2561 a row that somebody else decided", () => {
  const theirs = { ...CHOICES.leave_out, id: 8, yours: false };

  it("updates the email warning when a colleague changed Add to Leave out", async () => {
    server.shows(importWith({ new: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          waitingRow(5, {
            group: "new",
            decision: { ...CHOICES.add_as_new, id: 6 },
            notice: ADDING,
            choices: [
              CHOICES.add_as_new,
              { ...CHOICES.leave_out, noticeIfChosen: IF_ADDED },
            ],
          }),
        ]),
      ),
    );
    server.on("POST decisions", () => refuse("changed_elsewhere", theirs));
    await openReview(server, "?group=new");
    const row = within(rowNamed(5));
    expect(row.getByText(ADDING)).toBeDefined();
    expect(row.queryByText(IF_ADDED)).toBeNull();
    await press(choiceIn(5, "Leave out"));

    expect(row.getByText("Decision: Leave out")).toBeDefined();
    expect(row.queryByText(ADDING)).toBeNull();
    expect(
      row.getByRole("button", {
        name: "Add as a new person",
        description: IF_ADDED,
      }),
    ).toBeDefined();
  });

  const collide = async () => {
    waiting(server, waitingRow(5), waitingRow(9));
    await openReview(server, "?group=needs_decision");
    server.on("POST decisions", () => {
      server.on("GET rows", () =>
        answer(pageOf([waitingRow(9)], { reasons: REASONS })),
      );

      return refuse("changed_elsewhere", theirs);
    });
    await press(choiceIn(5, "Add as a new person"));
    await pass(1000);
  };

  it("shows their decision, takes the focus there, and asks again against it", async () => {
    await collide();

    const message = screen.getByText(
      "Somebody else decided this row while you were looking at it.",
    );

    expect(rowNamed(5).contains(message)).toBe(true);
    expect(rowNamed(5).textContent).toContain("Decision: Leave out");
    expect(message.closest("[tabindex]")).toBe(document.activeElement);

    server.on("POST decisions", () => answer(decided()));
    await press(choiceIn(5, "Add as a new person"));
    expect(server.askedFor("POST decisions").at(-1)?.sent).toMatchObject({
      row: 5,
      choice: "add_as_new",
      seenDecision: 8,
    });
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 9" }),
    );
  });

  it("lets their decision stand without a request", async () => {
    await collide();
    await press(choiceIn(5, "Keep this decision"));

    expect(server.askedFor("POST decisions")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Row 5" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Row 9" }),
    );
  });
});

describe("#2561 a decision for one reason", () => {
  it("asks first with the number of rows, and sends the reason with the revision the page showed", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, "?group=needs_decision");

    expect(
      screen.queryByRole("button", { name: "Use the person in Asym: 0 rows" }),
    ).toBeNull();
    await press(button("Add as a new person: 240 rows"));

    const dialog = screen.getByRole("alertdialog", {
      name: "Decide 240 rows?",
    });

    expect(dialog.textContent).toContain(REASON_WORDS.email_in_use.happened);
    expect(server.askedFor("POST decisions")).toEqual([]);

    server.on("POST decisions", () => {
      server.on("GET rows", () => answer(pageOf([], { reasons: [] })));

      return answer(decided({ decided: 230, others: 7, notPossible: 3 }));
    });
    await press(
      within(dialog).getByRole("button", { name: "Add as a new person" }),
    );
    await pass(2000);

    const [{ sent } = { sent: {} }] = server.askedFor("POST decisions");
    expect(sent).toMatchObject({
      reason: "email_in_use",
      choice: "add_as_new",
      seenRevision: 7,
      planRevision: 2,
    });
    expect(sent).not.toHaveProperty("row");
    expect(
      screen.getByText(
        "230 rows decided. Somebody else decided 7 rows meanwhile. This choice isn't possible for 3 rows. Decide them one by one.",
        { selector: "p" },
      ),
    ).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Needs your decision" }),
    );
  });

  it("does nothing when the person goes back", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, "?group=needs_decision");
    await press(button("Leave out: 3 rows"));
    await press(button("Go back"));

    expect(server.askedFor("POST decisions")).toEqual([]);
    expect(rowNamed(5)).toBeDefined();
  });

  it("has a control for each reason and none for every row", async () => {
    waiting(server, waitingRow(5));
    await openReview(server, "?group=needs_decision");

    expect(
      screen
        .getAllByRole("button", { name: /: [\d,]+ rows?$/ })
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Add as a new person: 240 rows",
      "Leave out: 240 rows",
      "Leave out: 3 rows",
    ]);
  });
});

describe("#2561 Confirm on the review", () => {
  it("says which rows are in the way and leads to them", async () => {
    server.shows(importWith({ needs_fixing: 2, needs_decision: 1, new: 4 }));
    server.on("GET rows", () => answer(pageOf([])));
    await openReview(server);

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.getByText("You can't start this import yet.")).toBeDefined();
    await press(link("2 rows need fixing"));
    expect(server.addresses.at(-1)).toBe("?group=needs_fixing");
    await press(link("1 row needs your decision"));
    expect(server.addresses.at(-1)).toBe("?group=needs_decision");
  });

  it("waits for the new counts after a decision", async () => {
    server.shows(importWith({ new: 2 }, { confirm: "Add 2 people" }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          waitingRow(5, {
            group: "new",
            decision: { ...CHOICES.add_as_new, id: 6 },
          }),
        ]),
      ),
    );
    await openReview(server, "?group=new");
    server.on("POST decisions", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer(decided());
    });
    await press(choiceIn(5, "Leave out"));
    await press(button("Add 2 people"));

    expect(server.askedFor("POST confirm")).toEqual([]);

    server.shows(
      importWith(
        { new: 1, left_out: 1 },
        { confirm: "Add 1 person", revision: 8 },
      ),
    );
    await press(button("Try again"));
    server.on("POST confirm", () => answer(saved(9)));
    await press(button("Add 1 person"));
    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { planRevision: 2 } },
    ]);
  });
});

describe("#2561 the results", () => {
  it("say how many rows this person can't open", async () => {
    const label = "1 more row is about a person you can't open.";
    server.shows(
      importWith(
        { new: 3 },
        {
          status: { code: "done", label: "Done" },
          confirmed: true,
          outcomes: { ...NO_OUTCOMES, written: 1, notWritten: 2 },
          prepared: { ...PREPARED, fields: [] },
        },
      ),
    );
    server.on("GET outcomes", () =>
      answer({
        rows: [
          {
            row: 4,
            happened: "This person couldn't be added.",
            nextStep: "Add them in the People list.",
            notes: [],
          },
        ],
        nextAfterRow: null,
        notOpen: { rows: 1, label },
      }),
    );
    await openReview(server);

    expect(rowNamed(4)).toBeDefined();
    expect(screen.getByText(label)).toBeDefined();
  });
});
