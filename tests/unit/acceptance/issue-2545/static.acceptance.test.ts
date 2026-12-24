import { beforeAll, describe, expect, it } from "vitest";

import { DOMAIN, repositorySources, WRAPPER } from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { read } from "./harness";
import { confinementProblems, wrapperCallProblems } from "./source-rules";

const REVIEW_RULES = "docs/ai/rules/review-bots.md";
const HOLD_CHECK = "node scripts/github/q21-hold-check.mts";

const ROUTE = "apps/admin/app/api/admin/anything/route.ts";
const MODULE = "packages/api/src/anything/handler.ts";

const wrapped = `import { withImportsOperation } from "../admin/imports-migration/with-imports-operation";
export const GET = withImportsOperation(async () => answer());`;

const direct = `import { OUTCOMES } from "../admin/imports-migration/outcome-codes";
import { withOperation } from "../shared/with-operation";
export const GET = withOperation(async () => answer(OUTCOMES));`;

let sources: Sources;

beforeAll(() => {
  sources = repositorySources();
});

const problemsWith = (files: Readonly<Record<string, string>>) =>
  confinementProblems(new Map([...sources, ...Object.entries(files)]));

const mounted = (handler: string) => ({
  [ROUTE]: `export { GET } from "../../../../../../packages/api/src/anything/handler";`,
  [MODULE]: handler,
});

const inModule = (line: string) =>
  problemsWith({ [`${DOMAIN}fixture.ts`]: line });

describe("#2545 Phase 30 confinement", () => {
  it("holds for every Phase 30 file in the repository", () => {
    expect([...sources.keys()]).toContain(WRAPPER);
    expect(confinementProblems(sources)).toEqual([]);
  });

  it("accepts a route built with the wrapper, in any folder", () => {
    expect(problemsWith(mounted(wrapped))).toEqual([]);
  });

  it.each([
    ["calls withOperation directly", mounted(direct)],
    [
      "reaches Phase 30 code through another module",
      {
        ...mounted(`import { list } from "./list";
export async function GET() { return list(); }`),
        "packages/api/src/anything/list.ts": `import { refusal } from "../admin/imports-migration/outcome-codes";
export const list = () => refusal("import_not_found");`,
      },
    ],
    [
      "sits under a Data Tools address without importing Phase 30 code",
      {
        "apps/admin/app/api/admin/data-tools/imports/route.ts":
          "export async function POST() { return new Response(); }",
      },
    ],
    [
      "borrows the wrapper's name",
      mounted(`import { OUTCOMES } from "../admin/imports-migration/outcome-codes";
const withImportsOperation = (run) => run;
export const GET = withImportsOperation(async () => answer(OUTCOMES));`),
    ],
    [
      "renames a local handler on export",
      mounted(`import { OUTCOMES } from "../admin/imports-migration/outcome-codes";
const list = async () => answer(OUTCOMES);
export { list as GET };`),
    ],
  ])("refuses a route that %s", (_name, files) => {
    expect(problemsWith(files).join("\n")).toMatch(
      /(?:GET|POST) is not built with withImportsOperation/,
    );
  });

  it.each([
    ["the console", "console.error(value);"],
    ["the console by name", 'globalThis["console"].error(value);'],
    ["standard output", "process.stdout.write(value);"],
    ["Sentry", 'import * as Sentry from "@sentry/nextjs";'],
    [
      "the Sentry wrapper",
      'import { captureError } from "@asym/lib/monitoring/sentry";',
    ],
    ["the monitoring barrel", 'await import("@asym/lib/monitoring");'],
    [
      "the audit logger",
      'import { createAuditLogger } from "@asym/lib/audit/logger";',
    ],
    ["a raw audit entry", "audit.logExport(value);"],
    ["the workflow events", 'import "../../workflows/events";'],
    ["the workflow dispatcher", 'import "../../workflows/dispatch";'],
    ["an event client", "client.send(value);"],
    ["a direct function call", 'step.invoke("import", value);'],
    [
      "the shared failure log",
      'import { logApiError } from "../../shared/http-errors";',
    ],
  ])("refuses a Phase 30 module that uses %s", (_name, line) => {
    expect(inModule(line).join("\n")).toContain("the telemetry helper");
  });

  it.each([
    `throw new Error(\`Could not read \${fileName}\`);`,
    'throw new Error("Could not read " + fileName);',
    "throw new Error(fileName);",
    `throw new ApiHttpError(400, \`Bad \${header}\`);`,
    "throw Error(cell);",
    'throw new Error("Failed", { cause: row });',
    `class RowError extends Error { constructor(row) { super(\`Bad \${row}\`); } }`,
    "error.message = cell;",
    `answer({ error: \`Bad \${cell}\` });`,
    'answer({ message: "Bad " + cell });',
    `answer({ error: (\`Bad \${cell}\`) });`,
    `answer({ error: isBad ? \`Bad \${cell}\` : "Fixed." });`,
    `answer({ reason: known ?? \`Bad \${cell}\` });`,
    `answer({ reason: known || "Bad " + cell });`,
    `const text = \`Bad \${cell}\`; answer({ error: text });`,
    `const message = \`Bad \${cell}\`; answer({ message });`,
    `const text = isBad ? \`Bad \${cell}\` : "Fixed."; answer({ error: text });`,
    "answer({ error: failure.message });",
    'answer({ error: failure["message"] });',
    "answer({ error: failure?.message ?? null });",
    'answer({ nextStep: ["Check", header].join(" ") });',
    'answer({ reason: "Bad ".concat(cell) });',
  ])("refuses an error message built from content: %s", (line) => {
    expect(inModule(line).join("\n")).toContain("builds an error message");
  });

  it.each([
    'import { toErrorResponse } from "../../shared/http-errors";',
    "errors.toErrorResponse(failure);",
  ])("refuses an answer built outside the wrapper: %s", (line) => {
    expect(inModule(line).join("\n")).toContain(
      "uses toErrorResponse instead of throwing a catalogue refusal",
    );
  });

  it("accepts an ordinary answer that lists rows with a reason", () => {
    expect(
      inModule("export const row = (reason) => ({ reason, error: null });"),
    ).toEqual([]);
  });

  it("accepts a screen's own message and send, and nothing else there", () => {
    const screen = "apps/admin/features/data-tools/rows.tsx";

    expect(
      problemsWith({
        [screen]: `export const Rows = ({ send, count }) => <Notice send={send} {...{ message: \`\${count} rows are ready.\` }} />;`,
      }),
    ).toEqual([]);

    for (const line of [
      "console.error(cell);",
      "client.sendEvent(cell);",
      "throw new Error(cell);",
      `answer({ error: \`Bad \${cell}\` });`,
      `answer({ reason: \`Bad \${cell}\` });`,
      `answer({ nextStep: \`Bad \${cell}\` });`,
    ]) {
      expect(problemsWith({ [screen]: line })).not.toEqual([]);
    }
  });

  it("leaves the shared job endpoint its own handlers", () => {
    const serve = "packages/api/src/workflows/serve.ts";
    const job = `${DOMAIN}import-job.ts`;

    const problems = problemsWith({
      [job]: "export const importJob = 1;",
      [serve]: `import { importJob } from "../admin/imports-migration/import-job";
${read(serve)}`,
    });

    expect(
      problems.filter((problem) => problem.includes("built with")),
    ).toEqual([]);
  });

  it("accepts a fixed error message and a catalogue refusal", () => {
    expect(
      inModule(`import { refusal } from "./outcome-codes";
export const first = () => new Error("Fixed text.");
export const second = () => refusal("import_not_found");
export const label = (count: number) => \`\${count} of twenty rows\`;`),
    ).toEqual([]);
  });

  it.each([
    'import { read } from "../../crm/twenty/client";',
    'import { read } from "@asym/api/crm/client";',
    'const column = "twenty_record_id";',
    "const id = row.twentyRecordId;",
    'const table = "crm_sync_logs";',
    'const table = "crm_record_links";',
    `const query = \`select \${id} from twenty_people\`;`,
  ])("refuses a Phase 30 module that names Twenty CRM: %s", (line) => {
    expect(inModule(line).join("\n")).toMatch(/Twenty/);
  });
});

describe("#2545 wrapper shape", () => {
  it("calls withOperation with an inline handler that takes five fields", () => {
    expect(wrapperCallProblems(read(WRAPPER))).toEqual([]);
  });

  it.each([
    "withOperation(handler);",
    "withOperation(async (context) => handler(context));",
    "withOperation(async ({ auth, request, requestId, audit, sessionClient, isPlatformOperator }) => {});",
    "withOperation(async ({ auth, request, requestId, audit }) => {});",
    "withOperation(async ({ auth, request, requestId, audit, sessionClient }, routeContext) => {});",
    "withPlatformOperation(async ({ auth, request, requestId, audit, sessionClient }) => {});",
  ])("refuses %s", (text) => {
    expect(wrapperCallProblems(text)).not.toEqual([]);
  });
});

describe("#2545 governance wiring", () => {
  it.each([
    "Any spec, ticket or acceptance text that loosens a founder-ratified clause must cite the founder's re-ratification of that clause. Without that citation, reject it in review",
    "A rule added under delegated authority may be stricter than the ratified clause. Any loosening recorded under delegated authority has no effect.",
    "Owner text changes only through that ratification, under `docs/ai/document-authority.md`.",
  ])("keeps the review rule: %s", (rule) => {
    expect(read(REVIEW_RULES).replaceAll(/\s+/g, " ")).toContain(rule);
  });

  it.each(["grill-with-docs", "to-spec"])(
    "runs the Q21 hold check from %s and its mirrors",
    (skill) => {
      const canonical = read(`docs/ai/skills/${skill}/SKILL.md`);
      expect(canonical).toContain(HOLD_CHECK);

      for (const tree of [".agents", ".claude", ".cursor"]) {
        expect(read(`${tree}/skills/${skill}/SKILL.md`)).toBe(canonical);
      }
    },
  );
});
