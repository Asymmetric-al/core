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

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const TOKENS = ["N/A", "?", "-"];

const field = (
  column: number,
  header: string,
  kind: string,
  more: Partial<ImportColumnAnswer> = {},
): ImportColumnAnswer => ({
  column,
  header,
  empty: false,
  proposed: header,
  field: null,
  kind,
  blankTokens: TOKENS,
  ...more,
});

const DOUBT = {
  happened: "Row 3 holds a value that looks like a card number.",
  nextStep: "Leave this column out unless you know it's something else.",
};

const DAY_OR_MONTH = field(1, "Birthday", "date", {
  dates: {
    proposed: null,
    choices: [
      {
        format: "day_first",
        label: "Day first",
        cell: "03/04/2019",
        reads: "3 April 2019",
      },
      {
        format: "month_first",
        label: "Month first",
        cell: "03/04/2019",
        reads: "4 March 2019",
      },
    ],
  },
});

const ONE_WAY = field(1, "Birthday", "date", {
  dates: {
    proposed: "day_first",
    choices: [
      {
        format: "day_first",
        label: "Day first",
        cell: "25/12/1999",
        reads: "25 December 1999",
      },
    ],
  },
});

type PreparedAnswer = NonNullable<ImportAnswer["prepared"]>;

const importWith = (
  columns: readonly ImportColumnAnswer[],
  more: Partial<PreparedAnswer> = {},
  view: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  id: ID,
  hidden: false,
  name: "People import",
  kind: "People import",
  status: { code: "draft", label: "Draft" },
  revision: 3,
  confirmed: false,
  check: null,
  groups: [],
  plan: null,
  outcomes: { written: 0, notWritten: 0 },
  confirm: null,
  notice: null,
  prepared: {
    file: { name: "people.csv" },
    fields: columns.map(({ header }) => ({
      key: header,
      label: header,
      required: false,
    })),
    mapping: {
      headerRow: 1,
      separator: ",",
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

    if (pathname.endsWith("/columns")) {
      const body = z.string().parse(init?.body);
      sent.push(sentBody.parse(JSON.parse(body)).columns);
    }

    return await Promise.resolve(
      Response.json(
        init?.method === "POST" ? { importId: ID, revision: 4 } : view,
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
      screen.getByText("03/04/2019 is read as 4 March 2019"),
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

describe("#2559 a doubtful column on the Columns step", () => {
  const doubtful = field(1, "Notes", "text", { doubt: DOUBT });

  it("can be left out without a reason", async () => {
    await open(importWith([doubtful]));
    expect(screen.getByText(DOUBT.happened)).toBeDefined();
    expect(isChosen("Leave out")).toBe("false");
    await click("radio", "Leave out");
    await save();

    expect(sent).toEqual([[{ column: 1, field: null }]]);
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

describe("#2559 a refused column on the Columns step", () => {
  it("says why it is left out, and offers no way to use it", async () => {
    const happened =
      "This column's name says it holds Social Security numbers.";

    await open(
      importWith([
        field(1, "SSN", "text", {
          proposed: null,
          kind: undefined,
          blankTokens: undefined,
          refused: { happened, nextStep: "Leave it out." },
        }),
      ]),
    );

    expect(screen.getByText(happened)).toBeDefined();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/^No field in Asym/)).toBeNull();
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
    overrides: [
      { column: 7, header, reason, yours, at: "2027-05-01T12:00:00Z" },
    ],
    plan: { revision: 1, rows: 1, new: 1, needsFixing: 0 },
  });

  it.each([
    ["Notes", "Order numbers", true, "You said on May 1, 2027", "Notes"],
    [
      "Notes",
      "Order numbers",
      true,
      "You said on May 1, 2027",
      "Order numbers",
    ],
    ["Notes", null, false, "A colleague said on May 1, 2027", "Reason hidden"],
    [null, null, false, "A colleague said on May 1, 2027", "Column 7"],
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
