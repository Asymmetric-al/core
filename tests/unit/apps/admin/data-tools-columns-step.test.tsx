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
import { answerSave, TOO_LATE } from "./draft-saves-fixture";
import { readFile } from "./file-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const SUGGESTED = "Suggested — review required";

type PreparedAnswer = NonNullable<ImportAnswer["prepared"]>;

const field = (
  key: string,
  label: string,
  kind = "text",
  required = false,
): PreparedAnswer["fields"][number] => ({
  key,
  label,
  kind,
  required,
  address: false,
  blankTokens: ["N/A"],
});

const FIELDS = [
  field("first_name", "First name", "text", true),
  field("last_name", "Last name", "text", true),
  field("email", "Email", "email"),
  field("mobile", "Mobile phone", "phone"),
  field("birth_date", "Date of birth", "date"),
];

const column = (
  number: number,
  header: string,
  more: Partial<ImportColumnAnswer> = {},
): ImportColumnAnswer => ({
  column: number,
  header,
  empty: false,
  proposed: null,
  examples: [],
  field: null,
  ...more,
});

const COLUMNS = [
  column(1, "First name", {
    proposed: "first_name",
    proposedAs: "same_name",
    examples: ["Ana", "Ben", "Cy"],
  }),
  column(2, "Surname", { proposed: "last_name", proposedAs: "suggested" }),
  column(3, "Shoe size", { examples: ["38", "41"] }),
  column(4, "Notes"),
  column(5, "Fax", { empty: true }),
];

const importWith = (
  prepared: Partial<PreparedAnswer> = {},
  columns: readonly ImportColumnAnswer[] = COLUMNS,
  more: Partial<ImportAnswer> = {},
  confirmed = false,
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
  confirmUnchecked: false,
  confirm: null,
  notice: null,
  end: null,
  leftOut: [],
  notWritten: [],
  cannotConfirm: null,
  confirmNote: null,
  prepared: {
    file: readFile(),
    fields: FIELDS,
    picked: null,
    lockedFields: [],
    mapping: {
      headerRow: 1,
      sheet: null,
      separator: ",",
      confirmed,
      columns: [...columns],
    },
    ...prepared,
  },
  ...more,
});

const sentBody = z.looseObject({ columns: z.array(z.unknown()) });

const presentSchema = z.object({
  columns: z.array(z.number()).optional(),
  fields: z.array(z.string()).optional(),
});

let view: ImportAnswer;
let sent: z.output<typeof sentBody>[];

let refusal:
  | {
      readonly code: keyof typeof OUTCOMES;
      readonly present?: z.output<typeof presentSchema>;
    }
  | undefined;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (shown: ImportAnswer = importWith()) => {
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

const card = (name: string) => screen.getByRole("group", { name });

const choose = async (name: string, choice: string) => {
  fireEvent.click(within(card(name)).getByRole("radio", { name: choice }));
  await pass();
};

const leaveOut = async (name: string, reason = "We don't need it in Asym") => {
  await choose(name, "Leave out");
  await choose(name, reason);
};

const pick = async (name: string, label: string) => {
  const box = within(card(name)).getByRole("combobox", {
    name: /^Field in Asym/,
  });

  fireEvent.click(box);
  await pass();
  fireEvent.click(screen.getByRole("option", { name: label }));
  await pass(500);
};

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass();
};

const nextButton = () => screen.getByRole("button", { name: "Check the rows" });

const toDo = () =>
  screen.queryByRole("region", { name: "Before you can go on" })?.textContent ??
  "";

const labelsIn = (name: string) =>
  [...card(name).querySelectorAll("[data-label]")].map(
    ({ textContent }) => textContent,
  );

const decideAll = async () => {
  await choose("First name", "Use as First name");
  await choose("Surname", "Use as Last name");
  await leaveOut("Shoe size");
  await leaveOut("Notes", "No field in Asym fits");
};

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  refusal = undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    await Promise.resolve();

    if (init?.method === "PATCH") {
      const { response, view: next } = answerSave(
        view,
        pathname,
        z.string().parse(init.body),
      );

      view = next;

      return response;
    }

    if (pathname.endsWith("/columns")) {
      sent.push(sentBody.parse(JSON.parse(z.string().parse(init?.body))));

      if (refusal !== undefined) {
        const { code, present } = refusal;
        const { reason, nextStep, status } = OUTCOMES[code];

        return Response.json(
          { error: reason, code, nextStep, present },
          { status },
        );
      }
    }

    return Response.json(
      init?.method === "POST"
        ? { importId: ID, revision: view.revision + 1 }
        : view,
    );
  });
});

afterEach(async () => {
  cleanup();
  await pass(5000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2560 a column on the Columns step", () => {
  it("shows its name, its examples, the field and one label", async () => {
    await open();

    expect(
      within(card("First name"))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["Ana", "Ben", "Cy"]);
    expect(labelsIn("First name")).toEqual(["Same name"]);
    expect(labelsIn("Surname")).toEqual([SUGGESTED]);
    expect(labelsIn("Shoe size")).toEqual([]);
    expect(
      within(card("Surname")).getByRole("radio", { name: "Use as Last name" }),
    ).toBeDefined();
    expect(document.body.textContent).not.toMatch(/\d\s?%|score/iu);
    expect(screen.queryByRole("group", { name: "Fax" })).toBeNull();
  });

  it("shows each of its examples, also when two of them are the same", async () => {
    const warned = vi.spyOn(console, "error").mockReturnValue();

    const employer = column(1, "Employer", {
      examples: ["Northside", "Northside", "Harbour"],
    });

    await open(importWith({}, [employer]));

    expect(
      within(card("Employer"))
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual(["Northside", "Northside", "Harbour"]);
    expect(warned).not.toHaveBeenCalled();
  });

  it("has nothing chosen for the person, also when the name is the same", async () => {
    await open();

    for (const radio of screen.getAllByRole("radio")) {
      expect(radio.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("says that the person chose it once they pick a field, also the suggested one", async () => {
    await open();
    await choose("Surname", "Choose another field");
    expect(labelsIn("Surname")).toEqual([]);
    await pick("Surname", "Last name");
    expect(labelsIn("Surname")).toEqual(["Chosen by you"]);
    await choose("Shoe size", "Choose a field");
    await pick("Shoe size", "Email");
    expect(labelsIn("Shoe size")).toEqual(["Chosen by you"]);
  });

  it("offers the fields of the server only, and no way to make one", async () => {
    await open();
    await choose("Shoe size", "Choose a field");
    fireEvent.click(
      within(card("Shoe size")).getByRole("combobox", {
        name: /^Field in Asym/,
      }),
    );
    await pass();

    expect(
      screen.getAllByRole("option").map(({ textContent }) => textContent),
    ).toEqual(FIELDS.map(({ label }) => label));
    expect(document.body.textContent).not.toMatch(/new field|create/iu);
  });

  it("asks what the field that was picked needs", async () => {
    await open(importWith({ country: "KE" }));
    await choose("Shoe size", "Choose a field");
    await pick("Shoe size", "Mobile phone");

    expect(within(card("Shoe size")).getByText("Kenya")).toBeDefined();
  });

  it("does not open an empty field picker for a previously saved field", async () => {
    await open(
      importWith(
        { fields: [] },
        [column(1, "Surname", { field: "last_name", chosen: true })],
        {},
        true,
      ),
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("radio", { name: "Leave out" })).toBeDefined();
  });

  it("isolates file text in headings and the list before continuing", async () => {
    const header = "\u202Eemail";
    await open(importWith({}, [column(1, header)]));

    const summary = screen.getByRole("region", {
      name: "Before you can go on",
    });

    expect
      .soft(document.querySelector("[data-column] h4 bdi")?.textContent)
      .toBe(header);
    expect(within(summary).getByText(header).tagName).toBe("BDI");
  });

  it("uses distinct keys for repeated headings on different restrictions", async () => {
    const errors = vi.spyOn(console, "error");
    await open(
      importWith({ fields: [field("a", "First"), field("b", "Second")] }, [
        column(1, "Same", { restriction: "a" }),
        column(2, "Same", { restriction: "b" }),
      ]),
    );

    expect(errors.mock.calls.flat().join(" ")).not.toContain("same key");
  });

  it("can still be left out when the person can edit no field", async () => {
    await open(
      importWith({ fields: [] }, [
        column(1, "Surname", {
          proposed: "last_name",
          proposedAs: "suggested",
        }),
      ]),
    );

    expect(
      within(card("Surname"))
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-labelledby") ?? radio.id),
    ).toHaveLength(1);
    expect(
      screen.getByText("There is no field in Asym that you can edit."),
    ).toBeDefined();
    await leaveOut("Surname", "We can't edit the field it belongs to");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toMatchObject([
      { columns: [{ column: 1, field: null, reason: "cannot_edit" }] },
    ]);
  });
});

describe("#2560 going on from the Columns step", () => {
  it("waits, and names what is open in each column", async () => {
    await open();

    expect(nextButton().getAttribute("aria-disabled")).toBe("true");
    const region = screen.getByRole("region", { name: "Before you can go on" });

    expect(nextButton().getAttribute("aria-describedby")).toBe(
      [
        within(region).getByRole("heading").id,
        within(region).getByRole("list").id,
      ].join(" "),
    );
    expect(toDo()).toContain("First name and Surname");
    expect(toDo()).toContain("Shoe size and Notes");
    expect(toDo()).not.toContain("Fax");
    expect(toDo()).toContain("No column is used for First name and Last name.");

    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
    expect(card("First name").contains(document.activeElement)).toBe(true);
  });

  it("goes on when each column is decided, and sends how", async () => {
    await open();
    await decideAll();

    expect(toDo()).toBe("");
    expect(nextButton().getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(nextButton());
    await pass();
    expect(sent.map(({ columns }) => columns)).toEqual([
      [
        { column: 1, field: "first_name", rules: {} },
        { column: 2, field: "last_name", rules: {} },
        { column: 3, field: null, reason: "not_needed" },
        { column: 4, field: null, reason: "no_field" },
      ],
    ]);
  });

  it("sends that a field was picked by hand", async () => {
    await open();
    await decideAll();
    await choose("Surname", "Choose another field");
    expect(toDo()).toContain("Surname");
    await pick("Surname", "Last name");
    fireEvent.click(nextButton());
    await pass();

    expect(sent[0]?.columns[1]).toEqual({
      column: 2,
      field: "last_name",
      rules: {},
      chosen: true,
    });
  });

  it("waits for the reason of a column that is left out", async () => {
    await open();
    await decideAll();
    await choose("Shoe size", "Use as Email").catch(() => undefined);
    await choose("Shoe size", "Choose a field");
    await choose("Shoe size", "Leave out");

    expect(toDo()).toContain("Say why you leave out Shoe size.");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(
      within(card("Shoe size")).getByRole("radio", {
        name: "We don't need it in Asym",
      }),
    );
  });

  it("names both columns on one field, and the field", async () => {
    await open();
    await decideAll();
    await choose("Notes", "Choose a field");
    await pick("Notes", "Last name");

    expect(toDo()).toContain("Surname and Notes both use Last name.");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
  });

  it("names a field that every person needs and the person can't edit", async () => {
    await open(
      importWith({
        fields: FIELDS.filter(({ key }) => key !== "last_name"),
        picked: null,
        lockedFields: ["Last name"],
      }),
    );

    expect(toDo()).toContain("You can't edit Last name.");
  });

  it("names the columns and fields of a refusal", async () => {
    await open();
    await decideAll();
    refusal = {
      code: "field_not_editable",
      present: { columns: [2], fields: ["Last name"] },
    };
    fireEvent.click(nextButton());
    await pass(100);

    expect(
      screen.getByText(OUTCOMES.field_not_editable.reason).closest("[role]")
        ?.textContent,
    ).toMatch(/Surname.*Last name/su);
  });

  it("explains a lost choice even when there is no field to pick", async () => {
    await open(
      importWith(
        { fields: [] },
        [column(1, "Shoe size", { field: "email", chosen: true })],
        {},
        true,
      ),
    );
    expect(card("Shoe size").textContent).toContain(
      "You can't edit the field that was chosen for this column.",
    );
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("shows the saved field that the person can't edit as open, not as chosen", async () => {
    await open(
      importWith(
        { fields: FIELDS.filter(({ key }) => key !== "email") },
        [
          column(1, "First name", {
            proposed: "first_name",
            proposedAs: "same_name",
            field: "first_name",
          }),
          column(2, "Surname", {
            proposed: null,
            field: "last_name",
            chosen: true,
          }),
          column(3, "Shoe size", { field: "email", chosen: true }),
          column(4, "Notes", { reason: "not_sure" }),
        ],
        {},
        true,
      ),
    );

    expect(labelsIn("Surname")).toEqual(["Chosen by you"]);
    expect(labelsIn("Shoe size")).toEqual([]);
    expect(toDo()).toContain("Shoe size");
    expect(card("Shoe size").textContent).toContain(
      "You can't edit the field that was chosen for this column.",
    );
    expect(
      within(card("Notes"))
        .getByRole("radio", { name: "We aren't sure what it holds" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("#2560 keeping restrictions in Columns", () => {
  const noMail = {
    ...field("no_mail", "No mail", "yes_no"),
    blankTokens: ["N/A", "?", "-", "No"],
  };

  const fields = [...FIELDS, noMail];

  const restriction = column(6, "no_mail", {
    proposed: "no_mail",
    proposedAs: "same_name",
    restriction: "no_mail",
  });

  it.each([true, false])(
    "offers only known blanks for a restriction (already identified %s)",
    async (identified) => {
      await open(
        importWith({ fields: [{ ...noMail, kind: "restriction" }] }, [
          identified
            ? restriction
            : column(6, "Preference", { proposed: "no_mail" }),
        ]),
      );
      await choose(identified ? "no_mail" : "Preference", "Use as No mail");
      await press("Treat as blank");
      expect(screen.queryByRole("textbox", { name: "Other text" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
      expect(screen.queryByRole("checkbox", { name: /yes/iu })).toBeNull();
      fireEvent.click(screen.getByRole("checkbox", { name: "N/A" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "No" }));
      await press("Check the rows");
      expect(sent[0]?.columns).toMatchObject([
        { column: 6, field: "no_mail", rules: { blankTokens: ["N/A", "No"] } },
      ]);
    },
  );

  it.each(["X", "ja"])(
    "lets staff remove a conflicting blank %s saved before a restriction was identified",
    async (markText) => {
      await open(
        importWith(
          { fields: [noMail] },
          [
            {
              ...restriction,
              field: "no_mail",
              rules: { blankTokens: ["No", markText] },
            },
          ],
          {},
          true,
        ),
      );
      await press("Check the rows");
      expect(sent).toEqual([]);
      const mark = screen.getByRole("checkbox", { name: markText });
      expect(mark.getAttribute("aria-describedby")).toBe(
        screen.getByText(/could hide a restriction/u).id,
      );
      expect(mark.getAttribute("aria-invalid")).toBe("true");
      expect(document.activeElement).toBe(mark);
      fireEvent.click(mark);
      await press("Check the rows");
      expect(sent[0]?.columns).toMatchObject([
        { field: "no_mail", rules: { blankTokens: ["No"] } },
      ]);
    },
  );

  it("ignores unadded text after switching to a restriction", async () => {
    await open(
      importWith(
        {
          fields: [
            field("notes", "Notes", "text"),
            { ...noMail, kind: "restriction" },
          ],
        },
        [column(1, "Preference", { proposed: "notes" })],
      ),
    );
    await choose("Preference", "Use as Notes");
    await press("Treat as blank");
    fireEvent.change(screen.getByRole("textbox", { name: "Other text" }), {
      target: { value: "ja" },
    });
    await choose("Preference", "Choose another field");
    await pick("Preference", "No mail");
    expect(screen.queryByRole("textbox", { name: "Other text" })).toBeNull();
    expect.soft(toDo()).toBe("");
    await press("Check the rows");
    expect(sent[0]?.columns).toMatchObject([{ field: "no_mail" }]);
  });

  it("saves only safe restriction blanks when their controls are hidden", async () => {
    await open(
      importWith(
        { fields: [noMail] },
        [
          {
            ...restriction,
            field: "no_mail",
            rules: { blankTokens: ["No", "ja"] },
          },
        ],
        { hidden: true },
        true,
      ),
    );
    expect.soft(screen.queryByText(/could hide a restriction/u)).toBeNull();
    await press("Check the rows");
    expect(sent[0]?.columns).toMatchObject([
      { field: "no_mail", rules: { blankTokens: ["No"] } },
    ]);
  });

  it("names all three copies of a restriction along with other open questions", async () => {
    await open(
      importWith({ fields: [noMail] }, [
        ...[3, 4, 5].map((number) => ({ ...restriction, column: number })),
        column(6, "Shoe size"),
      ]),
    );
    expect
      .soft(toDo())
      .toContain(
        "C (no_mail), D (no_mail), and E (no_mail) hold the same restriction.",
      );
    expect(toDo()).toContain("Choose a field or leave out: Shoe size.");
  });

  it("allows yes as custom blank text on an ordinary yes/no field", async () => {
    const flag = field("joined", "Joined", "yes_no");
    await open(
      importWith({ fields: [flag] }, [
        column(1, "Joined", { proposed: "joined" }),
      ]),
    );
    await choose("Joined", "Use as Joined");
    await press("Treat as blank");
    fireEvent.change(screen.getByRole("textbox", { name: "Other text" }), {
      target: { value: "yes" },
    });
    await press("Add");
    await press("Check the rows");
    expect(sent[0]?.columns).toMatchObject([
      { field: "joined", rules: { blankTokens: ["yes"] } },
    ]);
  });

  it("names both columns locked to the same restriction as soon as Columns opens", async () => {
    await open(
      importWith({ fields: [noMail] }, [
        { ...restriction, column: 3 },
        { ...restriction, column: 27 },
      ]),
    );

    expect(toDo()).toContain(
      "C (no_mail) and AA (no_mail) hold the same restriction. Keep just one of these columns in the file and choose the file again.",
    );
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
  });

  it("only offers confirmation, even with several columns to leave out", async () => {
    await open(importWith({ fields }, [...COLUMNS, restriction]));
    await press("Leave out several columns");

    const bulk = screen.getByRole("group", {
      name: "Leave out several columns",
    });

    expect(within(bulk).getByRole("checkbox", { name: "Notes" })).toBeDefined();
    expect(
      within(bulk).queryByRole("checkbox", { name: "no_mail" }),
    ).toBeNull();
    const choices = within(card("no_mail"));

    expect(choices.getAllByRole("radio")).toHaveLength(1);
    expect(
      choices
        .getByRole("radio", { name: "Use as No mail" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    await decideAll();
    expect(toDo()).toContain("Confirm the restriction");
    expect(toDo()).not.toContain("leave out");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
    expect(card("no_mail").contains(document.activeElement)).toBe(true);

    await choose("no_mail", "Use as No mail");
    fireEvent.click(nextButton());
    await pass();
    expect(sent[0]?.columns.at(-1)).toMatchObject({
      column: 6,
      field: "no_mail",
    });
  });

  it("asks for help without offering a withheld restriction individually or in bulk", async () => {
    await open(
      importWith({}, [...COLUMNS, column(6, "", { restriction: null })]),
    );
    await press("Leave out several columns");
    expect(screen.queryByRole("checkbox", { name: "Column 6" })).toBeNull();
    expect(within(card("Column 6")).queryByRole("radio")).toBeNull();
    await decideAll();
    expect(toDo()).toContain("Ask someone who can edit");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Before you can go on" }),
    );
  });

  it("keeps a previously chosen field without a picker", async () => {
    await open(
      importWith(
        { fields: fields.slice(-1) },
        [
          column(1, "Preference", {
            restriction: "no_mail",
            field: "no_mail",
            chosen: true,
          }),
        ],
        {},
        true,
      ),
    );
    const choices = within(card("Preference"));

    expect(labelsIn("Preference")).toEqual(["Chosen by you"]);
    expect(choices.queryByRole("combobox")).toBeNull();
    expect(
      choices
        .getByRole("radio", { name: "Use as No mail" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(nextButton());
    await pass();
    expect(sent[0]?.columns).toEqual([
      { column: 1, field: "no_mail", chosen: true, rules: {} },
    ]);
  });

  it("drops a stale exclusion when a colleague confirmed a restriction", async () => {
    await open(importWith({ fields }));
    await choose("First name", "Use as First name");
    await choose("Surname", "Use as Last name");
    await leaveOut("Shoe size");

    const { prepared, revision } = view;

    view = {
      ...view,
      revision: revision + 1,
      prepared: prepared?.mapping
        ? {
            ...prepared,
            mapping: {
              ...prepared.mapping,
              columns: prepared.mapping.columns.map((each) =>
                each.column === 4
                  ? {
                      ...each,
                      restriction: "no_mail",
                      field: "no_mail",
                      chosen: true,
                    }
                  : each,
              ),
            },
          }
        : prepared,
    };
    await leaveOut("Notes", "No field in Asym fits");

    expect(screen.getByText(TOO_LATE)).toBeDefined();
    expect(
      within(card("Notes")).queryByRole("radio", { name: "Leave out" }),
    ).toBeNull();
    expect(toDo()).toContain("Confirm the restriction");
    fireEvent.click(nextButton());
    await pass();
    expect(sent).toEqual([]);
    expect(view.revision).toBe(revision + 1);
    await choose("Notes", "Use as No mail");
    expect(labelsIn("Notes")).toEqual(["Chosen by you"]);
    expect(toDo()).toBe("");
  });
});

describe("#2560 leaving out several columns at once", () => {
  const several = () =>
    screen.getByRole("group", { name: "Leave out several columns" });

  it("summarizes a wide list and selects all undecided columns except restrictions", async () => {
    const extra = Array.from({ length: 9 }, (_, i) =>
      column(i + 2, `Heading ${i + 1}`),
    );

    await open(
      importWith(
        { fields: [...FIELDS, field("no_mail", "No mail", "restriction")] },
        [
          column(1, "First name", { proposed: "first_name" }),
          ...extra,
          column(11, "No mail", {
            restriction: "no_mail",
            proposed: "no_mail",
          }),
        ],
      ),
    );
    await choose("First name", "Use as First name");
    const description = nextButton().getAttribute("aria-describedby") ?? "";
    expect(
      description
        .split(" ")
        .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
        .join(""),
    ).toBe(toDo());
    expect
      .soft(toDo())
      .toContain(
        "Choose a field or leave out: Heading 1, Heading 2, Heading 3, Heading 4, Heading 5, and 4 more.",
      );
    expect.soft(toDo()).toContain("Confirm the restriction for No mail.");
    expect.soft(toDo()).not.toContain("Heading 6");
    await press("Leave out several columns");
    await press("Select all undecided columns");
    const boxes = within(several()).getAllByRole("checkbox");

    expect(boxes).toHaveLength(9);

    const first = within(several()).getByRole("checkbox", {
      name: "Heading 1",
    });

    expect.soft(several().querySelector("bdi")?.textContent).toBe("Heading 1");

    for (const control of [
      within(several()).getByRole("button", {
        name: "Leave these columns out",
      }),
      within(several()).getByRole("radio", { name: "No field in Asym fits" }),
    ]) {
      expect
        .soft(
          control.compareDocumentPosition(first) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        )
        .toBeTruthy();
    }

    expect(
      boxes.every((box) => box.getAttribute("aria-checked") === "true"),
    ).toBe(true);
    expect(
      within(several()).queryByRole("checkbox", { name: "No mail" }),
    ).toBeNull();
    expect(
      within(several()).queryByRole("checkbox", { name: "First name" }),
    ).toBeNull();
  });

  it("takes the columns without a decision and one reason", async () => {
    await open();
    await choose("First name", "Use as First name");
    await press("Leave out several columns");

    expect(within(several()).getAllByRole("checkbox")).toHaveLength(3);

    for (const name of ["Surname", "Shoe size", "Notes"]) {
      expect(within(several()).getByRole("checkbox", { name })).toBeDefined();
    }

    fireEvent.click(
      within(several()).getByRole("checkbox", { name: "Shoe size" }),
    );
    fireEvent.click(within(several()).getByRole("checkbox", { name: "Notes" }));
    await press("Leave these columns out");
    expect(
      screen.getByText("Choose the columns and one reason."),
    ).toBeDefined();
    fireEvent.click(
      within(several()).getByRole("radio", { name: "No field in Asym fits" }),
    );
    await press("Leave these columns out");

    for (const name of ["Shoe size", "Notes"]) {
      expect(
        within(card(name))
          .getByRole("radio", { name: "No field in Asym fits" })
          .getAttribute("aria-checked"),
      ).toBe("true");
    }

    expect(document.activeElement).not.toBe(document.body);
    await pass(1500);
    expect(document.body.textContent).toContain("2 columns are left out.");
    await choose("Surname", "Use as Last name");
    fireEvent.click(nextButton());
    await pass();
    expect(sent[0]?.columns.slice(2)).toEqual([
      { column: 3, field: null, reason: "no_field" },
      { column: 4, field: null, reason: "no_field" },
    ]);
  });

  it("isn't offered for a single column", async () => {
    await open();
    await choose("First name", "Use as First name");
    await choose("Surname", "Use as Last name");
    await leaveOut("Notes");

    expect(
      screen.queryByRole("button", { name: "Leave out several columns" }),
    ).toBeNull();
  });
});

describe("#2560 Hide values on the Columns step", () => {
  it("shows no example, and names a column by its place", async () => {
    await open(
      importWith(
        {},
        COLUMNS.map((each) => ({
          ...each,
          examples: [],
          header: each.proposedAs === "same_name" ? each.header : "",
        })),
        { hidden: true },
      ),
    );

    expect(within(card("Column 2")).queryByRole("listitem")).toBeNull();
    expect(toDo()).toContain("Column 3 and Column 4");
  });
});
