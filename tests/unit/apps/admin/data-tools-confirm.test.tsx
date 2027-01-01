// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  COLUMN_WORDS,
  MODE_NOTES,
  REPLACE_WORDS,
  REVIEW_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  answer,
  button,
  checking,
  choiceIn,
  importWith,
  openReview,
  pageOf,
  pass,
  plainRow,
  PREPARED,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
  SEARCH,
  waiting,
  waitingRow,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const CHANGED = "What changed since the last check";

const NEW_CHECK =
  "This import hasn't started. Your rows need a new check first.";

const ENDS =
  "Your access to start imports ends on 30 June 2027, 5:00 PM Indochina Time.";

const LATEST =
  "This page now shows the latest version. Look at it before you go on.";

const STARTED = "This import is confirmed.";

const REFRESH = "Refresh the page to see the latest version.";

const reviewHeading = () =>
  screen.getByRole("heading", { name: "Review and import" });

const ready = (changes: Parameters<typeof importWith>[1] = {}) =>
  importWith({ new: 2 }, { confirm: "Add 2 people", ...changes });

const STARTED_VIEW = {
  confirmed: true,
  confirm: null,
  status: { code: "importing", label: "Importing" },
} as const;

type ClearView = NonNullable<
  NonNullable<ImportAnswer["columnModes"]>[number]["clear"]
>;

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

describe("#2571 pressing Confirm", () => {
  it("clears the lost reply once a refresh shows the import is confirmed", async () => {
    const message =
      "We didn't get an answer. Try again: nothing happens twice.";

    server.shows(ready());
    server.on("POST confirm", () => {
      throw new Error("offline");
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(10_000);

    expect(screen.getByText(message)).toBeDefined();
    server.shows(ready({ ...STARTED_VIEW, revision: 8 }));
    await readAgain();

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.queryByText(message)).toBeNull();
    expect(server.askedFor("POST confirm")).toHaveLength(4);
  });

  it("shows the running import and the fields a colleague left out after a different Confirm", async () => {
    const happened =
      "Not written: Email. The person who confirmed this import can't edit it.";

    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(
        ready({
          ...STARTED_VIEW,
          revision: 8,
          notWritten: [{ field: "email", happened }],
        }),
      );

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.getByText(happened)).toBeDefined();
    expect(screen.getByText(LATEST)).toBeDefined();
  });

  it("sends the revision that the page shows", async () => {
    server.shows(ready());
    server.on("POST confirm", () => answer({ ...saved(), started: true }));
    await openReview(server);
    server.shows(ready({ confirm: "Add 5 people", revision: 9 }));
    await readAgain();
    await press(button("Add 5 people"));

    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { planRevision: 2, expectedRevision: 9 } },
    ]);
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });

  it("reads the import again when something changed, and asks anew with what it then shows", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(ready({ confirm: "Add 1 person", revision: 8 }));

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.queryByRole("button", { name: "Add 2 people" })).toBeNull();
    expect(document.activeElement).toBe(button("Add 1 person"));
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(screen.queryByText(REFRESH)).toBeNull();
    server.on("POST confirm", () => answer({ ...saved(9), started: true }));
    await press(button("Add 1 person"));

    const [first, second] = server.askedFor("POST confirm");

    expect([first?.sent, second?.sent]).toMatchObject([
      { expectedRevision: 7 },
      { expectedRevision: 8 },
    ]);
    expect(first?.sent.operationId).not.toBe(second?.sent.operationId);
  });

  it("says that a new check comes first, shows it, and then the new review", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows({ ...checking(true), revision: 8 });

      return answer({ ...saved(8), started: false });
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.getByText(NEW_CHECK, { selector: "p" })).toBeDefined();
    expect(
      screen.getByText("We're checking your rows. You can leave this page."),
    ).toBeDefined();
    expect(server.spoken).toContain(NEW_CHECK);
    expect(document.activeElement).toBe(reviewHeading());

    server.shows(
      ready({
        revision: 9,
        plan: { revision: 3, rows: 2, new: 2, updates: 0, needsFixing: 0 },
      }),
    );
    await pass(5000);

    expect(button("Add 2 people")).toBeDefined();
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });

  it("still says so when the page can't be read again", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer({ ...saved(8), started: false });
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(10_000);

    expect(screen.getByText(NEW_CHECK, { selector: "p" })).toBeDefined();
    expect(
      screen.getByText("We can't refresh this import right now."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.queryByText(STARTED, { selector: "p" })).toBeNull();
  });

  it("says that the import is confirmed when the page can't be read again, and offers it once", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer({ ...saved(8), started: true });
    });
    await openReview(server);
    const confirm = button("Add 2 people");
    confirm.focus();
    await press(confirm);
    await pass(10_000);

    expect(screen.getByText(STARTED, { selector: "p" })).toBeDefined();
    expect(server.spoken).toContain(STARTED);
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(
      screen.queryByText("You don't have permission to start this import."),
    ).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());

    await press(button("Choose another file"));
    await press(button(/Review and import/));

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(screen.getByText(STARTED, { selector: "p" })).toBeDefined();
  });

  it("offers no new check to a person who may only start imports", async () => {
    server.shows(ready({ prepared: null }));
    server.on("POST confirm", () => refuse("check_out_of_date"));
    await openReview(server);
    await press(button("Add 2 people"));

    expect(
      screen.getByText(
        "Ask a person who prepares imports to check the rows again.",
      ),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Check the rows again" }),
    ).toBeNull();
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });
});

describe("#2571 when the page behind a press changed", () => {
  it.each([
    [
      "a colleague left out the last new row",
      "changed_elsewhere",
      importWith({ left_out: 2 }, { revision: 8 }),
      "This file has no rows to add.",
    ],
    [
      "the person may no longer start imports",
      "access_refused",
      ready({ confirm: null, revision: 8 }),
      "You don't have permission to start this import.",
    ],
  ] as const)(
    "keeps the focus in the review when the button goes away because %s",
    async (_why, code, next, says) => {
      server.shows(ready());
      server.on("POST confirm", () => {
        server.shows(next);

        return refuse(code);
      });
      await openReview(server);
      const confirm = button("Add 2 people");
      confirm.focus();
      expect(document.activeElement).toBe(confirm);
      await press(confirm);

      expect(screen.getByText(says)).toBeDefined();
      expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
      expect(document.activeElement).toBe(reviewHeading());
    },
  );

  it("keeps the answer to a press when a colleague has begun a new check", async () => {
    server.shows(ready({ prepared: null }));
    server.on("POST confirm", () => {
      server.shows({ ...checking(true), revision: 8, prepared: null });

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(
      screen.getByText("Someone in your ministry is preparing this import."),
    ).toBeDefined();
    expect(screen.getByText(LATEST)).toBeDefined();
    expect(document.activeElement).toBe(reviewHeading());
    expect(screen.queryByText("First confirm your columns.")).toBeNull();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
  });

  it.each([
    ["Try again", { confirm: null, confirmUnchecked: true }, { confirm: null }],
    ["Choose another file", {}, { prepared: null }],
  ] as const)(
    "keeps the focus in the review when %s goes away",
    async (name, before, after) => {
      server.shows(ready(before));
      await openReview(server);
      const control = button(name);
      control.focus();
      server.shows(ready(after));

      if (name === "Try again") {
        fireEvent.click(control);
        await pass();
      } else {
        await readAgain();
      }

      expect(screen.queryByRole("button", { name })).toBeNull();
      expect(document.activeElement).toBe(reviewHeading());
    },
  );

  const refusedAndNotRead = async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(10_000);
  };

  it("moves the focus to the step when the page could be read again", async () => {
    await refusedAndNotRead();
    server.shows(ready({ revision: 8 }));
    await press(button("Try again"));

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("leaves the focus on Try again while the page can't be read", async () => {
    await refusedAndNotRead();
    await press(button("Try again"));
    await pass(10_000);

    expect(document.activeElement).toBe(button("Try again"));
  });

  it("takes no focus from a person who types elsewhere when the import starts", async () => {
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);

    try {
      server.shows(ready());
      server.on("POST confirm", async () => {
        await new Promise((resolve) => {
          setTimeout(resolve, 2000);
        });
        server.shows(ready({ ...STARTED_VIEW, revision: 8 }));

        return answer({ ...saved(8), started: true });
      });
      await openReview(server);
      await press(button("Add 2 people"));
      elsewhere.focus();
      await pass(5000);

      expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it("moves the focus to the results when the import starts", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(ready({ ...STARTED_VIEW, revision: 8 }));

      return answer({ ...saved(8), started: true });
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("shows that a confirmed import waits, and never offers Confirm again", async () => {
    const notice = "Waiting to start, after another import.";
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(
        ready({
          confirmed: true,
          confirm: null,
          revision: 8,
          status: { code: "waiting_to_start", label: "Waiting to start" },
          notice,
        }),
      );

      return answer({ ...saved(8), started: true });
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(1500);

    expect(screen.getByText(notice)).toBeDefined();
    expect(
      screen.getAllByText("This import is confirmed.").length,
    ).toBeGreaterThan(0);
    expect(document.body.textContent).not.toContain("need a new check");
    expect(server.spoken).toContain("Waiting to start. 0 of 2 rows finished.");
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  it("takes no focus from a person who searches the rows when Confirm goes away", async () => {
    server.shows(ready());
    server.on("GET rows", () =>
      answer(pageOf([plainRow(2, "new"), plainRow(3, "new")])),
    );
    await openReview(server, "?group=new");
    const field = screen.getByRole("textbox", { name: SEARCH });
    field.focus();
    server.shows(ready({ confirm: null }));
    await readAgain();

    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it("says nothing about a refused press on another step", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.shows(ready({ revision: 8 }));

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.getByText(LATEST)).toBeDefined();
    await press(button("Choose another file"));

    expect(
      screen.getByRole("heading", { name: "Choose your file" }),
    ).toBeDefined();
    expect(screen.queryByText(LATEST)).toBeNull();
  });

  describe("a decision that came too late", () => {
    const openDecisions = async (rowsFail: boolean) => {
      waiting(server, waitingRow(5), waitingRow(9));
      server.on("POST decisions", () => {
        server.shows(
          importWith({ needs_decision: 2, new: 2 }, { revision: 8 }),
        );

        if (rowsFail) {
          server.on("GET rows", () => refuse("temporarily_unavailable"));
        }

        return refuse("changed_elsewhere");
      });
      await openReview(server, "?group=needs_decision");
      await press(choiceIn(5, "Leave out"));
      await pass(20_000);
    };

    it("says that the rows are the latest ones", async () => {
      await openDecisions(false);

      expect(screen.getByText(LATEST)).toBeDefined();
      expect(screen.queryByText(REFRESH)).toBeNull();
    });

    it("asks to refresh the page when the rows couldn't be read again", async () => {
      await openDecisions(true);

      expect(screen.getByText(REFRESH)).toBeDefined();
      expect(screen.queryByText(LATEST)).toBeNull();
    });

    it("no longer shows the refusal of Confirm after a decision", async () => {
      waiting(server, waitingRow(5), waitingRow(9));
      server.shows(
        importWith({ needs_decision: 2, new: 2 }, { confirm: "Add 2 people" }),
      );
      server.on("POST confirm", () => refuse("other_import_running"));
      await openReview(server, "?group=needs_decision");
      await press(button("Add 2 people"));
      const { reason } = OUTCOMES.other_import_running;

      expect(screen.getByText(reason)).toBeDefined();
      await press(choiceIn(5, "Leave out"));

      expect(server.askedFor("POST decisions")).toHaveLength(1);
      expect(screen.queryByText(reason)).toBeNull();
    });
  });

  it("asks to refresh the page only when the import couldn't be read again", async () => {
    server.shows(ready());
    server.on("POST confirm", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return refuse("changed_elsewhere");
    });
    await openReview(server);
    await press(button("Add 2 people"));
    await pass(10_000);

    expect(screen.getByText(REFRESH)).toBeDefined();
    expect(screen.queryByText(LATEST)).toBeNull();
  });

  const columnsToConfirm = (revision: number) =>
    importWith(
      {},
      {
        status: { code: "draft", label: "Draft" },
        groups: [],
        plan: null,
        revision,
        prepared: {
          ...PREPARED,
          mapping: PREPARED.mapping && {
            ...PREPARED.mapping,
            confirmed: false,
            columns: PREPARED.mapping.columns.map((column) => ({
              ...column,
              field: null,
            })),
          },
        },
      },
    );

  const rowToChoose = (revision: number) =>
    importWith(
      {},
      {
        status: { code: "draft", label: "Draft" },
        groups: [],
        plan: null,
        revision,
        prepared: { ...PREPARED, mapping: null },
      },
    );

  it.each([
    ["columns", columnsToConfirm, "PATCH columns", "Use as Email"],
    ["file", rowToChoose, "PATCH header-row", /^Row 1/],
  ] as const)(
    "keeps a choice that came too late on the %s step, and saves it when asked",
    async (_step, view, address, choice) => {
      server.on("GET file", () =>
        Response.json({
          separator: ",",
          rows: [{ row: 1, cells: ["Email"], count: 1 }],
        }),
      );
      server.shows(view(7));
      server.on(address, () => {
        server.shows(view(8));

        return refuse("changed_elsewhere");
      });
      await openReview(server);
      fireEvent.click(screen.getByRole("radio", { name: choice }));
      await pass();

      expect(server.askedFor(address)).toHaveLength(1);
      expect(screen.getByText(COLUMN_WORDS.notSavedNextStep)).toBeDefined();
      expect(screen.queryByText(REFRESH)).toBeNull();
      expect(
        screen
          .getByRole("radio", { name: choice })
          .getAttribute("aria-checked"),
      ).toBe("true");

      server.on(address, () => answer(saved(9)));
      await press(button(COLUMN_WORDS.saveMine));

      expect(
        server.askedFor(address).map(({ sent }) => sent.expectedRevision),
      ).toEqual([7, 8]);
      expect(screen.queryByText(COLUMN_WORDS.notSavedNextStep)).toBeNull();
    },
  );

  const newCheckFor = (revision: number) => {
    server.on("POST confirm", () => {
      server.shows({ ...checking(true), revision });

      return answer({ ...saved(revision), started: false });
    });
  };

  const checkedAgain = async (revision: number, plan: number) => {
    server.shows(
      ready({
        revision,
        plan: { revision: plan, rows: 2, new: 2, updates: 0, needsFixing: 0 },
      }),
    );
    await pass(5000);
  };

  it("announces each new check, also the second one in a visit", async () => {
    server.shows(ready());
    await openReview(server);

    for (const [revision, plan] of [
      [8, 3],
      [10, 4],
    ] as const) {
      newCheckFor(revision);
      await press(button("Add 2 people"));
      await pass(3000);
      await checkedAgain(revision + 1, plan);
      await pass(3000);
    }

    expect(server.spoken.filter((text) => text === NEW_CHECK)).toHaveLength(2);
  });

  it("says nothing about a press of mine when a colleague checks the rows later", async () => {
    server.shows(ready());
    newCheckFor(8);
    await openReview(server);
    await press(button("Add 2 people"));

    expect(screen.getByText(NEW_CHECK, { selector: "p" })).toBeDefined();
    await checkedAgain(9, 3);
    server.shows({ ...checking(true), revision: 10 });
    await readAgain();

    expect(
      screen.getByText("We're checking your rows. You can leave this page."),
    ).toBeDefined();
    expect(screen.queryByText(NEW_CHECK, { selector: "p" })).toBeNull();
  });
});

describe("#2571 what the review adds", () => {
  it("says that the permission couldn't be checked, and asks again", async () => {
    server.shows(ready({ confirm: null, confirmUnchecked: true }));
    await openReview(server);

    expect(
      screen.getByText("We couldn't check if you may start this import."),
    ).toBeDefined();
    expect(
      screen.queryByText("You don't have permission to start this import."),
    ).toBeNull();

    server.shows(ready());
    await press(button("Try again"));

    expect(button("Add 2 people")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });

  it("says to a person who may only prepare which permission is missing, with no Confirm", async () => {
    server.shows(ready({ confirm: null }));
    await openReview(server);

    expect(
      screen.getByText("You don't have permission to start this import."),
    ).toBeDefined();
    expect(
      screen.getByText("Ask a person who may start imports."),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();
  });

  it("lists the groups that a new check changed", async () => {
    server.shows(
      ready({
        whatChanged: [
          { group: "new", label: "New", before: 1980, now: 1975 },
          { group: "kept", label: "Kept", before: 0, now: 5 },
        ],
      }),
    );
    await openReview(server);

    const list = screen.getByRole("list", { name: CHANGED });

    expect(
      within(list)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["New: 1,980 before, 1,975 now", "Kept: 0 before, 5 now"]);

    server.shows(ready({ whatChanged: null }));
    await readAgain();

    expect(screen.queryByText(CHANGED)).toBeNull();
    expect(screen.queryByRole("list", { name: CHANGED })).toBeNull();
  });

  it("lists the replaced columns whose number a new check changed, also when no group did", async () => {
    const employer = {
      column: 2,
      label: "Existing values that will change in Employer",
      before: 1,
      now: 3,
    };

    const listed = () =>
      within(screen.getByRole("list", { name: CHANGED }))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent);

    server.shows(ready({ whatChanged: null, valuesChanged: [employer] }));
    await openReview(server);

    expect(listed()).toEqual([
      "Existing values that will change in Employer: 1 before, 3 now",
    ]);

    server.shows(
      ready({
        whatChanged: [{ group: "new", label: "New", before: 2, now: 1 }],
        valuesChanged: [employer],
      }),
    );
    await readAgain();

    expect(listed()).toEqual([
      "New: 2 before, 1 now",
      "Existing values that will change in Employer: 1 before, 3 now",
    ]);
  });

  it("says when a person's access ends, before the button", async () => {
    server.shows(ready({ accessEnds: ENDS }));
    await openReview(server);

    const said = screen.getByText(ENDS);
    const confirm = button("Add 2 people");

    expect(
      said.compareDocumentPosition(confirm) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add 2 people", description: ENDS }),
    ).toBe(confirm);

    server.shows(ready({ accessEnds: null }));
    await readAgain();

    expect(screen.queryByText(ENDS)).toBeNull();
    expect(button("Add 2 people")).toBe(confirm);
    expect(
      screen.queryByRole("button", { name: "Add 2 people", description: /\S/ }),
    ).toBeNull();
  });
});

describe("#2575 Confirm of an import that replaces values", () => {
  const TOTAL = "Update 1 person: 1,200 existing values will change";

  const warns = ({ className }: HTMLElement) =>
    /\bbg-warning\b/.test(className);

  it("names the total on a warning button, and starts once on a double press", async () => {
    server.shows(ready({ confirm: TOTAL, confirmWarns: true }));
    server.on("POST confirm", async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
      server.shows(ready({ ...STARTED_VIEW, revision: 8 }));

      return answer({ ...saved(8), started: true });
    });
    await openReview(server);
    const confirm = button(TOTAL);

    expect(warns(confirm)).toBe(true);
    await press(confirm);
    expect(button(REVIEW_WORDS.starting)).toBe(confirm);
    await press(confirm);
    await pass(2000);

    expect(server.askedFor("POST confirm")).toMatchObject([
      { sent: { planRevision: 2, expectedRevision: 7 } },
    ]);
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
  });

  it.each([
    ["no column is on Replace", { confirmWarns: false }],
    ["the answer comes from the release before", {}],
  ])("keeps the plain button when %s", async (_why, changes) => {
    server.shows(ready(changes));
    await openReview(server);

    expect(warns(button("Add 2 people"))).toBe(false);
  });

  it("doesn't say that the import starts while a choice for a column is saved", async () => {
    server.shows(
      ready({
        columnModes: [
          {
            column: 2,
            header: "Company",
            label: "Employer",
            mode: "fill_empty",
            modes: ["fill_empty", "replace", "ignore"],
            mayChoose: true,
            changes: null,
            note: null,
          },
        ],
      }),
    );
    server.on("POST mode", async () => await new Promise<Response>(() => {}));
    await openReview(server);
    await press(screen.getByRole("radio", { name: "Replace" }));

    expect(button("Add 2 people").getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.queryByRole("button", { name: REVIEW_WORDS.starting }),
    ).toBeNull();
  });

  it("says once whom to ask when the right ended before the press", async () => {
    server.shows(ready({ confirm: TOTAL, confirmWarns: true }));
    server.on("POST confirm", () => {
      server.shows(
        ready({
          confirm: null,
          confirmWarns: false,
          cannotConfirm: {
            happened: REPLACE_WORDS.notHeld,
            nextStep: REPLACE_WORDS.chooseOrAsk,
          },
          columnModes: [
            {
              column: 2,
              header: "Company",
              label: "Employer",
              mode: "replace",
              modes: ["fill_empty", "ignore"],
              mayChoose: true,
              changes: null,
              note: MODE_NOTES.replace_not_yours,
            },
          ],
        }),
      );

      return refuse("replace_not_held");
    });
    await openReview(server);
    const confirm = button(TOTAL);
    confirm.focus();
    await press(confirm);

    expect(screen.getAllByText(OUTCOMES.replace_not_held.reason)).toHaveLength(
      1,
    );
    expect(screen.getByText(REPLACE_WORDS.chooseOrAsk)).toBeDefined();
    expect(screen.queryByRole("button", { name: TOTAL })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });
});

describe("#2575 Confirm of an import that clears values", () => {
  const START = "Update 2 people: 2 stored values will be cleared";

  const clearing = (clear: Partial<ClearView> = {}): Partial<ImportAnswer> => ({
    columnModes: [
      {
        column: 2,
        header: "Company",
        label: "Employer",
        mode: "fill_empty",
        modes: [],
        mayChoose: false,
        changes: null,
        note: null,
        clear: {
          isOn: true,
          isConfirmed: false,
          values: 2,
          since: 7,
          words: "2 stored values will be cleared.",
          note: null,
          may: ["confirm", "take_back"],
          ...clear,
        },
      },
    ],
  });

  const NOT_CONFIRMED = {
    confirm: null,
    cannotConfirm: {
      happened: CLEAR_WORDS.notConfirmed,
      nextStep: CLEAR_WORDS.confirmIt,
    },
  };

  it("says that the Clear comes first, and offers the start once it is confirmed", async () => {
    server.shows(ready({ ...NOT_CONFIRMED, ...clearing() }));
    server.on("POST clear", () => {
      server.shows(
        ready({
          revision: 8,
          confirm: START,
          confirmWarns: false,
          ...clearing({
            isConfirmed: true,
            note: CLEAR_NOTES.confirmed,
            may: ["take_back"],
          }),
        }),
      );

      return answer(saved(8));
    });
    await openReview(server);

    expect(screen.getByText(CLEAR_WORDS.notConfirmed)).toBeDefined();
    expect(screen.getByText(CLEAR_WORDS.confirmIt)).toBeDefined();
    expect(screen.queryByRole("button", { name: START })).toBeNull();

    await press(button(/^Clear 2 stored values/));
    await press(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Clear 2 stored values",
      }),
    );
    await pass(1000);

    expect(screen.queryByText(CLEAR_WORDS.notConfirmed)).toBeNull();
    expect(button(START).className).not.toContain("bg-warning");
  });

  it("shows what is missing when the number changed before the press", async () => {
    server.shows(
      ready({ confirm: START, ...clearing({ may: ["take_back"] }) }),
    );
    server.on("POST confirm", () => {
      server.shows(
        ready({
          ...NOT_CONFIRMED,
          ...clearing({
            values: 3,
            words: "3 stored values will be cleared.",
            note: CLEAR_NOTES.changed,
          }),
        }),
      );

      return refuse("clear_not_confirmed");
    });
    await openReview(server);
    await press(button(START));

    expect(screen.getByText(OUTCOMES.clear_not_confirmed.reason)).toBeDefined();
    expect(screen.getByText(CLEAR_NOTES.changed)).toBeDefined();
    expect(button(/^Clear 3 stored values/)).toBeDefined();
    expect(screen.queryByRole("button", { name: START })).toBeNull();
    expect(document.activeElement).toBe(reviewHeading());
  });
});
