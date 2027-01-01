import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Activity, Profiler } from "react";
import { vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import { QueryClientProvider } from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  ConfirmedAnswer,
  DecidedAnswer,
  HeldRowsAnswer,
  ImportAnswer,
  OutcomesAnswer,
  RefusalAnswer,
  RowsAnswer,
  SavedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import {
  GROUP_WORDS,
  REASON_WORDS,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
  ReversalItemsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/reversal-answers";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { REVIEW_GROUPS } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { runDetached } from "../../../../packages/database/detached";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

import { readFile } from "./file-fixture";

export const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";

export type Row = RowsAnswer["rows"][number];

export const CHOICES = {
  add_as_new: { choice: "add_as_new", label: "Add as a new person" },
  use_match: { choice: "use_match", label: "Use the person in Asym" },
  leave_out: { choice: "leave_out", label: "Leave out" },
} as const;

const FIELDS = [
  {
    key: "email",
    label: "Email",
    required: false,
    address: false,
    kind: "email",
    blankTokens: ["N/A"],
  },
];

export type Prepared = NonNullable<ImportAnswer["prepared"]>;

export const PREPARED: Prepared = {
  file: readFile(),
  fields: FIELDS,
  picked: null,
  lockedFields: [],
  mapping: {
    headerRow: 1,
    separator: ",",
    sheet: null,
    confirmed: true,
    columns: [
      {
        column: 1,
        header: "Email",
        empty: false,
        proposed: "email",
        examples: [],
        field: "email",
      },
    ],
  },
};

const SURNAME_FIELD = {
  key: "last_name",
  label: "Last name",
  required: false,
  address: false,
  kind: "text" as const,
  blankTokens: [],
};

export const SURNAMES = {
  ...PREPARED,
  fields: [SURNAME_FIELD],
  mapping: {
    sheet: null,
    fileId: "source-one",
    version: 2,
    headerRow: 1,
    separator: "," as const,
    confirmed: true,
    columns: [
      {
        column: 2,
        header: "Last name",
        examples: [],
        empty: false,
        proposed: "last_name",
        field: "last_name",
      },
    ],
  },
};

export const groupsOf = (
  counts: Partial<Record<ReviewGroup, number>>,
): ImportAnswer["groups"] =>
  REVIEW_GROUPS.map((group) => ({
    group,
    label: GROUP_WORDS[group],
    rows: counts[group] ?? 0,
  }));

export const NO_OUTCOMES: ImportAnswer["outcomes"] = {
  written: 0,
  notWritten: 0,
  filledIn: 0,
  notFilledIn: 0,
  kept: 0,
  allKept: 0,
};

export const importWith = (
  counts: Partial<Record<ReviewGroup, number>>,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  id: ID,
  hidden: false,
  startedBy: "Grace Field",
  history: [],
  rebuilt: null,
  followOnly: false,
  name: "People import",
  kind: "People import",
  status: { code: "ready_to_review", label: "Ready to review" },
  revision: 7,
  confirmed: false,
  check: null,
  groups: groupsOf(counts),
  plan: {
    revision: 2,
    rows: Object.values(counts).reduce((sum, rows) => sum + rows, 0),
    new: counts.new ?? 0,
    updates: 0,
    needsFixing: counts.needs_fixing ?? 0,
  },
  outcomes: NO_OUTCOMES,
  whatChanged: null,
  confirm: null,
  confirmUnchecked: false,
  leftOut: [],
  notWritten: [],
  cannotConfirm: null,
  confirmNote: null,
  accessEnds: null,
  end: null,
  notice: null,
  prepared: PREPARED,
  ...changes,
});

export const checking = (working: boolean): ImportAnswer =>
  importWith(
    {},
    {
      status: { code: "checking_file", label: "Checking file" },
      groups: [],
      plan: null,
      check: {
        state: "running",
        startedAt: "2027-01-01T08:00:00.000Z",
        working,
      },
    },
  );

export const plainRow = (
  row: number,
  group: ReviewGroup,
  changes: Partial<Row> = {},
): Row => ({
  row,
  group,
  cells: [{ column: 1, label: "Email", value: `row${row}@example.org` }],
  problems: [],
  reason: null,
  match: null,
  changes: null,
  decision: null,
  choices: null,
  notPossible: null,
  ...changes,
});

export const waitingRow = (row: number, changes: Partial<Row> = {}): Row =>
  plainRow(row, "needs_decision", {
    reason: { code: "email_in_use", ...REASON_WORDS.email_in_use },
    match: { record: `Person ${row}`, how: null },
    choices: Object.values(CHOICES),
    notPossible: [],
    ...changes,
  });

export const surnameRow = (row: number, value: string | null): Row =>
  plainRow(row, "needs_fixing", {
    repairs: [{ column: 2, code: "missing_value", label: "Last name", value }],
    problems: [
      {
        label: "Last name",
        happened: "The surname is missing.",
        nextStep: "Enter the person's last name.",
      },
    ],
  });

export const pageOf = (
  rows: readonly Row[],
  changes: Partial<RowsAnswer> = {},
): RowsAnswer => ({
  hidden: false,
  rows: [...rows],
  nextAfterRow: null,
  notOpen: null,
  reasons: null,
  ...changes,
});

type Body =
  | ConfirmedAnswer
  | DecidedAnswer
  | HeldRowsAnswer
  | ImportAnswer
  | OutcomesAnswer
  | PreparedReversalAnswer
  | RefusalAnswer
  | ChangedReversalAnswer
  | ReversalAnswer
  | ReversalItemsAnswer
  | RowsAnswer
  | (SavedAnswer & { refused?: number[] });

export const answer = (body: Body, status = 200) =>
  Response.json(body, { status });

export const refuse = (
  code: OutcomeCode,
  present?: RefusalAnswer["present"],
) => {
  const { reason, nextStep, status } = OUTCOMES[code];

  return answer(
    {
      error: reason,
      code,
      nextStep,
      present,
    },
    status,
  );
};

const sentSchema = z.record(z.string(), z.json());

export interface Asked {
  readonly address: string;
  readonly query: Readonly<Record<string, string>>;
  readonly search: string | null;
  readonly sent: z.output<typeof sentSchema>;
}

type Reply = (asked: Asked) => Response | Promise<Response>;

export function reviewServer() {
  const replies = new Map<string, Reply>();
  const asked: Asked[] = [];
  const spoken: string[] = [];
  const addresses: string[] = [];

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      input instanceof Request ? input.url : input,
      "https://core.example.test",
    );

    const body = z.string().safeParse(init?.body);

    const step = url.pathname.includes("/upload/sign/")
      ? "part"
      : (url.pathname.split(ID).at(-1)?.slice(1) ?? "");

    const request: Asked = {
      address: `${init?.method ?? "GET"} ${step}`.trim(),
      query: Object.fromEntries(url.searchParams),
      search: new Headers(init?.headers).get("x-import-search"),
      sent: body.success ? sentSchema.parse(JSON.parse(body.data)) : {},
    };

    asked.push(request);

    const reply = replies.get(request.address);

    return reply === undefined
      ? refuse("request_refused")
      : await reply(request);
  });

  document.querySelector('[aria-live="polite"]')?.replaceChildren();

  const messages: string[] = [];

  const observer = new MutationObserver((changes) => {
    for (const { target, addedNodes } of changes) {
      const text = target.textContent;

      if (
        addedNodes.length > 0 &&
        text &&
        target instanceof Element &&
        target.matches('[aria-live="polite"]')
      ) {
        messages.push(text);
      }
    }

    const text = document.querySelector('[aria-live="polite"]')?.textContent;

    if (text && text !== spoken.at(-1)) {
      spoken.push(text);
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });

  return {
    asked,
    spoken,
    messages,
    addresses,
    observer,
    on: (address: string, reply: Reply) => {
      replies.set(address, reply);
    },
    shows: (view: ImportAnswer) => {
      replies.set("GET", () => answer(view));
    },
    askedFor: (address: string) =>
      asked.filter((request) => request.address === address),
  };
}

export type ReviewServer = ReturnType<typeof reviewServer>;

export const pass = async (ms = 100) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

export const mountReview = async (
  server: ReviewServer,
  search = "",
  hidden = false,
  onCommit?: () => void,
) => {
  const client = getQueryClient();

  const contentOf = (isHidden: boolean) => (
    <NuqsTestingAdapter
      searchParams={search}
      hasMemory
      onUrlUpdate={({ queryString }) => {
        server.addresses.push(queryString);
      }}
    >
      <QueryClientProvider client={client}>
        <Profiler id="review" onRender={() => onCommit?.()}>
          <ImportSteps importId={ID} hidden={isHidden} />
        </Profiler>
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );

  const content = contentOf(hidden);
  const { rerender } = render(<Activity>{content}</Activity>);
  await pass();

  return {
    hide: async (isHidden: boolean) => {
      rerender(<Activity>{contentOf(isHidden)}</Activity>);
      await pass();
    },
    turn: async (mode: "hidden" | "visible") => {
      rerender(<Activity mode={mode}>{content}</Activity>);
      await pass();
    },
  };
};

export const openReview = async (...given: Parameters<typeof mountReview>) => {
  getQueryClient().clear();

  return await mountReview(...given);
};

export const startReadingAgain = () => {
  runDetached(
    getQueryClient().invalidateQueries({
      queryKey: ["data-tools", "import", ID],
    }),
  );
};

export const readAgain = async () => {
  startReadingAgain();
  await pass();
};

export const press = async (element: HTMLElement) => {
  element.focus();
  fireEvent.click(element);
  await pass();
};

export const correctSurname = async (from: string, to: string) => {
  fireEvent.keyDown(screen.getByRole("gridcell", { name: from }), {
    key: "Enter",
  });
  const edit = screen.getByRole("textbox", { name: /^Last name, row/ });
  fireEvent.change(edit, { target: { value: to } });
  fireEvent.keyDown(edit, { key: "Enter" });
  await pass();
};

type Json = z.output<ReturnType<typeof z.json>>;

const tellsText = (value: Json | (() => string)): value is () => string =>
  typeof value === "function" && value.length === 0;

const asRead = (_key: string, value: Json | (() => string)): Json =>
  tellsText(value) ? value() : value;

export const namesOfChanges = (client = getQueryClient()) =>
  JSON.stringify(
    client
      .getMutationCache()
      .getAll()
      .map(({ state }) => [state.status, state.variables]),
    asRead,
  );

export const rowNamed = (row: number): HTMLElement => {
  const item = screen
    .getByRole("heading", { name: `Row ${row}` })
    .closest("li");

  if (item === null) {
    throw new Error(`Row ${row} is not in a list.`);
  }

  return item;
};

export const SEARCH = "Search these rows";

export const link = (name: RegExp | string) =>
  screen.getByRole("link", { name });

export const button = (name: RegExp | string) =>
  screen.getByRole("button", { name });

export const choiceIn = (row: number, name: string) =>
  within(rowNamed(row)).getByRole("button", { name });

export const saved = (revision = 8) => ({ importId: ID, revision });

export const decided = (changes = {}) => ({
  ...saved(),
  decided: 1,
  others: 0,
  notPossible: 0,
  ...changes,
});

export const REASONS = [
  {
    code: "email_in_use",
    ...REASON_WORDS.email_in_use,
    rows: 240,
    choices: [
      { ...CHOICES.add_as_new, rows: 240 },
      { ...CHOICES.use_match, rows: 0 },
      { ...CHOICES.leave_out, rows: 240 },
    ],
  },
  {
    code: "shared_mailbox",
    ...REASON_WORDS.shared_mailbox,
    rows: 3,
    choices: [{ ...CHOICES.leave_out, rows: 3 }],
  },
];

export function waiting(server: ReviewServer, ...first: Row[]) {
  let rows = first;

  server.shows(importWith({ needs_decision: rows.length, new: 2 }));
  server.on("GET rows", () => answer(pageOf(rows, { reasons: REASONS })));
  server.on("POST decisions", ({ sent }) => {
    rows = rows.filter(({ row }) => row !== sent.row);
    server.shows(
      importWith({ needs_decision: rows.length, new: 2 }, { revision: 8 }),
    );

    return answer(decided());
  });
}
