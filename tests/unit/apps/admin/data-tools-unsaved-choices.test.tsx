// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { JSDOM } from "jsdom";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import { runDetached } from "../../../../apps/admin/lib/detached";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  ImportAnswer,
  ImportColumnAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  COLUMN_WORDS,
  FILE_WORDS,
  PAGE_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import {
  answerSave,
  changedBy,
  readSave,
  saved,
  TOO_LATE,
} from "./draft-saves-fixture";
import type { DraftSave } from "./draft-saves-fixture";
import { openUploadScope, readFile } from "./file-fixture";
import { ID, importWith, namesOfChanges, refuse } from "./review-page-fixture";

declare const jsdom: JSDOM;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const OTHER_ID = "0c9d2f34-1b7e-4a52-8f60-3f2f6d8e7a55";

const NOT_SAVED =
  "Your choices are still here, but they aren't saved. Save them now or show the saved choices.";

const NO_ANSWER = "We didn't get an answer";
const NOT_YET = "Not saved yet.";
const SAVED = "Your choices are saved.";
const SAVING = "Saving your choices…";
const SAVE_MINE = "Save my choices";
const SHOW_SAVED = "Show the saved choices";
const TO_COLUMNS = "Go to the Columns step";
const TO_FILE = "Go to the File step";
const COLUMNS_WAIT = "Your choices on the Columns step aren't saved yet.";
const FILE_WAITS = "Your choices on the File step aren't saved yet.";
const COLUMNS = "Confirm your columns";
const REVIEW = "Review and import";
const CONFIRM = "Add 3 people";
const CLOSE_FIRST = "Close your earlier choices before you start this import.";
const NOT_NEEDED = "We don't need it in Asym";

type Prepared = NonNullable<ImportAnswer["prepared"]>;

type Mapping = NonNullable<Prepared["mapping"]>;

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

const DOUBT = {
  happened: "Row 3 holds a value that looks like a card number.",
  nextStep: "Leave this column out unless you know it's something else.",
};

const preparedWith = (mapping: Partial<Mapping> = {}): Prepared => ({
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
    ...mapping,
  },
});

const draftAt = (
  revision: number,
  prepared: Prepared | null,
  more: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    {},
    {
      status: { code: "checking_file", label: "Checking file" },
      groups: [],
      plan: null,
      revision,
      prepared,
      ...more,
    },
  );

const DRAFT = draftAt(3, preparedWith());
const NO_COLUMNS = draftAt(3, { ...preparedWith(), mapping: null });

const withPlan = (
  { prepared, revision }: ImportAnswer,
  more: Partial<ImportAnswer> = {},
): ImportAnswer =>
  importWith(
    { new: 3 },
    {
      confirm: CONFIRM,
      revision,
      prepared: prepared && {
        ...prepared,
        mapping: prepared.mapping && { ...prepared.mapping, confirmed: true },
      },
      ...more,
    },
  );

const USED = [
  column(1, "Given name", "first_name", { field: "first_name" }),
  column(2, "Mail", "email", { field: "email" }),
  column(3, "Orders", "notes", { doubt: DOUBT, reason: "not_needed" }),
];

const CHECKED = withPlan(draftAt(6, preparedWith({ columns: USED })));

const CORRECTED = withPlan(
  draftAt(6, preparedWith({ columns: USED, hasEdits: true })),
);

const withAnswerFor = (
  asks: Partial<Prepared["fields"][number]>,
  more: Partial<Prepared> = {},
): ImportAnswer =>
  draftAt(3, {
    ...preparedWith({
      columns: [
        column(1, "Given name", "first_name", {
          field: "first_name",
          chosen: true,
        }),
        column(2, "Other", "other", { field: "other", chosen: true }),
      ],
    }),
    fields: [
      field("first_name", "First name"),
      { ...field("other", "Other"), ...asks },
    ],
    ...more,
  });

const WITH_IDS = withAnswerFor(
  { kind: "source_id" },
  {
    sources: {
      fields: ["other"],
      known: [{ id: OTHER_ID, label: "Old donor list" }],
      chosen: null,
    },
  },
);

const WITH_ADDRESSES = withAnswerFor({ address: true });

type Reply = (usual: () => Response) => Promise<Response> | Response;

let view: ImportAnswer;
let asked: { readonly address: string; readonly body: string }[];
let once: Map<string, Reply[]>;
let always: Map<string, Reply>;
let recorded: Set<string>;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (shown = view, client = new QueryClient()) => {
  view = shown;

  const contentOf = ({ id, hidden }: Pick<ImportAnswer, "hidden" | "id">) => (
    <NuqsTestingAdapter>
      <QueryClientProvider client={client}>
        <ImportSteps importId={id} hidden={hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );

  const content = contentOf(shown);
  const { rerender } = render(<Activity>{content}</Activity>);
  await pass();

  return {
    client,
    turn: async (mode: "hidden" | "visible", hidden = shown.hidden) => {
      rerender(
        <Activity mode={mode}>
          {hidden === shown.hidden ? content : contentOf({ ...shown, hidden })}
        </Activity>,
      );
      await pass();
    },
    switchTo: async (next: ImportAnswer) => {
      view = next;
      rerender(<Activity>{contentOf(next)}</Activity>);
      await pass();
    },
  };
};

const readsAgain = async (client: QueryClient, shown: ImportAnswer) => {
  view = shown;
  runDetached(
    client.invalidateQueries({ queryKey: ["data-tools", "import", ID] }),
  );
  await pass();
};

const reopen = async () => {
  cleanup();
  await open();
};

const answerNext = (address: string, ...replies: readonly Reply[]) => {
  once.set(address, [...(once.get(address) ?? []), ...replies]);
};

const lost: Reply = () => {
  throw new TypeError("Failed to fetch");
};

const lostAfterwards: Reply = (usual) => {
  usual();

  throw new TypeError("Failed to fetch");
};

const lostWhile =
  (change: () => void): Reply =>
  (usual) => {
    change();

    return lost(usual);
  };

const repeated = (reply: Reply, times: number) =>
  Array.from({ length: times }, () => reply);

const slowly = (address: string, reply: Reply = (usual) => usual()) => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  answerNext(address, async (usual) => {
    await promise;

    return await reply(usual);
  });

  return async () => {
    resolve(undefined);
    await pass();
  };
};

const changedColumns = (
  change: (each: ImportColumnAnswer) => ImportColumnAnswer,
): Prepared | null => {
  const { prepared } = view;

  return (
    prepared && {
      ...prepared,
      mapping: prepared.mapping && {
        ...prepared.mapping,
        confirmed: false,
        columns: prepared.mapping.columns.map(change),
      },
    }
  );
};

const leftOut = (
  number: number,
  reason: ImportColumnAnswer["reason"] = "not_needed",
) => {
  view = draftAt(
    view.revision + 1,
    changedColumns((each) =>
      each.column === number
        ? { ...each, field: null, reason, rules: undefined }
        : each,
    ),
  );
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

const leaveOut = async (name: string, reason = NOT_NEEDED) => {
  await choose(name, "Leave out");
  await choose(name, reason);
};

const reasonField = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Why it's something else",
  });

const write = async (text: string) => {
  await choose("Orders", "This is something else");
  fireEvent.change(reasonField(), { target: { value: text } });
  await pass();
};

const button = (name: RegExp | string) =>
  screen.queryByRole("button", { name });

const press = async (name: RegExp | string) => {
  const pressed = screen.getByRole("button", { name });
  pressed.focus();
  fireEvent.click(pressed);
  await pass();
};

const isPicked = (name: string) =>
  screen.getByRole("radio", { name }).getAttribute("aria-checked") === "true";

const pick = async (name: string) => {
  fireEvent.click(screen.getByRole("radio", { name }));
  await pass();
};

const goTo = async (step: "Columns" | "File" | "Review and import") => {
  await press(new RegExp(`^${step} (?:To do|Finished|Needs fixing)`));
};

const stepHeading = () => screen.getAllByRole("heading", { level: 3 })[0];
const heading = () => stepHeading()?.textContent;

const describedBy = (element: HTMLElement | null) =>
  (element?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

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

const PICKS = "PATCH header-row";

const withOtherRow = (shown: ImportAnswer): ImportAnswer => ({
  ...shown,
  revision: 9,
  prepared: shown.prepared && {
    ...shown.prepared,
    mapping: shown.prepared.mapping && {
      ...shown.prepared.mapping,
      headerRow: 2,
    },
  },
});

const COLUMN_CHOICE = {
  what: "a column",
  listed: "Mail",
  address: "PATCH columns",
  shown: DRAFT,
  make: async () => {
    await leaveOut("Mail");
  },
  readAgain: withOtherRow(DRAFT),
};

const ROW_CHOICE = {
  what: "a picked row",
  listed: "Row 2",
  address: PICKS,
  shown: NO_COLUMNS,
  make: async () => {
    await pick("Row 2");
  },
  readAgain: draftAt(9, {
    ...preparedWith(),
    mapping: null,
    file: readFile({ readRevision: 2 }),
    picked: { headerRow: 1, separator: "," },
  }),
};

const CHOICES = [
  COLUMN_CHOICE,
  ROW_CHOICE,
  {
    what: "the system of the IDs",
    listed: "Old donor list",
    address: "PATCH columns",
    shown: WITH_IDS,
    make: async () => {
      await pick("Old donor list");
    },
    readAgain: withOtherRow(WITH_IDS),
  },
  {
    what: "the addresses",
    listed: COLUMN_WORDS.addressSource,
    address: "PATCH columns",
    shown: WITH_ADDRESSES,
    make: async () => {
      await pick(COLUMN_WORDS.fromService);
    },
    readAgain: withOtherRow(WITH_ADDRESSES),
  },
];

const OLD_SYSTEM = "0a3c6f5e-4d61-4a0b-8b1c-5e2f7d9c1a01";
const NEW_SYSTEM = "0a3c6f5e-4d61-4a0b-8b1c-5e2f7d9c1a02";
const SHOP = "0a3c6f5e-4d61-4a0b-8b1c-5e2f7d9c1a03";

const SYSTEMS = [
  { id: OLD_SYSTEM, label: "Old system" },
  { id: NEW_SYSTEM, label: "New system" },
  { id: SHOP, label: "Shop" },
];

const WITH_SYSTEMS = withAnswerFor(
  { kind: "source_id" },
  { sources: { fields: ["other"], known: SYSTEMS, chosen: OLD_SYSTEM } },
);

const ANSWERED = withPlan(
  draftAt(6, {
    ...preparedWith({
      columns: [
        column(1, "Street", "street", {
          field: "street",
          fromAddressService: false,
        }),
        column(2, "Old ID", "external_id", { field: "external_id" }),
      ],
    }),
    fields: [
      { ...field("street", "Street"), address: true },
      field("external_id", "ID in another system"),
    ],
    sources: { fields: ["external_id"], known: SYSTEMS, chosen: OLD_SYSTEM },
  }),
);

const TAKEN_BACK = [
  {
    what: "a column",
    shown: CHECKED,
    step: "Columns",
    address: "PATCH columns",
    make: async () => {
      await leaveOut("Mail");
    },
    takeBack: async () => {
      await choose("Mail", "Use as Email");
    },
    isBack: () => view.prepared?.mapping?.columns[1]?.field === "email",
  },
  {
    what: "a row",
    shown: CHECKED,
    step: "File",
    address: PICKS,
    make: async () => {
      await pick("Row 2");
    },
    takeBack: async () => {
      await pick("Row 1");
    },
    isBack: () => view.prepared?.picked?.headerRow === 1,
  },
  {
    what: "the answer about addresses",
    shown: ANSWERED,
    step: "Columns",
    address: "PATCH columns",
    make: async () => {
      await pick("Yes");
    },
    takeBack: async () => {
      await pick("No");
    },
    isBack: () =>
      view.prepared?.mapping?.columns[0]?.fromAddressService === false,
  },
  {
    what: "the system of the IDs",
    shown: ANSWERED,
    step: "Columns",
    address: "PATCH columns",
    make: async () => {
      await pick("New system");
    },
    takeBack: async () => {
      await pick("Old system");
    },
    isBack: () => view.prepared?.sources?.chosen === OLD_SYSTEM,
  },
] as const;

const askedFor = (address: string) =>
  asked.filter((each) => each.address === address);

const listed = () =>
  screen
    .queryAllByRole("region", {
      name: /^Your (?:earlier file choice|choices)$/,
    })
    .map(({ textContent }) => textContent)
    .join(" ");

const asksToStay = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
};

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

const usualAnswer = (address: string, body: string): Response => {
  const place = address.split(" ")[1] ?? "";

  if (address === "GET file") {
    return Response.json({
      separator: ",",
      rows: [1, 2].map((row) => ({
        row,
        cells: [`name ${row}`, `mail ${row}`],
        count: 2,
      })),
    });
  }

  if (address === "GET reversal") {
    return refuse("access_refused");
  }

  if (address.startsWith("GET")) {
    return Response.json(view);
  }

  if (address.startsWith("PATCH")) {
    const { operationId } = readSave(place, body);

    if (recorded.has(operationId)) {
      return Response.json({ importId: ID, revision: view.revision });
    }

    const { response, view: after } = answerSave(view, place, body);

    if (response.ok) {
      recorded.add(operationId);
    }

    view = after;

    return response;
  }

  if (address === "POST confirm") {
    return Response.json({
      importId: ID,
      revision: view.revision,
      started: true,
    });
  }

  if (address === "POST columns") {
    view = saved(view, readSave(place, body));
  } else {
    const after = { ...view, revision: view.revision + 1 };
    view = address === "POST plan" ? withPlan(after) : after;
  }

  return Response.json({ importId: ID, revision: view.revision });
};

beforeEach(() => {
  vi.useFakeTimers();
  view = DRAFT;
  asked = [];
  once = new Map();
  always = new Map();
  recorded = new Set();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const place = /\/imports\/[^/]+\/?(.*)$/u.exec(pathname)?.[1] ?? "";
    const address = `${init?.method ?? "GET"} ${place}`.trim();
    const body = z.string().catch("").parse(init?.body);
    asked.push({ address, body });
    await Promise.resolve();

    const usual = () => usualAnswer(address, body);
    const reply = once.get(address)?.shift() ?? always.get(address);

    return reply === undefined ? usual() : await reply(usual);
  });
});

afterEach(async () => {
  cleanup();
  window.history.replaceState(null, "", "/");
  await pass(60_000);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("#2566 a choice after another change was refused", () => {
  const BACK = "Go back to what was checked";

  const pickedAnother = (): ImportAnswer => ({
    ...CHECKED,
    confirm: null,
    readingChanged: true,
    cannotConfirm: {
      happened:
        "The row of names or the separator was changed after this check.",
      nextStep: "Finish the File step, or go back to what was checked.",
    },
    prepared: CHECKED.prepared && {
      ...CHECKED.prepared,
      picked: { headerRow: 2, separator: "," },
    },
  });

  const needsCheck = (): ImportAnswer => ({
    ...CHECKED,
    plan: CHECKED.plan && { ...CHECKED.plan, needsCheck: true },
  });

  it.each([
    [CONFIRM, "POST confirm", CHECKED],
    [BACK, PICKS, pickedAnother()],
    ["Check the rows again", "POST plan", needsCheck()],
  ])("is saved when %s was refused", async (name, address, shown) => {
    await open(shown);
    answerNext(address, () => {
      leftOut(3, "not_sure");

      return changedBy(TOO_LATE);
    });
    await press(name);

    expect(heading()).toBe(COLUMNS);
    expect(alertText()).toContain(TOO_LATE);

    await leaveOut("Mail");
    await leaveOut("Given name");
    expect(sentIn()).toEqual([
      [7, [2]],
      [8, [1]],
    ]);
    expect(status()).toContain(SAVED);

    await reopen();
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(isChosen("Given name", "Leave out")).toBe(true);
  });

  it("is saved when reading the file with another separator was refused", async () => {
    await open(NO_COLUMNS);
    await pick("Semicolon");
    answerNext("POST file/read", () => {
      view = { ...view, revision: view.revision + 1 };

      return changedBy(TOO_LATE);
    });
    await press("Read the file with this separator");
    expect(alertText()).toContain(TOO_LATE);

    await pick("Comma");
    await pick("Row 2");
    expect(sentIn(PICKS)).toEqual([
      [3, { separator: ";" }],
      [5, { separator: "," }],
      [6, { headerRow: 2, separator: "," }],
    ]);
    expect(status()).toContain(SAVED);

    await reopen();
    expect(isPicked("Row 2")).toBe(true);
  });
});

describe("#2566 a save after its answer was lost", () => {
  it("is a new change when a colleague changed the column meanwhile", async () => {
    await open();
    answerNext(
      "PATCH columns",
      lostAfterwards,
      ...repeated(lost, 2),
      lostWhile(() => {
        expect(view.revision).toBe(4);
        leftOut(2);
      }),
    );
    await choose("Mail", "Use as Email");
    await pass(4000);
    expect(view.revision).toBe(5);
    expect(alertText()).toContain(NOT_SAVED);

    await press("Save my choices");
    const operations = saves().map(({ operationId }) => operationId);

    expect(sentIn()).toEqual([
      [3, [2]],
      [3, [2]],
      [3, [2]],
      [3, [2]],
      [5, [2]],
    ]);
    expect(new Set(operations.slice(0, 4)).size).toBe(1);
    expect(operations.at(-1)).not.toBe(operations[0]);
    expect(view.revision).toBe(6);
    expect(view.prepared?.mapping?.columns[1]?.field).toBe("email");
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(status()).toContain(SAVED);
  });

  it("is a new change when a colleague picked another row meanwhile", async () => {
    await open(NO_COLUMNS);
    answerNext(
      PICKS,
      lostAfterwards,
      ...repeated(lost, 2),
      lostWhile(() => {
        expect(view.revision).toBe(4);
        view = {
          ...view,
          revision: 5,
          prepared: view.prepared && {
            ...view.prepared,
            picked: { headerRow: 1, separator: "," },
          },
        };
      }),
    );
    await pick("Row 2");
    await pass(4000);
    await press("Save my choices");

    expect(sentIn(PICKS).at(-1)).toEqual([5, { headerRow: 2, separator: "," }]);
    expect(view.prepared?.picked?.headerRow).toBe(2);
    expect(isPicked("Row 2")).toBe(true);
    expect(status()).toContain(SAVED);
  });

  it("is a new change when the person chose something else meanwhile", async () => {
    await open();
    answerNext("PATCH columns", ...repeated(lost, 4));
    await choose("Mail", "Use as Email");
    await pass(4000);
    expect(alertText()).toContain(NOT_SAVED);

    await leaveOut("Mail");
    const operations = saves().map(({ operationId }) => operationId);

    expect(sentIn()).toEqual(Array.from({ length: 5 }, () => [3, [2]]));
    expect(new Set(operations.slice(0, 4)).size).toBe(1);
    expect(operations.at(-1)).not.toBe(operations[0]);
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(status()).toContain(SAVED);
  });

  it.each(TAKEN_BACK)(
    "asks when a choice about $what that the person took back is saved late",
    async ({ shown, step, address, make, takeBack, isBack }) => {
      const { client } = await open(shown);
      await goTo(step);
      answerNext(address, ...repeated(lost, 4));
      await make();
      await pass(4000);
      expect(alertText()).toContain(NOT_SAVED);
      await takeBack();
      expect(alertText()).toBe("");
      const late = saves(address).slice(0, 1);
      const [after = view] = late.map((save) => saved(view, save));
      await readsAgain(client, after);

      expect(alertText()).toContain(COLUMN_WORDS.changedMeanwhile);
      expect(alertText()).toContain(NOT_SAVED);
      expect(saves(address)).toHaveLength(4);
      expect(isBack()).toBe(false);

      await press(SAVE_MINE);
      expect(isBack()).toBe(true);
      expect(alertText()).toBe("");
    },
  );

  it("knows a choice that was recorded although its answer was lost", async () => {
    await open(CHECKED);
    await goTo("Columns");
    answerNext("PATCH columns", ...repeated(lostAfterwards, 4));
    await leaveOut("Mail");
    await pass(4000);

    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
    expect(new Set(saves().map(({ operationId }) => operationId)).size).toBe(1);
  });

  it("is not called saved when a colleague saved after it before the repeat got through", async () => {
    await open();
    answerNext("PATCH columns", (usual) => {
      usual();
      expect(view.revision).toBe(4);
      leftOut(2);

      return lost(usual);
    });
    await choose("Mail", "Use as Email");
    await pass(4000);

    expect(sentIn()).toEqual([
      [3, [2]],
      [3, [2]],
    ]);
    expect(view.revision).toBe(5);
    expect(status()).not.toContain(SAVED);
    expect(alertText()).toContain(NOT_SAVED);
    expect(isChosen("Mail", "Use as Email")).toBe(true);

    await press("Save my choices");
    const operations = saves().map(({ operationId }) => operationId);

    expect(sentIn().at(-1)).toEqual([5, [2]]);
    expect(operations.at(-1)).not.toBe(operations[0]);
    expect(view.prepared?.mapping?.columns[1]?.field).toBe("email");
    expect(status()).toContain(SAVED);
  });
});

describe("#2566 the error of a save", () => {
  it("goes away when the check saved every choice, and holds no later one", async () => {
    await open();
    await choose("Given name", "Use as First name");
    await leaveOut("Orders");
    answerNext("PATCH columns", ...repeated(lost, 4));
    await choose("Mail", "Use as Email");
    await pass(4000);
    expect(alertText()).toContain(NO_ANSWER);

    await press("Check the rows");
    expect(heading()).toBe(REVIEW);

    const before = saves().length;
    await goTo("Columns");
    expect(alertText()).toBe("");

    await leaveOut("Mail");
    expect(sentIn().slice(before)).toEqual([[7, [2]]]);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("goes away when the person picks what a colleague saved, and holds no later one", async () => {
    await open();
    leftOut(2);
    await choose("Mail", "Use as Email");
    expect(alertText()).toContain(TOO_LATE);

    await leaveOut("Mail");
    expect(alertText()).toBe("");

    await choose("Given name", "Use as First name");
    expect(sentIn()).toEqual([
      [3, [2]],
      [4, [1]],
    ]);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("shows no old error of a check when the person picks the saved choice", async () => {
    await open();
    await choose("Given name", "Use as First name");
    await leaveOut("Orders");
    answerNext("PATCH columns", ...repeated(lost, 4));
    await choose("Mail", "Use as Email");
    await pass(4000);
    answerNext("POST columns", () => {
      leftOut(2);

      return changedBy(TOO_LATE);
    });
    await press("Check the rows");
    expect(alertText()).toContain(TOO_LATE);
    expect(alertText()).toContain(NOT_SAVED);

    await leaveOut("Mail");
    expect(alertText()).toBe("");
  });
});

describe("#2566 the saved choice beside one that isn't saved", () => {
  const forTom = (mail: Partial<ImportColumnAnswer>): Prepared => {
    const prepared = preparedWith({
      columns: [
        column(1, "Given name", "first_name"),
        column(2, "Mail", null, mail),
      ],
    });

    return {
      ...prepared,
      fields: prepared.fields.filter(({ key }) => key !== "email"),
    };
  };

  it.each([
    [
      "a field that this person can't edit",
      { field: "email" },
      "Saved choice: a field you can't edit.",
    ],
    ["nothing at all", {}, "Saved choice: none."],
    [
      "a column that is left out",
      { reason: "not_sure" as const },
      "Saved choice: Leave out, We aren't sure what it holds.",
    ],
  ])("is named when it is %s", async (_what, mail, words) => {
    await open(draftAt(3, forTom({})));
    view = draftAt(4, forTom(mail));
    await leaveOut("Mail");

    expect(alertText()).toContain(TOO_LATE);
    expect(within(card("Mail")).getByText(NOT_YET)).toBeTruthy();
    expect(within(card("Mail")).getByText(words)).toBeTruthy();
    expect(view.prepared?.mapping?.columns[1]).toMatchObject(mail);
  });
});

describe("#2566 choices on two steps", () => {
  const theirRow = () => {
    view = {
      ...view,
      revision: view.revision + 1,
      prepared: view.prepared && {
        ...view.prepared,
        picked: { headerRow: 1, separator: "," },
      },
    };
  };

  const refusedMail = async () => {
    await open();
    leftOut(2);
    await choose("Mail", "Use as Email");
    expect(alertText()).toContain(TOO_LATE);
  };

  const theirMail = () => view.prepared?.mapping?.columns[1];

  describe("when the person gave up the refused one on another page", () => {
    const givesUpRow = async (reply?: Reply) => {
      const first = await open();
      await goTo("File");
      theirRow();
      await pick("Row 2");
      expect(alertText()).toContain(TOO_LATE);
      await goTo("Columns");
      const answer = slowly("PATCH columns", reply);
      await choose("Mail", "Use as Email");
      await first.turn("hidden");
      const second = await open(view, first.client);
      await press(PAGE_WORDS.goOn);

      return {
        answer,
        goBack: async () => {
          await second.turn("hidden");
          await first.turn("visible");
        },
      };
    };

    it("the one on its way is still saved", async () => {
      const { answer, goBack } = await givesUpRow();
      await goBack();
      expect(alertText()).toBe("");
      expect(isChosen("Mail", "Use as Email")).toBe(true);

      await answer();
      expect(status()).toContain(SAVED);
      expect(isChosen("Mail", "Use as Email")).toBe(true);
      await goTo("File");
      expect(isPicked("Row 1")).toBe(true);
      expect(alertText()).toBe("");
      expect(sentIn(PICKS)).toHaveLength(1);
      expect(sentIn()).toEqual([[4, [2]]]);
    });

    it("the one on its way is told above if it isn't saved, and the other one no more", async () => {
      const { answer, goBack } = await givesUpRow(() => {
        leftOut(2);

        return changedBy(TOO_LATE);
      });

      expect(alertText()).toBe("");
      await answer();
      await goBack();

      expect(alertText().trim()).toBe(
        `${PAGE_WORDS.maybeLost}${PAGE_WORDS.lookAgain}${PAGE_WORDS.goOn}`,
      );
      expect(isChosen("Mail", "Leave out")).toBe(true);
      await goTo("File");
      expect(isPicked("Row 1")).toBe(true);
      expect(alertText()).not.toContain(TOO_LATE);
      expect(button(SAVE_MINE)).toBeNull();
    });
  });

  describe.each(["at once", "after a while"] as const)(
    "when the person gave it up on another page before its answer, and comes back %s",
    (how) => {
      const givesUp = async (
        first: Awaited<ReturnType<typeof open>>,
        answer: () => Promise<void>,
      ) => {
        await first.turn("hidden");
        const second = await open(view, first.client);
        await answer();
        await pass(6000);
        await press(PAGE_WORDS.goOn);
        const before = askedFor("PATCH columns").length;

        if (how === "at once") {
          await first.turn("visible");
          await second.turn("hidden");
        } else {
          await second.turn("hidden");
          await first.turn("visible");
        }

        await pass(3000);
        expect(askedFor("PATCH columns")).toHaveLength(before);
        expect(alertText()).toBe("");
      };

      it("a refused column isn't shown or waited for any more", async () => {
        const first = await open(CHECKED);
        await goTo("Columns");
        const answer = slowly("PATCH columns", () => refuse("column_refused"));
        await leaveOut("Mail");
        await givesUp(first, answer);

        expect(isChosen("Mail", "Leave out")).toBe(false);
        await goTo("Review and import");
        expect(button(CONFIRM)?.getAttribute("aria-disabled")).not.toBe("true");
      });

      it("a column that was to be saved again isn't sent any more", async () => {
        const first = await open();
        answerNext("PATCH columns", ...repeated(lost, 4));
        await choose("Mail", "Use as Email");
        await pass(4000);
        const read = slowly("GET");
        await press(SAVE_MINE);
        await givesUp(first, read);

        expect(isChosen("Mail", "Use as Email")).toBe(false);
        expect(theirMail()?.field).toBeNull();
      });

      it("the second choice for a column isn't asked about any more", async () => {
        const first = await open();
        const answer = slowly("PATCH columns");
        answerNext("PATCH columns", ...repeated(lost, 4));
        await choose("Mail", "Use as Email");
        await leaveOut("Mail");
        await givesUp(first, answer);

        expect(isChosen("Mail", "Use as Email")).toBe(true);
      });

      it.each([
        ["the system of the IDs", WITH_IDS, "Old donor list"],
        ["the addresses", WITH_ADDRESSES, COLUMN_WORDS.fromService],
      ])(
        "a refused answer about %s isn't kept any more",
        async (_about, shown, given) => {
          const first = await open(shown);

          const answer = slowly("PATCH columns", () =>
            refuse("column_refused"),
          );

          await pick(given);
          await givesUp(first, answer);

          expect(isPicked(given)).toBe(false);
        },
      );

      it("a refused row isn't picked any more", async () => {
        const first = await open();
        await goTo("File");
        const answer = slowly(PICKS, () => refuse("request_refused"));
        await pick("Row 2");
        await givesUp(first, answer);

        expect(isPicked("Row 1")).toBe(true);
        expect(button(SAVE_MINE)).toBeNull();
      });
    },
  );

  it("the File step only says that choices on Columns wait, and leads there", async () => {
    await refusedMail();
    await goTo("File");

    expect(alertText()).toContain(COLUMNS_WAIT);
    expect(alertText()).not.toContain(TOO_LATE);
    expect(button(SAVE_MINE)).toBeNull();
    expect(button(SHOW_SAVED)).toBeNull();

    await press(TO_COLUMNS);
    expect(heading()).toBe(COLUMNS);
    expect(document.activeElement).toBe(stepHeading());
    expect(alertText()).toContain(TOO_LATE);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
  });

  it("the Columns step only says that the choice on File waits, and leads there", async () => {
    await open();
    await goTo("File");
    theirRow();
    await pick("Row 2");
    expect(alertText()).toContain(TOO_LATE);

    await goTo("Columns");
    expect(alertText()).toContain(FILE_WAITS);
    expect(alertText()).not.toContain(TOO_LATE);
    expect(button(SAVE_MINE)).toBeNull();

    await choose("Mail", "Use as Email");
    expect(sentIn()).toEqual([[4, [2]]]);
    expect(sentIn(PICKS)).toHaveLength(1);

    await press(TO_FILE);
    expect(isPicked("Row 2")).toBe(true);
    expect(alertText()).toContain(TOO_LATE);
  });

  it("a picked row is saved, and a colleague's column stays as it is", async () => {
    await refusedMail();
    await goTo("File");
    await pick("Row 2");

    expect(sentIn(PICKS)).toEqual([[4, { headerRow: 2, separator: "," }]]);
    expect(sentIn()).toHaveLength(1);
    expect(theirMail()).toMatchObject({ field: null, reason: "not_needed" });
    expect(status()).not.toContain(SAVED);
  });

  it("Save my choices on File saves the row, and nothing from Columns", async () => {
    await refusedMail();
    await goTo("File");
    theirRow();
    await pick("Row 2");
    expect(alertText()).toContain(TOO_LATE);

    await press(SAVE_MINE);
    expect(sentIn(PICKS)).toEqual([
      [4, { headerRow: 2, separator: "," }],
      [5, { headerRow: 2, separator: "," }],
    ]);
    expect(sentIn()).toHaveLength(1);
    expect(theirMail()).toMatchObject({ field: null, reason: "not_needed" });
    expect(alertText()).toContain(COLUMNS_WAIT);

    await press(TO_COLUMNS);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
  });

  it("Show the saved choices on File keeps what the person wrote on Columns", async () => {
    await open();
    await choose("Mail", "Leave out");
    await write("Order numbers of");
    await goTo("File");
    theirRow();
    await pick("Row 2");
    await press(SHOW_SAVED);
    expect(isPicked("Row 1")).toBe(true);
    expect(alertText()).toBe("");

    await goTo("Columns");
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(isChosen("Mail", NOT_NEEDED)).toBe(false);
    expect(reasonField().value).toBe("Order numbers of");
  });

  it.each([
    [
      "was refused",
      async () => {
        answerNext("PATCH columns", () => refuse("field_not_editable"));
        await choose("Given name", "Use as First name");
      },
    ],
    [
      "is not finished",
      async () => {
        await choose("Given name", "Leave out");
      },
    ],
  ])(
    "File does not say that all is saved when a choice on Columns %s",
    async (_, start) => {
      await open();
      await start();
      await choose("Mail", "Use as Email");
      await goTo("File");
      expect(status()).not.toContain(SAVED);

      await pick("Row 2");
      expect(sentIn(PICKS)).toHaveLength(1);
      expect(status()).not.toContain(SAVED);

      await goTo("Columns");
      await leaveOut("Given name");
      expect(status()).toContain(SAVED);

      await goTo("File");
      expect(status()).toContain(SAVED);
    },
  );
});

describe("#2566 Review while a finished choice is not saved", () => {
  const noAnswer = async () => {
    answerNext("PATCH columns", ...repeated(lost, 4));
    await leaveOut("Mail");
    await pass(4000);
  };

  const tooLate = async () => {
    view = withPlan({
      ...view,
      revision: view.revision + 1,
      prepared: changedColumns((each) =>
        each.column === 3 ? { ...each, reason: "not_sure" } : each,
      ),
    });
    await leaveOut("Mail");
  };

  const refusedByRule = async () => {
    answerNext("PATCH columns", () => refuse("reason_not_usable"));
    await leaveOut("Mail");
  };

  const unticked = async () => {
    await leaveOut("Mail");
  };

  const STORED = "Saved choice: Email.";
  const RULE = "Your reason holds a number we don't keep.";

  const cases = [
    ["nobody answered", CHECKED, noAnswer, STORED],
    ["a colleague was faster", CHECKED, tooLate, STORED],
    ["a rule refused it", CHECKED, refusedByRule, RULE],
    ["the box for corrected cells is not ticked", CORRECTED, unticked, STORED],
  ] as const;

  it.each(cases)(
    "holds Confirm when %s, and leads to the choice",
    async (_, shown, leaveMailOut, told) => {
      await open(shown);
      await goTo("Columns");
      await leaveMailOut();
      await goTo("Review and import");

      expect(alertText()).toContain(COLUMNS_WAIT);
      expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
      expect(describedBy(button(CONFIRM))).toContain(COLUMNS_WAIT);

      await press(CONFIRM);
      expect(askedFor("POST confirm")).toEqual([]);

      await press(TO_COLUMNS);
      expect(heading()).toBe(COLUMNS);
      expect(isChosen("Mail", "Leave out")).toBe(true);
      expect(card("Mail").textContent).toContain(told);
    },
  );

  it.each(cases)(
    "opens Confirm when %s and the person takes the saved choices",
    async (_, shown, leaveMailOut) => {
      await open(shown);
      await goTo("Columns");
      await leaveMailOut();
      const before = saves().length;
      await goTo("Review and import");
      await press(SHOW_SAVED);

      expect(alertText()).toBe("");
      expect(document.activeElement).toBe(stepHeading());
      expect(button(CONFIRM)?.hasAttribute("aria-disabled")).toBe(false);

      await press(CONFIRM);
      expect(askedFor("POST confirm")).toHaveLength(1);
      expect(saves()).toHaveLength(before);
    },
  );

  it("waits with a Clear until the choice is saved or given up", async () => {
    const clears = () =>
      screen.getByRole("button", { name: "Clear Orders Use as Notes" });

    await open({
      ...CHECKED,
      columnModes: [
        {
          column: 3,
          header: "Orders",
          label: "Notes",
          mode: "fill_empty",
          modes: ["fill_empty", "ignore"],
          mayChoose: true,
          note: null,
          changes: null,
          clear: {
            isOn: false,
            isConfirmed: false,
            values: null,
            since: null,
            words: null,
            note: null,
            may: ["add"],
          },
        },
      ],
    });
    await goTo("Columns");
    await noAnswer();
    await goTo("Review and import");
    expect(clears().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(clears());
    await pass();
    expect(askedFor("POST clear")).toEqual([]);

    await press(SHOW_SAVED);
    expect(clears().hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(clears());
    await pass();
    expect(askedFor("POST clear")).toHaveLength(1);
  });

  it("holds Confirm for a picked row, and leads to it", async () => {
    await open(CHECKED);
    await goTo("File");
    answerNext(PICKS, ...repeated(lost, 4));
    await pick("Row 2");
    await pass(4000);
    await goTo("Review and import");

    expect(alertText()).toContain(FILE_WAITS);
    expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(button(CONFIRM))).toContain(FILE_WAITS);

    await press(TO_FILE);
    expect(isPicked("Row 2")).toBe(true);
    expect(alertText()).toContain(NO_ANSWER);
  });

  it("holds Confirm while a choice is being saved, and gives no alarm", async () => {
    await open(CHECKED);
    await goTo("Columns");
    const answer = slowly("PATCH columns");
    await leaveOut("Mail");
    await goTo("Review and import");

    expect(alertText()).toBe("");
    expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(button(CONFIRM))).toContain(SAVING);

    await press(CONFIRM);
    expect(askedFor("POST confirm")).toEqual([]);

    await answer();
    expect(heading()).toBe(COLUMNS);
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(status()).toContain(SAVED);
  });

  it("does not hold Confirm for an unfinished choice, and keeps it", async () => {
    await open(CHECKED);
    await goTo("Columns");
    await choose("Mail", "Leave out");
    await goTo("Review and import");

    expect(alertText()).toBe("");
    expect(button(CONFIRM)?.hasAttribute("aria-disabled")).toBe(false);

    await goTo("Columns");
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(isChosen("Mail", NOT_NEEDED)).toBe(false);
  });

  it("keeps unfinished work when the person takes the saved choices", async () => {
    await open(CHECKED);
    await goTo("Columns");
    await choose("Given name", "Leave out");
    await noAnswer();
    await goTo("Review and import");
    await press(SHOW_SAVED);
    await goTo("Columns");

    expect(isChosen("Given name", "Leave out")).toBe(true);
    expect(isChosen("Given name", NOT_NEEDED)).toBe(false);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toBe("");
  });
});

describe("#2566 choices of a file with corrected cells", () => {
  const TICK =
    "To save your choices, tick the box to start again from the original file.";

  const box = () =>
    screen.getByRole("checkbox", { name: /^Start again from the original/ });

  it("are shown as not saved until the box is ticked, and point to it", async () => {
    await open(CORRECTED);
    await goTo("Columns");
    expect(describedBy(box())).not.toContain(TICK);

    await leaveOut("Mail");
    expect(askedFor("PATCH columns")).toEqual([]);
    expect(card("Mail").textContent).toContain(NOT_YET);
    expect(card("Given name").textContent).not.toContain(NOT_YET);
    expect(status()).toContain(NOT_YET);
    expect(describedBy(box())).toContain(TICK);
    expect(describedBy(button("Check the rows"))).toContain(TICK);

    fireEvent.click(box());
    await pass();
    expect(sentIn()).toEqual([[6, [2]]]);
    expect(askedFor("PATCH columns")[0]?.body).toContain('"resetEdits":true');
    expect(card("Mail").textContent).not.toContain(NOT_YET);
    expect(status()).toContain(SAVED);
    expect(document.body.textContent).not.toContain(TICK);
  });

  it("ask for the box again when a colleague corrected a cell after the tick", async () => {
    await open(CORRECTED);
    await goTo("Columns");
    fireEvent.click(box());
    await pass();
    view = { ...view, revision: 7 };
    await leaveOut("Mail");
    expect(alertText()).toContain(TOO_LATE);
    expect(box().getAttribute("aria-checked")).toBe("false");

    await press(SAVE_MINE);
    expect(sentIn()).toEqual([[6, [2]]]);
    expect(describedBy(box())).toContain(TICK);
    expect(isChosen("Mail", NOT_NEEDED)).toBe(true);

    fireEvent.click(box());
    await pass();
    expect(sentIn().at(-1)).toEqual([7, [2]]);
    expect(status()).toContain(SAVED);
  });
});

describe("#2566 the page while choices are saved", () => {
  it("gives the focus to the heading after Save my choices", async () => {
    await open();
    leftOut(2);
    await choose("Mail", "Use as Email");
    await press(SAVE_MINE);

    expect(status()).toContain(SAVED);
    expect(document.activeElement).toBe(stepHeading());
  });

  it("keeps what the person writes on screen when the reading after a save fails", async () => {
    await open();
    await write("half a rea");
    always.set("GET", () => Response.json({}, { status: 503 }));
    await choose("Mail", "Use as Email");
    await pass(8000);

    expect(alertText()).toContain("We can't refresh this import right now.");
    expect(reasonField().value).toBe("half a rea");
    expect(isChosen("Mail", "Use as Email")).toBe(true);

    await choose("Given name", "Use as First name");
    expect(sentIn()).toEqual([
      [3, [2]],
      [4, [1]],
    ]);

    always.clear();
    await press("Try again");
    expect(reasonField().value).toBe("half a rea");
    expect(isChosen("Given name", "Use as First name")).toBe(true);
    expect(alertText()).toBe("");
  });
});

describe("#2566 what is remembered of a change on its way", () => {
  const TYPED = "Order numbers of the shop";
  const TYPED_LATER = "Order numbers of the second shop";

  it("is nothing that the person typed", async () => {
    const { client } = await open();
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");

    const names = () => namesOfChanges(client);

    const answer = slowly("PATCH columns");
    await write(TYPED);
    fireEvent.blur(reasonField());
    await pass();
    expect(askedFor("PATCH columns").at(-1)?.body).toContain(TYPED);
    expect(names()).toContain("pending");
    expect(names()).not.toContain(TYPED);
    await answer();

    const check = slowly("POST columns");
    await write(TYPED_LATER);
    await press("Check the rows");
    expect(askedFor("POST columns").at(-1)?.body).toContain(TYPED_LATER);
    expect(names()).toContain("pending");
    expect(names()).not.toContain(TYPED_LATER);
    await check();
  });
});

describe("#2566 a page that is left while it saves", () => {
  const chooseThree = async () => {
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");
    await leaveOut("Orders");
    expect(sentIn()).toEqual([[3, [1]]]);
  };

  const ALL_SENT = [
    [3, [1]],
    [4, [2]],
    [5, [3]],
  ];

  it("sends the choices that waited, each on the version of the answer before", async () => {
    await open();
    const answer = slowly("PATCH columns");
    await chooseThree();
    cleanup();
    expect(asksToStay()).toBe(true);

    await answer();
    expect(sentIn()).toEqual(ALL_SENT);
    expect(asksToStay()).toBe(false);

    await reopen();
    expect(isChosen("Given name", "Use as First name")).toBe(true);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(isChosen("Orders", NOT_NEEDED)).toBe(true);
  });

  it("goes on while another page is shown, and knows it when the person comes back", async () => {
    const { turn } = await open();
    const answer = slowly("PATCH columns");
    await chooseThree();
    await turn("hidden");
    await answer();
    expect(sentIn()).toEqual(ALL_SENT);

    await turn("visible");
    await pass();
    expect(sentIn()).toEqual(ALL_SENT);
    expect(status()).toContain(SAVED);
    expect(isChosen("Orders", NOT_NEEDED)).toBe(true);
  });

  it.each([
    ["a refusal", [() => refuse("not_switched_on")], 2],
    ["a lost answer", repeated(lost, 4), 5],
  ])("stops at %s", async (_, replies, requests) => {
    await open();
    const answer = slowly("PATCH columns");
    await chooseThree();
    answerNext("PATCH columns", ...replies);
    cleanup();
    await answer();
    await pass(20_000);

    expect(saves()).toHaveLength(requests);
    expect(sentIn().at(-1)).toEqual([4, [2]]);
    expect(asksToStay()).toBe(false);
  });

  it.each(["access_refused", "import_not_found", "sign_in_needed"] as const)(
    "sends nothing more after %s",
    async (code) => {
      await open();
      const answer = slowly("PATCH columns");
      await chooseThree();
      always.set("GET", () => refuse(code));
      await pass(5000);
      expect(screen.queryByRole("group", { name: "Mail" })).toBeNull();

      await answer();
      await pass(20_000);
      expect(sentIn()).toEqual([[3, [1]]]);
    },
  );

  it("does not repeat a lost request after access was withdrawn", async () => {
    await open();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      throw new TypeError("Failed to fetch");
    });
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("access_refused"));
    await pass(5000);
    resolve(undefined);
    await pass(20_000);

    expect(sentIn()).toEqual([[3, [2]]]);
  });

  it("asks before the tab closes only while a finished choice is not saved", async () => {
    await open();
    expect(asksToStay()).toBe(false);

    const answer = slowly("PATCH columns");
    await choose("Given name", "Use as First name");
    expect(asksToStay()).toBe(true);
    await answer();
    expect(asksToStay()).toBe(false);

    await choose("Mail", "Leave out");
    expect(asksToStay()).toBe(false);

    answerNext("PATCH columns", ...repeated(lost, 4));
    await choose("Mail", NOT_NEEDED);
    await pass(4000);
    expect(asksToStay()).toBe(true);

    await goTo("File");
    expect(asksToStay()).toBe(true);

    await goTo("Columns");
    await press(SHOW_SAVED);
    expect(asksToStay()).toBe(false);
  });

  it.each(["hidden", "closed"] as const)(
    "counts as unsaved work until the answer, also when its page is %s",
    async (how) => {
      const { turn } = await open();
      const answer = slowly("PATCH columns");
      await choose("Given name", "Use as First name");
      expect(hasUnsavedWork()).toBe(true);

      if (how === "hidden") {
        await turn("hidden");
      } else {
        cleanup();
      }

      expect(hasUnsavedWork()).toBe(true);
      expect(asksToStay()).toBe(true);
      await answer();
      expect(hasUnsavedWork()).toBe(false);
      expect(asksToStay()).toBe(false);
    },
  );

  it("asks before the tab closes until the answer when the person couldn't prepare the import for a while", async () => {
    const { client } = await open();
    const mayPrepare = view;
    const answer = slowly("PATCH columns");
    await choose("Given name", "Use as First name");
    await readsAgain(client, { ...mayPrepare, prepared: null });
    expect(asksToStay()).toBe(true);
    await readsAgain(client, mayPrepare);
    expect(asksToStay()).toBe(true);
    await answer();
    expect(asksToStay()).toBe(false);
  });

  it("asks before the tab closes while choices are kept apart", async () => {
    await open();
    const { prepared } = view;

    view = {
      ...view,
      revision: 4,
      prepared: prepared && {
        ...prepared,
        mapping: prepared.mapping && { ...prepared.mapping, headerRow: 2 },
      },
    };
    await choose("Mail", "Use as Email");
    expect(alertText()).toContain("Your earlier choices aren't saved.");
    expect(asksToStay()).toBe(true);

    await press("Close my choices");
    expect(asksToStay()).toBe(false);
  });

  describe("when the file is read again before the answer", () => {
    const EARLIER = /Your earlier (?:choices aren't saved|file choice)/;

    const sends = async (
      { address, shown, make }: (typeof CHOICES)[number],
      reply: () => Response,
    ) => {
      const client = new QueryClient();
      const page = await open(shown, client);
      const finish = slowly(address, reply);
      await make();
      expect(saves(address)).toHaveLength(1);

      return { client, page, finish };
    };

    const isSaved = () => Response.json({ importId: ID, revision: 4 });
    const isRefused = () => refuse("changed_elsewhere");

    it.each(CHOICES)(
      "says that a choice about $what isn't saved only once it's known",
      async (choice) => {
        const { client, finish } = await sends(choice, isRefused);
        await readsAgain(client, choice.readAgain);
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(true);
        await finish();

        expect(alertText()).toMatch(EARLIER);
        expect(alertText()).not.toContain(PAGE_WORDS.maybeLost);
        expect(asksToStay()).toBe(true);
      },
    );

    it.each(CHOICES)(
      "says nothing of a choice about $what once it's saved",
      async (choice) => {
        const { client, finish } = await sends(choice, isSaved);
        await readsAgain(client, choice.readAgain);
        await finish();

        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
      },
    );

    it.each(CHOICES)(
      "says nothing of a choice about $what that was saved before the file was read again",
      async (choice) => {
        const { client, finish } = await sends(choice, isSaved);
        await finish();
        await readsAgain(client, choice.readAgain);

        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
      },
    );

    const ENDS = CHOICES.flatMap((choice) => [
      { choice, what: choice.what, how: "isn't", reply: isRefused },
      { choice, what: choice.what, how: "is", reply: isSaved },
    ]);

    it.each(ENDS)(
      "says on another page whether a choice about $what that $how saved may be lost",
      async ({ choice, how, reply }) => {
        const { client, finish, page } = await sends(choice, reply);
        await readsAgain(client, choice.readAgain);
        await page.turn("hidden");
        await open(view, client);
        expect(alertText()).toBe("");
        await finish();

        expect(alertText().includes(PAGE_WORDS.maybeLost)).toBe(
          how === "isn't",
        );
      },
    );

    it.each(ENDS)(
      "says above whether a choice about $what that $how saved may be lost when the person can't prepare the import any more",
      async ({ choice, how, reply }) => {
        const { client, finish } = await sends(choice, reply);
        await readsAgain(client, choice.readAgain);
        await readsAgain(client, { ...choice.readAgain, prepared: null });
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(true);
        await finish();

        expect(alertText().includes(PAGE_WORDS.maybeLost)).toBe(
          how === "isn't",
        );
        expect(asksToStay()).toBe(false);
      },
    );

    const signsOut = async (client: QueryClient) => {
      always.set("GET", () => refuse("sign_in_needed"));
      await readsAgain(client, view);
    };

    const signsIn = async (shown = view) => {
      view = shown;
      always.clear();
      await press("Try again");
      await pass(1000);
    };

    it.each(ENDS)(
      "says above after the sign-in whether a choice about $what that $how saved meanwhile may be lost",
      async ({ choice, how, reply }) => {
        await openUploadScope();
        const { client, finish } = await sends(choice, reply);
        await readsAgain(client, choice.readAgain);
        await signsOut(client);
        await finish();
        await signsIn();

        expect(listed()).toBe("");
        expect(alertText().includes(PAGE_WORDS.maybeLost)).toBe(
          how === "isn't",
        );
        expect(asksToStay()).toBe(false);
      },
    );

    it.each(ENDS)(
      "says nothing after the sign-in of a choice about $what until it's known that it $how saved",
      async ({ choice, how, reply }) => {
        await openUploadScope();
        const { client, finish } = await sends(choice, reply);
        await readsAgain(client, choice.readAgain);
        await signsOut(client);
        await signsIn();
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(true);
        await finish();

        expect(listed()).toBe("");
        expect(alertText().includes(PAGE_WORDS.maybeLost)).toBe(
          how === "isn't",
        );
        expect(asksToStay()).toBe(false);
      },
    );

    const OF_COLUMNS = CHOICES.filter(
      ({ address }) => address === "PATCH columns",
    );

    it.each(OF_COLUMNS)(
      "lists a refused choice about $what although the person closed the others meanwhile",
      async (choice) => {
        const { client, finish } = await sends(choice, isRefused);
        await leaveOut("Given name");
        await readsAgain(client, choice.readAgain);
        expect(listed()).toContain("Given name");
        expect(listed()).not.toContain(choice.listed);
        await press(COLUMN_WORDS.closeKept);
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(true);
        await finish();

        expect(listed()).toContain(choice.listed);
        expect(listed()).not.toContain("Given name");
        expect(asksToStay()).toBe(true);
      },
    );

    it.each(OF_COLUMNS)(
      "says nothing of a choice about $what that was saved after the person closed the others",
      async (choice) => {
        const { client, finish } = await sends(choice, isSaved);
        await leaveOut("Given name");
        await readsAgain(client, choice.readAgain);
        await press(COLUMN_WORDS.closeKept);
        await finish();

        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
      },
    );

    it.each(OF_COLUMNS)(
      "lists a refused choice about $what after the person used the others again",
      async (choice) => {
        const { client, finish } = await sends(choice, isRefused);
        await leaveOut("Given name");
        await readsAgain(client, choice.readAgain);
        await press(COLUMN_WORDS.takeBack);
        expect(isChosen("Given name", "Leave out")).toBe(true);
        expect(listed()).toBe("");
        await finish();

        expect(listed()).toContain(choice.listed);
        expect(listed()).not.toContain("Given name");
      },
    );

    it.each(OF_COLUMNS)(
      "lists a choice about $what only if it's refused, whatever the person chooses in the new file",
      async (choice) => {
        const { client, finish } = await sends(choice, isRefused);
        await readsAgain(client, choice.readAgain);
        await leaveOut("Given name");
        expect(alertText()).toBe("");
        await finish();

        expect(listed()).toContain(choice.listed);
        expect(listed()).not.toContain("Given name");
      },
    );

    it.each(OF_COLUMNS)(
      "sends what the person chose in the new file once the choice about $what is saved",
      async (choice) => {
        const { client, finish } = await sends(choice, isSaved);
        await readsAgain(client, choice.readAgain);
        await leaveOut("Given name");
        await finish();
        await pass(1000);

        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
        expect(saves().map((each) => each.expectedRevision)).toEqual([3, 9]);
      },
    );

    const withoutColumns = (shown: ImportAnswer): ImportAnswer => ({
      ...shown,
      revision: 9,
      prepared: shown.prepared && { ...shown.prepared, mapping: null },
    });

    it.each(
      OF_COLUMNS.flatMap((choice) => [
        { ...choice, how: "was read otherwise", between: choice.readAgain },
        {
          ...choice,
          how: "had no columns",
          between: withoutColumns(choice.shown),
        },
      ]),
    )(
      "goes on listing a refused choice about $what after the file $how for a while, and sends it by itself no more",
      async (choice) => {
        const { client, finish } = await sends(choice, isRefused);
        await finish();
        expect(listed()).toBe("");
        await readsAgain(client, choice.between);
        expect(listed()).toContain(choice.listed);
        await readsAgain(client, { ...choice.shown, revision: 10 });
        await pass(1000);

        expect(listed()).toContain(choice.listed);
        expect(saves()).toHaveLength(1);
      },
    );

    it.each(OF_COLUMNS)(
      "sends a refused choice about $what by itself no more after a sign-in, also when the file is read as before",
      async (choice) => {
        await openUploadScope();
        const { client, finish } = await sends(choice, isRefused);
        await readsAgain(client, choice.readAgain);
        await finish();
        expect(listed()).toContain(choice.listed);
        await signsOut(client);
        await signsIn({ ...choice.shown, revision: 10 });

        expect(listed()).toContain(choice.listed);
        expect(saves()).toHaveLength(1);

        await press(COLUMN_WORDS.takeBack);
        expect(listed()).toBe("");
        expect(saves()).toHaveLength(2);
      },
    );

    it.each(OF_COLUMNS)(
      "sends a choice about $what by itself no more once the file was read otherwise after the sign-in",
      async (choice) => {
        await openUploadScope();
        const { client, finish } = await sends(choice, isRefused);
        await signsOut(client);
        await finish();
        await signsIn(choice.readAgain);
        expect(listed()).toContain(choice.listed);
        await readsAgain(client, { ...choice.shown, revision: 10 });
        await pass(1000);

        expect(listed()).toContain(choice.listed);
        expect(saves()).toHaveLength(1);
      },
    );

    it.each(OF_COLUMNS)(
      "sends a choice about $what by itself no more when the file had no columns as the session ended",
      async (choice) => {
        await openUploadScope();
        const { client, finish } = await sends(choice, isRefused);
        await readsAgain(client, withoutColumns(choice.shown));
        await finish();
        await signsOut(client);
        await signsIn({ ...choice.shown, revision: 10 });

        expect(listed()).toContain(choice.listed);
        expect(saves()).toHaveLength(1);
      },
    );

    describe("with half-written text beside a column that was left out", () => {
      const LEFT_TEXT = "Treat as blank: none";

      const writesText = async (value = "none") => {
        fireEvent.click(
          within(card("Mail")).getByRole("button", { name: "Treat as blank" }),
        );
        await pass();
        fireEvent.change(screen.getByRole("textbox", { name: "Other text" }), {
          target: { value },
        });
        await pass();
      };

      const leavesText = async () => {
        const { client } = await open();
        await choose("Mail", "Use as Email");
        await writesText();

        const finish = slowly("PATCH columns", () =>
          Response.json({ importId: ID, revision: 5 }),
        );

        await leaveOut("Mail");
        expect(sentIn()).toEqual([
          [3, [2]],
          [4, [2]],
        ]);
        await readsAgain(client, withOtherRow(DRAFT));

        return { client, finish };
      };

      it("lists the text at once, and goes on once the column is saved", async () => {
        const { finish } = await leavesText();
        expect(listed()).toContain(LEFT_TEXT);
        await finish();

        expect(listed()).toContain(LEFT_TEXT);
      });

      it("goes on listing the text when the column is saved after another choice in the new file", async () => {
        const { finish } = await leavesText();
        await leaveOut("Given name");
        await finish();

        expect(listed()).toContain(LEFT_TEXT);
        expect(listed()).not.toContain("Given name");
      });

      it("goes on listing the text beside a later choice for its column when the file is read once more", async () => {
        const { client, finish } = await leavesText();
        await finish();
        answerNext("PATCH columns", isRefused);
        await choose("Mail", "Use as Email");
        await readsAgain(client, { ...DRAFT, revision: 12 });

        expect(listed()).toContain(`Mail: Email${LEFT_TEXT}`);
      });

      it("goes on listing the choice beside text that was written for its column later", async () => {
        const { client } = await open(CHECKED);
        await goTo("Columns");
        answerNext("PATCH columns", isRefused);
        await leaveOut("Mail");
        await readsAgain(client, withOtherRow(CHECKED));
        expect(listed()).toContain("Mail: Leave out");
        await writesText();
        await readsAgain(client, { ...CHECKED, revision: 12 });

        expect(listed()).toContain(
          `Mail: Leave out, ${NOT_NEEDED}${LEFT_TEXT}`,
        );
      });

      it("lists the text that was written last for a column", async () => {
        const { client } = await open(CHECKED);
        await goTo("Columns");
        await writesText("unknown");
        await readsAgain(client, withOtherRow(CHECKED));
        expect(listed()).toContain("Treat as blank: unknown");
        await writesText();
        await readsAgain(client, { ...CHECKED, revision: 12 });

        expect(listed()).toContain(LEFT_TEXT);
        expect(listed()).not.toContain("unknown");
      });

      it("keeps a later choice for the column when only its text is used again", async () => {
        const { client } = await open(CHECKED);
        await goTo("Columns");
        await writesText();
        await readsAgain(client, withOtherRow(CHECKED));
        expect(listed()).toContain(`Mail${LEFT_TEXT}`);
        answerNext("PATCH columns", ...repeated(isRefused, 2));
        await leaveOut("Mail");
        await press(COLUMN_WORDS.takeBack);

        expect(isChosen("Mail", "Leave out")).toBe(true);
        expect(isChosen("Mail", NOT_NEEDED)).toBe(true);
        expect(asksToStay()).toBe(true);
        expect(sentIn()).toEqual([
          [9, [2]],
          [9, [2]],
        ]);

        await choose("Mail", "Use as Email");
        await readsAgain(client, { ...CHECKED, revision: 12 });
        expect(listed()).toContain(LEFT_TEXT);
      });

      it("leaves the text with its own column when the columns stand in another order", async () => {
        const { client } = await open();
        await choose("Mail", "Use as Email");
        await writesText();
        await readsAgain(
          client,
          draftAt(
            9,
            preparedWith({
              headerRow: 2,
              columns: [
                column(1, "Given name", "first_name"),
                column(2, "Orders", "notes"),
                column(3, "Mail", "email"),
              ],
            }),
          ),
        );
        expect(listed()).toContain(`Mail${LEFT_TEXT}`);
        answerNext("PATCH columns", isRefused);
        await leaveOut("Mail");
        await leaveOut("Orders");
        await readsAgain(client, { ...DRAFT, revision: 12 });

        expect(listed()).toContain(`Mail${LEFT_TEXT}`);
        expect(listed().split(LEFT_TEXT)).toHaveLength(2);
      });
    });

    it("doesn't take a choice for the old file as somebody else's change in the new one", async () => {
      const { client, finish } = await sends(COLUMN_CHOICE, isSaved);
      await readsAgain(client, COLUMN_CHOICE.readAgain);
      await choose("Mail", "Use as Email");
      await finish();
      await pass(1000);

      expect(alertText()).toBe("");
      expect(sentIn()).toEqual([
        [3, [2]],
        [9, [2]],
      ]);
    });

    it("lists a refused choice after the person gave up what they chose in the new file", async () => {
      const { client, finish } = await sends(COLUMN_CHOICE, isRefused);
      await readsAgain(client, COLUMN_CHOICE.readAgain);
      await leaveOut("Given name");
      leftOut(1, "not_sure");
      await readsAgain(client, view);
      await press(SHOW_SAVED);
      expect(alertText()).toBe("");
      await finish();

      expect(listed()).toContain(COLUMN_CHOICE.listed);
      expect(listed()).not.toContain("Given name");
    });

    describe("with a picked row", () => {
      const withReading = (revision: number, readRevision: number) =>
        draftAt(revision, {
          ...preparedWith(),
          mapping: null,
          file: readFile({ readRevision }),
          picked: { headerRow: 1, separator: "," },
        });

      it("lists it once it's refused, whatever the person picks in the new file", async () => {
        const { client, finish } = await sends(ROW_CHOICE, isRefused);
        await readsAgain(client, ROW_CHOICE.readAgain);
        await pick("Semicolon");
        expect(alertText()).toBe("");
        expect(listed()).toBe("");
        await finish();

        expect(listed()).toContain("Row 2");
        expect(isPicked("Semicolon")).toBe(true);
      });

      it("sends what the person picked in the new file once it's saved", async () => {
        const { client, finish } = await sends(ROW_CHOICE, isSaved);
        await readsAgain(client, ROW_CHOICE.readAgain);
        await pick("Semicolon");
        await finish();
        await pass(1000);

        expect(listed()).toBe("");
        expect(alertText()).toBe("");
        expect(sentIn(PICKS)).toEqual([
          [3, { headerRow: 2, separator: "," }],
          [9, { separator: ";" }],
        ]);
      });

      it("lists it once it's refused although the person closed an older one meanwhile", async () => {
        const client = new QueryClient();
        await open(NO_COLUMNS, client);
        view = withReading(4, 2);
        await pick("Semicolon");
        expect(listed()).toContain("Semicolon");
        const finish = slowly(PICKS, isRefused);
        await pick("Row 2");
        await readsAgain(client, withReading(9, 3));
        expect(listed()).toContain("Semicolon");
        expect(listed()).not.toContain("Row 2");
        await press(FILE_WORDS.closeChoice);
        expect(listed()).toBe("");
        await finish();

        expect(listed()).toContain("Row 2");
        expect(listed()).not.toContain("Semicolon");
      });

      it("lists the later one of two that aren't saved, whatever the person picks after them", async () => {
        const client = new QueryClient();
        await open(NO_COLUMNS, client);
        view = withReading(4, 2);
        await pick("Semicolon");
        const finish = slowly(PICKS, isRefused);
        await pick("Row 2");
        await readsAgain(client, withReading(9, 3));
        await pick("Tab");
        expect(listed()).toContain("Semicolon");
        await finish();

        expect(listed()).toContain("Row 2");
        expect(listed()).not.toContain("Semicolon");
        expect(isPicked("Tab")).toBe(true);
      });

      it("lets the person use an older one again once the answer is there", async () => {
        const client = new QueryClient();
        await open(NO_COLUMNS, client);
        view = withReading(4, 2);
        await pick("Semicolon");

        const finish = slowly(PICKS, () =>
          Response.json({ importId: ID, revision: 5 }),
        );

        await pick("Row 2");
        await readsAgain(client, withReading(9, 3));
        await press(FILE_WORDS.takeBackChoice);
        expect(listed()).toContain("Semicolon");
        await finish();
        await press(FILE_WORDS.takeBackChoice);

        expect(listed()).toBe("");
        expect(isPicked("Semicolon")).toBe(true);
        expect(sentIn(PICKS).at(-1)).toEqual([9, { separator: ";" }]);
      });
    });
  });

  describe("while choices are kept apart", () => {
    const EARLIER_COLUMNS = "Your earlier choices aren't saved.";
    const EARLIER_FILE = "Your earlier file choice";

    const kept = {
      "a column": async (client: QueryClient) => {
        const page = await open(DRAFT, client);
        const { prepared } = view;
        view = {
          ...view,
          revision: 4,
          prepared: prepared && {
            ...prepared,
            mapping: prepared.mapping && { ...prepared.mapping, headerRow: 2 },
          },
        };
        await choose("Mail", "Use as Email");
        expect(alertText()).toContain(EARLIER_COLUMNS);

        return page;
      },
      "a picked row": async (client: QueryClient) => {
        const page = await open(NO_COLUMNS, client);
        view = {
          ...view,
          revision: 4,
          prepared: view.prepared && {
            ...view.prepared,
            file: readFile({ readRevision: 2 }),
            picked: { headerRow: 1, separator: "," },
          },
        };
        await pick("Row 2");
        expect(
          screen.getByRole("region", { name: EARLIER_FILE }),
        ).toBeDefined();

        return page;
      },
    };

    const isKept = () =>
      alertText().includes(EARLIER_COLUMNS) ||
      screen.queryByRole("region", { name: EARLIER_FILE }) !== null;

    it.each(Object.entries(kept))(
      "holds Confirm until the person closes %s",
      async (_what, keeps) => {
        const client = new QueryClient();
        await keeps(client);
        await readsAgain(client, withPlan(view));
        await goTo(REVIEW);
        expect(heading()).toBe(REVIEW);
        expect(isKept()).toBe(true);
        expect(describedBy(button(CONFIRM))).toContain(CLOSE_FIRST);
        expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
        await press(CONFIRM);
        expect(askedFor("POST confirm")).toEqual([]);

        await press(/^Close my (?:choices|file choice)$/);
        expect(isKept()).toBe(false);
        expect(describedBy(button(CONFIRM))).not.toContain(CLOSE_FIRST);
        await press(CONFIRM);
        expect(askedFor("POST confirm")).toHaveLength(1);
      },
    );

    it.each(Object.entries(kept))(
      "says on a page opened again that %s may not be saved",
      async (_what, keeps) => {
        const client = new QueryClient();
        await keeps(client);
        cleanup();
        await open(view, client);

        expect(isKept()).toBe(false);
        expect(alertText()).toContain(PAGE_WORDS.maybeLost);
      },
    );

    it.each(Object.entries(kept))(
      "shows %s no more once the person went on with what is saved on another page",
      async (_what, keeps) => {
        const client = new QueryClient();
        const first = await keeps(client);
        await first.turn("hidden");
        const second = await open(view, client);
        await press(PAGE_WORDS.goOn);
        await second.turn("hidden");
        await first.turn("visible");
        await pass(1000);

        expect(isKept()).toBe(false);
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
      },
    );

    it.each(Object.entries(kept))(
      "goes on showing %s, and only there, when its page comes back",
      async (_what, keeps) => {
        const client = new QueryClient();
        const first = await keeps(client);
        await first.turn("hidden");
        const second = await open(view, client);
        expect(alertText()).toContain(PAGE_WORDS.maybeLost);
        await second.turn("hidden");
        await first.turn("visible");
        await pass(1000);

        expect(isKept()).toBe(true);
        expect(alertText()).not.toContain(PAGE_WORDS.maybeLost);
      },
    );

    it.each(Object.entries(kept))(
      "asks before the tab closes until the same person signs in again, and then goes on showing %s",
      async (_what, keeps) => {
        const client = new QueryClient();
        await openUploadScope();
        await keeps(client);
        always.set("GET", () => refuse("sign_in_needed"));
        await readsAgain(client, view);
        expect(isKept()).toBe(false);
        expect(asksToStay()).toBe(true);
        always.clear();
        await press("Try again");
        await pass(1000);

        expect(isKept()).toBe(true);
        expect(alertText()).not.toContain(PAGE_WORDS.maybeLost);
      },
    );

    it.each(Object.entries(kept))(
      "tells of %s above, and only there, when the person couldn't prepare the import for a while",
      async (_what, keeps) => {
        const client = new QueryClient();
        await keeps(client);
        const mayPrepare = view;
        await readsAgain(client, { ...mayPrepare, prepared: null });
        expect(alertText()).toContain(PAGE_WORDS.maybeLost);
        expect(asksToStay()).toBe(false);
        await readsAgain(client, mayPrepare);

        expect(isKept()).toBe(false);
        expect(alertText()).toContain(PAGE_WORDS.maybeLost);
        expect(asksToStay()).toBe(false);
      },
    );
  });
});

describe("#2566 a choice that is taken back while it is being saved", () => {
  const takesBack = async ({
    shown,
    step,
    address,
    make,
    takeBack,
  }: (typeof TAKEN_BACK)[number]) => {
    await open(shown);
    await goTo(step);
    const answer = slowly(address);
    await make();
    await takeBack();
    expect(saves(address)).toHaveLength(1);

    return answer;
  };

  it.each(TAKEN_BACK)("is saved after the answer: $what", async (choice) => {
    const answer = await takesBack(choice);
    await answer();
    await pass();

    expect(choice.isBack()).toBe(true);
    expect(view.revision).toBe(8);
    expect(status()).toContain(SAVED);
  });

  it.each(TAKEN_BACK)(
    "is saved after the answer when the page was left: $what",
    async (choice) => {
      const answer = await takesBack(choice);
      expect(asksToStay()).toBe(true);
      cleanup();
      await answer();

      expect(choice.isBack()).toBe(true);
      expect(view.revision).toBe(8);
    },
  );

  it("is not saved again when the save before was refused", async () => {
    await open(CHECKED);
    await goTo("Columns");
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      return refuse("reason_not_usable");
    });
    await leaveOut("Mail");
    await choose("Mail", "Use as Email");
    resolve(undefined);
    await pass(10_000);

    expect(saves()).toHaveLength(1);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
  });
});

describe("#2566 a draft while something happens in another tab", () => {
  it("keeps what is written on this import when a save of another is refused", async () => {
    const { switchTo } = await open();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      return refuse("access_refused");
    });
    await choose("Mail", "Use as Email");
    await switchTo({ ...DRAFT, id: OTHER_ID });
    await write("Order numbers of");
    resolve(undefined);
    await pass();

    expect(reasonField().value).toBe("Order numbers of");
  });

  it("keeps an unsaved choice, and saves it, when values are hidden in another tab", async () => {
    await open();
    await write("Order numbers of the shop");
    answerNext("PATCH columns", ...repeated(lost, 4));
    await choose("Mail", "Use as Email");
    await pass(4000);
    view = { ...view, hidden: true };
    await pass(5000);

    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toContain(NOT_SAVED);
    expect(document.body.innerHTML).not.toContain("Order numbers of the shop");

    await press(SAVE_MINE);
    expect(view.prepared?.mapping?.columns[1]?.field).toBe("email");
    expect(alertText()).toBe("");
  });

  it("saves what waited when values are hidden in this tab while a save runs", async () => {
    const { turn } = await open();
    const answer = slowly("PATCH columns");
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");
    view = { ...view, hidden: true };
    await turn("visible", true);
    await answer();
    await pass();

    expect(sentIn()).toEqual([
      [3, [1]],
      [4, [2]],
    ]);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(status()).toContain(SAVED);
  });

  it("only says that a choice may not be saved when the same person confirmed the import in another tab", async () => {
    await open(CHECKED);
    await goTo("Columns");
    answerNext("PATCH columns", ...repeated(lost, 4));
    await leaveOut("Mail");
    view = { ...view, revision: 7, confirmed: true, confirm: null };
    await pass(4000);

    expect(screen.queryByRole("group", { name: "Mail" })).toBeNull();
    expect(alertText().trim()).toBe(
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.afterStart}${PAGE_WORDS.goOn}`,
    );
    expect(asksToStay()).toBe(false);

    await press(PAGE_WORDS.goOn);
    expect(alertText()).toBe("");
  });

  it("needs no second save when the same person saved the same choice in another tab", async () => {
    await open();
    answerNext("PATCH columns", ...repeated(lost, 4));
    await leaveOut("Mail");
    await pass(4000);
    expect(alertText()).toContain(NOT_SAVED);

    leftOut(2);
    await pass(5000);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);

    await choose("Given name", "Use as First name");
    expect(sentIn().slice(4)).toEqual([[4, [1]]]);
    expect(status()).toContain(SAVED);
  });

  const savesTheSame = async ({
    address,
    shown,
    make,
  }: (typeof CHOICES)[number]) => {
    const { client } = await open(shown);
    answerNext(address, ...repeated(lost, 4));
    await make();
    await pass(4000);
    expect(alertText()).toContain(NOT_SAVED);
    expect(saves(address)).toHaveLength(4);
    const own = saves(address).slice(0, 1);
    const [theirs] = own.map((save) => saved(view, save));
    await readsAgain(client, theirs ?? view);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);

    return { client, revision: view.revision };
  };

  it.each(CHOICES)(
    "doesn't send a choice about $what again when a colleague made the same one and takes it back",
    async (choice) => {
      const { client, revision } = await savesTheSame(choice);
      await readsAgain(client, { ...choice.shown, revision: revision + 1 });
      await pass(5000);

      expect(saves(choice.address)).toHaveLength(4);
      expect(alertText()).toBe("");
      expect(asksToStay()).toBe(false);
    },
  );

  it("stays on the File step when a colleague picked the same row", async () => {
    const { client } = await open(CHECKED);
    await goTo("File");
    const before = heading();
    answerNext(PICKS, ...repeated(lost, 4));
    await pick("Row 2");
    await pass(4000);
    const own = saves(PICKS).slice(0, 1);
    const [theirs = view] = own.map((save) => saved(view, save));
    await readsAgain(client, theirs);

    expect(heading()).toBe(before);
    expect(isPicked("Row 2")).toBe(true);
    expect(alertText()).toBe("");
  });

  it.each([
    {
      what: "the system of the IDs",
      shown: WITH_SYSTEMS,
      own: "New system",
      theirs: { source: { id: SHOP } },
    },
    {
      what: "the addresses",
      shown: WITH_ADDRESSES,
      own: COLUMN_WORDS.fromService,
      theirs: { addressService: false },
    },
  ])(
    "keeps a choice about $what that isn't saved when a colleague made another one",
    async ({ shown, own, theirs }) => {
      const { client } = await open(shown);
      answerNext("PATCH columns", ...repeated(lost, 4));
      await pick(own);
      await pass(4000);

      const [after = view] = saves()
        .slice(0, 1)
        .map((save) =>
          saved(view, {
            ...save,
            choices: save.choices && { ...save.choices, ...theirs },
          }),
        );

      await readsAgain(client, after);

      expect(isPicked(own)).toBe(true);
      expect(alertText()).toContain(NOT_SAVED);
      expect(asksToStay()).toBe(true);
      expect(saves()).toHaveLength(4);
    },
  );

  it("doesn't take the system a person named for somebody else's while they change its name", async () => {
    const { client } = await open(WITH_SYSTEMS);
    const answer = slowly("PATCH columns");
    await pick(COLUMN_WORDS.anotherSource);

    const name = screen.getByRole("textbox", {
      name: COLUMN_WORDS.sourceName,
    });

    const typeName = async (value: string) => {
      fireEvent.change(name, { target: { value } });
      await pass();
    };

    await typeName("Card index");
    fireEvent.blur(name);
    await typeName("Card index of the shop");
    await answer();
    await readsAgain(client, view);
    expect(alertText()).toBe("");
    fireEvent.blur(name);
    await pass(1000);

    expect(saves().map(({ choices }) => choices?.source)).toEqual([
      { name: "Card index" },
      { name: "Card index of the shop" },
    ]);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
  });

  it("doesn't send a system again that waited for another one when a colleague picked it too and took it back", async () => {
    const { client } = await open(WITH_SYSTEMS);
    const answer = slowly("PATCH columns");
    answerNext("PATCH columns", () => changedBy(TOO_LATE));
    await pick("New system");
    await pick("Shop");
    await answer();
    expect(saves().map(({ choices }) => choices?.source)).toEqual([
      { id: NEW_SYSTEM },
      { id: SHOP },
    ]);
    expect(alertText()).toContain(NOT_SAVED);
    const mine = view;
    const second = saves().slice(1);
    const [theirs = view] = second.map((save) => saved(mine, save));
    await readsAgain(client, theirs);
    expect(alertText()).toBe("");
    await readsAgain(client, { ...mine, revision: theirs.revision + 1 });
    await pass(5000);

    expect(saves()).toHaveLength(2);
    expect(isPicked("New system")).toBe(true);
    expect(alertText()).toBe("");
  });

  it.each(CHOICES)(
    "saves the same choice about $what as soon as the person makes it again",
    async (choice) => {
      const { client, revision } = await savesTheSame(choice);
      await readsAgain(client, { ...choice.shown, revision: revision + 1 });
      await choice.make();
      await pass(5000);

      expect(saves(choice.address)).toHaveLength(5);
      expect(saves(choice.address).at(-1)?.expectedRevision).toBe(revision + 1);
      expect(alertText()).toBe("");
      expect(status()).toContain(SAVED);
    },
  );
});

describe("#2566 a session that ends while a person chooses", () => {
  const SIGNED_OUT = "You're signed out.";
  const BEFORE_SAVED = "You were signed out before we saved this.";
  const MAYBE_LOST = "Your last choice may not be saved.";
  const REASON = "Order numbers of the shop";

  const openSignedIn = async (shown = view) => {
    await openUploadScope();

    return await open(shown);
  };

  const signOut = () => {
    always.set("GET", () => refuse("sign_in_needed"));
    always.set("PATCH columns", () => refuse("sign_in_needed"));
    always.set(PICKS, () => refuse("sign_in_needed"));
  };

  const comeBack = async () => {
    always.clear();
    await press("Try again");
  };

  const hasCards = () => screen.queryAllByRole("group").length > 0;

  const isGone = () => {
    expect(hasCards()).toBe(true);
    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(isChosen("Orders", "Leave out")).toBe(false);
    expect(document.body.textContent).not.toContain(REASON);
  };

  it("says once that the last choice may be lost when we can't tell who comes back", async () => {
    await open();
    await write(REASON);
    signOut();
    await choose("Mail", "Use as Email");
    expect(screen.getByText(SIGNED_OUT)).toBeDefined();
    expect(alertText()).not.toContain(MAYBE_LOST);

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(document.body.textContent).not.toContain(REASON);
    expect(alertText()).toContain(MAYBE_LOST);
    expect(sentIn()).toEqual([[3, [2]]]);

    signOut();
    await pass(5000);
    expect(hasCards()).toBe(false);
    await comeBack();
    expect(hasCards()).toBe(true);
    expect(alertText()).toBe("");
  });

  it("brings the choice and the written reason back to the same person", async () => {
    await openSignedIn();
    await write(REASON);
    signOut();
    await choose("Mail", "Use as Email");

    expect(screen.getByText(SIGNED_OUT)).toBeDefined();
    expect(hasCards()).toBe(false);
    expect(document.body.textContent).not.toContain(REASON);
    expect(hasUnsavedWork()).toBe(true);
    expect(asksToStay()).toBe(true);

    await comeBack();
    expect(heading()).toBe(COLUMNS);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(card("Mail").textContent).toContain(NOT_YET);
    expect(reasonField().value).toBe(REASON);
    expect(alertText()).toContain(BEFORE_SAVED);
    expect(alertText()).toContain(NOT_SAVED);
    expect(sentIn()).toEqual([[3, [2]]]);
    expect(asksToStay()).toBe(true);

    await press(SAVE_MINE);
    expect(sentIn()).toEqual([
      [3, [2]],
      [3, [2]],
      [4, [3]],
    ]);
    expect(view.prepared?.mapping?.columns[1]?.field).toBe("email");
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
    expect(asksToStay()).toBe(false);

    await reopen();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(reasonField().value).toBe(REASON);
  });

  it("doesn't also report a choice as lost that it brings back", async () => {
    await openSignedIn();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      return refuse("sign_in_needed");
    });
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);
    resolve(undefined);
    await pass();

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toContain(BEFORE_SAVED);
    expect(alertText()).not.toContain("A change you made may not be saved.");
  });

  it.each(["changed_elsewhere", "sign_in_needed"] as const)(
    "never shows it above for a moment while it brings it back, after %s",
    async (code) => {
      const { finish } = await savesAcrossTheSession(code);
      await finish();
      const shown: string[] = [];

      const observer = new MutationObserver((records) => {
        for (const { addedNodes, removedNodes } of records) {
          for (const node of [...addedNodes, ...removedNodes]) {
            shown.push(node.textContent ?? "");
          }
        }
      });

      observer.observe(document.body, { childList: true, subtree: true });
      await comeBack();
      await pass(1000);
      observer.disconnect();

      expect(shown.join(" ")).toContain(BEFORE_SAVED);
      expect(shown.join(" ")).not.toContain(MAY_BE_LOST);
    },
  );

  it("tells of it once when its answer comes after the same person signed in again", async () => {
    await openSignedIn();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      return refuse("changed_elsewhere");
    });
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toContain(BEFORE_SAVED);
    resolve(undefined);
    await pass(1000);

    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(alertText()).toContain(BEFORE_SAVED);
    expect(alertText()).not.toContain("A change you made may not be saved.");
  });

  const MAY_BE_LOST = "A change you made may not be saved.";

  const savesAcrossTheSession = async (
    code: "changed_elsewhere" | "sign_in_needed",
  ) => {
    const client = new QueryClient();
    await openUploadScope();
    const first = await open(view, client);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    answerNext("PATCH columns", async () => {
      await promise;

      return refuse(code);
    });
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);

    return {
      client,
      first,
      finish: async () => {
        resolve(undefined);
        await pass(1000);
      },
    };
  };

  const RETURNS: readonly [string, (client: QueryClient) => Promise<void>][] = [
    [
      "its page was closed",
      async (client) => {
        cleanup();
        always.clear();
        await open(view, client);
      },
    ],
    [
      "access was refused before the import could be read again",
      async () => {
        always.set("GET", () => refuse("access_refused"));
        await press("Try again");
        await comeBack();
      },
    ],
    [
      "a colleague started the import",
      async () => {
        view = { ...CHECKED, confirmed: true, confirm: null };
        await comeBack();
      },
    ],
  ];

  it.each(RETURNS)(
    "tells of it above when its answer comes after %s",
    async (_what, returns) => {
      const { client, finish } =
        await savesAcrossTheSession("changed_elsewhere");

      await returns(client);
      expect(alertText()).not.toContain(MAY_BE_LOST);
      await finish();

      expect(alertText()).toContain(MAY_BE_LOST);
    },
  );

  it.each(RETURNS)(
    "tells of it above when its answer came before %s",
    async (_what, returns) => {
      const { client, finish } =
        await savesAcrossTheSession("changed_elsewhere");

      await finish();
      await returns(client);

      expect(alertText()).toContain(MAY_BE_LOST);
    },
  );

  const opensAgain = async (client: QueryClient) => {
    always.clear();
    await open(view, client);
  };

  it.each(["before", "after"] as const)(
    "tells of it above when its page was closed %s its own save was refused with the session",
    async (when) => {
      const { client, finish } = await savesAcrossTheSession("sign_in_needed");

      const closes = async () => {
        cleanup();
        await pass();
      };

      const [first, second] =
        when === "before" ? [closes, finish] : [finish, closes];

      await first();
      await second();
      await opensAgain(client);

      expect(isChosen("Mail", "Use as Email")).toBe(false);
      expect(alertText()).toContain(MAY_BE_LOST);
    },
  );

  it("tells of a choice above that wasn't saved before the session ended, when its page was closed", async () => {
    const { client } = await openSignedIn();
    answerNext("PATCH columns", () => refuse("changed_elsewhere"));
    await choose("Mail", "Use as Email");
    expect(alertText()).toContain(NOT_SAVED);
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);
    cleanup();
    await opensAgain(client);

    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(alertText()).toContain(MAY_BE_LOST);
  });

  it.each(["before", "after"] as const)(
    "tells of it above when its answer came %s a page that could only follow the import",
    async (when) => {
      const { client, finish } =
        await savesAcrossTheSession("changed_elsewhere");

      const mayPrepare = view;

      const follows = async () => {
        view = { ...mayPrepare, followOnly: true, prepared: null };
        await comeBack();
        expect(hasCards()).toBe(false);
        expect(document.body.textContent).toContain(PAGE_WORDS.followOnly);
      };

      const [first, second] =
        when === "before" ? [finish, follows] : [follows, finish];

      await first();
      await second();
      cleanup();
      view = mayPrepare;
      await opensAgain(client);

      expect(alertText()).toContain(MAY_BE_LOST);
    },
  );

  describe("while another page of the import is open", () => {
    const failsBeside = async () => {
      const { client, first, finish } =
        await savesAcrossTheSession("changed_elsewhere");

      await first.turn("hidden");
      always.clear();
      const second = await open(view, client);
      expect(hasCards()).toBe(true);
      await finish();
      expect(alertText()).toContain(MAY_BE_LOST);

      return async () => {
        await second.turn("hidden");
        await first.turn("visible");
        await pass(1000);
        expect(hasCards()).toBe(true);
      };
    };

    it("tells of it at its column only, once its own page is back", async () => {
      const goBack = await failsBeside();
      await goBack();

      expect(isChosen("Mail", "Use as Email")).toBe(true);
      expect(alertText()).toContain(BEFORE_SAVED);
      expect(alertText()).not.toContain(MAY_BE_LOST);
    });

    it("doesn't bring it back once the person went on with what is saved", async () => {
      const goBack = await failsBeside();
      await press(PAGE_WORDS.goOn);
      await goBack();

      expect(isChosen("Mail", "Use as Email")).toBe(false);
      expect(alertText()).toBe("");
      expect(asksToStay()).toBe(false);
    });
  });

  const CHOSEN = {
    "a column": {
      shown: DRAFT,
      address: "PATCH columns",
      begin: async () => {
        await pass();
      },
      make: async () => {
        await choose("Mail", "Use as Email");
      },
      isMade: () => isChosen("Mail", "Use as Email"),
    },
    "a picked row": {
      shown: CHECKED,
      address: PICKS,
      begin: async () => {
        await goTo("File");
      },
      make: async () => {
        await pick("Row 2");
      },
      isMade: () => isPicked("Row 2"),
    },
  } as const;

  const LIMITED = {
    "only follow": { followOnly: true, prepared: null },
    "only start": { prepared: null },
  } as const;

  const cases = Object.entries(CHOSEN).flatMap(([what, chosen]) =>
    Object.entries(LIMITED).map(([may, limited]) => ({
      what,
      chosen,
      may,
      limited,
    })),
  );

  const choosesAcrossTheSession = async ({
    shown,
    address,
    begin,
    make,
  }: (typeof CHOSEN)[keyof typeof CHOSEN]) => {
    const client = new QueryClient();
    await openUploadScope();
    const first = await open(shown, client);
    await begin();
    const finish = slowly(address, () => refuse("changed_elsewhere"));
    await make();
    always.set("GET", () => refuse("sign_in_needed"));
    await readsAgain(client, view);
    expect(screen.getByText(SIGNED_OUT)).toBeDefined();

    return { client, first, finish };
  };

  describe.each(cases)(
    "when the person could $may the import for a while after choosing $what",
    ({ chosen, limited }) => {
      const expectNotSent = async () => {
        await pass(20_000);
        expect(sentIn(chosen.address)).toHaveLength(1);
      };

      it.each(["before", "after"] as const)(
        "tells of it above, and never sends it again, when its save failed %s they signed in again",
        async (when) => {
          const { client, finish } = await choosesAcrossTheSession(chosen);
          const mayPrepare = view;

          const returns = async () => {
            view = { ...mayPrepare, ...limited };
            await comeBack();
          };

          const [first, second] =
            when === "before" ? [finish, returns] : [returns, finish];

          await first();
          await second();
          await readsAgain(client, mayPrepare);
          await chosen.begin();

          expect(chosen.isMade()).toBe(false);
          expect(alertText()).toContain(MAY_BE_LOST);
          expect(alertText()).not.toContain(BEFORE_SAVED);
          await expectNotSent();
        },
      );

      it("sends nothing once they went on with what is saved on another page", async () => {
        const { client, first, finish } = await choosesAcrossTheSession(chosen);
        await finish();
        await first.turn("hidden");
        always.clear();
        const mayPrepare = view;
        const second = await open(mayPrepare, client);
        await press(PAGE_WORDS.goOn);
        await second.turn("hidden");
        view = { ...mayPrepare, ...limited };
        await first.turn("visible");
        await pass(1000);
        await readsAgain(client, mayPrepare);
        await chosen.begin();

        expect(chosen.isMade()).toBe(false);
        expect(alertText()).toBe("");
        await expectNotSent();
      });

      it.each([
        ["failed", () => refuse("changed_elsewhere")],
        ["got no answer", lost],
      ] as const)(
        "tells of it above when its save %s meanwhile, also when they may prepare it again at once",
        async (_what, reply) => {
          const { client } = await openSignedIn(chosen.shown);
          await chosen.begin();

          const finish = slowly(chosen.address, async (usual) => {
            view = mayPrepare;

            return await reply(usual);
          });

          await chosen.make();
          const mayPrepare = view;
          await readsAgain(client, { ...mayPrepare, ...limited });
          expect(asksToStay()).toBe(true);
          expect(hasUnsavedWork()).toBe(true);
          always.set(chosen.address, reply);
          await finish();
          await pass(8000);
          await readsAgain(client, mayPrepare);
          await chosen.begin();

          expect(chosen.isMade()).toBe(false);
          expect(alertText()).toContain(MAY_BE_LOST);
          expect(alertText()).not.toContain(NOT_SAVED);
          expect(asksToStay()).toBe(false);
          expect(hasUnsavedWork()).toBe(false);
          const sent = sentIn(chosen.address).length;
          await pass(20_000);
          expect(sentIn(chosen.address)).toHaveLength(sent);
        },
      );

      it.each([
        ["failed", () => refuse("changed_elsewhere")],
        ["got no answer", lost],
      ] as const)(
        "tells of it above when its save %s only after they may prepare it again",
        async (_what, reply) => {
          const { client } = await openSignedIn(chosen.shown);
          await chosen.begin();
          const finish = slowly(chosen.address, reply);
          await chosen.make();
          const mayPrepare = view;
          await readsAgain(client, { ...mayPrepare, ...limited });
          await readsAgain(client, mayPrepare);
          expect(alertText().trim()).toBe("");
          always.set(chosen.address, reply);
          await finish();
          await pass(8000);
          await chosen.begin();

          expect(chosen.isMade()).toBe(false);
          expect(alertText()).toContain(MAY_BE_LOST);
          expect(alertText()).not.toContain(NOT_SAVED);
          expect(asksToStay()).toBe(false);
        },
      );

      it("says nothing when its save got through meanwhile", async () => {
        const { client } = await openSignedIn(chosen.shown);
        await chosen.begin();
        const finish = slowly(chosen.address);
        await chosen.make();
        always.set("GET", () => Response.json({ ...view, ...limited }));
        await readsAgain(client, view);
        await finish();
        always.delete("GET");
        await readsAgain(client, view);
        await chosen.begin();

        expect(chosen.isMade()).toBe(true);
        expect(alertText()).toBe("");
        expect(asksToStay()).toBe(false);
        expect(sentIn(chosen.address)).toHaveLength(1);
      });

      it("tells of it above when it stood there as not saved before", async () => {
        const { client } = await openSignedIn(chosen.shown);
        await chosen.begin();
        answerNext(chosen.address, () => refuse("changed_elsewhere"));
        await chosen.make();
        expect(alertText()).toContain(NOT_SAVED);
        const mayPrepare = view;
        await readsAgain(client, { ...mayPrepare, ...limited });
        expect(asksToStay()).toBe(false);
        await readsAgain(client, mayPrepare);
        await chosen.begin();

        expect(chosen.isMade()).toBe(false);
        expect(alertText()).toContain(MAY_BE_LOST);
        await expectNotSent();
      });
    },
  );

  it.each([
    ["got through", (usual: () => Response) => usual()],
    ["failed", () => refuse("request_refused")],
  ] as const)(
    "doesn't send a choice that waited for another one once the person can't prepare the import, and tells of it, also when the other one %s",
    async (_what, reply) => {
      const { client } = await openSignedIn();
      const finish = slowly("PATCH columns", reply);
      await choose("Mail", "Use as Email");
      await leaveOut("Orders");
      expect(sentIn()).toEqual([[3, [2]]]);
      const mayPrepare = view;
      always.set("GET", () => Response.json({ ...view, prepared: null }));
      await readsAgain(client, mayPrepare);
      expect(alertText()).toContain(MAY_BE_LOST);
      expect(asksToStay()).toBe(true);
      await finish();
      await pass(1000);
      expect(asksToStay()).toBe(false);
      always.delete("GET");
      await readsAgain(client, view);
      await pass(20_000);

      expect(sentIn()).toEqual([[3, [2]]]);
      expect(isChosen("Orders", "Leave out")).toBe(false);
      expect(alertText()).toContain(MAY_BE_LOST);
      expect(alertText()).not.toContain(NOT_SAVED);
      expect(asksToStay()).toBe(false);
    },
  );

  it("saves what the person chooses once they may prepare it again, also when the choice before fails then", async () => {
    const { client } = await openSignedIn();
    const finish = slowly("PATCH columns", () => refuse("request_refused"));
    await choose("Mail", "Use as Email");
    const mayPrepare = view;
    await readsAgain(client, { ...mayPrepare, prepared: null });
    await readsAgain(client, mayPrepare);
    await leaveOut("Mail");
    await finish();
    await pass(1000);

    expect(sentIn()).toEqual([
      [3, [2]],
      [3, [2]],
    ]);
    expect(isChosen("Mail", "Leave out")).toBe(true);
    expect(alertText()).toContain(MAY_BE_LOST);
    expect(alertText()).not.toContain(NOT_SAVED);
    expect(asksToStay()).toBe(false);
  });

  const answersElsewhere = async (
    chosen: (typeof CHOSEN)[keyof typeof CHOSEN],
  ) => {
    const { client, first, finish } = await choosesAcrossTheSession(chosen);
    await finish();
    await first.turn("hidden");
    always.clear();
    const second = await open(view, client);
    expect(alertText()).toContain(MAY_BE_LOST);
    await press(PAGE_WORDS.goOn);
    await second.turn("hidden");

    return {
      client,
      returns: async (shown: ImportAnswer) => {
        view = shown;
        await first.turn("visible");
        await pass(1000);
      },
    };
  };

  const withPrepared = (
    shown: ImportAnswer,
    changes: Partial<Prepared>,
  ): ImportAnswer => ({
    ...shown,
    revision: shown.revision + 1,
    prepared: shown.prepared && { ...shown.prepared, ...changes },
  });

  it("doesn't send a row again that the person gave up on another page, when a colleague picked it too and took it back", async () => {
    const chosen = CHOSEN["a picked row"];
    const { client, returns } = await answersElsewhere(chosen);
    const before = view;
    await returns(
      withPrepared(before, { picked: { headerRow: 2, separator: "," } }),
    );
    await readsAgain(client, withPrepared(before, { picked: null }));
    await pass(20_000);

    expect(sentIn(PICKS)).toHaveLength(1);
    expect(alertText()).toBe("");
  });

  it("doesn't send a column again that the person gave up on another page, when a colleague chose the same and took it back", async () => {
    const { client, returns } = await answersElsewhere(CHOSEN["a column"]);
    const before = view;

    const withMail = (chosen: string | null) =>
      withPrepared(before, {
        mapping: before.prepared?.mapping && {
          ...before.prepared.mapping,
          columns: before.prepared.mapping.columns.map((each) =>
            each.column === 2 ? { ...each, field: chosen } : each,
          ),
        },
      });

    await returns(withMail("email"));
    await readsAgain(client, withMail(null));
    await pass(20_000);

    expect(sentIn()).toHaveLength(1);
    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(alertText()).toBe("");
  });

  it.each(Object.entries(CHOSEN))(
    "doesn't show %s as an earlier choice that the person gave up on another page, when the file was replaced",
    async (_what, chosen) => {
      const { returns } = await answersElsewhere(chosen);
      const { prepared } = view;
      await returns(
        withPrepared(view, {
          file: readFile({ id: OTHER_ID, readRevision: 2 }),
          mapping: prepared?.mapping && {
            ...prepared.mapping,
            fileId: "file-2",
          },
        }),
      );
      await chosen.begin();

      expect(alertText()).toBe("");
      expect(
        screen.queryByRole("region", { name: "Your earlier file choice" }),
      ).toBeNull();
      expect(asksToStay()).toBe(false);
    },
  );

  it("doesn't bring back a choice that was given up when the answer from before comes", async () => {
    const { finish } = await savesAcrossTheSession("sign_in_needed");
    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    await press(SHOW_SAVED);
    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(alertText()).toBe("");
    await finish();

    expect(hasCards()).toBe(true);
    expect(isChosen("Mail", "Use as Email")).toBe(false);
    expect(alertText()).toBe("");
  });

  it("brings a picked row back to the File step", async () => {
    await openSignedIn(CHECKED);
    await goTo("File");
    signOut();
    await pick("Row 2");
    expect(screen.queryByRole("radio", { name: "Row 2" })).toBeNull();

    await comeBack();
    expect(isPicked("Row 2")).toBe(true);
    expect(alertText()).toContain(BEFORE_SAVED);
    expect(sentIn(PICKS)).toHaveLength(1);

    await press(SAVE_MINE);
    expect(view.prepared?.picked?.headerRow).toBe(2);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("holds Confirm on Review until the choice from before is saved", async () => {
    await openSignedIn(CHECKED);
    await goTo("Columns");
    signOut();
    await leaveOut("Mail");
    await comeBack();
    await goTo("Review and import");

    expect(alertText()).toContain(COLUMNS_WAIT);
    expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
  });

  it("keeps the draft when the reading of the file is refused first", async () => {
    await openSignedIn();
    await write(REASON);
    always.set("GET file", () => refuse("sign_in_needed"));
    await goTo("File");
    expect(screen.queryByRole("radio", { name: "Row 2" })).toBeNull();
    expect(hasUnsavedWork()).toBe(true);
    expect(asksToStay()).toBe(false);

    await comeBack();
    expect(heading()).toBe("Which row names your columns?");
    await goTo("Columns");
    expect(reasonField().value).toBe(REASON);
    expect(alertText()).toBe("");
  });

  it("keeps the draft when the first reading after it is refused too", async () => {
    await openSignedIn();
    await write(REASON);
    signOut();
    await choose("Mail", "Use as Email");
    await press("Try again");
    await press("Try again");
    expect(screen.getByText(SIGNED_OUT)).toBeDefined();

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(reasonField().value).toBe(REASON);
  });

  it("still shows a file choice that was kept apart, beside the later one", async () => {
    const apart = () =>
      screen.queryByRole("region", { name: "Your earlier file choice" });

    await openSignedIn(NO_COLUMNS);
    view = {
      ...view,
      revision: 4,
      prepared: view.prepared && {
        ...view.prepared,
        file: readFile({ readRevision: 2 }),
        picked: { headerRow: 1, separator: "," },
      },
    };
    await pick("Row 2");
    expect(apart()?.textContent).toContain("Row 2");
    await pick("Semicolon");
    signOut();
    await pass(5000);
    expect(apart()).toBeNull();

    await comeBack();
    expect(apart()?.textContent).toContain("Row 2");
    expect(isPicked("Semicolon")).toBe(true);
  });

  it("goes on to Review when the rows were checked just before the session ended", async () => {
    await openSignedIn(CHECKED);
    await goTo("File");
    answerNext(PICKS, ...repeated(lost, 4));
    await pick("Row 2");
    await pass(4000);
    await goTo("Columns");
    always.set("GET", async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });

      return refuse("sign_in_needed");
    });
    await press("Check the rows");
    await pass(2000);
    expect(screen.getByText(SIGNED_OUT)).toBeDefined();

    await comeBack();
    expect(heading()).toBe(REVIEW);
    expect(alertText()).toContain(FILE_WAITS);
    expect(button(CONFIRM)?.getAttribute("aria-disabled")).toBe("true");
  });

  it("does not save a choice twice that was recorded before the session ended", async () => {
    await openSignedIn();
    const answer = slowly("PATCH columns");
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);
    await answer();

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(sentIn()).toEqual([[3, [2]]]);
    expect(alertText()).toBe("");
  });

  it("asks first when a colleague changed the same column meanwhile", async () => {
    await openSignedIn();
    signOut();
    await choose("Mail", "Use as Email");
    leftOut(2);
    await comeBack();

    expect(alertText()).toContain("Somebody changed these choices meanwhile.");
    expect(alertText()).toContain(NOT_SAVED);
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(sentIn()).toEqual([[3, [2]]]);
    expect(view.prepared?.mapping?.columns[1]?.reason).toBe("not_needed");
  });

  it("asks for the box again before it sets corrected cells aside", async () => {
    await openSignedIn(CORRECTED);
    await goTo("Columns");

    const box = () =>
      screen.getByRole("checkbox", { name: /^Start again from the original/ });

    fireEvent.click(box());
    await pass();
    signOut();
    await leaveOut("Mail");
    await comeBack();

    expect(isChosen("Mail", NOT_NEEDED)).toBe(true);
    expect(box().getAttribute("aria-checked")).toBe("false");
    expect(card("Mail").textContent).toContain(NOT_YET);
    expect(sentIn()).toEqual([[6, [2]]]);
  });

  it.each(["access_refused", "import_not_found"] as const)(
    "drops the draft at once after %s",
    async (code) => {
      await openSignedIn();
      await write(REASON);
      always.set("GET", () => refuse(code));
      always.set("PATCH columns", () => refuse(code));
      await choose("Mail", "Use as Email");
      expect(hasCards()).toBe(false);
      expect(hasUnsavedWork()).toBe(false);

      await comeBack();
      isGone();
      expect(alertText()).toBe("");
    },
  );

  it.each(["access_refused", "import_not_found"] as const)(
    "drops the draft when the person who comes back gets %s, and says so once the import can be read",
    async (code) => {
      await openSignedIn();
      await write(REASON);
      signOut();
      await choose("Mail", "Use as Email");
      always.set("GET", () => refuse(code));
      await press("Try again");
      expect(hasUnsavedWork()).toBe(false);
      expect(alertText()).not.toContain(MAY_BE_LOST);

      await comeBack();
      isGone();
      expect(alertText()).toContain(MAY_BE_LOST);
    },
  );

  it("does not carry the draft over to another import, and says so back at the first", async () => {
    const { switchTo } = await openSignedIn();
    await write(REASON);
    signOut();
    await choose("Mail", "Use as Email");

    always.clear();
    const first = view;
    await switchTo({ ...DRAFT, id: OTHER_ID });
    isGone();
    expect(alertText()).toBe("");

    await switchTo(first);
    isGone();
    expect(alertText()).toContain(MAY_BE_LOST);
    expect(sentIn()).toEqual([[3, [2]]]);
  });

  it("keeps the draft when the session ends a second time", async () => {
    await openSignedIn();
    await write(REASON);
    signOut();
    await choose("Mail", "Use as Email");
    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);

    signOut();
    await press(SAVE_MINE);
    expect(hasCards()).toBe(false);
    expect(hasUnsavedWork()).toBe(true);

    await comeBack();
    expect(isChosen("Mail", "Use as Email")).toBe(true);
    expect(reasonField().value).toBe(REASON);
    expect(alertText()).toContain(BEFORE_SAVED);
  });

  it("shows, sends and asks nothing about the draft when another person signs in", async () => {
    await openSignedIn();
    await write(REASON);
    const answer = slowly("PATCH columns");
    await choose("Given name", "Use as First name");
    await choose("Mail", "Use as Email");
    always.set("GET", () => refuse("sign_in_needed"));
    await pass(5000);
    expect(hasCards()).toBe(false);
    expect(hasUnsavedWork()).toBe(true);
    expect(asksToStay()).toBe(true);

    always.clear();
    jsdom.cookieJar.setCookieSync(
      "asym-session=session-of-another-person; path=/",
      document.URL,
    );
    await press("Try again");
    expect(asksToStay()).toBe(false);

    await answer();
    await pass(10_000);
    expect(sentIn()).toEqual([[3, [1]]]);
    expect(document.body.textContent).not.toContain(REASON);
    expect(hasCards()).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
    expect(asksToStay()).toBe(false);
  });
});
