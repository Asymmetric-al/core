import { act, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { z } from "zod";

import { ImportSteps } from "../../../../apps/admin/features/data-tools/import-page/import-steps";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { NuqsTestingAdapter } from "../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type {
  DecidedAnswer,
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
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { REVIEW_GROUPS } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";

export const ID = "7b1f7f0e-5a55-4f0a-9d0e-0c8b6c1f2a11";

export type Row = RowsAnswer["rows"][number];

export const CHOICES = {
  add_as_new: { choice: "add_as_new", label: "Add as a new person" },
  use_match: { choice: "use_match", label: "Use the person in Asym" },
  leave_out: { choice: "leave_out", label: "Leave out" },
} as const;

const FIELDS = [{ key: "email", label: "Email", required: false }];

export type Prepared = NonNullable<ImportAnswer["prepared"]>;

export const PREPARED: Prepared = {
  file: { name: "people.csv" },
  fields: FIELDS,
  mapping: {
    headerRow: 1,
    separator: ",",
    confirmed: true,
    columns: [
      {
        column: 1,
        header: "Email",
        empty: false,
        proposed: "email",
        field: "email",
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

export const importWith = (
  counts: Partial<Record<ReviewGroup, number>>,
  changes: Partial<ImportAnswer> = {},
): ImportAnswer => ({
  id: ID,
  hidden: false,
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
    needsFixing: counts.needs_fixing ?? 0,
  },
  outcomes: { written: 0, notWritten: 0 },
  confirm: null,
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
  | DecidedAnswer
  | ImportAnswer
  | OutcomesAnswer
  | RefusalAnswer
  | RowsAnswer
  | SavedAnswer;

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
    const step = url.pathname.split(ID).at(-1)?.slice(1) ?? "";

    const request: Asked = {
      address: `${init?.method ?? "GET"} ${step}`.trim(),
      query: Object.fromEntries(url.searchParams),
      sent: body.success ? sentSchema.parse(JSON.parse(body.data)) : {},
    };

    asked.push(request);

    const reply = replies.get(request.address);

    return reply === undefined
      ? refuse("request_refused")
      : await reply(request);
  });

  document.querySelector('[aria-live="polite"]')?.replaceChildren();

  const observer = new MutationObserver(() => {
    const text = document.querySelector('[aria-live="polite"]')?.textContent;

    if (text && text !== spoken.at(-1)) {
      spoken.push(text);
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });

  return {
    asked,
    spoken,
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

export const openReview = async (
  server: ReviewServer,
  search = "",
  hidden = false,
) => {
  render(
    <NuqsTestingAdapter
      searchParams={search}
      hasMemory
      onUrlUpdate={({ queryString }) => {
        server.addresses.push(queryString);
      }}
    >
      <QueryClientProvider client={new QueryClient()}>
        <ImportSteps importId={ID} hidden={hidden} />
      </QueryClientProvider>
    </NuqsTestingAdapter>,
  );
  await pass();
};

export const press = async (element: HTMLElement) => {
  element.focus();
  fireEvent.click(element);
  await pass();
};

export const rowNamed = (row: number): HTMLElement => {
  const item = screen
    .getByRole("heading", { name: `Row ${row}` })
    .closest("li");

  if (item === null) {
    throw new Error(`Row ${row} is not in a list.`);
  }

  return item;
};
