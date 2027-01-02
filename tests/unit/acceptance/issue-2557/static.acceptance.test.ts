import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import {
  calledName,
  DOMAIN,
  parse,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { expectProgramSuites } from "../shared/realstack-step";
import ts from "typescript";

const NAME = "20270357313500_al2557_import_records.sql";
const JOB_NAME = "20270357352550_al2557_import_job.sql";
const PLAN = "packages/lib/import/text/plan.ts";
const BUILDERS = ["planInParts", "buildPlan"];

const CALLERS = [
  "packages/api/src/admin/accounting/bank-reading.ts",
  `${DOMAIN}import-files.ts`,
];

const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

function planCallers(files: Sources) {
  const candidates = [...files].flatMap(([file, text]) =>
    BUILDERS.some((name) => text.includes(name)) ? [file] : [],
  );

  const options = { noLib: true, types: [] };

  const program = ts.createProgram(candidates, options, {
    ...ts.createCompilerHost(options),
    getCurrentDirectory: () => "",
    getSourceFile: (file) => {
      const text = files.get(file);

      return text === undefined ? undefined : parse(file, text);
    },
    resolveModuleNameLiterals: (imports, from) =>
      imports.map(({ text }) => {
        const file = resolve(files, from, text);

        return {
          resolvedModule: file
            ? { resolvedFileName: file, extension: ts.Extension.Ts }
            : undefined,
        };
      }),
  });

  const checker = program.getTypeChecker();

  const isBuilder = (call: ts.CallExpression): boolean => {
    const target = checker.getResolvedSignature(call)?.declaration;

    if (
      target !== undefined &&
      ts.isMethodDeclaration(target) &&
      target.getSourceFile().fileName === `${DOMAIN}import-commands.ts` &&
      target.name.getText() === "buildPlan"
    ) {
      return false;
    }

    return (
      BUILDERS.includes(calledName(call.expression)) ||
      (target !== undefined &&
        ts.isFunctionDeclaration(target) &&
        BUILDERS.includes(target.name?.text ?? ""))
    );
  };

  const callsBuilder = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) && isBuilder(node)) ||
    ts.forEachChild(node, callsBuilder) === true;

  return candidates.filter((file) => {
    const tree = program.getSourceFile(file);

    return file !== PLAN && tree !== undefined && callsBuilder(tree);
  });
}

describe("#2557 one plan builder", () => {
  it("is the shared one, asked by one import module and the bank statement reader", () => {
    expect(sources.get(PLAN)).toContain("export async function planInParts");
    expect(planCallers(sources)).toEqual(CALLERS);
  });

  it("distinguishes a request for a check from another caller of either shared builder", () => {
    const handlers = `${DOMAIN}import-handlers.ts`;
    const files = new Map(sources);
    const endpoint = sources.get(handlers) ?? "";

    files.set(`${DOMAIN}request-only.ts`, endpoint);
    files.set(
      "other.ts",
      'import * as commands from "@asym/lib/import/text"; commands.buildPlan(text, review);',
    );
    files.set(
      "alias.ts",
      'import { planInParts as plan } from "@asym/lib/import/text"; plan(read, review);',
    );
    files.set(
      handlers,
      `${endpoint}\nimport { buildPlan } from "@asym/lib/import/text"; buildPlan(text, review);`,
    );
    expect(planCallers(files)).toEqual([
      ...CALLERS,
      handlers,
      "other.ts",
      "alias.ts",
    ]);
  });

  it("reaches the first importer's code from no Phase 30 module", () => {
    expect(modules).toContain(`${DOMAIN}import-commands.ts`);
    expect(
      modules.filter((file) =>
        /import_batches|import-batch|crm\/imports|\/imports\/(?!migration|\$\{)/.test(
          sources.get(file) ?? "",
        ),
      ),
    ).toEqual([]);
  });
});

describe("#2557 the import job", () => {
  it("shares the chunk register with the read of the file and the check, which have their own subject types and so their own chunks", () => {
    expect(CHUNK_JOBS.map(({ subjectType }) => subjectType)).toEqual([
      "import_file",
      "import_plan",
      "import",
      "import_review",
      "import_reversal",
      "import_reversal_notice",
      "import_sweep",
      "import_legal_hold",
      "support_route_resume",
    ]);
  });

  it("takes the size of a chunk and its lease from the profile only", () => {
    const text = sources.get(`${DOMAIN}people-import-job.ts`) ?? "";

    expect(text).toContain("importProfiles.exact(");
    expect(text).toContain("{ chunkSize: chunkRows, leaseSeconds }");
  });
});

describe("#2557 owners", () => {
  it("are not connected yet, so no file can be taken in", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });
});

describe("#2557 migration and CI", () => {
  const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

  it("names its rollback, which drops the six tables", () => {
    expect(sql).toContain(`Down: rollback_${NAME}`);

    const rollback = readFileSync(
      `supabase/migrations/rollback_${NAME}`,
      "utf-8",
    );

    const created = [...sql.matchAll(/^CREATE TABLE (\S+) \($/gm)].map(
      ([, table]) => table,
    );

    expect(created).toHaveLength(6);
    expect(created.filter((table) => !rollback.includes(`${table}`))).toEqual(
      [],
    );
  });

  it("changes only the start of the job in Confirm, and its rollback restores part 1", () => {
    const bodyIn = (file: string) => {
      const text = readFileSync(`supabase/migrations/${file}`, "utf-8");
      const start = text.indexOf("FUNCTION tenant_guard.confirm_data_import(");

      return text.slice(start, text.indexOf("\n$$;", start));
    };

    const original = bodyIn(NAME);
    const changed = bodyIn(JOB_NAME);

    expect(bodyIn(`rollback_${JOB_NAME}`)).toBe(original);
    expect(
      original
        .split("\n")
        .filter((line) => !changed.includes(line))
        .map((line) => line.trim()),
    ).toEqual([
      "RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));",
      "RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));",
    ]);
    expect(changed).toContain("INSERT INTO public.workflow_dispatch_requests");
  });

  it("runs the real-database suites in the integration job", () => {
    expect.hasAssertions();
    expectProgramSuites([
      "tests/unit/acceptance/issue-2557/import-records.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-2557/import-job.realstack.acceptance.test.ts",
    ]);
  });
});
