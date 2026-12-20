import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

import {
  compileNativeOverlay,
  nativeMessageText,
} from "../../../setup/native-compiler";

const DATABASE = fileURLToPath(
  new URL("../../../../packages/database/", import.meta.url),
);

const HOOKS = path.join(DATABASE, "hooks");

const HOOK_CASES = [
  {
    hook: "useCarePersonnel",
    call: "useCarePersonnel()",
    data: "MemberCarePersonnel[]",
    extras: [
      "const total: number = result.personnelTotal;",
      "const activities: MemberCareActivity[] = result.activities;",
      "const requirements: MemberCareRequirement[] = result.requirements;",
      "const contacts: MemberCareLastContacts | undefined = result.lastContacts;",
      "out.push(total, activities, requirements, contacts);",
    ],
  },
  {
    hook: "useCareActivity",
    call: 'useCareActivity("p-1")',
    data: "MemberCareActivity[]",
    extras: [],
  },
  {
    hook: "useCareProfile",
    call: 'useCareProfile("p-1")',
    data: "MemberCarePersonnel | null",
    extras: [],
  },
  {
    hook: "useCarePrivateNotes",
    call: 'useCarePrivateNotes("p-1")',
    data: "MemberCarePrivateNote[]",
    extras: [],
  },
] as const;

const IMPORTS = `import {
  useCareActivity,
  useCarePersonnel,
  useCarePrivateNotes,
  useCareProfile,
  type MemberCareActivity,
  type MemberCareLastContacts,
  type MemberCarePersonnel,
  type MemberCarePrivateNote,
  type MemberCareRequirement,
} from "./member-care";
`;

const CONTROL_IMPORTS = `import {
  useCareActivity,
  useCarePersonnel,
  useCarePrivateNotes,
  useCareProfile,
} from "./member-care";
`;

function narrowingProbe(hookCase: (typeof HOOK_CASES)[number]): string {
  return `export function narrows${hookCase.hook}(): unknown[] {
  const result = ${hookCase.call};
  const out: unknown[] = [];
  const data: ${hookCase.data} = result.data;
  out.push(data);
  ${hookCase.extras.join("\n  ")}
  if (result.isError) {
    const error: Error = result.error;
    const status: "error" = result.status;
    out.push(error, status);
  }
  if (result.isSuccess) {
    const status: "success" = result.status;
    const error: null = result.error;
    out.push(status, error);
  }
  if (result.isPending) {
    const status: "pending" = result.status;
    const error: null = result.error;
    out.push(status, error);
  }
  if (result.isLoadingError) {
    const refetchError: false = result.isRefetchError;
    const error: Error = result.error;
    out.push(refetchError, error);
  }
  if (result.isRefetchError) {
    const loadingError: false = result.isLoadingError;
    out.push(loadingError);
  }
  if (result.status === "error") {
    const error: Error = result.error;
    out.push(error);
  }
  return out;
}
`;
}

function controlProbe(hookCase: (typeof HOOK_CASES)[number]): string {
  return `export function refuses${hookCase.hook}(): unknown[] {
  const result = ${hookCase.call};
  if (result.isPending) {
    const error: Error = result.error;
    return [error];
  }
  return [];
}
`;
}

function deprecatedFieldProbe(hookCase: (typeof HOOK_CASES)[number]): string {
  return `export function reads${hookCase.hook}InitialLoading(): boolean {
  const result = ${hookCase.call};
  return result.isInitialLoading;
}
`;
}

type Diagnostics = Map<string, string[]>;

function compile(sources: ReadonlyMap<string, string>): Diagnostics {
  const configPath = path.join(DATABASE, "tsconfig.json");

  const parsed = ts.getParsedCommandLineOfConfigFile(
    configPath,
    { noEmit: true, incremental: false, declaration: false },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(
          ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
        );
      },
    },
  );

  if (!parsed) {
    throw new Error("The database tsconfig did not parse");
  }

  const host = ts.createCompilerHost(parsed.options);
  const readSource = host.getSourceFile.bind(host);
  const exists = host.fileExists.bind(host);
  const probeSource = (fileName: string) => sources.get(path.resolve(fileName));
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const source = probeSource(fileName);

    return source === undefined
      ? readSource(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, source, languageVersion, true);
  };

  host.fileExists = (fileName) =>
    probeSource(fileName) !== undefined || exists(fileName);
  const program = ts.createProgram([...sources.keys()], parsed.options, host);
  const diagnostics: Diagnostics = new Map();

  for (const fileName of sources.keys()) {
    const file = program.getSourceFile(fileName);

    if (!file) {
      throw new Error(`The probe ${fileName} was not compiled`);
    }

    diagnostics.set(
      fileName,
      [
        ...program.getSyntacticDiagnostics(file),
        ...program.getSemanticDiagnostics(file),
      ].map((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      ),
    );
  }

  return diagnostics;
}

const NARROWING = path.resolve(HOOKS, "member-care-narrowing-probe.ts");
const CONTROL = path.resolve(HOOKS, "member-care-control-probe.ts");
const DEPRECATED = path.resolve(HOOKS, "member-care-deprecated-probe.ts");

const PROBES = new Map([
  [
    NARROWING,
    IMPORTS + HOOK_CASES.map((hookCase) => narrowingProbe(hookCase)).join(""),
  ],
  [
    CONTROL,
    CONTROL_IMPORTS +
      HOOK_CASES.map((hookCase) => controlProbe(hookCase)).join(""),
  ],
  [
    DEPRECATED,
    CONTROL_IMPORTS +
      HOOK_CASES.map((hookCase) => deprecatedFieldProbe(hookCase)).join(""),
  ],
]);

function compileNative(sources: ReadonlyMap<string, string>): Diagnostics {
  const { diagnostics } = compileNativeOverlay({
    config: path.join(DATABASE, "tsconfig.json"),
    compilerOptions: { noEmit: true, incremental: false, declaration: false },
    roots: [...sources.keys()],
    files: sources,
  });

  return new Map(
    [...sources.keys()].map((fileName) => [
      fileName,
      diagnostics
        .filter((diagnostic) => diagnostic.file === fileName)
        .map((diagnostic) => nativeMessageText(diagnostic, "\n")),
    ]),
  );
}

describe("each public care hook keeps every variant of the query result, so its status flags narrow its fields", () => {
  describe.each([
    ["the classic compiler", compile],
    ["the native compiler", compileNative],
  ])("under %s", (_compiler, run) => {
    let diagnostics: Diagnostics;

    beforeAll(() => {
      diagnostics = run(PROBES);
    }, 120_000);

    it("narrows error, status and the error flags at every hook, with the projected data and the directory's extras typed", () => {
      expect(diagnostics.get(NARROWING)).toEqual([]);
    });

    it("still refuses to read a pending result's error as an Error at every hook (control)", () => {
      const refused = diagnostics.get(CONTROL) ?? [];
      expect(refused).toHaveLength(HOOK_CASES.length);

      for (const message of refused) {
        expect(message).toMatch(
          /Type 'null' is not assignable to type 'Error'/,
        );
      }
    });

    it("exposes isInitialLoading as a boolean at every hook", () => {
      expect(diagnostics.get(DEPRECATED)).toEqual([]);
    });
  });
});
