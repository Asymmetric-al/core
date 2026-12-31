// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  ImportAnswer,
  ImportColumnAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { answerSave, readSave, TOO_LATE } from "./draft-saves-fixture";
import type { DraftSave } from "./draft-saves-fixture";
import { readFile } from "./file-fixture";
import { ID, importWith } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const REASON = "Order numbers of the bookshop";

const NOT_SAVED =
  "Your choices are still here, but they aren't saved. Save them now or show the saved choices.";

const NO_ANSWER = "We didn't get an answer";
const SAVED = "Your choices are saved.";

const DOUBT = {
  happened: "Row 3 holds a value that looks like a card number.",
  nextStep: "Leave this column out unless you know it's something else.",
};

const field = (key: string, label: string) => ({
  key,
  label,
  required: false,
  address: false,
  kind: "text" as const,
  blankTokens: ["N/A"],
});

const column = (
  number: number,
  header: string,
  proposed: string | null,
  more: Partial<ImportColumnAnswer> = {},
): ImportColumnAnswer => ({
  column: number,
  header,
  empty: false,
  proposed,
  examples: [],
  field: null,
  ...more,
});

const DRAFT = importWith(
  {},
  {
    status: { code: "checking_file", label: "Checking file" },
    groups: [],
    plan: null,
    revision: 3,
    prepared: {
      file: readFile(),
      fields: [
        field("first_name", "First name"),
        field("email", "Email"),
        field("notes", "Notes"),
      ],
      picked: null,
      lockedFields: [],
      mapping: {
        headerRow: 1,
        separator: ",",
        sheet: null,
        confirmed: false,
        fileId: "file-1",
        version: 1,
        columns: [
          column(1, "Given name", "first_name"),
          column(2, "Mail", "email"),
          column(3, "Orders", "notes", { doubt: DOUBT }),
        ],
      },
    },
  },
);

const NO_COLUMNS: ImportAnswer = {
  ...DRAFT,
  prepared: DRAFT.prepared && { ...DRAFT.prepared, mapping: null },
};

interface Asked {
  readonly address: string;
  readonly body: string;
}

let view: ImportAnswer;
let asked: Asked[];
let next: (() => Promise<Response> | Response)[];

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (shown = view) => {
  view = shown;
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={shown.hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};

const reopen = async () => {
  cleanup();
  await open();
};

const card = (name: string) => screen.getByRole("group", { name });

const radio = (name: string, choice: string) =>
  within(card(name)).getByRole("radio", { name: choice });

const isChosen = (name: string, choice: string) =>
  radio(name, choice).getAttribute("aria-checked") === "true";

const choose = async (name: string, choice: string) => {
  fireEvent.click(radio(name, choice));
  await pass();
};

const press = async (name: RegExp | string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass();
};

const reasonField = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Why it's something else",
  });

const write = async (text: string) => {
  fireEvent.change(reasonField(), { target: { value: text } });
  await pass();
};

const leaveField = async () => {
  fireEvent.blur(reasonField());
  await pass();
};

const saves = (address = "PATCH columns"): DraftSave[] =>
  asked.flatMap((each) =>
    each.address === address
      ? [readSave(address.replace("PATCH ", ""), each.body)]
      : [],
  );

const sentIn = (address?: string) =>
  saves(address).map(({ expectedRevision, choices, picked }) => [
    expectedRevision,
    choices?.columns.map((each) => each.column) ?? picked,
  ]);

const alertText = () =>
  screen
    .queryAllByRole("alert")
    .filter((alert) => alert.closest("[data-column]") === null)
    .map(({ textContent }) => textContent)
    .join(" ");

const status = () =>
  [...document.querySelectorAll('p[role="status"]')]
    .map(({ textContent }) => textContent)
    .join(" ");

const refuse = (code: OutcomeCode) => {
  const { reason, nextStep, status: httpStatus } = OUTCOMES[code];

  return Response.json(
    { error: reason, code, nextStep },
    { status: httpStatus },
  );
};

const theirs = (
  change: (each: ImportColumnAnswer) => ImportColumnAnswer = (each) => each,
): ImportAnswer => {
  const { prepared } = view;

  if (!prepared?.mapping) {
    throw new Error("No columns to change.");
  }

  return {
    ...view,
    revision: view.revision + 1,
    prepared: {
      ...prepared,
      mapping: {
        ...prepared.mapping,
        columns: prepared.mapping.columns.map(change),
      },
    },
  };
};

const leftOut = (number: number) => (each: ImportColumnAnswer) =>
  each.column === number
    ? {
        ...each,
        field: null,
        chosen: undefined,
        reason: "not_needed" as const,
        rules: undefined,
      }
    : each;

beforeEach(() => {
  vi.useFakeTimers();
  view = DRAFT;
  asked = [];
  next = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const place = pathname.split(ID).at(-1)?.slice(1) ?? "";
    const address = `${init?.method ?? "GET"} ${place}`.trim();
    asked.push({ address, body: z.string().catch("").parse(init?.body) });
    await Promise.resolve();

    if (address === "GET file") {
      return Response.json({
        separator: ",",
        rows: [1, 2].map((row) => ({ row, cells: ["a", "b"], count: 2 })),
      });
    }

    if (init?.method === "PATCH") {
      const reply = next.shift();

      if (reply !== undefined) {
        return await reply();
      }

      const { response, view: after } = answerSave(
        view,
        place,
        z.string().parse(init.body),
      );

      view = after;

      return response;
    }

    if (init?.method === "POST") {
      view = { ...view, revision: view.revision + 1 };

      return Response.json({ importId: ID, revision: view.revision });
    }

    return Response.json(view);
  });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2566 each finished choice is saved", () => {
  it("one after the other, each on the newest version", async () => {
    await open();
    const first = Promise.withResolvers<undefined>();
    next.push(async () => {
      await first.promise;

      const { response, view: after } = answerSave(
        view,
        "columns",
        asked.findLast(({ address }) => address === "PATCH columns")?.body ??
          "",
      );

      view = after;

      return response;
    });
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");

    expect(sentIn()).toEqual([[3, [1]]]);
    expect(status()).toContain("Saving your choices…");

    first.resolve(undefined);
    await pass();

    expect(sentIn()).toEqual([
      [3, [1]],
      [4, [2]],
    ]);
    expect(new Set(saves().map(({ operationId }) => operationId)).size).toBe(2);
    expect(status()).toContain(SAVED);

    await reopen();
    expect(isChosen("Given name", "Use as First name")).toBe(true);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
  });

  it("only once it is finished, and a typed reason when the person leaves the field", async () => {
    await open();
    await choose("Mail", "Leave out");
    await choose("Orders", "This is something else");
    await write("Order num");
    await write(REASON);
    expect(saves()).toEqual([]);
    expect(status()).not.toContain(SAVED);

    await leaveField();
    expect(saves()).toMatchObject([
      {
        expectedRevision: 3,
        choices: {
          columns: [{ column: 3, rules: { override: { reason: REASON } } }],
        },
      },
    ]);
    expect(reasonField().value).toBe(REASON);
    expect(status()).not.toContain(SAVED);

    await choose("Mail", "We don't need it in Asym");
    expect(sentIn()).toEqual([
      [3, [3]],
      [4, [2]],
    ]);
    expect(status()).toContain(SAVED);

    await reopen();
    expect(reasonField().value).toBe(REASON);
    expect(isChosen("Mail", "We don't need it in Asym")).toBe(true);
  });

  it("keeps the focus where the person is", async () => {
    await open();
    const choice = radio("Mail", "Use as Email");
    choice.focus();
    await choose("Mail", "Use as Email");
    await pass(6000);

    expect(view.revision).toBe(4);
    expect(document.activeElement).toBe(radio("Mail", "Use as Email"));
  });

  it("sends a choice again as the same request when its answer was lost", async () => {
    await open();
    next.push(() => {
      throw new TypeError("Failed to fetch");
    });
    await choose("Mail", "Use as Email");
    await pass(3000);

    expect(sentIn()).toEqual([
      [3, [2]],
      [3, [2]],
    ]);
    expect(new Set(saves().map(({ operationId }) => operationId)).size).toBe(1);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("says that nobody answered, keeps the choice, and saves it when asked", async () => {
    await open();
    next.push(
      ...Array.from({ length: 4 }, () => () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await choose("Mail", "Use as Email");
    await pass(10_000);

    expect(alertText()).toContain(NO_ANSWER);
    expect(alertText()).toContain(NOT_SAVED);
    expect(status()).toContain("Not saved yet.");
    expect(isChosen("Mail", "Use as Email")).toBe(true);

    const attempts = saves().length;

    await press("Save my choices");
    expect(saves()).toHaveLength(attempts + 1);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("shows a refused choice at its column, and goes on with the others", async () => {
    await open();
    next.push(() => refuse("field_not_editable"));
    await choose("Given name", "Use as First name");

    expect(card("Given name").textContent).toContain(
      OUTCOMES.field_not_editable.reason,
    );
    expect(isChosen("Given name", "Use as First name")).toBe(true);
    await choose("Mail", "Use as Email");

    expect(sentIn()).toEqual([
      [3, [1]],
      [3, [2]],
    ]);
    expect(status()).toContain("Not saved yet.");

    await choose("Given name", "Leave out");
    await choose("Given name", "We don't need it in Asym");
    expect(sentIn().at(-1)).toEqual([4, [1]]);
    expect(card("Given name").textContent).not.toContain(
      OUTCOMES.field_not_editable.reason,
    );
    expect(status()).toContain(SAVED);
  });

  it("holds every choice when nothing can be saved, and saves them when asked", async () => {
    await open();
    next.push(() => refuse("not_switched_on"));
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");

    expect(sentIn()).toEqual([[3, [1]]]);
    expect(alertText()).toContain(OUTCOMES.not_switched_on.reason);
    expect(alertText()).toContain(NOT_SAVED);

    await press("Save my choices");
    expect(sentIn()).toEqual([
      [3, [1]],
      [3, [1]],
      [4, [2]],
    ]);
    expect(status()).toContain(SAVED);
  });
});

describe("#2566 two people on one draft", () => {
  it("refuses the later choice, says who and when, and keeps it until it is saved again", async () => {
    await open();
    view = theirs(leftOut(2));
    await choose("Mail", "Use as Email");

    expect(alertText()).toContain(TOO_LATE);
    expect(alertText()).toContain(NOT_SAVED);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(card("Mail").textContent).toContain("Not saved yet.");
    expect(card("Mail").textContent).toContain(
      "Saved choice: Leave out, We don't need it in Asym.",
    );
    expect(card("Given name").textContent).not.toContain("Not saved yet.");

    await pass(20_000);
    expect(sentIn()).toEqual([[3, [2]]]);
    expect(view.prepared?.mapping?.columns[1]?.field).toBeNull();

    await press("Save my choices");
    expect(sentIn()).toEqual([
      [3, [2]],
      [4, [2]],
    ]);
    expect(alertText()).not.toContain(TOO_LATE);
    expect(view.prepared?.mapping?.columns[1]?.field).toBe("email");
    expect(status()).toContain(SAVED);
  });

  it("holds the later choices too, and saves them after the refused one", async () => {
    await open();
    view = theirs(leftOut(1));
    await choose("Mail", "Use as Email");
    await choose("Orders", "Leave out");
    await choose("Orders", "We aren't sure what it holds");

    expect(sentIn()).toEqual([[3, [2]]]);
    expect(isChosen("Given name", "We don't need it in Asym")).toBe(true);

    await press("Save my choices");
    expect(sentIn()).toEqual([
      [3, [2]],
      [4, [2]],
      [5, [3]],
    ]);
  });

  it("shows the saved choices when the person takes them", async () => {
    await open();
    view = theirs(leftOut(2));
    await choose("Mail", "Use as Email");
    await press("Show the saved choices");

    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(alertText()).toBe("");
    expect(saves()).toHaveLength(1);
    expect(document.activeElement).not.toBe(document.body);

    await choose("Given name", "Use as First name");
    expect(sentIn().at(-1)).toEqual([4, [1]]);
  });

  it("does not write over a colleague's choice that arrives while the person is typing", async () => {
    await open();
    await choose("Orders", "This is something else");
    await write(REASON);
    view = theirs(leftOut(3));
    await pass(6000);

    expect(reasonField().value).toBe(REASON);
    expect(alertText()).toContain("Somebody changed these choices meanwhile.");

    await leaveField();
    expect(saves()).toEqual([]);

    await press("Save my choices");
    expect(sentIn()).toEqual([[4, [3]]]);
  });

  it("shows a colleague's other choices as they come in, and keeps what the person types", async () => {
    await open();
    await choose("Orders", "This is something else");
    await write(REASON);
    view = theirs(leftOut(1));
    await pass(6000);

    expect(isChosen("Given name", "We don't need it in Asym")).toBe(true);
    expect(reasonField().value).toBe(REASON);
    expect(alertText()).not.toContain("Somebody changed");

    await leaveField();
    expect(sentIn()).toEqual([[4, [3]]]);
  });
});

describe("#2566 a colleague confirms another row of names", () => {
  const KEPT =
    "Your earlier choices aren't saved. They stay here until you close them.";

  const remapped = (
    columns: readonly ImportColumnAnswer[],
    more: Partial<ImportAnswer> = {},
  ): ImportAnswer => {
    const { prepared } = view;

    if (!prepared?.mapping) {
      throw new Error("No columns to replace.");
    }

    return {
      ...view,
      ...more,
      revision: view.revision + 1,
      prepared: {
        ...prepared,
        mapping: {
          ...prepared.mapping,
          headerRow: (prepared.mapping.headerRow ?? 0) + 1,
          version: 2,
          columns: [...columns],
        },
      },
    };
  };

  const giveReason = async () => {
    await choose("Orders", "This is something else");
    await write(REASON);
  };

  const kept = () => screen.queryByRole("region", { name: "Your choices" });

  it("keeps the refused reason, and saves it when the person uses it again", async () => {
    await open();
    await giveReason();
    view = remapped([
      column(1, "First", "first_name"),
      column(2, "Mail", "email"),
      column(3, "Orders", "notes", { doubt: DOUBT }),
    ]);
    await leaveField();

    expect(alertText()).toContain(TOO_LATE);
    expect(alertText()).toContain(KEPT);
    expect(kept()?.textContent).toContain("Orders");
    expect(kept()?.textContent).toContain(REASON);
    expect(sentIn()).toEqual([[3, [3]]]);

    await press("Use my choices again");
    expect(sentIn()).toEqual([
      [3, [3]],
      [4, [3]],
    ]);
    expect(view.prepared?.mapping?.columns[2]?.rules?.override?.reason).toBe(
      REASON,
    );
    expect(kept()).toBeNull();
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("shows a reason for reading when its column is gone, until the person closes it", async () => {
    await open();
    await giveReason();
    view = remapped([
      column(1, "Orders", "first_name"),
      column(2, "Mail", "email"),
      column(3, "Total", null),
    ]);
    await leaveField();

    expect(kept()?.textContent).toContain(REASON);
    expect(kept()?.textContent).toContain(
      "This doesn't fit the columns there are now:",
    );
    expect(
      screen.queryByRole("button", { name: "Use my choices again" }),
    ).toBeNull();

    await choose("Mail", "Use as Email");
    await pass(20_000);
    expect(kept()?.textContent).toContain(REASON);

    view = remapped([column(1, "Orders", null), column(2, "Post", "email")]);
    await pass(6000);
    expect(kept()?.textContent).toContain(REASON);

    await press("Close my choices");
    expect(kept()).toBeNull();
  });

  it("uses again only what fits, and keeps the rest", async () => {
    await open();
    await choose("Orders", "This is something else");
    await write(REASON);
    await choose("Mail", "Leave out");
    view = remapped([
      column(1, "Given name", "first_name"),
      column(2, "Mail", "email"),
      column(3, "Total", null),
    ]);
    await pass(6000);

    expect(kept()?.textContent).toContain("Mail: Leave out");
    await press("Use my choices again");

    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(kept()?.textContent).not.toContain("Mail");
    expect(kept()?.textContent).toContain(REASON);
  });

  it("does not offer a field that another column has now", async () => {
    await open();
    await choose("Mail", "Leave out");
    await giveReason();
    view = remapped([
      column(1, "Given name", "notes", { field: "notes" }),
      column(2, "Mail", "email"),
      column(3, "Orders", "notes", { doubt: DOUBT }),
    ]);
    await pass(6000);
    await press("Use my choices again");

    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(sentIn().flatMap(([, columns]) => columns)).not.toContain(3);
    expect(kept()?.textContent).toContain(REASON);
  });

  it("keeps them on screen when the file was replaced", async () => {
    await open();
    await giveReason();
    view = {
      ...view,
      revision: 4,
      prepared: view.prepared && {
        ...view.prepared,
        file: readFile({ id: "3f0e8c1a-6c8d-4a77-9d3c-52f0f3a9b7d2" }),
        mapping: null,
      },
    };
    await pass(6000);

    expect(kept()?.textContent).toContain(REASON);
  });

  it("does not show typed text while values are hidden", async () => {
    await open();
    await giveReason();
    view = remapped([column(1, "Orders", null)], { hidden: true });
    await pass(6000);

    expect(kept()?.textContent).toContain("Orders");
    expect(document.body.textContent).not.toContain(REASON);
  });
});

describe("#2566 the row of names and the separator", () => {
  const picked = () =>
    saves("PATCH header-row").map((each) => [
      each.expectedRevision,
      each.picked,
    ]);

  const isRow = (name: string) =>
    screen.getByRole("radio", { name }).getAttribute("aria-checked") === "true";

  it("are saved when they are picked, and found again", async () => {
    await open(NO_COLUMNS);
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();

    expect(picked()).toEqual([[3, { headerRow: 2, separator: "," }]]);
    expect(status()).toContain(SAVED);

    await reopen();
    expect(isRow("Row 2")).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: "Semicolon" }));
    await pass();
    expect(picked().at(-1)).toEqual([4, { separator: ";" }]);

    await reopen();
    expect(isRow("Semicolon")).toBe(true);
  });

  it("give way to a colleague's later pick on the next look", async () => {
    await open(NO_COLUMNS);
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();
    expect(isRow("Row 2")).toBe(true);

    view = {
      ...view,
      revision: view.revision + 1,
      prepared: view.prepared && {
        ...view.prepared,
        picked: { headerRow: 1, separator: "," },
      },
    };
    await pass(6000);

    expect(isRow("Row 1")).toBe(true);
    expect(isRow("Row 2")).toBe(false);
    expect(picked()).toHaveLength(1);
  });

  it("stay on screen when they come too late", async () => {
    await open(NO_COLUMNS);

    view = {
      ...view,
      revision: 4,
      prepared: view.prepared && {
        ...view.prepared,
        picked: { headerRow: 1, separator: "," },
      },
    };
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();

    expect(alertText()).toContain(TOO_LATE);
    expect(isRow("Row 2")).toBe(true);

    await press("Save my choices");
    expect(picked()).toEqual([
      [3, { headerRow: 2, separator: "," }],
      [4, { headerRow: 2, separator: "," }],
    ]);
    expect(alertText()).toBe("");
  });

  const afterAnotherRead = async (
    choice: string,
    changes: Parameters<typeof readFile>[0] = {},
  ) => {
    await open(NO_COLUMNS);
    view = {
      ...view,
      revision: 4,
      prepared: view.prepared && {
        ...view.prepared,
        file: readFile({ readRevision: 2, ...changes }),
        picked: { headerRow: 1, separator: changes.separator ?? "," },
      },
    };
    fireEvent.click(screen.getByRole("radio", { name: choice }));
    await pass();
  };

  const earlier = () =>
    screen.queryByRole("region", { name: "Your earlier file choice" });

  it.each([
    ["Row 2", { headerRow: 2, separator: "," }],
    ["Semicolon", { separator: ";" }],
  ] as const)(
    "keeps a refused %s apart after another read until it is used again",
    async (choice, saved) => {
      await afterAnotherRead(choice);
      expect(alertText()).toContain(TOO_LATE);
      expect(earlier()?.textContent).toContain(choice);
      expect(isRow("Row 1")).toBe(true);
      expect(isRow("Comma")).toBe(true);
      await pass(6000);
      expect(picked()).toEqual([[3, saved]]);
      await press("Use my file choice again");
      expect(picked()).toEqual([
        [3, saved],
        [4, saved],
      ]);
      expect(isRow(choice)).toBe(true);
      expect(earlier()).toBeNull();
      expect(alertText()).toBe("");
      expect(document.activeElement).not.toBe(document.body);
    },
  );

  it.each([
    ["a different file", { id: "3f0e8c1a-6c8d-4a77-9d3c-52f0f3a9b7d2" }],
    ["a different separator", { separator: ";" }],
  ] as const)(
    "keeps a refused row for reading only with %s",
    async (_, changes) => {
      await afterAnotherRead("Row 2", changes);
      expect(earlier()?.textContent).toContain("Row 2");
      expect(earlier()?.textContent).toContain("Comma");
      expect(
        screen.queryByRole("button", { name: "Use my file choice again" }),
      ).toBeNull();
      await press("Close my file choice");
      expect(earlier()).toBeNull();
      expect(alertText()).toBe("");
      expect(document.activeElement).not.toBe(document.body);
      expect(isRow("Row 1")).toBe(true);
      expect(picked()).toHaveLength(1);
    },
  );

  it("give way to the saved ones when the person takes them", async () => {
    await open(NO_COLUMNS);

    view = {
      ...view,
      revision: 4,
      prepared: view.prepared && {
        ...view.prepared,
        picked: { headerRow: 1, separator: "," },
      },
    };
    fireEvent.click(screen.getByRole("radio", { name: "Row 2" }));
    await pass();
    await press("Show the saved choices");

    expect(isRow("Row 1")).toBe(true);
    expect(alertText()).toBe("");
    expect(picked()).toHaveLength(1);
  });
});

describe("#2566 a picked reading that differs from the checked one", () => {
  const CHANGED =
    "The row of names or the separator was changed after this check.";

  const BACK = "Go back to what was checked";
  const FINISH = "Finish the File step";
  const CONFIRM = "Add 3 people";

  const checked = (changes: Partial<ImportAnswer> = {}): ImportAnswer =>
    importWith(
      { new: 3 },
      {
        revision: 6,
        confirm: CONFIRM,
        prepared: DRAFT.prepared && {
          ...DRAFT.prepared,
          mapping: DRAFT.prepared.mapping && {
            ...DRAFT.prepared.mapping,
            headerRow: 2,
            confirmed: true,
          },
        },
        ...changes,
      },
    );

  const pickedAnother = (changes: Partial<ImportAnswer> = {}) => {
    const { prepared } = checked();

    return checked({
      revision: 7,
      confirm: null,
      readingChanged: true,
      cannotConfirm: {
        happened: CHANGED,
        nextStep: "Finish the File step, or go back to what was checked.",
      },
      prepared: prepared && {
        ...prepared,
        picked: { headerRow: 1, separator: "," },
      },
      ...changes,
    });
  };

  const button = (name: string) => screen.queryByRole("button", { name });

  it("offers two ways on instead of Confirm", async () => {
    await open(pickedAnother());

    expect(alertText()).toContain(CHANGED);
    expect(button(CONFIRM)).toBeNull();
    expect(button("Check the rows again")).toBeNull();

    await press(FINISH);
    expect(
      screen.getByRole("radio", { name: "Row 1" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(asked.filter(({ address }) => !address.startsWith("GET"))).toEqual(
      [],
    );
  });

  it("opens Confirm again when the person goes back to the checked reading", async () => {
    await open(pickedAnother());
    next.push(() => {
      view = checked({ revision: 8 });

      return Response.json({ importId: ID, revision: 8 });
    });
    await press(BACK);

    expect(sentIn("PATCH header-row")).toEqual([
      [7, { headerRow: 2, separator: "," }],
    ]);
    expect(button(CONFIRM)).not.toBeNull();
    expect(alertText()).toBe("");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("shows the two ways when the server refuses a check because of it", async () => {
    await open(checked());
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await Promise.resolve();
      view = pickedAnother();

      return refuse("check_out_of_date");
    });
    await press(CONFIRM);

    expect(alertText()).toContain(CHANGED);
    expect(button(BACK)).not.toBeNull();
    expect(button(CONFIRM)).toBeNull();
    expect(button("Check the rows again")).toBeNull();
  });

  it("only says whom to ask to a person who can't prepare imports", async () => {
    const nextStep = "Ask a person who prepares imports to finish it.";

    await open(
      pickedAnother({
        cannotConfirm: { happened: CHANGED, nextStep },
        prepared: null,
      }),
    );

    expect(alertText()).toContain(`${CHANGED}${nextStep}`);
    expect(button(BACK)).toBeNull();
    expect(button(FINISH)).toBeNull();
    expect(button(CONFIRM)).toBeNull();
  });
});

describe("#2566 who did what", () => {
  const entry = (who: string, did: string, hour: number) => ({
    who,
    did,
    revision: hour,
    when: `1 May 2027, 0${hour}:00`,
    at: `2027-05-01T0${hour}:00:00Z`,
  });

  const history = [
    entry("Maria Lopez", "Chose what the columns hold", 5),
    entry("You", "Confirmed the header row", 4),
    entry("Name not available", "Confirmed the letters", 3),
    entry("Tom Okoro", "Chose a file", 2),
    entry("Tom Okoro", "Created this import", 1),
  ];

  it("lists the newest steps, and the earlier ones when asked", async () => {
    await open({ ...DRAFT, history });

    const region = screen.getByRole("region", { name: "Who did what" });

    const listed = () =>
      within(region)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent);

    expect(listed()).toEqual([
      "Maria Lopez: Chose what the columns hold1 May 2027, 05:00",
      "You: Confirmed the header row1 May 2027, 04:00",
      "Name not available: Confirmed the letters1 May 2027, 03:00",
    ]);

    await press("Earlier steps");
    expect(listed()).toHaveLength(5);
  });

  it("shows no list when there is nothing to tell", async () => {
    await open();
    expect(screen.queryByRole("region", { name: "Who did what" })).toBeNull();
  });

  it("says in Review why it was built again", async () => {
    const rebuilt =
      "Asym built this review again because another file was chosen.";

    await open(importWith({ new: 1 }, { rebuilt }));
    expect(screen.getByText(rebuilt)).toBeDefined();
  });
});
