import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dataToolsDoubles } from "../../../../apps/admin/data-tools-doubles";
import { bindDataTools } from "../../../../apps/admin/features/data-tools/bindings";
import {
  GRANTED_PAGES,
  UNKNOWN_PAGE,
} from "../../../../apps/admin/features/data-tools/page-address";
import { DATA_TOOLS_DESTINATION } from "../../../../packages/config/data-tools";
import {
  importsOf,
  parse,
  repositorySources,
  resolve,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { routeProblems, SEGMENT } from "./route-rules";

const sources = repositorySources();
const layout = `${SEGMENT}layout.tsx`;
const DESTINATION = "packages/config/data-tools.ts";

const withFiles = (files: Record<string, string>): Sources =>
  new Map([...sources, ...Object.entries(files)]);

const importersOf = (target: string) =>
  [...sources].flatMap(([file, text]) =>
    importsOf(text).some(
      (specifier) =>
        resolve(sources, file, specifier) === target ||
        `packages/${specifier.replace(/^@asym\//, "")}.ts` === target,
    )
      ? [file]
      : [],
  );

const isClient = (file: string) =>
  /^\s*["']use client["']/.test(sources.get(file) ?? "");

const dataToolsFiles = [...sources.keys()].filter((file) =>
  /^apps\/.+\/data-tools\//.test(file),
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("#2556 no production build can bind the doubles", () => {
  const environment = (changes: Record<string, string>) => {
    const all = {
      NODE_ENV: "development",
      NEXT_PHASE: "phase-development-server",
      E2E_AUTH_BYPASS: "true",
      VERCEL: "",
      VERCEL_ENV: "",
      VERCEL_TARGET_ENV: "",
      ...changes,
    };

    for (const [name, value] of Object.entries(all)) {
      vi.stubEnv(name, value);
    }
  };

  it("binds them on a development server with the e2e sign-in on", () => {
    environment({});

    expect(Object.keys(dataToolsDoubles())).toEqual([
      "@/features/data-tools/bindings",
    ]);
  });

  it.each([
    ["a production process", { NODE_ENV: "production" }],
    ["a test process", { NODE_ENV: "test" }],
    ["a build run as development", { NEXT_PHASE: "phase-production-build" }],
    ["the e2e sign-in off", { E2E_AUTH_BYPASS: "" }],
    ["a build on Vercel", { VERCEL: "1" }],
    ["a preview deployment", { VERCEL_ENV: "preview" }],
    ["a production deployment", { VERCEL_ENV: "production" }],
    ["a staging deployment", { VERCEL_TARGET_ENV: "staging" }],
  ])("never binds them with %s", (_name, changes) => {
    environment(changes);

    expect(dataToolsDoubles()).toEqual({});
  });

  it("ships a product binding that says the module is absent", async () => {
    await expect(
      bindDataTools(async () => await Promise.resolve("anything")),
    ).resolves.toBeNull();
  });

  it("names the doubles in the build configuration only", () => {
    const naming = [...sources].flatMap(([file, text]) =>
      /data-tools-(?:bindings|scenario)|asym_e2e_data_tools/.test(text)
        ? [file]
        : [],
    );

    expect(naming).toEqual(["apps/admin/data-tools-doubles.ts"]);
    expect(importersOf("apps/admin/data-tools-doubles.ts")).toEqual([
      "apps/admin/next.config.ts",
    ]);
  });
});

describe("#2556 a hidden entry stays on the server", () => {
  it("imports the destination from server files only", () => {
    const importers = importersOf(DESTINATION);

    expect(importers).toEqual(["apps/admin/features/data-tools/menu.ts"]);
    expect(importers.filter(isClient)).toEqual([]);

    expect(
      importersOf("apps/admin/features/data-tools/menu.ts").filter(isClient),
    ).toEqual([]);
  });

  it("names Data Tools in no menu, tile, command or assistant list", () => {
    const offering = [...sources].flatMap(([file, text]) =>
      !dataToolsFiles.includes(file) &&
      file !== DESTINATION &&
      /["'`]\/data-tools|Data Tools/.test(text)
        ? [file]
        : [],
    );

    expect(
      offering.filter((file) =>
        /^(?:apps\/|packages\/(?:config|lib|ui|eve-runtime)\/)/.test(file),
      ),
    ).toEqual([]);
  });

  it("gives the entry and the tile one label, address and icon", () => {
    const { navigation, tile } = DATA_TOOLS_DESTINATION;

    expect({
      label: navigation.title,
      address: navigation.href,
      section: navigation.section,
    }).toEqual({
      label: "Data Tools",
      address: "/data-tools",
      section: "system",
    });

    expect([tile.title, tile.route, tile.icon]).toEqual([
      navigation.title,
      navigation.href,
      navigation.icon,
    ]);
  });

  it("keeps one menu list and no assistant page list", () => {
    expect(
      [
        "apps/admin/features/mission-control/components/app-shell/index.tsx",
        "packages/lib/mission-control/nav.ts",
        "apps/admin/app/eve/page-context.ts",
      ].filter((file) => sources.has(file)),
    ).toEqual([]);

    const lists = [...sources].flatMap(([file, text]) =>
      /^apps\/admin\/|^packages\/(?:config|lib)\//.test(file) &&
      /title:\s*["']Mission Control["'][\s\S]*href:/.test(text)
        ? [file]
        : [],
    );

    expect(lists.length).toBeLessThanOrEqual(1);
  });
});

describe("#2556 the Data Tools files", () => {
  it("keeps every page where only the proxy opens it, and none at the public address", () => {
    const pagesUnder = (address: string) =>
      [...sources.keys()].filter((file) =>
        file.startsWith(`apps/admin/app/(app)${address}`),
      );

    expect(SEGMENT).toBe(`apps/admin/app/(app)${GRANTED_PAGES}/data-tools/`);
    expect(pagesUnder(`${GRANTED_PAGES}/`).length).toBeGreaterThan(5);
    expect(pagesUnder("/data-tools")).toEqual([]);
    expect(pagesUnder(UNKNOWN_PAGE)).toEqual([]);
  });

  it("reads no privileged database client", () => {
    const area = [
      ...dataToolsFiles,
      "packages/api/src/admin/imports-migration/data-tools-area.ts",
      "packages/api/src/admin/imports-migration/signed-in-switches.ts",
    ];

    expect(area.length).toBeGreaterThan(20);

    expect(
      area.filter((file) =>
        /supabaseAdmin|supabase\/admin|service_role|\.from\(/.test(
          sources.get(file) ?? "",
        ),
      ),
    ).toEqual([]);
  });

  it("caches nothing between people", () => {
    expect(
      dataToolsFiles.filter((file) =>
        /["']use cache|unstable_cache|cacheLife|cacheTag|force-static/.test(
          sources.get(file) ?? "",
        ),
      ),
    ).toEqual([]);
  });

  it("writes every sentence through the registered words", () => {
    const loose = dataToolsFiles.flatMap((file) => {
      const found: string[] = [];

      const visit = (node: ts.Node) => {
        if (ts.isJsxText(node) && /[a-z]/i.test(node.text)) {
          found.push(`${file}: ${node.text.trim()}`);
        }

        if (
          ts.isJsxAttribute(node) &&
          /^(?:aria-label|title|description|placeholder|label)$/.test(
            node.name.getText(),
          ) &&
          node.initializer !== undefined &&
          ts.isStringLiteral(node.initializer)
        ) {
          found.push(`${file}: ${node.initializer.text}`);
        }

        ts.forEachChild(node, visit);
      };

      visit(parse(file, sources.get(file) ?? ""));

      return found;
    });

    expect(loose).toEqual([]);
  });
});

describe("#2556 the Data Tools route guard", () => {
  it("passes the segment as it stands", () => {
    expect(sources.has(layout)).toBe(true);
    expect(routeProblems(sources)).toEqual([]);
  });

  const page = `${SEGMENT}broken/page.tsx`;
  const table = "@asym/ui/components/shadcn/data-table";

  it.each([
    ["a raw table", "export default () => <table />;", "renders a raw table"],
    [
      "its own grid",
      'export default () => <div role="grid" />;',
      "builds its own grid",
    ],
    [
      "a fork",
      "function PeopleTable() { return null; }\nexport default PeopleTable;",
      "defines PeopleTable",
    ],
    [
      "the plain shared table",
      `import { DataTable } from "${table}";\nexport default () => <DataTable />;`,
      `imports DataTable from ${table}`,
    ],
    [
      "another table module",
      'import { Table } from "@asym/ui/components/shadcn/table";\nexport default Table;',
      "imports @asym/ui/components/shadcn/table",
    ],
    [
      "a table library",
      'import { useReactTable } from "@tanstack/react-table";\nexport default useReactTable;',
      "imports @tanstack/react-table",
    ],
    [
      "a second shell",
      "export default () => <PageShell />;",
      "renders a second PageShell",
    ],
  ])("fails a page with %s", (_name, text, problem) => {
    expect(routeProblems(withFiles({ [page]: text }))).toEqual([
      `${page} ${problem}`,
    ]);
  });

  it("fails a table one import away from its page", () => {
    const part = "apps/admin/features/data-tools/components/list.tsx";

    expect(
      routeProblems(
        withFiles({
          [page]:
            'import { List } from "@/features/data-tools/components/list";\nexport default List;',
          [part]: "export const List = () => <table />;",
        }),
      ),
    ).toEqual([`${part} renders a raw table`]);
  });

  it("fails a table in a helper outside the feature's own folder", () => {
    const helper = "apps/admin/features/imports/rows-view.tsx";

    expect(
      routeProblems(
        withFiles({
          [page]:
            'import { Rows } from "@/features/imports/rows-view";\nexport default Rows;',
          [helper]: "export const Rows = () => <table />;",
        }),
      ),
    ).toEqual([`${helper} renders a raw table`]);
  });

  it.each([
    ["the responsive table", `import { DataTableResponsive } from "${table}";`],
    [
      "the editable data grid",
      'import { DataGrid } from "@asym/ui/components/shadcn/data-grid";',
    ],
    [
      "the task list",
      'import { TaskList } from "@asym/ui/components/primitives/task-list";',
    ],
  ])("passes a page with %s", (_name, text) => {
    expect(
      routeProblems(
        withFiles({ [page]: `${text}\nexport default () => null;` }),
      ),
    ).toEqual([]);
  });

  it("fails a page outside the segment's shell", () => {
    const outside = "apps/admin/app/(wide)/data-tools/extra/page.tsx";

    expect(
      routeProblems(withFiles({ [outside]: "export default () => null;" })),
    ).toEqual([`${outside} is outside the segment's PageShell`]);
  });

  it("fails a layout without the shell", () => {
    expect(
      routeProblems(
        withFiles({
          [layout]: "export default ({ children }) => <main>{children}</main>;",
        }),
      ),
    ).toEqual([`${layout} does not render its pages in PageShell`]);
  });
});
