import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

export const LEDGER_SUFFIX = ".oracle.gaps.json";

export const LEDGER_CLASSES = [
  "allowed-alternative",
  "tool-limitation",
  "owner-question",
  "outside-limits",
  "redundant-code",
];

const ISSUE_PURPOSE = {
  "owner-question": "an owner-question entry must name the issue that asks it",
  "redundant-code":
    "a redundant-code entry must name the issue that tracks its removal",
};

const TEXT_FIELDS = [
  "key",
  "operator",
  "original",
  "replacement",
  "outcome",
  "law",
  "reason",
  "reference",
];

const ISSUE_REFERENCE = /(?:#\d+|\/issues\/\d+)/;

export const ledgerOf = (oracleFile) =>
  oracleFile.replace(/\.oracle\.ts$/, LEDGER_SUFFIX);

export function ledgerProblems(ledger) {
  if (ledger === null || typeof ledger !== "object" || Array.isArray(ledger)) {
    return ["the ledger must be an object"];
  }

  if (ledger.version !== 1) {
    return ["the ledger version must be 1"];
  }

  if (!Array.isArray(ledger.gaps)) {
    return ["the ledger needs a gaps list"];
  }

  const seen = new Set();

  return ledger.gaps.flatMap((entry, index) => {
    const where = `gap ${index + 1}`;

    if (entry === null || typeof entry !== "object") {
      return [`${where}: must be an object`];
    }

    const problems = TEXT_FIELDS.flatMap((field) => {
      if (
        typeof entry[field] !== "string" ||
        (field !== "replacement" && entry[field].trim() === "")
      ) {
        return [
          field === "replacement"
            ? `${where}: replacement must be a string`
            : `${where}: ${field} must be a non-empty string`,
        ];
      }

      return [];
    });

    if (!LEDGER_CLASSES.includes(entry.class)) {
      problems.push(
        `${where}: class must be one of ${LEDGER_CLASSES.join(", ")}`,
      );
    }

    const purpose = ISSUE_PURPOSE[entry.class];

    if (
      purpose !== undefined &&
      typeof entry.reference === "string" &&
      !ISSUE_REFERENCE.test(entry.reference)
    ) {
      problems.push(`${where}: ${purpose}`);
    }

    if (typeof entry.key === "string") {
      if (seen.has(entry.key)) {
        problems.push(`${where}: duplicate key`);
      }

      seen.add(entry.key);
    }

    return problems;
  });
}

export function readWorkspaceLedgers(root, workspace) {
  const ledgers = workspace.oracleFiles
    .map((oracleFile) => ledgerOf(oracleFile))
    .filter((file) => existsSync(path.join(root, workspace.dir, file)))
    .map((file) => ({
      file,
      ledger: JSON.parse(
        readFileSync(path.join(root, workspace.dir, file), "utf-8"),
      ),
    }));

  const problems = ledgers.flatMap(({ file, ledger }) =>
    ledgerProblems(ledger).map((problem) => `${file}: ${problem}`),
  );

  const owners = new Map();
  const gaps = [];

  for (const { file, ledger } of ledgers) {
    for (const entry of Array.isArray(ledger?.gaps) ? ledger.gaps : []) {
      if (typeof entry?.key !== "string") {
        continue;
      }

      if (owners.has(entry.key) && owners.get(entry.key) !== file) {
        problems.push(
          `${file}: ${entry.key} is already listed in ${owners.get(entry.key)}`,
        );
      } else {
        owners.set(entry.key, file);
        gaps.push(entry);
      }
    }
  }

  return { ledgers, gaps, problems };
}
