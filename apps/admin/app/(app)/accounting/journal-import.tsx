"use client";

import { ENTRY_KINDS } from "@asym/api/admin/accounting/entries-answer";
import type { AccountingEntries } from "@asym/api/admin/accounting/entries-answer";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";
import {
  EXPENSE_FUNCTIONS,
  expenseFunctionSchema,
} from "@asym/api/admin/accounting/expense-answers";
import {
  JOURNAL_COLUMNS,
  journalFileFits,
  journalAnswerSchema,
} from "@asym/api/admin/accounting/journal-answer";
import type {
  Journal,
  JournalAnswer,
  JournalFile,
  JournalMapping,
  JournalRequest,
  JournalProblem,
} from "@asym/api/admin/accounting/journal-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { runDetached } from "../_lib/route-guards";
import { inDollars } from "./amounts";
import { WaitsForCheck } from "./book-check";
import { focusSoon, SeparateEvent, TickBox } from "./books-form";
import { ChoiceField } from "./choice-field";
import {
  KIND_WORDS,
  PURPOSE_WORDS,
  REGION_WORDS,
  RESTRICTION_WORDS,
} from "./entries-words";
import {
  FILE_WORDS,
  JOURNAL_LABELS,
  journalRows,
  MAX_BYTES,
  readJournalFile,
  suggestedMapping,
} from "./journal-file";
import { ENTRIES_QUERY_KEY } from "./accounting-api";
import { JournalMatches } from "./journal-matches";
import type { Sheet, JournalSelection } from "./journal-file";
import { journalWords } from "./journal-words";
import { LockedFields } from "./locked-fields";
import { TextField } from "./text-field";
import { useBookHold } from "./use-book-check";
import type { Attempts } from "./use-change";
import { usePosting } from "./use-entries";
import { writeRoute } from "@/features/mission-control/route-answer";

export interface Reviewed {
  legalEntityId: string;
  file: JournalFile;
  source: string;
  previewSha256: string;
}

interface Loaded {
  sheet: Sheet;
  metadata: Pick<JournalFile, "size" | "sha256" | "version">;
  mapping: JournalMapping;
  saved: JournalMapping | null;
}

interface Props {
  attempts: Attempts<Reviewed>;
  entries: AccountingEntries;
  chart: AccountingChart;
  heading: RefObject<HTMLHeadingElement | null>;
  onCancel: () => void;
  onOpen: (id: string) => void;
}

const ask = (
  legalEntityId: string,
  request: JournalRequest,
  commandId: string = crypto.randomUUID(),
) =>
  writeRoute(
    () =>
      ownApiFetch("/api/admin/accounting/entries/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ legalEntityId, request, commandId }),
      }),
    journalAnswerSchema,
    {
      refused: "Check the journal file and try again.",
      unknown:
        request.action === "post"
          ? "We couldn’t confirm the posting. Try the same file again. It won’t post twice."
          : "We couldn’t check the file. Try again.",
    },
  );

const rules = {
  titles: {
    refused: "Nothing was posted",
    saved: "The file was posted",
    lost: "The posting isn’t confirmed",
  },
  send: (
    { legalEntityId, file, source, previewSha256 }: Reviewed,
    commandId: string,
  ) =>
    ask(
      legalEntityId,
      { action: "post", file, source, preview: previewSha256 },
      commandId,
    ),
};

async function readFile(
  chart: AccountingChart,
  source: string,
  file: File | null,
): Promise<Loaded> {
  if (!file || file.size > MAX_BYTES) {
    throw new Error("Choose a CSV file up to 15 MB.");
  }

  const bytes = await file.arrayBuffer();
  const sheet = readJournalFile(new Uint8Array(bytes));

  if (sheet.state === "error") {
    throw new Error(sheet.message);
  }

  const hash = await crypto.subtle.digest("SHA-256", bytes);

  const sha256 = [...new Uint8Array(hash)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");

  const saved = await ask(chart.legalEntityId, { action: "mapping", source });

  if (saved.outcome !== "mapping") {
    throw new Error("Load the mapping again.");
  }

  return {
    sheet,
    metadata: {
      size: file.size,
      sha256,
      version: saved.version,
    },
    saved: saved.mapping,
    mapping: suggestedMapping(sheet, saved.mapping),
  };
}

function Columns({
  sheet,
  mapping,
  change,
}: {
  sheet: Sheet;
  mapping: JournalMapping;
  change: (mapping: JournalMapping) => void;
}) {
  const id = useId();

  const choices = [
    { value: "none", label: "Leave out" },
    ...sheet.headings.map((label, index) => ({ label, value: String(index) })),
  ];

  return (
    <fieldset className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <legend className="mb-2 font-medium">
        Which columns should Asym read?
      </legend>
      {JOURNAL_COLUMNS.map((field) => {
        const selected = mapping.columns[field];

        return (
          <ChoiceField
            key={field}
            id={`${id}-${field}`}
            label={JOURNAL_LABELS[field]}
            choices={choices}
            value={selected ? String(sheet.headings.indexOf(selected)) : "none"}
            onChange={(value) => {
              const name = sheet.headings[Number(value)];

              const columns = Object.fromEntries(
                Object.entries({ ...mapping.columns, [field]: name }).filter(
                  ([, heading]) => heading !== undefined,
                ),
              );

              change({ ...mapping, columns });
            }}
          />
        );
      })}
      <ChoiceField
        id={`${id}date`}
        label="Date order"
        choices={[
          { value: "ymd", label: "Year, month, day" },
          { value: "mdy", label: "Month, day, year" },
          { value: "dmy", label: "Day, month, year" },
        ]}
        value={mapping.dateOrder}
        onChange={(value) =>
          change({
            ...mapping,
            dateOrder: value === "ymd" || value === "dmy" ? value : "mdy",
          })
        }
      />
      <ChoiceField
        id={`${id}decimal`}
        label="Decimal mark"
        choices={[
          { value: ".", label: "Point (1.25)" },
          { value: ",", label: "Comma (1,25)" },
        ]}
        value={mapping.decimal}
        onChange={(value) =>
          change({ ...mapping, decimal: value === "," ? "," : "." })
        }
      />
      {mapping.columns.amount ? (
        <TickBox
          id={`${id}negative`}
          problem={undefined}
          checked={mapping.negativeDebit}
          onChange={(negativeDebit) => change({ ...mapping, negativeDebit })}
        >
          Negative amounts are debits
        </TickBox>
      ) : null}
    </fieldset>
  );
}

function codesOf(
  chart: AccountingChart,
  entries: AccountingEntries,
  mapping: JournalMapping,
  fields: ReturnType<typeof journalRows>["codes"],
) {
  const accounts = chart.accounts.flatMap((a) =>
    a.retiredAt ||
    !entries.rolesByHand.some((one) => one.accountRole === a.accountRole)
      ? []
      : [{ value: a.accountId, label: `${a.number} ${a.name}` }],
  );

  const funds = chart.funds.flatMap((f) =>
    f.isActive ? [{ value: f.fundId, label: f.name }] : [],
  );

  const functions = EXPENSE_FUNCTIONS.map((value) => ({
    value,
    label: PURPOSE_WORDS[value].title,
  }));

  return (["account", "fund", "purpose"] as const).flatMap((field) => {
    const group = {
      account: "accounts",
      fund: "funds",
      purpose: "functions",
    } as const;

    const key = group[field];
    const choices = { accounts, funds, functions }[key];

    return [...fields[field]].map((code) => {
      const value =
        choices.find((c) => c.value === mapping[key][code])?.value ?? "";

      const choose = (next: string): JournalMapping =>
        key === "functions"
          ? {
              ...mapping,
              functions: {
                ...mapping.functions,
                [code]: expenseFunctionSchema.parse(next),
              },
            }
          : { ...mapping, [key]: { ...mapping[key], [code]: next } };

      return {
        key,
        code,
        choices,
        value,
        choose,
        label: `${JOURNAL_LABELS[field]} for ${code}`,
      };
    });
  });
}

function usedMapping(
  loaded: Loaded,
  codes: ReturnType<typeof codesOf>,
): JournalMapping {
  const { mapping, saved } = loaded;

  const matches: JournalMapping = {
    ...mapping,
    accounts: { ...saved?.accounts },
    funds: { ...saved?.funds },
    functions: { ...saved?.functions },
  };

  for (const { key, code, value } of codes) {
    if (key === "functions") {
      matches.functions[code] = expenseFunctionSchema.parse(value);
    } else {
      matches[key][code] = value;
    }
  }

  return matches;
}

function Review({
  selections,
  chart,
  file,
}: {
  chart: AccountingChart;
  file: JournalFile;
  selections: ReadonlyMap<number, { label: string | undefined }>;
}) {
  const { mapping } = file;

  return (
    <div className="grid gap-3">
      <h3 className="font-semibold">Check the entries</h3>
      <p>Functions and regions are ignored on lines that are not expenses.</p>
      {file.journals.map((journal) => {
        const total = journal.lines.reduce(
          (sum, l) => sum + Math.max(0, l.cents),
          0,
        );

        return (
          <details key={journal.reference} open={file.journals.length === 1}>
            <summary className="cursor-pointer py-2 font-medium">
              {journal.date} · {journal.reference} ·{" "}
              {journal.kind ?? "ordinary"} · {inDollars(total)} on each side
            </summary>
            <ul className="divide-y">
              {journal.lines.map((item) => {
                const account = chart.accounts.find(
                  (a) => a.accountId === mapping.accounts[item.account],
                );

                const fund = chart.funds.find(
                  (f) => f.fundId === mapping.funds[item.fund],
                );

                const purpose = mapping.functions[item.purpose];

                return (
                  <li
                    key={item.row}
                    className="flex flex-wrap justify-between gap-2 py-2 text-sm"
                  >
                    <span>
                      {account?.number} {account?.name} · {fund?.name}{" "}
                      {purpose ? PURPOSE_WORDS[purpose].title : ""}{" "}
                      {item.region ? REGION_WORDS[item.region].title : ""}{" "}
                      {item.restriction
                        ? RESTRICTION_WORDS[item.restriction]
                        : null}{" "}
                      {item.fact === "payment" ? "Payment" : null}{" "}
                      {selections.get(item.row)?.label ??
                        item.restrictionKey ??
                        item.factId}
                    </span>
                    <span className="tabular-nums">
                      {item.cents > 0 ? "Debit" : "Credit"}{" "}
                      {inDollars(Math.abs(item.cents))}
                    </span>
                  </li>
                );
              })}
            </ul>
            {journal.reverse ? (
              <p>Reverse on the first day of the next month.</p>
            ) : null}
            {journal.reason ? <p>{journal.reason}</p> : null}
          </details>
        );
      })}
    </div>
  );
}

const dayOf = (date: string) =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(date));

type Options = Pick<Journal, "separate" | "reverse" | "reason" | "kind"> & {
  matches?: JournalProblem[];
  name?: string | null;
};

const defaults: Options = { reverse: false, reason: "", kind: "ordinary" };

const withoutMatches = (options: Options) => ({
  ...options,
  matches: undefined,
  separate: undefined,
});

const nameProblem = (name?: string | null) =>
  name !== undefined &&
  name !== null &&
  (!name.trim() || name.trim().length > 89)
    ? "Give this run a name of up to 89 characters."
    : undefined;

function JournalOptions({
  journal,
  omitted,
  options,
  change,
}: {
  journal: Journal;
  omitted: boolean;
  options: Options;
  change: (options: Options) => void;
}) {
  const id = useId();
  const [more, setMore] = useState(false);

  const required =
    options.separate !== undefined ||
    (options.kind ?? "ordinary") !== "ordinary";

  const missing =
    required && !options.reason.trim()
      ? "Give a reason for this entry."
      : undefined;

  const question =
    options.name === undefined ? null : (
      <>
        <TickBox
          id={`${id}other`}
          checked={options.name !== null}
          problem={undefined}
          onChange={(yes) =>
            change({ ...withoutMatches(options), name: yes ? "" : null })
          }
        >
          Is this another run of {dayOf(journal.date)}?
        </TickBox>
        {options.name === null ? null : (
          <TextField
            id={`${id}name`}
            label="Short name for this run"
            value={options.name}
            onChange={(name) => change({ ...withoutMatches(options), name })}
            problem={nameProblem(options.name)}
          />
        )}
      </>
    );

  if (omitted) {
    return question;
  }

  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 font-medium wrap-anywhere">
        {journal.reference} · {journal.date}
      </legend>
      {question}
      <TickBox
        id={`${id}turn`}
        checked={options.reverse}
        onChange={(reverse) => change({ ...withoutMatches(options), reverse })}
        problem={undefined}
      >
        Reverse this accrual on the first day of the next month
      </TickBox>
      {options.matches ? (
        <SeparateEvent
          id={`${id}separate`}
          checked={Boolean(options.separate)}
          onChange={(separate) => {
            setMore(true);
            change({
              ...options,
              separate: separate
                ? options.matches?.map(({ entryId, entryReference }) =>
                    entryId ? { entryId } : { reference: entryReference ?? "" },
                  )
                : undefined,
            });
          }}
        />
      ) : null}
      <Button
        type="button"
        variant="outline"
        aria-expanded={more}
        onClick={() => setMore(!more)}
      >
        {more ? "Hide" : "Show"} entry type and reason
        <span className="sr-only"> for {journal.reference}</span>
      </Button>
      {more ? (
        <>
          <ChoiceField
            id={`${id}kind`}
            label="Entry type"
            choices={ENTRY_KINDS.map((value) => ({
              value,
              label: KIND_WORDS[value],
            }))}
            value={options.kind ?? "ordinary"}
            onChange={(value) =>
              change({
                ...options,
                kind: ENTRY_KINDS.find((kind) => kind === value),
              })
            }
          />
          <TextField
            id={`${id}reason`}
            label="Reason for this entry"
            description={
              options.separate
                ? "Explain why this is a separate event. Use up to 350 characters."
                : "Explain an adjustment or reconciliation in up to 350 characters."
            }
            value={options.reason}
            onChange={(reason) => change({ ...options, reason })}
            problem={
              options.reason.length > 350 ? "Shorten this reason." : missing
            }
          />
        </>
      ) : null}
    </fieldset>
  );
}

export function JournalImport({
  attempts,
  entries,
  chart,
  heading,
  onCancel,
  onOpen,
}: Props) {
  const id = useId();
  const summary = useRef<HTMLDivElement>(null);
  const postingHeld = useBookHold() !== null;
  const waitsId = useId();
  const [source, setSource] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [answer, setAnswer] = useState<JournalAnswer | null>(null);
  const [options, setOptions] = useState(new Map<string, Options>());

  const [checked, setChecked] = useState(false);

  const runKey = (j: Journal) => {
    const name = options.get(j.date)?.name?.trim();

    return name && j.reference === `${j.date} ${name}` ? j.date : j.reference;
  };

  const [selections, setSelections] = useState(
    new Map<number, { choice: JournalSelection; label: string | undefined }>(),
  );

  const sources = useQuery({
    queryKey: [...ENTRIES_QUERY_KEY, "sources", chart.legalEntityId],
    queryFn: () => ask(chart.legalEntityId, { action: "sources" }),
  });

  const forgetMatches = () => {
    setOptions(
      new Map([...options].map(([key, value]) => [key, withoutMatches(value)])),
    );
  };

  const [omitted, omit] = useState(new Set<string>());
  const posting = usePosting(rules, heading, setAnswer, attempts);

  const choose = useMutation({
    mutationFn: () => readFile(chart, source.trim(), file),
    onSuccess: (data) => {
      setLoaded(data);
      focusSoon(summary);
    },
  });

  const check = useMutation({
    mutationFn: (candidate: JournalFile) =>
      ask(chart.legalEntityId, {
        source: source.trim(),
        action: "preview",
        file: candidate,
      }),
    onSuccess: (data, candidate) => {
      if (data.outcome === "ready" || data.outcome === "refused") {
        setChecked(true);
      }

      if (data.outcome === "refused" || data.outcome === "exact_replay") {
        const skipped = new Set(omitted);
        const changed = new Map(options);

        const problems: JournalProblem[] =
          data.outcome === "refused"
            ? data.problems
            : candidate.journals.map((j) => ({
                reason: "already_imported",
                row: j.lines[0]?.row ?? 0,
              }));

        for (const problem of problems) {
          const journal = candidate.journals.find(
            (j) => j.lines[0]?.row === problem.row,
          );

          if (!journal) {
            continue;
          }

          const key = runKey(journal);

          const held = changed.get(key) ?? defaults;

          if (problem.reason === "already_imported") {
            skipped.add(key);
          }

          if (problem.reason === "same_journal" || problem.possible) {
            const others =
              held.matches?.filter(
                (m) =>
                  m.entryId !== problem.entryId ||
                  m.entryReference !== problem.entryReference,
              ) ?? [];

            changed.set(key, {
              ...held,
              matches: [...others, problem],
              separate: undefined,
            });
          }

          if (
            journal.reference === journal.date &&
            (problem.reason === "already_imported" ||
              problem.reason === "reference_changed" ||
              problem.reason === "correction_stands")
          ) {
            changed.set(key, { ...held, name: null });
          }
        }

        omit(skipped);
        setOptions(changed);
      }

      setAnswer(data);
      focusSoon(summary);
    },
  });

  const busy = choose.isPending || check.isPending || posting.sending.pending;

  const reset = () => {
    setAnswer(null);
    check.reset();
    posting.reset();
  };

  const change = (mapping: JournalMapping) => {
    if (loaded) {
      setChecked(false);
      setSelections(new Map());

      if (
        mapping.columns !== loaded.mapping.columns ||
        mapping.dateOrder !== loaded.mapping.dateOrder
      ) {
        omit(new Set());
        setOptions(new Map());
      } else {
        forgetMatches();
      }

      setLoaded({ ...loaded, mapping });
      reset();
    }
  };

  const roles = useMemo(
    () =>
      new Map(
        chart.accounts.map(({ accountId, accountRole }) => [
          accountId,
          entries.rolesByHand.find((role) => role.accountRole === accountRole),
        ]),
      ),
    [chart, entries],
  );

  const read = useMemo(() => {
    if (!loaded) {
      return null;
    }

    const expenses = chart.kinds.flatMap((kind) =>
      kind.accountClass === "expense" ? [kind.accountRole] : [],
    );

    return journalRows(loaded.sheet, loaded.mapping, {
      isExpense: (idOf) =>
        expenses.some((role) => role === roles.get(idOf)?.accountRole),
      ask: (idOf) => {
        const role = roles.get(idOf);

        return (
          role?.accountRole === "bank" ||
          (role?.donorRestrictions.length ?? 0) > 1
        );
      },
      omitted,
      selections,
    });
  }, [chart, roles, loaded, omitted, selections]);

  const codes =
    loaded && read ? codesOf(chart, entries, loaded.mapping, read.codes) : [];

  const [showSaved, setShowSaved] = useState(false);

  const needsMatch = codes.filter(
    (c) => !c.value || loaded?.saved?.[c.key][c.code] !== c.value,
  );

  const candidate: JournalFile | null =
    loaded && read && !read.problems.length && codes.every((c) => c.value)
      ? {
          ...loaded.metadata,
          mapping: usedMapping(loaded, codes),
          journals: read.journals.flatMap((j) => {
            if (omitted.has(j.reference)) {
              return [];
            }

            const { name, reverse, kind, reason, separate } =
              options.get(j.reference) ?? defaults;

            const reference = name?.trim()
              ? `${j.date} ${name.trim()}`
              : j.reference;

            return [{ ...j, reference, reverse, kind, reason, separate }];
          }),
        }
      : null;

  const questions = candidate && read ? read.questions : [];

  const bank = questions.flatMap(({ line, date, accountId }) =>
    line.cents < 0 && roles.get(accountId)?.accountRole === "bank"
      ? [{ date, cents: -line.cents, row: line.row }]
      : [],
  );

  const lines = bank.map(({ date, cents }) => ({ date, cents }));

  const lookup = useQuery({
    queryKey: [
      ...ENTRIES_QUERY_KEY,
      "journal-payments",
      chart.legalEntityId,
      id,
      lines,
    ],
    enabled: lines.length > 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: () => ask(chart.legalEntityId, { action: "payments", lines }),
  });

  const payments =
    lookup.data?.outcome === "payments" ? lookup.data.payments : [];

  const matches = new Map(
    bank.map(({ date, cents, row }) => [
      row,
      payments.filter((p) => p.date === date && p.cents === cents),
    ]),
  );

  const askPayment = (row: number) => {
    const items = matches.get(row) ?? [];

    return (
      items.length > 0 &&
      (checked || items.some((p) => !p.entryId || p.possible))
    );
  };

  const needsPayment = bank.some(
    ({ row }) => askPayment(row) && !selections.has(row),
  );

  const waiting = needsPayment || (bank.length > 0 && !lookup.data);

  const tooLarge = candidate && !journalFileFits(candidate.journals);

  const done =
    answer?.outcome === "applied" ||
    (answer?.outcome === "exact_replay" &&
      ![...options.values()].some((o) => o.name !== undefined));

  const ready = answer?.outcome === "ready" && !waiting;

  const leftOut =
    answer?.outcome === "refused" &&
    answer.problems.every((p) => p.reason === "already_imported");

  const error = choose.error ?? check.error;
  const open = (entryId: string) => () => onOpen(entryId);

  return (
    <div className="grid gap-4 wrap-anywhere" aria-busy={busy}>
      <div ref={summary} tabIndex={-1} className="grid gap-2">
        <h3 className="font-semibold">Import journals</h3>
        {checked && needsPayment ? (
          <p role="status">
            Answer the question about a payment below, then check again.
          </p>
        ) : null}
        {answer?.outcome === "applied" || answer?.outcome === "exact_replay" ? (
          <div role="status" className="grid gap-2">
            <p>
              {answer.outcome === "applied"
                ? "All journals were posted."
                : "These entries already stand. Nothing more was posted."}
            </p>
            {answer.entries.map((item) => (
              <div key={item.entryId} className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={open(item.entryId)}>
                  Open {item.reference}
                </Button>
                {item.turnId ? (
                  <Button variant="outline" onClick={open(item.turnId)}>
                    Open offset for {item.reference}
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {error ? <p role="alert">{error.message}</p> : null}
        {answer?.outcome === "stale" ? (
          <p role="alert">
            The books or mapping changed. Choose the file again to see the
            current choices.
          </p>
        ) : null}
        {answer?.outcome === "refused" ? (
          <div role={leftOut ? "status" : "alert"}>
            {leftOut ? null : <p>Nothing was posted. Check these rows.</p>}
            <ul>
              {answer.problems.map((problem, index) => (
                <li key={`${problem.row}-${problem.reason}-${String(index)}`}>
                  Row {problem.row}.{" "}
                  {problem.reason === "reference_changed" &&
                  read?.journals.some(
                    (j) =>
                      j.date === j.reference &&
                      j.lines[0]?.row === problem.row &&
                      options.get(j.date)?.name === null,
                  )
                    ? "A run with different details is in the books for this day. If this is the same run with new amounts, open that entry and reverse it first. If it is another run, give it a name below."
                    : journalWords(
                        problem,
                        chart.funds.find((f) => f.fundId === problem.fundId)
                          ?.name,
                      )}
                  {problem.balance?.map((line, n) => {
                    const account = chart.accounts.find(
                      (one) => one.accountId === line.accountId,
                    );

                    const fund = chart.funds.find(
                      (one) => one.fundId === line.fundId,
                    );

                    const where = [
                      account?.name,
                      fund?.name,
                      line.purpose && PURPOSE_WORDS[line.purpose].title,
                      line.region && REGION_WORDS[line.region].title,
                      line.restriction && RESTRICTION_WORDS[line.restriction],
                      line.restrictionKey,
                    ]
                      .filter(Boolean)
                      .join(" · ");

                    return (
                      <div key={`${line.accountId}-${String(n)}`}>
                        {where} · {line.cents > 0 ? "Debit" : "Credit"}{" "}
                        {inDollars(Math.abs(line.cents))}
                      </div>
                    );
                  })}
                  {problem.entryId ? (
                    <Button variant="link" onClick={open(problem.entryId)}>
                      Open {problem.entryReference ?? "the entry that stands"}
                      {problem.entryDate ? <> · {problem.entryDate}</> : null}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {posting.problem}
      </div>
      <LockedFields locked={busy}>
        {loaded ? null : (
          <div className="grid gap-4">
            <p>
              Use a payroll summary or another journal in US dollars. Leave out
              names of workers, tax IDs and personal details. Only the mapped
              totals, references, file size, fingerprint and your choices leave
              this browser. The file and its name stay here.
            </p>
            {sources.data?.outcome === "sources" &&
            sources.data.sources.length ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>Use a previous source</span>
                {sources.data.sources.map((name) => (
                  <Button
                    key={name}
                    type="button"
                    variant="outline"
                    onClick={() => setSource(name)}
                  >
                    {name}
                  </Button>
                ))}
              </div>
            ) : null}
            {sources.isError ? (
              <p role="alert">
                Previous sources couldn’t load. Enter a source below or{" "}
                <Button
                  variant="link"
                  onClick={() => runDetached(sources.refetch())}
                >
                  try again
                </Button>
                .
              </p>
            ) : null}
            <TextField
              id={`${id}source`}
              label="Journal source"
              description="For example, Gusto payroll. Use the same source next time to reuse your choices."
              value={source}
              onChange={setSource}
              problem={
                source.trim().length > 100
                  ? "Use up to 100 characters."
                  : undefined
              }
            />
            <Field>
              <FieldLabel htmlFor={`${id}file`}>CSV file</FieldLabel>
              <Input
                id={`${id}file`}
                type="file"
                accept=".csv,text/csv"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </Field>
            <p className="text-sm text-muted-foreground">
              Up to 2,000 lines and 60 journals, including offsets. Split larger
              files. Give each run its own reference or leave out that column to
              use one journal per day. Lines for the same account, fund,
              function, region and side are added together before sending. An
              import checks matching amounts even when references differ, while
              an entry by hand treats two different references as separate
              events.
            </p>
            <Button
              disabled={!file || !source.trim() || source.trim().length > 100}
              onClick={() => choose.mutate()}
            >
              {choose.isPending ? "Reading…" : "Choose columns"}
            </Button>
          </div>
        )}
        {loaded && read && !done && !ready ? (
          <>
            <p>
              {source} · {loaded.sheet.rows.length} lines.{" "}
              {loaded.metadata.version
                ? `Using mapping version ${loaded.metadata.version}. Check any new codes below.`
                : "Your choices will be saved when you post."}
            </p>
            {loaded.saved ? (
              <TickBox
                id={`${id}-saved`}
                problem={undefined}
                checked={showSaved}
                onChange={setShowSaved}
              >
                Review or change saved columns and matches
              </TickBox>
            ) : null}
            {!loaded.saved || showSaved || read.problems.length > 0 ? (
              <Columns
                sheet={loaded.sheet}
                mapping={loaded.mapping}
                change={change}
              />
            ) : null}
            <p className="text-sm">
              Choose a function for expenses. A blank region on an expense means
              United States. For work abroad include the Schedule F region. If
              these lines book a reimbursement, choose the payment on the bank
              line. Gifts must go through their own release.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              {(showSaved ? codes : needsMatch).map((c) => (
                <ChoiceField
                  key={c.key + c.code}
                  id={id + c.key + encodeURIComponent(c.code)}
                  label={c.label}
                  value={c.value}
                  choices={c.choices}
                  placeholder="Choose a match"
                  onChange={(value) => change(c.choose(value))}
                />
              ))}
            </div>
            {read.problems.length ? (
              <ul role="alert">
                {read.problems.map((p) => (
                  <li key={p.row + p.reason}>
                    Row {p.row}. {FILE_WORDS[p.reason]}
                  </li>
                ))}
              </ul>
            ) : null}
            {lookup.data?.outcome === "payments_hidden" ? (
              <p>
                You can’t see recorded reimbursements. If this file pays one,
                ask someone who records them to import it.
              </p>
            ) : null}
            {lookup.isError ? (
              <p role="alert">
                Payments couldn’t load.{" "}
                <Button
                  variant="link"
                  onClick={() => runDetached(lookup.refetch())}
                >
                  Try again
                </Button>
              </p>
            ) : null}
            {questions.map(({ line, accountId }) => {
              const role = roles.get(accountId);
              const fundId = loaded.mapping.funds[line.fund];

              if (!role || !fundId) {
                return null;
              }

              return (
                <JournalMatches
                  key={line.row}
                  role={role}
                  legalEntityId={chart.legalEntityId}
                  fundId={fundId}
                  line={line}
                  payments={matches.get(line.row) ?? []}
                  ask={askPayment(line.row)}
                  answered={selections.has(line.row)}
                  change={(choice, label) => {
                    forgetMatches();
                    setSelections(
                      new Map(selections).set(line.row, { choice, label }),
                    );
                    reset();
                  }}
                />
              );
            })}
            {read.journals.map((j) => (
              <div key={j.reference} className="grid gap-2">
                <TickBox
                  id={`${id}-omit-${j.lines[0]?.row}`}
                  checked={omitted.has(j.reference)}
                  problem={undefined}
                  onChange={(skip) => {
                    const next = new Set(omitted);

                    if (skip) {
                      next.add(j.reference);
                    } else {
                      next.delete(j.reference);
                    }

                    forgetMatches();
                    omit(next);
                    reset();
                  }}
                >
                  Leave out {j.reference}
                </TickBox>
                <JournalOptions
                  omitted={omitted.has(j.reference)}
                  journal={j}
                  options={options.get(j.reference) ?? defaults}
                  change={(value) => {
                    if (omitted.has(j.reference)) {
                      const next = new Set(omitted);
                      next.delete(j.reference);
                      omit(next);
                    }

                    setOptions(new Map(options).set(j.reference, value));
                    reset();
                  }}
                />
              </div>
            ))}
            {tooLarge ? <p role="alert">{FILE_WORDS.limit}</p> : null}
            <Button
              disabled={
                !candidate ||
                !candidate.journals.length ||
                waiting ||
                Boolean(tooLarge) ||
                [...options].some(
                  ([key, o]) =>
                    !omitted.has(key) && nameProblem(o.name) !== undefined,
                ) ||
                candidate.journals.some(
                  (j) =>
                    j.reason.length > 350 ||
                    ((j.separate !== undefined ||
                      (j.kind !== undefined && j.kind !== "ordinary")) &&
                      !j.reason.trim()),
                )
              }
              onClick={() => {
                if (candidate) {
                  check.mutate(candidate);
                }
              }}
            >
              {check.isPending ? "Checking…" : "Check journals"}
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setChecked(false);
                setLoaded(null);
                setChecked(false);
                setSelections(new Map());
                setOptions(new Map());
                omit(new Set());
                setShowSaved(false);
                setFile(null);
                reset();
              }}
            >
              Choose another file
            </Button>
          </>
        ) : null}
        {ready && candidate ? (
          <>
            {candidate.journals.map((j) =>
              j.separate
                ? options.get(runKey(j))?.matches?.map((m) => (
                    <p key={`${j.reference}-${m.entryId ?? m.entryReference}`}>
                      {j.reference} ·{" "}
                      {m.entryId
                        ? `Separate from entry ${m.entryReference ?? m.entryId} of ${dayOf(m.entryDate ?? j.date)}`
                        : `Separate from ${m.entryReference} in this file`}
                    </p>
                  ))
                : null,
            )}
            <Review chart={chart} file={candidate} selections={selections} />
            <p>
              Posting saves mapping version {answer.version} for {source}. All
              entries post together or none do.
            </p>
            <WaitsForCheck id={waitsId} />
            <Button
              disabled={busy || postingHeld}
              focusableWhenDisabled={postingHeld}
              aria-describedby={postingHeld ? waitsId : undefined}
              onClick={() =>
                posting.sending.send({
                  source: source.trim(),
                  legalEntityId: chart.legalEntityId,
                  file: candidate,
                  previewSha256: answer.preview,
                })
              }
            >
              {posting.sending.pending ? "Posting…" : "Post all journals"}
            </Button>
            <Button variant="outline" onClick={reset}>
              Change choices
            </Button>
          </>
        ) : null}
        <Button variant="ghost" onClick={onCancel}>
          {done ? "Back to entries" : "Cancel"}
        </Button>
      </LockedFields>
    </div>
  );
}
