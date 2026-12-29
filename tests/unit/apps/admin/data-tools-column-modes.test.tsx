// @vitest-environment jsdom

import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  MODE_NOTES,
  MODE_WORDS,
  REVIEW_WORDS,
  STEP_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  answer,
  button,
  importWith,
  openReview,
  pass,
  press,
  refuse,
  reviewServer,
  saved,
} from "./review-page-fixture";
import type { ReviewServer } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Columns = NonNullable<ImportAnswer["columnModes"]>;

const column = (
  number: number,
  header: string | null,
  label: string,
  changes: Partial<Columns[number]> = {},
): Columns[number] => ({
  column: number,
  header,
  label,
  mode: "fill_empty",
  mayChoose: true,
  note: null,
  ...changes,
});

const COLUMNS = [
  column(1, "Name", "First name", {
    mayChoose: false,
    note: MODE_NOTES.required,
  }),
  column(2, "Company", "Employer"),
  column(3, "Mobile", "Phone"),
];

const ignoring = (...numbers: readonly number[]) =>
  COLUMNS.map((each) =>
    numbers.includes(each.column) ? { ...each, mode: "ignore" as const } : each,
  );

const changed = (revision: number, ...numbers: readonly number[]) => {
  const view = importWith(
    { new: 1 },
    { revision, columnModes: ignoring(...numbers) },
  );

  return {
    ...view,
    plan: view.plan && { ...view.plan, needsCheck: true },
  };
};

let server: ReviewServer;

const section = () => screen.getByRole("region", { name: MODE_WORDS.heading });

const group = (name: string) =>
  within(section()).getByRole("radiogroup", { name });

const radio = (name: string, mode: string) =>
  within(group(name)).getByRole("radio", { name: mode });

const chosenIn = (name: string) =>
  ["Fill empty only", "Ignore"].filter(
    (mode) => radio(name, mode).getAttribute("aria-checked") === "true",
  );

const choose = async (name: string, mode: string) => {
  act(() => {
    radio(name, mode).focus();
  });
  await press(radio(name, mode));
};

const COMPANY = "Company Use as Employer";
const MOBILE = "Mobile Use as Phone";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  server = reviewServer();
  server.shows(
    importWith({ new: 1 }, { confirm: "Add 1 person", columnModes: COLUMNS }),
  );
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  server.observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#2575 what an import does with each column, on the Review step", () => {
  it("starts every column on Fill empty only, and says which one is always used", async () => {
    await openReview(server);

    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(chosenIn(MOBILE)).toEqual(["Fill empty only"]);
    expect(within(section()).getAllByRole("radiogroup")).toHaveLength(2);
    expect(section().textContent).toContain(
      `NameUse as First nameFill empty only${MODE_NOTES.required}`,
    );
    expect(section().compareDocumentPosition(button("Add 1 person"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("saves a choice at once, keeps the focus, and asks for a new check instead of Confirm", async () => {
    server.on("POST mode", () => {
      server.shows(changed(8, 2));

      return answer(saved(8));
    });
    await openReview(server);
    await choose(COMPANY, "Ignore");

    expect(server.askedFor("POST mode")).toMatchObject([
      {
        sent: {
          expectedRevision: 7,
          planRevision: 2,
          column: 2,
          mode: "ignore",
        },
      },
    ]);
    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(document.activeElement).toBe(radio(COMPANY, "Ignore"));
    expect(server.spoken).toContain(MODE_WORDS.saved);
    expect(screen.queryByRole("button", { name: "Add 1 person" })).toBeNull();
    expect(screen.getByText(REVIEW_WORDS.checkFirst)).toBeDefined();
    expect(screen.queryByText(REVIEW_WORDS.noRun)).toBeNull();
    expect(button(REVIEW_WORDS.checkAgain)).toBeDefined();
  });

  it("stays on Review with the focus while a choice is saved, also right after Columns", async () => {
    const reads: (() => void)[] = [];

    const atReview = importWith(
      { new: 1 },
      { revision: 9, confirm: "Add 1 person", columnModes: COLUMNS },
    );

    server.on("POST columns", () => answer(saved(8)));
    server.on("POST plan", () => {
      server.shows(atReview);

      return answer(saved(9));
    });
    server.on("POST mode", () => {
      server.on(
        "GET",
        async () =>
          await new Promise<Response>((resolve) => {
            reads.push(() => {
              resolve(answer(changed(10, 2)));
            });
          }),
      );

      return answer(saved(10));
    });
    await openReview(server);
    await press(button(/^Columns/));
    await press(button("Check the rows"));
    await choose(COMPANY, "Ignore");

    expect(reads).toHaveLength(1);
    expect(
      screen.getByRole("heading", { name: STEP_WORDS.review }),
    ).toBeDefined();
    expect(document.activeElement).toBe(radio(COMPANY, "Ignore"));

    reads[0]?.();
    await pass();

    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(document.activeElement).toBe(radio(COMPANY, "Ignore"));
  });

  it("sends a choice made meanwhile after the first, with the newest revision", async () => {
    const finish: (() => void)[] = [];

    server.on(
      "POST mode",
      async ({ sent }) =>
        await new Promise<Response>((resolve) => {
          finish.push(() => {
            server.shows(sent.column === 2 ? changed(8, 2) : changed(9, 2, 3));
            resolve(answer(saved(sent.column === 2 ? 8 : 9)));
          });
        }),
    );
    await openReview(server);
    await choose(COMPANY, "Ignore");
    await choose(MOBILE, "Ignore");

    expect(server.askedFor("POST mode")).toHaveLength(1);
    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(chosenIn(MOBILE)).toEqual(["Ignore"]);

    finish[0]?.();
    await pass();
    expect(server.askedFor("POST mode")).toMatchObject([
      { sent: { column: 2, expectedRevision: 7 } },
      { sent: { column: 3, expectedRevision: 8 } },
    ]);

    finish[1]?.();
    await pass();
    expect(chosenIn(MOBILE)).toEqual(["Ignore"]);
    expect(server.askedFor("POST mode")).toHaveLength(2);
  });

  it("shows what is saved after a refusal, and sends nothing more by itself", async () => {
    const finish: (() => void)[] = [];

    server.on(
      "POST mode",
      async () =>
        await new Promise<Response>((resolve) => {
          finish.push(() => {
            server.shows(changed(9, 3));
            resolve(refuse("changed_elsewhere"));
          });
        }),
    );
    await openReview(server);
    await choose(COMPANY, "Ignore");
    await choose(MOBILE, "Ignore");
    finish[0]?.();
    await pass();

    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(chosenIn(MOBILE)).toEqual(["Ignore"]);
    expect(server.askedFor("POST mode")).toHaveLength(1);
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
  });

  it("reads the import again when a column can't be ignored any more", async () => {
    server.on("POST mode", () => {
      server.shows(
        importWith(
          { new: 1 },
          {
            confirm: "Add 1 person",
            columnModes: COLUMNS.map((each) =>
              each.column === 2
                ? { ...each, mayChoose: false, note: MODE_NOTES.restriction }
                : each,
            ),
          },
        ),
      );

      return refuse("column_always_used");
    });
    await openReview(server);
    await choose(COMPANY, "Ignore");

    expect(within(section()).getAllByRole("radiogroup")).toHaveLength(1);
    expect(section().textContent).toContain(MODE_NOTES.restriction);
  });

  it("only tells the choice to a person who doesn't prepare the import", async () => {
    server.shows({
      ...changed(8, 2),
      columnModes: ignoring(2).map((each) => ({
        ...each,
        header: null,
        mayChoose: false,
      })),
      prepared: null,
    });
    await openReview(server);

    expect(within(section()).queryAllByRole("radio")).toEqual([]);
    expect(section().textContent).toContain("Column 2Use as EmployerIgnore");
    expect(screen.getByText(REVIEW_WORDS.askToCheck)).toBeDefined();
    expect(
      screen.queryByRole("button", { name: REVIEW_WORDS.checkAgain }),
    ).toBeNull();
  });

  it("shows nothing when no column has a choice", async () => {
    server.shows(importWith({ new: 1 }, { confirm: "Add 1 person" }));
    await openReview(server);

    expect(
      screen.queryByRole("region", { name: MODE_WORDS.heading }),
    ).toBeNull();
  });
});
