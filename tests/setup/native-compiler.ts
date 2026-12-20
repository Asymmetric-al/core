import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import ts from "typescript";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");

const NATIVE_TSC = path.join(
  REPO_ROOT,
  "node_modules/@typescript/native/lib/tsc.js",
);

const LOCATED_ERROR = /^(.+)\((\d+),(\d+)\): error TS(\d+): (.*)$/;

const EMPTY_FILES_LIST = 18_002;

type Paths = Readonly<Record<string, readonly string[]>>;

export interface NativeCompilerOptions {
  readonly paths?: Paths | undefined;
  readonly [option: string]:
    | boolean
    | number
    | string
    | readonly string[]
    | Paths
    | undefined;
}

export interface NativeTsconfig {
  readonly extends?: string | undefined;
  readonly compilerOptions: NativeCompilerOptions;
  readonly files: readonly string[];
  readonly include?: readonly string[];
}

export interface NativeDiagnostic {
  file: string;
  line: number;
  column: number;
  code: number;
  message: string;
  chain: string[];
}

export interface NativeRun {
  diagnostics: NativeDiagnostic[];
  programFiles: ReadonlySet<string>;
}

export interface NativeOverlay {
  config?: string;
  compilerOptions?: NativeCompilerOptions;
  roots: readonly string[];
  files?: ReadonlyMap<string, string>;
}

interface Replacements {
  copies: string[];
  aliases: ReadonlyMap<string, string>;
}

export function nativeMessageText(
  diagnostic: Pick<NativeDiagnostic, "chain" | "message">,
  newLine: string,
): string {
  return [diagnostic.message, ...diagnostic.chain].join(newLine);
}

export function inNativeScratch<T>(
  folder: string,
  work: (scratch: string) => T,
): T {
  const parent = path.resolve(REPO_ROOT, folder);
  const inRepository = path.relative(REPO_ROOT, parent);

  if (
    inRepository !== ".." &&
    !inRepository.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(inRepository) &&
    !inRepository.split(path.sep).includes("node_modules")
  ) {
    throw new Error(
      `A native scratch folder in ${folder} would sit in the tracked tree, where a killed run leaves it: use the system temporary folder or a node_modules folder`,
    );
  }

  const scratch = mkdtempSync(path.join(parent, ".native-"));

  try {
    return work(scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function runNativeProject(
  scratch: string,
  tsconfig: NativeTsconfig,
  roots: readonly string[],
): NativeRun {
  writeFileSync(path.join(scratch, "tsconfig.json"), JSON.stringify(tsconfig));

  const result = spawnSync(
    process.execPath,
    [NATIVE_TSC, "--pretty", "false", "--listFiles", "-p", scratch],
    { cwd: REPO_ROOT, encoding: "utf-8", timeout: 60_000 },
  );

  if (result.error) {
    throw result.error;
  }

  const output = `${result.stdout}${result.stderr}`;

  if (result.status === null || ![0, 1, 2].includes(result.status)) {
    throw new Error(`The native compiler failed:\n${output}`);
  }

  const diagnostics: NativeDiagnostic[] = [];
  const programFiles = new Set<string>();
  let current: NativeDiagnostic | undefined;

  for (const line of output.split(/\r?\n/)) {
    if (line.trim() === "") {
      continue;
    }

    if (/^\s/.test(line)) {
      current?.chain.push(line);
      continue;
    }

    const match = LOCATED_ERROR.exec(line);
    current = undefined;

    if (match) {
      const [
        ,
        file = "",
        lineNumber = "",
        column = "",
        code = "",
        message = "",
      ] = match;

      current = {
        file: path.resolve(REPO_ROOT, file),
        line: Number(lineNumber),
        column: Number(column),
        code: Number(code),
        message,
        chain: [],
      };

      diagnostics.push(current);
    } else if (path.isAbsolute(line)) {
      programFiles.add(path.resolve(line));
    } else {
      throw new Error(`Unexpected native compiler output: ${line}`);
    }
  }

  const unloaded = roots.filter((file) => !programFiles.has(file));

  if (unloaded.length > 0) {
    throw new Error(`The native compiler did not load ${unloaded.join(", ")}`);
  }

  return { diagnostics, programFiles };
}

function repositoryPath(file: string): string {
  const relative = path.relative(REPO_ROOT, file);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${file} is outside the repository`);
  }

  return relative;
}

function scratchFolder(folder: string): string {
  for (
    let current = repositoryPath(folder);
    current !== path.dirname(current);
    current = path.dirname(current)
  ) {
    if (existsSync(path.join(REPO_ROOT, current, "node_modules"))) {
      return path.join(current, "node_modules");
    }
  }

  return "node_modules";
}

function replacementsFor(
  rewritten: readonly string[],
  roots: readonly string[],
  placed: ReadonlyMap<string, string>,
  options: ts.CompilerOptions,
): Replacements {
  const importers = new Map<string, Set<string>>();
  const bare = new Map<string, string>();
  const visited = new Set<string>();
  const pending = [...roots];

  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (visited.has(file) || file.split(path.sep).includes("node_modules")) {
      continue;
    }

    visited.add(file);
    const text = placed.get(file) ?? readFileSync(file, "utf-8");
    const { importedFiles } = ts.preProcessFile(text, true, true);

    for (const { fileName } of importedFiles) {
      const resolved = ts.resolveModuleName(fileName, file, options, ts.sys)
        .resolvedModule?.resolvedFileName;

      if (resolved !== undefined) {
        const imported = path.resolve(resolved);
        const known = importers.get(imported) ?? new Set<string>();
        importers.set(imported, known.add(file));
        pending.push(imported);

        if (!ts.isExternalModuleNameRelative(fileName)) {
          bare.set(fileName, imported);
        }
      }
    }
  }

  const replaced = new Set(rewritten);
  const queue = [...rewritten];

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    for (const importer of importers.get(file) ?? []) {
      if (!replaced.has(importer)) {
        replaced.add(importer);
        queue.push(importer);
      }
    }
  }

  return {
    copies: [...replaced].filter((file) => !placed.has(file)),
    aliases: new Map([...bare].filter(([, file]) => replaced.has(file))),
  };
}

export function compileNativeOverlay(overlay: NativeOverlay): NativeRun {
  const given = [...(overlay.files ?? new Map<string, string>())];

  const placed = new Map(
    given.map(([file, text]) => [path.resolve(file), text]),
  );

  const names = new Map(given.map(([file]) => [path.resolve(file), file]));
  const roots = overlay.roots.map((file) => path.resolve(file));

  const parsed = ts.parseJsonConfigFileContent(
    {
      extends: overlay.config,
      compilerOptions: overlay.compilerOptions ?? {},
      files: [],
    },
    ts.sys,
    REPO_ROOT,
  );

  const errors = parsed.errors.filter(
    (diagnostic) => diagnostic.code !== EMPTY_FILES_LIST,
  );

  if (errors.length > 0) {
    throw new Error(
      errors
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
        )
        .join("\n"),
    );
  }

  if (parsed.options.rootDirs !== undefined) {
    throw new Error(
      "The native overlay sets rootDirs itself, so its options must not",
    );
  }

  const rewritten = [...placed.keys()].filter((file) => existsSync(file));

  const { copies, aliases } =
    rewritten.length === 0
      ? { copies: [], aliases: new Map<string, string>() }
      : replacementsFor(rewritten, roots, placed, parsed.options);

  const ownPaths = overlay.compilerOptions?.paths;

  if (
    aliases.size > 0 &&
    ownPaths === undefined &&
    parsed.options.paths !== undefined
  ) {
    throw new Error(
      `The native overlay cannot add ${[...aliases.keys()].join(", ")} to inherited paths`,
    );
  }

  const [first] = [...placed.keys(), ...copies, ...roots];

  const near =
    parsed.options.rootDir ??
    (first === undefined ? REPO_ROOT : path.dirname(first));

  return inNativeScratch(scratchFolder(near), (scratch) => {
    const mirror = (file: string) => path.join(scratch, repositoryPath(file));

    for (const file of copies) {
      mkdirSync(path.dirname(mirror(file)), { recursive: true });
      copyFileSync(file, mirror(file));
    }

    for (const [file, text] of placed) {
      mkdirSync(path.dirname(mirror(file)), { recursive: true });
      writeFileSync(mirror(file), text);
    }

    const standIns = [...rewritten, ...copies];
    const inMirror = new Set([...placed.keys(), ...copies]);

    const paths =
      aliases.size === 0
        ? ownPaths
        : {
            ...ownPaths,
            ...Object.fromEntries(
              [...aliases].map(([specifier, file]) => [
                specifier,
                [mirror(file)],
              ]),
            ),
          };

    const rootFiles = roots.map((file) =>
      inMirror.has(file) ? mirror(file) : file,
    );

    const run = runNativeProject(
      scratch,
      {
        extends: overlay.config,
        compilerOptions: {
          ...overlay.compilerOptions,
          rootDirs: [REPO_ROOT, scratch],
          paths,
        },
        files: rootFiles,
        include: [],
      },
      rootFiles,
    );

    const tracked = standIns.filter((file) => run.programFiles.has(file));

    if (tracked.length > 0) {
      throw new Error(
        `The native program still reads the tracked ${tracked.join(", ")}`,
      );
    }

    const back = new Map(
      [...inMirror].map((file) => [mirror(file), names.get(file) ?? file]),
    );

    return {
      diagnostics: run.diagnostics.map((diagnostic) => ({
        ...diagnostic,
        file: back.get(diagnostic.file) ?? diagnostic.file,
      })),
      programFiles: new Set(
        [...run.programFiles].map((file) => back.get(file) ?? file),
      ),
    };
  });
}
