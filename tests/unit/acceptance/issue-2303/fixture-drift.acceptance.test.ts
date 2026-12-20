/**
 * #2303 criteria 1, 2, 3 and 8 (spec r1, issue comment 6392009852; approved in
 * 6392018376): the Builder poison fixture uses the real AuthenticatedContext
 * and fails on both drifts, M1 (AuthenticatedContext gains `sources`) and M2
 * (the resolver parameter is loosened). Owned by Acceptance. Implementers must
 * not edit this file to satisfy their PR.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { compileNativeOverlay } from "../../../setup/native-compiler";
import * as H from "../issue-492/harness";

import type { AuthenticatedContext } from "../../../../packages/auth/context";

const DIR = "tests/fixtures/capability-registry";
const FIXTURE = "authenticated-context.ts";
const TAGGED = `${FIXTURE}:7 TS2345`;
const NATIVE_TAGGED = `${FIXTURE}:7 TS2741`;
const CONTEXT = "packages/auth/context.ts";
const EFF = `${H.CAP_DIR}/effective-capabilities.ts`;

/** §2.1 prototyped fixture text, byte for byte (with the final newline). */
const SPEC_FIXTURE = [
  'import { resolveEffectiveCapabilities as resolve } from "../../../packages/auth/capabilities/effective-capabilities";',
  "",
  'import type { AuthenticatedContext } from "../../../packages/auth/context";',
  "",
  "declare const auth: AuthenticatedContext;",
  "",
  "export const fromAuth = resolve(auth); // error TS2345",
  "",
].join("\n");

/** The fixture tsconfig at develop 88eefbd9. §2.1 / §7: only `lib` changes. */
const DEVELOP_TSCONFIG = {
  compilerOptions: {
    target: "ES2022",
    module: "ESNext",
    moduleResolution: "Bundler",
    lib: ["ES2022"],
    types: [],
    strict: true,
    noUncheckedIndexedAccess: true,
    verbatimModuleSyntax: true,
    skipLibCheck: true,
    noEmit: true,
  },
  include: ["*.ts"],
};

type Rewrite = Record<string, (src: string) => string>;

/** M1 (§0): AuthenticatedContext gains `sources`. Same line, so no line moves. */
const M1 = {
  [CONTEXT]: (s) =>
    s.replace(
      "export interface AuthenticatedContext extends AuthContext {",
      '$& sources: readonly import("./capabilities/effective-capabilities").GrantSource[];',
    ),
} satisfies Rewrite;

/** M2 (§0): the resolver parameter is loosened to an optional `sources`. */
const M2 = {
  [EFF]: (s) =>
    s.replace(
      /(\n\s*context): SelectedGrantContext,/,
      "$1: { readonly tenantId: string; readonly sources?: readonly GrantSource[] },",
    ),
} satisfies Rewrite;

const TAG = /\/\/ error TS(\d+)$/;

/** `file:line TScode` for every `// error TSxxxx` tag (as fixtures.test.ts reads them). */
function tags() {
  return readdirSync(DIR)
    .filter((f) => f.endsWith(".ts"))
    .flatMap((f) =>
      readFileSync(path.join(DIR, f), "utf-8")
        .split("\n")
        .flatMap((line, i) => {
          const m = TAG.exec(line);

          return m ? [`${f}:${i + 1} TS${m[1]}`] : [];
        }),
    )
    .sort();
}

function fixtureConfig() {
  const config = ts.getParsedCommandLineOfConfigFile(
    path.join(DIR, "tsconfig.json"),
    {},
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
  );

  if (!config) {
    throw new Error("fixture tsconfig did not parse");
  }

  return config;
}

function edited(rewrite: Rewrite) {
  const edits = new Map<string, string>();

  for (const [file, edit] of Object.entries(rewrite)) {
    const src = H.read(file);
    const out = edit(src);
    expect(out, `${file}: the drift rewrite must apply`).not.toBe(src);
    edits.set(path.resolve(file), out);
  }

  return edits;
}

/** Compiles DIR with its tsconfig through the TS API, with in-memory rewrites. */
function compile(rewrite: Rewrite = {}) {
  const config = fixtureConfig();
  const edits = edited(rewrite);
  const host = ts.createCompilerHost(config.options);
  const getSourceFile = host.getSourceFile.bind(host);
  const readFile = host.readFile.bind(host);

  host.readFile = (f) => edits.get(path.resolve(f)) ?? readFile(f);
  host.getSourceFile = (f, lang, ...rest) => {
    const text = edits.get(path.resolve(f));

    if (text === undefined) {
      return getSourceFile(f, lang, ...rest);
    }

    return ts.createSourceFile(f, text, lang);
  };

  const program = ts.createProgram(config.fileNames, config.options, host);

  const diags = ts.getPreEmitDiagnostics(program).map((d) => {
    if (!d.file) {
      return `global TS${d.code}`;
    }

    const { line } = d.file.getLineAndCharacterOfPosition(d.start ?? 0);

    return `${path.relative(DIR, d.file.fileName)}:${line + 1} TS${d.code}`;
  });

  return { program, diags: diags.sort() };
}

function compileNative(rewrite: Rewrite = {}) {
  const { diagnostics } = compileNativeOverlay({
    config: path.resolve(DIR, "tsconfig.json"),
    roots: fixtureConfig().fileNames,
    files: edited(rewrite),
  });

  return {
    diags: diagnostics
      .map(
        (diagnostic) =>
          `${path.relative(DIR, diagnostic.file)}:${diagnostic.line} TS${diagnostic.code}`,
      )
      .sort(),
  };
}

let cached: ReturnType<typeof compile> | undefined;
const baseline = () => (cached ??= compile());
let nativeCached: ReturnType<typeof compileNative> | undefined;
const nativeBaseline = () => (nativeCached ??= compileNative());

describe("#2303 criterion 1: the poison fixture is the §2.1 text", () => {
  it("criterion 1: authenticated-context.ts is exactly §2.1, and the fixture dir has 11 tags including authenticated-context.ts:7 TS2345", () => {
    const file = path.join(DIR, FIXTURE);
    expect(existsSync(file), `${file} must exist (spec §2.1)`).toBe(true);
    expect(H.read(file)).toBe(SPEC_FIXTURE);
    expect(tags()).toContain(TAGGED);
    expect(tags()).toHaveLength(11);
  });
});

describe("#2303 criterion 2: fixture tsconfig and workspace isolation", () => {
  it('criterion 2: the fixture tsconfig differs from develop only in lib, which is exactly ["ES2022", "DOM"]', () => {
    const { compilerOptions, ...rest } = DEVELOP_TSCONFIG;
    expect(JSON.parse(H.read(path.join(DIR, "tsconfig.json")))).toEqual({
      ...rest,
      compilerOptions: { ...compilerOptions, lib: ["ES2022", "DOM"] },
    });
  });

  it("criterion 2: no workspace tsconfig includes the fixture directory", () => {
    const listed = spawnSync("git", ["ls-files", "*tsconfig.json"], {
      encoding: "utf-8",
    });

    expect(listed.status, listed.stderr).toBe(0);

    const configs = listed.stdout
      .split("\n")
      .filter((f) => /^(apps|packages|tests)\//.test(f))
      .filter((f) => !f.startsWith("tests/fixtures/"));

    expect(configs.length).toBeGreaterThan(10);
    const dir = path.resolve(DIR);

    for (const f of configs) {
      const parsed = ts.getParsedCommandLineOfConfigFile(
        f,
        {},
        { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
      );

      const hits = (parsed?.fileNames ?? []).filter((n) =>
        path.resolve(n).startsWith(`${dir}/`),
      );

      expect(hits, f).toEqual([]);
    }
  });
});

describe("#2303 criterion 8: the fixture fails on both drifts", () => {
  describe.each([
    ["the classic compiler", baseline, compile, TAGGED],
    ["the native compiler", nativeBaseline, compileNative, NATIVE_TAGGED],
  ])("under %s", (_compiler, compiled, compileWith, tagged) => {
    it(`criterion 8: the fixture dir compiles with diagnostics equal to its tags, including ${tagged}`, () => {
      expect(tags()).toContain(TAGGED);
      expect(compiled().diags).toEqual(
        tags().map((tag) => (tag === TAGGED ? tagged : tag)),
      );
    });

    it.each([
      ["M1 (AuthenticatedContext gains sources)", M1],
      ["M2 (resolver parameter loosened to optional sources)", M2],
    ])(
      `criterion 8 (drift evidence for 3): %s removes ${tagged} and changes nothing else`,
      (_label, rewrite) => {
        const base = compiled().diags;
        expect(base, "baseline must carry the fixture diagnostic").toContain(
          tagged,
        );
        expect(compileWith(rewrite).diags).toEqual(
          base.filter((d) => d !== tagged),
        );
      },
    );
  });

  it("criterion 8: the fixture passes the real AuthenticatedContext from packages/auth/context to the resolver, not a RoleSnapshot", () => {
    const { program } = baseline();
    const sf = program.getSourceFile(path.resolve(DIR, FIXTURE));
    expect(sf, `${FIXTURE} must be in the fixture program`).toBeDefined();

    if (!sf) {
      return;
    }

    expect(sf.text).not.toMatch(/RoleSnapshot|permissions/);

    const imported = sf.statements
      .filter(ts.isImportDeclaration)
      .filter(
        (d) => d.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword,
      )
      .filter(
        (d) =>
          ts.isStringLiteral(d.moduleSpecifier) &&
          d.moduleSpecifier.text === "../../../packages/auth/context",
      )
      .flatMap((d) => {
        const b = d.importClause?.namedBindings;

        return b && ts.isNamedImports(b)
          ? b.elements.map((e) => e.name.text)
          : [];
      });

    expect(imported).toEqual(["AuthenticatedContext"]);

    const checker = program.getTypeChecker();
    const calls: ts.CallExpression[] = [];

    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) {
        calls.push(n);
      }

      ts.forEachChild(n, visit);
    };

    visit(sf);
    expect(calls).toHaveLength(1);
    const [call] = calls;

    if (!call) {
      throw new Error("Missing fixture call");
    }

    const callee = checker.getSymbolAtLocation(call.expression);
    expect(callee && checker.getAliasedSymbol(callee).name).toBe(
      "resolveEffectiveCapabilities",
    );
    expect(call.arguments).toHaveLength(1);
    const [argument] = call.arguments;

    if (!argument) {
      throw new Error("Missing fixture argument");
    }

    const argType = checker.getTypeAtLocation(argument);
    const decl = argType.getSymbol()?.declarations?.[0];
    expect(argType.getSymbol()?.name).toBe("AuthenticatedContext");
    expect(
      decl &&
        path
          .relative(".", decl.getSourceFile().fileName)
          .split(path.sep)
          .join("/"),
    ).toBe(CONTEXT);
  });

  it("criterion 8: a runtime AuthenticatedContext accepted by requireAuth is rejected by the resolver with missing_context", async () => {
    const context = await import("../../../../packages/auth/context");

    const auth: AuthenticatedContext = {
      userId: "usr-2303",
      email: null,
      tenantId: H.T,
      role: "staff",
      memberships: [],
      profileId: "prf-2303",
      isAuthenticated: true,
    };

    expect(() => context.requireAuth(auth)).not.toThrow();
    expect((await H.thrown(auth)).code).toBe("missing_context");
  });
});
