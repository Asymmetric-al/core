import { lostPosting } from "./lost-posting-harness";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { dayIn } from "../issue-1184/expense-program-harness";
import { claimantFor, ZONE } from "../issue-1184/expense-claim-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import {
  giftIn,
  keptBooks,
  listOf,
} from "../issue-1041/accounting-release-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  approvedExpense,
  correcting,
  handedOver,
  longOpenOrg,
  paying,
  recorded,
} from "../issue-1212/claim-payment-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  blockedBy,
  pidOf,
  staff,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";

import {
  entryOf,
  line as handLine,
  spending,
  entryBooks,
  neighbourBooks,
  previewed as previewHand,
  readEntry,
  LAST,
  posted,
  posting,
  send,
  reversing,
  stored,
} from "./accounting-entries-harness";
import type { Books } from "./accounting-entries-harness";
import {
  booksSince,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import { filesFrom, undoing } from "./books-files";
import {
  adding,
  change,
  retiring,
  addFund,
  accountFor,
} from "./chart-of-accounts-harness";
import { decided, NO_WORDS_TO_A_FUND } from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { postedFor, released, sqlOf } from "./posted-gifts-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";
import {
  decideTerms,
  entryWith,
  restrictionBooks,
  WITH,
} from "./restrictions-harness";

const source = "Gusto payroll";
const anyText: unknown = expect.any(String);
const sql = "SELECT public.import_accounting_journals($1,$2,$3,$4,$5) AS r";

async function call(
  db: Client,
  { org }: Books,
  request: JsonObject,
  command: string = randomUUID(),
) {
  const answer = await asCaller(db, org.finance, sql, [
    org.tenant,
    org.entity,
    JSON.stringify({ source, ...request }),
    command,
    randomUUID(),
  ]);

  if (!answer.ok) {
    throw new Error(JSON.stringify(answer));
  }

  return readRow(answer.rows[0]?.r);
}

const line = (
  row: number,
  account: string,
  cents: number,
  fund = "A",
  purpose = "",
) => ({
  row,
  account,
  fund,
  cents,
  purpose,
  region: purpose ? "united_states" : "",
});

const rent = (reference = "June", amount = 5000) => ({
  reference,
  date: LAST,
  lines: [line(2, "cost", amount, "A", "P"), line(3, "cash", -amount)],
  reverse: false,
  reason: "",
});

const fileOf = (b: Books, journals: JsonObject[] = [rent()]) => ({
  size: 120,
  sha256: "a".repeat(64),
  version: 0,
  mapping: {
    columns: {
      date: "Date",
      reference: "Reference",
      account: "Account",
      fund: "Fund",
      amount: "Amount",
      purpose: "Purpose",
    },
    accounts: { cost: b.expense.id, cash: b.bank.id },
    funds: { A: b.general, B: b.relief },
    functions: { P: "program", M: "management" },
  },
  journals,
});

const idOf = (answer: ReturnType<typeof readRow>) =>
  readText(listOf(answer.entries)[0]?.entryId);

const preview = async (db: Client, b: Books, file: JsonObject, from = source) =>
  await call(db, b, { action: "preview", source: from, file });

async function postFile(db: Client, b: Books, file: JsonObject, from = source) {
  const plan = await preview(db, b, file, from);

  if (plan.outcome !== "ready") {
    return plan;
  }

  return await call(db, b, {
    action: "post",
    source: from,
    file,
    preview: readText(plan.preview),
  });
}

type Split = readonly [program: number, management: number];

interface Booking {
  root: string;
  latest: string;
  journal: string;
  from: string;
  ref: string;
  day: string;
  offset: boolean;
  paired: boolean;
  separate: Set<string>;
  original: Split;
  last: Split;
  net: Split;
}

const opposite = ([program, management]: Split): Split => [
  -program,
  -management,
];

const equalSplit = (a: Split, b: Split) => a[0] === b[0] && a[1] === b[1];
const empty = (split: Split) => equalSplit(split, [0, 0]);

const sameBill = (a: Split, b: Split) => {
  const total = a[0] + a[1];

  return total === 0 ? equalSplit(a, b) : total === b[0] + b[1];
};

const hasCorrection = (all: Booking[], book: Booking) =>
  all.some(
    (other) => other.journal === book.journal && other.root !== other.latest,
  );

function offer(
  books: Booking[],
  from: string,
  ref: string,
  day: string,
  money: Split,
  paired: boolean,
) {
  const ask = new Set<Booking>();
  const blocks = new Set<string>();

  for (const held of books) {
    if (empty(held.net)) {
      continue;
    }

    if (held.from === from) {
      const corrected = hasCorrection(books, held);

      const replay =
        !held.offset &&
        !corrected &&
        day === held.day &&
        paired === held.paired &&
        equalSplit(money, held.original);

      if (replay && (ref === day || ref === held.ref)) {
        blocks.add("already_imported");
      } else if (held.ref === ref && (!held.offset || corrected)) {
        blocks.add(corrected ? "correction_stands" : "reference_changed");
      }
    }

    const named = ref !== day && ref === held.ref;
    const manual = !held.from && (!held.ref || held.ref === ref);

    if (
      (held.day === day &&
        (named ||
          equalSplit(held.net, money) ||
          (manual && sameBill(held.net, money)))) ||
      (paired &&
        held.day === month(0) &&
        (named ||
          equalSplit(held.net, opposite(money)) ||
          (manual && sameBill(held.net, opposite(money)))))
    ) {
      ask.add(held);
    }
  }

  const blocked = [
    "already_imported",
    "correction_stands",
    "reference_changed",
  ].find((reason) => blocks.has(reason));

  return { ask: [...ask], blocked };
}

function conflicts(books: Booking[], book: Booking, after: Split) {
  if (book.root === book.latest || empty(after)) {
    return [];
  }

  const day = books.find((one) => one.root === book.journal)?.day ?? book.day;

  return books.filter((other) => {
    if (
      empty(other.net) ||
      other.root === book.root ||
      (book.journal !== "" && other.journal === book.journal) ||
      other.separate.has(book.root) ||
      book.separate.has(other.root)
    ) {
      return false;
    }

    const shared = book.ref === other.ref;

    if (!book.from && !other.from) {
      return (
        other.day === book.day &&
        (!book.ref || !other.ref || shared) &&
        sameBill(other.net, after)
      );
    }

    const identity =
      book.from.length > 0 &&
      other.from === book.from &&
      shared &&
      (!other.offset || hasCorrection(books, other));

    return (
      identity ||
      (other.day === book.day &&
        (equalSplit(other.net, after) ||
          (shared && book.ref !== day) ||
          ((!book.from || !other.from) &&
            (!book.ref || !other.ref || shared) &&
            sameBill(other.net, after))))
    );
  });
}

function sequence(seed: number) {
  let state = seed * 7919 + 17;

  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;

    return state / 2_147_483_648;
  };

  const pick = <T>(items: readonly T[]) => {
    const value = items[Math.floor(random() * items.length)];

    if (value === undefined) {
      throw new Error("Empty choice");
    }

    return value;
  };

  return { pick, random };
}

function splitLines(b: Books, money: Split) {
  return money.flatMap((cents, index) =>
    cents === 0
      ? []
      : [
          handLine(
            b.expense,
            b.general,
            cents > 0 ? "debit" : "credit",
            Math.abs(cents),
            { expense_function: index === 0 ? "program" : "management" },
          ),
          handLine(
            b.bank,
            b.general,
            cents > 0 ? "credit" : "debit",
            Math.abs(cents),
          ),
        ],
  );
}

describe.skipIf(!ADMIN_URL)("Imported journals", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  const committed: CommittedFixtures = {
    tenants: [],
    users: [],
  };

  afterAll(async () => {
    try {
      if (committed.tenants.length) {
        await removeTenantsAndLogins(db, committed);
      }
    } finally {
      await db.end();
    }
  }, 60_000);

  const run = async (check: (b: Books) => Promise<void>) =>
    await inTx(db, async () => {
      await check(await entryBooks(db));
    });

  it("posts gross pay, housing, employer tax, withholding and net cash in two Funds and two functions", async () =>
    await run(async (b) => {
      const tax = await accountFor(db, b.org, "other_liability");

      const file = fileOf(b, [
        {
          ...rent("pay-45"),
          lines: [
            line(2, "cost", 100_000, "A", "P"),
            line(3, "housing", 20_000, "A", "P"),
            line(4, "cost", 7650, "A", "P"),
            line(5, "tax", -22_650),
            line(6, "cash", -105_000),
            line(7, "cost", 80_000, "B", "M"),
            line(8, "cost", 6120, "B", "M"),
            line(9, "tax", -16_120, "B"),
            line(10, "cash", -70_000, "B"),
          ],
        },
      ]);

      const mapping = {
        ...file.mapping,
        accounts: {
          ...file.mapping.accounts,
          tax: tax.id,
          housing: b.expense.id,
        },
      };

      await expect(
        postFile(db, b, { ...file, mapping }),
      ).resolves.toMatchObject({ outcome: "applied", version: 1 });
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      const totals = readRows(
        (
          await db.query(
            `SELECT fund_id,account_id,expense_function,sum(coalesce(debit_amount,-credit_amount))::int AS net FROM private.accounting_entry_lines WHERE tenant_id=$1 GROUP BY 1,2,3`,
            [b.org.tenant],
          )
        ).rows,
      );

      expect(totals).toHaveLength(6);
      expect(totals).toEqual(
        expect.arrayContaining([
          {
            fund_id: b.general,
            account_id: b.expense.id,
            expense_function: "program",
            net: 127_650,
          },
          {
            fund_id: b.general,
            account_id: tax.id,
            expense_function: null,
            net: -22_650,
          },
          {
            fund_id: b.general,
            account_id: b.bank.id,
            expense_function: null,
            net: -105_000,
          },
          {
            fund_id: b.relief,
            account_id: b.expense.id,
            expense_function: "management",
            net: 86_120,
          },
          {
            fund_id: b.relief,
            account_id: tax.id,
            expense_function: null,
            net: -16_120,
          },
          {
            fund_id: b.relief,
            account_id: b.bank.id,
            expense_function: null,
            net: -70_000,
          },
        ]),
      );
      await expect(call(db, b, { action: "mapping" })).resolves.toMatchObject({
        outcome: "mapping",
        version: 1,
        mapping,
        setBy: b.org.finance.user,
      });
    }));

  it("reports every bad row and both Fund differences down to a cent and saves nothing", async () =>
    await run(async (b) => {
      const wrong = {
        ...rent("wrong"),
        lines: [line(4, "cost", 201, "A", "P"), line(5, "cash", -200, "B")],
      };

      const pair = {
        ...rent("pair"),
        lines: [line(6, "cost", 30, "A", "M"), line(7, "cash", -30, "B")],
      };

      const bad = {
        ...rent("bad"),
        lines: [
          line(8, "cost", 100),
          { ...line(9, "cash", -100), fact: "gift", factId: randomUUID() },
        ],
      };

      const imbalances: unknown = expect.arrayContaining([
        expect.objectContaining({
          row: 4,
          reason: "unbalanced",
          difference: 1,
        }),
        expect.objectContaining({
          row: 4,
          reason: "fund_unbalanced",
          difference: 201,
        }),
        expect.objectContaining({
          row: 5,
          reason: "fund_unbalanced",
          difference: -200,
        }),
        expect.objectContaining({
          row: 6,
          reason: "fund_unbalanced",
          difference: 30,
        }),
        expect.objectContaining({
          row: 7,
          reason: "fund_unbalanced",
          difference: -30,
        }),
        expect.objectContaining({
          row: 8,
          reason: "expense_function_needed",
        }),
        expect.objectContaining({ row: 9, reason: "gift_release" }),
      ]);

      await expect(
        postFile(db, b, fileOf(b, [rent(), wrong, pair, bad])),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: imbalances,
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT 1 FROM private.accounting_entries WHERE tenant_id=$1",
            [b.org.tenant],
          )
        ).rowCount,
      ).toBe(0);
    }));

  it("identifies a run across file names, row order and mappings, distinguishes a conflict and keeps the exception on a second rent", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      const concurrent = fileOf(b, [rent("June", 6000)]);
      const proposal = await preview(db, b, concurrent);
      const first = await postFile(db, b, file);
      await expect(
        call(db, b, {
          action: "post",
          file: concurrent,
          preview: readText(proposal.preview),
        }),
      ).resolves.toEqual({ outcome: "stale" });
      const entries = listOf(first.entries);
      const entryId = readText(entries[0]?.entryId);
      await expect(
        postFile(db, b, {
          ...file,
          sha256: "b".repeat(64),
          journals: [{ ...rent(), lines: rent().lines.toReversed() }],
        }),
      ).resolves.toMatchObject({
        outcome: "exact_replay",
        entries: [{ entryId }],
      });
      await expect(
        postFile(db, b, {
          ...file,
          version: 1,
          journals: [rent("June", 6000)],
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [
          { reason: "reference_changed", entryId, differenceKind: "lines" },
        ],
      });
      const other = { ...rent("July") };
      await expect(
        postFile(db, b, fileOf(b, [other]), "Office"),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "same_journal", entryId }],
      });
      await expect(
        postFile(
          db,
          b,
          fileOf(b, [
            {
              ...other,
              separate: [{ entryId }],
              reason: "Rent for the second office",
            },
          ]),
          "Office",
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT 1 FROM private.accounting_entries WHERE tenant_id=$1 AND reason LIKE '%Rent for the second office%'",
            [b.org.tenant],
          )
        ).rowCount,
      ).toBe(1);
      await posted(db, b.org, reversing(entryId));
      await expect(
        postFile(db, b, {
          ...file,
          version: 1,
          journals: [rent("June", 6000)],
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("uses the same identity for an explicit restriction class and the default on the posted line", async () =>
    await run(async (b) => {
      await postFile(db, b, fileOf(b));

      const same = {
        ...rent("Renamed"),
        lines: [
          { ...line(11, "cash", -5000), restriction: "not_applicable" },
          {
            ...line(12, "cost", 3000, "A", "P"),
            restriction: "without_donor_restrictions",
          },
          {
            ...line(13, "cost", 2000, "A", "P"),
            restriction: "without_donor_restrictions",
          },
        ],
      };

      await expect(
        preview(db, b, fileOf(b, [same]), "Another source"),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "same_journal" }],
      });
    }));

  it("keeps generated lookup keys out of the restore fingerprint", async () =>
    await run(async (b) => {
      const entry = idOf(await postFile(db, b, fileOf(b)));
      await role(db, null);

      const { rows } = await db.query(
        `SELECT a.details->>'evidence'=private.accounting_journal_digest(jsonb_build_array(
          to_jsonb(j)-'reference_key'-'first_payment',to_jsonb(i)-'source_key'-'set_at'-'imported_at',
          extract(epoch from i.imported_at),extract(epoch from i.set_at))) AS agrees
          FROM private.accounting_imported_journals j
          JOIN private.accounting_journal_imports i USING(tenant_id,command_id)
          JOIN public.audit_logs a ON a.tenant_id=j.tenant_id AND a.resource_id=j.entry_id::text
         WHERE j.entry_id=$1 AND a.action='accounting_journal_imported'`,
        [entry],
      );

      expect(rows).toEqual([{ agrees: true }]);
    }));

  it("keeps mapping versions, rejects stale choices and detects a broken link after restore", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      await postFile(db, b, file);

      const next = {
        ...file,
        version: 1,
        journals: [rent("July", 6000)],
        mapping: {
          ...file.mapping,
          functions: { P: "management", M: "management" },
        },
      };

      await expect(postFile(db, b, next)).resolves.toMatchObject({
        outcome: "applied",
        version: 2,
      });
      await expect(
        preview(db, b, { ...next, journals: [rent("August", 7000)] }),
      ).resolves.toMatchObject({ outcome: "stale" });
      await expect(faultsIn(db, b.org)).resolves.toEqual([]);
      await behindTheGuards(
        db,
        ["private.accounting_journal_imports"],
        "UPDATE private.accounting_journal_imports SET file_size=file_size+1 WHERE tenant_id=$1 AND version=1",
        [b.org.tenant],
      );
      await expect(faultsIn(db, b.org)).resolves.toMatchObject([
        { fault: "source_differs" },
      ]);
    }));

  it("posts an accrual with its opposite on the next first and refuses a closed turn as a whole", async () =>
    await run(async (b) => {
      const pair = { ...rent(), date: month(-3), reverse: true };
      await expect(postFile(db, b, fileOf(b, [pair]))).resolves.toMatchObject({
        outcome: "applied",
        entries: [{ turnId: anyText }],
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT 1 FROM private.accounting_entries e JOIN private.accounting_entry_lines l ON e.tenant_id=l.tenant_id AND e.id=l.entry_id WHERE e.tenant_id=$1 AND e.entry_date=$2 AND l.account_id=$3 AND l.credit_amount=5000",
            [b.org.tenant, month(-2), b.expense.id],
          )
        ).rowCount,
      ).toBe(1);
      await softClose(db, b.org, month(-4), month(-3), month(-2), LAST);
      await expect(
        postFile(db, b, {
          ...fileOf(b, [{ ...pair, date: month(-2), reference: "next" }]),
          version: 1,
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [
          { turn: false, reason: "period_soft_closed" },
          { turn: true, reason: "period_soft_closed" },
        ],
      });
    }));

  it("refuses a gift even on the reference of a posted journal, and names missing codes by row", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      await postFile(db, b, file);

      const gift = {
        ...rent(),
        lines: [
          line(2, "cost", 5000, "A", "P"),
          { ...line(3, "cash", -5000), fact: "gift", factId: randomUUID() },
        ],
      };

      const reserved: unknown = expect.arrayContaining([
        expect.objectContaining({ row: 3, reason: "gift_release" }),
      ]);

      await expect(
        preview(db, b, { ...file, journals: [gift] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: reserved,
      });

      const unknown = {
        ...rent("not mapped"),
        lines: [
          line(4, "missing", 4000, "A", "P"),
          line(5, "cash", -4000, "missing"),
        ],
      };

      const unknownAccounts: unknown = expect.arrayContaining([
        expect.objectContaining({ row: 4, reason: "account_unknown" }),
        expect.objectContaining({ row: 5, reason: "fund_unknown" }),
      ]);

      await expect(
        preview(db, b, { ...file, version: 1, journals: [unknown] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: unknownAccounts,
      });
    }));

  it("refuses the old preview after a journal was imported and reversed with the same mapping", async () =>
    await run(async (b) => {
      await expect(
        postFile(db, b, fileOf(b, [rent("Other", 1000)])),
      ).resolves.toMatchObject({ outcome: "applied" });
      const file = { ...fileOf(b), version: 1 };
      const plan = await preview(db, b, file);
      const first = await postFile(db, b, file);
      await posted(db, b.org, reversing(idOf(first)));
      await expect(
        call(db, b, { action: "post", file, preview: readText(plan.preview) }),
      ).resolves.toEqual({ outcome: "stale" });
      await expect(postFile(db, b, file)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("keeps one journal when a second check finds the file already posted after a lost answer", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      const plan = await preview(db, b, file);
      const request = { action: "post", file, preview: readText(plan.preview) };

      const lost = lostPosting({
        source,
        file,
        p_preview_sha256: request.preview,
      });

      const first = await call(db, b, request, lost.first.p_command_id);
      expect(first).toMatchObject({ outcome: "applied" });
      const once = await stored(db, b.org);
      const seen = await preview(db, b, file);
      expect(seen).toMatchObject({
        outcome: "exact_replay",
        entries: first.entries,
      });
      const retry = lost.retry({ source, file, p_preview_sha256: "" });
      await expect(
        call(
          db,
          b,
          { ...request, preview: "0".repeat(64) },
          retry.p_command_id,
        ),
      ).resolves.toEqual({ ...first, outcome: "exact_replay" });
      await expect(stored(db, b.org)).resolves.toEqual(once);
    }));

  it("a lost reply, a different request on the same command, and a file mixing an old journal with a new one", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      const plan = await preview(db, b, file);
      const command = randomUUID();
      const request = { action: "post", file, preview: readText(plan.preview) };
      await expect(
        call(db, b, { ...request, preview: "0".repeat(64) }),
      ).resolves.toEqual({ outcome: "stale" });
      const postedFile = await call(db, b, request, command);
      await expect(call(db, b, request, command)).resolves.toEqual({
        ...postedFile,
        outcome: "exact_replay",
      });
      await expect(
        call(db, b, { ...request, file: { ...file, size: 121 } }, command),
      ).resolves.toEqual({ outcome: "semantic_conflict" });
      await expect(
        postFile(db, b, {
          ...file,
          version: 1,
          journals: [rent(), rent("New", 6000)],
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "already_imported" }],
      });
      await expect(
        postFile(db, b, {
          ...file,
          version: 1,
          journals: [rent("New", 6000), rent("New", 7000)],
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "reference_repeated" }],
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT id FROM private.accounting_entries WHERE tenant_id=$1",
            [b.org.tenant],
          )
        ).rowCount,
      ).toBe(1);
    }));

  it("refuses foreign money, control and gift accounts, retired codes and closed Funds together", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      const payable = await accountFor(db, b.org, "payable");
      const giving = await accountFor(db, b.org, "contribution_income");
      await change(db, b.org, retiring(b.org, b.bank));
      await role(db, null);
      await db.query("UPDATE public.funds SET is_active = false WHERE id=$1", [
        b.relief,
      ]);

      const journals = [
        {
          ...rent(),
          lines: [
            { ...line(2, "cost", 6000, "A", "P"), currency: "GBP" },
            line(3, "cash", -6000),
            line(4, "control", 300, "B"),
            line(5, "gift", -300, "B"),
          ],
        },
      ];

      const unavailable: unknown = expect.arrayContaining([
        expect.objectContaining({ row: 2, reason: "currency" }),
        expect.objectContaining({ row: 3, reason: "account_retired" }),
        expect.objectContaining({ row: 4, reason: "control_account" }),
        expect.objectContaining({ row: 4, reason: "fund_closed" }),
        expect.objectContaining({ row: 5, reason: "gift_account" }),
      ]);

      await expect(
        preview(db, b, {
          ...file,
          journals,
          mapping: {
            ...file.mapping,
            accounts: {
              ...file.mapping.accounts,
              control: payable.id,
              gift: giving.id,
            },
          },
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: unavailable,
      });
    }));

  it("keeps mapping and posting with a person in Finance and enforces the second person rule", async () =>
    await run(async (b) => {
      await role(db, null);

      const guards =
        await db.query(`SELECT ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc,'(accounting[.][a-z_]+)','g') AS m) AS required
        FROM pg_proc AS p WHERE p.pronamespace='tenant_guard'::regnamespace AND p.proname='import_accounting_journals'`);

      expect(guards.rows).toEqual([
        { required: ["accounting.manage_setup", "accounting.manage_setup"] },
      ]);

      const who = await staff(db, b.org, "development");
      const file = fileOf(b);
      const plan = await preview(db, b, file);

      for (const action of ["mapping", "post"]) {
        await expect(
          asCaller(db, who, sql, [
            b.org.tenant,
            b.org.entity,
            JSON.stringify({
              source,
              action,
              file,
              preview: readText(plan.preview),
            }),
            randomUUID(),
            randomUUID(),
          ]),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }

      await role(db, null);
      await db.query(
        `INSERT INTO public.contribution_approval_policies (tenant_id,ownership_mode) VALUES ($1,'separation_of_duties') ON CONFLICT (tenant_id) DO UPDATE SET ownership_mode=EXCLUDED.ownership_mode`,
        [b.org.tenant],
      );
      await expect(
        call(db, b, { action: "post", file, preview: readText(plan.preview) }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "second_person_needed" }],
      });
    }));

  it("refuses a debit that would take a restriction below zero, even in the last journal", async () =>
    await inTx(db, async () => {
      const b = await restrictionBooks(db);

      const short = {
        ...rent("School"),
        lines: [
          line(4, "cash", 60_051, "B"),
          {
            ...line(5, "income", -60_051, "B"),
            restriction: WITH,
            restrictionKey: b.food.key,
          },
        ].map((item) => ({ ...item, cents: -item.cents })),
      };

      const file = fileOf(b, [rent(), short]);

      const mapping = {
        ...file.mapping,
        accounts: { ...file.mapping.accounts, income: b.income.id },
      };

      const shortage: unknown = expect.arrayContaining([
        expect.objectContaining({ reason: "restriction_short" }),
      ]);

      await expect(
        postFile(db, b, { ...file, mapping }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: shortage,
      });
      await expect(call(db, b, { action: "mapping" })).resolves.toMatchObject({
        version: 0,
      });

      const first = {
        ...short,
        reference: "first",
        lines: short.lines.map((item) => ({
          ...item,
          cents: Math.sign(item.cents) * 40_000,
        })),
      };

      const last = {
        ...short,
        reference: "last",
        lines: short.lines.map((item) => ({
          ...item,
          row: item.row + 2,
          cents: Math.sign(item.cents) * 30_000,
        })),
      };

      await expect(
        postFile(db, b, { ...file, mapping, journals: [first, last] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "restriction_short", row: 6 }],
      });
      await expect(call(db, b, { action: "mapping" })).resolves.toMatchObject({
        version: 0,
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT 1 FROM private.accounting_entries WHERE tenant_id=$1 AND origin='by_hand'",
            [b.org.tenant],
          )
        ).rowCount,
      ).toBe(0);
    }));

  it("posts the other half of December 31 on January 1 with the opposite sides", async () =>
    await inTx(db, async () => {
      const org = await booksSince(db, 4);
      await behindTheGuards(
        db,
        ["private.accounting_native_preparations"],
        "UPDATE private.accounting_native_preparations SET opening_date=$2 WHERE tenant_id=$1",
        [org.tenant, month(-16)],
      );
      const general = await addFund(db, org);

      const b = {
        org,
        general,
        relief: general,
        bank: await accountFor(db, org, "bank"),
        expense: await accountFor(db, org, "expense"),
      };

      const year = Number(month(0).slice(0, 4));
      const pair = { ...rent(), date: `${year - 1}-12-31`, reverse: true };
      const answer = await postFile(db, b, fileOf(b, [pair]));
      expect(answer).toMatchObject({ outcome: "applied" });
      await role(db, null);

      const found = await db.query(
        "SELECT e.entry_date::text AS day,l.credit_amount::int AS credit FROM private.accounting_entries e JOIN private.accounting_entry_lines l ON e.id=l.entry_id AND e.tenant_id=l.tenant_id WHERE e.id=$1 AND l.account_id=$2",
        [listOf(answer.entries)[0]?.turnId, b.expense.id],
      );

      expect(found.rows).toEqual([{ day: `${year}-01-01`, credit: 5000 }]);
      await expect(faultsIn(db, org)).resolves.toEqual([]);
    }));

  it("requires a matching reimbursement and never books that occurrence a second time", async () =>
    await inTx(db, async () => {
      const org = await longOpenOrg(db);
      const { amountId } = await approvedExpense(db, org);
      await handedOver(db, org, [amountId]);

      const factId = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 5000 }),
      );

      const b = await entryBooks(db, await startedOrg(db, org));

      const journal = {
        ...rent(),
        date: org.today,
        lines: [
          line(2, "cost", 5000, "A", "P"),
          { ...line(3, "cash", -5000), fact: "payment", factId },
        ],
      };

      const oneCentShort = {
        ...journal,
        lines: [
          line(2, "cost", 4999, "A", "P"),
          { ...line(3, "cash", -4999), fact: "payment", factId },
        ],
      };

      await expect(
        preview(db, b, fileOf(b, [oneCentShort])),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ row: 3, reason: "payment_unknown" }],
      });
      const file = fileOf(b, [journal]);
      await expect(
        preview(db, b, { ...file, journals: [{ ...journal, date: LAST }] }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ row: 3, reason: "payment_unknown" }],
      });
      await expect(postFile(db, b, file)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(
        postFile(
          db,
          b,
          {
            ...file,
            journals: [
              { ...journal, reference: "different", reason: "another payment" },
            ],
          },
          "Another",
        ),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "payment_booked" }],
      });
    }));

  it("does not undo journals before the writers that use them", async () =>
    await inTx(db, async () => {
      await expect(
        db.query(sqlOf("rollback_20270357367002_al3702_imported_journals.sql")),
      ).rejects.toMatchObject({
        code: "23514",
        message: "journal_writers_still_installed",
      });
    }));

  it("refuses to undo the writer after a journal was imported", async () =>
    await inTx(db, async () => {
      const migration = "20270357367002_al3702_imported_journals.sql";
      await db.query(undoing(filesFrom(migration)).map(sqlOf).join("\n"));
      await db.query(sqlOf(migration));
      const b = await entryBooks(db);
      idOf(await postFile(db, b, fileOf(b)));
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(
        db.query(sqlOf(`rollback_${migration}`)),
      ).rejects.toMatchObject({
        message: "journals_already_imported",
      });
    }));

  it("keeps the separate decision if someone tries to remove the journal writer", async () =>
    await inTx(db, async () => {
      const migration = "20270357367002_al3702_imported_journals.sql";
      await db.query(undoing(filesFrom(migration)).map(sqlOf).join("\n"));
      await db.query(sqlOf(migration));
      const b = await entryBooks(db);
      const first = await posted(db, b.org, entryOf(b));
      await posted(db, b.org, entryOf(b, { separate: [first] }));
      await role(db, null);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(
        db.query(sqlOf(`rollback_${migration}`)),
      ).rejects.toMatchObject({
        message: "separate_hand_entries_exist",
      });
    }));

  it("keeps the exact bytes and audit of a hand entry across the writer change", async () =>
    await inTx(db, async () => {
      const migration = "20270357367002_al3702_imported_journals.sql";
      await db.query(undoing(filesFrom(migration)).map(sqlOf).join("\n"));
      const b = await entryBooks(db);
      const before = await posted(db, b.org, entryOf(b));
      await posted(db, b.org, reversing(before));
      await db.query(sqlOf(migration));
      const after = await posted(db, b.org, entryOf(b));

      const bytes = await db.query(
        `SELECT e.content::jsonb - 'content_seal' - 'command_id' - 'posted_at' - 'id' AS stable,e.request_sha256,
      e.content = private.native_entry_content(e,(SELECT jsonb_agg(to_jsonb(l) ORDER BY ordinal) FROM private.accounting_entry_lines l WHERE l.tenant_id=e.tenant_id AND l.entry_id=e.id)) AS byte_for_byte,
      a.details - 'command_id' - 'correlation_id' - 'content_sha256' AS audit FROM private.accounting_entries AS e
      JOIN public.audit_logs AS a ON a.tenant_id=e.tenant_id AND a.resource_id=e.id::text AND a.action='accounting_entry_posted'
      WHERE e.id=ANY($1::uuid[])`,
        [[before, after]],
      );

      expect(bytes.rows).toHaveLength(2);
      expect(bytes.rows[0]).toMatchObject({ byte_for_byte: true });
      expect(bytes.rows[0]).toEqual(bytes.rows[1]);
    }));

  it.each(["people", "separate", "gift first", "file first"] as const)(
    "serializes concurrent sessions, %s",
    async (order) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        await db.query("BEGIN");
        const org = await keptBooks(db);

        const b = {
          org,
          general: org.fund,
          relief: org.fund,
          bank: await accountFor(db, org, "bank"),
          expense: await accountFor(db, org, "expense"),
        };

        const person = await staff(db, org, "finance");

        const gift =
          order === "people" || order === "separate"
            ? null
            : await giftIn(db, org, -1);

        if (gift) {
          await decided(db, org, org.fund, NO_WORDS_TO_A_FUND);
        }

        const file = fileOf(
          b,
          gift
            ? [
                {
                  ...rent(),
                  lines: [
                    line(2, "cost", 5000, "A", "P"),
                    { ...line(3, "cash", -5000), fact: "gift", factId: gift },
                  ],
                },
              ]
            : [rent()],
        );

        const first = gift
          ? "0".repeat(64)
          : readText((await preview(db, b, file)).preview);

        const other = { ...b, org: { ...org, finance: person } };

        const secondFile =
          order === "separate"
            ? fileOf(b, [
                {
                  ...rent("other"),
                  separate: [{ entryId: randomUUID() }],
                  reason: "Separate office",
                },
              ])
            : file;

        const second = gift
          ? first
          : readText((await preview(db, other, secondFile)).preview);

        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user, org.admin.user, person.user);
        await Promise.all([s1.query("BEGIN"), s2.query("BEGIN")]);
        const pid = await pidOf(s2);

        const request = (token: string) => ({
          action: "post",
          file,
          preview: token,
        });

        const one =
          order === "gift first"
            ? await released(s1, org)
            : await call(s1, b, request(first));

        const waiting =
          order === "file first"
            ? released(s2, org)
            : call(s2, other, { ...request(second), file: secondFile });

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await s1.query("COMMIT");
        const two = await waiting;
        await s2.query("COMMIT");

        const refused = {
          outcome: "refused",
          problems: [{ reason: "gift_release" }],
        };

        const winner = anyText;

        const expected = {
          separate: [{ outcome: "applied" }, { outcome: "stale" }],
          people: [{ outcome: "applied" }, { outcome: "exact_replay" }],
          "gift first": [winner, refused],
          "file first": [refused, winner],
        };

        expect([one, two]).toMatchObject(expected[order]);
        const gifts = gift ? await postedFor(db, gift) : [];
        expect(gifts).toHaveLength(gift ? 1 : 0);

        expect(
          (
            await db.query(
              "SELECT id FROM private.accounting_entries WHERE tenant_id=$1",
              [org.tenant],
            )
          ).rowCount,
        ).toBe(1);
      } finally {
        await Promise.all([s1.end(), s2.end()]);
        await db.query("ROLLBACK");
      }
    },
    30_000,
  );

  it("keeps the standing offset and the standing principal until both correction chains clear", async () =>
    await run(async (b) => {
      const pair = { ...rent("ACC"), date: month(-3), reverse: true };
      const file = fileOf(b, [pair]);
      const first = await postFile(db, b, file);
      const e = listOf(first.entries)[0];
      const start = readText(e?.entryId);
      const offset = readText(e?.turnId);

      const next = {
        ...fileOf(b, [{ ...pair, lines: rent("ACC", 6000).lines }]),
        version: 1,
      };

      await posted(db, b.org, reversing(start));
      await expect(postFile(db, b, next)).resolves.toMatchObject({
        outcome: "refused",
        problems: [
          { entryId: offset, entryDate: month(-2), entryReference: "ACC" },
        ],
      });
      await posted(db, b.org, reversing(offset));
      await expect(postFile(db, b, next)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("refuses a replay after only the offset was reversed", async () =>
    await run(async (b) => {
      const file = fileOf(b, [{ ...rent(), date: month(-3), reverse: true }]);
      const first = await postFile(db, b, file);
      const e = listOf(first.entries)[0];
      await posted(db, b.org, reversing(readText(e?.turnId)));
      await expect(
        postFile(db, b, { ...file, version: 1 }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ entryId: e?.entryId }],
      });
    }));

  it("follows a reversal of a reversal and links the newest correctable entry", async () =>
    await run(async (b) => {
      const file = fileOf(b);
      const first = await postFile(db, b, file);
      const root = idOf(first);
      const back = await posted(db, b.org, reversing(root));
      const last = await posted(db, b.org, reversing(back));
      await expect(
        postFile(db, b, { ...file, version: 1 }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ entryId: last }],
      });
      await posted(db, b.org, reversing(last));
      await expect(
        postFile(db, b, { ...file, version: 1 }),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("keeps the most recent correction visible after reversing an adjustment", async () =>
    await run(async (b) => {
      const first = await postFile(db, b, fileOf(b));
      const root = idOf(first);

      const adjusted = await posted(db, b.org, {
        ...entryOf(b),
        correction: "adjustment",
        corrects_entry_id: root,
      });

      const last = await posted(db, b.org, reversing(adjusted));
      await expect(
        preview(db, b, { ...fileOf(b, [rent("June", 6000)]), version: 1 }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ entryId: last }],
      });
    }));

  const hand = (b: Books, cents: number, reference = "by hand") =>
    entryOf(b, { reference, lines: spending(b, b.general, cents) });

  const reduce = async (b: Books, id: string, cents: number) =>
    await posted(
      db,
      b.org,
      entryOf(b, {
        correction: "adjustment",
        corrects_entry_id: id,
        reason: "Reduce the expense",
        lines: [
          handLine(b.bank, b.general, "debit", cents),
          handLine(b.expense, b.general, "credit", cents),
        ],
      }),
    );

  const increase = (b: Books, id: string, cents: number) =>
    entryOf(b, {
      correction: "adjustment",
      corrects_entry_id: id,
      lines: spending(b, b.general, cents),
    });

  it(
    "generates short chains of imports, hand entries, corrections and undos in both orders",
    async () =>
      await run(async (b) => {
        for (const left of ["hand", "import"]) {
          for (const right of ["hand", "import"]) {
            for (const action of ["reverse", "adjust", "separate", "replace"]) {
              await db.query("SAVEPOINT chain");

              const first =
                left === "hand"
                  ? await posted(db, b.org, hand(b, 5000, "June"))
                  : idOf(await postFile(db, b, fileOf(b)));

              const before = action === "separate";
              const reference = action === "replace" ? "June" : "B";

              const bookOther = async () =>
                right === "hand"
                  ? await posted(db, b.org, hand(b, 5000, reference))
                  : idOf(
                      await postFile(
                        db,
                        b,
                        fileOf(b, [
                          {
                            ...rent(reference),
                            reason: "Second run",
                            separate: [{ entryId: first }],
                          },
                        ]),
                        "Paychex",
                      ),
                    );

              const held = before ? await bookOther() : null;

              const part =
                action === "adjust"
                  ? await reduce(b, first, 4999)
                  : await posted(db, b.org, reversing(first));

              const second = held ?? (await bookOther());
              const distinct = before && right === "import";

              const bothAllowed =
                distinct ||
                (left === "hand" && right === "hand" && reference !== "June");

              const secondBack = await posted(db, b.org, reversing(second));
              const restored = await posted(db, b.org, reversing(part));
              const check = await previewHand(db, b.org, reversing(secondBack));
              expect(
                check.refusals,
                [left, right, action].join(" "),
              ).toMatchObject(
                bothAllowed
                  ? []
                  : [{ reason: "entry_replaced", entry_id: restored }],
              );

              if (bothAllowed) {
                await posted(db, b.org, reversing(secondBack));
              }

              await role(db, null);

              const { rows } = await db.query(
                "SELECT sum(coalesce(debit_amount,-credit_amount))::int AS spent FROM private.accounting_entry_lines WHERE tenant_id=$1 AND account_id=$2",
                [b.org.tenant, b.expense.id],
              );

              expect(rows).toEqual([{ spent: bothAllowed ? 10_000 : 5000 }]);
              await db.query("ROLLBACK TO SAVEPOINT chain");
            }
          }
        }
      }),
    120_000,
  );

  it("checks both undos again even when both were previewed before posting", async () =>
    await run(async (b) => {
      const reverseRun = async (name: string) => {
        const entry = idOf(
          await postFile(db, b, fileOf(b, [rent(name)]), name),
        );

        return reversing(await posted(db, b.org, reversing(entry)));
      };

      const one = await reverseRun("Office");
      const two = await reverseRun("Field");
      const first = await posting(db, b.org, one);
      const second = await posting(db, b.org, two);
      const restored = readRow(await send(db, b.org, first));
      expect(restored).toMatchObject({ outcome: "applied" });
      await expect(send(db, b.org, second)).resolves.toMatchObject({
        outcome: "refused",
        reason: "entry_replaced",
      });

      const back = await posted(
        db,
        b.org,
        reversing(readText(restored.entry_id)),
      );

      const other = await posted(db, b.org, two);
      await expect(
        previewHand(db, b.org, reversing(back)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "entry_replaced", entry_id: other }],
      });
    }));

  it.each([false, true])(
    "allows a first correction beside an equal amount or a common reference, by hand %s",
    async (byHand) =>
      await run(async (b) => {
        const original = byHand
          ? await posted(db, b.org, hand(b, 5100, "November"))
          : idOf(await postFile(db, b, fileOf(b, [rent("November", 5100)])));

        const other = idOf(
          await postFile(
            db,
            b,
            fileOf(b, [
              {
                ...rent("November"),
                reason: "Card",
                separate: [{ entryId: original }],
              },
            ]),
            "Ramp",
          ),
        );

        const changed = await reduce(b, original, 100);
        const changedAgain = await reduce(b, other, 100);
        const restored = await posted(db, b.org, reversing(changed));
        await posted(db, b.org, reversing(changedAgain));
        await expect(
          previewHand(db, b.org, reversing(restored)),
        ).resolves.toMatchObject({ refusals: [] });
      }),
  );

  it("keeps the first entry of a separate booking even after another correction and verifies it on restore", async () =>
    await run(async (b) => {
      const original = idOf(await postFile(db, b, fileOf(b)));
      const leaf = await reduce(b, original, 100);

      const other = idOf(
        await postFile(
          db,
          b,
          fileOf(b, [
            {
              ...rent("June", 7300),
              reason: "Card",
              separate: [{ entryId: leaf }],
            },
          ]),
          "Ramp",
        ),
      );

      await posted(db, b.org, reversing(leaf));
      await expect(faultsIn(db, b.org)).resolves.toEqual([]);
      await role(db, null);

      const { rows } = await db.query(
        "SELECT separate_from FROM private.accounting_imported_journals WHERE entry_id=$1",
        [other],
      );

      expect(rows).toEqual([{ separate_from: [original] }]);
      await behindTheGuards(
        db,
        ["private.accounting_imported_journals"],
        "UPDATE private.accounting_imported_journals SET separate_from='{}' WHERE entry_id=$1",
        [other],
      );
      await expect(faultsIn(db, b.org)).resolves.toMatchObject([
        { fault: "source_differs" },
      ]);
    }));

  it("allows a first correction to the same amount as a later run", async () =>
    await run(async (b) => {
      const office = idOf(
        await postFile(db, b, fileOf(b, [rent("Office", 5100)])),
      );

      const field = await postFile(db, b, {
        ...fileOf(b, [rent("Field")]),
        version: 1,
      });

      expect(field.outcome).toBe("applied");
      await reduce(b, office, 100);
    }));

  it("only the first correction may bring an estimate to the same amount without asking", async () =>
    await run(async (b) => {
      const estimate = await posted(db, b.org, hand(b, 4000));
      const original = idOf(await postFile(db, b, fileOf(b)));
      const part = await reduce(b, original, 4999);
      const now = await posted(db, b.org, increase(b, estimate, 1000));
      await expect(
        previewHand(db, b.org, reversing(part)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "entry_replaced", entry_id: now }],
      });
      const clear = await reduce(b, part, 1);
      await expect(
        previewHand(db, b.org, increase(b, clear, 5000)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "entry_replaced", entry_id: now }],
      });
    }));

  it.each(["entryId", "turnId"] as const)(
    "two accruals taking turns cannot both restore the %s",
    async (side) =>
      await run(async (b) => {
        const reversePair = async (name: string) => {
          const result = await postFile(
            db,
            b,
            fileOf(b, [{ ...rent(name), date: month(-3), reverse: true }]),
            name,
          );

          const pair = listOf(result.entries)[0];

          const ids = {
            entryId: await posted(
              db,
              b.org,
              reversing(readText(pair?.entryId)),
            ),
            turnId: await posted(db, b.org, reversing(readText(pair?.turnId))),
          };

          return ids[side];
        };

        const first = await reversePair("Office");
        const second = await reversePair("Field");
        const restored = await posted(db, b.org, reversing(first));
        await expect(
          previewHand(db, b.org, reversing(second)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: restored }],
        });
      }),
  );

  async function checkedHand(
    b: Books,
    books: Booking[],
    day: string,
    ref: string,
    money: Split,
  ) {
    const separate = books
      .flatMap((book) =>
        book.day === day &&
        (!ref || !book.ref || book.ref === ref) &&
        sameBill(book.net, money)
          ? [book.latest]
          : [],
      )
      .sort();

    const asked = entryOf(b, {
      entry_date: day,
      reference: ref || null,
      lines: splitLines(b, money),
    });

    await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
      refusals: separate.map((entryId) => ({
        reason: "same_by_hand",
        entry_id: entryId,
      })),
    });

    return { asked, separate };
  }

  const spent = async (b: Books) => {
    await role(db, null);

    const result = await db.query(
      "SELECT sum(coalesce(debit_amount,-credit_amount))::int AS cents FROM private.accounting_entry_lines WHERE tenant_id=$1 AND account_id=$2",
      [b.org.tenant, b.expense.id],
    );

    return readRow(result.rows[0]).cents;
  };

  it.each([9, 15, 17, 23, 41])(
    "checks the ledger against independent random booking chains with seed %i",
    async (seed) =>
      await run(async (b) => {
        const { random, pick } = sequence(seed);
        const days = [LAST, LAST.replace(/01$/u, "15")];
        const books: Booking[] = [];
        const later = month(0);

        for (let step = 0; step < 30; step += 1) {
          const op = pick(
            books.length < 2
              ? ["import", "hand", "import"]
              : [
                  "import",
                  "import",
                  "hand",
                  "reverse",
                  "reverse",
                  "reverse",
                  "reverse",
                  "adjust",
                  "adjust",
                ],
          );

          if (op === "hand" || op === "import") {
            const typed = op === "hand";

            const money = pick<Split>(
              typed
                ? [
                    [5000, 0],
                    [7300, 0],
                    [0, 5000],
                  ]
                : [
                    [5000, 0],
                    [7300, 0],
                    [5000, 0],
                    [0, 5000],
                  ],
            );

            const day = pick(days);
            const from = typed ? "" : pick(["Gusto", "Ramp"]);
            const handRef = seed === 23 || seed === 41 ? "" : "typed";
            const ref = pick(["PR-1", "November", typed ? handRef : day]);
            const paired = !typed && random() < 0.25;

            const original = {
              from,
              day,
              ref,
              paired,
              offset: false,
              original: money,
              last: money,
              net: money,
            };

            if (typed) {
              const { asked, separate } = await checkedHand(
                b,
                books,
                day,
                ref,
                money,
              );

              const root = await posted(
                db,
                b.org,
                separate.length ? { ...asked, separate } : asked,
              );

              books.push({
                ...original,
                root,
                latest: root,
                journal: "",
                separate: new Set(
                  books.flatMap((one) =>
                    separate.includes(one.latest) ? [one.root] : [],
                  ),
                ),
              });
              continue;
            }

            const { blocked, ask } = offer(
              books,
              from,
              ref,
              day,
              money,
              paired,
            );

            const journal = {
              ...rent(ref, money[0] + money[1]),
              date: day,
              reverse: paired,
              lines: money.flatMap((cents, n) =>
                cents === 0
                  ? []
                  : [
                      line(2 + 2 * n, "cost", cents, "A", n === 0 ? "P" : "M"),
                      line(3 + 2 * n, "cash", -cents),
                    ],
              ),
            };

            const file = {
              ...fileOf(b, [journal]),
              version: Number(books.some((one) => one.from === from)),
            };

            const got = await preview(db, b, file, from);
            const problems = listOf(got.problems ?? []);

            if (blocked) {
              const reasons =
                got.outcome === "exact_replay"
                  ? ["already_imported"]
                  : problems.map((problem) => problem?.reason);

              if (!reasons.includes(blocked)) {
                throw new Error(`Expected ${blocked} at step ${step}`);
              }

              continue;
            }

            const shown = new Set(problems.map((problem) => problem?.entryId));

            if (
              got.outcome !== (ask.length ? "refused" : "ready") ||
              shown.size !== ask.length ||
              ask.some((one) => !shown.has(one.latest))
            ) {
              throw new Error(`Unexpected matches at step ${step}`);
            }

            if (ask.length && random() < 0.4) {
              continue;
            }

            const sent = ask.length
              ? {
                  ...journal,
                  reason: "Another event",
                  separate: ask.map((one) => ({ entryId: one.latest })),
                }
              : journal;

            const result = await postFile(
              db,
              b,
              { ...file, journals: [sent] },
              from,
            );

            const root = idOf(result);
            const separate = new Set(ask.map((one) => one.root));

            const runEntry = {
              ...original,
              root,
              latest: root,
              journal: root,
              separate,
            };

            books.push(runEntry);

            if (paired) {
              const turn = readText(listOf(result.entries)[0]?.turnId);
              const net = opposite(money);
              books.push({
                ...runEntry,
                root: turn,
                latest: turn,
                offset: true,
                day: later,
                original: net,
                last: net,
                net,
              });
            }

            continue;
          }

          const book = pick(books);

          const move =
            op === "reverse"
              ? opposite(book.last)
              : pick<Split>([
                  [-100, 0],
                  [100, 0],
                  [2300, 0],
                  [-5000, 5000],
                  opposite(book.net),
                ]);

          if (empty(move)) {
            continue;
          }

          const after: Split = [book.net[0] + move[0], book.net[1] + move[1]];
          const other = conflicts(books, book, after);

          const entry =
            op === "reverse"
              ? reversing(book.latest, { entry_date: later })
              : entryOf(b, {
                  entry_date: later,
                  correction: "adjustment",
                  corrects_entry_id: book.latest,
                  reference: null,
                  lines: splitLines(b, move),
                });

          const found = listOf((await previewHand(db, b.org, entry)).refusals);

          if (other.length) {
            if (
              found.length !== 1 ||
              found[0]?.reason !== "entry_replaced" ||
              !other.some((one) => one.latest === found[0]?.entry_id)
            ) {
              throw new Error(`Expected a refused undo at step ${step}`);
            }

            continue;
          }

          book.latest = await posted(db, b.org, entry);
          book.last = move;
          book.net = after;
        }

        await expect(spent(b)).resolves.toBe(
          books.reduce((sum, book) => sum + book.net[0] + book.net[1], 0),
        );
        await expect(faultsIn(db, b.org)).resolves.toEqual([]);
      }),
    250_000,
  );

  it.each([true, false])(
    "clears 49.00 before recording a separate 50.00 after a refused undo, imported %s",
    async (imported) =>
      await run(async (b) => {
        const first = idOf(await postFile(db, b, fileOf(b)));
        const other = await posted(db, b.org, hand(b, 5000, "Other office"));
        const part = await reduce(b, imported ? first : other, 100);
        await expect(
          previewHand(db, b.org, reversing(part)),
        ).resolves.toMatchObject({
          refusals: [
            {
              reason: "entry_replaced",
              imported,
              entry_id: imported ? other : first,
            },
          ],
        });
        await expect(spent(b)).resolves.toBe(9900);

        const file = {
          ...fileOf(b, [
            {
              ...rent(),
              reason: "Another office",
              separate: [{ entryId: other }],
            },
          ]),
          version: 1,
        };

        const before = await preview(db, b, file);
        expect(before.outcome).toBe(imported ? "refused" : "exact_replay");
        await reduce(b, part, 4900);
        await expect(spent(b)).resolves.toBe(5000);

        if (imported) {
          const reentered = idOf(await postFile(db, b, file));
          const changeId = await reduce(b, reentered, 100);
          await posted(db, b.org, reversing(changeId));
        } else {
          await posted(db, b.org, hand(b, 5000, "Other office"));
        }

        await expect(spent(b)).resolves.toBe(10_000);
        await expect(faultsIn(db, b.org)).resolves.toEqual([]);
      }),
  );

  it("clears a partial correction beside a hand entry with the same reference", async () =>
    await run(async (b) => {
      const original = idOf(await postFile(db, b, fileOf(b)));
      const typed = await posted(db, b.org, hand(b, 7300, "June"));
      const first = await reduce(b, original, 100);
      await expect(
        previewHand(db, b.org, { ...increase(b, first, 50), reference: null }),
      ).resolves.toMatchObject({
        refusals: [
          { reason: "entry_replaced", match: "reference", entry_id: typed },
        ],
      });
      await expect(
        previewHand(db, b.org, reversing(first)),
      ).resolves.toMatchObject({
        refusals: [
          { reason: "entry_replaced", match: "reference", entry_id: typed },
        ],
      });
      await reduce(b, first, 4900);
      await expect(spent(b)).resolves.toBe(7300);
    }));

  it("keeps just the corrected pay and identifies the same reference even on a different day", async () =>
    await run(async (b) => {
      const original = idOf(await postFile(db, b, fileOf(b, [rent(LAST)])));
      const file = { ...fileOf(b, [rent(LAST, 5200)]), version: 1 };
      await expect(preview(db, b, file)).resolves.toMatchObject({
        problems: [{ reason: "reference_changed", entryId: original }],
      });
      const gone = await posted(db, b.org, reversing(original));
      const corrected = idOf(await postFile(db, b, file));
      await expect(spent(b)).resolves.toBe(5200);
      await posted(db, b.org, reversing(corrected));

      const otherDay = idOf(
        await postFile(db, b, {
          ...file,
          journals: [{ ...rent(LAST, 5200), date: LAST.replace(/01$/u, "15") }],
        }),
      );

      await expect(
        previewHand(db, b.org, reversing(gone)),
      ).resolves.toMatchObject({
        refusals: [
          { reason: "entry_replaced", entry_id: otherDay, match: "reference" },
        ],
      });
      await expect(spent(b)).resolves.toBe(5200);
    }));

  it.each([true, false])(
    "gives a way to enter both when the undone booking was imported %s",
    async (imported) =>
      await run(async (b) => {
        const first = imported
          ? idOf(await postFile(db, b, fileOf(b)))
          : await posted(db, b.org, hand(b, 5000));

        const back = await posted(db, b.org, reversing(first));

        const other = idOf(
          await postFile(db, b, fileOf(b, [rent("Other")]), "Paychex"),
        );

        await expect(
          previewHand(db, b.org, reversing(back)),
        ).resolves.toMatchObject({
          refusals: [
            {
              reason: "entry_replaced",
              entry_id: other,
              imported,
              reference: "Other",
            },
          ],
        });

        const fresh = imported
          ? idOf(
              await postFile(db, b, {
                ...fileOf(b, [
                  {
                    ...rent(),
                    reason: "Staff",
                    separate: [{ entryId: other }],
                  },
                ]),
                version: 1,
              }),
            )
          : await posted(db, b.org, hand(b, 5000));

        expect(fresh).not.toBe(first);
      }),
  );

  it("an offset keeps the date of the run when deciding whether its reference says anything", async () =>
    await run(async (b) => {
      const date = month(-2);

      const pair = (amount: number) =>
        fileOf(b, [{ ...rent(date, amount), date, reverse: true }]);

      await postFile(db, b, pair(5000));
      await expect(preview(db, b, pair(7300), "Ramp")).resolves.toMatchObject({
        outcome: "ready",
      });
    }));

  it("finds a named run in the next monthly file and lets a second group with equal pay post separately", async () =>
    await run(async (b) => {
      const one = idOf(await postFile(db, b, fileOf(b, [rent(LAST)])));

      const named = (suffix: string, amount: number) =>
        rent(`${LAST} ${suffix}`, amount);

      const second = idOf(
        await postFile(db, b, {
          ...fileOf(b, [named("Field", 7300)]),
          version: 1,
        }),
      );

      await expect(
        preview(db, b, { ...fileOf(b, [rent(LAST, 7300)]), version: 1 }),
      ).resolves.toMatchObject({
        outcome: "exact_replay",
        entries: [{ entryId: second }],
      });
      const group = named("South", 5000);
      await expect(
        preview(db, b, { ...fileOf(b, [group]), version: 1 }),
      ).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: one }],
      });
      await expect(
        postFile(db, b, {
          ...fileOf(b, [
            { ...group, separate: [{ entryId: one }], reason: "South" },
          ]),
          version: 1,
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(
        preview(db, b, {
          ...fileOf(b, [rent(LAST), rent("next", 8000)]),
          version: 1,
        }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "already_imported", entryId: one }],
      });
    }));

  it.each(["dmy", "mdy", "ymd"] as const)(
    "recognizes the day in the column order %s only",
    async (dateOrder) =>
      await run(async (b) => {
        const [year, monthPart, day] = LAST.split("-");

        const ref = {
          dmy: [day, monthPart, year].join("."),
          mdy: [monthPart, day, year].join("/"),
          ymd: LAST.replaceAll("-", ""),
        }[dateOrder];

        const file = (amount: number, order: string) => {
          const value = fileOf(b, [rent(ref, amount)]);

          return { ...value, mapping: { ...value.mapping, dateOrder: order } };
        };

        await postFile(db, b, file(5000, dateOrder));
        await expect(
          preview(db, b, file(7300, dateOrder), "Ramp"),
        ).resolves.toMatchObject({ outcome: "ready" });
        await expect(
          preview(
            db,
            b,
            file(7300, dateOrder === "ymd" ? "dmy" : "ymd"),
            "Ramp",
          ),
        ).resolves.toMatchObject({ problems: [{ reason: "same_journal" }] });
      }),
  );

  it.each([true, false])(
    "a payment recorded before another was corrected keeps its own booking, booked %s",
    async (booked) =>
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const first = (await approvedExpense(db, org)).amountId;
        const second = (await approvedExpense(db, org)).amountId;
        await handedOver(db, org, [first]);
        await handedOver(db, org, [second]);

        const record = async (claim: string, reference: string) =>
          await recorded(
            db,
            org.finance,
            paying(org, { [claim]: 5000 }, { reference }),
          );

        const one = await record(first, "ACH 77");
        const two = await record(second, "ACH 90");
        const b = await entryBooks(db, await startedOrg(db, org));

        const journal = (factId: string, purpose: string) => ({
          ...rent(purpose),
          date: org.today,
          lines: [
            line(2, "cost", 5000, "A", purpose),
            { ...line(3, "cash", -5000), fact: "payment", factId },
          ],
        });

        const file = fileOf(b, [journal(one, "P")]);
        const other = { ...fileOf(b, [journal(two, "M")]), version: 1 };
        const original = idOf(await postFile(db, b, file));
        const current = booked ? idOf(await postFile(db, b, other)) : null;
        await role(db, null);
        await recorded(db, org.finance, correcting(one));
        const successor = await record(first, "ACH 78");

        const listed = await call(db, b, {
          action: "payments",
          lines: [{ date: org.today, cents: 5000 }],
        });

        const payments = listOf(listed.payments);
        expect(payments.find((p) => p?.id === successor)).toMatchObject({
          entryId: original,
        });
        expect(payments.find((p) => p?.id === two)?.entryId).toBe(
          current ?? undefined,
        );
        expect((await preview(db, b, other)).outcome).toBe(
          booked ? "exact_replay" : "ready",
        );
      }),
  );

  it.each([4999, 0])(
    "adds the undo to what remains after moving a function or reducing pay by %i",
    async (cents) =>
      await run(async (b) => {
        const start = idOf(await postFile(db, b, fileOf(b)));

        const changed = cents
          ? await reduce(b, start, cents)
          : await posted(
              db,
              b.org,
              entryOf(b, {
                reason: "Office staff",
                correction: "adjustment",
                corrects_entry_id: start,
                lines: [
                  {
                    ...handLine(b.expense, b.general, "debit", 5000),
                    expense_function: "management",
                  },
                  handLine(b.expense, b.general, "credit", 5000),
                ],
              }),
            );

        const next = idOf(
          await postFile(db, b, fileOf(b, [rent("New")]), "Paychex"),
        );

        await expect(
          previewHand(db, b.org, reversing(changed)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: next }],
        });
      }),
  );

  it("does not revive a hand entry replaced by an import", async () =>
    await run(async (b) => {
      const first = await posted(db, b.org, hand(b, 5000));
      const back = await posted(db, b.org, reversing(first));
      const other = await posted(db, b.org, hand(b, 5000, "Other"));
      await expect(
        previewHand(db, b.org, reversing(back)),
      ).resolves.toMatchObject({ refusals: [] });
      await posted(db, b.org, reversing(other));
      const next = idOf(await postFile(db, b, fileOf(b)));
      await expect(
        previewHand(db, b.org, reversing(back)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "entry_replaced", entry_id: next }],
      });
    }));

  it.each([false, true])(
    "undo of an undo checks for another standing booking, replacement %s",
    async (later) =>
      await run(async (b) => {
        const first = idOf(await postFile(db, b, fileOf(b)));
        const back = await posted(db, b.org, reversing(first));
        const restored = await posted(db, b.org, reversing(back));
        const cleared = await posted(db, b.org, reversing(restored));
        const other = later ? await posted(db, b.org, hand(b, 5000)) : null;
        await expect(
          previewHand(db, b.org, reversing(cleared)),
        ).resolves.toMatchObject({
          refusals: other
            ? [{ reason: "entry_replaced", entry_id: other }]
            : [],
        });
      }),
  );

  it.each([true, false])(
    "an equal accrual accepted before the correction permits restoring the offset, earlier %s",
    async (earlier) =>
      await run(async (b) => {
        const accrual = { ...rent("A"), date: month(-3), reverse: true };
        const a = await postFile(db, b, fileOf(b, [accrual]));
        const turn = readText(listOf(a.entries)[0]?.turnId);

        const add = async () =>
          await postFile(db, b, {
            ...fileOf(b, [
              {
                ...accrual,
                reference: "B",
                reason: "Other rent",
                separate: earlier
                  ? [{ entryId: idOf(a) }, { entryId: turn }]
                  : [{ entryId: idOf(a) }],
              },
            ]),
            version: 1,
          });

        const second = earlier ? await add() : null;
        const back = await posted(db, b.org, reversing(turn));
        const other = second ?? (await add());
        expect(other.outcome).toBe("applied");
        const offset = readText(listOf(other.entries)[0]?.turnId);
        await expect(
          previewHand(db, b.org, reversing(back)),
        ).resolves.toMatchObject({
          refusals: earlier
            ? []
            : [{ reason: "entry_replaced", entry_id: offset }],
        });
      }),
  );

  it("a date alone does not join two sources and a second run may have a name", async () =>
    await run(async (b) => {
      await postFile(db, b, fileOf(b, [rent(LAST)]));
      const next = fileOf(b, [rent(LAST, 7300)]);
      await expect(preview(db, b, next, "Company card")).resolves.toMatchObject(
        { outcome: "ready" },
      );
      await expect(
        preview(db, b, { ...next, version: 1 }),
      ).resolves.toMatchObject({ problems: [{ reason: "reference_changed" }] });
      await expect(
        postFile(db, b, {
          ...fileOf(b, [rent(`${LAST} Field`, 7300)]),
          version: 1,
        }),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("accepts only the shown matches, even when an ID was reversed or two journals match in the file", async () =>
    await run(async (b) => {
      const first = await posted(db, b.org, hand(b, 5000, "Office"));

      const one = {
        ...rent("One"),
        reason: "New office",
        separate: [{ entryId: first }],
      };

      const file = fileOf(b, [one]);
      await expect(preview(db, b, file)).resolves.toMatchObject({
        outcome: "ready",
      });
      const late = await posted(db, b.org, hand(b, 5000, "Another"));
      await expect(preview(db, b, file)).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: late }],
      });
      await posted(db, b.org, reversing(first));
      await expect(preview(db, b, file)).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: late }],
      });
      const other = { ...one, separate: [{ entryId: late }] };

      const two = {
        ...other,
        reference: "Two",
        lines: [line(4, "cost", 5000, "A", "P"), line(5, "cash", -5000)],
      };

      await expect(
        preview(db, b, fileOf(b, [other, two])),
      ).resolves.toMatchObject({
        problems: [{ reason: "same_journal", row: 4, entryReference: "One" }],
      });
      await expect(
        postFile(
          db,
          b,
          fileOf(b, [
            other,
            { ...two, separate: [{ entryId: late }, { reference: "One" }] },
          ]),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it.each([false, true])(
    "a booked payment remains visible and its journal counts once, two payments %s",
    async (pair) =>
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const payments = [];

        for (const cents of pair ? [5000, 3000] : [5000]) {
          const { amountId } = await approvedExpense(db, org);
          await handedOver(db, org, [amountId]);

          const factId = await recorded(
            db,
            org.finance,
            paying(org, { [amountId]: cents }),
          );

          payments.push({
            ...line(payments.length + 3, "cash", -cents),
            fact: "payment",
            factId,
          });
        }

        const b = await entryBooks(db, await startedOrg(db, org));

        const old = {
          ...rent(),
          date: org.today,
          lines: [line(2, "cost", pair ? 8000 : 5000, "A", "P"), ...payments],
        };

        const entryId = idOf(await postFile(db, b, fileOf(b, [old])));

        const fresh = {
          ...rent("New"),
          lines: [line(5, "cost", 7700, "A", "P"), line(6, "cash", -7700)],
        };

        const original = pair ? old : { ...rent(), date: org.today };
        const file = { ...fileOf(b, [original, fresh]), version: 1 };

        const expected = {
          outcome: "refused",
          problems: [{ reason: "already_imported", entryId }],
        };

        await expect(preview(db, b, file)).resolves.toMatchObject(expected);
        await expect(
          preview(db, b, { ...file, journals: [original] }),
        ).resolves.toMatchObject({
          outcome: "exact_replay",
          entries: [{ entryId }],
        });
        const admin = await tenantAdmin(db, b.org);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role='development' WHERE id=$1",
          [admin.assignment],
        );
        await expect(
          asCaller(db, admin, sql, [
            org.tenant,
            org.entity,
            JSON.stringify({
              source,
              action: "preview",
              file: {
                ...file,
                journals: [
                  {
                    ...rent(),
                    date: org.today,
                    lines: [
                      line(2, "cost", pair ? 8000 : 5000, "A", "P"),
                      ...payments.map(({ row, cents }) =>
                        line(row, "cash", cents),
                      ),
                    ],
                  },
                  fresh,
                ],
              },
            }),
            randomUUID(),
            randomUUID(),
          ]),
        ).resolves.toMatchObject({ ok: true, rows: [{ r: expected }] });
      }),
  );

  it("shows a payment already booked even if the bank export changes the function", async () =>
    await inTx(db, async () => {
      const org = await longOpenOrg(db);
      const { amountId } = await approvedExpense(db, org);
      await handedOver(db, org, [amountId]);

      const factId = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 5000 }),
      );

      const b = await entryBooks(db, await startedOrg(db, org));
      const payment = { ...line(3, "cash", -5000), fact: "payment", factId };

      const paid = {
        ...rent(),
        date: org.today,
        lines: [line(2, "cost", 5000, "A", "P"), payment],
      };

      const entryId = idOf(await postFile(db, b, fileOf(b, [paid])));
      await expect(
        call(db, b, {
          action: "payments",
          lines: [{ date: org.today, cents: 5000 }],
        }),
      ).resolves.toMatchObject({
        payments: [{ id: factId, entryId, entryReference: "June" }],
      });
      await expect(
        postFile(
          db,
          b,
          fileOf(b, [
            {
              ...paid,
              reference: "Bank",
              lines: [line(2, "cost", 5000, "A", "M"), payment],
            },
          ]),
          "Bank export",
        ),
      ).resolves.toMatchObject({
        problems: [{ reason: "payment_booked", entryId }],
      });
    }));

  it.each([["ACH 78"], ["ACH 78", "ACH 79"], ["ACH 78", "ACH 77"]])(
    "carries corrected payments through %s to the first booking",
    async (...references) =>
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const early = await dayIn(db, ZONE, -2);

        const a = (await approvedExpense(db, org, { incurredOn: early }))
          .amountId;

        const bId = (await approvedExpense(db, org, { incurredOn: early }))
          .amountId;

        await handedOver(db, org, [a]);
        await handedOver(db, org, [bId]);

        let id = await recorded(
          db,
          org.finance,
          paying(
            org,
            { [a]: 5000 },
            { reference: "ACH 77", happenedOn: early },
          ),
        );

        const b = await entryBooks(db, await startedOrg(db, org));

        const paid = (date: string, reference: string) => ({
          ...rent(reference),
          date,
          lines: [
            line(2, "cost", 5000, "A", "P"),
            { ...line(3, "cash", -5000), fact: "payment", factId: id },
          ],
        });

        const first = idOf(
          await postFile(db, b, fileOf(b, [paid(early, "First")])),
        );

        for (const reference of ["ACH 77", ...references]) {
          await role(db, null);
          await recorded(db, org.finance, correcting(id));
          id = await recorded(
            db,
            org.finance,
            paying(org, { [bId]: 5000 }, { reference }),
          );
        }

        const file = { ...fileOf(b, [paid(org.today, "Last")]), version: 1 };
        await expect(postFile(db, b, file)).resolves.toMatchObject({
          problems: [{ reason: "payment_booked", entryId: first }],
        });

        const back = await posted(
          db,
          org,
          reversing(first, { entry_date: org.today }),
        );

        const last = idOf(await postFile(db, b, file));
        await expect(
          previewHand(db, org, reversing(back, { entry_date: org.today })),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: last }],
        });
      }),
  );

  it.each(["source", "reference", "lines", "by hand"])(
    "refuses to revive a run replaced by %s",
    async (match) =>
      await run(async (b) => {
        const first = idOf(await postFile(db, b, fileOf(b)));
        const back = await posted(db, b.org, reversing(first));
        const sameSource = match !== "reference";

        const differentDate = { ...rent("June", 6000), date: month(-2) };

        const sameDay =
          match === "reference" ? rent("June", 5001) : rent("June again");

        const file = {
          ...fileOf(b, [match === "source" ? differentDate : sameDay]),
          version: sameSource ? 1 : 0,
        };

        const next =
          match === "by hand"
            ? await posted(db, b.org, hand(b, 5000))
            : idOf(
                await postFile(db, b, file, sameSource ? source : "Paychex"),
              );

        await expect(
          previewHand(db, b.org, reversing(back)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: next }],
        });
        await posted(db, b.org, reversing(next));
        await expect(
          previewHand(db, b.org, reversing(back)),
        ).resolves.toMatchObject({ refusals: [] });
      }),
  );

  it("keeps both directions of a pair confirmed in one file", async () =>
    await run(async (b) => {
      const journal = rent();

      const pair = await postFile(
        db,
        b,
        fileOf(b, [
          journal,
          {
            ...rent("Other"),
            reason: "Two offices",
            separate: [{ reference: journal.reference }],
            lines: [line(4, "cost", 5000, "A", "P"), line(5, "cash", -5000)],
          },
        ]),
      );

      expect(pair.outcome).toBe("applied");

      for (const item of listOf(pair.entries)) {
        const back = await posted(
          db,
          b.org,
          reversing(readText(item?.entryId)),
        );

        await posted(db, b.org, reversing(back));
      }

      await expect(faultsIn(db, b.org)).resolves.toEqual([]);
    }));

  it("requires a separate answer for an adjusting entry, even twice in a file", async () =>
    await run(async (b) => {
      const one = {
        ...rent(),
        kind: "adjusting",
        reason: "Year-end accrual of wages",
      };

      const two = {
        ...one,
        reference: "Second",
        lines: [line(4, "cost", 5000, "A", "P"), line(5, "cash", -5000)],
      };

      const refusal = {
        outcome: "refused",
        problems: [{ reason: "same_journal" }],
      };

      await expect(
        preview(db, b, fileOf(b, [one, two])),
      ).resolves.toMatchObject(refusal);
      await expect(
        preview(
          db,
          b,
          fileOf(b, [
            one,
            { ...two, separate: [{ reference: one.reference }] },
          ]),
        ),
      ).resolves.toMatchObject({ outcome: "ready" });

      const id = await posted(db, b.org, {
        ...hand(b, 5000),
        entry_kind: one.kind,
        reason: one.reason,
      });

      await expect(preview(db, b, fileOf(b, [one]))).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: id }],
      });

      const missingReason: unknown = expect.arrayContaining([
        expect.objectContaining({ reason: "reason_missing" }),
      ]);

      await expect(
        preview(db, b, fileOf(b, [{ ...rent(), separate: [{ entryId: id }] }])),
      ).resolves.toMatchObject({
        problems: missingReason,
      });
      const file = fileOf(b, [{ ...one, separate: [{ entryId: id }] }]);
      const plan = await preview(db, b, file);
      const late = await posted(db, b.org, hand(b, 5000, "third office"));
      await expect(
        call(db, b, { action: "post", file, preview: readText(plan.preview) }),
      ).resolves.toEqual({ outcome: "stale" });
      await expect(
        postFile(
          db,
          b,
          fileOf(b, [
            { ...one, separate: [{ entryId: id }, { entryId: late }] },
          ]),
        ),
      ).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it.each([1, 2])(
    "compares what stands after %i adjustments by hand",
    async (count) =>
      await run(async (b) => {
        let id = await posted(db, b.org, hand(b, 6000));

        for (let n = 0; n < count; n += 1) {
          id = await reduce(b, id, 1000 / count);
        }

        await expect(preview(db, b, fileOf(b))).resolves.toMatchObject({
          problems: [{ reason: "same_journal", entryId: id }],
        });
        await expect(
          preview(db, b, fileOf(b, [rent("June", 6000)])),
        ).resolves.toMatchObject({ outcome: "ready" });
      }),
  );

  it("shows a matching day and reference a cent away, but keeps other days and two distinct halves apart", async () =>
    await run(async (b) => {
      await posted(db, b.org, {
        ...hand(b, 5000, "June"),
        entry_date: month(-2),
      });
      await posted(db, b.org, hand(b, 2000, "PR-42"));
      await posted(db, b.org, hand(b, 3000, "PR-42"));
      await expect(
        preview(db, b, fileOf(b, [rent("PR-42")])),
      ).resolves.toMatchObject({
        problems: [{ reason: "same_journal" }, { reason: "same_journal" }],
      });
      await expect(preview(db, b, fileOf(b))).resolves.toMatchObject({
        outcome: "ready",
      });
      const id = await posted(db, b.org, hand(b, 5001, " JUNE "));
      await expect(preview(db, b, fileOf(b))).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: id }],
      });
    }));

  it("names the earlier month and shows the balance to clear after a partial correction", async () =>
    await run(async (b) => {
      const id = idOf(await postFile(db, b, fileOf(b)));

      const file = {
        ...fileOf(b, [{ ...rent(), date: month(-2) }]),
        version: 1,
      };

      await expect(preview(db, b, file)).resolves.toMatchObject({
        problems: [
          { reason: "reference_changed", differenceKind: "date", entryId: id },
        ],
      });
      const last = await reduce(b, id, 1000);

      const balance: unknown = expect.arrayContaining([
        expect.objectContaining({ accountId: b.bank.id, cents: -4000 }),
        expect.objectContaining({ accountId: b.expense.id, cents: 4000 }),
      ]);

      await expect(preview(db, b, file)).resolves.toMatchObject({
        problems: [
          {
            reason: "correction_stands",
            entryId: last,
            balance,
          },
        ],
      });
      await reduce(b, last, 4000);
      await expect(preview(db, b, file)).resolves.toMatchObject({
        outcome: "ready",
      });
    }));

  it.each(["reference", "claim", "transfer before", "transfer after"] as const)(
    "distinguishes a single sign from the same transfer by %s",
    async (scenario) =>
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const first = (await approvedExpense(db, org)).amountId;
        await handedOver(db, org, [first]);
        const split = scenario === "claim";

        const second = split
          ? first
          : (await approvedExpense(db, org, {}, await claimantFor(db, org)))
              .amountId;

        if (!split) {
          await handedOver(db, org, [second]);
        }

        const amount = split ? 2000 : 5000;

        const other = {
          reference: 3100,
          claim: 1500,
          "transfer before": 5000,
          "transfer after": 5000,
        }[scenario];

        const ref = scenario === "reference" ? "Zelle" : "ACH 77";

        const pay = async (claim: string, cents: number, reference: string) =>
          await recorded(
            db,
            org.finance,
            paying(org, { [claim]: cents }, { reference }),
          );

        const journal = (factId: string, cents: number, name: string) => ({
          ...rent(name),
          date: org.today,
          lines: [
            line(2, "cost", cents, "A", name),
            { ...line(3, "cash", -cents), fact: "payment", factId },
          ],
        });

        const payment = await pay(first, amount, ref);
        const b = await entryBooks(db, await startedOrg(db, org));

        const booked = idOf(
          await postFile(db, b, fileOf(b, [journal(payment, amount, "P")])),
        );

        await role(db, null);

        const early =
          scenario === "transfer before" ? await pay(second, other, ref) : null;

        await recorded(db, org.finance, correcting(payment));
        const possible = other !== amount;

        if (possible) {
          await pay(first, amount, split ? "ACH 78" : ref);
        }

        const id = early ?? (await pay(second, other, split ? "ACH 90" : ref));

        const lookup = (cents: number) =>
          call(db, b, {
            action: "payments",
            lines: [{ date: org.today, cents }],
          });

        await expect(lookup(amount)).resolves.toMatchObject({
          payments: [{ entryId: booked, possible: false }],
        });
        await expect(lookup(other)).resolves.toMatchObject({
          payments: [{ id, entryId: booked, possible }],
        });
        const bank = journal(id, other, "M");
        await expect(
          postFile(db, b, fileOf(b, [bank]), "Card"),
        ).resolves.toMatchObject({
          outcome: "refused",
          problems: [{ reason: "payment_booked", entryId: booked }],
        });

        const confirmed = {
          ...bank,
          reason: "Second payment",
          separate: [{ entryId: booked }],
        };

        await expect(
          postFile(db, b, fileOf(b, [confirmed]), "Card"),
        ).resolves.toMatchObject({ outcome: possible ? "applied" : "refused" });
        await expect(spent(b)).resolves.toBe(
          {
            reference: 8100,
            claim: 3500,
            "transfer before": 5000,
            "transfer after": 5000,
          }[scenario],
        );
      }),
  );

  it.each([
    [4000, "ACH 77"],
    [5000, "new number"],
    [5000, "ACH 77"],
  ] as const)(
    "holds a corrected payment across claims by %i cents or %s",
    async (cents, reference) =>
      await inTx(db, async () => {
        const org = await longOpenOrg(db);
        const one = await approvedExpense(db, org);
        const two = await approvedExpense(db, org);
        await handedOver(db, org, [one.amountId]);
        await handedOver(db, org, [two.amountId]);

        const first = await recorded(
          db,
          org.finance,
          paying(org, { [one.amountId]: 5000 }, { reference: "ACH 77" }),
        );

        const b = await entryBooks(db, await startedOrg(db, org));

        const paid = (factId: string, amount: number, purpose: string) => ({
          ...rent(purpose),
          date: org.today,
          lines: [
            line(2, "cost", amount, "A", purpose),
            { ...line(3, "cash", -amount), fact: "payment", factId },
          ],
        });

        const id = idOf(
          await postFile(db, b, fileOf(b, [paid(first, 5000, "P")])),
        );

        await role(db, null);
        await recorded(db, org.finance, correcting(first));

        const next = await recorded(
          db,
          org.finance,
          paying(org, { [two.amountId]: cents }, { reference }),
        );

        const file = { ...fileOf(b, [paid(next, cents, "M")]), version: 1 };

        const possible = cents !== 5000 || reference !== "ACH 77";

        const ask = {
          action: "payments",
          lines: [
            { date: org.today, cents },
            { date: org.today, cents: 100 },
          ],
        };

        await expect(preview(db, b, file)).resolves.toMatchObject({
          problems: [{ reason: "payment_booked", entryId: id }],
        });
        await expect(call(db, b, ask)).resolves.toMatchObject({
          outcome: "payments",
          payments: [{ id: next, entryId: id, possible }],
        });

        const confirmed = {
          ...file,
          journals: [
            {
              ...paid(next, cents, "M"),
              reason: "Distinct claim",
              separate: [{ entryId: id }],
            },
          ],
        };

        await expect(preview(db, b, confirmed)).resolves.toMatchObject({
          outcome: possible ? "ready" : "refused",
        });
        await db.query("SAVEPOINT confirmed");
        const choice = await postFile(db, b, confirmed);
        const owner = possible ? idOf(choice) : id;
        await expect(call(db, b, ask)).resolves.toMatchObject({
          payments: [{ id: next, entryId: owner, possible: false }],
        });
        await db.query("ROLLBACK TO SAVEPOINT confirmed");

        const reverse = (entryId: string) =>
          reversing(entryId, { entry_date: org.today });

        const back = await posted(db, b.org, reverse(id));
        await expect(call(db, b, ask)).resolves.toMatchObject({
          payments: [{ id: next, reference, date: org.today, cents }],
        });
        const replacement = idOf(await postFile(db, b, file));
        await expect(
          previewHand(db, b.org, reverse(back)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: replacement }],
        });
        const gone = await posted(db, b.org, reverse(replacement));
        const backAgain = await posted(db, b.org, reverse(back));
        await expect(
          previewHand(db, b.org, reverse(gone)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: backAgain }],
        });
      }),
  );

  it("hides recorded payments from administrators without reimbursements", async () =>
    await run(async (b) => {
      const admin = await tenantAdmin(db, b.org);
      await role(db, null);
      await db.query(
        "UPDATE authz.memberships SET staff_role='development' WHERE id=$1",
        [admin.assignment],
      );

      const answer = await asCaller(db, admin, sql, [
        b.org.tenant,
        b.org.entity,
        JSON.stringify({
          action: "payments",
          lines: [{ date: LAST, cents: 5000 }],
        }),
        randomUUID(),
        randomUUID(),
      ]);

      expect(answer).toMatchObject({
        ok: true,
        rows: [{ r: { outcome: "payments_hidden" } }],
      });
    }));

  it("compares case, spaces and Unicode forms and asks about a different source", async () =>
    await run(async (b) => {
      const first = await postFile(db, b, fileOf(b, [rent("PR-42 Février")]));
      const id = idOf(first);

      for (const [ref, from] of [
        ["pr-42 février", source],
        ["PR-42  Février", source],
        ["PR-42 Février".normalize("NFD"), source],
        ["PR-42\u00A0Février", source],
        ["ＰＲ-42 Février", source],
        ["PR-42 Février", "Gusto  payroll"],
        ["PR-42 Février", "Gusto\u00A0payroll"],
        ["PR-42 Février", "Gusto"],
      ] as const) {
        await expect(
          preview(
            db,
            b,
            {
              ...fileOf(b, [rent(ref, 5001)]),
              version: from === "Gusto" ? 0 : 1,
            },
            from,
          ),
        ).resolves.toMatchObject({
          outcome: "refused",
          problems: [
            {
              entryId: id,
              reason: from === "Gusto" ? "same_journal" : "reference_changed",
            },
          ],
        });
      }

      await expect(
        call(db, b, { action: "mapping", source: "GUSTO  PAYROLL" }),
      ).resolves.toMatchObject({ version: 1 });
      await expect(readEntry(db, b.org, id)).resolves.toMatchObject({
        reference: "PR-42 Février",
        journal_import: { source, version: 1, imported_at: anyText },
      });
      await expect(call(db, b, { action: "sources" })).resolves.toMatchObject({
        outcome: "sources",
        sources: [source],
      });
    }));

  it("refuses two withdrawals that together overdraw a retired account", async () =>
    await run(async (b) => {
      const added = readRow(
        await change(
          db,
          b.org,
          adding(b.org, {
            p_chart_role: "other_asset",
            p_number: "1595",
            p_name: "Advances to staff",
          }),
        ),
      );

      const owed = { id: readText(added.account_id), revision: 1 };
      const debt = await accountFor(db, b.org, "other_liability");

      const build = (journals: JsonObject[], version: number) => {
        const file = fileOf(b, journals);

        return {
          ...file,
          version,
          mapping: {
            ...file.mapping,
            accounts: { owed: owed.id, debt: debt.id },
          },
        };
      };

      await expect(
        postFile(
          db,
          b,
          build(
            [
              {
                ...rent("a"),
                lines: [line(2, "owed", 5000), line(3, "debt", -5000)],
              },
            ],
            0,
          ),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
      await expect(
        change(db, b.org, retiring(b.org, owed)),
      ).resolves.toMatchObject({ outcome: "applied" });

      const out = (ref: string, row: number) => ({
        ...rent(ref),
        reason: "separate bill",
        lines: [line(row, "debt", 5000), line(row + 1, "owed", -5000)],
      });

      const retired: unknown = expect.arrayContaining([
        expect.objectContaining({ reason: "account_retired", row: 5 }),
      ]);

      await expect(
        postFile(db, b, build([out("p1", 2), out("p2", 4)], 1)),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: retired,
      });
      await expect(
        postFile(db, b, build([out("p1", 2)], 1)),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("requires the old payment chain to clear before its replacement", async () =>
    await inTx(db, async () => {
      const org = await longOpenOrg(db);
      const { amountId } = await approvedExpense(db, org);
      await handedOver(db, org, [amountId]);

      const factId = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 5000 }),
      );

      const b = await entryBooks(db, await startedOrg(db, org));

      const paid = (ref: string, id: string, cents: number) => ({
        ...rent(ref),
        date: org.today,
        lines: [
          line(2, "cost", cents, "A", "P"),
          { ...line(3, "cash", -cents), fact: "payment", factId: id },
        ],
      });

      const file = fileOf(b, [paid("one", factId, 5000)]);
      await expect(
        call(db, b, {
          action: "payments",
          lines: [{ date: org.today, cents: 5000 }],
        }),
      ).resolves.toMatchObject({
        outcome: "payments",
        payments: [{ id: factId }],
      });
      const first = await postFile(db, b, file);
      const back = (id: string) => reversing(id, { entry_date: org.today });

      const r = await posted(db, b.org, back(idOf(first)));

      const last = await posted(db, b.org, back(r));
      await expect(
        postFile(db, b, { ...file, version: 1 }),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ entryId: last }],
      });
      await role(db, null);
      await recorded(db, org.finance, correcting(factId));

      const next = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 4000 }, { reference: "second" }),
      );

      const replacement = {
        ...fileOf(b, [paid("two", next, 4000)]),
        version: 1,
      };

      await expect(postFile(db, b, replacement)).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "payment_booked", entryId: last }],
      });
      await posted(db, b.org, back(last));
      await expect(postFile(db, b, replacement)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("finds the booked payment even beside a fresh payment and a similar journal", async () =>
    await inTx(db, async () => {
      const org = await longOpenOrg(db);
      const { amountId } = await approvedExpense(db, org);
      await handedOver(db, org, [amountId]);

      const old = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 5000 }),
      );

      const fresh = await recorded(
        db,
        org.finance,
        paying(org, { [amountId]: 2000 }, { reference: "another" }),
      );

      const b = await entryBooks(db, await startedOrg(db, org));

      const booked = await postFile(
        db,
        b,
        fileOf(b, [
          {
            ...rent("one"),
            date: org.today,
            lines: [
              line(2, "cost", 5000, "A", "P"),
              { ...line(3, "cash", -5000), fact: "payment", factId: old },
            ],
          },
        ]),
      );

      const entryId = listOf(booked.entries)[0]?.entryId;
      const similar = { ...rent("two", 7000), date: org.today };
      await expect(
        postFile(db, b, fileOf(b, [similar]), "Other"),
      ).resolves.toMatchObject({ outcome: "applied" });

      const combined = {
        ...similar,
        reason: "two other transfers",
        lines: [
          line(2, "cost", 7000, "A", "P"),
          { ...line(3, "cash", -5000), fact: "payment", factId: old },
          { ...line(4, "cash", -2000), fact: "payment", factId: fresh },
        ],
      };

      await expect(
        preview(db, b, fileOf(b, [combined]), "Third"),
      ).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "payment_booked", entryId }],
      });
    }));

  it.each([
    { first: null, next: null },
    { first: null, next: "INV-204" },
    { first: "INV-204", next: null },
  ])(
    "checks the same bill by hand with references $first then $next",
    async ({ first, next }) =>
      await run(async (b) => {
        const id = await posted(db, b.org, entryOf(b, { reference: first }));
        const asked = entryOf(b, { reference: next });
        await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
          refusals: [{ reason: "same_by_hand", entry_id: id }],
        });
        await posted(db, b.org, { ...asked, separate: [id] });
      }),
  );

  it("checks a hand entry with no reference against a file and a file against an unreferenced hand entry", async () =>
    await run(async (b) => {
      const first = idOf(await postFile(db, b, fileOf(b)));
      const asked = { ...hand(b, 5000), reference: null };
      await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
        refusals: [{ reason: "same_by_hand", entry_id: first }],
      });
      await posted(db, b.org, reversing(first));
      const second = await posted(db, b.org, asked);
      await expect(
        preview(db, b, fileOf(b, [rent("May")]), "Another"),
      ).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: second }],
      });
    }));

  it.each(["INV-204", null])(
    "refuses to reinstate a hand entry replaced by hand with reference %s",
    async (reference) =>
      await run(async (b) => {
        const asked = entryOf(b, { reference });
        const first = await posted(db, b.org, asked);
        const back = await posted(db, b.org, reversing(first));
        const replacement = await posted(db, b.org, asked);
        await expect(
          previewHand(db, b.org, reversing(back)),
        ).resolves.toMatchObject({
          refusals: [{ reason: "entry_replaced", entry_id: replacement }],
        });
      }),
  );

  it.each(["function", "region"])(
    "checks the same bill after changing its %s, with and without a reference",
    async (choice) =>
      await run(async (b) => {
        await confirmNativePolicy(db, b.org, {
          foreign_activity_location: "where_the_work_was_done",
        });
        const first = await posted(db, b.org, entryOf(b));

        const classification =
          choice === "function"
            ? { expense_function: "management" }
            : { activity_region: "europe" };

        for (const reference of ["INV-204", null]) {
          const again = entryOf(b, {
            reference,
            lines: [
              handLine(b.expense, b.general, "debit", 12_500, classification),
              handLine(b.bank, b.general, "credit", 12_500),
            ],
          });

          await expect(previewHand(db, b.org, again)).resolves.toMatchObject({
            refusals: [{ reason: "same_by_hand", entry_id: first }],
          });
        }
      }),
  );

  it.each(["check", "restore"])(
    "compares randomized bills by hand and file after a change of function or region at %s",
    async (action) =>
      await run(async (b) => {
        await confirmNativePolicy(db, b.org, {
          foreign_activity_location: "where_the_work_was_done",
        });
        const { pick } = sequence(361);

        for (const route of ["hand to hand", "file to hand", "hand to file"]) {
          for (const changed of ["function", "region"]) {
            for (const missing of [false, true]) {
              await db.query("SAVEPOINT history");
              const firstByFile = route === "file to hand";
              const againByFile = route === "hand to file";
              const amount = pick([12_500, 7700, 100_000, 1305]);
              const ref = pick(["INV-204", "Office rent", "Utilities"]);
              const reference = missing ? null : ref;
              const file = fileOf(b, [rent(ref, amount)]);

              const first = firstByFile
                ? idOf(await postFile(db, b, file))
                : await posted(
                    db,
                    b.org,
                    entryOf(b, {
                      reference,
                      lines: spending(b, b.general, amount),
                    }),
                  );

              const purpose = changed === "function" ? "management" : "program";

              const region =
                changed === "region"
                  ? pick(["europe", "south_asia"])
                  : "united_states";

              const asked = entryOf(b, {
                reference,
                lines: [
                  handLine(b.expense, b.general, "debit", amount, {
                    expense_function: purpose,
                    activity_region: region,
                  }),
                  handLine(b.bank, b.general, "credit", amount),
                ],
              });

              const another = fileOf(b, [
                {
                  ...rent(ref, amount),
                  lines: [
                    {
                      ...line(
                        2,
                        "cost",
                        amount,
                        "A",
                        purpose === "program" ? "P" : "M",
                      ),
                      region,
                    },
                    line(3, "cash", -amount),
                  ],
                },
              ]);

              const path = [route, changed, reference, amount].join(" ");

              const check = async () => {
                if (action === "restore") {
                  const back = await posted(db, b.org, reversing(first));

                  const replacement = againByFile
                    ? idOf(await postFile(db, b, another))
                    : await posted(db, b.org, asked);

                  const result = await previewHand(db, b.org, reversing(back));

                  return {
                    found: result.refusals,
                    answer: { reason: "entry_replaced", entry_id: replacement },
                  };
                }

                if (againByFile) {
                  const result = await preview(db, b, another);

                  return {
                    found: result.problems,
                    answer: { reason: "same_journal", entryId: first },
                  };
                }

                const result = await previewHand(db, b.org, asked);

                return {
                  found: result.refusals,
                  answer: { reason: "same_by_hand", entry_id: first },
                };
              };

              const { found, answer } = await check();
              expect.soft(found, path).toMatchObject([answer]);
              await expect(spent(b)).resolves.toBe(amount);
              await db.query("ROLLBACK TO SAVEPOINT history");
            }
          }
        }
      }),
    120_000,
  );

  const restrictedIncome = async () => {
    const b = await restrictionBooks(db);
    const wells = await decideTerms(db, b.org, b.general, "Wells", "purpose");
    const free = "without_donor_restrictions";

    await posted(
      db,
      b.org,
      entryWith(b, {
        reference: "Gift",
        entry_date: LAST,
        lines: [
          handLine(b.bank, b.general, "debit", 12_500),
          handLine(b.income, b.general, "credit", 12_500, {
            donor_restriction: free,
          }),
        ],
      }),
    );

    const move = (key: string, amount: number, reference: string | null) =>
      entryWith(b, {
        entry_date: LAST,
        reference,
        lines: [
          handLine(b.income, b.general, "debit", amount, {
            donor_restriction: free,
          }),
          handLine(b.income, b.general, "credit", amount, {
            donor_restriction: WITH,
            restriction_key: key,
          }),
        ],
      });

    const throughFile = (key: string, amount: number) => {
      const file = fileOf(b, [
        {
          ...rent("MOVE-1"),
          lines: [
            { ...line(2, "income", amount), restriction: free },
            {
              ...line(3, "income", -amount),
              restriction: WITH,
              restrictionKey: key,
            },
          ],
        },
      ]);

      return {
        ...file,
        mapping: { ...file.mapping, accounts: { income: b.income.id } },
      };
    };

    return { b, wells, move, throughFile };
  };

  it("asks before moving the same nine dollars to restricted income twice", async () =>
    await inTx(db, async () => {
      const { b, wells, move, throughFile } = await restrictedIncome();
      const asked = move(wells.key, 900, "MOVE-1");
      const first = await posted(db, b.org, asked);

      await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
        refusals: [{ reason: "same_by_hand", entry_id: first }],
      });

      await expect(
        preview(db, b, throughFile(wells.key, 900)),
      ).resolves.toMatchObject({
        problems: [{ reason: "same_journal", entryId: first }],
      });
    }));

  it("refuses to restore a nine dollar move to restricted income beside its replacement", async () =>
    await inTx(db, async () => {
      const { b, wells, move } = await restrictedIncome();
      const asked = move(wells.key, 900, "MOVE-1");
      const first = await posted(db, b.org, asked);
      const back = await posted(db, b.org, reversing(first));
      const second = await posted(db, b.org, asked);

      await expect(
        previewHand(db, b.org, reversing(back)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "entry_replaced", entry_id: second }],
      });
    }));

  it.each(["check", "restore"])(
    "compares random moves by restriction and worker at %s",
    async (action) =>
      await inTx(db, async () => {
        const { b, wells, move, throughFile } = await restrictedIncome();
        const { org, general, income } = b;
        const food = await decideTerms(db, org, general, "Food", "purpose");
        const { pick } = sequence(364);

        for (const byFile of [false, true]) {
          await db.query("SAVEPOINT history");
          const amount = pick([900, 1250, 77, 5900]);

          const [to, other] = pick([
            [food, wells],
            [wells, food],
          ] as const);

          const same = move(to.key, amount, null);
          const first = await posted(db, org, same);

          const back =
            action === "restore"
              ? await posted(db, org, reversing(first))
              : null;

          const compare = async () => {
            if (back) {
              const second = byFile
                ? idOf(await postFile(db, b, throughFile(to.key, amount)))
                : await posted(db, org, same);

              const answer = await previewHand(db, org, reversing(back));

              return {
                found: answer.refusals,
                expected: { reason: "entry_replaced", entry_id: second },
                id: second,
              };
            }

            if (byFile) {
              const answer = await preview(db, b, throughFile(to.key, amount));

              return {
                found: answer.problems,
                expected: { reason: "same_journal", entryId: first },
                id: first,
              };
            }

            const answer = await previewHand(db, org, same);

            return {
              found: answer.refusals,
              expected: { reason: "same_by_hand", entry_id: first },
              id: first,
            };
          };

          const { found, expected, id } = await compare();
          expect(found).toMatchObject([expected]);

          await expect(
            previewHand(db, org, move(other.key, amount, null)),
          ).resolves.toMatchObject({
            refusals: [],
          });

          const matches = async (key: string, worker: string | null) => {
            const lines = [
              handLine(income, general, "debit", amount, {
                donor_restriction: "without_donor_restrictions",
              }),
              handLine(income, general, "credit", amount, {
                donor_restriction: WITH,
                restriction_key: key,
                missionary_id: worker,
              }),
            ];

            await role(db, null);

            const result = await db.query(
              `SELECT latest FROM private.accounting_journal_matches($1, $2,
                 CASE WHEN $3::uuid IS NULL THEN ARRAY[jsonb_build_object('moves', jsonb_build_array(
                   jsonb_build_object('entry', jsonb_build_object('entry_date', $4::date),
                     'balance', private.accounting_journal_lines($5::jsonb))))] ELSE '{}'::jsonb[] END,
                 $3, $5)`,
              [org.tenant, org.entity, back, LAST, JSON.stringify(lines)],
            );

            return readRows(result.rows).map((row) => readText(row.latest));
          };

          await expect(matches(to.key, null)).resolves.toEqual([id]);
          await expect(matches(other.key, null)).resolves.toEqual([]);
          await expect(
            matches(to.key, pick([org.finance.assignment, randomUUID()])),
          ).resolves.toEqual([]);
          await db.query("ROLLBACK TO SAVEPOINT history");
        }
      }),
  );

  it("checks a move between two regions of one expense account", async () =>
    await run(async (b) => {
      await confirmNativePolicy(db, b.org, {
        foreign_activity_location: "where_the_work_was_done",
      });

      const asked = entryOf(b, {
        lines: [
          handLine(b.expense, b.general, "debit", 900, {
            activity_region: "europe",
          }),
          handLine(b.expense, b.general, "credit", 900, {
            activity_region: "united_states",
          }),
        ],
      });

      const first = await posted(db, b.org, asked);
      await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
        refusals: [{ reason: "same_by_hand", entry_id: first }],
      });
    }));

  it("keeps a hand check without a reference after unrelated entries on the same day", async () =>
    await run(async (b) => {
      const asked = entryOf(b, { reference: null });
      const before = await posting(db, b.org, asked);
      await posted(db, b.org, hand(b, 77));
      await posted(db, b.org, entryOf(b, { lines: spending(b, b.relief) }));
      await expect(send(db, b.org, before)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("expires a hand check when the same unreferenced bill came and went", async () =>
    await run(async (b) => {
      const asked = entryOf(b, { reference: null });
      const before = await posting(db, b.org, asked);
      const first = await posted(db, b.org, asked);
      await posted(db, b.org, reversing(first));
      await expect(send(db, b.org, before)).resolves.toMatchObject({
        outcome: "stale",
      });
    }));

  it("keeps separate hand entries distinct when either reversal is undone", async () =>
    await run(async (b) => {
      const first = await posted(db, b.org, hand(b, 5500));
      const adjusted = await reduce(b, first, 500);

      const second = await posted(db, b.org, {
        ...hand(b, 5000),
        separate: [adjusted],
      });

      const otherBack = await posted(db, b.org, reversing(second));
      await posted(db, b.org, reversing(otherBack));
      const firstBack = await posted(db, b.org, reversing(adjusted));
      await posted(db, b.org, reversing(firstBack));

      await expect(spent(b)).resolves.toBe(10_000);
    }));

  it("links a matching bill to its latest standing adjustment", async () =>
    await run(async (b) => {
      const id = await posted(db, b.org, hand(b, 5400));
      const part = await reduce(b, id, 100);
      const last = await reduce(b, part, 300);
      await expect(
        previewHand(db, b.org, hand(b, 5000)),
      ).resolves.toMatchObject({
        refusals: [{ reason: "same_by_hand", entry_id: last }],
      });
    }));

  it("keeps the check unchanged when a second legal entity enters the same bill", async () =>
    await run(async (b) => {
      const neighbour = await neighbourBooks(db, b);
      const asked = entryOf(b);
      const before = await posting(db, b.org, asked);
      await posted(db, neighbour.org, entryOf(neighbour));
      await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
        refusals: [],
        preview_sha256: before.p_preview_sha256,
      });
      await expect(send(db, b.org, before)).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("records in the audit which standing entries were separate events", async () =>
    await run(async (b) => {
      const asked = entryOf(b);
      const first = await posted(db, b.org, asked);
      const second = await posted(db, b.org, { ...asked, separate: [first] });
      const separate = [first, second].toSorted();
      const last = await posted(db, b.org, { ...asked, separate });
      await role(db, null);

      const { rows } = await db.query(
        "SELECT details->'separate' AS separate FROM public.audit_logs WHERE tenant_id=$1 AND action='accounting_entry_posted' AND resource_id=$2",
        [b.org.tenant, last],
      );

      expect(rows).toStrictEqual([{ separate }]);
    }));

  it("expires a checked hand entry after the separate bill changes", async () =>
    await run(async (b) => {
      const asked = entryOf(b);
      const first = await posted(db, b.org, asked);
      const separate = { ...asked, separate: [first] };
      const old = await posting(db, b.org, separate);
      await reduce(b, first, 1);
      await expect(previewHand(db, b.org, separate)).resolves.toMatchObject({
        refusals: [{ reason: "separate_changed" }],
      });
      await expect(send(db, b.org, old)).resolves.toMatchObject({
        outcome: "stale",
      });
    }));

  it("checks the same move between two functions of one account without counting a move back as a duplicate", async () =>
    await run(async (b) => {
      const move = (from: string, to: string) =>
        entryOf(b, {
          lines: [
            handLine(b.expense, b.general, "debit", 900, {
              expense_function: to,
            }),
            handLine(b.expense, b.general, "credit", 900, {
              expense_function: from,
            }),
          ],
        });

      const asked = move("program", "management");
      const first = await posted(db, b.org, asked);
      await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
        refusals: [{ reason: "same_by_hand", entry_id: first }],
      });
      await expect(
        previewHand(db, b.org, move("management", "program")),
      ).resolves.toMatchObject({
        refusals: [],
      });
    }));

  it.each(["file", "another person"])(
    "checks a hand entry against the one that came first from %s",
    async (from) =>
      await run(async (b) => {
        const asked = hand(b, 5000, "June");
        const old = await posting(db, b.org, asked);
        const other = await staff(db, b.org, "finance");

        const entryId =
          from === "file"
            ? idOf(await postFile(db, b, fileOf(b)))
            : await posted(db, b.org, { ...asked, reason: "Paid rent" }, other);

        await expect(send(db, b.org, old)).resolves.toMatchObject({
          outcome: "stale",
        });
        await expect(previewHand(db, b.org, asked)).resolves.toMatchObject({
          refusals: [{ reason: "same_by_hand", entry_id: entryId }],
        });
        await expect(
          send(db, b.org, await posting(db, b.org, asked)),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "same_by_hand",
        });
        await expect(
          previewHand(db, b.org, hand(b, 5000, "July")),
        ).resolves.toMatchObject({ refusals: [] });
        await expect(
          previewHand(db, b.org, hand(b, 5001, "June")),
        ).resolves.toMatchObject({ refusals: [] });
        const separate = { ...asked, separate: [entryId] };
        const approved = await posting(db, b.org, separate);
        await expect(send(db, b.org, approved)).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(send(db, b.org, approved)).resolves.toMatchObject({
          outcome: "exact_replay",
        });
        await expect(
          send(db, b.org, { ...approved, p_command_id: randomUUID() }),
        ).resolves.toMatchObject({ outcome: "stale" });
        await expect(previewHand(db, b.org, separate)).resolves.toMatchObject({
          refusals: [{ reason: "same_by_hand" }, { reason: "same_by_hand" }],
        });
      }),
  );

  it("matches the lines of a standing hand entry under a different reference", async () =>
    await run(async (b) => {
      const id = await posted(
        db,
        b.org,
        entryOf(b, {
          reference: "By hand",
          lines: [
            {
              account_id: b.expense.id,
              fund_id: b.general,
              debit_amount: 5000,
              expense_function: "program",
              activity_region: "united_states",
            },
            { account_id: b.bank.id, fund_id: b.general, credit_amount: 5000 },
          ],
        }),
      );

      await expect(preview(db, b, fileOf(b))).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "same_journal", entryId: id }],
      });
      await posted(db, b.org, reversing(id));
      await expect(postFile(db, b, fileOf(b))).resolves.toMatchObject({
        outcome: "applied",
      });
    }));

  it("ignores the department on a bank line", async () =>
    await run(async (b) => {
      await expect(
        postFile(
          db,
          b,
          fileOf(b, [
            {
              ...rent(),
              lines: [
                line(2, "cost", 5000, "A", "P"),
                line(3, "cash", -5000, "A", "P"),
              ],
            },
          ]),
        ),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("requires a personal reason for a nonordinary entry even with a source", async () =>
    await run(async (b) => {
      await softClose(db, b.org, month(-4), month(-3), month(-2), LAST);
      const asked = { ...rent("adj"), kind: "adjusting" };

      const missingReason: unknown = expect.arrayContaining([
        expect.objectContaining({ reason: "reason_missing" }),
      ]);

      await expect(postFile(db, b, fileOf(b, [asked]))).resolves.toMatchObject({
        outcome: "refused",
        problems: missingReason,
      });
      await expect(
        postFile(db, b, fileOf(b, [{ ...asked, reason: "Cutoff correction" }])),
      ).resolves.toMatchObject({ outcome: "applied" });
    }));

  it("blocks a differently spelled replay mixed with fresh journals", async () =>
    await run(async (b) => {
      const old = await postFile(db, b, fileOf(b));
      const entryId = listOf(old.entries)[0]?.entryId;

      const fresh = {
        ...fileOf(b, [rent("JUNE"), rent("new", 6000)]),
        version: 1,
      };

      await expect(preview(db, b, fresh)).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "already_imported", entryId }],
      });
    }));

  it("checks a scheduled offset against entries already booked that day", async () =>
    await run(async (b) => {
      const old = await postFile(
        db,
        b,
        fileOf(b, [
          {
            ...rent("offset"),
            date: month(-2),
            lines: [line(2, "cost", -5000, "A", "P"), line(3, "cash", 5000)],
          },
        ]),
      );

      const entryId = listOf(old.entries)[0]?.entryId;

      const fresh = {
        ...fileOf(b, [{ ...rent("pay"), date: month(-3), reverse: true }]),
        version: 1,
      };

      await expect(preview(db, b, fresh)).resolves.toMatchObject({
        outcome: "refused",
        problems: [{ reason: "same_journal", entryId }],
      });
    }));

  it("counts offsets before accepting the line and journal limits", async () =>
    await run(async (b) => {
      const pair = { ...rent(), date: month(-3), reverse: true };

      for (const journals of [
        Array.from({ length: 31 }, (_, n) => ({
          ...pair,
          reference: String(n),
        })),
        [
          {
            ...pair,
            lines: Array.from({ length: 501 }, () => rent().lines).flat(),
          },
        ],
      ]) {
        await expect(
          preview(db, b, fileOf(b, journals)),
        ).resolves.toMatchObject({
          outcome: "refused",
          problems: [{ reason: "file_limit" }],
        });
      }
    }));

  it.each([
    [1, false],
    [60, false],
    [30, true],
  ] as const)(
    "posts up to 2000 lines across %i journals including offsets %s within four seconds",
    async (count, reverse) =>
      await run(async (b) => {
        let row = 1;
        const totalPairs = reverse ? 500 : 1000;

        const nextRow = () => {
          row += 1;

          return row;
        };

        const journals = Array.from({ length: count }, (_, i) => {
          const pairs =
            Math.floor(totalPairs / count) + (i < totalPairs % count ? 1 : 0);

          return {
            ...rent(String(i)),
            date: month(-3),
            reverse,
            lines: Array.from({ length: pairs }, () => [
              line(nextRow(), "cost", i + 5000, "A", "P"),
              line(nextRow(), "cash", -i - 5000),
            ]).flat(),
          };
        });

        await db.query("SET LOCAL statement_timeout = '4s'");
        const result = await postFile(db, b, fileOf(b, journals));
        expect(result.outcome, JSON.stringify(result).slice(0, 500)).toBe(
          "applied",
        );
        expect(listOf(result.entries)).toHaveLength(count);
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        expect(
          (
            await db.query(
              "SELECT 1 FROM private.accounting_entry_lines WHERE tenant_id=$1",
              [b.org.tenant],
            )
          ).rowCount,
        ).toBe(2000);
      }),
    30_000,
  );

  it.each(["new", "payments", "month"] as const)(
    "checks and posts full files in four seconds each with %s books",
    async (sample) =>
      await run(async (b) => {
        const large = sample !== "new";
        const monthFile = sample === "month";

        if (large) {
          const first = await postFile(db, b, fileOf(b, [rent("seed", 777)]));
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          await db.query("SET CONSTRAINTS ALL DEFERRED");
          await db.query("SET LOCAL session_replication_role=replica");
          await db.query(`
        CREATE TEMP TABLE n AS SELECT i, gen_random_uuid() AS id FROM generate_series(1,${monthFile ? 30_000 : 10_000}) i`);
          await db.query(
            `INSERT INTO private.accounting_entries SELECT (jsonb_populate_record(e, jsonb_build_object('id', n.id, 'command_id', gen_random_uuid(), 'reference', 'R'||n.i, 'entry_date', $2::date + (n.i % 30), 'amount', 2000000+n.i))).* FROM private.accounting_entries e, n WHERE e.id=$1`,
            [idOf(first), LAST],
          );
          await db.query("ANALYZE private.accounting_entries");
          await db.query(
            `INSERT INTO private.accounting_entry_lines SELECT (jsonb_populate_record(l, jsonb_build_object('entry_id', n.id, 'debit_amount', CASE WHEN l.debit_amount IS NOT NULL THEN 2000000+n.i END, 'credit_amount', CASE WHEN l.credit_amount IS NOT NULL THEN 2000000+n.i END))).* FROM private.accounting_entry_lines l, n WHERE l.entry_id=$1`,
            [idOf(first)],
          );

          if (!monthFile) {
            await db.query(
              `INSERT INTO private.accounting_imported_journals (tenant_id,command_id,entry_id,reference,journal_date,lines_sha256,facts,annotations)
      SELECT j.tenant_id, j.command_id,n.id,'R'||n.i,$2::date + (n.i % 30),md5(n.i::text),CASE WHEN n.i % 2 = 0 THEN ARRAY[gen_random_uuid()] ELSE '{}'::uuid[] END,j.annotations
        FROM private.accounting_imported_journals j, n WHERE j.entry_id=$1`,
              [idOf(first), LAST],
            );
            await db.query(
              "INSERT INTO private.external_payment_occurrences(id,tenant_id,legal_entity_id,kind,payment_id,currency,amount_minor,happened_on,reference,evidence,recorded_at,recorded_by,recorded_by_assignment_id,command_id) SELECT x.id,$1,$2,'payment',x.id,'usd',5000,$3::date,'ACH '||x.i,'recorded_by_finance',now(),$4,$5,gen_random_uuid() FROM (SELECT i, gen_random_uuid() id FROM n) x",
              [
                b.org.tenant,
                b.org.entity,
                LAST,
                b.org.finance.user,
                b.org.finance.assignment,
              ],
            );
          }

          await db.query("SET LOCAL session_replication_role=origin");
          await db.query(
            "ANALYZE private.accounting_entry_lines, private.accounting_imported_journals, private.external_payment_occurrences",
          );
        } else {
          await db.query(
            "INSERT INTO private.external_payment_occurrences(id,tenant_id,legal_entity_id,kind,payment_id,currency,amount_minor,happened_on,reference,evidence,recorded_at,recorded_by,recorded_by_assignment_id,command_id) SELECT x.id,$1,$2,'payment',x.id,'usd',5000,$3::date,'ACH '||x.i,'recorded_by_finance',now(),$4,$5,gen_random_uuid() FROM (SELECT i, gen_random_uuid() id FROM generate_series(1,1) i) x",
            [
              b.org.tenant,
              b.org.entity,
              LAST,
              b.org.finance.user,
              b.org.finance.assignment,
            ],
          );
        }

        const payments = listOf(
          (
            await call(db, b, {
              action: "payments",
              lines: [{ date: LAST, cents: 5000 }],
            })
          ).payments,
        );

        expect(payments).toHaveLength(
          { month: 0, payments: 10_000, new: 1 }[sample],
        );
        const factId = monthFile ? "" : readText(payments[0]?.id);

        for (const [count, pairs, named] of [
          [60, 1, false],
          [50, 20, false],
          [60, 16, true],
          [60, 16, false],
        ] as const) {
          const spread = count === 60 && pairs === 16 && !named;

          if (large && monthFile !== spread) {
            continue;
          }

          await db.query("SAVEPOINT file_size");

          const journals = Array.from({ length: count }, (_, i) => {
            const start = 2 + (i * pairs + (spread ? Math.min(i, 40) : 0)) * 2;

            const lines = Array.from(
              { length: pairs + (spread && i < 40 ? 1 : 0) },
              (_pair, k) => {
                const n = start + 2 * k;
                const cents = 60_000 + i * 100 + k;

                return named && i === 0 && k === 0
                  ? [
                      line(n, "cost", 5000, "A", "M"),
                      {
                        ...line(n + 1, "cash", -5000),
                        fact: "payment",
                        factId,
                      },
                    ]
                  : [
                      line(n, "cost", cents, "A", "P"),
                      line(n + 1, "cash", -cents),
                    ];
              },
            ).flat();

            return {
              ...rent(String(i)),
              date: spread
                ? new Date(Date.parse(LAST) + (i % 30) * 86_400_000)
                    .toISOString()
                    .slice(0, 10)
                : LAST,
              lines,
            };
          });

          const file = { ...fileOf(b, journals), version: large ? 1 : 0 };
          const before = performance.now();
          const plan = await preview(db, b, file);
          const middle = performance.now();
          expect(plan.outcome).toBe("ready");

          const done = await call(db, b, {
            action: "post",
            file,
            preview: readText(plan.preview),
          });

          const after = performance.now();
          expect(done.outcome).toBe("applied");
          expect(middle - before).toBeLessThan(4000);
          expect(after - middle).toBeLessThan(4000);
          await db.query("ROLLBACK TO SAVEPOINT file_size");
        }
      }),
    240_000,
  );
});
