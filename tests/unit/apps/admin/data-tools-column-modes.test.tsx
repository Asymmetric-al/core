// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ColumnMode } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  CLEAR_NOTES,
  CLEAR_WORDS,
  clearNotUsed,
  COLUMN_WORDS,
  MODE_NAMES,
  MODE_NOTES,
  MODE_WORDS,
  PAGE_WORDS,
  REPLACE_WORDS,
  REVIEW_WORDS,
  STEP_WORDS,
  valuesWillBeCleared,
  valuesWillChange,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import {
  answer,
  button,
  checking,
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
  PREPARED,
  press,
  readAgain,
  refuse,
  reviewServer,
  saved,
  waitingRow,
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

const unanswered: (() => void)[] = [];

const answerAll = async (): Promise<void> => {
  for (const answerNow of unanswered.splice(0)) {
    answerNow();
  }

  await pass(60_000);

  if (unanswered.length > 0) {
    await answerAll();
  }
};

const section = () => screen.getByRole("region", { name: MODE_WORDS.heading });

const group = (name: string) =>
  within(section()).getByRole("radiogroup", { name });

const radio = (name: string, mode: string) =>
  within(group(name)).getByRole("radio", { name: mode });

const radioIn = (name: string, mode: string) =>
  within(group(name)).queryByRole("radio", { name: mode });

const offeredIn = (name: string) =>
  within(group(name))
    .getAllByRole("radio")
    .map((each) =>
      Object.values(MODE_NAMES).find((mode) => radioIn(name, mode) === each),
    );

const chosenIn = (name: string) =>
  offeredIn(name).filter(
    (mode) =>
      mode !== undefined &&
      radioIn(name, mode)?.getAttribute("aria-checked") === "true",
  );

const choose = async (name: string, mode: string) => {
  act(() => {
    radio(name, mode).focus();
  });
  await press(radio(name, mode));
};

const OTHER_FILE = "0d3c8d0e-64b5-4a5a-9d1f-3c2f0a8b7e10";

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
  await answerAll();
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

describe("#2575 Replace, on the Review step", () => {
  const TWO: readonly ColumnMode[] = ["fill_empty", "ignore"];
  const THREE: readonly ColumnMode[] = ["fill_empty", "replace", "ignore"];
  const THREE_CHANGE = valuesWillChange(3);

  const company = (
    modes: readonly ColumnMode[],
    changes: Partial<Columns[number]> = {},
  ): Columns => [
    column(2, "Company", "Employer", {
      modes: [...modes],
      changes: null,
      ...changes,
    }),
    column(3, "Mobile", "Phone", { modes: [...TWO], changes: null }),
  ];

  const colleagues = (changes: Partial<Columns[number]> = {}) =>
    company(TWO, {
      mode: "replace",
      changes: THREE_CHANGE,
      note: MODE_NOTES.replace_not_yours,
      ...changes,
    });

  const shows = (
    columnModes: Columns,
    changes: Partial<ImportAnswer> = {},
    needsCheck = false,
  ) => {
    const view = importWith(
      { new: 1 },
      { confirm: needsCheck ? null : "Add 1 person", columnModes, ...changes },
    );

    server.shows({ ...view, plan: view.plan && { ...view.plan, needsCheck } });
  };

  const waitsForAnswer = (settle: () => Response) => {
    const answers: (() => void)[] = [];

    server.on(
      "POST mode",
      async () =>
        await new Promise<Response>((resolve) => {
          answers.push(() => {
            resolve(settle());
          });
        }),
    );

    return async () => {
      answers.shift()?.();
      await pass();
    };
  };

  const described = (description: string) =>
    within(section()).getByRole("radiogroup", { name: COMPANY, description });

  it("offers Replace between the two other choices, only for a column that can take it", async () => {
    shows(company(THREE));
    await openReview(server);

    expect(offeredIn(COMPANY)).toEqual([
      "Fill empty only",
      "Replace",
      "Ignore",
    ]);
    expect(offeredIn(MOBILE)).toEqual(["Fill empty only", "Ignore"]);
    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(section().textContent).toContain(MODE_WORDS.replaceHint);
  });

  it.each([
    ["who may not replace values", company(TWO)],
    ["when the answer comes from the release before", COLUMNS],
  ])(
    "offers two choices, and says nothing of Replace, %s",
    async (_why, columns) => {
      shows(columns);
      await openReview(server);

      expect(offeredIn(COMPANY)).toEqual(["Fill empty only", "Ignore"]);
      expect(section().textContent).toContain(MODE_WORDS.hint);
      expect(section().textContent).not.toContain("Replace");
      expect(
        within(section()).queryByRole("radiogroup", {
          name: COMPANY,
          description: /\S/,
        }),
      ).toBeNull();
      expect(button("Add 1 person").className).not.toContain("bg-warning");
    },
  );

  it.each([
    [0, "0 existing values will change"],
    [1, "1 existing value will change"],
    [1200, "1,200 existing values will change"],
  ])(
    "reads out with the choices that %i values will change",
    async (count, words) => {
      shows(
        company(THREE, { mode: "replace", changes: valuesWillChange(count) }),
      );
      await openReview(server);

      expect(chosenIn(COMPANY)).toEqual(["Replace"]);
      expect(described(words)).toBe(group(COMPANY));
      expect(
        group(COMPANY).compareDocumentPosition(screen.getByText(words)),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    },
  );

  it("shows no number while another choice is saved, and then what the next check shows", async () => {
    shows(company(THREE, { mode: "ignore", note: MODE_NOTES.still_finds }));

    const finish = waitsForAnswer(() => {
      shows(
        company(THREE, { mode: "replace", changes: REPLACE_WORDS.nextCheck }),
        { revision: 8 },
        true,
      );

      return answer(saved(8));
    });

    await openReview(server);
    await choose(COMPANY, "Replace");

    const confirm = button("Add 1 person");

    expect(chosenIn(COMPANY)).toEqual(["Replace"]);
    expect(section().textContent).not.toContain(MODE_NOTES.still_finds);
    expect(section().textContent).not.toContain("existing value");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await press(confirm);
    expect(server.askedFor("POST confirm")).toEqual([]);

    act(() => {
      radio(COMPANY, "Replace").focus();
    });
    await finish();

    expect(server.askedFor("POST mode")).toMatchObject([
      { sent: { column: 2, mode: "replace", planRevision: 2 } },
    ]);
    expect(described(REPLACE_WORDS.nextCheck)).toBe(group(COMPANY));
    expect(document.activeElement).toBe(radio(COMPANY, "Replace"));
    expect(server.spoken).toContain(MODE_WORDS.saved);
    expect(screen.queryByRole("button", { name: "Add 1 person" })).toBeNull();
    expect(button(REVIEW_WORDS.checkAgain)).toBeDefined();
  });

  it("takes the number away with the first press on another choice", async () => {
    shows(company(THREE, { mode: "replace", changes: THREE_CHANGE }));

    const finish = waitsForAnswer(() => {
      shows(company(THREE), { revision: 8 }, true);

      return answer(saved(8));
    });

    await openReview(server);
    await choose(COMPANY, "Fill empty only");

    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(section().textContent).not.toContain(THREE_CHANGE);
    await finish();
    expect(section().textContent).not.toContain("existing value");
  });

  it("shows a colleague's Replace in words before the choices, with none chosen", async () => {
    shows(colleagues());
    await openReview(server);

    expect(offeredIn(COMPANY)).toEqual(["Fill empty only", "Ignore"]);
    expect(chosenIn(COMPANY)).toEqual([]);
    expect(
      within(group(COMPANY))
        .getAllByRole("radio")
        .map(({ tabIndex }) => tabIndex),
    ).toEqual([0, -1]);
    expect(
      described(`Replace ${THREE_CHANGE} ${MODE_NOTES.replace_not_yours}`),
    ).toBe(group(COMPANY));
    expect(section().textContent).toContain(
      `CompanyUse as EmployerReplace${THREE_CHANGE}${MODE_NOTES.replace_not_yours}Fill empty onlyIgnore`,
    );
    expect(section().textContent).toContain(MODE_WORDS.replaceHint);
  });

  it("takes a colleague's Replace back in the same group, without losing the focus", async () => {
    shows(colleagues());

    const finish = waitsForAnswer(() => {
      shows(company(TWO, { mode: "ignore" }), { revision: 8 }, true);

      return answer(saved(8));
    });

    await openReview(server);
    const before = group(COMPANY);
    await choose(COMPANY, "Ignore");

    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(section().textContent).not.toContain(MODE_NOTES.replace_not_yours);
    expect(section().textContent).not.toContain(THREE_CHANGE);
    await finish();

    expect(server.askedFor("POST mode")).toMatchObject([
      { sent: { column: 2, mode: "ignore" } },
    ]);
    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(group(COMPANY)).toBe(before);
    expect(document.activeElement).toBe(radio(COMPANY, "Ignore"));
  });

  it("keeps the only choice of a needed field after it was used", async () => {
    const needed = (changes: Partial<Columns[number]>) => [
      column(1, "Name", "First name", { modes: ["fill_empty"], ...changes }),
    ];

    const NAME = "Name Use as First name";

    shows(
      needed({
        mode: "replace",
        changes: THREE_CHANGE,
        note: MODE_NOTES.replace_not_yours,
      }),
    );
    server.on("POST mode", () => {
      shows(
        needed({
          mayChoose: false,
          changes: null,
          note: MODE_NOTES.required,
        }),
        { revision: 8 },
        true,
      );

      return answer(saved(8));
    });
    await openReview(server);

    expect(offeredIn(NAME)).toEqual(["Fill empty only"]);
    expect(chosenIn(NAME)).toEqual([]);
    await choose(NAME, "Fill empty only");

    expect(chosenIn(NAME)).toEqual(["Fill empty only"]);
    expect(document.activeElement).toBe(radio(NAME, "Fill empty only"));
    expect(
      within(section()).getByRole("radiogroup", {
        name: NAME,
        description: MODE_NOTES.required,
      }),
    ).toBeDefined();
  });

  it.each([
    ["hides values", { hidden: true, name: null }],
    ["only starts imports", { prepared: null }],
  ])(
    "tells Replace and the number, and offers no choice, to a person who %s",
    async (_who, changes) => {
      shows(
        colleagues({
          header: null,
          modes: [],
          mayChoose: false,
          note: MODE_NOTES.replace_set,
        }),
        changes,
      );
      await openReview(server);

      expect(
        within(section()).queryByRole("radiogroup", { name: /Employer/ }),
      ).toBeNull();
      expect(section().textContent).toContain(
        `Column 2Use as EmployerReplace${THREE_CHANGE}${MODE_NOTES.replace_set}`,
      );
    },
  );

  it.each(["replace_not_held", "column_cannot_replace"] as const)(
    "reads the import again after %s, and moves the focus to the first choice left",
    async (code) => {
      shows(company(THREE, { mode: "ignore" }));
      server.on("POST mode", () => {
        shows(company(TWO, { mode: "ignore" }));

        return refuse(code);
      });
      await openReview(server);
      await choose(COMPANY, "Replace");

      expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
      expect(screen.getByText(OUTCOMES[code].nextStep)).toBeDefined();
      expect(offeredIn(COMPANY)).toEqual(["Fill empty only", "Ignore"]);
      expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
      expect(document.activeElement).toBe(radio(COMPANY, "Fill empty only"));
      expect(radio(COMPANY, "Fill empty only").tabIndex).toBe(0);
      expect(server.askedFor("POST mode")).toHaveLength(1);
    },
  );

  it("moves the focus to the first choice when the right ends on the chosen Replace", async () => {
    shows(company(THREE, { mode: "replace", changes: THREE_CHANGE }));
    await openReview(server);
    act(() => {
      radio(COMPANY, "Replace").focus();
    });
    shows(colleagues(), { confirm: null });
    await readAgain();

    expect(chosenIn(COMPANY)).toEqual([]);
    expect(document.activeElement).toBe(radio(COMPANY, "Fill empty only"));
    expect(server.askedFor("POST mode")).toEqual([]);
  });

  it("leaves the focus where it is when a choice goes away elsewhere", async () => {
    shows(company(THREE, { mode: "replace", changes: THREE_CHANGE }));
    await openReview(server);
    act(() => {
      radio(COMPANY, "Replace").focus();
      radio(MOBILE, "Ignore").focus();
    });
    shows(colleagues(), { confirm: null });
    await readAgain();

    expect(document.activeElement).toBe(radio(MOBILE, "Ignore"));
  });
});

describe("#2575 Clear, on the Review step", () => {
  type Clear = NonNullable<Columns[number]["clear"]>;

  const OFFERED: Clear = {
    isOn: false,
    isConfirmed: false,
    values: null,
    since: null,
    words: null,
    note: null,
    may: ["add"],
  };

  const ADDED: Clear = {
    ...OFFERED,
    isOn: true,
    words: CLEAR_WORDS.nextCheck,
    may: ["take_back"],
  };

  const counted = (values: number, changes: Partial<Clear> = {}): Clear => ({
    ...ADDED,
    values,
    words: `${valuesWillBeCleared(values)}.`,
    may: values > 0 ? ["confirm", "take_back"] : ["take_back"],
    ...changes,
  });

  const CONFIRMED = counted(2, {
    isConfirmed: true,
    note: CLEAR_NOTES.confirmed,
    may: ["take_back"],
  });

  const company = (
    clear: Clear | null,
    changes: Partial<Columns[number]> = {},
  ): Columns => [
    column(2, "Company", "Employer", {
      modes: clear?.isOn ? [] : ["fill_empty", "ignore"],
      mayChoose: !clear?.isOn,
      changes: null,
      clear,
      ...changes,
    }),
    column(3, "Mobile", "Phone", {
      modes: ["fill_empty", "ignore"],
      changes: null,
      clear: null,
    }),
  ];

  const shows = (
    columnModes: Columns,
    changes: Partial<ImportAnswer> = {},
    needsCheck = false,
  ) => {
    const view = importWith(
      { fill_in: 2 },
      {
        confirm: needsCheck ? null : "Update 2 people",
        columnModes,
        ...changes,
      },
    );

    server.shows({ ...view, plan: view.plan && { ...view.plan, needsCheck } });
  };

  const waitsForAnswer = (settle: () => Response) => {
    server.on(
      "POST clear",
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

  const clearButton = (
    words: string,
    more: { description?: RegExp | string } = {},
    name = COMPANY,
  ) =>
    within(section()).getByRole("button", {
      name: `${words} ${name}`,
      ...more,
    });

  const buttonsIn = () =>
    within(section())
      .queryAllByRole("button")
      .map((each) => each.textContent);

  const pressFocused = async (target: HTMLElement) => {
    act(() => {
      target.focus();
    });
    await press(target);
  };

  const dialog = () => screen.getByRole("alertdialog");

  const inDialog = (name: string) =>
    within(dialog()).getByRole("button", { name });

  const confirmIn = async (name: string, values: number) => {
    await pressFocused(clearButton(`Clear ${values} stored values`, {}, name));
    await press(inDialog(`Clear ${values} stored values`));
    await pass(1000);
  };

  const threeClears = (...clears: readonly [Clear, Clear, Clear]): Columns =>
    clears.map((clear, index) =>
      column(
        index + 2,
        ["Company", "Mobile", "City"][index] ?? null,
        ["Employer", "Phone", "Town"][index] ?? "",
        { modes: [], mayChoose: false, changes: null, clear },
      ),
    );

  const CITY = "City Use as Town";

  const waitsIn = (words: string, name: string) =>
    clearButton(words, {}, name).getAttribute("aria-disabled") === "true";

  it("offers Clear beside the choices of a column, and says what it does", async () => {
    shows(company(OFFERED));
    await openReview(server);

    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(buttonsIn()).toEqual(["Clear"]);
    expect(clearButton("Clear")).toBeDefined();
    expect(section().textContent).toContain(CLEAR_WORDS.hint);
  });

  it.each([
    ["the person may not clear values", company(null)],
    ["the answer comes from the release before", COLUMNS],
  ])("says nothing of Clear when %s", async (_why, columns) => {
    shows(columns);
    await openReview(server);

    expect(buttonsIn()).toEqual([]);
    expect(section().textContent).not.toMatch(/clear/iu);
  });

  it("says when the right couldn't be read, without a button", async () => {
    shows(company({ ...OFFERED, may: [], note: CLEAR_NOTES.unchecked }));
    await openReview(server);

    expect(buttonsIn()).toEqual([]);
    expect(section().textContent).toContain(CLEAR_NOTES.unchecked);
    expect(section().textContent).not.toContain(CLEAR_WORDS.hint);
    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
  });

  it("adds a Clear, asks for a new check, and moves the focus to the way back", async () => {
    shows(company(OFFERED));

    const finish = waitsForAnswer(() => {
      shows(company(ADDED), { revision: 8 }, true);

      return answer(saved(8));
    });

    await openReview(server);
    await pressFocused(clearButton("Clear"));

    expect(clearButton("Clear").getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(clearButton("Clear"));
    await press(clearButton("Clear"));
    await finish();

    expect(server.askedFor("POST clear")).toMatchObject([
      {
        sent: {
          expectedRevision: 7,
          planRevision: 2,
          column: 2,
          action: "add",
        },
      },
    ]);
    expect(within(section()).queryAllByRole("radiogroup")).toHaveLength(1);
    expect(section().textContent).toContain(
      `CompanyUse as EmployerClear${CLEAR_WORDS.nextCheck}Don't clear`,
    );
    expect(section().textContent).not.toContain("EmployerFill empty only");
    expect(
      clearButton("Don't clear", {
        description: `Clear ${CLEAR_WORDS.nextCheck}`,
      }),
    ).toBe(document.activeElement);
    expect(server.spoken).toContain(MODE_WORDS.saved);
    expect(button(REVIEW_WORDS.checkAgain)).toBeDefined();
  });

  it.each([
    [0, "0 stored values will be cleared.", undefined, undefined],
    [
      1,
      "1 stored value will be cleared.",
      "Clear 1 stored value",
      "When this import starts, Employer is emptied for 1 person. A value that changed in Asym since the check stays.",
    ],
    [
      1200,
      "1,200 stored values will be cleared.",
      "Clear 1,200 stored values",
      "When this import starts, Employer is emptied for 1,200 people. A value that changed in Asym since the check stays.",
    ],
  ])(
    "shows that %i values will be cleared, and asks before it is confirmed",
    async (values, words, confirm, explained) => {
      shows(company(counted(values)));
      await openReview(server);

      expect(buttonsIn()).toEqual(
        confirm === undefined ? ["Don't clear"] : [confirm, "Don't clear"],
      );
      expect(
        clearButton("Don't clear", { description: `Clear ${words}` }),
      ).toBeDefined();

      if (confirm === undefined) {
        return;
      }

      await pressFocused(clearButton(confirm));
      expect(within(dialog()).getByText(`${confirm}?`)).toBeDefined();
      expect(within(dialog()).getByText(explained)).toBeDefined();
      expect(inDialog(confirm).className).toContain("destructive");

      await press(inDialog(CLEAR_WORDS.goBack));
      await pass(1000);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(document.activeElement).toBe(clearButton(confirm));
      expect(server.askedFor("POST clear")).toEqual([]);
    },
  );

  it("sends the number that the person confirmed, once, and says so", async () => {
    shows(company(counted(2)), { confirm: null });

    const finish = waitsForAnswer(() => {
      shows(company(CONFIRMED), { revision: 8 });

      return answer(saved(8));
    });

    await openReview(server);
    await pressFocused(clearButton("Clear 2 stored values"));
    await press(inDialog("Clear 2 stored values"));
    await pass(1000);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(
      clearButton("Clear 2 stored values").getAttribute("aria-disabled"),
    ).toBe("true");
    await finish();

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 2, action: "confirm", values: 2 } },
    ]);
    expect(buttonsIn()).toEqual(["Don't clear"]);
    expect(section().textContent).toContain(CLEAR_NOTES.confirmed);
    expect(document.activeElement).toBe(clearButton("Don't clear"));
    expect(server.spoken).toContain(CLEAR_WORDS.saved);
    expect(server.spoken).not.toContain(MODE_WORDS.saved);
    expect(button("Update 2 people")).toBeDefined();
  });

  it("sends the check and the import that the page shows", async () => {
    shows(company(OFFERED), {
      revision: 12,
      plan: { revision: 3, rows: 2, new: 0, updates: 2, needsFixing: 0 },
    });
    server.on("POST clear", () => answer(saved(13)));
    await openReview(server);
    await pressFocused(clearButton("Clear"));

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { planRevision: 3, expectedRevision: 12 } },
    ]);
  });

  it("takes a Clear back, shows the choice from before, and moves the focus to Clear", async () => {
    shows(company(CONFIRMED));
    server.on("POST clear", () => {
      shows(company(OFFERED, { mode: "ignore" }), { revision: 8 }, true);

      return answer(saved(8));
    });
    await openReview(server);
    await pressFocused(clearButton("Don't clear"));

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 2, action: "take_back" } },
    ]);
    expect(chosenIn(COMPANY)).toEqual(["Ignore"]);
    expect(document.activeElement).toBe(clearButton("Clear"));
    expect(server.spoken).toContain(MODE_WORDS.saved);
  });

  it("lets a person without the right take a colleague's Clear back, and keeps the focus in the block", async () => {
    shows(
      company(counted(2, { may: ["take_back"], note: CLEAR_NOTES.not_yours })),
      { confirm: null },
    );
    server.on("POST clear", () => {
      shows(company(null), { revision: 8 }, true);

      return answer(saved(8));
    });
    await openReview(server);

    expect(buttonsIn()).toEqual(["Don't clear"]);
    expect(section().textContent).toContain(CLEAR_NOTES.not_yours);
    expect(section().textContent).toContain(CLEAR_WORDS.hint);
    await pressFocused(clearButton("Don't clear"));

    expect(chosenIn(COMPANY)).toEqual(["Fill empty only"]);
    expect(document.activeElement).toBe(radio(COMPANY, "Fill empty only"));
    expect(section().textContent).not.toMatch(/clear/iu);
  });

  it.each<[string, Clear, string]>([
    [
      "the number after it changed",
      counted(3, { note: CLEAR_NOTES.changed }),
      `Clear3 stored values will be cleared.${CLEAR_NOTES.changed}Clear 3 stored valuesDon't clear`,
    ],
    [
      "a Clear that isn't used",
      { ...ADDED, words: null, note: clearNotUsed("Employer") },
      `Clear${clearNotUsed("Employer")}Don't clear`,
    ],
    [
      "a Clear after Confirm, without a number and a button",
      { ...ADDED, words: null, may: [] },
      "Clear",
    ],
  ])("shows %s in words", async (_what, clear, words) => {
    shows(company(clear));
    await openReview(server);

    expect(section().textContent).toContain(
      `CompanyUse as Employer${words}MobileUse as Phone`,
    );
  });

  it("keeps the number and has no button while values are hidden", async () => {
    shows(company(counted(2, { may: [] }), { header: null }), {
      hidden: true,
      name: null,
    });
    await openReview(server);

    expect(buttonsIn()).toEqual([]);
    expect(section().textContent).toContain(
      "Column 2Use as EmployerClear2 stored values will be cleared.",
    );
  });

  it("waits with a Clear while a choice is saved, and then sends the newest revision", async () => {
    const finish: (() => void)[] = [];

    server.on(
      "POST mode",
      async () =>
        await new Promise<Response>((resolve) => {
          finish.push(() => {
            shows(company(OFFERED), { revision: 8 }, true);
            resolve(answer(saved(8)));
          });
        }),
    );
    server.on("POST clear", () => {
      shows(company(ADDED), { revision: 9 }, true);

      return answer(saved(9));
    });
    shows(company(OFFERED));
    await openReview(server);
    await choose(MOBILE, "Ignore");
    await pressFocused(clearButton("Clear"));
    expect(waitsIn("Clear", COMPANY)).toBe(true);
    finish[0]?.();
    await pass();

    expect(server.askedFor("POST clear")).toEqual([]);
    expect(section().textContent).not.toContain(CLEAR_NOTES.notSaved);
    expect(waitsIn("Clear", COMPANY)).toBe(false);
    await pressFocused(clearButton("Clear"));

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 2, action: "add", expectedRevision: 8 } },
    ]);
    expect(document.activeElement).toBe(clearButton("Don't clear"));
  });

  it("drops a choice for a column that clears by the time its turn comes", async () => {
    shows(company(OFFERED));

    const finish = waitsForAnswer(() => {
      shows(company(ADDED), { revision: 8 }, true);

      return answer(saved(8));
    });

    await openReview(server);
    await pressFocused(clearButton("Clear"));
    await choose(COMPANY, "Ignore");
    await finish();

    expect(server.askedFor("POST mode")).toEqual([]);
    expect(buttonsIn()).toEqual(["Don't clear"]);
    expect(document.activeElement).toBe(clearButton("Don't clear"));
    expect(screen.getByText(COLUMN_WORDS.noLongerFits)).toBeDefined();

    await pressFocused(clearButton("Don't clear"));
    expect(screen.queryByText(COLUMN_WORDS.noLongerFits)).toBeNull();
  });

  const TO_TAKE_BACK = threeClears(OFFERED, CONFIRMED, CONFIRMED);
  const TAKEN_BACK = threeClears(OFFERED, OFFERED, CONFIRMED);

  const takesBack = () =>
    waitsForAnswer(() => {
      shows(TAKEN_BACK, { revision: 8 });

      return answer(saved(8));
    });

  const takeBack = async () => {
    await pressFocused(clearButton("Don't clear", {}, MOBILE));
  };

  const asksBeforeUnload = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

  const startsOnPress = () =>
    button("Update 2 people").getAttribute("aria-disabled") !== "true";

  it("saves one Clear at a time, and the other buttons wait until the page shows it", async () => {
    shows(TO_TAKE_BACK);

    const finish = waitsForAnswer(() => {
      shows(threeClears(ADDED, CONFIRMED, CONFIRMED), { revision: 8 }, true);

      return answer(saved(8));
    });

    await openReview(server);
    fireEvent.click(clearButton("Clear", {}, COMPANY));
    fireEvent.click(clearButton("Don't clear", {}, MOBILE));
    await act(async () => {
      await Promise.resolve();
    });
    await pass();
    await takeBack();

    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(waitsIn("Clear", COMPANY)).toBe(true);
    expect(waitsIn("Don't clear", MOBILE)).toBe(true);
    expect(waitsIn("Don't clear", CITY)).toBe(true);
    await finish();

    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(section().textContent).not.toContain(CLEAR_NOTES.notSaved);
    expect(waitsIn("Don't clear", MOBILE)).toBe(false);
    await takeBack();

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 2, action: "add", expectedRevision: 7 } },
      { sent: { column: 3, action: "take_back", expectedRevision: 8 } },
    ]);
  });

  const NEEDS_A_CHECK = threeClears(ADDED, counted(2), OFFERED);

  it.each<[string, string, () => Promise<void>]>([
    [
      "a new check",
      "POST plan",
      async () => {
        await press(button(REVIEW_WORDS.checkAgain));
      },
    ],
    [
      "another Clear",
      "POST clear",
      async () => {
        await pressFocused(clearButton("Clear", {}, CITY));
      },
    ],
    [
      "a corrected row",
      "POST edits",
      async () => {
        await press(button("Leave out row 4"));
      },
    ],
  ])("asks nothing while %s is saved", async (_what, address, start) => {
    shows(NEEDS_A_CHECK, { groups: groupsOf({ needs_fixing: 1 }) }, true);
    server.on("GET rows", () =>
      answer(
        pageOf([
          plainRow(4, "needs_fixing", {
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
    server.on(
      address,
      async () =>
        await new Promise<Response>((resolve) => {
          unanswered.push(() => {
            resolve(refuse("temporarily_unavailable"));
          });
        }),
    );
    await openReview(server, "?group=needs_fixing");
    expect(waitsIn("Clear 2 stored values", MOBILE)).toBe(false);
    await start();

    expect(waitsIn("Clear 2 stored values", MOBILE)).toBe(true);
    await pressFocused(clearButton("Clear 2 stored values", {}, MOBILE));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(asksBeforeUnload()).toBe(address === "POST clear");
  });

  const A_ROW_TO_FIX = [
    plainRow(4, "needs_fixing", {
      repairs: [
        { label: "Email", column: 1, code: "merged_cell", value: "a@b@c" },
      ],
    }),
  ];

  it.each<[string, string, () => HTMLElement]>([
    ["a Clear", "POST clear", () => clearButton("Don't clear", {}, MOBILE)],
    ["Confirm", "POST confirm", () => button("Update 2 people")],
  ])(
    "doesn't send %s that is pressed right after a correction",
    async (_what, address, second) => {
      shows(TO_TAKE_BACK, { groups: groupsOf({ needs_fixing: 1 }) });
      server.on("GET rows", () => answer(pageOf(A_ROW_TO_FIX)));
      server.on(
        "POST edits",
        async () =>
          await new Promise<Response>((resolve) => {
            unanswered.push(() => {
              resolve(refuse("temporarily_unavailable"));
            });
          }),
      );
      await openReview(server, "?group=needs_fixing");
      fireEvent.click(button("Leave out row 4"));
      fireEvent.click(second());
      await pass();

      expect(server.askedFor("POST edits")).toHaveLength(1);
      expect(server.askedFor(address)).toEqual([]);
    },
  );

  it.each([
    ["is on its way", 0],
    ["is saved and not shown yet", 100],
  ])(
    "says at its column that an answer wasn't saved while a correction %s",
    async (_what, later) => {
      shows(threeClears(ADDED, counted(2), OFFERED), {
        groups: groupsOf({ needs_fixing: 1 }),
      });
      server.on("GET rows", () => answer(pageOf(A_ROW_TO_FIX)));
      server.on("POST edits", () =>
        Response.json({ ...saved(8), operationRevision: 8, changed: 1 }),
      );
      await openReview(server, "?group=needs_fixing");
      const target = clearButton("Clear 2 stored values", {}, MOBILE);
      fireEvent.click(button("Leave out row 4"));
      fireEvent.click(target);
      await pass(later);
      await press(inDialog("Clear 2 stored values"));

      expect(server.askedFor("POST edits")).toHaveLength(1);
      expect(server.askedFor("POST clear")).toEqual([]);
      expect(section().textContent).toContain(CLEAR_NOTES.notSaved);
    },
  );

  it("waits with every Clear until the rows are counted after a decision", async () => {
    const withCounts = importWith(
      { fill_in: 2 },
      { confirm: "Update 2 people", columnModes: TO_TAKE_BACK },
    );

    shows(TO_TAKE_BACK, { groups: groupsOf({ needs_decision: 1 }) });
    server.on("GET rows", () => answer(pageOf([waitingRow(3)])));
    server.on("POST decisions", () => {
      server.on(
        "GET",
        async () =>
          await new Promise<Response>((resolve) => {
            unanswered.push(() => {
              resolve(answer(withCounts));
            });
          }),
      );

      return answer(decided({ revision: 7 }));
    });
    await openReview(server, "?group=needs_decision");
    await press(choiceIn(3, CHOICES.add_as_new.label));
    await pass(1000);
    expect(server.askedFor("POST decisions")).toHaveLength(1);
    expect(waitsIn("Don't clear", MOBILE)).toBe(true);

    unanswered.shift()?.();
    await pass();
    expect(waitsIn("Don't clear", MOBILE)).toBe(false);
  });

  it("waits with Confirm and every Clear until the page shows a corrected row", async () => {
    shows(TO_TAKE_BACK, { groups: groupsOf({ needs_fixing: 1 }) });
    server.on("GET rows", () => answer(pageOf(A_ROW_TO_FIX)));
    server.on("POST edits", () =>
      Response.json({ ...saved(8), operationRevision: 8, changed: 1 }),
    );
    await openReview(server, "?group=needs_fixing");
    await press(button("Leave out row 4"));
    await press(button("Update 2 people"));
    await takeBack();
    expect(server.askedFor("POST confirm")).toEqual([]);
    expect(server.askedFor("POST clear")).toEqual([]);

    shows(TO_TAKE_BACK, { revision: 8 });
    await pass(1000);
    expect(startsOnPress()).toBe(true);
    expect(waitsIn("Don't clear", MOBILE)).toBe(false);
  });

  it("closes an open question when somebody took the Clear back", async () => {
    shows(company(counted(2)), { confirm: null });
    await openReview(server);
    await pressFocused(clearButton("Clear 2 stored values"));
    expect(dialog()).toBeDefined();
    shows(company(OFFERED), { revision: 8 });
    await readAgain();

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(buttonsIn()).toEqual(["Clear"]);
  });

  it.each([
    ["the people", counted(2, { since: 9 }), 2, CLEAR_NOTES.matchesChanged],
    ["the number", counted(3, { since: 9 }), 3, CLEAR_NOTES.changed],
  ])(
    "asks again when %s behind an open question changed",
    async (_what, later, values, words) => {
      shows(company(counted(2, { since: 5 })), { confirm: null });
      server.on("POST clear", () => answer(saved(11)));
      await openReview(server);
      await pressFocused(clearButton("Clear 2 stored values"));
      shows(company(later), { confirm: null, revision: 10 });
      await readAgain();

      expect(
        within(dialog()).getByText("Clear 2 stored values?"),
      ).toBeDefined();
      expect(within(dialog()).getByText(/emptied for 2 people/u)).toBeDefined();
      await press(inDialog("Clear 2 stored values"));
      await pass(1500);

      expect(server.askedFor("POST clear")).toEqual([]);
      expect(section().textContent).toContain(words);
      expect(server.spoken).toContain(words);

      await confirmIn(COMPANY, values);
      expect(server.askedFor("POST clear")).toMatchObject([
        { sent: { column: 2, values, expectedRevision: 10 } },
      ]);
      expect(section().textContent).not.toContain(words);
    },
  );

  it("confirms an open question when somebody changed only other people", async () => {
    const first = counted(2, { since: 5 });

    shows(threeClears(first, first, OFFERED), { confirm: null });
    server.on("POST clear", () => answer(saved(11)));
    await openReview(server);
    await pressFocused(clearButton("Clear 2 stored values", {}, MOBILE));
    shows(threeClears(counted(3, { since: 9 }), first, OFFERED), {
      confirm: null,
      revision: 10,
    });
    await readAgain();
    await press(inDialog("Clear 2 stored values"));
    await pass(1000);

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 3, values: 2, expectedRevision: 10 } },
    ]);
    expect(server.askedFor("POST clear")[0]?.sent).not.toHaveProperty("since");
  });

  const lookAtColumns = async () => {
    await press(button(/^Columns/));
    await press(button(/^Review/));
  };

  it("holds Confirm for a person who leaves Review and comes back before a Clear is saved", async () => {
    shows(TO_TAKE_BACK);
    const finish = takesBack();
    await openReview(server);
    await takeBack();
    await lookAtColumns();
    await press(button("Update 2 people"));
    expect(startsOnPress()).toBe(false);
    expect(waitsIn("Don't clear", MOBILE)).toBe(true);
    await finish();

    expect(server.askedFor("POST confirm")).toEqual([]);
    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
    expect(startsOnPress()).toBe(true);
  });

  const isNoted = () => section().textContent.includes(CLEAR_NOTES.notSaved);

  const refusedText = () =>
    screen.queryByText(OUTCOMES.changed_elsewhere.reason);

  const refusesIn = (revision: number, columns = TO_TAKE_BACK) =>
    waitsForAnswer(() => {
      shows(columns, { revision });

      return refuse("changed_elsewhere");
    });

  it("says why a Clear wasn't saved also after another step, and then at its column", async () => {
    shows(TO_TAKE_BACK);
    const finish = refusesIn(9);
    await openReview(server);
    await takeBack();
    await lookAtColumns();
    await finish();
    expect(refusedText()).not.toBeNull();
    expect(isNoted()).toBe(false);

    await press(button(/^Columns/));
    expect(refusedText()).toBeNull();
    await press(button(/^Review/));
    await pass(1500);
    expect(isNoted()).toBe(true);
    expect(server.spoken).toContain(CLEAR_NOTES.notSaved);
    expect(
      clearButton(
        "Don't clear",
        { description: new RegExp(CLEAR_NOTES.notSaved, "u") },
        MOBILE,
      ),
    ).toBeDefined();

    await takeBack();
    expect(isNoted()).toBe(false);
    await finish();
  });

  it("says on the other step why a Clear wasn't saved", async () => {
    shows(TO_TAKE_BACK);
    const finish = refusesIn(9);
    await openReview(server);
    await takeBack();
    await press(button(/^Columns/));
    await finish();

    expect(refusedText()).not.toBeNull();
    await press(button(/^Review/));
    expect(isNoted()).toBe(true);
  });

  it.each<[string, Partial<ImportAnswer>, number]>([
    [
      "stands above Confirm",
      {
        cannotConfirm: {
          happened: OUTCOMES.check_out_of_date.reason,
          nextStep: OUTCOMES.check_out_of_date.nextStep,
        },
      },
      1,
    ],
    ["is that the file is read anew", { readingChanged: true }, 0],
  ])(
    "says at its column that a Clear wasn't saved when the reason %s",
    async (_what, changes, times) => {
      shows(TO_TAKE_BACK);

      const finish = waitsForAnswer(() => {
        shows(TO_TAKE_BACK, { ...changes, confirm: null, revision: 9 }, true);

        return refuse("check_out_of_date");
      });

      await openReview(server);
      await takeBack();
      await finish();

      expect(
        screen.queryAllByText(OUTCOMES.check_out_of_date.reason),
      ).toHaveLength(times);
      expect(isNoted()).toBe(true);
    },
  );

  it("says at its column that a Clear wasn't saved once another choice takes the reason away", async () => {
    shows(TO_TAKE_BACK);
    const finish = refusesIn(9);
    await openReview(server);
    await takeBack();
    await finish();
    expect(refusedText()).not.toBeNull();
    expect(isNoted()).toBe(false);

    server.on("POST clear", () => answer(saved(10)));
    await pressFocused(clearButton("Clear", {}, COMPANY));
    expect(refusedText()).toBeNull();
    expect(isNoted()).toBe(true);
  });

  it("says at its column that a Clear wasn't saved once a colleague's new check has ended", async () => {
    shows(TO_TAKE_BACK);

    const finish = waitsForAnswer(() => {
      shows(TO_TAKE_BACK, { ...checking(true), revision: 9 });

      return refuse("changed_elsewhere");
    });

    await openReview(server);
    await takeBack();
    await finish();
    expect(refusedText()).not.toBeNull();

    shows(TO_TAKE_BACK, { revision: 10 });
    await readAgain();
    await pass(1500);
    expect(refusedText()).toBeNull();
    expect(isNoted()).toBe(true);
    expect(server.spoken).toContain(CLEAR_NOTES.notSaved);
  });

  const mappedFrom = (
    from: Partial<NonNullable<typeof PREPARED.mapping>>,
  ): Partial<ImportAnswer> => ({
    prepared: {
      ...PREPARED,
      mapping: PREPARED.mapping && { ...PREPARED.mapping, ...from },
    },
  });

  it.each<[string, Partial<Columns[number]>, Partial<ImportAnswer>]>([
    ["another field", { label: "Job title" }, {}],
    ["another file", {}, mappedFrom({ fileId: OTHER_FILE })],
    ["another sheet", {}, mappedFrom({ sheet: 2 })],
  ])(
    "doesn't say of %s that its Clear wasn't saved",
    async (_what, later, changes) => {
      const [first, second, third] = TO_TAKE_BACK;

      shows(TO_TAKE_BACK);

      const finish = waitsForAnswer(() => {
        shows(
          [first, second, third].flatMap((each) =>
            each === undefined
              ? []
              : [each.column === 3 ? { ...each, ...later } : each],
          ),
          {
            revision: 9,
            plan: { revision: 3, rows: 2, new: 0, updates: 2, needsFixing: 0 },
            ...changes,
          },
        );

        return refuse("changed_elsewhere");
      });

      await openReview(server);
      await takeBack();
      await finish();
      await lookAtColumns();
      expect(buttonsIn()).toEqual(["Clear", "Don't clear", "Don't clear"]);
      expect(isNoted()).toBe(false);

      shows(TO_TAKE_BACK, { revision: 10 });
      await readAgain();
      await pass(1500);
      expect(isNoted()).toBe(false);
      expect(server.spoken).not.toContain(CLEAR_NOTES.notSaved);
    },
  );

  it("doesn't say it again once a colleague has chosen another sheet", async () => {
    shows(TO_TAKE_BACK);
    const finish = refusesIn(9);
    await openReview(server);
    await takeBack();
    await finish();
    await lookAtColumns();
    await pass(1500);
    expect(isNoted()).toBe(true);
    const before = server.messages.length;

    shows(TO_TAKE_BACK, {
      revision: 10,
      plan: { revision: 3, rows: 2, new: 0, updates: 2, needsFixing: 0 },
      ...mappedFrom({ sheet: 2 }),
    });

    await readAgain();
    await pass(1500);
    expect(isNoted()).toBe(false);
    expect(server.messages.slice(before)).not.toContain(CLEAR_NOTES.notSaved);
  });

  it("doesn't say of a Clear that a colleague adds later that it wasn't saved", async () => {
    shows(TO_TAKE_BACK);
    const finish = refusesIn(9);
    await openReview(server);
    await takeBack();
    await finish();
    await lookAtColumns();
    expect(isNoted()).toBe(true);

    shows(TAKEN_BACK, { revision: 10 });
    await readAgain();
    expect(isNoted()).toBe(false);
    shows(TO_TAKE_BACK, { revision: 11 });
    await readAgain();
    expect(waitsIn("Don't clear", MOBILE)).toBe(false);
    expect(isNoted()).toBe(false);
  });

  it("says only at its own column that a Clear wasn't saved", async () => {
    const columns = TO_TAKE_BACK.map((each) => ({ ...each, label: "Notes" }));

    shows(columns);
    const finish = refusesIn(9, columns);
    await openReview(server);
    await pressFocused(clearButton("Don't clear", {}, "Mobile Use as Notes"));
    await finish();
    await lookAtColumns();

    expect(section().textContent.split(CLEAR_NOTES.notSaved)).toHaveLength(2);
  });

  it("doesn't say that a Clear wasn't saved when a colleague confirmed the same", async () => {
    shows(company(counted(2)), { confirm: null });
    const finish = refusesIn(9, company(CONFIRMED));
    await openReview(server);
    await confirmIn(COMPANY, 2);
    await finish();
    await lookAtColumns();

    expect(buttonsIn()).toEqual(["Don't clear"]);
    expect(isNoted()).toBe(false);
  });

  it("waits on a page opened again until the Clear from before is saved", async () => {
    shows(TO_TAKE_BACK);
    const finish = takesBack();
    await openReview(server);
    await takeBack();
    cleanup();
    await mountReview(server);
    await press(button("Update 2 people"));
    await takeBack();
    expect(startsOnPress()).toBe(false);
    expect(waitsIn("Don't clear", MOBILE)).toBe(true);
    await finish();

    expect(server.askedFor("POST confirm")).toEqual([]);
    expect(server.askedFor("POST clear")).toHaveLength(1);
    expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
    expect(startsOnPress()).toBe(true);
  });

  const startsAgain = async () => {
    const answers = [{ cellsWithheld: true as const }];

    server.on("GET rows", () =>
      answer(pageOf([plainRow(4, "needs_fixing")], answers.shift())),
    );

    const reads = server.askedFor("GET").length;
    await readAgain();
    expect(server.askedFor("GET")).toHaveLength(reads + 2);
  };

  it("waits for a Clear on its way when the page starts again because the access changed", async () => {
    shows(TO_TAKE_BACK, { groups: groupsOf({ needs_fixing: 1 }) });
    server.on("GET rows", () => answer(pageOf([plainRow(4, "needs_fixing")])));
    const finish = takesBack();
    await openReview(server, "?group=needs_fixing");
    await takeBack();

    await startsAgain();

    await press(button("Update 2 people"));
    expect(startsOnPress()).toBe(false);
    expect(waitsIn("Don't clear", MOBILE)).toBe(true);
    await finish();

    expect(server.askedFor("POST confirm")).toEqual([]);
    expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
    expect(startsOnPress()).toBe(true);
  });

  const maybeLost = () => screen.queryByText(PAGE_WORDS.lookAgain);

  it.each([
    ["is saved", TAKEN_BACK, 8, ["Clear", "Clear", "Don't clear"]],
    ["isn't saved", TO_TAKE_BACK, 7, ["Clear", "Don't clear", "Don't clear"]],
  ])(
    "shows on a page opened again what is saved when a Clear that %s got no answer",
    async (_what, columns, revision, buttons) => {
      shows(TO_TAKE_BACK);
      server.on("POST clear", () => refuse("temporarily_unavailable"));
      await openReview(server);
      await takeBack();
      cleanup();
      await mountReview(server);
      shows(columns, { revision });
      await pass(6000);

      expect(buttonsIn()).toEqual(buttons);
      expect(maybeLost()).not.toBeNull();
      expect(isNoted()).toBe(false);
      expect(server.spoken).not.toContain(CLEAR_NOTES.notSaved);
      expect(startsOnPress()).toBe(false);

      await press(button(PAGE_WORDS.goOn));
      expect(maybeLost()).toBeNull();
      expect(startsOnPress()).toBe(true);
    },
  );

  it("says what isn't saved also when the page starts again because the access changed", async () => {
    shows(TO_TAKE_BACK, { groups: groupsOf({ needs_fixing: 1 }) });
    const finish = refusesIn(9);
    await openReview(server, "?group=needs_fixing");
    await takeBack();
    await finish();
    expect(refusedText()).not.toBeNull();

    await startsAgain();
    expect(refusedText()).toBeNull();
    expect(isNoted()).toBe(true);
  });

  it("says what isn't saved when the values are hidden meanwhile", async () => {
    shows(TO_TAKE_BACK);

    const finish = waitsForAnswer(() => refuse("changed_elsewhere"));

    const page = await openReview(server);
    await takeBack();
    shows(
      TO_TAKE_BACK.map((each) => ({
        ...each,
        clear: each.clear && { ...each.clear, may: [] },
      })),
      { revision: 9, hidden: true },
    );
    await page.hide(true);
    await finish();
    expect(maybeLost()).not.toBeNull();
    shows(TO_TAKE_BACK, { revision: 9 });
    await page.hide(false);
    expect(maybeLost()).not.toBeNull();

    server.on("POST clear", () => {
      shows(TAKEN_BACK, { revision: 10 });

      return answer(saved(10));
    });
    await takeBack();
    expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
    expect(maybeLost()).not.toBeNull();
    expect(startsOnPress()).toBe(false);
  });

  it("says what isn't saved to a person who was signed out meanwhile", async () => {
    shows(TO_TAKE_BACK);

    const finish = waitsForAnswer(() => {
      server.on("GET", () => refuse("sign_in_needed"));

      return refuse("sign_in_needed");
    });

    await openReview(server);
    await takeBack();
    await finish();
    expect(screen.getByText(OUTCOMES.sign_in_needed.reason)).toBeDefined();
    shows(TO_TAKE_BACK);
    await press(button(PAGE_WORDS.tryAgain));

    expect(isNoted()).toBe(true);
  });

  it("asks before the tab closes while a Clear is saved, and says nothing once the page is left", async () => {
    shows(TO_TAKE_BACK);
    const finish = takesBack();
    await openReview(server);
    expect(asksBeforeUnload()).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
    await takeBack();
    expect(asksBeforeUnload()).toBe(true);
    expect(hasUnsavedWork()).toBe(true);
    await finish();
    expect(asksBeforeUnload()).toBe(false);
    expect(hasUnsavedWork()).toBe(false);

    await pressFocused(clearButton("Clear", {}, MOBILE));
    cleanup();
    const before = server.spoken.length;
    await mountReview(server);
    expect(asksBeforeUnload()).toBe(true);
    expect(hasUnsavedWork()).toBe(true);
    await finish();
    await pass(1500);
    expect(asksBeforeUnload()).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
    expect(server.askedFor("POST clear")).toHaveLength(2);
    expect(server.spoken.slice(before)).toEqual([]);
  });

  it.each([
    ["stays on Review", []],
    ["opens another step meanwhile", ["before"]],
    ["opens another step afterwards", ["after"]],
  ])(
    "shows a saved Clear although the first read after it is older, for a person who %s",
    async (_who, moves) => {
      shows(TO_TAKE_BACK);
      const finish = waitsForAnswer(() => answer(saved(8)));
      await openReview(server);
      await takeBack();

      if (moves.includes("before")) {
        await lookAtColumns();
      }

      await finish();

      if (moves.includes("after")) {
        await lookAtColumns();
      }

      await pass(3000);
      expect(waitsIn("Don't clear", MOBILE)).toBe(true);
      shows(TAKEN_BACK, { revision: 8 });
      await pass(1000);

      expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
      expect(startsOnPress()).toBe(true);
    },
  );

  it.each<
    [string, (page: Awaited<ReturnType<typeof openReview>>) => Promise<void>]
  >([
    [
      "is opened again",
      async () => {
        cleanup();
        await mountReview(server);
      },
    ],
    [
      "hides the values and shows them",
      async (page) => {
        await page.hide(true);
        await page.hide(false);
      },
    ],
    [
      "starts again because the access changed",
      async () => {
        await startsAgain();
      },
    ],
  ])(
    "shows a saved Clear although the first read after it is older, when the page %s",
    async (_what, starts) => {
      shows(TO_TAKE_BACK, { groups: groupsOf({ needs_fixing: 1 }) });
      server.on("GET rows", () =>
        answer(pageOf([plainRow(4, "needs_fixing")])),
      );

      const finish = waitsForAnswer(() => answer(saved(8)));
      const page = await openReview(server, "?group=needs_fixing");
      await takeBack();
      await starts(page);
      await finish();
      await press(button("Update 2 people"));
      await pass(2000);
      expect(waitsIn("Don't clear", MOBILE)).toBe(true);
      expect(server.askedFor("POST confirm")).toEqual([]);

      shows(TAKEN_BACK, { revision: 8 });
      await pass(1000);
      expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
      expect(startsOnPress()).toBe(true);
    },
  );

  it("shows a saved Clear once the import can be read again", async () => {
    shows(TO_TAKE_BACK);

    const finish = waitsForAnswer(() => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer(saved(8));
    });

    await openReview(server);
    await takeBack();
    await finish();
    expect(screen.getByText(PAGE_WORDS.saved)).toBeDefined();
    shows(TAKEN_BACK, { revision: 8 });
    await press(button(PAGE_WORDS.tryAgain));

    expect(buttonsIn()).toEqual(["Clear", "Clear", "Don't clear"]);
    expect(startsOnPress()).toBe(true);
  });

  it("reads the import again while it is older than a saved Clear", async () => {
    shows(company(OFFERED));
    server.on("POST clear", () => answer(saved(8)));
    await openReview(server);
    await pressFocused(clearButton("Clear"));
    await pass(3000);
    expect(buttonsIn()).toEqual(["Clear"]);
    shows(company(ADDED), { revision: 8 }, true);
    await pass(1000);

    expect(buttonsIn()).toEqual(["Don't clear"]);
    expect(button(REVIEW_WORDS.checkAgain)).toBeDefined();
  });

  it("reads the import again while it is older than a saved choice", async () => {
    shows(company(OFFERED));
    server.on("POST mode", () => answer(saved(8)));
    await openReview(server);
    await choose(MOBILE, "Ignore");
    shows(company(OFFERED), { revision: 8 }, true);
    await pass(2000);

    expect(button(REVIEW_WORDS.checkAgain)).toBeDefined();
  });

  const chooseUnread = async () => {
    shows(company(OFFERED));
    server.on("POST mode", () => {
      server.on("GET", () => refuse("temporarily_unavailable"));

      return answer(saved(8));
    });
    await openReview(server);
    await choose(MOBILE, "Ignore");
    await pass(5000);
    server.on("POST clear", () => answer(saved(9)));
  };

  it("waits with a Clear on a page that is older than a saved choice", async () => {
    await chooseUnread();
    await pressFocused(clearButton("Clear"));
    expect(server.askedFor("POST clear")).toEqual([]);
    expect(waitsIn("Clear", COMPANY)).toBe(true);
    shows(company(OFFERED), { revision: 8 });
    await press(button(PAGE_WORDS.tryAgain));
    await pressFocused(clearButton("Clear"));

    expect(server.askedFor("POST clear")).toMatchObject([
      { sent: { column: 2, action: "add", expectedRevision: 8 } },
    ]);
  });

  it("holds a Clear back while a choice on this step isn't saved", async () => {
    shows(company(OFFERED));
    server.on("POST mode", () => refuse("temporarily_unavailable"));
    await openReview(server);
    await choose(MOBILE, "Ignore");
    await pass(5000);
    expect(waitsIn("Clear", COMPANY)).toBe(true);
    await pressFocused(clearButton("Clear"));

    expect(server.askedFor("POST clear")).toEqual([]);
    expect(section().textContent).not.toContain(CLEAR_NOTES.notSaved);
  });

  it("says when a Clear got no answer, and sends the same one again", async () => {
    shows(company(OFFERED));
    server.on("POST clear", () => refuse("temporarily_unavailable"));
    await openReview(server);
    await pressFocused(clearButton("Clear"));
    await pass(5000);
    expect(screen.getByText(PAGE_WORDS.notKnown)).toBeDefined();
    expect(waitsIn("Clear", COMPANY)).toBe(false);
    await lookAtColumns();
    expect(section().textContent).toContain(PAGE_WORDS.notKnown);
    expect(isNoted()).toBe(false);

    server.on("POST clear", () => answer(saved(8)));
    await pressFocused(clearButton("Clear"));
    const sent = server.askedFor("POST clear").map((each) => each.sent);

    await pass(1500);
    expect(section().textContent).not.toContain(PAGE_WORDS.notKnown);
    expect(
      screen.queryAllByRole("alert").map(({ textContent }) => textContent),
    ).toEqual([""]);
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent.map(({ operationId }) => operationId)).size).toBe(1);
  });

  it.each<[string, number, () => Promise<void>]>([
    [
      "another column",
      7,
      async () => {
        await pressFocused(clearButton("Don't clear", {}, CITY));
      },
    ],
    [
      "another action",
      7,
      async () => {
        await confirmIn(MOBILE, 2);
      },
    ],
    [
      "a newer import",
      8,
      async () => {
        await takeBack();
      },
    ],
  ])(
    "sends a Clear for %s as a new one after one without an answer",
    async (_what, revision, pressAgain) => {
      const columns = threeClears(OFFERED, counted(2), CONFIRMED);

      shows(columns);
      server.on("POST clear", () => refuse("temporarily_unavailable"));
      await openReview(server);
      await takeBack();
      await pass(5000);
      const before = server.askedFor("POST clear").map((each) => each.sent);
      shows(columns, { revision });
      await readAgain();
      server.on("POST clear", () => answer(saved(9)));
      await pressAgain();

      const last = server.askedFor("POST clear").at(-1)?.sent;

      expect(last).toMatchObject({ expectedRevision: revision });
      expect(before.map(({ operationId }) => operationId)).not.toContain(
        last?.operationId,
      );
    },
  );

  it.each([
    "clear_not_held",
    "clear_not_confirmed",
    "column_cannot_clear",
    "changed_elsewhere",
    "access_refused",
  ] as const)("reads the import again after %s", async (code) => {
    shows(company(OFFERED));
    server.on("POST clear", () => {
      shows(company(null));

      return refuse(code);
    });
    await openReview(server);
    await pressFocused(clearButton("Clear"));

    expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();
    expect(buttonsIn()).toEqual([]);
    expect(document.activeElement).toBe(radio(COMPANY, "Fill empty only"));
    expect(server.askedFor("POST clear")).toHaveLength(1);
  });
});
