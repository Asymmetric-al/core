import path from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CAPABILITY_BUNDLES,
  ROLE_DEFAULT_BUNDLES,
} from "../../../../packages/auth/capabilities/bundles";
import {
  CAPABILITY_KEY_PATTERN,
  CAPABILITY_REGISTRY,
} from "../../../../packages/auth/capabilities/registry";
import {
  DATA_TOOLS_KEYS,
  DATA_TOOLS_LEVELS,
  SENSITIVE_KEYS,
} from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import {
  DOMAIN,
  importsOf,
  parse,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import type { Sources } from "../shared/phase-30-sources";
import { compileNativeOverlay } from "../../../setup/native-compiler";
import type { NativeDiagnostic } from "../../../setup/native-compiler";
import { ROOT } from "../issue-2545/harness";

const LOWEST_LEVEL = {
  view: ["imports.view"],
  manage: ["imports.prepare", "imports.run"],
  admin: [
    "imports.replace_values",
    "imports.clear_values",
    "imports.reverse",
    "imports.switch",
  ],
} as const satisfies Record<string, readonly DataToolsKey[]>;

const LEVELS = ["view", "manage", "admin"] as const;

type Placements = Readonly<
  Record<
    (typeof LEVELS)[number],
    { readonly description: string; readonly adds: readonly DataToolsKey[] }
  >
>;

function placementProblems(placements: Placements): string[] {
  const placed = LEVELS.flatMap((level) => placements[level].adds);

  return [
    ...LEVELS.flatMap((level) => [
      ...(placements[level].description.trim() === ""
        ? [`${level} has no description`]
        : []),
      ...placements[level].adds.flatMap((key) =>
        LOWEST_LEVEL[level].some((own) => own === key)
          ? []
          : [`${key} is on ${level}`],
      ),
    ]),
    ...DATA_TOOLS_KEYS.flatMap((key) =>
      placed.filter((found) => found === key).length === 1
        ? []
        : [`${key} is not placed exactly once`],
    ),
  ];
}

const ROLE_OPTIONS = new Set([
  "roleClasses",
  "roleClass",
  "roles",
  "tenantAdministrator",
  "platformOperator",
]);

const ROLE_NAMES = new Set([
  "admin",
  "donor",
  "finance",
  "hr",
  "member_care",
  "missionary",
  "mobilizer",
  "development",
  "operator_support",
  "platform_admin",
  "staff",
  "super_admin",
  "tenant_admin",
]);

const ROLE_READS = new Set([
  "confirmPlatformOperator",
  "hasContextRoleClass",
  "hasRole",
  "isPlatformOperator",
  "isTenantAdministrator",
  "requireRole",
  "requireRoleClass",
  "requireTenantAdministrator",
  "withPlatformOperation",
  "is_super_admin",
  "isSuperAdmin",
  "is_tenant_admin",
  "isTenantAdmin",
  "memberships",
  "role",
  "staffRole",
  "staff_role",
]);

const isSharedPart = (tag: ts.JsxTagNameExpression) =>
  tag
    .getSourceFile()
    .statements.some(
      (statement) =>
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text.startsWith("@asym/ui/") &&
        statement.importClause?.namedBindings !== undefined &&
        ts.isNamedImports(statement.importClause.namedBindings) &&
        statement.importClause.namedBindings.elements.some(
          ({ name }) => name.text === tag.getText(),
        ),
    );

function isAriaRole(node: ts.Node): boolean {
  if (
    !ts.isJsxAttribute(node.parent) ||
    node.parent.name !== node ||
    node.parent.initializer === undefined ||
    !ts.isStringLiteral(node.parent.initializer)
  ) {
    return false;
  }

  const { tagName } = node.parent.parent.parent;

  return /^[a-z]/.test(tagName.getText()) || isSharedPart(tagName);
}

function roleProblems(file: string, text: string): string[] {
  const problems: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && ROLE_OPTIONS.has(node.text)) {
      problems.push(`${file} passes ${node.text}`);
    }

    if (ts.isStringLiteralLike(node) && ROLE_NAMES.has(node.text)) {
      problems.push(`${file} names the role ${node.text}`);
    }

    if (
      ts.isIdentifier(node) &&
      ROLE_READS.has(node.text) &&
      !isAriaRole(node)
    ) {
      problems.push(`${file} reads ${node.text}`);
    }

    ts.forEachChild(node, visit);
  };

  visit(parse(file, text));

  return problems;
}

function phase30RoleProblems(sources: Sources): string[] {
  const { modules, routes } = phase30Files(sources);

  return [...new Set([...modules, ...routes])].flatMap((file) =>
    roleProblems(file, sources.get(file) ?? ""),
  );
}

const registryImporters = (sources: Sources) =>
  [...phase30Files(sources).modules].filter((file) =>
    importsOf(sources.get(file) ?? "").some((specifier) =>
      /auth\/capabilities(?:\/|$)/.test(specifier),
    ),
  );

const sources = repositorySources();

describe("#2548 registry", () => {
  it("holds exactly the seven keys, beside the older imports.commit", () => {
    expect(
      Object.keys(CAPABILITY_REGISTRY)
        .filter((key) => key.startsWith("imports."))
        .sort((left, right) => left.localeCompare(right)),
    ).toEqual(
      ["imports.commit", ...DATA_TOOLS_KEYS].sort((left, right) =>
        left.localeCompare(right),
      ),
    );
  });

  it.each(DATA_TOOLS_KEYS)("%s has a plain label and description", (key) => {
    const { label, description, domain } = CAPABILITY_REGISTRY[key];

    expect(key).toMatch(CAPABILITY_KEY_PATTERN);
    expect(label).toMatch(/^[A-Z][a-z]+ [a-zA-Z ]+$/);
    expect(description).toMatch(/^[A-Z].+\.$/);
    expect(domain).toBe("imports");
  });

  it("puts no Data Tools key in a bundle, so no role or default subject holds one", () => {
    const held = new Set<string>(Object.values(CAPABILITY_BUNDLES).flat());

    expect(DATA_TOOLS_KEYS.filter((key) => held.has(key))).toEqual([]);
    expect(
      Object.values(ROLE_DEFAULT_BUNDLES)
        .flat()
        .every((bundle) => Object.hasOwn(CAPABILITY_BUNDLES, bundle)),
    ).toBe(true);
  });

  it("is imported by no Phase 30 module, which names its own keys", () => {
    const file = `${DOMAIN}preview.ts`;

    expect(registryImporters(sources)).toEqual([]);
    expect(
      registryImporters(
        new Map([
          [file, 'import type { Capability } from "@asym/auth/capabilities";'],
        ]),
      ),
    ).toEqual([file]);
  });
});

describe("#2548 level placement", () => {
  it("puts each key at its lowest level, with a description for each level", () => {
    expect(placementProblems(DATA_TOOLS_LEVELS)).toEqual([]);
    expect(LOWEST_LEVEL.admin).toEqual([...SENSITIVE_KEYS]);
  });

  it.each(
    SENSITIVE_KEYS.flatMap((key) => [
      ["view", key] as const,
      ["manage", key] as const,
    ]),
  )("refuses a build that puts on %s the key %s", (level, key) => {
    const { [level]: placement } = DATA_TOOLS_LEVELS;

    expect(
      placementProblems({
        ...DATA_TOOLS_LEVELS,
        [level]: { ...placement, adds: [...placement.adds, key] },
      }),
    ).toEqual([`${key} is on ${level}`, `${key} is not placed exactly once`]);
  });

  describe("in the types", () => {
    const source = "packages/api/src/admin/imports-migration/data-tools-levels";
    const text = sources.get(`${source}.ts`) ?? "";

    const MISPLACED = [
      ["view", 'adds: ["imports.view"'],
      ["manage", 'adds: ["imports.prepare"'],
    ].flatMap(([level = "", start = ""]) =>
      SENSITIVE_KEYS.map((key) => ({
        level,
        key,
        file: path.join(ROOT, `${source}-${level}-${key}.ts`),
        text: text.replace(start, `${start}, "${key}"`),
      })),
    );

    const UNCHANGED = path.join(ROOT, `${source}-unchanged.ts`);
    let diagnostics: NativeDiagnostic[];

    beforeAll(() => {
      const files = new Map([
        [UNCHANGED, text],
        ...MISPLACED.map((mutant) => [mutant.file, mutant.text] as const),
      ]);

      ({ diagnostics } = compileNativeOverlay({
        config: path.join(ROOT, "packages/api/tsconfig.json"),
        compilerOptions: { noEmit: true, incremental: false, rootDir: ROOT },
        roots: [...files.keys()],
        files,
      }));
    });

    const errorsIn = (file: string) =>
      diagnostics.filter(
        (diagnostic) => path.resolve(diagnostic.file) === file,
      );

    it("builds with the placement as it is", () => {
      expect(text).not.toBe("");
      expect(errorsIn(UNCHANGED)).toEqual([]);
    });

    it.each(MISPLACED)("does not build with $key on $level", (mutant) => {
      expect(mutant.text).not.toBe(text);
      expect(
        errorsIn(mutant.file).map(({ message }) =>
          message.startsWith(
            `Type '"${mutant.key}"' is not assignable to type`,
          ),
        ),
      ).toEqual([true]);
    });
  });

  it.each(LEVELS)("refuses %s without its description", (level) => {
    expect(
      placementProblems({
        ...DATA_TOOLS_LEVELS,
        [level]: { ...DATA_TOOLS_LEVELS[level], description: " " },
      }),
    ).toEqual([`${level} has no description`]);
  });
});

describe("#2548 names never decide", () => {
  it("lets no Phase 30 module pass or read a role", () => {
    expect(phase30RoleProblems(sources)).toEqual([]);
  });

  it.each([
    'export const GET = withImportsOperation(handler, { roleClasses: ["staff"] });',
    "export const GET = withOperation(handler, { tenantAdministrator: true });",
    "export const GET = withOperation(handler, { platformOperator: true });",
    'const allowed = auth.role === "admin";',
    'const allowed = hasRole(auth, "super_admin");',
    'const allowed = grants.has("tenant_admin");',
    "const { staffRole } = assignment;",
    "const { data } = await client.rpc(names.is_super_admin);",
    "requireTenantAdministrator(auth);",
    "const allowed = isTenantAdministrator(auth);",
    "const allowed = hasContextRoleClass(auth, classes);",
    "requireRoleClass(auth, classes);",
    "const operator = await confirmPlatformOperator(input);",
    "export const POST = withPlatformOperation(handler);",
    'const operation = { purpose: "operator_support" };',
  ])("would find %s", (text) => {
    const file = `${DOMAIN}preview.ts`;

    expect(phase30RoleProblems(new Map([[file, text]]))).not.toEqual([]);
  });

  it("takes the ARIA role of an element for what it is, and nothing else", () => {
    const file = "apps/admin/features/data-tools/import-page/page.tsx";

    const problems = (element: string) =>
      roleProblems(file, `export const page = ${element};`);

    expect(problems('<div role="status" />')).toEqual([]);
    expect(problems('<div role="status">text</div>')).toEqual([]);
    expect(problems('<Page role="status" />')).toEqual([`${file} reads role`]);
    expect(problems('<div role="admin" />')).toEqual([
      `${file} names the role admin`,
    ]);
    expect(problems("<div role={person} />")).toEqual([`${file} reads role`]);
  });

  it("takes the ARIA role of a part from the shared UI package the same way", () => {
    const file = "apps/admin/features/data-tools/import-page/page.tsx";

    const problems = (from: string, element: string) =>
      roleProblems(
        file,
        `import { Alert } from "${from}";\nexport const page = ${element};`,
      );

    const shared = "@asym/ui/components/shadcn/alert";

    expect(problems(shared, '<Alert role="group" />')).toEqual([]);
    expect(problems(shared, '<Alert role="admin" />')).toEqual([
      `${file} names the role admin`,
    ]);
    expect(problems(shared, "<Alert role={person} />")).toEqual([
      `${file} reads role`,
    ]);
    expect(problems(shared, '<Page role="group" />')).toEqual([
      `${file} reads role`,
    ]);
    expect(problems("./alert", '<Alert role="group" />')).toEqual([
      `${file} reads role`,
    ]);
  });

  it("would find a role in a route that reaches Phase 30 through another file", () => {
    const route = "apps/admin/app/api/people/route.ts";

    expect(
      phase30RoleProblems(
        new Map([
          [`${DOMAIN}preview.ts`, "export const preview = 1;"],
          [
            "packages/api/src/admin/people.ts",
            'export { preview } from "./imports-migration/preview";',
          ],
          [
            route,
            'import { preview } from "../../../../../packages/api/src/admin/people";\nrequireTenantAdministrator(auth);\nexport const GET = preview;',
          ],
        ]),
      ),
    ).toEqual([`${route} reads requireTenantAdministrator`]);
  });
});
