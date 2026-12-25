import path from "node:path";

import { z } from "zod";

import { scanAuthConfig, scanMigrations } from "./message-census-database.mts";
import {
  addAll,
  AUTH_MAIL_WORD,
  parseModule,
  PROVIDER_ADDRESS,
  SEND_METHOD,
} from "./message-census-module.mts";
import type { Binding, Kinds, Module, Unit } from "./message-census-module.mts";
import { byText, escaped, TABLE_NAME } from "./message-census-tree.mts";
import type {
  Find,
  FindKind,
  SendFunction,
  SourceTree,
} from "./message-census-tree.mts";

export type TestImport = { file: string; symbols: string[]; imported: string };

export type MessageScan = {
  finds: Find[];
  testImports: TestImport[];
  declares: (file: string, symbol: string) => boolean;
};

const PROVIDER_ROOT = "packages/email/";

const MAIL_PACKAGE =
  /^(?:resend|nodemailer|postmark|mailgun\.js|@sendgrid\/.+|@aws-sdk\/client-sesv?2?|@payloadcms\/email-.+|(?:@[^/]+\/)?[^/]*\bresend\b[^/]*)(?:\/|$)/;

const FIRST_WORDS = [
  TABLE_NAME.source,
  PROVIDER_ADDRESS.source,
  String.raw`\b${SEND_METHOD}\b`,
  AUTH_MAIL_WORD,
  String.raw`\bemails\b[^\w;]{0,20}\bsend\b`,
  String.raw`["'][\w@./-]*(?:resend|nodemailer|postmark|mailgun|sendgrid|client-ses|payloadcms/email-)[\w./-]*["']`,
  String.raw`["']@asym/email["'/]`,
  String.raw`["'\u0060](?:svix-|email\.[a-z_]+["'\u0060])`,
  String.raw`\bexport\s*\*`,
];

const COMMON_EXPORTS = new Set([
  "default",
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

const CODE = /\.[cm]?[jt]sx?$/;
const CODE_OR_BARE = /(?:\.[cm]?[jt]sx?|\/[^/.]+|\.(?:test|spec))$/;
const DECLARATIONS = /\.d\.[cm]?ts$/;
const ROUTE = /(?:^|\/)app\/(?:.*\/)?route\.[cm]?[jt]sx?$/;

const NONPRODUCTION_WORD =
  /\b(?:from|import|require)\s*\(?\s*["'\u0060][^"'\u0060\n]*(?:\b(?:tests?|docs)\/|\.(?:agents|claude|cursor)\/|__tests__|\.test\b|\.spec\b)[^"'\u0060\n]*["'\u0060]/;

const EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

const nameSchema = z.string();
const tableSchema = z.record(z.string(), z.unknown());

const manifestSchema = z.object({
  name: z.string().optional(),
  exports: z.union([z.string(), tableSchema]).optional(),
});

function targetsOf(value: unknown): string[] {
  const text = nameSchema.safeParse(value);

  if (text.success) {
    return [text.data];
  }

  return Object.values(tableSchema.safeParse(value).data ?? {}).flatMap(
    targetsOf,
  );
}

function withoutIndex(file: string) {
  return file.replace(/(?:\/index)?\.[cm]?[jt]sx?$/, "");
}

function starIn(target: string, file: string) {
  const [head = "", tail] = target.split("*");

  if (tail === undefined) {
    return withoutIndex(target) === withoutIndex(file) ? "" : null;
  }

  const match = [file, file.replace(CODE, ""), withoutIndex(file)].find(
    (candidate) =>
      candidate.startsWith(head) &&
      candidate.endsWith(tail) &&
      candidate.length >= head.length + tail.length,
  );

  return match?.slice(head.length, match.length - tail.length) ?? null;
}

function createResolver(tree: SourceTree) {
  const files = new Set(tree.files);

  const packages = tree.files.flatMap((file) => {
    if (!/^(?:apps|packages)\/[^/]+\/package\.json$/.test(file)) {
      return [];
    }

    const { name, exports } = manifestSchema.parse(
      JSON.parse(tree.read(file) || "{}"),
    );

    return name === undefined
      ? []
      : [
          {
            directory: path.posix.dirname(file),
            name,
            table: tableSchema.safeParse(exports).data ?? { ".": exports },
          },
        ];
  });

  const existing = (target: string) => {
    const stem = target.replace(/\.[cm]?jsx?$/, "");

    return [target, stem]
      .flatMap((base) =>
        EXTENSIONS.flatMap((extension) => [
          `${base}${extension}`,
          `${base}/index${extension}`,
        ]),
      )
      .find((file) => CODE.test(file) && files.has(file));
  };

  const fromPackage = (specifier: string) => {
    const owner = packages.find(
      ({ name }) => specifier === name || specifier.startsWith(`${name}/`),
    );

    if (!owner) {
      return null;
    }

    const wanted = `.${specifier.slice(owner.name.length)}`;

    for (const [key, value] of Object.entries(owner.table)) {
      const [head = "", tail] = key.split("*");

      const matches =
        tail === undefined
          ? wanted === key
          : wanted.startsWith(head) &&
            wanted.endsWith(tail) &&
            wanted.length >= head.length + tail.length;

      if (matches) {
        const star =
          tail === undefined
            ? ""
            : wanted.slice(head.length, wanted.length - tail.length);

        for (const target of targetsOf(value)) {
          const found = existing(
            path.posix.join(owner.directory, target.replaceAll("*", star)),
          );

          if (found) {
            return found;
          }
        }
      }
    }

    return existing(path.posix.join(owner.directory, wanted)) ?? null;
  };

  const locate = (from: string, specifier: string) => {
    if (specifier.startsWith(".")) {
      return path.posix.join(path.posix.dirname(from), specifier);
    }

    return specifier.startsWith("@/")
      ? path.posix.join(...from.split("/").slice(0, 2), specifier.slice(2))
      : null;
  };

  const answers = new Map<string, string | null>();

  const namesOf = (file: string) =>
    packages.flatMap(({ directory, name, table }) => {
      if (!file.startsWith(`${directory}/`)) {
        return [];
      }

      const inner = `.${file.slice(directory.length)}`;

      return [
        ...(withoutIndex(inner) === "." ? [name] : []),
        ...Object.entries(table).flatMap(([key, value]) =>
          targetsOf(value).flatMap((target) => {
            const star = starIn(target, inner);

            return star === null
              ? []
              : [`${name}${key.replaceAll("*", star).slice(1)}`];
          }),
        ),
      ];
    });

  return {
    locate,
    namesOf,
    resolve: (from: string, specifier: string) => {
      const target = locate(from, specifier);
      const key = target ?? specifier;
      const known = answers.get(key);

      if (known !== undefined) {
        return known;
      }

      const answer =
        target === null ? fromPackage(specifier) : (existing(target) ?? null);

      answers.set(key, answer);

      return answer;
    },
  };
}

type Resolver = ReturnType<typeof createResolver>;

function quoted(specifier: string) {
  return String.raw`["'\u0060]${escaped(specifier)}["'\u0060]`;
}

function createReach(
  modules: Map<string, Module>,
  resolver: Resolver,
  sendFunctions: readonly SendFunction[],
) {
  const reach = new Map<string, Map<string, Kinds>>();

  const exported = (file: string, name: string): Kinds => {
    const names = reach.get(file);

    if (name !== "*") {
      return names?.get(name) ?? new Set();
    }

    return new Set([...(names?.values() ?? [])].flatMap((kinds) => [...kinds]));
  };

  const kindsAt = (from: string, { specifier, name }: Binding): Kinds => {
    const file = resolver.resolve(from, specifier);

    if (file) {
      return exported(file, name);
    }

    return new Set(MAIL_PACKAGE.test(specifier) ? ["provider"] : []);
  };

  const importedKinds = (module: Module, unit: Unit): Kinds => {
    const kinds: Kinds = new Set();

    for (const name of unit.references) {
      const binding = module.imports.get(name);

      if (binding) {
        addAll(kinds, kindsAt(module.file, binding));
      }
    }

    for (const [local, members] of unit.members) {
      const binding = module.imports.get(local);

      for (const name of binding ? members : []) {
        addAll(
          kinds,
          kindsAt(module.file, { specifier: binding?.specifier ?? "", name }),
        );
      }
    }

    for (const specifier of unit.loaded) {
      addAll(kinds, kindsAt(module.file, { specifier, name: "*" }));
    }

    return kinds;
  };

  const passedOn = new Map<Unit, Kinds>();
  const constants = new Map<Unit, Kinds>();

  const gatewayKind = (unit: Unit | undefined): FindKind[] =>
    unit && passedOn.get(unit)?.has("gateway") ? ["gateway"] : [];

  const advanceUnit = (module: Module, unit: Unit) => {
    const own = constants.get(unit) ?? new Set(unit.constantKinds);
    const passed = passedOn.get(unit) ?? new Set();
    constants.set(unit, own);
    passedOn.set(unit, passed);

    const seen: Kinds = new Set([
      ...unit.direct,
      ...importedKinds(module, unit),
    ]);

    for (const name of unit.references) {
      const local = module.locals.get(name);

      if (local && local !== unit) {
        addAll(seen, passedOn.get(local) ?? []);
      }
    }

    let changed = false;

    if (unit.aliasOf !== null) {
      const binding = module.imports.get(unit.aliasOf);
      const local = module.locals.get(unit.aliasOf);

      changed = addAll(
        own,
        binding
          ? kindsAt(module.file, binding)
          : [...((local && constants.get(local)) ?? []), ...gatewayKind(local)],
      );
    }

    const wrapped = [...seen].filter(
      (kind) =>
        kind === "webhook" ||
        (kind === "provider" && module.file.startsWith(PROVIDER_ROOT)),
    );

    if (
      sendFunctions.some(
        ({ file, symbol }) =>
          module.file === file && unit.names.includes(symbol),
      )
    ) {
      wrapped.push("gateway");
    }

    return addAll(passed, [...own, ...wrapped]) || changed;
  };

  const advanceExports = (module: Module) => {
    const names = reach.get(module.file) ?? new Map<string, Kinds>();
    reach.set(module.file, names);
    let changed = false;

    const give = (name: string, kinds: Iterable<FindKind>) => {
      const held = names.get(name) ?? new Set();
      changed = addAll(held, kinds) || changed;

      if (held.size > 0) {
        names.set(name, held);
      }
    };

    for (const [name, target] of module.exports) {
      if ("specifier" in target) {
        give(name, kindsAt(module.file, target));
      } else {
        const local = module.locals.get(target.local);
        const binding = module.imports.get(target.local);
        give(name, (local && passedOn.get(local)) ?? []);

        if (binding) {
          give(name, kindsAt(module.file, binding));
        }
      }
    }

    for (const specifier of module.stars) {
      const file = resolver.resolve(module.file, specifier);

      for (const [name, kinds] of (file && reach.get(file)) || []) {
        if (name !== "default") {
          give(name, kinds);
        }
      }
    }

    return changed;
  };

  const settle = () => {
    let changed = true;

    while (changed) {
      changed = false;

      for (const module of modules.values()) {
        for (const unit of module.units) {
          changed = advanceUnit(module, unit) || changed;
        }

        changed = advanceExports(module) || changed;
      }
    }
  };

  const findsIn = (module: Module): Find[] => {
    const bySymbol = new Map<string, Kinds>();

    const give = (symbol: string, kinds: Iterable<FindKind>) => {
      const held = bySymbol.get(symbol) ?? new Set();
      addAll(held, kinds);
      bySymbol.set(symbol, held);
    };

    const used = new Set<string>();

    for (const unit of module.units) {
      addAll(used, [...unit.references, ...unit.members.keys()]);
      const symbol = unit.names[0] ?? "(module)";

      give(symbol, unit.direct);
      give(symbol, importedKinds(module, unit));

      give(symbol, gatewayKind(unit));

      for (const name of unit.references) {
        const local = module.locals.get(name);
        give(symbol, (local && constants.get(local)) ?? []);
        give(symbol, local === unit ? [] : gatewayKind(local));
      }
    }

    for (const target of module.exports.values()) {
      if ("local" in target) {
        used.add(target.local);
      }
    }

    for (const [local, binding] of module.imports) {
      if (!used.has(local)) {
        give("(module)", kindsAt(module.file, binding));
      }
    }

    for (const specifier of module.sideEffects) {
      give("(module)", kindsAt(module.file, { specifier, name: "*" }));
    }

    for (const specifier of module.stars) {
      if (!resolver.resolve(module.file, specifier)) {
        give("(module)", kindsAt(module.file, { specifier, name: "*" }));
      }
    }

    for (const [name, target] of module.exports) {
      if ("specifier" in target) {
        const kinds = kindsAt(module.file, target);

        if (
          !resolver.resolve(module.file, target.specifier) ||
          (ROUTE.test(module.file) && kinds.size > 0)
        ) {
          give(name, kinds);
        }
      }
    }

    return [...bySymbol].flatMap(([symbol, kinds]) =>
      kinds.size > 0
        ? [{ file: module.file, symbol, kinds: [...kinds].toSorted(byText) }]
        : [],
    );
  };

  const wordsAfter = () =>
    [...reach].flatMap(([file, names]) =>
      [...(ROUTE.test(file) ? [] : names.keys())].flatMap((name) =>
        COMMON_EXPORTS.has(name)
          ? [
              String.raw`\b${escaped(path.posix.basename(withoutIndex(file)))}(?:\.[cm]?[jt]sx?)?["']`,
              ...resolver.namesOf(file).map(quoted),
            ]
          : [String.raw`\b${escaped(name)}\b`],
      ),
    );

  return { settle, findsIn, wordsAfter };
}

function scanCode(
  tree: SourceTree,
  files: readonly string[],
  sendFunctions: readonly SendFunction[],
) {
  const modules = new Map<string, Module>();
  const reach = createReach(modules, createResolver(tree), sendFunctions);
  const sendNames = new Set(sendFunctions.map(({ symbol }) => symbol));
  const known = new Set<string>();

  let words = [
    ...FIRST_WORDS,
    ...[...sendNames].map((name) => String.raw`\b${escaped(name)}\b`),
  ];

  while (words.length > 0) {
    const pattern = new RegExp(words.join("|"));
    addAll(known, words);

    for (const file of files) {
      if (!modules.has(file)) {
        const text = tree.read(file);

        if (pattern.test(text)) {
          modules.set(file, parseModule(file, text, sendNames));
        }
      }
    }

    reach.settle();
    words = [...new Set(reach.wordsAfter())].filter((word) => !known.has(word));
  }

  return [...modules.values()].flatMap(reach.findsIn);
}

function scanTestImports(
  tree: SourceTree,
  files: readonly string[],
  isProduction: (file: string) => boolean,
): TestImport[] {
  const resolver = createResolver(tree);

  const packageNames = new Set(
    tree.files.flatMap((file) =>
      CODE.test(file) && !isProduction(file)
        ? resolver
            .namesOf(file)
            .filter((name) => !NONPRODUCTION_WORD.test(`from "${name}"`))
        : [],
    ),
  );

  const word = new RegExp(
    [NONPRODUCTION_WORD.source, ...[...packageNames].map(quoted)].join("|"),
  );

  return files.flatMap((file) => {
    const text = tree.read(file);

    if (!word.test(text)) {
      return [];
    }

    const module = parseModule(file, text);

    const uses = [
      ...[...module.imports].map(([symbol, { specifier }]) => ({
        symbol,
        specifier,
      })),
      ...[...module.exports].flatMap(([symbol, target]) =>
        "specifier" in target ? [{ symbol, specifier: target.specifier }] : [],
      ),
      ...[
        ...module.sideEffects,
        ...module.stars,
        ...module.units.flatMap(({ loaded }) => [...loaded]),
      ].map((specifier) => ({ symbol: "(module)", specifier })),
    ];

    const found = new Map<string, string[]>();

    for (const { symbol, specifier } of uses) {
      const target =
        resolver.resolve(file, specifier) ?? resolver.locate(file, specifier);

      if (target && CODE_OR_BARE.test(target) && !isProduction(target)) {
        found.set(target, [...(found.get(target) ?? []), symbol]);
      }
    }

    return [...found].map(([imported, symbols]) => ({
      file,
      symbols: symbols.toSorted(byText),
      imported,
    }));
  });
}

export function scanMessagePlaces(
  tree: SourceTree,
  isProduction: (file: string) => boolean,
  sendFunctions: readonly SendFunction[],
): MessageScan {
  const inDatabase = ({ file }: SendFunction) => file.endsWith(".sql");

  const code = tree.files.filter(
    (file) => CODE.test(file) && !DECLARATIONS.test(file) && isProduction(file),
  );

  const migrations = scanMigrations(
    tree,
    new Set(
      sendFunctions.flatMap((entry) =>
        inDatabase(entry) ? [entry.symbol] : [],
      ),
    ),
  );

  const finds = [
    ...scanCode(
      tree,
      code,
      sendFunctions.filter((entry) => !inDatabase(entry)),
    ),
    ...migrations.finds,
    ...scanAuthConfig(tree),
  ].toSorted(
    (left, right) =>
      byText(left.file, right.file) || byText(left.symbol, right.symbol),
  );

  const tracked = new Set(tree.files);

  return {
    finds,
    testImports: scanTestImports(tree, code, isProduction).toSorted(
      (left, right) =>
        byText(left.file, right.file) || byText(left.imported, right.imported),
    ),
    declares: (file, symbol) => {
      if (
        !tracked.has(file) ||
        (file.endsWith(".sql") && migrations.dropped.has(symbol))
      ) {
        return false;
      }

      const text = tree.read(file);

      if (!CODE.test(file) || !isProduction(file)) {
        return new RegExp(String.raw`(?<!\w)${escaped(symbol)}(?!\w)`).test(
          text,
        );
      }

      const module = parseModule(file, text);

      return module.locals.has(symbol) || module.exports.has(symbol);
    },
  };
}
