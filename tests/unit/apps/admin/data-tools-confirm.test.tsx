// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  answer,
  button,
  checking,
  importWith,
  openReview,
  pass,
  PREPARED,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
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

const REFRESH = "Refresh the page to see the latest version.";

const reviewHeading = () =>
  screen.getByRole("heading", { name: "Review and import" });

const ready = (changes: Parameters<typeof importWith>[1] = {}) =>
  importWith({ new: 2 }, { confirm: "Add 2 people", ...changes });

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
        plan: { revision: 3, rows: 2, new: 2, needsFixing: 0 },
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
    [
      "columns",
      columnsToConfirm,
      "POST columns",
      "Use as Email",
      "Check the rows",
    ],
    ["file", rowToChoose, "POST header-row", /^Row 1/, "Use this row"],
  ] as const)(
    "says on the %s step that it already shows the latest version",
    async (_step, view, address, choice, name) => {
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
      await press(button(name));

      expect(server.askedFor(address)).toHaveLength(1);
      expect(screen.getByText(LATEST)).toBeDefined();
      expect(screen.queryByText(REFRESH)).toBeNull();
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
        plan: { revision: plan, rows: 2, new: 2, needsFixing: 0 },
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
