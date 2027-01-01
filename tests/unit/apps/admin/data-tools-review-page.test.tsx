// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  alsoFromService,
  PAGE_WORDS,
  REASON_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { changedBy, TOO_LATE } from "./draft-saves-fixture";
import {
  ID,
  answer,
  button,
  checking,
  choiceIn,
  CHOICES,
  correctSurname,
  decided,
  importWith,
  link,
  mountReview,
  namesOfChanges,
  openReview,
  pageOf,
  pass,
  plainRow,
  PREPARED,
  press,
  REASONS,
  readAgain,
  refuse,
  reviewServer,
  rowNamed,
  saved,
  SEARCH,
  startReadingAgain,
  surnameRow,
  SURNAMES,
  waiting,
  waitingRow,
  NO_OUTCOMES,
} from "./review-page-fixture";
import { readFile } from "./file-fixture";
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
              {
                label: "Employer",
                now: "Southside",
                inYourFile: "Northside",
                result: "Northside",
                note: "Replaces what is in Asym now.",
              },
              {
                label: "Job",
                now: "Cook",
                inYourFile: null,
                result: null,
                note: null,
                clears: true,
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
      "Employer | Southside | Northside | Northside Replaces what is in Asym now.",
      "Job | Cook | Not used | Removed",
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

  it("shows the selected action before the file without promising changes to the match", async () => {
    server.shows(importWith({ new: 1 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          waitingRow(5, {
            group: "new",
            match: { record: "Benedict", how: null },
            decision: { ...CHOICES.add_as_new, id: 6 },
            notice: "This row won't be written. Ask someone else to review it.",
            changes: [
              {
                label: "No mail",
                inYourFile: "yes",
                now: null,
                result: "yes",
                note: null,
              },
            ],
          }),
        ]),
      ),
    );
    await openReview(server, "?group=new");
    const card = rowNamed(5);
    expect(card.textContent).toMatch(
      /Decision: Add as a new person.*This row won't be written.*In your file.*Benedict/u,
    );
    expect(card.textContent).not.toMatch(/Decide if|Changes|No mail/u);
    expect(choiceIn(5, "Leave out")).toBeDefined();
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
    server.on("POST confirm", () => answer({ ...saved(9), started: true }));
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

describe("#2567 corrections in Review", () => {
  it("offers a download only while Prepare can see file cells", async () => {
    const view = importWith({ needs_fixing: 1, held: 2, left_out: 1 });
    server.shows(view);
    await openReview(server);
    const name = "Download 4 rows";
    expect(button(name)).toBeDefined();
    expect(button(name).className).toContain("max-w-full");
    expect(button(name).className).toContain("whitespace-normal");
    expect(button(name).className).toContain("wrap-anywhere");
    server.shows({ ...view, prepared: null });
    await readAgain();
    expect(screen.queryByRole("button", { name })).toBeNull();
    server.shows({ ...view, hidden: true });
    await readAgain();
    expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("saves once on Enter, restores focus, and checks again only on request", async () => {
    const view = importWith({ needs_fixing: 1, new: 2 });
    server.shows(view);

    const show = (value: string) =>
      server.on("GET rows", () =>
        answer(
          pageOf([
            plainRow(4, "needs_fixing", {
              repairs: [
                { label: "Email", column: 3, code: "merged_cell", value },
              ],
              problems: [
                {
                  label: "Email",
                  happened: "This cell holds two addresses.",
                  nextStep: "Use one address.",
                },
              ],
            }),
          ]),
        ),
      );

    show("a@b@c");
    server.on("POST edits", () => {
      show("a@b.org");
      server.shows({
        ...view,
        revision: 8,
        plan: view.plan && { ...view.plan, needsCheck: true },
      });

      return Response.json({
        ...saved(),
        revision: 8,
        operationRevision: 8,
        changed: 1,
      });
    });
    await openReview(server, "?group=needs_fixing");
    fireEvent.keyDown(screen.getByRole("gridcell", { name: "a@b@c" }), {
      key: "Enter",
    });
    const edit = screen.getByRole("textbox", { name: "Email, row 4" });
    fireEvent.change(edit, { target: { value: "a@b.org" } });
    expect(server.askedFor("POST edits")).toHaveLength(0);
    fireEvent.keyDown(edit, { key: "Enter" });
    await pass();
    expect(server.askedFor("POST edits")).toMatchObject([
      {
        sent: {
          action: "fix",
          row: 4,
          column: 3,
          seen: "a@b@c",
          value: "a@b.org",
          expectedRevision: 7,
          planRevision: 2,
        },
      },
    ]);
    expect(document.activeElement).toBe(
      screen.getByRole("gridcell", { name: "a@b.org" }),
    );
    expect(server.askedFor("POST plan")).toHaveLength(0);
    expect(button("Check the rows again")).toBeDefined();
    await press(button("Take back the last fix"));
    expect(server.askedFor("POST edits").at(-1)?.sent).toMatchObject({
      action: "undo",
      undoOperationId: server.askedFor("POST edits")[0]?.sent.operationId,
      expectedRevision: 8,
    });
  });
});

describe("#2567 correction recovery", () => {
  const surname = surnameRow;
  const prepared = SURNAMES;

  const enter = async () => {
    await correctSurname("Old", "Chen");
  };

  const field = (key: string, label: string) => ({
    key,
    label,
    required: false,
    address: false,
    kind: "text" as const,
    blankTokens: [],
  });

  const conflict = async (
    page = pageOf([surname(4, "Reyes")]),
    next?: ReturnType<typeof importWith>,
    hiddenAtEntry = false,
  ) => {
    const view = importWith({ needs_fixing: 1, new: 2 }, { prepared });
    server.shows(view);
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    server.on("POST edits", () => {
      server.shows(next ?? { ...view, revision: 8 });
      server.on("GET rows", () => answer(page));

      return changedBy(TOO_LATE);
    });
    await openReview(server, "?group=needs_fixing", hiddenAtEntry);
    await enter();
  };

  it("sends the same value as the same change after an answer was lost, and another value as another one", async () => {
    server.shows(importWith({ needs_fixing: 1 }, { prepared }));
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    server.on(
      "POST edits",
      async () => await Promise.reject(new TypeError("Failed to fetch")),
    );
    await openReview(server, "?group=needs_fixing");

    const losesAnswer = async (value: string) => {
      await correctSurname("Old", value);
      await pass(6000);
    };

    await losesAnswer("Chen");
    await losesAnswer("Chen");
    await losesAnswer("Reyes");

    const sent = server.askedFor("POST edits");

    const changesTo = (value: string) =>
      new Set(
        sent
          .filter((each) => each.sent.value === value)
          .map((each) => each.sent.operationId),
      );

    expect(sent).toHaveLength(12);
    expect(changesTo("Chen").size).toBe(1);
    expect(changesTo("Reyes").size).toBe(1);
    expect(changesTo("Reyes")).not.toEqual(changesTo("Chen"));
  });

  const expectCleared = (
    details = /people\.csv|Chen|Reyes|row4@example\.org/u,
  ) => {
    const client = getQueryClient();
    expect(document.body.textContent).not.toMatch(details);
    expect(screen.queryByRole("grid")).toBeNull();
    expect(
      JSON.stringify(
        client.getQueriesData({ queryKey: ["data-tools", "import"] }),
      ),
    ).not.toMatch(details);
    expect(namesOfChanges()).not.toMatch(details);
  };

  it.each(["access_refused", "sign_in_needed"] as const)(
    "keeps no value of a fix that is still on its way after %s",
    async (code) => {
      const reply = Promise.withResolvers<Response>();
      server.shows(importWith({ needs_fixing: 1 }, { prepared }));
      server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
      server.on("POST edits", async () => await reply.promise);
      await openReview(server, "?group=needs_fixing");
      await enter();
      expect(server.askedFor("POST edits")).toHaveLength(1);

      server.on("GET", () => refuse(code));
      await readAgain();
      expectCleared();

      reply.resolve(refuse(code));
      await pass();
      expectCleared();
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  describe("a fix that is still on its way", () => {
    const sends = async () => {
      const reply = Promise.withResolvers<Response>();
      server.shows(importWith({ needs_fixing: 1 }, { prepared }));
      server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
      server.on("POST edits", async () => await reply.promise);
      await openReview(server, "?group=needs_fixing");
      await enter();
      expect(server.askedFor("POST edits")).toHaveLength(1);

      return async () => {
        reply.resolve(refuse("access_refused"));
        await pass();
      };
    };

    it.each(["access_refused", "sign_in_needed"] as const)(
      "is kept without its values when a page opened again is refused with %s",
      async (code) => {
        const finish = await sends();
        cleanup();
        await pass(5000);
        server.on("GET", () => refuse(code));
        await mountReview(server);

        expect(namesOfChanges()).not.toBe("[]");
        expectCleared(/people\.csv|Chen|Old/u);
        await finish();
        expectCleared(/people\.csv|Chen|Old/u);
      },
    );

    it("is kept without its values for a person who may only follow the import", async () => {
      const finish = await sends();
      server.shows(
        importWith({ needs_fixing: 1 }, { followOnly: true, prepared: null }),
      );
      await readAgain();

      expect(namesOfChanges()).not.toBe("[]");
      expectCleared(/people\.csv|Chen|Old/u);
      await finish();
    });
  });

  it("offers a retry only if the refresh after a saved fix returns stale rows", async () => {
    const view = importWith({ needs_fixing: 1 }, { prepared });
    const reload = Promise.withResolvers<Response>();
    server.shows(view);
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    server.on("POST edits", () =>
      Response.json({ ...saved(8), operationRevision: 8, changed: 1 }),
    );
    await openReview(server, "?group=needs_fixing");
    server.on("GET", async () => await reload.promise);
    await enter();
    expect(server.askedFor("GET")).toHaveLength(2);
    expect(screen.getByText(/Fix saved/, { selector: "p" })).toBeDefined();
    expect(screen.queryByText("Refresh to see the latest rows.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();

    reload.resolve(answer(view));
    await pass();
    expect(screen.getByText("Refresh to see the latest rows.")).toBeDefined();
    server.shows({ ...view, revision: 8 });
    server.on("GET rows", () => answer(pageOf([surname(4, "Chen")])));
    await press(button("Try again"));
    expect(screen.queryByText("Refresh to see the latest rows.")).toBeNull();
    expect(screen.getByRole("gridcell", { name: "Chen" })).toBeDefined();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it("keeps the unsaved surname next to the refreshed winner until an explicit retry", async () => {
    await conflict();
    expect(screen.getByText(TOO_LATE).closest("[role]")?.textContent).toContain(
      "Check the latest rows before trying again.",
    );
    expect(screen.getByText("Chen")).toBeDefined();
    expect(screen.getAllByText("Reyes").length).toBeGreaterThan(0);
    expect(server.askedFor("POST edits")).toHaveLength(1);
    server.on("POST edits", () =>
      Response.json({
        ...saved(),
        revision: 9,
        operationRevision: 9,
        changed: 1,
      }),
    );
    await press(button("Save my value"));
    expect(server.askedFor("POST edits").at(-1)?.sent).toMatchObject({
      row: 4,
      column: 2,
      expectedRevision: 8,
      seen: "Reyes",
      value: "Chen",
    });
  });

  it("keeps a correction when the current read has lifted Hide values since page entry", async () => {
    await conflict(undefined, undefined, true);
    expect(screen.getByText("Chen")).toBeDefined();
    await readAgain();
    expect(screen.getByText("Chen")).toBeDefined();
    expect(button("Save my value")).toBeDefined();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it("clears a conflicting edit on dismissal", async () => {
    await conflict();
    expect(screen.getByText("Chen")).toBeDefined();
    await press(button("Dismiss my edit"));
    expect(screen.queryByText("Chen")).toBeNull();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it.each([true, false])(
    "clears a conflicting edit when cells are withheld (hidden %s)",
    async (hidden) => {
      await conflict(
        pageOf([plainRow(4, "needs_fixing", { cells: null })], { hidden }),
      );
      expect(screen.queryByText("row4@example.org")).toBeNull();
      expect(screen.queryByRole("grid")).toBeNull();
      expect(screen.queryByText("Chen")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Save my value" }),
      ).toBeNull();
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  it.each([
    { hidden: false, empty: false },
    { hidden: true, empty: false },
    { hidden: false, empty: true },
  ])(
    "purges all pages and the local edit on a restricted next page (hidden $hidden, empty $empty), then loads only fresh cells",
    async ({ hidden, empty }) => {
      const first = Array.from({ length: 100 }, (_, index) =>
        index === 2
          ? {
              ...surname(4, "Reyes"),
              cells: [
                { column: 1, label: "First name", value: "Amara" },
                { column: 3, label: "Email", value: "row4@example.org" },
              ],
            }
          : plainRow(index + 2, "needs_fixing"),
      );

      await conflict(pageOf(first, { nextAfterRow: 101 }));
      expect(screen.getByText("Chen")).toBeDefined();
      expect(screen.getByText("Amara")).toBeDefined();
      expect(button("Leave out row 4")).toBeDefined();
      const restricted = Promise.withResolvers<Response>();
      server.on("GET", async () => await restricted.promise);
      server.on("GET rows", () =>
        answer(
          empty
            ? { ...pageOf([]), cellsWithheld: true }
            : pageOf([plainRow(102, "needs_fixing", { cells: null })], {
                hidden,
              }),
        ),
      );
      await press(button("Next rows"));

      const cleared = () => {
        expectCleared(/Amara|row4@example\.org|Reyes|Chen/u);
        expect(
          screen.queryByRole("button", {
            name: /Save my value|Leave out row 4|Dismiss my edit|Take back the last fix/,
          }),
        ).toBeNull();
        expect(screen.queryByRole("textbox", { name: SEARCH })).toBeNull();
      };

      cleared();
      restricted.resolve(
        answer(
          importWith(
            { needs_fixing: 101 },
            {
              revision: 8,
              hidden,
              prepared: hidden ? prepared : null,
            },
          ),
        ),
      );
      await pass();
      cleared();
      expect(server.askedFor("GET").length).toBeGreaterThan(2);

      expect(server.askedFor("GET rows").at(-1)?.query.afterRow).toBe(
        hidden ? "0" : "101",
      );

      server.shows(importWith({ needs_fixing: 1 }, { revision: 9, prepared }));
      server.on("GET rows", () => answer(pageOf([surname(4, "Ortiz")])));
      await readAgain();
      expect(screen.getByRole("gridcell", { name: "Ortiz" })).toBeDefined();
      expect(document.body.textContent).not.toMatch(/Amara|Reyes|Chen/u);
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "retains the losing edit through a colleague's recheck (still running %s) without sending it to the next plan",
    async (running) => {
      const finished = importWith(
        { new: 3 },
        {
          revision: 10,
          prepared,
          plan: { revision: 3, rows: 3, updates: 0, new: 3, needsFixing: 0 },
        },
      );

      await conflict(
        pageOf([]),
        running ? { ...checking(true), revision: 9, prepared } : finished,
      );
      expect(screen.getByText("Chen")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Save my value" }),
      ).toBeNull();

      if (running) {
        server.shows(finished);
        await pass(5000);
      }

      server.on("GET rows", () =>
        answer(
          pageOf([
            plainRow(4, "new", {
              cells: [{ column: 2, label: "Last name", value: "Reyes" }],
            }),
          ]),
        ),
      );
      await press(link(/^New/));
      expect(screen.getByText("Chen")).toBeDefined();
      expect(screen.getByText("Reyes")).toBeDefined();
      expect(
        screen.queryByRole("button", { name: "Save my value" }),
      ).toBeNull();
      await press(button("Dismiss my edit"));
      await readAgain();
      expect(screen.queryByText("Chen")).toBeNull();
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  it.each(["file", "mapping", "access", "hidden"])(
    "forgets a correction when %s changes, even if the old context returns",
    async (change) => {
      await conflict();
      expect(screen.getByText("Chen")).toBeDefined();

      const mapping = {
        ...prepared.mapping,
        fileId: change === "file" ? "replacement" : prepared.mapping.fileId,
        version: change === "mapping" ? 9 : prepared.mapping.version,
      };

      server.shows(
        importWith(
          { needs_fixing: 1 },
          {
            hidden: change === "hidden",
            revision: 9,
            prepared: change === "access" ? null : { ...prepared, mapping },
          },
        ),
      );

      if (change === "hidden") {
        server.on("GET rows", () =>
          answer(
            pageOf([plainRow(4, "needs_fixing", { cells: null })], {
              hidden: true,
            }),
          ),
        );
      }

      await readAgain();
      expect(screen.queryByText("Chen")).toBeNull();
      server.shows(importWith({ needs_fixing: 1 }, { revision: 10, prepared }));
      server.on("GET rows", () => answer(pageOf([surname(4, "Reyes")])));
      await readAgain();
      expect(screen.queryByText("Chen")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Save my value" }),
      ).toBeNull();
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  it("clears the draft immediately when retry loses access before the import reload answers", async () => {
    await conflict();
    const later = Promise.withResolvers<Response>();
    server.on("POST edits", () => refuse("access_refused"));
    server.on("GET", async () => await later.promise);
    await press(button("Save my value"));
    expect(document.body.textContent).not.toMatch(
      /Chen|Reyes|row4@example.org/u,
    );
    expect(screen.queryByRole("grid")).toBeNull();
    later.resolve(answer(importWith({ needs_fixing: 1 }, { prepared: null })));
    await pass();
    expect(screen.queryByText("Chen")).toBeNull();
  });

  const currentImport = (name: string | null) =>
    importWith(
      { needs_fixing: 1, new: 2 },
      {
        prepared: { ...prepared, file: readFile({ name }) },
        revision: 8,
        plan: {
          revision: 2,
          rows: 3,
          new: 2,
          updates: 0,
          needsFixing: 1,
          needsCheck: true,
        },
      },
    );

  const fileStart = (cells: string[] | null) =>
    Response.json({ separator: ",", rows: [{ row: 1, count: 1, cells }] });

  const pickStep = async (name: RegExp) => {
    fireEvent.click(button(name));
    await pass();
  };

  it("rechecks the filename on File entry and keeps a preparer's edit for Review only", async () => {
    await conflict();
    expect(screen.getByText("Chen")).toBeDefined();
    const earlier = Promise.withResolvers<Response>();
    const latest = Promise.withResolvers<Response>();
    const preview = Promise.withResolvers<Response>();
    server.on("GET", async () => await earlier.promise);
    await readAgain();
    server.on("GET", async () => await latest.promise);
    server.on("GET file", async () => await preview.promise);
    await pickStep(/^File/);
    expect(document.body.textContent).not.toMatch(/people\.csv|Chen/u);
    latest.resolve(answer(currentImport(null)));
    await pass();
    earlier.resolve(answer(currentImport("people.csv")));
    await pass();
    expect(document.body.textContent).not.toMatch(/people\.csv|Chen/u);
    preview.resolve(fileStart(["Surname"]));
    await pass();
    expect(screen.getByText("File name hidden")).toBeDefined();
    expect(screen.getByText("Surname")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/people\.csv|Chen/u);
    server.shows(currentImport(null));
    await pickStep(/^Review/);
    expect(screen.getByText("Chen")).toBeDefined();
    expect(button("Save my value")).toBeDefined();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it.each(["refused", "concealed"])(
    "purges the draft and filename when the File preview is %s before the import reload answers",
    async (outcome) => {
      await conflict();
      const preview = Promise.withResolvers<Response>();
      const reload = Promise.withResolvers<Response>();
      server.on("GET file", async () => await preview.promise);
      await pickStep(/^File/);
      expect(server.askedFor("GET file")).toHaveLength(1);
      expect(document.body.textContent).not.toMatch(/people\.csv|Chen/u);
      const before = server.askedFor("GET").length;
      server.on("GET", async () => await reload.promise);
      preview.resolve(
        outcome === "refused" ? refuse("access_refused") : fileStart(null),
      );
      await pass();
      expectCleared();
      expect(server.askedFor("GET")).toHaveLength(before + 1);
      reload.resolve(
        answer(importWith({ needs_fixing: 1 }, { prepared: null })),
      );
      await pass();
      expectCleared();
      expect(screen.getByRole("region", { name: COUNTS })).toBeDefined();
      server.shows(currentImport("people.csv"));
      await readAgain();
      expect(screen.queryByText("Chen")).toBeNull();
      expect(server.askedFor("POST edits")).toHaveLength(1);
    },
  );

  it("withholds the name on later File reads and returns a View holder to counts at the same revision", async () => {
    await conflict();
    server.on("GET file", () => fileStart(["Surname"]));
    await pickStep(/^File/);
    expect(screen.getByText("people.csv")).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Which row names your columns?" }),
    );
    const next = Promise.withResolvers<Response>();
    server.on("GET", async () => await next.promise);
    await readAgain();
    expect(screen.queryByText("people.csv")).toBeNull();
    next.resolve(answer(currentImport(null)));
    await pass();
    expect(screen.getByText("File name hidden")).toBeDefined();
    server.shows(currentImport(null));
    await pickStep(/^Columns/);
    expect(screen.queryByText("Chen")).toBeNull();
    server.shows(
      importWith({ needs_fixing: 1 }, { revision: 8, prepared: null }),
    );
    await pickStep(/^File/);
    expectCleared();
    expect(screen.getByRole("region", { name: COUNTS })).toBeDefined();
    expect(screen.queryByText("Surname")).toBeNull();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it("keeps identifying details out of File on a failed refresh until an authorised read succeeds", async () => {
    await conflict();
    server.on("GET", () => refuse("temporarily_unavailable"));
    server.on("GET file", () => fileStart(["Surname"]));
    await pickStep(/^File/);
    await pass(10_000);
    expect(document.body.textContent).not.toMatch(/people\.csv|Chen|Surname/u);
    expect(
      screen.queryByRole("status", { name: "Loading this import…" }),
    ).toBeNull();
    server.shows(currentImport("people.csv"));
    await press(button("Try again"));
    expect(screen.getByText("people.csv")).toBeDefined();
    expect(screen.getByText("Surname")).toBeDefined();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it("rechecks a stored name when a preparer changes the separator or retries a preview", async () => {
    server.shows(currentImport("people.csv"));
    server.on("GET file", () => fileStart(["Surname"]));
    await openReview(server);
    await pickStep(/^File/);
    expect(screen.getByText("people.csv")).toBeDefined();
    server.shows(currentImport(null));
    fireEvent.click(screen.getByRole("radio", { name: "Semicolon" }));
    await pass();
    expect(screen.getByText("File name hidden")).toBeDefined();
    server.shows(currentImport("people.csv"));
    server.on("GET file", () => refuse("temporarily_unavailable"));
    fireEvent.click(screen.getByRole("radio", { name: "Comma" }));
    await pass(10_000);
    expect(screen.queryByText("people.csv")).toBeNull();
    server.shows(currentImport(null));
    server.on("GET file", () => fileStart(["Surname"]));
    await press(button("Try again"));
    expect(screen.getByText("Surname")).toBeDefined();
    expect(screen.getByText("File name hidden")).toBeDefined();
  });

  it("waits for current filename access when the file check finishes before the import poll", async () => {
    server.shows(checking(true));
    server.on("GET file", () => refuse("file_being_checked"));
    await openReview(server);
    await pickStep(/^File/);
    expect(screen.queryByText("people.csv")).toBeNull();
    const latest = Promise.withResolvers<Response>();
    server.on("GET", async () => await latest.promise);
    server.on("GET file", () => fileStart(["Surname"]));
    await pass(3000);
    expect(server.askedFor("GET file")).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/people\.csv|Surname/u);
    latest.resolve(
      answer({
        ...checking(true),
        prepared: { ...PREPARED, file: readFile({ name: null }) },
      }),
    );
    await pass();
    expect(screen.getByText("Surname")).toBeDefined();
    expect(screen.getByText("File name hidden")).toBeDefined();
  });

  it("keeps a failed filename check private until a successful retry", async () => {
    server.shows(currentImport("people.csv"));
    server.on("GET file", () => refuse("file_being_checked"));
    await openReview(server);
    await pickStep(/^File/);
    server.on("GET", () => refuse("temporarily_unavailable"));
    server.on("GET file", () => fileStart(["Surname"]));
    await pass(3000);
    expect(document.body.textContent).not.toMatch(/people\.csv|Surname/u);
    server.shows(currentImport("current.csv"));
    await press(button("Try again"));
    expect(screen.getByText("current.csv")).toBeDefined();
    expect(screen.getByText("Surname")).toBeDefined();
  });

  it("checks the filename again on a transport retry of the preview", async () => {
    server.shows(currentImport("people.csv"));
    server.on("GET file", () => {
      throw new Error("offline");
    });
    await openReview(server);
    await pickStep(/^File/);
    server.shows(currentImport(null));
    server.on("GET file", () => fileStart(["Surname"]));
    await pass(1000);
    expect(screen.getByText("Surname")).toBeDefined();
    expect(screen.getByText("File name hidden")).toBeDefined();
  });

  it("ignores a late automatic preview after leaving File and coming back", async () => {
    await conflict();
    server.on("GET file", () => refuse("file_being_checked"));
    await pickStep(/^File/);
    const earlier = Promise.withResolvers<Response>();
    server.on("GET file", async () => await earlier.promise);
    await pass(3000);
    expect(server.askedFor("GET file")).toHaveLength(2);
    await pickStep(/^Review/);
    expect(screen.getByText("Chen")).toBeDefined();
    server.shows(currentImport(null));
    server.on("GET file", () => fileStart(["Surname"]));
    await pickStep(/^File/);
    expect(screen.getByText("Surname")).toBeDefined();
    earlier.resolve(fileStart(["Old column"]));
    await pass();
    expect(document.body.textContent).not.toMatch(
      /Old column|people\.csv|Chen/u,
    );
    expect(screen.getByText("Surname")).toBeDefined();
    await pickStep(/^Review/);
    expect(button("Save my value")).toBeDefined();
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  const refusesConfirm = async () => {
    const next = importWith(
      { new: 3 },
      { revision: 10, prepared, confirm: "Add 3 people" },
    );

    server.shows(next);
    server.on("GET rows", () => answer(pageOf([plainRow(4, "new")])));
    server.on("POST confirm", () => refuse("access_refused"));
    await openReview(server, "?group=new");
    expect(rowNamed(4).textContent).toContain("row4@example.org");

    return next;
  };

  it("keeps the preparer's Review when only Run is refused", async () => {
    const next = await refusesConfirm();
    server.shows({ ...next, confirm: null });
    await press(button("Add 3 people"));
    expect(rowNamed(4).textContent).toContain("row4@example.org");
    expect(screen.queryByRole("button", { name: "Add 3 people" })).toBeNull();
    expect(server.askedFor("POST confirm")).toHaveLength(1);
  });

  it("conceals Review on refused Confirm, even when an older read arrives before View-only counts", async () => {
    const next = await refusesConfirm();
    const earlier = Promise.withResolvers<Response>();
    const reload = Promise.withResolvers<Response>();
    server.on("GET", async () => await earlier.promise);
    await readAgain();
    server.on("GET", async () => await reload.promise);
    await press(button("Add 3 people"));
    expectCleared();
    earlier.resolve(answer(next));
    await pass();
    expectCleared();
    reload.resolve(answer({ ...next, prepared: null, confirm: null }));
    await pass();
    expectCleared();
    expect(screen.getByRole("region", { name: COUNTS })).toBeDefined();
    expect(screen.queryAllByRole("link")).toEqual([]);
    server.shows(next);
    await readAgain();
    expect(server.askedFor("POST confirm")).toHaveLength(1);
  });

  it.each(["reopening the import", "lifting Hide values"])(
    "withdraws the current Review when Confirm is refused after %s",
    async (change) => {
      const confirm = Promise.withResolvers<Response>();
      const reload = Promise.withResolvers<Response>();
      const view = importWith({ new: 1 }, { confirm: "Add 1 person" });
      const hidden = change === "lifting Hide values";
      server.shows({
        ...view,
        hidden,
        prepared: hidden
          ? { ...PREPARED, file: readFile({ name: null }) }
          : PREPARED,
      });
      server.on("POST confirm", async () => await confirm.promise);
      server.on("GET rows", () => answer(pageOf([plainRow(4, "new")])));
      await openReview(server, "", hidden);
      await press(button("Add 1 person"));
      expect(server.askedFor("POST confirm")).toHaveLength(1);

      server.shows(view);

      if (hidden) {
        await press(link(/^New/));
      } else {
        cleanup();
        await pass();
        await mountReview(server, "?group=new");
      }

      await pass();
      expect(server.askedFor("GET")).toHaveLength(2);
      expect(rowNamed(4).textContent).toContain("row4@example.org");
      expect(button("Add 1 person")).toBeDefined();
      expect(button("Choose another file")).toBeDefined();

      const other = [
        "data-tools",
        "import",
        "another-import",
        { hidden: false },
      ];

      const client = getQueryClient();
      client.setQueryData(other, { revision: 7 });
      server.on("GET", async () => await reload.promise);
      const rowReads = server.askedFor("GET rows").length;
      confirm.resolve(refuse("access_refused"));
      await pass();
      expect(server.askedFor("GET")).toHaveLength(3);
      expectCleared(
        /people\.csv|row4@example\.org|Add 1 person|Choose another file/u,
      );
      expect(screen.queryAllByRole("link")).toEqual([]);

      reload.resolve(answer({ ...view, prepared: null, confirm: null }));
      await pass();
      expectCleared();
      expect(
        screen.getByRole("region", { name: COUNTS }).textContent,
      ).toContain("New1");
      expect(screen.queryAllByRole("link")).toEqual([]);
      expect(screen.queryByRole("button", { name: "Add 1 person" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Choose another file" }),
      ).toBeNull();
      expect(server.askedFor("GET rows")).toHaveLength(rowReads);
      expect(client.getQueryData(other)).toEqual({ revision: 7 });

      server.shows(view);
      server.on("GET rows", () => answer(pageOf([plainRow(5, "new")])));
      await readAgain();
      expect(rowNamed(5).textContent).toContain("row5@example.org");
      expect(button("Add 1 person")).toBeDefined();
      expect(server.askedFor("POST confirm")).toHaveLength(1);
    },
  );

  it("restores Review only after retry proves Prepare following a refused Confirm", async () => {
    const next = await refusesConfirm();
    server.on("GET", () => refuse("temporarily_unavailable"));
    await press(button("Add 3 people"));
    expectCleared();
    const reload = Promise.withResolvers<Response>();
    server.on("GET", async () => await reload.promise);
    await press(button("Try again"));
    expectCleared();
    reload.resolve(answer({ ...next, confirm: null }));
    await pass();
    expect(rowNamed(4).textContent).toContain("row4@example.org");
    expect(screen.queryByRole("button", { name: "Add 3 people" })).toBeNull();
    expect(server.askedFor("POST confirm")).toHaveLength(1);
  });

  it("lets a preparer put an excluded row back only after the refused Confirm is rechecked", async () => {
    const next = importWith(
      { new: 2, left_out: 1 },
      { confirm: "Add 2 people" },
    );

    server.shows(next);
    server.on("GET rows", () =>
      answer(pageOf([plainRow(4, "left_out", { excluded: true })])),
    );
    await openReview(server, "?group=left_out");
    expect(button("Put row 4 back")).toBeDefined();
    const reload = Promise.withResolvers<Response>();
    server.on("POST confirm", () => refuse("access_refused"));
    server.on("GET", async () => await reload.promise);
    await press(button("Add 2 people"));
    expect(screen.queryByRole("button", { name: "Put row 4 back" })).toBeNull();
    expectCleared();
    server.shows({ ...next, confirm: null });
    reload.resolve(answer({ ...next, confirm: null }));
    await pass();
    server.on("POST edits", () => {
      server.shows(importWith({ new: 3 }, { revision: 8 }));
      server.on("GET rows", () => answer(pageOf([])));

      return Response.json({ ...saved(), changed: 1 });
    });
    await press(button("Put row 4 back"));
    expect(server.askedFor("POST edits")).toMatchObject([
      {
        sent: {
          action: "restore",
          row: 4,
          planRevision: 2,
          expectedRevision: 7,
        },
      },
    ]);
    expect(server.askedFor("POST confirm")).toHaveLength(1);
  });

  it("purges values on a refused recheck before either follow-up read can answer", async () => {
    await conflict(undefined, currentImport("people.csv"));
    expect(screen.getByText("Chen")).toBeDefined();
    expect(screen.getByRole("gridcell", { name: "Reyes" })).toBeDefined();
    expect(screen.getByText("row4@example.org")).toBeDefined();
    const reload = Promise.withResolvers<Response>();
    const rows = Promise.withResolvers<Response>();
    const before = server.askedFor("GET rows").length;
    server.on("GET rows", async () => await rows.promise);
    await readAgain();
    expect(server.askedFor("GET rows")).toHaveLength(before + 1);
    server.on("GET", async () => await reload.promise);
    server.on("POST plan", () => refuse("access_refused"));
    await press(button("Check the rows again"));
    expectCleared();
    rows.resolve(answer(pageOf([surname(4, "Reyes")])));
    await pass();
    expectCleared();
    reload.resolve(answer(importWith({ needs_fixing: 1 }, { prepared: null })));
    await pass();
    expectCleared();
    expect(screen.getByRole("region", { name: COUNTS })).toBeDefined();
    expect(server.askedFor("POST plan")).toHaveLength(1);
    expect(server.askedFor("POST edits")).toHaveLength(1);
  });

  it("removes cached import data and local edits when a direct import refresh refuses access", async () => {
    await conflict();
    server.on("GET", () => refuse("access_refused"));
    await readAgain();
    expect(screen.queryByText("Chen")).toBeNull();
    expect(
      JSON.stringify(
        getQueryClient().getQueriesData({ queryKey: ["data-tools", "import"] }),
      ),
    ).not.toMatch(/people\.csv|Reyes|Chen/u);
    server.shows(importWith({ needs_fixing: 1 }, { prepared }));
    await press(button("Try again"));
    expect(screen.queryByText("Chen")).toBeNull();
    expect(screen.getByRole("gridcell", { name: "Reyes" })).toBeDefined();
  });

  it("discards a draft when the latest repair is withheld for that cell", async () => {
    await conflict();
    const row = surname(4, "Reyes");
    server.on("GET rows", () => answer(pageOf([surname(4, null)])));
    await readAgain();
    expect(screen.queryByText("Chen")).toBeNull();
    expect(button(PAGE_WORDS.goOn)).toBeDefined();
    server.on("GET rows", () => answer(pageOf([row])));
    await readAgain();
    expect(screen.queryByText("Chen")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save my value" })).toBeNull();
  });

  it("never retries on the same row number of another plan, including a late conflict", async () => {
    const late = Promise.withResolvers<Response>();
    server.shows(importWith({ needs_fixing: 1 }, { prepared }));
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    server.on("POST edits", async () => await late.promise);
    await openReview(server, "?group=needs_fixing");
    await enter();
    server.shows({ ...checking(true), revision: 9, prepared });
    await readAgain();
    server.shows(
      importWith(
        { needs_fixing: 1 },
        {
          revision: 10,
          prepared,
          plan: { revision: 3, rows: 1, updates: 0, new: 0, needsFixing: 1 },
        },
      ),
    );
    server.on("GET rows", () => answer(pageOf([surname(4, "Reyes")])));
    late.resolve(refuse("changed_elsewhere"));
    await pass();
    await press(link(/^Needs fixing/));
    expect(screen.getByRole("gridcell", { name: "Reyes" })).toBeDefined();
    expect(screen.getByText("Chen")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Save my value" })).toBeNull();
    expect(server.askedFor("POST edits")).toHaveLength(1);
    server.on("GET rows", () => answer(pageOf([surname(4, null)])));
    await readAgain();
    expect(screen.queryByText("Chen")).toBeNull();
  });

  it("requires explicit acknowledgement before saving a new mapping over fixes", async () => {
    const { mapping } = PREPARED;

    if (!mapping) {
      throw new Error("missing mapping");
    }

    server.shows(
      importWith(
        { needs_fixing: 1 },
        {
          prepared: { ...PREPARED, mapping: { ...mapping, hasEdits: true } },
        },
      ),
    );
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    await openReview(server, "?group=needs_fixing");
    await press(button(/Columns/));
    await press(screen.getByRole("radio", { name: "Leave out" }));
    await press(
      screen.getByRole("radio", { name: "We don't need it in Asym" }),
    );
    await press(button("Check the rows"));
    expect(server.askedFor("PATCH columns")).toHaveLength(0);
    expect(server.askedFor("POST columns")).toHaveLength(0);

    server.on("PATCH columns", () => {
      server.shows(
        importWith(
          {},
          {
            groups: [],
            plan: null,
            revision: 8,
            prepared: {
              ...PREPARED,
              mapping: {
                ...mapping,
                confirmed: false,
                columns: mapping.columns.map((column) => ({
                  ...column,
                  field: null,
                  reason: "not_needed" as const,
                })),
              },
            },
          },
        ),
      );

      return answer({ importId: ID, revision: 8 });
    });
    await press(
      screen.getByRole("checkbox", {
        name: /Start again from the original file/,
      }),
    );
    expect(server.askedFor("PATCH columns").at(-1)?.sent).toMatchObject({
      expectedRevision: 7,
      resetEdits: true,
      columns: [{ column: 1, field: null, reason: "not_needed" }],
    });
    await press(button("Check the rows"));
    expect(server.askedFor("POST columns").at(-1)?.sent).toMatchObject({
      expectedRevision: 8,
      columns: [{ column: 1, field: null, reason: "not_needed" }],
    });
  });

  it("goes back to the same Review from an unchanged step, and keeps the fixes", async () => {
    const { mapping } = PREPARED;

    if (!mapping) {
      throw new Error("missing mapping");
    }

    server.shows(
      importWith(
        { new: 1 },
        {
          prepared: { ...PREPARED, mapping: { ...mapping, hasEdits: true } },
        },
      ),
    );
    server.on("POST columns", () => answer({ importId: ID, revision: 7 }));
    await openReview(server);
    await press(button(/Columns/));
    await press(button("Check the rows"));

    expect(server.askedFor("POST columns")).toHaveLength(1);
    expect(server.askedFor("POST columns")[0]?.sent).not.toHaveProperty(
      "resetEdits",
    );
    expect(server.askedFor("PATCH columns")).toHaveLength(0);
    expect(server.askedFor("POST plan")).toHaveLength(0);
    expect(
      screen.getByRole("heading", { name: "Review and import" }),
    ).toBeDefined();
  });

  it("offers every matched column in Find and replace, also one with no problem on this page", async () => {
    const [surnameColumn] = prepared.mapping.columns;

    if (surnameColumn === undefined) {
      throw new Error("The fixture has no column.");
    }

    const column = (number: number, key: string, more = {}) => ({
      ...surnameColumn,
      column: number,
      header: key,
      proposed: key,
      field: key,
      ...more,
    });

    server.shows({
      ...importWith({ needs_fixing: 2 }),
      prepared: {
        ...prepared,
        fields: [
          field("last_name", "Last name"),
          field("email", "Email"),
          field("note", "Note"),
        ],
        mapping: {
          ...prepared.mapping,
          columns: [
            column(2, "last_name"),
            column(3, "email"),
            column(4, "note", {
              doubt: {
                happened: "This looks like a card.",
                nextStep: "Check it.",
              },
            }),
            column(5, "employer"),
          ],
        },
      },
    });
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    await openReview(server, "?group=needs_fixing");

    const picker = screen.getByRole("combobox", { name: "Column" });
    expect(picker.textContent).toContain("Last name");
    await press(picker);
    expect(
      screen.getAllByRole("option").map(({ textContent }) => textContent),
    ).toEqual([
      expect.stringContaining("Last name"),
      expect.stringContaining("Email"),
    ]);
  });

  it("offers no Undo for a replay that another save has superseded", async () => {
    const view = importWith({ needs_fixing: 1, new: 2 });
    server.shows(view);
    server.on("GET rows", () => answer(pageOf([surname(4, "Old")])));
    server.on("POST edits", () => {
      server.shows({ ...view, revision: 9 });

      return Response.json({
        ...saved(),
        revision: 9,
        operationRevision: 8,
        changed: 1,
      });
    });
    await openReview(server, "?group=needs_fixing");
    await enter();
    expect(
      screen.queryByRole("button", { name: "Take back the last fix" }),
    ).toBeNull();
  });

  it("keeps next steps and safe file context for each row, with no editor for shifted cells", async () => {
    server.shows(importWith({ needs_fixing: 3 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          surname(4, ""),
          surname(5, ""),
          plainRow(6, "needs_fixing", {
            cells: [],
            repairs: [
              {
                column: 2,
                label: "Last name",
                code: "shifted_row",
                value: null,
              },
            ],
            problems: [
              {
                label: "Last name",
                happened: "A row moved.",
                nextStep: "Take Account out of your file.",
              },
            ],
          }),
        ]),
      ),
    );
    await openReview(server, "?group=needs_fixing");
    const grid = within(screen.getByRole("grid", { name: "Problem cells" }));

    expect(grid.getByText("Take Account out of your file.")).toBeDefined();
    expect(grid.getAllByText("Enter the person's last name.")).toHaveLength(2);
    expect(screen.getAllByText("Take Account out of your file.")).toHaveLength(
      2,
    );
    expect(screen.getAllByText("Enter the person's last name.")).toHaveLength(
      4,
    );

    for (const row of [4, 5]) {
      const details = screen.getByText(`Row ${row} details`);
      await press(details);
      expect(screen.getByText(`row${row}@example.org`)).toBeDefined();
    }

    expect(
      screen.queryByRole("textbox", { name: "Last name, row 6" }),
    ).toBeNull();
  });
});

describe("#2569 one address in a file", () => {
  const keep = "This person keeps the address";
  const change = "Give the address to this person";

  const shared = {
    state: "open" as const,
    summary: "Rows 2 and 3 have the same email address.",
    seen: 7,
    ownGroup: "new" as const,
    firstRows: [2, 3],
    holderRow: null,
    yours: false,
    action: keep,
    explain: "The other people come in without it.",
  };

  const showOpen = (ownGroup: "new" | "kept" = "new") => {
    server.shows(importWith({ needs_decision: 3 }));
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(2, "needs_decision", {
            sharedAddress: { ...shared, ownGroup },
          }),
          plainRow(3, "needs_decision", { sharedAddress: shared }),
          waitingRow(4),
        ]),
      ),
    );
  };

  it("waits for the saved choice and moves past both rows", async () => {
    showOpen();
    const pending = Promise.withResolvers<Response>();
    server.on("POST decisions", async () => await pending.promise);
    await openReview(server, "?group=needs_decision");
    const choose = choiceIn(2, keep);
    await press(choose);
    expect(server.askedFor("POST decisions")).toMatchObject([
      { sent: { row: 2, planRevision: 2, keepsAddress: true, seenAddress: 7 } },
    ]);
    expect(choose.getAttribute("aria-busy")).toBe("true");
    expect(choiceIn(3, keep).getAttribute("aria-disabled")).toBe("true");
    server.on("GET rows", () => answer(pageOf([waitingRow(4)])));
    server.shows(importWith({ needs_decision: 1, new: 2 }, { revision: 8 }));
    pending.resolve(answer(decided()));
    await pass(1000);
    expect(screen.queryByRole("heading", { name: "Row 3" })).toBeNull();
    expect(rowNamed(4).contains(document.activeElement)).toBe(true);
    expect(server.spoken).toContain("Row 2 keeps the email address.");
  });

  it.each(["new", "kept"] as const)(
    "shows a colleague's choice on a stale %s card and lets staff change it",
    async (group) => {
      showOpen(group);
      await openReview(server, "?group=needs_decision");
      const taken = "Comes in without the email address. Row 3 keeps it.";
      server.on("POST decisions", () => {
        server.shows(
          importWith({ new: 2, needs_decision: 1 }, { revision: 8 }),
        );
        server.on("GET rows", ({ query }) =>
          answer(
            pageOf(
              query.group === group
                ? [
                    plainRow(2, group, {
                      sharedAddress: {
                        ...shared,
                        seen: 8,
                        summary: taken,
                        state: "shares",
                        holderRow: 3,
                        action: change,
                      },
                    }),
                  ]
                : [waitingRow(4)],
            ),
          ),
        );

        return refuse("changed_elsewhere");
      });
      await press(choiceIn(2, keep));
      await pass(1000);
      expect(
        screen.getByText(/Somebody changed this in the meantime/),
      ).toBeDefined();
      expect(rowNamed(2).textContent).toContain(taken);
      expect(rowNamed(2).contains(document.activeElement)).toBe(true);
      server.on("POST decisions", () => answer(decided({ revision: 9 })));
      await press(choiceIn(2, change));
      expect(server.askedFor("POST decisions").at(-1)?.sent).toMatchObject({
        row: 2,
        keepsAddress: true,
        seenAddress: 8,
      });
    },
  );

  it("shows a related row and searches for its number", async () => {
    server.shows(importWith({ new: 2 }));
    server.on("GET rows", () =>
      answer(
        pageOf(
          [
            plainRow(3, "new", {
              related: {
                row: 2,
                relation: "same_person",
                summary:
                  "Same email address and first name as row 2. Asym adds this person once.",
              },
            }),
          ],
          {
            related: {
              label: "1 row goes with another row of this file.",
              action: "Show these rows",
            },
          },
        ),
      ),
    );
    await openReview(server, "?group=new");
    await press(link("Show these rows"));
    expect(server.askedFor("GET rows").at(-1)?.query.reason).toBe("related");
    await press(within(rowNamed(3)).getByRole("link", { name: "Row 2" }));
    await pass(1000);
    expect(server.askedFor("GET rows").at(-1)?.search).toBe(
      encodeURIComponent("#2"),
    );
  });

  it.each([true, false])(
    "gives no action when only the text is supplied, hidden %s",
    async (hidden) => {
      server.shows(importWith({ new: 1 }, { hidden }));

      const summary =
        "This row shares an address with other rows. Ask a person who may edit Email.";

      server.on("GET rows", () =>
        answer(
          pageOf(
            [
              plainRow(2, "new", {
                sharedAddress: {
                  ...shared,
                  state: "shares",
                  summary,
                  action: undefined,
                  explain: undefined,
                },
              }),
            ],
            { hidden },
          ),
        ),
      );
      await openReview(server, "?group=new");
      expect(rowNamed(2).textContent).toContain(summary);
      expect(screen.queryByRole("button", { name: keep })).toBeNull();
    },
  );
});
