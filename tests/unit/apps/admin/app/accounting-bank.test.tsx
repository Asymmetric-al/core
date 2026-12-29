// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

import { BankActivity } from "../../../../../apps/admin/app/(app)/accounting/bank";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  BANK_CHANGED,
  BANK_REFUSED,
} from "../../../../../packages/api/src/admin/accounting/bank-answer";
import type {
  BankCheckAnswer,
  BankColumnsAnswer,
  BankComparison,
  BankEvidence,
  BankObservation,
  BankStatement,
} from "../../../../../packages/api/src/admin/accounting/bank-answer";

const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";
const ACCOUNT = "b0000000-0000-4000-8000-000000000001";
const SAVINGS = "b0000000-0000-4000-8000-000000000002";
const FILE = "f0000000-0000-4000-8000-000000000001";
const NEW_FILE = "f0000000-0000-4000-8000-000000000002";
const MARCH = "c0000000-0000-4000-8000-000000000001";
const IMPORTED = "c0000000-0000-4000-8000-000000000002";
const ROW = "d0000000-0000-4000-8000-000000000001";
const SEEN = "d0000000-0000-4000-8000-000000000002";
const BANK = "/api/admin/accounting/bank";
const UPLOAD = "https://files.example.test/upload/one";
const NOT_SCANNED = "Files are type checked, not scanned for viruses.";

const CLOSED =
  "Files can’t be added yet. Asym can’t scan files for viruses yet, so this stays closed until it can.";

const statement: BankStatement = {
  statementId: MARCH,
  bankAccountId: ACCOUNT,
  fileId: FILE,
  firstDate: "2026-03-01",
  lastDate: "2026-03-31",
  rowCount: 4,
  newCount: 3,
  changedCount: 0,
  alreadyCount: 1,
  leftOutCount: 1,
  leftOutRanges: [[7, 7]],
  importedAt: "2026-04-02T10:00:00Z",
  importedByName: "Cy Finance",
  standing: "live",
  withdrawalReason: null,
};

const fromBank: BankObservation = {
  observationId: ROW,
  bankAccountId: ACCOUNT,
  sourceLane: "statement_import",
  standing: "current",
  bookingStatus: "pending",
  canConfirmMatch: false,
  bankDate: "2026-03-30",
  direction: "money_in",
  amountMinor: 120_050,
  currency: "usd",
  description: "DEPOSIT 0330",
  explanation: null,
  withdrawalReason: null,
  statementId: MARCH,
  rowNumber: 3,
  recordedAt: "2026-04-02T10:00:00Z",
  recordedByName: "Cy Finance",
};

const byHand: BankObservation = {
  ...fromBank,
  observationId: SEEN,
  sourceLane: "staff_confirmed",
  bookingStatus: "posted",
  canConfirmMatch: true,
  bankDate: "2026-03-02",
  direction: "money_out",
  amountMinor: 5000,
  description: null,
  explanation: "Seen in the bank’s own list.",
  statementId: null,
  rowNumber: null,
};

const account = {
  bankAccountId: ACCOUNT,
  label: "Operating",
  last4: "4821",
  currency: "usd",
};

const usualEvidence: BankEvidence = {
  legalEntityId: ENTITY,
  today: "2026-04-10",
  accounts: [account],
  statements: [statement],
  observations: [fromBank, byHand],
  hasMore: false,
  filesCanBeAdded: true,
};

const columns = {
  state: "read",
  file: {
    layout: { separator: ",", headerRow: 1 },
    rowCount: 2,
    columns: [
      { column: 1, name: "Date", examples: ["04/01/2026"], words: null },
      { column: 2, name: "Text", examples: ["DEPOSIT"], words: null },
      { column: 3, name: "Amount", examples: ["50.00"], words: null },
    ],
    firstRows: [
      { row: 1, cells: ["Date", "Text", "Amount"] },
      { row: 2, cells: ["04/01/2026", "DEPOSIT", "50.00"] },
      { row: 3, cells: ["04/02/2026", "RENT", "-12.00"] },
    ],
  },
} satisfies BankColumnsAnswer;

const reading = {
  layout: { separator: ",", headerRow: 1 },
  dateColumn: 1,
  dateOrder: "mdy",
  decimalMark: ".",
  amount: { kind: "signed", column: 3, moneyOut: "minus" },
  status: { kind: "all_posted" },
  descriptionColumn: null,
  referenceColumn: null,
  accountColumn: null,
  currencyColumn: null,
};

const comparison: BankComparison = {
  comparisonSha256: "a".repeat(64),
  firstDate: "2026-04-01",
  lastDate: "2026-04-02",
  newCount: 2,
  alreadyCount: 0,
  changedCount: 0,
  letGoCount: 0,
  changedRows: [],
  edgeCount: 0,
  edgeRows: [],
  alreadyRanges: [],
  overlaps: [],
};

const looked = {
  state: "ready",
  readBack: {
    rowCount: 2,
    pendingCount: 0,
    moneyInCount: 1,
    moneyInMinor: "5000",
    moneyOutCount: 1,
    moneyOutMinor: "1200",
    leftOutCount: 0,
    leftOutRanges: [],
    firstRows: [
      {
        row: 2,
        bankDate: "2026-04-01",
        direction: "money_in",
        amountMinor: 5000,
        bookingStatus: "posted",
        description: "DEPOSIT",
      },
      {
        row: 3,
        bankDate: "2026-04-02",
        direction: "money_out",
        amountMinor: 1200,
        bookingStatus: "posted",
        description: "RENT",
      },
    ],
  },
  comparison,
} satisfies BankCheckAnswer;

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (evidence: Partial<BankEvidence> = {}) =>
  json({ state: "found", evidence: { ...usualEvidence, ...evidence } });

const refused = (code: string, error: string, status = 422) =>
  json({ code, error }, { status, headers: { "x-asym-route-refusal": "1" } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const usedForSomethingElse = refused(
  "semantic_conflict",
  "This request was already used for something else.",
  409,
);

const ALREADY_SAVED =
  "An earlier try had saved it, so nothing was added now. If the bank moved the money twice, confirm it once more.";

const imported = json({
  state: "imported",
  statementId: IMPORTED,
  rowCount: 2,
  newCount: 2,
  changedCount: 0,
  alreadyCount: 0,
  leftOutCount: 0,
});

const usual = {
  GET: found(),
  accounts: json({ outcome: "applied", bankAccountId: ACCOUNT }),
  confirmations: json({ outcome: "applied", observationId: SEEN }),
  "confirmations/withdraw": json({ outcome: "applied", observationId: SEEN }),
  "statements/withdraw": json({
    outcome: "applied",
    statementId: MARCH,
    withdrawnCount: 3,
    restoredCount: 1,
  }),
  files: json({ fileId: NEW_FILE, uploadUrl: UPLOAD }),
  PUT: json({}),
  "files/check": json({ fileId: NEW_FILE }),
  "statements/columns": json(columns),
  "statements/check": json(looked),
  statements: imported,
};

type Path = keyof typeof usual;

const isPath = (path: string): path is Path => path in usual;

let answers: Record<Path, Answer> = { ...usual };

const asked = vi.fn<(url: string) => void>();
const sent = vi.fn<(path: Path, body: JsonObject) => void>();
const sentSchema = z.record(z.string(), z.json());

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  answers = { ...usual };
  asked.mockReset();
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked(url);

    if (init?.method === "PUT") {
      return await answers.PUT();
    }

    if (init?.method !== "POST") {
      return await answers.GET();
    }

    const path = url.slice(BANK.length + 1);

    if (!isPath(path)) {
      throw new Error(`Unexpected request ${path}`);
    }

    sent(path, sentSchema.parse(JSON.parse(z.string().parse(init.body))));

    return await answers[path]();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = (canManage = true) =>
  render(
    <QueryClientProvider client={client}>
      <BankActivity legalEntityId={ENTITY} canManage={canManage} />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof show>;

async function ready(canManage = true) {
  const view = show(canManage);
  await waitFor(() =>
    expect(
      view.queryByRole("status", { name: "Loading your bank activity" }),
    ).toBeNull(),
  );

  return view;
}

const click = (view: View, name: RegExp | string) =>
  fireEvent.click(view.getByRole("button", { name }));

const write = (view: View, name: RegExp | string, value: string) =>
  fireEvent.change(view.getByLabelText(name), { target: { value } });

async function choose(view: View, label: string, choice: RegExp | string) {
  await act(async () => {
    fireEvent.click(
      view.getAllByRole("combobox", { name: label }).at(0) ?? view.container,
    );
  });

  const option = await waitFor(() =>
    within(document.body).getByRole("option", { name: choice }),
  );

  await act(async () => {
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  });
}

const answered = (view: View, question: string, answer: string) =>
  fireEvent.click(
    within(view.getByRole("radiogroup", { name: question })).getByRole(
      "radio",
      { name: answer },
    ),
  );

const bodiesOf = (path: Path) =>
  sent.mock.calls.flatMap(([to, body]) => (to === path ? [body] : []));

const headed = () =>
  waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Bank activity"),
  );

const fileOf = (lastModified = Date.now()) =>
  new File(["Date,Text,Amount"], "Vesna 4417889912.csv", {
    type: "text/csv",
    lastModified,
  });

const chooseFile = (view: View, file = fileOf()) =>
  fireEvent.change(view.getByLabelText("File from your bank"), {
    target: { files: [file] },
  });

async function atColumns() {
  const view = await ready();
  click(view, "Import a statement");
  chooseFile(view);
  click(view, "Read the file");
  await view.findByText("2 rows read.");

  return view;
}

async function answerColumns(view: View) {
  await choose(view, "Date", /^Date/u);
  await choose(view, "How are its dates written?", "Month, day, year");
  answered(
    view,
    "How does the file show amounts?",
    "One column, with plus and minus",
  );
  await choose(view, "Amount", /^Amount/u);
  answered(view, "How does it show money out?", "With a minus or in brackets");
  await choose(view, "What marks the decimals?", /^A point/u);
  answered(view, "Does the file mark pending rows?", "No, every row is posted");
}

async function mapped() {
  const view = await atColumns();
  await answerColumns(view);

  return view;
}

async function look() {
  const view = await mapped();
  click(view, "Look at what was read");
  await view.findByRole("button", { name: "Import statement" });

  return view;
}

describe("AL-1086: what the bank activity shows", () => {
  it("labels where each row comes from and never calls a confirmation proof", async () => {
    const view = await ready();

    const [bank, hand] = within(
      view.getByRole("list", { name: "Rows" }),
    ).getAllByRole("listitem");

    expect(bank?.textContent).toMatch(/From a statement/u);
    expect(bank?.textContent).toMatch(/Pending/u);
    expect(bank?.textContent).toMatch(/Money in \$1,200\.50/u);
    expect(bank?.textContent).toMatch(/DEPOSIT 0330/u);
    expect(bank?.textContent).toMatch(/row 3/u);
    expect(bank?.textContent).toMatch(/can’t confirm a match/u);
    expect(hand?.textContent).toMatch(/Confirmed by hand/u);
    expect(hand?.textContent).toMatch(/Money out \$50\.00/u);
    expect(hand?.textContent).toMatch(/by Cy Finance/u);
    expect(view.container.textContent).not.toMatch(
      /verified|proven|proved|settled|reconciled|matched|balance/iu,
    );
  });

  it("names what a statement added, held already and left out", async () => {
    const view = await ready();
    const list = within(view.getByRole("list", { name: "Statements" }));

    expect(
      list.getByText("4 rows, 3 new, 1 counted as already imported"),
    ).toBeTruthy();
    expect(
      list.getByText("1 row left out because the amount is zero: Row 7"),
    ).toBeTruthy();
  });

  it("says that more rows were left out than it names", async () => {
    answers.GET = found({
      statements: [
        { ...statement, leftOutCount: 99, leftOutRanges: [[2, 51]] },
      ],
    });
    const view = await ready();
    expect(
      view.getByText(
        "99 rows left out because the amount is zero: Rows 2–51 and more",
      ),
    ).toBeTruthy();
  });

  it("says what to do first when there is nothing", async () => {
    answers.GET = found({ accounts: [], statements: [], observations: [] });
    const view = await ready();
    expect(
      view.getByText("Add a bank account to import its statements."),
    ).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Import a statement" }),
    ).toBeNull();
  });

  it("names each file button with the words it shows", async () => {
    const view = await ready();
    expect(
      view.getByRole("button", { name: /^Download file of /u }).textContent,
    ).toBe("Download file");
  });

  it("says beside the files that they are type checked, not scanned", async () => {
    const view = await ready();
    const list = view.getByRole("region", { name: "Statements" });

    expect(within(list).getByText(NOT_SCANNED)).toBeTruthy();
    expect(list.textContent).not.toMatch(/\b(?:safe|clean)\b/iu);
  });

  it("says nothing about files to a person who can open none", async () => {
    const view = await ready(false);
    expect(view.getByRole("region", { name: "Statements" })).toBeTruthy();
    expect(view.queryByText(NOT_SCANNED)).toBeNull();
  });

  it("offers no change to a person who may only read", async () => {
    const view = await ready(false);
    expect(view.getByText("DEPOSIT 0330")).toBeTruthy();
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
    expect(
      view.queryByRole("button", {
        name: /Import|Confirm|Add|Replace|Withdraw|Download/u,
      }),
    ).toBeNull();
  });

  it("offers no way to add a file while that is closed, and says why", async () => {
    answers.GET = found({ filesCanBeAdded: false });
    const view = await ready();
    expect(view.getByText(CLOSED)).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Import a statement" }),
    ).toBeNull();
    expect(
      view.queryByRole("button", { name: /^Replace the statement/u }),
    ).toBeNull();

    for (const name of [
      "Confirm by hand",
      "Add a bank account",
      /^Replace the confirmation/u,
      /^Withdraw the statement/u,
      /^Download file of/u,
    ]) {
      expect(view.getByRole("button", { name })).toBeTruthy();
    }

    expect(view.getByText(NOT_SCANNED)).toBeTruthy();
  });

  it("promises no import while that is closed, before an account and after", async () => {
    answers.GET = found({
      accounts: [],
      statements: [],
      observations: [],
      filesCanBeAdded: false,
    });
    const view = await ready();
    expect(view.queryByText(/import/iu)).toBeNull();
    expect(
      view.getByText("Add a bank account to confirm by hand what it shows."),
    ).toBeTruthy();
    click(view, "Add a bank account");
    expect(
      view.getByText(/^This only gives your bank activity a place\./u),
    ).toBeTruthy();
    write(view, "Name", "Operating");
    click(view, "Add bank account");
    await view.findByText("The account was added");
    expect(view.queryByText(/import/iu)).toBeNull();
    expect(
      view.getByText("You can confirm by hand what it shows."),
    ).toBeTruthy();
  });

  it("tells a person who may only read that files can't be added, not who imports them", async () => {
    answers.GET = found({ filesCanBeAdded: false });
    const view = await ready(false);
    expect(view.getByText(CLOSED)).toBeTruthy();
    expect(view.queryByText(/Finance staff and administrators/u)).toBeNull();
  });

  it("promises nobody an import before it is known that files can be added", async () => {
    const load = Promise.withResolvers<Response>();
    answers.GET = () => load.promise;
    const view = show(false);
    await view.findByRole("status", { name: "Loading your bank activity" });
    expect(view.queryByText(/import/iu)).toBeNull();
    load.resolve(refused("unavailable", "x", 503)());
    await view.findByText("Bank activity didn’t load");
    expect(view.queryByText(/import/iu)).toBeNull();
  });

  it("promises nobody an import from an answer that could not be renewed", async () => {
    const view = await ready(false);
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
    answers.GET = refused("unavailable", "x", 503);
    await act(() => client.invalidateQueries());
    await view.findByText("This list may be old");
    expect(view.getByText("DEPOSIT 0330")).toBeTruthy();
    expect(view.queryByText(/Finance staff and administrators/u)).toBeNull();
  });

  it("doesn't say that files are closed while they can be added", async () => {
    const view = await ready();
    expect(view.queryByText(CLOSED)).toBeNull();
  });

  it("says when nothing could be read, and reads again on request", async () => {
    answers.GET = refused("unavailable", "x", 503);
    const view = show();
    await view.findByText("Bank activity didn’t load");
    expect(view.queryByText("There are no rows yet.")).toBeNull();
    answers.GET = found();
    click(view, "Try again");
    await expect(view.findByText("DEPOSIT 0330")).resolves.toBeTruthy();
  });

  it("asks for one account, one statement and earlier rows", async () => {
    answers.GET = found({
      accounts: [
        account,
        { ...account, bankAccountId: SAVINGS, label: "Savings", last4: null },
      ],
    });
    const view = await ready();
    answers.GET = found({ observations: [] });
    await choose(view, "Statement", /March 1/u);
    await expect(
      view.findByText("No row matches these choices."),
    ).resolves.toBeTruthy();
    fireEvent.click(view.getByRole("checkbox", { name: /Show earlier rows/u }));
    await waitFor(() =>
      expect(asked).toHaveBeenLastCalledWith(
        `${BANK}?legalEntityId=${ENTITY}&statementId=${MARCH}&earlier=shown`,
      ),
    );
    await choose(view, "Bank account", /Operating/u);
    await waitFor(() =>
      expect(asked).toHaveBeenLastCalledWith(
        `${BANK}?legalEntityId=${ENTITY}&earlier=shown&bankAccountId=${ACCOUNT}`,
      ),
    );
  });

  it("keeps old rows apart from a new choice while that loads", async () => {
    const view = await ready();
    answers.GET = found({ observations: [] });
    await choose(view, "Statement", /March 1/u);
    await view.findByText("No row matches these choices.");
    const load = Promise.withResolvers<Response>();
    answers.GET = () => load.promise;
    fireEvent.click(view.getByRole("checkbox", { name: /Show earlier rows/u }));
    expect(view.getByText("Loading your bank activity…")).toBeTruthy();
    expect(view.queryByText("No row matches these choices.")).toBeNull();
    load.resolve(await found({ observations: [fromBank], hasMore: true })());
    await view.findByRole("button", { name: "Show older rows" });
    expect(view.queryByText("Loading your bank activity…")).toBeNull();
    answers.GET = () => Promise.withResolvers<Response>().promise;
    await choose(view, "Bank account", /Operating/u);
    expect(view.getByText("Loading your bank activity…")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Show older rows" })).toBeNull();
  });

  it("adds older rows below, and keeps the newer ones when that fails", async () => {
    answers.GET = found({ observations: [fromBank], hasMore: true });
    const view = await ready();
    answers.GET = lost;
    click(view, "Show older rows");
    await view.findByText("Older rows didn’t load");
    expect(view.getByText("DEPOSIT 0330")).toBeTruthy();
    answers.GET = found({ observations: [byHand] });
    click(view, "Try again");
    await expect(
      view.findByText(/Seen in the bank’s own list/u),
    ).resolves.toBeTruthy();
    expect(view.getByText("DEPOSIT 0330")).toBeTruthy();
    expect(asked).toHaveBeenLastCalledWith(
      `${BANK}?legalEntityId=${ENTITY}&beforeDate=2026-03-30&beforeId=${ROW}`,
    );
  });
});

describe("AL-1086: bank accounts and confirmations by hand", () => {
  it("lists every wrong answer with a link to it and sends nothing", async () => {
    const view = await ready();
    click(view, "Add a bank account");
    write(view, "Last four digits (optional)", "12");
    click(view, "Add bank account");
    const summary = view.getByRole("alert");
    const links = within(summary).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      BANK_REFUSED.account_label_invalid,
      BANK_REFUSED.account_last4_invalid,
    ]);
    expect(
      links.map((link) =>
        document
          .querySelector(`[id="${link.getAttribute("href")?.slice(1)}"]`)
          ?.getAttribute("aria-invalid"),
      ),
    ).toEqual(["true", "true"]);
    expect(view.getAllByRole("alert")).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(sent).not.toHaveBeenCalled();
  });

  it("adds an account, says so and puts the focus on the heading", async () => {
    const view = await ready();
    click(view, "Add a bank account");
    write(view, "Name", " Savings ");
    write(view, "Last four digits (optional)", "9021");
    click(view, "Add bank account");
    await expect(
      view.findByText("The account was added"),
    ).resolves.toBeTruthy();
    expect(bodiesOf("accounts")).toMatchObject([
      {
        legalEntityId: ENTITY,
        label: "Savings",
        last4: "9021",
        currency: "usd",
      },
    ]);
    await headed();
  });

  it.each(["Operating 123456789", "Operating １２３４５", "Operating 12-34-5"])(
    "never sends a name that holds an account number: %s",
    async (label) => {
      const view = await ready();
      click(view, "Add a bank account");
      write(view, "Name", label);
      click(view, "Add bank account");
      expect(
        within(view.getByRole("alert")).getByRole("link", {
          name: BANK_REFUSED.account_label_has_number,
        }),
      ).toBeTruthy();
      expect(bodiesOf("accounts")).toEqual([]);
    },
  );

  it("keeps what was typed when the answer is a refusal", async () => {
    answers.accounts = refused(
      "account_label_taken",
      BANK_REFUSED.account_label_taken,
    );
    const view = await ready();
    click(view, "Add a bank account");
    write(view, "Name", "Operating");
    click(view, "Add bank account");
    await expect(
      view.findByText(BANK_REFUSED.account_label_taken),
    ).resolves.toBeTruthy();
    expect(view.getByLabelText("Name")).toHaveProperty("value", "Operating");
  });

  it("sends a confirmation in whole cents, and the same one again after a lost answer", async () => {
    answers.confirmations = lost;
    const view = await ready();
    click(view, "Confirm by hand");
    answered(view, "Which way did the money go?", "Money came in");
    write(view, "Date at the bank", "2026-04-03");
    write(view, "Amount in USD", "1,234.5");
    write(view, "How do you know this?", "The bank called.");
    click(view, "Save confirmation");
    await view.findByText("Your save isn’t confirmed");
    answers.confirmations = usual.confirmations;
    click(view, "Save confirmation");
    await view.findByText("Confirmation saved");
    const [first, second] = bodiesOf("confirmations");
    expect(first).toMatchObject({
      bankAccountId: ACCOUNT,
      bankDate: "2026-04-03",
      direction: "money_in",
      amountMinor: 123_450,
      explanation: "The bank called.",
      replacesObservationId: null,
    });
    expect(second).toEqual(first);
  });

  const confirmFee = (view: View) => {
    click(view, "Confirm by hand");
    answered(view, "Which way did the money go?", "Money went out");
    write(view, "Date at the bank", "2026-04-09");
    write(view, "Amount in USD", "25");
    write(view, "How do you know this?", "Wire fee");
    click(view, "Save confirmation");
  };

  const commandsOf = (path: Path) =>
    bodiesOf(path).map(({ commandId }) => commandId);

  it("saves a second equal confirmation as one of its own", async () => {
    const view = await ready();
    confirmFee(view);
    await view.findByText("Confirmation saved");
    confirmFee(view);
    await waitFor(() => expect(bodiesOf("confirmations")).toHaveLength(2));
    await view.findByText("Confirmation saved");
    expect(new Set(commandsOf("confirmations")).size).toBe(2);
  });

  it("repeats the unanswered confirmation, also after another one was saved", async () => {
    answers.confirmations = lost;
    const view = await ready();
    confirmFee(view);
    await view.findByText("Your save isn’t confirmed");
    click(view, "Cancel");
    answers.confirmations = usual.confirmations;
    click(view, "Confirm by hand");
    answered(view, "Which way did the money go?", "Money came in");
    write(view, "Date at the bank", "2026-04-09");
    write(view, "Amount in USD", "7");
    write(view, "How do you know this?", "Interest");
    click(view, "Save confirmation");
    await view.findByText("Confirmation saved");
    confirmFee(view);
    await waitFor(() => expect(bodiesOf("confirmations")).toHaveLength(3));
    await view.findByText("Confirmation saved");
    const [first, second, third] = commandsOf("confirmations");
    expect(third).toBe(first);
    expect(second).not.toBe(first);
  });

  it("keeps the request of a lost answer when the words are changed after it", async () => {
    answers.confirmations = lost;
    const view = await ready();
    confirmFee(view);
    await view.findByText("Your save isn’t confirmed");
    write(view, "How do you know this?", "Wire fee, April");
    click(view, "Save confirmation");
    await waitFor(() => expect(bodiesOf("confirmations")).toHaveLength(2));
    expect(new Set(commandsOf("confirmations")).size).toBe(1);
  });

  it("starts anew once another version was saved under the unanswered request", async () => {
    answers.confirmations = lost;
    const view = await ready();
    confirmFee(view);
    await view.findByText("Your save isn’t confirmed");
    answers.confirmations = usedForSomethingElse;
    write(view, "How do you know this?", "Wire fee, April");
    click(view, "Save confirmation");
    await view.findByText(/^Your earlier version was saved/u);
    click(view, "Cancel");
    answers.confirmations = usual.confirmations;
    confirmFee(view);
    await view.findByText("Confirmation saved");
    const [first, second, third] = commandsOf("confirmations");
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("says that nothing was added when an earlier try had saved it, and counts the next one", async () => {
    answers.confirmations = lost;
    const view = await ready();
    confirmFee(view);
    await view.findByText("Your save isn’t confirmed");
    click(view, "Cancel");
    answers.confirmations = json({
      outcome: "exact_replay",
      observationId: SEEN,
    });
    confirmFee(view);
    await view.findByText("Confirmation saved");
    expect(view.getByText(ALREADY_SAVED)).toBeTruthy();
    answers.confirmations = usual.confirmations;
    confirmFee(view);
    await waitFor(() => expect(bodiesOf("confirmations")).toHaveLength(3));
    await view.findByText("Confirmation saved");
    expect(view.queryByText(ALREADY_SAVED)).toBeNull();
    const [first, second, third] = commandsOf("confirmations");
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("names the currency of an amount only once the account is chosen", async () => {
    answers.GET = found({
      accounts: [
        { ...account, currency: "eur" },
        {
          bankAccountId: SAVINGS,
          label: "Kuwait",
          last4: null,
          currency: "kwd",
        },
      ],
    });
    const view = await ready();
    click(view, "Confirm by hand");
    write(view, "Amount", "10.500");
    click(view, "Save confirmation");
    const summary = view.getByRole("alert");
    expect(within(summary).getByText("Choose a bank account.")).toBeTruthy();
    expect(within(summary).queryByText(BANK_REFUSED.amount_invalid)).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(summary));
    await choose(view, "Bank account", /^Kuwait/u);
    expect(view.getByLabelText("Amount in KWD")).toHaveProperty(
      "value",
      "10.500",
    );
  });

  describe("an amount in a currency with three decimals", () => {
    const inKuwait = async (typed: string) => {
      answers.GET = found({
        accounts: [
          {
            bankAccountId: SAVINGS,
            label: "Kuwait",
            last4: null,
            currency: "kwd",
          },
        ],
      });

      const view = await ready();
      click(view, "Confirm by hand");
      answered(view, "Which way did the money go?", "Money came in");
      write(view, "Date at the bank", "2026-04-09");
      write(view, "Amount in KWD", typed);
      write(view, "How do you know this?", "Interest");
      click(view, "Save confirmation");

      return view;
    };

    it.each([
      ["12,500", "Enter 12.500 or 12500. A comma can mean either one."],
      ["0,500", "Enter 0.500 or 500. A comma can mean either one."],
    ])("asks what %s means before it is saved", async (typed, question) => {
      const view = await inKuwait(typed);
      const summary = view.getByRole("alert");
      expect(within(summary).getByText(question)).toBeTruthy();
      expect(view.getByLabelText("Amount in KWD")).toHaveProperty(
        "value",
        typed,
      );
      expect(bodiesOf("confirmations")).toHaveLength(0);

      write(view, "Amount in KWD", "12.500");
      click(view, "Save confirmation");
      await view.findByText("Confirmation saved");
      expect(bodiesOf("confirmations")).toMatchObject([
        { amountMinor: 12_500 },
      ]);
    });

    it.each([
      ["12,500.000", 12_500_000],
      ["1,234,567", 1_234_567_000],
      ["12500", 12_500_000],
    ])("takes %s as it stands", async (typed, amountMinor) => {
      const view = await inKuwait(typed);
      await view.findByText("Confirmation saved");
      expect(bodiesOf("confirmations")).toMatchObject([{ amountMinor }]);
    });
  });

  it("takes a comma between thousands of dollars as it stands", async () => {
    const view = await ready();
    click(view, "Confirm by hand");
    answered(view, "Which way did the money go?", "Money came in");
    write(view, "Date at the bank", "2026-04-09");
    write(view, "Amount in USD", "12,500");
    write(view, "How do you know this?", "Interest");
    click(view, "Save confirmation");
    await view.findByText("Confirmation saved");
    expect(bodiesOf("confirmations")).toMatchObject([
      { amountMinor: 1_250_000 },
    ]);
  });

  it("shows one alert at a time when an answer is missing after a refusal", async () => {
    answers.accounts = refused(
      "account_label_taken",
      BANK_REFUSED.account_label_taken,
    );
    answers.confirmations = refused(
      "bank_date_in_the_future",
      BANK_REFUSED.bank_date_in_the_future,
    );
    const view = await ready();
    click(view, "Add a bank account");
    write(view, "Name", "Operating");
    click(view, "Add bank account");
    await view.findByText(BANK_REFUSED.account_label_taken);
    write(view, "Name", "");
    click(view, "Add bank account");
    expect(view.getAllByRole("alert")).toHaveLength(1);
    click(view, "Cancel");
    confirmFee(view);
    await view.findByText(BANK_REFUSED.bank_date_in_the_future);
    write(view, "Amount in USD", "");
    click(view, "Save confirmation");
    expect(view.getAllByRole("alert")).toHaveLength(1);
  });

  it("replaces a confirmation from what it says now", async () => {
    const view = await ready();
    click(view, /^Replace the confirmation/u);
    expect(view.getByLabelText("Amount in USD")).toHaveProperty(
      "value",
      "50.00",
    );
    write(view, "Amount in USD", "51");
    write(view, "How do you know this?", "I read it wrong.");
    click(view, "Replace confirmation");
    await view.findByText("Confirmation saved");
    expect(bodiesOf("confirmations")).toMatchObject([
      {
        amountMinor: 5100,
        direction: "money_out",
        bankDate: "2026-03-02",
        replacesObservationId: SEEN,
      },
    ]);
  });

  it("offers no change of a single row from a statement", async () => {
    answers.GET = found({ observations: [fromBank] });
    const view = await ready();
    expect(
      within(view.getByRole("list", { name: "Rows" })).queryByRole("button"),
    ).toBeNull();
  });

  it("withdraws a statement with a reason and says what came back", async () => {
    const view = await ready();
    click(view, /^Withdraw the statement/u);
    write(view, "Why are you withdrawing it?", "The wrong account.");
    click(view, "Withdraw statement");
    await expect(
      view.findByText(
        "3 rows withdrawn. 1 row from earlier statements shown again.",
      ),
    ).resolves.toBeTruthy();
    expect(bodiesOf("statements/withdraw")).toMatchObject([
      { statementId: MARCH, reason: "The wrong account." },
    ]);
    await headed();
  });

  it("offers a saved step not again while the old list can't be read anew", async () => {
    const view = await ready();
    expect(
      view.getByRole("button", { name: /^Withdraw the statement/u }),
    ).toBeTruthy();
    click(view, /^Withdraw the statement/u);
    write(view, "Why are you withdrawing it?", "The wrong account.");
    answers.GET = refused("unavailable", "x", 503);
    click(view, "Withdraw statement");
    await view.findByText("Statement withdrawn");
    await view.findByText("This list may be old");
    expect(
      view.queryByRole("button", { name: /^(?:Withdraw|Replace) /u }),
    ).toBeNull();
    answers.GET = found({
      statements: [
        {
          ...statement,
          standing: "withdrawn",
          withdrawalReason: "The wrong account.",
        },
      ],
    });
    click(view, "Try again");
    await expect(
      view.findByText("Why it was withdrawn: The wrong account."),
    ).resolves.toBeTruthy();
    expect(
      view.getByRole("button", { name: /^Withdraw the confirmation/u }),
    ).toBeTruthy();
  });
});

describe("AL-1086: importing a statement", () => {
  it("uploads the file, asks what the columns hold and sends the answers", async () => {
    const view = await look();
    expect(asked).toHaveBeenCalledWith(UPLOAD);
    expect(JSON.stringify(asked.mock.calls)).not.toMatch(/Vesna|4417889912/u);
    expect(bodiesOf("statements/columns")).toMatchObject([
      { legalEntityId: ENTITY, fileId: NEW_FILE },
    ]);

    const checked = {
      legalEntityId: ENTITY,
      bankAccountId: ACCOUNT,
      fileId: NEW_FILE,
      reading,
      replacesStatementId: null,
    };

    expect(bodiesOf("files")).toEqual([{ byteSize: 16 }]);
    expect(bodiesOf("statements/check")).toEqual([checked]);
    expect(view.getByText("$50.00 in 1 row")).toBeTruthy();
    expect(view.getByText("$12.00 in 1 row")).toBeTruthy();
    expect(view.getByText(/Nothing is imported yet/u)).toBeTruthy();
    expect(bodiesOf("statements")).toEqual([]);
    click(view, "Import statement");
    await expect(view.findByText("Statement imported")).resolves.toBeTruthy();
    expect(bodiesOf("statements")).toMatchObject([
      {
        ...checked,
        comparisonSha256: comparison.comparisonSha256,
        acceptsChanges: false,
      },
    ]);
    await headed();
  });

  it("says why when the server takes no files any more", async () => {
    answers.files = refused("file_uploads_closed", CLOSED, 409);
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);
    click(view, "Read the file");
    await view.findByText("The file wasn’t read");
    expect(view.getByText(CLOSED)).toBeTruthy();
    expect(asked).not.toHaveBeenCalledWith(UPLOAD);
  });

  it("says at the file field that a file is type checked, not scanned", async () => {
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);

    const field = view.getByLabelText("File from your bank");

    const described = (field.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent);

    expect(described.join(" ")).toContain(NOT_SCANNED);
  });

  it("lets the keyboard scroll the first rows sideways", async () => {
    const view = await atColumns();

    const rows = view.getByRole("region", {
      name: "The first rows of the file, as they are",
    });

    rows.focus();
    expect(document.activeElement).toBe(rows);
    expect(within(rows).getByRole("table")).toBeTruthy();
  });

  it("guesses no answer: it lists each one that is missing", async () => {
    const view = await atColumns();
    click(view, "Look at what was read");
    const summary = view.getByRole("alert");
    expect(
      within(summary)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "Choose the column with the date.",
      "Say how the dates are written.",
      "Say what marks the decimals.",
      "Say how the file shows amounts.",
      "Say whether the file marks pending rows.",
    ]);
    expect(bodiesOf("statements/check")).toEqual([]);
  });

  it("names every row that can't be read, imports none and keeps the answers", async () => {
    answers["statements/check"] = json({
      state: "problems",
      problems: [
        {
          code: "amount_unreadable",
          column: 3,
          rows: [
            [2, 2],
            [5, 8],
          ],
        },
        { code: "row_skipped", column: 1, rows: [[1, 1]] },
      ],
    });

    const view = await mapped();
    click(view, "Look at what was read");
    const summary = await view.findByRole("alert");
    const links = within(summary).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      expect.stringMatching(/^Rows 2, 5–8, column “Amount”: /u),
      expect.stringMatching(/^Row 1, column “Date”: /u),
    ]);
    expect(
      links.map((link) =>
        document
          .querySelector(`[id="${link.getAttribute("href")?.slice(1)}"]`)
          ?.getAttribute("role"),
      ),
    ).toEqual(["combobox", "combobox"]);
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
    answers["statements/check"] = json(looked);
    click(view, "Look at what was read");
    await view.findByRole("button", { name: "Import statement" });
    const [first, second] = bodiesOf("statements/check");
    expect(second).toEqual(first);
  });

  it("shows what is counted as already imported, what is missing and the days at an edge, before the import", async () => {
    answers["statements/check"] = json({
      ...looked,
      readBack: {
        ...looked.readBack,
        leftOutCount: 2,
        leftOutRanges: [[8, 9]],
      },
      comparison: {
        ...comparison,
        newCount: 1,
        alreadyCount: 1,
        alreadyRanges: [[2, 2]],
        edgeCount: 1,
        edgeRows: [looked.readBack.firstRows[0]],
        overlaps: [
          {
            statementId: MARCH,
            firstDate: "2026-03-01",
            lastDate: "2026-04-01",
            newInsideCount: 1,
            newInsideRows: [3],
            missingInsideCount: 4,
          },
        ],
      },
    });

    const view = await look();
    expect(view.getByText("1 row: Row 2")).toBeTruthy();
    expect(view.getByText("2 rows: Rows 8–9")).toBeTruthy();
    expect(
      view.getByText("4 rows of that statement aren’t in this file."),
    ).toBeTruthy();
    expect(
      view.getByRole("heading", {
        name: "Check 1 row at the edge of an earlier statement",
      }),
    ).toBeTruthy();
    expect(bodiesOf("statements")).toEqual([]);
  });

  it("imports changed rows only once a person accepted them", async () => {
    answers["statements/check"] = json({
      ...looked,
      comparison: {
        ...comparison,
        newCount: 1,
        changedCount: 1,
        changedRows: [looked.readBack.firstRows[1]],
      },
    });

    const view = await look();
    click(view, "Import statement");
    expect(
      within(view.getByRole("alert")).getByRole("link", {
        name: BANK_REFUSED.changes_not_accepted,
      }),
    ).toBeTruthy();
    expect(bodiesOf("statements")).toEqual([]);
    fireEvent.click(
      view.getByRole("checkbox", { name: /I accept these changes/u }),
    );
    click(view, "Import statement");
    await view.findByText("Statement imported");
    expect(bodiesOf("statements")).toMatchObject([{ acceptsChanges: true }]);
  });

  it("asks what a blank cell means, and sends the answer", async () => {
    answers["statements/columns"] = json({
      ...columns,
      file: {
        ...columns.file,
        columns: [
          ...columns.file.columns,
          {
            column: 4,
            name: "Status",
            examples: ["Pending"],
            words: ["Pending", ""],
          },
        ],
      },
    });
    const view = await mapped();
    answered(
      view,
      "Does the file mark pending rows?",
      "Yes, a column says which rows are pending",
    );
    await choose(view, "Which column says it?", /^Status/u);
    await choose(view, "What does “Pending” mean?", "Pending");
    click(view, "Look at what was read");
    expect(
      within(view.getByRole("alert")).getByRole("link", {
        name: "Say what a blank cell means.",
      }),
    ).toBeTruthy();
    expect(bodiesOf("statements/check")).toEqual([]);
    await choose(view, "Blank: what does an empty cell mean?", "Posted");
    click(view, "Look at what was read");
    await view.findByRole("button", { name: "Import statement" });
    expect(bodiesOf("statements/check")).toMatchObject([
      {
        reading: {
          status: {
            kind: "words",
            column: 4,
            posted: [""],
            pending: ["Pending"],
          },
        },
      },
    ]);
  });

  const heldTwice = json({
    state: "row_here_twice",
    row: 3,
    statementId: MARCH,
    firstDate: "2026-03-01",
    lastDate: "2026-03-31",
  });

  const HELD_TWICE =
    "Row 3 of this file matches two rows that are here: one by the bank’s reference, and one in the statement of March 1, 2026 to March 31, 2026 by all its cells. Replace that statement with this file, or withdraw it and import this file again.";

  it("names the statement to withdraw when a row is here twice", async () => {
    answers["statements/check"] = heldTwice;
    const view = await mapped();
    click(view, "Look at what was read");
    await expect(view.findByText(HELD_TWICE)).resolves.toBeTruthy();
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
  });

  it("finds that out by checking again when it came up only at the import", async () => {
    answers.statements = heldTwice;
    const view = await look();
    answers["statements/check"] = heldTwice;
    click(view, "Import statement");
    await expect(view.findByText(BANK_CHANGED)).resolves.toBeTruthy();
    click(view, "Check again");
    await expect(view.findByText(HELD_TWICE)).resolves.toBeTruthy();
  });

  it("asks to check again when something changed in between, with the file and the answers kept", async () => {
    answers.statements = refused("stale", BANK_CHANGED, 409);
    const view = await look();
    click(view, "Import statement");
    await expect(view.findByText(BANK_CHANGED)).resolves.toBeTruthy();
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
    answers.statements = imported;
    click(view, "Check again");
    fireEvent.click(
      await view.findByRole("button", { name: "Import statement" }),
    );
    await view.findByText("Statement imported");
    expect(bodiesOf("files")).toHaveLength(1);
  });

  it("says it doesn't know after a lost answer, and a second try finds the statement", async () => {
    answers.statements = lost;
    const view = await look();
    click(view, "Import statement");
    await view.findByText("The import isn’t confirmed");
    answers.statements = json({
      state: "already_imported",
      statementId: IMPORTED,
    });
    click(view, "Import statement");
    await expect(view.findByText("Already imported")).resolves.toBeTruthy();
    expect(
      view.getByText("This file is in your list of statements, once."),
    ).toBeTruthy();
    const [first, second] = bodiesOf("statements");
    expect(second).toEqual(first);
    await headed();
  });

  it("still offers a new check when a refusal follows a lost import", async () => {
    answers.statements = lost;
    const view = await look();
    click(view, "Import statement");
    await view.findByText("The import isn’t confirmed");
    answers.statements = refused("stale", BANK_CHANGED, 409);
    click(view, "Import statement");
    await view.findByText(BANK_CHANGED);
    expect(view.getByText("The import isn’t confirmed")).toBeTruthy();
    expect(view.getByRole("button", { name: "Check again" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
  });

  const framesRunAtOnce = () =>
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
      run();

      return 0;
    });

  it("asks for the file again when the upload is gone, and keeps the answers about the columns", async () => {
    answers["statements/check"] = refused(
      "file_missing",
      BANK_REFUSED.file_missing,
    );
    const view = await mapped();
    framesRunAtOnce();
    click(view, "Look at what was read");
    await expect(
      view.findByText("Choose the file again"),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByLabelText("File from your bank"),
      ),
    );
    answers["statements/check"] = json(looked);
    chooseFile(view);
    click(view, "Read the file");
    await view.findByText("2 rows read.");
    click(view, "Look at what was read");
    await view.findByRole("button", { name: "Import statement" });
    expect(bodiesOf("statements/check").at(-1)).toMatchObject({ reading });
  });

  it.each([
    ["the same file", 1, { separator: ";", headerRow: 1 }],
    ["another file", 2, {}],
  ])(
    "after an upload that is gone, reads %s with the right layout",
    async (_, lastModified, layout) => {
      answers["statements/columns"] = json({
        ...columns,
        file: { ...columns.file, layout: { separator: ";", headerRow: 1 } },
      });
      const view = await ready();
      click(view, "Import a statement");
      chooseFile(view, fileOf(1));
      click(view, "Read the file");
      await view.findByText("2 rows read.");
      await answerColumns(view);
      answers["statements/check"] = refused(
        "file_missing",
        BANK_REFUSED.file_missing,
      );
      click(view, "Look at what was read");
      await view.findByText("Choose the file again");
      chooseFile(view, fileOf(lastModified));
      click(view, "Read the file");
      await waitFor(() =>
        expect(bodiesOf("statements/columns")).toHaveLength(2),
      );
      expect(bodiesOf("statements/columns").at(-1)?.layout).toEqual(layout);
    },
  );

  it("says why an upload failed and tries the same file again", async () => {
    answers.PUT = lost;
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);
    click(view, "Read the file");
    await view.findByText(/The file couldn’t be uploaded/u);
    answers.PUT = usual.PUT;
    click(view, "Try again");
    await expect(view.findByText("2 rows read.")).resolves.toBeTruthy();
  });

  it("says what to do when too many uploads are unfinished", async () => {
    answers.files = refused(
      "too_many_unfinished_uploads",
      "You have 20 uploads that are not saved yet.",
      409,
    );
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);
    click(view, "Read the file");
    await expect(
      view.findByText(
        "You have 20 uploads that aren’t imported yet. Finish an import that is open in another tab, or try again in three hours.",
      ),
    ).resolves.toBeTruthy();
    expect(bodiesOf("statements/columns")).toEqual([]);
    answers.files = usual.files;
    click(view, "Try again");
    await expect(view.findByText("2 rows read.")).resolves.toBeTruthy();
  });

  it("asks for the letters of a file it can't read", async () => {
    answers["statements/columns"] = json({
      state: "unreadable",
      problem: "encoding_unknown",
    });
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);
    click(view, "Read the file");
    await view.findByText("This file can’t be read yet");
    answers["statements/columns"] = json(columns);
    await choose(view, "How are its letters stored?", /^Windows/u);
    await view.findByText("2 rows read.");
    expect(bodiesOf("statements/columns").at(-1)).toMatchObject({
      layout: { encoding: "windows-1252" },
    });
  });

  const held = () => {
    const { promise: wait, resolve: release }: PromiseWithResolvers<void> =
      Promise.withResolvers();

    return { release, wait };
  };

  it("drops a check for answers that are no longer on the screen", async () => {
    const { release, wait } = held();

    answers["statements/check"] = async () => {
      await wait;

      return await json(looked)();
    };

    const view = await mapped();
    click(view, "Look at what was read");
    await waitFor(() => expect(bodiesOf("statements/check")).toHaveLength(1));
    answered(
      view,
      "How does it show money out?",
      "Without a minus; money in has the minus",
    );
    release();
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
    click(view, "Look at what was read");
    await view.findByRole("button", { name: "Import statement" });
    expect(bodiesOf("statements/check").at(-1)).toMatchObject({
      reading: { amount: { moneyOut: "plus" } },
    });
  });

  it("shows nothing of another account's check when the account changes", async () => {
    const savings = {
      ...account,
      bankAccountId: SAVINGS,
      label: "Savings",
      last4: null,
    };

    answers.GET = found({ accounts: [account, savings] });
    const view = await ready();
    click(view, "Import a statement");
    await choose(view, "Bank account", /^Operating/u);
    chooseFile(view);
    click(view, "Read the file");
    await view.findByText("2 rows read.");
    await answerColumns(view);

    for (const [answer, words] of [
      [
        json({ state: "already_imported", statementId: MARCH }),
        "Already imported",
      ],
      [
        json({
          state: "problems",
          problems: [{ code: "currency_differs", column: 3, rows: [[2, 2]] }],
        }),
        "These rows can’t be read",
      ],
    ] as const) {
      answers["statements/check"] = answer;
      click(view, "Look at what was read");
      await view.findByText(words);
      click(view, "Choose another file");
      await choose(view, "Bank account", /^Savings/u);
      click(view, "Read the file");
      await view.findByText("2 rows read.");
      expect(view.queryByText(words)).toBeNull();
    }
  });

  it("reads a newly chosen file without the layout of the one before", async () => {
    const view = await atColumns();
    await choose(view, "What stands between the columns?", "Semicolon");
    await waitFor(() => expect(bodiesOf("statements/columns")).toHaveLength(2));
    await view.findByText("2 rows read.");
    click(view, "Choose another file");
    chooseFile(view);
    click(view, "Read the file");
    await waitFor(() => expect(bodiesOf("statements/columns")).toHaveLength(3));
    expect(bodiesOf("statements/columns").map(({ layout }) => layout)).toEqual([
      {},
      { separator: ";", headerRow: 1 },
      {},
    ]);
  });

  it("notices the same file again, and shows its name", async () => {
    const view = await ready();
    click(view, "Import a statement");
    chooseFile(view);
    const field = view.getByLabelText("File from your bank");
    const emptied = vi.fn<(value: string) => void>();
    Object.defineProperty(field, "value", { get: () => "", set: emptied });
    fireEvent.click(field);
    expect(emptied).toHaveBeenCalledWith("");
    expect(
      view.getByText("Chosen: Vesna 4417889912.csv").className,
    ).not.toContain("sr-only");
    click(view, "Read the file");
    await view.findByText("2 rows read.");
  });

  it("says so when the answers contradict each other", async () => {
    answers["statements/columns"] = json({
      ...columns,
      file: {
        ...columns.file,
        columns: [
          ...columns.file.columns,
          {
            column: 4,
            name: "Status",
            examples: ["Done"],
            words: ["Done", "DONE"],
          },
        ],
      },
    });
    const view = await mapped();
    answered(
      view,
      "Does the file mark pending rows?",
      "Yes, a column says which rows are pending",
    );
    await choose(view, "Which column says it?", /^Status/u);
    await choose(view, "What does “Done” mean?", "Pending");
    await choose(view, "What does “DONE” mean?", "Posted");
    click(view, "Look at what was read");
    expect(
      view.getByText(
        "Two of your answers contradict each other. Check that each word has one meaning and that no column is chosen twice.",
      ),
    ).toBeTruthy();
    expect(bodiesOf("statements/check")).toEqual([]);
    await choose(view, "What does “DONE” mean?", "Pending");
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("shows one alert when checking again fails, and offers it once more", async () => {
    answers.statements = refused("stale", BANK_CHANGED, 409);
    const view = await look();
    click(view, "Import statement");
    await view.findByText(BANK_CHANGED);
    answers["statements/check"] = lost;
    click(view, "Check again");
    await view.findByText("The file wasn’t checked");
    expect(view.getAllByRole("alert")).toHaveLength(1);
    expect(view.queryByRole("button", { name: "Import statement" })).toBeNull();
    answers["statements/check"] = json(looked);
    click(view, "Check again");
    await expect(
      view.findByRole("button", { name: "Import statement" }),
    ).resolves.toBeTruthy();
  });

  it("says once that there are more rows than it names", async () => {
    answers["statements/check"] = json({
      ...looked,
      comparison: {
        ...comparison,
        overlaps: [
          {
            statementId: MARCH,
            firstDate: "2026-03-01",
            lastDate: "2026-04-01",
            newInsideCount: 60,
            newInsideRows: Array.from({ length: 50 }, (_, index) => index + 2),
            missingInsideCount: 0,
          },
        ],
      },
    });
    const view = await look();
    const said = view.getByText(/^60 rows of this file fall/u).textContent;
    expect(said).toMatch(/: Rows 2–51 and more\.$/u);
  });

  it("replaces a statement on its own account", async () => {
    const view = await ready();
    click(view, /^Replace the statement/u);

    const form = within(
      view.getByRole("region", { name: "Replace a statement" }),
    );

    expect(form.queryByRole("combobox")).toBeNull();
    expect(
      form.getByText("Bank account: Operating (ends in 4821)"),
    ).toBeTruthy();
  });
});
