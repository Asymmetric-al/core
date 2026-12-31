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
import { answerSave } from "./draft-saves-fixture";
import { readFile } from "./file-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const TOKENS = ["N/A", "?", "-"];
const SAID = { at: "2027-05-01T02:00:00Z", day: "April 30, 2027" };

type PreparedAnswer = NonNullable<ImportAnswer["prepared"]>;

type FieldKind = Pick<PreparedAnswer["fields"][number], "kind">;

const field = (
  column: number,
  header: string,
  kind: string,
  more: Partial<ImportColumnAnswer> = {},
): ImportColumnAnswer & FieldKind => ({
  column,
  header,
  empty: false,
  proposed: header,
  field: null,
  examples: [],
  kind,
  ...more,
});

const DOUBT = {
  happened: "Row 3 holds a value that looks like a card number.",
  nextStep: "Leave this column out unless you know it's something else.",
};

const datesWith = (
  proposed: "day_first" | null,
  differs: boolean,
  choices: readonly (readonly [
    "day_first" | "month_first" | "year_first",
    string,
    string | null,
    string | null,
    number,
  ])[],
): NonNullable<ImportColumnAnswer["dates"]> => ({
  proposed,
  readable: 4,
  differs,
  choices: choices.map(([format, label, cell, reads, unread]) => ({
    format,
    label,
    cell,
    reads,
    unread,
  })),
});

const DAY_OR_MONTH = field(1, "Birthday", "date", {
  dates: datesWith(null, true, [
    ["day_first", "Day first", "03/04/2019", "3 April 2019", 0],
    ["month_first", "Month first", "03/04/2019", "4 March 2019", 1],
  ]),
});

const ONE_WAY = field(1, "Birthday", "date", {
  dates: datesWith("day_first", false, [
    ["day_first", "Day first", "25/12/1999", "25 December 1999", 0],
  ]),
});

const importWith = (
  columns: readonly (ImportColumnAnswer & FieldKind)[],
  more: Partial<PreparedAnswer> = {},
  view: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  id: ID,
  hidden: false,
  startedBy: "Grace Field",
  history: [],
  rebuilt: null,
  followOnly: false,
  name: "People import",
  kind: "People import",
  status: { code: "draft", label: "Draft" },
  revision: 3,
  confirmed: false,
  check: null,
  groups: [],
  plan: null,
  outcomes: {
    written: 0,
    notWritten: 0,
    filledIn: 0,
    notFilledIn: 0,
    kept: 0,
    allKept: 0,
  },
  whatChanged: null,
  accessEnds: null,
  end: null,
  confirmUnchecked: false,
  leftOut: [],
  notWritten: [],
  cannotConfirm: null,
  confirmNote: null,
  confirm: null,
  notice: null,
  prepared: {
    file: readFile(),
    fields: columns.flatMap(({ header, proposed, kind }) =>
      proposed === null
        ? []
        : [
            {
              key: header,
              label: header,
              required: false,
              address: false,
              kind,
              blankTokens: TOKENS,
            },
          ],
    ),
    picked: null,
    lockedFields: [],
    mapping: {
      headerRow: 1,
      separator: ",",
      sheet: null,
      confirmed: false,
      columns: [...columns],
    },
    ...more,
  },
  ...view,
});

const sentBody = z.looseObject({ columns: z.array(z.unknown()) });

let view: ImportAnswer;
let sent: unknown[];

const pass = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(50);
  });
};

const open = async (shown: ImportAnswer) => {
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

const click = async (kind: "button" | "checkbox" | "radio", name: string) => {
  fireEvent.click(screen.getByRole(kind, { name }));
  await pass();
};

const save = async () => await click("button", "Check the rows");

const isChosen = (name: string) =>
  screen.getByRole("radio", { name }).getAttribute("aria-checked");

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    if (init?.method === "PATCH") {
      const { response, view: next } = answerSave(
        view,
        pathname,
        z.string().parse(init.body),
      );

      view = next;

      return await Promise.resolve(response);
    }

    if (pathname.endsWith("/columns")) {
      const body = z.string().parse(init?.body);
      sent.push(sentBody.parse(JSON.parse(body)).columns);
    }

    return await Promise.resolve(
      Response.json(
        init?.method === "POST"
          ? { importId: ID, revision: view.revision + 1 }
          : view,
      ),
    );
  });
});

afterEach(async () => {
  cleanup();
  await pass();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2559 dates on the Columns step", () => {
  it("chooses nothing for dates that can be read two ways, and saves nothing until the person has chosen", async () => {
    await open(importWith([DAY_OR_MONTH]));
    await click("radio", "Use as Birthday");

    expect(isChosen("Day first")).toBe("false");
    expect(isChosen("Month first")).toBe("false");
    expect(
      screen.getByText("03/04/2019 is read as 3 April 2019"),
    ).toBeDefined();
    expect(
      screen.getByText(
        "03/04/2019 is read as 4 March 2019. Can't read 1 of 4 dates.",
      ),
    ).toBeDefined();
    await save();

    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Day first" }),
    );
    expect(
      document.querySelector('[data-slot="field-error"]')?.textContent,
    ).toBe("Choose the way that fits your file.");
    await click("radio", "Month first");
    expect(document.querySelector('[data-slot="field-error"]')).toBeNull();
    await save();

    expect(sent).toEqual([
      [{ column: 1, field: "Birthday", rules: { dateFormat: "month_first" } }],
    ]);
  });

  it("proposes the only way, with a real cell of the file", async () => {
    await open(importWith([ONE_WAY]));
    expect(screen.queryByRole("radio", { name: "Day first" })).toBeNull();
    await click("radio", "Use as Birthday");

    expect(isChosen("Day first")).toBe("true");
    expect(
      screen.getByText("25/12/1999 is read as 25 December 1999"),
    ).toBeDefined();
  });
});

describe("#2559 what the Columns step says about dates", () => {
  const mixed = datesWith(null, false, [
    ["year_first", "Year first", "2019-04-03", "3 April 2019", 1],
    ["day_first", "Day first", "25/12/2019", "25 December 2019", 3],
  ]);

  it("tells mixed formats from dates that can be read two ways", async () => {
    await open(importWith([field(1, "Birthday", "date", { dates: mixed })]));
    await click("radio", "Use as Birthday");

    expect(
      screen.getByText(/^This column holds more than one date format\./)
        .textContent,
    ).toBe(
      "This column holds more than one date format. Rows with another format than yours will need fixing. Choose the way that fits your file.",
    );
    expect(screen.queryByText(/more than one way/)).toBeNull();
  });

  it("says once what to choose when the choice is missing", async () => {
    await open(importWith([DAY_OR_MONTH]));
    await click("radio", "Use as Birthday");
    await save();

    expect(
      screen.getAllByText(/Choose the way that fits your file\./),
    ).toHaveLength(1);
  });

  it("keeps the counts and no example while values are hidden", async () => {
    const dates = datesWith(null, true, [
      ["day_first", "Day first", null, null, 0],
      ["month_first", "Month first", null, null, 1],
    ]);

    await open(
      importWith(
        [field(1, "Birthday", "date", { dates })],
        {},
        { hidden: true },
      ),
    );
    await click("radio", "Use as Birthday");
    expect(screen.getByText("Can't read 1 of 4 dates.")).toBeDefined();
  });

  it("says what to do with a column without a full date", async () => {
    const dates = datesWith(null, false, []);
    await open(importWith([field(1, "Birthday", "date", { dates })]));
    await click("radio", "Use as Birthday");
    expect(
      screen.getByText(
        "We found no full date in this column. Leave this column out, or write full dates in your file.",
      ),
    ).toBeDefined();
  });
});

describe("#2559 phone numbers on the Columns step", () => {
  it("asks for the country when the ministry has none on record", async () => {
    await open(importWith([field(1, "Phone", "phone")]));
    await click("radio", "Use as Phone");
    await save();

    const country = screen.getByRole("combobox", {
      name: /^Country of these phone numbers/,
    });

    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(country);
    expect(country.getAttribute("aria-invalid")).toBe("true");
    expect(
      screen.getByText("Choose the country of these phone numbers."),
    ).toBeDefined();
  });

  it("starts from the country of the ministry", async () => {
    await open(
      importWith([field(1, "Phone", "phone")], {
        country: "KE",
      }),
    );
    await click("radio", "Use as Phone");
    expect(screen.getByText("Kenya")).toBeDefined();
    await save();

    expect(sent).toEqual([
      [{ column: 1, field: "Phone", rules: { country: "KE" } }],
    ]);
  });
});

describe("#2559 blank tokens on the Columns step", () => {
  it("offers them, chooses none, and takes a text of the person's own", async () => {
    await open(importWith([field(1, "Notes", "text")]));
    await click("radio", "Use as Notes");
    await click("button", "Treat as blank");

    for (const box of screen.getAllByRole("checkbox")) {
      expect(box.getAttribute("aria-checked")).toBe("false");
    }

    await click("checkbox", "N/A");

    const other = screen.getByRole("textbox", { name: "Other text" });
    fireEvent.change(other, { target: { value: " none " } });
    fireEvent.keyDown(other, { key: "Enter" });
    await pass();
    expect(
      screen
        .getByRole("checkbox", { name: "none" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.change(other, { target: { value: "n/a" } });
    await click("button", "Add");
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    await save();

    expect(sent).toEqual([
      [{ column: 1, field: "Notes", rules: { blankTokens: ["none", "N/A"] } }],
    ]);
  });
});

describe("#2559 a text to treat as blank", () => {
  const notes = importWith([field(1, "Notes", "text")]);

  const typeToken = async (value: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Other text" }), {
      target: { value },
    });
    await pass();
  };

  it("that was typed but not added stops the check, also behind a closed list", async () => {
    await open(notes);
    await click("radio", "Use as Notes");
    await click("button", "Treat as blank");
    await typeToken("none");
    await click("button", "Treat as blank");
    await save();

    const other = screen.getByRole("textbox", { name: "Other text" });

    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(other);
    expect(other.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Add this text or clear it.")).toBeDefined();
    await typeToken("");
    await save();
    expect(sent).toHaveLength(1);
  });

  it("shows how many are chosen on the closed button, and stops at 20", async () => {
    const blankTokens = Array.from({ length: 19 }, (_, index) => `t${index}`);

    await open(
      importWith([field(1, "Notes", "text", { rules: { blankTokens } })]),
    );
    await click("radio", "Use as Notes");
    expect(
      screen.getByRole("button", { name: "Treat as blank: 19 chosen" }),
    ).toBeDefined();
    expect(screen.queryByText("You can choose up to 20 texts.")).toBeNull();
    await typeToken("none");
    await click("button", "Add");
    expect(
      screen.getByRole("button", { name: "Treat as blank: 20 chosen" }),
    ).toBeDefined();
    expect(screen.getByText("You can choose up to 20 texts.")).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(document.body.textContent).toContain("Added: none");
    await click("checkbox", "N/A");
    await save();
    expect(sent).toEqual([
      [
        {
          column: 1,
          field: "Notes",
          rules: { blankTokens: [...blankTokens, "none"] },
        },
      ],
    ]);
  });
});

describe("#2559 a doubtful column on the Columns step", () => {
  const doubtful = field(1, "Notes", "text", { doubt: DOUBT });

  it("can be left out without saying what else it is", async () => {
    await open(importWith([doubtful]));
    expect(screen.getByText(DOUBT.happened)).toBeDefined();
    expect(isChosen("Leave out")).toBe("false");
    await click("radio", "Leave out");
    await click("radio", "We aren't sure what it holds");
    await save();

    expect(sent).toEqual([[{ column: 1, field: null, reason: "not_sure" }]]);
  });

  it("is used only with a reason, and sends no author", async () => {
    await open(importWith([doubtful]));
    await click("radio", "This is something else");
    await save();

    const reason = screen.getByRole("textbox", {
      name: "Why it's something else",
    });

    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(reason);
    fireEvent.change(reason, { target: { value: "Our own order numbers" } });
    await save();

    expect(sent).toEqual([
      [
        {
          column: 1,
          field: "Notes",
          rules: { override: { reason: "Our own order numbers" } },
        },
      ],
    ]);
  });
});

describe("#2559 what belongs to the choice of a column", () => {
  it("names the doubt, the ID problems and the missing choice with the choice", async () => {
    const happened = "Row 2 holds an ID that lost its leading zeros.";

    await open(
      importWith([field(1, "Contact ID", "source_id", { doubt: DOUBT })], {
        idReport: [
          {
            column: 1,
            header: "Contact ID",
            problems: [{ happened, nextStep: "Put the zeros back." }],
          },
        ],
      }),
    );
    await save();

    const described =
      screen.getByRole("radiogroup").getAttribute("aria-describedby") ?? "";

    const text = described
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
      .join(" ");

    expect(text).toContain(DOUBT.happened);
    expect(text).toContain(happened);
    expect(text).toContain("Confirm each column first.");
  });

  it("marks nothing as wrong before a person could use it", async () => {
    await open(importWith([DAY_OR_MONTH, field(2, "Phone", "phone")]));
    await click("radio", "Use as Birthday");

    const [, leave] = screen.getAllByRole("radio", { name: "Leave out" });
    fireEvent.click(leave ?? document.body);
    await pass();
    await save();
    expect(
      screen
        .getByRole("radiogroup", { name: "How to read these dates" })
        .getAttribute("aria-invalid"),
    ).toBe("true");
    await click("radio", "Use as Phone");
    expect(
      screen
        .getByRole("combobox", { name: /^Country of these phone numbers/ })
        .getAttribute("aria-invalid"),
    ).toBeNull();
  });
});

describe("#2559 a stored reason", () => {
  const stored = (reason: string | null, hidden: boolean) =>
    importWith(
      [
        field(1, "Notes", "text", {
          field: "Notes",
          doubt: DOUBT,
          rules: {
            override: { reason, yours: false, ...SAID },
          },
        }),
      ],
      {
        mapping: {
          headerRow: 1,
          separator: ",",
          sheet: null,
          confirmed: true,
          columns: [
            field(1, "Notes", "text", {
              field: "Notes",
              doubt: DOUBT,
              rules: {
                override: { reason, yours: false, ...SAID },
              },
            }),
          ],
        },
      },
      { hidden },
    );

  const kept = [
    { column: 1, field: "Notes", rules: { override: { kept: true } } },
  ];

  it("counts as given while it is hidden, and is sent as kept", async () => {
    await open(stored(null, true));

    expect(screen.getByText("Reason hidden")).toBeDefined();
    expect(
      screen.getByText(/^A colleague said on April 30, 2027/),
    ).toBeDefined();
    expect(
      screen.queryByRole("textbox", { name: "Why it's something else" }),
    ).toBeNull();
    await save();
    expect(sent).toEqual([kept]);
  });

  it("can be replaced by a new one, in a blank field", async () => {
    await open(stored(null, true));
    await click("button", "Write a new reason");

    const reason = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Why it's something else",
    });

    expect(reason.value).toBe("");
    expect(document.activeElement).toBe(reason);
    expect(screen.queryByText(/^A colleague said/)).toBeNull();
    await save();
    expect(sent).toEqual([]);
    fireEvent.change(reason, { target: { value: "Order numbers" } });
    await pass();
    expect(reason.isConnected).toBe(true);
    await save();
    expect(sent).toEqual([
      [
        {
          column: 1,
          field: "Notes",
          rules: { override: { reason: "Order numbers" } },
        },
      ],
    ]);
  });

  it("is sent as kept when it is shown and nobody changed it", async () => {
    await open(stored("Order numbers", false));
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", {
        name: "Why it's something else",
      }).value,
    ).toBe("Order numbers");
    await save();
    expect(sent).toEqual([kept]);
  });
});

describe("#2559 a refused column on the Columns step", () => {
  it("says why it is left out, and offers no way to use it", async () => {
    const happened =
      "This column's name says it holds Social Security numbers.";

    const nextStep = "Leave it out: Asym never takes these.";

    await open(
      importWith([
        field(1, "SSN", "text", {
          proposed: null,
          refused: { happened, nextStep },
        }),
      ]),
    );

    expect(screen.getByText(happened)).toBeDefined();
    expect(screen.getByText(nextStep)).toBeDefined();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/^No field in Asym/)).toBeNull();
  });

  it("is listed also when it holds nothing, unlike other empty columns", async () => {
    const empty = { empty: true, proposed: null };

    await open(
      importWith([
        field(1, "SSN", "text", {
          ...empty,
          refused: { happened: "It is refused.", nextStep: "Leave it out." },
        }),
        field(2, "Fax", "text", empty),
      ]),
    );

    expect(screen.getByText("SSN")).toBeDefined();
    expect(screen.queryByText("Fax")).toBeNull();
  });
});

describe("#2559 IDs that need fixing", () => {
  const report = [
    {
      column: 1,
      header: "Contact ID",
      problems: [
        {
          happened: "Row 2 holds an ID that lost its leading zeros.",
          nextStep: "Put the zeros back in your file.",
        },
      ],
    },
  ];

  it("are reported on the File step and at the match", async () => {
    await open(
      importWith([field(1, "Contact ID", "source_id")], { idReport: report }),
    );

    expect(
      screen.getByText("Row 2 holds an ID that lost its leading zeros."),
    ).toBeDefined();

    const [file] = within(
      screen.getByRole("navigation", { name: "Steps of this import" }),
    ).getAllByRole("listitem");

    expect(file?.textContent).toContain("Needs fixing");
    fireEvent.click(within(file ?? document.body).getByRole("button"));
    await pass();

    const shown = screen.getByRole("region", { name: "IDs that need fixing" });

    expect(shown.textContent).toContain("Contact ID");
    expect(shown.textContent).toContain("Put the zeros back in your file.");
  });
});

describe("#2559 an override on the Review step", () => {
  const overridden = (
    header: string | null,
    reason: string | null,
    yours: boolean,
  ): ImportAnswer => ({
    ...importWith([]),
    prepared: null,
    hidden: header !== null && reason === null,
    overrides: [{ column: 7, header, reason, yours, ...SAID }],
    plan: { revision: 1, rows: 1, new: 1, updates: 0, needsFixing: 0 },
  });

  it.each([
    ["Notes", "Order numbers", true, "You said on April 30, 2027", "Notes"],
    [
      "Notes",
      "Order numbers",
      true,
      "You said on April 30, 2027",
      "Order numbers",
    ],
    [
      "Notes",
      null,
      false,
      "A colleague said on April 30, 2027",
      "Reason hidden",
    ],
    [null, null, false, "A colleague said on April 30, 2027", "Column 7"],
  ])(
    "of %s with the reason %s says who gave it and when (%#)",
    async (header, reason, yours, said, text) => {
      await open(overridden(header, reason, yours));

      const list = screen.getByRole("region", {
        name: "Columns somebody checked",
      });

      expect(list.textContent).toContain(said);
      expect(list.textContent).toContain(text);
    },
  );
});
