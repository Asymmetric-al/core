// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  FileStartAnswer,
  ImportAnswer,
  RefusalAnswer,
  SavedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  GROUP_WORDS,
  RESULT_WORDS,
  rowsFinished,
  notStarted,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { openUploadScope, readFile } from "./file-fixture";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";
const FILE_NAME = "Families of the north.csv";

const FIELDS = [
  {
    key: "first_name",
    label: "First name",
    required: true,
    address: false,
    kind: "text",
    blankTokens: ["N/A"],
  },
  {
    key: "email",
    label: "Email",
    required: false,
    address: false,
    kind: "email",
    blankTokens: ["N/A"],
  },
];

const NO_OUTCOMES: ImportAnswer["outcomes"] = {
  written: 0,
  notWritten: 0,
  filledIn: 0,
  notFilledIn: 0,
  kept: 0,
  allKept: 0,
};

const DRAFT: ImportAnswer = {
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
  outcomes: NO_OUTCOMES,
  whatChanged: null,
  confirm: null,
  accessEnds: null,
  end: null,
  confirmUnchecked: false,
  leftOut: [],
  notWritten: [],
  cannotConfirm: null,
  confirmNote: null,
  notice: null,
  prepared: {
    maySeeFileName: true,
    file: null,
    mapping: null,
    fields: FIELDS,
    picked: null,
    lockedFields: [],
  },
};

const WITH_FILE: ImportAnswer = {
  ...DRAFT,
  prepared: {
    file: readFile({ name: FILE_NAME }),
    mapping: null,
    fields: FIELDS,
    picked: null,
    lockedFields: [],
  },
};

const WITH_COLUMNS: ImportAnswer = {
  ...DRAFT,
  prepared: {
    file: readFile({ name: FILE_NAME }),
    fields: FIELDS,
    picked: null,
    lockedFields: [],
    mapping: {
      headerRow: 1,
      separator: ",",
      sheet: null,
      confirmed: false,
      columns: FIELDS.map(({ key, label }, index) => ({
        column: index + 1,
        header: label,
        empty: false,
        proposed: key,
        examples: [],
        field: null,
      })),
    },
  },
};

const importing = (written: number, rows = 150): ImportAnswer => ({
  ...DRAFT,
  status: { code: "importing", label: "Importing" },
  confirmed: true,
  plan: { revision: 1, rows, new: rows, updates: 0, needsFixing: 0 },
  outcomes: { ...NO_OUTCOMES, written, notWritten: 0 },
  notice: "You can leave this page.",
});

const AFTER_ANOTHER =
  "Waiting to start, after Dana Reyes's People import (started 3 December 2026, 5:00 PM Eastern Standard Time).";

const WAITING: ImportAnswer = {
  ...importing(0),
  status: { code: "waiting_to_start", label: "Waiting to start" },
  notice: AFTER_ANOTHER,
};

const NOT_STARTED =
  "The check of these rows was out of date when this import could start. Nothing was added. Start a new import with your file.";

const STOPPED: ImportAnswer = {
  ...WAITING,
  status: { code: "stopped", label: "Stopped" },
  notice: NOT_STARTED,
};

const answer = (
  body: ImportAnswer | FileStartAnswer | SavedAnswer | RefusalAnswer,
  status = 200,
) => Response.json(body, { status });

const refuse = (code: OutcomeCode) => {
  const { reason, nextStep, status } = OUTCOMES[code];

  return answer({ error: reason, code, nextStep }, status);
};

type Reply = () => Response | Promise<Response>;

let replies: Map<string, Reply>;

let asked: {
  readonly address: string;
  readonly body: {
    readonly query: Readonly<Record<string, string>>;
    readonly sent: BodyInit | null | undefined;
  };
}[];

let spoken: string[];
let observer: MutationObserver;

const timesAsked = (address: string) =>
  asked.filter((request) => request.address === address).length;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (hidden = false) => {
  render(
    <NuqsTestingAdapter>
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await pass();
};

const choose = async (name: string, index = 0) => {
  const choice = screen.getAllByRole("radio", { name })[index];
  fireEvent.click(choice ?? document.body);
  await pass();
};

const shows = (view: ImportAnswer) => {
  replies.set("GET", () => answer(view));
};

const showsFile = (start: FileStartAnswer) => {
  replies.set("GET file", () => answer(start));
};

const giveFile = async () => {
  const input = document.querySelector('input[type="file"]');

  fireEvent.change(input ?? document.body, {
    target: { files: [new File(["First name\nAna"], FILE_NAME)] },
  });
  await pass();
};

beforeEach(async () => {
  await openUploadScope();
  vi.useFakeTimers();
  replies = new Map();
  asked = [];
  spoken = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const step = url.pathname.split(ID).at(-1)?.slice(1) ?? "";
    const address = `${init?.method ?? "GET"} ${step}`.trim();
    asked.push({
      address,
      body: { query: Object.fromEntries(url.searchParams), sent: init?.body },
    });

    const reply = replies.get(address);

    return reply === undefined ? refuse("request_refused") : await reply();
  });
  observer = new MutationObserver(() => {
    const text = document.querySelector('[aria-live="polite"]')?.textContent;

    if (text && text !== spoken.at(-1)) {
      spoken.push(text);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  observer.disconnect();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2557 Hide values on the File step", () => {
  it("names the chosen file nowhere on the page while values are hidden", async () => {
    shows({ ...DRAFT, hidden: true, name: null });
    await open(true);
    await giveFile();

    expect(screen.getByText("File name hidden")).toBeDefined();
    expect(document.documentElement.outerHTML).not.toContain("Families");
    expect(spoken.join(" ")).not.toContain("Families");
  });

  it("does not name the chosen file for Prepare alone", async () => {
    shows({
      ...DRAFT,
      prepared: {
        file: null,
        mapping: null,
        picked: null,
        fields: FIELDS,
        lockedFields: [],
      },
    });
    await open();
    await giveFile();

    expect(document.documentElement.outerHTML).not.toContain("Families");
    expect(spoken.join(" ")).not.toContain("Families");
  });

  it("names it while values are shown", async () => {
    shows(DRAFT);
    await open();
    await giveFile();

    expect(screen.getByText(FILE_NAME)).toBeDefined();
  });
});

describe("#2566 following an import", () => {
  it("shows progress without opening individual rows or offering an action", async () => {
    shows({ ...importing(10), followOnly: true, prepared: null });
    await open();

    expect(
      screen.getByRole("button", { name: "Request access" }),
    ).toBeDefined();
    expect(screen.getByText("Grace Field")).toBeDefined();
    expect(screen.getByText("10")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Show each row" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop import" })).toBeNull();
  });
});

describe("#2557 an import that can no longer be read", () => {
  it.each(["access_refused", "sign_in_needed", "import_not_found"] as const)(
    "is taken off the screen after %s, and asked for no more",
    async (code) => {
      shows(importing(100));
      await open();
      expect(screen.getByText("Saving 100 of 150 rows")).toBeDefined();

      replies.set("GET", () => refuse(code));
      await pass(2000);

      expect(screen.queryByText("Saving 100 of 150 rows")).toBeNull();
      expect(screen.getByText(OUTCOMES[code].reason)).toBeDefined();

      const before = timesAsked("GET");
      await pass(20_000);
      expect(timesAsked("GET")).toBe(before);
    },
  );

  it.each([
    [
      "no answer",
      () => {
        throw new Error("offline");
      },
    ],
    ["an outage", () => refuse("temporarily_unavailable")],
  ])(
    "keeps its last state after %s, says so, and goes on by itself",
    async (_, fail) => {
      shows(importing(100));
      await open();
      replies.set("GET", fail);
      await pass(10_000);

      expect(screen.getByText("Saving 100 of 150 rows")).toBeDefined();
      expect(
        screen.getByText("We can't refresh this import right now."),
      ).toBeDefined();
      expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();

      shows(importing(150));
      await pass(10_000);

      expect(screen.getByText("Saving 150 of 150 rows")).toBeDefined();
      expect(
        screen.queryByText("We can't refresh this import right now."),
      ).toBeNull();
    },
  );

  it("keeps its last state after any other refusal, and asks again only when somebody wants it", async () => {
    shows(importing(100));
    await open();
    replies.set("GET", () => refuse("request_refused"));
    await pass(10_000);

    expect(screen.getByText("Saving 100 of 150 rows")).toBeDefined();
    const before = timesAsked("GET");
    await pass(30_000);
    expect(timesAsked("GET")).toBe(before);

    shows(importing(150));
    await press("Try again");
    expect(screen.getByText("Saving 150 of 150 rows")).toBeDefined();
  });

  it("shows the state after a change, also when a read was already on its way", async () => {
    const checking: ImportAnswer = {
      ...WITH_FILE,
      status: { code: "checking_file", label: "Checking file" },
    };

    const late = Promise.withResolvers<Response>();
    shows(checking);
    showsFile({
      separator: ",",
      rows: [{ row: 1, cells: ["First name", "Email"], count: 2 }],
    });
    await open();
    await choose("Row 1");

    replies.set("GET", async () => await late.promise);
    await pass(5000);
    shows({ ...WITH_COLUMNS, revision: 4 });
    replies.set("POST header-row", () => answer({ importId: ID, revision: 4 }));
    await press("Use this row");
    late.resolve(answer(checking));
    await pass();

    expect(
      screen.getByRole("heading", { name: "Confirm your columns" }),
    ).toBeDefined();
  });
});

describe("#2557 a person who may look but not prepare", () => {
  it("sees File and Columns as finished, and can open neither", async () => {
    shows({
      ...DRAFT,
      prepared: null,
      status: { code: "ready_to_review", label: "Ready to review" },
      plan: { revision: 1, rows: 3, new: 3, updates: 0, needsFixing: 0 },
    });
    await open();

    const [file, columns] = within(
      screen.getByRole("navigation", { name: "Steps of this import" }),
    ).getAllByRole("listitem");

    expect(file?.textContent).toContain("Finished");
    expect(columns?.textContent).toContain("Finished");
    fireEvent.click(within(file ?? document.body).getByRole("button"));
    await pass();
    expect(
      screen.getByRole("heading", { name: "Review and import" }),
    ).toBeDefined();
  });
});

describe("#2557 the Columns step", () => {
  it("goes on from the saved columns when the check of the rows is refused", async () => {
    shows(WITH_COLUMNS);
    await open();
    await choose("Use as First name");
    await choose("Use as Email");
    replies.set("POST columns", () => {
      shows({ ...WITH_COLUMNS, revision: 4 });

      return answer({ importId: ID, revision: 4 });
    });
    replies.set("POST plan", () => refuse("file_over_limits"));
    await press("Check the rows");

    expect(screen.getByText(OUTCOMES.file_over_limits.reason)).toBeDefined();
    expect(document.activeElement).not.toBe(document.body);

    fireEvent.click(screen.getByRole("button", { name: /^File/ }));
    await pass();
    await press("Choose another file");
    await giveFile();

    const started = asked.find(({ address }) => address === "POST file");

    expect(started?.body.sent).toContain('"expectedRevision":4');
  });

  it("ties the error to each column without a choice", async () => {
    shows(WITH_COLUMNS);
    await open();
    await choose("Use as First name");
    await press("Check the rows");

    const [first, second] = screen.getAllByRole("radiogroup");
    const error = screen.getByText("Confirm each column first.");

    expect(first?.getAttribute("aria-invalid")).toBeNull();
    expect(second?.getAttribute("aria-invalid")).toBe("true");
    expect(second?.getAttribute("aria-describedby")).toBe(error.id);
    expect(error.id).not.toBe("");
  });
});

describe("#2568 where the addresses of a file come from", () => {
  const QUESTION = COLUMN_WORDS.addressSource;

  const STREET = {
    key: "street",
    label: "Street",
    required: false,
    address: true,
    kind: "text",
    blankTokens: ["N/A"],
  };

  const withAddress = (
    saved?: boolean,
  ): Omit<ImportAnswer, "prepared"> & {
    prepared: NonNullable<ImportAnswer["prepared"]>;
  } => ({
    ...DRAFT,
    prepared: {
      file: readFile({ name: FILE_NAME }),
      fields: [...FIELDS.slice(0, 1), STREET],
      picked: null,
      lockedFields: [],
      mapping: {
        headerRow: 1,
        separator: ",",
        sheet: null,
        confirmed: saved !== undefined,
        columns: ["first_name", "street"].map((key, index) => ({
          column: index + 1,
          header: key,
          empty: false,
          proposed: key,
          examples: [],
          field: saved === undefined ? null : key,
          fromAddressService: key === "street" ? saved : undefined,
        })),
      },
    },
  });

  const question = () => screen.queryByRole("radiogroup", { name: QUESTION });

  const sentColumns = () => {
    const { sent } = z
      .object({ sent: z.string() })
      .parse(asked.find(({ address }) => address === "POST columns")?.body);

    return z.record(z.string(), z.json()).parse(JSON.parse(sent));
  };

  it("is asked only when an address column is used", async () => {
    shows(withAddress());
    await open();
    expect(question()).toBeNull();

    await choose("Use as Street");
    expect(question()).not.toBeNull();
  });

  it("has no answer chosen, and stops without one", async () => {
    shows(withAddress());
    await open();
    await choose("Use as First name");
    await choose("Use as Street");

    const choices = within(question() ?? document.body).getAllByRole("radio");

    expect(
      choices.map((choice) => choice.getAttribute("aria-checked")),
    ).toEqual(["false", "false"]);

    await press("Check the rows");

    const error = screen.getByText(COLUMN_WORDS.answerFirst);

    expect(asked.some(({ address }) => address === "POST columns")).toBe(false);
    expect(question()?.getAttribute("aria-invalid")).toBe("true");
    expect(question()?.getAttribute("aria-describedby")).toContain(error.id);
    expect(document.activeElement).toBe(choices[0]);

    await choose(COLUMN_WORDS.notFromService);
    expect(screen.queryByText(COLUMN_WORDS.answerFirst)).toBeNull();
  });

  it.each([
    [COLUMN_WORDS.fromService, true],
    [COLUMN_WORDS.notFromService, false],
  ])("sends the answer %s with the columns", async (label, expected) => {
    shows(withAddress());
    await open();
    await choose("Use as First name");
    await choose("Use as Street");
    await choose(label);
    await press("Check the rows");

    expect(sentColumns()).toMatchObject({ addressService: expected });
  });

  it("sends no answer when the address column is left out", async () => {
    shows(withAddress());
    await open();
    await choose("Use as First name");
    await choose(COLUMN_WORDS.leaveOut, 1);
    await choose("We don't need it in Asym");
    await press("Check the rows");

    expect(sentColumns()).not.toHaveProperty("addressService");
  });

  it("shows the answer that was saved", async () => {
    shows(withAddress(true));
    await open();

    expect(
      screen
        .getByRole("radio", { name: COLUMN_WORDS.fromService })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("#2568 the results of an import that updates people", () => {
  const done: ImportAnswer = {
    ...importing(1, 4),
    status: { code: "done", label: "Done" },
    plan: { revision: 1, rows: 4, new: 1, updates: 3, needsFixing: 0 },
    outcomes: {
      written: 1,
      notWritten: 0,
      filledIn: 1,
      notFilledIn: 1,
      kept: 1,
      allKept: 7,
    },
    groups: [
      { group: "new", label: "New", rows: 1 },
      { group: "fill_in", label: "Will be filled in", rows: 2 },
      { group: "kept", label: GROUP_WORDS.kept, rows: 1 },
    ],
  };

  it("counts each outcome, and lists no group twice", async () => {
    shows(done);
    await open();

    expect(screen.getAllByText(RESULT_WORDS.filledIn).length).toBeGreaterThan(
      0,
    );
    expect(
      screen.getAllByText(RESULT_WORDS.notFilledIn).length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getAllByText(GROUP_WORDS.kept)
        .map(
          (name) =>
            name
              .closest('[data-slot="metric-card"]')
              ?.querySelector('[data-slot="card-title"]')?.textContent,
        ),
    ).toContain("7");
    expect(screen.queryByText(GROUP_WORDS.fill_in)).toBeNull();
  });

  it("shows what stays open on a row below what happened to it", async () => {
    replies.set("GET outcomes", () =>
      Response.json({
        rows: [
          { row: 3, happened: "Filled in", nextStep: null, notes: ["A note."] },
        ],
        nextAfterRow: null,
        notOpen: null,
      }),
    );
    shows(done);
    await open();
    await pass();

    expect(screen.getAllByText("A note.").length).toBeGreaterThan(0);
  });

  it("counts the rows of both kinds while it runs", async () => {
    shows({
      ...done,
      status: { code: "importing", label: "Importing" },
      outcomes: { ...done.outcomes, notFilledIn: 0, kept: 0, allKept: 0 },
    });
    await open();

    expect(screen.getAllByText(/Saving 2 of 4 rows/).length).toBeGreaterThan(0);
  });
});

describe("#2557 the rows of the file", () => {
  it("rechecks the filename when Back restores a cached File step", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 60_000 } },
    });

    const page = (mode: "hidden" | "visible") => (
      <NuqsTestingAdapter>
        <QueryClientProvider client={client}>
          <Activity mode={mode}>
            <ImportSteps importId={ID} hidden={false} />
          </Activity>
        </QueryClientProvider>
      </NuqsTestingAdapter>
    );

    shows(WITH_FILE);
    showsFile({
      separator: ",",
      rows: [{ row: 1, cells: ["Email"], count: 1 }],
    });
    const view = render(page("visible"));
    await pass();
    expect(screen.getByText(FILE_NAME)).toBeDefined();
    view.rerender(page("hidden"));
    const latest = Promise.withResolvers<Response>();
    replies.set("GET", async () => await latest.promise);
    view.rerender(page("visible"));
    expect(screen.queryByText(FILE_NAME)).toBeNull();
    await pass();
    expect(screen.queryByText(FILE_NAME)).toBeNull();
    latest.resolve(
      answer({
        ...WITH_FILE,
        prepared: {
          file: readFile({ name: null }),
          mapping: null,
          fields: FIELDS,
          picked: null,
          lockedFields: [],
        },
      }),
    );
    await pass();
    expect(screen.getByText("File name hidden")).toBeDefined();
    expect(screen.getByRole("radio", { name: "Row 1" })).toBeDefined();
  });

  it("offers no row to use before the separator is known", async () => {
    shows({
      ...WITH_FILE,
      prepared: {
        file: readFile({
          state: "separator_needed",
          otherSeparator: true,
          separator: null,
          summary: null,
          advice: {
            happened: OUTCOMES.separator_needed.reason,
            nextStep: OUTCOMES.separator_needed.nextStep,
          },
        }),
        mapping: null,
        fields: FIELDS,
        picked: null,
        lockedFields: [],
      },
    });
    showsFile({ separator: null, rows: [] });
    await open();

    expect(
      screen.getAllByText(
        "We couldn't tell what separates the values in this file.",
      ),
    ).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Use this row" })).toBeNull();
    expect(screen.queryByText("This file has no rows to add.")).toBeNull();
  });

  it("says that a file has no rows, and what to do", async () => {
    shows(WITH_FILE);
    showsFile({ separator: ",", rows: [] });
    await open();

    expect(screen.getByText("This file has no rows to add.")).toBeDefined();
    expect(screen.getByText("Choose another file.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Use this row" })).toBeNull();
  });

  it.each([false, true])(
    "keeps the warning and the way back when a closed column can't be told apart (values hidden %s)",
    async (hidden) => {
      shows({ ...WITH_FILE, hidden });
      replies.set("GET file", () =>
        answer(
          asked.at(-1)?.body.query.separator === ";"
            ? {
                separator: ";",
                withheld: true,
                rows: [{ row: 1, cells: null, count: 1 }],
              }
            : {
                separator: ",",
                rows: [
                  {
                    row: 1,
                    cells: hidden ? null : ["First name", ""],
                    count: 2,
                  },
                ],
              },
        ),
      );
      await open(hidden);
      const comma = screen.getByRole("radio", { name: "Comma" });
      const semicolon = screen.getByRole("radio", { name: "Semicolon" });

      comma.focus();
      fireEvent.keyDown(comma, { key: "ArrowRight" });
      await pass();

      expect(document.activeElement).toBe(semicolon);

      expect(
        screen
          .getByText("This file has a column you can't see.")
          .closest('[role="alert"]'),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Choose another file" }),
      ).toBeDefined();
      expect(
        screen.queryByText("Your access to these rows changed."),
      ).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: "Read the file with this separator",
        }),
      ).toBeNull();
      expect(document.body.textContent).not.toContain("Values hidden");

      fireEvent.keyDown(semicolon, { key: "ArrowLeft" });
      await pass();

      expect(document.activeElement).toBe(comma);

      expect(
        screen.queryByText("This file has a column you can't see."),
      ).toBeNull();
      expect(screen.getByRole("radio", { name: "Row 1" })).toBeDefined();
    },
  );

  it("can be read again after a failure, with the chosen separator", async () => {
    shows(WITH_FILE);
    showsFile({ separator: ",", rows: [{ row: 1, cells: ["a"], count: 1 }] });
    await open();
    replies.set("GET file", () => {
      throw new Error("offline");
    });
    await choose("Semicolon");
    await pass(10_000);

    expect(
      screen
        .getByRole("radio", { name: "Semicolon" })
        .getAttribute("aria-checked"),
    ).toBe("true");

    showsFile({ separator: ";", rows: [{ row: 1, cells: ["b"], count: 1 }] });
    await press("Try again");
    expect(screen.getByText("b")).toBeDefined();
    expect(asked.at(-1)).toMatchObject({ body: { query: { separator: ";" } } });
  });
});

describe("#2557 the status of an import", () => {
  it.each([
    ["draft", "Draft", "bg-secondary"],
    ["checking_file", "Checking file", "text-info"],
    ["ready_to_review", "Ready to review", "text-info"],
    ["waiting_to_start", "Waiting to start", "text-info"],
    ["importing", "Importing", "text-info"],
    ["done", "Done", "text-success"],
    ["needs_attention", "Needs attention", "text-warning"],
    ["stopped", "Stopped", "text-warning"],
    ["stopping", "Stopping", "text-info"],
    ["failed", "Failed", "text-destructive"],
    ["discarded", "Discarded", "bg-secondary"],
  ] as const)(
    "shows %s as words, an icon and a colour",
    async (code, label, colour) => {
      shows({ ...importing(3, 3), status: { code, label } });
      await open();

      const badge = document.querySelector('[data-slot="badge"][data-status]');

      expect(badge?.textContent).toBe(label);
      expect(badge?.className).toContain(colour);
      expect(badge?.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
    },
  );

  it("speaks a phase once, with its real count, and no later count", async () => {
    shows(importing(100));
    await open();
    spoken = [];
    await pass(1500);
    shows(importing(110));
    await pass(4000);
    shows(importing(120));
    await pass(4000);

    shows({
      ...importing(120),
      status: { code: "stopping", label: "Stopping" },
    });
    await pass(4000);

    expect(spoken).toEqual([
      "Importing. Saving 100 of 150 rows.",
      "Stopping. 120 of 150 rows finished.",
    ]);
  });

  it("counts one row as one row", () => {
    expect(rowsFinished(1, 1)).toBe("1 of 1 row finished");
    expect(rowsFinished(1, 2)).toBe("1 of 2 rows finished");
  });
});

describe("#2571 an import that waits for its turn", () => {
  it("says what it waits for, and goes on by itself when it starts", async () => {
    shows(WAITING);
    await open();

    expect(screen.getByText(AFTER_ANOTHER)).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Add / })).toBeNull();

    shows(importing(100));
    await pass(5000);

    expect(screen.queryByText(AFTER_ANOTHER)).toBeNull();
    expect(screen.getByText("Saving 100 of 150 rows")).toBeDefined();
    expect(screen.getByText("You can leave this page.")).toBeDefined();
  });

  it("asks every five seconds while it waits", async () => {
    shows(WAITING);
    await open();
    const before = timesAsked("GET");
    await pass(4000);

    expect(timesAsked("GET")).toBe(before);

    await pass(11_000);

    expect(timesAsked("GET")).toBe(before + 3);
  });

  it("asks nothing more, and shows no count, when it stopped before it began", async () => {
    shows(WAITING);
    await open();
    await pass(1500);
    spoken = [];
    shows(STOPPED);
    await pass(5000);

    expect(screen.getByText(NOT_STARTED)).toBeDefined();
    expect(document.body.textContent).not.toContain("rows finished");
    expect(spoken).toEqual([`Stopped. ${NOT_STARTED}`]);

    const before = timesAsked("GET");
    await pass(30_000);

    expect(timesAsked("GET")).toBe(before);
  });

  it.each(["file_infected", "upload_out_of_date"] as const)(
    "names only a way on that it has when it stopped for %s",
    async (code) => {
      const notice = notStarted(code, OUTCOMES[code], true);
      shows({ ...STOPPED, notice });
      await open();

      expect(screen.getByText(notice)).toBeDefined();
      expect(notice).toContain("Start a new import with another file.");
      expect(screen.queryByText(/choose another file/iu)).toBeNull();
      expect(screen.queryByText(/choose the file again/iu)).toBeNull();
    },
  );
});
