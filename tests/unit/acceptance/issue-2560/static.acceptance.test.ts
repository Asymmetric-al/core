import { readFileSync } from "node:fs";
import { Socket } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { COMMON_HEADERS } from "../../../../packages/api/src/admin/imports-migration/common-headers";
import { DATA_TOOLS_STRINGS } from "../issue-2545/data-tools-strings";
import { confirmedImport } from "../issue-2557/job-scenarios";
import {
  DOMAIN,
  importsOf,
  phase30Files,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";
import { checked, columnsStage, named, preparedOf, TEMPLATE } from "./harness";

const NAME = "20270357366663_al2560_columns_step.sql";

const HEAVY_JOB = "20270357366639_al2571_one_heavy_job.sql";
const CONFIRM = "20270357366638_al2571_confirm_what_was_seen.sql";
const ADD_ONLY = "20270357366525_al2568_add_only.sql";

const functionIn = (text: string, name: string) =>
  new RegExp(
    `CREATE (?:OR REPLACE )?(FUNCTION tenant_guard\\.${name}\\([\\s\\S]*?\\n\\$\\$;)`,
  ).exec(text)?.[1] ?? "";

const OUTSIDE_SERVICE =
  /(?:^|[/@_-])(?:ai|ai-sdk|openai|anthropic|claude|gemini|genai|mistral|cohere|ollama|langchain|llamaindex|eve|eve-runtime|flatfile|oneschema|csvbox|dromo|usecsv|updog|ingestro|impler|tablefolk|osmos)(?:[/_-]|$)/i;

const VENDORS =
  /planning center|breeze|jobber|blackbaud|raiser|luminate|donorperfect|donordock|outlook|shopify|little green light|virtuous|boldtrail|sitestacker/i;

const sources = repositorySources();
const { modules, routes } = phase30Files(sources);

const readMigration = (file: string) =>
  readFileSync(`supabase/migrations/${file}`, "utf-8");

const specifiersIn = (file: string) => importsOf(sources.get(file) ?? "");

const reachedFrom = (first: string): readonly string[] => {
  const reached = new Set([first]);

  for (const file of reached) {
    for (const specifier of specifiersIn(file)) {
      reached.add(resolve(sources, file, specifier) ?? specifier);
    }
  }

  return [...reached].filter((file) => file !== first).toSorted();
};

const valueImports = (file: string) =>
  [
    ...(sources.get(file) ?? "").matchAll(
      /^import (?!type )[^;]*from "([^"]+)"/gmu,
    ),
  ].map(([, specifier]) => specifier);

describe("#2560 the matcher", () => {
  it("runs only its own two files, and takes types from one other", () => {
    expect(specifiersIn(`${DOMAIN}column-matcher.ts`).toSorted()).toEqual([
      "./column-labels",
      "./common-headers",
      "./common-headers",
      "./import-owners",
    ]);
    expect(valueImports(`${DOMAIN}column-matcher.ts`)).toEqual([
      "./common-headers",
    ]);
    expect(valueImports(`${DOMAIN}common-headers.ts`)).toEqual([]);
  });

  it("names no global that reaches a network, a file or a clock", () => {
    for (const file of ["column-matcher.ts", "common-headers.ts"]) {
      expect(sources.get(`${DOMAIN}${file}`)).not.toMatch(
        /\b(?:fetch|XMLHttpRequest|WebSocket|process|globalThis|require)\b|Date\.now|new Date|Math\.random|import\(/u,
      );
    }
  });

  it("knows each common header once, and none of them by a vendor's name", () => {
    const headers = COMMON_HEADERS.flatMap((common) => common.headers);
    const plain = headers.map((header) => header.toLowerCase());

    expect(new Set(plain).size).toBe(headers.length);
    expect(headers.filter((header) => VENDORS.test(header))).toEqual([]);
  });
});

describe("#2560 the import of people", () => {
  it.each([
    ["ai", true],
    ["@ai-sdk/openai", true],
    ["@anthropic-ai/sdk", true],
    ["@asym/eve-runtime", true],
    ["@flatfile/react", true],
    ["openai/resources", true],
    ["@asym/lib/import/cells", false],
    ["./email-lines", false],
    ["@asym/api/admin/imports-migration/import-words", false],
  ])("tells an outside service from another module: %s", (specifier, is) => {
    expect(OUTSIDE_SERVICE.test(specifier)).toBe(is);
  });

  it("imports no AI and no importer service, not indirectly either", () => {
    expect(modules.size).toBeGreaterThan(50);

    const files = [...modules, ...routes];

    const direct = files.flatMap((file) =>
      specifiersIn(file).flatMap((specifier) =>
        OUTSIDE_SERVICE.test(specifier) ? [`${file}: ${specifier}`] : [],
      ),
    );

    expect(direct).toEqual([]);

    for (const file of [
      `${DOMAIN}import-commands.ts`,
      `${DOMAIN}people-import-job.ts`,
      "apps/admin/features/data-tools/import-page/columns-step.tsx",
    ]) {
      const reached = reachedFrom(file);

      expect(reached.length).toBeGreaterThan(5);
      expect(reached.filter((name) => OUTSIDE_SERVICE.test(name))).toEqual([]);
    }
  });

  it("names no vendor on the page", () => {
    expect(DATA_TOOLS_STRINGS.filter(({ text }) => VENDORS.test(text))).toEqual(
      [],
    );
  });
});

describe("#2560 nothing leaves Core", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens no connection from the upload to the last person added", async () => {
    const connect = vi.spyOn(Socket.prototype, "connect");
    const request = vi.spyOn(globalThis, "fetch");
    const world = await columnsStage();

    await preparedOf(world, (await named(world, TEMPLATE)).id);
    await checked(world);

    const running = await confirmedImport(world.world);

    await running.start();
    await expect(running.drain()).resolves.toMatchObject([
      { outcome: "completed", result: { added: 3, notAdded: 0 } },
    ]);

    expect(request).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("#2560 migration and CI", () => {
  it("names its rollback", () => {
    expect(readMigration(NAME)).toContain(`Down: rollback_${NAME}`);
  });

  it.each([
    ["confirm_data_import", HEAVY_JOB],
    ["count_import_people", CONFIRM],
    ["read_data_import", HEAVY_JOB],
    ["read_data_import_header", "20270357366599_al2558_import_files.sql"],
    ["read_import_chunk", ADD_ONLY],
    ["read_import_chunk_sources", ADD_ONLY],
  ])("restores %s of %s", (name, origin) => {
    const before = functionIn(readMigration(origin), name);

    expect(before).not.toBe("");
    expect(functionIn(readMigration(`rollback_${NAME}`), name)).toBe(before);
    expect(functionIn(readMigration(NAME), name)).not.toBe(before);
  });

  it("runs the real-database suite in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep("Verify tenant isolation (real stack)", [
      "tests/unit/acceptance/issue-2560/rights.realstack.acceptance.test.ts",
    ]);
  });
});
