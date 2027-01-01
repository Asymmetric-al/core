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
import { COLUMN_MODES } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import type { ColumnMode } from "../../../../packages/api/src/admin/imports-migration/column-labels";
import type {
  ImportAnswer,
  ImportColumnAnswer,
  ValuesAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  ARRIVED_BEFORE_CANCEL,
  PAGE_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { hasUnsavedWork } from "../../../../packages/database/unsaved-work";
import {
  answerSave,
  changedBy,
  readSave,
  TOO_LATE,
} from "./draft-saves-fixture";
import { openUploadScope, readFile } from "./file-fixture";
import {
  checking,
  decided,
  ID,
  importWith,
  pageOf,
  refuse,
  waitingRow,
} from "./review-page-fixture";

declare const jsdom: JSDOM;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NOT_SAVED =
  "Your choices are still here, but they aren't saved. Save them now or show the saved choices.";

const NO_ANSWER = "We didn't get an answer";
const NOT_YET = "Not saved yet.";
const SAVED = "Your choices are saved.";
const SAVING = "Saving your choices…";
const MODE_SAVED = "Choice saved. Check the rows again when you finish.";
const SAVE_MINE = "Save my choices";
const SHOW_SAVED = "Show the saved choices";
const TO_VALUES = "Go to the Values step";
const TO_REVIEW = "Go to the Review and import step";
const CHANGED_MEANWHILE = "Somebody changed these choices meanwhile.";
const VALUES_WAIT = "Your choices on the Values step aren't saved yet.";
const NOT_LOADED = "We couldn't load these values.";
const VALUES_HIDDEN = "Values are hidden.";
const DRAFT_CHANGED = "This import changed while this question was open.";
const NOT_ANY_MORE = "You can't discard this draft any more.";
const NAME = "Name of the system";

const REVIEW_WAITS =
  "Your choices on the Review and import step aren't saved yet.";

const NO_LONGER_FITS =
  "A choice that wasn't saved doesn't fit this import any more.";

const VALUES = "Match your values";
const COLUMNS = "Confirm your columns";
const REVIEW = "Review and import";
const CHECK = "Check the rows";
const CHECK_AGAIN = "Check the rows again";
const CONFIRM = "Add 3 people";

type Prepared = NonNullable<ImportAnswer["prepared"]>;

type Modes = NonNullable<ImportAnswer["columnModes"]>;

const field = (key: string, label: string, kind: "option" | "text") => ({
  key,
  label,
  required: false,
  address: false,
  kind,
  blankTokens: ["N/A"],
});

const column = (
  number: number,
  header: string,
  key: string,
): ImportColumnAnswer => ({
  column: number,
  header,
  empty: false,
  proposed: key,
  examples: [],
  field: key,
});

const PREPARED: Prepared = {
  file: readFile(),
  fields: [
    field("first_name", "First name", "text"),
    field("notes", "Notes", "text"),
    field("frequency", "Frequency", "option"),
    field("status", "Status", "option"),
  ],
  picked: null,
  lockedFields: [],
  mapping: {
    headerRow: 1,
    separator: ",",
    sheet: null,
    confirmed: true,
    fileId: "file-1",
    version: 1,
    columns: [
      column(1, "Given name", "first_name"),
      column(2, "Orders", "notes"),
      column(3, "Giving", "frequency"),
      column(4, "Step", "status"),
    ],
  },
};

const CORRECTED: Prepared = {
  ...PREPARED,
  mapping: PREPARED.mapping && { ...PREPARED.mapping, hasEdits: true },
};

const mode = (number: number, header: string, label: string) => ({
  column: number,
  header,
  label,
  mode: "fill_empty" as const,
  mayChoose: true,
  note: null,
});

const MODES: Modes = [
  mode(2, "Orders", "Notes"),
  mode(3, "Giving", "Frequency"),
  mode(4, "Step", "Status"),
];

const READY = importWith(
  { new: 3 },
  { confirm: CONFIRM, prepared: PREPARED, columnModes: MODES },
);

const TO_MATCH = importWith(
  { new: 2, needs_fixing: 1, needs_decision: 2 },
  { prepared: PREPARED, columnModes: MODES },
);

type List = Pick<ValuesAnswer, "label" | "options" | "values">;

const value = (row: number, source: string) => ({
  row,
  rows: 1,
  source,
  spellings: [],
  otherSpellings: 0,
  decided: false,
  optionId: null,
});

const HIDDEN_MODES: Modes = MODES.map((each) => ({
  ...each,
  header: null,
  modes: [],
  mayChoose: false,
}));

const SOURCE = "00000000-0000-4000-8000-0000000000c1";

const PART =
  "http://127.0.0.1:54321/storage/v1/object/upload/sign/staff-import-files/tenant/file/part-0?token=signed";

const matched = (row: number, source: string, optionId: string) => ({
  ...value(row, source),
  decided: true,
  optionId,
});

const FREQUENCY: List = {
  label: "Frequency",
  options: [
    { id: "monthly", label: "Monthly" },
    { id: "quarterly", label: "Quarterly" },
    { id: "yearly", label: "Yearly" },
  ],
  values: [value(2, "MTH"), value(3, "QTR"), value(4, "YR"), value(5, "WK")],
};

const LISTS: ReadonlyMap<number, List> = new Map([
  [3, FREQUENCY],
  [
    4,
    {
      label: "Status",
      options: [
        { id: "active", label: "Active" },
        { id: "past", label: "Past" },
      ],
      values: [value(2, "A"), value(3, "P")],
    },
  ],
]);

const PAGE = 3;

type Reply = (usual: () => Response) => Promise<Response> | Response;

let view: ImportAnswer;
let lists: ReadonlyMap<number, List>;
let asked: { readonly address: string; readonly body: string }[];
let once: Map<string, Reply[]>;
let always: Map<string, Reply>;
let recorded: Set<string>;

const pass = async (ms = 50) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const open = async (shown = view) => {
  view = shown;

  const client = new QueryClient();

  const page = (state: "hidden" | "visible", hidden: boolean) => (
    <Activity mode={state}>
      <NuqsTestingAdapter hasMemory>
        <QueryClientProvider client={client}>
          <ImportSteps importId={view.id} hidden={hidden} />
        </QueryClientProvider>
      </NuqsTestingAdapter>
    </Activity>
  );

  const { rerender } = render(page("visible", shown.hidden));
  await pass();

  return {
    readsAgain: async (next: ImportAnswer) => {
      view = next;
      runDetached(
        client.invalidateQueries({ queryKey: ["data-tools", "import", ID] }),
      );
      await pass();
    },
    turn: async (state: "hidden" | "visible", hidden = view.hidden) => {
      rerender(page(state, hidden));
      await pass();
    },
  };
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

const neverAnswers = (address: string) => {
  answerNext(address, lost, lost, lost, lost);
};

const saveLast =
  (save: (body: string) => Response): Reply =>
  () =>
    save(asked.at(-1)?.body ?? "");

const slowly = (address: string, answer: Reply = (usual) => usual()) => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  answerNext(address, async (usual) => {
    await promise;

    return await answer(usual);
  });

  return async () => {
    resolve(undefined);
    await pass();
  };
};

const answersLate = (address: string) => {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  answerNext(address, async (usual) => {
    const response = usual();
    await promise;

    return response;
  });

  return async () => {
    resolve(undefined);
    await pass();
  };
};

const button = (name: RegExp | string) =>
  screen.queryByRole("button", { name });

const press = async (name: RegExp | string) => {
  const pressed = screen.getByRole("button", { name });
  pressed.focus();
  fireEvent.click(pressed);
  await pass();
};

const isHeld = (name: string) => {
  const held = screen.getByRole<HTMLButtonElement>("button", { name });

  return held.disabled || held.getAttribute("aria-disabled") === "true";
};

const focused = () => document.querySelector(":focus:not(:disabled)");

const goTo = async (
  step: "Columns" | "File" | "Review and import" | "Values",
) => {
  await press(new RegExp(`^${step} (?:To do|Finished|Needs fixing)`));
};

const stepHeading = () => screen.getAllByRole("heading", { level: 3 })[0];
const heading = () => stepHeading()?.textContent;

const describedBy = (element: HTMLElement | null) =>
  (element?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent)
    .join(" ");

const box = (source: string, label = "Frequency") =>
  screen.getByRole("combobox", { name: `Match ${source} in ${label}` });

const shownFor = (source: string, label?: string) =>
  box(source, label).querySelector('[data-slot="select-value"]')?.textContent;

const match = async (source: string, option: string, label?: string) => {
  const trigger = box(source, label);
  trigger.focus();
  fireEvent.click(trigger);
  await pass();
  fireEvent.mouseMove(screen.getByRole("option", { name: option }));
  await pass();
  fireEvent.click(screen.getByRole("option", { name: option }));
  await pass();
};

const search = async (text: string) => {
  const [first] = screen.getAllByLabelText("Search values");
  fireEvent.change(first ?? document.body, { target: { value: text } });
  await pass(400);
  await pass();
};

const radio = (name: string, choice: string) =>
  within(screen.getByRole("radiogroup", { name })).getByRole("radio", {
    name: choice,
  });

const isChosen = (name: string, choice: string) =>
  radio(name, choice).getAttribute("aria-checked") === "true";

const choose = async (name: string, choice: string) => {
  radio(name, choice).focus();
  fireEvent.click(radio(name, choice));
  await pass();
};

const ORDERS = "Orders Use as Notes";
const GIVING = "Giving Use as Frequency";

const leaveOut = async (name: string) => {
  const card = within(screen.getByRole("group", { name }));
  fireEvent.click(card.getByRole("radio", { name: "Leave out" }));
  await pass();
  fireEvent.click(
    card.getByRole("radio", { name: "We don't need it in Asym" }),
  );
  await pass();
};

const editSchema = z.object({
  operationId: z.guid(),
  expectedRevision: z.number(),
});

const valueSchema = editSchema.extend({
  column: z.number(),
  row: z.number(),
  optionId: z.string().nullable(),
});

const modeSchema = editSchema.extend({
  planRevision: z.number(),
  column: z.number(),
  mode: z.enum(COLUMN_MODES),
});

const sourceSchema = editSchema.extend({
  columns: z.array(z.json()).length(0),
  source: z.object({ name: z.string() }),
});

const sent = (address: string) =>
  asked.flatMap((each) =>
    each.address === address ? [z.json().parse(JSON.parse(each.body))] : [],
  );

const listsRead = () =>
  asked.filter(({ address }) => address === "GET values").length;

const sentValues = () =>
  sent("PATCH values").map((body) => {
    const { expectedRevision, row, optionId } = valueSchema.parse(body);

    return [expectedRevision, row, optionId];
  });

const sentModes = () =>
  sent("POST mode").map((body) => {
    const choice = modeSchema.parse(body);

    return [choice.expectedRevision, choice.column, choice.mode];
  });

const sentOperations = (address: string) =>
  sent(address).map((body) => editSchema.parse(body).operationId);

const asksToStay = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
};

const alertText = () =>
  screen
    .queryAllByRole("alert")
    .map(({ textContent }) => textContent)
    .join(" ");

const status = () =>
  [...document.querySelectorAll('p[role="status"]')]
    .map(({ textContent }) => textContent)
    .join(" ");

const spoken = () =>
  document.querySelector('[data-ui-sdk-announcer=""]')?.textContent;

const heard = async () => {
  await pass(1500);

  return spoken();
};

const saveValue = (body: string): Response => {
  const { operationId, expectedRevision, ...picked } = valueSchema.parse(
    JSON.parse(body),
  );

  if (view.hidden || !lists.has(picked.column)) {
    return refuse("access_refused");
  }

  if (expectedRevision !== view.revision) {
    return changedBy(TOO_LATE);
  }

  if (view.prepared?.mapping?.confirmed !== true) {
    return refuse("columns_not_confirmed");
  }

  lists = new Map(
    [...lists].map(([number, list]) => [
      number,
      number === picked.column
        ? {
            ...list,
            values: list.values.map((each) =>
              each.row === picked.row
                ? { ...each, decided: true, optionId: picked.optionId }
                : each,
            ),
          }
        : list,
    ]),
  );
  view = {
    ...view,
    revision: view.revision + 1,
    plan: null,
    confirm: null,
    columnModes: [],
    prepared: { ...view.prepared, hasValueChoices: true },
  };
  recorded.add(operationId);

  return Response.json({ importId: ID, revision: view.revision });
};

const withMode = (
  shown: ImportAnswer,
  number: number,
  chosen: ColumnMode,
): ImportAnswer => ({
  ...shown,
  revision: shown.revision + 1,
  confirm: null,
  plan: shown.plan && { ...shown.plan, needsCheck: true },
  prepared: shown.prepared && {
    ...shown.prepared,
    hasValueChoices: undefined,
  },
  columnModes: shown.columnModes?.map((each) =>
    each.column === number ? { ...each, mode: chosen } : each,
  ),
});

const saveMode = (body: string): Response => {
  const choice = modeSchema.parse(JSON.parse(body));

  if (view.columnModes?.every(({ column: each }) => each !== choice.column)) {
    return refuse("access_refused");
  }

  if (
    choice.expectedRevision !== view.revision ||
    choice.planRevision !== view.plan?.revision
  ) {
    return changedBy(TOO_LATE);
  }

  view = withMode(view, choice.column, choice.mode);
  recorded.add(choice.operationId);

  return Response.json({ importId: ID, revision: view.revision });
};

const saveColumns = (body: string): Response => {
  const { operationId } = readSave("columns", body);
  const answered = answerSave(view, "columns", body);
  view = { ...answered.view, columnModes: [] };

  if (answered.response.ok) {
    view = { ...view, confirm: null };
    recorded.add(operationId);
  }

  return answered.response;
};

const checked = (shown: ImportAnswer): ImportAnswer => ({
  ...READY,
  revision: shown.revision + 1,
  plan: READY.plan && {
    ...READY.plan,
    revision: (shown.plan?.revision ?? 2) + 1,
  },
  columnModes: shown.columnModes ?? MODES,
  prepared: shown.prepared?.mapping
    ? {
        ...shown.prepared,
        mapping: { ...shown.prepared.mapping, confirmed: true },
      }
    : shown.prepared,
});

const readList = (search_: string | null, query: URLSearchParams): Response => {
  const list = lists.get(Number(query.get("column")));

  if (list === undefined) {
    return refuse("access_refused");
  }

  const wanted = decodeURIComponent(search_ ?? "");
  const spellingAfter = Number(query.get("spellingAfter") ?? 0);
  const single = spellingAfter > 0;
  const limit = single ? 1 : PAGE;

  const left = list.values.filter(
    ({ row, source }) =>
      row > Number(query.get("afterRow")) && source.includes(wanted),
  );

  return Response.json({
    ...list,
    revision: view.revision,
    values: left.slice(0, limit).map((item) => ({
      ...item,
      spellings: single
        ? item.spellings.slice(spellingAfter, spellingAfter + 100)
        : item.spellings.slice(0, 100),
    })),
    nextAfterRow:
      !single && left.length > PAGE ? (left[PAGE - 1]?.row ?? null) : null,
  });
};

const usualAnswer = (address: string, body: string): Response => {
  if (address.startsWith("GET rows")) {
    return Response.json(pageOf([waitingRow(5), waitingRow(6)]));
  }

  if (address === "GET file") {
    return Response.json({ separator: ",", rows: [] });
  }

  if (address === "GET reversal") {
    return refuse("access_refused");
  }

  if (address.startsWith("GET")) {
    return Response.json(view);
  }

  const known = editSchema.partial().parse(JSON.parse(body));

  if (recorded.has(known.operationId ?? "")) {
    return Response.json({ importId: ID, revision: view.revision });
  }

  if (address === "PATCH values") {
    return saveValue(body);
  }

  if (address === "POST mode") {
    return saveMode(body);
  }

  if (address === "PATCH columns") {
    return saveColumns(body);
  }

  if (address === "POST decisions") {
    view = { ...view, revision: view.revision + 1 };

    return Response.json(decided({ revision: view.revision }));
  }

  if (address === "POST plan") {
    view = checked(view);

    return Response.json({ importId: ID, revision: view.revision });
  }

  return address === "POST confirm"
    ? Response.json({ importId: ID, revision: view.revision, started: true })
    : refuse("request_refused");
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  document.querySelector('[data-ui-sdk-announcer=""]')?.replaceChildren();
  view = READY;
  lists = LISTS;
  asked = [];
  once = new Map();
  always = new Map();
  recorded = new Set();
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const { pathname, searchParams } = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const place = /\/imports\/[^/]+\/?(.*)$/u.exec(pathname)?.[1] ?? "";
    const address = `${init?.method ?? "GET"} ${place}`.trim();
    const body = z.string().catch("").parse(init?.body);
    const wanted = new Headers(init?.headers).get("x-import-search");
    asked.push({ address, body });
    await Promise.resolve();

    const usual = () =>
      address === "GET values"
        ? readList(wanted, searchParams)
        : usualAnswer(address, body);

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
  vi.unstubAllGlobals();
});

const theyChanged = () => {
  view = { ...view, revision: view.revision + 1 };
};

const theyMatched = (row: number, optionId: string) => {
  saveValue(
    JSON.stringify({
      operationId: crypto.randomUUID(),
      expectedRevision: view.revision,
      column: 3,
      row,
      optionId,
    }),
  );
};

const tooLate: Reply = () => {
  theyChanged();

  return changedBy(TOO_LATE);
};

describe("#2565 the list of values", () => {
  it("keeps the focus while a page loads, and reads out the new page", async () => {
    await open(TO_MATCH);
    const second = slowly("GET values");
    await press("Next values");
    expect(focused()).toBe(button("Next values"));
    expect(button("Previous values")).not.toBeNull();
    const before = listsRead();
    await press("Next values");
    expect(listsRead()).toBe(before);

    await second();
    expect(shownFor("WK")).toBe("Choose an option");
    expect(focused()).toBe(button("Next values"));
    expect(isHeld("Next values")).toBe(true);
    await expect(heard()).resolves.toBe("1 value shown. Page 2.");

    const first = slowly("GET values");
    await press("Previous values");
    expect(focused()).toBe(button("Previous values"));

    await first();
    expect(shownFor("MTH")).toBe("Choose an option");
    expect(focused()).toBe(button("Previous values"));
    expect(isHeld("Previous values")).toBe(true);
    expect(isHeld("Next values")).toBe(false);
    await expect(heard()).resolves.toBe("3 values shown. Page 1.");
  });

  it("leads back when a page can't be loaded", async () => {
    await open(TO_MATCH);
    answerNext("GET values", lost);
    await press("Next values");
    expect(alertText()).toContain(NOT_LOADED);
    expect(focused()).toBe(button("Next values"));

    await press("Previous values");
    expect(alertText()).toBe("");
    expect(shownFor("MTH")).toBe("Choose an option");
    expect(focused()).toBe(button("Previous values"));
  });

  it("reads out what a search found", async () => {
    await open(TO_MATCH);
    await press("Next values");
    await expect(heard()).resolves.toBe("1 value shown. Page 2.");
    await search("Q");
    await expect(heard()).resolves.toBe("1 value shown.");
    await search("Nothing like this");
    await expect(heard()).resolves.toBe("No values match your search.");
  });

  it.each([
    { screenIs: "wide", isNarrow: false },
    { screenIs: "narrow", isNarrow: true },
  ])(
    "shows how else a value is written on a $screenIs screen, and tells it with the choice",
    async ({ isNarrow }) => {
      vi.stubGlobal("matchMedia", () =>
        Object.assign(new EventTarget(), { matches: isNarrow }),
      );
      vi.stubGlobal("innerWidth", isNarrow ? 390 : 1280);
      lists = new Map([
        ...LISTS,
        [
          3,
          {
            ...FREQUENCY,
            values: [
              {
                ...value(2, "1.5"),
                rows: 9,
                spellings: ["15", ".15", "1  5"],
                otherSpellings: 5,
              },
              {
                ...value(4, "A-"),
                rows: 2,
                spellings: ["A"],
                otherSpellings: 1,
              },
              value(5, "WK"),
            ],
          },
        ],
      ]);
      await open(TO_MATCH);
      expect(screen.queryAllByRole("table")).toHaveLength(isNarrow ? 0 : 2);
      expect(describedBy(box("1.5"))).toBe(
        "Also written as “15”, “.15”, “1  5”, and 2 more",
      );
      expect(describedBy(box("A-"))).toBe("Also written as “A”");
      expect(describedBy(box("WK"))).toBe("");

      const words = screen.getByText("“A”").parentElement;
      expect(words?.textContent).toBe("Also written as “A”");
      expect(words?.closest(".sr-only, [aria-hidden]")).toBeNull();

      theyChanged();
      await match("A-", "Monthly");
      expect(describedBy(box("A-"))).toContain("Also written as “A”");
      expect(describedBy(box("A-"))).toContain(NOT_YET);
    },
  );

  it("lets staff reveal and hide more spellings of a value", async () => {
    lists = new Map([
      ...LISTS,
      [
        3,
        {
          ...FREQUENCY,
          values: [
            {
              ...value(2, "1.5"),
              rows: 8,
              spellings: ["15", ".15", "1-5", "(15)", "1_5", "-15"],
              otherSpellings: 6,
            },
          ],
        },
      ],
    ]);
    await open(TO_MATCH);

    expect(describedBy(box("1.5"))).toBe(
      "Also written as “15”, “.15”, “1-5”, “(15)”, and “1_5”",
    );
    expect(screen.queryByText("“-15”")).toBeNull();

    const toggle = screen.getByRole("button", { name: "Show 1 more for 1.5" });
    toggle.focus();
    await press("Show 1 more for 1.5");
    expect(describedBy(box("1.5"))).toBe(
      "Also written as “15”, “.15”, “1-5”, “(15)”, “1_5”, and “-15”",
    );
    expect(screen.getByText("“-15”")).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show fewer for 1.5" }),
    );

    await match("1.5", "Monthly");
    expect(screen.getByText("“-15”")).not.toBeNull();

    await press("Show fewer for 1.5");
    expect(describedBy(box("1.5"))).toBe(
      "Also written as “15”, “.15”, “1-5”, “(15)”, and “1_5”",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show 1 more for 1.5" }),
    );
  });

  it("loads spellings beyond the first hundred from the server", async () => {
    const allSpellings = [
      ...Array.from(
        { length: 100 },
        (_value, index) => `15${"!".repeat(index + 1)}`,
      ),
      "15",
    ];

    lists = new Map([
      ...LISTS,
      [
        3,
        {
          ...FREQUENCY,
          values: [
            {
              ...value(2, "1.5"),
              rows: 102,
              spellings: allSpellings,
              otherSpellings: 101,
            },
          ],
        },
      ],
    ]);
    await open(TO_MATCH);

    expect(screen.queryByText("“15”")).toBeNull();
    await press("Show 95 more for 1.5");
    expect(describedBy(box("1.5"))).toContain("and 1 more");
    expect(screen.queryByText("“15”")).toBeNull();

    const loadButton = screen.getByRole("button", {
      name: "Show 1 more for 1.5",
    });

    loadButton.focus();
    await press("Show 1 more for 1.5");
    expect(describedBy(box("1.5"))).toContain("“15”");
    expect(describedBy(box("1.5"))).not.toContain("and 1 more");
    expect(screen.getByText("“15”")).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show fewer for 1.5" }),
    );

    await press("Show fewer for 1.5");
    expect(screen.queryByText("“15”")).toBeNull();
  });

  it("takes a choice after a cell was corrected", async () => {
    await open({ ...READY, prepared: CORRECTED });
    await goTo("Values");
    await match("MTH", "Monthly");
    expect(sentValues()).toEqual([[7, 2, "monthly"]]);
    expect(status()).toContain(SAVED);
    expect(shownFor("MTH")).toBe("Monthly");
  });
});

describe("#2566 a value choice that is not saved", () => {
  it("stays on Values with both ways out when a colleague was faster", async () => {
    await open(READY);
    await goTo("Values");
    theyChanged();
    await match("MTH", "Monthly");

    expect(heading()).toBe(VALUES);
    expect(alertText()).toContain(TOO_LATE);
    expect(alertText()).toContain(NOT_SAVED);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(describedBy(box("MTH"))).toContain(NOT_YET);
    expect(describedBy(box("QTR"))).not.toContain(NOT_YET);
    expect(isHeld(REVIEW)).toBe(true);

    await press(SAVE_MINE);
    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 2, "monthly"],
    ]);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(isHeld(CHECK)).toBe(false);
  });

  it("asks first when a colleague matched a value before the list was read again", async () => {
    await open(TO_MATCH);
    const read = slowly("GET values");
    answerNext("PATCH values", (usual) => {
      const response = usual();
      lists = new Map([
        ...lists,
        [
          3,
          {
            ...FREQUENCY,
            values: [
              matched(2, "MTH", "monthly"),
              matched(3, "QTR", "yearly"),
              value(4, "YR"),
            ],
          },
        ],
      ]);
      theyChanged();

      return response;
    });
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");

    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 3, "quarterly"],
    ]);
    expect(alertText()).toContain(TOO_LATE);

    await read();
    expect(shownFor("QTR")).toBe("Quarterly");
    expect(describedBy(box("QTR"))).toContain("Saved choice: Yearly.");

    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([9, 3, "quarterly"]);
    expect(status()).toContain(SAVED);
  });

  it("can be saved over a colleague's choice only when that one is shown", async () => {
    await open(TO_MATCH);
    theyMatched(2, "yearly");
    const newest = slowly("GET values");
    await match("MTH", "Quarterly");
    expect(alertText()).toContain(TOO_LATE);
    expect(isHeld(SAVE_MINE)).toBe(true);
    expect(isHeld(SHOW_SAVED)).toBe(false);

    await newest();
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");
    await press(SAVE_MINE);
    expect(sentValues()).toEqual([
      [7, 2, "quarterly"],
      [8, 2, "quarterly"],
    ]);
    expect(status()).toContain(SAVED);
  });

  it("shows the saved choice again when the person asks for it", async () => {
    await open(TO_MATCH);
    theyChanged();
    await match("MTH", "Monthly");
    await press(SHOW_SAVED);

    expect(shownFor("MTH")).toBe("Choose an option");
    expect(alertText()).toBe("");
    expect(document.activeElement).toBe(stepHeading());
    expect(isHeld(REVIEW)).toBe(false);
    expect(sentValues()).toHaveLength(1);
  });

  it("stays through a search, another page and a later choice", async () => {
    await open(TO_MATCH);
    theyChanged();
    await match("MTH", "Monthly");
    await search("Q");
    expect(alertText()).toContain(NOT_SAVED);
    expect(alertText()).toContain("MTH");
    expect(button(SAVE_MINE)).not.toBeNull();

    await match("QTR", "Quarterly");
    expect(alertText()).toContain("MTH");
    expect(alertText()).toContain("QTR");
    expect(sentValues()).toHaveLength(1);

    await search("");
    await press("Next values");
    expect(alertText()).toContain(NOT_SAVED);

    await press(SAVE_MINE);
    expect(sentValues().slice(1)).toEqual([
      [8, 2, "monthly"],
      [9, 3, "quarterly"],
    ]);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("holds Confirm on Review, and leads back to Values", async () => {
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    expect(alertText()).toContain(NO_ANSWER);

    await goTo("Review and import");
    expect(alertText()).toContain(VALUES_WAIT);
    expect(isHeld(CONFIRM)).toBe(true);
    expect(describedBy(button(CONFIRM))).toContain(VALUES_WAIT);

    await press(CONFIRM);
    expect(sent("POST confirm")).toEqual([]);

    await press(TO_VALUES);
    expect(heading()).toBe(VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toContain(NO_ANSWER);

    await goTo("Review and import");
    await press(SHOW_SAVED);
    expect(alertText()).toBe("");
    expect(isHeld(CONFIRM)).toBe(false);
    expect(asksToStay()).toBe(false);
  });

  it("holds no column choice, and Columns says that it waits", async () => {
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    await goTo("Columns");
    expect(alertText()).toContain(VALUES_WAIT);
    expect(button(SAVE_MINE)).toBeNull();

    await leaveOut("Orders");
    expect(sent("PATCH columns")).toMatchObject([{ expectedRevision: 7 }]);
    expect(sentValues()).toHaveLength(4);
    expect(status()).not.toContain(SAVED);
    expect(asksToStay()).toBe(true);
  });

  it("says why, and holds nothing, when its column takes no options any more", async () => {
    await open(TO_MATCH);
    answerNext("PATCH values", () => {
      view = {
        ...view,
        prepared: {
          ...PREPARED,
          fields: PREPARED.fields.filter(({ key }) => key !== "frequency"),
        },
      };

      return refuse("field_not_editable");
    });
    await match("MTH", "Monthly");

    expect(heading()).toBe(VALUES);
    expect(screen.queryByRole("combobox", { name: /Frequency/ })).toBeNull();
    expect(alertText()).toContain(OUTCOMES.field_not_editable.reason);
    expect(alertText()).not.toContain(NOT_SAVED);
    expect(isHeld(REVIEW)).toBe(false);
    expect(asksToStay()).toBe(false);

    await match("A", "Active", "Status");
    expect(alertText()).toBe("");
    expect(sentValues()).toHaveLength(2);
    expect(status()).toContain(SAVED);
  });
});

describe("#2566 a value choice that the person changes or takes up again", () => {
  it("sends another option for the same value without a second press", async () => {
    await open(TO_MATCH);
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    expect(alertText()).toContain(NO_ANSWER);

    await match("MTH", "Yearly");
    expect(sentValues().slice(4)).toEqual([[7, 2, "yearly"]]);
    expect(shownFor("MTH")).toBe("Yearly");
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("keeps the other values held when one of them is chosen again", async () => {
    await open(TO_MATCH);
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    await match("QTR", "Quarterly");
    await match("QTR", "Yearly");

    expect(sentValues()).toHaveLength(4);
    expect(describedBy(box("MTH"))).toContain(NOT_YET);
    expect(describedBy(box("QTR"))).toContain(NOT_YET);
    expect(alertText()).toContain("QTR: Yearly");

    await press(SAVE_MINE);
    expect(sentValues().slice(4)).toEqual([
      [7, 2, "monthly"],
      [8, 3, "yearly"],
    ]);
    expect(document.activeElement).toBe(stepHeading());
    expect(status()).toContain(SAVED);
  });

  it("asks for the value that waited when the lost one turns out to be saved", async () => {
    await open(TO_MATCH);
    answerNext(
      "PATCH values",
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
    );
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");
    await pass(4000);

    expect(alertText()).toContain("QTR: Quarterly");
    expect(alertText()).not.toContain("MTH");
    expect(shownFor("MTH")).toBe("Monthly");

    await press(SAVE_MINE);
    expect(sentValues().slice(4)).toEqual([[8, 3, "quarterly"]]);
    expect(status()).toContain(SAVED);
  });

  it("asks about a value that was set back while the first choice got no answer", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    answerNext(
      "PATCH values",
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
    );
    await match("MTH", "Yearly");
    await match("MTH", "Monthly");
    await goTo("Columns");
    await pass(4000);
    expect(alertText()).toContain(VALUES_WAIT);
    expect(asksToStay()).toBe(true);

    await press(TO_VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toContain(NOT_SAVED);
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");

    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([9, 2, "monthly"]);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(status()).toContain(SAVED);
  });

  it("asks about a value that was set back when a colleague was faster with the same one", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    const refused = slowly("PATCH values");
    await match("MTH", "Quarterly");
    await match("MTH", "Monthly");
    theyMatched(2, "yearly");
    await refused();

    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toContain(NOT_SAVED);
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");

    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([9, 2, "monthly"]);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(status()).toContain(SAVED);
  });

  it("asks about a value that was set back in a list that a colleague had changed", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    theyMatched(2, "yearly");
    const newest = slowly("GET values");
    await match("QTR", "Quarterly");
    await match("MTH", "Quarterly");
    await match("MTH", "Monthly");
    await newest();

    expect(alertText()).toContain("QTR: Quarterly");
    expect(alertText()).toContain("MTH: Monthly");
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");

    await press(SHOW_SAVED);
    expect(shownFor("MTH")).toBe("Yearly");
    expect(alertText()).toBe("");
  });

  it("asks about a value that was set back, although the others were saved while the list couldn't be read", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    theyMatched(2, "yearly");
    answerNext("GET values", lost);
    await match("QTR", "Quarterly");
    expect(alertText()).toContain(NOT_LOADED);
    await match("MTH", "Quarterly");
    await match("MTH", "Monthly");
    await press(SAVE_MINE);
    await pass();

    expect(sentValues()).toContainEqual([9, 3, "quarterly"]);
    expect(sentValues()).not.toContainEqual([10, 2, "monthly"]);
    expect(alertText()).toContain("MTH: Monthly");
    expect(alertText()).not.toContain("QTR");
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");
  });

  it("asks about a value although an older list showed the same choice as saved", async () => {
    await open(TO_MATCH);
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    theyMatched(2, "quarterly");
    await press("Next values");
    await press("Previous values");
    expect(describedBy(box("MTH"))).not.toContain("Yearly");
    theyMatched(2, "yearly");
    await match("MTH", "Quarterly");
    await pass(4000);

    expect(shownFor("MTH")).toBe("Quarterly");
    expect(alertText()).toContain("MTH: Quarterly");
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");
  });

  it("says nothing when a colleague matches a value after it was set back", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    const saved = slowly("PATCH values");
    await match("QTR", "Quarterly");
    await match("MTH", "Yearly");
    await match("MTH", "Monthly");
    await saved();
    expect(sentValues()).toHaveLength(2);
    expect(status()).toContain(SAVED);

    theyMatched(2, "yearly");
    await press("Next values");
    await press("Try again");
    await press("Previous values");
    expect(shownFor("MTH")).toBe("Yearly");
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
  });

  it("tells when a choice that got no answer doesn't fit any more", async () => {
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    await goTo("Columns");
    await leaveOut("Giving");

    expect(alertText()).toContain(NO_LONGER_FITS);
    expect(alertText()).not.toContain(VALUES_WAIT);
    expect(asksToStay()).toBe(false);

    await leaveOut("Orders");
    expect(alertText()).toBe("");
    expect(sentValues()).toHaveLength(4);
  });

  it("is kept when the cells of these rows were corrected meanwhile", async () => {
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    view = { ...view, revision: 8, prepared: CORRECTED };
    await goTo("Review and import");

    expect(alertText()).not.toContain(NO_LONGER_FITS);
    expect(alertText()).toContain(VALUES_WAIT);
    expect(isHeld(CONFIRM)).toBe(true);

    await press(TO_VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([8, 2, "monthly"]);
    expect(status()).toContain(SAVED);
  });

  it("tells it beside the news of a file that came before it was stopped", async () => {
    await openUploadScope();
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    await goTo("File");
    await press("Choose another file");
    always.set("POST file", () =>
      Response.json({
        importId: ID,
        revision: 7,
        uploadId: SOURCE,
        receivedBytes: 0,
        finished: false,
        nextPart: { address: PART, byteLength: 3 },
      }),
    );
    always.set("PUT", async () => await new Promise<Response>(() => {}));
    answerNext("DELETE file", () => {
      view = {
        ...view,
        revision: 8,
        plan: null,
        confirm: null,
        columnModes: [],
        prepared: {
          ...PREPARED,
          file: readFile({ id: SOURCE, name: "families.csv" }),
          mapping: null,
        },
      };

      return refuse("changed_elsewhere");
    });
    fireEvent.change(
      document.querySelector('input[type="file"]') ?? document.body,
      { target: { files: [new File(["a,b"], "families.csv")] } },
    );
    await pass();
    await press("Cancel");

    expect(alertText()).toContain(ARRIVED_BEFORE_CANCEL.happened);
    expect(alertText()).toContain(NO_LONGER_FITS);
    expect(asksToStay()).toBe(false);
  });
});

describe("#2566 values while they are saved", () => {
  it("lets the person go on with the next value, and sends each on the answer before", async () => {
    await open(TO_MATCH);
    const answer = slowly("PATCH values");
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");

    expect(shownFor("MTH")).toBe("Monthly");
    expect(shownFor("QTR")).toBe("Quarterly");
    expect(sentValues()).toEqual([[7, 2, "monthly"]]);
    expect(status()).toContain(SAVING);
    expect(isHeld(REVIEW)).toBe(true);
    expect(describedBy(button(REVIEW))).toContain(SAVING);

    await answer();
    await pass();
    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 3, "quarterly"],
    ]);
    expect(status()).toContain(SAVED);
    expect(document.activeElement).toBe(box("QTR"));

    await press(CHECK);
    expect(sent("POST plan")).toMatchObject([{ expectedRevision: 9 }]);
    expect(heading()).toBe(REVIEW);
  });

  it("sends the choices that waited when the page is left", async () => {
    await open(TO_MATCH);
    const answer = slowly("PATCH values");
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");
    cleanup();
    expect(asksToStay()).toBe(true);

    await answer();
    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 3, "quarterly"],
    ]);
    expect(asksToStay()).toBe(false);
  });

  it("keeps the list on screen when the reading after a save fails", async () => {
    await open(TO_MATCH);
    always.set("GET", () => Response.json({}, { status: 503 }));
    always.set("GET values", () => Response.json({}, { status: 503 }));
    await match("MTH", "Monthly");
    await pass(8000);
    expect(shownFor("MTH")).toBe("Monthly");

    await match("QTR", "Quarterly");
    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 3, "quarterly"],
    ]);

    always.clear();
    await press("Try again");
    expect(shownFor("MTH")).toBe("Monthly");
    expect(shownFor("QTR")).toBe("Quarterly");
    expect(alertText()).toBe("");
    expect(isHeld(CHECK)).toBe(false);
  });

  it("keeps the list, and says why it may be old, when only the list can't be read", async () => {
    await open(TO_MATCH);
    always.set("GET values", () => Response.json({}, { status: 503 }));
    await match("MTH", "Monthly");
    await pass();

    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toContain(NOT_LOADED);
    expect(status()).toContain(SAVED);
    expect(isHeld(CHECK)).toBe(false);

    always.clear();

    for (const again of screen.getAllByRole("button", { name: "Try again" })) {
      fireEvent.click(again);
    }

    await pass();
    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toBe("");
  });

  it("takes a list that is newer than the answer of a running save", async () => {
    await open(TO_MATCH);
    const read = slowly("GET values");
    await match("MTH", "Monthly");
    const answer = answersLate("PATCH values");
    await match("QTR", "Quarterly");
    await read();

    expect(alertText()).toBe("");
    expect(shownFor("MTH")).toBe("Monthly");
    expect(shownFor("QTR")).toBe("Quarterly");
    expect(status()).toContain(SAVING);

    await answer();
    await pass();
    expect(alertText()).toBe("");
    expect(shownFor("QTR")).toBe("Quarterly");
    expect(status()).toContain(SAVED);
    expect(sentValues()).toHaveLength(2);
  });

  it("takes a list that is newer than the page, and lets a choice wait for the page", async () => {
    await open(READY);
    theyChanged();
    const answer = slowly("GET");
    await goTo("Values");
    expect(alertText()).toBe("");

    await match("MTH", "Monthly");
    expect(sentValues()).toEqual([]);
    expect(status()).toContain(NOT_YET);

    await answer();
    await pass();
    expect(sentValues()).toEqual([[8, 2, "monthly"]]);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("saves a choice of what we do with a column first, then values, then columns", async () => {
    await open(READY);
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await goTo("Values");
    await match("A", "Active", "Status");
    await goTo("Columns");
    await leaveOut("Given name");
    await answer();
    await pass();
    await pass();

    expect(
      asked
        .filter(({ address }) => !address.startsWith("GET"))
        .map(({ address, body }) => [
          address,
          editSchema.parse(JSON.parse(body)).expectedRevision,
        ]),
    ).toEqual([
      ["POST mode", 7],
      ["POST mode", 8],
      ["PATCH values", 9],
      ["PATCH columns", 10],
    ]);
    expect(heading()).toBe(COLUMNS);
    expect(status()).toContain(SAVED);
  });

  it("knows a choice that was recorded although its answer was lost", async () => {
    await open(TO_MATCH);
    answerNext(
      "PATCH values",
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
    );
    await match("MTH", "Monthly");
    await pass(4000);

    expect(shownFor("MTH")).toBe("Monthly");
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
    expect(isHeld(CHECK)).toBe(false);
  });

  it("saves a choice that is taken back while it is being saved", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    const answer = slowly("PATCH values");
    await match("MTH", "Yearly");
    await match("MTH", "Monthly");
    await answer();
    await pass();

    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 2, "yearly"],
      [9, 2, "monthly"],
    ]);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(status()).toContain(SAVED);
  });
});

describe("#2566 a save that is repeated after a colleague's change", () => {
  const lostBefore =
    (theirChange: () => void): Reply =>
    (usual) => {
      usual();
      theirChange();

      return lost(usual);
    };

  it("isn't called saved when they matched the same value otherwise", async () => {
    await open(TO_MATCH);
    answerNext(
      "PATCH values",
      lostBefore(() => {
        theyMatched(2, "yearly");
      }),
    );
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");
    await pass(4000);

    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [7, 2, "monthly"],
    ]);
    expect(status()).not.toContain(SAVED);
    expect(alertText()).toContain(NOT_SAVED);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(describedBy(box("MTH"))).toContain("Saved choice: Yearly.");
    expect(shownFor("QTR")).toBe("Quarterly");

    await press(SAVE_MINE);
    await pass();
    expect(sentValues().slice(2)).toEqual([
      [9, 2, "monthly"],
      [10, 3, "quarterly"],
    ]);
    expect(new Set(sentOperations("PATCH values")).size).toBe(3);
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
  });

  it("is known when they matched another value", async () => {
    await open(TO_MATCH);
    answerNext(
      "PATCH values",
      lostBefore(() => {
        theyMatched(3, "yearly");
      }),
    );
    await match("MTH", "Monthly");
    await pass(4000);

    expect(shownFor("MTH")).toBe("Monthly");
    expect(shownFor("QTR")).toBe("Yearly");
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);

    await match("YR", "Yearly");
    expect(sentValues().at(-1)).toEqual([9, 4, "yearly"]);
    expect(status()).toContain(SAVED);
  });

  it("isn't called saved when they chose otherwise for the same column", async () => {
    await open(READY);
    answerNext(
      "POST mode",
      lostBefore(() => {
        view = withMode(view, 2, "replace");
      }),
    );
    await choose(ORDERS, "Ignore");
    await pass(4000);

    expect(sentModes()).toEqual([
      [7, 2, "ignore"],
      [7, 2, "ignore"],
    ]);
    expect(spoken()).not.toBe(MODE_SAVED);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).toContain("Saved choice: Replace.");
    expect(isChosen(ORDERS, "Ignore")).toBe(true);

    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([9, 2, "ignore"]);
    expect(view.columnModes?.[0]?.mode).toBe("ignore");
    expect(alertText()).toBe("");
  });

  it("is known when they chose for another column", async () => {
    await open(READY);
    answerNext(
      "POST mode",
      lostBefore(() => {
        view = withMode(view, 3, "ignore");
      }),
    );
    await choose(ORDERS, "Ignore");
    await pass(4000);

    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isChosen(GIVING, "Ignore")).toBe(true);
    expect(alertText()).toBe("");
    expect(isHeld(CHECK_AGAIN)).toBe(false);
    expect(asksToStay()).toBe(false);
  });
});

describe("#2566 a choice that is taken back while it is saved", () => {
  it("is sent again although the page is left meanwhile", async () => {
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    const answer = slowly("PATCH values");
    await match("MTH", "Yearly");
    await match("MTH", "Monthly");
    cleanup();
    expect(asksToStay()).toBe(true);
    await answer();

    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [8, 2, "yearly"],
      [9, 2, "monthly"],
    ]);
    expect(asksToStay()).toBe(false);
  });

  it("is sent again for a column too", async () => {
    await open(READY);
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await choose(ORDERS, "Fill empty only");
    cleanup();
    await answer();

    expect(sentModes()).toEqual([
      [7, 2, "ignore"],
      [8, 2, "fill_empty"],
    ]);
  });
});

describe("#2566 Values when it can't be opened", () => {
  it("waits for a check that is running, and is there again after it", async () => {
    await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    view = { ...checking(true), revision: 8, prepared: PREPARED };
    await goTo("Columns");

    expect(alertText()).toContain(VALUES_WAIT);
    expect(alertText()).toContain("Checking the rows…");
    expect(button(TO_VALUES)).toBeNull();
    expect(asksToStay()).toBe(true);

    view = { ...READY, revision: 9 };
    await pass(5000);
    expect(heading()).toBe(COLUMNS);
    expect(alertText()).not.toContain("Checking the rows…");

    await press(TO_VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([9, 2, "monthly"]);
    expect(status()).toContain(SAVED);
  });

  it("gives way to a step that exists while values are hidden, and says so", async () => {
    const { turn } = await open(READY);
    await goTo("Values");
    view = { ...view, hidden: true };
    await turn("visible");
    expect(heading()).toBe(REVIEW);
    expect(alertText()).toContain(VALUES_HIDDEN);

    view = { ...view, hidden: false };
    await turn("visible");
    expect(heading()).toBe(VALUES);
    expect(alertText()).toBe("");

    view = { ...view, hidden: true };
    await turn("visible");
    expect(alertText()).toContain(VALUES_HIDDEN);
    await goTo("Columns");
    expect(alertText()).toBe("");
  });

  it("asks nobody to match values once the import was confirmed", async () => {
    const { turn } = await open(READY);
    await goTo("Values");
    view = { ...view, hidden: true, confirmed: true };
    await turn("visible");

    expect(heading()).not.toBe(VALUES);
    expect(alertText()).not.toContain(VALUES_HIDDEN);
  });

  it("is there again after values were hidden for a while when a match was saved before", async () => {
    const { turn } = await open(TO_MATCH);
    await match("MTH", "Monthly");
    const shown = view;
    view = {
      ...shown,
      hidden: true,
      prepared: shown.prepared && {
        ...shown.prepared,
        hasValueChoices: undefined,
      },
    };
    await turn("visible");
    expect(heading()).toBe(COLUMNS);
    expect(alertText()).toContain(VALUES_HIDDEN);

    view = shown;
    await turn("visible");
    expect(heading()).toBe(VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
  });

  it("gives way to Review, with the reason, when the only column to match is refused", async () => {
    const onlyOne = {
      ...PREPARED,
      fields: PREPARED.fields.filter(({ key }) => key !== "status"),
    };

    await open({ ...TO_MATCH, prepared: onlyOne });
    answerNext("PATCH values", () => {
      view = {
        ...view,
        prepared: {
          ...onlyOne,
          fields: onlyOne.fields.filter(({ key }) => key !== "frequency"),
        },
      };

      return refuse("field_not_editable");
    });
    await match("MTH", "Monthly");

    expect(heading()).toBe(REVIEW);
    expect(alertText()).toContain(OUTCOMES.field_not_editable.reason);
    expect(alertText()).not.toContain(VALUES_HIDDEN);
    expect(asksToStay()).toBe(false);

    view = { ...view, prepared: onlyOne };
    await choose(ORDERS, "Ignore");
    expect(button(/^Values /)).not.toBeNull();
    expect(heading()).toBe(REVIEW);
  });

  it("sends no choice while values are hidden, and says how to save it", async () => {
    const { turn } = await open(READY);
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);
    view = { ...view, hidden: true };
    await turn("visible");

    expect(heading()).toBe(REVIEW);
    expect(alertText()).toContain(VALUES_WAIT);
    expect(alertText()).toContain("Switch Hide values off");
    expect(alertText()).not.toContain(VALUES_HIDDEN);
    expect(document.body.textContent).not.toContain("MTH");
    expect(button(TO_VALUES)).toBeNull();
    expect(isHeld(CONFIRM)).toBe(true);
    expect(sentValues()).toHaveLength(4);

    view = { ...view, hidden: false };
    await turn("visible");
    expect(heading()).toBe(VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([7, 2, "monthly"]);
    expect(status()).toContain(SAVED);
  });
});

describe("#2565 a column that this person may not see any more", () => {
  const NOT_ALLOWED = OUTCOMES.access_refused.reason;

  const FREQUENCY_LIST = "Values in Frequency";

  const without = (shown: ImportAnswer, hidden: number): ImportAnswer => ({
    ...shown,
    columnModes: shown.columnModes?.filter(
      ({ column: each }) => each !== hidden,
    ),
    prepared: shown.prepared && {
      ...shown.prepared,
      mapping: shown.prepared.mapping && {
        ...shown.prepared.mapping,
        columns: shown.prepared.mapping.columns.map((each) =>
          each.column === hidden
            ? {
                column: hidden,
                header: `Column ${hidden}`,
                empty: false,
                restriction: null,
                proposed: null,
                field: null,
                examples: [],
              }
            : each,
        ),
      },
    },
  });

  const isHidden = () => {
    view = without(view, 3);
    lists = new Map([...LISTS].filter(([number]) => number !== 3));
  };

  it("leaves the step when its values are asked for", async () => {
    await open(TO_MATCH);
    isHidden();
    await press("Next values");

    expect(heading()).toBe(VALUES);
    expect(alertText()).toBe("");
    expect(document.body.textContent).not.toContain("MTH");
    expect(screen.queryByRole("heading", { name: FREQUENCY_LIST })).toBeNull();
    expect(shownFor("A", "Status")).toBe("Choose an option");
  });

  it("shows none of its values when the import can't be read again", async () => {
    await open(TO_MATCH);
    isHidden();
    always.set("GET", lost);
    await press("Next values");
    expect(alertText()).not.toContain(NOT_LOADED);

    await pass(5000);
    expect(alertText()).toContain(NOT_LOADED);
    const again = slowly("GET values");
    await press("Previous values");
    expect(document.body.textContent).not.toContain("MTH");

    await again();
    expect(document.body.textContent).not.toContain("MTH");
  });

  it("leaves the step when a choice for it is refused, and says so", async () => {
    await open(TO_MATCH);
    isHidden();
    await match("MTH", "Monthly");

    expect(heading()).toBe(VALUES);
    expect(alertText()).toContain(NOT_ALLOWED);
    expect(alertText()).not.toContain(NOT_SAVED);
    expect(document.body.textContent).not.toContain("MTH");
    expect(document.activeElement).toBe(stepHeading());
    expect(asksToStay()).toBe(false);

    await match("A", "Active", "Status");
    expect(alertText()).toBe("");
    expect(shownFor("A", "Status")).toBe("Active");
    expect(status()).toContain(SAVED);
  });

  it("takes no choice for another column with it", async () => {
    await open(TO_MATCH);
    isHidden();
    const refused = slowly("PATCH values");
    await match("MTH", "Monthly");
    await match("A", "Active", "Status");
    await refused();

    expect(heading()).toBe(VALUES);
    expect(alertText()).toContain(NOT_ALLOWED);
    expect(alertText()).toContain("A: Active");
    expect(alertText()).not.toContain("MTH");
    expect(shownFor("A", "Status")).toBe("Active");

    await press(SAVE_MINE);
    expect(sentValues()).toHaveLength(2);
    expect(sentValues().at(-1)).toEqual([7, 2, "active"]);
    expect(status()).toContain(SAVED);
  });

  it("closes the step with its last column, and says so on Review", async () => {
    await open(without(TO_MATCH, 4));
    expect(heading()).toBe(VALUES);
    isHidden();
    await match("MTH", "Monthly");

    expect(heading()).toBe(REVIEW);
    expect(button(/^Values /)).toBeNull();
    expect(alertText()).toContain(NOT_ALLOWED);
    expect(document.activeElement).toBe(stepHeading());
    expect(asksToStay()).toBe(false);
  });

  it("leaves Review too, and takes no other choice with it", async () => {
    await open(READY);
    isHidden();
    const refused = slowly("POST mode");
    await choose(GIVING, "Ignore");
    await choose(ORDERS, "Ignore");
    await refused();

    expect(heading()).toBe(REVIEW);
    expect(screen.queryByRole("radiogroup", { name: GIVING })).toBeNull();
    expect(alertText()).toContain(NOT_ALLOWED);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).not.toContain("Giving");

    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([7, 2, "ignore"]);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(alertText()).toBe("");
  });

  it("keeps the choice when only Hide values was switched on in another tab", async () => {
    await open(TO_MATCH);
    view = { ...view, hidden: true };
    await match("MTH", "Monthly");

    expect(heading()).toBe(REVIEW);
    expect(document.body.textContent).not.toContain("MTH");
    expect(alertText()).toContain(VALUES_WAIT);
    expect(asksToStay()).toBe(true);

    view = { ...view, hidden: false };
    await goTo("Columns");
    await press(TO_VALUES);
    expect(shownFor("MTH")).toBe("Monthly");
    await press(SAVE_MINE);
    expect(sentValues().at(-1)).toEqual([7, 2, "monthly"]);
    expect(status()).toContain(SAVED);
  });

  it("says so when the person may not prepare the import any more", async () => {
    await open(TO_MATCH);
    lists = new Map();
    view = { ...view, prepared: null, columnModes: [] };
    await match("MTH", "Monthly");

    expect(heading()).toBe(REVIEW);
    expect(alertText().trim()).toBe(
      `${PAGE_WORDS.maybeLost}${PAGE_WORDS.askPreparer}${PAGE_WORDS.goOn}`,
    );
    expect(document.body.textContent).not.toContain("MTH");
    expect(asksToStay()).toBe(false);
  });

  it("keeps nothing when the import itself is closed to this person", async () => {
    await open(TO_MATCH);
    lists = new Map();
    always.set("GET", () => refuse("access_refused"));
    await match("MTH", "Monthly");

    expect(alertText()).toContain(NOT_ALLOWED);
    expect(document.body.textContent).not.toContain("MTH");
    expect(hasUnsavedWork()).toBe(false);
    expect(asksToStay()).toBe(false);

    always.clear();
    lists = LISTS;
    await press("Try again");
    expect(shownFor("MTH")).toBe("Choose an option");
    expect(alertText()).toBe("");
  });

  it.each(["import_not_found", "sign_in_needed"] as const)(
    "shows nothing any more once a choice is refused with %s",
    async (code) => {
      await open(TO_MATCH);
      always.set("GET", lost);
      answerNext("PATCH values", () => refuse(code));
      await match("MTH", "Monthly");

      expect(document.body.textContent).not.toContain("MTH");

      await pass(5000);
      expect(alertText()).toContain("We couldn't load this import.");
      expect(document.body.textContent).not.toContain("MTH");
    },
  );
});

describe("#2566 what we do with a column while it is saved", () => {
  it("goes on with the next one when another step is opened", async () => {
    await open(READY);
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await goTo("Columns");
    await answer();
    await pass();

    expect(heading()).toBe(COLUMNS);
    expect(sentModes()).toEqual([
      [7, 2, "ignore"],
      [8, 3, "ignore"],
    ]);

    await goTo("Review and import");
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isChosen(GIVING, "Ignore")).toBe(true);
    expect(alertText()).toBe("");
  });

  it("goes on with the next one when the page is left", async () => {
    await open(READY);
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    expect(asksToStay()).toBe(true);
    cleanup();
    await answer();

    expect(sentModes()).toEqual([
      [7, 2, "ignore"],
      [8, 3, "ignore"],
    ]);
  });

  it("speaks of it only on this page", async () => {
    const { turn } = await open(READY);
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await turn("hidden");
    await answer();
    await pass();
    expect(sentModes()).toHaveLength(1);
    expect(spoken()).not.toBe(MODE_SAVED);

    await turn("visible");
    await choose(GIVING, "Ignore");
    await pass();
    expect(sentModes()).toHaveLength(2);
    expect(spoken()).toBe(MODE_SAVED);
  });

  it("stays on Review with a value to match and a row to fix", async () => {
    await open(TO_MATCH);
    await goTo("Review and import");
    const answer = slowly("POST mode");
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await answer();
    await pass();

    expect(heading()).toBe(REVIEW);
    expect(sentModes()).toHaveLength(2);
    expect(isChosen(GIVING, "Ignore")).toBe(true);
    expect(document.activeElement).toBe(radio(GIVING, "Ignore"));
  });

  it("stays on Review after a decision about a row", async () => {
    await open(TO_MATCH);
    await goTo("Review and import");
    fireEvent.click(screen.getByRole("link", { name: /^Needs your decision/ }));
    await pass();
    fireEvent.click(
      screen.getAllByRole("button", { name: "Leave out" })[0] ?? document.body,
    );
    await pass();

    expect(sent("POST decisions")).toHaveLength(1);
    expect(heading()).toBe(REVIEW);
    expect(screen.getByRole("heading", { name: "Row 6" })).toBeDefined();
  });

  it("keeps a choice that got no answer, with both ways out", async () => {
    await open(READY);
    neverAnswers("POST mode");
    await choose(ORDERS, "Ignore");
    await pass(4000);

    expect(alertText()).toContain(NO_ANSWER);
    expect(alertText()).toContain(NOT_SAVED);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).toContain("Saved choice: Fill empty only.");
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isHeld(CONFIRM)).toBe(true);
    expect(asksToStay()).toBe(true);

    await goTo("Columns");
    expect(button(TO_REVIEW)).not.toBeNull();

    await press(TO_REVIEW);
    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([7, 2, "ignore"]);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isHeld(CHECK_AGAIN)).toBe(false);
    expect(alertText()).toBe("");
  });

  it("stays known as saved when its answer was lost and the plan goes later", async () => {
    await open(READY);
    answerNext(
      "POST mode",
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
    );
    await choose(ORDERS, "Ignore");
    await pass(4000);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(alertText()).toBe("");

    await goTo("Values");
    await match("MTH", "Monthly");
    expect(view.plan).toBeNull();
    expect(alertText()).toBe("");
    expect(status()).toContain(SAVED);
    expect(asksToStay()).toBe(false);

    view = {
      ...view,
      revision: view.revision + 1,
      prepared: view.prepared && {
        ...view.prepared,
        mapping: view.prepared.mapping && {
          ...view.prepared.mapping,
          headerRow: 2,
        },
      },
    };
    await goTo("Columns");
    await pass();
    expect(heading()).toBe(COLUMNS);
    expect(alertText()).toBe("");
  });

  it("stays known as saved when a colleague made the same choice and the plan goes later", async () => {
    await open(READY);
    answerNext("POST mode", () => {
      view = withMode(view, 2, "ignore");

      return changedBy(TOO_LATE);
    });
    await choose(ORDERS, "Ignore");
    expect(alertText()).toBe("");

    await goTo("Values");
    await match("MTH", "Monthly");
    expect(view.plan).toBeNull();
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
  });

  it("is still asked about when it was set back and a colleague chose otherwise", async () => {
    await open(READY);
    answerNext("POST mode", tooLate);
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await choose(GIVING, "Fill empty only");
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).not.toContain("Giving:");

    view = withMode(view, 3, "ignore");
    await press(SAVE_MINE);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).toContain("Giving: Fill empty only");
    expect(alertText()).toContain("Saved choice: Ignore.");

    await press(SAVE_MINE);
    await pass();
    expect(sentModes().slice(2)).toEqual([
      [9, 2, "ignore"],
      [10, 3, "fill_empty"],
    ]);
    expect(alertText()).toBe("");
  });

  it("opens Confirm again when the person takes the saved choice", async () => {
    await open(READY);
    neverAnswers("POST mode");
    await choose(ORDERS, "Ignore");
    await pass(4000);
    await press(SHOW_SAVED);

    expect(isChosen(ORDERS, "Fill empty only")).toBe(true);
    expect(isHeld(CONFIRM)).toBe(false);
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
  });

  it("keeps every choice that waited when the first one is refused, and names them", async () => {
    await open(READY);
    const answer = slowly("POST mode", tooLate);
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await goTo("Columns");
    await answer();
    await pass();

    expect(heading()).toBe(COLUMNS);
    expect(sentModes()).toHaveLength(1);
    expect(alertText()).toContain(REVIEW_WAITS);
    expect(asksToStay()).toBe(true);

    await press(TO_REVIEW);
    expect(alertText()).toContain(TOO_LATE);
    expect(alertText()).toContain(NOT_SAVED);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).toContain("Giving: Ignore");
    expect(isChosen(ORDERS, "Fill empty only")).toBe(true);
    expect(isChosen(GIVING, "Fill empty only")).toBe(true);
    expect(isHeld(CONFIRM)).toBe(true);
    expect(describedBy(button(CONFIRM))).toContain(REVIEW_WAITS);

    const again = slowly("POST mode");
    await press(SAVE_MINE);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isChosen(GIVING, "Ignore")).toBe(true);

    await again();
    await pass();
    expect(sentModes().slice(1)).toEqual([
      [8, 2, "ignore"],
      [9, 3, "ignore"],
    ]);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isChosen(GIVING, "Ignore")).toBe(true);
    expect(alertText()).toBe("");
  });

  it("holds no choice of another step after a refusal", async () => {
    await open(READY);
    answerNext("POST mode", tooLate);
    await choose(ORDERS, "Ignore");
    await goTo("Columns");
    await leaveOut("Given name");

    expect(sent("PATCH columns")).toMatchObject([{ expectedRevision: 8 }]);
    expect(sentModes()).toHaveLength(1);
    expect(alertText()).toContain(REVIEW_WAITS);
  });

  it("is sent at once when the person chooses it again after a refusal", async () => {
    await open(READY);
    answerNext("POST mode", tooLate);
    await choose(ORDERS, "Ignore");
    expect(isChosen(ORDERS, "Fill empty only")).toBe(true);
    expect(alertText()).toContain("Orders: Ignore");

    await choose(ORDERS, "Ignore");
    expect(sentModes()).toEqual([
      [7, 2, "ignore"],
      [8, 2, "ignore"],
    ]);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(alertText()).toBe("");
  });

  it("goes back to the saved choices when the person takes them after a refusal", async () => {
    await open(READY);
    const answer = slowly("POST mode", tooLate);
    await choose(ORDERS, "Ignore");
    await choose(GIVING, "Ignore");
    await answer();
    await pass();
    await press(SHOW_SAVED);

    expect(alertText()).toBe("");
    expect(isHeld(CONFIRM)).toBe(false);
    expect(asksToStay()).toBe(false);
    expect(sentModes()).toHaveLength(1);
  });

  it("says once why a choice can't be saved, and keeps the one that waited", async () => {
    await open({
      ...READY,
      columnModes: MODES.map((each) => ({ ...each, modes: [...COLUMN_MODES] })),
    });

    const answer = slowly("POST mode", () => {
      view = { ...view, columnModes: MODES };

      return refuse("replace_not_held");
    });

    await choose(ORDERS, "Replace");
    await choose(GIVING, "Ignore");
    await answer();
    await pass();

    expect(screen.getAllByText(OUTCOMES.replace_not_held.reason)).toHaveLength(
      1,
    );
    expect(alertText()).toContain("Giving: Ignore");
    expect(alertText()).not.toContain("Orders: Replace");
    expect(isHeld(CONFIRM)).toBe(true);

    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([7, 3, "ignore"]);
    expect(alertText()).toBe("");
  });

  it("holds the next check until the choices are saved, and says why", async () => {
    await open(READY);
    await choose(ORDERS, "Ignore");
    const answer = slowly("POST mode");
    await choose(GIVING, "Ignore");

    expect(isHeld(CHECK_AGAIN)).toBe(true);
    expect(describedBy(button(CHECK_AGAIN))).toContain(SAVING);
    await press(CHECK_AGAIN);
    expect(sent("POST plan")).toEqual([]);

    await answer();
    await pass();
    await press(CHECK_AGAIN);
    expect(sent("POST plan")).toMatchObject([{ expectedRevision: 9 }]);
    expect(isHeld(CONFIRM)).toBe(false);
  });

  it("is sent although a check or Confirm was refused before", async () => {
    await open(READY);
    answerNext("POST confirm", () => {
      theyChanged();

      return changedBy(TOO_LATE);
    });
    await press(CONFIRM);
    expect(alertText()).toContain(TOO_LATE);

    await choose(ORDERS, "Ignore");
    expect(sentModes()).toEqual([[8, 2, "ignore"]]);
    expect(alertText()).toBe("");

    answerNext("POST plan", () => {
      theyChanged();

      return changedBy(TOO_LATE);
    });
    await press(CHECK_AGAIN);
    await choose(GIVING, "Ignore");
    expect(sentModes().slice(1)).toEqual([[10, 3, "ignore"]]);

    await goTo("Values");
    await match("A", "Active", "Status");
    expect(sentValues()).toEqual([[11, 2, "active"]]);
    expect(alertText()).toBe("");
  });

  it("waits until a decision about a row is counted", async () => {
    await open(TO_MATCH);
    await goTo("Review and import");
    fireEvent.click(screen.getByRole("link", { name: /^Needs your decision/ }));
    await pass();
    const answer = slowly("POST decisions");
    fireEvent.click(
      screen.getAllByRole("button", { name: "Leave out" })[0] ?? document.body,
    );
    await pass();
    await choose(ORDERS, "Ignore");
    expect(sentModes()).toEqual([]);

    await answer();
    await pass();
    expect(sentModes()).toEqual([[8, 2, "ignore"]]);
    expect(heading()).toBe(REVIEW);
  });

  it("keeps Review on screen, and Confirm held, when the reading after a save fails", async () => {
    await open(READY);
    always.set("GET", () => Response.json({}, { status: 503 }));
    await choose(ORDERS, "Ignore");
    await pass(8000);

    expect(heading()).toBe(REVIEW);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isHeld(CONFIRM)).toBe(true);
    expect(describedBy(button(CONFIRM))).toContain("Your change is saved.");

    always.clear();
    await press("Try again");
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isHeld(CHECK_AGAIN)).toBe(false);
  });

  it("is not sent while values are hidden, and can be given up there", async () => {
    const { turn } = await open(READY);
    neverAnswers("POST mode");
    await choose(ORDERS, "Ignore");
    await pass(4000);
    view = { ...view, hidden: true, columnModes: HIDDEN_MODES };
    await turn("visible");

    expect(alertText()).toContain(REVIEW_WAITS);
    expect(alertText()).toContain("Switch Hide values off");
    expect(button(SAVE_MINE)).toBeNull();
    expect(isHeld(CONFIRM)).toBe(true);
    expect(sentModes()).toHaveLength(4);

    await press(SHOW_SAVED);
    expect(alertText()).toBe("");
    expect(isHeld(CONFIRM)).toBe(false);
    expect(asksToStay()).toBe(false);
  });

  it("asks first when a colleague chose for the same column meanwhile", async () => {
    await open(READY);
    neverAnswers("POST mode");
    await choose(ORDERS, "Ignore");
    await pass(4000);
    view = withMode(view, 2, "replace");
    await press(SAVE_MINE);

    expect(sentModes()).toHaveLength(4);
    expect(alertText()).toContain(CHANGED_MEANWHILE);
    expect(alertText()).toContain(NOT_SAVED);
    expect(alertText()).toContain("Orders: Ignore");
    expect(alertText()).toContain("Saved choice: Replace.");
    expect(isChosen(ORDERS, "Ignore")).toBe(true);

    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([8, 2, "ignore"]);
  });

  it("asks about a choice that was set back while the first one got no answer", async () => {
    await open(READY);
    answerNext(
      "POST mode",
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
      lostAfterwards,
    );
    await choose(ORDERS, "Ignore");
    await choose(ORDERS, "Fill empty only");
    await pass(4000);

    expect(isChosen(ORDERS, "Fill empty only")).toBe(true);
    expect(alertText()).toContain("Orders: Fill empty only");
    expect(alertText()).toContain("Saved choice: Ignore.");
    expect(isHeld(CHECK_AGAIN)).toBe(true);

    await press(SAVE_MINE);
    expect(sentModes().at(-1)).toEqual([8, 2, "fill_empty"]);
    expect(isChosen(ORDERS, "Fill empty only")).toBe(true);
    expect(alertText()).toBe("");
    expect(isHeld(CHECK_AGAIN)).toBe(false);
  });
});

describe("#2575 the step that is open while the import changes", () => {
  it("is still Columns when a new check was asked for just before", async () => {
    await open(TO_MATCH);
    await goTo("Review and import");
    await choose(ORDERS, "Ignore");
    const answer = slowly("POST plan");
    await press(CHECK_AGAIN);
    await goTo("Columns");
    await answer();
    await pass();

    expect(sent("POST plan")).toHaveLength(1);
    expect(heading()).toBe(COLUMNS);
  });

  it("is still Review when the row of names that was checked is used again", async () => {
    await open({
      ...TO_MATCH,
      readingChanged: true,
      cannotConfirm: {
        happened: "The row of names was changed.",
        nextStep: "",
      },
      prepared: { ...PREPARED, picked: { headerRow: 2, separator: "," } },
    });
    await goTo("Review and import");
    always.set("PATCH header-row", () => {
      view = { ...TO_MATCH, revision: 8 };

      return Response.json({ importId: ID, revision: 8 });
    });
    await press("Go back to what was checked");

    expect(sent("PATCH header-row")).toHaveLength(1);
    expect(alertText()).toBe("");
    expect(heading()).toBe(REVIEW);
  });

  it.each<[string, Partial<ImportAnswer>]>([
    ["with rows to fix", {}],
    [
      "before the next check",
      {
        plan: null,
        columnModes: [],
        prepared: { ...PREPARED, hasValueChoices: true },
      },
    ],
  ])(
    "is still Values %s when a colleague matched the rest",
    async (_, before) => {
      await open({ ...TO_MATCH, ...before });
      expect(heading()).toBe(VALUES);
      view = { ...READY, revision: 8 };
      await press("Next values");
      await press("Try again");
      expect(heading()).toBe(VALUES);
      expect(shownFor("WK")).toBe("Choose an option");

      await goTo("Review and import");
      expect(heading()).toBe(REVIEW);
    },
  );

  it("is still Review when a colleague's new check finds rows to fix", async () => {
    await open(READY);
    answerNext("POST mode", () => {
      view = {
        ...TO_MATCH,
        revision: 8,
        plan: TO_MATCH.plan && { ...TO_MATCH.plan, revision: 3 },
      };

      return changedBy(TOO_LATE);
    });
    await choose(ORDERS, "Ignore");
    expect(heading()).toBe(REVIEW);
    expect(alertText()).toContain("Orders: Ignore");

    await press(SAVE_MINE);
    expect(sent("POST mode").at(-1)).toMatchObject({
      expectedRevision: 8,
      planRevision: 3,
      column: 2,
      mode: "ignore",
    });
    expect(alertText()).toBe("");
    expect(heading()).toBe(REVIEW);
  });

  it("is Values after a new check that finds rows to fix", async () => {
    await open(TO_MATCH);
    await goTo("Review and import");
    await choose(ORDERS, "Ignore");
    answerNext("POST plan", () => {
      view = {
        ...TO_MATCH,
        revision: view.revision + 1,
        plan: TO_MATCH.plan && { ...TO_MATCH.plan, revision: 3 },
      };

      return Response.json({ importId: ID, revision: view.revision });
    });
    await press(CHECK_AGAIN);

    expect(heading()).toBe(VALUES);
  });
});

describe("#2566 a name for the source of a file without IDs", () => {
  const NAMED: ImportAnswer = {
    ...READY,
    prepared: {
      ...PREPARED,
      sources: { known: [], chosen: null, fields: [] },
    },
  };

  const BY_SOURCE = "Remember matches by source";
  const nameField = () => screen.getByLabelText<HTMLInputElement>(NAME);

  const details = () =>
    screen.getByText(BY_SOURCE).closest<HTMLDetailsElement>("details");

  const saveSource = (body: string): Response => {
    const { source, expectedRevision } = sourceSchema.parse(JSON.parse(body));

    if (expectedRevision !== view.revision || view.prepared === null) {
      return changedBy(TOO_LATE);
    }

    view = {
      ...view,
      revision: view.revision + 1,
      plan: null,
      confirm: null,
      columnModes: [],
      prepared: {
        ...view.prepared,
        sources: {
          known: [{ id: SOURCE, label: source.name }],
          chosen: SOURCE,
          fields: [],
        },
      },
    };

    return Response.json({ importId: ID, revision: view.revision });
  };

  const name = async (given: string) => {
    fireEvent.change(nameField(), { target: { value: given } });
    await pass();
    fireEvent.blur(nameField());
    await pass();
  };

  const openSource = async () => {
    await open(NAMED);
    await goTo("Columns");
    fireEvent.click(screen.getByText(BY_SOURCE));
    await pass();
  };

  it("is saved like every other choice", async () => {
    always.set("PATCH columns", saveLast(saveSource));
    await openSource();
    await name("Old Donor List");

    expect(sent("PATCH columns")).toMatchObject([
      { expectedRevision: 7, columns: [], source: { name: "Old Donor List" } },
    ]);
    expect(status()).toContain(SAVED);
    expect(asksToStay()).toBe(false);
  });

  it("holds Confirm when it got no answer, and is still there to save", async () => {
    await openSource();
    neverAnswers("PATCH columns");
    await name("Old Donor List");
    await pass(4000);
    expect(alertText()).toContain(NO_ANSWER);

    await goTo("Review and import");
    expect(isHeld(CONFIRM)).toBe(true);
    expect(alertText()).toContain("Columns step");

    await press("Go to the Columns step");
    expect(details()?.open).toBe(true);
    expect(nameField().value).toBe("Old Donor List");

    always.set("PATCH columns", saveLast(saveSource));
    await press(SAVE_MINE);
    expect(sent("PATCH columns")).toHaveLength(5);
    expect(alertText()).toBe("");
    expect(details()?.open).toBe(true);
  });
});

describe("#2565 the matches that are remembered for a source", () => {
  const ACCEPT = "Confirm remembered matches";
  const REMEMBERED = "00000000-0000-4000-8000-0000000000d1";
  const LATEST = "Something here changed after you opened this page.";

  const confirmSchema = editSchema.extend({
    remembered: z.object({ id: z.guid(), version: z.number() }).optional(),
    columns: z.array(z.object({ field: z.string().nullable() })),
  });

  const offers = (
    shown: ImportAnswer,
    version: number,
    keys: readonly (string | null)[],
  ): ImportAnswer => ({
    ...shown,
    prepared: shown.prepared && {
      ...shown.prepared,
      sources: {
        known: [{ id: SOURCE, label: "Old Donor List" }],
        chosen: SOURCE,
        fields: [],
      },
      mapping: shown.prepared.mapping && {
        ...shown.prepared.mapping,
        confirmed: false,
        offer: { id: REMEMBERED, version },
        columns: shown.prepared.mapping.columns.map((each, index) => {
          const proposed = keys[index] ?? null;

          return {
            ...each,
            proposed,
            proposedAs: proposed === null ? undefined : "remembered",
          };
        }),
      },
    },
  });

  const NOT_MATCHED: ImportAnswer = {
    ...READY,
    plan: null,
    confirm: null,
    columnModes: [],
    prepared: {
      ...PREPARED,
      mapping: PREPARED.mapping && {
        ...PREPARED.mapping,
        columns: PREPARED.mapping.columns.map((each) => ({
          ...each,
          field: null,
        })),
      },
    },
  };

  const ALL = ["first_name", "notes", "frequency", "status"];
  const ALL_BUT_ORDERS = ["first_name", null, "frequency", "status"];

  const confirmColumns = (body: string): Response => {
    const { expectedRevision, remembered } = confirmSchema.parse(
      JSON.parse(body),
    );

    const offer = view.prepared?.mapping?.offer;

    if (
      expectedRevision === view.revision &&
      remembered !== undefined &&
      remembered.version !== offer?.version
    ) {
      return refuse("changed_elsewhere");
    }

    const response = saveColumns(body);
    const { prepared } = view;

    view = {
      ...view,
      prepared: prepared?.mapping
        ? {
            ...prepared,
            mapping: {
              ...prepared.mapping,
              confirmed: response.ok,
              offer: response.ok ? undefined : offer,
            },
          }
        : prepared,
    };

    return response;
  };

  const sentMatches = () =>
    sent("POST columns").map((body) => {
      const { columns, remembered } = confirmSchema.parse(body);

      return [remembered?.version, columns.map(({ field: key }) => key)];
    });

  beforeEach(() => {
    always.set("POST columns", saveLast(confirmColumns));
  });

  it("sends them with their version, and checks the rows", async () => {
    await open(offers(NOT_MATCHED, 1, ALL));
    await press(ACCEPT);
    expect(sentMatches()).toStrictEqual([[1, ALL]]);
    expect(sent("POST plan")).toHaveLength(1);
    expect(heading()).toBe(REVIEW);
  });

  it("asks what is still open, and sends them with the answer", async () => {
    await open(offers(NOT_MATCHED, 1, ALL_BUT_ORDERS));
    await press(ACCEPT);
    expect(sentMatches()).toStrictEqual([]);
    expect(
      screen
        .getByRole("group", { name: "Orders" })
        .contains(document.activeElement),
    ).toBe(true);

    await leaveOut("Orders");
    await press(CHECK);
    expect(sentMatches()).toStrictEqual([[1, ALL_BUT_ORDERS]]);
    expect(heading()).toBe(REVIEW);
  });

  it("can be confirmed again in the version that is shown after a refusal", async () => {
    await open(offers(NOT_MATCHED, 1, ALL));
    view = offers(NOT_MATCHED, 2, ["first_name", "notes", "status", null]);
    const refused = slowly("POST columns", saveLast(confirmColumns));
    await press(ACCEPT);
    expect(isHeld(ACCEPT)).toBe(true);
    expect(document.activeElement).toBe(button(ACCEPT));
    expect(button(ACCEPT)?.hasAttribute("disabled")).toBe(false);

    await refused();
    expect(heading()).toBe(COLUMNS);
    expect(alertText()).toContain(LATEST);
    expect(isHeld(ACCEPT)).toBe(false);
    expect(document.activeElement).toBe(button(ACCEPT));

    await press(ACCEPT);
    await leaveOut("Step");
    await press(CHECK);
    expect(sentMatches()).toStrictEqual([
      [1, ALL],
      [2, ["first_name", "notes", "status", null]],
    ]);
    expect(alertText()).toBe("");
    expect(heading()).toBe(REVIEW);
  });

  it("are never sent again in a version that was refused", async () => {
    await open(offers(NOT_MATCHED, 1, ALL_BUT_ORDERS));
    await press(ACCEPT);
    await leaveOut("Orders");
    view = offers(view, 2, ALL_BUT_ORDERS);
    await press(CHECK);
    expect(sentMatches()).toStrictEqual([[1, ALL_BUT_ORDERS]]);
    expect(alertText()).toContain(LATEST);
    expect(button(ACCEPT)).not.toBeNull();

    await press(CHECK);
    expect(sentMatches()).toStrictEqual([
      [1, ALL_BUT_ORDERS],
      [undefined, ALL_BUT_ORDERS],
    ]);
    expect(alertText()).toBe("");
    expect(heading()).toBe(REVIEW);
  });

  it("stay confirmed while we don't know whether they were saved", async () => {
    await open(offers(NOT_MATCHED, 1, ALL_BUT_ORDERS));
    await press(ACCEPT);
    await leaveOut("Orders");
    neverAnswers("POST columns");
    await press(CHECK);
    await pass(5000);
    expect(alertText()).toContain(NO_ANSWER);

    await press(CHECK);
    expect(new Set(sentMatches().map(([version]) => version))).toStrictEqual(
      new Set([1]),
    );
    expect(
      new Set(
        sent("POST columns").map((body) => editSchema.parse(body).operationId),
      ).size,
    ).toBe(1);
    expect(heading()).toBe(REVIEW);
  });
});

describe("#2566 discarding a draft", () => {
  it("is held on every step while a finished choice is not saved", async () => {
    await open({ ...READY, mayDiscard: true });
    await goTo("Values");
    neverAnswers("PATCH values");
    await match("MTH", "Monthly");
    await pass(4000);

    for (const step of ["Columns", "Review and import", "Values"] as const) {
      await goTo(step);
      expect(isHeld("Discard draft")).toBe(true);
    }

    await press(SHOW_SAVED);
    expect(isHeld("Discard draft")).toBe(false);
  });

  it("by a colleague ends every question about choices that weren't saved", async () => {
    await open(READY);
    answerNext("POST mode", () => {
      view = {
        ...view,
        revision: view.revision + 1,
        status: { code: "discarded", label: "Discarded" },
        prepared: null,
        plan: null,
        columnModes: [],
        discard: {
          state: "manual",
          when: "July 31, 2026 at 12:00 PM UTC",
          relative: null,
          rows: 5,
        },
      };

      return changedBy("Maria discarded this draft at 10:42.");
    });
    await choose(ORDERS, "Ignore");
    await pass();

    expect(
      screen.getByRole("heading", { name: "Draft discarded" }),
    ).toBeDefined();
    expect(alertText()).toBe("");
    expect(asksToStay()).toBe(false);
    expect(hasUnsavedWork()).toBe(false);
  });

  describe("with its question open", () => {
    const question = () =>
      screen.queryByRole("alertdialog", { name: "Discard this draft?" });

    beforeEach(async () => {
      await open({ ...checking(true), prepared: PREPARED, mayDiscard: true });
      await press("Discard draft");
    });

    it("starts on keeping the draft, without a warning", () => {
      expect(document.activeElement).toBe(button("Keep draft"));
      expect(question()?.textContent).not.toContain(DRAFT_CHANGED);
    });

    it("stays over a change, says so, and sends the newest version", async () => {
      view = { ...READY, revision: 8, mayDiscard: true };
      await pass(5000);
      expect(question()?.textContent).toContain(DRAFT_CHANGED);
      expect(document.activeElement).toBe(button("Keep draft"));

      await press("Discard draft");
      expect(sent("POST discard")).toMatchObject([{ expectedRevision: 8 }]);
    });

    it("keeps the focus when the page behind it opens another step", async () => {
      view = { ...TO_MATCH, revision: 8, mayDiscard: true };
      await pass(5000);
      expect(question()?.textContent).toContain(DRAFT_CHANGED);
      expect(document.activeElement).toBe(button("Keep draft"));

      await press("Keep draft");
      expect(heading()).toBe(VALUES);
      expect(document.activeElement).toBe(button("Discard draft"));
    });

    it("asks without a warning again after the draft was kept", async () => {
      view = { ...READY, revision: 8, mayDiscard: true };
      await pass(5000);
      await press("Keep draft");
      expect(question()).toBeNull();
      expect(document.activeElement).toBe(button("Discard draft"));

      await press("Discard draft");
      expect(question()?.textContent).not.toContain(DRAFT_CHANGED);
      expect(sent("POST discard")).toEqual([]);
    });

    it("stays when the import can't be read", async () => {
      always.set("GET", lost);
      await pass(20_000);
      expect(question()).not.toBeNull();
      expect(document.activeElement).toBe(button("Keep draft"));

      await press("Keep draft");
      expect(question()).toBeNull();
      expect(document.activeElement).toBe(stepHeading());
    });

    it("says when the draft can't be discarded any more", async () => {
      view = { ...READY, revision: 8, confirmed: true, mayDiscard: false };
      await pass(5000);
      expect(question()?.textContent).toContain(NOT_ANY_MORE);
      expect(button("Discard draft")).toBeNull();
      expect(document.activeElement).toBe(button("Keep draft"));

      await press("Keep draft");
      expect(question()).toBeNull();
      expect(button("Discard draft")).toBeNull();
      expect(document.activeElement).toBe(stepHeading());
      expect(sent("POST discard")).toEqual([]);
    });

    const discardUnanswered = async (meanwhile: ImportAnswer) => {
      const answer = slowly("POST discard", lost);
      answerNext("POST discard", lost, lost, lost);
      await press("Discard draft");
      view = meanwhile;
      await pass(5000);
      expect(alertText()).toBe("");
      await answer();
      await pass(8000);
      expect(sent("POST discard")).toHaveLength(4);
    };

    it("says that no answer came, also when a colleague changed the draft meanwhile", async () => {
      await discardUnanswered({ ...READY, revision: 8, mayDiscard: true });

      expect(alertText()).toContain(NO_ANSWER);
      expect(isHeld("Discard draft")).toBe(false);
    });

    it("leaves it at the status when a colleague started the import meanwhile", async () => {
      await discardUnanswered({
        ...READY,
        revision: 8,
        confirmed: true,
        mayDiscard: false,
      });

      expect(alertText()).toBe("");
      expect(button("Discard draft")).toBeNull();
    });

    it("gives the focus back when discarding is refused", async () => {
      answerNext(
        "POST discard",
        saveLast(() => changedBy(TOO_LATE)),
      );
      await press("Discard draft");
      expect(alertText()).toContain(TOO_LATE);
      expect(question()).toBeNull();
      expect(document.activeElement).toBe(button("Discard draft"));
    });
  });
});

describe("#2566 a session that ends with a value or a column choice", () => {
  const BEFORE_SAVED = "You were signed out before we saved this.";

  const signOut = () => {
    for (const address of ["GET", "GET values", "PATCH values", "POST mode"]) {
      always.set(address, () => refuse("sign_in_needed"));
    }
  };

  const comeBack = async () => {
    always.clear();
    await press("Try again");
  };

  it("brings a value choice back to the same person", async () => {
    await openUploadScope();
    await open(TO_MATCH);
    signOut();
    await match("MTH", "Monthly");
    expect(document.body.textContent).not.toContain("MTH");
    expect(hasUnsavedWork()).toBe(true);
    expect(asksToStay()).toBe(true);

    await comeBack();
    expect(heading()).toBe(VALUES);
    expect(alertText()).toContain(BEFORE_SAVED);
    expect(shownFor("MTH")).toBe("Monthly");
    expect(sentValues()).toHaveLength(1);

    await press(SAVE_MINE);
    expect(sentValues()).toEqual([
      [7, 2, "monthly"],
      [7, 2, "monthly"],
    ]);
    expect(status()).toContain(SAVED);
    expect(asksToStay()).toBe(false);
  });

  it("brings a column choice back to the same person", async () => {
    await openUploadScope();
    await open(READY);
    signOut();
    await choose(ORDERS, "Ignore");
    await comeBack();

    expect(alertText()).toContain(BEFORE_SAVED);
    expect(isChosen(ORDERS, "Ignore")).toBe(true);
    expect(isHeld(CONFIRM)).toBe(true);
    await press(SAVE_MINE);
    expect(sentModes()).toHaveLength(2);
    expect(alertText()).toBe("");
  });

  const ON_THEIR_WAY = [
    {
      what: "a value",
      address: "PATCH values",
      shown: TO_MATCH,
      make: async () => {
        await match("MTH", "Monthly");
      },
    },
    {
      what: "a column",
      address: "POST mode",
      shown: READY,
      make: async () => {
        await choose(ORDERS, "Ignore");
      },
    },
  ].flatMap((choice) =>
    (["before", "after"] as const).flatMap((when) =>
      (
        ["alone", "beside an earlier one", "before another one"] as const
      ).flatMap((beside) => [
        {
          ...choice,
          when,
          beside,
          how: "is",
          reply: () => Response.json({ importId: ID, revision: 8 }),
        },
        {
          ...choice,
          when,
          beside,
          how: "isn't",
          reply: () => refuse("changed_elsewhere"),
        },
      ]),
    ),
  );

  const readOtherwise = (shown: ImportAnswer): ImportAnswer => ({
    ...shown,
    revision: 9,
    prepared: {
      ...PREPARED,
      mapping: PREPARED.mapping && { ...PREPARED.mapping, headerRow: 2 },
    },
  });

  const toldAbove = () =>
    [PAGE_WORDS.maybeLost, NO_LONGER_FITS].filter((text) =>
      alertText().includes(text),
    );

  it.each(ON_THEIR_WAY)(
    "says above whether a choice about $what that $how saved may be lost when it was made $beside, the file was read again and its answer comes $when the sign-in",
    async ({ address, shown, make, when, beside, how, reply }) => {
      await openUploadScope();
      const { readsAgain } = await open(shown);
      const finish = slowly(address, reply);
      await make();
      expect(sent(address)).toHaveLength(1);
      await goTo("Columns");

      if (beside === "beside an earlier one") {
        await leaveOut("Given name");
      }

      await readsAgain(readOtherwise(shown));

      if (beside === "before another one") {
        await leaveOut("Given name");
      }

      expect(toldAbove()).toEqual([]);
      signOut();
      await readsAgain(view);

      const signIn = async () => {
        await comeBack();
        await pass(1000);
      };

      const [first, second] =
        when === "before"
          ? ([finish, signIn] as const)
          : ([signIn, finish] as const);

      await first();
      const seen = when === "after" ? toldAbove() : [];
      await second();

      expect(seen).toEqual([]);
      expect(toldAbove()).toEqual(how === "is" ? [] : [PAGE_WORDS.maybeLost]);
      expect(asksToStay()).toBe(beside !== "alone");
      expect(sent(address)).toHaveLength(1);
    },
  );

  it.each(
    ON_THEIR_WAY.filter(
      ({ when, beside }) =>
        when === "before" && beside !== "before another one",
    ),
  )(
    "says once whether a choice about $what that $how saved may be lost when it was made $beside and the file was read again",
    async ({ address, shown, make, beside, how, reply }) => {
      const { readsAgain } = await open(shown);
      const finish = slowly(address, reply);
      await make();

      if (beside !== "alone") {
        await goTo("Columns");
        await leaveOut("Given name");
      }

      await readsAgain(readOtherwise(shown));
      expect(toldAbove()).toEqual([]);
      await finish();

      expect(toldAbove()).toEqual(how === "is" ? [] : [NO_LONGER_FITS]);
      expect(asksToStay()).toBe(beside !== "alone");
    },
  );

  it("says it once when the person opened a list of rows before the answer", async () => {
    const { readsAgain } = await open(READY);
    const finish = slowly("POST mode", () => refuse("changed_elsewhere"));
    await choose(ORDERS, "Ignore");
    await readsAgain(readOtherwise(READY));
    fireEvent.click(screen.getByRole("link", { name: /^New/ }));
    await pass();
    await finish();

    expect(toldAbove()).toEqual([NO_LONGER_FITS]);
  });

  it("says at its column only that a choice isn't saved when a value was saved before the session ended", async () => {
    await openUploadScope();
    await open(TO_MATCH);
    await match("MTH", "Monthly");
    await goTo("Columns");
    const finish = slowly("PATCH columns", () => refuse("sign_in_needed"));
    await leaveOut("Given name");
    signOut();
    await goTo("File");
    await finish();
    await comeBack();
    await pass(1000);

    expect(toldAbove()).toEqual([]);
    expect(alertText()).toContain(
      "Your choices on the Columns step aren't saved yet.",
    );
  });

  it("shows and sends nothing of it when another person signs in", async () => {
    await openUploadScope();
    await open(TO_MATCH);
    const answer = slowly("PATCH values");
    await match("MTH", "Monthly");
    await match("QTR", "Quarterly");
    signOut();
    await goTo("Columns");
    expect(hasUnsavedWork()).toBe(true);

    always.clear();
    jsdom.cookieJar.setCookieSync(
      "asym-session=session-of-another-person; path=/",
      document.URL,
    );
    await press("Try again");
    await answer();
    await pass(10_000);

    expect(sentValues()).toEqual([[7, 2, "monthly"]]);
    expect(document.body.textContent).not.toContain("MTH");
    expect(hasUnsavedWork()).toBe(false);
    expect(asksToStay()).toBe(false);
  });
});
