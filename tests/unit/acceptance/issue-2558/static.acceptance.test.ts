import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";
import ts from "typescript";

import { FILE_BUCKET } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { LIVE_IMPORT_OWNERS } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";

const NAME = "20270357460000_al2558_import_files.sql";
const sources = repositorySources();
const modules = [...phase30Files(sources).modules];

const custodyUsers = (port: string) =>
  modules.filter((file) => {
    let uses = false;

    const visit = (node: ts.Node) => {
      uses ||=
        ts.isCallExpression(node) &&
        node.expression.getText().endsWith(`custody.${port}`);
      ts.forEachChild(node, visit);
    };

    visit(parse(file, sources.get(file) ?? ""));

    return uses;
  });

describe("#2558 the bytes of a file", () => {
  it("are written by the upload only, and read behind the safety verdict only", () => {
    const files = [`${DOMAIN}import-file-commands.ts`];

    expect(custodyUsers("take")).toEqual(files);
    expect(custodyUsers("place")).toEqual(files);
    expect(custodyUsers("finish")).toEqual(files);
    expect(custodyUsers("discard")).toEqual(files);
    expect(custodyUsers("read").toSorted()).toEqual([
      `${DOMAIN}import-file-job.ts`,
      `${DOMAIN}import-files.ts`,
      `${DOMAIN}import-plan-job.ts`,
    ]);
  });

  it("never pass through Core: its route takes JSON, and only the page sends them, to the one private bucket", () => {
    const page = "apps/admin/features/data-tools/import-page/import-api.ts";

    const naming = (words: RegExp) =>
      modules.filter((file) => words.test(sources.get(file) ?? ""));

    expect(FILE_BUCKET).toBe("staff-import-files");
    expect(naming(/fileBytes|request\.body\b|arrayBuffer\(\)/)).toEqual([
      "apps/admin/features/data-tools/import-page/file-uploads.ts",
    ]);
    expect(naming(/putToSignedAddress|octet-stream/)).toEqual([page]);
    expect(naming(/["'`]staff-import-files/)).toEqual([
      `${DOMAIN}import-answers.ts`,
    ]);
    expect(naming(/\bFILE_BUCKET\b/).toSorted()).toEqual(
      [page, `${DOMAIN}import-answers.ts`].toSorted(),
    );
  });

  it("go to no other host and to no AI service", () => {
    const own = modules.filter((file) =>
      /import-file|import-page\//.test(file),
    );

    expect(own).toContain(`${DOMAIN}import-file-job.ts`);
    expect(
      own.filter(
        (file) =>
          /https?:\/\//.test(sources.get(file) ?? "") ||
          importsOf(sources.get(file) ?? "").some((name) =>
            /^(?:ai|@ai-sdk\/|openai|@anthropic-ai\/|@asym\/eve)/.test(name),
          ),
      ),
    ).toEqual([]);
  });

  it("can't be taken in yet, because no owner is connected", () => {
    expect(LIVE_IMPORT_OWNERS).toBeUndefined();
  });
});

describe("#2558 migration and CI", () => {
  it("names its rollback, and replaces no function", () => {
    const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

    expect(sql).toContain(`Down: rollback_${NAME}`);
    expect(sql).not.toMatch(/CREATE OR REPLACE|DROP FUNCTION/);
  });

  it("compares the states of an upload only when its state changes, and gives a wide file time to be stored", () => {
    const sql = readFileSync(`supabase/migrations/${NAME}`, "utf-8");

    expect(sql).toMatch(
      /CREATE TRIGGER imports_migration_uploads_forward_only\s+AFTER UPDATE ON public\.imports_migration_uploads\s+FOR EACH ROW\s+WHEN \(OLD\.state IS DISTINCT FROM NEW\.state\)/u,
    );
    expect(sql).toMatch(
      /CREATE FUNCTION public\.finish_import_file_read\([^$]+SET statement_timeout = '60s'\s+AS \$\$/u,
    );
    expect(sql).not.toMatch(/to_jsonb\(v?_?upload/u);
  });

  it("runs the real-database suites in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2558/import-files.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-2558/file-step.realstack.acceptance.test.ts",
    ]);
  });
});
