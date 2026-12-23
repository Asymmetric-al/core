import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";

import {
  compileNativeOverlay,
  nativeMessageText,
} from "../../../setup/native-compiler";

const api = path.resolve(import.meta.dirname, "../../../../packages/api");
const detail = "crm/detail/service";
const reports = "crm/reports/service";
const contributions = "contributions/service";
const shared = "contribution-shared/row-inputs";

const reads: [
  module: string,
  table: string,
  field: string,
  expected: string,
  matchesColumns?: (keys: ReadonlySet<string>) => boolean,
][] = [
  [detail, "donations", "amount", "number"],
  [detail, "staged_gifts", "receipt_status", "string"],
  [detail, "donor_pledges", "fund_id", "string | null"],
  [detail, "donation_crm_links", "staged_gift_id", "string | null"],
  [detail, "staff_donor_activities", "title", "string"],
  [reports, "donations", "amount", "number"],
  [reports, "funds", "id", "string"],
  [reports, "donors", "id", "string", (keys) => keys.has("giving_preferences")],
  [
    reports,
    "donors",
    "id",
    "string",
    (keys) => !keys.has("giving_preferences"),
  ],
  [reports, "donation_crm_links", "updated_at", "string"],
  ["funds/gifts", "posted_gifts", "donation_id", "string | null"],
  ["funds/summary", "staged_gifts", "currency", "string"],
  ["funds/summary", "staged_gift_allocations", "amount", "number"],
  [contributions, "donors", "id", "string", (keys) => keys.size === 1],
  [contributions, "donors", "party_id", "string"],
  [contributions, "staged_gifts", "donation_id", "string"],
  ["contributions/linked-login-search", "donors", "id", "string"],
  [shared, "staged_gift_allocations", "is_fee_cover", "boolean | null"],
  [shared, "funds", "goal_amount", "number"],
];

function projection(
  file: ts.SourceFile,
  table: string,
  field: string,
  matchesColumns?: (keys: ReadonlySet<string>) => boolean,
) {
  const matches: ts.StringLiteral[] = [];

  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "select"
    ) {
      const receiver = node.expression.expression;

      const name = ts.isCallExpression(receiver)
        ? receiver.arguments[0]
        : receiver;

      const columns = node.arguments[0];

      if (
        name &&
        (ts.isStringLiteral(name) || ts.isIdentifier(name)) &&
        name.text === table &&
        columns &&
        ts.isStringLiteral(columns)
      ) {
        const keys = new Set(columns.text.split(",").map((key) => key.trim()));

        if (keys.has(field) && (!matchesColumns || matchesColumns(keys))) {
          matches.push(columns);
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(file);
  const [match] = matches;

  if (!match || matches.length !== 1) {
    throw new Error(
      `Expected one select of ${table}.${field} in ${file.fileName}`,
    );
  }

  return match;
}

function readProbes() {
  const variants = new Map<string, string>();

  const probes = reads.map(
    ([name, table, field, expected, matchesColumns], index) => {
      const file = path.join(api, "src/admin", `${name}.ts`);
      const source = readFileSync(file, "utf-8");
      const tree = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022);
      const select = projection(tree, table, field, matchesColumns);
      const columns = select.text;
      const at = select.getStart(tree);

      const wrong =
        columns === "id"
          ? "id:email"
          : columns
              .split(",")
              .filter((column) => column.trim() !== field)
              .join(",");

      const variant = path.join(api, "src/admin", `${name}.wrong-${index}.ts`);

      variants.set(
        variant,
        source.slice(0, at) + JSON.stringify(wrong) + source.slice(select.end),
      );

      return {
        file,
        variant,
        at,
        field,
        expected,
        name,
        columns,
        table,
        matchesColumns,
      };
    },
  );

  return {
    files: new Set(probes.map((probe) => probe.file)),
    probes,
    variants,
  };
}

type Probe = ReturnType<typeof readProbes>["probes"][number];

function compileReads() {
  const config = ts.getParsedCommandLineOfConfigFile(
    path.join(api, "tsconfig.json"),
    { noEmit: true, incremental: false },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        );
      },
    },
  );

  if (!config || config.errors.length) {
    throw new Error("Cannot load the API compiler options");
  }

  const { files, probes, variants } = readProbes();
  const host = ts.createCompilerHost(config.options);
  const read = host.readFile.bind(host);

  host.readFile = (file) => variants.get(path.resolve(file)) ?? read(file);

  const program = ts.createProgram(
    [...files, ...variants.keys()],
    config.options,
    host,
  );

  return { files, program, probes };
}

let classic: ReturnType<typeof compileReads> | undefined;

const classicReads = () => (classic ??= compileReads());

function compilerInput(program: ts.Program, file: string) {
  const loaded = program.getSourceFile(file);

  if (!loaded) {
    throw new Error(`Missing compiler input ${file}`);
  }

  return loaded;
}

interface Refusal {
  start: number;
  code: number;
  message: string;
}

interface CompiledReads {
  files: ReadonlySet<string>;
  probes: Probe[];
  clean: (file: string) => string[];
  refusals: (variant: string) => Refusal[];
}

const REFUSALS = [2322, 2339, 2345, 2769];

const NATIVE_REFUSALS = new Map([
  [`${detail} donation_crm_links.staged_gift_id`, [2322, 2339, 2741, 2769]],
  [`${reports} donations.amount`, [2322, 2339, 2741, 2769]],
]);

function classicDiagnostics(): CompiledReads {
  const { files, program, probes } = classicReads();

  return {
    files,
    probes,
    clean: (file) =>
      ts
        .getPreEmitDiagnostics(program, compilerInput(program, file))
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        ),
    refusals: (variant) =>
      program
        .getSemanticDiagnostics(compilerInput(program, variant))
        .map((diagnostic) => ({
          start: diagnostic.start ?? 0,
          code: diagnostic.code,
          message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        })),
  };
}

function nativeDiagnostics(): CompiledReads {
  const { files, probes, variants } = readProbes();

  const { diagnostics } = compileNativeOverlay({
    config: path.join(api, "tsconfig.json"),
    compilerOptions: { noEmit: true, incremental: false },
    roots: [...files, ...variants.keys()],
    files: variants,
  });

  const located = (file: string) =>
    diagnostics.filter((diagnostic) => diagnostic.file === file);

  return {
    files,
    probes,
    clean: (file) =>
      located(file).map((diagnostic) => nativeMessageText(diagnostic, " ")),
    refusals: (variant) => {
      const tree = ts.createSourceFile(
        variant,
        variants.get(variant) ?? "",
        ts.ScriptTarget.ES2022,
      );

      return located(variant).map((diagnostic) => ({
        start: tree.getPositionOfLineAndCharacter(
          diagnostic.line - 1,
          diagnostic.column - 1,
        ),
        code: diagnostic.code,
        message: nativeMessageText(diagnostic, " "),
      }));
    },
  };
}

function selectedType(checker: ts.TypeChecker, call: ts.Node, field: string) {
  const result = checker.getAwaitedType(checker.getTypeAtLocation(call));
  const data = result?.getProperty("data");

  const row =
    data &&
    checker
      .getNonNullableType(checker.getTypeOfSymbolAtLocation(data, call))
      .getNumberIndexType();

  const property = row?.getProperty(field);

  if (!property) {
    throw new Error(
      `Missing projected field ${field} in ${call.getSourceFile().fileName}`,
    );
  }

  return checker.typeToString(
    checker.getTypeOfSymbolAtLocation(property, call),
  );
}

test("checks the selected fields of Admin reads", () => {
  const { program, probes } = classicReads();
  const checker = program.getTypeChecker();

  for (const {
    file,
    field,
    expected,
    name,
    columns,
    table,
    matchesColumns,
  } of probes) {
    const label = `${name} selecting ${columns}`;

    const call = projection(
      compilerInput(program, file),
      table,
      field,
      matchesColumns,
    ).parent;

    expect(selectedType(checker, call, field), label).toBe(expected);
  }
}, 120_000);

test.each([
  ["the classic compiler", classicDiagnostics, () => REFUSALS],
  [
    "the native compiler",
    nativeDiagnostics,
    ({ name, table, field }: Probe) =>
      NATIVE_REFUSALS.get(`${name} ${table}.${field}`) ?? REFUSALS,
  ],
])(
  "rejects wrong projections at their consumers under %s",
  (_compiler, compile, codes) => {
    const { files, probes, clean, refusals } = compile();

    for (const file of files) {
      expect(clean(file), file).toEqual([]);
    }

    for (const probe of probes) {
      const { variant, at, field, name, columns } = probe;
      const label = `${name} selecting ${columns}`;
      const reason = columns === "id" ? "string | null" : `'${field}'`;

      const rejected = refusals(variant).some(
        (diagnostic) =>
          diagnostic.start > at &&
          codes(probe).includes(diagnostic.code) &&
          diagnostic.message.includes(reason),
      );

      expect.soft(rejected, label).toBe(true);
    }
  },
  120_000,
);
