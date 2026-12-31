// @vitest-environment jsdom

import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ColumnMode } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import type { ImportAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  MODE_NAMES,
  MODE_NOTES,
  MODE_WORDS,
  REPLACE_WORDS,
  REVIEW_WORDS,
  STEP_WORDS,
  valuesWillChange,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  answer,
  button,
  importWith,
  openReview,
  pass,
  press,
  readAgain,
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
