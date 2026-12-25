import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { formatSource } from "../lib/format-source.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { MESSAGE_CENSUS_INPUTS } from "../lib/message-census-inputs.mjs";
import {
  KEY_DISPOSITIONS,
  MESSAGE_CENSUS_ROWS,
  NONPRODUCTION_CLASSES,
  RUNTIME_DISPOSITIONS,
  SEND_FUNCTIONS,
} from "../lib/message-census-rows.mts";
import type {
  CensusAnchor,
  CensusRow,
  NonproductionClass,
} from "../lib/message-census-rows.mts";
import { scanMessagePlaces } from "../lib/message-census-scan.mts";
import type { MessageScan } from "../lib/message-census-scan.mts";
import type {
  Find,
  SendFunction,
  SourceTree,
} from "../lib/message-census-tree.mts";

const repo = path.resolve(import.meta.dirname, "../..");
const REPORT = "tooling/quality/message-census.json";
const LIST = "scripts/lib/message-census-rows.mts";
const GUIDE = "docs/guides/development/message-inventory.md";
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const REASONS = {
  provider: "reaches the mail provider",
  address: "holds the mail provider's address",
  gateway: "sends through the mail gateway",
  "auth-mail": "asks Supabase Auth to send mail",
  table: "names a mail table",
  "table-writer": "is a database function that writes a mail table",
  "mail-request": "is a database function that asks for a mail",
  webhook: "takes the provider's mail events",
  "auth-setting": "makes Supabase Auth send mail itself",
} satisfies Record<Find["kinds"][number], string>;

type RowToCheck = Omit<CensusRow, "disposition"> & { disposition: string };

type ClosureInput = {
  tree: SourceTree;
  rows: readonly RowToCheck[];
  classes: readonly NonproductionClass[];
  sendFunctions: readonly SendFunction[];
  today: string;
};

const placeKey = ({ file, symbol }: { file: string; symbol: string }) =>
  `${file}\0${symbol}`;

const placeText = ({ file, symbol }: { file: string; symbol: string }) =>
  `${file}: \`${symbol}\``;

const rowId = (number: number) => `RUN-${String(number).padStart(3, "0")}`;

function rowProblems(rows: readonly RowToCheck[]) {
  const problems: string[] = [];
  const seen = new Set<string>();
  const runtime: readonly string[] = RUNTIME_DISPOSITIONS;
  const keys: readonly string[] = KEY_DISPOSITIONS;

  for (const [index, row] of rows.entries()) {
    if (seen.has(row.id)) {
      problems.push(`${row.id} is used twice. An ID keeps its one meaning.`);
    } else if (row.id !== rowId(index + 1)) {
      problems.push(
        `${row.id} stands where the list expected ${rowId(index + 1)}. IDs run on without a gap, in order.`,
      );
    }

    seen.add(row.id);

    if (!runtime.includes(row.disposition)) {
      problems.push(
        keys.includes(row.disposition)
          ? `${row.id}: "${row.disposition}" belongs to keys and obligations, not to code. Choose one of ${runtime.join(", ")}.`
          : `${row.id}: "${row.disposition}" is not a disposition. Choose one of ${runtime.join(", ")}.`,
      );
    }

    if (!row.place.trim()) {
      problems.push(`${row.id} does not say what the place is.`);
    }

    if (!row.owner.trim()) {
      problems.push(`${row.id} has no owner.`);
    }

    if (!row.closure.action.trim()) {
      problems.push(`${row.id} has no action.`);
    }

    if (
      row.closure.state === "done" &&
      !/^[0-9a-f]{40}$/.test(row.closure.commit)
    ) {
      problems.push(
        `${row.id} is closed without the commit that closed it (40 characters).`,
      );
    }

    if (row.anchors.length === 0) {
      problems.push(`${row.id} names no place in the code.`);
    }
  }

  return problems;
}

function classProblems(classes: readonly NonproductionClass[], today: string) {
  return classes.flatMap((entry) => {
    const name = `The class ${entry.class}`;
    const problems: string[] = [];

    if (!entry.owner.trim()) {
      problems.push(`${name} has no owner.`);
    }

    if (!DAY.test(entry.reviewedAt)) {
      problems.push(`${name} has no review date (YYYY-MM-DD).`);
    }

    if (!entry.reviewTrigger.trim()) {
      problems.push(`${name} has no review trigger.`);
    }

    if (Boolean(entry.expiresAt) === Boolean(entry.reviewReason)) {
      problems.push(
        `${name} needs exactly one of an expiry date and a reason for having none.`,
      );
    } else if (entry.expiresAt && entry.expiresAt < today) {
      problems.push(
        `${name} expired on ${entry.expiresAt}. Review it and set a new date.`,
      );
    }

    return problems;
  });
}

function anchorProblems(
  row: RowToCheck,
  anchor: CensusAnchor,
  found: ReadonlySet<string>,
  scan: MessageScan,
) {
  const present = found.has(placeKey(anchor));

  if (anchor.absent) {
    return present
      ? [
          `${row.id} says that ${placeText(anchor)} is not set up, and it is now. Take the anchor out of ${row.id} and add a new row for it in ${LIST}.`,
        ]
      : [];
  }

  if (row.closure.state === "done") {
    const isBack =
      present ||
      (!anchor.file.endsWith(".sql") &&
        scan.declares(anchor.file, anchor.symbol));

    return isBack
      ? [
          `${row.id} is closed, and ${placeText(anchor)} is back. Remove the code, or give it a new row in ${LIST}.`,
        ]
      : [];
  }

  return present || scan.declares(anchor.file, anchor.symbol)
    ? []
    : [
        `${row.id} names ${placeText(anchor)}, which is gone. If it moved, correct the anchor. If the code was removed, set the row to remove_or_retire and close it with the commit.`,
      ];
}

function unlistedProblem(file: string, finds: readonly Find[], next: string) {
  const [first] = finds;

  const places = finds
    .map(
      ({ symbol, kinds }) =>
        `  \`${symbol}\` ${kinds.map((kind) => REASONS[kind]).join(", ")}`,
    )
    .join("\n");

  return `${file} can send, prepare or receive mail, and no row names it:
${places}
  If this is part of a place the list already has, add { file, symbol } to that row's anchors in ${LIST}.
  Otherwise add this row at the end of the list:
    {
      id: "${next}",
      place: "What this place does, in one sentence.",
      anchors: [{ file: "${file}", symbol: "${first?.symbol ?? ""}" }],
      owner: "Who answers for it",
      disposition: "target_live_candidate",
      closure: { state: "open", action: "What still has to happen." },
    },
  If it sends nothing, such as a method that only shares the name, still give it a row, with the disposition "not_a_message".
  ${GUIDE} says how to choose the disposition. Then run bun run verify:message-census -- --write.`;
}

export function closeMessageCensus({
  tree,
  rows,
  classes,
  sendFunctions,
  today,
}: ClosureInput) {
  const patterns = classes.map(({ pattern }) => new RegExp(pattern));

  const scan = scanMessagePlaces(
    tree,
    (file) => !patterns.some((pattern) => pattern.test(file)),
    sendFunctions,
  );

  const problems = [...rowProblems(rows), ...classProblems(classes, today)];
  const found = new Set(scan.finds.map(placeKey));
  const owners = new Map<string, string>();

  for (const entry of sendFunctions) {
    if (!found.has(placeKey(entry))) {
      problems.push(
        `SEND_FUNCTIONS names ${placeText(entry)}, which is gone or no longer stands there. Correct the entry in ${LIST}, or take it out if nothing sends that way any more.`,
      );
    }
  }

  for (const row of rows) {
    for (const anchor of row.anchors) {
      const key = placeKey(anchor);
      const other = owners.get(key);

      if (other === undefined) {
        owners.set(key, row.id);
      } else {
        problems.push(
          `${other} and ${row.id} both name ${placeText(anchor)}. A place has one row.`,
        );
      }

      problems.push(...anchorProblems(row, anchor, found, scan));
    }
  }

  const unlisted = new Map<string, Find[]>();

  for (const find of scan.finds) {
    if (!owners.has(placeKey(find))) {
      unlisted.set(find.file, [...(unlisted.get(find.file) ?? []), find]);
    }
  }

  for (const [file, finds] of unlisted) {
    problems.push(unlistedProblem(file, finds, rowId(rows.length + 1)));
  }

  for (const { file, symbols, imported } of scan.testImports) {
    problems.push(
      `${file} is production code and imports ${symbols.map((symbol) => `\`${symbol}\``).join(", ")} from ${imported}, a test or an example. Move what it needs into production code.`,
    );
  }

  const report = {
    schema: "phase17-runtime-census@1",
    open: rows
      .filter(({ closure }) => closure.state === "open")
      .map(({ id }) => id),
    to_remove: rows.flatMap(({ id, disposition, closure }) =>
      closure.state === "open" && disposition === "remove_or_retire"
        ? [id]
        : [],
    ),
    rows: rows.map((row) => ({
      id: row.id,
      place: row.place,
      owner: row.owner,
      disposition: row.disposition,
      closure: row.closure.state,
      commit: row.closure.state === "done" ? row.closure.commit : null,
      evidence: row.closure.state === "done" ? "implemented" : "specified",
      places: scan.finds.filter(
        (find) => owners.get(placeKey(find)) === row.id,
      ),
    })),
    nonproduction: classes.map((entry) => ({
      class: entry.class,
      owner: entry.owner,
      reviewed_at: entry.reviewedAt,
      expires_at: entry.expiresAt ?? null,
    })),
  };

  return { problems, report };
}

export async function renderReport(
  report: ReturnType<typeof closeMessageCensus>["report"],
) {
  return await formatSource(REPORT, JSON.stringify(report), "trusted");
}

export function trackedTree(): SourceTree {
  const files = execFileSync("git", ["ls-files", "-c", "-z"], {
    cwd: repo,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => MESSAGE_CENSUS_INPUTS.some((input) => input.test(file)));

  const texts = new Map<string, string>();

  return {
    files,
    read: (file) => {
      const known = texts.get(file);

      if (known !== undefined) {
        return known;
      }

      const target = path.join(repo, file);
      const text = existsSync(target) ? readFileSync(target, "utf-8") : "";
      texts.set(file, text);

      return text;
    },
  };
}

async function main() {
  const mode = process.argv[2] ?? "--check";

  if (!["--check", "--write"].includes(mode) || process.argv.length > 3) {
    throw new Error("Expected --check or --write");
  }

  const { problems, report } = closeMessageCensus({
    tree: trackedTree(),
    rows: MESSAGE_CENSUS_ROWS,
    classes: NONPRODUCTION_CLASSES,
    sendFunctions: SEND_FUNCTIONS,
    today: new Date().toISOString().slice(0, 10),
  });

  const target = path.join(repo, REPORT);
  const text = await renderReport(report);

  if (mode === "--write" && problems.length === 0) {
    writeFileSync(target, text);
  } else if (!existsSync(target) || readFileSync(target, "utf-8") !== text) {
    problems.push(
      `${REPORT} differs from the code and the list. Run bun run verify:message-census -- --write and commit the file.`,
    );
  }

  if (problems.length > 0) {
    console.error(problems.join("\n\n"));
    process.exitCode = 1;

    return;
  }

  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf-8",
  }).trim();

  console.log(
    `Message inventory at ${commit}: ${report.rows.length} rows, ${report.rows.reduce((sum, row) => sum + row.places.length, 0)} places in the code. ${report.open.length} rows are open. Still to remove: ${report.to_remove.join(", ") || "nothing"}.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  await main();
}
