import ts from "typescript";
import { describe, expect, it } from "vitest";

import {
  calledName,
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";

const FAMILIES = `${DOMAIN}reversal-families.ts`;
const REGISTER = "packages/api/src/workflows/chunk-jobs.ts";
const DOOR = "packages/api/src/identity/tenant-guard.ts";
const QUESTION = "checkTarget";

const QUESTIONS = new Set(["familyImportable", "familiesWithoutWay"]);

const OPENERS = new Set([
  "createImportRecords",
  "createFileRecords",
  "createReviewRecords",
  "openFileChunk",
  "openPlanChunk",
  "openImportChunk",
  "openHeldReview",
  "startWaitingImport",
]);

const GIVEN_AN_OPEN_IMPORT = [
  "import-file-commands.ts",
  "import-people.ts",
  "plan-edits.ts",
  "row-download.ts",
].map((file) => `${DOMAIN}${file}`);

const PLANS_AND_WRITES = [
  "request_data_import_plan",
  "confirm_data_import",
  "resume_data_import",
  "start_waiting_import",
  "open_import_plan",
  "stage_import_plan_rows",
  "record_import_plan_rows",
  "finish_import_plan",
  "read_import_chunk",
  "record_import_outcomes",
  "read_held_review",
  "settle_held_review",
  "bring_in_held_import_row",
];

const WITHOUT_THE_QUESTION = [
  "legal-hold-job.ts",
  "retention-sweep-job.ts",
  "reversal-job.ts",
  "reversal-notice-job.ts",
].map((file) => `${DOMAIN}${file}`);

const sources = repositorySources();

function callsOf(file: string, text: string): ReadonlySet<string> {
  const names = new Set<string>();

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      names.add(calledName(node.expression));
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return names;
}

const callersOf = (files: Sources, wanted: ReadonlySet<string>) =>
  [...phase30Files(files).modules].filter((file) => {
    const text = files.get(file) ?? "";

    return (
      [...wanted].some((name) => text.includes(name)) &&
      [...callsOf(file, text)].some((name) => wanted.has(name))
    );
  });

const asks = (files: Sources, file: string) =>
  callsOf(file, files.get(file) ?? "").has(QUESTION);

const opensWithoutAsking = (files: Sources) =>
  callersOf(files, OPENERS)
    .filter((file) => !asks(files, file))
    .sort();

const jobsWithoutAsking = (files: Sources) =>
  importsOf(files.get(REGISTER) ?? "").flatMap((specifier) => {
    const file = resolve(files, REGISTER, specifier);

    return file?.startsWith(DOMAIN) === true && !asks(files, file)
      ? [file]
      : [];
  });

const filesNaming = (files: Sources, names: readonly string[]) =>
  [...files].flatMap(([file, text]) =>
    names.some((name) => new RegExp(`["'\`]${name}["'\`]`).test(text))
      ? [file]
      : [],
  );

describe("#2589 no plan and no write skips the question for a way to correct", () => {
  it("is asked in one check and at the switch, and nowhere else", () => {
    expect(
      callersOf(sources, QUESTIONS).filter((file) => file !== FAMILIES),
    ).toEqual([
      `${DOMAIN}activation-operations.ts`,
      `${DOMAIN}switch-state.ts`,
    ]);
  });

  it("is asked by every module that opens an import, a check or a held row by itself", () => {
    expect(opensWithoutAsking(sources)).toEqual(GIVEN_AN_OPEN_IMPORT);
  });

  it("is asked by every job except the ones that take back, delete or keep", () => {
    expect(jobsWithoutAsking(sources)).toEqual(WITHOUT_THE_QUESTION);
  });

  it("covers every place that names a database command for a plan or a write", () => {
    expect(filesNaming(sources, PLANS_AND_WRITES)).toEqual([
      `${DOMAIN}held-review-records.ts`,
      `${DOMAIN}import-job-records.ts`,
      `${DOMAIN}import-plan-records.ts`,
      `${DOMAIN}import-records.ts`,
      DOOR,
    ]);
  });

  it("would find a route that opens an import by itself", () => {
    const route = "apps/admin/app/api/data-tools/shortcut/route.ts";

    const files = new Map([
      [
        route,
        `import { createImportRecords } from "../../../../../../${DOMAIN}import-records";
         export const POST = () => createImportRecords(client, tenantId).confirm(target);`,
      ],
      [`${DOMAIN}import-records.ts`, ""],
    ]);

    expect(opensWithoutAsking(files)).toEqual([route]);
  });

  it("would find a new job that doesn't ask", () => {
    const job = `${DOMAIN}gift-file-job.ts`;

    const files = new Map([
      [REGISTER, 'import "../admin/imports-migration/gift-file-job";'],
      [job, "export const createGiftFileJob = () => ({ boundaryCheck });"],
    ]);

    expect(jobsWithoutAsking(files)).toEqual([job]);
    files.set(job, "const job = async () => await checkTarget(read);");
    expect(jobsWithoutAsking(files)).toEqual([]);
  });

  it("would find a database command called past the records", () => {
    const route = "apps/admin/app/api/data-tools/shortcut/route.ts";

    expect(
      filesNaming(
        new Map([[route, 'client.rpc("confirm_data_import", {})']]),
        PLANS_AND_WRITES,
      ),
    ).toEqual([route]);
  });
});
