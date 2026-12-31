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
  FileAnswer,
  ImportAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { FILE_STATE_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { answerSave } from "./draft-saves-fixture";
import { readFile } from "./file-fixture";
import { NO_OUTCOMES } from "./review-page-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const QUESTION = "Which sheet holds the rows to import?";
const LONG_NAME = "Members of the mission 😀 2027";

const SHEETS = [
  { ordinal: 1, name: "Read me", hidden: false },
  { ordinal: 2, name: "Old list", hidden: true },
  { ordinal: 3, name: LONG_NAME, hidden: false },
];

const NEEDED = {
  state: "sheet_needed",
  advice: {
    happened: OUTCOMES.sheet_needed.reason,
    nextStep: OUTCOMES.sheet_needed.nextStep,
  },
  separator: null,
  sheets: SHEETS,
  summary: null,
} as const;

const READ = {
  separator: null,
  sheets: SHEETS,
  sheet: 3,
  summary: {
    rows: 100,
    columns: 3,
    sheet: LONG_NAME,
    text: null,
    formulas: 0,
  },
} as const;

const withFile = (
  changes: Partial<FileAnswer>,
  mapping: NonNullable<ImportAnswer["prepared"]>["mapping"] = null,
): ImportAnswer => ({
  id: ID,
  hidden: false,
  startedBy: "Grace Field",
  history: [],
  rebuilt: null,
  followOnly: false,
  name: "People import",
  kind: "People import",
  status: { code: "checking_file", label: "Checking file" },
  revision: 4,
  confirmed: false,
  check: null,
  groups: [],
  plan: null,
  outcomes: NO_OUTCOMES,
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
    file: readFile({ name: "people.xlsx", ...changes }),
    mapping,
    fields: [],
    picked: null,
    lockedFields: [],
  },
});

const bodySchema = z.record(z.string(), z.json());

let view: ImportAnswer;
let asked: { address: string; body: string }[];
let previews: URLSearchParams[];
let answers: Map<string, () => Response>;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async () => {
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={view.hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass();
};

const choose = async (name: string) => {
  fireEvent.click(screen.getByRole("radio", { name }));
  await pass();
};

const ANY_ID: unknown = expect.any(String);

const sent = (address: string) =>
  asked
    .filter((request) => request.address === address)
    .map(({ body }) => bodySchema.parse(JSON.parse(body)));

const sheetNames = () => {
  const group = screen.getByRole("radiogroup", { name: QUESTION });
  const labels = [...group.querySelectorAll("label")];

  return within(group)
    .getAllByRole("radio")
    .map((radio, index) => ({
      name: labels[index]?.textContent,
      checked: radio.getAttribute("aria-checked"),
      about: document.querySelector(
        `[id="${radio.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    }));
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  asked = [];
  previews = [];
  answers = new Map();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const place = url.pathname.split(ID).at(-1)?.slice(1) ?? "";
    const address = `${init?.method ?? "GET"} ${place}`.trim();
    asked.push({ address, body: z.string().catch("").parse(init?.body) });

    if (address === "GET file") {
      previews.push(url.searchParams);
    }

    if (address === "PATCH header-row") {
      const { response, view: next } = answerSave(
        view,
        place,
        z.string().parse(init?.body),
      );

      view = next;

      return response;
    }

    const answer = answers.get(address);

    if (answer !== undefined) {
      return answer();
    }

    if (address === "GET") {
      return Response.json(view);
    }

    return address === "GET file"
      ? Response.json({
          separator: null,
          rows: [
            { row: 1, cells: ["Members of the mission"], count: 1 },
            { row: 3, cells: ["First name", "Email"], count: 2 },
          ],
        })
      : Response.json({ importId: ID, revision: view.revision + 1 });
  });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2564 the sheet picker", () => {
  it("lists every sheet, says which one is hidden, and chooses none in advance", async () => {
    view = withFile(NEEDED);
    await open();

    expect(sheetNames()).toEqual([
      { name: "Read me", checked: "false", about: undefined },
      { name: "Old list", checked: "false", about: "Hidden in the file" },
      { name: LONG_NAME, checked: "false", about: undefined },
    ]);
    expect(
      screen.queryByRole("radiogroup", {
        name: "Which row names your columns?",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("radiogroup", { name: "What separates the values?" }),
    ).toBeNull();
    expect(asked.some(({ address }) => address === "GET file")).toBe(false);
  });

  it("asks for an answer before it reads, and moves the focus to the sheets", async () => {
    view = withFile(NEEDED);
    await open();
    await press("Read this sheet");

    expect(screen.getByText("Choose a sheet.")).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Read me" }),
    );
    expect(sent("POST file/read")).toEqual([]);
  });

  it("reads the chosen sheet with the revision of the page", async () => {
    view = withFile(NEEDED);
    await open();
    await choose(LONG_NAME);
    await press("Read this sheet");

    expect(sent("POST file/read")).toEqual([
      {
        uploadId: view.prepared?.file?.id,
        readRevision: view.prepared?.file?.readRevision,
        sheet: 3,
        expectedRevision: 4,
        operationId: ANY_ID,
      },
    ]);
  });

  it("says that the only sheet with rows is hidden", async () => {
    view = withFile({
      ...NEEDED,
      sheets: SHEETS.slice(1, 2),
      advice: FILE_STATE_WORDS.hiddenSheet,
    });
    await open();

    expect(
      screen.getByText(FILE_STATE_WORDS.hiddenSheet.happened),
    ).toBeDefined();
    expect(sheetNames()).toEqual([
      { name: "Old list", checked: "false", about: "Hidden in the file" },
    ]);
  });

  it("asks nothing about a workbook with one sheet", async () => {
    view = withFile({ ...READ, sheets: SHEETS.slice(2) });
    await open();

    expect(screen.queryByRole("radiogroup", { name: QUESTION })).toBeNull();
    expect(
      screen.getByRole("radiogroup", { name: "Which row names your columns?" }),
    ).toBeDefined();
  });

  it("offers the other sheets after an empty one", async () => {
    view = withFile({
      ...NEEDED,
      state: "stopped",
      sheet: 1,
      advice: FILE_STATE_WORDS.emptySheet,
    });
    await open();
    expect(
      screen.getByText(FILE_STATE_WORDS.emptySheet.happened),
    ).toBeDefined();
    await choose(LONG_NAME);
    await press("Read this sheet");

    expect(sent("POST file/read")).toMatchObject([{ sheet: 3 }]);
  });

  it("shows places in place of names while values are hidden", async () => {
    view = {
      ...withFile({
        ...NEEDED,
        name: null,
        sheets: SHEETS.map((sheet) => ({ ...sheet, name: null })),
      }),
      hidden: true,
    };
    await open();

    expect(sheetNames().map(({ name }) => name)).toEqual([
      "Sheet 1",
      "Sheet 2",
      "Sheet 3",
    ]);
  });
});

describe("#2564 the sheet that was read", () => {
  it("shows its name, its rows and its columns, and no separator or letters", async () => {
    view = withFile(READ);
    await open();

    const found = screen.getByRole("region", {
      name: "What we found in your file",
    });

    expect(within(found).getByText(LONG_NAME)).toBeDefined();
    expect(within(found).getByText("100")).toBeDefined();
    expect(within(found).queryByText("Letters")).toBeNull();
    expect(
      screen.queryByRole("radiogroup", { name: "What separates the values?" }),
    ).toBeNull();
    expect(screen.queryByText(/formula/)).toBeNull();
  });

  it.each([
    [1, "1 cell holds a formula."],
    [1200, "1,200 cells hold a formula."],
  ])(
    "says that %i cells hold a formula, and what to do",
    async (formulas, sentence) => {
      view = withFile({ ...READ, summary: { ...READ.summary, formulas } });
      await open();

      expect(
        screen.getByText(`${sentence} We import the formula, not its result.`),
      ).toBeDefined();
      expect(
        screen.getByText(
          "To import the results, copy the column in Excel and paste it as values.",
        ),
      ).toBeDefined();
    },
  );

  it("is named after the file while it asks for a sheet and for a row", async () => {
    const titles = () =>
      screen
        .getAllByRole("heading", { level: 3 })
        .map(({ textContent }) => textContent);

    view = withFile(READ);
    await open();

    expect(screen.getByRole("radiogroup", { name: QUESTION })).toBeDefined();
    expect(titles()).toContain("Your file");
    expect(titles()).not.toContain("Which row names your columns?");
  });

  it("confirms the row of names on the sheet", async () => {
    view = withFile(READ);
    await open();
    await choose("Row 3");
    await press("Use this row");

    expect(sent("POST header-row")).toEqual([
      {
        headerRow: 3,
        sheet: 3,
        expectedRevision: 5,
        operationId: ANY_ID,
      },
    ]);
  });

  it("refreshes the sheet and count before showing another preparer's rows", async () => {
    view = withFile(
      {
        ...READ,
        sheet: 2,
        summary: { ...READ.summary, sheet: "Old list", rows: 2 },
      },
      { headerRow: 1, separator: null, sheet: 2, confirmed: true, columns: [] },
    );
    await open();

    answers.set("GET file", () => {
      view = { ...withFile(READ), revision: 6 };
      const { reason, nextStep, status } = OUTCOMES.changed_elsewhere;

      answers.delete("GET file");

      return Response.json(
        { error: reason, code: "changed_elsewhere", nextStep },
        { status },
      );
    });

    fireEvent.click(screen.getByRole("button", { name: /^File/ }));
    await pass();

    const summary = screen.getByRole("region", {
      name: "What we found in your file",
    });

    expect(within(summary).getByText(LONG_NAME)).toBeDefined();
    expect(within(summary).getByText("100")).toBeDefined();
    expect(
      previews.map((query) => [query.get("fileId"), query.get("sheet")]),
    ).toEqual([
      [readFile().id, "2"],
      [readFile().id, "3"],
    ]);
    await choose("Row 3");
    await press("Use this row");
    expect(sent("POST header-row")).toMatchObject([
      { sheet: 3, headerRow: 3, expectedRevision: 7 },
    ]);
  });

  it("takes another sheet only when it differs, and says first what is asked again", async () => {
    view = withFile(READ, {
      headerRow: 3,
      separator: null,
      sheet: 3,
      confirmed: true,
      columns: [],
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: /^File/ }));
    await pass();

    expect(
      screen.getByText("Another sheet means you confirm your columns again."),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Read this sheet" }),
    ).toBeNull();
    expect(screen.getByRole("radio", { name: LONG_NAME })).toHaveProperty(
      "ariaChecked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Row 3" })).toBeDefined();

    await choose("Read me");
    expect(screen.queryByRole("radio", { name: "Row 3" })).toBeNull();
    await press("Read this sheet");

    expect(sent("POST file/read")).toMatchObject([{ sheet: 1 }]);
  });

  it("shows no sheet to choose while the file is read", async () => {
    view = withFile({
      ...NEEDED,
      state: "reading",
      sheet: 3,
      advice: FILE_STATE_WORDS.reading,
    });
    await open();

    expect(screen.queryByRole("radiogroup", { name: QUESTION })).toBeNull();
  });

  it("shows no conflict notice when a lost sheet choice already finished on the same sheet", async () => {
    view = withFile(NEEDED);
    await open();

    answers.set("POST file/read", () => {
      const { reason, nextStep, status } = OUTCOMES.changed_elsewhere;

      view = { ...withFile(READ), revision: 6 };

      return Response.json(
        { error: reason, code: "changed_elsewhere", nextStep },
        { status },
      );
    });

    await choose(LONG_NAME);
    await press("Read this sheet");

    expect(screen.getByRole("radio", { name: LONG_NAME })).toHaveProperty(
      "ariaChecked",
      "true",
    );
    expect(screen.queryByText(OUTCOMES.changed_elsewhere.reason)).toBeNull();
  });

  it("shows the conflict notice when another preparer already read a different sheet", async () => {
    view = withFile(NEEDED);
    await open();

    answers.set("POST file/read", () => {
      const { reason, nextStep, status } = OUTCOMES.changed_elsewhere;

      view = {
        ...withFile({
          ...READ,
          sheet: 2,
          summary: { ...READ.summary, sheet: "Old list", rows: 2 },
        }),
        revision: 6,
      };

      return Response.json(
        { error: reason, code: "changed_elsewhere", nextStep },
        { status },
      );
    });

    await choose(LONG_NAME);
    await press("Read this sheet");

    expect(screen.getByRole("radio", { name: /Old list/ })).toHaveProperty(
      "ariaChecked",
      "true",
    );
    expect(screen.getByText(OUTCOMES.changed_elsewhere.reason)).toBeDefined();
  });
});
